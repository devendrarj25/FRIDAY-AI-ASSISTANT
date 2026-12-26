/** The sandbox projects: make one, pick one, and work in it (files, commands, its log, what it would change). */
import { useEffect, useState } from "react";
import {
  FilePlus2,
  FolderInput,
  FolderOpen,
  GitCompare,
  Loader2,
  Play,
  RefreshCw,
  ScrollText,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  EmptyState,
  HudPanel,
  LoadingState,
  SectionTabs,
  StatusPill,
} from "@/components/friday/ui";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { SANDBOX_TEMPLATES, readFile, writeFile } from "@/lib/friday/sandbox-lab";
import { cn } from "@/lib/utils";
import { FileWorkbench } from "../files/FileWorkbench";
import { useFileEditor } from "../files/use-file-editor";
import { SELECT_CLASS } from "../tools/tool-args";
import { relativeTime } from "../tools/tool-model";
import { ProjectChanges } from "./ProjectChanges";
import { ProjectRun } from "./ProjectRun";
import { draftsOf, type Sandbox } from "./use-sandbox";

const templateName = (id: string) => SANDBOX_TEMPLATES.find((row) => row.id === id)?.label ?? id;

function NewProject({ sandbox }: { sandbox: Sandbox }) {
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<string>("node");
  const busy = sandbox.busy("create");
  return (
    <form
      className="flex flex-wrap items-center gap-2 rounded-surface border border-primary/20 bg-card p-2"
      onSubmit={(event) => {
        event.preventDefault();
        void sandbox.create(name, template).then((made) => made && setName(""));
      }}
    >
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        aria-label="Name of the new project"
        placeholder="New sandbox project name"
        className="h-8 min-w-[12rem] flex-1 text-xs"
      />
      <select
        aria-label="Template"
        value={template}
        onChange={(event) => setTemplate(event.target.value)}
        className={SELECT_CLASS}
      >
        {SANDBOX_TEMPLATES.map((row) => (
          <option key={row.id} value={row.id}>
            {row.label}
          </option>
        ))}
      </select>
      <Button
        size="sm"
        type="submit"
        disabled={busy || !name.trim()}
        title={name.trim() ? undefined : "Give it a name first"}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <FilePlus2 className="size-3.5" />}
        Create
      </Button>
    </form>
  );
}

function ProjectFiles({ sandbox }: { sandbox: Sandbox }) {
  const id = sandbox.project!.id;
  const editor = useFileEditor(
    draftsOf(id),
    { read: (path) => readFile(id, path), write: (path, text) => writeFile(id, path, text) },
    () => void sandbox.readFiles(),
  );
  return (
    <FileWorkbench
      files={sandbox.files}
      editor={editor}
      empty={
        sandbox.filesError
          ? `The files could not be read: ${sandbox.filesError}`
          : "No files yet. Make one, or copy a folder in."
      }
      placeholder="Open a file to edit it inside the sandbox."
      tools={
        <>
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            aria-label="New file"
            title="New file"
            onClick={() => sandbox.newFile().then((path) => (path ? editor.open(path) : undefined))}
          >
            <FilePlus2 className="size-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            disabled={sandbox.busy("import")}
            aria-label="Import folder"
            title="Copy a folder of this PC into the project"
            onClick={() => sandbox.importFolder().then(() => editor.reload())}
          >
            {sandbox.busy("import") ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FolderInput className="size-3.5" />
            )}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            aria-label="Read the files again"
            title="Read the files again"
            disabled={sandbox.busy("files")}
            onClick={() => sandbox.readFiles().then(() => editor.reload())}
          >
            <RefreshCw className={cn("size-3.5", sandbox.busy("files") && "animate-spin")} />
          </Button>
        </>
      }
      rowAction={(path) => (
        <button
          type="button"
          aria-label={`Delete ${path}`}
          title="Delete file"
          className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() =>
            void sandbox.deleteFile(path).then((gone) => (gone ? editor.forget(path) : undefined))
          }
        >
          <Trash2 className="size-3 text-destructive" />
        </button>
      )}
    />
  );
}

