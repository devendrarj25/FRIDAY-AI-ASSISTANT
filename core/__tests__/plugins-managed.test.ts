/**
 * Plugins start when the work needs them (electron/plugins.cjs): boot registers manifests only (no process, no plugin
 * code, whatever the library size), the first command starts a plugin through the capability host, it answers from one
 * warm worker, the host stops it when idle, an event reaches every plugin that hears it with nothing lost however busy
 * the PC is, Stop everything holds every way in, and a plugin in the main process can never hang FRIDAY. Fake pool and host where a process
 * would start; one real worker test for the message protocol.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pluginId, writePlugin as writeInstalled, writePlugins } from "./helpers/workspace-plugins";
import { removeReleased } from "./helpers/released";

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

/** A plugin the owner has and switched on. */
const writePlugin = (
  root: string,
  slug: string,
  manifest: Record<string, unknown> = {},
  code = "module.exports={register(ctx){ctx.tools.register('ping',()=>'pong');}}",
) => writeInstalled(root, { slug, manifest, code });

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
    has: (key: string) => live.has(key),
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
        tools: ["ping"],
        commands: [],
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
  for (const dir of temps.splice(0)) await removeReleased(dir);
});

describe("boot registers manifests only", () => {
  for (const count of [10, 100, 1000]) {
    it(`${count} plugins: no process, no plugin code, one result each`, async () => {
      const root = temp();
      const marker = path.join(root, "ran.txt");
      writePlugins(
        root,
        Array.from({ length: count }, (_, i) => ({
          slug: `p${String(i).padStart(4, "0")}`,
          manifest: { tools: ["ping"] },
          code: `require("fs").appendFileSync(${JSON.stringify(marker)}, "x");module.exports={register(){}}`,
        })),
      );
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
      expect(plugins.tools(root).length).toBe(count);
      expect(ms).toBeLessThan(count * 20 + 2000); // a stat per plugin, never a start
    });
  }

  it("reports a plugin whose entry file is missing, by name", () => {
    const root = temp();
    const dir = writePlugin(root, "good");
    fs.rmSync(path.join(dir, "index.cjs"));
    const row = plugins.register(root, { id: pluginId("good"), path: dir });
    expect(row.ok).toBe(false);
    expect(row.error).toMatch(/good.*entry is missing/);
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
    const results = await plugins.loadEnabled(root, services(root), { lazy: true });
    expect(results.map((r: Any) => r.id)).toEqual([pluginId("boot-one"), pluginId("later-one")]);
    expect(plugins.status().active).toEqual([]);
    await plugins.loadEnabled(root, services(root), opts);
    expect(plugins.status().active).toEqual([pluginId("boot-one")]);
  });
});

