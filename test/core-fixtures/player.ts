// Simple stage 2 player for the core tests. It connects every object to its color by the cheapest path.
import assert from "node:assert/strict";
import { createGame } from "../../src/core.ts";
import type { Command, Game, GameConfig, GameEvent, Item, MapName, Observation, Point } from "../../src/types.ts";
import { STAGE2 } from "../../src/types.ts";

export const DIRS8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
export const key = (p: Point): string => `${p.x},${p.y}`;
export const same = (a: Point | null, b: Point | null): boolean => !!a && !!b && a.x === b.x && a.y === b.y;
export const inside = (p: Point): boolean => p.x >= 0 && p.y >= 0 && p.x < STAGE2.width && p.y < STAGE2.height;
export const isDiagonal = (a: Point, b: Point): boolean => a.x !== b.x && a.y !== b.y;

export const configFor = (map: MapName, seed: number, target: number = STAGE2.target): GameConfig =>
  ({ seed, width: STAGE2.width, height: STAGE2.height, target, map });

export function ok(game: Game, cmd: Command): GameEvent[] {
  const r = game.apply(cmd);
  assert.equal(r.ok, true, r.error);
  return r.events;
}

export const solidCells = (o: Observation): Set<string> =>
  new Set([...o.houses.map((h) => h.pos), ...o.buildings.flatMap((b) => b.cells!)].map(key));

/** Cheapest legal path from `from` to one of `goals`, or null. Uses at most the bridges in the inventory. */
export function findPath(o: Observation, from: Point, goals: Point[]): Point[] | null {
  const solid = solidCells(o);
  const water = new Set(o.stage2!.water.map(key));
  const roads = new Set(o.roads.map(key));
  const links = new Set(o.edges.flatMap(({ a, b }) => [`${key(a)}|${key(b)}`, `${key(b)}|${key(a)}`]));
  const goal = new Set(goals.map(key));
  const cost = new Map([[key(from), 0]]);
  const before = new Map<string, Point[]>();
  const open = [from];
  const done = new Set<string>();
  while (open.length > 0) {
    let best = 0;
    for (let i = 1; i < open.length; i++) if (cost.get(key(open[i]))! < cost.get(key(open[best]))!) best = i;
    const c = open.splice(best, 1)[0];
    if (done.has(key(c))) continue;
    done.add(key(c));
    if (goal.has(key(c)) && !same(c, from)) {
      const path = [c];
      while (before.has(key(path[0]))) path.unshift(...before.get(key(path[0]))!);
      return path;
    }
    if (solid.has(key(c)) && !same(c, from)) continue;
    const reach = (n: Point, price: number, via: Point[]): void => {
      const total = cost.get(key(c))! + price;
      if (total < (cost.get(key(n)) ?? Infinity)) { cost.set(key(n), total); before.set(key(n), via); open.push(n); }
    };
    for (const [dx, dy] of DIRS8) {
      let n = { x: c.x + dx, y: c.y + dy };
      if (!inside(n) || (solid.has(key(n)) && (!goal.has(key(n)) || solid.has(key(c))))) continue;
      if (links.has(`${key(c)}|${key(n)}`)) { reach(n, 0.5, [c]); continue; }
      if (water.has(key(c))) continue; // a bridge has no other links
      if (dx !== 0 && dy !== 0) {
        const [p, q] = [{ x: n.x, y: c.y }, { x: c.x, y: n.y }].map(key);
        if (water.has(key(n)) || links.has(`${p}|${q}`) || (water.has(p) && water.has(q))) continue;
      }
      if (!water.has(key(n))) { reach(n, roads.has(key(n)) ? 0.8 : 1.1, [c]); continue; }
      const via = [c];
      while (inside(n) && water.has(key(n)) && !roads.has(key(n))) { via.push(n); n = { x: n.x + dx, y: n.y + dy }; }
      if (o.stage2!.inventory.bridge > 0 && inside(n) && !water.has(key(n)) && !solid.has(key(n)) && via.length < 6) {
        reach(n, via.length + 8, via);
      }
    }
  }
  return null;
}

/** Applies commands, keeps the log, and connects new objects. */
export class Player {
  game: Game;
  config: GameConfig;
  commands: Command[] = [];
  events: GameEvent[] = [];
  constructor(config: GameConfig) { this.config = config; this.game = createGame(config); }

  do(cmd: Command): GameEvent[] {
    const events = ok(this.game, cmd);
    this.commands.push(cmd);
    this.events.push(...events);
    return events;
  }

  /** Cells reachable from an object by road. */
  reached(o: Observation, from: Point): Set<string> {
    const solid = solidCells(o);
    const next = new Map<string, string[]>();
    const link = (a: string, b: string) => next.set(a, [...(next.get(a) ?? []), b]);
    for (const { a, b } of o.edges) { link(key(a), key(b)); link(key(b), key(a)); }
    const seen = new Set([key(from)]);
    for (const c of seen) if (c === key(from) || !solid.has(c)) for (const n of next.get(c) ?? []) seen.add(n);
    return seen;
  }

  connect(): void {
    const first = this.game.observe();
    for (const item of [...first.buildings, ...first.houses]) {
      const o = this.game.observe();
      const others = "pins" in item ? o.houses : o.buildings;
      const goals = others.filter((x) => x.color === item.color).map((x) => x.pos);
      const reached = this.reached(o, item.pos);
      if (goals.length === 0 || goals.some((g) => reached.has(key(g)))) continue;
      const path = findPath(o, item.pos, goals);
      if (!path) continue;
      const fresh = new Set(path.map(key).filter((k) => !o.roads.some((r) => key(r) === k) && !solidCells(o).has(k)));
      if (fresh.size > o.tilesLeft || path.length < 3) continue;
      this.do({ type: "build", path });
    }
  }

  /** Takes the preferred items. A bridge comes first while the map may need it. */
  choose(order: Item[] = ["bridge", "motorway", "roundabout", "light"]): void {
    const offer = this.game.observe().stage2!.offer;
    if (!offer) return;
    const rank = (i: Item | null): number => (i ? order.indexOf(i) : 9);
    this.do({ type: "choose", option: rank(offer[1].item) < rank(offer[0].item) ? 1 : 0 });
  }

  /** Puts lights and roundabouts on the junctions. */
  placeControls(): void {
    const o = this.game.observe();
    for (const item of ["roundabout", "light"] as const) {
      for (const at of o.roads) {
        if (this.game.observe().stage2!.inventory[item] === 0) break;
        const cmd: Command = { type: "place", item, at };
        if (this.game.apply(cmd).ok) this.commands.push(cmd);
      }
    }
  }

  /** Plays until `until` is true or the game ends. `each` runs after every step. */
  play(until: (o: Observation) => boolean, ticks = 25, each: (o: Observation) => void = () => {}): Observation {
    let o = this.game.observe();
    while (o.status === "playing" && !until(o)) {
      this.choose();
      this.connect();
      this.placeControls();
      this.do({ type: "step", ticks });
      o = this.game.observe();
      each(o);
    }
    return o;
  }
}
