// Light, clouds, rain, fog and wind of one week. The state follows from week and weekPart, so a replay looks the same.
import type { Observation, Point } from "../../src/types.ts";
import { key, smoothOutline, waterOutlines } from "../geometry.ts";
import type { Pose } from "../geometry.ts";
import { noise, traceClosed } from "../terrain.ts";
import { HOURS, OUTSIDE } from "./look.ts";

type Ctx = CanvasRenderingContext2D;
export interface Env {
  time: number; tick: number; week: number; weekPart: number; calm: boolean;
  view: { x: number; y: number; w: number; h: number };
}

const WEEK_SECONDS = 60; // WEEK_TICKS / TICKS_PER_SECOND from src/types.ts
const clamp = (v: number): number => Math.min(1, Math.max(0, v));
const seconds = (s: number): number => s / WEEK_SECONDS; // as a part of the week

// ---- Schedule ----
export interface Tint { r: number; g: number; b: number; a: number }
const MORNING = { r: 150, g: 150, b: 225 }, EVENING = { r: 255, g: 96, b: 60 };

/** Color over the land: cool at the start of the week, none in the middle, warm at the end. `a` is at most 0.08. */
export function daylight(weekPart: number): Tint {
  const p = clamp(weekPart);
  return p < 0.4 ? { ...MORNING, a: 0.08 * (1 - p / 0.4) } : { ...EVENING, a: 0.08 * clamp((p - 0.55) / 0.4) };
}

/** 0 by day, 1 in the evening. The morning starts at 0.45 and reaches the day after 9 seconds. */
export function darkness(weekPart: number): number {
  const p = clamp(weekPart);
  return Math.max(0.45 * (1 - clamp(p / 0.15)), clamp((p - 0.6) / 0.2));
}

/** Headlights: `end` replaces BEAM_END of draw.ts, `spread` is half the width there, `alpha` is the opacity at the lamp. */
export function beamLook(weekPart: number): { end: number; spread: number; alpha: number } {
  const d = darkness(weekPart), front = 0.33, length = 0.38; // TRUCK.length / 2, and the shortest beam
  return { end: front + length * (1 + d / 3), spread: 0.2 + d * 0.04, alpha: 0.05 + d * 0.51 };
}

/** The gradient for drawTrucks. */
export function beamGradient(ctx: Ctx, weekPart: number): CanvasGradient {
  const { end, alpha } = beamLook(weekPart), beam = ctx.createLinearGradient(0.33, 0, end, 0);
  beam.addColorStop(0, `rgba(255,226,150,${alpha})`);
  beam.addColorStop(1, "rgba(255,226,150,0)");
  return beam;
}

/** 0 to 3, one step per quarter of the week. Calm: always 2. Part of the key of the cached layers. */
export const shadowStep = ({ weekPart, calm }: { weekPart: number; calm: boolean }): number =>
  (calm ? 2 : Math.min(3, Math.floor(clamp(weekPart) * 4)));

/** Offset of a shadow for an object of height 1. The four hours are in look.ts. */
export const shadowOffset = (step: number): Point => HOURS[step].shadow;

const CLOUD_PERIOD = 30, CLOUD_SPEED = 2;
export const CLOUD_WIDTH = 6;

/** Centre of the cloud shadow, null between two clouds. It enters on the left every 30 seconds. */
export function cloudAt(map: string, time: number, width: number, height: number): Point | null {
  const index = Math.floor(time / CLOUD_PERIOD), x = (time - index * CLOUD_PERIOD) * CLOUD_SPEED - CLOUD_WIDTH;
  if (x > width + CLOUD_WIDTH) return null;
  const from = noise(`${map}/cloud${index}`) * (height - 4) + 2;
  return { x, y: from + (noise(`${map}/cloud${index}/drift`) - 0.5) * 4 * (x / width) };
}

const RAIN_EVERY = 4, RAIN_START = 0.35, RAIN_LENGTH = seconds(10), DRYING = seconds(15);

