// Hints on the board: hover cards, outlines of a network or a trip, alerts at the edge, the guide of the first game, and the
// oranges of a victory. Units are cells. Every drawing belongs to the layer above the motorways and changes nothing but `ctx`.
import type { Building, Car, Color, House, Observation, Point } from "../../src/types.ts";
import { box, disc, mark } from "../draw.ts";
import { blockBox, key, lotBox, middle, pinLimit, samePoint } from "../geometry.ts";
import type { Box } from "../geometry.ts";
import { noise } from "../terrain.ts";
import { BAD, CREAM, font, FRUIT, FRUIT_DARK, FRUIT_LIT, GOOD, INK, LEAF, PAINT, plate } from "./look.ts";

type Ctx = CanvasRenderingContext2D;
export interface Env {
  time: number; tick: number; week: number; weekPart: number; calm: boolean; view: Box;
  px: number; // cells per CSS pixel. Texts have a size in pixels, so they stay readable when the cells are small
}

const NETWORK: Record<Color, string> = { red: "красная", blue: "синяя", green: "зелёная", yellow: "жёлтая", purple: "фиолетовая" }; // panel.ts

const centre = ({ x, y, w, h }: Box): Point => ({ x: x + w / 2, y: y + h / 2 });
const overlap = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const marketAt = (obs: Observation, p: Point): Building | null =>
  obs.buildings.find((b) => (b.cells ?? [b.pos]).some((c) => samePoint(c, p))) ?? null;
const homeOf = (obs: Observation, car: Car): House | undefined => obs.houses.find((h) => h.id === car.houseId);

