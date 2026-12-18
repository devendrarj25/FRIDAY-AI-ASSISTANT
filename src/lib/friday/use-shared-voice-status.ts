import { useCallback, useEffect, useSyncExternalStore } from "react";
import { desktopApi } from "./desktop";
import type { VoiceModeState } from "./use-voice-mode-status";

/**
 * One read of the voice mode status shared by every part of the Models page that shows it (the strip's Ear and Voice
 * tiles and the Needs-attention row), so the main process is asked once, not once per part. Read when the first part
 * mounts and again on `refresh`; never on a timer. A missing bridge is the browser preview (`offline`).
 */
let snapshot: VoiceModeState = { phase: "loading" };
const listeners = new Set<() => void>();
let inFlight: Promise<void> | null = null;

const emit = (next: VoiceModeState) => {
  snapshot = next;
  listeners.forEach((fn) => fn());
};

function read(): Promise<void> {
  const call = desktopApi()?.voiceModeStatus;
  if (!call) {
    emit({ phase: "offline" });
    return Promise.resolve();
  }
  inFlight ||= call()
    .then((status) =>
      emit(
        status?.ok
          ? { phase: "ready", status }
          : { phase: "error", error: new Error("The voice status was not available.") },
      ),
    )
    .catch((error) => emit({ phase: "error", error }))
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useSharedVoiceStatus() {
  const state = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
  useEffect(() => {
    // The first part to mount reads; the others join the same state.
    if (snapshot.phase === "loading" || snapshot.phase === "offline") void read();
  }, []);
  const refresh = useCallback(() => void read(), []);
  return { state, refresh };
}

/** Tests start each case from a clean state. */
export function resetSharedVoiceStatusForTest() {
  snapshot = { phase: "loading" };
  inFlight = null;
  listeners.clear();
}