/** 0 to 1. It rains in every fourth week for 10 seconds, with one second to start and one to stop. */
export function rainAt(week: number, weekPart: number): number {
  const age = weekPart - RAIN_START;
  if (week % RAIN_EVERY !== 0 || age <= 0 || age >= RAIN_LENGTH) return 0;
  return clamp(Math.min(age, RAIN_LENGTH - age) / seconds(1));
}

/** Size of the puddles, 0 to 1. They fill during the rain and dry in the 15 seconds after it. */
export function puddleAt(week: number, weekPart: number): number {
  const age = weekPart - RAIN_START;
  if (week % RAIN_EVERY !== 0 || age <= 0) return 0;
  return age < RAIN_LENGTH ? age / RAIN_LENGTH : clamp(1 - (age - RAIN_LENGTH) / DRYING);
}

/** Density of the fog, 0 to 1. It rises for half a second and is gone after 8 seconds. */
export const fogAt = (weekPart: number): number =>
  clamp(weekPart / seconds(0.5)) * clamp((seconds(8) - weekPart) / seconds(6));

const GUST_START = 0.62, GUST_LENGTH = seconds(8);

/** Column of the front of the weekly gust, null when there is none. It runs from 4 cells left of the map to 6 right of it. */
export function gustFront(weekPart: number, width: number): number | null {
  const share = (weekPart - GUST_START) / GUST_LENGTH;
  return share <= 0 || share >= 1 ? null : -4 + share * (width + 10);
}

/** How strong the gust is at column `x`, 0 to 1. */
export const gustAt = (front: number, x: number): number => Math.exp(-(((x - front) / 1.7) ** 2));

// ---- Places ----
/** Changes only when something is built, spawned, placed or removed. Cheaper than a list of all cells. */
export function layoutKey(obs: Observation): string {
  let hash = 7;
  for (const { x, y } of obs.roads) hash = Math.imul(hash ^ (y * 64 + x), 16777619) ^ (hash >>> 13);
  const { map = "plain", controls = [], motorways = [] } = obs.stage2 ?? {};
  for (const { at, item } of controls) hash = Math.imul(hash ^ (at.y * 64 + at.x + item.length * 4096), 16777619);
  for (const m of motorways) hash = Math.imul(hash ^ (m.from.y * 64 + m.from.x + m.to.x * 4096 + m.to.y * 262144), 16777619);
  return `${map} ${obs.width}x${obs.height} ${obs.roads.length} ${obs.edges.length} ${obs.houses.length} ${obs.buildings.length} ${hash}`;
}

/** Junctions with 3 or more roads. Roundabouts and cells of farms and markets have no puddle. */
export function puddleCells(obs: Observation): Point[] {
  const links = new Map<string, number>();
  for (const { a, b } of obs.edges) for (const p of [a, b]) links.set(key(p), (links.get(key(p)) ?? 0) + 1);
  const skip = new Set([...obs.houses.map((h) => h.pos), ...obs.buildings.map((b) => b.pos),
    ...(obs.stage2?.controls ?? []).filter((c) => c.item === "roundabout").map((c) => c.at)].map(key));
  return obs.roads.filter((p) => (links.get(key(p)) ?? 0) > 2 && !skip.has(key(p)));
}

/** Decks of the bridges as in drawBridges() of draw.ts, with their rails. */
function bridgeBoxes(obs: Observation): [number, number, number, number][] {
  return (obs.stage2?.bridges ?? []).map(({ cells }) => {
    const first = cells[0], last = cells[cells.length - 1];
    const horizontal = cells.length > 1 ? first.y === last.y
      : obs.edges.some(({ a, b }) => a.y === b.y && (key(a) === key(first) || key(b) === key(first)));
    const x = Math.min(first.x, last.x), y = Math.min(first.y, last.y), long = cells.length + 0.44;
    return horizontal ? [x - 0.72, y - 0.42, long, 0.84] : [x - 0.42, y - 0.72, 0.84, long];
  });
}

