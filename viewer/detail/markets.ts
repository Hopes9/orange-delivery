// Markets and juice works: a counter in the sun under a striped awning, a round slice of citrus, juice crates, evening lights, lost fruit.
import { CIRCLE_PIN_CAP, CIRCLE_PIN_LIMIT, OVERFLOW_LIMIT } from "../../src/types.ts";
import type { Building, Color, Observation, Point } from "../../src/types.ts";
import { box, disc, mark } from "../draw.ts";
import { CREAM, dot, FRUIT, FRUIT_LIT as FRUIT_LIGHT, INK, LEAF, mix, PAINT, ROAD, shadeColor, slab, WOOD, WOOD_DARK } from "./look.ts";
import { blockBox, lotBox, pinLimit, pinSlots, samePoint } from "../geometry.ts";
import type { Box } from "../geometry.ts";
import { noise } from "../terrain.ts";

type Ctx = CanvasRenderingContext2D;
interface Env { now?: number; time: number; tick: number; week: number; weekPart: number; calm: boolean; view: { x: number; y: number; w: number; h: number } }

const DEPTH = 0.13; // height of the visible side of a block

const OPEN_SECONDS = 0.5, SIGN_SECONDS = 0.25; // the sign comes after the awning
const SWAY_SECONDS = 0.6, SPLASH_SECONDS = 0.5, STEAM_SECONDS = 1.3, SPILL_SECONDS = 0.9, SPILL_GAP = 0.05, CRATE_SECONDS = 0.3;
const FOLD_SECONDS = 0.45, MORPH_SECONDS = 0.25, SEGMENT_SECONDS = 0.1;
export const UPGRADE_SECONDS = FOLD_SECONDS + MORPH_SECONDS + CIRCLE_PIN_LIMIT * SEGMENT_SECONDS;
const FADE_SECONDS = 0.6; // replaces the upgrade when `calm` is set
const PIPE_ANGLE = -Math.PI * 5 / 8; // between two orders, on the side without the "+N" badge
const DELIVERIES_PER_CRATE = 10, CRATES = 3;
const JUMP = 50; // more ticks than this between two observations mean a seek, which starts no animation

/** Animations end on pause too. Only the slice turns with `time`. */
const clockOf = (env: Env): number => env.now ?? env.time;
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const easeOut = (v: number): number => 1 - (1 - v) ** 3;

// ---- Logic ----
/** Ids of the buildings that got a delivery between two observations, one entry per truck. */
export function deliveries(prev: Observation, next: Observation): number[] {
  const before = new Map(prev.cars.map((c) => [c.id, c]));
  return next.cars.flatMap((c) => {
    const old = before.get(c.id);
    return old?.status === "toBuilding" && old.targetId !== null && c.status === "toHome" ? [old.targetId] : [];
  });
}

/** Number of the crate in each place, 1 is the oldest. A new crate takes the place of the oldest one. */
export function crates(delivered: number): number[] {
  const made = Math.floor(delivered / DELIVERIES_PER_CRATE);
  return Array.from({ length: Math.min(CRATES, made) }, (_, place) => made - ((made - 1 - place) % CRATES + CRATES) % CRATES);
}

/** The awning folds, the body becomes round, then the segments open one by one. */
export function upgradePhase(age: number): { fold: number; round: number; segments: number } {
  return {
    fold: clamp01(age / FOLD_SECONDS),
    round: clamp01((age - FOLD_SECONDS) / MORPH_SECONDS),
    segments: Math.min(CIRCLE_PIN_LIMIT, Math.max(0, (age - FOLD_SECONDS - MORPH_SECONDS) / SEGMENT_SECONDS)),
  };
}

/** By the rules the overflow falls as soon as the orders are back within the limit. */
export const recovering = (b: Building): boolean => b.overflowTicks > 0 && b.overflowTicks < OVERFLOW_LIMIT && b.pins <= pinLimit(b);

