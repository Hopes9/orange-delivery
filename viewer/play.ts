// Logic of player mode: pointer path to cells, checks and costs of a plan, and the saved game. No DOM.
// A plan uses the error texts of the core, so one table translates both. Tests compare the plans with the core.
import { STAGE2, WEEK_TICKS } from "../src/types.ts";
import type {
  Command, CommandResult, CreateGame, Edge, Game, GameConfig, GameLog, Item, MapName, Observation, Point,
} from "../src/types.ts";
import { key, samePoint } from "./geometry.ts";

export const MAPS: readonly MapName[] = ["river", "delta", "lake"];
const MAX_STEP = 5000;
const MOTORWAY_MIN_DISTANCE = 4;
const REACH = 0.42; // a pointer this close to a cell centre enters the cell, so a diagonal line misses the cells beside it

// ---- Pointer path ----
/** Cells from `a` to `b` without `a`: first diagonal, then straight. */
export function lineCells(a: Point, b: Point): Point[] {
  const cells: Point[] = [];
  for (let { x, y } = a; x !== b.x || y !== b.y;) {
    x += Math.sign(b.x - x);
    y += Math.sign(b.y - y);
    cells.push({ x, y });
  }
  return cells;
}

/** Continues a path to `cell`. Going back to a cell of the path drops everything after it. */
export function extendPath(path: Point[], cell: Point): Point[] {
  let next = path;
  for (const p of lineCells(path[path.length - 1], cell)) {
    const known = next.findIndex((q) => samePoint(p, q));
    next = known === -1 ? [...next, p] : next.slice(0, known + 1);
  }
  return next;
}

/** A cell of a market is replaced by its entrance if the path can reach it, because roads connect only there. */
export function aim(obs: Observation, cell: Point, last?: Point): Point {
  const market = obs.buildings.find((b) => b.cells?.some((c) => samePoint(c, cell)));
  if (!market) return cell;
  const { pos } = market;
  return !last || Math.max(Math.abs(pos.x - last.x), Math.abs(pos.y - last.y)) <= 1 ? pos : cell;
}

/** Follows the pointer from `from` to `to`, both in cell units, and returns the longer path. */
export function tracePath(obs: Observation, path: Point[], from: Point, to: Point): Point[] {
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 0.1));
  let next = path;
  for (let i = 1; i <= steps; i++) {
    const x = from.x + (to.x - from.x) * i / steps, y = from.y + (to.y - from.y) * i / steps;
    const cell = { x: Math.round(x), y: Math.round(y) };
    if (!inGrid(obs, cell) || Math.hypot(x - cell.x, y - cell.y) > REACH) continue;
    next = extendPath(next, aim(obs, cell, next[next.length - 1]));
  }
  return next;
}

/** A straight path from `start` in the one of 8 directions that is closest to the pointer. */
export function straightPath(obs: Observation, start: Point, to: Point): Point[] {
  const dx = to.x - start.x, dy = to.y - start.y;
  const turn = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const sx = Math.round(Math.cos(turn)), sy = Math.round(Math.sin(turn));
  const length = Math.round((dx * sx + dy * sy) / (sx * sx + sy * sy)); // the closest cell on the line
  const path = [start];
  for (let i = 1; i <= length; i++) {
    const cell = { x: start.x + sx * i, y: start.y + sy * i };
    if (!inGrid(obs, cell)) break;
    path.push(cell);
  }
  return path;
}

const inGrid = (obs: Observation, p: Point): boolean => p.x >= 0 && p.y >= 0 && p.x < obs.width && p.y < obs.height;

// ---- Plans ----
/** What a command would cost. `error` is the text the core would answer with, null if it would accept. */
export interface RoadPlan { tiles: number; bridges: number; water: Point[]; error: string | null }