// ---- Drawing ----
interface Puddle extends Point { rx: number; ry: number; turn: number }
interface Track { x: number; y: number; angle: number; tick: number }
const DROPS = 80, RINGS = 22, TRACK_TICKS = 30, FOG_PAD = OUTSIDE, FOG_SCALE = 8, CLOUD_SCALE = 16;

/** Keeps the places of puddles, the wet tracks and two small pictures. */
export class Weather {
  private layout = "";
  private puddles: Puddle[] = [];
  private openWater: Point[] = []; // water without a road
  private decks: [number, number, number, number][] = [];
  private tracks: Track[] = [];
  private lastTick = 0;
  private fog: { name: string; image: HTMLCanvasElement } | null = null;
  private cloud: HTMLCanvasElement | null = null;
  private readonly drops = Array.from({ length: DROPS }, (_, i) => ({ x: noise(`drop${i}/x`), y: noise(`drop${i}/y`), v: 0.85 + noise(`drop${i}/v`) * 0.3 }));

  /** Call before drawing. `trucks` are the smoothed poses of trucks on roads, without those on motorways. */
  update(obs: Observation, env: Env, trucks: readonly Pose[]): void {
    const layout = layoutKey(obs);
    if (layout !== this.layout) {
      this.layout = layout;
      this.puddles = puddleCells(obs).map((p) => {
        const name = `puddle/${key(p)}/`;
        return {
          x: p.x + (noise(name + "x") - 0.5) * 0.14, y: p.y + (noise(name + "y") - 0.5) * 0.14,
          rx: 0.15 + noise(name + "rx") * 0.06, ry: 0.1 + noise(name + "ry") * 0.04, turn: noise(name + "turn") * Math.PI,
        };
      });
      const roads = new Set(obs.roads.map(key));
      this.openWater = (obs.stage2?.water ?? []).filter((p) => !roads.has(key(p)));
      this.decks = bridgeBoxes(obs);
    }
    if (env.tick < this.lastTick) this.tracks = [];
    this.lastTick = env.tick;
    if (this.tracks.length > 0) this.tracks = this.tracks.filter((t) => env.tick - t.tick < TRACK_TICKS);
    if (puddleAt(env.week, env.weekPart) > 0.15) this.leaveTracks(trucks, env.tick);
  }

  /** Two strips behind every truck that has just crossed a puddle. */
  private leaveTracks(trucks: readonly Pose[], tick: number): void {
    for (const { x, y, angle } of trucks) {
      if (angle === null) continue;
      const wet = this.puddles.some((p) => {
        const dx = x - p.x, dy = y - p.y, far = Math.hypot(dx, dy);
        return far > 0.2 && far < 1.1 && dx * Math.cos(angle) + dy * Math.sin(angle) > 0;
      });
      if (wet && !this.tracks.some((t) => Math.hypot(t.x - x, t.y - y) < 0.12)) this.tracks.push({ x, y, angle, tick });
    }
  }

  /** Number of wet marks on the road now. */
  get trackCount(): number { return this.tracks.length; }

  /** Layer `belowCars`: tint, cloud shadow, puddles, tracks, rings on the water, fog. */
  below(ctx: Ctx, obs: Observation, env: Env): void {
    ctx.save();
    const { x, y, w, h } = env.view, { r, g, b, a } = daylight(env.weekPart), rain = rainAt(env.week, env.weekPart);
    if (a > 0.002) { ctx.fillStyle = `rgba(${r},${g},${b},${a})`; ctx.fillRect(x, y, w, h); }
    if (env.calm && rain > 0) { ctx.fillStyle = `rgba(0,0,0,${0.05 * rain})`; ctx.fillRect(x, y, w, h); }
    if (!env.calm) this.drawCloud(ctx, obs, env);
    this.drawPuddles(ctx, puddleAt(env.week, env.weekPart));
    this.drawTracks(ctx, env.tick);
    if (!env.calm && rain > 0) this.drawRings(ctx, env.time, rain);
    const fog = fogAt(env.weekPart);
    if (fog > 0 && obs.stage2) this.drawFog(ctx, obs, env, fog);
    ctx.restore();
  }

