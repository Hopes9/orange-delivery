// Play with one finger: gestures, magnifier, forgiving ends of roads, undo and the page guards of a phone.
// The camera belongs to camera.ts. This module only asks its host to move the map.
// Order of the file: pure rules, undo, the state machine of one finger (no DOM), drawing, then the parts of the page.
import type { Color, Command, CommandResult, Edge, Observation, Point } from "../../src/types.ts";
import { disc } from "../draw.ts";
import { BAD, CREAM, GOOD, INK } from "./look.ts";
import { key, samePoint } from "../geometry.ts";
import type { Box } from "../geometry.ts";
import { drawErasePlan, drawHover, drawRoadPlan } from "../overlay.ts";
import { aim, explain, extendPath, lineCells, lockedText, planControl, planMotorway, planMotorwayEnd, planRemoval, planRoad, plural, straightPath } from "../play.ts";

type Ctx = CanvasRenderingContext2D;
export interface Env { time: number; tick: number; week: number; weekPart: number; calm: boolean; view: Box }
export type Tool = "road" | "erase" | "light" | "roundabout" | "motorway"; // player.ts
export interface Size { w: number; h: number }

export const TOUCH = {
  slop: 9, // CSS pixels a resting finger may move
  holdFrom: 250, hold: 600, // ms: the ring of the eraser appears, the eraser starts
  again: 320, // ms between a tap and the drag that makes a straight line
  seen: 120, // ms a plan is on screen before it is built
  still: 180, roll: 90, // ms: a plan that stood `still` wins over a change in the last `roll` ms, when the finger rolls off
  away: 14, // CSS pixels outside the board that cancel a plan
  wait: 250, // ms in the band before the map moves, so a target close to the edge stays under the finger
  band: 32, speed: 260, // CSS pixels at the edge where the map moves, and pixels per second at the edge itself
  start: 30, // CSS pixels between the finger and the farm where a road starts
} as const;
const REACH = 0.34; // a cell joins the path when the finger is this close to its centre. Smaller than for a mouse in play.ts

const P = (x: number, y: number): Point => ({ x, y });
const inGrid = (obs: Observation, p: Point): boolean => p.x >= 0 && p.y >= 0 && p.x < obs.width && p.y < obs.height;
const cellOf = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) });
const steps = (a: Point, b: Point): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const apart = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const has = (cells: readonly Point[], p: Point): boolean => cells.some((c) => samePoint(c, p));
const objects = (obs: Observation) => [...obs.houses, ...obs.buildings];

// ---- The path of a finger ----
const AROUND: readonly Point[] = [P(0, -1), P(1, 0), P(0, 1), P(-1, 0), P(1, -1), P(1, 1), P(-1, 1), P(-1, -1)];
/** The shortest way over free land from `from` to `to`, without `from`. Null if it is longer than `max` cells. */
export function wayAround(obs: Observation, from: Point, to: Point, max = 5): Point[] | null {
  const shut = new Set([...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos]), ...obs.stage2?.water ?? []].map(key));
  const ways = new Map<string, Point[]>([[key(from), []]]), open = [from];
  for (let cell = open.shift(); cell; cell = open.shift()) {
    const way = ways.get(key(cell))!;
    if (samePoint(cell, to)) return way;
    if (way.length === max) continue;
    for (const d of AROUND) {
      const n = P(cell.x + d.x, cell.y + d.y);
      if (ways.has(key(n)) || !inGrid(obs, n) || (shut.has(key(n)) && !samePoint(n, to))) continue;
      ways.set(key(n), [...way, n]);
      open.push(n);
    }
  }
  return null;
}

/** Adds a cell to the path. A road that starts at a market goes around its yard, so a finger may leave the market on every side. */
function goOn(obs: Observation, path: Point[], cell: Point): Point[] {
  const [start] = path, yard = path.length === 1 ? obs.buildings.find((b) => samePoint(b.pos, start))?.cells ?? [] : [];
  if (has(yard, cell)) return path;
  if (lineCells(start, cell).some((c) => has(yard, c))) return [start, ...wayAround(obs, start, cell) ?? lineCells(start, cell)];
  return extendPath(path, aim(obs, cell, path[path.length - 1]));
}

/** Cells that the finger passed near their centre. A shaky diagonal does not pick up the cells beside it. */
export function touchTrace(obs: Observation, path: Point[], from: Point, to: Point): Point[] {
  const count = Math.max(1, Math.ceil(apart(from, to) / 0.1));
  let next = path;
  for (let i = 1; i <= count; i++) {
    const p = P(from.x + (to.x - from.x) * i / count, from.y + (to.y - from.y) * i / count), cell = cellOf(p);
    if (inGrid(obs, cell) && apart(p, cell) <= REACH) next = goOn(obs, next, cell);
  }
  return next;
}

/** The path up to the cell under the finger. The last cell is not final until the finger comes near its centre. */
export function touchTail(obs: Observation, path: Point[], at: Point): Point[] {
  const cell = cellOf(at);
  return inGrid(obs, cell) ? goOn(obs, path, cell) : path;
}

/** Where a road starts: the farm or the entrance beside the finger, unless the finger is on a road. `px` is the size of a cell. */
export function touchStart(obs: Observation, at: Point, px: number): Point {
  const cell = cellOf(at), aimed = aim(obs, cell);
  if (!samePoint(aimed, cell) || has(obs.roads, cell) || objects(obs).some((o) => samePoint(o.pos, cell))) return aimed;
  const near = objects(obs).map((o) => o.pos).filter((p) => steps(p, cell) <= 1 && apart(p, at) * px <= TOUCH.start);
  return near.sort((a, b) => apart(a, at) - apart(b, at))[0] ?? cell;
}

/** Every cell that roads and motorways connect with `from`. Farms and markets are ends, nothing drives through them. */
export function connectedCells(obs: Observation, from: Point[]): Set<string> {
  const next = new Map<string, Point[]>();
  const link = (a: Point, b: Point): void => { next.set(key(a), [...next.get(key(a)) ?? [], b]); };
  for (const { a, b } of obs.edges) { link(a, b); link(b, a); }
  for (const { from: a, to: b } of obs.stage2?.motorways ?? []) { link(a, b); link(b, a); }
  const ends = new Set(objects(obs).map((o) => key(o.pos))), first = new Set(from.map(key));
  const seen = new Set(first), open = [...from];
  while (open.length > 0) {
    const cell = open.pop()!;
    if (ends.has(key(cell)) && !first.has(key(cell))) continue;
    for (const n of next.get(key(cell)) ?? []) if (!seen.has(key(n))) { seen.add(key(n)); open.push(n); }
  }
  return seen;
}

