/**
 * The manual override layer of the listening front end: Auto is the default, a stored legacy key is a pin, the three
 * keys of `voice.audioPins` say what a legacy key cannot, and every write keeps the rows that read the same keys
 * consistent. Pure: no device, no clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_PREF_KEYS,
  CLEANUP_ENGINES,
  DEFAULT_AUDIO_PINS,
  ECHO_PINS,
  echoPickOf,
  echoPinPatch,
  legacyEchoOf,
  legacyNoiseOf,
  migrateCleanupName,
  NOISE_PINS,
  noisePickOf,
  noisePinPatch,
  pinsAreAuto,
  resetPinsPatch,
  sanitizeAudioPins,
  tuningPinOf,
  tuningPinPatch,
  TUNING_PINS,
} from "../../src/lib/friday/voice-engine/audio-pins";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import { DEFAULT_AUDIO_TUNING } from "../../src/lib/friday/voice-engine/latency-tuner";

describe("the keys", () => {
  it("are declared once as constants", () => {
    expect(AUDIO_PREF_KEYS).toEqual({
      pins: "voice.audioPins",
      tuning: "voice.audioTuning",
    });
  });
  it("default to Auto in the stored shape", () => {
    expect(DEFAULT_PREFERENCES.voice.audioPins).toEqual(DEFAULT_AUDIO_PINS);
    expect(DEFAULT_PREFERENCES.voice.audioTuning).toEqual(DEFAULT_AUDIO_TUNING);
    expect(pinsAreAuto(sanitizeAudioPins(undefined))).toBe(true);
  });
});

describe("sanitizeAudioPins", () => {
  it("reads anything that is not a plain object as Auto", () => {
    for (const bad of [undefined, null, "x", 3, [], true]) {
      expect(sanitizeAudioPins(bad)).toEqual(DEFAULT_AUDIO_PINS);
    }
  });
  it("keeps the words it knows and reads the rest as Auto, key by key", () => {
    expect(sanitizeAudioPins({ echo: "off", noise: "bogus", tuning: "frozen" })).toEqual({
      v: 1,
      echo: "off",
      noise: "auto",
      tuning: "frozen",
    });
    for (const word of ECHO_PINS) expect(sanitizeAudioPins({ echo: word }).echo).toBe(word);
    for (const word of NOISE_PINS) expect(sanitizeAudioPins({ noise: word }).noise).toBe(word);
    for (const word of TUNING_PINS) expect(sanitizeAudioPins({ tuning: word }).tuning).toBe(word);
  });
});

describe("what the legacy keys say", () => {
  it("reads the two echo switches", () => {
    expect(legacyEchoOf({})).toBe("auto");
    expect(legacyEchoOf({ echoReference: true })).toBe("own");
    expect(legacyEchoOf({ pcAudioRef: true })).toBe("pc");
    expect(legacyEchoOf({ echoReference: true, pcAudioRef: true })).toBe("both");
  });
  it("reads the browser filter and the clean-up copy", () => {
    expect(legacyNoiseOf({ noiseSuppression: true, denoise: "off" })).toBe("auto");
    expect(legacyNoiseOf({ noiseSuppression: false, denoise: "off" })).toBe("off");
    expect(legacyNoiseOf({ noiseSuppression: true, denoise: "gtcrn" })).toBe("gtcrn");
    // RNNoise is not an engine FRIDAY runs: a stored `rnnoise` reads as the small engine that setup installs.
    expect(legacyNoiseOf({ noiseSuppression: false, denoise: "rnnoise" })).toBe("gtcrn");
    expect(CLEANUP_ENGINES).toEqual(["gtcrn", "dpdfnet2"]);
    expect(migrateCleanupName("rnnoise")).toBe("gtcrn");
    expect(migrateCleanupName("dpdfnet2")).toBe("dpdfnet2");
  });
});

describe("picks and precedence", () => {
  it("is Auto on a fresh install", () => {
    const voice = { ...DEFAULT_PREFERENCES.voice };
    expect(echoPickOf(voice)).toBe("auto");
    expect(noisePickOf(voice)).toBe("auto");
    expect(tuningPinOf(voice)).toBe("auto");
  });
  it("lets a stored legacy pick (an older install, or another row) win over a pin", () => {
    expect(
      echoPickOf({ audioPins: { echo: "off" }, echoReference: true, ears: { pcAudioRef: false } }),
    ).toBe("own");
    expect(
      noisePickOf({
        audioPins: { noise: "browser" },
        noiseSuppression: true,
        ears: { denoise: "gtcrn" },
      }),
    ).toBe("gtcrn");
  });
  it("reads a pin when no legacy key is set", () => {
    expect(echoPickOf({ audioPins: { echo: "browser" } })).toBe("browser");
    expect(echoPickOf({ audioPins: { echo: "off" } })).toBe("off");
    expect(noisePickOf({ audioPins: { noise: "browser" } })).toBe("browser");
    expect(tuningPinOf({ audioPins: { tuning: "frozen" } })).toBe("frozen");
  });
});

describe("the patches write the pin and the legacy keys together", () => {
  const base = { ...DEFAULT_PREFERENCES.voice };
  it("pins the echo to the browser or off without touching the legacy switches", () => {
    const browser = echoPinPatch("browser", base);
    expect(browser.audioPins.echo).toBe("browser");
    expect(browser.echoReference).toBe(false);
    expect(browser.ears?.["pcAudioRef"]).toBe(false);
    expect(echoPinPatch("off", base).audioPins.echo).toBe("off");
  });
  it("writes the two switches for own, pc and both and clears the pin", () => {
    expect(echoPinPatch("own", base)).toMatchObject({
      echoReference: true,
      audioPins: { echo: "auto" },
    });
    expect(echoPinPatch("pc", base).ears?.["pcAudioRef"]).toBe(true);
    const both = echoPinPatch("both", base);
    expect(both.echoReference).toBe(true);
    expect(both.ears?.["pcAudioRef"]).toBe(true);
  });
  it("keeps the other ears keys when it writes", () => {
    const ears: Record<string, unknown> = { ...base.ears, hpf: false };
    const patch = echoPinPatch("pc", { ...base, ears });
    expect(patch.ears?.["hpf"]).toBe(false);
  });
  it("round-trips every echo pick through the stored keys", () => {
    for (const pick of ["auto", "browser", "off", "own", "pc", "both"] as const) {
      const patch = echoPinPatch(pick, base);
      const voice = { ...base, ...patch, ears: { ...base.ears, ...patch.ears } };
      expect(echoPickOf(voice)).toBe(pick);
    }
  });
  it("round-trips every noise pick", () => {
    for (const pick of ["auto", "browser", "off", "gtcrn", "dpdfnet2"] as const) {
      const patch = noisePinPatch(pick, base);
      const voice = {
        ...base,
        ...patch,
        noiseSuppression: patch.noiseSuppression ?? true,
        ears: { ...base.ears, ...patch.ears },
      };
      expect(noisePickOf(voice)).toBe(pick);
    }
  });
  it("freezes and releases the tuning, and resets every pin", () => {
    const frozen = tuningPinPatch("frozen", base);
    expect(tuningPinOf({ audioPins: frozen.audioPins })).toBe("frozen");
    expect(resetPinsPatch().audioPins).toEqual(DEFAULT_AUDIO_PINS);
  });
});

describe("the stored shape", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.resetModules();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("fills an older install key by key and clamps hand-edited values", async () => {
    store.set(
      "friday.preferences",
      JSON.stringify({
        voice: {
          audioPins: { echo: "off", tuning: 7 },
          audioTuning: { sizeStep: -99, waitStep: 9 },
        },
      }),
    );
    const mod = await import("../../src/lib/friday/preferences");
    const state = await mod.preferences.hydrate();
    expect(state.voice.audioPins).toEqual({ v: 1, echo: "off", noise: "auto", tuning: "auto" });
    expect(state.voice.audioTuning.sizeStep).toBe(-2);
    expect(state.voice.audioTuning.waitStep).toBe(1);
  });

  it("an install with neither key reads Auto and an empty record", async () => {
    store.set("friday.preferences", JSON.stringify({ voice: {} }));
    const mod = await import("../../src/lib/friday/preferences");
    const state = await mod.preferences.hydrate();
    expect(state.voice.audioPins).toEqual(DEFAULT_AUDIO_PINS);
    expect(state.voice.audioTuning).toEqual(DEFAULT_AUDIO_TUNING);
  });

  it("setVoice merges one pin without losing the others", async () => {
    store.set("friday.preferences", JSON.stringify({ voice: { audioPins: { tuning: "frozen" } } }));
    const mod = await import("../../src/lib/friday/preferences");
    await mod.preferences.hydrate();
    mod.preferences.setVoice({ audioPins: { v: 1, echo: "off", noise: "auto", tuning: "frozen" } });
    expect(mod.preferences.getSnapshot().voice.audioPins).toEqual({
      v: 1,
      echo: "off",
      noise: "auto",
      tuning: "frozen",
    });
  });
});
