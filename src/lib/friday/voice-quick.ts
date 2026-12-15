/**
 * FRIDAY · the quick voice controls of the Auto bar (pure).
 *
 * The Auto bar's Listen and Speak groups carry a few one-tap controls: replay the last reply, speak replies on or off,
 * the voice mode (Auto, Local, Cloud, Hybrid), the microphone and the speaker, the recognition language and the
 * push-to-talk key. Each one writes the same stored key its Settings > Voice row writes, so the two never disagree.
 * This module holds only the decisions (which words, which value, which hint); the components draw them.
 */
import {
  ENGINE_MODE_PICKS,
  sanitizeEngineMode,
  stageMode,
  type EngineMode,
} from "./voice-engine/voice-mode";

/** The last finished line FRIDAY said, or "" when she has said none. Partial (still being spoken) lines do not count. */
export function lastReplyText(
  captions: ReadonlyArray<{ who: string; text: string; partial?: boolean }>,
): string {
  for (let i = captions.length - 1; i >= 0; i -= 1) {
    const row = captions[i];
    if (row && row.who === "friday" && !row.partial && row.text.trim()) return row.text.trim();
  }
  return "";
}

/** Why Replay cannot run right now, or "" when it can. The words go in the button's title. */
export function replayBlockedReason(input: {
  auto: boolean;
  muted: boolean;
  stopped: boolean;
  hasReply: boolean;
}): string {
  if (!input.auto) return "Replay speaks in Auto mode. Chat and Manual stay silent.";
  if (input.stopped) return "Stop everything is on. Turn it off to hear her again.";
  if (input.muted) return "Voice is muted. Unmute to hear her again.";
  if (!input.hasReply) return "She has not said anything yet.";
  return "";
}

export const VOICE_MODE_LABEL: Record<EngineMode, string> = {
  auto: "Auto",
  local: "Local",
  cloud: "Cloud",
  hybrid: "Hybrid",
};

/**
 * The one voice-mode word for the chip. Listening and speaking each have their own stored mode; when the two agree the
 * chip shows that word, and when they differ it says "Mixed" and the Settings page shows each one.
 */
export function quickVoiceMode(voice: {
  earMode?: unknown;
  speakerMode?: unknown;
  engineMode?: unknown;
}): { value: EngineMode | "mixed"; label: string } {
  const ear = stageMode(voice, "ear");
  const speaker = stageMode(voice, "speaker");
  if (ear === speaker) return { value: ear, label: VOICE_MODE_LABEL[ear] };
  return { value: "mixed", label: "Mixed" };
}

/** The stored patch for a chip pick: both stages take the word. An unknown word reads Auto. */
export function quickVoiceModePatch(pick: unknown): {
  earMode: EngineMode;
  speakerMode: EngineMode;
} {
  const mode = sanitizeEngineMode(pick);
  return { earMode: mode, speakerMode: mode };
}

export const QUICK_MODE_OPTIONS: ReadonlyArray<{ value: EngineMode; label: string }> =
  ENGINE_MODE_PICKS.map((value) => ({ value, label: VOICE_MODE_LABEL[value] }));

/** The hint under the chip: what the mode lets leave this PC (the words Settings > Voice shows). */
export function quickVoiceModeTitle(value: EngineMode | "mixed"): string {
  switch (value) {
    case "local":
      return "Voice mode: Local. Everything stays on this PC.";
    case "cloud":
      return "Voice mode: Cloud. An allowed lane with a saved key first, this PC when none passes. Privacy mode and sensitive lines always stay local.";
    case "hybrid":
      return "Voice mode: Hybrid. This PC first, the cloud only for a clip it could not hear. Privacy mode and sensitive lines always stay local.";
    case "mixed":
      return "Voice mode: listening and speaking use different modes. Open Settings, Voice to see each.";
    default:
      return "Voice mode: Auto. This PC decides, local by default.";
  }
}

/** The recognition languages of the quick switch: the same stored values as Settings > Voice. */
export const QUICK_LANGUAGES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "hi-IN", label: "Hindi" },
  { value: "hi-Latn", label: "Hinglish" },
  { value: "en-IN", label: "English (India)" },
  { value: "en-US", label: "English (US)" },
];

/** The picker rows with the stored value always present, so the select never shows a blank for a value set elsewhere. */
export function languageRows(stored: string): ReadonlyArray<{ value: string; label: string }> {
  const value = String(stored || "auto");
  return QUICK_LANGUAGES.some((row) => row.value === value)
    ? QUICK_LANGUAGES
    : [...QUICK_LANGUAGES, { value, label: value }];
}
