/** In the list: the next start by the clock, else what it listens to, and how long it is. */
import { flattenSteps } from "@/lib/friday/brain/workflow-model";
import { nextRunOf } from "@/lib/friday/self/workflow-schedule";
import { describeTrigger } from "@/lib/friday/self/workflow-triggers";
import { whenOf } from "@/lib/friday/workflow-agenda";
import type { Page } from "../capability/capability-config";
import type { CapabilityView } from "../capability/capability-model";
import { triggersOf } from "./pack-of";
import type { WorkflowsExtra } from "./use-workflows-page";

export function StartsCell({ row, page }: { row: CapabilityView; page: Page<WorkflowsExtra> }) {
  const pack = page.extra.packFor(row.id);
  if (!pack) return null;
  const triggers = triggersOf(pack).filter((trigger) => trigger.enabled !== false);
  const next = pack.enabled ? nextRunOf(pack, page.now) : null;
  const first = triggers[0];
  const steps = flattenSteps(pack.steps).length;
  return (
    <span className="flex min-w-[8rem] max-w-[13rem] flex-col whitespace-normal">
      <span className="text-note text-foreground">
        {next
          ? `next ${whenOf(next, page.now)}`
          : first
            ? describeTrigger(first, page.now)
            : "when you run it"}
      </span>
      <span className="text-note text-muted-foreground">
        {steps} step{steps === 1 ? "" : "s"}
        {triggers.length > 1 ? ` · ${triggers.length} ways to start` : ""}
      </span>
    </span>
  );
}
