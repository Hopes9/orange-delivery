import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createGame } from "../src/core.ts";
import type { Building, Car, Edge, Observation, Point, Stage2State } from "../src/types.ts";
import { crateCell, crates, deliveries, garlandPlaces, MarketMemory, recovering, spillPlaces, UPGRADE_SECONDS, upgradePhase } from "../viewer/detail/markets.ts";
import {
  bridgeSpan, deadEnds, junctionEdges, lampPlaces, lastEntry, layingOrder, pillarPlaces, RoadMemory, stopLines, treeStage, WORN_PASSES,
} from "../viewer/detail/roads.ts";
import { blockBox, key, pinSlots, RoadGraph } from "../viewer/geometry.ts";

const p = (x: number, y: number): Point => ({ x, y });
const stage2 = (more: Partial<Stage2State> = {}): Stage2State => ({
  map: "river", water: [], offer: null, inventory: { bridge: 0, light: 0, roundabout: 0, motorway: 0 }, bridges: [], motorways: [], controls: [], ...more,
});
const state = (more: Partial<Observation> = {}): Observation => ({
  tick: 100, week: 1, score: 0, target: 1000, status: "playing", width: 32, height: 20, tilesLeft: 30,
  roads: [], edges: [], houses: [], buildings: [], cars: [], stage2: stage2(), ...more,
});
/** Roads along paths. Cells in `objects` get links but are no road. */
function net(paths: Point[][], objects: Point[] = []): { roads: Point[]; edges: Edge[] } {
  const roads = new Map<string, Point>(), edges: Edge[] = [], solid = new Set(objects.map(key));
  for (const path of paths) path.forEach((c, i) => {
    if (!solid.has(key(c))) roads.set(key(c), c);
    if (i > 0) edges.push({ a: path[i - 1], b: c });
  });
  return { roads: [...roads.values()], edges };
}
const row = (x1: number, x2: number, y: number): Point[] => Array.from({ length: x2 - x1 + 1 }, (_, i) => p(x1 + i, y));
const truck = (more: Partial<Car> = {}): Car => ({
  id: 1, houseId: 1, color: "red", status: "toBuilding", pos: p(5, 5), from: p(4, 5), progress: 1, waiting: 0, targetId: 9, ...more,
});
const market = (more: Partial<Building> = {}): Building => ({
  id: 9, pos: p(12, 6), color: "red", pins: 2, overflowTicks: 0, kind: "square", cells: [10, 11, 12].flatMap((x) => [p(x, 5), p(x, 6)]), ...more,
});
const at = (time: number) => ({ time, calm: false });

describe("dead ends", () => {
  test("only open ends count, and they point away from the road", () => {
    const house = p(2, 5), roads = net([row(2, 8, 5), [p(8, 5), p(9, 6)]], [house]);
    const ends = deadEnds(state({ ...roads, houses: [{ id: 1, pos: house, color: "red" }] }));
    assert.equal(ends.length, 1);
    assert.deepEqual(ends[0].at, p(9, 6));
    assert.ok(Math.abs(ends[0].away.x - Math.SQRT1_2) < 1e-9 && Math.abs(ends[0].away.y - Math.SQRT1_2) < 1e-9);
  });

  test("the end of a motorway is no dead end, a lone cell is one", () => {
    const obs = state({ ...net([row(2, 4, 5), row(12, 14, 5)]), stage2: stage2({ motorways: [{ id: 1, from: p(4, 5), to: p(12, 5), ticks: 16 }] }) });
    assert.deepEqual(deadEnds(obs).map((e) => key(e.at)), ["2,5", "14,5"]);
    assert.equal(deadEnds(state({ roads: [p(3, 3)] })).length, 1);
  });
});

