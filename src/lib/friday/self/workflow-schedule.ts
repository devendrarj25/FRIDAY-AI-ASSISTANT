/**
 * FRIDAY · when a workflow is due, and how one that starts by itself is run
 *
 * A workflow carries schedules ("daily 9am", "every 15 minutes", "last working day of the month"). They are read with the
 * one shared parser in speech-parse and looked at once a minute on the background job that also brings the reminders;
 * there is no timer of its own.
 *
 * Rules, all enforced here and not in a prompt:
 * - Only workflows the owner switched on are ever considered.
 * - A schedule seen for the first time, changed, or switched on again only gets a baseline: nothing from the past runs.
 *   After a gap (FRIDAY was closed) one run covers the missed moments, never a burst, and the notice says it was late.
 * - A workflow that only reads runs by itself. Anything with a write or exec step, and every one under Ask every time,
 *   is filed through the governance queue and runs only after the owner's yes, as the dial decides.
 * - Stop everything holds the whole pass and leaves the marks as they were.
 */

import type { WorkflowPackManifest } from "../brain/workflow-forge";
import type { RunTrigger, WorkflowRunResult } from "../brain/workflow-engine";
import { flattenSteps, normalizeTriggers, type WorkflowTrigger } from "../brain/workflow-model";
import { listedId, withListedIds } from "../moved-ids";
import { readLocalState, writeState } from "../persist";
import { lastOccurrence, nextOccurrence, parseRecurrence, type Recurrence } from "../speech-parse";
import type { GovAction } from "./governance";

const KEY = "friday.workflow-schedule.v1";
/** Later than this it is told as late. */
const LATE_MS = 10 * 60_000;
const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export type DueWorkflow = {
  pack: WorkflowPackManifest;
  rule: Recurrence;
  at: number;
  when: string;
  /** How long ago it was due, when that is long enough to say. */
  lateMs?: number;
};

export type SchedulePlan = {
  due: DueWorkflow[];
  /** The handled marks after this look: baselines added for schedules seen for the first time. */
  handled: Record<string, number>;
};

type ScheduleTrigger = WorkflowTrigger & { when: string };

/** The schedules of a workflow that are on. */
export const schedulesOf = (
  pack: Pick<WorkflowPackManifest, "triggers" | "schedule">,
): ScheduleTrigger[] =>
  normalizeTriggers(pack.triggers, pack.schedule).filter(
    (trigger): trigger is ScheduleTrigger =>
      trigger.kind === "schedule" && trigger.enabled !== false && Boolean(trigger.when),
  );

const onDay = (trigger: WorkflowTrigger, at: number): boolean =>
  !trigger.days?.length || trigger.days.includes(DAY_KEYS[new Date(at).getDay()]!);

function lastDue(trigger: ScheduleTrigger, rule: Recurrence, now: number): number | null {
  let at = lastOccurrence(rule, now);
  for (let tries = 0; at !== null && !onDay(trigger, at) && tries < 400; tries += 1)
    at = lastOccurrence(rule, at - 1);
  return at !== null && onDay(trigger, at) ? at : null;
}

/** Pure: which enabled workflows are due at `now`, given what was already handled. */
export function planScheduledRuns(
  packs: readonly WorkflowPackManifest[],
  handled: Record<string, number>,
  now: number,
): SchedulePlan {
  const next: Record<string, number> = {};
  const due: DueWorkflow[] = [];
  for (const pack of packs) {
    if (!pack.enabled) continue;
    const before = Object.keys(handled).some((key) => key.startsWith(`${pack.id}~`));
    let latest: DueWorkflow | null = null;
    for (const trigger of schedulesOf(pack)) {
      const rule = parseRecurrence(trigger.when);
      if (!rule) continue;
      const at = lastDue(trigger, rule, now);
      if (at === null) continue;
      const key = `${pack.id}~${trigger.when}`;
      // A mark without the schedule's words is one of an older FRIDAY.
      const mark = handled[key];
      const last = handled[pack.id];
      const seen = mark === undefined ? (before ? undefined : last) : Math.max(mark, last ?? mark);
      next[key] = at;
      next[pack.id] = Math.max(next[pack.id] ?? 0, at);
      if (seen === undefined || at <= seen) continue;
      const lateMs = now - at;
      if (!latest || at > latest.at)
        latest = {
          pack,
          rule,
          at,
          when: trigger.when,
          ...(lateMs > LATE_MS ? { lateMs } : {}),
        };
    }
    // Two schedules of one workflow at the same look are one run.
    if (latest) due.push(latest);
  }
  return { due, handled: next };
}

