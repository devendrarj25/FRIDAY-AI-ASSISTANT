import { useMemo } from "react";
import { usePreferences } from "./use-preferences";
import { captionText } from "./voice-engine/roman-caption";

/**
 * Spoken words in the letters he picked for captions (Roman by default). Only what stands on the screen: the ear writes
 * Hindi in Devanagari, and matching, corrections and the brain keep reading that.
 */
export function useCaptionText(text: string): string {
  const script = usePreferences().voice.captionScript;
  return useMemo(() => captionText(text, script), [text, script]);
}
