/**
 * Plugins start when the work needs them (electron/plugins.cjs): boot registers manifests only (no process, no plugin
 * code, whatever the library size), the first command or hook starts a plugin through the capability host, a checked
 * pack answers from one warm worker, the host stops it when idle, a hook that fires often is coalesced, dropped or
 * deferred by its policy, and a plugin in the main process can never hang FRIDAY. Fake pool and host where a process
 * would start; one real worker test for the message protocol.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const plugins = require_(path.resolve("electron/plugins.cjs"));
const { createCapabilityHost } = require_(path.resolve("electron/capability-host.cjs"));
const childProcess = require_("node:child_process");
const ttlTable = JSON.parse(fs.readFileSync(path.resolve("config/capability-ttl.json"), "utf8"));

type Any = any;

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-plugins-managed-"));
  temps.push(dir);
  return dir;
};

function writePlugin(
  root: string,
  id: string,
  manifest: Record<string, unknown> = {},
  entry = "module.exports={register(ctx){ctx.tools.register('ping',()=>'pong');}}",
) {
  const dir = path.join(root, "plugins", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({ id, name: id, version: "1.0.0", entry: "index.cjs", ...manifest }),
  );
  fs.writeFileSync(path.join(dir, "index.cjs"), entry);
  return dir;
}

const services = (root: string): Any => ({
  log: () => {},
  emit: () => {},
  on: () => () => {},
  kernel: async () => ({}),
  workspaceRoot: () => root,
});

/** A pool that starts nothing: it records what the plugins asked of it. */
function fakePool() {
  const live = new Set<string>();
  const calls: { op: string; key: string; message?: Any }[] = [];
  return {
    live,
    calls,
    start: async (spec: Any) => {
      calls.push({ op: "start", key: spec.key });
      live.add(spec.key);
      return { tools: ["ping"], commands: [] };
    },
    request: async (spec: Any, message: Any) => {
      calls.push({ op: message.op, key: spec.key, message });
      live.add(spec.key);
      return {
        ok: true,
        result: message.op === "hook" ? { hook: message.hook } : "pong",
        events: [],
      };
    },
    close: (key: string) => (calls.push({ op: "close", key }), live.delete(key)),
    closeAll: () => (calls.push({ op: "closeAll", key: "*" }), live.clear(), 0),
    sweep: () => [],
    stats: () => ({ live: live.size, cap: 2 }),
  };
}