  /** Layer `aboveCars`: sparse slanted strokes of rain, below motorways, orders and the overflow ring. */
  above(ctx: Ctx, _obs: Observation, env: Env): void {
    const rain = rainAt(env.week, env.weekPart);
    if (env.calm || rain === 0) return;
    const { x, y, w, h } = env.view;
    ctx.save();
    ctx.beginPath();
    for (const d of this.drops) {
      const fall = (d.y + env.time * d.v * 11 / (h + 2)) % 1, top = y - 1 + fall * (h + 2);
      const left = x + ((d.x + 1 - fall * 0.25 * h / w) % 1) * w;
      ctx.moveTo(left, top);
      ctx.lineTo(left - 0.11, top + 0.44);
    }
    ctx.strokeStyle = `rgba(255,240,214,${0.3 * rain})`;
    ctx.lineWidth = 0.03;
    ctx.stroke();
    ctx.restore();
  }

  private drawCloud(ctx: Ctx, obs: Observation, env: Env): void {
    const at = cloudAt(obs.stage2?.map ?? "plain", env.time, obs.width, obs.height);
    if (!at) return;
    this.cloud ??= paintCloud();
    ctx.drawImage(this.cloud, at.x - CLOUD_WIDTH / 2, at.y - 2, CLOUD_WIDTH, 4);
  }

  private drawPuddles(ctx: Ctx, size: number): void {
    if (size <= 0) return;
    const shape = (dx: number, dy: number, scale: number, color: string): void => {
      ctx.beginPath();
      for (const p of this.puddles) {
        const c = Math.cos(p.turn), s = Math.sin(p.turn), rx = p.rx * scale, ry = p.ry * scale;
        ctx.moveTo(p.x + dx + c * rx, p.y + dy + s * rx);
        ctx.ellipse(p.x + dx, p.y + dy, rx, ry, p.turn, 0, Math.PI * 2);
        const bx = p.x + dx - s * rx * 0.75, by = p.y + dy + c * rx * 0.75; // a second, smaller lobe
        ctx.moveTo(bx + ry * 0.8, by);
        ctx.arc(bx, by, ry * 0.8, 0, Math.PI * 2);
      }
      ctx.fillStyle = color;
      ctx.fill();
    };
    const scale = 0.45 + size * 0.55, alpha = Math.min(1, size * 2.5);
    shape(0, 0, scale, `rgba(134,120,150,${0.42 * alpha})`);
    shape(-0.02, -0.025, scale * 0.6, `rgba(255,214,170,${0.22 * alpha})`);
  }

  private drawTracks(ctx: Ctx, tick: number): void {
    ctx.lineWidth = 0.045;
    for (let level = 0; level < 3; level++) { // three ages, each with its own opacity
      ctx.beginPath();
      let any = false;
      for (const t of this.tracks) {
        if (Math.min(2, Math.max(0, Math.floor((tick - t.tick) / TRACK_TICKS * 3))) !== level) continue;
        any = true;
        const c = Math.cos(t.angle), s = Math.sin(t.angle);
        for (const side of [-0.09, 0.09]) {
          const mx = t.x - s * side, my = t.y + c * side;
          ctx.moveTo(mx - c * 0.075, my - s * 0.075);
          ctx.lineTo(mx + c * 0.075, my + s * 0.075);
        }
      }
      if (!any) continue;
      ctx.strokeStyle = `rgba(150,130,150,${0.3 - level * 0.09})`;
      ctx.stroke();
    }
  }

