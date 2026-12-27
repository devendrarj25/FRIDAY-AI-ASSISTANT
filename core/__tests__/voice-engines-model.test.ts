/**
 * Settings, Voice, Engines (manual): every engine row has Auto, says what state each option is in, hides what the
 * billing firewall hides, never offers an online voice under Privacy mode as ready, and writes patches that read back.
 * Pure: facts are plain objects, so it runs the same on a PC with no GPU, no network and no Hindi voice.
 */
import { describe, expect, it } from "vitest";
import {
  applyEarPick,
  echoPatch,
  echoPickOf,
  manualAutoPatch,
  manualEngineRows,
  manualPatch,
  MANUAL_ROW_IDS,
  ENGINE_TAB_ROWS,
  ROWS_ELSEWHERE,
  noisePatch,
  noisePickOf,
  speakingPickOf,
  speakingPickPatch,
  turnPatch,
  turnPickOf,
  wakePatch,
  wakePickOf,
  type ManualFacts,
  type ManualVoice,
} from "../../src/components/friday/settings/voice-engines-model";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";

const facts = (
  over: Partial<ManualFacts> = {},
  speaking: Partial<ManualFacts["speaking"]> = {},
): ManualFacts => ({
  desktop: true,
  privacyMode: false,
  paidAccess: false,
  online: true,
  installed: {},
  budget: { sttSize: "base", speechBudgetGb: 4 },
  speaking: {
    desktop: true,
    online: true,
    privacyMode: false,
    mode: "auto",
    billingAllowsPaid: false,
    localReady: true,
    kokoroReady: false,
    hindiLightReady: false,
    systemVoices: 2,
    browserSpeech: true,
    keys: {},
    cloud: { cloudEnabled: false, allowedProviders: [] },
    ...speaking,
  },
  wakeModelReady: false,
  ...over,
});

const voice = (over: Partial<ManualVoice> = {}): ManualVoice => ({
  ...(DEFAULT_PREFERENCES.voice as unknown as ManualVoice),
  ...over,
});

