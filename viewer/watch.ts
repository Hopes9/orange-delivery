// Watch mode: plays saved games from the server, also while they are still being played.
import { createGame } from "../src/core.ts";
import { OVERFLOW_LIMIT, TICKS_PER_SECOND, WEEK_TICKS } from "../src/types.ts";
import type { Color, GameLog, Observation, Point, Reward } from "../src/types.ts";
import { visible } from "./detail/camera.ts";
import type { Camera } from "./detail/camera.ts";
import { drawMarketCard, drawNetwork, drawTrip, loadedTruckAt } from "./detail/hints.ts";
import type { Soundtrack } from "./detail/soundtrack.ts";
import { onPress } from "./detail/mobile.ts";
import { parseRecords, recordOf, recordText, weekText } from "./detail/ui.ts";
import type { RecordInfo } from "./detail/ui.ts";
import type { Renderer } from "./draw.ts";
import { Effects } from "./effects.ts";
import { pinLimit } from "./geometry.ts";
import { Life } from "./life.ts";
import type { Env } from "./life.ts";
import { el, NETWORKS, rewardText, setText } from "./panel.ts";
import type { Mode, Stats } from "./panel.ts";
import { isExtension, Replay } from "./replay.ts";
import type { Choice } from "./replay.ts";

const POLL_MS = 2000;
const FRAME_MS = 7; // the most time for the ticks of one frame, the rest waits for the next one
const MAX_WAIT = 24; // ticks that may wait
const CHOICE_MS = 4000; // how long a replayed choice stays on screen
const RECORDS_KEY = "apelsinovy-reis/records"; // what the list says about every file, so each one is played only once
const SCAN_TICKS = 60, SCAN_MS = 6; // the list is filled in short pieces between the frames
const picker = el<HTMLButtonElement>("game");
const list = el("games");
const playButton = el<HTMLButtonElement>("play");
const restartButton = el<HTMLButtonElement>("restart");
const slider = el<HTMLInputElement>("timeline");
/** A switch of the menu. The state is in the markup, so the page and the code cannot differ. */
class Switch {
  private readonly button: HTMLElement;
  constructor(id: string, changed: () => void) {
    this.button = el(id);
    onPress(this.button, () => { this.button.setAttribute("aria-checked", String(!this.checked)); changed(); });
  }
  get checked(): boolean { return this.button.getAttribute("aria-checked") === "true"; }
}

