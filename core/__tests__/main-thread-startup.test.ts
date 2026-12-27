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
      'ipcMain.handle("library:ingest", (_e, payload) => fridayLibrary.ingestAsync(payload || {}));',
    );
    expect(read("electron/library.cjs")).toContain(
      "input.extract = await extractAsync({ filename: name, bytes });",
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

describe("long start-path work is cut into slices that give the loop back", () => {
  type Slicer = { yields: number; check: () => Promise<void> | null };
  const slice = require_("../../electron/slice.cjs") as {
    DEFAULT_BUDGET_MS: number;
    createSlicer: (o?: Record<string, unknown>) => Slicer;
    drain: <T>(steps: Generator<unknown, T>) => T;
    runSliced: <T>(steps: Generator<unknown, T>, o?: { slicer?: Slicer }) => Promise<T>;
    sliceEach: <T>(items: T[], fn: (item: T) => void, o?: { slicer?: Slicer }) => Promise<void>;
  };

  /** A clock that moves only when the test says so, and a yield that records how much ran since the last one. */
  function fakeSlicer(budgetMs = 8) {
    const clock = { ms: 0 };
    const chunks: number[] = [];
    let since = 0;
    const slicer = slice.createSlicer({
      budgetMs,
      now: () => clock.ms,
      yieldFn: async () => {
        chunks.push(clock.ms - since);
        since = clock.ms;
      },
    });
    return { slicer, clock, chunks, rest: () => clock.ms - since };
  }

  it("the default budget is a fraction of a frame, and a drained generator gives the same answer in place", () => {
    expect(slice.DEFAULT_BUDGET_MS).toBeLessThanOrEqual(16);
    function* steps() {
      let sum = 0;
      for (let i = 1; i <= 5; i += 1) {
        sum += i;
        yield;
      }
      return sum;
    }
    expect(slice.drain(steps())).toBe(15);
  });

  it("runSliced hands the loop back whenever a slice has used its budget, and no slice outruns it by more than one step", async () => {
    const { slicer, clock, chunks, rest } = fakeSlicer(8);
    function* steps() {
      for (let i = 0; i < 100; i += 1) {
        clock.ms += 3;
        yield;
      }
      return "done";
    }
    await expect(slice.runSliced(steps(), { slicer })).resolves.toBe("done");
    expect(slicer.yields).toBeGreaterThan(20);
    expect(Math.max(...chunks, rest())).toBeLessThanOrEqual(8 + 3);
  });

  it("sliceEach visits every item in order and yields on the budget; an error rejects", async () => {
    const { slicer, clock, chunks } = fakeSlicer(8);
    const seen: number[] = [];
    await slice.sliceEach(
      Array.from({ length: 40 }, (_, i) => i),
      (n) => {
        clock.ms += 2;
        seen.push(n);
      },
      { slicer },
    );
    expect(seen).toEqual(Array.from({ length: 40 }, (_, i) => i));
    expect(chunks.length).toBeGreaterThanOrEqual(8);
    await expect(
      slice.sliceEach([1], () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });

  describe("the capability listing", () => {
    type Listing = {
      items: { id: string; status: string; manifestHash: string | null }[];
      counts: Record<string, { total: number; enabled: number }>;
    };
    const caps = require_("../../electron/capabilities.cjs") as {
      list: (r: Record<string, unknown>) => Listing;
      listAsync: (r: Record<string, unknown>, o?: { slicer?: Slicer }) => Promise<Listing>;
      resetIndex: () => void;
      indexStats: () => { scans: number };
      scanRoot: (root: string, origin: string) => unknown[];
    };

    function fixture(items: number) {
      const base = temp();
      const appRoot = path.join(base, "app");
      const workspaceRoot = path.join(base, "workspace");
      for (let i = 0; i < items; i += 1) {
        for (const [root, tree] of [
          [appRoot, "agents"],
          [workspaceRoot, "skills"],
        ] as const) {
          const dir = path.join(root, tree, "core", `item-${String(i).padStart(3, "0")}`);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(
            path.join(dir, "manifest.json"),
            JSON.stringify({ name: `item ${i}`, version: "1.0.0" }),
          );
        }
      }
      return { appRoot, workspaceRoot };
    }
    const strip = (listing: Listing) => ({ items: listing.items, counts: listing.counts });

    it("listAsync answers exactly what list answers, and fills the index so the next list is a hit", async () => {
      const roots = fixture(30);
      caps.resetIndex();
      const sync = strip(caps.list(roots));
      caps.resetIndex();
      const sliced = await caps.listAsync(roots);
      expect(strip(sliced)).toEqual(sync);
      expect(sync.items).toHaveLength(60);
      const scans = caps.indexStats().scans;
      expect(strip(caps.list(roots))).toEqual(sync);
      expect(caps.indexStats().scans).toBe(scans);
    });

    it("reads no more than a budget's worth of manifests between two turns of the loop", async () => {
      const roots = fixture(150);
      caps.resetIndex();
      // One tick per manifest read or existence check: the work the scan does per item. (The stat-only
      // fingerprint of the trees is not counted here.)
      const clock = { ticks: 0 };
      const chunks: number[] = [];
      let since = 0;
      for (const name of ["readFileSync", "existsSync"] as const) {
        const real = fs[name] as (...args: unknown[]) => unknown;
        vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
          clock.ticks += 1;
          return real(...args);
        }) as never);
      }
      const slicer = slice.createSlicer({
        budgetMs: 8,
        now: () => clock.ticks,
        yieldFn: async () => {
          chunks.push(clock.ticks - since);
          since = clock.ticks;
        },
      });
      const sliced = await caps.listAsync(roots, { slicer });
      chunks.push(clock.ticks - since);
      vi.restoreAllMocks();
      expect(sliced.items).toHaveLength(300);
      expect(slicer.yields).toBeGreaterThan(40);
      // A step is one folder: its manifest read plus a handful of existence checks.
      expect(Math.max(...chunks)).toBeLessThanOrEqual(8 + 12);
    });

    it("calls for the same roots made while one is running share it, and a later call is a fresh listing", async () => {
      const roots = fixture(5);
      caps.resetIndex();
      const [a, b] = await Promise.all([caps.listAsync(roots), caps.listAsync(roots)]);
      expect(strip(a)).toEqual(strip(b));
      expect(a).not.toBe(b);
      expect(a.items).toBe(b.items);
      fs.mkdirSync(path.join(roots.workspaceRoot, "skills", "core", "late"), { recursive: true });
      fs.writeFileSync(
        path.join(roots.workspaceRoot, "skills", "core", "late", "manifest.json"),
        JSON.stringify({ name: "late" }),
      );
      expect((await caps.listAsync(roots)).items).toHaveLength(11);
    });

    it("scanRoot, used by the importer, still scans in place", () => {
      const roots = fixture(3);
      expect(caps.scanRoot(roots.workspaceRoot, "workspace")).toHaveLength(3);
    });
  });

  describe("the built-in hashes and the boot sync", () => {
    const builtins = require_("../../electron/builtins-sync.cjs") as {
      itemHash: (target: string) => string;
      itemHashAsync: (target: string, o?: unknown, s?: { slicer?: Slicer }) => Promise<string>;
      shadowHash: (target: string) => string | null;
      shadowHashAsync: (
        target: string,
        o?: unknown,
        s?: { slicer?: Slicer },
      ) => Promise<string | null>;
      run: (o: Record<string, unknown>) => Record<string, unknown>;
      runAsync: (o: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };

    function folder() {
      const dir = path.join(temp(), "item");
      fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
      fs.writeFileSync(path.join(dir, "manifest.json"), '{"name":"x"}\r\n');
      fs.writeFileSync(path.join(dir, "sub", "a.txt"), "line one\r\nline two\r\n");
      fs.writeFileSync(path.join(dir, "big.bin"), Buffer.alloc(2.5 * 1024 * 1024, 7));
      return dir;
    }

    it("the sliced item hash and shadow hash are the in-place digests, and a 2.5 MB file yields between chunks", async () => {
      const dir = folder();
      let turns = 0;
      const slicer = slice.createSlicer({
        budgetMs: 0,
        yieldFn: async () => {
          turns += 1;
        },
      });
      expect(await builtins.itemHashAsync(dir, undefined, { slicer })).toBe(builtins.itemHash(dir));
      expect(turns).toBeGreaterThan(3);
      expect(await builtins.shadowHashAsync(dir)).toBe(builtins.shadowHash(dir));
    });

    it("runAsync reports exactly what run reports for a switched-off sync and for missing roots", async () => {
      const env = { FRIDAY_BUILTINS_SYNC: "0" };
      const roots = { appRoot: temp(), workspaceRoot: temp() };
      expect(await builtins.runAsync({ ...roots, env })).toEqual(builtins.run({ ...roots, env }));
      expect(await builtins.runAsync({ env: {} })).toEqual(builtins.run({ env: {} }));
    });

    it("runAsync builds the listing in slices before the guarded write, and skips that work on the fast path", async () => {
      const appRoot = temp();
      const workspaceRoot = temp();
      fs.mkdirSync(path.join(appRoot, "agents", "core", "demo"), { recursive: true });
      fs.writeFileSync(
        path.join(appRoot, "agents", "core", "demo", "manifest.json"),
        JSON.stringify({ name: "demo", version: "1.0.0" }),
      );
      const manifest = require_("../../scripts/builtins-manifest.cjs") as {
        write: (root: string, file: string, o: { release: string }) => unknown;
      };
      manifest.write(appRoot, path.join(appRoot, "builtins.json"), { release: "1.0.0.0" });
      const caps = require_("../../electron/capabilities.cjs") as Record<string, unknown>;
      const listAsync = vi.fn(async () => ({ items: [], counts: {} }));
      const first = await builtins.runAsync({
        appRoot,
        workspaceRoot,
        env: {},
        capabilities: { ...caps, listAsync },
      });
      expect(first).toMatchObject({ ok: true, fast: false, release: "1.0.0.0" });
      expect(listAsync).toHaveBeenCalledTimes(1);
      const second = await builtins.runAsync({
        appRoot,
        workspaceRoot,
        env: {},
        capabilities: { ...caps, listAsync },
      });
      expect(second).toMatchObject({ ok: true, fast: true });
      expect(listAsync).toHaveBeenCalledTimes(1);
    });
  });

  describe("the root registry", () => {
    const registry = require_("../../electron/root-registry.cjs") as {
      rebuildRegistry: (root: string, scan: unknown, o?: unknown) => Record<string, unknown>;
      rebuildRegistryAsync: (
        root: string,
        scan: unknown,
        o?: { version?: string; slicer?: Slicer },
      ) => Promise<Record<string, unknown>>;
      ensureRootDescriptors: (root: string, o?: unknown) => { created: string[] };
      ensureRootDescriptorsAsync: (root: string, o?: unknown) => Promise<{ created: string[] }>;
      writeIntegrity: (root: string, folders: string[], o?: unknown) => Record<string, unknown>;
      writeIntegrityAsync: (
        root: string,
        folders: string[],
        o?: unknown,
      ) => Promise<Record<string, unknown>>;
      writeBootRecord: (root: string, record: unknown) => { history: unknown[] };
      writeBootRecordAsync: (root: string, record: unknown) => Promise<{ history: unknown[] }>;
    };
    const volatile = (value: Record<string, unknown>) => {
      const copy = JSON.parse(JSON.stringify(value));
      delete copy.rebuiltAt;
      delete copy.checkedAt;
      for (const c of copy.components || []) delete c.checkedAt;
      return copy;
    };

    function scanOf(root: string, count: number) {
      const items = [];
      for (let i = 0; i < count; i += 1) {
        const dir = path.join(root, "tools", "system", `t${i}`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "tool.json"), JSON.stringify({ entry: "index.cjs" }));
        if (i % 2) fs.writeFileSync(path.join(dir, "index.cjs"), "module.exports = {};\n");
        items.push({
          id: `tools/system/t${i}`,
          tree: "tools",
          segment: "system",
          origin: "workspace",
          name: `t${i}`,
          version: "1.0.0",
          path: dir,
          manifestFile: path.join(dir, "tool.json"),
          entry: "index.cjs",
          risk: "safe",
          enabled: true,
          configured: true,
        });
      }
      return { items };
    }

    it("the sliced registry is the in-place registry, written to the same file, in slices", async () => {
      const root = temp();
      const scan = scanOf(root, 60);
      const inPlace = registry.rebuildRegistry(root, scan, { version: "9.9.9" });
      const fileBefore = fs.readFileSync(path.join(root, "registry.json"), "utf8");
      let turns = 0;
      const slicer = slice.createSlicer({
        budgetMs: 0,
        yieldFn: async () => {
          turns += 1;
        },
      });
      const sliced = await registry.rebuildRegistryAsync(root, scan, { version: "9.9.9", slicer });
      expect(volatile(sliced)).toEqual(volatile(inPlace));
      expect(turns).toBeGreaterThanOrEqual(60);
      const written = JSON.parse(fs.readFileSync(path.join(root, "registry.json"), "utf8"));
      expect(volatile(written)).toEqual(volatile(JSON.parse(fileBefore)));
      expect(sliced["totals"]).toEqual({ components: 60, registered: 30, invalid: 30 });
    });

    it("integrity and the boot record are the same reports without a synchronous read", async () => {
      const root = temp();
      fs.mkdirSync(path.join(root, "config"));
      registry.ensureRootDescriptors(root, { version: "1.0.0" });
      const inPlace = registry.writeIntegrity(root, ["config", "missing-one"], {
        version: "1.0.0",
      });
      fs.rmSync(path.join(root, "integrity.json"));
      const sliced = await registry.writeIntegrityAsync(root, ["config", "missing-one"], {
        version: "1.0.0",
      });
      expect(volatile(sliced)).toEqual(volatile(inPlace));
      expect((sliced["folders"] as { missing: string[] }).missing).toEqual(["missing-one"]);
      expect(sliced["ok"]).toBe(false);
      registry.writeBootRecord(root, { version: "1.0.0", ok: true, ms: 5 });
      const next = await registry.writeBootRecordAsync(root, { version: "1.0.0", ok: false });
      expect(next.history).toHaveLength(2);
      expect(
        JSON.parse(fs.readFileSync(path.join(root, "boot.json"), "utf8")).history,
      ).toHaveLength(2);
    });

    it("the asynchronous descriptors are written once and never overwrite the owner's choices", async () => {
      const root = temp();
      const first = await registry.ensureRootDescriptorsAsync(root, { version: "1.0.0" });
      expect(first.created).toEqual(["root.json", "permissions.json", "CHANGELOG.md"]);
      fs.writeFileSync(path.join(root, "permissions.json"), JSON.stringify({ paidModels: true }));
      expect((await registry.ensureRootDescriptorsAsync(root)).created).toEqual([]);
      expect(JSON.parse(fs.readFileSync(path.join(root, "permissions.json"), "utf8"))).toEqual({
        paidModels: true,
      });
      const other = temp();
      expect(registry.ensureRootDescriptors(other, { version: "1.0.0" }).created).toEqual(
        first.created,
      );
    });
  });
});

