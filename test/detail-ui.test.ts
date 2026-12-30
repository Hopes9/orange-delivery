import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createGame } from "../src/core.ts";
import type { Building, Car, Observation, Point } from "../src/types.ts";
import { blockBox, key } from "../viewer/geometry.ts";
import { planRoad } from "../viewer/play.ts";
import {
  Camera, clampView, closeView, Fingers, fitView, layerShift, maxCell, panView, pinchView, toCell, TOUCH_CELL, toScreen, visible, zoomAt,
} from "../viewer/detail/camera.ts";
import type { Size, View } from "../viewer/detail/camera.ts";
import {
  along, edgeAlertAt, edgeAlerts, Guide, guidePath, guideText, isConnected, loadedTruckAt, marketText, placeBox, underWay, victoryOrange,
} from "../viewer/detail/hints.ts";
import {
  bestText, countTrips, crates, form, networkMark, parseBest, parseRecords, recordOf, recordText, rewardLines, sector, slices, tileState, toolHint, TripCounter, weekDays, weekText, withScore, COLORS,
} from "../viewer/detail/ui.ts";
import { configFor, Player } from "./core-fixtures/player.ts";

const GRID = { width: 32, height: 20 };
const PHONE: Size = { w: 390, h: 612 }; // the board of the layout at 390x844
const SIZES: Size[] = [{ w: 1220, h: 792 }, { w: 1008, h: 608 }, { w: 578, h: 378 }, PHONE];
const near = (a: number, b: number, by = 1e-6): void => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
const samePlace = (a: Point, b: Point): void => { near(a.x, b.x, 1e-6); near(a.y, b.y, 1e-6); };

