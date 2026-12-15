/**
 * The kernel answers /health first and the rest warms after; the desktop follows a slow kernel instead of giving up at
 * 15 to 20 s, shows an honest state with the cause, restarts a hung kernel once, and never blocks the thread that pumps
 * the window's messages while kernel text arrives.
 */
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const wait = require_(path.join(root, "electron/kernel-wait.cjs"));
const bind = require_(path.join(root, "electron/kernel-bind.cjs"));
const voiceIpc = require_(path.join(root, "electron/voice-ipc.cjs"));

function clock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("the kernel follower", () => {
  it("connects a kernel that answers only after 40 s, and reports slow on the way", async () => {
    const c = clock();
    const states: string[] = [];
    let ready = 0;
    const follower = wait.createKernelFollower({
      probe: async () => c.now() >= 40_000,
      isCurrent: () => true,
      now: c.now,
      sleep: async (ms: number) => {
        await c.sleep(ms);
        if (ready) throw new Error("stop");
      },
      budgetMs: 90_000,
      onStatus: ({ state }: { state: string }) => states.push(state),
      onReady: () => {
        ready += 1;
      },
    });
    await follower.run().catch(() => undefined);
    expect(ready).toBe(1);
    expect(states[0]).toBe("starting");
    expect(states).toContain("slow");
  });

  it("backs off from 250 ms to 2 s", async () => {
    const pauses: number[] = [];
    const c = clock();
    const follower = wait.createKernelFollower({
      probe: async () => false,
      isCurrent: () => true,
      now: c.now,
      sleep: async (ms: number) => {
        pauses.push(ms);
        c.advance(ms);
      },
      budgetMs: 20_000,
    });
    await follower.run();
    expect(pauses[0]).toBe(250);
    expect(Math.max(...pauses)).toBe(2000);
    expect(pauses.every((p, i) => i === 0 || p >= (pauses[i - 1] ?? 0))).toBe(true);
  });

  it("calls a kernel that never answers stuck, once, after the tier budget", async () => {
    const c = clock();
    const stuck: number[] = [];
    const follower = wait.createKernelFollower({
      probe: async () => false,
      isCurrent: () => true,
      now: c.now,
      sleep: c.sleep,
      budgetMs: wait.startBudgetMs("T0"),
      onStuck: ({ elapsedMs }: { elapsedMs: number }) => stuck.push(elapsedMs),
    });
    const result = await follower.run();
    expect(result.state).toBe("stuck");
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toBeGreaterThanOrEqual(150_000);
  });

  it("gives a small PC more time than a strong one", () => {
    expect(wait.startBudgetMs("T0")).toBe(150_000);
    expect(wait.startBudgetMs("T1")).toBe(90_000);
    expect(wait.startBudgetMs("T3")).toBe(60_000);
    expect(wait.startBudgetMs("")).toBe(90_000);
  });

  it("stops at once for a kernel that is gone (dead, or replaced by a restart)", async () => {
    let current = true;
    const c = clock();
    const follower = wait.createKernelFollower({
      probe: async () => {
        current = false;
        return false;
      },
      isCurrent: () => current,
      now: c.now,
      sleep: c.sleep,
    });
    expect((await follower.run()).state).toBe("gone");
  });

  it("reports a kernel that was ready and then stops answering exactly once", async () => {
    const c = clock();
    let alive = true;
    const hung: Array<{ failures: number; readyForMs: number }> = [];
    const follower = wait.createKernelFollower({
      probe: async () => alive && c.now() < 20_000,
      isCurrent: () => true,
      now: c.now,
      sleep: c.sleep,
      watchEveryMs: 5000,
      unresponsiveAfter: 4,
      onUnresponsive: (v: { failures: number; readyForMs: number }) => hung.push(v),
    });
    const result = await follower.run();
    alive = false;
    expect(result.state).toBe("unresponsive");
    expect(hung).toHaveLength(1);
    expect(hung[0]?.failures).toBe(4);
  });

  it("a busy kernel that answers slowly is not restarted: the watch is patient and needs six silent probes", async () => {
    const c = clock();
    let silent = 0;
    const startProbe = vi.fn(async () => true);
    const watchProbe = vi.fn(async () => {
      silent += 1;
      return silent % 6 === 0;
    });
    let hung = 0;
    let stop = false;
    const follower = wait.createKernelFollower({
      probe: startProbe,
      watchProbe,
      isCurrent: () => !stop,
      now: c.now,
      sleep: async (ms: number) => {
        await c.sleep(ms);
        if (silent >= 30) stop = true;
      },
      onUnresponsive: () => {
        hung += 1;
      },
    });
    // Five silent answers in a row, then one answer: the count starts over, so a kernel that is merely slow is never reported.
    expect((await follower.run()).state).toBe("gone");
    expect(hung).toBe(0);
    expect(watchProbe).toHaveBeenCalled();
    // Only the first probe came from the start wait; every later one is the watch.
    expect(startProbe).toHaveBeenCalledTimes(1);
  });

  it("reports a ready kernel that stays silent for six watch probes, using the patient probe", async () => {
    const c = clock();
    let up = false;
    const watchProbe = vi.fn(async () => false);
    const follower = wait.createKernelFollower({
      probe: async () => {
        const answer = !up;
        up = true;
        return answer;
      },
      watchProbe,
      isCurrent: () => true,
      now: c.now,
      sleep: c.sleep,
    });
    expect((await follower.run()).state).toBe("unresponsive");
    expect(watchProbe).toHaveBeenCalledTimes(6);
  });

  it("the shipped watch asks for each answer for 3 s, not the 0.8 s of the start wait", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain(
      "async function waitForKernel(timeoutMs = 20000, { fetchMs = 800 } = {})",
    );
    expect(main).toContain("AbortSignal.timeout(fetchMs)");
    expect(main).toContain("watchProbe: () => waitForKernel(3300, { fetchMs: 3000 })");
  });

  it("a reaction that throws does not end the follower", async () => {
    const c = clock();
    const follower = wait.createKernelFollower({
      probe: async () => false,
      isCurrent: () => true,
      now: c.now,
      sleep: c.sleep,
      budgetMs: 3000,
      onStatus: () => {
        throw new Error("ui gone");
      },
      onStuck: () => {
        throw new Error("ui gone");
      },
    });
    expect((await follower.run()).state).toBe("stuck");
  });
});

