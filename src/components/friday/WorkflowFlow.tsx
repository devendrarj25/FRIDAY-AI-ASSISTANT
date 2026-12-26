/** The steps of a workflow as blocks, top to bottom, with both sides of a decision and the inside of a loop set in. */
import { StatusPill } from "@/components/friday/ui";
import {
  STEP_FORMS,
  childLists,
  flattenSteps,
  type WorkflowStep,
} from "@/lib/friday/brain/workflow-model";
import { conditionText } from "@/lib/friday/workflow-words";
import { KIND_ICON, riskTone } from "@/lib/friday/workflow-visual-model";

const SIDE = { then: "Yes", else: "No", steps: "Each item" } as const;

/** What the step uses, in one short line. */
const target = (step: WorkflowStep): string => {
  if (step.kind === "wait")
    return step.until
      ? `until ${step.until}`
      : step.minutes
        ? `${step.minutes} min`
        : step.seconds
          ? `${step.seconds} s`
          : step.check
            ? `looks every ${step.everyMinutes ?? 5} min`
            : "";
  if (step.kind === "ask") return step.question ?? "";
  if (step.kind === "branch") return conditionText(step.if);
  if (step.kind === "stop") return step.message ?? "";
  if (!step.ref || step.ref === step.kind || step.kind === "note") return "";
  return `${step.ref.split("/").pop()}${step.action ? ` · ${step.action.replace(/_/g, " ")}` : ""}`;
};

function Blocks({ steps }: { steps: readonly WorkflowStep[] }) {
  return (
    <ol className="space-y-1.5">
      {steps.map((step) => {
        const Icon = KIND_ICON[step.kind];
        const line = target(step);
        return (
          <li key={step.id} className="rounded-ctl border border-primary/25 bg-surface px-2 py-1.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 break-words text-meta text-foreground">{step.label}</span>
              <span className="text-note text-muted-foreground">{STEP_FORMS[step.kind].label}</span>
              {step.risk !== "safe" ? (
                <StatusPill label={step.risk} tone={riskTone(step.risk)} />
              ) : null}
              {step.optional ? <StatusPill label="optional" tone="muted" /> : null}
            </div>
            {line ? (
              <p className="ml-[1.375rem] break-words text-note text-muted-foreground">{line}</p>
            ) : null}
            {step.if && step.kind !== "branch" && step.kind !== "wait" ? (
              <p className="ml-[1.375rem] break-words text-note text-muted-foreground">
                only when {conditionText(step.if)}
              </p>
            ) : null}
            {childLists(step).map((part) =>
              part.list.length ? (
                <div key={part.key} className="mt-1.5 border-l border-primary/30 pl-2">
                  <p className="label-xs mb-1 text-primary/70">{SIDE[part.key]}</p>
                  <Blocks steps={part.list} />
                </div>
              ) : null,
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function WorkflowFlow({ steps }: { steps: readonly WorkflowStep[] }) {
  if (!steps.length) return <p className="text-meta text-muted-foreground">It has no steps yet.</p>;
  const count = flattenSteps(steps).length;
  return (
    <div className="space-y-1.5" data-testid="workflow-flow">
      <p className="text-note text-muted-foreground">
        {count} step{count === 1 ? "" : "s"}, top to bottom
      </p>
      <Blocks steps={steps} />
    </div>
  );
}
