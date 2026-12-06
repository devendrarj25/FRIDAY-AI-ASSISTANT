/**
 * FRIDAY · Settings → Updates → Releases.
 *
 * Every published release of the repository, newest first, with a Stable / Test filter and Load more. A release opens
 * to its files: the Windows Setup and Portable EXE, the TEST ones, the full source zip, the update manifest, the
 * checksums and the changelog. Each file downloads on its own with a live bar and Cancel and is checked against the
 * published checksum; "Install this version" installs an older or newer release through the same backed-up path as the
 * update; the source zip can be applied (verify, unpack, swap, journal) without touching your data.
 *
 * ReleaseListView is plain props in, markup out, so every state and every button is tested without a window.
 * ReleaseBrowser owns the loading, the paging and the downloads.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Download, FolderOpen, PackageCheck, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { deferEffect } from "@/lib/friday/defer-effect";
import { updateStore, useUpdateStore } from "@/lib/friday/update-store";
import {
  compareReleaseVersions,
  describeTransfer,
  githubApplySourceZip,
  githubCancelDownload,
  githubDownloadAsset,
  githubListReleases,
  installableAsset,
  releaseKindLabel,
  sizeText,
  type ReleaseAssetRow,
  type ReleaseRow,
  type UpdateDownloadProgress,
} from "@/lib/friday/github-updates";
import { APP_VERSION } from "@/lib/friday/version";

export type ReleaseFilter = "all" | "stable" | "test";

export type ReleaseListState = {
  /** loading = nothing to show yet; error and offline keep any releases that were already read. */
  status: "loading" | "ready" | "error" | "offline" | "unavailable";
  releases: ReleaseRow[];
  error: string | null;
  rateLimited: boolean;
  /** Main said another page exists on GitHub (never guessed from the page size). */
  hasMore: boolean;
  /** How many of the newest releases are shown; Load more widens it, then reads the next page. */
  visible: number;
  page: number;
  /** A refresh or the next page is on its way; what is on screen stays. */
  refreshing: boolean;
};

export const PER_PAGE = 20;

export const INITIAL_RELEASES: ReleaseListState = {
  status: "loading",
  releases: [],
  error: null,
  rateLimited: false,
  hasMore: false,
  visible: 20,
  page: 0,
  refreshing: false,
};

/** What the last download of one file ended in. */
export type AssetResult = {
  verified: boolean;
  path?: string | undefined;
  error?: string | undefined;
};

export const assetKey = (tag: string, name: string) => `${tag}/${name}`;

export const isTestRelease = (release: Pick<ReleaseRow, "channel" | "prerelease">) =>
  release.channel === "test" || release.prerelease;

export const filterReleases = (releases: ReleaseRow[], filter: ReleaseFilter): ReleaseRow[] =>
  filter === "all"
    ? releases
    : releases.filter((release) => isTestRelease(release) === (filter === "test"));

const publishedText = (value: string | number | null | undefined): string => {
  if (!value) return "date unknown";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "date unknown"
    : date.toLocaleDateString(undefined, { dateStyle: "medium" });
};

const rateLimitText =
  "GitHub is limiting requests right now. FRIDAY tries again by itself; a read-only token raises the limit.";

/** Merge one page into the list: newest first, no tag twice. */
export function mergeReleases(
  current: ReleaseRow[],
  page: ReleaseRow[],
  append: boolean,
): ReleaseRow[] {
  const base = append ? current : [];
  const seen = new Set(base.map((release) => release.tag));
  return [...base, ...page.filter((release) => !seen.has(release.tag))];
}

// ---- Presentation (no hooks) -----------------------------------------------------------------------------------

