import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { createGame } from "../src/core.ts";
import type { Command, Observation, Point } from "../src/types.ts";
import { newConfig, planControl, planMotorway, planRoad, Session } from "../viewer/play.ts";
import {
  connectedCells, edgeSpeed, eraseText, loupePlace, nextLesson, PixelRatio, snapEnd, snapErase, snapPlace, TOUCH, touchStart, touchTail, touchText,
  touchTrace, TouchTools, undoCommands, UndoStack, vibrate, wayAround,
} from "../viewer/detail/mobile.ts";
import type { Feel, Tool, TouchHost } from "../viewer/detail/mobile.ts";

const P = (x: number, y: number): Point => ({ x, y });
const line = (a: Point, b: Point): Point[] => {
  const out = [a];
  for (let { x, y } = a; x !== b.x || y !== b.y;) { x += Math.sign(b.x - x); y += Math.sign(b.y - y); out.push(P(x, y)); }
  return out;
};
/** A flat land with a red market (entrance 10,5, block to the right), a red farm at 3,5, a second red farm at 3,9 and a blue market at 10,12. */
function land(extra: Partial<Observation> = {}): Observation {
  const block = (x: number, y: number): Point[] => [P(x, y), P(x + 1, y), P(x + 2, y), P(x, y - 1), P(x + 1, y - 1), P(x + 2, y - 1)];
  return {
    tick: 0, week: 1, score: 0, target: 1000, status: "playing", width: 32, height: 20, tilesLeft: 30, roads: [], edges: [], cars: [],
    houses: [{ id: 1, pos: P(3, 5), color: "red" }, { id: 2, pos: P(3, 9), color: "red" }],
    buildings: [
      { id: 3, pos: P(10, 5), color: "red", pins: 0, overflowTicks: 0, cells: block(10, 5), kind: "square" },
      { id: 4, pos: P(10, 12), color: "blue", pins: 0, overflowTicks: 0, cells: block(10, 12), kind: "square" },
    ],
    stage2: { map: "river", water: [], offer: null, inventory: { bridge: 1, light: 1, roundabout: 1, motorway: 1 }, bridges: [], motorways: [], controls: [] },
    ...extra,
  };
}
const withRoad = (cells: Point[], obs = land()): Observation => ({
  ...obs,
  roads: [...obs.roads, ...cells.filter((c) => ![...obs.houses, ...obs.buildings].some((o) => o.pos.x === c.x && o.pos.y === c.y))],
  edges: [...obs.edges, ...cells.slice(1).map((c, i) => ({ a: cells[i], b: c }))],
});

describe("the path of a finger", () => {
  it("a shaky diagonal has no cells beside it", () => {
    const obs = land({ houses: [], buildings: [] });
    for (let seed = 1; seed <= 200; seed++) {
      let path = [P(5, 5)], last = P(5, 5);
      for (let i = 1; i <= 40; i++) {
        const shake = 0.17 * Math.sin(seed * 12.9 + i * 0.7); // 5 px beside the line at 30 px per cell
        const at = P(5 + i * 0.2 + shake, 5 + i * 0.2 - shake);
        path = touchTrace(obs, path, last, at);
        last = at;
      }
      assert.deepEqual(path, line(P(5, 5), P(13, 13)).slice(0, path.length), `shake ${seed}`);
      assert.ok(path.length >= 8);
    }
  });
  it("the preview reaches the cell under the finger, and going back makes it shorter", () => {
    const obs = land({ houses: [], buildings: [] });
    const path = touchTrace(obs, [P(5, 5)], P(5, 5), P(8.45, 5));
    assert.deepEqual(path, line(P(5, 5), P(8, 5)).slice(0, path.length));
    assert.deepEqual(touchTail(obs, path, P(8.45, 5)), line(P(5, 5), P(8, 5)));
    assert.deepEqual(touchTrace(obs, line(P(5, 5), P(8, 5)), P(8, 5), P(6, 5)), line(P(5, 5), P(6, 5)));
  });
  it("starts at the farm beside the finger, but not far from it and not from a road", () => {
    assert.deepEqual(touchStart(land(), P(3.8, 5.2), 30), P(3, 5));
    assert.deepEqual(touchStart(land(), P(4.4, 5), 30), P(4, 5));
    assert.deepEqual(touchStart(withRoad([P(3, 5), P(4, 5)]), P(3.7, 5), 30), P(4, 5));
    assert.deepEqual(touchStart(land(), P(12, 4), 30), P(10, 5), "the yard of a market means its entrance");
  });
});

