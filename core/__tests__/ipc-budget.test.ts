/**
 * Every registered IPC channel has an explicit wait class.
 * Long chat and a speech install are not cut at 30s. A quiet stream is.
 */
import { describe, expect, it, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { classifyVoiceFault, healFault } from "../../src/lib/friday/voice-heal";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const ipc = require_(path.join(root, "electron/ipc-timeout.cjs")) as {
  QUICK_MS: number;
  STREAM_IDLE_MS: number;
  BOOT_QUICK_MS: number;
  setBootGate: (booting?: () => boolean, expired?: (budget: { channel: string }) => void) => void;
  timeoutMs: (channel: string, method?: string) => number;
  budgetFor: (channel: string, args?: unknown[]) => { class: string; method: string };
  runWithBudget: (
    channel: string,
    args: unknown[],
    work: Promise<unknown> | (() => Promise<unknown>),
  ) => { promise: Promise<unknown>; beat: () => void };
  longWorkActive: () => boolean;
};
const table = require_(path.join(root, "electron/ipc-budget-table.cjs")) as {
  CHANNEL_CLASS: Record<string, string>;
  KERNEL_CLASS: Record<string, string>;
};
const methods = require_(path.join(root, "electron/kernel-methods.cjs")) as {
  KERNEL_METHODS: string[];
};
const router = require_(path.join(root, "electron/model-router.cjs")) as {
  classifyError: (input: { message?: string; code?: string }) => {
    category: string;
    retryable: boolean;
    cooldownMs: number;
  };
  fallbackAdvances: (category: string) => boolean;
  midStreamFallback: (category: string) => { resume: boolean };
};

const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
const handles = [...main.matchAll(/ipcMain\.handle\(\s*"([^"]+)"/g)]
  .map((match) => match[1])
  .filter((name): name is string => typeof name === "string");

describe("ipc budget table", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names a class for every registered channel and every kernel method", () => {
    expect(new Set(handles).size).toBe(handles.length);
    expect(Object.keys(table.CHANNEL_CLASS).sort()).toEqual([...new Set(handles)].sort());
    expect(Object.keys(table.KERNEL_CLASS).sort()).toEqual([...methods.KERNEL_METHODS].sort());
    for (const name of handles) {
      expect(["quick", "long-job", "stream", "method"]).toContain(table.CHANNEL_CLASS[name]);
    }
    for (const name of methods.KERNEL_METHODS) {
      expect(["quick", "long-job", "stream"]).toContain(table.KERNEL_CLASS[name]);
    }
    expect(ipc.budgetFor("not-a-channel").class).toBe("quick");
    // The memory store: a row write or a search is quick; a whole-store rebuild or a backup copy may run long.
    expect(table.KERNEL_CLASS["memstore.upsert"]).toBe("quick");
    expect(table.KERNEL_CLASS["memstore.search"]).toBe("quick");
    expect(table.KERNEL_CLASS["memstore.rebuild"]).toBe("long-job");
    expect(table.KERNEL_CLASS["memstore.backup"]).toBe("long-job");
    for (const table_ of ["people", "commitments", "runbooks"]) {
      for (const op of ["upsert", "list", "remove"]) {
        expect(table.KERNEL_CLASS[`memstore.${table_}.${op}`]).toBe("quick");
      }
    }
    expect(table.KERNEL_CLASS["memmirror.runbooks"]).toBe("quick");
    expect(table.KERNEL_CLASS["memmirror.rebuild"]).toBe("long-job");
    expect(table.KERNEL_CLASS["memmirror.export"]).toBe("long-job");
    expect(table.KERNEL_CLASS["memmirror.status"]).toBe("quick");
    expect(table.KERNEL_CLASS["memmirror.verify_absent"]).toBe("quick");
    expect(table.CHANNEL_CLASS["voice:stt-install"]).toBe("long-job");
    // Loading a speech model and transcribing takes longer than the 30 s total of a quick call on a slow PC
    // (a hosted Windows runner's restart ran past it); its steps carry their own limits (voice-verify.cjs).
    expect(table.CHANNEL_CLASS["voice:verify"]).toBe("long-job");
    expect(ipc.budgetFor("voice:verify").class).toBe("long-job");
    expect(table.CHANNEL_CLASS["voice:transcribe"]).toBe("stream");
    // FRIDAY's own streaming ear: three short calls, no push channel; handler, preload name and class agree.
    const preload = fs.readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
    for (const [name, channel] of [
      ["openSttStream", "voice:stt-stream-open"],
      ["feedSttStream", "voice:stt-stream-feed"],
      ["closeSttStream", "voice:stt-stream-close"],
    ] as const) {
      expect(table.CHANNEL_CLASS[channel]).toBe("quick");
      expect(handles).toContain(channel);
      expect(preload).toContain(
        `${name}: (payload) => ipcRenderer.invoke("${channel}", payload || {})`,
      );
      expect(ipc.timeoutMs(channel)).toBe(ipc.QUICK_MS);
    }
    // Reset to built-in copies one folder and removes it: a quick local call, handled in main and named in preload.
    expect(table.CHANNEL_CLASS["capabilities:reset-builtin"]).toBe("quick");
    expect(handles).toContain("capabilities:reset-builtin");
    expect(ipc.timeoutMs("capabilities:reset-builtin")).toBe(ipc.QUICK_MS);
    expect(table.CHANNEL_CLASS["chat:parallel"]).toBe("stream");
    // It waits for the owner's answer and sends no event meanwhile, so no silence may end it.
    expect(table.CHANNEL_CLASS["agents:run"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["doctor:run"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["models:pull"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["models:download"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["models:test-provider"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["sandbox-lab:exec"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["sandbox-lab:install-runtime"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["github:pull"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["github:download-installer"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["toolpacks:invoke"]).toBe("long-job");
    expect(table.CHANNEL_CLASS["updates:apply"]).toBe("long-job");
    expect(table.KERNEL_CLASS["chat.complete"]).toBe("stream");
    expect(table.KERNEL_CLASS["chat.stream"]).toBe("stream");
    expect(table.KERNEL_CLASS["task.run"]).toBe("stream");
    expect(table.KERNEL_CLASS["kernel.status"]).toBe("quick");
    expect(ipc.timeoutMs("doctor:run")).toBe(0);
    expect(ipc.timeoutMs("window:state")).toBe(ipc.QUICK_MS);
    expect(ipc.timeoutMs("kernel:rpc", "chat.complete")).toBe(ipc.STREAM_IDLE_MS);
  });

  it("does not cut a long chat.complete at 30s and names a quiet stream", async () => {
    vi.useFakeTimers();
    let finish: (value: string) => void = () => {};
    const work = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const handle = ipc.runWithBudget("kernel:rpc", ["chat.complete"], work);
    await vi.advanceTimersByTimeAsync(30_000);
    let settled = false;
    handle.promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(ipc.longWorkActive()).toBe(true);
    handle.beat();
    await vi.advanceTimersByTimeAsync(ipc.STREAM_IDLE_MS - 1000);
    expect(settled).toBe(false);
    finish("answer");
    await expect(handle.promise).resolves.toBe("answer");
    expect(ipc.longWorkActive()).toBe(false);
  });

  it("leaves a speech install running with no total limit", async () => {
    vi.useFakeTimers();
    let finish: (value: string) => void = () => {};
    const work = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const handle = ipc.runWithBudget("voice:stt-install", [], work);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    let settled = false;
    handle.promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(ipc.longWorkActive()).toBe(true);
    finish("installed");
    await expect(handle.promise).resolves.toBe("installed");
  });

  it("expires a quiet stream and lets the work finish", async () => {
    vi.useFakeTimers();
    let finish: (value: string) => void = () => {};
    let finished = false;
    const work = new Promise<string>((resolve) => {
      finish = (value) => {
        finished = true;
        resolve(value);
      };
    });
    const handle = ipc.runWithBudget("voice:transcribe", [], work);
    handle.beat();
    await vi.advanceTimersByTimeAsync(ipc.STREAM_IDLE_MS - 1);
    let settled = false;
    handle.promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await expect(handle.promise).rejects.toMatchObject({
      code: "IPC_BUDGET",
      budgetClass: "stream",
      message: expect.stringMatching(/ipc budget expired: stream inactivity \(voice:transcribe\)/),
    });
    expect(finished).toBe(false);
    finish("still-going");
    expect(finished).toBe(true);
    await work;
  });

  it("does not treat a budget expiry as a model fallback or a voice retry", () => {
    const row = router.classifyError({
      message: "ipc budget expired: stream inactivity (kernel:rpc chat.complete)",
      code: "IPC_BUDGET",
    });
    expect(row.category).toBe("ipc_budget");
    expect(row.retryable).toBe(false);
    expect(row.cooldownMs).toBe(0);
    expect(router.fallbackAdvances("ipc_budget")).toBe(false);
    expect(router.midStreamFallback("ipc_budget").resume).toBe(false);
    expect(classifyVoiceFault("ipc budget expired: quick (voice:transcribe)")).toBe("none");
    expect(healFault("ipc budget expired: stream inactivity (voice:transcribe)")).toBe("none");
    expect(classifyVoiceFault("worker timeout")).toBe("stt-engine-crash");
  });
});

describe("the self channels", () => {
  it("answers the index and the state at once as quick calls and gives the long runs no total limit", () => {
    for (const channel of [
      "self:index",
      "self:state",
      "self:health",
      "self:atlas",
      "self:rollback",
      "self:read-source",
      "self:list-source",
      "self:search-source",
    ]) {
      expect(table.CHANNEL_CLASS[channel]).toBe("quick");
      expect(ipc.timeoutMs(channel)).toBe(ipc.QUICK_MS);
    }
    // A scan, an apply (a backup, a sandbox check, maybe a build) and a verify run for minutes.
    for (const channel of ["self:scan", "self:apply", "self:verify", "self:folder"]) {
      expect(table.CHANNEL_CLASS[channel]).toBe("long-job");
      expect(ipc.budgetFor(channel).class).toBe("long-job");
      expect(ipc.timeoutMs(channel)).toBe(0);
    }
  });
});

describe("the boot gate", () => {
  afterEach(() => {
    ipc.setBootGate();
    vi.useRealTimers();
  });

  const settle = (promise: Promise<unknown>) => {
    const state = { done: false, error: null as unknown };
    promise.then(
      () => {
        state.done = true;
      },
      (error) => {
        state.done = true;
        state.error = error;
      },
    );
    return state;
  };

  it("gives a quick call 90 s while the app is starting and logs, not rejects, what runs out then", async () => {
    vi.useFakeTimers();
    const expired: string[] = [];
    const booting = true;
    ipc.setBootGate(
      () => booting,
      (budget) => expired.push(budget.channel),
    );
    let finish: (value: string) => void = () => {};
    const work = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const handle = ipc.runWithBudget("self:index", [], work);
    const state = settle(handle.promise);
    await vi.advanceTimersByTimeAsync(ipc.QUICK_MS + 1);
    expect(state.done).toBe(false);
    expect(ipc.BOOT_QUICK_MS).toBeGreaterThanOrEqual(90_000);
    await vi.advanceTimersByTimeAsync(ipc.BOOT_QUICK_MS);
    // Still starting: the wait ran out, it was logged, and the page was not told.
    expect(expired).toEqual(["self:index"]);
    expect(state.done).toBe(false);
    finish("summary");
    await expect(handle.promise).resolves.toBe("summary");
  });

  it("rejects as before once the start is over, and never extends a call that began after it", async () => {
    vi.useFakeTimers();
    let booting = true;
    ipc.setBootGate(() => booting);
    const during = settle(ipc.runWithBudget("window:state", [], new Promise(() => {})).promise);
    booting = false;
    const after = settle(ipc.runWithBudget("window:state", [], new Promise(() => {})).promise);
    await vi.advanceTimersByTimeAsync(ipc.QUICK_MS + 1);
    expect(after.done).toBe(true);
    expect(after.error).toMatchObject({ code: "IPC_BUDGET", budgetClass: "quick" });
    expect(during.done).toBe(false);
    await vi.advanceTimersByTimeAsync(ipc.BOOT_QUICK_MS);
    expect(during.error).toMatchObject({ code: "IPC_BUDGET", budgetClass: "quick" });
  });

  it("leaves the 30 s quick limit alone with no gate or a gate that says the app is ready", async () => {
    vi.useFakeTimers();
    ipc.setBootGate(() => false);
    const gated = settle(ipc.runWithBudget("window:state", [], new Promise(() => {})).promise);
    ipc.setBootGate();
    const plain = settle(ipc.runWithBudget("window:state", [], new Promise(() => {})).promise);
    await vi.advanceTimersByTimeAsync(ipc.QUICK_MS + 1);
    expect(gated.error).toMatchObject({ code: "IPC_BUDGET" });
    expect(plain.error).toMatchObject({ code: "IPC_BUDGET" });
  });

  it("does not touch the stream limit or a long job", async () => {
    vi.useFakeTimers();
    ipc.setBootGate(() => true);
    const stream = settle(ipc.runWithBudget("voice:transcribe", [], new Promise(() => {})).promise);
    const long = settle(ipc.runWithBudget("self:scan", [], new Promise(() => {})).promise);
    await vi.advanceTimersByTimeAsync(ipc.STREAM_IDLE_MS + 1);
    expect(stream.error).toMatchObject({ code: "IPC_BUDGET", budgetClass: "stream" });
    expect(long.done).toBe(false);
  });
});

describe("the main process wiring of the self index", () => {
  const source = (start: string, end: string) => {
    const from = main.indexOf(start);
    expect(from).toBeGreaterThan(-1);
    return main.slice(from, main.indexOf(end, from));
  };

  it("answers self:index through requestIndex, never by waiting for the build", () => {
    const handler = source('ipcMain.handle("self:index"', 'ipcMain.handle("self:scan"');
    expect(handler).toContain("selfMaintenance.requestIndex({");
    expect(handler).toContain("rebuild: Boolean(rebuild)");
    expect(handler).not.toMatch(/await|ensureIndex|summarizeIndex/);
  });

  it("hands the search to the async source access without the synchronous copy", () => {
    expect(main).toMatch(
      /ipcMain\.handle\("self:search-source"[\s\S]{0,120}sourceAccess\.searchSource\(/,
    );
    expect(main).not.toContain("searchSourceSync");
  });

  it("indexes as one scheduler task of the self-index cost class, not in the workspace boot task", () => {
    const init = source(
      "function initSelfMaintenance",
      "// The index and the offline-change check",
    );
    expect(init).toContain("queueSelfIndex(root)");
    expect(init).not.toMatch(/ensureIndex|detectOfflineChanges|assessBatch/);
    const queue = source("function queueSelfIndex", 'ipcMain.handle("self:state"');
    expect(queue).toMatch(/id: "self-index",\s*label: [^\n]*\s*cost: "self-index"/);
    expect(queue).toContain("scheduler.define(");
    expect(queue).not.toContain("startupTasks.register");
    expect(queue).toContain("readinessTrace.backgroundWorkAllowed()");
    // After FRIDAY ready (a folder switched later) there is nothing left to wait for: the index starts at once.
    expect(queue).toMatch(/if \(fridayReadyFlag\) \{\s*startSelfIndex\(root\)/);
    const task = source("function startSelfIndex", "function queueSelfIndex");
    const order = [
      "selfMaintenance.requestIndex({ root })",
      ".ensureIndex({ root })",
      ".detectOfflineChanges(root)",
      ".assessBatch(changes)",
    ].map((call) => task.indexOf(call));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(task).toContain("self-maintenance index failed");
  });

  it("sets the boot gate once, before any handler is wrapped, from the ready flag", () => {
    expect(main.match(/ipcTimeout\.setBootGate\(/g)).toHaveLength(1);
    const gate = main.indexOf("ipcTimeout.setBootGate(");
    expect(gate).toBeGreaterThan(main.indexOf("const rawHandle"));
    expect(gate).toBeLessThan(main.indexOf("ipcMain.handle = (channel, handler)"));
    const call = main.slice(gate, main.indexOf("ipcMain.handle = (channel, handler)"));
    expect(call).toContain("() => stillStarting()");
    expect(call).not.toMatch(/args/);
  });

  it("bounds the start-up by uptime, so a start that never reaches FRIDAY ready cannot keep calls waiting for ever", () => {
    const at = main.indexOf("function stillStarting()");
    expect(at).toBeGreaterThan(0);
    const body = main.slice(at, main.indexOf("\n}\n", at));
    expect(body).toContain("!fridayReadyFlag && process.uptime() * 1000 < BOOT_GATE_MAX_MS");
    const bound = main.match(/const BOOT_GATE_MAX_MS = ([\d_]+);/);
    expect(bound).not.toBeNull();
    const ms = Number((bound?.[1] ?? "").replace(/_/g, ""));
    // About three minutes: longer than the 90 s quick wait of a slow start, short enough that a failed start is not gentle.
    expect(ms).toBeGreaterThanOrEqual(120_000);
    expect(ms).toBeLessThanOrEqual(300_000);
    // The IPC gate and the freeze guard use the same bound.
    expect(main).toContain("ready: () => !stillStarting()");
    // The failed start leaves the gentle mode.
    const failed = main.slice(main.indexOf("startup sequence failed"));
    const tail = failed.slice(0, failed.indexOf("function startAfterKernel"));
    expect(tail).toContain("markFridayReady();");
    expect(tail).toContain("scheduler.markReady();");
    // It also opens the folder gate the page waits on, and never leaves a process with no window and no message.
    expect(tail).toContain("openRootReady();");
    expect(tail).toContain("earlySplash.fail(");
    expect(tail).toContain('dialog.showErrorBox("FRIDAY failed to start"');
  });

  it("the gate as main.cjs builds it: a quick call is waited on at first, and fails once the bound has passed", async () => {
    vi.useFakeTimers();
    const at = main.indexOf("function stillStarting()");
    const body = main.slice(at, main.indexOf("\n}\n", at) + 2);
    const state = { ready: false, uptimeSec: 10 };
    const gate = new Function(
      "state",
      `const BOOT_GATE_MAX_MS = 180000;
       const process = { uptime: () => state.uptimeSec };
       const fridayReadyFlagOf = () => state.ready;
       ${body.replace(/fridayReadyFlag/g, "fridayReadyFlagOf()")}
       return stillStarting;`,
    )(state) as () => boolean;
    expect(gate()).toBe(true);
    state.uptimeSec = 179;
    expect(gate()).toBe(true);
    state.ready = true;
    expect(gate()).toBe(false);
    state.ready = false;
    state.uptimeSec = 181;
    expect(gate()).toBe(false);

    // Never ready, but past the bound: the quick limit is the plain 30 s again.
    try {
      ipc.setBootGate(gate);
      const lost = { error: null as unknown };
      void ipc
        .runWithBudget("window:state", [], new Promise(() => {}))
        .promise.catch((error: unknown) => {
          lost.error = error;
        });
      await vi.advanceTimersByTimeAsync(ipc.QUICK_MS + 1);
      expect(lost.error).toMatchObject({ code: "IPC_BUDGET", budgetClass: "quick" });
    } finally {
      ipc.setBootGate();
      vi.useRealTimers();
    }
  });
});
