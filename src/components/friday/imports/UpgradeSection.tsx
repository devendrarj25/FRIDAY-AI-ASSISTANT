/** One upgrade run, step by step: what was checked, what is wrong, where every file goes, and the owner's yes. */
import {
  Bug,
  CheckCircle2,
  FileCode,
  HardDriveDownload,
  Loader2,
  RotateCcw,
  Trash2,
  Upload,
  Wand2,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  HudPanel,
  MetricBar,
  StatusPill,
} from "@/components/friday/ui";
import type { Tone } from "@/components/friday/tones";
import type { UpgradeRun, UpgradeStage } from "@/lib/friday/upgrade-engine";
import { cn } from "@/lib/utils";
import type { UpgradeDesk } from "./use-upgrade-desk";

const STAGE_TONE: Record<UpgradeStage["state"], Tone> = {
  pending: "muted",
  running: "primary",
  done: "accent",
  failed: "destructive",
  skipped: "muted",
};

const STATUS: Record<UpgradeRun["status"], { label: string; tone: Tone }> = {
  planning: { label: "reading", tone: "primary" },
  testing: { label: "testing", tone: "primary" },
  ready: { label: "passed", tone: "accent" },
  waiting: { label: "waits for your yes", tone: "warning" },
  applied: { label: "applied", tone: "accent" },
  failed: { label: "stopped", tone: "destructive" },
  "rolled-back": { label: "rolled back", tone: "muted" },
  "plan-only": { label: "plan only", tone: "muted" },
};

