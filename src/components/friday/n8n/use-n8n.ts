/** Everything the n8n page knows: the one connection, its workflows, their runs and the owner's settings. */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import { disconnectConnector, useConnectors, verifyConnector } from "@/lib/friday/connectors";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi } from "@/lib/friday/desktop";
import {
  connectN8nOnOpen,
  importIntoN8n,
  n8nRuns,
  n8nWorkflows,
  runN8nWorkflow,
  switchN8nWorkflow,
  type N8nRun,
  type N8nWorkflow,
} from "@/lib/friday/n8n";
import { n8nExecutions, type N8nExecution } from "@/lib/friday/n8n-page";
import { n8nSettings, setN8nSetting, type N8nSettings } from "@/lib/friday/n8n-settings";
import { workflowBuilder } from "@/lib/friday/workflow-builder-store";
import { WORKFLOWS_ADDRESS } from "@/lib/friday/workflows-sections";
import { leaveDraft } from "../workflows/leave-draft";
import { draftFromPack } from "../workflows/pack-of";

const words = (failure: unknown) =>
  failure instanceof Error ? failure.message : "It did not work.";

export function useN8n() {
  const navigate = useNavigate();
  const { connectors, loading, supported, refresh } = useConnectors();
  const connector = connectors.find((row) => row.id === "n8n") ?? null;
  const connected = connector?.connected === true;
  const [workflows, setWorkflows] = useState<N8nWorkflow[] | null>(null);
  const [workflowsError, setWorkflowsError] = useState("");
  const [executions, setExecutions] = useState<N8nExecution[] | null>(null);
  const [executionsError, setExecutionsError] = useState("");
  const [runs, setRuns] = useState<N8nRun[]>(() => n8nRuns());
  const [settings, setSettings] = useState<N8nSettings>(() => n8nSettings());
  const [busy, setBusy] = useState<string | null>(null);

  const loadWorkflows = useCallback(async () => {
    const answer = await n8nWorkflows();
    if (answer.ok) {
      setWorkflows(answer.workflows);
      setWorkflowsError("");
    } else setWorkflowsError(answer.error);
    return answer.ok;
  }, []);
  const loadExecutions = useCallback(async () => {
    const answer = await n8nExecutions();
    if (answer.ok) {
      setExecutions(answer.runs);
      setExecutionsError("");
    } else setExecutionsError(answer.error);
    return answer.ok;
  }, []);

  // One look at the connection when the page opens, unless he switched that off.
  const looked = useRef(false);
  useEffect(() => {
    if (!supported || loading || looked.current) return;
    looked.current = true;
    return deferEffect(() => void connectN8nOnOpen().then(() => refresh()));
  }, [supported, loading, refresh]);
  useEffect(() => {
    if (!connected) return;
    return deferEffect(() => {
      void loadWorkflows();
      void loadExecutions();
    });
  }, [connected, loadWorkflows, loadExecutions]);

  const act = async (key: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await work();
    } catch (failure) {
      toast.error(words(failure));
    } finally {
      setBusy(null);
    }
  };

  const check = () =>
    act("check", async () => {
      const answer = await verifyConnector("n8n");
      await refresh();
      if (!answer?.ok) {
        toast.error(answer?.error || "n8n did not answer.");
        return;
      }
      await Promise.all([loadWorkflows(), loadExecutions()]);
      toast.success("n8n answered.");
    });

  return {
    supported,
    loading,
    connector,
    connected,
    workflows: connected ? workflows : null,
    workflowsError,
    loadWorkflows,
    executions: connected ? executions : null,
    executionsError,
    loadExecutions,
    runs,
    settings,
    busy,
    check,
    /** Everything on the page is read again. */
    reload: () =>
      act("reload", async () => {
        await refresh();
        if (!connected) {
          toast.message("n8n is not connected, so there is nothing to read.");
          return;
        }
        const [flows, past] = await Promise.all([loadWorkflows(), loadExecutions()]);
        // A read that failed says why in its own tab.
        if (flows && past) toast.success("Workflows and runs read again.");
      }),
    disconnect: async () => {
      const yes = await askConfirm({
        title: "Disconnect n8n?",
        lines: [
          "FRIDAY forgets its address and key. Your workflows stay in n8n.",
          "Workflows of FRIDAY that use n8n skip or fail that step until you connect it again.",
        ],
        confirmLabel: "Disconnect",
        destructive: true,
      });
      if (!yes) return;
      await act("disconnect", async () => {
        const answer = await disconnectConnector("n8n");
        await refresh();
        if (answer?.ok) toast.success("n8n is disconnected.");
        else toast.error(answer?.error || "It could not be disconnected.");
      });
    },
    openConnectors: () => void navigate({ to: "/connectors" }),
    switchOn: (row: N8nWorkflow, on: boolean) =>
      act(`switch:${row.id}`, async () => {
        const answer = await switchN8nWorkflow(row.id, on);
        if (answer.ok) toast.success(`${row.name} is ${on ? "on" : "off"} in n8n.`);
        else toast.error(answer.error);
        await loadWorkflows();
      }),
    run: (row: Pick<N8nWorkflow, "id" | "name">, payload: unknown) =>
      act(`run:${row.id}`, async () => {
        const answer = await runN8nWorkflow(row, payload);
        if (answer.ok) toast.success(answer.detail);
        else toast.error(answer.error);
        setRuns(n8nRuns());
        await loadExecutions();
      }),
    /** Adds a whole workflow to n8n, switched off there. */
    addToN8n: (key: string, workflow: unknown) =>
      act(`add:${key}`, async () => {
        const answer = await importIntoN8n(workflow);
        if (answer.ok) toast.success(answer.detail);
        else toast.error(answer.error);
        await loadWorkflows();
      }),
    /** Turns an n8n workflow into steps of FRIDAY and opens them in the Builder, where they are checked and saved. */
    makeFridays: (key: string, workflow: unknown) =>
      act(`make:${key}`, async () => {
        const read = desktopApi()?.workflowFromN8n;
        if (!read) {
          toast.error("This needs the FRIDAY desktop app.");
          return;
        }
        const answer = await read(workflow);
        if (!answer.ok || !answer.pack) {
          toast.error(answer.error || "It could not be read as a workflow.");
          return;
        }
        if (!(await leaveDraft())) return;
        const draft = draftFromPack(answer.pack);
        const left = answer.unmapped ?? [];
        workflowBuilder.open(draft, {
          unsaved: true,
          note: left.length
            ? `No step here does what ${left.map((node) => node.name).join(", ")} did in n8n. What is left of ${left.length === 1 ? "it is a note or nothing" : "them are notes or nothing"}: put a real step in its place before you use it.`
            : "Every part of the n8n workflow became a step. Look it over, then save it.",
        });
        await navigate(WORKFLOWS_ADDRESS.link({ section: "builder" }) as never);
      }),
    set: (key: keyof N8nSettings, value: boolean) => setSettings(setN8nSetting(key, value)),
  };
}

export type N8nState = ReturnType<typeof useN8n>;