const AROUND: readonly [number, number][] = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]]; // order of the core
const show = (p: Point): string => `(${p.x},${p.y})`;
const manhattan = (a: Point, b: Point): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const isDiagonal = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) === 1 && Math.abs(a.y - b.y) === 1;
const edgeKey = (a: Point, b: Point): string => [key(a), key(b)].sort().join(" ");
const keys = (points: Point[]): Set<string> => new Set(points.map(key));
const edgeKeys = (edges: Edge[]): Set<string> => new Set(edges.map(({ a, b }) => edgeKey(a, b)));

export function planRoad(obs: Observation, path: Point[]): RoadPlan {
  const { buildings, houses, stage2, width, height } = obs;
  const roads = keys(obs.roads), wet = keys(stage2?.water ?? []);
  const ends = keys([...houses, ...buildings].map((o) => o.pos)), blocks = keys(buildings.flatMap((b) => b.cells ?? []));
  const fresh = new Map(path.filter((p) => !roads.has(key(p)) && !ends.has(key(p))).map((p) => [key(p), p]));
  const runs = bridgeRuns(obs, path, roads, wet);
  const plan: RoadPlan = {
    tiles: fresh.size, bridges: typeof runs === "string" ? 0 : runs, water: [...fresh.values()].filter((p) => wet.has(key(p))), error: null,
  };
  const fail = (error: string): RoadPlan => ({ ...plan, error });
  if (path.length < 2) return fail("path needs at least 2 cells");
  for (const p of path) if (!inGrid(obs, p)) return fail(`cell ${show(p)} is outside the ${width}x${height} grid`);
  for (const [i, p] of path.entries()) {
    const last = path[i - 1];
    if (last && manhattan(last, p) !== 1 && !isDiagonal(last, p)) return fail(`cells ${show(last)} and ${show(p)} are not neighbours`);
    if (ends.has(key(p))) {
      if (i > 0 && i < path.length - 1) return fail(`a house or building at ${show(p)} may only be the first or last cell`);
    } else if (blocks.has(key(p))) return fail(`cell ${show(p)} is part of a building, roads connect only to its entrance`);
  }
  if (path.length === 2 && path.every((p) => ends.has(key(p)))) {
    return fail("a path directly between two houses or buildings is not allowed");
  }
  const links = edgeKeys(obs.edges);
  for (const [i, b] of path.entries()) {
    const a = path[i - 1];
    if (!a || !isDiagonal(a, b)) continue;
    const c = { x: b.x, y: a.y }, d = { x: a.x, y: b.y };
    if (wet.has(key(c)) && wet.has(key(d))) return fail(`the diagonal ${show(a)} to ${show(b)} passes between two water cells`);
    if (links.has(edgeKey(c, d))) return fail(`the diagonal ${show(a)} to ${show(b)} crosses the diagonal ${show(c)} to ${show(d)}`);
    links.add(edgeKey(a, b));
  }
  if (typeof runs === "string") return fail(runs);
  const bridges = stage2?.inventory.bridge ?? 0;
  if (runs > bridges) return fail(`path needs ${runs} bridges, ${bridges} left`);
  if (fresh.size > obs.tilesLeft) return fail(`path needs ${fresh.size} tiles, ${obs.tilesLeft} left`);
  return plan;
}

