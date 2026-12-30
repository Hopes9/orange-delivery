// Shapes and car positions in cell units. Cell centres are integers, y grows down. No DOM.
import { CIRCLE_PIN_LIMIT, DIAGONAL_EXTRA_TICKS, MOTORWAY_TICKS_PER_CELL, PIN_LIMIT, TICKS_PER_CELL } from "../src/types.ts";
import type { Building, Car, Motorway, Observation, Point } from "../src/types.ts";

export interface Pose { x: number; y: number; angle: number | null }
export interface Box { x: number; y: number; w: number; h: number } // x, y is the top left corner

export const LANE = 0.155; // distance from the road axis to the lane axis
export const TRUCK = { length: 0.58, width: 0.278 }; // two trucks side by side fit into the two lanes
export const ROUNDABOUT_LANE = 0.5; // distance from the roundabout centre to a car
const BOW = 0.05; // a calm curve: how far a motorway bends, as a share of its length

export const samePoint = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y;
export const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// ---- Roads ----
/** Neighbours of every connected cell, and the cells whose road is drawn as one curve. */
export class RoadGraph {
  readonly links = new Map<string, Point[]>();
  private readonly fixed = new Set<string>(); // cells whose centre is always on the road

  constructor(obs: Observation) {
    for (const { a, b } of obs.edges) { this.link(a, b); this.link(b, a); }
    for (const o of [...obs.houses, ...obs.buildings]) this.fixed.add(key(o.pos));
    for (const m of obs.stage2?.motorways ?? []) { this.fixed.add(key(m.from)); this.fixed.add(key(m.to)); }
  }

  neighbours(cell: Point): Point[] { return this.links.get(key(cell)) ?? []; }

  /** The other neighbour if the road bends smoothly through `cell`, null if it goes through the centre. */
  through(cell: Point, side: Point): Point | null {
    const all = this.neighbours(cell);
    if (all.length !== 2 || this.fixed.has(key(cell))) return null;
    return samePoint(all[0], side) ? all[1] : samePoint(all[1], side) ? all[0] : null;
  }

  private link(a: Point, b: Point): void {
    const list = this.links.get(key(a));
    if (list) list.push(b); else this.links.set(key(a), [b]);
  }
}
export const key = (p: Point): string => `${p.x},${p.y}`;

/** Point and direction on a quadratic curve. */
export function onCurve(a: Point, c: Point, b: Point, u: number): { x: number; y: number; dx: number; dy: number } {
  const v = 1 - u;
  return {
    x: v * v * a.x + 2 * u * v * c.x + u * u * b.x,
    y: v * v * a.y + 2 * u * v * c.y + u * u * b.y,
    dx: v * (c.x - a.x) + u * (b.x - c.x),
    dy: v * (c.y - a.y) + u * (b.y - c.y),
  };
}

/** Moves a point into the right-hand lane. The right-hand side of (dx, dy) is (-dy, dx). */
function inLane({ x, y, dx, dy }: { x: number; y: number; dx: number; dy: number }): Pose {
  const length = Math.hypot(dx, dy) || 1;
  return { x: x - dy / length * LANE, y: y + dx / length * LANE, angle: Math.atan2(dy, dx) };
}

/** Control point of the curve of a motorway. It bends to the side that stays on the map. */
export function motorwayControl(from: Point, to: Point, width: number, height: number): Point {
  const mid = middle(from, to);
  const side = (sign: number): Point =>
    ({ x: mid.x + (to.y - from.y) * BOW * sign, y: mid.y - (to.x - from.x) * BOW * sign });
  const first = side(1);
  return first.x >= 0 && first.y >= 0 && first.x <= width - 1 && first.y <= height - 1 ? first : side(-1);
}

export function distanceToMotorway(p: Point, { from, to }: Motorway, control: Point): number {
  let best = Infinity;
  for (let i = 0; i <= 40; i++) {
    const q = onCurve(from, control, to, i / 40);
    best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y));
  }
  return best;
}