describe("the settings cache reads a file once and is never older than the file", () => {
  type Result =
    { ok: true; value: Record<string, unknown> } | { ok: false; reason: string; raw?: string };
  type Cache = {
    read: (file: string) => Result;
    readAsync: (file: string) => Promise<Result>;
    get: (file: string, fallback?: unknown) => Record<string, unknown>;
    invalidate: (file?: string) => void;
    write: (file: string, value: unknown) => void;
    writeAsync: (file: string, value: unknown) => Promise<unknown>;
    stats: () => { hits: number; misses: number; reads: number; size: number };
    dispose: () => void;
  };
  const { createSettingsCache } = require_("../../electron/settings-cache.cjs") as {
    createSettingsCache: (o?: Record<string, unknown>) => Cache;
  };
  const safeWrite = require_("../../electron/safe-write.cjs") as {
    writeJsonSafe: (file: string, value: unknown) => void;
    writeJsonSafeAsync: (file: string, value: unknown) => Promise<unknown>;
  };
  const caches: Cache[] = [];
  const fresh = () => {
    const cache = createSettingsCache();
    caches.push(cache);
    return cache;
  };
  afterEach(() => {
    while (caches.length) caches.pop()!.dispose();
  });
  const settingsFile = () => {
    const file = path.join(temp(), "friday-settings.json");
    fs.writeFileSync(file, JSON.stringify({ workspaceRoot: "C:\\FRIDAY", tray: false }));
    return file;
  };
  const fileReads = (file: string) =>
    vi.spyOn(fs, "readFileSync").mock.calls.filter((call) => call[0] === file).length;

  it("a hundred reads of an untouched file cost one read of its bytes", () => {
    const cache = fresh();
    const file = settingsFile();
    const spy = vi.spyOn(fs, "readFileSync");
    for (let i = 0; i < 100; i += 1)
      expect(cache.get(file)).toEqual({ workspaceRoot: "C:\\FRIDAY", tray: false });
    expect(fileReads(file)).toBe(1);
    expect(spy).toHaveBeenCalled();
    expect(cache.stats()).toMatchObject({ hits: 99, misses: 1, reads: 1 });
  });

  it("is fresh after a save through the safe writer, sync and async, and after cache.write", async () => {
    const cache = fresh();
    const file = settingsFile();
    expect(cache.get(file)["tray"]).toBe(false);
    safeWrite.writeJsonSafe(file, { tray: true });
    expect(cache.get(file)).toEqual({ tray: true });
    await safeWrite.writeJsonSafeAsync(file, { tray: false, again: 1 });
    expect(cache.get(file)).toEqual({ tray: false, again: 1 });
    cache.write(file, { tray: true, third: 3 });
    expect(cache.get(file)).toEqual({ tray: true, third: 3 });
    await cache.writeAsync(file, { fourth: 4 });
    expect(cache.get(file)).toEqual({ fourth: 4 });
  });

  it("is fresh after a file written by another program, even one of the same size, once its time moves", () => {
    const cache = fresh();
    const file = settingsFile();
    fs.utimesSync(file, new Date(2020, 0, 1), new Date(2020, 0, 1));
    expect(cache.get(file)["tray"]).toBe(false);
    const same = fs.readFileSync(file, "utf8").replace("false", "true ");
    expect(same.length).toBe(fs.readFileSync(file, "utf8").length);
    fs.writeFileSync(file, same);
    fs.utimesSync(file, new Date(2021, 5, 5), new Date(2021, 5, 5));
    expect(cache.get(file)["tray"]).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ longer: "a different size" }));
    expect(cache.get(file)).toEqual({ longer: "a different size" });
  });

  it("never caches a missing, unreadable or damaged file, so the repair path runs every time", async () => {
    const cache = fresh();
    const file = settingsFile();
    fs.writeFileSync(file, '{"tray": tru');
    const spy = vi.spyOn(fs, "readFileSync");
    for (let i = 0; i < 3; i += 1) {
      const result = cache.read(file);
      expect(result).toMatchObject({ ok: false, reason: "invalid", raw: '{"tray": tru' });
    }
    expect(spy.mock.calls.filter((c) => c[0] === file)).toHaveLength(3);
    expect(cache.get(file, "fallback")).toBe("fallback");
    expect(cache.read(path.join(temp(), "none.json"))).toMatchObject({
      ok: false,
      reason: "absent",
    });
    expect(await cache.readAsync(file)).toMatchObject({ ok: false, reason: "invalid" });
    fs.writeFileSync(file, '{"tray": true}');
    expect(cache.get(file)).toEqual({ tray: true });
    fs.rmSync(file);
    expect(cache.read(file)).toMatchObject({ ok: false, reason: "absent" });
  });

  it("answers a copy, so a caller that edits the answer cannot change the next one", async () => {
    const cache = fresh();
    const file = settingsFile();
    const first = cache.get(file) as { tray: boolean; nested?: { deep: number } };
    first.tray = true;
    expect(cache.get(file)["tray"]).toBe(false);
    fs.writeFileSync(file, JSON.stringify({ nested: { deep: 1 } }));
    const second = (await cache.readAsync(file)) as unknown as {
      value: { nested: { deep: number } };
    };
    second.value.nested.deep = 99;
    expect((cache.get(file) as { nested: { deep: number } }).nested.deep).toBe(1);
  });

  it("invalidate drops one file or all, and the cache keeps no more than its limit", () => {
    const cache = createSettingsCache({ maxEntries: 3 });
    caches.push(cache);
    const dir = temp();
    const files = [1, 2, 3, 4].map((n) => {
      const file = path.join(dir, `f${n}.json`);
      fs.writeFileSync(file, JSON.stringify({ n }));
      return file;
    });
    for (const file of files) cache.get(file);
    expect(cache.stats().size).toBe(3);
    cache.invalidate(files[3]);
    expect(cache.stats().size).toBe(2);
    cache.invalidate();
    expect(cache.stats().size).toBe(0);
  });

  it("a disposed cache stops listening to saves", () => {
    const cache = createSettingsCache();
    const file = settingsFile();
    cache.get(file);
    cache.dispose();
    expect(cache.stats().size).toBe(0);
    cache.get(file);
    safeWrite.writeJsonSafe(file, { tray: true });
    expect(cache.stats().size).toBe(1);
  });
});

