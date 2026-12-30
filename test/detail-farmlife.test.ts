import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Car, Color, House, Observation, Point } from "../src/types.ts";
import { drawCabDetails, drawLoad, drawPennants, isGolden, loadKind, nextSlide, Routes, TruckMemory, turnSide } from "../viewer/detail/trucks.ts";
import type { Env, TruckLook } from "../viewer/detail/trucks.ts";
import {
  BUILD_TICKS, buildStage, doorOpening, drawFarmLife, drawFarms, drawNewFarms, fallenCount, FarmMemory, farmGroups, farmerAt, FRUIT_COUNT, fruitCount, fruitSizes, hasHive, hasVane, roofKind,
} from "../viewer/detail/farms.ts";
import { configFor, key, Player } from "./core-fixtures/player.ts";

const pt = (x: number, y: number): Point => ({ x, y });
const farm = (id: number, x: number, y: number, color: Color = "red"): House => ({ id, pos: pt(x, y), color });
const car = (over: Partial<Car> = {}): Car =>
  ({ id: 1, houseId: 1, color: "red", status: "home", pos: pt(1, 1), from: null, progress: 0, waiting: 0, targetId: null, motorway: null, ...over });
const obs = (over: Partial<Observation> = {}): Observation =>
  ({ tick: 0, week: 1, score: 0, target: 1000, status: "playing", width: 32, height: 20, tilesLeft: 0, roads: [], edges: [], houses: [], buildings: [], cars: [], ...over });
const env = (over: Partial<Env> = {}): Env =>
  ({ time: 0, tick: 0, week: 1, weekPart: 0, calm: false, view: { x: -1, y: -1, w: 34, h: 22 }, ...over });
const LOOK: TruckLook = { slide: 0, signal: 0, blink: false, flash: 0, golden: false };

/** Records every call and property. `depth` must be 0 at the end. */
function recorder(): { ctx: CanvasRenderingContext2D; log: string[]; depth: () => number } {
  const log: string[] = [];
  let depth = 0;
  const ctx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
    get: (target, name: string) => {
      if (name === "globalAlpha") return target[name];
      return (...args: unknown[]) => {
        if (name === "save") depth++;
        if (name === "restore") depth--;
        log.push(`${name}(${args.join()})`);
        if (name === "getTransform") return { a: 40, b: 0 };
        if (name === "createLinearGradient") return { addColorStop() {} };
        return undefined;
      };
    },
    set: (target, name: string, value) => { target[name] = value; log.push(`${name}=${value}`); return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, log, depth: () => depth };
}
const drawn = (paint: (ctx: CanvasRenderingContext2D) => void): string[] => {
  const { ctx, log, depth } = recorder();
  paint(ctx);
  assert.equal(depth(), 0, "every save has its restore");
  return log;
};

