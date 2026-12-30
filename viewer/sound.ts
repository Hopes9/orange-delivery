// Sound of the game. Every sound is computed here with Web Audio, there are no audio files.
// Top half: pure functions, an event becomes a list of voices (pitch, start, length, gain).
// Middle: the pulse, a time grid that all sounds of the map share. It is silent itself, there is no prepared track.
// Bottom half: the Sound class, which plays those voices and keeps volume, mute, pause and rate limits.
import { OVERFLOW_LIMIT } from "../src/types.ts";
import type { Building, Color, Point } from "../src/types.ts";

/** One oscillator or one noise burst. Times are in seconds, `at` counts from the start of the sound. */
export interface Voice {
  wave: "sine" | "triangle" | "sawtooth" | "noise";
  hz: number;                                   // pitch, for noise the middle of its band
  toHz?: number;                                // pitch at the end, when it slides
  at: number; length: number; attack: number;
  gain: number;
  band?: { hz: number; q: number };             // extra band-pass filter, for noise only `q` is used
}

export type SoundEvent =
  | { type: "delivery"; color: Color; big?: boolean } // `big`: the market is a juice works
  | { type: "departure" | "farm" | "market"; color: Color }
  | { type: "order"; color?: Color; big?: boolean }
  | { type: "upgrade" | "overflow" | "week" | "reward" | "reject" | "pause" | "resume" | "win" | "loss" }
  | { type: "creak"; level: number }
  | { type: "cell"; length: number; water: boolean }
  | { type: "build"; cells: number }
  | { type: "erase"; cells: number; motorway: boolean };
export type SoundName = SoundEvent["type"];

// ---- Notes: D major pentatonic, it has no semitones, so any two notes fit together ----
const SCALE = [0, 2, 4, 7, 9];
/** Pitch of a scale step. Step 0 is D4, step 5 is D5, step -5 is D3. */
export function pitch(step: number): number {
  const octave = Math.floor(step / 5);
  return 293.66 * 2 ** (octave + SCALE[step - octave * 5] / 12);
}
const NETWORK_STEP: Record<Color, number> = { blue: 3, green: 4, red: 5, purple: 6, yellow: 7 };
export function networkPitch(color: Color): number { return pitch(NETWORK_STEP[color]); }

const clamp01 = (x: number): number => (x > 0 ? Math.min(1, x) : 0); // NaN becomes 0

// ---- Building blocks ----
function tone(at: number, hz: number, length: number, gain: number, wave: Voice["wave"] = "triangle"): Voice {
  return { wave, hz, at, length, gain, attack: 0.006 };
}
function noise(at: number, hz: number, length: number, gain: number, q = 1): Voice {
  return { wave: "noise", hz, at, length, gain, attack: 0.002, band: { hz, q } };
}
/** A wooden crate put on the ground. */
function crate(at: number, hz: number, gain: number, length = 0.11): Voice[] {
  return [
    { wave: "sine", hz, toHz: hz * 0.55, at, length, attack: 0.003, gain },
    noise(at, hz * 4, 0.05, gain * 0.7),
  ];
}
/** Bell partials are not multiples of the pitch, high ones fade first. */
function bell(at: number, hz: number, gain: number): Voice[] {
  return [[1, 1, 1.1], [2.71, 0.4, 0.6], [5.15, 0.18, 0.25]]
    .map(([ratio, part, length]) => ({ ...tone(at, hz * ratio, length, gain * part, "sine"), attack: 0.003 }));
}

const RUSTLES = 8; // longest rustle of one erase
const TOP_CELL = 14; // the pitch of laid cells stops rising here

