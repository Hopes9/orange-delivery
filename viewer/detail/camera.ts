// The camera of the board. A view says where the cells are on the screen. The first part is pure math without DOM.
import type { Point } from "../../src/types.ts";

/** CSS pixels per cell, and the position of the centre of cell (0, 0) from the corner of the board. */
export interface View { cell: number; x: number; y: number }
export interface Size { w: number; h: number }
export interface Grid { width: number; height: number }

export const TOUCH_CELL = 24; // the smallest cell that a finger can hit
const CLOSE_CELL = 30; // the close view when the points do not fit anyway
const MAX_CELL = 64;
const GLIDE = 0.35; // seconds

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** The whole grid with half a cell around it. The renderer uses it without a camera. */
export function fitView({ w, h }: Size, { width, height }: Grid): View {
  const cell = Math.min(w / (width + 1), h / (height + 1));
  return { cell, x: (w - (width - 1) * cell) / 2, y: (h - (height - 1) * cell) / 2 };
}

export const maxCell = (size: Size, grid: Grid): number => Math.max(MAX_CELL, fitView(size, grid).cell * 2.5);

/** Keeps the zoom in its limits and the grid on the board. A side that fits is centred. */
export function clampView(view: View, size: Size, grid: Grid): View {
  const fit = fitView(size, grid);
  const cell = clamp(view.cell, fit.cell, maxCell(size, grid));
  const place = (at: number, room: number, count: number): number =>
    ((count + 1) * cell <= room + 0.01 ? (room - (count - 1) * cell) / 2 : clamp(at, room - count * cell, cell));
  return { cell, x: place(view.x, size.w, grid.width), y: place(view.y, size.h, grid.height) };
}

export const toCell = (view: View, p: Point): Point => ({ x: (p.x - view.x) / view.cell, y: (p.y - view.y) / view.cell });
export const toScreen = (view: View, p: Point): Point => ({ x: view.x + p.x * view.cell, y: view.y + p.y * view.cell });

/** The view of cell size `cell` that has the cell point `at` at the screen point `screen`. */
export function viewWith(cell: number, at: Point, screen: Point): View {
  return { cell, x: screen.x - at.x * cell, y: screen.y - at.y * cell };
}

/** Zooms and keeps the point under `screen` where it is. The limits apply before, so the point does not slide at a limit. */
export function zoomAt(view: View, screen: Point, factor: number, size: Size, grid: Grid): View {
  const cell = clamp(view.cell * factor, fitView(size, grid).cell, maxCell(size, grid));
  return clampView(viewWith(cell, toCell(view, screen), screen), size, grid);
}

export function panView(view: View, dx: number, dy: number, size: Size, grid: Grid): View {
  return clampView({ cell: view.cell, x: view.x + dx, y: view.y + dy }, size, grid);
}

export type Pair = readonly [Point, Point];
const between = ([a, b]: Pair): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const apart = ([a, b]: Pair): number => Math.max(8, Math.hypot(a.x - b.x, a.y - b.y)); // fingers never meet

/** Two fingers move and zoom at once. The cells under them stay under them. */
export function pinchView(view: View, before: Pair, after: Pair, size: Size, grid: Grid): View {
  const cell = clamp(view.cell * apart(after) / apart(before), fitView(size, grid).cell, maxCell(size, grid));
  return clampView(viewWith(cell, toCell(view, between(before)), between(after)), size, grid);
}

/** A view where cells can be hit by a finger, around `points`, usually farms and markets. With `all` every point is in sight, also if the cells get smaller. */
export function closeView(points: Point[], size: Size, grid: Grid, all = false): View {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const [left, right, top, bottom] = points.length > 0
    ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [0, grid.width - 1, 0, grid.height - 1];
  const roomWith = (edge: number): number => Math.min(size.w / (right - left + edge), size.h / (bottom - top + edge));
  const room = roomWith(4), cell = all && room < TOUCH_CELL ? roomWith(2) : room >= TOUCH_CELL ? Math.min(room, 44) : roomWith(2) >= TOUCH_CELL ? TOUCH_CELL : CLOSE_CELL;
  const at = { x: (left + right) / 2, y: (top + bottom) / 2 };
  return clampView(viewWith(cell, at, { x: size.w / 2, y: size.h / 2 }), size, grid);
}

/** The visible part of the plane in cells, as the drawing functions need it. */
export function visible(view: View, { w, h }: Size): { x: number; y: number; w: number; h: number } {
  return { x: -view.x / view.cell, y: -view.y / view.cell, w: w / view.cell, h: h / view.cell };
}

/** How to draw a picture made with view `from` so that it fits view `to`: scale it, then move it. */
export function layerShift(from: View, to: View): { scale: number; x: number; y: number } {
  const scale = to.cell / from.cell;
  return { scale, x: to.x - from.x * scale, y: to.y - from.y * scale };
}

