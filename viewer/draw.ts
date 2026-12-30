// Canvas drawing. Trucks carry oranges from farms (houses) to markets and juice works (buildings).
// Every network color has its own mark, shown on farms, markets and empty truck beds.
import { OVERFLOW_LIMIT } from "../src/types.ts";
import type { Building, Color, Motorway, Observation, Point, Stage2State } from "../src/types.ts";
import { fitView, layerShift } from "./detail/camera.ts";
import type { View } from "./detail/camera.ts";
import { drawFarmLife, drawFarms, drawNewFarms } from "./detail/farms.ts";
import { drawJuiceCrates, drawMarketAlerts, drawMarketRoofs, paintMarket, paintWorks } from "./detail/markets.ts";
import {
  cast, castDot, CREAM, DANGER, DECK_EDGE, DECK_LIT, font, HOURS, INK, JOINT, LAND, MOTORWAY, orange, PAINT, PAVING, ROAD, ROAD_LIT, shadeColor, shadows,
  slab, VERGE, WARN, WOOD, WOOD_DARK, WOOD_LIT,
} from "./detail/look.ts";
import { PixelRatio } from "./detail/mobile.ts";
import { drawBushes, drawFields, drawTrails, groundKey } from "./detail/nature.ts";
import { coverNewRoads, drawRoadDetails, drawRoadMarks, drawTrafficLamps } from "./detail/roads.ts";
import { bendCab, drawCabDetails, drawLoad, drawPennants, drawTruckShadow } from "./detail/trucks.ts";
import type { TruckLook } from "./detail/trucks.ts";
import { beamGradient, beamLook, shadowOffset, shadowStep } from "./detail/weather.ts";
import { FLIGHT_MS } from "./effects.ts";
import type { Effects } from "./effects.ts";
import { DANGER_TICKS, WARN_TICKS } from "./events.ts";
import {
  blockBox, distanceToMotorway, key, lotBox, middle, motorwayBadge, motorwayControl, onCurve, pinLimit, pinSlots, RoadGraph, samePoint, TRUCK,
} from "./geometry.ts";
import type { Box, Pose } from "./geometry.ts";
import { makeEnv } from "./life.ts";
import type { Env, Life } from "./life.ts";
import { calm, clamp01, easeOut, overshoot, swell } from "./motion.ts";
import { drawLand, shadeOutside } from "./terrain.ts";

type Ctx = CanvasRenderingContext2D;

export const ROAD_WIDTH = 0.61, KERB_WIDTH = 0.66, VERGE_WIDTH = 0.76; // parallel diagonal roads are 0.71 apart, a strip of sand stays between them
const MOTORWAY_WIDTH = 0.62;
export { CREAM, INK, MOTORWAY, ROAD, VERGE as BORDER }; // the asphalt is darker than any land, a motorway stands between the two
const PLUM = "#4a2a2e"; // the plate of an order that has a truck

/** Corners of a mark of radius 1. Red is a circle and has none. */
const CORNERS: Record<Exclude<Color, "red">, [number, number][]> = {
  blue: [[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]],
  green: [[0, -1.15], [1.15, 0.85], [-1.15, 0.85]],
  yellow: [[0, -1.25], [1.25, 0], [0, 1.25], [-1.25, 0]],
  purple: [[-0.55, -1], [0.55, -1], [1.1, 0], [0.55, 1], [-0.55, 1], [-1.1, 0]],
};

