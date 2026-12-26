import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetIdentitySession } from "../../src/lib/friday/voice-engine/voice-identity-store";
import { DEFAULT_PREFERENCES, preferences } from "../../src/lib/friday/preferences";

/** The owner's identity choices live in the real voice preferences now. */
const saveIdentityPatch = (patch: Record<string, unknown>, _port?: unknown) =>
  preferences.update({ voice: { ...preferences.getSnapshot().voice, ...patch } });

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

type Win = { friday?: unknown; speechSynthesis?: unknown };
const g = globalThis as unknown as { window?: Win | undefined; Audio?: unknown };
const saved = { window: g.window, Audio: g.Audio };

const tuning = {
  voiceName: "",
  lang: "en-IN",
  rate: 1,
  pitch: 1,
  volume: 1,
  kind: "neural" as const,
};
const nothingStored = undefined;

type Asked = Record<string, unknown> & { text: string };
const fakeBridge = (answer: (req: Asked, n: number) => unknown, asked: Asked[]) => ({
  friday: {
    speakNeural: async (req: Asked) => {
      asked.push(req);
      return answer(req, asked.length);
    },
  },
});
const clip = (extra: Record<string, unknown> = {}) => ({
  ok: true,
  audioBase64: "TE9DQUw=",
  mime: "audio/wav",
  engine: "supertonic-3",
  voice: "friday",
  cloud: false,
  ...extra,
});

describe("the speak path honours the voice identity", () => {
  beforeEach(() => {
    class FakeAudio {
      volume = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play() {
        setTimeout(() => this.onended?.(), 2);
        return Promise.resolve();
      }
      pause() {}
    }
    g.Audio = FakeAudio;
    resetIdentitySession();
  });
  afterEach(() => {
    g.window = saved.window;
    g.Audio = saved.Audio;
    preferences.update({ voice: { ...DEFAULT_PREFERENCES.voice } });
    resetIdentitySession();
  });

  it("asks the same engine once more before giving up on a clause", async () => {
    const { speakText, resetPrefetchedSpeech } = await import("../../src/lib/friday/voice-library");
    resetPrefetchedSpeech();
    const asked: Asked[] = [];
    g.window = fakeBridge((_req, n) => (n === 1 ? { ok: false } : clip()), asked);
    const how = await speakText("The report is ready now.", tuning);
    expect(how).toBe("neural");
    expect(asked).toHaveLength(2);
    expect(asked[0]?.text).toBe(asked[1]?.text);
  });

  it("sends the identity: the mood's pace, the trim, the version and a bounded pitch", async () => {
    const { speakText, resetPrefetchedSpeech } = await import("../../src/lib/friday/voice-library");
    resetPrefetchedSpeech();
    saveIdentityPatch({ voiceMood: "calm", loudnessTrimDb: 2 }, nothingStored);
    const asked: Asked[] = [];
    g.window = fakeBridge(() => clip(), asked);
    await speakText("The report is ready now.", tuning);
    const sent = asked[0];
    expect(sent?.["style"]).toBe("friday-calm");
    expect(sent?.["gainDb"]).toBe(2);
    expect(Number.isInteger(sent?.["identityVersion"])).toBe(true);
    expect(sent?.["localRate"]).toBeCloseTo(1, 1);
    expect(Math.abs(Number(sent?.["pitchSt"] ?? 0))).toBeLessThanOrEqual(2);
  });

  it("makes a new clip when the identity changes, instead of replaying an old one", async () => {
    const { speakText, prefetchSpeech, resetPrefetchedSpeech } =
      await import("../../src/lib/friday/voice-library");
    resetPrefetchedSpeech();
    const asked: Asked[] = [];
    g.window = fakeBridge(() => clip(), asked);
    prefetchSpeech("Ek second.", tuning);
    await tick(5);
    expect(asked).toHaveLength(1);
    saveIdentityPatch({ voiceMood: "cheerful" }, nothingStored);
    await speakText("Ek second.", tuning);
    expect(asked).toHaveLength(2);
  });

  it("a hand-picked Windows voice asks only the Windows voice", async () => {
    const { speakText, resetPrefetchedSpeech } = await import("../../src/lib/friday/voice-library");
    resetPrefetchedSpeech();
    saveIdentityPatch({ speakingEngine: "sapi" }, nothingStored);
    const asked: Asked[] = [];
    g.window = fakeBridge(() => clip({ engine: "sapi" }), asked);
    await speakText("The report is ready now.", tuning);
    expect(asked[0]?.["prefer"]).toBe("system");
    expect(asked[0]?.["voice"]).toBe("");
  });

  it("a hand-picked online voice names its Neural voice for every clause", async () => {
    const { speakText, resetPrefetchedSpeech } = await import("../../src/lib/friday/voice-library");
    resetPrefetchedSpeech();
    saveIdentityPatch({ speakingEngine: "edge" }, nothingStored);
    const asked: Asked[] = [];
    g.window = fakeBridge(() => clip({ engine: "edge-tts", cloud: true }), asked);
    await speakText("The report is ready now.", tuning);
    expect(asked[0]?.["voice"]).toBe("en-IN-NeerjaNeural");
  });

  it("keeps a reply on one engine and says so when a clause moved to another", async () => {
    const { speakText, resetPrefetchedSpeech, lastSpeechRoute } =
      await import("../../src/lib/friday/voice-library");
    resetPrefetchedSpeech();
    const asked: Asked[] = [];
    g.window = fakeBridge(() => clip(), asked);
    await speakText("Namaste, kaise hain aap. The report is ready now.", {
      ...tuning,
      cloudClip: async (_text, lang) => {
        if (lang.startsWith("hi"))
          return { audioBase64: "Q0xPVUQ=", mime: "audio/wav", engine: "sarvam" };
        await tick(15);
        return null;
      },
    });
    expect(lastSpeechRoute().note).toMatch(/voice changed mid-reply/);
    expect(asked.length).toBeGreaterThanOrEqual(1);
  });
});

