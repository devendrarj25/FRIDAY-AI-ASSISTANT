/**
 * The live streaming ear adapts to the PC: `voice.streamEngine` "auto" (the default) is on only with 4 cores and a
 * passing self-bench (p95 of 10 chunks of 320 ms within 160 ms, the best of up to three runs), stored and re-run when
 * the hardware facts change or a slow verdict has run out. A turn never waits for the load or the bench. A named engine or "off" (the owner's choice) always wins. Fake facts, a fake store and a fake
 * bench: no GPU, no network, a pinned clock.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PREFERENCES,
  STREAM_ENGINE_DEFAULT,
  STREAM_ENGINE_PICKS,
  type FridayPreferences,
} from "../../src/lib/friday/preferences";

const require = createRequire(import.meta.url);
const stt = require("../../electron/stt.cjs");
const weights = require("../../electron/voice-weights.cjs");
const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

type Facts = { totalRamGb: number; cores: number; cpu: string; gpu: boolean };
type Payload = { op?: unknown; bench?: unknown; streamId?: unknown; [key: string]: unknown };

const PC16: Facts = { totalRamGb: 15.9, cores: 8, cpu: "Test CPU", gpu: false };

const DAY = 24 * 3_600_000;

function makeAuto(start: Facts) {
  let facts = { ...start };
  let clock = 1_000_000_000_000;
  let record: unknown = null;
  const writes: unknown[] = [];
  const auto = stt.createStreamAuto({
    facts: () => facts,
    readStore: () => record,
    writeStore: (value: unknown) => {
      record = value;
      writes.push(value);
    },
    now: () => clock,
  });
  return {
    auto,
    later: (ms: number) => {
      clock += ms;
    },
    writes,
    setFacts: (next: Facts) => {
      facts = { ...next };
    },
    stored: () => record,
  };
}

function makeEar(
  auto: unknown,
  benchMs: number | null,
  warmFirst = true,
  /** How long the worker takes for an op, on the ear's own clock. */
  takes: (op: string) => number = () => 0,
) {
  let clock = 0;
  const calls: Payload[] = [];
  const session = { alive: true };
  const request = vi.fn(async (_s: unknown, payload: Payload) => {
    calls.push(payload);
    clock += takes(String(payload.op));
    if (payload.op === "stream-warm") {
      const reply: Payload = { ok: true, op: "stream-warm", engine: "stream-ear-nemotron" };
      if (payload.bench && benchMs !== null) {
        reply.bench = {
          chunks: 10,
          chunkMs: 320,
          p95Ms: benchMs,
          providers: ["CPUExecutionProvider"],
        };
      }
      return reply;
    }
    if (payload.op === "stream-open")
      return { ok: true, op: "stream-open", streamId: payload.streamId };
    return { ok: true, op: payload.op };
  });
  let free = true;
  const gate = {
    tryEnter: () => {
      if (!free) return null;
      free = false;
      return () => {
        free = true;
      };
    },
  };
  const ear = stt.createStreamEar({
    gate,
    getWorker: () => session,
    request,
    auto,
    warmFirst,
    now: () => clock,
    setTimer: () => null,
    clearTimer: () => undefined,
  });
  /** An utterance on a cold ear starts the load beside it; this one waits until that load is over. */
  const settled = async (payload: Payload) => {
    const first = await ear.open(payload);
    if (first.reason !== "warming") return first;
    await ear.warm(payload);
    await ear.close({});
    return ear.open(payload);
  };
  return { ear, calls, settled };
}

const warms = (calls: Payload[]) => calls.filter((c) => c.op === "stream-warm");

describe("the auto rule (electron/voice-weights.cjs)", () => {
  it("holds the owner's numbers", () => {
    expect(weights.STREAM_AUTO).toEqual({
      minCores: 4,
      benchChunks: 10,
      chunkMs: 320,
      p95LimitMs: 160,
    });
  });

  it("needs 4 cores (memory is not a gate: the floor is 8 GB), and says why it is off", () => {
    expect(weights.streamAutoHardware({ totalRamGb: 16, cores: 4 })).toMatchObject({
      eligible: true,
      reason: "ok",
    });
    expect(weights.streamAutoHardware({ totalRamGb: 8, cores: 8 })).toMatchObject({
      eligible: true,
      reason: "ok",
    });
    expect(weights.streamAutoHardware({ totalRamGb: 32, cores: 2 }).reason).toBe("few-cores");
    expect(weights.streamAutoHardware({}).reason).toBe("few-cores");
    expect(weights.streamAutoHardware({ totalRamGb: 16 }).reason).toBe("few-cores");
    expect(weights.streamAutoHardware({ totalRamGb: 16, cores: 2 }).detail).toContain("cores");
  });

  it("passes a bench only when a real number is within 160 ms", () => {
    expect(weights.streamAutoBenchPassed(160)).toBe(true);
    expect(weights.streamAutoBenchPassed(42.5)).toBe(true);
    for (const bad of [160.1, 400, -1, Number.NaN, null, undefined, "slow"]) {
      expect(weights.streamAutoBenchPassed(bad)).toBe(false);
    }
  });
});

