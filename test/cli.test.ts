import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runCli } from "../src/cli.ts";
import type { Command, CreateGame, GameLog, Observation } from "../src/types.ts";

const SEED = 987654321;

/** Small stand-in for the core: roads cost tiles, tick 50 is a spawn, tick 1000 loses the game. */
const fakeCreateGame: CreateGame = (config) => {
  const obs: Observation = {
    tick: 0, week: 1, score: 0, target: config.target, status: "playing",
    width: config.width, height: config.height, tilesLeft: 30,
    roads: [], edges: [], houses: [], buildings: [], cars: [],
  };
  if (config.map) {
    obs.stage2 = {
      map: config.map, water: [], bridges: [], motorways: [], controls: [],
      offer: [{ tiles: 20, item: "light", count: 2 }, { tiles: 10, item: "motorway", count: 1 }],
      inventory: { bridge: 1, light: 0, roundabout: 0, motorway: 0 },
    };
  }
  const s2 = obs.stage2;
  return {
    observe: () => structuredClone(obs),
    apply(cmd) {
      const fail = (error: string) => ({ ok: false, error, events: [] });
      if (obs.status !== "playing") return fail("the game is over");
      if (cmd.type === "choose") {
        if (!s2?.offer) return fail("no offer");
        const reward = s2.offer[cmd.option];
        obs.tilesLeft += reward.tiles;
        s2.inventory[reward.item] += reward.count;
        s2.offer = null;
        return { ok: true, events: [] };
      }
      if (cmd.type === "motorway") {
        if (!s2?.inventory.motorway) return fail("no motorway in the inventory");
        s2.inventory.motorway--;
        s2.motorways.push({ id: 4, from: cmd.from, to: cmd.to, ticks: 44 });
        return { ok: true, events: [] };
      }
      if (cmd.type === "place" || cmd.type === "unplace" || cmd.type === "removeMotorway") return { ok: true, events: [] };
      if (cmd.type === "build") {
        if (cmd.path.length > obs.tilesLeft) return fail("not enough tiles");
        obs.tilesLeft -= cmd.path.length;
        obs.roads.push(...cmd.path);
        return { ok: true, events: [] };
      }
      if (cmd.type === "remove") {
        const left = obs.roads.filter((r) => !cmd.cells.some((c) => c.x === r.x && c.y === r.y));
        if (left.length !== obs.roads.length - cmd.cells.length) return fail("not a road");
        obs.tilesLeft += cmd.cells.length;
        obs.roads = left;
        return { ok: true, events: [] };
      }
      for (let i = 0; i < cmd.ticks; i++) {
        obs.tick++;
        if (obs.tick === 50) {
          const house = { id: 1, pos: { x: 9, y: 9 }, color: "red" as const };
          obs.houses.push(house);
          if (cmd.stopOnSpawn) return { ok: true, events: [{ tick: 50, type: "houseSpawned", ...house }] };
        }
        if (obs.tick === 1000) {
          obs.status = "lost";
          return { ok: true, events: [{ tick: 1000, type: "gameOver", buildingId: 3 }] };
        }
      }
      return { ok: true, events: [] };
    },
  };
};

function setup(t: TestContext, createGame: CreateGame = fakeCreateGame) {
  const gamesDir = fs.mkdtempSync(path.join(os.tmpdir(), "orange-delivery-"));
  t.after(() => fs.rmSync(gamesDir, { recursive: true, force: true }));
  const file = path.join(gamesDir, "a.json");
  const run = (line: string, stdin = "") =>
    runCli(line.split(" ").filter(Boolean), { createGame, gamesDir, readStdin: () => stdin });
  const ok = (line: string): string => {
    const result = run(line);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout;
  };
  const fails = (line: string, pattern: RegExp): void => {
    const result = run(line);
    assert.equal(result.code, 1, `"${line}" should fail`);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, pattern);
  };
  const log = (): GameLog => JSON.parse(fs.readFileSync(file, "utf8"));
  return { gamesDir, file, run, ok, fails, log };
}

test("new writes the log and refuses to overwrite", (t) => {
  const { ok, fails, log, gamesDir } = setup(t);
  assert.equal(ok(`new a --seed ${SEED} --target 7`), "created game a: grid 24x16, target 7\n");
  const expected = { version: 1, config: { seed: SEED, width: 24, height: 16, target: 7 }, commands: [] };
  assert.deepEqual(log(), expected);
  fails("new a --seed 1", /already exists/);
  assert.deepEqual(log(), expected);
  assert.deepEqual(fs.readdirSync(gamesDir), ["a.json"]);
});

