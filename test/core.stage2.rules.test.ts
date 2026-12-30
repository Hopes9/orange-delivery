import { test } from "node:test";
import assert from "node:assert/strict";
import { createGame } from "../src/core.ts";
import { offerStream } from "../src/core/plan.ts";
import type { Command, Reward } from "../src/types.ts";
import { MAX_MOTORWAYS_OFFERED, START_TILES, WEEK_TICKS } from "../src/types.ts";
import { MAPS, newGame, pt, step1, rejected, freeArea, shift } from "./core-fixtures/helpers.ts";
import { configFor, ok, Player } from "./core-fixtures/player.ts";

test("stage 2 start: grid, inventory, water, square building", () => {
  for (const map of MAPS) {
    const o = newGame(map).observe();
    assert.deepEqual([o.width, o.height, o.target, o.tilesLeft], [32, 20, 1000, START_TILES]);
    const s = o.stage2!;
    assert.equal(s.map, map);
    assert.deepEqual(s.inventory, { bridge: 1, light: 0, roundabout: 0, motorway: 0 });
    assert.deepEqual([s.offer, s.bridges, s.motorways, s.controls], [null, [], [], []]);
    assert.ok(s.water.length > 20);
    assert.deepEqual(newGame(map, 99).observe().stage2!.water, s.water);
    assert.equal(o.buildings[0].kind, "square");
    assert.equal(o.cars[0].motorway, null);
  }
});

test("stage 2 config: only the fixed grid and known maps, any target", () => {
  const good = configFor("river", 1);
  for (const bad of [{ width: 24 }, { height: 16 }, { map: "sea" }, { map: "constructor" }, { target: 0 }]) {
    assert.throws(() => createGame({ ...good, ...bad } as typeof good));
  }
  assert.equal(createGame({ ...good, target: 7 }).observe().target, 7);
});

test("stage 2 commands and diagonals are rejected in stage 1", () => {
  const game = createGame({ seed: 1, width: 24, height: 16, target: 100 });
  const before = game.observe();
  const cmds: Command[] = [
    { type: "choose", option: 0 }, { type: "place", item: "light", at: pt(1, 1) }, { type: "unplace", at: pt(1, 1) },
    { type: "motorway", from: pt(0, 0), to: pt(9, 0) }, { type: "removeMotorway", id: 1 },
    { type: "build", path: [pt(0, 0), pt(1, 1)] },
  ];
  for (const cmd of cmds) assert.equal(game.apply(cmd).ok, false, cmd.type);
  assert.deepEqual(game.observe(), before);
});

test("an offer stops and blocks step until a choice, building stays allowed", () => {
  const game = newGame();
  rejected(game, { type: "choose", option: 0 }, /no offer/);
  const events = ok(game, { type: "step", ticks: 5000 });
  const o = game.observe();
  assert.equal(o.tick, WEEK_TICKS);
  assert.equal(o.tilesLeft, START_TILES);
  assert.deepEqual(events.at(-1), { tick: WEEK_TICKS, type: "week", week: 2, tilesAdded: 0 });
  const offer = o.stage2!.offer!;
  rejected(game, step1, /choose/);
  for (const option of [2, -1, "0", undefined]) rejected(game, { type: "choose", option }, /option/);
  const area = freeArea(o, 2, 1);
  ok(game, { type: "build", path: shift(area, [[0, 0], [1, 0]]) });
  ok(game, { type: "remove", cells: shift(area, [[0, 0], [1, 0]]) });

  ok(game, { type: "choose", option: 1 });
  const after = game.observe();
  assert.equal(after.tilesLeft, START_TILES + offer[1].tiles);
  const expected = { ...o.stage2!.inventory };
  if (offer[1].item) expected[offer[1].item] += offer[1].count;
  assert.deepEqual(after.stage2!.inventory, expected);
  assert.equal(after.stage2!.offer, null);
  ok(game, step1);
});

test("offers: package contents, different options, tiles only in 1 of 3, motorway limit", () => {
  const packages: Record<string, Reward> = {
    bridge: { tiles: 20, item: "bridge", count: 1 }, light: { tiles: 20, item: "light", count: 2 },
    roundabout: { tiles: 20, item: "roundabout", count: 1 }, motorway: { tiles: 10, item: "motorway", count: 1 },
    null: { tiles: 30, item: null, count: 0 },
  };
  let tilesOnly = 0;
  let total = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const next = offerStream(seed);
    let motorways = 0;
    for (let week = 2; week <= 60; week++) {
      const offer = next();
      for (const r of offer) assert.deepEqual(r, packages[String(r.item)]);
      assert.notEqual(offer[0].item, offer[1].item);
      if (offer.some((r) => r.item === "motorway")) motorways++;
      if (offer.some((r) => r.item === null)) tilesOnly++;
      total++;
    }
    assert.equal(motorways, MAX_MOTORWAYS_OFFERED);
  }
  assert.ok(Math.abs(tilesOnly / total - 1 / 3) < 0.03, `share ${tilesOnly / total}`);
});

test("a player who builds nothing loses on every map", () => {
  for (const map of MAPS) {
    const game = newGame(map);
    while (game.observe().status === "playing") {
      if (game.observe().stage2!.offer) ok(game, { type: "choose", option: 0 });
      ok(game, { type: "step", ticks: 5000 });
    }
    assert.equal(game.observe().status, "lost");
  }
});

test("the stage 2 observation has contract fields only and is a deep copy", () => {
  const player = new Player(configFor("river", 987654321));
  player.play((o) => o.week >= 5);
  const o = player.game.observe();
  const keys = (x: object) => Object.keys(x).sort();
  assert.deepEqual(keys(o.stage2!), ["bridges", "controls", "inventory", "map", "motorways", "offer", "water"]);
  assert.deepEqual(keys(o.buildings[0]), ["cells", "color", "id", "kind", "overflowTicks", "pins", "pos"]);
  assert.deepEqual(keys(o.cars[0]), ["color", "from", "houseId", "id", "motorway", "pos", "progress", "status", "targetId", "waiting"]);
  assert.ok(!JSON.stringify(o).includes("987654321"));
  const original = structuredClone(o);
  const scramble = (x: Record<string, unknown>): void => {
    for (const k of Object.keys(x)) {
      if (x[k] && typeof x[k] === "object") scramble(x[k] as Record<string, unknown>);
      else x[k] = -99;
    }
  };
  scramble(o as unknown as Record<string, unknown>);
  assert.deepEqual(player.game.observe(), original);
});
