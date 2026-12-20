/**
 * Settings > Updates tells one truth:
 *  - a status read, another job's event, an "end" or a late event never leaves a phantom "Update the folder · running";
 *  - a status read answers while a job runs (no busy refusal), and overlapping reads share one worker;
 *  - only the jobs that stream progress send the closing "end" event;
 *  - the CONNECTED chip and the access pill read the same test, kept in the session (no "Not tested yet" beside it);
 *  - a used-up API limit is "rate-limited" with its reset time, never "offline";
 *  - a save that changes nothing asks GitHub nothing, and one Test connection press is one test;
 *  - the official-repository link is off when that repository is already set;
 *  - an installed app's check also reports its FRIDAY source folder (new commits without a release).
 * Pure: fake workers and stubbed fetch; nothing touches the network or this machine's folders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdatesProvider } from "../../src/components/friday/settings/updates/UpdatesContext";
import { UpdateAlerts } from "../../src/components/friday/settings/updates/UpdateAlerts";
import { createRequire } from "node:module";
import { foldRootEvent, type RootRunState } from "../../src/lib/friday/root-update";
import {
  DEFAULT_GITHUB_CONFIG,
  connectionLabel,
  effectiveConnectionTest,
  repoSlug,
  sessionOffline,
  type GithubConnection,
} from "../../src/lib/friday/github-updates";
import {
  classifyAccess,
  connectionView,
  installedSourceRef,
  isOfficialRepo,
  unchangedPatch,
} from "../../src/components/friday/settings/updates/shared";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const rootUpdate = require_(path.join(ROOT, "electron/root-update.cjs"));
const sync = require_(path.join(ROOT, "electron/github-sync.cjs"));

const run = (op: RootRunState["op"] = "apply"): RootRunState => ({
  op,
  step: 0,
  steps: 8,
  text: "",
  stepTexts: {},
  rows: [],
  fetch: null,
  log: [],
});

describe("the folder tab never shows a run nobody started", () => {
  it("no run of this page: every event, an end of a status read included, leaves it at none", () => {
    for (const event of [
      { type: "end" as const, op: "status", at: 1 },
      { type: "end" as const, op: "check", at: 1, code: 0 },
      { type: "done" as const, at: 1 },
      { type: "step" as const, step: 3, steps: 8, text: "late", at: 1, op: "apply" },
      { type: "log" as const, line: "late line", at: 1, op: "apply" },
    ]) {
      expect(foldRootEvent(null, event)).toBeNull();
    }
  });

  it("the page's own run follows its own op only; end and done change nothing", () => {
    const mine = run("check");
    const stepped = foldRootEvent(mine, {
      type: "step",
      step: 2,
      steps: 8,
      text: "Fetch",
      at: 1,
      op: "check",
    });
    expect(stepped).toMatchObject({ step: 2, text: "Fetch", stepTexts: { 2: "Fetch" } });
    expect(foldRootEvent(stepped, { type: "log", line: "other", at: 1, op: "build" })).toBe(
      stepped,
    );
    expect(foldRootEvent(stepped, { type: "end", at: 1, op: "check", code: 0 })).toBe(stepped);
    expect(foldRootEvent(stepped, { type: "done", at: 1 })).toBe(stepped);
    const logged = foldRootEvent(stepped, { type: "log", line: "ok", at: 1, op: "check" });
    expect(logged?.log).toEqual(["ok"]);
  });

  it("the hook builds no run from an event and keeps the last status on a busy reply", () => {
    const hook = read("src/components/friday/settings/updates/useRootUpdate.ts");
    expect(hook).toContain("foldRootEvent(runRef.current, event)");
    expect(hook).not.toContain("runRef.current ?? {");
    expect(hook).toContain("if (next.busy) {");
    expect(hook).toContain("running: run !== null || status?.running === true");
  });
});

/** Fake workers: each job is an emitter the test answers by hand. */
function fakeWorkers() {
  const jobs: Array<{ op: string }> = [];
  const live: EventEmitter[] = [];
  const worker = (job: { op: string }) => {
    jobs.push(job);
    const emitter = new EventEmitter();
    live.push(emitter);
    return emitter;
  };
  return { jobs, live, worker };
}

