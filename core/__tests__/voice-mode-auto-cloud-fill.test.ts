/**
 * Auto voice mode: this PC listens while its ear is ready and fast; an allowed cloud ear fills in only while the local
 * ear is loading, failed or slow, and never for a sensitive turn or with privacy mode on. The renderer rule
 * (src/lib/friday/voice-engine/voice-mode.ts) and the main-process rule (electron/voice-mode.cjs) are twins: this
 * test runs both on the same facts and fails on drift. No key, no network.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as ts from "../../src/lib/friday/voice-engine/voice-mode";

const req = createRequire(import.meta.url);
const cjs = req("../../electron/voice-mode.cjs");

const STATUSES = [
  null,
  { stage: "starting" },
  { stage: "waiting-slot" },
  { stage: "loading", device: "cuda", planned: { device: "cuda", size: "large-v3-turbo" } },
  { stage: "warming" },
  { stage: "ready", device: "cuda", planned: { device: "cuda" } },
  { stage: "ready", device: "cpu", planned: { device: "cuda" } },
  { stage: "ready", device: "cpu", planned: { device: "cpu" } },
  {
    stage: "ready",
    device: "cpu",
    planned: { device: "cpu" },
    substitute: { wanted: "small", used: "large-v3-turbo", why: "small not installed" },
  },
  { stage: "failed" },
  { stage: "resting" },
  { stage: "", ready: true, engine: "faster-whisper" },
  { stage: "", ready: true, engine: "windows-speech" },
  { stage: "ready", inference: "failed" },
];
const TIMES = [undefined, 400, 2_500, 2_501, 9_000];

describe("the two twins agree", () => {
  it("share the slow threshold, the default voices and the voice picker", () => {
    expect(ts.LOCAL_EAR_SLOW_MS).toBe(cjs.LOCAL_EAR_SLOW_MS);
    expect({ ...ts.DEFAULT_CLOUD_VOICE_BY_PROVIDER }).toEqual({
      ...cjs.DEFAULT_CLOUD_VOICE_BY_PROVIDER,
    });
    for (const voice of [
      null,
      {},
      { cloudVoiceByProvider: { gemini: "Puck" } },
      { cloudVoiceByProvider: { gemini: "bad name!" } },
      { cloudVoiceByProvider: { sarvam: "anushka" } },
    ]) {
      for (const provider of ["gemini", "openai", "sarvam", "edge-tts", "xai", "nobody"]) {
        expect(ts.cloudVoiceFor(voice, provider), `${JSON.stringify(voice)} ${provider}`).toBe(
          cjs.cloudVoiceFor(voice, provider),
        );
      }
    }
  });

  it("read the local ear the same way from every status and time", () => {
    for (const status of STATUSES) {
      for (const ms of TIMES) {
        const label = `${JSON.stringify(status)} ${ms}`;
        expect(ts.localEarState(status as never, ms), label).toEqual(cjs.localEarState(status, ms));
        const fact = ts.localEarState(status as never, ms);
        expect(ts.autoCloudFill(fact), label).toBe(cjs.autoCloudFill(fact));
      }
    }
  });

  it("give the same gate in every mode for every local ear fact", () => {
    for (const mode of ["auto", "local", "cloud", "hybrid"]) {
      for (const status of STATUSES) {
        for (const sensitive of [false, true]) {
          for (const privacyMode of [false, true]) {
            const localEar = ts.localEarState(status as never, 400);
            const a = ts.modeGates(mode, { privacyMode, sensitive, localEar });
            const b = cjs.modeGates(mode, { privacyMode, sensitive, localEar });
            const label = `${mode} ${JSON.stringify(status)} s=${sensitive} p=${privacyMode}`;
            expect(a.cloudAllowed, label).toBe(b.cloudAllowed);
            expect(a.cloudFirst, label).toBe(b.cloudFirst);
            expect(a.cloudOnHardOnly, label).toBe(b.cloudOnHardOnly);
            if (mode === "auto" && localEar && !privacyMode && !sensitive)
              expect(a.reason, label).toBe(b.reason);
          }
        }
      }
    }
  });
});

describe("the Auto rule", () => {
  it("a ready, fast ear on the card keeps every clip on this PC", () => {
    const fact = cjs.localEarState(
      { stage: "ready", device: "cuda", planned: { device: "cuda" } },
      600,
    );
    expect(fact).toEqual({ ready: true, loading: false, slow: false, failed: false });
    expect(cjs.autoCloudFill(fact)).toBe(false);
    expect(cjs.modeGates("auto", { localEar: fact })).toMatchObject({
      cloudAllowed: false,
      reason: "voice mode is Auto and this PC's ear is ready",
    });
  });

  it("loading, failed, slow or the CPU fallback lets an allowed cloud ear fill in", () => {
    for (const [status, ms] of [
      [{ stage: "loading" }, undefined],
      [{ stage: "warming" }, undefined],
      [{ stage: "failed" }, undefined],
      [{ stage: "ready", device: "cuda", planned: { device: "cuda" } }, 4_000],
      [{ stage: "ready", device: "cpu", planned: { device: "cuda" } }, 300],
    ] as const) {
      const fact = cjs.localEarState(status, ms);
      expect(cjs.autoCloudFill(fact), JSON.stringify(status)).toBe(true);
      expect(cjs.modeGates("auto", { localEar: fact }).cloudAllowed).toBe(true);
    }
  });

  it("an unknown local ear stays local", () => {
    expect(cjs.localEarState(null)).toBeNull();
    expect(cjs.autoCloudFill(null)).toBe(false);
    expect(ts.autoCloudFill(undefined)).toBe(false);
  });

  it("never for a sensitive turn or with privacy mode on, even while the ear is loading", () => {
    const loading = cjs.localEarState({ stage: "loading" });
    expect(cjs.modeGates("auto", { localEar: loading, sensitive: true }).cloudAllowed).toBe(false);
    expect(cjs.modeGates("auto", { localEar: loading, privacyMode: true }).cloudAllowed).toBe(
      false,
    );
    expect(ts.modeGates("auto", { localEar: loading, sensitive: true }).cloudAllowed).toBe(false);
    expect(ts.modeGates("auto", { localEar: loading, privacyMode: true }).cloudAllowed).toBe(false);
  });

  it("the renderer's earLocalOnly keeps Auto on this PC unless cloud voice is on and the ear is not ready", () => {
    const loading = ts.localEarState({ stage: "loading" });
    const ready = ts.localEarState({ stage: "ready", device: "cuda", planned: { device: "cuda" } });
    const on = { engineMode: "auto", cloudVoice: { cloudEnabled: true } };
    expect(ts.earLocalOnly(on, { start: true, localEar: loading })).toBe(false);
    expect(ts.earLocalOnly(on, { start: true, localEar: ready })).toBe(true);
    expect(ts.earLocalOnly(on, { start: true })).toBe(true);
    expect(ts.earLocalOnly({ engineMode: "auto" }, { start: true, localEar: loading })).toBe(true);
    expect(ts.earLocalOnly(on, { start: true, localEar: loading, sensitive: true })).toBe(true);
    expect(ts.earLocalOnly({ ...on, privacyMode: true }, { start: true, localEar: loading })).toBe(
      true,
    );
    expect(ts.earLocalOnly(on, { speculative: true, localEar: loading })).toBe(true);
  });
});

describe("the main-process gate reads this PC's ear by itself", () => {
  const prefs = {
    engineMode: "auto",
    cloudVoice: { cloudEnabled: true, allowedProviders: ["groq"] },
  };
  const make = (status: object | null) =>
    cjs.createVoiceMode({
      prefs: () => prefs,
      paidUnlocked: () => true,
      costsMoney: () => false,
      hasCloudKey: () => true,
      localEar: () => cjs.localEarState(status),
    });

  it("refuses an Auto ear upload while the local ear is ready and allows it while it loads", () => {
    expect(
      make({ stage: "ready", device: "cuda", planned: { device: "cuda" } }).sttGate("groq"),
    ).toMatchObject({ ok: false, reason: "voice mode is Auto and this PC's ear is ready" });
    expect(make({ stage: "loading" }).sttGate("groq").ok).toBe(true);
    // A reader that cannot answer keeps the earlier rule; a caller's own fact always wins.
    expect(make(null).sttGate("groq").ok).toBe(true);
    expect(make({ stage: "loading" }).sttGate("groq", { localEar: { ready: true } }).ok).toBe(
      false,
    );
  });

  it("a SENSITIVE line stays local whatever the ear is doing", () => {
    const decided = make({ stage: "loading" }).decide("ear", "my password is hunter2");
    expect(decided.cloud).toBe(false);
    expect(decided.stayedLocal).toBe("stayed local, sensitive");
  });

  it("the speaking stage is not narrowed by the ear's state", () => {
    const decided = make({ stage: "ready", device: "cuda", planned: { device: "cuda" } }).decide(
      "speaker",
      "hello there",
    );
    expect(decided.cloud).toBe(true);
  });

  it("the status page shows whether a lane could be used, not this moment's ear", async () => {
    const page = await make({
      stage: "ready",
      device: "cuda",
      planned: { device: "cuda" },
    }).status();
    expect(page.lanes.find((lane: { id: string }) => lane.id === "groq")).toMatchObject({
      state: "ready",
    });
  });
});
