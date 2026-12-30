// Details of the trucks: load, signals, lights, shadow, dust and decorations. Units are cells.
// Truck space: the origin is the middle of the truck, x points forward, the right-hand side is +y.
import { DIAGONAL_EXTRA_TICKS, STUCK_LIMIT, TICKS_PER_CELL } from "../../src/types.ts";
import type { Car, Observation, Point } from "../../src/types.ts";
import { key, LANE, motorwayControl, samePoint, TRUCK } from "../geometry.ts";
import type { Pose } from "../geometry.ts";
import type { Drive } from "./drive.ts";
import { noise } from "../terrain.ts";
import { CREAM, FRUIT, FRUIT_DARK as RIM, FRUIT_LIT as FRUIT_LIGHT, INK, LEAF, PAINT, shadeColor, WOOD_LIT } from "./look.ts";

type Ctx = CanvasRenderingContext2D;
export interface Env {
  time: number; tick: number; week: number; weekPart: number; calm: boolean;
  view: { x: number; y: number; w: number; h: number };
}

const PENNANTS = [...Object.values(PAINT).map((p) => p.top)];
const AMBER = "#ffe23d"; // more yellow than an orange
const TAU = Math.PI * 2;

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function dot(ctx: Ctx, x: number, y: number, r: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = color;
  ctx.fill();
}

// ---- Choices that never change ----
export type LoadKind = "loose" | "crates" | "baskets";
const KINDS: LoadKind[] = ["loose", "crates", "baskets"];
/** The two trucks of a farm have neighbouring ids, so they carry different loads. */
export const loadKind = (carId: number): LoadKind => KINDS[((carId % 3) + 3) % 3];

/** About one trip in 500 carries a golden orange. */
export const isGolden = (trip: number): boolean => noise(`golden/${trip}`) < 1 / 500;

// ---- Turns ----
/** -1 is left, 1 is right, 0 is straight on. The screen has y down, so a positive cross product is right. */
export function turnSide(from: Point, via: Point, to: Point): -1 | 0 | 1 {
  const ax = via.x - from.x, ay = via.y - from.y, bx = to.x - via.x, by = to.y - via.y;
  const angle = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
  if (Math.abs(angle) < 0.35) return 0;
  return angle < 0 || angle > 3.1 ? -1 : 1; // a full turn goes to the left, as in smoothPose
}

const STEPS: [number, number][] = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]]; // order of DIRS in src/core.ts

/** Fastest routes on the visible map. The search and the order of equal routes follow src/core.ts. */
export class Routes {
  private readonly obs: Observation;
  private readonly links = new Map<string, Point[]>();
  private readonly ramps = new Map<string, { to: Point; ticks: number }>();
  private readonly objects: Set<string>;
  private readonly houses: Set<string>;
  private readonly tables = new Map<string, Map<string, number>>();

  constructor(obs: Observation) {
    this.obs = obs;
    this.houses = new Set(obs.houses.map((h) => key(h.pos)));
    this.objects = new Set([...this.houses, ...obs.buildings.map((b) => key(b.pos))]);
    const add = (a: Point, b: Point): void => { this.links.set(key(a), [...(this.links.get(key(a)) ?? []), b]); };
    for (const { a, b } of obs.edges) { add(a, b); add(b, a); }
    const order = (from: Point, to: Point): number => STEPS.findIndex(([dx, dy]) => from.x + dx === to.x && from.y + dy === to.y);
    for (const [name, list] of this.links) {
      const [x, y] = name.split(",").map(Number);
      list.sort((p, q) => order({ x, y }, p) - order({ x, y }, q));
    }
    for (const m of obs.stage2?.motorways ?? []) {
      this.ramps.set(key(m.from), { to: m.to, ticks: m.ticks });
      this.ramps.set(key(m.to), { to: m.from, ticks: m.ticks });
    }
  }

