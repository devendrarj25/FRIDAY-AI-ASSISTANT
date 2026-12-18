/**
 * Speaking mode Cloud means what it says: a line that may leave this PC is spoken by the online voice first (after the
 * owner's keyed Sarvam or Azure clip, which is a separate rung), then FRIDAY Voice on this PC, then Windows. Hybrid,
 * Auto and Local keep the local voice first; privacy mode, a sensitive line, no network and a manually pinned engine
 * keep a line on this PC. The online voice rests after a failure so an unreachable endpoint costs one clause, and the
 * reply says why this PC's voice spoke. Fake devices: no speech engine, network, microphone or Windows (unverified).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { preferences } from "../../src/lib/friday/preferences";

type Plan = {
  fallen: string;
  privacy: boolean;
  argTuning: { allowCloud: boolean; kind?: string; voiceName?: string };
};
type Driver = {
  ttsPrefer: string;
  offlineVoiceReady: boolean;
  turnSensitive: boolean;
  replySensitive: boolean;
  speakPlan: (spoken: string, localOnly?: boolean, lineSensitive?: boolean) => Plan;
};
const d = assistantMode as unknown as Driver;
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

const SAFE = "The weather is mild today.";

beforeEach(async () => {
  await preferences.hydrate();
  preferences.setVoice({
    speechLang: "en-US",
    speakReplies: true,
    privacyMode: false,
    speakerMode: "auto",
    engineMode: "auto",
    activeId: "",
  });
  d.ttsPrefer = "auto";
  d.offlineVoiceReady = true;
  d.turnSensitive = false;
  d.replySensitive = false;
});
afterEach(() => vi.restoreAllMocks());

const setSpeaker = (speakerMode: string, extra: Record<string, unknown> = {}) =>
  preferences.setVoice({ speakerMode, ...extra } as never);

describe("speaking mode Cloud puts the online voice first, only where it may go", () => {
  it("Cloud: an ordinary line is planned for the online voice, with FRIDAY Voice behind it in the main process", () => {
    setSpeaker("cloud");
    const plan = d.speakPlan(SAFE);
    expect(plan.fallen).toBe("neural");
    expect(plan.argTuning).toMatchObject({ allowCloud: true, kind: "neural" });
    expect(plan.argTuning.voiceName).toMatch(/Neural$/);
  });

  it("Auto, Hybrid and Local keep FRIDAY Voice first", () => {
    for (const mode of ["auto", "hybrid", "local"]) {
      setSpeaker(mode);
      const plan = d.speakPlan(SAFE);
      expect(plan.fallen, mode).toBe("supertonic");
      expect(plan.argTuning.voiceName ?? "", mode).not.toMatch(/Neural$/);
    }
  });

  it("privacy mode, a sensitive line and a private turn or reply stay local in Cloud mode", () => {
    setSpeaker("cloud", { privacyMode: true });
    expect(d.speakPlan(SAFE)).toMatchObject({ fallen: "supertonic", privacy: true });
    expect(d.speakPlan(SAFE).argTuning.allowCloud).toBe(false);
    setSpeaker("cloud", { privacyMode: false });
    expect(d.speakPlan(SAFE, false, true).argTuning.allowCloud).toBe(false);
    expect(d.speakPlan("My password is hunter2 and my PIN is 4921.").argTuning.allowCloud).toBe(
      false,
    );
    d.turnSensitive = true;
    expect(d.speakPlan(SAFE).argTuning.allowCloud).toBe(false);
    d.turnSensitive = false;
    d.replySensitive = true;
    expect(d.speakPlan(SAFE).argTuning.allowCloud).toBe(false);
  });

  it("a line spoken with no network (the caller says local only) stays on this PC", () => {
    setSpeaker("cloud");
    const plan = d.speakPlan(SAFE, true);
    expect(plan.fallen).toBe("supertonic");
    expect(plan.argTuning.allowCloud).toBe(false);
  });

  it("a pinned local engine wins over Cloud: the owner's manual pick is final", () => {
    setSpeaker("cloud");
    d.ttsPrefer = "supertonic";
    expect(d.speakPlan(SAFE)).toMatchObject({ fallen: "supertonic" });
    d.ttsPrefer = "sapi";
    expect(d.speakPlan(SAFE).fallen).toBe("sapi");
  });
});

describe("the online voice rests after a failure, and says why this PC spoke", () => {
  const req = createRequire(import.meta.url);
  const neural = req("../../electron/neural-voice.cjs");
  const prefs = { speakerMode: "cloud" };

  afterEach(() => neural.edgeHealth.clear());

  it("one failed run closes the endpoint for 60 s: the next clause makes no run at all", async () => {
    const runner = vi.fn(async () => ({ ok: false, stderr: "connection refused" }));
    const deps = {
      prefs: () => prefs,
      runner,
      statusOf: async () => ({ available: true }),
      python: async () => ["python-test", []],
      cacheDir: () => "/nonexistent/friday-edge-cache",
    };
    const ask = (text: string) => neural.speakCloud({ text, voice: "hi-IN-SwaraNeural" }, deps);
    expect(await ask("pehli line")).toMatchObject({ ok: false, engine: "edge-tts" });
    expect(runner).toHaveBeenCalledTimes(1);
    const second = await ask("doosri line");
    expect(second).toMatchObject({ ok: false, cooling: true, engine: "edge-tts" });
    expect(second.reason).toMatch(/resting for \d+ s/);
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("the run is bounded to seconds once the online voice has worked, with a longer cold first run", async () => {
    const calls: number[] = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-edge-cap-"));
    let works = false;
    const deps = {
      prefs: () => prefs,
      runner: async (_exe: string, args: string[], ms: number) => {
        calls.push(ms);
        if (!works) return { ok: false, stderr: "x" };
        fs.writeFileSync(String(args[args.length - 1]), "mp3");
        return { ok: true, stderr: "" };
      },
      statusOf: async () => ({ available: true }),
      python: async () => ["python-test", []],
      cacheDir: () => dir,
    };
    try {
      await neural.speakCloud({ text: "ek line", voice: "hi-IN-SwaraNeural" }, deps);
      neural.edgeHealth.clear();
      works = true;
      await neural.speakCloud({ text: "doosri line", voice: "hi-IN-SwaraNeural" }, deps);
      neural.edgeHealth.clear();
      await neural.speakCloud({ text: "teesri line", voice: "hi-IN-SwaraNeural" }, deps);
      // A failed first run keeps the cold cap; once one run has worked every later run is bounded to 20 s.
      expect(calls).toEqual([45_000, 45_000, 20_000]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Local mode and privacy mode still refuse the online voice before any run", async () => {
    const runner = vi.fn();
    const make = (voice: Record<string, unknown>) => ({
      prefs: () => voice,
      runner,
      statusOf: async () => ({ available: true }),
      python: async () => ["python-test", []],
      cacheDir: () => "/nonexistent/friday-edge-cache",
    });
    for (const voice of [{ speakerMode: "local" }, { speakerMode: "cloud", privacyMode: true }]) {
      const out = await neural.speakCloud(
        { text: "ek line", voice: "hi-IN-SwaraNeural" },
        make(voice),
      );
      expect(out).toMatchObject({ ok: false, refused: true });
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it("speak names the failed online voice on the reply this PC's voice gave", async () => {
    const out = await neural.speak(
      { text: "ek line", voice: "hi-IN-SwaraNeural", lang: "hi-IN" },
      {
        cloud: async () => ({ ok: false, engine: "edge-tts", reason: "connection refused" }),
        local: async () => ({
          ok: true,
          engine: "supertonic",
          audioBase64: "AAAA",
          mime: "audio/wav",
        }),
        system: async () => ({ ok: false }),
      },
    );
    expect(out).toMatchObject({ ok: true, engine: "supertonic" });
    expect(out.note).toMatch(/online voice did not speak \(connection refused\)/);
  });

  it("a refusal by a mode is not worded as a failure", async () => {
    const out = await neural.speak(
      { text: "ek line", voice: "hi-IN-SwaraNeural", lang: "hi-IN" },
      {
        cloud: async () => ({
          ok: false,
          refused: true,
          stayedLocal: "stayed local, privacy mode",
        }),
        local: async () => ({
          ok: true,
          engine: "supertonic",
          audioBase64: "AAAA",
          mime: "audio/wav",
        }),
        system: async () => ({ ok: false }),
      },
    );
    expect(out.stayedLocal).toBe("stayed local, privacy mode");
    expect(out.note ?? "").not.toMatch(/did not speak/);
  });
});
