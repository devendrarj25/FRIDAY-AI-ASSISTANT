import { useMemo, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { modelLive, useModelLive } from "@/lib/friday/model-live";
import { useModels } from "@/lib/friday/use-models";
import { useSharedVoiceStatus } from "@/lib/friday/use-shared-voice-status";
import { currentVoiceHealth } from "@/lib/friday/voice-health";
import { modelById } from "@/lib/friday/model-catalog";
import { VOICE_MODEL_IDS } from "@/lib/friday/models-engine";
import { voiceStackLines } from "@/lib/friday/voice-stack";
import { ModelPanel } from "./ModelPanel";

/**
 * Block "stack" (Voice > Manage): Auto mode's ears and voice, line by line, next to the files they use.
 * Re-reading asks the session for its live voice state again.
 */
export function VoiceStackLive() {
  const live = useModelLive();
  const modelsState = useModels();
  const sharedVoice = useSharedVoiceStatus();
  const [voiceTick, setVoiceTick] = useState(0);
  const voice = useMemo(
    () =>
      voiceStackLines({
        health: currentVoiceHealth(),
        speechAssigned: modelsState.routing.speech,
        installed: Object.fromEntries(
          VOICE_MODEL_IDS.map((id) => [
            modelById.get(id)?.name ?? id,
            Boolean(modelsState.installed[id]),
          ]),
        ),
      }),
    // voiceTick forces a re-read of the session's live state; the stores do the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [modelsState.installed, modelsState.routing.speech, live.at, voiceTick],
  );
  return (
    <ModelPanel
      title="Voice stack (live)"
      hint="Auto mode's ears and voice, next to the files they use"
      actions={
        <Button
          size="sm"
          variant="ghost"
          title="Re-read the voice state"
          aria-label="Re-read the voice state"
          onClick={() => {
            setVoiceTick((n) => n + 1);
            sharedVoice.refresh();
            void modelLive.refresh();
          }}
        >
          <RotateCcw className="size-3.5" />
        </Button>
      }
    >
      <ul className="space-y-1 text-sm" data-voice-stack="">
        {voice.map((line) => (
          <li key={line.label} className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <span className="text-muted-foreground">{line.label}: </span>
              {line.value}
            </span>
            <StatusPill label={line.status} tone={line.tone} />
          </li>
        ))}
      </ul>
    </ModelPanel>
  );
}
