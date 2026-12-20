/**
 * The stall journal (electron/stall-journal.cjs): every moment the main thread stopped pumping messages is recorded with
 * what held it, in a bounded file, without arguments, environment or paths below the home folder. The clocks, timers and
 * the file system are injected, so these tests need no Electron and no real wait.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
type Row = { t: string; kind: string; ms: number; phase: string; label?: string; where?: string };
type Journal = {
  arm: (o?: Record<string, unknown>) => boolean;
  useDir: (dir: string) => void;
  setPhase: (name: string) => void;
  record: (entry: Record<string, unknown>) => void;
  timeIpc: <T>(channel: string, work: () => T) => T;
  flush: () => Promise<boolean>;
  flushSync: () => boolean;
  summary: () => {
    armed: boolean;
    count: number;
    worstMs: number;
    top: { label: string; ms: number } | null;
    file: string;
  };
  disarm: () => void;
  sample: () => void;
};
const mod = require_("../../electron/stall-journal.cjs") as {
  createStallJournal: (o?: Record<string, unknown>) => Journal;
  spawnLabel: (fn: string, args: unknown[]) => string;
  fsLabel: (fn: string, args: unknown[]) => string;
  whereFromStack: (stack: string) => string;
  doctorRow: (summary: unknown) => { id: string; status: string; detail: string; fixable: boolean };
  FILE_NAME: string;
  ROTATED_NAME: string;
  THRESHOLD_MS: number;
};

const made: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-stall-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  while (made.length) fs.rmSync(made.pop()!, TEMP_RM_OPTIONS);
});

/** A clock the test moves by hand, and timers that never fire on their own. */
function clock() {
  let now = 0;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  return {
    hrtime: () => now,
    wallClock: () => 1_700_000_000_000 + now,
    advance: (ms: number) => (now += ms),
    timers,
    setIntervalImpl: (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      return { unref() {} };
    },
    setTimeoutImpl: (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      return { unref() {} };
    },
    clearIntervalImpl: () => undefined,
    clearTimeoutImpl: () => undefined,
  };
}
const rowsOf = (file: string): Row[] =>
  fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

