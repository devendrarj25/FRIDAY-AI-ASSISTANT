/**
 * The Test box as a form: one field per parameter of the action, built from its JSON schema. The JSON text stays the
 * one truth; a field reads its value from that text and writes the whole text back, so the form and the raw box can
 * never disagree. A parameter the form has no field for (a list, an object) is left to the JSON box and named here.
 */
import { useId, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { GrowingText } from "@/components/friday/GrowingText";
import { SELECT_CLASS, argField, withArg, type Param } from "../tools/tool-args";
import { parseArgs, type ToolActionView } from "../tools/tool-model";

/** A number while it is typed: "1." and "-" stay in the field and only a real number reaches the JSON. */
function NumberField({
  id,
  value,
  disabled,
  hint,
  onChange,
}: {
  id: string;
  value: unknown;
  disabled: boolean;
  hint: string;
  onChange: (value: number | undefined) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = draft?.trim() ? Number(draft) : undefined;
  // What was typed gives way as soon as the JSON holds another number.
  const current = draft !== null && (Number.isNaN(typed) || typed === value);
  const shown = current ? draft : value === undefined || value === null ? "" : String(value);
  const bad = current && typed !== undefined && !Number.isFinite(typed);
  return (
    <Input
      id={id}
      inputMode="decimal"
      value={shown}
      placeholder={hint}
      disabled={disabled}
      aria-invalid={bad || undefined}
      className="h-8 text-xs"
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        if (!raw.trim()) onChange(undefined);
        else if (Number.isFinite(Number(raw))) onChange(Number(raw));
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function ArgsForm({
  action,
  text,
  onText,
  disabled,
}: {
  action: ToolActionView;
  text: string;
  onText: (text: string) => void;
  disabled: boolean;
}) {
  const base = useId();
  const props = (action.params?.properties ?? {}) as Record<string, Param>;
  const names = Object.keys(props);
  const required = new Set(action.params?.required ?? []);
  const parsed = parseArgs(text);
  if (!names.length)
    return <p className="text-note text-muted-foreground">This action takes no parameters.</p>;
  if (!parsed.ok)
    return (
      <p role="status" className="text-note text-warning">
        The form waits until the JSON is valid again.
      </p>
    );
  const { args } = parsed;
  const inJson = names.filter((name) => argField(props[name]) === "json");
  return (
    <div className="space-y-2" role="group" aria-label={`Parameters of ${action.name}`}>
      {names
        .filter((name) => !inJson.includes(name))
        .map((name) => {
          const param = props[name];
          const kind = argField(param);
          const id = `${base}-${name}`;
          const value = args[name];
          const set = (next: unknown) => onText(withArg(args, name, next));
          const limits =
            param?.minimum !== undefined && param.maximum !== undefined
              ? `${param.minimum} to ${param.maximum}`
              : "";
          const label = (
            <span className="font-mono text-note text-foreground">
              {name}
              {required.has(name) ? null : (
                <span className="font-sans text-muted-foreground"> (optional)</span>
              )}
            </span>
          );
          return kind === "checkbox" ? (
            <label
              key={name}
              htmlFor={id}
              className="flex items-center gap-2"
              title={param?.description}
            >
              <Checkbox
                id={id}
                checked={value === true}
                disabled={disabled}
                onCheckedChange={(next) => set(next === true)}
              />
              {label}
            </label>
          ) : (
            <div key={name} className="space-y-1">
              <label htmlFor={id} className="block" title={param?.description}>
                {label}
              </label>
              {kind === "select" ? (
                <select
                  id={id}
                  value={value === undefined ? "" : JSON.stringify(value)}
                  disabled={disabled}
                  className={`${SELECT_CLASS} w-full`}
                  onChange={(event) =>
                    set(event.target.value ? JSON.parse(event.target.value) : undefined)
                  }
                >
                  <option value="">{required.has(name) ? "Pick one" : "Not set"}</option>
                  {(param?.enum ?? []).map((choice) => (
                    <option key={JSON.stringify(choice)} value={JSON.stringify(choice)}>
                      {String(choice)}
                    </option>
                  ))}
                </select>
              ) : kind === "number" ? (
                <NumberField
                  id={id}
                  value={value}
                  disabled={disabled}
                  hint={limits}
                  onChange={set}
                />
              ) : (
                <GrowingText
                  id={id}
                  value={
                    typeof value === "string" ? value : value === undefined ? "" : String(value)
                  }
                  placeholder={param?.description ?? ""}
                  disabled={disabled}
                  onChange={(event) => set(event.target.value)}
                />
              )}
            </div>
          );
        })}
      {inJson.length ? (
        <p className="text-note text-muted-foreground">
          Set {inJson.join(", ")} in the JSON box: {inJson.length === 1 ? "it is" : "they are"} a
          list or an object.
        </p>
      ) : null}
    </div>
  );
}
