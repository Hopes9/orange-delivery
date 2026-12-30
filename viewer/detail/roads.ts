// Details of roads: laying and removing, dead ends, wear, bridges, junctions, roundabout trees and motorway pillars.
import { LIGHT_GAP, LIGHT_GAP_BUSY, STUCK_LIMIT, WEEK_TICKS } from "../../src/types.ts";
import type { Bridge, Observation, Point } from "../../src/types.ts";
import { box, disc } from "../draw.ts";
import { CREAM, DECK_EDGE, DECK_LIT, shadeColor, tree, WOOD_DARK } from "./look.ts";
import { key, LANE, middle, motorwayControl, RoadGraph, samePoint } from "../geometry.ts";
import { noise } from "../terrain.ts";

type Ctx = CanvasRenderingContext2D;
interface Env { now?: number; time: number; tick: number; week: number; weekPart: number; calm: boolean; view: { x: number; y: number; w: number; h: number } }

const ROAD_HALF = 0.38; // half of a road with its strip of sand

export const LAY_SECONDS = 0.04; // per cell
const SOIL_SECONDS = 3;
export const WORN_PASSES = 20; // more trucks than this in one week leave ruts
const PILLAR_STEP = 3, PILLAR_SIDE = 0.47, PILLAR_R = 0.105;
const JUMP = 50; // more ticks than this between two observations mean a seek, which starts no animation

/** Roads are built on pause too, so their animations need a clock that never stands still. */
const clockOf = (env: Env): number => env.now ?? env.time;
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
/** Point and direction on a quadratic curve. */
function curveAt(a: Point, c: Point, b: Point, u: number): Point & { dx: number; dy: number } {
  const v = 1 - u, dx = v * (c.x - a.x) + u * (b.x - c.x), dy = v * (c.y - a.y) + u * (b.y - c.y), length = Math.hypot(dx, dy) || 1;
  return { x: v * v * a.x + 2 * u * v * c.x + u * u * b.x, y: v * v * a.y + 2 * u * v * c.y + u * u * b.y, dx: dx / length, dy: dy / length };
}

// ---- Logic ----
/** Edges that count for the junction rule: all but those to houses, plus 1 for the end of a motorway. */
export function junctionEdges(obs: Observation, graph: RoadGraph, houses: ReadonlySet<string>, cell: Point): number {
  const ends = obs.stage2?.motorways.some((m) => samePoint(m.from, cell) || samePoint(m.to, cell)) ? 1 : 0;
  return ends + graph.neighbours(cell).filter((p) => !obs.stage2 || !houses.has(key(p))).length;
}

/** Road cells with at most one link. `away` points from the link to the open end. */
export function deadEnds(obs: Observation, graph = new RoadGraph(obs)): { at: Point; away: Point }[] {
  const ramps = new Set(obs.stage2?.motorways.flatMap((m) => [key(m.from), key(m.to)]));
  return obs.roads.flatMap((at) => {
    const links = graph.neighbours(at);
    if (links.length > 1 || ramps.has(key(at))) return [];
    if (links.length === 0) return [{ at, away: { x: 1, y: 0 } }];
    const dx = at.x - links[0].x, dy = at.y - links[0].y, length = Math.hypot(dx, dy);
    return [{ at, away: { x: dx / length, y: dy / length } }];
  });
}

/**
 * Lines across the lane that enters a junction without a light or a roundabout, just before the place where trucks wait.
 * `dx`, `dy` is the direction of travel. Links to farms get no line, because the rules do not count them. A neighbouring
 * roundabout gets none either: the line would lie on its ring.
 */