describe("the yard of a market", () => {
  it("a road from any side of the market starts at the entrance and goes around the yard", () => {
    const start = [P(10, 5)]; // the yard is 10 to 12, 4 to 5
    for (const at of [P(13, 5), P(12, 3), P(11, 6), P(9, 4), P(13, 3)]) {
      const path = touchTail(land(), start, at);
      assert.deepEqual([path[0], path[path.length - 1]], [P(10, 5), at]);
      assert.equal(planRoad(land(), path).error, null, `${at.x},${at.y}`);
    }
    assert.deepEqual(touchTail(land(), start, P(12, 4)), start, "on the yard nothing starts yet");
  });
  it("a road into the back of the market ends at its entrance", () => {
    const obs = land({ houses: [{ id: 1, pos: P(17, 5), color: "red" }] });
    const { path, caught } = snapEnd(obs, line(P(17, 5), P(12, 5)), P(12, 5));
    assert.deepEqual(caught, P(10, 5));
    assert.equal(planRoad(obs, path).error, null);
  });
  it("gives up when the way is long", () => assert.equal(wayAround(land(), P(1, 1), P(9, 9)), null));
});

describe("a road that ends beside its target", () => {
  it("ends in the entrance of its own network, and the plan costs what the core asks for", () => {
    const { path, caught } = snapEnd(land(), line(P(3, 5), P(9, 6)), P(9.2, 5.8));
    assert.deepEqual(caught, P(10, 5));
    assert.deepEqual(path[path.length - 1], P(10, 5));
    assert.equal(planRoad(land(), path).error, null);
  });
  it("leaves a market of another network, a road without a network and a market two cells away alone", () => {
    for (const path of [line(P(3, 5), P(9, 11)), line(P(6, 5), P(9, 5)), line(P(3, 5), P(8, 5))]) {
      assert.deepEqual(snapEnd(land(), path, path[path.length - 1]), { path, caught: null });
    }
  });
  it("cuts off up to two cells behind the entrance or on the yard", () => {
    const wanted = line(P(3, 5), P(10, 5));
    assert.deepEqual(snapEnd(land(), line(P(3, 5), P(12, 5)), P(12, 5)).path, wanted);
    const above = [...line(P(3, 5), P(9, 5)).slice(0, -1), P(9, 4), P(10, 4)];
    assert.deepEqual(snapEnd(land(), above, P(10, 4)).path, [...above.slice(0, -1), P(10, 5)]);
  });
  it("catches a farm without a road, and no farm that has one", () => {
    const obs = withRoad(line(P(3, 5), P(10, 5))), path = line(P(6, 5), P(4, 9)).slice(0, -1);
    const down = [P(5, 5), P(5, 6), P(4, 7), P(4, 8)];
    assert.deepEqual(snapEnd(obs, down, P(4, 8)).caught, P(3, 9));
    const joined = withRoad([P(3, 9), P(3, 10)], obs);
    assert.equal(snapEnd(joined, down, P(4, 8)).caught, null);
    assert.equal(snapEnd(obs, path.slice(0, 2), path[1]).caught, null);
  });
  it("does nothing when the market is connected already, when tiles are short, or when the end is a road", () => {
    const obs = withRoad(line(P(3, 5), P(10, 5)));
    assert.equal(snapEnd(obs, [P(5, 5), P(6, 6), P(7, 6), P(8, 6), P(9, 6)], P(9, 6)).caught, null);
    assert.equal(snapEnd(land({ tilesLeft: 3 }), line(P(3, 5), P(9, 5)), P(9, 5)).caught, null);
    const near = withRoad([P(9, 5), P(9, 6)]);
    assert.equal(snapEnd(near, line(P(3, 5), P(9, 5)), P(9, 5)).caught, null);
  });
  it("knows what a motorway connects, and that nothing drives through a farm", () => {
    const obs = withRoad([P(15, 5), P(16, 5)], withRoad([P(3, 5), P(4, 5)]));
    assert.ok(!connectedCells(obs, [P(4, 5)]).has("16,5"));
    obs.stage2!.motorways.push({ id: 1, from: P(4, 5), to: P(15, 5), ticks: 22 });
    assert.ok(connectedCells(obs, [P(4, 5)]).has("16,5"));
    const through = withRoad([P(2, 5), P(3, 5), P(4, 5)]);
    assert.ok(!connectedCells(through, [P(2, 5)]).has("4,5"));
  });
});

