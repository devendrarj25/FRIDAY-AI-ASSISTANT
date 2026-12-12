/**
 * What the folder update did, in plain words: the check's three lists (what will change, your edits that stay, your edits that
 * overlap), the result of an update, the next steps (restart, build, setup), the build output, and the way back. It shows the
 * engine's own result; nothing here is invented.
 */
import { Copy, Hammer, RotateCcw, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel } from "@/components/friday/ui";
import {
  changedList,
  editGroups,
  restartNeeded,
  rootUpdateRestart,
  type RootApplyChoice,
  type RootJoin,
} from "@/lib/friday/root-update";
import { useUpdates } from "./UpdatesContext";

const SHOWN = 200;

function FileList({ label, items, render }: { label: string; items: string[]; render?: (item: string) => string }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="text-foreground">
        {label} ({items.length})
      </p>
      <ul
        aria-label={label}
        tabIndex={0}
        className="mt-1 max-h-48 space-y-1 overflow-auto text-data text-muted-foreground"
      >
        {items.slice(0, SHOWN).map((item, at) => (
          <li key={`${at}-${item}`}>{render ? render(item) : item}</li>
        ))}
        {items.length > SHOWN ? <li>and {items.length - SHOWN} more</li> : null}
      </ul>
    </div>
  );
}

export function RootResult({
  choice,
  disabled,
  canBuild,
  describedBy,
  onRetry,
  onJoin,
}: {
  choice: RootApplyChoice;
  disabled: boolean;
  canBuild: boolean;
  describedBy?: string | undefined;
  onRetry: () => void;
  onJoin: (join: RootJoin) => void;
}) {
  const c = useUpdates();
  const { root } = c;
  const result = root.result;
  const unfinished = (root.status?.snapshots ?? []).find((s) => !s.finished && !s.undone);
  return (
    <HudPanel title="Result" hint="What the folder update did, in plain words.">
      {!result ? (
        <EmptyState
          title="Nothing has run yet"
          hint="Press Check the folder to see what would change, or Update the folder."
        />
      ) : (
        <ResultBody
          choice={choice}
          disabled={disabled}
          canBuild={canBuild}
          describedBy={describedBy}
          onRetry={onRetry}
          onJoin={onJoin}
          unfinishedSnapshot={unfinished?.name}
        />
      )}
    </HudPanel>
  );
}