export function stopLines(obs: Observation, graph = new RoadGraph(obs)): { x: number; y: number; dx: number; dy: number }[] {
  const houses = new Set(obs.houses.map((h) => key(h.pos)));
  const controls = new Map(obs.stage2?.controls.map((c) => [key(c.at), c.item]));
  return obs.roads.flatMap((cell) => {
    if (controls.has(key(cell)) || junctionEdges(obs, graph, houses, cell) < 3) return [];
    return graph.neighbours(cell).filter((p) => !houses.has(key(p)) && controls.get(key(p)) !== "roundabout").map((from) => {
      const length = Math.hypot(from.x - cell.x, from.y - cell.y), wide = graph.neighbours(from).length > 2;
      const before = wide ? length / 2 : length > 1 ? 0.8 : 0.64; // from the centre. Between two junctions the line stands in the middle.
      const edge = middle(cell, from), other = graph.through(from, cell);
      // The road may already bend here, so the line follows its curve.
      const p = curveAt(edge, from, other ? middle(from, other) : from, other ? (before - length / 2) / length : 0);
      if (other) return { x: p.x, y: p.y, dx: -p.dx, dy: -p.dy };
      const dx = (cell.x - from.x) / length, dy = (cell.y - from.y) / length;
      return { x: cell.x - dx * before, y: cell.y - dy * before, dx, dy };
    });
  });
}

const segmentDistance = (p: Point, a: Point, b: Point): number => {
  const dx = b.x - a.x, dy = b.y - a.y, u = clamp01(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy));
  return Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u);
};

/**
 * Feet of the pillars on both sides of every motorway, a pair about every 3 cells. A pair moves up to 0.9 cells
 * along the deck to miss roads, farms and markets. Without a free place it is left out.
 */
export function pillarPlaces(obs: Observation): (Point & { wet: boolean })[] {
  const water = new Set(obs.stage2?.water.map(key)), roads = obs.roads;
  const solid = new Set([...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos])].map(key));
  const free = (p: Point): boolean => {
    for (const x of [p.x - PILLAR_R, p.x + PILLAR_R]) for (const y of [p.y - PILLAR_R, p.y + PILLAR_R]) {
      if (solid.has(`${Math.round(x)},${Math.round(y)}`)) return false;
    }
    const room = ROAD_HALF + PILLAR_R;
    return !roads.some((r) => Math.hypot(r.x - p.x, r.y - p.y) < room)
      && !obs.edges.some(({ a, b }) => Math.abs(a.x - p.x) < 2 && Math.abs(a.y - p.y) < 2 && segmentDistance(p, a, b) < room);
  };
  return (obs.stage2?.motorways ?? []).flatMap(({ from, to }) => {
    const control = motorwayControl(from, to, obs.width, obs.height), steps = 120;
    const points = Array.from({ length: steps + 1 }, (_, i) => curveAt(from, control, to, i / steps));
    const lengths = [0];
    for (let i = 1; i <= steps; i++) lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    const total = lengths[steps], count = Math.max(1, Math.round(total / PILLAR_STEP) - 1), gap = total / (count + 1);
    const pair = (along: number): Point[] => {
      const { x, y, dx, dy } = points[Math.max(0, lengths.findIndex((l) => l >= along))];
      return [-1, 1].map((side) => ({ x: x - dy * PILLAR_SIDE * side, y: y + dx * PILLAR_SIDE * side }));
    };
    return Array.from({ length: count }, (_, i) => (i + 1) * gap).flatMap((along) => {
      for (const shift of [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9]) {
        const feet = pair(along + shift);
        if (feet.every(free)) return feet.map((p) => ({ ...p, wet: water.has(`${Math.round(p.x)},${Math.round(p.y)}`) }));
      }
      return [];
    });
  });
}

interface Span { horizontal: boolean; start: number; end: number; across: number; cells: Point[] }
/** Extent of a bridge along its direction, from bank to bank. */
export function bridgeSpan(obs: Observation, { cells }: Bridge): Span {
  const first = cells[0], last = cells[cells.length - 1];
  // One cell gives no direction, its links do.
  const horizontal = cells.length > 1 ? first.y === last.y
    : obs.edges.some(({ a, b }) => a.y === b.y && (samePoint(a, first) || samePoint(b, first)));
  const start = (horizontal ? Math.min(first.x, last.x) : Math.min(first.y, last.y)) - 0.5;
  return { horizontal, start, end: start + cells.length, across: horizontal ? first.y : first.x, cells };
}
const onSpan = ({ horizontal, across }: Span, along: number, side: number): Point =>
  (horizontal ? { x: along, y: across + side } : { x: across + side, y: along });

/** The four ends of the rails. */
export const lampPlaces = (span: Span): Point[] =>
  [span.start - 0.22, span.end + 0.22].flatMap((along) => [-0.4, 0.4].map((side) => onSpan(span, along, side)));

