import { useEffect, useSyncExternalStore } from "react";
import type { VoiceEnrollStatus } from "./desktop";
import { useModels } from "./use-models";
import { refreshVoiceProfile, subscribeVoiceProfile, voiceProfileSnapshot } from "./voice-profile";

/** While FRIDAY builds a saved voice again by herself, a screen that shows it looks this often. */
const BUILDING_POLL_MS = 1500;

/**
 * The saved voice profile (what is recorded and built), kept fresh while a screen shows it: read on opening, again when
 * the speaker model came or went, and while FRIDAY is building it again.
 */
export function useVoiceProfile(): VoiceEnrollStatus | null {
  const snapshot = useSyncExternalStore(subscribeVoiceProfile, voiceProfileSnapshot, () => null);
  const speakerModel = Boolean(useModels().installed["speaker-wespeaker"]);
  const building = snapshot?.profile.upgrade === "building";
  useEffect(() => {
    void refreshVoiceProfile();
  }, [speakerModel]);
  useEffect(() => {
    if (!building) return undefined;
    const timer = setInterval(() => void refreshVoiceProfile(), BUILDING_POLL_MS);
    return () => clearInterval(timer);
  }, [building]);
  return snapshot;
}