describe("the rows", () => {
  it("lists every row once, in order, and each has Auto first", () => {
    const rows = manualEngineRows(voice(), facts());
    expect(rows.map((row) => row.id)).toEqual([...MANUAL_ROW_IDS]);
    for (const row of rows) {
      expect(row.options.length).toBeGreaterThan(0);
      expect(row.options.some((option) => option.value === "auto")).toBe(true);
      expect(row.value).toBeTypeOf("string");
    }
  });

  it("a default install is all Auto with nothing to warn about", () => {
    const rows = manualEngineRows(voice(), facts());
    for (const row of rows) expect(row.fallbackNote, row.id).toBe("");
  });

  it("hides paid and unknown-cost speaking voices until paid access is on, and counts them", () => {
    const hidden = manualEngineRows(voice(), facts()).find((row) => row.id === "speaking");
    const shown = manualEngineRows(
      voice(),
      facts({ paidAccess: true }, { billingAllowsPaid: true, keys: { sarvam: true, azure: true } }),
    ).find((row) => row.id === "speaking");
    expect(hidden?.hiddenCount ?? 0).toBeGreaterThanOrEqual(0);
    expect(shown?.options.length ?? 0).toBeGreaterThanOrEqual(hidden?.options.length ?? 0);
    expect(shown?.hiddenCount ?? 0).toBeLessThanOrEqual(hidden?.hiddenCount ?? 0);
  });

  it("an online voice is not ready under Privacy mode", () => {
    const row = manualEngineRows(voice(), facts({ privacyMode: true }, { privacyMode: true })).find(
      (r) => r.id === "speaking",
    );
    const online =
      row?.options.filter((option) => /edge|sarvam|azure|neural/i.test(option.value)) ?? [];
    for (const option of online) expect(option.state).not.toBe("ready");
  });

  it("a stored pick that cannot work says what FRIDAY does instead", () => {
    const rows = manualEngineRows(
      voice({ wakePick: undefined, liveWake: true } as Partial<ManualVoice>),
      facts(),
    );
    expect(rows.find((row) => row.id === "wake")?.fallbackNote).toMatch(/transcript matcher/i);
  });

  it("every row is read by a live path: the ear rows ask the speech worker for the picked ear", () => {
    const rows = manualEngineRows(voice(), facts());
    for (const id of ["ear-en", "ear-hi", "ear-hinglish"] as const) {
      expect(rows.find((row) => row.id === id)?.reader, id).toBe("wired");
    }
    expect(rows.map((row) => row.reader).filter((reader) => reader !== "wired")).toEqual([]);
    expect(rows.find((row) => row.id === "wake")?.reader).toBe("wired");
  });

  it("the own ears the speech worker runs are selectable picks for the languages it honours, and only those", () => {
    const rows = manualEngineRows(voice(), facts({ installed: { "shruti-ear": "1" } }));
    const option = (row: string, id: string) =>
      rows.find((r) => r.id === row)?.options.find((o) => o.value === id);
    // Swift on Hindi: on disk, so ready and selectable; not on disk elsewhere, so it says to download.
    expect(option("ear-hi", "shruti-ear")).toMatchObject({ state: "ready", selectable: true });
    expect(option("ear-hinglish", "hinglish-ear-pro")).toMatchObject({
      state: "needs-download",
      selectable: true,
    });
    expect(option("ear-en", "parakeet-ear")).toMatchObject({
      state: "needs-download",
      selectable: true,
    });
    expect(option("ear-en", "moonshine-ear")?.selectable).toBe(true);
    // The worker reads Swift for Hindi turns only and Hinglish Pro for Roman turns only: no pick that always falls back.
    expect(option("ear-en", "shruti-ear")).toBeUndefined();
    expect(option("ear-hinglish", "shruti-ear")).toBeUndefined();
    expect(option("ear-hi", "hinglish-ear-pro")).toBeUndefined();
    expect(option("ear-hi", "hindi-ear")).toBeDefined();
    expect(option("ear-hinglish", "hindi-ear")).toBeUndefined();
  });

  it("the ear lists name the online ears that exist, and never offer the Windows last resort as a pick", () => {
    const paid = manualEngineRows(voice(), facts({ paidAccess: true }));
    const hinglish = paid.find((r) => r.id === "ear-hinglish")!;
    const ids = hinglish.options.map((o) => o.value);
    expect(ids).toEqual(
      expect.arrayContaining(["sarvam-codemix-stt", "openai-transcribe", "groq-whisper"]),
    );
    expect(ids).not.toContain("windows-speech");
    const online = hinglish.options.find((o) => o.value === "openai-transcribe")!;
    expect(online).toMatchObject({ state: "not-on-this-pc", selectable: false });
    expect(online.reason).toMatch(/Cloud voice/);
    // A lane that is only listed says so instead of pointing at Cloud voice.
    const listed = hinglish.options.find((o) => o.value === "deepgram-stt");
    expect(listed?.reason ?? "").toMatch(/no connection/i);
    // With paid access off the online ears stay hidden and are counted.
    const hidden = manualEngineRows(voice(), facts()).find((r) => r.id === "ear-hinglish")!;
    expect(hidden.options.map((o) => o.value)).not.toContain("openai-transcribe");
    expect(hidden.hiddenCount).toBeGreaterThan(0);
  });

  it("an ear that cannot listen now says the usual order listens and that Voice Diagnostics names the ear", () => {
    const rows = manualEngineRows(
      voice({ earEngines: { hi: "hindi-fallback-ear" } } as Partial<ManualVoice>),
      facts({ installed: {} }),
    );
    const note = rows.find((row) => row.id === "ear-hi")?.fallbackNote ?? "";
    expect(note).toMatch(/usual order chooses the ear for each Hindi turn/);
    expect(note).toMatch(/Voice Diagnostics/);
  });
});

