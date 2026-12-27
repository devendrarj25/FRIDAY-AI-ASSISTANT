/**
 * The two warm-ups that start beside the kernel (electron/boot-warm.cjs): the speech ear and the fast chat model, each a
 * background stage of the boot plan. Nothing here opens a microphone or holds the boot screen; every stage ends in an
 * honest state with its cause. Fake hooks and a fake clock, so no PC, model or microphone is needed.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const warmApi = require_("../../electron/boot-warm.cjs") as {
  createBootWarm: (deps: Record<string, unknown>) => {
    warmSpeech: () => Promise<void>;
    warmSpeaker: () => Promise<void>;
    warmModel: () => Promise<void>;
  };
  VOICE_LABEL: string;
  MODEL_LABEL: string;
  SPEAKER_LABEL: string;
};
const sched = require_("../../electron/startup-scheduler.cjs") as {
  TIER_POLICY: Record<
    string,
    { warmAt: string; warmBudgetMs: { voice: number; model: number }; warmModels: boolean }
  >;
  MILESTONES: string[];
};
const plan = require_("../../electron/boot-plan.cjs") as {
  stageFor: (label: string) => string | null;
  STAGES: Array<{ id: string; background?: boolean }>;
};

type Value = Record<string, unknown>;

function rig(
  tier = "T2",
  over: {
    mode?: string;
    installed?: boolean;
    warm?: Value[];
    peek?: Value[];
    intent?: boolean;
    model?: () => Promise<{ status: string; reason?: string }>;
    halted?: boolean;
    whenReady?: Promise<unknown>;
    speaker?: { wanted?: boolean; installed?: boolean; warm?: () => Promise<Value> };
  } = {},
) {
  const events: string[] = [];
  const clock = { t: 0 };
  const warmReplies = [
    ...(over.warm ?? [{ ready: true, engine: "faster-whisper", model: "base" }]),
  ];
  const peekReplies = [...(over.peek ?? [])];
  const speech = {
    mode: vi.fn(() => over.mode ?? "auto"),
    installed: vi.fn(() => over.installed ?? true),
    plan: vi.fn(async () => {
      events.push("plan");
    }),
    warm: vi.fn(async () => {
      events.push("warm");
      return warmReplies.shift() as Value;
    }),
    peek: vi.fn(async () => {
      events.push("peek");
      return (peekReplies.length > 1 ? peekReplies.shift() : peekReplies[0]) as Value;
    }),
  };
  const model = {
    hasIntent: vi.fn(() => over.intent ?? true),
    warm: vi.fn(over.model ?? (async () => ({ status: "warmed" }))),
  };
  const reports: Array<[string, string, string | undefined]> = [];
  const details: string[] = [];
  const begins: string[] = [];
  const milestones: string[] = [];
  const bootWarm = warmApi.createBootWarm({
    policy: () => sched.TIER_POLICY[tier],
    begin: (label: string) => begins.push(label),
    report: (label: string, status: string, why?: string) => reports.push([label, status, why]),
    detail: (_label: string, text: string) => details.push(text),
    milestone: (name: string) => milestones.push(name),
    whenReady: over.whenReady ?? Promise.resolve(),
    halted: () => over.halted === true,
    speech,
    speaker: {
      wanted: () => over.speaker?.wanted ?? true,
      installed: () => over.speaker?.installed ?? true,
      warm: async () => {
        events.push("speaker");
        return over.speaker?.warm ? over.speaker.warm() : { ok: true };
      },
    },
    model,
    now: () => clock.t,
    sleep: async (ms: number) => {
      clock.t += ms;
    },
  });
  return { bootWarm, speech, model, reports, details, begins, milestones, clock, events };
}

describe("the warm of her own voice", () => {
  const rows = (r: ReturnType<typeof rig>) =>
    r.reports.filter(([label]) => label === warmApi.SPEAKER_LABEL);

  it("loads after the ear, and on a small PC before the chat model", async () => {
    const order: string[] = [];
    const r = rig("T1", {
      model: async () => {
        order.push(...r.events, "model");
        return { status: "warmed" };
      },
    });
    await Promise.all([r.bootWarm.warmSpeech(), r.bootWarm.warmSpeaker(), r.bootWarm.warmModel()]);
    expect(order).toEqual(["plan", "warm", "speaker", "model"]);
    expect(rows(r)).toEqual([[warmApi.SPEAKER_LABEL, "ok", "her voice is loaded on this PC"]]);
    expect(plan.stageFor(warmApi.SPEAKER_LABEL)).toBe("speaker");
    expect(plan.STAGES.find((stage) => stage.id === "speaker")?.background).toBe(true);
  });

  it("does not make the chat model wait for it on a strong PC", async () => {
    let loaded = () => {};
    const r = rig("T2", {
      speaker: { warm: () => new Promise((resolve) => (loaded = () => resolve({ ok: true }))) },
    });
    const speaker = r.bootWarm.warmSpeaker();
    await r.bootWarm.warmModel();
    expect(r.model.warm).toHaveBeenCalledTimes(1);
    expect(rows(r)).toEqual([]);
    loaded();
    await speaker;
  });

  it.each([
    [{ halted: true }, "skipped", "Stop everything is on"],
    [{ speaker: { wanted: false } }, "skipped", "Auto mode is off: her voice loads when it starts"],
    [{ speaker: { installed: false } }, "skipped", "no local voice is installed yet"],
    [{ speaker: { warm: async () => ({ ok: false, reason: "no Python" }) } }, "warn", "no Python"],
    [{ speaker: { warm: () => Promise.reject(new Error("gone")) } }, "warn", "gone"],
  ] as const)("says why when it does not load", async (over, status, why) => {
    const r = rig("T2", over as Parameters<typeof rig>[1]);
    await r.bootWarm.warmSpeaker();
    expect(rows(r)).toEqual([[warmApi.SPEAKER_LABEL, status, why]]);
  });
});

describe("the speech warm", () => {
  it("loads the ear on this PC and ends ok only when the status says it is ready", async () => {
    const r = rig("T2");
    await r.bootWarm.warmSpeech();
    expect(r.begins).toEqual([warmApi.VOICE_LABEL]);
    expect(r.reports).toEqual([
      [warmApi.VOICE_LABEL, "ok", "faster-whisper (base) loaded on this PC"],
    ]);
    // The plan of this PC reaches the worker before it starts.
    expect(r.events).toEqual(["plan", "warm"]);
    expect(r.milestones).toEqual(["voice-warm-start", "voice-warm-done"]);
  });

  it("polls a still-loading ear with its live line, then ends with the answer", async () => {
    const r = rig("T2", {
      warm: [{ ready: false, loading: { stage: "model", elapsedMs: 21_000, slow: true } }],
      peek: [
        { ready: false, loading: { stage: "model", elapsedMs: 23_000 } },
        { ready: true, engine: "faster-whisper", model: "small" },
      ],
    });
    await r.bootWarm.warmSpeech();
    expect(r.details).toEqual(["loading the speech model 21 s", "loading the speech model 23 s"]);
    expect(r.reports[0]?.[1]).toBe("ok");
  });

  it("ends as skipped (never ok) when the tier budget runs out while it still loads", async () => {
    const r = rig("T2", {
      warm: [{ ready: false, loading: { stage: "engine", elapsedMs: 1000 } }],
      peek: [{ ready: false, loading: { stage: "engine", elapsedMs: 70_000 } }],
    });
    await r.bootWarm.warmSpeech();
    expect(r.reports).toEqual([
      [warmApi.VOICE_LABEL, "skipped", "still loading; it carries on in the background"],
    ]);
    // It polled for about the budget (60 s on T2) and no longer.
    expect(r.clock.t).toBeGreaterThanOrEqual(sched.TIER_POLICY["T2"]!.warmBudgetMs.voice);
    expect(r.clock.t).toBeLessThan(sched.TIER_POLICY["T2"]!.warmBudgetMs.voice + 4000);
  });

  it("reports why the ear did not load, with the status's own reason", async () => {
    const r = rig("T3", { warm: [{ ready: false, reason: "The speech model did not load." }] });
    await r.bootWarm.warmSpeech();
    expect(r.reports).toEqual([[warmApi.VOICE_LABEL, "warn", "The speech model did not load."]]);
  });

  it("is skipped, with the reason, in Cloud voice mode, with no installed model, and after Stop everything", async () => {
    const cloud = rig("T2", { mode: "cloud" });
    await cloud.bootWarm.warmSpeech();
    expect(cloud.reports[0]?.[1]).toBe("skipped");
    expect(cloud.speech.warm).not.toHaveBeenCalled();
    const bare = rig("T2", { installed: false });
    await bare.bootWarm.warmSpeech();
    expect(bare.reports[0]).toEqual([
      warmApi.VOICE_LABEL,
      "skipped",
      "no speech model is installed yet (Voice repair in Settings installs it)",
    ]);
    expect(bare.speech.warm).not.toHaveBeenCalled();
    const stopped = rig("T2", { halted: true });
    await stopped.bootWarm.warmSpeech();
    expect(stopped.reports[0]?.[2]).toBe("Stop everything is on");
    expect(stopped.speech.warm).not.toHaveBeenCalled();
  });

  it("a thrown error is a warn with its text, never a crash", async () => {
    const r = rig("T2");
    r.speech.warm.mockRejectedValueOnce(new Error("worker spawn failed"));
    await expect(r.bootWarm.warmSpeech()).resolves.toBeUndefined();
    expect(r.reports).toEqual([[warmApi.VOICE_LABEL, "warn", "worker spawn failed"]]);
  });

  it("a strong PC starts at once; a common or small PC waits for FRIDAY ready", async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const small = rig("T1", { whenReady: gate });
    const run = small.bootWarm.warmSpeech();
    await Promise.resolve();
    await Promise.resolve();
    expect(small.begins).toEqual([]);
    expect(small.speech.warm).not.toHaveBeenCalled();
    open();
    await run;
    expect(small.begins).toEqual([warmApi.VOICE_LABEL]);
    const strong = rig("T3", { whenReady: new Promise(() => undefined) });
    await strong.bootWarm.warmSpeech();
    expect(strong.begins).toEqual([warmApi.VOICE_LABEL]);
  });
});

describe("the chat model warm", () => {
  it("ends ok when the model loaded, and the stage is a background stage that never holds the bar", async () => {
    const r = rig("T2");
    await r.bootWarm.warmModel();
    expect(r.reports).toEqual([[warmApi.MODEL_LABEL, "ok", "the fast chat model is loaded"]]);
    expect(r.milestones).toEqual(["model-warm-start", "model-warm-done"]);
    for (const id of ["voice", "warm-model"]) {
      expect(plan.STAGES.find((stage) => stage.id === id)?.background).toBe(true);
    }
  });

  it("a T0 PC never warms a chat model; no intent, Stop everything and a model already loaded are explained", async () => {
    const small = rig("T0");
    await small.bootWarm.warmModel();
    expect(small.reports[0]?.[1]).toBe("skipped");
    expect(small.model.warm).not.toHaveBeenCalled();
    const none = rig("T2", { intent: false });
    await none.bootWarm.warmModel();
    expect(none.reports[0]?.[2]).toBe("no chat model has been used yet");
    expect(none.model.warm).not.toHaveBeenCalled();
    const stopped = rig("T2", { halted: true });
    await stopped.bootWarm.warmModel();
    expect(stopped.model.warm).not.toHaveBeenCalled();
    const loaded = rig("T2", { model: async () => ({ status: "skipped", reason: "resident" }) });
    await loaded.bootWarm.warmModel();
    expect(loaded.reports[0]?.[1]).toBe("ok");
    const busy = rig("T2", { model: async () => ({ status: "skipped", reason: "busy" }) });
    await busy.bootWarm.warmModel();
    expect(busy.reports[0]).toEqual([
      warmApi.MODEL_LABEL,
      "skipped",
      "the PC is busy, so the model loads on first use",
    ]);
    const failed = rig("T2", { model: async () => ({ status: "failed" }) });
    await failed.bootWarm.warmModel();
    expect(failed.reports[0]?.[1]).toBe("warn");
  });

  it("a model still loading when the budget ends is skipped as 'carries on', never ok", async () => {
    vi.useFakeTimers();
    try {
      const r = rig("T2", { model: () => new Promise(() => undefined) });
      const run = r.bootWarm.warmModel();
      await vi.advanceTimersByTimeAsync(sched.TIER_POLICY["T2"]!.warmBudgetMs.model + 10);
      await run;
      expect(r.reports).toEqual([
        [warmApi.MODEL_LABEL, "skipped", "still loading; it carries on in the background"],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the chat warm waits for the ear", () => {
  it("starts the chat model only after the boot speech warm has ended, so the two never load side by side", async () => {
    const order: string[] = [];
    let finishEar: () => void = () => undefined;
    const r = rig("T2", {
      model: async () => {
        order.push("model");
        return { status: "warmed" };
      },
    });
    r.speech.warm.mockImplementation(
      () =>
        new Promise<Value>((resolve) => {
          finishEar = () => {
            order.push("ear");
            resolve({ ready: true, engine: "faster-whisper", model: "base" });
          };
        }),
    );
    const ear = r.bootWarm.warmSpeech();
    const chat = r.bootWarm.warmModel();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(order).toEqual([]);
    expect(r.details).toContain("waiting for the speech model to finish loading");
    finishEar();
    await ear;
    await chat;
    expect(order).toEqual(["ear", "model"]);
  });

  it("without a boot ear warm the chat warm starts at once", async () => {
    const r = rig("T2");
    await r.bootWarm.warmModel();
    expect(r.model.warm).toHaveBeenCalledTimes(1);
    expect(r.details).not.toContain("waiting for the speech model to finish loading");
  });
});

describe("the plan, the policy and the wiring", () => {
  it("names both stages in the boot plan, and no other label can land on them", () => {
    expect(plan.stageFor(warmApi.VOICE_LABEL)).toBe("voice");
    expect(plan.stageFor(warmApi.MODEL_LABEL)).toBe("warm-model");
    expect(plan.stageFor("Preparing speech recognition")).toBe("voice");
  });

  it("each tier says when the warm-ups start and how long they may work: strong PCs at the spawn, others at ready", () => {
    expect(sched.TIER_POLICY["T0"]!.warmAt).toBe("ready");
    expect(sched.TIER_POLICY["T1"]!.warmAt).toBe("ready");
    expect(sched.TIER_POLICY["T2"]!.warmAt).toBe("spawn");
    expect(sched.TIER_POLICY["T3"]!.warmAt).toBe("spawn");
    for (const [tier, row] of Object.entries(sched.TIER_POLICY)) {
      expect(row.warmBudgetMs.voice, tier).toBeGreaterThan(0);
      // The chat model budget is zero exactly where the policy never warms models.
      expect(row.warmBudgetMs.model > 0, tier).toBe(row.warmModels);
    }
    for (const name of [
      "voice-warm-start",
      "voice-warm-done",
      "model-warm-start",
      "model-warm-done",
    ]) {
      expect(sched.MILESTONES).toContain(name);
    }
  });

  it("main registers both as scheduler tasks started after the kernel spawn, never in the boot self-test, and calls only the status warm", () => {
    const main = read("electron/main.cjs");
    const start = main.indexOf("function startAfterKernel(");
    const body = main.slice(start, main.indexOf("function startPressureMonitor"));
    expect(body).toContain("if (!process.env.FRIDAY_BOOT_SELFTEST) {");
    expect(body).toContain('id: "voice-warm"');
    expect(body).toContain('id: "model-warm"');
    expect(body.indexOf('id: "voice-warm"')).toBeLessThan(
      body.indexOf("scheduler.startDeferred()"),
    );
    expect(body).toContain("void bootWarmNow().warmSpeech();");
    expect(body).toContain("void bootWarmNow().warmModel();");
    const factory = main.slice(
      main.indexOf("function bootWarmNow()"),
      main.indexOf("async function localChatTag("),
    );
    expect(factory).toContain("stt.status(false, { localOnly: true, warm: true })");
    // Loading is not speaking: her voice gets the engine's own warm-up, which carries no words.
    const warmHer = "neuralVoice.speakPcm({ warm: true })";
    expect(factory).toContain(warmHer);
    expect(body).toContain("void bootWarmNow().warmSpeaker();");
    // Loading is not listening: no microphone, capture or speaking call in the warm wiring.
    expect(
      factory.replace(warmHer, "").replace("speaker: {", "").replace(".speakerMode()", ""),
    ).not.toMatch(/transcribe|speak|mic|capture|handsFree|autoApprove/i);
    expect(factory).toContain("modelPrewarm.request(");
    // The module itself is pure: nothing but the injected hooks.
    const module_ = read("electron/boot-warm.cjs");
    expect(module_).not.toMatch(/require\(["'](?!node:)/);
    expect(module_).not.toMatch(/transcribe|speak\(|speakPcm|getUserMedia/);
  });
});
