import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultFridayVoiceProfile,
  PROFILE_ENGINES,
  profileCredits,
} from "../../src/lib/friday/voice-engine/friday-voice-profile";
import {
  DEFAULT_IDENTITY_SETTINGS,
  identityFor,
  identityVersionOf,
  cleanMood,
  MOODS,
  moodOf,
  paceFor,
  pitchWithExpression,
  prepareTextForEngine,
  RECIPE_SPEED_SCALE,
  VOICE_MOODS,
  type IdentityEngine,
  type IdentitySettings,
} from "../../src/lib/friday/voice-engine/identity-for";
import {
  IDENTITY_PREF_DEFAULTS,
  IDENTITY_PREF_KEYS,
  resetIdentitySession,
  saveIdentityPatch,
  sanitizeEngineVoices,
  sanitizeLoudnessTrim,
  sanitizeSpeakingPick,
  withEngineVoice,
  identitySettingsFromPrefs,
} from "../../src/lib/friday/voice-engine/voice-identity-store";
import {
  decodeWav16,
  finishWavBase64,
  pcm16ToWavBase64,
} from "../../src/lib/friday/voice-engine/pcm-clip-player";
import {
  finishSamples,
  measureLoudness,
  softLimit,
  FINISH_TARGET_LUFS,
} from "../../src/lib/friday/voice-engine/voice-finish";
import {
  resolveSpeakingPick,
  speakingEngineRows,
  visibleSpeakingRows,
  type EngineFacts,
} from "../../src/lib/friday/voice-engine/speaking-engines";
import { speakingNow, engineOfRoute } from "../../src/lib/friday/voice-engine/speaking-now";
import { ReplyEngineLock, retryOnce } from "../../src/lib/friday/voice-engine/reply-engine";
import {
  rememberCloudIdentity,
  sarvamLoudnessOf,
  sarvamPitchOf,
  speakWithCloud,
  listCloudVoices,
} from "../../src/lib/friday/voice-engine/voice-cloud-client";
import {
  DEFAULT_VOICE_CLOUD_PREFS,
  sanitizeCloudPrefs,
} from "../../src/lib/friday/voice-engine/voice-cloud-settings";
import { UsageLedger } from "../../src/lib/friday/voice-engine/voice-provider-router";
import {
  SPEAKING_ENGINE_IDS,
  SPEAKING_LADDER,
  preferredEnginesFor,
} from "../../src/lib/friday/tts-ladder";

const ENGINES: IdentityEngine[] = [...SPEAKING_ENGINE_IDS];
const settings = (over: Partial<IdentitySettings> = {}): IdentitySettings => ({
  ...DEFAULT_IDENTITY_SETTINGS,
  ...over,
});

describe("the ladder and the profile say the same thing", () => {
  it("lists every engine once, FRIDAY Voice first, and the profile orders follow the ladder", () => {
    expect(new Set(SPEAKING_ENGINE_IDS).size).toBe(SPEAKING_ENGINE_IDS.length);
    expect(SPEAKING_LADDER[0]?.id).toBe("supertonic");
    const profile = defaultFridayVoiceProfile();
    expect(profile.languages.find((l) => l.code === "en")?.preferredEngines).toEqual(
      preferredEnginesFor("en"),
    );
    expect(preferredEnginesFor("hi")).not.toContain("kokoro");
    expect(preferredEnginesFor("hi", { hindiLight: true })[0]).toBe("hindi-light");
    // A keyed online voice is the owner's pick, never a default rung.
    for (const lang of ["hi", "en"] as const) {
      expect(preferredEnginesFor(lang)).not.toContain("sarvam");
      expect(preferredEnginesFor(lang)).not.toContain("azure-speech");
    }
  });

  it("PROFILE_ENGINES describes every engine, and only what the code honours for pitch", () => {
    expect(Object.keys(PROFILE_ENGINES).sort()).toEqual([...SPEAKING_ENGINE_IDS].sort());
    expect(PROFILE_ENGINES.supertonic.pitch).toBe(true);
    expect(PROFILE_ENGINES.kokoro.pitch).toBe(false);
    expect(PROFILE_ENGINES["hindi-light"].pitch).toBe(false);
    for (const caps of Object.values(PROFILE_ENGINES)) {
      expect(caps.pitchRangeSt).toBeLessThanOrEqual(2);
    }
  });

  it("credits every engine without inventing a licence", () => {
    const profile = {
      ...defaultFridayVoiceProfile(),
      modelRefs: ENGINES.filter(
        (e): e is Exclude<IdentityEngine, "realtime"> => e !== "realtime",
      ).map((engine) => ({ engine, modelId: PROFILE_ENGINES[engine].modelId, voiceStyle: "" })),
    };
    const credits = profileCredits(profile, () => undefined);
    expect(credits).toHaveLength(SPEAKING_ENGINE_IDS.length);
    expect(credits.find((c) => c.engine === "sarvam")?.licence).toMatch(/provider/);
  });
});

