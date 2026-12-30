// How trucks drive. The core says which cell a truck may enter and when. Here every truck has a way with a length and
// drives along it with limited acceleration and braking, so its speed never jumps and it never slides sideways. No DOM.
// Units: cells and ticks. One tick is 0.1 s at speed 1x, so 0.2 cells per tick are 2 cells per second.
import { DIAGONAL_EXTRA_TICKS, MOTORWAY_TICKS_PER_CELL, TICKS_PER_CELL } from "../../src/types.ts";
import type { Car, Observation, Point } from "../../src/types.ts";
import { isFar, key, LANE, lotBox, middle, motorwayControl, onCurve, RoadGraph, ROUNDABOUT_LANE, samePoint, TRUCK } from "../geometry.ts";

// ---- Numbers ----
const CRUISE = 0.2, FASTEST = 0.34;      // speed on a road, and the most that a truck drives there to catch up
const RUSH = 0.1, DECK_RUSH = 0.2, LOT_RUSH = 1; // what a very late truck adds: on a road, on a motorway, and as a share at a market
const START = 0.06, START_LOADED = 0.046, HURRY = 1.2, HURRY_MORE = 4; // acceleration, and how much more of it a late truck uses
const BRAKE = 0.085, LATE_BRAKE = 0.155, HARD_BRAKE = 0.17; // the planned braking, that of a very late truck, and the most that is possible
const DECK = 0.62, DECK_START = 0.075, DECK_BRAKE = 0.1; // on a motorway
const LOT = 0.235, LOT_CREEP = 0.2;     // the least speed on the way to a counter, and at the counter for a very late truck
const TURN = 0.7, TURN_LOT = 0.48, SIDE = 0.1; // radians per tick on a road and at a market, and speed squared times the bend of the way
const QUICK_8X = 1.1, QUICK = 2.8, QUICK_2X = 1.5; // bends are this much faster at 8x, 4x and 2x
const SHARP = 6;                         // radians per cell, the sharpest turn of a truck
const GATE = 0.11, HOMEWARD = 0.3;       // speed through the door of a farm, and of the place that the core gives behind the last border
const CLOSE = 0.5;                       // a truck in free traffic drives this far behind the place that the core gives
const DWELL = 1.8, SHORT_DWELL = 1, LEAST_DWELL = 0.7, UNLOAD = 0.6; // ticks at the counter: on time, late, very late; and until the load leaves
const RING = ROUNDABOUT_LANE - 0.025, BAY = LANE; // radius around an island and around the counter
const AXLE = TRUCK.length * 0.224;       // from the middle of a truck to an axle
const STEP = 0.04, PARTS = 5;            // between the points of a way, and steps of the calculation in a tick
const AHEAD = 12, GRAIN = 0.12, FAR_GRAIN = 0.3; // places that a driver looks ahead, and the way between them, on a road and on a motorway
const BEFORE_LOT = 0.5;                  // a truck on its way to a market counts as this much later, because it loses time there
const PUSH = 0.24, PASSING = 6;          // speed of a very late truck, and the ticks in which one may drive past the truck that blocks it
const PATIENCE = 4, LATEST = 2.3, LATEST_IN_LANE = 2.4; // trucks that wait for each other do so after this many ticks, any other one when it stands this many cells behind the core
const WAIT = 0.33, NARROW = 0.5;         // a truck stops this far before a junction, and before one with a sharp arm beside it
const SPACE = 0.1, BOX = 0.8;            // room in front of the place that another truck needs, and from a stop line to such a place: it waits at the line
const MEMORY = 24, KEEP = 20;            // ticks for which places of the core and moments are kept
const FADE = 2;                          // ticks in which a truck disappears that the core took away
const CAB_LEAD = Math.PI / 18;           // the most that the cab turns ahead of the bed
const SOFT_2X = 0.18, SOFT_4X = 0.35, SOFT_8X = 0.5; // at these paces a corner is cut from this far before it to this far behind it
const SPIN = 24 * Math.PI / 180 * 6, LOT_SPIN = 45 * Math.PI / 180 * 6; // the most that a truck turns, in radians per 0.1 s of real time: 24 and 45 degrees in a picture
const LOT_SLIP = Math.PI / 9;            // the most that a truck at a market may point away from its way
const CROSS = 0.25, LONG = TRUCK.length / 2 + 0.02, WIDE = TRUCK.width / 2 - 0.02; // half a truck, shorter for one that crosses: a gap of 0.04 in front and behind, trucks in two lanes may brush
type P = [number, number];

const TAU = Math.PI * 2;
/** The short way from angle `a` to angle `b`. */
const turn = (a: number, b: number): number => { const d = ((b - a) % TAU + TAU) % TAU; return d > Math.PI ? d - TAU : d; };
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
const unit = (a: Point, b: Point): P => { const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return [(b.x - a.x) / l, (b.y - a.y) / l]; };
/** The point `along` cells after `c` on the right-hand lane of direction `d`. */
const lane = (c: Point, d: P, along: number): P => [c.x + d[0] * along - d[1] * LANE, c.y + d[1] * along + d[0] * LANE];
const isDiagonal = (a: Point, b: Point): boolean => a.x !== b.x && a.y !== b.y;
const cellTicks = (a: Point, b: Point): number => TICKS_PER_CELL + (isDiagonal(a, b) ? DIAGONAL_EXTRA_TICKS : 0);

// ---- Ways ----
/** A line of points with the same distance between them, and the speed that its bends allow. */
class Way {
  x: number[] = []; y: number[] = []; angle: number[] = []; top: number[] = [];
  first = 0;               // the number of points that were dropped from the start
  curl = 0;                // the bend that is expected after the end
  private rest = 0;        // from the last point to the end
  private tail: P = [0, 0]; private heading = 0;

  constructor(p: P) { this.x.push(p[0]); this.y.push(p[1]); this.tail = p; }

  get end(): number { return (this.first + this.x.length - 1) * STEP + this.rest; }
  get last(): P { return this.tail; }

  add(p: P): void {
    const [ax, ay] = this.tail, d = Math.hypot(p[0] - ax, p[1] - ay);
    if (d < 1e-9) return;
    for (let at = STEP - this.rest; at <= d + 1e-12; at += STEP) { this.x.push(ax + (p[0] - ax) * at / d); this.y.push(ay + (p[1] - ay) * at / d); }
    this.rest = (this.rest + d) % STEP;
    if (STEP - this.rest < 1e-9) this.rest = 0;
    this.tail = p;
    this.heading = Math.atan2(p[1] - ay, p[0] - ax);
  }

