import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  ACCESS_TEXT,
  classifyAccess,
  pipelineLabel,
  relativeTime,
  sourceLine,
  stageOf,
  type AccessKind,
} from "../../src/components/friday/settings/updates/shared";
import { describeRootResult, lockHolderText } from "../../src/lib/friday/root-update";
import { UpdateProgress } from "../../src/components/friday/settings/updates/UpdateProgress";
import { UpdatesProvider } from "../../src/components/friday/settings/updates/UpdatesContext";
import { RootTab } from "../../src/components/friday/settings/updates/RootTab";
import { UpdateAlerts } from "../../src/components/friday/settings/updates/UpdateAlerts";
import { updatesFiles, updatesSource } from "./helpers/updates-source";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("the Updates section is split into focused files", () => {
  it("keeps the old import path and no file grows past about 500 lines", () => {
    expect(read("src/components/friday/settings/GithubUpdates.tsx")).toContain("UpdatesSection");
    expect(read("src/routes/settings.tsx")).toContain("<GithubUpdates />");
    for (const file of updatesFiles()) {
      const lines = read(`src/components/friday/settings/${file}`).split("\n").length;
      expect(lines, file).toBeLessThanOrEqual(520);
    }
    expect(readdirSync(resolve(process.cwd(), "src/components/friday/settings/updates"))).toEqual(
      expect.arrayContaining([
        "OverviewTab.tsx",
        "CheckTab.tsx",
        "InstallTab.tsx",
        "RootTab.tsx",
        "RepositoryTab.tsx",
        "HistoryTab.tsx",
        "UpdateProgress.tsx",
        "UpdateAlerts.tsx",
      ]),
    );
  });

  it("offers the six tabs through the shared FilterTabs, and only the shared tokens", () => {
    const section = read("src/components/friday/settings/updates/UpdatesSection.tsx");
    for (const label of [
      '"Overview"',
      '"Check"',
      "Download and install",
      "Update the folder",
      '"Repository and token"',
      '"History and safety"',
    ])
      expect(section).toContain(label);
    expect(section).toContain("<FilterTabs");
    expect(section).toContain("<UpdateAlerts />");
    // no new always-on timer in the section
    expect(updatesSource()).not.toMatch(/setInterval|requestAnimationFrame/);
    // no raw colours: every colour is a design token class
    expect(updatesSource()).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\))|rgb\(|hsl\(/);
  });

  it("keeps every control of the old page reachable", () => {
    const all = updatesSource();
    for (const label of [
      "Use the official FRIDAY repository",
      "Add token",
      "Change token",
      "Save token",
      "Clear",
      "Test connection",
      "Check for updates",
      "Download & apply",
      "Update content",
      "Install new EXE",
      "Install TEST build",
      "Update the portable EXE",
      "Update to the TEST portable",
      "Restart now to finish updating",
      "Revert",
      "Retry",
      "Dismiss",
      "Restore my data from before the update",
      "Run the previous installer",
      "Cancel download",
      "Stable",
      "Include test builds",
      "Switch to this TEST build",
      "Return to this Stable release",
      "List installers on this channel",
      "Download full installer",
      "Restore data from this backup",
      "Check this repository automatically",
      "Download new versions in the background",
      "Let FRIDAY apply updates herself",
      "Check interval (hours)",
      "github_pat_… (Contents: Read-only)",
    ])
      expect(all, label).toContain(label);
  });

  it("every tab with a list shows loading, empty, error with Retry and offline", () => {
    const all = updatesSource();
    for (const text of [
      "<LoadingState",
      "<EmptyState",
      "<ErrorState",
      "onRetry=",
      "FRIDAY cannot reach GitHub right now",
      "Offline",
    ])
      expect(all, text).toContain(text);
  });
});