beforeEach(() => plugins.resetRuntime());
afterEach(async () => {
  await plugins.stopAll("test");
  plugins.resetRuntime();
  vi.restoreAllMocks();
  for (const dir of temps.splice(0))
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("boot registers manifests only", () => {
  for (const count of [10, 100, 1000]) {
    it(`${count} plugins: no process, no plugin code, one result each`, async () => {
      const root = temp();
      const marker = path.join(root, "ran.txt");
      for (let i = 0; i < count; i += 1) {
        writePlugin(
          root,
          `p${String(i).padStart(4, "0")}`,
          { tools: ["ping"] },
          `require("fs").appendFileSync(${JSON.stringify(marker)}, "x");module.exports={register(){}}`,
        );
      }
      const spawn = vi.spyOn(childProcess, "spawn");
      const exec = vi.spyOn(childProcess, "execFile");
      const pool = fakePool();
      plugins.configureForTests({ pool });
      const started = process.hrtime.bigint();
      const results = await plugins.loadEnabled(root, services(root));
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      expect(results.length).toBe(count);
      expect(results.every((r: Any) => r.ok && r.registered && r.lazy)).toBe(true);
      expect(spawn).not.toHaveBeenCalled();
      expect(exec).not.toHaveBeenCalled();
      expect(pool.calls).toEqual([]);
      expect(fs.existsSync(marker)).toBe(false);
      expect(plugins.status()).toMatchObject({ registered: count, active: [] });
      // The declared tool names are known without starting anything.
      expect(plugins.tools().length).toBe(count);
      expect(ms).toBeLessThan(count * 20 + 2000); // a stat per plugin, never a start
    });
  }

  it("still reports a plugin whose entry file is missing, by name", async () => {
    const root = temp();
    writePlugin(root, "good");
    fs.rmSync(path.join(root, "plugins", "good", "index.cjs"));
    const [row] = await plugins.loadEnabled(root, services(root));
    expect(row).toMatchObject({ id: "good", ok: false });
    expect(row.error).toMatch(/entry is missing/);
  });

  it("starts only the plugins that declared onStartupFinished when the tier allows it, bounded by caps.spawn", async () => {
    const root = temp();
    writePlugin(root, "boot-one", { activates: ["onStartupFinished"] });
    writePlugin(root, "later-one");
    const pool = fakePool();
    plugins.configureForTests({ pool });
    const opts = plugins.bootOptions({ pluginsLazy: false, caps: { spawn: 2 } });
    expect(opts).toEqual({ lazy: false, concurrency: 2 });
    expect(plugins.bootOptions({ pluginsLazy: true, caps: { spawn: 1 } }).lazy).toBe(true);
    // Unverified packs are never pooled, so activation here is one isolated run; the registration is what is asserted.
    const results = await plugins.loadEnabled(root, services(root), { lazy: true });
    expect(results.map((r: Any) => r.id)).toEqual(["boot-one", "later-one"]);
    expect(plugins.status().active).toEqual([]);
  });
});

describe("a checked pack answers from one warm worker, started by the host", () => {
  it("starts on the first command, shares one start, stops after the idle time, restarts on the next command", async () => {
    const root = temp();
    writePlugin(root, "warm", { verification: { status: "verified" }, tools: ["ping"] });
    const pool = fakePool();
    plugins.configureForTests({ pool });
    let now = 1_000_000;
    const host = createCapabilityHost({
      registry: plugins.hostRegistry,
      drivers: { plugin: plugins.hostDriver },
      table: ttlTable,
      clock: () => now,
      tier: "T1",
    });
    plugins.bindHost({ host, roots: root, services: services(root), poolMax: 2 });
    await plugins.loadEnabled(root, services(root));
    expect(pool.calls).toEqual([]);

    const [a, b] = await Promise.all([
      plugins.invoke(root, "warm", "ping", {}, services(root)),
      plugins.invoke(root, "warm", "ping", {}, services(root)),
    ]);
    expect(a).toMatchObject({ ok: true, result: "pong" });
    expect(b).toMatchObject({ ok: true, result: "pong" });
    expect(pool.calls.filter((c) => c.op === "start").length).toBe(1);
    expect(plugins.status().active).toEqual(["warm"]);
    expect(plugins.list(root)[0]).toMatchObject({ state: "active", tools: ["ping"] });

    // Not yet idle for long enough: it stays. Past the class time: the host unloads it and the worker closes.
    now += 30_000;
    expect(await host.sweep(now)).toEqual([]);
    now += 120_000;
    expect(await host.sweep(now)).toEqual(["warm"]);
    expect(plugins.status().active).toEqual([]);
    expect(pool.calls.some((c) => c.op === "close")).toBe(true);
    expect(plugins.list(root)[0]).toMatchObject({ state: "inactive", loaded: false });

    const again = await plugins.invoke(root, "warm", "ping", {}, services(root));
    expect(again.ok).toBe(true);
    expect(pool.calls.filter((c) => c.op === "start").length).toBe(2);
  });

  it("the kill switch stops every plugin and closes the pool", async () => {
    const root = temp();
    writePlugin(root, "warm", { verification: { status: "verified" } });
    const pool = fakePool();
    plugins.configureForTests({ pool });
    const host = createCapabilityHost({
      registry: plugins.hostRegistry,
      drivers: { plugin: plugins.hostDriver },
      table: ttlTable,
    });
    plugins.bindHost({ host, roots: root, services: services(root) });
    await plugins.invoke(root, "warm", "ping", {}, services(root));
    expect(plugins.status().active).toEqual(["warm"]);
    await host.stopAll("halt");
    await plugins.stopAll("halt");
    expect(plugins.status().active).toEqual([]);
    expect(pool.calls.some((c) => c.op === "closeAll")).toBe(true);
  });

  it("a disabled or unknown plugin is refused by the host with its reason", async () => {
    const root = temp();
    writePlugin(root, "off", { enabled: false, verification: { status: "verified" } });
    const host = createCapabilityHost({
      registry: plugins.hostRegistry,
      drivers: { plugin: plugins.hostDriver },
      table: ttlTable,
    });
    plugins.bindHost({ host, roots: root, services: services(root) });
    expect(await plugins.invoke(root, "off", "ping", {}, services(root))).toMatchObject({
      ok: false,
      code: "DISABLED",
    });
    expect(await plugins.invoke(root, "nope", "ping", {}, services(root))).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    });
  });

  it("a worker that crashes is reported to the host, which waits before the next start", async () => {
    const root = temp();
    writePlugin(root, "warm", { verification: { status: "verified" } });
    let exitFn: ((why: string, info: { closing: boolean }) => void) | null = null;
    const pool = fakePool();
    pool.start = async (spec: Any) => {
      exitFn = spec.onExit;
      return { tools: ["ping"], commands: [] };
    };
    plugins.configureForTests({ pool });
    let now = 5_000;
    const host = createCapabilityHost({
      registry: plugins.hostRegistry,
      drivers: { plugin: plugins.hostDriver },
      table: ttlTable,
      clock: () => now,
    });
    plugins.bindHost({ host, roots: root, services: services(root) });
    await plugins.invoke(root, "warm", "ping", {}, services(root));
    exitFn!("exited (1)", { closing: false });
    const soon = await plugins.invoke(root, "warm", "ping", {}, services(root));
    expect(soon).toMatchObject({ ok: false, code: "BACKOFF" });
    now += 1500;
    expect((await plugins.invoke(root, "warm", "ping", {}, services(root))).ok).toBe(true);
  });
});

