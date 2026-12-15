/**
 * FRIDAY · how the ear's repair is paced and counted (pure).
 *
 * Three rules, so one slow download cannot use up the repair budget and a spent budget does not mean "never again":
 *   1. The heal budget counts COMPLETED attempts that failed with a typed cause. Work that is still going (a fetch, a
 *      load), a crash-loop hold that is in the future, and a fault that names no known class are never counted.
 *   2. After "Needs you" a slow, free, local probe keeps looking (60 s, then every 5 minutes), so the ear comes back by
 *      itself when the network or the file comes back. The owner's own press is never refused for a spent budget.
 *   3. A cause that cannot change on its own is not retried by the clock: the probe waits for the cause to change
 *      (a key saved, a model installed, a setting changed) or for the owner.
 */
import type { HealClass } from "./voice-heal";

/** The slow probe steps after "Needs you": one minute, then five minutes for ever. */
export const SLOW_PROBE_MS = [60_000, 300_000] as const;

/** Milliseconds before the next slow probe; `step` is how many probes already ran. */
export function slowProbeDelayMs(step: number): number {
  const at = Number.isFinite(step) && step > 0 ? Math.floor(step) : 0;
  return SLOW_PROBE_MS[Math.min(at, SLOW_PROBE_MS.length - 1)] as number;
}

export type AttemptFacts = {
  /** The fault text named a known heal class (not "none"). */
  cause: HealClass | "none";
  /** A fetch, install or load is still running: nothing has completed yet. */
  inFlight: boolean;
  /** The crash-loop breaker or hold is open until this time (ms since the epoch), or 0. */
  holdUntil?: number;
  now: number;
  /** The owner pressed a button: that is a try of their own, handled by the press rule, not counted here. */
  press?: boolean;
};

/** Whether this failure may spend one of the class's attempts. */
export function countsAsFailedAttempt(facts: AttemptFacts): boolean {
  if (facts.press) return false;
  if (facts.cause === "none") return false;
  if (facts.inFlight) return false;
  if (typeof facts.holdUntil === "number" && facts.holdUntil > facts.now) return false;
  return true;
}

/** Causes the clock cannot mend: a slow probe would only repeat the same failure, so it waits for a change. */
const WAITS_FOR_CHANGE: ReadonlySet<HealClass> = new Set<HealClass>([
  "stt-dependency-incompatible",
]);

/** Whether the slow probe should be scheduled after the budget handed this class to the owner. */
export function slowProbeAllowed(cause: HealClass | "none"): boolean {
  return cause !== "none" && !WAITS_FOR_CHANGE.has(cause);
}

/**
 * The marker `awaitSttWarm` watches: a counter that moves with every distinct progress event while a model is being
 * fetched, and null when nothing is. A percent that stays put while bytes arrive still moves it, because the byte line
 * ("0.4 of 1.6 GB") is part of the signature.
 */
export function createProgressMarker(): {
  note: (event: { stage: string; percent: number | null; detail: string } | null) => void;
  read: () => number | null;
} {
  let ticks = 0;
  let signature = "";
  let active = false;
  return {
    note(event) {
      if (!event || (event.stage !== "download" && event.stage !== "install")) {
        active = false;
        signature = "";
        return;
      }
      const next = `${event.stage}|${event.percent ?? ""}|${event.detail}`;
      active = true;
      if (next !== signature) {
        signature = next;
        ticks += 1;
      }
    },
    read: () => (active ? ticks : null),
  };
}
