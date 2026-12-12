/**
 * Update the folder: bring the whole FRIDAY folder to the newest commit of the repository without waiting for a
 * release. The same engine as `npm run update:root`: it snapshots first, only fast-forwards, keeps or saves your own
 * edits, proves your data is unchanged, and can be taken back. The eight steps show live; the result is stated plainly.
 */
import { useState } from "react";
import { CircleCheck, CircleDashed, FolderGit2, Hammer, Loader, RotateCcw, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill, ToggleRow } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { ROOT_STEPS } from "@/lib/friday/root-update";
import { KEPT_FOLDERS } from "./shared";
import { useUpdates } from "./UpdatesContext";


export function RootTab() {
  const c = useUpdates();
  const { root, desktop } = c;
  const [keepLocal, setKeepLocal] = useState(true);
  const status = root.status;
  const dirty = status?.dirtyFiles ?? [];
  const noCheckout = Boolean(status && status.isCheckout === false);
  const reason = !desktop
    ? "Updating the folder runs in the FRIDAY desktop app."
    : noCheckout
      ? "This install has no Git checkout. An installed FRIDAY updates with Install new EXE; to follow the repository directly, use a source checkout."
      : c.lockHolder
        ? `Another update is running (${c.lockHolder}).`
        : root.running
          ? "A folder update is running."
          : status?.needsTrust
            ? "Git does not trust this folder yet. Press Trust this folder."
            : c.locked
              ? "Another update job is running."
              : "";
  const disabled = Boolean(reason);
  const choice = { keepLocal, discardLocal: !keepLocal };
  const result = root.result;
  const codeOk = result?.result.code === 0;

  return (
    <div className="space-y-4">
      <HudPanel
        title="Update the folder from GitHub"
        hint="Brings this whole FRIDAY folder to the newest commit of the repository, without waiting for a release. It saves a snapshot first, only fast-forwards, and proves your data is unchanged."
        actions={
          status ? (
            <StatusPill
              label={status.isCheckout ? "Git checkout" : "no Git checkout"}
              tone={status.isCheckout ? "primary" : "muted"}
            />
          ) : null
        }
      >
        {!root.available ? (
          <EmptyState
            title="Desktop only"
            hint="Updating the folder runs in the installed FRIDAY desktop app."
          />
        ) : root.load === "loading" && !status ? (
          <LoadingState label="Reading the folder…" rows={3} />
        ) : root.load === "error" && !status ? (
          <ErrorState
            title="The folder could not be read"
            error={root.error}
            onRetry={() => void root.refresh()}
          />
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
                  {status?.detached ? "detached" : (status?.branch ?? "?")} · {status?.head?.slice(0, 12) || "?"}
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
                <dd className="text-foreground">
                  {dirty.length ? `${dirty.length} changed file(s)` : "none"}
                </dd>
              </div>
            </dl>
            {noCheckout ? (
              <p className="mt-3 text-xs text-muted-foreground">{reason}</p>
            ) : null}
            <div className="mt-3 space-y-1">
              <ToggleRow
                label="Keep my own edits"
                hint="On: your edits to files the update also changes are merged in; where the same lines changed the new version is used and yours is saved. Off: your edits are saved as a patch in the snapshot first, then the files match GitHub."
                on={keepLocal}
                onToggle={() => setKeepLocal((v) => !v)}
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() => root.check({})}
              >
                <FolderGit2 className="size-4" /> Check the folder
              </Button>
              <Button
                disabled={disabled || root.running}
                onClick={() => {
                  if (
                    window.confirm(
                      "Update this FRIDAY folder to the newest commit? A snapshot is saved first in backup/, your data is checked afterwards, and you can take it back.",
                    )
                  )
                    void root.apply(choice);
                }}
              >
                <ShieldCheck className="size-4" /> Update the folder
              </Button>
              <Button
                variant="outline"
                disabled={disabled || root.running}
                onClick={() => root.apply({ ...choice, build: true })}
              >
                <Hammer className="size-4" /> Update the folder and build
              </Button>
              {status?.needsTrust ? (
                <Button variant="outline" onClick={() => root.trust()}>
                  Trust this folder
                </Button>
              ) : null}
              {root.running ? (
                <Button variant="ghost" onClick={() => root.cancel()}>
                  <X className="size-4" /> Cancel the folder update
                </Button>
              ) : null}
            </div>
            {disabled && !noCheckout ? (
              <p className="mt-2 text-note text-muted-foreground">{reason}</p>
            ) : null}
          </>
        )}
      </HudPanel>

      <HudPanel
        title="The steps, live"
        hint="Each step is named by the engine as it starts; nothing is faked."
      >
        <ol className="space-y-1.5 text-xs" aria-label="Folder update steps">
          {Array.from({ length: ROOT_STEPS }, (_, at) => at + 1).map((n) => {
            const run = root.run;
            const done = run ? n < run.step : codeOk && Boolean(result);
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
                  {n}/{ROOT_STEPS} {text || (run ? "waiting" : "not started")}
                </span>
              </li>
            );
          })}
        </ol>
        {root.run?.fetch ? (
          <p className="mt-2 text-xs text-muted-foreground" aria-live="polite">
            {root.run.fetch.phase} · {root.run.fetch.percent}%
          </p>
        ) : null}
        {root.run?.rows.length ? (
          <ul className="mt-2 max-h-48 space-y-1 overflow-auto text-data text-muted-foreground">
            {root.run.rows.map((row, at) => (
              <li key={`${at}-${row.what}`}>
                <span className="text-accent">{row.state}</span> {row.what}: {row.detail}
              </li>
            ))}
          </ul>
        ) : null}
      </HudPanel>

      <HudPanel title="Result" hint="What the folder update did, in plain words.">
        {!result ? (
          <EmptyState
            title="Nothing has run yet"
            hint="Press Check the folder to see what would change, or Update the folder."
          />
        ) : (
          <div className="space-y-3 text-xs">
            <p role={codeOk ? "status" : "alert"} className={codeOk ? "text-foreground" : "text-warning"}>
              {result.text}
            </p>
            {result.result.changedFiles?.length ? (
              <ul className="max-h-48 space-y-1 overflow-auto text-data text-muted-foreground">
                {(result.result.changedFiles as { path?: string; state?: string }[]).slice(0, 200).map((file, at) => (
                  <li key={`${at}-${file.path}`}>
                    <span className="text-accent">{file.state}</span> {file.path}
                  </li>
                ))}
              </ul>
            ) : null}
            {result.result.needsYou?.length ? (
              <p className="text-warning">
                Your edits to {result.result.needsYou.join(", ")} clashed with the update. The new
                version is in place; yours is saved in the snapshot.
              </p>
            ) : null}
            {result.result.dataFiles !== undefined ? (
              <p className="text-muted-foreground">
                {result.result.dataFiles} of your file(s) in {result.result.dataPlaces} place(s) were
                checked and are byte-identical.
              </p>
            ) : null}
            {result.result.snapshot ? (
              <p className="break-all text-muted-foreground">Snapshot: {result.result.snapshot}</p>
            ) : null}
            {result.result.pendingSetup?.length ? (
              <p className="text-warning">
                Still to do: {result.result.pendingSetup.join(", ")} (the packages changed).
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {codeOk && !result.check && !result.result.upToDate && result.result.snapshot ? (
                <Button
                  variant="outline"
                  disabled={disabled || root.running}
                  onClick={() => root.undo(result.result.snapshot)}
                >
                  <RotateCcw className="size-4" /> Take this update back
                </Button>
              ) : null}
              {result.result.pendingSetup?.length ? (
                <Button variant="outline" disabled={disabled || root.running} onClick={() => root.retrySetup()}>
                  Run the missing setup
                </Button>
              ) : null}
              {!codeOk && !result.result.declined ? (
                <Button
                  variant="outline"
                  disabled={disabled || root.running}
                  onClick={() => (result.check ? root.check({}) : root.apply(choice))}
                >
                  Retry
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </HudPanel>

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
    </div>
  );
}
