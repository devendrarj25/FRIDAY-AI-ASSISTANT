/** Health & Maintenance: put things right and clean up, or see which versions run and what works on this PC. */
import { useNavigate } from "@tanstack/react-router";
import {
  Brush,
  CheckCircle2,
  RotateCcw,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DataTable, HudPanel, StatusPill, toneForStatus } from "@/components/friday/ui";
import { installerFunctionsFor } from "@/lib/friday/catalog";
import { formatMb, installer } from "@/lib/friday/installer-engine";
import { LocalBuildsPanel } from "./LocalBuildsPanel";
import type { InstallPage } from "./use-install-page";

export function MaintenanceSection({ page }: { page: InstallPage }) {
  const navigate = useNavigate();
  const { state, desktop, view, scopes, onFixIssues, onResetState } = page;
  if (view === "versions")
    return (
      <>
        <HudPanel title="Update Manager" hint="live counts across FRIDAY">
          <DataTable
            columns={["Scope", "Current", "Latest", "Status"]}
            rows={scopes.map((u) => [
              <span key="s" className="text-foreground" title={u.detail}>
                {u.scope}
              </span>,
              <span key="c" className="font-mono text-xs text-muted-foreground">
                {u.current}
              </span>,
              <span key="l" className="font-mono text-xs text-foreground">
                {u.latest}
              </span>,
              <StatusPill key="st" label={u.state} tone={toneForStatus(u.state)} />,
            ])}
          />
        </HudPanel>
        <HudPanel
          title="Installer Capabilities"
          hint={desktop ? "as they work on this PC" : "preview engine"}
        >
          <div className="grid gap-1.5 sm:grid-cols-2">
            {installerFunctionsFor(state.bridge).map((f) => (
              <div
                key={f.label}
                className="flex items-center justify-between gap-2 rounded-ctl border border-border/50 px-2 py-1.5"
              >
                <span className="flex items-center gap-1.5 text-xs text-foreground">
                  <CheckCircle2
                    className={`size-3.5 ${f.state === "Manual" ? "text-warning" : "text-success"}`}
                  />
                  {f.label}
                </span>
                <span className="label-xs text-muted-foreground">{f.state}</span>
              </div>
            ))}
          </div>
        </HudPanel>
      </>
    );
  return (
    <>
      <HudPanel
        title="Maintenance"
        hint={`cache ${formatMb(state.cacheMb)}`}
        bodyClassName="flex flex-wrap gap-2 p-4"
      >
        <Button
          size="sm"
          variant="outline"
          title="Retry the jobs that failed, then queue the required packages that are missing"
          onClick={onFixIssues}
        >
          <Wrench className="size-4" /> Fix Issues
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={state.verifying}
          title="Read every installed package again: version, path and the files it needs"
          onClick={page.verifyAll}
        >
          <ShieldCheck className="size-4" /> {state.verifying ? "Verifying…" : "Verify All"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const report = installer.clearCacheReport();
            toast[report.freedMb ? "success" : "message"](report.message);
          }}
        >
          <Brush className="size-4" /> Clean Cache
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const last = state.history.find(
              (h) => h.result === "success" && h.action !== "rollback",
            );
            if (!last) {
              toast.message("Nothing to roll back yet");
              return;
            }
            // Only where an earlier version was recorded; otherwise say why, and queue nothing.
            const back = installer.rollbackOf(last.pkg);
            if (!back.available) {
              toast.message(`${last.pkg}: ${back.reason}`);
              return;
            }
            installer.enqueue(last.pkg, "rollback");
            toast(`Rolling back ${last.pkg}`);
          }}
        >
          <RotateCcw className="size-4" /> Rollback Last
        </Button>
        <Button size="sm" variant="outline" onClick={() => navigate({ to: "/doctor" })}>
          <Stethoscope className="size-4" /> Open Doctor
        </Button>
        <Button size="sm" variant="ghost" className="text-destructive" onClick={onResetState}>
          <Trash2 className="size-4" /> Reset State
        </Button>
        <p className="w-full text-note text-muted-foreground">
          Downloads come from each tool's official source, are checksum- and signature-verified,
          installed silently and logged on this page (persisted with installer state). Desktop
          FRIDAY also writes telemetry under{" "}
          <span className="font-mono">&lt;FRIDAY_ROOT&gt;/logs</span>. Progress, retries and
          rollbacks survive a reload. User data under the FRIDAY root is never destroyed by install,
          update or rollback.
        </p>
      </HudPanel>
      <LocalBuildsPanel />
    </>
  );
}
