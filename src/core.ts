// Deterministic game core. Rules are in RULES.md, shapes in types.ts, balance in core/balance.ts.
// Runs in Node and in a browser: no node: imports, no Date, no Math.random.
import type {
  Bridge, Building, Car, Command, CommandResult, Control, CreateGame, Edge, Game, GameConfig, GameEvent, House,
  Item, Motorway, Observation, Point, Reward,
} from "./types.ts";
import {
  ARRIVAL_RELIEF, CARS_PER_HOUSE, CIRCLE_PIN_CAP, CIRCLE_PIN_LIMIT, DIAGONAL_EXTRA_TICKS, JUNCTION_GAP, LIGHT_GAP,
  LIGHT_GAP_BUSY, MOTORWAY_TICKS_PER_CELL, OVERFLOW_LIMIT, PIN_CAP, PIN_LIMIT, ROUNDABOUT_GAP, STAGE2, START_TILES,
  STUCK_LIMIT, TICKS_PER_CELL, WEEK_TICKS, WEEK_TILES,
} from "./types.ts";
import { ORDER_GRACE, ORDER_SPREAD, STAGE1_BALANCE, STAGE2_BALANCE } from "./core/balance.ts";
import { isMapName, waterOf } from "./core/maps.ts";
import type { Rng, Spawn } from "./core/plan.ts";
import { offerStream, planGame, stream } from "./core/plan.ts";
import { cellsAt, createSpace, manhattan, objectCells, touches } from "./core/space.ts";

// ---- Limits ----
const MAX_STEP = 5000;
const MIN_WIDTH = 8;
const MIN_HEIGHT = 6;
const MAX_SIDE = 200;
const OVERFLOW_DECAY = 2;
const MOTORWAY_MIN_DISTANCE = 4;
const START_BRIDGES = 1;

// Directions in tie-break order: up, up-right, right, down-right, down, down-left, left, up-left.
// Odd numbers are diagonal and exist only in stage 2. The opposite of d is (d + 4) % 8.
const DX = [0, 1, 1, 1, 0, -1, -1, -1];
const DY = [-1, -1, 0, 1, 1, 1, 0, -1];
const DIRS = [0, 1, 2, 3, 4, 5, 6, 7];
/** Directions to later cells in (y, x) order, sorted by the target cell. */
const FORWARD = [2, 5, 4, 3];
const opposite = (dir: number): number => (dir + 4) % 8;
const isDiagonal = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) === 1 && Math.abs(a.y - b.y) === 1;

// Cell kinds
const EMPTY = 0;
const ROAD = 1;
/** A house or the entrance of a building: roads may end here. */
const OBJECT = 2;
/** The other cells of a large building: nothing connects. */
const WALL = 3;

interface BuildingState extends Building { rng: Rng; nextOrder: number; overflowing: boolean }
interface BridgeState { id: number; cells: number[]; horizontal: boolean }
interface MotorwayState { id: number; from: number; to: number; ticks: number }
/** A car that is ready to enter a junction cell. */
interface JunctionEntry { car: Car; next: number }
/** A due spawn without a place on the map yet. `building` already collects orders. */
interface PendingSpawn { spawn: Spawn; building: BuildingState | null; triedVersion: number }
interface Pin { buildingId: number; carId: number | null }

function checkConfig(c: GameConfig): void {
  const int = (v: number, lo: number, hi: number): boolean => Number.isInteger(v) && v >= lo && v <= hi;
  if (!Number.isSafeInteger(c.seed)) throw new Error("seed must be an integer");
  if (!int(c.width, MIN_WIDTH, MAX_SIDE)) throw new Error(`width must be ${MIN_WIDTH} to ${MAX_SIDE}`);
  if (!int(c.height, MIN_HEIGHT, MAX_SIDE)) throw new Error(`height must be ${MIN_HEIGHT} to ${MAX_SIDE}`);
  if (!int(c.target, 1, Number.MAX_SAFE_INTEGER)) throw new Error("target must be a positive integer");
  if (c.map === undefined) return;
  if (!isMapName(c.map)) throw new Error("unknown map");
  if (c.width !== STAGE2.width || c.height !== STAGE2.height) {
    throw new Error(`a game with a map needs a ${STAGE2.width}x${STAGE2.height} grid`);
  }
}

