/**
 * FRIDAY · which Speech to Text and Text to Speech rows of the model catalog no FRIDAY loader reads (pure data).
 *
 * The catalog lists every model the Models page may show; the speech stack loads only the ones the voice engine
 * registry (`voice-engine-registry.ts`) names, plus the Whisper.cpp pack the main process runs (`electron/stt.cjs`). The
 * rows below have no loader, so installing or selecting one cannot make FRIDAY listen or speak. They stay in the catalog
 * (saved routing and older builds name them) but are told apart here, and the Brain's capability list does not count them
 * as audio abilities. A parity test (`voice-catalog-parity.test.ts`) keeps this list and the registry in step: every
 * speech catalog row is either a registry row, run outside it, or named here with its reason.
 */
export const UNWIRED_SPEECH_CATALOG: Readonly<Record<string, string>> = {
  "whisper-large-v3":
    "no loader reads this copy; the large-v3 size FRIDAY runs is the faster-whisper row",
  "vosk-en": "Vosk is not shipped (the toolchain gate denies it) and no loader reads it",
  "piper-en": "an engine FRIDAY does not ship; FRIDAY Voice speaks instead",
  "coqui-tts": "no loader reads it; FRIDAY Voice speaks instead",
  "xtts-v2": "no loader reads it; cloning a real person's voice stays out of scope",
  "whisper-api":
    "the online OpenAI ear is a lane under Cloud voice (it uses the saved OpenAI key), not this catalog row",
};

/** Speech catalog rows the main process runs without a registry row (the Whisper.cpp pack). */
export const SPEECH_CATALOG_RUN_OUTSIDE_REGISTRY: readonly string[] = ["whispercpp-base"];

/** True when no loader reads this catalog row, so it must not count as a working speech or voice ability. */
export const isSpeechCatalogUnwired = (id: string): boolean =>
  Object.prototype.hasOwnProperty.call(UNWIRED_SPEECH_CATALOG, id);
