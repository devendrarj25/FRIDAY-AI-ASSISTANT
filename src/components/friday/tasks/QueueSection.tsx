/** The work FRIDAY has in hand: what runs now, what stands in line and in which order, and what stopped. */
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CircleDot,
  ListOrdered,
  Loader2,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Square,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { JobsPanel } from "@/components/friday/capability/JobsPanel";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { EmptyState, FilterTabs, HudPanel, StatusPill } from "@/components/friday/ui";
import { CAPABILITY_TREES } from "@/lib/friday/brain/capability-words";
import { extractDeadline, looksLikeHorizonGoal } from "@/lib/friday/self/horizon-goals";
import { taskGraph, type TaskGraph } from "@/lib/friday/self/task-graph";
import { ledger, type TaskRecord } from "@/lib/friday/self/task-ledger";
import { registerTaskRunners } from "@/lib/friday/self/task-runners";
import { filterGraphs, summarizeTaskErrors, type TasksFilter } from "@/lib/friday/tasks-awareness";
import { GraphRow } from "./GraphRow";
import { clockTime } from "./clock";

const FILTERS: { key: TasksFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "live", label: "Live" },
  { key: "queued", label: "Queued" },
  { key: "paused", label: "Paused" },
  { key: "waiting", label: "Waiting" },
  { key: "failed", label: "Failed" },
  { key: "done", label: "Done" },
  { key: "idle", label: "Idle" },
];
const FIRST = 20;

function LogIcon({ level }: { level: "info" | "ok" | "warn" | "error" }) {
  if (level === "ok") return <Check className="size-3.5 text-success" />;
  if (level === "warn") return <ShieldAlert className="size-3.5 text-warning" />;
  if (level === "error") return <X className="size-3.5 text-destructive" />;
  return <CircleDot className="size-3.5 text-muted-foreground" />;
}

