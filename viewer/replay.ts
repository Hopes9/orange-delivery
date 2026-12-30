// Replays a GameLog through a core passed in as createGame. No DOM and no Node APIs.
import type { Command, CreateGame, Game, GameEvent, GameLog, Observation, Reward } from "../src/types.ts";

export const MAX_STEP = 5000;

export interface Choice { tick: number; week: number; offer: [Reward, Reward]; option: 0 | 1 }

function stopsStep(event: GameEvent): boolean {
  return event.type === "houseSpawned" || event.type === "buildingSpawned" || event.type === "week";
}

/** True when `next` has the same config and starts with every command of `prev`. */
export function isExtension(prev: GameLog, next: GameLog): boolean {
  if (JSON.stringify(prev.config) !== JSON.stringify(next.config)) return false;
  if (next.commands.length < prev.commands.length) return false;
  return prev.commands.every((cmd, i) => JSON.stringify(cmd) === JSON.stringify(next.commands[i]));
}

export class Replay {
  /** Commands the core rejected. A log written by the same core produces none. */
  errors: { index: number; error: string }[] = [];
  /** Weekly choices replayed so far. */
  choices: Choice[] = [];
  observation: Observation;
  private createGame: CreateGame;
  private log: GameLog;
  private game: Game;
  private index = 0; // command being played
  private stepDone = 0; // ticks of that command already played

  constructor(createGame: CreateGame, log: GameLog) {
    this.createGame = createGame;
    this.log = { ...log, commands: [...log.commands] };
    this.game = createGame(log.config);
    this.observation = this.game.observe();
    this.settle();
  }

  get tick(): number { return this.observation.tick; }
  get atEnd(): boolean { return this.index >= this.log.commands.length; }

  restart(): void {
    this.game = this.createGame(this.log.config);
    this.index = 0;
    this.stepDone = 0;
    this.errors = [];
    this.choices = [];
    this.observation = this.game.observe();
    this.settle();
  }

  /** Adds commands after the known ones. Playback continues from the current tick. */
  append(commands: Command[]): void {
    this.log.commands.push(...commands);
    this.settle();
  }

  /**
   * Plays at most `ticks` ticks, splitting and joining `step` commands as needed.
   * Commands other than `step` at the reached tick are applied before it returns.
   */
  advance(ticks: number): GameEvent[] {
    const events: GameEvent[] = [];
    let left = ticks;
    while (left > 0 && !this.atEnd) {
      const cmd = this.log.commands[this.index];
      if (cmd.type !== "step") { this.settle(); continue; }
      if (!Number.isInteger(cmd.ticks) || cmd.ticks < 1 || cmd.ticks > MAX_STEP) { // splitting would hide a step the core rejects
        this.reject(`ticks must be an integer from 1 to ${MAX_STEP}`);
        continue;
      }
      const chunk = Math.min(left, cmd.ticks - this.stepDone, MAX_STEP);
      const before = this.tick;
      const result = this.game.apply({ ...cmd, ticks: chunk });
      if (!result.ok) { this.reject(result.error); continue; }
      this.observation = this.game.observe();
      const played = this.tick - before;
      events.push(...result.events);
      this.stepDone += played;
      left -= played;
      // A spawn on the last tick of a chunk leaves played === chunk, so events decide here.
      // In stage 2 a new offer ends any step.
      const stopped = played < chunk || this.observation.status !== "playing"
        || Boolean(this.observation.stage2?.offer)
        || (cmd.stopOnSpawn === true && result.events.some(stopsStep));
      if (stopped || this.stepDone >= cmd.ticks) this.nextCommand();
    }
    this.settle();
    return events;
  }

  /** Moves to `tick`, or to the end of the log if it is shorter. Backwards replays from tick 0. */
  seek(tick: number): void {
    if (tick < this.tick) this.restart();
    this.advance(tick - this.tick);
  }

  /** Applies every command that comes before the next step. */
  private settle(): void {
    let changed = false;
    while (!this.atEnd) {
      const cmd = this.log.commands[this.index];
      if (cmd.type === "step") break;
      const result = this.game.apply(cmd);
      if (!result.ok) { this.reject(result.error); continue; }
      // No command before `choose` changes the offer, so the last observation still holds it.
      const offer = this.observation.stage2?.offer;
      if (cmd.type === "choose" && offer) {
        this.choices.push({ tick: this.tick, week: this.observation.week, offer, option: cmd.option });
      }
      changed = true;
      this.nextCommand();
    }
    if (changed) this.observation = this.game.observe();
  }

  private nextCommand(): void { this.index++; this.stepDone = 0; }

  private reject(error = "unknown error"): void {
    this.errors.push({ index: this.index, error });
    this.nextCommand();
  }
}
