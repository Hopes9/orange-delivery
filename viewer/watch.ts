// Watch mode: plays saved games from the server, also while they are still being played.
import { createGame } from "../src/core.ts";
import { OVERFLOW_LIMIT, TICKS_PER_SECOND, WEEK_TICKS } from "../src/types.ts";
import type { Color, GameLog, Observation, Point, Reward } from "../src/types.ts";
import { visible } from "./detail/camera.ts";
import type { Camera } from "./detail/camera.ts";
import { drawMarketCard, drawNetwork, drawTrip, loadedTruckAt } from "./detail/hints.ts";
import type { Soundtrack } from "./detail/soundtrack.ts";
import type { Renderer } from "./draw.ts";
import { Effects } from "./effects.ts";
import { pinLimit } from "./geometry.ts";
import { Life } from "./life.ts";
import type { Env } from "./life.ts";
import { el, rewardText, setText } from "./panel.ts";
import type { Mode, Stats } from "./panel.ts";
import { isExtension, Replay } from "./replay.ts";
import type { Choice } from "./replay.ts";

const POLL_MS = 2000;
const FRAME_MS = 7; // the most time for the ticks of one frame, the rest waits for the next one
const MAX_WAIT = 24; // ticks that may wait
const CHOICE_MS = 4000; // how long a replayed choice stays on screen
const picker = el<HTMLSelectElement>("game");
const playButton = el<HTMLButtonElement>("play");
const restartButton = el<HTMLButtonElement>("restart");
const slider = el<HTMLInputElement>("timeline");
const live = el<HTMLInputElement>("live");
const showMotorways = el<HTMLInputElement>("motorways");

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

  async function getJson(url: string): Promise<any> {
    const response = await fetch(url);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
    return body;
  }

  async function refreshList(): Promise<void> {
    const games: { name: string; modified: number }[] = await getJson("/api/games");
    const key = JSON.stringify(games);
    if (picker.dataset.key === key) return;
    picker.dataset.key = key;
    picker.replaceChildren(...games.map((g) => {
      const time = new Date(g.modified).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
      return new Option(`${g.name} (${time})`, g.name);
    }));
    picker.disabled = games.length === 0;
    picker.value = name || games[0]?.name || "";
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
        if (!name && picker.value) await load(picker.value);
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
    if (!replay) return picker.disabled ? "В папке games нет партий" : "";
    const rejected = scan?.errors[0];
    if (rejected) return `Ядро отклонило команду ${rejected.index + 1}: ${rejected.error}`;
    const obs = replay.observation;
    if (obs.status === "lost") {
      const full = obs.buildings.find((b) => b.overflowTicks >= OVERFLOW_LIMIT);
      return full ? `Рынок (${full.pos.x}, ${full.pos.y}) переполнено на такте ${obs.tick}` : "";
    }
    const upgraded = obs.buildings.find((b) => effects.share("upgrade", b.id, performance.now()) !== null);
    if (upgraded) return `Рынок (${upgraded.pos.x}, ${upgraded.pos.y}) стал соковым заводом: лимит ${pinLimit(upgraded)}, заказы вдвое чаще`;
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
    setText(playButton, playing ? "Пауза" : "Пуск");
    playButton.disabled = restartButton.disabled = slider.disabled = !obs;
    canvas.hidden = el("info").hidden = !obs;
    if (!obs) return;
    life.see(obs, now / 1000); // builds and jumps
    stats.show(obs, obs.tick % WEEK_TICKS / WEEK_TICKS, `${obs.tick} / ${total}`);
    el("motorways-label").hidden = !obs.stage2;
    renderChoice(obs);
    slider.max = String(total);
    slider.value = String(obs.tick);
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
        if (fraction === 1) fraction = 0; // continues after the end of a live log
        fraction += elapsed * TICKS_PER_SECOND * speed;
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

  picker.addEventListener("change", () => void load(picker.value));
  playButton.addEventListener("click", togglePlay);
  restartButton.addEventListener("click", () => { seek(0); playing = true; });
  slider.addEventListener("input", () => seek(Number(slider.value)));
  live.addEventListener("change", () => { if (live.checked) playing = true; dirty = true; });
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-speed]")) {
    button.addEventListener("click", () => {
      speed = life.drive.pace = Number(button.dataset.speed);
      for (const b of document.querySelectorAll("[data-speed]")) b.setAttribute("aria-pressed", String(b === button));
    });
  }
  showMotorways.addEventListener("change", () => { dirty = true; });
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
    if (!active || event.code !== "Space" || (event.target as HTMLElement).closest("button, select, input[type=checkbox]")) return;
    event.preventDefault();
    togglePlay();
  });

  /** Loads the list of games when the mode is opened for the first time. */
  async function start(): Promise<void> {
    if (started) return;
    started = true;
    try {
      await refreshList();
      if (picker.value) await load(picker.value);
    } catch (error) {
      failure = `Просмотр не запущен: ${(error as Error).message}`;
      dirty = true;
    }
    void poll();
  }

  return {
    enter() { active = dirty = true; document.body.dataset.end = ""; camera.showAll(); void start(); },
    leave() { active = false; hovered = pointer = null; },
    frame,
    redraw() { dirty = true; },
    cancel() {},
    highlight(color) { network = color; dirty = true; },
  };
}