/** What an event sounds like. The same event always gives the same voices. */
export function voicesOf(event: SoundEvent): Voice[] {
  switch (event.type) {
    case "delivery": {
      const hz = networkPitch(event.color);
      return event.big // the works: a heavier crate, a longer note with a low octave and a glassy top
        ? [...crate(0, 125, 0.21, 0.15), tone(0.03, hz, 0.6, 0.15), tone(0.03, hz / 2, 0.35, 0.07, "sine"), tone(0.03, hz * 3, 0.3, 0.025, "sine")]
        : [...crate(0, 170, 0.2), tone(0.03, hz, 0.45, 0.17), tone(0.03, hz * 2, 0.22, 0.04, "sine")];
    }
    case "departure": { // a truck leaves its farm: a short low pluck, quieter than a delivery
      const hz = networkPitch(event.color) / 2;
      return [{ ...tone(0, hz, 0.16, 0.08), attack: 0.01 }, noise(0, 900, 0.03, 0.04)];
    }
    case "order": { // a slip of paper and a high note of the network
      const hz = event.color ? networkPitch(event.color) * 2 : pitch(8);
      return [noise(0, event.big ? 1700 : 2400, 0.03, 0.2), tone(0.01, hz, event.big ? 0.18 : 0.12, 0.07, "sine")];
    }
    case "farm": { // leaves, then the note of the network rises an octave
      const hz = networkPitch(event.color);
      return [
        { ...noise(0, 1800, 0.25, 0.09), toHz: 3600, attack: 0.08 },
        tone(0.05, hz / 2, 0.3, 0.13), tone(0.19, hz, 0.42, 0.13),
      ];
    }
    case "market": // a stall is put up, the last note is the network
      return [
        ...crate(0, 150, 0.22), ...crate(0.12, 190, 0.18),
        tone(0.24, pitch(0), 0.4, 0.13), tone(0.36, pitch(3), 0.4, 0.13), tone(0.48, networkPitch(event.color), 0.6, 0.15),
      ];
    case "upgrade": // juice bubbles over four rising notes
      return [
        ...[0, 0.13, 0.26, 0.39].map((at, i) => tone(at, pitch([3, 5, 7, 8][i]), i === 3 ? 0.7 : 0.3, 0.13)),
        ...[0.06, 0.2, 0.31, 0.47, 0.55].map((at, i): Voice =>
          ({ wave: "sine", hz: 260 + 45 * i, toHz: 620 + 90 * i, at, length: 0.09, attack: 0.02, gain: 0.08 })),
      ];
    case "overflow": // a falling pair, twice, over a strained crate
      return [
        tone(0, pitch(3), 0.22, 0.17), tone(0.16, pitch(1), 0.3, 0.17),
        tone(0.42, pitch(3), 0.22, 0.14), tone(0.58, pitch(1), 0.4, 0.14),
        ...voicesOf({ type: "creak", level: 0.5 }),
      ];
    case "creak": { // wood slips in jerks, so the source is a slow saw wave heard through a narrow band
      const level = clamp01(event.level);
      return [0, 0.07].map((at, i): Voice => ({
        wave: "sawtooth", hz: 62 + 30 * level + 14 * i, toHz: 88 + 40 * level + 14 * i, at, length: 0.12, attack: 0.03,
        gain: 0.3 + 0.2 * level, band: { hz: 620 + 260 * level + 180 * i, q: 5 },
      }));
    }
    case "week": return [0, 0.4, 0.8].flatMap((at, i) => bell(at, pitch(5), i === 2 ? 0.16 : 0.13));
    case "reward":
      return [...crate(0, 140, 0.2), tone(0.06, pitch(3), 0.25, 0.13), tone(0.16, pitch(5), 0.25, 0.13), tone(0.26, pitch(6), 0.5, 0.14)];
    case "cell": {
      const hz = pitch(Math.max(0, Math.min(TOP_CELL, Math.floor(event.length) || 1) - 1));
      return event.water // a plank: an octave lower and longer
        ? [tone(0, hz / 2, 0.12, 0.17), noise(0, 420, 0.05, 0.25)]
        : [tone(0, hz, 0.08, 0.15), noise(0, 2000, 0.02, 0.2)];
    }
    case "build": { // a longer road lands lower, longer and louder
      const size = clamp01((event.cells - 1) / 15);
      return [...crate(0, 210 - 70 * size, 0.18 + 0.1 * size, 0.11 + 0.09 * size), tone(0.05, pitch(0), 0.16, 0.07), tone(0.05, pitch(3), 0.2, 0.06)];
    }
    case "erase": {
      const count = Math.max(1, Math.min(RUSTLES, Math.floor(event.cells) || 1));
      const gravel = Array.from({ length: count }, (_, i) => noise(i * 0.045, [2100, 2900, 1700, 2500][i % 4], 0.08, 0.42 - 0.02 * i, 0.8));
      if (!event.motorway) return gravel;
      return [...gravel, { ...tone(0, 98, 0.6, 0.24), toHz: 73, attack: 0.02 }, { ...tone(0.03, 196, 0.3, 0.08), toHz: 147 }];
    }
    case "reject": return [0, 0.13].flatMap((at) => [...crate(at, 125, 0.26), tone(at, 250, 0.05, 0.05)]);
    case "pause": return [tone(0, pitch(5), 0.1, 0.09), tone(0.09, pitch(3), 0.16, 0.09)];
    case "resume": return [tone(0, pitch(3), 0.1, 0.09), tone(0.09, pitch(5), 0.16, 0.09)];
    case "win":
      return [
        ...[0, 4, 3, 6, 5].map((step, i) => tone(i * 0.17, pitch(step), 0.4, 0.14)),
        ...[0, 3, 5, 7, 10].map((step, i) => tone(0.95 + i * 0.03, pitch(step), 1.5, 0.09)),
        ...bell(0.95, pitch(5), 0.07),
      ];
    case "loss": // three crates fall, the notes go down
      return [
        ...[0, 0.3, 0.6].flatMap((at, i) => crate(at, 160 - 25 * i, 0.24)),
        ...[4, 3, 1].map((step, i) => tone(0.05 + i * 0.3, pitch(step), 0.4, 0.13)),
        tone(0.95, pitch(-5), 1.2, 0.17), tone(0.95, pitch(-2), 1.2, 0.09),
      ];
  }
}

