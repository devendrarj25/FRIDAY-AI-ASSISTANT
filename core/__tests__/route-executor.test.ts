/**
 * The route executor: every execution shape, for chat and for voice, on fake legs and a fake clock.
 * Windows is not needed: the runner is injected, so no socket, lease or model is real here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const router = require_("../../electron/model-router.cjs");
const access = require_("../../electron/model-access.cjs");
const { executeRoute, legIdFor } = require_("../../electron/route-executor.cjs");

function localModel(id: string, resident = true) {
  return {
    id,
    label: id,
    type: "local",
    kind: "local",
    provider: "ollama",
    endpoint: "http://127.0.0.1:11434",
    contextK: 32,
    status: "ready",
    role: "brain",
    meta: { providerId: "ollama", kind: "local", modelName: id, resident, sizeGb: 2 },
  };
}

function cloudModel(id: string, billingMode = "ZERO_COST") {
  const record = access.makeRecord({
    billingMode,
    eligibility: "ELIGIBLE",
    verification: "VERIFIED",
  });
  return {
    id,
    label: id,
    type: "cloud",
    kind: "cloud",
    provider: "groq",
    endpoint: "https://api.example.com/v1",
    contextK: 128,
    status: "ready",
    role: "brain",
    accessRecord: record,
    meta: { providerId: "groq", kind: "cloud", modelName: id, accessRecord: record },
  };
}

type Script = {
  /** ms before the first words, or null for never */
  first: number | null;
  /** extra ms until the stream ends */
  total?: number;
  text?: string;
  fail?: string;
  refuse?: boolean;
};

function harness(scripts: Record<string, Script>) {
  const started: string[] = [];
  const startedLegIds: string[] = [];
  const cancelled: string[] = [];
  const released: string[] = [];
  const events: Record<string, unknown>[] = [];
  const runLeg = ({ leg, legId, sink, signal }: Record<string, any>) =>
    new Promise((resolve) => {
      const cfg = scripts[leg.id]!;
      started.push(leg.id);
      startedLegIds.push(legId);
      if (cfg.refuse) {
        released.push(legId);
        resolve({ ok: false, received: false, resourceRefused: true, error: "memory held" });
        return;
      }
      const handles: ReturnType<typeof setTimeout>[] = [];
      let text = "";
      const end = (result: Record<string, unknown>) => {
        handles.forEach(clearTimeout);
        released.push(legId);
        resolve(result);
      };
      signal.addEventListener("abort", () => {
        cancelled.push(legId);
        end({ ok: false, cancelled: true, received: text.length > 0 });
      });
      if (cfg.fail && cfg.first === null) {
        handles.push(
          setTimeout(() => end({ ok: false, received: false, error: cfg.fail }), cfg.total ?? 10),
        );
        return;
      }
      if (cfg.first !== null) {
        handles.push(
          setTimeout(() => {
            text = cfg.text ?? `${leg.id} answer that is long enough to count`;
            sink.delta(text, { modelId: leg.id });
          }, cfg.first),
        );
        handles.push(
          setTimeout(
            () =>
              cfg.fail
                ? end({ ok: false, received: true, error: cfg.fail })
                : end({
                    ok: true,
                    received: true,
                    text,
                    latencyMs: (cfg.first ?? 0) + (cfg.total ?? 0),
                  }),
            (cfg.first ?? 0) + (cfg.total ?? 50),
          ),
        );
      }
    });
  return {
    runLeg,
    started,
    startedLegIds,
    cancelled,
    released,
    events,
    emit: (event: Record<string, unknown>) => events.push(event),
    texts: () => events.filter((e) => e["type"] === "delta").map((e) => String(e["text"])),
  };
}

