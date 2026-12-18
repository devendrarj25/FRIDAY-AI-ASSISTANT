import { useCallback, useState } from "react";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { hearVoice } from "@/lib/friday/voice-engine/voice-preview";
import { engineVoiceOf } from "@/components/friday/settings/voice-identity-model";
import { usePreferences } from "@/lib/friday/use-preferences";
import { previewState, type VoiceListRow } from "@/lib/friday/models-voice";
import type { SpeakingEngineId } from "@/lib/friday/tts-ladder";

/**
 * Preview voice: speaks a short sample through the normal speaker path (`hearVoice`). It never opens the microphone and
 * it runs only while the title bar is in Auto mode and unmuted, the same rule the Settings test buttons follow; the
 * reason is read out when it is off.
 */
export function useVoicePreview() {
  const mode = useAssistantSlice((state) => state.mode);
  const muted = useAssistantSlice((state) => state.muted);
  const voice = usePreferences().voice;
  const [hearing, setHearing] = useState("");
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);

  const stateOf = useCallback(
    (row: Pick<VoiceListRow, "previewLang" | "reason">) => previewState(row, { mode, muted }),
    [mode, muted],
  );

  const hearEngine = useCallback(
    (id: string, engine: SpeakingEngineId | null, language: "hi" | "en" = "en") => {
      if (!engine) return;
      setHearing(id);
      setNote(null);
      void hearVoice(engine, engineVoiceOf(voice.engineVoices, engine, language), language)
        .then((out) => {
          if (!out.ok) setNote({ id, text: out.reason });
        })
        .catch((error: unknown) =>
          setNote({ id, text: String((error as Error)?.message || error) }),
        )
        .finally(() => setHearing(""));
    },
    [voice.engineVoices],
  );

  const hear = useCallback(
    (row: VoiceListRow) => {
      if (row.previewLang) hearEngine(row.id, row.engineKey, row.previewLang);
    },
    [hearEngine],
  );

  return { stateOf, hear, hearEngine, hearing, note };
}