/** Where the number of a motorway stands: the spot near its middle with the most room to the `objects`. */
export function motorwayBadge({ from, to }: Motorway, control: Point, objects: Point[]): Point {
  let best: Point = middle(middle(from, to), control), room = -1;
  for (const u of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74]) {
    const { x, y } = onCurve(from, control, to, u);
    const free = Math.min(1.3, ...objects.map((o) => Math.hypot(o.x - x, o.y - y))); // more than 1.3 is no better
    if (free > room + 0.01) { best = { x, y }; room = free; }
  }
  return best;
}

/** Position of a car at one tick, without smoothing. `motorways` are those of the same tick. */
export function carPose(car: Car, graph: RoadGraph, { width, height, motorways }: { width: number; height: number; motorways: Motorway[] }): Pose {
  const { pos, from, progress, motorway } = car;
  if (motorway) {
    const m = motorways.find(({ id }) => id === motorway.id)!;
    return inLane(onCurve(pos, motorwayControl(m.from, m.to, width, height), motorway.to, progress / m.ticks));
  }
  if (!from) return { x: pos.x, y: pos.y, angle: null }; // in its house
  if (Math.max(Math.abs(from.x - pos.x), Math.abs(from.y - pos.y)) > 1) {
    // It left a motorway and stands at the exit. The motorway itself may be removed by now.
    const m = motorways.find((m) => samePoint(m.from, from) && samePoint(m.to, pos)) ?? { from: pos, to: from };
    return inLane(onCurve(from, motorwayControl(m.from, m.to, width, height), pos, 1));
  }
  const diagonal = from.x !== pos.x && from.y !== pos.y;
  const t = Math.min(1, Math.max(0, progress / (TICKS_PER_CELL + (diagonal ? DIAGONAL_EXTRA_TICKS : 0))));
  const mid = middle(from, pos);
  // First half: from the centre of `from` to the shared border. Second half: on to the centre of `pos`.
  const cell = t < 0.5 ? from : pos;
  const other = graph.through(cell, t < 0.5 ? pos : from);
  if (!other) {
    return inLane({ x: from.x + (pos.x - from.x) * t, y: from.y + (pos.y - from.y) * t, dx: pos.x - from.x, dy: pos.y - from.y });
  }
  const far = middle(cell, other);
  return inLane(t < 0.5 ? onCurve(far, cell, mid, 0.5 + t) : onCurve(mid, cell, far, t - 0.5));
}

// ---- Queues ----
/**
 * A truck is drawn this part of a cell behind its place in the core. The core lets one truck per side wait in the
 * same junction cell, all of them at its centre. Half a cell earlier each one stands on its own arm, at a stop line.
 */
const LAG = 0.5;
export const isFar = (a: Point, b: Point): boolean => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) > 1; // joined by a motorway
const cellTicks = (from: Point, to: Point): number => TICKS_PER_CELL + (from.x !== to.x && from.y !== to.y ? DIAGONAL_EXTRA_TICKS : 0);

/** A car as it is drawn, and the cell it came from before `car.from`, null if not known. */
export interface TrailCar { car: Car; before: Point | null }

/** Remembers one more cell for every car, because the lag can reach back into it. */
export class Trails {
  private readonly known = new WeakMap<Observation, Map<number, TrailCar>>();
  private last: Observation | null = null;

  /** Takes observations in order. After a gap the older cells are unknown until the cars move on. */
  see(obs: Observation): Map<number, TrailCar> {
    const ready = this.known.get(obs);
    if (ready) return ready;
    const { last } = this, passed = last ? obs.tick - last.tick : -1;
    const trail = passed === 0 || passed === 1 ? this.known.get(last!)! : null;
    const cars = new Map(trail ? last!.cars.map((c) => [c.id, c]) : []);
    const now = new Map(obs.cars.map((car): [number, TrailCar] => [car.id, follow(car, passed, cars.get(car.id), trail?.get(car.id))]));
    this.known.set(obs, now);
    this.last = obs;
    return now;
  }
}

