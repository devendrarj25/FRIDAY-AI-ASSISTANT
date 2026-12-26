import { useCallback, useEffect, useRef, useState } from "react";
import { desktopApi, type VoiceModeStatus } from "./desktop";

export type VoiceModeState =
  | { phase: "loading" }
  | { phase: "offline" }
  | { phase: "error"; error: unknown }
  | { phase: "ready"; status: VoiceModeStatus };

/** One read of the main process; a rejected or not-ok answer is an error state, a missing bridge is the browser preview. */
async function readStatus(): Promise<VoiceModeState> {
  const read = desktopApi()?.voiceModeStatus;
  if (!read) return { phase: "offline" };
  try {
    const status = await read();
    return status?.ok
      ? { phase: "ready", status }
      : { phase: "error", error: new Error("The voice status was not available.") };
  } catch (error) {
    return { phase: "error", error };
  }
}

/**
 * The live rows of the voice mode page: what the main process says about the cloud lanes and the local ears and
 * voices. Read once on open and again on `refresh` (the Retry button, a saved mode change); never on a timer.
 */
export function useVoiceModeStatus() {
  const [state, setState] = useState<VoiceModeState>({ phase: "loading" });
  const live = useRef(true);

  /** Reads again; true when the answer came, so a button can say so. */
  const refresh = useCallback((): Promise<boolean> => {
    // A page that already shows rows keeps them while it reads again; only a failed or empty page shows loading.
    setState((now) => (now.phase === "ready" ? now : { phase: "loading" }));
    return readStatus().then((next) => {
      if (live.current) setState(next);
      return next.phase === "ready";
    });
  }, []);

  useEffect(() => {
    live.current = true;
    void readStatus().then((next) => {
      if (live.current) setState(next);
    });
    return () => {
      live.current = false;
    };
  }, []);

  return { state, refresh };
}
