import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { waterOf } from "../src/core/maps.ts";
import type { Car, House, MapName, Observation, Point } from "../src/types.ts";
import { key } from "../viewer/geometry.ts";
import { treeCells, treesAt } from "../viewer/terrain.ts";
import {
  BIRD_DISTANCE, birdCells, boatPlace, diveAt, driftAt, driftPath, fieldCells, fieldLook, fieldsOf, flowersOf, flowOf, groundKey, inField, Nature,
  reedPlaces, RoadUse, sandbarPlace, scarecrowPlace, Shore, snailAt, trailOf,
} from "../viewer/detail/nature.ts";
import type { Env } from "../viewer/detail/nature.ts";
import {
  beamLook, CLOUD_WIDTH, cloudAt, darkness, daylight, fogAt, gustAt, gustFront, layoutKey, puddleAt, puddleCells, rainAt, shadowOffset, shadowStep, Weather,
} from "../viewer/detail/weather.ts";

const MAPS: MapName[] = ["river", "delta", "lake"];
const WIDTH = 32, HEIGHT = 20;

function board(map: MapName, roads: Point[] = [], more: Partial<Observation> = {}): Observation {
  const edges = roads.flatMap((a, i) => roads.slice(i + 1).filter((b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1).map((b) => ({ a, b })));
  return {
    tick: 0, week: 1, score: 0, target: 1000, status: "playing", width: WIDTH, height: HEIGHT, tilesLeft: 30,
    roads, edges, houses: [], buildings: [], cars: [],
    stage2: { map, water: waterOf(map), offer: null, inventory: { bridge: 0, light: 0, roundabout: 0, motorway: 0 }, bridges: [], motorways: [], controls: [] },
    ...more,
  };
}
const env = (tick: number, calm = false): Env =>
  ({ time: tick / 10, tick, week: Math.floor(tick / 600) + 1, weekPart: (tick % 600) / 600, calm, view: { x: -1, y: -1, w: 34, h: 22 } });
const line = (y: number, from = 0, to = WIDTH - 1): Point[] => Array.from({ length: to - from + 1 }, (_, i) => ({ x: from + i, y }));
const farm = (x: number, y: number, id = 1): House => ({ id, pos: { x, y }, color: "red" });
const shores = new Map(MAPS.map((m) => [m, new Shore(board(m))]));
const parts = Array.from({ length: 601 }, (_, i) => i / 600);

describe("weather schedule", () => {
  test("the tint stays within 8%, goes from cool to warm and has no jumps", () => {
    assert.ok(daylight(0).b > daylight(0).r && daylight(1).r > daylight(1).b);
    assert.equal(daylight(0.5).a, 0);
    parts.forEach((p, i) => {
      assert.ok(daylight(p).a >= 0 && daylight(p).a <= 0.0801);
      if (i > 0) assert.ok(Math.abs(daylight(p).a - daylight(parts[i - 1]).a) < 0.002, `${p}`);
    });
  });

  test("beams are a third longer in the evening and nearly invisible by day", () => {
    const day = beamLook(0.4), evening = beamLook(0.95);
    assert.ok(Math.abs((evening.end - 0.33) / (day.end - 0.33) - 4 / 3) < 1e-9);
    assert.ok(day.alpha < 0.08 && evening.alpha > 0.5);
    for (const p of parts) assert.ok(darkness(p) >= 0 && darkness(p) <= 1);
  });

  test("shadows turn from left to right in 4 steps a week, calm ones stand still", () => {
    const steps = parts.map((p) => shadowStep({ weekPart: p, calm: false }));
    assert.equal(steps.filter((s, i) => i > 0 && s !== steps[i - 1]).length, 3); // the 4th change is the new week
    for (let i = 1; i < 4; i++) assert.ok(shadowOffset(i).x > shadowOffset(i - 1).x);
    for (let i = 0; i < 4; i++) assert.ok(Math.hypot(shadowOffset(i).x, shadowOffset(i).y) > 0.85 && Math.hypot(shadowOffset(i).x, shadowOffset(i).y) < 1.3);
    assert.equal(new Set(parts.map((p) => shadowStep({ weekPart: p, calm: true }))).size, 1);
  });

  test("the cached ground changes 4 times a week", () => {
    const keys = Array.from({ length: 2400 }, (_, tick) => groundKey(env(tick)));
    assert.equal(keys.filter((k, i) => i > 0 && k !== keys[i - 1]).length, 15); // 4 weeks, the first key is no change
  });

  test("a cloud crosses the whole map every 30 seconds", () => {
    for (const map of MAPS) for (let round = 0; round < 4; round++) {
      const start = cloudAt(map, round * 30, WIDTH, HEIGHT)!;
      assert.ok(start.x <= -CLOUD_WIDTH / 2 - 0.5);
      let last = start, gone = false;
      for (let t = 0.1; t < 30; t += 0.1) {
        const at = cloudAt(map, round * 30 + t, WIDTH, HEIGHT);
        if (!at) { gone = true; continue; }
        assert.ok(!gone && at.x > last.x && at.y > -1 && at.y < HEIGHT + 1);
        last = at;
      }
      assert.ok(gone && last.x >= WIDTH + CLOUD_WIDTH / 2);
    }
  });

  test("it rains for 10 seconds in every fourth week, puddles dry 15 seconds later", () => {
    for (let week = 1; week <= 12; week++) {
      const rain = parts.filter((p) => rainAt(week, p) > 0), wet = parts.filter((p) => puddleAt(week, p) > 0);
      if (week % 4 !== 0) { assert.equal(rain.length + wet.length, 0); continue; }
      assert.ok(Math.abs(rain.length - 100) <= 2);
      assert.ok(Math.abs(wet.at(-1)! - rain.at(-1)! - 0.25) < 0.005);
      assert.ok(wet.at(-1)! < 1);
    }
  });

  test("fog is gone after 8 seconds, the gust crosses the map once a week", () => {
    assert.ok(fogAt(0.02) > 0.9);
    assert.equal(fogAt(8 / 60), 0);
    const fronts = parts.map((p) => gustFront(p, WIDTH)).filter((f) => f !== null);
    assert.ok(fronts[0] < -3 && fronts.at(-1)! > WIDTH + 3);
    for (let i = 1; i < fronts.length; i++) assert.ok(fronts[i] > fronts[i - 1]);
    assert.ok(gustAt(5, 5) === 1 && gustAt(5, 11) < 0.01);
  });
});

describe("puddles", () => {
  const cross = [...line(3, 2, 6), { x: 4, y: 2 }, { x: 4, y: 4 }];
  test("lie on junctions only, without roundabouts, farms and markets", () => {
    const obs = board("river", cross);
    assert.deepEqual(puddleCells(obs), [{ x: 4, y: 3 }]);
    obs.stage2!.controls.push({ at: { x: 4, y: 3 }, item: "light" });
    assert.equal(puddleCells(obs).length, 1);
    obs.stage2!.controls[0].item = "roundabout";
    assert.equal(puddleCells(obs).length, 0);
    assert.equal(puddleCells(board("river", cross, { houses: [farm(4, 3)] })).length, 0);
  });

  test("a truck leaves marks behind a puddle and they dry in 3 seconds", () => {
    const obs = board("river", cross), weather = new Weather(), wet = 3 * 600 + 330;
    const drive = (from: number): void => { for (let i = 0; i <= 20; i++) weather.update(obs, env(from + i), [{ x: 3 + i * 0.1, y: 3.1, angle: 0 }]); };
    drive(100);
    assert.equal(weather.trackCount, 0, "dry week");
    drive(wet);
    assert.ok(weather.trackCount >= 5 && weather.trackCount <= 9, `${weather.trackCount}`);
    weather.update(obs, env(wet + 60), []);
    assert.equal(weather.trackCount, 0);
  });

  test("the layout key changes with roads and controls, and not with time", () => {
    const obs = board("river", cross), before = layoutKey(obs);
    assert.equal(layoutKey({ ...obs, tick: 50, week: 2 }), before);
    assert.notEqual(layoutKey(board("river", [...cross.slice(1), { x: 7, y: 3 }])), before);
    obs.stage2!.controls.push({ at: { x: 4, y: 3 }, item: "light" });
    assert.notEqual(layoutKey(obs), before);
  });
});

describe("fields", () => {
  test("go from green to gold to brown", () => {
    const [r1, g1] = fieldLook(1, false).field, [r6, g6, b6] = fieldLook(6, false).field, [r10, g10, b10] = fieldLook(10, false).field;
    assert.ok(g1 > r1 && r6 > g6 && g6 > b6 * 2 && r10 > g10 && g10 > b10 && r10 < r6 && g10 < g6);
    assert.deepEqual(fieldLook(14, true), fieldLook(10, true));
  });

  test("trails lead from a farm into a field with young trees, over land without lots", () => {
    for (const map of MAPS) {
      let count = 0;
      const water = new Set(waterOf(map).map(key));
      for (let y = 1; y < HEIGHT; y += 3) for (let x = 1; x < WIDTH; x += 3) {
        if (water.has(`${x},${y}`)) continue;
        const obs = board(map, [], { houses: [farm(x, y), farm(x + 2, y, 2)] }), trail = trailOf(obs, obs.houses[0]);
        if (!trail) continue;
        count++;
        assert.ok(fieldsOf(map, WIDTH, HEIGHT).some((f) => f.grove && inField(f, trail.to, 0.39)));
        for (let t = 0; t <= 1; t += 0.02) {
          const at = (axis: "x" | "y"): number => Math.round((1 - t) ** 2 * trail.from[axis] + 2 * t * (1 - t) * trail.bend[axis] + t * t * trail.to[axis]);
          assert.ok(!water.has(`${at("x")},${at("y")}`) && !(at("x") === x + 2 && at("y") === y), `${map} ${x},${y}`);
        }
      }
      assert.ok(count >= 5, `${map}: ${count} trails`);
    }
  });

  test("flowers grow within 2 cells of a farm on free land", () => {
    const roads = line(5, 3, 8), obs = board("river", roads, { houses: [farm(5, 6)] }), flowers = flowersOf(obs);
    assert.ok(flowers.length > 3);
    for (const p of flowers) {
      const cell = { x: Math.round(p.x), y: Math.round(p.y) };
      assert.ok(Math.hypot(cell.x - 5, cell.y - 6) <= 2 && !roads.some((r) => key(r) === key(cell)) && key(cell) !== "5,6");
    }
  });
});

describe("water", () => {
  test("rivers flow down, a lake stands", () => {
    for (const map of MAPS) {
      const water = waterOf(map), flow = flowOf(water, HEIGHT);
      let still = 0;
      for (const p of water) {
        const f = flow.get(key(p))!;
        if (f.x === 0 && f.y === 0) { still++; continue; }
        assert.ok(f.y > 0.4 && Math.abs(Math.hypot(f.x, f.y) - 1) < 1e-9, `${map} ${key(p)}`);
      }
      assert.equal(still > 0, map === "lake");
    }
    const delta = flowOf(waterOf("delta"), HEIGHT);
    assert.ok(delta.get("13,7")!.x < 0 && delta.get("20,7")!.x > 0); // the two arms part
  });

  test("the orange stays in the water and leaves the map at the bottom", () => {
    for (const map of MAPS) for (const pick of [0, 1]) {
      const path = driftPath(waterOf(map), HEIGHT, pick), shore = shores.get(map)!;
      assert.ok(path.at(-1)!.y > HEIGHT + 5);
      path.forEach((p, i) => {
        if (i > 0) assert.ok(Math.hypot(p.x - path[i - 1].x, p.y - path[i - 1].y) < 0.26);
        if (p.y > -1 && p.y < HEIGHT) assert.ok(shore.depth(p) > 0.2, `${map} ${p.x},${p.y}: ${shore.depth(p)}`);
      });
    }
    const [a, b] = [0, 1].map((pick) => driftPath(waterOf("delta"), HEIGHT, pick).find((p) => p.y > 15)!.x);
    assert.ok(Math.abs(a - b) > 10); // every arm gets its orange
  });

  test("one orange every 40 seconds, hidden below a bridge", () => {
    const paths = [driftPath(waterOf("river"), HEIGHT, 0)];
    assert.ok(driftAt(paths, 1) && driftAt(paths, 36) && !driftAt(paths, 39) && driftAt(paths, 41));
    assert.equal(driftAt([], 1), null);
    assert.equal(diveAt({ x: 5, y: 5.3 }, [{ x: 5, y: 5 }]), 1);
    assert.equal(diveAt({ x: 5, y: 6 }, [{ x: 5, y: 5 }]), 0);
  });

  test("reeds stand on the shore in groups of 3 or 5, away from roads", () => {
    for (const map of MAPS) {
      const shore = shores.get(map)!, roads = line(9), free = reedPlaces(board(map), shore), reeds = reedPlaces(board(map, roads), shore);
      assert.ok(free.length >= 8 && reeds.length < free.length, `${map} ${free.length} ${reeds.length}`);
      for (const r of reeds) {
        assert.ok(r.stems === 3 || r.stems === 5);
        assert.ok(Math.abs(shore.depth(r)) < 0.02);
        assert.ok(roads.every((p) => Math.hypot(p.x - r.x, p.y - r.y) >= 1.3));
        assert.ok(free.some((f) => f.x === r.x && f.y === r.y), "a road moves no group");
      }
    }
  });

  test("the boat is moored at the lake only and gives way to roads", () => {
    for (const map of ["river", "delta"] as const) assert.equal(boatPlace(board(map), shores.get(map)!), null);
    const shore = shores.get("lake")!, boat = boatPlace(board("lake"), shore)!;
    assert.ok(shore.depth(boat) >= 0.34 && shore.depth(boat.peg) < 0);
    const cell = { x: Math.round(boat.x), y: Math.round(boat.y) }, moved = boatPlace(board("lake", [cell]), shore)!;
    assert.ok(Math.hypot(moved.x - cell.x, moved.y - cell.y) >= 1.4);
    assert.equal(boatPlace(board("lake", waterOf("lake")), shore), null);
  });

  test("the sandbar is at the fork of the delta, in the water, and leaves when a road comes", () => {
    assert.equal(sandbarPlace(board("river")), null);
    assert.equal(sandbarPlace(board("lake")), null);
    const at = sandbarPlace(board("delta"))!;
    assert.ok(shores.get("delta")!.depth(at) > 0.2, `${shores.get("delta")!.depth(at)}`);
    assert.equal(sandbarPlace(board("delta", line(5))), null);
  });
});

describe("animals and the scarecrow", () => {
  const cellsOf = (obs: Observation) => fieldCells(obs, fieldsOf(obs.stage2!.map, WIDTH, HEIGHT));

  test("three birds stand on free land 2 cells from roads, farms and lots", () => {
    for (const map of MAPS) {
      const obs = board(map, line(4), { houses: [farm(6, 12)] }), cells = cellsOf(obs), flock = birdCells(obs, cells, null, null)!;
      assert.equal(new Set(flock.cells.map(key)).size, 3);
      const free = new Set(treeCells(obs).map(key));
      for (const c of flock.cells) {
        assert.ok(free.has(key(c)) && treesAt(map, c).length === 0);
        for (const p of [...obs.roads, { x: 6, y: 12 }]) assert.ok(Math.hypot(p.x - c.x, p.y - c.y) >= BIRD_DISTANCE);
      }
      assert.notEqual(birdCells(obs, cells, null, flock.field)?.field, flock.field);
    }
  });

  test("a road near the birds makes them fly, a far road does not", () => {
    for (const map of MAPS) {
      const obs = board(map), cells = cellsOf(obs), scare = scarecrowPlace(cells)!, flock = birdCells(obs, cells, null, scare.field.index)!;
      const nature = new Nature();
      nature.update(obs, env(0), 0);
      assert.equal(nature.busy, false);
      const away = treeCells(obs).find((c) => treesAt(map, c).length === 0 && flock.cells.every((b) => Math.hypot(b.x - c.x, b.y - c.y) > 4))!;
      nature.update(board(map, [away]), env(0), 1);
      assert.equal(nature.busy, false, map);
      const near = { x: flock.cells[0].x, y: flock.cells[0].y };
      nature.update(board(map, [away, near]), env(0), 2);
      assert.equal(nature.busy, true, map);
      nature.update(board(map, [away, near]), env(0), 9);
      assert.equal(nature.busy, false, map);
    }
  });

  test("a road over a bush tears leaves for a second, also on pause", () => {
    const obs = board("river"), bush = treeCells(obs).find((c) => treesAt("river", c).length > 0)!;
    const nature = new Nature();
    nature.update(obs, env(0, true), 0);
    nature.update(board("river", [bush]), env(0, true), 5);
    assert.equal(nature.busy, true);
    nature.update(board("river", [bush]), env(0, true), 6.2);
    assert.equal(nature.busy, false);
    const jump = new Nature(); // a jump of the replay shows no leaves
    jump.update(obs, env(0, true), 0);
    jump.update({ ...board("river", [bush]), tick: 500 }, env(500, true), 1);
    assert.equal(jump.busy, false);
  });

  test("the scarecrow stands free, moves only when its cell is taken, and answers a click", () => {
    for (const map of MAPS) {
      const { cell } = scarecrowPlace(cellsOf(board(map)))!;
      const other = treeCells(board(map)).find((c) => Math.hypot(c.x - cell.x, c.y - cell.y) > 3)!;
      assert.deepEqual(scarecrowPlace(cellsOf(board(map, [other])))!.cell, cell);
      assert.notDeepEqual(scarecrowPlace(cellsOf(board(map, [cell])))!.cell, cell);
      const nature = new Nature();
      assert.equal(nature.hitsScarecrow(cell), false, "before the first update");
      nature.update(board(map), env(0), 0);
      assert.ok(nature.hitsScarecrow({ x: cell.x + 0.2, y: cell.y - 0.3 }) && !nature.hitsScarecrow({ x: cell.x + 0.6, y: cell.y }));
      nature.greet(10);
      assert.equal(nature.busy, true);
      nature.update(board(map), env(0), 12);
      assert.equal(nature.busy, false);
    }
  });
});

describe("snail", () => {
  const roads = line(3, 2, 9);
  const car = (x: number): Car => ({ id: 1, houseId: 1, color: "red", status: "toHome", pos: { x, y: 3 }, from: { x: x + 1, y: 3 }, progress: 0, waiting: 0, targetId: null });

  test("comes to a road that was empty for 3 weeks", () => {
    const use = new RoadUse();
    let found = -1;
    for (let tick = 0; tick <= 1900 && found < 0; tick += 5) {
      const obs = board("river", roads, { tick, cars: [car(2 + tick / 5 % 3)] }); // drives on x 2 to 5
      use.note(obs);
      const edge = use.quiet(obs);
      if (edge) { found = tick; assert.ok(edge.a.x > 5 && edge.b.x > 5); }
    }
    assert.equal(found, 1800);
  });

  test("a jump counts as use, a new road starts from zero", () => {
    const use = new RoadUse();
    for (const tick of [0, 5000]) use.note(board("river", roads, { tick }));
    assert.equal(use.quiet(board("river", roads, { tick: 5000 })), null);
    for (let tick = 5050; tick <= 6500; tick += 50) use.note(board("river", roads.slice(0, 4), { tick }));
    for (let tick = 6550; tick <= 6800; tick += 50) use.note(board("river", roads, { tick }));
    assert.ok(use.quiet(board("river", roads, { tick: 6800 }))!.b.x <= 5);
  });

  test("crawls along the link and back, calm it sits", () => {
    const edge = { a: { x: 3, y: 3 }, b: { x: 4, y: 3 } };
    for (let t = 0; t < 120; t++) { const p = snailAt(edge, t, false); assert.ok(p.x >= 3 && p.x <= 4 && Math.abs(p.y - 3) < 0.2); }
    assert.ok(snailAt(edge, 5, false).x < snailAt(edge, 20, false).x && snailAt(edge, 35, false).x > snailAt(edge, 50, false).x);
    assert.deepEqual(snailAt(edge, 5, true), snailAt(edge, 50, true));
  });
});
