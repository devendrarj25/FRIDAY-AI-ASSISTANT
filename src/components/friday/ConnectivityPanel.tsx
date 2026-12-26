/**
 * How much of FRIDAY is wired together right now, worked out from the real files by the main process, never from a list
 * kept by hand: the counts, and every issue to review with a copy.
 */
import { Link } from "@tanstack/react-router";
import { Cable, Copy, Loader2, MonitorCog, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/friday/PageStates";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import {
  DataTable,
  EmptyState,
  HudPanel,
  LoadingState,
  MetricBar,
  StatusPill,
} from "@/components/friday/ui";
import { copyText } from "@/lib/friday/clipboard";
import { connectedPercent, connectivity, useConnectivity } from "@/lib/friday/connectivity";
import { checkedText } from "@/lib/friday/status-presentation";

export function ConnectivityPanel() {
  const { graph, bridge, loading, error } = useConnectivity();
  const percent = connectedPercent(graph);
  const issues = graph?.issues ?? [];
  const desktop = bridge === "desktop";
  // The installed app carries routes and kernel sources compiled or packed;
  // a 0/0 there would read as broken wiring.
  const compiled = graph?.summary.sourceAvailable === false;

  return (
    <HudPanel
      title="Connections"
      icon={Cable}
      hint={
        !desktop
          ? "desktop only"
          : graph
            ? `${percent}% wired · read at ${checkedText(graph.at)}`
            : "not read yet"
      }
      actions={
        <>
          <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
            <Link to="/system">
              <MonitorCog className="size-3.5" /> System
            </Link>
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => connectivity.refresh()}
            disabled={!desktop || loading}
          >
            {loading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            Rescan
          </Button>
        </>
      }
    >
      {!desktop ? (
        <EmptyState
          icon={Cable}
          title="Only in the desktop app"
          hint="The wiring graph is computed by the desktop app — open FRIDAY on Windows to see it."
        />
      ) : error && !graph ? (
        <ErrorState
          title="The wiring could not be read"
          error={error}
          onRetry={() => void connectivity.refresh()}
        />
      ) : !graph ? (
        <LoadingState label="Scanning project wiring…" rows={3} />
      ) : (
        <div className="space-y-3">
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              The last scan failed, so this is the one before it: {error}
            </p>
          ) : null}
          <MetricBar label="Overall wiring" value={percent} />
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              { label: "IPC", value: `${graph.summary.ipc}`, sub: "handlers bridged" },
              {
                label: "Kernel",
                value: compiled
                  ? "in bundle"
                  : `${graph.summary.kernelCalled}/${graph.summary.kernelMethods}`,
                sub: "methods in use",
              },
              {
                label: "Pages",
                value: compiled
                  ? "in bundle"
                  : `${graph.summary.navEntries}/${graph.summary.pages}`,
                sub: "reachable",
              },
            ].map((c) => (
              <div key={c.label} className="rounded-lg border border-border/50 bg-card/40 p-2">
                <div className="font-mono text-sm text-foreground">{c.value}</div>
                <div className="text-note text-muted-foreground">{c.label}</div>
                <div className="text-note-sm text-muted-foreground/70">{c.sub}</div>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {issues.length ? (
              <StatusPill label={`${issues.length} to review`} tone="warning" />
            ) : (
              <StatusPill label="fully connected" tone="accent" />
            )}
            {issues.length ? (
              <Button
                size="sm"
                variant="ghost"
                className={`ml-auto ${SMALL_BUTTON}`}
                onClick={async () =>
                  (await copyText(
                    issues.map((i) => `${i.severity} ${i.kind} ${i.id}: ${i.detail}`).join("\n"),
                  ))
                    ? toast.success(
                        `${issues.length} ${issues.length === 1 ? "line" : "lines"} copied`,
                      )
                    : toast.error("Copying was blocked")
                }
              >
                <Copy className="size-3.5" /> Copy the list
              </Button>
            ) : null}
          </div>
          {issues.length ? (
            <DataTable
              step={12}
              rowKey={(index) => `${issues[index]?.kind}:${issues[index]?.id}:${index}`}
              columns={["Kind", "Severity", "What", "Why"]}
              rows={issues.map((issue) => [
                <span key="k" className="text-note text-muted-foreground">
                  {issue.kind}
                </span>,
                <StatusPill
                  key="s"
                  label={issue.severity}
                  tone={issue.severity === "error" ? "destructive" : "warning"}
                />,
                <span
                  key="i"
                  title={issue.id}
                  className="block max-w-[18rem] truncate font-mono text-xs"
                >
                  {issue.id}
                </span>,
                <span
                  key="d"
                  title={issue.detail}
                  className="block max-w-[30rem] truncate text-muted-foreground"
                >
                  {issue.detail}
                </span>,
              ])}
            />
          ) : null}
        </div>
      )}
    </HudPanel>
  );
}
