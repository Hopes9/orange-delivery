import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createGame } from "../src/core.ts";
import type { Color, Command, Game, GameEvent, GameLog, Observation, Point } from "../src/types.ts";
import {
  CARS_PER_HOUSE, JUNCTION_GAP, OVERFLOW_LIMIT, PIN_LIMIT, START_TILES, STUCK_LIMIT, WEEK_TICKS, WEEK_TILES,
} from "../src/types.ts";

// ---- Helpers. Positions are always read from the observation, so balance changes do not break tests. ----
const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const key = (p: Point): string => `${p.x},${p.y}`;
const same = (a: Point | null, b: Point | null): boolean => !!a && !!b && a.x === b.x && a.y === b.y;
const newGame = (seed = 1, target = 100): Game => createGame({ seed, width: 24, height: 16, target });

function ok(game: Game, cmd: Command): GameEvent[] {
  const r = game.apply(cmd);
  assert.equal(r.ok, true, r.error);
  return r.events;
}

function rejected(game: Game, cmd: unknown): void {
  const before = game.observe();
  const r = game.apply(cmd as Command);
  assert.equal(r.ok, false, `accepted ${JSON.stringify(cmd)}`);
  assert.ok(r.error);
  assert.deepEqual(r.events, []);
  assert.deepEqual(game.observe(), before);
}

/** Cheapest path that avoids other houses and buildings. Existing roads are cheaper than new ones. */
function findRoute(o: Observation, from: Point, goals: Point[], avoid: Point[]): Point[] | null {
  const blocked = new Set([...o.houses, ...o.buildings].map((x) => key(x.pos)));
  for (const p of avoid) blocked.add(key(p));
  const roads = new Set(o.roads.map(key));
  const goal = new Set(goals.map(key));
  const cost = new Map([[key(from), 0]]);
  const prev = new Map<string, Point>();
  const open = [from];
  while (open.length > 0) {
    open.sort((a, b) => cost.get(key(a))! - cost.get(key(b))!);
    const c = open.shift()!;
    if (goal.has(key(c))) {
      const path = [c];
      while (prev.has(key(path[0]))) path.unshift(prev.get(key(path[0]))!);
      return path;
    }
    for (const [dx, dy] of DIRS) {
      const n = { x: c.x + dx, y: c.y + dy };
      if (n.x < 0 || n.y < 0 || n.x >= o.width || n.y >= o.height) continue;
      if (blocked.has(key(n)) && !goal.has(key(n))) continue;
      const next = cost.get(key(c))! + (roads.has(key(n)) ? 0.5 : 1);
      if (next < (cost.get(key(n)) ?? Infinity)) { cost.set(key(n), next); prev.set(key(n), c); open.push(n); }
    }
  }
  return null;
}

function route(o: Observation, from: Point, goals: Point[]): Point[] {
  const path = findRoute(o, from, goals, []);
  assert.ok(path, "no path");
  return path;
}

const firstOf = (o: Observation, color: Color) => ({
  house: o.houses.find((h) => h.color === color)!, building: o.buildings.find((b) => b.color === color)!,
});

/** Path from the first red house to the first red building. */
function redPath(game: Game): Point[] {
  const o = game.observe();
  const { house, building } = firstOf(o, "red");
  return route(o, house.pos, [building.pos]);
}

/** Connects every house to a building of its color as soon as tiles allow. */
function connector(game: Game): () => void {
  const done = new Set<number>();
  return () => {
    const o = game.observe();
    for (const item of [...o.houses, ...o.buildings]) {
      if (done.has(item.id)) continue;
      const others = o.houses.includes(item as never) ? o.buildings : o.houses;
      const goals = others.filter((x) => x.color === item.color).map((x) => x.pos);
      if (goals.length === 0) continue;
      if (game.apply({ type: "build", path: route(game.observe(), item.pos, goals) }).ok) done.add(item.id);
    }
  };
}

/** Steps 1 tick at a time until `until` is true. */
function runUntil(game: Game, until: (o: Observation, events: GameEvent[]) => boolean, limit = 3000): Observation {
  for (let i = 0; i < limit; i++) {
    const events = ok(game, { type: "step", ticks: 1 });
    const o = game.observe();
    if (until(o, events)) return o;
  }
  throw new Error(`condition not met in ${limit} ticks`);
}

