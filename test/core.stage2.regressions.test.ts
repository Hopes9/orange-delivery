// One test per defect found by the independent review, and the entrance rule that came with the fixes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planGame } from "../src/core/plan.ts";
import { waterOf } from "../src/core/maps.ts";
import type { GameEvent, Observation, Point } from "../src/types.ts";
import { PIN_CAP } from "../src/types.ts";
import { MAPS, newGame, pt, rejected } from "./core-fixtures/helpers.ts";
import { landRegionCheck } from "./core-fixtures/land.ts";
import { configFor, DIRS8, inside, isDiagonal, key, Player, same, solidCells } from "./core-fixtures/player.ts";

/** Road cells that leave no place for a building in the first region: every free 3x2 or 2x3 area gets one. */
function lattice(o: Observation): Point[] {
  const taken = new Set(o.roads.map(key));
  const { region } = landRegionCheck(o);
  const home = region(o.buildings[0].pos);
  const near = (p: Point): string[] => [key(p), ...DIRS8.map(([dx, dy]) => `${p.x + dx},${p.y + dy}`)];
  for (const p of [...o.stage2!.water, ...[...solidCells(o)].map((k) => pt(Number(k.split(",")[0]), Number(k.split(",")[1])))]) {
    for (const k of near(p)) taken.add(k);
  }
  let areas: string[][] = [];
  for (const [w, h] of [[3, 2], [2, 3]]) {
    for (let y = 1; y + h < o.height; y++) {
      for (let x = 1; x + w < o.width; x++) {
        const cells: string[] = [];
        for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) cells.push(`${x + dx},${y + dy}`);
        if (region(pt(x, y)) === home && cells.every((c) => !taken.has(c))) areas.push(cells);
      }
    }
  }
  const chosen: Point[] = [];
  while (areas.length > 0) {
    const count = new Map<string, number>();
    for (const c of areas.flat()) count.set(c, (count.get(c) ?? 0) + 1);
    const [best] = [...count].reduce((a, b) => (b[1] > a[1] ? b : a));
    areas = areas.filter((a) => !a.includes(best));
    chosen.push(pt(Number(best.split(",")[0]), Number(best.split(",")[1])));
  }
  return chosen;
}

/** Builds single road cells without edges. Returns false if the tiles do not suffice. */
function blockAll(player: Player): boolean {
  const cells = lattice(player.game.observe());
  if (cells.length + 1 > player.game.observe().tilesLeft) return false;
  for (const p of cells) {
    const o = player.game.observe();
    const busy = new Set([...solidCells(o), ...o.roads.map(key), ...o.stage2!.water.map(key)]);
    const helper = DIRS8.map(([dx, dy]) => pt(p.x + dx, p.y + dy)).find((n) => inside(n) && !busy.has(key(n)) && !isDiagonal(p, n));
    if (!helper) return false;
    player.do({ type: "build", path: [p, helper] });
    player.do({ type: "remove", cells: [helper] });
  }
  return true;
}

/** Steps `ticks` ticks through offers. */
function run(player: Player, ticks: number): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < ticks && player.game.observe().status === "playing"; i++) {
    if (player.game.observe().stage2!.offer) player.do({ type: "choose", option: 0 });
    events.push(...player.do({ type: "step", ticks: 1 }));
  }
  return events;
}

test("a blocked building stays pending, keeps its orders up to the cap and its place in the plan", () => {
  let compared = 0;
  let full = 0;
  for (let seed = 1; seed <= 80; seed++) {
    // Week 1 with the red color connected, then the same game with and without blocked places.
    const start = (): Player => {
      const player = new Player(configFor("delta", seed));
      player.connect();
      player.play((o) => o.stage2!.offer !== null);
      player.choose(["light", "roundabout", "motorway", "bridge"]);
      player.connect();
      return player;
    };
    const blocked = start();
    if (!blockAll(blocked)) continue;
    const free = start();
    const single = new Set(blocked.game.observe().roads.map(key));
    for (const r of free.game.observe().roads) single.delete(key(r));
    const cells = blocked.game.observe().roads.filter((r) => single.has(key(r)));
    const spawnEvent = run(free, 200).find((e) => e.type === "buildingSpawned");
    const during = run(blocked, 200);
    if (!spawnEvent || spawnEvent.type !== "buildingSpawned" || during.some((e) => e.type === "buildingSpawned")) continue;

    // Half of the cases wait until the cap must be reached.
    const wait = seed % 2 === 0 ? 150 : 1500;
    assert.ok(!run(blocked, wait).some((e) => e.type === "buildingSpawned" && e.id === spawnEvent.id), `seed ${seed}: blocked`);
    if (blocked.game.observe().status !== "playing") continue;
    if (wait === 150) run(free, wait);
    if (blocked.game.observe().stage2!.offer) blocked.choose();
    blocked.do({ type: "remove", cells });
    const events = run(blocked, 1);
    const o = blocked.game.observe();
    const b = o.buildings.find((x) => x.id === spawnEvent.id);
    assert.ok(b, `seed ${seed}: the building must appear`);
    assert.ok(events.some((e) => e.type === "buildingSpawned" && e.id === b.id && e.tick === o.tick));
    assert.equal(b.color, spawnEvent.color);
    for (const list of [o.houses, o.buildings, o.cars]) assert.deepEqual(list.map((x) => x.id), list.map((x) => x.id).sort((p, q) => p - q));

    if (wait === 1500) {
      assert.equal(b.pins, PIN_CAP);
      full++;
      continue;
    }
    // Nobody serves this color in either game, so the pins must agree now and later.
    run(free, 1);
    for (let i = 0; i < 150; i++) {
      const [p, q] = [free, blocked].map((x) => x.game.observe());
      assert.equal(q.buildings.find((x) => x.id === b.id)!.pins, p.buildings.find((x) => x.id === b.id)!.pins, `seed ${seed} tick ${q.tick}`);
      run(free, 1);
      run(blocked, 1);
    }
    compared++;
  }
  assert.ok(compared > 0 && full > 0, `${compared} compared, ${full} with full pins`);
});

