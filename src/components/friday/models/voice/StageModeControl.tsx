import { SegmentedControl } from "@/components/friday/ui";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { routePatch } from "@/components/friday/settings/voice-engines-model";
import { waitingPaidLine } from "@/lib/friday/voice-engine/heard-answered";
import {
  ENGINE_MODE_PICKS,
  modeSummary,
  stageMode,
  type EngineMode,
  type VoiceStage,
} from "@/lib/friday/voice-engine/voice-mode";
import { STAGE_CAPTION } from "@/lib/friday/models-voice";
import type { VoiceModeStatus } from "@/lib/friday/desktop";

const MODE_LABEL: Record<EngineMode, string> = {
  auto: "Auto",
  local: "Local",
  cloud: "Cloud",
  hybrid: "Hybrid",
};

/**
 * One stage's mode (Listening mode for the ear, Speaking mode for the voice). It reads and writes `voice.earMode` and
 * `voice.speakerMode` through the same patch Settings > Voice writes (`routePatch`), so there is one setting and one
 * implementation. A cloud lane is still behind every firewall in every mode: the mode only narrows what they allow.
 */
export function StageModeControl({
  stage,
  status,
  onChanged,
}: {
  stage: VoiceStage;
  status: VoiceModeStatus | null;
  onChanged: () => void;
}) {
  const voice = usePreferences().voice;
  const value = stageMode(voice, stage);
  const title = stage === "ear" ? "Listening" : "Speaking";
  const stayed = status?.stayedLocal?.[stage] ?? null;
  const waiting = waitingPaidLine(status, stage);
  return (
    <div className="space-y-1" data-stage-mode={stage}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="label-xs text-muted-foreground">{title} mode</span>
        <SegmentedControl
          label={`${title} mode`}
          value={value}
          options={ENGINE_MODE_PICKS.map((id) => ({ id, label: MODE_LABEL[id] }))}
          onChange={(next) => {
            preferences.setVoice(routePatch(stage, next, voice.cloudVoice));
            onChanged();
          }}
        />
      </div>
      <p className="text-meta-sm text-muted-foreground">{modeSummary(value)}</p>
      {stayed ? (
        <p role="status" className="text-meta-sm text-warning">
          {stayed}
        </p>
      ) : null}
      {waiting ? (
        <p role="status" className="text-meta-sm text-muted-foreground">
          {waiting}
        </p>
      ) : null}
      <p className="text-meta-sm text-muted-foreground">{STAGE_CAPTION}</p>
    </div>
  );
}