  /** The next cell on the way to `goal`, or null without a road. A far cell is the other end of a motorway. */
  next(cell: Point, goal: Point): Point | null {
    const table = this.table(goal), left = table.get(key(cell));
    if (left === undefined) return null;
    for (const n of this.links.get(key(cell)) ?? []) {
      const end = samePoint(n, goal), rest = table.get(key(n));
      if (rest === undefined || (!end && this.objects.has(key(n)))) continue;
      if (rest + (end ? 0 : this.cost(cell, n)) === left) return n;
    }
    return this.ramps.get(key(cell))?.to ?? null;
  }

  /** At least 3 ways meet here. Driveways to farms do not count in stage 2. */
  isJunction(cell: Point): boolean {
    const name = key(cell);
    if (this.objects.has(name)) return false;
    let ways = this.ramps.has(name) ? 1 : 0;
    for (const n of this.links.get(name) ?? []) if (!this.obs.stage2 || !this.houses.has(key(n))) ways++;
    return ways >= 3;
  }

  /** The side of the indicator of a car: from one cell before a junction to the end of the turn. */
  signal(car: Car): -1 | 0 | 1 {
    if (car.status === "home") return 0;
    const goal = car.status === "toBuilding" ? this.obs.buildings.find((b) => b.id === car.targetId)?.pos
      : this.obs.houses.find((h) => h.id === car.houseId)?.pos;
    if (!goal) return 0;
    if (car.motorway) {
      const end = car.motorway.to, ticks = this.ramps.get(key(end))?.ticks ?? 0;
      const after = ticks - car.progress <= TICKS_PER_CELL && this.isJunction(end) ? this.next(end, goal) : null;
      return after ? turnSide(this.bend(car.pos, end), end, after) : 0;
    }
    const next = this.next(car.pos, goal);
    if (!next) return 0;
    if (car.from && this.isJunction(car.pos)) {
      const side = turnSide(this.near(car.from, car.pos), car.pos, this.near(next, car.pos));
      if (side !== 0) return side;
    }
    if (Math.max(Math.abs(next.x - car.pos.x), Math.abs(next.y - car.pos.y)) > 1 || !this.isJunction(next)) return 0;
    const after = this.next(next, goal);
    return after ? turnSide(car.pos, next, this.near(after, next)) : 0;
  }

  /** A neighbour stands for itself. The far end of a motorway is replaced by the point its curve heads for. */
  private near(p: Point, cell: Point): Point {
    return Math.max(Math.abs(p.x - cell.x), Math.abs(p.y - cell.y)) > 1 ? this.bend(cell, p) : p;
  }

  private bend(a: Point, b: Point): Point {
    const m = this.obs.stage2?.motorways.find((m) => samePoint(m.from, a) || samePoint(m.to, a));
    return m ? motorwayControl(m.from, m.to, this.obs.width, this.obs.height) : b;
  }

  private cost(a: Point, b: Point): number {
    return TICKS_PER_CELL + (a.x !== b.x && a.y !== b.y ? DIAGONAL_EXTRA_TICKS : 0);
  }

  private table(goal: Point): Map<string, number> {
    const known = this.tables.get(key(goal));
    if (known) return known;
    const table = new Map<string, number>(), queue: Point[][] = [[goal]];
    for (let cost = 0; cost < queue.length; cost++) {
      for (const cell of queue[cost] ?? []) {
        const name = key(cell), end = samePoint(cell, goal);
        if (table.has(name)) continue;
        table.set(name, cost);
        if (!end && this.objects.has(name)) continue; // cars do not drive through objects
        for (const n of this.links.get(name) ?? []) (queue[cost + (end ? 0 : this.cost(cell, n))] ??= []).push(n);
        const ramp = this.ramps.get(name);
        if (ramp) (queue[cost + ramp.ticks + TICKS_PER_CELL] ??= []).push(ramp.to);
      }
    }
    this.tables.set(key(goal), table);
    return table;
  }
}

