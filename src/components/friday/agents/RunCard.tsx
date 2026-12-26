/**
 * One run of an agent, live: what was asked, how far it is, what it waits for, its plan step by step, the checks and
 * the report with the evidence behind it, and the buttons that fit its state.
 */
import { useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  Download,
  Loader2,
  MinusCircle,
  Pause,
  Play,
  RotateCcw,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { toneText } from "@/components/friday/tones";
import { copyText } from "@/lib/friday/clipboard";
import {
  isOpen,
  type AgentRunRecord,
  type AgentRunStep,
  type AgentStepState,
} from "@/lib/friday/self/agent-run-store";
import { cn } from "@/lib/utils";
import { relativeTime } from "../tools/tool-model";
import {
  PLANNED_BY,
  RUN_STATUS,
  STEP_STATE,
  TRIGGER_LABEL,
  durationLabel,
  reportText,
  partLabel,
} from "./agent-view";
import type { AgentsPage } from "./use-agent-work";
import { WaitingBox } from "./WaitingBox";

const SMALL = "h-7 px-2 text-note";
const STEP_ICON: Record<AgentStepState, typeof Check> = {
  pending: Circle,
  running: Loader2,
  done: Check,
  skipped: MinusCircle,
  failed: X,
  unknown: AlertTriangle,
};

function Step({ step, page }: { step: AgentRunStep; page: AgentsPage }) {
  const Icon = STEP_ICON[step.state];
  const { label, tone } = STEP_STATE[step.state];
  const need = step.needsInstall;
  return (
    <li className="flex items-start gap-2 py-1.5">
      <Icon
        className={cn(
          "mt-0.5 size-3.5 shrink-0",
          toneText(tone),
          step.state === "running" && "animate-spin",
        )}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 break-words text-foreground">
            {step.title || partLabel(step.use)}
          </span>
          <span className="text-note text-muted-foreground" title={step.use}>
            {step.title ? partLabel(step.use) : ""}
          </span>
          {step.risk !== "safe" ? (
            <span className="text-note text-warning">{step.risk}: asks first</span>
          ) : null}
        </span>
        {step.detail ? (
          <span className="block break-words text-note text-muted-foreground">{step.detail}</span>
        ) : null}
      </span>
      {need ? (
        <Button
          size="sm"
          className={SMALL}
          onClick={() => page.install({ bin: "", catalogId: need.catalogId, name: need.name })}
        >
          <Download className="size-3" />
          Install {need.name}
        </Button>
      ) : null}
      <span className="shrink-0 text-note text-muted-foreground">
        {label}
        {step.ms !== undefined ? ` · ${durationLabel(step.ms)}` : ""}
      </span>
    </li>
  );
}

const Head = ({ children }: { children: string }) => (
  <h4 className="label-xs text-primary">{children}</h4>
);

function Body({ run, page }: { run: AgentRunRecord; page: AgentsPage }) {
  const { evidence } = run;
  const planned = PLANNED_BY[run.plannedBy];
  return (
    <div className="space-y-3 text-meta">
      {run.report && run.status !== "waiting" ? (
        <section className="space-y-1">
          <Head>Report</Head>
          <p className="whitespace-pre-wrap break-words text-foreground">{run.report}</p>
        </section>
      ) : null}
      {run.steps.length ? (
        <section className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <Head>Plan</Head>
            {planned ? <span className="text-note text-muted-foreground">{planned}</span> : null}
            {run.rounds ? (
              <span className="text-note text-muted-foreground">
                made again {run.rounds} {run.rounds === 1 ? "time" : "times"} after a check
              </span>
            ) : null}
          </div>
          <ol className="divide-y divide-border/60">
            {run.steps.map((step) => (
              <Step key={step.id} step={step} page={page} />
            ))}
          </ol>
        </section>
      ) : null}
      {run.checks.length ? (
        <section className="space-y-1">
          <Head>Checked afterwards</Head>
          <ul className="space-y-0.5">
            {run.checks.map((check, i) => (
              <li key={`${i}-${check.name}`} className="flex items-start gap-2">
                {check.ok ? (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-accent" aria-label="ok" />
                ) : (
                  <X className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-label="not ok" />
                )}
                <span className="min-w-0 break-words text-foreground">
                  {check.name}
                  {check.detail ? (
                    <span className="text-muted-foreground">: {check.detail}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {evidence.length ? (
        <details>
          <summary className="label-xs cursor-pointer text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
            Evidence ({evidence.length})
          </summary>
          <ul className="mt-1 space-y-2">
            {evidence.map((row, i) => (
              <li key={`${i}-${row.step}`}>
                <p className="text-foreground">{row.title || row.step}</p>
                <pre
                  tabIndex={0}
                  aria-label={`Evidence of ${row.title || row.step}`}
                  className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 bg-background p-2 text-data-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {row.text}
                </pre>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {run.files.length ? (
        <details>
          <summary className="label-xs cursor-pointer text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
            Files ({run.files.length})
          </summary>
          <ul className="mt-1 max-h-60 space-y-0.5 overflow-auto font-mono text-note text-foreground">
            {run.files.map((file) => (
              <li key={file} className="break-all">
                {file}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function RunCard({
  run,
  page,
  focused = false,
  /** In an agent's own Details its name is already above the card. */
  own = false,
}: {
  run: AgentRunRecord;
  page: AgentsPage;
  focused?: boolean;
  own?: boolean;
}) {
  const work = page.extra;
  const open = isOpen(run);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const shown = chosen ?? (open || focused || own);
  const busy = work.isBusy(run.id);
  const { label, tone } = RUN_STATUS[run.status];
  const { done, total, line } = run.progress;
  const Chevron = shown ? ChevronDown : ChevronRight;
  const copy = async () => {
    if (await copyText(reportText(run))) toast.success("Report copied.");
    else toast.error("The report could not be copied.");
  };
  const again = async () => {
    const id = await work.start({
      agentId: run.agentId,
      goal: run.goal,
      ...(run.input.folder ? { folder: run.input.folder } : {}),
    });
    if (id && !own) work.showRun(id);
  };
  return (
    <article
      id={`run-${run.id}`}
      tabIndex={-1}
      aria-label={`Run of ${run.agentName}: ${run.goal || "its usual work"}`}
      className={cn(
        "hud-tile space-y-3 rounded-surface px-3 py-2.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        focused && "border-primary/60",
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <button
          type="button"
          aria-expanded={shown}
          className="flex min-w-[14rem] flex-1 items-start gap-2 rounded-ctl text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => setChosen(!shown)}
        >
          <Chevron className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-2">
              {own ? null : <span className="font-medium text-foreground">{run.agentName}</span>}
              <StatusPill label={label} tone={tone} />
              {run.private || run.sensitive ? (
                <span title="This stays on this screen. No cloud model, voice or log gets it.">
                  <StatusPill label="private" tone="muted" />
                </span>
              ) : null}
              <span className="text-note text-muted-foreground">
                {TRIGGER_LABEL[run.trigger]}, {relativeTime(run.startedAt, page.now)}
              </span>
            </span>
            <span className="block break-words text-meta text-foreground">
              {run.goal || "Its usual work"}
            </span>
          </span>
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          {run.status === "running" || run.status === "queued" ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL}
              disabled={busy}
              title="Stops after the step it is in; Go on takes it from there"
              onClick={() => void work.pause(run)}
            >
              <Pause className="size-3" />
              Pause
            </Button>
          ) : null}
          {run.status === "paused" || run.status === "interrupted" ? (
            <Button
              size="sm"
              className={SMALL}
              disabled={busy || work.halted}
              onClick={() => void work.resume(run)}
            >
              <Play className="size-3" />
              Resume
            </Button>
          ) : null}
          {open ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL}
              disabled={busy}
              onClick={() => void work.stop(run)}
            >
              <Square className="size-3" />
              Stop
            </Button>
          ) : null}
          {run.undo ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL}
              disabled={busy}
              title={`Puts ${run.undo.count} ${run.undo.count === 1 ? "file" : "files"} back where they were`}
              onClick={() => void work.undo(run)}
            >
              {busy ? <Loader2 className="size-3 animate-spin" /> : <Undo2 className="size-3" />}
              Undo ({run.undo.count})
            </Button>
          ) : null}
          {open ? null : (
            <>
              <Button
                size="sm"
                variant="outline"
                className={SMALL}
                disabled={busy || work.halted || !page.byId.has(run.agentId)}
                title={
                  page.byId.has(run.agentId)
                    ? "The same request again"
                    : "This agent is not on this PC any more"
                }
                onClick={() => void again()}
              >
                <RotateCcw className="size-3" />
                Run again
              </Button>
              <Button size="sm" variant="outline" className={SMALL} onClick={() => void copy()}>
                <Copy className="size-3" />
                Copy report
              </Button>
            </>
          )}
          {own ? null : (
            <Button
              size="sm"
              variant="ghost"
              className={SMALL}
              disabled={!page.byId.has(run.agentId)}
              onClick={() => page.openItem(run.agentId)}
            >
              Open agent
            </Button>
          )}
        </div>
      </header>

      {open ? (
        <div className="space-y-1">
          <div
            role="progressbar"
            aria-label={`Progress of ${run.agentName}`}
            aria-valuemin={0}
            aria-valuemax={total || 1}
            aria-valuenow={Math.min(done, total || 1)}
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${total ? (Math.min(done, total) / total) * 100 : 0}%` }}
            />
          </div>
          <p className="text-note text-muted-foreground" aria-live="polite">
            {/* A question stands in its own box right below; here it would only be said twice. */}
            {[
              run.status === "waiting" ? "" : line,
              total ? `${Math.min(done, total)} of ${total} steps done` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      ) : run.error ? (
        <p className="whitespace-pre-wrap break-words text-meta text-destructive">{run.error}</p>
      ) : shown ? null : (
        <p className="line-clamp-2 break-words text-note text-muted-foreground">
          {run.report || line}
        </p>
      )}
      <WaitingBox run={run} work={work} />
      {shown ? <Body run={run} page={page} /> : null}
      {shown && run.usage.steps ? (
        <p className="text-note text-muted-foreground">
          {run.usage.steps} {run.usage.steps === 1 ? "step" : "steps"}, {run.usage.modelCalls} model{" "}
          {run.usage.modelCalls === 1 ? "call" : "calls"}, {durationLabel(run.usage.ms)}
          {run.input.folder ? ` · in ${run.input.folder}` : ""}
        </p>
      ) : null}
    </article>
  );
}