describe("the kernel start sub-steps", () => {
  it("names the four steps in order, with the seconds of the running one", () => {
    const c = clock();
    const steps = wait.createKernelStartSteps({ now: c.now });
    expect(steps.snapshot().map((row: { state: string }) => row.state)).toEqual([
      "waiting",
      "waiting",
      "waiting",
      "waiting",
    ]);
    expect(steps.detail()).toBe("");
    steps.begin();
    expect(steps.detail()).toBe("Locating Python");
    c.advance(1200);
    expect(steps.detail()).toBe("Locating Python 1 s");
    steps.spawned();
    expect(steps.detail()).toBe("Importing the AI service");
    c.advance(12_400);
    expect(steps.detail()).toBe("Importing the AI service 12 s");
    steps.output("[data] database: x\n");
    expect(steps.detail()).toBe("Waiting for /health");
    c.advance(3000);
    expect(steps.detail()).toBe("Waiting for /health 3 s");
    expect(wait.KERNEL_START_STEPS.map((s: { label: string }) => s.label)).toEqual([
      "Locating Python",
      "Python started",
      "Importing the AI service",
      "Waiting for /health",
    ]);
    steps.finish();
    const rows = steps.snapshot();
    expect(rows.map((row: { state: string }) => row.state)).toEqual([
      "done",
      "done",
      "done",
      "done",
    ]);
    expect(rows.map((row: { ms: number }) => row.ms)).toEqual([1200, 0, 12_400, 3000]);
    expect(steps.detail()).toBe("");
  });

  it("stays on the imports until the kernel's own text shows they are over", () => {
    const c = clock();
    const steps = wait.createKernelStartSteps({ now: c.now });
    steps.begin();
    steps.spawned();
    steps.output("Traceback noise without a marker\n");
    steps.output("");
    expect(steps.detail()).toBe("Importing the AI service");
    steps.output("INFO:     Started server process [42]\n");
    expect(steps.detail()).toBe("Waiting for /health");
    // Later text never moves a step back, and a repeated begin or spawned keeps the first moment.
    steps.output("[data] vectors: y\n");
    steps.begin();
    steps.spawned();
    expect(steps.detail()).toBe("Waiting for /health");
  });

  it("closes the imports at /health even when no marker line was seen", () => {
    const c = clock();
    const steps = wait.createKernelStartSteps({ now: c.now });
    steps.begin();
    steps.spawned();
    c.advance(5000);
    steps.finish();
    const rows = steps.snapshot();
    expect(rows.map((row: { state: string }) => row.state)).toEqual([
      "done",
      "done",
      "done",
      "done",
    ]);
    expect(rows[2].ms).toBe(5000);
  });

  it("recognises the kernel text that follows its imports, and nothing else", () => {
    expect(bind.kernelImportsFinished("[data] database: C:/F/database/friday.sqlite3\n")).toBe(
      true,
    );
    expect(bind.kernelImportsFinished("INFO:     Waiting for application startup.\n")).toBe(true);
    expect(bind.kernelImportsFinished("INFO:     Uvicorn running on http://127.0.0.1:8765\n")).toBe(
      true,
    );
    expect(bind.kernelImportsFinished("[launcher] spawned pid 12\n")).toBe(false);
    expect(bind.kernelImportsFinished("see [data] in the middle of a line")).toBe(false);
    expect(bind.kernelImportsFinished("")).toBe(false);
    expect(bind.kernelImportsFinished(undefined)).toBe(false);
  });

  it("the follower hands the live line and the rows to every status and to ready", async () => {
    const c = clock();
    const steps = wait.createKernelStartSteps({ now: c.now });
    steps.begin();
    steps.spawned();
    const details: string[] = [];
    let readySteps: Array<{ state: string }> = [];
    const follower = wait.createKernelFollower({
      probe: async () => c.now() >= 6000,
      isCurrent: () => true,
      now: c.now,
      sleep: async (ms: number) => {
        c.advance(ms);
        if (readySteps.length) throw new Error("stop");
        if (c.now() >= 3000) steps.output("[data] database: x\n");
      },
      steps,
      onStatus: ({ detail, steps: rows }: { detail: string; steps: unknown[] }) => {
        details.push(detail);
        expect(rows).toHaveLength(4);
      },
      onReady: ({ steps: rows }: { steps: Array<{ state: string }> }) => {
        readySteps = rows;
      },
    });
    await follower.run().catch(() => undefined);
    expect(details[0]).toBe("Importing the AI service");
    expect(details.some((d) => d.startsWith("Waiting for /health"))).toBe(true);
    expect(readySteps.every((row) => row.state === "done")).toBe(true);
  });

  it("a follower without steps reports an empty line, and a throwing steps object never ends it", async () => {
    const c = clock();
    const plain: string[] = [];
    const follower = wait.createKernelFollower({
      probe: async () => c.now() >= 1000,
      isCurrent: () => true,
      now: c.now,
      sleep: async (ms: number) => {
        c.advance(ms);
        if (c.now() >= 5000) throw new Error("stop");
      },
      onStatus: ({ detail }: { detail: string }) => plain.push(detail),
    });
    await follower.run().catch(() => undefined);
    expect(plain.every((d) => d === "")).toBe(true);

    let ready = 0;
    const broken = wait.createKernelFollower({
      probe: async () => true,
      isCurrent: () => true,
      now: c.now,
      sleep: async () => {
        throw new Error("stop");
      },
      steps: {
        finish() {
          throw new Error("steps gone");
        },
        snapshot: () => [],
        detail: () => "",
      },
      onReady: () => {
        ready += 1;
      },
    });
    await broken.run().catch(() => undefined);
    expect(ready).toBe(1);
  });
});

