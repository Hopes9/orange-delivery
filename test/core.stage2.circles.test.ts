import { test } from "node:test";
import assert from "node:assert/strict";
import { ARRIVAL_RELIEF, CIRCLE_PIN_CAP, CIRCLE_PIN_LIMIT, OVERFLOW_LIMIT, PIN_CAP, PIN_LIMIT } from "../src/types.ts";
import { MAPS, step1, lastCar } from "./core-fixtures/helpers.ts";
import { configFor, ok, Player, same } from "./core-fixtures/player.ts";

test("circles, pin caps, overflow limits and arrival relief", () => {
  let upgrades = 0;
  let circleOver = 0;
  let relief = 0;
  let capped = 0;
  for (const map of MAPS) {
    for (const seed of [1, 2, 3, 4]) {
      const player = new Player(configFor(map, seed));
      let before = player.game.observe();
      const upgradeWeeks: number[] = [];
      while (before.status === "playing") {
        if (before.tick % 25 === 0) { player.choose(); player.connect(); player.placeControls(); before = player.game.observe(); }
        const events = ok(player.game, step1);
        const o = player.game.observe();
        for (const e of events) {
          if (e.type !== "buildingUpgraded") continue;
          upgrades++;
          upgradeWeeks.push(o.week);
          const b = o.buildings.find((x) => x.id === e.id)!;
          assert.equal(before.buildings.find((x) => x.id === e.id)!.kind, "square");
          assert.equal(b.kind, "circle");
          const own = o.buildings.filter((x) => x.color === b.color);
          const need = own.reduce((n, x) => n + (x.kind === "circle" ? 4 : 2), 0);
          assert.ok(o.houses.filter((h) => h.color === b.color).length >= need, "too few houses for an upgrade");
        }
        assert.ok(o.buildings.filter((b) => b.kind === "circle").length <= o.buildings.length / 2);
        for (const b of o.buildings) {
          const circle = b.kind === "circle";
          assert.ok(b.pins <= (circle ? CIRCLE_PIN_CAP : PIN_CAP));
          if (b.pins === PIN_CAP) capped++;
          const old = before.buildings.find((x) => x.id === b.id);
          if (!old || o.status !== "playing") continue;
          const arrivals = o.cars.filter((c) => c.status === "toHome" && same(c.pos, b.pos)
            && lastCar(before, c.id).status === "toBuilding").length;
          const base = Math.max(0, old.overflowTicks - arrivals * ARRIVAL_RELIEF);
          const over = b.pins > (circle ? CIRCLE_PIN_LIMIT : PIN_LIMIT);
          assert.equal(b.overflowTicks, over ? base + 1 : Math.max(0, base - 2));
          if (over && circle) circleOver++;
          if (arrivals > 0 && old.overflowTicks > 0) relief++;
          assert.ok(b.overflowTicks < OVERFLOW_LIMIT);
        }
        before = o;
      }
      assert.ok(upgradeWeeks.every((w, i) => w >= 5 && (i === 0 || w > upgradeWeeks[i - 1])));
    }
  }
  assert.ok(upgrades > 10 && circleOver > 0 && relief > 0 && capped > 0, `${upgrades} ${circleOver} ${relief} ${capped}`);
});
