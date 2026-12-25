/** The developer runtimes the Install Manager found on this PC, with one step each: install, update or reinstall. */
import { Cpu, Download, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, StatusPill, toneForStatus } from "@/components/friday/ui";
import type { Job, JobPhase } from "@/lib/friday/installer-engine";
import { smallButton } from "./tool-button";

const FINISHED: JobPhase[] = ["Done", "Failed", "Manual", "Cancelled", "Needs OK"];

export type RuntimeRow = {
  name: string;
  installed: string | null;
  latest: string;
  /** The Install Manager says a newer release exists (runtimeOutdated). */
  outdated: boolean;
  source: string;
  size: string;
  kind: string;
};

export function RuntimesPanel({
  supported,
  runtimes,
  scanning,
  jobFor,
  onScan,
  onRuntime,
  onOpenInstallManager,
}: {
  supported: boolean;
  runtimes: RuntimeRow[];
  scanning: boolean;
  jobFor: (pkg: string) => Job | undefined;
  onScan: () => void;
  onRuntime: (rt: RuntimeRow) => void;
  onOpenInstallManager: () => void;
}) {
  const updates = runtimes.filter((r) => r.outdated).length;
  return (
    <HudPanel
      title="Runtimes & engines"
      hint="official sources only"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!supported || scanning}
            onClick={() => onScan()}
          >
            {scanning ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            Check for updates
          </Button>
          <Button size="sm" variant="outline" onClick={() => onOpenInstallManager()}>
            <ExternalLink className="size-4" />
            Open Install Manager
          </Button>
        </div>
      }
    >
      {!supported ? (
        <EmptyState icon={Cpu} title="Installed runtimes appear here in the desktop app." />
      ) : runtimes.length ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 text-meta text-muted-foreground">
            <StatusPill
              label={`${runtimes.filter((r) => r.installed).length} installed`}
              tone="accent"
            />
            <StatusPill
              label={`${updates} update${updates === 1 ? "" : "s"}`}
              tone={updates ? "warning" : "muted"}
            />
            <StatusPill label={`${runtimes.length} checked`} tone="primary" />
          </div>
          <DataTable
            pinLast
            step={12}
            rowKey={(index) => runtimes[index]?.name || index}
            columns={["Runtime", "Installed", "Latest", "Source", "Action"]}
            rows={runtimes.map((rt) => {
              const job = jobFor(rt.name);
              const active = Boolean(job && !FINISHED.includes(job.phase));
              const waiting = job?.phase === "Needs OK";
              return [
                <span key="n" className="flex items-center gap-1.5 text-foreground">
                  {rt.name}
                  <span className="label-xs text-muted-foreground">{rt.kind}</span>
                </span>,
                <span key="i" className="font-mono text-xs text-muted-foreground">
                  {rt.installed ?? "not installed"}
                </span>,
                <span
                  key="l"
                  className="font-mono text-xs text-muted-foreground"
                  title={
                    rt.latest === "—" ? "No source has named the newest release yet" : undefined
                  }
                >
                  {rt.latest}
                </span>,
                <span key="s" className="text-note text-muted-foreground">
                  {rt.source} · {rt.size}
                </span>,
                <span key="a" className="flex items-center gap-1">
                  {waiting ? (
                    <StatusPill label="Waiting for your OK" tone="warning" />
                  ) : active && job ? (
                    <StatusPill label={job.phase} tone={toneForStatus("in progress")} />
                  ) : null}
                  <Button
                    size="sm"
                    variant={rt.installed ? "outline" : "default"}
                    className={smallButton(rt.installed ? "outline" : "default")}
                    disabled={active}
                    onClick={() => onRuntime(rt)}
                  >
                    {active ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Download className="size-3.5" />
                    )}
                    {rt.installed ? (rt.outdated ? "Update" : "Reinstall") : "Install"}
                  </Button>
                </span>,
              ];
            })}
          />
        </div>
      ) : (
        <EmptyState
          icon={Cpu}
          title="No runtimes detected yet"
          hint="Press Check for updates, or scan from Install Manager."
        />
      )}
    </HudPanel>
  );
}