describe("items and the eraser", () => {
  const cross = (): Observation => withRoad([P(6, 8), P(6, 7), P(6, 6)], withRoad(line(P(4, 7), P(8, 7))));
  it("an item goes to the junction beside the finger, a motorway to the road", () => {
    assert.deepEqual(snapPlace(cross(), "light", P(6.8, 7.9), null), P(6, 7));
    assert.deepEqual(snapPlace(cross(), "light", P(8, 7), null), P(8, 7), "too far: the cell itself, with its reason");
    assert.deepEqual(snapPlace(cross(), "motorway", P(8, 7.8), null), P(8, 7));
    assert.deepEqual(snapPlace(cross(), "motorway", P(4, 7), P(4, 7)), P(4, 7), "the first end again takes it back");
    assert.equal(snapPlace(cross(), "light", P(-3, 0), null), null);
  });
  it("the eraser takes the road beside the finger and says what a tap takes", () => {
    const obs = cross();
    assert.deepEqual(snapErase(obs, P(8.2, 7.8), false), P(8, 7));
    assert.deepEqual(snapErase(obs, P(8.2, 7.8), true), P(8, 8), "a motorway is under the finger");
    assert.equal(eraseText(obs, [P(8, 7)], null).text, "Вернётся 1 плитка");
    obs.stage2!.controls.push({ at: P(6, 7), item: "light" });
    assert.equal(eraseText(obs, [P(6, 7)], null).text, "Снять светофор");
    assert.equal(eraseText(obs, [P(1, 1)], 5).text, "Снять магистраль");
    assert.ok(eraseText(obs, [P(1, 1)], null).bad);
  });
});

describe("the map at the edge", () => {
  const size = { w: 390, h: 600 };
  it("moves only when the finger goes outwards, faster at the edge", () => {
    assert.deepEqual(edgeSpeed(P(200, 300), P(100, 300), size), P(0, 0));
    assert.equal(edgeSpeed(P(380, 300), P(385, 300), size).x, 0, "a road that starts at the edge does not move the map");
    const near = edgeSpeed(P(360, 300), P(200, 300), size).x, edge = edgeSpeed(P(390, 300), P(200, 300), size).x;
    assert.ok(edge < near && near < 0);
    assert.equal(edgeSpeed(P(200, 0), P(200, 300), size).y, TOUCH.speed);
  });
});

/** A board of 390 by 600 pixels with 30 px per cell. The first cell centre is at 15, 15. */
function rig(obs: Observation | null = land(), tool: Tool = "road") {
  const log: string[] = [], felt: Feel[] = [], state = { obs, tool, x: 15, y: 15, from: null as Point | null };
  const show = (cells: Point[]): string => cells.map((p) => `${p.x},${p.y}`).join(" ");
  const host: TouchHost = {
    observation: () => state.obs, tool: () => state.tool, size: () => ({ w: 390, h: 600 }), cellPx: () => 30,
    toCells: (p) => P((p.x - state.x) / 30, (p.y - state.y) / 30), motorwayAt: () => null, motorwayFrom: () => state.from,
    build: (path) => log.push(`build ${show(path)}`), erase: (cells) => log.push(`erase ${show(cells)}`),
    place: (item, cell) => log.push(`${item} ${show([cell])}`), motorwayEnd: (cell) => log.push(`end ${show([cell])}`),
    pan: (dx, dy) => { state.x += dx; state.y += dy; }, changed: () => {}, feel: (kind) => felt.push(kind),
  };
  const touch = new TouchTools(host), px = (x: number, y: number): Point => P(state.x + x * 30, state.y + y * 30);
  let now = 1000;
  const wait = (ms: number): void => { for (const end = now + ms; now < end;) { now = Math.min(end, now + 16); touch.frame(now, 0.016); touch.drawn(now); } };
  const slide = (from: Point, to: Point): void => {
    for (let i = 1; i <= 30; i++) { now += 8; touch.move(1, P(from.x + (to.x - from.x) * i / 30, from.y + (to.y - from.y) * i / 30), now); if (i % 2 === 0) { touch.frame(now, 0.016); touch.drawn(now); } }
  };
  const drag = (a: Point, b: Point): void => { touch.press(1, a, now); slide(a, b); };
  return { touch, log, felt, state, px, wait, slide, drag, host, get now() { return now; }, up: () => touch.release(1, now) };
}

