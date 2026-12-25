import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  WorkflowStep,
  WorkflowStepCatalogEntry,
  WorkflowStepKind,
} from "@/lib/friday/brain/workflow-forge";
import { readStepArgs, stepCatalogId, withStepRef } from "@/lib/friday/workflow-visual-model";

export type WorkflowStepView = {
  id: string;
  label: string;
  kind: string;
  ref: string;
  risk: string;
  action?: string;
};

const KINDS: WorkflowStepKind[] = ["note", "skill", "tool", "agent", "module", "connector"];
const RISKS: Array<"safe" | "write" | "exec"> = ["safe", "write", "exec"];

export function WorkflowFlow({
  steps,
  description,
}: {
  steps: WorkflowStepView[];
  description?: string;
}) {
  if (!steps.length) {
    return <p className="text-xs text-muted-foreground">This pack declares no steps yet.</p>;
  }
  return (
    <div className="workflow-flow space-y-2" data-testid="workflow-flow">
      <p className="text-meta text-muted-foreground">
        Block flow — {steps.length} step{steps.length === 1 ? "" : "s"}
      </p>
      {description ? (
        <p className="text-xs text-muted-foreground" data-testid="workflow-how">
          How it works — {description}
        </p>
      ) : null}
      <div className="flex flex-col items-stretch gap-1">
        <div className="rounded-ctl border border-primary/20 bg-surface px-2 py-1 text-center text-meta-sm text-muted-foreground">
          START
        </div>
        <p className="py-0.5 text-center text-meta text-primary" aria-hidden>
          ↓
        </p>
        {steps.map((step, index) => (
          <div key={step.id || `${step.label}-${index}`}>
            <div className="rounded-ctl border border-primary/40 bg-surface px-2 py-2">
              <p className="text-meta text-primary">
                {index + 1}. {step.label}
              </p>
              <p className="text-meta-sm text-muted-foreground">
                {step.kind}
                {step.ref ? ` · ${step.ref}${step.action ? `#${step.action}` : ""}` : ""}
                {step.risk && step.risk !== "safe" ? ` · ${step.risk}` : ""}
              </p>
            </div>
            {index < steps.length - 1 ? (
              <p className="py-0.5 text-center text-meta text-primary" aria-hidden>
                ↓
              </p>
            ) : null}
          </div>
        ))}
        <p className="py-0.5 text-center text-meta text-primary" aria-hidden>
          ↓
        </p>
        <div className="rounded-ctl border border-primary/20 bg-surface px-2 py-1 text-center text-meta-sm text-muted-foreground">
          END — local result, no web post
        </div>
      </div>
    </div>
  );
}

/** The arguments of a tool step, as JSON; what cannot be read stays in the field and is not kept in the step. */
function StepArgs({
  step,
  index,
  form,
  busy,
  onStep,
}: {
  step: WorkflowStep;
  index: number;
  form: string;
  busy: boolean;
  onStep: (next: WorkflowStep) => void;
}) {
  const [text, setText] = useState(() => (step.args ? JSON.stringify(step.args) : ""));
  const { error } = readStepArgs(text);
  const hint = `workflow-step-args-${index}`;
  return (
    <div className="mt-1 space-y-1">
      <Input
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const read = readStepArgs(event.target.value);
          if (read.error) return;
          const { args: _args, ...rest } = step;
          onStep(read.args ? { ...rest, args: read.args } : rest);
        }}
        placeholder='Arguments, for example {"path": "downloads"}'
        aria-label={`Arguments for step ${index + 1}`}
        aria-invalid={Boolean(error)}
        aria-describedby={hint}
        className="h-7 text-meta"
        disabled={busy}
      />
      <p
        id={hint}
        className={`text-meta-sm ${error ? "text-destructive" : "text-muted-foreground"}`}
      >
        {error ||
          (form
            ? `Takes ${form}. "{{file}}" is a file you name when you run it.`
            : "This action takes no arguments.")}
      </p>
    </div>
  );
}