describe("the kernel output buffer", () => {
  it("turns hundreds of chunks into one asynchronous write and one flush", async () => {
    const writes: string[] = [];
    const flushes: Array<Array<{ level: string; text: string }>> = [];
    const timers: Array<() => void> = [];
    const buffer = bind.createKernelOutputBuffer({
      root: "x",
      write: async (text: string) => {
        writes.push(text);
      },
      onFlush: (groups: Array<{ level: string; text: string }>) => flushes.push(groups),
      setTimer: (fn: () => void) => {
        timers.push(fn);
        return { unref() {} };
      },
      clearTimer: () => undefined,
    });
    for (let i = 0; i < 300; i += 1) buffer.push(i % 100 === 99 ? "error" : "info", `line ${i}\n`);
    expect(writes).toHaveLength(0);
    expect(timers).toHaveLength(1);
    timers[0]?.();
    await buffer.drain();
    expect(writes).toHaveLength(1);
    expect((writes[0] ?? "").split("\n").filter(Boolean)).toHaveLength(300);
    expect(flushes).toHaveLength(1);
    expect((flushes[0] ?? []).map((g) => g.level)).toEqual([
      "info",
      "error",
      "info",
      "error",
      "info",
      "error",
    ]);
  });

  it("keeps the order of text and launcher notes, and a failing consumer never loses the log", async () => {
    const writes: string[] = [];
    const buffer = bind.createKernelOutputBuffer({
      root: "x",
      write: async (text: string) => {
        writes.push(text);
      },
      onFlush: () => {
        throw new Error("consumer down");
      },
      setTimer: () => ({ unref() {} }),
      clearTimer: () => undefined,
    });
    buffer.push("info", "a\n");
    await buffer.flush();
    buffer.push("launcher", "[launcher] kernel exited\n");
    await buffer.flush();
    expect(writes.join("")).toBe("a\n[launcher] kernel exited\n");
  });

  it("the asynchronous append keeps the cap and the redaction of the synchronous one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-kernel-async-"));
    try {
      bind.startKernelOutput(dir, "header");
      const chunk = `${"x".repeat(1000)}\n`;
      for (let i = 0; i < 400; i += 1) await bind.appendKernelOutputAsync(dir, chunk);
      await bind.appendKernelOutputAsync(dir, "last api_key=abc123\n");
      expect(fs.statSync(bind.kernelOutputFile(dir)).size).toBeLessThanOrEqual(
        bind.KERNEL_OUTPUT_MAX_BYTES + 2000,
      );
      expect(bind.tailKernelOutput(dir, 1)).toEqual(["last api_key=[redacted]"]);
    } finally {
      removeTemp(dir);
    }
    await expect(bind.appendKernelOutputAsync("", "text")).resolves.toBeUndefined();
  });
});