/** The end of a road that was caught by a farm or an entrance. `caught` is that cell, null if the path is unchanged. */
export interface Snap { path: Point[]; caught: Point | null }

/**
 * A road that ends within one cell of a fitting farm or entrance ends there. Fitting means: of a network that the path touches,
 * and not connected with it yet. A farm must have no road at all. A finger on the yard of a market means its entrance on every side. The result always costs what the preview says, because the
 * preview shows this path. A path that the core would reject is never made.
 */
export function snapEnd(obs: Observation, path: Point[], at: Point): Snap {
  const plain: Snap = { path, caught: null };
  const last = path[path.length - 1];
  if (path.length < 2) return plain;
  const joined = connectedCells(obs, path.filter((p) => has(obs.roads, p) || samePoint(p, path[0])));
  const colors = new Set<Color>(objects(obs).filter((o) => joined.has(key(o.pos))).map((o) => o.color));
  const linked = new Set(obs.edges.flatMap(({ a, b }) => [key(a), key(b)]));
  const own = objects(obs).find((o) => samePoint(o.pos, last));
  if (own) return colors.has(own.color) ? { path, caught: last } : plain;
  const markets = obs.buildings.filter((b) => colors.has(b.color) && !joined.has(key(b.pos)));
  const farms = obs.houses.filter((h) => colors.has(h.color) && !linked.has(key(h.pos)) && !samePoint(h.pos, path[0]));
  let best: { path: Point[]; far: number } | null = null;
  for (const { pos, cells } of [...markets, ...farms] as { pos: Point; cells?: Point[] }[]) {
    const passed = path.findIndex((p) => samePoint(p, pos)); // the finger went one or two cells too far
    let next: Point[] | null = null;
    if (passed > 0) next = path.length - passed <= 3 ? path.slice(0, passed + 1) : null;
    else {
      let end = path.length;
      while (end > 1 && cells && has(cells, path[end - 1])) end--; // the finger is on the yard of the market
      if (steps(path[end - 1], pos) === 1 && (end < path.length || !has(obs.roads, last))) next = [...path.slice(0, end), pos];
      else if (end < path.length) next = [...path.slice(0, end), ...wayAround(obs, path[end - 1], pos) ?? []]; // the entrance is on another side
    }
    if (!next || next.length < 2 || planRoad(obs, next).error) continue;
    const far = apart(pos, at) - (cells ? 0.3 : 0); // a market wins over a farm at the same distance
    if (!best || far < best.far) best = { path: next, far };
  }
  return best ? { path: best.path, caught: best.path[best.path.length - 1] } : plain;
}

/** The place for an item: the cell under the finger, or the closest place that fits within one cell of it. */
export function snapPlace(obs: Observation, tool: "light" | "roundabout" | "motorway", at: Point, from: Point | null): Point | null {
  const cell = cellOf(at);
  if (!inGrid(obs, cell)) return null;
  if (tool !== "motorway" && obs.stage2?.controls.some((c) => c.item === tool && samePoint(c.at, cell))) return cell;
  if (from && samePoint(from, cell)) return cell;
  const fits = (p: Point): boolean => (tool !== "motorway" ? planControl(obs, tool, p) : from ? planMotorway(obs, from, p) : planMotorwayEnd(obs, p)) === null;
  if (fits(cell)) return cell;
  const near = obs.roads.filter((p) => steps(p, cell) <= 1 && fits(p)).sort((a, b) => apart(a, at) - apart(b, at));
  return near[0] ?? cell;
}

/** The first cell of the eraser: a finger beside a road means the road. */
export function snapErase(obs: Observation, at: Point, motorway: boolean): Point {
  const cell = cellOf(at);
  if (motorway || has(obs.roads, cell)) return cell;
  const near = obs.roads.filter((p) => steps(p, cell) <= 1).sort((a, b) => apart(a, at) - apart(b, at))[0];
  return near && apart(near, at) <= 1 ? near : cell;
}

/** What a tap of the eraser takes, in the order of `erase` in player.ts: item, motorway, road. */
export function eraseText(obs: Observation, cells: Point[], motorway: number | null): { text: string; bad: boolean } {
  const [cell] = cells, { stage2 } = obs;
  if (cells.length === 1) {
    const control = stage2?.controls.find((c) => samePoint(c.at, cell));
    if (control) return { text: control.item === "light" ? "Снять светофор" : "Снять кольцо", bad: false };
    const end = stage2?.motorways.some((m) => samePoint(m.from, cell) || samePoint(m.to, cell));
    if (end || (motorway !== null && !has(obs.roads, cell))) return { text: "Снять магистраль", bad: false };
  }
  const plan = planRemoval(obs, cells);
  if (plan.cells.length === 0) return { text: explain(plan.error ?? ""), bad: true };
  const bridge = stage2?.bridges.some((b) => has(plan.cells, b.cells[0]));
  return { text: [`Вернётся ${plural(plan.cells.length, "плитка", "плитки", "плиток")}${bridge ? " и мост" : ""}`, lockedText(obs, cells, plan.cells)].filter(Boolean).join(", "), bad: false };
}

/** How fast the map moves while a finger draws at the edge of the board, in CSS pixels per second. `from` is where the finger came down. */
export function edgeSpeed(p: Point, from: Point, { w, h }: Size): Point {
  const axis = (at: number, start: number, size: number): number => {
    const low = 1 - at / TOUCH.band, high = 1 - (size - at) / TOUCH.band;
    if (low > 0 && at < start - 16) return Math.min(1, low) * TOUCH.speed; // the map moves right, the cells on the left come in
    if (high > 0 && at > start + 16) return -Math.min(1, high) * TOUCH.speed;
    return 0;
  };
  return { x: axis(p.x, from.x, w), y: axis(p.y, from.y, h) };
}

// ---- Undo ----
export interface Change { before: Observation; after: Observation }
const linkKey = ({ a, b }: Edge): string => `${key(a)} ${key(b)}`;