/** The next moment one of its schedules comes, or null. */
export function nextRunOf(
  pack: Pick<WorkflowPackManifest, "triggers" | "schedule">,
  now: number,
): number | null {
  let first: number | null = null;
  for (const trigger of schedulesOf(pack)) {
    const rule = parseRecurrence(trigger.when);
    if (!rule) continue;
    let at = nextOccurrence(rule, now);
    for (let tries = 0; at !== null && !onDay(trigger, at) && tries < 400; tries += 1)
      at = nextOccurrence(rule, at);
    if (at !== null && onDay(trigger, at) && (first === null || at < first)) first = at;
  }
  return first;
}

/** True when every step only reads. A workflow that says safe but carries a write step is not safe. */
export function packIsReadOnly(pack: WorkflowPackManifest): boolean {
  return pack.risk === "safe" && flattenSteps(pack.steps).every((step) => step.risk === "safe");
}

export type ScheduleHost = {
  list: () => Promise<WorkflowPackManifest[]>;
  run: (
    id: string,
    options: { dryRun: boolean; trigger?: RunTrigger },
  ) => Promise<WorkflowRunResult>;
  submit: (action: GovAction & { id?: string }) => Promise<unknown>;
  has: (id: string) => boolean;
  /** Tells the owner how a run that started by itself went. */
  tell?: (pack: WorkflowPackManifest, result: WorkflowRunResult, about: StartReason) => void;
};

export type ScheduleGate = {
  halted: boolean;
  level: "strict" | "balanced" | "trusted" | "full";
};

/** Why a workflow starts without the owner pressing anything. */
export type StartReason = {
  /** One id per occasion, so the same one is never filed twice. */
  key: string;
  trigger: RunTrigger;
  /** "is due (daily 9am)", "has a new file in Bills". */
  because: string;
  lateMs?: number;
  /** Stop everything may be pressed between the question and the yes. */
  halted?: () => boolean;
};

export type StartOutcome = "ran" | "failed" | "filed" | "known";

const settled = (result: WorkflowRunResult) => ({
  ok: result.ok || result.state === "waiting",
  detail: result.summary || (result.ok ? "finished" : (result.error ?? "failed")),
});

/** Runs a workflow that only reads, or files one that changes something. Never throws. */
export async function startByItself(
  pack: WorkflowPackManifest,
  about: StartReason,
  host: ScheduleHost,
  gate: ScheduleGate,
): Promise<StartOutcome> {
  const { id, name } = pack;
  const run = async (dryRun: boolean): Promise<WorkflowRunResult> => {
    let result: WorkflowRunResult;
    try {
      result = await host.run(id, { dryRun, trigger: about.trigger });
    } catch (error) {
      const why = String((error as Error)?.message || error);
      result = {
        ok: false,
        runId: "",
        id,
        name,
        state: "failed",
        steps: [],
        error: why,
        summary: why,
        changes: [],
        ms: 0,
      };
    }
    host.tell?.(pack, result, about);
    return result;
  };
  if (packIsReadOnly(pack) && gate.level !== "strict") {
    const result = await run(true);
    return result.ok || result.state === "waiting" ? "ran" : "failed";
  }
  if (host.has(about.key)) return "known";
  const steps = flattenSteps(pack.steps);
  const writes = steps.filter((step) => step.risk !== "safe").length;
  await host
    .submit({
      id: about.key,
      kind: "system",
      title: `Workflow — ${name}`,
      rationale: `${name} ${about.because}. ${
        writes
          ? `${writes} step(s) change or start something, so it waits for your yes and then shows you the exact changes`
          : "It runs under Ask every time, so it waits for your yes"
      }.`,
      risk: pack.risk === "exec" ? "risky" : "review",
      evidence: [about.trigger.label ?? about.because, ...steps.slice(0, 5).map((s) => s.label)],
      apply: async () => {
        // The yes may come much later: Stop everything still wins.
        if (about.halted?.()) return { ok: false, detail: "Stop everything is on." };
        return settled(await run(false));
      },
    })
    .catch(() => undefined);
  return "filed";
}

export type ScheduleOutcome = {
  ran: string[];
  failed: string[];
  filed: string[];
  held: string;
};

