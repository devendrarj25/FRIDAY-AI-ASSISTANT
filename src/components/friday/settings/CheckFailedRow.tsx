/**
 * "Last check failed: <reason> - Retry (next automatic try at <time>)". Driven by what main saved about the last failed
 * check, so it is right after leaving and reopening Settings and after a restart. Retry runs the check again now.
 */
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CheckFailure } from "@/lib/friday/update-store";

const clock = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function CheckFailedRow({
  failure,
  disabled,
  onRetry,
}: {
  failure: CheckFailure;
  disabled?: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="mt-3 flex flex-wrap items-center gap-2 rounded-surface border border-warning/40 bg-warning/5 p-3 text-xs"
    >
      <span className="min-w-0 break-words text-warning">
        Last check failed: {failure.error}
        {failure.at ? ` (${clock(failure.at)})` : ""}
      </span>
      <Button
        size="sm"
        variant="outline"
        aria-label="Retry the update check now"
        disabled={disabled === true}
        onClick={onRetry}
      >
        <RefreshCw className="size-4" /> Retry
      </Button>
      {failure.nextRetryAt ? (
        <span className="text-muted-foreground">
          Next automatic try at {clock(failure.nextRetryAt)}
        </span>
      ) : null}
    </div>
  );
}
