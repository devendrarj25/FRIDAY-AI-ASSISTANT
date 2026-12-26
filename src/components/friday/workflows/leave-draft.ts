/** Throws a changed draft away only after a yes. True when there was nothing to lose, or he said so. */
import { askConfirm } from "@/lib/friday/ask-owner";
import { workflowBuilder } from "@/lib/friday/workflow-builder-store";

export async function leaveDraft(): Promise<boolean> {
  if (!workflowBuilder.dirty()) return true;
  return askConfirm({
    title: "Leave the workflow in the Builder?",
    lines: [`“${workflowBuilder.get().draft?.name}” has changes that are not saved. They go.`],
    confirmLabel: "Throw them away",
    destructive: true,
  });
}
