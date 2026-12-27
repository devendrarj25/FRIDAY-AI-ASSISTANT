import { useEffect, useSyncExternalStore } from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { limitsWarning, type BudgetRead } from "@/lib/friday/models-limits";
import { useClock } from "./use-clock";
import { useBilling } from "@/lib/friday/use-billing";

/**
 * The spending cap as the main process reports it (`models:budget`): the caps, what was counted, whether paid answers are
 * still allowed and why. The page shows that and never a figure of its own. One store, read again when the billing
 * record changes and told of every counted call: no timer.
 */
export type BudgetSnapshot = {
  phase: "idle" | "loading" | "ready" | "error" | "offline";
  budget: BudgetRead | null;
  error: string | null;
};

let snap: BudgetSnapshot = { phase: "idle", budget: null, error: null };
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();
let stopListening: (() => void) | null = null;

function publish(next: Partial<BudgetSnapshot>) {
  snap = { ...snap, ...next };
  listeners.forEach((fn) => fn());
}

async function load(): Promise<void> {
  const api = desktopApi();
  if (!api?.modelBudget) {
    publish({ phase: "offline", budget: null, error: null });
    return;
  }
  if (inFlight) return inFlight;
  if (snap.phase !== "ready") publish({ phase: "loading", error: null });
  inFlight = (async () => {
    try {
      const budget = await api.modelBudget!();
      publish({ phase: "ready", budget, error: null });
    } catch (error) {
      publish({ phase: "error", error: error instanceof Error ? error.message : String(error) });
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

export const budgetStore = {
  getSnapshot: (): BudgetSnapshot => snap,
  subscribe(fn: () => void) {
    listeners.add(fn);
    stopListening ??=
      desktopApi()?.onModelBudgetChanged?.((budget) => {
        publish({ phase: "ready", budget, error: null });
      }) ?? null;
    return () => {
      listeners.delete(fn);
      if (listeners.size === 0) {
        stopListening?.();
        stopListening = null;
      }
    };
  },
  load,
  /** Write the caps and show what the main process kept. Throws its reason when it refused them. */
  async setCaps(caps: {
    perDayUsd: number | null;
    perMonthUsd: number | null;
  }): Promise<BudgetRead> {
    const set = desktopApi()?.setModelBudget;
    if (!set) throw new Error("the desktop app is not connected");
    const budget = await set(caps);
    publish({ phase: "ready", budget, error: null });
    return budget;
  },
  reset() {
    snap = { phase: "idle", budget: null, error: null };
    inFlight = null;
  },
};

/** The budget, read once when a block mounts and again whenever the billing record changes. */
export function useBudget(): BudgetSnapshot & { reload: () => void } {
  const { billing } = useBilling();
  const key = `${billing.paidAccess}|${billing.killSwitch}|${billing.grantScope}|${billing.grantUntil}`;
  const value = useSyncExternalStore(
    budgetStore.subscribe,
    budgetStore.getSnapshot,
    budgetStore.getSnapshot,
  );
  useEffect(() => {
    void budgetStore.load();
  }, [key]);
  return { ...value, reload: () => void budgetStore.load() };
}

/**
 * The reason the Limits tab shows its warning dot (paid access on, the kill switch on, or the cap reached), or
 * undefined when nothing needs attention. The page shell reads it for the tab badge.
 */
export function useLimitsWarning(): string | undefined {
  const { billing } = useBilling();
  const { budget } = useBudget();
  const now = useClock(billing.grantUntil);
  return limitsWarning(billing, budget, now);
}