describe("stop lines", () => {
  const house = p(5, 4), cross = net([row(2, 8, 5), [p(5, 5), house], [p(5, 5), p(5, 6), p(5, 7)]], [house]);
  const houses = [{ id: 1, pos: house, color: "red" as const }];

  test("every approach but the one from a farm gets a line that faces the junction", () => {
    const lines = stopLines(state({ ...cross, houses }));
    assert.equal(lines.length, 3);
    for (const { x, y, dx, dy } of lines) {
      const far = Math.hypot(5 - x, 5 - y);
      assert.ok(far > 0.5 && far < 0.71, `line at ${far}`); // a waiting truck begins at 0.71
      assert.ok(Math.abs((5 - x) / far - dx) < 1e-9 && Math.abs((5 - y) / far - dy) < 1e-9);
    }
  });

  test("no line with a light, a roundabout or only two counted links", () => {
    for (const item of ["light", "roundabout"] as const) {
      assert.equal(stopLines(state({ ...cross, houses, stage2: stage2({ controls: [{ at: p(5, 5), item }] }) })).length, 0);
    }
    assert.equal(stopLines(state({ ...net([row(2, 8, 5), [p(5, 5), house]], [house]), houses })).length, 0);
  });

  test("a motorway end is the third link but gets no line itself", () => {
    const obs = state({ ...net([row(2, 8, 5), row(20, 22, 5)]), stage2: stage2({ motorways: [{ id: 1, from: p(5, 5), to: p(20, 5), ticks: 30 }] }) });
    assert.equal(junctionEdges(obs, new RoadGraph(obs), new Set(), p(5, 5)), 3);
    assert.equal(stopLines(obs).length, 2);
  });
});

describe("pillars", () => {
  const motorways = [{ id: 1, from: p(2, 10), to: p(26, 10), ticks: 48 }];
  const ends = net([row(1, 2, 10), row(26, 27, 10)]);

  test("a pair stands about every 3 cells", () => {
    const feet = pillarPlaces(state({ ...ends, stage2: stage2({ motorways }) }));
    assert.equal(feet.length, 14);
    for (let i = 2; i < feet.length; i += 2) {
      const gap = Math.hypot(feet[i].x - feet[i - 2].x, feet[i].y - feet[i - 2].y);
      assert.ok(gap > 2.4 && gap < 3.8, `gap ${gap}`);
    }
    assert.ok(feet.every((f) => !f.wet));
  });

  test("they miss roads, farms and markets and know water", () => {
    const water = row(16, 19, 8).concat(row(16, 19, 9), row(16, 19, 10));
    const roads = net([row(1, 2, 10), row(26, 27, 10), Array.from({ length: 9 }, (_, i) => p(8, 4 + i)), Array.from({ length: 6 }, (_, i) => p(3 + i, 5 + i))]);
    const building = market({ pos: p(12, 7), cells: [10, 11, 12].flatMap((x) => [p(x, 7), p(x, 8)]) });
    const houses = [p(22, 8), p(22, 9), p(23, 8)].map((pos, id) => ({ id, pos, color: "blue" as const }));
    const feet = pillarPlaces(state({ ...roads, houses, buildings: [building], stage2: stage2({ motorways, water }) }));
    assert.ok(feet.length >= 6);
    const solid = new Set([...houses.map((h) => h.pos), ...building.cells!].map(key)), wet = new Set(water.map(key));
    for (const f of feet) {
      const cell = `${Math.round(f.x)},${Math.round(f.y)}`;
      assert.ok(!solid.has(cell), `pillar on ${cell}`);
      assert.equal(f.wet, wet.has(cell));
      for (const { a, b } of roads.edges) for (let u = 0; u <= 1; u += 0.1) {
        assert.ok(Math.hypot(a.x + (b.x - a.x) * u - f.x, a.y + (b.y - a.y) * u - f.y) > 0.39);
      }
    }
    assert.ok(feet.some((f) => f.wet));
  });
});