/** The free parking cell next to the entrance, or null for a building of one cell. */
export function crateCell(b: Building): Point | null {
  if (!b.cells) return null;
  const lot = lotBox(b), wide = lot.w >= lot.h;
  return b.cells.find((c) => !samePoint(c, b.pos) && (wide ? c.x === b.pos.x : c.y === b.pos.y)) ?? null;
}

/** Resting places of the lost fruit, one per open order, outside the overflow ring and on the board. */
export function spillPlaces(b: Building, width: number, height: number): Point[] {
  const block = blockBox(b), near = b.cells ? 1.78 : 1.45;
  const x = block.x + block.w / 2, y = block.y + block.h / 2, part = Math.PI * 2 / Math.max(1, b.pins);
  return Array.from({ length: b.pins }, (_, i) => {
    const angle = (i + noise(`spill/${b.id}/${i}/turn`) * 0.5) * part, far = near + noise(`spill/${b.id}/${i}/far`) * 0.6;
    return {
      x: Math.min(width - 0.65, Math.max(-0.35, x + Math.cos(angle) * far)),
      y: Math.min(height - 0.65, Math.max(-0.35, y + Math.sin(angle) * far)),
    };
  });
}

interface CrateArt { name: string; paths: [string, Path2D][] }

/** What the observations alone do not tell: when something happened, and how much juice was made. */
export class MarketMemory {
  /** Start times in seconds of the clock, by building id. */
  readonly opened = new Map<number, number>();
  readonly upgraded = new Map<number, number>();
  readonly swayed = new Map<number, number>();
  readonly served = new Map<number, number[]>(); // the last deliveries
  /** Deliveries since the building became a juice works, or since the first observation. */
  readonly juice = new Map<number, number>();
  lostAt = -Infinity;
  crateArt: CrateArt | null = null;
  private readonly near = new Set<number>(); // trucks that already moved an awning on this trip
  private last: Observation | null = null;

  /** An orange landed on its plate at `now`: the works splash, steam and fill a bottle at this moment. */
  land(id: number, now: number): void {
    this.served.set(id, [...(this.served.get(id) ?? []).slice(-2), now]);
    this.fill(id);
  }

  private fill(id: number): void {
    if (this.last?.buildings.find((b) => b.id === id)?.kind === "circle") this.juice.set(id, (this.juice.get(id) ?? 0) + 1);
  }

  /** Something that an event started still moves. */
  busy(now: number): boolean {
    const runs = (starts: Iterable<number>, seconds: number): boolean => [...starts].some((start) => now - start < seconds);
    return runs(this.opened.values(), OPEN_SECONDS + SIGN_SECONDS) || runs(this.upgraded.values(), UPGRADE_SECONDS)
      || runs(this.swayed.values(), SWAY_SECONDS) || runs([...this.served.values()].flat(), STEAM_SECONDS)
      || now - this.lostAt < SPILL_SECONDS + CIRCLE_PIN_CAP * SPILL_GAP;
  }

  /** Call with every new observation, before drawing. The same observation again costs nothing. */
  update(obs: Observation, env: { time: number }): void {
    const prev = this.last;
    if (obs === prev) return;
    this.last = obs;
    const same = prev !== null && obs.tick >= prev.tick && prev.houses.every((h, i) => obs.houses[i]?.id === h.id && samePoint(obs.houses[i].pos, h.pos));
    if (!same) {
      for (const memory of [this.opened, this.upgraded, this.swayed, this.served, this.juice, this.near]) memory.clear();
      this.lostAt = -Infinity;
    }
    const buildings = new Map(obs.buildings.map((b) => [b.id, b]));
    if (same) {
      const live = obs.tick - prev.tick <= JUMP, known = new Map(prev.buildings.map((b) => [b.id, b]));
      for (const b of obs.buildings) {
        const old = known.get(b.id);
        if (live && !old) this.opened.set(b.id, env.time);
        if (live && old && old.kind !== "circle" && b.kind === "circle") this.upgraded.set(b.id, env.time);
      }
      // Over a gap no orange was seen to land. Otherwise `land` tells.
      if (obs.tick - prev.tick > 1) for (const id of deliveries(prev, obs)) this.fill(id);
      if (live && prev.status !== "lost" && obs.status === "lost") this.lostAt = env.time;
    }
    for (const car of obs.cars) {
      const goal = car.status === "toBuilding" && !car.motorway && car.targetId !== null ? buildings.get(car.targetId) : undefined;
      if (!goal || Math.max(Math.abs(goal.pos.x - car.pos.x), Math.abs(goal.pos.y - car.pos.y)) > 1) { this.near.delete(car.id); continue; }
      if (same && !this.near.has(car.id)) this.swayed.set(goal.id, env.time);
      this.near.add(car.id);
    }
  }
}