/** Seconds from the start of a sound to the end of its last voice. */
export function lengthOf(voices: Voice[]): number { return Math.max(0, ...voices.map((v) => v.at + v.length)); }

// ---- Rate limits ----
/** `gap`: least time between two starts. `wait`: how long a sound may be put off, a later one is dropped. */
export const PACE: Record<SoundName, { gap: number; wait: number }> = {
  delivery: { gap: 0.1, wait: 0.18 }, // also at most DELIVERIES a second
  departure: { gap: 0.75, wait: 0.18 }, // on an empty map, a full one has 0.5 s less
  order: { gap: 0.3, wait: 0.18 }, farm: { gap: 0.3, wait: 0.6 }, market: { gap: 0.5, wait: 1 }, upgrade: { gap: 0.5, wait: 1 },
  overflow: { gap: 1.2, wait: 0.18 }, creak: { gap: 0.2, wait: 0 }, week: { gap: 2, wait: 0.18 }, reward: { gap: 0.3, wait: 0 },
  cell: { gap: 0.04, wait: 0.12 }, build: { gap: 0.1, wait: 0 }, erase: { gap: 0.045, wait: 0.12 }, reject: { gap: 0.3, wait: 0 },
  pause: { gap: 0.15, wait: 0 }, resume: { gap: 0.15, wait: 0 }, win: { gap: 3, wait: 0 }, loss: { gap: 3, wait: 0 },
};
/** Most delivery notes in any second. */
export const DELIVERIES = 6;
/** The map plays these, so they start on the pulse. Answers to the player and creaks start at once. */
const ON_PULSE = new Set<SoundName>(["delivery", "departure", "order", "farm", "market", "upgrade", "overflow", "week"]);
const TINY = 1e-6; // clock times are sums of fractions

