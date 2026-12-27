/**
 * The round-9 voice preferences: the Hinglish script, the voice brain's own mode (migrated from listening and
 * speaking), the cloud voice per provider and the Live conversation switch (off by default).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PREFERENCES,
  sanitizeCloudVoiceByProvider,
  sanitizeHinglishScript,
  sanitizeVoiceStageModes,
} from "../../src/lib/friday/preferences";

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

async function load(stored: unknown) {
  store.set("friday.preferences", JSON.stringify(stored));
  const mod = await import("../../src/lib/friday/preferences");
  return mod.preferences.hydrate();
}

describe("voice stage, script, cloud voice and Live preferences", () => {
  it("ship safe defaults: Devanagari, brain Auto, no cloud voice picked, Live off", () => {
    expect(DEFAULT_PREFERENCES.voice.hinglishScript).toBe("devanagari");
    expect(DEFAULT_PREFERENCES.voice.stageModes).toEqual({ brain: "auto" });
    expect(DEFAULT_PREFERENCES.voice.cloudVoiceByProvider).toEqual({});
    expect(DEFAULT_PREFERENCES.voice.liveConversation).toBe(false);
  });

  it("sanitize odd stored values to the defaults", () => {
    expect(sanitizeHinglishScript("ROMAN")).toBe("devanagari");
    expect(sanitizeHinglishScript("roman")).toBe("roman");
    expect(sanitizeVoiceStageModes({ brain: "everywhere" })).toEqual({ brain: "auto" });
    expect(sanitizeVoiceStageModes(null)).toEqual({ brain: "auto" });
    expect(
      sanitizeCloudVoiceByProvider({
        gemini: "Kore",
        "Bad Key": "x",
        openai: "<script>",
        sarvam: 3,
      }),
    ).toEqual({ gemini: "Kore" });
  });

  it("an install saved before the brain stage: Local only when listening and speaking were both Local", async () => {
    const local = await load({
      voice: { engineMode: "local", earMode: "local", speakerMode: "local" },
    });
    expect(local.voice.stageModes).toEqual({ brain: "local" });
  });

  it("an install saved before the brain stage with mixed modes starts the brain on Auto", async () => {
    const mixed = await load({
      voice: { engineMode: "auto", earMode: "local", speakerMode: "cloud" },
    });
    expect(mixed.voice.stageModes).toEqual({ brain: "auto" });
  });

  it("a stored brain stage is kept, and Live stays off unless it was stored on", async () => {
    const kept = await load({
      voice: {
        earMode: "local",
        speakerMode: "local",
        // picked under today's meaning; an older pick only followed chat (voice-defaults-rev.test.ts)
        defaultsRev: 2,
        stageModes: { brain: "hybrid" },
        liveConversation: "yes",
      },
    });
    expect(kept.voice.stageModes).toEqual({ brain: "hybrid" });
    expect(kept.voice.liveConversation).toBe(false);
  });
});