export function readHandled(): Record<string, number> {
  const stored = readLocalState<Record<string, number>>(KEY);
  return stored && typeof stored === "object" ? { ...stored } : {};
}

/** One look. Safe to call every minute: nothing is due most of the time. */
export async function runDueWorkflows(
  host: ScheduleHost,
  gate: ScheduleGate,
  now: number,
  store: {
    read: () => Record<string, number>;
    write: (value: Record<string, number>) => void;
  } = { read: readHandled, write: (value) => writeState(KEY, value) },
  paused: (id: string) => boolean = () => false,
): Promise<ScheduleOutcome> {
  const out: ScheduleOutcome = { ran: [], failed: [], filed: [], held: "" };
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
  // When each last ran is still known by the id a shipped workflow had before.
  const listed = new Set(packs.map((pack) => pack.id));
  const stored = store.read();
  const before = { ...withListedIds(stored, listed) };
  // An older version he went back to for a while kept its own mark: the later one of the two counts.
  for (const [id, at] of Object.entries(stored)) {
    const now = listedId(id, listed);
    if (now !== id && at > (before[now] ?? 0)) before[now] = at;
  }
  const plan = planScheduledRuns(packs, before, now);
  // Written before anything runs: a long run, or FRIDAY closing in it, does not start the same moment twice.
  if (JSON.stringify(plan.handled) !== JSON.stringify(before)) store.write(plan.handled);
  for (const { pack, at, when, lateMs } of plan.due) {
    if (paused(pack.id)) continue;
    const outcome = await startByItself(
      pack,
      {
        key: `gov:workflow-schedule:${pack.id}:${at}`,
        trigger: { kind: "schedule", label: when, at, data: { when, at } },
        because: `is due (${when})`,
        ...(lateMs ? { lateMs } : {}),
      },
      host,
      gate,
    );
    if (outcome === "ran") out.ran.push(pack.name);
    else if (outcome === "failed") out.failed.push(pack.name);
    else if (outcome === "filed") out.filed.push(pack.name);
  }
  return out;
}

/* ------------------------------------------------------------------ in words */

const two = (value: number) => String(value).padStart(2, "0");
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function meaningOf(rule: Recurrence): string {
  const clock = `at ${two(rule.hour)}:${two(rule.minute)}`;
  if (rule.every === "interval") {
    const minutes = rule.minutes ?? 60;
    return minutes % 60 === 0
      ? minutes === 60
        ? "every hour"
        : `every ${minutes / 60} hours`
      : `every ${minutes} minutes`;
  }
  if (rule.every === "hour") return `every hour at minute ${two(rule.minute)}`;
  if (rule.every === "day")
    return rule.step ? `every ${rule.step} days ${clock}` : `every day ${clock}`;
  if (rule.every === "week") {
    const days = rule.weekdays ?? [1];
    const named =
      days.join() === "1,2,3,4,5"
        ? "Monday to Friday"
        : days.map((day) => DAY_NAMES[day]).join(", ");
    return rule.step ? `every ${rule.step} weeks on ${named} ${clock}` : `every ${named} ${clock}`;
  }
  const day = rule.lastWorkingDay
    ? "the last working day"
    : rule.dayOfMonth === 31
      ? "the last day"
      : `day ${rule.dayOfMonth ?? 1}`;
  if (rule.months?.length === 1)
    return `every year on ${rule.dayOfMonth ?? 1} ${MONTH_NAMES[rule.months[0]!]} ${clock}`;
  if (rule.months?.length)
    return `on ${day} of ${rule.months.map((month) => MONTH_NAMES[month]).join(", ")} ${clock}`;
  return `on ${day} of every month ${clock}`;
}

/** What a schedule text means, with its next moment, or that it cannot be read. */
export function describeSchedule(
  text: string,
  now = Date.now(),
): { ok: boolean; meaning: string; next: number | null; error?: string } {
  const line = String(text ?? "").trim();
  if (!line || /^(?:on demand|manual(?:ly)?|by hand|none|never)$/i.test(line))
    return { ok: true, meaning: "only when you run it", next: null };
  const rule = parseRecurrence(line);
  if (!rule)
    return {
      ok: false,
      meaning: "",
      next: null,
      error: `FRIDAY cannot read "${line}". Try "daily 9am", "every 15 minutes" or "every monday 8am".`,
    };
  return { ok: true, meaning: meaningOf(rule), next: nextOccurrence(rule, now) };
}
