import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createGame } from "../src/core.ts";
import type { Command, Observation, Point } from "../src/types.ts";
import {
  aim, backupText, errorCell, explain, extendPath, isBetter, lineCells, lockedText, MAPS, newConfig, parseBackup, parseResults, parseSave, planControl, planMotorway, planRemoval, planRoad, plural, readSeed,
  resultText, saveText, Session, shortage, straightPath, tracePath, worthKeeping,
} from "../viewer/play.ts";
import { findConnections, routePoints } from "../viewer/network.ts";

const p = (x: number, y: number): Point => ({ x, y });
const empty = (more: Partial<Observation> = {}): Observation => ({
  tick: 0, week: 1, score: 0, target: 1000, status: "playing", width: 32, height: 20, tilesLeft: 30,
  roads: [], edges: [], houses: [], buildings: [], cars: [], ...more,
});
/** A small generator with a fixed seed, so a failure can be repeated. */
function numbers(seed: number): (below: number) => number {
  return (below) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * below);
  };
}

describe("pointer path", () => {
  test("a line goes diagonally first and has no gaps", () => {
    assert.deepEqual(lineCells(p(1, 1), p(4, 2)), [p(2, 2), p(3, 2), p(4, 2)]);
    assert.deepEqual(lineCells(p(3, 3), p(1, 1)), [p(2, 2), p(1, 1)]);
    assert.deepEqual(lineCells(p(3, 3), p(3, 3)), []);
  });

  test("a diagonal pointer line gives only diagonal steps, also when it is not exact", () => {
    for (const off of [-0.2, 0, 0.2]) {
      const path = tracePath(empty(), [p(2, 2)], { x: 2 + off, y: 2 - off }, { x: 8 + off, y: 8 - off });
      assert.deepEqual(path, [2, 3, 4, 5, 6, 7, 8].map((n) => p(n, n)), `offset ${off}`);
    }
  });

  test("one long move and many short ones give the same path", () => {
    const corners = [p(2, 5), p(9, 5), p(12, 8), p(12, 14)];
    const run = (parts: number): Point[] => {
      let path = [corners[0]];
      for (let i = 1; i < corners.length; i++) {
        const [a, b] = [corners[i - 1], corners[i]];
        for (let k = 0; k < parts; k++) {
          const at = (u: number) => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });
          path = tracePath(empty(), path, at(k / parts), at((k + 1) / parts));
        }
      }
      return path;
    };
    assert.deepEqual(run(1), run(40));
    assert.equal(run(1).length, 1 + 7 + 3 + 6);
  });

  test("going back shortens the path and the border of the map stops it", () => {
    const path = [p(1, 1), p(2, 1), p(3, 1), p(4, 1)];
    assert.deepEqual(extendPath(path, p(2, 1)), path.slice(0, 2));
    assert.deepEqual(tracePath(empty(), [p(1, 1)], p(1, 1), { x: -3, y: 1 }), [p(1, 1), p(0, 1)]);
  });

  test("a straight path follows the closest of 8 directions", () => {
    assert.deepEqual(straightPath(empty(), p(5, 5), { x: 8.2, y: 7.7 }), [5, 6, 7, 8].map((n) => p(n, n)));
    assert.deepEqual(straightPath(empty(), p(5, 5), { x: 2.2, y: 5.6 }), [5, 4, 3, 2].map((x) => p(x, 5)));
    assert.deepEqual(straightPath(empty(), p(1, 1), { x: -4, y: -4 }), [p(1, 1), p(0, 0)]);
    assert.deepEqual(straightPath(empty(), p(1, 1), p(1, 1)), [p(1, 1)]);
  });

  test("a market is replaced by its entrance when the path can reach it", () => {
    const cells = [p(4, 4), p(5, 4), p(6, 4), p(4, 5), p(5, 5), p(6, 5)];
    const obs = empty({ buildings: [{ id: 1, pos: p(4, 4), cells, color: "red", pins: 0, overflowTicks: 0 }] });
    assert.deepEqual(aim(obs, p(6, 5)), p(4, 4));
    assert.deepEqual(aim(obs, p(5, 5), p(3, 4)), p(4, 4));
    assert.deepEqual(aim(obs, p(6, 5), p(7, 5)), p(6, 5));
    assert.deepEqual(aim(obs, p(8, 8)), p(8, 8));
  });
});