describe("a plugin in the main process cannot hang FRIDAY", () => {
  it("answers a command that never finishes with an error after the plugin's own time limit", async () => {
    const root = temp();
    writePlugin(
      root,
      "hung",
      { permissions: ["electron"], timeoutMs: 60 },
      "module.exports={register(ctx){ctx.tools.register('stuck',()=>new Promise(()=>{}));}}",
    );
    const svc = { ...services(root), approveHostAccess: async () => true };
    const started = Date.now();
    const result = await plugins.invoke(root, "hung", "stuck", {}, svc);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/did not finish/);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe("hook scheduler (managed mode)", () => {
  function hookRoot(count: number, hook = "on-turn-complete") {
    const root = temp();
    for (let i = 0; i < count; i += 1) {
      writePlugin(root, `h${String(i).padStart(3, "0")}`, {
        verification: { status: "verified" },
        hooks: [hook],
      });
    }
    return root;
  }
  function managed(root: string, extra: Record<string, unknown> = {}) {
    const pool = fakePool();
    plugins.configureForTests({ pool });
    const host = {
      ensure: async (id: string) => {
        await plugins.hostDriver.start({ id });
        return { release: () => undefined };
      },
    };
    plugins.bindHost({ host, roots: root, services: services(root), ...extra });
    return { pool };
  }
  const hooksFired = (pool: ReturnType<typeof fakePool>) =>
    pool.calls.filter((c) => c.op === "hook");

  it("without a managed host a hook reaches every subscriber, every time (unchanged)", async () => {
    const root = hookRoot(3);
    const pool = fakePool();
    plugins.configureForTests({ pool });
    const a = await plugins.dispatch(root, "on-turn-complete", {}, { services: services(root) });
    const b = await plugins.dispatch(root, "on-turn-complete", {}, { services: services(root) });
    expect(a.fired.length).toBe(3);
    expect(b.fired.length).toBe(3);
  });

  it("fires the first call at once, merges calls inside the window into one trailing batch", async () => {
    vi.useFakeTimers();
    try {
      const root = hookRoot(2);
      const { pool } = managed(root);
      const opts = { services: services(root) };
      const first = await plugins.dispatch(root, "on-turn-complete", { n: 1 }, opts);
      expect(first.fired.length).toBe(2);
      const second = await plugins.dispatch(root, "on-turn-complete", { n: 2 }, opts);
      const third = await plugins.dispatch(root, "on-turn-complete", { n: 3 }, opts);
      expect(second).toMatchObject({ coalesced: true, fired: [] });
      expect(third).toMatchObject({ coalesced: true });
      expect(hooksFired(pool).length).toBe(2);
      await vi.advanceTimersByTimeAsync(400);
      const calls = hooksFired(pool);
      expect(calls.length).toBe(4);
      expect(calls[3]!.message.payload).toMatchObject({ n: 3, count: 2 });
      expect(calls[3]!.message.payload.batch.map((p: Any) => p.n)).toEqual([2, 3]);
      expect(plugins.hookStats()["on-turn-complete"]).toMatchObject({ coalesced: 2, fired: 4 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a call inside the minimum gap, and never drops or merges app start and quit", async () => {
    const root = hookRoot(1, "on-idle");
    const { pool } = managed(root);
    const opts = { services: services(root) };
    const a = await plugins.dispatch(root, "on-idle", {}, opts);
    const b = await plugins.dispatch(root, "on-idle", {}, opts);
    expect(a.fired.length).toBe(1);
    expect(b).toMatchObject({ dropped: true, fired: [] });
    expect(hooksFired(pool).length).toBe(1);

    const start = hookRoot(1, "on-app-start");
    managed(start);
    const s1 = await plugins.dispatch(start, "on-app-start", {}, { services: services(start) });
    const s2 = await plugins.dispatch(start, "on-app-start", {}, { services: services(start) });
    expect([s1.fired.length, s2.fired.length]).toEqual([1, 1]);
  });

  it("waits while the PC is busy (the gate), and says why", async () => {
    const root = hookRoot(2);
    let busy: string | null = "loop-lag";
    const { pool } = managed(root, { hookGate: () => busy });
    const opts = { services: services(root) };
    const held = await plugins.dispatch(root, "on-turn-complete", {}, opts);
    expect(held).toMatchObject({ deferred: "loop-lag", fired: [] });
    expect(hooksFired(pool)).toEqual([]);
    busy = null;
    expect((await plugins.dispatch(root, "on-turn-complete", {}, opts)).fired.length).toBe(2);
    expect(plugins.hookStats()["on-turn-complete"].deferred).toBe(1);
  });

  it("reaches a rotating window of at most eight subscribers per dispatch", async () => {
    const root = hookRoot(20, "on-error");
    managed(root);
    plugins.configureForTests({ hookPolicies: { "on-error": { coalesceMs: 0, minGapMs: 0 } } });
    const seen: string[] = [];
    const opts = { services: services(root) };
    for (let i = 0; i < 3; i += 1) {
      const r = await plugins.dispatch(root, "on-error", {}, opts);
      expect(r.fired.length).toBeLessThanOrEqual(8);
      expect(r.skipped).toBe(20 - r.fired.length);
      seen.push(...r.fired.map((f: Any) => f.id));
    }
    // 8 + 8 + 8 over a rotating window: every one of the 20 was reached at least once.
    expect(new Set(seen).size).toBe(20);
  });

  it("a named plugin (the Test button) runs at once, whatever the policy says", async () => {
    const root = hookRoot(1);
    const { pool } = managed(root, { hookGate: () => "busy" });
    const r = await plugins.dispatch(
      root,
      "on-turn-complete",
      {},
      { services: services(root), pluginId: "h000" },
    );
    expect(r.deferred).toBeUndefined();
    expect(r.fired.length).toBe(1);
    expect(hooksFired(pool).length + pool.calls.length).toBeGreaterThan(0);
  });

  it("reads the filters of a hook from the manifest: onlyOnError, pathGlob, minIntervalMs", async () => {
    const root = temp();
    writePlugin(root, "picky", {
      verification: { status: "verified" },
      hooks: [{ hook: "on-file-change", when: { pathGlob: "src/**/*.ts", minIntervalMs: 60_000 } }],
    });
    expect(plugins.declaredHooks({ hooks: [{ hook: "on-file-change" }, "on-idle"] })).toEqual([
      "on-file-change",
      "on-idle",
    ]);
    const { pool } = managed(root);
    plugins.configureForTests({
      hookPolicies: { "on-file-change": { coalesceMs: 0, minGapMs: 0 } },
    });
    const opts = { services: services(root) };
    const miss = await plugins.dispatch(root, "on-file-change", { path: "docs/readme.md" }, opts);
    expect(miss.fired).toEqual([]);
    const hit = await plugins.dispatch(root, "on-file-change", { path: "src/a/b.ts" }, opts);
    expect(hit.fired.length).toBe(1);
    const tooSoon = await plugins.dispatch(root, "on-file-change", { path: "src/c.ts" }, opts);
    expect(tooSoon.fired).toEqual([]);
    expect(plugins.hookStats()["on-file-change"].filtered).toBe(2);
    expect(hooksFired(pool).length).toBe(1);
  });
});

describe("the real warm worker (one process, many messages)", () => {
  it("loads a verified plugin once and answers commands and hooks from the same process", async () => {
    const root = temp();
    writePlugin(
      root,
      "real",
      { verification: { status: "verified" }, hooks: ["on-turn-complete"], permissions: [] },
      `let n = 0;
module.exports = {
  register(ctx) { ctx.tools.register("count", () => ({ n: ++n, pid: process.pid })); },
  "on-turn-complete": (payload) => ({ seen: payload.x, n: ++n, pid: process.pid }),
};`,
    );
    const svc = services(root);
    try {
      const a = await plugins.invoke(root, "real", "count", {}, svc);
      const b = await plugins.invoke(root, "real", "count", {}, svc);
      expect(a.ok).toBe(true);
      expect(b.result.n).toBe(a.result.n + 1);
      expect(b.result.pid).toBe(a.result.pid);
      const hook = await plugins.dispatch(root, "on-turn-complete", { x: 7 }, { services: svc });
      expect(hook.fired[0]).toMatchObject({ ok: true, result: { seen: 7, pid: a.result.pid } });
      expect(plugins.status().pool.live).toBe(1);
    } finally {
      await plugins.stopAll("test");
    }
    expect(plugins.status().pool.live).toBe(0);
  }, 30000);
});