describe("public and private repository states are decided by status, not by wording", () => {
  const base = { hasUpdateToken: false, now: 1_000_000 };
  const cases: [AccessKind, Parameters<typeof classifyAccess>[0]][] = [
    ["public-no-token", { ...base, testOk: true, isPrivate: false, authenticated: false }],
    [
      "public-with-token",
      { ...base, hasUpdateToken: true, testOk: true, isPrivate: false, authenticated: true },
    ],
    [
      "private-token-ok",
      { ...base, hasUpdateToken: true, testOk: true, isPrivate: true, authenticated: true },
    ],
    ["private-no-token", { ...base, testOk: false, testStatus: 404 }],
    ["token-rejected", { ...base, hasUpdateToken: true, testOk: false, testStatus: 401 }],
    [
      "token-expired",
      {
        ...base,
        hasUpdateToken: true,
        tokenExpiresAt: 10,
        testOk: true,
        isPrivate: true,
        authenticated: true,
      },
    ],
    ["token-scope-insufficient", { ...base, hasUpdateToken: true, testOk: false, testStatus: 404 }],
    ["rate-limited", { ...base, testOk: false, testStatus: 403, rateLimitedUntil: 2_000_000 }],
    ["rate-limited", { ...base, testOk: false, checkStatus: 429 }],
    ["unknown", { ...base }],
  ];
  it.each(cases)("%s", (kind, input) => {
    expect(classifyAccess(input)).toBe(kind);
  });

  it("a plain 403 on a public repository is a limit, never 'a private repository needs a token'", () => {
    expect(classifyAccess({ ...base, testOk: false, testStatus: 403 })).toBe("rate-limited");
    expect(ACCESS_TEXT["rate-limited"].hint).toContain("not a token problem");
    expect(ACCESS_TEXT["public-no-token"].title).toContain("no token needed");
    expect(ACCESS_TEXT["private-no-token"].title).toContain("404");
    const heuristics = updatesSource();
    expect(heuristics).not.toContain("tokenIsRequired");
  });

  it("says plainly that no gh login or GITHUB_TOKEN is read, and the code never reads one", () => {
    expect(read("src/components/friday/settings/updates/RepositoryTab.tsx")).toContain(
      "never reads your gh login or a GITHUB_TOKEN",
    );
    for (const file of [
      "electron/github-sync.cjs",
      "electron/root-update.cjs",
      "electron/update-record.cjs",
      "electron/source-update.cjs",
      "scripts/update-root.cjs",
      "scripts/update-git.cjs",
    ]) {
      const text = read(file);
      expect(text, file).not.toMatch(/process\.env\.(GITHUB_TOKEN|GH_TOKEN)/);
      expect(text, file).not.toMatch(/gh auth token/);
    }
  });

  it("does not show the debug string and keeps the hasToken fact", () => {
    const all = updatesSource();
    expect(all).not.toContain("hasToken: true");
    expect(all).toContain("config.hasToken");
  });
});

