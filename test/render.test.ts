import assert from "node:assert/strict";
import { test } from "node:test";
import { findConnected, renderEvent, renderMap, renderProblems, renderState } from "../src/render.ts";
import type { Car, Edge, Observation, Point, Stage2State } from "../src/types.ts";

const connectedHouses = (obs: Observation) => findConnected(obs).houses;
const p = (x: number, y: number) => ({ x, y });

function car(extra: Partial<Car>): Car {
  return {
    id: 1, houseId: 1, color: "red", status: "home", pos: p(0, 0), from: null,
    progress: 0, waiting: 0, targetId: null, ...extra,
  };
}

function sample(extra: Partial<Observation> = {}): Observation {
  return {
    tick: 42, week: 1, score: 3, target: 100, status: "playing", width: 4, height: 3, tilesLeft: 27,
    roads: [p(1, 0), p(1, 1), p(2, 0), p(2, 1)],
    edges: [
      { a: p(0, 0), b: p(1, 0) }, { a: p(1, 0), b: p(1, 1) },
      { a: p(1, 1), b: p(2, 1) }, { a: p(2, 1), b: p(3, 1) },
    ],
    houses: [{ id: 1, pos: p(0, 0), color: "red" }],
    buildings: [{ id: 7, pos: p(3, 1), color: "red", pins: 4, overflowTicks: 12 }],
    cars: [], ...extra,
  };
}

test("map draws links and leaves adjacent unlinked roads apart", () => {
  assert.equal(renderMap(sample()), [
    "y\\x 0  1  2  3",
    "  0 r--o  o  .",
    "       |",
    "  1 .  o--o--R",
    "",
    "  2 .  .  .  .",
    "y\\x 0  1  2  3",
  ].join("\n"));
});

test("two-digit columns stay aligned with the ruler", () => {
  const lines = renderMap(sample({ width: 24, height: 16, roads: [p(23, 15)], edges: [] })).split("\n");
  assert.equal(lines.length, 33);
  assert.equal(lines[31].indexOf("o"), lines[0].indexOf("23"));
  assert.ok(lines[31].startsWith(" 15 "));
});

test("cars are marked on roads only", () => {
  const map = renderMap(sample({ cars: [car({}), car({ id: 2, pos: p(1, 1), status: "toHome" })] }));
  assert.match(map, /^ {2}0 r--o/m);
  assert.match(map, /^ {2}1 \. {2}\*--o--R/m);
});

test("connection needs edges, the same color, and no drive-through", () => {
  assert.deepEqual([...connectedHouses(sample())], [1]);
  assert.equal(connectedHouses(sample({ edges: sample().edges.slice(0, 3) })).size, 0);
  assert.equal(connectedHouses(sample({ houses: [{ id: 1, pos: p(0, 0), color: "blue" }] })).size, 0);
  const through = sample({ houses: [...sample().houses, { id: 2, pos: p(1, 1), color: "blue" }] });
  assert.equal(connectedHouses(through).size, 0);
});

test("state lists header, pins, overflow, connection, cars and waits", () => {
  const text = renderState(sample({
    cars: [
      car({}),
      car({ id: 2, pos: p(1, 1), status: "toBuilding", targetId: 7, waiting: 11 }),
      car({ id: 3, pos: p(2, 1), status: "toHome", waiting: 10 }),
    ],
  }));
  assert.match(text, /^tick 42 \| week 1 \| score 3\/100 \| tiles 27 \| status playing\n/);
  assert.match(text, /building 7 at 3,1 red pins 4 \(3 without a car\) overflow 12\/300/);
  assert.match(text, /house 1 at 0,0 red connected/);
  assert.match(text, /cars: 1 home, 1 to building, 1 to home/);
  assert.match(text, /car 2 red at 1,1 waiting 11 ticks, to building 7/);
  assert.doesNotMatch(text, /car 3 /);
  assert.match(renderState(sample({ edges: [] })), /house 1 at 0,0 red NOT CONNECTED/);
});

