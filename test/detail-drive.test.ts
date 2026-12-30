// The motion of trucks: distance to the core, bends, trucks inside each other, the queue, and what happens after a jump.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command, MapName, Observation, Point } from "../src/types.ts";
import { Drive } from "../viewer/detail/drive.ts";
import type { DrivePose, Moment } from "../viewer/detail/drive.ts";
import { FarmMemory } from "../viewer/detail/farms.ts";
import { TruckMemory } from "../viewer/detail/trucks.ts";
import { Effects } from "../viewer/effects.ts";
import { Life } from "../viewer/life.ts";
import { isFar, key, LANE, lotBox, onCurve, RoadGraph, TRUCK, truckOverlap } from "../viewer/geometry.ts";
import { configFor, Player } from "./core-fixtures/player.ts";

/** A bot game with motorways, one observation per tick after `from`. */
function record(map: MapName, seed: number, from: number, to: number): { player: Player; ticks: Observation[] } {
  const p = new Player(configFor(map, seed)), ticks: Observation[] = [];
  let o = p.game.observe(), placed = 0;
  while (o.status === "playing" && o.tick < to) {
    p.choose(placed < 4 ? ["bridge", "motorway", "roundabout", "light"] : ["bridge", "roundabout", "light", "motorway"]);
    if (o.tick % 20 === 0) {
      p.connect(); p.placeControls(); o = p.game.observe();
      if (o.stage2!.inventory.motorway > 0) {
        const wet = new Set(o.stage2!.water.map(key)), pairs: { d: number; from: Point; to: Point }[] = [];
        const near = (h: Point): Point[] => o.roads.filter((r) => Math.max(Math.abs(r.x - h.x), Math.abs(r.y - h.y)) === 1 && !wet.has(key(r)));
        for (const h of o.houses) for (const b of o.buildings) {
          const d = Math.hypot(h.pos.x - b.pos.x, h.pos.y - b.pos.y);
          if (h.color === b.color && d > 7) for (const f of near(h.pos)) for (const t of near(b.pos)) pairs.push({ d, from: f, to: t });
        }
        pairs.sort((a, b) => b.d - a.d);
        for (const { from: f, to: t } of pairs) {
          const cmd: Command = { type: "motorway", from: f, to: t };
          if (p.game.apply(cmd).ok) { p.commands.push(cmd); placed++; break; }
        }
      }
    }
    if (p.game.observe().stage2!.offer) continue;
    p.do({ type: "step", ticks: 1 }); o = p.game.observe();
    if (o.tick > from) ticks.push(o);
  }
  return { player: p, ticks };
}
const share = (list: number[], part: number): number => { const all = [...list].sort((a, b) => a - b); return all[Math.min(all.length - 1, Math.floor(all.length * part))]; };
const turned = (a: number, b: number): number => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) * 180 / Math.PI;

/** How far a point is off the asphalt. */
function ground(o: Observation, graph: RoadGraph): (x: number, y: number) => number {
  const lots = o.buildings.map(lotBox), rings = o.stage2!.controls.filter((c) => c.item === "roundabout").map((c) => c.at), lines = new Map<string, number[][]>();
  const add = (c: Point, list: number[][]): void => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const at = `${c.x + dx},${c.y + dy}`; lines.set(at, [...(lines.get(at) ?? []), ...list]); }
  };
  for (const c of o.roads) for (const n of graph.neighbours(c)) {
    if (isFar(c, n)) continue;
    const m = { x: (c.x + n.x) / 2, y: (c.y + n.y) / 2 }, other = graph.through(c, n), list: number[][] = [];
    if (other && !isFar(c, other)) {
      const q = { x: (c.x + other.x) / 2, y: (c.y + other.y) / 2 };
      for (let i = 0; i < 12; i++) { const a = onCurve(m, c, q, i / 12), b = onCurve(m, c, q, (i + 1) / 12); list.push([a.x, a.y, b.x, b.y]); }
    } else list.push([c.x, c.y, m.x, m.y]);
    add(c, list);
  }
  for (const b of [...o.houses, ...o.buildings]) for (const n of graph.neighbours(b.pos)) add(n, [[b.pos.x, b.pos.y, n.x, n.y]]);
  return (x, y) => {
    let off = Infinity;
    for (const [ax, ay, bx, by] of lines.get(`${Math.round(x)},${Math.round(y)}`) ?? []) {
      const u = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
      off = Math.min(off, Math.hypot(x - ax - (bx - ax) * u, y - ay - (by - ay) * u) - 0.25);
    }
    for (const l of lots) off = Math.min(off, Math.hypot(Math.max(l.x + 0.11 - x, x - l.x - l.w + 0.11, 0), Math.max(l.y + 0.11 - y, y - l.y - l.h + 0.11, 0)));
    for (const r of rings) off = Math.min(off, Math.hypot(x - r.x, y - r.y) - 0.665);
    return Math.max(0, off);
  };
}

