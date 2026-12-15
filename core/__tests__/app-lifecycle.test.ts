import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const life = require_(path.join(root, "electron/app-lifecycle.cjs")) as {
  GRACE_MS: number;
  shutdownPlan: () => { order: string[]; graceMs: number; relaunch: boolean };
  restartPlan: () => { order: string[]; relaunch: string; graceMs: number };
  processesToStop: (list: Array<{ role: string; command?: string; pid?: number }>) => Array<{
    role: string;
  }>;
  isOwnerRuntime: (command: string) => boolean;
  alwaysAsk: (name: string) => boolean;
};

afterEach(() => {
  vi.useRealTimers();
});

describe("FRIDAY shutdown and restart", () => {
  it("stops only processes FRIDAY owns, in order, inside the deadline", () => {
    const plan = life.shutdownPlan();
    expect(plan.graceMs).toBe(5000);
    expect(plan.graceMs).toBe(life.GRACE_MS);
    expect(plan.order[0]).toBe("microphone");
    expect(plan.order.indexOf("kernel")).toBeGreaterThan(plan.order.indexOf("downloads"));
    expect(plan.order.indexOf("tray")).toBeGreaterThan(plan.order.indexOf("kernel"));
    expect(plan.order[plan.order.length - 1]).toBe("exit");
    const restart = life.restartPlan();
    expect(restart.relaunch).toBe("after-owned-exit");
    expect(restart.order).not.toContain("exit");
    expect(restart.graceMs).toBe(5000);
    const stopped = life.processesToStop([
      { role: "kernel", command: "python kernel/main.py", pid: 11 },
      { role: "stt", command: "python kernel/stt.py", pid: 12 },
      { role: "wake", command: "python kernel/wake_word.py", pid: 13 },
      { role: "terminal", command: "ollama pull llama3.2", pid: 14 },
      {
        role: "kernel",
        command: "C:\\Users\\me\\AppData\\Local\\Programs\\Ollama\\ollama.exe",
        pid: 15,
      },
      { role: "browser", command: "LM Studio.exe", pid: 16 },
      { role: "sandbox", command: "node scripts/job.js", pid: 17 },
      { role: "other", command: "notepad.exe", pid: 18 },
    ]);
    expect(stopped.map((row) => row.role)).toEqual(["kernel", "stt", "wake", "sandbox"]);
    expect(life.isOwnerRuntime("ollama serve")).toBe(true);
    expect(life.alwaysAsk("app_shutdown")).toBe(true);
    expect(life.alwaysAsk("app_restart")).toBe(true);
    expect(life.alwaysAsk("fs.read")).toBe(false);
  });

  it("uses one IPC path and always asks before the tool runs", () => {
    const main = read("electron/main.cjs");
    const preload = read("electron/preload.cjs");
    const brain = read("src/lib/friday/brain-engine.ts");
    const shell = read("src/components/friday/AppShell.tsx");
    expect(preload).toContain('ipcRenderer.invoke("app:shutdown"');
    expect(preload).toContain('ipcRenderer.invoke("app:lifecycle-preview")');
    expect(main).toContain('ipcMain.handle("app:shutdown"');
    expect(main).toContain('ipcMain.handle("app:lifecycle-preview"');
    expect(main).toContain("function shutdownFriday");
    expect(main).toContain("function quitFriday");
    expect(main).toContain("approved-tool");
    expect(main).toContain("appLifecycle.alwaysAsk");
    expect(main).toContain("life.requestShutdown");
    expect(main).toContain("life.requestRestart");
    expect(main).toContain("life.exitNow");
    const owner = read("electron/app-lifecycle.cjs");
    expect(owner).toContain("app.relaunch(");
    expect(owner).toContain("app.exit(code)");
    const shutdown = owner.slice(owner.indexOf("async function requestShutdown"));
    const afterCleanup = shutdown.slice(shutdown.indexOf("await runCleanup"));
    expect(afterCleanup).toContain("exitOnce(code)");
    expect(owner).not.toContain("app.quit(");
    expect(brain).toContain("appControlNeedsApproval");
    expect(brain).toContain("shutdownApp");
    expect(shell).toContain("Shutdown FRIDAY");
    expect(shell).toContain('aria-label="Shutdown FRIDAY"');
    expect(shell).toContain("border-destructive/40");
    expect(shell).toContain("!collapsed");
    expect(shell).toContain("Shut down");
    expect(shell).toContain("Cancel");
    expect(shell).toContain("disabled={lifeBusy}");
    expect(shell).toContain("Start at login stays as you set it");
    const tools = read("kernel/tools.py");
    expect(tools).toContain('"app_restart": "exec"');
    expect(tools).toContain('"app_shutdown": "exec"');
    const modelTools = tools.slice(
      tools.indexOf("MODEL_TOOL_PARAMS"),
      tools.indexOf("def wire_name"),
    );
    expect(modelTools).not.toContain("app_restart");
    expect(modelTools).not.toContain("app_shutdown");
    expect(read("config/kernel.yaml")).toMatch(/auto_approve_exec:\s*false/);
  });
});

