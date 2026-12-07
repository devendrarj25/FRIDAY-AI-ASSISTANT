/**
 * The idle agent pass plans only what can run, at most a few agents per pass, one at a time, and does not plan a quiet
 * agent again until its time is up (src/lib/friday/self/agent-scheduler.ts). A fake host records every call; the real
 * governance queue is reset around each test. A plan that is actionable is never cached.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { governance } from "../../src/lib/friday/self/governance";
import {
  createAgentPlanCache,
  reviewEnabledAgents,
  type AgentPlanValue,
  type AgentSchedulerHost,
  type ScheduledAgent,
} from "../../src/lib/friday/self/agent-scheduler";

const agent = (id: string, extra: Partial<ScheduledAgent> = {}): ScheduledAgent => ({
  id,
  name: id,
  category: "files",
  risk: "safe",
  enabled: true,
  ...extra,
});

function rig(
  agents: ScheduledAgent[],
  plan: (id: string) => AgentPlanValue = () => ({ ok: true }),
) {
  const planned: string[] = [];
  let active = 0;
  let widest = 0;
  const host: AgentSchedulerHost = {
    listEnabledAgents: async () => agents,
    planAgent: async (id) => {
      planned.push(id);
      active += 1;
      widest = Math.max(widest, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return { ok: true, value: plan(id) };
    },
    runAgent: async () => ({ ok: true, value: {} }),
    getItem: (id) => governance.get(id),
    discover: (input) => governance.discover(input),
    submit: (action) => governance.submit(action),
    inputFor: () => ({}),
  };
  return { host, planned, widest: () => widest };
}

beforeEach(() => governance.resetForTests());
afterEach(() => governance.resetForTests());

describe("idle agent pass", () => {
  it("never plans an agent that cannot run", async () => {
    const r = rig([
      agent("a"),
      agent("catalog-row", { runnable: false }),
      agent("b", { runnable: true }),
    ]);
    await reviewEnabledAgents(r.host);
    expect(r.planned).toEqual(["a", "b"]);
  });

  it("counts the agents it skipped because they cannot run", async () => {
    const cache = createAgentPlanCache();
    const r = rig([agent("x", { runnable: false }), agent("y", { runnable: false })]);
    await reviewEnabledAgents(r.host, { cache });
    expect(r.planned).toEqual([]);
    expect(cache.stats.notRunnable).toBe(2);
  });

  it("reuses a quiet plan until its time is up, for the same manifest and input only", async () => {
    let now = 1_000;
    const cache = createAgentPlanCache({ quietTtlMs: 10_000 });
    const r = rig([agent("a", { manifestHash: "h1" })]);
    await reviewEnabledAgents(r.host, { cache, now: () => now });
    await reviewEnabledAgents(r.host, { cache, now: () => (now += 5_000) });
    expect(r.planned).toEqual(["a"]);
    expect(cache.stats.reused).toBe(1);
    await reviewEnabledAgents(r.host, { cache, now: () => (now += 6_000) });
    expect(r.planned).toEqual(["a", "a"]);
    // A new manifest is a new plan.
    const edited = rig([agent("a", { manifestHash: "h2" })]);
    await reviewEnabledAgents(edited.host, { cache, now: () => now });
    expect(edited.planned).toEqual(["a"]);
  });

  it("never caches an actionable plan: it is looked at fresh every pass", async () => {
    const cache = createAgentPlanCache();
    const r = rig([agent("a")], () => ({
      ok: true,
      actionable: true,
      folder: "D:\\x",
      candidates: [{ name: "f.bin", path: "D:\\x\\f.bin" }],
    }));
    await reviewEnabledAgents(r.host, { cache });
    await reviewEnabledAgents(r.host, { cache });
    expect(r.planned).toEqual(["a", "a"]);
    expect(cache.entries.size).toBe(0);
  });

  it("plans at most maxPerPass agents and rotates through the rest", async () => {
    const cache = createAgentPlanCache({ quietTtlMs: 0, failTtlMs: 0 });
    const r = rig(["a", "b", "c", "d", "e"].map((id) => agent(id)));
    await reviewEnabledAgents(r.host, { cache, maxPerPass: 2 });
    await reviewEnabledAgents(r.host, { cache, maxPerPass: 2 });
    await reviewEnabledAgents(r.host, { cache, maxPerPass: 2 });
    expect(r.planned).toEqual(["a", "b", "c", "d", "e", "a"]);
  });

  it("plans one at a time by default and at most `concurrency` at once otherwise", async () => {
    const agents = ["a", "b", "c", "d"].map((id) => agent(id));
    const serial = rig(agents);
    await reviewEnabledAgents(serial.host);
    expect(serial.widest()).toBe(1);
    const wide = rig(agents);
    await reviewEnabledAgents(wide.host, { concurrency: 2 });
    expect(wide.widest()).toBe(2);
    expect(wide.planned).toEqual(["a", "b", "c", "d"]);
  });
});
