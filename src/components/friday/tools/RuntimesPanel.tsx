/** The developer runtimes the Install Manager found on this PC, with one step each: install, update or reinstall. */
import { useState } from "react";
import { Cpu, Download, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  HudPanel,
  StatusPill,
  toneForStatus,
} from "@/components/friday/ui";
import type { Job, JobPhase } from "@/lib/friday/installer-engine";
import { RUNTIME_SHOWS, runtimesShown, type RuntimeShow } from "./runtimes-shown";
import { SMALL_BUTTON } from "./tool-button";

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

/** A release named by its commit is forty letters long: the first ten say which one it is. */
const shortVersion = (version: string) =>
  /^[0-9a-f]{32,}$/i.test(version) ? version.slice(0, 10) : version;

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
  const [show, setShow] = useState<RuntimeShow>("all");
  const shown = runtimesShown(runtimes, show);
  const tab = (key: RuntimeShow, label: string) => ({
    key,
    label: `${label} (${runtimes.filter(RUNTIME_SHOWS[key]).length})`,
  });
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
          <FilterTabs
            label="Which runtimes"
            value={show}
            onChange={(key) => setShow(key as RuntimeShow)}
            tabs={[
              tab("all", "All"),
              tab("updates", "Updates"),
              tab("installed", "Installed"),
              tab("missing", "Not installed"),
            ]}
          />
          {shown.length ? null : (
            <EmptyState
              icon={Cpu}
              title={show === "updates" ? "Everything is up to date" : "Nothing here"}
              hint={
                show === "updates" ? "Check for updates looks again." : "Pick another filter above."
              }
            />
          )}
          {shown.length ? (
            <DataTable
              key={show}
              pinLast
              step={12}
              rowKey={(index) => shown[index]?.name || index}
              columns={["Runtime", "Installed", "Latest", "Source", "Action"]}
              rows={shown.map((rt) => {
                const job = jobFor(rt.name);
                const active = Boolean(job && !FINISHED.includes(job.phase));
                const waiting = job?.phase === "Needs OK";
                return [
                  <span key="n" className="flex items-center gap-1.5 text-foreground">
                    {rt.name}
                    <span className="label-xs text-muted-foreground">{rt.kind}</span>
                  </span>,
                  <span key="i" className="font-mono text-xs text-muted-foreground">
                    {rt.installed ? shortVersion(rt.installed) : "not installed"}
                  </span>,
                  <span
                    key="l"
                    className="font-mono text-xs text-muted-foreground"
                    title={
                      rt.latest === "—"
                        ? "No source has named the newest release yet"
                        : shortVersion(rt.latest) === rt.latest
                          ? undefined
                          : rt.latest
                    }
                  >
                    {shortVersion(rt.latest)}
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
                      className={SMALL_BUTTON}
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
          ) : null}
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