/** Commands that take back `change` in the game `now`, or the reason why they cannot. Trucks that drive on the cells block it. */
export function undoCommands({ before, after }: Change, now: Observation): { commands: Command[]; error: string | null } {
  const fail = (error: string): { commands: Command[]; error: string } => ({ commands: [], error });
  const commands: Command[] = [], old = before.stage2!, fresh = after.stage2!, live = now.stage2!;
  for (const m of fresh.motorways) {
    if (old.motorways.some((o) => o.id === m.id)) continue;
    const same = live.motorways.find((o) => samePoint(o.from, m.from) && samePoint(o.to, m.to)); // another undo may have given it a new id
    if (same) commands.push({ type: "removeMotorway", id: same.id });
  }
  for (const c of fresh.controls) if (!old.controls.some((o) => samePoint(o.at, c.at) && o.item === c.item)) commands.push({ type: "unplace", at: c.at });

  const known = new Set(before.roads.map(key)), were = new Set(before.edges.map(linkKey));
  const going = new Map(after.roads.filter((p) => !known.has(key(p))).map((p) => [key(p), p]));
  const bridges = new Set(live.bridges.flatMap((b) => b.cells.map(key))), held = new Set(old.motorways.flatMap((m) => [key(m.from), key(m.to)]));
  // A new link between two old cells goes away only with one of them. That cell is built again below.
  for (const e of after.edges) {
    if (were.has(linkKey(e)) || going.has(key(e.a)) || going.has(key(e.b))) continue;
    const cell = [e.a, e.b].filter((p) => known.has(key(p)) && !bridges.has(key(p)) && !held.has(key(p)))
      .find((p) => planRemoval(now, [p]).error === null);
    if (!cell) return fail("Новую связь дорог сейчас не разобрать: на ней грузовик, мост или конец магистрали");
    going.set(key(cell), cell);
  }
  if (going.size > 0) {
    const cells = [...going.values()], plan = planRemoval(now, cells);
    // The end of a motorway that this undo removes first is free by then.
    if (plan.error && !(plan.error.includes("is an end of motorway") && commands.some((c) => c.type === "removeMotorway"))) return fail(explain(plan.error));
    commands.push({ type: "remove", cells });
  }

  const left = new Set(now.edges.filter(({ a, b }) => !going.has(key(a)) && !going.has(key(b))).map(linkKey));
  const lost = before.edges.filter((e) => !left.has(linkKey(e)));
  const taken = new Set([...now.houses.map((h) => h.pos), ...now.buildings.flatMap((b) => b.cells ?? [b.pos])].map(key));
  const oldObjects = new Set(objects(before).map((o) => key(o.pos)));
  if (lost.some(({ a, b }) => [a, b].some((p) => taken.has(key(p)) && !oldObjects.has(key(p))))) return fail("Место старой дороги уже занято");
  const wet = new Set(old.water.map(key));
  // A road cell without any link: the core has no command for it, so it is built with a neighbour that goes away at once.
  const joined = new Set(before.edges.flatMap(({ a, b }) => [key(a), key(b)])), stand = new Set(now.roads.map(key));
  for (const cell of before.roads) {
    if (joined.has(key(cell)) || (stand.has(key(cell)) && !going.has(key(cell)))) continue;
    if (taken.has(key(cell))) return fail("Место старой дороги уже занято");
    const free = [P(0, -1), P(1, 0), P(0, 1), P(-1, 0)].map((d) => P(cell.x + d.x, cell.y + d.y))
      .find((p) => inGrid(now, p) && !taken.has(key(p)) && !wet.has(key(p)) && !known.has(key(p)) && !stand.has(key(p)));
    if (!free) return fail("Одну отдельную клетку дороги не вернуть");
    if (now.tilesLeft + going.size < 2) return fail("Для отмены не хватает плитки");
    commands.push({ type: "build", path: [cell, free] }, { type: "remove", cells: [free] });
  }
  const rebuilt = new Set<string>();
  for (const { cells } of old.bridges) { // a bridge is built in one piece, from bank to bank
    if (live.bridges.some((b) => samePoint(b.cells[0], cells[0])) && !cells.some((c) => going.has(key(c)))) continue;
    const ends = lost.flatMap(({ a, b }) => (has(cells, a) && !wet.has(key(b)) ? [b] : has(cells, b) && !wet.has(key(a)) ? [a] : []));
    const first = ends.find((p) => steps(p, cells[0]) === 1), last = ends.find((p) => steps(p, cells[cells.length - 1]) === 1 && p !== first);
    if (!first || !last) return fail("Старый мост стоял без берега, его не вернуть");
    commands.push({ type: "build", path: [first, ...cells, last] });
    for (const c of cells) rebuilt.add(key(c));
  }
  for (const { a, b } of lost) if (!rebuilt.has(key(a)) && !rebuilt.has(key(b))) commands.push({ type: "build", path: [a, b] });

  // The commands above can leave a junction with less than 3 roads for a moment. Its item goes back to the stock then.
  const farms = new Set(now.houses.map((h) => key(h.pos))), dropped = new Set(commands.flatMap((c) => (c.type === "removeMotorway" ? [c.id] : [])));
  const stays = (at: Point): boolean => {
    if (going.has(key(at)) || !live.controls.some((c) => samePoint(c.at, at))) return false;
    const roads = now.edges.filter((e) => left.has(linkKey(e)) && ((samePoint(e.a, at) && !farms.has(key(e.b))) || (samePoint(e.b, at) && !farms.has(key(e.a)))));
    const end = live.motorways.some((m) => !dropped.has(m.id) && (samePoint(m.from, at) || samePoint(m.to, at)));
    return roads.length + (end ? 1 : 0) >= 3;
  };
  for (const { item, at } of old.controls) {
    const same = fresh.controls.some((c) => samePoint(c.at, at) && c.item === item);
    if (!same || !stays(at)) commands.push({ type: "place", item, at });
  }
  for (const m of old.motorways) if (!fresh.motorways.some((o) => o.id === m.id)) commands.push({ type: "motorway", from: m.from, to: m.to });
  return { commands, error: null };
}