/**
 * When the next sound of this kind may start, null when it has to be dropped.
 * `starts` are the earlier starts of the same kind, the latest is last. Without `pulse` the grid is ignored.
 */
export function startTime(name: SoundName, starts: readonly number[], now: number, pulse?: Pulse): number | null {
  const { wait } = PACE[name], gap = PACE[name].gap - (name === "departure" ? 0.5 * (pulse?.busy ?? 0) : 0);
  let at = Math.max(now, (starts.at(-1) ?? -Infinity) + gap);
  if (name === "delivery") at = Math.max(at, (starts.at(-DELIVERIES) ?? -Infinity) + 1);
  if (pulse && ON_PULSE.has(name) && at - now <= wait) at = pulse.next(at);
  return at - now <= wait + TINY ? at : null;
}

// ---- Pulse ----
/** How busy the map is, 0 to 1: up to 40 trucks on the road give 0.7, weeks 1 to 12 give the other 0.3. */
export function busyness(trucks: number, week = 1): number {
  return 0.7 * clamp01(trucks / 40) + 0.3 * clamp01((week - 1) / 11);
}
/** Beats a minute: 84 on an empty map, 120 on a full one. */
export function tempoOf(busy: number): number { return Math.round(84 + 36 * clamp01(busy)); }
/** Seconds between two places where a sound may start, a quarter of a beat: 0.179 at 84, 0.125 at 120. */
export function stepOf(tempo: number): number { return 15 / tempo; }

const BAR = 16; // steps
const TEMPO_CHANGE = 6; // largest change from one bar to the next

/** The time grid of the map. The tempo changes only between bars, so places already given out stay on the grid. */
export class Pulse {
  busy = 0;
  #bars: { at: number; tempo: number }[] = []; // the current bar and those already given out after it