export function mark(ctx: Ctx, color: Color, x: number, y: number, r: number, fill: string): void {
  ctx.beginPath();
  if (color === "red") ctx.arc(x, y, r, 0, Math.PI * 2);
  else for (const [cx, cy] of CORNERS[color]) ctx.lineTo(x + cx * r, y + cy * r);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function disc(ctx: Ctx, { x, y }: Point, r: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

export function box(ctx: Ctx, { x, y, w, h }: Box, radius: number | number[], color: string, grow = 0): void {
  ctx.beginPath();
  ctx.roundRect(x - grow, y - grow, w + grow * 2, h + grow * 2, radius);
  ctx.fillStyle = color;
  ctx.fill();
}

/** The map alone, for small pictures. */
export function drawTerrain(ctx: Ctx, obs: Observation, view: Box): void {
  const env = makeEnv(0, 0, 0, view);
  drawLand(ctx, obs, view, () => drawFields(ctx, obs, env), () => { drawBushes(ctx, obs, env, "border"); drawBushes(ctx, obs, env, "grid"); });
}

// ---- Layer below the cars ----
const CORNER = 0.34; // distance from the centre of a junction where the rounding of a corner starts
const towards = (from: Point, to: Point, distance: number): Point => {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return { x: from.x + (to.x - from.x) / length * distance, y: from.y + (to.y - from.y) / length * distance };
};

/** Driveways lead into a building. Corners fill the slivers of land inside 3 roads that form a small triangle. */
export interface RoadPaths { roads: Path2D; driveways: Path2D; corners: Path2D }

/** A curve through cells with 2 links. At junctions one arm per link and a rounded corner between neighbouring arms. */
export function roadPaths(obs: Observation, graph: RoadGraph): RoadPaths {
  const paths = { roads: new Path2D(), driveways: new Path2D(), corners: new Path2D() };
  const entrances = new Set(obs.buildings.map((b) => key(b.pos)));
  const objects = new Set([...entrances, ...obs.houses.map((h) => key(h.pos))]);
  for (const [name, links] of graph.links) {
    const [x, y] = name.split(",").map(Number);
    const cell = { x, y };
    const curve = (path: Path2D, a: Point, b: Point): void => {
      const start = middle(cell, a), end = middle(cell, b);
      path.moveTo(start.x, start.y);
      path.quadraticCurveTo(x, y, end.x, end.y);
    };
    const pathTo = (a: Point): Path2D => (entrances.has(name) || entrances.has(key(a)) ? paths.driveways : paths.roads);
    if (links.length === 2 && graph.through(cell, links[0])) {
      curve(links.some((a) => entrances.has(key(a))) ? paths.driveways : paths.roads, links[0], links[1]);
      continue;
    }
    for (const a of links) {
      const end = middle(cell, a), path = pathTo(a);
      path.moveTo(x, y);
      path.lineTo(end.x, end.y);
    }
    if (objects.has(name) || links.length < 2) continue;
    const arms = links.map((a) => ({ a, angle: Math.atan2(a.y - y, a.x - x) })).sort((p, q) => p.angle - q.angle);
    arms.forEach(({ a, angle }, i) => {
      const next = arms[(i + 1) % arms.length];
      const gap = (next.angle - angle + Math.PI * 2) % (Math.PI * 2);
      if (gap < 1.5 || gap > 3) return; // only 90 and 135 degrees leave a corner to round
      const from = towards(cell, a, CORNER), to = towards(cell, next.a, CORNER);
      paths.roads.moveTo(from.x, from.y);
      paths.roads.quadraticCurveTo(x, y, to.x, to.y);
    });
  }
  for (const { a, b } of obs.edges) {
    if (a.x === b.x || a.y === b.y) continue;
    for (const c of [{ x: a.x, y: b.y }, { x: b.x, y: a.y }]) {
      const links = graph.neighbours(c);
      if (!links.some((p) => samePoint(p, a)) || !links.some((p) => samePoint(p, b))) continue;
      const start = middle(a, c), end = middle(c, b);
      paths.corners.moveTo(a.x, a.y);
      paths.corners.lineTo(start.x, start.y);
      paths.corners.quadraticCurveTo(c.x, c.y, end.x, end.y);
      paths.corners.lineTo(b.x, b.y);
    }
  }
  for (const p of obs.roads) { // a cell without links is a round spot
    if (!graph.links.has(key(p))) { paths.roads.moveTo(p.x, p.y); paths.roads.lineTo(p.x, p.y + 0.001); }
  }
  return paths;
}

export function strokeRoads(ctx: Ctx, path: Path2D, width: number, color: string): void {
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke(path);
  ctx.lineCap = "butt";
}

/** A deck of boards from bank to bank with a rail on both sides. The sunny rail is bright, the other one throws the shadow. */
function drawBridges(ctx: Ctx, obs: Observation, stage2: Stage2State, light: Point): void {
  const decks = stage2.bridges.map(({ cells }) => {
    const first = cells[0], last = cells[cells.length - 1];
    // One cell gives no direction, its links do.
    const horizontal = cells.length > 1 ? first.y === last.y
      : obs.edges.some(({ a, b }) => a.y === b.y && (samePoint(a, first) || samePoint(b, first)));
    const x = Math.min(first.x, last.x), y = Math.min(first.y, last.y), long = cells.length + 0.24;
    return { horizontal, area: horizontal ? { x: x - 0.62, y: y - 0.37, w: long, h: 0.74 } : { x: x - 0.37, y: y - 0.62, w: 0.74, h: long } };
  });
  if (decks.length === 0) return;
  shadows(ctx, 0.42, (s) => { for (const { area } of decks) cast(s, area, 0.3, light); });
  for (const { horizontal, area: { x, y, w, h } } of decks) {
    slab(ctx, x, y, w, h, 0.05, WOOD_DARK);
    slab(ctx, x + 0.05, y + 0.05, w - 0.1, h - 0.1, 0.03, WOOD);
    ctx.beginPath();
    for (let d = 0.18; d < (horizontal ? w : h); d += 0.17) {
      if (horizontal) { ctx.moveTo(x + d, y + 0.06); ctx.lineTo(x + d, y + h - 0.06); } else { ctx.moveTo(x + 0.06, y + d); ctx.lineTo(x + w - 0.06, y + d); }
    }
    ctx.strokeStyle = "rgba(94,52,38,.55)";
    ctx.lineWidth = 0.03;
    ctx.stroke();
    for (const far of [0, 1]) {
      const rail = horizontal ? [x, y + far * (h - 0.08), w, 0.08] as const : [x + far * (w - 0.08), y, 0.08, h] as const;
      slab(ctx, ...rail, 0.03, far ? WOOD_LIT : "#ffe2b0");
      if (horizontal) slab(ctx, rail[0], rail[1] + 0.05, w, 0.03, 0.01, "#8a5a3c"); else slab(ctx, rail[0] + 0.05, rail[1], 0.03, h, 0.01, "#8a5a3c");
    }
  }
}

/** The part of a lot in front of the market, where trucks turn. */
function yardOf(b: Building): Box {
  const lot = lotBox(b), block = blockBox(b), gap = 0.11;
  if (!b.cells) return { x: lot.x + gap, y: lot.y + gap, w: lot.w - gap * 2, h: lot.h - gap * 2 };
  if (lot.w >= lot.h) {
    const left = block.x + block.w / 2 > lot.x + lot.w / 2, x = left ? lot.x + gap : block.x + block.w - 0.1;
    return { x, y: lot.y + gap, w: (left ? block.x + 0.1 : lot.x + lot.w - gap) - x, h: lot.h - gap * 2 };
  }
  const above = block.y + block.h / 2 > lot.y + lot.h / 2, y = above ? lot.y + gap : block.y + block.h - 0.1;
  return { x: lot.x + gap, y, w: lot.w - gap * 2, h: (above ? block.y + 0.1 : lot.y + lot.h - gap) - y };
}

/** Warm paving with a yard of asphalt. A road runs into the yard, so its end never lies loose on the stones. */
export function drawLots(ctx: Ctx, obs: Observation, graph: RoadGraph): void {
  const blocked = new Set([
    ...obs.houses.map((h) => key(h.pos)), ...obs.buildings.flatMap((b) => (b.cells ?? [b.pos]).map(key)),
    ...(obs.stage2?.water ?? []).map(key),
  ]);
  for (const b of obs.buildings) {
    const { x, y, w, h } = lotBox(b), yard = yardOf(b);
    slab(ctx, x + 0.02, y + 0.02, w - 0.04, h - 0.04, 0.2, VERGE);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x + 0.07, y + 0.07, w - 0.14, h - 0.14, 0.16);
    ctx.fillStyle = PAVING;
    ctx.fill();
    ctx.clip();
    ctx.beginPath();
    for (let j = 0; j * 0.25 < h; j++) {
      ctx.moveTo(x, y + j * 0.25);
      ctx.lineTo(x + w, y + j * 0.25);
      for (let i = 0; i * 0.5 < w; i++) { ctx.moveTo(x + i * 0.5 + j % 2 * 0.25, y + j * 0.25); ctx.lineTo(x + i * 0.5 + j % 2 * 0.25, y + (j + 1) * 0.25); }
    }
    ctx.strokeStyle = JOINT;
    ctx.lineWidth = 0.025;
    ctx.stroke();
    ctx.restore();
    box(ctx, yard, 0.17, ROAD_LIT);
    // A road makes the opening itself. A single cell can be entered from any side, so it needs no opening.
    if (!b.cells || graph.neighbours(b.pos).length > 0) continue;
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) { // arrows on the paving show where a road may come in
      const px = b.pos.x + dx, py = b.pos.y + dy;
      if (px < 0 || py < 0 || px >= obs.width || py >= obs.height || blocked.has(`${px},${py}`)) continue;
      const ax = b.pos.x + dx * 0.44, ay = b.pos.y + dy * 0.44;
      box(ctx, { x: ax - (dx ? 0.09 : 0.3), y: ay - (dx ? 0.3 : 0.09), w: dx ? 0.18 : 0.6, h: dx ? 0.6 : 0.18 }, 0.03, ROAD);
      ctx.beginPath();
      ctx.moveTo(b.pos.x + dx * 0.2, b.pos.y + dy * 0.2);
      ctx.lineTo(b.pos.x + dx * 0.38 - dy * 0.16, b.pos.y + dy * 0.38 + dx * 0.16);
      ctx.lineTo(b.pos.x + dx * 0.38 + dy * 0.16, b.pos.y + dy * 0.38 - dx * 0.16);
      ctx.fillStyle = "rgba(255,232,190,.6)";
      ctx.fill();
    }
  }
}