// ---- Drawing ----
const inView = (b: Building, { view }: Env): boolean =>
  b.pos.x > view.x - 4 && b.pos.x < view.x + view.w + 4 && b.pos.y > view.y - 4 && b.pos.y < view.y + view.h + 4;
/** Seconds since the start of an animation. Infinity if there was none. */
const since = (starts: Map<number, number>, id: number, env: Env): number => clockOf(env) - (starts.get(id) ?? -Infinity);

/** The mark of the network on a cream disc. */
function sign(ctx: Ctx, color: Color, { x, y }: Point, r: number, size = 1): void {
  dot(ctx, x + 0.03, y + 0.04, r * size, shadeColor(0.42));
  dot(ctx, x, y, r * size, CREAM);
  mark(ctx, color, x, y + (color === "green" ? r * 0.09 : 0), r * 0.6 * size, PAINT[color].side);
}

/** A market. `roll` is the unrolled part of the awning, `wave` the age of its movement. */
export function paintMarket(ctx: Ctx, b: Building, roll = 1, wave = Infinity, signSize = 1): void {
  const { x, y, w, h } = blockBox(b), { top, lit } = PAINT[b.color], slots = pinSlots(b, DEPTH), k = w / 1.86;
  const first = slots.pins[0], last = slots.pins[slots.pins.length - 1], shelf = first.y - slots.r - 0.06 * k, bottom = last.y + slots.r + 0.07 * k;
  slab(ctx, x, y, w, h, 0.08, WOOD_DARK);
  slab(ctx, x, y, w, h - DEPTH * 0.7, 0.08, WOOD);
  slab(ctx, x + 0.07 * k, shelf, w - 0.14 * k, bottom - shelf, 0.06, "#5d3530");
  slab(ctx, x + 0.07 * k, (first.y + last.y) / 2 - 0.018, w - 0.14 * k, 0.036, 0, WOOD);
  slab(ctx, x + 0.07 * k, shelf, w - 0.14 * k, 0.17 * k, 0, shadeColor(0.45)); // the awning shades the back of the counter
  if (roll > 0) {
    const stripes = 7, q = (w + 0.08) / stripes, from = y - 0.03, strength = wave < SWAY_SECONDS ? Math.sin(wave / SWAY_SECONDS * Math.PI) : 0;
    for (let i = 0; i < stripes; i++) { // the edge moves up more than down, so it never reaches the orders
      const move = strength > 0 ? strength * (Math.sin(wave * 16 - i * 0.9) * 0.032 - 0.018) : 0, end = from + (shelf - q * 0.32 - from) * roll + move;
      const left = x - 0.04 + i * q, color = i % 2 ? CREAM : top, light = ctx.createLinearGradient(0, from, 0, end + q / 2);
      light.addColorStop(0, i % 2 ? "#ffffff" : lit);
      light.addColorStop(0.5, color);
      light.addColorStop(1, mix(color, "#3d2d5c", 0.24));
      ctx.beginPath();
      ctx.moveTo(left, from);
      ctx.lineTo(left + q, from);
      ctx.lineTo(left + q, end);
      ctx.arc(left + q / 2, end, q / 2, 0, Math.PI);
      ctx.closePath();
      ctx.fillStyle = light;
      ctx.fill();
    }
  }
  slab(ctx, x - 0.05, y - 0.05, w + 0.1, 0.075, 0.03, mix(lit, "#ffffff", 0.35)); // the ridge, or the rolled cloth
  if (signSize > 0) sign(ctx, b.color, slots.mark, 0.315 * k, signSize);
}

