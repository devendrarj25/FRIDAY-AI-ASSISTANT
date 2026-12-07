import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { wiringPanel } from "@/lib/friday/wiring-panel";

const WiringVisualizerHost = lazy(() =>
  import("@/components/friday/WiringVisualizer").then((m) => ({ default: m.WiringVisualizerHost })),
);

/**
 * The wiring panel, loaded the first time it opens. Until then the shell holds only the small open or closed state,
 * so the wiring chart and the engines it probes stay out of the first bundle. After the first open it stays mounted
 * (its dialog keeps its own animation and focus handling).
 */
export function WiringVisualizerLazy() {
  const open = useSyncExternalStore(
    wiringPanel.subscribe,
    () => wiringPanel.getSnapshot().open,
    () => false,
  );
  const [everOpened, setEverOpened] = useState(false);
  if (open && !everOpened) setEverOpened(true);
  if (!everOpened) return null;
  return (
    <Suspense fallback={null}>
      <WiringVisualizerHost />
    </Suspense>
  );
}
