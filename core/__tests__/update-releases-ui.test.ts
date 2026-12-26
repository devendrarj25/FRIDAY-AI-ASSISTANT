/**
 * Settings -> Updates, the final round: every file of every release, the Releases list with its states and buttons,
 * the saved-settings queue, the last-check-failed row, the source-zip phases of the Updating popup and the page itself
 * rendered with a stubbed bridge. There is no DOM in this suite, so the views are plain props in and markup out, and
 * the click test walks the returned element tree and calls each handler by its accessible name.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckFailedRow } from "../../src/components/friday/settings/CheckFailedRow";
import {
  ReleaseListView,
  type ReleaseListViewProps,
} from "../../src/components/friday/settings/ReleaseBrowser";
import {
  INITIAL_RELEASES,
  assetKey,
  filterReleases,
  mergeReleases,
  type ReleaseListState,
} from "../../src/lib/friday/release-list";
import { UpdatingBody } from "../../src/components/friday/UpdateDialogs";
import {
  compareReleaseVersions,
  createConfigWriter,
  describeTransfer,
  installableAsset,
  normalizeProgress,
  type GithubConfig,
  type ReleaseRow,
} from "../../src/lib/friday/github-updates";
import {
  overallPercent,
  phaseOf,
  updateStore,
  type UpdateStoreState,
} from "../../src/lib/friday/update-store";
import { updatesSource } from "./helpers/updates-source";

const read = (file: string) =>
  readFileSync(path.join(import.meta.dirname, "..", "..", file), "utf8").replace(/\r\n/g, "\n");

const release = (tag: string, over: Partial<ReleaseRow> = {}): ReleaseRow => ({
  tag,
  name: `FRIDAY ${tag}`,
  prerelease: false,
  channel: "stable",
  publishedAt: "2026-11-20T10:00:00Z",
  assets: [
    { name: `FRIDAY-Setup-${tag}.exe`, kind: "setup", size: 180_000_000, downloaded: true },
    { name: `FRIDAY-Portable-${tag}.exe`, kind: "portable", size: 175_000_000, downloaded: false },
    { name: `FRIDAY-source-${tag}.zip`, kind: "source-zip", size: 9_000_000, downloaded: false },
    { name: "SHA256SUMS.txt", kind: "checksums", size: 400, downloaded: false },
  ],
  ...over,
});

const noop = () => undefined;
const baseProps = (over: Partial<ReleaseListViewProps> = {}): ReleaseListViewProps => ({
  desktop: true,
  state: { ...INITIAL_RELEASES, status: "ready", releases: [release("v1.2.5.8")] },
  filter: "all",
  onFilter: noop,
  expanded: [],
  onToggle: noop,
  activeKey: null,
  progress: null,
  results: {},
  busy: false,
  portable: false,
  canApplySource: true,
  installedVersion: "1.2.5.7",
  onRetry: noop,
  onLoadMore: noop,
  onDownload: noop,
  onCancel: noop,
  onInstall: noop,
  onApplySource: noop,
  ...over,
});
const html = (props: ReleaseListViewProps) =>
  renderToStaticMarkup(createElement(ReleaseListView, props));
const ready = (over: Partial<ReleaseListState>): ReleaseListState => ({
  ...INITIAL_RELEASES,
  status: "ready",
  ...over,
});

/** Expand the hook-free function components of the views and collect every element that has an onClick. */
type Clickable = { label: string; click: () => unknown; disabled: boolean };
const textOf = (node: ReactNode): string => {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
};
function clickables(root: ReactNode, expandable: Set<string>): Clickable[] {
  const found: Clickable[] = [];
  const visit = (node: ReactNode): void => {
    if (Array.isArray(node)) return void node.forEach(visit);
    if (!isValidElement(node)) return;
    const el = node as ReactElement<Record<string, unknown>>;
    const props = el.props;
    const name = typeof el.type === "function" ? el.type.name : "";
    if (typeof props["onClick"] === "function") {
      found.push({
        label: String(props["aria-label"] ?? textOf(props["children"] as ReactNode)).trim(),
        click: props["onClick"] as () => unknown,
        disabled: props["disabled"] === true,
      });
    }
    if (typeof el.type === "function" && expandable.has(name)) {
      visit((el.type as (p: unknown) => ReactNode)(props));
      return;
    }
    for (const value of Object.values(props)) {
      if (isValidElement(value) || Array.isArray(value)) visit(value as ReactNode);
    }
  };
  visit(root);
  return found;
}
const EXPAND = new Set(["ReleaseListView", "ReleaseLine", "AssetLine", "TransferBar"]);
const buttonsOf = (props: ReleaseListViewProps) =>
  clickables(createElement(ReleaseListView, props), EXPAND);

