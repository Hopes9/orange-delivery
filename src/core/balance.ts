// Balance numbers of the core. Contract constants (limits, tiles, gaps) are in types.ts.
import type { Color, Item, MapName, Reward } from "../types.ts";

export interface OrderBalance {
  /** Mean ticks between pins of one building in week 1. */
  meanStart: number;
  /** The mean is multiplied by this every week. */
  meanDecay: number;
  meanMin: number;
}
export interface Range { min: number; max: number }

/** An interval is uniform in mean * (1 - spread) to mean * (1 + spread). */
export const ORDER_SPREAD = 0.4;
/** Extra ticks before the first pin of a new building. */
export const ORDER_GRACE = 60;

/** Stage 1. Changing these breaks the replay of old logs. */
export const STAGE1_BALANCE = {
  orders: { meanStart: 130, meanDecay: 0.74, meanMin: 18 } as OrderBalance,
  maxBuildings: 6,
  /** Week 2 brings a building, from week 3 one comes every this many weeks. Every week brings 1 house. */
  buildingEveryWeeks: 2,
  /** No spawns after this week. Orders keep accelerating. */
  lastSpawnWeek: 12,
  /** Manhattan distance from a new house to a building of its color. */
  houseDistance: { min: 8, max: 13 } as Range,
  /** Least Manhattan distance from a new house to any building. */
  houseClearance: 7,
  /** Manhattan distance from a new building to the nearest building. */
  buildingDistance: { min: 6, max: 12 } as Range,
};

export const STAGE2_BALANCE = {
  orders: {
    river: { meanStart: 165, meanDecay: 0.87, meanMin: 20 },
    delta: { meanStart: 165, meanDecay: 0.88, meanMin: 20 },
    lake: { meanStart: 170, meanDecay: 0.865, meanMin: 18 },
  } as Record<MapName, OrderBalance>,
  /** Week in which a color gets its first building and house. Red starts at tick 0. */
  debuts: { 2: "blue", 3: "green", 5: "yellow", 7: "purple" } as Record<number, Color>,
  /** Other weeks divisible by this bring a building. */
  buildingEveryWeeks: 2,
  housesPerWeek: 3,
  /** From this week one square per interval becomes a circle, up to this share of all buildings. */
  upgrades: { firstWeek: 5, everyWeeks: 2, maxShare: 0.5 },
  /** Houses a color needs before one of its squares is upgraded. */
  housesPerSquare: 2,
  housesPerCircle: 4,
  /** A circle gets orders this many times as often as a square. */
  circleOrderRate: 2,
  /** Orders reach their minimum interval long before this week, so every game ends earlier. */
  lastSpawnWeek: 40,
  /** Manhattan distance from the first house of a group to the entrance of its building. */
  houseDistance: { min: 10, max: 18 } as Range,
  /** Chance that a house without a new building joins a group of its color. */
  groupChance: 0.85,
  /** A group with this many houses stops growing. */
  groupMax: 6,
  /** Manhattan distance from a new entrance to the nearest entrance. */
  buildingDistance: { min: 7, max: 13 } as Range,
};

/** Weekly packages by item. */
export const PACKAGES: Record<Item, Reward> = {
  bridge: { tiles: 20, item: "bridge", count: 1 },
  light: { tiles: 20, item: "light", count: 2 },
  roundabout: { tiles: 20, item: "roundabout", count: 1 },
  motorway: { tiles: 10, item: "motorway", count: 1 },
};
export const TILES_ONLY: Reward = { tiles: 30, item: null, count: 0 };
export const TILES_ONLY_CHANCE = 1 / 3;
