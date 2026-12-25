/**
 * FRIDAY · workflows and the flow canvas
 *
 * One way each: a workflow (and one of its runs) as a graph the canvas draws and replays, and a drawn diagram as the
 * steps of a workflow draft. Nothing is run or saved here; a box no tool fits stays a note and is named.
 */
import type { WorkflowPackManifest } from "./brain/workflow-forge";
import type { WorkflowRunRecord, WorkflowRunResult } from "./brain/workflow-engine";
import {
  childLists,
  normalizeTriggers,
  type Condition,
  type WorkflowStep,
  type WorkflowStepKind,
} from "./brain/workflow-model";
import {
  emptyGraph,
  nodeOf,
  safeFlowId,
  type FlowGraph,
  type FlowGraphEdge,
  type FlowGraphNode,
  type FlowNodeKind,
  type FlowNodeStatus,
} from "./flow-graph";
import { flowStudio } from "./flow-studio-store";
import { describeTrigger } from "./self/workflow-triggers";

const GRAPH_KIND: Record<WorkflowStepKind, FlowNodeKind> = {
  tool: "tool",
  skill: "skill",
  agent: "agent",
  module: "module",
  plugin: "plugin",
  connector: "connector",
  brain: "model",
  ask: "approval",
  branch: "condition",
  "for-each": "loop",
  wait: "trigger",
  workflow: "subflow",
  notify: "note",
  stop: "error",
  note: "note",
};
const GRAPH_STATUS: Record<WorkflowRunResult["steps"][number]["state"], FlowNodeStatus> = {
  done: "ok",
  previewed: "dry-run",
  "needs-you": "awaiting-approval",
  skipped: "blocked",
  failed: "failed",
};
const PREFIX = "workflow:";

/** The workflow id behind a graph made here, or "". */
export const workflowOfGraph = (graph: Pick<FlowGraph, "id">): string =>
  graph.id.startsWith(PREFIX) ? graph.id.slice(PREFIX.length) : "";

/** A workflow as a graph: its triggers, its steps in order, both sides of a branch and the inside of a for each. */
export function workflowGraph(pack: WorkflowPackManifest): FlowGraph {
  const graph = emptyGraph(`${PREFIX}${pack.id}`, pack.name);
  const nodes: FlowGraphNode[] = [];
  const edges: FlowGraphEdge[] = [];
  const link = (source: string, target: string, label = "") =>
    edges.push({
      id: `e-${source}-${target}`,
      source,
      target,
      kind: "control",
      ...(label ? { label } : {}),
    });
  /** Draws a list after `from` and answers the nodes the next step follows. */
  const draw = (
    steps: readonly WorkflowStep[],
    from: { id: string; label: string }[],
  ): { id: string; label: string }[] => {
    let open = from;
    for (const step of steps) {
      nodes.push(
        nodeOf({
          id: step.id,
          kind: GRAPH_KIND[step.kind],
          label: step.label,
          status: "idle",
          risk: step.risk,
          detail: step.action ? `${step.ref} · ${step.action}` : step.ref,
          source: { adapter: "workflow", ref: step.ref },
        }),
      );
      for (const before of open) link(before.id, step.id, before.label);
      open = [{ id: step.id, label: "" }];
      if (step.kind === "branch") {
        open = childLists(step).flatMap((part) => {
          const label = part.key === "then" ? "yes" : "no";
          return draw(part.list, [{ id: step.id, label }]);
        });
      } else if (step.kind === "for-each") draw(step.steps ?? [], [{ id: step.id, label: "each" }]);
      else if (step.kind === "stop") open = [];
    }
    return open;
  };
  const triggers = normalizeTriggers(pack.triggers, pack.schedule);
  const starts = triggers.map((trigger, index) => {
    const id = `trigger-${index + 1}`;
    nodes.push(
      nodeOf({
        id,
        kind: "trigger",
        label: describeTrigger(trigger),
        status: trigger.enabled === false ? "disabled" : "idle",
        source: { adapter: "workflow", ref: trigger.kind },
      }),
    );
    return { id, label: "" };
  });
  draw(pack.steps, starts);
  return {
    ...graph,
    nodes,
    edges,
    groups: [{ id: "steps", title: "Steps", nodeIds: nodes.map((node) => node.id) }],
  };
}

/** What one run did, as the canvas replays it. A step in a for each shows its last item. */
export const workflowRunRows = (
  run: Pick<WorkflowRunResult, "steps">,
): { nodeId: string; status: FlowNodeStatus; detail?: string }[] =>
  run.steps.map((step) => ({
    nodeId: step.id,
    status: GRAPH_STATUS[step.state],
    ...(step.private ? {} : { detail: step.detail }),
  }));

/** Opens a workflow on the canvas, with one of its runs replayed over it. */
export function openWorkflowInStudio(pack: WorkflowPackManifest, run?: WorkflowRunRecord): void {
  flowStudio.openBoard(workflowGraph(pack), run ? "watch" : "chart");
  if (!run) return;
  flowStudio.beginRun(run.runId);
  flowStudio.noteMany(run.runId, workflowRunRows({ steps: run.results }), run.startedAt);
}

/**
 * "Run from here" on a workflow's graph: the newest run that did not finish goes on from this step with what was done.
 * Without one there is nothing to go on with, and it says so.
 */
