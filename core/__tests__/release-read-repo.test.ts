/**
 * The update READS of the release module (the release list and the installer bundles) follow the official FRIDAY
 * repository when no repository is saved, like the update check does (github-sync updateRepo). A repository the owner
 * removed on purpose stays removed, and dispatching a release or a workflow still needs a connected repository.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const sync = require_(path.resolve(process.cwd(), "electron/github-sync.cjs"));
const release = require_(path.resolve(process.cwd(), "electron/github-release.cjs"));
const vendor = require_(path.resolve(process.cwd(), "electron/vendor-sources.cjs"));

let root = "";
const seen: string[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-read-repo-"));
  vendor.resetGithubGates();
  seen.length = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    seen.push(String(url));
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("update reads follow the official repository when none is saved", () => {
  it("the release list and the installer bundles read the official repository", async () => {
    const official = sync.updateRepo({});
    expect(official).toMatch(/^[\w.-]+\/[\w.-]+$/);
    expect((await release.listReleases(root)).ok).toBe(true);
    expect((await release.listInstallerBundles(root)).ok).toBe(true);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const url of seen) expect(url).toContain(`/repos/${official}/releases`);
  });

  it("a saved repository wins over the official one", async () => {
    expect((await release.listReleases(root, { repo: "someone/fork" })).ok).toBe(true);
    expect(seen[0]).toContain("/repos/someone/fork/releases");
  });

  it("a repository the owner removed on purpose stays removed: nothing is read", async () => {
    const answer = await release.listReleases(root, { repo: "", repoCleared: true });
    expect(answer).toEqual({ ok: false, error: "No repository is connected." });
    expect(seen).toEqual([]);
  });

  it("dispatching a release still needs a connected repository", async () => {
    const answer = await release.dispatchRelease(root, {});
    expect(answer.ok).toBe(false);
    expect(seen).toEqual([]);
  });
});
