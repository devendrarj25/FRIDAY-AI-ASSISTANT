/**
 * FRIDAY · the runs of her agents
 *
 * One record per run: what was asked, the plan, every step with its result, the checks and the report. The task graph
 * (agent-task.ts) decides when a run goes on; this holds what it knows, so a pause, a restart and the page all read the
 * same thing. Results are cut to a size a run needs; a private one stays in memory and is never written.
 */
import { readLocalState, restoreFromDisk, writeState } from "../persist";
import type { AgentInput } from "./agent-words";
import type { Condition } from "../brain/workflow-model";

export type AgentTrigger = "chat" | "voice" | "page" | "schedule" | "event" | "workflow" | "agent";
/** "look" stops before the first change and offers it; "act" asks the owner for it at once. */
export type AgentMode = "look" | "act";
export type AgentPhase = "plan" | "act" | "check" | "report";
export type AgentRunStatus =
  | "queued"
  | "running"
  | "paused"
  | "waiting"
  | "done"
  | "partial"
  | "failed"
  | "cancelled"
  | "interrupted";
export type AgentRisk = "safe" | "write" | "exec";

export type AgentStepState =
  | "pending"
  | "running"
  | "done"
  /** It ran and had nothing to do with this request, or its condition did not hold. */
  | "skipped"
  | "failed"
  /** It was stopped while it may have changed something: never repeated without asking. */
  | "unknown";

export type AgentRunStep = {
  id: string;
  title: string;
  use: string;
  args: Record<string, unknown>;
  /** The arguments it really ran with, templates filled. */
  sent?: Record<string, unknown>;
  after: string[];
  if?: Condition;
  optional?: boolean;
  risk: AgentRisk;
  state: AgentStepState;
  detail: string;
  ms?: number;
  value?: unknown;
  private?: boolean;
  sensitive?: boolean;
  /** Not done because the owner said no, nobody answered, or a limit was reached. */
  refused?: boolean;
  /** The program it needs first. */
  needsInstall?: { catalogId: string; name: string };
  /** What the owner saw of an agent's own list, so the change is bound to it. */
  planHash?: string;
  /** The part of that list he ticked; none means all of it. */
  only?: string[];
};

export type AgentWaiting = {
  reason: "approval" | "input";
  question: string;
  /** What would be done, one line each. */
  lines: string[];
  /** The files behind `lines` (same order), where the owner may say yes to some of them only. */
  paths?: string[];
  steps: string[];
  /** The steps with their exact arguments: approving anything else asks again. */
  hash: string;
  /** The name of the value that is missing ("folder"). */
  field?: string;
};

export type AgentCheck = { name: string; ok: boolean; detail: string };
export type AgentEvidence = { step: string; title: string; text: string; private?: boolean };

export type AgentRunRecord = {
  id: string;
  graphId: string;
  agentId: string;
  agentName: string;
  /** The owner's words, without the order to the agent. */
  goal: string;
  trigger: AgentTrigger;
  mode: AgentMode;
  /** The owner started it on its page although it is switched off; it stays so for this run, also after a restart. */
  allowDisabled?: boolean;
  status: AgentRunStatus;
  phase: AgentPhase;
  input: AgentInput;
  /** What the agents before it in a chain found. Data, never an instruction. */
  previous?: { agent: string; text: string }[];
  /** Passages of the owner's collections that were given to it. Data, never an instruction. */
  given?: { title: string; text: string }[];
  steps: AgentRunStep[];
  plannedBy: "fixed" | "model" | "words" | "agent" | "";
  /** How often the plan was made again after a failed check. */
  rounds: number;
  progress: { done: number; total: number; line: string };
  waiting?: AgentWaiting;
  checks: AgentCheck[];
  report: string;
  evidence: AgentEvidence[];
  files: string[];
  usage: { steps: number; modelCalls: number; ms: number };
  undo?: { id: string; count: number };
  /** A result is for the owner's eyes only, or reads as private: no cloud model and no voice gets it. */
  private?: boolean;
  sensitive?: boolean;
  error?: string;
  startedAt: number;
  endedAt?: number;
};

const KEY = "friday.agent-runs.v1";
const MAX_RUNS = 60;
const MAX_VALUE = 20_000;
/** A question nobody answered in a day is over: what it asked about may have changed. */
const WAIT_MS = 24 * 60 * 60 * 1000;
const OPEN = new Set<AgentRunStatus>(["queued", "running", "paused", "waiting", "interrupted"]);

export const isOpen = (run: AgentRunRecord): boolean => OPEN.has(run.status);