// ---- Start ----
test("starts with one red house, one red building and the starting tiles", () => {
  for (const seed of SEEDS) {
    const o = newGame(seed).observe();
    assert.equal(o.tick, 0);
    assert.equal(o.week, 1);
    assert.equal(o.status, "playing");
    assert.equal(o.tilesLeft, START_TILES);
    assert.deepEqual(o.houses.map((h) => h.color), ["red"]);
    assert.deepEqual(o.buildings.map((b) => b.color), ["red"]);
    assert.equal(o.cars.length, CARS_PER_HOUSE);
  }
});

test("invalid configs throw", () => {
  const good = { seed: 1, width: 24, height: 16, target: 100 };
  for (const bad of [{ width: 2 }, { height: 1.5 }, { target: 0 }, { seed: NaN }]) {
    assert.throws(() => createGame({ ...good, ...bad }));
  }
});

// ---- Roads ----
test("build charges new road cells only and stores ordered edges", () => {
  const game = newGame();
  const path = redPath(game);
  ok(game, { type: "build", path });
  let o = game.observe();
  assert.equal(o.roads.length, path.length - 2);
  assert.equal(o.tilesLeft, START_TILES - (path.length - 2));
  assert.equal(o.edges.length, path.length - 1);
  for (const { a, b } of o.edges) assert.ok(a.y < b.y || (a.y === b.y && a.x < b.x));

  ok(game, { type: "build", path: [...path].reverse() });
  assert.deepEqual(game.observe(), o);

  const cell = path[1];
  ok(game, { type: "remove", cells: [cell, cell] });
  o = game.observe();
  assert.equal(o.tilesLeft, START_TILES - (path.length - 3));
  assert.ok(!o.edges.some((e) => same(e.a, cell) || same(e.b, cell)));
});

test("invalid commands are rejected and leave the state unchanged", () => {
  const game = newGame();
  const path = redPath(game);
  const { house } = firstOf(game.observe(), "red");
  const h = house.pos;
  const full: Point[] = [];
  for (let y = 0; y < 2; y++) for (let i = 0; i < 24; i++) full.push({ x: y === 0 ? i : 23 - i, y });
  const blocked = new Set([...game.observe().houses, ...game.observe().buildings].map((x) => key(x.pos)));
  const tooLong = full.some((p) => blocked.has(key(p))) ? full.map((p) => ({ x: p.x, y: 15 - p.y })) : full;

  const bad: unknown[] = [
    { type: "build", path: [] },
    { type: "build", path: [{ x: 0, y: 0 }] },
    { type: "build", path: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    { type: "build", path: [{ x: 0, y: 0 }, { x: 0, y: 0 }] },
    { type: "build", path: [{ x: 0, y: 0 }, { x: -1, y: 0 }] },
    { type: "build", path: [{ x: 23, y: 0 }, { x: 24, y: 0 }] },
    { type: "build", path: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }] },
    { type: "build", path: [{ x: h.x - 1, y: h.y }, h, { x: h.x + 1, y: h.y }] },
    { type: "build", path: tooLong },
    { type: "build" },
    { type: "remove", cells: [] },
    { type: "remove", cells: [h] },
    { type: "remove", cells: [path[1]] },
    { type: "step", ticks: 0 },
    { type: "step", ticks: 5001 },
    { type: "step", ticks: 1.5 },
    { type: "fly" },
    null,
  ];
  for (const cmd of bad) rejected(game, cmd);

  // One bad cell rejects the whole removal.
  ok(game, { type: "build", path });
  rejected(game, { type: "remove", cells: [path[1], h] });
});

test("adjacent roads without an edge are not connected", () => {
  const game = newGame();
  const path = redPath(game);
  const cut = Math.floor(path.length / 2);
  ok(game, { type: "build", path: path.slice(0, cut) });
  ok(game, { type: "build", path: path.slice(cut) });
  let o = runUntil(game, (x) => x.buildings[0].pins > 0);
  ok(game, { type: "step", ticks: 50 });
  o = game.observe();
  assert.equal(o.score, 0);
  assert.ok(o.cars.every((c) => c.status === "home"));

  const tiles = o.tilesLeft;
  ok(game, { type: "build", path: [path[cut - 1], path[cut]] });
  assert.equal(game.observe().tilesLeft, tiles);
  runUntil(game, (x) => x.score > 0, 200);
});

