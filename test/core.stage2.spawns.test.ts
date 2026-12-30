import { test } from "node:test";
import assert from "node:assert/strict";
import { MAPS, SEEDS, newGame, pt } from "./core-fixtures/helpers.ts";
import { landRegionCheck } from "./core-fixtures/land.ts";
import { configFor, DIRS8, inside, key, ok, Player, solidCells } from "./core-fixtures/player.ts";

test("spawns: legal cells, open access, one land piece, reachable regions, groups by color", () => {
  let grouped = 0;
  let later = 0;
  for (const map of MAPS) {
    for (const seed of SEEDS) {
      const player = new Player(configFor(map, seed, 100000));
      const land = landRegionCheck(player.game.observe());
      let before = player.game.observe();
      let bridgesSeen = 1;
      const home = land.region(before.buildings[0].pos);
      const colors = new Map<string, number>();
      for (const h of before.houses) colors.set(h.color, 0);
      const regions = new Set([home]);
      while (before.status === "playing" && before.week <= 20) {
        if (before.stage2!.offer?.some((r) => r.item === "bridge")) bridgesSeen++;
        player.choose();
        player.connect();
        const roads = new Set(player.game.observe().roads.map(key));
        const events = player.do({ type: "step", ticks: 50, stopOnSpawn: true });
        const o = player.game.observe();
        const water = new Set(o.stage2!.water.map(key));
        const solid = solidCells(o);
        assert.equal(solid.size, o.houses.length + o.buildings.length * 6, "objects overlap");
        for (const k of solid) assert.ok(!water.has(k) && !o.roads.some((r) => key(r) === k));
        assert.ok(land.onePiece(o), "a spawn cut the land");
        for (const e of events) {
          if (e.type !== "houseSpawned" && e.type !== "buildingSpawned") continue;
          regions.add(land.region(e.pos));
          const around = DIRS8.map(([dx, dy]) => pt(e.pos.x + dx, e.pos.y + dy))
            .filter((n) => inside(n) && !solid.has(key(n)) && !water.has(key(n)));
          assert.ok(around.length >= 1);
          if (e.type === "buildingSpawned") {
            assert.ok(colors.has(e.color), "a building needs a house of its color");
            assert.ok(around.filter((n) => !roads.has(key(n))).length >= 2);
          } else {
            const near = before.houses.some((h) => h.color === e.color
              && Math.max(Math.abs(h.pos.x - e.pos.x), Math.abs(h.pos.y - e.pos.y)) <= 2);
            if (colors.has(e.color)) { later++; if (near) grouped++; }
            if (!colors.has(e.color)) colors.set(e.color, o.week);
          }
        }
        // n regions need n - 1 bridges.
        assert.ok(regions.size - 1 <= (o.week === 1 ? 0 : bridgesSeen), "a region opened before its bridge");
        for (const item of [...o.houses, ...o.buildings]) {
          assert.ok([[0, -1], [1, 0], [0, 1], [-1, 0]].some(([dx, dy]) => {
            const n = pt(item.pos.x + dx, item.pos.y + dy);
            return inside(n) && !solid.has(key(n)) && !water.has(key(n));
          }), "sealed off");
        }
        before = o;
      }
      if (before.week >= 8) assert.equal(colors.size, 5);
    }
  }
  assert.ok(grouped / later > 0.5, `grouped ${grouped} of ${later}`);
});

test("every pair of neighbouring regions has a short straight crossing with free banks", () => {
  for (const map of MAPS) {
    const o = newGame(map).observe();
    const land = landRegionCheck(o);
    const water = new Set(o.stage2!.water.map(key));
    const joined = new Set<number>([land.region(o.buildings[0].pos)]);
    const links: [number, number][] = [];
    for (const w of o.stage2!.water) {
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const start = pt(w.x - dx, w.y - dy);
        if (!inside(start) || water.has(key(start))) continue;
        let end = w;
        while (inside(end) && water.has(key(end))) end = pt(end.x + dx, end.y + dy);
        if (inside(end) && Math.abs(end.x - start.x) + Math.abs(end.y - start.y) <= 5) links.push([land.region(start), land.region(end)]);
      }
    }
    for (let i = 0; i < land.count; i++) for (const [a, b] of links) if (joined.has(a) || joined.has(b)) { joined.add(a); joined.add(b); }
    assert.equal(joined.size, land.count, map);
  }
});
