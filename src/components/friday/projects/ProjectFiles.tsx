/** The files in a project's folder. A text file is shown as it is written; nothing is started from here. */
import { useCallback, useEffect, useState } from "react";
import { FileText, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { copyText } from "@/lib/friday/clipboard";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  isProjectTextPreview,
  projectWorkspaces,
  type ProjectWorkspace,
} from "@/lib/friday/project-workspace-engine";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { Projects } from "./use-projects";

type Shown = { name: string; content: string; error?: string };
const STEP = 60;

export function ProjectFiles({ row, projects }: { row: ProjectWorkspace; projects: Projects }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [most, setMost] = useState(STEP);
  const [shown, setShown] = useState<Shown | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setFiles(await projectWorkspaces.listFiles(row.id));
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [row.id]);
  // Again after FRIDAY wrote something here.
  useEffect(() => deferEffect(load), [load, row.activity.updatedAt]);

  const preview = async (file: string) => {
    if (!isProjectTextPreview(file)) {
      setShown({
        name: file,
        content: "",
        error: "This is not a text file. Open its folder to see it in its own program.",
      });
      return;
    }
    const result = await projectWorkspaces.readFile(row.id, file).catch((failure: unknown) => ({
      ok: false,
      error: String((failure as Error)?.message ?? failure),
    }));
    setShown({
      name: file,
      content: ("content" in result && result.content) || "",
      ...(result.ok ? {} : { error: result.error || "Could not read that file." }),
    });
  };
  const list = (files?.length ? files : row.activity.lastFiles).filter((file) =>
    file.toLowerCase().includes(text.trim().toLowerCase()),
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label="Search the files of this project"
          placeholder="Search files"
          className="h-8 min-w-[12rem] flex-1 text-meta"
        />
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void load()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          Refresh listing
        </Button>
        <Button size="sm" variant="outline" onClick={() => void projects.reveal(row)}>
          Open its folder
        </Button>
      </div>
      {error ? (
        <ErrorState
          title="The files could not be listed"
          error={error}
          onRetry={() => void load()}
        />
      ) : files === null ? (
        <LoadingState label="Reading the folder…" />
      ) : list.length ? (
        <>
          <ul className="grid gap-1 text-meta sm:grid-cols-2">
            {list.slice(0, most).map((file) => (
              <li key={file} className="min-w-0">
                <button
                  type="button"
                  title={file}
                  aria-pressed={shown?.name === file}
                  className={`block w-full truncate rounded-ctl border px-2 py-1 text-left font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${shown?.name === file ? "border-primary/50 bg-primary/15 text-primary" : "border-border hover:border-primary/30"}`}
                  onClick={() => void preview(file)}
                >
                  {file}
                </button>
              </li>
            ))}
          </ul>
          {list.length > most ? (
            <Button size="sm" variant="outline" onClick={() => setMost((was) => was + STEP)}>
              Show {Math.min(STEP, list.length - most)} more of {list.length}
            </Button>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={FileText}
          title={text ? "No file matches" : "The folder has no files yet"}
          hint={
            text
              ? "Clear the search to see all of them."
              : "Ask FRIDAY under Chat to create one here."
          }
        />
      )}
      {shown ? (
        <section className="space-y-2" aria-label={`Preview of ${shown.name}`}>
          <header className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
            <span className="min-w-0 flex-1 truncate font-mono">{shown.name}</span>
            {shown.content ? (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                onClick={() =>
                  void copyText(shown.content).then((ok) =>
                    ok ? toast.success("Copied.") : toast.error("Not copied."),
                  )
                }
              >
                Copy
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              onClick={() => setShown(null)}
            >
              Close
            </Button>
          </header>
          {shown.error ? <p className="text-meta text-warning">{shown.error}</p> : null}
          {shown.content ? (
            <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-border bg-background p-3 text-note-sm">
              {shown.content.slice(0, 60_000)}
              {shown.content.length > 60_000 ? "\n…the rest is in the file itself" : ""}
            </pre>
          ) : !shown.error ? (
            <p className="text-meta text-muted-foreground">The file is empty.</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
