/** One job of the queue: how far it is, what comes next, its controls, and, opened, every step with what it did. */
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Copy,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { copyText } from "@/lib/friday/clipboard";
import { noteHorizonBlocker } from "@/lib/friday/self/horizon-goals";
import type { TimelineRow } from "@/lib/friday/self/run-receipt";
import { graphProgress, taskGraph, type TaskGraph } from "@/lib/friday/self/task-graph";
import { graphIsLive } from "@/lib/friday/tasks-awareness";
import { cn } from "@/lib/utils";
import { clockTime } from "./clock";

function RunTimeline({ rows }: { rows: TimelineRow[] | undefined }) {
  if (!rows?.length) return null;
  return (
    <ol className="mt-1 space-y-1 text-muted-foreground">
      {rows.map((row) => (
        <li key={row.stepId}>
          <span className="text-foreground">{row.action}</span>
          {" · "}
          <Badge variant="outline" className="label-xs">
            {row.source}
            {row.confidence == null ? "" : ` ${row.confidence.toFixed(2)}`}
            {row.ageMs == null ? "" : ` · ${row.ageMs} ms`}
          </Badge>
          {row.handoff ? (
            <Badge variant="outline" className="label-xs">
              {row.handoff}
            </Badge>
          ) : null}
          <span className="block">
            {row.checked ? "checked, it holds" : "checked, it does not hold"}
            {row.postcondition ? `: ${row.postcondition}` : ""}
            {row.result ? ` · ${row.result}` : ""}
          </span>
          {row.undoHint ? <span className="block">undo · {row.undoHint}</span> : null}
        </li>
      ))}
    </ol>
  );
}

const nextNode = (graph: TaskGraph) =>
  graph.nodes.find((node) =>
    ["running", "ready", "retrying", "waiting", "interrupted"].includes(node.state),
  );

function Actions({ graph }: { graph: TaskGraph }) {
  const queued = graph.state === "queued";
  const held = graph.state === "paused" || graph.state === "interrupted";
  const finished = ["completed", "failed", "cancelled"].includes(graph.state);
  const small = SMALL_BUTTON;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
      {queued ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            className={small}
            onClick={() => {
              if (!taskGraph.moveInQueue(graph.id, -1)) toast.message("It is the first in line.");
            }}
          >
            <ArrowUp className="size-3.5" /> Up
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={small}
            onClick={() => {
              if (!taskGraph.moveInQueue(graph.id, 1)) toast.message("It is the last in line.");
            }}
          >
            <ArrowDown className="size-3.5" /> Down
          </Button>
        </>
      ) : null}
      {graph.state === "running" ? (
        <Button
          size="sm"
          variant="outline"
          className={small}
          title="Stop the step that runs now and keep what is done"
          onClick={() => taskGraph.interrupt(graph.id)}
        >
          Interrupt
        </Button>
      ) : null}
      {graph.state === "running" || queued ? (
        <Button
          size="sm"
          variant="ghost"
          className={small}
          onClick={() => taskGraph.pause(graph.id)}
        >
          Pause
        </Button>
      ) : null}
      {held ? (
        <Button
          size="sm"
          variant="outline"
          className={small}
          onClick={() => taskGraph.resume(graph.id)}
        >
          Resume
        </Button>
      ) : null}
      {graph.state === "failed" || graph.state === "cancelled" ? (
        <Button
          size="sm"
          variant="outline"
          className={small}
          onClick={() => {
            if (!taskGraph.retry(graph.id)) toast.error("There is no step left to try again.");
          }}
        >
          <RotateCcw className="size-3.5" /> Retry
        </Button>
      ) : null}
      {finished ? (
        <Button
          size="sm"
          variant="ghost"
          className={small}
          onClick={() => {
            if (taskGraph.requeue(graph.id)) toast.success("Queued the same request again.");
            else toast.error("It could not be queued again.");
          }}
        >
          Run again
        </Button>
      ) : null}
      {graphIsLive(graph.state) ? (
        <Button
          size="sm"
          variant="ghost"
          className={small}
          onClick={() => taskGraph.cancel(graph.id)}
        >
          Cancel
        </Button>
      ) : null}
    </div>
  );
}