describe("bridges", () => {
  test("lamps stand on the banks at both sides, also at a bridge of one cell", () => {
    const vertical = state({ edges: [{ a: p(5, 4), b: p(5, 5) }, { a: p(5, 5), b: p(5, 6) }] });
    const span = bridgeSpan(vertical, { id: 1, cells: [p(5, 5)] });
    assert.equal(span.horizontal, false);
    assert.deepEqual([span.start, span.end], [4.5, 5.5]);
    const lamps = lampPlaces(span);
    assert.equal(new Set(lamps.map(key)).size, 4);
    for (const l of lamps) assert.ok(Math.abs(Math.abs(l.x - 5) - 0.4) < 1e-9 && Math.abs(l.y - 5) > 0.5);
    assert.equal(bridgeSpan(state(), { id: 2, cells: row(3, 6, 2) }).end, 6.5);
  });
});

describe("laying and removing", () => {
  test("a road starts at the end that touches something older", () => {
    const before = state(net([row(8, 10, 5)])), after = state(net([row(8, 10, 5), row(3, 8, 5)]));
    assert.deepEqual([...layingOrder(before, after)], [["7,5", 0], ["6,5", 1], ["5,5", 2], ["4,5", 3], ["3,5", 4]]);
    assert.deepEqual([...layingOrder(before, after, row(3, 8, 5)).keys()], ["3,5", "4,5", "5,5", "6,5", "7,5"]);
    assert.equal(layingOrder(after, after).size, 0);
  });

  test("a ring without an end is laid completely", () => {
    const ring = [p(3, 3), p(4, 3), p(4, 4), p(3, 4), p(3, 3)];
    assert.equal(layingOrder(state(), state(net([ring]))).size, 4);
  });

  test("one cell appears every 40 ms, and at once when calm", () => {
    const memory = new RoadMemory(), before = state(net([row(1, 2, 5)])), after = state(net([row(1, 6, 5)]));
    memory.update(before, at(0));
    memory.update(after, at(10));
    assert.deepEqual([10, 10.05, 10.09, 10.2].map((t) => memory.hidden(t).length), [3, 2, 1, 0]);
    const calm = new RoadMemory();
    calm.update(before, { time: 0, calm: true });
    calm.update(after, { time: 10, calm: true });
    assert.equal(calm.hidden(10).length, 0);
  });

  test("soil stays for 3 seconds and gives way to a new road", () => {
    const memory = new RoadMemory(), long = state(net([row(1, 6, 5)])), short = state(net([row(1, 3, 5)]));
    memory.update(long, at(0));
    memory.update(short, at(1));
    assert.deepEqual(memory.soil[0].cells.map(key), ["4,5", "5,5", "6,5"]);
    assert.equal(memory.soil[0].links.length, 3);
    memory.update(state(net([row(1, 4, 5)])), at(2));
    assert.deepEqual(memory.soil[0].cells.map(key), ["5,5", "6,5"]);
    memory.update({ ...short, tick: 101 }, at(4.1));
    assert.ok(memory.soil.every((s) => s.start > 1));
  });

  test("a seek starts no animation", () => {
    const memory = new RoadMemory();
    memory.update(state(net([row(1, 6, 5)])), at(0));
    memory.update(state({ ...net([row(1, 3, 5), row(1, 3, 7)]), tick: 900 }), at(1));
    assert.equal(memory.laying, null);
    assert.equal(memory.soil.length, 0);
  });
});

describe("wear", () => {
  const roads = net([row(1, 6, 5)]);
  /** `count` trucks drive from cell 3 to cell 4, starting at `tick`. */
  const drive = (memory: RoadMemory, count: number, tick: number, week: number): void => {
    for (let i = 0; i < count; i++) for (const x of [3, 4]) {
      memory.update(state({ ...roads, tick: tick + i * 2 + x - 3, week, cars: [truck({ pos: p(x, 5), from: p(x - 1, 5) })] }), at(0));
    }
  };

  test("ruts appear after more than 20 trucks in a week and stay for one more week", () => {
    const memory = new RoadMemory();
    drive(memory, WORN_PASSES, 100, 1);
    assert.equal(memory.passesAt(p(4, 5)), WORN_PASSES);
    assert.equal(memory.passesAt(p(5, 5)), 0);
    assert.deepEqual(memory.worn(), []);
    const version = memory.version;
    drive(memory, 1, 200, 1);
    assert.ok(memory.worn().includes("4,5"));
    assert.ok(memory.version > version);
    drive(memory, 2, 600, 2);
    assert.ok(memory.worn().includes("4,5"));
    drive(memory, 2, 1200, 3);
    assert.deepEqual(memory.worn(), []);
  });

  test("a standing truck counts once, and a jump back forgets everything", () => {
    const memory = new RoadMemory();
    drive(memory, 1, 100, 1);
    for (let i = 0; i < 40; i++) memory.update(state({ ...roads, tick: 102 + i, cars: [truck({ pos: p(4, 5), from: p(3, 5), waiting: i })] }), at(0));
    assert.equal(memory.passesAt(p(4, 5)), 1);
    memory.update(state({ ...roads, tick: 5 }), at(0));
    assert.equal(memory.passesAt(p(4, 5)), 0);
  });
});

