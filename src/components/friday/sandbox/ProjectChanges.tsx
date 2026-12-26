/** What a project would change in FRIDAY's own source, file by file. Nothing is written before the owner approves it. */
import { useState } from "react";
import { CircleSlash, GitCompare, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs } from "@/components/friday/ui";
import { cn } from "@/lib/utils";
import type { Sandbox } from "./use-sandbox";

/** Rows drawn at first. */
const STEP = 200;

export function ProjectChanges({ sandbox }: { sandbox: Sandbox }) {
  const { changes, approved, applyStep, summary } = sandbox;
  const [path, setPath] = useState<string | null>(null);
  const [side, setSide] = useState("new");
  const [shown, setShown] = useState(STEP);
  const comparing = sandbox.busy("diff");
  const applying = sandbox.busy("apply");
  const source = summary?.sourceRoot;
  const preview = changes?.find((change) => change.path === path) ?? changes?.[0] ?? null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={comparing || applying || !source}
          title={source ? undefined : "FRIDAY's source project was not found on this PC"}
          onClick={() => sandbox.compare()}
        >
          {comparing ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <GitCompare className="size-3.5" />
          )}
          Compare
        </Button>
        <Button
          size="sm"
          disabled={applying || !approved.size}
          title={approved.size ? undefined : "Tick the files you approve first"}
          onClick={() => sandbox.apply()}
        >
          {applying ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
          Approve &amp; apply{approved.size ? ` (${approved.size})` : ""}
        </Button>
        <p className="min-w-0 flex-1 truncate text-meta text-muted-foreground" title={source ?? ""}>
          FRIDAY source: {source ?? "not located"}
        </p>
      </div>
      {applying ? (
        <p role="status" className="text-xs text-primary">
          {applyStep}
        </p>
      ) : null}
      {changes === null ? (
        <p className="text-xs text-muted-foreground">
          {source
            ? "Compare this project with FRIDAY's own source to see the exact changes. Start it from the template FRIDAY source copy, so only your edits differ."
            : "FRIDAY's source project was not found on this PC, so there is nothing to compare with. Choose it under Import, Upgrade & Build, Build & package."}
        </p>
      ) : !changes.length ? (
        <EmptyState title="No differences" hint="The project matches FRIDAY's source." />
      ) : (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  sandbox.approve(
                    changes.map((change) => change.path),
                    true,
                  )
                }
              >
                Select all ({changes.length})
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!approved.size}
                onClick={() => sandbox.approve([...approved], false)}
              >
                <CircleSlash className="size-3.5" /> Clear
              </Button>
            </div>
            <ul className="max-h-72 overflow-auto rounded-ctl border border-border bg-surface p-1">
              {changes.slice(0, shown).map((change) => (
                <li key={change.path} className="flex items-center gap-2 text-note">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    aria-label={`Approve ${change.path}`}
                    checked={approved.has(change.path)}
                    onChange={(event) => sandbox.approve([change.path], event.target.checked)}
                  />
                  <button
                    type="button"
                    className={cn(
                      "min-w-0 flex-1 truncate rounded-ctl px-1.5 py-0.5 text-left font-mono",
                      preview?.path === change.path
                        ? "bg-primary/10 text-foreground"
                        : "text-muted-foreground hover:bg-primary/10",
                    )}
                    onClick={() => setPath(change.path)}
                    title={change.path}
                  >
                    {change.path}
                  </button>
                  <span className={change.status === "added" ? "text-success" : "text-warning"}>
                    {change.status}
                  </span>
                </li>
              ))}
              {changes.length > shown ? (
                <li>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setShown((count) => count + STEP)}
                  >
                    Show more ({changes.length - shown} left)
                  </Button>
                </li>
              ) : null}
            </ul>
          </div>
          <div className="min-w-0 space-y-2">
            {preview?.current !== null && preview?.current !== undefined ? (
              <FilterTabs
                label="Which text"
                value={side}
                onChange={setSide}
                tabs={[
                  { key: "new", label: "From the sandbox" },
                  { key: "old", label: "In FRIDAY now" },
                ]}
              />
            ) : null}
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 text-data text-muted-foreground">
              {preview
                ? side === "old" && preview.current !== null
                  ? preview.current
                  : preview.preview
                : "Select a file to preview the exact proposed content."}
            </pre>
            {preview && preview.bytes > 4000 ? (
              <p className="text-meta-sm text-muted-foreground">
                Only the beginning is shown; the whole file ({Math.round(preview.bytes / 1024)} KB)
                is applied.
              </p>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
