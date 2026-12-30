// Shared contract for core, CLI and viewer. Rules are in RULES.md.
export type Color = "red" | "blue" | "green" | "yellow" | "purple";
export type MapName = "river" | "delta" | "lake";
export type Item = "bridge" | "light" | "roundabout" | "motorway";
export interface Point { x: number; y: number }

export interface GameConfig { seed: number; width: number; height: number; target: number; map?: MapName }
// Without `map` the stage 1 rules apply and old logs replay unchanged.

export type Command =
  | { type: "build"; path: Point[] }
  | { type: "remove"; cells: Point[] }
  | { type: "step"; ticks: number; stopOnSpawn?: boolean }
  // Stage 2 only:
  | { type: "choose"; option: 0 | 1 }
  | { type: "place"; item: "light" | "roundabout"; at: Point }
  | { type: "unplace"; at: Point }              // light or roundabout back to inventory
  | { type: "motorway"; from: Point; to: Point }
  | { type: "removeMotorway"; id: number };

export interface Reward { tiles: number; item: Item | null; count: number } // item null: tiles only, count 0
export interface Bridge { id: number; cells: Point[] }
export interface Motorway { id: number; from: Point; to: Point; ticks: number } // two-way, ticks = travel time
export interface Control { at: Point; item: "light" | "roundabout" }
/** Present only in stage 2 games. */
export interface Stage2State {
  map: MapName; water: Point[];
  offer: [Reward, Reward] | null;               // while set, `step` is rejected
  inventory: Record<Item, number>;
  bridges: Bridge[]; motorways: Motorway[]; controls: Control[];
}

export interface House { id: number; pos: Point; color: Color }
export interface Building {
  id: number; pos: Point; color: Color;
  pins: number;          // orders not yet picked up, including those with a car on the way
  overflowTicks: number; // loss at OVERFLOW_LIMIT
  cells?: Point[];       // stage 2: all 6 footprint cells, including the entrance `pos`
  kind?: "square" | "circle"; // stage 2
}
export interface Car {
  id: number; houseId: number; color: Color;
  status: "home" | "toBuilding" | "toHome";
  pos: Point;            // current cell
  from: Point | null;    // previous cell, null at home
  progress: number;      // ticks spent in the current cell
  waiting: number;       // ticks blocked after progress was complete
  targetId: number | null; // building id while toBuilding
  motorway?: { id: number; to: Point } | null; // set while driving on a motorway; pos is then the entry cell
}
export interface Edge { a: Point; b: Point } // a precedes b in (y, x) order

export type GameEvent =
  | { tick: number; type: "houseSpawned"; id: number; pos: Point; color: Color }
  | { tick: number; type: "buildingSpawned"; id: number; pos: Point; color: Color }
  | { tick: number; type: "week"; week: number; tilesAdded: number }
  | { tick: number; type: "buildingUpgraded"; id: number } // stage 2: square became circle
  | { tick: number; type: "overflowStarted"; id: number }
  | { tick: number; type: "gameOver"; buildingId: number }
  | { tick: number; type: "targetReached" };

/** Everything a player may see. Never contains the seed, RNG state or future spawns. */
export interface Observation {
  tick: number; week: number; score: number; target: number;
  status: "playing" | "lost" | "won";
  width: number; height: number; tilesLeft: number;
  roads: Point[]; edges: Edge[];
  houses: House[]; buildings: Building[]; cars: Car[];
  stage2?: Stage2State;
}

export interface CommandResult { ok: boolean; error?: string; events: GameEvent[] }

/** Implemented and exported by src/core.ts as `createGame`. */
export interface Game {
  apply(cmd: Command): CommandResult; // on ok:false the state is unchanged
  observe(): Observation;             // a deep copy
}
export type CreateGame = (config: GameConfig) => Game;

/** File format of games/<name>.json. Replaying `commands` reproduces the game. */
export interface GameLog { version: 1; config: GameConfig; commands: Command[] }

export const DEFAULTS = { width: 24, height: 16, target: 100 } as const;
export const TICKS_PER_SECOND = 10;
export const TICKS_PER_CELL = 5;
export const JUNCTION_GAP = 8;
export const STUCK_LIMIT = 100;
export const PIN_LIMIT = 6;
export const OVERFLOW_LIMIT = 300;
export const WEEK_TICKS = 600;
export const START_TILES = 30;
export const WEEK_TILES = 15;
export const CARS_PER_HOUSE = 2;

// Stage 2
export const STAGE2 = { width: 32, height: 20, target: 1000 } as const;
export const LIGHT_GAP = 3;       // junction with 3 edges
export const LIGHT_GAP_BUSY = 6;  // junction with 4 or more edges
export const ROUNDABOUT_GAP = 4;
export const CIRCLE_PIN_LIMIT = 8;
export const PIN_CAP = 10;
export const CIRCLE_PIN_CAP = 12;
export const ARRIVAL_RELIEF = 10; // overflowTicks removed by each arrival
export const MAX_MOTORWAYS_OFFERED = 9;
export const MOTORWAY_TICKS_PER_CELL = 2;
export const DIAGONAL_EXTRA_TICKS = 2;
