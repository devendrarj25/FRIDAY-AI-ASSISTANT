/**
 * What the Models page Chat tab shows and says, as pure logic (src/lib/friday/models-chat.ts): the list after the
 * privacy and billing rules (hidden rows are counted, never listed), the filters, which strategies a set of picks can
 * really run, which models a job can be given, and the honest sentences. Nothing here touches a store or the router.
 */
import { describe, expect, it } from "vitest";
import { MODEL_JOBS } from "../../src/lib/friday/model-jobs";
import { SELECTION_MODES, STRATEGY_CAPABILITIES } from "../../src/lib/friday/model-modes";
import { ROUTE_STRATEGIES, type RegistryModel } from "../../src/lib/friday/model-registry";
import {
  PRIVATE_TARGET_REASON,
  QUICK_JOBS,
  agoWord,
  buildChatList,
  coolingCount,
  filterChatList,
  hiddenByRulesLine,
  inUseIds,
  jobModelOptions,
  lastAnsweredBy,
  latencyWord,
  selectionForMode,
  showsManualFallback,
  strategyChoices,
  strategyScopeNote,
} from "../../src/lib/friday/models-chat";

const model = (over: Partial<RegistryModel> = {}): RegistryModel =>
  ({
    id: "ollama:llama3.1",
    label: "Llama 3.1",
    provider: "Ollama",
    providerId: "ollama",
    modelName: "llama3.1",
    type: "local",
    access: "free",
    role: "chat",
    contextK: 8,
    available: true,
    eligible: true,
    health: "ok",
    healthCategory: null,
    coolingDown: false,
    cooldownUntil: 0,
    latencyMs: null,
    priority: 10,
    supportsStreaming: true,
    supportsTools: false,
    supportsVision: false,
    resident: false,
    sizeGb: 2,
    visibility: "show",
    ...over,
  }) as RegistryModel;

const cloud = (id: string, over: Partial<RegistryModel> = {}) =>
  model({ id, label: id, modelName: id, type: "cloud", providerId: id.split(":")[0]!, ...over });

describe("buildChatList", () => {
  const rows = [
    model(),
    cloud("gemini:flash"),
    cloud("openai:gpt", { access: "paid", visibility: "hide", reason: "paid-off" } as never),
    cloud("mystery:x", { access: "unknown", visibility: "hide", reason: "cost-unknown" } as never),
    cloud("fresh:y", { visibility: "hide", reason: "pricing-stale" } as never),
    cloud("anthropic:c", { visibility: "hide", reason: "not-connected" } as never),
    model({ id: "ollama:old", visibility: "hide", reason: "retired" } as never),
    model({
      id: "ollama:cool",
      visibility: "disabled",
      coolingDown: true,
      disabledReason: "Cooling down after a failure.",
    }),
  ];

  it("lists usable rows and counts the billing-hidden ones without listing them", () => {
    const list = buildChatList(rows);
    expect(list.entries.map((e) => e.model.id)).toEqual([
      "ollama:llama3.1",
      "gemini:flash",
      "ollama:cool",
    ]);
    expect(list.usableCount).toBe(2);
    expect(list.hidden).toEqual({ total: 3, paid: 1, unknown: 1, stale: 1 });
  });

  it("keeps a billing-hidden row off the list even with show-every-model on", () => {
    const list = buildChatList(rows, { showAll: true });
    const ids = list.entries.map((e) => e.model.id);
    expect(ids).not.toContain("openai:gpt");
    expect(ids).not.toContain("mystery:x");
    expect(ids).not.toContain("fresh:y");
    // A provider that is not connected and a retired model are listed with their reasons, never usable.
    expect(ids).toContain("anthropic:c");
    expect(ids).toContain("ollama:old");
    const old = list.entries.find((e) => e.model.id === "ollama:old")!;
    expect(old.usable).toBe(false);
    expect(old.reason).toMatch(/retired/i);
    expect(list.hidden.total).toBe(3);
  });

  it("the Private quality target keeps cloud rows from being usable and says why", () => {
    const list = buildChatList(rows, { privateTarget: true });
    const flash = list.entries.find((e) => e.model.id === "gemini:flash")!;
    expect(flash.usable).toBe(false);
    expect(flash.privateBlocked).toBe(true);
    expect(flash.reason).toBe(PRIVATE_TARGET_REASON);
    expect(list.entries.find((e) => e.model.id === "ollama:llama3.1")!.usable).toBe(true);
  });

  it("sorts by the router's priority", () => {
    const list = buildChatList([
      model({ id: "ollama:a", priority: 1 }),
      model({ id: "ollama:b", priority: 9 }),
    ]);
    expect(list.entries.map((e) => e.model.id)).toEqual(["ollama:b", "ollama:a"]);
  });

  it("reads an older snapshot without a visibility field", () => {
    const { visibility: _v, ...old } = model({ id: "ollama:old2" });
    const down = { ...old, available: false, eligible: false } as unknown as RegistryModel;
    const list = buildChatList([old as RegistryModel, down]);
    expect(list.usableCount).toBe(1);
  });
});

