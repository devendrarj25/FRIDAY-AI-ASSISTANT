import { useCallback, useEffect, useState } from "react";
import { desktopApi } from "@/lib/friday/desktop";

/**
 * Whether a voiceprint is saved on this PC (a yes or no, never the print). Read once and on `refresh`, never on a
 * timer. `null` means not read yet or no desktop app to ask.
 */
export function useVoiceprint(): { enrolled: boolean | null; refresh: () => void } {
  const [enrolled, setEnrolled] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const read = desktopApi()?.voiceprintStatus;
    if (!read) return undefined;
    void read()
      .then((row) => {
        if (live) setEnrolled(row?.ok === false ? null : row?.enrolled === true);
      })
      .catch(() => {
        if (live) setEnrolled(null);
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  return { enrolled, refresh };
}