/** Juice works: a round roof like a cut fruit, one segment under every plate. `segments` of them are open. */
export function paintWorks(ctx: Ctx, b: Building, segments = CIRCLE_PIN_LIMIT, signSize = 1): void {
  const { x, y, w, h } = blockBox(b), { top, lit, side } = PAINT[b.color], cx = x + w / 2, cy = y + h / 2, radius = w / 2, k = radius / 0.88;
  dot(ctx, cx, cy + 0.09 * k, radius, "#8a4e38");
  dot(ctx, cx, cy, radius, side);
  const light = ctx.createLinearGradient(x, y, x + w, y + h);
  light.addColorStop(0, lit);
  light.addColorStop(0.45, top);
  light.addColorStop(1, mix(top, side, 0.55));
  dot(ctx, cx, cy, radius * 0.97, light);
  const part = Math.PI * 2 / CIRCLE_PIN_LIMIT, { mark: middle } = pinSlots(b, DEPTH);
  for (let i = 0; i < segments; i++) {
    const from = (i - 0.5) * part - Math.PI / 2, share = Math.min(1, segments - i), to = from + part * share;
    ctx.beginPath();
    ctx.arc(middle.x, middle.y, 0.8 * k, from + 0.045, Math.max(from + 0.05, to - 0.045));
    ctx.arc(middle.x, middle.y, 0.36 * k, Math.max(from + 0.1, to - 0.09), from + 0.09, true);
    ctx.closePath();
    ctx.fillStyle = i < 2 || i > 5 ? lit : mix(top, lit, 0.2);
    ctx.fill();
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = 0.035;
    ctx.lineJoin = "round";
    ctx.stroke();
  }
  if (signSize > 0) sign(ctx, b.color, middle, 0.37 * k, signSize);
}

function paintUpgrade(ctx: Ctx, b: Building, age: number, env: Env): void {
  const market: Building = { ...b, kind: "square" };
  if (env.calm) { // the new roof is below, the old one fades
    ctx.save();
    ctx.globalAlpha = 1 - age / FADE_SECONDS;
    paintMarket(ctx, market);
    ctx.restore();
    return;
  }
  const { fold, round, segments } = upgradePhase(age), { top, side } = PAINT[b.color];
  const from = blockBox(market), to = blockBox(b), { mark: center } = pinSlots(b, DEPTH);
  if (round < 1) disc(ctx, { x: to.x + to.w / 2, y: to.y + to.h / 2 }, to.w / 2 + 0.01, ROAD); // hides the finished works
  if (round === 0) paintMarket(ctx, market, 1 - easeOut(fold), Infinity, 0);
  else if (round === 1) paintWorks(ctx, b, segments, 0);
  else {
    const mixed = (a: number, z: number): number => a + (z - a) * easeOut(round);
    const body: Box = { x: mixed(from.x, to.x), y: mixed(from.y, to.y), w: mixed(from.w, to.w), h: mixed(from.h, to.h) }, corner = mixed(0.14, to.w / 2);
    box(ctx, { ...body, y: body.y + 0.09 }, corner, "#8a4e38");
    box(ctx, body, corner, side);
    box(ctx, body, corner - 0.03, top, -0.03);
  }
  sign(ctx, b.color, center, 0.37); // the mark never disappears
}

