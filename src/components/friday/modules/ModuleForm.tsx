/** A module's own form: one field for each parameter of an action, drawn from its typed description. */
import { FolderOpen, Play } from "lucide-react";
import { useId, useState } from "react";
import { ActionButton } from "@/components/friday/ui";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  moduleDefaults,
  moduleField,
  moduleLabel,
  moduleMissing,
  moduleValue,
  type ModuleFormView,
  type ModuleParam,
} from "@/lib/friday/module-views";
import { SELECT_CLASS } from "../tools/tool-args";

export type ModulePick = (kind: "file" | "folder" | "save") => Promise<string | null>;

function hintOf(name: string, param: ModuleParam, example: Record<string, unknown>): string {
  const shown = param.examples?.[0] ?? example[name];
  // "." is where a check runs; it says nothing to the owner.
  if ((typeof shown === "string" && shown !== ".") || typeof shown === "number")
    return `For example ${shown}`;
  if (param.minimum !== undefined && param.maximum !== undefined)
    return `${param.minimum} to ${param.maximum}`;
  return "";
}

const asText = (value: unknown): string =>
  value === undefined || value === null
    ? ""
    : Array.isArray(value)
      ? value.join("\n")
      : typeof value === "object"
        ? JSON.stringify(value, null, 2)
        : String(value);

export function ModuleForm({
  view,
  busy,
  disabled = false,
  onPick,
  onSubmit,
}: {
  view: ModuleFormView;
  busy: boolean;
  disabled?: boolean;
  /** Opens the system's file or folder dialog; left out where there is none. */
  onPick?: ModulePick;
  onSubmit: (action: string, args: Record<string, unknown>) => void;
}) {
  const base = useId();
  const [args, setArgs] = useState(() => moduleDefaults(view.params));
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [asked, setAsked] = useState(false);
  const properties = (view.params.properties ?? {}) as Record<string, ModuleParam>;
  const required = new Set(view.params.required ?? []);
  const missing = moduleMissing(view.params, args);
  const locked = disabled || busy;
  const set = (name: string, value: unknown) =>
    setArgs((now) => {
      const next = { ...now };
      if (value === undefined) delete next[name];
      else next[name] = value;
      return next;
    });
  const type = (name: string, param: ModuleParam, text: string) => {
    setTyped((now) => ({ ...now, [name]: text }));
    set(name, moduleValue(moduleField(param), param, text));
  };
  return (
    <form
      className="space-y-3"
      aria-label={view.title}
      onSubmit={(event) => {
        event.preventDefault();
        setAsked(true);
        if (!locked && !missing.length) onSubmit(view.action, args);
      }}
    >
      {view.summary ? <p className="text-meta text-muted-foreground">{view.summary}</p> : null}
      {Object.entries(properties).map(([name, param]) => {
        const kind = moduleField(param);
        const id = `${base}-${name}`;
        const label = moduleLabel(name, param);
        const text = typed[name] ?? asText(args[name]);
        const hint = hintOf(name, param, view.example);
        const note = param.description ? `${id}-note` : undefined;
        const bad = asked && missing.includes(label);
        if (kind === "checkbox")
          return (
            <label key={name} htmlFor={id} className="flex items-center gap-2 text-sm">
              <Checkbox
                id={id}
                checked={args[name] === true}
                disabled={locked}
                onCheckedChange={(next) => set(name, next === true)}
              />
              <span>{label}</span>
              {param.description ? (
                <span className="text-meta text-muted-foreground">{param.description}</span>
              ) : null}
            </label>
          );
        const field = {
          id,
          disabled: locked,
          "aria-invalid": bad || undefined,
          "aria-describedby": note,
        };
        return (
          <div key={name} className="space-y-1">
            <label htmlFor={id} className="block text-sm">
              {label}
              {required.has(name) ? null : (
                <span className="text-meta text-muted-foreground"> (optional)</span>
              )}
            </label>
            {kind === "select" ? (
              <select
                {...field}
                className={`${SELECT_CLASS} w-full`}
                value={args[name] === undefined ? "" : JSON.stringify(args[name])}
                onChange={(event) =>
                  set(name, event.target.value ? JSON.parse(event.target.value) : undefined)
                }
              >
                <option value="">{required.has(name) ? "Pick one" : "Not set"}</option>
                {(param.enum ?? []).map((choice) => (
                  <option key={JSON.stringify(choice)} value={JSON.stringify(choice)}>
                    {String(choice)}
                  </option>
                ))}
              </select>
            ) : kind === "multiline" || kind === "list" ? (
              <Textarea
                {...field}
                rows={3}
                value={text}
                placeholder={hint || (kind === "list" ? "One on each line" : "")}
                onChange={(event) => type(name, param, event.target.value)}
              />
            ) : (
              <div className="flex items-center gap-2">
                <Input
                  {...field}
                  className="h-8 text-xs"
                  type={kind === "date" ? "date" : kind === "datetime" ? "datetime-local" : "text"}
                  inputMode={kind === "number" ? "decimal" : undefined}
                  value={text}
                  placeholder={hint}
                  onChange={(event) => type(name, param, event.target.value)}
                />
                {onPick && (kind === "file" || kind === "folder") ? (
                  <ActionButton
                    type="button"
                    icon={FolderOpen}
                    label={kind === "file" ? "Choose a file" : "Choose a folder"}
                    disabled={locked}
                    onClick={() => {
                      void onPick(param.format === "save" ? "save" : kind).then((picked) => {
                        if (picked) type(name, param, picked);
                      });
                    }}
                  />
                ) : null}
              </div>
            )}
            {param.description ? (
              <p id={note} className="text-meta text-muted-foreground">
                {param.description}
              </p>
            ) : null}
          </div>
        );
      })}
      {asked && missing.length ? (
        <p role="alert" className="text-meta text-warning">
          Still needed: {missing.join(", ")}.
        </p>
      ) : null}
      <ActionButton
        type="submit"
        icon={Play}
        label={view.submit}
        labelMode="inline"
        busy={busy}
        disabled={disabled}
      />
    </form>
  );
}