/** Row 0: house, road, 2 bridge cells, road. The motorway links 4,0 to 1,2, next to building 7. */
function stage2Sample(extra: Partial<Stage2State> = {}, base: Partial<Observation> = {}): Observation {
  return sample({
    width: 6, height: 3,
    roads: [p(1, 0), p(2, 0), p(3, 0), p(4, 0), p(4, 1), p(5, 0), p(1, 2), p(2, 2)],
    edges: [
      { a: p(0, 0), b: p(1, 0) }, { a: p(1, 0), b: p(2, 0) }, { a: p(2, 0), b: p(3, 0) }, { a: p(3, 0), b: p(4, 0) },
      { a: p(4, 0), b: p(5, 0) }, { a: p(4, 0), b: p(4, 1) }, { a: p(1, 2), b: p(2, 2) }, { a: p(0, 2), b: p(1, 2) },
    ],
    houses: [{ id: 1, pos: p(0, 0), color: "green" }],
    buildings: [{ id: 7, pos: p(0, 2), color: "green", pins: 4, overflowTicks: 0 }],
    cars: [car({ color: "green", pos: p(2, 0), status: "toBuilding", targetId: 7 })],
    stage2: {
      map: "river", water: [p(2, 0), p(3, 0), p(2, 1), p(3, 1)],
      offer: [{ tiles: 20, item: "bridge", count: 1 }, { tiles: 10, item: "motorway", count: 2 }],
      inventory: { bridge: 0, light: 1, roundabout: 0, motorway: 0 },
      bridges: [{ id: 1, cells: [p(2, 0), p(3, 0)] }],
      motorways: [{ id: 5, from: p(4, 0), to: p(1, 2), ticks: 10 }],
      controls: [{ at: p(4, 1), item: "light" }, { at: p(2, 2), item: "roundabout" }], ...extra,
    },
    ...base,
  });
}

test("stage 2 map shows water, bridges, controls and motorway ends", () => {
  assert.equal(renderMap(stage2Sample()), [
    "y\\x 0   1   2   3   4   5",
    "  0 g---o---#---=---M---o",
    "                    |",
    "  1 .   .   ~   ~   L   .",
    "",
    "  2 G---M---@   .   .   .",
    "y\\x 0   1   2   3   4   5",
  ].join("\n"));
});

/** Edge as a point pair in (y, x) order, for comparisons. */
const edge = (ax: number, ay: number, bx: number, by: number) => ({ a: p(ax, ay), b: p(bx, by) });
const edgeNames = (edges: Edge[]): string[] => edges.map(({ a, b }) => `${a.x},${a.y}-${b.x},${b.y}`).sort();

/** Reads the links back from the text alone, and fails on any character in an unexpected place. */
function parseMap(map: string, width: number, height: number, pitch: number): Edge[] {
  const lines = map.split("\n");
  assert.equal(lines.length, 2 * height + 1);
  const edges: Edge[] = [];
  for (let y = 0; y < height; y++) {
    const cells = lines[1 + 2 * y].padEnd(4 + width * pitch);
    assert.equal(Number(cells.slice(0, 4)), y);
    const links = (y < height - 1 ? lines[2 + 2 * y] : "").padEnd(4 + width * pitch);
    assert.equal(links.slice(0, 4), "    ");
    for (let x = 0; x < width; x++) {
      const at = 4 + x * pitch;
      assert.notEqual(cells[at], " ");
      const dashes = cells.slice(at + 1, at + pitch);
      if (dashes.trim() !== "") {
        assert.equal(dashes, "-".repeat(pitch - 1));
        edges.push(edge(x, y, x + 1, y));
      }
      const [vertical, gap, slash, ...rest] = links.slice(at, at + pitch);
      assert.equal(gap + rest.join(""), " ".repeat(pitch - 2));
      if (vertical !== " ") {
        assert.equal(vertical, "|");
        edges.push(edge(x, y, x, y + 1));
      }
      if (slash === "\\") edges.push(edge(x, y, x + 1, y + 1));
      else if (slash === "/") edges.push(edge(x + 1, y, x, y + 1));
      else assert.equal(slash, " ");
    }
  }
  return edges;
}

test("a cell with all 8 links", () => {
  const roads = [0, 1, 2].flatMap((y) => [0, 1, 2].map((x) => p(x, y)));
  const edges = roads.filter((r) => r.x !== 1 || r.y !== 1)
    .map((r) => (r.y < 1 || (r.y === 1 && r.x < 1) ? edge(r.x, r.y, 1, 1) : edge(1, 1, r.x, r.y)));
  const map = renderMap(stage2Sample({ water: [], bridges: [], motorways: [], controls: [] }, {
    width: 3, height: 3, roads, edges, houses: [], buildings: [], cars: [],
  }));
  assert.equal(map, [
    "y\\x 0   1   2",
    "  0 o   o   o",
    "      \\ | /",
    "  1 o---o---o",
    "      / | \\",
    "  2 o   o   o",
    "y\\x 0   1   2",
  ].join("\n"));
  assert.deepEqual(edgeNames(parseMap(map, 3, 3, 4)), edgeNames(edges));
});