function follow(car: Car, passed: number, old?: Car, shown?: TrailCar): TrailCar {
  const { pos, from } = car;
  if (!old || !shown) return { car, before: null };
  if (from) {
    const stays = old.from && samePoint(old.pos, pos) && samePoint(old.from, from);
    return { car, before: stays ? shown.before : samePoint(old.pos, from) ? old.from : null };
  }
  // The core puts a car into its house at once. It is drawn driving in for the ticks of that cell.
  if (old.from && old.status === "toHome" && !samePoint(old.pos, pos) && !isFar(old.pos, pos)) {
    return { car: { ...car, from: old.pos, progress: 0, motorway: null }, before: old.from };
  }
  const driving = !old.from && shown.car.from, progress = shown.car.progress + passed;
  if (driving && progress < cellTicks(driving, pos)) return { car: { ...car, from: driving, progress }, before: shown.before };
  return { car, before: null };
}

/** Position of a car at one tick with the lag. It has no lag at houses and markets, where `isObject` is true. */
export function queuePose({ car, before }: TrailCar, graph: RoadGraph, roads: Parameters<typeof carPose>[2], isObject: (p: Point) => boolean): Pose {
  const { pos, from, progress } = car;
  if (!from) return carPose(car, graph, roads);
  /** `left` cells before the exit of the motorway from `a` to `b`. */
  const nearExit = (a: Point, b: Point, left: number): Pose | null => {
    const m = roads.motorways.find((m) => (samePoint(m.from, a) && samePoint(m.to, b)) || (samePoint(m.from, b) && samePoint(m.to, a)));
    if (!m) return null;
    return carPose({ ...car, pos: a, motorway: { id: m.id, to: b }, progress: m.ticks - left * MOTORWAY_TICKS_PER_CELL }, graph, roads);
  };
  if (car.motorway) {
    const driven = progress / MOTORWAY_TICKS_PER_CELL - LAG; // in cells
    if (driven >= 0) return carPose({ ...car, progress: driven * MOTORWAY_TICKS_PER_CELL }, graph, roads);
    return carPose({ ...car, motorway: null, progress: (1 + driven) * cellTicks(from, pos) }, graph, roads);
  }
  if (isFar(from, pos)) return nearExit(from, pos, LAG) ?? carPose(car, graph, roads);
  const ticks = cellTicks(from, pos), part = Math.min(1, progress / ticks);
  const start = isObject(from) ? 0 : LAG, end = isObject(pos) ? 0 : LAG;
  const at = part - start * (1 - part) - end * part; // cells from the centre of `from`
  if (at >= 0) return carPose({ ...car, progress: at * ticks }, graph, roads);
  const dx = pos.x - from.x, dy = pos.y - from.y;
  const behind = before ?? graph.neighbours(from).filter((p) => !samePoint(p, pos)) // not known: the road that comes from behind
    .sort((a, b) => (a.x - from.x) * dx + (a.y - from.y) * dy - (b.x - from.x) * dx - (b.y - from.y) * dy)[0];
  if (behind && isFar(behind, from)) { const pose = nearExit(behind, from, -at); if (pose) return pose; }
  else if (behind) return carPose({ ...car, pos: from, from: behind, progress: (1 + at) * cellTicks(behind, from) }, graph, roads);
  return carPose({ ...car, progress: 0 }, graph, roads);
}

/** The corners of a truck. */
function corners({ x, y, angle }: Pose): Point[] {
  const c = Math.cos(angle ?? 0), s = Math.sin(angle ?? 0), l = TRUCK.length / 2, w = TRUCK.width / 2;
  return [[l, w], [l, -w], [-l, -w], [-l, w]].map(([a, b]) => ({ x: x + a * c - b * s, y: y + a * s + b * c }));
}

/** How deep two trucks lie in each other, 0 if they do not touch. */
export function truckOverlap(a: Pose, b: Pose): number {
  const p = corners(a), q = corners(b);
  let depth = Infinity;
  for (const angle of [a.angle ?? 0, (a.angle ?? 0) + Math.PI / 2, b.angle ?? 0, (b.angle ?? 0) + Math.PI / 2]) {
    const c = Math.cos(angle), s = Math.sin(angle), span = (list: Point[]) => list.map((o) => o.x * c + o.y * s);
    const u = span(p), v = span(q);
    depth = Math.min(depth, Math.min(Math.max(...u), Math.max(...v)) - Math.max(Math.min(...u), Math.min(...v)));
  }
  return Math.max(0, depth);
}