function circle(ctx: Ctx, { x, y }: Point, r: number, color: string, width: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function fruit(ctx: Ctx, { x, y }: Point, r: number, turn: number): void {
  disc(ctx, { x, y }, r * 1.1, FRUIT_DARK);
  disc(ctx, { x, y }, r, FRUIT);
  disc(ctx, { x: x - r * 0.3, y: y - r * 0.32 }, r * 0.34, FRUIT_LIT); // the light does not turn with the fruit
  ctx.beginPath();
  ctx.ellipse(x + Math.cos(turn) * r * 0.55, y + Math.sin(turn) * r * 0.55, r * 0.42, r * 0.22, turn + 0.6, 0, Math.PI * 2);
  ctx.fillStyle = LEAF;
  ctx.fill();
}

// ---- Places of labels ----
/**
 * A box of the size `size` next to `around`, inside `view`. Of eight places it takes the one that covers the least of `taken`.
 * The first places win a tie.
 */
export function placeBox(around: Box, size: { w: number; h: number }, view: Box, taken: Box[], gap: number): Box {
  const { x: cx, y: cy } = centre(around), { w, h } = size;
  const up = around.y - gap - h, down = around.y + around.h + gap, left = around.x - gap - w, right = around.x + around.w + gap;
  const places = [[cx - w / 2, up], [cx - w / 2, down], [right, cy - h / 2], [left, cy - h / 2], [right, up], [left, up], [right, down], [left, down]];
  let best: Box | null = null, least = Infinity;
  for (const [px, py] of places) {
    const x = Math.max(view.x + gap / 2, Math.min(view.x + view.w - w - gap / 2, px));
    const y = Math.max(view.y + gap / 2, Math.min(view.y + view.h - h - gap / 2, py));
    const spot = { x, y, w, h };
    const cost = overlap(spot, around) * 3 + taken.reduce((sum, t) => sum + overlap(spot, t), 0);
    if (cost < least - 1e-6) { best = spot; least = cost; }
  }
  return best!;
}

interface Card { title: string; line?: string; color?: Color; bad?: boolean }

/** A wooden card with a title and one line. `color` puts the network mark in front of the title. Returns its box. */
function drawCard(ctx: Ctx, { title, line, color, bad }: Card, around: Box, { view, px }: Env, taken: Box[] = []): Box {
  const pad = 9 * px, icon = color ? 19 * px : 0;
  const titleFont = font(14 * px), lineFont = font(13 * px, 600);
  ctx.font = titleFont;
  let w = ctx.measureText(title).width + icon;
  ctx.font = lineFont;
  if (line) w = Math.max(w, ctx.measureText(line).width);
  const size = { w: w + pad * 2, h: (line ? 47 : 28) * px };
  const spot = placeBox(around, size, view, taken, 7 * px);
  if (bad) box(ctx, spot, 7 * px, BAD, 2.5 * px);
  plate(ctx, spot, px);
  if (color) mark(ctx, color, spot.x + pad + 5.5 * px, spot.y + 14 * px, 5.5 * px, PAINT[color].side);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic"; // Safari puts "middle" 4 pixels higher than Chrome
  ctx.fillStyle = INK;
  ctx.font = titleFont;
  ctx.fillText(title, spot.x + pad + icon, spot.y + 19 * px);
  if (line) {
    ctx.fillStyle = bad ? "#a01f22" : "#6b3a2c";
    ctx.font = lineFont;
    ctx.fillText(line, spot.x + pad, spot.y + 37.5 * px);
  }
  return spot;
}

// ---- Hover: a market (idea 83) ----
/** Trucks that carry an order of this market now. */
export const underWay = (obs: Observation, id: number): number => obs.cars.filter((c) => c.status === "toBuilding" && c.targetId === id).length;

export function marketText(obs: Observation, b: Building): { title: string; line: string } {
  return {
    title: `${b.kind === "circle" ? "Соковый цех" : "Рынок"}, ${NETWORK[b.color]} сеть`,
    line: `Заказы ${b.pins} из ${pinLimit(b)}, в пути ${underWay(obs, b.id)}`,
  };
}

/** The card of the market under `cell`. Returns whether there is one, so the caller can leave out its own hover ring. */
export function drawMarketCard(ctx: Ctx, obs: Observation, cell: Point, env: Env): boolean {
  const b = marketAt(obs, cell);
  if (!b) return false;
  ctx.save();
  const block = blockBox(b);
  box(ctx, block, b.kind === "circle" ? block.w / 2 : 0.16, "rgba(255,243,217,.2)", 0.05);
  drawCard(ctx, { ...marketText(obs, b), color: b.color, bad: b.pins > pinLimit(b) }, block, env);
  ctx.restore();
  return true;
}

// ---- Hover: a loaded truck (idea 88) ----
/** Where the trucks are on the screen: `life.drive.poses(tick)`. */
type Places = ReadonlyMap<number, Point>;

/** The loaded truck closest to `p`, not farther than `reach`, or null. */
export function loadedTruckAt(obs: Observation, p: Point, places: Places, reach = 0.5): Car | null {
  let best: Car | null = null, least = reach;
  for (const car of obs.cars) {
    if (car.status !== "toBuilding") continue;
    const at = places.get(car.id);
    if (!at) continue; // still in its farm
    const far = Math.hypot(at.x - p.x, at.y - p.y);
    if (far < least) { best = car; least = far; }
  }
  return best;
}

/** Outlines the farm and the market of a loaded truck and joins them with a thin dashed line. */
export function drawTrip(ctx: Ctx, obs: Observation, car: Car, at: Point, env: Env): void {
  const home = homeOf(obs, car), market = obs.buildings.find((b) => b.id === car.targetId);
  if (!home || !market) return;
  const { px } = env, block = blockBox(market), to = centre(block);
  const far = Math.max(block.w, block.h) / 2 + 0.2;
  const near = (p: Point, away: Point, r: number): Point => {
    const d = Math.hypot(away.x - p.x, away.y - p.y);
    return d <= r ? p : { x: p.x + (away.x - p.x) / d * r, y: p.y + (away.y - p.y) / d * r };
  };
  ctx.save();
  ctx.lineCap = "round";
  for (const [color, width] of [[INK, Math.max(0.13, 4 * px)], [CREAM, Math.max(0.06, 1.8 * px)]] as const) {
    circle(ctx, home.pos, 0.6, color, width);
    circle(ctx, to, far, color, width);
    ctx.setLineDash([0.02, 0.3]);
    ctx.lineDashOffset = env.calm ? 0 : -env.time * 0.6;
    ctx.beginPath();
    for (const [a, b] of [[near(home.pos, at, 0.7), at], [at, near(to, at, far + 0.1)]]) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

// ---- Hover: a network (idea 84) ----
/** Dims everything except the farms and markets of `color` and the markets that overflow. */
export function drawNetwork(ctx: Ctx, obs: Observation, color: Color, env: Env): void {
  const { view, px } = env;
  const farms = obs.houses.filter((h) => h.color === color), markets = obs.buildings.filter((b) => b.color === color);
  // Cells and lots never lie on each other, so one path with holes is enough. A clip per hole costs 10 ms.
  const dark = new Path2D();
  dark.rect(view.x, view.y, view.w, view.h);
  for (const { pos } of farms) dark.roundRect(pos.x - 0.49, pos.y - 0.49, 0.98, 0.98, 0.25);
  for (const b of obs.buildings) {
    const { x, y, w, h } = lotBox(b), grow = b.overflowTicks > 0 ? 0.3 : 0; // room for the ring
    if (b.color === color || b.overflowTicks > 0) dark.roundRect(x - grow, y - grow, w + grow * 2, h + grow * 2, 0.25);
  }
  ctx.save();
  ctx.fillStyle = "rgba(46,28,74,.52)";
  ctx.fill(dark, "evenodd");
  ctx.restore();
  ctx.save();
  for (const [stroke, width] of [[INK, Math.max(0.15, 5 * px)], [PAINT[color].lit, Math.max(0.09, 2.6 * px)]] as const) {
    for (const { pos } of farms) circle(ctx, pos, 0.62, stroke, width);
    for (const b of markets) if (b.overflowTicks === 0) circle(ctx, centre(blockBox(b)), 1.24, stroke, width);
  }
  ctx.restore();
}

// ---- Find a market (idea 82) ----
export const FIND_SECONDS = 1.8;

/** Three circles that close in on a market. `age` is the time since the click in seconds. Calm: one still circle for a second. */
export function drawFind(ctx: Ctx, obs: Observation, id: number, age: number, env: Env): void {
  const b = obs.buildings.find((x) => x.id === id);
  if (!b || age < 0 || age > (env.calm ? 1 : FIND_SECONDS)) return;
  const at = centre(blockBox(b)), width = Math.max(0.12, 3 * env.px);
  const show = (r: number, alpha: number): void => {
    ctx.globalAlpha = alpha;
    circle(ctx, at, r, INK, width * 1.9);
    circle(ctx, at, r, CREAM, width);
  };
  ctx.save();
  if (env.calm) show(1.6, 1);
  else for (const i of [0, 1, 2]) {
    const part = (age - i * 0.3) / 1.2;
    if (part > 0 && part < 1) show(1.5 + (1 - part) ** 2 * 3, Math.min(1, part * 4, (1 - part) * 4));
  }
  ctx.restore();
}

// ---- Markets outside a closer view ----
export interface EdgeAlert { id: number; color: Color; at: Point; angle: number; late: boolean }

/** A sign at the edge for every market that has too many orders and is not visible. `inset` is its distance from the edge. */
export function edgeAlerts(obs: Observation, view: Box, inset: number): EdgeAlert[] {
  const c = centre(view), w = view.w / 2 - inset, h = view.h / 2 - inset;
  return obs.buildings.flatMap((b) => {
    if (b.overflowTicks === 0 && b.pins <= pinLimit(b)) return [];
    const p = centre(blockBox(b)), dx = p.x - c.x, dy = p.y - c.y;
    if (Math.abs(dx) < view.w / 2 && Math.abs(dy) < view.h / 2) return [];
    const scale = Math.min(w / Math.max(1e-6, Math.abs(dx)), h / Math.max(1e-6, Math.abs(dy)));
    return [{ id: b.id, color: b.color, at: { x: c.x + dx * scale, y: c.y + dy * scale }, angle: Math.atan2(dy, dx), late: b.overflowTicks > 0 }];
  });
}

const ALERT_INSET = 26; // CSS pixels
export function drawEdgeAlerts(ctx: Ctx, obs: Observation, env: Env): void {
  const { px } = env, r = 15 * px;
  ctx.save();
  for (const { at, angle, color, late } of edgeAlerts(obs, env.view, ALERT_INSET * px)) {
    ctx.beginPath(); // a drop that points at the market
    ctx.arc(at.x, at.y, r, angle + 0.75, angle - 0.75);
    ctx.lineTo(at.x + Math.cos(angle) * r * 1.55, at.y + Math.sin(angle) * r * 1.55);
    ctx.closePath();
    ctx.fillStyle = CREAM;
    ctx.fill();
    ctx.strokeStyle = late ? BAD : GOOD;
    ctx.lineWidth = 3 * px;
    ctx.stroke();
    mark(ctx, color, at.x, at.y, 6.5 * px, PAINT[color].side);
  }
  ctx.restore();
}

/** The market of the sign under `p`. `px` is the size of a CSS pixel in cells. The target is 44 pixels wide. */
export function edgeAlertAt(obs: Observation, view: Box, p: Point, px: number): number | null {
  return edgeAlerts(obs, view, ALERT_INSET * px).find(({ at }) => Math.hypot(at.x - p.x, at.y - p.y) < 22 * px)?.id ?? null;
}

// ---- Guide until the first delivery (item 13, idea 85) ----
/** A farm and a market of one network with a road from one to the other. */
export function isConnected(obs: Observation): boolean {
  const next = new Map<string, string[]>();
  const link = (a: string, b: string): void => { const list = next.get(a); if (list) list.push(b); else next.set(a, [b]); };
  for (const { a, b } of obs.edges) { link(key(a), key(b)); link(key(b), key(a)); }
  for (const m of obs.stage2?.motorways ?? []) { link(key(m.from), key(m.to)); link(key(m.to), key(m.from)); }
  const objects = new Set([...obs.houses, ...obs.buildings].map((o) => key(o.pos)));
  return obs.houses.some((h) => {
    const goals = new Set(obs.buildings.filter((b) => b.color === h.color).map((b) => key(b.pos)));
    const seen = new Set([key(h.pos)]);
    for (const at of seen) { // grows while it is read
      if (goals.has(at)) return true;
      if (at === key(h.pos) || !objects.has(at)) for (const n of next.get(at) ?? []) seen.add(n);
    }
    return false;
  });
}

/** What to do or what happens next, until the first delivery. Null afterwards. */
export function guideText(obs: Observation, paused: boolean): string | null {
  if (obs.score > 0 || obs.status !== "playing") return null;
  if (!isConnected(obs)) {
    if (obs.tilesLeft === 0) return null; // the hint about the eraser is the one that helps
    return obs.edges.length === 0 ? "Проведите дорогу от фермы к въезду рынка того же цвета." : "Дорога ещё не доходит от фермы до въезда рынка.";
  }
  if (paused) return "Дорога готова. Запустите время.";
  if (obs.cars.some((c) => c.status === "toBuilding")) return "Грузовик везёт первые апельсины на рынок.";
  return obs.buildings.some((b) => b.pins > 0) ? "Заказ пришёл. Грузовик выезжает." : "Дорога готова. Первый заказ скоро придёт.";
}

const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** The shortest way over free land from a farm to the entrance of a market of the same network, or null. */
export function guidePath(obs: Observation): Point[] | null {
  const objects = new Set([...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos])].map(key));
  const wet = new Set((obs.stage2?.water ?? []).map(key));
  let best: Point[] | null = null, least = Infinity;
  for (const home of obs.houses) {
    const goals = new Set(obs.buildings.filter((b) => b.color === home.color).map((b) => key(b.pos)));
    const cost = new Map([[key(home.pos), 0]]), before = new Map<string, Point>(), open = [home.pos], done = new Set<string>();
    while (open.length > 0 && goals.size > 0) {
      let i = 0;
      for (let k = 1; k < open.length; k++) if (cost.get(key(open[k]))! < cost.get(key(open[i]))!) i = k;
      const [p] = open.splice(i, 1), price = cost.get(key(p))!;
      if (price >= least) break;
      if (goals.has(key(p))) {
        best = [p];
        for (let q = before.get(key(p)); q; q = before.get(key(q))) best.unshift(q);
        least = price;
        break;
      }
      if (done.has(key(p))) continue;
      done.add(key(p));
      for (const [dx, dy] of STEPS) {
        const n = { x: p.x + dx, y: p.y + dy }, name = key(n);
        if (n.x < 0 || n.y < 0 || n.x >= obs.width || n.y >= obs.height || wet.has(name)) continue;
        if (objects.has(name) && (!goals.has(name) || samePoint(p, home.pos))) continue;
        if (dx !== 0 && dy !== 0 && wet.has(`${n.x},${p.y}`) && wet.has(`${p.x},${n.y}`)) continue;
        const total = price + (dx !== 0 && dy !== 0 ? 1.42 : 1);
        if (total >= (cost.get(name) ?? Infinity) - 1e-9) continue;
        cost.set(name, total);
        before.set(name, p);
        open.push(n);
      }
    }
  }
  return best;
}

/** The point and the length passed at `share` of the way. */
export function along(path: Point[], share: number): { at: Point; passed: number } {
  const parts = path.slice(1).map((p, i) => Math.hypot(p.x - path[i].x, p.y - path[i].y));
  const passed = parts.reduce((a, b) => a + b, 0) * Math.min(1, Math.max(0, share));
  let rest = passed;
  for (const [i, length] of parts.entries()) {
    if (rest <= length || i === parts.length - 1) {
      const u = Math.min(1, rest / length), a = path[i], b = path[i + 1];
      return { at: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, passed };
    }
    rest -= length;
  }
  return { at: path[0], passed };
}

/** Signs and the route of the first minute. Keeps the route, because a search takes 1 to 3 ms. */
export class Guide {
  private path: Point[] | null = null;
  private known = "";

  /** Whether `draw` moves, so the page has to draw every frame although the game is paused. */
  moves(obs: Observation, first: boolean, calm: boolean): boolean {
    return first && !calm && obs.status === "playing" && obs.score === 0 && obs.edges.length === 0;
  }

  /** Signs until the first delivery. With `first`, the very first game of this player, also the route until the first road. */
  draw(ctx: Ctx, obs: Observation, first: boolean, env: Env): void {
    if (obs.score > 0 || obs.status !== "playing") return;
    const name = [...obs.houses, ...obs.buildings].map((o) => o.id).join();
    if (name !== this.known) { this.known = name; this.path = guidePath(obs); }
    ctx.save();
    if (first && obs.edges.length === 0 && this.path) this.route(ctx, this.path, env);
    this.signs(ctx, obs, env);
    ctx.restore();
  }

  private route(ctx: Ctx, path: Point[], env: Env): void {
    const { px } = env;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(path[0].x, path[0].y);
    for (let i = 1; i < path.length - 1; i++) {
      const end = middle(path[i], path[i + 1]);
      ctx.quadraticCurveTo(path[i].x, path[i].y, end.x, end.y);
    }
    ctx.lineTo(path[path.length - 1].x, path[path.length - 1].y);
    ctx.setLineDash([0.18, 0.32]);
    ctx.lineDashOffset = env.calm ? 0 : -env.time * 0.9;
    for (const [color, width] of [[INK, Math.max(0.2, 6 * px)], [CREAM, Math.max(0.1, 3 * px)]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const seconds = path.length * 0.28 + 0.8; // it waits at the market before it starts again
    const share = env.calm ? 0.5 : (env.time % seconds) / (seconds - 0.8);
    const { at, passed } = along(path, share), r = Math.max(0.24, 7 * px);
    fruit(ctx, at, r, env.calm ? -0.9 : passed / r);
  }

  private signs(ctx: Ctx, obs: Observation, env: Env): void {
    const home = obs.houses[0], market = home && obs.buildings.find((b) => b.color === home.color);
    if (!home || !market) return;
    const farm = { x: home.pos.x - 0.45, y: home.pos.y - 0.45, w: 0.9, h: 0.9 }, block = blockBox(market);
    const gate = { x: market.pos.x - 0.42, y: market.pos.y - 0.42, w: 0.84, h: 0.84 };
    const taken: Box[] = [farm, block, gate, ...(this.path ?? obs.roads).map((p) => ({ x: p.x - 0.4, y: p.y - 0.4, w: 0.8, h: 0.8 }))];
    circle(ctx, market.pos, 0.36, INK, 0.16);
    circle(ctx, market.pos, 0.36, GOOD, 0.08);
    for (const [card, around] of [
      [{ title: "Въезд" }, gate], [{ title: "Рынок", color: market.color }, block], [{ title: "Ферма", color: home.color }, farm],
    ] as [Card, Box][]) if (overlap(around, env.view) > 0) taken.push(drawCard(ctx, card, around, env, taken));
  }
}

// ---- Victory (idea 93) ----
export const VICTORY_SECONDS = 4.5; // afterwards every orange lies still
const HEAP = [24, 20, 16]; // rows from the bottom, 60 oranges

/** Orange `i` at `age` seconds: it falls from the upper edge of the view, bounces once and lies in a heap of 3 rows at the bottom. */
export function victoryOrange(i: number, age: number, view: Box): { x: number; y: number; r: number; turn: number } {
  const row = i < HEAP[0] ? 0 : i < HEAP[0] + HEAP[1] ? 1 : 2, column = i - HEAP.slice(0, row).reduce((a, b) => a + b, 0);
  const r = Math.min(0.5, view.w / 52);
  const name = `victory/${i}/`, delay = row * 0.7 + noise(name + "delay") * 0.9, time = 1.5 + noise(name + "time") * 0.5;
  const part = Math.min(1, Math.max(0, (age - delay) / time));
  const gap = row % 2 ? r : 0; // a row lies in the gaps of the row below
  const end = { x: view.x + view.w / 2 + (column - HEAP[row] / 2 + 0.5) * r * 2 + gap, y: view.y + view.h - r - row * r * 1.74 };
  const start = { x: end.x + (noise(name + "side") - 0.5) * view.w * 0.3, y: view.y - r * 1.5 };
  const fall = part < 0.72 ? (part / 0.72) ** 2 : 1 - 0.07 * Math.sin((part - 0.72) / 0.28 * Math.PI);
  const x = start.x + (end.x - start.x) * (1 - (1 - part) ** 2);
  return { x, y: start.y + (end.y - start.y) * fall, r, turn: noise(name + "turn") * 6.3 + (x - end.x) / r };
}

/** Calm: they already lie at the bottom. */
export function drawVictory(ctx: Ctx, age: number, env: Env): void {
  ctx.save();
  for (let i = 0; i < 60; i++) {
    const { x, y, r, turn } = victoryOrange(i, env.calm ? Infinity : age, env.view);
    if (y > env.view.y - r) fruit(ctx, { x, y }, r * 0.88, turn);
  }
  ctx.restore();
}

// ---- The end of a game ----
/** Golden light over the whole map after a victory. After a loss it is dusk, and only the market that was too full stays bright. */
export function drawEvening(ctx: Ctx, view: Box, full: Building | null): void {
  ctx.save();
  if (full) {
    const { x, y } = centre(blockBox(full)), dusk = ctx.createRadialGradient(x, y, 1.7, x, y, 6.5);
    dusk.addColorStop(0, "rgba(40,24,78,0)");
    dusk.addColorStop(0.35, "rgba(40,24,78,.4)");
    dusk.addColorStop(1, "rgba(36,20,72,.72)");
    ctx.fillStyle = dusk;
  } else {
    const gold = ctx.createLinearGradient(view.x, view.y, view.x + view.w, view.y + view.h);
    gold.addColorStop(0, "rgba(255,220,130,.5)");
    gold.addColorStop(0.5, "rgba(255,176,86,.26)");
    gold.addColorStop(1, "rgba(120,50,110,.34)");
    ctx.fillStyle = gold;
  }
  ctx.fillRect(view.x, view.y, view.w, view.h);
  ctx.restore();
}