  private drawRings(ctx: Ctx, time: number, rain: number): void {
    if (this.openWater.length === 0) return;
    ctx.strokeStyle = "#ffeccb";
    ctx.lineWidth = 0.03;
    for (let i = 0; i < RINGS; i++) {
      const clock = time / 0.9 + i / RINGS, round = Math.floor(clock), age = clock - round;
      const name = `ring${i}/${round}`, cell = this.openWater[Math.floor(noise(name) * this.openWater.length)];
      ctx.globalAlpha = 0.5 * rain * (1 - age);
      ctx.beginPath();
      ctx.ellipse(cell.x + (noise(name + "x") - 0.5) * 0.2, cell.y + (noise(name + "y") - 0.5) * 0.2, 0.03 + age * 0.15, 0.02 + age * 0.11, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /** The bridges are part of the ground, so their decks are cut out of the fog. */
  private drawFog(ctx: Ctx, obs: Observation, env: Env, fog: number): void {
    const { water, map } = obs.stage2!, name = `${map} ${obs.width}x${obs.height} ${water.length}`;
    if (this.fog?.name !== name) this.fog = { name, image: paintFog(obs) };
    ctx.save();
    if (this.decks.length > 0) {
      ctx.beginPath();
      ctx.rect(env.view.x, env.view.y, env.view.w, env.view.h);
      for (const deck of this.decks) ctx.rect(...deck);
      ctx.clip("evenodd");
    }
    ctx.globalAlpha = 0.75 * fog;
    const drift = env.calm ? 0 : Math.sin(env.time * 0.5) * 0.12, pad = FOG_PAD + 0.5;
    ctx.drawImage(this.fog.image, drift - pad, -pad, obs.width + FOG_PAD * 2, obs.height + FOG_PAD * 2);
    ctx.restore();
  }
}

/** One soft shape of five discs, 6 by 4 cells. Only the blurred shadow of the shape is inside the picture. */
function paintCloud(): HTMLCanvasElement {
  const image = document.createElement("canvas");
  image.width = CLOUD_WIDTH * CLOUD_SCALE;
  image.height = 4 * CLOUD_SCALE;
  const ctx = image.getContext("2d")!;
  ctx.shadowColor = "rgba(52,34,82,.2)";
  ctx.shadowBlur = 0.85 * CLOUD_SCALE;
  ctx.shadowOffsetX = image.width * 2;
  ctx.scale(CLOUD_SCALE, CLOUD_SCALE);
  ctx.beginPath();
  for (const [x, y, r] of [[1.4, 2.2, 0.65], [2.4, 1.6, 0.85], [3.3, 2.3, 0.95], [4.5, 1.9, 0.75], [2.2, 2.6, 0.7]]) {
    ctx.moveTo(x - CLOUD_WIDTH * 2 + r, y);
    ctx.arc(x - CLOUD_WIDTH * 2, y, r, 0, Math.PI * 2);
  }
  ctx.fill();
  return image;
}

/** Fog in the shape of the water with a few denser spots. It gets thinner towards the banks. */
function paintFog({ width, height, stage2 }: Observation): HTMLCanvasElement {
  const image = document.createElement("canvas");
  image.width = (width + FOG_PAD * 2) * FOG_SCALE;
  image.height = (height + FOG_PAD * 2) * FOG_SCALE;
  const ctx = image.getContext("2d")!, shore = new Path2D();
  ctx.setTransform(FOG_SCALE, 0, 0, FOG_SCALE, (FOG_PAD + 0.5) * FOG_SCALE, (FOG_PAD + 0.5) * FOG_SCALE);
  for (const outline of waterOutlines(stage2!.water, width, height, FOG_PAD + 2)) traceClosed(shore, smoothOutline(outline));
  ctx.fillStyle = "rgba(255,232,206,.6)";
  ctx.fill(shore);
  ctx.save();
  ctx.clip(shore);
  for (const { x, y } of stage2!.water) {
    const name = `fog/${x}/${y}/`, r = 1.3 + noise(name + "r") * 0.6;
    if (noise(name) > 0.35) continue;
    const soft = ctx.createRadialGradient(x, y, 0, x, y, r);
    soft.addColorStop(0, "rgba(255,242,222,.5)");
    soft.addColorStop(1, "rgba(255,242,222,0)");
    ctx.fillStyle = soft;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  ctx.restore();
  ctx.globalCompositeOperation = "destination-out";
  ctx.strokeStyle = "rgba(0,0,0,.24)";
  ctx.lineJoin = "round";
  for (let w = 0.25; w < 1.3; w += 0.15) { ctx.lineWidth = w; ctx.stroke(shore); }
  return image;
}
