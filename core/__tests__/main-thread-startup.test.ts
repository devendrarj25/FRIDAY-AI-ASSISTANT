/**
 * Nothing heavy runs on the main thread while the first windows paint. The owner's report: the small loading window was
 * blank and "FRIDAY (Not Responding)", then the whole app turned into a ghost window. Windows declares a window hung
 * when its UI thread (the Node main thread of Electron) does not retrieve messages for about five seconds, so each of the
 * synchronous costs on the start path is replaced here by a bounded or asynchronous one. Fake file systems, fake workers
 * and fake clocks: no Electron, no Windows, no real wait. Unverified on Windows.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";
import { isPowershell } from "./helpers/windows-host";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const made: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-startup-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  while (made.length) fs.rmSync(made.pop()!, TEMP_RM_OPTIONS);
});

describe("the storage report at start is a bounded look, the full count comes later", () => {
  const storage = require_("../../electron/storage-manager.cjs") as {
    PROBE_BUDGET: number;
    hasFile: (dir: string, budget?: number) => boolean;
    prepare: (
      root: string,
      o?: Record<string, unknown>,
    ) => {
      measured: boolean;
      reusable: string[];
      resources: Record<
        string,
        { files: number; bytes: number; exists: boolean; measured?: boolean }
      >;
    };
    measureReport: (report: unknown) => Promise<{
      measured: boolean;
      resources: Record<string, { files: number; bytes: number }>;
    }>;
  };

  function folderWith(files: number) {
    const base = temp();
    const models = path.join(base, "models", "sub");
    fs.mkdirSync(models, { recursive: true });
    for (let i = 0; i < files; i += 1)
      fs.writeFileSync(path.join(models, `f${i}.bin`), "x".repeat(10));
    return base;
  }

  it("prepare with measure:false stats no file of a 3000-file folder, and still finds what is reusable", () => {
    const base = folderWith(3000);
    const stat = vi.spyOn(fs, "statSync");
    const report = storage.prepare(base, { measure: false });
    // One stat per resource folder to see that it exists, never one per file.
    expect(stat.mock.calls.length).toBeLessThan(80);
    expect(report.measured).toBe(false);
    expect(report.reusable).toContain("models");
    expect(report.resources["models"]!.exists).toBe(true);
  });

  it("the default stays the full count, so every existing caller keeps its numbers", () => {
    const base = folderWith(25);
    const report = storage.prepare(base);
    expect(report.measured).toBe(true);
    expect(report.resources["models"]!.files).toBe(25);
    expect(report.resources["models"]!.bytes).toBe(250);
  });

  it("looks at no more than the probe budget, and an empty folder is not reusable", () => {
    const base = temp();
    fs.mkdirSync(path.join(base, "empty", "a", "b"), { recursive: true });
    expect(storage.hasFile(path.join(base, "empty"))).toBe(false);
    const wide = path.join(base, "wide");
    fs.mkdirSync(wide);
    for (let i = 0; i < 600; i += 1) fs.mkdirSync(path.join(wide, `d${i}`));
    fs.writeFileSync(path.join(wide, "z-last.txt"), "x");
    const reads = vi.spyOn(fs, "readdirSync");
    storage.hasFile(wide, 200);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
    expect(storage.PROBE_BUDGET).toBe(200);
  });

  it("measureReport fills the counts without blocking and rewrites storage.json", async () => {
    const base = folderWith(40);
    const report = storage.prepare(base, { measure: false });
    expect(report.resources["models"]!.files).toBe(1);
    const done = await storage.measureReport(report);
    expect(done.measured).toBe(true);
    expect(done.resources["models"]!.files).toBe(40);
    const saved = JSON.parse(fs.readFileSync(path.join(base, "storage.json"), "utf8"));
    expect(saved.measured).toBe(true);
    expect(saved.resources.models.files).toBe(40);
  });

  it("main.cjs asks for the bounded look before the window and schedules the full count as an idle task", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain(
      "storageManager.prepare(root, { version: productVersion(), measure: false })",
    );
    expect(main).toContain('id: "storage-measure"');
    expect(main).toContain("storageManager.measureReport(report)");
  });
});

describe("a relaunch and the stale-process recovery never block the thread", () => {
  const lifecycle = require_("../../electron/app-lifecycle.cjs") as {
    waitForPreviousInstanceAsync: (
      o: Record<string, unknown>,
    ) => Promise<{ waited: boolean; released: boolean }>;
    inspectProcessesAsync: (
      pids: number[],
      o: Record<string, unknown>,
    ) => Promise<Map<number, unknown>>;
    createPidRegistry: (o: Record<string, unknown>) => {
      track: (role: string, child: { pid: number }, command: string) => boolean;
      stopAllAsync: (kill?: (pid: number) => void) => Promise<void>;
      list: () => Array<{ pid: number }>;
      forget: (pid: number) => void;
      settled: () => Promise<void>;
    };
  };

  it("waits for the previous FRIDAY with a timer, up to its budget, and returns at once when it is gone", async () => {
    let alive = true;
    let slept = 0;
    const out = await lifecycle.waitForPreviousInstanceAsync({
      file: "lifecycle.json",
      read: async () => JSON.stringify({ pid: 4242 }),
      alive: () => alive,
      sleep: async () => {
        slept += 1;
        if (slept === 3) alive = false;
      },
    });
    expect(out).toEqual({ waited: true, released: true });
    expect(slept).toBe(3);
    const gone = await lifecycle.waitForPreviousInstanceAsync({
      file: "x",
      read: async () => {
        throw new Error("ENOENT");
      },
    });
    expect(gone).toEqual({ waited: false, released: true });
    let now = 0;
    const stuck = await lifecycle.waitForPreviousInstanceAsync({
      file: "x",
      budgetMs: 1000,
      read: async () => JSON.stringify({ pid: 9 }),
      alive: () => true,
      sleep: async () => {
        now += 400;
      },
      now: () => now,
    });
    expect(stuck).toEqual({ waited: true, released: false });
  });

  it("reads the Windows process table through an asynchronous call, one call for all pids", async () => {
    const calls: unknown[][] = [];
    const table = await lifecycle.inspectProcessesAsync([10, 11], {
      platform: "win32",
      execFileAsync: async (...args: unknown[]) => {
        calls.push(args);
        return "10|python|2026-01-01T00:00:00\n";
      },
    });
    expect(calls).toHaveLength(1);
    expect(isPowershell(calls[0]![0])).toBe(true);
    expect(table.get(10)).toEqual({ image: "python", startTime: "2026-01-01T00:00:00" });
    expect(table.get(11)).toBeNull();
  });

  it("stopAllAsync kills only the process that still has the recorded identity, without a synchronous read", async () => {
    const killed: number[] = [];
    const file = path.join(temp(), "owned.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        pids: [
          {
            role: "kernel",
            command: "python kernel.py",
            pid: 501,
            image: "python",
            startTime: "t1",
          },
          { role: "stt", command: "python stt.py", pid: 502, image: "python", startTime: "t2" },
        ],
      }),
    );
    const registry = lifecycle.createPidRegistry({
      file,
      inspectProcessesAsync: async () =>
        new Map([
          [501, { image: "python", startTime: "t1" }],
          [502, { image: "chrome", startTime: "other" }],
        ]),
      inspectProcesses: () => {
        throw new Error("the synchronous reader must not be used");
      },
    });
    await registry.stopAllAsync((pid) => killed.push(pid));
    expect(killed).toEqual([501]);
    expect(registry.list()).toHaveLength(0);
  });

  it("track() coalesces its two writes into one asynchronous write, and a synchronous save wins over it", async () => {
    const file = path.join(temp(), "owned.json");
    const registry = lifecycle.createPidRegistry({
      file,
      inspectProcess: () => ({ image: "python", startTime: "t" }),
    });
    registry.track("kernel", { pid: process.pid }, "python kernel.py");
    // Not on disk yet (written ~250 ms later, off the loop), then on disk once.
    expect(fs.existsSync(file)).toBe(false);
    await vi.waitFor(
      () => {
        const pids = JSON.parse(fs.readFileSync(file, "utf8")).pids;
        expect(pids).toHaveLength(1);
        expect(pids[0].image).toBe("python");
      },
      { timeout: 10_000, interval: 25 },
    );
    await registry.settled();
  });

  it("a synchronous save is not overwritten by an older asynchronous write still in flight", async () => {
    const file = path.join(temp(), "owned.json");
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let writing!: () => void;
    const started = new Promise<void>((resolve) => {
      writing = resolve;
    });
    const real = fs.promises;
    const fsImpl = {
      ...fs,
      promises: {
        ...real,
        mkdir: real.mkdir,
        rename: real.rename,
        unlink: real.unlink,
        writeFile: async (target: string, text: string) => {
          writing();
          await held;
          await real.writeFile(target, text);
        },
      },
    };
    const registry = lifecycle.createPidRegistry({
      file,
      fsImpl,
      inspectProcess: () => ({ image: "python", startTime: "t" }),
    });
    registry.track("kernel", { pid: process.pid }, "python kernel.py");
    registry.track("stt", { pid: process.pid + 1 }, "python stt.py");
    await started; // the older asynchronous write (two rows) is now held open
    registry.forget(process.pid + 1); // the synchronous save: one row
    release();
    await vi.waitFor(
      () => {
        const dir = fs.readdirSync(path.dirname(file));
        expect(dir.filter((name) => name.endsWith(".tmp"))).toEqual([]);
      },
      { timeout: 10_000, interval: 25 },
    );
    const pids = JSON.parse(fs.readFileSync(file, "utf8")).pids;
    expect(pids).toHaveLength(1);
    expect(pids[0].pid).toBe(process.pid);
    await registry.settled();
  });
});

describe("long reads and OCR run in worker threads, with the same answers", () => {
  type FakeWorker = {
    once: (event: string, fn: (value?: unknown) => void) => void;
    terminate: () => void;
  };
  const fakeWorkerClass = (script: (emit: (event: string, value?: unknown) => void) => void) =>
    class {
      handlers: Record<string, (value?: unknown) => void> = {};
      constructor() {
        queueMicrotask(() => script((event, value) => this.handlers[event]?.(value)));
      }
      once(event: string, fn: (value?: unknown) => void) {
        this.handlers[event] = fn;
      }
      terminate() {}
    } as unknown as new (file: string, options: unknown) => FakeWorker;

  const documents = require_("../../electron/document-extract.cjs") as {
    extractAsync: (
      payload: Record<string, unknown>,
      o?: Record<string, unknown>,
    ) => Promise<{ kind: string; text: string; error?: string }>;
  };

  it("a PDF is read in a worker and its answer is passed through", async () => {
    const out = await documents.extractAsync(
      { filename: "tender.pdf", bytes: Buffer.from("%PDF") },
      {
        WorkerClass: fakeWorkerClass((emit) =>
          emit("message", { kind: "pdf", text: "scope of work" }),
        ),
      },
    );
    expect(out).toEqual({ kind: "pdf", text: "scope of work" });
  });

  it("a worker that fails is an honest refusal, never a hang or a throw", async () => {
    const out = await documents.extractAsync(
      { filename: "scan.pdf", bytes: Buffer.from("%PDF") },
      { WorkerClass: fakeWorkerClass((emit) => emit("error", new Error("worker blew up"))) },
    );
    expect(out.kind).toBe("pdf");
    expect(out.text).toBe("");
    expect(out.error).toMatch(/will not invent/i);
    const timeout = await documents.extractAsync(
      { filename: "scan.pdf", bytes: Buffer.from("%PDF") },
      { WorkerClass: fakeWorkerClass(() => undefined), limitMs: 20 },
    );
    expect(timeout.error).toMatch(/timed out/);
  });

  it("everything that is not a PDF is cheap and runs in place with no worker", async () => {
    const never = fakeWorkerClass(() => {
      throw new Error("no worker for a text file");
    });
    const out = await documents.extractAsync(
      { filename: "notes.txt", bytes: Buffer.from("hello") },
      { WorkerClass: never },
    );
    expect(out).toMatchObject({ kind: "text", text: "hello" });
  });

  it("the IPC handlers, the library and the skills read documents through extractAsync", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("return documents.extractAsync(payload || {});");
    expect(main).toContain(
      'input.extract = await require("./document-extract.cjs").extractAsync({',
    );
    expect(read("electron/skills.cjs")).toContain(
      "return documents.extractAsync({ filename, text, bytes });",
    );
  });

  const connectivity = require_("../../electron/connectivity.cjs") as {
    connectivityAsync: (
      root: string,
      o?: Record<string, unknown>,
    ) => Promise<{ at: string; ok: boolean; marker?: string }>;
    invalidate: () => void;
  };

  it("the connectivity graph is built in a worker, shared by callers that arrive meanwhile, and written with promises", async () => {
    connectivity.invalidate();
    const base = temp();
    let workers = 0;
    const WorkerClass = fakeWorkerClass((emit) => {
      workers += 1;
      setTimeout(
        () =>
          emit("message", {
            at: "now",
            ok: true,
            root: base.replace(/\\/g, "/"),
            marker: "from-worker",
          }),
        5,
      );
    });
    const [first, second] = await Promise.all([
      connectivity.connectivityAsync(base, { refresh: true, WorkerClass }),
      connectivity.connectivityAsync(base, { refresh: true, WorkerClass }),
    ]);
    expect(workers).toBe(1);
    expect(first).toBe(second);
    expect(first.marker).toBe("from-worker");
    expect(
      JSON.parse(fs.readFileSync(path.join(base, "database", "connectivity-graph.json"), "utf8"))
        .marker,
    ).toBe("from-worker");
    connectivity.invalidate();
  });

  it("a connectivity worker that cannot start falls back to the in-place scan, so the answer is always a graph", async () => {
    connectivity.invalidate();
    const base = temp();
    const WorkerClass = fakeWorkerClass((emit) => emit("error", new Error("no worker")));
    const graph = await connectivity.connectivityAsync(base, { refresh: true, WorkerClass });
    expect(typeof graph.ok).toBe("boolean");
    connectivity.invalidate();
  });

  it("the watcher refresh and both handlers use the asynchronous graph", () => {
    const main = read("electron/main.cjs");
    expect(main).not.toMatch(/connectivityGraph\.connectivity\(/);
    expect(
      main.match(
        /connectivityGraph\s*\.connectivityAsync\(|connectivityGraph\.connectivityAsync\(/g,
      )?.length,
    ).toBeGreaterThanOrEqual(3);
  });
});

describe("a laptop with a sleeping graphics chip never blocks the loop on nvidia-smi", () => {
  const weights = require_("../../electron/voice-weights.cjs") as {
    refreshNvidiaSmi: (o?: Record<string, unknown>) => Promise<string>;
    cachedNvidiaSmi: () => string;
    resetNvidiaSmiCache: () => void;
  };

  it("reads it once through an asynchronous call, remembers it for a minute, and the cached reader never spawns", async () => {
    weights.resetNvidiaSmiCache();
    expect(() => weights.cachedNvidiaSmi()).toThrow();
    let spawned = 0;
    let now = 1000;
    const run = (
      _cmd: string,
      _args: string[],
      _o: unknown,
      done: (e: Error | null, out: string) => void,
    ) => {
      spawned += 1;
      done(null, "NVIDIA GeForce RTX 4060 Laptop GPU, 8188\n");
    };
    await weights.refreshNvidiaSmi({ run, now: () => now });
    await weights.refreshNvidiaSmi({ run, now: () => now + 30_000 });
    expect(spawned).toBe(1);
    expect(weights.cachedNvidiaSmi()).toContain("RTX 4060");
    now += 61_000;
    await weights.refreshNvidiaSmi({ run, now: () => now });
    expect(spawned).toBe(2);
    weights.resetNvidiaSmiCache();
  });

  it("a PC without the driver is an answer too: no throw, and the cached reader says so", async () => {
    weights.resetNvidiaSmiCache();
    const run = (
      _c: string,
      _a: string[],
      _o: unknown,
      done: (e: Error | null, out: string) => void,
    ) => done(Object.assign(new Error("not found"), { code: "ENOENT" }), "");
    await expect(weights.refreshNvidiaSmi({ run })).resolves.toBe("");
    expect(() => weights.cachedNvidiaSmi()).toThrow();
    weights.resetNvidiaSmiCache();
  });
});

describe("the per-app graphics preference is offered, never applied by itself", () => {
  const gpu = require_("../../electron/gpu-preference.cjs") as {
    inspect: (o: Record<string, unknown>) => Promise<{ state: string; value?: string }>;
    doctorRow: (
      found: unknown,
      gpu?: { adapters?: number; discrete?: boolean },
    ) => null | { status: string; fixable: boolean; fix?: string; detail: string };
  };
  const exe = "C:\\Program Files\\FRIDAY\\FRIDAY.exe";
  const reg = (existing: string) => {
    const calls: string[][] = [];
    return {
      calls,
      execFile: (
        _cmd: string,
        args: string[],
        _o: unknown,
        done: (e: Error | null, out: string) => void,
      ) => {
        calls.push(args);
        done(existing ? null : Object.assign(new Error("none"), { code: 1 }), existing);
      },
    };
  };

  it("inspect only queries, and reports what Windows has", async () => {
    const none = reg("");
    expect(await gpu.inspect({ exe, execFile: none.execFile, platform: "win32", env: {} })).toEqual(
      { state: "not-set" },
    );
    expect(none.calls.every((c) => c[0] === "query")).toBe(true);
    const set = reg(`    ${exe}    REG_SZ    GpuPreference=1;\r\n`);
    expect(await gpu.inspect({ exe, execFile: set.execFile, platform: "win32", env: {} })).toEqual({
      state: "set",
      value: "1",
    });
    expect(
      (await gpu.inspect({ exe, execFile: none.execFile, platform: "linux", env: {} })).state,
    ).toBe("na");
  });

  it("the Doctor offers the fix only for Power saving on a discrete-compute PC, and says what it does", () => {
    // Not set and Let Windows decide are fine on any PC: Windows picks the card, so the row is Ready.
    expect(gpu.doctorRow({ state: "not-set" }, { adapters: 2, discrete: true })).toMatchObject({
      status: "Ready",
      fixable: false,
    });
    expect(
      gpu.doctorRow({ state: "set", value: "0" }, { adapters: 2, discrete: true }),
    ).toMatchObject({
      status: "Ready",
      fixable: false,
    });
    const fixable = gpu.doctorRow({ state: "set", value: "1" }, { adapters: 2, discrete: true })!;
    expect(fixable).toMatchObject({ status: "Warning", fixable: true });
    expect(fixable.fix).toContain("Use the fast graphics card for FRIDAY");
    expect(gpu.doctorRow({ state: "not-set" }, { adapters: 1 })).toMatchObject({
      status: "Ready",
      fixable: false,
    });
    expect(
      gpu.doctorRow({ state: "set", value: "2" }, { adapters: 2, discrete: true }),
    ).toMatchObject({
      status: "Ready",
      fixable: false,
    });
    expect(gpu.doctorRow({ state: "na" }, { adapters: 2 })).toBeNull();
  });

  it("no start-up task writes the registry any more", () => {
    const main = read("electron/main.cjs");
    expect(main).not.toMatch(/id: "gpu-preference",\s*phase/);
    expect(main).toContain('String(id) === "gpu-preference"');
  });
});