/**
 * Number of cells between a new cell and the start of its road, which sets the order of laying. `path` is the path of
 * the build command. Without it a road starts at the end that touches something older.
 */
export function layingOrder(prev: Observation, next: Observation, path?: Point[]): Map<string, number> {
  const old = new Set(prev.roads.map(key)), added = next.roads.filter((p) => !old.has(key(p))), order = new Map<string, number>();
  if (added.length === 0) return order;
  const fresh = new Set(added.map(key));
  for (const p of path ?? []) if (fresh.has(key(p)) && !order.has(key(p))) order.set(key(p), order.size);
  const graph = new RoadGraph(next);
  const inside = (p: Point): number => graph.neighbours(p).filter((q) => fresh.has(key(q))).length;
  // Ends that touch older things first, then other ends, then anything, so that rings start somewhere too.
  const rank = (p: Point): number => (inside(p) > 1 ? 2 : graph.neighbours(p).length > inside(p) ? 0 : 1);
  const ranked = added.map((p) => ({ p, r: rank(p) })).sort((a, b) => a.r - b.r);
  for (const { p } of ranked) {
    if (order.has(key(p))) continue;
    order.set(key(p), 0);
    for (let queue = [p]; queue.length > 0;) {
      const cell = queue.shift()!;
      for (const q of graph.neighbours(cell)) {
        if (!fresh.has(key(q)) || order.has(key(q))) continue;
        order.set(key(q), order.get(key(cell))! + 1);
        queue.push(q);
      }
    }
  }
  return order;
}

/**
 * Tick when the last truck now standing in `at` was admitted, or null. `progress` grows from the entry on, and the
 * first tick of waiting is the tick when progress was complete.
 */
export function lastEntry(obs: Observation, at: Point): number | null {
  let last: number | null = null;
  for (const c of obs.cars) {
    if (!c.from || c.motorway || !samePoint(c.pos, at)) continue;
    const entered = obs.tick - c.progress - Math.max(0, c.waiting - 1);
    if (last === null || entered > last) last = entered;
  }
  return last;
}

export type TreeStage = 0 | 1 | 2; // sapling, crown, crown with fruit
export const treeStage = (ageTicks: number): TreeStage => Math.min(2, Math.max(0, Math.floor(ageTicks / WEEK_TICKS))) as TreeStage;

const sameCells = (a: Point[], b: Point[]): boolean => a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y);
const sameRoads = (a: Observation, b: Observation): boolean => sameCells(a.roads, b.roads) && a.edges.length === b.edges.length
  && a.edges.every((e, i) => samePoint(e.a, b.edges[i].a) && samePoint(e.b, b.edges[i].b))
  && a.houses.length === b.houses.length && a.buildings.length === b.buildings.length && sameMotorways(a, b);
function sameMotorways(a: Observation, b: Observation): boolean {
  const old = a.stage2?.motorways ?? [], now = b.stage2?.motorways ?? [];
  return old.length === now.length && old.every((m, i) => m.id === now[i].id);
}

/** What the observations alone do not tell: ages, passed trucks and what stood here before. */
export class RoadMemory {
  /** The road being laid: place of every new cell in the order, and the start in seconds of `env.time`. */
  laying: { order: Map<string, number>; start: number } | null = null;
  /** Removed roads that grow over. `links` are pairs of points. */
  soil: { cells: Point[]; links: [Point, Point][]; start: number }[] = [];
  /** Changes when the drawing of the ruts is out of date. */
  version = 0;
  ruts: { version: number; path: Path2D } | null = null; // made by the first drawing
  private passes = new Map<string, number>();
  private lastWeek = new Map<string, number>();
  private readonly rings = new Map<string, number>(); // tick when the roundabout was first seen
  private readonly entries = new Map<string, { tick: number; gap: number }>(); // of junctions with a light
  private last: Observation | null = null;

