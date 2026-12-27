/**
 * The Test of the voice: one whole turn in the main process without a microphone. The times are read from an injected
 * clock, so the numbers are exact; the lanes are stand-ins that take a known time.
 */
import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  lastTurnTests,
  rateStage,
  repairFor,
  secondsLine,
  testSends,
  togetherMs,
  worstStage,
  type StageName,
  type StageResult,
} from "../../src/lib/friday/voice-engine/turn-test";

type Runner = {
  run: (
    payload: unknown,
    onStage?: (stage: string) => void,
  ) => Promise<{ ok: boolean; reason?: string; stages?: Record<StageName, StageResult> }>;
  preview: (payload: unknown) => Promise<{ cloud: boolean; model: string }>;
};
const main = createRequire(import.meta.url)("../../electron/voice-turn-test.cjs") as {
  createVoiceTurnTest: (deps: Record<string, unknown>) => Runner;
  cleanRequest: (payload: unknown) => Record<string, unknown>;
  firstClauseReady: (text: string) => boolean;
  wordsHeard: (text: string) => number;
  TEST_LINE: string;
};

const HEARD = "namaste aaj ka mausam bahut achha hai chalo kaam shuru karte hain";
const pcm = Buffer.alloc(48_000, 7); // one second at 24 kHz

function world(over: Record<string, unknown> = {}) {
  let clock = 1000;
  const wait = (ms: number) => void (clock += ms);
  const calls: Record<string, unknown[]> = { speak: [], hear: [], think: [], cloud: [] };
  // The first run of a local part loads for a second more.
  const cold = (name: string) => (calls[name]!.length === 1 ? 1000 : 0);
  const deps = {
    now: () => clock,
    halted: () => false,
    private: () => false,
    speakLocal: async (request: object, onFrame: (f: object) => void) => {
      calls["speak"]!.push(request);
      wait(120 + cold("speak"));
      onFrame({ pcm, sampleRate: 24000 });
      wait(280);
      return { ok: true, engine: "friday-live", voiceId: "friday" };
    },
    speakCloud: async (provider: string, request: object, onAudio: (f: object) => void) => {
      calls["cloud"]!.push({ provider, request });
      wait(700);
      onAudio({ pcm, sampleRate: 24000 });
      return { ok: true, provider };
    },
    speakEdge: async () => ({ ok: true, audioBase64: "AAA" }),
    transcribe: async (request: object) => {
      calls["hear"]!.push(request);
      wait(310 + cold("hear"));
      return { ok: true, text: HEARD, engine: "faster-whisper", model: "small" };
    },
    think: async (question: object, onText: (text: string) => void) => {
      calls["think"]!.push(question);
      wait(200 + cold("think"));
      onText("Main bilkul ");
      wait(220);
      onText("theek hoon, aur ");
      wait(500);
      onText("taiyaar bhi.");
      return { ok: true, model: "qwen3.5:4b", local: true };
    },
    ...over,
  };
  return { calls, test: main.createVoiceTurnTest(deps) };
}

