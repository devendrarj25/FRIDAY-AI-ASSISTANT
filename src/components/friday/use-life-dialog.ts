import { useRef, useState } from "react";
import { toast } from "sonner";
import { desktopApi } from "@/lib/friday/desktop";
import { lifecycleConfirmLines, type LifecyclePreview } from "@/lib/friday/app-control";

type LifeMode = "restart" | "shutdown";
type LifeResult = { ok?: boolean; error?: string; reason?: string } | undefined;

/**
 * The sidebar's Restart and Shutdown confirm: ask (one preview call in flight), show what is running, and on
 * confirm call the desktop app. A refused or failed call puts the dialog back to ready, with a notice, so the
 * buttons are never left disabled.
 */
export function useLifeDialog() {
  const [lifeMode, setLifeMode] = useState<LifeMode | null>(null);
  const [lifeLines, setLifeLines] = useState<string[]>([]);
  const [lifeBusy, setLifeBusy] = useState(false);
  const [lifeAsking, setLifeAsking] = useState(false);

  // A ref as well as state: two calls in the same tick both see the old state, only the ref is already set.
  const asking = useRef(false);

  const askLife = async (mode: LifeMode) => {
    if (lifeBusy || lifeAsking || asking.current) return;
    asking.current = true;
    setLifeAsking(true);
    try {
      const api = desktopApi();
      const preview = (await api?.lifecyclePreview?.()) ?? ({} as LifecyclePreview);
      setLifeLines(lifecycleConfirmLines(preview));
      setLifeMode(mode);
    } catch {
      setLifeLines(lifecycleConfirmLines({} as LifecyclePreview));
      setLifeMode(mode);
    } finally {
      asking.current = false;
      setLifeAsking(false);
    }
  };

  const confirmLife = async () => {
    if (!lifeMode || lifeBusy) return;
    const api = desktopApi();
    const call =
      lifeMode === "shutdown"
        ? api?.shutdownApp?.("Shutdown requested from the sidebar.")
        : (api?.restartApp ?? api?.confirmRestart)?.("Restart requested from the sidebar.");
    if (!call) {
      toast.error("This is only available in the desktop app.");
      return;
    }
    setLifeBusy(true);
    try {
      const result = (await call) as unknown as LifeResult;
      if (result && result.ok === false) {
        toast.error(result.error || result.reason || "FRIDAY could not do that. Try again.");
        setLifeBusy(false);
      }
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : "FRIDAY could not do that. Try again.",
      );
      setLifeBusy(false);
    }
  };

  const cancelLife = () => {
    if (!lifeBusy) setLifeMode(null);
  };

  return { lifeMode, lifeLines, lifeBusy, lifeAsking, askLife, confirmLife, cancelLife };
}
