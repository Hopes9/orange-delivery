// Drawings of player mode on top of the board: planned roads, cells to erase, places for items. In cell units.
import type { Observation, Point } from "../src/types.ts";
import { box, disc, drawDeck, label } from "./draw.ts";
import { BAD, CREAM, font, GOOD, INK, plate } from "./detail/look.ts";
import { key, motorwayControl, samePoint } from "./geometry.ts";
import { calm, swell } from "./motion.ts";
import type { Connections } from "./network.ts";
import type { RoadPlan } from "./play.ts";

type Ctx = CanvasRenderingContext2D;
const BRIDGE = "#8fd6da";

/** A text near `at` that stays on the board. */
function tag(ctx: Ctx, obs: Observation, at: Point, text: string, bad: boolean): void {
  ctx.font = font(0.42, 800); // as in label()
  const w = ctx.measureText(text).width + 0.5, h = 0.72;
  const x = Math.min(obs.width - 0.6 - w, Math.max(-0.4, at.x - w / 2));
  const y = at.y < 1.6 ? at.y + 0.7 : at.y - 0.7 - h;
  if (bad) box(ctx, { x, y, w, h }, 0.2, BAD, 0.07);
  plate(ctx, { x, y, w, h }, 0.026);
  label(ctx, text, x + w / 2, y + h / 2 + 0.02, 0.42, bad ? "#a01f22" : INK);
}

function ring(ctx: Ctx, { x, y }: Point, r: number, color: string, width = 0.09): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function cross(ctx: Ctx, { x, y }: Point, r: number, color: string): void {
  ctx.beginPath();
  for (const side of [-1, 1]) { ctx.moveTo(x - r, y - r * side); ctx.lineTo(x + r, y + r * side); }
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.13;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";
}

/** The planned road. Cells that cost a tile have a dot, bridge cells are blue. `text` is the cost or the reason. */
export function drawRoadPlan(ctx: Ctx, obs: Observation, path: Point[], plan: RoadPlan, text: string): void {
  const bad = plan.error !== null, last = path[path.length - 1];
  const wet = new Set(plan.water.map(key)), known = new Set(obs.roads.map(key));
  const line = (color: string, width: number, dash: number[]): void => {
    ctx.beginPath();
    for (const p of path) ctx.lineTo(p.x, p.y);
    ctx.setLineDash(dash);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = "butt";
  };
  if (path.length > 1) {
    ctx.globalAlpha = 0.75;
    line(INK, 0.64, []);
    ctx.globalAlpha = 0.9;
    line(bad ? BAD : GOOD, 0.5, bad ? [0.02, 0.5] : []);
    ctx.globalAlpha = 1;
  }
  for (const p of path) if (!known.has(key(p))) disc(ctx, p, wet.has(key(p)) ? 0.15 : 0.08, wet.has(key(p)) ? BRIDGE : INK);
  ring(ctx, path[0], 0.3, bad ? BAD : CREAM);
  if (bad) cross(ctx, last, 0.2, CREAM); else ring(ctx, last, 0.3, CREAM);
  if (text) tag(ctx, obs, last, text, bad);
}

/** A closed lock on a dark plate: this road stays. */
function lock(ctx: Ctx, { x, y }: Point): void {
  disc(ctx, { x, y }, 0.33, INK);
  ctx.beginPath();
  ctx.arc(x, y - 0.05, 0.095, Math.PI, 0);
  ctx.strokeStyle = CREAM;
  ctx.lineWidth = 0.06;
  ctx.stroke();
  box(ctx, { x: x - 0.15, y: y - 0.05, w: 0.3, h: 0.22 }, 0.05, CREAM);
}

/** The cell of the keyboard: four corners, so that it differs from the ring of the mouse. */
export function drawCursor(ctx: Ctx, { x, y }: Point): void {
  ctx.beginPath();
  for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    ctx.moveTo(x + i * 0.62, y + j * 0.3);
    ctx.lineTo(x + i * 0.62, y + j * 0.62);
    ctx.lineTo(x + i * 0.3, y + j * 0.62);
  }
  ctx.lineCap = ctx.lineJoin = "round";
  for (const [color, width] of [[INK, 0.22], [CREAM, 0.11]] as const) { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); }
  ctx.lineCap = "butt";
}

