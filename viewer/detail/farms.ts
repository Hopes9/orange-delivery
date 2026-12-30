// Farms: a wide gable roof in the color of the network, two doors that glow while their truck is at home, and two orange trees.
// Units are cells.
import type { Car, House, Observation, Point } from "../../src/types.ts";
import { key } from "../geometry.ts";
import { mark } from "../draw.ts"; // a function only, so an import back from draw.ts is safe
import { noise } from "../terrain.ts";
import type { Drive } from "./drive.ts";
import { CREAM, dot, FRUIT, FRUIT_DARK, FRUIT_LIT, INK, mix, PAINT, shadeColor, slab, TAU, tree } from "./look.ts";

type Ctx = CanvasRenderingContext2D;
export interface Env {
  time: number; tick: number; week: number; weekPart: number; calm: boolean;
  now?: number; // seconds on a clock that also runs on pause, without it `tick` / 10
  view: { x: number; y: number; w: number; h: number };
}

const NOON: Point = { x: 0.3, y: 0.97 };

const clamp = (v: number, min = 0, max = 1): number => Math.min(max, Math.max(min, v));
/** Farm number modulo `n`, for looks that never change. */
const nth = (id: number, n: number): number => ((id % n) + n) % n;

// ---- Choices that never change ----
export type RoofKind = "boards" | "tiles" | "thatch";
const ROOFS: RoofKind[] = ["boards", "tiles", "thatch"];
export const roofKind = (houseId: number): RoofKind => ROOFS[nth(houseId, 3)];
export const hasVane = (houseId: number): boolean => nth(Math.floor(houseId / 3), 3) === 1; // every third, with any roof
export const hasHive = (houseId: number): boolean => nth(houseId, 4) === 0;

// ---- Neighbours ----
export interface FarmGroup { farms: House[]; gates: [House, House][] } // the first farm of a gate is the left or upper one
/** Farms of one color that touch side by side. A farm without such a neighbour is a group of its own. */
export function farmGroups(houses: House[]): FarmGroup[] {
  const at = new Map(houses.map((h) => [key(h.pos), h]));
  const seen = new Set<House>(), groups: FarmGroup[] = [];
  for (const first of houses) {
    if (seen.has(first)) continue;
    seen.add(first);
    const group: FarmGroup = { farms: [first], gates: [] };
    for (const farm of group.farms) { // grows while it runs
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const other = at.get(key({ x: farm.pos.x + dx, y: farm.pos.y + dy }));
        if (!other || other.color !== farm.color) continue;
        if (dx + dy > 0) group.gates.push([farm, other]); // once for each pair
        if (!seen.has(other)) { seen.add(other); group.farms.push(other); }
      }
    }
    groups.push(group);
  }
  return groups;
}

// ---- Fruit ----
type Tree = [dx: number, dy: number, r: number];
const TREES: Tree[] = [[-0.41, 0.36, 0.2], [0.42, -0.36, 0.17]]; // one for each truck
/** Angle on its tree. The trees have room for the load of their truck, the other fruits are only counted. */
const FRUITS: number[] = [2.7, 3.6, 4.9, 1.6, 0.6, 5.1, 5.7, 3.1, 5.8, 2.1, 0.4, 3.9, 4.7];
export const FRUIT_COUNT = FRUITS.length;
const LOAD_FRUITS = [[0, 2, 4], [1, 3, 6]]; // picked for the trip of each of the two trucks
const SPARE_FRUITS = [5, 8, 9, 10, 7, 11, 12]; // one more is picked at every start
const GROW_TICKS = 50; // 5 seconds at speed 1x
const PICK_TICKS = 4;

export interface TruckSlot { away: boolean; since: number } // tick of the last start or return, -Infinity if unknown
export interface Pick { n: number; tick: number }           // the start with number `n` on this farm

