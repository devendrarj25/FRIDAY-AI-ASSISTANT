import { RotateCcw, WifiOff } from "lucide-react";
import { ActionButton, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { modelLive, type modelLivePageStatus } from "@/lib/friday/model-live";

/**
 * What a live-router block shows until a read really succeeded: loading, the error with a named Retry, or
 * offline. Counts and "no model used yet" never appear in these states, so a zero is never a guess.
 */
export function LiveNotReady({
  status,
  error,
}: {
  status: Exclude<ReturnType<typeof modelLivePageStatus>, "ready">;
  error: string | null;
}) {
  return (
    <div data-models-live-state={status}>
      {status === "loading" ? (
        <LoadingState />
      ) : status === "error" ? (
        <ErrorState error={error} onRetry={() => void modelLive.refresh()} />
      ) : (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-surface border border-warning/40 bg-warning/10 px-3 py-2 text-meta text-warning"
        >
          <WifiOff className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            Live numbers come from the FRIDAY desktop app, which is not connected. Nothing is
            counted until it is.
          </span>
          <ActionButton
            icon={RotateCcw}
            label="Retry"
            labelMode="inline"
            title="Ask the desktop app again"
            onClick={() => void modelLive.refresh()}
          />
        </div>
      )}
    </div>
  );
}
