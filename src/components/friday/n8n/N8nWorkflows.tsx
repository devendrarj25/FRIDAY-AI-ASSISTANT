/** The workflows in n8n: search, switch, run with data, and what each one did last. */
import { useState } from "react";
import { Download, Loader2, Play, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState } from "@/components/friday/PageStates";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  HudPanel,
  LoadingState,
  StatusPill,
} from "@/components/friday/ui";
import type { N8nWorkflow } from "@/lib/friday/n8n";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { executionTone } from "./n8n-words";
import { NotReady } from "./NotReady";
import type { N8nState } from "./use-n8n";

/** The data one run gets: JSON, or nothing. */
function RunBox({ row, n8n, onClose }: { row: N8nWorkflow; n8n: N8nState; onClose: () => void }) {
  const [text, setText] = useState("{}");
  const [wrong, setWrong] = useState("");
  const go = () => {
    let payload: unknown;
    try {
      payload = JSON.parse(text.trim() || "{}");
    } catch {
      setWrong("This is not JSON yet: a bracket or a quote is missing.");
      return;
    }
    setWrong("");
    void n8n.run(row, payload);
  };
  return (
    <div
      role="group"
      aria-label={`Run ${row.name}`}
      className="mb-3 space-y-2 rounded-ctl border border-primary/30 p-3"
    >
      <p className="text-meta text-foreground">
        Run {row.name}
        <span className="text-note text-muted-foreground">
          {" "}
          · it starts by its Webhook node, and you are asked first
        </span>
      </p>
      <Textarea
        value={text}
        rows={3}
        spellCheck={false}
        aria-label="Data for this run (JSON)"
        aria-invalid={wrong ? true : undefined}
        className="min-h-16 font-mono text-xs"
        onChange={(event) => setText(event.target.value)}
      />
      {wrong ? (
        <p role="alert" className="text-note text-destructive">
          {wrong}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button size="sm" className="h-8" disabled={n8n.busy !== null} onClick={go}>
          {n8n.busy === `run:${row.id}` ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Play className="size-4" />
          )}
          Run it
        </Button>
        <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}

function saveList(rows: readonly N8nWorkflow[]): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "friday-n8n-workflows.json";
  link.click();
  URL.revokeObjectURL(url);
  toast.success("The list was saved in Downloads.");
}

export function N8nWorkflows({ n8n, now }: { n8n: N8nState; now: number }) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState("");
  const all = n8n.workflows ?? [];
  const needle = query.trim().toLowerCase();
  const rows = all.filter(
    (row) =>
      (filter === "all" || row.active === (filter === "on")) &&
      (!needle || row.name.toLowerCase().includes(needle)),
  );
  const last = (id: string) => n8n.executions?.find((run) => run.workflowId === id);
  const running = all.find((row) => row.id === open);
  const on = all.filter((row) => row.active).length;

  return (
    <HudPanel
      title="Workflows in n8n"
      icon={Workflow}
      hint={n8n.workflows ? `${rows.length} shown` : "live from n8n"}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <FilterTabs
            value={filter}
            onChange={setFilter}
            tabs={[
              { key: "all", label: `All (${all.length})` },
              { key: "on", label: `On (${on})` },
              { key: "off", label: `Off (${all.length - on})` },
            ]}
          />
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={!all.length}
            title={!all.length ? "No workflow is listed yet" : undefined}
            onClick={() => saveList(all)}
          >
            <Download className="size-3.5" />
            Export list
          </Button>
        </div>
      }
    >
      {!n8n.connected ? (
        <NotReady n8n={n8n} what="Your workflows" />
      ) : n8n.workflowsError ? (
        <ErrorState
          title="The workflows could not be read"
          error={n8n.workflowsError}
          onRetry={() => void n8n.loadWorkflows()}
        />
      ) : n8n.workflows === null ? (
        <LoadingState label="Asking n8n…" rows={3} />
      ) : (
        <>
          {running ? (
            <RunBox key={running.id} row={running} n8n={n8n} onClose={() => setOpen("")} />
          ) : null}
          {all.length ? (
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by name…"
              aria-label="Search n8n workflows"
              className="mb-3 h-8 max-w-md text-xs"
            />
          ) : null}
          {rows.length ? (
            <DataTable
              pinLast
              rowKey={(index) => rows[index]?.id || index}
              columns={["Workflow", "On", "Last run", "Changed", "Do"]}
              rows={rows.map((row) => {
                const run = last(row.id);
                return [
                  <span key="n" className="block max-w-[26rem] whitespace-normal text-foreground">
                    {row.name}
                  </span>,
                  <Switch
                    key="s"
                    checked={row.active}
                    disabled={n8n.busy !== null}
                    aria-label={`${row.name} is on in n8n`}
                    onCheckedChange={(next) => void n8n.switchOn(row, next)}
                  />,
                  <span key="l" className="flex items-center gap-2 text-note text-muted-foreground">
                    {run ? (
                      <>
                        <StatusPill label={run.status} tone={executionTone(run.status)} />
                        {relativeTime(run.startedAt, now)}
                      </>
                    ) : (
                      "—"
                    )}
                  </span>,
                  <span key="c" className="text-note text-muted-foreground">
                    {row.updatedAt ? new Date(row.updatedAt).toLocaleDateString("en-GB") : "—"}
                  </span>,
                  <Button
                    key="d"
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    disabled={n8n.busy !== null || !row.active}
                    title={row.active ? undefined : "n8n runs only a workflow that is on"}
                    aria-label={`Run ${row.name}`}
                    onClick={() => setOpen(row.id)}
                  >
                    <Play className="size-3" />
                    Run…
                  </Button>,
                ];
              })}
            />
          ) : (
            <EmptyState
              icon={Workflow}
              title={all.length ? "None match." : "n8n has no workflows yet"}
              hint={
                all.length
                  ? "Change the filter or the search."
                  : "Add one from Templates & import, or make it in n8n."
              }
            />
          )}
        </>
      )}
    </HudPanel>
  );
}
