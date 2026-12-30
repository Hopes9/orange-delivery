// The look of the game: every color, the light of the hour and the few shapes that all drawings share. Units are cells.
// One low sun stands at the top left. Things have a lit side, a dark side and one long flat shadow, and no outline.
// This file imports nothing from the viewer, so every drawing module may use its constants at the top level.
import type { Color, Point } from "../../src/types.ts";

export type Ctx = CanvasRenderingContext2D;
interface Area { x: number; y: number; w: number; h: number }
export const TAU = Math.PI * 2;

// ---- Palette ----
/** `top` is the color of a network, `lit` its side in the sun, `side` its side in the shade. `truck` is lighter where `top` is hard to see on asphalt. */
export const PAINT: Record<Color, { top: string; lit: string; side: string; truck: string }> = {
  red: { top: "#ee5340", lit: "#ff8a63", side: "#8c2338", truck: "#ff705a" },
  blue: { top: "#357adf", lit: "#82b8ff", side: "#28408f", truck: "#5c9df8" },
  green: { top: "#1fae83", lit: "#6fe0b0", side: "#0e5a55", truck: "#2fbf92" },
  yellow: { top: "#ffc62e", lit: "#ffe88a", side: "#a8631c", truck: "#ffc62e" },
  purple: { top: "#be80ee", lit: "#e2b6ff", side: "#572b84", truck: "#be80ee" },
};
export const ROAD = "#493c4c", ROAD_LIT = "#6d5a6a", VERGE = "#e3c98d", PAVING = "#dcb988", JOINT = "rgba(150,104,72,.35)";
export const MOTORWAY = "#c4a080", DECK_LIT = "#e2cba6", DECK_EDGE = "#7b5c56", JAM = "255,74,38";
export const CREAM = "#fff3d9", INK = "#33233a", WOOD = "#c98a55", WOOD_LIT = "#e9bd84", WOOD_DARK = "#7a4632";
export const FRUIT = "#ff8f1c", FRUIT_LIT = "#ffcf7a", FRUIT_DARK = "#d9611a", LEAF = "#4f9a3f";
export const GOOD = "#ffb02e", WARN = "#ff8a1c", DANGER = "#ff3b2a", BAD = "#ff5a45";
export const LAND = "#8f9566"; // the grove around the map, where no picture of the land reaches
/** Cells of land and water around the grid. A map shown whole on an upright phone has up to 30 rows of them at one side. */
export const OUTSIDE = 34;
const SHADE = "42,24,60"; // every shadow has this color

const FONT = `"Avenir Next", "Segoe UI", system-ui, sans-serif`;
export const font = (size: number, weight = 700): string => `${weight} ${size}px ${FONT}`;