describe("identityFor", () => {
  it("gives every engine and language a complete identity", () => {
    for (const engine of ENGINES) {
      for (const language of ["hi", "en"] as const) {
        const id = identityFor(engine, language, settings());
        expect(id.engine).toBe(engine);
        expect(id.rate).toBeGreaterThan(0.4);
        expect(id.rate).toBeLessThan(2.1);
        expect(Math.abs(id.pitchSt)).toBeLessThanOrEqual(2);
        expect(Number.isInteger(id.version)).toBe(true);
      }
    }
  });

  it("names a female Indian default voice per engine and language, and the owner's map wins", () => {
    expect(identityFor("edge", "hi", settings()).voiceId).toBe("hi-IN-SwaraNeural");
    expect(identityFor("edge", "en", settings()).voiceId).toBe("en-IN-NeerjaNeural");
    expect(identityFor("azure-speech", "hi", settings()).voiceId).toBe("hi-IN-SwaraNeural");
    expect(identityFor("kokoro", "hi", settings()).voiceId).toBe("hf_alpha");
    expect(identityFor("kokoro", "en", settings()).voiceId).toBe("af_heart");
    const own = settings({ engineVoices: { edge: { hi: "hi-IN-MadhurNeural" } } });
    expect(identityFor("edge", "hi", own).voiceId).toBe("hi-IN-MadhurNeural");
    expect(identityFor("edge", "en", own).voiceId).toBe("en-IN-NeerjaNeural");
    // An existing owner pick (Settings > Voice) still counts when the map has none.
    expect(identityFor("edge", "hi", settings({ hindiVoice: "hi-IN-SwaraNeural" })).voiceId).toBe(
      "hi-IN-SwaraNeural",
    );
    // A wrong-language Neural pick is not used.
    expect(identityFor("edge", "hi", settings({ hindiVoice: "en-IN-NeerjaNeural" })).voiceId).toBe(
      "hi-IN-SwaraNeural",
    );
  });

  it("bounds the pitch to two semitones everywhere and leaves it out where the engine cannot take it", () => {
    for (const engine of ENGINES) {
      const id = identityFor(engine, "en", settings({ pitchSt: 4 }));
      expect(Math.abs(id.pitchSt)).toBeLessThanOrEqual(2);
      expect(
        id.pitchSt === 0 ? !PROFILE_ENGINES[engine as keyof typeof PROFILE_ENGINES]?.pitch : true,
      ).toBe(true);
    }
    expect(identityFor("kokoro", "en", settings({ pitchSt: 1 })).notes.join(" ")).toMatch(
      /cannot change pitch/,
    );
    expect(identityFor("hindi-light", "hi", settings({ pitchSt: 1 })).pitchSt).toBe(0);
    expect(identityFor("supertonic", "en", settings({ pitchSt: 1 })).pitchSt).toBe(1.0);
    expect(identityFor("sapi", "en", settings({ pitchSt: -9 })).pitchSt).toBe(-2);
  });

  it("one mood picks the recipe and one pace for every engine", () => {
    for (const mood of VOICE_MOODS) {
      const efforts = ENGINES.filter((e) => e !== "realtime").map(
        (engine) => identityFor(engine, "en", settings({ voiceMood: mood, rate: 1 })).effectivePace,
      );
      // Every engine speaks at the same words per second for one setting (the mood's target).
      for (const pace of efforts) expect(pace).toBeCloseTo(MOODS[mood].pace, 2);
    }
    expect(identityFor("supertonic", "en", settings({ voiceMood: "cheerful" })).style).toBe(
      "friday-bright",
    );
    expect(identityFor("supertonic", "en", settings({ voiceMood: "calm" })).style).toBe(
      "friday-calm",
    );
    expect(identityFor("supertonic", "en", settings()).style).toBe("friday");
  });

  it("a mood saved under its former name keeps its sound, and Auto takes the mood of the turn", () => {
    expect(cleanMood("warm")).toBe("gentle");
    expect(cleanMood("bright")).toBe("cheerful");
    expect(cleanMood("angry")).toBe("");
    const auto = settings({ autoMood: "cheerful" });
    expect(identityFor("supertonic", "en", auto).mood).toBe("cheerful");
    // his own pick wins over the turn, and a bundled voice he chose is not re-coloured by it
    expect(moodOf({ ...auto, voiceMood: "calm" })).toBe("calm");
    expect(moodOf({ ...auto, localVoiceStyle: "F3" })).toBe("natural");
    // the moods that only change the words leave the voice untouched: no stretch and no pitch step
    for (const mood of ["playful", "natural"] as const)
      expect(MOODS[mood]).toMatchObject({ pace: 1, pitchSt: 0 });
  });

  it("the owner's pace scales every engine the same way", () => {
    for (const rate of [0.8, 1, 1.25]) {
      const paces = ENGINES.filter((e) => e !== "realtime").map(
        (engine) => identityFor(engine, "en", settings({ rate })).effectivePace,
      );
      for (const pace of paces) expect(pace).toBeCloseTo(paces[0] ?? 0, 2);
    }
    expect(paceFor("supertonic", 1, "natural", "friday")).toBeCloseTo(1 / 0.97, 2);
  });

  it("the recipe speeds mirror the kernel's recipe file", () => {
    const file = JSON.parse(
      fs.readFileSync(
        path.resolve(import.meta.dirname, "../../kernel/friday_voice_recipes.json"),
        "utf8",
      ),
    ) as { recipes: Record<string, { speed_scale: number }> };
    for (const [name, scale] of Object.entries(RECIPE_SPEED_SCALE)) {
      expect(file.recipes[name]?.speed_scale).toBe(scale);
    }
    // The two moods with a recipe of their own ask for that recipe's own pace, so FRIDAY Voice is sent the owner's pace unchanged.
    for (const mood of ["cheerful", "calm"] as const) {
      expect(MOODS[mood].pace).toBe(RECIPE_SPEED_SCALE[MOODS[mood].recipe]);
    }
  });

  it("a bundled preset is not slowed by a recipe pace", () => {
    const id = identityFor("supertonic", "en", settings({ localVoiceStyle: "F3" }));
    expect(id.style).toBe("F3");
    expect(id.mood).toBe("natural");
    expect(id.rate).toBe(1);
  });

  it("the version moves with every setting that changes a sound, and with nothing else", () => {
    const base = identityVersionOf(settings());
    expect(identityVersionOf(settings({ rate: 1.4 }))).toBe(base);
    expect(identityVersionOf(settings({ voiceMood: "calm" }))).not.toBe(base);
    expect(identityVersionOf(settings({ loudnessTrimDb: 2 }))).not.toBe(base);
    expect(identityVersionOf(settings({ pitchSt: 1 }))).not.toBe(base);
    expect(
      identityVersionOf(settings({ engineVoices: { edge: { hi: "hi-IN-MadhurNeural" } } })),
    ).not.toBe(base);
    expect(
      identityVersionOf(settings({ engineVoices: { edge: { hi: "hi-IN-MadhurNeural" } } })),
    ).toBe(identityVersionOf(settings({ engineVoices: { edge: { hi: "hi-IN-MadhurNeural" } } })));
  });

  it("finishing is named per engine: kernel, renderer, engine volume or none", () => {
    expect(identityFor("supertonic", "en", settings()).finish.kind).toBe("kernel");
    expect(identityFor("kokoro", "en", settings()).finish.kind).toBe("kernel");
    expect(identityFor("sarvam", "en", settings()).finish.kind).toBe("renderer");
    expect(identityFor("sapi", "en", settings()).finish.kind).toBe("renderer");
    expect(identityFor("edge", "en", settings({ loudnessTrimDb: 3 })).finish).toMatchObject({
      kind: "engine-volume",
      trimDb: 3,
    });
    expect(identityFor("browser", "en", settings()).finish.kind).toBe("none");
    expect(identityFor("supertonic", "en", settings({ loudnessTrimDb: 99 })).gainDb).toBe(6);
  });

  it("adds a clause's own expression to the pitch only inside the engine's bound", () => {
    const edge = identityFor("edge", "en", settings({ pitchSt: 1.5 }));
    expect(pitchWithExpression(edge, 2 ** (1 / 12))).toBe(2);
    expect(pitchWithExpression(edge, 1)).toBe(1.5);
    const own = identityFor("supertonic", "en", settings({ pitchSt: 1 }));
    expect(pitchWithExpression(own, 2 ** (1 / 12))).toBe(1);
    expect(pitchWithExpression(identityFor("kokoro", "en", settings()), 1.3)).toBe(0);
  });

  it("makes no claim to be a person and names no real person's voice", () => {
    const all = JSON.stringify(
      ENGINES.map((engine) => identityFor(engine, "en", settings({ pitchSt: 3 }))),
    );
    expect(all).not.toMatch(/\bhuman\b|\bperson\b|clone|sounds like/i);
  });
});

