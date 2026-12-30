import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type {
  Building, Car, Command, CreateGame, GameEvent, GameLog, Observation, Point, Stage2State,
} from "../src/types.ts";
import { createGame } from "../src/core.ts";
import { INK, MOTORWAY, ROAD } from "../viewer/draw.ts";
import { PAINT } from "../viewer/detail/look.ts";
import { LAND, treeCells, treesAt } from "../viewer/terrain.ts";
import {
  aroundIsland, blockBox, carPose, distanceToMotorway, LANE, lotBox, motorwayBadge, pinSlots, queuePose, RoadGraph, ROUNDABOUT_LANE, smoothOutline,
  smoothPose, Trails, TRUCK, truckOverlap, waterOutlines,
} from "../viewer/geometry.ts";
import { calm, easeOut, overshoot, swell } from "../viewer/motion.ts";
import { isExtension, Replay } from "../viewer/replay.ts";
import { createViewerServer } from "../viewer/server.ts";

const SPAWNS = [7, 10, 25];
const LOST_AT = 60;

/** Small core: spawns at fixed ticks, loses at tick 60, and records every applied command. */
function fakeCore(applied: Command[] = []): CreateGame {
  return (config) => {
    const state: Observation = {
      tick: 0, week: 1, score: 0, target: config.target, status: "playing",
      width: config.width, height: config.height, tilesLeft: 30,
      roads: [], edges: [], houses: [], buildings: [], cars: [],
    };
    return {
      observe: () => structuredClone(state),
      apply(cmd) {
        applied.push(structuredClone(cmd));
        if (state.status !== "playing") return { ok: false, error: "game over", events: [] };
        const events: GameEvent[] = [];
        if (cmd.type === "build") {
          if (cmd.path.length < 2) return { ok: false, error: "short path", events };
          state.roads.push(...cmd.path);
        } else if (cmd.type === "remove") {
          state.roads = state.roads.filter((r) => !cmd.cells.some((c) => c.x === r.x && c.y === r.y));
        } else {
          if (!(cmd.ticks >= 1 && cmd.ticks <= 5000)) return { ok: false, error: "bad ticks", events };
          for (let i = 0; i < cmd.ticks; i++) {
            state.tick++;
            state.score += state.roads.length; // makes the state depend on when roads were built
            const spawned = SPAWNS.includes(state.tick);
            if (spawned) events.push({ tick: state.tick, type: "houseSpawned", id: state.tick, pos: { x: 0, y: 0 }, color: "red" });
            if (state.tick === 5) events.push({ tick: 5, type: "overflowStarted", id: 1 }); // must not stop a step
            if (state.tick === LOST_AT) {
              state.status = "lost";
              events.push({ tick: state.tick, type: "gameOver", buildingId: 1 });
              break;
            }
            if (spawned && cmd.stopOnSpawn) break;
          }
        }
        return { ok: true, events };
      },
    };
  };
}

const road = (y: number): Command => ({ type: "build", path: [{ x: 1, y }, { x: 2, y }] });
const makeLog = (commands: Command[]): GameLog => ({ version: 1, config: { seed: 1, width: 8, height: 6, target: 100 }, commands });
const LOG = makeLog([
  road(1),
  { type: "step", ticks: 100, stopOnSpawn: true }, // stops at 7
  road(2),
  { type: "step", ticks: 100, stopOnSpawn: true }, // stops at 10
  { type: "remove", cells: [{ x: 1, y: 1 }] },
  { type: "step", ticks: 20 }, // passes the spawn at 25, ends at 30
  road(3),
]);

function direct(log: GameLog): Observation {
  const game = fakeCore()(log.config);
  for (const cmd of log.commands) game.apply(cmd);
  return game.observe();
}