export function TransferBar({
  progress,
  label,
  onCancel,
  cancelLabel,
}: {
  progress: UpdateDownloadProgress | null;
  label: string;
  onCancel?: () => void;
  cancelLabel: string;
}) {
  const percent = typeof progress?.percent === "number" ? Math.round(progress.percent) : null;
  const detail = describeTransfer(progress);
  const phase = progress?.phase || "Starting";
  return (
    <div className="mt-2 space-y-1">
      <p className="text-xs text-foreground" aria-live="polite">
        {phase}
        {percent !== null ? ` · ${percent}%` : ""}
      </p>
      {detail ? <p className="text-note text-muted-foreground">{detail}</p> : null}
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent !== null ? { "aria-valuenow": percent } : {})}
        aria-valuetext={[phase, detail].filter(Boolean).join(", ")}
        className="h-1.5 overflow-hidden rounded-full bg-border/60"
      >
        <div
          className="h-full bg-primary transition-all"
          style={{ width: `${Math.max(2, percent ?? 2)}%` }}
        />
      </div>
      {onCancel ? (
        <Button size="sm" variant="ghost" aria-label={cancelLabel} onClick={onCancel}>
          <X className="size-4" /> Cancel
        </Button>
      ) : null}
    </div>
  );
}

export type ReleaseListViewProps = {
  desktop: boolean;
  state: ReleaseListState;
  filter: ReleaseFilter;
  onFilter: (next: ReleaseFilter) => void;
  expanded: string[];
  onToggle: (tag: string) => void;
  /** The key (tag/name) of the file or apply that runs now, and its live progress. */
  activeKey: string | null;
  progress: UpdateDownloadProgress | null;
  results: Record<string, AssetResult>;
  /** Another update job runs: every start button waits, Cancel stays. */
  busy: boolean;
  portable: boolean;
  /** A source checkout can swap a source zip in; an installed FRIDAY updates through its installer only. */
  canApplySource: boolean;
  installedVersion: string;
  onRetry: () => void;
  onLoadMore: () => void;
  onDownload: (release: ReleaseRow, asset: ReleaseAssetRow, then: "none" | "open-folder") => void;
  onCancel: () => void;
  onInstall: (release: ReleaseRow) => void;
  onApplySource: (release: ReleaseRow, asset: ReleaseAssetRow) => void;
};