/** Number of new bridges on a path, or the reason why one of them is not possible. */
function bridgeRuns(obs: Observation, path: Point[], roads: Set<string>, wet: Set<string>): number | string {
  const known = new Map<string, boolean>(); // bridge cell -> the bridge is horizontal
  const links = edgeKeys(obs.edges);
  for (const { cells } of obs.stage2?.bridges ?? []) {
    const [p] = cells;
    const horizontal = links.has(edgeKey(p, { x: p.x + 1, y: p.y })) || links.has(edgeKey(p, { x: p.x - 1, y: p.y }));
    for (const c of cells) known.set(key(c), horizontal);
  }
  const planned = new Map<string, boolean>();
  let count = 0;
  for (let i = 0; i < path.length; i++) {
    const p = path[i], horizontal = known.get(key(p));
    if (horizontal !== undefined) {
      const along = (n?: Point): boolean => !n || (horizontal ? n.y === p.y : n.x === p.x);
      if (!along(path[i - 1]) || !along(path[i + 1])) return `the bridge cell ${show(p)} connects only along the bridge`;
      continue;
    }
    if (!wet.has(key(p))) continue;
    const start = i;
    while (i < path.length && wet.has(key(path[i])) && !roads.has(key(path[i]))) i++;
    const before = path[start - 1], after = path[i];
    if (!before || !after || wet.has(key(before)) || wet.has(key(after))) return `the bridge at ${show(p)} must start and end on land`;
    const dx = p.x - before.x, dy = p.y - before.y;
    const turns = path.slice(start, i + 1).some((c, k) => c.x - path[start - 1 + k].x !== dx || c.y - path[start - 1 + k].y !== dy);
    if ((dx !== 0 && dy !== 0) || turns) return `the bridge at ${show(p)} must be straight, horizontal or vertical`;
    const cells = path.slice(start, i);
    const met = cells.find((c) => planned.has(key(c)));
    if (met && planned.get(key(met)) !== (dy === 0)) return `two bridges cross at ${show(p)}`;
    if (met) continue; // the path goes over its own new bridge again
    for (const c of cells) planned.set(key(c), dy === 0);
    count++;
  }
  return count;
}

/** The roads under `cells` that can be removed now, with whole bridges, and the reason why the others stay. */
export function planRemoval(obs: Observation, cells: Point[]): { cells: Point[]; error: string | null } {
  const roads = keys(obs.roads), wanted = keys(cells), seen = new Set<string>(), free: Point[] = [];
  let error: string | null = null;
  for (const cell of cells) {
    if (!roads.has(key(cell)) || seen.has(key(cell))) continue;
    const group = obs.stage2?.bridges.find((b) => b.cells.some((c) => samePoint(c, cell)))?.cells ?? [cell];
    for (const c of group) seen.add(key(c));
    const reason = group.map((c) => blockedBy(obs, c)).find((r) => r !== null);
    if (reason) error ??= reason; else free.push(...group);
  }
  if (free.length === 0 && wanted.size > 0) error ??= `cell ${show(cells[0])} is not a road`;
  return { cells: free, error };
}

/** Why the roads of an eraser stroke stay, for example "занято грузовиками: 7". `free` are the cells that `planRemoval` allows. */
export function lockedText(obs: Observation, cells: Point[], free: Point[]): string {
  const roads = keys(obs.roads), going = keys(free), ends = keys((obs.stage2?.motorways ?? []).flatMap((m) => [m.from, m.to]));
  const stay = cells.filter((p) => roads.has(key(p)) && !going.has(key(p))), held = stay.filter((p) => ends.has(key(p))).length;
  return [stay.length > held ? `занято грузовиками: ${stay.length - held}` : "", held > 0 ? `концы магистралей: ${held}` : ""].filter(Boolean).join(", ");
}

function blockedBy(obs: Observation, cell: Point): string | null {
  const motorway = obs.stage2?.motorways.find((m) => samePoint(m.from, cell) || samePoint(m.to, cell));
  if (motorway) return `cell ${show(cell)} is an end of motorway ${motorway.id}`;
  const car = obs.cars.find((c) => samePoint(c.pos, cell));
  return car ? `cell ${show(cell)} has car ${car.id} on it` : null;
}