  /** First place on the grid at `time` or later. The first call starts the grid at `time`. */
  next(time: number): number {
    if (this.#bars.length === 0) this.#bars.push({ at: time, tempo: tempoOf(this.busy) });
    for (let i = 0; ; i++) {
      const { at, tempo } = this.#bars[i], end = at + BAR * stepOf(tempo);
      if (time <= end - TINY) return at + Math.max(0, Math.ceil((time - at) / stepOf(tempo) - TINY)) * stepOf(tempo);
      if (i === this.#bars.length - 1) {
        const change = tempoOf(this.busy) - tempo;
        this.#bars.push({ at: end, tempo: tempo + Math.max(-TEMPO_CHANGE, Math.min(TEMPO_CHANGE, change)) });
      }
    }
  }
  /** Call as time goes on: a bar takes the tempo of the map at its start, and old bars are forgotten. */
  follow(busy: number, now: number): void {
    if (this.#bars.length > 0) {
      this.next(now);
      while (this.#bars.length > 1 && this.#bars[1].at <= now) this.#bars.shift();
    }
    this.busy = clamp01(busy);
  }
  /** Beats a minute of the current bar. */
  get tempo(): number { return this.#bars[0]?.tempo ?? tempoOf(this.busy); }
  reset(): void { this.#bars = []; this.busy = 0; }
}

/** Most voices at once. Frequent sounds stop at 24, so rare ones always find room, and the end of a game most of all. */
export const MAX_VOICES = { minor: 24, usual: 40, clear: 64 } as const;
const MINOR = new Set<SoundName>(["delivery", "departure", "order", "creak", "cell", "erase"]);
/** These ignore the pause filter: they speak about the game as a whole. */
const CLEAR = new Set<SoundName>(["week", "reward", "win", "loss", "pause", "resume"]);
export function hasRoom(name: SoundName, sounding: number, added: number): boolean {
  return sounding + added <= MAX_VOICES[MINOR.has(name) ? "minor" : CLEAR.has(name) ? "clear" : "usual"];
}

// ---- Continuous sounds ----
/** Overflow of the market closest to a loss, 0 to 1. */
export function dangerLevel(buildings: Pick<Building, "overflowTicks">[]): number {
  return clamp01(Math.max(0, ...buildings.map((b) => b.overflowTicks)) / OVERFLOW_LIMIT);
}
/** Seconds between creaks: 2 at the start of the overflow arc, 0.25 at its end. */
export function creakInterval(level: number): number { return 2 * 8 ** -clamp01(level); }

/** Cells from the pointer to the nearest water. null: the map has no water. Infinity: the pointer is outside the board. */
export function waterDistance(pointer: Point | null, water: Point[] | undefined): number | null {
  if (!water?.length) return null;
  return pointer ? Math.min(...water.map((w) => Math.hypot(w.x - pointer.x, w.y - pointer.y))) : Infinity;
}
/** Quiet everywhere on a map with water, louder within 3 cells of it. */
export function waterGain(distance: number | null): number {
  return distance === null ? 0 : 0.025 + 0.055 * clamp01(1 - distance / 3);
}
/** The hum grows with every 5 trucks on the road and stops growing at 40. */
export function motorGain(trucks: number): number {
  return trucks > 0 ? 0.004 + 0.0025 * Math.min(8, Math.ceil(trucks / 5)) : 0;
}

// ---- Settings ----
export interface SoundSettings { volume: number; muted: boolean }
export const SOUND_KEY = "apelsinovy-reis/sound";
export const LEVELS = [0, 0.5, 0.9] as const; // the button: off, quiet, loud
const DEFAULT_SETTINGS: SoundSettings = { volume: LEVELS[1], muted: false };

export function parseSettings(text: string | null): SoundSettings {
  try {
    const { volume, muted } = JSON.parse(text ?? "") as SoundSettings;
    if (typeof volume === "number" && volume >= 0 && volume <= 1 && typeof muted === "boolean") return { volume, muted };
  } catch { /* nothing saved or damaged */ }
  return { ...DEFAULT_SETTINGS };
}
/** Gain at the output. Hearing is not linear, so the slider is squared. */
export function outputGain(s: SoundSettings): number { return s.muted ? 0 : clamp01(s.volume) ** 2; }

/** Last guard against clipping: straight up to 0.7, then bends and never passes 0.91. */
export function clipCurve(points = 2049): Float32Array<ArrayBuffer> {
  return Float32Array.from({ length: points }, (_, i) => {
    const x = (2 * i) / (points - 1) - 1, over = Math.abs(x) - 0.7;
    return over <= 0 ? x : Math.sign(x) * (0.7 + 0.25 * Math.tanh(over / 0.25));
  });
}

// ---- Place ----
/** Where an event happens. `pan` comes from panOf(), without it the sound is in the middle. `big`: a juice works. */
export interface Place { pan?: number; big?: boolean }
const WIDEST = 0.7; // the far ear always hears the event too
/** Stereo position of a column of the map: -0.7 at the left edge, 0.7 at the right one. */
export function panOf(x: number, width: number): number {
  return width > 1 ? WIDEST * (2 * clamp01(x / (width - 1)) - 1) : 0;
}

// ---- Playing ----
const OPEN_HZ = 18000;
const MUFFLED_HZ = 900;
const PAUSE_S = 0.2;
const IDLE = 0.4; // the hum is below the pause filter, so on pause it also gets quieter

interface Graph {
  ctx: AudioContext; noise: AudioBuffer;
  world: BiquadFilterNode; // muffled on pause
  mix: AudioNode; output: GainNode; water: GainNode; motors: GainNode;
}

export interface SoundOptions {
  /** Called once, inside the first `start()`. */
  createContext: () => AudioContext;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  page?: Pick<Document, "hidden" | "addEventListener"> | null;
}

/** Until `start()` every method is safe to call and does nothing audible. */
export class Sound {
  #options: SoundOptions;
  #settings: SoundSettings;
  #graph: Graph | null = null;
  #broken = false; // the browser refused to create a context
  #starts = new Map<SoundName, number[]>(); // the last starts of every kind
  #pulse = new Pulse();
  #ends: number[] = []; // end time of every voice still sounding
  #played = 0;
  #paused = false;
  #creakedAt: number | null = null; // null while no market overflows
  #water = 0;
  #motors = 0;

  constructor(options: SoundOptions) {
    this.#options = options;
    let saved: string | null = null;
    try { saved = options.storage?.getItem(SOUND_KEY) ?? null; } catch { /* storage is switched off */ }
    this.#settings = parseSettings(saved);
    options.page?.addEventListener("visibilitychange", () => this.#wake());
  }

  /**
   * Call from every click and key press: browsers refuse sound before that, and repeated calls are cheap.
   * The context needs a moment to run, so an event sent in the same handler as the first call is not heard.
   */
  start(): void {
    if (!this.#graph && !this.#broken) {
      try {
        this.#graph = this.#createGraph(this.#options.createContext());
      } catch (error) {
        this.#broken = true;
        console.warn("Sound is not available", error);
      }
    }
    this.#wake();
  }

  // ---- Events ----
  // `place` is optional everywhere: without it a sound is in the middle and a market is a small one.
  delivery(color: Color, place?: Place): void { this.#play({ type: "delivery", color, big: place?.big }, place); }
  /** A truck left its farm for a market. */
  departure(color: Color, place?: Place): void { this.#play({ type: "departure", color }, place); }
  newOrder(color?: Color, place?: Place): void { this.#play({ type: "order", color, big: place?.big }, place); }
  newFarm(color: Color, place?: Place): void { this.#play({ type: "farm", color }, place); }
  newMarket(color: Color, place?: Place): void { this.#play({ type: "market", color }, place); }
  upgrade(place?: Place): void { this.#play({ type: "upgrade" }, place); }
  overflowStart(place?: Place): void { this.#play({ type: "overflow" }, place); }
  weekStart(): void { this.#play({ type: "week" }); }
  rewardChosen(): void { this.#play({ type: "reward" }); }
  /** A road being drawn grew by one cell. `length` is its length so far, `water` tells that the new cell is a bridge. */
  drawCell(length: number, water = false, place?: Place): void { this.#play({ type: "cell", length, water }, place); }
  /** The core accepted a construction. A light or a roundabout is 1 cell. */
  build(cells: number, place?: Place): void { this.#play({ type: "build", cells }, place); }
  erase(cells: number, motorway = false, place?: Place): void { this.#play({ type: "erase", cells, motorway }, place); }
  reject(): void { this.#play({ type: "reject" }); }
  win(): void { this.#play({ type: "win" }); }
  loss(): void { this.#play({ type: "loss" }); }

  /** Repeated calls do nothing, so both may follow the state of the page every frame. */
  pause(): void { this.#setPaused(true); }
  resume(): void { this.#setPaused(false); }

  // ---- States, call every frame ----
  /** `level` comes from dangerLevel(): 0 is calm, 1 is a loss. Creaks speed up with it. */
  overflowDanger(level: number, place?: Place): void {
    if (clamp01(level) === 0) { this.#creakedAt = null; return; }
    if (!this.#graph || this.#paused) return;
    const now = this.#graph.ctx.currentTime;
    this.#creakedAt ??= now; // overflowStart() has just sounded, so the first creak waits
    if (now - this.#creakedAt < creakInterval(level)) return;
    this.#creakedAt = now;
    this.#play({ type: "creak", level }, place);
  }
  /** `distance` comes from waterDistance(). */
  waterNear(distance: number | null): void {
    const gain = waterGain(distance);
    if (gain === this.#water) return;
    this.#water = gain;
    if (this.#graph) this.#glide(this.#graph.water.gain, gain, 0.4);
  }
  /** Number of trucks not at home. Together with the week it sets the tempo and how often departures are heard. */
  traffic(trucks: number, week = 1): void {
    this.#pulse.follow(busyness(trucks, week), this.#graph?.ctx.currentTime ?? 0);
    const gain = motorGain(trucks);
    if (gain === this.#motors) return;
    this.#motors = gain;
    this.#hum(0.8);
  }
  /** Another game was opened: background sounds stop, the pause is set without its sound. */
  reset(paused = false): void {
    this.overflowDanger(0);
    this.waterNear(null);
    this.traffic(0);
    this.#starts.clear();
    this.#pulse.reset();
    this.#setPaused(paused, true);
  }

  /** Beats a minute now. */
  get tempo(): number { return this.#pulse.tempo; }

  // ---- Settings ----
  get volume(): number { return this.#settings.volume; }
  get muted(): boolean { return this.#settings.muted; }
  /** Position of the three-step button: 0 off, 1 quiet, 2 loud. */
  get level(): 0 | 1 | 2 {
    const { volume, muted } = this.#settings;
    return muted || volume === 0 ? 0 : volume <= LEVELS[1] ? 1 : 2;
  }
  setVolume(volume: number): void { this.#change({ ...this.#settings, volume: clamp01(volume) }); }
  setMuted(muted: boolean): void { this.#change({ ...this.#settings, muted }); }
  /** Next step of the button, in a circle: quiet, loud, off. Returns the new step. */
  nextLevel(): 0 | 1 | 2 {
    const next = (this.level + 1) % 3;
    this.#change(next === 0 ? { ...this.#settings, muted: true } : { volume: LEVELS[next], muted: false });
    return this.level;
  }

  #change(settings: SoundSettings): void {
    this.#settings = settings;
    if (this.#graph) this.#glide(this.#graph.output.gain, outputGain(settings), 0.05);
    try { this.#options.storage?.setItem(SOUND_KEY, JSON.stringify(settings)); } catch { /* the setting lasts until the page closes */ }
  }

  // ---- Inside ----
  /** A hidden page stops the context, a visible one runs it again. */
  #wake(): void {
    if (!this.#graph) return;
    const { ctx } = this.#graph;
    // No look at ctx.state: it lags behind when the page is hidden and shown quickly.
    (this.#options.page?.hidden ? ctx.suspend() : ctx.resume()).catch(() => { /* the next click tries again */ });
  }

  /** Moves a parameter to `value` in about `seconds`, without a click. */
  #glide(param: AudioParam, value: number, seconds: number): void {
    param.setTargetAtTime(value, this.#graph!.ctx.currentTime, seconds / 4);
  }

  #hum(seconds: number): void {
    if (this.#graph) this.#glide(this.#graph.motors.gain, this.#motors * (this.#paused ? IDLE : 1), seconds);
  }

  #setPaused(paused: boolean, quietly = false): void {
    if (paused === this.#paused) return;
    this.#paused = paused;
    this.#creakedAt = null;
    if (this.#graph) this.#glide(this.#graph.world.frequency, paused ? MUFFLED_HZ : OPEN_HZ, PAUSE_S);
    this.#hum(PAUSE_S);
    if (!quietly) this.#play({ type: paused ? "pause" : "resume" });
  }

  #play(event: SoundEvent, place?: Place): void {
    const graph = this.#graph;
    // A stopped context keeps its clock still: sounds sent to it would pile up and burst out later.
    if (!graph || graph.ctx.state !== "running" || this.#options.page?.hidden || outputGain(this.#settings) === 0) return;
    const now = graph.ctx.currentTime;
    const starts = this.#starts.get(event.type) ?? [];
    const at = startTime(event.type, starts, now, this.#pulse);
    if (at === null) return;
    const voices = voicesOf(event);
    this.#ends = this.#ends.filter((end) => end > now);
    if (!hasRoom(event.type, this.#ends.length, voices.length)) return;
    this.#starts.set(event.type, [...starts, at].slice(-DELIVERIES));
    let target: AudioNode = CLEAR.has(event.type) ? graph.mix : graph.world;
    if (place?.pan !== undefined) {
      const panner = graph.ctx.createStereoPanner(), level = graph.ctx.createGain();
      panner.pan.value = place.pan;
      level.gain.value = Math.SQRT2; // a panner lowers the middle by 3 dB, a sound without a place is not lowered
      panner.connect(level).connect(target);
      target = panner;
    }
    for (const voice of voices) this.#sing(graph, voice, at + voice.at, target);
  }

  #sing({ ctx, noise }: Graph, voice: Voice, at: number, target: AudioNode): void {
    const end = at + voice.length, envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(voice.gain, at + voice.attack);
    envelope.gain.exponentialRampToValueAtTime(voice.gain * 0.002, end - 0.005);
    envelope.gain.linearRampToValueAtTime(0, end);
    envelope.connect(target);

    let filter: BiquadFilterNode | null = null;
    if (voice.band) {
      filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(voice.band.hz, at);
      filter.Q.value = voice.band.q;
      filter.connect(envelope);
    }
    let source: AudioScheduledSourceNode, sliding: AudioParam;
    if (voice.wave === "noise") {
      const burst = ctx.createBufferSource();
      burst.buffer = noise;
      burst.loop = true;
      burst.start(at, (this.#played * 0.37) % noise.duration); // another piece of noise each time
      source = burst;
      sliding = filter!.frequency;
    } else {
      const osc = ctx.createOscillator();
      osc.type = voice.wave;
      osc.frequency.setValueAtTime(voice.hz, at);
      osc.start(at);
      source = osc;
      sliding = osc.frequency;
    }
    if (voice.toHz) sliding.exponentialRampToValueAtTime(voice.toHz, end);
    source.connect(filter ?? envelope);
    source.stop(end + 0.01);
    this.#ends.push(end);
    this.#played++;
  }

  /** voices -> world (pause filter) -> mix -> limiter -> guard -> volume -> speakers */
  #createGraph(ctx: AudioContext): Graph {
    const output = ctx.createGain();
    output.gain.value = outputGain(this.#settings);
    output.connect(ctx.destination);
    const guard = ctx.createWaveShaper();
    guard.curve = clipCurve();
    guard.connect(output);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 3;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    limiter.connect(guard);
    const mix = ctx.createGain();
    mix.connect(limiter);
    const world = ctx.createBiquadFilter();
    world.type = "lowpass";
    world.frequency.value = this.#paused ? MUFFLED_HZ : OPEN_HZ;
    world.Q.value = 0;
    world.connect(mix);

    const noise = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate), data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    // Water: a low band of noise that slowly swells and falls.
    const water = ctx.createGain(), swell = ctx.createGain(), depth = ctx.createGain(), tide = ctx.createOscillator();
    const stream = ctx.createBufferSource(), shore = ctx.createBiquadFilter();
    stream.buffer = noise;
    stream.loop = true;
    shore.type = "bandpass";
    shore.frequency.value = 520;
    shore.Q.value = 0.6;
    depth.gain.value = 0.35;
    tide.frequency.value = 0.17;
    tide.connect(depth).connect(swell.gain);
    water.gain.value = this.#water;
    stream.connect(shore).connect(swell).connect(water).connect(world);
    stream.start();
    tide.start();

    // Motors: three slightly mistuned low saw waves on D and A, with the buzz cut off.
    const motors = ctx.createGain(), hood = ctx.createBiquadFilter();
    hood.type = "lowpass";
    hood.frequency.value = 280;
    motors.gain.value = this.#motors * (this.#paused ? IDLE : 1);
    for (const hz of [73.4, 74.1, 110.3]) {
      const motor = ctx.createOscillator();
      motor.type = "sawtooth";
      motor.frequency.value = hz;
      motor.connect(hood);
      motor.start();
    }
    hood.connect(motors).connect(world);
    return { ctx, noise, world, mix, output, water, motors };
  }
}
