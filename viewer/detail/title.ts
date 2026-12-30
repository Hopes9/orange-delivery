// The first screen: the name of the game is a map. Its letters are roads, trucks bring oranges from the farms through the word to a market.
// The picture is painted once for a size of the window, only the trucks on the long road move.
import type { Building, Color, House, Observation, Point } from "../../src/types.ts";
import { disc, drawLots, drawObjects, drawOrder, drawTrucks, drawYards, ROAD_WIDTH, strokeRoads } from "../draw.ts";
import type { PlacedCar } from "../draw.ts";
import { blockBox, LANE, pinSlots, RoadGraph } from "../geometry.ts";
import { makeEnv } from "../life.ts";
import type { Env } from "../life.ts";
import { calm } from "../motion.ts";
import { drawLand } from "../terrain.ts";
import { setLine } from "./letters.ts";
import { cast, HOURS, ROAD, ROAD_LIT, shadows, VERGE } from "./look.ts";
import { drawBushes, drawFields } from "./nature.ts";
import { beamGradient } from "./weather.ts";

const WEIGHT = 0.66, SPEED = 1.5; // width of a road and cells per second
const COLORS: readonly Color[] = ["red", "yellow", "blue", "green", "purple"];
type Word = [text: string, scale: number, high: number, middle: number, top: number, gap: number]; // `scale` across, `high` down
interface Way { points: Point[]; lengths: number[]; total: number }
/** A way that starts and ends out of sight or in a building is driven again after a pause. A closed one is a round in a letter. */
interface Route { way: Way; closed: boolean; color: Color; loaded: boolean; start: number }
interface Scene {
  cell: number; x: number; y: number; // CSS pixels
  roads: Path2D; taken: Point[]; obs: Observation;
  routes: Route[];
}

const truck = (id: number, color: Color, x: number, y: number, angle: number, bend: number, loaded: boolean): PlacedCar => ({
  id, color, pose: { x, y, angle }, loaded, lit: true, braking: false, height: 0, jam: 0, bend, fade: 1,
  look: { slide: 0, signal: 0, blink: false, flash: 0, golden: false }, flagged: false, veteran: false,
});

/** The strokes of letters that trucks drive, in the units of letters.ts. Closed ones have the same first and last point. */
const STROKES: Partial<Record<string, [number, number][]>> = {
  П: [[0, 10], [0, 0], [6.8, 0], [6.8, 10]], Е: [[5.8, 0], [0, 0], [0, 10], [5.8, 10]], Н: [[0, 0], [0, 10]], Л: [[7, 10], [7, 0], [2, 0], [2, 7]], Ы: [[8.9, 0], [8.9, 10]],
  О: [[2.9, 0], [4.5, 0], [6.7, 0.7], [7.4, 2.9], [7.4, 7.1], [6.7, 9.3], [4.5, 10], [2.9, 10], [0.7, 9.3], [0, 7.1], [0, 2.9], [0.7, 0.7], [2.9, 0]],
};
/** The bowl of Р from the foot around and back, and С from its upper end to the lower one. */
const BOWL: [number, number][] = [[0, 10], [0, 0], [3.4, 0], [5.6, 0.8], [6.4, 2.95], [5.6, 5.1], [3.4, 5.9], [0, 5.9], [0, 10]];
const HOOK: [number, number][] = [[7, 3], [6.3, 0.8], [4.2, 0], [2.9, 0], [0.7, 0.7], [0, 2.9], [0, 7.1], [0.7, 9.3], [2.9, 10], [4.2, 10], [6.3, 9.2], [7, 7]];

/**
 * The lane beside a line, on the right-hand side, with round corners. `back`: at the end the truck turns around and drives back
 * on the other side, which closes the way.
 */