  /** An arc of radius `r`. A positive `sweep` turns right on the screen. */
  arc(heading: number, r: number, sweep: number): number {
    const [x, y] = this.tail, side = Math.sign(sweep), cx = x - Math.sin(heading) * r * side, cy = y + Math.cos(heading) * r * side;
    const n = Math.ceil(Math.abs(sweep) * r / 0.03);
    for (let i = 1; i <= n; i++) { const a = heading + sweep * i / n; this.add([cx + Math.sin(a) * r * side, cy - Math.cos(a) * r * side]); }
    return heading + sweep;
  }

  /** The shortest way with bends of radius `r` to the point `b` with the direction `d`. */
  swing(from: number, b: P, d: P, r: number): void {
    const [ax, ay] = this.tail, to = Math.atan2(d[1], d[0]);
    let best = Infinity, plan: [number, number, number, number, number] | null = null; // first side, sweep, straight, last side, sweep
    for (const p of [1, -1]) for (const q of [1, -1]) {
      const cx = ax - Math.sin(from) * r * p, cy = ay + Math.cos(from) * r * p, ex = b[0] - Math.sin(to) * r * q, ey = b[1] + Math.cos(to) * r * q;
      const far = Math.hypot(ex - cx, ey - cy), base = Math.atan2(ey - cy, ex - cx);
      let run = far, way = base;
      if (p !== q) { if (far < 2 * r) continue; run = Math.sqrt(far * far - 4 * r * r); way = base + p * Math.asin(2 * r / far); }
      const sweep = (side: number, s: number, e: number): number => { const v = ((e - s) * side % TAU + TAU) % TAU; return v > TAU - 1e-6 ? 0 : v; };
      const s1 = sweep(p, from, way), s2 = sweep(q, way, to), long = run + (s1 + s2) * r;
      if (long < best) { best = long; plan = [p, s1, run, q, s2]; }
    }
    const [p, s1, run, q, s2] = plan!;
    const way = s1 > 0 ? this.arc(from, r, p * s1) : from, [x, y] = this.tail;
    this.add([x + Math.cos(way) * run, y + Math.sin(way) * run]);
    if (s2 > 0) this.arc(way, r, q * s2);
    this.add(b);
  }

  private spot(s: number): P {
    const { x, y, first } = this, n = x.length, u = s / STEP - first, i = Math.floor(u);
    if (u <= 0) { // straight on behind the start
      const a = n > 1 ? Math.atan2(y[1] - y[0], x[1] - x[0]) : this.heading;
      return [x[0] + Math.cos(a) * u * STEP, y[0] + Math.sin(a) * u * STEP];
    }
    if (i < n - 1) { const f = u - i; return [x[i] + (x[i + 1] - x[i]) * f, y[i] + (y[i + 1] - y[i]) * f]; }
    const over = (u - n + 1) * STEP - this.rest, { curl } = this; // over the end, or between the last point and the end
    if (curl !== 0 && over > 0) { // the bend goes on
      const a = this.heading + over * curl;
      return [this.tail[0] + (Math.sin(a) - Math.sin(this.heading)) / curl, this.tail[1] - (Math.cos(a) - Math.cos(this.heading)) / curl];
    }
    return [this.tail[0] + Math.cos(this.heading) * over, this.tail[1] + Math.sin(this.heading) * over];
  }

  /** Computes directions and speeds from the place `s` on. Call it after new points. `limit` gives the speed of a straight way. */
  finish(s: number, limit: (s: number) => number, most: (s: number) => number): void {
    const { angle, top, first } = this, n = this.x.length, start = Math.max(0, Math.floor((s - AXLE) / STEP) - first - 1);
    for (let i = start; i < n; i++) {
      const at = (i + first) * STEP, a = this.spot(at - AXLE), b = this.spot(at + AXLE), h = Math.atan2(b[1] - a[1], b[0] - a[0]);
      angle[i] = i === 0 ? h : angle[i - 1] + turn(angle[i - 1], h);
    }
    // A turn that is too sharp for a truck is spread over the way before and after it.
    const sharp = SHARP * STEP;
    for (let pass = 0, found = true; pass < 40 && found; pass++) {
      found = false;
      for (let i = start; i < n - 1; i++) {
        const d = angle[i + 1] - angle[i], over = Math.abs(d) - sharp;
        if (over < 1e-3) continue;
        found = true;
        angle[i] += Math.sign(d) * over * 0.5; angle[i + 1] -= Math.sign(d) * over * 0.5;
      }
      for (let i = n - 2; i >= start && found; i--) {
        const d = angle[i + 1] - angle[i], over = Math.abs(d) - sharp;
        if (over < 1e-3) continue;
        angle[i] += Math.sign(d) * over * 0.5; angle[i + 1] -= Math.sign(d) * over * 0.5;
      }
    }
    for (let i = n - 1; i >= 0; i--) {
      const bend = n < 2 ? 0 : i < n - 1 ? Math.abs(angle[i + 1] - angle[i]) / STEP : Math.abs(angle[i] - angle[i - 1]) / STEP, plain = limit((i + first) * STEP);
      let v = bend > 0.2 ? Math.min(plain, most((i + first) * STEP) / bend, Math.max(0.09, Math.sqrt(SIDE / bend))) : plain;
      if (i < n - 1) v = Math.min(v, Math.sqrt(top[i + 1] ** 2 + 2 * (plain > FASTEST ? DECK_BRAKE : BRAKE) * STEP));
      if (i < start - 1 && Math.abs(top[i] - v) < 1e-9) break;
      top[i] = v;
    }
  }

  at(s: number): { x: number; y: number; angle: number } {
    const [x, y] = this.spot(s);
    return { x, y, angle: this.read(this.angle, s) };
  }
  speed(s: number): number { return this.read(this.top, s); }
  private read(list: number[], s: number): number {
    const u = clamp(s / STEP - this.first, 0, list.length - 1), i = Math.min(Math.floor(u), Math.max(0, list.length - 2));
    return list.length === 1 ? list[0] : list[i] + (list[i + 1] - list[i]) * (u - i);
  }
  /** Forgets what is far behind `s`. */
  trim(s: number): void {
    const n = Math.floor((s - 1.2) / STEP) - this.first;
    if (n < 50) return;
    for (const list of [this.x, this.y, this.angle, this.top]) list.splice(0, n);
    this.first += n;
  }
}

/** The part of a way that belongs to one cell of the core: from `s0` to `s1` on the way, from `u0` to `u1` in cells of the core. */
interface Leg { name: string; s0: number; s1: number; u0: number; u1: number; free: boolean }