describe("Releases list: every state", () => {
  it("shows a loading state while the first page is read", () => {
    const out = html(baseProps({ state: INITIAL_RELEASES }));
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain("Reading the release list from GitHub");
  });

  it("shows the error with the real reason and a named Retry", () => {
    const out = html(
      baseProps({ state: { ...INITIAL_RELEASES, status: "error", error: "HTTP 404 Not Found" } }),
    );
    expect(out).toContain('role="alert"');
    expect(out).toContain("The release list could not be read");
    expect(out).toContain("HTTP 404 Not Found");
    expect(out).toContain("Retry");
  });

  it("says offline in its own words and names the rate limit", () => {
    const offline = html(
      baseProps({ state: { ...INITIAL_RELEASES, status: "offline", error: "ENOTFOUND" } }),
    );
    expect(offline).toContain("FRIDAY cannot reach GitHub right now");
    const limited = html(
      baseProps({
        state: { ...INITIAL_RELEASES, status: "error", error: "403", rateLimited: true },
      }),
    );
    expect(limited).toContain("GitHub is limiting requests right now");
    expect(limited).toContain("read-only token raises the limit");
  });

  it("explains an empty list and offers a refresh, per filter", () => {
    const empty = html(baseProps({ state: ready({ releases: [] }) }));
    expect(empty).toContain("No release is published yet");
    expect(empty).toContain("Refresh the list");
    const noTest = html(baseProps({ filter: "test" }));
    expect(noTest).toContain("No test build is published");
  });

  it("is honest when this build has no list, and when it is not the desktop app", () => {
    const missing = html(
      baseProps({
        state: {
          ...INITIAL_RELEASES,
          status: "unavailable",
          error:
            "This FRIDAY build cannot list or download single release files yet. Update FRIDAY first.",
        },
      }),
    );
    expect(missing).toContain("cannot list single release files yet");
    expect(html(baseProps({ desktop: false }))).toContain(
      "Releases are listed in the FRIDAY desktop app",
    );
  });

  it("keeps the list on screen when a refresh fails, with the reason and Retry", () => {
    const out = html(
      baseProps({ state: ready({ releases: [release("v1.2.5.8")], error: "timeout" }) }),
    );
    expect(out).toContain("The list could not be refreshed: timeout");
    expect(out).toContain("FRIDAY v1.2.5.8");
  });

  it("lists newest first with channel pill, date, file count, Installed and Load more", () => {
    const out = html(
      baseProps({
        state: ready({
          releases: [
            release("v1.2.5.8", { channel: "test", prerelease: true }),
            release("v1.2.5.7"),
          ],
          hasMore: true,
        }),
      }),
    );
    expect(out.indexOf("v1.2.5.8")).toBeLessThan(out.indexOf("v1.2.5.7 "));
    expect(out).toContain("TEST");
    expect(out).toContain("STABLE");
    expect(out).toContain("4 files");
    expect(out).toContain("Installed");
    expect(out).toContain("Load more releases");
    expect(out).not.toContain("<ul id=");
  });

  it("opens a release to every file kind with size, badge, per-file Download and Apply source", () => {
    const out = html(
      baseProps({
        expanded: ["v1.2.5.8"],
        results: {
          [assetKey("v1.2.5.8", "FRIDAY-Portable-v1.2.5.8.exe")]: {
            verified: true,
            path: "C:\\dl\\p.exe",
          },
        },
      }),
    );
    for (const label of ["Setup", "Portable", "Source zip", "Checksums"])
      expect(out).toContain(label);
    expect(out).toContain("172 MB");
    expect(out).toContain("Downloaded");
    expect(out).toContain("Verified");
    expect(out).toContain('aria-label="Download SHA256SUMS.txt"');
    expect(out).toContain('aria-label="Apply the source of v1.2.5.8"');
    expect(out).toContain("Saved to C:\\dl\\p.exe");
    expect(out).toContain('aria-expanded="true"');
  });

  it("shows the live bar, speed, ETA and Cancel on the file that downloads, and locks the others", () => {
    const progress = normalizeProgress({
      phase: "Downloading",
      state: "DOWNLOADING",
      name: "FRIDAY-Setup-v1.2.5.8.exe",
      doneBytes: 90_000_000,
      totalBytes: 180_000_000,
      speedBps: 12_000_000,
      etaSec: 8,
    });
    const props = baseProps({
      expanded: ["v1.2.5.8"],
      activeKey: assetKey("v1.2.5.8", "FRIDAY-Setup-v1.2.5.8.exe"),
      progress,
    });
    const out = html(props);
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="50"');
    expect(out).toContain("86 MB of 172 MB");
    expect(out).toContain("MB/s");
    expect(out).toContain('aria-label="Cancel the download of FRIDAY-Setup-v1.2.5.8.exe"');
    const buttons = buttonsOf(props);
    expect(buttons.find((b) => b.label === "Download FRIDAY-Portable-v1.2.5.8.exe")?.disabled).toBe(
      true,
    );
    expect(
      buttons.find((b) => b.label === "Cancel the download of FRIDAY-Setup-v1.2.5.8.exe")?.disabled,
    ).toBe(false);
  });

  it("an installed FRIDAY gets no Apply source, only the reason and the download", () => {
    const out = html(baseProps({ expanded: ["v1.2.5.8"], canApplySource: false }));
    expect(out).not.toContain("Apply the source of");
    expect(out).toContain("An installed FRIDAY updates through its installer");
    expect(out).toContain('aria-label="Download FRIDAY-source-v1.2.5.8.zip"');
  });

  it("widens the window before it asks GitHub for another page", () => {
    const many = Array.from({ length: 25 }, (_, i) => release(`v1.0.${i}`));
    const first = html(baseProps({ state: ready({ releases: many, visible: 20 }) }));
    expect(first).toContain("v1.0.19");
    expect(first).not.toContain("v1.0.20 ·");
    expect(first).toContain("Load more releases");
    const all = html(baseProps({ state: ready({ releases: many, visible: 40 }) }));
    expect(all).not.toContain("Load more releases");
  });

  it("shows a failed file with its reason", () => {
    const out = html(
      baseProps({
        expanded: ["v1.2.5.8"],
        results: {
          [assetKey("v1.2.5.8", "SHA256SUMS.txt")]: { verified: false, error: "Checksum mismatch" },
        },
      }),
    );
    expect(out).toContain("Checksum mismatch");
  });
});