/** How deep two trucks lie in each other, in cells. A rim of 12 % does not count. */
function depth(a: DrivePose, b: DrivePose): number {
  const l = TRUCK.length * 0.44, w = TRUCK.width * 0.44, dx = b.x - a.x, dy = b.y - a.y;
  let deep = Infinity;
  for (const at of [a.angle, a.angle + Math.PI / 2, b.angle, b.angle + Math.PI / 2]) {
    const c = Math.cos(at), s = Math.sin(at), half = (p: DrivePose): number => l * Math.abs(Math.cos(p.angle - at)) + w * Math.abs(Math.sin(p.angle - at));
    deep = Math.min(deep, half(a) + half(b) - Math.abs(dx * c + dy * s));
  }
  return Math.max(0, deep);
}

interface Result { deep: number; lane: number; longest: number; spin: number[]; behind: number[]; road: number[]; leave: number[]; fast: number; overlap: number; lotOff: number; change: number[]; jump: number; moments: Moment[] }
/** Plays the ticks at 60 pictures per second and measures what is drawn. */
function measure(ticks: Observation[], speed: number): Result {
  const drive = new Drive(), meets = new Map<string, { from: number; last: number; lane: boolean }>(), out: Result = { deep: 0, lane: 0, longest: 0, spin: [], behind: [], road: [], leave: [], fast: 0, overlap: 0, lotOff: 0, change: [], jump: 0, moments: [] };
  drive.pace = speed;
  let last = new Map<number, DrivePose>(), clock = ticks[0].tick - 1, frames = 0, seen = 0, trucks = 0, pairs = 0, fast = 0, inLot = 0, off = 0;
  let map = "", graph = new RoadGraph(ticks[0]), asphalt = ground(ticks[0], graph);
  const per = speed / 6;
  for (const o of ticks) {
    const now = `${o.edges.length} ${o.houses.length} ${o.buildings.length} ${o.stage2!.controls.length} ${o.stage2!.motorways.length} ${JSON.stringify(o.roads)}`;
    if (now !== map) { map = now; graph = new RoadGraph(o); asphalt = ground(o, graph); }
    drive.observe(o, graph);
    out.moments.push(...drive.happened(o.tick - 1, o.tick));
    const warm = o.tick > ticks[0].tick + 30, houses = new Set(o.houses.map((h) => key(h.pos))), markets = new Set(o.buildings.map((b) => key(b.pos))), toHome = new Set(o.cars.filter((c) => c.status === "toHome").map((c) => c.id));
    for (; clock < o.tick - 1e-9; clock += per, frames++) {
      const poses = drive.poses(clock), open: DrivePose[] = [], ids: number[] = [];
      for (const [id, p] of poses) {
        const cell = `${Math.round(p.x)},${Math.round(p.y)}`, was = last.get(id);
        const home = houses.has(cell);
        if (home && Math.hypot(p.x - Math.round(p.x), p.y - Math.round(p.y)) < 0.25) continue; // under the roof
        if (p.fade === 1 && !home) { open.push(p); ids.push(id); }
        if (warm) seen++;
        if (!warm || !was) continue;
        const far = Math.hypot(p.x - was.x, p.y - was.y) / per, rate = turned(was.angle, p.angle) / per * speed * 10;
        out.jump = Math.max(out.jump, far);
        out.spin.push(turned(was.angle, p.angle));
        if (rate > 360) fast++;
        out.change.push(Math.abs(p.speed - was.speed) / per);
        if (toHome.has(id) && far > 0.005 && o.buildings.some((b) => Math.hypot(b.pos.x - p.x, b.pos.y - p.y) < 0.9)) out.leave.push(rate);
        if (markets.has(cell) && p.height === 0) {
          inLot++;
          const c = Math.cos(p.angle), s = Math.sin(p.angle);
          if ([[0.2, 0.105], [0.2, -0.105], [-0.2, 0.105], [-0.2, -0.105]].some(([u, w]) => asphalt(p.x + u * c - w * s, p.y + u * s + w * c) > 0.045)) off++;
        }
      }
      last = poses;
      if (warm) for (let i = 0; i < open.length; i++) for (let j = 0; j < i; j++) {
        const a = open[i], b = open[j];
        if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) > 0.85 || Math.abs(a.height - b.height) > 0.5 || depth(a, b) <= 0.08) continue;
        const pair = `${ids[i]} ${ids[j]}`, lane = Math.cos(a.angle - b.angle) > 0.8;
        let m = meets.get(pair);
        if (!m || clock - m.last > 10) { meets.set(pair, m = { from: clock, last: clock, lane }); out.deep++; if (lane) out.lane++; }
        m.last = clock;
        out.longest = Math.max(out.longest, clock - m.from + per);
      }
      if (!warm || (speed === 1 && frames % 6 > 0)) continue;
      trucks += open.length;
      for (let i = 0; i < open.length; i++) for (let j = 0; j < i; j++) {
        const a = open[i], b = open[j];
        if (Math.abs(a.x - b.x) < 0.7 && Math.abs(a.y - b.y) < 0.7 && (a.height > 0) === (b.height > 0) && truckOverlap(a, b) > 0.06) pairs++;
      }
    }
    if (warm) for (const c of o.cars) if (drive.pose(c.id, o.tick)) {
      const late = drive.behind(c.id);
      out.behind.push(late);
      if (!drive.onMotorway(c.id)) out.road.push(late);
    }
  }
  out.fast = 100 * fast / seen; out.overlap = 100 * pairs / trucks; out.lotOff = 100 * off / Math.max(1, inLot);
  return out;
}