test("new without --seed picks one and does not print it", (t) => {
  const { ok, log } = setup(t);
  const out = ok("new a");
  const { seed, target } = log().config;
  assert.ok(Number.isInteger(seed));
  assert.equal(target, 100);
  assert.doesNotMatch(out, /seed/i);
});

test("build expands straight segments in all directions", (t) => {
  const { ok, log } = setup(t);
  ok("new a");
  assert.match(ok("build a 3,4 3,6 5,6 5,5 4,5"), /3,4 3,5 3,6 4,6 5,6 5,5 4,5\ntiles 30 -> 23/);
  assert.deepEqual(log().commands, [{
    type: "build",
    path: [[3, 4], [3, 5], [3, 6], [4, 6], [5, 6], [5, 5], [4, 5]].map(([x, y]) => ({ x, y })),
  }]);
});

test("remove takes exact cells", (t) => {
  const { ok, log } = setup(t);
  ok("new a");
  ok("build a 3,4 3,8");
  assert.match(ok("remove a 3,4 3,8"), /tiles 25 -> 27/);
  assert.deepEqual(log().commands[1], { type: "remove", cells: [{ x: 3, y: 4 }, { x: 3, y: 8 }] });
});

test("step prints events, then the state, and replays", (t) => {
  const { ok, log } = setup(t);
  ok("new a");
  assert.match(ok("step a 200 --until-spawn"), /^advanced 50 of 200 ticks\nevents:\n {2}tick 50: new red house 1 at 9,9\n\ntick 50 /);
  assert.match(ok("step a 10"), /^advanced 10 of 10 ticks\nevents: none\n\ntick 60 /);
  assert.deepEqual(log().commands, [{ type: "step", ticks: 200, stopOnSpawn: true }, { type: "step", ticks: 10 }]);
  assert.match(ok("state a"), /^tick 60 /);
});

test("rejected commands leave the log unchanged", (t) => {
  const { ok, fails, file, gamesDir } = setup(t);
  ok("new a");
  ok("build a 0,0 5,0");
  const before = fs.readFileSync(file, "utf8");
  fails("build a 0,1 20,1 20,9", /not enough tiles/);
  fails("build a 1,1 2,2", /diagonal/);
  fails("build a 1,1 1,1", /zero length/);
  fails("build a 1,1", /at least 2 cells/);
  fails("build a 1,1 24,1", /outside the grid/);
  fails("build a -1,1 2,1", /outside the grid/);
  fails("build a 1,1 1.5,1", /bad cell/);
  fails("build a 1,1 2,", /bad cell/);
  fails("remove a", /at least 1 cell/);
  fails("remove a 9,9", /not a road/);
  for (const ticks of ["0", "-5", "1.5", "5001", "abc", "1e3"]) fails(`step a ${ticks}`, /ticks must be a whole number/);
  fails("step a", /number of ticks/);
  fails("step a 5 6", /unexpected argument "6"/);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(fs.readdirSync(gamesDir), ["a.json"]);
});

test("bad names, options and commands are rejected", (t) => {
  const { fails, gamesDir } = setup(t);
  for (const name of ["../x", "A", "a_b", "a.b"]) fails(`new ${name}`, /bad game name/);
  fails("new", /name is missing/);
  fails("new a --seed", /needs a value/);
  fails("new a --map sea", /--map must be one of river, delta, lake/);
  fails("new a b", /unexpected argument "b"/);
  fails("new a --seed x", /--seed must be/);
  fails("new a --target 0", /--target must be/);
  fails("new a --seed 1 --seed 2", /given twice/);
  fails("new a --sed 1", /unknown option --sed/);
  fails("state a", /does not exist/);
  fails("fly a", /unknown command "fly"/);
  fails("", /usage/);
  assert.deepEqual(fs.readdirSync(gamesDir), []);
});

