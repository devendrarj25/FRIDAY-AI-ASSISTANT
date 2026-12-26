/** Queue & Activity: what runs, waits for a yes and just ended, beside the installer log or the install history. */
import { useEffect, useRef, useState } from "react";
import { History, Minus, Pause, Play, Plus, RefreshCw, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, MetricBar, StatusPill } from "@/components/friday/ui";
import { formatEta, installer, type Job } from "@/lib/friday/installer-engine";
import { phaseTone, queueRate } from "@/lib/friday/installer-sections";
import type { InstallPage } from "./use-install-page";

const logTone = {
  info: "text-muted-foreground",
  ok: "text-success",
  warn: "text-warning",
  error: "text-destructive",
} as const;

export function InstallQueue({ page }: { page: InstallPage }) {
  const { state, activeJobs, waitingJobs, finishedJobs, reviewJob, follow, setFollow } = page;
  const [showHistory, setShowHistory] = useState(false);
  const logRef = useRef<HTMLUListElement | null>(null);
  useEffect(() => {
    if (!follow) return;
    const el = logRef.current;
    if (el) el.scrollTop = 0;
  }, [state.log, follow]);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <HudPanel
        title="Install Queue"
        hint={`${activeJobs.length} active · ${queueRate(state.concurrency, installer.parallelSupported())}`}
        actions={
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-note"
              onClick={() => installer.setPaused(!state.paused)}
            >
              {state.paused ? <Play className="size-3" /> : <Pause className="size-3" />}
              {state.paused ? "Resume" : "Pause"}
            </Button>
            <ConcurrencyStepper
              value={state.concurrency}
              supported={installer.parallelSupported()}
            />
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-note"
              disabled={finishedJobs.length === 0}
              title={
                finishedJobs.length === 0
                  ? "Nothing has finished yet"
                  : "Take the finished jobs off this list; the history keeps them"
              }
              onClick={() => installer.clearFinished()}
            >
              Clear
            </Button>
          </div>
        }
      >
        {activeJobs.length === 0 && waitingJobs.length === 0 && finishedJobs.length === 0 ? (
          <EmptyState title="Queue idle. Install, update or repair a package to start a job." />
        ) : (
          <ul className="space-y-3">
            {activeJobs.map((job) => (
              <JobRow key={job.id} job={job} />
            ))}
            {waitingJobs.map((job) => (
              <li
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-warning/40 bg-warning/5 px-2 py-1.5"
              >
                <span className="min-w-0 text-xs text-foreground">
                  {job.pkg} <span className="label-xs text-muted-foreground">{job.action}</span>
                  <span className="block text-muted-foreground">
                    {job.reason ?? "FRIDAY waits for your OK before it changes this PC"}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <StatusPill label={job.phase} tone={phaseTone(job.phase)} />
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-note"
                    title="Read what changes on this PC, then give your OK"
                    onClick={() => reviewJob(job)}
                  >
                    <ShieldCheck className="size-3" /> Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-note text-muted-foreground"
                    title="Say no: nothing runs and nothing changes"
                    onClick={() => {
                      if (installer.decline(job.id))
                        toast(`${job.pkg} · ${job.action} not approved`);
                    }}
                  >
                    Decline
                  </Button>
                </div>
              </li>
            ))}
            {finishedJobs.map((job) => (
              <li
                key={job.id}
                className="flex items-center justify-between gap-2 rounded-ctl border border-border/50 px-2 py-1.5"
              >
                <span className="min-w-0 truncate text-xs text-foreground">
                  {job.pkg}{" "}
                  <span className="text-muted-foreground">
                    ·{" "}
                    {job.phase === "Manual"
                      ? `by hand: ${job.reason ?? job.detail}`
                      : (job.error ?? job.reason ?? job.detail)}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <StatusPill
                    label={job.phase === "Manual" ? "Manual step" : job.phase}
                    tone={phaseTone(job.phase)}
                  />
                  {job.phase !== "Done" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-note"
                      onClick={() => installer.retry(job.id)}
                    >
                      <RefreshCw className="size-3" /> Retry
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </HudPanel>
      <HudPanel
        title={showHistory ? "Install History" : "Installer Log"}
        hint={showHistory ? `${state.history.length} events` : `${state.log.length} lines`}
        actions={
          <div className="flex items-center gap-1">
            {!showHistory ? (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-note"
                title="Keep the newest log line in view"
                onClick={() => setFollow((value) => !value)}
              >
                {follow ? <Pause className="size-3" /> : <Play className="size-3" />}
                {follow ? "Pause follow" : "Follow"}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-note"
              onClick={() => setShowHistory((v) => !v)}
            >
              <History className="size-3" /> {showHistory ? "Show log" : "Show history"}
            </Button>
          </div>
        }
      >
        {showHistory ? (
          state.history.length === 0 ? (
            <EmptyState title="No install history yet." />
          ) : (
            <ul className="max-h-80 space-y-1 overflow-y-auto text-data">
              {state.history.map((h) => (
                <li key={h.id} className="flex gap-2">
                  <span className="text-muted-foreground">
                    {new Date(h.at).toLocaleTimeString()}
                  </span>
                  <span className="uppercase text-primary/80">{h.action.padEnd(9, " ")}</span>
                  <span className="text-foreground/90">{h.pkg}</span>
                  <span className="text-muted-foreground">
                    {h.from ?? "—"} → {h.to ?? "—"}
                  </span>
                  <span
                    className={
                      h.result === "success"
                        ? "text-success"
                        : h.result === "failed"
                          ? "text-destructive"
                          : "text-warning"
                    }
                  >
                    {h.result}
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : state.log.length === 0 ? (
          <EmptyState title="The installer log is empty." />
        ) : (
          <ul ref={logRef} className="max-h-80 space-y-1 overflow-y-auto text-data">
            {state.log.map((l) => (
              <li key={l.id} className="flex gap-2">
                <span className="text-muted-foreground">{l.at}</span>
                <span className={`uppercase ${logTone[l.level]}`}>{l.level.padEnd(5, " ")}</span>
                <span className="text-foreground/90">{l.line}</span>
              </li>
            ))}
          </ul>
        )}
      </HudPanel>
    </div>
  );
}

function JobRow({ job }: { job: Job }) {
  return (
    <li className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-sm text-foreground">
          {job.pkg}
          <span className="ml-2 label-xs text-muted-foreground">{job.action}</span>
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <span className="text-meta-sm text-muted-foreground">
            {job.phase === "Downloading" ? formatEta(job.etaSeconds) : ""}
          </span>
          <StatusPill label={job.phase} tone={phaseTone(job.phase)} />
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-note text-muted-foreground"
            aria-label="Cancel this install"
            title="Cancel this install"
            onClick={() => installer.cancel(job.id)}
          >
            <X className="size-3" />
          </Button>
        </div>
      </div>
      <MetricBar
        label={job.detail}
        value={Math.round(job.progress)}
        tone={
          job.phase === "Verifying" ? "accent" : job.phase === "Failed" ? "destructive" : "primary"
        }
      />
    </li>
  );
}

/**
 * How many installers run side by side. The desktop runs one at a time on purpose (Windows installers and winget
 * cannot share), so the stepper is shown but locked there; the preview engine allows 1 to 6.
 */
function ConcurrencyStepper({ value, supported }: { value: number; supported: boolean }) {
  const lockedWhy = "The desktop runs one installer at a time (Windows installers cannot share)";
  return (
    <span className="flex items-center gap-0.5" role="group" aria-label="Parallel jobs">
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-1.5 text-note"
        aria-label="Fewer parallel jobs"
        title={supported ? "Fewer parallel jobs" : lockedWhy}
        disabled={!supported || value <= 1}
        onClick={() => installer.setConcurrency(Math.max(1, value - 1))}
      >
        <Minus className="size-3" />
      </Button>
      <span
        className="min-w-[1.5rem] text-center font-mono text-note text-foreground"
        title={supported ? undefined : lockedWhy}
      >
        {supported ? value : 1}
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-1.5 text-note"
        aria-label="More parallel jobs"
        title={supported ? "More parallel jobs" : lockedWhy}
        disabled={!supported || value >= 6}
        onClick={() => installer.setConcurrency(Math.min(6, value + 1))}
      >
        <Plus className="size-3" />
      </Button>
    </span>
  );
}
