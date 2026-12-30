import { test } from "node:test";
import assert from "node:assert/strict";
import type { Game } from "../src/types.ts";
import { JUNCTION_GAP, LIGHT_GAP, LIGHT_GAP_BUSY, ROUNDABOUT_GAP, STUCK_LIMIT } from "../src/types.ts";
import { MAPS, pt, step1, junctionEdges } from "./core-fixtures/helpers.ts";
import { configFor, DIRS8, key, ok, Player, same, solidCells } from "./core-fixtures/player.ts";

/** Gives every light with 3 edges a dead end as the 4th edge. */
function addStubs(game: Game): void {
  const o = game.observe();
  for (const { at, item } of o.stage2!.controls) {
    if (item !== "light" || junctionEdges(o, at) !== 3) continue;
    DIRS8.some(([dx, dy]) => {
      const n = pt(at.x + dx, at.y + dy);
      return !o.roads.some((r) => same(r, n)) && game.apply({ type: "build", path: [at, n] }).ok;
    });
  }
}

test("gaps between cars at junctions, lights and roundabouts", () => {
  const smallest = new Map<string, number>();
  let waits = 0;
  for (const map of MAPS) {
    for (const [first, stubs] of [["light", false], ["light", true], ["roundabout", false]] as const) {
      const player = new Player(configFor(map, 1));
      const entries = new Map<string, number>();
      let before = player.game.observe();
      while (before.status === "playing" && before.week < 13) {
        if (before.tick % 25 === 0) { player.choose([first, "bridge", "motorway"]); player.connect(); player.placeControls(); if (stubs) addStubs(player.game); before = player.game.observe(); }
        ok(player.game, step1);
        const o = player.game.observe();
        const sides = new Set<string>();
        for (const car of o.cars) {
          const old = before.cars.find((c) => c.id === car.id);
          const roads = !!car.from && !car.motorway && !solidCells(o).has(key(car.pos));
          if (car.waiting > 0) waits++;
          if (!old || !roads) continue;
          const forced = old.waiting === STUCK_LIMIT;
          const side = `${key(car.pos)}<${key(car.from!)}`;
          assert.ok(!sides.has(side) || o.cars.some((c) => before.cars.find((b) => b.id === c.id)?.waiting === STUCK_LIMIT) || forced || same(old.pos, car.pos));
          sides.add(side);
          if (same(old.pos, car.pos)) continue;
          const edges = junctionEdges(o, car.pos);
          if (edges < 3) continue;
          const control = o.stage2!.controls.find((c) => same(c.at, car.pos))?.item;
          const type = control === "light" ? (edges > 3 ? "light 4" : "light 3") : control ?? "plain";
          const gap = o.tick - (entries.get(key(car.pos)) ?? -Infinity);
          entries.set(key(car.pos), o.tick);
          if (!forced) smallest.set(type, Math.min(gap, smallest.get(type) ?? Infinity));
        }
        before = o;
      }
    }
  }
  assert.ok(waits > 0);
  assert.deepEqual(Object.fromEntries([...smallest].sort()), {
    "light 3": LIGHT_GAP, "light 4": LIGHT_GAP_BUSY, plain: JUNCTION_GAP, roundabout: ROUNDABOUT_GAP,
  });
});