test("a dense map parses back into the same edges", () => {
  const [width, height] = [32, 20];
  const roads: Point[] = [];
  const all: Edge[] = [];
  let state = 1;
  const pick = (n: number): number => (state = (state * 48271) % 2147483647) % n;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      roads.push(p(x, y));
      if (x < width - 1 && pick(4) > 0) all.push(edge(x, y, x + 1, y));
      if (y < height - 1 && pick(4) > 0) all.push(edge(x, y, x, y + 1));
      if (x < width - 1 && y < height - 1) {
        const kind = pick(5);
        if (kind < 2) all.push(edge(x, y, x + 1, y + 1));
        else if (kind < 4) all.push(edge(x + 1, y, x, y + 1));
      }
    }
  }
  assert.ok(all.length > 1200);
  const base = { width, height, roads, houses: [], buildings: [], cars: [] };
  const stage2 = stage2Sample({}, { ...base, edges: all });
  assert.deepEqual(edgeNames(parseMap(renderMap(stage2), width, height, 4)), edgeNames(all));

  const straight = all.filter(({ a, b }) => a.x === b.x || a.y === b.y);
  const stage1 = sample({ ...base, edges: straight });
  assert.deepEqual(edgeNames(parseMap(renderMap(stage1), width, height, 3)), edgeNames(straight));
});

test("large buildings show the entrance, the footprint and its corners", () => {
  const cells = [p(3, 0), p(4, 0), p(3, 1), p(4, 1), p(3, 2), p(4, 2)];
  const obs = stage2Sample({ water: [], bridges: [], motorways: [], controls: [] }, {
    roads: [p(2, 0)], edges: [edge(2, 0, 3, 1)], cars: [], houses: [],
    buildings: [{ id: 7, pos: p(3, 1), color: "green", pins: 4, overflowTicks: 0, cells }],
  });
  assert.equal(renderMap(obs).split("\n").slice(1, 6).join("\n"), [
    "  0 .   .   o   x   x   .",
    "              \\",
    "  1 .   .   .   G   x   .",
    "",
    "  2 .   .   .   x   x   .",
  ].join("\n"));
  assert.match(renderState(obs), /building 7 entrance at 3,1 green footprint 3,0 to 4,2 pins 4 /);
  assert.match(renderProblems(obs), /same color:\n {2}building 7 entrance at 3,1 green footprint 3,0 to 4,2\n/);
  assert.match(renderState(obs), /R B G Y P building entrance .* x other cells of a building\n/);
  assert.ok(renderState(obs).includes("\\ links upper left and lower right"));
  const spawned = { tick: 5, type: "buildingSpawned", id: 7, pos: p(3, 1), color: "green" } as const;
  assert.equal(renderEvent(spawned, obs), "tick 5: new building 7 entrance at 3,1 green footprint 3,0 to 4,2");
  const circle = { ...obs, buildings: [{ ...obs.buildings[0], kind: "circle" as const }] };
  assert.equal(renderEvent(spawned, circle), "tick 5: new building 7 square entrance at 3,1 green footprint 3,0 to 4,2");
});

test("diagonal links count for the connection check", () => {
  const obs = sample({ edges: [edge(0, 0, 1, 1), edge(1, 1, 2, 1), edge(2, 1, 3, 1)] });
  assert.deepEqual([...connectedHouses(obs)], [1]);
});

test("bridge cells look the same when the core leaves them out of roads", () => {
  const obs = stage2Sample();
  const without = { ...obs, roads: obs.roads.filter((r) => !(r.y === 0 && (r.x === 2 || r.x === 3))) };
  assert.equal(renderMap(without), renderMap(obs));
});

test("the 5 colors have distinct letters", () => {
  const colors = ["red", "blue", "green", "yellow", "purple"] as const;
  const map = renderMap(sample({
    width: 5, height: 2, roads: [], edges: [],
    houses: colors.map((color, x) => ({ id: x, pos: p(x, 0), color })),
    buildings: colors.map((color, x) => ({ id: x, pos: p(x, 1), color, pins: 0, overflowTicks: 0 })),
  }));
  assert.match(map, /0 r {2}b {2}g {2}y {2}p\n/);
  assert.match(map, /1 R {2}B {2}G {2}Y {2}P\n/);
});