describe("status reads run beside a job, and only progress jobs send end", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const make = () => {
    const fake = fakeWorkers();
    const sent: Array<{ channel: string; payload: Record<string, unknown> }> = [];
    const updater = rootUpdate.create({
      getRoot: () => "/x/FRIDAY",
      getToken: () => "",
      send: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload }),
      worker: fake.worker,
    });
    return { ...fake, sent, updater };
  };

  it("lists which ops stream progress", () => {
    expect([...rootUpdate.PROGRESS_OPS].sort()).toEqual(
      ["apply", "build", "check", "retry-setup", "undo"].sort(),
    );
    for (const op of ["status", "snapshots", "remove-snapshot", "trust-folder"]) {
      expect(rootUpdate.PROGRESS_OPS).not.toContain(op);
    }
  });

  it("a status read during an apply answers with the status, not busy, and sends no event", async () => {
    const { updater, live, jobs, sent } = make();
    const apply = updater.apply({});
    const read1 = updater.readStatus();
    const read2 = updater.readStatus();
    await tick();
    // Two overlapping reads share one worker.
    expect(jobs.map((j) => j.op)).toEqual(["apply", "status"]);
    live[1]!.emit("message", { kind: "event", event: { type: "log", line: "x", at: 1 } });
    live[1]!.emit("message", { kind: "result", result: { ok: true, root: "/x/FRIDAY" } });
    const [a, b] = await Promise.all([read1, read2]);
    expect(a).toEqual({ ok: true, root: "/x/FRIDAY" });
    expect(b).toBe(a);
    expect(a).not.toHaveProperty("busy");
    expect(sent).toEqual([]);
    // The apply still holds the one-job slot; its end event still arrives.
    expect(updater.running()).toMatchObject({ op: "apply" });
    live[0]!.emit("message", { kind: "result", result: { code: 0 } });
    await apply;
    expect(sent.at(-1)!.payload).toMatchObject({ type: "end", op: "apply", code: 0 });
    // A new read after the first settled starts a fresh worker.
    void updater.readStatus();
    await tick();
    expect(jobs.length).toBe(3);
  });

  it("a read begun during a job is not handed to a caller after that job ended (the refresh sees the new folder)", async () => {
    const { updater, live, jobs } = make();
    const apply = updater.apply({});
    const during = updater.readStatus();
    await tick();
    expect(jobs.map((j) => j.op)).toEqual(["apply", "status"]);
    live[0]!.emit("message", { kind: "result", result: { code: 0 } });
    await apply;
    // The apply ended while the first read is still in flight: the after-job refresh starts its own read.
    const after = updater.readStatus();
    await tick();
    expect(jobs.map((j) => j.op)).toEqual(["apply", "status", "status"]);
    live[1]!.emit("message", {
      kind: "result",
      result: { ok: true, record: { sourceCommit: "old" } },
    });
    live[2]!.emit("message", {
      kind: "result",
      result: { ok: true, record: { sourceCommit: "new" } },
    });
    expect(await during).toMatchObject({ record: { sourceCommit: "old" } });
    expect(await after).toMatchObject({ record: { sourceCommit: "new" } });
  });

  it("snapshots, a removal and a trust fix send no end event", async () => {
    const { updater, live, sent } = make();
    for (const call of [
      () => updater.snapshots(),
      () => updater.removeSnapshot("a"),
      () => updater.trustFolder(),
    ]) {
      const job = call();
      live.at(-1)!.emit("message", { kind: "result", result: { ok: true } });
      await job;
    }
    expect(sent).toEqual([]);
  });

  it("main reads the status through the read-only route and sends running as a plain boolean", () => {
    const main = read("electron/main.cjs");
    const handler = main.slice(main.indexOf('ipcMain.handle("root-update:status"'));
    const body = handler.slice(0, handler.indexOf("\n});\n"));
    expect(body).toContain("await rootUpdater.readStatus()");
    expect(body).toContain("running: Boolean(job)");
    expect(body).toContain('runningOp: job ? job.op : ""');
  });
});

