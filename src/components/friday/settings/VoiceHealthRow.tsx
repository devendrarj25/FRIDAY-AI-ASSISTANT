import { useMemo } from "react";
import { Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import {
  fixEverythingState,
  healthRows,
  type HealthTone,
} from "@/components/friday/settings/voice-settings-model";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { useListening } from "@/lib/friday/use-listening";
import { usePreferences } from "@/lib/friday/use-preferences";
import { speakingNowWith } from "@/lib/friday/voice-library";

const TONE: Record<HealthTone, "accent" | "warning" | "destructive" | "muted"> = {
  ok: "accent",
  working: "warning",
  problem: "destructive",
  idle: "muted",
};
const TONE_WORD: Record<HealthTone, string> = {
  ok: "OK",
  working: "Getting ready",
  problem: "Needs a look",
  idle: "Idle",
};

/**
 * The top of Settings > Voice: the ear, the voice, the microphone and the wake word in four plain rows, and one
 * "Fix everything" button that runs the single repair path (`assistantMode.fixVoice()`), the same one the Auto bar and
 * the ear panel use. It only reads state; the microphone is opened by Auto mode alone.
 */
export function VoiceHealthRow() {
  const prefs = usePreferences();
  const listening = useListening();
  const slice = useAssistantSlice(
    (state) =>
      `${state.mode}|${state.repair.running ? 1 : 0}|${state.repair.step}|${state.repair.defects.length}|${state.mic.available ? 1 : 0}|${state.mic.reason ?? ""}|${state.mic.deviceLabel ?? ""}|${state.wakeEngine.ready ? 1 : 0}|${state.wakeEngine.engine}|${state.wakeEngine.reason ?? ""}|${state.handsFree ? 1 : 0}|${state.tts.lastError ?? ""}|${state.tts.lastSpokenAt ?? 0}`,
  );
  const state = assistantMode.getSnapshot();
  const rows = useMemo(() => {
    const now = speakingNowWith();
    return healthRows({
      listening,
      mic: {
        available: state.mic.available,
        reason: state.mic.reason,
        deviceLabel: state.mic.deviceLabel,
      },
      voice: {
        line: now.line,
        spokenYet: now.engine !== null,
        lastError: state.tts.lastError,
      },
      wake: {
        ready: state.wakeEngine.ready,
        engine: state.wakeEngine.engine,
        reason: state.wakeEngine.reason,
        wakeWord: prefs.voice.wakeWord || "friday",
        needed: !state.handsFree,
      },
    });
    // `slice` changes exactly when one of the facts above could.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening, slice, prefs.voice.wakeWord]);
  const problems = rows.filter((row) => row.tone === "problem").length;
  const fix = fixEverythingState({
    auto: state.mode === "auto",
    running: state.repair.running,
    step: state.repair.step,
    problems,
  });

  return (
    <HudPanel title="Voice health" hint="ear, voice, microphone, wake word">
      <div className="space-y-2" data-testid="voice-health-row">
        <ul className="grid gap-2 sm:grid-cols-2">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex items-start justify-between gap-2 rounded-ctl border border-border p-2"
            >
              <div className="min-w-0">
                <p className="label-xs text-muted-foreground">{row.label}</p>
                <p className="text-meta-sm text-foreground">{row.line}</p>
              </div>
              <span className="shrink-0 whitespace-nowrap">
                <StatusPill label={TONE_WORD[row.tone]} tone={TONE[row.tone]} />
              </span>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={fix.disabled}
            title={fix.disabled ? fix.hint : undefined}
            aria-label="Fix everything"
            onClick={() => assistantMode.fixVoice()}
          >
            <Wrench className="size-4" /> {fix.label}
          </Button>
          <p
            role="status"
            aria-live="polite"
            className="min-w-0 text-meta-sm text-muted-foreground"
          >
            {fix.hint}
          </p>
        </div>
      </div>
    </HudPanel>
  );
}
