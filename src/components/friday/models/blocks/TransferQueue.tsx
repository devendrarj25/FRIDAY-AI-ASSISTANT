import { X } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { ModelPanel } from "../ModelPanel";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import { jobName, models as engine, type Job } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

function phaseTone(phase: Job["phase"]) {
  if (phase === "Failed") return "destructive" as const;
  if (phase === "Cancelled" || phase === "Queued") return "muted" as const;
  if (phase === "Done") return "accent" as const;
  return "primary" as const;
}

/** Downloads and installs that are running now, with Pause and Cancel. */
export function TransferQueue() {
  const { activeJobs } = useModelsPage();
  if (activeJobs.length === 0) return null;
  return (
    <ModelPanel title="Transfer queue" hint={`${activeJobs.length} active`}>
      <div className="space-y-3">
        {activeJobs.map((job) => (
          <div key={job.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <StatusPill label={job.phase} tone={phaseTone(job.phase)} />
                <span className="truncate text-sm">{jobName(job)}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${job.progress}%`, boxShadow: "0 0 8px currentColor" }}
                />
              </div>
              <p className="mt-1 truncate text-meta-sm text-muted-foreground">{job.detail}</p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              title="Pause keeps the partial file"
              aria-label={`Pause ${job.modelId}`}
              onClick={() => desktopApi()?.transferModel?.(job.id, "pause")}
            >
              Pause
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Cancel download"
              title="Cancel download"
              onClick={() => engine.cancel(job.id)}
            >
              <X className="size-4" />
            </Button>
          </div>
        ))}
      </div>
    </ModelPanel>
  );
}