  /**
   * Call with every new observation, before drawing. The same observation again costs nothing.
   * `path` is the path of the build command that led here, if it is known.
   */
  update(obs: Observation, env: { time: number; calm: boolean }, path?: Point[]): void {
    const prev = this.last;
    if (obs === prev) return;
    this.last = obs;
    this.soil = this.soil.filter((s) => env.time - s.start < SOIL_SECONDS);
    const same = prev !== null && obs.tick >= prev.tick && obs.stage2?.map === prev.stage2?.map
      && prev.houses.every((h, i) => obs.houses[i]?.id === h.id && samePoint(obs.houses[i].pos, h.pos));
    if (!same) {
      for (const memory of [this.passes, this.lastWeek, this.rings, this.entries]) memory.clear();
      this.laying = null;
      this.soil = [];
      this.version++;
    }
    const changed = !same || !sameRoads(prev, obs);
    if (changed) this.version++;
    if (same && changed) this.compare(prev, obs, env, path);
    this.count(same ? prev : null, obs);
    this.watchLights(obs, changed);
    const rings = new Set<string>();
    for (const { at, item } of obs.stage2?.controls ?? []) {
      if (item !== "roundabout") continue;
      rings.add(key(at));
      if (!this.rings.has(key(at))) this.rings.set(key(at), obs.tick);
    }
    for (const name of this.rings.keys()) if (!rings.has(name)) this.rings.delete(name);
  }

  /** Cells with more than 20 trucks in this week or in the one before. */
  worn(): string[] {
    return [...new Set([...this.passes, ...this.lastWeek].filter(([, n]) => n > WORN_PASSES).map(([name]) => name))];
  }

  passesAt(cell: Point): number { return this.passes.get(key(cell)) ?? 0; }

  ringAge(at: Point, tick: number): number { return tick - (this.rings.get(key(at)) ?? tick); }

  /** Red while the light admits nobody. A tick before the newest observation counts as that observation. */
  lamp(at: Point, tick: number): "red" | "green" {
    const entry = this.entries.get(key(at));
    return entry && Math.max(tick, this.last?.tick ?? tick) - entry.tick < entry.gap ? "red" : "green";
  }

  /** A road is being laid or grows over. */
  busy(now: number): boolean {
    return this.soil.some((s) => now - s.start < SOIL_SECONDS)
      || (this.laying !== null && now - this.laying.start < this.laying.order.size * LAY_SECONDS);
  }

  /** New cells that do not show their road yet. */
  hidden(time: number): string[] {
    if (!this.laying) return [];
    const { order, start } = this.laying;
    return [...order].filter(([, place]) => time - start < place * LAY_SECONDS).map(([name]) => name);
  }

  private compare(prev: Observation, obs: Observation, env: { time: number; calm: boolean }, path?: Point[]): void {
    const live = obs.tick - prev.tick <= JUMP;
    const roads = new Set(obs.roads.map(key)), order = layingOrder(prev, obs, path);
    if (order.size > 0) this.laying = live && !env.calm ? { order, start: env.time } : null;
    else if (this.laying && [...this.laying.order.keys()].some((name) => !roads.has(name))) this.laying = null;
    const wet = new Set(obs.stage2?.water.map(key)), taken = new Set(roads);
    for (const p of [...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos])]) taken.add(key(p));
    const gone = prev.roads.filter((p) => !roads.has(key(p)));
    for (const p of gone) { this.passes.delete(key(p)); this.lastWeek.delete(key(p)); }
    const cells = live ? gone.filter((p) => !wet.has(key(p))) : [];
    if (cells.length > 0) {
      const bare = new Set(cells.map(key)), links: [Point, Point][] = [];
      for (const { a, b } of prev.edges) {
        const fromA = bare.has(key(a)), fromB = bare.has(key(b));
        if (fromA && fromB) links.push([a, b]);
        else if (fromA || fromB) links.push([fromA ? a : b, middle(a, b)]); // the other half may still be a road
      }
      this.soil.push({ cells, links, start: env.time });
    }
    // Soil under something new is gone.
    this.soil = this.soil.map((s) => ({
      ...s, cells: s.cells.filter((p) => !taken.has(key(p))), links: s.links.filter((link) => !link.some((p) => taken.has(key(p)))),
    })).filter((s) => s.cells.length > 0);
  }

  private count(prev: Observation | null, obs: Observation): void {
    if (!prev) return;
    if (obs.week !== prev.week) {
      this.lastWeek = obs.week === prev.week + 1 ? this.passes : new Map();
      this.passes = new Map();
      this.version++;
    }
    const before = new Map(prev.cars.map((c) => [c.id, c]));
    const objects = new Set([...obs.houses, ...obs.buildings].map((o) => key(o.pos)));
    for (const car of obs.cars) {
      const old = before.get(car.id), name = key(car.pos);
      if (!old || !car.from || samePoint(old.pos, car.pos) || objects.has(name)) continue;
      const passes = (this.passes.get(name) ?? 0) + 1;
      this.passes.set(name, passes);
      if (passes === WORN_PASSES + 1) this.version++;
    }
  }

  /** The gap comes from the edges, the last entry from the trucks. Nothing else of the core is needed. */
  private watchLights(obs: Observation, changed: boolean): void {
    const lights = (obs.stage2?.controls ?? []).filter((c) => c.item === "light");
    for (const name of this.entries.keys()) if (!lights.some((c) => key(c.at) === name)) this.entries.delete(name);
    const missing = lights.some((c) => !this.entries.has(key(c.at)));
    if (changed || missing) {
      const graph = new RoadGraph(obs), houses = new Set(obs.houses.map((h) => key(h.pos)));
      for (const { at } of lights) {
        const gap = junctionEdges(obs, graph, houses, at) > 3 ? LIGHT_GAP_BUSY : LIGHT_GAP;
        this.entries.set(key(at), { tick: this.entries.get(key(at))?.tick ?? -STUCK_LIMIT, gap });
      }
    }
    for (const { at } of lights) {
      const entered = lastEntry(obs, at), entry = this.entries.get(key(at))!;
      if (entered !== null && entered > entry.tick) entry.tick = entered;
    }
  }
}

