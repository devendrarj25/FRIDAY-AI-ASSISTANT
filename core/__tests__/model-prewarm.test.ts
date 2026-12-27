/**
 * Prewarm and progressive answering (electron/model-prewarm.cjs): the one model the owner is about to need loads ahead
 * of the turn, debounced, gated by the PC's tier, cancelled by Stop everything and by a real turn, counted as hit or
 * miss; a cold model never makes a spoken turn wait while a resident one can answer. Fake clock and timers.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SPOKEN_NOTES } from "../../src/lib/friday/conversation-style";

const require_ = createRequire(import.meta.url);
const pre = require_("../../electron/model-prewarm.cjs");
const tiersFile = JSON.parse(
  readFileSync(path.join(__dirname, "..", "..", "config", "chat-tiers.json"), "utf8"),
);

function rig(tier = "T3", over: Record<string, unknown> = {}) {
  const clock = { t: 1_000_000 };
  const timers: Array<{ at: number; fn: () => void; dead: boolean }> = [];
  const warm = vi.fn(
    async (_a?: { signal: AbortSignal; tag?: string }) => ({ ok: true }) as { ok: boolean },
  );
  const resident = new Set<string>();
  let allowed = true;
  const p = pre.createPrewarm({
    tier: () => tier,
    policy: () => pre.policyFor(tier, { tiers: tiersFile }),
    warm,
    allowed: () => allowed,
    isResident: (tag: string) => resident.has(tag),
    now: () => clock.t,
    setTimer: (fn: () => void, ms: number) => {
      const t = { at: clock.t + ms, fn, dead: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t: { dead: boolean }) => {
      t.dead = true;
    },
    ...over,
  });
  const advance = async (ms: number) => {
    clock.t += ms;
    for (const t of timers) {
      if (!t.dead && t.at <= clock.t) {
        t.dead = true;
        t.fn();
      }
    }
    await Promise.resolve();
    await Promise.resolve();
  };
  return { p, clock, warm, resident, advance, setAllowed: (v: boolean) => (allowed = v), timers };
}

describe("which triggers a tier runs", () => {
  it("only Auto mode on a T0 PC, the chat box and the model behind a quick answer from T1 on, all on T3, read from the one table", () => {
    // A small PC loads nothing ahead but the brain Auto mode needs with the first sentence.
    expect(pre.policyFor("T0", { tiers: tiersFile })).toEqual({
      enabled: true,
      triggers: ["voice-mode"],
    });
    expect(pre.policyFor("T1", { tiers: tiersFile }).triggers).toEqual([
      "voice-mode",
      "chat-focus",
      "after-swap",
    ]);
    expect(pre.policyFor("T2", { tiers: tiersFile }).triggers).toEqual([
      "voice-mode",
      "chat-focus",
      "model-switch",
      "after-swap",
    ]);
    expect(pre.policyFor("T3", { tiers: tiersFile }).triggers).toEqual(pre.TRIGGERS);
    expect(pre.policyFor("T3", { tiers: {} })).toEqual({ enabled: false, triggers: [] });
  });

  it("a tier whose scheduler policy says warmModels false runs Auto mode's warm and no other, whatever the table lists", () => {
    const lie = { ollamaSettings: { residency: { prewarm: { T0: [...pre.TRIGGERS] } } } };
    expect(pre.policyFor("T0", { tiers: lie })).toEqual({
      enabled: true,
      triggers: ["voice-mode"],
    });
  });
});

describe("the start-up warm reads the scheduler's warmModels and modelWarmIdleMs", () => {
  it("waits for the tier's quiet time, needs an intent, and never warms on a T0 PC", () => {
    expect(pre.bootWarmDecision({ tier: "T0", idleMs: 1e9, hasIntent: true })).toMatchObject({
      warm: false,
      reason: "tier",
    });
    expect(pre.bootWarmDecision({ tier: "T1", idleMs: 1e9, hasIntent: false })).toMatchObject({
      warm: false,
      reason: "no-intent",
    });
    expect(pre.bootWarmDecision({ tier: "T1", idleMs: 4000, hasIntent: true })).toEqual({
      warm: false,
      waitMs: 6000,
      reason: "not-quiet",
    });
    expect(pre.bootWarmDecision({ tier: "T1", idleMs: 10_000, hasIntent: true })).toMatchObject({
      warm: true,
      waitMs: 0,
    });
    expect(pre.bootWarmDecision({ tier: "T3", idleMs: 3000, hasIntent: true }).warm).toBe(true);
    expect(pre.bootWarmDecision({ tier: "T9", idleMs: 1e9, hasIntent: true }).warm).toBe(false);
  });
});

describe("a prewarm", () => {
  it("the voice switch warms the fast model at once, once per ten minutes", async () => {
    const { p, warm, advance } = rig("T1");
    expect(p.request({ trigger: "voice-mode", tag: "qwen3:4b", role: "fast" })).toEqual({
      status: "scheduled",
    });
    await advance(0);
    expect(warm).toHaveBeenCalledTimes(1);
    expect((warm.mock.calls[0] as unknown[])[0]).toMatchObject({
      tag: "qwen3:4b",
      role: "fast",
      trigger: "voice-mode",
    });
    expect(p.request({ trigger: "voice-mode", tag: "qwen3:4b" })).toEqual({
      status: "skipped",
      reason: "recent",
    });
    await advance(10 * 60_000 + 1);
    expect(p.request({ trigger: "voice-mode", tag: "qwen3:4b" }).status).toBe("scheduled");
  });

  it("tells a waiting caller how its warm ended: warmed, failed, or skipped late (the boot stage reads this)", async () => {
    const warmed = rig("T1");
    const done = vi.fn();
    warmed.p.request({ trigger: "voice-mode", tag: "qwen3:4b", role: "fast", onSettled: done });
    await warmed.advance(0);
    expect(done).toHaveBeenCalledWith({ status: "warmed" });

    const failing = rig("T1", { warm: vi.fn(async () => Promise.reject(new Error("no model"))) });
    const failed = vi.fn();
    failing.p.request({ trigger: "voice-mode", tag: "qwen3:4b", onSettled: failed });
    await failing.advance(0);
    expect(failed).toHaveBeenCalledWith({ status: "failed" });

    // Busy at the moment the timer fires: the late skip is reported, and the load never ran.
    const busy = rig("T3");
    const late = vi.fn();
    busy.p.request({ trigger: "model-switch", tag: "qwen3:4b", onSettled: late });
    busy.setAllowed(false);
    await busy.advance(1500);
    expect(late).toHaveBeenCalledWith({ status: "skipped", reason: "busy" });
    expect(busy.warm).not.toHaveBeenCalled();

    // A request skipped at once answers through its return value and never calls the hook.
    const hook = vi.fn();
    expect(warmed.p.request({ trigger: "voice-mode", tag: "qwen3:4b", onSettled: hook })).toEqual({
      status: "skipped",
      reason: "recent",
    });
    await warmed.advance(0);
    expect(hook).not.toHaveBeenCalled();
    // A hook that throws never breaks the warm.
    const t3 = rig("T3");
    t3.p.request({
      trigger: "voice-mode",
      tag: "a",
      onSettled: () => {
        throw new Error("hook");
      },
    });
    await expect(t3.advance(0)).resolves.toBeUndefined();
  });

  it("a burst of model switches is collapsed: only the last one warms, after the debounce", async () => {
    const { p, warm, advance } = rig("T2");
    p.request({ trigger: "model-switch", tag: "a:1b" });
    await advance(500);
    p.request({ trigger: "model-switch", tag: "b:8b" });
    await advance(1000);
    expect(warm).not.toHaveBeenCalled();
    await advance(600);
    expect(warm).toHaveBeenCalledTimes(1);
    expect((warm.mock.calls[0] as unknown[])[0]).toMatchObject({ tag: "b:8b" });
  });

  it("the chat box focus warms only after a quiet spell, and a model already resident is left alone", async () => {
    const { p, warm, resident, advance } = rig("T2");
    expect(p.request({ trigger: "chat-focus", tag: "m", idleForMs: 10_000 })).toEqual({
      status: "skipped",
      reason: "not-idle",
    });
    resident.add("m");
    expect(p.request({ trigger: "chat-focus", tag: "m", idleForMs: 120_000 })).toEqual({
      status: "skipped",
      reason: "resident",
    });
    resident.clear();
    expect(p.request({ trigger: "chat-focus", tag: "m", idleForMs: 120_000 }).status).toBe(
      "scheduled",
    );
    await advance(500);
    expect(warm).toHaveBeenCalledTimes(1);
  });

  it("a trigger the tier does not run is skipped, and so is a PC that is busy, under pressure or on battery", async () => {
    const t1 = rig("T1");
    expect(t1.p.request({ trigger: "workflow-due", tag: "m" })).toEqual({
      status: "skipped",
      reason: "tier",
    });
    expect(rig("T0").p.request({ trigger: "chat-focus", tag: "m", idleForMs: 1e9 })).toEqual({
      status: "skipped",
      reason: "tier",
    });
    t1.setAllowed(false);
    expect(t1.p.request({ trigger: "voice-mode", tag: "m" })).toEqual({
      status: "skipped",
      reason: "busy",
    });
    expect(t1.p.request({ trigger: "nonsense", tag: "m" }).status).toBe("skipped");
    expect(t1.warm).not.toHaveBeenCalled();
  });

  it("a pressure change between the request and the timer cancels the load, nothing throws if the load fails", async () => {
    const r = rig("T2");
    r.p.request({ trigger: "model-switch", tag: "m" });
    r.setAllowed(false);
    await r.advance(2000);
    expect(r.warm).not.toHaveBeenCalled();
    const failing = rig("T1", {});
    failing.warm.mockRejectedValueOnce(new Error("no engine"));
    failing.p.request({ trigger: "voice-mode", tag: "m" });
    await failing.advance(0);
    expect(failing.p.status().stats["voice-mode"].warms).toBe(0);
  });

  it("Stop everything cancels waiting requests and a load that started, and holds new ones until resume", async () => {
    const { p, warm, advance } = rig("T2");
    let signal: AbortSignal | null = null;
    warm.mockImplementationOnce(async (a?: { signal: AbortSignal }) => {
      signal = a?.signal ?? null;
      return new Promise<{ ok: boolean }>(() => undefined);
    });
    p.request({ trigger: "voice-mode", tag: "fast" });
    await advance(0);
    p.request({ trigger: "model-switch", tag: "later" });
    p.cancelAll("stop-everything");
    expect((signal as AbortSignal | null)?.aborted).toBe(true);
    await advance(5000);
    expect(warm).toHaveBeenCalledTimes(1);
    expect(p.request({ trigger: "model-switch", tag: "x" })).toEqual({
      status: "skipped",
      reason: "halted",
    });
    p.resume();
    expect(p.request({ trigger: "model-switch", tag: "x" }).status).toBe("scheduled");
  });

  it("a real turn on another model cancels the waiting prewarm; one on the warmed model is a hit", async () => {
    const { p, warm, advance } = rig("T2");
    p.request({ trigger: "model-switch", tag: "guess" });
    p.noteUse("real");
    await advance(2000);
    expect(warm).not.toHaveBeenCalled();
    p.request({ trigger: "voice-mode", tag: "fast" });
    await advance(0);
    expect(p.noteUse("fast")).toBe(true);
    expect(p.status().stats["voice-mode"]).toMatchObject({ warms: 1, hits: 1, misses: 0 });
  });

  it("a trigger whose warms are not used turns itself off, and the owner can turn it on again", async () => {
    const { p, warm, clock, advance } = rig("T2");
    for (let i = 0; i < 5; i += 1) {
      p.request({ trigger: "voice-mode", tag: `m${i}` });
      await advance(0);
      clock.t += 6 * 60_000; // never used within the window
    }
    p.request({ trigger: "voice-mode", tag: "last" }); // expiry is counted lazily, on the next request
    expect(p.status().disabled).toEqual(["voice-mode"]);
    expect(p.request({ trigger: "voice-mode", tag: "again" })).toEqual({
      status: "skipped",
      reason: "disabled",
    });
    const calls = warm.mock.calls.length;
    p.enable("voice-mode");
    expect(p.status().disabled).toEqual([]);
    expect(p.request({ trigger: "voice-mode", tag: "again" }).status).toBe("scheduled");
    await advance(0);
    expect(warm.mock.calls.length).toBe(calls + 1);
  });
});

describe("progressive answering", () => {
  const resident = [{ id: "qwen3:4b", role: "fast" }];
  const cold = (over = {}) => ({
    id: "qwen3:14b",
    resident: false,
    coldLoadMs: 20_000,
    role: "best",
    ...over,
  });

  it("a resident model answers as it is, with nothing loading", () => {
    expect(pre.chooseProgressive({ selected: { id: "m", resident: true }, resident })).toEqual({
      model: "m",
      handoff: null,
      loading: null,
    });
    expect(pre.chooseProgressive({})).toEqual({ model: null, handoff: null, loading: null });
  });

  it("a model the owner picked is kept, and the turn says it is loading", () => {
    expect(pre.chooseProgressive({ selected: cold(), resident, mode: "manual" })).toEqual({
      model: "qwen3:14b",
      handoff: null,
      loading: { model: "qwen3:14b", etaMs: 20_000, class: "best" },
    });
  });

  it("auto: a spoken turn starts on the resident model, handing off for a hard answer", () => {
    expect(pre.chooseProgressive({ selected: cold(), resident, voice: true })).toMatchObject({
      model: "qwen3:4b",
      handoff: null,
    });
    expect(
      pre.chooseProgressive({ selected: cold(), resident, voice: true, hard: true }),
    ).toMatchObject({
      model: "qwen3:4b",
      handoff: "qwen3:14b",
    });
  });

  it("auto: a typed turn waits for a cold model that is not much slower, and starts on the resident one when it is", () => {
    expect(
      pre.chooseProgressive({
        selected: cold({ coldLoadMs: 2000 }),
        resident,
        coldLoadMsOfResident: 1000,
      }).model,
    ).toBe("qwen3:14b");
    expect(
      pre.chooseProgressive({
        selected: cold({ coldLoadMs: 4000 }),
        resident,
        coldLoadMsOfResident: 1000,
      }).model,
    ).toBe("qwen3:4b");
    // a cold load of unknown length counts as much slower
    expect(pre.chooseProgressive({ selected: cold({ coldLoadMs: null }), resident }).model).toBe(
      "qwen3:4b",
    );
    expect(
      pre.chooseProgressive({ selected: cold({ coldLoadMs: null }), resident }).loading?.etaMs,
    ).toBeNull();
  });

  it("with nothing resident to answer, the selected model is used", () => {
    expect(pre.chooseProgressive({ selected: cold(), resident: [], voice: true }).model).toBe(
      "qwen3:14b",
    );
    expect(
      pre.chooseProgressive({ selected: cold(), resident: [{ id: "qwen3:14b" }], voice: true })
        .model,
    ).toBe("qwen3:14b");
  });
});

describe("cold-load history", () => {
  it("keeps the last loads per model and answers their median; no history, no number", () => {
    let store: Record<string, number[]> = {};
    const stats = pre.createColdLoadStats({
      read: () => store,
      write: (v: typeof store) => (store = v),
      keep: 3,
    });
    expect(stats.median("m")).toBeNull();
    stats.record("m", 4000);
    stats.record("m", 1000);
    expect(stats.record("m", 2000)).toBe(2000);
    stats.record("m", 9000);
    expect(store["m"]).toEqual([1000, 2000, 9000]);
    expect(stats.median("m")).toBe(2000);
    expect(stats.record("m", -1)).toBeNull();
    expect(stats.record("", 5)).toBeNull();
    const broken = pre.createColdLoadStats({
      read: () => {
        throw new Error("x");
      },
      write: () => {
        throw new Error("y");
      },
    });
    expect(broken.record("m", 100)).toBe(100);
    expect(broken.median("m")).toBeNull();
  });
});

describe("a loaded model stands in for a cold one twice, never for ever", () => {
  it("counts the stand-ins of one model, hands its warm out once, and starts again when it is loaded", () => {
    const memory = pre.createSwapMemory();
    expect(memory.take()).toBeNull();
    expect(memory.allowed("big:9b")).toBe(true);
    memory.swapped("big:9b");
    expect(memory.take()).toEqual({ tag: "big:9b", role: "best" });
    expect(memory.take()).toBeNull();
    memory.swapped("big:9b");
    // The third turn waits for the load instead: the better model would never be used otherwise.
    expect(memory.allowed("big:9b")).toBe(false);
    expect(memory.allowed("other:4b")).toBe(true);
    memory.loaded("big:9b");
    expect(memory.allowed("big:9b")).toBe(true);
    expect(memory.take()).toBeNull();
  });

  it("the warm behind an answer waits a second, then loads that model once", async () => {
    const { p, warm, advance } = rig("T1");
    expect(p.request({ trigger: "after-swap", tag: "big:9b" }).status).toBe("scheduled");
    expect(warm).not.toHaveBeenCalled();
    await advance(1000);
    expect(warm).toHaveBeenCalledTimes(1);
    expect(p.request({ trigger: "after-swap", tag: "big:9b" })).toEqual({
      status: "skipped",
      reason: "recent",
    });
  });
});

describe("the fixed head of a spoken prompt", () => {
  it("is known from the first turn on: all that stands before the notes of the turn", () => {
    const fixed = "You are FRIDAY.\nRule: be kind.";
    for (const clock of ["10:41", "10:52"])
      expect(pre.spokenHead(`${fixed}\n\n${SPOKEN_NOTES}\nClock ${clock}`)).toBe(fixed);
    // The page and the main process mean the same line.
    expect(pre.SPOKEN_NOTES).toBe(SPOKEN_NOTES);
  });

  it("is read through the kernel for a talk only, so a typed line never waits behind it", () => {
    const main = readFileSync(path.join(__dirname, "..", "..", "electron", "main.cjs"), "utf8");
    expect(main).toMatch(/kernelRequest\("chat\.prime", \{ modelId: row\.id, system: head \}/);
    expect(main).toMatch(
      /trigger === "voice-mode" && modelRouter\.isTaggedAs\(tag, voiceBrainTag\(\)/,
    );
    expect(main).toMatch(/if \(!head \|\| !kernelReady \|\| chatsInFlight\.size\) return;/);
  });

  it("is empty when the prompt does not say where it ends, and when it is no prompt of hers", () => {
    expect(pre.spokenHead("You are A.\nClock 10:41")).toBe("");
    expect(pre.spokenHead(null)).toBe("");
    expect(pre.spokenHead(SPOKEN_NOTES)).toBe("");
    expect(pre.spokenHead(`${"x".repeat(20_000)}${SPOKEN_NOTES}`)).toBe("");
  });
});
