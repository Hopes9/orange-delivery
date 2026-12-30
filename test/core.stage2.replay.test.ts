import { test } from "node:test";
import assert from "node:assert/strict";
import { createGame } from "../src/core.ts";
import type { GameEvent } from "../src/types.ts";
import { MAPS, SEEDS } from "./core-fixtures/helpers.ts";
import { configFor, ok, Player } from "./core-fixtures/player.ts";

test("same commands give the same game, also with split steps", () => {
  for (const map of MAPS) {
    const player = new Player(configFor(map, 5));
    player.play((o) => o.week >= 9, 100);
    const end = player.game.observe();
    for (const part of [100, 10, 1]) {
      const game = createGame(player.config);
      const events: GameEvent[] = [];
      for (const cmd of player.commands) {
        if (cmd.type !== "step") { events.push(...ok(game, cmd)); continue; }
        for (let i = 0; i < cmd.ticks && game.observe().status === "playing"; i += part) {
          events.push(...ok(game, { type: "step", ticks: part }));
          if (game.observe().stage2!.offer) break;
        }
      }
      assert.deepEqual(game.observe(), end);
      assert.deepEqual(events, player.events);
    }
  }
});

test("player actions do not shift spawns, upgrades or offers", () => {
  for (const map of MAPS) {
    for (const seed of SEEDS) {
      const run = (active: boolean) => {
        const player = new Player(configFor(map, seed));
        const offers: unknown[] = [];
        const seen: unknown[] = [];
        while (player.game.observe().status === "playing") {
          const { offer } = player.game.observe().stage2!;
          if (offer) { offers.push(offer); player.do({ type: "choose", option: active ? 1 : 0 }); }
          if (active) player.connect();
          for (const e of player.do({ type: "step", ticks: 100 })) {
            if (e.type === "houseSpawned" || e.type === "buildingSpawned") seen.push({ ...e, pos: null });
            if (e.type === "buildingUpgraded") seen.push(e);
          }
        }
        return { offers, seen };
      };
      const idle = run(false);
      const active = run(true);
      assert.ok(active.seen.length >= idle.seen.length);
      assert.deepEqual(active.seen.slice(0, idle.seen.length), idle.seen);
      assert.deepEqual(active.offers.slice(0, idle.offers.length), idle.offers);
    }
  }
});

test("a full game replays in under 1 second", () => {
  let longest = new Player(configFor("river", 1));
  for (const seed of SEEDS) {
    const player = new Player(configFor("river", seed));
    player.play(() => false);
    if (player.game.observe().score >= longest.game.observe().score) longest = player;
  }
  assert.ok(longest.game.observe().score > 500);
  const start = performance.now();
  const game = createGame(longest.config);
  for (const cmd of longest.commands) ok(game, cmd);
  const time = performance.now() - start;
  assert.deepEqual(game.observe(), longest.game.observe());
  assert.ok(time < 1000, `${time} ms`);
});
