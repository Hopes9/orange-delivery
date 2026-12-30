// The land around the game objects: hills in low light, places of trees, water, stones of the grid. Depends only on the map and on free cells.
import type { Observation, Point } from "../src/types.ts";
import { key, middle, smoothOutline, waterOutlines } from "./geometry.ts";
import type { Box } from "./geometry.ts";
import { field, HOURS, LAND, noise, OUTSIDE } from "./detail/look.ts";

type Ctx = CanvasRenderingContext2D;
export interface Tree { x: number; y: number; r: number; tone: number }

export { LAND, noise };
const shores = new Map<string, Point[][]>(); // smoothing takes some milliseconds and water never moves

const TREE_SHARE = 0.36; // of the smooth noise that makes groves

/** The tree of one cell, usually none. Trees stand in groves. A tree stays within 0.45 of the centre. `tone` picks its shape. */
export function treesAt(map: string, { x, y }: Point): Tree[] {
  const name = `${map}/${x}/${y}/`, grove = field(x * 0.21 + 3, y * 0.21 + 7, 103 + map.length) - 1 + TREE_SHARE;
  if (grove < 0 || noise(`${name}gap`) < 0.12) return [];
  return [{
    x: x + (noise(`${name}x`) - 0.5) * 0.1, y: y + (noise(`${name}y`) - 0.5) * 0.1,
    r: Math.min(0.37, 0.24 + grove * 0.4 + noise(`${name}r`) * 0.05), tone: noise(`${name}tone`),
  }];
}

/** Cells where a tree may stand now: no road, house, lot or water, and no water next to them. */
export function treeCells(obs: Observation, outside = 0): Point[] {
  const taken = new Set([
    ...obs.roads, ...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos]),
  ].map(key));
  const wet = new Set((obs.stage2?.water ?? []).map(key));
  const clamp = (v: number, max: number): number => Math.min(max, Math.max(0, v));
  const cells: Point[] = [];
  for (let y = -outside; y < obs.height + outside; y++) {
    for (let x = -outside; x < obs.width + outside; x++) {
      let free = !taken.has(`${x},${y}`);
      for (let i = 0; i < 9 && free; i++) { // water at the border continues outside the grid
        free = !wet.has(`${clamp(x + i % 3 - 1, obs.width - 1)},${clamp(y + Math.floor(i / 3) - 1, obs.height - 1)}`);
      }
      if (free) cells.push({ x, y });
    }
  }
  return cells;
}

/** Closed path through the middles of the sides, with the corners as control points. */
export function traceClosed(path: Path2D, points: Point[]): void {
  const start = middle(points[points.length - 1], points[0]);
  path.moveTo(start.x, start.y);
  points.forEach((p, i) => {
    const end = middle(p, points[(i + 1) % points.length]);
    path.quadraticCurveTo(p.x, p.y, end.x, end.y);
  });
  path.closePath();
}

// ---- The ground: hills in low light ----
const REACH = OUTSIDE, FINE = 4; // cells of the picture around the grid, its pixels per cell
interface Hills { name: string; slope: Float32Array; w: number; h: number; light: string; image: HTMLCanvasElement }
let hills: Hills | null = null; // the slopes take 40 ms and never change on a map