describe("camera", () => {
  test("the whole map fits every board and touches one pair of sides", () => {
    for (const size of SIZES) {
      const v = fitView(size, GRID), a = toScreen(v, { x: -1, y: -1 }), b = toScreen(v, { x: 32, y: 20 });
      assert.ok(a.x >= -1e-6 && a.y >= -1e-6 && b.x <= size.w + 1e-6 && b.y <= size.h + 1e-6);
      near(Math.min(a.x, a.y), 0);
      assert.deepEqual(clampView(v, size, GRID), v);
    }
    near(fitView(PHONE, GRID).cell * 33, 390); // the full width of the phone
  });

  test("a phone reaches cells of 24 px and more, and starts there", () => {
    assert.ok(fitView(PHONE, GRID).cell < TOUCH_CELL);
    assert.ok(maxCell(PHONE, GRID) >= 2 * TOUCH_CELL);
    for (const points of [[], [{ x: 3, y: 8 }, { x: 13, y: 12 }], [{ x: 0, y: 0 }, { x: 31, y: 19 }]]) {
      assert.ok(closeView(points, PHONE, GRID).cell >= TOUCH_CELL);
    }
    const v = closeView([{ x: 3, y: 8 }, { x: 13, y: 12 }], PHONE, GRID), seen = visible(v, PHONE);
    assert.ok(seen.x < 2.5 && seen.x + seen.w > 13.5 && seen.y < 7.5 && seen.y + seen.h > 12.5);
  });

  test("zoom keeps the cell under the pointer, also when it stops at the limit", () => {
    const size = SIZES[0], start = zoomAt(fitView(size, GRID), { x: 600, y: 400 }, 1.7, size, GRID), at = { x: 640, y: 380 };
    for (const factor of [1.2, 1.4, 100]) samePlace(toCell(zoomAt(start, at, factor, size, GRID), at), toCell(start, at));
    near(zoomAt(start, at, 100, size, GRID).cell, maxCell(size, GRID));
    assert.deepEqual(zoomAt(start, at, 0.001, size, GRID), fitView(size, GRID));
  });

  test("the map cannot be lost: a pan stops at its edge, a side that fits stays in the middle", () => {
    const v: View = { cell: 24, x: -100, y: 5 };
    for (const [dx, dy] of [[1e4, 1e4], [-1e4, -1e4]]) {
      const p = panView(v, dx, dy, PHONE, GRID), seen = visible(p, PHONE);
      assert.ok(seen.x >= -1 - 1e-6 && seen.x + seen.w <= 32 + 1e-6);
      near(seen.y + seen.h / 2, 9.5); // 21 rows of 24 px are 504 px, less than 612
    }
  });

  test("two fingers keep the cells under them", () => {
    const v = closeView([{ x: 16, y: 10 }], PHONE, GRID);
    const before = [{ x: 150, y: 250 }, { x: 250, y: 350 }] as const, after = [{ x: 140, y: 240 }, { x: 270, y: 370 }] as const;
    const next = pinchView(v, before, after, PHONE, GRID);
    near(next.cell / v.cell, 1.3);
    for (const i of [0, 1]) samePlace(toCell(next, after[i]), toCell(v, before[i]));
    assert.ok(Number.isFinite(pinchView(v, [before[0], before[0]], after, PHONE, GRID).x)); // both fingers at one point
  });

  test("a shifted layer lands on the new view", () => {
    const from = { cell: 20, x: 30, y: 40 }, to = { cell: 31, x: -50, y: 7 }, s = layerShift(from, to), p = toScreen(from, { x: 5, y: 9 });
    samePlace({ x: p.x * s.scale + s.x, y: p.y * s.scale + s.y }, toScreen(to, { x: 5, y: 9 }));
  });

  test("one finger draws, two move the camera, and the finger that stays does not draw", () => {
    const f = new Fingers(), p = (x: number): Point => ({ x, y: 0 });
    assert.equal(f.press(1, p(0)), false);
    assert.equal(f.move(1, p(5)), null);
    assert.equal(f.press(2, p(20)), true);
    assert.deepEqual(f.move(2, p(30)), { before: [p(5), p(20)], after: [p(5), p(30)] });
    assert.equal(f.release(1), true);
    assert.equal(f.owns(2), true);
    assert.equal(f.move(2, p(40)), null);
    assert.equal(f.release(2), true);
    assert.equal(f.press(3, p(0)), false); // all fingers were up
    assert.equal(f.release(3), false);
    assert.equal(f.move(9, p(1)), null); // a mouse or an unknown finger
  });

  test("the camera follows the window, glides, and goes back to the whole map", () => {
    const c = new Camera(GRID);
    assert.equal(c.resize(PHONE), true);
    assert.equal(c.resize({ ...PHONE }), false);
    assert.equal(c.isWhole && c.isSmall, true);
    c.start([{ x: 16, y: 10 }]);
    assert.equal(c.isWhole, false);
    const middle = toCell(c.view, { x: PHONE.w / 2, y: PHONE.h / 2 });
    c.resize({ w: 390, h: 540 }); // the reward opens
    samePlace(toCell(c.view, { x: 195, y: 270 }), middle);
    c.toggle([], false);
    let frames = 0;
    while (c.step(1 / 60)) frames++;
    assert.ok(frames > 15 && frames < 30 && c.isWhole);
    assert.deepEqual(c.view, fitView(c.size, GRID));
    c.toggle([{ x: 3, y: 3 }], true); // calm: at once
    assert.equal(c.isWhole || c.step(1), false);
    c.focus({ x: 20, y: 12 }, true);
    near(toScreen(c.view, { x: 20, y: 12 }).x, 195);
    const wide = new Camera(GRID);
    wide.resize(SIZES[0]);
    wide.start([{ x: 1, y: 1 }]);
    assert.equal(wide.isWhole, true); // cells are large enough
    wide.toggle([], true);
    assert.ok(wide.view.cell > fitView(SIZES[0], GRID).cell * 1.3);
  });
});

test("the camera waits for the size of the board before it shows the first farm", () => {
  const c = new Camera(GRID), points = [{ x: 5, y: 2 }, { x: 12, y: 12 }];
  c.start(points);
  c.resize({ w: 562, h: 288 }); // a phone on its side with the bars of the browser
  assert.equal(c.isWhole, false);
  for (const p of points) { // both ends of the first road are on the board
    const at = toScreen(c.view, p);
    assert.ok(c.view.cell >= TOUCH_CELL && at.x > 12 && at.x < 550 && at.y > 12 && at.y < 276, JSON.stringify(at));
  }
  c.showAll();
  assert.deepEqual([c.isWhole, c.view], [true, fitView(c.size, GRID)]);
  c.start(points);
  c.showAll();
  c.resize({ w: 700, h: 400 });
  assert.equal(c.isWhole, true);
});