describe("delivery tags per engine", () => {
  // One tag per sentence is all FRIDAY Voice reads (see `keepForSpeech`).
  const line = "Done [warm]. Ready [pause:300] now. Go [pause:900] on.";
  it("FRIDAY Voice keeps the tags it reads", () => {
    expect(prepareTextForEngine(line, "supertonic")).toContain("[pause:300]");
  });
  it("the keyed and system voices keep only the pauses, for a break or silence", () => {
    for (const engine of ["sapi", "sarvam", "azure-speech"] as const) {
      const out = prepareTextForEngine(line, engine);
      expect(out).toContain("[pause:300]");
      expect(out).not.toMatch(/\[warm\]/);
    }
  });
  it("the other voices get punctuation, and no tag is left to be read aloud", () => {
    for (const engine of ["edge", "browser", "kokoro", "hindi-light"] as const) {
      const out = prepareTextForEngine(line, engine);
      expect(out).not.toMatch(/\[|\]|warm|pause/);
      expect(out).toMatch(/Ready, now\. Go\. on\./);
    }
  });
  it("a pause beside punctuation does not double it, and an ellipsis stays", () => {
    expect(prepareTextForEngine("Well. [pause:300] Next", "edge")).toBe("Well. Next");
    expect(prepareTextForEngine("Wait... [pause:300] ok", "edge")).toBe("Wait... ok");
  });
  it("text that is not FRIDAY's own words loses every tag", () => {
    expect(prepareTextForEngine("a [pause:300] b [warm]", "supertonic", { trusted: false })).toBe(
      "a b",
    );
  });
});