export type Stage = "driving" | "waiting" | "unloading" | "leaving" | "home";

export interface DrivePose {
  x: number; y: number; angle: number; // the middle of the truck and the direction of the bed
  cab: number;       // the direction of the cab, it turns first
  speed: number;     // cells per tick
  braking: boolean;  // it slows down hard, or stands with the brakes on
  stage: Stage;
  loaded: boolean;
  height: number;    // 0 on the ground, 1 on a motorway
  fade: number;      // 1, falls to 0 when the core took the truck away
}
export type MomentKind = "start" | "stop" | "unload" | "leave" | "home";
/** Something that a truck did. `tick` has a fraction and is never later than the newest tick. */
export interface Moment { kind: MomentKind; carId: number; tick: number; x: number; y: number }

class Track {
  way: Way; legs: Leg[] = [];
  s = 0; v = 0; ref = 0;             // the drawn place, its speed and the place that the core gives
  shown = new Float64Array(PARTS + 1); speeds = new Float64Array(PARTS + 1); // of the newest tick
  soft = new Float64Array(PARTS + 1); face = new Float64Array(PARTS + 1).fill(NaN); // half the part of the way that a corner is cut over, and the drawn direction
  halt: { at: number; since: number; } | null = null;
  decks: P[] = [];                   // parts of the way on a motorway
  lots: P[] = [];                    // parts at a market
  back = 0;                          // a truck that has to wait stops this far before the end of its way
  slows: P[] = [];                   // parts with the speed of a gate
  block = Infinity; hold = false;    // another truck is in the way
  lines: number[] = [];              // places before junctions where a truck waits
  waitsFor: Track[] = []; stuck = 0; queues = false; passes = false; pushes = -Infinity;     // ticks behind another truck, and until when it drives on through it
  loaded = false; unloadAt = Infinity; stopAt = Infinity; leaveAt = -Infinity; endsHome = false; arrived = false;
  next: Track | null = null;         // the next trip, while the truck still drives home
  goneAt = Infinity;
  car: Car; homeAt = 0;
  twist = 0; twistAt = 0;
  past: number[] = [];               // the last places of the core, in its cells, newest last
  // Places ahead, for the search of trucks in the way.
  px = new Float64Array(AHEAD); py = new Float64Array(AHEAD); pc = new Float64Array(AHEAD); ps = new Float64Array(AHEAD); high = new Float64Array(AHEAD); count = 0; grain = GRAIN;
  constructor(car: Car, start: P) { this.car = car; this.way = new Way(start); }
  leg(s: number): Leg { const { legs } = this; for (let i = legs.length - 1; i > 0; i--) if (legs[i].s0 <= s + 1e-9) return legs[i]; return legs[0]; }
  /** Whether a line where it may wait lies before the place `k` ahead. */
  outside(k: number): boolean { return this.lines.some((l) => l >= this.s - 0.03 && l < this.s + k * this.grain); }
  /** What is left at `s` of a sudden turn. It goes away while the truck drives. */
  twisted(s: number): number { return this.twist === 0 ? 0 : this.twist * clamp(1 - (s - this.twistAt) / 0.35, 0, 1); }
  /** The tick when the core was or will be at the place `u`. */
  passed(u: number, tick: number): number {
    const { past } = this, n = past.length;
    if (n === 0 || u >= past[n - 1]) return tick + (u - (n === 0 ? 0 : past[n - 1])) / CRUISE;
    let i = n - 1;
    while (i > 0 && past[i - 1] > u) i--;
    return i === 0 ? tick - n - (past[0] - u) / CRUISE : tick - (n - 1 - i) - (past[i] - u) / (past[i] - past[i - 1]);
  }
  /** Cells of the core between the drawn place and `ref`. A trip that began before the truck was at home counts too. */
  late(ref = this.ref): number { return this.cells(ref) - this.cells(this.s) + (this.next ? this.next.cells(this.next.ref) : 0); }
  /** The place `s` in cells of the core. */
  cells(s: number): number { const { s0, s1, u0, u1 } = this.leg(s); return s1 - s0 < 1e-9 ? u1 : u0 + (u1 - u0) * Math.min(1, (s - s0) / (s1 - s0)); }
}

interface World {
  obs: Observation; graph: RoadGraph;
  houses: ReadonlySet<string>; markets: ReadonlySet<string>; rings: ReadonlySet<string>; ends: ReadonlySet<string>;
}

export class Drive {
  private readonly tracks = new Map<number, Track>();
  private readonly moments: Moment[] = [];
  /** What the newest tick brought, in order. */
  news: Moment[] = [];
  /** The speed of the game. From 2x on trucks take bends faster, because each one lasts only a few pictures. */
  pace = 1;
  private tick = -Infinity; private map = ""; private world: World | null = null;

  /**
   * Takes every observation once, in order. The same tick again is a command between two ticks. After a jump, back or
   * forward, every truck starts from its place in the core. `graph` may be given to save work.
   */
  observe(obs: Observation, graph?: RoadGraph): void {
    this.look(obs, graph);
    this.news = [];
    if (obs.tick === this.tick) { this.drop(obs); return; }
    if (obs.tick !== this.tick + 1) { this.tracks.clear(); this.moments.length = 0; }
    this.tick = obs.tick;
    while (this.moments.length > 0 && this.moments[0].tick < obs.tick - KEEP) this.moments.shift();
    this.drop(obs);
    const refs = new Map<Track, number>();
    for (const t of this.tracks.values()) for (const x of [t, t.next]) if (x) refs.set(x, x.ref);
    for (const car of obs.cars) this.follow(car);
    for (const t of this.tracks.values()) for (const x of [t, t.next]) if (x) { x.past.push(x.cells(x.ref)); if (x.past.length > MEMORY) x.past.shift(); }
    this.yield();
    const list = [...this.tracks];
    for (const [, t] of list) { t.shown[0] = t.s; t.speeds[0] = t.v; t.soft[0] = t.soft[PARTS]; t.face[0] = t.face[PARTS]; }
    for (let i = 1; i <= PARTS; i++) {
      for (const [id, t] of list) {
        const was = refs.get(t) ?? t.ref;
        this.move(id, t, obs.tick - 1 + i / PARTS, was + (t.ref - was) * i / PARTS, t.ref - was);
        t.shown[i] = t.s; t.speeds[i] = t.v;
        this.steer(t, i);
      }
    }
    for (const [, t] of list) { // nobody waits for ever, the core may already have sent the truck to its next trip
      t.stuck = t.block < Infinity && t.v < 0.02 ? t.stuck + 1 : 0;
    }
    for (const [, t] of list) if (t.stuck > 0 && t.late() > (t.queues ? LATEST_IN_LANE : LATEST)) { t.stuck = 0; t.pushes = obs.tick + PASSING; t.passes = t.queues; }
    this.untie(list.map((x) => x[1]));
    for (const [, t] of list) { t.way.trim(t.s); while (t.legs.length > 1 && t.legs[1].s0 < t.s - 0.5) t.legs.shift(); }
  }