describe("one truth for the connection", () => {
  let root = "";
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-session-truth-"));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("connect() on a public repository keeps its test, and the pill then agrees with the CONNECTED chip", async () => {
    await sync.writeConfig(root, { repo: "o/public-truth", updateToken: "t" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const text = String(url);
        if (text.endsWith("/repos/o/public-truth"))
          return new Response(
            JSON.stringify({
              full_name: "o/public-truth",
              private: false,
              default_branch: "main",
              permissions: { pull: true },
            }),
            { status: 200 },
          );
        if (text.includes("/releases"))
          return new Response(JSON.stringify([{ tag_name: "v1.0.0.0", name: "v1", assets: [] }]), {
            status: 200,
          });
        if (text.includes("/rate_limit"))
          return new Response(
            JSON.stringify({ resources: { core: { remaining: 4999, limit: 5000 } } }),
            {
              status: 200,
            },
          );
        return new Response("{}", { status: 404 });
      }),
    );
    const session: GithubConnection = await sync.connect(root);
    expect(session.state).toBe("connected");
    expect(session.test).toMatchObject({ ok: true, repo: "o/public-truth", private: false });
    expect(session.test?.testedAt).toBeGreaterThan(0);
    expect(JSON.stringify(session)).not.toContain('"t"');
    expect(sync.connection().test).toMatchObject({ ok: true });
    // No test pressed on this page: the session's own test decides the pill.
    const tested = effectiveConnectionTest(null, session);
    const access = classifyAccess({
      hasUpdateToken: true,
      testOk: tested?.ok,
      isPrivate: tested?.private,
      authenticated: false,
      sessionState: session.state,
    });
    expect(access).toBe("public-no-token");
    expect(access).not.toBe("unknown");
  });

  it("a page's own newer test wins over the session's", () => {
    const local = { ok: false, error: "x", status: 404 };
    expect(effectiveConnectionTest(local, { state: "connected", test: { ok: true } })).toBe(local);
    expect(effectiveConnectionTest(null, { state: "unknown" })).toBeNull();
    expect(
      effectiveConnectionTest(null, { state: "connected", test: { ok: true, notes: ["a", "b"] } })
        ?.warning,
    ).toBe("a b");
  });

  it("a rate-limited session is its own state with a label, and the page is not offline", () => {
    expect(connectionLabel("rate-limited")).toBe("RATE LIMITED");
    expect(sessionOffline({ state: "rate-limited", rateLimitedUntil: 1 })).toBe(false);
    expect(sessionOffline({ state: "offline" })).toBe(true);
    expect(sessionOffline({ state: "connected" }, false)).toBe(true);
    const view = connectionView({
      connection: null,
      session: { state: "rate-limited", rateLimitedUntil: Date.now() + 60_000 },
      check: null,
      hasUpdateToken: false,
      online: true,
    });
    expect(view).toMatchObject({ offline: false, rateLimited: true, access: "rate-limited" });
    expect(view.rateLimitedUntil).toBeGreaterThan(Date.now());
    const alerts = read("src/components/friday/settings/updates/UpdateAlerts.tsx");
    expect(alerts).toContain("const limited = c.rateLimited === true;");
    expect(alerts).toContain("GitHub's API limit is used up");
  });

  it("a rate-limited session stops saying so once its reset time has passed", () => {
    const view = connectionView({
      connection: null,
      session: { state: "rate-limited", rateLimitedUntil: Date.now() - 1_000 },
      check: null,
      hasUpdateToken: false,
      online: true,
    });
    expect(view.rateLimited).toBe(false);
    expect(view.access).not.toBe("rate-limited");
    const overview = read("src/components/friday/settings/updates/OverviewTab.tsx");
    expect(overview).toContain("c.rateLimited && !check?.ok");
    expect(overview).not.toContain('session.state === "rate-limited"');
  });

  it("a session set from a newer test replaces the page's older answer", () => {
    const controller = read("src/components/friday/settings/updates/useUpdatesController.ts");
    const listener = controller.slice(controller.indexOf("onGithubConnection((next) =>"));
    expect(listener.slice(0, 200)).toContain("setSession(next);");
    expect(listener.slice(0, 200)).toContain("if (next.test) setConnection(null);");
  });

  it("sessionFromTest maps a limit to rate-limited with its reset time, and a network failure to offline", async () => {
    await sync.writeConfig(root, { repo: "o/r" });
    const until = Date.now() + 60_000;
    const limited = await sync.sessionFromTest(root, {
      ok: false,
      status: 403,
      rateLimited: true,
      rateLimitedUntil: until,
      error: "GitHub's API limit is used up until 03:59.",
    });
    expect(limited).toMatchObject({ state: "rate-limited", rateLimitedUntil: until });
    const offline = await sync.sessionFromTest(root, {
      ok: false,
      status: 0,
      offline: true,
      error: "down",
    });
    expect(offline.state).toBe("offline");
  });
});