test("motorways count as links for the connection check", () => {
  assert.deepEqual([...findConnected(stage2Sample()).buildings], [7]);
  assert.equal(findConnected(stage2Sample({ motorways: [] })).houses.size, 0);
});

test("stage 2 state lists inventory, offer and structures", () => {
  const riding = car({ pos: p(4, 0), status: "toBuilding", targetId: 7, waiting: 20, motorway: { id: 5, to: p(1, 2) } });
  const text = renderState(stage2Sample({}, { cars: [riding] }));
  assert.match(text, /status playing \| map river\n/);
  assert.match(text, /inventory: bridge 0, light 1, roundabout 0, motorway 0\n/);
  assert.match(text, /until you choose 1 or 2\):\n {2}1: 20 tiles \+ 1 bridge\n {2}2: 10 tiles \+ 2 motorway\n/);
  assert.match(text, /bridge 1 at 2,0 to 3,0\n/);
  assert.match(text, /light at 4,1\n {2}roundabout at 2,2\n/);
  assert.match(text, /motorway 5 4,0 <-> 1,2 10 ticks, cars on it 1\n/);
  assert.match(text, /motorway 5 before its exit 1,2: cars 1, longest 20 ticks, junctions ahead: 1,2 \(3 edges, no control\)/);
  assert.match(text, /car 1 red at 4,0 on motorway 5 waiting 20 ticks, to building 7/);
  assert.match(renderState(stage2Sample({ offer: null })), /offer: none/);
});

test("brief state drops only the map and the legend", () => {
  for (const obs of [sample(), stage2Sample()]) {
    const full = renderState(obs);
    const brief = renderState(obs, true);
    const start = full.indexOf("y\\x");
    const end = full.indexOf("\n\n", full.indexOf("legend:")) + 2;
    assert.equal(brief, full.slice(0, start) + full.slice(end));
  }
});

test("problems list only busy buildings, unconnected objects and waiting cars", () => {
  const quiet = renderProblems(sample({ buildings: [{ ...sample().buildings[0], pins: 3, overflowTicks: 0 }] }));
  assert.equal(quiet, [
    "tick 42 | week 1 | score 3/100 | tiles 27 | status playing",
    "buildings with over 3 pins or any overflow: none",
    "not connected to a partner of the same color: none",
    "cars waiting over 10 ticks: none",
  ].join("\n"));
  const text = renderProblems(stage2Sample({ motorways: [] }));
  assert.match(text, /inventory: [^]*offer [^]*building 7 at 0,2 green pins 4 /);
  assert.match(text, /same color:\n {2}building 7 at 0,2 green\n {2}house 1 at 0,0 green\n/);
  assert.match(renderProblems(sample({ buildings: [{ ...sample().buildings[0], pins: 0, overflowTicks: 2 }] })), /building 7 .* overflow 2\/300/);
});

test("every event type has a line", () => {
  assert.equal(renderEvent({ tick: 5, type: "houseSpawned", id: 2, pos: p(1, 2), color: "blue" }), "tick 5: new blue house 2 at 1,2");
  assert.equal(renderEvent({ tick: 5, type: "buildingSpawned", id: 2, pos: p(1, 2), color: "red" }), "tick 5: new red building 2 at 1,2");
  assert.equal(renderEvent({ tick: 600, type: "week", week: 2, tilesAdded: 15 }), "tick 600: week 2 started, +15 tiles");
  assert.equal(renderEvent({ tick: 600, type: "week", week: 2, tilesAdded: 0 }), "tick 600: week 2 started, a reward offer is open");
  assert.equal(renderEvent({ tick: 5, type: "overflowStarted", id: 2 }), "tick 5: building 2 started to overflow");
  assert.equal(renderEvent({ tick: 5, type: "gameOver", buildingId: 2 }), "tick 5: GAME LOST, building 2 overflowed");
  assert.equal(renderEvent({ tick: 5, type: "targetReached" }), "tick 5: GAME WON, target reached");
});