// ---- Cars ----
test("a trip takes 5 ticks per cell, scores 1, removes 1 pin and ends at home", () => {
  const game = newGame();
  const path = redPath(game);
  ok(game, { type: "build", path });
  const start = runUntil(game, (o) => o.cars.some((c) => c.status === "toBuilding"));
  const car = start.cars.find((c) => c.status === "toBuilding")!;
  assert.equal(car.id, start.cars[0].id, "equal distance goes to the lower id");
  assert.equal(car.targetId, start.buildings[0].id);

  const visited = [car.pos];
  let pins = start.buildings[0].pins;
  const track = (o: Observation) => {
    const c = o.cars.find((x) => x.id === car.id)!;
    if (!same(c.pos, visited.at(-1)!)) {
      visited.push(c.pos);
      assert.equal(c.waiting, 0);
    }
    return c;
  };
  const arrived = runUntil(game, (o) => {
    const c = track(o);
    if (o.score === 0) pins = o.buildings[0].pins;
    return c.status === "toHome";
  });
  assert.deepEqual(visited, path);
  assert.equal(arrived.score, 1);
  assert.ok(arrived.buildings[0].pins <= pins);
  // The assignment tick is the first of the 5 ticks spent at the house.
  assert.equal(arrived.tick - start.tick, (path.length - 1) * 5 - 1);

  const back = runUntil(game, (o) => track(o).status === "home");
  assert.deepEqual(visited, [...path, ...[...path].reverse().slice(1)]);
  assert.equal(back.tick - arrived.tick, (path.length - 1) * 5);
  const c = back.cars.find((x) => x.id === car.id)!;
  assert.deepEqual([c.from, c.progress, c.waiting, c.targetId], [null, 0, 0, null]);
});

test("traffic: one car per entry side, junction gap, no drive through objects", () => {
  let waits = 0;
  let junctionEntries = 0;
  for (const seed of SEEDS) {
    const game = newGame(seed);
    const connect = connector(game);
    const lastEntry = new Map<string, number>();
    let before = game.observe();
    while (before.status === "playing" && before.tick < 2600) {
      if (before.tick % 20 === 0) { connect(); before = game.observe(); }
      ok(game, { type: "step", ticks: 1 });
      const o = game.observe();
      const degree = new Map<string, number>();
      for (const e of o.edges) for (const p of [e.a, e.b]) degree.set(key(p), (degree.get(key(p)) ?? 0) + 1);
      const roads = new Set(o.roads.map(key));
      const sides = new Set<string>();
      for (const c of o.cars) {
        const old = before.cars.find((x) => x.id === c.id);
        const forced = old?.waiting === STUCK_LIMIT;
        assert.ok(c.waiting <= STUCK_LIMIT);
        if (c.waiting > 0) waits++;
        if (!roads.has(key(c.pos))) {
          const home = o.houses.find((h) => h.id === c.houseId)!;
          assert.ok(same(c.pos, home.pos) || o.buildings.some((b) => b.color === c.color && same(b.pos, c.pos)));
          continue;
        }
        const side = `${key(c.pos)}<${key(c.from!)}`;
        assert.ok(forced || !sides.has(side), `two cars at ${side}`);
        sides.add(side);
        if (old && !same(old.pos, c.pos) && degree.get(key(c.pos))! >= 3) {
          junctionEntries++;
          const last = lastEntry.get(key(c.pos)) ?? -Infinity;
          assert.ok(forced || o.tick - last >= JUNCTION_GAP, `junction gap ${o.tick - last}`);
          lastEntry.set(key(c.pos), o.tick);
        }
      }
      before = o;
    }
  }
  assert.ok(waits > 0, "the scenario must contain blocked cars");
  assert.ok(junctionEntries > 50);
});

test("removing the route sends the car home and keeps the pin", () => {
  const game = newGame();
  const path = redPath(game);
  ok(game, { type: "build", path });
  const o = runUntil(game, (x) => same(x.cars[0].pos, path[2]));
  rejected(game, { type: "remove", cells: [path[4], path[2]] });
  ok(game, { type: "remove", cells: [path[4]] });
  const after = runUntil(game, (x) => x.cars[0].status === "home", 30);
  assert.ok(same(after.cars[0].pos, path[0]));
  assert.equal(after.score, 0);
  assert.ok(after.buildings[0].pins >= o.buildings[0].pins);
  ok(game, { type: "step", ticks: 10 });
  assert.equal(game.observe().cars[0].status, "home");

  ok(game, { type: "build", path });
  runUntil(game, (x) => x.score === 1, 200);
});