// ---- Targets, in the crowded week 12 ----
const GAMES: [MapName, number, number][] = [["river", 4, 20], ["delta", 3, 8], ["lake", 7, 36]]; // map, seed, and the most pairs of trucks that may lie in each other
const games = new Map<string, Observation[]>();
const game = (map: MapName, seed: number): Observation[] => { const name = `${map}${seed}`; if (!games.has(name)) games.set(name, record(map, seed, 6500, 7050).ticks); return games.get(name)!; };

for (const [map, seed, before] of GAMES) test(`${map} ${seed}: trucks keep every target at 1x, 2x, 4x and 8x`, () => {
  for (const speed of [1, 2, 4, 8]) {
    const r = measure(game(map, seed), speed), what = `${map} at ${speed}x`;
    assert.ok(share(r.behind, 0.95) <= 1.3, `${what}: ${share(r.behind, 0.95)} cells behind`);
    assert.ok(share(r.road, 1) <= 4, `${what}: ${share(r.road, 1)} cells behind on a road`);
    assert.ok(share(r.behind, 1) <= 4.2, `${what}: ${share(r.behind, 1)} cells behind, with motorways`);
    if (speed === 1) assert.ok(share(r.leave, 0.95) < 300, `${what}: ${share(r.leave, 0.95)} degrees a second at a market`);
    if (speed === 2) assert.ok(r.fast <= 10.5, `${what}: ${r.fast} % of pictures with a fast turn`);
    assert.ok(share(r.spin, 0.99) <= 45 && share(r.spin, 1) <= 80, `${what}: ${share(r.spin, 1)} degrees in one picture`);
    assert.ok(r.deep <= before && r.lane <= 8, `${what}: ${r.deep} pairs of trucks in each other, ${r.lane} in one lane`);
    assert.ok(r.overlap < 3.1, `${what}: ${r.overlap} overlaps per 100 trucks`);
    assert.ok(r.lotOff <= (speed === 8 ? 0.2 : 0), `${what}: wheels outside a market in ${r.lotOff} % of pictures`);
    assert.ok(share(r.change, 1) <= 0.65 && share(r.change, 0.99) <= 0.28, `${what}: the speed jumps, ${share(r.change, 1)} and ${share(r.change, 0.99)}`);
    assert.ok(r.jump < 1.2, `${what}: a truck jumps ${r.jump} cells in a tick`);
  }
});