describe("lifecycle owner", () => {
  const owner = require_(path.join(root, "electron/app-lifecycle.cjs")) as {
    createLifecycle: (options: Record<string, unknown>) => {
      requestShutdown: (reason: string, opts?: { delayMs?: number }) => Promise<boolean>;
      requestRestart: (reason: string) => Promise<boolean>;
      exitNow: (code: number, reason?: string) => boolean;
      hideToBackground: () => boolean;
      reloadRenderer: () => { ok: boolean; action: string; killsProcesses: boolean };
      getState: () => string;
      onSessionEnd: (reason: string) => Promise<boolean>;
    };
    killProcessTree: (pid: number, options?: Record<string, unknown>) => boolean;
    createPidRegistry: (options: {
      file?: string;
      inspectProcess?: (pid: number) => { image: string; startTime: string } | null | undefined;
    }) => {
      track: (
        role: string,
        child: { pid?: number; once?: (event: string, fn: () => void) => void },
        command: string,
      ) => boolean;
      list: () => Array<{ role: string; pid: number; command: string }>;
      stopAll: (kill?: (pid: number, options?: { command?: string }) => void) => void;
      stopRole: (
        role: string,
        kill?: (pid: number, options?: { command?: string }) => void,
      ) => void;
    };
    waitForPreviousInstance: (options: Record<string, unknown>) => {
      waited: boolean;
      released: boolean;
    };
  };

  function fakeApp() {
    const calls: string[] = [];
    return {
      calls,
      __fridayQuitting: false,
      quit() {
        calls.push("quit");
      },
      exit(code: number) {
        calls.push(`exit:${code}`);
      },
      relaunch(opts?: { args?: string[] }) {
        calls.push(`relaunch:${(opts && opts.args ? opts.args : []).join(" ")}`);
      },
      releaseSingleInstanceLock() {
        calls.push("unlock");
      },
    };
  }

  it("awaits cleanup and exits once, and a second request is ignored", async () => {
    // Electron app.exit does not emit before-quit or will-quit
    // (https://www.electronjs.org/docs/latest/api/app#appexitexitcode). Calling
    // quit and then exit in the same turn leaves that cleanup unfinished.
    // A fake clock for the premature quit's own timer: the order of events is proved, never a wait in milliseconds.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const seen: string[] = [];
    const premature = {
      quit() {
        seen.push("quit");
        setTimeout(() => seen.push("before-quit"), 15);
      },
      exit() {
        seen.push("exit");
      },
    };
    premature.quit();
    premature.exit();
    expect(seen).toEqual(["quit", "exit"]);

    const app = fakeApp();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const life = owner.createLifecycle({
      app,
      setTimer: () => 1,
      clearTimer: () => {},
      steps: {
        microphone: async () => {
          app.calls.push("microphone");
          await gate;
        },
        kernel: async () => {
          app.calls.push("kernel");
        },
      },
    });
    const first = life.requestShutdown("owner");
    expect(app.calls).toEqual(["microphone"]);
    expect(await life.requestShutdown("again")).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(app.calls).toEqual(["microphone", "kernel", "unlock", "exit:0"]);
    expect(app.calls).not.toContain("quit");
    expect(life.getState()).toBe("EXITED");
    expect(seen).toEqual(["quit", "exit"]);
    vi.advanceTimersByTime(15);
    expect(seen).toEqual(["quit", "exit", "before-quit"]);
  });

  it("restarts a Portable build through its launcher, not the temp copy that is about to be removed", async () => {
    const launched: { execPath?: string; args?: string[] }[] = [];
    const app = {
      ...fakeApp(),
      relaunch(opts?: { execPath?: string; args?: string[] }) {
        launched.push(opts ?? {});
      },
    };
    const portable = owner.createLifecycle({
      app,
      env: { PORTABLE_EXECUTABLE_FILE: "D:\\Apps\\FRIDAY-Portable.exe" },
      exists: (file: string) => file.endsWith("FRIDAY-Portable.exe"),
      relaunchArgs: () => ["--friday-restart=1"],
    });
    await portable.requestRestart("portable");
    expect(launched).toEqual([
      { execPath: "D:\\Apps\\FRIDAY-Portable.exe", args: ["--friday-restart=1"] },
    ]);

    // A missing launcher file, or an installed build, keeps the plain relaunch.
    const plain: { execPath?: string; args?: string[] }[] = [];
    const app2 = {
      ...fakeApp(),
      relaunch(opts?: { execPath?: string; args?: string[] }) {
        plain.push(opts ?? {});
      },
    };
    const installed = owner.createLifecycle({
      app: app2,
      env: { PORTABLE_EXECUTABLE_FILE: "D:\\gone.exe" },
      exists: () => false,
      relaunchArgs: () => [],
    });
    await installed.requestRestart("installed");
    expect(plain).toEqual([{}]);
  });

  it("relaunches once after cleanup and forces exit if cleanup hangs", async () => {
    const app = fakeApp();
    const deadline: { fire: (() => void) | null } = { fire: null };
    const hanging = owner.createLifecycle({
      app,
      graceMs: 5000,
      setTimer: (fn: () => void) => {
        deadline.fire = fn;
        return 1;
      },
      clearTimer: () => {
        deadline.fire = null;
      },
      relaunchArgs: () => ["--friday-restart=1"],
      steps: {
        microphone: () => new Promise(() => {}),
      },
    });
    const pending = hanging.requestRestart("hang");
    expect(typeof deadline.fire).toBe("function");
    deadline.fire?.();
    expect(app.calls).toEqual(["relaunch:--friday-restart=1", "unlock", "exit:0"]);
    void pending;

    const app2 = fakeApp();
    let cleared = false;
    const done = owner.createLifecycle({
      app: app2,
      setTimer: () => 1,
      clearTimer: () => {
        cleared = true;
      },
      relaunchArgs: () => ["--workspace", "--friday-restart=1"],
      steps: {
        microphone: async () => {
          app2.calls.push("microphone");
        },
      },
    });
    expect(await done.requestRestart("ok")).toBe(true);
    expect(cleared).toBe(true);
    expect(app2.calls.filter((call) => call.startsWith("exit:")).length).toBe(1);
    expect(app2.calls.filter((call) => call.startsWith("relaunch:")).length).toBe(1);
    expect(app2.calls.indexOf("microphone")).toBeLessThan(
      app2.calls.findIndex((call) => call.startsWith("relaunch:")),
    );
  });

  it("does not kill an owner runtime and drops a pid when its process exits", () => {
    const killed: number[] = [];
    expect(
      owner.killProcessTree(15, {
        command: "ollama serve",
        platform: "win32",
        spawn: () => {
          throw new Error("owner runtime must stay up");
        },
      }),
    ).toBe(false);
    expect(
      owner.killProcessTree(21, {
        platform: "linux",
        kill: (pid: number) => {
          killed.push(pid);
        },
      }),
    ).toBe(true);
    expect(killed).toEqual([21]);
    // The process table is injected: the real one names the runner's own image (a renamed worker, a wrapper) and a
    // row is only stopped while the live image is the program its command names, so the real table made this flaky.
    const live = { image: "node", startTime: "1" };
    const registry = owner.createPidRegistry({ inspectProcess: () => live });
    const exitSlot: { fn: (() => void) | null } = { fn: null };
    expect(
      registry.track(
        "kernel",
        {
          pid: 44,
          once: (_event: string, fn: () => void) => {
            exitSlot.fn = fn;
          },
        },
        "python kernel/main.py",
      ),
    ).toBe(true);
    expect(registry.list().map((row) => row.pid)).toEqual([44]);
    exitSlot.fn?.();
    expect(registry.list()).toEqual([]);
    registry.track("kernel", { pid: 45 }, "C:\\Ollama\\ollama.exe");
    registry.track("sandbox", { pid: process.pid }, "node scripts/job.js");
    const stopped: Array<{ pid: number; command?: string }> = [];
    const note = (pid: number, options?: { command?: string }) => {
      const row: { pid: number; command?: string } = { pid };
      if (options?.command) row.command = options.command;
      stopped.push(row);
    };
    registry.stopRole("sandbox", note);
    expect(stopped).toEqual([{ pid: process.pid, command: "node scripts/job.js" }]);
    stopped.length = 0;
    registry.stopAll(note);
    expect(stopped).toEqual([]);

    // Another program under the recorded pid (the pid was reused): the row is dropped and nothing is signalled.
    const reused = owner.createPidRegistry({
      inspectProcess: () => ({ image: "vitest-worker-1", startTime: "1" }),
    });
    reused.track("sandbox", { pid: 77 }, "node scripts/job.js");
    reused.stopRole("sandbox", note);
    expect(stopped).toEqual([]);
    expect(reused.list()).toEqual([]);

    // A process table that cannot be read stops this run's own row by its pid and forgets it only after the stop ran.
    const unreadable = owner.createPidRegistry({ inspectProcess: () => undefined });
    unreadable.track("sandbox", { pid: 78 }, "node scripts/job.js");
    unreadable.stopRole("sandbox", note);
    expect(stopped).toEqual([{ pid: 78, command: "node scripts/job.js" }]);
    expect(unreadable.list()).toEqual([]);
  });

  it("treats a Linux node main-thread name as the node image when matching a recorded command", () => {
    const killed: number[] = [];
    const registry = owner.createPidRegistry({
      inspectProcess: () => ({ image: "node-MainThread", startTime: "1" }),
    });
    registry.track("sandbox", { pid: 77 }, "node scripts/job.js");
    registry.track("sandbox", { pid: 78 }, "python job.py");
    registry.stopRole("sandbox", (pid: number) => killed.push(pid));
    expect(killed).toEqual([77]);
  });

  it("waits for a live previous pid and does not wait when the record is gone", () => {
    let clock = 0;
    const waiting = owner.waitForPreviousInstance({
      file: "lifecycle.json",
      budgetMs: 500,
      stepMs: 200,
      now: () => clock,
      alive: () => true,
      sleep: (ms: number) => {
        clock += ms;
      },
      read: () => JSON.stringify({ pid: 9 }),
    });
    expect(waiting).toEqual({ waited: true, released: false });
    const gone = owner.waitForPreviousInstance({
      file: "lifecycle.json",
      budgetMs: 500,
      now: () => 0,
      alive: () => false,
      sleep: () => {},
      read: () => JSON.stringify({ pid: 9 }),
    });
    expect(gone).toEqual({ waited: false, released: true });
    const missing = owner.waitForPreviousInstance({
      file: "missing",
      budgetMs: 500,
      now: () => 0,
      sleep: () => {},
      read: () => {
        throw new Error("ENOENT");
      },
    });
    expect(missing.released).toBe(true);
  });

  it("reloads the renderer through the lifecycle owner and does not kill a process", () => {
    let reloaded = 0;
    const life = owner.createLifecycle({
      app: { exit() {}, relaunch() {} },
      steps: {
        reload() {
          reloaded += 1;
        },
      },
      log() {},
    });
    expect(life.reloadRenderer()).toEqual({
      ok: true,
      action: "reload-renderer",
      killsProcesses: false,
    });
    expect(reloaded).toBe(1);
    const source = read("electron/app-lifecycle.cjs");
    const body = source.slice(
      source.indexOf("function reloadRenderer"),
      source.indexOf("return {", source.indexOf("function reloadRenderer")),
    );
    expect(body).not.toContain("killProcessTree");
    expect(read("electron/main.cjs")).toContain("win.webContents.reload()");
    expect(read("electron/main.cjs")).not.toContain("forcefullyCrashRenderer");
  });
});

