/**
 * Download and install: the newest release (download only, install now, restart, revert), the full installers of the
 * channel, and every release with its files. Progress and failures are shown above the tabs by UpdateAlerts.
 */
import { Download, FolderOpen, PackageCheck, RotateCcw, RotateCw, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ContentUpdateReport } from "@/components/friday/CapabilityBadge";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { ReleaseBrowser } from "@/components/friday/settings/ReleaseBrowser";
import { releaseInstaller } from "@/lib/friday/github-updates";
import { useUpdates } from "./UpdatesContext";

const digestSourceLabel = (source: string) =>
  source === "manifest"
    ? "friday-update.json"
    : source === "sums"
      ? "SHA256SUMS"
      : source === "release"
        ? "GitHub's own digest"
        : source;

export function InstallTab() {
  const c = useUpdates();
  const { desktop, config, check, bundles, bundleLoad, bundleError, pipeline, offline } = c;
  const locked = c.blocked;
  const run = c.run;
  const loadBundles = c.loadBundles;
  const installer = releaseInstaller(check);
  return (
    <div className="space-y-4">
      <HudPanel
        title="Newest release"
        hint="Download it, check it, then install now or later. Installing saves your data first and reopens FRIDAY on the new version; if that version does not start she offers the way back."
        actions={
          check?.ok ? (
            <StatusPill
              label={check.updateAvailable ? "update available" : "up to date"}
              tone={check.updateAvailable ? "accent" : "primary"}
            />
          ) : null
        }
      >
        <p className="text-xs text-muted-foreground">
          {check?.ok
            ? `${check.testBuild ? "TEST build" : "Release"} ${check.version ? `v${check.version}` : (check.shortRef ?? "")}${installer ? ` · ${installer.name}` : " · no Windows EXE published"}`
            : "Press Check for updates (Check tab) to find the newest release."}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" disabled={!desktop || c.locked} onClick={() => c.checkNow()}>
            Check for updates
          </Button>
          {/* Source "Download & apply" is a DEVELOPER action. An installed
              FRIDAY updates only through a verified release installer. */}
          {check?.packaged ? (
            <Button
              variant="outline"
              disabled={!desktop || locked || !check?.ok || !check?.ref}
              title="Merge the new skills, agents, plugins, modules, workflows and docs of this release into your FRIDAY folder. The program itself updates through the installer."
              onClick={() => c.mergeContent()}
            >
              <Download className="size-4" /> Update content
            </Button>
          ) : (
            <Button
              disabled={!desktop || locked || !check?.updateAvailable}
              title={check?.updateAvailable ? undefined : check?.ok ? "You have the newest version" : "Check for updates first"}
              onClick={() => c.applySource()}
            >
              <Download className="size-4" /> Download & apply
            </Button>
          )}
          {installer && check?.ok && check?.updateAvailable ? (
            <Button
              variant="outline"
              disabled={!desktop || locked}
              onClick={() =>
                c.downloadBundle({
                  tag: check.ref || check.version || "",
                  name: check.title || installer.name,
                  version: check.version || "",
                  notes: "",
                  at: Date.now(),
                  url: "",
                  testBuild: Boolean(check.testBuild),
                  updateChannel: config.updateChannel,
                  installer,
                })
              }
            >
              <Download className="size-4" /> Download only
            </Button>
          ) : null}
          {releaseInstaller(check) && check?.updateAvailable ? (
            <Button
              variant="outline"
              disabled={!desktop || locked}
              onClick={() =>
                run("installer", async () => {
                  await c.installBuild({
                    version: check?.version,
                    testBuild: Boolean(check?.testBuild),
                    assets: check?.assets ?? [],
                  });
                })
              }
            >
              <PackageCheck className={c.busy === "installer" ? "size-4 animate-pulse" : "size-4"} />{" "}
              {c.portable
                ? check?.testBuild
                  ? "Update to the TEST portable"
                  : "Update the portable EXE"
                : check?.testBuild
                  ? "Install TEST build"
                  : "Install new EXE"}
            </Button>
          ) : null}
          {installer && check?.channel === "release" && check.ref ? (
            <Button variant="ghost" disabled={!desktop || locked} onClick={() => c.showInstallerFolder()}>
              <FolderOpen className="size-4" /> Download and show the folder
            </Button>
          ) : null}
          {pipeline === "ready-to-restart" ? (
            <Button disabled={!desktop || c.locked} onClick={() => c.restartNow()}>
              <RotateCw className="size-4" /> Restart now to finish updating
            </Button>
          ) : null}
          {pipeline === "failed" && c.packRollback ? (
            <Button variant="outline" disabled={!desktop || locked} onClick={() => c.revertPack()}>
              <RotateCcw className="size-4" /> Revert
            </Button>
          ) : null}
          <Button variant="ghost" onClick={() => c.copyLog()}>
            <Copy className="size-4" /> Copy log
          </Button>
        </div>
        {c.savedInstaller ? (
          <p className="mt-3 break-all text-xs text-muted-foreground">
            Saved and checked: {c.savedInstaller.name}
            {c.savedInstaller.sha256 ? ` · SHA-256 ${c.savedInstaller.sha256.slice(0, 16)}…` : ""} ·{" "}
            {c.savedInstaller.path}
          </p>
        ) : null}
        {c.contentReport ? (
          <div className="mt-3">
            <ContentUpdateReport {...c.contentReport} />
          </div>
        ) : null}
        {check?.staged && check?.updateAvailable ? (
          <p className="mt-3 text-xs text-muted-foreground">
            The installer is already downloaded and checked — Install starts right away.
          </p>
        ) : null}
        {check?.ok && check.verified && check.updateAvailable ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Checked by SHA-256
            {installer?.digestSource
              ? ` (published by the release: ${digestSourceLabel(installer.digestSource)})`
              : ""}
            . The installer is not assumed to be code-signed: when Windows shows a SmartScreen note,
            the checksum is the proof, and a signature that is present must be FRIDAY&apos;s.
          </p>
        ) : null}
        {check?.ok && !check.verified && check.updateAvailable ? (
          <p className="mt-3 text-xs text-warning">
            This release publishes no checksum, so FRIDAY does not install it on its own. Download
            only keeps the file for you; after a download, Install anyway asks for your confirmation
            before it runs.
          </p>
        ) : null}
        {c.unverified ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={!desktop || locked} onClick={() => c.installAnyway()}>
              <PackageCheck className="size-4" /> Install anyway
            </Button>
            <span className="text-xs text-muted-foreground">
              No checksum was published, so FRIDAY cannot prove this file. She asks once more before it runs.
            </span>
          </div>
        ) : null}
      </HudPanel>

      <HudPanel
        title="Download full installer"
        hint="Fetches the actual Windows Setup EXE from the GitHub release for this channel — for a fresh install or to share the file. Separate from the in-place update path above; this does not run the installer."
      >
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!desktop || locked}
            onClick={() =>
              run("bundles", async () => {
                const listed = await loadBundles(c.shadow.current.updateChannel);
                if (!listed.ok) {
                  toast.error(
                    ("error" in listed && listed.error) || "The release list could not be read.",
                  );
                  return;
                }
                if (!("bundles" in listed && listed.bundles?.length)) {
                  toast.info(
                    c.shadow.current.updateChannel === "test"
                      ? "No test-build installer is published on this channel."
                      : "No stable installer is published on this channel.",
                  );
                }
              })
            }
          >
            <PackageCheck className="size-4" /> List installers on this channel
          </Button>
        </div>
        {desktop && bundleLoad === "loading" && !bundles.length ? (
          <LoadingState className="mt-3" label="Reading the installers on this channel…" rows={2} />
        ) : null}
        {desktop && bundleLoad === "error" && !bundles.length ? (
          <ErrorState
            className="mt-3"
            title={
              offline
                ? "FRIDAY cannot reach GitHub right now"
                : "The installer list could not be read"
            }
            error={bundleError}
            onRetry={() =>
              run("bundles", async () => void (await loadBundles(c.shadow.current.updateChannel)))
            }
          />
        ) : null}
        {desktop && bundleLoad === "ready" && !bundles.length ? (
          <EmptyState
            className="mt-3"
            title={
              config.updateChannel === "test"
                ? "No test-build installer is published"
                : "No stable installer is published"
            }
            hint="When the repository publishes a release with a Windows Setup EXE, it is listed here. The Releases list below shows every file of every release."
          />
        ) : null}
        {bundles.length ? (
          <ul className="mt-3 space-y-2">
            {bundles.map((bundle) => (
              <li
                key={bundle.tag}
                className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-border/60 p-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="text-sm text-foreground">
                    {bundle.name}{" "}
                    <span className="text-muted-foreground">· {bundle.installer.name}</span>
                  </p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <StatusPill
                      label={bundle.testBuild ? "TEST" : "STABLE"}
                      tone={bundle.testBuild ? "warning" : "primary"}
                    />
                    <span className="text-muted-foreground">
                      {bundle.version}
                      {bundle.installer.bytes
                        ? ` · ${Math.round(bundle.installer.bytes / 1048576)} MB`
                        : ""}
                    </span>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!desktop || locked}
                  onClick={() => c.downloadBundle(bundle)}
                >
                  <Download className="size-4" /> Download full installer
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </HudPanel>

      <ReleaseBrowser
        desktop={desktop}
        portable={c.portable}
        canApplySource={check?.packaged !== true}
        busy={c.locked}
        onInstall={(release, asset) =>
          run(`release-${release.tag}`, () => c.installRelease(release, asset))
        }
      />
    </div>
  );
}