function AssetLine({
  release,
  asset,
  props,
}: {
  release: ReleaseRow;
  asset: ReleaseAssetRow;
  props: ReleaseListViewProps;
}) {
  const key = assetKey(release.tag, asset.name);
  const active = props.activeKey === key;
  const result = props.results[key];
  const downloaded = asset.downloaded || Boolean(result && !result.error);
  const blocked = props.busy || (props.activeKey !== null && !active);
  return (
    <li className="rounded-surface border border-border/50 p-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="break-all text-foreground">{asset.name}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <StatusPill
              label={releaseKindLabel(asset.kind)}
              tone={asset.kind.startsWith("test") ? "warning" : "accent"}
            />
            {asset.size > 0 ? (
              <span className="text-muted-foreground">{sizeText(asset.size)}</span>
            ) : null}
            {downloaded ? (
              <StatusPill
                label={result?.verified ? "Verified" : "Downloaded"}
                tone={result?.verified ? "primary" : "muted"}
              />
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-label={`Download ${asset.name}`}
            disabled={!props.desktop || blocked || active}
            onClick={() => props.onDownload(release, asset, "none")}
          >
            <Download className="size-4" /> {downloaded ? "Download again" : "Download"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Download ${asset.name} and show the folder`}
            disabled={!props.desktop || blocked || active}
            onClick={() => props.onDownload(release, asset, "open-folder")}
          >
            <FolderOpen className="size-4" /> Download and show folder
          </Button>
          {asset.kind === "source-zip" && props.canApplySource ? (
            <Button
              size="sm"
              aria-label={`Apply the source of ${release.tag}`}
              disabled={!props.desktop || blocked || active}
              onClick={() => props.onApplySource(release, asset)}
            >
              <PackageCheck className="size-4" /> Apply source
            </Button>
          ) : null}
        </div>
      </div>
      {active ? (
        <TransferBar
          progress={props.progress}
          label={`Progress of ${asset.name}`}
          cancelLabel={`Cancel the download of ${asset.name}`}
          onCancel={props.onCancel}
        />
      ) : null}
      {asset.kind === "source-zip" && !props.canApplySource ? (
        <p className="mt-1 text-muted-foreground">
          An installed FRIDAY updates through its installer. Download the source zip to keep it.
        </p>
      ) : null}
      {result?.error && !active ? (
        <p role="alert" className="mt-1 text-warning">
          {result.error}
        </p>
      ) : null}
      {result?.path && !result.error && !active ? (
        <p className="mt-1 break-all text-muted-foreground">Saved to {result.path}</p>
      ) : null}
    </li>
  );
}

function ReleaseLine({ release, props }: { release: ReleaseRow; props: ReleaseListViewProps }) {
  const open = props.expanded.includes(release.tag);
  const test = isTestRelease(release);
  const installable = installableAsset(release, props.portable);
  const same = compareReleaseVersions(release.tag, props.installedVersion) === 0;
  const panel = `release-files-${release.tag}`;
  const applyKey = assetKey(release.tag, "install");
  const installing = props.activeKey === applyKey;
  return (
    <li className="rounded-surface border border-border/60 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          aria-label={`${open ? "Hide" : "Show"} the files of ${release.name || release.tag}`}
          className="flex min-w-0 items-center gap-1 text-left"
          onClick={() => props.onToggle(release.tag)}
        >
          {open ? (
            <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0">
            <span className="block break-words text-sm text-foreground">
              {release.name || release.tag}
            </span>
            <span className="block text-muted-foreground">
              {release.tag} · {publishedText(release.publishedAt)} · {release.assets.length} file
              {release.assets.length === 1 ? "" : "s"}
            </span>
          </span>
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill label={test ? "TEST" : "STABLE"} tone={test ? "warning" : "primary"} />
          {same ? <StatusPill label="Installed" tone="accent" /> : null}
          {installable && !same ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={`Install version ${release.tag}`}
              disabled={!props.desktop || props.busy || props.activeKey !== null}
              onClick={() => props.onInstall(release)}
            >
              <PackageCheck className="size-4" /> Install this version
            </Button>
          ) : null}
        </div>
      </div>
      {installing ? (
        <TransferBar
          progress={props.progress}
          label={`Progress of installing ${release.tag}`}
          cancelLabel={`Cancel the download of ${release.tag}`}
          onCancel={props.onCancel}
        />
      ) : null}
      {open ? (
        <ul id={panel} aria-label={`Files of ${release.tag}`} className="mt-2 space-y-2">
          {release.assets.length ? (
            release.assets.map((asset) => (
              <AssetLine key={asset.name} release={release} asset={asset} props={props} />
            ))
          ) : (
            <li className="text-muted-foreground">This release published no files.</li>
          )}
        </ul>
      ) : null}
    </li>
  );
}

const FILTERS: { id: ReleaseFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "stable", label: "Stable" },
  { id: "test", label: "Test" },
];

export function ReleaseListView(props: ReleaseListViewProps) {
  const { state } = props;
  const shown = filterReleases(state.releases.slice(0, state.visible), props.filter);
  const more = state.releases.length > state.visible || state.hasMore;
  let body;
  if (!props.desktop) {
    body = (
      <EmptyState
        title="Releases are listed in the FRIDAY desktop app"
        hint="Open the installed FRIDAY to read, download and install any published version."
      />
    );
  } else if (state.status === "unavailable") {
    body = (
      <EmptyState
        title="This FRIDAY build cannot list single release files yet"
        hint={
          state.error ?? "Install the newest FRIDAY from the list above; this list appears with it."
        }
      />
    );
  } else if (state.status === "loading") {
    body = <LoadingState label="Reading the release list from GitHub…" rows={3} />;
  } else if (!state.releases.length && (state.status === "error" || state.status === "offline")) {
    body = (
      <ErrorState
        title={
          state.status === "offline"
            ? "FRIDAY cannot reach GitHub right now"
            : "The release list could not be read"
        }
        error={state.rateLimited ? rateLimitText : state.error}
        onRetry={props.onRetry}
      />
    );
  } else if (!shown.length) {
    body = (
      <EmptyState
        title={
          props.filter === "test"
            ? "No test build is published"
            : props.filter === "stable"
              ? "No official release is published"
              : "No release is published yet"
        }
        hint="Releases appear here as soon as the repository publishes one. Check the repository address and, for a private repository, the read-only token above."
        action={
          <Button variant="outline" size="sm" disabled={props.busy} onClick={props.onRetry}>
            Refresh the list
          </Button>
        }
      />
    );
  } else {
    body = (
      <>
        {state.error ? (
          <div
            role="alert"
            className="mb-2 flex flex-wrap items-center gap-2 rounded-surface border border-warning/40 bg-warning/5 p-3 text-xs"
          >
            <span className="min-w-0 break-words text-warning">
              {state.status === "offline"
                ? "FRIDAY cannot reach GitHub right now; this is the list from before. "
                : "The list could not be refreshed: "}
              {state.rateLimited ? rateLimitText : state.error}
            </span>
            <Button size="sm" variant="outline" onClick={props.onRetry}>
              Retry
            </Button>
          </div>
        ) : null}
        <ul aria-label="Published releases" className="space-y-2">
          {shown.map((release) => (
            <ReleaseLine key={release.tag} release={release} props={props} />
          ))}
        </ul>
        {more ? (
          <div className="mt-3">
            <Button
              variant="outline"
              size="sm"
              disabled={state.refreshing}
              onClick={props.onLoadMore}
            >
              {state.refreshing ? "Loading…" : "Load more releases"}
            </Button>
          </div>
        ) : null}
      </>
    );
  }
  return (
    <HudPanel
      title="Releases"
      hint="Every published version, newest first. Open one to download any of its files on its own (each is checked against the published checksum), install that version, or apply its source zip. Your data, installs and downloads are never touched."
      actions={
        <div role="group" aria-label="Release channel" className="flex flex-wrap gap-2">
          {FILTERS.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={props.filter === item.id ? "default" : "outline"}
              aria-pressed={props.filter === item.id}
              onClick={() => props.onFilter(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      }
    >
      {body}
    </HudPanel>
  );
}

// ---- Container -------------------------------------------------------------------------------------------------

/** Read the list, page by page. A newer request wins; what is on screen stays while it reloads. */
export function useReleaseList(desktop: boolean) {
  const [state, setState] = useState<ReleaseListState>(
    desktop ? INITIAL_RELEASES : { ...INITIAL_RELEASES, status: "ready" },
  );
  const seq = useRef(0);

  const load = useCallback(async (append = false, from = 0) => {
    const id = ++seq.current;
    const page = append ? from + 1 : 1;
    setState((current) => ({ ...current, refreshing: true }));
    let result;
    try {
      result = await githubListReleases({ page, perPage: PER_PAGE });
    } catch (error) {
      result = { ok: false, error: String((error as Error)?.message || error) };
    }
    if (id !== seq.current) return;
    setState((current) => {
      if (result.unavailable) {
        return {
          ...current,
          status: "unavailable",
          error: result.error ?? null,
          refreshing: false,
        };
      }
      if (!result.ok) {
        return {
          ...current,
          status: result.offline ? "offline" : current.releases.length ? "ready" : "error",
          error: result.error || "The release list could not be read.",
          rateLimited: Boolean(result.rateLimited),
          refreshing: false,
        };
      }
      const rows = result.releases ?? [];
      return {
        status: "ready",
        releases: mergeReleases(current.releases, rows, append),
        error: null,
        rateLimited: false,
        hasMore: result.hasMore === true,
        visible: append ? current.visible + PER_PAGE : Math.max(current.visible, PER_PAGE),
        page,
        refreshing: false,
      };
    });
  }, []);

  useEffect(
    () =>
      deferEffect(() => {
        if (desktop) void load(false);
      }),
    [desktop, load],
  );
  return {
    state,
    reload: () => load(false),
    loadMore: () =>
      state.releases.length > state.visible
        ? setState((current) => ({ ...current, visible: current.visible + PER_PAGE }))
        : load(true, state.page),
  };
}

export function ReleaseBrowser({
  desktop,
  portable,
  canApplySource,
  busy,
  onInstall,
}: {
  desktop: boolean;
  portable: boolean;
  canApplySource: boolean;
  /** Another job of the page runs (a check, an install). */
  busy: boolean;
  /** Install the Setup or Portable file of a release; the page owns that flow. */
  onInstall: (release: ReleaseRow, asset: ReleaseAssetRow) => Promise<void>;
}) {
  const { state, reload, loadMore } = useReleaseList(desktop);
  const stored = useUpdateStore();
  const [filter, setFilter] = useState<ReleaseFilter>("all");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, AssetResult>>({});

  const remember = (key: string, result: AssetResult) =>
    setResults((current) => ({ ...current, [key]: result }));

  const download = async (
    release: ReleaseRow,
    asset: ReleaseAssetRow,
    then: "none" | "open-folder",
  ) => {
    const key = assetKey(release.tag, asset.name);
    setActiveKey(key);
    remember(key, { verified: false });
    updateStore.begin(release.tag, false);
    try {
      const got = await githubDownloadAsset({ tag: release.tag, name: asset.name, then });
      if (!got.ok) {
        const message = got.cancelled
          ? "Download stopped. What arrived is kept; Download continues from it."
          : got.error || "The file could not be downloaded.";
        remember(key, { verified: false, error: message });
        if (got.cancelled) toast.message(message);
        else toast.error(message);
        return;
      }
      remember(key, { verified: Boolean(got.sha256Verified), path: got.path });
      toast.success(`Saved ${asset.name}`, got.path ? { description: got.path } : undefined);
      void reload();
    } catch (error) {
      const message = String((error as Error)?.message || error);
      remember(key, { verified: false, error: message });
      toast.error(message);
    } finally {
      updateStore.end();
      setActiveKey(null);
    }
  };

  const applySource = async (release: ReleaseRow, asset: ReleaseAssetRow) => {
    if (
      !window.confirm(
        `Apply the source of ${release.tag}? FRIDAY checks the zip, backs up what it replaces, swaps the new files in and records a journal so it can be undone. Your data, installs and downloads are not touched.`,
      )
    )
      return;
    const key = assetKey(release.tag, asset.name);
    setActiveKey(key);
    remember(key, { verified: false });
    updateStore.begin(release.tag, true, "source");
    try {
      const got = await githubApplySourceZip({ tag: release.tag });
      if (!got.ok || got.applied === false) {
        const message = got.cancelled
          ? "Stopped. Nothing was changed."
          : got.error || "The source could not be applied. Nothing was changed.";
        remember(key, { verified: false, error: message });
        toast.error(message);
        return;
      }
      remember(key, { verified: true });
      toast.success(
        got.needsSetup
          ? `Source of ${release.tag} applied. Run Setup before the next build: its dependencies changed.`
          : `Source of ${release.tag} applied.`,
        got.backup ? { description: `Backup: ${got.backup}` } : undefined,
      );
    } catch (error) {
      const message = String((error as Error)?.message || error);
      remember(key, { verified: false, error: message });
      toast.error(message);
    } finally {
      updateStore.end();
      setActiveKey(null);
    }
  };

  const install = async (release: ReleaseRow) => {
    const asset = installableAsset(release, portable);
    if (!asset) return;
    const key = assetKey(release.tag, "install");
    setActiveKey(key);
    try {
      await onInstall(release, asset);
    } finally {
      setActiveKey(null);
    }
  };

  return (
    <ReleaseListView
      desktop={desktop}
      state={state}
      filter={filter}
      onFilter={setFilter}
      expanded={expanded}
      onToggle={(tag) =>
        setExpanded((current) =>
          current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag],
        )
      }
      activeKey={activeKey}
      progress={stored.progress}
      results={results}
      busy={busy}
      portable={portable}
      canApplySource={canApplySource}
      installedVersion={APP_VERSION}
      onRetry={() => reload()}
      onLoadMore={() => loadMore()}
      onDownload={(release, asset, then) => download(release, asset, then)}
      onCancel={() => githubCancelDownload()}
      onInstall={(release) => install(release)}
      onApplySource={(release, asset) => applySource(release, asset)}
    />
  );
}
