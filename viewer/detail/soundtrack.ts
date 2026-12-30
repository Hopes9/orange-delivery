// Turns the state of the map and the actions of the player into calls of Sound. Nothing here makes sound by itself:
// two equal observations give no event, so a still map is silent.
import type { Color, Command, Observation, Point } from "../../src/types.ts";
import { pinLimit } from "../geometry.ts";
import { dangerLevel, panOf, waterDistance } from "../sound.ts";
import type { Place, Sound } from "../sound.ts";

/**
 * Something that happened on the map. `x` is the column of the event, a market gives the middle of its footprint.
 * `big` marks a juice works. Heard as:
 *   delivery   a truck reached its market     crate and the note of the network, heavier and longer at a juice works
 *   departure  a truck left its farm          short pluck an octave below the note
 *   order      a market got a new order       paper and a high note of the network
 *   farm, market, upgrade, overflow           their own short figures
 *   week, win, loss                           bell and closing figures in the middle, they belong to the whole map
 */
export type MapEvent =
  | { type: "delivery" | "order"; color: Color; x: number; big: boolean }
  | { type: "departure" | "farm" | "market"; color: Color; x: number }
  | { type: "upgrade" | "overflow"; x: number }
  | { type: "week" } | { type: "win" } | { type: "loss" };

type Market = Observation["buildings"][number];
/** A longer gap is a jump of a replay. Its events are not news, so they stay silent. */
export const JUMP_TICKS = 50;
const SHORE = 3; // cells, the range of waterGain() in sound.ts

const middleX = ({ cells, pos }: Market): number => (cells?.length ? cells.reduce((sum, c) => sum + c.x, 0) / cells.length : pos.x);
const isFull = (b: Market): boolean => b.pins > pinLimit(b); // the core starts an overflow by the same rule

/** What happened between two observations of one game. The order is the order of importance: a rare event finds a free voice first. */
export function mapEvents(before: Observation, after: Observation): MapEvent[] {
  const passed = after.tick - before.tick;
  if (passed <= 0 || passed > JUMP_TICKS) return [];
  const events: MapEvent[] = [], common: MapEvent[] = [];
  if (after.status !== before.status && after.status !== "playing") events.push({ type: after.status === "won" ? "win" : "loss" });
  if (after.week > before.week) events.push({ type: "week" });

  const cars = new Map(before.cars.map((c) => [c.id, c])), farms = new Map(after.houses.map((h) => [h.id, h]));
  const markets = new Map(before.buildings.map((b) => [b.id, b]));
  const served = new Map<number, number>(); // market id -> deliveries
  for (const car of after.cars) {
    const old = cars.get(car.id);
    // A truck sent home by a removed road goes straight to "home": this is not a delivery.
    if (old?.status === "toBuilding" && car.status === "toHome") served.set(old.targetId!, (served.get(old.targetId!) ?? 0) + 1);
    if (car.status === "toBuilding" && old?.status !== "toBuilding") {
      common.push({ type: "departure", color: car.color, x: farms.get(car.houseId)?.pos.x ?? car.pos.x });
    }
  }
  for (const b of after.buildings) {
    const old = markets.get(b.id), x = middleX(b), big = b.kind === "circle", count = served.get(b.id) ?? 0;
    if (!old) events.push({ type: "market", color: b.color, x });
    else {
      if (big && old.kind !== "circle") events.push({ type: "upgrade", x });
      if (isFull(b) && !isFull(old)) events.push({ type: "overflow", x });
    }
    for (let i = 0; i < count; i++) common.unshift({ type: "delivery", color: b.color, x, big });
    if (b.pins - (old?.pins ?? 0) + count > 0) common.push({ type: "order", color: b.color, x, big });
  }
  const known = new Set(before.houses.map((h) => h.id));
  for (const h of after.houses) if (!known.has(h.id)) events.push({ type: "farm", color: h.color, x: h.pos.x });
  return [...events, ...common];
}

export interface FrameState {
  paused: boolean;
  pointer?: Point | null; // in cell units, null outside the board
}

/** One object for the whole page. Its only memory is the road being drawn. */
export class Soundtrack {
  #sound: Sound;
  #drawn = 0; // cells of the road under the pointer that were already heard

