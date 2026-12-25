/**
 * Drift contracts. One owner each: exit, startup tasks, the pack pipeline,
 * the packaged launch harness, and the preload/main channel list.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function walk(dir: string, suffix: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...walk(full, suffix));
    else if (name.endsWith(suffix)) out.push(full);
  }
  return out;
}

function channels(source: string, api: "ipcRenderer" | "ipcMain"): string[] {
  const re =
    api === "ipcRenderer"
      ? /ipcRenderer\.(?:invoke|send|sendSync)\(\s*["']([^"']+)["']/g
      : /ipcMain\.(?:handle|on|handleOnce)\(\s*["']([^"']+)["']/g;
  return [...source.matchAll(re)].map((match) => match[1] || "");
}

describe("one lifecycle owner", () => {
  it("keeps quit, exit, relaunch, and owned-process kills in the lifecycle module", () => {
    const allowExit = new Set([
      path.normalize("electron/app-lifecycle.cjs"),
      path.normalize("electron/boot-selftest.cjs"),
    ]);
    const killCall = /(?:spawn(?:Sync)?|execFile(?:Sync)?)\(\s*["']taskkill["']/;
    const exitCall = /\bapp\.(?:quit|exit|relaunch)\s*\(/;
    const problems: string[] = [];
    for (const file of walk(path.join(root, "electron"), ".cjs")) {
      const rel = path.normalize(path.relative(root, file));
      const source = stripComments(fs.readFileSync(file, "utf8"));
      if (exitCall.test(source) && !allowExit.has(rel)) {
        problems.push(
          `${rel} calls app.quit, app.exit, or app.relaunch. Call electron/app-lifecycle.cjs requestShutdown, requestRestart, or exitNow instead.`,
        );
      }
      if (rel === path.normalize("electron/boot-selftest.cjs")) {
        if (/\bapp\.(?:quit|relaunch)\s*\(/.test(source)) {
          problems.push(
            `${rel} may exit through its own timer. It must not quit or relaunch. Use exitNow from app-lifecycle.cjs for every other path.`,
          );
        }
      }
      if (killCall.test(source) && rel !== path.normalize("electron/app-lifecycle.cjs")) {
        problems.push(
          `${rel} kills a process tree directly. Call killProcessTree from electron/app-lifecycle.cjs.`,
        );
      }
    }
    expect(problems).toEqual([]);
  });

  it("registers startup work instead of arming it ad hoc when the app is ready", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain('require("./startup-tasks.cjs")');
    for (const id of [
      "tray",
      "model-registry",
      "startup-flow",
      "github-checks",
      "github-reconnect",
      "update-health",
      "character-autostart",
    ]) {
      expect(main, id).toContain(`id: "${id}"`);
    }
    const tasks = require_(path.join(root, "electron/startup-tasks.cjs")) as {
      createStartupRegistry: () => {
        register: (task: {
          id: string;
          phase?: string;
          readiness?: boolean;
          run: () => void;
        }) => string;
        runPhase: (phase: string, opts?: { readiness?: boolean }) => Promise<Array<{ id: string }>>;
        list: () => Array<{ id: string; readiness: boolean }>;
      };
    };
    const registry = tasks.createStartupRegistry();
    registry.register({
      id: "skipped-in-readiness",
      phase: "idle",
      readiness: false,
      run() {},
    });
    registry.register({ id: "kept", phase: "idle", run() {} });
    return registry.runPhase("idle", { readiness: true }).then((ran) => {
      expect(ran.map((row) => row.id)).toEqual(["kept"]);
    });
  });

  it("does not schedule a ready-handler timer outside the startup registry", () => {
    const main = read("electron/main.cjs");
    const marks = [...main.matchAll(/\.whenReady\(\)/g)].map((match) => match.index || 0);
    const problems: string[] = [];
    marks.forEach((start, index) => {
      const end = marks[index + 1] || main.length;
      const body = main.slice(start, end);
      if (body.includes("setTimeout") && !body.includes("startupTasks.register")) {
        problems.push(
          `electron/main.cjs whenReady at character ${start} arms a timer without startupTasks.register. Add the task to electron/startup-tasks.cjs via register().`,
        );
      }
    });
    expect(problems).toEqual([]);
  });
});

describe("one pack pipeline", () => {
  const pipeline = require_(path.join(root, "scripts/build-pipeline.cjs")) as {
    PHASES: string[];
    PHASE_COMMANDS: Record<string, string[]>;
  };

  it("uses the same phase order for CMD, Test Build, and Release", () => {
    expect(pipeline.PHASES).toEqual([
      "prepare-environment",
      "verify-versions",
      "stage-toolchain",
      "build-renderer",
      "package",
      "packaged-requires",
      "sign-hook",
      "manifest",
      "verify-artifacts",
      "verify-boot",
      "readiness",
      "packaged-self-check",
      "installer-smoke",
    ]);
    const cmd = read("scripts/build-windows.cmd");
    expect(cmd).toContain("scripts\\build-pipeline.cjs");
    expect(cmd).toContain("--channel production --caller cmd");
    expect(cmd).toContain("FRIDAY_BUILD_CODE=%ERRORLEVEL%");
    expect(cmd).toContain("exit /b %FRIDAY_BUILD_CODE%");
    const release = read(".github/workflows/release.yml");
    const testBuild = read(".github/workflows/test-build.yml");
    // Both workflows build through the one composite action, which runs the CMD wrapper twice: through
    // verify-versions, then from stage-toolchain, so the head and the tail together are the whole phase list.
    const build = "uses: ./.github/actions/friday-build";
    const releasePublish = release.slice(release.indexOf("\n  publish:\n"));
    expect(releasePublish).toContain(build);
    expect(releasePublish).toMatch(/channel: production\n\s+caller: release\n/);
    expect(testBuild).toContain(build);
    expect(testBuild).toMatch(/channel: test\n\s+caller: test\n/);
    for (const src of [release, testBuild]) {
      expect(src).not.toMatch(/^\s*[^#\s].*(build-pipeline\.cjs|build-windows\.cmd)/m);
    }
    const action = read(".github/actions/friday-build/action.yml");
    const head = action.indexOf("--channel %CHANNEL% --caller %CALLER% --through verify-versions");
    const tail = action.indexOf("--channel %CHANNEL% --caller %CALLER% --from stage-toolchain");
    expect(head).toBeGreaterThan(-1);
    expect(tail).toBeGreaterThan(head);
    expect(action.split("call scripts\\build-windows.cmd %ARGS%").length - 1).toBe(2);
    const source = read("scripts/build-pipeline.cjs");
    // A failed build exits 1, through exitCode (scripts/leave.cjs) rather than process.exit().
    expect(source).toContain('if (!report.ok) require("./leave.cjs").leave(1)');
    const failed = source.indexOf('status: "failed"');
    const passed = source.indexOf("report.ok = true");
    expect(failed).toBeGreaterThan(-1);
    expect(passed).toBeGreaterThan(failed);
    expect(source.slice(failed, passed)).toContain("return report");
  });

  it("only names scripts that exist", () => {
    const missing: string[] = [];
    for (const [phase, commands] of Object.entries(pipeline.PHASE_COMMANDS)) {
      for (const command of commands) {
        const script = command.split(" ")[0] || "";
        if (
          !script.startsWith("scripts/") &&
          !script.endsWith(".ps1") &&
          !script.endsWith(".cjs")
        ) {
          continue;
        }
        if (!fs.existsSync(path.join(root, script))) {
          missing.push(
            `${phase} names ${script}, which is not in the tree. Add the script or remove it from PHASE_COMMANDS.`,
          );
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("one packaged launch harness", () => {
  it("is the only killTree used by readiness and the boot check", () => {
    for (const rel of ["scripts/readiness-test.cjs", "scripts/verify-boot.cjs"]) {
      const source = read(rel);
      expect(source, rel).toContain('require("./packaged-launch.cjs")');
      expect(source, rel).not.toMatch(/function killTree/);
    }
    const harness = read("scripts/packaged-launch.cjs");
    expect(harness).toContain("function killTree");
    expect(harness).toContain("function leakCheck");
    expect(read("scripts/readiness-test.cjs")).toContain("launchHarness.leakCheck");
    const launch = require_(path.join(root, "scripts/packaged-launch.cjs")) as {
      leakCheck: (pids: number[]) => { ok: boolean; alive: number[] };
    };
    expect(launch.leakCheck([])).toEqual({ ok: true, alive: [] });
    expect(launch.leakCheck([process.pid]).ok).toBe(false);
  });
});

describe("preload and main channels", () => {
  it("gives every renderer channel a handler and every handler a caller", () => {
    const preload = read("electron/preload.cjs");
    const mainFiles = walk(path.join(root, "electron"), ".cjs")
      .filter((file) => path.basename(file) !== "preload.cjs")
      .map((file) => fs.readFileSync(file, "utf8"))
      .join("\n");
    const invoked = [...new Set(channels(preload, "ipcRenderer"))];
    const handled = [...new Set(channels(mainFiles, "ipcMain"))];
    const missingHandler = invoked.filter((channel) => !handled.includes(channel));
    const missingCaller = handled.filter((channel) => !invoked.includes(channel));
    expect(
      missingHandler,
      "Add an ipcMain handler in electron/ for each channel, or stop calling it from electron/preload.cjs.",
    ).toEqual([]);
    expect(
      missingCaller,
      "Expose the channel from electron/preload.cjs, or remove the ipcMain handler.",
    ).toEqual([]);
  });
});

describe("clean exit contracts (source level; the real Windows behaviour is unverified)", () => {
  const main = () => read("electron/main.cjs");

  it("the quit hides the windows and the tray first, and the final sweep is synchronous and clears the record", () => {
    const m = main();
    expect(m).toContain("lifeSteps.concealAll = () => {");
    const conceal = m.slice(
      m.indexOf("lifeSteps.concealAll"),
      m.indexOf("async function shutdownFriday"),
    );
    expect(conceal).toContain("tray.destroy()");
    expect(conceal).toContain("open.hide()");
    const final = m.slice(
      m.indexOf("lifeSteps.final = () => {"),
      m.indexOf("lifeSteps.concealAll"),
    );
    expect(final).toContain("stopAll(appLifecycle.stopTreeSync)");
    expect(final).toContain("clearOwnerPid(lifecyclePidFile())");
    const lifecycle = read("electron/app-lifecycle.cjs");
    const shutdown = lifecycle.slice(lifecycle.indexOf("async function requestShutdown"));
    expect(shutdown.indexOf("concealAll()")).toBeLessThan(shutdown.indexOf("runCleanup(reason)"));
  });

  it("a second launch never opens a window in a closing app and never leaves silently", () => {
    const m = main();
    const second = m.slice(
      m.indexOf('app.on("second-instance"'),
      m.indexOf('app.on("window-all-closed"'),
    );
    expect(second.indexOf("relaunchAfterExit")).toBeGreaterThan(-1);
    expect(second.indexOf("relaunchAfterExit")).toBeLessThan(second.indexOf("showFridayWindow()"));
    const show = m.slice(
      m.indexOf("function showFridayWindow()"),
      m.indexOf("function repaintWindow"),
    );
    expect(show.indexOf("app.__fridayQuitting")).toBeLessThan(show.indexOf("createWindow()"));
    // The lock-held branch asks, logs and relaunches; no bare exit.
    const held = m.slice(
      m.indexOf("if (!singleInstance) {"),
      m.indexOf("// Windows groups the taskbar icon"),
    );
    expect(held).not.toMatch(/earlySplash\.close\(\);\s*life\.exitNow\(0, "second-instance"\);/);
    expect(held).toContain("resolveHeldLock()");
    expect(held).toContain('"End it and open"');
    expect(held).toContain("ownerRecordLive(outcome.record)");
  });

  it("every process FRIDAY starts is tracked or refused while closing", () => {
    for (const [file, marker] of [
      ["electron/kernel-deps.cjs", 'trackOwned("installer"'],
      // A module runs in the sandbox like every added tool: it starts no process of its own.
      ["electron/sandbox.cjs", 'trackOwned("sandbox"'],
      ["electron/finetune.cjs", 'trackOwned("installer"'],
      ["electron/toolchain.cjs", 'trackOwned("installer"'],
      ["electron/models.cjs", 'trackOwned("runner"'],
    ] as const) {
      expect(read(file), file).toContain(marker);
    }
    for (const file of [
      "electron/kernel-deps.cjs",
      "electron/modules.cjs",
      "electron/finetune.cjs",
      "electron/toolchain.cjs",
    ]) {
      expect(read(file), file).toContain("isQuitting()");
    }
    expect(read("electron/modules.cjs")).not.toMatch(/child_process|\bspawn\(/);
    const m = main();
    const kernelStart = m.slice(
      m.indexOf("async function startKernelNow"),
      m.indexOf("kernel = spawn(python"),
    );
    expect(kernelStart).toContain("app.__fridayQuitting");
    expect(read("electron/app-lifecycle.cjs")).toContain('"installer"');
  });

  it("the exit watchdog is armed by the app and the tray fails closed", () => {
    expect(main()).toContain("escalateMs: appLifecycle.ESCALATE_MS");
    const tray = read("electron/tray.cjs");
    expect(tray).toContain("image.isEmpty()");
    expect(tray.slice(tray.indexOf("image.isEmpty()"), tray.indexOf("tray = new Tray"))).toContain(
      "return null",
    );
    expect(tray).toContain("balloon-click");
  });

  it("closing the window quits unless the owner turned the tray on", () => {
    const m = main();
    expect(m).toContain('ownerPrefToggle("tray", false)');
    expect(m).not.toContain('ownerPrefToggle("tray", true)');
    expect(read("src/lib/friday/preferences.ts")).toMatch(
      /toggles: \{\s+startup: true,\s+tray: false,/,
    );
  });

  it("a stored tray true is honoured, a missing value is off, and the X quit hides the tray first", () => {
    const m = main();
    const fn = m.slice(
      m.indexOf("function ownerPrefToggle("),
      m.indexOf("function ownerPrefField("),
    );
    expect(fn).toContain('typeof value === "boolean" ? value : fallback');
    expect(m).toContain(
      'if (closeToTray) life.hideToBackground();\n        else void life.requestShutdown("window-close");',
    );
    expect(m).toMatch(/lifeSteps\.concealAll = [\s\S]{0,200}tray\.destroy\(\)/);
    expect(m).toMatch(/launchMinimized", false\) &&\s+ownerPrefToggle\("tray", false\)/);
  });

  it("the harness spawns away from the checkout and waits for the child to be gone", () => {
    expect(read("scripts/verify-boot.cjs")).toContain("cwd: os.tmpdir()");
    expect(read("scripts/readiness-test.cjs")).toContain("cwd: os.tmpdir()");
    expect(read("scripts/verify-boot.cjs")).toContain("waitForExit");
    const harness = require_(path.join(root, "scripts/packaged-launch.cjs")) as {
      leakCheckUnder: (
        dir: string,
        list: () => unknown[],
      ) => { ok: boolean; found: Array<{ pid: number }> };
    };
    const dir = path.join(root, "some-checkout");
    const verdict = harness.leakCheckUnder(dir, () => [
      { pid: 1, exe: path.join(dir, "release", "FRIDAY.exe"), cwd: "", command: "" },
      { pid: 2, exe: "/usr/bin/other", cwd: dir, command: "" },
      { pid: 3, exe: "/usr/bin/other", cwd: "/tmp", command: "" },
    ]);
    expect(verdict.found.map((row) => row.pid)).toEqual([1, 2]);
    expect(harness.leakCheckUnder(dir, () => []).ok).toBe(true);
  });

  it("the leak check skips the boot check's own ancestors and what ran before the launch", () => {
    type Row = { pid: number; ppid?: number; exe: string; cwd: string; command: string };
    const harness = require_(path.join(root, "scripts/packaged-launch.cjs")) as {
      ancestorsOf: (rows: Row[], pid: number) => Set<number>;
      leakCheckUnder: (
        dir: string,
        list: () => Row[],
        opts?: { ignore?: Set<number> },
      ) => { ok: boolean; found: Array<{ pid: number }> };
    };
    const dir = path.join(root, "some-checkout");
    const me = process.pid;
    // Fake pids far above any real one; the chain is this process -> build node -> build-windows.cmd.
    const rows: Row[] = [
      { pid: me, ppid: 900001, exe: "/usr/bin/node", cwd: dir, command: "" },
      {
        pid: 900001,
        ppid: 900002,
        exe: "/usr/bin/node",
        cwd: "",
        command: `node ${path.join(dir, "scripts", "build-pipeline.cjs")}`,
      },
      {
        pid: 900002,
        ppid: 900003,
        exe: "/bin/cmd",
        cwd: "",
        command: `${path.join(dir, "scripts", "build-windows.cmd")}`,
      },
      { pid: 900004, ppid: 1, exe: "/usr/bin/editor", cwd: dir, command: "" },
      { pid: 900005, ppid: 1, exe: path.join(dir, "release", "FRIDAY.exe"), cwd: "", command: "" },
    ];
    expect([...harness.ancestorsOf(rows, me)].sort()).toEqual([900001, 900002, 900003]);
    // A cycle in a stale list ends the walk.
    expect(
      harness.ancestorsOf(
        [
          { pid: 7, ppid: 8, exe: "", cwd: "", command: "" },
          { pid: 8, ppid: 7, exe: "", cwd: "", command: "" },
        ],
        7,
      ).size,
    ).toBeLessThanOrEqual(2);
    const all = harness.leakCheckUnder(dir, () => rows);
    expect(all.found.map((row) => row.pid)).toEqual([900004, 900005]);
    const fresh = harness.leakCheckUnder(dir, () => rows, { ignore: new Set([900004]) });
    expect(fresh.found.map((row) => row.pid)).toEqual([900005]);
  });

  it("stops only new leftovers whose program is under the checkout, and reports a survivor", async () => {
    type Row = { pid: number; ppid?: number; exe: string; cwd: string; command: string };
    const harness = require_(path.join(root, "scripts/packaged-launch.cjs")) as {
      stopLeftovers: (
        dir: string,
        opts: {
          before: Set<number>;
          tree?: Set<number>;
          list: () => Row[];
          kill: (pid: number) => boolean;
          wait?: number;
          sleep?: (ms: number) => Promise<void>;
        },
      ) => Promise<{ ok: boolean; found: Array<{ pid: number; exe: string }>; killed: number[] }>;
      killPid: (
        pid: number,
        opts: { platform: string; run: (file: string, args: string[]) => unknown },
      ) => boolean;
    };
    const dir = path.join(root, "some-checkout");
    const app = path.join(dir, "release", "win-unpacked", "FRIDAY.exe");
    let rows: Row[] = [
      { pid: 900010, ppid: 1, exe: "/usr/bin/editor", cwd: dir, command: "" },
      { pid: 900011, ppid: 1, exe: app, cwd: "", command: "" },
      { pid: 900012, ppid: 1, exe: "/usr/bin/shell", cwd: dir, command: "" },
      { pid: 900013, ppid: 1, exe: path.join(dir, "tools", "dev.exe"), cwd: "", command: "" },
    ];
    const killed: number[] = [];
    const sleep = async () => {};
    const result = await harness.stopLeftovers(dir, {
      before: new Set([900010, 900013]),
      tree: new Set([900011, 900012, 900013]),
      list: () => rows,
      kill: (pid) => {
        killed.push(pid);
        rows = rows.filter((row) => row.pid !== pid);
        return true;
      },
      wait: 0,
      sleep,
    });
    // Only the new process whose program is under the checkout is stopped: never one that was there before, never a
    // process that only stands in the folder.
    expect(killed).toEqual([900011]);
    expect(result.killed).toEqual([900011]);
    expect(result.found.map((row) => row.pid)).toEqual([900012]);
    expect(result.ok).toBe(false);
    // A leftover that does not go away is reported with its pid and program.
    const stuck = await harness.stopLeftovers(dir, {
      before: new Set([900099]),
      tree: new Set([900020]),
      list: () => [{ pid: 900020, ppid: 1, exe: app, cwd: "", command: "" }],
      kill: () => true,
      wait: 0,
      sleep,
    });
    expect(stuck.ok).toBe(false);
    expect(stuck.found).toEqual([expect.objectContaining({ pid: 900020, exe: app })]);
    // A clean exit is ok, and with no pre-launch list nothing is killed at all.
    const none: number[] = [];
    expect(
      (await harness.stopLeftovers(dir, { before: new Set([1]), list: () => [], kill: () => true }))
        .ok,
    ).toBe(true);
    const blind = await harness.stopLeftovers(dir, {
      before: new Set(),
      tree: new Set([900030]),
      list: () => [{ pid: 900030, ppid: 1, exe: app, cwd: "", command: "" }],
      kill: (pid) => none.push(pid) > 0,
      wait: 0,
      sleep,
    });
    expect(none).toEqual([]);
    expect(blind.found.map((row) => row.pid)).toEqual([900030]);
    // killPid on Windows runs System32 taskkill for the one pid and its tree, through the injected runner.
    const ran: Array<[string, string[]]> = [];
    expect(
      harness.killPid(900040, { platform: "win32", run: (file, args) => ran.push([file, args]) }),
    ).toBe(true);
    expect(ran[0]?.[0]).toMatch(/System32[\\/]taskkill\.exe$/);
    expect(ran[0]?.[1]).toEqual(["/PID", "900040", "/T", "/F"]);
  });

  it("stops only what descends from the boot child, and only while the pid still names the same program", async () => {
    type Row = { pid: number; ppid?: number; exe: string; cwd: string; command: string };
    const harness = require_(path.join(root, "scripts/packaged-launch.cjs")) as {
      descendantsOf: (rows: Row[], roots: Iterable<number>) => Set<number>;
      stopLeftovers: (
        dir: string,
        opts: {
          before: Set<number>;
          tree?: Set<number>;
          list: () => Row[];
          kill: (pid: number) => boolean;
          wait?: number;
          sleep?: (ms: number) => Promise<void>;
        },
      ) => Promise<{ ok: boolean; found: Array<{ pid: number }>; killed: number[] }>;
    };
    const dir = path.join(root, "some-checkout");
    const sleep = async () => {};
    const esbuild = path.join(dir, "node_modules", "@esbuild", "win32-x64", "esbuild.exe");
    const app = path.join(dir, "release", "win-unpacked", "FRIDAY.exe");
    // A process under the checkout that is not of the boot child's tree (npm run dev's esbuild) is never stopped.
    const killedA: number[] = [];
    const a = await harness.stopLeftovers(dir, {
      before: new Set([1]),
      tree: new Set([900500]),
      list: () => [{ pid: 4242, ppid: 777, exe: esbuild, cwd: "", command: "" }],
      kill: (pid) => killedA.push(pid) > 0,
      wait: 0,
      sleep,
    });
    expect(killedA).toEqual([]);
    expect(a.found.map((row) => row.pid)).toEqual([4242]);
    // Without a tree nothing is stopped at all.
    const killedN: number[] = [];
    await harness.stopLeftovers(dir, {
      before: new Set([1]),
      list: () => [{ pid: 900501, ppid: 900500, exe: app, cwd: "", command: "" }],
      kill: (pid) => killedN.push(pid) > 0,
      wait: 0,
      sleep,
    });
    expect(killedN).toEqual([]);
    // A grandchild whose ppid chain reaches the boot child is stopped, even when only the child was recorded.
    const rows: Row[] = [
      { pid: 900601, ppid: 900600, exe: app, cwd: "", command: "" },
      { pid: 900602, ppid: 900601, exe: app, cwd: "", command: "" },
      { pid: 4243, ppid: 777, exe: esbuild, cwd: "", command: "" },
    ];
    expect([...harness.descendantsOf(rows, [900600])].sort()).toEqual([900600, 900601, 900602]);
    const killedB: number[] = [];
    let live = rows;
    const b = await harness.stopLeftovers(dir, {
      before: new Set([1]),
      tree: new Set([900600]),
      list: () => live,
      kill: (pid) => {
        killedB.push(pid);
        live = live.filter((row) => row.pid !== pid);
        return true;
      },
      wait: 0,
      sleep,
    });
    expect(killedB.sort()).toEqual([900601, 900602]);
    expect(b.found.map((row) => row.pid)).toEqual([4243]);
    // The list is read again just before each stop: a pid that now names another program is left alone.
    let calls = 0;
    const killedC: number[] = [];
    await harness.stopLeftovers(dir, {
      before: new Set([1]),
      tree: new Set([900700]),
      list: () =>
        calls++ === 0
          ? [{ pid: 900700, ppid: 1, exe: app, cwd: "", command: "" }]
          : [{ pid: 900700, ppid: 1, exe: path.join(dir, "other.exe"), cwd: "", command: "" }],
      kill: (pid) => killedC.push(pid) > 0,
      wait: 0,
      sleep,
    });
    expect(killedC).toEqual([]);
  });

  it("the boot check records the child's process tree during the boot and hands it to stopLeftovers", () => {
    const boot = read("scripts/verify-boot.cjs");
    expect(boot).toMatch(/launchHarness\.descendantsOf\(/);
    expect(boot).toMatch(/stopLeftovers\(root, \{ before, tree \}\)/);
    // The tree is sampled once more before the final kill of the child.
    const done = boot.slice(boot.indexOf("const done = (result) =>"));
    expect(done.indexOf("sampleTree()")).toBeGreaterThan(-1);
    expect(done.indexOf("sampleTree()")).toBeLessThan(
      done.indexOf("launchHarness.killTree(child)"),
    );
  });

  it("the boot check snapshots before the launch and stops leftovers through the harness", () => {
    const boot = read("scripts/verify-boot.cjs");
    expect(boot).toContain("stopLeftovers");
    expect(boot).toMatch(/const before = new Set\(launchHarness\.listProcesses\(\)/);
    expect(boot.indexOf("const before = new Set(")).toBeLessThan(boot.indexOf("spawn(binary"));
    expect(boot).not.toMatch(/taskkill/i);
    expect(boot).not.toMatch(/process\.kill\(/);
  });
});
