// Small life of the land: waves, a drifting orange, reeds, a boat, fields through the season, trails, birds,
// a scarecrow, a snail, wind and fireflies. Places follow from the map and the free cells.
import type { Edge, House, Observation, Point } from "../../src/types.ts";
import { key, smoothOutline, waterOutlines } from "../geometry.ts";
import { noise, treeCells, treesAt } from "../terrain.ts";
import type { Tree } from "../terrain.ts";
import { castDot, field as smooth, FRUIT, FRUIT_LIT as FRUIT_LIGHT, HOURS, LEAF, OUTSIDE, shadeColor, shadows, tree as paintTree, WOOD_LIT as WOOD, WOOD_DARK } from "./look.ts";
import { gustAt, gustFront, layoutKey, shadowOffset, shadowStep } from "./weather.ts";

type Ctx = CanvasRenderingContext2D;
export interface Env {
  time: number; tick: number; week: number; weekPart: number; calm: boolean;
  view: { x: number; y: number; w: number; h: number };
}

const FULL = Math.PI * 2;
const FOAM = "#ffe9c0", SAND = "#ecd296"; // light on the water in the low sun, the bank of terrain.ts
const clamp = (v: number): number => Math.min(1, Math.max(0, v));
const mapOf = (obs: Observation): string => obs.stage2?.map ?? "plain";
const far = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const inGrid = (p: Point, obs: Observation): boolean => p.x >= 0 && p.y >= 0 && p.x < obs.width && p.y < obs.height;
/** Cells of roads, farms and lots. */
const usedCells = (obs: Observation): Point[] =>
  [...obs.roads, ...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos])];

function dot(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, FULL);
}
function fillDisc(ctx: Ctx, x: number, y: number, r: number, color: string): void {
  ctx.beginPath();
  dot(ctx, x, y, r);
  ctx.fillStyle = color;
  ctx.fill();
}

// ---- Fields ----
export interface Field extends Point { index: number; long: number; wide: number; turn: number; dark: boolean; grove: boolean }

/** The same fields that drawFields() of terrain.ts draws. `long` and `wide` are half sizes. */
export function fieldsOf(map: string, width: number, height: number): Field[] {
  const columns = 6, rows = 4, w = (width + 12) / columns, h = (height + 8) / rows;
  const fields: Field[] = [];
  for (let i = 0; i < columns * rows; i++) {
    const name = `${map}/field${i}/`;
    const at = { x: -6 + (i % columns + noise(name + "x")) * w, y: -4 + (Math.floor(i / columns) + noise(name + "y")) * h };
    if (fields.some((f) => far(f, at) < 7)) continue;
    fields.push({
      ...at, index: i, long: 2.6 + noise(name + "long") * 2.2, wide: 1.6 + noise(name + "wide") * 1.4,
      turn: noise(name + "turn") * Math.PI, dark: noise(name + "tone") < 0.5, grove: noise(name + "grove") < 0.5,
    });
  }
  return fields;
}

/** True if `p` lies in the field and at least `margin` from its edge. */
export function inField(f: Field, p: Point, margin = 0): boolean {
  const c = Math.cos(f.turn), s = Math.sin(f.turn), dx = p.x - f.x, dy = p.y - f.y;
  return Math.abs(dx * c + dy * s) <= f.long - margin && Math.abs(dy * c - dx * s) <= f.wide - margin;
}

type Rgba = [number, number, number, number];
interface Season { week: number; field: Rgba; furrow: Rgba }
const GRAIN: Season[] = [
  { week: 1, field: [130, 160, 82, 0.6], furrow: [84, 104, 62, 0.34] },
  { week: 6, field: [232, 172, 62, 0.6], furrow: [150, 104, 52, 0.34] },
  { week: 10, field: [206, 146, 84, 0.58], furrow: [128, 78, 58, 0.32] },
];
const MEADOW: Season[] = [
  { week: 1, field: [112, 150, 80, 0.6], furrow: [70, 100, 62, 0.32] },
  { week: 6, field: [150, 168, 72, 0.6], furrow: [92, 108, 54, 0.32] },
  { week: 10, field: [134, 146, 76, 0.6], furrow: [84, 92, 56, 0.32] },
];