  /** Trucks that wait for each other in a ring would stand for ever. The one that the core has sent farthest drives on. */
  private untie(all: Track[]): void {
    const seen = new Set<Track>();
    for (const first of all) {
      if (seen.has(first)) continue;
      const path: Track[] = [];
      const visit = (t: Track): boolean => {
        const i = path.indexOf(t);
        if (i >= 0) {
          const ring = path.slice(i);
          if (ring.some((x) => x.stuck < PATIENCE)) return false;
          let best = ring[0], most = -1; if (ring.every((x) => x.queues)) return false;
          for (const x of ring) { const late = x.late(); if (!x.queues && late > most) { most = late; best = x; } }
          best.pushes = this.tick + PASSING; best.stuck = 0; best.passes = false;
          return true;
        }
        if (seen.has(t)) return false;
        seen.add(t); path.push(t);
        for (const o of t.waitsFor) if (visit(o)) { path.pop(); return true; }
        path.pop();
        return false;
      };
      visit(first);
    }
  }

  private order = new Map<string, Track>();
  /** The map. It is read again only when it changed. */
  private look(obs: Observation, graph?: RoadGraph): void {
    let sum = 0;
    for (const { a, b } of obs.edges) sum = (Math.imul(sum, 31) + a.x + a.y * 64 + b.x * 4096 + b.y * 262144) | 0;
    const { controls = [], motorways = [] } = obs.stage2 ?? {};
    for (const { at, item } of controls) sum = (Math.imul(sum, 31) + at.x + at.y * 64 + (item === "roundabout" ? 1 : 2)) | 0;
    const map = `${obs.edges.length} ${sum} ${obs.houses.length} ${obs.buildings.length} ${motorways.map((m) => m.id).join()}`;
    if (this.world && map === this.map) { this.world.obs = obs; return; }
    this.map = map;
    this.world = {
      obs, graph: graph ?? new RoadGraph(obs),
      houses: new Set(obs.houses.map((h) => key(h.pos))), markets: new Set(obs.buildings.map((b) => key(b.pos))),
      rings: new Set(controls.filter((c) => c.item === "roundabout").map((c) => key(c.at))),
      ends: new Set(motorways.flatMap((m) => [key(m.from), key(m.to)])),
    };
  }

  /** Forgets trucks that left the game. */
  private drop(obs: Observation): void {
    const live = new Set(obs.cars.map((c) => c.id));
    for (const [id, t] of this.tracks) if (!live.has(id) || this.tick > t.goneAt + FADE) {
      if (t.goneAt === Infinity) this.settle(t, id, this.tick);
      this.tracks.delete(id);
    }
  }

  // ---- What the core says ----
  private follow(car: Car): void {
    const { houses, markets, obs } = this.world!, shown = this.tracks.get(car.id);
    if (shown && shown.goneAt < Infinity) { // it fades out where it was
      if (car.from === null) return;
      this.tracks.delete(car.id);
      this.follow(car);
      return;
    }
    const t = shown?.next ?? shown;
    if (car.from === null && !car.motorway) { // in its house, the core puts it there at once
      if (!t) return;
      const last = t.car;
      t.car = car;
      if (t.endsHome) { const { u0, u1 } = t.legs[t.legs.length - 1]; this.refer(t, Math.min(1, (this.tick - t.homeAt) / ((u1 - u0) / HOMEWARD))); return; }
      if (last.status === "toHome" && !last.motorway && !samePoint(last.pos, car.pos) && this.joined(last.pos, car.pos)) {
        this.extend(t, last.pos, car.pos);
        t.homeAt = this.tick; t.endsHome = true;
        this.refer(t, 0);
      } else { t.goneAt = this.tick - 1; this.settle(t, car.id, this.tick - 1, last); }
      return;
    }
    const from = car.motorway ? car.pos : car.from!, to: Point = car.motorway ? car.motorway.to : car.pos;
    const name = `${key(from)}>${key(to)}`, far = isFar(from, to), m = car.motorway ? obs.stage2!.motorways.find((x) => x.id === car.motorway!.id) : null;
    const part = far ? (m ? Math.min(1, car.progress / m.ticks) : 1) : Math.min(1, car.progress / cellTicks(from, to));
    if (t && !t.endsHome) {
      const known = t.legs.find((l) => l.name === name), last = t.legs[t.legs.length - 1];
      if (known || last.name.endsWith(`>${key(from)}`)) {
        if (!known) this.extend(t, from, to);
        t.car = car;
        this.refer(t, part, name);
        // Nothing can stop a truck in the last cell before its market, so it may already see the counter.
        const goal = car.status === "toBuilding" && !car.motorway && !far ? obs.buildings.find((b) => b.id === car.targetId)?.pos : null;
        if (goal && (known ? last === known : true) && this.joined(car.pos, goal)) this.extend(t, car.pos, goal);
        return;
      }
    }
    const next = this.begin(car, from, to);
    if (houses.has(key(from)) && t?.endsHome && shown) { shown.next = next; this.refer(next, part); return; } // first home, then the next trip
    this.tracks.set(car.id, next);
    this.refer(next, part);
    if (!houses.has(key(from)) || part > 0.5) { // seen for the first time on its way
      next.s = Math.min(next.ref, next.way.end - next.back);
      next.v = car.waiting > 0 || markets.has(key(from)) ? 0 : Math.min(CRUISE, next.way.speed(next.s));
      if (next.halt && next.halt.at < next.s - 0.02) next.halt = null;
      next.loaded = car.status === "toBuilding" || next.halt !== null;
    } else { next.s = 0; next.loaded = car.status === "toBuilding"; this.say("start", next, car.id, this.tick - 1); }
  }

  private joined(a: Point, b: Point): boolean { return !isFar(a, b) && this.world!.graph.neighbours(a).some((p) => samePoint(p, b)); }

  private refer(t: Track, part: number, name = ""): void { const l = t.legs.find((x) => x.name === name) ?? t.legs[t.legs.length - 1]; t.ref = l.s0 + (l.s1 - l.s0) * part; }

