/**
 * The form of one step, drawn from the one description of the step kinds (workflow-model.ts), so the form view and the
 * diagram edit the same step in the same way and a new kind needs no form of its own.
 */
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/friday/ui";
import {
  COMMON_FIELDS,
  REF_KINDS,
  STEP_FORMS,
  STEP_KINDS,
  type StepField,
  type WorkflowInput,
  type WorkflowStep,
  type WorkflowStepKind,
} from "@/lib/friday/brain/workflow-model";
import { stepCatalogId, withStepRef } from "@/lib/friday/workflow-visual-model";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import { ArgsEditor } from "./ArgsEditor";
import { ConditionField } from "./ConditionField";
import { InputsEditor } from "./InputsEditor";
import { OutputField } from "./OutputField";
import { StepPicker } from "./StepPicker";
import { asKind, sourcesFor, type Source } from "./step-edit";
import type { StepCatalog, StepChoice } from "./use-step-catalog";
import { ValueField } from "./ValueField";

/** The step with a key set, or taken out when the value is empty. */
function withKey(step: WorkflowStep, key: string, value: unknown): WorkflowStep {
  const next = { ...step } as WorkflowStep & Record<string, unknown>;
  if (value === undefined || value === "") delete next[key];
  else next[key] = value;
  return next;
}

type StepEditorProps = {
  step: WorkflowStep;
  /** Every step of the workflow, to say what this one can read. */
  steps: readonly WorkflowStep[];
  inputs: readonly WorkflowInput[];
  catalog: StepCatalog;
  /** In the steps for a run that went wrong. */
  rescue?: boolean;
  disabled?: boolean;
  onChange: (step: WorkflowStep, field?: string) => void;
};

const WORDS: Record<string, string> = {
  info: "news",
  warn: "a warning",
  action: "something for me to do",
  stop: "end the run",
  continue: "go on with the next step",
  done: "finished",
  failed: "failed",
  always: "always",
  "previous-ok": "the step before worked",
  "previous-failed": "the step before failed",
};

/** What is used and its details: the picker writes the item, its action and its tier at once. */
function Target({
  step,
  catalog,
  sources,
  disabled = false,
  onChange,
}: {
  step: WorkflowStep;
  catalog: StepCatalog;
  sources: readonly Source[];
  disabled?: boolean;
  onChange: (step: WorkflowStep, field?: string) => void;
}) {
  const found = catalog.choice(step);
  const pick = (row: StepChoice) => {
    const named =
      !step.label || step.label === STEP_FORMS[step.kind].label || step.label === found?.name;
    const next = withStepRef(step, row.id, [
      {
        kind: step.kind,
        id: row.id,
        name: row.name,
        risk: row.risk,
        ...(row.action ? { action: row.action } : {}),
      },
    ]);
    // The arguments of the action before stay only where the new one has the same name for them.
    const takes = row.params?.properties;
    const kept = Object.entries(step.args ?? {}).filter(([name]) => !takes || name in takes);
    onChange({
      ...next,
      ...(named ? { label: row.name } : {}),
      ...(kept.length ? { args: Object.fromEntries(kept) } : {}),
    });
  };
  const missing = Boolean(step.ref) && !found && !catalog.loading;
  const empty = (found?.params?.required ?? []).filter(
    (name) => !String(step.args?.[name] ?? "").trim(),
  );
  return (
    <div className="space-y-2">
      <StepPicker
        label={`What “${step.label || STEP_FORMS[step.kind].label}” uses`}
        value={stepCatalogId(step)}
        choices={catalog.of(step.kind)}
        loading={catalog.loading}
        disabled={disabled}
        onPick={pick}
      />
      {found?.summary ? <p className="text-note text-muted-foreground">{found.summary}</p> : null}
      {found?.off ? (
        <p className="text-note text-warning">
          It is switched off now, so this step is left out or fails until you turn it on.
        </p>
      ) : null}
      {missing ? (
        <p role="status" className="text-note text-destructive">
          “{stepCatalogId(step)}” is not on this PC. Pick another one.
        </p>
      ) : null}
      {empty.length ? (
        <p role="status" className="text-note text-warning">
          Fill in {empty.map((name) => name.replace(/_/g, " ")).join(", ")}. Left empty, FRIDAY
          looks for it in the words you start the workflow with, and the step fails when it is not
          there.
        </p>
      ) : null}
      {step.ref ? (
        <ArgsEditor
          label="Details"
          args={step.args ?? {}}
          params={found?.params}
          names={found?.inputs ?? []}
          sources={sources}
          disabled={disabled}
          onChange={(args, field) => onChange(withKey(step, "args", args), field)}
        />
      ) : null}
    </div>
  );
}