test("seed is printed only after the game ends", (t) => {
  const { ok, fails } = setup(t);
  const seed = new RegExp(String(SEED));
  ok(`new a --seed ${SEED}`);
  assert.doesNotMatch(ok("step a 999"), seed);
  assert.doesNotMatch(ok("state a"), seed);
  assert.equal(JSON.parse(ok("state a --json")).seed, undefined);
  assert.match(ok("step a 100"), /advanced 1 of 100 ticks[\s\S]*GAME LOST[\s\S]*seed 987654321\n$/);
  assert.match(ok("state a"), seed);
  assert.equal(JSON.parse(ok("state a --json")).seed, SEED);
  fails("step a 1", /the game is over/);
});

test("a damaged log gives an error without the seed", (t) => {
  const { ok, fails, file } = setup(t);
  ok(`new a --seed ${SEED}`);
  const text = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, text.slice(0, -3));
  fails("state a", /^error: the log of game "a" is not valid JSON\n$/);
  fs.writeFileSync(file, "{}");
  fails("state a", /not a version 1 game log/);
  fs.writeFileSync(file, text.replace('"commands":[]', '"commands":[{"type":"remove","cells":[{"x":1,"y":1}]}]'));
  fails("state a", /command 1 \(remove\) failed: not a road/);
});

test("a log changed by a parallel command is not overwritten", (t) => {
  let onStep = (): void => {};
  const { ok, fails, file } = setup(t, (config) => {
    const game = fakeCreateGame(config);
    return { observe: game.observe, apply: (cmd) => { onStep(); return game.apply(cmd); } };
  });
  ok("new a");
  const other = fs.readFileSync(file, "utf8").replace('"commands":[]', '"commands":[{"type":"step","ticks":1}]');
  onStep = () => fs.writeFileSync(file, other);
  fails("step a 5", /changed this game at the same time/);
  assert.equal(fs.readFileSync(file, "utf8"), other);
});

test("new --map uses the stage 2 size and target", (t) => {
  const { ok, log } = setup(t);
  assert.equal(ok("new a --map delta --seed 5"), "created game a: map delta, grid 32x20, target 1000\n");
  assert.deepEqual(log().config, { seed: 5, width: 32, height: 20, target: 1000, map: "delta" });
  assert.match(ok("state a"), /map delta/);
});

test("stage 2 commands reach the core and the log", (t) => {
  const { ok, log } = setup(t);
  ok("new a --map river");
  assert.equal(ok("choose a 2"), "ok: choose 2 (10 tiles + 1 motorway)\ntiles 30 -> 40, motorway 0 -> 1\n");
  assert.equal(ok("motorway a 3,4 20,9"), "ok: motorway 3,4 <-> 20,9, id 4, 44 ticks\ntiles 40 -> 40, motorway 1 -> 0\n");
  ok("remove-motorway a 4");
  ok("place a light 3,4");
  ok("place a roundabout 31,19");
  ok("unplace a 3,4");
  const expected: Command[] = [
    { type: "choose", option: 1 },
    { type: "motorway", from: { x: 3, y: 4 }, to: { x: 20, y: 9 } },
    { type: "removeMotorway", id: 4 },
    { type: "place", item: "light", at: { x: 3, y: 4 } },
    { type: "place", item: "roundabout", at: { x: 31, y: 19 } },
    { type: "unplace", at: { x: 3, y: 4 } },
  ];
  assert.deepEqual(log().commands, expected);
});

test("bad stage 2 commands are rejected", (t) => {
  const { ok, fails, log } = setup(t);
  ok("new a --map river");
  fails("choose a", /option, 1 or 2/);
  fails("choose a 0", /option must be a whole number from 1 to 2/);
  fails("choose a 3", /from 1 to 2/);
  fails("place a lamp 3,4", /expected light or roundabout/);
  fails("place a light", /item and a cell/);
  fails("place a light 32,0", /outside the grid/);
  fails("motorway a 3,4", /needs 2 cells/);
  fails("motorway a 3,4 5,5 6,6", /unexpected argument "6,6"/);
  fails("remove-motorway a x", /motorway id must be/);
  assert.deepEqual(log().commands, []);
  ok("new plain");
  fails("choose plain 1", /only in games created with --map/);
});

