/**
 * The model fleet view the brain reads: states, fit, class, runners, the last route, and what never appears in it.
 * Pure data in, pure data out: no engine, no network, no clock of the day.
 */
import { describe, expect, it } from "vitest";
import {
  FLEET_FACTS_HEADER,
  answerFleetQuestion,
  buildFleetSnapshot,
  describeFits,
  describeLoaded,
  describeWhyChosen,
  fitOf,
  fleetFactsBlock,
  type FleetInput,
} from "../../src/lib/friday/brain/fleet-snapshot";

const NOW = 1_000_000;

const row = (over: Record<string, unknown>) => ({
  id: "m",
  label: "Model",
  provider: "ollama",
  providerId: "ollama",
  modelName: "m",
  type: "local",
  access: "free",
  role: "brain",
  contextK: 8,
  available: true,
  eligible: true,
  health: "ready",
  healthCategory: null,
  coolingDown: false,
  cooldownUntil: 0,
  latencyMs: null,
  priority: 1,
  supportsStreaming: true,
  supportsTools: false,
  supportsVision: false,
  resident: false,
  sizeGb: 2,
  ...over,
});

const runners = {
  ok: true,
  at: NOW,
  halted: false,
  runners: {
    ok: true,
    at: NOW,
    halted: false,
    runners: [
      {
        id: "ollama",
        name: "Ollama",
        family: "server",
        state: "ready",
        enabled: true,
        installed: true,
        running: true,
        refs: 0,
        idleClass: "heavy",
        expiresInMs: null,
        breaker: "closed",
        failures: 0,
        retryInMs: 0,
        lastError: null,
        resident: [{ id: "qwen-7b", state: "ready", sizeMb: 4700, lastUsedAt: null }],
        formats: [],
        tasks: [],
        coldMs: null,
        lastProbeAt: null,
      },
    ],
    resident: [{ runner: "ollama", id: "qwen-7b", state: "ready", sizeMb: 4700, lastUsedAt: null }],
    loading: [],
    queue: { ollama: { waiting: 2, active: null } },
    route: {
      at: 1,
      task: "chat",
      model: "qwen-7b",
      runner: "ollama",
      order: [],
      reason: "it is already loaded",
      pcClass: null,
      ok: true,
      progressive: null,
    },
  },
} as unknown as NonNullable<FleetInput["runners"]>;

const input = (over: Partial<FleetInput> = {}): FleetInput => ({
  registry: {
    routeMode: "auto",
    policy: "free-preferred",
    models: [
      row({
        id: "ollama:qwen-7b",
        label: "Qwen 7B",
        modelName: "qwen-7b",
        sizeGb: 4.7,
        resident: true,
        latencyMs: 300,
        supportsTools: true,
      }),
      row({
        id: "ollama:llama-70b",
        label: "Llama 70B",
        modelName: "llama-70b",
        sizeGb: 40,
        contextK: 128,
      }),
      row({
        id: "groq:fast",
        label: "Groq Fast",
        providerId: "groq",
        provider: "groq",
        type: "cloud",
        access: "free",
        sizeGb: 0,
        supportsVision: true,
        latencyMs: 150,
      }),
      row({
        id: "x:paid",
        label: "Paid Giant",
        providerId: "x",
        provider: "x",
        type: "cloud",
        access: "paid",
        sizeGb: 0,
        latencyMs: 90,
      }),
      row({
        id: "x:mystery",
        label: "Mystery One",
        providerId: "x",
        provider: "x",
        type: "cloud",
        access: "unknown",
        sizeGb: 0,
      }),
      row({
        id: "ollama:cool",
        label: "Cooling Model",
        modelName: "cool",
        coolingDown: true,
        cooldownUntil: NOW + 30_000,
      }),
    ],
  } as never,
  system: { gpu: "RTX Test", vramGb: 8, ramGb: 16 },
  live: {
    byId: {},
    decisions: [
      {
        at: 1,
        modelId: "ollama:qwen-7b",
        why: "free and already loaded",
        latencyMs: 300,
        outcome: "ok",
      },
    ],
  } as never,
  runners,
  now: NOW,
  ...over,
});

describe("fit against this PC", () => {
  it("says what fits the GPU, RAM, spills, or is too big, and unknown when not probed", () => {
    const hw = { vramGb: 8, ramGb: 16, known: true };
    expect(fitOf(4.7, hw)).toBe("fits-gpu");
    expect(fitOf(9, hw)).toBe("fits-ram");
    expect(fitOf(40, hw)).toBe("too-big");
    expect(fitOf(4.7, { vramGb: 0, ramGb: 0, known: false })).toBe("unknown");
    expect(fitOf(0, hw)).toBe("unknown");
  });
});

