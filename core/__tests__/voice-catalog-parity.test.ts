/**
 * The Models page lists more speech rows than FRIDAY loads. Every Speech to Text and Text to Speech row of the model
 * catalog is either a row of the voice engine registry, run outside it (the Whisper.cpp pack), or named as having no
 * loader with its reason; the Brain's capability list never counts a row with no loader as an audio ability. No file,
 * model or network is read.
 */
import { describe, expect, it } from "vitest";
import { modelCatalog } from "../../src/lib/friday/model-catalog";
import { VOICE_MODEL_IDS } from "../../src/lib/friday/models-engine";
import {
  VOICE_ENGINES,
  voiceEngineById,
} from "../../src/lib/friday/voice-engine/voice-engine-registry";
import {
  SPEECH_CATALOG_RUN_OUTSIDE_REGISTRY,
  UNWIRED_SPEECH_CATALOG,
  isSpeechCatalogUnwired,
} from "../../src/lib/friday/voice-engine/voice-catalog-wiring";
import { modelRegistry } from "../../src/lib/friday/brain/model-registry";

const speechRows = modelCatalog.filter(
  (spec) => spec.category === "Speech to Text" || spec.category === "Text to Speech",
);

describe("speech rows of the catalog and the registry", () => {
  it("every speech catalog row is a registry row, run outside it, or named as having no loader", () => {
    expect(speechRows.length).toBeGreaterThan(20);
    for (const spec of speechRows) {
      const known =
        voiceEngineById.has(spec.id) ||
        SPEECH_CATALOG_RUN_OUTSIDE_REGISTRY.includes(spec.id) ||
        isSpeechCatalogUnwired(spec.id);
      expect(known, `${spec.id} has a loader or a stated reason`).toBe(true);
    }
  });

  it("a row with no loader is never also a registry row, and every reason is a real sentence", () => {
    for (const [id, reason] of Object.entries(UNWIRED_SPEECH_CATALOG)) {
      expect(voiceEngineById.has(id), id).toBe(false);
      expect(
        speechRows.some((spec) => spec.id === id),
        `${id} is still in the catalog`,
      ).toBe(true);
      expect(reason.length, id).toBeGreaterThan(25);
    }
  });

  it("every model the speech stack loads from disk (VOICE_MODEL_IDS) is a registry row", () => {
    for (const id of VOICE_MODEL_IDS) {
      const known = voiceEngineById.has(id) || id === "faster-whisper";
      expect(known, id).toBe(true);
    }
    // The registry rows that carry a pin are the ones the store may list as installed.
    for (const engine of VOICE_ENGINES.filter((row) => row.pinRepo)) {
      expect(
        (VOICE_MODEL_IDS as readonly string[]).includes(engine.id),
        `${engine.id} is a stored voice model`,
      ).toBe(true);
    }
  });
});

describe("the Brain's capability list", () => {
  it("counts a wired speech row as audio and a row with no loader as nothing", () => {
    for (const id of Object.keys(UNWIRED_SPEECH_CATALOG)) {
      const record = modelRegistry.get(id);
      expect(record, id).toBeTruthy();
      expect(record!.roles, id).not.toContain("audio");
    }
    for (const id of ["faster-whisper-base", "supertonic-3", "moonshine-en", "hindi-ear"]) {
      expect(modelRegistry.get(id)?.roles, id).toContain("audio");
    }
  });
});