function WaitFields({
  step,
  sources,
  catalog,
  disabled,
  onChange,
}: {
  step: WorkflowStep;
  sources: readonly Source[];
  catalog: StepCatalog;
  disabled: boolean;
  onChange: StepEditorProps["onChange"];
}) {
  const mode = step.check ? "check" : step.until ? "until" : "time";
  const {
    seconds: _s,
    minutes: _m,
    until: _u,
    check: _c,
    if: _i,
    everyMinutes: _e,
    limitMinutes: _l,
    ...bare
  } = step;
  const number = (key: "minutes" | "seconds" | "everyMinutes" | "limitMinutes", label: string) => (
    <ValueField
      label={label}
      value={step[key]}
      schema={{ type: "number", minimum: 0 }}
      sources={[]}
      disabled={disabled}
      onChange={(value) => onChange(withKey(step, key, value), key)}
    />
  );
  return (
    <div className="space-y-2">
      <label className="block text-note text-foreground">
        How long
        <select
          value={mode}
          disabled={disabled}
          className={`${SELECT_CLASS} ml-2`}
          onChange={(event) =>
            onChange(
              event.target.value === "until"
                ? { ...bare, until: "18:00" }
                : event.target.value === "check"
                  ? {
                      ...bare,
                      check: {
                        id: `${step.id}_look`,
                        label: "Look",
                        kind: "tool",
                        ref: "",
                        risk: "safe",
                      },
                      if: { value: "{{result}}", op: "not-empty" },
                      everyMinutes: 5,
                      limitMinutes: 60,
                    }
                  : { ...bare, minutes: 5 },
            )
          }
        >
          <option value="time">for a time</option>
          <option value="until">until a clock time</option>
          <option value="check">until a look says so</option>
        </select>
      </label>
      {mode === "time" ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {number("minutes", "Minutes")}
          {number("seconds", "Seconds")}
        </div>
      ) : mode === "until" ? (
        <label className="block text-note text-foreground">
          Until
          <Input
            type="time"
            value={step.until ?? ""}
            disabled={disabled}
            className="mt-1 h-8 w-36 text-xs"
            onChange={(event) => onChange(withKey(step, "until", event.target.value), "until")}
          />
        </label>
      ) : (
        <div className="space-y-3 rounded-ctl border border-border/60 p-2">
          <Target
            step={step.check!}
            catalog={catalog}
            sources={sources}
            disabled={disabled}
            onChange={(check, field) => onChange({ ...step, check }, field)}
          />
          <ConditionField
            label="Until this holds"
            required
            value={step.if}
            sources={[
              { insert: "{{result}}", label: "What the look answered", group: "This look" },
              ...sources,
            ]}
            start="{{result}}"
            disabled={disabled}
            onChange={(value) => onChange(withKey(step, "if", value))}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            {number("everyMinutes", "Look every (minutes)")}
            {number("limitMinutes", "Give up after (minutes)")}
          </div>
        </div>
      )}
    </div>
  );
}

/** "Try again" as two numbers. */
function RetryFields({
  step,
  disabled,
  onChange,
}: Pick<StepEditorProps, "step" | "onChange"> & { disabled: boolean }) {
  const times = step.retry?.times ?? 0;
  if (step.risk !== "safe" && !step.retry)
    return (
      <p className="text-note text-muted-foreground">
        A step that changes something is never tried twice.
      </p>
    );
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-note text-foreground">
        If it fails, try again
        <select
          value={String(times)}
          disabled={disabled}
          className={`${SELECT_CLASS} ml-2`}
          onChange={(event) => {
            const next = Number(event.target.value);
            onChange(
              withKey(
                step,
                "retry",
                next ? { times: next, waitSeconds: step.retry?.waitSeconds ?? 10 } : undefined,
              ),
            );
          }}
        >
          {[0, 1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n === 0 ? "never" : n === 1 ? "once" : `${n} times`}
            </option>
          ))}
        </select>
      </label>
      {step.retry ? (
        <label className="text-note text-foreground">
          after (seconds)
          <Input
            inputMode="numeric"
            value={String(step.retry.waitSeconds)}
            disabled={disabled}
            className="ml-2 inline-flex h-8 w-20 text-xs"
            onChange={(event) => {
              const seconds = Number(event.target.value.replace(/\D/g, ""));
              onChange({ ...step, retry: { times, waitSeconds: Math.min(300, seconds) } }, "retry");
            }}
          />
        </label>
      ) : null}
    </div>
  );
}