// ---- Movement ----
const JAM_FROM = 6, JAM_RISE = 24, JAM_FALL = 15; // ticks: a short stop at a junction is no jam
const SLIDE_KEEP = 0.62; // share of the slide that is left after a tick
/** The next slide of the load, from -1 at the tailgate to 1 at the cab. `gain` is the change of speed in cells per move. */
export const nextSlide = (slide: number, gain: number): number => {
  const next = clamp(slide * SLIDE_KEEP - gain * 1.35, -1, 1);
  return Math.abs(next) < 0.01 ? 0 : next;
};

export interface TruckLook {
  slide: number;        // of the load, -1 to 1
  signal: -1 | 0 | 1;   // indicator: left, off, right
  blink: boolean;       // the indicator is lit now
  flash: number;        // of the headlights, 0 to 1
  golden: boolean;      // one orange is golden
}
const PLAIN: TruckLook = { slide: 0, signal: 0, blink: false, flash: 0, golden: false };

interface Track { car: Car; moved: number[]; before: number; slide: number; signal: -1 | 0 | 1; flashAt: number; golden: boolean; speed: number; height: number }
interface Puff { tick: number; x: number; y: number; dx: number; dy: number }

const DUST_DELAY = 4;  // the drawing runs behind the core, and the rear wheels behind the middle of the truck
const REAR = 0.16;      // the rear wheels are this far behind the middle of the truck
const DUST_TICKS = 5;  // half a second at speed 1x
const FULL_SPEED = 0.2; // cells per tick
const LEAF_TICKS = 14;
const FLASH_TICKS = 8;
const MAX_GAP = 20;    // a longer jump in the log forgets the past

/** Remembers what the last ticks showed. Feed it every tick once, in order. */
export class TruckMemory {
  private tick = -1;
  private mapKey = "";
  private routes: Routes | null = null;
  private tracks = new Map<number, Track>();
  private dust: Puff[] = [];
  private leaves: Puff[] = [];
  private leaving = new Map<number, { farm: Point; to: Point }>(); // trucks on the way out of their farms

  /** The same tick may come again. A step back or a jump starts afresh. With `drive` dust, leaves and loads follow the drawn trucks. */
  observe(obs: Observation, drive?: Drive): void {
    const fresh = this.routes === null || obs.tick < this.tick || obs.tick > this.tick + MAX_GAP;
    if (fresh) { this.tracks.clear(); this.dust = []; this.leaves = []; this.leaving.clear(); }
    const mapKey = this.keyOf(obs);
    if (fresh || mapKey !== this.mapKey) { this.mapKey = mapKey; this.routes = new Routes(obs); }
    else if (obs.tick === this.tick) return;
    const again = !fresh && obs.tick === this.tick; // the map changed during a pause
    this.tick = obs.tick;
    if (again) {
      for (const car of obs.cars) { const track = this.tracks.get(car.id); if (track) track.signal = this.routes!.signal(car); }
      return;
    }
    this.dust = this.dust.filter((p) => obs.tick - p.tick <= DUST_DELAY + DUST_TICKS + 1);
    this.leaves = this.leaves.filter((p) => obs.tick - p.tick <= LEAF_TICKS + 1);
    const onWay = obs.cars.filter((c) => c.status === "toBuilding").length;
    let started = 0; // trips that start in this tick
    for (const car of obs.cars) if (car.status === "toBuilding" && this.tracks.get(car.id)?.car.status === "home") started++;
    let trip = obs.score + onWay - started;
    for (const car of obs.cars) {
      const old = this.tracks.get(car.id);
      const signal = this.routes!.signal(car);
      if (!old) {
        this.tracks.set(car.id, { car, moved: car.status === "home" ? [0, 0, 0] : [1, 1, 1], before: 0, slide: 0, signal, flashAt: -Infinity, golden: false, speed: 0, height: 0 });
        continue;
      }
      const { car: last } = old;
      const starts = last.status === "home" && car.status === "toBuilding";
      const enters = !samePoint(last.pos, car.pos);
      if (starts) old.golden = isGolden(++trip);
      const pose = drive?.pose(car.id, obs.tick) ?? null;
      if (car.status !== "toBuilding" && !pose?.loaded) old.golden = false;
      if (last.waiting >= STUCK_LIMIT && enters && car.from) old.flashAt = obs.tick;
      if (!drive) {
        if (enters && last.from === null && car.from) this.leaveFarm(car.from, car.pos, obs.tick);
        if (car.motorway && !last.motorway && car.status === "toBuilding") this.enterMotorway(car, obs);
      }
      if (pose && pose.height > 0 && old.height === 0 && pose.loaded) this.leaves.push({ tick: obs.tick, x: pose.x, y: pose.y, dx: Math.cos(pose.angle), dy: Math.sin(pose.angle) });
      old.height = pose?.height ?? 0;
      const moves = car.status !== "home" && car.from !== null && car.waiting === 0 ? 1 : 0;
      const speed = (old.moved[0] + old.moved[1] + old.moved[2]) / 3; // three ticks smooth the steps of the core
      old.moved = [old.moved[1], old.moved[2], moves];
      old.before = old.slide;
      old.slide = nextSlide(old.slide, drive ? ((pose?.speed ?? 0) - old.speed) / FULL_SPEED : (old.moved[0] + old.moved[1] + moves) / 3 - speed);
      old.speed = pose?.speed ?? 0;
      if (signal !== 0 || !drive || drive.behind(car.id) < 0.3) old.signal = signal; // a late truck is still in its turn
      old.car = car;
    }
    if (drive) this.follow(obs, drive);
  }