describe("the progress and the folder update say only what is true", () => {
  it("maps the store phase to a stage and names the source, pieces and attempts", () => {
    expect(stageOf("downloading")).toBe(0);
    expect(stageOf("verifying")).toBe(1);
    expect(stageOf("backing-up")).toBe(2);
    expect(stageOf("handing-over")).toBe(3);
    expect(stageOf("idle")).toBe(-1);
    expect(
      sourceLine({
        phase: "Downloading",
        source: "github.com",
        segments: 8,
        connections: 6,
        attempt: 2,
        attempts: 3,
        switchedFrom: "api.github.com",
      }),
    ).toBe(
      "from github.com · switched from api.github.com · 6 of 8 pieces at once · attempt 2 of 3",
    );
  });

  it("renders bytes, speed, time left, the stages and a named progress bar", () => {
    const out = renderToStaticMarkup(
      createElement(UpdateProgress, {
        progress: {
          phase: "Downloading FRIDAY-Setup.exe",
          percent: 40,
          received: 40 * 1048576,
          total: 100 * 1048576,
          speedBps: 4 * 1048576,
          etaSeconds: 15,
          source: "github.com",
        },
        phase: "downloading",
        active: true,
        onCancel: () => undefined,
      }),
    );
    expect(out).toContain("40 MB of 100 MB");
    expect(out).toContain("4.0 MB/s");
    expect(out).toContain("from github.com");
    expect(out).toContain('aria-label="Update progress"');
    expect(out).toContain('aria-valuenow="40"');
    expect(out).toContain('aria-current="step"');
    expect(out).toContain("Verify SHA-256");
    expect(out).toContain("Cancel download");
  });

  it("an unknown size gets a calm full bar, not an invented percentage", () => {
    const out = renderToStaticMarkup(
      createElement(UpdateProgress, {
        progress: { phase: "Starting" },
        phase: "downloading",
        active: false,
      }),
    );
    expect(out).not.toContain("aria-valuenow");
  });

  it("describes each exit class of the engine in plain words", () => {
    expect(describeRootResult({ code: 0, upToDate: true }, true)).toContain(
      "already on the newest",
    );
    expect(describeRootResult({ code: 0, commitsAhead: 3, changedCount: 9 }, true)).toContain(
      "3 new commit(s)",
    );
    expect(describeRootResult({ code: 0 }, false)).toContain("data was checked and is unchanged");
    expect(describeRootResult({ code: 3 }, false)).toContain("commits GitHub does not have");
    expect(describeRootResult({ code: 4 }, false)).toContain("would be overwritten");
    expect(describeRootResult({ code: 5 }, false)).toContain("put back from the snapshot");
    expect(describeRootResult({ code: 6 }, false)).toContain("Nothing was changed");
    expect(describeRootResult({ busy: true, error: "held by npm" }, false)).toBe("held by npm");
    expect(describeRootResult({ code: 2, message: "Refused." }, false)).toBe("Refused.");
    expect(lockHolderText({ held: true, who: "cmd", since: 1 })).toContain(
      "Another update is running (cmd)",
    );
    expect(lockHolderText({ held: false })).toBe("");
  });

  it("says Updated only where the new files are really in place", () => {
    expect(updatesSource()).not.toMatch(/toast\.success\(\s*`Updated \$\{result\.applied\}/);
    expect(pipelineLabel("ready-to-restart")).toBe("Restart to finish");
    expect(relativeTime(0)).toBe("never");
    expect(relativeTime(1_000_000 - 120_000, 1_000_000)).toBe("2 min ago");
  });
});

describe("the folder tab and the alerts, rendered with a fake controller", () => {
  afterEach(() => vi.restoreAllMocks());
  const fake = (over: Record<string, unknown>) =>
    ({
      desktop: true,
      locked: false,
      blocked: false,
      lockHolder: null,
      stored: { applying: false, phase: "idle", lastFailure: null },
      checkError: null,
      installError: null,
      offline: false,
      progress: null,
      offerBackup: null,
      pipeline: "idle",
      goTab: () => undefined,
      root: {
        available: true,
        status: {
          root: "C:/FRIDAY",
          isCheckout: true,
          branch: "main",
          head: "abcdef1234567890",
          dirtyFiles: [],
        },
        load: "ready",
        error: null,
        run: null,
        result: null,
        running: false,
        refresh: () => undefined,
      },
      ...over,
    }) as never;
  const render = (view: never, tab: "root" | "alerts") =>
    renderToStaticMarkup(
      createElement(
        UpdatesProvider,
        { value: view },
        createElement(tab === "root" ? RootTab : UpdateAlerts),
      ),
    );

  it("shows the eight steps, the data-kept list and enabled buttons on a Git checkout", () => {
    const out = render(fake({}), "root");
    expect(out).toContain("1/8");
    expect(out).toContain("8/8");
    expect(out).toContain("Update the folder and build");
    expect(out).toContain("chats (conversations)");
    expect(out).not.toMatch(/disabled=""[^>]*>[^<]*<svg[^>]*><\/svg> Update the folder</);
  });

  it("a folder with no Git checkout says why, and the update buttons stay visible but off", () => {
    const out = render(
      fake({
        root: {
          available: true,
          status: { root: "C:/Program Files/FRIDAY", isCheckout: false },
          load: "ready",
          error: null,
          run: null,
          result: null,
          running: false,
          refresh: () => undefined,
        },
      }),
      "root",
    );
    expect(out).toContain("no Git checkout");
    expect(out).toContain("Install new EXE");
    expect(out).toContain("disabled");
  });

  it("another update holding the lock shows a banner and names the holder", () => {
    const out = render(fake({ lockHolder: "cmd", blocked: true }), "alerts");
    expect(out).toContain("Another update is running (cmd");
  });

  it("an install failure keeps Retry and the way back to the data", () => {
    const out = render(
      fake({
        installError: "The installer could not be started.",
        lastBuild: { version: "1.2.5.8" },
        offerBackup: { backup: "C:/FRIDAY/backup/x" },
      }),
      "alerts",
    );
    expect(out).toContain("The installer could not be started.");
    expect(out).toContain("Retry");
    expect(out).toContain("Restore my data from before the update");
    expect(out).toContain("Run the previous installer");
  });

  it("a failed check and an offline PC are shown together with Retry", () => {
    const out = render(fake({ checkError: "HTTP 403", offline: true }), "alerts");
    expect(out).toContain("this PC looks offline");
    expect(out).toContain("HTTP 403");
    expect(out).toContain("Retry");
  });
});
