import { SegmentedControl } from "@/components/friday/ui";
import { usePreferences } from "@/lib/friday/use-preferences";
import { waitingPaidLine } from "@/lib/friday/voice-engine/heard-answered";
import type { EngineMode } from "@/lib/friday/voice-engine/voice-mode";
import { voicePartsOf, type VoicePart } from "@/lib/friday/voice-engine/voice-setup";
import type { VoiceModeStatus } from "@/lib/friday/desktop";
import { useVoiceSetup } from "./use-voice-setup";

const TITLE: Record<VoicePart, string> = {
  ear: "Listening mode",
  brain: "Brain for voice mode",
  speaker: "Speaking mode",
};

const LINE: Record<VoicePart, Partial<Record<EngineMode, string>>> = {
  ear: {
    auto: "This PC hears you; the cloud helps only while its ear loads or failed.",
    local: "Your voice never leaves this PC.",
    cloud: "A cloud ear hears you first; this PC takes over when it cannot.",
    hybrid: "This PC hears you; a clip that was hard to hear goes to the cloud.",
  },
  brain: {
    auto: "Spoken turns follow your model choice.",
    local: "Spoken turns are answered by this PC's models only.",
    cloud: "Spoken turns are answered in the cloud; this PC takes over when no model there may.",
    hybrid: "This PC's models first, the cloud behind them.",
  },
  speaker: {
    auto: "She speaks with the voice of this PC.",
    local: "Her words are never sent anywhere to be spoken.",
    cloud: "A cloud voice speaks; the voice of this PC takes over when it cannot.",
    hybrid: "The voice of this PC first, a cloud voice where it cannot.",
  },
};

/**
 * Where one part of a voice turn runs: hearing, the brain or speaking, each Auto, PC or Cloud. The same row stands in
 * the cards of Models > Voice and under Custom in Settings > Voice, and it writes through the one setup function, so a
 * cloud choice opens what it needs and asks first. A stored Hybrid of a single part stays on offer while it is stored.
 */
export function StageModeControl({
  stage,
  status = null,
  keys,
  onChanged,
}: {
  stage: VoicePart;
  status?: VoiceModeStatus | null;
  keys: Record<string, boolean>;
  onChanged: () => void;
}) {
  const voice = usePreferences().voice;
  const value = voicePartsOf(voice)[stage];
  const title = TITLE[stage];
  const choose = useVoiceSetup(keys, onChanged);
  const waiting = stage === "brain" ? null : waitingPaidLine(status, stage);
  const options: { id: EngineMode; label: string }[] = [
    { id: "auto", label: "Auto" },
    { id: "local", label: "PC" },
    { id: "cloud", label: "Cloud" },
    ...(value === "hybrid" ? [{ id: "hybrid" as const, label: "Hybrid" }] : []),
  ];
  return (
    <div className="space-y-1" data-stage-mode={stage}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="label-xs text-muted-foreground">{title}</span>
        <SegmentedControl
          label={title}
          value={value}
          options={options}
          onChange={(next) => {
            if (next === "hybrid") return;
            void choose({ mode: "custom", parts: { [stage]: next } }, `${title}: Cloud?`);
          }}
        />
      </div>
      <p className="text-meta-sm text-muted-foreground">{LINE[stage][value]}</p>
      {waiting ? (
        <p role="status" className="text-meta-sm text-muted-foreground">
          {waiting}
        </p>
      ) : null}
    </div>
  );
}
