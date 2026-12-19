/**
 * The app's side of the whole-folder update (electron/root-update.cjs and its wiring in electron/main.cjs):
 *  - only a program inside what the build replaces (release/, dist-desktop/) blocks a build; the installed program in
 *    <root>\App does not;
 *  - the app's own processes (App, TestApp, runtime) never defer npm ci of an in-app update;
 *  - Cancel reaches a download as an AbortSignal, and an update that ends in a build is refused before anything changes
 *    when FRIDAY runs from release/;
 *  - quitting or restarting while a job changes the folder waits for it, or cancels it first;
 *  - a job that changes the folder runs with the kernel stopped, and the kernel comes back after it.
 * Pure: fake engines, fake workers and fake process scans. Nothing touches this machine's processes or folders.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { describeRootResult, type RootResult } from "../../src/lib/friday/root-update";

const require_ = createRequire(import.meta.url);
const rootUpdate = require_(path.resolve(process.cwd(), "electron/root-update.cjs"));
const MAIN = fs.readFileSync(path.resolve(process.cwd(), "electron/main.cjs"), "utf8");

type Proc = { pid: number; name: string };
type Job = { op: string; args: Record<string, unknown>; cancelFlag: SharedArrayBuffer };

const sliceFrom = (text: string, marker: string, length: number) => {
  const at = text.indexOf(marker);
  expect(at, marker).toBeGreaterThanOrEqual(0);
  return text.slice(at, at + length);
};

describe("which running program blocks a build", () => {
  const win = (execPath: string, root = "D:\\FRIDAY", packaged = true) =>
    rootUpdate.runningContext({ root, execPath, packaged, platform: "win32" });

  it("the installed program in <root>\\App is inside the folder but does not block the build", () => {
    expect(win("D:\\FRIDAY\\App\\FRIDAY.exe")).toEqual({
      runningInside: false,
      runningFromRoot: true,
    });
  });

  it("a program under release\\ or dist-desktop\\ blocks it, whatever the letter case", () => {
    expect(win("D:\\FRIDAY\\release\\win-unpacked\\FRIDAY.exe").runningInside).toBe(true);
    expect(win("d:\\friday\\RELEASE\\win-unpacked\\FRIDAY.exe").runningInside).toBe(true);
    expect(win("D:\\FRIDAY\\dist-desktop\\FRIDAY.exe").runningInside).toBe(true);
  });

  it("a program elsewhere, a sibling folder with a similar name, or a dev run never blocks it", () => {
    expect(win("C:\\Other\\FRIDAY.exe")).toEqual({ runningInside: false, runningFromRoot: false });
    expect(win("D:\\FRIDAY\\release-old\\FRIDAY.exe").runningInside).toBe(false);
    expect(win("D:\\FRIDAY-copy\\release\\FRIDAY.exe").runningInside).toBe(false);
    expect(win("D:\\FRIDAY\\release\\win-unpacked\\FRIDAY.exe", "D:\\FRIDAY", false)).toEqual({
      runningInside: false,
      runningFromRoot: false,
    });
    expect(win("D:\\FRIDAY\\release\\FRIDAY.exe", "")).toEqual({
      runningInside: false,
      runningFromRoot: false,
    });
  });

  it("the same rule holds on a POSIX path, where the letter case counts", () => {
    const posix = (execPath: string) =>
      rootUpdate.runningContext({
        root: "/srv/FRIDAY",
        execPath,
        packaged: true,
        platform: "linux",
      });
    expect(posix("/srv/FRIDAY/App/friday").runningInside).toBe(false);
    expect(posix("/srv/FRIDAY/release/linux-unpacked/friday").runningInside).toBe(true);
    expect(posix("/srv/FRIDAY/RELEASE/friday").runningInside).toBe(false);
  });

  it("main reads the context through that one helper, never 'anywhere under the root'", () => {
    const fn = sliceFrom(MAIN, "function rootUpdateContext()", 600);
    expect(fn).toContain('require("./root-update.cjs").runningContext(');
    expect(fn).toContain("packaged: app.isPackaged");
    expect(fn).not.toContain("path.relative(");
  });
});

describe("the app's own processes never defer npm ci", () => {
  const root = path.resolve("/x/FRIDAY");
  const table: Record<string, Proc[]> = {
    [path.join(root, "App")]: [
      { pid: 11, name: "FRIDAY.exe" },
      { pid: 12, name: "FRIDAY.exe" },
    ],
    [path.join(root, "TestApp")]: [{ pid: 13, name: "FRIDAY.exe" }],
    [path.join(root, "runtime")]: [{ pid: 14, name: "python.exe" }],
    [path.join(root, "node_modules")]: [{ pid: 20, name: "electron.exe" }],
    [root]: [
      { pid: 11, name: "FRIDAY.exe" },
      { pid: 12, name: "FRIDAY.exe" },
      { pid: 13, name: "FRIDAY.exe" },
      { pid: 14, name: "python.exe" },
      { pid: 20, name: "electron.exe" },
      { pid: 30, name: "node.exe" },
    ],
  };

  it("drops pids found under App, TestApp and runtime and keeps everything else", async () => {
    const scanned: string[] = [];
    const scan = (dir: string) => {
      scanned.push(dir);
      return table[dir] || [];
    };
    const processesUnder = rootUpdate.appProcessScan(root, scan);
    expect(await processesUnder(root)).toEqual([
      { pid: 20, name: "electron.exe" },
      { pid: 30, name: "node.exe" },
    ]);
    expect(await processesUnder(path.join(root, "node_modules"))).toEqual([
      { pid: 20, name: "electron.exe" },
    ]);
    // The own folders are scanned once per job, not once per question.
    expect(scanned.filter((dir) => dir === path.join(root, "App"))).toHaveLength(1);
  });

  it("a Node.js under runtime is never dropped: it may run a tool out of node_modules", async () => {
    const runtimeNode = { pid: 15, name: "node.exe" };
    const scan = (dir: string): Proc[] => {
      if (dir === path.join(root, "runtime")) return [{ pid: 14, name: "python.exe" }, runtimeNode];
      if (dir === root) return [{ pid: 14, name: "python.exe" }, runtimeNode];
      return [];
    };
    const processesUnder = rootUpdate.appProcessScan(root, scan);
    expect(await processesUnder(root)).toEqual([runtimeNode]);
  });

  it("an empty answer asks nothing more, and a failing scan of an own folder hides nothing", async () => {
    const scanned: string[] = [];
    const quiet = rootUpdate.appProcessScan(root, (dir: string) => {
      scanned.push(dir);
      return [];
    });
    expect(await quiet(root)).toEqual([]);
    expect(scanned).toEqual([root]);
    const broken = rootUpdate.appProcessScan(root, (dir: string) => {
      if (dir !== root) throw new Error("no process list");
      return [{ pid: 30, name: "node.exe" }];
    });
    expect(await broken(root)).toEqual([{ pid: 30, name: "node.exe" }]);
  });
});

describe("Cancel reaches the download, and an update that ends in a build is refused from release/", () => {
  const flagged = () => {
    const cancelFlag = new SharedArrayBuffer(4);
    return { cancelFlag, raise: () => Atomics.store(new Int32Array(cancelFlag), 0, 1) };
  };
  const quiet = { post: () => {}, exportProxy: async () => {}, scan: () => [] };

  it("cancelSignal aborts once the flag is raised and stops polling after stop()", async () => {
    let raised = false;
    const cancel = rootUpdate.cancelSignal(() => raised, 10);
    expect(cancel.signal.aborted).toBe(false);
    raised = true;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(cancel.signal.aborted).toBe(true);
    cancel.stop();
    const already = rootUpdate.cancelSignal(() => true, 10);
    expect(already.signal.aborted).toBe(true);
    already.stop();
  });

  it("the engine receives a signal that aborts when the owner presses Cancel mid-download", async () => {
    const { cancelFlag, raise } = flagged();
    let seen: AbortSignal | null = null;
    const engine = {
      EXIT: { REFUSED: 2, CANCELLED: 6 },
      updateRoot: (options: { signal: AbortSignal; isCancelled: () => boolean }) =>
        new Promise((resolve) => {
          seen = options.signal;
          // A download that only ends when its signal aborts (as resilient-download does).
          options.signal.addEventListener("abort", () =>
            resolve({
              code: 6,
              message: "Cancelled before anything changed. Nothing was changed.",
            }),
          );
          setTimeout(raise, 20);
        }),
    };
    const started = Date.now();
    const out = await rootUpdate.runJob(
      { op: "apply", args: { root: "/x/FRIDAY", source: "github" }, cancelFlag },
      { ...quiet, engine, snapshots: {} },
    );
    expect(out).toMatchObject({ code: 6 });
    expect(out.message).toMatch(/Nothing was changed/);
    expect(seen).not.toBeNull();
    expect(seen!.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("the in-app deps carry the own-process filter to the engine", async () => {
    const { cancelFlag } = flagged();
    let deps: { processesUnder: (dir: string) => Promise<Proc[]> } | null = null;
    const engine = {
      EXIT: { REFUSED: 2 },
      updateRoot: (_options: unknown, given: typeof deps) => {
        deps = given;
        return { code: 0 };
      },
    };
    const root = path.resolve("/x/FRIDAY");
    await rootUpdate.runJob(
      { op: "apply", args: { root }, cancelFlag },
      {
        ...quiet,
        engine,
        snapshots: {},
        scan: (dir: string) =>
          dir === path.join(root, "App")
            ? [{ pid: 11, name: "FRIDAY.exe" }]
            : dir === root
              ? [{ pid: 11, name: "FRIDAY.exe" }]
              : [],
      },
    );
    expect(deps).not.toBeNull();
    expect(await deps!.processesUnder(root)).toEqual([]);
  });

  it("apply + build while FRIDAY runs from release/ is refused before the engine runs, with the build's own words", async () => {
    const { cancelFlag } = flagged();
    let called = 0;
    const engine = {
      EXIT: { REFUSED: 2 },
      updateRoot: () => {
        called += 1;
        return { code: 0 };
      },
    };
    const out = await rootUpdate.runJob(
      { op: "apply", args: { root: "/x/FRIDAY", build: true, runningInside: true }, cancelFlag },
      { ...quiet, engine, snapshots: {} },
    );
    expect(called).toBe(0);
    expect(out).toMatchObject({ code: 2, runningInside: true });
    expect(out.message).toBe(rootUpdate.RUNNING_INSIDE_BUILD);
    expect(out.message).toContain("scripts\\build-windows.cmd");
    expect(out.message).toContain("Nothing was changed.");
    // Without a build, or from <root>\App, the update itself still runs.
    await rootUpdate.runJob(
      { op: "apply", args: { root: "/x/FRIDAY", runningInside: true }, cancelFlag },
      { ...quiet, engine, snapshots: {} },
    );
    await rootUpdate.runJob(
      { op: "apply", args: { root: "/x/FRIDAY", build: true, runningInside: false }, cancelFlag },
      { ...quiet, engine, snapshots: {} },
    );
    expect(called).toBe(2);
  });
});

/** A worker that answers only when the test says so. */
function fakeWorkers() {
  const live: EventEmitter[] = [];
  const jobs: Job[] = [];
  const worker = (job: Job) => {
    const instance = new EventEmitter();
    live.push(instance);
    jobs.push(job);
    return instance;
  };
  const finish = (result: Record<string, unknown> = { code: 0 }) =>
    live.shift()!.emit("message", { kind: "result", result });
  return { worker, finish, jobs };
}

