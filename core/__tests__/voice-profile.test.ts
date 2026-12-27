import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL_PROMPTS,
  GOOD_WAKE_TAKES,
  MIN_SPEECH_CLIPS,
  SPEECH_PROMPTS,
  WAKE_PROMPTS,
  enrollProgress,
  GUIDE_PROMPTS,
  nextGuidePrompt,
  ownerOnlyState,
  parseSpeakerBar,
  parseVocabulary,
  promptText,
  scoreUtterance,
  profileVerdict,
  speakerInput,
  speakerVerdict,
  strangerReplyDue,
  testVerdictLine,
  unsureVoiceLine,
  voiceTurnGate,
  type VoiceSettingsView,
} from "../../src/lib/friday/voice-profile";
import { speakerDecision } from "../../src/lib/friday/voice-session";
import type { VoiceEnrollStatus, VoiceMatchResult } from "../../src/lib/friday/desktop";
import { voiceSettingsSource } from "./helpers/voice-settings-source";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

const settings = (over: Partial<VoiceSettingsView> = {}): VoiceSettingsView => ({
  recogniseMyVoice: true,
  ownerVoiceOnly: false,
  personalWake: true,
  bar: "normal",
  ...over,
});

const voice = (
  similarity: number | null,
  wake?: Partial<NonNullable<VoiceMatchResult["wake"]>>,
): VoiceMatchResult => ({
  ok: true,
  enrolled: true,
  speaker: { enrolled: true, similarity, match: (similarity ?? 0) >= 0.75, reason: "x" },
  wake: { ready: true, matched: false, reason: "x", ...(wake ?? {}) },
});

/** An answer of the neural check (cosines, with his own calibrated line). */
const neural = (
  similarity: number | null,
  over: Partial<NonNullable<VoiceMatchResult["speaker"]>> = {},
): VoiceMatchResult => ({
  ok: true,
  enrolled: true,
  speaker: {
    enrolled: true,
    engine: "neural",
    similarity,
    match: false,
    reason: "x",
    verdict: "unsure",
    ownAt: 0.45,
    otherBelow: 0.3,
    voicedMs: 2400,
    ...over,
  },
  wake: { ready: true, matched: false, reason: "x" },
});

describe("the guided prompts", () => {
  it("cover the wake word with varied takes and English, Hindi and Hinglish sentences", () => {
    expect(WAKE_PROMPTS).toHaveLength(GOOD_WAKE_TAKES);
    expect(new Set(WAKE_PROMPTS.map((p) => p.hint)).size).toBe(GOOD_WAKE_TAKES);
    expect(SPEECH_PROMPTS.length).toBeGreaterThanOrEqual(MIN_SPEECH_CLIPS);
    expect(new Set(SPEECH_PROMPTS.map((p) => p.language))).toEqual(
      new Set(["en", "hi", "hinglish"]),
    );
    expect(SPEECH_PROMPTS.some((p) => /[ऀ-ॿ]/.test(p.text))).toBe(true);
    expect(new Set(ALL_PROMPTS.map((p) => p.id)).size).toBe(ALL_PROMPTS.length);
    expect(ALL_PROMPTS.every((p) => /^[a-z0-9-]+$/.test(p.id))).toBe(true);
  });

  it("say the wake word the owner chose", () => {
    expect(promptText(WAKE_PROMPTS[0]!, "Jarvis")).toBe("Jarvis");
    expect(promptText(SPEECH_PROMPTS[0]!, "Jarvis")).toContain("Jarvis,");
    expect(promptText(WAKE_PROMPTS[0]!, "")).toBe("Friday");
  });
});