test("the trips of a reloaded game go on from the replay", () => {
  const car = (status: string): Observation => ({ cars: [{ id: 1, color: "red", status }] }) as unknown as Observation;
  const counter = new TripCounter({ red: 4, blue: 1, green: 0, yellow: 0, purple: 0 });
  counter.add(car("toBuilding"), car("toHome"));
  counter.add(car("toHome"), car("toHome"));
  assert.deepEqual([counter.trips.red, counter.trips.blue], [5, 1]);
});

const fresh = (map: "river" | "delta" | "lake" = "river", seed = 4): Observation => createGame(configFor(map, seed)).observe();
const late = new Player(configFor("river", 4));
late.play((o) => o.tick >= 3000, 25);
const lateObs = late.game.observe();

describe("hints", () => {
  test("the card of a market counts orders and trucks", () => {
    const b = { ...fresh().buildings[0], pins: 5 } as Building;
    const cars = [1, 2, 3].map((id) => ({ id, status: id < 3 ? "toBuilding" : "toHome", targetId: id < 3 ? b.id : null }) as Car);
    const obs = { ...fresh(), buildings: [b], cars };
    assert.equal(marketText(obs, b).line, "Заказы 5 из 6, в пути 2");
    assert.match(marketText(obs, { ...b, kind: "circle" }).title, /^Соковый цех/);
    assert.match(marketText(obs, { ...b, kind: "circle" }).line, /из 8/);
    for (const m of lateObs.buildings) assert.ok(underWay(lateObs, m.id) <= m.pins);
  });

  test("only a loaded truck near the pointer is found", () => {
    const car = lateObs.cars.find((c) => c.status === "toBuilding" && !c.motorway)!;
    const place = { x: 5.3, y: 7.1 }, places = new Map([[car.id, place]]);
    assert.equal(loadedTruckAt(lateObs, { x: 5.5, y: 7 }, places), car, "at its place on the screen");
    assert.equal(loadedTruckAt(lateObs, { x: -9, y: -9 }, places), null);
    assert.equal(loadedTruckAt(lateObs, place, new Map()), null, "still in the farm");
    assert.equal(loadedTruckAt({ ...lateObs, cars: lateObs.cars.filter((c) => c.status !== "toBuilding") }, place, places), null);
  });

  test("a label stays in the view and avoids what is taken", () => {
    const view = { x: 0, y: 0, w: 20, h: 10 }, size = { w: 3, h: 1 };
    for (const [x, y] of [[0, 0], [19, 0], [0, 9], [19, 9], [10, 5]]) {
      const spot = placeBox({ x, y, w: 1, h: 1 }, size, view, [], 0.2);
      assert.ok(spot.x >= 0 && spot.y >= 0 && spot.x + 3 <= 20 && spot.y + 1 <= 10);
    }
    const above = placeBox({ x: 10, y: 5, w: 1, h: 1 }, size, view, [], 0.2);
    assert.ok(above.y < 5);
    assert.ok(placeBox({ x: 10, y: 5, w: 1, h: 1 }, size, view, [above], 0.2).y > 5);
  });

  test("a full market outside the view has a sign at the edge, one inside has none", () => {
    const [b] = lateObs.buildings, obs = { ...lateObs, buildings: [{ ...b, overflowTicks: 9 }] }, block = blockBox(b);
    assert.deepEqual(edgeAlerts(obs, { x: -1, y: -1, w: 34, h: 22 }, 1), []);
    const view = { x: block.x + 6, y: block.y - 4, w: 8, h: 9 }, [sign] = edgeAlerts(obs, view, 1);
    near(sign.at.x, view.x + 1);
    assert.ok(sign.at.y > view.y && sign.at.y < view.y + view.h && Math.abs(sign.angle) > 2);
    assert.equal(edgeAlertAt(obs, view, sign.at, 1 / 30), b.id);
    assert.equal(edgeAlertAt(obs, view, { x: view.x + 7, y: sign.at.y }, 1 / 30), null);
    assert.deepEqual(edgeAlerts({ ...obs, buildings: [{ ...b, overflowTicks: 0, pins: 1 }] }, view, 1), []);
  });

  test("the route of the guide can be built on every map", () => {
    let found = 0;
    for (const map of ["river", "delta", "lake"] as const) for (let seed = 1; seed <= 12; seed++) {
      const obs = fresh(map, seed), path = guidePath(obs);
      if (!path) continue;
      found++;
      assert.equal(planRoad(obs, path).error, null);
      assert.ok(obs.houses.some((h) => key(h.pos) === key(path[0])) && obs.buildings.some((b) => key(b.pos) === key(path[path.length - 1])));
    }
    assert.ok(found >= 30, `${found} of 36`);
  });

  test("the guide says what happens next until the first delivery", () => {
    const p = new Player(configFor("river", 4)), look = (): Observation => p.game.observe();
    assert.match(guideText(look(), true)!, /^Проведите дорогу/);
    const path = guidePath(look())!;
    p.do({ type: "build", path: path.slice(0, 3) });
    assert.match(guideText(look(), true)!, /не доходит/);
    assert.equal(guideText({ ...look(), tilesLeft: 0 }, true), null); // the page shows that the eraser returns tiles
    assert.equal(isConnected(look()), false);
    p.do({ type: "build", path });
    assert.equal(isConnected(look()), true);
    assert.equal(guideText(look(), true), "Дорога готова. Запустите время.");
    assert.equal(guideText(look(), false), "Дорога готова. Первый заказ скоро придёт.");
    const said = new Set<string | null>();
    while (look().score === 0) { said.add(guideText(look(), false)); p.do({ type: "step", ticks: 1 }); }
    assert.ok(said.has("Грузовик везёт первые апельсины на рынок."));
    assert.equal(guideText(look(), false), null);
  });

  test("the route moves only in the first game, before the first road, and not when calm", () => {
    const g = new Guide(), obs = fresh();
    assert.equal(g.moves(obs, true, false), true);
    assert.equal(g.moves(obs, false, false) || g.moves(obs, true, true) || g.moves(lateObs, true, false), false);
  });

  test("an orange rolls the whole way", () => {
    const path = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }];
    assert.deepEqual(along(path, 0).at, path[0]);
    assert.deepEqual(along(path, 2).at, path[2]);
    assert.deepEqual(along(path, 4 / 7), { at: { x: 3, y: 1 }, passed: 4 });
  });

  test("60 oranges start above the view and end in it without lying on each other", () => {
    for (const view of [{ x: -1, y: -1, w: 33, h: 21 }, { x: 4, y: 0, w: 13, h: 20 }]) {
      const all = Array.from({ length: 60 }, (_, i) => victoryOrange(i, 4.5, view));
      for (const [i, a] of all.entries()) {
        assert.ok(victoryOrange(i, 0, view).y < view.y);
        assert.ok(a.x - a.r >= view.x - 1e-6 && a.x + a.r <= view.x + view.w + 1e-6 && a.y + a.r <= view.y + view.h + 1e-6);
        for (const b of all.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r * 1.98);
        assert.deepEqual(victoryOrange(i, Infinity, view), a); // still from then on
      }
    }
  });
});

