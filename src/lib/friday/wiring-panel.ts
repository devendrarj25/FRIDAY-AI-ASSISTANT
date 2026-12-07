/**
 * The open or closed state of the wiring panel. A module of its own so the app shell can follow it without loading
 * the wiring chart (and the engines the chart probes) before the panel is first opened.
 */

export type WiringPanelState = {
  open: boolean;
  lastResult: {
    nodeId: string;
    detail: string;
    stage: string;
    at: number;
  } | null;
};

let panel: WiringPanelState = { open: false, lastResult: null };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export const wiringPanel = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  getSnapshot: (): WiringPanelState => panel,
  open() {
    if (panel.open) return;
    panel = { ...panel, open: true };
    emit();
  },
  close() {
    if (!panel.open) return;
    panel = { ...panel, open: false };
    emit();
  },
  setLastResult(result: WiringPanelState["lastResult"]) {
    panel = { ...panel, lastResult: result };
    emit();
  },
  /** Test helper — does not persist. */
  reset() {
    panel = { open: false, lastResult: null };
    emit();
  },
};