/** How a change is taken back: an action of its own, with the answer of the step to fill it from. */
function UndoFields(props: {
  step: WorkflowStep;
  sources: readonly Source[];
  catalog: StepCatalog;
  disabled: boolean;
  onChange: StepEditorProps["onChange"];
}) {
  const { step, sources, catalog, disabled, onChange } = props;
  const undo = step.undoStep;
  if (step.risk === "safe" && !undo) return null;
  if (!undo)
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={SMALL_BUTTON}
        disabled={disabled}
        onClick={() => onChange({ ...step, undoStep: { ref: "" } })}
      >
        Say how to take it back
      </Button>
    );
  const as: WorkflowStep = {
    id: `${step.id}_undo`,
    label: "Take it back",
    kind: "tool",
    risk: "write",
    ...undo,
  };
  return (
    <div className="space-y-2 rounded-ctl border border-border/60 p-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-note text-foreground">To take it back, use</p>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={SMALL_BUTTON}
          disabled={disabled}
          onClick={() => onChange(withKey(step, "undoStep", undefined))}
        >
          Remove
        </Button>
      </div>
      <Target
        step={as}
        catalog={catalog}
        sources={[
          { insert: "{{result}}", label: "What this step answered", group: "This step" },
          ...sources,
        ]}
        disabled={disabled}
        onChange={(next, field) =>
          onChange(
            {
              ...step,
              undoStep: {
                ref: next.ref,
                ...(next.action ? { action: next.action } : {}),
                ...(next.args ? { args: next.args } : {}),
              },
            },
            field,
          )
        }
      />
    </div>
  );
}