describe("the whole turn", () => {
  it("measures each part twice on this PC: the first time with the load, then as in a talk", async () => {
    const { calls, test } = world();
    const seen: string[] = [];
    const out = await test.run({ style: "friday" }, (stage) => seen.push(stage));
    expect(out.ok).toBe(true);
    expect(seen).toEqual(["speaking", "hearing", "thinking", ""]);
    expect(out.stages!.speaking).toMatchObject({ ms: 120, coldMs: 1120, place: "pc", speed: 2.5 });
    expect(out.stages!.hearing).toMatchObject({ ms: 310, coldMs: 1310, text: HEARD });
    // First word after 200 ms, the first clause she could say ends with the comma.
    expect(out.stages!.thinking).toMatchObject({ firstWordMs: 200, ms: 420, coldMs: 1420 });
    expect(calls["speak"]).toHaveLength(2);
    // The sound of her voice never crosses into the answer of the test.
    expect(JSON.stringify(out)).not.toContain('"clip"');
  });

  it("the ear hears exactly what she said, as a finished clip, so a cold ear loads for it", async () => {
    const { calls, test } = world();
    await test.run({});
    const heard = calls["hear"]![0] as {
      audioBytes: Buffer;
      localOnly: boolean;
      provisional?: boolean;
    };
    expect(heard.audioBytes.subarray(0, 4).toString()).toBe("RIFF");
    expect(heard.localOnly).toBe(true);
    expect(heard.provisional).toBeUndefined();
  });

  it("a cloud part runs once, because every run counts against his limits", async () => {
    const { calls, test } = world();
    const out = await test.run({
      speaker: "gemini",
      cloudEar: true,
      routeMode: "cloud-only",
      cloudYes: true,
    });
    expect(calls["cloud"]).toHaveLength(1);
    expect(out.stages!.speaking).toMatchObject({ ms: 700, place: "cloud" });
    expect((calls["hear"]![0] as { localOnly: boolean }).localOnly).toBe(false);
    expect((calls["think"]![0] as { routeMode: string }).routeMode).toBe("cloud-only");
  });

  it("Keep speech on this PC keeps every part here, whatever the page asked for", async () => {
    const { calls, test } = world({ private: () => true });
    await test.run({ speaker: "gemini", cloudEar: true, routeMode: "cloud-only", cloudYes: true });
    expect(calls["cloud"]).toHaveLength(0);
    expect(calls["speak"]!.length).toBeGreaterThan(0);
    expect((calls["hear"]![0] as { localOnly: boolean }).localOnly).toBe(true);
    expect((calls["think"]![0] as { routeMode: string }).routeMode).toBe("local-only");
  });

  it("one part that fails says why, and the others still run", async () => {
    const { test } = world({
      speakLocal: async () => ({ ok: false, reason: "local neural voice is not installed" }),
      spareClip: () => ({ pcm, sampleRate: 24000 }),
      think: async () => {
        throw new Error("no model is ready");
      },
    });
    const out = await test.run({});
    expect(out.ok).toBe(false);
    expect(out.stages!.speaking).toEqual({
      ok: false,
      place: "pc",
      reason: "local neural voice is not installed",
    });
    expect(out.stages!.hearing.ok).toBe(true);
    expect(out.stages!.thinking).toEqual({ ok: false, reason: "no model is ready" });
  });

  it("an ear that hears other words is not called working", async () => {
    const { test } = world({ transcribe: async () => ({ ok: true, text: "thank you" }) });
    const out = await test.run({});
    expect(out.stages!.hearing).toMatchObject({
      ok: false,
      reason: 'misheard the test line as "thank you"',
    });
    expect(main.wordsHeard(main.TEST_LINE)).toBe(5);
  });

  it("waits for an ear that loads or reads a real sentence, and does not count the wait", async () => {
    let asked = 0;
    let clock = 0;
    const { test } = world({
      now: () => clock,
      pause: async (ms: number) => void (clock += ms),
      transcribe: async () => {
        asked += 1;
        clock += 100;
        return asked < 6 ? { ok: false, reason: "busy" } : { ok: true, text: HEARD };
      },
    });
    const out = await test.run({});
    expect(out.stages!.hearing).toMatchObject({ ok: true, ms: 100, coldMs: 100 });
    // One that never gets free is told as it is, after a limit.
    const stuck = world({
      now: () => clock,
      pause: async (ms: number) => void (clock += ms),
      transcribe: async () => {
        clock += 100;
        return { ok: false, reason: "busy", error: "A transcription is already running." };
      },
    });
    expect((await stuck.test.run({})).stages!.hearing).toMatchObject({
      ok: false,
      reason: "A transcription is already running.",
    });
  });

  it("does not run under Stop everything, nor twice at once", async () => {
    expect(await world({ halted: () => true }).test.run({})).toMatchObject({ ok: false });
    const { test } = world();
    const [first, second] = await Promise.all([test.run({}), test.run({})]);
    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, reason: "The test is running already." });
  });

  it("takes only known lanes and sane numbers from the page", () => {
    expect(
      main.cleanRequest({
        speaker: "https://x",
        routeMode: "any",
        rate: 99,
        pitchSt: "x",
        system: 4,
      }),
    ).toEqual({
      speaker: "",
      style: "",
      rate: 2,
      pitchSt: 0,
      cloudEar: false,
      routeMode: "",
      cloudYes: false,
      system: "",
    });
    expect(main.firstClauseReady("Main theek")).toBe(false);
    expect(main.firstClauseReady("Main theek hoon. ")).toBe(true);
  });
});