test("trucks on the road seldom lie in each other, and never for long", () => {
  const p = new Player(configFor("lake", 7005)), drive = new Drive(), since = new Map<string, number>();
  let trucks = 0, pairs = 0;
  for (let o = p.game.observe(); o.status === "playing" && o.tick < 5400; o = p.game.observe()) {
    if (o.tick % 20 === 0) { p.connect(); p.placeControls(); }
    p.choose();
    p.do({ type: "step", ticks: 1 });
    const { tick, houses, buildings } = o = p.game.observe();
    if (tick <= 3600) continue;
    drive.observe(o);
    const fixed = new Set([...houses, ...buildings].map((x) => key(x.pos))), now = new Set<string>();
    const out = [...drive.poses(tick)].filter(([, q]) => !fixed.has(`${Math.round(q.x)},${Math.round(q.y)}`));
    trucks += out.length;
    out.forEach(([a, q], i) => { for (const [b, r] of out.slice(0, i)) if ((q.height > 0) === (r.height > 0) && truckOverlap(q, r) > 0.05) now.add(`${a} ${b}`); });
    pairs += now.size;
    for (const pair of since.keys()) if (!now.has(pair)) since.delete(pair);
    for (const pair of now) {
      since.set(pair, since.get(pair) ?? tick);
      assert.ok(tick - since.get(pair)! < 10, `${pair} for ${tick - since.get(pair)!} ticks at ${tick}`);
    }
  }
  assert.ok(trucks > 10_000, `${trucks}`);
  assert.ok(pairs / trucks < 0.01, `${pairs} pairs of ${trucks} trucks`);
});

// ---- One truck ----
test("a load leaves the truck while it stands, once for every orange that the core counted", () => {
  const drive = new Drive(), stopped = new Map<number, number>();
  let unloads = 0, scored = 0;
  const list = game("river", 4), first = list[0].score;
  const last = new Map<number, Moment>();
  for (const o of list) {
    drive.observe(o);
    for (const m of drive.happened(o.tick - 1, o.tick)) {
      const was = last.get(m.carId);
      if (was) assert.notEqual(m.kind, was.kind, `truck ${m.carId}: ${m.kind} twice, at ${was.tick} and ${m.tick}`);
      if (was?.kind === "home") assert.equal(m.kind, "start");
      last.set(m.carId, m);
      if (m.kind === "stop") stopped.set(m.carId, m.tick);
      if (m.kind === "leave") stopped.delete(m.carId);
      if (m.kind !== "unload") continue;
      unloads++;
      assert.ok(m.tick - stopped.get(m.carId)! >= 0.55 && m.tick - stopped.get(m.carId)! < 1, "the load leaves right after the stop");
      const before = drive.pose(m.carId, m.tick - 0.01)!, after = drive.pose(m.carId, m.tick + 0.01)!;
      if (m.tick - 0.01 > o.tick - 1 && m.tick + 0.01 < o.tick) {
        assert.ok(before.loaded && !after.loaded, "the pose loses its load at the same moment");
        assert.equal(before.stage, "unloading"); assert.equal(before.speed, 0);
        assert.deepEqual([m.x, m.y], [before.x, before.y]);
      }
    }
    scored = o.score - first;
  }
  assert.ok(scored > 50 && Math.abs(scored - unloads) <= 12, `${scored} oranges counted, ${unloads} unloaded`); // the difference is on its way in or out at the ends
});

test("trucks start one after another when a queue begins to move", () => {
  // One market, a straight road, three trucks that stop behind each other.
  const base = game("river", 4)[0], at = (x: number): Point => ({ x, y: 5 });
  const world = { ...base, houses: [], buildings: [{ ...base.buildings[0], pos: at(12), cells: [at(12)] }], roads: [], edges: Array.from({ length: 11 }, (_, i) => ({ a: at(i + 1), b: at(i + 2) })), stage2: { ...base.stage2!, controls: [], motorways: [], bridges: [], water: [] } } as Observation;
  const drive = new Drive(), starts = new Map<number, number>();
  for (let tick = 1; tick <= 60; tick++) {
    const cars = [0, 1, 2].map((id) => { // all go on in the same tick 30
      const step = Math.max(0, tick - 30), cell = 6 - id + Math.floor(step / 5);
      return { ...base.cars[0], id, status: "toBuilding" as const, motorway: null, targetId: world.buildings[0].id, pos: at(Math.min(11, cell)), from: at(Math.min(10, cell - 1)), progress: tick < 30 ? Math.min(5, tick) : step % 5, waiting: tick < 30 && tick > 5 ? tick - 5 : 0 };
    });
    drive.observe({ ...world, tick, cars });
    if (tick > 30) for (const id of [0, 1, 2]) for (let f = 0; f < 5; f++) if (!starts.has(id) && drive.pose(id, tick - 1 + f / 5)!.speed > 0.02) starts.set(id, tick - 1 + f / 5);
  }
  const [a, b, c] = [0, 1, 2].map((id) => starts.get(id)!);
  assert.ok(b - a >= 0.4 && c - b >= 0.4 && c - a < 8, `starts at ${a}, ${b} and ${c}`);
});

