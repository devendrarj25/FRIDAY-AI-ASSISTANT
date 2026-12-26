/**
 * FRIDAY · what waits for the owner's yes, from every place that asks
 *
 * One list over the questions that already exist: changes at the approval gate, a paused step of a task, an agent's or a
 * workflow's run, an install, a command, an outside server's tool, something to remember for good. Each source keeps
 * owning its question and its answer; here they only stand in one line, with who asks, what would change and the two
 * answers. A new kind of question joins with `registerWaitingSource`. Texts can come from outside: they are shown as
 * data and never read as an order.
 */
import { agentRunRoute } from "./agents-sections";
import { agentRuns, type AgentRunRecord } from "./self/agent-run-store";
import { allowGateItem } from "./self/gate-allow";
import { governance, type GovItem, type GovKind } from "./self/governance";
import { ledger, type PendingApproval, type TaskRecord } from "./self/task-ledger";

export type WaitingItem = {
  /** Unique over all sources. */
  id: string;
  /** Which source it came from; the filter of the list. */
  source: string;
  /** Who asks: "Agent: Chief of Staff", "Terminal". */
  who: string;
  /** What the yes would do, one sentence. */
  title: string;
  /** Why, when it is known. */
  why?: string;
  /** What exactly changes, line by line. */
  changes?: readonly string[];
  risk?: "low" | "medium" | "high";
  at: number | null;
  /** When the question ends by itself, as a no. */
  endsAt?: number;
  /** Missing when it must be read and answered on its own page. A sentence it answers with is shown to the owner. */
  approve?: () => unknown;
  deny?: () => unknown;
  /** Its own page. */
  route?: string;
  routeLabel?: string;
};

export type WaitingSource = {
  key: string;
  /** The name of the source in the filter: "Agents". */
  label: string;
  read: () => readonly WaitingItem[];
  subscribe: (listener: () => void) => () => void;
};

const sources = new Map<string, WaitingSource>();
const watchers = new Set<() => void>();

/** Adds a kind of question to the one list. The answer takes it out again. */
export function registerWaitingSource(source: WaitingSource): () => void {
  sources.set(source.key, source);
  for (const tell of [...watchers]) tell();
  return () => {
    if (sources.get(source.key) !== source) return;
    sources.delete(source.key);
    for (const tell of [...watchers]) tell();
  };
}

export const waitingSources = (): readonly WaitingSource[] => [...sources.values()];

/** Everything that waits now, the oldest question first within its risk. One question asked in two places stands once. */
export function readWaiting(): WaitingItem[] {
  const seen = new Set<string>();
  const out: WaitingItem[] = [];
  for (const source of sources.values()) {
    let rows: readonly WaitingItem[];
    try {
      rows = source.read();
    } catch {
      // One source that cannot be read must not hide the others.
      continue;
    }
    for (const row of rows) {
      const same = row.title.trim().toLowerCase();
      if (seen.has(same)) continue;
      seen.add(same);
      out.push(row);
    }
  }
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return out.sort(
    (a, b) => rank[a.risk ?? "medium"] - rank[b.risk ?? "medium"] || (a.at ?? 0) - (b.at ?? 0),
  );
}

/** Told whenever a source changes or a new one joins. */
export function subscribeWaiting(listener: () => void): () => void {
  let offs: (() => void)[] = [];
  const attach = () => {
    for (const off of offs) off();
    offs = [...sources.values()].map((source) => source.subscribe(listener));
  };
  const joined = () => {
    attach();
    listener();
  };
  attach();
  watchers.add(joined);
  return () => {
    watchers.delete(joined);
    for (const off of offs) off();
  };
}

/* ------------------------------------------------------------- the sources every surface has */

const GOV_WHO: Record<GovKind, string> = {
  research: "Research",
  download: "Download",
  install: "Install or add",
  "code-change": "Change of FRIDAY's code",
  "self-upgrade": "FRIDAY's own upgrade",
  system: "Setting of this PC",
  repair: "Repair",
  security: "Security",
  skill: "A skill FRIDAY wrote",
};
const GOV_RISK = { safe: "low", review: "medium", risky: "high" } as const;
/** A machine's mark in the evidence ("capability:tools/x") tells the owner nothing. */
const MARK = /^[a-z-]+:[^\s]*$/i;

export function waitingOfGate(items: readonly GovItem[]): WaitingItem[] {
  return items
    .filter((item) => item.stage === "waiting-approval")
    .map((item) => ({
      id: `gate:${item.id}`,
      source: "gate",
      who: GOV_WHO[item.kind],
      title: item.title,
      ...(item.rationale ? { why: item.rationale } : {}),
      changes: item.evidence.filter((line) => line.trim() && !MARK.test(line)),
      risk: GOV_RISK[item.risk],
      at: item.updatedAt,
      approve: async () => {
        if (!(await allowGateItem(item.id))) return "Nothing was allowed.";
        // Asked before FRIDAY was closed: the yes is kept for the next time the same change is asked for.
        return governance.get(item.id)?.ownerApprovedAt
          ? "Your yes is kept. FRIDAY was closed since she asked, so it is done when she files it again."
          : undefined;
      },
      deny: () => governance.reject(item.id),
    }));
}

