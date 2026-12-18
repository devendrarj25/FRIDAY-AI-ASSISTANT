import { useMemo } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { modelById, modelCatalog, providerById } from "@/lib/friday/model-catalog";
import { jobModelOptions, QUICK_JOBS } from "@/lib/friday/models-chat";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsJump } from "../use-models-jump";
import { useModelsPage } from "../use-models-page";

/**
 * Jobs row of Answering chat now: one compact select per quick job (Coding, Research, Reasoning, Vision, Fast). Each
 * writes the same assignment the Task routing block writes (`models.assign`), so the chip and the row are two views of one
 * value. Automatic clears it. A job is a preference: the router still applies the mode and both firewalls.
 */
export function JobChips() {
  const { state, statuses } = useModelsPage();
  const jump = useModelsJump();
  const options = useMemo(() => {
    const out = new Map<string, ReturnType<typeof jobModelOptions>>();
    for (const job of QUICK_JOBS) {
      out.set(
        job.id,
        jobModelOptions(job, modelCatalog, (id) => statuses.get(id) ?? engine.statusOf(id)),
      );
    }
    return out;
  }, [statuses]);

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Jobs">
      {QUICK_JOBS.map((job) => {
        const current = state.routing[job.id] ?? "";
        const choices = options.get(job.id) ?? [];
        const missing = current && !choices.some((m) => m.id === current);
        return (
          <label
            key={job.id}
            title={job.hint}
            className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-ctl border border-border bg-surface pl-2.5 pr-1 text-meta text-muted-foreground focus-within:border-primary/50"
          >
            <span className="shrink-0">{job.label.split(" ")[0]}</span>
            <select
              aria-label={`Quick model for ${job.label}`}
              value={current}
              onChange={(event) => {
                const id = event.target.value || null;
                engine.assign(job.id, id);
                toast.success(
                  `${job.label}: ${id ? (modelById.get(id)?.name ?? id) : "Automatic"}. Privacy and billing rules still apply.`,
                );
              }}
              className="max-w-[11rem] truncate bg-transparent font-mono text-meta text-foreground outline-none"
            >
              <option value="">Automatic</option>
              {missing ? (
                <option value={current}>
                  {modelById.get(current)?.name ?? current} (not available)
                </option>
              ) : null}
              {choices.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({providerById.get(m.provider)?.name})
                </option>
              ))}
            </select>
          </label>
        );
      })}
      <Button
        variant="link"
        size="sm"
        onClick={() => jump({ section: "chat", open: "jobs" })}
        className="ml-auto"
      >
        Edit all jobs
      </Button>
    </div>
  );
}
