/** The files of a project or a package on the left, the open one on the right. A dot marks a file with unsaved text. */
import { useState, type ReactNode } from "react";
import { Loader2, Save, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { FileEditor } from "./use-file-editor";

/** Rows drawn at first: a copy of FRIDAY's source has thousands. */
const STEP = 200;

export function FileWorkbench({
  files,
  editor,
  empty,
  tools,
  rowAction,
  placeholder = "Open a file to read or edit it.",
}: {
  files: readonly { path: string; dir?: boolean }[];
  editor: FileEditor;
  /** Said instead of the list when there is none. */
  empty: string;
  /** Buttons beside the filter. */
  tools?: ReactNode;
  rowAction?: (path: string) => ReactNode;
  placeholder?: string;
}) {
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState(STEP);
  const wanted = filter.trim().toLowerCase();
  const listed = wanted
    ? files.filter((file) => !file.dir && file.path.toLowerCase().includes(wanted))
    : files;
  const { file, error, busy, dirty, stale, unsaved } = editor;
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-2">
        <div className="flex items-center gap-1">
          <Input
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              setShown(STEP);
            }}
            placeholder="filter files"
            aria-label="Filter files"
            className="h-8 min-w-0 flex-1 text-xs"
          />
          {tools}
        </div>
        <ul className="max-h-80 overflow-auto rounded-ctl border border-border bg-surface p-1 text-data">
          {listed.slice(0, shown).map((row) => (
            <li key={row.path} className="group flex items-center gap-1">
              {row.dir ? (
                <span className="flex-1 truncate px-1.5 py-0.5 text-primary/70" title={row.path}>
                  {row.path}/
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void editor.open(row.path)}
                  aria-current={file?.path === row.path ? "true" : undefined}
                  className={cn(
                    "min-w-0 flex-1 truncate rounded-ctl px-1.5 py-0.5 text-left text-muted-foreground hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                    file?.path === row.path && "bg-primary/10 text-foreground",
                  )}
                  title={unsaved.includes(row.path) ? `${row.path} (not saved)` : row.path}
                >
                  {unsaved.includes(row.path) ? (
                    <span className="mr-1 text-warning" aria-label="Not saved">
                      ●
                    </span>
                  ) : null}
                  {row.path}
                </button>
              )}
              {!row.dir ? rowAction?.(row.path) : null}
            </li>
          ))}
          {!listed.length ? (
            <li className="px-1.5 py-2 text-xs text-muted-foreground">
              {wanted ? "No file has this in its name." : empty}
            </li>
          ) : null}
          {listed.length > shown ? (
            <li>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-note"
                onClick={() => setShown((count) => count + STEP)}
              >
                Show more ({listed.length - shown} left)
              </Button>
            </li>
          ) : null}
        </ul>
      </div>
      <div className="min-w-0 space-y-2">
        <div className="flex min-h-8 flex-wrap items-center gap-2">
          <p
            className="min-w-0 flex-1 truncate text-data text-muted-foreground"
            title={file?.path ?? undefined}
          >
            {file ? file.path : "no file open"}
            {dirty ? <span className="text-warning"> · not saved</span> : null}
          </p>
          {busy === "open" ? (
            <Loader2 className="size-3.5 animate-spin" aria-label="Opening" />
          ) : null}
          {dirty ? (
            <Button size="sm" variant="ghost" onClick={() => editor.discard()}>
              <Undo2 className="size-3.5" /> Undo my changes
            </Button>
          ) : null}
          <Button
            size="sm"
            variant={dirty ? "default" : "outline"}
            disabled={!dirty || busy === "save"}
            title={dirty ? "Save (Ctrl+S)" : "Nothing to save"}
            onClick={() => editor.save()}
          >
            {busy === "save" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Save className="size-3.5" />
            )}
            Save
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error.path} could not be opened: {error.reason}{" "}
            <button
              type="button"
              className="text-primary underline-offset-2 hover:underline"
              onClick={() => void editor.open(error.path)}
            >
              Try again
            </button>
          </p>
        ) : null}
        {stale ? (
          <p role="status" className="text-xs text-warning">
            This file changed on disk after you began to type. Your text is kept here; Save asks
            before it replaces the file.
          </p>
        ) : null}
        <Textarea
          value={file?.text ?? ""}
          spellCheck={false}
          disabled={!file}
          aria-label={file ? `Text of ${file.path}` : "No file open"}
          onChange={(event) => editor.edit(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              if (dirty) void editor.save();
            }
          }}
          placeholder={placeholder}
          className="h-72 resize-none font-mono text-xs"
        />
      </div>
    </div>
  );
}