describe("the speaking-now read-out of the real module", () => {
  it("reports the route the speak path remembered", async () => {
    const { speakingNowWith, rememberSpeechRoute } =
      await import("../../src/lib/friday/voice-library");
    rememberSpeechRoute({
      engine: "edge-tts",
      voiceId: "hi-IN-SwaraNeural",
      lang: "hi-IN",
      cloud: true,
      note: "",
    });
    const now = speakingNowWith();
    expect(now).toMatchObject({ engine: "edge", where: "an online service", language: "hi" });
    expect(now.line).toMatch(/Speaking now with edge/);
  });
});

describe("the raw-sample path carries the identity too", () => {
  type PcmWin = Win & { AudioContext?: unknown };
  const w = globalThis as unknown as { window?: PcmWin | undefined; Audio?: unknown };
  const before = { window: w.window, Audio: w.Audio };

  class FakeSource {
    onended: (() => void) | null = null;
    connect() {}
    start() {}
    stop() {}
  }
  class FakeContext {
    currentTime = 0;
    sampleRate = 48_000;
    state = "running";
    destination = {};
    createBuffer() {
      return { copyToChannel: () => {} };
    }
    createBufferSource() {
      return new FakeSource();
    }
    resume() {
      return Promise.resolve();
    }
  }

  afterEach(async () => {
    const lib = await import("../../src/lib/friday/voice-library");
    lib.stopSpeaking();
    lib.resetPcmPlayback();
    w.window = before.window;
    w.Audio = before.Audio;
    resetIdentitySession();
  });

  it("sends the pitch offset, the trim and the finishing request, and the mood's recipe", async () => {
    const lib = await import("../../src/lib/friday/voice-library");
    lib.resetPrefetchedSpeech();
    lib.resetPcmPlayback();
    resetIdentitySession();
    saveIdentityPatch({ voiceMood: "cheerful", loudnessTrimDb: -1.5 }, nothingStored);
    const { preferences, DEFAULT_PREFERENCES } = await import("../../src/lib/friday/preferences");
    preferences.update({
      voice: {
        ...DEFAULT_PREFERENCES.voice,
        pcmPlayback: true,
        voiceMood: "cheerful",
        loudnessTrimDb: -1.5,
      },
    });
    const asked: Array<Record<string, unknown>> = [];
    w.window = {
      AudioContext: FakeContext,
      friday: {
        speakNeural: async () => ({ ok: false }),
        speakNeuralPcm: async (req: Record<string, unknown>) => {
          asked.push(req);
          return {
            ok: true,
            engine: "supertonic-3",
            voice: "friday-bright",
            sampleRate: 44_100,
            pcm: new Uint8Array(new Int16Array(441).fill(3000).buffer),
          };
        },
      },
    };
    await lib.speakText("The report is ready now.", { ...tuning, pitch: 1.0595 });
    preferences.update({ voice: { ...DEFAULT_PREFERENCES.voice } });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ style: "friday-bright", gainDb: -1.5, finish: true });
    // One semitone from the pitch setting plus the bright mood's half semitone.
    expect(asked[0]?.["pitchSt"]).toBeCloseTo(1.5, 1);
    // FRIDAY Voice multiplies its recipe's own speed, so the owner's pace goes through unchanged for a recipe mood.
    expect(Number(asked[0]?.["rate"])).toBeCloseTo(1, 1);
  });
});