describe("the desktop wiring", () => {
  const main = read("electron/main.cjs");

  it("lowers the kernel's priority at its spawn, before any /health answer", () => {
    const spawn = main.indexOf('ownerPidRegistry().track("kernel", kernel, python);');
    const lower = main.indexOf("priority.lowerKernel(kernel.pid);", spawn);
    expect(spawn).toBeGreaterThan(0);
    expect(lower).toBeGreaterThan(spawn);
    expect(lower - spawn).toBeLessThan(600);
  });

  it("handles kernel text through the buffer, with no per-chunk file, IPC or console write", () => {
    const start = main.indexOf("const kernelOut = kernelBind.createKernelOutputBuffer");
    const forward = main.indexOf("const forward = (level) => (chunk) => {");
    const body = main.slice(forward, main.indexOf('kernel.stdout.on("data"', forward));
    expect(start).toBeGreaterThan(0);
    expect(body).toContain("kernelOut.push(level, text)");
    expect(body).not.toContain("appendKernelOutput");
    expect(body).not.toContain("send(");
    expect(body).not.toContain("process.stdout.write");
    expect(main).toMatch(/!app\.isPackaged\)\s*{\s*process\.stdout\.write/);
  });

  it("starts the follower for every spawn and restarts a hung kernel once, then says why", () => {
    expect(main).toContain(
      "followKernel(thisKernel, kernelStartPromise, root, kernelOut, kernelSteps);",
    );
    const body = main.slice(main.indexOf("function followKernel("));
    expect(body).toContain("kernelWait.createKernelFollower");
    expect(body).toContain("kernelWait.startBudgetMs(scheduler.tier())");
    expect(body).toContain("kernelFollowerRestarts < 1");
    expect(body).toContain('restartKernel({ reason: "auto" })');
    expect(body).toContain('send("kernel:starting"');
    expect(body).toContain('phase: "failed"');
    expect(read("electron/preload.cjs")).toContain('onKernelStarting: on("kernel:starting")');
  });

  it("feeds the start sub-steps from the launcher, the kernel's own text and the follower", () => {
    const start = main.slice(main.indexOf("async function startKernelNow("));
    const begin = start.indexOf("kernelSteps.begin();");
    // One steps object per start: it begins before the slow waits and the interpreter lookup, and the spawn moves it on.
    expect(start).toContain("const kernelSteps = kernelWait.createKernelStartSteps();");
    expect(start).toContain("kernelStartSteps = kernelSteps;");
    expect(begin).toBeGreaterThan(0);
    expect(begin).toBeLessThan(start.indexOf("const staleRecovery = recoverStaleOwned();"));
    expect(begin).toBeLessThan(start.indexOf("await resolvePython("));
    const spawned = start.indexOf("kernelSteps.spawned();");
    expect(spawned).toBeGreaterThan(start.indexOf("[launcher] spawned pid"));
    expect(spawned).toBeLessThan(start.indexOf("} catch (error) {", spawned));
    // The buffer hands every non-launcher group over, so the launcher's own lines never end the imports.
    const flush = start.slice(start.indexOf("onFlush(groups) {"));
    expect(flush.indexOf('if (level === "launcher") continue;')).toBeLessThan(
      flush.indexOf("kernelSteps.output(text);"),
    );
    expect(flush.indexOf("kernelSteps.output(text);")).toBeLessThan(
      flush.indexOf('send("kernel:log"'),
    );
    const follow = main.slice(main.indexOf("function followKernel("));
    expect(follow).toContain("steps: kernelSteps,");
    expect(follow).toContain('if (detail) bootDetail("Starting services", detail);');
    expect(follow).toContain('detail: state === "starting" || state === "slow"');
    // /health closes every step, whichever of the follower and the wait sees the answer first.
    const ok = main.indexOf('boot("Starting services", "ok", `AI service answered on');
    expect(ok).toBeGreaterThan(0);
    expect(main.slice(ok, ok + 400)).toContain("kernelStartSteps?.finish();");
    expect(main.slice(ok, ok + 400)).toContain("scheduler.markKernelHealthy();");
  });

  it("the Doctor row reads the follower's state without changing its statuses", () => {
    const { kernelBridgeCheck } = require_(path.join(root, "electron/diagnostics.cjs"));
    const slow = kernelBridgeCheck({
      port: 8765,
      portOpen: false,
      running: true,
      state: {
        bootPending: true,
        bootDone: true,
        downForMs: 1000,
        start: { state: "slow", elapsedMs: 31_000, phase: "indexing", cause: "" },
      },
    });
    expect(slow.status).toBe("Starting");
    expect(slow.detail).toContain("31 s");
    const stuck = kernelBridgeCheck({
      port: 8765,
      portOpen: false,
      running: true,
      state: {
        bootDone: true,
        downForMs: 90_000,
        autoRestartFailed: true,
        start: {
          state: "stuck",
          elapsedMs: 90_000,
          phase: "",
          cause: "ImportError: no module named x",
        },
      },
    });
    expect(stuck.status).toBe("Warning");
    expect(stuck.cause).toContain("ImportError");
  });
});

