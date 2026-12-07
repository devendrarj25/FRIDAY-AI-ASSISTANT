/**
 * The warm worker pool (electron/plugin-pool.cjs): one worker per verified plugin, a bounded count, a watchdog on every
 * request, no crash report for a worker the pool closed itself. Fake workers, a fake clock: no process, no timers waited on.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const { createPluginPool } = require_(path.resolve("electron/plugin-pool.cjs"));

const flush = () => new Promise((resolve) => setImmediate(resolve));

type Handler = (message: Record<string, unknown>) => void;

function rig(options: { maxWorkers?: number; answer?: boolean } = {}) {
  const spawned: FakeWorker[] = [];
  class FakeWorker {
    killed = false;
    onMsg: Handler[] = [];
    onExit: ((why: string) => void)[] = [];
    sent: Record<string, unknown>[] = [];
    constructor(public spec: { key: string }) {
      spawned.push(this);
      queueMicrotask(() => this.emit({ type: "ready", tools: ["t1"], commands: ["c1"] }));
    }
    emit(message: Record<string, unknown>) {
      this.onMsg.forEach((fn) => fn(message));
    }
    send(message: Record<string, unknown>) {
      this.sent.push(message);
      if (options.answer !== false)
        queueMicrotask(() => this.emit({ id: message["id"], ok: true, result: message["op"] }));
    }
    onMessage(fn: Handler) {
      this.onMsg.push(fn);
    }
    onExitHandler(fn: (why: string) => void) {
      this.onExit.push(fn);
    }
    kill() {
      this.killed = true;
      queueMicrotask(() => this.onExit.forEach((fn) => fn("killed")));
    }
  }
  let now = 1000;
  const timers: { fn: () => void; at: number; live: boolean }[] = [];
  const pool = createPluginPool({
    maxWorkers: options.maxWorkers ?? 2,
    clock: () => now,
    spawnWorker: (spec: { key: string }) => {
      const worker = new FakeWorker(spec);
      return {
        send: (m: Record<string, unknown>) => worker.send(m),
        onMessage: (fn: Handler) => worker.onMessage(fn),
        onExit: (fn: (why: string) => void) => worker.onExitHandler(fn),
        kill: () => worker.kill(),
      };
    },
    setTimer: (fn: () => void, ms: number) => {
      const t = { fn, at: now + ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimer: (t: { live: boolean }) => {
      if (t) t.live = false;
    },
  });
  return {
    pool,
    spawned,
    tick: (ms: number) => {
      now += ms;
      for (const t of timers) {
        if (t.live && t.at <= now) {
          t.live = false;
          t.fn();
        }
      }
    },
    advance: (ms: number) => void (now += ms),
  };
}

const spec = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  scriptFile: "x.mjs",
  cwd: ".",
  ...extra,
});

describe("plugin worker pool", () => {
  it("starts one worker per plugin and reuses it for every request", async () => {
    const { pool, spawned } = rig();
    const info = await pool.start(spec("plugin:a"));
    expect(info).toEqual({ tools: ["t1"], commands: ["c1"] });
    for (let i = 0; i < 5; i += 1) await pool.request(spec("plugin:a"), { op: "invoke" });
    expect(spawned.length).toBe(1);
    expect(pool.stats()).toMatchObject({ live: 1, spawned: 1, requests: 5 });
  });

  it("is bounded: a busy full pool answers POOL_FULL, an idle worker is evicted for a new plugin", async () => {
    const { pool, spawned } = rig({ maxWorkers: 2, answer: false });
    await pool.start(spec("plugin:a"));
    await pool.start(spec("plugin:b"));
    // Both busy (a request in flight each): a third plugin cannot get a worker.
    void pool.request(spec("plugin:a"), { op: "invoke" }).catch(() => undefined);
    void pool.request(spec("plugin:b"), { op: "invoke" }).catch(() => undefined);
    await flush();
    await expect(pool.start(spec("plugin:c"))).rejects.toMatchObject({ code: "POOL_FULL" });
    expect(pool.stats().full).toBe(1);
    expect(spawned.length).toBe(2);
    pool.closeAll("test");
    const again = rig({ maxWorkers: 1 });
    await again.pool.start(spec("plugin:a"));
    await again.pool.start(spec("plugin:b")); // a is idle, so it is evicted
    expect(again.pool.has("plugin:a")).toBe(false);
    expect(again.pool.has("plugin:b")).toBe(true);
    expect(again.spawned[0]!.killed).toBe(true);
  });

  it("kills a worker that stops answering and starts a fresh one next time", async () => {
    const { pool, spawned, tick } = rig({ answer: false });
    await pool.start(spec("plugin:a"));
    const pending = pool.request(spec("plugin:a"), { op: "invoke" }, { timeoutMs: 100 });
    await flush();
    tick(150);
    await expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(spawned[0]!.killed).toBe(true);
    expect(pool.has("plugin:a")).toBe(false);
    await pool.start(spec("plugin:a"));
    expect(spawned.length).toBe(2);
  });

  it("rejects every waiting request when the worker dies, and reports a crash but not its own close", async () => {
    const exits: { why: string; closing: boolean }[] = [];
    const { pool, spawned } = rig({ answer: false });
    const s = spec("plugin:a", {
      onExit: (why: string, info: { closing: boolean }) =>
        exits.push({ why, closing: info.closing }),
    });
    await pool.start(s);
    const waiting = pool.request(s, { op: "invoke" });
    await flush();
    // A crash: the child exits by itself.
    (spawned[0] as unknown as { onExit: ((w: string) => void)[] }).onExit.forEach((fn) =>
      fn("exited (1)"),
    );
    await expect(waiting).rejects.toMatchObject({ code: "WORKER_EXIT" });
    expect(exits).toEqual([{ why: "exited (1)", closing: false }]);
    // Closed by the pool (idle stop, the kill switch): not a crash.
    await pool.start(s);
    pool.close("plugin:a", "idle");
    await Promise.resolve();
    await Promise.resolve();
    expect(exits.at(-1)).toMatchObject({ closing: true });
  });

  it("sweeps idle workers by its own clock when no capability host is bound", async () => {
    const { pool, advance } = rig();
    await pool.start(spec("plugin:a"));
    advance(30_000);
    await pool.start(spec("plugin:b"));
    expect(pool.sweep(undefined, 60_000)).toEqual([]);
    advance(40_000);
    expect(pool.sweep(undefined, 60_000)).toEqual(["plugin:a"]);
    expect(pool.stats().live).toBe(1);
    expect(pool.closeAll("stop-everything")).toBe(1);
  });

  it("whenStopped waits until a killed worker has really exited, so its folder is free (Windows locks it until then)", async () => {
    let finish: () => void = () => undefined;
    const exited = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const pool = createPluginPool({
      spawnWorker: () => {
        let onMessage: Handler = () => undefined;
        queueMicrotask(() => onMessage({ type: "ready", tools: [], commands: [] }));
        return {
          send: () => undefined,
          onMessage: (fn: Handler) => (onMessage = fn),
          onExit: () => undefined,
          kill: () => undefined,
          exited,
        };
      },
    });
    await pool.start(spec("plugin:a"));
    pool.closeAll("test");
    let settled = false;
    const waiting = pool.whenStopped(5000).then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    finish();
    await waiting;
    expect(settled).toBe(true);
    // nothing left to wait for
    await expect(pool.whenStopped(10)).resolves.toBeUndefined();
  });
});
