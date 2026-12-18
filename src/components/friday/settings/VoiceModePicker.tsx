import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingState, SegmentedControl, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  sanitizeCloudPrefs,
  cloudPrefsForMode,
} from "@/lib/friday/voice-engine/voice-cloud-settings";
import {
  ENGINE_MODE_PICKS,
  modeSummary,
  stageMode,
  type EngineMode,
  type VoiceStage,
} from "@/lib/friday/voice-engine/voice-mode";
import { modeRows, type ModeRow } from "@/lib/friday/voice-engine/voice-choices";
import { waitingPaidLine } from "@/lib/friday/voice-engine/heard-answered";
import type { VoiceModeState } from "@/lib/friday/use-voice-mode-status";

const MODE_LABEL: Record<EngineMode, string> = {
  auto: "Auto",
  local: "Local",
  cloud: "Cloud",
  hybrid: "Hybrid",
};

const ROW_TONE: Record<
  ModeRow["state"],
  { label: string; tone: "primary" | "accent" | "warning" | "muted" }
> = {
  "in-use": { label: "In use", tone: "accent" },
  ready: { label: "Ready", tone: "primary" },
  missing: { label: "Missing", tone: "muted" },
  blocked: { label: "Blocked", tone: "warning" },
};

/**
 * Settings > Voice: where speech may be heard and where it may be spoken (Auto, Local, Cloud, Hybrid, one choice for
 * each stage) and the live state of every ear and voice behind them. The modes are stored in `voice.earMode` and
 * `voice.speakerMode`; each only narrows what the cloud gates already allow, and privacy mode and sensitive lines
 * stay on this PC in every mode, with the reason shown. A row says Missing only when a file or
 * package is really not there, and Blocked carries the plain reason.
 */
export function VoiceModePicker({
  state,
  onRetry,
  onChanged,
}: {
  state: VoiceModeState;
  onRetry: () => void;
  onChanged: () => void;
}) {
  const prefs = usePreferences();
  const earMode = stageMode(prefs.voice, "ear");
  const speakerMode = stageMode(prefs.voice, "speaker");
  const rows = state.phase === "ready" ? modeRows(state.status, prefs.voice) : [];

  const pick = (stage: VoiceStage, next: EngineMode) => {
    preferences.setVoice({
      ...(stage === "ear" ? { earMode: next } : { speakerMode: next }),
      cloudVoice: cloudPrefsForMode(sanitizeCloudPrefs(prefs.voice.cloudVoice), next),
    });
    onChanged();
  };

  const stayed = state.phase === "ready" ? state.status.stayedLocal : undefined;

  return (
    <section aria-label="Voice mode" className="space-y-2">
      {(
        [
          ["ear", "Listening", earMode],
          ["speaker", "Speaking", speakerMode],
        ] as const
      ).map(([stage, title, value]) => (
        <div key={stage} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="label-xs text-muted-foreground">{title} mode</p>
            <p className="text-meta-sm text-muted-foreground">{modeSummary(value)}</p>
            {stayed?.[stage] ? (
              <p role="status" className="text-meta-sm text-warning">
                {stayed[stage]}
              </p>
            ) : null}
            {state.phase === "ready" && waitingPaidLine(state.status, stage) ? (
              <p role="status" className="text-meta-sm text-muted-foreground">
                {waitingPaidLine(state.status, stage)}
              </p>
            ) : null}
          </div>
          <SegmentedControl
            label={`${title} mode`}
            value={value}
            options={ENGINE_MODE_PICKS.map((id) => ({ id, label: MODE_LABEL[id] }))}
            onChange={(next) => pick(stage, next)}
          />
        </div>
      ))}

      {state.phase === "loading" ? (
        <LoadingState label="Reading the ears and voices…" rows={2} />
      ) : null}
      {state.phase === "error" ? (
        <ErrorState
          title="The voice status could not be read"
          error={state.error}
          onRetry={onRetry}
        />
      ) : null}
      {state.phase === "offline" ? (
        <p role="status" className="text-meta-sm text-muted-foreground">
          The live state of each ear and voice is read by the FRIDAY desktop app. The mode you pick
          is saved here and applies when it runs.
        </p>
      ) : null}

      {state.phase === "ready" ? (
        <>
          {state.status.privacyMode ? (
            <p role="status" className="text-meta-sm text-warning">
              Privacy mode is on: speech stays on this PC in every mode.
            </p>
          ) : null}
          <ul className="grid gap-1 sm:grid-cols-2" aria-label="Ears and voices">
            {rows.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between gap-2 rounded-ctl border border-border bg-surface px-2.5 py-1.5"
              >
                <span className="min-w-0">
                  <span className="block truncate text-xs text-foreground">{row.label}</span>
                  <span className="block truncate text-meta-sm text-muted-foreground">
                    {row.detail}
                  </span>
                </span>
                <StatusPill label={ROW_TONE[row.state].label} tone={ROW_TONE[row.state].tone} />
              </li>
            ))}
          </ul>
          {state.status.hiddenLanes > 0 ? (
            <p className="text-meta-sm text-muted-foreground">
              {state.status.hiddenLanes} cloud lane{state.status.hiddenLanes === 1 ? "" : "s"} that
              cost money or have no free-allowance proof stay hidden until paid access is on.
            </p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={onRetry}
            title="Read the ears and voices again"
          >
            <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
            Refresh status
          </Button>
        </>
      ) : null}
    </section>
  );
}
