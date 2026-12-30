import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createGame } from "../src/core.ts";
import type { Car, Observation } from "../src/types.ts";
import { Honours, PENNANTS_EVERY, VETERAN_TRIPS } from "../viewer/honours.ts";
import { Life, makeEnv } from "../viewer/life.ts";
import { configFor, Player } from "./core-fixtures/player.ts";

const p = { x: 0, y: 0 };
const truck = (id: number, status: Car["status"]): Car => ({ id, houseId: 1, color: "red", status, pos: p, from: null, progress: 0, waiting: 0, targetId: null });
const state = (tick: number, score: number, ...cars: Car[]): Observation =>
  ({ tick, week: 1, status: "playing", width: 32, height: 20, houses: [], buildings: [], cars, roads: [], edges: [], score, tilesLeft: 0 }) as Observation;

describe("honours", () => {
  test("after 100 deliveries the next truck that starts has pennants until it is home", () => {
    const honours = new Honours(), home = [truck(1, "home"), truck(2, "home")];
    const see = (a: Observation, b: Observation) => honours.see(a, b);
    assert.deepEqual(see(state(1, PENNANTS_EVERY - 1, ...home), state(2, PENNANTS_EVERY, ...home)), [{ type: "hundred", trips: 100 }]);
    assert.equal(honours.flagged, null);
    see(state(2, 100, ...home), state(3, 100, truck(1, "home"), truck(2, "toBuilding")));
    assert.equal(honours.flagged, 2);
    see(state(3, 100, truck(1, "home"), truck(2, "toBuilding")), state(4, 101, truck(1, "toBuilding"), truck(2, "toHome")));
    assert.equal(honours.flagged, 2);
    see(state(4, 101, truck(1, "toBuilding"), truck(2, "toHome")), state(5, 101, truck(1, "toBuilding"), truck(2, "home")));
    assert.equal(honours.flagged, null);
  });

  test("the first truck with 50 trips is the only veteran", () => {
    const honours = new Honours(), told: unknown[] = [];
    for (let i = 0; i < VETERAN_TRIPS + 5; i++) for (const id of [1, 2]) {
      told.push(...honours.see(state(i, 0, truck(id, "toBuilding")), state(i + 1, 0, truck(id, "toHome"))));
      if (i < VETERAN_TRIPS - 1) assert.equal(honours.veteran, null);
    }
    assert.equal(honours.veteran, 1);
    assert.deepEqual(told, [{ type: "veteran", color: "red" }]);
  });
});

describe("Life", () => {
  const player = new Player(configFor("lake", 7005));
  while (player.game.observe().status === "playing" && player.game.observe().tick < 3000) {
    player.connect(); player.placeControls(); player.choose();
    player.do({ type: "step", ticks: 20 });
  }
  const log = { config: player.config, commands: player.commands }, end = player.game.observe();

  test("a saved game keeps its ages and starts no animation", () => {
    const life = Life.of(createGame, log);
    assert.equal(life.busy(0), false);
    assert.deepEqual(life.see(end, 0), []);
    assert.equal(life.busy(0), false);
    assert.equal(life.farms.newFarms(0).size, 0);
    const trips = [...(life.honours as unknown as { trips: Map<number, number> }).trips.values()].reduce((a, b) => a + b, 0);
    assert.ok(end.score > 30 && Math.abs(trips - end.score) <= 1, `${trips} trips, ${end.score} deliveries`);
  });

  test("light and week change without a jump", () => {
    const view = { x: 0, y: 0, w: 1, h: 1 }, before = makeEnv(599.99, 0, 0, view), after = makeEnv(600.01, 0, 0, view);
    assert.deepEqual([before.week, after.week], [1, 2]);
    assert.ok(before.weekPart > 0.999 && after.weekPart < 0.001);
    assert.equal(makeEnv(-1, 0, 0, view).weekPart, 0);
  });
});
