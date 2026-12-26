/**
 * One value of a step: typed, picked, or taken from an earlier step. What is typed stays in the field while it cannot be
 * read yet (a half-written number or list), and the step keeps its last good value until it can.
 */
import { useId, useRef, useState } from "react";
import { Braces } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ToolParamSchema } from "@/lib/friday/capability-trees";
import { SELECT_CLASS } from "../tools/tool-args";
import type { Source } from "./step-edit";
import { hasTemplate, readValue, shownValue } from "./values";

/** Puts a value of another step into a field. */
export function InsertMenu({
  sources,
  onInsert,
  label,
}: {
  sources: readonly Source[];
  onInsert: (text: string) => void;
  label: string;
}) {
  const groups = [...new Set(sources.map((source) => source.group))];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 px-2 text-note"
          title="Take a value from you, an earlier step, what started it, or the clock"
          aria-label={`Insert a value into ${label}`}
        >
          <Braces className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
        {groups.map((group) => (
          <div key={group}>
            <DropdownMenuLabel className="text-note text-primary">{group}</DropdownMenuLabel>
            {sources
              .filter((source) => source.group === group)
              .map((source) => (
                <DropdownMenuItem
                  key={source.insert}
                  className="text-meta"
                  onSelect={() => onInsert(source.insert)}
                >
                  <span className="min-w-0 truncate">{source.label}</span>
                </DropdownMenuItem>
              ))}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ValueField({
  label,
  value,
  onChange,
  schema,
  sources,
  required = false,
  help,
  long = false,
  disabled = false,
}: {
  label: string;
  value: unknown;
  /** Undefined takes the value out. */
  onChange: (value: unknown) => void;
  schema?: ToolParamSchema | undefined;
  sources: readonly Source[];
  required?: boolean;
  help?: string | undefined;
  /** A box of several lines. */
  long?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const box = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState<{ text: string; error: string } | null>(null);
  const said = draft ? draft.text : shownValue(value);
  const multi =
    long || schema?.type === "array" || schema?.type === "object" || said.includes("\n");
  const picks = schema?.enum?.map(String);
  const fixed = schema?.type === "boolean" ? ["true", "false"] : picks;
  // A list to pick from still takes a value of an earlier step.
  const asList = fixed && !hasTemplate(said);

  const type = (text: string) => {
    const read = readValue(text, schema);
    if (read.error) {
      setDraft({ text, error: read.error });
      return;
    }
    // While it is typed the field keeps the letters (a trailing blank, "1."), the step has the value.
    setDraft({ text, error: "" });
    onChange(read.value);
  };
  const insert = (text: string) => {
    const at = box.current?.selectionStart ?? said.length;
    const to = box.current?.selectionEnd ?? at;
    type(asList || schema?.type === "number" ? text : said.slice(0, at) + text + said.slice(to));
    setDraft(null);
  };
  const notes = `${id}-notes`;
  const common = {
    id,
    disabled,
    "aria-describedby": notes,
    "aria-invalid": draft?.error ? true : undefined,
  } as const;
  const hint =
    draft?.error ||
    help ||
    schema?.description ||
    (schema?.minimum !== undefined && schema.maximum !== undefined
      ? `${schema.minimum} to ${schema.maximum}`
      : "");
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-note text-foreground">
        {label}
        {required ? null : <span className="text-muted-foreground"> (optional)</span>}
      </label>
      <div className="flex items-start gap-1.5">
        {asList ? (
          <select
            {...common}
            value={value === undefined ? "" : String(value)}
            className={`${SELECT_CLASS} min-w-0 flex-1`}
            onChange={(event) => {
              setDraft(null);
              const text = event.target.value;
              const typed = schema?.enum?.find((item) => String(item) === text);
              onChange(
                text === "" ? undefined : schema?.type === "boolean" ? text === "true" : typed,
              );
            }}
          >
            <option value="">{required ? "Pick one" : "Not set"}</option>
            {fixed.map((option) => (
              <option key={option} value={option}>
                {schema?.type === "boolean" ? (option === "true" ? "yes" : "no") : option}
              </option>
            ))}
          </select>
        ) : multi ? (
          <Textarea
            {...common}
            ref={box}
            value={said}
            rows={3}
            spellCheck={false}
            className="min-h-16 min-w-0 flex-1 text-xs"
            onChange={(event) => type(event.target.value)}
            onBlur={() => setDraft((now) => (now?.error ? now : null))}
          />
        ) : (
          <Input
            {...common}
            ref={box}
            value={said}
            spellCheck={false}
            className="h-8 min-w-0 flex-1 text-xs"
            onChange={(event) => type(event.target.value)}
            onBlur={() => setDraft((now) => (now?.error ? now : null))}
          />
        )}
        {disabled || !sources.length ? null : (
          <InsertMenu sources={sources} onInsert={insert} label={label} />
        )}
      </div>
      <p
        id={notes}
        className={`text-note empty:hidden ${draft?.error ? "text-destructive" : "text-muted-foreground"}`}
      >
        {hint}
      </p>
    </div>
  );
}