describe("traffic light", () => {
  const light = [{ at: p(5, 5), item: "light" as const }];
  const threeWay = net([row(2, 8, 5), [p(5, 5), p(5, 6)]]), fourWay = net([row(2, 8, 5), [p(5, 4), p(5, 5), p(5, 6)]]);

  test("red lasts 3 ticks with 3 links and 6 ticks with 4, also after the truck has left", () => {
    for (const [roads, gap] of [[threeWay, 3], [fourWay, 6]] as const) {
      const memory = new RoadMemory(), seen: string[] = [];
      for (let i = -1; i < 9; i++) {
        const car = i < 0 ? truck({ pos: p(4, 5), from: p(3, 5), progress: 5 })
          : i < 5 ? truck({ progress: i }) : truck({ pos: p(6, 5), from: p(5, 5), progress: i - 5 });
        memory.update(state({ ...roads, tick: 100 + i, cars: [car], stage2: stage2({ controls: light }) }), at(0));
        seen.push(memory.lamp(p(5, 5), 100 + i));
      }
      assert.deepEqual(seen, ["green", ...Array.from({ length: 9 }, (_, i) => (i < gap ? "red" : "green"))]);
    }
  });

  test("a farm does not make the light slower", () => {
    const memory = new RoadMemory(), house = p(5, 4), roads = net([row(2, 8, 5), [house, p(5, 5), p(5, 6)]], [house]);
    memory.update(state({ ...roads, houses: [{ id: 1, pos: house, color: "red" }], cars: [truck({ progress: 0 })], stage2: stage2({ controls: light }) }), at(0));
    assert.deepEqual([100, 102, 103].map((t) => memory.lamp(p(5, 5), t)), ["red", "red", "green"]);
  });

  test("the entry tick found from one observation is the one of the core", () => {
    // Trucks meet at the crossing, wait there and leave again. Every tick is compared with the entries seen so far.
    const game = createGame({ seed: 3, width: 24, height: 16, target: 100 });
    const start = game.observe(), from = start.houses[0].pos, to = start.buildings[0].pos;
    const objects = new Set([key(from), key(to)]), came = new Map<string, Point | null>([[key(from), null]]);
    for (const queue = [from]; queue.length > 0;) {
      const c = queue.shift()!;
      for (const [dx, dy] of [[0, 1], [1, 0], [-1, 0], [0, -1]]) {
        const n = p(c.x + dx, c.y + dy);
        if (n.x < 0 || n.y < 0 || n.x >= 24 || n.y >= 16 || came.has(key(n)) || (objects.has(key(c)) && c !== from)) continue;
        came.set(key(n), c);
        queue.push(n);
      }
    }
    const path: Point[] = [];
    for (let c: Point | null = to; c; c = came.get(key(c)) ?? null) path.unshift(c);
    assert.equal(game.apply({ type: "build", path }).ok, true);
    const entered = new Map<string, number>();
    let last = game.observe(), checked = 0;
    for (let i = 0; i < 1200 && last.status === "playing"; i++) {
      game.apply({ type: "step", ticks: 1 });
      const obs = game.observe();
      for (const c of obs.cars) {
        const old = last.cars.find((o) => o.id === c.id)!;
        if (c.from && key(old.pos) !== key(c.pos)) entered.set(key(c.pos), obs.tick);
      }
      for (const cell of obs.roads) {
        const tick = lastEntry(obs, cell);
        if (tick === null) continue;
        assert.equal(tick, entered.get(key(cell)), `cell ${key(cell)} at tick ${obs.tick}`);
        checked++;
      }
      last = obs;
    }
    assert.ok(checked > 100, `${checked} checks`);
  });

  test("waiting does not change the entry tick", () => {
    assert.equal(lastEntry(state({ cars: [truck({ progress: 5, waiting: 1 })] }), p(5, 5)), 95);
    assert.equal(lastEntry(state({ cars: [truck({ progress: 5, waiting: 4 })] }), p(5, 5)), 92);
    assert.equal(lastEntry(state({ cars: [truck({ motorway: { id: 1, to: p(9, 9) } })] }), p(5, 5)), null);
  });
});

