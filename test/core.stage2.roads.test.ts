import { test } from "node:test";
import assert from "node:assert/strict";
import type { Command, Observation, Point } from "../src/types.ts";
import { START_TILES } from "../src/types.ts";
import {
  MAPS, SEEDS, newGame, pt, rejected, freeArea, shift, crossing, degreeOf, lastCar, watch, redRoute,
} from "./core-fixtures/helpers.ts";
import { configFor, DIRS8, inside, isDiagonal, key, ok, Player, same, solidCells } from "./core-fixtures/player.ts";

test("diagonal roads: 1 tile per cell, up to 8 edges, ordered edges", () => {
  const game = newGame("lake");
  const a = freeArea(game.observe(), 3, 3);
  ok(game, { type: "build", path: shift(a, [[0, 0], [1, 1], [2, 2]]) });
  assert.equal(game.observe().tilesLeft, START_TILES - 3);
  for (const [x, y] of [[1, 0], [2, 0], [2, 1], [1, 2], [0, 2], [0, 1]]) {
    ok(game, { type: "build", path: shift(a, [[1, 1], [x, y]]) });
  }
  const o = game.observe();
  assert.equal(o.tilesLeft, START_TILES - 9);
  assert.equal(degreeOf(o, pt(a.x + 1, a.y + 1)), 8);
  const order = (p: Point) => p.y * 100 + p.x;
  for (const e of o.edges) assert.ok(order(e.a) < order(e.b));
  ok(game, { type: "remove", cells: shift(a, [[1, 1]]) });
  assert.equal(game.observe().edges.length, 0);
});

test("crossing diagonals are rejected, with a built road and inside one path", () => {
  const game = newGame("lake");
  const a = freeArea(game.observe(), 3, 3);
  rejected(game, { type: "build", path: shift(a, [[0, 0], [1, 1], [1, 0], [0, 1]]) }, /crosses/);
  ok(game, { type: "build", path: shift(a, [[0, 0], [1, 1]]) });
  rejected(game, { type: "build", path: shift(a, [[1, 0], [0, 1]]) }, /crosses/);
  rejected(game, { type: "build", path: shift(a, [[0, 1], [1, 0]]) }, /crosses/);
  ok(game, { type: "build", path: shift(a, [[1, 0], [1, 1], [0, 1], [0, 0], [1, 0]]) });
});

test("a diagonal may not pass between two water cells", () => {
  let found = 0;
  for (const map of MAPS) {
    const game = newGame(map);
    const o = game.observe();
    const water = new Set(o.stage2!.water.map(key));
    const solid = solidCells(o);
    for (let y = 0; y < o.height - 1; y++) {
      for (let x = 0; x < o.width - 1; x++) {
        const square = [[pt(x, y), pt(x + 1, y + 1)], [pt(x + 1, y), pt(x, y + 1)]];
        for (const [land, wet] of [square, [square[1], square[0]]]) {
          if (!wet.every((p) => water.has(key(p))) || land.some((p) => water.has(key(p)) || solid.has(key(p)))) continue;
          found++;
          rejected(game, { type: "build", path: land }, /between two water cells/);
        }
      }
    }
  }
  // The current maps have no such place. A diagonal step into a bridge must fail too.
  const game = newGame("river");
  const [land, ...rest] = crossing(game.observe(), 1, 0);
  const o = game.observe();
  const water = new Set(o.stage2!.water.map(key));
  const slanted = [pt(land.x, land.y - 1), pt(land.x, land.y + 1)].find((p) => inside(p) && !water.has(key(p)) && !solidCells(o).has(key(p)));
  if (slanted) rejected(game, { type: "build", path: [slanted, ...rest] }, /straight|between two water/);
  assert.ok(found > 0 || slanted, "nothing was checked");
});

test("travel time: 5 ticks per cell, 2 more after a diagonal entry", () => {
  let diagonals = 0;
  for (const seed of SEEDS) {
    const game = newGame("river", seed);
    const path = redRoute(game);
    ok(game, { type: "build", path });
    const start = watch(game, (o) => o.cars.some((c) => c.status === "toBuilding"));
    const id = start.cars.find((c) => c.status === "toBuilding")!.id;
    const driven = [lastCar(start, id).pos];
    const end = watch(game, (o) => {
      const c = lastCar(o, id);
      if (!same(c.pos, driven.at(-1)!)) driven.push(c.pos);
      return c.status === "toHome";
    });
    const ticksFor = (cells: Point[]) => cells.slice(1, -1)
      .reduce((sum, p, i) => sum + 5 + (isDiagonal(cells[i], p) ? 2 : 0), 5);
    assert.equal(end.tick - start.tick, ticksFor(driven) - 1); // the assignment tick is the first one at home
    assert.ok(ticksFor(driven) <= ticksFor(path));
    diagonals += driven.filter((p, i) => i > 0 && isDiagonal(driven[i - 1], p)).length;
  }
  assert.ok(diagonals > 0);
});

test("a bridge costs 1 bridge and 1 tile per cell and is refunded whole", () => {
  for (const map of MAPS) {
    const game = newGame(map);
    const path = crossing(game.observe(), 1, 0);
    ok(game, { type: "build", path });
    let o = game.observe();
    const cells = path.slice(1, -1);
    assert.equal(o.tilesLeft, START_TILES - path.length);
    assert.equal(o.stage2!.inventory.bridge, 0);
    assert.deepEqual(o.stage2!.bridges, [{ id: 1, cells }]);
    assert.deepEqual(new Set(o.roads.map(key)), new Set(path.map(key)));
    assert.equal(o.edges.length, path.length - 1);
    ok(game, { type: "build", path });
    assert.deepEqual(game.observe(), o);

    ok(game, { type: "remove", cells: [cells[0], cells[0]] });
    o = game.observe();
    assert.deepEqual(o.roads, [path[0], path.at(-1)!]);
    assert.equal(o.tilesLeft, START_TILES - 2);
    assert.equal(o.stage2!.inventory.bridge, 1);
    assert.deepEqual(o.stage2!.bridges, []);
  }
});

