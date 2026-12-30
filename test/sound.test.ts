import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Color } from "../src/types.ts";
import {
  busyness, clipCurve, creakInterval, dangerLevel, DELIVERIES, hasRoom, lengthOf, LEVELS, MAX_VOICES, motorGain, networkPitch, outputGain,
  PACE, panOf, parseSettings, pitch, Pulse, Sound, SOUND_KEY, startTime, stepOf, tempoOf, voicesOf, waterDistance, waterGain,
} from "../viewer/sound.ts";
import type { SoundEvent } from "../viewer/sound.ts";

const COLORS: Color[] = ["red", "blue", "green", "yellow", "purple"];
const EVENTS: SoundEvent[] = [
  ...COLORS.flatMap((color): SoundEvent[] => [
    { type: "delivery", color }, { type: "delivery", color, big: true }, { type: "departure", color }, { type: "order", color, big: true },
    { type: "farm", color }, { type: "market", color },
  ]),
  ...(["order", "upgrade", "overflow", "week", "reward", "reject", "pause", "resume", "win", "loss"] as const).map((type) => ({ type })),
  ...[0, 0.5, 1].map((level): SoundEvent => ({ type: "creak", level })),
  ...[1, 5, 200].flatMap((length): SoundEvent[] => [{ type: "cell", length, water: false }, { type: "cell", length, water: true }]),
  ...[1, 16, 500].flatMap((cells): SoundEvent[] => [
    { type: "build", cells }, { type: "erase", cells, motorway: false }, { type: "erase", cells, motorway: true },
  ]),
];

