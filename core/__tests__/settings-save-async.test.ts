/**
 * The desktop settings are saved on every chat and voice turn (router health, usage, billing mirrors, window moves).
 * A synchronous save flushed, backed up and renamed two files on the thread that owns the window, and a rename an
 * antivirus scanner held waited with Atomics.wait (up to 465 ms a file): the likely cause of a ~1 s main-process stall.
 * Runtime saves now go through the write queue with the asynchronous writer, a read answers the body on its way, the
 * pointer is rewritten only when the folder changed, and router health is saved once per turn.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");

type Queue = {
  submit: (key: string, value: unknown, job: Record<string, unknown>) => Promise<unknown>;
  writeNow: (key: string, value: unknown, writeSync: (v: unknown) => unknown) => unknown;
  idle: (key: string) => Promise<void>;
  drain: () => Promise<void>;
  flushSync: () => void;
};
const { createWriteQueue, createTrailingRun } = require_("../../electron/write-queue.cjs") as {
  createWriteQueue: () => Queue;
  createTrailingRun: (
    run: () => void,
    delayMs: number,
  ) => { ask: () => boolean; flush: () => boolean; waiting: () => boolean };
};
const safeWrite = require_("../../electron/safe-write.cjs") as {
  writeJsonSafe: (file: string, value: unknown) => void;
  writeJsonSafeAsync: (
    file: string,
    value: unknown,
    space?: number,
    opts?: Record<string, unknown>,
  ) => Promise<boolean>;
};
const { createSettingsStore } = require_("../../electron/settings-store.cjs") as {
  createSettingsStore: (deps: Record<string, unknown>) => {
    read: () => Record<string, unknown>;
    writeSync: (next: Record<string, unknown>) => unknown;
    writeAsync: (next: Record<string, unknown>) => Promise<unknown>;
    pending: () => boolean;
    idle: () => Promise<void>;
  };
};

const dirs: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-settings-async-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const readJson = (file: string) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
};

/** A store over a temp folder; `asyncFs` replaces the promise file API the asynchronous writer uses. */
function storeIn(dir: string, asyncFs?: Record<string, unknown>) {
  const userData = path.join(dir, "userData");
  const workspace = path.join(dir, "FRIDAY");
  fs.mkdirSync(userData, { recursive: true });
  const bootstrap = path.join(userData, "friday-settings.json");
  const settings = path.join(workspace, "config", "friday-settings.json");
  const pointerWrites: string[] = [];
  const sw = {
    writeJsonSafe: (file: string, value: unknown) => {
      if (file === bootstrap) pointerWrites.push(file);
      safeWrite.writeJsonSafe(file, value);
    },
    writeJsonSafeAsync: (file: string, value: unknown, space = 2, opts = {}) =>
      safeWrite.writeJsonSafeAsync(file, value, space, {
        ...opts,
        ...(asyncFs ? { fsApi: asyncFs } : {}),
      }),
  };
  const store = createSettingsStore({
    readJson,
    bootstrapFile: () => bootstrap,
    workspaceFile: (r: string | null) =>
      r ? path.join(r, "config", "friday-settings.json") : null,
    queue: createWriteQueue(),
    safeWrite: sw,
  });
  return { store, workspace, bootstrap, settings, pointerWrites };
}