const UNDO_MAX = 20;
const texts = new WeakMap<Observation, string>(); // a restored game compares every command with the last 20 states
function built(obs: Observation): string {
  let text = texts.get(obs);
  if (text === undefined) texts.set(obs, text = JSON.stringify([obs.roads, obs.edges, obs.stage2!.controls, obs.stage2!.motorways]));
  return text;
}
/** The last actions of the player. `restore` fills it from a saved game. Rewards and time do not come back, only roads and items. */
export class UndoStack {
  private changes: Change[] = [];
  get size(): number { return this.changes.length; }
  clear(): void { this.changes = []; }

  /** Call it after every accepted command, with the observation before and after it. */
  note(cmd: Command, before: Observation, after: Observation): void {
    if (cmd.type === "step" || cmd.type === "choose" || !after.stage2) return;
    if (built(before) === built(after)) return; // a road along a road changes nothing, so there is nothing to take back
    this.changes = [...this.changes.slice(1 - UNDO_MAX), { before, after }];
  }

  /** The same for a command of a saved game. An undo of then leaves the roads of an earlier state, so everything since that state goes. */
  restore(cmd: Command, before: Observation, after: Observation): void {
    this.note(cmd, before, after);
    if (cmd.type === "step" || cmd.type === "choose" || !after.stage2) return;
    const now = built(after), same = this.changes.findIndex((c) => built(c.before) === now);
    if (same !== -1) this.changes = this.changes.slice(0, same);
  }

  /** Takes the last action back with `apply`, which sends one command to the core. Returns the reason if it did not work. */
  undo(now: Observation, apply: (cmd: Command) => CommandResult): string | null {
    const change = this.changes[this.changes.length - 1];
    if (!change) return "Отменять нечего";
    const { commands, error } = undoCommands(change, now);
    if (error) return error;
    let done = 0;
    for (const cmd of commands) {
      const result = apply(cmd);
      if (!result.ok) {
        if (done > 0) this.changes.pop(); // the map is no longer the one that the entry describes
        return explain(result.error!);
      }
      done++;
    }
    this.changes.pop();
    return null;
  }
}

// ---- One finger ----
export interface TouchPlan {
  kind: "road" | "erase";
  path: Point[]; // exactly this is built or erased
  caught: Point | null; // the farm or the entrance that caught the end
}
export interface TouchHost {
  observation(): Observation | null; // null while the player cannot build
  tool(): Tool;
  size(): Size; // of the board in CSS pixels
  cellPx(): number; // CSS pixels per cell
  toCells(p: Point): Point; // CSS pixels from the corner of the board to cells: `toCell(camera.view, p)`. The renderer knows a move only after it has drawn
  motorwayAt(p: Point): number | null;
  motorwayFrom(): Point | null; // the first end, when it is chosen
  build(path: Point[]): void;
  erase(cells: Point[], at: Point): void;
  place(item: "light" | "roundabout", cell: Point): void;
  motorwayEnd(cell: Point): void;
  pan(dx: number, dy: number): void; // moves the map
  changed(): void; // draw the board again
  feel?(kind: Feel): void;
  touched?(p: Point): boolean; // a finger came down at a cell point. True if something on the board, like an alert, used it
  tapped?(p: Point): void; // a tap of the road tool at a cell point: it builds nothing
}
export type Feel = "catch" | "erase" | "built";

interface Finger {
  id: number; mode: "road" | "erase" | "aim" | "map";
  start: Point; at: Point; // CSS pixels from the corner of the board
  since: number; moved: boolean; straight: boolean; away: boolean;
  raw: Point[]; // the path without the last cell under the finger and without the catch
  cell: Point; // position in cells at the last event
}

/** What one finger does on the board. It has no DOM, so the tests press and move it directly. All times are in ms. */
export class TouchTools {
  straight = false; // the button «Ровно»
  map = false; // the button «Карта»: one finger moves the map
  plan: TouchPlan | null = null;
  target: Point | null = null; // the place for an item under the finger
  inspect: Point | null = null; // the cell of the last tap, in place of a mouse that rests on it
  kept = false; // the plan waits for «Построить», because the finger was interrupted
  private finger: Finger | null = null;
  private tap: { at: Point; time: number } | null = null;
  private past: { plan: TouchPlan; since: number }[] = []; // the last two plans
  private edgeSince = -1; // when the finger came to the edge of the board
  private shownAt = -1; // when the plan of now was drawn for the first time
  private ending: { plan: TouchPlan; at: Point } | null = null; // the finger is up, the plan is built when it was seen
  private readonly host: TouchHost;

  constructor(host: TouchHost) { this.host = host; }

  /** The finger on the board in CSS pixels, null for no finger and for a finger that moves the map. */
  get at(): Point | null { return this.finger && this.finger.mode !== "map" ? this.finger.at : null; }
  get drawing(): boolean { return this.finger !== null && (this.finger.mode === "road" || this.finger.mode === "erase"); }
  /** The finger left the board. Lifting it now drops the plan. */
  get away(): boolean { return this.finger?.away ?? false; }

  /** The finger is on its way out of the board, or out of it. */
  get leaving(): boolean {
    const { w, h } = this.host.size(), at = this.finger?.at;
    return at !== undefined && (this.away || at.x > w - 12 || at.y > h - TOUCH.band);
  }

  /** From 0 to 1: how long the finger rests on a road. At 1 the eraser starts. */
  holding(now: number): number {
    const f = this.finger;
    if (!f || f.mode !== "road" || f.moved || !this.onRoad(f.raw[0])) return 0;
    return Math.min(1, Math.max(0, (now - f.since - TOUCH.holdFrom) / (TOUCH.hold - TOUCH.holdFrom)));
  }

  press(id: number, at: Point, now: number): void {
    const { host } = this, obs = host.observation();
    this.finish();
    if (!obs || this.finger) return;
    const cell = host.toCells(at), tool = host.tool();
    const finger: Finger = { id, mode: "map", start: at, at, since: now, moved: false, straight: false, away: false, raw: [], cell };
    const again = this.tap !== null && now - this.tap.time <= TOUCH.again && apart(this.tap.at, at) <= 28;
    this.tap = this.inspect = null;
    if (host.touched?.(cell)) return;
    if (this.map || !inGrid(obs, cellOf(cell))) { this.finger = finger; return; }
    if (this.kept && this.plan) {
      const { path } = this.plan;
      if (tool === "road" && (apart(path[path.length - 1], cell) <= 1.2 || apart(path[path.length - 1], cell) * host.cellPx() <= 32)) {
        this.kept = false;
        this.finger = { ...finger, mode: "road", raw: path, moved: true };
        host.changed();
        return;
      }
      this.drop();
    }
    this.finger = finger;
    if (tool === "road") Object.assign(finger, { mode: "road", straight: this.straight || again, raw: [touchStart(obs, cell, host.cellPx())] });
    else if (tool === "erase") Object.assign(finger, { mode: "erase", raw: [snapErase(obs, cell, host.motorwayAt(cell) !== null)] });
    else finger.mode = "aim";
    this.follow(now);
  }