describe("plans agree with the core", () => {
  /** Plays random commands. Every plan must give the answer and the cost of the core. */
  function play(map: (typeof MAPS)[number], seed: number, rounds: number, errors: Map<string, number>): number {
    const random = numbers(seed);
    const session = new Session(createGame, { config: newConfig(map, seed), commands: [] });
    let accepted = 0;
    const count = (error: string | null) => {
      const name = error ? error.replace(/\d+/g, "#") : "accepted";
      errors.set(name, (errors.get(name) ?? 0) + 1);
      if (error) assert.doesNotMatch(explain(error), /[a-z]/i, error);
      else accepted++;
    };
    const check = (cmd: Command, expected: string | null) => {
      const result = session.apply(cmd);
      assert.equal(result.ok ? null : result.error, expected, JSON.stringify(cmd));
      count(expected);
    };
    const near = (c: Point, far: number) => p(c.x + random(far * 2 + 1) - far, c.y + random(far * 2 + 1) - far);
    for (let round = 0; round < rounds && session.observation.status === "playing"; round++) {
      const obs = session.observation;
      if (obs.stage2!.offer) { assert.ok(session.apply({ type: "choose", option: random(2) as 0 | 1 }).ok); continue; }
      const spots = [...obs.roads, ...obs.houses.map((h) => h.pos), ...obs.buildings.flatMap((b) => b.cells!), ...obs.stage2!.water];
      const spot = random(4) ? spots[random(spots.length)] : p(random(32), random(20));
      const kind = random(20);
      if (kind < 11) {
        let path = [spot];
        if (random(3)) for (let i = random(3); i >= 0; i--) path.push(...lineCells(path[path.length - 1], near(path[path.length - 1], 5)));
        else path = [spot, ...lineCells(spot, spots[random(spots.length)])];
        const house = obs.houses[random(obs.houses.length)];
        if (random(4) === 0) path = [house.pos, ...lineCells(house.pos, obs.buildings.find((b) => b.color === house.color)?.pos ?? spot)]; // so trucks drive
        if (random(30) === 0) path.push(p(random(32), random(20)));
        const plan = planRoad(obs, path);
        check({ type: "build", path }, plan.error);
        if (plan.error === null) {
          assert.equal(obs.tilesLeft - session.observation.tilesLeft, plan.tiles);
          assert.equal(obs.stage2!.inventory.bridge - session.observation.stage2!.inventory.bridge, plan.bridges);
        }
      } else if (kind < 13) {
        const onRoad = obs.cars.filter((c) => c.status !== "home");
        const start = onRoad.length > 0 && random(2) ? onRoad[0].pos : spot;
        const cells = [start, near(start, 1)].filter((c) => c.x >= 0 && c.y >= 0 && c.x < 32 && c.y < 20);
        const plan = planRemoval(obs, cells);
        if (plan.cells.length > 0) {
          check({ type: "remove", cells: plan.cells }, null);
          assert.equal(session.observation.tilesLeft - obs.tilesLeft, plan.cells.length);
        } else { // nothing is free, so the core rejects every cell
          for (const c of cells) assert.equal(session.apply({ type: "remove", cells: [c] }).ok, false);
          count(plan.error);
        }
      } else if (kind < 16) {
        const item = random(2) ? "light" : "roundabout";
        const at = obs.roads.length > 0 ? obs.roads[random(obs.roads.length)] : spot;
        check({ type: "place", item, at }, planControl(obs, item, at));
      } else if (kind < 18) {
        const to = obs.roads.length > 0 ? obs.roads[random(obs.roads.length)] : near(spot, 6);
        check({ type: "motorway", from: spot, to }, planMotorway(obs, spot, to));
      } else assert.ok(session.apply({ type: "step", ticks: 1 + random(120) }).ok);
    }
    // The saved log gives the same game.
    const saved = parseSave(saveText(session.log))!;
    assert.deepEqual(new Session(createGame, saved).observation, session.observation);
    return accepted;
  }

  test("random commands on all maps", () => {
    const errors = new Map<string, number>();
    let accepted = 0;
    for (const map of MAPS) for (let seed = 1; seed <= 12; seed++) accepted += play(map, seed, 700, errors);
    assert.ok(accepted > 500, `${accepted} accepted`);
    for (const part of ["may only be the first", "part of a building", "directly between", "between two water", "crosses the diagonal",
      "along the bridge", "start and end on land", "must be straight", "bridges, # left", "tiles, # left", "not neighbours", "outside the",
      "has car", "is an end of", "not a junction", "already has a", "blocks a roundabout", "no light", "no roundabout",
      "not a road on land", "already an end", "cells apart", "no motorway"]) {
      assert.ok([...errors.keys()].some((e) => e.includes(part)), `no random command met: ${part}`);
    }
  });

  test("a removal keeps cells under trucks and takes whole bridges", () => {
    const cells = [p(1, 1), p(2, 1), p(3, 1), p(4, 1), p(5, 1)];
    const obs = empty({
      roads: cells,
      cars: [{ id: 3, houseId: 1, color: "red", status: "toHome", pos: p(1, 1), from: null, progress: 0, waiting: 0, targetId: null }],
      stage2: { bridges: [{ id: 1, cells: [p(3, 1), p(4, 1)] }], motorways: [], controls: [], water: [], offer: null, map: "river",
        inventory: { bridge: 0, light: 0, roundabout: 0, motorway: 0 } },
    });
    assert.deepEqual(planRemoval(obs, [p(1, 1), p(2, 1), p(3, 1), p(9, 9)]), {
      cells: [p(2, 1), p(3, 1), p(4, 1)], error: "cell (1,1) has car 3 on it",
    });
    assert.deepEqual(planRemoval(obs, [p(9, 9)]), { cells: [], error: "cell (9,9) is not a road" });
  });
});