const run = async (
  plan: unknown,
  h: ReturnType<typeof harness>,
  extra: Record<string, unknown> = {},
) => {
  const promise = executeRoute({
    plan,
    requestId: "req",
    runLeg: h.runLeg,
    emit: h.emit,
    cancelLeg: (id: string) => h.cancelled.push(`cancelLeg:${id}`),
    ...extra,
  });
  await vi.advanceTimersByTimeAsync(0);
  return promise;
};

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the plan: which shape, which legs", () => {
  it("auto keeps today's sequential walk for typed chat", () => {
    const plan = router.executionPlan({
      models: [cloudModel("c1"), localModel("l1")],
      surface: "chat",
      task: "chat",
    });
    expect(plan.shape).toBe("fallback");
    expect(plan.legs.map((l: { id: string }) => l.id)).toEqual(["c1", "l1"]);
  });

  it("the full spoken answer hedges to a ready local model, and the delay stays under the first-words deadline", () => {
    const plan = router.executionPlan({
      models: [cloudModel("c1"), localModel("l1")],
      surface: "voice",
      lane: "full",
      task: "chat",
    });
    expect(plan.shape).toBe("hedge");
    expect(plan.legs[1].start).toBe("hedge");
    expect(plan.hedgeDelayMs).toBeGreaterThanOrEqual(1200);
    expect(plan.hedgeDelayMs).toBeLessThan(15000);
  });

  it("a hedge never uses a cold local model as leg B, so the turn falls back to a plain walk", () => {
    const plan = router.executionPlan({
      models: [cloudModel("c1"), localModel("l1", false)],
      surface: "voice",
      lane: "full",
    });
    expect(plan.shape).toBe("fallback");
    expect(plan.degradedFrom).toBe("hedge");
    expect(plan.refused.some((r: { reason: string }) => /cold/.test(r.reason))).toBe(true);
  });

  it("a spoken turn orders a cold local model last and never races it", () => {
    const plan = router.executionPlan({
      models: [localModel("cold", false), cloudModel("c1"), localModel("warm")],
      surface: "voice",
      lane: "full",
      strategy: "race",
    });
    expect(plan.legs[plan.legs.length - 1].id).toBe("cold");
    expect(
      plan.legs
        .filter((l: { start: string }) => l.start === "together")
        .map((l: { id: string }) => l.id),
    ).not.toContain("cold");
  });

  it("no shape has a cloud leg for a SENSITIVE turn, an offline PC or local-only mode", () => {
    const models = [cloudModel("c1"), cloudModel("c2"), localModel("l1"), localModel("l2")];
    for (const strategy of [
      "auto",
      "single",
      "fallback",
      "cascade",
      "cascade-down",
      "hedge",
      "race",
      "parallel",
    ]) {
      for (const surface of ["chat", "voice"]) {
        for (const ctx of [{ sensitive: true }, { offline: true }, { mode: "local-only" }]) {
          const plan = router.executionPlan({ models, strategy, surface, ...ctx });
          expect(
            plan.legs.filter((l: { cloud: boolean }) => l.cloud),
            `${strategy}/${surface}/${JSON.stringify(ctx)}`,
          ).toEqual([]);
          expect(plan.cloudAllowed).toBe(false);
        }
      }
    }
  });

  it("a private requirement also removes every cloud leg", () => {
    const plan = router.executionPlan({
      models: [cloudModel("c1"), localModel("l1"), localModel("l2")],
      strategy: "race",
      requirements: { privacy: "private" },
    });
    expect(plan.legs.every((l: { cloud: boolean }) => !l.cloud)).toBe(true);
  });

  it("cloud-only never plans a local leg while the cloud is usable", () => {
    const plan = router.executionPlan({
      models: [cloudModel("c1"), localModel("l1")],
      mode: "cloud-only",
    });
    expect(plan.legs.map((l: { id: string }) => l.id)).toEqual(["c1"]);
  });

  it("hybrid is local then cloud, cloud first flips it, and the strategy names map to shapes", () => {
    const models = [cloudModel("c1"), localModel("l1")];
    const up = router.executionPlan({ models, mode: "hybrid" });
    expect(up.shape).toBe("cascade-up");
    expect(up.legs[0].id).toBe("l1");
    const down = router.executionPlan({ models, mode: "hybrid", cloudFirst: true });
    expect(down.shape).toBe("cascade-down");
    expect(down.legs[0].id).toBe("c1");
    expect(router.executionPlan({ models, strategy: "cascade-down" }).shape).toBe("cascade-down");
    expect(router.executionPlan({ models, strategy: "race" }).shape).toBe("race");
    expect(router.executionPlan({ models, strategy: "parallel" }).shape).toBe("ensemble");
  });

  it("a paid second leg is refused when paid access is off, and allowed when it is open", () => {
    const models = [cloudModel("free1"), cloudModel("paid1", "PAID")];
    const closed = router.executionPlan({
      models,
      strategy: "race",
      paid: { policy: "free-preferred" },
    });
    expect(closed.legs.map((l: { id: string }) => l.id)).toEqual(["free1", "paid1"]);
    expect(closed.shape).toBe("fallback");
    expect(closed.refused.some((r: { id: string }) => r.id === "paid1")).toBe(true);
    const open = router.executionPlan({
      models,
      strategy: "race",
      paid: {
        policy: "allow-paid",
        paidEnabled: true,
        firewallAllowsPaid: true,
        budgetAllows: true,
      },
    });
    expect(open.shape).toBe("race");
    const spent = router.executionPlan({
      models,
      strategy: "race",
      paid: {
        policy: "allow-paid",
        paidEnabled: true,
        firewallAllowsPaid: true,
        budgetAllows: false,
      },
    });
    expect(spent.shape).toBe("fallback");
  });

  it("a spoken turn does not offer the ensemble, and two local legs race only when they fit together", () => {
    const models = [cloudModel("c1"), localModel("l1")];
    expect(
      router.executionPlan({ models, strategy: "parallel", surface: "voice", lane: "full" }).shape,
    ).toBe("hedge");
    const locals = [localModel("l1"), localModel("l2")];
    const no = router.executionPlan({
      models: locals,
      strategy: "race",
      canRunTogether: () => false,
    });
    expect(no.shape).toBe("fallback");
    const yes = router.executionPlan({
      models: locals,
      strategy: "race",
      canRunTogether: () => true,
    });
    expect(yes.shape).toBe("race");
  });

  it("at most one cold local load starts together", () => {
    const plan = router.executionPlan({
      models: [localModel("a", false), localModel("b", false), cloudModel("c1")],
      strategy: "race",
      canRunTogether: () => true,
    });
    const together = plan.legs.filter((l: { start: string }) => l.start === "together");
    expect(together.filter((l: { cold: boolean }) => l.cold).length).toBeLessThanOrEqual(1);
  });

  it("the owner's one picked model is the only leg, and a per task override beats the policy", () => {
    const plan = router.executionPlan({
      models: [localModel("l1")],
      mode: "manual",
      pinned: ["l1"],
    });
    expect(plan.shape).toBe("single");
    const over = router.executionPlan({
      models: [cloudModel("c1"), localModel("l1")],
      task: "coding",
      taskShapes: { code: "race" },
    });
    expect(over.shape).toBe("race");
    const explicit = router.executionPlan({
      models: [cloudModel("c1"), localModel("l1")],
      task: "coding",
      taskShapes: { code: "race" },
      strategy: "fallback",
    });
    expect(explicit.shape).toBe("fallback");
  });
});

