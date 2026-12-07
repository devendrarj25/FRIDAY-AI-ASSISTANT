/**
 * The governor's static layer: a lease that carries a model spec is planned from this PC's TOTAL memory by the model
 * load manager; free memory only holds, defers or refuses (never shrinks or moves the model to the CPU). Also the per
 * class job deadlines (abort, forced slot release, one requeue) and haltAll (stop everything).
 */
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const gov = require_("../../electron/resource-governor.cjs");
const GB = 1024 ** 3;

const spec = (id: string, gb: number, over: Record<string, unknown> = {}) => ({
  id,
  role: "chat",
  weightBytes: gb * GB,
  kvFixedBytes: 0,
  kvBytesPerToken: 0,
  ctx: 0,
  placement: { kind: "cpu" },
  pinned: false,
  ...over,
});

function rig(over: Record<string, unknown> = {}, free = { freeMb: 9_000, totalMb: 16_384 }) {
  const clock = { t: 1_000_000 };
  const actions = { evictModel: vi.fn(async () => true) };
  const notify = vi.fn();
  const g = gov.createResourceGovernor({
    now: () => clock.t,
    readMemory: () => free,
    readVram: () => null,
    getFacts: () => ({ ramGb: 16, vramGb: 0 }),
    getPower: () => ({ onBattery: false, saver: false, speedLimit: 100 }),
    actions,
    notify,
    ...over,
  });
  return { g, clock, actions, notify };
}

const ask = (g: any, id: string, gb: number, over: Record<string, unknown> = {}) =>
  g.acquire({
    owner: `chat:${id}`,
    kind: "llm",
    priority: "chat",
    fixed: true,
    spec: spec(id, gb),
    options: [{ ramMb: gb * 1024, hint: null }],
    resident: true,
    ...over,
  });

describe("static plan from total memory", () => {
  it("grants a model the PC can hold even when free memory is low (never shrunk, never on the CPU)", async () => {
    const { g } = rig({}, { freeMb: 2_000, totalMb: 16_384 });
    const got = await ask(g, "big", 8);
    expect(got.state).toBe("granted");
    expect(got.lease.shrunk).toBe(false);
    expect(got.lease.hint).toBeNull();
  });

  it("refuses a model bigger than this PC's total memory at once and keeps its size", async () => {
    const { g } = rig();
    const got = await ask(g, "huge", 40);
    expect(got).toMatchObject({ state: "refused", reason: "exceeds-capacity" });
  });

  it("at critical memory a new heavy lease is refused (the live guard), a voice one is not", async () => {
    const { g } = rig({}, { freeMb: 500, totalMb: 16_384 });
    await g.tick();
    expect((await ask(g, "m", 8, { queue: false })).state).toBe("refused");
    const voice = await ask(g, "v", 1, { priority: "voice" });
    expect(voice.state).toBe("granted");
  });

  it("evicts the least recently used resident to make room and reports it", async () => {
    const { g, clock, actions } = rig();
    const a = await ask(g, "a", 7);
    a.lease.release();
    clock.t += 1000;
    expect(g.status().resident.map((r: any) => r.id)).toEqual(["a"]);
    const b = await ask(g, "b", 7);
    expect(b.state).toBe("granted");
    expect(actions.evictModel).toHaveBeenCalledTimes(1);
    expect(
      (actions.evictModel.mock.calls as unknown as Array<Array<{ id: string }>>)[0]![0]!.id,
    ).toBe("a");
    const ids = g.status().resident.map((r: any) => r.id);
    expect(ids).toEqual(["b"]);
    expect(g.status().resident[0]).toMatchObject({ inUse: true, tokensPerSecond: null });
  });

  it("does not evict a model a turn is using: the next one waits with a reason code", async () => {
    const { g } = rig();
    const a = await ask(g, "a", 7);
    expect(a.state).toBe("granted");
    const b = await ask(g, "b", 7);
    expect(b.state).toBe("queued");
    expect(g.status().queued[0]).toMatchObject({ code: "blocked-by-pinned" });
    b.cancel();
    a.lease.release();
  });

  it("a fixed request is offered one option only: no CPU or smaller fallback", async () => {
    const { g } = rig({ getFacts: () => null }, { freeMb: 3_000, totalMb: 16_384 });
    const got = await g.acquire({
      owner: "chat:x",
      kind: "llm",
      priority: "chat",
      fixed: true,
      queue: false,
      options: [
        { ramMb: 6_000, hint: null },
        { ramMb: 500, hint: "cpu" },
      ],
    });
    expect(got).toMatchObject({ state: "refused", reason: "no-room" });
  });

  it("without a spec the legacy free-memory placement still applies", async () => {
    const { g } = rig();
    const got = await g.acquire({
      owner: "x",
      kind: "llm",
      priority: "chat",
      options: [
        { ramMb: 20_000, hint: null },
        { ramMb: 500, hint: "small" },
      ],
    });
    expect(got.lease.shrunk).toBe(true);
  });
});