describe("the identity settings and where they are kept", () => {
  it("declares the four keys and their defaults for the Settings page", () => {
    expect(IDENTITY_PREF_KEYS).toEqual({
      engineVoices: "engineVoices",
      voiceMood: "voiceMood",
      loudnessTrimDb: "loudnessTrimDb",
      speakingEngine: "speakingEngine",
    });
    expect(IDENTITY_PREF_DEFAULTS).toEqual({
      engineVoices: {},
      voiceMood: "",
      loudnessTrimDb: 0,
      speakingEngine: "auto",
    });
  });

  it("cleans any stored shape", () => {
    expect(
      sanitizeEngineVoices({
        edge: { hi: " hi-IN-SwaraNeural ", en: "<script>", fr: "x" },
        bogus: { hi: "a" },
        sapi: "no",
      }),
    ).toEqual({ edge: { hi: "hi-IN-SwaraNeural", en: "script" } });
    expect(sanitizeLoudnessTrim("9")).toBe(6);
    expect(sanitizeLoudnessTrim(Number.NaN)).toBe(0);
    expect(sanitizeSpeakingPick("kokoro")).toBe("kokoro");
    expect(sanitizeSpeakingPick("nonsense")).toBe("auto");
    expect(withEngineVoice({}, "edge", "hi", "hi-IN-SwaraNeural")).toEqual({
      edge: { hi: "hi-IN-SwaraNeural" },
    });
    expect(withEngineVoice({ edge: { hi: "a" } }, "edge", "hi", "")).toEqual({});
  });

  it("says honestly whether a save will survive a restart", () => {
    resetIdentitySession();
    const dropping = { write: () => undefined, read: () => ({}) };
    const dropped = saveIdentityPatch({ voiceMood: "calm" }, dropping);
    expect(dropped).toMatchObject({ applied: true, persisted: false });
    expect(dropped.note).toMatch(/this session/);
    // The session value is in effect meanwhile.
    expect(identitySettingsFromPrefs({}).voiceMood).toBe("calm");
    resetIdentitySession();
    const kept: Record<string, unknown> = {};
    const keeping = {
      write: (patch: Record<string, unknown>) => Object.assign(kept, patch),
      read: () => kept,
    };
    expect(saveIdentityPatch({ loudnessTrimDb: 2 }, keeping)).toMatchObject({
      persisted: true,
      note: "",
    });
    // A key the store does not keep falls to this session's value; a stored one wins.
    expect(identitySettingsFromPrefs({}).loudnessTrimDb).toBe(2);
    expect(identitySettingsFromPrefs({ loudnessTrimDb: -1 }).loudnessTrimDb).toBe(-1);
    resetIdentitySession();
  });
});