  /** Dust rises when the rear wheels of a drawn truck pass the fence of its farm. */
  private follow(obs: Observation, drive: Drive): void {
    const farms = new Map(obs.houses.map((h) => [h.id, h.pos])), cars = new Map(obs.cars.map((c) => [c.id, c]));
    for (const { kind, carId } of drive.news) {
      const farm = farms.get(cars.get(carId)?.houseId ?? NaN), pose = drive.pose(carId, obs.tick);
      if (kind !== "start" || !farm || !pose) continue;
      this.leaving.set(carId, { farm, to: { x: farm.x + Math.round(Math.cos(pose.angle)), y: farm.y + Math.round(Math.sin(pose.angle)) } });
    }
    for (const [id, { farm, to }] of this.leaving) {
      const pose = drive.pose(id, obs.tick);
      if (pose && Math.hypot(pose.x - farm.x, pose.y - farm.y) < Math.hypot(to.x - farm.x, to.y - farm.y) / 2 + 0.06 + REAR) continue;
      this.leaving.delete(id);
      if (pose) this.leaveFarm(farm, to, obs.tick - 1 - DUST_DELAY);
    }
  }

  /** Everything that `drawLoad` and `drawCabDetails` need. Undriven or unknown trucks look plain. */
  look(carId: number, env: Env): TruckLook {
    const track = this.tracks.get(carId);
    if (!track) return PLAIN;
    const age = env.tick - track.flashAt;
    const flash = age < 0 || age >= FLASH_TICKS ? 0 : env.calm ? 0.8 : age % 4 < 2.2 ? 1 : 0; // twice
    return {
      slide: env.calm ? 0 : lerp(track.before, track.slide, clamp(env.tick - this.tick + 1, 0, 1)),
      signal: track.signal,
      blink: track.signal !== 0 && (env.calm || (env.time * 1.7 + noise(`blink/${carId}`)) % 1 < 0.55),
      flash, golden: track.golden,
    };
  }

  /** Two puffs behind the wheels of every truck that leaves its farm. Layer: belowCars. */
  drawDust(ctx: Ctx, env: Env): void {
    if (env.calm) return;
    for (const { tick, x, y, dx, dy } of this.dust) {
      const age = (env.tick - tick - DUST_DELAY) / DUST_TICKS;
      if (age < 0 || age >= 1) continue;
      ctx.save();
      ctx.globalAlpha = 0.62 * (1 - age) ** 1.3;
      ctx.beginPath();
      for (const side of [-1, 1]) {
        const back = -0.13 * age, out = side * (0.085 + 0.075 * age), r = 0.045 + 0.055 * Math.sqrt(age);
        for (const [along, across, size] of [[0, 0, 1], [-0.06, side * 0.035, 0.75], [-0.02, side * 0.06, 0.6]]) {
          const a = back + along, b = out + across, px = x + dx * a - dy * b, py = y + dy * a + dx * b;
          ctx.moveTo(px + r * size, py);
          ctx.arc(px, py, r * size, 0, TAU);
        }
      }
      ctx.fillStyle = "#f3d3a2";
      ctx.fill();
      ctx.restore();
    }
  }