/** The error text for a light or roundabout at `p`, null if it can be placed. */
export function planControl(obs: Observation, item: "light" | "roundabout", p: Point): string | null {
  const { stage2 } = obs;
  if (!stage2) return "place needs a stage 2 game (a game with a map)";
  if (!inGrid(obs, p)) return `cell ${show(p)} is outside the ${obs.width}x${obs.height} grid`;
  const houses = keys(obs.houses.map((h) => h.pos));
  const links = obs.edges.filter(({ a, b }) => (samePoint(a, p) && !houses.has(key(b))) || (samePoint(b, p) && !houses.has(key(a)))).length;
  const isEnd = stage2.motorways.some((m) => samePoint(m.from, p) || samePoint(m.to, p));
  if (!obs.roads.some((r) => samePoint(r, p)) || links + (isEnd ? 1 : 0) < 3) {
    return `cell ${show(p)} is not a junction (a road with 3 or more edges, not counting houses)`;
  }
  const known = stage2.controls.find((c) => samePoint(c.at, p));
  if (known) return `cell ${show(p)} already has a ${known.item}`;
  if (item === "roundabout") {
    const wet = keys(stage2.water), blocks = keys(obs.buildings.flatMap((b) => [b.pos, ...b.cells ?? []]));
    for (const [dx, dy] of AROUND) {
      const n = { x: p.x + dx, y: p.y + dy };
      if (houses.has(key(n)) || blocks.has(key(n))) return `the house or building at ${show(n)} blocks a roundabout at ${show(p)}`;
      if (wet.has(key(n))) return `the water at ${show(n)} blocks a roundabout at ${show(p)}`;
    }
  }
  return stage2.inventory[item] < 1 ? `no ${item} in the inventory` : null;
}

/** The error text for one end of a new motorway, null if the cell can be an end. */
export function planMotorwayEnd(obs: Observation, p: Point): string | null {
  const at = (q: Point): boolean => samePoint(p, q);
  if (!inGrid(obs, p)) return `cell ${show(p)} is outside the ${obs.width}x${obs.height} grid`;
  if (!obs.roads.some(at) || obs.stage2?.water.some(at)) return `cell ${show(p)} is not a road on land`;
  const other = obs.stage2?.motorways.find((m) => at(m.from) || at(m.to));
  return other ? `cell ${show(p)} is already an end of motorway ${other.id}` : null;
}

export function planMotorway(obs: Observation, from: Point, to: Point): string | null {
  for (const p of [from, to]) if (!inGrid(obs, p)) return `cell ${show(p)} is outside the ${obs.width}x${obs.height} grid`;
  const error = planMotorwayEnd(obs, from) ?? planMotorwayEnd(obs, to);
  if (error) return error;
  if (manhattan(from, to) < MOTORWAY_MIN_DISTANCE) return `motorway ends must be at least ${MOTORWAY_MIN_DISTANCE} cells apart`;
  return (obs.stage2?.inventory.motorway ?? 0) < 1 ? "no motorway in the inventory" : null;
}

