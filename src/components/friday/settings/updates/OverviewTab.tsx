/**
 * Overview: what is installed, what was found, where it was found, when, and the one button that does the right next
 * thing (check, install, restart). The folder record and the lock are shown here so the app and the CMD update never
 * run together unseen.
 */
import { Download, FolderGit2, PackageCheck, RefreshCw, RotateCcw, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { UpdateGuide } from "@/components/friday/settings/UpdateGuide";
import { connectionLabel, releaseInstaller } from "@/lib/friday/github-updates";
import { APP_VERSION_LABEL } from "@/lib/friday/version";
import {
  ACCESS_TEXT,
  foundBy,
  installedSourceRef,
  pipelineLabel,
  pipelineTone,
  relativeTime,
  when,
} from "./shared";
import { useUpdates } from "./UpdatesContext";

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-surface border border-border/60 bg-background/40 px-3 py-2">
      <dt className="text-note uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-xs text-foreground">{children}</dd>
    </div>
  );
}


export function OverviewTab() {
  const c = useUpdates();
  const { desktop, config, check, session, pipeline, root } = c;
  const record = root.status?.record;
  const installer = releaseInstaller(check);
  const kind = c.portable
    ? "Portable EXE"
    : check?.packaged === false
      ? "Source checkout"
      : check?.packaged
        ? "Installed (Setup)"
        : "known after the first check";
  // The owner's FRIDAY folder seen beside the release check: new commits without a release, or an EXE built from an
  // older folder, are an update too (the Update the folder tab acts on them).
  const folder = check?.folder;
  const folderNews = Boolean(folder && (folder.behind || folder.stale));
  const headline = c.offline
    ? "Offline"
    : c.busy === "check" || pipeline === "checking"
      ? "Checking GitHub…"
      : c.rateLimited && !check?.ok
        ? `GitHub's API limit is used up${c.rateLimitedUntil ? ` until ${when(c.rateLimitedUntil)}` : ""}`
        : check && !check.ok
          ? "The last check failed"
          : check?.ok && check.updateAvailable
            ? `Update available: ${check.version ? `v${check.version}` : (check.shortRef ?? "")}`
            : folder?.behind
              ? `Folder behind GitHub: ${String(folder.remoteCommit ?? "").slice(0, 7) || "newer commits"}`
              : folder?.stale
                ? "This FRIDAY is older than its folder"
                : check?.ok
                  ? "Up to date"
                  : config.lastCheck
                    ? `Last checked ${relativeTime(config.lastCheck)}`
                    : "Not checked yet";
  const nextCheck =
    config.autoCheck && config.lastCheck
      ? relativeTime(config.lastCheck + Math.max(1, config.intervalHours) * 3600_000)
      : config.autoCheck
        ? "after the next start"
        : "off (Automatic updates)";
  const canInstall = Boolean(installer && check?.ok && check.updateAvailable);

  const primary = (() => {
    if (pipeline === "ready-to-restart")
      return (
        <Button disabled={!desktop || c.locked} onClick={() => c.restartNow()}>
          <RotateCw className="size-4" /> Restart now to finish updating
        </Button>
      );
    if (canInstall)
      return (
        <Button
          disabled={!desktop || c.blocked}
          onClick={() => c.goTab("install")}
          title="Opens Download and install, where the update is verified, backed up and installed."
        >
          <PackageCheck className="size-4" /> Go to install
        </Button>
      );
    if (folderNews)
      return (
        <Button disabled={!desktop} onClick={() => c.goTab("root")}>
          <FolderGit2 className="size-4" /> Update the folder
        </Button>
      );
    return (
      <Button disabled={!desktop || c.locked} onClick={() => c.checkNow()}>
        <RefreshCw className={c.busy === "check" ? "size-4 animate-spin" : "size-4"} /> Check for
        updates
      </Button>
    );
  })();

  const latestBackup = config.history.find((entry) => entry.backup)?.backup ?? c.offerBackup?.backup ?? null;

  return (
    <div className="space-y-4">
      <HudPanel
        title="Update status"
        hint="Where this FRIDAY stands against the repository, and what to do next."
        actions={
          <div className="flex flex-wrap gap-2">
            <StatusPill
              label={desktop ? connectionLabel(session.state) : "desktop only"}
              tone={desktop ? c.sessionTone : "muted"}
            />
            <StatusPill label={pipelineLabel(pipeline)} tone={pipelineTone(pipeline)} />
          </div>
        }
      >
        <p className="text-sm font-medium text-foreground" aria-live="polite">
          {headline}
        </p>
        <dl className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label="Installed">
            {APP_VERSION_LABEL} · {kind}
            {(() => {
              const ref = installedSourceRef({ config, check, rootStatus: root.status });
              return ref ? ` · ref ${ref}` : "";
            })()}
          </Fact>
          <Fact label="Newest found">
            {check?.ok && check.version
              ? `v${check.version}${check.testBuild ? " (TEST build)" : ""} · ${check.updateAvailable ? "newer" : "same as installed"}`
              : check
                ? "unknown: the last check failed"
                : config.lastCheck
                  ? "not looked up since this start"
                  : "not checked yet"}
          </Fact>
          <Fact label="Found by">{foundBy(check)}</Fact>
          <Fact label="Last checked">
            {config.lastCheck ? `${relativeTime(config.lastCheck)} · ${when(config.lastCheck)}` : "never"}
          </Fact>
          <Fact label="Next automatic check">{nextCheck}</Fact>
          <Fact label="Channel">{config.updateChannel === "test" ? "TEST builds" : "Stable releases"}</Fact>
          <Fact label="Repository">
            {config.repo || "none"} · {config.branch || "main"}
            <span className="block text-muted-foreground">{ACCESS_TEXT[c.access].title}</span>
          </Fact>
          <Fact label="Your data">
            Never touched by an update: chats, memory, models, voices, settings and keys stay in
            place, and a copy is saved before an install.
          </Fact>
        </dl>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {primary}
          {pipeline !== "ready-to-restart" && (canInstall || folderNews) ? (
            <Button variant="outline" disabled={!desktop || c.locked} onClick={() => c.checkNow()}>
              <RefreshCw className="size-4" /> Check for updates
            </Button>
          ) : null}
          <Button variant="outline" disabled={!desktop} onClick={() => c.goTab("root")}>
            <FolderGit2 className="size-4" /> Update the folder from GitHub
          </Button>
          <Button
            variant="outline"
            disabled={!desktop || c.blocked || !latestBackup}
            title={latestBackup ? undefined : "No backup from before an update exists yet."}
            onClick={() => c.restoreBackup(latestBackup)}
          >
            <RotateCcw className="size-4" /> Roll back my data
          </Button>
          {c.packRollback && pipeline === "failed" ? (
            <Button variant="outline" disabled={!desktop || c.blocked} onClick={() => c.revertPack()}>
              <RotateCcw className="size-4" /> Revert
            </Button>
          ) : null}
        </div>
        {!latestBackup ? (
          <p className="mt-2 text-note text-muted-foreground">
            Roll back my data is available after the first update has saved a backup.
          </p>
        ) : null}
        {folderNews && folder ? (
          <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
            <FolderGit2 className="size-3.5" aria-hidden="true" />
            {folder.behind
              ? `${folder.remoteTitle || "GitHub has newer commits"}${folder.folderCommit ? ` (this folder: ${folder.folderCommit.slice(0, 7)})` : ""}. Update the folder, then build.`
              : `The folder has changes this FRIDAY was not built from${folder.reason ? `: ${folder.reason}` : ""}. Build it from Update the folder.`}
          </p>
        ) : null}
        {canInstall && check ? (
          <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
            <Download className="size-3.5" aria-hidden="true" />
            {check.title || "A newer build is published."}
          </p>
        ) : null}
      </HudPanel>

      <HudPanel
        title="Folder record"
        hint="The record every update writes to system/update-record.json, shared by this app and npm run update:root."
      >
        {!root.available ? (
          <EmptyState
            title="Desktop only"
            hint="The folder record is read by the FRIDAY desktop app."
          />
        ) : root.load === "loading" && !root.status ? (
          <LoadingState label="Reading the folder record…" rows={2} />
        ) : root.load === "error" && !root.status ? (
          <ErrorState
            title="The folder record could not be read"
            error={root.error}
            onRetry={() => void root.refresh()}
          />
        ) : record && (record.sourceCommit || record.updatedAt) ? (
          <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <Fact label="Updated by">
              {record.updatedBy === "in-app"
                ? "the app"
                : record.updatedBy === "cmd"
                  ? "npm run update:root"
                  : record.updatedBy || "unknown"}
              {record.updatedAt ? ` · ${when(Date.parse(record.updatedAt))}` : ""}
            </Fact>
            <Fact label="Sources">
              {record.sourceCommit.slice(0, 12) || "unknown"} · {record.branch || "?"}
            </Fact>
            <Fact label="Built from">
              {record.builtCommit ? `${record.builtCommit.slice(0, 12)} · ${record.buildId}` : "no build recorded"}
            </Fact>
            {root.status?.stale && root.status.stale.state === "stale" ? (
              <Fact label="Build">Older than the folder: {root.status.stale.reason}</Fact>
            ) : null}
            {record.pendingVersion ? (
              <Fact label="Handed to Setup">
                {record.pendingVersion} · confirmed at the next start
              </Fact>
            ) : null}
            {record.pendingSetup.length ? (
              <Fact label="Still to do">{record.pendingSetup.join(", ")}</Fact>
            ) : null}
          </dl>
        ) : (
          <EmptyState
            title="No folder update recorded yet"
            hint="After the first update of the folder (here or with npm run update:root) its commit, branch and build are listed here."
          />
        )}
      </HudPanel>

      <details className="rounded-surface border border-border/60 p-3">
        <summary className="cursor-pointer text-sm text-foreground">How updates work</summary>
        <p className="mt-2 text-xs text-muted-foreground">
          FRIDAY asks GitHub for the newest release (API first, the github.com pages at once when
          the API is limited), downloads it in parallel pieces, checks its SHA-256, saves your data,
          installs it and reopens on the new version. If the new version does not start she offers
          the way back.
        </p>
        <div className="mt-3">
          <UpdateGuide />
        </div>
      </details>
    </div>
  );
}
