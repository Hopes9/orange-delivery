// Geometry of the map: water, land regions, and where a stage 2 object may stand.
import type { Point } from "../types.ts";

export type Kind = "house" | "building";

export const manhattan = (a: Point, b: Point): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
/** True if the two cells are equal or neighbours, also diagonally. */
export const touches = (a: Point, b: Point): boolean => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;

/** Cells an object may cover: not on the border and not in contact with water. */
export function objectCells(width: number, height: number, water: Point[]): Point[] {
  const cells: Point[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (!water.some((w) => touches(w, { x, y }))) cells.push({ x, y });
    }
  }
  return cells;
}

/** The cells of an object at `pos`. `shape` holds offsets from `pos`. */
export const cellsAt = (pos: Point, shape: Point[]): Point[] => shape.map((s) => ({ x: pos.x + s.x, y: pos.y + s.y }));

export interface Space {
  /** Number of the land region of a cell. */
  regionOf(p: Point): number;
  /** May an object with its access cell at `pos` stand on `cells`, given the objects added so far? */
  fits(kind: Kind, pos: Point, cells: Point[], isRoad: (p: Point) => boolean): boolean;
  add(kind: Kind, pos: Point, cells: Point[]): void;
}

const FREE = 0;
const WATER = 1;
const HOUSE = 2;
const BUILDING = 3;

/** Stage 2 placement rules. Knows water and objects. Roads come in through `isRoad`. */
export function createSpace(width: number, height: number, water: Point[]): Space {
  const grid = new Uint8Array(width * height);
  const at = (p: Point): number => p.y * width + p.x;
  const inside = (p: Point): boolean => p.x >= 0 && p.y >= 0 && p.x < width && p.y < height;
  for (const w of water) grid[at(w)] = WATER;
  const allowed = new Uint8Array(width * height);
  for (const p of objectCells(width, height, water)) allowed[at(p)] = 1;
  const access: { kind: Kind; pos: Point }[] = [];

  const straight = (c: number): number[] => {
    const x = c % width;
    return [c - width, c + width, x > 0 ? c - 1 : -1, x < width - 1 ? c + 1 : -1].filter((n) => n >= 0 && n < grid.length);
  };
  const around = (p: Point): Point[] => {
    const cells: Point[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const n = { x: p.x + dx, y: p.y + dy };
        if ((dx !== 0 || dy !== 0) && inside(n)) cells.push(n);
      }
    }
    return cells;
  };

  /** Marks the free land connected to `start` and returns the number of cells. */
  function fill(start: number, mark: Int32Array, value: number): number {
    mark[start] = value;
    const queue = [start];
    for (const c of queue) {
      for (const n of straight(c)) if (grid[n] === FREE && mark[n] === -1) { mark[n] = value; queue.push(n); }
    }
    return queue.length;
  }

  const region = new Int32Array(grid.length).fill(-1);
  /** Land cells of each region that are not under an object. */
  const freeCells: number[] = [];
  for (let c = 0; c < grid.length; c++) {
    if (grid[c] === FREE && region[c] === -1) freeCells.push(fill(c, region, freeCells.length));
  }

  /** Every object needs a free cell beside it. An entrance also needs 2 free cells around it. */
  const accessible = (kind: Kind, pos: Point): boolean => straight(at(pos)).some((n) => grid[n] === FREE)
    && (kind === "house" || around(pos).filter((n) => grid[at(n)] === FREE).length >= 2);

  function staysOpen(kind: Kind, pos: Point, cells: Point[], isRoad: (p: Point) => boolean): boolean {
    if (!accessible(kind, pos)) return false;
    if (kind === "building" && around(pos).filter((n) => grid[at(n)] === FREE && !isRoad(n)).length < 2) return false;
    if (!access.every((o) => accessible(o.kind, o.pos))) return false;
    // All free land of the region must stay one piece.
    const start = straight(at(pos)).find((n) => grid[n] === FREE)!;
    return fill(start, new Int32Array(grid.length).fill(-1), 1) === freeCells[region[at(pos)]] - cells.length;
  }

  return {
    regionOf: (p) => region[at(p)],

    fits(kind, pos, cells, isRoad) {
      if (!cells.every((c) => inside(c) && allowed[at(c)] && grid[at(c)] === FREE && !isRoad(c))) return false;
      // Buildings keep 1 cell to every object. Houses may touch houses.
      const near = cells.flatMap(around).map((n) => grid[at(n)]);
      if (near.includes(BUILDING) || (kind === "building" && near.includes(HOUSE))) return false;
      for (const c of cells) grid[at(c)] = kind === "house" ? HOUSE : BUILDING;
      const open = staysOpen(kind, pos, cells, isRoad);
      for (const c of cells) grid[at(c)] = FREE;
      return open;
    },

    add(kind, pos, cells) {
      for (const c of cells) grid[at(c)] = kind === "house" ? HOUSE : BUILDING;
      freeCells[region[at(pos)]] -= cells.length;
      access.push({ kind, pos });
    },
  };
}
