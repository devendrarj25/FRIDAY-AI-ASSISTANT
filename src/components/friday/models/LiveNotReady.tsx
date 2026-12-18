import { LoadingState } from "@/components/friday/ui";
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
        <ErrorState error="no desktop bridge" />
      )}
    </div>
  );
}