describe("a runtime settings save never blocks the thread", () => {
  it("rides out a held rename with timers, never Atomics.wait, and is readable before it lands", async () => {
    let busy = 3;
    let renames = 0;
    const flaky = {
      ...fs.promises,
      rename: async (from: string, to: string) => {
        renames += 1;
        if (busy > 0) {
          busy -= 1;
          throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
        }
        return fs.promises.rename(from, to);
      },
    };
    const { store, workspace, settings } = storeIn(tmp(), flaky);
    store.writeSync({ workspaceRoot: workspace, theme: "glass" });
    const wait = vi.spyOn(Atomics, "wait");
    const saving = store.writeAsync({ ...store.read(), routerHealth: { ollama: "context" } });
    // Before the disk has it, a read already answers the new body.
    expect(store.pending()).toBe(true);
    expect(store.read()).toMatchObject({ theme: "glass", routerHealth: { ollama: "context" } });
    expect(readJson(settings).routerHealth).toBeUndefined();
    expect(await saving).toBe(true);
    expect(wait).not.toHaveBeenCalled();
    expect(renames).toBe(4);
    expect(store.pending()).toBe(false);
    expect(readJson(settings)).toMatchObject({ routerHealth: { ollama: "context" } });
    expect(store.read()).toMatchObject({ routerHealth: { ollama: "context" } });
  });

  it("a read answers a copy: changing it does not change the body on its way", async () => {
    const { store, workspace } = storeIn(tmp());
    store.writeSync({ workspaceRoot: workspace });
    const saving = store.writeAsync({ ...store.read(), billing: { grantScope: "none" } });
    const copy = store.read() as { billing: { grantScope: string } };
    copy.billing.grantScope = "changed";
    expect(store.read()).toMatchObject({ billing: { grantScope: "none" } });
    await saving;
  });

  it("a burst of saves writes the newest body, and the pointer only when the folder changed", async () => {
    const { store, workspace, settings, pointerWrites } = storeIn(tmp());
    store.writeSync({ workspaceRoot: workspace });
    expect(pointerWrites).toHaveLength(1);
    const saves = [1, 2, 3, 4, 5].map((n) => store.writeAsync({ ...store.read(), n }));
    await Promise.all(saves);
    expect(readJson(settings)).toMatchObject({ n: 5 });
    expect(pointerWrites).toHaveLength(1);
    const moved = path.join(path.dirname(workspace), "Elsewhere");
    await store.writeAsync({ ...store.read(), workspaceRoot: moved });
    expect(pointerWrites).toHaveLength(2);
    expect(readJson(path.join(moved, "config", "friday-settings.json"))).toMatchObject({ n: 5 });
  });

  it("an older pointer that still carries settings is rewritten, so a removed key never comes back", async () => {
    const { store, workspace, bootstrap, settings, pointerWrites } = storeIn(tmp());
    // An earlier FRIDAY kept settings in the pointer file itself.
    fs.writeFileSync(
      bootstrap,
      JSON.stringify({ workspaceRoot: workspace, modelAllowlist: { ids: ["old"] } }),
    );
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(
      settings,
      JSON.stringify({ workspaceRoot: workspace, modelAllowlist: { ids: ["old"] } }),
    );
    const { modelAllowlist: _removed, ...rest } = store.read();
    await store.writeAsync(rest);
    expect(pointerWrites).toHaveLength(1);
    expect(readJson(bootstrap)).toEqual({ workspaceRoot: workspace });
    expect(store.read()["modelAllowlist"]).toBeUndefined();
    // Once the pointer is only the folder, the next save leaves it alone.
    await store.writeAsync({ ...store.read(), n: 1 });
    expect(pointerWrites).toHaveLength(1);
  });

  it("a synchronous save (start-up, the folder choice) wins over an older save still in flight", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const writing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = {
      ...fs.promises,
      open: async (file: string, flags: string) => {
        started();
        await held;
        return fs.promises.open(file, flags);
      },
    };
    const { store, workspace, settings } = storeIn(tmp(), slow);
    store.writeSync({ workspaceRoot: workspace, v: "first" });
    const older = store.writeAsync({ ...store.read(), v: "older" });
    await writing;
    store.writeSync({ ...store.read(), v: "newer" });
    release();
    await older;
    await store.idle();
    expect(readJson(settings)).toMatchObject({ v: "newer" });
    expect(store.read()).toMatchObject({ v: "newer" });
  });
});

describe("router health is saved once per turn, not once per model leg", () => {
  it("five asks within two seconds run one save, and flush runs a waiting one at once", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const trailing = createTrailingRun(run, 2000);
    for (let i = 0; i < 5; i += 1) {
      trailing.ask();
      vi.advanceTimersByTime(300);
    }
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(1);
    trailing.ask();
    expect(trailing.flush()).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    expect(trailing.flush()).toBe(false);
  });
});

describe("main.cjs wiring (source pins)", () => {
  it("only start-up and the folder choice save synchronously; every runtime save is asynchronous", () => {
    const calls = main.split("\n").filter((line) => /\bwriteSettings\(/.test(line));
    const sync = calls.filter((line) => !/function writeSettings\(/.test(line));
    expect(sync.length).toBeGreaterThan(0);
    // Each synchronous save sets the folder (the boot resolver and the folder choice), nothing else.
    for (const line of sync) expect(line).toMatch(/workspaceRoot: /);
    expect((main.match(/writeSettingsAsync\(/g) ?? []).length).toBeGreaterThanOrEqual(20);
    const fn = main.slice(main.indexOf("function writeSettingsAsync("));
    expect(fn.slice(0, 300)).toContain("settingsStore.writeAsync(");
  });

  it("router health rides a trailing two-second save and never the synchronous writer", () => {
    const fn = main.slice(main.indexOf("function persistRouterHealth()"));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    expect(body).toContain("routerHealthSave.ask()");
    expect(body).not.toMatch(/writeJsonSafe|writeSettings\(/);
    expect(main).toMatch(/createTrailingRun\([\s\S]{0,300}routerHealth:[\s\S]{0,200}\}, 2000\)/);
    // The closing flush writes a waiting health save before the queue is flushed.
    const flush = main.slice(main.indexOf("lifeSteps.flush = async"));
    expect(flush.indexOf("routerHealthSave.flush()")).toBeLessThan(
      flush.indexOf("persistQueue.flushSync()"),
    );
  });

  it("a spent one-shot grant is on disk before the billable request runs", () => {
    expect(main).toContain("await writeSettingsAsync({ ...readSettings(), billing: spent });");
  });
});
