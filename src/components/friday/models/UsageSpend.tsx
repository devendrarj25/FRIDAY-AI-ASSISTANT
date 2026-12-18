import { useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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

const TOP = 5;

/**
 * Block "usage" (Limits > Manage): what has been used so far, counts only (no prompt text is kept), the models used
 * most, and the one place to reset the counts (it asks first). Says loading, offline or error with Retry until a read
 * really succeeded, and a reset that failed says so.
 */
export function UsageSpend() {
  const live = useModelLive();
  const status = modelLivePageStatus(live);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resetCounts = async () => {
    try {
      await modelLive.reset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const top = Object.values(live.byId)
    .filter((row) => row.requests > 0)
    .sort((a, b) => b.promptTokens + b.completionTokens - (a.promptTokens + a.completionTokens))
    .slice(0, TOP);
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
              onClick={() => {
                setError(null);
                setConfirm(true);
              }}
            >
              <RotateCcw className="size-3.5" />
            </Button>
          ) : null}
        </>
      }
    >
      {status === "ready" ? (
        <div className="space-y-2">
          <p className="text-sm" data-usage-totals="">
            {live.totals.requests} requests · ≈ {formatTokens(live.totals.tokens)} tokens in total
            {live.totals.todayTokens > 0 ? ` · ${formatTokens(live.totals.todayTokens)} today` : ""}
          </p>
          {top.length > 0 ? (
            <ul
              aria-label="Most used models"
              className="space-y-0.5 text-meta text-muted-foreground"
            >
              {top.map((row) => (
                <li key={row.modelId} className="flex flex-wrap gap-x-3">
                  <span className="min-w-0 flex-1 truncate text-foreground" title={row.modelId}>
                    {row.modelId}
                  </span>
                  <span>{row.requests} requests</span>
                  <span>≈ {formatTokens(row.promptTokens + row.completionTokens)} tokens</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-meta text-muted-foreground">
              Nothing has been counted since the last reset.
            </p>
          )}
          <p className="text-note text-muted-foreground">
            Tokens are counted from text length (about four characters each) unless the provider
            reports its own number.
          </p>
          {error ? (
            <p role="alert" className="text-meta text-destructive">
              The counts were not reset: {error}
            </p>
          ) : null}
        </div>
      ) : (
        <LiveNotReady status={status} error={live.error} />
      )}

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset all usage counts?</AlertDialogTitle>
            <AlertDialogDescription>
              Every request and token count on this page goes back to zero. Your chats and settings
              are not touched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the counts</AlertDialogCancel>
            <AlertDialogAction onClick={() => void resetCounts()}>Reset counts</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ModelPanel>
  );
}