/** Cells to erase. The ones that have to stay get a lock. */
export function drawErasePlan(ctx: Ctx, obs: Observation, cells: Point[], free: Point[], text: string): void {
  const going = new Set(free.map(key));
  const roads = new Set(obs.roads.map(key));
  for (const p of free) { ctx.globalAlpha = 0.55; disc(ctx, p, 0.42, BAD); ctx.globalAlpha = 1; cross(ctx, p, 0.15, CREAM); }
  for (const p of cells) if (!going.has(key(p)) && roads.has(key(p))) lock(ctx, p);
  if (text) tag(ctx, obs, cells[cells.length - 1], text, false);
}

/** Farms without a way to a market of their color, and entrances of markets that no farm of their color reaches. */
export function drawUnconnected(ctx: Ctx, obs: Observation, { farms, markets }: Connections): void {
  const lonely = [...obs.houses.filter((h) => !farms.has(h.id)), ...obs.buildings.filter((b) => !markets.has(b.id))];
  for (const { pos } of lonely) ring(ctx, pos, 0.56, "rgba(51,35,58,.8)", 0.13);
  ctx.setLineDash([0.16, 0.12]);
  for (const { pos } of lonely) ring(ctx, pos, 0.56, GOOD, 0.08);
  ctx.setLineDash([]);
}

/** A rejected road stays for a moment and shakes, `share` is the elapsed part. The cell in the way is red. */
export function drawRefused(ctx: Ctx, obs: Observation, path: Point[], plan: RoadPlan | null, cell: Point | null, share: number): void {
  ctx.save();
  ctx.globalAlpha = 1;
  if (!calm()) ctx.translate(Math.sin(share * Math.PI * 7) * 0.1 * (1 - share), 0);
  if (plan && path.length > 1) drawRoadPlan(ctx, obs, path, plan, "");
  ctx.restore();
  if (!cell) return;
  ctx.globalAlpha = calm() ? 0.8 : 0.35 + 0.6 * swell(share * 2 % 1);
  box(ctx, { x: cell.x - 0.5, y: cell.y - 0.5, w: 1, h: 1 }, 0.16, "#ff2f22");
  ctx.globalAlpha = 1;
  cross(ctx, cell, 0.22, CREAM);
}

/** A light runs along a new way from a farm to its market. In the calm version the whole way lights up once. */
export function drawWave(ctx: Ctx, points: Point[], share: number): void {
  const parts = calm() ? 1 : 10, long = 28; // points in the light
  const head = share * (points.length + long);
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = "#fff3bf";
  ctx.lineWidth = 0.3;
  for (let i = 0; i < parts; i++) {
    const first = calm() ? 0 : Math.max(0, Math.round(head - long + i * long / parts)), end = calm() ? points.length : Math.round(head - long + (i + 1) * long / parts) + 1;
    const piece = points.slice(first, Math.max(first, end));
    if (piece.length < 2) continue;
    ctx.globalAlpha = calm() ? 0.6 * swell(share) : 0.85 * swell((i + 1) / (parts + 1));
    ctx.beginPath();
    for (const p of piece) ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.lineCap = "butt";
}

/** Every place where the item of the tool fits. */
export function drawPlaces(ctx: Ctx, places: Point[]): void {
  for (const p of places) { ring(ctx, p, 0.42, INK, 0.17); ring(ctx, p, 0.42, GOOD); }
}

export function drawHover(ctx: Ctx, obs: Observation, cell: Point, text: string, bad: boolean): void {
  ring(ctx, cell, 0.38, INK, 0.16);
  ring(ctx, cell, 0.38, bad ? BAD : CREAM, 0.08);
  if (text) tag(ctx, obs, cell, text, bad);
}

export function drawMotorwayPlan(ctx: Ctx, obs: Observation, from: Point, to: Point, text: string, bad: boolean): void {
  if (!samePoint(from, to)) drawDeck(ctx, { from, to }, motorwayControl(from, to, obs.width, obs.height), bad ? 0.3 : 0.7);
  disc(ctx, from, 0.26, INK);
  disc(ctx, from, 0.19, GOOD);
  drawHover(ctx, obs, to, text, bad);
}
