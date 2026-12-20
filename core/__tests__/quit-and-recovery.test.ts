/**
 * The quit path, the stale-process sweep and the recovery of a stuck page: nothing FRIDAY started may outlive it or
 * hold the FRIDAY folder, and a renderer that cannot be reloaded is ended so the page comes back.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const life = require_(path.join(root, "electron/app-lifecycle.cjs"));
const { createRendererRecovery } = require_(path.join(root, "electron/renderer-recovery.cjs"));
const { isUnexpectedExit } = require_(path.join(root, "electron/kernel-auto-restart.cjs"));
const { findOnPath } = require_(path.join(root, "electron/models.cjs"));

describe("quit sweep", () => {
  it("runs the final sweep on the deadline path, before app.exit", async () => {
    const calls: string[] = [];
    const lifecycle = life.createLifecycle({
      app: { exit: () => calls.push("app.exit"), releaseSingleInstanceLock: () => {} },
      graceMs: 40,
      steps: {
        kernel: () => new Promise((resolve) => setTimeout(resolve, 400)),
        lock: () => calls.push("lock"),
        final: () => calls.push("final"),
      },
    });
    await lifecycle.requestShutdown("test");
    // The slow kernel step outlived the deadline: the sweep ran, then the exit; the late lock step is harmless.
    expect(calls.slice(0, 2)).toEqual(["final", "app.exit"]);
  });

  it("also sweeps on a clean quit and on exitNow, and a failing sweep never blocks the exit", () => {
    const calls: string[] = [];
    const lifecycle = life.createLifecycle({
      app: { exit: (code: number) => calls.push(`exit ${code}`) },
      steps: {
        final: () => {
          calls.push("final");
          throw new Error("boom");
        },
      },
    });
    lifecycle.exitNow(3, "test");
    expect(calls).toEqual(["final", "exit 3"]);
  });

  it("owns every role the app tracks, including tool runs and plugin workers", () => {
    const roles = new Set<string>();
    for (const file of fs
      .readdirSync(path.join(root, "electron"))
      .filter((f) => f.endsWith(".cjs"))) {
      const text = read(`electron/${file}`);
      for (const match of text.matchAll(/(?:trackOwned|\.track)\(\s*"([a-z-]+)"/g))
        roles.add(match[1] as string);
    }
    // Tool runs happen inside the kernel (`tool.exec`) or in the sandbox (workspace and custom tools); both are owned.
    expect([...roles]).toEqual(expect.arrayContaining(["plugin-worker", "kernel", "sandbox"]));
    for (const role of roles) expect(life.shouldStop({ role, command: "x" }), role).toBe(true);
  });

  it("main.cjs wires the sweep, the identity-checked stale recovery and the awaited steps", () => {
    const main = read("electron/main.cjs");
    expect(main).toMatch(
      /lifeSteps\.final = \(\) => \{\s*try \{[^}]*ownerPidRegistry\(\)\.stopAll\(appLifecycle\.stopTreeSync\)/,
    );
    const recover = main.slice(
      main.indexOf("async function recoverStaleOwned"),
      main.indexOf("function healStaleBootState"),
    );
    // The stop reads the process table asynchronously, so the thread keeps pumping while it waits.
    expect(recover).toContain("await registry.stopAllAsync()");
    expect(recover).not.toContain("registry.stopAll()");
    expect(recover).not.toContain("appLifecycle.killProcessTree");
    const plugins = main.slice(
      main.indexOf("lifeSteps.plugins = "),
      main.indexOf("lifeSteps.browser"),
    );
    expect(plugins).toContain("Promise.race");
    const wake = main.slice(main.indexOf("lifeSteps.wake = "), main.indexOf("lifeSteps.sandbox"));
    expect(wake).toContain("stopManagedEngines");
    expect(wake).toContain("Promise.race");
  });

  it("starts the kernel with a stdin pipe and its parent pid, and answers kernel:rpc before a folder exists", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("FRIDAY_PARENT_PID: String(process.pid)");
    // Windows keeps stdin as the null device (the kernel watches the pid there); elsewhere it is the pipe.
    expect(main).toMatch(
      /stdio: \[process\.platform === "win32" \? "ignore" : "pipe", "pipe", "pipe"\],\s*\/\/ Without this Windows opens a console/,
    );
    expect(main).toContain('reason: "no-root"');
    expect(main).toContain("kernelAuto?.onProcessExit(code, { shutdownStarted, signal })");
  });

  it("a stale row whose pid now belongs to another program is dropped, not killed", () => {
    const killed: number[] = [];
    const registry = life.createPidRegistry({
      inspectProcess: () => ({ image: "chrome.exe", startTime: "2" }),
    });
    registry.track("kernel", { pid: 4242, once: () => {} }, "python.exe kernel/main.py");
    registry.stopAll((pid: number) => killed.push(pid));
    expect(killed).toEqual([]);
    expect(registry.list()).toEqual([]);
  });
});

describe("kernel killed by a signal", () => {
  it("is an unexpected exit unless FRIDAY stopped it", () => {
    expect(isUnexpectedExit(null, { signal: "SIGKILL" })).toBe(true);
    expect(isUnexpectedExit(null, { signal: "SIGKILL", expectedStop: true })).toBe(false);
    expect(isUnexpectedExit(null, { signal: "SIGKILL", shutdownStarted: true })).toBe(false);
    expect(isUnexpectedExit(null)).toBe(false);
    expect(isUnexpectedExit(0)).toBe(false);
    expect(isUnexpectedExit(3)).toBe(true);
  });
});

describe("stuck renderer", () => {
  const fake = (loading: boolean) => {
    const log: string[] = [];
    return {
      log,
      isDestroyed: () => false,
      isLoading: () => loading,
      forcefullyCrashRenderer: () => log.push("crash"),
    };
  };

  it("reloads once, waits while that reload is fresh, then ends the renderer process", () => {
    let t = 1000;
    const lines: string[] = [];
    const recovery = createRendererRecovery({ now: () => t, log: (l: string) => lines.push(l) });
    const wc = fake(false);
    let reloads = 0;
    expect(recovery.request(wc, () => reloads++)).toBe("reload");
    t += 3000;
    expect(recovery.request(wc, () => reloads++)).toBe("wait");
    t += 30_000;
    expect(recovery.request(wc, () => reloads++)).toBe("force-crash");
    expect(wc.log).toEqual(["crash"]);
    expect(reloads).toBe(1);
  });

  it("a reload that finished loading is not treated as stuck", () => {
    let t = 1000;
    const recovery = createRendererRecovery({ now: () => t });
    const wc = fake(false);
    expect(recovery.request(wc, () => {})).toBe("reload");
    t += 2000;
    recovery.noteLoaded();
    t += 60_000;
    expect(recovery.request(wc, () => {})).toBe("reload");
    expect(wc.log).toEqual([]);
  });

  it("a page that is still on its first load is left, and ended only if it never finishes", () => {
    let t = 1000;
    const recovery = createRendererRecovery({ now: () => t });
    const wc = fake(true);
    expect(recovery.request(wc, () => {})).toBe("wait");
    t += 30_000;
    expect(recovery.request(wc, () => {})).toBe("force-crash");
  });

  it("is wired in main.cjs: load, gone and reload", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("rendererRecovery.request(win.webContents");
    expect(main).toContain("rendererRecovery.noteLoaded()");
    expect(main).toContain("rendererRecovery.noteGone()");
  });
});

describe("command lookup without a process", () => {
  it("finds a file on PATH in this process (PATHEXT on Windows) and reports a missing one", () => {
    const dir = fs.mkdtempSync(path.join(require_("node:os").tmpdir(), "friday-path-"));
    try {
      fs.writeFileSync(path.join(dir, "enginex"), "");
      fs.writeFileSync(path.join(dir, "toolx.EXE"), "");
      // A "linux" PATH is split on ':', so a Windows host's own "C:\\..." folder cannot be an entry of it; there the entry
      // is the same folder written relative to the working folder (same drive), and is skipped when it has none.
      const entry = dir.includes(":") ? path.relative(process.cwd(), dir) : dir;
      if (!entry.includes(":")) {
        expect(findOnPath("enginex", { PATH: `/nope:${entry}` }, "linux")).toBe(true);
      }
      expect(findOnPath("enginex", { PATH: "C:\\nope;" + dir }, "win32")).toBe(true);
      expect(findOnPath("missing", { PATH: dir }, "linux")).toBe(false);
      expect(findOnPath("toolx", { PATH: dir, PATHEXT: ".EXE;.CMD" }, "win32")).toBe(true);
      expect(findOnPath("", { PATH: dir }, "linux")).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("models.cjs and toolchain.cjs no longer start which or where per probe", () => {
    expect(read("electron/models.cjs")).not.toMatch(/execFile\(finder/);
    expect(read("electron/toolchain.cjs")).not.toMatch(/run\(WIN \? "where" : "which"/);
  });
});

describe("python bytecode stays out of the install folder", () => {
  it("the voice worker environment and the pre-ready step set PYTHONDONTWRITEBYTECODE", () => {
    const { childEnv } = require_(path.join(root, "electron/voice-worker.cjs"));
    expect(childEnv({ PATH: "/bin" }, {}).PYTHONDONTWRITEBYTECODE).toBe("1");
    expect(read("electron/pre-ready.cjs")).toContain('env.PYTHONDONTWRITEBYTECODE = "1"');
  });
});