describe("auto on a 16 GB, 8-core PC", () => {
  it("a fast bench turns the ear on, is stored, and is not run again", async () => {
    const pc = makeAuto(PC16);
    const { ear, calls } = makeEar(pc.auto, 92);
    const first = await ear.warm({ streamEngine: "auto", locale: "hi" });
    expect(first).toMatchObject({ ok: true });
    expect(warms(calls)).toHaveLength(1);
    expect(warms(calls)[0]?.bench).toEqual({
      chunks: 10,
      chunkMs: 320,
      runs: 3,
      limitMs: 160,
    });
    expect(pc.stored()).toMatchObject({ v: 1, p95Ms: 92, providers: ["CPUExecutionProvider"] });
    expect(pc.auto.view()).toMatchObject({ state: "on", reason: "ok", p95Ms: 92, limitMs: 160 });

    const again = await ear.warm({ streamEngine: "auto", locale: "hi" });
    expect(again.ok).toBe(true);
    expect(warms(calls)).toHaveLength(2);
    expect(warms(calls)[1]?.bench).toBeUndefined();
    expect(pc.writes).toHaveLength(1);
  });

  it("a slow bench keeps the ear off with the reason, stored, and the open never runs", async () => {
    const pc = makeAuto(PC16);
    const { ear, calls, settled } = makeEar(pc.auto, 230);
    expect(await settled({ streamEngine: "auto", locale: "en" })).toEqual({
      ok: false,
      fallback: true,
      reason: "auto-slow",
    });
    expect(calls.some((c) => c.op === "stream-open")).toBe(false);
    expect(pc.auto.view().state).toBe("off");
    expect(pc.auto.view().detail).toContain("230 ms");
    const before = calls.length;
    expect(await ear.warm({ streamEngine: "auto" })).toMatchObject({ reason: "auto-slow" });
    expect(calls.length).toBe(before);
  });

  it("the first utterance never waits for the load and the check: it is answered warming at once", async () => {
    const pc = makeAuto(PC16);
    const { ear, calls } = makeEar(pc.auto, 80);
    const payload = { streamEngine: "auto", locale: "hi" };
    expect(await ear.open(payload)).toEqual({ ok: false, fallback: true, reason: "warming" });
    expect(calls.some((c) => c.op === "stream-open")).toBe(false);
    await ear.warm(payload);
    expect(await ear.open(payload)).toMatchObject({ ok: true });
  });

  it("a slow verdict runs out and is measured again, first soon and then once a day; a pass is kept", async () => {
    const pc = makeAuto(PC16);
    const slow = makeEar(pc.auto, 230);
    await slow.ear.warm({ streamEngine: "auto" });
    expect(pc.auto.known()).toBe(true);
    expect(pc.auto.view()).toMatchObject({ state: "off", reason: "slow" });
    pc.later(31 * 60_000);
    // The status no longer says "off": the renderer may ask for the ear again.
    expect(pc.auto.view()).toMatchObject({ state: "unknown", reason: "recheck" });
    expect(pc.auto.known()).toBe(false);
    await slow.ear.warm({ streamEngine: "auto" });
    expect(warms(slow.calls)).toHaveLength(2);
    pc.later(31 * 60_000);
    expect(pc.auto.known()).toBe(true); // slow twice: a whole day now
    pc.later(DAY);
    expect(pc.auto.known()).toBe(false);
    const fast = makeEar(pc.auto, 90);
    expect(await fast.ear.warm({ streamEngine: "auto" })).toMatchObject({ ok: true });
    pc.later(400 * DAY);
    expect(pc.auto.known()).toBe(true);
    expect(pc.auto.view().state).toBe("on");
  });

  it("an ear that passed and then keeps real sentences waiting is let go for a week, with its memory", async () => {
    const pc = makeAuto(PC16);
    let slow = 0;
    const { ear, calls, settled } = makeEar(pc.auto, 159, true, (op) =>
      op === "stream-feed" ? slow : 0,
    );
    const payload = { streamEngine: "auto", locale: "hi", streamId: "a" };
    expect(await settled(payload)).toMatchObject({ ok: true });
    slow = 300;
    for (let i = 0; i < 5; i += 1)
      expect(await ear.feed({ streamId: "a", pcm: "AAAA" })).toMatchObject({ ok: true });
    // One hiccup of another program is no verdict.
    slow = 2_000;
    expect(await ear.feed({ streamId: "a", pcm: "AAAA" })).toMatchObject({ ok: true });
    expect(pc.auto.view().state).toBe("on");
    expect(await ear.feed({ streamId: "a", pcm: "AAAA" })).toMatchObject({ fallback: true });
    await vi.waitFor(() => expect(calls.some((c) => c["unload"] === true)).toBe(true));
    expect(ear.active()).toBe("");
    expect(pc.auto.view()).toMatchObject({ state: "off", reason: "slow" });
    expect(pc.auto.view().detail).toContain("beside a real talk");
    pc.later(6 * DAY);
    expect(await ear.open(payload)).toMatchObject({ ok: false, reason: "auto-slow" });
    pc.later(2 * DAY);
    expect(pc.auto.known()).toBe(false); // measured anew after a week
    expect(await settled(payload)).toMatchObject({ ok: true });
  });

  it("the owner's own choice of the ear is never let go for its speed", async () => {
    const pc = makeAuto(PC16);
    const { ear, calls, settled } = makeEar(pc.auto, 100, true, (op) =>
      op === "stream-feed" ? 5_000 : 0,
    );
    expect(await settled({ streamEngine: "nemotron", streamId: "a" })).toMatchObject({ ok: true });
    for (let i = 0; i < 3; i += 1)
      expect(await ear.feed({ streamId: "a", pcm: "AAAA" })).toMatchObject({ ok: true });
    expect(calls.some((c) => c["unload"] === true)).toBe(false);
  });

  it("a slow verdict without a date (an older record) is measured again", () => {
    const auto = stt.createStreamAuto({
      facts: () => PC16,
      readStore: () => ({ v: 1, fingerprint: stt.streamAutoFingerprint(PC16), p95Ms: 400 }),
      writeStore: () => undefined,
    });
    expect(auto.known()).toBe(false);
  });

  it("another share of the cores or another FRIDAY version is another speed", () => {
    const base = stt.streamAutoFingerprint(PC16);
    expect(stt.streamAutoFingerprint({ ...PC16, voiceCores: 6 })).not.toBe(base);
    expect(stt.streamAutoFingerprint({ ...PC16, app: "9.0.0.0" })).not.toBe(base);
  });

  it("a bench that measured nothing is a fallback and is not stored, so the next use measures again", async () => {
    const pc = makeAuto(PC16);
    const { ear, calls } = makeEar(pc.auto, null);
    expect(await ear.warm({ streamEngine: "auto" })).toMatchObject({ ok: false, fallback: true });
    expect(pc.stored()).toBeNull();
    await ear.warm({ streamEngine: "auto" });
    expect(warms(calls).every((c) => c.bench)).toBe(true);
    expect(warms(calls)).toHaveLength(2);
  });

  it("a stored record without a real number, or of another version, is not trusted", async () => {
    for (const record of [
      { v: 1, fingerprint: stt.streamAutoFingerprint(PC16), p95Ms: null },
      { v: 1, fingerprint: stt.streamAutoFingerprint(PC16), p95Ms: "12" },
      { v: 2, fingerprint: stt.streamAutoFingerprint(PC16), p95Ms: 12 },
    ]) {
      const auto = stt.createStreamAuto({
        facts: () => PC16,
        readStore: () => record,
        writeStore: () => undefined,
      });
      expect(auto.known()).toBe(false);
      const bench = vi.fn(async () => ({ ok: true, bench: { p95Ms: 300 } }));
      expect(await auto.decide(bench)).toMatchObject({ on: false, reason: "slow" });
      expect(bench).toHaveBeenCalledTimes(1);
    }
  });

  it("changed hardware facts re-run the bench", async () => {
    const pc = makeAuto(PC16);
    const { ear, calls } = makeEar(pc.auto, 100);
    await ear.warm({ streamEngine: "auto" });
    pc.setFacts({ ...PC16, totalRamGb: 31.8 });
    await ear.warm({ streamEngine: "auto" });
    pc.setFacts({ ...PC16, totalRamGb: 31.8, gpu: true });
    await ear.warm({ streamEngine: "auto" });
    expect(warms(calls).map((c) => Boolean(c.bench))).toEqual([true, true, true]);
    expect(pc.writes).toHaveLength(3);
    expect(stt.streamAutoFingerprint({ ...PC16, totalRamGb: 16.2 })).toBe(
      stt.streamAutoFingerprint(PC16),
    );
  });

  it("an open with no verdict yet warms (and benches) first even without warmFirst", async () => {
    const pc = makeAuto(PC16);
    const { calls, settled } = makeEar(pc.auto, 80, false);
    expect(await settled({ streamEngine: "auto", locale: "hi" })).toMatchObject({ ok: true });
    expect(calls.map((c) => c.op)).toEqual(["stream-warm", "stream-open"]);
  });
});