describe("the process list for the QoS opt-out reuses the governor window's metrics", () => {
  it("qosRows never asks app.getAppMetrics() for an answer younger than five seconds", () => {
    const main = read("electron/main.cjs");
    const body = main.slice(
      main.indexOf("function qosRows()"),
      main.indexOf("function applyQosNow()"),
    );
    const ages = [...body.matchAll(/appMetricsCached\(\s*([\d_]+)\s*\)/g)].map((m) =>
      Number(String(m[1]).replace(/_/g, "")),
    );
    expect(ages.length).toBeGreaterThan(0);
    for (const age of ages) expect(age).toBeGreaterThanOrEqual(5000);
    const code = body
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(code).not.toContain("getAppMetrics(");
  });
});

describe("the version checks of the start are not one stop of the window", () => {
  it("looks names up on PATH without a program, and starts one version check in a turn of the loop", async () => {
    const processes = require_("node:child_process") as { execFile: unknown };
    const real = processes.execFile;
    const started: { program: string; turn: number }[] = [];
    let turn = 0;
    let counting = true;
    const count = () => {
      turn += 1;
      if (counting) setImmediate(count);
    };
    setImmediate(count);
    processes.execFile = (
      program: string,
      _args: string[],
      _options: unknown,
      done: (error: null, out: string) => void,
    ) => {
      started.push({ program, turn });
      setTimeout(() => done(null, "1.2.3"), 5);
    };
    const bin = temp();
    const names = ["node", "npm", "git", "cmake", "ffmpeg"];
    const ends = process.platform === "win32" ? ".exe" : "";
    for (const name of names) fs.writeFileSync(path.join(bin, name + ends), "");
    const file = require_.resolve("../../electron/providers.cjs");
    const before = process.env["PATH"];
    process.env["PATH"] = bin;
    delete require_.cache[file];
    try {
      const { detectComponents } = require_(file) as {
        detectComponents: () => Promise<{ id: string; installed: boolean; version: string }[]>;
      };
      const found = await detectComponents();
      for (const name of names)
        expect(found.find((row) => row.id === name)).toMatchObject({
          installed: true,
          version: "1.2.3",
        });
      const programs = started.filter((row) => row.program !== "reg");
      expect(programs.map((row) => row.program).sort()).toEqual([...names].sort());
      expect(new Set(programs.map((row) => row.turn)).size).toBe(names.length);
    } finally {
      counting = false;
      process.env["PATH"] = before;
      processes.execFile = real;
      delete require_.cache[file];
    }
  });
});