describe("quitting while a folder update runs", () => {
  const make = () => {
    const fake = fakeWorkers();
    const updater = rootUpdate.create({
      getRoot: () => "/x/FRIDAY",
      getToken: () => "",
      send: () => {},
      worker: fake.worker,
    });
    return { ...fake, updater };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("whenIdle settles when the job ends, and at once when none runs", async () => {
    const { updater, finish } = make();
    await updater.whenIdle();
    const job = updater.apply({});
    let idle = false;
    void updater.whenIdle().then(() => {
      idle = true;
    });
    await tick();
    expect(idle).toBe(false);
    finish();
    await job;
    await tick();
    expect(idle).toBe(true);
  });

  it("no job, or a job that changes nothing, quits at once without a question", async () => {
    const { updater } = make();
    let asked = 0;
    let quits = 0;
    const guard = rootUpdate.createQuitGuard({
      updater,
      ask: async () => {
        asked += 1;
        return "wait";
      },
    });
    await guard.gate("quit", () => (quits += 1));
    void updater.status();
    void updater.check({});
    await guard.gate("quit", () => (quits += 1));
    expect(quits).toBe(2);
    expect(asked).toBe(0);
  });

  for (const op of ["apply", "undo", "build", "retry-setup"]) {
    it(`Wait during ${op}: the quit runs once, only after the job has ended`, async () => {
      const { updater, finish } = make();
      const start: Record<string, () => Promise<unknown>> = {
        apply: () => updater.apply({}),
        undo: () => updater.undo({}),
        build: () => updater.build({}),
        "retry-setup": () => updater.retrySetup(),
      };
      const job = start[op]!();
      const asked: string[] = [];
      let quits = 0;
      const guard = rootUpdate.createQuitGuard({
        updater,
        ask: async (running: { op: string }) => {
          asked.push(running.op);
          return "wait";
        },
      });
      expect(await guard.gate("quit", () => (quits += 1))).toBe(false);
      expect(asked).toEqual([op]);
      expect(guard.waiting()).toBe(true);
      expect(guard.closing()).toBe(true);
      await tick();
      expect(quits).toBe(0);
      finish();
      await job;
      await tick();
      await tick();
      expect(quits).toBe(1);
      expect(guard.waiting()).toBe(false);
    });
  }

  it("Quit anyway cancels the job first and quits once it has settled", async () => {
    const { updater, finish, jobs } = make();
    const job = updater.apply({});
    const order: string[] = [];
    const guard = rootUpdate.createQuitGuard({ updater, ask: async () => "quit", waitMs: 5000 });
    const gate = guard.gate("quit", () => order.push("quit"));
    await tick();
    expect(Atomics.load(new Int32Array(jobs[0]!.cancelFlag), 0)).toBe(1);
    expect(order).toEqual([]);
    order.push("job ended");
    finish({ code: 6 });
    await job;
    await gate;
    expect(order).toEqual(["job ended", "quit"]);
  });

  it("with no window to ask, the job is cancelled and the quit waits at most the bound", async () => {
    const { updater, jobs } = make();
    void updater.build({});
    let quits = 0;
    const guard = rootUpdate.createQuitGuard({ updater, ask: async () => null, waitMs: 30 });
    await guard.gate("before-quit", () => (quits += 1));
    expect(Atomics.load(new Int32Array(jobs[0]!.cancelFlag), 0)).toBe(1);
    expect(quits).toBe(1);
  });

  it("stop() cancels a changing job and reports whether it ended within the bound", async () => {
    const { updater, finish } = make();
    const guard = rootUpdate.createQuitGuard({ updater, ask: async () => "wait" });
    expect(await guard.stop(10)).toBe(true);
    const job = updater.apply({});
    expect(await guard.stop(10)).toBe(false);
    finish();
    await job;
    expect(await guard.stop(10)).toBe(true);
  });

  it("main asks through the guard on every owner quit and restart, and cancels on an exit that cannot ask", () => {
    expect(MAIN).toContain('require("./root-update.cjs").createQuitGuard({');
    expect(MAIN).toContain('buttons: ["Wait", "Quit anyway"]');
    expect(MAIN).toContain(
      'void rootQuitGate("before-quit", () => void life.requestShutdown("before-quit"))',
    );
    expect(sliceFrom(MAIN, "async function shutdownFriday(", 200)).toContain("rootQuitGate(");
    expect(sliceFrom(MAIN, "async function restartFriday(", 200)).toContain("rootQuitGate(");
    expect(MAIN).toContain('rootQuitGate("gpu-retry", () => life.requestRestart("gpu-retry"))');
    expect(MAIN).toContain(
      'rootQuitGate("gpu-fallback", () => life.requestRestart("gpu-fallback"))',
    );
    const closeIpc = sliceFrom(MAIN, 'ipcMain.on("window:close"', 600);
    expect(closeIpc).toContain(
      'rootQuitGate("window-close", () => life.requestShutdown("window-close"))',
    );
    expect(sliceFrom(MAIN, "lifeSteps.tasks =", 500)).toContain("rootQuitGuard.stop(");
    // A tray Quit comes with the window hidden: the question is then a window of its own, never one owned by the
    // hidden window (it might never be seen and the quit would wait on it for good).
    const ask = sliceFrom(MAIN, "async function askRootUpdateQuit(", 900);
    expect(ask).toContain("target.isVisible()");
    expect(ask).toContain("await dialog.showMessageBox(options)");
    expect(ask).not.toContain("nativeUpdateAsk()");
  });
});

describe("a job that changes the folder runs with the kernel stopped", () => {
  it("apply, undo, build and retry-setup go through withKernelStopped; status and check do not", () => {
    for (const [handler, label] of [
      ['ipcMain.handle("root-update:apply"', 'withKernelStopped("folder update"'],
      ['ipcMain.handle("root-update:build"', 'withKernelStopped("build"'],
      ['ipcMain.handle("root-update:undo"', 'withKernelStopped("undo"'],
      ['ipcMain.handle("root-update:retry-setup"', 'withKernelStopped("setup"'],
    ] as const) {
      expect(sliceFrom(MAIN, handler, 4200), handler).toContain(label);
    }
    expect(sliceFrom(MAIN, 'ipcMain.handle("root-update:check"', 900)).not.toContain(
      "withKernelStopped",
    );
  });

  it("a kernel that does not stop changes nothing, the kernel comes back after the last job, and never during a quit", () => {
    const fn = sliceFrom(MAIN, "async function withKernelStopped(", 700);
    expect(fn).toContain("if (rootUpdater.running()) return work();");
    expect(fn).toContain(
      "if (!(await stopKernel())) return { ok: false, error: KERNEL_NOT_STOPPED };",
    );
    expect(fn).toContain("finally");
    expect(fn).toContain("rootKernelHolds === 0");
    expect(fn).toContain("!app.__fridayQuitting");
    expect(fn).toContain("resumeKernel(");
    // stopKernel comes before the job starts.
    expect(fn.indexOf("stopKernel()")).toBeLessThan(fn.indexOf("await work()"));
  });
});

describe("the next step after a failed build", () => {
  const failed: RootResult = {
    code: 1,
    built: false,
    buildCode: 1,
    phase: "sources-updated-build-failed",
  };

  it("names Build the EXE where the in-app build works", () => {
    expect(describeRootResult(failed, false)).toContain("then press Build the EXE.");
    expect(
      describeRootResult({ code: 1, upToDate: true, built: false, buildCode: 2 }, false),
    ).toContain("then press Build the EXE.");
  });

  it("names the CMD build when FRIDAY runs from what the build replaces", () => {
    const inside = describeRootResult({ ...failed, runningInside: true }, false);
    expect(inside).toContain("close FRIDAY and build from CMD: scripts\\build-windows.cmd.");
    expect(inside).not.toContain("press Build the EXE");
    expect(inside).toContain("your data is unchanged");
  });
});