describe("single and fallback", () => {
  it("walks to the next leg after a failure and names the failure", async () => {
    const h = harness({
      a: { first: null, fail: "http 503 service unavailable" },
      b: { first: 20 },
    });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b")],
      strategy: "fallback",
    });
    const p = run(plan, h);
    await advance(500);
    const result = await p;
    expect(result.ok).toBe(true);
    expect(result.modelId).toBe("b");
    expect(result.failures.map((f: { modelId: string }) => f.modelId)).toEqual(["a"]);
    expect(result.legs.map((l: { outcome: string }) => l.outcome)).toEqual(["failed", "won"]);
    expect(h.texts()).toEqual(["b answer that is long enough to count"]);
  });

  it("a refused lease skips the leg without marking it unhealthy, then retries it once", async () => {
    const health = new router.ProviderHealthManager();
    const h = harness({ a: { first: null, refuse: true }, b: { first: null, fail: "http 503" } });
    const plan = router.executionPlan({
      models: [localModel("a"), cloudModel("b")],
      strategy: "fallback",
    });
    const p = run(plan, h, { health, waitForLane: async () => undefined });
    await advance(500);
    const result = await p;
    expect(result.ok).toBe(false);
    expect(h.started.filter((id) => id === "a").length).toBe(2);
    expect(health.get("a").failures).toBe(0);
    expect(health.get("b").failures).toBeGreaterThan(0);
  });

  it("a deterministic stop from the failure hook ends the turn", async () => {
    const h = harness({ a: { first: null, fail: "ipc budget expired" }, b: { first: 10 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b")],
      strategy: "fallback",
    });
    const p = run(plan, h, {
      onFailure: async () => ({ action: "abort", error: "ipc budget expired", code: "IPC_BUDGET" }),
    });
    await advance(500);
    const result = await p;
    expect(result.ok).toBe(false);
    expect(result.code).toBe("IPC_BUDGET");
    expect(h.started).toEqual(["a"]);
  });
});