describe("auto on a PC with few cores", () => {
  it("two cores is off", async () => {
    const pc = makeAuto({ ...PC16, cores: 2 });
    const { ear, calls } = makeEar(pc.auto, 50, false);
    expect(await ear.open({ streamEngine: "auto" })).toMatchObject({ reason: "auto-few-cores" });
    expect(calls).toHaveLength(0);
  });
});

describe("the owner's explicit choice wins", () => {
  it("a named engine runs on a small, slow PC with no bench", async () => {
    const pc = makeAuto({ ...PC16, totalRamGb: 4, cores: 2 });
    const { calls, settled } = makeEar(pc.auto, 999);
    expect(await settled({ streamEngine: "nemotron", locale: "hi" })).toMatchObject({ ok: true });
    expect(calls.every((c) => !c.bench)).toBe(true);
    expect(pc.writes).toHaveLength(0);
  });

  it("off stays off on a big fast PC", async () => {
    const pc = makeAuto({ ...PC16, totalRamGb: 64, cores: 16 });
    const { ear, calls } = makeEar(pc.auto, 10);
    expect(await ear.open({ streamEngine: "off" })).toEqual({
      ok: false,
      fallback: true,
      reason: "off",
    });
    expect(calls).toHaveLength(0);
  });
});

describe("the stored setting", () => {
  async function hydrateFrom(stored: unknown) {
    vi.resetModules();
    vi.stubGlobal("window", {
      localStorage: { getItem: () => JSON.stringify(stored), setItem: () => undefined },
    });
    const { preferences } = await import("../../src/lib/friday/preferences");
    return (await preferences.hydrate()) as FridayPreferences;
  }
  afterEach(() => vi.unstubAllGlobals());

  it("auto is the shipped default", () => {
    expect(STREAM_ENGINE_DEFAULT).toBe("auto");
    expect(DEFAULT_PREFERENCES.voice.streamEngine).toBe("auto");
  });

  it("a shape from before the setting reads auto; a stored off or engine is the owner's and stays", async () => {
    expect((await hydrateFrom({ voice: { liveWords: true } })).voice.streamEngine).toBe("auto");
    expect((await hydrateFrom({ voice: { streamEngine: "off" } })).voice.streamEngine).toBe("off");
    expect((await hydrateFrom({ voice: { streamEngine: "nemotron" } })).voice.streamEngine).toBe(
      "nemotron",
    );
    expect((await hydrateFrom({ voice: { streamEngine: "bogus" } })).voice.streamEngine).toBe(
      "off",
    );
  });

  it("the safety defaults do not move", () => {
    expect(DEFAULT_PREFERENCES.voice.privacyMode).toBe(false);
    expect(DEFAULT_PREFERENCES.voice.liveWake).toBe(false);
  });
});

