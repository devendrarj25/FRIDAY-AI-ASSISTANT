/** The answers of a check: the unified list of updates, the release found (notes, files) and the other channel. */
import { Download, PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { ReleaseFiles } from "@/components/friday/settings/UpdateGuide";
import { when } from "./shared";
import { useUpdates } from "./UpdatesContext";

export function CheckResults() {
  const c = useUpdates();
  const { desktop, check, unified, unifiedAt, unifiedLoad, unifiedError, offline } = c;
  const locked = c.blocked;
  const run = c.run;
  const applyUnified = c.applyUnified;
  const installBuild = c.installBuild;
  const loadUnified = c.loadUnified;
  return (
    <>
      {desktop && unifiedLoad !== "idle" ? (
        <HudPanel
          title={unified.length ? "Available updates" : "Updates"}
          hint="One list from checkAllUpdates: the application plus plugins, modules, workflows and themes that publish a real update feed. Channel filtering is github-sync.isTestRelease, not a second rule."
          actions={unifiedAt ? <StatusPill label={`read ${when(unifiedAt)}`} tone="muted" /> : null}
        >
          {unifiedLoad === "loading" && !unifiedAt ? (
            <LoadingState label="Looking for updates…" rows={2} />
          ) : unifiedLoad === "error" && !unifiedAt ? (
            <ErrorState
              title={
                offline
                  ? "FRIDAY cannot reach GitHub right now"
                  : "The list of updates could not be read"
              }
              error={unifiedError}
              onRetry={() => run("unified", async () => void (await loadUnified()))}
            />
          ) : unified.length ? (
            <ul className="space-y-3">
              {unified.map((item) => (
                <li
                  key={`${item.kind}-${item.id}-${item.available}`}
                  className="rounded-surface border border-border/60 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm text-foreground">
                        {item.name}{" "}
                        <span className="text-muted-foreground">
                          · {item.kind} · {item.current || "unknown"} → {item.available}
                        </span>
                      </p>
                      <div className="mt-1 flex flex-wrap gap-2">
                        <StatusPill
                          label={
                            item.testBuild ? "TEST" : item.channel === "test" ? "TEST" : "STABLE"
                          }
                          tone={item.testBuild || item.channel === "test" ? "warning" : "primary"}
                        />
                        {item.managedByReleaseChannel ? (
                          <StatusPill label="release installer" tone="accent" />
                        ) : null}
                      </div>
                      {item.notes ? (
                        <p className="mt-2 whitespace-pre-wrap text-muted-foreground">
                          {item.notes}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      size="sm"
                      disabled={!desktop || locked}
                      onClick={() => run(`apply-${item.kind}-${item.id}`, () => applyUnified(item))}
                    >
                      <Download className="size-4" /> Download
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              title="No pending updates"
              hint="The application, plugins, modules, workflows and themes are all up to date. Press Check for updates to look again."
            />
          )}
          {unifiedLoad === "error" && unifiedAt ? (
            <p role="alert" className="mt-2 text-xs text-warning">
              The list could not be refreshed: {unifiedError}
            </p>
          ) : null}
        </HudPanel>
      ) : null}

      {check?.ok ? (
        <HudPanel
          title={`${check.testBuild ? "TEST BUILD · " : ""}${check.updateAvailable ? "Update available" : "Up to date"}`}
          hint={`${check.testBuild ? "Test build" : check.channel === "release" ? "Release" : "Commit"} ${check.shortRef ?? ""} · ${check.author || "unknown"} · ${when(check.at)}`}
          actions={check.testBuild ? <StatusPill label="TEST" tone="warning" /> : null}
        >
          <p className="whitespace-pre-wrap text-sm text-foreground">{check.title}</p>
          {check.notes ? (
            <div className="mt-2 max-h-72 overflow-auto rounded-surface border border-border/60 bg-background/40 p-3">
              <p className="mb-1 text-note uppercase tracking-wide text-accent">What's new</p>
              <p className="whitespace-pre-wrap text-xs text-muted-foreground">{check.notes}</p>
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              This build published no release notes.
            </p>
          )}
          <p className="mt-2 text-note text-muted-foreground">
            {check.verified
              ? "Checksum published — the download is verified before it is allowed to install."
              : "No checksum manifest was published with this build."}{" "}
            Your FRIDAY_ROOT (chats, memory, settings, credentials, models, runtimes and voices) is
            preserved and reused.
          </p>
          <ReleaseFiles files={check.files} />
          {check.changedFiles?.length ? (
            <ul className="mt-2 max-h-48 space-y-1 overflow-auto text-data text-muted-foreground">
              {check.changedFiles.slice(0, 200).map((file) => (
                <li key={file.path}>
                  <span className="text-accent">{file.state}</span> {file.path}
                </li>
              ))}
            </ul>
          ) : null}
        </HudPanel>
      ) : null}

      {check?.otherChannel ? (
        <HudPanel
          title={`Also published: ${check.otherChannel.label} ${check.otherChannel.version}`}
          hint="This build lives on the other update channel. Installing it is an explicit switch — it is never downloaded or installed on its own."
          actions={
            <StatusPill
              label={check.otherChannel.testBuild ? "TEST" : "STABLE"}
              tone={check.otherChannel.testBuild ? "warning" : "primary"}
            />
          }
        >
          <p className="text-sm text-foreground">{check.otherChannel.title}</p>
          {check.otherChannel.notes ? (
            <div className="mt-2 max-h-56 overflow-auto rounded-surface border border-border/60 bg-background/40 p-3">
              <p className="mb-1 text-note uppercase tracking-wide text-accent">What's new</p>
              <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                {check.otherChannel.notes}
              </p>
            </div>
          ) : null}
          <ReleaseFiles files={check.otherChannel.files} />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={!desktop || locked || !check.otherChannel.assets?.length}
              onClick={() =>
                run("cross-install", async () => {
                  const other = check.otherChannel!;
                  await installBuild({
                    version: other.version,
                    testBuild: other.testBuild,
                    assets: other.assets,
                    channelSwitch: true,
                  });
                })
              }
            >
              <PackageCheck className="size-4" />{" "}
              {check.otherChannel.testBuild
                ? "Switch to this TEST build"
                : "Return to this Stable release"}
            </Button>
            <span className="text-note text-muted-foreground">
              Switches this install to the {check.otherChannel.testBuild ? "Test" : "Stable"}{" "}
              channel and keeps every FRIDAY file, model and setting in place.
            </span>
          </div>
        </HudPanel>
      ) : null}

    </>
  );
}
