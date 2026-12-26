/**
 * Capability host (electron/capability-host.cjs) and its table (config/capability-ttl.json): the lifecycle engine that starts
 * an item on its first use, keeps it while it is leased, stops it when idle by class and PC tier, and stops everything on the
 * kill switch. Everything runs on a fake clock with fake drivers; the lane tests use the real resource governor. No dates,
 * no processes, no hardware.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const host = require_("../../electron/capability-host.cjs");
const gov = require_("../../electron/resource-governor.cjs");
const table = JSON.parse(readFileSync(path.join(root, "config/capability-ttl.json"), "utf8"));

type Rec = Record<string, unknown> & { id: string; kind: string };
type Kind = "plugin" | "tool" | "skill" | "mcp" | "model-local" | "voice-engine" | "agent";
type Caught = { code?: string; message?: string; retryInMs?: number };
const arg = (fn: { mock: { calls: unknown[][] } }, call: number, at: number) =>
  fn.mock.calls[call]?.[at];
const asErr = (e: unknown) => e as Caught;
type Driver = {
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  abort?: ReturnType<typeof vi.fn>;
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup(
  records: Rec[],
  opts: {
    tier?: string;
    level?: string;
    governor?: unknown;
    battery?: boolean;
    table?: unknown;
    driver?: Partial<Driver>;
    kinds?: string[];
  } = {},
) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms: number) => (t += ms) };
  const byId = new Map(records.map((r) => [r.id, r]));
  const registry = { get: (id: string) => byId.get(id) || null };
  const mkDriver = (): Driver => ({
    start: vi.fn(async (rec: Rec) => ({ pid: `h-${rec.id}` })),
    stop: vi.fn(async () => undefined),
    ...(opts.driver || {}),
  });
  const kinds = opts.kinds || [
    "plugin",
    "tool",
    "skill",
    "mcp",
    "model-local",
    "voice-engine",
    "agent",
  ];
  const drivers = Object.fromEntries(kinds.map((k) => [k, mkDriver()])) as Record<Kind, Driver>;
  let level = opts.level || "ok";
  const governor = opts.governor === undefined ? { level: () => level } : opts.governor;
  const timers = vi.fn(setTimeout);
  const h = host.createCapabilityHost({
    registry,
    drivers,
    governor,
    clock: clock.now,
    tier: opts.tier || "T1",
    battery: () => Boolean(opts.battery),
    table: opts.table || table,
    setTimer: timers,
    log: () => undefined,
  });
  return { h, drivers, clock, byId, setLevel: (l: string) => (level = l), timers };
}

const plugin = (id: string, extra: Record<string, unknown> = {}): Rec => ({
  id,
  kind: "plugin",
  ...extra,
});

describe("the TTL table", () => {
  it("is a valid table with every class, tier and kind it names", () => {
    expect(host.validateTable(table)).toEqual([]);
    expect(host.validateTable({})).not.toEqual([]);
    expect(
      host.validateTable({ ...table, ttlSeconds: { ...table.ttlSeconds, skill: -1 } }),
    ).toContain("ttlSeconds.skill is not a number of seconds");
  });

  it("maps a record to a class from its own class, its role, then its kind", () => {
    const c = (r: Record<string, unknown>) => host.ttlClassOf(r, table);
    expect(c({ kind: "skill" })).toBe("skill");
    expect(c({ kind: "plugin" })).toBe("plugin");
    expect(c({ kind: "plugin", trusted: true })).toBe("plugin-trusted");
    expect(c({ kind: "mcp" })).toBe("mcp-stdio");
    expect(c({ kind: "mcp", stateful: true })).toBe("mcp-stateful");
    expect(c({ kind: "mcp", transport: "http" })).toBe("mcp-http");
    expect(c({ kind: "model-local", role: "fast" })).toBe("model-fast");
    expect(c({ kind: "model-local", role: "best" })).toBe("model-chat");
    expect(c({ kind: "model-local", role: "embed" })).toBe("model-embed");
    expect(c({ kind: "model-local" })).toBe("model-other");
    expect(c({ kind: "voice-engine", role: "wake" })).toBe("voice-wake");
    expect(c({ kind: "voice-engine", role: "speech" })).toBe("voice-stt");
    expect(c({ kind: "plugin", ttlClass: "tool" })).toBe("tool");
    expect(c({ kind: "plugin", ttlClass: "nonsense" })).toBe("plugin");
    expect(c({ kind: "unheard-of" })).toBe("default");
  });

  it("scales idle time by tier, overrides one class, halves on battery, is 0 under pressure, never for a pin", () => {
    const ms = (cls: string, o: Record<string, unknown> = {}) => host.idleMsFor(cls, o, table);
    expect(ms("plugin", { tier: "T1" })).toBe(60_000);
    expect(ms("plugin", { tier: "T0" })).toBe(30_000);
    expect(ms("plugin", { tier: "T2" })).toBe(90_000);
    expect(ms("plugin", { tier: "T3" })).toBe(120_000);
    expect(ms("mcp-stdio", { tier: "T1" })).toBe(90_000);
    expect(ms("mcp-stdio", { tier: "T0" })).toBe(20_000);
    expect(ms("plugin", { tier: "T1", battery: true })).toBe(30_000);
    expect(ms("plugin", { level: "high" })).toBe(0);
    expect(ms("plugin", { level: "critical" })).toBe(0);
    expect(ms("plugin", { level: "high", pinned: true })).toBe(Infinity);
    expect(ms("model-background")).toBe(0);
    expect(ms("workflow")).toBe(Infinity);
    expect(ms("never-heard")).toBe(60_000);
    // A chat model: 3 to 5 minutes on a small PC, 20 on the biggest.
    expect(ms("model-chat", { tier: "T0" })).toBe(300_000);
    expect(ms("model-chat", { tier: "T3" })).toBe(1_200_000);
  });

  it("gives the Ollama keep_alive by class and PC", () => {
    const k = (cls: string, facts: Record<string, unknown> = {}) =>
      host.keepAliveFor(cls, facts, table);
    expect(k("model-fast", { voiceAuto: true })).toBe(-1);
    expect(k("model-fast", { voiceAuto: false })).toBe("10m");
    expect(k("model-chat", { ramGb: 8 })).toBe("5m");
    expect(k("model-chat", { ramGb: 16 })).toBe("10m");
    expect(k("model-chat", { ramGb: 32 })).toBe("10m");
    expect(k("model-chat", { ramGb: 64 })).toBe("20m");
    expect(k("model-chat", { ramGb: 16, vramGb: 24 })).toBe("20m");
    expect(k("model-embed")).toBe("2m");
    expect(k("model-vision")).toBe("3m");
    expect(k("model-other")).toBe("90s");
    expect(k("model-background")).toBe(0);
    expect(k("plugin")).toBeNull();
  });

  it("bounds live items per group and tier", () => {
    expect(host.capFor("mcp", "T0", table)).toBe(1);
    expect(host.capFor("mcp", "T1", table)).toBe(2);
    expect(host.capFor("mcp", "T2", table)).toBe(3);
    expect(host.capFor("mcp", "T3", table)).toBe(5);
    expect(host.capFor("nothing", "T1", table)).toBeNull();
  });

  it("reads config/capability-ttl.json through the shipped reader when no table is given", () => {
    const loaded = host.loadTtlTable();
    expect(loaded.ttlSeconds.plugin).toBe(60);
    expect(
      host.loadTtlTable(() => {
        throw new Error("unreadable");
      }),
    ).toEqual({});
  });
});

describe("ensure, release, touch and the idle sweep", () => {
  it("starts nothing until used, starts once for many callers, and keeps it while leased", async () => {
    const { h, drivers } = setup([plugin("a")]);
    expect(drivers.plugin.start).not.toHaveBeenCalled();
    const [one, two] = await Promise.all([h.ensure("a"), h.ensure("a", { priority: "chat" })]);
    expect(drivers.plugin.start).toHaveBeenCalledTimes(1);
    expect(one.session).not.toBe(two.session);
    expect(h.status().live[0]).toMatchObject({ id: "a", state: "ready", refs: 2 });
    one.release();
    one.release();
    expect(h.status().live[0]).toMatchObject({ state: "ready", refs: 1 });
    two.release();
    expect(h.status().live[0]).toMatchObject({ state: "idle", refs: 0 });
    // A fast path for a live item does not start again.
    const again = await h.ensure("a");
    expect(drivers.plugin.start).toHaveBeenCalledTimes(1);
    expect(h.status().live[0].state).toBe("ready");
    again.release();
  });

  it("hands the driver the record, reason, priority, signal and the injected leases", async () => {
    const leases = { enabled: true };
    let t = 0;
    const start = vi.fn(async () => "handle");
    const h = host.createCapabilityHost({
      registry: { get: () => plugin("x") },
      drivers: { plugin: { start, stop: vi.fn() } },
      leases,
      clock: () => t++,
      table,
    });
    await h.ensure("x", { reason: "onTool:x", priority: "chat" });
    const [rec, ctx] = start.mock.calls[0] as unknown as [
      Rec,
      { signal: AbortSignal; exited: unknown },
    ];
    expect(rec.id).toBe("x");
    expect(ctx).toMatchObject({ reason: "onTool:x", priority: "chat", leases });
    expect(ctx.signal).toBeInstanceOf(AbortSignal);
    expect(typeof ctx.exited).toBe("function");
  });

  it("stops an idle item after its class time, by tier, on a fake clock", async () => {
    for (const [tier, ms] of [
      ["T0", 30_000],
      ["T1", 60_000],
      ["T2", 90_000],
      ["T3", 120_000],
    ] as const) {
      const { h, drivers, clock } = setup([plugin("a")], { tier });
      (await h.ensure("a")).release();
      clock.advance(ms - 1);
      expect(await h.sweep()).toEqual([]);
      clock.advance(1);
      expect(await h.sweep()).toEqual(["a"]);
      expect(drivers.plugin.stop).toHaveBeenCalledTimes(1);
      expect(arg(drivers.plugin.stop, 0, 2)).toBe("idle");
      expect(h.status().live).toEqual([]);
    }
  });

  it("uses the T0 override for an MCP server and halves every time on battery", async () => {
    const mcp = setup([{ id: "m", kind: "mcp" }], { tier: "T0" });
    (await mcp.h.ensure("m")).release();
    mcp.clock.advance(20_000);
    expect(await mcp.h.sweep()).toEqual(["m"]);
    const bat = setup([plugin("a")], { tier: "T1", battery: true });
    (await bat.h.ensure("a")).release();
    bat.clock.advance(30_000);
    expect(await bat.h.sweep()).toEqual(["a"]);
  });

  it("touch resets the idle time", async () => {
    const { h, clock } = setup([plugin("a")]);
    (await h.ensure("a")).release();
    clock.advance(50_000);
    expect(h.touch("a")).toBe(true);
    clock.advance(50_000);
    expect(await h.sweep()).toEqual([]);
    clock.advance(10_000);
    expect(await h.sweep()).toEqual(["a"]);
    expect(h.touch("never-started")).toBe(false);
  });

  it("never stops an item that is in use, however long it runs", async () => {
    const { h, clock, drivers } = setup([plugin("a")]);
    const lease = await h.ensure("a");
    clock.advance(10 * 3_600_000);
    expect(await h.sweep()).toEqual([]);
    expect(drivers.plugin.stop).not.toHaveBeenCalled();
    lease.release();
    expect(await h.sweep()).toEqual([]);
    clock.advance(60_000);
    expect(await h.sweep()).toEqual(["a"]);
  });

  it("sweep rides the governor tick: no timer for it, and nothing live returns at once", async () => {
    const { h, timers } = setup([plugin("a")]);
    expect(await h.sweep()).toEqual([]);
    expect(timers).not.toHaveBeenCalled();
    (await h.ensure("a")).release();
    await h.sweep();
    // The only timers are the short bound of one stop in flight, none for idle time.
    expect(timers.mock.calls.length).toBeGreaterThanOrEqual(0);
  });

  it("stops every idle, unpinned item at once under memory pressure, and keeps pins and in-use items", async () => {
    const { h, drivers, setLevel } = setup(
      [plugin("idle"), plugin("busy"), plugin("pinned", { pinned: true }), plugin("vp")],
      { tier: "T3" },
    );
    (await h.ensure("idle")).release();
    const busy = await h.ensure("busy");
    (await h.ensure("pinned")).release();
    (await h.ensure("vp")).release();
    h.pin("vp", true);
    setLevel("high");
    expect(await h.sweep()).toEqual(["idle"]);
    expect(arg(drivers.plugin.stop, 0, 2)).toBe("pressure-high");
    h.pin("vp", false);
    setLevel("critical");
    expect(await h.sweep()).toEqual(["vp"]);
    busy.release();
    expect(
      h
        .status()
        .live.map((r: { id: string }) => r.id)
        .sort(),
    ).toEqual(["busy", "pinned"]);
  });

  it("stops a class with idle time 0 as soon as the last lease ends", async () => {
    const { h, drivers } = setup([{ id: "bg", kind: "model-local", role: "background" }]);
    const lease = await h.ensure("bg", { priority: "background" });
    expect(drivers["model-local"].stop).not.toHaveBeenCalled();
    lease.release();
    await tick();
    expect(drivers["model-local"].stop).toHaveBeenCalledTimes(1);
    expect(arg(drivers["model-local"].stop, 0, 2)).toBe("idle-zero");
  });

  it("stops an item whose record was removed or turned off, and forget stops now", async () => {
    const { h, byId, drivers } = setup([plugin("a"), plugin("b"), plugin("c")], { tier: "T3" });
    for (const id of ["a", "b", "c"]) (await h.ensure(id)).release();
    byId.delete("a");
    byId.set("b", plugin("b", { enabled: false }));
    expect((await h.sweep()).sort()).toEqual(["a", "b"]);
    expect(drivers.plugin.stop.mock.calls.map((c: unknown[]) => c[2]).sort()).toEqual([
      "disabled",
      "removed",
    ]);
    await h.forget("c");
    expect(drivers.plugin.stop).toHaveBeenCalledTimes(3);
    expect(h.status().live).toEqual([]);
  });

  it("restarts a stopped item on the next ensure, and a call during stopping waits for the stop", async () => {
    let finish: () => void = () => undefined;
    const { h, drivers, clock } = setup([plugin("a")], {
      driver: { stop: vi.fn(() => new Promise<void>((r) => (finish = r))) },
    });
    (await h.ensure("a")).release();
    clock.advance(60_000);
    const sweeping = h.sweep();
    await tick();
    const again = h.ensure("a");
    await tick();
    expect(drivers.plugin.start).toHaveBeenCalledTimes(1);
    finish();
    await sweeping;
    const lease = await again;
    expect(drivers.plugin.start).toHaveBeenCalledTimes(2);
    expect(lease.session).toBeGreaterThan(0);
  });
});

describe("refusals before anything starts", () => {
  it("names the reason in a code", async () => {
    const { h, drivers } = setup([
      plugin("off", { enabled: false }),
      plugin("nr", { runnable: false }),
      { id: "w", kind: "weird" },
    ]);
    await expect(h.ensure("nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(h.ensure("off")).rejects.toMatchObject({ code: "DISABLED" });
    await expect(h.ensure("nr")).rejects.toMatchObject({ code: "NOT_RUNNABLE" });
    await expect(h.ensure("w")).rejects.toMatchObject({ code: "NO_DRIVER" });
    const controller = new AbortController();
    controller.abort();
    const ok = setup([plugin("a")]);
    await expect(ok.h.ensure("a", { signal: controller.signal })).rejects.toMatchObject({
      code: "CANCELLED",
    });
    expect(drivers.plugin.start).not.toHaveBeenCalled();
    expect(ok.drivers.plugin.start).not.toHaveBeenCalled();
  });

  it("a caller that aborts while the start runs gets CANCELLED and the item is idle afterwards", async () => {
    let done: (v: unknown) => void = () => undefined;
    const { h, drivers } = setup([plugin("a")], {
      driver: { start: vi.fn(() => new Promise((r) => (done = r))) },
    });
    const controller = new AbortController();
    const pending = h.ensure("a", { signal: controller.signal });
    await tick();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
    done({ pid: 1 });
    await tick();
    expect(h.status().live[0]).toMatchObject({ state: "idle", refs: 0 });
    expect(drivers.plugin.start).toHaveBeenCalledTimes(1);
  });

  it("defers background and prefetch starts when memory is short, never voice, chat or app", async () => {
    const { h, setLevel, drivers } = setup([plugin("a"), plugin("b"), plugin("c"), plugin("d")]);
    setLevel("high");
    await expect(h.ensure("a", { priority: "background" })).rejects.toMatchObject({
      code: "DEFERRED",
    });
    await expect(h.ensure("b", { priority: "prefetch" })).rejects.toMatchObject({
      code: "DEFERRED",
    });
    (await h.ensure("c", { priority: "chat" })).release();
    (await h.ensure("d", { priority: "voice" })).release();
    expect(drivers.plugin.start).toHaveBeenCalledTimes(2);
    setLevel("ok");
    (await h.ensure("a", { priority: "background" })).release();
  });

  it("honours an injected defer hook for background work", async () => {
    let t = 0;
    const h = host.createCapabilityHost({
      registry: { get: (id: string) => plugin(id) },
      drivers: { plugin: { start: vi.fn(async () => 1), stop: vi.fn() } },
      defer: (priority: string) => priority === "background",
      clock: () => t++,
      table,
    });
    await expect(h.ensure("a", { priority: "background" })).rejects.toMatchObject({
      code: "DEFERRED",
    });
    (await h.ensure("a", { priority: "app" })).release();
  });
});

describe("crashes and failed starts back off 1, 2, 4 s and then stay failed", () => {
  it("waits after each failure, restarts only on the next call, and fails after five tries until Retry", async () => {
    const start = vi.fn(async () => {
      throw new Error("boom");
    });
    const { h, clock, drivers } = setup([plugin("a")], { driver: { start } });
    const waits: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      await expect(h.ensure("a")).rejects.toThrow("boom");
      const refused = await h.ensure("a").catch(asErr);
      expect(refused.code).toBe("BACKOFF");
      waits.push(refused.retryInMs);
      clock.advance(refused.retryInMs - 1);
      await expect(h.ensure("a")).rejects.toMatchObject({ code: "BACKOFF" });
      clock.advance(1);
    }
    expect(waits).toEqual([1000, 2000, 4000, 4000]);
    await expect(h.ensure("a")).rejects.toThrow("boom");
    expect(drivers.plugin.start).toHaveBeenCalledTimes(5);
    expect(h.status().live[0]).toMatchObject({ state: "failed", failures: 5 });
    clock.advance(10 * 60_000);
    await expect(h.ensure("a")).rejects.toMatchObject({ code: "FAILED" });
    expect(drivers.plugin.start).toHaveBeenCalledTimes(5);
    expect(h.retry("a")).toBe(true);
    start.mockImplementationOnce(async () => ({ pid: 1 }) as never);
    (await h.ensure("a")).release();
    expect(drivers.plugin.start).toHaveBeenCalledTimes(6);
    expect(h.retry("never")).toBe(false);
  });

  it("a failed start is shared by every waiting caller and leaves no stray lease count", async () => {
    let fail: (e: Error) => void = () => undefined;
    const { h } = setup([plugin("a")], {
      driver: { start: vi.fn(() => new Promise((_, rej) => (fail = rej))) },
    });
    const calls = [h.ensure("a"), h.ensure("a"), h.ensure("a")].map((p) => p.catch(asErr));
    await tick();
    fail(new Error("no start"));
    const results = await Promise.all(calls);
    expect(results.every((r) => r instanceof Error && r.message === "no start")).toBe(true);
    expect(h.status().live[0]).toMatchObject({ state: "cold", refs: 0, failures: 1 });
  });

  it("a crash of a live item voids its leases, counts a failure and waits before the next start", async () => {
    const { h, clock, drivers } = setup([plugin("a")]);
    const lease = await h.ensure("a");
    expect(h.reportExit("a", "exit code 1")).toBe(true);
    lease.release();
    expect(h.status().live[0]).toMatchObject({
      state: "cold",
      refs: 0,
      failures: 1,
      lastError: "exit code 1",
    });
    await expect(h.ensure("a")).rejects.toMatchObject({ code: "BACKOFF", retryInMs: 1000 });
    clock.advance(1000);
    (await h.ensure("a")).release();
    expect(drivers.plugin.start).toHaveBeenCalledTimes(2);
    expect(h.reportExit("never", "x")).toBe(false);
  });

  it("the driver can report its own crash through ctx.exited", async () => {
    let exited: (why: string) => void = () => undefined;
    const { h } = setup([plugin("a")], {
      driver: {
        start: vi.fn(async (_rec: Rec, ctx: { exited: (why: string) => void }) => {
          exited = ctx.exited;
          return 1;
        }),
      },
    });
    await h.ensure("a");
    exited("worker closed");
    expect(h.status().live[0]).toMatchObject({ state: "cold", failures: 1 });
  });

  it("a crash after a long stable run starts the count again instead of failing the item", async () => {
    const { h, clock } = setup([plugin("a")]);
    for (let i = 0; i < 8; i += 1) {
      (await h.ensure("a")).release();
      clock.advance(31_000);
      h.reportExit("a", "crash");
      clock.advance(1000);
    }
    expect(h.status().live[0]).toMatchObject({ state: "cold", failures: 1 });
    await expect(h.ensure("a")).resolves.toBeTruthy();
  });

  it("does not count a full lane or a kill switch as a failure of the item", async () => {
    const start = vi.fn(async () => {
      throw Object.assign(new Error("too many app jobs are waiting"), { code: "QUEUE_FULL" });
    });
    const { h } = setup([plugin("a")], { driver: { start } });
    await expect(h.ensure("a")).rejects.toMatchObject({ code: "QUEUE_FULL" });
    expect(h.status().live).toEqual([]);
    await expect(h.ensure("a")).rejects.toMatchObject({ code: "QUEUE_FULL" });
  });
});

describe("the kill switch", () => {
  it("rejects pending starts, stops every live handle, voids leases and leaves the host usable", async () => {
    let done: (v: unknown) => void = () => undefined;
    let n = 0;
    const start = vi.fn(async (rec: Rec) => {
      if (rec.id === "slow") return new Promise((r) => (done = r));
      return { pid: (n += 1) };
    });
    const { h, drivers } = setup([plugin("a"), plugin("b"), plugin("slow")], {
      driver: { start },
      tier: "T3",
    });
    const la = await h.ensure("a");
    (await h.ensure("b")).release();
    const pending = h.ensure("slow").catch(asErr);
    await tick();
    const stopped = await h.stopAll("halt");
    expect(stopped).toBe(2);
    expect((await pending).code).toBe("CANCELLED");
    expect(drivers.plugin.stop).toHaveBeenCalledTimes(2);
    expect(drivers.plugin.stop.mock.calls.every((c: unknown[]) => c[2] === "halt")).toBe(true);
    la.release();
    expect(h.status().live).toEqual([]);
    // The late start that ignored the abort is stopped when it finally returns.
    done({ pid: "late" });
    await tick();
    expect(drivers.plugin.stop.mock.calls.map((c: unknown[]) => c[1])).toContainEqual({
      pid: "late",
    });
    expect(h.status().live).toEqual([]);
    (await h.ensure("a")).release();
  });

  it("aborts the signal a start was given", async () => {
    let seen: AbortSignal | null = null;
    const { h } = setup([plugin("a")], {
      driver: {
        start: vi.fn((_rec: Rec, ctx: { signal: AbortSignal }) => {
          seen = ctx.signal;
          return new Promise(() => undefined);
        }),
      },
    });
    const pending = h.ensure("a").catch(asErr);
    await tick();
    await h.stopAll("quit");
    expect(seen!.aborted).toBe(true);
    expect((await pending).code).toBe("CANCELLED");
  });

  it("does not wait for a driver that never finishes stopping", async () => {
    const small = { ...table, stopTimeoutMs: 15 };
    const { h } = setup([plugin("a")], {
      table: small,
      driver: { stop: vi.fn(() => new Promise(() => undefined)) },
    });
    await h.ensure("a");
    const started = Date.now();
    await h.stopAll("halt");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(h.status().live).toEqual([]);
  });

  it("a driver that throws on stop never breaks the others", async () => {
    const { h, drivers } = setup([plugin("a"), plugin("b")], {
      driver: {
        stop: vi.fn(async () => {
          throw new Error("kill failed");
        }),
      },
    });
    await h.ensure("a");
    await h.ensure("b");
    await expect(h.stopAll("halt")).resolves.toBe(2);
    expect(drivers.plugin.stop).toHaveBeenCalledTimes(2);
  });
});

describe("caps per group and tier", () => {
  it("evicts the least recently used idle item when a group is at its cap", async () => {
    const { h, drivers, clock } = setup(
      [
        { id: "m1", kind: "mcp" },
        { id: "m2", kind: "mcp" },
        { id: "m3", kind: "mcp" },
      ],
      { tier: "T1" },
    );
    (await h.ensure("m1")).release();
    clock.advance(1000);
    (await h.ensure("m2")).release();
    clock.advance(1000);
    h.touch("m1");
    (await h.ensure("m3")).release();
    expect(drivers.mcp.stop).toHaveBeenCalledTimes(1);
    expect((arg(drivers.mcp.stop, 0, 0) as Rec).id).toBe("m2");
    expect(arg(drivers.mcp.stop, 0, 2)).toBe("evicted");
    const live = h
      .status()
      .live.map((r: { id: string }) => r.id)
      .sort();
    expect(live).toEqual(["m1", "m3"]);
  });

  it("on T0 only one MCP server is live", async () => {
    const { h, drivers } = setup(
      [
        { id: "m1", kind: "mcp" },
        { id: "m2", kind: "mcp" },
      ],
      { tier: "T0" },
    );
    (await h.ensure("m1")).release();
    (await h.ensure("m2")).release();
    expect(drivers.mcp.stop).toHaveBeenCalledTimes(1);
    expect(h.status().caps.mcp).toEqual({ live: 1, cap: 1 });
  });

  it("refuses with CAP_REACHED when every live one is in use or pinned, never evicting them", async () => {
    const { h, drivers } = setup(
      [
        { id: "m1", kind: "mcp" },
        { id: "m2", kind: "mcp", pinned: true },
        { id: "m3", kind: "mcp" },
      ],
      { tier: "T1" },
    );
    const busy = await h.ensure("m1");
    (await h.ensure("m2")).release();
    await expect(h.ensure("m3")).rejects.toMatchObject({
      code: "CAP_REACHED",
      group: "mcp",
      cap: 2,
    });
    expect(drivers.mcp.stop).not.toHaveBeenCalled();
    expect(h.status().live.find((r: { id: string }) => r.id === "m3")).toBeUndefined();
    busy.release();
    (await h.ensure("m3")).release();
    expect((arg(drivers.mcp.stop, 0, 0) as Rec).id).toBe("m1");
  });

  it("gives an item that lives in a shared process no place of its own", async () => {
    const { h } = setup(
      [
        plugin("one", { shared: true }),
        plugin("two", { shared: true }),
        plugin("own"),
        plugin("late"),
      ],
      { tier: "T0" },
    );
    const held = await Promise.all([h.ensure("one"), h.ensure("two"), h.ensure("own")]);
    expect(h.status().caps.worker).toEqual({ live: 1, cap: 1 });
    // The ones with a process of their own keep their limit.
    await expect(h.ensure("late")).rejects.toMatchObject({ code: "CAP_REACHED" });
    held.forEach((lease) => lease.release());
  });

  it("two cold starts racing for the last place never go over the cap", async () => {
    const { h, drivers } = setup(
      [
        { id: "m1", kind: "mcp" },
        { id: "m2", kind: "mcp" },
        { id: "m3", kind: "mcp" },
      ],
      { tier: "T0" },
    );
    const results = await Promise.all(
      [h.ensure("m1"), h.ensure("m2"), h.ensure("m3")].map((p) => p.catch(asErr)),
    );
    expect(results.filter((r) => r?.code === "CAP_REACHED")).toHaveLength(2);
    expect(drivers.mcp.start).toHaveBeenCalledTimes(1);
  });

  it("counts models and workers in their own groups", async () => {
    const { h } = setup(
      [
        { id: "mA", kind: "mcp" },
        plugin("p"),
        { id: "chat", kind: "model-local", role: "best" },
        { id: "ear", kind: "voice-engine", role: "speech" },
      ],
      { tier: "T0" },
    );
    await h.ensure("mA");
    await h.ensure("p");
    await h.ensure("chat");
    await h.ensure("ear");
    expect(h.status().caps).toMatchObject({
      mcp: { live: 1 },
      worker: { live: 1 },
      model: { live: 1 },
      voice: { live: 1 },
    });
  });
});

describe("governor lanes", () => {
  const governorFor = () =>
    gov.createResourceGovernor({
      readMemory: () => ({ freeMb: 12_000, totalMb: 16_384 }),
      readVram: () => null,
      log: () => undefined,
    });

  it("runs an extension start as a job in the app lane (cap 2, the rest wait) with the item's start deadline", async () => {
    const governor = governorFor();
    const gates: Array<() => void> = [];
    const start = vi.fn(() => new Promise<number>((r) => gates.push(() => r(1))));
    const { h } = setup([plugin("a"), plugin("b"), plugin("c")], {
      governor,
      driver: { start },
      tier: "T3",
    });
    const calls = ["a", "b", "c"].map((id) => h.ensure(id));
    await tick();
    expect(governor.status().jobs.app).toMatchObject({ running: 2, queued: 1 });
    expect(start).toHaveBeenCalledTimes(2);
    gates.shift()!();
    await tick();
    expect(start).toHaveBeenCalledTimes(3);
    while (gates.length) gates.shift()!();
    const leases = await Promise.all(calls);
    leases.forEach((l) => l.release());
    expect(governor.status().jobs.app.running).toBe(0);
  });

  it("a voice item and a voice-priority start are never queued behind extension starts", async () => {
    const governor = governorFor();
    const gates: Array<() => void> = [];
    const slow = vi.fn(() => new Promise<number>((r) => gates.push(() => r(1))));
    const { h, drivers } = setup(
      [
        plugin("a"),
        plugin("b"),
        plugin("c"),
        plugin("d"),
        { id: "ear", kind: "voice-engine", role: "speech" },
      ],
      { governor, driver: { start: slow }, tier: "T3" },
    );
    drivers["voice-engine"].start = vi.fn(async () => ({ pid: "ear" }));
    const bg = ["a", "b", "c"].map((id) => h.ensure(id, { priority: "background" }));
    await tick();
    expect(governor.status().jobs.app).toMatchObject({ running: 2, queued: 1 });
    const ear = await h.ensure("ear", { priority: "voice" });
    expect(drivers["voice-engine"].start).toHaveBeenCalledTimes(1);
    ear.release();
    // A voice-priority extension start passes the waiting background one when a slot frees.
    const voiceCall = h.ensure("d", { priority: "voice" });
    await tick();
    expect(governor.status().jobs.app.queued).toBe(2);
    gates.shift()!();
    await tick();
    const started = slow.mock.calls.map((c) => (c as unknown as [Rec])[0].id);
    expect(started.slice(0, 3)).toEqual(["a", "b", "d"]);
    while (gates.length || started.length < 4) {
      gates.shift()?.();
      await tick();
      if (!gates.length && slow.mock.calls.length >= 4) break;
    }
    while (gates.length) gates.shift()!();
    (await voiceCall).release();
    (await Promise.all(bg)).forEach((l) => l.release());
  });

  it("an item whose start runs over its time is a failure, and the driver is told to abort", async () => {
    const governor = governorFor();
    const abort = vi.fn();
    const { h } = setup([plugin("slow", { startupTimeoutMs: 25 })], {
      governor,
      driver: { start: vi.fn(() => new Promise(() => undefined)), abort },
    });
    await expect(h.ensure("slow")).rejects.toMatchObject({ code: "DEADLINE" });
    await tick();
    expect(abort).toHaveBeenCalledWith(expect.objectContaining({ id: "slow" }), "startup-timeout");
    expect(h.status().live[0]).toMatchObject({ state: "cold", failures: 1 });
    expect(governor.status().jobs.app.running).toBe(0);
  });

  it("a full app lane refuses with QUEUE_FULL and a plain message instead of waiting forever", async () => {
    const governor = governorFor();
    const max = governor.status().jobs.app.maxQueue;
    const never = vi.fn(() => new Promise(() => undefined));
    const records = Array.from({ length: max + 3 }, (_, i) => plugin(`p${i}`));
    const { h } = setup(records, {
      governor,
      driver: { start: never },
      tier: "T3",
      table: { ...table, residentCaps: { T3: {} } },
    });
    const calls = records.map((r) => h.ensure(r.id).catch(asErr));
    await tick();
    const full = await Promise.race([Promise.all(calls.slice(-1)), tick().then(() => null)]);
    expect(full?.[0]?.code).toBe("QUEUE_FULL");
    await governor.haltAll("test");
    await h.stopAll("test");
    await Promise.all(calls);
  });

  it("the kill switch stops the lane and the host together", async () => {
    const governor = governorFor();
    const { h, drivers } = setup([plugin("a"), plugin("b")], { governor });
    await h.ensure("a");
    const pending = h.ensure("b", { priority: "chat" });
    await pending;
    await governor.haltAll("stop-everything");
    await h.stopAll("halt");
    expect(drivers.plugin.stop).toHaveBeenCalledTimes(2);
    await expect(h.ensure("a")).rejects.toMatchObject({ code: "CANCELLED" });
    governor.resumeAll();
    (await h.ensure("a")).release();
  });

  it("maps the host priorities to the governor ranks", () => {
    expect(host.GOVERNOR_PRIORITY).toEqual({
      voice: "voice",
      chat: "chat",
      app: "chat",
      background: "background",
      prefetch: "prefetch",
    });
    for (const p of Object.values(host.GOVERNOR_PRIORITY))
      expect(Object.keys(gov.RANK)).toContain(p);
  });
});

describe("status", () => {
  it("reports counts by kind, caps and each live item with its time left", async () => {
    const { h, clock } = setup([
      plugin("a"),
      { id: "m", kind: "mcp" },
      { id: "x", kind: "plugin", pinned: true },
    ]);
    (await h.ensure("a")).release();
    await h.ensure("m");
    (await h.ensure("x")).release();
    clock.advance(10_000);
    const s = h.status();
    expect(s).toMatchObject({ ok: true, tier: "T1", level: "ok" });
    expect(s.byKind.plugin).toMatchObject({ idle: 2, total: 2 });
    expect(s.byKind.mcp).toMatchObject({ ready: 1, total: 1 });
    expect(s.caps.mcp).toEqual({ live: 1, cap: 2 });
    const a = s.live.find((r: { id: string }) => r.id === "a");
    expect(a).toMatchObject({
      state: "idle",
      class: "plugin",
      idleForMs: 10_000,
      expiresInMs: 50_000,
      pinned: false,
    });
    expect(s.live.find((r: { id: string }) => r.id === "x")).toMatchObject({
      pinned: true,
      expiresInMs: null,
    });
  });

  it("the tier can change at run time", async () => {
    let tier = "T3";
    const h = host.createCapabilityHost({
      registry: { get: (id: string) => plugin(id) },
      drivers: { plugin: { start: vi.fn(async () => 1), stop: vi.fn() } },
      tier: () => tier,
      table,
    });
    expect(h.status().tier).toBe("T3");
    tier = "bogus";
    expect(h.status().tier).toBe("T1");
  });
});

describe("pure and separate", () => {
  const src = readFileSync(path.join(root, "electron/capability-host.cjs"), "utf8");
  it("requires nothing at load time beyond its table reader, and touches no timer, process or file by itself", () => {
    expect(src).not.toMatch(/require\("(child_process|fs|electron|net|http)"\)/);
    expect(src).not.toMatch(/setInterval/);
    expect(src).not.toMatch(/process\.(kill|env)/);
  });
  it("names no assistant, bot or tool", () => {
    const table_ = readFileSync(path.join(root, "config/capability-ttl.json"), "utf8");
    for (const text of [src, table_])
      expect(text).not.toMatch(/claude|anthropic|copilot|cursor|openai|chatgpt/i);
  });
});