const sameView = (a: View, b: View): boolean =>
  Math.abs(a.cell - b.cell) < 0.01 && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

/** The state of the camera. The page asks for `view` and calls `step` once per frame. */
export class Camera {
  view: View = { cell: 1, x: 0, y: 0 };
  size: Size = { w: 0, h: 0 };
  grid: Grid;
  private whole = true; // the whole map is shown and stays so when the board gets another size
  private glide: { from: View; to: View; part: number } | null = null;
  private first: Point[] | null = null; // the points of `start` until the size of the board is known
  private held: Point[] | null = null; // points that stay in sight in every size

  constructor(grid: Grid) { this.grid = grid; }

  get isWhole(): boolean { return this.whole; }
  /** Whether a cell of the whole map is too small for a finger. */
  get isSmall(): boolean { return fitView(this.size, this.grid).cell < TOUCH_CELL; }

  /** Call it before drawing. A closer view keeps its centre. Returns whether the view changed. */
  resize(size: Size, grid: Grid = this.grid): boolean {
    if (size.w <= 0 || size.h <= 0) return false;
    if (size.w === this.size.w && size.h === this.size.h && grid.width === this.grid.width && grid.height === this.grid.height) return false;
    const old = this.size, centre = toCell(this.view, { x: old.w / 2, y: old.h / 2 });
    this.size = size;
    this.grid = grid;
    this.glide = null;
    this.set(this.whole || old.w === 0 ? fitView(size, grid) : viewWith(this.view.cell, centre, { x: size.w / 2, y: size.h / 2 }));
    const points = this.first ?? this.held;
    if (points) this.start(points, this.held !== null);
    return true;
  }

  set(view: View): void {
    this.view = clampView(view, this.size, this.grid);
    this.whole = this.view.cell <= fitView(this.size, this.grid).cell * 1.001;
  }

  /** Moves to `view` in 0.35 s, or at once if `calm`. */
  goTo(view: View, calm: boolean): void {
    const to = clampView(view, this.size, this.grid);
    this.glide = null;
    if (calm || sameView(this.view, to)) this.set(to);
    else this.glide = { from: this.view, to, part: 0 };
  }

  /** The start of a game: the whole map, or a close view around `points` where the whole map is too small to touch. With `hold` it is made again for every new size, until `free`. */
  start(points: Point[], hold = false): void {
    this.glide = null;
    this.held = hold ? points : null;
    this.first = this.size.w === 0 ? points : null;
    if (this.first) return;
    this.set(this.isSmall ? closeView(points, this.size, this.grid, hold) : fitView(this.size, this.grid));
  }
  free(): void { this.held = null; }

  /** The place of the camera without the size of the board, so that it survives a turned phone. */
  get place(): { cell: number; at: Point } { return { cell: this.view.cell, at: toCell(this.view, { x: this.size.w / 2, y: this.size.h / 2 }) }; }
  set place({ cell, at }: { cell: number; at: Point }) { this.glide = this.held = null; this.set(viewWith(cell, at, { x: this.size.w / 2, y: this.size.h / 2 })); }

  showAll(): void { this.glide = this.first = this.held = null; this.set(fitView(this.size, this.grid)); }

  /** The button "Вся карта" / "Ближе". */
  toggle(points: Point[], calm: boolean): void {
    if (!this.whole) return this.goTo(fitView(this.size, this.grid), calm);
    const close = closeView(points, this.size, this.grid), { cell } = this.view;
    this.goTo(close.cell > cell * 1.3 ? close : this.zoomed(1.6), calm);
  }

  zoomBy(factor: number, calm: boolean): void { this.goTo(this.zoomed(factor), calm); }

  /** Brings a cell to the centre, for example a market that overflows. Does nothing while the whole map is shown. */
  focus(p: Point, calm: boolean): void {
    if (!this.whole) this.goTo(viewWith(this.view.cell, p, { x: this.size.w / 2, y: this.size.h / 2 }), calm);
  }

  pan(dx: number, dy: number): void { this.glide = null; this.set(panView(this.view, dx, dy, this.size, this.grid)); }
  zoom(at: Point, factor: number): void { this.glide = null; this.set(zoomAt(this.view, at, factor, this.size, this.grid)); }
  pinch(before: Pair, after: Pair): void { this.glide = null; this.set(pinchView(this.view, before, after, this.size, this.grid)); }

  /** Continues a move. Returns whether the view changed, so the board has to be drawn again. */
  step(seconds: number): boolean {
    const { glide } = this;
    if (!glide) return false;
    glide.part = Math.min(1, glide.part + seconds / GLIDE);
    const t = 1 - (1 - glide.part) ** 3, { from, to } = glide;
    const mix = (a: number, b: number): number => a + (b - a) * t;
    this.set({ cell: mix(from.cell, to.cell), x: mix(from.x, to.x), y: mix(from.y, to.y) });
    if (glide.part === 1) { this.glide = null; this.set(to); } // without rounding errors
    return true;
  }