function ResultBody({
  choice,
  disabled,
  canBuild,
  describedBy,
  onRetry,
  onJoin,
  unfinishedSnapshot,
}: {
  choice: RootApplyChoice;
  disabled: boolean;
  canBuild: boolean;
  describedBy?: string | undefined;
  onRetry: () => void;
  onJoin: (join: RootJoin) => void;
  unfinishedSnapshot?: string | undefined;
}) {
  const c = useUpdates();
  const { root } = c;
  const view = root.result!;
  const r = view.result;
  const codeOk = r.code === 0;
  const files = changedList(r);
  const mine = editGroups(r);
  const next = codeOk && !view.check && !r.upToDate;
  const needsRestart = next && restartNeeded(r);
  const policyText = choice.discardLocal
    ? "Replace: your clashing edits are saved as a patch first, then the files match GitHub."
    : choice.keepLocal
      ? "Merge: your edits are merged in; where the same lines changed the new version is used and yours is saved."
      : "Stop: nothing changes while one of your edits overlaps an incoming file.";
  return (
    <div className="space-y-3 text-xs">
      <p role={codeOk ? "status" : "alert"} className={codeOk ? "text-foreground" : "text-warning"}>
        {view.text}
      </p>
      <FileList
        label={view.check ? "Will change" : "Changed"}
        items={files.map((f) => `${f.state} ${f.path}`.trim())}
      />
      <FileList label="Your edits that stay untouched" items={mine.untouched} />
      <FileList label="Your edits that overlap" items={mine.overlap} />
      {mine.overlap.length ? <p className="text-muted-foreground">{policyText}</p> : null}
      {r.code === 3 && r.diverged ? (
        <div className="rounded-surface border border-border/60 p-3" role="group" aria-label="Both histories moved">
          <p className="text-foreground">
            Both histories moved: {r.diverged.local} commit(s) of yours, {r.diverged.remote} on GitHub.
          </p>
          <p className="mt-1 text-muted-foreground">
            Nothing is chosen for you and nothing was changed. Merge keeps your commits and adds a merge commit; Rebase
            replays your commits on top of GitHub. Your commits are also kept under refs/friday/, and a conflict is
            aborted by Git and leaves the folder as it was. Or stop here and leave the folder as it is.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="outline" disabled={disabled || root.running} aria-describedby={describedBy} onClick={() => onJoin("merge")}>
              Merge GitHub into this branch
            </Button>
            <Button variant="outline" disabled={disabled || root.running} aria-describedby={describedBy} onClick={() => onJoin("rebase")}>
              Rebase my commits on GitHub
            </Button>
          </div>
        </div>
      ) : null}
      {r.join && r.safetyRef ? (
        <p className="break-all text-muted-foreground">
          Joined by a {r.join}. Your own commits are kept as {r.safetyRef}.
        </p>
      ) : null}
      {r.needsYou?.length ? (
        <p className="text-warning">
          Your edits to {r.needsYou.join(", ")} clashed with the update. The new version is in place; yours is
          saved in the snapshot.
        </p>
      ) : null}
      {r.dataFiles !== undefined ? (
        <p className="text-muted-foreground">
          {r.dataFiles} of your file(s) in {r.dataPlaces} place(s) were checked and are byte-identical.
        </p>
      ) : null}
      {r.snapshot ? <p className="break-all text-muted-foreground">Snapshot: {r.snapshot}</p> : null}
      {r.pendingSetup?.length ? (
        <p className="text-warning">Still to do: {r.pendingSetup.join(", ")} (the packages changed).</p>
      ) : null}
      {next ? (
        <div className="rounded-surface border border-border/60 p-3" aria-label="Next steps" role="group">
          <p className="text-foreground">Next steps</p>
          <ol className="mt-1 list-decimal space-y-1 pl-4 text-muted-foreground">
            <li>
              {needsRestart
                ? "Restart FRIDAY: the program files changed, so the running app is still the old code."
                : "No restart is needed: only content changed."}
            </li>
            {canBuild ? <li>Build the EXE so the installer carries this version, then run it over your old install.</li> : null}
            {r.pendingSetup?.length ? <li>Run the missing setup first: {r.pendingSetup.join(", ")}.</li> : null}
          </ol>
        </div>
      ) : null}
      {r.buildLogTail?.length || view.log.length ? <BuildOutput lines={view.log.length ? view.log : (r.buildLogTail ?? [])} /> : null}
      <div className="flex flex-wrap gap-2">
        {needsRestart ? (
          <Button
            variant="outline"
            onClick={() =>
              rootUpdateRestart("The folder was updated: restart FRIDAY to run the new code.")
            }
          >
            <RotateCw className="size-4" /> Restart FRIDAY now
          </Button>
        ) : null}
        {next && canBuild && r.built !== true ? (
          <Button variant="outline" disabled={disabled || root.running} onClick={() => root.build()}>
            <Hammer className="size-4" /> Build the EXE
          </Button>
        ) : null}
        {codeOk && !view.check && !r.upToDate && r.snapshot ? (
          <Button
            variant="outline"
            disabled={disabled || root.running}
            aria-describedby={describedBy}
            onClick={() => root.undo(r.snapshot)}
          >
            <RotateCcw className="size-4" /> Take this update back
          </Button>
        ) : null}
        {r.pendingSetup?.length ? (
          <Button variant="outline" disabled={disabled || root.running} onClick={() => root.retrySetup()}>
            Run the missing setup
          </Button>
        ) : null}
        {r.packagedInstall ? (
          <Button variant="outline" onClick={() => c.goTab("install")}>
            Install new EXE
          </Button>
        ) : null}
        {r.needsToken ? (
          <Button variant="outline" onClick={() => c.goTab("repository")}>
            Save a token
          </Button>
        ) : null}
        {!codeOk && unfinishedSnapshot && !r.declined && !r.packagedInstall ? (
          <Button
            variant="outline"
            disabled={disabled || root.running}
            onClick={() => root.undo(unfinishedSnapshot)}
          >
            <RotateCcw className="size-4" /> Take it back
          </Button>
        ) : null}
        {!codeOk && !r.declined && !r.packagedInstall ? (
          <Button variant="outline" disabled={disabled || root.running} aria-describedby={describedBy} onClick={onRetry}>
            Retry
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The build's own output (npm run build:win), kept after the job so a failed build can be read and copied. */
export function BuildOutput({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-foreground">Build output</p>
        <Button
          variant="ghost"
          onClick={() => {
            void navigator.clipboard?.writeText(lines.join("\n")).then(
              () => toast.success("The build output was copied."),
              () => toast.error("The build output could not be copied."),
            );
          }}
        >
          <Copy className="size-4" /> Copy
        </Button>
      </div>
      <pre
        aria-label="Build output"
        aria-live="off"
        tabIndex={0}
        className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-data text-muted-foreground"
      >
        {lines.slice(-200).join("\n")}
      </pre>
    </div>
  );
}
