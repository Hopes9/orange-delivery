import { test } from "node:test";
import assert from "node:assert/strict";
import type { Observation } from "../src/types.ts";
import { MAPS, step1 } from "./core-fixtures/helpers.ts";
import { configFor, key, ok, Player } from "./core-fixtures/player.ts";

test("dispatch serves overflowing buildings first", () => {
  let decided = 0;
  for (const map of MAPS) {
    for (const seed of [1, 2, 3]) {
      const player = new Player(configFor(map, seed));
      let before = player.game.observe();
      while (before.status === "playing") {
        if (before.tick % 25 === 0) { player.choose(); player.connect(); player.placeControls(); before = player.game.observe(); }
        ok(player.game, step1);
        const o = player.game.observe();
        for (const car of o.cars) {
          if (car.status !== "toBuilding" || before.cars.find((c) => c.id === car.id)?.status !== "home") continue;
          const open = (b: { id: number }, x: Observation) => x.buildings.find((y) => y.id === b.id)!.pins
            - x.cars.filter((c) => c.targetId === b.id).length;
          const urgent = before.buildings.filter((b) => b.color === car.color && b.overflowTicks > 0);
          if (urgent.length === 0) continue;
          const chosen = urgent.some((b) => b.id === car.targetId);
          if (!chosen) {
            // Only allowed if no overflowing building of the color still has an open pin the car can reach.
            const reached = player.reached(o, car.pos);
            assert.ok(urgent.every((b) => open(b, o) === 0 || !reached.has(key(b.pos))), `tick ${o.tick}`);
          } else if (before.buildings.some((b) => b.color === car.color && b.overflowTicks === 0 && open(b, before) > 0)) decided++;
        }
        before = o;
      }
    }
  }
  assert.ok(decided > 0, "the scenario must occur");
});
