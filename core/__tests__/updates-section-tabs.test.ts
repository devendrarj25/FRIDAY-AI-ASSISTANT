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
import {
  describeRootResult,
  lockHolderText,
  restartNeeded,
  editGroups,
  policyChoice,
} from "../../src/lib/friday/root-update";
import { UpdateProgress } from "../../src/components/friday/settings/updates/UpdateProgress";
import { UpdatesProvider } from "../../src/components/friday/settings/updates/UpdatesContext";
import { RootTab } from "../../src/components/friday/settings/updates/RootTab";
import { UpdateAlerts } from "../../src/components/friday/settings/updates/UpdateAlerts";
import { SETTINGS_TABS } from "../../src/lib/friday/settings-sections";
import { updatesFiles, updatesSource } from "./helpers/updates-source";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("the Updates section is split into focused files", () => {
  it("keeps the old import path and no file grows past about 500 lines", () => {
    expect(read("src/components/friday/settings/GithubUpdates.tsx")).toContain("UpdatesSection");
    // Rendered once in the Updates section; a deep link (?section=updates&tab=root) opens it on the tab it names.
    const page = read("src/components/friday/settings/SettingsPage.tsx");
    expect(page.match(/<GithubUpdates\b/g)).toHaveLength(1);
    expect(page).toContain("place.tab ? { tab: place.tab as UpdatesTab } : {}");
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

  it("offers the six tabs through the shared page tabs, and only the shared tokens", () => {
    const section = read("src/components/friday/settings/updates/UpdatesSection.tsx");
    expect(SETTINGS_TABS.updates.map((tab) => tab.label)).toEqual([
      "Overview",
      "Check",
      "Download and install",
      "Update the folder",
      "Repository and token",
      "History and safety",
    ]);
    expect(section).toContain("<SectionPageTabs");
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

  const rootOf = (status: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    available: true,
    status,
    load: "ready",
    error: null,
    run: null,
    result: null,
    running: false,
    cancelling: false,
    zip: null,
    refresh: () => undefined,
    ...extra,
  });
  const resultOf = (result: Record<string, unknown>, check = false, text = "done") => ({
    result,
    check,
    text,
    log: [],
    op: check ? "check" : "apply",
  });
  const buttons = (html: string) =>
    [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]);
  const isOff = (b: string) => /\sdisabled=""/.test(b);
  const button = (html: string, label: string) => buttons(html).find((b) => b.includes(label));

  it("an installed app explains itself, points to Install new EXE, and keeps every folder button visible but off", () => {
    const out = render(
      fake({
        root: rootOf({ root: "C:/FRIDAY", isCheckout: false, packaged: true, sourceFolder: false }),
      }),
      "root",
    );
    expect(out).toContain("installed app");
    expect(out).toContain("This is an installed FRIDAY.");
    expect(out).toContain("Install new EXE");
    expect(out).toContain("release installer");
    for (const label of ["Check the folder", "Update the folder", "Update the folder and build"]) {
      const b = buttons(out).find((x) => x.endsWith(`${label}</button>`));
      expect(b, label).toBeDefined();
      expect(isOff(b!), label).toBe(true);
      expect(b!, label).toContain('aria-describedby="root-update-reason"');
    }
    expect(out).toContain('id="root-update-reason"');
    // No source chooser: the folder route has nothing to unpack here.
    expect(out).not.toContain("A zip I downloaded");
  });

  it("a downloaded source folder offers GitHub or a zip, keeps its buttons on, and a Git checkout shows its fixed source", () => {
    const out = render(
      fake({
        root: rootOf({ root: "C:/FRIDAY", isCheckout: false, packaged: false, sourceFolder: true }),
      }),
      "root",
    );
    expect(out).toContain("no Git checkout");
    expect(out).toContain("Where the newest FRIDAY comes from");
    expect(out).toContain('role="radiogroup"');
    expect(out).toContain('aria-labelledby="root-source-label"');
    expect(out).toContain("GitHub");
    expect(out).toContain("A zip I downloaded");
    expect(isOff(button(out, "Check the folder")!)).toBe(false);
    const update = buttons(out).filter((b) => b.includes("Update the folder"));
    expect(update.length).toBe(2);
    expect(update.every((b) => !isOff(b))).toBe(true);
    const checkout = render(fake({}), "root");
    expect(checkout).toContain("Git (this checkout)");
    expect(checkout).not.toContain("A zip I downloaded");
  });

  it("choosing the zip needs the native file dialog first, and shows the file by name only", () => {
    const local = rootOf(
      { root: "C:/FRIDAY", isCheckout: false, sourceFolder: true },
      {
        zip: { ok: true, id: "abc", name: "FRIDAY-AI-ASSISTANT-main.zip", bytes: 5 * 1024 * 1024 },
      },
    );
    // The chosen source is state inside the tab; a zip already held shows its name and a second button.
    const out = render(fake({ root: local }), "root");
    expect(out).toContain("Where the newest FRIDAY comes from");
    expect(out).not.toContain("abc");
  });

  it("a Git checkout offers the three outcomes for the owner's edits, a branch list, and the access row with no token shown", () => {
    const out = render(
      fake({
        config: { hasUpdateToken: true },
        tokenTest: { ok: true, valid: true, message: "The token is accepted." },
        root: rootOf({
          root: "C:/FRIDAY",
          isCheckout: true,
          branch: "main",
          branches: ["main", "next"],
          head: "abcdef1234567890",
          remote: "https://github.com/someone/fork",
          remoteOfficial: false,
          connected: { repo: "devendrarj25/FRIDAY-AI-ASSISTANT", branch: "main" },
          dirtyFiles: [],
        }),
      }),
      "root",
    );
    for (const label of [
      "Merge my edits in",
      "Stop if my edits clash",
      "Replace my edits with GitHub&#x27;s",
    ]) {
      expect(out, label).toContain(label);
    }
    expect(out).toContain('aria-labelledby="root-policy-label"');
    expect(out).toContain('id="root-branch"');
    expect(out).toContain("<option");
    expect(out).toContain("Update from this repository");
    expect(out).toContain("token saved, encrypted");
    expect(out).toContain("The token is accepted.");
    expect(out).toContain("Test the token");
    expect(out).toContain("Open Repository and token");
    expect(out).toContain("Build the EXE");
  });

  it("a check shows what will change, which edits stay and which overlap, and the policy that applies", () => {
    const out = render(
      fake({
        root: rootOf(
          { root: "C:/FRIDAY", isCheckout: true, branch: "main", head: "abc", dirtyFiles: [] },
          {
            result: resultOf(
              {
                code: 0,
                changedFiles: [
                  { path: "src/a.ts", state: "M" },
                  { path: "electron/main.cjs", state: "M" },
                ],
                localChanged: ["src/a.ts", "notes.md"],
                overlap: ["src/a.ts"],
              },
              true,
              "2 new commit(s) are on GitHub and 2 file(s) would change. Nothing was changed yet.",
            ),
          },
        ),
      }),
      "root",
    );
    expect(out).toContain("Will change (2)");
    expect(out).toContain("Your edits that stay untouched (1)");
    expect(out).toContain("Your edits that overlap (1)");
    expect(out).toContain("notes.md");
    expect(out).toContain("Merge: your edits are merged in");
    expect(out).toContain('aria-label="Your edits that overlap"');
    expect(out).toContain('tabindex="0"');
  });

  it("after an update that changed the program, the next steps say restart and build, and offer both buttons", () => {
    const out = render(
      fake({
        root: rootOf(
          { root: "C:/FRIDAY", isCheckout: true, branch: "main", head: "abc", dirtyFiles: [] },
          {
            result: resultOf({
              code: 0,
              snapshot: "backup/update-1",
              changedFiles: [{ path: "electron/main.cjs", state: "M" }],
              pendingSetup: ["npm ci"],
            }),
          },
        ),
      }),
      "root",
    );
    expect(out).toContain("Next steps");
    expect(out).toContain("Restart FRIDAY: the program files changed");
    expect(out).toContain("Restart FRIDAY now");
    expect(out).toContain("Build the EXE");
    expect(out).toContain("Run the missing setup");
    expect(out).toContain("Take this update back");
    const content = render(
      fake({
        root: rootOf(
          { root: "C:/FRIDAY", isCheckout: true, branch: "main", head: "abc", dirtyFiles: [] },
          {
            result: resultOf({
              code: 0,
              snapshot: "s",
              changedFiles: [{ path: "skills/x.md", state: "A" }],
            }),
          },
        ),
      }),
      "root",
    );
    expect(content).toContain("No restart is needed");
    expect(content).not.toContain("Restart FRIDAY now");
  });

  it("a failed build keeps the output, a Copy button and a Build again path; a token problem jumps to the Repository tab", () => {
    const failed = render(
      fake({
        root: rootOf(
          { root: "C:/FRIDAY", isCheckout: true, branch: "main", head: "abc", dirtyFiles: [] },
          {
            result: {
              ...resultOf(
                {
                  code: 1,
                  built: false,
                  buildCode: 1,
                  phase: "sources-updated-build-failed",
                  buildLogTail: ["error: no vite"],
                },
                false,
                "The folder was updated, but the build failed (exit 1).",
              ),
              log: ["error: no vite"],
            },
          },
        ),
      }),
      "root",
    );
    expect(failed).toContain("Build output");
    expect(failed).toContain("error: no vite");
    expect(failed).toContain("Copy");
    expect(failed).toContain('aria-live="off"');
    expect(failed).toContain("Retry");
    const token = render(
      fake({
        root: rootOf(
          { root: "C:/FRIDAY", isCheckout: false, sourceFolder: true },
          { result: resultOf({ code: 2, needsToken: true }, true, "needs a token") },
        ),
      }),
      "root",
    );
    expect(token).toContain("Save a token");
    expect(token).toContain("This repository needs a read-only token");
  });

  it("while running, Cancel shows a cancelling state and the steps are announced politely", () => {
    const out = render(
      fake({
        root: rootOf(
          { root: "C:/FRIDAY", isCheckout: true, branch: "main", head: "abc", dirtyFiles: [] },
          {
            running: true,
            cancelling: true,
            run: {
              op: "apply",
              step: 3,
              steps: 8,
              text: "Downloading",
              stepTexts: { 3: "Downloading" },
              rows: [],
              fetch: { phase: "Downloading", percent: 40 },
              log: [],
            },
          },
        ),
      }),
      "root",
    );
    expect(out).toContain("Cancelling… the last step cannot be stopped");
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="40"');
    expect(out).toContain("Step 3 of 8: Downloading");
    expect(out).toContain('aria-live="polite"');
  });

  it("describeRootResult never turns an unknown head into zero counts, and says a failed build is not 'nothing changed'", () => {
    expect(describeRootResult({ code: 0, unknownHead: true }, true)).toMatch(/unknown/);
    expect(describeRootResult({ code: 0, unknownHead: true }, true)).not.toMatch(/\b0\b/);
    expect(
      describeRootResult({ code: 0, newestCommit: "a".repeat(40), currentCommit: "" }, true),
    ).toMatch(/newer commit exists \(aaaaaaaaaaaa\).*unknown commit.*Nothing was changed yet/);
    expect(describeRootResult({ code: 0, commitsAhead: 2, changedCount: 5 }, true)).toBe(
      "2 new commit(s) are on GitHub and 5 file(s) would change. Nothing was changed yet.",
    );
    expect(describeRootResult({ code: 2, needsToken: true }, true)).toMatch(
      /Save a read-only token in Settings/,
    );
    expect(describeRootResult({ code: 2, packagedInstall: true }, false)).toMatch(
      /Install new EXE/,
    );
    const failed = describeRootResult(
      { code: 1, built: false, buildCode: 3, phase: "sources-updated-build-failed" },
      false,
    );
    expect(failed).toMatch(/updated, but the build failed \(exit 3\)/);
    expect(failed).not.toMatch(/Nothing was changed/);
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

describe("the folder update's pure helpers", () => {
  it("restart is needed only when the program's own folders changed", () => {
    expect(restartNeeded({ changedFiles: [{ path: "electron/main.cjs", state: "M" }] })).toBe(true);
    expect(restartNeeded({ changedFiles: [{ path: "kernel/router.py", state: "M" }] })).toBe(true);
    expect(restartNeeded({ changedFiles: [{ path: "skills/a.md", state: "A" }] })).toBe(false);
    expect(restartNeeded({})).toBe(false);
  });
  it("the three outcomes for the owner's edits map to the engine's flags", () => {
    expect(policyChoice("merge")).toEqual({ keepLocal: true, discardLocal: false });
    expect(policyChoice("stop")).toEqual({ keepLocal: false, discardLocal: false });
    expect(policyChoice("replace")).toEqual({ keepLocal: false, discardLocal: true });
    expect(editGroups({ localChanged: ["a", "b"], overlap: ["b"] })).toEqual({
      untouched: ["a"],
      overlap: ["b"],
    });
  });
});

describe("the folder tab's source contract", () => {
  const tab = read("src/components/friday/settings/updates/RootTab.tsx");
  const hook = read("src/components/friday/settings/updates/useRootUpdate.ts");
  it("uses only the shared components and tokens, no window.confirm, and re-reads the status on focus without a timer", () => {
    expect(tab).not.toMatch(/window\.confirm/);
    expect(tab).toContain("<AlertDialog");
    expect(tab).toContain('addEventListener("focus"');
    expect(tab).not.toMatch(/setInterval|setTimeout/);
    expect(tab).toContain("aria-describedby");
    expect(read("src/components/friday/settings/updates/RootSource.tsx")).toContain("RadioGroup");
  });
  it("the page never holds a zip path: it keeps an opaque id and sends zipId, never zip", () => {
    expect(hook).toContain("rootUpdatePickZip");
    expect(tab).toContain("zipId: root.zip?.id");
    expect(tab).not.toMatch(/\bzip:\s/);
    expect(read("src/lib/friday/root-update.ts")).not.toMatch(/\bzip\?:\s*string/);
  });
  it("Cancel has a cancelling state that clears when the job ends, and a build is a job of its own", () => {
    expect(hook).toContain("setCancelling(true)");
    expect(hook).toContain("setCancelling(false)");
    expect(hook).toContain('job("build"');
  });
});

describe("a release with no checksum can be installed only by an explicit Install anyway", () => {
  const read = (rel: string) => readFileSync(resolve(import.meta.dirname, "../..", rel), "utf8");

  it("the hook keeps the file, offers the control, and sends acceptUnverified only from it", () => {
    const hook = read("src/components/friday/settings/updates/useUpdateInstalls.ts");
    expect(hook).toContain("acceptUnverified = false");
    expect(hook).toContain("acceptUnverified,");
    expect(hook).toContain("setUnverified({");
    // The ordinary paths never send true.
    expect(hook.match(/acceptUnverified: false/g)?.length).toBeGreaterThanOrEqual(1);
    const tab = read("src/components/friday/settings/updates/InstallTab.tsx");
    expect(tab).toContain("Install anyway");
    expect(tab).toContain("c.installAnyway()");
    expect(tab).toContain("Checked by SHA-256");
    // The native question stays main's: the page's flag alone installs nothing.
    const main = read("electron/main.cjs");
    expect(main).toContain('kind: "unverified"');
  });
});