export function UpgradeSection({
  desk,
  picked,
  onPick,
  onImport,
  onBuild,
}: {
  desk: UpgradeDesk;
  picked: string | undefined;
  onPick: (id: string) => void;
  onImport: () => void;
  onBuild: () => void;
}) {
  const { runs, busy } = desk;
  const run = runs.find((row) => row.id === picked) ?? runs[0];
  if (!run)
    return (
      <EmptyState
        icon={Wand2}
        title="No run yet"
        hint="A run reads an import for faults, repairs what it can, tests it with FRIDAY and asks before anything is copied."
        action={
          <Button size="sm" onClick={onImport}>
            <Upload className="size-4" /> Import something
          </Button>
        }
      />
    );
  const status = STATUS[run.status];
  const going = run.status === "planning" || run.status === "testing";
  const code = run.placements.filter((p) => p.kind === "code").length;
  return (
    <>
      {runs.length > 1 ? (
        <FilterTabs
          wrap
          label="Upgrade runs"
          tabs={runs.map((row) => ({
            key: row.id,
            label: `${row.name} · v${row.version} · ${STATUS[row.status].label}`,
          }))}
          value={run.id}
          onChange={onPick}
        />
      ) : null}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <HudPanel title="Pipeline" hint={`${run.name} · v${run.version}`}>
          <p className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusPill label={status.label} tone={status.tone} />
            {run.message}
          </p>
          <ol className="space-y-1.5">
            {run.stages.map((stage) => (
              <li
                key={stage.id}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1.5 size-2 rounded-full",
                    stage.state === "done" && "bg-accent shadow-[0_0_8px_var(--color-accent)]",
                    stage.state === "running" && "bg-warning pulse-dot",
                    stage.state === "pending" && "bg-muted-foreground/50",
                    stage.state === "failed" && "bg-destructive",
                    stage.state === "skipped" && "bg-muted-foreground/30",
                  )}
                />
                <div className="min-w-0">
                  <p className="text-xs text-foreground">{stage.label}</p>
                  <p className="break-words text-meta-sm text-muted-foreground">{stage.detail}</p>
                </div>
                <StatusPill label={stage.state} tone={STAGE_TONE[stage.state]} />
              </li>
            ))}
          </ol>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={run.status !== "ready" || busy !== ""}
              title={run.status === "ready" ? undefined : "Only a run that passed can be applied"}
              onClick={() => desk.apply(run)}
            >
              {busy === `apply:${run.id}` || run.status === "waiting" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <CheckCircle2 className="size-4" />
              )}
              Apply upgrade
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={run.status !== "applied" || !run.backup || busy !== ""}
              title={
                run.status !== "applied"
                  ? "Nothing of it is in FRIDAY"
                  : run.backup
                    ? undefined
                    : "No backup was kept"
              }
              onClick={() => desk.rollback(run)}
            >
              <RotateCcw className="size-4" /> Roll back
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={run.status !== "applied"}
              title={run.status === "applied" ? undefined : "Apply it first"}
              onClick={onBuild}
            >
              <HardDriveDownload className="size-4" /> Build EXE of this version
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={going || run.status === "waiting"}
              title="Takes the run off this list. What it applied stays."
              onClick={() => desk.forget(run)}
            >
              <Trash2 className="size-4" /> Forget this run
            </Button>
          </div>
        </HudPanel>

        <div className="space-y-4">
          <HudPanel
            title="Issues & auto-fixes"
            icon={Bug}
            hint={
              run.findings.length
                ? `${run.findings.filter((f) => f.fixed).length} of ${run.findings.length} repaired`
                : "none"
            }
          >
            {run.findings.length ? (
              <ul className="max-h-80 space-y-2 overflow-auto">
                {run.findings.map((finding) => (
                  <li
                    key={finding.id}
                    className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2"
                  >
                    <Bug
                      aria-label={finding.level}
                      className={cn(
                        "mt-0.5 size-3.5",
                        finding.level === "error"
                          ? "text-destructive"
                          : finding.level === "warn"
                            ? "text-warning"
                            : "text-muted-foreground",
                      )}
                    />
                    <div className="min-w-0">
                      <p className="break-words text-xs text-foreground">{finding.message}</p>
                      <p className="break-words text-meta-sm text-muted-foreground">
                        {finding.file}: {finding.fix}
                      </p>
                    </div>
                    {finding.fixed ? (
                      <StatusPill label="fixed" tone="accent" />
                    ) : finding.repair ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7"
                        disabled={going || busy !== ""}
                        onClick={() => desk.fix(run, finding.id)}
                      >
                        <Wrench className="size-3.5" /> fix now
                      </Button>
                    ) : (
                      <StatusPill label="yours to fix" tone="muted" />
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                {going ? "Still reading…" : "No faults were found in the files."}
              </p>
            )}
          </HudPanel>
          <HudPanel
            title="Recognised languages"
            icon={FileCode}
            hint={`${run.languages.length} kinds`}
          >
            {run.languages.slice(0, 6).map((row) => (
              <MetricBar
                key={row.lang}
                label={`${row.label} · ${row.files} files`}
                value={row.share}
              />
            ))}
          </HudPanel>
        </div>
      </div>

      <HudPanel
        title="Placement map"
        hint={
          run.placements.length
            ? `${run.placements.length} files${code ? `, ${code} of FRIDAY's own code or settings` : ""}`
            : "not worked out yet"
        }
      >
        {run.placements.length ? (
          <DataTable
            step={20}
            columns={["From", "Into FRIDAY", "Why", "Kind"]}
            rows={run.placements.map((place) => [
              <span key="f" className="break-all text-meta text-muted-foreground">
                {place.from}
              </span>,
              <span key="t" className="break-all text-meta text-primary">
                {place.to}
              </span>,
              <span key="r" className="text-xs text-muted-foreground">
                {place.reason}
              </span>,
              <StatusPill
                key="k"
                label={place.kind}
                tone={place.kind === "code" ? "warning" : "primary"}
              />,
            ])}
          />
        ) : (
          <p className="text-xs text-muted-foreground">It is made when the files were read.</p>
        )}
      </HudPanel>
      <HudPanel title="Upgrade log" hint={`${run.log.length} lines`}>
        <pre
          tabIndex={0}
          aria-label="Upgrade log"
          className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 text-data leading-relaxed text-muted-foreground"
        >
          {run.log.join("\n")}
        </pre>
      </HudPanel>
    </>
  );
}