describe("the fleet snapshot", () => {
  const snap = buildFleetSnapshot(input());
  const byId = (id: string) => snap.models.find((m) => m.id === id)!;

  it("carries loaded, class, capability, fit and cooldown per model", () => {
    expect(byId("ollama:qwen-7b")).toMatchObject({
      loaded: true,
      tools: true,
      fit: "fits-gpu",
      access: "free",
    });
    expect(byId("ollama:llama-70b")).toMatchObject({
      loaded: false,
      fit: "too-big",
      contextK: 128,
    });
    expect(byId("groq:fast")).toMatchObject({ vision: true, fit: "unknown", installed: false });
    expect(byId("ollama:cool")).toMatchObject({ health: "cooling-down", cooldownSeconds: 30 });
  });

  it("lists runners with what each holds and its queue, and the last route with its reason", () => {
    expect(snap.runners[0]).toMatchObject({ name: "Ollama", loaded: ["qwen-7b"], queued: 2 });
    expect(describeLoaded(snap)).toMatch(/Ollama: loaded qwen-7b/);
    expect(describeLoaded(snap)).toMatch(/2 waiting/);
    expect(describeWhyChosen(snap)).toMatch(/free and already loaded/);
    expect(describeWhyChosen(snap)).toMatch(/privacy and billing rules run first/);
  });

  it("is honest when nothing has reported", () => {
    const empty = buildFleetSnapshot(input({ runners: null, live: null, system: null }));
    expect(describeLoaded({ ...empty, models: [] })).toMatch(/Not measured/);
    expect(describeFits(empty)).toMatch(/Not measured/);
    expect(describeWhyChosen(empty)).toMatch(/not routed a request yet/);
  });

  it("carries no key, token, endpoint or home folder", () => {
    const dirty = buildFleetSnapshot(
      input({
        registry: {
          routeMode: "auto",
          policy: "free-preferred",
          models: [
            row({
              id: "ollama:a",
              label: "C:\\Users\\Someone\\models\\a",
              disabledReason: `key ${"sk-" + "a".repeat(30)} for person@${"example"}.com`,
              apiKey: "should-not-appear",
              endpoint: "http://127.0.0.1:1234",
            }),
          ],
        } as never,
      }),
    );
    const text = JSON.stringify(dirty);
    expect(text).not.toMatch(/Someone/);
    expect(text).not.toMatch(/sk-a{10}/);
    expect(text).not.toMatch(/person@/);
    expect(text).not.toMatch(/apiKey|should-not-appear|127\.0\.0\.1/);
  });
});

describe("questions the fleet answers", () => {
  const snap = buildFleetSnapshot(input());
  const ask = (q: string) => answerFleetQuestion(q, snap);

  it("which runner is loaded", () => {
    expect(ask("which runner is loaded")).toMatch(/Ollama: loaded qwen-7b/);
    expect(ask("kaun sa runner chal raha hai")).toMatch(/Ollama/);
  });

  it("why did you pick that model", () => {
    expect(ask("why did you pick that model")).toMatch(/free and already loaded/);
    expect(ask("kyun chuna ye model")).toMatch(/free and already loaded/);
  });

  it("is this model free, and what is paid or unknown", () => {
    expect(ask("is qwen 7b free")).toMatch(/free \(runs on this PC\)/);
    expect(ask("is groq fast free")).toMatch(/free \(provider evidence on file\)/);
    expect(ask("is paid giant free")).toMatch(/paid/);
    expect(ask("is mystery one free")).toMatch(/cost unknown.*hidden until paid access/);
  });

  it("what fits my GPU", () => {
    const text = ask("what fits my gpu")!;
    expect(text).toMatch(/8 GB video memory/);
    expect(text).toMatch(/Fits the GPU: Qwen 7B/);
    expect(text).toMatch(/Too big: Llama 70B/);
  });

  it("names a fastest model only among free or local ones with a measurement", () => {
    const text = ask("which is the fastest model")!;
    expect(text).toMatch(/Groq Fast/);
    expect(text).not.toMatch(/Paid Giant/);
  });

  it("lists vision models that are free or local", () => {
    expect(ask("which models have vision")).toMatch(/Groq Fast/);
  });

  it("leaves unrelated questions alone", () => {
    expect(ask("is this model good at maths")).toBeNull();
    expect(ask("write a poem")).toBeNull();
  });
});

describe("the digest for a model", () => {
  const snap = buildFleetSnapshot(input());
  it("is empty when the turn could reach a cloud model, and tagged private otherwise", () => {
    expect(fleetFactsBlock(snap, { cloudBound: true })).toBe("");
    const local = fleetFactsBlock(snap, { cloudBound: false });
    expect(local.startsWith(FLEET_FACTS_HEADER)).toBe(true);
    expect(local).toMatch(/Loaded: Qwen 7B/);
  });
});
