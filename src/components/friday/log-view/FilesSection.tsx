/** The log files on disk: the list with size and age, and the end of the open one with a search in it. */
import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, FileText, FolderOpen, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorState } from "@/components/friday/PageStates";
import { EmptyState, HudPanel } from "@/components/friday/ui";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { formatBytes } from "@/lib/friday/attachments";
import { telemetryReadFile } from "@/lib/friday/desktop";
import { deferEffect } from "@/lib/friday/defer-effect";
import { cn } from "@/lib/utils";
import type { LogsState } from "./use-logs";

/** The end of a file is what is read: this much of it. */
const TAIL_BYTES = 80_000;

type Opened = { rel: string; text: string; error: string };

export function FilesSection({
  logs,
  rel,
  now,
  onOpen,
  onCopy,
  onFolder,
}: {
  logs: LogsState;
  /** The open file, from the address. */
  rel: string | undefined;
  now: number;
  onOpen: (rel: string) => void;
  onCopy: (text: string, what: string) => void;
  onFolder: () => void;
}) {
  const { files, folder, filesError, busy, reload } = logs;
  const [name, setName] = useState("");
  const [find, setFind] = useState("");
  const [read, setRead] = useState<Opened | null>(null);
  const [turn, setTurn] = useState(0);
  const view = useRef<HTMLPreElement>(null);
  const shown = files.filter((file) => file.rel.toLowerCase().includes(name.trim().toLowerCase()));
  const open = files.find((file) => file.rel === rel);
  const loading = Boolean(rel) && read?.rel !== rel;

  useEffect(() => {
    if (!rel) return;
    let live = true;
    const stop = deferEffect(() => {
      void telemetryReadFile(rel)
        .then((result) => {
          if (!live) return;
          setRead({
            rel,
            text: result.ok ? (result.text ?? "") : "",
            error: result.ok ? "" : (result.error ?? "That file could not be read."),
          });
        })
        .catch((failure: unknown) => {
          if (live)
            setRead({
              rel,
              text: "",
              error: failure instanceof Error ? failure.message : "That file could not be read.",
            });
        });
    });
    return () => {
      live = false;
      stop();
    };
  }, [rel, turn]);

  const wanted = find.trim().toLowerCase();
  const text = useMemo(() => {
    if (!read || !wanted) return read?.text ?? "";
    return read.text
      .split(/\r?\n/)
      .filter((line) => line.toLowerCase().includes(wanted))
      .join("\n");
  }, [read, wanted]);
  // The newest lines are at the end of a log file.
  useEffect(() => {
    const el = view.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text]);

  if (filesError)
    return (
      <ErrorState
        title="The log folder could not be read"
        error={filesError}
        onRetry={() => void reload()}
      />
    );
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <HudPanel
        title="Files"
        icon={FolderOpen}
        hint={`${files.length} ${files.length === 1 ? "file" : "files"}`}
        actions={
          <Button size="sm" variant="ghost" onClick={onFolder} title={folder}>
            <FolderOpen className="size-3.5" /> Open folder
          </Button>
        }
      >
        {files.length ? (
          <>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Search files by name…"
              aria-label="Search log files"
              className="mb-2 h-8 font-mono text-xs"
            />
            <ul
              aria-label="Log files, newest first"
              className="max-h-[max(14rem,calc(100vh-29rem))] space-y-1 overflow-auto"
            >
              {shown.map((file) => (
                <li key={file.rel}>
                  <button
                    type="button"
                    aria-pressed={rel === file.rel}
                    title={file.rel}
                    onClick={() => onOpen(file.rel)}
                    className={cn(
                      "flex w-full items-baseline justify-between gap-2 rounded-ctl border px-2 py-1.5 text-left hover:border-primary/45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      rel === file.rel
                        ? "border-primary/40 bg-primary/10 text-foreground"
                        : "border-transparent text-muted-foreground",
                    )}
                  >
                    <span className="min-w-0 truncate text-data">{file.rel}</span>
                    <span className="shrink-0 text-meta-sm">
                      {formatBytes(file.size)} · {relativeTime(file.mtime, now)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!shown.length ? (
              <p className="text-meta text-muted-foreground">No file has that in its name.</p>
            ) : null}
          </>
        ) : (
          <EmptyState title="No log files on disk yet" hint="FRIDAY writes the first one soon." />
        )}
      </HudPanel>
      <HudPanel
        title={rel ?? "Pick a file"}
        icon={FileText}
        {...(open
          ? {
              hint:
                open.size > TAIL_BYTES
                  ? `the last ${formatBytes(TAIL_BYTES)} of ${formatBytes(open.size)}`
                  : "the whole file",
            }
          : {})}
        {...(rel
          ? {
              actions: (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!text}
                    onClick={() => onCopy(text, wanted ? "The matching lines" : "The file")}
                  >
                    <Copy className="size-3.5" /> Copy
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || loading}
                    onClick={() => {
                      setTurn((n) => n + 1);
                      void reload();
                    }}
                  >
                    <RefreshCw className={cn("size-3.5", busy && "animate-spin")} /> Read again
                  </Button>
                </div>
              ),
            }
          : {})}
      >
        {!rel ? (
          <EmptyState
            icon={FileText}
            title="Open a file on the left"
            hint="Its end is shown here, newest lines last, with a search in it."
          />
        ) : loading ? (
          <p role="status" className="flex items-center gap-2 text-meta text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Reading {rel}…
          </p>
        ) : read?.error ? (
          <ErrorState
            title={`${rel} could not be read`}
            error={read.error}
            onRetry={() => setTurn((n) => n + 1)}
          />
        ) : (
          <>
            <Input
              value={find}
              onChange={(event) => setFind(event.target.value)}
              placeholder="Show only the lines with…"
              aria-label="Search in this file"
              className="mb-2 h-8 font-mono text-xs"
            />
            <pre
              ref={view}
              tabIndex={0}
              aria-label={`The end of ${rel}`}
              className="max-h-[max(14rem,calc(100vh-29rem))] overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 text-data leading-relaxed text-muted-foreground"
            >
              {text || (wanted ? "No line has those words." : "This file is empty.")}
            </pre>
          </>
        )}
      </HudPanel>
    </div>
  );
}
