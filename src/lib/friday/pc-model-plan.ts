/**
 * FRIDAY · who speaks and who writes on this PC, for the pages and the prompt (renderer).
 *
 * The main process plans it once from the measured hardware (electron/setup-plan.cjs, `models:pc-plan`). Two readers
 * here: the Models page, which shows the brain of each role and the better one this install could still fetch, and the
 * spoken prompt, which is shorter on a PC that reads its prompt on the processor. Asked for on first use and again when
 * the list of models changes; nothing is polled and nothing downloads.
 */
import { modelRegistry } from "./model-registry";
import type { PcModelPlan } from "./model-routing-contract";

type PlanBridge = {
  pcModelPlan?: () => Promise<PcModelPlan>;
  prewarmModel?: (payload: { trigger: "chat-focus"; ids?: string[] }) => Promise<unknown>;
};
const bridge = (): PlanBridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: PlanBridge }).friday ?? null);

/** One ask for a spell of typing: the main process decides whether the PC may load now, and how long it must have rested. */
const TYPING_SPELL_MS = 60_000;
let askedToWarm = Number.NEGATIVE_INFINITY;

/**
 * The cursor is in the chat box, or its first letter was typed: the model he writes with loads now, so the first answer
 * is not a cold start. Costs nothing when it is loaded, on a PC that runs no warm-ups, or while voice needs the card.
 */
export function warmForTyping(now: number = Date.now()): boolean {
  const ask = bridge()?.prewarmModel;
  if (!ask || now - askedToWarm < TYPING_SPELL_MS) return false;
  askedToWarm = now;
  void ask({ trigger: "chat-focus" })?.catch?.(() => undefined);
  return true;
}

/** A first spoken word later than this (estimated) means the prompt itself is most of the wait. */
export const SLOW_FIRST_WORD_MS = 3_000;

class PcModelPlanStore {
  private plan: PcModelPlan | null = null;
  private asked = false;
  private busy = false;
  private listeners = new Set<() => void>();
  private seen = "";

  getSnapshot = (): PcModelPlan | null => {
    this.start();
    return this.plan;
  };

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    this.start();
    return () => this.listeners.delete(fn);
  };

  private start() {
    if (this.asked || !bridge()?.pcModelPlan) return;
    this.asked = true;
    void this.refresh();
    modelRegistry.subscribe(() => {
      const local = modelRegistry
        .getSnapshot()
        .models.filter((m) => m.type === "local" && m.available)
        .map((m) => m.id)
        .sort()
        .join("|");
      if (local === this.seen) return;
      this.seen = local;
      void this.refresh();
    });
  }

  refresh = async (): Promise<void> => {
    const ask = bridge()?.pcModelPlan;
    if (!ask || this.busy) return;
    this.busy = true;
    try {
      const next = await ask();
      if (next && typeof next === "object") {
        this.plan = next;
        this.listeners.forEach((fn) => fn());
      }
    } catch {
      /* the plan is a help; without it the normal prompt and an empty card stand */
    } finally {
      this.busy = false;
    }
  };

  /** True when the brain that speaks here reads its prompt slowly (on the processor, or measured by the plan as slow). */
  slowVoice = (): boolean => {
    const plan = this.getSnapshot();
    if (!plan?.ok || !plan.voice?.inUse) return false;
    return plan.voice.device === "cpu" || (plan.voice.firstWordMs ?? 0) > SLOW_FIRST_WORD_MS;
  };
}

export const pcModelPlan = new PcModelPlanStore();
