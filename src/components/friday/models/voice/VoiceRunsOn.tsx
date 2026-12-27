import { useState, type ReactNode } from "react";
import { SegmentedControl } from "@/components/friday/ui";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  voiceModeOf,
  VOICE_MODES,
  type VoiceModeName,
} from "@/lib/friday/voice-engine/voice-setup";
import { useVoiceSetup } from "./use-voice-setup";

const LABEL: Record<VoiceModeName, string> = {
  auto: "Auto",
  local: "Local",
  cloud: "Cloud",
  hybrid: "Hybrid",
  custom: "Custom",
};

const LINE: Record<VoiceModeName, string> = {
  auto: "FRIDAY hears and speaks on this PC, and the brain follows your model choice.",
  local: "Everything stays on this PC.",
  cloud:
    "Hearing, thinking and speaking run in the cloud. What is not allowed there stays on this PC and says why.",
  hybrid: "This PC first, the cloud where it does better.",
  custom: "Each part has its own setting below.",
};

/**
 * Where voice runs, in one press: it sets listening, the brain and speaking together (voice-engine/voice-setup.ts). It
 * is read from those three and never stored again, so it says Custom as soon as they differ. Custom can also be pressed:
 * it opens the three rows (`parts`), which stand in the cards of Models and directly under this control in Settings.
 * Anything that sends his voice out asks for his yes first.
 */
export function VoiceRunsOn({
  keys,
  onChanged,
  parts,
}: {
  /** Which provider keys are saved (names only, never a key). */
  keys: Record<string, boolean>;
  onChanged: () => void;
  /** The three rows of Custom, for a page that does not show them anyway. */
  parts?: ReactNode;
}) {
  const voice = usePreferences().voice;
  const mode = voiceModeOf(voice);
  const [opened, setOpened] = useState(false);
  const shown = opened ? "custom" : mode;
  const choose = useVoiceSetup(keys, onChanged);
  const pick = async (next: VoiceModeName) => {
    if (next === "custom") {
      setOpened(true);
      return;
    }
    if (next === mode || (await choose({ mode: next }, `Use ${LABEL[next]} for voice?`)))
      setOpened(false);
  };
  return (
    <div className="space-y-1" data-voice-runs-on={shown}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="label-xs text-primary/80">Voice runs on</span>
        <SegmentedControl
          label="Voice runs on"
          value={shown}
          options={VOICE_MODES.map((id) => ({ id, label: LABEL[id] }))}
          onChange={(next) => void pick(next)}
        />
      </div>
      <p className="text-meta-sm text-muted-foreground">{LINE[shown]}</p>
      {voice.privacyMode === true && mode !== "local" ? (
        <p role="status" className="text-meta-sm text-warning">
          Privacy mode is on: speech stays on this PC in every mode.
        </p>
      ) : null}
      {parts && shown === "custom" ? <div className="space-y-2 pt-1">{parts}</div> : null}
    </div>
  );
}