describe("texts", () => {
  test("numbers from the core are kept and an unknown text is shown", () => {
    assert.equal(explain("path needs 12 tiles, 5 left"), "Не хватает плиток: нужно 12, есть 5");
    assert.match(explain("motorway 2 has car 7 on it"), /магистрали 2 /);
    assert.match(explain("cell (1,2) is an end of motorway 4"), /магистраль 4/);
    assert.match(explain("something new"), /something new/);
  });

  test("Russian plural forms", () => {
    const tiles = (n: number) => plural(n, "плитка", "плитки", "плиток");
    assert.deepEqual([0, 1, 2, 5, 11, 12, 21, 22, 25, 111].map(tiles), ["0 плиток", "1 плитка", "2 плитки", "5 плиток", "11 плиток",
      "12 плиток", "21 плитка", "22 плитки", "25 плиток", "111 плиток"]);
  });

  test("the seed field", () => {
    assert.equal(readSeed("  ", 77), 77);
    assert.equal(readSeed(" 42 ", 77), 42);
    for (const text of ["abc", "1.5", "1e3", "99999999999999999999"]) assert.equal(readSeed(text, 77), null, text);
  });
});

describe("connections", () => {
  const farm = { id: 1, pos: p(1, 1), color: "red" as const }, market = (id: number, x: number, color: "red" | "blue") =>
    ({ id, pos: p(x, 1), color, pins: 0, overflowTicks: 0 });
  const road = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ a: p(from + i, 1), b: p(from + i + 1, 1) }));

  test("only a way to a market of the same color counts, and not through another object", () => {
    const wrong = findConnections(empty({ houses: [farm], buildings: [market(2, 5, "blue")], edges: road(1, 5) }));
    assert.equal(wrong.farms.size + wrong.markets.size, 0);
    const behind = findConnections(empty({ houses: [farm], buildings: [market(2, 5, "blue"), market(3, 8, "red")], edges: road(1, 8) }));
    assert.equal(behind.farms.size, 0);
    const good = findConnections(empty({ houses: [farm], buildings: [market(3, 5, "red")], edges: road(1, 5) }));
    assert.deepEqual(good.farms.get(1), [1, 2, 3, 4, 5].map((x) => p(x, 1)));
    assert.deepEqual([...good.markets], [3]);
  });

  test("a motorway connects, and the points of the way have no gaps", () => {
    const motorways = [{ id: 1, from: p(12, 1), to: p(2, 1), ticks: 20 }];
    const obs = empty({ houses: [farm], buildings: [market(3, 14, "red")], edges: [...road(1, 2), ...road(12, 14)], stage2: { motorways } as Observation["stage2"] });
    const way = findConnections(obs).farms.get(1)!;
    assert.deepEqual(way, [p(1, 1), p(2, 1), p(12, 1), p(13, 1), p(14, 1)]);
    const points = routePoints(way, 32, 20, motorways);
    assert.deepEqual([points[0], points[points.length - 1]], [p(1, 1), p(14, 1)]);
    points.slice(1).forEach((q, i) => assert.ok(Math.hypot(q.x - points[i].x, q.y - points[i].y) < 0.4));
  });
});

