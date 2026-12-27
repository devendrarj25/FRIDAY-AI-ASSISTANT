/**
 * What the HUD's cards and its status row say, from plain inputs: only real work lights a card, a value nobody read is a
 * dash, and the wake word is the owner's. And the shared store behind the three numbers of the main process: events, one
 * read per burst, nothing while the window is hidden. No window, no network; the clock is a number.
 */
import { describe, expect, it } from "vitest";
import { brain, type BrainState, type Run } from "../../src/lib/friday/brain-engine";
import type { TurnTraceStep } from "../../src/lib/friday/brain/turn-trace";
import {
  FACT_GAP_MS,
  NO_FACTS,
  automationFacts,
  createHudFacts,
  toolFacts,
  type HudFacts,
  type HudFactsEnv,
} from "../../src/lib/friday/hud-facts";
import {
  DASH,
  SHORT_CHARS,
  activeNodesOf,
  deriveHud,
  hudFacts,
  medianMs,
  spanOf,
  voiceCueKey,
  wakeLine,
  type ComponentId,
  type HudInputs,
} from "../../src/lib/friday/use-friday-live";

const step = (nodeId: string, over: Partial<TurnTraceStep> = {}): TurnTraceStep => ({
  id: nodeId,
  nodeId,
  label: nodeId,
  lane: "Thinking",
  state: "running",
  startedAt: 1,
  detail: "",
  ...over,
});
const run = (over: Partial<Run> = {}): Run => ({
  id: "r1",
  prompt: "hello",
  intent: "chat" as Run["intent"],
  intentLabel: "Chat",
  confidence: 0.9,
  matched: [],
  stages: [{ id: "execute", label: "Execute", state: "running", detail: "", ms: 0 }],
  agents: [],
  recalled: [],
  trace: [],
  state: "running",
  answer: "",
  startedAt: 1,
  ms: 0,
  ...over,
});
const cue = (over: Record<string, unknown> = {}, wake = "friday") =>
  voiceCueKey({ mode: "manual", voiceState: "OFF", paused: false, ...over }, wake);
const inputs = (over: Partial<HudInputs> = {}, state: Partial<BrainState> = {}): HudInputs => ({
  brain: {
    ...brain.getSnapshot(),
    runs: [],
    activeRunId: null,
    approval: null,
    messages: [],
    log: [],
    memory: [],
    ...state,
    stats: { requests: 0, toolCalls: 0, approvals: 0, lessons: 0, avgMs: 0, ...state.stats },
  },
  models: { runtimes: {}, installed: {} },
  ledger: { tasks: [], approvals: [] },
  cue: cue(),
  memory: { records: 0, pinned: 0, tiers: "" },
  capabilities: null,
  facts: NO_FACTS,
  ...over,
});
const active = (input: HudInputs) =>
  hudFacts(input)
    .components.filter((c) => c.active)
    .map((c) => c.id)
    .sort();
const card = (input: HudInputs, id: ComponentId) =>
  hudFacts(input).components.find((c) => c.id === id)!;
const during = (over: Partial<Run>, more: Partial<HudInputs> = {}) =>
  inputs(more, { runs: [run(over)], activeRunId: "r1" });