describe("Releases list: every button calls its handler", () => {
  it("filter, expand, load more, retry, download, show folder, apply, cancel, install", () => {
    const calls: Record<string, unknown[]> = {};
    const spy = (name: string) => vi.fn((...args: unknown[]) => void (calls[name] = args));
    const handlers = {
      onFilter: spy("filter"),
      onToggle: spy("toggle"),
      onLoadMore: spy("more"),
      onRetry: spy("retry"),
      onDownload: spy("download"),
      onCancel: spy("cancel"),
      onInstall: spy("install"),
      onApplySource: spy("apply"),
    };
    const rel = release("v1.2.5.6");
    const props = baseProps({
      ...handlers,
      state: ready({ releases: [rel], hasMore: true, error: "x" }),
      expanded: ["v1.2.5.6"],
      activeKey: assetKey("v1.2.5.6", "SHA256SUMS.txt"),
    });
    const buttons = buttonsOf(props);
    const press = (label: string) => {
      const hit = buttons.find((b) => b.label === label);
      expect(hit, label).toBeTruthy();
      hit?.click();
    };
    // the one active file blocks the others, so press the unlocked ones with nothing active below
    press("Test");
    expect(handlers.onFilter).toHaveBeenCalledWith("test");
    press("Stable");
    expect(handlers.onFilter).toHaveBeenCalledWith("stable");
    press("All");
    press("Hide the files of FRIDAY v1.2.5.6");
    expect(handlers.onToggle).toHaveBeenCalledWith("v1.2.5.6");
    press("Load more releases");
    expect(handlers.onLoadMore).toHaveBeenCalled();
    press("Retry");
    expect(handlers.onRetry).toHaveBeenCalled();
    press("Cancel the download of SHA256SUMS.txt");
    expect(handlers.onCancel).toHaveBeenCalled();

    const idle = baseProps({
      ...handlers,
      state: ready({ releases: [rel] }),
      expanded: ["v1.2.5.6"],
    });
    const idleButtons = buttonsOf(idle);
    const idlePress = (label: string) => idleButtons.find((b) => b.label === label)?.click();
    idlePress("Download FRIDAY-Setup-v1.2.5.6.exe");
    expect(handlers.onDownload).toHaveBeenLastCalledWith(rel, rel.assets[0], "none");
    idlePress("Download FRIDAY-Setup-v1.2.5.6.exe and show the folder");
    expect(handlers.onDownload).toHaveBeenLastCalledWith(rel, rel.assets[0], "open-folder");
    idlePress("Apply the source of v1.2.5.6");
    expect(handlers.onApplySource).toHaveBeenCalledWith(rel, rel.assets[2]);
    idlePress("Install version v1.2.5.6");
    expect(handlers.onInstall).toHaveBeenCalledWith(rel);
  });

  it("an install is offered only for a file the PC can run, and not for the installed version", () => {
    const stable = release("v1.2.5.8");
    expect(installableAsset(stable, false)?.kind).toBe("setup");
    expect(installableAsset(stable, true)?.kind).toBe("portable");
    const test = release("v1.2.5.9-test.1", {
      channel: "test",
      prerelease: true,
      assets: [{ name: "t.exe", kind: "test-setup", size: 1, downloaded: false }],
    });
    expect(installableAsset(test, false)?.kind).toBe("test-setup");
    expect(installableAsset(test, true)).toBeNull();
    const same = html(baseProps({ state: ready({ releases: [release("v1.2.5.7")] }) }));
    expect(same).not.toContain("Install this version");
  });
});

