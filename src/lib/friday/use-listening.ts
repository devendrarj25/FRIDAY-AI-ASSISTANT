import { useMemo } from "react";
import { faultLanguage } from "./mic-session";
import { preferences } from "./preferences";
import { useAssistantSlice } from "./use-assistant-mode";
import { listeningFromKey, listeningKey } from "./listening-view";
import type { EarLang } from "./ear-lines";
import type { ListeningStatus } from "./voice-health";

/** The one listening status of the Auto session (see `listeningStatus`), re-read only when its words could change. */
export function useListening(): ListeningStatus {
  const key = useAssistantSlice((state) => listeningKey(state));
  return useMemo(
    () => listeningFromKey(key, faultLanguage(preferences.getSnapshot().voice) as EarLang),
    [key],
  );
}