  /** A new way that starts in the cell `a`, for a truck that is not known. */
  private begin(car: Car, a: Point, b: Point): Track {
    const { houses, markets } = this.world!, out = this.leave(a, b);
    if (houses.has(key(a))) {
      const t = new Track(car, lane(a, out, 0));
      t.slows.push([-1, 0.2]);
      this.extend(t, a, b);
      return t;
    }
    if (markets.has(key(a))) {
      const t = new Track(car, [a.x, a.y]);
      this.extend(t, a, b);
      return t;
    }
    const t = new Track(car, lane(a, out, -0.5));
    this.extend(t, a, b);
    return t;
  }

  private bow(p: Point, q: Point): Point {
    const { obs } = this.world!, m = obs.stage2?.motorways.find((x) => samePoint(x.from, p) && samePoint(x.to, q)) ?? { from: q, to: p };
    return motorwayControl(m.from, m.to, obs.width, obs.height);
  }
  /** The direction in which a truck leaves `a` for `b`, and in which it arrives at `a` from `before`. */
  private leave(a: Point, b: Point): P { return unit(a, isFar(a, b) ? this.bow(a, b) : b); }
  private arrive(before: Point, a: Point): P { return unit(isFar(before, a) ? this.bow(before, a) : before, a); }

  /** Adds the way through the cell `a` up to the border of `b`, or up to the counter or the barn if `b` is a market or a farm. */
  private extend(t: Track, a: Point, b: Point): void {
    const { houses, markets, rings, graph, obs } = this.world!, { way } = t, s0 = way.end, name = key(a), looked = way.angle.length > 0 ? way.at(t.s).angle + t.twisted(t.s) : null;
    way.curl = 0;
    const last = t.legs[t.legs.length - 1], u0 = last?.u1 ?? 0;
    const cell = (text: string): Point => { const [x, y] = text.split(",").map(Number); return { x, y }; };
    const before = last ? cell(last.name.split(">")[0]) : null;
    const far = isFar(a, b), out = this.leave(a, b), half = far ? 0.5 : Math.hypot(b.x - a.x, b.y - a.y) / 2;
    const into = before ? this.arrive(before, a) : null, exit = lane(a, out, half), aim = Math.atan2(out[1], out[0]);
    let u = half + 0.5;
    if (houses.has(name) || (!before && !markets.has(name))) { way.add(exit); if (houses.has(name)) u = half; }
    else if (markets.has(name)) {
      u = half;
      const from = into ? Math.atan2(into[1], into[0]) - Math.PI / 2 : aim + Math.PI / 2;
      way.swing(from, lane(a, out, half - 0.2), out, BAY); // straight before the border, because the lot may have its corner there
      way.add(exit);
    } else if (rings.has(name)) this.round(way, a, into!, out, exit);
    else this.corner(way, a, before!, b, into!, out, exit, graph);
    if (far) { // over the deck to half a cell before its end
      const c = this.bow(a, b), n = 80, start = way.end; let long = 0, px = a.x, py = a.y;
      const all = Array.from({ length: n }, (_, i) => { const q = onCurve(a, c, b, (i + 1) / n); long += Math.hypot(q.x - px, q.y - py); px = q.x; py = q.y; return { q, long }; });
      for (const { q, long: at } of all) if (at > 0.52 && at < long - 0.5) { const l = Math.hypot(q.dx, q.dy); way.add([q.x - q.dy / l * LANE, q.y + q.dx / l * LANE]); }
      t.decks.push([start - 0.45, way.end + 0.45]);
      u = (Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) * MOTORWAY_TICKS_PER_CELL / TICKS_PER_CELL; // as many cells of a road take the same time
    }
    let free = false;
    t.back = 0;
    const border = lane(b, out, -half);
    if (houses.has(key(b))) {
      way.add(border);
      way.add(lane(b, out, 0));
      t.slows.push([way.end - 0.3, Infinity]);
      u += half; free = true;
    } else if (!markets.has(key(b))) t.back = this.stopLine(b, far ? this.arrive(a, b) : out, a);
    else {
      way.add(border);
      // The stop lies a little behind the middle of the entrance, but the truck needs room for its turn before the edge of the lot.
      const lot = lotBox(obs.buildings.find((x) => samePoint(x.pos, b))!);
      const side = (d: number, c: number, from: number, size: number): number => (Math.abs(d) < 1e-6 ? Infinity : ((d > 0 ? from + size : from) - c) / d);
      const deep = Math.min(0.19, side(out[0], b.x, lot.x, lot.w) - 0.31, side(out[1], b.y, lot.y, lot.h) - 0.31);
      way.add(lane(b, out, deep - BAY));
      way.arc(aim, BAY, -Math.PI / 2); // beside the counter
      way.curl = -1 / BAY;
      t.lots.push([way.end - 0.7, way.end + 1.7]);
      t.halt = { at: way.end, since: Infinity };
      u += half; free = true;
    }
    if (t.back > 0) { t.lines = t.lines.filter((l) => l > t.s - 0.05); t.lines.push(way.end - t.back); }
    t.legs.push({ name: `${name}>${key(b)}`, s0, s1: way.end, u0, u1: u0 + u, free });
    way.finish(s0, (s) => (t.decks.some(([p, q]) => s > p && s < q) ? DECK : t.slows.some(([p, q]) => s > p && s < q) ? GATE : FASTEST), (s) => (t.lots.some(([p, q]) => s > p && s < q) ? TURN_LOT : TURN));
    if (looked !== null) { t.twist = turn(way.at(t.s).angle, looked); t.twistAt = t.s; } // the new way may turn a truck at its start
  }

  /** How far before the border of the cell `b` a truck waits, so that it does not stand in the way of the others. */
  private stopLine(b: Point, into: P, a: Point): number {
    const { graph, ends, obs } = this.world!, arms = graph.neighbours(b).filter((p) => !samePoint(p, a)).map((p) => this.leave(b, p));
    if (ends.has(key(b))) for (const m of obs.stage2!.motorways) {
      const to = samePoint(m.from, b) ? m.to : samePoint(m.to, b) ? m.from : null;
      if (to && !samePoint(to, a)) arms.push(this.leave(b, to));
    }
    if (arms.length < 2) return 0;
    // An arm beside this one, on the side of the lane.
    const narrow = arms.some((d) => -d[0] * into[0] - d[1] * into[1] > 0.6 && d[1] * into[0] - d[0] * into[1] > 0);
    return narrow ? NARROW : WAIT;
  }