  /** A leaf that falls behind a loaded truck at the start of a motorway. Layer: aboveMotorways, after the trucks. */
  drawLooseLeaves(ctx: Ctx, env: Env): void {
    if (env.calm) return;
    for (const { tick, x, y, dx, dy } of this.leaves) {
      const age = (env.tick - tick - 1) / LEAF_TICKS;
      if (age < 0 || age >= 1) continue;
      const along = 0.75 * (1 - (1 - age) ** 2), across = 0.13 * Math.sin(age * 8);
      ctx.save();
      ctx.globalAlpha = Math.min(1, (1 - age) * 2.5);
      ctx.translate(x + dx * along - dy * across, y + dy * along + dx * across);
      ctx.rotate(age * 7);
      leafShape(ctx, 0.095, 0.05);
      ctx.restore();
    }
  }

  private leaveFarm(farm: Point, to: Point, tick: number): void {
    const dx = to.x - farm.x, dy = to.y - farm.y, length = Math.hypot(dx, dy);
    const ux = dx / length, uy = dy / length, far = 0.5 * length + 0.06; // just outside the fence
    this.dust.push({ tick, x: farm.x + ux * far - uy * LANE, y: farm.y + uy * far + ux * LANE, dx: ux, dy: uy });
  }

  private enterMotorway(car: Car, obs: Observation): void {
    const { id, to } = car.motorway!, m = obs.stage2?.motorways.find((m) => m.id === id);
    const aim = m ? motorwayControl(m.from, m.to, obs.width, obs.height) : to;
    const dx = aim.x - car.pos.x, dy = aim.y - car.pos.y, length = Math.hypot(dx, dy) || 1, ux = dx / length, uy = dy / length;
    this.leaves.push({ tick: obs.tick, x: car.pos.x + ux * 0.2 - uy * LANE, y: car.pos.y + uy * 0.2 + ux * LANE, dx: ux, dy: uy });
  }

  /** Changes with everything that matters for routes. Cheaper than JSON, because it runs every tick. */
  private keyOf({ edges, houses, buildings, stage2 }: Observation): string {
    let sum = 0;
    for (const { a, b } of edges) sum = (Math.imul(sum, 31) + a.x + a.y * 64 + b.x * 4096 + b.y * 262144) | 0;
    const ways = stage2?.motorways.map((m) => `${m.id}:${key(m.from)}:${key(m.to)}`).join(" ") ?? "";
    return `${edges.length}/${sum}/${houses.length}/${buildings.length}/${ways}`;
  }
}

// ---- Drawing in truck space ----
function leafShape(ctx: Ctx, long: number, wide: number): void {
  ctx.beginPath();
  ctx.moveTo(-long, 0);
  ctx.quadraticCurveTo(0, -wide * 2, long, 0);
  ctx.quadraticCurveTo(0, wide * 2, -long, 0);
  ctx.fillStyle = LEAF;
  ctx.fill();
  ctx.strokeStyle = "#3b7430";
  ctx.lineWidth = wide * 0.3;
  ctx.beginPath();
  ctx.moveTo(-long * 0.8, 0);
  ctx.lineTo(long * 0.6, 0);
  ctx.stroke();
}