describe("job deadlines", () => {
  it("aborts a stuck job, stops its process, frees the slot and rejects DEADLINE", async () => {
    const { g, notify } = rig({ deadlines: { modelLoad: 20 } });
    const onTimeout = vi.fn();
    let signal: AbortSignal | null = null;
    const stuck = g.run(
      "modelLoad",
      ({ signal: s }: { signal: AbortSignal }) => {
        signal = s;
        return new Promise(() => {});
      },
      { onTimeout },
    );
    await expect(stuck).rejects.toMatchObject({ code: "DEADLINE" });
    expect(signal!.aborted).toBe(true);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(g.status().jobs.modelLoad.running).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
    await expect(g.run("modelLoad", () => "next")).resolves.toBe("next");
  });

  it("requeues once when asked, then gives up", async () => {
    const { g } = rig({ deadlines: { install: 15 } });
    const fn = vi.fn(() => new Promise(() => {}));
    await expect(g.run("install", fn, { retry: 1 })).rejects.toMatchObject({ code: "DEADLINE" });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(g.status().jobs.install.running).toBe(0);
  });

  it("a job that finishes in time keeps its result and leaves no running slot", async () => {
    const { g } = rig({ deadlines: { generation: 5_000 } });
    await expect(g.run("generation", async () => 7)).resolves.toBe(7);
    expect(g.status().jobs.generation).toMatchObject({ running: 0, deadlineMs: 5_000 });
  });

  it("downloads have no deadline by default", () => {
    expect(gov.DEFAULT_DEADLINES.download).toBe(0);
    expect(rig().g.status().jobs.download.deadlineMs).toBe(0);
  });
});

describe("haltAll (stop everything)", () => {
  it("aborts running jobs, cancels waiting ones, pauses leases and refuses new work until resumed", async () => {
    const { g } = rig();
    let signal: AbortSignal | null = null;
    const running = g.run("download", ({ signal: s }: { signal: AbortSignal }) => {
      signal = s;
      return new Promise(() => {});
    });
    const second = g.run("download", () => new Promise(() => {}));
    const third = g.run("download", () => "waits");
    const onPause = vi.fn();
    const onResume = vi.fn();
    const held = await g.acquire({
      owner: "bg",
      kind: "llm",
      priority: "background",
      options: [{ ramMb: 100 }],
      onPause,
      onResume,
    });
    await g.haltAll("test");
    await expect(running).rejects.toMatchObject({ code: "CANCELLED" });
    await expect(third).rejects.toMatchObject({ code: "CANCELLED" });
    void second.catch(() => {});
    expect(signal!.aborted).toBe(true);
    expect(onPause).toHaveBeenCalledWith("halt");
    expect(g.status()).toMatchObject({ halted: true });
    expect(g.status().jobs.download.running).toBe(0);
    await expect(g.run("install", () => 1)).rejects.toMatchObject({ code: "CANCELLED" });
    expect(
      await g.acquire({ owner: "v", kind: "llm", priority: "voice", options: [{ ramMb: 10 }] }),
    ).toMatchObject({
      reason: "deferred-halt",
    });
    await g.resumeAll();
    expect(g.status().halted).toBe(false);
    expect(onResume).toHaveBeenCalledTimes(1);
    await expect(g.run("install", () => 1)).resolves.toBe(1);
    held.lease.release();
  });
});

describe("load lease and wiring", () => {
  const leasesApi = require_("../../electron/load-lease.cjs");

  it("a fixed lease hands the governor one option and passes the spec on; a deadline is not a crash", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const governor = {
      acquire: async (req: Record<string, unknown>) => {
        seen.push(req);
        return { state: "refused", reason: "exceeds-capacity" };
      },
      run: async () => {
        throw Object.assign(new Error("late"), { code: "DEADLINE" });
      },
    };
    const leases = leasesApi.createLoadLeases({ governor, notify: () => {} });
    const taken = await leases.acquire({
      owner: "chat:x",
      priority: "chat",
      fixed: true,
      resident: true,
      spec: { id: "x" },
      options: [
        { vramGb: 8, hint: null },
        { ramGb: 8, hint: "cpu" },
      ],
    });
    expect((seen[0]!["options"] as unknown[]).length).toBe(1);
    expect(seen[0]).toMatchObject({ fixed: true, resident: true, spec: { id: "x" } });
    expect(taken).toMatchObject({ state: "refused", reason: "exceeds-capacity" });
    expect(taken.line).toContain("more memory than this PC has");
    await expect(leases.runLoad("chat", async () => 1)).resolves.toEqual({
      ran: false,
      reason: "deadline",
    });
  });

  it("main wires local chat as fixed with a spec and the stop-everything signal to haltAll", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(new URL("../../electron/main.cjs", import.meta.url), "utf8");
    expect(text).toMatch(/fixed: true,[\s\S]{0,400}spec: residency\.specForChat\(\{/);
    expect(text).not.toMatch(/\{ ramGb: fit\.needGb, hint: "cpu" \}/);
    expect(text).toContain('governor.haltAll("stop-everything")');
    expect(text).toContain("governor.resumeAll()");
    // The eviction goes through the residency evictor: a tag leaves through Ollama, the speech worker by closing.
    expect(text).toContain("evictModel: modelResidency.createEvictor({");
    expect(text).toContain("ollamaUnload: (id) => modelsApi.ollamaUnload(id)");
  });
});
