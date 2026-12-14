/**
 * The NSIS tools electron-builder downloads while packaging are fetched before the build (setup, Doctor and the
 * build's own first phase run scripts/ensure-electron.cjs), checked by Doctor, and fetched again only when missing.
 * No network: the electron-builder toolset is replaced by a fake that writes into a temp folder.
 */
import { describe, expect, it } from "vitest";
import http from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ensure = require("../../scripts/ensure-electron.cjs");

function fakeToolset(dir: string, failures = 0) {
  let calls = 0;
  const nsis = path.join(dir, "nsis");
  const plugins = path.join(dir, "plugins");
  return {
    calls: () => calls,
    toolset: {
      getMakeNsisPath: async () => {
        calls += 1;
        if (calls <= failures) throw new Error("connect ETIMEDOUT\nsecond line");
        mkdirSync(nsis, { recursive: true });
        writeFileSync(path.join(nsis, "makensis.cmd"), "");
        return { path: path.join(nsis, "makensis.cmd") };
      },
      getNsisPluginsPath: async () => {
        mkdirSync(plugins, { recursive: true });
        return plugins;
      },
    },
  };
}

describe("installer tools before the build", () => {
  it("is not fetched on a platform that cannot build the installer", async () => {
    const env: Record<string, string> = {};
    const ok = await ensure.ensureInstallerTools({
      env,
      platform: "linux",
      loadToolset: () => {
        throw new Error("must not load");
      },
    });
    expect(ok).toBe(true);
    expect(ensure.installerToolsReady(env, "linux")).toMatchObject({
      wanted: false,
      ready: true,
    });
  });

  it("fetches once, records it, and does not fetch again while the folders exist", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-itools-"));
    try {
      const env: Record<string, string> = {
        ELECTRON_BUILDER_CACHE: dir,
        FRIDAY_PREFETCH_BUILDER_TOOLS: "1",
      };
      const fake = fakeToolset(dir);
      expect(ensure.installerToolsReady(env).ready).toBe(false);
      expect(await ensure.ensureInstallerTools({ env, loadToolset: () => fake.toolset })).toBe(
        true,
      );
      expect(ensure.installerToolsReady(env).ready).toBe(true);
      expect(await ensure.ensureInstallerTools({ env, loadToolset: () => fake.toolset })).toBe(
        true,
      );
      expect(fake.calls()).toBe(1);
      rmSync(path.join(dir, "plugins"), { recursive: true });
      expect(ensure.installerToolsReady(env)).toMatchObject({
        ready: false,
        reason: "a cached folder is missing",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retries a dropped download, then reports the source when it keeps failing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-itools-"));
    try {
      const env: Record<string, string> = {
        ELECTRON_BUILDER_CACHE: dir,
        FRIDAY_PREFETCH_BUILDER_TOOLS: "1",
      };
      const flaky = fakeToolset(dir, 2);
      const sleep = async () => {};
      expect(
        await ensure.ensureInstallerTools({ env, loadToolset: () => flaky.toolset, sleep }),
      ).toBe(true);
      expect(flaky.calls()).toBe(3);

      const dir2 = mkdtempSync(path.join(tmpdir(), "friday-itools-"));
      const env2: Record<string, string> = {
        ELECTRON_BUILDER_CACHE: dir2,
        FRIDAY_PREFETCH_BUILDER_TOOLS: "1",
      };
      const broken = fakeToolset(dir2, 99);
      expect(
        await ensure.ensureInstallerTools({ env: env2, loadToolset: () => broken.toolset, sleep }),
      ).toBe(false);
      expect(existsSync(path.join(dir2, ".friday-installer-tools.json"))).toBe(false);
      rmSync(dir2, { recursive: true, force: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tries the npmmirror copy after GitHub failed, and never replaces a mirror the owner set", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-itools-"));
    try {
      const env: Record<string, string> = {
        ELECTRON_BUILDER_CACHE: dir,
        FRIDAY_PREFETCH_BUILDER_TOOLS: "1",
      };
      const seen: Array<string | undefined> = [];
      const base = fakeToolset(dir);
      const toolset = {
        getMakeNsisPath: async () => {
          seen.push(env["ELECTRON_BUILDER_BINARIES_MIRROR"]);
          if (!env["ELECTRON_BUILDER_BINARIES_MIRROR"]) throw new Error("github blocked");
          return base.toolset.getMakeNsisPath();
        },
        getNsisPluginsPath: base.toolset.getNsisPluginsPath,
      };
      const sleep = async () => {};
      expect(await ensure.ensureInstallerTools({ env, loadToolset: () => toolset, sleep })).toBe(
        true,
      );
      // Three GitHub tries (the first and the two retries), then the mirror once it was set.
      expect(seen).toEqual([
        undefined,
        undefined,
        undefined,
        "https://cdn.npmmirror.com/binaries/electron-builder-binaries/",
      ]);
      expect(env["ELECTRON_BUILDER_BINARIES_MIRROR"]).toBeUndefined();

      const dir2 = mkdtempSync(path.join(tmpdir(), "friday-itools-"));
      try {
        const own: Record<string, string> = {
          ELECTRON_BUILDER_CACHE: dir2,
          FRIDAY_PREFETCH_BUILDER_TOOLS: "1",
          ELECTRON_BUILDER_BINARIES_MIRROR: "https://mirror.example/builder/",
        };
        const broken = fakeToolset(dir2, 99);
        expect(
          await ensure.ensureInstallerTools({ env: own, loadToolset: () => broken.toolset, sleep }),
        ).toBe(false);
        expect(broken.calls()).toBe(3);
        expect(own["ELECTRON_BUILDER_BINARIES_MIRROR"]).toBe("https://mirror.example/builder/");
        expect(ensure.builderMirrorOwned(own)).toBe(true);
        expect(ensure.builderMirrorOwned({})).toBe(false);
      } finally {
        rmSync(dir2, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is part of setup, Doctor and the build's first phase", () => {
    const fs = require("node:fs");
    const check = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/check-environment.cjs"),
      "utf8",
    );
    expect(check).toContain("Installer tools (NSIS)");
    const pipeline = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/build-pipeline.cjs"),
      "utf8",
    );
    expect(pipeline).toContain("scripts/ensure-electron.cjs");
    const setup = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/setup-windows.ps1"),
      "utf8",
    );
    expect(setup).toContain("ensure-electron.cjs");
  });
});

describe("installer tools: a fresh downloader for every try", () => {
  it("loadBuilderToolset drops electron-builder's per-process download memo before each load", () => {
    expect(typeof ensure.loadBuilderToolset).toBe("function");
    const first = ensure.loadBuilderToolset();
    const second = ensure.loadBuilderToolset();
    // A rejected download promise is memoised inside the downloader module, so each try needs a new module instance.
    expect(second).not.toBe(first);
    expect(typeof second.getMakeNsisPath).toBe("function");
  });

  it("every GitHub try and every mirror try really reaches the network (five tries, loopback server)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-itools-net-"));
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      hits.push(String(req.url));
      req.socket.destroy();
      void res;
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    const saved = { ...process.env };
    try {
      Object.assign(process.env, {
        FRIDAY_PREFETCH_BUILDER_TOOLS: "1",
        ELECTRON_BUILDER_CACHE: path.join(dir, "cache"),
        // electron-builder names its cache folder after the last path segment of this URL, so a bare host:port would
        // make a folder called "127.0.0.1:port", which a Windows disk cannot hold. A path segment keeps it legal.
        ELECTRON_BUILDER_BINARIES_DOWNLOAD_OVERRIDE_URL: `http://127.0.0.1:${port}/builder`,
        ELECTRON_BUILDER_BINARIES_ALLOW_HTTP: "true",
      });
      const stamps: number[] = [];
      let tries = 0;
      const ok = await ensure.ensureInstallerTools({
        env: process.env,
        platform: "linux",
        root: dir,
        sleep: async () => {
          stamps.push(hits.length);
          tries += 1;
        },
        mirrorLead: 0,
        mirrorWait: 0,
      });
      expect(ok).toBe(false);
      // Waits happen between the tries (2 between GitHub tries, 1 before the mirror, 1 between mirror tries): 4 waits
      // for 5 tries. Before the fix tries 2 to 5 sent nothing, so the request count never grew after the first wait.
      expect(tries).toBe(4);
      expect(stamps[3]).toBeGreaterThan(stamps[0] as number);
      expect(stamps[1]).toBeGreaterThan(stamps[0] as number);
      expect(hits.length).toBeGreaterThanOrEqual(5);
      expect(hits.every((url) => url.startsWith("/builder/"))).toBe(true);
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("waits are longer: 5 s and 15 s between GitHub tries, 30 s before the mirror, 10 s between mirror tries", () => {
    const sourceText = require("node:fs").readFileSync(
      path.resolve(__dirname, "../../scripts/ensure-electron.cjs"),
      "utf8",
    );
    expect(sourceText).toMatch(/waits = \[5000, 15000\]/);
    expect(sourceText).toMatch(/mirrorLead = 30000/);
    expect(sourceText).toMatch(/mirrorWait = 10000/);
  });
});

describe("installer tools: the exit contract of ensure-electron (0 ok, 1 Electron, 3 only the NSIS tools)", () => {
  const record: Array<Record<string, unknown>> = [];
  const cleared: string[] = [];
  const notices = {
    recordNotice: (entry: Record<string, unknown>, options: Record<string, unknown>) => {
      record.push({ ...entry, __print: options["print"] });
      return "";
    },
    clearNotice: (id: string) => {
      cleared.push(id);
      return true;
    },
  };
  const reset = () => {
    record.length = 0;
    cleared.length = 0;
  };

  it("exports runEnsure and keeps the CLI wired to it", () => {
    expect(typeof ensure.runEnsure).toBe("function");
    const sourceText = require("node:fs").readFileSync(
      path.resolve(__dirname, "../../scripts/ensure-electron.cjs"),
      "utf8",
    );
    expect(sourceText).toMatch(/runEnsure\(\{[^}]*argv/s);
  });

  it("0 when Electron and the tools are fine, and clears the notice", async () => {
    reset();
    const code = await ensure.runEnsure({
      argv: [],
      notices,
      ensureElectron: async () => true,
      ensureInstallerTools: async () => true,
    });
    expect(code).toBe(0);
    expect(cleared).toContain("other:installer-tools-nsis");
    expect(record).toHaveLength(0);
  });

  it("1 when Electron is not installed, and the tools are not tried", async () => {
    reset();
    let toolsCalled = false;
    const code = await ensure.runEnsure({
      argv: [],
      notices,
      ensureElectron: async () => false,
      ensureInstallerTools: async () => {
        toolsCalled = true;
        return true;
      },
    });
    expect(code).toBe(1);
    expect(toolsCalled).toBe(false);
    expect(record).toHaveLength(0);
  });

  it("1 for an unexpected error before Electron is verified", async () => {
    reset();
    const code = await ensure.runEnsure({
      argv: [],
      notices,
      ensureElectron: async () => {
        throw new Error("boom");
      },
      ensureInstallerTools: async () => true,
    });
    expect(code).toBe(1);
  });

  it("3 when Electron is verified and only the NSIS tools failed, with the required failed notice recorded", async () => {
    reset();
    const code = await ensure.runEnsure({
      argv: [],
      notices,
      ensureElectron: async () => true,
      ensureInstallerTools: async () => false,
    });
    expect(code).toBe(3);
    expect(record).toHaveLength(1);
    expect(record[0]).toMatchObject({
      id: "other:installer-tools-nsis",
      kind: "other",
      label: "Installer tools (NSIS)",
      stage: 1,
      state: "failed",
      required: true,
      repair: "npm run setup:electron",
      __print: false,
    });
  });

  it("3 when the tools part throws", async () => {
    reset();
    const code = await ensure.runEnsure({
      argv: [],
      notices,
      ensureElectron: async () => true,
      ensureInstallerTools: async () => {
        throw new Error("no toolset");
      },
    });
    expect(code).toBe(3);
    expect(record).toHaveLength(1);
  });

  it("--installer-tools runs the tools only (Electron is not touched) and exits 0 or 3", async () => {
    reset();
    let electronCalled = false;
    const run = (tools: boolean) =>
      ensure.runEnsure({
        argv: ["--installer-tools"],
        notices,
        ensureElectron: async () => {
          electronCalled = true;
          return true;
        },
        ensureInstallerTools: async () => tools,
      });
    expect(await run(true)).toBe(0);
    expect(await run(false)).toBe(3);
    expect(electronCalled).toBe(false);
  });

  it("the signtool step runs whenever Electron is ok, also when the tools failed", async () => {
    reset();
    let signed = 0;
    const signing = {
      certificateConfigured: () => true,
      ensureSigntool: () => {
        signed += 1;
      },
      realDeps: () => ({}),
    };
    const run = (tools: boolean) =>
      ensure.runEnsure({
        argv: [],
        platform: "win32",
        notices,
        signing,
        ensureElectron: async () => true,
        ensureInstallerTools: async () => tools,
      });
    expect(await run(true)).toBe(0);
    expect(await run(false)).toBe(3);
    expect(signed).toBe(2);
  });
});
