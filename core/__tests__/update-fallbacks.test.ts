/**
 * The release check reads GitHub's "latest release" when 120 test builds hide every stable one, and a source update
 * stops before its backup when a file would land past the Windows path limit. Injected fetch, fs and registry runner.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sync = require("../../electron/github-sync.cjs");
const su = require("../../electron/source-update.cjs");
const lp = require("../../electron/windows-path-limit.cjs");

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-fallback-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("release check: the latest-release fallback", () => {
  it("finds the stable release behind 120 test prereleases", async () => {
    const tests = Array.from({ length: 120 }, (_, i) => ({
      tag_name: `v9.0.0-test.${i + 1}`,
      prerelease: true,
      draft: false,
      published_at: "2026-12-01T00:00:00Z",
      assets: [],
    }));
    const stable = {
      tag_name: "v8.0.0",
      prerelease: false,
      draft: false,
      published_at: "2026-11-01T00:00:00Z",
      assets: [],
    };
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const u = String(url);
      asked.push(u.replace("https://api.github.com", ""));
      if (u.endsWith("/releases/latest")) return json(stable);
      if (/releases\?/.test(u))
        return json(u.includes("page=") ? tests.slice(0, 20) : tests.slice(0, 100));
      return json({ message: "Not Found" }, 404);
    });
    await sync.writeConfig(root, {
      repo: "owner/name",
      channel: "release",
      currentVersion: "7.0.0",
    });
    const got = await sync.checkUpdate(root, { updateChannel: "stable", currentVersion: "7.0.0" });
    expect(got.ok).toBe(true);
    expect(got.updateAvailable).toBe(true);
    expect(got.ref).toBe("v8.0.0");
    expect(asked.some((a) => a.endsWith("/releases/latest"))).toBe(true);
  });

  it("does not ask for it when a stable release is already on the first page", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(String(url));
      return json([{ tag_name: "v8.0.0", prerelease: false, draft: false, assets: [] }]);
    });
    await sync.writeConfig(root, { repo: "owner/name2", channel: "release" });
    const got = await sync.checkUpdate(root, { updateChannel: "stable", currentVersion: "7.0.0" });
    expect(got.ref).toBe("v8.0.0");
    expect(asked.some((a) => a.endsWith("/releases/latest"))).toBe(false);
  });
});

describe("Windows long paths for a source update", () => {
  const on = () => ({ stdout: "    LongPathsEnabled    REG_DWORD    0x1\r\n", status: 0 });
  const off = () => ({ stdout: "    LongPathsEnabled    REG_DWORD    0x0\r\n", status: 0 });

  it("reads the registry hidden and only on Windows", async () => {
    let seen: any;
    await lp.readLongPathsEnabled("win32", (_c: string, _a: string[], o: any) => {
      seen = o;
      return on();
    });
    expect(seen.windowsHide).toBe(true);
    expect(await lp.readLongPathsEnabled("linux", on)).toBe("Unknown");
  });

  it("flags a deep file only when long paths are off and the path is over the limit", async () => {
    const deep = { root: "C:\\Users\\me\\FRIDAY", longest: 250, platform: "win32" };
    expect(await lp.longPathProblem({ ...deep, run: off })).toMatch(/long paths/i);
    expect(await lp.longPathProblem({ ...deep, run: on })).toBe("");
    expect(await lp.longPathProblem({ ...deep, longest: 100, run: off })).toBe("");
    expect(await lp.longPathProblem({ ...deep, platform: "linux", run: off })).toBe("");
  });

  it("stops the apply before the backup and leaves the tree alone", async () => {
    const file = path.join(root, "x.zip");
    fs.writeFileSync(file, "zip");
    const staging = path.join(root, "staging");
    fs.mkdirSync(path.join(staging, "FRIDAY-abc"), { recursive: true });
    fs.writeFileSync(path.join(staging, "FRIDAY-abc", "a.txt"), "a");
    const fakeImporter = {
      scanImport: async () => ({
        ok: true,
        staging,
        contentRoot: path.join(staging, "FRIDAY-abc"),
      }),
      applyImport: vi.fn(async () => ({ ok: true, applied: 1, backup: "b" })),
    };
    const result = await su.applySourceZip({
      root,
      importer: fakeImporter,
      tag: "v2",
      download: async () => ({ ok: true, file }),
      archiveProblem: () => "",
      longPaths: { platform: "win32", state: "Disabled" },
    });
    // A shallow file passes even with long paths off.
    expect(result.ok).toBe(true);
    expect(fakeImporter.applyImport).toHaveBeenCalled();

    fs.mkdirSync(path.join(staging), { recursive: true });
    fs.mkdirSync(path.join(staging, "FRIDAY-abc", "d".repeat(120), "e".repeat(120)), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(staging, "FRIDAY-abc", "d".repeat(120), "e".repeat(120), "f.txt"),
      "f",
    );
    fakeImporter.applyImport.mockClear();
    const deep = await su.applySourceZip({
      root,
      importer: fakeImporter,
      tag: "v3",
      download: async () => {
        fs.writeFileSync(file, "zip");
        return { ok: true, file };
      },
      archiveProblem: () => "",
      longPaths: { platform: "win32", state: "Disabled" },
    });
    expect(deep.ok).toBe(false);
    expect(deep.error).toMatch(/Nothing was changed/);
    expect(fakeImporter.applyImport).not.toHaveBeenCalled();
  });
});
