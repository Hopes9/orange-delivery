import { test } from "node:test";
import assert from "node:assert/strict";
import type { Point } from "../src/types.ts";
import { MAPS, step1, junctionEdges, lastCar } from "./core-fixtures/helpers.ts";
import { configFor, key, ok, Player, same, solidCells } from "./core-fixtures/player.ts";

test("two streams at one junction: the longest wait goes first, ties go to the lower id", () => {
  let overtakes = 0; // a higher id goes before a lower id because it waited longer
  let ties = 0;
  for (const [map, seed] of MAPS.flatMap((m) => [1, 2].map((n) => [m, n] as const))) {
    const player = new Player(configFor(map, seed));
    let before = player.game.observe();
    /** Entries into junctions, with the cars that were ready at other sides at that moment. */
    let open: { tick: number; at: Point; car: number; waited: number; rivals: Map<number, number> }[] = [];
    while (before.status === "playing" && before.week < 13) {
      if (before.tick % 25 === 0) {
        player.choose();
        player.connect();
        player.placeControls();
        before = player.game.observe();
        open = []; // roads may have changed, so a rival may take another way
      }
      ok(player.game, step1);
      const o = player.game.observe();
      for (const car of o.cars) {
        const old = lastCar(before, car.id);
        if (!old || same(old.pos, car.pos)) continue;
        // This car was a rival in an earlier entry if it now enters the same junction.
        for (const e of open) {
          const waited = e.rivals.get(car.id);
          e.rivals.delete(car.id);
          if (waited === undefined || !same(e.at, car.pos)) continue;
          assert.ok(e.waited > waited || (e.waited === waited && e.car < car.id),
            `${map} tick ${e.tick}: car ${e.car} (waited ${e.waited}) went before car ${car.id} (waited ${waited})`);
          if (e.car > car.id) overtakes++;
          if (e.waited === waited) ties++;
        }
        if (!car.from || solidCells(o).has(key(car.pos)) || junctionEdges(o, car.pos) < 3) continue;
        const rivals = new Map<number, number>();
        for (const c of o.cars) {
          // Still waiting now, and not held back by another car on its own entry side after this tick.
          const sideTaken = o.cars.some((x) => x.id !== car.id && !x.motorway && same(x.pos, car.pos) && same(x.from, c.pos));
          if (c.waiting > 0 && !c.motorway && !sideTaken) rivals.set(c.id, c.waiting - 1);
        }
        open.push({ tick: o.tick, at: car.pos, car: car.id, waited: old.waiting, rivals });
      }
      before = o;
    }
  }
  assert.ok(overtakes > 0 && ties > 0, `${overtakes} overtakes, ${ties} ties`);
});
