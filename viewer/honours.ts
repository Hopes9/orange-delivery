// Two small honours for trucks: pennants for the first trip after every 100 deliveries, and a leaf for the first truck with 50.
import type { Color, Observation } from "../src/types.ts";

export const PENNANTS_EVERY = 100, VETERAN_TRIPS = 50;
export type Honour = { type: "hundred"; trips: number } | { type: "veteran"; color: Color };

export class Honours {
  /** The truck with pennants. It keeps them until it is home. */
  flagged: number | null = null;
  veteran: number | null = null;
  private readonly trips = new Map<number, number>();
  private due = false; // the next truck that starts gets the pennants

  /** What two consecutive observations add. Call it with every pair once. */
  see(prev: Observation, next: Observation): Honour[] {
    const found: Honour[] = [], before = new Map(prev.cars.map((c) => [c.id, c.status]));
    const hundreds = Math.floor(next.score / PENNANTS_EVERY);
    if (next.status === "playing" && hundreds > Math.floor(prev.score / PENNANTS_EVERY)) {
      this.due = true;
      found.push({ type: "hundred", trips: hundreds * PENNANTS_EVERY });
    }
    for (const { id, color, status } of next.cars) {
      const old = before.get(id);
      if (this.due && old === "home" && status === "toBuilding") { this.flagged = id; this.due = false; }
      if (this.flagged === id && status === "home") this.flagged = null;
      if (old !== "toBuilding" || status !== "toHome") continue;
      const trips = (this.trips.get(id) ?? 0) + 1;
      this.trips.set(id, trips);
      if (trips < VETERAN_TRIPS || this.veteran !== null) continue;
      this.veteran = id;
      found.push({ type: "veteran", color });
    }
    return found;
  }
}