// ---- Error texts ----
const ERRORS: readonly [RegExp, string][] = [
  [/^path needs at least/, "Дороге нужны хотя бы две клетки"],
  [/is outside the/, "Клетка за краем карты"],
  [/are not neighbours$/, "В дороге есть разрыв"],
  [/roads connect only to its entrance$/, "К рынку можно подъехать только через въезд"],
  [/may only be the first or last cell$/, "Сквозь ферму или рынок проехать нельзя: здесь дорога заканчивается"],
  [/^a path directly between/, "Между двумя зданиями нужна хотя бы одна клетка дороги"],
  [/passes between two water cells$/, "По диагонали между двумя клетками воды проехать нельзя"],
  [/crosses the diagonal/, "Диагональные дороги не могут пересекаться"],
  [/connects only along the bridge$/, "К мосту можно присоединиться только с его концов"],
  [/must start and end on land$/, "Мост должен начинаться и заканчиваться на берегу"],
  [/must be straight, horizontal or vertical$/, "Мост может быть только прямым: по горизонтали или по вертикали"],
  [/^two bridges cross/, "Мосты не могут пересекаться"],
  [/^path needs (\d+) bridges, (\d+) left$/, "Не хватает мостов: нужно $1, есть $2"],
  [/^path needs (\d+) tiles, (\d+) left$/, "Не хватает плиток: нужно $1, есть $2"],
  [/is not a road$/, "Здесь нет дороги"],
  [/is an end of motorway (\d+)$/, "Сначала уберите магистраль $1: здесь её конец"],
  [/^cell .* has car \d+ on it$/, "На дороге стоит грузовик, подождите, пока он уедет"],
  [/^there is no offer/, "Сейчас нет награды для выбора"],
  [/^option must be/, "Такой награды нет"],
  [/is not a junction/, "Здесь не перекрёсток: нужны 3 дороги, подъезды к фермам не считаются"],
  [/already has a light$/, "На этом перекрёстке уже стоит светофор"],
  [/already has a roundabout$/, "На этом перекрёстке уже есть кольцо"],
  [/^the house or building at .* blocks/, "Кольцу мешает соседняя ферма или рынок"],
  [/^the water at .* blocks/, "Кольцу мешает вода рядом"],
  [/^no light in/, "Светофоров не осталось"],
  [/^no roundabout in/, "Колец не осталось"],
  [/^no motorway in/, "Магистралей не осталось"],
  [/has no light or roundabout$/, "Здесь нет ни светофора, ни кольца"],
  [/is not a road on land$/, "Конец магистрали ставится на дорогу на суше"],
  [/is already an end of motorway (\d+)$/, "Здесь уже конец магистрали $1"],
  [/^motorway ends must be at least (\d+)/, "Между концами магистрали нужно не меньше $1 клеток"],
  [/^there is no motorway/, "Такой магистрали нет"],
  [/^motorway (\d+) has car/, "По магистрали $1 едет грузовик, подождите, пока он съедет"],
  [/^choose one of/, "Сначала выберите награду недели"],
  [/^the game is lost$/, "Партия проиграна"],
  [/^the game is won$/, "Партия выиграна"],
];

/** The reason of a rejected command in Russian. */
export function explain(error: string): string {
  for (const [pattern, text] of ERRORS) {
    const match = pattern.exec(error);
    if (match) return text.replace(/\$(\d)/g, (_, i) => match[Number(i)]);
  }
  return `Команда отклонена: ${error}`;
}