/** Size of every fruit, from 0 to 1. Each truck on a trip leaves 3 places empty, and each start picks 1 fruit that grows again. */
export function fruitSizes(trucks: TruckSlot[], picks: Pick[], tick: number): number[] {
  const sizes: number[] = Array(FRUIT_COUNT).fill(1);
  trucks.slice(0, LOAD_FRUITS.length).forEach(({ away, since }, slot) => {
    const age = tick - since;
    LOAD_FRUITS[slot].forEach((fruit, i) => { sizes[fruit] = away ? 1 - clamp((age - i) / PICK_TICKS) : clamp((age - i * 8) / (GROW_TICKS - 16)); });
  });
  for (const { n, tick: start } of picks) {
    const age = tick - start, fruit = SPARE_FRUITS[n % SPARE_FRUITS.length];
    const size = age < PICK_TICKS ? 1 - clamp(age / PICK_TICKS) : clamp((age - PICK_TICKS) / (GROW_TICKS - PICK_TICKS));
    sizes[fruit] = Math.min(sizes[fruit], size);
  }
  return sizes;
}

/** Fruits that are at least half grown. */
export const fruitCount = (sizes: number[]): number => sizes.filter((s) => s >= 0.5).length;

const FALL_TICKS = 100, MAX_FALLEN = 6;
/** Fruits on the ground of a farm that has had no road for `ticks` ticks. */
export const fallenCount = (ticks: number): number => clamp(Math.floor(ticks / FALL_TICKS), 0, MAX_FALLEN);
const FALLEN: Point[] = [{ x: -0.3, y: 0.53 }, { x: 0.13, y: 0.52 }, { x: 0.36, y: 0.5 }, { x: -0.12, y: 0.56 }, { x: -0.52, y: 0.2 }, { x: 0.5, y: 0.24 }];

// ---- Memory ----
const DOOR_TICKS = 3, DOOR_HOLD = 5; // the doors close half a second after a truck has passed
const WALK_TICKS = 6;
export const BUILD_TICKS = 6; // 0.6 seconds on the clock, at every game speed
/** Tenths of a second, as ticks at speed 1x. */
const clockOf = (env: Env): number => (env.now === undefined ? env.tick : env.now * 10);

interface Farm {
  born: number;        // on the clock, -Infinity if it was there at the first look
  trucks: TruckSlot[];
  picks: Pick[];
  starts: number;
  doors: { open: boolean; since: number; hold: number }[]; // hold: last tick with a truck in the doorway
  idle: { yes: boolean; since: number };                   // all trucks are at home
  noRoad: number | null;                                   // tick since which it has no road
}

/** From 0 closed to 1 open. */
export function doorOpening({ open, since }: { open: boolean; since: number }, tick: number, calm: boolean): number {
  const part = clamp((tick - since) / DOOR_TICKS);
  if (calm) return open ? 1 : 0;
  return open ? part : 1 - part;
}

/** A truck that is about to leave its farm or to drive into it. */
export function inDoorway(car: Car, home: Point): boolean {
  if (car.status === "home") return false;
  if (car.from === null) return true;
  return car.status === "toHome" && !car.motorway && car.progress >= 2
    && Math.max(Math.abs(car.pos.x - home.x), Math.abs(car.pos.y - home.y)) === 1;
}

const DOOR_OUT = 0.7, DOOR_HOME = 1.1; // cells from the middle of the farm at which a drawn truck needs open doors

/** Remembers the last starts and returns. Feed it every tick once, in order. */
export class FarmMemory {
  private tick = -1;
  private farms = new Map<number, Farm>();

