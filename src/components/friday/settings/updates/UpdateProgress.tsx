/**
 * The one live progress of an update: the stages (download, verify, back up, install, relaunch), the numbers of the
 * transfer (bytes, speed, time left, source, pieces) and a bar. Used by the alerts above every tab and by the folder
 * update's steps. Reads the shared update store; it owns no timer.
 */
import { CircleDashed, CircleCheck, Loader } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeTransfer, type UpdateDownloadProgress } from "@/lib/friday/github-updates";
import type { UpdatePhase } from "@/lib/friday/update-store";
import { UPDATE_STAGES, sourceLine, stageOf } from "./shared";

export function UpdateProgress({
  progress,
  phase,
  active,
  onCancel,
  onDismiss,
}: {
  progress: UpdateDownloadProgress | null;
  phase: UpdatePhase;
  active: boolean;
  onCancel?: () => void;
  onDismiss?: () => void;
}) {
  if (!progress) return null;
  const stage = stageOf(phase);
  const percent = typeof progress.percent === "number" ? progress.percent : undefined;
  const transfer = describeTransfer(progress);
  const from = sourceLine(progress);
  return (
    <div className="rounded-surface border border-border/60 bg-background/40 p-3 text-xs">
      <ol className="mb-2 flex flex-wrap gap-x-4 gap-y-1" aria-label="Update stages">
        {UPDATE_STAGES.map((name, at) => (
          <li
            key={name}
            className={
              at === stage ? "text-foreground" : at < stage ? "text-primary" : "text-muted-foreground"
            }
            {...(at === stage ? { "aria-current": "step" as const } : {})}
          >
            <span className="inline-flex items-center gap-1">
              {at < stage ? (
                <CircleCheck className="size-3.5" aria-hidden="true" />
              ) : at === stage ? (
                <Loader className="size-3.5" aria-hidden="true" />
              ) : (
                <CircleDashed className="size-3.5" aria-hidden="true" />
              )}
              {name}
            </span>
          </li>
        ))}
      </ol>
      <p className="text-foreground" aria-live="polite">
        {progress.phase}
        {percent !== undefined ? ` · ${percent}%` : ""}
      </p>
      {transfer ? <p className="mt-0.5 text-muted-foreground">{transfer}</p> : null}
      {from ? <p className="mt-0.5 text-muted-foreground">{from}</p> : null}
      <div
        role="progressbar"
        aria-label="Update progress"
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent !== undefined ? { "aria-valuenow": Math.round(percent) } : {})}
        aria-valuetext={[progress.phase, transfer].filter(Boolean).join(", ")}
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-border/60"
      >
        {/* Unknown size: a full, calm bar instead of a fake percentage. */}
        <div
          className={percent === undefined ? "h-full w-full bg-primary/40" : "h-full bg-primary transition-all"}
          style={percent === undefined ? undefined : { width: `${Math.max(2, percent)}%` }}
        />
      </div>
      {active && onCancel ? (
        <Button size="sm" variant="ghost" className="mt-2" onClick={onCancel}>
          Cancel download
        </Button>
      ) : !active && onDismiss ? (
        <Button size="sm" variant="ghost" className="mt-2" onClick={onDismiss}>
          Dismiss
        </Button>
      ) : null}
    </div>
  );
}