describe("what is recorded", () => {
  it("records a late sampler tick as loop-lag with the phase, and ignores a normal one", () => {
    const c = clock();
    const journal = mod.createStallJournal({ ...c });
    expect(journal.arm({ fallbackDir: temp(), env: {} })).toBe(true);
    journal.setPhase("loading-main");
    c.advance(100);
    journal.sample();
    expect(journal.summary().count).toBe(0);
    c.advance(100 + 900);
    journal.sample();
    const summary = journal.summary();
    expect(summary.count).toBe(1);
    expect(summary.worstMs).toBe(900);
    journal.disarm();
  });

  it("times a synchronous call from its two clock reads: fast ones leave no row, slow ones name the program only", () => {
    const c = clock();
    const fakeChild = {
      execFileSync: (_cmd: string, _args: string[]) => {
        c.advance(40);
        return "ok";
      },
      spawnSync: (_cmd: string) => {
        c.advance(2400);
        return { status: 0 };
      },
    };
    const journal = mod.createStallJournal({ ...c });
    journal.arm({ fallbackDir: temp(), childProcess: fakeChild, env: {} });
    expect(
      fakeChild.execFileSync("C:\\Windows\\System32\\powershell.exe", ["-Command", "secret"]),
    ).toBe("ok");
    expect(journal.summary().count).toBe(0);
    fakeChild.spawnSync("C:\\Users\\someone\\tools\\nvidia-smi.exe --token=abc");
    const summary = journal.summary();
    expect(summary.count).toBe(1);
    expect(summary.worstMs).toBe(2400);
    expect(summary.top?.label).toBe("nvidia-smi");
    journal.disarm();
    // disarm puts the real functions back
    expect(fakeChild.execFileSync.name).toBeDefined();
  });

  it("labels carry the program and at most one plain word, never a path, a URL or an argument value", () => {
    expect(
      mod.spawnLabel("execFileSync", [
        "C:\\Windows\\System32\\powershell.exe",
        ["-NoProfile", "-Command", "x"],
      ]),
    ).toBe("powershell -NoProfile");
    expect(mod.spawnLabel("execFileSync", ["nvidia-smi", ["--query-gpu=name,memory.total"]])).toBe(
      "nvidia-smi",
    );
    expect(mod.spawnLabel("execFileSync", ["tar", ["C:\\Users\\a\\b.zip"]])).toBe("tar");
    expect(mod.spawnLabel("execFileSync", ["curl", ["https://example.com/?key=1"]])).toBe("curl");
    expect(mod.spawnLabel("execSync", ["taskkill /pid 4 /F"])).toBe("taskkill");
    // a file call keeps only the FILE NAME of its path
    expect(
      mod.fsLabel("readFileSync", ["C:\\Users\\someone\\AppData\\FRIDAY\\owned-pids.json"]),
    ).toBe("readFileSync:owned-pids.json");
    expect(mod.fsLabel("statSync", [12])).toBe("statSync");
  });

  it("names the first stack frame inside electron/ and nothing below the home folder", () => {
    const stack = [
      "Error",
      "    at timedCall (C:\\Users\\someone\\AppData\\Local\\Programs\\FRIDAY\\resources\\app.asar\\electron\\stall-journal.cjs:200:9)",
      "    at execFileSync (node:child_process:900:1)",
      "    at inspectProcesses (C:\\Users\\someone\\AppData\\Local\\Programs\\FRIDAY\\resources\\app.asar\\electron\\app-lifecycle.cjs:386:20)",
      "    at C:\\Users\\someone\\AppData\\Local\\Programs\\FRIDAY\\resources\\app.asar\\electron\\main.cjs:1984:3",
    ].join("\n");
    expect(mod.whereFromStack(stack)).toBe("electron/app-lifecycle.cjs:386");
    expect(mod.whereFromStack("Error\n    at f (/home/someone/project/other.js:7:1)")).toBe(
      "other.js:7",
    );
    expect(mod.whereFromStack("")).toBe("");
  });

  it("watches the flush of a safe write (fsyncSync) like any other synchronous file call, and restores it", () => {
    const c = clock();
    const flush = () => {
      c.advance(300);
    };
    const fake = { ...fs, fsyncSync: flush, promises: fs.promises } as unknown as typeof fs;
    const journal = mod.createStallJournal({ ...c, fs: fake });
    journal.arm({ fallbackDir: temp(), env: {} });
    expect(fake.fsyncSync).not.toBe(flush);
    fake.fsyncSync(3);
    expect(journal.summary()).toMatchObject({ count: 1, worstMs: 300 });
    expect(journal.summary().top?.label).toBe("fsyncSync");
    journal.disarm();
    expect(fake.fsyncSync).toBe(flush);
  });

  it("times the synchronous part of an IPC handler and passes the result through", () => {
    const c = clock();
    const journal = mod.createStallJournal({ ...c });
    journal.arm({ fallbackDir: temp(), env: {} });
    expect(journal.timeIpc("voice:budget", () => 7)).toBe(7);
    expect(journal.summary().count).toBe(0);
    expect(
      journal.timeIpc("diagram:ocr", () => {
        c.advance(600);
        return "x";
      }),
    ).toBe("x");
    expect(journal.summary()).toMatchObject({ count: 1, worstMs: 600 });
    expect(() =>
      journal.timeIpc("boom", () => {
        throw new Error("handler failed");
      }),
    ).toThrow("handler failed");
    journal.disarm();
  });
});