describe("a checked pack answers from one warm worker, started by the host", () => {
  it("starts on the first command, shares one start, stops after the idle time, restarts on the next command", async () => {
    const root = temp();
    writePlugin(root, "warm", { tools: ["ping"] });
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
    expect(pool.calls.filter((c) => c.op === "open").length).toBe(1);
    expect(plugins.status().active).toEqual([pluginId("warm")]);
    expect(plugins.list(root)[0]).toMatchObject({ state: "active", tools: ["ping"] });

    // Not yet idle for long enough: it stays. Past the class time: the host unloads it and the worker closes.
    now += 30_000;
    expect(await host.sweep(now)).toEqual([]);
    now += 120_000;
    expect(await host.sweep(now)).toEqual([pluginId("warm")]);
    expect(plugins.status().active).toEqual([]);
    expect(pool.calls.some((c) => c.op === "close")).toBe(true);
    expect(plugins.list(root)[0]).toMatchObject({ state: "inactive", loaded: false });

    const again = await plugins.invoke(root, "warm", "ping", {}, services(root));
    expect(again.ok).toBe(true);
    expect(pool.calls.filter((c) => c.op === "open").length).toBe(2);
  });

  it("the kill switch stops every plugin and closes the pool", async () => {
    const root = temp();
    writePlugin(root, "warm");
    const pool = fakePool();
    plugins.configureForTests({ pool });
    const host = createCapabilityHost({
      registry: plugins.hostRegistry,
      drivers: { plugin: plugins.hostDriver },
      table: ttlTable,
    });
    plugins.bindHost({ host, roots: root, services: services(root) });
    await plugins.invoke(root, "warm", "ping", {}, services(root));
    expect(plugins.status().active).toEqual([pluginId("warm")]);
    await host.stopAll("halt");
    await plugins.stopAll("halt");
    expect(plugins.status().active).toEqual([]);
    expect(pool.calls.some((c) => c.op === "closeAll")).toBe(true);
  });

  it("a disabled or unknown plugin is refused by the host with its reason", async () => {
    const root = temp();
    writeInstalled(root, { slug: "off", manifest: { enabled: true }, on: false });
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

  it("the owner's Test runs a plugin that is off once, and it is down again after it", async () => {
    const root = temp();
    const id = pluginId("off");
    writePlugin(root, "off");
    const switched = require_(path.resolve("electron/capabilities.cjs")).setEnabled(
      { workspaceRoot: root },
      id,
      false,
    );
    expect(switched.ok).toBe(true);
    const pool = fakePool();
    plugins.configureForTests({ pool });
    const host = createCapabilityHost({
      registry: plugins.hostRegistry,
      drivers: { plugin: plugins.hostDriver },
      table: ttlTable,
    });
    plugins.bindHost({ host, roots: root, services: services(root) });
    expect(await plugins.invoke(root, id, "ping", {}, services(root))).toMatchObject({
      ok: false,
      code: "DISABLED",
    });
    expect(pool.calls).toEqual([]);
    const tested = await plugins.invoke(root, id, "ping", {}, services(root), {
      allowDisabled: true,
    });
    expect(tested).toMatchObject({ ok: true, result: "pong" });
    expect(plugins.status().active).toEqual([]);
    expect(pool.live.size).toBe(0);
  });

  it("a worker that crashes is reported to the host, which waits before the next start", async () => {
    const root = temp();
    writePlugin(root, "warm");
    let exitFn: ((why: string, info: { closing: boolean }) => void) | null = null;
    const pool = fakePool();
    const answer = pool.request;
    pool.request = async (spec: Any, message: Any) => {
      exitFn = spec.onExit;
      return answer(spec, message);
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

describe("events in a running FRIDAY", () => {
  function hookRoot(count: number, hook = "on-turn-complete") {
    const root = temp();
    writePlugins(
      root,
      Array.from({ length: count }, (_, i) => ({
        slug: `h${String(i).padStart(3, "0")}`,
        manifest: { api: 2, hooks: [hook] },
      })),
    );
    return root;
  }
  function managed(root: string, extra: Record<string, unknown> = {}) {
    const pool = fakePool();
    plugins.configureForTests({ pool });
    plugins.bindHost({ host: null, roots: root, services: services(root), ...extra });
    return { pool };
  }
  const hooksFired = (pool: ReturnType<typeof fakePool>) =>
    pool.calls.filter((c) => c.op === "hook");
  const batchOf = (call: Any) => call.message.batch.map((p: Any) => p.ms);

  it("without a running host a hook reaches every subscriber, every time (unchanged)", async () => {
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
      const first = await plugins.dispatch(root, "on-turn-complete", { ms: 1 }, opts);
      expect(first.fired.length).toBe(2);
      const second = await plugins.dispatch(root, "on-turn-complete", { ms: 2 }, opts);
      const third = await plugins.dispatch(root, "on-turn-complete", { ms: 3 }, opts);
      expect(second).toMatchObject({ coalesced: true, fired: [] });
      expect(third).toMatchObject({ coalesced: true });
      expect(hooksFired(pool).length).toBe(2);
      await vi.advanceTimersByTimeAsync(400);
      const calls = hooksFired(pool);
      expect(calls.length).toBe(4);
      expect(calls[3]!.message).toMatchObject({ count: 2, lost: 0 });
      expect(batchOf(calls[3])).toEqual([2, 3]);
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

  it("waits while the PC is busy (the gate), says why, and brings what waited afterwards", async () => {
    vi.useFakeTimers();
    try {
      const root = hookRoot(2);
      let busy: string | null = "loop-lag";
      const { pool } = managed(root, { hookGate: () => busy });
      const opts = { services: services(root) };
      for (const ms of [1, 2, 3])
        expect(await plugins.dispatch(root, "on-turn-complete", { ms }, opts)).toMatchObject({
          deferred: "loop-lag",
          fired: [],
        });
      expect(hooksFired(pool)).toEqual([]);
      busy = null;
      await vi.advanceTimersByTimeAsync(6000);
      expect(hooksFired(pool).map(batchOf)).toEqual([
        [1, 2, 3],
        [1, 2, 3],
      ]);
      expect(plugins.hookStats()["on-turn-complete"].deferred).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("brings every event to every one of 120 plugins, with the right count, and never more than the cap side by side", async () => {
    vi.useFakeTimers();
    try {
      const root = hookRoot(120, "on-error");
      const { pool } = managed(root, { poolMax: 2 });
      const answer = pool.request;
      let now = 0;
      let most = 0;
      pool.request = async (spec: Any, message: Any) => {
        now += 1;
        most = Math.max(most, now);
        await new Promise((resolve) => setTimeout(resolve, 3));
        now -= 1;
        return answer(spec, message);
      };
      const opts = { services: services(root) };
      for (let i = 0; i < 40; i += 1)
        void plugins.dispatch(root, "on-error", { ms: i, error: "x" }, opts);
      await vi.advanceTimersByTimeAsync(10_000);
      const seen = new Map<string, number[]>();
      for (const call of hooksFired(pool))
        seen.set(call.key, [...(seen.get(call.key) ?? []), ...batchOf(call)]);
      expect(seen.size).toBe(120);
      for (const events of seen.values())
        expect(events).toEqual(Array.from({ length: 40 }, (_, i) => i));
      expect(most).toBeLessThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an event that finds every worker busy waits for one, it is not lost", async () => {
    vi.useFakeTimers();
    try {
      const root = hookRoot(1);
      const { pool } = managed(root);
      const answer = pool.request;
      let full = 3;
      pool.request = async (spec: Any, message: Any) => {
        if (message.op === "hook" && full-- > 0)
          throw Object.assign(new Error("every plugin worker is busy"), { code: "POOL_FULL" });
        return answer(spec, message);
      };
      const opts = { services: services(root) };
      await plugins.dispatch(root, "on-turn-complete", { ms: 7 }, opts);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(hooksFired(pool).map(batchOf)).toEqual([[7]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a plugin whose events fail again and again rests, the others go on", async () => {
    const root = hookRoot(2);
    const { pool } = managed(root);
    plugins.configureForTests({ hookPolicies: { "on-turn-complete": { coalesceMs: 0 } } });
    const answer = pool.request;
    pool.request = async (spec: Any, message: Any): Promise<Any> =>
      spec.key.includes("h000") ? { ok: false, error: "broken" } : answer(spec, message);
    const opts = { services: services(root) };
    const fired: number[] = [];
    for (let i = 0; i < 6; i += 1)
      fired.push((await plugins.dispatch(root, "on-turn-complete", {}, opts)).fired.length);
    expect(fired).toEqual([2, 2, 2, 2, 1, 1]);
    expect(plugins.status().paused).toEqual([pluginId("h000")]);
    const row = plugins.list(root).find((one: Any) => one.id === pluginId("h000"));
    expect(row).toMatchObject({ paused: true, error: "broken" });
  });

  it("a named plugin (the owner's own run) goes at once, whatever the policy says", async () => {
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
    expect(hooksFired(pool).length).toBe(1);
  });

  it("Stop everything refuses every way in and forgets what waited", async () => {
    vi.useFakeTimers();
    try {
      const root = hookRoot(1);
      let halted = false;
      const svc = { ...services(root), isHalted: () => halted };
      const { pool } = managed(root, { services: svc });
      const opts = { services: svc };
      await plugins.dispatch(root, "on-turn-complete", { ms: 1 }, opts);
      await plugins.dispatch(root, "on-turn-complete", { ms: 2 }, opts);
      halted = true;
      await plugins.stopAll("halt");
      await vi.advanceTimersByTimeAsync(5000);
      expect(hooksFired(pool).length).toBe(1);
      for (const answer of [
        await plugins.dispatch(root, "on-app-start", {}, opts),
        await plugins.dispatch(root, "on-turn-complete", {}, { ...opts, pluginId: "h000" }),
        await plugins.dispatch(
          root,
          "on-turn-complete",
          {},
          { ...opts, pluginId: "h000", test: true },
        ),
        await plugins.invoke(root, "h000", "ping", {}, svc),
        await plugins.load(root, "h000", svc),
      ]) {
        expect(answer).toMatchObject({ ok: false, halted: true });
        expect(answer.error).toMatch(/Stop everything is on/);
      }
      expect(hooksFired(pool).length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("work that was under way at the stop is not started again, and nothing starts while FRIDAY closes", async () => {
    const root = hookRoot(1);
    const { pool } = managed(root);
    let sent = 0;
    pool.request = async () => {
      sent += 1;
      void plugins.stopAll("quit");
      throw Object.assign(new Error("the plugin worker stopped"), { code: "WORKER_EXIT" });
    };
    const opts = { services: services(root) };
    const answer = await plugins.dispatch(root, "on-turn-complete", {}, opts);
    expect(answer.fired).toEqual([expect.objectContaining({ ok: false, halted: true })]);
    expect(sent).toBe(1);
    expect(await plugins.dispatch(root, "on-app-start", {}, opts)).toMatchObject({ halted: true });
  });

  it("a plugin FRIDAY closes herself while it hears an event has not failed; one that dies has", async () => {
    const root = hookRoot(1);
    const { pool } = managed(root);
    const row = () => plugins.list(root).find((one: { id: string }) => one.id.endsWith("h000"));
    const opts = { services: services(root), pluginId: row()!.id };
    let why = "unloaded";
    let begun = true;
    let sent = 0;
    pool.request = async () => {
      sent += 1;
      throw Object.assign(new Error(`the plugin worker stopped: ${why}`), {
        code: "WORKER_EXIT",
        begun,
        why,
      });
    };
    // More often than the four failures that would make a plugin rest.
    for (let n = 0; n < 5; n += 1)
      expect(await plugins.dispatch(root, "on-turn-complete", {}, opts)).toMatchObject({
        ok: true,
        fired: [expect.objectContaining({ ok: false, closed: true })],
      });
    expect(sent).toBe(5);
    expect(row()!.lastRun).toBeNull();

    // Closed before it had begun: sent again while it is on, never once it is off.
    begun = false;
    sent = 0;
    await plugins.dispatch(root, "on-turn-complete", {}, opts);
    expect(sent).toBe(3);

    begun = true;
    why = "exit 1";
    await plugins.dispatch(root, "on-turn-complete", {}, opts);
    expect(row()!.lastRun).toMatchObject({ ok: false, error: expect.stringMatching(/exit 1/) });
  });

  it("reads the filters of a hook from the manifest: onlyOnError, pathGlob, match, minIntervalMs", async () => {
    const root = temp();
    writePlugin(root, "picky", {
      hooks: [{ hook: "on-file-change", when: { pathGlob: "src/**/*.ts", minIntervalMs: 60_000 } }],
    });
    writePlugin(root, "zoomer", {
      hooks: [{ hook: "on-meeting-start", when: { match: { app: "zoom" } } }],
    });
    expect(plugins.declaredHooks({ hooks: [{ hook: "on-file-change" }, "on-idle"] })).toEqual([
      "on-file-change",
      "on-idle",
    ]);
    const { pool } = managed(root);
    plugins.configureForTests({
      hookPolicies: {
        "on-file-change": { coalesceMs: 0, minGapMs: 0 },
        "on-meeting-start": { coalesceMs: 0 },
      },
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
    expect(
      (await plugins.dispatch(root, "on-meeting-start", { app: "Teams" }, opts)).fired.length,
    ).toBe(0);
    expect(
      (await plugins.dispatch(root, "on-meeting-start", { app: "Zoom" }, opts)).fired.length,
    ).toBe(1);
  });
});

describe("the real warm worker (one process, many messages)", () => {
  it("loads a verified plugin once and answers commands and hooks from the same process", async () => {
    const root = temp();
    writePlugin(
      root,
      "real",
      { hooks: ["on-turn-complete"] },
      `let n = 0;
module.exports = {
  register(ctx) { ctx.tools.register("count", () => ({ n: ++n, pid: process.pid })); },
  "on-turn-complete": (payload) => ({ seen: payload.ms, n: ++n, pid: process.pid }),
};`,
    );
    const svc = services(root);
    try {
      const a = await plugins.invoke(root, "real", "count", {}, svc);
      const b = await plugins.invoke(root, "real", "count", {}, svc);
      expect(a.ok).toBe(true);
      expect(b.result.n).toBe(a.result.n + 1);
      expect(b.result.pid).toBe(a.result.pid);
      const hook = await plugins.dispatch(root, "on-turn-complete", { ms: 7 }, { services: svc });
      expect(hook.fired[0]).toMatchObject({ ok: true, result: { seen: 7, pid: a.result.pid } });
      expect(plugins.status().pool.live).toBe(1);
    } finally {
      await plugins.stopAll("test");
    }
    expect(plugins.status().pool.live).toBe(0);
  }, 30000);
});
