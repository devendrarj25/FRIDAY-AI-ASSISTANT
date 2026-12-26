/** What a project needs to run, and where it runs: the Terminal and the Sandbox, never a second runner. */
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import {
  unsignedBinaryHonesty,
  type ProjectWorkspace,
} from "@/lib/friday/project-workspace-engine";
import { runtimesOf, type Projects } from "./use-projects";

export function ProjectPreview({ row, projects }: { row: ProjectWorkspace; projects: Projects }) {
  const url =
    row.activity.lastPreviewUrl ||
    row.sources.find((source) => source.selected && source.url && /^https?:\/\//i.test(source.url))
      ?.url;
  return (
    <section className="space-y-3" aria-label="Preview">
      <h3 className="text-sm text-foreground">Preview</h3>
      <p className="text-meta text-muted-foreground">
        A web page opens in FRIDAY Browser. A page file is shown as text under Files and never
        started. {unsignedBinaryHonesty(row.kind)}
      </p>
      <p className="text-meta">
        Address:{" "}
        <span className="break-all text-muted-foreground">
          {url ?? "none yet: add one under Sources"}
        </span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!url}
          title={url ? undefined : "Add a web address under Sources first"}
          onClick={() => void projects.previewUrl(row)}
        >
          Preview URL in Browser
        </Button>
        <Button size="sm" variant="outline" onClick={() => projects.go("/browser")}>
          Open FRIDAY Browser
        </Button>
      </div>
    </section>
  );
}

export function ProjectRuns({ row, projects }: { row: ProjectWorkspace; projects: Projects }) {
  const runtimes = runtimesOf(row);
  const missing = runtimes.filter((item) => item.status === "Not installed").length;
  const working = projects.busy === `detect:${row.id}`;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={working} onClick={() => void projects.detect(row, [])}>
          {working ? <Loader2 className="size-4 animate-spin" /> : null}
          Detect this folder
        </Button>
        <Button size="sm" variant="outline" onClick={() => void projects.terminalHere(row)}>
          Open Terminal here
        </Button>
        <Button size="sm" variant="outline" onClick={() => projects.go("/terminal")}>
          Open Terminal
        </Button>
        <Button size="sm" variant="outline" onClick={() => projects.go("/sandbox")}>
          Open Sandbox
        </Button>
        <Button size="sm" variant="outline" onClick={() => projects.go("/doctor")}>
          Doctor: this project&apos;s tools
        </Button>
      </div>
      {row.activity.lastRunLog ? (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-ctl border border-border bg-background p-2 text-data-sm">
          {row.activity.lastRunLog}
        </pre>
      ) : (
        <p className="text-meta text-muted-foreground">
          Detect looks at the files and says what language it is and whether it can run here.
          Running stays in the Terminal, after you ask.
        </p>
      )}
      <section className="space-y-2" aria-label="Programs this project needs">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm text-foreground">Programs it needs</h3>
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            disabled={!missing}
            title={missing ? undefined : "Nothing is missing"}
            onClick={() => projects.installRequired(row)}
          >
            Install required for this project
          </Button>
        </div>
        {runtimes.length ? (
          <ul className="space-y-1 text-meta">
            {runtimes.map((item) => (
              <li
                key={item.pkg}
                className="flex items-center justify-between gap-2 border-b border-border/60 py-1 last:border-0"
              >
                {item.pkg}
                <StatusPill
                  label={item.status}
                  tone={
                    /^not installed/i.test(item.status)
                      ? "warning"
                      : /installed|ready|up to date/i.test(item.status)
                        ? "accent"
                        : "muted"
                  }
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-note text-muted-foreground">None for this kind of project.</p>
        )}
      </section>
    </div>
  );
}