// ---- What answers to the drawn trucks ----
const doorsOf = (farms: FarmMemory, id: number): { open: boolean }[] => farms.get(id)!.doors;
test("doors are open while a truck passes them, dust rises once for every start, fruit is picked at the start", () => {
  const drive = new Drive(), farms = new FarmMemory(), trucks = new TruckMemory(), list = game("river", 4);
  let passes = 0, shut = 0, starts = 0, puffs = 0, picks = 0;
  const known = new Set<object>(), picked = new Set<object>();
  for (const [i, o] of list.entries()) {
    drive.observe(o); trucks.observe(o, drive); farms.observe(o, o.tick / 10, drive);
    if (i < 30) { for (const p of (trucks as any).dust) known.add(p); for (const h of o.houses) for (const p of farms.get(h.id)!.picks) picked.add(p); continue; }
    starts += drive.news.filter((m) => m.kind === "start").length;
    for (const p of (trucks as any).dust) if (!known.has(p)) { known.add(p); puffs++; }
    for (const h of o.houses) {
      for (const p of farms.get(h.id)!.picks) if (!picked.has(p)) { picked.add(p); picks++; }
      o.cars.filter((c) => c.houseId === h.id).forEach((c, slot) => {
        const p = drive.pose(c.id, o.tick);
        assert.equal(farms.get(h.id)!.trucks[slot].away, p !== null, "the farm agrees with the picture");
        if (!p || Math.hypot(p.x - h.pos.x, p.y - h.pos.y) > 0.5) return;
        passes++;
        if (!doorsOf(farms, h.id)[slot].open) shut++;
      });
    }
  }
  assert.ok(passes > 200, `${passes}`);
  assert.equal(shut, 0);
  assert.ok(starts > 50 && Math.abs(starts - puffs) <= 8 && Math.abs(starts - picks) <= 2, `${starts} starts, ${puffs} puffs, ${picks} picks`); // the last ones are still on their way
});

test("every counted orange flies once, from a truck that stands at its market", () => {
  const life = new Life(), effects = new Effects(), list = game("delta", 3);
  let landed = 0, held = 0, far = 0;
  list.forEach((o, i) => {
    life.see(o, i / 10);
    if (i === 0) return;
    const was = new Set(effects.flights);
    effects.see(list[i - 1], o, i * 100, (id) => life.drive.pose(id, o.tick), (id) => life.drive.pose(id, o.tick)?.loaded ?? false);
    for (const f of effects.flights) if (!was.has(f)) {
      const b = lotBox(o.buildings.find((x) => x.id === f.delivery.buildingId)!);
      if (f.from.x < b.x || f.from.x > b.x + b.w || f.from.y < b.y || f.from.y > b.y + b.h) far++;
    }
    held = Math.max(held, ...o.buildings.map((b) => effects.held(b.id)));
    landed += effects.expire(i * 100).length;
    assert.equal(landed + effects.airborne, o.score - list[0].score);
  });
  assert.ok(landed > 50 && held > 0);
  assert.equal(far, 0);
});

// ---- Any order of calls ----
const text = (m: Map<number, DrivePose>): string => JSON.stringify([...m]);
test("the same observations give the same pictures, whatever was asked before", () => {
  const list = game("lake", 7).slice(0, 200), a = new Drive(), b = new Drive();
  for (const o of list) {
    a.observe(o, new RoadGraph(o));
    for (let i = 0; i < 7; i++) a.poses(o.tick - 1 + i / 7);
    b.observe(o); b.observe(o); // a command between two ticks, or a pause
    assert.equal(text(a.poses(o.tick - 0.3)), text(b.poses(o.tick - 0.3)));
  }
  const last = list.at(-1)!, still = text(a.poses(last.tick));
  for (let i = 0; i < 50; i++) a.observe(last);
  assert.equal(text(a.poses(last.tick)), still, "nothing moves in a pause");
});