describe("filterChatList and the hidden-by-rules line", () => {
  const entries = buildChatList([
    model(),
    cloud("gemini:flash"),
    cloud("openai:gpt", { access: "paid" }),
  ]).entries;

  it("filters by place, by cost and by search words", () => {
    expect(filterChatList(entries, { place: "local" }).map((e) => e.model.id)).toEqual([
      "ollama:llama3.1",
    ]);
    expect(filterChatList(entries, { place: "cloud" })).toHaveLength(2);
    // Local models cost nothing, so Free keeps them and drops paid cloud models.
    expect(filterChatList(entries, { cost: "free" }).map((e) => e.model.id)).toEqual([
      "ollama:llama3.1",
      "gemini:flash",
    ]);
    expect(filterChatList(entries, { query: "FLASH gemini" })).toHaveLength(1);
    expect(filterChatList(entries, { query: "nothing like it" })).toHaveLength(0);
  });

  it("says nothing when nothing is hidden and a count line when something is", () => {
    expect(hiddenByRulesLine({ total: 0, paid: 0, unknown: 0, stale: 0 })).toBe("");
    const line = hiddenByRulesLine({ total: 4, paid: 2, unknown: 1, stale: 1 });
    expect(line).toContain("Hidden by rules (4)");
    expect(line).toContain("2 paid models wait for paid access");
    expect(line).toContain("1 with no price proof stays off");
    expect(line).toContain("fresh pricing info");
  });
});

describe("modes, strategies and jobs", () => {
  it("lets the list select by the mode's own pick rule", () => {
    const kinds = Object.fromEntries(SELECTION_MODES.map((m) => [m.id, selectionForMode(m.id)]));
    expect(kinds).toMatchObject({ manual: "radio", multi: "checkbox", auto: "none" });
    for (const id of ["auto", "hybrid", "local-only", "cloud-only"] as const) {
      expect(selectionForMode(id)).toBe("none");
    }
    expect(SELECTION_MODES.map((m) => showsManualFallback(m.id))).toEqual(
      SELECTION_MODES.map((m) => m.id === "manual"),
    );
  });

  it("offers only the strategies the picks can run, and says why for the rest", () => {
    const one = strategyChoices(1);
    expect(one.filter((c) => c.selectable).every((c) => c.minModels <= 1)).toBe(true);
    const blocked = one.find((c) => c.minModels === 2)!;
    expect(blocked.selectable).toBe(false);
    expect(blocked.reason).toBe("needs 2 models");
    const three = strategyChoices(3);
    expect(three.every((c) => c.selectable === c.wired)).toBe(true);
    expect(strategyChoices(null)).toHaveLength(ROUTE_STRATEGIES.length);
  });

  it("never lets an unwired strategy be chosen", () => {
    const cap = STRATEGY_CAPABILITIES[ROUTE_STRATEGIES[1]!];
    const was = cap.wired;
    (cap as { wired: boolean }).wired = false;
    try {
      const choice = strategyChoices(5).find((c) => c.id === cap.id)!;
      expect(choice.selectable).toBe(false);
      expect(choice.reason).toBe("Not wired yet");
    } finally {
      (cap as { wired: boolean }).wired = was;
    }
  });

  it("notes a stored strategy only outside Multi, and only when it is not Auto", () => {
    expect(strategyScopeNote("multi", "parallel")).toBe("");
    expect(strategyScopeNote("auto", "auto")).toBe("");
    expect(strategyScopeNote("auto", "parallel")).toContain("also shapes");
  });

  it("gives the quick chips the chat jobs without Brain, and no voice job", () => {
    expect(QUICK_JOBS.some((j) => j.id === "brain")).toBe(false);
    expect(QUICK_JOBS.every((j) => j.group === "chat")).toBe(true);
    expect(QUICK_JOBS.length).toBeGreaterThan(0);
    expect(MODEL_JOBS.filter((j) => j.group === "voice").length).toBeGreaterThan(0);
  });

  it("offers a job only the models it can use, on this PC or connected", () => {
    const spec = (id: string, category: string) => ({ id, category }) as never;
    const catalog = [spec("a", "chat"), spec("b", "chat"), spec("c", "vision"), spec("d", "chat")];
    const status: Record<string, string> = {
      a: "Ready",
      b: "Not installed",
      c: "Ready",
      d: "Available",
    };
    const out = jobModelOptions({ accepts: ["chat"] } as never, catalog, (id) => status[id]!);
    expect(out.map((m) => m.id)).toEqual(["a"]);
    const only = jobModelOptions(
      { accepts: ["chat", "vision"], only: ["c"] } as never,
      catalog,
      (id) => status[id]!,
    );
    expect(only.map((m) => m.id)).toEqual(["c"]);
  });
});

describe("what happened and what is in use", () => {
  it("names the newest answered decision, skipping failures", () => {
    const decisions = [
      { at: 1, modelId: "a", why: "", latencyMs: 300, outcome: "ok" },
      { at: 2, modelId: "b", why: "", latencyMs: 0, outcome: "failed" },
    ] as never;
    const last = lastAnsweredBy(decisions, (id) => `Name ${id}`);
    expect(last).toEqual({ label: "Name a", latencyMs: 300, at: 1 });
    expect(lastAnsweredBy([] as never, (id) => id)).toBeNull();
  });

  it("writes latency and age words", () => {
    expect(latencyWord(340)).toBe("340 ms");
    expect(latencyWord(2100)).toBe("2.1 s");
    expect(latencyWord(null)).toBe("");
    expect(agoWord(1000, 1000 + 10_000)).toBe("just now");
    expect(agoWord(0, 3 * 60_000)).toBe("3 min ago");
    expect(agoWord(0, 2 * 3600_000)).toBe("2 h ago");
  });

  it("marks the first of an order in use, or every model of a fan-out", () => {
    expect(inUseIds(null).size).toBe(0);
    const order = [{ id: "a" }, { id: "b" }] as never;
    expect([...inUseIds({ order, fansOut: false } as never)]).toEqual(["a"]);
    expect([...inUseIds({ order, fansOut: true } as never)]).toEqual(["a", "b"]);
  });

  it("counts only the models that are cooling down and still shown", () => {
    expect(
      coolingCount([
        model({ coolingDown: true, visibility: "disabled" }),
        model({ id: "x", coolingDown: true, visibility: "hide" }),
        model({ id: "y" }),
      ]),
    ).toBe(1);
  });
});