describe("the guided recording", () => {
  it("asks two lines of each way he talks, then five calls of her name, one at a time", () => {
    const speech = GUIDE_PROMPTS.filter((p) => p.kind === "speech");
    expect(GUIDE_PROMPTS.slice(0, 6)).toEqual(speech);
    for (const language of ["en", "hi", "hinglish"])
      expect(speech.filter((p) => p.language === language)).toHaveLength(2);
    expect(GUIDE_PROMPTS.filter((p) => p.kind === "wake")).toHaveLength(5);
    expect(speech.length).toBeGreaterThanOrEqual(MIN_SPEECH_CLIPS);
    const recorded = new Set<string>();
    for (const prompt of GUIDE_PROMPTS) {
      expect(nextGuidePrompt(recorded)?.id).toBe(prompt.id);
      recorded.add(prompt.id);
    }
    expect(nextGuidePrompt(recorded)).toBeNull();
  });

  it("says what was built, and what a test sentence showed, in plain words", () => {
    const speaker = { ready: true, reasons: [], clips: 8 };
    const summary = (over: object) =>
      ({ built: true, engine: "e", evidence: "v", speaker: { ...speaker, ...over } }) as never;
    expect(profileVerdict(summary({ check: "neural", quality: "strong" })).title).toBe("Strong");
    expect(profileVerdict(summary({ check: "neural", quality: "weak" })).title).toBe(
      "Needs more recordings",
    );
    expect(profileVerdict(summary({ check: "basic" }))).toMatchObject({
      title: "Basic check only",
      tone: "weak",
    });
    expect(profileVerdict(summary({ ready: false, reasons: ["need more"] })).line).toContain(
      "need more",
    );
    expect(profileVerdict(null).tone).toBe("none");
    expect(testVerdictLine("owner", false)).toBe("That is you.");
    expect(testVerdictLine("owner", true)).toContain("Strict");
    expect(testVerdictLine("other", true)).toContain("Not you");
    expect(testVerdictLine("herself", true)).toContain("FRIDAY's own voice");
  });
});

describe("how much is enough", () => {
  it("says what is still missing, in plain words", () => {
    expect(enrollProgress(undefined)).toMatchObject({ canBuild: false });
    const some = enrollProgress({
      total: 3,
      wakeTakes: 3,
      speechClips: 0,
      speechSeconds: 0,
      byPrompt: {},
    });
    expect(some.canBuild).toBe(false);
    expect(some.missing).toContain("6 more sentences");
    expect(some.missing).toContain("2 more takes");
    const enough = enrollProgress({
      total: 14,
      wakeTakes: 8,
      speechClips: 6,
      speechSeconds: 24,
      byPrompt: {},
    });
    expect(enough).toMatchObject({
      canBuild: true,
      wakeEnough: true,
      speechEnough: true,
      missing: "",
    });
    // sentences alone are worth building: the voiceprint needs no wake takes
    expect(
      enrollProgress({ total: 6, wakeTakes: 0, speechClips: 6, speechSeconds: 21, byPrompt: {} })
        .canBuild,
    ).toBe(true);
    expect(
      enrollProgress({ total: 6, wakeTakes: 0, speechClips: 6, speechSeconds: 10, byPrompt: {} })
        .missing,
    ).toContain("seconds");
  });
});

describe("is it the owner's voice", () => {
  it("is null only when no voice is saved, and unsure, never the owner, when it cannot be told", () => {
    expect(speakerVerdict(null)).toBeNull();
    expect(speakerVerdict({ ok: true, enrolled: false, speaker: null })).toBeNull();
    expect(speakerVerdict(voice(null))).toBe("unsure");
    expect(speakerVerdict(voice(0.9))).toBe("owner");
    expect(speakerVerdict(voice(0.7))).toBe("unsure");
    expect(speakerVerdict(voice(0.5))).toBe("other");
  });

  it("reads the neural check at the line calibrated for him, never at a fixed number", () => {
    expect(speakerVerdict(neural(0.46))).toBe("owner");
    expect(speakerVerdict(neural(0.46, { ownAt: 0.5 }))).toBe("unsure");
    expect(speakerVerdict(neural(0.36, { ownAt: 0.35 }))).toBe("owner");
    expect(speakerVerdict(neural(0.29))).toBe("other");
    // a short clip names a stranger only when it is clear (the kernel sends the lower line with it)
    expect(speakerVerdict(neural(0.25, { otherBelow: 0.22, voicedMs: 700 }))).toBe("unsure");
    // FRIDAY's own voice is never him, however alike the two sound
    expect(speakerVerdict(neural(0.8, { verdict: "herself" }))).toBe("herself");
  });

  it("the bar moves his line up or down, and a number of an older FRIDAY reads as Normal", () => {
    expect(speakerVerdict(neural(0.4), "relaxed")).toBe("owner");
    expect(speakerVerdict(neural(0.4), "normal")).toBe("unsure");
    expect(speakerVerdict(neural(0.5), "strict")).toBe("unsure");
    for (const old of [undefined, null, "0.75", "0.82", "banana", "5"])
      expect(parseSpeakerBar(old)).toBe("normal");
    expect(parseSpeakerBar("strict")).toBe("strict");
  });
});