describe("the shared finishing step (renderer side)", () => {
  const tone = (amp: number, seconds = 1, rate = 24000) => {
    const out = new Int16Array(Math.round(seconds * rate));
    for (let i = 0; i < out.length; i += 1)
      out[i] = Math.round(amp * 32767 * Math.sin((2 * Math.PI * 300 * i) / rate));
    return out;
  };

  it("moves quiet and loud clips to the same level", () => {
    const quiet = finishSamples(tone(0.05), 24000);
    const loud = finishSamples(tone(0.3), 24000);
    expect(quiet.applied && loud.applied).toBe(true);
    const a = measureLoudness(quiet.samples, 24000) ?? -99;
    const b = measureLoudness(loud.samples, 24000) ?? -99;
    expect(Math.abs(a - b)).toBeLessThan(1.5);
    expect(Math.abs(a - FINISH_TARGET_LUFS)).toBeLessThan(2);
  });

  it("applies the owner's trim, bounded", () => {
    const base = measureLoudness(finishSamples(tone(0.1), 24000).samples, 24000) ?? 0;
    const louder =
      measureLoudness(finishSamples(tone(0.1), 24000, { trimDb: 3 }).samples, 24000) ?? 0;
    expect(louder - base).toBeGreaterThan(2);
    const wild = finishSamples(tone(0.1), 24000, { trimDb: 90 });
    const capped = finishSamples(tone(0.1), 24000, { trimDb: 6 });
    expect(wild.gainDb).toBe(capped.gainDb);
  });

  it("leaves silence, hiss and a too-short clip alone, and never throws", () => {
    expect(finishSamples(new Int16Array(24000), 24000)).toMatchObject({
      applied: false,
      reason: "silence",
    });
    expect(finishSamples(tone(0.1, 0.05), 24000).applied).toBe(false);
    expect(finishSamples(new Int16Array(0), 24000).applied).toBe(false);
    expect(finishSamples(tone(0.1), 0).applied).toBe(false);
  });

  it("never lets a peak past the ceiling", () => {
    expect(Math.abs(softLimit(1.5))).toBeLessThanOrEqual(0.84);
    expect(softLimit(0.2)).toBe(0.2);
    expect(softLimit(-1.5)).toBeGreaterThanOrEqual(-0.84);
    const out = finishSamples(tone(0.95), 24000, { trimDb: 6 }).samples;
    expect(Math.max(...out.map((v) => Math.abs(v)))).toBeLessThanOrEqual(Math.round(0.84 * 32768));
  });

  it("finishes a WAV and returns anything it cannot read unchanged", () => {
    const wav = pcm16ToWavBase64(tone(0.05), 24000);
    const done = finishWavBase64(wav, {});
    expect(done.applied).toBe(true);
    expect(decodeWav16(done.audioBase64)?.rate).toBe(24000);
    const mp3 = btoa("ID3-not-a-wav-file-at-all-just-bytes-of-an-mp3-stream-xxxxxxxxxxxxxxxx");
    expect(finishWavBase64(mp3, {})).toMatchObject({ applied: false, audioBase64: mp3 });
    expect(decodeWav16("%%%")).toBeNull();
  });
});

