import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(__dirname, "../..");
// The Electron the fake installed app reports: the floor of the toolchain record, read at run time (nothing is a literal).
const electronVersion = (
  JSON.parse(readFileSync(join(root, "config/toolchain-versions.json"), "utf8")) as {
    electronMinimum: string;
  }
).electronMinimum;

/**
 * The owner's installed FRIDAY 1.1.2.4 listed Node.js, Electron dependencies,
 * the Electron runtime, the interface bundle, and Installed FRIDAY as Missing.
 * Those are checkout paths; the installed app carries them inside app.asar.
 */
describe("environment registry inside the installed app", () => {
  it("reports the installed app's own runtime and never spawns FRIDAY.exe", () => {
    const appPath = mkdtempSync(join(tmpdir(), "friday-asar-"));
    mkdirSync(join(appPath, "dist-desktop"));
    writeFileSync(join(appPath, "dist-desktop", "index.html"), "<html></html>");
    const script = `
      const Module = require("node:module");
      const cp = require("node:child_process");
      let spawned = 0;
      for (const name of ["spawnSync", "execFileSync"]) {
        const real = cp[name];
        cp[name] = (...args) => { if (String(args[0]) === process.execPath) spawned += 1; return real(...args); };
      }
      Object.defineProperty(process.versions, "electron", { value: ${JSON.stringify(electronVersion)}, configurable: true });
      const load = Module._load;
      Module._load = function (request, ...rest) {
        if (request === "electron") {
          return { app: { isPackaged: true, getAppPath: () => ${JSON.stringify(appPath)}, getVersion: () => "1.1.3" } };
        }
        return load.call(this, request, ...rest);
      };
      const r = require(${JSON.stringify(join(root, "scripts/env-registry.cjs"))});
      const p = r.installedProbes;
      const rows = [p.probeNode(), p.probeNodeModules(), p.probeElectron(), p.probeBrowserBundle(), p.probeInstalledApp()];
      process.stdout.write(JSON.stringify({ spawned, rows: rows.map((row) => ({ id: row.id, health: row.health, version: row.version, minimum: row.minimum })) }));
    `;
    const run = spawnSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    const out = JSON.parse(run.stdout) as {
      spawned: number;
      rows: { id: string; health: string; version: string | null; minimum: string | null }[];
    };
    expect(out.spawned).toBe(0);
    for (const row of out.rows) expect(row.health, row.id).toBe("ready");
    expect(out.rows.find((row) => row.id === "node")?.version).toBe(process.versions.node);
    // The app brings its own Node.js: the build's Node.js floor is not asked of it.
    expect(out.rows.find((row) => row.id === "node")?.minimum).toBeNull();
    expect(out.rows.find((row) => row.id === "installed-app")?.version).toBe("1.1.3");
    expect(out.rows.find((row) => row.id === "electron")?.version).toBe(electronVersion);
  });
});

describe("environment registry runs off the window's thread", () => {
  it("the scan worker runs refresh and repair with the installed app's facts", async () => {
    const { Worker } = await import("node:worker_threads");
    const dir = mkdtempSync(join(tmpdir(), "friday-env-worker-"));
    const stub = join(dir, "registry.cjs");
    writeFileSync(
      stub,
      `module.exports = {
        refreshRegistry: () => ({ job: "refresh", packaged: JSON.parse(process.env.FRIDAY_PACKAGED_APP || "null"), resources: process.resourcesPath }),
        repairComponent: (id) => ({ job: "repair", id }),
        repairAll: () => ({ job: "repair-all" }),
      };`,
    );
    const run = (workerData: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const worker = new Worker(join(root, "electron/scan-worker.cjs"), { workerData });
        worker.once("message", resolve);
        worker.once("error", reject);
      });
    const packaged = {
      exe: "D:/F/App/FRIDAY.exe",
      appPath: "D:/F/App/resources/app.asar",
      version: "1.1.3",
    };
    const refreshed = await run({
      job: "env-refresh",
      registryPath: stub,
      packaged,
      resourcesPath: "D:/F/App/resources",
    });
    expect(refreshed).toEqual({
      ok: true,
      result: { job: "refresh", packaged, resources: "D:/F/App/resources" },
    });
    expect(await run({ job: "env-repair", registryPath: stub, id: "node" })).toEqual({
      ok: true,
      result: { job: "repair", id: "node" },
    });
    const main = readFileSync(join(root, "electron/main.cjs"), "utf8");
    expect(main).toContain('ipcMain.handle("env:refresh", () => envRegistryJob("env-refresh"));');
    expect(main).not.toMatch(
      /await Promise\.resolve\(\);\s*return envRegistry\.refreshRegistry\(\)/,
    );
  });
});