  /** The same tick may come again. A step back or a jump over more than 20 ticks starts afresh. `now` is in seconds.
   *  With `drive` the farm answers to the drawn trucks, without it to those of the core. */
  observe(obs: Observation, now = obs.tick / 10, drive?: Drive): void {
    const fresh = this.tick < 0 || obs.tick < this.tick || obs.tick > this.tick + 20;
    if (fresh) this.farms.clear();
    this.tick = obs.tick;
    const { tick } = obs;
    const back = new Set(drive?.news.filter((m) => m.kind === "home").map((m) => m.carId));
    const linked = new Set<string>();
    for (const { a, b } of obs.edges) { linked.add(key(a)); linked.add(key(b)); }
    const cars = new Map<number, Car[]>();
    for (const car of obs.cars) { const list = cars.get(car.houseId); if (list) list.push(car); else cars.set(car.houseId, [car]); }
    for (const h of obs.houses) {
      const own = cars.get(h.id) ?? [];
      let farm = this.farms.get(h.id);
      if (!farm || farm.trucks.length !== own.length) {
        farm = {
          born: fresh ? -Infinity : now * 10, picks: [], starts: 0, noRoad: null,
          trucks: own.map((c) => ({ away: c.status !== "home", since: -Infinity })),
          doors: own.map(() => ({ open: false, since: -Infinity, hold: -Infinity })),
          idle: { yes: own.every((c) => c.status === "home"), since: -Infinity },
        };
        this.farms.set(h.id, farm);
      }
      const { trucks, doors, idle } = farm;
      own.forEach((car, i) => {
        const pose = drive?.pose(car.id, tick), truck = trucks[i], door = doors[i];
        const away = drive ? !!pose : car.status !== "home", again = away && truck.away && back.has(car.id); // in and out within one tick
        if (away !== truck.away || again) {
          trucks[i] = { away, since: tick };
          if (away) farm.picks.push({ n: farm.starts++, tick }); else door.hold = tick;
        }
        const near = pose && Math.max(Math.abs(pose.x - h.pos.x), Math.abs(pose.y - h.pos.y)) < (pose.loaded ? DOOR_OUT : DOOR_HOME);
        if (drive ? near || (car.from === null && car.status === "toBuilding") : inDoorway(car, h.pos)) door.hold = tick;
        const open = tick - door.hold < DOOR_HOLD;
        if (open !== door.open) { door.open = open; door.since = tick; }
      });
      farm.picks = farm.picks.filter((p) => tick - p.tick <= GROW_TICKS);
      const yes = trucks.every((t) => !t.away);
      if (yes !== idle.yes) farm.idle = { yes, since: tick };
      farm.noRoad = linked.has(key(h.pos)) ? null : farm.noRoad ?? tick;
    }
  }

  get(houseId: number): Farm | undefined { return this.farms.get(houseId); }

  /** Farms that are still being put together. Leave them out of the cached layer and draw them with drawNewFarms. */
  newFarms(now: number): Set<number> {
    const ids = new Set<number>();
    for (const [id, { born }] of this.farms) if (now * 10 - born < BUILD_TICKS) ids.add(id);
    return ids;
  }
}

// ---- The farm itself ----
const HOUSE = { x: -0.42, y: -0.39, w: 0.84, h: 0.72 }, WALL = 0.13; // the roof, and the height of the wall under its eaves

/** The roof has one slope in the sun and one in the shade. The mark of the network lies on the ridge. */
function house(ctx: Ctx, h: House): void {
  const { x, y } = h.pos, { top, lit, side } = PAINT[h.color], { w, h: high } = HOUSE, a = x + HOUSE.x, b = y + HOUSE.y;
  slab(ctx, a + 0.03, b + high - 0.06, w - 0.06, WALL + 0.06, 0.03, "#c08a68");
  slab(ctx, a + 0.03, b + high, w - 0.06, 0.035, 0, shadeColor(0.45));
  slab(ctx, a, b, w, high * 0.52, [0.05, 0.05, 0, 0], lit);
  slab(ctx, a, b + high * 0.48, w, high * 0.52, [0, 0, 0.05, 0.05], mix(top, side, 0.22));
  ctx.beginPath();
  if (roofKind(h.id) === "tiles") for (let row = 1; row < 7; row++) { ctx.moveTo(a + 0.02, b + row * high / 7); ctx.lineTo(a + w - 0.02, b + row * high / 7); }
  else for (let i = 1; i < 8; i++) { ctx.moveTo(a + w * i / 8, b + 0.02); ctx.lineTo(a + w * i / 8, b + high - 0.02); }
  ctx.globalAlpha *= 0.32;
  ctx.strokeStyle = side;
  ctx.lineWidth = 0.022;
  ctx.stroke();
  ctx.globalAlpha /= 0.32;
  slab(ctx, a - 0.02, b + high * 0.48 - 0.03, w + 0.04, 0.055, 0.02, mix(lit, "#ffffff", 0.45));
  const middle = b + high * 0.5;
  dot(ctx, x + 0.025, middle + 0.03, 0.24, shadeColor(0.4));
  dot(ctx, x, middle, 0.24, CREAM);
  mark(ctx, h.color, x, middle + (h.color === "green" ? 0.02 : 0), 0.14, side);
}