describe("one word list in three places", () => {
  it("renderer, Electron and kernel offer the same words", () => {
    expect([...STREAM_ENGINE_PICKS]).toEqual(stt.STREAM_ENGINES);
    const kernel = read("kernel/stream_ear.py");
    const name = /^ENGINE_NAME = "([^"]+)"/m.exec(kernel)?.[1];
    const words = /^SETTING_WORDS = \(([^)]*)\)/m.exec(kernel)?.[1] ?? "";
    const list = words
      .split(",")
      .map((w) => w.trim())
      .filter(Boolean)
      .map((w) => (w === "ENGINE_NAME" ? name : w.replace(/"/g, "")));
    expect(list).toEqual([...STREAM_ENGINE_PICKS]);
  });

  it("the kernel bench uses the same chunk count and size as the rule", () => {
    const kernel = read("kernel/stream_ear.py");
    expect(kernel).toMatch(new RegExp(`^BENCH_CHUNKS = ${weights.STREAM_AUTO.benchChunks}$`, "m"));
    expect(kernel).toMatch(new RegExp(`^BENCH_CHUNK_MS = ${weights.STREAM_AUTO.chunkMs}$`, "m"));
  });

  it("the live ear carries the auto gate and the status shows its line", () => {
    const src = read("electron/stt.cjs");
    expect(src).toContain("auto: streamAuto,");
    expect(src).toContain("value.streamAuto = streamAuto.view();");
  });
});
