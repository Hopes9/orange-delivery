// Everything random that is fixed by the seed: spawn list, weekly offers, order streams.
import type { Color, GameConfig, Item, Point, Reward } from "../types.ts";
import { CARS_PER_HOUSE, MAX_MOTORWAYS_OFFERED, WEEK_TICKS } from "../types.ts";
import type { Range } from "./balance.ts";
import { PACKAGES, STAGE1_BALANCE, STAGE2_BALANCE, TILES_ONLY, TILES_ONLY_CHANCE } from "./balance.ts";
import type { Kind } from "./space.ts";
import { cellsAt, createSpace, manhattan, objectCells, touches } from "./space.ts";

export type Rng = () => number;

/** Independent stream per (seed, name). Drawing from one never shifts another. */
export function stream(seed: number, name: string): Rng {
  let state = 2166136261;
  const text = `${seed}/${name}`;
  for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619);
  return () => { // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer in lo..hi, both included. */
const between = (rng: Rng, lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));
const oneOf = <T>(rng: Rng, items: T[]): T => items[Math.floor(rng() * items.length)];

function shuffled<T>(rng: Rng, items: T[]): T[] {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = between(rng, 0, i);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

interface Planned { tick: number; kind: Kind; color: Color; pos: Point; shape: Point[] }
/** `shape` holds the covered cells as offsets from `pos`. */
export interface Spawn extends Planned { id: number; carId: number }

export interface Upgrade { tick: number; buildingId: number }

const ONE_CELL: Point[] = [{ x: 0, y: 0 }];

/**
 * All spawns and upgrades, fixed at creation. At run time a spawn moves only if its planned cells are
 * taken, so player actions cannot change times, colors, ids or orders.
 */
export function planGame(config: GameConfig, water: Point[]): { spawns: Spawn[]; upgrades: Upgrade[] } {
  const { planned, upgraded } = config.map ? planStage2(config, water) : { planned: planStage1(config), upgraded: [] };
  // Houses first within a tick, so a building never appears before a house of its color.
  planned.sort((a, b) => a.tick - b.tick || (a.kind === b.kind ? 0 : a.kind === "house" ? -1 : 1));
  let nextCar = 1;
  const spawns = planned.map((s, i) => {
    const carId = nextCar;
    if (s.kind === "house") nextCar += CARS_PER_HOUSE;
    return { ...s, id: i + 1, carId };
  });
  return { spawns, upgrades: upgraded.map(({ tick, building }) => ({ tick, buildingId: planned.indexOf(building) + 1 })) };
}

function planStage1({ seed, width, height }: GameConfig): Planned[] {
  const balance = STAGE1_BALANCE;
  const times = stream(seed, "times");
  const places = stream(seed, "places");
  const cells = objectCells(width, height, []);
  const planned: Planned[] = [];

  const pick = (fits: (p: Point) => boolean): Point | null => {
    const free = cells.filter((c) => !planned.some((o) => touches(o.pos, c)));
    const good = free.filter(fits);
    const pool = good.length > 0 ? good : free;
    return pool.length > 0 ? oneOf(places, pool) : null;
  };
  const buildings = (color?: Color) =>
    planned.filter((o) => o.kind === "building" && (color === undefined || o.color === color));
  const add = (tick: number, kind: Kind, color: Color, pos: Point | null): void => {
    if (pos) planned.push({ tick, kind, color, pos, shape: ONE_CELL });
  };
  const addBuilding = (tick: number, color: Color): void => {
    const first = buildings().length === 0;
    add(tick, "building", color, pick((p) => {
      if (first) {
        return Math.abs(p.x - (width - 1) / 2) <= width / 5 && Math.abs(p.y - (height - 1) / 2) <= height / 5;
      }
      const nearest = Math.min(...buildings().map((b) => manhattan(b.pos, p)));
      return nearest >= balance.buildingDistance.min && nearest <= balance.buildingDistance.max;
    }));
  };
  const addHouse = (tick: number, color: Color): void => {
    const same = buildings(color);
    if (same.length === 0) return;
    // The building with the fewest houses near it gets the next one.
    const { min, max } = balance.houseDistance;
    const load = (b: Planned): number =>
      planned.filter((o) => o.kind === "house" && o.color === color && manhattan(o.pos, b.pos) <= max).length;
    const target = same.reduce((best, b) => (load(b) < load(best) ? b : best));
    add(tick, "house", color, pick((p) => {
      const d = manhattan(target.pos, p);
      return d >= min && d <= max && buildings().every((b) => manhattan(b.pos, p) >= balance.houseClearance);
    }));
  };

  addBuilding(0, "red");
  addHouse(0, "red");
  addHouse(between(times, 150, 350), "red");
  for (let week = 2; week <= balance.lastSpawnWeek; week++) {
    const tick = (week - 1) * WEEK_TICKS + between(times, 20, 150);
    const buildingWeek = week === 2 || (week - 3) % balance.buildingEveryWeeks === 0;
    let color: Color = "blue";
    if (week > 2) color = buildings("red").length <= buildings("blue").length ? "red" : "blue";
    if (buildingWeek && buildings().length < balance.maxBuildings) addBuilding(tick, color);
    addHouse(tick, color);
  }
  return planned;
}

/** Distance outside of the range, 0 inside it. */
const miss = (d: number, range: Range): number => Math.max(range.min - d, d - range.max, 0);

interface PlannedUpgrade { tick: number; building: Planned }

function planStage2({ seed, width, height }: GameConfig, water: Point[]): { planned: Planned[]; upgraded: PlannedUpgrade[] } {
  const balance = STAGE2_BALANCE;
  const times = stream(seed, "times");
  const places = stream(seed, "places");
  const space = createSpace(width, height, water);
  const allCells = objectCells(width, height, water);
  let cells = allCells;
  const planned: Planned[] = [];
  const upgraded: PlannedUpgrade[] = [];
  const colors: Color[] = ["red"];

  const list = (kind: Kind, color: Color): Planned[] => planned.filter((o) => o.kind === kind && o.color === color);
  /** Takes the free place with the lowest penalty. Equal penalties are in random order. */
  const add = (tick: number, kind: Kind, color: Color, shape: Point[], penalty: (p: Point) => number): void => {
    const order = shuffled(places, cells).map((pos) => ({ pos, cost: penalty(pos) })).sort((a, b) => a.cost - b.cost);
    const found = order.find(({ pos }) => space.fits(kind, pos, cellsAt(pos, shape), () => false));
    if (!found) return;
    space.add(kind, found.pos, cellsAt(found.pos, shape));
    planned.push({ tick, kind, color, pos: found.pos, shape });
  };

  const addBuilding = (tick: number, color: Color): void => {
    const [w, h] = places() < 0.5 ? [3, 2] : [2, 3];
    const entrance = { x: places() < 0.5 ? 0 : w - 1, y: places() < 0.5 ? 0 : h - 1 }; // a corner
    const shape: Point[] = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) shape.push({ x: x - entrance.x, y: y - entrance.y });
    const others = planned.filter((o) => o.kind === "building");
    const fromCenter = (p: Point): number => miss(Math.abs(p.x - (width - 1) / 2), { min: 0, max: width / 5 })
      + miss(Math.abs(p.y - (height - 1) / 2), { min: 0, max: height / 5 });
    add(tick, "building", color, shape, (p) => (others.length === 0 ? fromCenter(p)
      : miss(Math.min(...others.map((b) => manhattan(b.pos, p))), balance.buildingDistance)));
  };

  /** Number of same-color houses connected to this one by touching. */
  const groupSize = (house: Planned): number => {
    const group = [house];
    const rest = new Set(list("house", house.color).filter((h) => h !== house));
    for (const h of group) for (const o of rest) if (touches(h.pos, o.pos)) { rest.delete(o); group.push(o); }
    return group.length;
  };
  const addHouse = (tick: number, color: Color, mayGroup: boolean): void => {
    const buildings = list("building", color);
    if (buildings.length === 0) return;
    const growing = list("house", color).filter((h) => groupSize(h) < balance.groupMax);
    if (mayGroup && growing.length > 0 && places() < balance.groupChance) {
      add(tick, "house", color, ONE_CELL, (p) => Math.min(...growing.map((h) => (touches(h.pos, p) ? 0 : manhattan(h.pos, p)))));
      return;
    }
    // A new group starts near the building with the fewest houses around it.
    const load = (b: Planned): number =>
      list("house", color).filter((h) => manhattan(h.pos, b.pos) <= balance.houseDistance.max).length;
    const target = buildings.reduce((best, b) => (load(b) < load(best) ? b : best));
    add(tick, "house", color, ONE_CELL, (p) => miss(manhattan(target.pos, p), balance.houseDistance));
  };

  /** Color with the lowest score. Ties are random. */
  const lowest = (score: (c: Color) => number): Color => {
    const min = Math.min(...colors.map(score));
    return oneOf(places, colors.filter((c) => score(c) === min));
  };
  const isCircle = (b: Planned): boolean => upgraded.some((u) => u.building === b);
  /** Houses the color should have for its squares and circles. */
  const housesFor = (c: Color): number => list("building", c)
    .reduce((sum, b) => sum + (isCircle(b) ? balance.housesPerCircle : balance.housesPerSquare), 0);
  const needsHouse = (): Color => lowest((c) => list("house", c).length / Math.max(1, housesFor(c)));

  /** Upgrades a square if its color has enough houses for one more circle. */
  const upgrade = (tick: number): boolean => {
    const buildings = planned.filter((o) => o.kind === "building");
    if (upgraded.length + 1 > buildings.length * balance.upgrades.maxShare) return false;
    const extra = balance.housesPerCircle - balance.housesPerSquare;
    const ready = buildings.filter((b) => !isCircle(b) && list("house", b.color).length >= housesFor(b.color) + extra);
    if (ready.length === 0) return false;
    upgraded.push({ tick, building: oneOf(places, ready) });
    return true;
  };

  addBuilding(0, "red");
  const home = space.regionOf(planned[0].pos);
  const others = shuffled(places, [...new Set(allCells.map(space.regionOf))].filter((r) => r !== home));
  /** Week 1 uses the home region only. Later each bridge the player could have had opens one more. */
  const openRegions = (bridges: number): void => {
    const open = new Set([home, ...others.slice(0, bridges)]);
    cells = allCells.filter((p) => open.has(space.regionOf(p)));
  };
  openRegions(0);
  addHouse(0, "red", false);
  addHouse(between(times, 150, 350), "red", true);

  const nextOffer = offerStream(seed);
  let waitingUpgrades = 0;
  let bridges = 1;
  for (let week = 2; week <= balance.lastSpawnWeek; week++) {
    if (nextOffer().some((r) => r.item === "bridge")) bridges++;
    openRegions(bridges);
    const start = (week - 1) * WEEK_TICKS;
    const tick = start + between(times, 20, 150);
    const debut = balance.debuts[week];
    if (debut) colors.push(debut);
    const newBuilding = debut !== undefined || week % balance.buildingEveryWeeks === 0;
    const color = debut ?? (newBuilding ? lowest((c) => list("building", c).length) : needsHouse());
    if (newBuilding) addBuilding(tick, color);
    addHouse(tick, color, !newBuilding);
    for (let i = 1; i < balance.housesPerWeek; i++) addHouse(start + between(times, 200, 550), needsHouse(), true);
    // Upgrades come after the spawns of the week, so the house count is final.
    const { firstWeek, everyWeeks } = balance.upgrades;
    if (week >= firstWeek && (week - firstWeek) % everyWeeks === 0) waitingUpgrades++;
    const upgradeTick = start + between(times, 555, WEEK_TICKS - 5);
    if (waitingUpgrades > 0 && upgrade(upgradeTick)) waitingUpgrades--;
  }
  return { planned, upgraded };
}

/** The weekly offers in order. They have their own stream, so choices cannot shift them. */
export function offerStream(seed: number): () => [Reward, Reward] {
  const rng = stream(seed, "offers");
  let motorways = 0;
  return () => {
    const items = (Object.keys(PACKAGES) as Item[]).filter((i) => i !== "motorway" || motorways < MAX_MOTORWAYS_OFFERED);
    const first = oneOf(rng, items);
    const second = rng() < TILES_ONLY_CHANCE ? null : oneOf(rng, items.filter((i) => i !== first));
    if (first === "motorway" || second === "motorway") motorways++;
    const offer: [Reward, Reward] = [{ ...PACKAGES[first] }, { ...(second ? PACKAGES[second] : TILES_ONLY) }];
    return rng() < 0.5 ? offer : [offer[1], offer[0]];
  };
}
