import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createGame } from "../src/core.ts";
import type { Building, Car, Observation, Point, Stage2State } from "../src/types.ts";
import { Effects, FLIGHT_MS, TIMES } from "../viewer/effects.ts";
import { DANGER_TICKS, detect, EventStream, WARN_TICKS } from "../viewer/events.ts";
import type { PlayEvent } from "../viewer/events.ts";
import { lineCells, newConfig, planRoad, Session } from "../viewer/play.ts";

const p = (x: number, y: number): Point => ({ x, y });
const stage2 = (more: Partial<Stage2State> = {}): Stage2State => ({
  map: "river", water: [], offer: null, inventory: { bridge: 1, light: 0, roundabout: 0, motorway: 0 }, bridges: [], motorways: [], controls: [], ...more,
});
const state = (more: Partial<Observation> = {}): Observation => ({
  tick: 10, week: 1, score: 0, target: 1000, status: "playing", width: 32, height: 20, tilesLeft: 30,
  roads: [], edges: [], houses: [], buildings: [], cars: [], stage2: stage2(), ...more,
});
const market = (more: Partial<Building> = {}): Building => ({ id: 2, pos: p(5, 5), color: "blue", pins: 3, overflowTicks: 0, kind: "square", ...more });
const truck = (more: Partial<Car> = {}): Car =>
  ({ id: 7, houseId: 1, color: "blue", status: "toBuilding", pos: p(4, 5), from: p(3, 5), progress: 4, waiting: 0, targetId: 2, ...more });
const inMarket = truck({ status: "toHome", pos: p(5, 5), from: p(4, 5), progress: 0, targetId: null });
const names = (a: Observation, b: Observation) => detect(a, b).map((e) => e.type);

describe("events of two observations", () => {
  test("nothing changed, nothing happened", () => {
    const obs = state({ buildings: [market()], cars: [truck()] });
    assert.deepEqual(detect(obs, structuredClone(obs)), []);
  });

  test("a delivery has the color of the truck, a truck sent home without a road is none", () => {
    const before = state({ buildings: [market()], cars: [truck()] });
    assert.deepEqual(detect(before, state({ buildings: [market({ pins: 2 })], cars: [inMarket] })), [{ type: "delivery", color: "blue", buildingId: 2, carId: 7 }]);
    assert.deepEqual(names(before, state({ buildings: [market()], cars: [truck({ status: "home", from: null, targetId: null })] })), []);
  });

  test("a new order in the tick of a delivery is seen", () => {
    const events = detect(state({ buildings: [market()], cars: [truck()] }), state({ buildings: [market()], cars: [inMarket] }));
    assert.deepEqual(events.map((e) => e.type), ["delivery", "newOrder"]);
  });

  test("farms, markets, an upgrade and a new week", () => {
    const farm = { id: 1, pos: p(1, 1), color: "red" as const };
    assert.deepEqual(names(state(), state({ houses: [farm], buildings: [market({ pins: 0 })] })), ["newFarm", "newMarket"]);
    assert.deepEqual(names(state({ buildings: [market()] }), state({ buildings: [market({ kind: "circle" })], week: 2 })), ["upgrade", "weekStart"]);
  });

  test("overflow starts once and gets dangerous once", () => {
    const seen: string[] = [];
    let last = state({ buildings: [market()] });
    for (const overflowTicks of [1, 2, WARN_TICKS, DANGER_TICKS - 1, DANGER_TICKS, DANGER_TICKS + 1, 299]) {
      const next = state({ buildings: [market({ overflowTicks })] });
      seen.push(...names(last, next));
      last = next;
    }
    assert.deepEqual(seen, ["overflowStart", "overflowDanger"]);
    assert.equal(DANGER_TICKS, 200);
  });

  test("the chosen reward is found when both options give the same tiles", () => {
    const offer: Stage2State["offer"] = [{ tiles: 20, item: "light", count: 2 }, { tiles: 20, item: "bridge", count: 1 }];
    const after = state({ tilesLeft: 50, stage2: stage2({ inventory: { bridge: 2, light: 0, roundabout: 0, motorway: 0 } }) });
    assert.deepEqual(detect(state({ stage2: stage2({ offer }) }), after), [{ type: "rewardChosen", tiles: 20, item: "bridge", count: 1 }]);
  });

  test("build and erase name what was changed", () => {
    const roads = [p(1, 1), p(2, 1)], at = p(1, 1), motorway = { id: 1, from: p(1, 1), to: p(9, 1), ticks: 16 };
    const full = state({ roads, stage2: stage2({ controls: [{ at, item: "light" }], motorways: [motorway] }) });
    assert.deepEqual(detect(state(), state({ roads })), [{ type: "build", what: "road", cells: 2 }]);
    assert.deepEqual(detect(state({ roads }), full).map((e) => "what" in e && [e.type, e.what]), [["build", "light"], ["build", "motorway"]]);
    assert.deepEqual(detect(full, state({ roads })).map((e) => "what" in e && [e.type, e.what]), [["erase", "light"], ["erase", "motorway"]]);
    assert.deepEqual(detect(full, state({ roads: [p(2, 1)], stage2: stage2({ motorways: [motorway] }) })), [{ type: "erase", what: "road", cells: 1 }]);
    assert.deepEqual(detect(state({ roads }), state({ roads, edges: [{ a: roads[0], b: roads[1] }] })), [{ type: "build", what: "road", cells: 0 }]);
  });

  test("the end of the game", () => {
    assert.deepEqual(detect(state(), state({ status: "won", score: 1000 })), [{ type: "win", score: 1000 }]);
    const buildings = [market({ id: 1 }), market({ overflowTicks: 299 })];
    const lost = detect(state({ buildings }), state({ status: "lost", buildings: [market({ id: 1 }), market({ overflowTicks: 300 })] }));
    assert.deepEqual(lost, [{ type: "loss", score: 0, buildingId: 2 }]);
  });

  test("the events of a real game agree with the core", () => {
    const session = new Session(createGame, { config: newConfig("river", 11), commands: [] });
    const counts = new Map<string, number>(), core = new Map<string, number>();
    const count = (map: Map<string, number>, name: string) => map.set(name, (map.get(name) ?? 0) + 1);
    let pins = 0;
    while (session.observation.status === "playing" && session.observation.tick < 6000) {
      const { observation: obs } = session;
      if (obs.stage2!.offer) assert.ok(session.apply({ type: "choose", option: 0 }).ok);
      if (obs.tick % 50 === 0) {
        for (const h of obs.houses) for (const b of obs.buildings) {
          if (h.color !== b.color) continue;
          const path = [h.pos, ...lineCells(h.pos, b.pos)];
          if (planRoad(session.observation, path).error === null) assert.ok(session.apply({ type: "build", path }).ok);
        }
      }
      const before = session.observation, result = session.apply({ type: "step", ticks: 1 });
      assert.ok(result.ok);
      for (const e of result.events) count(core, e.type);
      for (const e of detect(before, session.observation)) {
        count(counts, e.type);
        if (e.type === "newOrder") pins += e.count;
        if (e.type === "delivery") pins--;
      }
      assert.equal(counts.get("delivery") ?? 0, session.observation.score, `tick ${session.observation.tick}`);
      assert.equal(pins, session.observation.buildings.reduce((sum, b) => sum + b.pins, 0));
    }
    assert.ok(session.observation.score > 5, `${session.observation.score} deliveries`);
    for (const [mine, theirs] of [["newFarm", "houseSpawned"], ["newMarket", "buildingSpawned"], ["weekStart", "week"], ["upgrade", "buildingUpgraded"], ["loss", "gameOver"]]) {
      assert.equal(counts.get(mine), core.get(theirs), mine);
    }
  });
});