const U_TURN = 2.9; // a turn this close to half a circle goes to the left, across the other lane

/** The turn from angle `a` to angle `b`, the short way. */
function turn(a: number, b: number): number {
  const full = Math.PI * 2, d = ((b - a) % full + full) % full; // 0 to a full circle, clockwise on the screen
  return d > U_TURN ? d - full : d;
}

/**
 * Average over a window of 3 ticks that ends between the last two samples. This rounds corners at junctions
 * and makes a truck swing around at a market. `poses` holds 4 consecutive ticks, oldest first; `t` is the part
 * of the last tick already shown.
 */
export function smoothPose(poses: Pose[], t: number): Pose {
  const last = poses[3];
  for (let i = 1; i < 4; i++) { // the car was moved home, so there is no path to follow
    if (Math.hypot(poses[i].x - poses[i - 1].x, poses[i].y - poses[i - 1].y) > 1.6) return last;
  }
  const weights = [1 - t, 1, 1, t];
  let x = 0, y = 0, sum = 0, total = 0;
  let angle: number | null = null; // without jumps at half a circle
  poses.forEach((p, i) => {
    x += p.x * weights[i] / 3;
    y += p.y * weights[i] / 3;
    if (p.angle === null) return;
    angle = angle === null ? p.angle : angle + turn(angle, p.angle);
    sum += angle * weights[i];
    total += weights[i];
  });
  return { x, y, angle: total > 0.001 ? sum / total : last.angle };
}

/** Pushes a car off the central island. The right-hand lane makes it pass counter-clockwise. */
export function aroundIsland(pose: Pose, center: Point): Pose {
  const dx = pose.x - center.x, dy = pose.y - center.y, r = Math.hypot(dx, dy);
  if (r === 0 || r >= ROUNDABOUT_LANE) return pose;
  const weight = 1 - r / ROUNDABOUT_LANE; // 0 on the ring, so the car turns gradually
  const angle = pose.angle ?? 0;
  const c = Math.cos(angle) * (1 - weight) + dy / r * weight, s = Math.sin(angle) * (1 - weight) - dx / r * weight;
  return { x: center.x + dx / r * ROUNDABOUT_LANE, y: center.y + dy / r * ROUNDABOUT_LANE, angle: Math.atan2(s, c) };
}

// ---- Water ----
/**
 * Closed outlines of the water, as corner points of unit steps. Water at the border of the grid
 * continues `pad` cells outside it.
 */