/** All farms without anything that moves. Layer: aboveCars, cached. `hidden` holds the ids of farms that drawNewFarms paints. */
export function drawFarms(ctx: Ctx, obs: Observation, hidden: ReadonlySet<number> = new Set(), _light?: Point): void {
  const shown = obs.houses.filter((h) => !hidden.has(h.id));
  for (const h of shown) house(ctx, h);
  for (const h of shown) TREES.forEach(([dx, dy, r], i) => tree(ctx, h.pos.x + dx, h.pos.y + dy, r, "grid", (h.id * 0.37 + i * 0.5) % 1));
}

/** Scale of the fence, the barn and each of the five trees at `age` ticks. Parts of a finished farm have scale 1. */
export function buildStage(age: number): { fence: number; barn: number; trees: number[] } {
  const pop = (start: number, length: number): number => {
    const t = clamp((age - start) / length);
    return t === 0 ? 0 : 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2; // goes a little above 1 before it settles
  };
  return { fence: pop(0, 1.8), barn: pop(1.6, 1.8), trees: TREES.map((_, i) => pop(3 + i * 0.4, 1.4)) };
}

/** Farms that appeared a moment ago: fence, then barn, then trees. Calm: the whole farm fades in. Layer: aboveCars. */
export function drawNewFarms(ctx: Ctx, obs: Observation, env: Env, memory: FarmMemory): void {
  for (const h of obs.houses) {
    const age = clockOf(env) - (memory.get(h.id)?.born ?? -Infinity);
    if (age >= BUILD_TICKS) continue;
    const { x, y } = h.pos, stage = env.calm ? buildStage(BUILD_TICKS) : buildStage(Math.max(0, age));
    const scaled = (cx: number, cy: number, scale: number, paint: () => void): void => {
      if (scale <= 0) return;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
      paint();
      ctx.restore();
    };
    ctx.save();
    if (env.calm) ctx.globalAlpha *= clamp(age / BUILD_TICKS);
    scaled(x, y, stage.fence, () => slab(ctx, x - 0.42, y - 0.4, 0.84, 0.84, 0.1, "#c08a68")); // the floor
    scaled(x, y, stage.barn, () => house(ctx, h));
    TREES.forEach(([dx, dy, r], i) => scaled(x + dx, y + dy, stage.trees[i], () => tree(ctx, x + dx, y + dy, r, "grid", (h.id * 0.37 + i * 0.5) % 1)));
    ctx.restore();
  }
}

// ---- What moves ----
/** Collects shapes of one color, so every color costs one fill for all farms. */
class Batch {
  private readonly shapes = new Map<string, number[]>(); // x, y, w, h; discs have h = -1 and the radius as w
  rect(color: string, x: number, y: number, w: number, h: number): void { this.list(color).push(x, y, w, h); }
  disc(color: string, x: number, y: number, r: number): void { this.list(color).push(x, y, r, -1); }
  private list(color: string): number[] {
    let list = this.shapes.get(color);
    if (!list) this.shapes.set(color, list = []);
    return list;
  }
  /** Paints the colors in the order given here, then the rest in the order of their first use. */
  constructor(...order: string[]) { for (const color of order) this.list(color); }
  paint(ctx: Ctx): void {
    for (const [color, list] of this.shapes) {
      if (list.length === 0) continue;
      ctx.beginPath();
      for (let i = 0; i < list.length; i += 4) {
        const x = list[i], y = list[i + 1], w = list[i + 2], h = list[i + 3];
        if (h < 0) { ctx.moveTo(x + w, y); ctx.arc(x, y, w, 0, TAU); } else ctx.rect(x, y, w, h);
      }
      ctx.fillStyle = color;
      ctx.fill();
    }
  }
}