test("--brief leaves out the map", (t) => {
  const { ok, fails } = setup(t);
  ok("new a");
  assert.match(ok("state a --brief"), /^tick 0 [^]*houses \(/);
  assert.doesNotMatch(ok("state a --brief"), /legend|y\\x/);
  const out = ok("step a 60 --brief");
  assert.match(out, /^advanced 60 of 60 ticks\nevents: none\n\ntick 60 [^]*not connected [^]*house 1 at 9,9 red/);
  assert.doesNotMatch(out, /legend|y\\x/);
  fails("state a --brief --json", /cannot be combined/);
  assert.match(ok("step a 5000 --brief"), /seed \d+\n$/);
});

test("batch applies all lines, replays once and prints the state once", (t) => {
  let created = 0;
  const { ok, run, log } = setup(t, (config) => { created++; return fakeCreateGame(config); });
  ok("new a");
  ok("step a 1");
  created = 0;
  const result = run("batch a", "build 3,4 3,6\r\n\n  step  100 --until-spawn\nremove 3,4\n");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(created, 1);
  assert.match(result.stdout, /^line 1: ok: build 3,4 3,5 3,6\ntiles 30 -> 27\nline 3: advanced 49 of 100 ticks\n[^]*line 4: ok: remove 3,4\n/);
  assert.equal(result.stdout.match(/legend:/g)?.length, 1);
  assert.deepEqual(log().commands.map((c) => c.type), ["step", "build", "step", "remove"]);
  assert.doesNotMatch(run("batch a --brief", "step 1").stdout, /legend:/);
});

test("batch stops at the first rejected line and keeps the earlier ones", (t) => {
  const { ok, fails, run, log } = setup(t);
  ok("new a");
  const result = run("batch a", "build 3,4 3,6\nremove 9,9\nstep 5\n");
  assert.equal(result.code, 1);
  assert.match(result.stderr, /^error: line 2 "remove 9,9" failed: not a road\ncommands applied and saved before it: 1,/);
  assert.match(result.stdout, /tiles 30 -> 27[^]*\ntick 0 /);
  assert.deepEqual(log().commands.map((c) => c.type), ["build"]);
  assert.match(run("batch a", "state").stderr, /line 1 "state" failed: "state" is not a batch command/);
  assert.match(run("batch a", "step 5 --fast").stderr, /unknown option --fast/);
  assert.equal(log().commands.length, 1);
  fails("batch a", /no commands on stdin/);
});

test("diagonal segments expand in stage 2 only", (t) => {
  const { ok, fails, log } = setup(t);
  ok("new a --map river");
  assert.match(ok("build a 3,4 5,6 5,8 7,6 6,5"), /^ok: build 3,4 4,5 5,6 5,7 5,8 6,7 7,6 6,5\n/);
  fails("build a 3,4 5,7", /segment 3,4 to 5,7 is not straight, a diagonal needs equal x and y distances/);
  assert.equal(log().commands.length, 1);
  ok("new plain");
  fails("build plain 3,4 5,6", /segment 3,4 to 5,6 is diagonal, add a corner cell/);
});

test("damaged configs and commands name the game and hide the seed", (t) => {
  const throwing: CreateGame = (config) => {
    if (config.width !== 24) throw new Error(`bad width for seed ${config.seed}`);
    const game = fakeCreateGame(config);
    return { observe: game.observe, apply: (cmd) => {
      if (cmd.type === "remove" && !cmd.cells) throw new TypeError("cells is not iterable");
      return game.apply(cmd);
    } };
  };
  const { ok, fails, file } = setup(t, throwing);
  ok(`new a --seed ${SEED}`);
  const text = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, text.replace('"width":24', '"width":1'));
  fails("state a", /^error: the log of game "a" has a bad config: bad width for seed <seed>\n$/);
  for (const [command, pattern] of [
    ["null", /^error: the log of game "a" does not replay, command 2 is not a command\n$/],
    ["7", /command 2 is not a command/],
    ["{}", /command 2 is not a command/],
    ['{"type":"remove"}', /^error: .* command 2 \(remove\) is damaged: cells is not iterable\n$/],
  ] as const) {
    fs.writeFileSync(file, text.replace("[]", `[{"type":"step","ticks":1},${command}]`));
    fails("state a", pattern);
    fails("step a 1", pattern);
    assert.equal(fs.existsSync(file.replace(".json", ".lock")), false);
  }
});