describe("hedge", () => {
  it("never starts leg B when leg A answers before the delay", async () => {
    const h = harness({ a: { first: 300 }, b: { first: 100 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), localModel("b")],
      strategy: "hedge",
      surface: "voice",
      lane: "full",
    });
    const p = run(plan, h);
    await advance(5000);
    const result = await p;
    expect(result.modelId).toBe("a");
    expect(h.started).toEqual(["a"]);
    expect(result.route.reason).toMatch(/before the backup/);
  });

  it("starts leg B after the delay, lets the first words win and cancels and releases the loser", async () => {
    const h = harness({ a: { first: 9000, total: 10 }, b: { first: 200, total: 100 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), localModel("b")],
      strategy: "hedge",
      surface: "voice",
      lane: "full",
    });
    const p = run(plan, h);
    await advance(plan.hedgeDelayMs - 1);
    expect(h.started).toEqual(["a"]);
    await advance(2);
    expect(h.started).toEqual(["a", "b"]);
    await advance(1000);
    const result = await p;
    expect(result.ok).toBe(true);
    expect(result.modelId).toBe("b");
    expect(h.startedLegIds).toEqual([legIdFor("req", 0), legIdFor("req", 1)]);
    expect(h.cancelled).toContain("req");
    expect(h.released).toContain("req");
    expect(result.legs.map((l: { outcome: string }) => l.outcome)).toEqual(["lost", "won"]);
    expect(result.route.reason).toMatch(/slow to start/);
    expect(h.texts()).toEqual(["b answer that is long enough to count"]);
  });

  it("when leg A fails before the delay the backup starts at once", async () => {
    const h = harness({ a: { first: null, fail: "http 503", total: 30 }, b: { first: 20 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), localModel("b")],
      strategy: "hedge",
      surface: "voice",
      lane: "full",
    });
    const p = run(plan, h);
    await advance(200);
    const result = await p;
    expect(result.modelId).toBe("b");
    expect(h.started).toEqual(["a", "b"]);
  });

  it("a paid backup is refused when paid access is off", async () => {
    const h = harness({ a: { first: 9000 }, b: { first: 50 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b", "PAID")],
      strategy: "hedge",
      paid: { policy: "free-preferred" },
    });
    expect(plan.shape).toBe("fallback");
    const forced = {
      ...plan,
      shape: "hedge",
      hedgeDelayMs: 1500,
      legs: plan.legs.map((l: object, i: number) => ({ ...l, start: i === 1 ? "hedge" : "first" })),
      paidOpen: false,
    };
    const p = run(forced, h);
    await advance(3000);
    expect(h.started).toEqual(["a"]);
    await advance(20000);
    await p;
  });

  it("never hedges a SENSITIVE spoken prompt to the cloud", () => {
    const plan = router.executionPlan({
      models: [localModel("l1"), cloudModel("c1")],
      surface: "voice",
      lane: "full",
      sensitive: true,
    });
    expect(plan.legs.some((l: { cloud: boolean }) => l.cloud)).toBe(false);
    expect(plan.shape).not.toBe("hedge");
  });
});