// ---- Numbers ----
/** The same number from 0 to 1 for the same text. */
export function noise(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function corner(a: number, b: number, seed: number): number {
  const k = a * 7919 + b * 104729 + seed * 31;
  let h = Math.imul(k ^ (k >>> 13), 1274126177) ^ seed * 2654435;
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}
/** Smooth noise from 0 to 1. */
export function field(x: number, y: number, seed: number): number {
  const i = Math.floor(x), j = Math.floor(y), p = x - i, q = y - j, u = p * p * (3 - 2 * p), v = q * q * (3 - 2 * q);
  return (corner(i, j, seed) * (1 - u) + corner(i + 1, j, seed) * u) * (1 - v) + (corner(i, j + 1, seed) * (1 - u) + corner(i + 1, j + 1, seed) * u) * v;
}

const parts = (color: string): number[] => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
/** A color between two others. `t` from 0 to 1. */
export function mix(a: string, b: string, t: number): string {
  const p = parts(a), q = parts(b);
  return `#${p.map((v, i) => Math.round(v + (q[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}

// ---- The light of the hour ----
type Rgb = readonly [number, number, number];
export interface Hour {
  shadow: Point;      // end of the shadow of an object of height 1
  shade: number;      // its opacity
  lit: Rgb; land: Rgb; dark: Rgb;    // slopes to the sun, flat land, slopes away from it
  water: readonly string[];          // from the sunny corner to the far one
  grove: string;      // the land around the map is multiplied by this color
}
/** Four parts of a week: a cool morning, a clear day, the golden hour, the red end. The shadows turn and grow, the sun stays low. */
export const HOURS: readonly Hour[] = [
  { shadow: { x: 0.72, y: 0.56 }, shade: 0.36, lit: [240, 218, 148], land: [184, 184, 108], dark: [104, 142, 112], water: ["#f0cfae", "#a5b8ae", "#4c97a6", "#236587"], grove: "#7674a4" },
  { shadow: { x: 0.76, y: 0.48 }, shade: 0.38, lit: [248, 214, 128], land: [194, 184, 94], dark: [110, 146, 94], water: ["#f2c79a", "#a9b8a4", "#4d9aa4", "#246c88"], grove: "#74689f" },
  { shadow: { x: 0.92, y: 0.5 }, shade: 0.42, lit: [247, 206, 120], land: [197, 178, 91], dark: [113, 141, 91], water: ["#f0b98a", "#a9b3a0", "#4f97a0", "#256a86"], grove: "#6f619c" },
  { shadow: { x: 1.12, y: 0.5 }, shade: 0.46, lit: [255, 192, 112], land: [204, 166, 88], dark: [118, 126, 94], water: ["#ffab7c", "#b9a59a", "#5c8c9a", "#2b5c80"], grove: "#6b5492" },
];

// ---- Shapes ----
export const dot = (ctx: Ctx, x: number, y: number, r: number, color: string | CanvasGradient): void => {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0, r), 0, TAU);
  ctx.fillStyle = color;
  ctx.fill();
};
export const slab = (ctx: Ctx, x: number, y: number, w: number, h: number, radius: number | number[], color: string | CanvasGradient): void => {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = color;
  ctx.fill();
};

/** An orange with the light from the top left. The leaf needs a radius that leaves room for it. */
export function orange(ctx: Ctx, x: number, y: number, r: number, leaf = true): void {
  dot(ctx, x, y, r, FRUIT_DARK);
  dot(ctx, x - r * 0.08, y - r * 0.1, r * 0.88, FRUIT);
  dot(ctx, x - r * 0.32, y - r * 0.34, r * 0.32, FRUIT_LIT);
  if (!leaf) return;
  ctx.beginPath();
  ctx.ellipse(x + r * 0.36, y - r * 0.86, r * 0.5, r * 0.25, -0.5, 0, TAU);
  ctx.fillStyle = LEAF;
  ctx.fill();
}

const BLUR_CELL = 15; // pixels of a cell in the small picture of the shadows, which makes their edges soft
/**
 * Paints all shadows of a layer as one flat shape, so that two shadows never add up. `paint` uses `cast` and `castDot`.
 * The shape is drawn small and enlarged. That gives soft edges in every browser, without a filter.
 */
export function shadows(ctx: Ctx, alpha: number, paint: (small: Ctx) => void, soft = 1): void {
  const m = ctx.getTransform(), k = Math.min(1, BLUR_CELL / soft / m.a), { width, height } = ctx.canvas;
  const small = document.createElement("canvas");
  small.width = Math.ceil(width * k);
  small.height = Math.ceil(height * k);
  const s = small.getContext("2d")!;
  s.setTransform(m.a * k, 0, 0, m.d * k, m.e * k, m.f * k);
  s.fillStyle = s.strokeStyle = `rgb(${SHADE})`;
  s.lineCap = "round";
  paint(s);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(small, 0, 0, small.width / k, small.height / k);
  ctx.restore();
}
/** The shadow of a box: its outline moved along the light. */
export function cast(ctx: Ctx, { x, y, w, h }: Area, high: number, light: Point): void {
  const dx = light.x * high, dy = light.y * high;
  ctx.beginPath();
  for (const [a, b] of [[x, y + h], [x, y], [x + w, y], [x + w + dx, y + dy], [x + w + dx, y + h + dy], [x + dx, y + h + dy]]) ctx.lineTo(a, b);
  ctx.closePath();
  ctx.fill();
}
export function castDot(ctx: Ctx, x: number, y: number, r: number, high: number, light: Point): void {
  ctx.lineWidth = r * 2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + light.x * high, y + light.y * high);
  ctx.stroke();
}
export const shadeColor = (alpha: number): string => `rgba(${SHADE},${alpha})`;

/** A wooden board that lies on the map, for texts. `px` is the size of a CSS pixel in cells. */
export function plate(ctx: Ctx, { x, y, w, h }: Area, px: number, edge = "#8a4a30"): void {
  slab(ctx, x + 4 * px, y + 4 * px, w, h, 5 * px, shadeColor(0.42));
  slab(ctx, x, y, w, h + 2 * px, 5 * px, edge);
  const light = ctx.createLinearGradient(x, y, x + w, y + h);
  light.addColorStop(0, "#fff0cb");
  light.addColorStop(1, "#edc48a");
  slab(ctx, x, y, w, h, 5 * px, light);
}

// ---- Trees ----
const CROWNS = {
  grid: ["#3d6547", "#5f8f4a", "#a6c052", "#e8dd7c"], // inside the map
  grove: ["#2f5148", "#4d7a48", "#8fab4c", "#d3cf6a"], // around it
} as const;
const SHAPES = 6, ROOM = 1.3; // different trees, and half the side of their picture in radii
const pictures = new Map<string, HTMLCanvasElement>();

function paintTree(ctx: Ctx, r: number, n: number, [low, mid, lit, tip]: readonly string[], fruit: number): void {
  const lobes = (size: number, dx: number, dy: number, color: string): void => {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * TAU + n * 5, q = r * size, x = dx * r + Math.cos(a) * q * 0.52, y = dy * r + Math.sin(a) * q * 0.52;
      ctx.moveTo(x + q * 0.56, y);
      ctx.arc(x, y, q * 0.56, 0, TAU);
    }
    ctx.fillStyle = color;
    ctx.fill();
  };
  lobes(0.95, 0, 0, low);
  lobes(0.78, -0.12, -0.11, mid);
  lobes(0.53, -0.25, -0.23, lit);
  for (let i = 0; i < 4; i++) dot(ctx, -r * 0.34 + Math.cos(n * 9 + i * 1.7) * r * 0.24, -r * 0.34 + Math.sin(n * 9 + i * 1.7) * r * 0.22, r * 0.095, tip);
  for (let i = 0; i < fruit; i++) {
    const a = n * 20 + i * 2.4, d = r * (0.36 + 0.3 * noise(`${n}f${i}`));
    orange(ctx, Math.cos(a) * d, Math.sin(a) * d, r * 0.15, false);
  }
}

/** A tree from a stock of ready pictures, because a map has hundreds of them. */
export function tree(ctx: Ctx, x: number, y: number, r: number, kind: keyof typeof CROWNS, n: number, fruit = 0): void {
  const shape = Math.min(SHAPES - 1, Math.floor(n * SHAPES));
  if (typeof document === "undefined") return paintTree(ctx, r, n, CROWNS[kind], fruit); // a test without a page
  const size = Math.max(6, Math.ceil(ctx.getTransform().a * 0.5));
  const name = `${kind}/${shape}/${fruit}/${size}`;
  let image = pictures.get(name);
  if (!image) {
    if (pictures.size > 160) pictures.clear(); // many zoom steps
    image = document.createElement("canvas");
    image.width = image.height = Math.ceil(size * ROOM * 2);
    const c = image.getContext("2d")!;
    c.translate(image.width / 2, image.height / 2);
    paintTree(c, size, (shape + 0.5) / SHAPES, CROWNS[kind], fruit);
    pictures.set(name, image);
  }
  const half = r * ROOM;
  ctx.drawImage(image, x - half, y - half, half * 2, half * 2);
}