export async function runWorkflowFrom(
  graph: Pick<FlowGraph, "id">,
  stepId: string,
): Promise<{ ok: boolean; detail: string }> {
  const id = workflowOfGraph(graph);
  if (!id) return { ok: false, detail: "This drawing is not a workflow, so nothing was run." };
  const { resumeWorkflowRun, workflowRuns } = await import("./brain/workflow-engine");
  const run = (await workflowRuns(id, 10)).find((row) =>
    ["failed", "partly", "stopped"].includes(row.state),
  );
  if (!run)
    return {
      ok: false,
      detail:
        "No run of this workflow stopped part way, so there is nothing to go on with. Run it.",
    };
  const result = await resumeWorkflowRun(run.runId, { from: stepId });
  return { ok: result.ok, detail: result.error ?? result.summary };
}

/* ------------------------------------------------------------- a drawing as steps */

const YES = /^(?:yes|y|true|ok|haan|ha|हाँ|हां)$/i;
const NO = /^(?:no|n|false|else|otherwise|nahi|nahin|नहीं)$/i;

type Outline = {
  node: FlowGraphNode;
  yes?: Outline[];
  no?: Outline[];
};

/** The boxes in the order they are drawn, with both sides of a decision and what follows them once. */
export function outlineOf(graph: FlowGraph): Outline[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const next = new Map<string, FlowGraphEdge[]>();
  const incoming = new Set<string>();
  for (const edge of graph.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    next.set(edge.source, [...(next.get(edge.source) ?? []), edge]);
    incoming.add(edge.target);
  }
  const reach = (id: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(id)) return seen;
    seen.add(id);
    for (const edge of next.get(id) ?? []) reach(edge.target, seen);
    return seen;
  };
  const done = new Set<string>();
  const walk = (start: string[], until: ReadonlySet<string>): Outline[] => {
    const out: Outline[] = [];
    const queue = [...start];
    while (queue.length) {
      const id = queue.shift()!;
      if (done.has(id) || until.has(id)) continue;
      done.add(id);
      const node = byId.get(id)!;
      const ways = next.get(id) ?? [];
      const decides =
        ways.length > 1 &&
        (node.kind === "condition" ||
          /\?\s*$/.test(node.label) ||
          ways.some((edge) => YES.test(edge.label ?? "") || NO.test(edge.label ?? "")));
      if (!decides) {
        out.push({ node });
        queue.push(...ways.map((edge) => edge.target));
        continue;
      }
      const no = ways.find((edge) => NO.test(edge.label ?? "")) ?? ways[1]!;
      const yes = ways.filter((edge) => edge !== no).map((edge) => edge.target);
      const left = new Set(yes.flatMap((target) => [...reach(target)]));
      const after = new Set([...reach(no.target)].filter((target) => left.has(target)));
      const stop = new Set([...until, ...after]);
      out.push({ node, yes: walk(yes, stop), no: walk([no.target], stop) });
      queue.push(...after);
    }
    return out;
  };
  const roots = graph.nodes.filter((node) => !incoming.has(node.id)).map((node) => node.id);
  return walk(roots.length ? roots : graph.nodes.slice(0, 1).map((node) => node.id), new Set());
}

/** The drawing in words, decisions and all, for the model that writes the workflow. */
export function describeDiagram(graph: FlowGraph): string {
  const lines = (list: Outline[], indent: string): string[] =>
    list.flatMap(({ node, yes, no }, index) => [
      `${indent}${index + 1}. ${node.label}`,
      ...(yes ? [`${indent}   If yes:`, ...lines(yes, `${indent}      `)] : []),
      ...(no?.length ? [`${indent}   If no:`, ...lines(no, `${indent}      `)] : []),
    ]);
  return lines(outlineOf(graph), "").join("\n") || graph.title;
}

export type DiagramDraft = {
  steps: WorkflowStep[];
  /** Boxes no installed action fits; they became notes to finish by hand. */
  open: string[];
};

/**
 * A drawing as draft steps. `match` finds the installed action a box means (or nothing). A decision becomes a branch
 * that asks the owner, because a drawing says what is decided and not how to find it out.
 */
export async function stepsFromDiagram(
  graph: FlowGraph,
  match: (label: string) => Promise<Partial<WorkflowStep> | null> | Partial<WorkflowStep> | null,
): Promise<DiagramDraft> {
  const open: string[] = [];
  const make = async (list: Outline[]): Promise<WorkflowStep[]> => {
    const steps: WorkflowStep[] = [];
    for (const { node, yes, no } of list) {
      const id = safeFlowId(node.id).replace(/[.:]/g, "_");
      const base = { id, label: node.label, ref: node.label, risk: "safe" as const };
      if (yes) {
        const condition: Condition = { value: `{{steps.${id}_ask.answer}}`, op: "yes" };
        steps.push(
          { ...base, id: `${id}_ask`, kind: "ask", ref: "ask", question: node.label, fields: [] },
          {
            ...base,
            kind: "branch",
            ref: "branch",
            if: condition,
            then: await make(yes),
            else: await make(no ?? []),
          },
        );
        continue;
      }
      const found = await match(node.label);
      if (!found) open.push(node.label);
      steps.push(found ? { ...base, kind: "tool", ...found } : { ...base, kind: "note" });
    }
    return steps;
  };
  return { steps: await make(outlineOf(graph)), open };
}

/** The installed action whose words fit a box closely enough, from the router every request goes through. */
export async function matchBox(label: string): Promise<Partial<WorkflowStep> | null> {
  const [{ listToolPacks }, { rankActions }] = await Promise.all([
    import("./brain/tool-forge"),
    import("./brain/tool-router"),
  ]);
  const best = rankActions(label, await listToolPacks())[0];
  if (!best?.action || best.score < 0.72) return null;
  return {
    kind: "tool",
    ref: best.tool.id,
    action: best.action.name,
    risk: best.action.effectiveRisk,
  };
}
