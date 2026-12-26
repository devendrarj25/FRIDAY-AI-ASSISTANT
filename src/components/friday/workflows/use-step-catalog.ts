/** What a step can use on this PC: every installed action with its details, read once when the Builder opens. */
import { useCallback, useEffect, useState } from "react";
import {
  listWorkflowStepCatalog,
  type WorkflowStepCatalogEntry,
} from "@/lib/friday/brain/workflow-forge";
import { listToolPacks } from "@/lib/friday/brain/tool-forge";
import type { WorkflowStep, WorkflowStepKind } from "@/lib/friday/brain/workflow-model";
import {
  listCapabilities,
  type CapabilityItem,
  type ToolParamsSchema,
} from "@/lib/friday/capability-trees";
import { deferEffect } from "@/lib/friday/defer-effect";
import { stepCatalogId } from "@/lib/friday/workflow-visual-model";

export type StepChoice = {
  /** `toolkit#action`, or the item's own id. */
  id: string;
  name: string;
  /** Where it belongs, and what it does. */
  group: string;
  summary: string;
  risk: WorkflowStepCatalogEntry["risk"];
  action?: string;
  params?: ToolParamsSchema | null;
  /** Names it takes when nothing says more. */
  inputs?: string[];
  /** Installed, but switched off now. */
  off?: boolean;
  search: string;
};

export type StepCatalog = {
  loading: boolean;
  error: string;
  entries: WorkflowStepCatalogEntry[];
  of: (kind: WorkflowStepKind) => StepChoice[];
  choice: (step: WorkflowStep) => StepChoice | undefined;
  reload: () => void;
};

const spoken = (name: string) => name.replace(/[_-]+/g, " ");
const choice = (row: Omit<StepChoice, "search">): StepChoice => ({
  ...row,
  search: `${row.name} ${row.group} ${row.summary} ${row.id}`.toLowerCase(),
});

type Actions = { name: string; summary?: string; risk?: StepChoice["risk"]; params?: unknown }[];

/** An item's own actions (a module) or commands (a plugin), when its listing carries them. */
function actionsOf(item: CapabilityItem): Actions {
  const extra = item as unknown as Record<string, unknown>;
  const rows = Array.isArray(extra["actions"])
    ? extra["actions"]
    : Array.isArray(extra["commandInfo"])
      ? extra["commandInfo"]
      : [];
  return rows
    .map((row: unknown) => (typeof row === "string" ? { name: row } : (row as Actions[number])))
    .filter((row) => typeof row?.name === "string" && row.name);
}

const TREE: Partial<Record<string, WorkflowStepKind>> = {
  skills: "skill",
  agents: "agent",
  modules: "module",
  plugins: "plugin",
  workflows: "workflow",
};

async function read() {
  const [entries, tools, index] = await Promise.all([
    listWorkflowStepCatalog(),
    listToolPacks(),
    listCapabilities(),
  ]);
  const rows = new Map<WorkflowStepKind, StepChoice[]>();
  const add = (kind: WorkflowStepKind, row: Omit<StepChoice, "search">) =>
    rows.set(kind, [...(rows.get(kind) ?? []), choice(row)]);
  const toolRows: StepChoice[] = tools.flatMap((tool) =>
    (tool.actions ?? []).map((action) =>
      choice({
        id: `${tool.id}#${action.name}`,
        name: `${tool.name}: ${spoken(action.name)}`,
        group: tool.category || "tools",
        summary: action.summary,
        risk: action.effectiveRisk,
        action: action.name,
        params: action.params,
        off: !action.enabled,
      }),
    ),
  );
  rows.set("tool", toolRows);
  for (const item of index?.items ?? []) {
    const kind = TREE[item.tree];
    if (!kind) continue;
    const base = {
      group: item.category || item.segment,
      off: !item.enabled,
      inputs: item.inputs ?? [],
    };
    const actions = kind === "module" || kind === "plugin" ? actionsOf(item) : [];
    for (const action of actions)
      add(kind, {
        ...base,
        id: `${item.id}#${action.name}`,
        name: `${item.name}: ${spoken(action.name)}`,
        summary: action.summary ?? item.summary,
        risk: action.risk ?? item.risk,
        action: action.name,
        ...(action.params ? { params: action.params as ToolParamsSchema } : {}),
      });
    if (!actions.length)
      add(kind, { ...base, id: item.id, name: item.name, summary: item.summary, risk: item.risk });
  }
  for (const entry of entries)
    if (entry.kind === "connector")
      add("connector", {
        id: entry.id,
        name: entry.name.replace(" · ", ": "),
        group: "service",
        summary: "",
        risk: entry.risk,
        ...(entry.action ? { action: entry.action } : {}),
        inputs: [...(entry.form ?? "").matchAll(/(\w+)\??:/g)].map((match) => match[1]!),
      });
  return { entries, rows };
}

export function useStepCatalog(supported: boolean): StepCatalog {
  const [state, setState] = useState<Awaited<ReturnType<typeof read>> | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setError("");
    void read().then(setState, (failure: unknown) =>
      setError(failure instanceof Error ? failure.message : "What is installed could not be read."),
    );
  }, []);
  useEffect(() => deferEffect(load), [load, supported]);
  const of = useCallback((kind: WorkflowStepKind) => state?.rows.get(kind) ?? [], [state]);
  const find = useCallback(
    (step: WorkflowStep) => {
      const id = stepCatalogId(step);
      return of(step.kind).find((row) => row.id === id || row.id.endsWith(`/${id}`));
    },
    [of],
  );
  return {
    loading: state === null && !error,
    error,
    entries: state?.entries ?? [],
    of,
    choice: find,
    reload: load,
  };
}
