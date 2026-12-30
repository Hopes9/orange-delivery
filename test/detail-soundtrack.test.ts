import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Command, GameEvent, Observation } from "../src/types.ts";
import { JUMP_TICKS, mapEvents, Soundtrack } from "../viewer/detail/soundtrack.ts";
import { panOf } from "../viewer/sound.ts";
import type { Sound } from "../viewer/sound.ts";
import { configFor, Player } from "./core-fixtures/player.ts";

/** Sound that writes down its calls. */
function recorder() {
  const calls: [string, ...unknown[]][] = [];
  const sound = new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => { calls.push([name, ...args]); } }) as Sound;
  return { track: new Soundtrack(sound), take: () => calls.splice(0) };
}

/** A bot game by `ticks` a step. */
function steps(ticks: number, last: number, seed = 7005) {
  const player = new Player(configFor("lake", seed)), list: { before: Observation; after: Observation; events: GameEvent[] }[] = [];
  let before = player.game.observe();
  for (let n = 0; before.status === "playing" && before.tick < last; n++) {
    if (n % 20 === 0) { player.connect(); player.placeControls(); }
    player.choose();
    before = player.game.observe();
    const events = player.do({ type: "step", ticks }), after = player.game.observe();
    list.push({ before, after, events });
    before = after;
  }
  return list;
}
const game = steps(1, 3600);
const start = game[0].before;

describe("events of the map", () => {
  test("a bot game: every delivery and every event of the core is heard once", () => {
    for (const list of [game, steps(2, 3600)]) {
      const heard = new Map<string, number>(), told = new Map<string, number>();
      const add = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
      for (const { before, after, events } of list) {
        for (const e of mapEvents(before, after)) add(heard, e.type);
        for (const e of events) add(told, e.type);
      }
      assert.equal(heard.get("delivery"), list.at(-1)!.after.score);
      assert.ok(heard.get("delivery")! > 50);
      const active = list.at(-1)!.after.cars.filter((c) => c.status === "toBuilding").length;
      assert.equal(heard.get("departure")! - active, heard.get("delivery")); // no road is removed in this game
      for (const [a, b] of [["farm", "houseSpawned"], ["market", "buildingSpawned"], ["week", "week"], ["upgrade", "buildingUpgraded"]]) {
        assert.equal(heard.get(a) ?? 0, told.get(b) ?? 0, a);
      }
      if (list === game) assert.equal(heard.get("overflow") ?? 0, told.get("overflowStarted") ?? 0);
    }
  });

  test("the same map, a jump and a step back are silent", () => {
    const end = game.at(-1)!.after;
    assert.deepEqual(mapEvents(end, end), []);
    assert.deepEqual(mapEvents(start, end), []);
    assert.deepEqual(mapEvents(end, start), []);
    assert.ok(end.tick - start.tick > JUMP_TICKS);
  });

  test("a truck sent home by a removed road is not a delivery", () => {
    const before = structuredClone(game.find((g) => g.before.cars.some((c) => c.status === "toBuilding"))!.before);
    const after = structuredClone(before);
    after.tick++;
    for (const c of after.cars) Object.assign(c, { status: "home", targetId: null });
    assert.deepEqual(mapEvents(before, after), []);
  });

  test("overflow, upgrade and the end of the game", () => {
    const before = structuredClone(start), after = structuredClone(before), [market] = after.buildings;
    after.tick++;
    before.buildings[0].pins = market.pins = 7;
    before.buildings[0].pins = 6;
    after.status = "lost";
    assert.deepEqual(mapEvents(before, after).map((e) => e.type), ["loss", "overflow", "order"]);
    market.kind = "circle"; // its limit is 8
    after.status = "won";
    assert.deepEqual(mapEvents(before, after).map((e) => e.type), ["win", "upgrade", "order"]);
  });
});

