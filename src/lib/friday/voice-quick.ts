/**
 * FRIDAY · the quick voice controls of the Auto bar (pure).
 *
 * The Auto bar's Listen and Speak groups carry a few one-tap controls: replay the last reply, speak replies on or off,
 * the voice mode (Auto, Local, Cloud, Hybrid, Custom), the microphone and the speaker, the recognition language and the
 * push-to-talk key. Each one writes the same stored key its Settings > Voice row writes, so the two never disagree.
 * This module holds only the decisions (which words, which value, which hint); the components draw them.
 */
import type { VoiceModeName } from "./voice-engine/voice-setup";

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

export const VOICE_MODE_LABEL: Record<VoiceModeName, string> = {
  auto: "Auto",
  local: "Local",
  cloud: "Cloud",
  hybrid: "Hybrid",
  custom: "Custom",
};

/** The hint of the voice mode chip: what the mode lets leave this PC. It speaks for hearing, thinking and speaking. */
export function voiceModeTitle(value: VoiceModeName): string {
  switch (value) {
    case "local":
      return "Voice mode: Local. Hearing, thinking and speaking stay on this PC.";
    case "cloud":
      return "Voice mode: Cloud. Hearing, thinking and speaking go to an allowed cloud first, to this PC when none may. Privacy mode and sensitive lines always stay local.";
    case "hybrid":
      return "Voice mode: Hybrid. This PC first, the cloud where it does better. Privacy mode and sensitive lines always stay local.";
    case "custom":
      return "Voice mode: Custom. Hearing, thinking and speaking are set one by one. Press to see each.";
    default:
      return "Voice mode: Auto. She hears and speaks on this PC, and the brain follows your model choice.";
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