type Fruit = [x: number, y: number];
const LOOSE: Fruit[] = [[-0.24, -0.066], [-0.125, -0.066], [-0.01, -0.066], [-0.24, 0.066], [-0.125, 0.066], [-0.01, 0.066]];
const CRATES = [{ x: -0.216, y: 0 }, { x: -0.034, y: 0 }], CRATE = { w: 0.168, h: 0.25 };
const BASKETS = [{ x: -0.232, y: -0.04 }, { x: -0.125, y: 0.04 }, { x: -0.018, y: -0.04 }], BASKET = 0.082;
const FLOOR = { min: -0.305, max: 0.055 }; // inside of the bed
const SLIDE = 0.045; // about 2 CSS pixels at 43 pixels per cell

/** Three fills for all fruits instead of three for each. `golden` replaces the fruit with that number. */
function fruits(ctx: Ctx, all: Fruit[], r: number, golden: number): void {
  const layer = (radius: number, shift: number, color: string): void => {
    ctx.beginPath();
    all.forEach(([x, y], i) => {
      if (i === golden) return;
      ctx.moveTo(x - shift + radius, y - shift);
      ctx.arc(x - shift, y - shift, radius, 0, TAU);
    });
    ctx.fillStyle = color;
    ctx.fill();
  };
  layer(r, 0, RIM);
  layer(r * 0.87, r * 0.07, FRUIT);
  layer(r * 0.3, r * 0.3, FRUIT_LIGHT);
  if (golden < 0) return;
  const [x, y] = all[golden], big = r * 1.12;
  dot(ctx, x, y, big, "#8a5a00");
  dot(ctx, x, y, big * 0.84, "#ffe23d");
  dot(ctx, x - big * 0.3, y - big * 0.32, big * 0.34, "#ffffff");
}

/** The load of a full truck. It replaces the oranges on the dark floor of the bed. */
export function drawLoad(ctx: Ctx, carId: number, { slide, golden }: TruckLook): void {
  const kind = loadKind(carId), shift = slide * SLIDE;
  if (kind === "loose") {
    const r = 0.069; // the pile gets denser at the board it slides to
    const moved = LOOSE.map(([x, y]): Fruit => [clamp(x + shift, FLOOR.min + r, FLOOR.max - r + 0.01), y]);
    fruits(ctx, moved, r, golden ? 4 : -1);
    return;
  }
  const inside = shift * 0.4; // boxes stand still, the fruits in them move
  if (kind === "crates") {
    const { w, h } = CRATE;
    ctx.fillStyle = WOOD_LIT;
    for (const c of CRATES) ctx.fillRect(c.x - w / 2, c.y - h / 2, w, h);
    ctx.fillStyle = "#5d3530";
    for (const c of CRATES) ctx.fillRect(c.x - w / 2 + 0.014, c.y - h / 2 + 0.014, w - 0.028, h - 0.028);
    const all = CRATES.flatMap(({ x, y }): Fruit[] => [[x - 0.036, y - 0.056], [x + 0.036, y - 0.056], [x - 0.036, y + 0.056], [x + 0.036, y + 0.056]]);
    fruits(ctx, all.map(([x, y]): Fruit => [x + inside * 0.4, y]), 0.046, golden ? 5 : -1);
    return;
  }
  const rings = (r: number, color: string): void => {
    ctx.beginPath();
    for (const { x, y } of BASKETS) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); }
    ctx.fillStyle = color;
    ctx.fill();
  };
  rings(BASKET, WOOD_LIT);
  rings(BASKET * 0.84, "#5d3530");
  fruits(ctx, BASKETS.map(({ x, y }): Fruit => [x + inside * 0.3, y]), 0.06, golden ? 1 : -1);
}

const HINGE = 0.11; // the cab turns around the front board of the bed
/** Turns the context into the space of the cab. Call it inside save and restore, before the cab is painted. */
export function bendCab(ctx: Ctx, bend: number): void {
  if (bend === 0) return;
  ctx.translate(HINGE, 0);
  ctx.rotate(bend);
  ctx.translate(-HINGE, 0);
}

