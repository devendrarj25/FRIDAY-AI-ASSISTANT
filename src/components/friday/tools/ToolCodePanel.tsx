/**
 * The code of an open tool. A tool the owner added can be changed here: the text is written, tested in the sandbox and
 * only then live, and a version that fails leaves the previous one running while the text stays in the box. A shipped
 * toolkit is read-only. FRIDAY can also make a change the owner describes, or fix what failed.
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
import { ToolForgeProgress } from "./ToolForgeProgress";
import { SELECT_CLASS } from "./tool-args";
import { draftFromPack } from "./tool-authoring";
import { buildCustomPack, type CustomToolDraft, type ToolkitView } from "./tool-model";
import { saveTool } from "./tool-save";
import type { ToolLifecycle } from "./use-tool-lifecycle";

type Content = Extract<Awaited<ReturnType<typeof readToolPack>>, { ok: true }>;

/** What the Edit dialog opens with. */
export type EditRequest = {
  id: string;
  manifest: Record<string, unknown>;
  draft: CustomToolDraft;
  /** The tool's other files, so an edit writes them back with it. */
  files: { path: string; content: string }[];
};

const kb = (size: number) => (size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)} KB`);

export function ToolCodePanel({
  tool,
  supported,
  lifecycle,
  unsaved,
  onUnsaved,
  onEdit,
  refresh,
}: {
  tool: ToolkitView;
  supported: boolean;
  lifecycle: ToolLifecycle;
  /** Code typed and not saved yet; the page keeps it while other sections or tools are open. */
  unsaved: string | undefined;
  onUnsaved: (code: string | undefined) => void;
  onEdit: (request: EditRequest) => void;
  refresh: () => Promise<unknown>;
}) {
  const [content, setContent] = useState<Content | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [change, setChange] = useState("");

  const load = useCallback(async () => {
    const result = await readToolPack(tool.id);
    if (result.ok) {
      setContent(result);
      setError(null);
    } else setError(result.error || "The code could not be read.");
  }, [tool.id]);
  // A save, a roll back or an update gives the tool a new version or a new test result: the code is read again.
  useEffect(
    () => deferEffect(() => void load()),
    [load, tool.version, tool.verification?.at, tool.changedOnDisk],
  );

  if (error)
    return (
      <ErrorState title="The code could not be read" error={error} onRetry={() => void load()} />
    );
  if (!content) return <LoadingState label="Reading the code…" rows={6} />;

  const editable = content.editable && content.origin === "workspace";
  const main =
    content.language === "python"
      ? "main.py"
      : content.manifest?.["entry"] === "index.mjs"
        ? "index.mjs"
        : "index.cjs";
  const others = content.files.filter((f) => f.path !== main && typeof f.text === "string");
  const other = others.find((f) => f.path === file);
  const code = other ? (other.text ?? "") : (unsaved ?? content.code);
  const dirty = unsaved !== undefined && unsaved !== content.code;
  const broken =
    tool.state === "failed" || tool.changedOnDisk || Boolean(lifecycle.problemOf(tool.id));
  const forging = lifecycle.working(tool.id, "forge");

  // An edit writes the whole tool again: a file that cannot be carried as text would be lost, so it is said instead.
  const heavy = content.files.filter((f) => f.path !== main && typeof f.text !== "string");
  const files = others.map((f) => ({ path: f.path, content: f.text ?? "" }));
  const locked = heavy.length
    ? `${heavy.map((f) => f.path).join(", ")} cannot be edited as text. Change this tool in its folder, then press Test again.`
    : "";

  const draft = () => ({ ...draftFromPack(content), code: unsaved ?? content.code });
  const save = async () => {
    const built = buildCustomPack(draft(), { id: tool.id, manifest: content.manifest, files });
    if (!built.ok) {
      setProblem(built.error);
      return;
    }
    setSaving(true);
    setProblem("");
    try {
      const result = await saveTool(tool.id, built.pack, {
        replace: true,
        reason: "Edited on the Tools page",
      });
      if (result.ok) {
        onUnsaved(undefined);
        toast.success(
          `${tool.name}${result.version ? ` v${result.version}` : ""} passed its sandbox test and is live.`,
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

  /** The words stay in the box when the change did not go in. */
  const ask = async () => {
    if (!change.trim() || forging || dirty) return;
    if (await lifecycle.forgeChange(tool, change.trim())) setChange("");
  };

  return (
    <div className="space-y-3 text-meta">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill label={content.language === "python" ? "Python" : "JavaScript"} tone="muted" />
        {editable ? null : <StatusPill label="read-only: ships with FRIDAY" tone="muted" />}
        {dirty ? <StatusPill label="not saved yet" tone="warning" /> : null}
        {others.length ? (
          <select
            aria-label="File to show"
            value={other ? file : ""}
            onChange={(event) => setFile(event.target.value)}
            className={`${SELECT_CLASS} max-w-[16rem]`}
          >
            <option value="">{main}</option>
            {others.map((f) => (
              <option key={f.path} value={f.path}>
                {f.path} ({kb(f.size)})
              </option>
            ))}
          </select>
        ) : (
          <span className="font-mono text-note text-muted-foreground">{main}</span>
        )}
      </div>
      <Textarea
        value={code}
        readOnly={!editable || Boolean(other) || Boolean(locked)}
        disabled={saving || forging}
        onChange={(event) => onUnsaved(event.target.value)}
        aria-label={other ? `Text of ${file}` : `Code of ${tool.name}`}
        placeholder={
          tool.draft ? "This tool has no code yet. Write run(input) here, then Save and test." : ""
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
              disabled={!supported || saving || forging || Boolean(other) || !dirty}
              title="Writes the code, tests it in the sandbox, and keeps the old version if it fails"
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
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              disabled={saving || forging || Boolean(locked)}
              title="Change its name, actions, parameters, risk and code in one form"
              onClick={() =>
                onEdit({ id: tool.id, manifest: content.manifest, draft: draft(), files })
              }
            >
              <Pencil className="size-3.5" />
              Edit actions
            </Button>
          </>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={!supported || lifecycle.working(tool.id, "duplicate")}
          title={
            editable
              ? "A copy under a new name, tested on its own"
              : "A copy of your own that you can change"
          }
          onClick={() => lifecycle.duplicate(tool)}
        >
          {lifecycle.working(tool.id, "duplicate") ? (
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
              disabled={!supported || lifecycle.working(tool.id, "export")}
              title="A zip you can share or import again; your switches and test results are left out"
              onClick={() => lifecycle.exportZip(tool)}
            >
              {lifecycle.working(tool.id, "export") ? (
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
              disabled={!supported || lifecycle.working(tool.id, "folder")}
              onClick={() => lifecycle.openFolder(tool)}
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
              aria-label={`What FRIDAY should change in ${tool.name}`}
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
                onClick={() => lifecycle.forgeChange(tool)}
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
          <ToolForgeProgress toolId={tool.id} />
        </section>
      ) : null}
    </div>
  );
}
