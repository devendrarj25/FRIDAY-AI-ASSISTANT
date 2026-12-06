/**
 * The build tools are fetched and checked once: electron-builder reads the one cache folder setup filled (a pack that
 * runs on its own too), and a later stage of the same run does not start Electron or print "already fetched" again.
 * No network, no real Electron: the toolset and the ledger root are throwaway.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ensure = require("../../scripts/ensure-electron.cjs");
const pack = require("../../scripts/electron-pack.cjs");
const pipeline = require("../../scripts/build-pipeline.cjs");
const ledger = require("../../scripts/setup-ledger.cjs");

const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-repeat-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("one cache folder for the installer tools", () => {
  it("the standalone pack, setup and the build name the same electron-builder cache", () => {
    const root = temp();
    const saved = process.env["ELECTRON_BUILDER_CACHE"];
    delete process.env["ELECTRON_BUILDER_CACHE"];
    vi.stubEnv("ELECTRON_CACHE", path.join(root, "electron-cache"));
    try {
      const setupFolder = ensure.builderCacheDir({}, root);
      expect(pack.packCacheEnv({}).ELECTRON_BUILDER_CACHE).toBe(ensure.builderCacheDir({}));
      pipeline.applyBuildCache(root);
      expect(process.env["ELECTRON_BUILDER_CACHE"]).toBe(setupFolder);
    } finally {
      if (saved === undefined) delete process.env["ELECTRON_BUILDER_CACHE"];
      else process.env["ELECTRON_BUILDER_CACHE"] = saved;
    }
  });

  it("keeps a folder the owner set", () => {
    const own = path.join(temp(), "mine");
    expect(pack.packCacheEnv({ ELECTRON_BUILDER_CACHE: own }).ELECTRON_BUILDER_CACHE).toBe(own);
  });
});

describe("installer tools are checked once per run", () => {
  it("a reused copy is silent and the next stage of the run skips the check", async () => {
    const cache = temp();
    const root = temp();
    const nsis = path.join(cache, "nsis");
    const plugins = path.join(cache, "plugins");
    mkdirSync(nsis, { recursive: true });
    mkdirSync(plugins, { recursive: true });
    const env: Record<string, string> = {
      ELECTRON_BUILDER_CACHE: cache,
      FRIDAY_PREFETCH_BUILDER_TOOLS: "1",
      FRIDAY_RUN_ID: "setup-20261206000000-1234",
    };
    writeFileSync(
      path.join(cache, ".friday-installer-tools.json"),
      JSON.stringify({ builder: ensure.builderVersion(), nsis, plugins }),
    );
    const writes: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
    const load = () => {
      throw new Error("must not load");
    };
    const first = await ensure.ensureInstallerTools({
      env,
      platform: "win32",
      root,
      loadToolset: load,
    });
    // the marker is removed: only the run's record can answer the second call without any fetch
    rmSync(path.join(cache, ".friday-installer-tools.json"));
    const second = await ensure.ensureInstallerTools({
      env,
      platform: "win32",
      root,
      loadToolset: load,
    });
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(writes.join("")).not.toMatch(/already fetched|fetching installer tools/);
    const item = ledger.readLedger({ root }).items["nsis-tools"];
    expect(item).toMatchObject({ state: "verified", action: "reuse", runId: env["FRIDAY_RUN_ID"] });
    expect(item.checkedAt).toBeTruthy();
  });
});

describe("the Electron binary is started once per run", () => {
  it("a later stage of the run returns on the run's record without starting Electron or printing", async () => {
    vi.stubEnv("FRIDAY_RUN_ID", "setup-20261206000000-1234");
    const asked: string[] = [];
    const fake = {
      checkedThisRun: (id: string, runId: string) => {
        asked.push(`${id}:${runId}`);
        return { action: "reuse", newest: "1.0.0", checkedAt: "x" };
      },
      isVerified: () => true,
      setItem: () => {
        throw new Error("a reuse that is already recorded writes nothing");
      },
      recordInventory: () => true,
    };
    const writes: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
    expect(await ensure.ensureElectron({ ledger: fake })).toBe(true);
    expect(asked).toEqual(["electron-binary:setup-20261206000000-1234"]);
    expect(writes.join("")).not.toMatch(/binary verified|binary present/);
  });
});
