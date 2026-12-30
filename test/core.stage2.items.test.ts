import { test } from "node:test";
import assert from "node:assert/strict";
import type { Game, Point } from "../src/types.ts";
import {
  newGame, pt, rejected, freeArea, shift, gameWith, crossing, lastCar, watch, redRoute,
} from "./core-fixtures/helpers.ts";
import { configFor, DIRS8, inside, key, ok, Player, same, solidCells } from "./core-fixtures/player.ts";

/** Builds a crossing with 3 or 4 arms in a free 5x5 area and returns its center. */
function star(game: Game, arms: number): Point {
  const a = freeArea(game.observe(), 5, 5);
  ok(game, { type: "build", path: shift(a, [[1, 2], [2, 2], [3, 2]]) });
  ok(game, { type: "build", path: shift(a, [[2, 1], [2, 2]]) });
  if (arms === 4) ok(game, { type: "build", path: shift(a, [[2, 3], [2, 2]]) });
  return pt(a.x + 2, a.y + 2);
}

test("lights and roundabouts: placement, rejections, unplace, automatic return", () => {
  for (const item of ["light", "roundabout"] as const) {
    const empty = newGame("lake");
    rejected(empty, { type: "place", item, at: star(empty, 3) }, /inventory/);
    const game = gameWith(item);
    const stock = game.observe().stage2!.inventory[item];
    assert.equal(stock, item === "light" ? 2 : 1);
    const c = star(game, 3);
    rejected(game, { type: "place", item: "bridge", at: c }, /light or roundabout/);
    rejected(game, { type: "place", item, at: pt(c.x + 1, c.y) }, /not a junction/);
    rejected(game, { type: "place", item, at: pt(-1, 0) }, /outside/);
    rejected(game, { type: "place", item }, /integer/);
    rejected(game, { type: "unplace", at: c }, /no light or roundabout/);
    ok(game, { type: "place", item, at: c });
    assert.deepEqual(game.observe().stage2!.controls, [{ at: c, item }]);
    assert.equal(game.observe().stage2!.inventory[item], stock - 1);
    rejected(game, { type: "place", item, at: c }, /already has/);
    ok(game, { type: "unplace", at: c });
    assert.equal(game.observe().stage2!.inventory[item], stock);

    ok(game, { type: "place", item, at: c });
    ok(game, { type: "remove", cells: [pt(c.x, c.y - 1)] }); // 2 edges left
    assert.deepEqual(game.observe().stage2!.controls, []);
    assert.equal(game.observe().stage2!.inventory[item], stock);
    ok(game, { type: "build", path: [pt(c.x, c.y - 1), c] });
    ok(game, { type: "place", item, at: c });
    ok(game, { type: "remove", cells: [c] });
    assert.equal(game.observe().stage2!.inventory[item], stock);
  }
});

test("a roundabout needs 8 neighbours without water and objects", () => {
  const game = gameWith("roundabout");
  const o = game.observe();
  const water = new Set(o.stage2!.water.map(key));
  const solid = solidCells(o);
  const near = (p: Point, set: Set<string>) => DIRS8.some(([dx, dy]) => set.has(`${p.x + dx},${p.y + dy}`));
  const tried = { water: false, objects: false };
  for (let y = 1; y < o.height - 1; y++) {
    for (let x = 1; x < o.width - 1; x++) {
      const p = pt(x, y);
      if (water.has(key(p)) || solid.has(key(p))) continue;
      const cause = near(p, water) ? "water" : near(p, solid) ? "objects" : null;
      if (!cause || tried[cause]) continue;
      const arms = DIRS8.map(([dx, dy]) => pt(x + dx, y + dy)).filter((n) => !water.has(key(n)) && !solid.has(key(n))).slice(0, 3);
      if (arms.length < 3 || !arms.every((n) => game.apply({ type: "build", path: [n, p] }).ok)) continue;
      rejected(game, { type: "place", item: "roundabout", at: p }, cause === "water" ? /water/ : /house or building/);
      tried[cause] = true;
      ok(game, { type: "remove", cells: [p, ...arms] });
    }
  }
  assert.deepEqual(tried, { water: true, objects: true });
});

test("edges to houses do not make a junction, edges to an entrance and a motorway do", () => {
  const game = gameWith("light");
  const o = game.observe();
  const solid = solidCells(o);
  const water = new Set(o.stage2!.water.map(key));
  /** Joins a free cell beside `target` to it and to 2 other free cells. */
  const joinAt = (target: Point): Point => {
    const free = (p: Point) => inside(p) && !solid.has(key(p)) && !water.has(key(p));
    const mid = [[0, -1], [1, 0], [0, 1], [-1, 0]].map(([dx, dy]) => pt(target.x + dx, target.y + dy)).find(free)!;
    const arms = DIRS8.map(([dx, dy]) => pt(mid.x + dx, mid.y + dy)).filter(free).slice(0, 2);
    ok(game, { type: "build", path: [arms[0], mid, arms[1]] });
    ok(game, { type: "build", path: [mid, target] });
    return mid;
  };
  rejected(game, { type: "place", item: "light", at: joinAt(o.houses[0].pos) }, /not a junction/);
  ok(game, { type: "place", item: "light", at: joinAt(o.buildings[0].pos) });
});

