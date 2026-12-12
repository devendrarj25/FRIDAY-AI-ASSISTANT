/**
 * FRIDAY · workflow schedule runner
 *
 * A workflow pack carries a `schedule` field ("daily 9am", "every monday", "har somvar subah 8 baje",
 * "monthly on the 5th"). This reads it with the one shared parser in speech-parse and decides, on the
 * autonomous core's own idle timer (it starts no timer of its own), which owner-enabled packs are due.
 *
 * Rules, all enforced here and not in a prompt:
 * - Only packs the owner enabled are ever considered. A pack that is off is never run.
 * - A pack seen for the first time is only given a baseline: no back-dated occurrence fires on first sight.
 *   After a gap, one run covers the missed moments, never a burst.
 * - A safe pack runs in dry-run (read-only steps only). Anything with a write or exec step, and every pack
 *   under Ask-every-time, is filed through the governance queue and runs only after the owner's yes, as the dial decides.
 * - Stop everything holds the whole pass and leaves the handled marks as they were.
 */

import { readLocalState, writeState } from "../persist";
import { lastOccurrence, parseRecurrence, type Recurrence } from "../speech-parse";
import type { WorkflowPackManifest, WorkflowRunResult } from "../brain/workflow-forge";
import type { GovAction } from "./governance";

const KEY = "friday.workflow-schedule.v1";

export type DueWorkflow = { pack: WorkflowPackManifest; rule: Recurrence; at: number };

export type SchedulePlan = {
  due: DueWorkflow[];
  /** The handled marks after this look: baselines added for packs seen for the first time. */
  handled: Record<string, number>;
};

/** Pure: which enabled packs are due at `now`, given what was already handled. */
export function planScheduledRuns(
  packs: readonly WorkflowPackManifest[],
  handled: Record<string, number>,
  now: number,
): SchedulePlan {
  const next = { ...handled };
  const due: DueWorkflow[] = [];
  for (const pack of packs) {
    if (!pack.enabled) continue;
    const rule = parseRecurrence(pack.schedule);
    if (!rule) continue;
    const at = lastOccurrence(rule, now);
    if (at === null) continue;
    const seen = next[pack.id];
    if (seen === undefined) {
      next[pack.id] = at;
      continue;
    }
    if (at > seen) due.push({ pack, rule, at });
  }
  return { due, handled: next };
}

/** True when every step is read-only. A pack that says safe but carries a write step is not safe. */
export function packIsReadOnly(pack: WorkflowPackManifest): boolean {
  return pack.risk === "safe" && pack.steps.every((step) => step.risk === "safe");
}

export type ScheduleHost = {
  list: () => Promise<WorkflowPackManifest[]>;
  run: (id: string, options: { dryRun: boolean }) => Promise<WorkflowRunResult>;
  submit: (action: GovAction & { id?: string }) => Promise<unknown>;
  has: (id: string) => boolean;
};

export type ScheduleGate = {
  halted: boolean;
  level: "strict" | "balanced" | "trusted" | "full";
};

export type ScheduleOutcome = {
  ran: string[];
  filed: string[];
  held: string;
};

export function readHandled(): Record<string, number> {
  const stored = readLocalState<Record<string, number>>(KEY);
  return stored && typeof stored === "object" ? { ...stored } : {};
}

/** One pass. Safe to call on every idle tick: nothing is due most of the time. */
export async function runDueWorkflows(
  host: ScheduleHost,
  gate: ScheduleGate,
  now: number,
  store: {
    read: () => Record<string, number>;
    write: (value: Record<string, number>) => void;
  } = { read: readHandled, write: (value) => writeState(KEY, value) },
): Promise<ScheduleOutcome> {
  const out: ScheduleOutcome = { ran: [], filed: [], held: "" };
  if (gate.halted) {
    out.held = "Stop everything is on";
    return out;
  }
  let packs: WorkflowPackManifest[];
  try {
    packs = await host.list();
  } catch {
    out.held = "workflows not readable";
    return out;
  }
  const plan = planScheduledRuns(packs, store.read(), now);
  const handled = plan.handled;
  for (const item of plan.due) {
    const { pack, at } = item;
    handled[pack.id] = at;
    if (packIsReadOnly(pack) && gate.level !== "strict") {
      try {
        const result = await host.run(pack.id, { dryRun: true });
        if (result.ok) out.ran.push(pack.name);
      } catch {
        /* a failed scheduled run is retried at the next occurrence, not in a loop */
      }
      continue;
    }
    const id = `gov:workflow-schedule:${pack.id}:${at}`;
    if (host.has(id)) continue;
    const writes = pack.steps.filter((step) => step.risk !== "safe").length;
    await host
      .submit({
        id,
        kind: "system",
        title: `Scheduled workflow — ${pack.name}`,
        rationale: `${pack.name} is due (${pack.schedule}). ${
          writes ? `${writes} step(s) write or run something` : "It runs under Ask every time"
        }, so it waits for your yes.`,
        risk: pack.risk === "exec" ? "risky" : "review",
        evidence: [`schedule: ${pack.schedule}`, ...pack.steps.slice(0, 5).map((s) => s.label)],
        dryRun: async () => {
          const result = await host.run(pack.id, { dryRun: true });
          return {
            ok: result.ok,
            detail: result.ok
              ? `${result.steps.length} step(s) checked`
              : (result.error ?? "failed"),
          };
        },
        apply: async () => {
          const result = await host.run(pack.id, { dryRun: false });
          return {
            ok: result.ok,
            detail: result.ok ? `${result.steps.length} step(s) ran` : (result.error ?? "failed"),
          };
        },
      })
      .catch(() => undefined);
    out.filed.push(pack.name);
  }
  store.write(handled);
  return out;
}