function pipeMouth(b: Building): Point {
  const block = blockBox(b), { mark: at } = pinSlots(b, DEPTH), far = block.w / 2 - 0.08;
  return { x: at.x + Math.cos(PIPE_ANGLE) * far, y: at.y + Math.sin(PIPE_ANGLE) * far };
}

/** Drops around the slice after a delivery. When calm, its rim lights up once. */
function paintSplash(ctx: Ctx, b: Building, age: number, env: Env): void {
  const block = blockBox(b), { mark: at } = pinSlots(b, DEPTH), rim = block.w / 2, part = age / SPLASH_SECONDS;
  ctx.save();
  if (env.calm) {
    ctx.beginPath();
    ctx.arc(at.x, at.y, rim - 0.06, 0, Math.PI * 2);
    ctx.globalAlpha = (1 - part) * 0.8;
    ctx.strokeStyle = FRUIT_LIGHT;
    ctx.lineWidth = 0.07;
    ctx.stroke();
  } else {
    ctx.globalAlpha = Math.min(1, (1 - part) * 2);
    ctx.beginPath();
    for (let i = 0; i < 11; i++) {
      const name = `splash/${b.id}/${i}`, angle = (i + noise(name) * 0.7) / 11 * Math.PI * 2;
      const far = rim - 0.05 + easeOut(part) * (0.14 + noise(name + "far") * 0.24), size = (0.03 + noise(name + "size") * 0.032) * (1 - part * 0.5);
      const x = at.x + Math.cos(angle) * far, y = at.y + Math.sin(angle) * far;
      ctx.moveTo(x + size, y);
      ctx.arc(x, y, size, 0, Math.PI * 2);
    }
    ctx.strokeStyle = "rgba(120,44,24,.6)";
    ctx.lineWidth = 0.03;
    ctx.stroke();
    ctx.fillStyle = FRUIT;
    ctx.fill();
  }
  ctx.restore();
}

function paintSteam(ctx: Ctx, b: Building, age: number): void {
  const part = age / STEAM_SECONDS, from = pipeMouth(b), far = 0.05 + easeOut(part) * 0.5;
  const x = from.x + Math.cos(PIPE_ANGLE) * far + part * 0.1, y = from.y + Math.sin(PIPE_ANGLE) * far, r = 0.07 + part * 0.11;
  ctx.beginPath();
  for (const [dx, dy, size] of [[0, 0, 1], [0.9, 0.25, 0.75], [-0.8, 0.35, 0.7]]) {
    ctx.moveTo(x + dx * r + r * size, y + dy * r);
    ctx.arc(x + dx * r, y + dy * r, r * size, 0, Math.PI * 2);
  }
  ctx.fillStyle = `rgba(255,240,222,${0.6 * (1 - part)})`;
  ctx.fill();
}

/** Six warm lights on the awning, three on each side of the sign. */
export function garlandPlaces(b: Building): Point[] {
  const block = blockBox(b), { mark: at, r } = pinSlots(b, DEPTH);
  const outer = block.w / 2 - 0.07, inner = r * 1.75 + 0.09;
  return [-1, 1].flatMap((side) => [0, 0.5, 1].map((u) => (
    { x: at.x + side * (inner + (outer - inner) * u), y: at.y - r * 1.1 + Math.sin(u * Math.PI) * r * 0.55 })));
}

function paintGarlands(ctx: Ctx, markets: Building[], strength: number): void {
  const wires = new Path2D(), lights = new Path2D(), glow = new Path2D();
  for (const b of markets) {
    garlandPlaces(b).forEach(({ x, y }, i) => {
      if (i % 3 === 0) wires.moveTo(x, y); else wires.lineTo(x, y);
      lights.moveTo(x + 0.034, y);
      lights.arc(x, y, 0.034, 0, Math.PI * 2);
      glow.moveTo(x + 0.075, y);
      glow.arc(x, y, 0.075, 0, Math.PI * 2);
    });
  }
  ctx.save();
  ctx.globalAlpha = strength;
  ctx.strokeStyle = WOOD_DARK;
  ctx.lineWidth = 0.016;
  ctx.stroke(wires);
  ctx.fillStyle = "rgba(255,176,60,.55)";
  ctx.fill(glow);
  ctx.fillStyle = "#fff0b0";
  ctx.fill(lights);
  ctx.restore();
}