test("a returning car without a route is moved home and its trip stays counted", () => {
  const game = newGame();
  const path = redPath(game);
  ok(game, { type: "build", path });
  const o = runUntil(game, (x) => x.cars[0].status === "toHome" && same(x.cars[0].pos, path.at(-2)!));
  ok(game, { type: "remove", cells: [path[2]].filter((p) => !o.cars.some((c) => same(c.pos, p))) });
  const after = runUntil(game, (x) => x.cars[0].status === "home", 30);
  assert.equal(after.score, 1);
  assert.ok(same(after.cars[0].pos, path[0]));
});

// ---- Loss and win ----
test("overflow grows by 1 per tick to a loss, then commands are rejected", () => {
  for (const seed of SEEDS) {
    const game = newGame(seed);
    const start = runUntil(game, (_, ev) => ev.some((e) => e.type === "overflowStarted"));
    assert.equal(start.buildings[0].pins, PIN_LIMIT + 1);
    assert.equal(start.buildings[0].overflowTicks, 1);
    ok(game, { type: "step", ticks: 10 });
    assert.equal(game.observe().buildings[0].overflowTicks, 11);
    const events = ok(game, { type: "step", ticks: 5000 });
    const o = game.observe();
    assert.equal(o.status, "lost");
    assert.equal(o.tick, start.tick + OVERFLOW_LIMIT - 1);
    assert.deepEqual(events.at(-1), { tick: o.tick, type: "gameOver", buildingId: o.buildings[0].id });
    rejected(game, { type: "step", ticks: 1 });
    rejected(game, { type: "build", path: [{ x: 0, y: 0 }, { x: 1, y: 0 }] });
  }
});

test("overflow falls by 2 per tick down to 0 once pins are served", () => {
  const game = newGame();
  runUntil(game, (_, ev) => ev.some((e) => e.type === "overflowStarted"));
  connector(game)();
  let before = game.observe().buildings[0];
  let falls = 0;
  runUntil(game, (o) => {
    const b = o.buildings[0];
    const want = b.pins > PIN_LIMIT ? before.overflowTicks + 1 : Math.max(0, before.overflowTicks - 2);
    assert.equal(b.overflowTicks, want);
    if (b.overflowTicks < before.overflowTicks) falls++;
    before = b;
    return falls > 0 && b.overflowTicks === 0;
  });
  assert.ok(falls > 1);
});

test("reaching the target wins and stops the step", () => {
  const game = newGame(1, 2);
  ok(game, { type: "build", path: redPath(game) });
  const events = ok(game, { type: "step", ticks: 5000 });
  const o = game.observe();
  assert.equal(o.status, "won");
  assert.equal(o.score, 2);
  assert.deepEqual(events.at(-1), { tick: o.tick, type: "targetReached" });
  rejected(game, { type: "step", ticks: 1 });
});

test("a simple player wins with the default target", () => {
  const game = newGame();
  const connect = connector(game);
  while (game.observe().status === "playing") {
    connect();
    ok(game, { type: "step", ticks: 50, stopOnSpawn: true });
  }
  assert.equal(game.observe().status, "won");
});

// ---- Determinism ----
/** Plays connect-everything for `ticks`, with the given step size between fixed decision points. */
function playSplit(seed: number, part: number, ticks: number): { events: GameEvent[]; end: Observation } {
  const game = newGame(seed);
  const connect = connector(game);
  const events: GameEvent[] = [];
  for (let t = 0; t < ticks && game.observe().status === "playing"; t += 100) {
    connect();
    for (let i = 0; i < 100 && game.observe().status === "playing"; i += part) {
      events.push(...ok(game, { type: "step", ticks: part }));
    }
  }
  return { events, end: game.observe() };
}

test("same config and commands give the same game, also with split steps", () => {
  for (const seed of SEEDS) {
    const whole = playSplit(seed, 100, 2000);
    assert.deepEqual(playSplit(seed, 100, 2000), whole);
    assert.deepEqual(playSplit(seed, 10, 2000), whole);
    assert.deepEqual(playSplit(seed, 1, 2000), whole);
  }
  assert.notDeepEqual(newGame(1).observe(), newGame(2).observe());
});

