// Player mode: tools, pointer and keyboard, game clock, weekly reward and autosave. All rules stay in the core.
import { createGame } from "../src/core.ts";
import { TICKS_PER_SECOND } from "../src/types.ts";
import type { Building, Color, Command, Item, MapName, Observation, Point } from "../src/types.ts";
import { toCell, toScreen, visible } from "./detail/camera.ts";
import type { Camera, CameraInput } from "./detail/camera.ts";
import type { Env as HintEnv } from "./detail/hints.ts";
import {
  drawEdgeAlerts, drawEvening, drawFind, drawMarketCard, drawNetwork, drawTrip, drawVictory, edgeAlertAt, FIND_SECONDS, Guide, guideText, loadedTruckAt, VICTORY_SECONDS,
} from "./detail/hints.ts";
import { bindTouch, drawTouch, guardPage, Lessons, Loupe, onPress, ThumbBar, touchText, TouchTools, UndoStack, vibrate } from "./detail/mobile.ts";
import type { TouchHost } from "./detail/mobile.ts";
import type { Soundtrack } from "./detail/soundtrack.ts";
import { letters } from "./detail/letters.ts";
import { Title } from "./detail/title.ts";
import {
  bindCopy, countTrips, fillToast, MAP_NAMES, renderBest, renderTrips, RewardPanel, setIcon, tileState, toolHint, TripCounter, updateItemCount, updateRoadCount,
} from "./detail/ui.ts";
import { drawTerrain } from "./draw.ts";
import type { Renderer } from "./draw.ts";
import { Effects } from "./effects.ts";
import type { Delivery } from "./effects.ts";
import type { EventStream, PlayEvent } from "./events.ts";
import { bump, flyTo, warn } from "./feedback.ts";
import { key, pinLimit, samePoint } from "./geometry.ts";
import { VETERAN_TRIPS } from "./honours.ts";
import { Life } from "./life.ts";
import type { Env } from "./life.ts";
import { calm } from "./motion.ts";
import { findConnections, routePoints } from "./network.ts";
import type { Connections } from "./network.ts";
import {
  drawCursor, drawErasePlan, drawHover, drawMotorwayPlan, drawPlaces, drawRefused, drawRoadPlan, drawUnconnected, drawWave,
} from "./overlay.ts";
import { el, ITEM_NAMES, NETWORKS, setText } from "./panel.ts";
import type { Mode, Stats } from "./panel.ts";
import {
  aim, backupText, errorCell, explain, isBetter, lineCells, lockedText, MAPS, newConfig, parseBackup, parseResults, parseSave, planControl, planMotorway,
  planMotorwayEnd, planRemoval, planRoad, plural, readSeed, resultText, saveText, Session, shortage, straightPath, tracePath, worthKeeping,
} from "./play.ts";
import type { Result, Results, RoadPlan } from "./play.ts";

const SAVE_KEY = "apelsinovy-reis/game", BACKUP_KEY = "apelsinovy-reis/backup", RESULTS_KEY = "apelsinovy-reis/results";
const GUIDE_KEY = "apelsinovy-reis/guide"; // written after the first road of the first game
const SAVE_MS = 2000; // pause between saves while the clock runs
const TOAST_MS = 3500;
const REFUSED_MS = 400; // how long a rejected road stays on the map
const WAVE_MS = 1100;
const KEYS = -1; // the pointer id of the keyboard

const TOOLS = ["road", "erase", "light", "roundabout", "motorway"] as const;
type Tool = (typeof TOOLS)[number];
const PACES = [1, 2, 4, 8];
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
type Counter = "road" | Item;
const counterOf = (name: Counter): HTMLElement => el(`count-${name}`);

const objects = (obs: Observation): Point[] => [...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos])];

/** The market closest to the end of the game. */
const fullest = (obs: Observation): Building => [...obs.buildings].sort((a, b) => b.overflowTicks - a.overflowTicks)[0];

/** What the pressed pointer does. `path` holds the cells of a new road or of roads to erase. */
interface Gesture { tool: "road" | "erase"; path: Point[]; last: Point; pointer: number }

