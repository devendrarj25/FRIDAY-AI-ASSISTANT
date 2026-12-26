/** Templates & import: whole workflows to add to n8n, and files of the owner's, for n8n or as a workflow of FRIDAY. */
import { Suspense, lazy, useRef, useState } from "react";
import { FileJson, FolderUp, LayoutTemplate, Loader2, Plus, Upload, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Github } from "@/components/friday/icons/github";
import { EmptyState, HudPanel } from "@/components/friday/ui";
import { formatBytes } from "@/lib/friday/import-engine";
import { N8N_TEMPLATES } from "@/lib/friday/n8n";
import {
  forgetOldN8nRows,
  readGithubFiles,
  readPickedFiles,
  type N8nFile,
  type OldN8nRow,
} from "@/lib/friday/n8n-page";
import { useImports } from "@/lib/friday/use-imports";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { N8nState } from "./use-n8n";

// The general importer is a large module of its own, as on every other page.
const ImportBar = lazy(() =>
  import("@/components/friday/ImportBar").then((m) => ({ default: m.ImportBar })),
);

function Uses({
  n8n,
  id,
  workflow,
  name,
}: {
  n8n: N8nState;
  id: string;
  workflow: unknown;
  name: string;
}) {
  const spin = (what: string, Icon: typeof Plus) =>
    n8n.busy === `${what}:${id}` ? (
      <Loader2 className="size-3 animate-spin" />
    ) : (
      <Icon className="size-3" />
    );
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Button
        size="sm"
        variant="outline"
        className={SMALL_BUTTON}
        disabled={!n8n.connected || n8n.busy !== null}
        title={n8n.connected ? "It is added switched off" : "Connect n8n first"}
        aria-label={`Add ${name} to n8n`}
        onClick={() => n8n.addToN8n(id, workflow)}
      >
        {spin("add", Plus)}
        Add to n8n
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className={SMALL_BUTTON}
        disabled={!n8n.supported || n8n.busy !== null}
        title="Its parts become steps of FRIDAY, opened in the Builder. n8n is not needed for it"
        aria-label={`Make ${name} a workflow of FRIDAY`}
        onClick={() => n8n.makeFridays(id, workflow)}
      >
        {spin("make", Workflow)}
        Make it FRIDAY's
      </Button>
    </span>
  );
}