describe("nothing leaves this PC without his yes", () => {
  const asked = { speaker: "gemini", cloudEar: true, routeMode: "" };

  it("a run without it keeps every part here, whatever the page asked for", async () => {
    const { test, calls } = world();
    await test.run(asked);
    expect(calls["cloud"]).toHaveLength(0);
    expect(calls["speak"]!.length).toBeGreaterThan(0);
    for (const row of calls["think"] as { routeMode: string }[])
      expect(row.routeMode).toBe("local-only");
    for (const row of calls["hear"] as { localOnly: boolean }[]) expect(row.localOnly).toBe(true);
  });

  it("the router is asked who would answer, and a road that is not known counts as cloud", async () => {
    const thinker = vi.fn(async () => ({ cloud: true, model: "gemini:flash-lite" }));
    const auto = world({ thinker }).test;
    expect(await auto.preview({ routeMode: "" })).toEqual({
      cloud: true,
      model: "gemini:flash-lite",
    });
    const local = world({ thinker: async () => ({ cloud: false, model: "qwen" }) }).test;
    expect(await local.preview({ routeMode: "hybrid" })).toEqual({ cloud: false, model: "qwen" });
    expect((await local.preview({ routeMode: "cloud-only" })).cloud).toBe(true);
    const broken = world({
      thinker: async () => {
        throw new Error("no list");
      },
    }).test;
    expect((await broken.preview({ routeMode: "" })).cloud).toBe(true);
    // Local, or speech kept on this PC: the router is not even asked.
    thinker.mockClear();
    expect((await auto.preview({ routeMode: "local-only" })).cloud).toBe(false);
    expect((await world({ thinker, private: () => true }).test.preview({})).cloud).toBe(false);
    expect(thinker).not.toHaveBeenCalled();
  });
});

describe("reading the result", () => {
  const stage = (ms: number, over: Partial<StageResult> = {}): StageResult => ({
    ok: true,
    ms,
    place: "pc",
    ...over,
  });

  it("names the part furthest over its target, a broken one first, and none when all are quick", () => {
    expect(
      worstStage({ hearing: stage(300), thinking: stage(500), speaking: stage(120) }),
    ).toBeNull();
    // Speaking is shorter than thinking, but three times over what it should take.
    expect(worstStage({ hearing: stage(300), thinking: stage(900), speaking: stage(890) })).toBe(
      "speaking",
    );
    expect(
      worstStage({ hearing: { ok: false }, thinking: stage(9000), speaking: stage(100) }),
    ).toBe("hearing");
    expect(rateStage("hearing", stage(390))).toBe("good");
    expect(rateStage("hearing", stage(900))).toBe("slow");
    expect(rateStage("hearing", stage(5000))).toBe("very-slow");
    expect(rateStage("hearing", undefined)).toBe("failed");
    // A voice that starts at once but is made slower than it is spoken breaks up: that is not good.
    expect(rateStage("speaking", stage(120, { speed: 0.8 }))).toBe("very-slow");
    expect(rateStage("speaking", stage(120, { speed: 2.5 }))).toBe("good");
    expect(repairFor("speaking", stage(120, { speed: 0.8 })).line).toContain("break up");
  });

  it("adds the three only when all three worked, and writes times a person reads", () => {
    expect(togetherMs({ hearing: stage(310), thinking: stage(420), speaking: stage(120) })).toBe(
      850,
    );
    expect(
      togetherMs({ hearing: { ok: false }, thinking: stage(1), speaking: stage(1) }),
    ).toBeNull();
    expect(secondsLine(850)).toBe("0.85 s");
    expect(secondsLine(42)).toBe("42 ms");
  });

  it("offers one press that fits the cause", () => {
    expect(repairFor("speaking", stage(2000, { place: "cloud" })).action).toBe("use-pc");
    expect(repairFor("thinking", stage(4000)).action).toBe("models-brain");
    // Tried on this PC: the word "provider" in the reason does not make it a cloud fault with "Use this PC".
    expect(
      repairFor("thinking", { ok: false, place: "pc", reason: "no provider is running" }).action,
    ).toBe("models-brain");
    expect(repairFor("hearing", stage(4000)).action).toBe("models-ears");
    expect(repairFor("hearing", { ok: false, reason: "heard no words" }).action).toBe(
      "models-ears",
    );
    expect(repairFor("speaking", { ok: false, reason: "the worker ended" }).action).toBe(
      "fix-voice",
    );
  });

  it("says before the press what leaves this PC, also when Auto would take a cloud model", () => {
    const here = { cloud: false, model: "qwen3.5:2b" };
    expect(testSends({ speaker: "", cloudEar: false }, here)).toEqual([]);
    expect(
      testSends({ speaker: "", cloudEar: false }, { cloud: true, model: "Gemini Flash-Lite" }),
    ).toEqual(["Thinking: one short question goes to Gemini Flash-Lite."]);
    expect(testSends({ speaker: "gemini", cloudEar: true }, here)).toHaveLength(2);
  });
});

describe("the kept results", () => {
  const rows = new Map<string, string>();
  beforeEach(() => {
    rows.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (key: string) => rows.get(key) ?? null,
      setItem: (key: string, value: string) => void rows.set(key, value),
    };
  });
  it("a damaged store reads as no results", () => {
    rows.set("friday.voice.turn-tests", "{not json");
    expect(lastTurnTests()).toEqual([]);
    rows.set("friday.voice.turn-tests", JSON.stringify([{ at: 1 }, null, 7]));
    expect(lastTurnTests()).toEqual([]);
  });
});