describe("rejections and results", () => {
  test("the cell in the way and the missing stock are read from the text of the core", () => {
    assert.deepEqual(errorCell("a house or building at (4,5) may only be the first or last cell"), p(4, 5));
    assert.deepEqual(errorCell("the diagonal (1,1) to (2,2) crosses the diagonal (2,1) to (1,2)"), p(2, 1));
    assert.equal(errorCell("path needs 12 tiles, 5 left"), null);
    assert.equal(shortage("path needs 12 tiles, 5 left"), "road");
    assert.equal(shortage("path needs 2 bridges, 1 left"), "bridge");
    for (const item of ["light", "roundabout", "motorway"]) assert.equal(shortage(`no ${item} in the inventory`), item);
    assert.equal(shortage("cell (1,1) is not a road"), null);
  });

  test("a win beats a loss, then time or oranges count", () => {
    const win = { won: true, score: 1000, tick: 7080 }, loss = { won: false, score: 900, tick: 6000 };
    assert.ok(isBetter(loss, undefined) && isBetter(win, loss) && !isBetter(loss, win) && !isBetter(win, win));
    assert.ok(isBetter({ ...win, tick: 7000 }, win) && isBetter({ ...loss, score: 901 }, loss));
    assert.equal(resultText(win), "победа за 11,8 недели");
    assert.equal(resultText({ ...loss, score: 752 }), "752 апельсина");
    assert.deepEqual(parseResults(JSON.stringify({ river: win, lake: { won: 1 }, moon: win })), { river: win });
    for (const text of [null, "", "{", "null", "5"]) assert.deepEqual(parseResults(text), {});
  });
});

describe("saved game", () => {
  test("single ticks are joined and the clock stops at the offer", () => {
    const session = new Session(createGame, { config: newConfig("river", 5), commands: [] });
    for (let i = 0; i < 600; i++) assert.ok(session.apply({ type: "step", ticks: 1 }).ok);
    assert.deepEqual(session.log.commands, [{ type: "step", ticks: 600 }]);
    assert.ok(session.observation.stage2!.offer);
    const waiting = new Session(createGame, parseSave(saveText(session.log))!); // a reload while the cards are shown
    assert.deepEqual(waiting.observation, session.observation);
    assert.equal(waiting.apply({ type: "step", ticks: 1 }).ok, false);
    for (const s of [session, waiting]) {
      assert.ok(s.apply({ type: "choose", option: 1 }).ok);
      assert.ok(s.apply({ type: "step", ticks: 3 }).ok);
    }
    assert.deepEqual(waiting.observation, session.observation);
    assert.deepEqual(waiting.log, session.log);
  });

  test("a rejected command is not recorded", () => {
    const session = new Session(createGame, { config: newConfig("lake", 1), commands: [] });
    assert.equal(session.apply({ type: "build", path: [p(0, 0)] }).ok, false);
    assert.deepEqual(session.log.commands, []);
  });

  test("a damaged save is refused", () => {
    const good = { version: 1, config: newConfig("delta", 3), commands: [] };
    assert.ok(parseSave(JSON.stringify(good)));
    for (const bad of [null, 5, {}, { ...good, version: 2 }, { ...good, commands: {} }, { ...good, config: { ...good.config, map: "moon" } },
      { ...good, config: { ...good.config, width: 9 } }, { ...good, config: { ...good.config, seed: "x" } }]) {
      assert.equal(parseSave(JSON.stringify(bad)), null, JSON.stringify(bad));
    }
    assert.equal(parseSave('{"version":1,'), null);
    assert.throws(() => new Session(createGame, { config: good.config, commands: [{ type: "unplace", at: p(1, 1) }] }));
  });
});

test("the replaced game is kept with its week and score", () => {
  const session = new Session(createGame, { config: newConfig("delta", 7), commands: [] });
  assert.equal(worthKeeping(session.observation), false, "a game that has not begun");
  session.apply({ type: "step", ticks: 5 });
  assert.equal(worthKeeping(session.observation), true);
  assert.equal(worthKeeping({ ...session.observation, status: "lost" }), false);
  const { tick, score, week } = session.observation, back = parseBackup(backupText(session.log, session.observation))!;
  assert.deepEqual([back.week, back.score, back.log.config.map], [week, score, "delta"]);
  assert.equal(new Session(createGame, back.log).observation.tick, tick);
  for (const text of [null, "", "{", "7", "{}", '{"log":{}}', saveText(session.log)]) assert.equal(parseBackup(text), null);
});

test("the eraser counts the roads that stay", () => {
  const roads = [p(1, 1), p(2, 1), p(3, 1), p(4, 1)], car = { id: 1, pos: p(2, 1) } as Observation["cars"][number];
  const stage2 = { bridges: [], motorways: [{ id: 1, from: p(4, 1), to: p(9, 1) }] } as unknown as Observation["stage2"];
  const obs = empty({ roads, cars: [car], stage2 }), { cells } = planRemoval(obs, [...roads, p(5, 1)]);
  assert.deepEqual(cells, [p(1, 1), p(3, 1)]);
  assert.equal(lockedText(obs, [...roads, p(5, 1)], cells), "занято грузовиками: 1, концы магистралей: 1");
  assert.equal(lockedText(empty({ roads }), roads, roads), "");
});