describe("race", () => {
  it("starts the legs together, the first valid words win, the loser is cancelled and its lease released", async () => {
    const h = harness({ a: { first: 800, total: 50 }, b: { first: 200, total: 50 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b")],
      strategy: "race",
    });
    const p = run(plan, h);
    expect(h.started).toEqual(["a", "b"]);
    await advance(1000);
    const result = await p;
    expect(result.modelId).toBe("b");
    expect(h.cancelled).toContain(legIdFor("req", 0));
    expect(h.released).toContain(legIdFor("req", 0));
    expect(result.route.reason).toMatch(/Race: b answered first/);
    expect(h.texts()).toEqual(["b answer that is long enough to count"]);
  });

  it("a leg that fails does not end the race while another can still win", async () => {
    const h = harness({ a: { first: null, fail: "http 503", total: 20 }, b: { first: 300 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b")],
      strategy: "race",
    });
    const p = run(plan, h);
    await advance(1000);
    expect((await p).modelId).toBe("b");
  });

  it("the time to first words is recorded, not the whole duration", async () => {
    const health = new router.ProviderHealthManager();
    const h = harness({ a: { first: 250, total: 5000 } });
    const plan = router.executionPlan({
      models: [cloudModel("a")],
      strategy: "single",
      surface: "voice",
      lane: "full",
    });
    const p = run(plan, h, { health });
    await advance(6000);
    const result = await p;
    expect(result.ttftMs).toBe(250);
    expect(health.ttftStats("a", "voice").p50Ms).toBe(250);
    expect(health.get("a").latencyMs).toBeGreaterThan(5000);
  });
});

describe("cascade", () => {
  it("up: a failed local leg escalates to the cloud, and down: a failed cloud leg falls to the local one", async () => {
    const up = harness({ l: { first: null, fail: "connection refused" }, c: { first: 20 } });
    const planUp = router.executionPlan({
      models: [cloudModel("c"), localModel("l")],
      mode: "hybrid",
    });
    let p = run(planUp, up);
    await advance(500);
    expect((await p).modelId).toBe("c");
    const down = harness({ c: { first: null, fail: "http 503" }, l: { first: 20 } });
    const planDown = router.executionPlan({
      models: [cloudModel("c"), localModel("l")],
      mode: "hybrid",
      cloudFirst: true,
    });
    p = run(planDown, down);
    await advance(500);
    const result = await p;
    expect(result.modelId).toBe("l");
    expect(result.route.reason).toMatch(/not available/);
  });

  it("a silent first tier is let go after the cascade deadline so the next tier answers", async () => {
    const h = harness({ c: { first: 600000 }, l: { first: 20 } });
    const plan = router.executionPlan({
      models: [cloudModel("c"), localModel("l")],
      mode: "hybrid",
      cloudFirst: true,
    });
    const p = run(plan, h);
    await advance(plan.budget.firstWordsMs + 500);
    const result = await p;
    expect(result.modelId).toBe("l");
    expect(result.legs[0].outcome).toBe("timeout");
  });

  it("an explicit cascade replaces a weak local answer with the cloud one in chat, never in voice", async () => {
    const weak = {
      l: { first: 10, text: "I do not know" },
      c: { first: 40, text: "A fuller answer from the stronger model." },
    };
    const chat = harness(weak);
    const plan = router.executionPlan({
      models: [cloudModel("c"), localModel("l")],
      strategy: "cascade",
    });
    expect(plan.weakEscalation).toBe(true);
    let p = run(plan, chat);
    await advance(1000);
    let result = await p;
    expect(result.modelId).toBe("c");
    expect(chat.events.some((e) => e["replace"] === true)).toBe(true);
    const voice = harness(weak);
    const voicePlan = router.executionPlan({
      models: [cloudModel("c"), localModel("l")],
      strategy: "cascade",
      surface: "voice",
      lane: "full",
    });
    p = run(voicePlan, voice);
    await advance(1000);
    result = await p;
    expect(result.modelId).toBe("l");
    expect(voice.started).toEqual(["l"]);
  });
});

describe("ensemble", () => {
  it("runs legs together, streams the first accepted answer, and lets a judge replace it", async () => {
    const h = harness({
      a: { first: 100, total: 100, text: "Answer from the first model, plenty long." },
      b: { first: 300, total: 100, text: "Answer from the second model, plenty long." },
    });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b")],
      strategy: "parallel",
    });
    expect(plan.shape).toBe("ensemble");
    const p = run(plan, h, { judge: async () => "b" });
    await advance(2000);
    const result = await p;
    expect(result.modelId).toBe("b");
    expect(result.alternatives.map((a: { modelId: string }) => a.modelId)).toEqual(["a"]);
    expect(h.events.some((e) => e["replace"] === true)).toBe(true);
  });

  it("only the answer the owner keeps may ask him for a change", async () => {
    const h = harness({
      a: { first: 100, total: 100, text: "Answer from the first model, plenty long." },
      b: { first: 300, total: 100, text: "Answer from the second model, plenty long." },
    });
    const inner = h.runLeg;
    h.runLeg = (args) => {
      args["sink"].proposal({ id: `tools/x/y#${args["leg"].id}` });
      return inner(args);
    };
    const models = [cloudModel("a"), cloudModel("b")];
    const proposals = () => h.events.filter((e) => e["type"] === "proposal");
    const judged = run(router.executionPlan({ models, strategy: "parallel" }), h, {
      judge: async () => "b",
    });
    await advance(2000);
    await judged;
    expect(proposals()).toEqual([
      { type: "proposal", modelId: "b", proposal: { id: "tools/x/y#b" } },
    ]);
    h.events.length = 0;
    const raced = run(router.executionPlan({ models, strategy: "race" }), h);
    await advance(2000);
    const won = (await raced).modelId;
    expect(proposals()).toEqual([
      { type: "proposal", modelId: won, proposal: { id: `tools/x/y#${won}` } },
    ]);
  });

  it("without a judge the first accepted answer stays and nothing is cancelled", async () => {
    const h = harness({ a: { first: 100, total: 100 }, b: { first: 300, total: 100 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b")],
      strategy: "parallel",
    });
    const p = run(plan, h);
    await advance(2000);
    const result = await p;
    expect(result.modelId).toBe("a");
    expect(h.cancelled).toEqual([]);
  });
});

describe("the kill switch and Stop", () => {
  it("aborting the signal cancels every live leg and starts nothing more", async () => {
    const ctl = new AbortController();
    const h = harness({ a: { first: 9000 }, b: { first: 9000 } });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b")],
      strategy: "race",
    });
    const p = run(plan, h, { signal: ctl.signal });
    await advance(100);
    ctl.abort();
    await advance(10);
    const result = await p;
    expect(result.ok).toBe(false);
    expect(result.halted).toBe(true);
    expect(h.cancelled).toEqual(expect.arrayContaining([legIdFor("req", 0), legIdFor("req", 1)]));
    expect(h.released.length).toBe(2);
  });

  it("a halted app starts no leg at all", async () => {
    const h = harness({ a: { first: 10 } });
    const plan = router.executionPlan({ models: [cloudModel("a")] });
    const p = run(plan, h, { halted: () => true });
    await advance(100);
    const result = await p;
    expect(result.ok).toBe(false);
    expect(h.started).toEqual([]);
  });

  it("a leg closed from outside (Stop) ends the turn as cancelled and starts no other leg", async () => {
    const started: string[] = [];
    const runLeg = ({ leg }: { leg: { id: string } }) =>
      new Promise((resolve) => {
        started.push(leg.id);
        setTimeout(() => resolve({ ok: false, cancelled: true, received: false }), 50);
      });
    const plan = router.executionPlan({
      models: [cloudModel("a"), cloudModel("b")],
      strategy: "fallback",
    });
    const p = executeRoute({ plan, requestId: "req", runLeg, emit: () => undefined });
    await advance(100);
    const result = await p;
    expect(result.ok).toBe(false);
    expect(result.cancelled).toBe(true);
    expect(started).toEqual(["a"]);
  });

  it("a cloud leg handed to the executor for a private turn is refused at launch", async () => {
    const h = harness({ c: { first: 10 }, l: { first: 10 } });
    const plan = router.executionPlan({
      models: [cloudModel("c"), localModel("l")],
      strategy: "fallback",
    });
    const forged = { ...plan, cloudAllowed: false, sensitive: true };
    const p = run(forged, h);
    await advance(500);
    const result = await p;
    expect(result.modelId).toBe("l");
    expect(h.started).toEqual(["l"]);
    expect(result.legs[0].outcome).toBe("refused-privacy");
  });
});

