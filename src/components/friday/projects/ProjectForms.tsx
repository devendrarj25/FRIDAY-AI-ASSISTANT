/** What the owner types for a project: its instructions and its preferences, saved together. */
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  PROJECT_ISOLATION_IDS,
  PROJECT_KINDS,
  defaultRuntimesFor,
  projectWorkspaces,
  type ProjectKind,
  type ProjectWorkspace,
} from "@/lib/friday/project-workspace-engine";
import { KIND_WORD } from "./kind-words";
import type { ProjectDraft } from "./project-draft";

type FormProps = {
  draft: ProjectDraft;
  onEdit: (patch: Partial<ProjectDraft>) => void;
  unsaved: boolean;
  onSave: () => boolean;
};
const SELECT = "mt-1 h-8 w-full rounded-ctl border border-border bg-surface px-2 text-meta";

function SaveButton({
  label,
  unsaved,
  onSave,
}: {
  label: string;
  unsaved: boolean;
  onSave: () => boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <Button
        size="sm"
        disabled={!unsaved}
        title={unsaved ? undefined : "Everything is saved"}
        onClick={() => {
          if (onSave()) toast.success("Saved.");
        }}
      >
        {label}
      </Button>
      <span className="text-note text-muted-foreground">{unsaved ? "Not saved yet" : "Saved"}</span>
    </div>
  );
}

export function InstructionsForm({ draft, onEdit, unsaved, onSave }: FormProps) {
  return (
    <div className="space-y-2">
      <Textarea
        value={draft.instructions}
        aria-label="Work instructions"
        onChange={(event) => onEdit({ instructions: event.target.value })}
        placeholder="What to do / what not to do in this project…"
        className="min-h-[260px] text-meta"
      />
      <SaveButton label="Save instructions" unsaved={unsaved} onSave={onSave} />
      <p className="text-note text-muted-foreground">
        Chat and Auto mode read this while the project is in use.
      </p>
    </div>
  );
}

export function PreferencesForm({
  row,
  draft,
  onEdit,
  unsaved,
  onSave,
}: FormProps & { row: ProjectWorkspace }) {
  const field = (
    key: "language" | "stack" | "format" | "modelHint",
    label: string,
    example: string,
  ) => (
    <label className="text-meta">
      {label}
      <Input
        value={draft[key]}
        placeholder={example}
        onChange={(event) => onEdit({ [key]: event.target.value })}
        className="mt-1 h-8"
      />
    </label>
  );
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-meta">
          Kind
          <select
            className={SELECT}
            value={row.kind}
            onChange={(event) => {
              const kind = event.target.value as ProjectKind;
              projectWorkspaces.save({ id: row.id, kind, runtime: defaultRuntimesFor(kind) });
              toast.success(`Saved as ${KIND_WORD[kind]}. The programs it needs are under Runs.`);
            }}
          >
            {PROJECT_KINDS.map((key) => (
              <option key={key} value={key}>
                {KIND_WORD[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="text-meta">
          Isolation engine
          <select
            className={SELECT}
            value={row.isolation ?? ""}
            onChange={(event) => {
              const value = event.target.value as (typeof PROJECT_ISOLATION_IDS)[number] | "";
              projectWorkspaces.save(
                value ? { id: row.id, isolation: value } : { id: row.id, clearIsolation: true },
              );
              toast.success("Saved.");
            }}
          >
            <option value="">none</option>
            {PROJECT_ISOLATION_IDS.map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
        </label>
        {field("language", "Language", "Hindi, English, TypeScript…")}
        {field("stack", "Stack", "React and Python")}
        {field("format", "Format", "Short tables, no long text")}
        {field("modelHint", "Model hint", "A name you prefer for this project")}
      </div>
      <SaveButton label="Save preferences" unsaved={unsaved} onSave={onSave} />
    </div>
  );
}
