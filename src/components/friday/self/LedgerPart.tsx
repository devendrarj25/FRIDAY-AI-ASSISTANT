/** Everything FRIDAY tracked as a task, with a filter, and the long requests that survive a restart. */
import { useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CheckCircle2, Clock, Copy, ListChecks, Milestone, XCircle } from "lucide-react";
import { toast } from "sonner";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { DataTable, EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { askConfirm } from "@/lib/friday/ask-owner";
import { copyText } from "@/lib/friday/clipboard";
import { routeTarget } from "@/lib/friday/notifications";
import { taskGraph } from "@/lib/friday/self/task-graph";
import { ledger, type TaskRecord } from "@/lib/friday/self/task-ledger";
import { useLedger, useTaskGraph } from "@/lib/friday/self/use-self";
import { stateTone, TILE } from "./self-tones";

const live = (task: TaskRecord) =>
  task.status === "running" || task.status === "queued" || task.status === "awaiting-approval";
const failed = (task: TaskRecord) => task.status === "failed" || task.status === "timeout";

const TABS = [
  { key: "all", label: "All", keep: () => true },
  { key: "live", label: "Running", keep: live },
  { key: "failed", label: "Failed", keep: failed },
  { key: "done", label: "Done", keep: (task: TaskRecord) => task.status === "done" },
] as const;

function StateIcon({ task }: { task: TaskRecord }) {
  if (task.status === "done") return <CheckCircle2 className="size-4 shrink-0 text-accent" />;
  if (failed(task)) return <XCircle className="size-4 shrink-0 text-destructive" />;
  return <Clock className="size-4 shrink-0 text-warning" />;
}

function TaskLedgerPanel({ now }: { now: number }) {
  const navigate = useNavigate();
  const { tasks } = useLedger();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const kept = tasks.filter((task) =>
    words.every((word) =>
      `${task.kind} ${task.title} ${task.id} ${task.error ?? ""}`.toLowerCase().includes(word),
    ),
  );
  const rows = kept.filter(TABS.find((tab) => tab.key === status)!.keep);
  const running = tasks.filter(live);

  const cancelAll = async () => {
    const yes = await askConfirm({
      title: `Cancel all ${running.length} running tasks?`,
      lines: running.slice(0, 8).map((task) => `${task.kind}: ${task.title}`),
      confirmLabel: "Cancel all",
      cancelLabel: "Keep working",
      destructive: true,
    });
    if (!yes) return;
    ledger.cancelAll();
    toast.success("Every running task was asked to stop.");
  };
  const clear = async () => {
    const yes = await askConfirm({
      title: "Clear the finished tasks?",
      lines: ["The history of finished work goes. What still runs stays."],
      confirmLabel: "Clear history",
      destructive: true,
    });
    if (!yes) return;
    ledger.clearHistory();
    toast.success("Finished tasks cleared.");
  };

  return (
    <HudPanel
      title="Task ledger"
      icon={ListChecks}
      hint={`${rows.length} shown of ${tasks.length}`}
      className="overflow-visible"
      actions={
        <>
          <StatusPill
            label={`${running.length} running`}
            tone={running.length ? "warning" : "accent"}
          />
          <Button
            size="sm"
            variant="ghost"
            disabled={!running.length}
            title={!running.length ? "Nothing is running" : undefined}
            onClick={() => cancelAll()}
          >
            Cancel all
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={tasks.length === running.length}
            title={tasks.length === running.length ? "No finished work to clear" : undefined}
            onClick={() => clear()}
          >
            Clear history
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!tasks.length}
            title={!tasks.length ? "Nothing is recorded yet" : undefined}
            onClick={async () =>
              (await copyText(JSON.stringify(tasks, null, 2)))
                ? toast.success("Ledger copied")
                : toast.error("Copying was blocked")
            }
          >
            <Copy className="size-3.5" /> Copy ledger
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate(routeTarget("/tasks?section=activity") as never)}
          >
            Open Tasks →
          </Button>
        </>
      }
    >
      {tasks.length ? (
        <>
          <CapabilityToolbar
            search={{
              value: query,
              onChange: setQuery,
              label: "Search the task ledger",
              placeholder: "Search a task, its kind or its error…",
            }}
            searchRef={searchRef}
            status={{
              value: status,
              onChange: setStatus,
              tabs: TABS.map((tab) => ({
                key: tab.key,
                label: `${tab.label} (${kept.filter(tab.keep).length})`,
              })),
            }}
            filtered={status !== "all" || query.trim() !== ""}
            onClear={() => {
              setQuery("");
              setStatus("all");
            }}
          />
          {rows.length ? (
            <DataTable
              pinLast
              step={25}
              rowKey={(index) => rows[index]?.id ?? index}
              columns={["Task", "Kind", "State", "When", "Error", "Do"]}
              rows={rows.map((task) => [
                <span key="t" className="flex items-center gap-2" title={task.id}>
                  <StateIcon task={task} />
                  <span className="block max-w-[24rem] truncate text-foreground">{task.title}</span>
                </span>,
                <span key="k" className="text-note text-muted-foreground">
                  {task.kind}
                </span>,
                <StatusPill key="s" label={task.status} tone={stateTone[task.status] ?? "muted"} />,
                <span key="w" className="text-note text-muted-foreground">
                  {relativeTime(task.startedAt, now)}
                </span>,
                <span
                  key="e"
                  title={task.error}
                  className="block max-w-[20rem] truncate text-muted-foreground"
                >
                  {task.error ?? "—"}
                </span>,
                live(task) ? (
                  <Button
                    key="d"
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Cancel: ${task.title}`}
                    onClick={() => {
                      ledger.cancel(task.id);
                      toast.message(`Asked to stop: ${task.title}`);
                    }}
                  >
                    Cancel
                  </Button>
                ) : (
                  <Button
                    key="d"
                    size="sm"
                    variant="ghost"
                    className={SMALL_BUTTON}
                    aria-label={`Copy: ${task.title}`}
                    onClick={async () =>
                      (await copyText(JSON.stringify(task, null, 2)))
                        ? toast.success("Task copied")
                        : toast.error("Copying was blocked")
                    }
                  >
                    <Copy className="size-3.5" /> Copy
                  </Button>
                ),
              ])}
            />
          ) : (
            <EmptyState icon={ListChecks} title="No task matches" hint="Clear the filters." />
          )}
        </>
      ) : (
        <EmptyState
          icon={ListChecks}
          title="No tasks yet"
          hint="Every diagnosis, repair, upgrade and improvement gets its own ID here."
        />
      )}
    </HudPanel>
  );
}

function DurablePanel() {
  const navigate = useNavigate();
  const { graphs, queue } = useTaskGraph();
  const open = graphs.filter((graph) => ["queued", "running", "paused"].includes(graph.state));
  return (
    <HudPanel
      title="Durable work"
      icon={Milestone}
      hint={`${queue.length} queued · same graph as Tasks`}
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => navigate(routeTarget("/tasks?section=queue") as never)}
        >
          Open the queue
        </Button>
      }
    >
      {open.length ? (
        <ul className="grid gap-2">
          {open.map((graph) => {
            const done = graph.nodes.filter(
              (node) => node.state === "completed" || node.state === "verified",
            );
            const next = graph.nodes.find(
              (node) => node.state === "running" || node.state === "ready",
            );
            return (
              <li
                key={graph.id}
                className={`flex flex-wrap items-center justify-between gap-2 ${TILE}`}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-foreground" title={graph.request}>
                    {graph.request}
                  </p>
                  <p className="text-meta text-muted-foreground/70">
                    {done.length}/{graph.nodes.length} subtasks
                    {next ? ` · next: ${next.title}` : ""}
                    {graph.priority === "idle" ? " · idle self-work" : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusPill label={graph.state} tone={stateTone[graph.state] ?? "muted"} />
                  {graph.state === "running" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        taskGraph.interrupt(graph.id);
                        toast.message("Interrupted. It keeps its checkpoint.");
                      }}
                    >
                      Interrupt
                    </Button>
                  ) : null}
                  {graph.state === "paused" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        taskGraph.resume(graph.id);
                        toast.message("Resumed from its checkpoint.");
                      }}
                    >
                      Resume
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          icon={Milestone}
          title="No owner or idle graphs running"
          hint="Long requests checkpoint here so a restart can continue instead of starting over."
        />
      )}
    </HudPanel>
  );
}

export function LedgerPart({ now }: { now: number }) {
  return (
    <>
      <TaskLedgerPanel now={now} />
      <DurablePanel />
    </>
  );
}