  /** Around the island, always counter-clockwise. */
  private round(way: Way, a: Point, into: P, out: P, exit: P): void {
    const reach = Math.sqrt(RING * RING - LANE * LANE), aim = Math.atan2(out[1], out[0]);
    const p = Math.atan2(-into[1] * reach + into[0] * LANE, -into[0] * reach - into[1] * LANE) - 0.35;
    let q = Math.atan2(out[1] * reach + out[0] * LANE, out[0] * reach - out[1] * LANE) + 0.35;
    while (q > p - 0.05) q -= TAU;
    if (p - q > Math.PI * 1.96) { this.bend(way, exit, into, out, 0.3); return; } // a right turn needs almost no ring
    const on = (w: number): P => [a.x + Math.cos(w) * RING, a.y + Math.sin(w) * RING], dir = (w: number): P => [Math.sin(w), -Math.cos(w)];
    this.bend(way, on(p), into, dir(p), 0.12);
    const n = Math.ceil((p - q) / 0.08);
    for (let i = 1; i <= n; i++) way.add(on(p + (q - p) * i / n));
    this.bend(way, exit, dir(q), [Math.cos(aim), Math.sin(aim)], 0.12);
  }

  /** A cubic curve to `b` with the directions `da` and `db`. */
  private bend(way: Way, b: P, da: P, db: P, pull: number): void {
    const a = way.last;
    for (let i = 1; i <= 24; i++) {
      const u = i / 24, v = 1 - u;
      const f = (k: 0 | 1): number => v ** 3 * a[k] + 3 * v * v * u * (a[k] + da[k] * pull) + 3 * v * u * u * (b[k] - db[k] * pull) + u ** 3 * b[k];
      way.add([f(0), f(1)]);
    }
  }

  /** Through a cell of the road: along its curve, or round the corner between two lanes. */
  private corner(way: Way, a: Point, before: Point, b: Point, into: P, out: P, exit: P, graph: RoadGraph): void {
    const from = Math.atan2(into[1], into[0]), sweep = turn(from, Math.atan2(out[1], out[0])), size = Math.abs(sweep);
    if (size < 0.02) { way.add(exit); return; }
    const other = !isFar(a, b) && !isFar(before, a) ? graph.through(a, b) : null;
    if (other && samePoint(other, before) && size < 1.7) { // the road is one curve through this cell
      const p = middle(before, a), q = middle(a, b);
      for (let i = 1; i <= 16; i++) { const c = onCurve(p, a, q, i / 16), l = Math.hypot(c.dx, c.dy) || 1; way.add([c.x - c.dy / l * LANE, c.y + c.dx / l * LANE]); }
      return;
    }
    // The two lanes meet `meet` cells after the middle of the cell, before it in a turn to the right.
    const bow = Math.tan(size / 2), meet = (sweep > 0 ? -1 : 1) * LANE * bow, [x, y] = way.last;
    const room = (x - a.x) * into[0] + (y - a.y) * into[1], ahead = (exit[0] - a.x) * out[0] + (exit[1] - a.y) * out[1];
    const cut = Math.min(sweep > 0 ? 0.27 : 0.42, 0.32 * bow, meet - room, ahead + meet), r = cut / bow;
    if (size > 3) { // back again: half a circle to the other lane
      way.add([a.x - into[1] * LANE, a.y + into[0] * LANE]);
      way.arc(from, LANE, -Math.PI);
      way.add(exit);
      return;
    }
    if (size > 1.7 && r < 0.17) { this.bend(way, exit, into, out, 0.36); return; }
    way.add([x + into[0] * (meet - cut - room), y + into[1] * (meet - cut - room)]);
    way.arc(from, r, sweep);
    way.add(exit);
  }

