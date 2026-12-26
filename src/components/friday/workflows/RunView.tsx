/**
 * One run of a workflow, whole: how it stands, what each step did, what it would change or changed, and every button that
 * fits its state: answer, stop, go on, retry from a step, take back, look at it on the canvas. A private answer shows
 * only when the owner asks for it here.
 */
import { Fragment, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  Loader2,
  Play,
  RotateCcw,
  Square,
  Undo2,
  Workflow as FlowIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { toneText } from "@/components/friday/tones";
import { KIND_ICON } from "@/lib/friday/workflow-visual-model";
import type { WorkflowStepResult } from "@/lib/friday/brain/workflow-engine";
import { SMALL_BUTTON } from "../tools/tool-button";
import { AnswerForm } from "./AnswerForm";
import {
  RUN_WORDS,
  STEP_WORDS,
  canGoOn,
  failedStep,
  lengthOf,
  startedBy,
  stepLine,
  valueText,
  type RunFacts,
} from "./run-model";
import type { WorkflowRuns } from "./use-workflow-runs";
import { ValueView } from "./ValueView";

/** What a button of a run may open besides the run itself. */
export type RunLinks = {
  /** The workflow's own Details. */
  onOpen?: ((id: string) => void) | undefined;
  /** The run replayed on the canvas. */
  onStudio?: ((run: RunFacts) => void) | undefined;
  /** What a skipped step misses: a service, a program or a switch. */
  onHint?: ((hint: NonNullable<WorkflowStepResult["hint"]>) => void) | undefined;
};

const HINT_WORDS = { connect: "Connect it", install: "Get it", enable: "Open it" } as const;
const PRE =
  "max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 bg-background p-2 text-data-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function StepRow({
  step,
  index,
  run,
  runs,
  links,
}: {
  step: WorkflowStepResult;
  index: number;
  run: RunFacts;
  runs: WorkflowRuns;
  links: RunLinks;
}) {
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const Icon = KIND_ICON[step.kind];
  const words = STEP_WORDS[step.state];
  const depth = Math.min(3, step.key.split("/").length - 1);
  const text = valueText(step.value);
  const line = stepLine(step);
  const more = Boolean(text) && text.trim() !== line.trim();
  const retry =
    canGoOn(run) && !step.parent && step.kind !== "note" && !step.key.startsWith("onFail/");
  return (
    <li
      className="border-b border-border/60 py-1.5 last:border-0"
      style={depth ? { paddingLeft: `${depth * 1.25}rem` } : undefined}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="w-5 shrink-0 text-right font-mono text-note text-muted-foreground">
          {index + 1}
        </span>
        <Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0 break-words text-meta text-foreground">
          {step.label}
          {step.item !== undefined ? (
            <span className="text-muted-foreground"> · item {step.item + 1}</span>
          ) : null}
        </span>
        <StatusPill label={words.label} tone={words.tone} />
        {step.private ? <StatusPill label="private" tone="muted" /> : null}
        {step.tolerated ? <StatusPill label="went on" tone="muted" /> : null}
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {step.ms ? (
            <span className="font-mono text-note text-muted-foreground">{lengthOf(step.ms)}</span>
          ) : null}
          {step.hint && links.onHint ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => links.onHint?.(step.hint!)}
            >
              {HINT_WORDS[step.hint.kind]}
            </Button>
          ) : null}
          {step.private && step.state === "done" ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              aria-expanded={secret !== null}
              onClick={() =>
                secret !== null
                  ? setSecret(null)
                  : runs
                      .privateValue(run.runId, step.key)
                      .then((value) =>
                        setSecret(
                          valueText(value) ||
                            "It is no longer kept: private answers are forgotten when FRIDAY closes.",
                        ),
                      )
              }
            >
              <Eye className="size-3" />
              {secret !== null ? "Hide" : "Show me"}
            </Button>
          ) : null}
          {more ? (
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              aria-expanded={open}
              aria-label={`${open ? "Hide" : "Show"} the answer of ${step.label}`}
              onClick={() => setOpen((now) => !now)}
            >
              {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              Answer
            </Button>
          ) : null}
          {retry ? (
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              disabled={runs.busy !== null}
              title="Do this step and everything after it again; the steps before keep their answers"
              aria-label={`Run again from ${step.label}`}
              onClick={() => runs.goOn(run, step.key)}
            >
              <RotateCcw className="size-3" />
              From here
            </Button>
          ) : null}
        </span>
      </div>
      {step.detail && !(step.private && secret !== null) ? (
        <p
          className={`ml-7 line-clamp-3 whitespace-pre-wrap break-words text-note ${step.state === "failed" ? toneText("destructive") : toneText("muted")}`}
          title={line}
        >
          {line}
        </p>
      ) : null}
      {secret !== null ? (
        <pre
          tabIndex={0}
          aria-label={`Private answer of ${step.label}`}
          className={`ml-7 mt-1 ${PRE}`}
        >
          {secret}
        </pre>
      ) : null}
      {open ? (
        <div className="ml-7 mt-1">
          <ValueView value={step.value} name={`Answer of ${step.label}`} />
        </div>
      ) : null}
    </li>
  );
}