describe("stream and animations", () => {
  test("a listener gets events until it stops", () => {
    const stream = new EventStream(), seen: PlayEvent[] = [];
    const stop = stream.on((e) => seen.push(e));
    stream.emit({ type: "pause", paused: true });
    stop();
    stream.emit({ type: "pause", paused: false });
    assert.deepEqual(seen, [{ type: "pause", paused: true }]);
  });

  test("the orange flies when its truck has unloaded it, and the delivery is reported when it lands", () => {
    const effects = new Effects(), from = p(5.1, 5.2);
    const before = state({ buildings: [market()], cars: [truck()] }), there = state({ tick: 11, buildings: [market({ pins: 2 })], cars: [inMarket] });
    effects.see(before, there, 1000, () => from, () => true);
    assert.deepEqual([effects.held(2), effects.held(3)], [1, 0]);
    assert.deepEqual([effects.flights.length, effects.airborne], [0, 1]);
    const gone = { ...there, tick: 12, cars: [{ ...inMarket, from: p(5, 5), pos: p(4, 5) }] };
    effects.see(there, gone, 1500, () => from, () => false);
    assert.equal(effects.held(2), 0);
    assert.deepEqual(effects.flights.map((f) => [f.from, f.start]), [[from, 1500]]);
    assert.deepEqual(effects.expire(1500 + FLIGHT_MS - 1), []);
    assert.deepEqual(effects.expire(1500 + FLIGHT_MS), [{ type: "delivery", color: "blue", buildingId: 2, carId: 7 }]);
    assert.equal(effects.airborne, 0);
  });

  test("the end of the game lands every orange once", () => {
    const effects = new Effects();
    effects.see(state({ buildings: [market()], cars: [truck()] }), state({ buildings: [market({ pins: 2 })], cars: [inMarket] }), 0, () => null, () => true);
    assert.equal(effects.flush().length, 1);
    assert.equal(effects.flush().length + effects.expire(9999).length, 0);
  });

  test("a new light grows for its time and then belongs to the cached layer", () => {
    const effects = new Effects(), before = state({ stage2: { controls: [], motorways: [] } as never });
    effects.see(before, { ...before, stage2: { ...before.stage2!, controls: [{ item: "light", at: p(3, 4) }] } }, 100, () => null, () => false);
    assert.deepEqual(effects.growing(100), ["light 3,4"]);
    assert.equal(effects.share("light", "3,4", 100 + TIMES.light / 2), 0.5);
    assert.deepEqual(effects.growing(100 + TIMES.light), []);
    effects.expire(100 + TIMES.light);
    assert.equal(effects.active, false);
  });

  test("a new farm, a new market and an upgrade get one ring and nothing else", () => {
    const farm = { id: 1, pos: p(1, 1), color: "red" as const }, effects = new Effects();
    effects.see(state(), state({ houses: [farm], buildings: [market({ pins: 0 })] }), 100, () => null, () => false);
    assert.equal(effects.share("ring", "farm 1", 100 + TIMES.ring / 2), 0.5);
    assert.equal(effects.share("ring", "market 2", 100 + TIMES.ring / 2), 0.5);
    assert.deepEqual(effects.growing(100), []);
    effects.expire(100 + TIMES.ring);
    assert.equal(effects.active, false);
    effects.see(state({ buildings: [market()] }), state({ buildings: [market({ kind: "circle" })] }), 2000, () => null, () => false);
    assert.equal(effects.share("ring", "market 2", 2000), 0);
    assert.equal(effects.share("blink", 2, 2000), null);
  });
});