  move(id: number, at: Point, now: number): void {
    const f = this.finger, { host } = this;
    if (!f || f.id !== id) return;
    const by = { x: at.x - f.at.x, y: at.y - f.at.y };
    if (!f.moved && apart(at, f.start) <= TOUCH.slop) { if (f.mode === "aim") { f.at = at; this.follow(now); } return; }
    f.moved = true;
    f.at = at;
    if (f.mode === "map") { host.pan(by.x, by.y); return; }
    const { w, h } = host.size();
    f.away = at.x < -TOUCH.away || at.y < -TOUCH.away || at.x > w + TOUCH.away || at.y > h + TOUCH.away;
    this.follow(now);
  }

  release(id: number, now: number): void {
    const f = this.finger;
    if (!f || f.id !== id) return;
    this.finger = null;
    this.host.changed();
    const obs = this.host.observation();
    if (f.away || !obs) return this.drop();
    if (f.mode === "map" && !f.moved) this.inspect = cellOf(f.cell);
    if (f.mode === "aim") {
      const { target } = this, tool = this.host.tool();
      this.target = null;
      if (target && (tool === "light" || tool === "roundabout")) this.host.place(tool, target);
      else if (target && tool === "motorway") this.host.motorwayEnd(target);
    }
    if (!this.plan) return;
    if (this.plan.kind === "road" && !f.moved) { // a tap builds nothing
      this.inspect = cellOf(f.cell);
      this.tap = { at: f.at, time: now };
      this.drop();
      this.host.tapped?.(f.cell);
      return;
    }
    this.settle(now);
    if (this.plan.kind === "road" && this.plan.path.length < 2) return this.drop();
    this.ending = { plan: this.plan, at: f.cell };
  }

  /** A second finger, a turned phone or a call took the finger away. A road waits for an answer, everything else is dropped. */
  interrupt(): void {
    const f = this.finger;
    this.finish();
    if (!f) return;
    this.finger = null;
    this.target = null;
    this.kept = this.plan?.kind === "road" && this.plan.path.length > 1 && !f.away;
    if (!this.kept) this.drop();
    this.host.changed();
  }

  /** «Построить» for a plan that waits. */
  build(): void {
    if (!this.kept || !this.plan || !this.host.observation()) return;
    const { path } = this.plan;
    this.drop();
    this.host.build(path);
  }

  /** Forgets the plan and the finger. The rest of a drag does nothing. */
  drop(): void {
    this.edgeSince = -1;
    this.finger = this.plan = this.target = this.ending = null;
    this.kept = false;
    this.past = [];
    this.shownAt = -1;
    this.host.changed();
  }

  /** Call it once per frame, before drawing. Returns whether something moves, so the board has to be drawn. */
  frame(now: number, elapsed: number): boolean {
    if (this.ending && this.shownAt >= 0 && now - this.shownAt >= TOUCH.seen) this.finish();
    const f = this.finger, obs = this.host.observation();
    if (!f) return this.ending !== null;
    if (!obs) { this.interrupt(); return true; }
    if (this.holding(now) === 1) {
      Object.assign(f, { mode: "erase", raw: [f.raw[0]] });
      this.host.feel?.("erase");
      this.follow(now);
    }
    if (this.drawing && f.moved && !f.away) {
      const speed = edgeSpeed(f.at, f.start, this.host.size());
      const outside = (speed.x !== 0 || speed.y !== 0) && !this.plan?.caught;
      if (!outside) this.edgeSince = -1;
      else if (this.edgeSince < 0) this.edgeSince = now;
      if (outside && now - this.edgeSince >= TOUCH.wait) {
        this.host.pan(speed.x * elapsed, speed.y * elapsed);
        this.follow(now);
      }
    }
    return this.holding(now) > 0;
  }

  /** Call it after the board was drawn with the plan. Nothing is built that was not drawn before. */
  drawn(now: number): void {
    if (this.plan && this.shownAt < 0) this.shownAt = now;
  }

  private onRoad(p: Point): boolean { return has(this.host.observation()?.roads ?? [], p); }

  private finish(): void {
    const { ending } = this;
    if (!ending) return;
    if (this.shownAt < 0) return this.drop(); // it was never on screen
    this.drop();
    if (ending.plan.kind === "road") this.host.build(ending.plan.path);
    else this.host.erase(ending.plan.path, ending.at);
    this.host.feel?.("built");
  }

  /** The path for the new place of the finger. */
  private follow(now: number): void {
    const f = this.finger!, { host } = this, obs = host.observation()!, to = host.toCells(f.at);
    if (f.mode === "aim") {
      this.target = f.away ? null : snapPlace(obs, host.tool() as "light", to, host.motorwayFrom());
      host.changed();
      return;
    }
    let path = f.raw, caught: Point | null = null;
    if (f.moved && f.mode === "road") {
      f.raw = f.straight ? straightPath(obs, f.raw[0], to) : touchTrace(obs, f.raw, f.cell, to);
      ({ path, caught } = snapEnd(obs, f.straight ? f.raw : touchTail(obs, f.raw, to), to));
    } else if (f.moved) {
      const a = cellOf(f.cell), b = cellOf(to), next = [...f.raw];
      if (inGrid(obs, a) && inGrid(obs, b)) for (const p of [a, ...lineCells(a, b)]) if (!has(next, p)) next.push(p);
      path = f.raw = next;
    }
    f.cell = to;
    this.show({ kind: f.mode as "road" | "erase", path, caught }, now);
  }

  private show(plan: TouchPlan, now: number): void {
    const same = this.plan && this.plan.kind === plan.kind && this.plan.path.length === plan.path.length
      && this.plan.path.every((p, i) => samePoint(p, plan.path[i]));
    this.host.changed();
    if (same) return;
    if (plan.caught && !samePoint(plan.caught, this.plan?.caught ?? { x: -1, y: -1 })) this.host.feel?.("catch");
    this.plan = plan;
    this.past = [...this.past.slice(-1), { plan, since: now }];
    this.shownAt = -1;
  }