describe("the manual engine picker", () => {
  const facts = (over: Partial<EngineFacts> = {}): EngineFacts => ({
    desktop: true,
    online: true,
    privacyMode: false,
    mode: "auto",
    billingAllowsPaid: false,
    localReady: true,
    kokoroReady: true,
    hindiLightReady: true,
    systemVoices: 3,
    browserSpeech: true,
    keys: { sarvam: true, "azure-speech": true },
    cloud: { cloudEnabled: true, allowedProviders: ["sarvam", "azure-speech"] },
    ...over,
  });
  const row = (rows: ReturnType<typeof speakingEngineRows>, id: string) =>
    rows.find((r) => r.id === id)!;

  it("lists every engine with a cost class and where the text goes", () => {
    const rows = speakingEngineRows(facts({ billingAllowsPaid: true }));
    expect(rows.map((r) => r.id)).toEqual([...SPEAKING_ENGINE_IDS]);
    expect(row(rows, "supertonic")).toMatchObject({
      available: true,
      privacy: "on-device",
      costClass: "free-local",
    });
    expect(row(rows, "edge")).toMatchObject({
      available: true,
      privacy: "cloud",
      costClass: "free-online",
    });
    expect(row(rows, "sarvam").costClass).toBe("keyed");
    expect(row(rows, "sarvam").writes).toEqual({
      speakingEngine: "sarvam",
      cloudSpeakWith: "sarvam",
    });
    expect(row(rows, "sapi").costClass).toBe("system");
  });

  it("gives the plain reason an engine cannot speak, and never invents readiness", () => {
    const rows = speakingEngineRows(
      facts({
        localReady: false,
        kokoroReady: false,
        hindiLightReady: false,
        systemVoices: 0,
        browserSpeech: false,
      }),
    );
    for (const id of ["supertonic", "kokoro", "hindi-light", "sapi", "browser"]) {
      expect(row(rows, id).available).toBe(false);
      expect(row(rows, id).reason).not.toBe("");
    }
    // Not checked yet (null) is not a refusal.
    expect(row(speakingEngineRows(facts({ localReady: null })), "supertonic").available).toBe(true);
  });

  it("refuses online voices exactly where the main process does", () => {
    for (const over of [
      { privacyMode: true },
      { mode: "local" },
      { online: false },
      { desktop: false },
    ]) {
      const rows = speakingEngineRows(facts(over));
      for (const id of ["edge", "sarvam", "azure-speech"])
        expect(row(rows, id).available).toBe(false);
      expect(row(rows, "supertonic").available).toBe(true);
    }
    const noKey = speakingEngineRows(facts({ keys: {} }));
    expect(row(noKey, "sarvam").reason).toMatch(/key/);
    expect(row(noKey, "edge").available).toBe(true);
  });

  it("hides a paid or unknown-cost voice until paid access is on", () => {
    const closed = speakingEngineRows(facts({ billingAllowsPaid: false }));
    const hidden = closed.filter((r) => r.hidden).map((r) => r.id);
    expect(hidden).toContain("sarvam");
    expect(visibleSpeakingRows(closed).map((r) => r.id)).not.toContain("sarvam");
    expect(visibleSpeakingRows(closed).map((r) => r.id)).toContain("supertonic");
    const open = speakingEngineRows(facts({ billingAllowsPaid: true }));
    expect(open.some((r) => r.hidden)).toBe(false);
  });

  it("turns a pick into what the speak path does", () => {
    const ok = { privacyMode: false, mode: "auto" };
    expect(resolveSpeakingPick("auto", ok)).toBeNull();
    expect(resolveSpeakingPick("supertonic", ok)).toMatchObject({ cloud: false, neural: true });
    expect(resolveSpeakingPick("kokoro", ok)).toMatchObject({ engine: "kokoro", cloud: false });
    expect(resolveSpeakingPick("hindi-light", ok)).toMatchObject({ engine: "hindi-light" });
    expect(resolveSpeakingPick("sapi", ok)).toMatchObject({ forceSystem: true, cloud: false });
    expect(resolveSpeakingPick("browser", ok)).toMatchObject({ neural: false });
    expect(resolveSpeakingPick("edge", ok)).toMatchObject({ edgeFirst: true, cloud: true });
    for (const closed of [
      { privacyMode: true, mode: "auto" },
      { privacyMode: false, mode: "local" },
    ]) {
      const plan = resolveSpeakingPick("edge", closed);
      expect(plan).toMatchObject({ cloud: false, edgeFirst: false });
      expect(plan?.note).toMatch(/PC/);
      expect(resolveSpeakingPick("sarvam", closed)).toMatchObject({ cloud: false });
    }
  });
});