describe("replay", () => {
  test("any split gives the same final state and events", () => {
    const expected = direct(LOG);
    assert.equal(expected.tick, 30);
    const whole = new Replay(fakeCore(), LOG).advance(Infinity);
    for (const size of [1, 2, 3, 7, 10, 1000]) {
      const replay = new Replay(fakeCore(), LOG);
      const events: GameEvent[] = [];
      while (!replay.atEnd) events.push(...replay.advance(size));
      assert.deepEqual(replay.observation, expected, `size ${size}`);
      assert.deepEqual(events, whole, `size ${size}`);
      assert.deepEqual(replay.errors, []);
    }
  });

  test("a split stopOnSpawn step stops at the original tick", () => {
    const log = makeLog([{ type: "step", ticks: 100, stopOnSpawn: true }]);
    for (const size of [1, 3, 7, 8]) { // with 1 and 7 the spawn is on the last tick of a chunk
      const replay = new Replay(fakeCore(), log);
      while (!replay.atEnd) replay.advance(size);
      assert.equal(replay.tick, 7, `size ${size}`);
    }
  });

  test("advance plays exactly the requested ticks and keeps stopOnSpawn", () => {
    const applied: Command[] = [];
    const replay = new Replay(fakeCore(applied), LOG);
    replay.advance(4);
    assert.equal(replay.tick, 4);
    assert.deepEqual(applied.at(-1), { type: "step", ticks: 4, stopOnSpawn: true });
    replay.advance(5);
    assert.equal(replay.tick, 9);
  });

  test("builds at the reached tick are applied at once", () => {
    const replay = new Replay(fakeCore(), LOG);
    assert.equal(replay.observation.roads.length, 2);
    replay.advance(6);
    assert.equal(replay.observation.roads.length, 2);
    replay.advance(1);
    assert.equal(replay.observation.roads.length, 4);
  });

  test("a loss ends the step", () => {
    const replay = new Replay(fakeCore(), makeLog([{ type: "step", ticks: 500 }]));
    while (!replay.atEnd) replay.advance(4);
    assert.equal(replay.tick, LOST_AT);
    assert.equal(replay.observation.status, "lost");
    assert.deepEqual(replay.errors, []);
  });

  test("a rejected command is reported and skipped", () => {
    const replay = new Replay(fakeCore(), makeLog([{ type: "build", path: [] }, { type: "step", ticks: 3 }]));
    replay.advance(Infinity);
    assert.equal(replay.tick, 3);
    assert.deepEqual(replay.errors, [{ index: 0, error: "short path" }]);
  });

  test("seek gives the same state from either direction", () => {
    const seeker = new Replay(fakeCore(), LOG);
    for (const tick of [20, 3, 29, 7, 0, 10, 30, 8]) {
      seeker.seek(tick);
      const fresh = new Replay(fakeCore(), LOG);
      for (let i = 0; i < tick; i++) fresh.advance(1);
      assert.equal(seeker.tick, tick);
      assert.deepEqual(seeker.observation, fresh.observation);
    }
    seeker.seek(999);
    assert.equal(seeker.tick, 30);
  });

  test("appended commands continue the game and survive a seek", () => {
    const added: Command[] = [{ type: "step", ticks: 5 }, road(4)];
    const replay = new Replay(fakeCore(), LOG);
    replay.advance(Infinity);
    replay.append(added);
    assert.equal(replay.atEnd, false);
    replay.advance(Infinity);
    const expected = direct(makeLog([...LOG.commands, ...added]));
    assert.deepEqual(replay.observation, expected);
    replay.seek(2);
    replay.seek(35);
    assert.deepEqual(replay.observation, expected);
  });

  test("isExtension accepts appended commands and rejects another game", () => {
    assert.equal(isExtension(LOG, makeLog([...LOG.commands, road(5)])), true);
    assert.equal(isExtension(LOG, makeLog(LOG.commands.slice(1))), false);
    assert.equal(isExtension(LOG, makeLog([road(9), ...LOG.commands.slice(1)])), false);
    assert.equal(isExtension(LOG, { ...LOG, config: { ...LOG.config, seed: 2 } }), false);
  });
});

