import { SegmentedControl } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { preferences, type VoicePreferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  applyVoiceSetup,
  voiceModeOf,
  VOICE_MODES,
  type VoiceModeName,
} from "@/lib/friday/voice-engine/voice-setup";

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
 * is read from those three and never stored again, so it says Custom as soon as they differ. Anything that sends his
 * voice out asks for his yes first.
 */
export function VoiceRunsOn({
  keys,
  onChanged,
}: {
  /** Which provider keys are saved (names only, never a key). */
  keys: Record<string, boolean>;
  onChanged: () => void;
}) {
  const voice = usePreferences().voice;
  const mode = voiceModeOf(voice);
  const pick = async (next: VoiceModeName) => {
    // Custom is what the three cards say; there is nothing to write for it.
    if (next === "custom" || next === mode) return;
    let setup = applyVoiceSetup(voice, { mode: next }, { keys });
    if (!setup.ok) {
      const yes = await askConfirm({
        title: `Use ${LABEL[next]} for voice?`,
        lines: [setup.ask.line],
        confirmLabel: setup.ask.yes,
        cancelLabel: setup.ask.no,
      });
      if (!yes) return;
      setup = applyVoiceSetup(voice, { mode: next }, { keys, consent: true });
    }
    if (!setup.ok) return;
    preferences.setVoice(setup.patch as Partial<VoicePreferences>);
    onChanged();
  };
  return (
    <div className="space-y-1" data-voice-runs-on={mode}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="label-xs text-primary/80">Voice runs on</span>
        <SegmentedControl
          label="Voice runs on"
          value={mode}
          options={VOICE_MODES.map((id) => ({ id, label: LABEL[id] }))}
          onChange={(next) => void pick(next)}
        />
      </div>
      <p className="text-meta-sm text-muted-foreground">{LINE[mode]}</p>
      {voice.privacyMode === true && mode !== "local" ? (
        <p role="status" className="text-meta-sm text-warning">
          Privacy mode is on: speech stays on this PC in every mode.
        </p>
      ) : null}
    </div>
  );
}