describe("a card lights only for work that is really happening", () => {
  it("a plain answer uses Brain, Memory, Model and Result, one after the other, and nothing else", () => {
    const seen = new Set<string>();
    const phases: Partial<Run>[] = [
      { trace: [step("thinking.cognition")] },
      { trace: [step("memory.tiers")] },
      { trace: [step("router.select")] },
      { trace: [step("router.select", { state: "done" })], answer: "Haan," },
    ];
    for (const phase of phases) for (const id of active(during(phase))) seen.add(id);
    expect([...seen].sort()).toEqual(["brain", "memory", "model", "result"]);
    expect(active(during(phases[2]!))).toEqual(["brain", "model"]);
    expect(active(during(phases[3]!))).toEqual(["brain", "model", "result"]);
  });

  it("a tool the model calls lights Tool with its name, and Skill, Plugin, Module stay dark", () => {
    const at = during({
      trace: [step("execution.runners", { detail: "running system-monitor hardware" })],
      tool: "tk__system-monitor__hardware",
    });
    expect(active(at)).toEqual(["brain", "tool"]);
    expect(card(at, "tool").action).toBe("system-monitor hardware");
  });

  it("a check of the answer lights Verification, and the last one is told with its outcome", () => {
    expect(active(during({ trace: [step("verify.answer")] }))).toEqual(["brain", "verification"]);
    const done = (check: Run["check"]) =>
      inputs({}, { runs: [run({ state: "done", ...(check ? { check } : {}) })] });
    expect(card(done({ state: "passed", at: 5 }), "verification")).toMatchObject({
      short: "passed",
      activeAt: 5,
      active: false,
    });
    expect(card(done({ state: "repaired", at: 5 }), "verification").short).toBe("repaired");
    expect(card(done(undefined), "verification").short).toBe("not checked");
    expect(card(inputs(), "verification").short).toBe("no check");
  });

  it("maps the steps of a turn to the card that does them", () => {
    const of = (nodeId: string, detail = "") =>
      activeNodesOf(run({ trace: [step(nodeId, { detail })] })).filter((id) => id !== "brain");
    expect(of("thinking.intent")).toEqual(["intent"]);
    expect(of("thinking.planner")).toEqual(["planner"]);
    expect(of("agents.registry")).toEqual(["agent"]);
    expect(of("agents.skills")).toEqual(["skill"]);
    expect(of("execution.runners", "plugins/office/mailer")).toEqual(["plugin"]);
    expect(of("orchestrator.report")).toEqual(["result"]);
    expect(activeNodesOf(null)).toEqual([]);
    expect(activeNodesOf(run(), true)).toEqual(["brain", "tool"]);
  });

  it("background work of the ledger lights Task or Workflow beside the chat, with its own progress", () => {
    const task = (kind: string) =>
      ({
        id: "t",
        key: "k",
        kind,
        title: "Sync photos",
        status: "running",
        progress: 40,
        startedAt: 1,
        logs: [],
      }) as never;
    const at = inputs({ ledger: { tasks: [task("sync")], approvals: [] } });
    expect(active(at)).toEqual(["task"]);
    expect(card(at, "task")).toMatchObject({ action: "Sync photos · 40%", progress: 40 });
    expect(active(inputs({ ledger: { tasks: [task("workflow")], approvals: [] } }))).toEqual([
      "workflow",
    ]);
    expect(card(inputs(), "task").short).toBe("none");
  });

  it("the status row says the same as the cards", () => {
    for (const input of [
      inputs(),
      during({ trace: [step("router.select")] }),
      inputs({ cue: cue({ mode: "auto", voiceState: "LISTENING" }) }),
    ]) {
      const live = hudFacts(input);
      const hud = deriveHud(input.brain, input.ledger, input.cue, input.facts);
      expect(hud.working).toBe(live.components.some((c) => c.active));
      expect(hud.session).toEqual(live.session);
    }
  });
});

describe("a value is real or a dash", () => {
  it("shows a dash for what was never read, never a zero", () => {
    const live = inputs();
    for (const id of ["agent", "skill", "tool", "plugin", "module", "model", "workflow"] as const)
      expect(card(live, id).short, id).toBe(DASH);
    expect(hudFacts(live).session.tokens).toBeNull();
  });

  it("reads tools, tokens and automations from their owners", () => {
    const facts: HudFacts = {
      callsToday: 12,
      lastUsed: { tools: { id: "tools/system/disk", at: 99 } },
      tokensToday: 34_500,
      automations: { on: 4, next: { name: "Backup", at: 0 }, last: null },
    };
    const live = inputs({ facts });
    expect(card(live, "tool")).toMatchObject({ short: "12 calls today", activeAt: 99 });
    expect(card(live, "tool").details).toContainEqual({ k: "last", v: "disk" });
    expect(card(live, "workflow").short).toBe("4 on");
    expect(card(live, "workflow").details.find((d) => d.k === "next")?.v).toMatch(
      /^\d\d:\d\d Backup$/,
    );
    expect(hudFacts(live).session.tokens).toBe(34_500);
    expect(card(live, "model").details).toContainEqual({ k: "tokens", v: "35k today" });
  });

  it("names the model that answered and where the loaded one sits", () => {
    const runtime = {
      modelId: "own:x",
      state: "Running",
      loadedAt: 1,
      lastUsed: 1,
      vramGb: 2,
      ramGb: 0,
    } as never;
    const live = inputs(
      { models: { runtimes: { a: runtime }, installed: { a: true } as never } },
      {
        runs: [
          run({ state: "done", answer: "ok", answeredBy: { modelName: "Qwen 3.5", line: "" } }),
        ],
      },
    );
    expect(card(live, "model").short).toBe("Qwen 3.5");
    expect(card(live, "brain").status).toBe("own:x · GPU");
  });

  it("says loading, waiting and writing with the model's name", () => {
    const loading = run({ trace: [step("router.select")] });
    loading.stages[0]!.detail = "Loading qwen3.5:2b, about 9 s";
    const at = inputs({}, { runs: [loading], activeRunId: "r1" });
    expect(card(at, "model").action).toBe("loading qwen3.5:2b");
    expect(hudFacts(at).action).toBe("Loading qwen3.5:2b, about 9 s");
    expect(card(during({ trace: [step("router.select")] }), "model").action).toMatch(/^waiting · /);
    expect(hudFacts(during({ trace: [step("router.select")] })).action).not.toMatch(/executing/i);
  });

  it("measures the median of the last turns, so one slow turn does not spoil it", () => {
    expect(medianMs([])).toBe(0);
    expect(medianMs([1000, 1200, 90_000])).toBe(1200);
    expect(medianMs([1000, 2000])).toBe(1500);
    expect(spanOf(850)).toBe("850 ms");
    expect(spanOf(1840)).toBe("1.8 s");
    expect(spanOf(12_400)).toBe("12 s");
    const live = inputs({}, { stats: { recentMs: [1800, 1800, 60_000] } as never });
    expect(card(live, "result").short).toBe("median 1.8 s");
  });

  it("counts the step for real, without an invented total", () => {
    const at = during({
      trace: [step("thinking.intent", { state: "done" }), step("router.select")],
    });
    expect(hudFacts(at).step).toBe(" · step 2");
    expect(hudFacts(inputs()).step).toBe("");
  });

  it("keeps every resting value within a small card", () => {
    const facts: HudFacts = {
      callsToday: 1284,
      lastUsed: {},
      tokensToday: 9_900_000,
      automations: { on: 12, next: null, last: null },
    };
    const count = { on: 104, all: 206, names: new Map() };
    const live = hudFacts(
      inputs(
        {
          facts,
          memory: { records: 9999, pinned: 1, tiers: "" },
          capabilities: {
            agents: count,
            skills: count,
            plugins: count,
            modules: count,
            tools: count,
          },
        },
        { stats: { requests: 9999, recentMs: [98_000] } as never },
      ),
    );
    for (const c of live.components)
      expect(c.short.length, `${c.id}: ${c.short}`).toBeLessThanOrEqual(SHORT_CHARS);
  });
});