// ---- Drawing ----
/** Layer ground (cached), after the roads. Everything here depends only on the map. */
export function drawRoadDetails(ctx: Ctx, obs: Observation, _env: Env): void {
  ctx.save();
  const graph = new RoadGraph(obs);
  drawPillars(ctx, obs);
  for (const bridge of obs.stage2?.bridges ?? []) drawPosts(ctx, bridgeSpan(obs, bridge));
  ctx.beginPath();
  for (const { x, y, dx, dy } of stopLines(obs, graph)) { // the lane is on the right-hand side of the direction of travel
    ctx.moveTo(x - dy * 0.045, y + dx * 0.045);
    ctx.lineTo(x - dy * 0.27, y + dx * 0.27);
  }
  ctx.strokeStyle = "rgba(255,243,217,.72)";
  ctx.lineWidth = 0.055;
  ctx.stroke();
  for (const end of deadEnds(obs, graph)) drawBarrier(ctx, end.at, end.away);
  ctx.restore();
}

function drawPillars(ctx: Ctx, obs: Observation): void {
  for (const { x, y, wet } of pillarPlaces(obs)) {
    if (wet) {
      ctx.beginPath();
      ctx.arc(x, y, PILLAR_R + 0.055, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,236,200,.7)";
      ctx.lineWidth = 0.05;
      ctx.stroke();
    } else disc(ctx, { x: x + 0.05, y: y + 0.08 }, PILLAR_R, shadeColor(0.45));
    disc(ctx, { x, y }, PILLAR_R, DECK_EDGE);
    disc(ctx, { x: x - 0.014, y: y - 0.018 }, PILLAR_R - 0.024, DECK_LIT);
  }
}

/** The posts at the four ends of a bridge. Their lamps shine in the evening. */
function drawPosts(ctx: Ctx, span: Span): void {
  for (const p of lampPlaces(span)) {
    disc(ctx, { x: p.x + 0.06, y: p.y + 0.04 }, 0.08, shadeColor(0.42));
    disc(ctx, p, 0.08, WOOD_DARK);
    disc(ctx, { x: p.x - 0.012, y: p.y - 0.012 }, 0.05, "#ffe2b0");
  }
}

function drawBarrier(ctx: Ctx, at: Point, away: Point): void {
  ctx.save();
  ctx.transform(away.x, away.y, -away.y, away.x, at.x + away.x * 0.13, at.y + away.y * 0.13);
  box(ctx, { x: -0.04, y: -0.29, w: 0.14, h: 0.62 }, 0.03, shadeColor(0.4));
  box(ctx, { x: -0.07, y: -0.32, w: 0.14, h: 0.64 }, 0.035, WOOD_DARK);
  box(ctx, { x: -0.048, y: -0.298, w: 0.096, h: 0.596 }, 0.018, "#e8552f");
  for (const y of [-0.19, 0.09]) box(ctx, { x: -0.048, y, w: 0.096, h: 0.1 }, 0, CREAM);
  ctx.restore();
}