function ProjectLog({ sandbox }: { sandbox: Sandbox }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Every command and edit of this project, kept across restarts.
        </p>
        <Button
          size="sm"
          variant="ghost"
          disabled={sandbox.busy("log")}
          onClick={() => sandbox.reloadLog()}
        >
          <RefreshCw className={cn("size-3.5", sandbox.busy("log") && "animate-spin")} /> Reload
        </Button>
      </div>
      <pre
        tabIndex={0}
        aria-label="Project log"
        className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 text-data text-muted-foreground"
      >
        {sandbox.log || "No sandbox log yet."}
      </pre>
    </div>
  );
}

const TABS = [
  { key: "files", label: "Files", icon: FolderOpen },
  { key: "run", label: "Run", icon: Play },
  { key: "changes", label: "Proposed changes", icon: GitCompare },
  { key: "log", label: "Logs", icon: ScrollText },
];

export function ProjectsSection({
  sandbox,
  open,
}: {
  sandbox: Sandbox;
  open: (projectId: string) => void;
}) {
  const [tab, setTab] = useState("files");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((at) => setNow((was) => (at - was >= 30_000 ? at : was))), []);
  const { projects, project, summary } = sandbox;
  return (
    <>
      <NewProject sandbox={sandbox} />
      {summary === null ? (
        <LoadingState label="Reading the sandbox projects…" />
      ) : !projects.length || !project ? (
        <EmptyState
          icon={FilePlus2}
          title="No sandbox project yet"
          hint="Name one above, choose what it starts with and press Create. Its commands run apart from FRIDAY and from your files."
        />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
          <HudPanel title="Sandbox projects" hint={`${projects.length}`} bodyClassName="p-2">
            <ul className="max-h-[28rem] space-y-1 overflow-auto">
              {projects.map((row) => (
                <li
                  key={row.id}
                  className={cn(
                    "flex items-center gap-1 rounded-ctl border px-2 py-1.5",
                    row.id === project.id ? "border-primary/50 bg-primary/5" : "border-transparent",
                  )}
                >
                  <button
                    type="button"
                    aria-current={row.id === project.id ? "true" : undefined}
                    className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    title={row.dir}
                    onClick={() => open(row.id)}
                  >
                    <span className="flex items-center gap-1.5 truncate text-xs text-foreground">
                      {sandbox.running[row.id] ? (
                        <Loader2 className="size-3 shrink-0 animate-spin text-primary" />
                      ) : null}
                      <span className="truncate">{row.name}</span>
                    </span>
                    <span className="block truncate text-meta-sm text-muted-foreground">
                      {templateName(row.template)} · {relativeTime(row.updatedAt, now)}
                    </span>
                  </button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="px-1.5"
                    disabled={sandbox.busy(`remove:${row.id}`)}
                    aria-label={`Delete ${row.name}`}
                    title="Delete the project"
                    onClick={() => sandbox.remove(row)}
                  >
                    <Trash2 className="size-3.5 text-destructive" />
                  </Button>
                </li>
              ))}
            </ul>
          </HudPanel>
          <HudPanel
            title={project.name}
            actions={
              <>
                <StatusPill label={`isolation: ${project.engine ?? "auto"}`} tone="muted" />
                <Button size="sm" variant="ghost" onClick={() => sandbox.reveal(project.dir)}>
                  <FolderOpen className="size-3.5" /> Open folder
                </Button>
              </>
            }
          >
            <SectionTabs
              label={`Parts of ${project.name}`}
              idPrefix="sandbox-project"
              tabs={TABS.map((row) => ({
                ...row,
                ...(row.key === "run" && sandbox.runId ? { dot: "A command is running" } : {}),
              }))}
              value={tab}
              onChange={setTab}
            />
            <div
              role="tabpanel"
              id="sandbox-project-panel"
              aria-labelledby={`sandbox-project-tab-${tab}`}
              className="pt-3"
            >
              {!project.exists ? (
                <p role="alert" className="mb-3 text-xs text-warning">
                  The folder of this project is gone from the PC ({project.dir}). Delete the project
                  here, or put the folder back.
                </p>
              ) : null}
              {tab === "files" ? (
                <ProjectFiles sandbox={sandbox} />
              ) : tab === "run" ? (
                <ProjectRun sandbox={sandbox} />
              ) : tab === "changes" ? (
                <ProjectChanges sandbox={sandbox} />
              ) : (
                <ProjectLog sandbox={sandbox} />
              )}
            </div>
          </HudPanel>
        </div>
      )}
    </>
  );
}