const DOORS = [-0.19, 0.19], DOOR = { y: 0.345, w: 0.17, h: 0.105 };

/** Where the farmer walks: to and fro below the doors, with a rest at the trees on both ends. */
export function farmerAt(houseId: number, time: number): Point {
  const part = (time / 14 + noise(`farmer/${houseId}`)) % 1, there = part < 0.5 ? part * 2 : 2 - part * 2;
  const t = clamp((there - 0.18) / 0.64);
  return { x: -0.165 + 0.33 * t * t * (3 - 2 * t), y: 0.372 };
}

/**
 * Fruit and doors of all farms. Layer: aboveCars, every frame, after drawFarms. Both tell the same: a glowing door
 * and a tree with fruit mean a free truck.
 */
export function drawFarmLife(ctx: Ctx, obs: Observation, env: Env, memory: FarmMemory): void {
  const { view, tick, calm } = env, doors = new Batch(INK), fruit = new Batch(FRUIT_DARK, FRUIT, FRUIT_LIT);
  const round = (x: number, y: number, r: number): void => {
    fruit.disc(FRUIT_DARK, x, y, r);
    fruit.disc(FRUIT, x - r * 0.1, y - r * 0.12, r * 0.86);
    if (r > 0.03) fruit.disc(FRUIT_LIT, x - r * 0.32, y - r * 0.34, r * 0.32);
  };
  for (const h of obs.houses) {
    const farm = memory.get(h.id), { x, y } = h.pos;
    if (!farm || clockOf(env) - farm.born < BUILD_TICKS) continue;
    if (x < view.x - 1 || y < view.y - 1 || x > view.x + view.w + 1 || y > view.y + view.h + 1) continue;
    const sizes = fruitSizes(farm.trucks, farm.picks, tick);
    LOAD_FRUITS.forEach((load, truck) => load.forEach((i) => {
      const [dx, dy, r] = TREES[truck], size = sizes[i];
      if (truck < farm.trucks.length && size > 0.1) round(x + dx + Math.cos(FRUITS[i]) * r * 0.5, y + dy + Math.sin(FRUITS[i]) * r * 0.5, r * 0.3 * size);
    }));
    if (farm.noRoad !== null) for (let i = fallenCount(tick - farm.noRoad) - 1; i >= 0; i--) round(x + FALLEN[i].x, y + FALLEN[i].y, 0.036);
    farm.doors.forEach((door, i) => { // the leaves move to both sides of the doorway
      if (i >= DOORS.length) return;
      const home = !farm.trucks[i].away, open = doorOpening(door, tick, calm), left = x + DOORS[i] - DOOR.w / 2, top = y + DOOR.y;
      doors.rect(INK, left - 0.012, top - 0.012, DOOR.w + 0.024, DOOR.h + 0.012);
      if (home || door.open) doors.rect("#ffd98a", left + 0.008, top, DOOR.w - 0.016, DOOR.h);
      const leaf = DOOR.w / 2 * (1 - open * 0.72) - (home ? 0.03 : 0);
      for (const lx of [left, left + DOOR.w - leaf]) doors.rect(home ? "#e2a04e" : "#6b4038", lx + 0.004, top, Math.max(0.01, leaf - 0.008), DOOR.h);
    });
  }
  doors.paint(ctx);
  fruit.paint(ctx);
}