const clipCells = (cells: string[], links: Iterable<Point>): Path2D => {
  const path = new Path2D();
  for (const name of cells) { const [x, y] = name.split(",").map(Number); path.rect(x - 0.5, y - 0.5, 1, 1.14); } // with the shadow of a bridge
  for (const { x, y } of links) { path.moveTo(x + 0.34, y); path.arc(x, y, 0.34, 0, Math.PI * 2); } // diagonal links leave the squares
  return path;
};

/**
 * Layer belowCars, right after the ground. Shows the old ground in cells whose road is not laid yet.
 * `before` lists the cached layers from before the change, bottom first: the land and a copy of the old ground.
 * They have the size and the projection of this canvas.
 */
export function coverNewRoads(ctx: Ctx, obs: Observation, env: Env, memory: RoadMemory, before: CanvasImageSource[]): void {
  const hidden = env.calm ? [] : memory.hidden(clockOf(env));
  if (hidden.length === 0) return;
  const cells = new Set(hidden);
  const diagonal = obs.edges.filter(({ a, b }) => a.x !== b.x && a.y !== b.y && (cells.has(key(a)) || cells.has(key(b)))).map(({ a, b }) => middle(a, b));
  ctx.save();
  ctx.clip(clipCells(hidden, diagonal));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (const image of before) ctx.drawImage(image, 0, 0);
  ctx.restore();
}

/**
 * Layer belowCars, after coverNewRoads: loose soil, ruts, roundabout trees and the light of the bridge lamps.
 * `growing` holds names like "roundabout 5,5", as `Effects.growing` gives them. Those are left to draw.ts.
 */
export function drawRoadMarks(ctx: Ctx, obs: Observation, env: Env, memory: RoadMemory, growing: ReadonlySet<string> = new Set()): void {
  ctx.save();
  for (const s of memory.soil) drawSoil(ctx, s, clamp01((clockOf(env) - s.start) / SOIL_SECONDS), env.calm);
  if (memory.ruts?.version !== memory.version) memory.ruts = { version: memory.version, path: rutPath(obs, memory.worn()) };
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(40,28,46,.42)";
  ctx.lineWidth = 0.075;
  ctx.stroke(memory.ruts.path);
  for (const { at, item } of obs.stage2?.controls ?? []) {
    if (item === "roundabout" && !growing.has(`roundabout ${key(at)}`)) drawRingTree(ctx, at, treeStage(memory.ringAge(at, obs.tick)));
  }
  const evening = clamp01((env.weekPart - 0.75) / 0.02);
  if (evening > 0 && obs.stage2) drawLampLight(ctx, obs, evening);
  ctx.restore();
}

function drawSoil(ctx: Ctx, { cells, links }: RoadMemory["soil"][number], part: number, calm: boolean): void {
  if (part >= 1) return;
  const path = new Path2D();
  for (const [a, b] of links) { path.moveTo(a.x, a.y); path.lineTo(b.x, b.y); }
  for (const p of cells) { path.moveTo(p.x, p.y); path.lineTo(p.x, p.y + 0.001); }
  const width = calm ? 0.5 : 0.5 * (1 - part * 0.55);
  ctx.save();
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.globalAlpha = 1 - part ** 2;
  ctx.strokeStyle = "#b87a52";
  ctx.lineWidth = width;
  ctx.stroke(path);
  const clods = (color: string, r: number, from: number, to: number): void => {
    ctx.beginPath();
    for (const { x, y } of cells) for (let i = from; i < to; i++) {
      const cx = x + (noise(`soil/${x}/${y}/${i}/x`) - 0.5) * 0.4, cy = y + (noise(`soil/${x}/${y}/${i}/y`) - 0.5) * 0.4;
      ctx.moveTo(cx + r, cy);
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
    }
    ctx.fillStyle = color;
    ctx.fill();
  };
  clods("#8a5238", 0.035, 0, 5);
  clods("#dba27a", 0.026, 5, 9);
  if (part > 0.3) clods("#a6c052", 0.055 * clamp01((part - 0.3) / 0.4), 9, 15); // young grass
  ctx.restore();
}

