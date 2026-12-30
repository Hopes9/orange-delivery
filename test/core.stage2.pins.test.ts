import { test } from "node:test";
import assert from "node:assert/strict";
import { CIRCLE_PIN_CAP, PIN_CAP } from "../src/types.ts";
import { SEEDS, step1, newPins } from "./core-fixtures/helpers.ts";
import { configFor, ok, Player, same } from "./core-fixtures/player.ts";

test("an extra pin goes to the least full building of the color, and order times do not depend on play", () => {
  let transfers = 0;
  for (const map of ["river", "lake"] as const) {
    for (const seed of SEEDS) {
      // The good player never fills a building, so its new pins are the orders.
      const good = new Player(configFor(map, seed));
      const orders = new Map<number, number[]>(); // tick -> building ids in id order
      let before = good.game.observe();
      while (before.status === "playing" && before.week < 12 && before.buildings.every((b) => b.pins < PIN_CAP)) {
        if (before.tick % 25 === 0) { good.choose(); good.connect(); good.placeControls(); before = good.game.observe(); }
        ok(good.game, step1);
        const o = good.game.observe();
        orders.set(o.tick, [...newPins(o, before).keys()].sort((a, b) => a - b));
        before = o;
      }
      const end = before.tick;

      // The bad player cuts off one building of a color with two or more in week 8, then builds nothing.
      // Earlier orders are too slow to fill a building before the game is lost.
      const bad = new Player(configFor(map, seed));
      let cut = false;
      before = bad.game.observe();
      while (before.status === "playing" && before.tick < end - 1) {
        if (before.stage2!.offer) bad.choose();
        if (!cut && before.tick % 25 === 0) bad.connect();
        before = bad.game.observe();
        const victim = before.buildings.find((b) => before.buildings.some((x) => x !== b && x.color === b.color));
        if (!cut && victim && before.week >= 8) {
          const cells = before.roads.filter((p) => before.edges.some((e) => (same(e.a, victim.pos) && same(e.b, p)) || (same(e.b, victim.pos) && same(e.a, p))));
          cut = cells.length === 0 || bad.game.apply({ type: "remove", cells }).ok;
          before = bad.game.observe();
        }
        ok(bad.game, step1);
        const o = bad.game.observe();
        const expected = new Map<number, number>();
        for (const id of orders.get(o.tick)!) {
          const fill = (b: { id: number }) => (before.buildings.find((x) => x.id === b.id)?.pins ?? 0) + (expected.get(b.id) ?? 0);
          const cap = (b: { kind?: string }) => (b.kind === "circle" ? CIRCLE_PIN_CAP : PIN_CAP);
          const source = o.buildings.find((b) => b.id === id)!;
          let receiver: typeof source | undefined = source;
          if (fill(source) >= cap(source)) {
            [receiver] = o.buildings.filter((b) => b.color === source.color && fill(b) < cap(b))
              .sort((a, b) => fill(a) / cap(a) - fill(b) / cap(b) || a.id - b.id);
            if (receiver) transfers++;
          }
          if (receiver) expected.set(receiver.id, (expected.get(receiver.id) ?? 0) + 1);
        }
        if (o.status === "playing") assert.deepEqual(new Map([...newPins(o, before)].sort()), new Map([...expected].sort()), `tick ${o.tick}`);
        before = o;
      }
    }
  }
  assert.ok(transfers > 0, "the scenario must contain transfers");
});
