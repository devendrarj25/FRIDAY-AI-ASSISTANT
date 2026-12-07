import { useEffect, useState } from "react";
import { type BootProgressEvent } from "@/lib/friday/desktop";

type Bridge = { onBootProgress?: (cb: (e: BootProgressEvent) => void) => () => void };

/**
 * One small, non-blocking line while the background start-up stages (plugins, engines, models) finish after FRIDAY is
 * ready. It never takes a click and goes away on its own when the last stage is done. Mounted after the boot screen.
 */
export default function BackgroundStartupNote() {
  const [left, setLeft] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => {
    const bridge = (window as unknown as { friday?: Bridge }).friday;
    return bridge?.onBootProgress?.((event) => {
      const total = Number(event?.backgroundTotal ?? 0);
      const done = Number(event?.backgroundDone ?? 0);
      setLeft(total > 0 && done < total ? { done, total } : null);
    });
  }, []);
  if (!left) return null;
  return (
    <div
      className="pointer-events-none fixed bottom-2 left-2 z-40 rounded-full bg-muted px-3 py-1 text-meta text-muted-foreground"
      role="status"
      aria-live="polite"
    >
      Finishing background start-up ({left.done}/{left.total})
    </div>
  );
}