describe("the voice words are the owner's", () => {
  it("names the wake word he chose, and none when talking is enough", () => {
    const listening = { mode: "auto", voiceState: "LISTENING" };
    const say = (over: Record<string, unknown>, wake = "jaan") =>
      hudFacts(inputs({ cue: cue({ ...listening, ...over }, wake) }));
    expect(say({}).action).toBe("Listening · say “jaan”");
    expect(say({ handsFree: true }).action).toBe("Listening · just talk");
    expect(say({ awake: true }).action).toBe("Listening · go ahead");
    expect(say({}).components.find((c) => c.id === "intent")?.short).toBe("say “jaan”");
    expect(wakeLine({ wake: "word", wakeWord: "friday" })).toBe("say “friday”");
    // The separator of the key can never come in with a word.
    expect(say({}, "ja\u001fan").action).toBe("Listening · say “ja an”");
  });

  it("muted, nobody is heard: the graphic says so, and a turn that still runs is still shown", () => {
    for (const voiceState of ["LISTENING", "SPEECH_DETECTED"]) {
      const live = hudFacts(inputs({ cue: cue({ mode: "auto", voiceState, muted: true }) }));
      expect(live.action).toBe("Microphone muted");
      const intent = live.components.find((c) => c.id === "intent")!;
      expect(intent).toMatchObject({ active: false, status: "microphone muted", short: "muted" });
    }
    const at = inputs(
      { cue: cue({ mode: "auto", voiceState: "LISTENING", muted: true }) },
      { runs: [run()], activeRunId: "r1" },
    );
    expect(hudFacts(at).voice).toBe("thinking");
  });

  it("a run that waits for his yes says so on the status row too, not that it waits for a model", () => {
    const step = { id: "t", nodeId: "thinking.intent", state: "done", detail: "", startedAt: 1 };
    const at = inputs(
      {},
      {
        runs: [run({ trace: [step] as never, state: "awaiting-approval" as Run["state"] })],
        activeRunId: "r1",
        approval: {
          runId: "r1",
          agent: "a",
          tool: "files.write",
          risk: "write",
          reason: "x",
        } as never,
      },
    );
    const hud = deriveHud(at.brain, at.ledger, at.cue);
    expect(hud.runLabel).toBe("Waiting for your approval");
    expect(hud.runLabel).toBe(hudFacts(at).action);
  });

  it("names the voice engine while she speaks", () => {
    const at = inputs({
      cue: cue({ mode: "auto", voiceState: "SPEAKING", tts: { engine: "supertonic", voice: "" } }),
    });
    expect(card(at, "model").action).toContain("FRIDAY Voice");
    expect(active(at)).toEqual(["model", "result"]);
  });
});