test("after a jump or a reload every truck is at its place in the core", () => {
  const list = game("delta", 3), drive = new Drive();
  for (const o of list.slice(0, 60)) drive.observe(o);
  for (const o of [list[300], list[20], list[500]]) { // forward, back and forward again
    drive.observe(o);
    const fresh = new Drive();
    fresh.observe(o);
    assert.equal(text(drive.poses(o.tick)), text(fresh.poses(o.tick)), "nothing of the old time is left");
    assert.equal(drive.happened(-Infinity, o.tick - 2).length, 0);
    for (const c of o.cars) {
      const p = drive.pose(c.id, o.tick);
      if (c.from === null && !c.motorway) { assert.equal(p, null); continue; }
      if (!p || c.motorway || isFar(c.from!, c.pos)) continue;
      assert.ok(Math.hypot(p.x - c.pos.x, p.y - c.pos.y) < 2, `truck ${c.id} is ${Math.hypot(p.x - c.pos.x, p.y - c.pos.y)} cells away`);
    }
  }
});

test("roads and trucks may disappear", () => {
  const { player: p } = record("river", 4, 2990, 3000), drive = new Drive(), poses: DrivePose[] = [];
  let removed = 0, last = new Map<number, DrivePose>(), jump = 0;
  for (let i = 0; i < 400; i++) {
    p.choose(["bridge", "roundabout", "light", "motorway"]);
    if (i % 10 === 5) {
      const o = p.game.observe(), cell = o.roads[(i * 7) % o.roads.length], m = o.stage2!.motorways[0];
      if (p.game.apply({ type: "remove", cells: [cell] }).ok) removed++;
      if (i === 205 && m) p.game.apply({ type: "removeMotorway", id: m.id });
      drive.observe(p.game.observe());
    }
    if (p.game.observe().status !== "playing") break;
    p.do({ type: "step", ticks: 1 });
    const o = p.game.observe();
    drive.observe(o);
    const now = drive.poses(o.tick);
    for (const [id, q] of now) {
      assert.ok([q.x, q.y, q.angle, q.cab, q.speed].every(Number.isFinite) && q.fade >= 0 && q.fade <= 1, `truck ${id}: ${JSON.stringify(q)}`);
      const was = last.get(id);
      if (was && was.fade === 1 && q.fade === 1) jump = Math.max(jump, Math.hypot(q.x - was.x, q.y - was.y));
    }
    poses.push(...now.values()); last = now;
  }
  assert.ok(removed > 5 && poses.length > 200, `${removed} cells removed, ${poses.length} poses`);
  assert.ok(jump < 1.2, `a truck jumps ${jump} cells`);
  // The core forgets every truck: the next picture shows none, and no load is lost.
  const o = p.game.observe(), gone = drive.poses(o.tick);
  drive.observe({ ...o, tick: o.tick + 1, cars: [] });
  assert.ok(gone.size > 0);
  assert.equal(drive.poses(o.tick + 1).size, 0);
  assert.equal(drive.behind([...gone.keys()][0]), 0);
});

test("a game without the second stage and an empty map work", () => {
  const { stage2: _, ...plain } = game("river", 4)[0], drive = new Drive();
  drive.observe({ ...plain, cars: plain.cars.filter((c) => !c.motorway && !(c.from && isFar(c.from, c.pos))) } as Observation);
  assert.ok(drive.poses(plain.tick).size > 0);
  drive.observe({ ...plain, tick: plain.tick + 1, houses: [], buildings: [], roads: [], edges: [], cars: [] } as Observation);
  assert.equal(drive.poses(plain.tick + 1).size, 0);
});

test("the calm version keeps the way and leaves out the turn of the cab", () => {
  const drive = new Drive();
  let turns = 0;
  for (const o of game("lake", 7).slice(0, 40)) {
    drive.observe(o);
    const calm = drive.poses(o.tick, true);
    for (const [id, p] of drive.poses(o.tick)) {
      const q = calm.get(id)!;
      assert.equal(q.cab, q.angle); assert.deepEqual([q.x, q.y, q.angle, q.stage], [p.x, p.y, p.angle, p.stage]);
      if (Math.abs(p.cab - p.angle) > 0.05) turns++;
      assert.ok(Math.abs(p.cab - p.angle) <= Math.PI / 18 + 1e-9);
    }
  }
  assert.ok(turns > 20);
});