describe("one finger", () => {
  it("builds the path of the preview, after it was on screen", () => {
    const r = rig();
    r.drag(r.px(3, 5), r.px(9, 5.4));
    const plan = r.touch.plan!.path;
    assert.deepEqual(plan[plan.length - 1], P(10, 5));
    assert.deepEqual(r.felt, ["catch"]);
    r.up();
    assert.deepEqual(r.log, []);
    r.wait(200);
    assert.deepEqual(r.log, [`build ${plan.map((p) => `${p.x},${p.y}`).join(" ")}`]);
    assert.equal(r.touch.plan, null);
  });
  it("builds nothing that was never drawn", () => {
    const r = rig();
    r.touch.press(1, r.px(3, 5), 0);
    r.touch.move(1, r.px(7, 5), 5);
    r.touch.release(1, 6);
    r.touch.frame(500, 0.016);
    r.touch.press(1, r.px(3, 5), 501); // the next finger comes before any drawing
    assert.deepEqual(r.log, []);
  });
  it("a finger that rolls off does not change a plan that stood still", () => {
    const r = rig(land({ buildings: [] }));
    r.drag(r.px(3, 5), r.px(8, 5));
    r.wait(400);
    r.touch.move(1, r.px(8.6, 5.7), r.now); // 28 px in the last moment
    r.up();
    r.wait(200);
    assert.match(r.log[0], / 8,5$/);
  });
  it("a tap builds nothing and points at a cell, a tap and a drag make a straight line", () => {
    const r = rig(land({ houses: [], buildings: [] }));
    r.touch.press(1, r.px(3, 5), r.now); r.up();
    assert.deepEqual([r.touch.plan, r.touch.inspect, r.log.length], [null, P(3, 5), 0]);
    r.wait(100);
    r.drag(r.px(3, 5), r.px(9, 6.9));
    const { path } = r.touch.plan!;
    assert.ok(path.every((p) => p.y === 5), "the direction is one of 8");
    r.touch.drop();
    r.wait(1000);
    r.drag(r.px(3, 5), r.px(9, 6.9));
    assert.ok(r.touch.plan!.path.some((p) => p.y > 5), "a drag alone is free");
  });
  it("a finger that rests on a road becomes the eraser, on empty land it does not", () => {
    const r = rig(withRoad(line(P(4, 5), P(8, 5)), land({ houses: [] })));
    r.touch.press(1, r.px(5, 5), r.now);
    r.wait(400);
    assert.ok(r.touch.holding(r.now) > 0 && r.touch.plan!.kind === "road");
    assert.equal(touchText(r.state.obs!, r.touch, r.host, r.now)!.text, "Держите: будет ластик");
    r.wait(300);
    assert.equal(r.touch.plan!.kind, "erase");
    r.slide(r.px(5, 5), r.px(7, 5));
    r.up(); r.wait(200);
    assert.deepEqual(r.log, ["erase 5,5 6,5 7,5"]);
    r.touch.press(1, r.px(2, 12), r.now); r.wait(900);
    assert.equal(r.touch.plan!.kind, "road");
  });
  it("lifting beside the board drops the plan, coming back keeps it", () => {
    const r = rig();
    r.drag(r.px(3, 5), P(200, 630));
    assert.ok(r.touch.away);
    r.up(); r.wait(200);
    assert.deepEqual([r.log, r.touch.plan], [[], null]);
    r.drag(r.px(3, 5), P(200, 630)); r.slide(P(200, 630), P(200, 500));
    assert.ok(!r.touch.away);
  });
  it("a second finger or a turned phone keeps the road, and a finger at its end goes on", () => {
    const r = rig(land({ buildings: [] }));
    r.drag(r.px(3, 5), r.px(7, 5));
    r.touch.interrupt();
    assert.ok(r.touch.kept);
    r.up(); r.wait(300);
    assert.deepEqual(r.log, [], "nothing is built without an answer");
    r.drag(r.px(7.4, 5), r.px(9, 5));
    assert.deepEqual(r.touch.plan!.path, line(P(3, 5), P(9, 5)));
    r.touch.interrupt();
    r.touch.build();
    assert.deepEqual(r.log, ["build 3,5 4,5 5,5 6,5 7,5 8,5 9,5"]);
    assert.ok(!r.touch.kept && r.touch.plan === null);
  });
  it("draws on while the map moves at the edge", () => {
    const r = rig(land({ buildings: [], houses: [] }));
    r.drag(r.px(6, 5), P(385, 165));
    const before = r.touch.plan!.path.length, { x } = r.state;
    r.wait(100);
    assert.ok(x - r.state.x < 60, "a short visit to the edge moves little");
    r.wait(1000);
    assert.ok(r.state.x < 0 && r.touch.plan!.path.length > before + 4);
    assert.ok(r.touch.plan!.path.every((p) => p.y === 5));
  });
  it("the map stands still when a market at the edge caught the road", () => {
    const market = { ...land().buildings[0], pos: P(12, 5), cells: [P(12, 5), P(13, 5), P(14, 5), P(12, 4), P(13, 4), P(14, 4)] };
    const r = rig(land({ buildings: [market] }));
    r.drag(r.px(3, 5), r.px(12, 5));
    r.wait(1500);
    assert.deepEqual([r.state.x, r.touch.plan!.caught], [15, P(12, 5)]);
  });
  it("the map mode moves the map and builds nothing", () => {
    const r = rig();
    r.touch.map = true;
    r.drag(P(200, 200), P(150, 260)); r.up(); r.wait(200);
    assert.deepEqual([r.state.x, r.state.y, r.log.length], [-35, 75, 0]);
  });
  it("items go down when the finger goes up, where the preview shows them", () => {
    const r = rig(withRoad([P(6, 8), P(6, 7), P(6, 6)], withRoad(line(P(4, 7), P(8, 7)))), "light");
    r.touch.press(1, r.px(8, 4), r.now);
    assert.deepEqual(r.log, []);
    r.slide(r.px(8, 4), r.px(6.7, 7.6));
    assert.deepEqual(r.touch.target, P(6, 7));
    r.up();
    assert.deepEqual(r.log, ["light 6,7"]);
  });
  it("does nothing while the game takes no orders", () => {
    const r = rig(null);
    r.drag(r.px(3, 5), r.px(9, 5)); r.up(); r.wait(200);
    assert.deepEqual(r.log, []);
    r.state.obs = land();
    r.drag(r.px(3, 5), r.px(9, 5));
    r.state.obs = null; // the game was lost during the drag
    r.wait(50); r.up(); r.wait(200);
    assert.deepEqual(r.log, []);
  });
});