describe("clean exit: nothing of FRIDAY survives the close (fakes only; Windows unverified)", () => {
  const owner = require_(path.join(root, "electron/app-lifecycle.cjs")) as any;

  function fakeApp() {
    const calls: string[] = [];
    return {
      calls,
      exit: (code: number) => calls.push(`exit:${code}`),
      relaunch: (opts?: { args?: string[] }) =>
        calls.push(`relaunch:${(opts?.args ?? []).join(" ")}`),
      releaseSingleInstanceLock: () => calls.push("unlock"),
    };
  }

  it("hides every window first, before any other step runs", async () => {
    const app = fakeApp();
    const seen: string[] = [];
    const lifecycle = owner.createLifecycle({
      app,
      steps: {
        concealAll: () => seen.push("conceal"),
        microphone: () => seen.push("microphone"),
        flush: () => seen.push("flush"),
        kernel: () => seen.push("kernel"),
        windows: () => seen.push("windows"),
        final: () => seen.push("final"),
      },
    });
    await lifecycle.requestShutdown("test");
    expect(seen[0]).toBe("conceal");
    expect(seen.indexOf("flush")).toBeLessThan(seen.indexOf("kernel"));
    expect(seen.indexOf("windows")).toBeGreaterThan(seen.indexOf("kernel"));
    expect(seen[seen.length - 1]).toBe("final");
    expect(app.calls).toContain("exit:0");
  });

  it("runs the independent steps together and gives each its own bound", async () => {
    const app = fakeApp();
    const started: string[] = [];
    const release: Array<() => void> = [];
    const hold = (name: string) => () => {
      started.push(name);
      return new Promise<void>((resolve) => release.push(resolve));
    };
    const lifecycle = owner.createLifecycle({
      app,
      stepBounds: { kernel: 20, plugins: 20, wake: 20 },
      steps: { kernel: hold("kernel"), plugins: hold("plugins"), wake: hold("wake") },
    });
    const done = lifecycle.requestShutdown("parallel");
    await new Promise((resolve) => setTimeout(resolve, 5));
    // All three started before any finished: the total is the slowest, not the sum.
    expect(started.sort()).toEqual(["kernel", "plugins", "wake"]);
    await done;
    // None of them was released, yet the shutdown finished: every step is bounded.
    expect(app.calls).toContain("exit:0");
    expect(owner.STEP_BOUNDS_MS.kernel).toBeLessThanOrEqual(2500);
    expect(owner.STEP_BOUNDS_MS.flush).toBeLessThanOrEqual(1500);
    expect(owner.STEP_BOUNDS_MS.plugins).toBeLessThanOrEqual(1000);
    expect(owner.STEP_BOUNDS_MS.wake).toBeLessThanOrEqual(1500);
  });

  it("the exit watchdog ends the own process tree with a detached absolute taskkill when the exit is held up", () => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const spawned: unknown[][] = [];
    const lifecycle = owner.createLifecycle({
      app: fakeApp(),
      platform: "win32",
      ownPid: 4321,
      escalateMs: owner.ESCALATE_MS,
      env: { SystemRoot: "C:\\Windows" },
      setTimer: (fn: () => void, ms: number) => (timers.push({ fn, ms }), { unref() {} }),
      clearTimer: () => {},
      spawn: (...a: unknown[]) => (spawned.push(a), { on() {}, unref() {} }),
    });
    lifecycle.exitNow(0, "test");
    const watchdog = timers.find((t) => t.ms === owner.ESCALATE_MS);
    expect(watchdog).toBeTruthy();
    watchdog!.fn();
    expect(spawned[0]![0]).toBe("C:\\Windows\\System32\\taskkill.exe");
    expect(spawned[0]![1]).toEqual(["/PID", "4321", "/T", "/F"]);
    expect(spawned[0]![2]).toMatchObject({ detached: true, windowsHide: true });
  });

  it("stopTreeSync finishes the whole-tree stop before it returns, with an absolute taskkill and a bound", () => {
    const calls: unknown[][] = [];
    const ok = owner.stopTreeSync(77, {
      platform: "win32",
      env: { SystemRoot: "C:\\Windows" },
      spawnSync: (...a: unknown[]) => (calls.push(a), { status: 0 }),
    });
    expect(ok).toBe(true);
    expect(calls[0]![0]).toBe("C:\\Windows\\System32\\taskkill.exe");
    expect(calls[0]![1]).toEqual(["/PID", "77", "/T", "/F"]);
    expect(calls[0]![2]).toMatchObject({ windowsHide: true, timeout: 3000 });
    // A missing taskkill is reported, never thrown, and an owner runtime is never touched.
    expect(
      owner.stopTreeSync(77, {
        platform: "win32",
        spawnSync: () => ({ error: new Error("ENOENT") }),
      }),
    ).toBe(false);
    expect(owner.stopTreeSync(77, { platform: "win32", command: "ollama serve" })).toBe(false);
  });

  it("the async kill listens for the child's error event", () => {
    const handlers: string[] = [];
    owner.killProcessTree(5, {
      platform: "win32",
      spawn: () => ({ on: (name: string) => handlers.push(name), unref() {} }),
    });
    expect(handlers).toContain("error");
  });

  it("a child that starts during the quit is ended, not registered", () => {
    owner.setQuitting(true);
    try {
      const killed: number[] = [];
      expect(
        owner.trackOwned("kernel", { pid: 91 }, "python kernel/main.py", {
          kill: (p: number) => killed.push(p),
        }),
      ).toBe(false);
      expect(killed).toEqual([91]);
      // The owner's own runtime is still left alone.
      expect(
        owner.trackOwned("runner", { pid: 92 }, "ollama serve", {
          kill: (p: number) => killed.push(p),
        }),
      ).toBe(false);
      expect(killed).toEqual([91]);
    } finally {
      owner.setQuitting(false);
    }
  });

  it("a launch that arrives while FRIDAY closes starts FRIDAY again after the exit", async () => {
    const app = fakeApp();
    let release: () => void = () => {};
    const lifecycle = owner.createLifecycle({
      app,
      relaunchArgs: () => ["--friday-restart=1"],
      steps: { kernel: () => new Promise<void>((resolve) => (release = resolve)) },
    });
    expect(lifecycle.relaunchAfterExit()).toBe(false); // nothing is closing yet
    const closing = lifecycle.requestShutdown("close");
    expect(lifecycle.relaunchAfterExit()).toBe(true);
    release();
    await closing;
    expect(app.calls.filter((c) => c.startsWith("relaunch"))).toEqual([
      "relaunch:--friday-restart=1",
    ]);
    expect(app.calls.indexOf("relaunch:--friday-restart=1")).toBeLessThan(
      app.calls.indexOf("exit:0"),
    );
  });

  it("an instance record is identity-checked: a reused pid is not another FRIDAY", () => {
    const record = { pid: 555, image: "FRIDAY.exe", startedMs: 1_700_000_000_000 };
    const ticks = (ms: number) => String(ms * 10000 + 621355968000000000);
    const live = (image: string, ms: number) => () => ({ image, startTime: ticks(ms) });
    const base = { alive: () => true, platform: "win32" };
    expect(
      owner.ownerRecordLive(record, { ...base, inspect: live("FRIDAY", 1_700_000_001_000) }),
    ).toBe(true);
    expect(
      owner.ownerRecordLive(record, { ...base, inspect: live("chrome", 1_700_000_001_000) }),
    ).toBe(false);
    expect(
      owner.ownerRecordLive(record, { ...base, inspect: live("FRIDAY", 1_800_000_000_000) }),
    ).toBe(false);
    expect(owner.ownerRecordLive(record, { ...base, inspect: () => null })).toBe(false);
    expect(owner.ownerRecordLive(record, { ...base, inspect: () => undefined })).toBe(true);
    expect(owner.ownerRecordLive(record, { alive: () => false })).toBe(false);
    expect(owner.ownerRecordLive({ pid: process.pid }, base)).toBe(false);
  });

  it("the asynchronous identity check gives the same answers and never reads the table of a dead pid", async () => {
    const record = { pid: 555, image: "FRIDAY.exe", startedMs: 1_700_000_000_000 };
    const ticks = (ms: number) => String(ms * 10000 + 621355968000000000);
    const live = (image: string, ms: number) => async () => ({ image, startTime: ticks(ms) });
    const base = { alive: () => true, platform: "win32" };
    const same = { ...base, inspectAsync: live("FRIDAY", 1_700_000_001_000) };
    expect(await owner.ownerRecordLiveAsync(record, same)).toBe(true);
    expect(
      await owner.ownerRecordLiveAsync(record, {
        ...base,
        inspectAsync: live("chrome", 1_700_000_001_000),
      }),
    ).toBe(false);
    expect(
      await owner.ownerRecordLiveAsync(record, {
        ...base,
        inspectAsync: live("FRIDAY", 1_800_000_000_000),
      }),
    ).toBe(false);
    expect(
      await owner.ownerRecordLiveAsync(record, { ...base, inspectAsync: async () => null }),
    ).toBe(false);
    // A table that cannot be read keeps the careful answer: another FRIDAY may be there.
    expect(
      await owner.ownerRecordLiveAsync(record, { ...base, inspectAsync: async () => undefined }),
    ).toBe(true);
    expect(
      await owner.ownerRecordLiveAsync(record, {
        ...base,
        inspectAsync: async () => {
          throw new Error("boom");
        },
      }),
    ).toBe(true);
    let reads = 0;
    const counting = {
      alive: () => false,
      inspectAsync: async () => {
        reads += 1;
        return null;
      },
    };
    expect(await owner.ownerRecordLiveAsync(record, counting)).toBe(false);
    expect(await owner.ownerRecordLiveAsync({ pid: process.pid }, base)).toBe(false);
    expect(reads).toBe(0);
  });

  it("the asynchronous wait for the previous FRIDAY tests the process without a synchronous process read", async () => {
    const source = read("electron/app-lifecycle.cjs");
    const wait = source.slice(source.indexOf("async function waitForPreviousInstanceAsync"));
    const body = wait.slice(0, wait.indexOf("function createLifecycle"));
    expect(body).toContain("alive = recordedAliveAsync");
    expect(body).toContain("await alive(pid, recorded)");
    expect(body).not.toContain("recordedAlive,");
    const helper = source.slice(source.indexOf("function recordedAliveAsync"));
    expect(helper.slice(0, helper.indexOf("/**"))).toContain("ownerRecordLiveAsync(");
    expect(helper.slice(0, helper.indexOf("/**"))).not.toContain("ownerRecordLive(");
  });

  it("a normal exit removes the instance record", () => {
    const file = path.join(
      fs.mkdtempSync(path.join(require_("node:os").tmpdir(), "friday-rec-")),
      "lifecycle.json",
    );
    expect(owner.writeOwnerPid(file, 1234, { state: "READY" })).toBe(true);
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(record).toMatchObject({ pid: 1234, state: "READY" });
    expect(typeof record.image).toBe("string");
    expect(typeof record.startedMs).toBe("number");
    expect(owner.clearOwnerPid(file)).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});
