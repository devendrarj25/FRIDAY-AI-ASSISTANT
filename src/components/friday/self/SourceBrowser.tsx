/** A read-only look at FRIDAY's own source: folders, a search over the files, and one file at a time. */
import { useState } from "react";
import { ArrowUp, Copy, FileCode, Folder, FolderOpen, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { ErrorState } from "@/components/friday/PageStates";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { EmptyState, HudPanel } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copyText } from "@/lib/friday/clipboard";
import {
  listSource,
  readSource,
  searchSource,
  sourceAccessAvailable,
  type SourceEntry,
  type SourceFailure,
  type SourceMatch,
} from "@/lib/friday/self/maintenance-bridge";

type View =
  | { kind: "folder"; path: string; entries: SourceEntry[] }
  | { kind: "file"; path: string; text: string }
  | { kind: "found"; query: string; matches: SourceMatch[]; truncated: boolean }
  | { kind: "failed"; error: string; again: () => void };

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** The answer, or its refusal as an error the panel shows. */
function need<T extends { ok: true }>(answer: T | SourceFailure): T {
  if (!answer.ok) throw new Error(answer.error);
  return answer as T;
}

export function SourceBrowser() {
  const available = sourceAccessAvailable();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View | null>(null);

  const run = async (work: () => Promise<View>, again: () => void) => {
    setBusy(true);
    try {
      setView(await work());
    } catch (failure) {
      setView({
        kind: "failed",
        error: failure instanceof Error ? failure.message : String(failure),
        again,
      });
    } finally {
      setBusy(false);
    }
  };
  const browse = (path: string): void =>
    void run(
      async () => ({ kind: "folder", ...need(await listSource(path)) }),
      () => browse(path),
    );
  const open = (path: string): void =>
    void run(
      async () => ({ kind: "file", path, text: need(await readSource(path)).text }),
      () => open(path),
    );
  const search = (): void => {
    const words = query.trim();
    if (!words) return;
    void run(
      async () => ({ kind: "found", ...need(await searchSource(words, { limit: 60 })) }),
      search,
    );
  };

  return (
    <HudPanel
      title="My own source"
      icon={FileCode}
      hint="read only"
      actions={
        <Button
          size="sm"
          variant="outline"
          className={SMALL_BUTTON}
          disabled={!available || busy}
          onClick={() => browse("")}
        >
          <FolderOpen className="size-3.5" /> Browse
        </Button>
      }
    >
      {!available ? (
        <EmptyState
          icon={FileCode}
          title="Her source is read in the desktop app"
          hint="The browser preview has no file access."
        />
      ) : (
        <div className="space-y-3">
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              search();
            }}
          >
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search words in the files…"
              aria-label="Search her own source"
              className="h-8 font-mono text-xs"
            />
            <Button
              size="sm"
              type="submit"
              variant="outline"
              disabled={!query.trim() || busy}
              title={!query.trim() ? "Type what to look for first" : undefined}
            >
              {busy ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Search className="size-3.5" />
              )}
              Search
            </Button>
          </form>
          {view && view.kind !== "failed" && view.kind !== "found" ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                disabled={!view.path || busy}
                onClick={() => browse(parentOf(view.path))}
              >
                <ArrowUp className="size-3.5" /> Up
              </Button>
              <span className="min-w-0 break-all font-mono text-muted-foreground">
                {view.path || "FRIDAY's own folder"}
              </span>
              {view.kind === "file" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className={`ml-auto ${SMALL_BUTTON}`}
                  onClick={async () =>
                    (await copyText(view.text))
                      ? toast.success("File copied")
                      : toast.error("Copying was blocked")
                  }
                >
                  <Copy className="size-3.5" /> Copy
                </Button>
              ) : null}
            </div>
          ) : null}
          {!view ? (
            <p className="text-xs text-muted-foreground">
              Browse opens the top folder; a file opens to read. Nothing is changed here.
            </p>
          ) : view.kind === "failed" ? (
            <ErrorState title="That could not be read" error={view.error} onRetry={view.again} />
          ) : view.kind === "file" ? (
            <pre className="max-h-[50vh] overflow-auto rounded-ctl bg-background p-3 text-data leading-relaxed">
              {view.text}
            </pre>
          ) : view.kind === "folder" ? (
            <ul className="flex max-h-60 flex-wrap gap-1 overflow-y-auto text-meta-sm">
              {view.entries.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    disabled={busy || (entry.kind === "file" && !entry.readable)}
                    title={
                      entry.kind === "file" && !entry.readable ? "Not a text file" : entry.path
                    }
                    onClick={() => (entry.kind === "dir" ? browse : open)(entry.path)}
                    className="inline-flex items-center gap-1 rounded-ctl border border-primary/25 px-1.5 hover:border-primary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
                  >
                    {entry.kind === "dir" ? (
                      <Folder className="size-3 text-primary" aria-hidden="true" />
                    ) : (
                      <FileCode className="size-3 text-muted-foreground" aria-hidden="true" />
                    )}
                    {entry.name}
                  </button>
                </li>
              ))}
              {view.entries.length ? null : (
                <li className="text-muted-foreground">This folder is empty.</li>
              )}
            </ul>
          ) : view.matches.length ? (
            <ul className="max-h-[50vh] space-y-1 overflow-y-auto text-xs">
              {view.matches.map((match) => (
                <li key={`${match.path}:${match.line}`}>
                  <button
                    type="button"
                    className="w-full truncate rounded-ctl px-1 text-left font-mono hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    title={match.text}
                    onClick={() => open(match.path)}
                  >
                    <span className="text-primary">
                      {match.path}:{match.line}
                    </span>{" "}
                    <span className="text-muted-foreground">{match.text.trim()}</span>
                  </button>
                </li>
              ))}
              {view.truncated ? (
                <li className="text-muted-foreground">
                  More files match: use a longer or rarer word.
                </li>
              ) : null}
            </ul>
          ) : (
            <EmptyState icon={Search} title={`No file says “${view.query}”`} />
          )}
        </div>
      )}
    </HudPanel>
  );
}