function lane(line: Point[], closed: boolean, back: boolean): Way {
  const dense: Point[] = [], step = 0.04;
  const add = (a: Point, b: Point): void => { const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step); for (let i = 0; i < n; i++) dense.push({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n }); };
  const clean = line.filter((p, i) => i === 0 || Math.hypot(p.x - line[i - 1].x, p.y - line[i - 1].y) > 1e-6);
  const beside = (all: Point[], round: boolean): Point[] => all.map((p, i) => { // corners stay at the same distance from both sides
    const before = all[i - 1] ?? (round ? all[all.length - 2] : null), after = all[i + 1] ?? (round ? all[1] : null);
    const [a, b] = [before && [p.x - before.x, p.y - before.y], after && [after.x - p.x, after.y - p.y]].map((d) => { const l = d && Math.hypot(d[0], d[1]); return d && l ? [d[0] / l, d[1] / l] : null; });
    const [dx, dy] = a ?? b!, [ex, ey] = b ?? a!, open = Math.max(0.35, 1 + dx * ex + dy * ey);
    return { x: p.x - (dy + ey) / open * LANE, y: p.y + (dx + ex) / open * LANE };
  });
  const track = beside(clean, closed);
  if (back) {
    const home = beside([...clean].reverse(), false);
    for (const [end, next] of [[track, home], [home, track]]) { // half a circle to the left around the end of the stroke
      for (let i = 1; i < end.length; i++) add(end[i - 1], end[i]);
      const p = end[end.length - 1], q = next[0], c = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, from = Math.atan2(p.y - c.y, p.x - c.x);
      for (let i = 0; i < 12; i++) dense.push({ x: c.x + Math.cos(from - Math.PI * i / 12) * LANE, y: c.y + Math.sin(from - Math.PI * i / 12) * LANE });
    }
  } else { for (let i = 1; i < track.length; i++) add(track[i - 1], track[i]); if (!closed) dense.push(track[track.length - 1]); }
  const loop = closed || back, n = dense.length, reach = 5, at = (i: number): Point => dense[loop ? (i + n) % n : Math.min(n - 1, Math.max(0, i))];
  const points = dense.map((_, i) => { let x = 0, y = 0; for (let k = -reach; k <= reach; k++) { x += at(i + k).x; y += at(i + k).y; } return { x: x / (reach * 2 + 1), y: y / (reach * 2 + 1) }; });
  if (loop) points.push(points[0]);
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  return { points, lengths, total: lengths.reduce((a, b) => a + b, 0) };
}

/** Point and direction at a distance along a way. */
function along({ points, lengths, total }: Way, s: number, closed: boolean): Point & { angle: number } {
  let left = closed ? ((s % total) + total) % total : Math.min(total - 1e-6, Math.max(0, s)), k = 0;
  while (k < lengths.length - 1 && left > lengths[k]) left -= lengths[k++];
  const a = points[k], b = points[k + 1], part = lengths[k] > 0 ? left / lengths[k] : 0;
  return { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part, angle: Math.atan2(b.y - a.y, b.x - a.x) };
}
/** The axles follow the way, so a truck turns like a truck. */
function carOn({ way, closed, color, loaded }: Route, id: number, s: number): PlacedCar {
  const axle = 0.13, front = along(way, s + axle, closed), rear = along(way, s - axle, closed), angle = Math.atan2(front.y - rear.y, front.x - rear.x);
  const lead = Math.sin(front.angle - angle);
  return truck(id, color, (front.x + rear.x) / 2, (front.y + rear.y) / 2, angle, Math.abs(lead) < 0.02 ? 0 : Math.max(-0.17, Math.min(0.17, lead * 0.6)), loaded);
}

/** Points of a curve through quadratic pieces: a corner between two points bends the way. */
function bend(points: [number, number][]): Point[] {
  const out: Point[] = [{ x: points[0][0], y: points[0][1] }];
  for (let i = 1; i + 1 < points.length; i += 2) {
    const a = out[out.length - 1], [bx, by] = points[i], [cx, cy] = points[i + 1];
    for (let k = 1; k <= 12; k++) { const t = k / 12, u = 1 - t; out.push({ x: u * u * a.x + 2 * u * t * bx + t * t * cx, y: u * u * a.y + 2 * u * t * by + t * t * cy }); }
  }
  return out;
}
const lineOf = (points: Point[]): Path2D => { const path = new Path2D(); for (const { x, y } of points) path.lineTo(x, y); return path; };

