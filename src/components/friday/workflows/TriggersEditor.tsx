/** What starts the workflow being built: one card per trigger, drawn from its own form, with its meaning said live. */
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusPill } from "@/components/friday/ui";
import {
  TRIGGER_KINDS,
  WEEKDAY_KEYS,
  type WorkflowTrigger,
} from "@/lib/friday/brain/workflow-model";
import { describeSchedule } from "@/lib/friday/self/workflow-schedule";
import {
  COMMON_TRIGGER_FIELDS,
  TRIGGER_FORMS,
  describeTrigger,
  type TriggerField,
} from "@/lib/friday/self/workflow-triggers";
import { whenOf } from "@/lib/friday/workflow-agenda";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import { InputField } from "./InputFields";
import { checkTriggers, freshTrigger } from "./step-edit";
import { TriggerNeed } from "./TriggerRows";

const DAY_WORDS: Record<string, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};
const CHOICE_WORDS: Record<string, string> = {
  done: "finished",
  any: "ran, however it went",
  online: "back",
  offline: "gone",
};
const DAYS = [...WEEKDAY_KEYS.slice(1), WEEKDAY_KEYS[0]!];
const QUICK = [
  "every 15 minutes",
  "daily 9am",
  "weekdays 6pm",
  "every monday 9am",
  "monthly on the 1st",
];

function Field({
  field,
  trigger,
  workflows,
  onChange,
}: {
  field: TriggerField;
  trigger: WorkflowTrigger;
  workflows: readonly { id: string; name: string }[];
  onChange: (value: unknown) => void;
}) {
  const value = trigger[field.key];
  if (field.type === "days") {
    const on = new Set(Array.isArray(value) ? value : []);
    return (
      <div role="group" aria-label={field.label} className="space-y-1">
        <p className="text-note text-foreground">
          {field.label} <span className="text-muted-foreground">(optional)</span>
        </p>
        <div className="flex flex-wrap gap-1">
          {DAYS.map((day) => (
            <button
              key={day}
              type="button"
              aria-pressed={on.has(day)}
              className={`friday-btn rounded-ctl border px-2 py-1 text-note transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${on.has(day) ? "border-primary/50 bg-primary/12 text-primary" : "border-border text-muted-foreground hover:text-foreground"}`}
              onClick={() => {
                const next = DAYS.filter((d) => (d === day ? !on.has(d) : on.has(d)));
                onChange(next.length ? next : undefined);
              }}
            >
              {DAY_WORDS[day]}
            </button>
          ))}
        </div>
      </div>
    );
  }
  const required = field.required === true;
  if (field.key === "ref")
    return (
      <div className="space-y-1">
        <label className="block text-note text-foreground">
          {field.label}
          <select
            value={typeof value === "string" ? value : ""}
            className={`${SELECT_CLASS} mt-1 w-full`}
            onChange={(event) => onChange(event.target.value || undefined)}
          >
            <option value="">Pick a workflow</option>
            {workflows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    );
  if (field.type === "choice")
    return (
      <label className="block text-note text-foreground">
        {field.label}
        <select
          value={typeof value === "string" ? value : ""}
          className={`${SELECT_CLASS} mt-1 w-full`}
          onChange={(event) => onChange(event.target.value || undefined)}
        >
          {required ? null : <option value="">Not set</option>}
          {(field.options ?? []).map((option) => (
            <option key={option} value={option}>
              {CHOICE_WORDS[option] ?? option}
            </option>
          ))}
        </select>
      </label>
    );
  const type =
    field.key === "folder"
      ? "folder"
      : field.type === "list"
        ? "list"
        : field.type === "number"
          ? "number"
          : field.type === "yesno"
            ? "yesno"
            : "text";
  return (
    <InputField
      spec={{
        name: String(field.key),
        label: field.label,
        type,
        required,
        ...(field.help ? { help: field.help } : {}),
      }}
      value={value}
      onChange={(next) => {
        if (type === "list") onChange(String(next).split("\n"));
        else if (type === "yesno") onChange(next === true ? true : undefined);
        else if (type === "number") {
          const text = String(next).trim();
          onChange(text && Number.isFinite(Number(text)) ? Number(text) : undefined);
        } else onChange(String(next) || undefined);
      }}
    />
  );
}

export function TriggersEditor({
  value,
  workflows,
  onChange,
}: {
  value: readonly WorkflowTrigger[];
  /** The other workflows, for "after another workflow". */
  workflows: readonly { id: string; name: string }[];
  onChange: (value: WorkflowTrigger[], field?: string) => void;
}) {
  const problems = checkTriggers(value);
  const [now] = useState(() => Date.now());
  return (
    <div className="space-y-2">
      {value.map((trigger, index) => {
        const form = TRIGGER_FORMS[trigger.kind];
        const put = (key: string, next: unknown) => {
          const { [key as keyof WorkflowTrigger]: _old, ...rest } = trigger;
          const row = (next === undefined ? rest : { ...rest, [key]: next }) as WorkflowTrigger;
          onChange(
            value.map((item, i) => (i === index ? row : item)),
            `trigger${index}:${key}`,
          );
        };
        const own = problems.filter((item) => item.index === index);
        const next =
          trigger.kind === "schedule" ? describeSchedule(trigger.when ?? "", now).next : null;
        return (
          <div
            key={index}
            role="group"
            aria-label={form.label}
            className="space-y-2 rounded-ctl border border-border/60 p-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-meta font-medium text-foreground">{form.label}</span>
              {trigger.enabled === false ? <StatusPill label="off" tone="muted" /> : null}
              <span className="min-w-0 flex-1 text-note text-muted-foreground">
                {own.length ? form.summary : describeTrigger(trigger, now)}
                {next ? `, next ${whenOf(next, now)}` : ""}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                onClick={() => put("enabled", trigger.enabled === false ? undefined : false)}
              >
                {trigger.enabled === false ? "Turn on" : "Turn off"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2"
                aria-label={`Remove trigger ${form.label}`}
                onClick={() => onChange(value.filter((_, i) => i !== index))}
              >
                <X className="size-3.5" />
              </Button>
            </div>
            {trigger.kind === "schedule" ? (
              <div className="flex flex-wrap gap-1">
                {QUICK.map((line) => (
                  <button
                    key={line}
                    type="button"
                    className="friday-btn rounded-ctl border border-primary/25 px-1.5 py-0.5 text-note text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => put("when", line)}
                  >
                    {line}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="grid gap-2 sm:grid-cols-2">
              {[...form.fields, ...COMMON_TRIGGER_FIELDS].map((field) => (
                <Field
                  key={String(field.key)}
                  field={field}
                  trigger={trigger}
                  workflows={workflows}
                  onChange={(next) => put(String(field.key), next)}
                />
              ))}
            </div>
            {own.map((item) => (
              <p key={item.problem} role="status" className="text-note text-destructive">
                {item.problem}
              </p>
            ))}
            <TriggerNeed trigger={trigger} />
          </div>
        );
      })}
      {value.length ? null : (
        <p className="text-note text-muted-foreground">
          Only when you run it, or ask for it in chat.
        </p>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" variant="outline" className={SMALL_BUTTON}>
            <Plus className="size-3" />
            Add a time or an event
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
          {TRIGGER_KINDS.map((kind) => (
            <DropdownMenuItem
              key={kind}
              className="flex-col items-start gap-0"
              onSelect={() => onChange([...value, freshTrigger(kind)])}
            >
              <span className="text-meta text-foreground">{TRIGGER_FORMS[kind].label}</span>
              <span className="text-note text-muted-foreground">{TRIGGER_FORMS[kind].summary}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