  /** A finger rolls when it leaves the glass. A plan that stood still before wins over a change in the last moment. */
  private settle(now: number): void {
    const [old, last] = this.past;
    if (!last || now - last.since > TOUCH.roll || last.since - old.since < TOUCH.still || old.plan.kind !== last.plan.kind) return;
    this.plan = old.plan;
    this.shownAt = -1;
  }
}

/** One line about the finger: price, reason or what lifting it does. Null while there is nothing to say. */
export function touchText(obs: Observation, touch: TouchTools, host: Pick<TouchHost, "motorwayAt" | "motorwayFrom" | "tool">, now: number): { text: string; bad: boolean } | null {
  const { plan, target } = touch, tool = host.tool();
  if (touch.away) return { text: "Отпустите: план отменится", bad: true };
  if (touch.holding(now) > 0) return { text: "Держите: будет ластик", bad: false };
  if (plan?.kind === "erase") return eraseText(obs, plan.path, host.motorwayAt(plan.path[0]));
  if (plan && plan.path.length > 1) {
    const { tiles, bridges, error } = planRoad(obs, plan.path);
    if (error) return { text: explain(error), bad: true };
    return { text: plural(tiles, "плитка", "плитки", "плиток") + (bridges > 0 ? ` и ${plural(bridges, "мост", "моста", "мостов")}` : ""), bad: false };
  }
  if (!target || (tool !== "light" && tool !== "roundabout" && tool !== "motorway")) return null;
  if (tool === "motorway") {
    const from = host.motorwayFrom();
    if (from && samePoint(from, target)) return { text: "Выберите второй конец", bad: false };
    const none = (obs.stage2?.inventory.motorway ?? 0) < 1 ? "no motorway in the inventory" : null;
    const error = from ? planMotorway(obs, from, target) : none ?? planMotorwayEnd(obs, target);
    return error ? { text: explain(error), bad: true } : { text: from ? "Второй конец магистрали" : "Первый конец магистрали", bad: false };
  }
  if (obs.stage2?.controls.some((c) => c.item === tool && samePoint(c.at, target))) return { text: "Вернуть в запас", bad: false };
  const error = planControl(obs, tool, target);
  return error ? { text: explain(error), bad: true } : { text: tool === "light" ? "Светофор сюда" : "Кольцо сюда", bad: false };
}

// ---- Drawing. Layer: aboveMotorways ----
/** The plan of the finger, the ring of a catch and the ring of the eraser. Returns false without a plan: player.ts then draws the hover of `target`. */
export function drawTouch(ctx: Ctx, obs: Observation, touch: TouchTools, now: number, env: Env): boolean {
  const { plan, away, kept } = touch;
  if (!plan) return false;
  ctx.save();
  if (away) ctx.globalAlpha = 0.35; // the drawings below set their own opacity, the grey cross stays readable
  if (plan.kind === "erase") {
    const [cell] = plan.path, { controls, motorways } = obs.stage2!;
    const item = plan.path.length === 1 && [...controls.map((c) => c.at), ...motorways.flatMap((m) => [m.from, m.to])].some((p) => samePoint(p, cell));
    drawErasePlan(ctx, obs, plan.path, away || item ? [] : planRemoval(obs, plan.path).cells, ""); // a tap takes the item and leaves the road
    if (plan.path.length === 1) drawHover(ctx, obs, cell, "", true);
  }
  else if (plan.path.length === 1) drawHover(ctx, obs, plan.path[0], "", false);
  else drawRoadPlan(ctx, obs, plan.path, away ? { tiles: 0, bridges: 0, water: [], error: "away" } : planRoad(obs, plan.path), "");
  const ring = ({ x, y }: Point, r: number, color: string, width: number, part = 1): void => {
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * part);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  if (plan.caught && !away) {
    const r = env.calm ? 0.72 : 0.72 + 0.05 * Math.sin(now / 160);
    ring(plan.caught, r, INK, 0.2);
    ring(plan.caught, r, GOOD, 0.1);
  }
  if (kept) disc(ctx, plan.path[plan.path.length - 1], 0.16, CREAM); // the end where a finger continues
  const part = touch.holding(now);
  if (part > 0) { ring(plan.path[0], 0.8, INK, 0.22); ring(plan.path[0], 0.8, BAD, 0.13, part); }
  ctx.restore();
  return true;
}

// ---- The magnifier. Layer: page ----
export const LOUPE = { w: 172, picture: 104, gap: 34, cell: 40 } as const;

/** Place of the magnifier in the window: above the finger, or beside it and as wide as fits where there is no room above. `h` is its height. */
export function loupePlace(finger: Point, h: number, screen: Size, top = 4): Point & { w: number } {
  const full = LOUPE.w + 6, y = finger.y - LOUPE.gap - h; // 6 is the frame
  if (y >= top) return { x: Math.min(screen.w - full - 4, Math.max(4, finger.x - full / 2)), y, w: full };
  const right = finger.x < screen.w / 2, room = (right ? screen.w - finger.x : finger.x) - LOUPE.gap - 4, w = Math.min(full, room);
  return { x: right ? finger.x + LOUPE.gap : finger.x - LOUPE.gap - w, y: Math.min(screen.h - h - 4, Math.max(top, finger.y - h / 2)), w };
}

/** Shows the cells under the finger and one line of text. It copies the finished board, so it always shows the real plan. */
export class Loupe {
  private readonly root = document.createElement("div");
  private readonly text = document.createElement("p");
  private readonly picture = document.createElement("canvas");

  constructor() {
    this.root.id = "loupe";
    this.root.hidden = true;
    this.root.setAttribute("aria-hidden", "true"); // the same words go to the hint line for a screen reader
    this.root.append(this.text, this.picture);
    document.body.append(this.root);
  }