describe("the route record and the signals", () => {
  it("the public route carries shape, legs, outcome and TTFT and no prompt", async () => {
    const h = harness({ a: { first: 120 } });
    const plan = router.executionPlan({ models: [cloudModel("a")], strategy: "single" });
    const p = run(plan, h);
    await advance(1000);
    const result = await p;
    expect(result.route).toEqual({
      strategy: "single",
      lane: "chat",
      legs: [{ modelId: "a", role: "answer", outcome: "won", ttftMs: 120 }],
      reason: "a answered.",
    });
  });

  it("the kernel gets measured numbers for its ranking", () => {
    const health = new router.ProviderHealthManager();
    health.noteSuccess("m", 900);
    health.noteSuccess("m", 1100);
    health.noteTtft("m", "voice", 300);
    health.noteTtft("m", "voice", 500);
    health.noteTtft("m", "chat", 700);
    const signals = router.kernelSignalsFor("m", health);
    expect(signals.avg_ms).toBe(1000);
    expect(signals.ttft_ms).toBe(300);
    expect(signals.chat_ttft_ms).toBe(700);
    expect(router.kernelSignalsFor("none", health)).toEqual({});
  });

  it("a spoken turn is scored on time to first words, so a long answer does not lower it", () => {
    const health = new router.ProviderHealthManager();
    health.noteSuccess("quick-start-long-answer", 9000);
    health.noteTtft("quick-start-long-answer", "voice", 200);
    health.noteSuccess("slow-start", 1500);
    health.noteTtft("slow-start", "voice", 1500);
    const rows = ["quick-start-long-answer", "slow-start"].map((id) =>
      router.describe(cloudModel(id), health),
    );
    expect(rows[0].ttftMs).toBe(200);
    const score = (row: unknown) =>
      router.scoreModel(row, { surface: "voice", policy: "free-preferred", requirements: {} });
    expect(score(rows[0])).toBeGreaterThan(score(rows[1]));
  });

  it("hedge delay: from measured p95, never under the floor, always under the spoken deadline", () => {
    const { hedgeDelayMs, FIRST_DELTA_CLOUD_MS } = require_("../../electron/stream-watchdog.cjs");
    const cloud = { type: "cloud" };
    expect(hedgeDelayMs({ surface: "voice", model: cloud, p95Ms: 100 })).toBe(1200);
    expect(hedgeDelayMs({ surface: "voice", model: cloud, p95Ms: 99999 })).toBeLessThan(
      FIRST_DELTA_CLOUD_MS,
    );
    expect(hedgeDelayMs({ surface: "voice", model: { type: "local" }, coldLoad: true })).toBe(0);
    expect(hedgeDelayMs({ surface: "chat", model: cloud, p95Ms: 4000 })).toBe(4000);
  });
});
