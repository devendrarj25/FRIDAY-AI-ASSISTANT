/**
 * The details of a step: one field for each argument its action takes, from the action's own description. What has no
 * description (a skill, an agent) gets the names it is known to take, and any other the owner adds.
 */
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ToolParamsSchema } from "@/lib/friday/capability-trees";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { Source } from "./step-edit";
import { ValueField } from "./ValueField";

const spoken = (name: string) => name.replace(/[_-]+/g, " ");

export function ArgsEditor({
  label,
  args,
  params,
  names = [],
  sources,
  onChange,
  help,
  disabled = false,
}: {
  label: string;
  args: Readonly<Record<string, unknown>>;
  params?: ToolParamsSchema | null | undefined;
  /** Names it takes when there is no description. */
  names?: readonly string[];
  sources: readonly Source[];
  onChange: (args: Record<string, unknown> | undefined, field?: string) => void;
  help?: string | undefined;
  disabled?: boolean;
}) {
  const [adding, setAdding] = useState("");
  const props = params?.properties ?? {};
  const known = Object.keys(props);
  const required = new Set(params?.required ?? []);
  const extra = [...new Set([...names, ...Object.keys(args)])].filter((name) => !props[name]);
  // What must be given comes first; the rest keeps the order of its description.
  const order = [...known.filter((n) => required.has(n)), ...known.filter((n) => !required.has(n))];
  const closed = Boolean(params) && params?.additionalProperties !== true;
  const put = (name: string, value: unknown) => {
    const next = { ...args };
    if (value === undefined || value === "") delete next[name];
    else next[name] = value;
    onChange(Object.keys(next).length ? next : undefined, `arg:${name}`);
  };
  const add = () => {
    const name = adding.trim();
    if (!name || name in args || props[name]) return;
    onChange({ ...args, [name]: " " }, "");
    setAdding("");
  };
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      <p className="text-note text-foreground">
        {label}
        {help ? <span className="text-muted-foreground"> · {help}</span> : null}
      </p>
      {!order.length && !extra.length ? (
        <p className="text-note text-muted-foreground">
          {closed
            ? "It takes no details."
            : "No details yet. Add one by its name when it needs any."}
        </p>
      ) : null}
      <div className="grid gap-2 md:grid-cols-2">
        {order.map((name) => (
          <ValueField
            key={name}
            label={spoken(name)}
            value={args[name]}
            schema={props[name]}
            required={required.has(name)}
            sources={sources}
            disabled={disabled}
            onChange={(value) => put(name, value)}
          />
        ))}
        {extra.map((name) => {
          const foreign = closed && known.length > 0;
          return (
            <div key={name} className="flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <ValueField
                  label={spoken(name)}
                  value={args[name]}
                  sources={sources}
                  disabled={disabled}
                  {...(foreign ? { help: "This action does not take it. Remove it." } : {})}
                  onChange={(value) => put(name, value)}
                />
              </div>
              {name in args ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="mt-5 h-8 px-2"
                  disabled={disabled}
                  aria-label={`Remove ${spoken(name)}`}
                  onClick={() => put(name, undefined)}
                >
                  <X className="size-3.5" />
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
      {closed ? null : (
        <div className="flex items-center gap-1.5">
          <Input
            value={adding}
            disabled={disabled}
            placeholder="Name of another detail"
            aria-label={`Another detail of ${label}`}
            className="h-7 w-52 text-xs"
            onChange={(event) => setAdding(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              add();
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={disabled || !adding.trim()}
            onClick={add}
          >
            <Plus className="size-3" />
            Add
          </Button>
        </div>
      )}
    </div>
  );
}
