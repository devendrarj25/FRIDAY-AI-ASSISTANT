/**
 * FRIDAY · Workflow Visual Builder route. The builder itself is components/friday/WorkflowVisualBuilder.tsx (its own
 * module so the Workflows page can load it on demand and this route file stays small in the first bundle).
 */
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppShell } from "@/components/friday/AppShell";
import { WorkflowVisualBuilder } from "@/components/friday/WorkflowVisualBuilder";

export const Route = createFileRoute("/workflow-visual")({
  head: () => ({
    meta: [
      { title: "Visual Builder — FRIDAY Console" },
      {
        name: "description",
        content:
          "Node graph of installed FRIDAY workflow.json packs. Edits save through the existing installPack path.",
      },
    ],
  }),
  component: WorkflowVisualRoute,
});

function WorkflowVisualRoute() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return (
    <AppShell
      title="Workflows"
      subtitle="Visual Builder — installed workflow.json steps as a node graph"
    >
      <WorkflowVisualBuilder selectedId={selectedId} onSelect={setSelectedId} />
    </AppShell>
  );
}