  private zoomed(factor: number): View {
    return zoomAt(this.view, { x: this.size.w / 2, y: this.size.h / 2 }, factor, this.size, this.grid);
  }
}

/** Which fingers draw and which move the camera. One finger draws. From the second one on, all belong to the camera until every finger is up. */
export class Fingers {
  private readonly down = new Map<number, Point>();
  private camera = false;

  /** Returns true if the camera takes the finger. */
  press(id: number, p: Point): boolean {
    this.down.set(id, p);
    if (this.down.size > 1) this.camera = true;
    return this.camera;
  }

  /** The first two fingers before and after the move, or null if the camera does not move. */
  move(id: number, p: Point): { before: Pair; after: Pair } | null {
    if (!this.down.has(id)) return null;
    const before = this.pair();
    this.down.set(id, p);
    const after = this.pair();
    return this.camera && before && after ? { before, after } : null;
  }

  /** Returns true if the finger belonged to the camera. */
  release(id: number): boolean {
    const mine = this.camera && this.down.has(id);
    this.down.delete(id);
    if (this.down.size === 0) this.camera = false;
    return mine;
  }

  owns(id: number): boolean { return this.camera && this.down.has(id); }

  private pair(): Pair | null {
    const [a, b] = this.down.values();
    return a && b ? [a, b] : null;
  }
}

export interface CameraEvents {
  cancel(): void; // a second finger came down: drop the plan of the first one
  change(): void; // the view changed: draw the board
}

const PAN_KEYS: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/**
 * Pointer input of the camera: two fingers, the middle button, the wheel or a trackpad. It listens in the capture phase and
 * stops the events it uses, so the drawing tools of the same canvas never see them.
 */
export class CameraInput {
  private readonly canvas: HTMLCanvasElement;
  private readonly camera: Camera;
  private readonly events: CameraEvents;
  private readonly fingers = new Fingers();
  private grab: { id: number; at: Point } | null = null; // the middle button

  constructor(canvas: HTMLCanvasElement, camera: Camera, events: CameraEvents) {
    this.canvas = canvas;
    this.camera = camera;
    this.events = events;
    const on = (type: string, action: (event: PointerEvent) => boolean): void => {
      canvas.addEventListener(type, (event) => {
        if (action(event as PointerEvent)) { event.preventDefault(); event.stopImmediatePropagation(); }
      }, { capture: true });
    };
    on("pointerdown", (event) => this.press(event));
    on("pointermove", (event) => this.move(event));
    for (const type of ["pointerup", "pointercancel"]) on(type, (event) => this.release(event));
    canvas.addEventListener("wheel", (event) => this.wheel(event), { passive: false });
  }

  /** Arrow keys move a closer view. Returns whether the key was used. */
  key(code: string): boolean {
    const way = PAN_KEYS[code];
    if (!way || this.camera.isWhole) return false;
    this.camera.pan(way[0] * 60, way[1] * 60);
    this.events.change();
    return true;
  }

  private at(event: MouseEvent): Point {
    const area = this.canvas.parentElement!.getBoundingClientRect(); // the stage, see `fit` in draw.ts
    return { x: event.clientX - area.left, y: event.clientY - area.top };
  }

  private press(event: PointerEvent): boolean {
    if (event.pointerType === "touch") {
      const taken = this.fingers.press(event.pointerId, this.at(event));
      if (taken) { this.canvas.setPointerCapture(event.pointerId); this.events.cancel(); }
      return taken;
    }
    if (event.button !== 1) return false;
    this.grab = { id: event.pointerId, at: this.at(event) };
    this.canvas.setPointerCapture(event.pointerId);
    return true;
  }

  private move(event: PointerEvent): boolean {
    const p = this.at(event);
    if (this.grab?.id === event.pointerId) {
      this.camera.pan(p.x - this.grab.at.x, p.y - this.grab.at.y);
      this.grab.at = p;
      this.events.change();
      return true;
    }
    const moved = this.fingers.move(event.pointerId, p);
    if (moved) { this.camera.pinch(moved.before, moved.after); this.events.change(); }
    return this.fingers.owns(event.pointerId);
  }

  private release(event: PointerEvent): boolean {
    if (this.grab?.id === event.pointerId) { this.grab = null; return true; }
    return this.fingers.release(event.pointerId);
  }

  /** A pinch on a trackpad arrives as a wheel with ctrl. Without it the wheel moves a closer view. */
  private wheel(event: WheelEvent): void {
    const line = event.deltaMode === 0 ? 1 : 16;
    const zoom = event.ctrlKey || event.metaKey;
    if (!zoom && this.camera.isWhole) return;
    event.preventDefault();
    if (zoom) this.camera.zoom(this.at(event), Math.exp(-clamp(event.deltaY * line, -60, 60) * 0.01));
    else this.camera.pan(-event.deltaX * line, -event.deltaY * line);
    this.events.change();
  }
}
