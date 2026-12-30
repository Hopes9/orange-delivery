// Command line player. Every call replays games/<name>.json through the core.
import { randomInt } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Command, CommandResult, CreateGame, Game, GameConfig, GameLog, MapName, Observation, Point } from "./types.ts";
import { DEFAULTS, STAGE2 } from "./types.ts";
import { ITEMS, renderEvent, renderProblems, renderReward, renderState } from "./render.ts";

export interface CliDeps { createGame: CreateGame; gamesDir: string; readStdin?: () => string; lockWaitMs?: number }
export interface CliResult { code: number; stdout: string; stderr: string }

const MAX_STEP = 5000;
const LOCK_WAIT_MS = 30_000;
const LOCK_POLL_MS = 20;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const MAX_SEED = 2 ** 32 - 1;

const MAPS: MapName[] = ["river", "delta", "lake"];

const USAGE = `usage: npm run -s play -- <command>
  new <name> [--map river|delta|lake] [--seed N] [--target N]
  state <name> [--json | --brief]
  build <name> 3,4 3,9 7,9      path points, segments between them are expanded
  remove <name> 3,4 3,5         exact cells
  step <name> <ticks> [--until-spawn] [--brief]
  batch <name> [--brief]        reads commands from stdin, one per line, without the game name
games created with --map also allow diagonal segments such as 3,4 6,7 and have:
  choose <name> 1|2
  place <name> light|roundabout 3,4
  unplace <name> 3,4
  motorway <name> 3,4 20,9
  remove-motorway <name> <id>`;

class CliError extends Error {}

/** A CLI error that still has output to show, such as the applied part of a batch. */
class PartialError extends CliError {
  readonly stdout: string;
  constructor(message: string, stdout: string) {
    super(message);
    this.stdout = stdout;
  }
}

type FlagKind = "value" | "boolean";

function parseArgs(args: string[], kinds: Record<string, FlagKind>): { words: string[]; flags: Map<string, string> } {
  const words: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      words.push(arg);
      continue;
    }
    if (!Object.hasOwn(kinds, arg)) {
      const known = Object.keys(kinds).join(", ") || "none";
      throw new CliError(`unknown option ${arg}, options for this command: ${known}`);
    }
    if (flags.has(arg)) throw new CliError(`option ${arg} is given twice`);
    if (kinds[arg] === "value") {
      if (i + 1 >= args.length) throw new CliError(`option ${arg} needs a value`);
      flags.set(arg, args[++i]);
    } else {
      flags.set(arg, "");
    }
  }
  return { words, flags };
}

function parseInteger(text: string, label: string, min: number, max: number): number {
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < min || value > max) {
    throw new CliError(`${label} must be a whole number from ${min} to ${max}, got "${text}"`);
  }
  return value;
}

function parsePoints(words: string[], width: number, height: number): Point[] {
  return words.map((word) => {
    const match = /^(-?\d+),(-?\d+)$/.exec(word);
    if (!match) throw new CliError(`bad cell "${word}", expected x,y such as 3,4`);
    const point = { x: Number(match[1]), y: Number(match[2]) };
    if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
      throw new CliError(`cell ${word} is outside the grid, x is 0 to ${width - 1}, y is 0 to ${height - 1}`);
    }
    return point;
  });
}

/** Expands segments between corners into every cell on the way. Diagonal ones need |dx| = |dy|. */
export function expandPath(corners: Point[], allowDiagonal: boolean): Point[] {
  const cells = corners.slice(0, 1);
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1];
    const b = corners[i];
    const segment = `${a.x},${a.y} to ${b.x},${b.y}`;
    if (a.x === b.x && a.y === b.y) throw new CliError(`segment ${segment} has zero length`);
    if (a.x !== b.x && a.y !== b.y) {
      if (!allowDiagonal) throw new CliError(`segment ${segment} is diagonal, add a corner cell`);
      if (Math.abs(b.x - a.x) !== Math.abs(b.y - a.y)) {
        throw new CliError(`segment ${segment} is not straight, a diagonal needs equal x and y distances, add a corner cell`);
      }
    }
    const dx = Math.sign(b.x - a.x);
    const dy = Math.sign(b.y - a.y);
    let { x, y } = a;
    while (x !== b.x || y !== b.y) {
      x += dx;
      y += dy;
      cells.push({ x, y });
    }
  }
  return cells;
}