/** Colors of a field in a week. Grain is green in week 1, golden in week 6 and ploughed from week 10. A `dark` field is a meadow and stays green. */
export function fieldLook(week: number, dark: boolean): { field: Rgba; furrow: Rgba } {
  const seasons = dark ? MEADOW : GRAIN, at = Math.min(10, Math.max(1, week)), i = at < 6 ? 0 : 1, a = seasons[i], b = seasons[i + 1];
  const u = (at - a.week) / (b.week - a.week);
  const mix = (p: Rgba, q: Rgba): Rgba => p.map((v, j) => v + (q[j] - v) * u) as Rgba;
  return { field: mix(a.field, b.field), furrow: mix(a.furrow, b.furrow) };
}
const css = ([r, g, b, a]: Rgba): string => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a.toFixed(3)})`;

/** Part of the key of the cached layers. It changes 4 times a week: with the week and with the shadows. */
export const groundKey = (env: { week: number; weekPart: number; calm: boolean }): string =>
  `${Math.min(10, env.week)}/${shadowStep(env)}`;

/** Layer `ground`. Fields with soft outlines. The furrows bow with the hills and have a dark and a lit side. */
export function drawFields(ctx: Ctx, obs: Observation, env: Env): void {
  for (const f of fieldsOf(mapOf(obs), obs.width, obs.height)) {
    const { long, wide } = f, look = fieldLook(env.week, f.dark);
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.turn);
    const edge = new Path2D(), n = 28;
    const at = (i: number): Point => { // between an ellipse and a box, and a little uneven
      const a = i / n * FULL, c = Math.cos(a), s = Math.sin(a), k = (0.95 + smooth(c * 1.4 + 9 + f.index, s * 1.4 + 9, 5) * 0.2) * (Math.abs(c) ** 4 + Math.abs(s) ** 4) ** -0.25;
      return { x: c * k * long, y: s * k * wide };
    };
    for (let i = 0; i < n; i++) {
      const p = at(i), q = at(i + 1);
      if (i === 0) edge.moveTo((at(n - 1).x + p.x) / 2, (at(n - 1).y + p.y) / 2);
      edge.quadraticCurveTo(p.x, p.y, (p.x + q.x) / 2, (p.y + q.y) / 2);
    }
    ctx.fillStyle = css(look.field);
    ctx.fill(edge);
    ctx.clip(edge);
    const rows = new Path2D(), bow = 0.25 + noise(`bow/${f.index}`) * 0.5;
    for (let y = -wide * 1.5 - 1; y < wide * 1.5 + 1; y += 0.3) { rows.moveTo(-long * 1.2, y); rows.quadraticCurveTo(0, y - bow * 2, long * 1.2, y); }
    const light = Math.cos(f.turn) > 0 ? 1 : -1; // the lit side of a furrow stays at the top left
    ctx.strokeStyle = css(look.furrow);
    ctx.lineWidth = 0.12;
    if (env.week >= 9 && !f.dark) ctx.setLineDash([0.34, 0.1]); // clods
    ctx.stroke(rows);
    ctx.setLineDash([]);
    ctx.translate(0, -0.085 * light);
    ctx.strokeStyle = "rgba(255,238,160,.34)";
    ctx.lineWidth = 0.05;
    ctx.stroke(rows);
    ctx.restore();
  }
}

/**
 * Trees with their long shadows. "border" is the closed grove around the grid for drawLand(), "grid" is the part that roads replace.
 */
export function drawBushes(ctx: Ctx, obs: Observation, env: Env, area: "grid" | "border"): void {
  const { x, y, w, h } = env.view, map = mapOf(obs), { shadow, shade } = HOURS[shadowStep(env)];
  if (area === "grid") {
    const trees = treeCells(obs).flatMap((c) => treesAt(map, c));
    shadows(ctx, shade, (s) => { for (const t of trees) castDot(s, t.x + t.r * 0.2, t.y + t.r * 0.2, t.r * 0.82, 0.58, shadow); });
    bushes(ctx, trees);
    return;
  }
  const around = Math.min(40, Math.ceil(Math.max(0, -x, -y, x + w - obs.width, y + h - obs.height)) + 1), last = { x: obs.width - 1, y: obs.height - 1 };
  const trees = treeCells(obs, around).filter((c) => !inGrid(c, obs) && c.x > x - 2 && c.y > y - 2 && c.x < x + w + 1 && c.y < y + h + 1).flatMap((c) => {
    const n = `${map}/grove/${c.x}/${c.y}/`, away = Math.max(-c.x, c.x - last.x, -c.y, c.y - last.y);
    if (noise(n) > (away > 1 ? 0.97 : 0.7)) return [];
    return [{ x: c.x + (noise(`${n}x`) - 0.5) * 0.3, y: c.y + (noise(`${n}y`) - 0.5) * 0.3 + (away === 1 ? 0 : 0), r: 0.46 + noise(`${n}r`) * 0.16, tone: noise(`${n}t`) }];
  });
  shadows(ctx, shade, (s) => { for (const t of trees) castDot(s, t.x + t.r * 0.2, t.y + t.r * 0.2, t.r * 0.82, 0.9, shadow); });
  for (const t of trees) paintTree(ctx, t.x, t.y, t.r, "grove", t.tone, t.tone * 7 % 1 < 0.4 ? 3 : 0);
}

const bushes = (ctx: Ctx, trees: Tree[]): void => { for (const t of trees) paintTree(ctx, t.x, t.y, t.r, "grid", t.tone, t.tone * 7 % 1 < 0.45 ? 2 : 0); };

// ---- Farm surroundings ----
export interface Trail { from: Point; bend: Point; to: Point }
const TRAIL_REACH = 5;

/** A path from a farm to the nearest field with young trees, null if water or a lot is in the way or it is too far. */
export function trailOf(obs: Observation, house: House): Trail | null {
  const blocked = new Set([...obs.houses.filter((h) => h.id !== house.id).map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos])].map(key));
  for (const { x, y } of obs.stage2?.water ?? []) for (let i = 0; i < 9; i++) blocked.add(`${x + i % 3 - 1},${y + Math.floor(i / 3) - 1}`);
  const from = house.pos;
  let best: Trail | null = null, reach = TRAIL_REACH;
  for (const f of fieldsOf(mapOf(obs), obs.width, obs.height)) {
    if (!f.grove) continue;
    const c = Math.cos(f.turn), s = Math.sin(f.turn), dx = from.x - f.x, dy = from.y - f.y;
    const u = Math.max(-f.long + 0.4, Math.min(f.long - 0.4, dx * c + dy * s)), v = Math.max(-f.wide + 0.4, Math.min(f.wide - 0.4, dy * c - dx * s));
    const to = { x: f.x + u * c - v * s, y: f.y + u * s + v * c }, length = far(from, to);
    if (length < 1.2 || length >= reach || !inGrid({ x: Math.round(to.x), y: Math.round(to.y) }, obs)) continue;
    const side = (noise(`trail/${key(from)}`) - 0.5) * 0.35;
    const bend = { x: (from.x + to.x) / 2 - (to.y - from.y) * side, y: (from.y + to.y) / 2 + (to.x - from.x) * side };
    let free = true;
    for (let t = 0; t <= 1 && free; t += 0.04) {
      const p = { x: (1 - t) ** 2 * from.x + 2 * t * (1 - t) * bend.x + t * t * to.x, y: (1 - t) ** 2 * from.y + 2 * t * (1 - t) * bend.y + t * t * to.y };
      free = !blocked.has(`${Math.round(p.x)},${Math.round(p.y)}`);
    }
    if (free) { best = { from, bend, to }; reach = length; }
  }
  return best;
}

/** Layer `ground`, after the fields and before the bushes. A third of the width of a road, without a border. */
export function drawTrails(ctx: Ctx, obs: Observation, _env: Env): void {
  ctx.save();
  ctx.beginPath();
  for (const h of obs.houses) {
    const t = trailOf(obs, h);
    if (!t) continue;
    ctx.moveTo(t.from.x, t.from.y);
    ctx.quadraticCurveTo(t.bend.x, t.bend.y, t.to.x, t.to.y);
  }
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(226,190,128,.5)";
  ctx.lineWidth = 0.17;
  ctx.stroke();
  ctx.strokeStyle = "rgba(150,110,72,.28)";
  ctx.lineWidth = 0.03;
  ctx.stroke();
  ctx.restore();
}

/** Orange blossom on free land within 2 cells of a farm, up to 3 per cell. */
export function flowersOf(obs: Observation): Point[] {
  return treeCells(obs).filter((c) => obs.houses.some((h) => far(h.pos, c) <= 2) && treesAt(mapOf(obs), c).length === 0).flatMap((c) => {
    const name = `flower/${key(c)}/`;
    return Array.from({ length: Math.floor(noise(name) * 4) }, (_, i) => {
      const angle = noise(name + i) * FULL, r = 0.14 + noise(`${name}r${i}`) * 0.22; // the dot of the cell stays free
      return { x: c.x + Math.cos(angle) * r, y: c.y + Math.sin(angle) * r };
    });
  });
}

// ---- Water ----
interface Run { l: number; r: number }
const centre = ({ l, r }: Run): number => (l + r) / 2;
const isLake = ({ l, r }: Run): boolean => r - l >= 5; // wider than the fork of the delta

/** Unbroken pieces of water in every row. */
function waterRuns(water: Point[], height: number): Run[][] {
  const rows: Run[][] = Array.from({ length: height }, () => []);
  for (const { x, y } of [...water].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = rows[y].at(-1);
    if (last && last.r === x - 1) last.r = x; else rows[y].push({ l: x, r: x });
  }
  return rows;
}
const nearest = (runs: Run[] | undefined, x: number): Run | null =>
  (runs ?? []).reduce<Run | null>((a, b) => (a && Math.abs(centre(a) - x) <= Math.abs(centre(b) - x) ? a : b), null);

/** Direction of the flow for every water cell, (0, 0) on a lake. Water enters at the top of all maps and leaves at the bottom. */
export function flowOf(water: Point[], height: number): Map<string, Point> {
  const rows = waterRuns(water, height), flow = new Map<string, Point>();
  for (const { x, y } of water) {
    const own = rows[y].find((r) => x >= r.l && x <= r.r)!;
    if (isLake(own)) { flow.set(key({ x, y }), { x: 0, y: 0 }); continue; }
    const up = nearest(rows[y - 1], x), down = nearest(rows[y + 1], x);
    const a = up && !isLake(up) ? { x: centre(up), y: y - 1 } : { x: centre(own), y };
    const b = down ? { x: centre(down), y: y + 1 } : { x: centre(own), y };
    const length = Math.max(0.001, far(a, b));
    flow.set(key({ x, y }), { x: (b.x - a.x) / length, y: (b.y - a.y) / length });
  }
  return flow;
}

const PATH_STEP = 0.25;
/** Points `PATH_STEP` apart along the middle of the water, from the source to below the map. `pick` chooses the mouth. */
export function driftPath(water: Point[], height: number, pick: number): Point[] {
  const rows = waterRuns(water, height), mouths = rows[height - 1];
  if (!mouths.length) return [];
  let x = centre(mouths[pick % mouths.length]);
  const raw: Point[] = [];
  for (let y = height + 11; y >= height; y--) raw.push({ x, y });
  let y = height - 1;
  for (; y >= 0; y--) { // upstream, so a fork needs no decision
    const run = nearest(rows[y], x);
    if (!run) break; // the upper shore of the lake
    const next = isLake(run) ? Math.min(run.r - 1, Math.max(run.l + 1, x - 1.5)) : centre(run);
    x = next;
    raw.push({ x, y });
  }
  if (y >= 0) raw.pop(); // starts one row away from the shore
  else for (let i = 1; i <= 11; i++) raw.push({ x, y: -i });
  let smooth = raw.reverse();
  for (let pass = 0; pass < 2; pass++) {
    smooth = smooth.map((p, i) => (i === 0 || i === smooth.length - 1 ? p
      : { x: (smooth[i - 1].x + p.x * 2 + smooth[i + 1].x) / 4, y: p.y }));
  }
  const path = [smooth[0]];
  let left = PATH_STEP;
  for (let i = 1; i < smooth.length; i++) {
    const a = smooth[i - 1], b = smooth[i], length = far(a, b);
    let at = left;
    for (; at <= length; at += PATH_STEP) path.push({ x: a.x + (b.x - a.x) * at / length, y: a.y + (b.y - a.y) * at / length });
    left = at - length;
  }
  return path;
}

const DRIFT_PERIOD = 40, DRIFT_TIME = 37;
/** The orange on the water: a new one every 40 seconds. Null between two of them. */
export function driftAt(paths: Point[][], time: number): { x: number; y: number; share: number } | null {
  const index = Math.floor(time / DRIFT_PERIOD), share = (time - index * DRIFT_PERIOD) / DRIFT_TIME;
  if (paths.length === 0 || share >= 1) return null;
  const path = paths[index % paths.length], at = share * (path.length - 1), i = Math.floor(at), a = path[i], b = path[i + 1] ?? a;
  return { x: a.x + (b.x - a.x) * (at - i), y: a.y + (b.y - a.y) * (at - i), share };
}

/** How deep the orange is under a bridge: 0 in the open, 1 below the deck. */
export function diveAt(p: Point, decks: Point[]): number {
  let near = 9;
  for (const d of decks) near = Math.min(near, Math.max(Math.abs(p.x - d.x), Math.abs(p.y - d.y)));
  return clamp((0.85 - near) / 0.3);
}

/** The shore exactly as terrain.ts draws it. Building it takes some milliseconds, so keep one per map. */
export class Shore {
  readonly outlines: Point[][];
  readonly banks: { x: number; y: number; nx: number; ny: number; order: number; lake: boolean }[] = [];

  /** `banks` are places on the shore inside the grid with the direction to the water, in random order. */
  constructor(obs: Observation) {
    const { width, height } = obs, water = obs.stage2?.water ?? [];
    this.outlines = waterOutlines(water, width, height, OUTSIDE).map((o) => smoothOutline(o));
    const rows = waterRuns(water, height);
    for (const [n, line] of this.outlines.entries()) for (let i = 0; i < line.length; i += 3) {
      const p = line[i], a = line[(i || line.length) - 1], b = line[(i + 1) % line.length], length = far(a, b) || 1;
      if (p.x < 0.3 || p.y < 0.3 || p.x > width - 1.3 || p.y > height - 1.3) continue;
      let nx = (a.y - b.y) / length, ny = (b.x - a.x) / length;
      if (this.depth({ x: p.x + nx * 0.1, y: p.y + ny * 0.1 }) < 0) { nx = -nx; ny = -ny; }
      const in1 = { x: Math.round(p.x + nx * 0.6), y: Math.round(p.y + ny * 0.6) };
      const lake = (rows[in1.y] ?? []).some((r) => isLake(r) && in1.x >= r.l && in1.x <= r.r);
      this.banks.push({ x: p.x, y: p.y, nx, ny, lake, order: noise(`bank/${n}/${i}`) });
    }
    this.banks.sort((a, b) => a.order - b.order);
  }

  /** Distance to the shore, positive in the water. */
  depth(p: Point): number {
    let best = Infinity, inside = false;
    for (const line of this.outlines) for (let i = 0, j = line.length - 1; i < line.length; j = i++) {
      const a = line[j], b = line[i], dx = b.x - a.x, dy = b.y - a.y;
      const u = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1));
      best = Math.min(best, Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u));
      if (a.y > p.y !== b.y > p.y && p.x < a.x + (p.y - a.y) / dy * dx) inside = !inside;
    }
    return inside ? best : -best;
  }
}

export interface Reed extends Point { stems: number; nx: number; ny: number }
const REED_GROUPS = 12;

/** Groups of 3 or 5 stems on the sand, at least 1.3 from roads, farms and lots. */
export function reedPlaces(obs: Observation, shore: Shore): Reed[] {
  const all: Reed[] = [];
  for (const b of shore.banks) {
    if (all.length === REED_GROUPS) break;
    if (all.some((r) => far(r, b) < 2)) continue;
    all.push({ x: b.x, y: b.y, nx: b.nx, ny: b.ny, stems: noise(`reed/${b.order}`) < 0.5 ? 3 : 5 });
  }
  const used = usedCells(obs); // after the choice, so a road removes one group and moves none
  return all.filter((r) => used.every((c) => far(r, c) >= 1.3));
}

export interface Boat extends Point { angle: number; peg: Point }

/** A mooring at the lake, at least 1.4 from roads and lots. Null on maps without a lake or without a free shore. */
export function boatPlace(obs: Observation, shore: Shore): Boat | null {
  const used = usedCells(obs);
  for (const { x, y, nx, ny, lake } of shore.banks) {
    if (!lake) continue;
    const at = { x: x + nx * 0.42, y: y + ny * 0.42 }, angle = Math.atan2(nx, -ny);
    const c = Math.cos(angle) * 0.42, s = Math.sin(angle) * 0.42;
    if (shore.depth(at) < 0.34 || shore.depth({ x: at.x + c, y: at.y + s }) < 0.2 || shore.depth({ x: at.x - c, y: at.y - s }) < 0.2) continue;
    if (used.some((p) => far(p, at) < 1.4)) continue;
    return { ...at, angle, peg: { x: x - nx * 0.12 + c * 0.8, y: y - ny * 0.12 + s * 0.8 } };
  }
  return null;
}

/** The sandbar lies just above the point where one river becomes two. Null without a fork or with a road on it. */
export function sandbarPlace(obs: Observation): Point | null {
  const rows = waterRuns(obs.stage2?.water ?? [], obs.height);
  const y = rows.findIndex((r, i) => i > 0 && r.length === 2 && rows[i - 1].length === 1);
  if (y < 0) return null;
  const at = { x: (rows[y][0].r + rows[y][1].l) / 2, y: y - 1.08 };
  return obs.roads.some((p) => far(p, at) < 1) ? null : at;
}

// ---- Free cells ----
/** Cells inside the grid that are free, without bushes, in fields. The order is random and fixed for the map. */
export function fieldCells(obs: Observation, fields: Field[]): { cell: Point; field: Field }[] {
  const map = mapOf(obs);
  return treeCells(obs).flatMap((cell) => {
    const field = fields.find((f) => inField(f, cell, 0.4));
    return field && treesAt(map, cell).length === 0 ? [{ cell, field, order: noise(`${map}/scatter/${key(cell)}`) }] : [];
  }).sort((a, b) => a.order - b.order);
}

/** The first free cell of the map's fixed list, so the scarecrow moves only if something is built on it. */
export const scarecrowPlace = (cells: { cell: Point; field: Field }[]): { cell: Point; field: Field } | null =>
  cells.find(({ cell }) => cell.x > 0 && cell.y > 0) ?? null;

export const BIRD_DISTANCE = 2;
export interface Flock { field: number; cells: Point[] }

/** Three cells of one field at least 2 cells from every road, farm and lot. `keep` is preferred, `avoid` has the scarecrow. */
export function birdCells(obs: Observation, cells: { cell: Point; field: Field }[], keep: number | null, avoid: number | null): Flock | null {
  const used = usedCells(obs), groups = new Map<number, Point[]>();
  for (const { cell, field } of cells) {
    if (field.index === avoid || used.some((p) => far(p, cell) < BIRD_DISTANCE)) continue;
    const list = groups.get(field.index);
    if (list) list.push(cell); else groups.set(field.index, [cell]);
  }
  const order = [...groups.keys()].sort((a, b) => Number(b === keep) - Number(a === keep) || noise(`flock/${a}`) - noise(`flock/${b}`));
  for (const field of order) {
    const list = groups.get(field)!;
    for (const first of list) {
      const flock = list.filter((c) => far(c, first) < 2.3).slice(0, 3);
      if (flock.length === 3) return { field, cells: flock };
    }
  }
  return null;
}

// ---- Road use ----
export const SNAIL_WEEKS = 3;

/** Remembers when each road cell was last driven on. */
export class RoadUse {
  private last = new Map<string, number>();
  private tick = -1;

  /** Call for every observation. A jump of more than 60 ticks or back in time counts as use of every road. */
  note(obs: Observation): void {
    const gap = obs.tick - this.tick, now = obs.tick, old = this.last;
    if (gap === 0 && old.size === obs.roads.length) return;
    const known = this.tick >= 0 && gap >= 0 && gap <= 60;
    this.tick = now;
    this.last = new Map(obs.roads.map((p) => [key(p), known ? old.get(key(p)) ?? now : now]));
    const reach = gap <= 5 ? 0 : Math.ceil(gap / 2); // cells that a truck may have passed since the last look
    for (const { status, pos, from } of obs.cars) {
      if (status === "home") continue;
      if (reach) {
        for (const p of obs.roads) if (Math.max(Math.abs(p.x - pos.x), Math.abs(p.y - pos.y)) <= reach) this.last.set(key(p), now);
        continue;
      }
      for (const p of from ? [pos, from] : [pos]) if (this.last.has(key(p))) this.last.set(key(p), now);
    }
  }

  /** The road link that was empty for the longest time, at least 3 weeks. Objects and controls do not count. */
  quiet(obs: Observation, weekTicks = 600): Edge | null {
    const skip = new Set([...obs.houses.map((h) => h.pos), ...obs.buildings.map((b) => b.pos), ...(obs.stage2?.controls ?? []).map((c) => c.at)].map(key));
    let best: Edge | null = null, since = obs.tick - SNAIL_WEEKS * weekTicks + 0.5;
    for (const e of obs.edges) {
      const a = key(e.a), b = key(e.b);
      const used = Math.max(this.last.get(a) ?? Infinity, this.last.get(b) ?? Infinity);
      if (used < since && !skip.has(a) && !skip.has(b)) { best = e; since = used; }
    }
    return best;
  }
}

/** The snail goes along a link in 30 seconds and back in 30. Calm: it sits in the middle. */
export function snailAt({ a, b }: Edge, time: number, calm: boolean): Point & { angle: number } {
  const phase = (time / 30) % 2, back = !calm && phase >= 1, u = calm ? 0.5 : back ? 2 - phase : phase;
  const angle = Math.atan2(b.y - a.y, b.x - a.x) + (back ? Math.PI : 0);
  // It keeps to the right-hand lane, as trucks do.
  return { x: a.x + (b.x - a.x) * u - Math.sin(angle) * 0.13, y: a.y + (b.y - a.y) * u + Math.cos(angle) * 0.13, angle };
}

// ---- Everything that moves ----
interface Wave extends Point { fx: number; fy: number; phase: number }
interface Burst { trees: Tree[]; cell: Point; start: number }
interface Flight { from: Point[]; to: Point[] | null; start: number; length: number }

const BURST = 1.1, HAT = 1.5, WAVE_TIME = 5, DRIFT = 1; // seconds, seconds, seconds, cells
const FIREFLIES = 12, FIREFLY_START = 1 - 10 / 60, GUST_LEAVES = 40;

/** Keeps the places on one map, the road use and what happened lately. Make one per canvas. */
export class Nature {
  private layout = "";
  private water = "";
  private shore: Shore | null = null;
  private waves: Wave[] = [];
  private openWaves: Wave[] = [];
  private paths: Point[][] = [];
  private decks: Point[] = [];
  private boat: Boat | null = null;
  private lonelyOrange: Point | null = null;
  private fields: Field[] = [];
  private cells: { cell: Point; field: Field }[] = [];
  private bushes = new Map<string, Tree[]>(); // bushes on free cells inside the grid
  private flock: Flock | null = null;
  private flight: Flight | null = null;
  private bursts: Burst[] = [];
  private scarecrow: { cell: Point; field: Field } | null = null;
  private hat = -Infinity;
  private readonly use = new RoadUse();
  private snail: Edge | null = null;
  private lastTick = -1;
  private now = 0;

  /** Notes which roads are used. Call it with every observation, `update` calls it with the last one. */
  watch(obs: Observation): void { this.use.note(obs); }

  /**
   * Call before drawing. `now` is a clock in seconds that also runs on pause, because roads are built and the
   * scarecrow is clicked on pause.
   */
  update(obs: Observation, env: Env, now: number): void {
    this.now = now;
    const jumped = this.lastTick < 0 || obs.tick < this.lastTick || obs.tick - this.lastTick > 60;
    const layout = layoutKey(obs), changed = layout !== this.layout;
    if (obs.tick !== this.lastTick || changed) {
      this.use.note(obs);
      if (changed || obs.tick % 50 < obs.tick - this.lastTick || jumped) this.snail = this.use.quiet(obs);
    }
    this.lastTick = obs.tick;
    if (this.bursts.length > 0) this.bursts = this.bursts.filter((b) => now - b.start < BURST);
    if (this.flight && now - this.flight.start >= this.flight.length) this.flight = null;
    if (changed) {
      const same = layout.split(" ", 2).join() === this.layout.split(" ", 2).join(); // map and size
      this.layout = layout;
      this.place(obs, env, same && !jumped);
    }
  }

  private setWater(obs: Observation): Shore {
    const { water = [], map = "plain" } = obs.stage2 ?? {}, name = `${map} ${obs.width}x${obs.height} ${water.length}`;
    if (this.shore && name === this.water) return this.shore;
    this.water = name;
    const shore = this.shore = new Shore(obs), flow = flowOf(water, obs.height);
    this.waves = water.flatMap(({ x, y }) => { // the same waves as in terrain.ts, moved off the shore where needed
      const place = noise(`wave/${x}/${y}`);
      if (place > 0.3) return [];
      const at = { x: x - 0.12 + place, y: y + noise(`wave/${y}/${x}`) * 0.4 - 0.2 }, f = flow.get(key({ x, y }))!;
      const fits = (cx: number, cy: number): boolean => [-0.5, -0.25, 0, 0.25, 0.5].every((u) => shore.depth({ x: cx + f.x * u * DRIFT, y: cy + f.y * u * DRIFT }) > 0.22);
      for (const share of [0, 0.35, 0.7, 1]) {
        const cx = at.x + (x - at.x) * share, cy = at.y + (y - at.y) * share;
        if (fits(cx, cy)) return [{ x: cx, y: cy, fx: f.x, fy: f.y, phase: noise(`wave/${x}/${y}/phase`) }];
      }
      return [];
    });
    this.paths = water.length > 0 ? [driftPath(water, obs.height, 0), driftPath(water, obs.height, 1)].filter((p) => p.length > 0) : [];
    return shore;
  }

  private place(obs: Observation, env: Env, follows: boolean): void {
    const shore = this.setWater(obs), map = mapOf(obs), wet = new Set((obs.stage2?.water ?? []).map(key));
    this.decks = obs.roads.filter((p) => wet.has(key(p)));
    this.openWaves = this.waves.filter((w) => this.decks.every((d) => Math.max(Math.abs(d.x - w.x), Math.abs(d.y - w.y)) > 1.1));
    this.boat = boatPlace(obs, shore);
    const used = usedCells(obs);
    const bank = shore.banks.find((b) => used.every((c) => far(b, c) > 1.2) && (!this.boat || far(this.boat, b) > 1.5));
    this.lonelyOrange = bank ? { x: bank.x + bank.nx * 0.16, y: bank.y + bank.ny * 0.16 } : null;
    this.fields = fieldsOf(map, obs.width, obs.height);
    this.cells = fieldCells(obs, this.fields);
    this.scarecrow = scarecrowPlace(this.cells);

    if (follows) for (const p of obs.roads) {
      const trees = this.bushes.get(key(p));
      if (trees) this.bursts.push({ trees, cell: p, start: this.now });
    }
    this.bushes = new Map(treeCells(obs).flatMap((c): [string, Tree[]][] => { const t = treesAt(map, c); return t.length > 0 ? [[key(c), t]] : []; }));

    const before = this.flock;
    const next = birdCells(obs, this.cells, before?.field ?? null, this.scarecrow?.field.index ?? null);
    const stays = before && before.cells.every((c) => used.every((p) => far(p, c) >= BIRD_DISTANCE));
    if (follows && stays) return;
    this.flock = next;
    this.flight = null;
    if (follows && before && !env.calm) {
      const way = next ? far(before.cells[0], next.cells[0]) : 12;
      this.flight = { from: before.cells, to: next?.cells ?? null, start: this.now, length: Math.min(6, Math.max(1.6, way / 4)) };
    }
  }

  /** True while something moves on the clock `now`. The board must then be drawn even on pause. */
  get busy(): boolean { return this.bursts.length > 0 || this.flight !== null || this.now - this.hat < HAT; }

  /** True if `p`, in cells, is on the scarecrow. */
  hitsScarecrow(p: Point): boolean {
    const cell = this.scarecrow?.cell;
    return cell !== undefined && Math.abs(p.x - cell.x) < 0.36 && Math.abs(p.y - cell.y + 0.02) < 0.44;
  }

  /** The scarecrow lifts its hat for 1.5 seconds. */
  greet(now: number): void { this.now = now; this.hat = now; }

  /** Layer `ground`, after the water and before the roads: sandbar and reeds. */
  shoreline(ctx: Ctx, obs: Observation, _env: Env): void {
    if (!obs.stage2) return;
    const shore = this.setWater(obs), bar = sandbarPlace(obs), boat = boatPlace(obs, shore);
    ctx.save();
    if (bar) drawSandbar(ctx, bar);
    drawReeds(ctx, reedPlaces(obs, shore).filter((r) => !boat || far(r, boat) > 1.1));
    ctx.restore();
  }

  /** Layer `belowCars`. Waves, orange, boat, leaning trees, scarecrow, snail. */
  below(ctx: Ctx, obs: Observation, env: Env): void {
    ctx.save();
    this.drawWaves(ctx, env);
    this.drawOrange(ctx, env);
    if (this.boat) drawBoat(ctx, this.boat, env.calm ? 0 : Math.sin(env.time * 1.3) * Math.PI / 60);
    this.drawWind(ctx, obs, env);
    if (this.scarecrow) drawScarecrow(ctx, this.scarecrow.cell, this.hatLift(env.calm));
    if (this.snail) drawSnail(ctx, snailAt(this.snail, env.time, env.calm));
    ctx.restore();
  }

  /** Layer `aboveCars`, below motorways and orders. Torn leaves, leaves in the wind, flying birds, fireflies. */
  above(ctx: Ctx, obs: Observation, env: Env): void {
    ctx.save();
    for (const b of this.bursts) this.drawBurst(ctx, b, env.calm);
    if (!env.calm) this.drawGustLeaves(ctx, obs, env);
    if (this.flight) this.drawFlight(ctx, this.flight, obs);
    this.drawFireflies(ctx, env);
    ctx.restore();
  }

  private hatLift(calm: boolean): number {
    const age = this.now - this.hat;
    if (age < 0 || age >= HAT) return 0;
    return calm ? 1 : clamp(Math.min(age / 0.25, (HAT - age) / 0.35));
  }

  private drawWaves(ctx: Ctx, env: Env): void {
    const levels: number[][] = [[], [], [], []]; // x and y of the middle of a wave, by opacity
    for (const w of this.openWaves) {
      if (env.calm) { levels[3].push(w.x, w.y); continue; }
      if (w.fx === 0 && w.fy === 0) {
        const swing = env.time * 1.1 + w.phase * FULL;
        levels[3].push(w.x + Math.sin(swing) * 0.05, w.y + Math.cos(swing * 0.8) * 0.03);
        continue;
      }
      for (const half of [0, 0.5]) { // two waves share a place, one fades in while the other fades out
        const u = (env.time / WAVE_TIME + w.phase + half) % 1, level = Math.floor(Math.sin(u * Math.PI) * 4.4) - 1;
        if (level >= 0) levels[Math.min(3, level)].push(w.x + w.fx * (u - 0.5) * DRIFT, w.y + w.fy * (u - 0.5) * DRIFT);
      }
    }
    ctx.strokeStyle = FOAM;
    ctx.lineWidth = 0.034;
    ctx.lineCap = "round";
    levels.forEach((points, level) => {
      if (points.length === 0) return;
      ctx.beginPath();
      for (let i = 0; i < points.length; i += 2) {
        const left = points[i] - 0.18, y = points[i + 1];
        ctx.moveTo(left, y);
        ctx.quadraticCurveTo(left + 0.09, y - 0.09, left + 0.18, y);
        ctx.quadraticCurveTo(left + 0.27, y + 0.09, left + 0.36, y);
      }
      ctx.globalAlpha = 0.13 * (level + 1);
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
    ctx.lineCap = "butt";
  }

  private drawOrange(ctx: Ctx, env: Env): void {
    if (env.calm) { if (this.lonelyOrange) floatingOrange(ctx, this.lonelyOrange, 0.09, 0.4, 0); return; }
    const at = driftAt(this.paths, env.time);
    if (!at) return;
    const dive = diveAt(at, this.decks), size = Math.min(clamp(at.share * 25), clamp((1 - at.share) * 25)) * (1 - dive);
    if (dive > 0 && dive < 1) { // a ring where it goes down and comes up
      ctx.beginPath();
      ctx.ellipse(at.x, at.y, 0.1 + dive * 0.12, 0.07 + dive * 0.09, 0, 0, FULL);
      ctx.strokeStyle = `rgba(255,232,190,${0.6 * (1 - dive)})`;
      ctx.lineWidth = 0.03;
      ctx.stroke();
    }
    if (size > 0.05) floatingOrange(ctx, at, 0.095 * size, env.time * 0.5, Math.sin(env.time * 2) * 0.012);
  }

  /** The gust: crowns near its front move to the right over their roots, which stay in the cached ground. */
  private drawWind(ctx: Ctx, obs: Observation, env: Env): void {
    const front = env.calm ? null : gustFront(env.weekPart, obs.width);
    if (front === null) return;
    const leaning: Tree[] = [];
    for (const list of this.bushes.values()) for (const t of list) {
      const lean = gustAt(front, t.x);
      if (lean > 0.06) leaning.push({ ...t, x: t.x + lean * 0.085, y: t.y + lean * 0.02 });
    }
    if (leaning.length > 0) bushes(ctx, leaning);
  }

  private drawGustLeaves(ctx: Ctx, obs: Observation, env: Env): void {
    const front = gustFront(env.weekPart, obs.width);
    if (front === null) return;
    ctx.beginPath();
    for (let i = 0; i < Math.min(GUST_LEAVES, this.cells.length); i++) {
      const { x, y } = this.cells[Math.floor(i * this.cells.length / GUST_LEAVES)].cell, age = (front - x) / 8;
      if (age <= 0 || age >= 1) continue;
      leaf(ctx, x + age * 3.4, y + Math.sin(age * 7 + i) * 0.3 - age * 0.4, age * 9 + i, 0.12 * Math.sin(age * Math.PI));
    }
    ctx.fillStyle = "#c98a3c";
    ctx.fill();
  }

  private drawBurst(ctx: Ctx, { trees, cell, start }: Burst, calm: boolean): void {
    const age = clamp((this.now - start) / BURST);
    if (calm) { // the bush fades on its place
      ctx.globalAlpha = 1 - age;
      bushes(ctx, trees);
      ctx.globalAlpha = 1;
      return;
    }
    const turn = noise(`burst/${key(cell)}`) * FULL, out = 1 - (1 - age) ** 2;
    ctx.globalAlpha = 1 - age ** 2;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const angle = turn + i * FULL / 5, r = 0.15 + out * (0.5 + noise(`burst/${key(cell)}/${i}`) * 0.25);
      leaf(ctx, cell.x + Math.cos(angle) * r, cell.y + Math.sin(angle) * r + age * age * 0.15, angle + age * 5, 0.09);
    }
    ctx.fillStyle = "#a6c052";
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  private drawFlight(ctx: Ctx, { from, to, start, length }: Flight, obs: Observation): void {
    const share = clamp((this.now - start) / length);
    from.forEach((a, i) => {
      const u = clamp(share * 1.15 - i * 0.05), away = a.x < obs.width / 2 ? -1 : 1;
      const b = to?.[i] ?? { x: a.x + away * 12, y: a.y - 9 }, ease = u * u * (3 - 2 * u);
      const height = Math.sin(u * Math.PI) * 0.6 + (to ? 0 : u);
      const x = a.x + (b.x - a.x) * ease, y = a.y + (b.y - a.y) * ease;
      ctx.globalAlpha = to ? 1 : 1 - u ** 4;
      fillDisc(ctx, x + height * 0.4, y + height * 0.6, 0.06, shadeColor(0.3));
      flyingBird(ctx, x, y - height * 0.5, Math.atan2(b.y - a.y, b.x - a.x), Math.sin(this.now * 17 + i * 2));
    });
    ctx.globalAlpha = 1;
  }

  private drawFireflies(ctx: Ctx, env: Env): void {
    if (env.weekPart <= FIREFLY_START) return;
    const fade = clamp((env.weekPart - FIREFLY_START) * 60);
    for (let i = 0; i < Math.min(FIREFLIES, this.cells.length); i++) {
      const { x, y } = this.cells[Math.floor((i + 0.5) * this.cells.length / FIREFLIES)].cell, t = env.calm ? 0 : env.time;
      const light = env.calm ? 0.85 : 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 1.4 + i * 2.4)) ** 2;
      const px = x + Math.sin(t * 0.37 + i * 1.7) * 0.28, py = y + Math.cos(t * 0.29 + i * 2.3) * 0.22;
      ctx.globalAlpha = 0.2 * light * fade;
      fillDisc(ctx, px, py, 0.15, "#e6f29a");
      ctx.globalAlpha = light * fade;
      fillDisc(ctx, px, py, 0.036, "#f6ffc4");
    }
    ctx.globalAlpha = 1;
  }
}

// ---- Single drawings ----
/** Adds a pointed leaf to the path. */
function leaf(ctx: Ctx, x: number, y: number, angle: number, r: number): void {
  const c = Math.cos(angle) * r, s = Math.sin(angle) * r;
  ctx.moveTo(x - c, y - s);
  ctx.quadraticCurveTo(x + s * 0.8, y - c * 0.8, x + c, y + s);
  ctx.quadraticCurveTo(x - s * 0.8, y + c * 0.8, x - c, y - s);
}

function floatingOrange(ctx: Ctx, { x, y }: Point, r: number, turn: number, bob: number): void {
  ctx.beginPath();
  ctx.ellipse(x, y + r * 0.3, r * 1.5, r * 1.15, 0, 0, FULL);
  ctx.fillStyle = "rgba(255,232,190,.3)";
  ctx.fill();
  fillDisc(ctx, x, y + bob, r, FRUIT);
  fillDisc(ctx, x - r * 0.3, y + bob - r * 0.32, r * 0.34, FRUIT_LIGHT);
  ctx.beginPath();
  leaf(ctx, x + Math.cos(turn) * r * 0.75, y + bob + Math.sin(turn) * r * 0.75, turn + 0.5, r * 0.72);
  ctx.fillStyle = LEAF;
  ctx.fill();
}

function drawReeds(ctx: Ctx, reeds: Reed[]): void {
  const stems = reeds.flatMap(({ x, y, stems: n, nx, ny }) => Array.from({ length: n }, (_, i) => {
    const side = i - (n - 1) / 2, wild = noise(`stem/${x.toFixed(2)}/${i}`);
    const foot = { x: x - ny * side * 0.085 + nx * (wild - 0.5) * 0.08, y: y + nx * side * 0.085 + ny * (wild - 0.5) * 0.08 };
    return { ...foot, tx: foot.x + side * 0.035 + 0.02, ty: foot.y - 0.2 - wild * 0.1 };
  }));
  ctx.lineCap = "round";
  const lines = (color: string, width: number, from: number, to: number, dx = 0): void => {
    ctx.beginPath();
    for (const s of stems) {
      ctx.moveTo(s.x + (s.tx - s.x) * from + dx, s.y + (s.ty - s.y) * from + dx);
      ctx.lineTo(s.x + (s.tx - s.x) * to + dx, s.y + (s.ty - s.y) * to + dx);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  lines(shadeColor(0.22), 0.04, 0, 0.9, 0.05);
  lines("#7f9448", 0.026, 0, 1);
  lines("#8a5238", 0.044, 0.68, 0.92);
  ctx.lineCap = "butt";
}

function drawSandbar(ctx: Ctx, { x, y }: Point): void {
  const shape = (grow: number, color: string): void => {
    ctx.beginPath();
    ctx.ellipse(x, y, 0.56 + grow, 0.17 + grow, 0.06, 0, FULL);
    ctx.ellipse(x + 0.16, y + 0.1, 0.3 + grow, 0.15 + grow, -0.2, 0, FULL);
    ctx.fillStyle = color;
    ctx.fill();
  };
  shape(0.1, "rgba(150,188,170,.5)");
  shape(0.035, "rgba(255,232,190,.75)");
  shape(0, SAND);
  ctx.lineCap = "round";
  for (const [color, width, d] of [[shadeColor(0.3), 0.06, 0.03], ["#7b5a3b", 0.055, 0]] as const) {
    ctx.beginPath(); // two snags with one branch each
    ctx.moveTo(x - 0.38 + d, y + 0.04 + d); ctx.lineTo(x - 0.08 + d, y - 0.1 + d);
    ctx.moveTo(x - 0.22 + d, y - 0.03 + d); ctx.lineTo(x - 0.24 + d, y - 0.17 + d);
    ctx.moveTo(x + 0.1 + d, y + 0.12 + d); ctx.lineTo(x + 0.38 + d, y + 0.03 + d);
    ctx.moveTo(x + 0.26 + d, y + 0.07 + d); ctx.lineTo(x + 0.33 + d, y + 0.17 + d);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.lineCap = "butt";
}

function drawBoat(ctx: Ctx, boat: Boat, sway: number): void {
  const c = Math.cos(boat.angle + sway), s = Math.sin(boat.angle + sway);
  ctx.beginPath(); // the rope and its peg
  ctx.moveTo(boat.peg.x, boat.peg.y);
  ctx.lineTo(boat.x + c * 0.36, boat.y + s * 0.36);
  ctx.strokeStyle = "#e9dcbb";
  ctx.lineWidth = 0.022;
  ctx.stroke();
  fillDisc(ctx, boat.peg.x, boat.peg.y, 0.045, WOOD_DARK);
  ctx.save();
  ctx.transform(c, s, -s, c, boat.x, boat.y);
  const hull = (grow: number, color: string): void => {
    ctx.beginPath();
    ctx.moveTo(-0.33 - grow, -0.12 - grow);
    ctx.quadraticCurveTo(0.2, -0.19 - grow, 0.42 + grow, 0);
    ctx.quadraticCurveTo(0.2, 0.19 + grow, -0.33 - grow, 0.12 + grow);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  hull(0.05, shadeColor(0.4));
  hull(0, "#8d6a42");
  hull(-0.035, WOOD_DARK);
  for (const x of [-0.24, -0.02]) { // two crates
    ctx.fillStyle = WOOD;
    ctx.fillRect(x, -0.085, 0.18, 0.17);
    ctx.beginPath();
    for (const [dx, dy] of [[0.05, -0.04], [0.13, -0.035], [0.05, 0.04], [0.13, 0.045]]) dot(ctx, x + dx, dy, 0.035);
    ctx.fillStyle = FRUIT;
    ctx.fill();
  }
  ctx.restore();
}

function flyingBird(ctx: Ctx, x: number, y: number, angle: number, flap: number): void {
  const c = Math.cos(angle), s = Math.sin(angle), span = 0.24 * (0.55 + 0.45 * Math.abs(flap));
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ctx.moveTo(x + c * 0.07, y + s * 0.07);
    ctx.lineTo(x - s * span * side - c * 0.06, y + c * span * side - s * 0.06);
    ctx.lineTo(x - c * 0.06, y - s * 0.06);
  }
  ctx.fillStyle = "#8d6f62";
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x, y, 0.12, 0.045, angle, 0, FULL);
  ctx.fillStyle = "#6b4f52";
  ctx.fill();
}

/** `lift` is 0 with the hat on and 1 with the hat raised. */
export function drawScarecrow(ctx: Ctx, { x, y }: Point, lift: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(0.82, 0.82);
  ctx.beginPath();
  ctx.ellipse(0.2, 0.4, 0.3, 0.07, 0.32, 0, FULL);
  ctx.fillStyle = shadeColor(0.36);
  ctx.fill();
  const hand = { x: 0.3 - lift * 0.1, y: 0.04 - lift * 0.33 }; // the right arm follows the hat
  ctx.lineCap = "round";
  const line = (points: number[][], width: number, color: string): void => {
    ctx.beginPath();
    for (const [px, py] of points) ctx.lineTo(px, py);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  line([[0, 0.36], [0, -0.05]], 0.055, WOOD_DARK);
  line([[-0.32, 0.05], [0, 0.03]], 0.04, WOOD_DARK);
  line([[0.06, 0.04], [hand.x, hand.y]], 0.04, WOOD_DARK);
  line([[-0.24, 0.05], [0, 0.05]], 0.1, "#a4553f"); // sleeves
  line([[0, 0.05], [hand.x * 0.8, 0.05 + (hand.y - 0.05) * 0.8]], 0.1, "#a4553f");
  ctx.beginPath();
  ctx.moveTo(-0.1, 0); ctx.lineTo(0.1, 0); ctx.lineTo(0.14, 0.24); ctx.lineTo(-0.14, 0.24);
  ctx.fillStyle = "#a4553f";
  ctx.fill();
  line([[-0.05, 0.13], [0.03, 0.13]], 0.05, "#7c3a34"); // a patch
  ctx.fillStyle = "#8d6a42"; // the crate
  ctx.fillRect(-0.14, -0.25, 0.28, 0.24);
  ctx.fillStyle = WOOD;
  for (const top of [-0.24, -0.165, -0.09]) ctx.fillRect(-0.13, top, 0.26, 0.06);
  ctx.beginPath();
  dot(ctx, -0.055, -0.14, 0.02);
  dot(ctx, 0.055, -0.14, 0.02);
  ctx.fillStyle = WOOD_DARK;
  ctx.fill();
  line([[-0.04, -0.065], [0.04, -0.065]], 0.02, WOOD_DARK);
  ctx.translate(lift * 0.13, -0.25 - lift * 0.15);
  ctx.rotate(lift * 0.4);
  ctx.beginPath(); // the straw hat
  ctx.ellipse(0, 0, 0.23, 0.055, 0, 0, FULL);
  ctx.fillStyle = "#d9a24a";
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(-0.11, -0.13, 0.22, 0.13, [0.06, 0.06, 0.01, 0.01]);
  ctx.fillStyle = "#f0c468";
  ctx.fill();
  ctx.fillStyle = "#7b5a3b";
  ctx.fillRect(-0.11, -0.045, 0.22, 0.03);
  ctx.restore();
}

function drawSnail(ctx: Ctx, { x, y, angle }: Point & { angle: number }): void {
  const c = Math.cos(angle), s = Math.sin(angle);
  ctx.save();
  ctx.transform(c, s, -s, c, x, y);
  ctx.beginPath();
  ctx.ellipse(0.02, 0, 0.12, 0.035, 0, 0, FULL);
  ctx.fillStyle = "#d9c9a4";
  ctx.fill();
  ctx.beginPath(); // horns
  ctx.moveTo(0.11, 0); ctx.lineTo(0.17, -0.035);
  ctx.moveTo(0.11, 0); ctx.lineTo(0.17, 0.035);
  ctx.strokeStyle = "#d9c9a4";
  ctx.lineWidth = 0.014;
  ctx.stroke();
  fillDisc(ctx, -0.02, 0, 0.068, "#8a5a34");
  ctx.beginPath();
  ctx.arc(-0.02, 0, 0.036, 0, 4.4);
  ctx.strokeStyle = "#d8a76c";
  ctx.lineWidth = 0.016;
  ctx.stroke();
  ctx.beginPath(); // a piece of peel on the shell
  ctx.arc(-0.02, 0, 0.07, 2.2, 4.1);
  ctx.strokeStyle = FRUIT;
  ctx.lineWidth = 0.035;
  ctx.stroke();
  ctx.restore();
}