describe("the anonymous GitHub budget is spent only on real changes", () => {
  it("sourceChanged: the same values cost nothing; a repository, branch or token change re-tests", () => {
    const before = { repo: "o/r", branch: "main" };
    expect(sync.sourceChanged(before, { repo: "o/r", branch: "main" }, { repo: "o/r" })).toBe(
      false,
    );
    expect(sync.sourceChanged(before, { repo: "O/R", branch: "main" }, {})).toBe(false);
    expect(sync.sourceChanged(before, { repo: "o/other", branch: "main" }, {})).toBe(true);
    expect(sync.sourceChanged(before, { repo: "o/r", branch: "dev" }, {})).toBe(true);
    expect(sync.sourceChanged(before, before, { updateToken: "x" })).toBe(true);
    expect(sync.sourceChanged(before, before, { autoCheck: false })).toBe(false);
  });

  it("main reconnects after a save only when the source changed, and Test connection sets the session itself", () => {
    const main = read("electron/main.cjs");
    const set = main.slice(
      main.indexOf('ipcMain.handle("github:set-config"'),
      main.indexOf('ipcMain.handle("github:test"'),
    );
    expect(set).toContain("githubSync.sourceChanged(before, githubSync.readConfig(root), next)");
    expect(set).toContain("if (result.ok && (changed || stale)) await reconnectGithub();");
    // A used-up limit is not asked again before its reset time, and is tested again after it.
    expect(set).toContain(
      '(now.state === "rate-limited" && (!now.rateLimitedUntil || now.rateLimitedUntil > Date.now()))',
    );
    const test = main.slice(
      main.indexOf('ipcMain.handle("github:test"'),
      main.indexOf('ipcMain.handle("github:check"'),
    );
    expect(test).toContain(
      'send("github:connection", await githubSync.sessionFromTest(root, test))',
    );
    const actions = read("src/components/friday/settings/updates/useUpdateActions.ts");
    const press = actions.slice(actions.indexOf("const testConnection = () =>"));
    expect(press.slice(0, 900)).not.toContain("refreshSession(true)");
    expect(press.slice(0, 900).match(/githubTest\(/g)?.length).toBe(1);
  });

  it("unchangedPatch: a blur with the saved values, or the same repository as a URL, is not sent", () => {
    const saved = {
      ...DEFAULT_GITHUB_CONFIG,
      repo: "devendrarj25/FRIDAY-AI-ASSISTANT",
      branch: "main",
    };
    expect(unchangedPatch({ repo: "devendrarj25/FRIDAY-AI-ASSISTANT" }, saved)).toBe(true);
    expect(
      unchangedPatch({ repo: "https://github.com/devendrarj25/friday-ai-assistant.git" }, saved),
    ).toBe(true);
    expect(unchangedPatch({ branch: "main" }, saved)).toBe(true);
    expect(unchangedPatch({ branch: "dev" }, saved)).toBe(false);
    expect(unchangedPatch({ repo: "o/other" }, saved)).toBe(false);
    expect(unchangedPatch({ repo: saved.repo, updateToken: "x" }, saved)).toBe(false);
    expect(unchangedPatch({ updateToken: null }, saved)).toBe(false);
    const controller = read("src/components/friday/settings/updates/useUpdatesController.ts");
    expect(controller).toContain(
      "if (unchangedPatch(next, confirmed.current) && writer.pending() === 0)",
    );
  });
});

describe("buttons that only read GitHub stay live during a folder update", () => {
  it("Test connection, Check for updates and the token buttons wait for this page's job only", () => {
    const repo = read("src/components/friday/settings/updates/RepositoryTab.tsx");
    expect(repo).toContain("const locked = c.locked;");
    expect(repo).not.toContain("const locked = c.blocked;");
    const check = read("src/components/friday/settings/updates/CheckTab.tsx");
    expect(check).toContain("disabled={!desktop || c.locked} onClick={() => c.testConnection()}");
    expect(check).toContain("disabled={!desktop || c.locked} onClick={() => c.checkNow()}");
    expect(check).not.toContain("c.blocked} onClick={() => c.checkNow()}");
    // Changing files still waits for a folder update.
    expect(read("src/components/friday/settings/updates/InstallTab.tsx")).toContain(
      "const locked = c.blocked;",
    );
  });

  it("the official-repository link is off when that repository is set, whatever its spelling", () => {
    const official = "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT";
    expect(repoSlug(official)).toBe("devendrarj25/friday-ai-assistant");
    expect(isOfficialRepo("devendrarj25/FRIDAY-AI-ASSISTANT", official)).toBe(true);
    expect(isOfficialRepo("someone/fork", official)).toBe(false);
    expect(isOfficialRepo("", official)).toBe(false);
    expect(read("src/components/friday/settings/updates/RepositoryTab.tsx")).toContain(
      "isOfficialRepo(config.repo, PROJECT_IDENTITY.repository)",
    );
  });
});

describe("an installed app sees new commits in its FRIDAY folder", () => {
  it("github:check adds the folder state beside a release check", () => {
    const main = read("electron/main.cjs");
    const check = main.slice(main.indexOf('ipcMain.handle("github:check"'));
    const body = check.slice(0, check.indexOf("\n});\n"));
    expect(body).toContain('result.channel !== "branch"');
    expect(body).toContain("await githubSync.checkFolder(getWorkspaceRoot()");
    expect(body).toContain("...(folder ? { folder } : {})");
  });

  it("the installed ref is the folder's commit (with its build id), not a shared release tag", () => {
    const B = "b".repeat(40);
    const config = { appliedRef: "v1.3.5.7" };
    const record = {
      updatedAt: "",
      updatedBy: "cmd",
      sourceCommit: B,
      branch: "main",
      builtCommit: B,
      buildId: "20261216-1",
      version: "",
      localChanges: [],
      pendingSetup: [],
      history: [],
    };
    expect(installedSourceRef({ config, rootStatus: { record } })).toBe(
      `${B.slice(0, 12)} · build 20261216-1`,
    );
    expect(installedSourceRef({ config, rootStatus: { head: "c".repeat(40), record } })).toBe(
      "c".repeat(12),
    );
    expect(installedSourceRef({ config })).toBe("v1.3.5.7");
    expect(installedSourceRef({ config: { appliedRef: null } })).toBe("");
  });

  it("Overview names a folder behind GitHub instead of 'Up to date' and offers Update the folder", () => {
    const overview = read("src/components/friday/settings/updates/OverviewTab.tsx");
    const headline = overview.slice(
      overview.indexOf("const headline"),
      overview.indexOf("const nextCheck"),
    );
    expect(headline.indexOf("folder?.behind")).toBeGreaterThan(0);
    expect(headline.indexOf("folder?.behind")).toBeLessThan(headline.indexOf('"Up to date"'));
    expect(headline).toContain("Folder behind GitHub");
    expect(overview).toContain("if (folderNews)");
    expect(overview).toContain('onClick={() => c.goTab("root")}');
  });
});

describe("the alerts say 'rate limit' with its time, never 'offline', for a used-up limit", () => {
  const alerts = (over: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(
        UpdatesProvider,
        {
          value: {
            desktop: true,
            locked: false,
            blocked: true,
            lockHolder: null,
            stored: { applying: false, phase: "idle", lastFailure: null },
            checkError: null,
            installError: null,
            offline: false,
            rateLimited: false,
            progress: null,
            offerBackup: null,
            pipeline: "idle",
            ...over,
          } as never,
        },
        createElement(UpdateAlerts),
      ),
    );

  it("a rate-limited check names the limit and keeps Retry live during a folder update", () => {
    const out = alerts({
      checkError: "GitHub's API limit is used up until 03:59.",
      rateLimited: true,
      rateLimitedUntil: Date.UTC(2030, 0, 1, 3, 59),
    });
    expect(out).toContain("GitHub&#x27;s API limit is used up until");
    expect(out).not.toContain("this PC looks offline");
    // blocked (a folder update) does not grey out a read of GitHub; only this page's own job (locked) would.
    const retry = (html: string) =>
      html.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*Retry<\/button>/)?.[0] ?? "";
    expect(retry(out)).not.toBe("");
    expect(retry(out)).not.toContain('disabled=""');
    const busy = alerts({ checkError: "x", rateLimited: true, locked: true });
    expect(retry(busy)).toContain('disabled=""');
  });

  it("a real network failure still says offline", () => {
    const out = alerts({ checkError: "fetch failed", offline: true });
    expect(out).toContain("this PC looks offline");
  });
});
