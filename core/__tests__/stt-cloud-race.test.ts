/**
 * The Hybrid race (electron/stt-cloud-ear.cjs raceRead): the local ear and one cloud ear read the same clip at once,
 * the first confident answer wins and the other is cancelled. The local ear is the safety net: a cloud lane that is
 * late, fails or is unsure never takes the turn from a local answer. Stand-ins only; no network.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const ear = req("../../electron/stt-cloud-ear.cjs");

const after = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe("raceRead", () => {
  it("a fast confident cloud answer wins and the local read is cancelled", async () => {
    let localCancelled = 0;
    let cloudSignal: AbortSignal | null = null;
    const out = await ear.raceRead({
      local: after(200, { ok: true, text: "local words", language: "hi" }),
      cloud: {
        lane: "groq",
        run: (signal: AbortSignal) => {
          cloudSignal = signal;
          return after(10, { ok: true, text: "cloud words", language: "en" });
        },
      },
      cancelLocal: () => (localCancelled += 1),
      deadlineMs: 1_000,
    });
    expect(out).toMatchObject({
      ok: true,
      text: "cloud words",
      language: "en",
      by: "cloud",
      cancelled: "local",
      lane: "groq",
    });
    expect(localCancelled).toBe(1);
    expect(cloudSignal!.aborted).toBe(false);
  });

  it("a fast confident local answer wins and the cloud upload is aborted", async () => {
    let cloudSignal: AbortSignal | null = null;
    let localCancelled = 0;
    const out = await ear.raceRead({
      local: after(5, { ok: true, text: "turn on the lights", language: "en" }),
      cloud: {
        lane: "openai",
        run: (signal: AbortSignal) => {
          cloudSignal = signal;
          return after(300, { ok: true, text: "late" });
        },
      },
      cancelLocal: () => (localCancelled += 1),
    });
    expect(out).toMatchObject({ by: "local", cancelled: "cloud", text: "turn on the lights" });
    expect(cloudSignal!.aborted).toBe(true);
    expect(localCancelled).toBe(0);
  });

  it("a local read handed in as a function gets the AbortSignal", async () => {
    let localSignal: AbortSignal | null = null;
    const out = await ear.raceRead({
      local: (signal: AbortSignal) => {
        localSignal = signal;
        return after(100, { ok: true, text: "slow" });
      },
      cloud: { lane: "groq", run: () => after(5, { ok: true, text: "fast" }) },
    });
    expect(out.by).toBe("cloud");
    expect(localSignal!.aborted).toBe(true);
  });

  it("an unsure first answer waits for the other one", async () => {
    const out = await ear.raceRead({
      local: after(5, { ok: true, text: "uh", confidence: 0.2 }),
      cloud: { lane: "groq", run: () => after(40, { ok: true, text: "open the browser" }) },
    });
    expect(out).toMatchObject({ by: "cloud", text: "open the browser", cancelled: null });
    expect(out.other).toMatchObject({ text: "uh" });
  });

  it("when neither is confident the local words stand (they never left this PC)", async () => {
    const out = await ear.raceRead({
      local: after(20, { ok: true, text: "hmm", confidence: 0.1 }),
      cloud: { lane: "groq", run: () => after(5, { ok: true, text: "hm", confidence: 0.1 }) },
    });
    expect(out).toMatchObject({ by: "local", text: "hmm" });
  });

  it("a cloud lane past its deadline is a failed read; the local answer stands", async () => {
    let cloudSignal: AbortSignal | null = null;
    const out = await ear.raceRead({
      local: after(80, { ok: true, text: "local answer", confidence: 0.3 }),
      cloud: {
        lane: "openrouter",
        run: (signal: AbortSignal) => {
          cloudSignal = signal;
          return new Promise(() => undefined);
        },
      },
      deadlineMs: 20,
    });
    expect(out).toMatchObject({ by: "local", text: "local answer" });
    expect(out.other).toMatchObject({ ok: false, error: "the provider did not answer in time" });
    expect(cloudSignal!.aborted).toBe(true);
  });

  it("a cloud error or a throwing local read never throws out of the race", async () => {
    const out = await ear.raceRead({
      local: Promise.reject(new Error("worker gone")),
      cloud: { lane: "groq", run: () => Promise.reject(new Error("HTTP 500")) },
    });
    expect(out).toMatchObject({ ok: false, by: "none", text: "" });
    const noCloud = await ear.raceRead({ local: after(1, { ok: true, text: "hi" }), cloud: null });
    expect(noCloud).toMatchObject({ ok: true, by: "local", text: "hi" });
  });

  it("confidentRead follows the local ear's own hard-clip rule", () => {
    expect(ear.confidentRead({ ok: true, text: "yes" })).toBe(true);
    expect(ear.confidentRead({ ok: true, text: "yes", confidence: 0.3 })).toBe(false);
    expect(ear.confidentRead({ ok: true, text: "  " })).toBe(false);
    expect(ear.confidentRead({ ok: false, text: "x" })).toBe(false);
    expect(ear.LOCAL_EAR_SLOW_MS).toBe(req("../../electron/voice-mode.cjs").LOCAL_EAR_SLOW_MS);
  });
});