function parseName(name: string | undefined): string {
  if (name === undefined) throw new CliError(`game name is missing\n${USAGE}`);
  if (!/^[a-z0-9-]+$/.test(name)) {
    throw new CliError(`bad game name "${name}", allowed characters: a-z, 0-9 and -`);
  }
  return name;
}

const serialize = (log: GameLog): string => JSON.stringify(log) + "\n";

function writeTemp(file: string, text: string): string {
  const temp = `${file}.${process.pid}.${randomInt(2 ** 32)}.tmp`;
  fs.writeFileSync(temp, text, { flag: "wx" });
  return temp;
}

function createLog(file: string, log: GameLog): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = writeTemp(file, serialize(log));
  try {
    fs.linkSync(temp, file); // fails with EEXIST, where rename would overwrite
  } finally {
    fs.rmSync(temp);
  }
}

function replaceLog(file: string, previousText: string, log: GameLog): void {
  const temp = writeTemp(file, serialize(log));
  try {
    if (fs.readFileSync(file, "utf8") !== previousText) {
      throw new CliError("another command changed this game at the same time, nothing was applied, run it again");
    }
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Creates a lock file that names this process, or returns null when the lock is taken. */
function tryLock(lock: string): string | null {
  const token = `${process.pid} ${randomInt(2 ** 32)}\n`;
  const temp = writeTemp(lock, token);
  try {
    // A link appears with its content, so another process never reads a lock without a pid.
    fs.linkSync(temp, lock);
    return token;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return null;
  } finally {
    fs.rmSync(temp);
  }
}

function readLock(lock: string): string | null {
  try {
    return fs.readFileSync(lock, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
}

function isDead(token: string): boolean {
  const pid = Number(/^([1-9]\d*) /.exec(token)?.[1]);
  if (!Number.isSafeInteger(pid)) return false; // not written by tryLock
  try {
    process.kill(pid, 0); // signal 0 only checks that the process exists
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Waits for the lock. Returns after creating it, or throws at the deadline. */
function acquireLock(lock: string, deadline: number): void {
  while (tryLock(lock) === null) {
    const holder = readLock(lock);
    if (holder !== null && isDead(holder)) {
      // Two processes may see the same dead holder. The second lock lets one of them delete at a time,
      // and the comparison keeps it from deleting a lock that was taken in between.
      const takeover = `${lock}.takeover`;
      acquireLock(takeover, deadline);
      try {
        if (readLock(lock) === holder) fs.rmSync(lock);
      } finally {
        fs.rmSync(takeover, { force: true });
      }
      continue;
    }
    if (Date.now() >= deadline) {
      throw new CliError(`the game is busy, lock ${lock} is held by process ${holder?.split(" ")[0] ?? "unknown"}, nothing was applied, run it again`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
  }
}

/** Runs a load, apply and save sequence that no other process can interleave with. */
function withLock<T>(name: string, deps: CliDeps, run: () => T): T {
  if (!fs.existsSync(logFile(name, deps))) throw missingGame(name);
  const lock = path.join(deps.gamesDir, `${name}.lock`);
  // `run` is synchronous. With a listener a signal cannot end the process before the lock is released,
  // so an interrupted command still completes and reports its real result.
  const ignore = (): void => {};
  for (const signal of SIGNALS) process.on(signal, ignore);
  try {
    acquireLock(lock, Date.now() + (deps.lockWaitMs ?? LOCK_WAIT_MS));
    try {
      return run();
    } finally {
      fs.rmSync(lock, { force: true });
    }
  } finally {
    for (const signal of SIGNALS) process.off(signal, ignore);
  }
}

const logFile = (name: string, deps: CliDeps): string => path.join(deps.gamesDir, `${name}.json`);

const missingGame = (name: string): CliError =>
  new CliError(`game "${name}" does not exist, create it with: new ${name}`);

interface Loaded { game: Game; log: GameLog; text: string; file: string }

function load(name: string, deps: CliDeps): Loaded {
  const file = logFile(name, deps);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") throw missingGame(name);
    throw new CliError(`the log of game "${name}" cannot be read: ${code}`);
  }
  let log: GameLog;
  try {
    log = JSON.parse(text);
  } catch {
    // The parser message quotes the file, which would reveal the seed.
    throw new CliError(`the log of game "${name}" is not valid JSON`);
  }
  if (log?.version !== 1 || !log.config || !Array.isArray(log.commands)) {
    throw new CliError(`the log of game "${name}" is not a version 1 game log`);
  }
  const reason = (error: unknown): string => {
    const message = error instanceof Error ? error.message : String(error);
    return message.replaceAll(String(log.config.seed), "<seed>");
  };
  let game: Game;
  try {
    game = deps.createGame(log.config);
  } catch (error) {
    throw new CliError(`the log of game "${name}" has a bad config: ${reason(error)}`);
  }
  log.commands.forEach((command, i) => {
    const label = `the log of game "${name}" does not replay, command ${i + 1}`;
    if (typeof command?.type !== "string") throw new CliError(`${label} is not a command`);
    let result: CommandResult;
    try {
      result = game.apply(command);
    } catch (error) {
      throw new CliError(`${label} (${command.type}) is damaged: ${reason(error)}`);
    }
    if (!result.ok) throw new CliError(`${label} (${command.type}) failed: ${result.error}`);
  });
  return { game, log, text, file };
}

function save({ file, text, log }: Loaded, commands: Command[]): void {
  replaceLog(file, text, { ...log, commands: [...log.commands, ...commands] });
}

function withSeed(text: string, obs: Observation, log: GameLog): string {
  return obs.status === "playing" ? text : `${text}\nseed ${log.config.seed}`;
}

function expectWords(words: string[], min: number, max: number, need: string): void {
  if (words.length < min) throw new CliError(need);
  if (words.length > max) throw new CliError(`unexpected argument "${words[max]}"`);
}

const COMMAND_FLAGS: Record<string, Record<string, FlagKind>> = {
  build: {}, remove: {}, step: { "--until-spawn": "boolean", "--brief": "boolean" },
  choose: {}, place: {}, unplace: {}, motorway: {}, "remove-motorway": {},
};
const STAGE1_VERBS = ["build", "remove", "step"];

/** Turns the words after the verb (and after the game name) into a core command. */
function parseCommand(verb: string, words: string[], flags: Map<string, string>, config: GameConfig): Command {
  if (!config.map && !STAGE1_VERBS.includes(verb)) {
    throw new CliError(`${verb} works only in games created with --map`);
  }
  const points = (list: string[]): Point[] => parsePoints(list, config.width, config.height);
  switch (verb) {
    case "build":
      expectWords(words, 2, Infinity, "build needs at least 2 cells written as x,y");
      return { type: "build", path: expandPath(points(words), config.map !== undefined) };
    case "remove":
      expectWords(words, 1, Infinity, "remove needs at least 1 cell written as x,y");
      return { type: "remove", cells: points(words) };
    case "step": {
      expectWords(words, 1, 1, "step needs a number of ticks");
      const command: Command = { type: "step", ticks: parseInteger(words[0], "ticks", 1, MAX_STEP) };
      if (flags.has("--until-spawn")) command.stopOnSpawn = true;
      return command;
    }
    case "choose":
      expectWords(words, 1, 1, "choose needs an option, 1 or 2");
      return { type: "choose", option: parseInteger(words[0], "option", 1, 2) === 1 ? 0 : 1 };
    case "place": {
      expectWords(words, 2, 2, "place needs an item and a cell, such as: light 3,4");
      const item = words[0];
      if (item !== "light" && item !== "roundabout") {
        throw new CliError(`bad item "${item}", expected light or roundabout`);
      }
      return { type: "place", item, at: points(words.slice(1))[0] };
    }
    case "unplace":
      expectWords(words, 1, 1, "unplace needs a cell written as x,y");
      return { type: "unplace", at: points(words)[0] };
    case "motorway": {
      expectWords(words, 2, 2, "motorway needs 2 cells written as x,y");
      const [from, to] = points(words);
      return { type: "motorway", from, to };
    }
    case "remove-motorway":
      expectWords(words, 1, 1, "remove-motorway needs a motorway id");
      return { type: "removeMotorway", id: parseInteger(words[0], "motorway id", 0, Number.MAX_SAFE_INTEGER) };
    default:
      throw new CliError(`unknown command "${verb}"`);
  }
}

/** Reports one applied command: what was done, then tiles and items that changed. */
function describe(command: Command, before: Observation, after: Observation, { events }: CommandResult): string {
  const cell = (p: Point): string => `${p.x},${p.y}`;
  let done: string;
  switch (command.type) {
    case "step":
      return [
        `advanced ${after.tick - before.tick} of ${command.ticks} ticks`,
        events.length > 0 ? "events:" : "events: none",
        ...events.map((e) => `  ${renderEvent(e, after)}`),
      ].join("\n");
    case "build": done = `build ${command.path.map(cell).join(" ")}`; break;
    case "remove": done = `remove ${command.cells.map(cell).join(" ")}`; break;
    case "choose": {
      const reward = before.stage2?.offer?.[command.option];
      done = `choose ${command.option + 1}${reward ? ` (${renderReward(reward)})` : ""}`;
      break;
    }
    case "place": done = `place ${command.item} ${cell(command.at)}`; break;
    case "unplace": done = `unplace ${cell(command.at)}`; break;
    case "motorway": {
      const old = new Set(before.stage2?.motorways.map((m) => m.id));
      const added = after.stage2?.motorways.find((m) => !old.has(m.id));
      done = `motorway ${cell(command.from)} <-> ${cell(command.to)}${added ? `, id ${added.id}, ${added.ticks} ticks` : ""}`;
      break;
    }
    case "removeMotorway": done = `remove-motorway ${command.id}`; break;
  }
  const changes = [`tiles ${before.tilesLeft} -> ${after.tilesLeft}`];
  for (const item of ITEMS) {
    const [was, now] = [before.stage2?.inventory[item], after.stage2?.inventory[item]];
    if (was !== now) changes.push(`${item} ${was} -> ${now}`);
  }
  return `ok: ${done}\n${changes.join(", ")}`;
}

/** Applies one parsed command to the loaded game without saving it. */
function play(game: Game, command: Command): string {
  const before = game.observe();
  const result = game.apply(command);
  if (!result.ok) throw new CliError(result.error ?? "the command was rejected without a reason");
  return describe(command, before, game.observe(), result);
}

function newGame(rest: string[], deps: CliDeps): string {
  const { words, flags } = parseArgs(rest, { "--map": "value", "--seed": "value", "--target": "value" });
  const name = parseName(words[0]);
  expectWords(words, 1, 1, USAGE);
  const mapText = flags.get("--map");
  const map = MAPS.find((m) => m === mapText);
  if (mapText !== undefined && !map) throw new CliError(`--map must be one of ${MAPS.join(", ")}, got "${mapText}"`);
  const defaults = map ? STAGE2 : DEFAULTS;
  const seedText = flags.get("--seed");
  const targetText = flags.get("--target");
  const seed = seedText === undefined ? randomInt(MAX_SEED + 1) : parseInteger(seedText, "--seed", 0, MAX_SEED);
  const target = targetText === undefined ? defaults.target : parseInteger(targetText, "--target", 1, 1_000_000);
  const config: GameConfig = { seed, width: defaults.width, height: defaults.height, target };
  if (map) config.map = map;
  deps.createGame(config); // a config the core refuses must not leave a log behind
  try {
    createLog(path.join(deps.gamesDir, `${name}.json`), { version: 1, config, commands: [] });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new CliError(`game "${name}" already exists, choose another name`);
  }
  return `created game ${name}: ${map ? `map ${map}, ` : ""}grid ${config.width}x${config.height}, target ${target}`;
}

function runBatch(rest: string[], deps: CliDeps): string {
  const { words, flags } = parseArgs(rest, { "--brief": "boolean" });
  const name = parseName(words[0]);
  expectWords(words, 1, 1, USAGE);
  const lines = (deps.readStdin?.() ?? "").split("\n").map((line) => line.trim());
  if (lines.every((line) => line === "")) throw new CliError("batch got no commands on stdin");
  return withLock(name, deps, () => applyBatch(load(name, deps), lines, flags.has("--brief")));
}

function applyBatch(loaded: Loaded, lines: string[], brief: boolean): string {
  const { game, log } = loaded;
  const applied: Command[] = [];
  const reports: string[] = [];
  let failure: string | null = null;
  for (const [i, line] of lines.entries()) {
    if (line === "") continue;
    try {
      const [verb, ...args] = line.split(/\s+/);
      if (!Object.hasOwn(COMMAND_FLAGS, verb)) {
        throw new CliError(`"${verb}" is not a batch command, expected one of ${Object.keys(COMMAND_FLAGS).join(", ")}`);
      }
      const parsed = parseArgs(args, COMMAND_FLAGS[verb]);
      const command = parseCommand(verb, parsed.words, parsed.flags, log.config);
      reports.push(`line ${i + 1}: ${play(game, command)}`);
      applied.push(command);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      failure = `line ${i + 1} "${line}" failed: ${error.message}\ncommands applied and saved before it: ${applied.length}, later lines were not run`;
      break;
    }
  }
  if (applied.length > 0) save(loaded, applied);
  const obs = game.observe();
  const state = withSeed(brief ? renderProblems(obs) : renderState(obs), obs, log);
  const output = [...reports, "", state].join("\n");
  if (failure !== null) throw new PartialError(failure, output);
  return output;
}

function execute(args: string[], deps: CliDeps): string {
  const [verb, ...rest] = args;
  if (verb === undefined) throw new CliError(USAGE);
  if (verb === "new") return newGame(rest, deps);
  if (verb === "batch") return runBatch(rest, deps);
  if (verb === "state") {
    const { words, flags } = parseArgs(rest, { "--json": "boolean", "--brief": "boolean" });
    const name = parseName(words[0]);
    expectWords(words, 1, 1, USAGE);
    if (flags.size > 1) throw new CliError("--json and --brief cannot be combined");
    const { game, log } = load(name, deps);
    const obs = game.observe();
    if (!flags.has("--json")) return withSeed(renderState(obs, flags.has("--brief")), obs, log);
    return JSON.stringify(obs.status === "playing" ? obs : { ...obs, seed: log.config.seed });
  }
  if (!Object.hasOwn(COMMAND_FLAGS, verb)) throw new CliError(`unknown command "${verb}"\n${USAGE}`);

  const { words, flags } = parseArgs(rest, COMMAND_FLAGS[verb]);
  const name = parseName(words[0]);
  const { loaded, report } = withLock(name, deps, () => {
    const loaded = load(name, deps);
    const command = parseCommand(verb, words.slice(1), flags, loaded.log.config);
    const report = play(loaded.game, command);
    save(loaded, [command]);
    return { loaded, report };
  });
  if (verb !== "step") return report;
  const obs = loaded.game.observe();
  return `${report}\n\n${withSeed(flags.has("--brief") ? renderProblems(obs) : renderState(obs), obs, loaded.log)}`;
}

export function runCli(args: string[], deps: CliDeps): CliResult {
  try {
    return { code: 0, stdout: execute(args, deps) + "\n", stderr: "" };
  } catch (error) {
    const prefix = error instanceof CliError ? "error" : "internal error";
    const stdout = error instanceof PartialError ? error.stdout + "\n" : "";
    return { code: 1, stdout, stderr: `${prefix}: ${(error as Error).message}\n` };
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { createGame } = (await import("./core.ts")) as { createGame: CreateGame };
  const gamesDir = fileURLToPath(new URL("../games", import.meta.url));
  const result = runCli(process.argv.slice(2), { createGame, gamesDir, readStdin: () => fs.readFileSync(0, "utf8") });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