describe("undo", () => {
  /** What the player owns and built. Trucks, orders and new farms are not part of it. */
  const state = ({ roads, edges, tilesLeft, stage2 }: Observation) => {
    const text = (list: unknown[]): string[] => list.map((x) => JSON.stringify(x)).sort();
    return {
      roads: text(roads), edges: text(edges), tilesLeft, inventory: stage2!.inventory, controls: text(stage2!.controls),
      bridges: text(stage2!.bridges.map((b) => b.cells)), motorways: text(stage2!.motorways.map(({ from, to }) => [from, to].sort((a, b) => a.x - b.x || a.y - b.y))),
    };
  };
  it("brings back roads, bridges, items and tiles in 3 games of the real core", () => {
    let undone = 0, blocked = 0;
    const kinds = new Set<string>();
    for (const [n, map] of (["river", "delta", "lake"] as const).entries()) {
      const game = createGame(newConfig(map, 50 + n)), stack = new UndoStack(), past: Observation[] = [];
      let dice = 7 + n;
      const roll = (max: number): number => { dice = (dice * 48271) % 2147483647; return dice % max; };
      for (let turn = 0; turn < 2500; turn++) {
        if (game.observe().stage2!.offer) game.apply({ type: "choose", option: game.observe().stage2!.offer![1].item === "motorway" ? 1 : 0 });
        const obs = game.observe();
        if (obs.status !== "playing") break;
        const ends = [...obs.roads, ...obs.houses.map((h) => h.pos), ...obs.buildings.map((b) => b.pos)], pick = (): Point => ends[roll(ends.length)];
        let cmd: Command | null = null;
        const kind = roll(8);
        if (kind < 4) {
          const a = pick(), b = roll(2) ? pick() : P(roll(32), roll(20)), path = line(a, b).slice(0, 9);
          if (planRoad(obs, path).error === null) cmd = { type: "build", path };
        } else if (kind === 4 && obs.roads.length > 0) cmd = { type: "remove", cells: [obs.roads[roll(obs.roads.length)]] };
        else if (kind === 5) {
          const item = roll(2) ? "light" : "roundabout", at = obs.roads.find((p) => planControl(obs, item, p) === null);
          const known = obs.stage2!.controls[0];
          cmd = at ? { type: "place", item, at } : known ? { type: "unplace", at: known.at } : null;
        } else if (kind === 6 && obs.roads.length > 1) {
          const from = obs.roads[roll(obs.roads.length)], to = obs.roads[roll(obs.roads.length)], old = obs.stage2!.motorways[0];
          cmd = planMotorway(obs, from, to) === null ? { type: "motorway", from, to } : old ? { type: "removeMotorway", id: old.id } : null;
        } else game.apply({ type: "step", ticks: 6 });
        if (!cmd || !game.apply(cmd).ok) continue;
        const after = game.observe();
        const size = stack.size;
        stack.note(cmd, obs, after);
        if (isDeepStrictEqual(state(obs), state(after))) { assert.equal(stack.size, size); continue; } // a road along a road
        past.push(obs);
        if (roll(4) > 0) continue;
        if (roll(2)) game.apply({ type: "step", ticks: 3 });
        if (game.observe().status !== "playing") break;
        for (let i = 1 + roll(3); i > 0 && stack.size > 0; i--) {
          const old = past.pop()!, now = game.observe(), error = stack.undo(now, (c) => game.apply(c));
          if (error) { blocked++; stack.clear(); break; }
          const wanted = { ...state(old), tilesLeft: 0, inventory: null }; // rewards may have come in between
          assert.deepEqual({ ...state(game.observe()), tilesLeft: 0, inventory: null }, wanted, `${map} turn ${turn}`);
          if (old === obs) assert.deepEqual(state(game.observe()), state(obs));
        }
        undone++;
        kinds.add(cmd.type);
        if (obs.stage2!.bridges.length !== after.stage2!.bridges.length) kinds.add("bridge");
      }
    }
    assert.ok(undone > 60, `${undone} undone, ${blocked} blocked, ${[...kinds]}`);
    for (const kind of ["build", "remove", "place", "unplace", "motorway", "removeMotorway", "bridge"]) assert.ok(kinds.has(kind), kind);
  });
  it("keeps the last 20 actions, and no rewards and no time", () => {
    const stack = new UndoStack(), obs = land(), road = withRoad(line(P(3, 5), P(6, 5)));
    for (let i = 0; i < 25; i++) stack.note({ type: "build", path: [] }, i % 2 ? road : obs, i % 2 ? obs : road);
    assert.equal(stack.size, 20);
    stack.clear();
    stack.note({ type: "step", ticks: 5 }, obs, obs);
    stack.note({ type: "choose", option: 0 }, obs, obs);
    assert.equal(stack.undo(obs, () => assert.fail()), "Отменять нечего");
  });
  it("leaves out a road along a road, which changes nothing", () => {
    const stack = new UndoStack(), obs = land(), road = withRoad(line(P(3, 5), P(6, 5)));
    stack.note({ type: "build", path: line(P(3, 5), P(6, 5)) }, obs, road);
    stack.note({ type: "build", path: line(P(4, 5), P(5, 5)) }, road, structuredClone(road));
    assert.equal(stack.size, 1);
  });
  it("takes back the last road of a reloaded game, but not a road that was already taken back", () => {
    const game = new Session(createGame, { config: newConfig("river", 50), commands: [] }), live = new UndoStack(), start = game.observation.roads.length;
    const send = (cmd: Command) => { const before = game.observation, result = game.apply(cmd); if (result.ok) live.note(cmd, before, game.observation); return result; };
    const free = (y: number): Point[] => line(P(1, y), P(3, y));
    const rows = Array.from({ length: 20 }, (_, y) => y).filter((y) => planRoad(game.observation, free(y)).error === null && planRoad(game.observation, free(y)).bridges === 0).slice(0, 3);
    assert.equal(rows.length, 3);
    for (const y of rows) assert.ok(send({ type: "build", path: free(y) }).ok);
    assert.equal(live.undo(game.observation, (cmd) => game.apply(cmd)), null);
    const past = new UndoStack(), again = new Session(createGame, structuredClone(game.log), (cmd, before, after) => past.restore(cmd, before, after));
    assert.equal(past.size, live.size);
    while (past.size > 0) assert.equal(past.undo(again.observation, (cmd) => again.apply(cmd)), null);
    assert.equal(again.observation.roads.length, start);
  });
  it("says why a road with a truck stays", () => {
    const after = withRoad(line(P(3, 5), P(10, 5)));
    const car = { id: 1, houseId: 1, color: "red", status: "toBuilding", pos: P(6, 5), from: P(5, 5), progress: 0, waiting: 0, targetId: 3 } as const;
    assert.match(undoCommands({ before: land(), after }, { ...after, cars: [car] }).error!, /грузовик/);
  });
});

