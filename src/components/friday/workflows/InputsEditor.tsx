/** The values a workflow, or a question in it, asks the owner for: their names, kinds, choices and defaults. */
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  INPUT_TYPES,
  type WorkflowInput,
  type WorkflowInputType,
} from "@/lib/friday/brain/workflow-model";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import { InputField } from "./InputFields";
import { inputName } from "./step-edit";

const TYPE_WORDS: Record<WorkflowInputType, string> = {
  text: "text",
  number: "number",
  yesno: "yes or no",
  choice: "one of a list",
  date: "date",
  time: "time",
  file: "file",
  folder: "folder",
  list: "list",
};

export function InputsEditor({
  value,
  onChange,
  addLabel,
  empty,
  disabled = false,
}: {
  value: readonly WorkflowInput[];
  onChange: (value: WorkflowInput[], field?: string) => void;
  addLabel: string;
  /** Said while there are none. */
  empty: string;
  disabled?: boolean;
}) {
  const names = value.map((input) => input.name);
  return (
    <div className="space-y-2">
      {value.map((input, index) => {
        const put = (patch: Partial<WorkflowInput>, field = "") =>
          onChange(
            value.map((row, i) => (i === index ? { ...row, ...patch } : row)),
            field && `${input.name}:${field}`,
          );
        return (
          <div
            key={index}
            role="group"
            aria-label={input.label || input.name}
            className="space-y-2 rounded-ctl border border-border/60 p-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={input.label}
                disabled={disabled}
                placeholder="What it is called"
                aria-label={`Name of value ${index + 1}`}
                className="h-8 min-w-[10rem] flex-1 text-xs"
                onChange={(event) => put({ label: event.target.value }, "label")}
              />
              <select
                aria-label={`Kind of value ${index + 1}`}
                value={input.type}
                disabled={disabled}
                className={SELECT_CLASS}
                onChange={(event) => {
                  const type = event.target.value as WorkflowInputType;
                  const { options: _options, default: _default, ...rest } = input;
                  const next: WorkflowInput = {
                    ...rest,
                    type,
                    ...(type === "choice" ? { options: input.options ?? ["First", "Second"] } : {}),
                  };
                  onChange(value.map((row, i) => (i === index ? next : row)));
                }}
              >
                {INPUT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {TYPE_WORDS[type]}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-1.5 text-note text-foreground">
                <Checkbox
                  checked={input.required}
                  disabled={disabled}
                  onCheckedChange={(next) => put({ required: next === true })}
                />
                must be given
              </label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 px-2"
                disabled={disabled}
                aria-label={`Remove value ${input.label || input.name}`}
                onClick={() => onChange(value.filter((_, i) => i !== index))}
              >
                <X className="size-3.5" />
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {input.type === "choice" ? (
                <InputField
                  spec={{ name: "options", label: "Choices", type: "list", required: true }}
                  value={input.options ?? []}
                  disabled={disabled}
                  onChange={(next) => put({ options: String(next).split("\n") }, "options")}
                />
              ) : null}
              <InputField
                spec={{ ...input, label: "Already filled in with", required: false, help: "" }}
                value={input.default}
                disabled={disabled}
                onChange={(next) => put({ default: next }, "default")}
              />
            </div>
            <p className="font-mono text-note text-muted-foreground">{`{{input.${input.name}}}`}</p>
          </div>
        );
      })}
      {value.length ? null : <p className="text-note text-muted-foreground">{empty}</p>}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={SMALL_BUTTON}
        disabled={disabled || value.length >= 20}
        onClick={() => {
          const label = `Value ${value.length + 1}`;
          onChange([
            ...value,
            { name: inputName(label, names), label, type: "text", required: false },
          ]);
        }}
      >
        <Plus className="size-3" />
        {addLabel}
      </Button>
    </div>
  );
}
