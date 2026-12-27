import { Button } from "@/components/ui/button";
import { QUICK_JOBS } from "@/lib/friday/models-chat";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsJump } from "../use-models-jump";
import { useModelsPage } from "../use-models-page";

/**
 * Jobs row of Answering chat now: which jobs have a model of their own, in one line, and the way to Task routing, where
 * every job is set. A job is a preference: the router still applies the mode and both firewalls.
 */
export function JobChips() {
  const { state } = useModelsPage();
  const jump = useModelsJump();
  const set = QUICK_JOBS.flatMap((job) => {
    const id = state.routing[job.id];
    return id ? [`${job.label.split(" ")[0]} - ${engine.specOf(id)?.name ?? id}`] : [];
  });
  return (
    <div className="flex flex-wrap items-center gap-2" data-chat-jobs="">
      <p className="min-w-0 flex-1 text-sm text-foreground">
        {set.length === 0
          ? "Every job is automatic."
          : `${set.join(", ")}${set.length < QUICK_JOBS.length ? ", others automatic" : ""}.`}
      </p>
      <Button variant="link" size="sm" onClick={() => jump({ section: "chat", open: "jobs" })}>
        Edit all jobs
      </Button>
    </div>
  );
}