describe("environment registry resolves the FRIDAY folder lazily and lists the PC tools", () => {
  it("never records the folder, and looks it up again on each read", () => {
    const dir = mkdtempSync(join(tmpdir(), "friday-env-lazy-"));
    const script = `
      const fr = require(${JSON.stringify(join(root, "scripts/friday-root.cjs"))});
      const real = fr.workspaceRootOrDev;
      const calls = [];
      fr.workspaceRootOrDev = (options) => { calls.push(JSON.stringify(options || {})); return real(options); };
      const registry = require(${JSON.stringify(join(root, "scripts/env-registry.cjs"))});
      const atLoad = calls.length;
      registry.readRegistry();
      process.stdout.write(JSON.stringify({ atLoad, afterRead: calls }));
    `;
    const run = spawnSync(process.execPath, ["-e", script], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, FRIDAY_DATA_DIR: "", FRIDAY_DB_PATH: join(dir, "db.sqlite3") },
    });
    expect(run.status, run.stderr).toBe(0);
    const out = JSON.parse(run.stdout) as { atLoad: number; afterRead: string[] };
    // The read looks the folder up itself (the load only did what python-runtime.cjs does).
    expect(out.afterRead.length).toBeGreaterThan(out.atLoad);
    for (const call of out.afterRead) expect(JSON.parse(call)).toEqual({ record: false });
  });

  it("adds Git, FFmpeg and Tesseract rows (and PowerShell and the Visual C++ runtime on Windows) as optional notices", () => {
    const dir = mkdtempSync(join(tmpdir(), "friday-env-tools-"));
    const script = `
      const registry = require(${JSON.stringify(join(root, "scripts/env-registry.cjs"))});
      const result = registry.refreshRegistry();
      process.stdout.write(JSON.stringify(result.components.map((c) => ({ id: c.id, optional: c.optional === true, health: c.health }))));
    `;
    const run = spawnSync(process.execPath, ["-e", script], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, FRIDAY_DATA_DIR: dir },
    });
    expect(run.status, run.stderr).toBe(0);
    const rows = JSON.parse(run.stdout) as { id: string; optional: boolean; health: string }[];
    const ids = rows.map((row) => row.id);
    for (const id of ["git", "ffmpeg", "tesseract"]) {
      expect(ids, id).toContain(id);
      expect(rows.find((row) => row.id === id)?.optional, id).toBe(true);
    }
    if (process.platform === "win32") {
      for (const id of ["powershell", "vc-runtime"]) expect(ids, id).toContain(id);
    }
    expect(
      JSON.parse(readFileSync(join(dir, "environment-registry.json"), "utf8")).components,
    ).toHaveLength(rows.length);
  });
});

/**
 * Doctor step 8 repairs the node-modules row with the clean install only: the old fallback `npm install` could rewrite
 * package-lock.json (and resolve versions the lock does not hold) from inside a repair.
 */
describe("environment registry repair of node-modules", () => {
  it("runs the clean install and never npm install", () => {
    const run = spawnSync(
      process.execPath,
      [
        "-e",
        `const r = require(${JSON.stringify(join(root, "scripts/env-registry.cjs"))});
         process.stdout.write(JSON.stringify(r.REPAIRS["node-modules"].map((step) => step[1])));`,
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(run.status, run.stderr).toBe(0);
    const steps = JSON.parse(run.stdout) as string[][];
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((args) => args[0] === "ci")).toBe(true);
  });
});

describe("environment registry repair runs one setup-python phase, not the whole setup", () => {
  const phaseOf = (id: string) => {
    const args: string[] = createRequire(import.meta.url)("../../scripts/env-registry.cjs").REPAIRS[
      id
    ][0][1];
    const at = args.indexOf("--phase");
    return at >= 0 ? args[at + 1] : null;
  };

  it("the Python rows repair the runtimes phase and Ollama the engines phase", () => {
    for (const id of ["python", "python-venv", "python-deps"]) expect(phaseOf(id)).toBe("runtimes");
    expect(phaseOf("ollama")).toBe("engines");
  });

  it("the other repairs are unchanged", () => {
    const repairs = createRequire(import.meta.url)("../../scripts/env-registry.cjs").REPAIRS;
    expect(repairs["node-modules"][0][1]).toEqual(["ci", "--no-audit", "--no-fund"]);
    expect(String(repairs["electron"][0][1][0])).toMatch(/ensure-electron\.cjs$/);
  });
});

describe("environment registry logs inside the installed app", () => {
  it("writes repair logs into the FRIDAY folder, never into the program's resources", () => {
    const appPath = mkdtempSync(join(tmpdir(), "friday-asar-"));
    const home = mkdtempSync(join(tmpdir(), "friday-home-"));
    const script = (packaged: boolean) => `
      const Module = require("node:module");
      Object.defineProperty(process.versions, "electron", { value: ${JSON.stringify(electronVersion)}, configurable: true });
      const load = Module._load;
      Module._load = function (request, ...rest) {
        if (request === "electron") {
          return { app: { isPackaged: ${packaged}, getAppPath: () => ${JSON.stringify(appPath)}, getVersion: () => "1.1.3" } };
        }
        return load.call(this, request, ...rest);
      };
      const r = require(${JSON.stringify(join(root, "scripts/env-registry.cjs"))});
      process.stdout.write(JSON.stringify({ logs: r.resolveLogDir(), data: r.dataRoot }));
    `;
    const env: NodeJS.ProcessEnv = { ...process.env, FRIDAY_WORKSPACE_ROOT: home };
    delete env["FRIDAY_DATA_DIR"];
    const run = (packaged: boolean) => {
      const out = spawnSync(process.execPath, ["-e", script(packaged)], {
        cwd: root,
        encoding: "utf8",
        env,
      });
      expect(out.status, out.stderr).toBe(0);
      return JSON.parse(out.stdout) as { logs: string; data: string };
    };
    const installed = run(true);
    expect(installed.logs).toBe(join(home, "debug", "diagnostics"));
    expect(installed.data).toBe(join(home, "data"));
    // A checkout keeps its logs beside the scripts, as before.
    expect(run(false).logs).toBe(join(root, "debug", "diagnostics"));
  });
});
