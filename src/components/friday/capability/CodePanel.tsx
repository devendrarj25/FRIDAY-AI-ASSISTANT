/**
 * What an open item is made of. One the owner added can be changed here: the text is written, tested in the sandbox and
 * only then live, and a version that fails leaves the previous one running while the text stays in the box. A shipped
 * item is read-only. FRIDAY can also make a change the owner describes, or fix what failed.
 */
import { useCallback, useEffect, useState } from "react";
import {
  Copy,
  FileArchive,
  FolderOpen,
  Loader2,
  Pencil,
  RotateCcw,
  Save,
  Sparkles,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { readToolPack } from "@/lib/friday/brain/tool-forge";
import { deferEffect } from "@/lib/friday/defer-effect";
import { ForgeProgress } from "./ForgeProgress";
import { SELECT_CLASS } from "../tools/tool-args";
import { draftFromPack } from "../tools/tool-authoring";
import type { CustomToolDraft } from "../tools/tool-model";
import type { CapabilityKind, CapabilityView } from "./capability-model";
import { editableFiles, editedPack, heavyFiles, type Edits } from "./pack-edit";
import { savePack } from "./save-pack";
import type { Lifecycle } from "./use-lifecycle";
import { useWords } from "./words";

type Content = Extract<Awaited<ReturnType<typeof readToolPack>>, { ok: true }>;

/** What the Edit dialog opens with. */
export type EditRequest = {
  id: string;
  manifest: Record<string, unknown>;
  draft: CustomToolDraft;
  /** Its other files, so an edit writes them back with it. */
  files: { path: string; content: string }[];
};

const kb = (size: number) => (size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)} KB`);

export function CodePanel({
  row,
  kind,
  supported,
  lifecycle,
  unsaved = {},
  onUnsaved,
  onEdit,
  refresh,
}: {
  row: CapabilityView;
  kind: CapabilityKind;
  supported: boolean;
  lifecycle: Lifecycle;
  /** Text typed and not saved yet, by file; the page keeps it while other sections or items are open. */
  unsaved: Edits | undefined;
  onUnsaved: (edits: Edits | undefined) => void;
  /** Opens the kind's own form with this item in it, when it has one. */
  onEdit?: ((request: EditRequest) => void) | undefined;
  refresh: () => Promise<unknown>;
}) {
  const words = useWords();
  const [content, setContent] = useState<Content | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [change, setChange] = useState("");

  const load = useCallback(async () => {
    const result = await readToolPack(row.id);
    if (result.ok) {
      setContent(result);
      setError(null);
    } else setError(result.error || "The code could not be read.");
  }, [row.id]);
  // A save, a roll back or an update gives it a new version or a new test result: the code is read again.
  useEffect(
    () => deferEffect(() => void load()),
    [load, row.version, row.verification?.at, row.changedOnDisk],
  );

  if (error)
    return (
      <ErrorState title="The code could not be read" error={error} onRetry={() => void load()} />
    );
  if (!content) return <LoadingState label="Reading the code…" rows={6} />;

  const editable = content.editable && content.origin === "workspace";
  const texts = editableFiles(content, kind);
  const file = texts.find((f) => f.key === picked) ?? texts[0]!;
  const edits = Object.fromEntries(
    Object.entries(unsaved).filter(([key, text]) =>
      texts.some((f) => f.key === key && f.text !== text),
    ),
  );
  const dirty = Object.keys(edits).length > 0;
  const broken =
    row.state === "failed" || row.changedOnDisk || Boolean(lifecycle.problemOf(row.id));
  const forging = lifecycle.working(row.id, "forge");

  // An edit writes the whole item again: a file that cannot be carried as text would be lost, so it is said instead.
  const heavy = heavyFiles(content);
  const locked = heavy.length
    ? `${heavy.join(", ")} cannot be edited as text. Change this ${words.one} in its folder, then press Test again.`
    : "";

  const save = async () => {
    const built = editedPack(row.id, kind, content, edits);
    if (!built.ok) {
      setProblem(built.error);
      return;
    }
    setSaving(true);
    setProblem("");
    try {
      const result = await savePack(row.id, built.pack, {
        replace: true,
        reason: `Edited on the ${words.Many} page`,
      });
      if (result.ok) {
        onUnsaved(undefined);
        toast.success(
          `${row.name}${result.version ? ` v${result.version}` : ""} passed its sandbox test and is live.`,
        );
      } else
        setProblem(
          `${result.error}\n${
            result.exists || !result.written
              ? result.restored
                ? "The version you had is live again, and your text is still here."
                : "Nothing was saved. Your text is still here."
              : "It is saved but stays off. Fix it here and save again."
          }`,
        );
      await refresh();
    } finally {
      setSaving(false);
    }
  };

  /** Text that is the saved one again is no longer an edit. */
  const type = (text: string) => {
    const { [file.key]: _old, ...rest } = edits;
    const next = text === file.text ? rest : { ...rest, [file.key]: text };
    onUnsaved(Object.keys(next).length ? next : undefined);
  };

  /** The words stay in the box when the change did not go in. */
  const ask = async () => {
    if (!change.trim() || forging || dirty) return;
    if (await lifecycle.forgeChange(row, change.trim())) setChange("");
  };

  return (
    <div className="space-y-3 text-meta">
      <div className="flex flex-wrap items-center gap-2">
        {content.code ? (
          <StatusPill
            label={content.language === "python" ? "Python" : "JavaScript"}
            tone="muted"
          />
        ) : null}
        {editable ? null : <StatusPill label="read-only: ships with FRIDAY" tone="muted" />}
        {dirty ? <StatusPill label="not saved yet" tone="warning" /> : null}
        {texts.length > 1 ? (
          <select
            aria-label="File to show"
            value={file.key}
            onChange={(event) => setPicked(event.target.value)}
            className={`${SELECT_CLASS} max-w-[16rem]`}
          >
            {texts.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label} ({kb(f.size)}
                {edits[f.key] === undefined ? "" : ", not saved"})
              </option>
            ))}
          </select>
        ) : (
          <span className="font-mono text-note text-muted-foreground">{file.label}</span>
        )}
      </div>
      <Textarea
        value={edits[file.key] ?? file.text}
        readOnly={!editable || Boolean(locked)}
        disabled={saving || forging}
        onChange={(event) => type(event.target.value)}
        aria-label={file === texts[0] ? `Code of ${row.name}` : `Text of ${file.label}`}
        placeholder={
          row.draft && content.code === "" && file === texts[0]
            ? `This ${words.one} has no code yet. Write run(input) here, then Save and test.`
            : ""
        }
        spellCheck={false}
        className="h-[min(50vh,26rem)] resize-y whitespace-pre font-mono text-xs leading-relaxed"
      />
      {editable && locked ? <p className="text-note text-warning">{locked}</p> : null}
      {problem ? (
        <p role="alert" className="whitespace-pre-wrap break-words text-destructive">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {editable ? (
          <>
            <Button
              size="sm"
              className="h-8"
              disabled={!supported || saving || forging || !dirty}
              title="Writes it, tests it in the sandbox, and keeps the old version if it fails"
              onClick={() => save()}
            >
              {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-3.5" />}
              Save and test
            </Button>
            {dirty ? (
              <Button
                size="sm"
                variant="ghost"
                className="h-8"
                disabled={saving}
                onClick={() => {
                  onUnsaved(undefined);
                  setProblem("");
                }}
              >
                <RotateCcw className="size-3.5" />
                Discard changes
              </Button>
            ) : null}
            {onEdit ? (
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                disabled={saving || forging || Boolean(locked)}
                title="Change its name, actions, parameters, risk and code in one form"
                onClick={() =>
                  onEdit({
                    id: row.id,
                    manifest: content.manifest,
                    draft: {
                      ...draftFromPack(content),
                      code: edits[texts[0]!.key] ?? content.code,
                    },
                    files: texts
                      .slice(1)
                      .map((f) => ({ path: f.key, content: edits[f.key] ?? f.text })),
                  })
                }
              >
                <Pencil className="size-3.5" />
                Edit actions
              </Button>
            ) : null}
          </>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={!supported || lifecycle.working(row.id, "duplicate")}
          title={
            editable
              ? "A copy under a new name, tested on its own"
              : "A copy of your own that you can change"
          }
          onClick={() => lifecycle.duplicate(row)}
        >
          {lifecycle.working(row.id, "duplicate") ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Copy className="size-3.5" />
          )}
          Duplicate
        </Button>
        {editable ? (
          <>
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              disabled={!supported || lifecycle.working(row.id, "export")}
              title="A zip you can share or import again; your switches and test results are left out"
              onClick={() => lifecycle.exportZip(row)}
            >
              {lifecycle.working(row.id, "export") ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <FileArchive className="size-3.5" />
              )}
              Export as zip
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              disabled={!supported || lifecycle.working(row.id, "folder")}
              onClick={() => lifecycle.openFolder(row)}
            >
              <FolderOpen className="size-3.5" />
              Open folder
            </Button>
          </>
        ) : null}
      </div>
      {editable ? (
        <section className="space-y-2 rounded-ctl border border-primary/15 p-3">
          <h3 className="label-xs text-primary">Edit with FRIDAY</h3>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={change}
              onChange={(event) => setChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void ask();
              }}
              placeholder="Say what should change, e.g. also accept a list of words"
              aria-label={`What FRIDAY should change in ${row.name}`}
              className="h-8 min-w-[14rem] flex-1 text-xs"
              disabled={!supported || forging}
            />
            <Button
              size="sm"
              className="h-8"
              disabled={!supported || forging || dirty || !change.trim()}
              title={dirty ? "Save or discard your own changes first" : undefined}
              onClick={() => ask()}
            >
              {forging ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              Change it
            </Button>
            {broken ? (
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                disabled={!supported || forging || dirty}
                title="FRIDAY reads the code and the last error, writes a fix and tests it"
                onClick={() => lifecycle.forgeChange(row)}
              >
                <Wrench className="size-3.5" />
                Fix with FRIDAY
              </Button>
            ) : null}
          </div>
          <p className="text-note text-muted-foreground">
            FRIDAY writes the change and tests it, then waits for your approval. The version you
            have stays in Versions.
          </p>
          <ForgeProgress kind={kind} id={row.id} />
        </section>
      ) : null}
    </div>
  );
}