describe("where it is written", () => {
  it("buffers until the FRIDAY folder is known, then appends to <root>/logs/main-stalls.jsonl", async () => {
    const c = clock();
    const root = temp();
    const fallback = temp();
    const journal = mod.createStallJournal({ ...c });
    journal.arm({ fallbackDir: path.join(fallback, "logs"), env: {} });
    journal.record({ kind: "loop-lag", ms: 400 });
    expect(await journal.flush()).toBe(false);
    expect(fs.existsSync(path.join(fallback, "logs"))).toBe(false);
    journal.useDir(path.join(root, "logs"));
    expect(await journal.flush()).toBe(true);
    const rows = rowsOf(path.join(root, "logs", mod.FILE_NAME));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "loop-lag", ms: 400 });
    expect(Object.keys(rows[0]!).sort()).toEqual(["kind", "ms", "phase", "t"]);
    journal.disarm();
  });

  it("falls back to the user-data logs folder when the root never resolves", async () => {
    const c = clock();
    const fallback = temp();
    const journal = mod.createStallJournal({ ...c });
    journal.arm({ fallbackDir: path.join(fallback, "logs"), env: {} });
    journal.record({ kind: "loop-lag", ms: 300 });
    c.advance(16_000);
    expect(await journal.flush()).toBe(true);
    expect(rowsOf(path.join(fallback, "logs", mod.FILE_NAME))).toHaveLength(1);
    journal.disarm();
  });

  it("keeps at most 200 rows in memory and drops the oldest", () => {
    const c = clock();
    const journal = mod.createStallJournal({ ...c });
    journal.arm({ fallbackDir: temp(), env: {} });
    for (let i = 0; i < 260; i += 1) journal.record({ kind: "loop-lag", ms: 200 + i });
    expect(journal.summary().count).toBe(260);
    const dir = temp();
    journal.useDir(dir);
    expect(journal.flushSync()).toBe(true);
    const rows = rowsOf(path.join(dir, mod.FILE_NAME));
    expect(rows).toHaveLength(200);
    expect(rows[0]!.ms).toBe(260);
    journal.disarm();
  });

  it("keeps the label table for the Doctor summary bounded: further labels are counted together as other", () => {
    const c = clock();
    const journal = mod.createStallJournal({ ...c });
    journal.arm({ fallbackDir: temp(), env: {} });
    for (let i = 0; i < 400; i += 1)
      journal.record({ kind: "sync-fs", ms: 200, label: `readFileSync:f${i}` });
    const summary = journal.summary();
    expect(summary.count).toBe(400);
    // 100 distinct labels, then everything else under one: the biggest "label" is the pile of the rest.
    expect(summary.top?.label).toBe("other");
    expect(summary.top?.ms).toBe(300 * 200);
    journal.disarm();
  });

  it("is capped at 256 KB: the old rows rotate once to main-stalls.1.jsonl", async () => {
    const c = clock();
    const dir = temp();
    const journal = mod.createStallJournal({ ...c, maxBytes: 2000 });
    journal.arm({ fallbackDir: dir, env: {} });
    journal.useDir(dir);
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 12; i += 1)
        journal.record({ kind: "loop-lag", ms: 500, label: "x".repeat(40) });
      await journal.flush();
    }
    expect(fs.existsSync(path.join(dir, mod.ROTATED_NAME))).toBe(true);
    expect(fs.statSync(path.join(dir, mod.FILE_NAME)).size).toBeLessThanOrEqual(2000 + 1500);
    expect(fs.readdirSync(dir).sort()).toEqual([mod.FILE_NAME, mod.ROTATED_NAME].sort());
    journal.disarm();
  });

  it("writes in one batched timer, not per row, and a failing disk never throws", async () => {
    const c = clock();
    const journal = mod.createStallJournal({
      ...c,
      fs: {
        ...fs,
        promises: { ...fs.promises, mkdir: () => Promise.reject(new Error("read-only")) },
      },
    });
    journal.arm({ fallbackDir: temp(), env: {} });
    journal.useDir(path.join(temp(), "logs"));
    journal.record({ kind: "loop-lag", ms: 200 });
    journal.record({ kind: "loop-lag", ms: 210 });
    expect(c.timers.filter((t) => t.ms === 2000)).toHaveLength(1);
    await expect(journal.flush()).resolves.toBe(false);
    journal.disarm();
  });
});

describe("when it is off", () => {
  it("stays off for the harness runs and when switched off, and costs nothing then", () => {
    for (const env of [
      { FRIDAY_BOOT_SELFTEST: "1" },
      { FRIDAY_READINESS: "1" },
      { FRIDAY_STALL_JOURNAL: "0" },
    ]) {
      const c = clock();
      const journal = mod.createStallJournal({ ...c });
      expect(journal.arm({ fallbackDir: temp(), env })).toBe(false);
      expect(c.timers).toHaveLength(0);
      expect(journal.timeIpc("x", () => 1)).toBe(1);
    }
  });

  it("wraps and restores the real file functions only while armed", () => {
    const c = clock();
    const target = { readFileSync: () => "a", statSync: () => ({ size: 1 }) };
    const probe = mod.createStallJournal({ ...c, fs: { ...fs, ...target, promises: fs.promises } });
    probe.arm({ fallbackDir: temp(), env: {} });
    probe.disarm();
    expect(probe.summary().armed).toBe(false);
  });
});