/** The asphalt of the yards, after the roads: it takes away the round end of a road that came in. */
export function drawYards(ctx: Ctx, obs: Observation): void {
  for (const b of obs.buildings) { const { x, y, w, h } = yardOf(b); slab(ctx, x + 0.035, y + 0.03, w - 0.05, h - 0.045, 0.15, ROAD); }
}

/** `share` below 1: the roundabout unwinds from a point, a quarter turn to its full size. The tree comes from detail/roads.ts. */
function drawRoundabout(ctx: Ctx, at: Point, share = 1): void {
  ctx.save();
  if (share < 1) {
    ctx.translate(at.x, at.y);
    ctx.rotate((easeOut(share) - 1) * Math.PI / 2);
    ctx.scale(easeOut(share), easeOut(share));
    ctx.translate(-at.x, -at.y);
  }
  disc(ctx, at, 0.88, VERGE);
  disc(ctx, at, 0.82, ROAD_LIT);
  disc(ctx, { x: at.x + 0.02, y: at.y + 0.02 }, 0.8, ROAD);
  disc(ctx, at, 0.32, VERGE);
  disc(ctx, at, 0.27, "#9aa851");
  ctx.restore();
}

/** The names of growing objects as in `Effects`. They are left out of the cached layers. */
type Growing = ReadonlySet<string>;
const lightOf = (env: Env): Point => shadowOffset(shadowStep(env));

function drawGround(ctx: Ctx, obs: Observation, graph: RoadGraph, growing: Growing, env: Env, life: Life): void {
  const { stage2 } = obs, { shadow, shade } = HOURS[shadowStep(env)];
  const rings = (stage2?.controls ?? []).filter(({ at, item }) => item === "roundabout" && !growing.has(`roundabout ${key(at)}`));
  drawTrails(ctx, obs, env);
  life.nature.shoreline(ctx, obs, env);
  drawBushes(ctx, obs, env, "grid");
  const { roads, driveways, corners } = roadPaths(obs, graph);
  for (const [width, color] of [[VERGE_WIDTH + 0.1, "rgba(196,170,104,.5)"], [VERGE_WIDTH, VERGE]] as const) for (const path of [driveways, roads]) strokeRoads(ctx, path, width, color);
  drawLots(ctx, obs, graph);
  strokeRoads(ctx, driveways, KERB_WIDTH, ROAD_LIT);
  strokeRoads(ctx, roads, KERB_WIDTH, ROAD_LIT);
  ctx.save();
  ctx.translate(0.022, 0.018); // the kerb is lit at the top left
  strokeRoads(ctx, driveways, ROAD_WIDTH, ROAD);
  strokeRoads(ctx, roads, ROAD_WIDTH, ROAD);
  ctx.restore();
  ctx.fillStyle = ROAD;
  ctx.fill(corners);
  drawYards(ctx, obs);
  ctx.setLineDash([0.16, 0.2]);
  ctx.lineWidth = 0.03;
  ctx.strokeStyle = "rgba(255,232,190,.4)";
  ctx.stroke(roads);
  ctx.setLineDash([]);
  if (stage2) drawBridges(ctx, obs, stage2, shadow);
  for (const { at } of rings) drawRoundabout(ctx, at);
  drawRoadDetails(ctx, obs, env);
  shadows(ctx, shade + 0.06, (s) => {
    for (const { pos } of obs.houses) cast(s, { x: pos.x - 0.42, y: pos.y - 0.34, w: 0.84, h: 0.78 }, 0.62, shadow);
    for (const b of obs.buildings) {
      const block = blockBox(b);
      if (b.kind === "circle") castDot(s, block.x + block.w / 2, block.y + block.h / 2, block.w / 2, 0.95, shadow); else cast(s, block, 0.85, shadow);
    }
    for (const { at } of rings) castDot(s, at.x, at.y, 0.2, 0.6, shadow);
    for (const { at, item } of stage2?.controls ?? []) if (item === "light") castDot(s, at.x + 0.46, at.y - 0.3, 0.06, 0.8, shadow);
  });
}

// ---- Layer above the cars and the motorways ----
/**
 * Traffic lights stand at the upper right corner of the junction, so cars do not hide them.
 * `share` below 1: the post rises first, then the lamps go on from top to bottom. The lamps of a finished light
 * come from detail/roads.ts.
 */
function drawLight(ctx: Ctx, at: Point, share = 1): void {
  const x = at.x + 0.42, y = at.y - 0.42, height = 0.56 * easeOut(share * 2);
  slab(ctx, x - 0.03, y + 0.2, 0.06, 0.3, 0.02, "#6b4a48");
  const post = { x: x - 0.115, y: y + 0.28 - height, w: 0.23, h: height };
  box(ctx, post, 0.14, "#ffe9c0", 0.035);
  box(ctx, post, 0.11, INK);
  if (share < 0.5 || share === 1) return;
  ["#ff6a4a", "#ffc93c", "#58d08a"].forEach((color, i) => {
    disc(ctx, { x, y: y + (i - 1) * 0.165 }, 0.066, share < 0.6 + i * 0.15 ? "#5a4a5c" : color);
  });
}

