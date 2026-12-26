/** The Work column of the list: what an agent does now, and how often its work went well. */
import { StatusPill } from "@/components/friday/ui";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { nowOf } from "./agent-list";
import { RUN_STATUS } from "./agent-view";
import type { AgentsPage } from "./use-agent-work";

export function AgentWorkCell({ row, page }: { row: CapabilityView; page: AgentsPage }) {
  const run = nowOf(page.extra.runs, row.id);
  const used = page.usage?.toolkits[row.id];
  return (
    <span className="flex min-w-[8rem] flex-col items-start gap-0.5">
      {run ? (
        <button
          type="button"
          title={run.progress.line}
          aria-label={`${row.name}: ${RUN_STATUS[run.status].label}. Open the run`}
          className="rounded-ctl focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => page.extra.showRun(run.id)}
        >
          <StatusPill {...RUN_STATUS[run.status]} />
        </button>
      ) : (
        <span className="text-note text-muted-foreground">idle</span>
      )}
      <span className="text-note text-muted-foreground">
        {used?.runs ? `${Math.round((used.ok / used.runs) * 100)}% went well` : "no work yet"}
      </span>
    </span>
  );
}