describe("the microphone and camera permission", () => {
  it("is given to the app's own pages only", () => {
    const d = voiceIpc.mediaPermissionDecision;
    expect(d({ permission: "media", url: "file:///C:/app/index.html" })).toBe(true);
    expect(d({ permission: "media", url: "app://friday/index.html" })).toBe(true);
    // The packaged interface is served from friday://app: it must get the microphone, any other friday host must not.
    expect(d({ permission: "media", url: "friday://app/" })).toBe(true);
    expect(d({ permission: "media", url: "friday://app/index.html" })).toBe(true);
    expect(d({ permission: "media", url: "friday://evil/" })).toBe(false);
    expect(
      d({ permission: "media", url: "http://localhost:8080/", devUrl: "http://localhost:8080" }),
    ).toBe(true);
    expect(
      d({ permission: "media", url: "https://evil.example/", devUrl: "http://localhost:8080" }),
    ).toBe(false);
    expect(
      d({ permission: "media", url: "http://localhost:9999/", devUrl: "http://localhost:8080" }),
    ).toBe(false);
    expect(d({ permission: "media", url: "" })).toBe(false);
    expect(d({ permission: "media", url: "not a url" })).toBe(false);
  });

  it("never grants another permission, whatever the page", () => {
    const d = voiceIpc.mediaPermissionDecision;
    for (const permission of [
      "display-capture",
      "geolocation",
      "notifications",
      "clipboard-read",
    ]) {
      expect(d({ permission, url: "file:///C:/app/index.html" })).toBe(false);
    }
  });
});
