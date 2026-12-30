// Short animations on the board: what runs, since when, and what a new observation starts. No DOM.
import type { Observation, Point } from "../src/types.ts";
import { detect } from "./events.ts";
import type { PlayEvent } from "./events.ts";
import { clamp01 } from "./motion.ts";

/** Milliseconds on the wall clock, so an animation takes the same time at every game speed. */
export const TIMES = {
  light: 200, roundabout: 300, motorway: 800, // these grow; the last 200 of the motorway belong to its sign
  ring: 900, blink: 2700, order: 350,
  upgrade: 2500, // draws nothing: how long watch mode tells about new juice works
} as const;
export type EffectKind = keyof typeof TIMES;
export const FLIGHT_MS = 250;

export type Delivery = Extract<PlayEvent, { type: "delivery" }>;
export interface Flight { from: Point; start: number; delivery: Delivery }

export class Effects {
  flights: Flight[] = [];
  private readonly running = new Map<string, { ms: number; start: number }>();
  private readonly loads = new Map<number, Delivery>(); // car id -> delivery that is still on the truck

  start(kind: EffectKind, id: number | string, now: number): void { this.running.set(`${kind} ${id}`, { ms: TIMES[kind], start: now }); }

  /** The elapsed part of an animation from 0 to 1, or null if it does not run. */
  share(kind: EffectKind, id: number | string, now: number): number | null {
    const effect = this.running.get(`${kind} ${id}`);
    return effect && now - effect.start < effect.ms ? clamp01((now - effect.start) / effect.ms) : null;
  }

  /** Names of growing objects, which are not part of the cached layers. Farms and markets grow in detail/. */
  growing(now: number): string[] {
    return [...this.running].filter(([name, e]) => /^(light|roundabout|motorway) /.test(name) && now - e.start < e.ms).map(([name]) => name);
  }

  /** Starts what belongs to one tick or command and returns its events. `truckAt` gives the drawn place of a load, `holds` tells whether it still lies on its truck. */
  see(prev: Observation, next: Observation, now: number, truckAt: (carId: number) => Point | null, holds: (carId: number) => boolean): PlayEvent[] {
    const events = detect(prev, next);
    for (const e of events) {
      if (e.type === "newFarm") this.start("ring", `farm ${e.id}`, now);
      if (e.type === "newMarket") this.start("ring", `market ${e.id}`, now);
      if (e.type === "upgrade") { this.start("ring", `market ${e.buildingId}`, now); this.start("upgrade", e.buildingId, now); }
      if (e.type === "overflowStart") this.start("blink", e.buildingId, now);
      if (e.type === "newOrder") this.start("order", e.buildingId, now);
      if (e.type === "delivery") this.loads.set(e.carId, e);
    }
    const old = new Set(prev.stage2?.controls.map((c) => `${c.item} ${c.at.x},${c.at.y}`));
    for (const { at, item } of next.stage2?.controls ?? []) if (!old.has(`${item} ${at.x},${at.y}`)) this.start(item, `${at.x},${at.y}`, now);
    const ids = new Set(prev.stage2?.motorways.map((m) => m.id));
    for (const { id } of next.stage2?.motorways ?? []) if (!ids.has(id)) this.start("motorway", id, now);
    this.unload(next, now, truckAt, holds);
    return events;
  }

  /** A load flies when its truck has stopped at the counter. */
  private unload(obs: Observation, now: number, truckAt: (carId: number) => Point | null, holds: (carId: number) => boolean): void {
    for (const [carId, delivery] of this.loads) {
      const market = obs.buildings.find((b) => b.id === delivery.buildingId);
      if (market && holds(carId)) continue;
      this.loads.delete(carId);
      if (market) this.flights.push({ from: truckAt(carId) ?? market.pos, start: now, delivery });
    }
  }

  /** Delivered loads for a market that still lie on their trucks. */
  held(marketId: number): number {
    let n = 0;
    for (const { buildingId } of this.loads.values()) if (buildingId === marketId) n++;
    return n;
  }

  /** Deliveries that the player has not seen land yet. */
  get airborne(): number { return this.loads.size + this.flights.length; }

  /** Drops what is over and returns the deliveries that landed. */
  expire(now: number): Delivery[] {
    for (const [name, e] of this.running) if (now - e.start >= e.ms) this.running.delete(name);
    const landed = this.flights.filter((f) => now - f.start >= FLIGHT_MS);
    if (landed.length > 0) this.flights = this.flights.filter((f) => now - f.start < FLIGHT_MS);
    return landed.map((f) => f.delivery);
  }

  /** The end of the game: everything lands at once. */
  flush(): Delivery[] {
    const left = [...this.flights.map((f) => f.delivery), ...this.loads.values()];
    this.flights = [];
    this.loads.clear();
    return left;
  }

  get active(): boolean { return this.running.size > 0 || this.flights.length > 0; }

  clear(): void { this.running.clear(); this.loads.clear(); this.flights = []; }
}