describe("the facts of the main process", () => {
  it("reads the run log's summary per tree and the automations' next start", () => {
    expect(
      toolFacts({
        today: 3,
        toolkits: { "tools/a": { lastAt: 5 }, "tools/b": { lastAt: 9 }, "skills/c": { lastAt: 2 } },
      }),
    ).toEqual({
      callsToday: 3,
      lastUsed: { tools: { id: "tools/b", at: 9 }, skills: { id: "skills/c", at: 2 } },
    });
    expect(toolFacts(null).callsToday).toBeNull();
    const row = (name: string, on: boolean, at: number | null, last = null) => ({
      name,
      on,
      nextAfter: () => at,
      last,
    });
    expect(
      automationFacts([row("A", true, 50), row("B", true, 20), row("C", false, 1)], 0),
    ).toEqual({
      on: 2,
      next: { name: "B", at: 20 },
      last: null,
    });
  });

  function env() {
    let clock = 1000;
    let visible = true;
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const reads: string[] = [];
    let changed: (s: "tools" | "tokens" | "automations") => void = () => undefined;
    let shown: () => void = () => undefined;
    let settle: () => void = () => undefined;
    let minute: () => void = () => undefined;
    let tokens = 1;
    const read = (name: string, patch: () => Partial<HudFacts> | null) => async () => {
      reads.push(name);
      return patch();
    };
    const it: HudFactsEnv = {
      read: {
        tools: read("tools", () => ({ callsToday: 1 })),
        tokens: read("tokens", () => ({ tokensToday: tokens })),
        automations: read("automations", () => ({
          automations: { on: 1, next: null, last: null },
        })),
      },
      listen: (fn) => ((changed = fn), () => undefined),
      everyMinute: (fn) => ((minute = fn), () => undefined),
      settled: (fn) => ((settle = fn), () => undefined),
      visible: () => visible,
      onVisible: (fn) => ((shown = fn), () => undefined),
      now: () => clock,
      setTimer: (fn, ms) => timers.push({ fn, ms }),
      clearTimer: () => undefined,
    };
    return {
      env: it,
      reads,
      timers,
      change: (s: "tools" | "tokens" | "automations") => changed(s),
      settle: () => settle(),
      minute: () => minute(),
      hide: () => (visible = false),
      show: () => ((visible = true), shown()),
      pass: (ms: number) => (clock += ms),
      setTokens: (n: number) => (tokens = n),
    };
  }
  const settled = () => new Promise((r) => setTimeout(r, 0));

  it("reads on an event, once per burst, and the automations only after the start has settled", async () => {
    const f = env();
    const store = createHudFacts(f.env);
    let heard = 0;
    store.subscribe(() => (heard += 1));
    await settled();
    expect(f.reads).toEqual(["tools", "tokens"]);
    expect(store.getSnapshot()).toMatchObject({ callsToday: 1, tokensToday: 1, automations: null });
    f.settle();
    await settled();
    expect(f.reads.at(-1)).toBe("automations");
    f.setTokens(5);
    for (let i = 0; i < 6; i += 1) f.change("tokens");
    expect(f.timers).toHaveLength(1);
    expect(f.timers[0]!.ms).toBeLessThanOrEqual(FACT_GAP_MS.tokens);
    f.pass(FACT_GAP_MS.tokens);
    f.timers[0]!.fn();
    await settled();
    expect(f.reads.filter((r) => r === "tokens")).toHaveLength(2);
    expect(store.getSnapshot().tokensToday).toBe(5);
    // The same answer again wakes nobody.
    const before = heard;
    f.pass(60_000);
    f.minute();
    await settled();
    expect(heard).toBe(before);
  });

  it("reads nothing while the window is hidden, and once what changed when it is back", async () => {
    const f = env();
    const store = createHudFacts(f.env);
    const off = store.subscribe(() => undefined);
    await settled();
    f.pass(10_000);
    f.hide();
    const before = f.reads.length;
    f.change("tools");
    f.change("tools");
    await settled();
    expect(f.reads).toHaveLength(before);
    f.show();
    await settled();
    expect(f.reads.slice(before)).toEqual(["tools"]);
    off();
  });

  it("keeps the last value when a read fails", async () => {
    const f = env();
    let fail = false;
    f.env.read.tools = async () => {
      if (fail) throw new Error("gone");
      return { callsToday: 7 };
    };
    const store = createHudFacts(f.env);
    store.subscribe(() => undefined);
    await settled();
    fail = true;
    f.pass(5000);
    f.change("tools");
    await settled();
    expect(store.getSnapshot().callsToday).toBe(7);
  });
});
