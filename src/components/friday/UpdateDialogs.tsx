/**
 * The three notices of an update, mounted once in the shell so they show on any page: "Updating FRIDAY" while an
 * install runs (download, verify, back up, hand over, close), "Update complete" once after the restart, and a failed
 * start with the way back. They read one store (update-store) fed by main's events and its saved state.
 */
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  describeTransfer,
  githubCancelDownload,
  githubRollback,
  githubRunPreviousInstaller,
} from "@/lib/friday/github-updates";
import {
  PHASE_LABEL,
  STEPS_BY_MODE,
  overallPercent,
  updateStore,
  useUpdateStore,
  type UpdateOutcome,
  type UpdateStoreState,
} from "@/lib/friday/update-store";

export function UpdatingBody({ state }: { state: UpdateStoreState }) {
  const source = state.mode === "source";
  const steps = STEPS_BY_MODE[state.mode];
  const pct = overallPercent(state.progress, state.phase, state.mode);
  const detail = describeTransfer(state.progress);
  const at = steps.indexOf(state.phase);
  const label = PHASE_LABEL[state.phase];
  return (
    <div className="space-y-3">
      <div
        role="progressbar"
        aria-label="Updating FRIDAY"
        aria-valuemin={0}
        aria-valuemax={100}
        {...(pct !== null ? { "aria-valuenow": pct } : {})}
        aria-valuetext={`${label}${pct !== null ? `, ${pct} percent` : ""}${detail ? `, ${detail}` : ""}`}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={`h-full rounded-full bg-primary transition-transform duration-300 ${pct === null ? "w-1/3 animate-pulse" : "w-full origin-left"}`}
          style={
            pct === null
              ? undefined
              : { transform: `scaleX(${Math.max(0, Math.min(100, pct)) / 100})` }
          }
        />
      </div>
      <p className="text-sm" aria-live="polite">
        {label}
        {pct !== null ? ` · ${pct}%` : ""}
      </p>
      {detail ? <p className="text-meta text-muted-foreground">{detail}</p> : null}
      <ol className="space-y-1 text-meta text-muted-foreground" aria-label="Update steps">
        {steps.map((step, index) => (
          <li
            key={step}
            aria-current={index === at ? "step" : undefined}
            className={
              index === at ? "font-medium text-foreground" : index < at ? "opacity-70" : ""
            }
          >
            {index < at ? "Done" : index === at ? "Now" : "Next"} · {PHASE_LABEL[step]}
          </li>
        ))}
      </ol>
      <p className="text-meta text-muted-foreground">
        {source
          ? "Your data, installs and downloads stay where they are. The new source files are checked, backed up and swapped in; FRIDAY stays open."
          : "Your data, installs and downloads stay where they are. FRIDAY closes by itself, installs, and reopens on the new version."}
      </p>
    </div>
  );
}

export function OutcomeBody({ outcome }: { outcome: UpdateOutcome }) {
  if (outcome.kind === "complete") {
    return (
      <div className="space-y-2 text-sm">
        <p>
          FRIDAY is now on version <strong>{outcome.to}</strong>
          {outcome.from ? ` (was ${outcome.from})` : ""} and started healthy.
        </p>
        <p className="text-meta text-muted-foreground">
          Your data, installs and downloads were left as they were.
          {outcome.backup ? ` The pre-update backup ${outcome.backup} is kept.` : ""}
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-2 text-sm">
      <p>{outcome.message}</p>
      <p className="text-meta text-muted-foreground">
        Nothing of yours was deleted. You can restore your data from before the update, run the
        previous installer, or keep this version.
      </p>
    </div>
  );
}

export function UpdateDialogs() {
  const state = useUpdateStore();
  const [busy, setBusy] = useState<string | null>(null);
  const outcome = state.outcome;
  const updating = state.applying && state.installing && state.phase !== "idle";

  const restore = async () => {
    setBusy("restore");
    try {
      const result = await githubRollback(outcome?.kind === "failed" ? outcome.backup : null);
      if (result.ok) {
        toast.success("Your FRIDAY data was restored from the pre-update backup.");
        updateStore.dismiss();
      } else toast.error(result.error || "The rollback could not be completed.");
    } catch (error) {
      toast.error(String((error as Error)?.message || error));
    } finally {
      setBusy(null);
    }
  };
  const previous = async () => {
    setBusy("previous");
    try {
      const run = await githubRunPreviousInstaller();
      if (!run.ok) toast.error(run.error || "The installer could not be started.");
    } catch (error) {
      toast.error(String((error as Error)?.message || error));
    } finally {
      setBusy(null);
    }
  };

  if (updating) {
    return (
      <Dialog open>
        <DialogContent
          className="max-w-md"
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Updating FRIDAY</DialogTitle>
            <DialogDescription>
              {state.mode === "source"
                ? state.version
                  ? `Applying the source of ${state.version}.`
                  : "Applying the new source."
                : state.version
                  ? `Installing version ${state.version}.`
                  : "Installing the new version."}
            </DialogDescription>
          </DialogHeader>
          <UpdatingBody state={state} />
          {state.phase === "downloading" && state.progress?.state !== "STAGED" ? (
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  // The page that started the download closes the dialog when main answers "cancelled"; when
                  // nothing was running to cancel, the dialog is closed here so it can never trap the owner.
                  void githubCancelDownload()
                    .then((done) => {
                      if (!done.cancelled) updateStore.end();
                    })
                    .catch(() => updateStore.end());
                }}
              >
                Cancel download
              </Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    );
  }
  if (!outcome) return null;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : updateStore.dismiss())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {outcome.kind === "complete" ? "Update complete" : "The update did not start"}
          </DialogTitle>
          <DialogDescription>
            {outcome.kind === "complete"
              ? "FRIDAY restarted on the new version."
              : "FRIDAY could not confirm the new version."}
          </DialogDescription>
        </DialogHeader>
        <OutcomeBody outcome={outcome} />
        <DialogFooter className="gap-2 sm:gap-2">
          {outcome.kind === "failed" ? (
            <>
              <Button onClick={() => restore()} disabled={busy !== null}>
                {busy === "restore" ? "Restoring…" : "Restore my data from before the update"}
              </Button>
              <Button variant="outline" onClick={() => previous()} disabled={busy !== null}>
                {busy === "previous" ? "Starting…" : "Run the previous installer"}
              </Button>
              <Button
                variant="ghost"
                onClick={() => updateStore.dismiss()}
                disabled={busy !== null}
              >
                Keep this version
              </Button>
            </>
          ) : (
            <Button onClick={() => updateStore.dismiss()}>Done</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