describe("one engine per reply", () => {
  it("keeps the first engine first and says once when another takes over", () => {
    const lock = new ReplyEngineLock();
    expect(lock.order(["cloud-clip", "supertonic"])).toEqual(["cloud-clip", "supertonic"]);
    lock.settle("cloud-clip");
    expect(lock.takeoverNote()).toBe("");
    lock.settle("supertonic");
    expect(lock.order(["cloud-clip", "supertonic"])).toEqual(["supertonic", "cloud-clip"]);
    const note = lock.takeoverNote();
    expect(note).toMatch(/cloud-clip could not speak a clause, so supertonic spoke the rest/);
    expect(lock.takeoverNote()).toBe("");
  });

  it("asks the same engine once more before giving up, and never after a stop", async () => {
    let calls = 0;
    const flaky = async () => (++calls === 2 ? "clip" : null);
    expect(await retryOnce(flaky)).toBe("clip");
    expect(calls).toBe(2);
    calls = 0;
    const dead = async () => (calls++, null);
    expect(await retryOnce(dead)).toBeNull();
    expect(calls).toBe(2);
    calls = 0;
    expect(await retryOnce(dead, () => true)).toBeNull();
    expect(calls).toBe(1);
    calls = 0;
    expect(await retryOnce(async () => (calls++, "ok"))).toBe("ok");
    expect(calls).toBe(1);
  });
});

describe("speaking now with", () => {
  it("names the engine that really spoke, where the text went, and why it was not the first choice", () => {
    expect(engineOfRoute({ engine: "edge-tts", cloud: true })).toBe("edge");
    expect(engineOfRoute({ engine: "speechSynthesis", cloud: false })).toBe("browser");
    expect(engineOfRoute({ engine: "supertonic-3", cloud: false })).toBe("supertonic");
    expect(engineOfRoute({ engine: "mystery", cloud: false })).toBeNull();
    const now = speakingNow(
      {
        engine: "supertonic-3",
        voiceId: "friday",
        lang: "hi-IN",
        cloud: false,
        note: "The online voice was refused.",
      },
      settings(),
    );
    expect(now).toMatchObject({ engine: "supertonic", language: "hi", where: "this PC" });
    expect(now.line).toMatch(/Speaking now with supertonic \(friday\), Hindi, from this PC/);
    expect(now.note).toMatch(/refused/);
    expect(speakingNow(null, settings()).line).toMatch(/Nothing has been spoken/);
  });
});