describe("trucks", () => {
  test("the load depends only on the id and the two trucks of a farm differ", () => {
    assert.deepEqual([1, 2, 3, 4].map(loadKind), ["crates", "baskets", "loose", "crates"]);
    for (let id = 1; id < 40; id++) assert.notEqual(loadKind(id), loadKind(id + 1));
  });

  test("a golden orange comes about once in 500 trips and always on the same trips", () => {
    const trips = Array.from({ length: 100_000 }, (_, i) => i + 1).filter(isGolden);
    assert.ok(trips.length > 140 && trips.length < 260, String(trips.length));
    assert.ok(trips.every(isGolden));
  });

  test("turn side", () => {
    const via = pt(5, 5);
    assert.equal(turnSide(pt(4, 5), via, pt(6, 5)), 0);
    assert.equal(turnSide(pt(4, 5), via, pt(5, 6)), 1, "y grows down, so south is right of east");
    assert.equal(turnSide(pt(4, 5), via, pt(5, 4)), -1);
    assert.equal(turnSide(pt(4, 5), via, pt(6, 6)), 1);
    assert.equal(turnSide(pt(5, 6), via, pt(4, 5)), -1, "north to west");
    assert.equal(turnSide(pt(4, 5), via, pt(4, 5)), -1, "a full turn");
  });

  test("the indicator starts one cell before the junction and ends behind it", () => {
    const line = [pt(1, 5), pt(2, 5), pt(3, 5), pt(4, 5), pt(5, 5), pt(6, 5)], south = [pt(4, 5), pt(4, 6), pt(4, 7), pt(4, 8)];
    const edges = [line, south].flatMap((path) => path.slice(1).map((b, i) => ({ a: path[i], b })));
    const map = obs({ edges, houses: [farm(1, 1, 5)], buildings: [{ id: 2, pos: pt(4, 8), color: "red", pins: 1, overflowTicks: 0 }] });
    const routes = new Routes(map);
    const at = (x: number, y: number, from: Point | null): Car => car({ status: "toBuilding", targetId: 2, pos: pt(x, y), from });
    assert.equal(routes.isJunction(pt(4, 5)), true);
    assert.equal(routes.signal(at(2, 5, pt(1, 5))), 0);
    assert.equal(routes.signal(at(3, 5, pt(2, 5))), 1);
    assert.equal(routes.signal(at(4, 5, pt(3, 5))), 1);
    assert.equal(routes.signal(at(4, 6, pt(4, 5))), 0);
    assert.equal(routes.signal({ ...at(4, 6, pt(4, 7)), status: "toHome", targetId: null }), -1, "left on the way home");
    assert.equal(routes.signal(car()), 0);
  });

  test("the predicted next cell is the one the core takes", () => {
    const p = new Player(configFor("river", 5));
    p.play((o) => o.tick >= 3050);
    let before = p.game.observe(), checked = 0, wrong = 0;
    for (let i = 0; i < 250 && before.status === "playing" && !before.stage2!.offer; i++) {
      const routes = new Routes(before);
      p.do({ type: "step", ticks: 1 });
      const now = p.game.observe();
      for (const c of before.cars) {
        const next = now.cars.find((n) => n.id === c.id)!;
        if (c.status === "home" || next.status === "home" || key(c.pos) === key(next.pos)) continue;
        const goal = c.status === "toBuilding" ? before.buildings.find((b) => b.id === c.targetId)! : before.houses.find((h) => h.id === c.houseId)!;
        checked++;
        if (key(routes.next(c.pos, goal.pos)!) !== key(next.pos)) wrong++;
      }
      before = now;
    }
    assert.ok(checked > 200, String(checked));
    assert.equal(wrong, 0);
  });

  test("the load slides to the cab when the truck brakes and to the tailgate when it starts", () => {
    let slide = 0;
    for (let i = 0; i < 3; i++) slide = nextSlide(slide, -1 / 3);
    assert.ok(slide > 0.6 && slide <= 1);
    for (let i = 0; i < 12; i++) slide = nextSlide(slide, 0);
    assert.equal(slide, 0);
    for (let i = 0; i < 3; i++) slide = nextSlide(slide, 1 / 3);
    assert.ok(slide < -0.6 && slide >= -1);
  });

  test("a truck flashes twice when it passes without its turn after 100 ticks", () => {
    const memory = new TruckMemory(), stuck = car({ status: "toHome", pos: pt(3, 3), from: pt(2, 3), progress: 5, waiting: 100 });
    memory.observe(obs({ tick: 10, cars: [stuck] }));
    memory.observe(obs({ tick: 11, cars: [{ ...stuck, pos: pt(4, 3), from: pt(3, 3), progress: 0, waiting: 0 }] }));
    const light = (tick: number, calm = false): number => memory.look(1, env({ tick, calm })).flash;
    assert.deepEqual([11, 14, 15.5, 18, 19.5].map((t) => light(t)), [1, 0, 1, 0, 0]);
    assert.deepEqual([11, 14, 18, 19.5].map((t) => light(t, true)), [0.8, 0.8, 0.8, 0]);
  });

  test("dust and leaves appear at the right moment and never in calm mode", () => {
    const memory = new TruckMemory(), away = car({ status: "toBuilding", targetId: 7 }), way = { id: 1, from: pt(2, 1), to: pt(12, 1), ticks: 20 };
    const stage2 = { map: "river", water: [], offer: null, inventory: { bridge: 0, light: 0, roundabout: 0, motorway: 0 }, bridges: [], motorways: [way], controls: [] } as Observation["stage2"];
    const steps = [car(), away, { ...away, from: pt(1, 1), pos: pt(2, 1) }, { ...away, from: pt(1, 1), pos: pt(2, 1), motorway: { id: 1, to: pt(12, 1) } }];
    steps.forEach((c, i) => memory.observe(obs({ tick: 20 + i, cars: [c], houses: [farm(1, 1, 1)], stage2 })));
    const count = (tick: number, calm: boolean, name: "drawDust" | "drawLooseLeaves"): number => drawn((ctx) => memory[name](ctx, env({ tick, calm }))).length;
    assert.equal(count(22, false, "drawDust"), 0, "the rear wheels are still inside");
    assert.ok(count(28, false, "drawDust") > 0);
    assert.equal(count(28, true, "drawDust"), 0);
    assert.equal(count(32, false, "drawDust"), 0);
    assert.ok(count(28, false, "drawLooseLeaves") > 0);
    assert.equal(count(28, true, "drawLooseLeaves"), 0);
    assert.equal(count(40, false, "drawLooseLeaves"), 0);
    memory.observe(obs({ tick: 3 })); // a new game
    assert.equal(count(28, false, "drawLooseLeaves"), 0);
  });

  test("calm trucks do not depend on time", () => {
    const at = (time: number, calm: boolean): string => drawn((ctx) => drawPennants(ctx, env({ time, calm }))).join();
    assert.equal(at(1, true), at(1.3, true));
    assert.notEqual(at(1, false), at(1.3, false));
    for (const id of [0, 1, 2]) for (const golden of [false, true]) assert.ok(drawn((ctx) => drawLoad(ctx, id, { ...LOOK, golden })).length > 0);
    assert.equal(drawn((ctx) => drawCabDetails(ctx, LOOK)).length, 0, "nothing to add to a plain cab");
    assert.ok(drawn((ctx) => drawCabDetails(ctx, { ...LOOK, signal: 1, blink: true, flash: 1 }, true)).length > 0);
  });
});