describe("stage 2 replay", () => {
  /** Offers a choice every 10 ticks, stops any step there, and logs the other new commands. */
  function stage2Core(applied: Command[] = []): CreateGame {
    return (config) => {
      let tick = 0;
      let offer: Stage2State["offer"] = null;
      const inventory = { bridge: 1, light: 0, roundabout: 0, motorway: 0 };
      const controls: Stage2State["controls"] = [];
      const motorways: Stage2State["motorways"] = [];
      return {
        observe: () => structuredClone({
          tick, week: Math.floor(tick / 10) + 1, score: 0, target: 1000, status: "playing" as const,
          width: config.width, height: config.height, tilesLeft: 30, roads: [], edges: [], houses: [], buildings: [], cars: [],
          stage2: { map: "river" as const, water: [], offer, inventory, bridges: [], motorways, controls },
        }),
        apply(cmd) {
          applied.push(structuredClone(cmd));
          const events: GameEvent[] = [];
          if (cmd.type === "step") {
            if (offer) return { ok: false, error: "choose first", events };
            for (let i = 0; i < cmd.ticks && !offer; i++) {
              if (++tick % 10 === 0) {
                offer = [{ tiles: 20, item: "bridge", count: 1 }, { tiles: 10 + tick, item: "motorway", count: 1 }];
                events.push({ tick, type: "week", week: tick / 10 + 1, tilesAdded: 0 });
              }
            }
          } else if (cmd.type === "choose") {
            if (!offer) return { ok: false, error: "no offer", events };
            inventory[offer[cmd.option].item] += offer[cmd.option].count;
            offer = null;
          } else if (cmd.type === "place") controls.push({ at: cmd.at, item: cmd.item });
          else if (cmd.type === "unplace") controls.pop();
          else if (cmd.type === "motorway") motorways.push({ id: 1, from: cmd.from, to: cmd.to, ticks: 8 });
          else if (cmd.type === "removeMotorway") motorways.pop();
          return { ok: true, events };
        },
      };
    };
  }
  const at = { x: 1, y: 1 };
  const log: GameLog = {
    version: 1, config: { seed: 1, width: 32, height: 20, target: 1000, map: "river" },
    commands: [
      { type: "step", ticks: 500 }, // no stopOnSpawn, the offer still ends it at 10
      road(1), { type: "choose", option: 1 },
      { type: "motorway", from: at, to: { x: 5, y: 1 } },
      { type: "step", ticks: 4 },
      { type: "place", item: "light", at },
      { type: "step", ticks: 6 }, // the offer appears on the last tick
      { type: "choose", option: 0 },
      { type: "unplace", at }, { type: "removeMotorway", id: 1 },
      { type: "step", ticks: 5 },
    ],
  };

  test("an offer ends a split step and every command type is replayed", () => {
    for (const size of [1, 3, 5, 10, Infinity]) {
      const applied: Command[] = [];
      const replay = new Replay(stage2Core(applied), log);
      while (!replay.atEnd) replay.advance(size);
      assert.deepEqual(replay.errors, [], `size ${size}`);
      assert.equal(replay.tick, 25);
      assert.deepEqual(applied.filter((c) => c.type !== "step"), log.commands.filter((c) => c.type !== "step"));
      assert.deepEqual(replay.observation.stage2!.inventory, { bridge: 2, light: 0, roundabout: 0, motorway: 1 });
    }
  });

  test("choices keep both rewards and follow a seek", () => {
    const replay = new Replay(stage2Core(), log);
    replay.advance(Infinity);
    assert.deepEqual(replay.choices.map((c) => [c.tick, c.week, c.option, c.offer[1].tiles]), [[10, 2, 1, 20], [20, 3, 0, 30]]);
    replay.seek(9);
    assert.deepEqual(replay.choices, []);
    replay.seek(10);
    assert.equal(replay.choices.length, 1);
    assert.equal(replay.observation.stage2!.offer, null);
    assert.equal(replay.observation.stage2!.motorways.length, 1);
    replay.seek(14);
    assert.equal(replay.observation.stage2!.controls.length, 1);
  });

  test("an unanswered offer stays visible until choose is appended", () => {
    const replay = new Replay(stage2Core(), { ...log, commands: log.commands.slice(0, 1) });
    replay.advance(Infinity);
    assert.equal(replay.observation.stage2!.offer?.length, 2);
    replay.append([{ type: "choose", option: 0 }]);
    assert.equal(replay.observation.stage2!.offer, null);
    assert.equal(replay.choices.length, 1);
  });
});