/** Context that records created sources. Time moves only when a test moves it. */
class FakeContext {
  currentTime = 0;
  sampleRate = 100;
  state = "suspended";
  destination = {};
  starts: number[] = [];
  pans: number[] = [];
  params: { value: number; target: number }[] = [];
  #param() {
    const p = {
      value: 0, target: NaN,
      setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
      setTargetAtTime(v: number) { p.target = v; },
    };
    this.params.push(p);
    return p;
  }
  #node(extra: object = {}) { return { connect: (to: unknown) => to, ...extra }; }
  #source(extra: object) {
    return this.#node({ ...extra, start: (at?: number) => { if (at !== undefined) this.starts.push(at); }, stop() {} });
  }
  createGain() { return this.#node({ gain: this.#param() }); }
  createBiquadFilter() { return this.#node({ frequency: this.#param(), Q: this.#param() }); }
  createStereoPanner() {
    const pan = { set value(v: number) { pans.push(v); } }, pans = this.pans;
    return this.#node({ pan });
  }
  createWaveShaper() { return this.#node(); }
  createDynamicsCompressor() {
    return this.#node({ threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} });
  }
  createOscillator() { return this.#source({ frequency: this.#param() }); }
  createBufferSource() { return this.#source({}); }
  createBuffer(_: number, length: number) { return { duration: 4, getChannelData: () => new Float32Array(length) }; }
  resume() { this.state = "running"; return Promise.resolve(); }
  suspend() { this.state = "suspended"; return Promise.resolve(); }
}

function setup(saved: Record<string, string> = {}) {
  const ctx = new FakeContext();
  let created = 0;
  let onChange = () => {};
  const page = { hidden: false, addEventListener: (_: string, f: () => void) => { onChange = f; } };
  const storage = { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => { saved[k] = v; } };
  const sound = new Sound({
    createContext: () => { created++; return ctx as unknown as AudioContext; },
    storage, page: page as unknown as Document,
  });
  return {
    ctx, sound, saved, created: () => created,
    hide(hidden: boolean) { page.hidden = hidden; onChange(); },
    /** Voices started by `action`. */
    count(action: () => void) { const n = ctx.starts.length; action(); return ctx.starts.length - n; },
  };
}

describe("events to voices", () => {
  test("every voice can be played: times, pitches and gains are in range", () => {
    for (const event of EVENTS) {
      const voices = voicesOf(event), name = JSON.stringify(event);
      assert.ok(voices.length > 0 && voices.length <= MAX_VOICES.minor, name);
      for (const v of voices) {
        assert.ok(v.at >= 0 && v.attack > 0 && v.attack < v.length - 0.005, name);
        assert.ok(v.gain > 0 && v.gain <= 0.5, name);
        for (const hz of [v.hz, v.toHz ?? v.hz, v.band?.hz ?? v.hz]) assert.ok(hz >= 40 && hz <= 6000, `${name} ${hz}`);
        assert.ok(v.wave !== "noise" || v.band, name);
      }
      assert.ok(lengthOf(voices) <= 3, name);
    }
  });

  test("five networks have five notes, and no pair of them is a semitone or a tritone apart", () => {
    const notes = COLORS.map(networkPitch);
    assert.equal(new Set(notes).size, 5);
    for (const a of notes) for (const b of notes) {
      const apart = Math.round(12 * Math.abs(Math.log2(a / b))) % 12;
      assert.ok(![1, 6, 11].includes(apart), `${a} ${b}`);
    }
    for (const color of COLORS) assert.ok(voicesOf({ type: "delivery", color }).some((v) => v.hz === networkPitch(color)));
  });

  test("the scale repeats every five steps", () => {
    assert.ok(Math.abs(pitch(5) / pitch(0) - 2) < 1e-9);
    assert.ok(Math.abs(pitch(-1) * 2 - pitch(4)) < 1e-9);
  });

  test("laid cells rise with the road, water sounds an octave lower, long roads stop rising", () => {
    const hz = (length: number, water = false) => voicesOf({ type: "cell", length, water })[0].hz;
    for (let n = 1; n < 14; n++) assert.ok(hz(n + 1) > hz(n));
    assert.equal(hz(4, true), hz(4) / 2);
    assert.equal(hz(100), hz(15));
  });

  test("erase gives one rustle per cell up to 8, a motorway adds a low hum", () => {
    const erase = (cells: number, motorway = false) => voicesOf({ type: "erase", cells, motorway });
    assert.deepEqual([0, 1, 3, 8, 50].map((n) => erase(n).length), [1, 1, 3, 8, 8]);
    assert.ok(erase(1, true).some((v) => v.wave !== "noise" && v.hz < 110));
  });

  test("a reject is two knocks, a week is three bell strokes", () => {
    assert.equal(new Set(voicesOf({ type: "reject" }).map((v) => v.at)).size, 2);
    assert.equal(new Set(voicesOf({ type: "week" }).map((v) => v.at)).size, 3);
  });
});

describe("limits and levels", () => {
  test("the pulse: 0.18 s at most between places, places keep the grid, the tempo changes by 6 a bar", () => {
    assert.equal(tempoOf(busyness(0)), 84);
    assert.equal(tempoOf(busyness(40, 12)), 120);
    assert.equal(tempoOf(busyness(400, 99)), 120);
    assert.ok(tempoOf(busyness(20)) > tempoOf(busyness(5)) && tempoOf(busyness(20, 8)) > tempoOf(busyness(20)));
    const pulse = new Pulse(), places = new Set<number>();
    assert.equal(pulse.next(3.3), 3.3);
    let tempo = 84;
    for (let now = 3.3; now < 60; now += 1 / 60) {
      pulse.follow(now < 30 ? 1 : 0, now);
      const at = pulse.next(now);
      assert.ok(at >= now - 1e-6 && at - now <= stepOf(84) + 1e-6, `${now} ${at}`);
      assert.equal(pulse.next(at), at);
      assert.ok(Math.abs(pulse.tempo - tempo) <= 6);
      tempo = pulse.tempo;
      if (now > 25 && now < 30) assert.equal(tempo, 120);
      places.add(Math.round(at * 1e5));
    }
    assert.equal(tempo, 84);
    const sorted = [...places].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i] - sorted[i - 1] >= 12400, `${sorted[i - 1]} ${sorted[i]}`);
  });

  test("any number of deliveries gives at most 6 notes in any second, each within 0.18 s and on the grid", () => {
    for (const [busy, rate] of [[0, 8], [0.5, 12], [1, 8], [1, 40]]) {
      const starts: number[] = [], pulse = new Pulse();
      pulse.follow(busy, 0);
      for (let i = 0; i < 20 * rate; i++) {
        const at = startTime("delivery", starts, i / rate, pulse);
        if (at === null) continue;
        assert.ok(at >= i / rate - 1e-6 && at - i / rate <= 0.18 + 1e-6);
        assert.ok(Math.abs(pulse.next(at) - at) < 1e-6);
        starts.push(at);
      }
      assert.ok(starts.length >= 80, `${busy} ${rate} ${starts.length}`);
      for (const s of starts) assert.ok(starts.filter((t) => t >= s && t < s + 1 - 1e-6).length <= DELIVERIES);
    }
  });

  test("a sound is put off for a short time and dropped after that", () => {
    assert.equal(startTime("delivery", [], 5), 5);
    assert.equal(startTime("delivery", [5], 5), 5 + PACE.delivery.gap);
    assert.equal(startTime("delivery", [5.1], 5), null);
    assert.equal(startTime("order", [5], 5.05), null);
  });

  test("a full map lets departures sound more often", () => {
    const calm = new Pulse(), full = new Pulse();
    calm.next(0); full.next(0);
    full.follow(1, 0);
    assert.equal(startTime("departure", [0], 0.3, calm), null);
    assert.notEqual(startTime("departure", [0], 0.3, full), null);
  });

  test("columns of the map go from left to right, a juice works sounds different", () => {
    assert.deepEqual([panOf(0, 32), panOf(31, 32), panOf(99, 32), panOf(0, 1)], [-0.7, 0.7, 0.7, 0]);
    assert.ok(panOf(10, 32) < panOf(11, 32) && Math.abs(panOf(15.5, 32)) < 1e-9);
    assert.notDeepEqual(voicesOf({ type: "delivery", color: "red", big: true }), voicesOf({ type: "delivery", color: "red" }));
  });

  test("frequent sounds leave room for rare ones", () => {
    assert.ok(!hasRoom("delivery", 22, 4) && hasRoom("market", 22, 7));
    assert.ok(!hasRoom("market", 38, 7) && hasRoom("win", 40, 13));
    assert.ok(!hasRoom("win", 60, 13));
  });

  test("creaks speed up from 2 s to 0.25 s, the worst market sets the level", () => {
    assert.equal(creakInterval(0), 2);
    assert.equal(creakInterval(1), 0.25);
    assert.ok(creakInterval(0.6) < creakInterval(0.4));
    assert.equal(dangerLevel([]), 0);
    assert.equal(dangerLevel([{ overflowTicks: 30 }, { overflowTicks: 150 }]), 0.5);
    assert.equal(dangerLevel([{ overflowTicks: 900 }]), 1);
  });

  test("water is louder within 3 cells and absent on a dry map", () => {
    const water = [{ x: 5, y: 5 }, { x: 9, y: 5 }];
    assert.equal(waterDistance({ x: 8, y: 5 }, water), 1);
    assert.equal(waterDistance(null, water), Infinity);
    assert.equal(waterDistance({ x: 1, y: 1 }, []), null);
    assert.equal(waterDistance({ x: 1, y: 1 }, undefined), null);
    assert.equal(waterGain(null), 0);
    assert.equal(waterGain(3), waterGain(Infinity));
    assert.ok(waterGain(3) > 0 && waterGain(2) > waterGain(3) && waterGain(0) > waterGain(2));
  });

  test("motors grow with every 5 trucks and are silent without trucks", () => {
    assert.equal(motorGain(0), 0);
    assert.equal(motorGain(1), motorGain(5));
    assert.ok(motorGain(6) > motorGain(5));
    assert.equal(motorGain(400), motorGain(40));
  });

  test("the guard keeps its shape below 0.7 and never reaches 1", () => {
    const curve = clipCurve();
    assert.equal(curve[1024], 0);
    assert.ok(Math.abs(curve[1024 + 512] - 0.5) < 1e-6);
    for (let i = 1; i < curve.length; i++) assert.ok(curve[i] > curve[i - 1] && Math.abs(curve[i]) < 0.92);
  });

  test("damaged settings are replaced by the quiet default", () => {
    const usual = { volume: LEVELS[1], muted: false };
    for (const text of [null, "", "{", "null", "7", '{"volume":3,"muted":false}', '{"volume":"1","muted":false}', '{"volume":1}'])
      assert.deepEqual(parseSettings(text), usual);
    assert.deepEqual(parseSettings('{"volume":0.7,"muted":true}'), { volume: 0.7, muted: true });
    assert.ok(outputGain(usual) <= 0.25);
    assert.equal(outputGain({ volume: 1, muted: true }), 0);
  });
});

describe("Sound", () => {
  test("no context before start(), one context after many calls", () => {
    const t = setup();
    t.sound.delivery("red");
    t.sound.traffic(10);
    t.sound.pause();
    t.sound.resume();
    t.sound.setVolume(1);
    assert.equal(t.created(), 0);
    t.sound.start();
    t.sound.start();
    assert.equal(t.created(), 1);
    assert.ok(t.count(() => t.sound.delivery("red")) > 0);
  });

  test("events of the map start together on the pulse, answers to the player start at once", () => {
    const t = setup();
    t.sound.start();
    t.sound.traffic(0);
    t.sound.delivery("red");
    t.ctx.currentTime = 0.4;
    const first = (action: () => void) => { const n = t.ctx.starts.length; action(); return Math.min(...t.ctx.starts.slice(n)); };
    const at = first(() => t.sound.delivery("blue"));
    assert.ok(Math.abs(at - 3 * stepOf(84)) < 1e-9, String(at));
    assert.equal(first(() => t.sound.newOrder("blue")), at);
    assert.equal(first(() => t.sound.build(3)), 0.4);
    t.sound.reset();
    assert.equal(first(() => t.sound.delivery("blue")), 0.4);
  });

  test("time alone makes no sound", () => {
    const t = setup();
    t.sound.start();
    assert.equal(t.count(() => {
      for (let i = 0; i < 600; i++) { t.ctx.currentTime += 1 / 60; t.sound.traffic(20, 5); t.sound.overflowDanger(0); }
    }), 0);
  });

  test("a place moves the sound, no place leaves it in the middle", () => {
    const t = setup();
    t.sound.start();
    t.sound.delivery("red");
    assert.deepEqual(t.ctx.pans, []);
    t.sound.newMarket("red", { pan: -0.5 });
    t.sound.newFarm("red", { pan: 0.3 });
    assert.deepEqual(t.ctx.pans, [-0.5, 0.3]);
  });

  test("every method makes a sound", () => {
    const calls: ((s: Sound) => void)[] = [
      (s) => s.delivery("blue"), (s) => s.departure("blue"), (s) => s.newOrder(), (s) => s.newFarm("red"), (s) => s.newMarket("green"), (s) => s.upgrade(),
      (s) => s.overflowStart(), (s) => s.weekStart(), (s) => s.rewardChosen(), (s) => s.drawCell(3), (s) => s.build(4),
      (s) => s.erase(2), (s) => s.reject(), (s) => s.pause(), (s) => s.win(), (s) => s.loss(),
    ];
    for (const call of calls) {
      const t = setup();
      t.sound.start();
      assert.ok(t.count(() => call(t.sound)) > 0, String(call));
    }
  });

  test("a browser without sound does not break the game", (t) => {
    t.mock.method(console, "warn", () => {});
    const sound = new Sound({ createContext: () => { throw new Error("no device"); } });
    sound.start();
    sound.delivery("red");
    sound.nextLevel();
    assert.equal(sound.level, 2);
  });

  test("a storage that throws does not break the game", () => {
    const fail = () => { throw new Error("denied"); };
    const sound = new Sound({ createContext: fail, storage: { getItem: fail, setItem: fail } });
    sound.setVolume(0.8);
    assert.equal(sound.volume, 0.8);
  });

  test("volume and mute are saved and read back", () => {
    const t = setup();
    t.sound.setVolume(7);
    t.sound.setMuted(true);
    assert.deepEqual(JSON.parse(t.saved[SOUND_KEY]), { volume: 1, muted: true });
    const next = setup(t.saved);
    assert.equal(next.sound.volume, 1);
    assert.equal(next.sound.muted, true);
    next.sound.start();
    assert.equal(next.count(() => next.sound.win()), 0);
    next.sound.setMuted(false);
    assert.ok(next.count(() => next.sound.win()) > 0);
  });

  test("the button goes quiet, loud, off, quiet", () => {
    const { sound } = setup();
    assert.equal(sound.level, 1);
    assert.deepEqual([sound.nextLevel(), sound.nextLevel(), sound.nextLevel()], [2, 0, 1]);
    sound.setVolume(0);
    assert.equal(sound.level, 0);
    assert.equal(sound.nextLevel(), 1);
  });

  test("a hidden page stops the context, a visible one runs it again", () => {
    const t = setup();
    t.hide(true);
    t.hide(false);
    assert.equal(t.created(), 0);
    t.sound.start();
    t.hide(true);
    assert.equal(t.ctx.state, "suspended");
    assert.equal(t.count(() => t.sound.win()), 0);
    t.hide(false);
    assert.equal(t.ctx.state, "running");
    assert.ok(t.count(() => t.sound.win()) > 0);
  });

  test("events of one instant stay under the voice limit", () => {
    const t = setup();
    t.sound.start();
    const n = t.count(() => {
      for (let i = 0; i < 50; i++) for (const c of COLORS) {
        t.sound.delivery(c); t.sound.newFarm(c); t.sound.newMarket(c); t.sound.erase(8, true); t.sound.upgrade(); t.sound.overflowStart();
      }
    });
    assert.ok(n > 0 && n <= MAX_VOICES.usual, String(n));
    assert.ok(t.count(() => t.sound.loss()) > 0);
    t.ctx.currentTime = 10;
    assert.ok(t.count(() => t.sound.delivery("red")) > 0);
  });

  test("creaks: none when calm or paused, 4 a second at the end of the arc", () => {
    const t = setup();
    t.sound.start();
    const run = (level: number) => t.count(() => {
      for (let i = 0; i < 64; i++) { t.sound.overflowDanger(level); t.ctx.currentTime += 1 / 32; }
    }) / 2; // a creak has 2 voices, the run lasts 2 s
    assert.equal(run(0), 0);
    assert.equal(run(1), 7); // the first one waits for its interval
    t.sound.pause();
    assert.equal(run(1), 0);
  });

  test("pause and resume sound once, pause muffles, reset is silent", () => {
    const t = setup();
    t.sound.start();
    const muffled = () => t.ctx.params.filter((p) => p.target === 900).length === 1;
    assert.ok(t.count(() => t.sound.pause()) > 0 && muffled());
    assert.equal(t.count(() => t.sound.pause()), 0);
    t.ctx.currentTime = 1;
    assert.ok(t.count(() => t.sound.resume()) > 0 && !muffled());
    assert.equal(t.count(() => t.sound.reset(true)), 0);
    assert.ok(muffled());
  });
});
