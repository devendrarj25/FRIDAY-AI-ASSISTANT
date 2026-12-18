import { useEffect, useSyncExternalStore } from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { limitsWarning, type BudgetRead } from "@/lib/friday/models-limits";
import { useClock } from "./use-clock";
import { useBilling } from "@/lib/friday/use-billing";

/**
 * The spending cap as the router reports it (`models:budget`): whether paid answers are still allowed under it, and why.
 * The router exposes the verdict, not an amount, so the page shows the verdict and never a made-up figure. One store,
 * read again when the billing record changes: no timer.
 */
export type BudgetSnapshot = {
  phase: "idle" | "loading" | "ready" | "error" | "offline";
  budget: BudgetRead | null;
  error: string | null;
};

let snap: BudgetSnapshot = { phase: "idle", budget: null, error: null };
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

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
    return () => {
      listeners.delete(fn);
    };
  },
  load,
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