describe("what Auto mode does with a scored utterance", () => {
  const base = { transcriptWake: false, isStop: false, words: 2 };

  it("changes nothing without a saved voice", () => {
    for (const s of [settings(), settings({ ownerVoiceOnly: true })]) {
      expect(voiceTurnGate({ voice: null, settings: s, ...base })).toMatchObject({
        ignore: false,
        personalWake: false,
      });
      expect(
        voiceTurnGate({ voice: { ok: true, enrolled: false }, settings: s, ...base }),
      ).toMatchObject({ ignore: false });
    }
  });

  it("ignores another voice only when asked, only when sure, and never a stop", () => {
    const stranger = voice(0.4);
    expect(voiceTurnGate({ voice: stranger, settings: settings(), ...base }).ignore).toBe(false);
    expect(
      voiceTurnGate({ voice: stranger, settings: settings({ ownerVoiceOnly: true }), ...base })
        .ignore,
    ).toBe(true);
    expect(
      voiceTurnGate({
        voice: stranger,
        settings: settings({ ownerVoiceOnly: true }),
        ...base,
        isStop: true,
      }).ignore,
    ).toBe(false);
    expect(
      voiceTurnGate({ voice: voice(0.9), settings: settings({ ownerVoiceOnly: true }), ...base })
        .ignore,
    ).toBe(false);
  });

  it("with only his voice answered, a turn that is not surely his is not taken either", () => {
    const only = settings({ ownerVoiceOnly: true });
    const gate = (over: Partial<Parameters<typeof voiceTurnGate>[0]>) =>
      voiceTurnGate({
        voice: neural(0.38),
        settings: only,
        ...base,
        words: 6,
        saved: true,
        ...over,
      });
    expect(gate({})).toMatchObject({ ignore: true, who: "unsure" });
    // the same turn passes right after he was clearly heard
    expect(gate({ ownerJustHeard: true }).ignore).toBe(false);
    // no score at all (the check was too slow, or only a cloud ear heard it) is unsure, not him
    expect(gate({ voice: null })).toMatchObject({ ignore: true, who: "unsure" });
    // a very short line that calls her by name is heard: nobody can be told by it
    const short = neural(0.38, { voicedMs: 700 });
    expect(gate({ voice: short, transcriptWake: true }).ignore).toBe(false);
    expect(gate({ voice: short }).ignore).toBe(true);
    expect(gate({ transcriptWake: true }).ignore).toBe(true);
    // a stop is obeyed whoever says it, and without the switch nothing of this applies
    expect(gate({ isStop: true }).ignore).toBe(false);
    expect(gate({ voice: null, isStop: true }).ignore).toBe(false);
    expect(gate({ settings: settings() }).ignore).toBe(false);
  });

  it("never takes FRIDAY's own voice for a turn, with or without the switch", () => {
    const echo = neural(0.5, { verdict: "herself" });
    for (const s of [settings(), settings({ ownerVoiceOnly: true })])
      expect(voiceTurnGate({ voice: echo, settings: s, ...base })).toMatchObject({
        ignore: true,
        who: "herself",
      });
    const waking = { ...echo, wake: { ready: true, matched: true, reason: "x" } };
    expect(voiceTurnGate({ voice: waking, settings: settings(), ...base }).personalWake).toBe(
      false,
    );
  });

  it("answers a stranger with one polite line only when allowed, called, sure, and once a minute", () => {
    const due = {
      setting: "polite",
      who: "other" as const,
      called: true,
      speaking: false,
      lastAt: 0,
      now: 100_000,
    };
    expect(strangerReplyDue(due)).toBe(true);
    expect(strangerReplyDue({ ...due, setting: "silent" })).toBe(false);
    expect(strangerReplyDue({ ...due, who: "unsure" })).toBe(false);
    expect(strangerReplyDue({ ...due, called: false })).toBe(false);
    expect(strangerReplyDue({ ...due, speaking: true })).toBe(false);
    expect(strangerReplyDue({ ...due, lastAt: 50_000 })).toBe(false);
    expect(unsureVoiceLine("hinglish", true)).toContain("dobara boliye");
    expect(unsureVoiceLine("en", false)).toContain("could not check");
  });

  it("the page promises only what the saved voice can do", () => {
    const status = (
      over: object,
      speaker: object | null = { ready: true, reasons: [], clips: 8 },
    ) =>
      ({
        profile: { built: true, summary: { speaker }, ...over },
      }) as unknown as VoiceEnrollStatus;
    expect(ownerOnlyState(null)).toMatchObject({ ready: false, line: "Record your voice first." });
    expect(ownerOnlyState(status({}, null)).ready).toBe(false);
    expect(ownerOnlyState(status({ check: "neural" }))).toMatchObject({
      ready: true,
      check: "neural",
    });
    expect(ownerOnlyState(status({ check: "basic" })).line).toContain("one other voice in ten");
  });

  it("wakes on the owner's own template only when it is ready, matched, short and not another voice", () => {
    const hit = voice(0.9, { matched: true });
    expect(voiceTurnGate({ voice: hit, settings: settings(), ...base }).personalWake).toBe(true);
    expect(
      voiceTurnGate({ voice: hit, settings: settings({ personalWake: false }), ...base })
        .personalWake,
    ).toBe(false);
    expect(
      voiceTurnGate({ voice: hit, settings: settings(), ...base, transcriptWake: true })
        .personalWake,
    ).toBe(false);
    expect(
      voiceTurnGate({ voice: hit, settings: settings(), ...base, words: 6 }).personalWake,
    ).toBe(false);
    expect(
      voiceTurnGate({ voice: voice(0.9, { matched: false }), settings: settings(), ...base })
        .personalWake,
    ).toBe(false);
    expect(
      voiceTurnGate({
        voice: voice(0.9, { matched: true, ready: false }),
        settings: settings(),
        ...base,
      }).personalWake,
    ).toBe(false);
    // the template matched but the voice clearly is not the owner's: no wake
    expect(
      voiceTurnGate({ voice: voice(0.3, { matched: true }), settings: settings(), ...base })
        .personalWake,
    ).toBe(false);
    // the voice could not be told: the template alone may wake
    expect(
      voiceTurnGate({ voice: voice(null, { matched: true }), settings: settings(), ...base })
        .personalWake,
    ).toBe(true);
  });

  it("feeds the speaker check only when recognition is on, and a match still approves nothing", () => {
    expect(speakerInput(voice(0.9), settings({ recogniseMyVoice: false }))).toMatchObject({
      enrolled: false,
      verdict: null,
    });
    expect(speakerInput(null, settings())).toMatchObject({ enrolled: false });
    const mine = speakerInput(voice(0.9), settings());
    expect(speakerDecision({ ...mine, sensitive: true })).toEqual({
      allow: true,
      execute: false,
      reason: "speaker-match",
    });
    const other = speakerInput(voice(0.5), settings());
    expect(speakerDecision({ ...other, sensitive: true })).toEqual({
      allow: false,
      execute: false,
      reason: "speaker-mismatch",
    });
    expect(speakerDecision({ ...other, sensitive: false }).allow).toBe(true);
    // no saved voice: ordinary and sensitive lines are heard exactly as before
    expect(speakerDecision({ verdict: null, enrolled: false, sensitive: true }).allow).toBe(true);
    // not sure is not him: sensitive work goes to the screen, unless the line was too short to tell anybody by
    const unsure = speakerInput(neural(0.38), settings());
    expect(speakerDecision({ ...unsure, sensitive: true })).toEqual({
      allow: false,
      execute: false,
      reason: "speaker-unsure",
    });
    const yes = speakerInput(neural(0.38, { voicedMs: 500 }), settings());
    expect(speakerDecision({ ...yes, sensitive: true })).toMatchObject({
      allow: true,
      execute: false,
    });
    const echo = speakerInput(neural(0.9, { verdict: "herself" }), settings());
    expect(speakerDecision({ ...echo, sensitive: true }).allow).toBe(false);
    // the owner's own bar is honoured
    const near = (bar: VoiceSettingsView["bar"]) =>
      speakerDecision({ ...speakerInput(neural(0.4), settings({ bar })), sensitive: true }).allow;
    expect(near("relaxed")).toBe(true);
    expect(near("strict")).toBe(false);
  });

  it("scores nothing, and asks the desktop nothing, while no voice is saved", async () => {
    expect(await scoreUtterance({ audioBytes: new Uint8Array(10), mime: "audio/webm" })).toBeNull();
  });
});