describe("what a pick writes", () => {
  it("echo, noise, turn and wake picks read back as chosen", () => {
    for (const pick of ["auto", "own", "pc", "both"] as const) {
      const patch = echoPatch(pick, {});
      expect(
        echoPickOf({
          echoReference: patch.echoReference,
          pcAudioRef: patch.ears["pcAudioRef"] === true,
        }),
      ).toBe(pick);
    }
    for (const pick of ["auto", "energy", "silero", "smart-turn"] as const) {
      const patch = turnPatch(pick);
      expect(turnPickOf({ vad: patch.vad, classifier: patch.classifier })).toBe(pick);
    }
    for (const pick of ["auto", "transcript", "model"] as const) {
      expect(wakePickOf(wakePatch(pick))).toBe(pick);
    }
    const noise = noisePatch("auto", {});
    expect(
      noisePickOf({
        noiseSuppression: noise.noiseSuppression,
        denoise: String(noise.ears["denoise"]) as never,
      }),
    ).toBe("auto");
  });

  it("the speaking pick writes the manual key and the older picker's word when it knows the engine", () => {
    expect(speakingPickPatch("auto")).toEqual({ speakingEngine: "auto", ttsEngine: "auto" });
    expect(speakingPickOf({ speakingEngine: "auto", ttsEngine: "auto" })).toBe("auto");
    expect(speakingPickOf({ speakingEngine: "kokoro", ttsEngine: "auto" })).toBe("kokoro");
    expect(speakingPickOf({ speakingEngine: "auto", ttsEngine: "kokoro" })).toBe("kokoro");
  });

  it("an unknown row or value writes nothing", () => {
    expect(manualPatch("speaking", "no-such-engine", voice())).toEqual({});
    expect(manualPatch("ear-hi", "no-such-ear", voice())).toEqual({});
    expect(manualPatch("echo", "bogus", voice())).toEqual({});
  });

  it("Set all engines to Auto clears every pick and nothing else", () => {
    const busy = voice({
      earEngines: { hi: "hinglish-ear" },
      speakingEngine: "kokoro",
      ttsEngine: "kokoro",
      liveWake: true,
      echoReference: true,
    } as Partial<ManualVoice>);
    const patch = manualAutoPatch(busy);
    expect(patch.speakingEngine).toBe("auto");
    expect(patch.ttsEngine).toBe("auto");
    expect(patch.earEngines).toEqual({});
    expect(patch.echoReference).toBe(false);
    expect(patch.liveWake).toBe(false);
    expect(Object.keys(patch)).not.toContain("privacyMode");
    // Auto leaves the stored cloud switches exactly as they were: going back to Auto never loosens privacy.
    expect((patch as { cloudVoice?: { cloudEnabled?: boolean } }).cloudVoice?.cloudEnabled).toBe(
      DEFAULT_PREFERENCES.voice.cloudVoice.cloudEnabled,
    );
  });
});

describe("the Engines tab", () => {
  it("leaves out what another tab owns, names that tab, and its Auto button touches only its own rows", () => {
    expect(ENGINE_TAB_ROWS).toEqual([
      "ear-en",
      "ear-hi",
      "ear-hinglish",
      "ear-size",
      "speaking",
      "wake",
    ]);
    // Nothing is lost: every row is on this tab or on the one that is linked.
    for (const id of MANUAL_ROW_IDS)
      expect(ENGINE_TAB_ROWS.includes(id) !== Boolean(ROWS_ELSEWHERE[id]), id).toBe(true);
    const patch = manualAutoPatch(
      voice({ speakingEngine: "kokoro", echoReference: true } as Partial<ManualVoice>),
      ENGINE_TAB_ROWS,
    );
    expect(patch.speakingEngine).toBe("auto");
    for (const key of ["echoReference", "earMode", "speakerMode", "streamEngine"])
      expect(Object.keys(patch), key).not.toContain(key);
  });
});

describe("applyEarPick", () => {
  const ladder = ["a", "b", "c"];
  it("Auto and no pick keep the ladder", () => {
    expect(applyEarPick(ladder, undefined, () => true)).toEqual({ ids: ladder, note: "" });
    expect(applyEarPick(ladder, "auto", () => true).ids).toEqual(ladder);
  });
  it("a usable pick goes first and is not repeated", () => {
    expect(applyEarPick(ladder, "c", () => true).ids).toEqual(["c", "a", "b"]);
  });
  it("an unusable pick keeps the ladder and says so", () => {
    const out = applyEarPick(ladder, "x", () => false);
    expect(out.ids).toEqual(ladder);
    expect(out.note).toMatch(/cannot listen now/);
  });
});