  // ---- Trucks in the way ----
  private yield(): void {
    const all: Track[] = [], { houses } = this.world!;
    for (const t of this.tracks.values()) {
      t.block = Infinity; t.hold = false; t.waitsFor.length = 0; t.queues = false; t.count = 0; t.grain = t.v > FASTEST ? FAR_GRAIN : GRAIN;
      if (t.goneAt < Infinity) continue;
      const { way } = t, end = Math.min(way.end, t.halt ? t.halt.at : Infinity);
      for (let k = 0; k < AHEAD; k++) {
        const s = t.s + k * t.grain;
        if (k > 0 && s > end + 0.02) break;
        const p = way.at(s), cell = `${Math.round(p.x)},${Math.round(p.y)}`;
        const deck = t.decks.some(([a, b]) => s > a && s < b);
        if (!deck && houses.has(cell) && Math.hypot(p.x - Math.round(p.x), p.y - Math.round(p.y)) < 0.3) { if (k === 0) { t.px[0] = NaN; t.count = 1; continue; } break; }
        t.px[k] = p.x; t.py[k] = p.y; t.pc[k] = Math.cos(p.angle); t.ps[k] = Math.sin(p.angle);
        t.high[k] = heightAt(t, s);
        t.count = k + 1;
      }
      all.push(t);
    }
    const fresh = new Map<string, Track>(), pairOf = (a: Track, b: Track): string => `${a.car.id} ${b.car.id}`;
    for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) {
      const a = all[i], b = all[j];
      const pa = Number.isNaN(a.px[0]) ? 1 : 0, pb = Number.isNaN(b.px[0]) ? 1 : 0;
      if (a.count <= pa || b.count <= pb) continue;
      const reach = AHEAD * (a.grain + b.grain) + 0.5;
      if (Math.abs(a.px[pa] - b.px[pb]) > reach || Math.abs(a.py[pa] - b.py[pb]) > reach) continue;
      let ka = AHEAD, kb = AHEAD; // the first place of each one that the other one needs
      for (let k = pa; k < a.count; k++) for (let m = pb; m < b.count; m++) {
        if ((k >= ka && m >= kb) || Math.abs(a.high[k] - b.high[m]) > 0.6 || !touch(a, k, b, m)) continue;
        ka = Math.min(ka, k); kb = Math.min(kb, m);
      }
      if (ka === AHEAD) continue;
      let waits: Track, at: number;
      let crosses = false, lane = false;
      const heldA = idle(a), heldB = idle(b), pair = pairOf(a, b);
      if (heldA && heldB) continue;
      if (behind(a, b)) { waits = a; at = ka; lane = true; }
      else if (behind(b, a)) { waits = b; at = kb; lane = true; }
      else if (heldA || heldB) { // one stands where the core holds it, only its place counts
        const goes = heldA ? b : a, stands = heldA ? a : b;
        if (Number.isNaN(stands.px[0])) continue;
        let k = Number.isNaN(goes.px[0]) ? 1 : 0;
        while (k < goes.count && !(Math.abs(goes.high[k] - stands.high[0]) < 0.6 && touch(goes, k, stands, 0))) k++;
        if (k === goes.count) continue;
        waits = goes; at = k;
        if (k === 0 && leaves(goes, stands)) continue;
      }
      else if (ka === 0 && kb > 0) { waits = b; at = kb; }
      else if (kb === 0 && ka > 0) { waits = a; at = ka; }
      else { // both ways cross: the one goes first that the core lets through first
        let first = this.order.get(pair);
        if (first !== a && first !== b) {
          const ta = a.passed(a.cells(a.s + ka * a.grain), this.tick), tb = b.passed(b.cells(b.s + kb * b.grain), this.tick);
          first = ta < tb || (ta === tb && a.car.id < b.car.id) ? a : b;
          const la = a.outside(ka), lb = b.outside(kb);
          if (la !== lb) first = la ? b : a; // who is in the junction leaves it first
        }
        fresh.set(pair, first);
        if (first === a) { waits = b; at = kb; } else { waits = a; at = ka; }
        crosses = true;
      }
      const other = waits === a ? b : a, follows = (waits === a ? kb : ka) === 0, late = waits.late() + (waits.halt ? BEFORE_LOT : 0);
      if (waits.pushes > this.tick && !(lane && !waits.passes)) continue;
      if (lane) waits.queues = true;
      waits.waitsFor.push(other);
      let block = waits.s + Math.max(0, (at - 1) * waits.grain - SPACE);
      for (const l of waits.lines) if (l >= waits.s - 0.01 && l < block && block - l < (crosses ? BOX : 0)) { block = l; break; }
      waits.block = Math.min(waits.block, block);
      if (follows && at * waits.grain < 0.75 && other.v < 0.06 && late < 1) waits.hold = true;
    }
    this.order = fresh;
  }

  // ---- One step ----
  private move(id: number, t: Track, now: number, ref: number, pace: number): void {
    const dt = 1 / PARTS, { way } = t;
    if (t.goneAt < Infinity) return;
    if (t.endsHome && !t.arrived && t.s >= way.end - 1e-6) { t.arrived = true; this.say("home", t, id, now); }
    if (t.next && t.s >= way.end - 1e-6) { // under the roof: the next trip starts
      const n = t.next;
      n.v = GATE; n.loaded = true; n.s = 0;
      n.shown.set(n.shown.map(() => 0));
      this.tracks.set(id, n);
      this.say("start", n, id, now);
      t.next = null;
    }
    const { halt } = t;
    const late = Math.max(0, t.late(ref));
    if (halt && t.s >= halt.at - 0.012) {
      if (halt.since === Infinity) { halt.since = now; t.stopAt = now; this.say("stop", t, id, now); }
      t.v = 0;
      if (t.loaded && now >= halt.since + UNLOAD - 1e-6) { this.unload(t, now, id); }
      const exit = t.legs[t.legs.length - 1].s0 >= halt.at - 1e-6 && t.legs.length > 1 && way.end > halt.at + 0.05;
      if (!exit || t.loaded || now < halt.since - 1e-6 + (late > 0.9 ? LEAST_DWELL : late > 0.7 ? SHORT_DWELL : DWELL)) return;
      t.halt = null; t.leaveAt = now;
      this.say("leave", t, id, now);
    }
    const stop = Math.min(!t.endsHome ? clamp(way.end - t.back, t.s + t.v * t.v / (2 * HARD_BRAKE), way.end) : way.end, t.halt ? t.halt.at : Infinity), gap = Math.max(0, stop - t.s), hurry = clamp((late - 1.05) / 0.4, 0, 1);
    if (t.hold && t.v < 0.01) { t.v = 0; return; }
    const leg = t.leg(t.s);
    const inLot = t.lots.some(([a, b]) => t.s > a && t.s < b);
    const top = way.speed(t.s) * (this.pace >= 8 ? QUICK_8X : this.pace >= 4 ? QUICK : this.pace >= 2 ? QUICK_2X : 1) * (inLot ? 1 + LOT_RUSH * hurry : 1 + 0.5 * clamp(late - 0.4, 0, 1)), deck = way.speed(t.s) > FASTEST, free = leg.free || t.legs[t.legs.length - 1].free;
    let cap = deck ? DECK + DECK_RUSH * hurry : CRUISE + (FASTEST - CRUISE) * clamp((late - 0.1) / 0.9, 0, 1) + RUSH * hurry;
    if (free && t.halt && !deck) cap = Math.max(cap, LOT);
    if (t.next) cap = Math.max(cap, FASTEST);
    if (!free) cap = Math.min(cap, Math.max(0, pace) + 0.4 * (ref - t.s - CLOSE) + (pace < 0.01 ? CRUISE : 0));
    let want = Math.max(0, Math.min(cap, top));
    if (!t.endsHome) want = Math.min(want, Math.sqrt(2 * BRAKE * gap));
    want = Math.min(want, Math.sqrt(2 * BRAKE * Math.max(0, t.block - t.s)));
    if (hurry > 0.4) want = Math.max(want, Math.min(inLot ? LOT_CREEP : PUSH * (hurry - 0.4) / 0.6, Math.sqrt(2 * LATE_BRAKE * Math.min(gap, Math.max(0, t.block - t.s)))));
    const start = (deck ? DECK_START : t.loaded ? START_LOADED : START) * (1 + Math.min(late, 1.4) * HURRY + HURRY_MORE * hurry);
    const v = want > t.v ? Math.min(want, t.v + start * dt) : Math.max(want, t.v - HARD_BRAKE * dt);
    const by = Math.min(gap, Math.max(0, t.block - t.s), (t.v + v) / 2 * dt);
    t.v = by < 1e-6 && gap < 1e-4 ? 0 : v;
    t.s += by;
  }

  /** How the truck is drawn: at a high pace it cuts corners wide, and it turns only so far in a real second. */
  private steer(t: Track, i: number): void {
    const { way, s } = t, most = this.pace >= 8 ? SOFT_8X : this.pace >= 4 ? SOFT_4X : this.pace >= 2 ? SOFT_2X : 0;
    let room = Math.min(most, way.end - s, s - way.first * STEP), lot = false;
    for (const [a, b] of t.lots) { if (s > a && s < b) lot = true; room = Math.min(room, Math.max(a - s, s - b)); }
    const was = t.soft[i - 1], step = Math.abs(s - t.shown[i - 1]);
    t.soft[i] = clamp(Math.min(room, was + step * 0.6), 0, most);
    const aim = middleOf(way, s, t.soft[i]).angle + t.twisted(s), last = t.face[i - 1], spin = (lot ? LOT_SPIN : SPIN) / (this.pace * PARTS);
    t.face[i] = Number.isNaN(last) ? aim : last + clamp(turn(last, aim), -spin, spin);
    if (lot) t.face[i] = aim + clamp(turn(aim, t.face[i]), -LOT_SLIP, LOT_SLIP); // the wheels stay on the asphalt
  }

  /** The core took the truck `t` away. If its load was already counted, it is unloaded now, so nothing is lost. */
  private settle(t: Track, id: number, now: number, car = t.car): void {
    if (t.loaded && t.halt && car.status !== "toBuilding") this.unload(t, now, id);
    if (!t.arrived) { t.arrived = true; this.say("home", t, id, now); }
  }
  private unload(t: Track, now: number, id: number): void { t.loaded = false; t.unloadAt = now; this.say("unload", t, id, now); }
  private say(kind: MomentKind, t: Track, carId: number, tick: number): void { const { x, y } = t.way.at(t.s), m = { kind, carId, tick, x, y }; this.moments.push(m); this.news.push(m); }

  // ---- What is drawn ----
  /** All trucks outside their farms at the game time `tick`, which has a fraction and lies in the newest tick. */
  poses(tick: number, calm = false): Map<number, DrivePose> {
    const all = new Map<number, DrivePose>();
    for (const id of this.tracks.keys()) { const p = this.pose(id, tick, calm); if (p) all.set(id, p); }
    return all;
  }

  pose(id: number, tick: number, calm = false): DrivePose | null {
    const t = this.tracks.get(id);
    if (!t) return null;
    const u = clamp(tick - this.tick + 1, 0, 1) * PARTS, i = Math.min(PARTS - 1, Math.floor(u)), f = u - i;
    const s = t.shown[i] + (t.shown[i + 1] - t.shown[i]) * f, speed = t.speeds[i] + (t.speeds[i + 1] - t.speeds[i]) * f;
    if (t.endsHome && s >= t.way.end - 1e-6) return null;
    const along = t.way.at(s).angle, { x, y } = middleOf(t.way, s, t.soft[i] + (t.soft[i + 1] - t.soft[i]) * f);
    const p = t.face[i], q = t.face[i + 1], angle = Number.isNaN(q) ? along + t.twisted(s) : Number.isNaN(p) ? q : p + turn(p, q) * f, fade = t.goneAt === Infinity ? 1 : clamp(1 - (tick - t.goneAt) / FADE, 0, 1);
    const lead = calm ? 0 : clamp(turn(along, t.way.at(s + 0.14).angle) * 0.6, -CAB_LEAD, CAB_LEAD);
    const slowing = (t.speeds[i + 1] - t.speeds[i]) * PARTS < -0.04;
    const loaded = t.unloadAt === Infinity ? t.loaded : tick < t.unloadAt;
    const stage: Stage = tick >= t.stopAt && tick < (t.leaveAt >= t.stopAt ? t.leaveAt : Infinity) ? "unloading" : t.endsHome && t.way.end - s < 0.5 ? "home"
      : speed < 0.01 ? "waiting" : tick - t.leaveAt < 8 && t.leaveAt > 0 ? "leaving" : "driving";
    const height = heightAt(t, s);
    return { x, y, angle, cab: angle + lead, speed, braking: slowing || speed < 0.01, stage, loaded, height, fade };
  }

  /** What happened after the time `from` up to the time `to`. */
  happened(from: number, to: number): Moment[] { return this.moments.filter((m) => m.tick > from && m.tick <= to); }

  /** Whether the truck or its place in the core is on a motorway. The core drives 2.5 times faster there. */
  onMotorway(id: number): boolean { const t = this.tracks.get(id); return !!t && t.decks.some(([a, b]) => (t.ref > a - 0.2 && t.ref < b + 0.6) || (t.s > a && t.s < b)); }

  /** How many cells of its way in the core a truck is behind the place that the core gives, at the end of the newest tick. */
  behind(id: number): number { const t = this.tracks.get(id); return t && t.goneAt === Infinity ? Math.max(0, t.late()) : 0; }
}

