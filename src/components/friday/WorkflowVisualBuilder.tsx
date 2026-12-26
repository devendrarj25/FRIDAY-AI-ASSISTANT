/**
 * The diagram of the workflow being built: the same steps as the form view, on a canvas. Drag or connect to change the
 * order, press a step to open its form beside the canvas, Delete takes one out. Steps inside a decision or a loop are
 * drawn in place and move in the form. Every change goes to the one draft, so undo and the form see it at once.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { StickyNote } from "lucide-react";
import { StatusPill, toneForStatus } from "@/components/friday/ui";
import { capabilityRegistry } from "@/lib/friday/brain/capability-registry";
import type {
  WorkflowRunResult,
  WorkflowStep,
  WorkflowStepCatalogEntry,
} from "@/lib/friday/brain/workflow-forge";
import { flattenSteps, removeStep } from "@/lib/friday/brain/workflow-model";
import {
  KIND_ICON,
  STEP_KINDS,
  orderStepsFromGraph,
  riskTone,
  stepsToFlow,
  type StepNodeData,
} from "@/lib/friday/workflow-visual-model";

function StepNode({ data, selected }: NodeProps<Node<StepNodeData>>) {
  const Icon = KIND_ICON[data.kind] ?? StickyNote;
  const uses = data.catalogName !== data.label ? data.catalogName : "";
  const ref = data.ref === data.kind ? "" : data.ref;
  return (
    <div
      className={`min-w-[14rem] max-w-[18rem] rounded-ctl border bg-surface px-2 py-2 shadow-none ${selected ? "border-primary ring-1 ring-primary" : "border-primary/40"}`}
      data-kind={data.kind}
    >
      <Handle type="target" position={Position.Top} className="!size-2 !bg-primary" />
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 size-3.5 shrink-0 text-primary" />
        <div className="min-w-0 space-y-1">
          <p className="break-words text-meta text-primary">{data.label}</p>
          {uses || ref ? (
            <p className="truncate text-meta-sm text-muted-foreground">
              {[uses, ref].filter(Boolean).join(" · ")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-1">
            <StatusPill label={data.kind} tone="primary" />
            {data.risk !== "safe" ? (
              <StatusPill label={data.risk} tone={riskTone(data.risk)} />
            ) : null}
            {data.health ? (
              <StatusPill label={data.health} tone={toneForStatus(data.health)} />
            ) : null}
            {data.runLabel ? (
              <StatusPill label={data.runLabel} tone={toneForStatus(data.runLabel)} />
            ) : null}
          </div>
          {data.agentWorkflows ? (
            <p className="text-meta-sm text-muted-foreground">
              agent chain · {data.agentWorkflows}
            </p>
          ) : null}
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} className="!size-2 !bg-primary" />
    </div>
  );
}

const nodeTypes: NodeTypes = Object.fromEntries(STEP_KINDS.map((kind) => [kind, StepNode]));

export function WorkflowVisualBuilder({
  steps,
  catalog,
  run = null,
  selected,
  onSelect,
  onSteps,
  disabled = false,
}: {
  steps: readonly WorkflowStep[];
  catalog: WorkflowStepCatalogEntry[];
  /** The last preview or run, shown on the steps. */
  run?: WorkflowRunResult | null;
  selected: string;
  onSelect: (id: string) => void;
  onSteps: (steps: WorkflowStep[]) => void;
  disabled?: boolean;
}) {
  const { resources } = useSyncExternalStore(
    capabilityRegistry.subscribe,
    capabilityRegistry.getSnapshot,
    capabilityRegistry.getSnapshot,
  );
  const seeded = useMemo(
    () => stepsToFlow([...steps], catalog, resources, run),
    [steps, catalog, resources, run],
  );
  const [nodes, setNodes, onNodesChange] = useNodesState(seeded.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(seeded.edges);

  useEffect(() => {
    setNodes((current) => {
      const at = new Map(current.map((node) => [node.id, node]));
      const sameChain =
        current.length === seeded.nodes.length &&
        current.every((node, index) => node.id === seeded.nodes[index]?.id);
      return seeded.nodes.map((node) => ({
        ...node,
        // A new order is laid out again; a changed label leaves everything where it was put.
        ...(sameChain ? { position: at.get(node.id)!.position } : {}),
        selected: node.id === selected,
      }));
    });
    setEdges(seeded.edges);
  }, [seeded, selected, setEdges, setNodes]);

  const top = useMemo(() => new Set(steps.map((step) => step.id)), [steps]);
  const reorder = useCallback(
    (links: { source: string; target: string }[]) => {
      const next = orderStepsFromGraph(
        [...steps],
        nodes.filter((node) => top.has(node.id)),
        links.filter((edge) => top.has(edge.source) && top.has(edge.target)),
      );
      if (next.some((step, index) => step.id !== steps[index]?.id)) onSteps(next);
      // Dropped where it was: it goes back to its place in the row.
      else
        setNodes((current) =>
          current.map((node, i) => ({
            ...node,
            position: seeded.nodes[i]?.position ?? node.position,
          })),
        );
    },
    [nodes, onSteps, seeded.nodes, setNodes, steps, top],
  );
  const onConnect = (link: Connection) =>
    reorder([
      ...edges.filter((edge) => edge.source !== link.source && edge.target !== link.target),
      { source: link.source, target: link.target },
    ]);

  const height = Math.min(44, Math.max(24, flattenSteps(steps).length * 8));
  return (
    <div
      className="workflow-visual-canvas overflow-hidden rounded-ctl border border-primary/20 bg-surface"
      style={{ height: `${height}rem` }}
      data-testid="workflow-visual-canvas"
    >
      <ReactFlow
        // The canvas shows the panel behind it, not the library's own grey.
        className="!bg-transparent"
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        nodesDraggable={!disabled}
        nodesConnectable={!disabled}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeClick={(_, node) => onSelect(node.id)}
        onPaneClick={() => onSelect("")}
        // By where it was dropped: the lines of the old order would only put it back.
        onNodeDragStop={() => reorder([])}
        onBeforeDelete={async () => !disabled && flattenSteps(steps).length > 1}
        onNodesDelete={(gone) => {
          const left = gone.reduce<WorkflowStep[]>(
            (all, node) => removeStep(all, node.id),
            [...steps],
          );
          if (left.length) onSteps(left);
        }}
        fitView
        fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
        minZoom={0.2}
        deleteKeyCode={["Backspace", "Delete"]}
        proOptions={{ hideAttribution: false }}
      >
        <Background
          gap={16}
          size={1}
          color="color-mix(in srgb, var(--primary) 25%, transparent)"
          bgColor="transparent"
        />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