/** All crates as one path per color, bottom color first. */
function cratePaths(places: { x: number; y: number; size: number; light: boolean }[]): CrateArt["paths"] {
  const colors = [shadeColor(0.4), WOOD_DARK, WOOD, INK, FRUIT, FRUIT_LIGHT, LEAF, CREAM];
  const paths = colors.map((color): [string, Path2D] => [color, new Path2D()]);
  for (const { x, y, size, light } of places) {
    const add = (layer: number, left: number, top: number, w: number, h: number, corner = 0): void =>
      paths[layer][1].roundRect(x + left * size, y + top * size, w * size, h * size, corner * size);
    add(0, -0.165, -0.09, 0.37, 0.23, 0.03);
    add(1, -0.19, -0.115, 0.38, 0.23, 0.03);
    add(2, -0.175, -0.1, 0.35, 0.2, 0.02);
    add(3, -0.155, -0.08, 0.31, 0.16, 0.01);
    for (const at of [-0.1, 0, 0.1]) {
      add(4, at - 0.036, -0.03, 0.072, 0.1, 0.02);
      add(4, at - 0.015, -0.058, 0.03, 0.04);
      add(5, at - 0.024, -0.015, 0.018, 0.07, 0.009);
      add(light ? 7 : 6, at - 0.021, -0.076, 0.042, 0.026, 0.008);
    }
  }
  return paths;
}

/** Layer belowCars. Crates with juice on the parking of the works. */
export function drawJuiceCrates(ctx: Ctx, obs: Observation, env: Env, memory: MarketMemory): void {
  const stacks = obs.buildings.flatMap((b) => {
    const juice = memory.juice.get(b.id) ?? 0, cell = b.kind === "circle" && juice >= DELIVERIES_PER_CRATE ? crateCell(b) : null;
    if (!cell) return [];
    const age = env.calm || juice % DELIVERIES_PER_CRATE > 0 ? Infinity : clockOf(env) - (memory.served.get(b.id)?.at(-1) ?? -Infinity);
    return [{ cell, numbers: crates(juice), size: 0.6 + 0.4 * easeOut(clamp01(age / CRATE_SECONDS)) }]; // a new crate pops up
  });
  if (stacks.length === 0) return;
  const name = stacks.map(({ cell, numbers, size }) => `${cell.x},${cell.y}:${numbers.join()}:${size}`).join(" ");
  if (memory.crateArt?.name !== name) {
    memory.crateArt = { name, paths: cratePaths(stacks.flatMap(({ cell, numbers, size }) => numbers.map((number, place) => ({
      x: cell.x, y: cell.y + (place - 1) * 0.265, size: number === Math.max(...numbers) ? size : 1,
      light: Math.floor((number - 1) / CRATES) % 2 === 1, // the next round of crates has other caps
    })))) };
  }
  ctx.save();
  for (const [color, path] of memory.crateArt.paths) { ctx.fillStyle = color; ctx.fill(path); }
  ctx.restore();
}