  /** `at` is the finger in CSS pixels from the corner of the stage, `cellPx` the size of a cell. Call it after every drawing of the board. */
  update(board: HTMLCanvasElement, at: Point | null, cellPx: number, line: { text: string; bad: boolean } | null): void {
    if (!at) { this.root.hidden = true; return; } // before any measuring: most frames have no finger
    const area = board.parentElement!.getBoundingClientRect(), ratio = board.width / board.clientWidth, m = TOUCH.away; // the board fills the window
    this.root.hidden = at.x < -m || at.y < -m || at.x > area.width + m || at.y > area.height + m;
    if (this.root.hidden) return;
    const { text, root, picture } = this;
    if (text.textContent !== (line?.text ?? "")) text.textContent = line?.text ?? "";
    root.classList.toggle("bad", line?.bad ?? false);
    const place = loupePlace({ x: area.left + at.x, y: area.top + at.y }, root.offsetHeight, { w: innerWidth, h: innerHeight });
    root.style.width = `${place.w}px`;
    root.style.transform = `translate(${Math.round(place.x)}px, ${Math.round(place.y)}px)`;
    const zoom = Math.max(1, Math.min(2.5, LOUPE.cell / cellPx));
    const w = Math.round((place.w - 6) * ratio), h = Math.round(LOUPE.picture * ratio);
    if (picture.width !== w || picture.height !== h) { picture.width = w; picture.height = h; }
    const ctx = picture.getContext("2d")!;
    ctx.fillStyle = INK;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(board, (area.left + at.x) * ratio - w / zoom / 2, (area.top + at.y) * ratio - h / zoom / 2, w / zoom, h / zoom, 0, 0, w, h);
    for (const [color, width] of [[INK, 4], [CREAM, 1.6]] as const) { // the point of the finger itself
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 5 * ratio, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = width * ratio;
      ctx.stroke();
    }
  }
}

// ---- Buttons at the thumb. Layer: page ----
const icon = (body: string): string => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const BUTTONS = {
  straight: ["Ровно", icon('<path d="M5.5 18.5 18.5 5.5" stroke-dasharray=".1 4.6"/><circle cx="4" cy="20" r="1.6"/><circle cx="20" cy="4" r="1.6"/>'), "Ровная дорога с шагом 45°"],
  map: ["Карта", icon('<path d="M12 3v18M3 12h18M9.5 5.5 12 3l2.5 2.5M9.5 18.5 12 21l2.5-2.5M5.5 9.5 3 12l2.5 2.5M18.5 9.5 21 12l-2.5 2.5"/>'), "Двигать карту одним пальцем"],
  drop: ["Убрать", icon('<path d="m6 6 12 12M18 6 6 18"/>'), "Убрать план дороги"],
  build: ["Построить", icon('<path d="m4.5 12.5 5 5 10-11"/>'), "Построить дорогу по плану"],
} as const;
export type ThumbAction = keyof typeof BUTTONS;

/**
 * A button that works when the finger goes up. Safari waits for a second tap before it sends `click` and drops quick taps, so a
 * finger uses `touchend` and the click after it is cancelled. The button gives the focus back, so Space stays the pause.
 */
export function onPress(button: HTMLElement, act: () => void): void {
  button.addEventListener("touchend", (event) => {
    if (!event.cancelable || event.touches.length > 0) return;
    event.preventDefault();
    const [{ clientX: x, clientY: y }] = event.changedTouches, { left, right, top, bottom } = button.getBoundingClientRect();
    if (x >= left && x <= right && y >= top && y <= bottom && !(button as HTMLButtonElement).disabled) act();
  });
  button.addEventListener("click", (event) => { if (event.detail > 0) button.blur(); act(); });
}

/**
 * Straight line and map mode, or «Убрать» and «Построить» for a plan that waits. The buttons are beside the time in
 * `control`. A reward hides `control`, then they are in the row of its title. They never cover a cell of the board.
 */
export class ThumbBar {
  private readonly root = document.createElement("div");
  private readonly leave = document.createElement("div");
  private readonly buttons: Record<ThumbAction, HTMLButtonElement>;
  private readonly stage: HTMLElement;
  private readonly control: HTMLElement;
  private readonly offer: HTMLElement;

  constructor(stage: HTMLElement, control: HTMLElement, offer: HTMLElement, act: (action: ThumbAction) => void) {
    this.stage = stage;
    this.control = control;
    this.offer = offer;
    this.root.id = "thumb";
    this.root.className = "play";
    this.root.setAttribute("role", "group");
    this.root.setAttribute("aria-label", "Действия");
    this.leave.id = "leave";
    this.leave.className = "play";
    this.leave.hidden = true;
    this.leave.textContent = "Сюда: отменить план";
    this.buttons = Object.fromEntries((Object.keys(BUTTONS) as ThumbAction[]).map((name) => {
      const button = document.createElement("button"), [text, picture, title] = BUTTONS[name];
      button.type = "button";
      button.innerHTML = `${picture}<span>${text}</span>`;
      button.title = title;
      button.setAttribute("aria-label", title);
      button.dataset.act = name;
      onPress(button, () => act(name));
      this.root.append(button);
      return [name, button];
    })) as Record<ThumbAction, HTMLButtonElement>;
    document.body.append(this.leave);
  }

  update(touch: TouchTools, playing: boolean): void {
    const { straight, map, drop, build } = this.buttons, { kept } = touch;
    const home = this.offer.hidden ? this.control : this.offer.querySelector(".offer-head")!;
    if (this.root.parentElement !== home) home.append(this.root);
    this.root.hidden = !playing;
    straight.hidden = map.hidden = kept;
    drop.hidden = build.hidden = !kept;
    straight.setAttribute("aria-pressed", String(touch.straight));
    map.setAttribute("aria-pressed", String(touch.map));
    this.stage.classList.toggle("map-mode", touch.map);
    const cancel = touch.drawing && (touch.plan?.path.length ?? 0) > 1 && touch.leaving;
    this.leave.hidden = !cancel;
    this.leave.classList.toggle("over", touch.away);
    if (cancel) this.placeLeave();
  }

  /** The strip covers the page beside the board: below it on a phone held upright, on the right of it on a phone held sideways. */
  private placeLeave(): void {
    const { left, right, bottom } = this.stage.getBoundingClientRect(), below = innerHeight - bottom, beside = innerWidth - right;
    const { style } = this.leave;
    [style.left, style.top, style.width, style.height] = below >= beside
      ? [`${left}px`, `${bottom + 4}px`, `${right - left}px`, `${below - 4}px`] : [`${right + 4}px`, "0px", `${beside - 4}px`, `${innerHeight}px`];
  }
}

