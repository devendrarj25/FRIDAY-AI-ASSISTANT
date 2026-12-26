/**
 * FRIDAY · Workflow Visual Builder model: the pure helpers that turn a workflow pack's steps into graph nodes and
 * edges and back. No component here, so the page, the builder and the tests share one copy
 * (components/friday/WorkflowVisualBuilder.tsx draws it).
 */
import {
  Bell,
  Bot,
  Brain,
  CircleHelp,
  Clock,
  GitBranch,
  ListTree,
  OctagonX,
  Plug,
  Puzzle,
  Repeat,
  Sparkles,
  StickyNote,
  ToyBrick,
  Wrench,
} from "lucide-react";
import type { Connection, Edge, Node } from "@xyflow/react";
import {
  capabilityRegistry,
  type CapabilityResource,
} from "@/lib/friday/brain/capability-registry";
import {
  blankWorkflowDraft,
  normalizeWorkflowSteps,
  workflowExtras,
  type WorkflowDraft,
  type WorkflowExtras,
  type WorkflowRunResult,
  type WorkflowStep,
  type WorkflowStepCatalogEntry,
  type WorkflowStepKind,
  type WorkflowStepResult,
} from "@/lib/friday/brain/workflow-forge";
import { STEP_KINDS, childLists } from "@/lib/friday/brain/workflow-model";

export { STEP_KINDS };

export const KIND_ICON = {
  skill: Sparkles,
  tool: Wrench,
  agent: Bot,
  module: Puzzle,
  connector: Plug,
  plugin: ToyBrick,
  brain: Brain,
  ask: CircleHelp,
  branch: GitBranch,
  "for-each": Repeat,
  wait: Clock,
  workflow: ListTree,
  notify: Bell,
  stop: OctagonX,
  note: StickyNote,
} as const satisfies Record<WorkflowStepKind, unknown>;

export type VisualPack = {
  id: string;
  name: string;
  category: string;
  schedule: string;
  summary: string;
  risk: string;
  origin: "app" | "workspace" | "";
  steps: Array<{
    id: string;
    label: string;
    kind: string;
    ref: string;
    risk: string;
    action?: string;
    args?: Record<string, unknown>;
  }>;
} & WorkflowExtras;

export type StepNodeData = Record<string, unknown> & {
  label: string;
  kind: WorkflowStepKind;
  ref: string;
  risk: "safe" | "write" | "exec";
  catalogName: string;
  health: string;
  agentWorkflows: string;
  runLabel: string;
};

function asRisk(value: string): "safe" | "write" | "exec" {
  return value === "write" || value === "exec" ? value : "safe";
}

export function asWorkflowStep(
  step: {
    id?: string;
    label: string;
    kind: string;
    ref: string;
    risk: string;
    action?: string;
    args?: Record<string, unknown>;
  },
  index: number,
): WorkflowStep {
  return {
    // Everything a step holds travels with it, the steps inside it too, so a save loses none of them.
    ...normalizeWorkflowSteps([step])[0]!,
    id: step.id || `s${index + 1}`,
    label: step.label,
    ref: step.ref,
    risk: asRisk(step.risk),
  };
}

export function catalogToStep(entry: WorkflowStepCatalogEntry, index: number): WorkflowStep {
  const n = index + 1;
  return {
    id: `s${n}`,
    label: entry.name,
    kind: entry.kind,
    ref: entry.kind === "note" ? `note-${n}` : stepRefOf(entry),
    risk: entry.risk,
    ...(entry.action ? { action: entry.action } : {}),
  };
}

/** The toolkit id of a tool action's catalogue row (`toolkit#action`); any other row is its own ref. */
const stepRefOf = (entry: WorkflowStepCatalogEntry): string =>
  entry.action ? entry.id.split("#")[0]! : entry.id;

/** The step's place in the catalogue: a tool, plugin, module or service step is one action of it. */
export const stepCatalogId = (step: WorkflowStep): string =>
  step.action ? `${step.ref}#${step.action}` : step.ref;

