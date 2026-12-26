/**
 * FRIDAY · one timeline of everything that ran
 *
 * The rows of the one run log (every tool, plugin, skill, agent, workflow and module, with who started it), the work
 * FRIDAY kept in her task ledger, and what the owner finished himself. Read only: nothing is recorded for it, and the
 * run log holds no input and no output. Pure.
 */
import {
  CAPABILITY_WORDS,
  capabilityRoute,
  treeOf,
  type CapabilityKindTree,
} from "./brain/capability-words";
import type { DeskTask } from "./personal-desk";
import { shownTitle } from "./self/activity-timeline";
import type { TaskRecord } from "./self/task-ledger";

/** One line of the run log as main answers it. */
export type RunLine = {
  at: number;
  id: string;
  action?: string | null;
  decision?: string | null;
  ok: boolean;
  ms?: number;
  error?: string | null;
  failure?: string | null;
  trigger?: string;
  via?: string;
  summary?: string;
};

export type ActivityKind = CapabilityKindTree | "work" | "todo";
export type ActivityResult = "ok" | "failed" | "refused" | "stopped";

export type ActivityRow = {
  key: string;
  at: number;
  kind: ActivityKind;
  /** The item's id, or the title of the work. */
  name: string;
  /** Set when the name is an id the page can look up. */
  id?: string;
  detail: string;
  result: ActivityResult;
  why: string;
  ms: number | null;
  /** Who started it: chat, voice, page, schedule, event, agent, workflow, model, mcp, owner; "" when not known. */
  starter: string;
  route?: string;
};

export const ACTIVITY_KINDS: { key: ActivityKind; label: string }[] = [
  ...(Object.keys(CAPABILITY_WORDS) as CapabilityKindTree[]).map((key) => ({
    key,
    label: CAPABILITY_WORDS[key].page.replace(/ page$/, ""),
  })),
  { key: "work", label: "FRIDAY's work" },
  { key: "todo", label: "Your to-dos" },
];

export const STARTERS: { key: string; label: string }[] = [
  { key: "chat", label: "Chat" },
  { key: "voice", label: "Voice" },
  { key: "page", label: "You, on a page" },
  { key: "schedule", label: "A schedule" },
  { key: "event", label: "An event" },
  { key: "agent", label: "An agent" },
  { key: "workflow", label: "A workflow" },
  { key: "model", label: "The model" },
  { key: "mcp", label: "An outside app" },
  { key: "owner", label: "You" },
];
export const starterLabel = (key: string): string =>
  STARTERS.find((row) => row.key === key)?.label ?? "Not recorded";

const ENDED: Partial<Record<TaskRecord["status"], ActivityResult>> = {
  done: "ok",
  failed: "failed",
  timeout: "failed",
  cancelled: "stopped",
  interrupted: "stopped",
};

/** Everything, newest first. */
export function activityRows(input: {
  runs: readonly RunLine[];
  tasks: readonly TaskRecord[];
  todos: readonly DeskTask[];
}): ActivityRow[] {
  const rows: ActivityRow[] = input.runs.map((run, index) => {
    const refused = run.decision === "deny" || run.failure === "denied";
    return {
      key: `run:${run.at}:${run.id}:${run.action ?? ""}:${index}`,
      at: run.at,
      kind: treeOf(run.id),
      name: run.id,
      id: run.id,
      detail: [run.action, run.summary].filter(Boolean).join(" · "),
      result: run.ok
        ? "ok"
        : refused
          ? "refused"
          : run.failure === "cancelled" || run.failure === "stopped"
            ? "stopped"
            : "failed",
      why: run.ok ? "" : (run.error ?? ""),
      ms: run.ms ?? null,
      starter: run.trigger ?? "",
      route: capabilityRoute(run.id),
    };
  });
  for (const task of input.tasks) {
    const result = ENDED[task.status];
    if (!result) continue;
    const at = task.endedAt ?? task.startedAt;
    rows.push({
      key: `work:${task.id}`,
      at,
      kind: "work",
      name: shownTitle(task.title),
      detail: [task.kind, ...(task.tools ?? []).slice(0, 3)].join(" · "),
      result,
      why: result === "ok" ? "" : (task.error ?? ""),
      ms: task.endedAt ? task.endedAt - task.startedAt : null,
      starter: task.voice || task.kind === "voice-task" ? "voice" : "",
    });
  }
  for (const todo of input.todos)
    if (todo.done && todo.doneAt)
      rows.push({
        key: `todo:${todo.id}`,
        at: todo.doneAt,
        kind: "todo",
        name: shownTitle(todo.title),
        detail: todo.list,
        result: "ok",
        why: "",
        ms: null,
        starter: "owner",
        route: `/tasks?section=todo&item=${encodeURIComponent(todo.id)}&status=done`,
      });
  return rows.sort((a, b) => b.at - a.at);
}

export type ActivityFilter = { kind: string; result: string; starter: string; text: string };

export const filterActivity = (
  rows: readonly ActivityRow[],
  filter: ActivityFilter,
  nameOf: (id: string) => string,
): ActivityRow[] => {
  const words = filter.text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (filter.kind && row.kind !== filter.kind) return false;
    if (filter.result && row.result !== filter.result) return false;
    if (filter.starter && row.starter !== filter.starter) return false;
    if (!words.length) return true;
    const hay =
      `${row.id ? nameOf(row.id) : ""} ${row.name} ${row.detail} ${row.why}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
};
