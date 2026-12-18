import { useState } from "react";
import { Pause, Play, X } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import {
  isJobActive,
  jobName,
  models as engine,
  type Job,
  type TransferActionResult,
} from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

function phaseTone(phase: Job["phase"]) {
  if (phase === "Failed") return "destructive" as const;
  if (phase === "Cancelled" || phase === "Queued") return "muted" as const;
  if (phase === "Done") return "accent" as const;
  return "primary" as const;
}

/** Only downloads and updates can be paused or resumed; a removal or a benchmark has no partial file. */
const isTransfer = (job: Job) => job.kind === "download" || job.kind === "update";

/** How many finished-badly rows stay listed, so a failed or cancelled download can be resumed. */
const KEPT_ENDED = 5;

/** The rows the queue lists: running, paused, and the latest failed or cancelled downloads. */
export function queueJobs(jobs: readonly Job[]): Job[] {
  const live = jobs.filter((j) => isJobActive(j.phase));
  const ended = jobs
    .filter((j) => (j.phase === "Failed" || j.phase === "Cancelled") && isTransfer(j))
    .slice(-KEPT_ENDED);
  return [...live, ...ended];
}

/** What a row can do now. */
export function queueActions(job: Job) {
  const ended = job.phase === "Failed" || job.phase === "Cancelled";
  const transfer = isTransfer(job);
  return {
    pause: transfer && isJobActive(job.phase) && !job.paused,
    resume: transfer && (job.paused === true || ended),
    cancel: isJobActive(job.phase),
  };
}

function QueueRow({ job }: { job: Job }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const can = queueActions(job);
  const hasDesktop = Boolean(desktopApi()?.transferModel);
  const label = jobName(job);

  async function run(action: () => Promise<TransferActionResult>) {
    setBusy(true);
    setNote(null);
    try {
      const res = await action();
      if (!res.ok) setNote(res.error ?? "that did not work");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li
      data-transfer-row={job.id}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <StatusPill
            label={job.paused ? "Paused" : job.phase}
            tone={job.paused ? "warning" : phaseTone(job.phase)}
          />
          <span className="truncate text-sm">{label}</span>
        </div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${job.progress}%`, boxShadow: "0 0 8px currentColor" }}
          />
        </div>
        <p className="mt-1 truncate text-meta-sm text-muted-foreground">{job.detail}</p>
      </div>
      <div className="flex items-center gap-1">
        {can.pause ? (
          <Button
            size="sm"
            variant="ghost"
            data-no-icon=""
            title={
              hasDesktop
                ? "Pause keeps the partial file"
                : "Pause keeps the partial file. Pausing needs the desktop app."
            }
            aria-label={`Pause ${jobName(job)}`}
            disabled={busy || !hasDesktop}
            onClick={() => run(() => engine.pauseTransfer(job.id))}
          >
            <Pause className="size-4" aria-hidden />
            Pause
          </Button>
        ) : null}
        {can.resume ? (
          <Button
            size="sm"
            variant="ghost"
            data-no-icon=""
            title="Resume continues from the partial file"
            aria-label={`Resume ${jobName(job)}`}
            disabled={busy}
            onClick={() => run(() => engine.resumeTransfer(job.id))}
          >
            <Play className="size-4" aria-hidden />
            Resume
          </Button>
        ) : null}
        {can.cancel ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Cancel download: ${jobName(job)}`}
            title="Cancel download"
            disabled={busy}
            onClick={() => run(() => engine.cancelTransfer(job.id))}
          >
            <X className="size-4" />
          </Button>
        ) : null}
      </div>
      {note ? (
        <p role="status" className="col-span-full text-meta-sm text-destructive">
          {note}
        </p>
      ) : null}
    </li>
  );
}

/**
 * Downloads and installs: running, paused, failed or cancelled, each with Pause, Resume and Cancel. It lives in
 * the Activity popover only (ActivityPopover.tsx); no other block lists transfers.
 */
export function TransferQueue() {
  const { state } = useModelsPage();
  const jobs = queueJobs(state.jobs);
  return (
    <section aria-label="Transfer queue" data-transfer-queue="" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-meta font-semibold uppercase tracking-wide text-muted-foreground">
          Transfer queue
        </h3>
        <span className="text-meta text-muted-foreground">
          {jobs.length === 0 ? "none" : `${jobs.filter((j) => isJobActive(j.phase)).length} active`}
        </span>
      </div>
      {jobs.length === 0 ? (
        <p className="text-sm text-muted-foreground">No downloads are running.</p>
      ) : (
        <ul className="max-h-64 space-y-3 overflow-y-auto">
          {jobs.map((job) => (
            <QueueRow key={job.id} job={job} />
          ))}
        </ul>
      )}
    </section>
  );
}