/**
 * A step with another ref typed or picked. A tool action from the catalogue brings its own tier, and keeps the step's
 * arguments only when it takes every one of them.
 */
export function withStepRef(
  step: WorkflowStep,
  value: string,
  catalog: WorkflowStepCatalogEntry[],
): WorkflowStep {
  const { action: _action, args, ...rest } = step;
  const entry = catalog.find((item) => item.kind === step.kind && item.id === value);
  // Still being typed: nothing else is decided yet.
  if (!entry) return { ...rest, ref: value, ...(args ? { args } : {}) };
  const taken = new Set((entry.form ?? "").match(/\w+(?=\??: )/g) ?? []);
  const fits = args && Object.keys(args).every((name) => taken.has(name));
  return {
    ...rest,
    ref: stepRefOf(entry),
    risk: entry.risk,
    ...(entry.action ? { action: entry.action } : {}),
    ...(fits ? { args } : {}),
  };
}

/** Arguments typed as JSON: an object, nothing (an empty field), or why they cannot be read. */
export function readStepArgs(text: string): { args?: Record<string, unknown>; error?: string } {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return { args: value as Record<string, unknown> };
  } catch {
    /* said below */
  }
  return { error: 'Write the arguments as JSON, for example {"path": "downloads"}.' };
}

export function packToDraft(pack: VisualPack): WorkflowDraft {
  return {
    id: pack.id,
    name: pack.name,
    description: pack.summary,
    category: pack.category || "saved",
    schedule: pack.schedule || "on demand",
    steps: (pack.steps.length ? pack.steps : blankWorkflowDraft().steps).map(asWorkflowStep),
    risk: asRisk(pack.risk),
    // Inputs, triggers and the rest stay with the workflow, whatever the editor shows.
    ...workflowExtras(pack as unknown as Record<string, unknown>),
  };
}

export function riskTone(risk: string): "accent" | "warning" | "destructive" | "muted" {
  if (risk === "exec") return "destructive";
  if (risk === "write") return "warning";
  if (risk === "safe") return "accent";
  return "muted";
}

function lookupResource(
  step: WorkflowStep,
  resources: CapabilityResource[],
): CapabilityResource | undefined {
  const kind = step.kind === "connector" ? "tool" : step.kind;
  const ref = step.ref.toLowerCase();
  const tail = ref.split("/").pop() || ref;
  return resources.find((item) => {
    if (step.kind !== "note" && item.type !== kind && item.type !== "workflow") return false;
    const itemRef = item.ref.toLowerCase();
    const itemId = item.id.toLowerCase();
    return (
      itemRef === ref ||
      itemId === ref ||
      itemId.endsWith(`/${tail}`) ||
      itemRef.endsWith(`/${tail}`) ||
      itemRef === tail ||
      item.name.toLowerCase() === step.label.toLowerCase()
    );
  });
}

/** What each state of a step is called on the canvas and in a run. */
export const STATE_WORDS: Record<WorkflowStepResult["state"], string> = {
  done: "done",
  previewed: "preview",
  "needs-you": "needs you",
  skipped: "skipped",
  failed: "failed",
};

export function stepDisplay(
  step: WorkflowStep,
  catalog: WorkflowStepCatalogEntry[],
  resources: CapabilityResource[],
  run?: WorkflowRunResult | null,
): Pick<StepNodeData, "catalogName" | "health" | "agentWorkflows" | "runLabel"> {
  const entry = catalog.find(
    (item) =>
      item.id === stepCatalogId(step) ||
      item.id.endsWith(`/${step.ref}`) ||
      item.name === step.label,
  );
  const resource = lookupResource(step, resources);
  const result = run?.steps.find((item) => item.id === step.id);
  let runLabel = "";
  if (result) runLabel = STATE_WORDS[result.state];
  return {
    catalogName: resource?.name || entry?.name || step.label,
    health: resource?.health || "",
    agentWorkflows: (resource?.workflows || []).join(", "),
    runLabel,
  };
}