describe("farms", () => {
  test("roofs, vanes and hives depend only on the farm number", () => {
    assert.deepEqual([3, 4, 5, 6].map(roofKind), ["boards", "tiles", "thatch", "boards"]);
    const ids = Array.from({ length: 360 }, (_, i) => i + 1);
    assert.equal(ids.filter(hasVane).length, 120);
    assert.equal(ids.filter(hasHive).length, 90);
    for (const kind of ["boards", "tiles", "thatch"]) assert.ok(ids.some((id) => hasVane(id) && roofKind(id) === kind));
  });

  test("neighbours of one color form a group with one gate for each pair", () => {
    const farms = [farm(1, 3, 3), farm(2, 4, 3), farm(3, 4, 4), farm(4, 5, 3, "blue"), farm(5, 9, 9), farm(6, 10, 10), farm(7, 3, 4)];
    const groups = farmGroups(farms);
    assert.deepEqual(groups.map((g) => g.farms.map((h) => h.id).sort()), [[1, 2, 3, 7], [4], [5], [6]], "corners and other colors do not join");
    assert.deepEqual(groups[0].gates.map(([a, b]) => `${a.id}-${b.id}`).sort(), ["1-2", "1-7", "2-3", "7-3"]);
    for (const [a, b] of groups[0].gates) assert.ok(a.pos.x + a.pos.y < b.pos.x + b.pos.y);
  });

  test("busy farms have fewer fruits", () => {
    const home = { away: false, since: -Infinity }, away = { away: true, since: 0 };
    assert.equal(fruitCount(fruitSizes([home, home], [], 100)), FRUIT_COUNT);
    assert.equal(fruitCount(fruitSizes([away, home], [], 100)), FRUIT_COUNT - 3);
    assert.equal(fruitCount(fruitSizes([away, away], [], 100)), FRUIT_COUNT - 6);
    assert.equal(fruitCount(fruitSizes([away, away], [{ n: 0, tick: 90 }, { n: 1, tick: 95 }], 100)), FRUIT_COUNT - 8);
    const picked = (tick: number): number => Math.min(...fruitSizes([home, home], [{ n: 3, tick: 0 }], tick));
    assert.equal(picked(4), 0);
    assert.ok(picked(27) > 0.4 && picked(27) < 0.6);
    assert.equal(picked(50), 1, "grown again after 5 seconds");
    assert.equal(fruitCount(fruitSizes([{ away: false, since: 100 }, home], [], 100)), FRUIT_COUNT - 3, "back with empty branches");
    assert.equal(fruitCount(fruitSizes([{ away: false, since: 100 }, home], [], 150)), FRUIT_COUNT);
  });

  test("one fruit falls every 10 seconds, 6 at most", () => {
    assert.deepEqual([0, 99, 100, 250, 600, 5000].map(fallenCount), [0, 0, 1, 2, 6, 6]);
  });

  test("the doors open in 3 ticks and jump in calm mode", () => {
    assert.deepEqual([0, 3, 9].map((t) => doorOpening({ open: true, since: 0 }, t, false)), [0, 1, 1]);
    assert.deepEqual([0, 3].map((t) => doorOpening({ open: false, since: 0 }, t, false)), [1, 0]);
    assert.equal(doorOpening({ open: true, since: 0 }, 0, true), 1);
  });

  test("the memory follows a trip", () => {
    const memory = new FarmMemory(), house = farm(1, 1, 1);
    const see = (tick: number, c: Car, linked = true): void =>
      memory.observe(obs({ tick, houses: [house], cars: [c, car({ id: 2 })], edges: linked ? [{ a: pt(1, 1), b: pt(1, 2) }] : [] }));
    see(100, car(), false);
    assert.equal(memory.newFarms(100).size, 0, "farms of a loaded game are not new");
    see(101, car());
    assert.equal(memory.get(1)!.noRoad, null);
    see(102, car({ status: "toBuilding" }));
    assert.equal(memory.get(1)!.doors[0].open, true, "before the truck moves");
    assert.equal(memory.get(1)!.doors[1].open, false);
    assert.equal(memory.get(1)!.idle.yes, false);
    assert.equal(memory.get(1)!.picks.length, 1);
    for (let t = 103; t < 112; t++) see(t, car({ status: "toBuilding", from: pt(1, 1), pos: pt(1, 2) }));
    assert.equal(memory.get(1)!.doors[0].open, false);
    see(112, car({ status: "toHome", from: pt(1, 3), pos: pt(1, 2), progress: 3 }));
    assert.equal(memory.get(1)!.doors[0].open, true, "for the returning truck");
    for (let t = 113; t < 118; t++) see(t, car());
    assert.equal(memory.get(1)!.doors[0].open, true);
    see(118, car());
    assert.deepEqual(memory.get(1)!.doors[0].open, false, "half a second after the return");
    assert.equal(memory.get(1)!.idle.yes, true);
  });

  test("a new farm is built in the order fence, barn, trees", () => {
    const early = buildStage(1), end = buildStage(BUILD_TICKS);
    assert.ok(early.fence > 0 && early.barn === 0 && early.trees.every((s) => s === 0));
    assert.ok(buildStage(2.5).barn > 0 && buildStage(2.5).trees[0] === 0);
    assert.deepEqual([end.fence, end.barn, ...end.trees], Array(4).fill(1));
    const memory = new FarmMemory();
    memory.observe(obs({ tick: 5 }));
    memory.observe(obs({ tick: 6, houses: [farm(1, 1, 1)] }));
    assert.deepEqual([...memory.newFarms(0.65)], [1]);
    assert.equal(memory.newFarms(1.2).size, 0);
    memory.observe(obs({ tick: 7, houses: [farm(1, 1, 1), farm(2, 3, 3)] }), 40); // another clock, it also runs on pause
    assert.deepEqual([...memory.newFarms(40.5)], [2]);
    assert.equal(memory.newFarms(40.6).size, 0);
  });

  test("the farmer stays in front of the doors", () => {
    for (let t = 0; t < 40; t += 0.3) assert.ok(Math.abs(farmerAt(8, t).x) <= 0.166);
  });

  test("calm farms do not depend on time and drawing restores the context", () => {
    const memory = new FarmMemory(), houses = [farm(4, 1, 1), farm(8, 2, 1), farm(12, 2, 2)];
    const state = obs({ tick: 900, houses, cars: houses.flatMap((h) => [car({ id: h.id, houseId: h.id }), car({ id: h.id + 100, houseId: h.id })]) });
    memory.observe(state);
    const at = (time: number, calm: boolean): string => drawn((ctx) => drawFarmLife(ctx, state, env({ time, tick: 900, calm }), memory)).join();
    assert.equal(at(1, true), at(5.3, true));
    assert.ok(drawn((ctx) => drawFarms(ctx, state)).length > 0);
    assert.equal(drawn((ctx) => drawFarms(ctx, state, new Set([4, 8, 12]))).length, 0);
    memory.observe({ ...state, tick: 901, houses: [...houses, farm(16, 5, 5)] });
    for (const calm of [false, true]) assert.ok(drawn((ctx) => drawNewFarms(ctx, { ...state, houses: [farm(16, 5, 5)] }, env({ tick: 903, calm }), memory)).length > 0);
  });
});