test("motorway rejections and refund", () => {
  const game = gameWith("motorway");
  const a = freeArea(game.observe(), 7, 1);
  const cells = shift(a, [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0]]);
  ok(game, { type: "build", path: cells });
  const cmd = (from: Point, to: Point) => ({ type: "motorway", from, to });
  rejected(game, cmd(cells[0], cells[3]), /at least 4/);
  rejected(game, cmd(cells[0], pt(a.x, a.y + 5)), /not a road on land/);
  rejected(game, cmd(cells[0], pt(99, 0)), /outside/);
  rejected(game, { type: "motorway", from: cells[0] }, /integer/);
  const o = game.observe();
  rejected(game, cmd(cells[0], o.houses[0].pos), /not a road on land/);
  rejected(game, { type: "removeMotorway", id: 1 }, /no motorway/);
  ok(game, { type: "motorway", from: cells[0], to: cells[6] });
  const built = game.observe();
  assert.deepEqual(built.stage2!.motorways, [{ id: 1, from: cells[0], to: cells[6], ticks: 12 }]);
  assert.equal(built.stage2!.inventory.motorway, 0);
  assert.equal(built.tilesLeft, o.tilesLeft);
  assert.deepEqual(built.edges, o.edges);
  rejected(game, cmd(cells[0], cells[5]), /already an end/);
  rejected(game, cmd(cells[1], cells[5]), /no motorway in the inventory/);
  rejected(game, { type: "remove", cells: [cells[6]] }, /end of motorway/);
  ok(game, { type: "removeMotorway", id: 1 });
  assert.equal(game.observe().stage2!.inventory.motorway, 1);
  ok(game, { type: "remove", cells });
});

test("a bridge cell takes no motorway", () => {
  const game = gameWith("motorway", "river");
  const path = crossing(game.observe(), 1, 0);
  ok(game, { type: "build", path });
  const a = freeArea(game.observe(), 2, 1);
  ok(game, { type: "build", path: shift(a, [[0, 0], [1, 0]]) });
  rejected(game, { type: "motorway", from: path[1], to: a }, /not a road on land/);
});

test("cars take a faster motorway: route, fields, travel time, removal", () => {
  const game = gameWith("motorway");
  const path = redRoute(game);
  ok(game, { type: "build", path });
  const from = path[1];
  const to = path.at(-2)!;
  ok(game, { type: "motorway", from, to });
  const { ticks } = game.observe().stage2!.motorways[0];
  assert.equal(ticks, 2 * (Math.abs(from.x - to.x) + Math.abs(from.y - to.y)));
  let id = -1;
  const on = watch(game, (o, before) => {
    const car = o.cars.find((c) => c.motorway && same(c.pos, from));
    if (!car) return false;
    id = car.id;
    assert.equal(lastCar(before, id).motorway, null);
    return true;
  });
  assert.deepEqual(lastCar(on, id).motorway, { id: 1, to });
  assert.equal(lastCar(on, id).progress, 0);
  rejected(game, { type: "removeMotorway", id: 1 }, /has car/);
  const off = watch(game, (o) => {
    const c = lastCar(o, id);
    if (!c.motorway) return true;
    assert.ok(same(c.pos, from));
    assert.equal(c.progress, Math.min(o.tick - on.tick, ticks));
    return false;
  });
  const car = lastCar(off, id);
  assert.equal(off.tick - on.tick, ticks);
  assert.deepEqual([car.pos, car.from, car.motorway, car.progress], [to, from, null, 0]);
  // Two cars of one house also use it on the way back.
  watch(game, (o) => o.cars.some((c) => c.status === "toHome" && c.motorway && same(c.pos, to)));
});

test("a cell may hold a control and a motorway end, the end counts as an edge", () => {
  // Needs a motorway and a light, so the search goes over 2 weeks.
  for (let seed = 1; seed < 300; seed++) {
    const player = new Player(configFor("lake", seed));
    const o = player.play((x) => x.week >= 3 && x.stage2!.offer !== null, 25);
    if (o.status !== "playing") continue;
    player.choose();
    // Take back everything placed, then check the stock.
    for (const c of player.game.observe().stage2!.controls) player.do({ type: "unplace", at: c.at });
    const s = player.game.observe().stage2!;
    if (s.inventory.motorway < 1 || s.inventory.light < 1) continue;
    const area = freeArea(player.game.observe(), 6, 1);
    const cells = shift(area, [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]]);
    if (player.game.observe().tilesLeft < 6) continue;
    const { game } = player;
    ok(game, { type: "build", path: cells });
    rejected(game, { type: "place", item: "light", at: cells[1] }, /not a junction/);
    ok(game, { type: "motorway", from: cells[1], to: cells[5] });
    ok(game, { type: "place", item: "light", at: cells[1] });
    const lights = game.observe().stage2!.inventory.light;
    ok(game, { type: "removeMotorway", id: game.observe().stage2!.motorways.at(-1)!.id });
    assert.equal(game.observe().stage2!.inventory.light, lights + 1, "the light returns with the motorway");
    return;
  }
  assert.fail("no game with a motorway and a light");
});
