/**
 * FRIDAY writing a tool, live from the one forge store: a run started here, in chat or by voice shows the same steps.
 * With `toolId` only a run that changes that tool is shown.
 */
import { Loader2 } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import type { ToolForgeRun } from "@/lib/friday/brain/tool-forge";
import { isForging, useForgeRuns } from "./use-forging";

const STAGE: Record<ToolForgeRun["stage"], string> = {
  planning: "Planning",
  writing: "Writing",
  verifying: "Testing",
  installing: "Installing",
  done: "Done",
  failed: "Failed",
};

export function ToolForgeProgress({ toolId }: { toolId?: string }) {
  const runs = useForgeRuns();
  const mine = toolId ? runs.filter((r) => r.repairOf?.id === toolId) : runs;
  const run = mine.find(isForging) ?? mine[0];
  if (!run) return null;
  const going = isForging(run);
  return (
    <div
      className="space-y-1.5 rounded-ctl border border-border/60 bg-background p-2 text-note"
      role="log"
      aria-live="polite"
      aria-label="How the tool is being written"
    >
      <p className="flex flex-wrap items-center gap-2">
        {going ? (
          <Loader2 className="size-3.5 animate-spin text-primary" aria-hidden="true" />
        ) : null}
        <StatusPill
          label={run.awaitingApproval ? "Waiting for you" : STAGE[run.stage]}
          tone={
            run.stage === "failed"
              ? "destructive"
              : run.stage === "done"
                ? "accent"
                : run.awaitingApproval
                  ? "warning"
                  : "primary"
          }
        />
        <span className="min-w-0 flex-1 break-words text-foreground">{run.goal}</span>
        {run.attempts > 1 ? (
          <span className="text-muted-foreground">try {run.attempts}</span>
        ) : null}
      </p>
      <ol className="max-h-40 space-y-0.5 overflow-y-auto font-mono">
        {run.log.map((line, i) => (
          <li
            key={`${line.at}-${i}`}
            className={line.ok ? "text-muted-foreground" : "break-words text-destructive"}
          >
            {line.ok ? "ok" : "fail"} — {line.text}
          </li>
        ))}
      </ol>
    </div>
  );
}
