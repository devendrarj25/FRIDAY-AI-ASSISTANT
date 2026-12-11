import { beforeEach, afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const telemetry = require("../../electron/telemetry.cjs") as {
  init: (send: (channel: string, payload: unknown) => void) => void;
  recordLog: (level: string, source: string, message: string) => { id: string; level: string };
  recordIpc: (entry: { channel: string; ok: boolean; ms: number }) => {
    id?: string;
    channel: string;
  };
  snapshot: () => {
    logs: Array<{ message: string }>;
    ipc: Array<{ channel: string }>;
    file?: string | null;
  };
  watch: (delta: number) => number;
  flush: () => void;
  sizeOf: (value: unknown) => number;
  createLogWriter: (deps: Record<string, unknown>) => {
    push: (file: string, line: string) => void;
    flush: () => Promise<void>;
    flushSync: () => void;
    queued: number;
  };
  hydrateFromText: (text: string) => number;
  hydrate: () => { ok: boolean; loaded: number };
  clearLogs: () => { ok: boolean };
  parseLogLine: (line: string) => { level: string; source: string; message: string } | null;
  formatLogLine: (entry: { at: number; level: string; source: string; message: string }) => string;
  listFiles: () => { ok: boolean; files: Array<{ rel: string }>; error?: string };
  readLogFile: (rel: string) => { ok: boolean; error?: string };
  ipc: { clear: () => void };
  LIMIT: number;
};
const paths = require("../../electron/friday-paths.cjs") as {
  setRoot: (root: string | null) => void;
  root: () => string | null;
};

describe("telemetry log ring", () => {
  const previous = paths.root();

  beforeEach(() => {
    paths.setRoot(null);
    telemetry.clearLogs();
    telemetry.ipc.clear();
    telemetry.init(() => {});
  });

  afterEach(() => {
    telemetry.clearLogs();
    telemetry.init(() => {});
    paths.setRoot(previous);
  });

  it("parses modern and legacy main.log lines", () => {
    const modern = telemetry.parseLogLine("[2026-09-08T12:00:00.000Z] [error] kernel boom");
    expect(modern).toMatchObject({ level: "error", source: "kernel", message: "boom" });
    const legacy = telemetry.parseLogLine("[2026-09-08T12:00:00.000Z] boot ok");
    expect(legacy).toMatchObject({ source: "main", message: "boot ok" });
  });

  it("hydrates the ring from disk text and caps it", () => {
    telemetry.clearLogs();
    const lines = Array.from({ length: 320 }, (_, i) =>
      telemetry.formatLogLine({
        at: Date.parse("2026-09-08T12:00:00.000Z") + i,
        level: "info",
        source: "main",
        message: `line-${i}`,
      }),
    );
    const loaded = telemetry.hydrateFromText(lines.join("\n"));
    expect(loaded).toBe(telemetry.LIMIT);
    expect(telemetry.snapshot().logs.at(-1)?.message).toBe("line-319");
  });

  it("emits live entries into the same ring snapshot", () => {
    telemetry.clearLogs();
    const emitted: unknown[] = [];
    telemetry.init?.((channel: string, payload: unknown) => {
      if (channel === "telemetry:log-batch") emitted.push(payload);
    });
    telemetry.watch(1);
    const entry = telemetry.recordLog("warn", "plugin", "loaded");
    expect(entry.level).toBe("warn");
    expect(telemetry.snapshot().logs.map((row) => row.message)).toContain("loaded");
    telemetry.flush();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toHaveLength(1);
  });

  it("emits IPC rows into the same live ring", () => {
    const emitted: unknown[] = [];
    telemetry.init((channel: string, payload: unknown) => {
      if (channel === "telemetry:ipc-batch") emitted.push(payload);
    });
    telemetry.watch(1);
    const row = telemetry.recordIpc({ channel: "telemetry:snapshot", ok: true, ms: 2 });
    expect(row.id).toMatch(/^ipc-/);
    telemetry.flush();
    expect(emitted).toHaveLength(1);
    expect(telemetry.snapshot().ipc.map((item) => item.channel)).toContain("telemetry:snapshot");
  });

  it("hydrates from disk, lists files, and clearLogs leaves the file", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-logs-"));
    paths.setRoot(root);
    const dir = path.join(root, "logs");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "main.log");
    fs.writeFileSync(
      file,
      [
        "[2026-09-08T12:00:00.000Z] boot ok",
        "[2026-09-08T12:00:01.000Z] [error] kernel boom",
        "",
      ].join("\n"),
      "utf8",
    );
    const loaded = telemetry.hydrate();
    expect(loaded.ok).toBe(true);
    expect(loaded.loaded).toBe(2);
    expect(telemetry.snapshot().logs.map((row) => row.message)).toEqual(["boot ok", "boom"]);
    expect(telemetry.listFiles().files.some((item) => item.rel === "main.log")).toBe(true);
    expect(telemetry.readLogFile("main.log").ok).toBe(true);
    expect(telemetry.clearLogs().ok).toBe(true);
    expect(telemetry.snapshot().logs).toHaveLength(0);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toMatch(/boot ok/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("refuses a path that leaves the logs folder", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-logs-"));
    paths.setRoot(root);
    fs.mkdirSync(path.join(root, "logs"), { recursive: true });
    expect(telemetry.readLogFile("../config/secrets.json").ok).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("telemetry stays off the UI thread", () => {
  it("sends nothing to the page while nobody watches, and one batch per flush while someone does", () => {
    const sent: Array<[string, unknown]> = [];
    telemetry.init((channel: string, payload: unknown) => sent.push([channel, payload]));
    telemetry.recordLog("info", "main", "unseen");
    telemetry.recordIpc({ channel: "x", ok: true, ms: 1 });
    telemetry.flush();
    expect(sent).toHaveLength(0);
    expect(telemetry.snapshot().logs.map((row) => row.message)).toContain("unseen");
    telemetry.watch(1);
    for (let i = 0; i < 5; i += 1) telemetry.recordLog("info", "main", `seen-${i}`);
    telemetry.flush();
    expect(sent).toHaveLength(1);
    expect((sent[0]?.[1] as unknown[]).length).toBe(5);
    telemetry.watch(-1);
    telemetry.recordLog("info", "main", "after");
    telemetry.flush();
    expect(sent).toHaveLength(1);
  });

  it("counts a reply without serialising it", () => {
    expect(telemetry.sizeOf("abcd")).toBe(4);
    expect(telemetry.sizeOf(Buffer.alloc(10))).toBe(10);
    expect(telemetry.sizeOf(undefined)).toBe(0);
    const huge = {
      rows: Array.from({ length: 50_000 }, (_, i) => ({ id: i, name: "x".repeat(50) })),
    };
    const stringify = JSON.stringify;
    let calls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      calls += 1;
      return stringify(...args);
    }) as typeof JSON.stringify;
    try {
      expect(telemetry.sizeOf(huge)).toBeGreaterThan(0);
    } finally {
      JSON.stringify = stringify;
    }
    expect(calls).toBe(0);
  });

  it("buffers log lines into one async append, keeps order, and flushes at once when quitting", async () => {
    const appended: string[] = [];
    const syncAppended: string[] = [];
    const timers: Array<() => void> = [];
    const fake = {
      promises: {
        mkdir: async () => undefined,
        appendFile: async (_f: string, text: string) => void appended.push(text),
      },
      mkdirSync: () => undefined,
      appendFileSync: (_f: string, text: string) => void syncAppended.push(text),
    };
    const writer = telemetry.createLogWriter({
      fs: fake,
      setTimer: (fn: () => void) => (timers.push(fn), timers.length),
      clearTimer: () => undefined,
    });
    writer.push("/l/main.log", "one\n");
    writer.push("/l/main.log", "two\n");
    writer.push("/l/main.log", "three\n");
    expect(appended).toHaveLength(0);
    expect(timers).toHaveLength(1);
    await writer.flush();
    expect(appended).toEqual(["one\ntwo\nthree\n"]);
    writer.push("/l/main.log", "four\n");
    writer.flushSync();
    expect(syncAppended).toEqual(["four\n"]);
    expect(writer.queued).toBe(0);
  });

  it("never touches the disk with a sync append per line in the log path", () => {
    const text = fs.readFileSync(
      path.join(__dirname, "..", "..", "electron", "telemetry.cjs"),
      "utf8",
    );
    const persistBody = text.slice(
      text.indexOf("function persist("),
      text.indexOf("function sendToRenderer"),
    );
    expect(persistBody).not.toMatch(/appendFileSync|mkdirSync/);
  });
});

describe("the Logs page feed is counted per page and survives a reload", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "..", "electron", "main.cjs"), "utf8");
  const start = source.indexOf("  // sender id -> how many listeners that page has");
  const end = source.indexOf("// One canonical live prober for FRIDAY's own services");
  const block = source.slice(start, end).replace(/\n}\n$/, "\n");

  function harness() {
    let handler: (e: unknown, delta: number) => unknown = () => undefined;
    const counts = { watch: 0 };
    const telemetryFake = {
      watch: (delta: number) => {
        counts.watch = Math.max(0, counts.watch + (delta < 0 ? -1 : 1));
      },
    };
    new Function("ipcMain", "telemetry", block)(
      {
        on: (_channel: string, fn: typeof handler) => {
          handler = fn;
        },
      },
      telemetryFake,
    );
    const page = (id: number) => {
      const listeners: Record<string, (...args: unknown[]) => void> = {};
      const sender = {
        id,
        once: (name: string, fn: () => void) => (listeners[name] = fn),
        on: (name: string, fn: (...args: unknown[]) => void) => (listeners[name] = fn),
      };
      return {
        send: (delta: number) => handler({ sender }, delta),
        fire: (name: string, ...args: unknown[]) => listeners[name]?.(...args),
      };
    };
    return { counts, page };
  }

  it("a page with two listeners counts once, and the last one leaving stops the feed", () => {
    const { counts, page } = harness();
    const a = page(1);
    a.send(1);
    a.send(1);
    expect(counts.watch).toBe(1);
    a.send(-1);
    expect(counts.watch).toBe(1);
    a.send(-1);
    expect(counts.watch).toBe(0);
    a.send(-1);
    expect(counts.watch).toBe(0);
  });

  it("closing one page does not stop the feed another page still listens to", () => {
    const { counts, page } = harness();
    const a = page(1);
    const b = page(2);
    a.send(1);
    a.send(1);
    b.send(1);
    expect(counts.watch).toBe(2);
    a.fire("destroyed");
    expect(counts.watch).toBe(1);
  });

  it("a page that reloads drops its listeners silently: its count starts again, never stays", () => {
    const { counts, page } = harness();
    const a = page(1);
    a.send(1);
    expect(counts.watch).toBe(1);
    a.fire("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(counts.watch).toBe(0);
    // A route change inside the page keeps its listeners.
    a.send(1);
    a.fire("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(counts.watch).toBe(1);
    a.fire("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    expect(counts.watch).toBe(1);
  });
});