test("player actions do not change spawn times or orders, and spawns avoid roads", () => {
  let shifted = 0;
  for (const seed of SEEDS) {
    const idle = newGame(seed);
    const active = newGame(seed);
    const idleEvents = ok(idle, { type: "step", ticks: 5000 });
    // Cover cells where the idle game spawns, plus one neighbour, without connecting anything.
    const spawned = idleEvents.filter((e) => e.type === "houseSpawned" || e.type === "buildingSpawned");
    assert.ok(spawned.length >= 2);
    for (const e of spawned) {
      for (const [dx, dy] of DIRS) {
        if (active.apply({ type: "build", path: [e.pos, { x: e.pos.x + dx, y: e.pos.y + dy }] }).ok) break;
      }
    }
    const roads = new Set(active.observe().roads.map(key));
    assert.ok(roads.size > 0);
    const activeEvents = ok(active, { type: "step", ticks: 5000 });
    const strip = (events: GameEvent[]) => events.map((e) => ({ ...e, pos: null }));
    assert.deepEqual(strip(activeEvents), strip(idleEvents));
    assert.deepEqual(
      active.observe().buildings.map((b) => [b.id, b.pins, b.overflowTicks]),
      idle.observe().buildings.map((b) => [b.id, b.pins, b.overflowTicks]),
    );
    for (const e of activeEvents) {
      if (e.type !== "houseSpawned" && e.type !== "buildingSpawned") continue;
      assert.ok(!roads.has(key(e.pos)), "spawn on a road");
      if (!spawned.some((s) => same(s.pos, e.pos))) shifted++;
    }
  }
  assert.ok(shifted > 0, "the scenario must move at least one spawn");
});

test("spawn layout: free cell between objects, connected map, house before building", () => {
  for (const seed of SEEDS) {
    const game = newGame(seed, 100000);
    const connect = connector(game);
    const colors = new Set(game.observe().houses.map((h) => h.color));
    while (game.observe().status === "playing") {
      connect();
      for (const e of ok(game, { type: "step", ticks: 50, stopOnSpawn: true })) {
        if (e.type === "houseSpawned") colors.add(e.color);
        if (e.type === "buildingSpawned") assert.ok(colors.has(e.color));
        if ("color" in e && e.color === "blue") assert.ok(e.tick >= WEEK_TICKS);
      }
      const o = game.observe();
      const objects = [...o.houses, ...o.buildings].map((x) => x.pos);
      const taken = new Set(objects.map(key));
      assert.ok(o.roads.every((r) => !taken.has(key(r))));
      objects.forEach((a, i) => objects.slice(i + 1).forEach((b) => {
        assert.ok(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= 2);
      }));
      const seen = new Set(["0,0"]);
      const queue = [{ x: 0, y: 0 }];
      for (const c of queue) {
        for (const [dx, dy] of DIRS) {
          const n = { x: c.x + dx, y: c.y + dy };
          if (n.x < 0 || n.y < 0 || n.x >= o.width || n.y >= o.height) continue;
          if (!taken.has(key(n)) && !seen.has(key(n))) { seen.add(key(n)); queue.push(n); }
        }
      }
      assert.equal(seen.size, o.width * o.height - objects.length);
    }
    assert.ok(colors.has("blue"));
  }
});

test("a new week adds tiles, and stopOnSpawn stops on it and on spawns", () => {
  const game = newGame();
  let weekSeen = false;
  while (!weekSeen) {
    const events = ok(game, { type: "step", ticks: 5000, stopOnSpawn: true });
    const o = game.observe();
    const last = events.at(-1)!;
    assert.equal(last.tick, o.tick);
    assert.equal(events.filter((e) => /Spawned|week/.test(e.type) && e.tick < o.tick).length, 0);
    if (last.type === "week") {
      weekSeen = true;
      assert.deepEqual(last, { tick: WEEK_TICKS, type: "week", week: 2, tilesAdded: WEEK_TILES });
      assert.equal(o.week, 2);
      assert.equal(o.tilesLeft, START_TILES + WEEK_TILES);
    } else {
      assert.match(last.type, /Spawned/);
    }
  }
});