  constructor(sound: Sound) { this.#sound = sound; }

  /** A game was opened or left. */
  open(paused: boolean): void {
    this.#drawn = 0;
    this.#sound.reset(paused);
  }

  /**
   * Call after every step of the clock with the observations before and after it. One tick or several, up to JUMP_TICKS.
   * `flights`: the map shows how each orange flies, so its sound comes with `land`.
   */
  step(before: Observation, after: Observation, flights = false): void {
    for (const event of mapEvents(before, after)) if (!flights || event.type !== "delivery") this.hear(event, after.width);
  }

  /** An orange reached its plate. */
  land(buildingId: number, obs: Observation): void {
    const market = obs.buildings.find((b) => b.id === buildingId);
    if (market) this.hear({ type: "delivery", color: market.color, x: middleX(market), big: market.kind === "circle" }, obs.width);
  }

  /** Plays one event of the map. `width` is the width of the map in cells. */
  hear(event: MapEvent, width: number): void {
    const sound = this.#sound;
    if (event.type === "week") return sound.weekStart();
    if (event.type === "win") return sound.win();
    if (event.type === "loss") return sound.loss();
    const place: Place = { pan: panOf(event.x, width) };
    switch (event.type) {
      case "delivery": return sound.delivery(event.color, { ...place, big: event.big });
      case "order": return sound.newOrder(event.color, { ...place, big: event.big });
      case "departure": return sound.departure(event.color, place);
      case "farm": return sound.newFarm(event.color, place);
      case "market": return sound.newMarket(event.color, place);
      case "upgrade": return sound.upgrade(place);
      case "overflow": return sound.overflowStart(place);
    }
  }

  /**
   * Call every frame. Trucks and the week set the tempo and the hum, the fullest market creaks from its own side,
   * water is heard only within SHORE cells of the pointer. While a reward is offered or the game is over nothing moves, so nothing hums.
   */
  frame(obs: Observation, { paused, pointer = null }: FrameState): void {
    const moving = obs.status === "playing" && !obs.stage2?.offer;
    if (moving && paused) this.#sound.pause(); else if (moving) this.#sound.resume();
    this.#sound.traffic(moving ? obs.cars.filter((c) => c.status !== "home").length : 0, obs.week);
    const fullest = obs.buildings.reduce<Market | null>((a, b) => (b.overflowTicks > (a?.overflowTicks ?? 0) ? b : a), null);
    if (moving && fullest) this.#sound.overflowDanger(dangerLevel([fullest]), { pan: panOf(middleX(fullest), obs.width) });
    else this.#sound.overflowDanger(0);
    const shore = waterDistance(pointer, obs.stage2?.water);
    this.#sound.waterNear(shore !== null && shore <= SHORE ? shore : null);
  }

  /** The road under the pointer, null when the button is released. Every new cell is heard, a shorter road is not. */
  draw(path: readonly Point[] | null, obs: Observation): void {
    const length = path?.length ?? 0, grown = length > this.#drawn && length > 1;
    this.#drawn = length;
    if (!grown) return;
    const cell = path![length - 1], water = obs.stage2?.water.some((w) => w.x === cell.x && w.y === cell.y) ?? false;
    this.#sound.drawCell(length, water, { pan: panOf(cell.x, obs.width) });
  }

  /** The answer of the core to a command of the player. `obs` is the observation before the command. Steps are not actions. */
  command(cmd: Command, ok: boolean, obs: Observation): void {
    const sound = this.#sound, at = (p: Point): Place => ({ pan: panOf(p.x, obs.width) });
    if (cmd.type === "step") return;
    if (!ok) return sound.reject();
    switch (cmd.type) {
      case "choose": return sound.rewardChosen();
      case "build": return sound.build(cmd.path.length, at(cmd.path[cmd.path.length - 1]));
      case "remove": return cmd.cells.length > 0 ? sound.erase(cmd.cells.length, false, at(cmd.cells[0])) : undefined;
      case "place": return sound.build(1, at(cmd.at));
      case "unplace": return sound.erase(1, false, at(cmd.at));
      case "motorway":
        return sound.build(Math.hypot(cmd.to.x - cmd.from.x, cmd.to.y - cmd.from.y), { pan: panOf((cmd.from.x + cmd.to.x) / 2, obs.width) });
      case "removeMotorway": {
        const road = obs.stage2?.motorways.find((m) => m.id === cmd.id);
        return sound.erase(1, true, road && { pan: panOf((road.from.x + road.to.x) / 2, obs.width) });
      }
    }
  }

  /** A plan was refused before it reached the core. */
  reject(): void { this.#sound.reject(); }
}