describe("geometry", () => {
  const observe = (path: Point[], more: Partial<Observation> = {}): Observation => ({
    tick: 0, week: 1, score: 0, target: 1, status: "playing", width: 32, height: 20, tilesLeft: 0,
    roads: path, edges: path.slice(1).map((b, i) => ({ a: path[i], b })), houses: [], buildings: [], cars: [], ...more,
  });
  const car = (from: Car["from"], pos: Point, progress: number): Car => ({
    id: 1, houseId: 1, color: "red", status: "toBuilding", pos, from, progress, waiting: 0, targetId: 2,
  });
  const near = (a: number, b: number, message?: string) => assert.ok(Math.abs(a - b) < 1e-9, message ?? `${a} is not ${b}`);
  const pose = (obs: Observation, c: Car) => carPose(c, new RoadGraph(obs), { ...obs, motorways: obs.stage2?.motorways ?? [] });

  test("cars keep to the right in every direction", () => {
    const c = { x: 5, y: 5 };
    for (const [dx, dy] of [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]) {
      const from = { x: c.x - dx, y: c.y - dy };
      const p = pose(observe([from, c]), car(from, c, dx && dy ? 3.5 : 2.5));
      const middle = { x: c.x - dx / 2, y: c.y - dy / 2 };
      const length = Math.hypot(dx, dy);
      near(p.x, middle.x - dy / length * LANE);
      near(p.y, middle.y + dx / length * LANE);
      near(p.angle!, Math.atan2(dy, dx));
    }
  });

  test("a diagonal cell takes 7 ticks", () => {
    const from = { x: 1, y: 1 }, to = { x: 2, y: 2 };
    const obs = observe([from, to]);
    const at = (n: number) => pose(obs, car(from, to, n)).x + LANE / Math.SQRT2;
    near(at(5), 1 + 5 / 7);
    near(at(7), 2);
  });

  test("the path through a bend has no jumps and turns gradually", () => {
    const path = [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 2 }, { x: 3, y: 3 }, { x: 4, y: 3 }];
    const obs = observe(path);
    let last: ReturnType<typeof pose> | null = null;
    for (let i = 1; i < path.length; i++) {
      const ticks = path[i].x !== path[i - 1].x && path[i].y !== path[i - 1].y ? 7 : 5;
      for (let n = 0; n <= ticks; n += 0.25) {
        const p = pose(obs, car(path[i - 1], path[i], n));
        if (last) {
          assert.ok(Math.hypot(p.x - last.x, p.y - last.y) < 0.1, `cell ${i}, progress ${n}`);
          assert.ok(Math.cos(p.angle! - last.angle!) > 0.95, `cell ${i}, progress ${n}`);
        }
        last = p;
      }
    }
  });

  test("a motorway car moves by progress / ticks both ways and stays at the exit", () => {
    const a = { x: 3, y: 3 }, b = { x: 9, y: 11 };
    const motorway = { id: 7, from: a, to: b, ticks: 28 };
    const stage2: Stage2State = {
      map: "river", water: [], offer: null, inventory: { bridge: 0, light: 0, roundabout: 0, motorway: 0 },
      bridges: [], motorways: [motorway], controls: [],
    };
    const obs = observe([], { stage2 });
    const drive = (from: Point, to: Point, progress: number) => pose(obs, { ...car(null, from, progress), motorway: { id: 7, to } });
    const there = drive(a, b, 14), back = drive(b, a, 14);
    near(Math.hypot(there.x - back.x, there.y - back.y), LANE * 2); // same curve, opposite lanes
    near(Math.hypot(drive(a, b, 0).x - a.x, drive(a, b, 0).y - a.y), LANE);
    near(Math.hypot(drive(a, b, 28).x - b.x, drive(a, b, 28).y - b.y), LANE);
    assert.deepEqual(pose(obs, car(a, b, 1)), drive(a, b, 28)); // left it: `from` is the entry cell
    assert.deepEqual(pose(obs, car(b, a, 1)), drive(b, a, 28));
    assert.notEqual(pose(observe([]), car(a, b, 1)).angle, null); // the motorway was removed after the trip
  });

  test("smoothing is continuous between ticks and does not animate a jump home", () => {
    const poses = [0, 1, 2, 3, 4].map((x) => ({ x: x * 0.2, y: x > 2 ? 0.2 : 0, angle: x > 2 ? 3 : -3 }));
    const end = smoothPose(poses.slice(0, 4), 1), start = smoothPose(poses.slice(1, 5), 0);
    near(end.x, start.x);
    near(end.y, start.y);
    near(end.angle!, start.angle!);
    assert.ok(Math.abs(end.angle!) > 3); // from -3 to 3 the short way
    const far = { x: 9, y: 0, angle: 0 };
    assert.deepEqual(smoothPose([poses[0], poses[0], poses[0], far], 0.1), far);
  });

  test("a truck swings around to the left at a market, without a jump", () => {
    const market = { x: 5, y: 5 }, before = { x: 4, y: 5 };
    const obs = observe([before, market]);
    const ticks = [2, 3, 4].map((n) => pose(obs, car(before, market, n))) // it arrives to the right, then leaves to the left
      .concat([0, 1, 2, 3, 4].map((n) => pose(obs, car(market, before, n))));
    let last: ReturnType<typeof pose> | null = null, turned = 0;
    for (let i = 3; i < ticks.length; i++) {
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const p = smoothPose(ticks.slice(i - 3, i + 1), t);
        if (last) {
          const step = Math.atan2(Math.sin(p.angle! - last.angle!), Math.cos(p.angle! - last.angle!));
          assert.ok(step < 1e-9 && step > -0.6, `step ${step}`); // y grows down, so a left turn makes the angle smaller
          assert.ok(Math.hypot(p.x - last.x, p.y - last.y) < 0.15);
          turned += step;
        }
        last = p;
      }
    }
    near(turned, -Math.PI);
  });

  test("trucks that wait in one junction cell stand on their own arms", () => {
    const c = { x: 5, y: 5 }, arms = [{ x: 4, y: 5 }, { x: 5, y: 4 }, { x: 6, y: 5 }, { x: 5, y: 6 }];
    const obs = observe([c, ...arms], { edges: arms.map((a) => ({ a, b: c })) });
    const graph = new RoadGraph(obs), roads = { ...obs, motorways: [] };
    const waiting = arms.map((from) => ({ ...car(from, c, 5), waiting: 20 }));
    const pairs = (poses: ReturnType<typeof pose>[]) => poses.flatMap((a, i) => poses.slice(i + 1).map((b) => truckOverlap(a, b)));
    assert.ok(Math.max(...pairs(waiting.map((w) => carPose(w, graph, roads)))) > 0.2); // at the places of the core they lie on each other
    assert.equal(Math.max(...pairs(waiting.map((w) => queuePose({ car: w, before: null }, graph, roads, () => false)))), 0);
  });

  test("the drawn way of a truck has no jumps, from the farm to the market and back under the roof", () => {
    const farm = { x: 1, y: 1 }, market = { x: 7, y: 3 };
    const way = [farm, { x: 2, y: 1 }, { x: 3, y: 1 }, { x: 4, y: 2 }, { x: 5, y: 3 }, { x: 6, y: 3 }, market];
    const obs = observe(way), graph = new RoadGraph(obs), roads = { ...obs, motorways: [] }, trails = new Trails();
    const isObject = (p: Point) => [farm, market].some((o) => o.x === p.x && o.y === p.y);
    let tick = 0, last: ReturnType<typeof pose> | null = null, end = 0;
    const see = (c: Car) => {
      const next = { ...obs, tick: tick++, cars: [c] };
      const p = queuePose(trails.see(next).get(1)!, graph, roads, isObject);
      // 0.3 along the last cell, and 0.31 across when it changes the lane in the market.
      if (last) assert.ok(Math.hypot(p.x - last.x, p.y - last.y) < 0.45, `tick ${tick}: ${JSON.stringify(c)}`);
      last = p;
      end = Math.hypot(p.x - farm.x, p.y - farm.y);
    };
    const drive = (cells: Point[], status: Car["status"]) => cells.slice(1).forEach((to, i) => {
      const ticks = to.x !== cells[i].x && to.y !== cells[i].y ? 7 : 5;
      for (let n = 0; n < ticks; n++) see({ ...car(cells[i], to, n), status });
    });
    see(car(null, farm, 0));
    drive(way, "toBuilding");
    const back = [...way].reverse();
    drive(back.slice(0, -1), "toHome"); // the core puts it into the house at once
    for (let n = 0; n < 8; n++) see({ ...car(null, farm, 0), status: "home" });
    assert.ok(end < 1e-9);
  });

  test("a truck leaves a motorway without a jump", () => {
    const a = { x: 2, y: 2 }, b = { x: 9, y: 2 }, before = { x: 1, y: 2 }, after = { x: 10, y: 2 };
    const motorway = { id: 1, from: b, to: a, ticks: 14 };
    const obs = observe([before, a, b, after], { edges: [{ a: before, b: a }, { a: b, b: after }] });
    const graph = new RoadGraph({ ...obs, stage2: { motorways: [motorway] } as Stage2State });
    const trails = new Trails(), roads = { ...obs, motorways: [motorway] };
    const steps: Car[] = [
      ...[0, 1, 2, 3, 4].map((n) => car(before, a, n)),
      ...Array.from({ length: 15 }, (_, n) => ({ ...car(before, a, n), motorway: { id: 1, to: b } })),
      ...[0, 1, 2, 3, 4].map((n) => car(a, b, n)), ...[0, 1, 2, 3, 4].map((n) => car(b, after, n)),
    ];
    let last: ReturnType<typeof pose> | null = null;
    steps.forEach((c, tick) => {
      const p = queuePose(trails.see({ ...obs, tick, cars: [c] }).get(1)!, graph, roads, () => false);
      if (last) assert.ok(Math.hypot(p.x - last.x, p.y - last.y) < 0.62 && p.x > last.x - 0.12, `step ${tick}: ${last.x} to ${p.x}`);
      last = p;
    });
  });

  test("roads, motorways and land differ in brightness", () => {
    const light = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0.05);
    const contrast = (a: string, b: string) => Math.max(light(a), light(b)) / Math.min(light(a), light(b));
    for (const [color, { truck }] of Object.entries(PAINT)) assert.ok(contrast(truck, ROAD) > 3.5, `${color} truck on asphalt ${contrast(truck, ROAD)}`);
    assert.ok(contrast(ROAD, LAND) > 2.4, `road ${contrast(ROAD, LAND)}`);
    assert.ok(contrast(ROAD, MOTORWAY) > 1.8, `motorway ${contrast(ROAD, MOTORWAY)}`);
    assert.ok(contrast(MOTORWAY, INK) > 4.5); // the dark edge of a truck and the number of the motorway
  });

  test("animation curves start at 0 and end at 1, and without a browser nothing is calm", () => {
    for (const curve of [easeOut, overshoot]) { near(curve(0), 0); near(curve(1), 1); near(curve(7), 1); }
    near(swell(0), 0);
    near(swell(0.5), 1);
    near(swell(1), 0);
    assert.equal(calm(), false);
  });

  test("two trucks side by side do not touch", () => {
    assert.ok(TRUCK.width + 0.024 <= LANE * 2); // 0.012 of outline on both sides
  });

  test("the number of a motorway stands on the curve, away from buildings", () => {
    const m = { id: 1, from: { x: 0, y: 0 }, to: { x: 12, y: 0 }, ticks: 24 }, control = { x: 6, y: 2 };
    assert.deepEqual(motorwayBadge(m, control, []), { x: 6, y: 1 });
    for (const object of [{ x: 6, y: 1 }, { x: 5, y: 1 }, { x: 7, y: 1 }]) {
      const badge = motorwayBadge(m, control, [object]);
      assert.ok(distanceToMotorway(badge, m, control) < 0.16); // the distance uses samples 0.3 apart
      assert.ok(Math.hypot(badge.x - object.x, badge.y - object.y) > 0.9);
    }
  });

  test("a car passes a roundabout outside the island on the right", () => {
    const p = aroundIsland({ x: 3, y: 3.1, angle: 0 }, { x: 3, y: 3 });
    near(p.x, 3);
    near(p.y, 3 + ROUNDABOUT_LANE);
    near(p.angle!, 0);
    assert.deepEqual(aroundIsland({ x: 4, y: 3, angle: 0 }, { x: 3, y: 3 }), { x: 4, y: 3, angle: 0 });
  });

  test("water outlines are closed and enclose the water", () => {
    const area = (outlines: Point[][]) => outlines.reduce((sum, o) =>
      sum + o.reduce((s, p, i) => { const q = o[(i + 1) % o.length]; return s + (p.x * q.y - q.x * p.y) / 2; }, 0), 0);
    const lake = [2, 3, 4].flatMap((x) => [2, 3, 4].map((y) => ({ x, y }))).filter((p) => p.x !== 3 || p.y !== 3);
    const outlines = waterOutlines(lake, 10, 10);
    assert.equal(outlines.length, 2); // the shore and the island
    near(area(outlines), 8);
    near(area(waterOutlines([{ x: 2, y: 2 }, { x: 3, y: 3 }], 10, 10)), 2); // cells that touch at a corner
    near(area(waterOutlines([{ x: 0, y: 5 }], 10, 10, 2)), 3); // continues 2 cells past the border
  });

  test("smooth shores keep every cell centre on its side on all maps", () => {
    for (const map of ["river", "delta", "lake"] as const) {
      const { stage2, width, height } = createGame({ seed: 1, width: 32, height: 20, target: 1000, map }).observe();
      const wet = new Set(stage2!.water.map((p) => `${p.x},${p.y}`));
      // The drawn curve: from middle to middle of the sides, with the points as control points.
      const shores = waterOutlines(stage2!.water, width, height, 12).map((outline) => {
        const points = smoothOutline(outline);
        return points.flatMap((p, i) => {
          const a = points[(i || points.length) - 1], b = points[(i + 1) % points.length];
          return [0, 0.25, 0.5, 0.75].map((u) => {
            const v = 1 - u, q = (from: number, by: number, to: number) => v * v * (from + by) / 2 + 2 * u * v * by + u * u * (by + to) / 2;
            return { x: q(a.x, p.x, b.x), y: q(a.y, p.y, b.y) };
          });
        });
      });
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let inside = false, closest = Infinity;
          for (const shore of shores) {
            shore.forEach((p, i) => {
              const q = shore[(i + 1) % shore.length];
              if ((p.y > y) !== (q.y > y) && x < p.x + (y - p.y) / (q.y - p.y) * (q.x - p.x)) inside = !inside;
              closest = Math.min(closest, Math.hypot(p.x - x, p.y - y));
            });
          }
          assert.equal(inside, wet.has(`${x},${y}`), `${map} ${x},${y}`);
          assert.ok(closest > 0.1, `${map} ${x},${y} is ${closest} from the shore`);
        }
      }
    }
  });

  test("trees depend only on map and cell, stay in their cell and leave used cells", () => {
    const free = observe([]);
    const trees = treeCells(free).filter((c) => treesAt("river", c).length > 0);
    assert.ok(trees.length > 10 && trees.length < 200, `${trees.length} cells with trees`);
    for (const c of trees) {
      assert.deepEqual(treesAt("river", c), treesAt("river", c));
      for (const t of treesAt("river", c)) assert.ok(Math.hypot(t.x - c.x, t.y - c.y) + t.r < 0.45);
    }
    const [road, house, lot, water] = trees;
    const used = observe([], {
      roads: [road], houses: [{ id: 1, pos: house, color: "red" }],
      buildings: [{ id: 2, pos: lot, cells: [lot], color: "red", pins: 0, overflowTicks: 0 }],
      stage2: { water: [water] } as Stage2State,
    });
    const left = treeCells(used).map((c) => `${c.x},${c.y}`);
    for (const c of [road, house, lot, water]) assert.ok(!left.includes(`${c.x},${c.y}`));
  });

  test("distance to a motorway follows its curve", () => {
    const m = { id: 1, from: { x: 0, y: 0 }, to: { x: 10, y: 0 }, ticks: 20 };
    const control = { x: 5, y: 2 };
    near(distanceToMotorway({ x: 5, y: 1 }, m, control), 0);
    assert.ok(distanceToMotorway({ x: 5, y: 0 }, m, control) > 0.9);
  });

  test("the block stays inside the lot and leaves the entrance free", () => {
    for (const [w, h] of [[3, 2], [2, 3]]) {
      const cells = Array.from({ length: 6 }, (_, i) => ({ x: 4 + i % w, y: 7 + Math.floor(i / w) }));
      for (const pos of cells) {
        if (w === 3 ? pos.x === 5 : pos.y === 8) continue; // an entrance is always a corner cell
        for (const kind of ["square", "circle"] as const) {
          const b: Building = { id: 1, pos, color: "blue", pins: 0, overflowTicks: 0, cells, kind };
          const lot = lotBox(b), block = blockBox(b);
          assert.deepEqual(lot, { x: 3.5, y: 6.5, w, h });
          assert.ok(block.x > lot.x && block.y > lot.y && block.x + block.w < lot.x + w && block.y + block.h < lot.y + h);
          const cx = block.x + block.w / 2, cy = block.y + block.h / 2;
          if (kind === "circle") assert.ok(Math.hypot(pos.x - cx, pos.y - cy) > block.w / 2);
          else assert.ok(Math.abs(pos.x - cx) > block.w / 2 || Math.abs(pos.y - cy) > block.h / 2);
          const depth = 0.13; // the visible side of the block
          const { pins, mark, r } = pinSlots(b, depth);
          assert.equal(pins.length, kind === "circle" ? 8 : 6);
          assert.ok(r > 0.1);
          const top = { x: cx - depth / 2, y: cy - depth / 2, w: block.w - depth, h: block.h - depth };
          pins.forEach((p, i) => {
            for (const q of pins.slice(i + 1)) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > 2 * r);
            assert.ok(Math.hypot(p.x - mark.x, p.y - mark.y) > 2 * r);
            if (kind === "circle") assert.ok(Math.hypot(p.x - top.x, p.y - top.y) + r < top.w / 2);
            else assert.ok(Math.abs(p.x - top.x) + r < top.w / 2 && Math.abs(p.y - top.y) + r < top.h / 2);
          });
        }
      }
    }
  });
});