test("bent and diagonal bridges are rejected", () => {
  const path = (text: string): Point[] => text.split(" ").map((p) => pt(Number(p.split(",")[0]), Number(p.split(",")[1])));
  rejected(newGame("river"), { type: "build", path: path("12,3 13,3 14,4 15,4 16,3") }, /straight/);
  rejected(newGame("lake"), { type: "build", path: path("9,8 10,9 9,10") }, /straight/);
  // Every 3-cell and 4-cell path over water with a turn or a diagonal step.
  let tried = 0;
  for (const map of MAPS) {
    const game = newGame(map);
    const o = game.observe();
    const water = new Set(o.stage2!.water.map(key));
    const solid = solidCells(o);
    const next = (p: Point): Point[] => DIRS8.map(([dx, dy]) => pt(p.x + dx, p.y + dy)).filter((n) => inside(n) && !solid.has(key(n)));
    const check = (cells: Point[]): void => {
      const step = (i: number) => `${cells[i].x - cells[i - 1].x},${cells[i].y - cells[i - 1].y}`;
      const straight = cells.every((_, i) => i === 0 || step(i) === step(1)) && !isDiagonal(cells[0], cells[1]);
      if (straight) return;
      tried++;
      assert.equal(game.apply({ type: "build", path: cells }).ok, false, `${map} ${cells.map(key).join(" ")}`);
    };
    for (const w of o.stage2!.water) {
      for (const a of next(w).filter((p) => !water.has(key(p)))) {
        for (const b of next(w)) {
          if (!water.has(key(b))) check([a, w, b]);
          else for (const c of next(b).filter((p) => !water.has(key(p)))) check([a, w, b, c]);
        }
      }
    }
    assert.deepEqual(game.observe(), o);
  }
  assert.ok(tried > 1000);
});

test("a car leaves home again after 5 ticks, or 7 after a diagonal last step", () => {
  const shortest = { straight: Infinity, diagonal: Infinity };
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const player = new Player(configFor("river", seed));
    const arrivals = new Map<number, { tick: number; type: "straight" | "diagonal" }>();
    let before = player.game.observe();
    while (before.status === "playing") {
      if (before.tick % 25 === 0) { player.choose(); player.connect(); before = player.game.observe(); }
      player.do({ type: "step", ticks: 1 });
      const o = player.game.observe();
      for (const car of o.cars) {
        const old = before.cars.find((c) => c.id === car.id);
        if (!old) continue;
        const home = o.houses.find((h) => h.id === car.houseId)!.pos;
        if (old.status === "toHome" && car.status === "home") {
          arrivals.set(car.id, { tick: o.tick, type: isDiagonal(old.pos, home) ? "diagonal" : "straight" });
        }
        const arrival = arrivals.get(car.id);
        if (arrival && same(old.pos, home) && !same(car.pos, home)) {
          shortest[arrival.type] = Math.min(shortest[arrival.type], o.tick - arrival.tick);
          arrivals.delete(car.id);
        }
      }
      before = o;
    }
  }
  assert.deepEqual(shortest, { straight: 5, diagonal: 7 });
});

test("the entrance is a corner of the footprint", () => {
  const corners = new Set<string>();
  for (const map of MAPS) {
    for (let seed = 1; seed <= 20; seed++) {
      for (const { kind, shape } of planGame(configFor(map, seed), waterOf(map)).spawns) {
        if (kind !== "building") continue;
        const xs = shape.map((c) => c.x);
        const ys = shape.map((c) => c.y);
        assert.equal(shape.length, 6);
        assert.ok(Math.min(...xs) === 0 || Math.max(...xs) === 0, "x is at an end");
        assert.ok(Math.min(...ys) === 0 || Math.max(...ys) === 0, "y is at an end");
        corners.add([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].join());
      }
    }
  }
  assert.equal(corners.size, 8, "2 orientations with 4 corners each");
});