describe("release helpers", () => {
  it("orders versions, with a pre-release below its release", () => {
    expect(compareReleaseVersions("v1.2.5.6", "1.2.5.7")).toBe(-1);
    expect(compareReleaseVersions("v1.2.5.8", "1.2.5.7")).toBe(1);
    expect(compareReleaseVersions("v1.2.5.7", "1.2.5.7")).toBe(0);
    expect(compareReleaseVersions("1.2.6-test.1", "1.2.6")).toBe(-1);
    expect(compareReleaseVersions("1.2.6-test.2", "1.2.6-test.10")).toBe(-1);
  });

  it("filters by channel and merges pages without repeating a tag", () => {
    const a = release("v2");
    const b = release("v1", { channel: "test", prerelease: true });
    expect(filterReleases([a, b], "stable")).toEqual([a]);
    expect(filterReleases([a, b], "test")).toEqual([b]);
    expect(filterReleases([a, b], "all")).toHaveLength(2);
    expect(mergeReleases([a], [a, b], true).map((r) => r.tag)).toEqual(["v2", "v1"]);
    expect(mergeReleases([a], [b], false).map((r) => r.tag)).toEqual(["v1"]);
  });
});

describe("saved settings queue", () => {
  const cfg = (over: Partial<GithubConfig> = {}) => ({ ...({} as GithubConfig), ...over });

  it("writes in the order of the clicks and reads the settings back once at the end", async () => {
    const order: string[] = [];
    let release1: () => void = noop;
    const gate = new Promise<void>((resolve) => (release1 = resolve));
    const read = vi.fn(async () => cfg({ autoCheck: false, autoDownload: false }));
    const writer = createConfigWriter({
      write: async (patch) => {
        order.push(`start ${Object.keys(patch)[0]}`);
        if ("autoCheck" in patch) await gate;
        order.push(`end ${Object.keys(patch)[0]}`);
        return { ok: true };
      },
      read,
    });
    const settled = vi.fn();
    const first = writer.submit({ autoCheck: false }, { settle: settled });
    const second = writer.submit({ autoDownload: false }, { settle: settled });
    expect(writer.pending()).toBe(2);
    release1();
    await Promise.all([first, second]);
    expect(order).toEqual([
      "start autoCheck",
      "end autoCheck",
      "start autoDownload",
      "end autoDownload",
    ]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(writer.pending()).toBe(0);
  });

  it("rolls back only the change that failed", async () => {
    const writer = createConfigWriter({
      write: async (patch) => ("autoApply" in patch ? { ok: false, error: "disk" } : { ok: true }),
      read: async () => cfg(),
    });
    const rollbackA = vi.fn();
    const rollbackB = vi.fn();
    const [a, b] = await Promise.all([
      writer.submit({ autoApply: true }, { rollback: rollbackA }),
      writer.submit({ autoCheck: true }, { rollback: rollbackB }),
    ]);
    expect(a).toEqual({ ok: false, error: "disk" });
    expect(b.ok).toBe(true);
    expect(rollbackA).toHaveBeenCalledTimes(1);
    expect(rollbackB).not.toHaveBeenCalled();
  });

  it("treats a rejected write as a failure with its message, and the next write still runs", async () => {
    let n = 0;
    const writer = createConfigWriter({
      write: async () => {
        if (++n === 1) throw new Error("IPC timeout");
        return { ok: true };
      },
      read: async () => cfg(),
    });
    const rollback = vi.fn();
    const first = await writer.submit({ repo: "x" }, { rollback });
    const second = await writer.submit({ repo: "y" }, {});
    expect(first).toEqual({ ok: false, error: "IPC timeout" });
    expect(rollback).toHaveBeenCalled();
    expect(second.ok).toBe(true);
  });
});

describe("progress, the store and the Updating popup", () => {
  const bareStore = (over: Partial<UpdateStoreState>): UpdateStoreState => ({
    ...updateStore.get(),
    ...over,
  });

  beforeEach(() => updateStore.reset());
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("reads per-file events (doneBytes, totalBytes, etaSec) like installer events", () => {
    const p = normalizeProgress({
      phase: "Downloading",
      doneBytes: 25,
      totalBytes: 100,
      speedBps: 5,
      etaSec: 15,
    });
    expect(p.percent).toBe(25);
    expect(p.received).toBe(25);
    expect(p.total).toBe(100);
    expect(p.etaSeconds).toBe(15);
    expect(describeTransfer({ phase: "x", doneBytes: 2_097_152, totalBytes: 4_194_304 })).toContain(
      "2.0 MB of 4.0 MB",
    );
  });

  it("maps the source-zip phases verify, extract, swap, journal and fills the whole bar", () => {
    expect(phaseOf({ phase: "verify" })).toBe("verifying");
    expect(phaseOf({ phase: "extract" })).toBe("extracting");
    expect(phaseOf({ phase: "swap" })).toBe("swapping");
    expect(phaseOf({ phase: "journal" })).toBe("journaling");
    expect(overallPercent({ phase: "extract", percent: 50 }, "extracting", "source")).toBe(50);
    expect(overallPercent({ phase: "journal", percent: 100 }, "journaling", "source")).toBe(100);
    // the installer job keeps its own scale
    expect(overallPercent({ phase: "Downloading", percent: 50 }, "downloading")).toBe(25);
  });

  it("the popup lists the source steps for a source apply and the installer steps otherwise", () => {
    updateStore.begin("v1.2.5.8", true, "source");
    updateStore.progress({ phase: "extract", percent: 40 });
    const source = renderToStaticMarkup(createElement(UpdatingBody, { state: updateStore.get() }));
    expect(source).toContain("Unpacking the source files");
    expect(source).toContain("Swapping the new files in");
    expect(source).toContain("Recording the change so it can be undone");
    expect(source).toContain("FRIDAY stays open");
    expect(source).not.toContain("Handing over to Setup");
    const installer = renderToStaticMarkup(
      createElement(UpdatingBody, { state: bareStore({ mode: "installer", phase: "verifying" }) }),
    );
    expect(installer).toContain("Handing over to Setup");
    expect(installer).not.toContain("Unpacking the source files");
  });

  it("keeps why the last check failed and when the next try is, and clears it after a good check", async () => {
    let saved: Record<string, unknown> = {
      ok: true,
      lastCheckError: "GitHub is limiting requests",
      lastFailedAt: 1_700_000_000_000,
      nextRetryAt: 1_700_000_900_000,
    };
    (globalThis as { window?: unknown }).window = {
      friday: { githubCheck: vi.fn(), githubCheckState: vi.fn(async () => saved) },
    };
    const failure = await updateStore.refreshFailure();
    expect(failure).toEqual({
      error: "GitHub is limiting requests",
      at: 1_700_000_000_000,
      nextRetryAt: 1_700_000_900_000,
    });
    expect(updateStore.get().lastFailure).toEqual(failure);
    saved = { ok: true };
    expect(await updateStore.refreshFailure()).toBeNull();
    expect(updateStore.get().lastFailure).toBeNull();
  });

  it("the last-check-failed row names the reason, the next try and a Retry that runs the check", () => {
    const retry = vi.fn();
    const failure = { error: "HTTP 403", at: 1_700_000_000_000, nextRetryAt: 1_700_000_900_000 };
    const row = createElement(CheckFailedRow, { failure, onRetry: retry });
    const out = renderToStaticMarkup(row);
    expect(out).toContain("Last check failed: HTTP 403");
    expect(out).toContain("Next automatic try at");
    const [button] = clickables(CheckFailedRow({ failure, onRetry: retry }), new Set());
    expect(button?.label).toBe("Retry the update check now");
    button?.click();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(
      renderToStaticMarkup(
        createElement(CheckFailedRow, {
          failure: { error: "x", at: null, nextRetryAt: null },
          onRetry: retry,
        }),
      ),
    ).not.toContain("Next automatic try");
  });
});

describe("the whole page, rendered with a stubbed bridge", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    updateStore.reset();
  });
  const TABS = ["overview", "check", "install", "root", "repository", "history"] as const;
  const renderPage = async (bridge: Record<string, unknown> | null, tab: (typeof TABS)[number]) => {
    (globalThis as { window?: unknown }).window = bridge ? { friday: bridge } : {};
    const { GithubUpdates } = await import("../../src/components/friday/settings/GithubUpdates");
    return renderToStaticMarkup(createElement(GithubUpdates, { tab, onTab: () => undefined }));
  };
  const renderAll = async (bridge: Record<string, unknown> | null) =>
    (await Promise.all(TABS.map((tab) => renderPage(bridge, tab)))).join("\n");

  it("opens on the desktop with every panel, the first-load states and the Releases list reading", async () => {
    const out = await renderAll({
      githubCheck: vi.fn(),
      githubConfig: vi.fn(),
      paths: vi.fn(),
    });
    for (const text of [
      "Update source — GitHub repository",
      "Test connection",
      "Check for updates",
      "List installers on this channel",
      "Releases",
      "Reading the release list from GitHub",
      "Automatic updates",
      "Update history",
    ])
      expect(out).toContain(text);
    // the Stable / Test / All filter is a named group and each button reports its state
    expect(out).toContain('aria-label="Release channel"');
    expect(out).toContain('aria-pressed="true"');
    // six tabs, each one a named tab of one tablist, and the folder update is one of them
    expect(out).toContain('role="tablist"');
    for (const label of [
      "Overview",
      "Check",
      "Download and install",
      "Update the folder",
      "Repository and token",
      "History and safety",
    ])
      expect(out).toContain(label);
  });

  it("outside the desktop app the page and the Releases list say so instead of showing dead buttons", async () => {
    const out = await renderAll(null);
    expect(out).toContain("Releases are listed in the FRIDAY desktop app");
    expect(out).toContain("desktop only");
    // The folder tab names what it updates (a source checkout or a downloaded source folder), not "the installed app".
    expect(out).toContain(
      "Updating the folder runs in the FRIDAY desktop app (a source checkout or a downloaded source folder)",
    );
  });
});