export function RunView({
  run,
  runs,
  links = {},
  named = true,
  actions,
}: {
  run: RunFacts;
  runs: WorkflowRuns;
  links?: RunLinks;
  /** False where the workflow's name already stands above. */
  named?: boolean;
  /** More buttons beside the run's own. */
  actions?: ReactNode;
}) {
  const words = RUN_WORDS[run.state];
  const { waiting } = run;
  const going = run.state === "running";
  const parked = run.state === "waiting" && Boolean(run.runId);
  const busy = (what: string) => runs.busy === `${run.runId}:${what}`;
  const at = canGoOn(run) ? failedStep(run) : undefined;
  const failed = at?.state === "failed";
  const done = run.steps.filter((step) => step.kind !== "note" && !step.key.includes("/")).length;
  return (
    <div className="space-y-3" role="group" aria-label={`Run of ${run.name}`}>
      <div className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
        <StatusPill label={words.label} tone={words.tone} />
        {run.preview && run.state !== "previewed" ? (
          <StatusPill label="preview" tone="muted" />
        ) : null}
        {named ? <span className="text-meta text-foreground">{run.name}</span> : null}
        {startedBy(run.trigger) ? <span>{startedBy(run.trigger)}</span> : null}
        {run.startedAt ? <span>{new Date(run.startedAt).toLocaleString("en-GB")}</span> : null}
        {run.ms ? <span className="font-mono">{lengthOf(run.ms)}</span> : null}
        {going && run.total ? (
          <span>
            step {Math.min(run.total, done + 1)} of {run.total}
            {run.current ? `: ${run.current}` : ""}
          </span>
        ) : null}
        {run.undone ? <StatusPill label="taken back" tone="muted" /> : null}
      </div>
      {run.summary || run.error ? (
        <p
          role={run.state === "failed" ? "alert" : undefined}
          className={`whitespace-pre-wrap break-words text-meta ${run.state === "failed" ? toneText("destructive") : "text-foreground"}`}
        >
          {run.summary || run.error}
          {run.error && run.summary && !run.summary.includes(run.error) ? ` ${run.error}` : ""}
        </p>
      ) : null}

      {parked && waiting?.kind === "ask" ? (
        <AnswerForm key={run.runId} run={run} runs={runs} />
      ) : null}
      {parked && waiting && waiting.kind !== "ask" ? (
        <p role="status" className="text-meta text-foreground">
          {waiting.kind === "wait"
            ? `It waits${waiting.resumeAt ? ` until ${new Date(waiting.resumeAt).toLocaleString("en-GB")}` : ""} and goes on by itself.`
            : waiting.kind === "approval"
              ? waiting.question ||
                "It waits for your yes to its changes. Go on asks you again with the exact list."
              : waiting.question || "It waits for another workflow."}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
        {going || parked ? (
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={runs.busy !== null}
            onClick={() => runs.stop(run)}
          >
            {busy("stop") ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Square className="size-3" />
            )}
            Stop
          </Button>
        ) : null}
        {parked && waiting?.kind === "approval" ? (
          <Button
            size="sm"
            className={SMALL_BUTTON}
            disabled={runs.busy !== null}
            onClick={() => runs.goOn(run)}
          >
            {busy("go") ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
            Go on
          </Button>
        ) : null}
        {canGoOn(run) ? (
          <Button
            size="sm"
            className={SMALL_BUTTON}
            disabled={runs.busy !== null}
            title={
              at
                ? `Starts at “${at.label}”; the steps that worked are not done again`
                : "Goes on where it stopped"
            }
            onClick={() => runs.goOn(run)}
          >
            {busy("go") ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RotateCcw className="size-3" />
            )}
            {failed ? "Retry from the failed step" : "Go on"}
          </Button>
        ) : null}
        {run.undo ? (
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={runs.busy !== null}
            title="Takes back what it changed, newest first. You are asked once with the exact list"
            onClick={() => runs.undo(run)}
          >
            {busy("undo") ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Undo2 className="size-3" />
            )}
            Take back {run.undo} {run.undo === 1 ? "change" : "changes"}
          </Button>
        ) : null}
        {actions}
        {links.onOpen ? (
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            onClick={() => links.onOpen?.(run.id)}
          >
            Open the workflow
          </Button>
        ) : null}
        {links.onStudio && run.steps.length ? (
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            onClick={() => links.onStudio?.(run)}
          >
            <FlowIcon className="size-3" />
            See it in Flow Studio
          </Button>
        ) : null}
      </div>

      {run.changes.length ? (
        <section className="space-y-1">
          <h4 className="label-xs text-primary">
            {run.preview ? "What it would change" : "What it changes"}
          </h4>
          <ul className="space-y-1 text-meta text-foreground">
            {run.changes.map((change) => (
              <li key={change.key} className="break-words">
                {change.label}
                <span className="text-note text-muted-foreground">
                  {" "}
                  {change.id.split("/").pop()}
                  {change.action ? ` · ${change.action.replace(/_/g, " ")}` : ""}
                  {Object.entries(change.args).map(([name, value]) => (
                    <Fragment key={name}>
                      {" "}
                      · {name}: {valueText(value).slice(0, 120)}
                    </Fragment>
                  ))}
                  {change.open.length ? ` · still to come: ${change.open.join(", ")}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {run.steps.length ? (
        <section className="space-y-1">
          <h4 className="label-xs text-primary">Steps</h4>
          <ol className="rounded-ctl border border-primary/15 px-2" aria-label="Steps of this run">
            {run.steps.map((step, index) => (
              <StepRow
                key={step.key}
                step={step}
                index={index}
                run={run}
                runs={runs}
                links={links}
              />
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}
