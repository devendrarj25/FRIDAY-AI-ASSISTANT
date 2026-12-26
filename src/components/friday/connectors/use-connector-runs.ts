/** The runs of the owner's services, read again when main writes one. */
import { useCallback, useEffect, useRef, useState } from "react";
import { readConnectorRuns, type ConnectorRun } from "@/lib/friday/connector-runs";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi } from "@/lib/friday/desktop";

export { serviceOfRun, type ConnectorRun } from "@/lib/friday/connector-runs";

type Bridge = { onToolRunsChanged?: (cb: (info: unknown) => void) => () => void };

export function useConnectorRuns(enabled: boolean) {
  const [runs, setRuns] = useState<ConnectorRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      setRuns(await readConnectorRuns());
      setError(null);
    } catch (failure) {
      setError((failure as Error)?.message || "The run log could not be read.");
    }
  }, [enabled]);

  useEffect(() => deferEffect(() => void refresh()), [refresh]);
  useEffect(() => {
    const off = (desktopApi() as unknown as Bridge | null)?.onToolRunsChanged?.(() => {
      if (timer.current !== null) return;
      timer.current = window.setTimeout(() => {
        timer.current = null;
        void refresh();
      }, 400);
    });
    return () => {
      off?.();
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [refresh]);

  return { runs, error, refresh };
}