export function createWatch(canvas: HTMLCanvasElement, renderer: Renderer, track: Soundtrack, stats: Stats, camera: Camera): Mode {
  let active = false;
  let started = false;
  let name = "";
  let log: GameLog | null = null;
  let replay: Replay | null = null;
  let total = 0; // last tick of the log, found by playing it once
  let scan: Replay | null = null; // stays at the end of the log to measure appended commands
  let history: Observation[] = []; // up to 4 last ticks, used to smooth car movement
  let fraction = 0; // part of the next tick already elapsed
  let owed = 0; // whole ticks that a slow device has not played yet
  let speed = 1;
  let playing = false;
  let dirty = true;
  let loadId = 0;
  let failure = "";
  let shownChoice: Choice | null = null;
  let choiceUntil = 0;
  let hovered: number | null = null; // motorway under the pointer
  let pointer: Point | null = null; // in cell units, null outside the board
  let network: Color | null = null; // the network under the pointer in the list
  const effects = new Effects();
  let life = new Life();
  let time = 0; // seconds of the running record
  let lively = false; // the last frame showed an answer to an event
  let games: { name: string; modified: number }[] = [];
  let records: Record<string, RecordInfo> = {};
  try { records = parseRecords(localStorage.getItem(RECORDS_KEY)); } catch { /* without storage the list is made for every visit */ }
  const broken = new Set<string>(); // files that could not be played
  let scanning = false;
  const live = new Switch("live", () => { if (live.checked) playing = true; dirty = true; });
  const showMotorways = new Switch("motorways", () => { dirty = true; });

  async function getJson(url: string): Promise<any> {
    const response = await fetch(url);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
    return body;
  }

  async function refreshList(): Promise<void> {
    const next: typeof games = await getJson("/api/games");
    if (JSON.stringify(next) === JSON.stringify(games)) return;
    games = next;
    renderList();
    void describe();
  }

  const recordFor = ({ name: file, modified }: { name: string; modified: number }): RecordInfo | null => (records[file]?.modified === modified ? records[file] : null);

  /** Plays the unknown files to their end, a few ticks at a time, and writes the result into the list. */
  async function describe(): Promise<void> {
    if (scanning) return;
    scanning = true;
    for (let next = nextUnknown(); next && active; next = nextUnknown()) {
      const { name: file, modified } = next;
      try {
        const game: GameLog = await getJson(`/api/games/${file}`), run = new Replay(createGame, game);
        while (!run.atEnd && active) {
          const from = performance.now();
          while (!run.atEnd && performance.now() - from < SCAN_MS) run.advance(SCAN_TICKS);
          await new Promise((done) => setTimeout(done, 20));
        }
        if (run.atEnd) remember(file, recordOf(modified, game.config.map, run.observation));
      } catch { broken.add(file); }
      renderList();
    }
    scanning = false;
  }
  const nextUnknown = () => games.find((g) => !recordFor(g) && !broken.has(g.name));

  function remember(file: string, record: RecordInfo): void {
    records = Object.fromEntries(Object.entries({ ...records, [file]: record }).filter(([known]) => games.some((g) => g.name === known)));
    try { localStorage.setItem(RECORDS_KEY, JSON.stringify(records)); } catch { /* see above */ }
  }

  /** Writes a record: the map with the week, the oranges and the end of the game. The name of the file stays hidden. */
  function fillRow(row: HTMLElement, game: { name: string; modified: number }): void {
    const record = recordFor(game), date = new Date(game.modified).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    const text = record ? recordText(record) : { title: broken.has(game.name) ? "Запись не читается" : "Запись", line: date, end: "" };
    row.replaceChildren(...(["b", "span", "em"] as const).map((tag, i) => {
      const part = document.createElement(tag);
      part.textContent = [text.title, text.line, text.end][i];
      return part;
    }));
    if (record) row.lastElementChild!.setAttribute("data-status", record.status);
    row.title = date;
  }

  function renderList(): void {
    const current = games.find((g) => g.name === name) ?? games[0], focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.name : null;
    picker.disabled = games.length === 0;
    if (current) {
      fillRow(picker, current);
      const [, line, end] = picker.children; // the button is narrow, so the end of the game stands in the second line
      if (end.textContent) line.textContent += `, ${end.textContent.toLowerCase()}`;
      end.remove();
    } else picker.textContent = "Записей нет";
    list.replaceChildren(...games.map((game) => {
      const row = document.createElement("button");
      row.type = "button";
      row.dataset.name = game.name;
      row.setAttribute("aria-pressed", String(game === current));
      fillRow(row, game);
      row.addEventListener("click", () => { openList(false); void load(game.name); });
      return row;
    }));
    if (focused) list.querySelector<HTMLElement>(`[data-name="${focused}"]`)?.focus();
  }

  function openList(shown: boolean): void {
    if (shown === !list.hidden) return;
    list.hidden = !shown;
    picker.setAttribute("aria-expanded", String(shown));
    if (shown) list.querySelector<HTMLElement>("[aria-pressed=true]")?.focus(); else if (list.contains(document.activeElement) || active) picker.focus();
  }

  function open(next: GameLog): void {
    if (next.version !== 1) throw new Error(`версия файла ${next.version} не поддерживается`);
    const newScan = new Replay(createGame, next);
    newScan.advance(Infinity);
    replay = new Replay(createGame, next);
    scan = newScan;
    log = next;
    total = scan.tick;
    history = [];
    fraction = owed = 0;
    shownChoice = null;
    effects.clear();
    life = new Life();
    life.drive.pace = speed;
    time = 0;
    track.open(true);
  }

  async function load(gameName: string): Promise<void> {
    const id = ++loadId;
    name = gameName;
    renderList();
    try {
      const next = await getJson(`/api/games/${gameName}`);
      if (id !== loadId) return;
      open(next);
      playing = true;
      failure = "";
    } catch (error) {
      if (id !== loadId) return;
      log = replay = scan = null;
      failure = `Партия не загружена: ${(error as Error).message}`;
    }
    dirty = true;
  }

  async function poll(): Promise<void> {
    if (active && live.checked) {
      const id = loadId;
      try {
        await refreshList();
        if (!name && games.length > 0) await load(games[0].name);
        else if (name) {
          const next: GameLog = await getJson(`/api/games/${name}`);
          if (id === loadId && active && live.checked) {
            if (log && replay && scan && isExtension(log, next)) {
              const added = next.commands.slice(log.commands.length);
              if (added.length > 0) {
                scan.append(added);
                scan.advance(Infinity);
                const known = replay.choices.length;
                replay.append(added);
                if (replay.choices.length > known) showChoice(replay.choices.at(-1)!);
                total = scan.tick;
                log = next;
              }
            } else {
              open(next); // the file was replaced by a different game
              playing = true;
            }
            failure = "";
          }
        }
      } catch (error) {
        // The next poll retries: the file may have been read in the middle of a write.
        if (id === loadId) failure = `Нет обновления: ${(error as Error).message}`;
      }
      dirty = true;
    }
    setTimeout(poll, POLL_MS);
  }

  function seek(tick: number): void {
    if (!replay) return;
    replay.seek(tick);
    history = [];
    fraction = owed = 0;
    const last = replay.choices.at(-1);
    shownChoice = null;
    effects.clear();
    if (last?.tick === replay.tick) showChoice(last);
    dirty = true;
  }

  function showChoice(choice: Choice): void {
    shownChoice = choice;
    choiceUntil = performance.now() + CHOICE_MS;
    dirty = true;
  }

  function togglePlay(): void {
    if (!replay) return;
    if (!playing && replay.tick >= total && !live.checked) seek(0);
    playing = !playing;
    dirty = true;
  }

  function note(): string {
    if (failure) return failure;
    if (!replay) return "";
    if (scan && scan.errors.length > 0) return "Запись сделана другой версией игры, поэтому она расходится с партией";
    const obs = replay.observation;
    if (obs.status === "lost") {
      const full = obs.buildings.find((b) => b.overflowTicks >= OVERFLOW_LIMIT);
      return full ? `Затор: рынок переполнен, ${NETWORKS[full.color]} сеть` : "";
    }
    const upgraded = obs.buildings.find((b) => effects.share("upgrade", b.id, performance.now()) !== null);
    if (upgraded) return `Рынок стал соковым цехом (${NETWORKS[upgraded.color]} сеть): заказы вдвое чаще, лимит ${pinLimit(upgraded)}`;
    if (replay.atEnd && obs.stage2?.offer) return live.checked ? "Ждём выбора награды" : "Конец записи: награда не выбрана";
    if (replay.atEnd && obs.status === "playing") return live.checked ? "Ждём новых ходов" : "Конец записи";
    return "";
  }

  /** Both rewards of the pending offer or of the choice just replayed. */
  function renderChoice(obs: Observation): void {
    const offer: [Reward, Reward] | null = obs.stage2?.offer ?? shownChoice?.offer ?? null;
    const option = obs.stage2?.offer ? null : shownChoice?.option;
    const box = el("choice");
    box.hidden = !offer;
    if (!offer) return;
    el("choice-title").textContent = `Награда, неделя ${obs.stage2?.offer ? obs.week : shownChoice!.week}`;
    offer.forEach((reward, i) => {
      const card = el(`option-${i}`);
      card.className = option === i ? "chosen" : option === null ? "" : "passed";
      const what = rewardText(reward);
      card.textContent = what + (option === i ? "\n✓ Выбрано" : "");
    });
  }

  function overlay(ctx: CanvasRenderingContext2D, obs: Observation, view: Env): void {
    const env = { ...view, view: visible(camera.view, camera.size), time: view.now, px: 1 / camera.view.cell };
    if (network && obs.houses.some((h) => h.color === network)) drawNetwork(ctx, obs, network, { ...env, view: view.view });
    const places = life.drive.poses(env.tick, env.calm), truck = pointer && loadedTruckAt(obs, pointer, places);
    if (truck) drawTrip(ctx, obs, truck, places.get(truck.id)!, env);
    else if (pointer) drawMarketCard(ctx, obs, { x: Math.round(pointer.x), y: Math.round(pointer.y) }, env);
  }

  function render(now: number): void {
    const obs = replay?.observation;
    setText(el("note"), note());
    if (playButton.title !== (playing ? "Пауза" : "Пуск")) {
      playButton.title = playing ? "Пауза" : "Пуск";
      playButton.setAttribute("aria-label", playButton.title);
      setText(playButton.lastElementChild as HTMLElement, playButton.title);
      playButton.dataset.playing = String(playing);
    }
    playButton.disabled = restartButton.disabled = slider.disabled = !obs;
    canvas.hidden = el("info").hidden = !obs;
    if (!obs) return;
    life.see(obs, now / 1000); // builds and jumps
    const share = obs.tick % WEEK_TICKS / WEEK_TICKS;
    stats.show(obs, share);
    el("motorways").hidden = !obs.stage2;
    renderChoice(obs);
    slider.max = String(total);
    slider.value = String(obs.tick);
    slider.style.setProperty("--at", `${total > 0 ? obs.tick / total * 100 : 0}%`);
    slider.setAttribute("aria-valuetext", weekText(obs.week, share));
    // Builds and choices replace the observation without a tick, so the newest one is always taken from replay.
    renderer.draw([...history.slice(0, -1), obs], fraction,
      {
        life, time, now, effects, beat: playing ? now / 1000 % 1 : 0,
        faded: new Set((obs.stage2?.motorways ?? []).map((m) => m.id).filter((id) => !showMotorways.checked || id === hovered)),
        overlay: (ctx, env) => overlay(ctx, obs, env),
      });
  }

  function frame(now: number, elapsed: number): void {
    if (playing && replay) {
      if (replay.atEnd) {
        if (fraction !== 1) { fraction = 1; dirty = true; }
        if (!live.checked) { playing = false; dirty = true; }
      } else {
        fraction += elapsed * TICKS_PER_SECOND * speed; // after the end of a live log it is 1, so the next tick begins at once
        time += elapsed;
        const ticks = Math.floor(fraction) + owed;
        fraction -= ticks - owed;
        owed = 0;
        if (ticks > 0) {
          const known = replay.choices.length;
          if (history.length === 0) history = [replay.observation];
          // Every tick is played alone, because trucks drive from tick to tick. A slow device plays fewer of them.
          const started = performance.now();
          let done = 0;
          for (; done < ticks && !replay.atEnd && (done === 0 || performance.now() - started < FRAME_MS); done++) {
            const before = replay.observation;
            replay.advance(1);
            life.see(replay.observation, now / 1000);
            track.step(before, replay.observation, true);
            effects.see(before, replay.observation, performance.now(), (id) => renderer.loadAt(id), (id) => life.drive.pose(id, replay!.observation.tick)?.loaded ?? false);
            history = [...history.slice(-3), replay.observation];
          }
          if (!replay.atEnd) owed = Math.min(ticks - done, MAX_WAIT);
          if (replay.choices.length > known) showChoice(replay.choices.at(-1)!);
        }
        dirty = true;
      }
    }
    if (shownChoice && now > choiceUntil) { shownChoice = null; dirty = true; }
    const busy = effects.active || life.busy(now / 1000);
    if (busy || lively || renderer.stale) dirty = true; // also once after the last one is over
    lively = busy;
    for (const delivery of effects.expire(now)) {
      life.land(delivery, now / 1000);
      track.land(delivery.buildingId, replay!.observation);
    }
    if (dirty) { dirty = false; render(now); }
    if (replay) track.frame(replay.observation, { paused: !playing || replay.atEnd, pointer });
  }

  picker.addEventListener("click", () => openList(list.hidden));
  document.addEventListener("pointerdown", (event) => { if (!list.contains(event.target as Node) && !picker.contains(event.target as Node)) { list.hidden = true; picker.setAttribute("aria-expanded", "false"); } }, true);
  el("watch-dock").addEventListener("keydown", (event) => {
    if (event.code === "Escape") openList(false);
    const row = (event.target as HTMLElement).closest("#games button");
    const next = event.code === "ArrowDown" ? row?.nextElementSibling : event.code === "ArrowUp" ? row?.previousElementSibling : null;
    if (next) { event.preventDefault(); (next as HTMLElement).focus(); }
  });
  onPress(playButton, togglePlay);
  onPress(restartButton, () => { seek(0); playing = true; });
  slider.addEventListener("input", () => seek(Number(slider.value)));
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-speed]")) {
    onPress(button, () => {
      speed = life.drive.pace = Number(button.dataset.speed);
      for (const b of document.querySelectorAll("[data-speed]")) b.setAttribute("aria-pressed", String(b === button));
    });
  }
  function hover(id: number | null): void {
    if (id === hovered) return;
    hovered = id;
    dirty = true;
  }
  canvas.addEventListener("pointermove", (event) => {
    if (!active) return;
    const area = canvas.parentElement!.getBoundingClientRect(); // the stage
    pointer = renderer.toCells(event.clientX - area.left, event.clientY - area.top);
    hover(renderer.motorwayAt(pointer));
    dirty = true;
  });
  canvas.addEventListener("pointerleave", () => { pointer = null; hover(null); dirty = true; });
  document.addEventListener("keydown", (event) => {
    if (!active || event.code !== "Space" || (event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    togglePlay();
  });

  /** Loads the list of games when the mode is opened for the first time. */
  async function start(): Promise<void> {
    if (started) { void describe(); return; }
    started = true;
    try {
      await refreshList();
      if (games.length > 0) await load(games[0].name); else failure = "Записей пока нет";
    } catch (error) {
      console.warn(error);
      failure = "Записей здесь нет"; // for example on a site that has only the files of the game
      dirty = true;
    }
    void poll();
  }

  return {
    enter() { active = dirty = true; document.body.dataset.end = ""; camera.showAll(); void start(); },
    leave() { active = false; list.hidden = true; hovered = pointer = null; },
    frame,
    redraw() { dirty = true; },
    cancel() {},
    highlight(color) { network = color; dirty = true; },
  };
}