export function waitingOfTasks(
  approvals: readonly PendingApproval[],
  tasks: readonly TaskRecord[],
): WaitingItem[] {
  return approvals.map(({ taskId, question }) => {
    const task = tasks.find((row) => row.id === taskId);
    return {
      id: `task:${taskId}`,
      source: "task",
      who: task && task.kind !== "approval" ? `Task: ${task.title}` : "A task in the queue",
      title: question,
      risk: "medium",
      at: task?.logs.at(-1)?.at ?? task?.startedAt ?? null,
      approve: () => ledger.answerApproval(taskId, true),
      deny: () => ledger.answerApproval(taskId, false),
      route: "/tasks?section=queue",
      routeLabel: "Queue",
    };
  });
}

export type AgentAnswer = (runId: string) => Promise<{ ok: boolean; error?: string }>;
const agentTasks = () => import("./self/agent-task");
/** A refusal of the runtime becomes an error the button can say. */
/** A refused answer is an error the button shows. */
export const mustWork = async (answer: Promise<{ ok: boolean; error?: string }>) => {
  const done = await answer;
  if (!done.ok) throw new Error(done.error || "That did not work.");
};

export function waitingOfAgents(runs: readonly AgentRunRecord[]): WaitingItem[] {
  return runs
    .filter((run) => run.status === "waiting" && run.waiting)
    .map((run) => {
      const waiting = run.waiting!;
      return {
        id: `agent:${run.id}`,
        source: "agent",
        who: `Agent: ${run.agentName}`,
        title: waiting.question,
        why: run.goal,
        changes: waiting.lines,
        risk: "medium",
        at: run.startedAt,
        route: agentRunRoute(run.id),
        routeLabel: waiting.reason === "input" ? "Answer it" : "Choose files",
        ...(waiting.reason === "approval"
          ? {
              approve: async () => mustWork((await agentTasks()).approveAgentRun(run.id)),
            }
          : {}),
        deny: async () => mustWork((await agentTasks()).declineAgentRun(run.id)),
      };
    });
}

registerWaitingSource({
  key: "gate",
  label: "Changes",
  read: () => waitingOfGate(governance.getSnapshot().pending),
  subscribe: governance.subscribe,
});
registerWaitingSource({
  key: "task",
  label: "Tasks",
  read: () => {
    const { approvals, tasks } = ledger.getSnapshot();
    return waitingOfTasks(approvals, tasks);
  },
  subscribe: ledger.subscribe,
});
registerWaitingSource({
  key: "agent",
  label: "Agents",
  read: () => waitingOfAgents(agentRuns.getSnapshot()),
  subscribe: agentRuns.subscribe,
});

/* ----------------------------------------------------------------------------------- history */

export type Decision = {
  id: string;
  at: number;
  who: string;
  title: string;
  /** What became of it, in the owner's words. */
  outcome: "yes" | "no" | "by itself" | "failed" | "undone";
  detail: string;
};

/** What was decided, newest first: the gate's settled items and the questions of the queue. */
export function decisions(
  items: readonly GovItem[],
  tasks: readonly TaskRecord[],
  limit = 200,
): Decision[] {
  const rows: Decision[] = [];
  for (const item of items) {
    const outcome: Decision["outcome"] | null = ["applied", "verified", "completed"].includes(
      item.stage,
    )
      ? item.autoApproved
        ? "by itself"
        : "yes"
      : item.stage === "rejected"
        ? "no"
        : item.stage === "rolled-back"
          ? "undone"
          : item.stage === "failed"
            ? "failed"
            : null;
    if (!outcome) continue;
    rows.push({
      id: `gate:${item.id}`,
      at: item.updatedAt,
      who: GOV_WHO[item.kind],
      title: item.title,
      outcome,
      detail: item.error || item.logs.at(-1)?.line || "",
    });
  }
  for (const task of tasks) {
    const said = [...task.logs].reverse().find((log) => /^(?:approved|rejected)$/.test(log.line));
    if (!said) continue;
    rows.push({
      id: `task:${task.id}`,
      at: said.at,
      who: task.kind === "approval" ? "A task in the queue" : `Task: ${task.title}`,
      title: task.title,
      outcome: said.line === "approved" ? "yes" : "no",
      detail: task.error ?? "",
    });
  }
  return rows.sort((a, b) => b.at - a.at).slice(0, limit);
}