// ---- Observation ----
test("the observation has contract fields only and is a deep copy", () => {
  const game = newGame(987654321);
  ok(game, { type: "build", path: redPath(game) });
  runUntil(game, (o) => o.cars.some((c) => c.from !== null));
  const o = game.observe();
  const keys = (x: object) => Object.keys(x).sort();
  assert.deepEqual(keys(o), ["buildings", "cars", "edges", "height", "houses", "roads", "score", "status", "target",
    "tick", "tilesLeft", "week", "width"]);
  assert.deepEqual(keys(o.houses[0]), ["color", "id", "pos"]);
  assert.deepEqual(keys(o.buildings[0]), ["color", "id", "overflowTicks", "pins", "pos"]);
  assert.deepEqual(keys(o.cars[0]), ["color", "from", "houseId", "id", "pos", "progress", "status", "targetId", "waiting"]);
  assert.ok(!JSON.stringify(o).includes("987654321"));

  const scramble = (x: Record<string, unknown>): void => {
    for (const k of Object.keys(x)) {
      if (x[k] && typeof x[k] === "object") scramble(x[k] as Record<string, unknown>);
      else x[k] = -99;
    }
  };
  const original = structuredClone(o);
  scramble(o as unknown as Record<string, unknown>);
  assert.deepEqual(game.observe(), original);
});

// ---- Fixtures ----
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./core-fixtures/${name}.json`, import.meta.url), "utf8"));

test("a finished stage 1 game replays unchanged", () => {
  const log = fixture("first-game") as GameLog;
  const game = createGame(log.config);
  for (const cmd of log.commands) ok(game, cmd);
  const o = game.observe();
  assert.deepEqual([o.status, o.tick, o.score], ["won", 2788, 100]);
  assert.equal(o.stage2, undefined);
});

test("a car that has waited 100 ticks ignores the entry limits once", () => {
  // Found by random play: a dense network where one car stays blocked for 100 ticks.
  const { config, commands, forcedTick } = fixture("long-wait") as GameLog & { forcedTick: number };
  const game = createGame(config);
  const entries = new Map<string, number>();
  let before = game.observe();
  let forced = 0;
  for (const cmd of commands) {
    if (cmd.type !== "step") { ok(game, cmd); before = game.observe(); continue; }
    for (let i = 0; i < cmd.ticks; i++) {
      ok(game, { type: "step", ticks: 1 });
      const o = game.observe();
      const degree = (p: Point) => o.edges.filter((e) => same(e.a, p) || same(e.b, p)).length;
      for (const car of o.cars) {
        const old = before.cars.find((c) => c.id === car.id);
        assert.ok(car.waiting <= STUCK_LIMIT);
        if (!old || same(old.pos, car.pos)) continue;
        const twin = o.cars.some((c) => c.id !== car.id && same(c.pos, car.pos) && same(c.from, car.from) && car.from);
        const gapBroken = degree(car.pos) >= 3 && o.tick - (entries.get(key(car.pos)) ?? -Infinity) < JUNCTION_GAP;
        if (o.roads.some((r) => same(r, car.pos)) && (twin || gapBroken)) {
          assert.equal(old.waiting, STUCK_LIMIT, "only a car that waited 100 ticks may break a limit");
          assert.equal(car.waiting, 0);
          if (o.tick === forcedTick) forced++;
        }
        entries.set(key(car.pos), o.tick);
      }
      before = o;
    }
  }
  assert.equal(forced, 1);
});

test("a car never drives through another house", () => {
  // Roads f, x and c surround the first house h: f beside it, c below it, x between f and c.
  // From c the way over h is as short as the legal way over x, and "up" comes first in the tie order.
  let checked = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const game = newGame(seed);
    ok(game, { type: "step", ticks: 400 });
    const o = game.observe();
    const [h, far] = o.houses.map((x) => x.pos);
    const goal = o.buildings[0].pos;
    const side = goal.x < h.x ? -1 : 1;
    const f = { x: h.x + side, y: h.y };
    const x = { x: h.x + side, y: h.y + 1 };
    const c = { x: h.x, y: h.y + 1 };
    const toGoal = findRoute(o, f, [goal], [x, c, h]);
    const toFar = findRoute(o, c, [far], [f, x, h, ...toGoal]);
    if (!toGoal || !toFar) continue;
    const paths = [toGoal, [h, f, x, c, h], toFar];
    if (!paths.every((path) => game.apply({ type: "build", path }).ok)) continue;
    let passed = false;
    for (let i = 0; i < 500 && game.observe().status === "playing"; i++) {
      ok(game, { type: "step", ticks: 1 });
      for (const car of game.observe().cars.filter((k) => k.houseId !== o.houses[0].id)) {
        assert.ok(!same(car.pos, h), `seed ${seed}: car ${car.id} drives through a house`);
        if (same(car.pos, x)) passed = true;
      }
    }
    if (passed) checked++;
  }
  assert.ok(checked > 0, "the scenario must occur");
});
