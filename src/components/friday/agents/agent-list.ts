/** What the list of agents counts and offers beyond the shared page: who works now, who waits for the owner, how well it went. */
import type { OwnSelect } from "@/components/friday/capability/capability-config";
import type { SettleItem } from "@/components/friday/capability/SettleStrip";
import type { SummaryTile } from "@/components/friday/capability/SummaryTiles";
import { agentRuns, isOpen, type AgentRunRecord } from "@/lib/friday/self/agent-run-store";
import { workGroup } from "./agent-view";
import type { AgentsPage } from "./use-agent-work";

/** The run of an agent the owner should see first: one that waits for him, else the one going on. */
export const nowOf = (runs: readonly AgentRunRecord[], id: string) => {
  const open = runs.filter((run) => run.agentId === id && isOpen(run));
  return open.find((run) => run.status === "waiting") ?? open[0];
};

type WorkState = "waiting" | "working" | "idle";
const stateOf = (id: string): WorkState => {
  const run = nowOf(agentRuns.list(), id);
  if (!run) return "idle";
  return workGroup(run) === "waiting" ? "waiting" : "working";
};

/** "Active", "Idle" of before, with the ones that wait for the owner apart. */
export const workSelect: OwnSelect = {
  key: "work",
  label: "Work",
  options: (rows) => {
    const count = (state: WorkState) => rows.filter((row) => stateOf(row.id) === state).length;
    return [
      { key: "all", label: "Working or not" },
      { key: "working", label: `Working now (${count("working")})` },
      { key: "waiting", label: `Waits for you (${count("waiting")})` },
      { key: "idle", label: `Idle (${count("idle")})` },
    ];
  },
  match: (row, value) => stateOf(row.id) === value,
};

/** Adds the work of now, and how well the logged runs went, to the shared numbers. */
export function agentTiles(tiles: SummaryTile[], page: AgentsPage): SummaryTile[] {
  const { counts, open } = page.extra;
  const used = Object.entries(page.usage?.toolkits ?? {}).filter(([id]) =>
    id.startsWith("agents/"),
  );
  const runs = used.reduce((sum, [, row]) => sum + row.runs, 0);
  const ok = used.reduce((sum, [, row]) => sum + row.ok, 0);
  const work: SummaryTile = {
    key: "work",
    label: "Work now",
    value: page.supported ? open : null,
    state: counts.waiting
      ? `${counts.waiting} ${counts.waiting === 1 ? "waits" : "wait"} for you`
      : open
        ? "going on"
        : "nobody works",
    tone: counts.waiting ? "warning" : "primary",
    on: page.section === "work",
    does: "Open Work",
    onPress: () => page.setSection("work"),
  };
  return [
    work,
    ...tiles.map((tile) =>
      tile.key === "on"
        ? { ...tile, state: "ready" }
        : tile.key === "runs" && runs
          ? { ...tile, state: `${Math.round((ok / runs) * 100)}% went well` }
          : tile,
    ),
  ];
}

/** A run that waits for the owner stands in "To settle" on every section but its own. */
export function agentSettle(page: AgentsPage): SettleItem[] {
  if (page.section === "work") return [];
  return page.extra.runs
    .filter((run) => run.status === "waiting" && run.waiting)
    .map((run) => ({
      id: `run:${run.id}`,
      text: run.waiting!.question.includes(run.agentName)
        ? run.waiting!.question
        : `${run.agentName}: ${run.waiting!.question}`,
      detail: run.goal,
      tone: "approval" as const,
      action: { label: "Answer", run: () => page.extra.showRun(run.id) },
    }));
}