describe("server", () => {
  const server = createViewerServer();
  let root = "";
  let games: ReturnType<typeof createViewerServer>;

  // node:http sends the path as written. fetch would normalise "..".
  const call = (target: typeof server, path: string, method = "GET") =>
    new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
      const { port } = target.address() as AddressInfo;
      request({ host: "127.0.0.1", port, path, method }, (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (d) => { body += d; })
          .on("end", () => resolve({ status: res.statusCode!, type: res.headers["content-type"] ?? "", body }));
      }).on("error", reject).end();
    });

  before(async () => {
    root = await mkdtemp(join(tmpdir(), "orange-delivery-"));
    await mkdir(join(root, "games"));
    await mkdir(join(root, "src", "core", "maps"), { recursive: true });
    await writeFile(join(root, "src", "core", "maps", "river.ts"), "export const a: number = 1;");
    await writeFile(join(root, "secret.ts"), "export const secret = 1;");
    await writeFile(join(root, "secret.json"), '{"secret":true}');
    await writeFile(join(root, "games", "old.json"), JSON.stringify(LOG));
    await writeFile(join(root, "games", "new-1.json"), JSON.stringify(LOG));
    await writeFile(join(root, "games", "half.json"), '{"version":1,');
    await writeFile(join(root, "games", "Bad_Name.json"), "{}");
    await utimes(join(root, "games", "old.json"), 1000, 1000);
    await utimes(join(root, "games", "half.json"), 2000, 2000);
    await utimes(join(root, "games", "new-1.json"), 3000, 3000);
    games = createViewerServer(root);
    for (const s of [server, games]) await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
  });
  after(async () => {
    for (const s of [server, games]) await new Promise((done) => s.close(done));
    await rm(root, { recursive: true });
  });

  test("lists games, newest first", async () => {
    const res = await call(games, "/api/games");
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), [
      { name: "new-1", modified: 3000000 }, { name: "half", modified: 2000000 }, { name: "old", modified: 1000000 },
    ]);
  });

  test("returns a game log, 404 for a missing one, 503 for a partial file", async () => {
    const res = await call(games, "/api/games/old");
    assert.match(res.type, /application\/json/);
    assert.deepEqual(JSON.parse(res.body), LOG);
    assert.equal((await call(games, "/api/games/absent")).status, 404);
    assert.equal((await call(games, "/api/games/half")).status, 503);
  });

  test("blocks path traversal and invalid names", async () => {
    for (const name of ["../secret", "..%2fsecret", "%2e%2e%2fsecret", "Bad_Name", "old.json", "old%00", ""]) {
      const res = await call(games, `/api/games/${name}`);
      assert.equal(res.status, 400, name);
      assert.doesNotMatch(res.body, /"secret"/);
    }
    for (const path of ["/../secret.json", "/src/../package.json", "/src/%2e%2e/package.json", "/viewer/../RULES.md",
      "/src/../viewer/server.ts", "/package.json", "/games/old.json", "/viewer/", "//etc/passwd",
      "/viewer/detail/", "/viewer/detail/../server.ts", "/viewer/detail/../../package.json", "/viewer/detail/%2e%2e/draw.ts", "/viewer/other/a.ts",
      "/viewer/detail/detail/trucks.ts", "/viewer/detail/trucks.js"]) {
      assert.equal((await call(server, path)).status, 404, path);
    }
  });

  test("serves the page and TypeScript as JavaScript", async () => {
    const page = await call(server, "/");
    assert.match(page.type, /text\/html/);
    assert.match(page.body, /lang="ru"/);
    for (const [, path] of page.body.matchAll(/href="(\/viewer\/[^"]+\.css)"/g)) assert.equal((await call(server, path)).status, 200, path);
    assert.equal([...page.body.matchAll(/\.css"/g)].length, 1);
    for (const path of ["/src/types.ts", "/viewer/client.ts", "/viewer/play.ts", "/viewer/player.ts", "/viewer/watch.ts",
      "/viewer/panel.ts", "/viewer/events.ts", "/viewer/effects.ts", "/viewer/motion.ts", "/viewer/network.ts", "/viewer/feedback.ts", "/viewer/overlay.ts", "/viewer/draw.ts", "/viewer/geometry.ts", "/viewer/replay.ts", "/viewer/terrain.ts",
      "/viewer/life.ts", "/viewer/honours.ts", "/viewer/sound.ts", ...["trucks", "farms", "markets", "roads", "nature", "weather", "soundtrack", "ui", "hints", "camera", "mobile"].map((n) => `/viewer/detail/${n}.ts`)]) {
      const res = await call(server, path);
      assert.equal(res.status, 200, path);
      assert.match(res.type, /text\/javascript/);
      assert.doesNotMatch(res.body, /import type|interface /, path);
    }
  });

  test("serves nested src folders without traversal", async () => {
    const nested = await call(games, "/src/core/maps/river.ts");
    assert.equal(nested.status, 200);
    assert.doesNotMatch(nested.body, /: number/);
    for (const path of ["/src/core/../../secret.ts", "/src/../secret.ts", "/src/core/%2e%2e/%2e%2e/secret.ts", "/src//secret.ts",
      "/src/core/./maps/river.ts", "/src/..%2fsecret.ts", "/src/core\\..\\..\\secret.ts", "/src/core/maps/", "/src/core/maps/none.ts"]) {
      assert.equal((await call(games, path)).status, 404, path);
    }
  });

  test("rejects methods other than GET", async () => {
    for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
      assert.equal((await call(server, "/api/games", method)).status, 405, method);
    }
  });
});

describe("page", () => {
  const file = (name: string): string => readFileSync(new URL(`../viewer/${name}`, import.meta.url), "utf8");
  test("has every element that the scripts ask for, once", () => {
    const ids = [...file("index.html").matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    for (const name of ["client.ts", "player.ts", "watch.ts", "panel.ts"]) {
      for (const [, id] of file(name).matchAll(/\bel(?:<\w+>)?\("([\w-]+)"\)/g)) assert.ok(ids.includes(id), `${name} asks for ${id}`);
    }
  });
  test("starts a game with Enter: the first submit button of the dialog is the start", () => {
    const dialog = file("index.html").split("<dialog")[1];
    const submit = [...dialog.matchAll(/<button[^>]*>/g)].map((m) => m[0]).filter((b) => !b.includes('type="button"'));
    assert.match(submit[0], /id="setup-start"/);
    const ask = [...file("index.html").split('id="ask"')[1].split("</dialog>")[0].matchAll(/<button(?![^>]*type="button")[^>]*>/g)].map((m) => m[0]);
    assert.deepEqual(ask.map((tag) => /id="([^"]+)"/.exec(tag)![1]), ["ask-no"], "Enter must not throw the old game away");
  });
});
