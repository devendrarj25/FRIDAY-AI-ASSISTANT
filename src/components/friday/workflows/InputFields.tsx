/**
 * The values a workflow asks for, as fields: before a run, in a question of a run, and as defaults in the builder. A
 * field gives what was typed; the run engine reads it by its type and says what does not fit.
 */
import { useId } from "react";
import { FolderSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GrowingText } from "@/components/friday/GrowingText";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import type { WorkflowInput } from "@/lib/friday/brain/workflow-model";
import { SELECT_CLASS } from "../tools/tool-args";
import { asText } from "./values";

type Pickers = {
  pickModulePlace?: (kind: string) => Promise<{ path?: string } | null>;
};

/** Opens the Windows picker; the path stays as it was when he closes it. */
async function pickPlace(kind: "file" | "folder"): Promise<string> {
  const api = desktopApi() as unknown as Pickers | null;
  const answer = await safeCall("modules:pick", () => api?.pickModulePlace?.(kind), {
    fallback: null,
    timeoutMs: 600_000,
  });
  return answer?.path ?? "";
}

export function InputField({
  spec,
  value,
  onChange,
  disabled = false,
}: {
  spec: WorkflowInput;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const hint = spec.help ? `${id}-help` : undefined;
  const said = asText(value);
  const common = { id, disabled, ...(hint ? { "aria-describedby": hint } : {}) };
  const label = (
    <span className="text-note text-foreground">
      {spec.label}
      {spec.required ? null : <span className="text-muted-foreground"> (optional)</span>}
    </span>
  );
  const help = spec.help ? (
    <p id={hint} className="text-note text-muted-foreground">
      {spec.help}
    </p>
  ) : null;

  if (spec.type === "yesno")
    return (
      <div className="space-y-1">
        <label htmlFor={id} className="flex min-h-8 items-center gap-2">
          <Checkbox
            {...common}
            checked={value === true || /^(yes|true)$/i.test(said)}
            onCheckedChange={(next) => onChange(next === true)}
          />
          {label}
        </label>
        {help}
      </div>
    );

  const field =
    spec.type === "choice" ? (
      <select
        {...common}
        value={said}
        className={`${SELECT_CLASS} w-full`}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{spec.required ? "Pick one" : "Not set"}</option>
        {(spec.options ?? []).map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    ) : spec.type === "list" ? (
      <Textarea
        {...common}
        value={said}
        rows={3}
        placeholder="One per line"
        className="min-h-16 text-xs"
        onChange={(event) => onChange(event.target.value)}
      />
    ) : spec.type === "text" ? (
      <GrowingText {...common} value={said} onChange={(event) => onChange(event.target.value)} />
    ) : (
      <Input
        {...common}
        type={spec.type === "date" ? "date" : spec.type === "time" ? "time" : "text"}
        inputMode={spec.type === "number" ? "decimal" : undefined}
        value={said}
        className="h-8 text-xs"
        onChange={(event) => onChange(event.target.value)}
      />
    );
  const place = spec.type === "file" || spec.type === "folder" ? spec.type : null;
  const canPick =
    place && typeof (desktopApi() as unknown as Pickers | null)?.pickModulePlace === "function";
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block">
        {label}
      </label>
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">{field}</div>
        {canPick ? (
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2 text-note"
            disabled={disabled}
            aria-label={`Choose ${spec.label}`}
            onClick={() => pickPlace(place).then((path) => (path ? onChange(path) : null))}
          >
            <FolderSearch className="size-3.5" />
            Choose
          </Button>
        ) : null}
      </div>
      {help}
    </div>
  );
}

export function InputFields({
  specs,
  values,
  onChange,
  disabled = false,
}: {
  specs: readonly WorkflowInput[];
  values: Readonly<Record<string, unknown>>;
  onChange: (values: Record<string, unknown>) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {specs.map((spec) => (
        <InputField
          key={spec.name}
          spec={spec}
          value={values[spec.name] ?? spec.default}
          disabled={disabled}
          onChange={(value) => onChange({ ...values, [spec.name]: value })}
        />
      ))}
    </div>
  );
}