describe("page", () => {
  it("the magnifier is above the finger, beside it at the top, and always inside the window", () => {
    assert.deepEqual(loupePlace(P(195, 500), 140, { w: 390, h: 844 }), { x: 106, y: 326, w: 178 });
    for (const screen of [{ w: 360, h: 740 }, { w: 390, h: 844 }, { w: 844, h: 390 }]) {
      for (let x = 0; x <= screen.w; x += 12) for (let y = 0; y <= screen.h; y += 10) {
        const at = loupePlace(P(x, y), 140, screen);
        assert.ok(at.w >= 140 && at.x >= 4 && at.y >= 4 && at.x + at.w <= screen.w - 4 + 1e-9 && at.y + 140 <= screen.h - 4, `${x},${y}`);
        const covered = x > at.x - 30 && x < at.x + at.w + 30 && y > at.y - 30 && y < at.y + 140 + 30;
        assert.ok(!covered, `the finger at ${x},${y} covers the magnifier`);
      }
    }
  });
  it("lessons come once and at the right moment", () => {
    const road = line(P(1, 1), P(5, 1));
    assert.equal(nextLesson([], 1, road, false), "undo");
    assert.equal(nextLesson(["undo"], 1, road, false), null);
    assert.equal(nextLesson([], 2, [P(1, 1), P(2, 2), P(3, 1), P(4, 2), P(5, 1)], false), "straight");
    assert.equal(nextLesson([], 0, road, true), "cancel");
  });
  it("the pixel ratio goes down only when a quarter of the frames is slow", () => {
    const ratio = new PixelRatio();
    for (let i = 0; i < 60; i++) assert.equal(ratio.note(i < 5 ? 40 : 4, 3), false);
    assert.equal(ratio.value(3), 3);
    let changed = 0;
    for (let i = 0; i < 180; i++) if (ratio.note(14, 3)) changed++;
    assert.deepEqual([changed, ratio.value(3), ratio.value(1)], [2, 1.5, 1]);
  });
  it("nothing shakes with reduced motion", () => assert.equal(vibrate("built", true), false));
});