const BLOCK_DEPTH = 0.13; // height of the visible side of a block
const blockCentre = (b: Building): Point => { const { x, y, w, h } = blockBox(b); return { x: x + w / 2, y: y + h / 2 }; };

export function drawObjects(ctx: Ctx, obs: Observation, growing: Growing, newFarms: ReadonlySet<number>, env: Env): void {
  drawFarms(ctx, obs, newFarms, lightOf(env));
  for (const b of obs.buildings) if (b.kind === "circle") paintWorks(ctx, b); else paintMarket(ctx, b);
  for (const { at, item } of obs.stage2?.controls ?? []) if (item === "light" && !growing.has(`light ${key(at)}`)) drawLight(ctx, at);
}

const HOLE = "rgba(44,20,38,.66)"; // a free place
/**
 * An order that waits is an orange on a wide cream plate. With `rim`, the color of the network, a truck is on its way for it:
 * a smaller orange on a dark plate with a bright ring. The two differ in light and size, not only in color.
 */
export function drawOrder(ctx: Ctx, { x, y }: Point, r: number, rim: string | null, size = 1): void {
  if (rim) {
    disc(ctx, { x, y }, r * 1.1 * size, rim);
    disc(ctx, { x, y }, r * 0.88 * size, PLUM);
    orange(ctx, x, y + r * 0.02, r * 0.68 * size);
    return;
  }
  disc(ctx, { x: x + r * 0.12, y: y + r * 0.12 }, r * 1.12 * size, shadeColor(0.5));
  disc(ctx, { x, y }, r * 1.12 * size, CREAM);
  orange(ctx, x, y + r * 0.05, r * 0.9 * size);
}

/**
 * Orders. An open one is an orange on a plate, a free place is a dark hole. A delivered order stays
 * until its orange lands. As many orders have a rim as there are trucks on the way.
 */
function drawPins(ctx: Ctx, obs: Observation, b: Building, effects: Effects | undefined, now: number): void {
  const { pins, r } = pinSlots(b, BLOCK_DEPTH);
  const flights = effects?.flights.filter((f) => f.delivery.buildingId === b.id) ?? [];
  const landing = (effects?.held(b.id) ?? 0) + flights.length, shown = b.pins + landing;
  const served = obs.cars.filter((c) => c.targetId === b.id).length + landing;
  const last = Math.min(shown, pins.length) - 1, drop = effects?.share("order", b.id, now) ?? null;
  pins.forEach((slot, i) => {
    if (i > last) { disc(ctx, slot, r * 0.76, HOLE); return; }
    const rim = i < served ? PAINT[b.color].lit : null, fresh = drop !== null && i === last;
    // The bounce goes from 125% to 100%, up to 108% and back.
    const size = fresh && !calm() ? 1 + 0.25 * Math.abs(Math.cos(drop * Math.PI * 1.5)) * (1 - drop) : 1;
    const fading = calm() ? flights[last - i] : undefined;
    if (fading) {
      disc(ctx, slot, r * 0.76, HOLE);
      ctx.globalAlpha = 1 - clamp01((now - fading.start) / FLIGHT_MS);
    }
    drawOrder(ctx, slot, r, rim, size);
    ctx.globalAlpha = 1;
    if (fresh && calm()) disc(ctx, slot, r * 1.1, `rgba(255,255,255,${0.7 * swell(drop)})`);
  });
  if (calm()) return;
  flights.forEach(({ from, start }, i) => {
    const to = pins[Math.max(0, last - i)], u = clamp01((now - start) / FLIGHT_MS), high = Math.sin(u * Math.PI);
    const x = from.x + (to.x - from.x) * u, y = from.y + (to.y - from.y) * u;
    disc(ctx, { x: x + 0.05, y: y + 0.08 }, r * 0.7, shadeColor(0.4));
    disc(ctx, { x, y: y - high * 0.55 }, r * (0.88 + 0.3 * high), INK);
    orange(ctx, x, y - high * 0.55, r * (0.76 + 0.3 * high));
  });
}

function ring(ctx: Ctx, { x, y }: Point, radius: number, width: number, color: string, share = 1): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

/** One ring around a new farm, a new market and a market that became juice works. In the calm version it stands still. */
function drawRings(ctx: Ctx, obs: Observation, effects: Effects, now: number): void {
  const spread = (name: string, at: Point, color: Color, from: number, to: number): void => {
    const share = effects.share("ring", name, now);
    if (share === null) return;
    ctx.globalAlpha = 1 - share;
    ring(ctx, at, calm() ? from : from + easeOut(share) * (to - from), 0.2, PAINT[color].lit);
    ctx.globalAlpha = 1;
  };
  for (const h of obs.houses) spread(`farm ${h.id}`, h.pos, h.color, 0.65, 2);
  for (const b of obs.buildings) spread(`market ${b.id}`, blockCentre(b), b.color, 1, 2.8);
}