export function createPlayer(
  canvas: HTMLCanvasElement, renderer: Renderer, stream: EventStream, track: Soundtrack, stats: Stats, camera: Camera, cameraInput: CameraInput,
): Mode {
  const setup = el<HTMLDialogElement>("setup");
  let active = false;
  let session: Session | null = null;
  let history: Observation[] = []; // up to 4 last ticks, used to smooth the movement
  let fraction = 0; // part of the next tick already elapsed
  let pace = 1;
  let paused = true;
  let begun = false; // the clock has run since the game was opened
  let dirty = true;
  let tool: Tool = "road";
  let gesture: Gesture | null = null;
  let motorwayFrom: Point | null = null;
  let pressed: Point | null = null; // where a motorway drag started
  let pointer: Point | null = null; // in cell units, null outside the board
  let roadPlan: { path: Point[]; obs: Observation; plan: RoadPlan } | null = null;
  let toastUntil = 0;
  let unsaved = false;
  let savedAt = 0;
  const effects = new Effects();
  let life = new Life();
  let time = 0; // seconds of the running clock
  let lively = false; // the last frame showed an answer to an event
  let connections: Connections = { farms: new Map(), markets: new Set() };
  const greeted = new Set<number>(); // farms that had a way to their market before
  let waves: { points: Point[]; start: number }[] = [];
  let refused: { path: Point[]; plan: RoadPlan | null; cell: Point | null; start: number } | null = null;
  let actions = new UndoStack();
  const flying = new Map<Counter, number>(); // rewards on their way to a counter that does not show them yet
  let newBest = false;
  const rewards = new RewardPanel(el("offer"), [el("offer-0"), el("offer-1")]);
  const title = new Title(el("title-scene"));
  let cursor: Point | null = null; // the cell of the keyboard
  let market: Building | null = null; // the lost market that the camera still has to show
  const guide = new Guide(), lessons = new Lessons(), loupe = new Loupe();
  const buttons = Object.fromEntries(TOOLS.map((name) => [name, document.querySelector(`[data-tool="${name}"]`)])) as Record<Tool, HTMLElement>;
  let firstGame = false; // no road was ever built in this browser
  let network: Color | null = null; // the network under the pointer in the list
  let find: { id: number; start: number } | null = null; // the market of a message
  let trips = new TripCounter();
  let endedAt = 0; // when the game on screen ended
  let resultShown = false;
  let lastPlace: Camera["place"] | null = null; // where the player looked before watch mode

  // ---- Fingers. A mouse and a pen use the functions under "Controls" ----
  const touch = (): boolean => coarse.matches || document.body.dataset.touch === "yes"; // the last pointer was a finger
  const coarse = matchMedia("(pointer: coarse)");
  const host: TouchHost = {
    observation: () => (playable() ? session!.observation : null), tool: () => tool,
    size: () => camera.size, cellPx: () => camera.view.cell, toCells: (p) => toCell(camera.view, p),
    motorwayAt: (p) => renderer.motorwayAt(p), motorwayFrom: () => motorwayFrom,
    build(path) {
      const before = session!.observation;
      buildRoad(path);
      const built = session!.observation !== before, lesson = lessons.after(path, !built);
      if (lesson && built) say(lesson);
    },
    erase(cells, at) { pointer = at; erase(cells); }, place: placeControl, motorwayEnd: pickMotorwayEnd,
    pan(dx, dy) { camera.pan(dx, dy); dirty = true; }, changed() { dirty = true; },
    feel: (kind) => vibrate(kind, calm()),
    touched: (p) => openAlert(p),
    tapped(p) { greet(p); },
  };
  const finger = new TouchTools(host);
  const thumb = new ThumbBar(el("stage"), document.querySelector<HTMLElement>(".control")!, el("offer"), (action) => {
    if (action === "straight") finger.straight = !finger.straight;
    else if (action === "map") { finger.map = !finger.map; finger.drop(); }
    else if (action === "build") finger.build();
    else finger.drop();
    dirty = true;
  });

  // ---- Messages ----
  /** `color` puts the mark of a network in front of the text, `market` adds a button that shows it on the map. */
  function say(text: string, bad = false, color: Color | null = null, market: number | null = null): void {
    const toast = el("toast");
    fillToast(toast, text, color, market === null ? null : () => showMarket(market));
    toast.className = bad ? "play bad" : "play";
    toast.hidden = false;
    toastUntil = performance.now() + TOAST_MS;
  }

  function showMarket(id: number): void {
    const market = session?.observation.buildings.find((b) => b.id === id);
    if (!market) return;
    find = { id, start: performance.now() };
    camera.focus(market.pos, calm());
    dirty = true;
  }

  /** The sign of a full market at the edge of a closer view. */
  function openAlert(p: Point): boolean {
    const id = edgeAlertAt(session!.observation, visible(camera.view, camera.size), p, 1 / camera.view.cell);
    if (id !== null) showMarket(id);
    return id !== null;
  }

  /** Explains a rejected action: the text, the cell in the way and the stock that was too small. */
  function refuse(error: string, path: Point[] = [], text = explain(error)): void {
    say(text, true);
    const missing = shortage(error);
    if (missing) warn(counterOf(missing));
    const plan = path.length > 1 ? planRoad(session!.observation, path) : null;
    refused = { path, plan, cell: errorCell(error), start: performance.now() };
    dirty = true;
    track.reject();
    stream.emit({ type: "reject", error });
  }

  // ---- What happened ----
  /** Compares the state before and after one tick or command, starts the animations and reports the events. */
  function notice(before: Observation, path?: Point[]): void {
    const obs = session!.observation, now = performance.now();
    if (obs.tick > before.tick) track.step(before, obs, true);
    if (obs.score > before.score) trips.add(before, obs);
    for (const honour of life.see(obs, now / 1000, path)) {
      if (toastUntil > now) continue; // the other message matters more
      if (honour.type === "hundred") say(`${plural(honour.trips, "рейс", "рейса", "рейсов")}!`);
      else say(`Грузовик с листом на капоте сделал ${VETERAN_TRIPS} рейсов`, false, honour.color);
    }
    const events = effects.see(before, obs, now, (id) => renderer.loadAt(id), (id) => life.drive.pose(id, obs.tick)?.loaded ?? false);
    if (events.some((e) => e.type === "build" || e.type === "erase" || e.type === "newFarm" || e.type === "newMarket")) connect(now);
    for (const d of obs.status === "playing" ? [] : effects.flush()) land(d, now);
    for (const e of events) {
      if (e.type === "delivery") continue; // reported when the orange lands
      react(e);
      stream.emit(e);
    }
  }

  /** An orange reached its plate, or the game ended while it was on its way. */
  function land(delivery: Delivery, now: number): void {
    life.land(delivery, now / 1000);
    track.land(delivery.buildingId, session!.observation);
    stream.emit(delivery);
  }

  function react(e: PlayEvent): void {
    if (e.type === "newMarket") say(`Открылся рынок: ${NETWORKS[e.color]} сеть`, false, e.color, e.id);
    if (e.type === "overflowStart") say(`Рынок переполнен: ${NETWORKS[e.color]} сеть`, true, e.color, e.buildingId);
    if (e.type === "upgrade") {
      const b = session!.observation.buildings.find((x) => x.id === e.buildingId)!;
      say(`Рынок стал соковым цехом (${NETWORKS[e.color]} сеть): заказы вдвое чаще, лимит ${pinLimit(b)}`, false, e.color, e.buildingId);
    }
    if (e.type === "win" || e.type === "loss") newBest = saveResult();
  }

  /** Finds the ways of all farms. A farm that gets its first way shows it. */
  function connect(now: number | null): void {
    const obs = session!.observation;
    connections = findConnections(obs);
    for (const [id, way] of connections.farms) {
      if (greeted.has(id)) continue;
      greeted.add(id);
      if (now !== null) waves.push({ points: routePoints(way, obs.width, obs.height, obs.stage2!.motorways).slice(3, -3), start: now });
    }
  }

  // ---- Best results ----
  function results(): Results {
    try { return parseResults(localStorage.getItem(RESULTS_KEY)); } catch { return {}; } // storage is switched off
  }

  /** Keeps the result of a finished game. Returns true if it is the best one of its map. */
  function saveResult(): boolean {
    const { score, tick, status } = session!.observation, map = session!.config.map!, all = results();
    const result: Result = { won: status === "won", score, tick };
    if (!isBetter(result, all[map])) return false;
    const record = result.won || score > 0; // no orange is a result, but no record
    try { localStorage.setItem(RESULTS_KEY, JSON.stringify({ ...all, [map]: result })); } catch { /* the result is shown for now */ }
    return record;
  }

  // ---- Saved game ----
  function save(): void {
    if (!session || !unsaved) return;
    unsaved = false;
    savedAt = performance.now();
    try {
      localStorage.setItem(SAVE_KEY, saveText(session.log));
    } catch {
      say("Автосохранение не работает: браузер не даёт места", true);
    }
  }

  function restore(): void {
    let text: string | null = null;
    try { text = localStorage.getItem(SAVE_KEY); } catch { /* storage is switched off, saving reports it */ }
    if (text === null) return openSetup("title");
    try {
      const log = parseSave(text);
      if (!log) throw new Error("unknown format");
      const past = new UndoStack();
      start(new Session(createGame, log, (cmd, before, after) => past.restore(cmd, before, after)), past);
      openSetup("title"); // «Продолжить» leads to the game behind it
    } catch (error) {
      console.error(error);
      openSetup("title");
      el("setup-error").textContent = "Сохранённая партия не читается этой версией игры.";
    }
  }

  function start(next: Session, past = new UndoStack()): void {
    session = next;
    history = [];
    fraction = 0;
    paused = true;
    begun = false;
    effects.clear();
    life = Life.of(createGame, next.log);
    life.drive.pace = pace;
    time = 0;
    track.open(true);
    flying.clear();
    greeted.clear();
    waves = [];
    actions = past;
    cursor = market = null;
    refused = find = null;
    connect(null);
    newBest = false;
    if (next.observation.status !== "playing") saveResult();
    trips = new TripCounter(countTrips(createGame, next.log));
    resultShown = false;
    try { firstGame = localStorage.getItem(GUIDE_KEY) === null && next.observation.edges.length === 0; } catch { firstGame = false; }
    showStart();
    cancel();
    chooseTool("road");
  }

  /** Until the first road the farm and the market stay in sight, in every size of the window. */
  function showStart(): void {
    const obs = session!.observation;
    camera.start(objects(obs), obs.edges.length === 0 && obs.status === "playing");
  }

  // ---- The game that a new one replaced ----
  function backup(): ReturnType<typeof parseBackup> {
    try { return parseBackup(localStorage.getItem(BACKUP_KEY)); } catch { return null; }
  }
  const nameOf = (map: MapName, week: number, score: number): string => `${MAP_NAMES[map]}, неделя ${week}, ${plural(score, "апельсин", "апельсина", "апельсинов")}`;

  /** Puts the game on screen aside. A game that is over or has not begun stays out, so it never pushes a better one away. */
  function putAside(): void {
    if (!session || !worthKeeping(session.observation)) return;
    try { localStorage.setItem(BACKUP_KEY, backupText(session.log, session.observation)); } catch { console.warn("no room for the replaced game"); }
  }

  /** The replaced game comes back, and the game on screen takes its place. Nothing is lost, so there is no question. */
  function bringBack(): void {
    const old = backup();
    if (!old) return;
    const past = new UndoStack();
    let next: Session;
    try { next = new Session(createGame, old.log, (cmd, before, after) => past.restore(cmd, before, after)); } catch (error) {
      console.error(error);
      el("setup-error").textContent = "Прошлая партия не читается этой версией игры.";
      return;
    }
    if (session && worthKeeping(session.observation)) putAside(); else localStorage.removeItem(BACKUP_KEY);
    setup.close();
    start(next, past);
    unsaved = true;
    save();
    say(`Вернулась партия: ${nameOf(old.log.config.map!, old.week, old.score)}`);
  }

  // ---- New game ----
  /** `title` is the first screen of the page, `board` the dialog over a running game. */
  function openSetup(view: "title" | "board" = "board"): void {
    if (setup.open) return;
    setup.dataset.view = view;
    paused = true;
    cancel();
    el("setup-error").textContent = "";
    const obs = session?.observation, running = session && obs!.status === "playing" ? session : null, stay = el("setup-cancel"), go = el("setup-start");
    const first = view === "title" && running !== null; // «Продолжить» is the main button of the first screen
    stay.hidden = !session || (view === "title" && !running);
    stay.className = first ? "primary" : "plain";
    go.className = first ? "plain" : "primary";
    setText(stay.children[1] as HTMLElement, first ? "Продолжить" : "Отмена");
    setText(stay.children[2] as HTMLElement, first ? nameOf(running.config.map!, obs!.week, obs!.score) : "");
    setText(go.lastElementChild as HTMLElement, first ? "Новый рейс" : "Начать рейс");
    const old = backup(), back = el("setup-return");
    back.hidden = !old;
    if (old) setText(back, `Вернуть прошлую: ${nameOf(old.log.config.map!, old.week, old.score)}`);
    drawMaps();
    const best = results(), map = session?.config.map ?? "river";
    for (const node of setup.querySelectorAll<HTMLElement>("[data-best]")) {
      const name = node.dataset.best as MapName;
      renderBest(node, best[name]?.score, running?.config.map === name ? obs!.score : undefined);
    }
    const chosen = setup.querySelector<HTMLInputElement>(`[name=map][value="${map}"]`)!;
    chosen.checked = true;
    setup.showModal();
    if (view === "title") title.start();
    (view === "board" ? chosen : first ? stay : go).focus({ preventScroll: true });
    dirty = true;
  }

  /** Small pictures of the three maps. */
  function drawMaps(): void {
    MAPS.forEach((map, i) => {
      const small = setup.querySelectorAll<HTMLCanvasElement>(".maps canvas")[i];
      if (small.dataset.done) return;
      small.dataset.done = "yes";
      const obs = createGame(newConfig(map, 1)).observe(), ctx = small.getContext("2d")!;
      const cell = small.width / obs.width;
      ctx.setTransform(cell, 0, 0, cell, cell / 2, cell / 2);
      drawTerrain(ctx, { ...obs, houses: [], buildings: [] }, { x: -0.5, y: -0.5, w: obs.width, h: obs.height });
    });
  }

  function newGame(config: ReturnType<typeof newConfig>): void {
    putAside();
    start(new Session(createGame, { config, commands: [] }));
    unsaved = true;
    save();
    say("Сейчас пауза. Соедините ферму с рынком и нажмите «Начать».");
  }

  function readSetup(): ReturnType<typeof newConfig> | null {
    const map = MAPS.find((m) => m === setup.querySelector<HTMLInputElement>("[name=map]:checked")?.value)!;
    const seed = readSeed(el<HTMLInputElement>("seed").value, crypto.getRandomValues(new Uint32Array(1))[0]);
    if (seed === null) {
      el("setup-error").textContent = "Номер партии: целое число или пустое поле.";
      openHelp();
    }
    return seed === null ? null : newConfig(map, seed);
  }

  function openHelp(): void { el<HTMLDialogElement>("help").showModal(); }

  /** Starts the chosen game. A game that is not over stands in the way: the player decides about it first. */
  function askNew(): void {
    const config = readSetup();
    if (!config) return; // the dialog stays open with the reason
    const go = (): void => { setup.close(); newGame(config); };
    if (!session || !worthKeeping(session.observation)) return go();
    const { week, score } = session.observation, old = backup(), ask = el<HTMLDialogElement>("ask");
    el("ask-text").textContent = `Партия «${nameOf(session.config.map!, week, score)}» остановится. Её можно вернуть кнопкой в этом меню.`
      + (old ? ` Хранится только одна прошлая партия, поэтому «${nameOf(old.log.config.map!, old.week, old.score)}» исчезнет.` : "");
    el("ask-yes").onclick = () => { ask.close(); go(); };
    ask.showModal();
  }

  // ---- Commands ----
  /** Sends a command to the core. Shows the reason if it was rejected. */
  function send(cmd: Command): boolean {
    const before = session!.observation, result = session!.apply(cmd);
    if (result.ok) {
      unsaved = true;
      refused = null;
      actions.note(cmd, before, session!.observation);
      track.command(cmd, true, before);
      notice(before, cmd.type === "build" ? cmd.path : undefined);
      save();
    } else refuse(result.error!, cmd.type === "build" ? cmd.path : []);
    dirty = true;
    return result.ok;
  }

  function buildRoad(path: Point[]): void {
    if (!send({ type: "build", path })) return;
    camera.free();
    if (!firstGame) return;
    firstGame = false;
    try { localStorage.setItem(GUIDE_KEY, "done"); } catch { /* the guide comes again with the next visit */ }
  }

  function removeRoads(cells: Point[]): void {
    const { tilesLeft } = session!.observation;
    if (send({ type: "remove", cells })) showTiles(session!.observation.tilesLeft - tilesLeft, cells[cells.length - 1]);
  }

  /** The returned tiles fly from a cell to their counter. */
  function showTiles(count: number, cell: Point): void {
    const at = renderer.toPixels(cell), area = el("stage").getBoundingClientRect();
    flyTo([`+${count}`], { x: area.left + at.x, y: area.top + at.y }, counterOf("road"), () => bump(counterOf("road")));
  }

  /** Takes back the last road or item with the usual commands. Trucks on the way block it, then the reason is shown. */
  function undo(): void {
    const start = session!.observation, roads = new Map(start.roads.map((p) => [key(p), p]));
    let heard = false;
    const error = actions.undo(start, (cmd) => {
      const before = session!.observation, result = session!.apply(cmd);
      if (!result.ok) return result;
      if (!heard) track.command(cmd, true, before); // one action has one sound
      heard = true;
      notice(before, cmd.type === "build" ? cmd.path : undefined);
      return result;
    });
    dirty = true;
    if (session!.observation !== start) { unsaved = true; save(); }
    if (error) { say(error, true); track.reject(); return; }
    say("Последнее действие отменено");
    const back = session!.observation.tilesLeft - start.tilesLeft;
    for (const p of session!.observation.roads) roads.delete(key(p));
    const last = [...roads.values()].pop();
    if (back > 0 && last) showTiles(back, last);
  }

  function erase(cells: Point[]): void {
    const { stage2, roads } = session!.observation;
    const [cell] = cells;
    if (cells.length === 1) { // a click takes the item first and the road with the next click
      if (stage2!.controls.some((c) => samePoint(c.at, cell))) { send({ type: "unplace", at: cell }); return; }
      const end = stage2!.motorways.find((m) => samePoint(m.from, cell) || samePoint(m.to, cell))?.id;
      const id = end ?? (roads.some((r) => samePoint(r, cell)) ? null : renderer.motorwayAt(pointer ?? cell));
      if (id !== null) { send({ type: "removeMotorway", id }); return; }
    }
    const plan = planRemoval(session!.observation, cells);
    if (plan.cells.length > 0) removeRoads(plan.cells);
    if (plan.error && (plan.cells.length > 0 || cells.length === 1 || !plan.error.endsWith("is not a road"))) {
      refuse(plan.error, [], plan.cells.length > 0 ? `Убрано не всё. ${explain(plan.error)}` : explain(plan.error));
    }
  }

  function placeControl(item: "light" | "roundabout", at: Point): void {
    const known = session!.observation.stage2!.controls.find((c) => samePoint(c.at, at));
    send(known?.item === item ? { type: "unplace", at } : { type: "place", item, at });
  }

  function pickMotorwayEnd(cell: Point): void {
    if (!motorwayFrom) {
      const { inventory } = session!.observation.stage2!;
      const error = inventory.motorway < 1 ? "no motorway in the inventory" : planMotorwayEnd(session!.observation, cell);
      if (error) refuse(error); else motorwayFrom = cell;
      return;
    }
    if (samePoint(motorwayFrom, cell)) { motorwayFrom = null; return; }
    if (send({ type: "motorway", from: motorwayFrom, to: cell })) motorwayFrom = null;
  }

  /** The reward flies from its card to the counters, which change when it arrives. */
  function choose(option: 0 | 1): void {
    const reward = session?.observation.stage2?.offer?.[option];
    if (!reward || !rewards.ready(performance.now())) return;
    if (rewards.folded) { rewards.fold(false); return; } // a key must not choose what is out of sight
    const card = el(`offer-${option}`).getBoundingClientRect(), from = { x: card.x + card.width / 2, y: card.y + card.height / 2 };
    if (!send({ type: "choose", option })) return;
    const gains: [Counter, number][] = [["road", reward.tiles]];
    if (reward.item) gains.push([reward.item, reward.count]);
    gains.forEach(([name, count], i) => {
      const add = (n: number): void => { flying.set(name, (flying.get(name) ?? 0) + n); dirty = true; };
      if (calm()) { bump(counterOf(name)); return; }
      const picture = document.querySelector(name === "bridge" ? "#count-bridge svg" : `[data-tool="${name}"] svg`)!.cloneNode(true);
      const game = session;
      add(count);
      flyTo([picture, `+${count}`], { x: from.x + (gains.length > 1 ? i * 130 - 65 : 0), y: from.y }, counterOf(name), () => {
        if (session !== game) return; // another game was started meanwhile
        add(-count);
        bump(counterOf(name));
      });
    });
  }

  // ---- Controls ----
  const playable = (): boolean => active && session?.observation.status === "playing" && !setup.open;

  function cancel(): void {
    gesture = motorwayFrom = pressed = null;
    finger.drop();
    dirty = true;
  }

  function chooseTool(next: Tool): void {
    cancel();
    finger.map = false;
    tool = next;
    for (const name of TOOLS) buttons[name].setAttribute("aria-pressed", String(name === tool));
  }

  function togglePause(): void {
    if (!playable()) return;
    paused = !paused;
    begun = true;
    stream.emit({ type: "pause", paused });
    if (paused) save();
    dirty = true;
  }

  function setPace(next: number): void {
    pace = life.drive.pace = next;
    for (const b of document.querySelectorAll<HTMLElement>("[data-pace]")) b.setAttribute("aria-pressed", String(Number(b.dataset.pace) === pace));
  }

  const cellAt = (p: Point): Point | null => {
    const obs = session!.observation, cell = { x: Math.round(p.x), y: Math.round(p.y) };
    return cell.x >= 0 && cell.y >= 0 && cell.x < obs.width && cell.y < obs.height ? cell : null;
  };
  const position = (event: PointerEvent): Point => {
    const area = el("stage").getBoundingClientRect(); // the canvas fills the window, the camera counts from the stage
    return renderer.toCells(event.clientX - area.left, event.clientY - area.top);
  };

  function press(event: PointerEvent): void {
    if (!playable() || gesture || (event.button !== 0 && event.button !== 2)) return;
    pointer = position(event);
    if (openAlert(pointer)) return;
    const cell = cellAt(pointer);
    if (!cell) return;
    canvas.setPointerCapture(event.pointerId);
    begin(cell, event.pointerId, event.button === 2 || tool === "erase");
    if (tool === "motorway" && event.button === 0) pressed = cell;
  }

  /** The mouse or the keyboard uses the tool at `cell`, which `pointer` is in. */
  function begin(cell: Point, id: number, erases: boolean): void {
    dirty = true;
    if (erases) {
      motorwayFrom = null;
      gesture = { tool: "erase", path: [cell], last: pointer!, pointer: id };
    } else if (tool === "road") gesture = { tool, path: [aim(session!.observation, cell)], last: pointer!, pointer: id };
    else if (tool === "motorway") pickMotorwayEnd(cell);
    else if (tool !== "erase") placeControl(tool, cell);
  }

  function drag(event: PointerEvent): void {
    if (cursor && (event.movementX !== 0 || event.movementY !== 0)) dropCursor();
    if (!active || !session || cursor || (gesture && gesture.pointer !== event.pointerId)) return;
    pointer = position(event);
    dirty = true;
    follow(event.shiftKey);
  }

  /** The plan goes on to `pointer`. */
  function follow(straight: boolean): void {
    if (!session || !gesture || !pointer) return;
    const obs = session.observation, { path } = gesture;
    if (gesture.tool === "erase") {
      const a = cellAt(gesture.last), b = cellAt(pointer);
      if (a && b) for (const p of [a, ...lineCells(a, b)]) if (!path.some((q) => samePoint(p, q))) path.push(p);
    } else if (straight) gesture.path = straightPath(obs, path[0], pointer);
    else gesture.path = tracePath(obs, path, gesture.last, pointer);
    gesture.last = pointer;
  }

  function release(event: PointerEvent): void {
    if (gesture?.pointer === event.pointerId) finish();
    else if (pressed && motorwayFrom && samePoint(pressed, motorwayFrom)) { // a drag picks both ends
      const cell = cellAt(position(event));
      if (cell && !samePoint(cell, motorwayFrom)) pickMotorwayEnd(cell);
    }
    pressed = null;
    dirty = true;
  }

  function finish(): void {
    const { tool: used, path } = gesture!;
    gesture = null;
    dirty = true;
    if (used === "erase") erase(path);
    else if (path.length > 1) buildRoad(path);
    else if (pointer) greet(pointer);
  }

  // ---- Building with the keyboard: Enter shows the cursor, then it starts and ends an action. The arrows move the map without it ----
  function dropCursor(): void {
    if (gesture?.pointer === KEYS) gesture = null;
    cursor = pointer = null;
    dirty = true;
  }

  function useCursor(): void {
    if (!cursor) {
      const { w, h } = camera.size;
      delete document.body.dataset.touch;
      cursor = (pointer && cellAt(pointer)) ?? cellAt(toCell(camera.view, { x: w / 2, y: h / 2 })) ?? objects(session!.observation)[0];
      pointer = cursor;
      dirty = true;
    } else if (gesture) finish();
    else begin(cursor, KEYS, tool === "erase");
  }

  function moveCursor(dx: number, dy: number, straight: boolean): void {
    const { width, height } = session!.observation, { x, y } = cursor!;
    pointer = cursor = { x: Math.min(width - 1, Math.max(0, x + dx)), y: Math.min(height - 1, Math.max(0, y + dy)) };
    const at = toScreen(camera.view, cursor), edge = camera.view.cell, { w, h } = camera.size;
    if (at.x < edge || at.y < edge || at.x > w - edge || at.y > h - edge) camera.focus(cursor, calm());
    dirty = true;
    follow(straight);
  }

  /** A click on the scarecrow while the game is paused. */
  function greet(p: Point): void { if (paused && life.nature.hitsScarecrow(p)) life.nature.greet(performance.now() / 1000); }

  function pressKey(event: KeyboardEvent): void {
    if (!playable() || event.altKey) return;
    if (event.ctrlKey || event.metaKey) {
      if (event.code !== "KeyZ" || event.shiftKey || gesture || (event.target as HTMLElement).closest("input")) return;
      event.preventDefault();
      undo();
      return;
    }
    const { code } = event, target = event.target as HTMLElement, arrow = ARROWS[code];
    const digit = /^(?:Digit|Numpad)([1-5])$/.exec(code);
    if (digit) chooseTool(TOOLS[Number(digit[1]) - 1]);
    else if (code === "Escape") { if (cursor && !gesture && !motorwayFrom) dropCursor(); else cancel(); }
    else if (/^(Enter|NumpadEnter)$/.test(code) && !target.closest("button")) { if (!event.repeat) useCursor(); }
    else if (cursor && arrow) moveCursor(...arrow, event.shiftKey);
    else if (code === "KeyQ" || code === "KeyE") choose(code === "KeyQ" ? 0 : 1);
    else if (/^(Minus|NumpadSubtract|Equal|NumpadAdd)$/.test(code)) {
      const i = PACES.indexOf(pace) + (code === "Equal" || code === "NumpadAdd" ? 1 : -1);
      setPace(PACES[Math.min(PACES.length - 1, Math.max(0, i))]);
    } else if (cameraInput.key(code)) { /* the arrows moved a closer view */
    } else if (code === "Space" && !target.closest("button")) togglePause(); // a focused button keeps its own Space
    else return;
    event.preventDefault();
  }

  // ---- Drawing ----
  const cost = (plan: RoadPlan): string => plural(plan.tiles, "плитка", "плитки", "плиток")
    + (plan.bridges > 0 ? ` + ${plural(plan.bridges, "мост", "моста", "мостов")}` : "");

  function overlay(ctx: CanvasRenderingContext2D, view: Env): void {
    const obs = session!.observation, now = performance.now();
    const env = { ...view, view: visible(camera.view, camera.size), time: view.now, px: 1 / camera.view.cell }; // hints also move while the game is paused
    if (obs.status === "won") { drawEvening(ctx, view.view, null); drawVictory(ctx, (now - endedAt) / 1000, { ...env, view: view.view }); }
    if (obs.status === "lost") drawEvening(ctx, view.view, fullest(obs));
    if (obs.status !== "playing") return;
    if (network && obs.houses.some((h) => h.color === network)) drawNetwork(ctx, obs, network, { ...env, view: view.view });
    if (!gesture && !finger.plan) guide.draw(ctx, obs, firstGame, env);
    if (find) drawFind(ctx, obs, find.id, (now - find.start) / 1000, env);
    drawTools(ctx, obs, env, now);
    if (cursor) drawCursor(ctx, cursor);
    drawEdgeAlerts(ctx, obs, env);
  }

  function drawTools(ctx: CanvasRenderingContext2D, obs: Observation, env: HintEnv, now: number): void {
    for (const { points, start } of waves) drawWave(ctx, points, Math.min(1, (now - start) / WAVE_MS));
    drawUnconnected(ctx, obs, connections);
    if (refused) drawRefused(ctx, obs, refused.path, refused.plan, refused.cell, Math.min(1, (now - refused.start) / REFUSED_MS));
    if (drawTouch(ctx, obs, finger, now, env)) return;
    if (gesture?.tool === "road") {
      const { path } = gesture;
      if (roadPlan?.path !== path || roadPlan.obs !== obs) roadPlan = { path, obs, plan: planRoad(obs, path) };
      const { plan } = roadPlan;
      if (path.length === 1) drawHover(ctx, obs, path[0], "", false);
      else drawRoadPlan(ctx, obs, path, plan, plan.error ? explain(plan.error) : cost(plan));
      return;
    }
    if (gesture) {
      const plan = planRemoval(obs, gesture.path), back = plan.cells.length > 0 ? `вернётся ${plural(plan.cells.length, "плитка", "плитки", "плиток")}` : "";
      const text = [back, lockedText(obs, gesture.path, plan.cells)].filter(Boolean).join(", ");
      drawErasePlan(ctx, obs, gesture.path, plan.cells, text && text[0].toUpperCase() + text.slice(1));
      return;
    }
    if (tool === "light" || tool === "roundabout") {
      const item = tool, { controls } = obs.stage2!;
      drawPlaces(ctx, obs.roads.filter((p) => planControl(obs, item, p) === null));
      const cell = pointer && cellAt(pointer);
      if (cell && obs.roads.some((p) => samePoint(p, cell))) {
        const known = controls.some((c) => c.item === item && samePoint(c.at, cell));
        const error = known ? null : planControl(obs, item, cell);
        // The magnifier tells a finger the same, so the map stays free of the text.
        drawHover(ctx, obs, cell, finger.at ? "" : known ? "Вернуть в запас" : error ? explain(error) : "", error !== null);
      }
      return;
    }
    const cell = pointer && cellAt(pointer);
    if (motorwayFrom) {
      const to = cell ?? motorwayFrom, error = samePoint(to, motorwayFrom) ? null : planMotorway(obs, motorwayFrom, to);
      drawMotorwayPlan(ctx, obs, motorwayFrom, to, finger.at ? "" : samePoint(to, motorwayFrom) ? "Выберите второй конец" : error ? explain(error) : "1 магистраль", error !== null);
    } else if (cell) {
      const places = life.drive.poses(env.tick, env.calm), truck = loadedTruckAt(obs, pointer!, places);
      if (truck) drawTrip(ctx, obs, truck, places.get(truck.id)!, env);
      else if (!drawMarketCard(ctx, obs, cell, env)) drawHover(ctx, obs, tool === "road" ? aim(obs, cell) : cell, "", tool === "motorway" && planMotorwayEnd(obs, cell) !== null);
    }
  }

  /** One line for the map mode, the keyboard, the guide, the tiles or the tool, in this order. While a finger draws, its magnifier has the line. */
  function renderHint(obs: Observation): void {
    const next = guideText(obs, paused), { note } = tileState(obs.tilesLeft), hint = el("hint");
    const now = finger.map ? "Палец двигает карту. Чтобы строить, нажмите «Карта» ещё раз." : cursor ? (gesture ? "Стрелки ведут, Enter заканчивает, Esc отменяет." : "Стрелки двигают курсор, Enter ставит, Esc убирает.") : next;
    const text = obs.status !== "playing" || finger.at ? "" : now ?? (note || toolHint(tool, touch()));
    if (hint.textContent !== text) { hint.textContent = text; for (const fade of hint.getAnimations()) fade.currentTime = 0; } // a phone shows a new text for some seconds
    hint.className = now ? "now" : note ? "warn" : "";
  }

  function renderCamera(): void {
    const button = el("zoom-whole"), text = camera.isWhole ? "Приблизить к рынкам" : "Вся карта";
    setIcon(button, camera.isWhole ? "closer" : "whole");
    button.title = text;
    button.setAttribute("aria-label", text);
    el<HTMLButtonElement>("zoom-out").disabled = camera.isWhole;
  }

  function renderResult(obs: Observation): void {
    el("result").hidden = obs.status === "playing";
    if (obs.status === "playing") el("stage").removeAttribute("style");
    document.body.dataset.end = obs.status === "playing" ? "" : obs.status;
    if (obs.status === "playing" || resultShown) return;
    resultShown = true;
    endedAt = performance.now();
    renderTrips(el("result-trips"), trips.trips, new Set(obs.buildings.map((b) => b.color)));
    el("result-seed").textContent = String(session!.config.seed);
    const won = obs.status === "won", map = session!.config.map!, best = results()[map], full = fullest(obs);
    const name = won ? "ПОБЕДА" : "ЗАТОР";
    el("result-title").innerHTML = letters(name, { height: 62, weight: 3, gap: 1.2 });
    el("result-title").setAttribute("aria-label", won ? "Победа" : "Затор: апельсины не доехали");
    el("result-why").textContent = won ? "Все апельсины на рынках" : `Апельсины не доехали. Переполнен рынок, ${NETWORKS[full.color]} сеть`;
    el("result-text").textContent = `${plural(obs.score, "апельсин", "апельсина", "апельсинов")}, ${plural(obs.week, "неделя", "недели", "недель")}`;
    document.body.dataset.side = !won && full.pos.x > obs.width / 2 ? "left" : "right"; // the board of the result leaves the market in sight
    if (!won) market = full;
    el("result-best").textContent = newBest ? `Новый лучший результат карты «${MAP_NAMES[map]}»`
      : best && best.score > 0 ? `Лучший результат карты «${MAP_NAMES[map]}»: ${resultText(best)}` : "";
  }

  /** On a phone the board of the result covers much of the map. The stage gets the free part, so the camera shows the lost market there. */
  function makeRoom(): void {
    const stage = el("stage"), { left, top, width } = el("result").getBoundingClientRect();
    stage.removeAttribute("style");
    if (matchMedia("(max-width: 600px)").matches) stage.style.bottom = `${innerHeight - top}px`;
    else if (matchMedia("(max-height: 500px)").matches && width > 0) stage.style.right = `${innerWidth - left + 6}px`;
  }

  /** The state with the counters as the player sees them: without what is still in the air. */
  function shown(obs: Observation): Observation {
    const stage2 = obs.stage2!, inventory = { ...stage2.inventory };
    for (const [name, count] of flying) if (name !== "road") inventory[name] = Math.max(0, inventory[name] - count);
    return {
      ...obs, stage2: { ...stage2, inventory }, tilesLeft: Math.max(0, obs.tilesLeft - (flying.get("road") ?? 0)),
      score: obs.status === "playing" ? obs.score - effects.airborne : obs.score,
    };
  }

  function render(now: number): void {
    const obs = session?.observation;
    canvas.hidden = el("info").hidden = !obs;
    if (!obs) { thumb.update(finger, false); return; }
    const seen = shown(obs);
    stats.show(seen, session!.weekShare);
    updateRoadCount(buttons.road, seen.tilesLeft, seen.stage2!.inventory.bridge);
    for (const item of ["light", "roundabout", "motorway"] as const) updateItemCount(buttons[item], ITEM_NAMES[item], seen.stage2!.inventory[item]);
    const byFinger = document.body.dataset.touch === "yes", line = byFinger ? touchText(obs, finger, host, now) : null;
    if (byFinger) pointer = finger.target ?? finger.inspect;
    renderHint(obs);
    const pause = el<HTMLButtonElement>("pause");
    setText(pause.lastElementChild as HTMLElement, paused ? (begun ? "Дальше" : obs.tick > 0 ? "Продолжить" : "Начать") : "Пауза");
    const waiting = paused && obs.status === "playing" && !obs.stage2?.offer;
    document.body.dataset.clock = !paused ? "runs" : waiting ? "paused" : "stopped";
    el("paused").hidden = !waiting || obs.tick === 0; // before the start it would cover the first farm
    pause.disabled = obs.status !== "playing";
    rewards.update(obs, now);
    thumb.update(finger, obs.status === "playing");
    el<HTMLButtonElement>("undo").disabled = actions.size === 0 || obs.status !== "playing";
    const zoomHome = el("offer").hidden ? document.querySelector(".control")! : document.querySelector(".offer-head")!, zoom = document.querySelector(".zoom")!;
    if (zoom.parentElement !== zoomHome) zoomHome.prepend(zoom); // the map stays movable while a reward waits
    renderResult(obs);
    if (obs.status === "lost") makeRoom();
    const hovered = pointer && !gesture ? renderer.motorwayAt(pointer) : null;
    const started = performance.now();
    renderer.draw([...history.slice(0, -1), obs], fraction, {
      life, time, now, effects, paused: waiting,
      beat: paused || obs.stage2?.offer ? 0 : now / 1000 % 1,
      faded: new Set(hovered === null ? [] : [hovered]),
      building: gesture !== null || finger.drawing || motorwayFrom !== null,
      overlay,
    });
    if (renderer.ratio.note(performance.now() - started, window.devicePixelRatio)) dirty = true;
    if (market) { camera.focus(market.pos, calm()); market = null; dirty = true; } // after the first drawing the camera knows its new size
    renderCamera();
    loupe.update(canvas, finger.at, camera.view.cell, line);
    finger.drawn(now);
  }

  /** Runs the clock. A choice of a reward or the end of the game stops it. */
  function runClock(elapsed: number): void {
    if (paused || !session || session.observation.status !== "playing" || session.observation.stage2?.offer) return;
    fraction += elapsed * TICKS_PER_SECOND * pace; // after a stop it is 1: the trucks stand at the end of their tick, and the next one begins at once
    time += elapsed;
    const ticks = Math.floor(fraction);
    fraction -= ticks;
    for (let i = 0; i < ticks; i++) {
      const before = session.observation, result = session.apply({ type: "step", ticks: 1 });
      if (!result.ok) { paused = true; say(explain(result.error!), true); return; }
      unsaved = true;
      history = [...history.slice(-3), session.observation];
      notice(before);
      const { status, stage2 } = session.observation;
      if (status !== "playing" || stage2?.offer) {
        fraction = 1;
        if (status !== "playing") cancel();
        save();
        break;
      }
    }
    dirty = true;
  }

  function frame(now: number, elapsed: number): void {
    let landed = false;
    runClock(elapsed);
    if (finger.frame(now, elapsed)) dirty = true;
    if (unsaved && now - savedAt > SAVE_MS) save();
    if (toastUntil && now > toastUntil) { toastUntil = 0; el("toast").hidden = true; }
    const busy = effects.active || waves.length > 0 || refused !== null || life.busy(now / 1000);
    if (busy || lively || renderer.stale) dirty = true; // also once after the last one is over
    lively = busy;
    for (const delivery of effects.expire(now)) { land(delivery, now); landed = true; }
    waves = waves.filter((w) => now - w.start < WAVE_MS);
    if (refused && now - refused.start > REFUSED_MS) refused = null;
    const obs = session?.observation;
    if (find) { dirty = true; if (now - find.start > FIND_SECONDS * 1000) find = null; }
    if (obs && (guide.moves(obs, firstGame, calm()) || (obs.status === "won" && now - endedAt < VICTORY_SECONDS * 1000))) dirty = true;
    if (dirty) { dirty = false; render(now); }
    if (landed) bump(el("score"));
    if (!obs) return;
    const road = gesture?.tool === "road" ? gesture.path : finger.drawing && finger.plan?.kind === "road" ? finger.plan.path : null;
    track.draw(road, obs);
    track.frame(session!.observation, { paused, pointer });
  }

  // ---- Events ----
  const click = (id: string, action: () => void): void => onPress(el(id), action); // after a mouse click Space is the pause again
  bindCopy(el("result-copy"), () => String(session!.config.seed));
  const zoom = (move: () => void) => () => { move(); dirty = true; };
  click("zoom-in", zoom(() => camera.zoomBy(1.5, calm())));
  click("zoom-out", zoom(() => camera.zoomBy(1 / 1.5, calm())));
  click("zoom-whole", zoom(() => camera.toggle(objects(session!.observation), calm())));
  click("pause", togglePause);
  click("new-game", () => openSetup());
  click("undo", () => { if (playable()) undo(); });
  click("offer-0", () => choose(0));
  click("offer-1", () => choose(1));
  click("result-new", () => openSetup());
  click("result-again", () => newGame(session!.config));
  for (const name of TOOLS) onPress(buttons[name], () => chooseTool(name));
  for (const b of document.querySelectorAll<HTMLElement>("[data-pace]")) onPress(b, () => setPace(Number(b.dataset.pace)));
  el("setup-start").addEventListener("click", (event) => {
    event.preventDefault();
    askNew();
  });
  el("setup-return").addEventListener("click", bringBack);
  el("setup-help").addEventListener("click", openHelp);
  setup.addEventListener("cancel", (event) => { if (!session) event.preventDefault(); }); // there is no game to go back to
  // The first submit button of a form answers Enter, so this one is a plain button.
  el("setup-cancel").addEventListener("click", () => setup.close());
  setup.addEventListener("close", () => { // a second Esc closes the dialog in spite of preventDefault
    dirty = true;
    title.stop();
    if (!session && active) openSetup("title");
  });
  canvas.addEventListener("pointerdown", press);
  canvas.addEventListener("pointermove", drag);
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", cancel);
  canvas.addEventListener("pointerleave", () => { if (!cursor) pointer = null; dirty = true; });
  window.addEventListener("pointerdown", () => { if (cursor) dropCursor(); }, true);
  canvas.addEventListener("contextmenu", (event) => { if (active) event.preventDefault(); });
  bindTouch(canvas, finger);
  guardPage(canvas, {
    hidden() { if (active && !paused) togglePause(); save(); },
    turned() { finger.interrupt(); dirty = true; },
  });
  document.addEventListener("keydown", pressKey);
  window.addEventListener("pagehide", save);
  window.addEventListener("storage", (event) => { // the newer tab keeps the game, this one must not overwrite it
    if (event.key !== SAVE_KEY || !session) return;
    paused = true;
    unsaved = false;
    dirty = true;
    say("Партия открыта в другой вкладке. Здесь пауза.", true);
  });

  return {
    enter() {
      active = dirty = true;
      if (!session) restore();
      else if (session.observation.edges.length === 0) showStart();
      else if (lastPlace) camera.place = lastPlace;
    },
    leave() {
      active = false;
      paused = true;
      lastPlace = session && !camera.isWhole ? camera.place : null;
      el("stage").removeAttribute("style");
      pointer = null;
      cancel();
      save();
      if (setup.open) setup.close();
    },
    frame,
    redraw() { dirty = true; },
    cancel() { finger.interrupt(); gesture = pressed = null; dirty = true; }, // the first end of a motorway stays
    highlight(color) { network = color; dirty = true; },
    holds: () => gesture !== null || finger.at !== null,
  };
}