// ---- What a player has to know ----
/** Rows for the dialog of a new game, in place of the table of keys. */
export const TOUCH_HELP: readonly (readonly [string, string])[] = [
  ["Вести пальцем", "дорога"],
  ["Держать палец на дороге", "ластик"],
  ["Коснуться и сразу вести", "ровная линия"],
  ["Увести палец с карты", "отменить план"],
  ["Два пальца или «Карта»", "двигать карту"],
];

export type Lesson = "undo" | "straight" | "erase" | "cancel" | "map";
export const LESSONS: Record<Lesson, string> = {
  undo: "Кнопка «Отмена» убирает последнюю дорогу.",
  cancel: "Передумали? Уведите палец с карты, и план отменится.",
  straight: "Ровная линия: коснитесь и сразу ведите. Или кнопка «Ровно».",
  erase: "Быстрый ластик: держите палец на дороге полсекунды.",
  map: "Кнопка «Карта»: один палец двигает карту.",
};

/** The next lesson after a road was built: each one once, at the moment when it helps. */
export function nextLesson(seen: readonly Lesson[], roads: number, path: Point[], error: boolean): Lesson | null {
  const turns = path.filter((p, i) => i > 0 && i < path.length - 1
    && (p.x - path[i - 1].x !== path[i + 1].x - p.x || p.y - path[i - 1].y !== path[i + 1].y - p.y)).length;
  const wish: Lesson | null = error ? "cancel" : roads === 1 ? "undo" : turns >= 3 ? "straight" : roads === 3 ? "erase" : roads === 5 ? "map" : null;
  return wish && !seen.includes(wish) ? wish : null;
}

const LESSON_KEY = "apelsinovy-reis/touch";
export class Lessons {
  private seen: Lesson[];
  private roads = 0;
  constructor() {
    let known: unknown = null;
    try { known = JSON.parse(localStorage.getItem(LESSON_KEY) ?? "[]"); } catch { /* without storage every lesson comes once per visit */ }
    this.seen = Array.isArray(known) ? known.filter((x): x is Lesson => typeof x === "string" && x in LESSONS) : [];
  }

  /** Call it after a road of a finger was built or rejected. Returns the text to show, or null. */
  after(path: Point[], error: boolean): string | null {
    if (!error) this.roads++;
    const lesson = nextLesson(this.seen, this.roads, path, error);
    if (!lesson) return null;
    this.seen.push(lesson);
    try { localStorage.setItem(LESSON_KEY, JSON.stringify(this.seen)); } catch { /* see above */ }
    return LESSONS[lesson];
  }
}

// ---- The browser around the game ----
const FEEL: Record<Feel, number | number[]> = { catch: 8, erase: [12, 40, 12], built: 14 };
/** Short vibration on Android. Safari has none. Off with reduced motion. */
export function vibrate(kind: Feel, calm: boolean): boolean {
  return !calm && typeof navigator !== "undefined" && typeof navigator.vibrate === "function" && navigator.vibrate(FEEL[kind]);
}

/** Pixels per CSS pixel for the board. It starts at 3 or less and goes down for good when drawing takes too long. */
export class PixelRatio {
  private cap: number;
  private times: number[] = [];
  constructor(cap = 3) { this.cap = cap; }

  value(device: number): number { return Math.min(device || 1, this.cap); }

  /** `ms` is the time of one drawing of the board. Returns true when the cap went down and the board has to be drawn again. */
  note(ms: number, device: number): boolean {
    this.times.push(ms);
    if (this.times.length < 60) return false;
    const slow = this.times.sort((a, b) => a - b)[45]; // a quarter of the frames was slower
    this.times = [];
    const now = this.value(device);
    if (slow <= 9 || now <= 1.5) return false;
    this.cap = now > 2 ? 2 : 1.5;
    return true;
  }
}

/**
 * Pointer events of a finger go to `touch`, a mouse and a pen stay with player.ts. Create it after CameraInput: both listen in the
 * capture phase, the camera is first and keeps the events of two fingers. `cancel` of the camera has to call `touch.interrupt()`.
 */
export function bindTouch(board: HTMLCanvasElement, touch: TouchTools): void {
  const on = (type: string, action: (event: PointerEvent, at: Point, now: number) => void): void => {
    board.addEventListener(type, (event) => {
      const e = event as PointerEvent;
      if (e.pointerType !== "touch") { delete document.body.dataset.touch; return; } // a mouse has its own hints
      if (document.body.dataset.mode === "watch") return; // watch.ts has its own listeners
      e.stopImmediatePropagation();
      const area = board.parentElement!.getBoundingClientRect(); // the stage
      action(e, { x: e.clientX - area.left, y: e.clientY - area.top }, performance.now());
    }, { capture: true });
  };
  on("pointerdown", (event, at, now) => {
    document.body.dataset.touch = "yes";
    try { board.setPointerCapture(event.pointerId); } catch { /* the finger is already up */ }
    touch.press(event.pointerId, at, now);
  });
  on("pointermove", (event, at, now) => touch.move(event.pointerId, at, now));
  on("pointerup", (event, _, now) => touch.release(event.pointerId, now));
  on("pointercancel", () => touch.interrupt());
}

/**
 * Blocks the gestures of the browser over the board: scroll, pull to refresh, the swipe back of Safari and the long press menu.
 * The zoom of the page is blocked everywhere: Safari keeps it over a reload, and there is no way back from inside the game. `hidden` is called when the page goes to the background, `turned` when the board gets
 * another width. A change of the height alone comes from the address bar or a panel, and a drag goes on through it.
 */
export function guardPage(board: HTMLCanvasElement, page: { hidden(): void; turned(): void }): void {
  const stop = (event: Event): void => { if (event.cancelable) event.preventDefault(); };
  for (const type of ["touchstart", "touchmove", "contextmenu"]) board.addEventListener(type, stop, { passive: false });
  for (const type of ["gesturestart", "gesturechange", "dblclick"]) document.addEventListener(type, stop, { passive: false });
  document.addEventListener("visibilitychange", () => { if (document.hidden) page.hidden(); });
  let width = 0;
  new ResizeObserver(() => {
    const next = board.clientWidth;
    if (width > 0 && next > 0 && next !== width) page.turned();
    if (next > 0) width = next;
  }).observe(board);
}
