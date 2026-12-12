/**
 * Update the folder: bring the whole FRIDAY folder to the newest commit of the repository without waiting for a release. The
 * same engine as `npm run update:root`: it snapshots first, keeps or saves your own edits, proves your data is unchanged, and
 * can be taken back. A Git checkout updates through Git; a downloaded source folder (no .git) updates from GitHub or from a zip
 * you pick. An installed FRIDAY has no sources: its program updates from the release installer (Install new EXE).
 */
import { useEffect, useState } from "react";
import { CircleCheck, CircleDashed, FolderGit2, Hammer, Loader, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import {
  ROOT_STEPS,
  policyChoice,
  type RootApplyChoice,
  type RootJoin,
  type RootPolicy,
  type RootStatus,
} from "@/lib/friday/root-update";
import { KEPT_FOLDERS, relativeTime } from "./shared";
import { AccessRow, PolicyChooser, SourceChooser, type FolderSource } from "./RootSource";
import { BuildOutput, RootResult } from "./RootResult";
import { useUpdates } from "./UpdatesContext";

type Ask = { kind: "update" | "build" | "remote"; build: boolean };

/** The holder of the shared update lock, with its pid and age, in plain words. */
function lockText(status: RootStatus | null): string {
  const lock = status?.lock;
  if (!lock || !lock.held) return "";
  const pid = lock.pid ? `, pid ${lock.pid}` : "";
  return `Another update is running (${lock.who}${pid}, started ${relativeTime(lock.since)}).`;
}

export function RootTab() {
  const c = useUpdates();
  const { root, desktop } = c;
  const [policy, setPolicy] = useState<RootPolicy>("merge");
  const [source, setSource] = useState<FolderSource>("github");
  const [branch, setBranch] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  // How a diverged checkout is joined: set only by the owner's own press on Merge or Rebase, cleared after the run.
  const [join, setJoin] = useState<RootJoin | "">("");
  const status = root.status;
  const dirty = status?.dirtyFiles ?? [];
  const downloaded = Boolean(status && status.isCheckout === false);
  // An installed app: its data folder has no sources, so there is nothing for the folder route to update.
  const installed = downloaded && Boolean(status?.packaged) && status?.sourceFolder === false;
  const hasSources = !installed;
  const zipMissing = downloaded && source === "local" && !root.zip;
  const refresh = root.refresh;
  // The status is read again when this tab opens and when the window regains focus (no timer): a CMD run started since shows.
  useEffect(() => {
    if (!desktop) return undefined;
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [desktop, refresh]);

  const heldBy = lockText(status) || (c.lockHolder ? `Another update is running (${c.lockHolder}).` : "");
  const reason = !desktop
    ? "Updating the folder runs in the FRIDAY desktop app."
    : installed
      ? "This is an installed FRIDAY: its program updates from the release installer. Open Install new EXE."
      : heldBy
        ? heldBy
        : root.running
          ? "A folder update is running."
          : status?.needsTrust
            ? "Git does not trust this folder yet. Press Trust this folder."
            : c.locked
              ? "Another update job is running."
              : zipMissing
                ? "Choose the zip you downloaded first."
                : "";
  const disabled = Boolean(reason);
  const reasonId = "root-update-reason";
  const connectedBranch = status?.connected?.branch || status?.savedBranch || "";
  const switching = Boolean(!downloaded && branch && status?.branch && branch !== status.branch);
  const differentRemote = Boolean(
    !downloaded &&
      status?.remote &&
      status.remoteOfficial === false &&
      status.connected?.repo &&
      !status.remote.toLowerCase().includes(status.connected.repo.toLowerCase()),
  );
  const choice: RootApplyChoice = {
    ...policyChoice(policy),
    ...(downloaded ? { source, ...(source === "local" ? { zipId: root.zip?.id } : {}) } : {}),
    ...(branch ? { branch } : {}),
    ...(join ? { join } : {}),
    ...(switching ? { switchBranch: true, currentBranch: status?.branch } : {}),
  };
  const result = root.result;
  const codeOk = result?.result.code === 0;
  const stepCount = root.run?.steps || ROOT_STEPS;
  const run = root.run;
  const lastCheck = result?.check ? result.text : "";
  const go = (build: boolean, remote = false) => {
    const next = { ...choice, build, ...(remote && status?.remote ? { remote: status.remote } : {}) };
    void root.apply(next).then((out) => {
      if (out?.code === 0 && source === "local") root.clearZip();
      setJoin("");
    });
  };
  const confirm = () => {
    if (!ask) return;
    go(ask.build, ask.kind === "remote");
    setAsk(null);
  };

  return (
    <div className="space-y-4">
      <HudPanel
        title="Update the folder from GitHub"
        hint="Brings this whole FRIDAY folder (a source checkout or a downloaded source folder) to the newest commit, without waiting for a release. An installed FRIDAY is a different thing: its program updates with Install new EXE. A snapshot is saved first, your data is proved unchanged, and you can take it back."
        actions={
          status ? (
            <StatusPill
              label={installed ? "installed app" : status.isCheckout ? "Git checkout" : "no Git checkout"}
              tone={status.isCheckout ? "primary" : "muted"}
            />
          ) : null
        }
      >
        {!root.available ? (
          <EmptyState
            title="Desktop only"
            hint="Updating the folder runs in the FRIDAY desktop app (a source checkout or a downloaded source folder)."
          />
        ) : root.load === "loading" && !status ? (
          <LoadingState label="Reading the folder…" rows={3} />
        ) : root.load === "error" && !status ? (
          <ErrorState title="The folder could not be read" error={root.error} onRetry={() => void root.refresh()} />
        ) : (
          <>
            <dl className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">Folder</dt>
                <dd className="break-all text-foreground">{status?.root ?? "unknown"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Branch and commit</dt>
                <dd className="text-foreground">
                  {status?.detached ? "detached" : (status?.branch ?? connectedBranch ?? "?")} ·{" "}
                  {(status?.head || status?.record?.sourceCommit || "").slice(0, 12) || "?"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Origin</dt>
                <dd className="break-all text-foreground">
                  {status?.remote || "none"}
                  {status?.remote ? (status.remoteOfficial ? " (official)" : " (a different repository)") : ""}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Your edits</dt>
                <dd className="text-foreground">{dirty.length ? `${dirty.length} changed file(s)` : "none"}</dd>
              </div>
            </dl>
            {installed ? (
              <div className="mt-3 rounded-surface border border-border/60 p-3 text-xs" role="note">
                <p className="text-foreground">This is an installed FRIDAY.</p>
                <p className="mt-1 text-muted-foreground">
                  Its program updates from the release installer (Install new EXE). This folder holds your data, not the
                  sources, so the folder update has nothing to bring here and writes nothing.
                </p>
                <Button variant="outline" className="mt-2" onClick={() => c.goTab("install")}>
                  Install new EXE
                </Button>
              </div>
            ) : null}
            {hasSources ? (
              <>
                <SourceChooser
                  isCheckout={!downloaded}
                  source={source}
                  onSource={setSource}
                  zipName={root.zip?.name}
                  zipBytes={root.zip?.bytes}
                  onPickZip={() => void root.pickZip()}
                  remote={status?.remote}
                  disabled={!desktop || root.running}
                  describedBy={disabled ? reasonId : undefined}
                />
                {!downloaded && (status?.branches?.length ?? 0) > 0 ? (
                  <div className="mt-3 text-xs">
                    <label htmlFor="root-branch" className="text-muted-foreground">
                      Branch
                    </label>{" "}
                    <select
                      id="root-branch"
                      value={branch || status?.branch || ""}
                      disabled={root.running}
                      onChange={(e) => setBranch(e.target.value === status?.branch ? "" : e.target.value)}
                      className="rounded-ctl border border-border bg-surface px-2 py-1 text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      {status?.branch && !status.branches?.includes(status.branch) ? (
                        <option value={status.branch}>{status.branch}</option>
                      ) : null}
                      {status?.branches?.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                    {switching ? (
                      <span className="ml-2 text-warning">
                        Update will switch this folder to {branch}; FRIDAY asks you first.
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {differentRemote ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    This folder's origin is {status?.remote}, not the repository connected in Settings
                    ({status?.connected?.repo}).{" "}
                    <Button variant="outline" disabled={disabled} onClick={() => setAsk({ kind: "remote", build: false })}>
                      Update from this repository
                    </Button>
                  </p>
                ) : null}
                <AccessRow needsToken={Boolean(result?.result.needsToken)} />
                <PolicyChooser policy={policy} onPolicy={setPolicy} disabled={!desktop || root.running} />
              </>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={disabled}
                aria-describedby={disabled ? reasonId : undefined}
                onClick={() => root.check(choice)}
              >
                <FolderGit2 className="size-4" /> Check the folder
              </Button>
              <Button
                disabled={disabled || root.running}
                aria-describedby={disabled ? reasonId : undefined}
                onClick={() => setAsk({ kind: "update", build: false })}
              >
                <ShieldCheck className="size-4" /> Update the folder
              </Button>
              <Button
                variant="outline"
                disabled={disabled || root.running}
                aria-describedby={disabled ? reasonId : undefined}
                onClick={() => setAsk({ kind: "build", build: true })}
              >
                <Hammer className="size-4" /> Update the folder and build
              </Button>
              <Button
                variant="outline"
                disabled={Boolean(disabled && !zipMissing) || root.running || installed}
                aria-describedby={disabled ? reasonId : undefined}
                onClick={() => root.build()}
              >
                <Hammer className="size-4" /> Build the EXE
              </Button>
              {status?.needsTrust ? (
                <Button variant="outline" onClick={() => root.trust()}>
                  Trust this folder
                </Button>
              ) : null}
              {root.running ? (
                <Button variant="ghost" disabled={root.cancelling} onClick={() => root.cancel()}>
                  <X className="size-4" />{" "}
                  {root.cancelling
                    ? "Cancelling… the last step cannot be stopped"
                    : "Cancel the folder update"}
                </Button>
              ) : null}
            </div>
            {disabled ? (
              <p id={reasonId} className="mt-2 text-note text-muted-foreground">
                {reason}
              </p>
            ) : null}
          </>
        )}
      </HudPanel>

      <HudPanel title="The steps, live" hint="Each step is named by the engine as it starts; nothing is faked.">
        <ol className="space-y-1.5 text-xs" aria-label="Folder update steps">
          {Array.from({ length: stepCount }, (_, at) => at + 1).map((n) => {
            const done = run ? n < run.step : codeOk && Boolean(result) && !result?.check;
            const current = run ? n === run.step : false;
            const text = run?.stepTexts[n];
            return (
              <li
                key={n}
                className={current ? "text-foreground" : done ? "text-primary" : "text-muted-foreground"}
                {...(current ? { "aria-current": "step" as const } : {})}
              >
                <span className="inline-flex items-center gap-1.5">
                  {done ? (
                    <CircleCheck className="size-3.5" aria-hidden="true" />
                  ) : current ? (
                    <Loader className="size-3.5" aria-hidden="true" />
                  ) : (
                    <CircleDashed className="size-3.5" aria-hidden="true" />
                  )}
                  {n}/{stepCount} {text || (run ? "waiting" : "not started")}
                </span>
              </li>
            );
          })}
        </ol>
        <p className="sr-only" role="status" aria-live="polite">
          {run?.text ? `Step ${run.step} of ${run.steps}: ${run.text}` : ""}
        </p>
        {run?.fetch ? (
          <div className="mt-2 text-xs text-muted-foreground" aria-live="polite">
            <div
              role="progressbar"
              aria-label={run.fetch.phase}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={run.fetch.percent}
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div className="h-full bg-primary" style={{ width: `${Math.min(100, run.fetch.percent)}%` }} />
            </div>
            {run.fetch.phase} · {run.fetch.percent}%
          </div>
        ) : null}
        {run?.rows.length ? (
          <ul
            aria-label="Rows the engine reported"
            tabIndex={0}
            className="mt-2 max-h-48 space-y-1 overflow-auto text-data text-muted-foreground"
          >
            {run.rows.map((row, at) => (
              <li key={`${at}-${row.what}`}>
                <span className="text-accent">{row.state}</span> {row.what}: {row.detail}
              </li>
            ))}
          </ul>
        ) : null}
        {run?.op === "build" || (run && run.log.length) ? <BuildOutput lines={run.log} /> : null}
      </HudPanel>

      <RootResult
        choice={choice}
        disabled={disabled}
        canBuild={hasSources}
        describedBy={disabled ? reasonId : undefined}
        onJoin={(next) => {
          setJoin(next);
          setAsk({ kind: "update", build: false });
        }}
        onRetry={() => (result?.check ? void root.check(choice) : result?.op === "build" ? void root.build() : go(false))}
      />

      <HudPanel
        title="What stays exactly as it is"
        hint="The engine hashes these before and after, and puts a changed file back from the snapshot."
      >
        <ul className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
          {KEPT_FOLDERS.map((name) => (
            <li key={name} className="flex gap-2">
              <ShieldCheck className="mt-0.5 size-3.5 text-accent" aria-hidden="true" /> {name}
            </li>
          ))}
        </ul>
      </HudPanel>

      <AlertDialog
        open={ask !== null}
        onOpenChange={(open) => {
          if (open) return;
          setAsk(null);
          setJoin("");
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {ask?.kind === "remote"
                ? "Update from this repository?"
                : ask?.build
                  ? "Update this folder and build the EXE?"
                  : "Update this FRIDAY folder to the newest commit?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              A snapshot is saved first in backup/, your data is checked afterwards, and you can take it back.
              {lastCheck ? ` Last check: ${lastCheck}` : " No check has run yet; press Cancel and Check the folder to see what would change."}
              {join
                ? ` Your commits and GitHub's both moved: GitHub will be ${join === "merge" ? "merged into this branch (your commits stay)" : "joined by replaying your commits on top (a rebase)"}. A copy of your commits is kept under refs/friday/.`
                : ""}
              {ask?.build ? " The build takes several minutes; Cancel stops it, the sources stay updated." : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirm}>{ask?.build ? "Update and build" : "Update"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