/** Indicator, flash of the headlights and the leaf of a veteran. In the space of the cab, after the cab. */
export function drawCabDetails(ctx: Ctx, { signal, blink, flash }: TruckLook, veteran = false): void {
  const front = TRUCK.length / 2, side = TRUCK.width / 2;
  if (flash > 0) {
    ctx.beginPath();
    for (const y of [-0.1, 0.1]) {
      ctx.moveTo(front - 0.02, y - 0.02);
      ctx.lineTo(front + 0.34, y - 0.1);
      ctx.lineTo(front + 0.34, y + 0.1);
      ctx.lineTo(front - 0.02, y + 0.02);
    }
    const beam = ctx.createLinearGradient(front, 0, front + 0.34, 0);
    beam.addColorStop(0, `rgba(255,250,214,${0.85 * flash})`);
    beam.addColorStop(1, "rgba(255,250,214,0)");
    ctx.fillStyle = beam;
    ctx.fill();
    for (const y of [-0.1, 0.1]) dot(ctx, front - 0.012, y, 0.042, "#ffffff");
  }
  if (signal !== 0 && blink) {
    dot(ctx, front - 0.06, signal * side, 0.066, "rgba(255,226,61,.38)");
    dot(ctx, front - 0.06, signal * side, 0.034, INK);
    dot(ctx, front - 0.06, signal * side, 0.026, AMBER);
  }
  if (!veteran) return;
  ctx.save();
  ctx.translate(front - 0.033, 0);
  ctx.rotate(-1.1);
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.056, 0.036, 0, 0, TAU);
  ctx.fillStyle = CREAM;
  ctx.fill();
  leafShape(ctx, 0.046, 0.022);
  ctx.restore();
}

/** Pennants along both boards of the bed. In truck space, after the bed and before the cab. */
export function drawPennants(ctx: Ctx, { time, calm }: Env): void {
  const back = -TRUCK.length / 2, side = TRUCK.width / 2, w = 0.082;
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const x = back + i * w, flap = calm ? 0 : Math.sin(time * 9 + i * 1.3 + sign) * 0.014;
      ctx.beginPath();
      ctx.moveTo(x, sign * (side - 0.026));
      ctx.lineTo(x + w * 0.96, sign * (side - 0.026));
      ctx.lineTo(x + w * 0.4 + flap, sign * (side + 0.045));
      ctx.fillStyle = PENNANTS[(i + (sign > 0 ? 2 : 0)) % PENNANTS.length];
      ctx.fill();
    }
    ctx.fillStyle = INK;
    ctx.fillRect(back, sign * (side - 0.026) - 0.006, w * 5, 0.012);
  }
}

/**
 * The shadow in map space. `height` is 1 on a motorway: there it lies twice as far from the wheels.
 * `light` is the offset of a shadow for an object of height 1.
 */
/** How stuck every truck is, from 0 to 1. It rises while the core lets a truck wait and falls when it drives again. */
export class JamMemory {
  private heat = new Map<number, number>();
  private tick = -1;

  observe(obs: Observation): void {
    const passed = obs.tick - this.tick;
    if (passed === 0) return;
    const live = passed > 0 && passed <= 20, old = this.heat;
    this.tick = obs.tick;
    this.heat = new Map();
    for (const { id, status, waiting } of obs.cars) {
      if (status === "home") continue;
      const now = clamp((waiting - JAM_FROM) / JAM_RISE, 0, 1), heat = live ? Math.max(now, (old.get(id) ?? 0) - passed / JAM_FALL) : now;
      if (heat > 0) this.heat.set(id, heat);
    }
  }

  at(carId: number): number { return this.heat.get(carId) ?? 0; }
}

export function drawTruckShadow(ctx: Ctx, pose: Pose, height: number, light: Point): void {
  const { length, width } = TRUCK, far = 0.17 * (1 + height * 0.8);
  ctx.save();
  ctx.translate(pose.x + light.x * far, pose.y + light.y * far);
  ctx.rotate(pose.angle ?? 0);
  ctx.beginPath();
  ctx.roundRect(-length / 2, -width / 2, length, width, 0.07);
  ctx.fillStyle = shadeColor(0.42);
  ctx.fill();
  ctx.restore();
}