describe("wiring", () => {
  it("the bridge, the budget table and the typed wrappers agree on the four new channels", () => {
    const preload = read("electron/preload.cjs");
    const budget = read("electron/ipc-budget-table.cjs");
    const wrappers = read("src/lib/friday/github-updates.ts");
    for (const [method, channel, klass] of [
      ["githubListReleases", "github:list-releases", "long-job"],
      ["githubDownloadAsset", "github:download-asset", "long-job"],
      ["githubApplySourceZip", "github:apply-source-zip", "long-job"],
      ["githubCheckState", "github:check-state", "quick"],
    ] as const) {
      expect(preload).toContain(`${method}:`);
      expect(preload).toContain(`"${channel}"`);
      expect(budget).toContain(`"${channel}": "${klass}"`);
      expect(wrappers).toContain(`${method}?:`);
    }
  });

  it("the page serialises its saves, rolls back, hands over through one path and never voids a Button promise", () => {
    const page = updatesSource();
    expect(page).toContain("createConfigWriter(");
    expect(page).toContain("writer.submit(");
    expect(page).toContain("const handOver = async");
    expect(page).toContain("acceptDowngrade");
    expect(page).toContain("CheckFailedRow");
    expect(page).toContain("<ReleaseBrowser");
    expect(page).toContain("loadBundles(");
    for (const file of [
      page,
      read("src/components/friday/settings/ReleaseBrowser.tsx"),
      read("src/components/friday/settings/CheckFailedRow.tsx"),
    ]) {
      expect(file).not.toMatch(/onClick=\{\(\) =>\s+void /);
    }
    expect(read("electron/main.cjs")).toContain("payload.acceptDowngrade === true");
  });
});