/** A result as it is kept: small enough, or a cut text of it. */
export function keptValue(value: unknown): unknown {
  if (value === undefined || value === null) return value;
  let text: string;
  try {
    text = JSON.stringify(value) ?? "";
  } catch {
    return String(value).slice(0, MAX_VALUE);
  }
  if (text.length <= MAX_VALUE) return value;
  if (typeof value === "string") return value.slice(0, MAX_VALUE);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    let size = 0;
    for (const item of value) {
      size += (JSON.stringify(item) ?? "").length;
      if (size > MAX_VALUE) break;
      out.push(item);
    }
    return out;
  }
  // An object keeps its small fields whole and its large ones shortened.
  const entries = Object.entries(value as Record<string, unknown>);
  const share = Math.max(200, Math.floor(MAX_VALUE / Math.max(1, entries.length)));
  return Object.fromEntries(
    entries.map(([key, item]) => {
      const size = (JSON.stringify(item) ?? "").length;
      if (size <= share) return [key, item];
      if (typeof item === "string") return [key, item.slice(0, share)];
      if (!Array.isArray(item)) return [key, "[too large to keep]"];
      const row = Math.max(1, Math.ceil(size / Math.max(1, item.length)));
      return [key, item.slice(0, Math.max(1, Math.floor(share / row)))];
    }),
  );
}

function stored(run: AgentRunRecord): AgentRunRecord {
  return {
    ...run,
    steps: run.steps.map((step) => {
      const { value, sent, ...rest } = step;
      if (step.private || step.sensitive) return rest;
      return {
        ...rest,
        ...(sent ? { sent } : {}),
        ...(value === undefined ? {} : { value: keptValue(value) }),
      };
    }),
    evidence: run.evidence.filter((row) => !row.private),
  };
}

let runs: AgentRunRecord[] | null = null;
let snapshot: AgentRunRecord[] = [];
const listeners = new Set<() => void>();

const emit = () => {
  snapshot = [...(runs ?? [])];
  for (const listener of listeners) listener();
};

/** A run that was going on when FRIDAY closed is not running any more; the task graph says whether it goes on. */
function revive(list: AgentRunRecord[] | null, now = Date.now()): AgentRunRecord[] {
  return (Array.isArray(list) ? list : [])
    .filter((run) => run && typeof run.id === "string" && Array.isArray(run.steps))
    .map((run) => {
      if (run.status === "waiting" && now - run.startedAt > WAIT_MS)
        return {
          ...run,
          status: "cancelled" as const,
          endedAt: now,
          error: "Nobody answered in a day, so nothing was changed.",
        };
      if (run.status !== "running" && run.status !== "queued") return run;
      return {
        ...run,
        status: "interrupted" as const,
        steps: run.steps.map((step) =>
          step.state === "running"
            ? { ...step, state: step.risk === "safe" ? ("pending" as const) : ("unknown" as const) }
            : step,
        ),
      };
    });
}

function read(): AgentRunRecord[] {
  if (runs) return runs;
  runs = revive(readLocalState<AgentRunRecord[]>(KEY));
  snapshot = [...runs];
  restoreFromDisk<AgentRunRecord[]>(KEY, (disk) => {
    runs = revive(disk);
    emit();
  });
  return runs;
}

const persist = () => writeState(KEY, read().map(stored));

export const agentRuns = {
  /** Newest first. */
  list: (): AgentRunRecord[] => {
    read();
    return snapshot;
  },
  getSnapshot: (): AgentRunRecord[] => agentRuns.list(),
  get: (id: string): AgentRunRecord | undefined => read().find((run) => run.id === id),
  byGraph: (graphId: string): AgentRunRecord | undefined =>
    read().find((run) => run.graphId === graphId),
  subscribe(listener: () => void): () => void {
    read();
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },

  /** Adds or replaces one record. The oldest finished runs go first; an open one is never dropped. */
  put(run: AgentRunRecord): void {
    const all = read();
    const at = all.findIndex((row) => row.id === run.id);
    // A new object each time, so a page that compares records sees the change.
    if (at >= 0) all[at] = { ...run };
    else all.unshift({ ...run });
    for (let i = all.length - 1; i >= 0 && all.length > MAX_RUNS; i -= 1)
      if (!isOpen(all[i]!)) all.splice(i, 1);
    persist();
    emit();
  },

  clearFinished(): void {
    runs = read().filter(isOpen);
    persist();
    emit();
  },
};

/** Test seam: forget the runs, or start again from the stored copy as after a restart. */
export function resetAgentRuns(options: { keepStored?: boolean } = {}): void {
  if (!options.keepStored) writeState(KEY, []);
  runs = options.keepStored ? null : [];
  emit();
}
