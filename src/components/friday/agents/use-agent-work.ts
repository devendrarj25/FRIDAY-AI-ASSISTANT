/**
 * What the Agents page knows beside the list: the agents as their manifests read, every run with its state, and the
 * steps the owner takes in one (start, pause, stop, go on, say yes to some of it, answer, put back). The runtime is
 * loaded with the first of those steps, so the page opens without it.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSyncExternalStore } from "react";
import { useSearch } from "@tanstack/react-router";
import { toast } from "sonner";
import type { CapabilityPageState } from "@/components/friday/capability/use-capability-page";
import { listAgents, type AgentItem } from "@/lib/friday/agent-runtime";
import { parseAgentsSearch } from "@/lib/friday/agents-sections";
import { agentRuns, type AgentRunRecord } from "@/lib/friday/self/agent-run-store";
import type { AgentInput } from "@/lib/friday/self/agent-words";
import { deferEffect } from "@/lib/friday/defer-effect";
import { useAutonomy } from "@/lib/friday/self/use-self";
import { countRuns, sortRuns } from "./agent-view";
import { pageDoors } from "./page-doors";

const runtime = () => import("@/lib/friday/self/agent-task");
type Runtime = Awaited<ReturnType<typeof runtime>>;
type Answer = { ok: boolean; error?: string };

export type AgentWish = { agentId: string; goal: string; folder?: string };

export function useAgentWork(page: CapabilityPageState) {
  const { supported, rows, itemOf } = page;
  const stored = useSyncExternalStore(
    agentRuns.subscribe,
    agentRuns.getSnapshot,
    agentRuns.getSnapshot,
  );
  const runs = useMemo(() => sortRuns(stored), [stored]);
  const counts = useMemo(() => countRuns(runs), [runs]);
  const { halted } = useAutonomy();

  /* ---- the agents, as the runtime reads them */
  const [agents, setAgents] = useState<ReadonlyMap<string, AgentItem> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const answer = await listAgents();
    if (!answer.ok) {
      setError("What each agent may use could not be read.");
      return;
    }
    setError(null);
    setAgents(new Map((answer.agents as AgentItem[]).map((item) => [item.id, item])));
  }, []);
  // The list changes when an agent is added, edited, switched or removed; its manifest is read again with it.
  useEffect(() => {
    if (!supported || !rows.length) return undefined;
    return deferEffect(() => void load());
  }, [supported, rows, load]);

  /* ---- the run a link points at */
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const linked = parseAgentsSearch(raw).run ?? "";
  const [focus, setFocus] = useState(linked);
  const [seen, setSeen] = useState(linked);
  // Applied once, while rendering; the page then takes the link out of the address.
  if (linked !== seen) {
    setSeen(linked);
    if (linked) setFocus(linked);
  }
  const scrolled = useRef("");
  useLayoutEffect(() => {
    if (!focus || scrolled.current === focus || page.section !== "work") return;
    const card = document.getElementById(`run-${focus}`);
    if (!card) return;
    scrolled.current = focus;
    card.scrollIntoView?.({ block: "nearest" });
    card.focus({ preventScroll: true });
  });
  const showRun = (runId: string) => {
    scrolled.current = "";
    setFocus(runId);
    page.close();
    page.setSection("work");
  };

  /* ---- what the owner does */
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const step = async (run: AgentRunRecord, work: (api: Runtime) => Promise<Answer> | Answer) => {
    setBusy((now) => new Set(now).add(run.id));
    try {
      const answer = await work(await runtime());
      if (!answer.ok) toast.error(answer.error || `${run.agentName}: that did not work.`);
      return answer.ok;
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "That did not work.");
      return false;
    } finally {
      setBusy((now) => {
        const next = new Set(now);
        next.delete(run.id);
        return next;
      });
    }
  };

  const start = async ({ agentId, goal, folder }: AgentWish): Promise<string> => {
    const api = await runtime();
    const answer = await api.startAgentRun({
      agentId,
      goal: goal.trim(),
      trigger: "page",
      named: true,
      allowDisabled: true,
      doors: pageDoors(api, agentId),
      ...(folder ? { input: { folder } } : {}),
    });
    if (answer.ok) return answer.runId;
    toast.error(answer.error);
    return "";
  };

  return {
    runs,
    counts,
    open: counts.all - counts.ended,
    halted,
    agents,
    error,
    reload: load,
    /** The agent of a row, when its manifest was read. */
    agentOf: (id: string): AgentItem | undefined => agents?.get(id),
    listed: itemOf,
    focus,
    setFocus,
    showRun,
    isBusy: (runId: string) => busy.has(runId),
    start,
    pause: (run: AgentRunRecord) => step(run, (api) => api.pauseAgentRun(run.id)),
    stop: (run: AgentRunRecord) => step(run, (api) => api.cancelAgentRun(run.id)),
    resume: (run: AgentRunRecord) => step(run, (api) => api.resumeAgentRun(run.id)),
    approve: (run: AgentRunRecord, only?: string[]) =>
      step(run, (api) => api.approveAgentRun(run.id, only ? { only } : {})),
    decline: (run: AgentRunRecord) => step(run, (api) => api.declineAgentRun(run.id)),
    answer: (run: AgentRunRecord, input: AgentInput) =>
      step(run, (api) => api.answerAgentRun(run.id, input)),
    undo: async (run: AgentRunRecord) => {
      const count = run.undo?.count ?? 0;
      if (await step(run, (api) => api.undoRun(run.id)))
        toast.success(`${count} ${count === 1 ? "file is" : "files are"} back where they were.`);
    },
  };
}

export type AgentWork = ReturnType<typeof useAgentWork>;
export type AgentsPage = CapabilityPageState & { extra: AgentWork };