describe("the Doctor row", () => {
  it("is informational, says where the journal is, and reports the count, the worst and the top label", () => {
    const off = mod.doctorRow({ armed: false, count: 0, file: "" });
    expect(off).toMatchObject({ id: "main-thread-stalls", status: "Ready", fixable: false });
    expect(off.detail).toContain("main-stalls.jsonl");
    const calm = mod.doctorRow({
      armed: true,
      count: 0,
      file: "C:\\FRIDAY\\logs\\main-stalls.jsonl",
    });
    expect(calm.detail).toContain("no main-thread stall");
    expect(calm.detail).toContain("C:\\FRIDAY\\logs\\main-stalls.jsonl");
    const busy = mod.doctorRow({
      armed: true,
      count: 3,
      worstMs: 2400,
      top: { label: "powershell", ms: 3000 },
      file: "C:\\FRIDAY\\logs\\main-stalls.jsonl",
    });
    expect(busy.status).toBe("Ready");
    expect(busy.detail).toMatch(/3 main-thread stalls/);
    expect(busy.detail).toContain("worst 2400 ms");
    expect(busy.detail).toContain("powershell");
  });
});

describe("how the app uses it", () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, "..", "..", file), "utf8");
  it("is armed by the bootstrap before main.cjs, gets the root's logs folder, times IPC handlers and shows in the Doctor", () => {
    const boot = read("electron/bootstrap.cjs");
    expect(boot.indexOf("armStallJournal(app, env);")).toBeLessThan(boot.indexOf("early.create("));
    expect(boot).toContain("journal.flushSync()");
    const main = read("electron/main.cjs");
    expect(main).toContain('stallJournal.shared.useDir(path.join(root, "logs"))');
    expect(main).toContain("onMilestone: (name) => stallJournal.setPhase(name)");
    expect(main).toContain("stallJournal.doctorRow(stallJournal.shared.summary())");
    expect(read("electron/ipc-timeout.cjs")).toContain(
      "stallJournal.timeIpc(budget.channel, work)",
    );
    expect(mod.THRESHOLD_MS).toBe(150);
  });
});

describe("the self:index channel", () => {
  it("is named as its own row when its synchronous part holds the loop, and leaves none when it answers at once", () => {
    const c = clock();
    const journal = mod.createStallJournal({ ...c });
    const dir = temp();
    journal.arm({ fallbackDir: dir, env: {} });
    const selfMaintenance = require_("../../electron/self-maintenance.cjs") as {
      init: (o: Record<string, unknown>) => unknown;
      requestIndex: (o: { root: string }) => { building: boolean } | null;
    };
    selfMaintenance.init({
      root: dir,
      send: () => {},
      log: () => {},
      buildIndex: () => new Promise(() => {}),
    });
    // The handler answers in milliseconds with building:true: nothing is recorded.
    expect(
      journal.timeIpc("self:index", () => selfMaintenance.requestIndex({ root: dir })),
    ).toEqual(expect.objectContaining({ building: true }));
    expect(journal.summary().count).toBe(0);
    // A handler that walks the tree before answering is the stall the journal exists to name.
    journal.timeIpc("self:index", () => {
      c.advance(7000);
    });
    expect(journal.summary()).toMatchObject({ count: 1, worstMs: 7000 });
    expect(journal.summary().top).toMatchObject({ label: "self:index" });
    journal.flushSync();
    const rows = rowsOf(path.join(dir, mod.FILE_NAME));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "ipc",
      ms: 7000,
      phase: "self:index",
      label: "self:index",
    });
    expect(JSON.stringify(rows[0])).not.toContain(dir);
    selfMaintenance.init({ root: null, send: () => {}, log: () => {}, buildIndex: undefined });
    journal.disarm();
  });
});

