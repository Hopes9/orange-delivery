// The first screen: the name of the game is a map. Its letters are roads, trucks bring oranges from the farms through the word to a market.
// The picture is painted once for a size of the window, only the trucks on the long road move.
import type { Building, Color, House, Observation, Point } from "../../src/types.ts";
import { disc, drawLots, drawObjects, drawOrder, drawTruck, drawYards, ROAD_WIDTH, strokeRoads } from "../draw.ts";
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
interface Scene {
  cell: number; x: number; y: number; // CSS pixels
  roads: Path2D; taken: Point[]; obs: Observation;
  still: PlacedCar[]; routes: { way: Point[]; color: Color; loaded: boolean; start: number }[];
}

const truck = (id: number, color: Color, x: number, y: number, angle: number, loaded: boolean): PlacedCar => ({
  id, color, pose: { x: x - Math.sin(angle) * LANE, y: y + Math.cos(angle) * LANE, angle }, loaded, lit: true, braking: false, height: 0, bend: 0, fade: 1,
  look: { slide: 0, signal: 0, blink: false, flash: 0, golden: false }, flagged: false, veteran: false,
});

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
function layout(w: number, h: number, room: number): Scene {
  const wide = w / h > 1.12, across = wide ? 31.4 : 15.6, high = wide ? 11.9 : 15.9, cell = Math.min(w / across, (h - room) / high, 74);
  const W = w / cell, left = (W - across) / 2 + 0.5, top = Math.max(0, ((h - room) / cell - high) / 2);
  const words: Word[] = wide ? [["АПЕЛЬСИНОВЫЙ", 0.2, 0.2, 15.1, 1.95, 1.7], ["РЕЙС", 0.31, 0.31, 12.4, 6.75, 2]]
    : [["АПЕЛЬ", 0.28, 0.25, 7.3, 0.9, 1.5], ["СИНОВЫЙ", 0.158, 0.23, 7.3, 5.4, 1.9], ["РЕЙС", 0.33, 0.29, 7.3, 10.4, 2]];
  const roads = new Path2D(), still: PlacedCar[] = [], near: number[][] = [];
  let first = 0, last = 0, base = 0, upper = 0, scale = 1;
  for (const [text, k, tall, middle, y, gap] of words) {
    const { items, width } = setLine(text, gap, WEIGHT / k), x0 = middle - width * k / 2;
    items.forEach(({ line, x, letter }, i) => {
      roads.addPath(new Path2D(line), new DOMMatrix([k, 0, 0, tall, x0 + x * k, y]));
      const at: Partial<Record<string, [number, number, number]>> = { П: [3.4, 0, 0], Е: [3, 10, Math.PI], О: [7.4, 5, Math.PI / 2], Н: [0, 7, -Math.PI / 2], Л: [7, 5.5, Math.PI / 2], Ы: [8.9, 4, Math.PI / 2] };
      const place = at[letter];
      if (place) still.push(truck(i + still.length * 20, COLORS[(i + still.length) % 5], x0 + (x + place[0]) * k, y + place[1] * tall, place[2], i % 3 !== 1));
    });
    near.push([x0 - 1.1, y - 2.5, x0 + width * k + 1.1, y + 10 * tall + 1]);
    first = x0; last = x0 + width * k; base = y + 10 * tall; upper = y; scale = tall;
  }
  const houses: House[] = [], buildings: Building[] = [], routes: Scene["routes"] = [], low = base + 1;
  const arrive = bend([[-left - 4, low], [first - 2.6, low], [first - 1.5, low], [first, low], [first, base - 0.9], [first, upper + 4], [first, upper + 0.6 * scale]]);
  roads.addPath(lineOf(arrive));
  routes.push({ way: arrive, color: "blue", loaded: false, start: 0 }, { way: arrive, color: "yellow", loaded: true, start: 6 });
  if (wide) {
    const market = { x: 25, y: 8 }, tail = bend([[last, upper + 7 * scale], [last + 0.2, base + 0.1], [last + 1.4, base + 0.6], [last + 4, base + 1.5], [market.x, base - 0.9], [market.x, base - 1.3], [market.x, 7.6]]);
    roads.addPath(lineOf(tail));
    routes.push({ way: tail, color: "red", loaded: true, start: 1 }, { way: tail, color: "red", loaded: true, start: 5.5 });
    for (const [x, y, color] of [[2, 8, "red"], [3, 8, "red"], [2, 7, "blue"], [5, 7, "yellow"]] as const) houses.push({ id: houses.length + 1, pos: { x, y }, color });
    for (const way of [[[2, 8], [2, low], [3, low]], [[5, 7], [5, low], [4, low]], [[3, 8], [3, low], [4, low]]] as [number, number][][]) roads.addPath(lineOf(bend(way)));
    buildings.push({ id: 1, color: "red", kind: "square", pins: 4, overflowTicks: 0, pos: market, cells: [[25, 6], [26, 6], [25, 7], [26, 7], [25, 8], [26, 8]].map(([x, y]) => ({ x, y })) } as Building);
  } else {
    const tail = bend([[last, upper + 7 * scale], [last, low], [last + 1.4, low], [last + 6, low], [last + left + 8, low]]);
    roads.addPath(lineOf(tail));
    routes.push({ way: tail, color: "red", loaded: true, start: 2 });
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
  return { cell, x: left * cell, y: top * cell, roads, taken, obs, still, routes };
}

function paint(ctx: CanvasRenderingContext2D, { roads, obs, still }: Scene, env: Env): void {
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
  const beam = beamGradient(ctx, 0.95);
  for (const car of still) drawTruck(ctx, car, beam, env);
  drawObjects(ctx, obs, new Set(), new Set(), env);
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
    const beam = beamGradient(ctx, 0.95);
    scene.routes.forEach(({ way, color, loaded, start }, i) => {
      const lengths = way.slice(1).map((p, k) => Math.hypot(p.x - way[k].x, p.y - way[k].y)), total = lengths.reduce((a, b) => a + b, 0);
      let left = calm() ? total * 0.45 : ((time + start) * SPEED) % (total + 3), k = 0;
      if (left > total - 0.4) return; // it is inside the market, or the next one has not come yet
      while (left > lengths[k]) left -= lengths[k++];
      const a = way[k], b = way[k + 1], part = left / lengths[k], turn = Math.atan2(b.y - a.y, b.x - a.x), after = way[Math.min(way.length - 1, k + 2)];
      let more = Math.atan2(after.y - b.y, after.x - b.x) - turn;
      more = Math.atan2(Math.sin(more), Math.cos(more));
      const car = truck(900 + i, color, a.x + (b.x - a.x) * part, a.y + (b.y - a.y) * part, turn + (after === b ? 0 : more * part), loaded);
      drawTruck(ctx, car, beam, env);
    });
    // Farms and the market stand above the trucks that come and go.
    if (scene.obs.buildings.length > 0) drawObjects(ctx, { ...scene.obs, buildings: [] }, new Set(), new Set(), env);
  }
}