/** The market a message is about: its frame lights up three times. In the calm version once, for the same time. */
function drawBlink(ctx: Ctx, b: Building, share: number): void {
  const { x, y, w, h } = lotBox(b), grow = 0.12;
  ctx.globalAlpha = calm() ? Math.min(1, (1 - share) * 4) : swell(share * 3 % 1);
  for (const [color, width] of [[INK, 0.24], [CREAM, 0.13]] as const) {
    ctx.beginPath();
    ctx.roundRect(x - grow, y - grow, w + grow * 2, h + grow * 2, 0.28);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/**
 * The ring and the "+N" badge. The length of the arc is the time to the loss. The color and the width repeat it:
 * cream, then orange, then red. The red ring gets wider once a second, `beat` goes from 0 to 1 in that second.
 */
function drawOverflow(ctx: Ctx, b: Building, beat: number): void {
  const centre = blockCentre(b), ticks = b.overflowTicks, large = b.cells ? 1 : 0.7;
  if (ticks > 0) {
    const danger = ticks >= DANGER_TICKS, color = danger ? DANGER : ticks >= WARN_TICKS ? WARN : CREAM;
    const width = large * (danger ? 0.27 + (calm() ? 0 : 0.12 * swell(beat * 2)) : ticks >= WARN_TICKS ? 0.23 : 0.19), r = 1.24 * large;
    ring(ctx, centre, r, width + 0.12, "rgba(45,26,50,.94)");
    const share = Math.min(1, ticks / OVERFLOW_LIMIT);
    if (danger) ring(ctx, centre, r, width + 0.13, CREAM, share); // red is dark for some eyes, its light edge is not
    ring(ctx, centre, r, width, color, share);
    if (ticks >= OVERFLOW_LIMIT) { ring(ctx, centre, r + 0.36, 0.24, INK); ring(ctx, centre, r + 0.36, 0.14, DANGER); } // this building ended the game
  }
  if (b.pins > pinLimit(b)) {
    const block = blockBox(b), text = `+${b.pins - pinLimit(b)}`, w = text.length > 2 ? 0.92 : 0.74, badge = { x: block.x + block.w - 0.34, y: block.y - 0.32, w, h: 0.6 };
    box(ctx, { ...badge, x: badge.x + 0.05, y: badge.y + 0.07 }, 0.3, shadeColor(0.5), 0.03);
    box(ctx, badge, 0.3, "#c42a24", 0.06);
    box(ctx, badge, 0.28, CREAM);
    label(ctx, text, badge.x + w / 2, badge.y + 0.31, 0.47, "#8f1a1e");
  }
}

export function label(ctx: Ctx, text: string, x: number, y: number, size: number, color: string): void {
  ctx.fillStyle = color;
  ctx.font = font(size, 800);
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic"; // Safari puts "middle" higher than Chrome
  ctx.fillText(text, x, y + size * 0.355);
}

// ---- Motorways ----
const FADED = 0.25; // opacity of a motorway that shows what is below it
const UNROLL = 0.75; // the part of its animation in which the deck grows, then its sign appears

function drawMotorway(ctx: Ctx, obs: Observation, m: Motorway, opacity: number, light: Point, share = 1): void {
  const control = motorwayControl(m.from, m.to, obs.width, obs.height), u = easeOut(share / UNROLL);
  if (share === 1 || calm()) drawDeck(ctx, m, control, share === 1 ? opacity : u * opacity, light);
  else { // the part of the curve up to `u` is a curve too
    const part = { x: m.from.x + (control.x - m.from.x) * u, y: m.from.y + (control.y - m.from.y) * u };
    drawDeck(ctx, { from: m.from, to: onCurve(m.from, control, m.to, Math.max(0.02, u)) }, part, opacity, light);
  }
  for (const end of share < UNROLL ? [m.from] : [m.from, m.to]) {
    if (obs.stage2!.controls.some((c) => samePoint(c.at, end))) continue; // the control stays visible
    disc(ctx, { x: end.x + 0.03, y: end.y + 0.03 }, 0.24, shadeColor(0.45));
    disc(ctx, end, 0.23, DECK_LIT);
    disc(ctx, end, 0.165, WOOD_DARK);
    disc(ctx, end, 0.075, DECK_LIT);
  }
}

/** The deck of a motorway. With `light` it throws a shadow, unless it is translucent. */
export function drawDeck(ctx: Ctx, { from, to }: { from: Point; to: Point }, control: Point, opacity: number, light?: Point): void {
  const fade = Math.min(0.35, 0.9 / Math.hypot(to.x - from.x, to.y - from.y));
  const curve = new Path2D();
  curve.moveTo(from.x, from.y);
  curve.quadraticCurveTo(control.x, control.y, to.x, to.y);
  const stroke = (color: string, width: number): void => { // the ends rise out of the road
    const gradient = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
    for (const [stop, end] of [[0, true], [fade, false], [1 - fade, false], [1, true]] as const) {
      gradient.addColorStop(stop, end ? `${color}00` : color);
    }
    ctx.strokeStyle = gradient;
    ctx.lineWidth = width;
    ctx.stroke(curve);
  };
  ctx.save();
  ctx.lineCap = "butt";
  if (light && opacity === 1) { // two strokes make the edge of the shadow soft
    ctx.save();
    ctx.translate(light.x * 0.42, light.y * 0.42);
    ctx.globalAlpha = 0.2;
    for (const width of [0.66, 0.5]) stroke("#2a183c", width);
    ctx.restore();
  }
  ctx.globalAlpha = opacity;
  stroke(DECK_EDGE, MOTORWAY_WIDTH + 0.11);
  ctx.translate(-0.016, -0.02);
  stroke(DECK_LIT, MOTORWAY_WIDTH + 0.06); // the rail in the sun
  ctx.translate(0.028, 0.034);
  stroke(MOTORWAY, MOTORWAY_WIDTH);
  ctx.setLineDash([0.22, 0.3]);
  stroke("#dcbf9e", 0.03);
  ctx.restore();
}

/** The numbers of the motorways on road signs. */
function drawBadges(ctx: Ctx, obs: Observation, faded: ReadonlySet<number>, effects: Effects | undefined, now: number): void {
  const objects = [...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells ?? [b.pos])];
  for (const m of obs.stage2?.motorways ?? []) {
    const share = effects?.share("motorway", m.id, now) ?? 1;
    if (share < UNROLL) continue;
    const place = motorwayBadge(m, motorwayControl(m.from, m.to, obs.width, obs.height), objects);
    const size = calm() ? 1 : overshoot((share - UNROLL) / (1 - UNROLL));
    ctx.globalAlpha = faded.has(m.id) ? 0.5 : 1;
    const sign = { x: place.x - 0.27 * size, y: place.y - 0.22 * size, w: 0.54 * size, h: 0.44 * size };
    box(ctx, sign, 0.12 * size, WOOD_DARK, 0.035);
    box(ctx, sign, 0.09 * size, DECK_LIT);
    label(ctx, String(m.id), place.x, place.y + 0.01, 0.34 * size, INK);
  }
  ctx.globalAlpha = 1;
}

// ---- Cars ----
export interface PlacedCar {
  id: number; color: Color; pose: Pose; loaded: boolean;
  lit: boolean;     // no light under the roof of a house
  braking: boolean; // it waits for a place on the road
  height: number;   // from 0 on the ground to 1 on a motorway
  bend: number;     // how far the cab turns ahead of the bed
  fade: number;     // 1, falls to 0 when the core took the truck away
  look: TruckLook;
  flagged: boolean; veteran: boolean;
}

/** A truck that drives to the right: an open bed behind, a cab with a windshield in front. */
export function drawTruck(ctx: Ctx, { id, color, pose, loaded, lit, braking, height, bend, fade, look, flagged, veteran }: PlacedCar, beam: CanvasGradient, env: Env): void {
  const c = Math.cos(pose.angle ?? 0), s = Math.sin(pose.angle ?? 0);
  const length = 0.66, width = 0.304, back = -length / 2, side = -width / 2, front = length / 2;
  const { truck: top, lit: sunny, side: shade } = PAINT[color];
  ctx.save();
  ctx.globalAlpha = fade;
  drawTruckShadow(ctx, pose, height, lightOf(env));
  ctx.transform(c, s, -s, c, pose.x, pose.y);
  ctx.scale(TRUCK.length / length, TRUCK.width / width); // the numbers below and in detail/trucks.ts belong to this larger drawing
  if (lit) {
    const { end, spread } = beamLook(env.weekPart);
    ctx.beginPath();
    ctx.moveTo(front - 0.03, -0.1);
    ctx.lineTo(end, -spread);
    ctx.lineTo(end, spread);
    ctx.lineTo(front - 0.03, 0.1);
    ctx.fillStyle = beam;
    ctx.fill();
  }
  if (braking) for (const y of [-0.1, 0.1]) disc(ctx, { x: back, y }, 0.08, "rgba(255,60,40,.55)");
  box(ctx, { x: back, y: side, w: bend === 0 ? length : 0.48, h: width }, 0.06, INK, 0.012); // the dark edge parts it from every ground
  const bed = { x: back, y: side, w: 0.41, h: width };
  if (loaded) {
    box(ctx, bed, 0.035, WOOD);
    box(ctx, bed, 0.02, "#4a2a26", -0.03);
    drawLoad(ctx, id, look);
  } else { // a wide frame in the network color around a cream board with the mark
    box(ctx, bed, 0.035, top);
    box(ctx, bed, 0.02, "#ffe6bd", -0.045);
    mark(ctx, color, back + 0.205, 0, 0.09, shade);
  }
  if (braking) for (const y of [-0.1, 0.1]) box(ctx, { x: back - 0.012, y: y - 0.036, w: 0.045, h: 0.072 }, 0.012, "#ff2a1a");
  if (flagged) drawPennants(ctx, env);
  // The cab: roof with the mark, windshield, hood with two lamps.
  const cab = { x: 0.09, y: side, w: front - 0.09, h: width }, shape = [0.03, 0.09, 0.09, 0.03];
  bendCab(ctx, bend);
  if (bend !== 0) box(ctx, cab, shape, INK, 0.012);
  box(ctx, cab, shape, top);
  const up = c * 0.47 - s * 0.88 >= 0 ? -1 : 1; // the side of the cab that looks to the sun
  box(ctx, { x: 0.09, y: up < 0 ? side : -side - 0.085, w: front - 0.13, h: 0.085 }, 0.03, sunny);
  box(ctx, { x: 0.246, y: side + 0.036, w: 0.045, h: width - 0.072 }, [0.012, 0.03, 0.03, 0.012], "#2e2a48");
  mark(ctx, color, 0.166, 0, 0.066, CREAM);
  for (const y of [-0.1, 0.1]) disc(ctx, { x: front - 0.016, y }, 0.022, "#fff3c4");
  drawCabDetails(ctx, look, veteran);
  ctx.restore();
}

/** Where the load lies on a truck. */
const loadPoint = ({ x, y, angle }: Pose): Point => ({ x: x - 0.115 * Math.cos(angle ?? 0), y: y - 0.115 * Math.sin(angle ?? 0) });

export interface DrawOptions {
  life: Life; // of the game that is shown
  now?: number; // the clock of `effects` in milliseconds, never stands still
  time?: number; // seconds of the clock that stands still on pause
  effects?: Effects;
  beat?: number; // from 0 to 1 once a second while the clock runs
  paused?: boolean; // the land loses a third of its color, the orders keep it
  faded?: ReadonlySet<number>; // ids of motorways to draw translucent
  overlay?: (ctx: Ctx, env: Env) => void; // drawn last, in cell units
}

export type Frame = (size: { w: number; h: number }, grid: { width: number; height: number }) => View;


const SETTLE_MS = 120; // the view stands still this long before the layers are painted for it
const REPAINT_MS = 300; // a long move paints the new part of the map in steps

/**
 * A cached picture of the map in the view it was painted for. It is repainted at once when `shape` changes, and in its turn
 * when only the light or the view does. Until then it is moved and scaled to the new view.
 */
class Layer {
  image = document.createElement("canvas");
  view: View = { cell: 1, x: 0, y: 0 };
  painted = 0; // time of the last painting in milliseconds
  shape = "";
  light = "";
}

const sameView = (a: View, b: View): boolean => a.cell === b.cell && a.x === b.x && a.y === b.y;

/** Draws observations on a canvas. Layers that change only with the map or with the hour are cached. */
export class Renderer {
  /** The one place that decides which part of the map is seen. A camera replaces it. */
  frame: Frame = fitView;
  readonly ratio = new PixelRatio();
  /** A layer still waits for the new light or view. The next frame must be drawn too. */
  stale = false;
  private readonly canvas: HTMLCanvasElement;
  private readonly land = new Layer();
  private ground = new Layer();
  private readonly objects = new Layer();
  private readonly flyover = new Layer();
  private oldGround = new Layer(); // the ground before the last road was laid
  private readonly moved = new Layer(); // the land and the old ground in the view of now, while the view moves
  private laying: object | null = null; // the road that `oldGround` belongs to
  private lastObs: Observation | null = null;
  private graph!: RoadGraph;
  private keys = { land: "", ground: "", objects: "", flyover: "" };
  private fixed = new Set<string>(); // cells of houses and of entrances
  private readonly loads = new Map<number, Point>(); // car id -> the load of the truck in the last drawing
  private dpr = 1;
  private view: View = { cell: 1, x: 0, y: 0 }; // in pixels of the canvas
  private corner: Point = { x: 0, y: 0 }; // of the stage on the canvas, in CSS pixels
  private movedAt = -SETTLE_MS; // time of the last change of `view` in milliseconds

  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas; }

  /**
   * `history` holds up to 4 consecutive ticks, newest last. `t` is the part of the last tick already shown.
   */
  draw(history: Observation[], t: number, { life, now = 0, time = 0, effects, beat = 0, paused = false, faded = new Set(), overlay }: DrawOptions): void {
    const obs = history[history.length - 1];
    if (!this.fit(obs, now)) return;
    const { canvas, view: { cell, x, y } } = this;
    const env = makeEnv(obs.tick - 1 + t, time, now / 1000, { x: -x / cell, y: -y / cell, w: canvas.width / cell, h: canvas.height / cell });
    const growing: Growing = new Set(effects?.growing(now));
    this.updateLayers(obs, faded, growing, env, life, now);

    const ctx = canvas.getContext("2d")!;
    const layer = (it: Layer): void => { this.place(ctx, it); this.project(ctx); };
    const controls = obs.stage2?.controls ?? [], motorways = obs.stage2?.motorways ?? [], light = lightOf(env);
    const { low, high } = this.placeCars(history, t, env, life);
    life.nature.update(obs, env, env.now);
    life.weather.update(obs, env, low.map((car) => car.pose));

    // The ground and what lies on it.
    if (!this.fits(this.land)) { // the picture may leave a strip free at the edge
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = LAND;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      this.project(ctx);
      shadeOutside(ctx, obs, env.view, shadowStep(env));
    }
    layer(this.land);
    layer(this.ground);
    if (this.laying === life.roads.laying && life.roads.busy(env.now)) coverNewRoads(ctx, obs, env, life.roads, this.oldLook());
    for (const { at, item } of controls) {
      const share = item === "roundabout" ? effects?.share("roundabout", key(at), now) ?? null : null;
      if (share !== null) drawRoundabout(ctx, at, calm() ? 1 : share);
    }
    drawRoadMarks(ctx, obs, env, life.roads, growing);
    drawJuiceCrates(ctx, obs, env, life.markets);
    life.nature.below(ctx, obs, env);
    life.weather.below(ctx, obs, env);
    life.trucks.drawDust(ctx, env);
    const beam = beamGradient(ctx, env.weekPart);
    for (const car of low) drawTruck(ctx, car, beam, env);
    life.nature.above(ctx, obs, env);
    life.weather.above(ctx, obs, env);

    // Motorways.
    if (motorways.length > 0) layer(this.flyover);
    for (const m of motorways) {
      const share = effects?.share("motorway", m.id, now) ?? null;
      if (share !== null) drawMotorway(ctx, obs, m, faded.has(m.id) ? FADED : 1, light, share);
    }
    drawBadges(ctx, obs, faded, effects, now);
    for (const car of high) drawTruck(ctx, car, beam, env);
    life.trucks.drawLooseLeaves(ctx, env);

    // Farms, markets and orders cover the motorways, a truck on the deck passes behind them.
    layer(this.objects);
    for (const { at, item } of controls) {
      const share = item === "light" ? effects?.share("light", key(at), now) ?? null : null;
      if (share !== null) drawLight(ctx, at, calm() ? 0.999 : share);
    }
    drawTrafficLamps(ctx, obs, env, life.roads, growing);
    drawMarketRoofs(ctx, obs, env, life.markets);
    drawNewFarms(ctx, obs, env, life.farms);
    drawFarmLife(ctx, obs, env, life.farms);
    if (paused) this.pale(ctx);

    // What the player has to read. It keeps its colors on pause.
    for (const b of obs.buildings) {
      const share = effects?.share("blink", b.id, now) ?? null;
      if (share !== null) drawBlink(ctx, b, share);
    }
    for (const b of obs.buildings) drawPins(ctx, obs, b, effects, now);
    for (const b of obs.buildings) drawOverflow(ctx, b, beat);
    drawMarketAlerts(ctx, obs, env, life.markets);
    if (effects) drawRings(ctx, obs, effects, now);
    overlay?.(ctx, env);
  }

  /** The place of the load of a truck in the last drawing, null if the truck was not drawn. */
  loadAt(carId: number): Point | null { return this.loads.get(carId) ?? null; }

  /**
   * Gives the canvas the pixels of its place on the page and asks `frame` for the view. The canvas fills the window. The stage around
   * it in the page is the part that no board of the page covers, and the view belongs to the stage. False: the canvas is not shown.
   */
  private fit(obs: Observation, now: number): boolean {
    const { canvas } = this, dpr = this.dpr = this.ratio.value(window.devicePixelRatio);
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (w === 0 || h === 0) return false;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const stage = canvas.parentElement!, { cell, x, y } = this.frame({ w: stage.clientWidth, h: stage.clientHeight }, obs);
    this.corner = { x: stage.offsetLeft, y: stage.offsetTop };
    const view = { cell: cell * dpr, x: (x + this.corner.x) * dpr, y: (y + this.corner.y) * dpr };
    if (!sameView(view, this.view)) this.movedAt = now;
    this.view = view;
    return true;
  }

  /** The look of the pause: dusk comes from the edges, the middle keeps its light, because roads are built now. */
  private pale(ctx: Ctx): void {
    const { width, height } = this.canvas, dusk = ctx.createRadialGradient(width / 2, height / 2, Math.min(width, height) * 0.3, width / 2, height / 2, Math.hypot(width, height) * 0.56);
    dusk.addColorStop(0, "rgba(62,42,104,.1)");
    dusk.addColorStop(1, "rgba(52,32,92,.5)");
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = dusk;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  /** Turns CSS pixels from the corner of the stage into cells. */
  toCells(x: number, y: number): Point {
    const { corner, dpr, view } = this;
    return { x: ((x + corner.x) * dpr - view.x) / view.cell, y: ((y + corner.y) * dpr - view.y) / view.cell };
  }

  /** Turns cells into CSS pixels from the corner of the stage. */
  toPixels({ x, y }: Point): Point {
    const { corner, dpr, view } = this;
    return { x: (x * view.cell + view.x) / dpr - corner.x, y: (y * view.cell + view.y) / dpr - corner.y };
  }

  /** The motorway under a point given in cells, or null. */
  motorwayAt(p: Point): number | null {
    const { stage2, width, height } = this.lastObs ?? {};
    if (!stage2) return null;
    let best: number | null = null, reach = 0.4;
    for (const m of stage2.motorways) {
      const d = distanceToMotorway(p, m, motorwayControl(m.from, m.to, width!, height!));
      if (d < reach) { best = m.id; reach = d; }
    }
    return best;
  }

  /** One unit is one cell and (0, 0) is the centre of the first cell. */
  private project(ctx: Ctx): void {
    ctx.setTransform(this.view.cell, 0, 0, this.view.cell, this.view.x, this.view.y);
  }

  /** Whether a layer was painted for the view and the canvas of now. */
  private fits({ image, view }: Layer): boolean {
    return sameView(view, this.view) && image.width === this.canvas.width && image.height === this.canvas.height;
  }

  /** Draws the picture of a layer where its cells are now. */
  private place(ctx: Ctx, { image, view }: Layer): void {
    const { scale, x, y } = layerShift(view, this.view);
    ctx.setTransform(scale, 0, 0, scale, x, y);
    ctx.drawImage(image, 0, 0);
  }

  /** What `coverNewRoads` shows in place of a new road: pictures in the view of now. */
  private oldLook(): HTMLCanvasElement[] {
    const layers = [this.land, this.oldGround];
    if (layers.every((it) => this.fits(it))) return layers.map((it) => it.image);
    this.paint(this.moved, (ctx) => { for (const it of layers) this.place(ctx, it); });
    return [this.moved.image];
  }

  private paint(layer: Layer, fill: (ctx: Ctx) => void): void {
    const { image } = layer, { width, height } = this.canvas, ctx = image.getContext("2d")!;
    layer.view = this.view;
    if (image.width !== width || image.height !== height) { image.width = width; image.height = height; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    this.project(ctx);
    fill(ctx);
  }

  /** What each layer shows of the map, as texts, so a new observation of the same map costs nothing. */
  private readMap(obs: Observation): void {
    if (obs === this.lastObs) return;
    this.lastObs = obs;
    const { stage2, width, height, houses, buildings } = obs;
    const lots = buildings.map((b) => [b.id, b.pos, b.cells, b.color, b.kind]);
    const ground = JSON.stringify([width, height, stage2?.map, houses, lots, stage2?.controls, stage2?.motorways, stage2?.bridges, obs.roads, obs.edges]);
    if (ground !== this.keys.ground) {
      this.graph = new RoadGraph(obs);
      this.fixed = new Set([...houses, ...buildings].map((o) => key(o.pos)));
    }
    this.keys = {
      land: JSON.stringify([width, height, stage2?.map, stage2?.water.length]), ground,
      objects: JSON.stringify([houses, lots, stage2?.controls]), flyover: JSON.stringify([width, height, stage2?.motorways, stage2?.controls]),
    };
  }

  /** Repaints the layers whose content changed. A new light, 4 times a week, and a new view may wait: one layer in each frame. */
  private updateLayers(obs: Observation, faded: ReadonlySet<number>, growing: Growing, env: Env, life: Life, now: number): void {
    this.readMap(obs);
    const { keys } = this, hour = String(shadowStep(env)), newFarms = life.farms.newFarms(env.now), still = now - this.movedAt >= SETTLE_MS;
    const only = (kind: string): string => [...growing].filter((name) => name.startsWith(kind)).join();
    this.stale = false;
    let turn = true; // this frame may still repaint a layer that can wait
    const update = (layer: Layer, shape: string, light: string, fill: (ctx: Ctx) => void): void => {
      const lit = light === layer.light;
      if (shape === layer.shape && lit && this.fits(layer)) return;
      if (shape === layer.shape && !(turn && (!lit || still || now - layer.painted >= REPAINT_MS))) { this.stale = true; return; }
      turn = false;
      layer.painted = now;
      layer.shape = shape;
      layer.light = light;
      this.paint(layer, fill);
    };
    update(this.land, keys.land, groundKey(env), (ctx) => {
      drawLand(ctx, obs, env.view, () => drawFields(ctx, obs, env), () => drawBushes(ctx, obs, env, "border"), shadowStep(env));
    });
    const { laying } = life.roads;
    if (laying !== this.laying) { // the old ground covers the new road until it is laid
      this.laying = laying;
      if (laying) { [this.ground, this.oldGround] = [this.oldGround, this.ground]; this.ground.shape = ""; }
    }
    update(this.ground, keys.ground + only("roundabout"), hour, (ctx) => drawGround(ctx, obs, this.graph, growing, env, life));
    update(this.objects, `${keys.objects}${only("light")} new ${[...newFarms].join()}`, hour, (ctx) => drawObjects(ctx, obs, growing, newFarms, env));
    update(this.flyover, `${keys.flyover}${only("motorway")} faded ${[...faded].join()}`, hour, (ctx) => {
      for (const m of obs.stage2?.motorways ?? []) if (!growing.has(`motorway ${m.id}`)) drawMotorway(ctx, obs, m, faded.has(m.id) ? FADED : 1, lightOf(env));
    });
  }

  /** Cars on a motorway or on the cell of its end are drawn above it, the rest below. */
  private placeCars(history: Observation[], t: number, env: Env, life: Life): { low: PlacedCar[]; high: PlacedCar[] } {
    const { trucks, honours } = life;
    const obs = history[history.length - 1], colors = new Map(obs.cars.map((c) => [c.id, c.color]));
    life.drive.observe(obs, this.graph); // does nothing after Life.see, but a loaded game is drawn before its first tick
    const ends = new Set(obs.stage2?.motorways.flatMap((m) => [key(m.from), key(m.to)]));
    const low: PlacedCar[] = [], high: PlacedCar[] = [];
    this.loads.clear();
    for (const [id, pose] of life.drive.poses(obs.tick - 1 + t, env.calm)) {
      const color = colors.get(id);
      if (!color) continue;
      const flying = pose.height > 0, { loaded, braking, height, fade } = pose;
      const cell = `${Math.round(pose.x)},${Math.round(pose.y)}`;
      this.loads.set(id, loadPoint(pose));
      (flying || ends.has(cell) ? high : low).push({
        id, color, pose, lit: flying || !this.fixed.has(cell), loaded, braking,
        height, bend: pose.cab - pose.angle, fade, look: trucks.look(id, env),
        flagged: honours.flagged === id, veteran: honours.veteran === id,
      });
    }
    return { low, high };
  }
}