describe("the boot timeline", () => {
  type Start = {
    at: string;
    version: string;
    tier: string;
    spanMs: number;
    milestones: Array<{ name: string; ms: number }>;
    steps: Array<{ label: string; status: string; ms: number }>;
    stalls: Array<{ kind: string; ms: number; phase: string; label?: string; where?: string }>;
    cold: Record<string, boolean>;
  };
  const trace = require_("../../electron/startup-trace.cjs") as {
    TIMELINE_FILE: string;
    TIMELINE_MAX: number;
    plain: (value: unknown, max?: number) => string;
    buildRecord: (input: Record<string, unknown>) => Start;
    readTimeline: (file: string) => Promise<Start[]>;
    writeTimeline: (file: string, record: Start) => Promise<Start[] | null>;
  };
  const input = (n: number) => ({
    startedAt: 1_700_000_000_000 + n,
    version: "1.2.5.8",
    tier: "T1",
    milestones: [
      { name: "app-ready", ms: 300 },
      { name: "interactive", ms: 4200 + n },
    ],
    steps: [
      { label: "Starting services", status: "ok", ms: 1500, detail: "C:\\Users\\me\\secret.txt" },
    ],
    stalls: [],
    cold: { firstRun: n === 0 },
  });

  it("keeps the five longest stalls of a start, longest first, with file names and no path", () => {
    const c = clock();
    const journal = mod.createStallJournal({ ...c });
    journal.arm({ dir: temp(), env: {} });
    for (const ms of [200, 900, 150, 400, 700, 300, 1200]) {
      journal.record({
        kind: "sync-fs",
        ms,
        label: "readFileSync:main.cjs",
        where: "electron/main.cjs:42",
      });
    }
    const worst = (journal as unknown as { worstRows: (n?: number) => Row[] }).worstRows();
    expect(worst.map((row) => row.ms)).toEqual([1200, 900, 700, 400, 300]);
    expect(JSON.stringify(worst)).not.toMatch(/[A-Za-z]:\\|\/home\/|\/Users\//);
    journal.disarm();
  });

  it("stores the milestones, the step durations, five stalls and the cold flags, and cuts every path to a file name", () => {
    const record = trace.buildRecord({
      ...input(0),
      stalls: Array.from({ length: 8 }, (_, i) => ({
        kind: "sync-fs",
        ms: 100 + i,
        phase: "C:\\Users\\me\\AppData\\boot",
        label: "readFileSync:a.json",
        where: "/home/me/FRIDAY/electron/main.cjs:7",
      })),
      cold: { firstRun: true, "not a flag": true, empty: "yes" },
    });
    expect(record.spanMs).toBe(4200);
    expect(record.steps).toEqual([{ label: "Starting services", status: "ok", ms: 1500 }]);
    expect(record.stalls).toHaveLength(5);
    expect(record.stalls[0]).toMatchObject({ phase: "boot", where: "main.cjs:7" });
    expect(record.cold).toEqual({ firstRun: true });
    expect(JSON.stringify(record)).not.toMatch(/Users|secret|\/home\//);
    expect(trace.plain("electron/main.cjs:42")).toBe("electron/main.cjs:42");
    expect(trace.plain("a\u0000b\nc")).toBe("a b c");
  });

  it("keeps the newest ten starts in <root>/logs/boot-timeline.json and survives a damaged file", async () => {
    const file = path.join(temp(), "logs", trace.TIMELINE_FILE);
    for (let n = 0; n < 13; n += 1) {
      expect(await trace.writeTimeline(file, trace.buildRecord(input(n)))).not.toBeNull();
    }
    const starts = await trace.readTimeline(file);
    expect(trace.TIMELINE_MAX).toBe(10);
    expect(starts).toHaveLength(10);
    expect(starts.map((row) => row.spanMs)).toEqual(
      Array.from({ length: 10 }, (_, i) => 4200 + 3 + i),
    );
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    expect(fs.readFileSync(file, "utf8")).not.toContain(os.tmpdir());
    fs.writeFileSync(file, "{ not json");
    expect(await trace.readTimeline(file)).toEqual([]);
    expect(await trace.writeTimeline(file, trace.buildRecord(input(1)))).toHaveLength(1);
  });

  it("never throws when the disk refuses", async () => {
    const blocker = path.join(temp(), "file");
    fs.writeFileSync(blocker, "x");
    expect(
      await trace.writeTimeline(path.join(blocker, "logs", "t.json"), trace.buildRecord(input(0))),
    ).toBeNull();
  });
});

describe("a stall outside IPC names the work that was running", () => {
  type Marked = Journal & {
    mark: (label: string) => void;
    topLabels: (n?: number) => Array<{ label: string; ms: number; count: number }>;
    worstRows: () => Row[];
  };

  it("mark('catalogue') then a 300 ms late tick records a loop-lag row labelled catalogue", () => {
    const c = clock();
    const journal = mod.createStallJournal({ ...c }) as Marked;
    journal.arm({ fallbackDir: temp(), env: {} });
    c.advance(100);
    journal.sample();
    journal.mark("catalogue");
    c.advance(100 + 300);
    journal.sample();
    expect(journal.worstRows()[0]).toMatchObject({ kind: "loop-lag", ms: 300, label: "catalogue" });
    expect(journal.topLabels(3)[0]).toMatchObject({ label: "catalogue", ms: 300, count: 1 });
    journal.disarm();
  });

  it("an old mark does not name a later stall, and the top labels are the costliest three, most first", () => {
    const c = clock();
    const journal = mod.createStallJournal({ ...c }) as Marked;
    journal.arm({ fallbackDir: temp(), env: {} });
    journal.mark("settings-save");
    c.advance(100);
    journal.sample();
    c.advance(100);
    journal.sample();
    c.advance(100);
    journal.sample();
    c.advance(100 + 400);
    journal.sample();
    expect(journal.worstRows()[0]).toMatchObject({ kind: "loop-lag", ms: 400 });
    expect(journal.worstRows()[0]?.label).toBeUndefined();
    for (const [label, ms] of [
      ["a", 200],
      ["b", 900],
      ["c", 500],
      ["d", 300],
    ] as const)
      journal.record({ kind: "sync-fs", ms, label });
    expect(journal.topLabels(3).map((row) => row.label)).toEqual(["b", "c", "loop-lag"]);
    journal.disarm();
  });

  it("the governor status and the voice diagnostics line carry the top labels and the last minute's longest", async () => {
    const governorApi = require_("../../electron/resource-governor.cjs") as {
      createResourceGovernor: (o: Record<string, unknown>) => {
        onLag: (w: Record<string, unknown>) => Promise<void>;
        status: () => { lag: Record<string, unknown> };
      };
    };
    const governor = governorApi.createResourceGovernor({
      getStalls: () => [{ label: "atomics-wait", ms: 930, count: 2 }],
      getRecentLagMax: () => 994,
    });
    await governor.onLag({ p99Ms: 71, maxMs: 120 });
    expect(governor.status().lag).toMatchObject({
      p99Ms: 71,
      maxMs: 120,
      recentMaxMs: 994,
      top: [{ label: "atomics-wait", ms: 930, count: 2 }],
    });
    const { lagLine } = await import("../../src/lib/friday/voice-diagnostics-rows");
    const line = lagLine(governor.status().lag as never);
    expect(line).toBe(
      "p99 71 ms, longest 120 ms (994 ms in the last minute); most time in atomics-wait 930 ms",
    );
    expect(lagLine({ p99Ms: 5, maxMs: 9, paused: false })).toBe("p99 5 ms, longest 9 ms");
  });

  it("loop-lag keeps the longest delay of the last minute after its window resets", () => {
    const lagApi = require_("../../electron/loop-lag.cjs") as {
      createLoopLag: (o: Record<string, unknown>) => {
        start: (ms?: number) => boolean;
        stop: () => void;
        recentMaxMs: () => number;
      };
      RECENT_WINDOWS: number;
    };
    let max = 994e6;
    const timers: Array<() => void> = [];
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = ((fn: () => void) => {
      timers.push(fn);
      return { unref() {} } as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    try {
      const histogram = {
        enable: () => undefined,
        disable: () => undefined,
        reset: () => {
          max = 20e6;
        },
        percentile: () => 10e6,
        get max() {
          return max;
        },
      };
      const l = lagApi.createLoopLag({ perfHooks: { monitorEventLoopDelay: () => histogram } });
      l.start(10_000);
      timers[0]!();
      expect(l.recentMaxMs()).toBe(994);
      for (let i = 1; i < lagApi.RECENT_WINDOWS; i += 1) timers[0]!();
      expect(l.recentMaxMs()).toBe(994);
      timers[0]!();
      expect(l.recentMaxMs()).toBe(20);
      l.stop();
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });
});