/** The cell that a rejected command failed at, null if the text of the core names none. */
export function errorCell(error: string): Point | null {
  const cells = [...error.matchAll(/\((-?\d+),(-?\d+)\)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
  return cells[error.includes("crosses the diagonal") ? 2 : 0] ?? null; // the third cell belongs to the road in the way
}

/** The stock that was too small for a rejected command, null if it failed for another reason. */
export function shortage(error: string): "road" | Item | null {
  const match = /^path needs \d+ (tile|bridge)s?,/.exec(error)?.[1] ?? /^no (light|roundabout|motorway) in the inventory$/.exec(error)?.[1];
  return match === "tile" ? "road" : (match as Item | undefined) ?? null;
}

/** The form of a Russian noun after a number, for example 1 плитка, 2 плитки, 5 плиток. */
export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100, ones = n % 10;
  if (tens > 10 && tens < 20) return `${n} ${many}`;
  return `${n} ${ones === 1 ? one : ones > 1 && ones < 5 ? few : many}`;
}

// ---- The game and its log ----
export function newConfig(map: MapName, seed: number): GameConfig {
  return { seed, width: STAGE2.width, height: STAGE2.height, target: STAGE2.target, map };
}

/** Text of the seed field. An empty field gives `random`, a text that is not a whole number gives null. */
export function readSeed(text: string, random: number): number | null {
  if (text.trim() === "") return random;
  const seed = Number(text.trim());
  return /^-?\d+$/.test(text.trim()) && Number.isSafeInteger(seed) ? seed : null;
}

/** A running game that records every accepted command. */
export class Session {
  readonly config: GameConfig;
  observation: Observation;
  private readonly game: Game;
  private readonly commands: Command[] = [];

  /** Replays the commands of `log`. Throws if the core rejects one of them. `seen` gets every command with the state before and after it. */
  constructor(createGame: CreateGame, log: Pick<GameLog, "config" | "commands">, seen?: (cmd: Command, before: Observation, after: Observation) => void) {
    this.config = log.config;
    this.game = createGame(log.config);
    this.observation = this.game.observe();
    for (const cmd of log.commands) {
      const before = this.observation, result = this.apply(cmd);
      if (!result.ok) throw new Error(result.error);
      seen?.(cmd, before, this.observation);
    }
  }

  apply(cmd: Command): CommandResult {
    const before = this.observation.tick;
    const result = this.game.apply(cmd);
    if (!result.ok) return result;
    this.observation = this.game.observe();
    this.record(cmd, this.observation.tick - before);
    return result;
  }

  get log(): GameLog { return { version: 1, config: this.config, commands: this.commands }; }

  /** The part of the current week that has passed. */
  get weekShare(): number { return this.observation.tick % WEEK_TICKS / WEEK_TICKS; }

  /** Steps are joined, so the log grows with the actions of the player and stays small. */
  private record(cmd: Command, played: number): void {
    const last = this.commands[this.commands.length - 1];
    if (cmd.type !== "step") this.commands.push(structuredClone(cmd));
    else if (last?.type === "step" && last.ticks + played <= MAX_STEP) last.ticks += played;
    else this.commands.push({ type: "step", ticks: played });
  }
}

export const saveText = (log: GameLog): string => JSON.stringify(log);

/** The saved log, or null if the text is not a log of player mode. The commands are checked by the core later. */
export function parseSave(text: string): GameLog | null {
  let log: Partial<GameLog> | null;
  try { log = JSON.parse(text); } catch { return null; }
  if (log?.version !== 1 || !Array.isArray(log.commands) || !log.config) return null;
  const { seed, map, width, height, target } = log.config;
  const usable = Number.isSafeInteger(seed) && Number.isInteger(target) && MAPS.includes(map!)
    && width === STAGE2.width && height === STAGE2.height;
  return usable ? log as GameLog : null;
}

// ---- The game that a new one replaced ----
/** One game is kept. The score and the week are stored beside the log, so the page can name the game without playing it. */
export interface Backup { log: GameLog; week: number; score: number }

/** Whether a game is worth keeping: it is not over and something has happened in it. */
export const worthKeeping = (obs: Observation): boolean => obs.status === "playing" && (obs.tick > 0 || obs.edges.length > 0);

export const backupText = (log: GameLog, { week, score }: Observation): string => JSON.stringify({ log, week, score } satisfies Backup);

export function parseBackup(text: string | null): Backup | null {
  let value: Partial<Backup> | null = null;
  try { value = JSON.parse(text ?? "null"); } catch { return null; }
  const log = value?.log ? parseSave(JSON.stringify(value.log)) : null;
  return log && Number.isSafeInteger(value!.week) && Number.isSafeInteger(value!.score) ? { log, week: value!.week!, score: value!.score! } : null;
}

// ---- Best results ----
/** The best finished game of a map. A win beats a loss, then a faster win or more oranges count. */
export interface Result { won: boolean; score: number; tick: number }
export type Results = Partial<Record<MapName, Result>>;

export const isBetter = (a: Result, b: Result | undefined): boolean =>
  !b || (a.won !== b.won ? a.won : a.won ? a.tick < b.tick : a.score > b.score);

/** Saved results. Damaged entries are dropped. */
export function parseResults(text: string | null): Results {
  let all: Results | null = null;
  try { all = JSON.parse(text ?? ""); } catch { /* nothing saved yet */ }
  const good = (r?: Result): boolean => typeof r?.won === "boolean" && Number.isSafeInteger(r.score) && Number.isSafeInteger(r.tick);
  return Object.fromEntries(MAPS.filter((map) => good(all?.[map])).map((map) => [map, all![map]]));
}

export function resultText({ won, score, tick }: Result): string {
  return won ? `победа за ${(tick / WEEK_TICKS).toFixed(1).replace(".", ",")} недели` : plural(score, "апельсин", "апельсина", "апельсинов");
}