/** One rut on each lane axis, along the same curves as the road. */
function rutPath(obs: Observation, worn: string[]): Path2D {
  const path = new Path2D(), graph = new RoadGraph(obs), steps = 6;
  for (const name of worn) {
    const [x, y] = name.split(",").map(Number), cell = { x, y }, links = graph.neighbours(cell);
    const curved = links.length === 2 && graph.through(cell, links[0]) !== null;
    for (const side of [-LANE, LANE]) {
      if (curved) {
        const a = middle(cell, links[0]), b = middle(cell, links[1]);
        for (let i = 0; i <= steps; i++) {
          const p = curveAt(a, cell, b, i / steps);
          if (i === 0) path.moveTo(p.x - p.dy * side, p.y + p.dx * side); else path.lineTo(p.x - p.dy * side, p.y + p.dx * side);
        }
        continue;
      }
      for (const to of links) { // the middle of a junction stays clean
        const length = Math.hypot(to.x - x, to.y - y), dx = (to.x - x) / length, dy = (to.y - y) / length;
        const inner = links.length > 2 ? 0.3 : 0;
        path.moveTo(x + dx * inner - dy * side, y + dy * inner + dx * side);
        path.lineTo(x + dx * length / 2 - dy * side, y + dy * length / 2 + dx * side);
      }
    }
  }
  return path;
}

/** On the island of the cached roundabout. */
function drawRingTree(ctx: Ctx, at: Point, stage: TreeStage): void {
  if (stage === 0) {
    disc(ctx, at, 0.13, "#b87a52"); // fresh soil
    for (const turn of [-2.4, -0.6, 1.1]) {
      ctx.beginPath();
      ctx.ellipse(at.x + Math.cos(turn) * 0.065, at.y + Math.sin(turn) * 0.065, 0.075, 0.036, turn, 0, Math.PI * 2);
      ctx.fillStyle = "#a6c052";
      ctx.fill();
    }
    return;
  }
  tree(ctx, at.x, at.y, stage === 1 ? 0.2 : 0.26, "grid", 0.4, stage === 1 ? 0 : 5);
}

function drawLampLight(ctx: Ctx, obs: Observation, strength: number): void {
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 0.5);
  light.addColorStop(0, "rgba(255,206,110,.75)");
  light.addColorStop(0.35, "rgba(255,190,90,.34)");
  light.addColorStop(1, "rgba(255,180,80,0)");
  ctx.save();
  ctx.globalAlpha = strength;
  for (const bridge of obs.stage2!.bridges) for (const { x, y } of lampPlaces(bridgeSpan(obs, bridge))) {
    ctx.translate(x, y);
    ctx.fillStyle = light;
    ctx.fillRect(-0.5, -0.5, 1, 1);
    disc(ctx, { x: 0, y: 0 }, 0.045, "#fff6cf");
    ctx.translate(-x, -y);
  }
  ctx.restore();
}

/** Layer aboveCars, on the posts of the cached lights. Red on top, green at the bottom, one lamp lit. `growing` as above. */
export function drawTrafficLamps(ctx: Ctx, obs: Observation, env: Env, memory: RoadMemory, growing: ReadonlySet<string> = new Set()): void {
  for (const { at, item } of obs.stage2?.controls ?? []) {
    if (item !== "light" || growing.has(`light ${key(at)}`)) continue;
    const x = at.x + 0.42, y = at.y - 0.42; // the place in draw.ts
    const red = memory.lamp(at, env.tick) === "red";
    ["#63303a", "#63502e", "#2c5648"].forEach((color, i) => disc(ctx, { x, y: y + (i - 1) * 0.165 }, 0.066, color));
    const lit = { x, y: y + (red ? -0.165 : 0.165) };
    disc(ctx, lit, 0.105, red ? "rgba(255,107,87,.35)" : "rgba(95,227,138,.35)");
    disc(ctx, lit, 0.074, red ? "#ff6a4a" : "#58e08a");
  }
}