/** Lays out the words. A wide window has two lines, a high one three. `room` is the height that the buttons below need. */
export function layout(w: number, h: number, room: number): Scene {
  const wide = w / h > 1.12, across = wide ? 31.4 : 15.6, high = wide ? 11.9 : 15.9, cell = Math.min(w / across, (h - room) / high, 74);
  const W = w / cell, left = (W - across) / 2 + 0.5, top = Math.max(0, ((h - room) / cell - high) / 2);
  const words: Word[] = wide ? [["АПЕЛЬСИНОВЫЙ", 0.2, 0.2, 15.1, 1.95, 1.7], ["РЕЙС", 0.31, 0.31, 12.4, 6.75, 2]]
    : [["АПЕЛЬ", 0.28, 0.25, 7.3, 0.9, 1.5], ["СИНОВЫЙ", 0.158, 0.23, 7.3, 5.4, 1.9], ["РЕЙС", 0.33, 0.29, 7.3, 10.4, 2]];
  const roads = new Path2D(), rounds: Route[] = [], near: number[][] = [];
  let first = 0, last = 0, base = 0, upper = 0, scale = 1;
  for (const [text, k, tall, middle, y, gap] of words) {
    const { items, width } = setLine(text, gap, WEIGHT / k), x0 = middle - width * k / 2;
    items.forEach(({ line, x, letter }, i) => {
      roads.addPath(new Path2D(line), new DOMMatrix([k, 0, 0, tall, x0 + x * k, y]));
      const stroke = STROKES[letter];
      if (!stroke || (text === "РЕЙС" && letter !== "Е")) return;
      const drive = stroke.map(([a, b]) => ({ x: x0 + (x + a) * k, y: y + b * tall })), closed = letter === "О", n = rounds.length;
      if (!closed) for (const [end, next] of [[0, 1], [drive.length - 1, drive.length - 2]]) { // room for the turn before the end of the road
        const p = drive[end], q = drive[next], l = Math.hypot(q.x - p.x, q.y - p.y);
        drive[end] = { x: p.x + (q.x - p.x) / l * 0.12, y: p.y + (q.y - p.y) / l * 0.12 };
      }
      rounds.push({ way: lane(drive, closed, !closed), closed: true, color: COLORS[(i + n) % 5], loaded: i % 3 !== 1, start: i * 1.7 });
    });
    near.push([x0 - 1.1, y - 2.5, x0 + width * k + 1.1, y + 10 * tall + 1]);
    first = x0; last = x0 + width * k; base = y + 10 * tall; upper = y; scale = tall;
  }
  const houses: House[] = [], buildings: Building[] = [], routes: Route[] = [], low = base + 1;
  const letter = (points: [number, number][], x: number, k: number): Point[] => points.map(([a, b]) => ({ x: x + a * k, y: upper + b * scale }));
  const k = wide ? 0.31 : 0.33, lead = bend([[-left - 4, low], [first - 2.6, low], [first - 1.5, low], [first, low], [first, base - 0.9]]);
  roads.addPath(lineOf(lead));
  // In from the edge of the screen, around the bowl of Р and out again.
  const visit = lane([...lead, ...letter(BOWL.slice(1, -1), first, k), ...[...lead].reverse()], false, false);
  routes.push({ way: visit, closed: false, color: "blue", loaded: false, start: 0 }, { way: visit, closed: false, color: "yellow", loaded: true, start: visit.total / SPEED / 2 });
  // From a farm at the upper end of С through the letter.
  const tip = { x: last + 0.95, y: upper + 3 * scale }, hook = [tip, ...letter(HOOK, last - 7 * k, k)];
  roads.addPath(lineOf(hook.slice(0, 2)));
  houses.push({ id: 90, pos: tip, color: "red" });
  const ship = (tail: Point[]): void => {
    const way = lane([...hook, ...tail], false, false);
    for (const start of [0, way.total / SPEED / 2]) routes.push({ way, closed: false, color: "red", loaded: true, start: start + 1 });
  };
  if (wide) {
    const market = { x: 25, y: 8 }, tail = bend([[last, upper + 7 * scale], [last + 0.2, base + 0.1], [last + 1.4, base + 0.6], [last + 4, base + 1.5], [market.x, base - 0.9], [market.x, base - 1.3], [market.x, 6.6]]);
    roads.addPath(lineOf(tail));
    ship(tail);
    for (const [x, y, color] of [[2, 8, "red"], [3, 8, "red"], [2, 7, "blue"], [5, 7, "yellow"]] as const) houses.push({ id: houses.length + 1, pos: { x, y }, color });
    for (const way of [[[2, 8], [2, low], [3, low]], [[5, 7], [5, low], [4, low]], [[3, 8], [3, low], [4, low]]] as [number, number][][]) roads.addPath(lineOf(bend(way)));
    buildings.push({ id: 1, color: "red", kind: "square", pins: 4, overflowTicks: 0, pos: market, cells: [[25, 6], [26, 6], [25, 7], [26, 7], [25, 8], [26, 8]].map(([x, y]) => ({ x, y })) } as Building);
  } else {
    const tail = bend([[last, upper + 7 * scale], [last, low], [last + 1.4, low], [last + 6, low], [last + left + 8, low]]);
    roads.addPath(lineOf(tail));
    ship(tail);
  }
  const taken: Point[] = [], rows = Math.ceil(h / cell) + 2, columns = Math.ceil(W) + 2;
  for (let y = -3; y < rows; y++) for (let x = -Math.ceil(left) - 2; x < columns; x++) {
    if (near.some(([a, b, c, d]) => x > a && x < c && y > b && y < d) || (y > base - 0.2 && y < base + 2 && (!wide || x < 9))) taken.push({ x, y });
  }
  const water = wide ? [[29, -1], [29, 0], [30, 0], [30, 1], [31, 1], [31, 2], [31, 3], [30, 3], [30, 4], [30, 5], [31, 5], [31, 6], [31, 7], [32, 7], [32, 8]].map(([x, y]) => ({ x, y })) : [];
  const obs = {
    tick: 0, week: 6, width: Math.ceil(W - left) + 4, height: Math.ceil(low + 1.3), roads: taken, edges: buildings.map(({ pos }) => ({ a: pos, b: { x: pos.x, y: pos.y + 1 } })), cars: [], houses, buildings,
    stage2: { map: "river", water, controls: [], motorways: [], bridges: [] },
  } as unknown as Observation;
  return { cell, x: left * cell, y: top * cell, roads, taken, obs, routes: [...rounds, ...routes] };
}