export function sequentialEdges(steps: WorkflowStep[]): Edge[] {
  return steps.slice(1).map((step, index) => ({
    id: `e-${steps[index]!.id}-${step.id}`,
    source: steps[index]!.id,
    target: step.id,
  }));
}

export function stepsToFlow(
  steps: WorkflowStep[],
  catalog: WorkflowStepCatalogEntry[] = [],
  resources: CapabilityResource[] = [],
  run?: WorkflowRunResult | null,
): { nodes: Node<StepNodeData>[]; edges: Edge[] } {
  const nodes: Node<StepNodeData>[] = [];
  const inner: Edge[] = [];
  let row = 0;
  const place = (list: readonly WorkflowStep[], depth: number) => {
    for (const step of list) {
      nodes.push({
        id: step.id,
        type: step.kind,
        position: { x: 48 + depth * 260, y: 24 + row * 132 },
        // A step inside another one moves with the editor's list, not on the canvas.
        ...(depth ? { draggable: false, connectable: false } : {}),
        data: {
          label: step.label,
          kind: step.kind,
          ref: step.ref,
          risk: step.risk,
          ...stepDisplay(step, catalog, resources, run),
        },
      });
      row += 1;
      for (const part of childLists(step)) {
        part.list.forEach((child, index) =>
          inner.push({
            id: `e-${step.id}-${part.key}-${child.id}`,
            source: index ? part.list[index - 1]!.id : step.id,
            target: child.id,
            ...(index ? {} : { label: SIDE_WORDS[part.key] }),
          }),
        );
        place(part.list, depth + 1);
      }
    }
  };
  place(steps, 0);
  const branched = steps.some((step) => step.when || step.parallel);
  const edges = branched ? branchEdges(steps) : sequentialEdges(steps);
  return { nodes, edges: [...edges, ...inner] };
}

const SIDE_WORDS = { then: "yes", else: "no", steps: "each" } as const;

/** Same step ids. A condition or parallel group is still one steps[] entry. */
export function branchEdges(steps: WorkflowStep[]): Edge[] {
  return steps.slice(1).map((step, index) => ({
    id: `e-${steps[index]!.id}-${step.id}`,
    source: steps[index]!.id,
    target: step.id,
    label: step.when || (step.parallel ? `parallel:${step.parallel}` : ""),
  }));
}

export function orderStepsFromGraph(
  steps: WorkflowStep[],
  nodes: Array<{ id: string; position: { x: number; y: number } }>,
  edges: Array<{ source: string; target: string }>,
): WorkflowStep[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const nodeIds = nodes.map((node) => node.id).filter((id) => byId.has(id));
  const yOf = (id: string) => nodes.find((node) => node.id === id)?.position.y ?? 0;
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const id of nodeIds) incoming.set(id, 0);
  let linked = false;
  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    linked = true;
    outgoing.set(edge.source, [...(outgoing.get(edge.source) || []), edge.target]);
    incoming.set(edge.target, (incoming.get(edge.target) || 0) + 1);
  }
  if (!linked) {
    return [...nodeIds]
      .sort((a, b) => yOf(a) - yOf(b) || a.localeCompare(b))
      .map((id) => byId.get(id)!)
      .filter(Boolean);
  }
  const starts = nodeIds
    .filter((id) => (incoming.get(id) || 0) === 0)
    .sort((a, b) => yOf(a) - yOf(b));
  const ordered: WorkflowStep[] = [];
  const seen = new Set<string>();
  const queue = [...starts];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const step = byId.get(id);
    if (step) ordered.push(step);
    for (const next of outgoing.get(id) || []) {
      incoming.set(next, Math.max(0, (incoming.get(next) || 1) - 1));
      if ((incoming.get(next) || 0) === 0 && !seen.has(next)) queue.unshift(next);
    }
  }
  for (const id of [...nodeIds].sort((a, b) => yOf(a) - yOf(b))) {
    if (seen.has(id)) continue;
    const step = byId.get(id);
    if (step) ordered.push(step);
  }
  return ordered;
}