/** Layer aboveCars, right after the cached houses and buildings. Paints over the roofs that move now. */
export function drawMarketRoofs(ctx: Ctx, obs: Observation, env: Env, memory: MarketMemory): void {
  const lit: Building[] = [], pipes: Point[] = [], evening = clamp01((env.weekPart - 0.75) / 0.02);
  for (const b of obs.buildings) {
    if (!inView(b, env)) continue;
    if (b.kind !== "circle") {
      const opened = since(memory.opened, b.id, env), swayed = since(memory.swayed, b.id, env);
      if (!env.calm && opened < OPEN_SECONDS + SIGN_SECONDS) {
        paintMarket(ctx, b, easeOut(clamp01(opened / OPEN_SECONDS)), Infinity, easeOut(clamp01((opened - OPEN_SECONDS) / SIGN_SECONDS)));
        continue;
      }
      if (!env.calm && swayed < SWAY_SECONDS) paintMarket(ctx, b, 1, swayed, 1);
      if (evening > 0) lit.push(b);
      continue;
    }
    const age = since(memory.upgraded, b.id, env), upgrading = age < (env.calm ? FADE_SECONDS : UPGRADE_SECONDS);
    if (upgrading) { paintUpgrade(ctx, b, age, env); continue; }
    pipes.push(pipeMouth(b));
    for (const time of memory.served.get(b.id) ?? []) {
      const passed = clockOf(env) - time;
      if (passed < SPLASH_SECONDS) paintSplash(ctx, b, passed, env);
      if (passed < STEAM_SECONDS && !env.calm) paintSteam(ctx, b, passed);
    }
  }
  for (const [color, r] of [[WOOD_DARK, 0.07], ["#ffe2b0", 0.052], [INK, 0.03]] as const) {
    ctx.beginPath();
    for (const { x, y } of pipes) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
    ctx.fillStyle = color;
    ctx.fill();
  }
  if (lit.length > 0) paintGarlands(ctx, lit, evening);
}

/** Layer aboveMotorways, after the overflow rings. A leaf at the end of a falling ring, and the fruit of a lost game. */
export function drawMarketAlerts(ctx: Ctx, obs: Observation, env: Env, memory: MarketMemory): void {
  for (const b of obs.buildings) {
    if (b.overflowTicks === 0 || !inView(b, env)) continue;
    const block = blockBox(b), x = block.x + block.w / 2, y = block.y + block.h / 2;
    if (recovering(b)) {
      const angle = (b.overflowTicks / OVERFLOW_LIMIT) * Math.PI * 2 - Math.PI / 2, r = b.cells ? 1.24 : 0.87; // ring radius in draw.ts
      ctx.save();
      ctx.translate(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
      ctx.rotate(angle + 0.9); // points out of the ring and forward
      ctx.beginPath();
      ctx.moveTo(-0.13, 0);
      ctx.quadraticCurveTo(0.04, -0.2, 0.25, 0);
      ctx.quadraticCurveTo(0.04, 0.2, -0.13, 0);
      ctx.closePath();
      ctx.lineJoin = "round";
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.075;
      ctx.stroke();
      ctx.fillStyle = "#9ad24a";
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-0.1, 0);
      ctx.lineTo(0.17, 0);
      ctx.strokeStyle = "#2f6b2c";
      ctx.lineWidth = 0.028;
      ctx.stroke();
      ctx.restore();
    }
    if (obs.status !== "lost" || b.overflowTicks < OVERFLOW_LIMIT) continue;
    spillPlaces(b, obs.width, obs.height).forEach((place, i) => {
      const part = env.calm ? 1 : easeOut(clamp01((clockOf(env) - memory.lostAt - i * SPILL_GAP) / SPILL_SECONDS));
      if (part === 0) return;
      const at = { x: x + (place.x - x) * part, y: y + (place.y - y) * part };
      disc(ctx, { x: at.x + 0.03, y: at.y + 0.05 }, 0.16, shadeColor(0.4));
      disc(ctx, at, 0.16, INK);
      disc(ctx, at, 0.135, FRUIT);
      disc(ctx, { x: at.x - 0.04, y: at.y - 0.043 }, 0.048, FRUIT_LIGHT);
      ctx.beginPath();
      ctx.ellipse(at.x + 0.06, at.y - 0.12, 0.07, 0.036, -0.5, 0, Math.PI * 2);
      ctx.fillStyle = LEAF;
      ctx.fill();
    });
  }
}
