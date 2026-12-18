import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LiveBadge } from "@/components/friday/PageStates";
import {
  formatTokens,
  modelLive,
  modelLivePageStatus,
  useModelLive,
} from "@/lib/friday/model-live";
import { LiveNotReady } from "./LiveNotReady";
import { ModelPanel } from "./ModelPanel";

/**
 * Block "usage" (Limits > Manage): what has been used so far, counts only (no prompt text is kept), with the
 * one place to reset the counts. Says loading, offline or error with Retry until a read really succeeded.
 */
export function UsageSpend() {
  const live = useModelLive();
  const status = modelLivePageStatus(live);
  return (
    <ModelPanel
      title="Usage and spend"
      hint="counts only, no prompt text is kept"
      actions={
        <>
          <LiveBadge
            at={live.loaded ? live.at : null}
            everyMs={30_000}
            offline={live.offline}
            error={live.error}
          />
          {status === "ready" ? (
            <Button
              size="sm"
              variant="ghost"
              title="Reset all usage counts"
              aria-label="Reset all usage counts"
              onClick={() => modelLive.reset()}
            >
              <RotateCcw className="size-3.5" />
            </Button>
          ) : null}
        </>
      }
    >
      {status === "ready" ? (
        <>
          <p className="text-sm" data-usage-totals="">
            {live.totals.requests} requests · ≈ {formatTokens(live.totals.tokens)} tokens in total
          </p>
          <p className="mt-1 text-note text-muted-foreground">
            Tokens are counted from text length (about four characters each) unless the provider
            reports its own number.
          </p>
        </>
      ) : (
        <LiveNotReady status={status} error={live.error} />
      )}
    </ModelPanel>
  );
}