describe("Soundtrack", () => {
  test("a delivery sounds from the side of its market, a juice works is marked", () => {
    const { track, take } = recorder();
    track.hear({ type: "delivery", color: "red", x: 0, big: true }, 32);
    track.hear({ type: "delivery", color: "blue", x: 31, big: false }, 32);
    assert.deepEqual(take(), [["delivery", "red", { pan: -0.7, big: true }], ["delivery", "blue", { pan: 0.7, big: false }]]);
    const { before, after } = game.find((g) => g.after.score > g.before.score)!;
    track.step(before, after);
    const market = after.buildings.find((b) => b.id === before.cars.find((c, i) => c.status === "toBuilding" && after.cars[i].status === "toHome")!.targetId)!;
    const x = market.cells!.reduce((s, c) => s + c.x, 0) / market.cells!.length;
    assert.deepEqual(take().find(([name]) => name === "delivery"), ["delivery", market.color, { pan: panOf(x, 32), big: false }]);
    track.step(before, after, true); // the orange still flies
    assert.equal(take().some(([name]) => name === "delivery"), false);
    track.land(market.id, after);
    assert.deepEqual(take(), [["delivery", market.color, { pan: panOf(x, 32), big: false }]]);
  });

  test("a frame gives trucks, week, the fullest market and the pointer; an offer stops the hum", () => {
    const { track, take } = recorder(), obs = structuredClone(game.at(-2)!.after);
    obs.stage2!.offer = null;
    obs.buildings.forEach((b, i) => { b.overflowTicks = 150 - 50 * i; });
    track.frame(obs, { paused: false, pointer: obs.stage2!.water[0] });
    const calls = new Map(take().map(([name, ...args]) => [name, args]));
    assert.deepEqual(calls.get("traffic"), [obs.cars.filter((c) => c.status !== "home").length, obs.week]);
    assert.equal(calls.get("overflowDanger")![0], 0.5);
    assert.deepEqual(calls.get("waterNear"), [0]);
    assert.ok(calls.has("resume"));
    track.frame(obs, { paused: false });
    assert.deepEqual(take().at(-1), ["waterNear", null]);
    obs.stage2!.offer = [{ tiles: 1, item: null, count: 0 }, { tiles: 2, item: null, count: 0 }];
    track.frame(obs, { paused: true });
    assert.deepEqual(take().slice(0, 2), [["traffic", 0, obs.week], ["overflowDanger", 0]]);
  });

  test("a road being drawn: one sound for growth, none for going back or standing still", () => {
    const { track, take } = recorder(), dry = { ...start, stage2: { ...start.stage2!, water: [{ x: 2, y: 0 }] } };
    const path = [0, 1, 2, 3].map((x) => ({ x, y: 0 }));
    for (const n of [1, 2, 2, 3, 2, 3]) track.draw(path.slice(0, n), dry);
    assert.deepEqual(take().map(([name, length, water]) => [name, length, water]), [["drawCell", 2, false], ["drawCell", 3, true], ["drawCell", 3, true]]);
    track.draw(null, dry);
    track.draw(path.slice(0, 2), dry);
    assert.equal(take().length, 1);
  });

  test("commands of the player", () => {
    const { track, take } = recorder(), p = { x: 0, y: 0 }, left = { pan: -0.7 };
    const obs = { ...start, stage2: { ...start.stage2!, motorways: [{ id: 3, from: p, to: p, ticks: 9 }] } };
    const heard = (cmd: Command, ok = true) => { track.command(cmd, ok, obs); return take()[0]; };
    assert.deepEqual(heard({ type: "build", path: [p, p, p] }), ["build", 3, left]);
    assert.deepEqual(heard({ type: "remove", cells: [p, p] }), ["erase", 2, false, left]);
    assert.deepEqual(heard({ type: "place", item: "light", at: p }), ["build", 1, left]);
    assert.deepEqual(heard({ type: "unplace", at: p }), ["erase", 1, false, left]);
    assert.deepEqual(heard({ type: "motorway", from: p, to: p }), ["build", 0, left]);
    assert.deepEqual(heard({ type: "removeMotorway", id: 3 }), ["erase", 1, true, left]);
    assert.deepEqual(heard({ type: "choose", option: 0 }), ["rewardChosen"]);
    assert.deepEqual(heard({ type: "build", path: [] }, false), ["reject"]);
    assert.equal(heard({ type: "step", ticks: 1 }), undefined);
    track.open(true);
    track.reject();
    assert.deepEqual(take(), [["reset", true], ["reject"]]);
  });
});
