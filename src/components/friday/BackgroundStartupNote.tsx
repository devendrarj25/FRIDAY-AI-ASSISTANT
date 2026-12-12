import { useEffect, useState } from "react";
import { desktopApi } from "@/lib/friday/desktop";

/**
 * One small, non-blocking line while the background start-up stages (plugins, engines, models) finish after FRIDAY is
 * ready. It never takes a click and goes away on its own when the last stage is done. Mounted after the boot screen.
 */
export default function BackgroundStartupNote() {
  const [left, setLeft] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => {
    const bridge = desktopApi();
    let live = true;
    // Stages that began before this note mounted: counted once from the plan and the steps so far.
    void bridge?.getBootSnapshot?.().then((snapshot) => {
      if (!live || !snapshot) return;
      const behind = (snapshot.plan?.stages ?? []).filter(
        (stage) => (stage as { background?: boolean }).background,
      );
      const finished = new Set(
        (snapshot.steps ?? []).filter((step) => step.status !== "running").map((s) => s.stage),
      );
      const done = behind.filter((stage) => finished.has(stage.id)).length;
      setLeft(
        (now) =>
          now ??
          (behind.length > 0 && done < behind.length ? { done, total: behind.length } : null),
      );
    });
    const off = bridge?.onBootProgress?.((event) => {
      const total = Number(event?.backgroundTotal ?? 0);
      const done = Number(event?.backgroundDone ?? 0);
      setLeft(total > 0 && done < total ? { done, total } : null);
    });
    return () => {
      live = false;
      off?.();
    };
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
