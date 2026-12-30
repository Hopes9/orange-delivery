// Shared helpers of the stage 2 core tests.
import assert from "node:assert/strict";
import { createGame } from "../../src/core.ts";
import type { Command, Game, GameEvent, Item, MapName, Observation, Point } from "../../src/types.ts";
import { WEEK_TICKS } from "../../src/types.ts";
import { configFor, findPath, inside, key, ok, same, solidCells } from "./player.ts";

export const MAPS: MapName[] = ["river", "delta", "lake"];
export const SEEDS = [1, 2, 3, 4, 5, 6];
export const newGame = (map: MapName = "river", seed = 1): Game => createGame(configFor(map, seed));
export const pt = (x: number, y: number): Point => ({ x, y });
export const step1: Command = { type: "step", ticks: 1 };

export function rejected(game: Game, cmd: unknown, reason: RegExp): void {
  const before = game.observe();
  const r = game.apply(cmd as Command);
  assert.equal(r.ok, false, `accepted ${JSON.stringify(cmd)}`);
  assert.match(r.error!, reason);
  assert.deepEqual(r.events, []);
  assert.deepEqual(game.observe(), before);
}

/** Top left corner of a land area without objects and roads, `margin` cells away from everything. */
export function freeArea(o: Observation, w: number, h: number): Point {
  const taken = solidCells(o);
  for (const p of [...o.stage2!.water, ...o.roads]) taken.add(key(p));
  for (let y = 0; y + h <= o.height; y++) {
    for (let x = 0; x + w <= o.width; x++) {
      let free = true;
      for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) if (taken.has(`${x + dx},${y + dy}`)) free = false;
      if (free) return pt(x, y);
    }
  }
  throw new Error("no free area");
}
/** Moves a drawing to a free area. */
export const shift = (origin: Point, cells: number[][]): Point[] => cells.map(([x, y]) => pt(origin.x + x, origin.y + y));

/** A game in week 2 whose first offer contained `item`, with that option chosen. */
export function gameWith(item: Item, map: MapName = "lake"): Game {
  for (let seed = 1; seed < 200; seed++) {
    const game = newGame(map, seed);
    ok(game, { type: "step", ticks: WEEK_TICKS });
    const option = game.observe().stage2!.offer!.findIndex((r) => r.item === item);
    if (option < 0) continue;
    ok(game, { type: "choose", option: option as 0 | 1 });
    return game;
  }
  throw new Error(`no offer with ${item}`);
}

/** A straight crossing: land, water cells, land. All cells are free. */
export function crossing(o: Observation, dx: number, dy: number): Point[] {
  const water = new Set(o.stage2!.water.map(key));
  const taken = solidCells(o);
  for (const w of o.stage2!.water) {
    const start = pt(w.x - dx, w.y - dy);
    if (!inside(start) || water.has(key(start)) || taken.has(key(start))) continue;
    const path = [start];
    let p = w;
    while (inside(p) && water.has(key(p))) { path.push(p); p = pt(p.x + dx, p.y + dy); }
    if (inside(p) && !taken.has(key(p)) && path.length < 6) return [...path, p];
  }
  throw new Error("no crossing");
}

export const degreeOf = (o: Observation, p: Point): number => o.edges.filter((e) => same(e.a, p) || same(e.b, p)).length
  + o.stage2!.motorways.filter((m) => same(m.from, p) || same(m.to, p)).length;
/** Edges that count for the junction rule. */
export function junctionEdges(o: Observation, p: Point): number {
  const toHouse = o.edges.filter((e) => (same(e.a, p) && o.houses.some((h) => same(h.pos, e.b)))
    || (same(e.b, p) && o.houses.some((h) => same(h.pos, e.a)))).length;
  return degreeOf(o, p) - toHouse;
}
export const lastCar = (o: Observation, id: number) => o.cars.find((c) => c.id === id)!;

/** Steps 1 tick at a time and calls `check` until it returns true. */
export function watch(game: Game, check: (o: Observation, before: Observation, events: GameEvent[]) => boolean, limit = 2000): Observation {
  let before = game.observe();
  for (let i = 0; i < limit; i++) {
    if (before.stage2!.offer) ok(game, { type: "choose", option: 0 });
    const events = ok(game, step1);
    const o = game.observe();
    if (check(o, before, events)) return o;
    before = o;
  }
  throw new Error(`condition not met in ${limit} ticks`);
}

export function redRoute(game: Game): Point[] {
  const o = game.observe();
  const path = findPath(o, o.houses[0].pos, [o.buildings[0].pos]);
  assert.ok(path);
  return path;
}

/** Pins that appeared at each building between two ticks. */
export function newPins(o: Observation, before: Observation): Map<number, number> {
  const added = new Map<number, number>();
  for (const b of o.buildings) {
    const arrivals = o.cars.filter((c) => c.status === "toHome" && same(c.pos, b.pos)
      && before.cars.find((x) => x.id === c.id)?.status === "toBuilding").length;
    const n = b.pins + arrivals - (before.buildings.find((x) => x.id === b.id)?.pins ?? 0);
    if (n > 0) added.set(b.id, n);
  }
  return added;
}
