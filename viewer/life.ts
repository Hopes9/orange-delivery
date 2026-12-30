// What the board remembers about one game besides its last observation: ages, last trips, places of small things.
// A mode makes one Life for every game it opens and shows it every observation once.
import { WEEK_TICKS } from "../src/types.ts";
import type { CreateGame, GameLog, Observation, Point } from "../src/types.ts";
import { Drive } from "./detail/drive.ts";
import { FarmMemory } from "./detail/farms.ts";
import { MarketMemory } from "./detail/markets.ts";
import { Nature } from "./detail/nature.ts";
import { RoadMemory } from "./detail/roads.ts";
import { TruckMemory } from "./detail/trucks.ts";
import { Weather } from "./detail/weather.ts";
import type { Delivery } from "./effects.ts";
import type { Box } from "./geometry.ts";
import { Honours } from "./honours.ts";
import type { Honour } from "./honours.ts";
import { calm } from "./motion.ts";

/** What the drawing functions in detail/ need to know besides the observation. */
export interface Env {
  time: number;     // seconds, stands still on pause: waves, clouds, wind
  now: number;      // seconds, never stands still: answers to events, because roads are also built on pause
  tick: number;     // game time with a fraction
  week: number; weekPart: number;
  calm: boolean;
  view: Box;        // the visible part of the plane in cells
}

/** `tick` may have a fraction. The week follows from it, so light and season change without a jump between two ticks. */
export function makeEnv(tick: number, time: number, now: number, view: Box): Env {
  const weeks = Math.max(0, tick) / WEEK_TICKS, week = Math.floor(weeks);
  return { time, now, tick, week: week + 1, weekPart: weeks - week, calm: calm(), view };
}

const LONG_AGO = -1e6;
const PAST_STEP = 5; // ticks between two looks at the past, the time of a truck on one cell

export class Life {
  readonly drive = new Drive();
  readonly trucks = new TruckMemory();
  readonly farms = new FarmMemory();
  readonly markets = new MarketMemory();
  readonly roads = new RoadMemory();
  readonly honours = new Honours();
  readonly nature = new Nature();
  readonly weather = new Weather();
  private last: Observation | null = null;

  /** A life that remembers a game from its start: ages of trees, trips of trucks, juice. About 0.1 s for 12 weeks. */
  static of(createGame: CreateGame, log: Pick<GameLog, "config" | "commands">): Life {
    const life = new Life(), game = createGame(log.config);
    life.see(game.observe());
    for (const cmd of log.commands) {
      if (cmd.type !== "step") { game.apply(cmd); continue; }
      for (let left = cmd.ticks; left > 0; left -= PAST_STEP) {
        game.apply({ ...cmd, ticks: Math.min(left, PAST_STEP) });
        life.see(game.observe());
      }
    }
    life.see(game.observe());
    return life;
  }

  /**
   * Takes the next observation and returns the honours it brought. The same observation again costs nothing.
   * `now` is in seconds. Without it the past of a saved game is told, which starts no animation.
   * `path` is the path of the build command that led here.
   */
  see(obs: Observation, now = LONG_AGO, path?: Point[]): Honour[] {
    const prev = this.last;
    if (obs === prev) return [];
    this.last = obs;
    const drive = now === LONG_AGO ? undefined : this.drive; // the past is told in steps that are too long to drive
    drive?.observe(obs);
    this.trucks.observe(obs, drive);
    this.farms.observe(obs, now, drive);
    this.markets.update(obs, { time: now });
    this.roads.update(obs, { time: now, calm: calm() || now === LONG_AGO }, path);
    this.nature.watch(obs);
    return prev && obs.tick > prev.tick ? this.honours.see(prev, obs) : [];
  }

  /** The orange of a delivery reached its plate. */
  land({ buildingId }: Delivery, now: number): void { this.markets.land(buildingId, now); }

  /** Something still moves that was started by an event. The board must then be drawn even on pause. */
  busy(now: number): boolean {
    return this.nature.busy || this.roads.busy(now) || this.markets.busy(now) || this.farms.newFarms(now).size > 0;
  }
}