test("the lock is held while a command runs and released after success and errors", (t) => {
  let lock = "";
  const seen: boolean[] = [];
  const { ok, fails, gamesDir } = setup(t, (config) => { seen.push(fs.existsSync(lock)); return fakeCreateGame(config); });
  lock = path.join(gamesDir, "a.lock");
  ok("new a");
  ok("state a");
  ok("step a 1");
  fails("remove a 9,9", /not a road/);
  assert.deepEqual(seen, [false, false, true, true]);
  assert.deepEqual(fs.readdirSync(gamesDir), ["a.json"]);
  fails("step nothing 1", /does not exist/);
  assert.deepEqual(fs.readdirSync(gamesDir), ["a.json"]);
});

test("a live lock blocks writers only, a dead one is taken over", (t) => {
  const { ok, log, gamesDir } = setup(t);
  ok("new a");
  const lock = path.join(gamesDir, "a.lock");
  const live = `${process.pid} 1\n`;
  fs.writeFileSync(lock, live);
  const busy = runCli(["step", "a", "1"], { createGame: fakeCreateGame, gamesDir, lockWaitMs: 50 });
  assert.equal(busy.code, 1);
  assert.match(busy.stderr, new RegExp(`the game is busy, .*a\\.lock is held by process ${process.pid}, nothing was applied`));
  assert.equal(fs.readFileSync(lock, "utf8"), live);
  ok("state a");

  const dead = `${spawnSync(process.execPath, ["-e", ""]).pid} 1\n`;
  fs.writeFileSync(lock, dead);
  fs.writeFileSync(`${lock}.takeover`, dead);
  ok("step a 1");
  assert.equal(log().commands.length, 1);
  assert.deepEqual(fs.readdirSync(gamesDir), ["a.json"]);
});

/** A separate process that runs the CLI with a counting core. `replayMs` blocks inside the locked part. */
function startProcess(gamesDir: string, args: string[], replayMs = 0) {
  const code = `
    import { runCli } from ${JSON.stringify(new URL("../src/cli.ts", import.meta.url).href)};
    const createGame = (config) => {
      if (${replayMs}) process.stdout.write("loading\\n");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${replayMs});
      const obs = { ...config, tick: 0, week: 1, score: 0, status: "playing", tilesLeft: 0, roads: [], edges: [], houses: [], buildings: [], cars: [] };
      return { observe: () => ({ ...obs }), apply: (c) => { obs.tick += c.ticks; return { ok: true, events: [] }; } };
    };
    const result = runCli(${JSON.stringify(args)}, { createGame, gamesDir: ${JSON.stringify(gamesDir)} });
    process.stdout.write(result.stdout + result.stderr);
    process.exitCode = result.code;`;
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code]);
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const done = once(child, "close").then(([exit, signal]) => ({ exit, signal, output }));
  return { child, done };
}

test("parallel processes lose no command, also with a dead lock", async (t) => {
  const { ok, log, gamesDir } = setup(t);
  ok("new a");
  for (let round = 1; round <= 3; round++) {
    fs.writeFileSync(path.join(gamesDir, "a.lock"), `${spawnSync(process.execPath, ["-e", ""]).pid} 1\n`);
    const results = await Promise.all(Array.from({ length: 12 }, () => startProcess(gamesDir, ["step", "a", "1"]).done));
    for (const { exit, output } of results) assert.equal(exit, 0, output);
    assert.equal(log().commands.length, 12 * round);
    assert.deepEqual(fs.readdirSync(gamesDir), ["a.json"]);
  }
});

test("signals do not leave a lock that blocks the game", async (t) => {
  const { ok, log, gamesDir } = setup(t);
  ok("new a");
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const before = log().commands.length;
    const { child, done } = startProcess(gamesDir, ["step", "a", "1"], 200);
    await once(child.stdout, "data");
    child.kill(signal);
    const { exit, output } = await done;
    assert.equal(exit, 0, output);
    assert.match(output, /advanced 1 of 1 ticks/);
    assert.equal(log().commands.length, before + 1);
    assert.deepEqual(fs.readdirSync(gamesDir), ["a.json"]);
  }
  const { child, done } = startProcess(gamesDir, ["step", "a", "1"], 5000);
  await once(child.stdout, "data");
  child.kill("SIGKILL");
  assert.equal((await done).signal, "SIGKILL");
  assert.ok(fs.existsSync(path.join(gamesDir, "a.lock")));
  ok("step a 1");
  assert.equal(log().commands.length, 4);
  assert.deepEqual(fs.readdirSync(gamesDir), ["a.json"]);
});