test("the tree of a roundabout grows by weeks from its first tick", () => {
  assert.deepEqual([0, 599, 600, 1199, 1200, 9000].map(treeStage), [0, 0, 1, 1, 2, 2]);
  const memory = new RoadMemory(), controls = [{ at: p(5, 5), item: "roundabout" as const }];
  memory.update(state({ tick: 300, stage2: stage2({ controls }) }), at(0));
  memory.update(state({ tick: 1000, stage2: stage2({ controls }) }), at(0));
  assert.equal(memory.ringAge(p(5, 5), 1000), 700);
  memory.update(state({ tick: 1001 }), at(0));
  memory.update(state({ tick: 1010, stage2: stage2({ controls }) }), at(0));
  assert.equal(memory.ringAge(p(5, 5), 1010), 0);
});

describe("markets", () => {
  test("a delivery is a truck that turns home at its market", () => {
    const arrive = (status: Car["status"], targetId: number | null): Observation => state({ cars: [truck({ status, targetId })] });
    assert.deepEqual(deliveries(arrive("toBuilding", 9), arrive("toHome", null)), [9]);
    assert.deepEqual(deliveries(arrive("toBuilding", 9), arrive("home", null)), []); // its road was removed
    assert.deepEqual(deliveries(arrive("toHome", null), arrive("toHome", null)), []);
  });

  test("crates: one for every 10 deliveries, the fourth replaces the first", () => {
    assert.deepEqual([9, 10, 29, 30, 40, 50, 60, 70].map(crates), [[], [1], [1, 2], [1, 2, 3], [4, 2, 3], [4, 5, 3], [4, 5, 6], [7, 5, 6]]);
  });

  test("crates stand on the free parking cell for every entrance", () => {
    for (const [pos, free] of [[p(12, 6), p(12, 5)], [p(10, 5), p(10, 6)]]) assert.deepEqual(crateCell(market({ pos })), free);
    const tall = [5, 6, 7].flatMap((y) => [p(3, y), p(4, y)]);
    assert.deepEqual(crateCell(market({ pos: p(3, 7), cells: tall })), p(4, 7));
    assert.equal(crateCell(market({ cells: undefined })), null);
  });

  test("only juice works count bottles, from the upgrade on", () => {
    const memory = new MarketMemory();
    let tick = 100;
    const deliver = (kind: "square" | "circle"): void => {
      for (const status of ["toBuilding", "toHome"] as const) {
        memory.update(state({ tick: tick++, buildings: [market({ kind })], cars: [truck({ status, targetId: status === "toHome" ? null : 9 })] }), at(tick));
      }
      memory.land(9, tick);
    };
    memory.update(state({ tick: 99, buildings: [market()] }), at(99));
    deliver("square");
    assert.equal(memory.juice.get(9), undefined);
    assert.equal(memory.served.get(9)!.length, 1);
    deliver("circle");
    memory.update(state({ tick: tick++, buildings: [market({ kind: "circle" })], cars: [truck({ status: "toBuilding", targetId: 9 })] }), at(tick));
    memory.update(state({ tick: tick++, buildings: [market({ kind: "circle" })], cars: [truck({ status: "toHome", targetId: null })] }), at(tick));
    assert.equal(memory.juice.get(9), 1, "the orange is still on the truck");
    memory.land(9, tick);
    assert.equal(memory.juice.get(9), 2);
    memory.update(state({ tick: tick++, buildings: [market({ kind: "circle" })], cars: [truck({ status: "toBuilding", targetId: 9 })] }), at(tick));
    memory.update(state({ tick: tick += 8, buildings: [market({ kind: "circle" })], cars: [truck({ status: "toHome", targetId: null })] }), at(tick));
    assert.equal(memory.juice.get(9), 3, "no landing is shown over a gap of ticks");
    assert.equal(memory.upgraded.size, 1);
    memory.update(state({ tick: 1, buildings: [market()] }), at(300));
    assert.equal(memory.juice.size + memory.upgraded.size + memory.served.size, 0);
  });

  test("new markets open, known ones do not, and an awning moves once per trip", () => {
    const memory = new MarketMemory(), known = market({ id: 1 });
    memory.update(state({ buildings: [known] }), at(0));
    const step = (tick: number, x: number): void => memory.update(state({ tick, buildings: [known, market()], cars: [truck({ pos: p(x, 6), from: p(x + 1, 6) })] }), at(tick));
    step(101, 15);
    assert.deepEqual([...memory.opened], [[9, 101]]);
    assert.equal(memory.swayed.size, 0);
    step(102, 13);
    step(103, 13);
    assert.deepEqual([...memory.swayed], [[9, 102]]);
  });

  test("the leaf shows only while the overflow falls", () => {
    assert.equal(recovering(market({ pins: 6, overflowTicks: 10 })), true);
    assert.equal(recovering(market({ pins: 7, overflowTicks: 10 })), false);
    assert.equal(recovering(market({ kind: "circle", pins: 8, overflowTicks: 10 })), true);
    assert.equal(recovering(market({ pins: 2, overflowTicks: 0 })), false);
  });

  test("the upgrade folds, rounds and opens 8 segments in this order", () => {
    assert.deepEqual(upgradePhase(0), { fold: 0, round: 0, segments: 0 });
    assert.equal(upgradePhase(0.44).round, 0);
    assert.equal(upgradePhase(0.69).segments, 0);
    assert.equal(Math.round(upgradePhase(UPGRADE_SECONDS).segments * 1e6), 8e6);
  });

  test("lost fruit: one per order, on the board, outside the ring", () => {
    const lost = market({ pins: 10, overflowTicks: 300 }), block = blockBox(lost), places = spillPlaces(lost, 32, 20);
    assert.equal(places.length, 10);
    for (const { x, y } of places) assert.ok(Math.hypot(x - block.x - block.w / 2, y - block.y - block.h / 2) > 1.6);
    for (const { x, y } of spillPlaces(market({ pos: p(1, 1), pins: 10, cells: [1, 2, 3].flatMap((x) => [p(x, 1), p(x, 2)]) }), 32, 20)) assert.ok(x >= -0.35 && y >= -0.35);
    assert.deepEqual(places, spillPlaces(lost, 32, 20));
  });

  test("garland lights touch neither the orders nor the sign", () => {
    for (const b of [market(), market({ cells: [5, 6, 7].flatMap((y) => [p(3, y), p(4, y)]), pos: p(3, 7) }), market({ cells: undefined })]) {
      const slots = pinSlots(b, b.cells ? 0.13 : 0.08), lights = garlandPlaces(b);
      assert.equal(lights.length, 6);
      for (const l of lights) {
        assert.ok(Math.hypot(l.x - slots.mark.x, l.y - slots.mark.y) > slots.r * 1.5);
        for (const pin of slots.pins) assert.ok(Math.hypot(l.x - pin.x, l.y - pin.y) > slots.r * 1.12 + 0.034);
      }
    }
  });
});
