// What happened in player mode, as one typed stream for sound and other listeners. No DOM.
// `detect` compares two consecutive observations. A rejected command and a pause change no observation, player mode adds them.
import { OVERFLOW_LIMIT } from "../src/types.ts";
import type { Building, Color, Item, Observation, Point } from "../src/types.ts";

export type PlayEvent =
  | { type: "delivery"; color: Color; buildingId: number; carId: number } // the stream has it when the orange lands
  | { type: "newOrder"; color: Color; buildingId: number; count: number }
  | { type: "newFarm"; color: Color; id: number; pos: Point }
  | { type: "newMarket"; color: Color; id: number; pos: Point }
  | { type: "upgrade"; color: Color; buildingId: number }        // a market became juice works
  | { type: "overflowStart"; color: Color; buildingId: number }  // the first tick above the limit
  | { type: "overflowDanger"; color: Color; buildingId: number } // DANGER_TICKS passed
  | { type: "weekStart"; week: number }
  | { type: "rewardChosen"; tiles: number; item: Item | null; count: number }
  | { type: "build"; what: "road" | "light" | "roundabout" | "motorway"; cells: number } // cells: new road cells
  | { type: "erase"; what: "road" | "light" | "roundabout" | "motorway"; cells: number } // cells: returned tiles
  | { type: "reject"; error: string } // the text of the core
  | { type: "pause"; paused: boolean }
  | { type: "win"; score: number }
  | { type: "loss"; score: number; buildingId: number };

/** Ticks of overflow. The ring turns orange at 40% of the limit, and red for the last 100 ticks, 10 seconds at 1x. */
export const WARN_TICKS = OVERFLOW_LIMIT * 0.4;
export const DANGER_TICKS = OVERFLOW_LIMIT - 100;

const byId = <T extends { id: number }>(list: T[]): Map<number, T> => new Map(list.map((o) => [o.id, o]));
const at = (p: Point): string => `${p.x},${p.y}`;

/** Events between two consecutive observations: one tick, or one command. */
export function detect(prev: Observation, next: Observation): PlayEvent[] {
  const events: PlayEvent[] = [];
  const cars = byId(prev.cars), houses = byId(prev.houses), markets = byId(prev.buildings), now = byId(next.buildings);
  const arrived = new Map<number, number>(); // building id -> deliveries
  for (const car of next.cars) {
    const before = cars.get(car.id), goal = before?.status === "toBuilding" ? now.get(before.targetId ?? -1) : undefined;
    if (!goal || car.status !== "toHome") continue; // without a route a truck goes from toBuilding to home
    arrived.set(goal.id, (arrived.get(goal.id) ?? 0) + 1);
    events.push({ type: "delivery", color: car.color, buildingId: goal.id, carId: car.id });
  }
  for (const { id, color, pos } of next.houses) if (!houses.has(id)) events.push({ type: "newFarm", color, id, pos });
  for (const b of next.buildings) {
    const { id, color, pos } = b, before = markets.get(id);
    if (!before) events.push({ type: "newMarket", color, id, pos });
    const count = b.pins + (arrived.get(id) ?? 0) - (before?.pins ?? 0);
    if (count > 0) events.push({ type: "newOrder", color, buildingId: id, count });
    if (b.kind === "circle" && before?.kind !== "circle") events.push({ type: "upgrade", color, buildingId: id });
    const old = before?.overflowTicks ?? 0;
    if (old === 0 && b.overflowTicks > 0) events.push({ type: "overflowStart", color, buildingId: id });
    if (old < DANGER_TICKS && b.overflowTicks >= DANGER_TICKS) events.push({ type: "overflowDanger", color, buildingId: id });
  }
  if (next.week > prev.week) events.push({ type: "weekStart", week: next.week });
  if (prev.stage2 && next.stage2 && prev.stage2.offer && !next.stage2.offer) {
    const tiles = next.tilesLeft - prev.tilesLeft; // both options may give the same tiles, so the item decides
    const reward = prev.stage2.offer.find((r) => r.tiles === tiles
      && (r.item === null || next.stage2!.inventory[r.item] - prev.stage2!.inventory[r.item] === r.count));
    if (reward) events.push({ type: "rewardChosen", tiles, item: reward.item, count: reward.count });
  }
  events.push(...changes(prev, next));
  if (prev.status === "playing" && next.status === "won") events.push({ type: "win", score: next.score });
  if (prev.status === "playing" && next.status === "lost") {
    const full = [...next.buildings].sort((a, b) => b.overflowTicks - a.overflowTicks)[0];
    events.push({ type: "loss", score: next.score, buildingId: full.id });
  }
  return events;
}

/** Roads, lights, roundabouts and motorways that were added or removed. */
function changes(prev: Observation, next: Observation): PlayEvent[] {
  const events: PlayEvent[] = [];
  const known = new Set(prev.roads.map(at));
  const cells = next.roads.filter((p) => !known.has(at(p))).length;
  const gone = prev.roads.length + cells - next.roads.length;
  // A path over known cells can still add links between them.
  if (cells > 0 || (gone === 0 && next.edges.length > prev.edges.length)) events.push({ type: "build", what: "road", cells });
  if (gone > 0) events.push({ type: "erase", what: "road", cells: gone });
  const controls = (o: Observation): Map<string, "light" | "roundabout"> => new Map(o.stage2?.controls.map((c) => [`${c.item} ${at(c.at)}`, c.item]));
  const motorways = (o: Observation): Map<string, "motorway"> => new Map(o.stage2?.motorways.map((m) => [`motorway ${m.id}`, "motorway"]));
  for (const list of [controls, motorways]) {
    const old = list(prev), now = list(next);
    for (const [name, what] of now) if (!old.has(name)) events.push({ type: "build", what, cells: 0 });
    // Removing a road also returns the lights on it. The road says enough.
    if (gone === 0) for (const [name, what] of old) if (!now.has(name)) events.push({ type: "erase", what, cells: 0 });
  }
  return events;
}

/** The stream. `on` returns the function that stops the listener. */
export class EventStream {
  private readonly listeners = new Set<(event: PlayEvent) => void>();

  on(listener: (event: PlayEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(event: PlayEvent): void { for (const listener of this.listeners) listener(event); }
}