/** The land as smooth hills. A slope to the sun is golden, a slope away from it is green and cool. */
function drawHills(ctx: Ctx, obs: Observation, step: number): void {
  const name = `${obs.stage2?.map ?? "plain"} ${obs.width}x${obs.height}`, w = (obs.width + REACH * 2) * FINE, h = (obs.height + REACH * 2) * FINE;
  if (hills?.name !== name) {
    const seed = 104 + name.length, slope = new Float32Array(w * h), high = new Float32Array((w + 2) * (h + 2));
    const lift = (x: number, y: number): number => field(x * 0.16, y * 0.16, seed) * 2.6 + field(x * 0.37 + 9, y * 0.37, seed + 3) * 0.9;
    for (let j = 0; j < h + 2; j++) for (let i = 0; i < w + 2; i++) high[j * (w + 2) + i] = lift(i / FINE - REACH, j / FINE - REACH);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const at = j * (w + 2) + i, v = high[at], x = i / FINE - REACH, y = j / FINE - REACH;
      const lean = ((high[at + 2] - v) * 0.92 + (high[at + (w + 2) * 2] - v) * 0.5) * 2;
      slope[j * w + i] = Math.max(-1, Math.min(1, lean + 0.1 - (x / obs.width + y / obs.height - 1) * 0.16 + (corner(i, j) - 0.5) * 0.05));
    }
    const image = document.createElement("canvas");
    image.width = w;
    image.height = h;
    hills = { name, slope, w, h, light: "", image };
  }
  if (hills.light !== String(step)) {
    hills.light = String(step);
    const { lit, land, dark } = HOURS[step], c = hills.image.getContext("2d")!, data = c.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      const t = hills.slope[i], to = t > 0 ? lit : dark, u = Math.abs(t) * 0.85;
      for (let n = 0; n < 3; n++) data.data[i * 4 + n] = land[n] + (to[n] - land[n]) * u;
      data.data[i * 4 + 3] = 255;
    }
    c.putImageData(data, 0, 0);
  }
  ctx.save();
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(hills.image, -REACH - 0.5, -REACH - 0.5, w / FINE, h / FINE);
  ctx.restore();
}
const corner = (i: number, j: number): number => { const h = Math.imul(i * 7919 ^ j * 104729, 1274126177); return ((h ^ (h >>> 15)) >>> 0) / 4294967296; };

/** Short strokes of grass and one light stone in the middle of every cell: here a road can go. */
function drawGrass(ctx: Ctx, obs: Observation): void {
  const wet = new Set((obs.stage2?.water ?? []).map(key));
  const lit = new Path2D(), dark = new Path2D(), stones = new Path2D(), below = new Path2D();
  for (let y = 0; y < obs.height; y++) for (let x = 0; x < obs.width; x++) {
    if (wet.has(`${x},${y}`)) continue;
    for (let i = 0; i < 4; i++) {
      const n = `${x},${y},${i}`, a = x + noise(n) - 0.5, b = y + noise(`${n}b`) - 0.5, z = 0.05 + noise(`${n}z`) * 0.07, path = i % 2 ? lit : dark;
      path.moveTo(a, b);
      path.quadraticCurveTo(a + z * 0.2, b - z, a + z * 0.8, b - z * 1.3);
    }
    stones.moveTo(x + 0.042, y);
    stones.arc(x, y, 0.042, 0, Math.PI * 2);
    below.moveTo(x + 0.068, y + 0.016);
    below.arc(x + 0.018, y + 0.016, 0.05, 0, Math.PI * 2);
  }
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineWidth = 0.022;
  ctx.strokeStyle = "rgba(84,96,56,.3)";
  ctx.stroke(dark);
  ctx.strokeStyle = "rgba(255,236,150,.36)";
  ctx.stroke(lit);
  ctx.fillStyle = "rgba(70,56,60,.34)";
  ctx.fill(below);
  ctx.fillStyle = "rgba(255,246,212,.82)";
  ctx.fill(stones);
  ctx.restore();
}