function paint(ctx: CanvasRenderingContext2D, { roads, obs }: Scene, env: Env): void {
  const { shadow, shade } = HOURS[2];
  drawLand(ctx, obs, env.view, () => drawFields(ctx, obs, env), () => { drawBushes(ctx, obs, env, "border"); drawBushes(ctx, obs, env, "grid"); });
  ctx.lineCap = ctx.lineJoin = "round";
  const line = (width: number, color: string): void => strokeRoads(ctx, roads, width, color);
  line(ROAD_WIDTH + 0.27, "rgba(196,170,104,.55)");
  line(ROAD_WIDTH + 0.17, VERGE);
  drawLots(ctx, { ...obs, roads: [] }, new RoadGraph(obs));
  line(ROAD_WIDTH + 0.05, ROAD_LIT);
  ctx.save();
  ctx.translate(0.022, 0.018);
  line(ROAD_WIDTH, ROAD);
  ctx.restore();
  drawYards(ctx, obs);
  ctx.save();
  ctx.setLineDash([0.16, 0.2]);
  ctx.lineWidth = 0.034;
  ctx.strokeStyle = "rgba(255,232,190,.55)";
  ctx.stroke(roads);
  ctx.restore();
  shadows(ctx, shade + 0.06, (s) => {
    for (const { pos } of obs.houses) cast(s, { x: pos.x - 0.42, y: pos.y - 0.34, w: 0.84, h: 0.78 }, 0.62, shadow);
    for (const b of obs.buildings) cast(s, blockBox(b), 0.85, shadow);
  });
  drawPlaces(ctx, obs, env);
}

/** Farms and the market with its orders. They hide the trucks that drive in. */
function drawPlaces(ctx: CanvasRenderingContext2D, obs: Observation, env: Env): void {
  drawObjects(ctx, obs, new Set(), env);
  for (const b of obs.buildings) {
    const { pins, r } = pinSlots(b, 0.13);
    pins.forEach((p, i) => { disc(ctx, p, r * 0.76, "rgba(44,20,38,.66)"); if (i < b.pins) drawOrder(ctx, p, r, null); });
  }
}

/** Draws the first screen into its canvas while the dialog shows it. */
export class Title {
  private readonly canvas: HTMLCanvasElement;
  private readonly picture = document.createElement("canvas");
  private scene: Scene | null = null;
  private size = "";
  private frame = 0;

  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas; }

  start(): void {
    this.stop();
    this.size = "";
    const step = (now: number): void => { this.draw(now / 1000); this.frame = requestAnimationFrame(step); };
    step(performance.now());
  }
  stop(): void { cancelAnimationFrame(this.frame); this.frame = 0; }

  private draw(time: number): void {
    const { canvas, picture } = this, w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (w === 0) return;
    const size = `${w}x${h}x${dpr}`, fresh = size !== this.size, ctx = canvas.getContext("2d")!;
    if (!fresh && calm()) return;
    if (fresh) {
      this.size = size;
      canvas.width = picture.width = Math.round(w * dpr);
      canvas.height = picture.height = Math.round(h * dpr);
      const menu = canvas.nextElementSibling!.getBoundingClientRect();
      this.scene = layout(w, h, h - menu.top + 6);
    }
    const scene = this.scene!, { cell, x, y } = scene, c = cell * dpr;
    const env: Env = { ...makeEnv(3570, 0, 0, { x: -x / cell, y: -y / cell, w: w / cell, h: h / cell }), calm: true };
    if (fresh) { const p = picture.getContext("2d")!; p.setTransform(c, 0, 0, c, x * dpr, y * dpr); paint(p, scene, env); }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(picture, 0, 0);
    ctx.setTransform(c, 0, 0, c, x * dpr, y * dpr);
    const cars = scene.routes.flatMap((route, i) => {
      const { way: { total }, closed, start } = route, s = calm() ? (closed ? start * SPEED : total * 0.45) : (time + start) * SPEED;
      const place = closed ? s : s % (total + 1.5);
      return closed || place < total ? [carOn(route, i, place)] : []; // it is in its building or out of sight, the next one comes soon
    });
    drawTrucks(ctx, cars, beamGradient(ctx, 0.95), env);
    drawPlaces(ctx, scene.obs, env);
  }
}