export function GraphRow({
  graph,
  position,
  open,
  onToggle,
  blocker,
  onBlocker,
}: {
  graph: TaskGraph;
  position?: number | undefined;
  open: boolean;
  onToggle: () => void;
  blocker: string;
  onBlocker: (value: string) => void;
}) {
  const progress = graphProgress(graph);
  const share = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const current = nextNode(graph);
  const live = graphIsLive(graph.state);
  const record = () => {
    const reason = blocker.trim();
    if (!reason) return;
    noteHorizonBlocker(graph.id, reason);
    onBlocker("");
    toast.success("Replanned remaining work around the blocker.");
  };
  return (
    <li className="border-b border-border/60 py-2 last:border-0" data-graph={graph.id}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button
          type="button"
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-start gap-1.5 rounded-ctl text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={onToggle}
        >
          {open ? (
            <ChevronDown className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm" title={graph.request}>
              {graph.request}
            </span>
            <span className="text-meta text-muted-foreground">
              {progress.done}/{progress.total} subtasks
              {position ? ` · #${position} in line` : ""}
              {current ? ` · next: ${current.title}` : ""}
              {graph.priority === "idle" ? " · idle self-work" : ""}
              {graph.horizon?.deadline ? ` · ${graph.horizon.deadline}` : ""}
            </span>
            {live ? (
              <span
                role="progressbar"
                aria-label={`Progress of ${graph.request}`}
                aria-valuenow={share}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-1 block h-1 max-w-md overflow-hidden rounded-full bg-muted"
              >
                <span className="block h-full bg-primary" style={{ width: `${share}%` }} />
              </span>
            ) : null}
            {current?.checkpoint?.nextAction ? (
              <span className="block text-meta text-muted-foreground">
                checkpoint → {current.checkpoint.nextAction}
              </span>
            ) : null}
            {graph.horizon?.blockers?.length ? (
              <span className="block text-meta text-destructive">
                blocker: {graph.horizon.blockers.at(-1)}
              </span>
            ) : null}
            {graph.state === "failed" && graph.error ? (
              <span className="block break-words text-meta text-destructive">{graph.error}</span>
            ) : null}
          </span>
        </button>
        <Badge variant="outline" className="label-xs">
          {graph.state}
        </Badge>
        <Actions graph={graph} />
      </div>
      {open ? (
        <div className="mt-2 space-y-2 pl-5">
          <ul className="space-y-1 text-meta">
            {graph.nodes.map((node) => (
              <li key={node.id} className="flex items-start gap-2">
                {node.state === "verified" || node.state === "completed" ? (
                  <Check className="mt-0.5 size-3.5 text-success" />
                ) : node.state === "running" || node.state === "retrying" ? (
                  <Loader2 className="mt-0.5 size-3.5 animate-spin text-primary" />
                ) : node.state === "failed" ? (
                  <X className="mt-0.5 size-3.5 text-destructive" />
                ) : (
                  <CircleDot className="mt-0.5 size-3.5 text-muted-foreground" />
                )}
                <span className="min-w-0">
                  <span className={cn(node.state === "failed" && "text-destructive")}>
                    {node.title} · {node.state}
                    {node.purpose === "outcome" ? " · outcome" : ""}
                  </span>
                  {node.error ? <span className="block text-destructive">{node.error}</span> : null}
                  <RunTimeline rows={node.checkpoint?.timeline} />
                </span>
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            onClick={() =>
              copyText(graph.request).then((ok) =>
                ok ? toast.success("Copied the request.") : toast.error("Could not copy."),
              )
            }
          >
            <Copy className="size-3.5" /> Copy request
          </Button>
          {live ? (
            <div className="flex gap-2">
              <Input
                value={blocker}
                aria-label="What stands in the way"
                onChange={(event) => onBlocker(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  record();
                }}
                placeholder="Record a blocker and replan the unfinished tail"
                className="h-8 font-mono text-xs"
              />
              <Button size="sm" variant="outline" disabled={!blocker.trim()} onClick={record}>
                Record blocker
              </Button>
            </div>
          ) : null}
          <pre className="max-h-32 overflow-auto rounded-ctl bg-background p-3 text-data leading-relaxed text-muted-foreground">
            {graph.logs.length
              ? graph.logs
                  .slice(-12)
                  .map((log) => `${clockTime(log.at)} [${log.level}] ${log.line}`)
                  .join("\n")
              : "no graph logs yet"}
          </pre>
        </div>
      ) : null}
    </li>
  );
}