describe("keyed cloud speech carries the identity", () => {
  const prefs = sanitizeCloudPrefs({
    ...DEFAULT_VOICE_CLOUD_PREFS,
    cloudEnabled: true,
    allowedProviders: ["sarvam", "azure-speech"],
    monthlyRequests: 100,
    dailyRequests: 100,
    monthlyAudioMinutes: 50,
    paidAllowed: true,
    paidApproved: true,
    spendLimitUsd: 5,
    azureRegion: "centralindia",
  });
  const base = {
    billingAllowsPaid: true,
    text: "नमस्ते",
    language: "hi-IN",
    prefs,
    keys: { sarvam: true, "azure-speech": true },
    privacyMode: false,
    online: true,
  };
  const wav = pcm16ToWavBase64(
    Int16Array.from({ length: 24000 }, (_v, i) => Math.round(1500 * Math.sin(i / 7))),
    24000,
  );

  it("maps semitones and dB to Sarvam's own controls inside its range", () => {
    expect(sarvamPitchOf(2)).toBe(0.5);
    expect(sarvamPitchOf(9)).toBe(0.5);
    expect(sarvamPitchOf(-1)).toBe(-0.25);
    expect(sarvamLoudnessOf(0)).toBe(1);
    expect(sarvamLoudnessOf(60)).toBe(2.5);
    expect(sarvamLoudnessOf(-60)).toBe(0.1);
  });

  it("sends Azure the voice, pitch, style and pace, and Sarvam its pitch and loudness", async () => {
    const seen: Array<[string, Record<string, unknown>]> = [];
    const speak = async (provider: string, request: unknown) => (
      seen.push([provider, request as Record<string, unknown>]),
      { ok: true, audioBase64: wav, mime: "audio/wav" }
    );
    const out = await speakWithCloud(
      "azure-speech",
      {
        ...base,
        pace: 0.97,
        identity: {
          voice: "hi-IN-SwaraNeural",
          pitchSt: 0.5,
          speakingStyle: "cheerful",
          trimDb: 0,
        },
      },
      { ledger: new UsageLedger(), speak: speak as never },
    );
    expect(out.ok).toBe(true);
    expect(seen[0]?.[1]).toMatchObject({
      voice: "hi-IN-SwaraNeural",
      pitchSt: 0.5,
      style: "cheerful",
      pace: 0.97,
    });
    await speakWithCloud(
      "sarvam",
      { ...base, pace: 1, identity: { pitchSt: 1, trimDb: 3 } },
      { ledger: new UsageLedger(), speak: speak as never },
    );
    expect(seen[1]?.[1]).toMatchObject({ pitch: 0.25 });
    expect(seen[1]?.[1]["loudness"]).toBeCloseTo(1.41, 2);
    // No clone or reference input ever leaves the renderer.
    expect(JSON.stringify(seen)).not.toMatch(/clone|reference/i);
  });

  it("files the identity for a caller that passes only text and pace, and uses it once", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const speak = async (_p: string, request: unknown) => (
      seen.push(request as Record<string, unknown>),
      { ok: true, audioBase64: wav, mime: "audio/wav" }
    );
    rememberCloudIdentity("azure-speech", base.text, {
      voice: "en-IN-NeerjaNeural",
      pitchSt: -0.5,
    });
    await speakWithCloud("azure-speech", base, {
      ledger: new UsageLedger(),
      speak: speak as never,
    });
    await speakWithCloud("azure-speech", base, {
      ledger: new UsageLedger(),
      speak: speak as never,
    });
    expect(seen[0]).toMatchObject({ voice: "en-IN-NeerjaNeural", pitchSt: -0.5 });
    expect(seen[1]).not.toHaveProperty("voice");
  });

  it("finishes a WAV the provider returns and leaves a stream or mp3 alone", async () => {
    const speak = async () => ({ ok: true, audioBase64: wav, mime: "audio/wav" });
    const done = await speakWithCloud(
      "azure-speech",
      { ...base, identity: { voice: "hi-IN-SwaraNeural", targetLufs: -19 } },
      { ledger: new UsageLedger(), speak },
    );
    expect(done.ok && done.finish?.applied).toBe(true);
    const mp3 = await speakWithCloud(
      "azure-speech",
      { ...base, identity: { voice: "hi-IN-SwaraNeural" } },
      {
        ledger: new UsageLedger(),
        speak: async () => ({ ok: true, audioBase64: "QUJD", mime: "audio/mpeg" }),
      },
    );
    expect(mp3.ok && mp3.finish).toBeUndefined();
  });

  it("lists provider voices through the bridge, and says so when there is no bridge", async () => {
    const none = await listCloudVoices("azure-speech", {});
    expect(none).toMatchObject({ ok: false });
    const some = await listCloudVoices("azure-speech", {
      list: async () => ({
        ok: true,
        source: "provider-list",
        voices: [
          { id: "hi-IN-SwaraNeural", label: "Swara", locale: "hi-IN", styles: ["cheerful", 3] },
          { nope: 1 },
        ],
      }),
    });
    expect(some).toMatchObject({ ok: true, source: "provider-list" });
    expect(some.ok && some.voices).toEqual([
      { id: "hi-IN-SwaraNeural", label: "Swara", language: "", gender: "", styles: ["cheerful"] },
    ]);
    expect(
      await listCloudVoices("sarvam", { list: async () => ({ ok: false, error: "no key" }) }),
    ).toEqual({ ok: false, error: "no key" });
  });
});
