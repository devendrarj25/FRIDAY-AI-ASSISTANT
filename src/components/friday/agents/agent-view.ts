/** How a run of an agent, and the agent itself, reads on the page. Everything here is pure. */
import type { AgentItem } from "@/lib/friday/agent-runtime";
import type {
  AgentRunRecord,
  AgentRunStatus,
  AgentStepState,
  AgentTrigger,
} from "@/lib/friday/self/agent-run-store";
import type { Tone } from "@/components/friday/tones";

export const RUN_STATUS: Record<AgentRunStatus, { label: string; tone: Tone }> = {
  queued: { label: "in line", tone: "muted" },
  running: { label: "working", tone: "primary" },
  paused: { label: "paused", tone: "warning" },
  waiting: { label: "waits for you", tone: "warning" },
  interrupted: { label: "interrupted", tone: "warning" },
  done: { label: "done", tone: "accent" },
  partial: { label: "partly done", tone: "warning" },
  failed: { label: "not done", tone: "destructive" },
  cancelled: { label: "stopped", tone: "muted" },
};

export const STEP_STATE: Record<AgentStepState, { label: string; tone: Tone }> = {
  pending: { label: "not yet", tone: "muted" },
  running: { label: "now", tone: "primary" },
  done: { label: "done", tone: "accent" },
  skipped: { label: "left out", tone: "muted" },
  failed: { label: "failed", tone: "destructive" },
  unknown: { label: "stopped halfway", tone: "warning" },
};

export const TRIGGER_LABEL: Record<AgentTrigger, string> = {
  chat: "from chat",
  voice: "by voice",
  page: "from this page",
  schedule: "on its schedule",
  event: "by an event",
  workflow: "by a workflow",
  agent: "for another agent",
};

export const PLANNED_BY: Record<AgentRunRecord["plannedBy"], string> = {
  fixed: "its fixed steps",
  model: "planned by the model",
  words: "planned from your words",
  agent: "its own code",
  "": "",
};

/** The groups of the Work section. Every run is in exactly one of the first four. */
export const WORK_FILTERS = [
  { key: "all", label: "All" },
  { key: "waiting", label: "Waits for you" },
  { key: "working", label: "Working" },
  { key: "paused", label: "Paused" },
  { key: "ended", label: "Finished" },
] as const;
export type WorkFilter = (typeof WORK_FILTERS)[number]["key"];

export function workGroup(run: AgentRunRecord): Exclude<WorkFilter, "all"> {
  if (run.status === "waiting") return "waiting";
  if (run.status === "queued" || run.status === "running") return "working";
  if (run.status === "paused" || run.status === "interrupted") return "paused";
  return "ended";
}

const ORDER: Record<Exclude<WorkFilter, "all">, number> = {
  waiting: 0,
  working: 1,
  paused: 2,
  ended: 3,
};

/** What waits for the owner first, then what works, then what stands still, then the finished ones; newest first. */
export const sortRuns = (runs: readonly AgentRunRecord[]): AgentRunRecord[] =>
  [...runs].sort((a, b) => ORDER[workGroup(a)] - ORDER[workGroup(b)] || b.startedAt - a.startedAt);

export const countRuns = (runs: readonly AgentRunRecord[]): Record<WorkFilter, number> => {
  const out: Record<WorkFilter, number> = {
    all: runs.length,
    waiting: 0,
    working: 0,
    paused: 0,
    ended: 0,
  };
  for (const run of runs) out[workGroup(run)] += 1;
  return out;
};

/** Where an agent keeps what it remembers: its own notes, or those of the group that shares a namespace. */
export const memorySpace = (item: Pick<AgentItem, "id" | "spec">): string =>
  item.spec?.memory?.namespace ? `shared/${item.spec.memory.namespace}` : item.id;

/**
 * Whether a copy of an agent can be checked in a folder of its own: one the owner added, or one with a goal. Shipped
 * code leans on files of the app beside it, and a desk that only names its skills has no example to play.
 */
export const mayBeCopied = (item: Pick<AgentItem, "origin" | "kind"> | undefined): boolean =>
  Boolean(item && (item.origin !== "app" || item.kind === "goal"));

export const KIND_LABEL: Record<string, string> = {
  goal: "works towards a goal",
  code: "runs its own code",
  skills: "picks from its skills",
};

/** "tools/filesystem/files#find_duplicates" as words: "files: find duplicates". */
export function partLabel(use: string): string {
  if (use === "*") return "every skill that is on";
  const shelf = /^category:(.+)$/i.exec(use);
  if (shelf) return `${shelf[1]} skills`;
  const [id = "", action = ""] = use.split("#");
  const name = (id.split("/").pop() ?? id).replace(/[-_]+/g, " ");
  return action ? `${name}: ${action.replace(/[-_]+/g, " ")}` : name;
}

/** The page of a capability an agent uses, or "" for one that has none (a bare skill id opens Skills). */
export const partTree = (use: string): string =>
  use.includes("/") ? use.split("/")[0]! : "skills";

export function durationLabel(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** The report of a run as text to copy: what was asked, what came out, the steps and the checks. */
export function reportText(run: AgentRunRecord): string {
  const lines = [
    `${run.agentName}: ${run.goal || "its usual work"}`,
    `${RUN_STATUS[run.status].label}, ${new Date(run.startedAt).toLocaleString()}`,
    "",
    run.report || run.error || run.progress.line,
  ];
  if (run.steps.length)
    lines.push(
      "",
      "Steps",
      ...run.steps.map(
        (step) =>
          `- ${step.title || partLabel(step.use)}: ${STEP_STATE[step.state].label}${step.detail ? `, ${step.detail}` : ""}`,
      ),
    );
  if (run.checks.length)
    lines.push(
      "",
      "Checks",
      ...run.checks.map(
        (c) => `- ${c.ok ? "ok" : "not ok"}: ${c.name}${c.detail ? `, ${c.detail}` : ""}`,
      ),
    );
  if (run.files.length) lines.push("", "Files", ...run.files.map((file) => `- ${file}`));
  return lines.join("\n");
}