test("a path over its own new bridge and back pays once", () => {
  const game = newGame("river");
  const path = crossing(game.observe(), 1, 0);
  ok(game, { type: "build", path: [...path, ...[...path].reverse().slice(1)] });
  assert.equal(game.observe().tilesLeft, START_TILES - path.length);
  assert.equal(game.observe().stage2!.inventory.bridge, 0);
});

test("bridges: start and end on land, straight, no side edges, no second bridge without stock", () => {
  const game = newGame("lake");
  const o = game.observe();
  const water = new Set(o.stage2!.water.map(key));
  const isWet = (p: Point): boolean => water.has(key(p));
  // Any lake bay: land, then 2 water cells in a row with water below both.
  const bank = o.stage2!.water.find((w) => !isWet(pt(w.x, w.y - 1)) && isWet(pt(w.x + 1, w.y)) && isWet(pt(w.x, w.y + 1))
    && isWet(pt(w.x + 1, w.y + 1)) && !isWet(pt(w.x + 1, w.y - 1)))!;
  const north = pt(bank.x, bank.y - 1);
  rejected(game, { type: "build", path: [north, bank] }, /start and end on land/);
  rejected(game, { type: "build", path: [bank, north] }, /start and end on land/);
  rejected(game, { type: "build", path: [north, bank, pt(bank.x + 1, bank.y), pt(bank.x + 1, bank.y - 1)] }, /straight/);
  rejected(game, { type: "build", path: [north, pt(bank.x + 1, bank.y), pt(bank.x + 1, bank.y - 1)] }, /straight/);

  const path = crossing(o, 1, 0);
  ok(game, { type: "build", path });
  const [first] = path.slice(1);
  for (const [dx, dy] of [[0, -1], [0, 1], [-1, -1], [-1, 1]]) {
    const side = pt(first.x + dx, first.y + dy);
    // A step from water breaks the land rule, a step from land breaks the side rule.
    if (inside(side)) rejected(game, { type: "build", path: [side, first] }, isWet(side) ? /on land/ : /along the bridge/);
  }
  const other = crossing({ ...o, stage2: { ...o.stage2!, water: o.stage2!.water.filter((w) => w.y !== first.y) } }, 1, 0);
  rejected(game, { type: "build", path: other }, /needs 1 bridges, 0 left/);
  // The bank link can be cut and restored.
  ok(game, { type: "remove", cells: [path[0]] });
  assert.equal(game.observe().stage2!.bridges.length, 1);
  ok(game, { type: "build", path: [path[0], first] });
});

test("a car on a bridge blocks its removal", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const player = new Player(configFor("river", seed));
    let crossed: Observation | null = null;
    player.play((o) => {
      const cells = o.stage2!.bridges.flatMap((b) => b.cells);
      if (o.cars.some((c) => cells.some((p) => same(p, c.pos)))) crossed = o;
      return crossed !== null || o.week > 5;
    }, 5);
    const o = crossed as Observation | null;
    if (!o) continue;
    const bridge = o.stage2!.bridges.find((b) => b.cells.some((p) => o.cars.some((c) => same(c.pos, p))))!;
    for (const cell of bridge.cells) rejected(player.game, { type: "remove", cells: [cell] }, /has car/);
    return;
  }
  assert.fail("no car crossed a bridge");
});

test("a building blocks roads with 6 cells and connects only at its entrance", () => {
  for (const seed of SEEDS) {
    const game = newGame("lake", seed);
    const o = game.observe();
    const b = o.buildings[0];
    assert.equal(b.cells!.length, 6);
    assert.ok(b.cells!.some((c) => same(c, b.pos)));
    const size = [Math.max(...b.cells!.map((c) => c.x)) - Math.min(...b.cells!.map((c) => c.x)) + 1,
      Math.max(...b.cells!.map((c) => c.y)) - Math.min(...b.cells!.map((c) => c.y)) + 1].sort();
    assert.deepEqual(size, [2, 3]);
    const solid = solidCells(o);
    let entries = 0;
    for (const cell of b.cells!) {
      for (const [dx, dy] of DIRS8) {
        const n = pt(cell.x + dx, cell.y + dy);
        if (!inside(n) || solid.has(key(n))) continue;
        const cmd: Command = { type: "build", path: [n, cell] };
        if (same(cell, b.pos)) { ok(game, cmd); entries++; } else rejected(game, cmd, /entrance/);
      }
    }
    assert.ok(entries >= 2);
    // A step inside the footprint is not a road.
    rejected(game, { type: "build", path: [b.pos, b.cells!.find((c) => Math.abs(c.x - b.pos.x) + Math.abs(c.y - b.pos.y) === 1)!] }, /entrance/);
    const outside = DIRS8.map(([dx, dy]) => pt(b.pos.x + dx, b.pos.y + dy)).filter((n) => inside(n) && !solid.has(key(n)));
    rejected(game, { type: "build", path: [outside[0], b.pos, outside[1]] }, /first or last/);
  }
});
