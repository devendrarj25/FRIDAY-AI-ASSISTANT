/**
 * What is true right now, above every tab so it never jumps and is never hidden by the tab chosen: another update
 * holds the lock, this PC is offline, the last check failed, a transfer is running, an install failed (with Retry and
 * the way back to the data saved before it). Nothing here says "updated" until the new version answers.
 */
import { RefreshCw, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CheckFailedRow } from "@/components/friday/settings/CheckFailedRow";
import { githubCancelDownload } from "@/lib/friday/github-updates";
import { updateStore } from "@/lib/friday/update-store";
import { UpdateProgress } from "./UpdateProgress";
import { when } from "./shared";
import { useUpdates } from "./UpdatesContext";

export function UpdateAlerts() {
  const c = useUpdates();
  const { desktop, blocked, locked, stored, checkError, installError, offline } = c;
  // A used-up API limit is not "offline": it has a reset time, and the github.com pages answer meanwhile.
  const limited = c.rateLimited === true;
  const limitedText = `GitHub's API limit is used up${c.rateLimitedUntil ? ` until ${when(c.rateLimitedUntil)}` : " for now"}, and the github.com pages did not answer either. `;
  return (
    <div className="space-y-3 empty:hidden">
      {c.lockHolder ? (
        <p
          role="status"
          className="rounded-surface border border-warning/40 bg-warning/5 p-3 text-xs text-warning"
        >
          Another update is running ({c.lockHolder}: npm run update:root, an assistant or a second
          window). The buttons that change files are off until it ends; nothing is lost.
        </p>
      ) : null}
      {checkError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-surface border border-warning/40 bg-warning/5 p-3 text-xs"
        >
          <span className="text-warning">
            {offline
              ? "FRIDAY cannot reach GitHub right now (this PC looks offline). "
              : limited
                ? limitedText
                : "The last check did not finish: "}
            {checkError}
          </span>
          <Button size="sm" variant="outline" disabled={!desktop || locked} onClick={() => c.checkNow()}>
            <RefreshCw className="size-4" /> Retry
          </Button>
        </div>
      ) : offline && !installError ? (
        <p role="status" className="text-xs text-muted-foreground">
          Offline — FRIDAY keeps working; Check for updates is available once the network is back.
        </p>
      ) : limited && !installError ? (
        <p role="status" className="text-xs text-muted-foreground">
          {limitedText}FRIDAY keeps working; a token (Repository and token) raises the limit from 60 to 5,000 requests an hour.
        </p>
      ) : null}

      {stored.lastFailure && !checkError ? (
        <CheckFailedRow
          failure={stored.lastFailure}
          disabled={!desktop || locked}
          onRetry={() => c.checkNow()}
        />
      ) : null}

      {installError ? (
        <div role="alert" className="space-y-2 rounded-surface border border-warning/40 bg-warning/5 p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-warning">{installError}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!desktop || blocked || (!c.lastBuild && !c.lastAction)}
              onClick={() =>
                c.run("retry-install", async () => {
                  if (c.lastAction?.kind === "unified") await c.applyUnified(c.lastAction.update);
                  else if (c.lastAction?.kind === "release")
                    await c.installRelease(c.lastAction.release, c.lastAction.asset);
                  else if (c.lastAction?.kind === "bundle") await c.downloadBundle(c.lastAction.bundle);
                  else if (c.lastBuild) await c.installBuild(c.lastBuild);
                })
              }
            >
              <RefreshCw className="size-4" /> Retry
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                // Dismiss hides this message only: the way back to the saved data stays until it is used.
                c.setInstallError(null);
                if (c.pipeline === "failed") c.setPipeline("idle");
              }}
            >
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}

      {c.offerBackup ? (
        <div className="flex flex-wrap items-center gap-2 rounded-surface border border-border/60 p-3 text-xs">
          <span className="text-muted-foreground">
            The last update did not start. Your data from before it is saved.
          </span>
          <Button
            size="sm"
            disabled={!desktop || blocked}
            onClick={() => c.restoreBackup(c.offerBackup?.backup ?? null)}
          >
            <RotateCcw className="size-4" /> Restore my data from before the update
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!desktop || blocked}
            onClick={() => c.runPreviousInstaller()}
          >
            Run the previous installer
          </Button>
          <Button size="sm" variant="ghost" onClick={() => c.setOfferBackup(null)}>
            Hide this offer
          </Button>
        </div>
      ) : null}

      {c.progress && !installError ? (
        <UpdateProgress
          progress={c.progress}
          phase={stored.phase}
          active={c.pipeline === "downloading" && stored.applying}
          onCancel={() => {
            void githubCancelDownload();
            toast.message("Download stopped. What arrived is kept; Retry continues from it.");
          }}
          onDismiss={() => updateStore.clearProgress()}
        />
      ) : null}
    </div>
  );
}