export const createGame: CreateGame = (config: GameConfig): Game => {
  checkConfig(config);
  const { seed, width, height, target, map } = config;
  const stage2 = map !== undefined;
  const size = width * height;
  const water = map ? waterOf(map) : [];
  const orders = map ? STAGE2_BALANCE.orders[map] : STAGE1_BALANCE.orders;
  const objectSpots = objectCells(width, height, water);
  const space = createSpace(width, height, water);
  const { spawns, upgrades } = planGame(config, water);
  let nextSpawn = 0;
  let pending: PendingSpawn[] = [];
  /** Grows with every change of roads and objects. A pending spawn is tried again only after a change. */
  let mapVersion = 0;
  let nextUpgrade = 0;

  let tick = 0;
  let score = 0;
  let status: Observation["status"] = "playing";
  let tilesLeft = START_TILES;
  const kind = new Uint8Array(size);
  const isHouse = new Uint8Array(size);
  /** Bit d is set if the cell has an edge in direction d. */
  const links = new Uint8Array(size);
  /** Tick of the last car admitted to a junction cell. */
  const admitted = new Array<number>(size).fill(-JUNCTION_GAP);
  const houses: House[] = [];
  const buildings: BuildingState[] = [];
  const cars: Car[] = [];
  /** Ticks a car still spends in its house because it came home diagonally. */
  const homeExtra = new Map<number, number>();
  /** Tick from which a car has no extra ticks left at home. */
  const settledAt = new Map<number, number>();
  /** Oldest first. */
  let pins: Pin[] = [];
  /** Routing tables by target cell. Cleared when roads change. */
  const routes = new Map<number, Int32Array>();

  // Stage 2 state. Stays empty in stage 1.
  const isWater = new Uint8Array(size);
  for (const w of water) isWater[w.y * width + w.x] = 1;
  const nextOffer = offerStream(seed);
  let offer: [Reward, Reward] | null = null;
  const inventory: Record<Item, number> = { bridge: START_BRIDGES, light: 0, roundabout: 0, motorway: 0 };
  let bridges: BridgeState[] = [];
  let nextBridgeId = 1;
  let motorways: MotorwayState[] = [];
  let nextMotorwayId = 1;
  const controls = new Map<number, Control["item"]>();

  // ---- Grid ----
  const at = (p: Point): number => p.y * width + p.x;
  const point = (cell: number): Point => ({ x: cell % width, y: Math.floor(cell / width) });
  const inside = (p: Point): boolean => p.x >= 0 && p.y >= 0 && p.x < width && p.y < height;
  const move = (cell: number, dir: number): number => cell + DX[dir] + DY[dir] * width;
  const linked = (cell: number, dir: number): boolean => (links[cell] & (1 << dir)) !== 0;
  const directionTo = (a: Point, b: Point): number => DIRS.findIndex((d) => a.x + DX[d] === b.x && a.y + DY[d] === b.y);
  const show = (p: Point): string => `(${p.x},${p.y})`;

  const motorwayAt = (cell: number): MotorwayState | undefined =>
    motorways.find((m) => m.from === cell || m.to === cell);
  const otherEnd = (m: MotorwayState, cell: number): number => (m.from === cell ? m.to : m.from);
  /** Edges that count for the junction rule. Stage 2 leaves out edges to houses. */
  const junctionEdges = (cell: number): number => {
    if (kind[cell] !== ROAD) return 0;
    let edges = motorwayAt(cell) ? 1 : 0;
    for (const dir of DIRS) if (linked(cell, dir) && !(stage2 && isHouse[move(cell, dir)])) edges++;
    return edges;
  };
  const isJunction = (cell: number): boolean => junctionEdges(cell) >= 3;
  const junctionGap = (cell: number): number => {
    const control = controls.get(cell);
    if (control === "roundabout") return ROUNDABOUT_GAP;
    if (control === "light") return junctionEdges(cell) > 3 ? LIGHT_GAP_BUSY : LIGHT_GAP;
    return JUNCTION_GAP;
  };

  // ---- Routing ----
  /** Ticks spent in `next` before the car can leave it. The trip ends on arrival at the goal. */
  const ticksIn = (next: number, dir: number, goal: number): number =>
    (next === goal ? 0 : TICKS_PER_CELL + (dir % 2) * DIAGONAL_EXTRA_TICKS);

  /**
   * Ticks from leaving a cell to arriving at the goal, without waiting. -1 if unreachable.
   * Dijkstra from the goal. Costs are small integers, so one list per cost replaces a heap.
   */
  function routesTo(goal: number): Int32Array {
    const cached = routes.get(goal);
    if (cached) return cached;
    const ticks = new Int32Array(size).fill(-1);
    const byCost: number[][] = [[goal]];
    const reach = (cell: number, cost: number): void => {
      if (ticks[cell] === -1) (byCost[cost] ??= []).push(cell);
    };
    for (let cost = 0; cost < byCost.length; cost++) {
      for (const cell of byCost[cost] ?? []) {
        if (ticks[cell] !== -1) continue;
        ticks[cell] = cost;
        if (cell !== goal && kind[cell] === OBJECT) continue; // cars do not drive through objects
        for (const dir of DIRS) if (linked(cell, dir)) reach(move(cell, dir), cost + ticksIn(cell, dir, goal));
        const m = motorwayAt(cell);
        if (m) reach(otherEnd(m, cell), cost + m.ticks + TICKS_PER_CELL);
      }
    }
    routes.set(goal, ticks);
    return ticks;
  }

  /** Next cell on a fastest route. A result that is not a neighbour is the far end of a motorway. */
  function nextCell(cell: number, goal: number): number | null {
    const ticks = routesTo(goal);
    if (ticks[cell] === -1) return null;
    for (const dir of DIRS) {
      if (!linked(cell, dir)) continue;
      const next = move(cell, dir);
      if (next !== goal && kind[next] !== ROAD) continue;
      if (ticks[next] !== -1 && ticks[next] + ticksIn(next, dir, goal) === ticks[cell]) return next;
    }
    const m = motorwayAt(cell);
    return m ? otherEnd(m, cell) : null;
  }

  // ---- Roads ----
  /** Error text, or null if the list is usable. */
  function checkCells(cells: unknown, min: number, name: string): string | null {
    if (!Array.isArray(cells) || cells.length < min) return `${name} needs at least ${min} cell${min > 1 ? "s" : ""}`;
    for (const p of cells) {
      if (!p || !Number.isInteger(p.x) || !Number.isInteger(p.y)) return `${name} has a cell without integer x and y`;
      if (!inside(p)) return `cell ${show(p)} is outside the ${width}x${height} grid`;
    }
    return null;
  }

  /** Checks the diagonal steps of a path: no crossing, no squeezing between water cells. */
  function checkDiagonals(path: Point[]): string | null {
    const steps = new Set<string>();
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1], path[i]];
      if (!isDiagonal(a, b)) continue;
      const c = { x: b.x, y: a.y };
      const d = { x: a.x, y: b.y };
      if (isWater[at(c)] && isWater[at(d)]) return `the diagonal ${show(a)} to ${show(b)} passes between two water cells`;
      const crossed = linked(at(c), directionTo(c, d)) || steps.has(`${at(c)}-${at(d)}`) || steps.has(`${at(d)}-${at(c)}`);
      if (crossed) return `the diagonal ${show(a)} to ${show(b)} crosses the diagonal ${show(c)} to ${show(d)}`;
      steps.add(`${at(a)}-${at(b)}`);
    }
    return null;
  }

  /** Bridges a path of neighbours needs, or an error text. */
  function newBridges(path: Point[]): Omit<BridgeState, "id">[] | string {
    const runs: Omit<BridgeState, "id">[] = [];
    for (let i = 0; i < path.length; i++) {
      const p = path[i];
      const bridge = bridges.find((b) => b.cells.includes(at(p)));
      if (bridge) {
        const along = (n: Point | undefined): boolean => !n || (bridge.horizontal ? n.y === p.y : n.x === p.x);
        if (!along(path[i - 1]) || !along(path[i + 1])) return `the bridge cell ${show(p)} connects only along the bridge`;
        continue;
      }
      if (!isWater[at(p)]) continue;
      const start = i;
      while (i < path.length && isWater[at(path[i])] && kind[at(path[i])] === EMPTY) i++;
      const before = path[start - 1];
      const after = path[i];
      if (!before || !after || isWater[at(before)] || isWater[at(after)]) {
        return `the bridge at ${show(p)} must start and end on land`;
      }
      const cells = path.slice(start, i).map(at);
      const dir = directionTo(before, p);
      const turns = path.slice(start, i + 1).some((c, k) => directionTo(path[start - 1 + k], c) !== dir);
      if (dir % 2 === 1 || turns) return `the bridge at ${show(p)} must be straight, horizontal or vertical`;
      const horizontal = before.y === p.y;
      const met = runs.find((r) => r.cells.some((c) => cells.includes(c)));
      if (met && met.horizontal !== horizontal) return `two bridges cross at ${show(p)}`;
      if (!met) runs.push({ cells, horizontal }); // else the path goes over its own new bridge again
    }
    return runs;
  }

  function build(path: Point[]): string | null {
    const error = checkCells(path, 2, "path");
    if (error) return error;
    const fresh = new Set<number>();
    for (let i = 0; i < path.length; i++) {
      const cell = at(path[i]);
      if (i > 0 && manhattan(path[i - 1], path[i]) !== 1 && !(stage2 && isDiagonal(path[i - 1], path[i]))) {
        return `cells ${show(path[i - 1])} and ${show(path[i])} are not neighbours`;
      }
      if (kind[cell] === EMPTY) fresh.add(cell);
      if (kind[cell] === WALL) return `cell ${show(path[i])} is part of a building, roads connect only to its entrance`;
      if (kind[cell] === OBJECT && i > 0 && i < path.length - 1) {
        return `a house or building at ${show(path[i])} may only be the first or last cell`;
      }
    }
    if (path.length === 2 && kind[at(path[0])] === OBJECT && kind[at(path[1])] === OBJECT) {
      return "a path directly between two houses or buildings is not allowed";
    }
    const badDiagonal = checkDiagonals(path);
    if (badDiagonal) return badDiagonal;
    const runs = newBridges(path);
    if (typeof runs === "string") return runs;
    if (runs.length > inventory.bridge) return `path needs ${runs.length} bridges, ${inventory.bridge} left`;
    if (fresh.size > tilesLeft) return `path needs ${fresh.size} tiles, ${tilesLeft} left`;

    tilesLeft -= fresh.size;
    inventory.bridge -= runs.length;
    for (const run of runs) bridges.push({ id: nextBridgeId++, ...run });
    for (const cell of fresh) { kind[cell] = ROAD; admitted[cell] = -JUNCTION_GAP; }
    for (let i = 1; i < path.length; i++) {
      const dir = directionTo(path[i - 1], path[i]);
      links[at(path[i - 1])] |= 1 << dir;
      links[at(path[i])] |= 1 << opposite(dir);
    }
    routes.clear();
    mapVersion++;
    return null;
  }

  function remove(points: Point[]): string | null {
    const error = checkCells(points, 1, "remove");
    if (error) return error;
    const cells = new Set(points.map(at));
    const removedBridges = bridges.filter((b) => b.cells.some((c) => cells.has(c)));
    for (const b of removedBridges) for (const c of b.cells) cells.add(c);
    for (const cell of cells) {
      const name = `cell ${show(point(cell))}`;
      if (kind[cell] !== ROAD) return `${name} is not a road`;
      const motorway = motorwayAt(cell);
      if (motorway) return `${name} is an end of motorway ${motorway.id}`;
      const car = cars.find((c) => at(c.pos) === cell);
      if (car) return `${name} has car ${car.id} on it`;
    }
    for (const cell of cells) {
      for (const dir of DIRS) if (linked(cell, dir)) links[move(cell, dir)] &= ~(1 << opposite(dir));
      links[cell] = 0;
      kind[cell] = EMPTY;
    }
    tilesLeft += cells.size;
    inventory.bridge += removedBridges.length;
    bridges = bridges.filter((b) => !removedBridges.includes(b));
    returnControls();
    routes.clear();
    mapVersion++;
    return null;
  }

  // ---- Stage 2 commands ----
  function choose(option: unknown): string | null {
    if (!offer) return "there is no offer to choose from";
    if (option !== 0 && option !== 1) return "option must be 0 or 1";
    const reward = offer[option];
    tilesLeft += reward.tiles;
    if (reward.item) inventory[reward.item] += reward.count;
    offer = null;
    return null;
  }

  /** Puts controls back into the inventory if their cell is no longer a junction. */
  function returnControls(): void {
    for (const [cell, item] of controls) {
      if (isJunction(cell)) continue;
      controls.delete(cell);
      inventory[item]++;
    }
  }

  function place(item: unknown, p: Point): string | null {
    if (item !== "light" && item !== "roundabout") return "item must be light or roundabout";
    const error = checkCells([p], 1, "place");
    if (error) return error;
    const cell = at(p);
    if (!isJunction(cell)) return `cell ${show(p)} is not a junction (a road with 3 or more edges, not counting houses)`;
    if (controls.has(cell)) return `cell ${show(p)} already has a ${controls.get(cell)}`;
    if (item === "roundabout") {
      for (const dir of DIRS) {
        const n = { x: p.x + DX[dir], y: p.y + DY[dir] };
        if (!inside(n)) continue;
        if (kind[at(n)] === OBJECT || kind[at(n)] === WALL) return `the house or building at ${show(n)} blocks a roundabout at ${show(p)}`;
        if (isWater[at(n)]) return `the water at ${show(n)} blocks a roundabout at ${show(p)}`;
      }
    }
    if (inventory[item] < 1) return `no ${item} in the inventory`;
    inventory[item]--;
    controls.set(cell, item);
    return null;
  }

  function unplace(p: Point): string | null {
    const error = checkCells([p], 1, "unplace");
    if (error) return error;
    const item = controls.get(at(p));
    if (!item) return `cell ${show(p)} has no light or roundabout`;
    controls.delete(at(p));
    inventory[item]++;
    return null;
  }

  function buildMotorway(from: Point, to: Point): string | null {
    const error = checkCells([from, to], 2, "motorway");
    if (error) return error;
    for (const p of [from, to]) {
      if (kind[at(p)] !== ROAD || isWater[at(p)]) return `cell ${show(p)} is not a road on land`;
      const other = motorwayAt(at(p));
      if (other) return `cell ${show(p)} is already an end of motorway ${other.id}`;
    }
    const distance = manhattan(from, to);
    if (distance < MOTORWAY_MIN_DISTANCE) return `motorway ends must be at least ${MOTORWAY_MIN_DISTANCE} cells apart`;
    if (inventory.motorway < 1) return "no motorway in the inventory";
    inventory.motorway--;
    motorways.push({ id: nextMotorwayId++, from: at(from), to: at(to), ticks: distance * MOTORWAY_TICKS_PER_CELL });
    routes.clear();
    mapVersion++;
    return null;
  }

  function removeMotorway(id: number): string | null {
    if (!motorways.some((m) => m.id === id)) return "there is no motorway with this id";
    const car = cars.find((c) => c.motorway?.id === id);
    if (car) return `motorway ${id} has car ${car.id} on it`;
    motorways = motorways.filter((m) => m.id !== id);
    inventory.motorway++;
    returnControls();
    routes.clear();
    mapVersion++;
    return null;
  }

  // ---- Spawns ----
  const isRoad = (p: Point): boolean => kind[at(p)] === ROAD;

  function canSpawnAt(spawn: Spawn, p: Point): boolean {
    if (stage2) {
      return space.regionOf(p) === space.regionOf(spawn.pos) && space.fits(spawn.kind, p, cellsAt(p, spawn.shape), isRoad);
    }
    return kind[at(p)] === EMPTY && ![...houses, ...buildings].some((o) => touches(o.pos, p));
  }

  /** The planned place, or the closest usable one (in stage 2 in the same land region). Null if none is left. */
  function spawnCell(spawn: Spawn): Point | null {
    const distance = (p: Point): number => manhattan(p, spawn.pos);
    const found = [...objectSpots].sort((a, b) => distance(a) - distance(b)).find((p) => canSpawnAt(spawn, p));
    return found ? { ...found } : null;
  }

  function orderDelay(b: BuildingState): number {
    const week = Math.floor(tick / WEEK_TICKS);
    const squareMean = Math.max(orders.meanMin, orders.meanStart * orders.meanDecay ** week);
    const mean = b.kind === "circle" ? squareMean / STAGE2_BALANCE.circleOrderRate : squareMean;
    return Math.max(1, Math.round(mean * (1 - ORDER_SPREAD + 2 * ORDER_SPREAD * b.rng())));
  }

  /** A building at its planned tick. Its orders start now, also if it has to wait for a place. */
  function newBuilding({ id, color, pos }: Spawn): BuildingState {
    const b: BuildingState = {
      id, pos: { ...pos }, color, pins: 0, overflowTicks: 0, ...(stage2 && { cells: [], kind: "square" }),
      rng: stream(seed, `orders${id}`), nextOrder: 0, overflowing: false,
    };
    b.nextOrder = tick + ORDER_GRACE + orderDelay(b);
    return b;
  }

  /** Keeps lists in id order, also when a pending object appears late. */
  function insert<T extends { id: number }>(list: T[], item: T): void {
    const i = list.findIndex((x) => x.id > item.id);
    list.splice(i === -1 ? list.length : i, 0, item);
  }

  /** Puts a spawn on the map. Returns false if it has no place. */
  function appear({ spawn, building }: PendingSpawn, events: GameEvent[]): boolean {
    const { id, color } = spawn;
    if (building && !houses.some((h) => h.color === color)) return false;
    const pos = spawnCell(spawn);
    if (!pos) return false;
    const cells = cellsAt(pos, spawn.shape);
    for (const c of cells) kind[at(c)] = WALL;
    kind[at(pos)] = OBJECT;
    space.add(spawn.kind, pos, cells);
    mapVersion++;
    if (building) {
      building.pos = pos;
      if (building.cells) building.cells = cells;
      insert(buildings, building);
      events.push({ tick, type: "buildingSpawned", id, pos: { ...pos }, color });
      if (building.kind === "circle") events.push({ tick, type: "buildingUpgraded", id }); // upgraded while pending
      return true;
    }
    insert(houses, { id, pos, color });
    isHouse[at(pos)] = 1;
    for (let i = 0; i < CARS_PER_HOUSE; i++) {
      insert(cars, {
        id: spawn.carId + i, houseId: id, color, status: "home", pos: { ...pos }, from: null,
        progress: 0, waiting: 0, targetId: null, ...(stage2 && { motorway: null }),
      });
    }
    events.push({ tick, type: "houseSpawned", id, pos: { ...pos }, color });
    return true;
  }

  /** Places the due spawns. Without a place a spawn stays pending in stage 2 and is dropped in stage 1. */
  function spawnDue(events: GameEvent[]): void {
    for (; nextSpawn < spawns.length && spawns[nextSpawn].tick <= tick; nextSpawn++) {
      const spawn = spawns[nextSpawn];
      pending.push({ spawn, building: spawn.kind === "building" ? newBuilding(spawn) : null, triedVersion: -1 });
    }
    pending = pending.filter((p) => {
      if (p.triedVersion === mapVersion) return true;
      if (appear(p, events)) return false;
      p.triedVersion = mapVersion;
      return stage2;
    });
  }

  const pendingBuildings = (): BuildingState[] => pending.flatMap((p) => p.building ?? []);

  function upgradeDue(events: GameEvent[]): void {
    for (; nextUpgrade < upgrades.length && upgrades[nextUpgrade].tick <= tick; nextUpgrade++) {
      const id = upgrades[nextUpgrade].buildingId;
      const b = buildings.find((x) => x.id === id);
      (b ?? pendingBuildings().find((x) => x.id === id)!).kind = "circle";
      if (b) events.push({ tick, type: "buildingUpgraded", id });
    }
  }

  // ---- One tick ----
  const pinLimit = (b: Building): number => (b.kind === "circle" ? CIRCLE_PIN_LIMIT : PIN_LIMIT);
  const pinCap = (b: Building): number => {
    if (!stage2) return Infinity;
    return b.kind === "circle" ? CIRCLE_PIN_CAP : PIN_CAP;
  };

  /** The building that takes a new pin of `b`: itself, else the least full one of its color, else none. */
  function pinReceiver(b: Building): Building | null {
    if (b.pins < pinCap(b)) return b;
    let best: Building | null = null;
    for (const o of buildings) { // id order, so the first of equals wins
      if (o.color !== b.color || o.pins >= pinCap(o)) continue;
      if (!best || o.pins / pinCap(o) < best.pins / pinCap(best)) best = o;
    }
    return best;
  }

  function createOrders(): void {
    const all = pending.length > 0 ? [...buildings, ...pendingBuildings()].sort((a, b) => a.id - b.id) : buildings;
    for (const b of all) {
      if (tick < b.nextOrder) continue;
      b.nextOrder = tick + orderDelay(b);
      const receiver = pinReceiver(b);
      if (!receiver) continue;
      receiver.pins++;
      pins.push({ buildingId: receiver.id, carId: null });
    }
  }

  /** Pins without a car in the order they are served. */
  function openPins(): Pin[] {
    const open = pins.filter((p) => p.carId === null);
    if (!stage2) return open;
    const urgent = new Set(buildings.filter((b) => b.overflowTicks > 0).map((b) => b.id));
    const hidden = new Set(pendingBuildings().map((b) => b.id));
    const calm = open.filter((p) => !urgent.has(p.buildingId) && !hidden.has(p.buildingId));
    return [...open.filter((p) => urgent.has(p.buildingId)), ...calm];
  }

  function assignCars(): void {
    const free = new Set(cars.filter((c) => c.status === "home"));
    for (const pin of openPins()) {
      if (free.size === 0) return;
      const b = buildings.find((x) => x.id === pin.buildingId)!;
      const ticks = routesTo(at(b.pos));
      let best: Car | null = null;
      for (const car of free) { // id order, so the first of equals wins
        if (car.color !== b.color) continue;
        const t = ticks[at(car.pos)];
        if (t !== -1 && (!best || t < ticks[at(best.pos)])) best = car;
      }
      if (!best) continue;
      free.delete(best);
      pin.carId = best.id;
      best.status = "toBuilding";
      best.targetId = b.id;
      best.progress = 0;
      best.waiting = 0;
      homeExtra.set(best.id, Math.max(0, (settledAt.get(best.id) ?? 0) - tick + 1));
    }
  }

  function sendHome(car: Car, home: Point): void {
    car.status = "home";
    car.pos = { ...home };
    car.from = null;
    car.progress = 0;
    car.waiting = 0;
    car.targetId = null;
  }

  const homeOf = (car: Car): Point => houses.find((h) => h.id === car.houseId)!.pos;
  const targetOf = (car: Car): BuildingState | undefined => buildings.find((b) => b.id === car.targetId);

  /** One tick of a car. Returns the junction it wants to enter in stage 2, which `advance` settles later. */
  function moveCar(car: Car): number | null {
    if (car.status === "home") return null;
    const riding = car.motorway ? motorways.find((m) => m.id === car.motorway!.id)! : null;
    let extra = 0;
    if (!car.from) extra = homeExtra.get(car.id)!;
    else if (isDiagonal(car.from, car.pos)) extra = DIAGONAL_EXTRA_TICKS;
    const duration = riding ? riding.ticks : TICKS_PER_CELL + extra;
    if (car.progress < duration) car.progress++;
    if (car.progress < duration) return null;

    const here = at(car.pos);
    const next = riding ? otherEnd(riding, here) : nextCell(here, at((targetOf(car) ?? { pos: homeOf(car) }).pos));
    if (next === null) {
      for (const pin of pins) if (pin.carId === car.id) pin.carId = null;
      sendHome(car, homeOf(car));
      return null;
    }
    const motorway = riding ? undefined : motorwayAt(here);
    if (motorway && next === otherEnd(motorway, here)) { // drive onto the motorway, without limits
      car.motorway = { id: motorway.id, to: point(next) };
      car.progress = 0;
      car.waiting = 0;
      return null;
    }
    if (stage2 && isJunction(next)) return next;
    tryEnter(car, next);
    return null;
  }

  /** Moves the car into the next cell, or makes it wait if an entry limit applies. */
  function tryEnter(car: Car, next: number): void {
    const here = at(car.pos);
    if (kind[next] === ROAD) {
      const sideTaken = cars.some((c) => c.from !== null && !c.motorway && at(c.pos) === next && at(c.from) === here);
      const junctionBusy = isJunction(next) && tick - admitted[next] < junctionGap(next);
      if ((sideTaken || junctionBusy) && car.waiting < STUCK_LIMIT) { car.waiting++; return; }
      if (isJunction(next)) admitted[next] = tick;
    }
    car.from = car.pos;
    car.pos = point(next);
    if (car.motorway) car.motorway = null;
    car.progress = 0;
    car.waiting = 0;
    const building = targetOf(car);
    const home = homeOf(car);
    if (next !== at(building ? building.pos : home)) return;
    if (building) {
      building.pins--;
      if (stage2) building.overflowTicks = Math.max(0, building.overflowTicks - ARRIVAL_RELIEF);
      pins = pins.filter((pin) => pin.carId !== car.id);
      score++;
      car.status = "toHome";
      car.targetId = null;
    } else {
      if (isDiagonal(point(here), home)) settledAt.set(car.id, tick + DIAGONAL_EXTRA_TICKS);
      sendHome(car, home);
    }
  }

  /**
   * Settles the junction entries of one tick. The longest wait goes first, ties go to the lower id.
   * A car that blocks an entry side and wants to leave is settled before the car behind it.
   */
  function enterJunctions(entries: JunctionEntry[]): void {
    entries.sort((a, b) => b.car.waiting - a.car.waiting || a.car.id - b.car.id);
    const started = new Set<JunctionEntry>();
    const settle = (entry: JunctionEntry): void => {
      if (started.has(entry)) return; // done, or part of a ring of cars that block each other
      started.add(entry);
      const { car, next } = entry;
      for (const ahead of entries.slice(0, entries.indexOf(entry))) if (ahead.next === next) settle(ahead);
      for (const other of entries) {
        const { from, pos, motorway } = other.car;
        if (from && !motorway && at(pos) === next && at(from) === at(car.pos)) settle(other);
      }
      tryEnter(car, next);
    };
    for (const entry of entries) settle(entry);
  }

  function updateOverflow(events: GameEvent[]): void {
    for (const b of buildings) {
      const over = b.pins > pinLimit(b);
      if (over && !b.overflowing) events.push({ tick, type: "overflowStarted", id: b.id });
      b.overflowing = over;
      b.overflowTicks = over ? b.overflowTicks + 1 : Math.max(0, b.overflowTicks - OVERFLOW_DECAY);
      if (b.overflowTicks >= OVERFLOW_LIMIT) {
        status = "lost";
        events.push({ tick, type: "gameOver", buildingId: b.id });
        return;
      }
    }
  }

  function advance(events: GameEvent[]): void {
    tick++;
    if (tick % WEEK_TICKS === 0) {
      const week = tick / WEEK_TICKS + 1;
      if (stage2) offer = nextOffer();
      else tilesLeft += WEEK_TILES;
      events.push({ tick, type: "week", week, tilesAdded: stage2 ? 0 : WEEK_TILES });
    }
    spawnDue(events);
    upgradeDue(events);
    createOrders();
    assignCars();
    const entries: JunctionEntry[] = [];
    for (const car of cars) {
      const next = moveCar(car);
      if (next !== null) entries.push({ car, next });
      if (score >= target) {
        status = "won";
        events.push({ tick, type: "targetReached" });
        return;
      }
    }
    enterJunctions(entries); // a junction is never a goal, so the score cannot change here
    updateOverflow(events);
  }

  function step(ticks: number, stopOnSpawn: boolean, events: GameEvent[]): string | null {
    if (!Number.isInteger(ticks) || ticks < 1 || ticks > MAX_STEP) return `ticks must be an integer from 1 to ${MAX_STEP}`;
    if (offer) return "choose one of the 2 offered rewards first";
    for (let i = 0; i < ticks && status === "playing"; i++) {
      const before = events.length;
      advance(events);
      const stop = events.slice(before).some((e) =>
        e.type === "houseSpawned" || e.type === "buildingSpawned" || e.type === "week");
      if (offer || (stopOnSpawn && stop)) break;
    }
    return null;
  }

  // ---- Interface ----
  function run(cmd: Command, events: GameEvent[]): string | null {
    if (status !== "playing") return `the game is ${status}`;
    switch (cmd?.type) {
      case "build": return build(cmd.path);
      case "remove": return remove(cmd.cells);
      case "step": return step(cmd.ticks, cmd.stopOnSpawn === true, events);
      case "choose": case "place": case "unplace": case "motorway": case "removeMotorway":
        return stage2 ? runStage2(cmd) : `${cmd.type} needs a stage 2 game (a game with a map)`;
      default: return "unknown command type";
    }
  }

  function runStage2(cmd: Exclude<Command, { type: "build" | "remove" | "step" }>): string | null {
    switch (cmd.type) {
      case "choose": return choose(cmd.option);
      case "place": return place(cmd.item, cmd.at);
      case "unplace": return unplace(cmd.at);
      case "motorway": return buildMotorway(cmd.from, cmd.to);
      case "removeMotorway": return removeMotorway(cmd.id);
    }
  }

  spawnDue([]);

  return {
    apply(cmd: Command): CommandResult {
      const events: GameEvent[] = [];
      const error = run(cmd, events);
      return error === null ? { ok: true, events } : { ok: false, error, events: [] };
    },

    observe(): Observation {
      const roads: Point[] = [];
      const edges: Edge[] = [];
      for (let cell = 0; cell < size; cell++) {
        if (kind[cell] === ROAD) roads.push(point(cell));
        for (const dir of FORWARD) if (linked(cell, dir)) edges.push({ a: point(cell), b: point(move(cell, dir)) });
      }
      return {
        tick, week: Math.floor(tick / WEEK_TICKS) + 1, score, target, status, width, height, tilesLeft,
        roads, edges,
        houses: houses.map((h) => ({ id: h.id, pos: { ...h.pos }, color: h.color })),
        buildings: buildings.map((b) => ({
          id: b.id, pos: { ...b.pos }, color: b.color, pins: b.pins, overflowTicks: b.overflowTicks,
          ...(b.cells && { cells: b.cells.map((c) => ({ ...c })), kind: b.kind }),
        })),
        cars: cars.map((c) => ({
          ...c, pos: { ...c.pos }, from: c.from && { ...c.from },
          ...(c.motorway && { motorway: { id: c.motorway.id, to: { ...c.motorway.to } } }),
        })),
        ...(map && {
          stage2: {
            map,
            water: water.map((w) => ({ ...w })),
            offer: offer && [{ ...offer[0] }, { ...offer[1] }],
            inventory: { ...inventory },
            bridges: bridges.map((b): Bridge => ({ id: b.id, cells: [...b.cells].sort((p, q) => p - q).map(point) })),
            motorways: motorways.map((m): Motorway => ({ id: m.id, from: point(m.from), to: point(m.to), ticks: m.ticks })),
            controls: [...controls].sort((p, q) => p[0] - q[0]).map(([cell, item]): Control => ({ at: point(cell), item })),
          },
        }),
      };
    },
  };
};
