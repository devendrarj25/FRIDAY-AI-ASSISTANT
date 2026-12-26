/** The steps of a draft as a list: one line each, the open one with its form, and the lists inside a decision or a loop. */
import { ChevronDown, ChevronRight, CircleAlert } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import {
  STEP_FORMS,
  childLists,
  flattenSteps,
  insertStep,
  mapStep,
  type StepProblem,
  type WorkflowInput,
  type WorkflowStep,
  type WorkflowStepKind,
} from "@/lib/friday/brain/workflow-model";
import { conditionText } from "@/lib/friday/workflow-words";
import { KIND_ICON, riskTone } from "@/lib/friday/workflow-visual-model";
import { AddStep } from "./AddStep";
import { StepForm } from "./StepForm";
import { StepTools } from "./StepTools";
import { freshStep, type StepPlace } from "./step-edit";
import type { StepCatalog } from "./use-step-catalog";

const SIDE = { then: "If yes", else: "If no", steps: "For each item" } as const;

export type StepListProps = {
  steps: readonly WorkflowStep[];
  inputs: readonly WorkflowInput[];
  problems: readonly StepProblem[];
  catalog: StepCatalog;
  /** The step whose form is open. */
  open: string;
  disabled: boolean;
  rescue?: boolean;
  /** The list may be empty (the steps for a run that went wrong). */
  mayBeEmpty?: boolean;
  /** Ids used elsewhere in the workflow, so a new step gets one of its own. */
  others?: readonly WorkflowStep[];
  onOpen: (id: string) => void;
  onSteps: (steps: WorkflowStep[], field?: string) => void;
};

export function StepList(props: StepListProps) {
  const { steps, inputs, problems, catalog, open, disabled, rescue, others = [] } = props;
  const total = flattenSteps(steps).length;

  const add = (
    kind: WorkflowStepKind,
    place: { afterId?: string; into?: NonNullable<StepPlace> },
  ) => {
    const step = freshStep([...steps, ...others], kind);
    props.onSteps(insertStep(steps, step, place));
    props.onOpen(step.id);
  };

  const list = (rows: readonly WorkflowStep[], place: StepPlace, name: string) => (
    <div className="space-y-1.5">
      <ol className="space-y-1.5">
        {rows.map((step, index) => {
          const Icon = KIND_ICON[step.kind];
          const isOpen = open === step.id;
          const own = problems.filter((item) => item.id === step.id);
          const label = step.label.trim() || STEP_FORMS[step.kind].label;
          return (
            <li
              key={step.id}
              className={`rounded-ctl border bg-surface ${isOpen ? "border-primary/50" : "border-primary/20"}`}
            >
              <div className="flex flex-wrap items-center gap-1 px-2 py-1">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-label={`${isOpen ? "Close" : "Open"} step ${label}`}
                  className="friday-btn flex min-w-0 flex-1 basis-60 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-ctl py-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => props.onOpen(isOpen ? "" : step.id)}
                >
                  {isOpen ? (
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="min-w-0 break-words text-meta text-foreground">{label}</span>
                  {label !== STEP_FORMS[step.kind].label ? (
                    <span className="text-note text-muted-foreground">
                      {STEP_FORMS[step.kind].label}
                    </span>
                  ) : null}
                  {step.if ? (
                    <span className="min-w-0 truncate text-note text-muted-foreground">
                      {step.kind === "branch" ? "" : "only "}when {conditionText(step.if)}
                    </span>
                  ) : null}
                  {step.risk !== "safe" ? (
                    <StatusPill label={step.risk} tone={riskTone(step.risk)} />
                  ) : null}
                  {own.length ? (
                    <CircleAlert
                      className="size-3.5 shrink-0 text-destructive"
                      aria-label={own.map((item) => item.problem).join(" ")}
                    />
                  ) : null}
                </button>
                <StepTools
                  step={step}
                  steps={steps}
                  first={index === 0}
                  last={index === rows.length - 1}
                  only={!props.mayBeEmpty && total === 1}
                  places={isOpen}
                  disabled={disabled}
                  onSteps={(next) => props.onSteps(next)}
                />
              </div>
              {isOpen ? (
                <div className="space-y-2 border-t border-primary/15 p-3">
                  {own.map((item) => (
                    <p key={item.problem} role="status" className="text-note text-destructive">
                      {item.problem}
                    </p>
                  ))}
                  <StepForm
                    key={step.id}
                    step={step}
                    steps={steps}
                    inputs={inputs}
                    catalog={catalog}
                    rescue={rescue ?? false}
                    disabled={disabled}
                    onChange={(next, field) =>
                      props.onSteps(
                        mapStep(steps, step.id, () => next),
                        field && `${step.id}:${field}`,
                      )
                    }
                  />
                </div>
              ) : null}
              {childLists(step).map((part) => (
                <div key={part.key} className="border-t border-primary/15 py-2 pl-5 pr-2">
                  <p className="label-xs mb-1 text-primary/70">{SIDE[part.key]}</p>
                  {list(part.list, { id: step.id, list: part.key }, `${label}, ${SIDE[part.key]}`)}
                </div>
              ))}
            </li>
          );
        })}
      </ol>
      <AddStep
        label={place ? "Add a step here" : "Add step"}
        name={place ? `Add a step to ${name}` : name}
        main={!place}
        disabled={disabled}
        onAdd={(kind) => add(kind, place ? { into: place } : {})}
      />
    </div>
  );
  return (
    <div data-testid="workflow-editor">
      {list(steps, null, rescue ? "Add a step for a run that went wrong" : "Add step")}
    </div>
  );
}