export function WorkflowEditor({
  name,
  description,
  category,
  schedule,
  steps,
  catalog,
  catalogQuery,
  busy,
  onName,
  onDescription,
  onCategory,
  onSchedule,
  onCatalogQuery,
  onStep,
  onAddStep,
  onRemoveStep,
  onMoveStep,
  onSave,
  onCancel,
}: {
  name: string;
  description: string;
  category: string;
  schedule: string;
  steps: WorkflowStep[];
  catalog: WorkflowStepCatalogEntry[];
  catalogQuery: string;
  busy: boolean;
  onName: (value: string) => void;
  onDescription: (value: string) => void;
  onCategory: (value: string) => void;
  onSchedule: (value: string) => void;
  onCatalogQuery: (value: string) => void;
  onStep: (index: number, next: WorkflowStep) => void;
  onAddStep: () => void;
  onRemoveStep: (index: number) => void;
  onMoveStep: (index: number, direction: -1 | 1) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const needle = catalogQuery.trim().toLowerCase();
  return (
    <div className="space-y-3" data-testid="workflow-editor">
      <div className="grid gap-2 sm:grid-cols-2">
        <Input
          value={name}
          onChange={(event) => onName(event.target.value)}
          placeholder="Workflow name"
          className="h-8 font-mono text-xs"
          disabled={busy}
        />
        <Input
          value={schedule}
          onChange={(event) => onSchedule(event.target.value)}
          placeholder="Schedule (on demand)"
          className="h-8 font-mono text-xs"
          disabled={busy}
        />
        <Input
          value={category}
          onChange={(event) => onCategory(event.target.value)}
          placeholder="Category"
          className="h-8 font-mono text-xs"
          disabled={busy}
        />
        <Input
          value={description}
          onChange={(event) => onDescription(event.target.value)}
          placeholder="How it works"
          className="h-8 font-mono text-xs"
          disabled={busy}
        />
      </div>
      <WorkflowFlow
        steps={steps}
        description={description || "Edit the blocks below, then Save."}
      />
      <div className="space-y-2">
        {steps.map((step, index) => {
          const matches = catalog.filter((entry) => {
            if (entry.kind !== step.kind) return false;
            if (!needle) return true;
            return `${entry.id} ${entry.name}`.toLowerCase().includes(needle);
          });
          const picked =
            step.kind === "tool" ? catalog.find((entry) => entry.id === stepCatalogId(step)) : null;
          return (
            <div
              key={step.id || index}
              className="rounded-ctl border border-primary/20 bg-surface px-2 py-2"
            >
              <p className="mb-1 text-meta text-primary">
                {index + 1}. {step.label || "Untitled step"}
              </p>
              <div className="flex flex-wrap gap-1">
                <select
                  className="h-7 rounded-surface border border-input bg-transparent px-1 text-meta"
                  value={step.kind}
                  disabled={busy}
                  onChange={(event) =>
                    onStep(index, { ...step, kind: event.target.value as WorkflowStepKind })
                  }
                  aria-label={`Kind for step ${index + 1}`}
                >
                  {KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {kind}
                    </option>
                  ))}
                </select>
                <select
                  className="h-7 rounded-surface border border-input bg-transparent px-1 text-meta"
                  value={step.risk}
                  disabled={busy}
                  onChange={(event) =>
                    onStep(index, {
                      ...step,
                      risk: event.target.value as "safe" | "write" | "exec",
                    })
                  }
                  aria-label={`Risk for step ${index + 1}`}
                >
                  {RISKS.map((risk) => (
                    <option key={risk} value={risk}>
                      {risk}
                    </option>
                  ))}
                </select>
                <Input
                  value={step.label}
                  onChange={(event) => onStep(index, { ...step, label: event.target.value })}
                  placeholder="Step label"
                  className="h-7 min-w-[10rem] flex-1 text-meta"
                  disabled={busy}
                />
                <Input
                  value={stepCatalogId(step)}
                  onChange={(event) =>
                    onStep(index, withStepRef(step, event.target.value, catalog))
                  }
                  placeholder="Step ref"
                  className="h-7 min-w-[10rem] flex-1 text-meta"
                  disabled={busy}
                  list={`workflow-step-refs-${index}`}
                />
                <datalist id={`workflow-step-refs-${index}`}>
                  {matches.slice(0, 40).map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </datalist>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-note"
                  disabled={busy || index === 0}
                  onClick={() => onMoveStep(index, -1)}
                >
                  Up
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-note"
                  disabled={busy || index === steps.length - 1}
                  onClick={() => onMoveStep(index, 1)}
                >
                  Down
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-note"
                  disabled={busy || steps.length <= 1}
                  onClick={() => onRemoveStep(index)}
                >
                  Remove
                </Button>
              </div>
              {picked?.action || step.args ? (
                <StepArgs
                  key={stepCatalogId(step)}
                  step={step}
                  index={index}
                  form={picked?.form ?? ""}
                  busy={busy}
                  onStep={(next) => onStep(index, next)}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      <Input
        value={catalogQuery}
        onChange={(event) => onCatalogQuery(event.target.value)}
        placeholder="Filter step catalog by name or id…"
        className="h-8 font-mono text-xs"
        disabled={busy}
      />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="h-8" variant="outline" disabled={busy} onClick={onAddStep}>
          Add step
        </Button>
        <Button size="sm" className="h-8" disabled={busy || !name.trim()} onClick={onSave}>
          Save
        </Button>
        <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