describe("counters and texts", () => {
  test("a week has 7 days", () => {
    assert.deepEqual([0, 0.5 / 7, 1 / 7, 6.9 / 7, 1].map((s) => weekDays(s).day), [1, 1, 2, 7, 7]);
    assert.deepEqual([0, 1 / 7, 6.9 / 7, 1].map((s) => weekDays(s).left), [7, 6, 1, 0]);
    assert.equal(weekText(3, 0.5), "Неделя 3, день 4 из 7, до награды 4 дня");
    assert.equal(weekText(3, 1), "Неделя 3 закончилась");
  });

  test("the peel is a sector from the current time to the end", () => {
    assert.equal(sector(15, 1, 1), "");
    assert.match(sector(15, 0, 1), /^M0 -15/);
    assert.match(sector(10, 0.25, 1), /^M0 0L10\.00 -0\.00A10\.00 10\.00 0 1 1/);
    assert.match(sector(10, 0.75, 1), / 0 0 1 /);
  });

  test("crates, tiles and slices", () => {
    assert.deepEqual([0, 7, 10, 38].map((n) => crates(n).ripe), [0, 7, 0, 8]);
    assert.deepEqual([0, 9, 10, 99, 100, 763, 1000].map(crates).map((c) => [c.closed, c.fruits]), [[0, 0], [0, 0], [0, 1], [0, 9], [1, 0], [7, 6], [10, 0]]);
    assert.deepEqual([6, 5, 1, 0].map((n) => tileState(n).level), ["", "low", "low", "none"]);
    assert.match(tileState(0).note, /ластик вернёт плитки/);
    assert.deepEqual([249, 250, 499, 500, 999, 1000].map(slices), [0, 1, 1, 2, 2, 3]);
    assert.deepEqual([1, 2, 5, 11, 21, 112].map((n) => form(n, "мост", "моста", "мостов")), ["мост", "моста", "мостов", "мостов", "мост", "мостов"]);
  });

  test("a reward says what it is, what it is for and what the player has", () => {
    const stock = { inventory: { bridge: 1, light: 0, roundabout: 2, motorway: 3 }, tilesLeft: 24 };
    const bridge = rewardLines({ tiles: 20, item: "bridge", count: 1 }, stock);
    assert.deepEqual([bridge.title, bridge.more, bridge.have], ["Мост +1", "и плитки +20", "есть 1"]);
    assert.equal(rewardLines({ tiles: 20, item: "light", count: 2 }, stock).use, rewardLines({ tiles: 20, item: "roundabout", count: 1 }, stock).use, "both items work from 3 roads");
    assert.equal(rewardLines({ tiles: 0, item: "light", count: 2 }, stock).title, "Светофоры +2");
    const tiles = rewardLines({ tiles: 30, item: null, count: 0 }, stock);
    assert.deepEqual([tiles.title, tiles.more, tiles.have], ["Плитки +30", "", "есть 24"]);
  });

  test("best scores survive broken texts and only grow", () => {
    for (const text of [null, "", "{", "7", "null", "[]", '{"river":"5","delta":-1,"moon":3}']) assert.deepEqual(parseBest(text), {});
    const best = withScore(parseBest('{"river":300}'), "river", 200);
    assert.deepEqual(best, { river: 300 });
    assert.deepEqual(parseBest(JSON.stringify(withScore(best, "lake", 40))), { river: 300, lake: 40 });
  });

  test("a map card shows the running game, a lost game with no orange counts as played", () => {
    assert.deepEqual(bestText(undefined), { text: "ещё не играли", label: "Ещё не играли" });
    assert.equal(bestText(0).text, "лучший 0");
    assert.deepEqual(bestText(900, 809), { text: "сейчас 809", label: "Сейчас 809. Лучший счёт 900" });
  });

  test("a record is named by map, week, score and end, and the remembered list survives broken texts", () => {
    const record = recordOf(5, "delta", { ...lateObs, week: 13, score: 795, status: "lost" });
    assert.deepEqual(recordText(record), { title: "Дельта, неделя 13", line: "795 апельсинов", end: "Затор" });
    assert.deepEqual(parseRecords(JSON.stringify({ a: record, b: { week: 1 }, c: null })), { a: record });
    for (const text of [null, "", "{", "7", "[]"]) assert.deepEqual(parseRecords(text), {});
  });

  test("the trips of all networks add up to the score", () => {
    const trips = countTrips(createGame, late);
    assert.ok(lateObs.score > 50);
    assert.equal(Object.values(trips).reduce((a, b) => a + b, 0), lateObs.score);
    for (const c of COLORS) if (!lateObs.buildings.some((b) => b.color === c)) assert.equal(trips[c], 0);
  });

  test("every network has its own mark, a finger gets its own hint", () => {
    assert.equal(new Set(COLORS.map((c) => networkMark(c).replace(/fill="[^"]+"/, ""))).size, 5);
    for (const tool of ["road", "erase", "light", "roundabout", "motorway"] as const) assert.doesNotMatch(toolHint(tool, true), /мышью|Shift|Щ/);
  });
});

test("until the first road the farm and the market stay in sight in every size", () => {
  const c = new Camera(GRID), points = [{ x: 1, y: 2 }, { x: 29, y: 17 }];
  c.start(points, true);
  const seen = (): boolean => points.map((p) => toScreen(c.view, p)).every(({ x, y }) => x >= 0 && y >= 0 && x <= c.size.w && y <= c.size.h);
  for (const [w, h] of [[390, 630], [498, 312], [319, 323], [360, 526], [390, 630]]) { c.resize({ w, h }); assert.ok(seen(), `${w}x${h}`); }
  c.free();
  c.zoomBy(3, true);
  c.resize({ w: 498, h: 312 });
  assert.equal(seen(), false, "afterwards the view belongs to the player");
  const { place } = c;
  c.resize({ w: 390, h: 630 });
  c.place = place;
  assert.ok(Math.abs(c.place.at.x - place.at.x) < 1 && c.place.cell === place.cell);
});
