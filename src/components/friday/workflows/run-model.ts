/** One run of a workflow as the page shows it, whatever it comes from: a live run, a kept record or an answer. Pure. */
import type { Tone } from "@/components/friday/tones";
import type {
  LiveRun,
  RunState,
  RunTrigger,
  RunWaiting,
  StepState,
  WorkflowChange,
  WorkflowRunRecord,
  WorkflowRunResult,
  WorkflowStepResult,
} from "@/lib/friday/brain/workflow-engine";
import type { WorkflowInput } from "@/lib/friday/brain/workflow-model";

export type RunFacts = {
  runId: string;
  id: string;
  name: string;
  state: RunState;
  preview: boolean;
  trigger?: RunTrigger;
  startedAt?: number;
  ms: number;
  steps: WorkflowStepResult[];
  changes: WorkflowChange[];
  summary: string;
  error?: string;
  waiting?: RunWaiting;
  needsInput?: WorkflowInput[];
  /** The step being done now, and how many the workflow has. */
  current?: string;
  total?: number;
  /** Steps it can take back; 0 when there are none or it was done. */
  undo: number;
  undone: boolean;
};

export const RUN_WORDS: Record<RunState, { label: string; tone: Tone }> = {
  running: { label: "running", tone: "primary" },
  waiting: { label: "waiting", tone: "warning" },
  done: { label: "done", tone: "accent" },
  partly: { label: "partly done", tone: "warning" },
  failed: { label: "failed", tone: "destructive" },
  stopped: { label: "stopped", tone: "muted" },
  previewed: { label: "preview", tone: "primary" },
  nothing: { label: "nothing to run", tone: "muted" },
};

export const STEP_WORDS: Record<StepState, { label: string; tone: Tone }> = {
  done: { label: "done", tone: "accent" },
  previewed: { label: "would run", tone: "primary" },
  "needs-you": { label: "needs you", tone: "warning" },
  skipped: { label: "skipped", tone: "muted" },
  failed: { label: "failed", tone: "destructive" },
};

const TRIGGER_WORDS: Record<RunTrigger["kind"], string> = {
  page: "by you, here",
  chat: "from chat",
  voice: "by voice",
  schedule: "by its schedule",
  event: "by an event",
  "windows-task": "by a Windows task",
  workflow: "by another workflow",
  undo: "to take a run back",
};

/** "by its schedule (daily 9am)". */
export function startedBy(trigger: RunTrigger | undefined): string {
  if (!trigger) return "";
  const words = TRIGGER_WORDS[trigger.kind] ?? "";
  return trigger.label ? `${words} (${trigger.label})` : words;
}

export const factsOfRecord = (run: WorkflowRunRecord): RunFacts => ({
  runId: run.runId,
  id: run.id,
  name: run.name,
  state: run.state,
  preview: run.mode === "preview",
  trigger: run.trigger,
  startedAt: run.startedAt,
  ms: run.ms,
  steps: run.results ?? [],
  changes: run.changes ?? [],
  summary: run.summary,
  ...(run.error ? { error: run.error } : {}),
  ...(run.waiting ? { waiting: run.waiting } : {}),
  undo: run.undone ? 0 : (run.undo?.length ?? 0),
  undone: run.undone === true,
});

export const factsOfLive = (run: LiveRun, now: number): RunFacts => ({
  runId: run.runId,
  id: run.id,
  name: run.name,
  state: run.state,
  preview: run.mode === "preview",
  trigger: run.trigger,
  startedAt: run.startedAt,
  ms: Math.max(0, now - run.startedAt),
  steps: run.steps,
  changes: [],
  summary: "",
  ...(run.waitingFor ? { waiting: run.waitingFor } : {}),
  ...(run.current ? { current: run.current } : {}),
  total: run.total,
  undo: 0,
  undone: false,
});

export const factsOfResult = (run: WorkflowRunResult): RunFacts => ({
  runId: run.runId,
  id: run.id,
  name: run.name,
  state: run.state,
  preview: run.state === "previewed",
  ms: run.ms,
  steps: run.steps,
  changes: run.changes,
  summary: run.summary,
  ...(run.error ? { error: run.error } : {}),
  ...(run.waitingFor ? { waiting: run.waitingFor } : {}),
  ...(run.needsInput ? { needsInput: run.needsInput } : {}),
  undo: 0,
  undone: false,
});

/** A run that ended before its last step, so it can go on from there. */
export const canGoOn = (run: RunFacts): boolean =>
  !run.preview && Boolean(run.runId) && ["failed", "partly", "stopped"].includes(run.state);

/** The step a retry starts at: the first that failed, or that needed the owner. */
export const failedStep = (run: RunFacts): WorkflowStepResult | undefined =>
  run.steps.find((step) => step.state === "failed" && !step.tolerated) ??
  run.steps.find((step) => step.state === "needs-you" || step.state === "failed");

/** "0.4 s", "12 s", "3 min 5 s", "2 h 4 min". Pure. */
export function lengthOf(ms: number): string {
  if (ms < 10_000) return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** An answer as text the owner can read. */
export function valueText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && !Array.isArray(value)) {
    const { text } = value as { text?: unknown };
    if (typeof text === "string" && Object.keys(value).length === 1) return text;
  }
  return JSON.stringify(value, null, 2) ?? "";
}

export const isRow = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** One value in a cell or a line: short, and a list by its size. Pure. */
export function cellText(value: unknown): string {
  if (Array.isArray(value))
    return value.length && value.every((item) => typeof item !== "object")
      ? value.join(", ")
      : value.length
        ? `${value.length}`
        : "none";
  if (isRow(value)) return `${Object.keys(value).length} values`;
  if (typeof value === "boolean") return value ? "yes" : "no";
  return value === undefined || value === null || value === "" ? "—" : String(value);
}

/**
 * What a step did in one line. The engine's own words, except where they are the start of a JSON text: then the first
 * values of the answer by name. Pure.
 */
export function stepLine(step: Pick<WorkflowStepResult, "detail" | "value">): string {
  const { detail, value } = step;
  if (!/^\s*[[{]/.test(detail)) return detail;
  const rows = isRow(value) ? value : readJson(detail);
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? "" : "s"}`;
  if (!isRow(rows)) return detail;
  return Object.entries(rows)
    .filter(([name, item]) => name !== "ok" && !isRow(item))
    .slice(0, 6)
    .map(([name, item]) => `${name}: ${cellText(item).slice(0, 80)}`)
    .join(" · ");
}
function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The filters of the run list. Pure. */
export function matchesRun(run: RunFacts, filter: string): boolean {
  if (filter === "wrong") return run.state === "failed" || run.state === "partly";
  if (filter === "waiting") return run.state === "waiting" || run.state === "running";
  if (filter === "self")
    return ["schedule", "event", "windows-task", "workflow"].includes(run.trigger?.kind ?? "");
  return true;
}