/** The middle of the way from `s - w` to `s + w`: a corner becomes a wide bend. */
function middleOf(way: Way, s: number, w: number): { x: number; y: number; angle: number } {
  if (w < 0.01) return way.at(s);
  let x = 0, y = 0, angle = 0;
  for (let k = -3; k <= 3; k++) { const p = way.at(s + w * k / 3.5); x += p.x; y += p.y; angle += p.angle; }
  return { x: x / 7, y: y / 7, angle: angle / 7 };
}

/** The height at the place `s`: 0 on the ground, 1 on a motorway. */
function heightAt(t: Track, s: number): number {
  let height = 0;
  for (const [a, b] of t.decks) height = Math.max(height, clamp(Math.min(s - a, b - s) / 0.8, 0, 1));
  return height;
}

/** Whether truck `a` at its place `k` ahead would lie in truck `b` at its place `m` ahead. */
function touch(a: Track, k: number, b: Track, m: number): boolean {
  const dx = b.px[m] - a.px[k], dy = b.py[m] - a.py[k];
  if (dx * dx + dy * dy > 0.44) return false;
  const c = a.pc[k], s = a.ps[k], e = b.pc[m], f = b.ps[m], cos = Math.abs(c * e + s * f), sin = Math.abs(c * f - s * e);
  const L = c * e + s * f > 0.8 ? LONG : CROSS, l = L + L * cos + WIDE * sin, w = WIDE + L * sin + WIDE * cos;
  return Math.abs(dx * c + dy * s) < l && Math.abs(dy * c - dx * s) < w && Math.abs(dx * e + dy * f) < l && Math.abs(dy * e - dx * f) < w;
}

/** Whether the core holds a truck and it has reached the place where it stops. */
const idle = (t: Track): boolean => t.car.waiting > 0 && !t.endsHome && !t.halt && t.v < 0.02 && t.s >= t.way.end - t.back - 0.03;
/** Whether truck `a` drives away from truck `b`. */
const leaves = (a: Track, b: Track): boolean => (b.px[0] - a.px[0]) * a.pc[0] + (b.py[0] - a.py[0]) * a.ps[0] < 0;

/** Whether truck `b` stands or drives in front of truck `a` on the same lane. */
function behind(a: Track, b: Track): boolean {
  for (let k = 1; k < a.count; k++) {
    if (Math.hypot(a.px[k] - b.px[0], a.py[k] - b.py[0]) < a.grain * 0.6 + 0.05 && a.pc[k] * b.pc[0] + a.ps[k] * b.ps[0] > 0.6) return true;
  }
  return false;
}
