/** Activity: the kept runs with everything they did, or the plain run log every kind of capability writes. */
import { FilterTabs } from "@/components/friday/ui";
import type { Page } from "../capability/capability-config";
import { RECENT_RUNS, RunsPanel } from "../capability/RunsPanel";
import { RunHistory } from "./RunHistory";
import type { WorkflowsExtra } from "./use-workflows-page";

export function ActivityPanel({ page }: { page: Page<WorkflowsExtra> }) {
  const { log, setLog, runs, links, openRun, setOpenRun } = page.extra;
  return (
    <>
      <FilterTabs
        value={log}
        onChange={setLog}
        tabs={[
          { key: "runs", label: "Runs with every step" },
          { key: "log", label: "Run log" },
        ]}
      />
      {log === "runs" ? (
        <RunHistory
          runs={runs}
          links={links}
          now={page.now}
          openRun={openRun}
          onOpenRun={setOpenRun}
        />
      ) : (
        <RunsPanel
          runs={page.recent ? page.recent.slice(0, RECENT_RUNS) : null}
          error={page.recentError}
          now={page.now}
          nameOf={page.nameOf}
          askerOf={page.nameOfAny}
          onRetry={() => void page.loadRuns()}
          onRunAgain={page.runAgain}
          onClear={page.clearRuns}
          clearing={page.clearing}
          canClear={page.canClearRuns}
        />
      )}
    </>
  );
}
