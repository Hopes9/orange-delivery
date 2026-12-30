import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Car, Color, Observation, Point } from "../src/types.ts";
import { deckOf, readDecks, roadPaths } from "../viewer/draw.ts";
import { stopLines } from "../viewer/detail/roads.ts";
import { layout } from "../viewer/detail/title.ts";
import { JamMemory } from "../viewer/detail/trucks.ts";
import { key, LANE, onCurve, RoadGraph } from "../viewer/geometry.ts";

const p = (x: number, y: number): Point => ({ x, y });
const state = (more: object = {}): Observation => ({
  tick: 100, week: 1, score: 0, target: 1000, status: "playing", width: 32, height: 20, tilesLeft: 30, roads: [], edges: [], houses: [], buildings: [], cars: [],
  stage2: { map: "river", water: [], offer: null, inventory: {}, bridges: [], motorways: [], controls: [] }, ...more,
} as unknown as Observation);
const over = (motorways: object[], more: object = {}): Observation => state({ ...more, stage2: { ...state().stage2, motorways } });
/** Path2D for Node: it counts its lines. */
class Path { lines = 0; moveTo(): void {} lineTo(): void { this.lines++; } quadraticCurveTo(): void { this.lines++; } rect(): void {} arc(): void {} closePath(): void {} addPath(): void {} }
Object.assign(globalThis, { Path2D: globalThis.Path2D ?? Path, DOMMatrix: globalThis.DOMMatrix ?? class {} });

describe("decks", () => {
  const motorways = [{ id: 4, from: p(2, 4), to: p(26, 14), ticks: 60 }, { id: 7, from: p(2, 14), to: p(26, 4), ticks: 60 }, { id: 9, from: p(2, 4), to: p(26, 11), ticks: 60 }];
  const decks = readDecks(over(motorways));
  const truck = (i: number, u: number, way: 1 | -1) => {
    const { m, control } = decks[i], q = onCurve(m.from, control, m.to, u), l = Math.hypot(q.dx, q.dy) * way;
    return { x: q.x - q.dy / l * LANE, y: q.y + q.dx / l * LANE, angle: Math.atan2(q.dy * way, q.dx * way) };
  };

  test("a truck belongs to its own deck everywhere, also at crossings", () => {
    decks.forEach(({ m }, i) => {
      for (const way of [1, -1] as const) for (let u = 0.04; u < 0.97; u += 0.01) {
        assert.equal(deckOf(decks, truck(i, u, way), [m.id]), i);
        if (u > 0.2) assert.equal(deckOf(decks, truck(i, u, way), []), i, `deck ${i} at ${u}`);
      }
    });
  });

  test("a motorway that the truck has left does not hold it", () => {
    assert.equal(deckOf(decks, truck(1, 0.2, 1), [4, undefined]), 1);
  });

  test("only the highest deck over a farm carries its sign", () => {
    const red: Color = "red";
    const lines = [{ id: 1, from: p(2, 10), to: p(26, 10), ticks: 48 }, { id: 2, from: p(14, 1), to: p(14, 18), ticks: 34 }];
    const both = readDecks(over(lines, { houses: [{ id: 1, pos: p(14, 9), color: red }, { id: 2, pos: p(2, 2), color: red }] }));
    assert.deepEqual(both.map((d) => d.signs.length), [0, 1]);
  });
});

describe("junctions", () => {
  const link = (...cells: [number, number][]) => cells.slice(1).map(([x, y], i) => ({ a: p(...cells[i]), b: p(x, y) }));
  const edges = [...link([2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5]), ...link([5, 5], [5, 6], [5, 7]), ...link([6, 5], [6, 4], [6, 3])];
  const roads = [...new Map(edges.flatMap(({ a, b }) => [a, b]).map((c) => [key(c), c])).values()], obs = state({ roads, edges });

  test("two junctions that touch have stop lines only at their outer edge", () => {
    const lines = stopLines(obs);
    assert.equal(lines.length, 4);
    for (const { x, y } of lines) assert.ok(!(x > 5 && x < 6 && y > 4.6 && y < 5.4), `line inside at ${x},${y}`);
  });

  test("dashes leave the junctions out", () => {
    const paths = roadPaths(obs, new RoadGraph(obs)) as unknown as Record<string, Path>;
    assert.equal(paths.dashes.lines, 9); // the 9 cells with 1 or 2 links
  });
});

describe("jams", () => {
  const cars = (waiting: number): Car[] => [{ id: 1, houseId: 1, color: "red", status: "toHome", pos: p(5, 5), from: p(4, 5), progress: 5, waiting, targetId: null }];

  test("a short stop is no jam, a long one glows and fades when the truck drives", () => {
    const jam = new JamMemory();
    jam.observe(state({ tick: 1, cars: cars(5) }));
    assert.equal(jam.at(1), 0);
    jam.observe(state({ tick: 2, cars: cars(40) }));
    assert.equal(jam.at(1), 1);
    jam.observe(state({ tick: 5, cars: cars(0) }));
    assert.ok(jam.at(1) > 0.7 && jam.at(1) < 0.9);
    jam.observe(state({ tick: 400, cars: cars(0) })); // a seek
    assert.equal(jam.at(1), 0);
  });
});

describe("title", () => {
  test("on every screen trucks come and go at its edge or at a building, the others drive rounds", () => {
    for (const [w, h, room] of [[1440, 900, 250], [1024, 768, 230], [768, 1024, 260], [390, 844, 330], [844, 390, 110], [320, 568, 260]]) {
      const { cell, x, routes, obs } = layout(w, h, room), left = -x / cell, right = (w - x) / cell;
      const places = [...obs.houses.map((q) => q.pos), ...obs.buildings.flatMap((b) => b.cells!)];
      for (const { way, closed } of routes) {
        const { points } = way, a = points[0], b = points[points.length - 1];
        points.slice(1).forEach((q, i) => assert.ok(Math.hypot(q.x - points[i].x, q.y - points[i].y) < 0.2, `a jump at ${w}x${h}`));
        if (closed) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.1);
        else for (const q of [a, b]) {
          assert.ok(q.x < left - 0.4 || q.x > right + 0.4 || places.some((c) => Math.abs(c.x - q.x) < 0.75 && Math.abs(c.y - q.y) < 0.6), `${w}x${h}: ends at ${q.x},${q.y}`);
        }
      }
    }
  });
});