/** One run of the ledger that has not ended, with its last lines. */
export function LiveTask({ task }: { task: TaskRecord }) {
  const lines = task.logs.slice(-5);
  return (
    <li className="border-b border-border/60 py-2 last:border-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm">{task.title}</p>
          <p className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
            <StatusPill
              label={task.status}
              tone={task.status === "awaiting-approval" ? "warning" : "primary"}
            />
            {task.kind} · since {clockTime(task.startedAt)}
            {task.progress ? ` · ${task.progress}%` : ""}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className={SMALL_BUTTON}
          aria-label={`Cancel ${task.title}`}
          onClick={() => ledger.cancel(task.id)}
        >
          <Square className="size-3" /> Cancel
        </Button>
      </div>
      {lines.length ? (
        <ol className="mt-1.5 space-y-0.5 border-l border-border pl-3 text-meta text-muted-foreground">
          {lines.map((log, index) => (
            <li key={`${log.at}-${index}`} className="flex items-start gap-1.5">
              <span className="mt-0.5">
                <LogIcon level={log.level} />
              </span>
              <span className="min-w-0 break-words">
                {clockTime(log.at)} {log.line}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}

export function QueueSection({
  graphs,
  queue,
  runningId,
  idlePaused,
  live,
  tasks,
  now,
  filter,
  onFilter,
  query,
  onQuery,
  follow,
  onFollow,
  item,
}: {
  graphs: TaskGraph[];
  queue: { id: string; request: string; position: number }[];
  runningId: string | null;
  idlePaused: boolean;
  /** The ledger's runs that have not ended. */
  live: TaskRecord[];
  tasks: TaskRecord[];
  now: number;
  filter: TasksFilter;
  onFilter: (filter: TasksFilter) => void;
  query: string;
  onQuery: (text: string) => void;
  follow: boolean;
  onFollow: (on: boolean) => void;
  /** The job a link opened. */
  item?: string | undefined;
}) {
  const [draft, setDraft] = useState("");
  const [openId, setOpenId] = useState<string | null>(item ?? null);
  const [blocker, setBlocker] = useState("");
  const [limit, setLimit] = useState(FIRST);
  // Filtering a long list follows typing at low priority, so the field never lags.
  const deferred = useDeferredValue(query);
  const shown = useMemo(
    () => filterGraphs(graphs, { filter, query: deferred }),
    [graphs, filter, deferred],
  );
  const errors = summarizeTaskErrors(graphs, tasks);
  const line = useRef<HTMLUListElement | null>(null);

  // Following: the job that runs stays in view.
  useEffect(() => {
    if (!follow || !runningId) return;
    const row = [...(line.current?.children ?? [])].find(
      (one) => one.getAttribute("data-graph") === runningId,
    );
    row?.scrollIntoView?.({ block: "nearest" });
  }, [follow, runningId]);

  const queueWork = () => {
    const text = draft.trim();
    if (!text) return;
    registerTaskRunners();
    const deadline = extractDeadline(text);
    const { id } = taskGraph.submit(
      text,
      looksLikeHorizonGoal(text)
        ? { horizon: { goal: text, ...(deadline ? { deadline } : {}) }, promptOrigin: "typed" }
        : { promptOrigin: "typed" },
    );
    if (!id) {
      toast.error("FRIDAY did not take this job. Say it in other words.");
      return;
    }
    setDraft("");
    toast.success("Queued. It starts when its turn comes.");
  };
  const runNext = async () => {
    registerTaskRunners();
    const waiting = taskGraph.getSnapshot().queue.length;
    void taskGraph.pump();
    toast.message(
      runningId
        ? "One job runs already; the next starts when it ends."
        : waiting
          ? "Starting the next job."
          : "Nothing stands in line.",
    );
  };
  const count = (key: TasksFilter) => filterGraphs(graphs, { filter: key }).length;

  return (
    <>
      <HudPanel
        title="Queue"
        icon={ListOrdered}
        hint={`${shown.length}/${graphs.length} jobs · ${queue.length} in line${idlePaused ? " · idle paused" : ""}`}
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              aria-pressed={follow}
              title="Keep the job that runs in view"
              onClick={() => onFollow(!follow)}
            >
              {follow ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
              {follow ? "Pause follow" : "Follow"}
            </Button>
            <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={() => runNext()}>
              <Play className="size-3.5" /> Run next
            </Button>
          </>
        }
      >
        <div className="mb-2 flex gap-2">
          <Input
            value={draft}
            aria-label="New job for FRIDAY"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              queueWork();
            }}
            placeholder="Queue a multi-step job for FRIDAY: check the backup, then list the large files"
            className="h-8 text-sm"
          />
          <Button
            size="sm"
            disabled={!draft.trim()}
            title={draft.trim() ? undefined : "Write the job first"}
            onClick={queueWork}
          >
            <Plus className="size-3.5" /> Queue
          </Button>
        </div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <FilterTabs
            label="State"
            value={filter}
            onChange={(key) => onFilter(key as TasksFilter)}
            tabs={FILTERS.map(({ key, label }) => ({ key, label: `${label} (${count(key)})` }))}
          />
          <Input
            value={query}
            aria-label="Search the queue"
            onChange={(event) => onQuery(event.target.value)}
            placeholder="Search the queue"
            className="h-8 min-w-[12rem] flex-1 font-mono text-xs"
          />
        </div>
        {shown.length ? (
          <ul ref={line}>
            {shown.slice(0, limit).map((graph) => (
              <GraphRow
                key={graph.id}
                graph={graph}
                position={queue.find((entry) => entry.id === graph.id)?.position}
                open={openId === graph.id}
                onToggle={() => {
                  setBlocker("");
                  setOpenId((id) => (id === graph.id ? null : graph.id));
                }}
                blocker={openId === graph.id ? blocker : ""}
                onBlocker={setBlocker}
              />
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={ListOrdered}
            title={graphs.length ? "No job matches this filter." : "FRIDAY has no job in line."}
            hint="Queue a numbered list or a “then” job here, or ask FRIDAY to run something in the background."
            {...(graphs.length
              ? {
                  action: (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onFilter("all");
                        onQuery("");
                      }}
                    >
                      Show all
                    </Button>
                  ),
                }
              : {})}
          />
        )}
        {shown.length > limit ? (
          <div className="mt-2 flex justify-center">
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => setLimit((n) => n + FIRST)}
            >
              Show more ({shown.length - limit})
            </Button>
          </div>
        ) : null}
        {errors ? (
          <details className="mt-2">
            <summary className="cursor-pointer text-meta text-destructive">
              What went wrong lately
            </summary>
            <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded-ctl bg-background p-3 text-data leading-relaxed text-destructive">
              {errors}
            </pre>
          </details>
        ) : null}
      </HudPanel>
      <HudPanel title="Running now" icon={Loader2} hint={`${live.length} live`}>
        {live.length ? (
          <ul>
            {live.map((task) => (
              <LiveTask key={task.id} task={task} />
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No task running"
            hint="Chat, installs, imports, scans and repairs show here while they work, with their progress."
          />
        )}
      </HudPanel>
      {CAPABILITY_TREES.map((kind) => (
        <JobsPanel key={kind} kind={kind} nameOf={(id) => id.split("/").at(-1) ?? id} now={now} />
      ))}
    </>
  );
}