test("a picture with 70 trucks is cheap", () => {
  const list = game("river", 4), drive = new Drive();
  for (const o of list.slice(0, 200)) drive.observe(o);
  const start = performance.now();
  let pictures = 0, most = 0;
  for (const o of list.slice(200, 500)) { drive.observe(o); for (let i = 0; i < 6; i++, pictures++) most = Math.max(most, drive.poses(o.tick - 1 + i / 6).size); }
  const each = (performance.now() - start) / pictures;
  assert.ok(most >= 40, `${most} trucks`);
  assert.ok(each < 1.5, `${each} ms`); // about 0.1 ms alone, the limit leaves room for other work on the computer
});

test("the loop at a market stays inside, with the lot on every side of the entrance", () => {
  const base = game("river", 4)[0], pos = { x: 10, y: 10 }, wrong: string[] = [], rates: number[] = [];
  let loops = 0;
  const lots: Point[][] = [];
  for (const [w, h] of [[2, 3], [3, 2]]) for (let dx = 0; dx < w; dx++) for (let dy = 0; dy < h; dy++) lots.push(Array.from({ length: w * h }, (_, i) => ({ x: pos.x - dx + i % w, y: pos.y - dy + Math.floor(i / w) })));
  const ways = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  for (const cells of lots) for (const come of ways) for (const go of ways) {
    const inside = new Set(cells.map(key)), at = ([dx, dy]: number[], n: number): Point => ({ x: pos.x + dx * n, y: pos.y + dy * n });
    if ([come, go].some((d) => [1, 2, 3].some((n) => inside.has(key(at(d, n)))))) continue;
    const line = (d: number[]) => [1, 2, 3].map((n) => ({ a: at(d, n - 1), b: at(d, n) })), edges = come === go ? line(come) : [...line(come), ...line(go)];
    const market = { ...base.buildings[0], pos, cells }, roads = edges.map((e) => e.b);
    const world = { ...base, houses: [], buildings: [market], roads, edges, stage2: { ...base.stage2!, controls: [], motorways: [], bridges: [], water: [] } } as Observation;
    const asphalt = ground(world, new RoadGraph(world)), box = lotBox(market), drive = new Drive(), path = [at(come, 3), at(come, 2), at(come, 1), pos, at(go, 1), at(go, 2), at(go, 3)];
    const long = (i: number): number => (path[i].x !== path[i - 1].x && path[i].y !== path[i - 1].y ? 7 : 5);
    let i = 1, progress = 0, last: DrivePose | null = null, stops = 0, unloads = 0;
    for (let tick = 1; i < path.length; tick++) {
      drive.observe({ ...world, tick, cars: [{ ...base.cars[0], id: 1, motorway: null, status: i < 3 ? "toBuilding" : "toHome", targetId: i < 3 ? market.id : null, pos: path[i], from: path[i - 1], progress, waiting: 0 }] });
      for (const m of drive.happened(tick - 1, tick)) {
        if (m.kind === "stop") stops++;
        if (m.kind !== "unload") continue;
        unloads++;
        if (m.x < box.x || m.x > box.x + box.w || m.y < box.y || m.y > box.y + box.h) wrong.push("unloads outside");
      }
      for (let f = 0; f < 6; f++) {
        const p: DrivePose = drive.pose(1, tick - 1 + f / 6)!, c = Math.cos(p.angle), s = Math.sin(p.angle);
        for (const u of [0.2, -0.2]) for (const w of [0.105, -0.105]) if (tick > 9 && asphalt(p.x + u * c - w * s, p.y + u * s + w * c) > 0.045) wrong.push(`wheel off: lot ${key(cells[0])} from ${come} to ${go} at ${p.x.toFixed(2)},${p.y.toFixed(2)}`);
        if (last && tick > 9 && p.speed > 0.005) rates.push(turned(last.angle, p.angle) * 60);
        last = p;
      }
      if (++progress >= long(i)) { progress = 0; i++; }
    }
    assert.deepEqual([stops, unloads], [1, 1], `lot ${key(cells[0])} from ${come} to ${go}`);
    loops++;
  }
  assert.ok(loops > 150, `${loops} loops`);
  assert.deepEqual([...new Set(wrong)].slice(0, 5), [], `${wrong.length} faults in ${loops} loops`);
  assert.ok(share(rates, 0.95) < 300, `${share(rates, 0.95)} degrees a second`);
});