function drawWater(ctx: Ctx, obs: Observation, step: number): void {
  const shore = new Path2D(), { water } = obs.stage2!, { width, height } = obs;
  const name = `${width}x${height}:${water.map(key).join(" ")}`;
  let outlines = shores.get(name);
  if (!outlines) {
    outlines = waterOutlines(water, width, height, OUTSIDE).map((o) => smoothOutline(o));
    shores.set(name, outlines);
  }
  for (const outline of outlines) traceClosed(shore, outline);
  const line = (w: number, color: string): void => { ctx.lineWidth = w; ctx.strokeStyle = color; ctx.stroke(shore); };
  ctx.save();
  ctx.lineJoin = ctx.lineCap = "round";
  line(0.62, "rgba(150,140,72,.5)"); // damp grass, then sand
  line(0.34, "#ecd296");
  ctx.clip(shore);
  const colors = HOURS[step].water, depth = ctx.createLinearGradient(-1, -1, width, height);
  [0, 0.22, 0.5, 1].forEach((stop, i) => depth.addColorStop(stop, colors[i]));
  ctx.fillStyle = depth;
  ctx.fillRect(-OUTSIDE - 1, -OUTSIDE - 1, width + OUTSIDE * 2 + 2, height + OUTSIDE * 2 + 2);
  ctx.translate(-0.1, -0.06);
  for (let i = 5; i > 0; i--) line(i * 0.2, "rgba(255,226,170,.07)"); // shallow water
  ctx.translate(0.08, 0.04);
  line(0.42, "rgba(46,42,88,.34)"); // the bank on the sunny side throws its shadow on the water
  ctx.translate(0.02, 0.02);
  const sparks = new Path2D();
  for (const { x, y } of water) for (let i = 0; i < 3; i++) {
    const n = `spark/${x}/${y}/${i}`, u = x + noise(n) - 0.5, v = y + noise(`${n}v`) - 0.5, z = 0.08 + noise(`${n}z`) * 0.2;
    sparks.moveTo(u - z, v);
    sparks.quadraticCurveTo(u, v - 0.05, u + z, v);
  }
  ctx.lineWidth = 0.028;
  ctx.strokeStyle = "rgba(255,240,205,.24)";
  ctx.stroke(sparks);
  ctx.restore();
}

/**
 * The part of the land that roads never change. Fills `view`, which may be larger than the grid. `fields` and
 * `bushes` paint what stands around the grid and changes with the season, detail/nature.ts has them.
 * Stones mark the cells where roads can be built. `step` is the hour, 0 to 3.
 */
export function drawLand(ctx: Ctx, obs: Observation, view: Box, fields: () => void, bushes: () => void, step = 2): void {
  ctx.fillStyle = LAND;
  ctx.fillRect(view.x, view.y, view.w, view.h);
  drawHills(ctx, obs, step);
  fields();
  if (obs.stage2) drawWater(ctx, obs, step);
  drawGrass(ctx, obs);
  bushes();
  const sun = ctx.createRadialGradient(-2, -2, 0, -2, -2, 34); // the sunny corner is brighter
  sun.addColorStop(0, "rgba(255,206,128,.3)");
  sun.addColorStop(0.5, "rgba(255,196,116,.1)");
  sun.addColorStop(1, "rgba(255,180,120,0)");
  ctx.fillStyle = sun;
  ctx.fillRect(view.x, view.y, view.w, view.h);
  shadeOutside(ctx, obs, view, step);
}

/** Around the grid the grove lies in the evening shade, so the eye stays on the map. The edge is soft. */
export function shadeOutside(ctx: Ctx, obs: Observation, view: Box, step = 2): void {
  const m = ctx.getTransform(), k = Math.min(1, 5 / m.a), { width, height } = ctx.canvas, small = document.createElement("canvas");
  small.width = Math.ceil(width * k);
  small.height = Math.ceil(height * k);
  const s = small.getContext("2d")!;
  s.setTransform(m.a * k, 0, 0, m.d * k, m.e * k, m.f * k);
  s.fillStyle = HOURS[step].grove;
  for (const grow of [0.75, 1, 1.3, 1.65]) { // four rings make the soft edge, together 78%
    s.globalAlpha = 0.32;
    s.beginPath();
    s.rect(view.x - 1, view.y - 1, view.w + 2, view.h + 2);
    s.roundRect(-0.5 - grow, -0.5 - grow, obs.width + grow * 2, obs.height + grow * 2, 1 + grow);
    s.fill("evenodd");
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "multiply";
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(small, 0, 0, small.width / k, small.height / k);
  ctx.restore();
}
