import { useCallback, useEffect, useSyncExternalStore } from "react";
import { audioPlan } from "./voice-engine/audio-plan-live";
import { usePreferences } from "./use-preferences";
import type { AudioPlan, AudioFacts } from "./voice-engine/audio-plan";
import type { AudioTuning, TuningMeasured } from "./voice-engine/latency-tuner";

export type AudioPlanRead = {
  plan: AudioPlan;
  facts: AudioFacts;
  probe: "idle" | "reading" | "ready" | "partial";
  problems: string[];
  record: AudioTuning;
  /** The figures of this run, not yet stored. */
  measured: TuningMeasured;
  /** Read this PC again (the Retry and Re-read buttons). */
  reread: () => Promise<unknown>;
};

/**
 * The listening plan for this PC, live. It reads the PC once when the page opens (never on a timer) and again on
 * `reread`; the plan itself follows the stored picks and the facts as they change.
 */
export function useAudioPlan(): AudioPlanRead {
  usePreferences();
  useSyncExternalStore(audioPlan.subscribe, audioPlan.getVersion, audioPlan.getVersion);
  useEffect(() => {
    if (audioPlan.state().probe === "idle") void audioPlan.probe();
  }, []);
  const reread = useCallback(() => audioPlan.probe(), []);
  return {
    plan: audioPlan.plan(),
    facts: audioPlan.currentFacts(),
    probe: audioPlan.state().probe,
    problems: audioPlan.state().problems,
    record: audioPlan.record(),
    measured: audioPlan.measured(),
    reread,
  };
}