export function StepForm({
  step,
  steps,
  inputs,
  catalog,
  rescue = false,
  disabled = false,
  onChange,
}: StepEditorProps) {
  const [more, setMore] = useState(false);
  const form = STEP_FORMS[step.kind];
  const sources = sourcesFor(steps, step.id, inputs, { failed: rescue });
  const own = sourcesFor(steps, step.id, inputs, { failed: rescue, result: true });
  const set = (key: string, value: unknown, field = key) =>
    onChange(withKey(step, key, value), field);

  const draw = (field: StepField) => {
    const key = String(field.key);
    const value = (step as unknown as Record<string, unknown>)[key];
    const common = { label: field.label, disabled, required: field.required === true };
    switch (field.type) {
      case "pick":
      case "steps":
        // The picker stands above; the steps inside are drawn in the list, where they can be opened too.
        return null;
      case "args":
        return REF_KINDS.has(step.kind) && step.kind !== "workflow" ? null : (
          <ArgsEditor
            key={key}
            label={field.label}
            args={(value as Record<string, unknown> | undefined) ?? {}}
            names={catalog.choice(step)?.inputs ?? []}
            sources={sources}
            help={field.help}
            disabled={disabled}
            onChange={(next, name) => set(key, next, name)}
          />
        );
      case "condition":
        return (
          <ConditionField
            key={key}
            {...common}
            value={value as WorkflowStep["if"]}
            sources={key === "expect" ? own : sources}
            start={key === "expect" ? "{{result}}" : undefined}
            onChange={(next) => set(key, next, "")}
          />
        );
      case "inputs":
        return (
          <div key={key} className="space-y-1">
            <p className="text-note text-foreground">{field.label}</p>
            <InputsEditor
              value={(value as WorkflowInput[] | undefined) ?? []}
              addLabel="Add a field"
              empty="It is a yes or no."
              disabled={disabled}
              onChange={(next, name) => set(key, next, name ?? "")}
            />
          </div>
        );
      case "output":
        return (
          <OutputField
            key={key}
            value={value}
            disabled={disabled}
            onChange={(next, name) => set(key, next, name ?? "")}
          />
        );
      case "yesno":
        return (
          <label key={key} className="flex min-h-8 items-center gap-2 text-note text-foreground">
            <Checkbox
              checked={value === true}
              disabled={disabled}
              onCheckedChange={(next) => set(key, next === true ? true : undefined, "")}
            />
            {field.label}
          </label>
        );
      case "choice":
        return (
          <label key={key} className="block text-note text-foreground">
            {field.label}
            <select
              value={typeof value === "string" ? value : (field.options?.[0] ?? "")}
              disabled={disabled}
              className={`${SELECT_CLASS} ml-2`}
              onChange={(event) => set(key, event.target.value, "")}
            >
              {(field.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {WORDS[option] ?? option}
                </option>
              ))}
            </select>
          </label>
        );
      default: {
        if (key === "retry")
          return <RetryFields key={key} step={step} disabled={disabled} onChange={onChange} />;
        return (
          <ValueField
            key={key}
            {...common}
            value={value}
            help={field.help}
            long={field.type === "long-text" || key === "data"}
            {...(field.type === "number" ? { schema: { type: "number" } } : {})}
            sources={field.type === "number" ? [] : sources}
            onChange={(next) => set(key, next)}
          />
        );
      }
    }
  };

  const plain = step.kind === "wait" ? [] : form.fields;
  const common = COMMON_FIELDS.filter(
    (field) =>
      field.key !== "label" &&
      // The condition of these two is their own field, above.
      !(field.key === "if" && (step.kind === "branch" || step.kind === "wait")) &&
      !(field.key === "optional" && !REF_KINDS.has(step.kind)),
  );
  const filledIn = common.filter(
    (field) => (step as unknown as Record<string, unknown>)[String(field.key)] !== undefined,
  ).length;
  return (
    <div className="space-y-3" role="group" aria-label={`Step ${step.label}`}>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <label className="block text-note text-foreground">
          Name
          <Input
            value={step.label}
            disabled={disabled}
            className="mt-1 h-8 text-xs"
            onChange={(event) => set("label", event.target.value || " ")}
          />
        </label>
        <label className="block text-note text-foreground">
          Kind
          <select
            value={step.kind}
            disabled={disabled}
            className={`${SELECT_CLASS} mt-1 block`}
            onChange={(event) => onChange(asKind(step, event.target.value as WorkflowStepKind))}
          >
            {STEP_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {STEP_FORMS[kind].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
        {form.summary}
        {step.risk !== "safe" ? (
          <StatusPill label={`${step.risk}: asks you first`} tone="warning" />
        ) : null}
        <span className="font-mono">{`{{steps.${step.id}}}`}</span>
      </p>
      {REF_KINDS.has(step.kind) ? (
        step.kind === "workflow" ? (
          <StepPicker
            label="Workflow to run"
            value={step.ref}
            choices={catalog.of("workflow")}
            loading={catalog.loading}
            disabled={disabled}
            onPick={(row) =>
              onChange({
                ...step,
                ref: row.id,
                risk: row.risk,
                label: step.label === form.label ? row.name : step.label,
              })
            }
          />
        ) : (
          <Target
            step={step}
            catalog={catalog}
            sources={sources}
            disabled={disabled}
            onChange={onChange}
          />
        )
      ) : null}
      {step.kind === "wait" ? (
        <WaitFields
          step={step}
          sources={sources}
          catalog={catalog}
          disabled={disabled}
          onChange={onChange}
        />
      ) : null}
      {plain.map(draw)}
      <div className="border-t border-border/60 pt-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={SMALL_BUTTON}
          aria-expanded={more}
          onClick={() => setMore((now) => !now)}
        >
          {more ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          Conditions, retries and limits{filledIn ? ` (${filledIn} set)` : ""}
        </Button>
        {more ? (
          <div className="mt-2 space-y-3">
            {common.map(draw)}
            <UndoFields
              step={step}
              sources={sources}
              catalog={catalog}
              disabled={disabled}
              onChange={onChange}
            />
            <ValueField
              label="Run together with"
              value={step.parallel}
              sources={[]}
              disabled={disabled}
              help="Steps next to each other with the same word here run at the same time."
              onChange={(next) => set("parallel", next)}
            />
            <label className="block text-note text-foreground">
              Start it when
              <select
                value={step.when ?? ""}
                disabled={disabled}
                className={`${SELECT_CLASS} ml-2`}
                onChange={(event) => set("when", event.target.value || undefined, "")}
              >
                <option value="">its turn comes</option>
                {["previous-ok", "previous-failed", "always"].map((when) => (
                  <option key={when} value={when}>
                    {when === "always" ? "its turn comes, even after a failure" : WORDS[when]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
      </div>
    </div>
  );
}
