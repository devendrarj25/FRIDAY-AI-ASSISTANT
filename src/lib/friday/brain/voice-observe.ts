/**
 * FRIDAY · read-only voice engine observation
 *
 * Core Brain reads which ears, voices and online lanes FRIDAY has, from the registry and the caches that already exist
 * (`voice-awareness.ts`). It opens no probe. The block rides along only for a question about her own listening or
 * speaking engines, so every other turn is unchanged.
 */
import { formatVoiceExtra } from "../voice-awareness";

const LOOK = new RegExp(
  [
    // Hindi, Hinglish and English questions about which ear, voice or engine is in use
    String.raw`kaun\s+(?:sa|si|se)\s+(?:ear|kaan|awaaz|awaz|voice|engine|mic|speech|model)`,
    String.raw`which\s+(?:ear|speech engine|voice engine|stt|tts|listening engine|speaking engine)`,
    String.raw`(?:my|your|her|friday'?s)\s+(?:ears?|speech engines?|voice engines?|voice stack|listening stack)`,
    String.raw`(?:speech|voice|listening|speaking)\s+(?:engines?|stack|pipeline)`,
    String.raw`(?:ears?|voices?)\s+(?:installed|ready|available|connected|loaded)`,
    String.raw`(?:sarvam|kokoro|supertonic|moonshine|parakeet|whisper|groq|deepgram)\s+(?:connected|installed|ready|working|kyun|kaam|nahi|not)`,
    String.raw`(?:kokoro|sarvam)\s+kyun`,
    String.raw`windows speech`,
    String.raw`cloud (?:voice|ears?)`,
    String.raw`realtime voice`,
    String.raw`\b(?:stt|tts)\b`,
    String.raw`(?:speech|text) to (?:text|speech)`,
  ].join("|"),
  "i",
);

export function voiceEnginesRequested(text: string): boolean {
  return LOOK.test(String(text || ""));
}

export function shouldAttachVoiceExtra(prompt: string): boolean {
  const text = String(prompt || "").trim();
  if (!text) return false;
  return voiceEnginesRequested(text);
}

export type VoiceObservation = { readOnly: true; spawned: false; extra: string };

export function observeVoiceEngines(): VoiceObservation {
  return { readOnly: true, spawned: false, extra: formatVoiceExtra() };
}