test("kinds set the limits, the cap and the brief threshold", () => {
  const cells = [p(3, 0), p(4, 0), p(3, 1), p(4, 1), p(3, 2), p(4, 2)];
  const kinds = (square: number, circle: number, overflowTicks = 0): Observation => stage2Sample({}, {
    cars: [],
    buildings: [
      { id: 7, pos: p(3, 1), color: "green", pins: square, overflowTicks, cells, kind: "square" },
      { id: 8, pos: p(3, 1), color: "blue", pins: circle, overflowTicks, cells, kind: "circle" },
    ],
  });
  const full = renderState(kinds(3, 4));
  assert.match(full, /above 6 pins for a square and above 8 for a circle, loss at 300/);
  assert.match(full, /building 7 square entrance .* pins 3 \(limit 6, cap 10, 3 without a car\) overflow 0\/300 NOT CONNECTED/);
  assert.match(full, /building 8 circle entrance .* pins 4 \(limit 8, cap 12, 4 without a car\)/);
  assert.match(renderProblems(kinds(3, 4)), /squares with over 3 pins, circles with over 4 or any overflow: none\n/);
  assert.match(renderProblems(kinds(4, 5)), /or any overflow:\n {2}building 7 .*\n {2}building 8 .*\nnot connected/);
  assert.match(renderProblems(kinds(0, 0, 1)), /or any overflow:\n {2}building 7 .*\n {2}building 8 /);
  assert.match(renderEvent({ tick: 9, type: "buildingUpgraded", id: 8 }), /^tick 9: building 8 became a circle, pin limit 8, cap 12/);
});

test("tiles-only rewards have no item", () => {
  const text = renderState(stage2Sample({ offer: [{ tiles: 30, item: null, count: 0 }, { tiles: 20, item: "light", count: 2 }] }));
  assert.match(text, / {2}1: 30 tiles\n {2}2: 20 tiles \+ 2 light\n/);
});

test("supply counts pins, cars and free cars per color", () => {
  const obs = stage2Sample({}, {
    houses: [{ id: 1, pos: p(0, 0), color: "green" }, { id: 2, pos: p(5, 2), color: "green" }, { id: 3, pos: p(5, 1), color: "blue" }],
    cars: [
      car({ id: 1, color: "green", status: "toBuilding", targetId: 7, pos: p(1, 0) }),
      car({ id: 2, color: "green" }),
      car({ id: 3, color: "green", houseId: 2 }),
      car({ id: 4, color: "blue", houseId: 3 }),
    ],
  });
  const expected = [
    "supply by color (waiting = pins without a car):",
    "  green: pins waiting 3, cars total 3, cars free 2 (1 in connected houses)",
    "  blue: pins waiting 0, cars total 1, cars free 1 (0 in connected houses)",
  ].join("\n");
  assert.ok(renderState(obs).includes(expected));
  assert.ok(renderProblems(obs).includes(expected));
  assert.doesNotMatch(renderState(sample()), /supply/);
});

test("held up cells show edges, control and the junctions ahead", () => {
  const roads = [0, 1, 2, 3, 4, 5].flatMap((x) => [p(x, 0), p(x, 1)]);
  const edges = [0, 1, 2, 3, 4].map((x) => edge(x, 0, x + 1, 0)).concat([edge(2, 0, 2, 1), edge(1, 0, 1, 1)]);
  const held = (x: number, waiting: number, id: number) => car({ id, status: "toHome", pos: p(x, 0), from: p(x - 1, 0), waiting });
  const obs = stage2Sample({ water: [], bridges: [], motorways: [], controls: [{ at: p(2, 0), item: "light" }] }, {
    roads, edges, buildings: [], houses: [{ id: 1, pos: p(1, 1), color: "red" }],
    cars: [held(1, 30, 1), held(1, 12, 2), held(2, 50, 3), held(3, 10, 4), held(4, 11, 5)],
  });
  const text = renderProblems(obs);
  assert.match(text, new RegExp([
    /junction = 3 or more\):/, / {2}1,0 \(2 edges, no control\): cars 2, longest 30 ticks, junctions ahead: 2,0 \(3 edges, light\)/,
    / {2}2,0 \(3 edges, light\): cars 1, longest 50 ticks, junctions ahead: none/,
    / {2}4,0 \(2 edges, no control\): cars 1, longest 11 ticks, junctions ahead: none/, /cars waiting/,
  ].map((r) => r.source).join("\\n")));
  const many = { ...obs, cars: [0, 1, 2, 3, 4, 5].map((x) => held(x, 20 + x, x)) };
  assert.equal(renderProblems(many).match(/junctions ahead/g)?.length, 5);
});