describe("the owner's own words", () => {
  it("are split, trimmed, de-duplicated and capped", () => {
    expect(parseVocabulary("Devendra, Pune;  Hinglish\n chai,devendra ,")).toEqual([
      "Devendra",
      "Pune",
      "Hinglish",
      "chai",
    ]);
    expect(parseVocabulary(undefined)).toEqual([]);
    expect(parseVocabulary(Array.from({ length: 50 }, (_, i) => `w${i}`).join(",")).length).toBe(
      30,
    );
  });
});

describe("the wiring", () => {
  it("records through the one shared microphone, never by opening a second one", () => {
    const recorder = read("src/lib/friday/voice-enroll-recorder.ts");
    expect(recorder).toContain("voiceGate.acquire(HOLDER");
    expect(recorder).toContain("voiceGate.release(HOLDER)");
    expect(recorder).toContain("subscribeCaptureFrames");
    expect(recorder).not.toMatch(/getUserMedia|new AudioContext|MediaRecorder/);
    // a hard cap, so a recording that is never stopped cannot keep the microphone open
    expect(recorder).toContain("MAX_SAMPLE_MS");
  });

  it("scores every utterance beside the transcription and hands the result to the turn", () => {
    const stt = read("src/lib/friday/voice-stt.ts");
    expect(stt).toContain("voiceProbe");
    expect(stt).toContain("VOICE_PROBE_MS");
    expect(stt).toContain("voice,\n            wake,");
    const assistant = read("src/lib/friday/assistant-mode.ts");
    expect(assistant).toMatch(
      /voiceProbe: \(\{ audioBytes, mime \}\) =>\s*scoreUtterance\(\{ audioBytes, mime, \.\.\.this\.learning\(\) \}\)/,
    );
    expect(assistant).toContain(
      "this.turnVoice = meta?.voice ?? (cloudOnly ? this.cloudTurnVoice : null)",
    );
    expect(assistant).toContain("voiceTurnGate({");
    // One helper makes the saved-voice verdict for the command gate and for the approving "yes", and it
    // carries whether the turn's audio could be scored at all.
    expect(assistant).toContain(
      "...speakerInput(this.turnVoice, this.voiceSettings(), this.turnUnverified)",
    );
    expect(assistant.match(/this\.speakerVerdict\(/g)?.length).toBeGreaterThanOrEqual(2);
    expect(assistant).toContain("this.turnPersonalWake");
    // the old hard-coded "never scored" speaker check is gone
    expect(assistant).not.toMatch(
      /similarity: null,\s*enrolled: false,\s*sensitive: heardSensitive/,
    );
  });

  it("is reachable from Settings and carries every channel from the page to the main process", () => {
    expect(voiceSettingsSource()).toContain("<VoiceEnrollment />");
    const channels = [
      "status",
      "save-sample",
      "delete-sample",
      "read-sample",
      "build",
      "score",
      "clear-recordings",
      "forget",
    ].map((name) => `voice-enroll:${name}`);
    const preload = read("electron/preload.cjs");
    const main = read("electron/main.cjs");
    const budget = read("electron/ipc-budget-table.cjs");
    for (const channel of channels) {
      expect(preload, channel).toContain(`"${channel}"`);
      expect(main, channel).toContain(`ipcMain.handle("${channel}"`);
      expect(budget, channel).toContain(`"${channel}"`);
    }
    expect(budget).toContain('"voice-enroll:build": "long-job"');
  });

  it("keeps the recordings out of the cloud and the profile encrypted", () => {
    const main = read("electron/voice-enroll.cjs");
    expect(main).toContain("secretBox.encryptText");
    expect(main).not.toMatch(/fetch\(|https?:\/\//);
    expect(read("kernel/voice_enroll.py")).not.toMatch(/requests|httpx|urllib|socket/);
  });
});
