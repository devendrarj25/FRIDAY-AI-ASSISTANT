/** What a thinking step gives back: plain text, or named values the steps after it can use. */
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";

const TYPES = [
  { key: "text", label: "text" },
  { key: "number", label: "number" },
  { key: "yesno", label: "yes or no" },
  { key: "list", label: "list" },
  { key: "one of", label: "one of…" },
] as const;

export function OutputField({
  value,
  onChange,
  disabled = false,
}: {
  value: unknown;
  onChange: (value: Record<string, string> | undefined, field?: string) => void;
  disabled?: boolean;
}) {
  const shape = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  if ("properties" in shape)
    return (
      <p className="text-note text-muted-foreground">
        What it gives back is written as a JSON schema (
        {Object.keys((shape as { properties: object }).properties).join(", ")}). Change it in Code,
        or{" "}
        <button
          type="button"
          className="text-primary underline"
          disabled={disabled}
          onClick={() => onChange({ text: "text" })}
        >
          start over
        </button>
        .
      </p>
    );
  const rows = Object.entries(shape as Record<string, unknown>).map(
    ([name, type]) => [name, String(type)] as const,
  );
  const put = (next: readonly (readonly [string, string])[], field = "") =>
    onChange(next.length ? Object.fromEntries(next) : undefined, field);
  return (
    <div className="space-y-2" role="group" aria-label="What to give back">
      <p className="text-note text-foreground">
        What to give back
        <span className="text-muted-foreground">
          {" "}
          · {rows.length ? "each one can be used by the steps after it" : "its answer as text"}
        </span>
      </p>
      {rows.map(([name, type], index) => {
        const options = /^one of\s*(.*)$/i.exec(type)?.[1];
        return (
          <div key={index} className="flex flex-wrap items-center gap-2">
            <Input
              value={name}
              disabled={disabled}
              aria-label={`Name of answer ${index + 1}`}
              className="h-8 w-40 text-xs"
              onChange={(event) => {
                const next = event.target.value.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 40);
                if (next && rows.some((row, i) => i !== index && row[0] === next)) return;
                put(
                  rows.map((row, i) => (i === index ? ([next, type] as const) : row)),
                  `output${index}`,
                );
              }}
            />
            <select
              aria-label={`Kind of answer ${index + 1}`}
              value={options !== undefined ? "one of" : type}
              disabled={disabled}
              className={SELECT_CLASS}
              onChange={(event) =>
                put(
                  rows.map((row, i) =>
                    i === index
                      ? ([
                          name,
                          event.target.value === "one of" ? "one of yes, no" : event.target.value,
                        ] as const)
                      : row,
                  ),
                )
              }
            >
              {TYPES.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
            {options !== undefined ? (
              <Input
                value={options}
                disabled={disabled}
                aria-label={`Choices of answer ${index + 1}`}
                placeholder="bill, letter, other"
                className="h-8 min-w-[10rem] flex-1 text-xs"
                onChange={(event) =>
                  put(
                    rows.map((row, i) =>
                      i === index ? ([name, `one of ${event.target.value}`] as const) : row,
                    ),
                    `options${index}`,
                  )
                }
              />
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 px-2"
              disabled={disabled}
              aria-label={`Remove answer ${name}`}
              onClick={() => put(rows.filter((_, i) => i !== index))}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        );
      })}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={SMALL_BUTTON}
        disabled={disabled}
        onClick={() => {
          let name = `answer${rows.length + 1}`;
          while (rows.some((row) => row[0] === name)) name += "x";
          put([...rows, [name, "text"]]);
        }}
      >
        <Plus className="size-3" />
        Add a named answer
      </Button>
    </div>
  );
}