export function waterOutlines(water: Point[], width: number, height: number, pad = 2): Point[][] {
  const wet = new Set(water.map(key));
  const clamp = (v: number, max: number): number => Math.min(max, Math.max(0, v));
  const at = (x: number, y: number): boolean => x >= -pad && y >= -pad && x < width + pad && y < height + pad
    && wet.has(`${clamp(x, width - 1)},${clamp(y, height - 1)}`);
  const steps = new Map<string, Point[]>(); // corner -> next corners, clockwise around the water
  const add = (x1: number, y1: number, x2: number, y2: number): void => {
    const list = steps.get(`${x1},${y1}`);
    if (list) list.push({ x: x2, y: y2 }); else steps.set(`${x1},${y1}`, [{ x: x2, y: y2 }]);
  };
  for (let y = -pad; y < height + pad; y++) {
    for (let x = -pad; x < width + pad; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) add(x, y, x + 1, y);
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!at(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  const outlines: Point[][] = [];
  for (const start of steps.keys()) {
    while (steps.get(start)!.length > 0) {
      const outline: Point[] = [];
      let corner = start;
      do {
        const next = steps.get(corner)!.pop()!;
        outline.push({ x: next.x - 0.5, y: next.y - 0.5 });
        corner = key(next);
      } while (corner !== start);
      outlines.push(outline);
    }
  }
  return outlines;
}

const SHORE_CLEARANCE = 0.27; // distance from a cell centre to the shore before the last passes

/**
 * Smooths an outline of unit steps. Every point is pulled to the middle of its neighbours and kept out of a
 * circle around each cell centre. Points are dense enough that no side can cut through a circle, so no cell
 * centre changes sides. The last passes use smaller circles, which removes the kinks where the shore touches them.
 */
export function smoothOutline(outline: Point[], passes = 240): Point[] {
  let points = outline.flatMap((p, i) => {
    const next = outline[(i + 1) % outline.length];
    return [0, 0.25, 0.5, 0.75].map((u) => ({ x: p.x + (next.x - p.x) * u, y: p.y + (next.y - p.y) * u }));
  });
  for (let pass = 0; pass < passes + 80; pass++) {
    const clearance = pass < passes ? SHORE_CLEARANCE : 0.2;
    points = points.map((p, i) => {
      const mid = middle(points[(i || points.length) - 1], points[(i + 1) % points.length]);
      const x = (p.x + mid.x) / 2, y = (p.y + mid.y) / 2;
      const cx = Math.round(x), cy = Math.round(y), r = Math.hypot(x - cx, y - cy);
      if (r >= clearance || r === 0) return { x, y };
      return { x: cx + (x - cx) / r * clearance, y: cy + (y - cy) / r * clearance };
    });
  }
  return points;
}

// ---- Buildings ----
export function lotBox({ cells, pos }: Building): Box {
  const all = cells?.length ? cells : [pos];
  const xs = all.map((c) => c.x), ys = all.map((c) => c.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x: x - 0.5, y: y - 0.5, w: Math.max(...xs) - x + 1, h: Math.max(...ys) - y + 1 };
}

/** The colored block. On a large lot it stands at the end away from the entrance. */
export function blockBox(building: Building): Box {
  const lot = lotBox(building);
  if (lot.w * lot.h === 1) return { x: lot.x + 0.1, y: lot.y + 0.1, w: 0.8, h: 0.8 };
  const round = building.kind === "circle";
  const long = round ? 1.76 : 1.86, wide = round ? 1.76 : 1.8, gap = round ? 0.12 : 0.1;
  if (lot.w >= lot.h) {
    const atEnd = building.pos.x + 0.5 - lot.x <= lot.w / 2;
    return { x: atEnd ? lot.x + lot.w - gap - long : lot.x + gap, y: lot.y + (lot.h - wide) / 2, w: long, h: wide };
  }
  const atEnd = building.pos.y + 0.5 - lot.y <= lot.h / 2;
  return { x: lot.x + (lot.w - wide) / 2, y: atEnd ? lot.y + lot.h - gap - long : lot.y + gap, w: wide, h: long };
}

export const pinLimit = (b: Building): number => (b.kind === "circle" ? CIRCLE_PIN_LIMIT : PIN_LIMIT);

/** Where the color mark and the pins stand on the block, and their radius. */
export function pinSlots(b: Building, depth: number): { mark: Point; pins: Point[]; r: number } {
  const block = blockBox(b);
  const w = block.w - depth, h = block.h - depth, x = block.x + w / 2, y = block.y + h / 2;
  if (b.kind === "circle") {
    const ring = w * 0.38;
    const pins = Array.from({ length: CIRCLE_PIN_LIMIT }, (_, i) => {
      const angle = (i / CIRCLE_PIN_LIMIT) * Math.PI * 2 - Math.PI / 2;
      return { x: x + Math.cos(angle) * ring, y: y + Math.sin(angle) * ring };
    });
    return { mark: { x, y }, pins, r: w * 0.1 };
  }
  const dx = w * 0.295; // the mark on the awning above 2 rows of 3 plates
  const pins = Array.from({ length: PIN_LIMIT }, (_, i) => ({ x: x + (i % 3 - 1) * dx, y: y + h * (i < 3 ? 0.12 : 0.366) }));
  return { mark: { x, y: y - h * 0.25 }, pins, r: Math.min(w, h) * 0.108 };
}
