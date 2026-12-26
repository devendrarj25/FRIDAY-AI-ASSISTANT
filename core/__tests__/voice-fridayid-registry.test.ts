/**
 * FRIDAY names on the setup road (decision E-4). The folders on disk keep their old names (renaming would break
 * installs): `cache/stt/<size>` for the speech sizes and `models/<catalogId>` for everything else. One registry maps each
 * FRIDAY id to its real folder, and every `modelRegistry()` row carries `fridayId` and `fridayName`, so the Doctor and
 * the inventory can show the FRIDAY name for a folder that has an upstream name. No network, no real disk.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const weights = require_("../../electron/voice-weights.cjs");

/** Every folder the registry names today. A rename of any of these would orphan an installed model. */
const FOLDERS: Record<string, string> = {
  "faster-whisper-tiny": "cache/stt/tiny",
  "faster-whisper-base": "cache/stt/base",
  "faster-whisper-small": "cache/stt/small",
  "faster-whisper-medium": "cache/stt/medium",
  "faster-whisper-large-v3-turbo": "cache/stt/large-v3-turbo",
  "faster-whisper": "cache/stt/large-v3",
  "hindi-ear": "models/hindi-ear",
  "hinglish-ear": "models/hinglish-ear",
  "hindi-fallback-ear": "models/hindi-fallback-ear",
  "hindi-punct": "models/hindi-punct",
  "hindi-light-tts": "models/hindi-light-tts",
  "denoise-dpdfnet": "models/denoise-dpdfnet",
  "denoise-gtcrn": "models/denoise-gtcrn",
  "speaker-wespeaker": "models/speaker-wespeaker",
  "hindi-vaani-ear": "models/hindi-vaani-ear",
  "stream-ear-nemotron": "models/stream-ear-nemotron",
  "hinglish-ear-trelis": "models/hinglish-ear-trelis",
  "parakeet-ear": "models/parakeet-ear",
  "shruti-ear": "models/shruti-ear",
  "moonshine-ear": "models/moonshine-ear",
  "moonshine-ear-vocab": "models/moonshine-ear-vocab",
  "hinglish-ear-pro": "models/hinglish-ear-pro",
  "friday-live-voice": "models/friday-live-voice",
  "supertonic-3": "models/supertonic-3",
  "smart-turn": "models/smart-turn",
  "silero-vad": "models/silero-vad",
  "wake-embed": "models/wake",
};

describe("FRIDAY id registry (E-4)", () => {
  const rows = weights.modelRegistry();

  it("keeps every existing folder name", () => {
    const now = Object.fromEntries(
      rows.map((row: { catalogId: string; dir: string[] }) => [row.catalogId, row.dir.join("/")]),
    );
    expect(now).toEqual(FOLDERS);
  });

  it("gives every registry row a fridayId and a FRIDAY name", () => {
    for (const row of rows) {
      expect(row.fridayId, row.catalogId).toMatch(/^friday-[a-z0-9-]+$/);
      expect(row.fridayName, row.catalogId).toMatch(/^FRIDAY /);
    }
  });

  it("uses each fridayId once", () => {
    const ids = rows.map((row: { fridayId: string }) => row.fridayId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("pins every FRIDAY id and name: the names are the product's, not a download source's", () => {
    const names = Object.fromEntries(
      rows.map((row: { fridayId: string; fridayName: string }) => [row.fridayId, row.fridayName]),
    );
    expect(names).toEqual({
      "friday-ear-tiny": "FRIDAY Ear Tiny",
      "friday-ear-base": "FRIDAY Ear Base",
      "friday-ear-small": "FRIDAY Ear Small",
      "friday-ear-medium": "FRIDAY Ear Medium",
      "friday-ear-large-v3-turbo": "FRIDAY Ear Large v3 Turbo",
      "friday-ear-large-v3": "FRIDAY Ear Large v3",
      "friday-ear-hindi": "FRIDAY Ear Hindi",
      "friday-ear-hinglish": "FRIDAY Ear Hinglish",
      "friday-ear-hindi-backup": "FRIDAY Ear Hindi Backup",
      "friday-punctuate-hindi": "FRIDAY Punctuate Hindi",
      "friday-voice-lite": "FRIDAY Voice Lite",
      "friday-voice-live": "FRIDAY Voice Live",
      "friday-denoise": "FRIDAY Denoise",
      "friday-denoise-lite": "FRIDAY Denoise Lite",
      "friday-speaker": "FRIDAY Speaker",
      "friday-ear-hindi-large": "FRIDAY Ear Hindi Large",
      "friday-ear-live": "FRIDAY Ear Live",
      "friday-ear-hinglish-large": "FRIDAY Ear Hinglish Large",
      "friday-ear-english": "FRIDAY Ear English",
      "friday-ear-swift": "FRIDAY Ear Swift",
      "friday-ear-quick": "FRIDAY Ear Quick",
      "friday-ear-quick-vocab": "FRIDAY Ear Quick Vocabulary",
      "friday-ear-hinglish-pro": "FRIDAY Ear Hinglish Pro",
      "friday-voice": "FRIDAY Voice",
      "friday-turn": "FRIDAY Turn",
      "friday-listen-gate": "FRIDAY Listen Gate",
      "friday-wake": "FRIDAY Wake",
    });
  });

  it("fridayRegistry maps fridayId to the real folder and back", () => {
    const registry = weights.fridayRegistry();
    expect(Object.keys(registry)).toHaveLength(rows.length);
    expect(registry["friday-ear-hinglish-pro"]).toMatchObject({
      catalogId: "hinglish-ear-pro",
      dir: ["models", "hinglish-ear-pro"],
      fridayName: "FRIDAY Ear Hinglish Pro",
    });
    expect(registry["friday-ear-large-v3-turbo"].dir).toEqual(["cache", "stt", "large-v3-turbo"]);
    expect(registry["friday-wake"].dir).toEqual(["models", "wake"]);
    expect(weights.fridayIdOf("shruti-ear")).toBe("friday-ear-swift");
    expect(weights.fridayNameOf("shruti-ear")).toBe("FRIDAY Ear Swift");
    expect(weights.catalogIdOfFridayId("friday-voice")).toBe("supertonic-3");
  });

  it("answers an unknown id with an empty value, never a throw", () => {
    expect(weights.fridayIdOf("nope")).toBe("");
    expect(weights.fridayNameOf("nope")).toBe("");
    expect(weights.catalogIdOfFridayId("friday-nope")).toBe("");
    expect(weights.catalogIdOfFridayId("")).toBe("");
  });
});
