/**
 * The owner's manual ear pick (Settings, Voice, Engines (manual), `voice.earEngines`) reaches the live listening path:
 * the turn's language picks the ear, a pick that is ready is asked for, a pick that cannot run says why and the usual
 * order listens, an online ear is never asked for by a pick, and Auto sends nothing. No date, no git, no hardware.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { earPickForTurn, earPickLang, earPickLine } from "../../src/lib/friday/ear-ladder";
import { DEFAULT_PREFERENCES, preferences } from "../../src/lib/friday/preferences";
import { markWorklet, noteCaptureFrame, resetCaptureRing } from "../../src/lib/friday/pcm-capture";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import {
  speechSizeOf,
  VOICE_ENGINES,
} from "../../src/lib/friday/voice-engine/voice-engine-registry";
import { DesktopDictation, resetDictationLease } from "../../src/lib/friday/voice-stt";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");

describe("which language a turn is", () => {
  it("reads the recognition language the way the speech worker reads its listen mode", () => {
    expect(earPickLang("hi")).toBe("hi");
    expect(earPickLang("hi-IN")).toBe("hi");
    expect(earPickLang("en-US")).toBe("en");
    expect(earPickLang("hi-Latn")).toBe("hinglish");
    expect(earPickLang("hi_latn_IN")).toBe("hinglish");
    expect(earPickLang("hinglish-roman")).toBe("hinglish");
  });
  it("Auto and every other language have no pick", () => {
    for (const pref of ["", "auto", "mixed", "fr", "ta", undefined, null])
      expect(earPickLang(pref), String(pref)).toBeNull();
  });
});

describe("what a turn asks of the speech worker", () => {
  it("asks for nothing on Auto, with no pick, or with an unset language", () => {
    expect(earPickForTurn({ speechPref: "hi", picks: {} }).asked).toBe("");
    expect(earPickForTurn({ speechPref: "hi", picks: { hi: "auto" } }).asked).toBe("");
    expect(earPickForTurn({ speechPref: "auto", picks: { hi: "hindi-ear" } })).toMatchObject({
      asked: "",
      note: "",
    });
  });

  it("takes the pick of the turn's own language only", () => {
    const picks = { hi: "hindi-ear", hinglish: "hinglish-ear", en: "moonshine-en" };
    expect(earPickForTurn({ speechPref: "hi", picks }).asked).toBe("hindi-ear");
    expect(earPickForTurn({ speechPref: "hi-Latn", picks }).asked).toBe("hinglish-ear");
    expect(earPickForTurn({ speechPref: "en", picks }).asked).toBe("moonshine-en");
  });

  it("a picked speech size is also that size for the turn", () => {
    const turn = earPickForTurn({
      speechPref: "hi",
      picks: { hi: "faster-whisper-large-v3-turbo" },
    });
    expect(turn).toMatchObject({ asked: "faster-whisper-large-v3-turbo", size: "large-v3-turbo" });
    expect(earPickForTurn({ speechPref: "hi", picks: { hi: "faster-whisper" } }).size).toBe(
      "large-v3",
    );
  });

  it("the size of every speech row matches the sizes the speech worker knows", () => {
    const python = readFileSync("kernel/ear_pick.py", "utf8");
    const rows = VOICE_ENGINES.filter((engine) => engine.sizeRank !== undefined);
    expect(rows.length).toBeGreaterThan(0);
    for (const engine of rows) {
      expect(python, engine.id).toContain(`"${engine.id}": "${speechSizeOf(engine)}"`);
    }
  });

  it("never asks for an online ear, whatever the firewalls say", () => {
    for (const flags of [{}, { privacyMode: true }, { localMode: true }]) {
      const turn = earPickForTurn({
        speechPref: "hi-Latn",
        picks: { hinglish: "sarvam-codemix-stt" },
        ...flags,
      });
      expect(turn.asked).toBe("");
      expect(turn.note).toMatch(/usual order listens/);
    }
    expect(
      earPickForTurn({
        speechPref: "hi",
        picks: { hi: "sarvam-codemix-stt" },
        privacyMode: true,
      }).note,
    ).toMatch(/keep listening on this PC/);
  });

  it("asks for the own ears the worker routes: Swift on Hindi, Hinglish Pro on Roman, English and Quick on English", () => {
    expect(earPickForTurn({ speechPref: "hi", picks: { hi: "shruti-ear" } })).toMatchObject({
      asked: "shruti-ear",
      note: "",
    });
    expect(
      earPickForTurn({ speechPref: "hi-Latn", picks: { hinglish: "hinglish-ear-pro" } }),
    ).toMatchObject({ asked: "hinglish-ear-pro", note: "" });
    expect(earPickForTurn({ speechPref: "en", picks: { en: "parakeet-ear" } }).asked).toBe(
      "parakeet-ear",
    );
    expect(earPickForTurn({ speechPref: "en", picks: { en: "moonshine-ear" } }).asked).toBe(
      "moonshine-ear",
    );
  });

  it("does not ask for an ear the worker reads for another language only, and says so", () => {
    // kernel/ear_pick.py reads Swift for Hindi turns and Hinglish Pro for Roman turns only.
    expect(earPickForTurn({ speechPref: "en", picks: { en: "shruti-ear" } })).toMatchObject({
      asked: "",
      note: expect.stringMatching(/another language only/),
    });
    expect(earPickForTurn({ speechPref: "hi", picks: { hi: "hinglish-ear-pro" } })).toMatchObject({
      asked: "",
      note: expect.stringMatching(/another language only/),
    });
  });

  it("an ear another setting chooses (the live ear, Trelis) is still not asked for by a pick", () => {
    for (const id of ["stream-ear-nemotron", "hinglish-ear-trelis"]) {
      const turn = earPickForTurn({ speechPref: "hi-Latn", picks: { hinglish: id } });
      expect(turn.asked, id).toBe("");
      expect(turn.note, id).toMatch(/usual order listens/);
    }
  });

  it("an unknown ear, an ear that does not speak the language, and an ear not built yet fall back with a reason", () => {
    expect(earPickForTurn({ speechPref: "hi", picks: { hi: "no-such-ear" } })).toMatchObject({
      asked: "",
      note: expect.stringMatching(/not in this build/),
    });
    // an English-only ear on a Hindi turn
    expect(earPickForTurn({ speechPref: "hi", picks: { hi: "moonshine-en" } })).toMatchObject({
      asked: "",
      note: expect.stringMatching(/does not speak this language/),
    });
    // a candidate with no runtime: not asked for, and the reason is the registry's
    const candidate = earPickForTurn({
      speechPref: "hi",
      picks: { hi: "qwen3-asr-0.6b-gguf" },
    });
    expect(candidate.asked).toBe("");
    expect(candidate.note).toMatch(/The usual order listens\./);
  });
});

describe("the line the owner reads about the pick", () => {
  const turn = earPickForTurn({ speechPref: "hi", picks: { hi: "hindi-ear" } });

  it("says nothing on Auto", () => {
    expect(earPickLine(earPickForTurn({ speechPref: "hi", picks: {} }))).toBe("");
  });

  it("names the picked ear when it heard the turn", () => {
    expect(earPickLine(turn, { earPick: { honoured: true, heardBy: "hindi-ear" } })).toBe(
      `ear pick: ${turn.label} heard this turn`,
    );
  });

  it("says why, and who heard it instead, when the picked ear could not (never a silent failure)", () => {
    const line = earPickLine(turn, {
      earPick: { honoured: false, heardBy: "faster-whisper", note: "it is not installed" },
    });
    expect(line).toContain("could not listen (it is not installed)");
    expect(line).toContain("faster-whisper heard it instead");
  });

  it("says why the pick was not asked for", () => {
    const refused = earPickForTurn({ speechPref: "hi", picks: { hi: "no-such-ear" } });
    expect(earPickLine(refused)).toMatch(/^ear pick: .*not in this build/);
  });
});

describe("the main process passes the pick on, and only a plain id", () => {
  it("cleanEarPick keeps registry-shaped ids and drops everything else", () => {
    expect(stt.cleanEarPick("hindi-ear")).toBe("hindi-ear");
    expect(stt.cleanEarPick(" faster-whisper-small ")).toBe("faster-whisper-small");
    for (const bad of ["auto", "", "Hindi Ear", "../x", "a".repeat(80), 7, null, undefined, {}])
      expect(stt.cleanEarPick(bad), String(bad)).toBe("");
  });
  it("decodeExtras carries ear_pick only when one was asked", () => {
    expect(stt.decodeExtras({ earPick: "shruti-ear" })).toMatchObject({ ear_pick: "shruti-ear" });
    expect(stt.decodeExtras({ earPick: "../etc" })).not.toHaveProperty("ear_pick");
    expect(stt.decodeExtras({})).not.toHaveProperty("ear_pick");
  });
});

describe("a live turn sends the pick of its language", () => {
  type Sent = {
    earPick?: string;
    model?: string;
    sttSize?: string;
    speechPref?: string;
  };
  let sent: Sent[] = [];
  let diagnostics: string[] = [];
  let reply: Record<string, unknown> = {};

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
    });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    resetDictationLease();
    resetCaptureRing();
    markWorklet(true);
    sent = [];
    diagnostics = [];
    reply = { ok: true, text: "namaste friday" };
    const track = { readyState: "live", muted: false, addEventListener() {} };
    const stream = { getAudioTracks: () => [track] };
    vi.stubGlobal("MediaRecorder", undefined);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
    vi.stubGlobal("window", {
      friday: {
        sttStatus: async () => ({
          available: true,
          ready: true,
          engine: "faster-whisper",
          inference: "verified",
        }),
        scoreTurn: async () => ({ ok: true, ready: true, probability: 0.9 }),
        transcribe: async (payload: Sent & { provisional?: boolean }) => {
          if (!payload.provisional) sent.push(payload);
          return reply;
        },
      },
      setInterval: (fn: TimerHandler, ms?: number) => setInterval(fn, ms),
      clearInterval: (id: number) => clearInterval(id),
      addEventListener() {},
      removeEventListener() {},
    });
    let snapshot = {
      level: 0.2,
      noiseFloor: 0,
      speech: true,
      sinceSpeech: 0 as number | null,
      running: true,
      speakingGuard: false,
    };
    let listener: ((snap: typeof snapshot) => void) | null = null;
    vi.spyOn(voiceGate, "acquire").mockResolvedValue(true);
    vi.spyOn(voiceGate, "micStream").mockReturnValue(stream as unknown as MediaStream);
    vi.spyOn(voiceGate, "release").mockImplementation(() => {});
    vi.spyOn(voiceGate, "lastCaptureFailure").mockReturnValue(null);
    vi.spyOn(voiceGate, "subscribe").mockImplementation((fn) => {
      listener = fn as typeof listener;
      return () => {
        listener = null;
      };
    });
    vi.spyOn(voiceGate, "getSnapshot").mockImplementation(() => snapshot);
    (globalThis as { __speak?: (ms: number) => Promise<void> }).__speak = async (seconds) => {
      for (let second = 0; second < seconds; second += 1) {
        snapshot = { ...snapshot, speech: true, sinceSpeech: 0 };
        listener?.(snapshot);
        const frame = new Float32Array(16000);
        for (let i = 0; i < frame.length; i += 1)
          frame[i] = 0.05 * Math.sin((i * 2 * Math.PI * 440) / 16000);
        noteCaptureFrame(frame, performance.now(), 16000, Date.now());
        await vi.advanceTimersByTimeAsync(1000);
      }
      snapshot = { ...snapshot, speech: false, sinceSpeech: 2500 };
      listener?.(snapshot);
      await vi.advanceTimersByTimeAsync(3000);
    };
  });

  afterEach(() => {
    delete (globalThis as { __speak?: unknown }).__speak;
    preferences.update({ voice: { ...DEFAULT_PREFERENCES.voice } });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetCaptureRing();
    resetDictationLease();
  });

  async function turn(language: string) {
    const dictation = new DesktopDictation({
      language,
      silenceMs: 650,
      onFinal: () => {},
      onDiagnostic: (row) => diagnostics.push(row.detail),
    });
    expect(await dictation.start()).toBe(true);
    await (globalThis as unknown as { __speak: (s: number) => Promise<void> }).__speak(3);
    dictation.stop();
  }

  it("sends nothing on Auto: an existing install listens exactly as before", async () => {
    await turn("hi");
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("earPick");
    expect(diagnostics.some((line) => line.startsWith("ear pick"))).toBe(false);
  });

  it("sends the Hindi pick on a Hindi turn and the Hinglish pick on a Roman Hinglish turn", async () => {
    preferences.update({
      voice: {
        ...DEFAULT_PREFERENCES.voice,
        earEngines: { hi: "hindi-ear", hinglish: "hinglish-ear" },
      },
    });
    await turn("hi");
    expect(sent.at(-1)?.earPick).toBe("hindi-ear");
    await turn("hi-Latn");
    expect(sent.at(-1)?.earPick).toBe("hinglish-ear");
    await turn("auto");
    expect(sent.at(-1)).not.toHaveProperty("earPick");
  });

  it("a picked speech size is the size of that turn", async () => {
    preferences.update({
      voice: { ...DEFAULT_PREFERENCES.voice, earEngines: { hi: "faster-whisper-small" } },
    });
    await turn("hi");
    expect(sent.at(-1)).toMatchObject({
      earPick: "faster-whisper-small",
      model: "small",
      sttSize: "small",
    });
  });

  it("says in the diagnostics which ear heard it, and why when the pick could not listen", async () => {
    preferences.update({
      voice: { ...DEFAULT_PREFERENCES.voice, earEngines: { hi: "hindi-ear" } },
    });
    reply = {
      ok: true,
      text: "namaste friday",
      earPick: {
        asked: "hindi-ear",
        heardBy: "faster-whisper",
        honoured: false,
        note: "it is not installed",
      },
    };
    await turn("hi");
    expect(diagnostics.find((line) => line.startsWith("ear pick"))).toMatch(
      /could not listen \(it is not installed\); faster-whisper heard it instead/,
    );
    diagnostics.length = 0;
    reply = {
      ok: true,
      text: "namaste friday",
      earPick: { asked: "hindi-ear", heardBy: "hindi-ear", honoured: true, note: "" },
    };
    await turn("hi");
    expect(diagnostics.find((line) => line.startsWith("ear pick"))).toMatch(/heard this turn$/);
  });

  it("a pick that is not asked for is still said, not dropped", async () => {
    preferences.update({
      voice: { ...DEFAULT_PREFERENCES.voice, earEngines: { hi: "no-such-ear" } },
    });
    await turn("hi");
    expect(sent.at(-1)).not.toHaveProperty("earPick");
    expect(diagnostics.find((line) => line.startsWith("ear pick"))).toMatch(/not in this build/);
  });
});