export function TemplatesPanel({
  n8n,
  files,
  onFiles,
  old,
  onForgetOld,
}: {
  n8n: N8nState;
  /** Files read since the page opened; they stay while the owner looks at another section. */
  files: readonly N8nFile[];
  onFiles: (files: N8nFile[]) => void;
  old: readonly OldN8nRow[];
  onForgetOld: () => void;
}) {
  const { items } = useImports();
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const [repo, setRepo] = useState("");
  const [reading, setReading] = useState(false);
  const sources = items.filter((item) => /^n8n/i.test(item.target));

  const read = async (from: () => Promise<N8nFile[]>) => {
    setReading(true);
    try {
      const found = await from();
      if (!found.length) {
        toast.error("No n8n workflow was found in there.");
        return false;
      }
      const seen = new Set(found.map((file) => file.key));
      onFiles([...found, ...files.filter((file) => !seen.has(file.key))]);
      toast.success(
        `${found.length} workflow${found.length === 1 ? "" : "s"} read. Nothing was added yet.`,
      );
      return true;
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "It could not be read.");
      return false;
    } finally {
      setReading(false);
    }
  };
  const picked = (list: FileList | null, box: HTMLInputElement | null) => {
    const chosen = Array.from(list ?? []);
    // The same file may be picked again.
    if (box) box.value = "";
    if (chosen.length) void read(() => readPickedFiles(chosen));
  };
  const github = async () => {
    if (await read(() => readGithubFiles(repo))) setRepo("");
  };

  return (
    <>
      <HudPanel title="Templates" icon={LayoutTemplate} hint="whole workflows, ready to add">
        <ul className="grid gap-2 md:grid-cols-2">
          {N8N_TEMPLATES.map((template) => (
            <li
              key={template.id}
              className="flex flex-col gap-2 rounded-ctl border border-primary/25 bg-surface px-3 py-2"
            >
              <span>
                <span className="block text-meta font-medium text-foreground">{template.name}</span>
                <span className="block text-note text-muted-foreground">{template.note}</span>
              </span>
              <Uses n8n={n8n} id={template.id} workflow={template.workflow} name={template.name} />
            </li>
          ))}
        </ul>
      </HudPanel>
      <HudPanel title="Your own files" icon={FileJson} hint="what n8n's Download gives you">
        <div className="space-y-3">
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept=".json"
            aria-label="n8n workflow files"
            onChange={(event) => picked(event.target.files, event.target)}
          />
          <input
            ref={dirRef}
            type="file"
            multiple
            hidden
            aria-label="Folder with n8n workflows"
            // webkitdirectory is typed by @types/react; the legacy directory attribute is not
            webkitdirectory=""
            {...{ directory: "" }}
            onChange={(event) => picked(event.target.files, event.target)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={reading}
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="size-4" />
              Files
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={reading}
              onClick={() => dirRef.current?.click()}
            >
              <FolderUp className="size-4" />
              Folder
            </Button>
            <Input
              value={repo}
              disabled={reading}
              placeholder="owner/repo on GitHub"
              aria-label="GitHub repository with workflows"
              className="h-8 w-64 max-w-full text-xs"
              onChange={(event) => setRepo(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && repo.trim()) void github();
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={reading || !repo.trim()}
              title={!repo.trim() ? "Type a repository first" : undefined}
              onClick={() => github()}
            >
              {reading ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Github className="size-4" />
              )}
              Read repository
            </Button>
          </div>
          {files.length ? (
            <ul className="divide-y divide-border/60" aria-label="Workflows read from files">
              {files.map((file) => (
                <li key={file.key} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="min-w-0 flex-1 basis-60">
                    <span className="block break-words text-meta text-foreground">{file.name}</span>
                    <span className="block truncate text-note text-muted-foreground">
                      {file.nodes} parts · {file.from}
                    </span>
                  </span>
                  <Uses n8n={n8n} id={file.key} workflow={file.workflow} name={file.name} />
                  <Button
                    size="sm"
                    variant="ghost"
                    className={SMALL_BUTTON}
                    aria-label={`Take ${file.name} off this list`}
                    onClick={() => onFiles(files.filter((row) => row.key !== file.key))}
                  >
                    Dismiss
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={FileJson}
              title="No file read yet"
              hint="A file is only looked at. You then add it to n8n, or make it a workflow of FRIDAY that needs no n8n."
            />
          )}
          {old.length ? (
            <div className="space-y-1 rounded-ctl border border-border/60 p-2">
              <p className="text-meta text-foreground">
                Imported here before: {old.map((row) => row.name).join(", ")}
              </p>
              <p className="text-note text-muted-foreground">
                Only their names were kept then. Read the files again to use them.
              </p>
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                onClick={() => {
                  forgetOldN8nRows();
                  onForgetOld();
                }}
              >
                Forget these names
              </Button>
            </div>
          ) : null}
        </div>
      </HudPanel>
      <Suspense fallback={null}>
        <ImportBar target="n8n" />
      </Suspense>
      {sources.length ? (
        <HudPanel title="Imported sources" hint={`${sources.length} tracked`}>
          <ul className="divide-y divide-border/60">
            {sources.map((item) => (
              <li key={item.id} className="py-1.5">
                <p className="truncate text-meta text-foreground">{item.name}</p>
                <p className="truncate text-note text-muted-foreground">
                  {item.origin} · {item.fileCount} files · {formatBytes(item.bytes)}
                </p>
              </li>
            ))}
          </ul>
        </HudPanel>
      ) : null}
    </>
  );
}
