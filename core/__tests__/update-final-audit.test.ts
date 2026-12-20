/**
 * The update paths for a public and a private repository: a failed check says why (404 with and without a token,
 * 401, rate limit, offline), a Git checkout is never overwritten by a source archive, an update that names packages
 * keeps that fact until the next build, pack updates need a SHA-256 and a newer version, and the CMD update tells a
 * missing credential from a network blip. Fetch is injected; nothing touches the network.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
type Any = any;
const sync = require_("../../electron/github-sync.cjs") as Any;
const updater = require_("../../electron/updater.cjs") as Any;
const sourceUpdate = require_("../../electron/source-update.cjs") as Any;
const record = require_("../../electron/update-record.cjs") as Any;
const updateRoot = require_("../../scripts/update-root.cjs") as Any;

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-update-final-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    url: "",
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    text: async () => text,
    json: async () => (typeof body === "string" ? JSON.parse(body) : body),
    body: null,
  };
}

describe("a failed check says why", () => {
  // The wording of these messages is the app's own text (Settings, Updates): it stays as it was, the status is what is pinned.
  it("404 without a token says the repository was not found and to add a token if it is private", async () => {
    vi.stubGlobal("fetch", async () => reply(404, { message: "Not Found" }));
    const out = await sync.testUpdateSource(root, { repo: "o/r-nf-a" });
    expect(out.ok).toBe(false);
    expect(out.status).toBe(404);
    expect(out.error).toMatch(/Repository not found/i);
    expect(out.error).toMatch(/add a token if it is private/i);
  });

  it("404 with a token says no repository is visible to THAT token (not 'add a token'), and keeps the 404 status", async () => {
    vi.stubGlobal("fetch", async () => reply(404, { message: "Not Found" }));
    const out = await sync.testUpdateSource(root, { repo: "o/r-nf-b", updateToken: "ghp_x" });
    expect(out.ok).toBe(false);
    expect(out.status).toBe(404);
    expect(out.error).toMatch(/no repository with this name to this token/i);
    expect(out.error).toMatch(/Contents: Read-only/);
    expect(out.error).not.toMatch(/add a token/i);
    expect(out.error).not.toContain("ghp_x");
  });

  it("401 with a token reports GitHub's own message and the 401 status", async () => {
    vi.stubGlobal("fetch", async () => reply(401, { message: "Bad credentials" }));
    const out = await sync.testUpdateSource(root, { repo: "o/r-401", updateToken: "ghp_x" });
    expect(out.ok).toBe(false);
    expect(out.status).toBe(401);
    expect(out.error).toMatch(/Bad credentials/i);
  });

  it("offline is reported as unreachable with status 0", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("getaddrinfo ENOTFOUND api.github.com");
    });
    const out = await sync.checkUpdate(root, { repo: "o/r-off", channel: "release" });
    expect(out.ok).toBe(false);
    expect(out.status).toBe(0);
    expect(out.error).toMatch(/unreachable/i);
  });

  it("reads the token expiry header", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      String(url).includes("/releases")
        ? reply(200, [])
        : reply(
            200,
            { full_name: "o/r-exp", private: true, permissions: { pull: true } },
            { "github-authentication-token-expiration": "2030-01-02 03:04:05 UTC" },
          ),
    );
    const out = await sync.testUpdateSource(root, { repo: "o/r-exp", updateToken: "github_pat_x" });
    expect(out.ok).toBe(true);
    expect(out.tokenExpiresAt).toBe(Date.parse("2030-01-02 03:04:05 UTC"));
  });
});

describe("the Updates panel does not hide a failed check", () => {
  it("returns checkError beside an empty list, and clears it when the check works", async () => {
    const failed = await updater.checkAllUpdates({
      version: "1.0.0.0",
      scan: { root, plugins: [] },
      appUpdate: async () => ({ error: "Repository answers 404 without a token.", status: 404 }),
    });
    expect(failed.updates).toEqual([]);
    expect(failed.checkError).toMatchObject({ status: 404 });
    const thrown = await updater.checkAllUpdates({
      version: "1.0.0.0",
      scan: { root, plugins: [] },
      appUpdate: async () => {
        throw new Error("boom");
      },
    });
    expect(thrown.checkError.message).toMatch(/boom/);
    const fine = await updater.checkAllUpdates({
      version: "1.0.0.0",
      scan: { root, plugins: [] },
      appUpdate: async () => null,
    });
    expect(fine.checkError).toBeUndefined();
  });

  it("main asks the test channel for a TEST build and records the failure in the existing place", () => {
    const main = fs.readFileSync(path.resolve(__dirname, "../../electron/main.cjs"), "utf8");
    expect(main).toMatch(/BUILD_CHANNEL\.isTest \? \{ updateChannel: "test" \}/);
    expect(main).toMatch(/found\.checkError/);
    expect(main).toMatch(/permanent/);
  });
});

describe("a Git checkout is updated by npm run update:root only", () => {
  it("blocks a source archive over a folder that has .git", () => {
    expect(sourceUpdate.gitCheckoutBlock(root)).toBeNull();
    fs.mkdirSync(path.join(root, ".git"));
    const blocked = sourceUpdate.gitCheckoutBlock(root);
    expect(blocked).toMatchObject({ ok: false, applied: false, sourceUpdateBlocked: true });
    expect(blocked.error).toMatch(/npm run update:root/);
  });

  it("applyStaged refuses before it touches anything", async () => {
    fs.mkdirSync(path.join(root, ".git"));
    const out = await sourceUpdate.applyStaged({ root, importer: {}, scan: {}, tag: "v1" });
    expect(out.sourceUpdateBlocked).toBe(true);
    expect(fs.existsSync(path.join(root, "updates"))).toBe(false);
  });

  it("the branch check treats Git HEAD as installed, so a CMD update clears 'available'", async () => {
    const sha = "a".repeat(40);
    fs.mkdirSync(path.join(root, ".git"));
    fs.writeFileSync(path.join(root, ".git", "HEAD"), `${sha}\n`);
    vi.stubGlobal("fetch", async (url: string) =>
      String(url).includes("/commits/")
        ? reply(200, { sha, commit: { message: "m", committer: { date: "2030-01-01T00:00:00Z" } } })
        : reply(404, {}),
    );
    const out = await sync.checkUpdate(root, {
      repo: "o/r-git",
      channel: "branch",
      branch: "main",
      appliedRef: "b".repeat(40),
    });
    expect(out.ok).toBe(true);
    expect(out.updateAvailable).toBe(false);
    expect(out.appliedRef).toBe(sha);
  });
});

describe("an update that changed packages keeps the stale-build fact", () => {
  it("is stale until a build clears pendingSetup", () => {
    fs.mkdirSync(path.join(root, "system"), { recursive: true });
    record.recordUpdate(root, {
      updatedBy: "in-app",
      pendingSetup: ["npm ci", "npm run build:win"],
    });
    expect(record.readRecord(root).pendingSetup).toEqual(["npm ci", "npm run build:win"]);
    expect(record.staleBuild({ root }).state).toBe("stale");
    expect(record.staleLine({ root })).toBe(record.STALE_LINE);
    record.recordUpdate(root, { updatedBy: "build", pendingSetup: [] });
    expect(record.staleBuild({ root }).state).not.toBe("stale");
  });

  it("the build writer clears it", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/build-pipeline.cjs"),
      "utf8",
    );
    expect(src).toMatch(/pendingSetup: \[\]/);
  });
});

describe("pack updates need a digest, a newer version and https", () => {
  const sha = createHash("sha256").update("x").digest("hex");
  async function feed(remote: Any, item = "1.0.0") {
    const http = await import("node:http");
    const server = http.createServer((_q, r) => {
      r.writeHead(200, { "content-type": "application/json" });
      r.end(JSON.stringify(remote));
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
    const port = (server.address() as { port: number }).port;
    const dir = path.join(root, "plugins", "p");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "manifest.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ id: "p", version: item, updateUrl: `http://127.0.0.1:${port}/f` }),
    );
    try {
      return await updater.checkAllUpdates({
        version: "1.0.0.0",
        scan: { root, plugins: [{ id: "p", name: "p", version: item, manifestFile: file }] },
        appUpdate: async () => null,
      });
    } finally {
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  }

  it("offers a newer, digested, https download", async () => {
    const out = await feed({
      version: "2.0.0",
      sha256: sha,
      download: "https://example.test/p.tar",
    });
    expect(out.updates).toHaveLength(1);
    expect(out.updates[0].sha256).toBe(sha);
  });
  it("does not offer: no digest, a downgrade, the same version, or plain http", async () => {
    expect(
      (await feed({ version: "2.0.0", download: "https://example.test/p.tar" })).updates,
    ).toHaveLength(0);
    expect(
      (await feed({ version: "0.9.0", sha256: sha, download: "https://example.test/p.tar" }))
        .updates,
    ).toHaveLength(0);
    expect(
      (await feed({ version: "1.0.0", sha256: sha, download: "https://example.test/p.tar" }))
        .updates,
    ).toHaveLength(0);
    expect(
      (await feed({ version: "2.0.0", sha256: sha, download: "http://example.test/p.tar" }))
        .updates,
    ).toHaveLength(0);
  });
  it("applyUpdate refuses an entry with no digest or an http address", async () => {
    const a = await updater.applyUpdate({
      root,
      update: { kind: "plugin", id: "p", available: "2", download: "https://e.test/p.tar" },
    });
    expect(a.ok).toBe(false);
    expect(a.error).toMatch(/SHA-256/);
    const b = await updater.applyUpdate({
      root,
      update: {
        kind: "plugin",
        id: "p",
        available: "2",
        sha256: sha,
        download: "http://e.test/p.tar",
      },
    });
    expect(b.ok).toBe(false);
    expect(b.error).toMatch(/https/);
  });
});

describe("update:root tells a missing credential from a network blip", () => {
  it("classifies Git's stderr", () => {
    const f = updateRoot.fetchFailureAdvice as (s: string, b: string) => string;
    expect(
      f(
        "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
        "main",
      ),
    ).toMatch(/private|credential/i);
    expect(f("remote: Repository not found.\nfatal: Authentication failed", "main")).toMatch(
      /never reads or stores a token/,
    );
    expect(f("fatal: couldn't find remote ref refs/heads/zzz", "zzz")).toMatch(
      /no branch named zzz/,
    );
    expect(f("schannel: SEC_E_UNTRUSTED_ROOT", "main")).toMatch(/certificate/i);
    expect(f("error: RPC failed; HTTP 429 rate limit", "main")).toMatch(/rate limit/i);
    expect(f("fatal: unable to access: Could not resolve host: github.com", "main")).toBe("");
  });
});

// Last: a used-up limit closes the shared request gate for this process.
describe("a used-up request limit", () => {
  it("a used-up limit is a rate limit with a time, not a bad token", async () => {
    vi.stubGlobal("fetch", async () =>
      reply(
        403,
        { message: "API rate limit exceeded" },
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600),
        },
      ),
    );
    const out = await sync.checkUpdate(root, { repo: "o/r-rl", channel: "release" });
    expect(out.ok).toBe(false);
    expect(out.rateLimited).toBe(true);
    expect(out.error).toMatch(/rate limit/i);
  });
});

describe("a file held for a moment by a virus scan does not fail the source swap", () => {
  const safe = require_("../../electron/safe-write.cjs") as Any;
  it("retries EBUSY twice and then copies", () => {
    let calls = 0;
    const waits: number[] = [];
    safe.copyFileWithRetry("a", "b", {
      fsApi: {
        copyFileSync: () => {
          calls += 1;
          if (calls <= 2) throw Object.assign(new Error("busy"), { code: "EBUSY" });
        },
      },
      wait: (ms: number) => waits.push(ms),
    });
    expect(calls).toBe(3);
    expect(waits.length).toBe(2);
  });
  it("throws a real error at once for anything that is not a lock", () => {
    let calls = 0;
    expect(() =>
      safe.copyFileWithRetry("a", "b", {
        fsApi: {
          copyFileSync: () => {
            calls += 1;
            throw Object.assign(new Error("gone"), { code: "ENOENT" });
          },
        },
        wait: () => {},
      }),
    ).toThrow(/gone/);
    expect(calls).toBe(1);
  });
  it("the importer copies through the retrying helper", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../electron/importer.cjs"), "utf8");
    expect(src).toMatch(/copyFileWithRetry\(\s*extendedPath\(file\.full\),\s*target\s*\)/);
    expect(src).toContain("const target = extendedPath(path.join(root, file.dest));");
  });
});

describe("a handed-over version settles into one truth", () => {
  it("pendingVersion becomes version when the next start proves it, and is dropped when it failed", () => {
    fs.mkdirSync(path.join(root, "system"), { recursive: true });
    record.recordUpdate(root, {
      updatedBy: "in-app",
      version: "1.2.5.7",
      pendingVersion: "1.2.5.8",
    });
    expect(record.readRecord(root)).toMatchObject({
      version: "1.2.5.7",
      pendingVersion: "1.2.5.8",
    });
    expect(record.settlePending(root, { installed: true, version: "1.2.5.8" }).settled).toBe(true);
    expect(record.readRecord(root)).toMatchObject({ version: "1.2.5.8", pendingVersion: "" });
    // Nothing pending: nothing is written (no history entry).
    const before = record.readRecord(root).history.length;
    expect(record.settlePending(root, { installed: true, version: "9" }).settled).toBe(false);
    expect(record.readRecord(root).history.length).toBe(before);

    record.recordUpdate(root, { pendingVersion: "1.2.5.9" });
    record.settlePending(root, { installed: false });
    expect(record.readRecord(root)).toMatchObject({ version: "1.2.5.8", pendingVersion: "" });

    // "auto" compares with the running version: a refused Setup leaves the old one running.
    record.recordUpdate(root, { pendingVersion: "1.2.5.9" });
    record.settlePending(root, { installed: "auto", version: "v1.2.5.8" });
    expect(record.readRecord(root)).toMatchObject({ version: "1.2.5.8", pendingVersion: "" });
    record.recordUpdate(root, { pendingVersion: "1.2.5.9" });
    record.settlePending(root, { installed: "auto", version: "1.2.5.9" });
    expect(record.readRecord(root).version).toBe("1.2.5.9");
  });

  it("is wired: the hand-over notes it, the start settles it, the build clears it", () => {
    const main = fs.readFileSync(path.resolve(__dirname, "../../electron/main.cjs"), "utf8");
    expect(main).toMatch(/pendingVersion: String\(staged\.version/);
    expect(main).toMatch(/settlePending\(root,/);
    const build = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/build-pipeline.cjs"),
      "utf8",
    );
    expect(build).toMatch(/pendingVersion: ""/);
  });
});

describe("a folder without .git updated by update:root is not offered the same commit again", () => {
  const head = (sha: string) => async (url: string) =>
    String(url).includes("/commits/")
      ? reply(200, { sha, commit: { message: "m", committer: { date: "2030-01-01T00:00:00Z" } } })
      : reply(200, { status: "ahead", files: [] });

  it("reads the update record's sourceCommit: equal to the branch head means up to date", async () => {
    const sha = "c".repeat(40);
    fs.mkdirSync(path.join(root, "system"), { recursive: true });
    expect(record.recordUpdate(root, { updatedBy: "cmd", sourceCommit: sha }).ok).toBe(true);
    vi.stubGlobal("fetch", head(sha));
    const out = await sync.checkUpdate(root, {
      repo: "o/r-archive",
      updateToken: "t",
      channel: "branch",
      branch: "main",
      appliedRef: "b".repeat(40),
    });
    expect(out.ok).toBe(true);
    expect(out.updateAvailable).toBe(false);
    expect(out.appliedRef).toBe(sha);
    expect(out.gitCheckout).toBeUndefined();
  });

  it("still offers a newer head, against the folder's record first and the shared applied ref only without one", async () => {
    const recorded = "c".repeat(40);
    const remote = "d".repeat(40);
    // No record yet: the applied ref (an earlier in-app source update) is the only base there is.
    vi.stubGlobal("fetch", head(remote));
    const appliedOnly = await sync.checkUpdate(root, {
      repo: "o/r-archive1",
      updateToken: "t",
      channel: "branch",
      branch: "main",
      appliedRef: "b".repeat(40),
    });
    expect(appliedOnly).toMatchObject({ updateAvailable: true, appliedRef: "b".repeat(40) });
    fs.mkdirSync(path.join(root, "system"), { recursive: true });
    record.recordUpdate(root, { updatedBy: "cmd", sourceCommit: recorded });
    // appliedRef is shared with the release channel (a tag after an installer update): the folder's record wins.
    const withApplied = await sync.checkUpdate(root, {
      repo: "o/r-archive2",
      updateToken: "t",
      channel: "branch",
      branch: "main",
      appliedRef: "b".repeat(40),
    });
    expect(withApplied).toMatchObject({ updateAvailable: true, appliedRef: recorded });
    const recordOnly = await sync.checkUpdate(root, {
      repo: "o/r-archive3",
      updateToken: "t",
      channel: "branch",
      branch: "main",
      appliedRef: null,
    });
    expect(recordOnly).toMatchObject({
      updateAvailable: true,
      appliedRef: recorded,
      compareStatus: "ahead",
    });
  });
});
