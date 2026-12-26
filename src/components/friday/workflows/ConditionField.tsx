/** "Only when…": one comparison or a few, joined by every one or any one of them. */
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CONDITION_OPS, type Condition, type ConditionOp } from "@/lib/friday/brain/workflow-model";
import { conditionText } from "@/lib/friday/workflow-words";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { Source } from "./step-edit";
import { ValueField } from "./ValueField";

type Row = { value: unknown; op: ConditionOp; than?: unknown };

/** The rows of a flat condition, or null for one inside another. */
function rowsOf(condition: Condition | undefined): { join: "all" | "any"; rows: Row[] } | null {
  if (!condition) return { join: "all", rows: [] };
  if ("op" in condition) return { join: "all", rows: [condition] };
  const join = "all" in condition ? "all" : "any";
  const list = "all" in condition ? condition.all : condition.any;
  return list.every((item): item is Row => "op" in item) ? { join, rows: list } : null;
}

const joined = (join: "all" | "any", rows: Row[]): Condition | undefined =>
  rows.length === 0
    ? undefined
    : rows.length === 1
      ? rows[0]
      : join === "all"
        ? { all: rows }
        : { any: rows };

export function ConditionField({
  label,
  value,
  onChange,
  sources,
  start,
  required = false,
  disabled = false,
}: {
  label: string;
  value: Condition | undefined;
  onChange: (value: Condition | undefined) => void;
  sources: readonly Source[];
  /** What a new comparison looks at first. */
  start?: string | undefined;
  required?: boolean;
  disabled?: boolean;
}) {
  const flat = rowsOf(value);
  const first = start ?? sources[0]?.insert ?? "";
  if (!flat)
    return (
      <div className="space-y-1">
        <p className="text-note text-foreground">{label}</p>
        <p className="text-meta text-muted-foreground">{conditionText(value)}</p>
        <p className="text-note text-muted-foreground">
          This one has comparisons inside each other. Change it in Code, or{" "}
          <button
            type="button"
            className="text-primary underline"
            disabled={disabled}
            onClick={() => onChange(undefined)}
          >
            start over
          </button>
          .
        </p>
      </div>
    );
  const { join, rows } = flat;
  const set = (next: Row[], how = join) => onChange(joined(how, next));
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-note text-foreground">
          {label}
          {required ? null : <span className="text-muted-foreground"> (optional)</span>}
        </p>
        {rows.length > 1 ? (
          <select
            aria-label={`${label}: how the comparisons join`}
            value={join}
            disabled={disabled}
            className={SELECT_CLASS}
            onChange={(event) => set(rows, event.target.value as "all" | "any")}
          >
            <option value="all">every one holds</option>
            <option value="any">any one holds</option>
          </select>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={SMALL_BUTTON}
          disabled={disabled}
          aria-label={`Add a comparison to ${label}`}
          onClick={() => set([...rows, { value: first, op: "not-empty" }])}
        >
          <Plus className="size-3" />
          {rows.length ? "Another" : "Add a comparison"}
        </Button>
      </div>
      {rows.map((row, index) => {
        const put = (patch: Partial<Row>) =>
          set(rows.map((item, i) => (i === index ? { ...item, ...patch } : item)));
        const needs = CONDITION_OPS.find((item) => item.op === row.op)?.needsValue;
        return (
          <div
            key={index}
            className="flex flex-wrap items-start gap-2 rounded-ctl border border-border/60 p-2"
          >
            <div className="min-w-0 flex-1 basis-52">
              <ValueField
                label="This"
                required
                value={row.value}
                sources={sources}
                disabled={disabled}
                onChange={(next) => put({ value: next ?? "" })}
              />
            </div>
            <div className="space-y-1">
              <p className="text-note text-foreground">How</p>
              <select
                aria-label={`${label}: comparison ${index + 1}`}
                value={row.op}
                disabled={disabled}
                className={SELECT_CLASS}
                onChange={(event) => put({ op: event.target.value as ConditionOp })}
              >
                {CONDITION_OPS.map((item) => (
                  <option key={item.op} value={item.op}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            {needs ? (
              <div className="min-w-0 flex-1 basis-52">
                <ValueField
                  label="That"
                  required
                  value={row.than}
                  sources={sources}
                  disabled={disabled}
                  onChange={(next) => put({ than: next ?? "" })}
                />
              </div>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="mt-5 h-8 px-2"
              disabled={disabled}
              aria-label={`Remove comparison ${index + 1} of ${label}`}
              onClick={() => set(rows.filter((_, i) => i !== index))}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        );
      })}
    </div>
  );
}
