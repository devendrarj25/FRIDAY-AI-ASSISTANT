/**
 * The selection-mode registry and its pure resolver (the dry-run explanation).
 *
 * Six modes, each with its own needs, picks and wording. The resolver mirrors
 * the router: picks lead or restrict by mode, a pin keeps its place, Multi takes
 * a strategy, a spoken turn hedges instead of waiting for several models, and the
 * privacy and billing rules always close the explanation.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  LOCAL_ANSWER_CAPABILITIES,
  ROLE_STRATEGIES,
  ROUTE_MODES,
  ROUTE_STRATEGIES,
  SELECTION_MODES,
  SELECTION_MODE_BY_ID,
  STRATEGY_CAPABILITIES,
  localAnswerForStrategy,
  multiRolesRequested,
  picksForMode,
  resolveSelection,
  selectionMode,
  strategyCapability,
  strategyForLocalAnswer,
  validateSelection,
  type ModeContext,
  type ModeModel,
} from "../../src/lib/friday/model-modes";
import { considerCollaboration } from "../../src/lib/friday/brain/multi-model";

const require_ = createRequire(import.meta.url);
const router = require_("../../electron/model-router.cjs");

const MODELS: ModeModel[] = [
  {
    id: "ollama:llama3.1",
    label: "Llama",
    type: "local",
    access: "free",
    available: true,
    resident: true,
  },
  {
    id: "ollama:phi4-mini",
    label: "Phi",
    type: "local",
    access: "free",
    available: true,
  },
  { id: "gemini:flash", label: "Gemini Flash", type: "cloud", access: "free", available: true },
  { id: "groq:llama", label: "Groq Llama", type: "cloud", access: "free", available: true },
  { id: "openai:gpt", label: "GPT", type: "cloud", access: "paid", available: true },
  { id: "mystery:x", label: "Mystery", type: "cloud", access: "unknown", available: true },
];

const ctx = (over: Partial<ModeContext> = {}): ModeContext => ({
  mode: "auto",
  picks: [],
  strategy: "auto",
  manualFallback: "local-fallback",
  qualityTarget: "balanced",
  models: MODELS,
  ...over,
});

const orderIds = (c: ModeContext) => resolveSelection(c).order.map((s) => s.id);
const FIREWALL = /SENSITIVE text never goes to a cloud model/;

describe("the registry", () => {
  it("lists the six modes the router knows, each once, with its own text", () => {
    expect(SELECTION_MODES.map((m) => m.id).sort()).toEqual([...ROUTE_MODES].sort());
    expect(new Set(SELECTION_MODES.map((m) => m.id)).size).toBe(6);
    for (const mode of SELECTION_MODES) {
      expect(SELECTION_MODE_BY_ID[mode.id]).toBe(mode);
      expect(mode.label.length).toBeGreaterThan(0);
      expect(mode.short.length).toBeGreaterThan(0);
      expect(mode.description.length).toBeGreaterThan(0);
      expect(mode.readBy.storeKeys).toContain("friday.models.route-mode.v1");
      expect(mode.readBy.surfaces).toEqual(expect.arrayContaining(["chat", "voice"]));
    }
    const labels = SELECTION_MODES.map((m) => m.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("an unknown mode reads as Automatic", () => {
    expect(selectionMode("nonsense").id).toBe("auto");
    expect(selectionMode(undefined).id).toBe("auto");
  });

  it("says how many picks each mode takes and what it does with them", () => {
    expect(selectionMode("auto").picks).toMatchObject({ max: 0, use: "none" });
    expect(selectionMode("hybrid").picks).toMatchObject({ max: 0, use: "none" });
    expect(selectionMode("manual").picks).toMatchObject({ min: 1, max: 1, use: "pin" });
    expect(selectionMode("multi").picks.min).toBe(2);
    expect(selectionMode("multi").picks.max).toBeNull();
    expect(selectionMode("local-only").picks.use).toBe("restrict");
    expect(selectionMode("cloud-only").picks.use).toBe("restrict");
  });

  it("reads only store keys the registry really owns", () => {
    const registry = readFileSync(
      path.resolve(import.meta.dirname, "../../src/lib/friday/model-registry.ts"),
      "utf8",
    );
    for (const mode of SELECTION_MODES) {
      for (const key of mode.readBy.storeKeys) {
        const suffix = key.replace("friday.models.", "");
        expect(registry, key).toContain(suffix);
      }
    }
  });
});

describe("picksForMode", () => {
  it("Auto and Hybrid keep none, Manual keeps one, the others keep all", () => {
    const picks = ["a", "b", "b", "c"];
    expect(picksForMode("auto", picks)).toEqual([]);
    expect(picksForMode("hybrid", picks)).toEqual([]);
    expect(picksForMode("manual", picks)).toEqual(["a"]);
    expect(picksForMode("multi", picks)).toEqual(["a", "b", "c"]);
    expect(picksForMode("local-only", picks)).toEqual(["a", "b", "c"]);
    expect(picksForMode("cloud-only", picks)).toEqual(["a", "b", "c"]);
  });
});

describe("validate", () => {
  it("Auto, Hybrid, Local only and Cloud only need nothing", () => {
    for (const mode of ["auto", "hybrid", "local-only", "cloud-only"] as const) {
      expect(validateSelection(ctx({ mode })).ok, mode).toBe(true);
    }
  });

  it("Manual needs one ready model and warns about extras", () => {
    expect(validateSelection(ctx({ mode: "manual" })).ok).toBe(false);
    expect(validateSelection(ctx({ mode: "manual", picks: ["gemini:flash"] })).ok).toBe(true);
    const many = validateSelection(ctx({ mode: "manual", picks: ["gemini:flash", "groq:llama"] }));
    expect(many.ok).toBe(true);
    expect(many.warnings.join(" ")).toMatch(/only the first/i);
    expect(validateSelection(ctx({ mode: "manual", picks: ["gone:model"] })).ok).toBe(false);
  });

  it("Multi needs at least two models, one pick only warns", () => {
    expect(validateSelection(ctx({ mode: "multi" })).ok).toBe(false);
    const one = validateSelection(ctx({ mode: "multi", picks: ["gemini:flash"] }));
    expect(one.warnings.join(" ")).toMatch(/Manual/);
    expect(
      validateSelection(ctx({ mode: "multi", picks: ["gemini:flash", "ollama:llama3.1"] })).ok,
    ).toBe(true);
  });
});

describe("resolve: each mode says what the router does", () => {
  it("Automatic puts this PC first, then free cloud, and holds paid and unknown back", () => {
    const r = resolveSelection(ctx({ mode: "auto" }));
    expect(r.order[0]!.id).toMatch(/^ollama:/);
    expect(r.order.map((s) => s.id)).not.toContain("openai:gpt");
    expect(r.order.map((s) => s.id)).not.toContain("mystery:x");
    expect(r.skipped.map((s) => s.id)).toEqual(expect.arrayContaining(["openai:gpt", "mystery:x"]));
    expect(r.fallback).toBe("automatic");
  });

  it("Automatic lets a pick lead and says it is not fully automatic", () => {
    const c = ctx({ mode: "auto", picks: ["gemini:flash"] });
    expect(orderIds(c)[0]).toBe("gemini:flash");
    expect(validateSelection(c).warnings.join(" ")).toMatch(/not fully automatic/i);
  });

  it("Manual pins one model first and never reorders it", () => {
    const r = resolveSelection(ctx({ mode: "manual", picks: ["gemini:flash"] }));
    expect(r.order[0]!.id).toBe("gemini:flash");
    expect(r.order[0]!.role).toBe("answers");
    expect(r.headline).toMatch(/Gemini Flash/);
  });

  it("Manual fail-closed names nothing behind the pin", () => {
    const r = resolveSelection(
      ctx({ mode: "manual", picks: ["gemini:flash"], manualFallback: "fail-closed" }),
    );
    expect(r.order.map((s) => s.id)).toEqual(["gemini:flash"]);
    expect(r.fallback).toBe("none");
  });

  it("Manual local-fallback adds this PC only, fallback-allowed may add cloud", () => {
    const local = resolveSelection(
      ctx({ mode: "manual", picks: ["gemini:flash"], manualFallback: "local-fallback" }),
    );
    expect(local.order.slice(1).every((s) => s.place === "This PC")).toBe(true);
    expect(local.order.length).toBeGreaterThan(1);
    expect(local.fallback).toBe("this-pc");
    const wide = resolveSelection(
      ctx({ mode: "manual", picks: ["ollama:llama3.1"], manualFallback: "fallback-allowed" }),
    );
    expect(wide.order.some((s) => s.place === "Cloud")).toBe(true);
    expect(wide.order.map((s) => s.id)).not.toContain("openai:gpt");
    expect(wide.fallback).toBe("any-allowed");
  });

  it("a paid pin waits for paid access and the text says so, not that nothing is pinned", () => {
    const closed = resolveSelection(ctx({ mode: "manual", picks: ["openai:gpt"] }));
    expect(closed.headline).toMatch(/cannot answer/i);
    expect(closed.headline).not.toMatch(/no model is pinned/i);
    expect(closed.skipped.find((s) => s.id === "openai:gpt")?.reason).toMatch(/paid access/);
    const open = resolveSelection(ctx({ mode: "manual", picks: ["openai:gpt"], paidOpen: true }));
    expect(open.order[0]!.id).toBe("openai:gpt");
  });

  it("Hybrid leads with this PC and keeps cloud as the step in", () => {
    const r = resolveSelection(ctx({ mode: "hybrid" }));
    expect(r.order[0]!.place).toBe("This PC");
    expect(r.shape).toBe("cascade-up");
    expect(r.cloudMayAnswer).toBe(true);
    expect(r.headline).toMatch(/cloud only if/i);
  });

  it("Local only never lists a cloud model and ignores cloud picks", () => {
    const c = ctx({ mode: "local-only", picks: ["gemini:flash", "ollama:phi4-mini"] });
    const r = resolveSelection(c);
    expect(r.order.every((s) => s.place === "This PC")).toBe(true);
    expect(r.order[0]!.id).toBe("ollama:phi4-mini");
    expect(r.cloudMayAnswer).toBe(false);
    expect(validateSelection(c).warnings.join(" ")).toMatch(/not on this PC/);
  });

  it("Cloud only never lists a local model, and offline it says nothing can answer", () => {
    const r = resolveSelection(ctx({ mode: "cloud-only" }));
    expect(r.order.every((s) => s.place === "Cloud")).toBe(true);
    const off = resolveSelection(ctx({ mode: "cloud-only", offline: true }));
    expect(off.ok).toBe(false);
    expect(off.order).toEqual([]);
    expect(off.problems.join(" ")).toMatch(/offline/i);
  });

  it("Multi runs the picked models together under its strategy", () => {
    const picks = ["gemini:flash", "ollama:llama3.1"];
    const r = resolveSelection(ctx({ mode: "multi", picks, strategy: "parallel" }));
    expect(r.order.map((s) => s.id).sort()).toEqual([...picks].sort());
    expect(r.fansOut).toBe(true);
    expect(r.headline).toMatch(/Parallel/);
    const race = resolveSelection(ctx({ mode: "multi", picks, strategy: "race" }));
    expect(race.shape).toBe("race");
    const fallback = resolveSelection(ctx({ mode: "multi", picks, strategy: "fallback" }));
    expect(fallback.fansOut).toBe(false);
  });

  it("Multi with one ready pick answers alone and never invents a second model", () => {
    const r = resolveSelection(ctx({ mode: "multi", picks: ["gemini:flash"], strategy: "race" }));
    expect(r.order.map((s) => s.id)).toEqual(["gemini:flash"]);
    expect(r.shape).toBe("fallback");
  });

  it("Multi with no ready pick reports a problem and an empty order", () => {
    const r = resolveSelection(ctx({ mode: "multi" }));
    expect(r.ok).toBe(false);
    expect(r.order).toEqual([]);
    expect(r.problems.length).toBeGreaterThan(0);
  });

  it("a cooling model is skipped with its reason", () => {
    const models = MODELS.map((m) => (m.id === "gemini:flash" ? { ...m, coolingDown: true } : m));
    const r = resolveSelection(ctx({ mode: "cloud-only", models }));
    expect(r.order.map((s) => s.id)).not.toContain("gemini:flash");
    expect(r.skipped.find((s) => s.id === "gemini:flash")).toBeTruthy();
  });

  it("every mode ends with the privacy and billing rule, whatever the pool holds", () => {
    for (const mode of ROUTE_MODES) {
      for (const picks of [[], ["gemini:flash", "ollama:llama3.1"], ["openai:gpt"]]) {
        for (const surface of ["chat", "voice"] as const) {
          const r = resolveSelection(ctx({ mode, picks, surface, paidOpen: false }));
          expect(r.lines[r.lines.length - 1], `${mode}/${surface}`).toMatch(FIREWALL);
          expect(
            r.order.map((s) => s.id),
            `${mode} paid`,
          ).not.toContain("openai:gpt");
          expect(
            r.order.map((s) => s.id),
            `${mode} unknown`,
          ).not.toContain("mystery:x");
        }
      }
    }
  });

  it("an empty pool resolves without throwing", () => {
    for (const mode of ROUTE_MODES) {
      const r = resolveSelection(ctx({ mode, models: [] }));
      expect(r.ok).toBe(false);
      expect(r.order).toEqual([]);
    }
  });
});

describe("the voice surface shares the modes", () => {
  it("a spoken turn hedges where a typed turn would run several models", () => {
    const picks = ["gemini:flash", "ollama:llama3.1"];
    const typed = resolveSelection(ctx({ mode: "multi", picks, strategy: "parallel" }));
    const spoken = resolveSelection(
      ctx({ mode: "multi", picks, strategy: "parallel", surface: "voice" }),
    );
    expect(spoken.surface).toBe("voice");
    expect(typed.shape).toBe("ensemble");
    expect(spoken.shape).toBe("hedge");
    expect(spoken.lines.join(" ")).toMatch(/spoken turn/i);
  });

  it("a spoken turn leads with the lead list (the Fast job) when one is given", () => {
    const c = ctx({ mode: "auto", lead: ["ollama:phi4-mini"], surface: "voice" });
    expect(orderIds(c)[0]).toBe("ollama:phi4-mini");
  });
});

describe("strategies", () => {
  it("has a capability row for every route strategy the router accepts", () => {
    expect(Object.keys(STRATEGY_CAPABILITIES).sort()).toEqual([...ROUTE_STRATEGIES].sort());
    for (const id of ROUTE_STRATEGIES) {
      const cap = strategyCapability(id);
      expect(cap.id).toBe(id);
      expect(cap.label.length).toBeGreaterThan(0);
      expect(cap.minModels).toBeGreaterThanOrEqual(1);
    }
    expect(strategyCapability("nonsense").id).toBe("auto");
  });

  it("every strategy shape is a shape the router's execution plan really builds", () => {
    const known = new Set([
      "single",
      "fallback",
      "cascade-up",
      "cascade-down",
      "hedge",
      "race",
      "ensemble",
    ]);
    for (const cap of Object.values(STRATEGY_CAPABILITIES)) {
      if (cap.shape) expect(known.has(cap.shape), cap.id).toBe(true);
    }
    for (const id of ROLE_STRATEGIES) {
      expect(STRATEGY_CAPABILITIES[id].shape).toBe("ensemble");
      expect(STRATEGY_CAPABILITIES[id].wiredNote).toMatch(/spoken turn/i);
    }
  });

  it("the role strategies are the ones the router assigns separate roles to", () => {
    for (const id of ROUTE_STRATEGIES) {
      const steps = router.assignSteps(
        [
          { id: "a", label: "a" },
          { id: "b", label: "b" },
        ],
        id,
      );
      const roles = new Set(steps.map((s: { role: string }) => s.role));
      if (ROLE_STRATEGIES.has(id)) expect(roles.size, id).toBeGreaterThan(1);
    }
  });

  it("each older Local answer choice maps to a real strategy, except majority", () => {
    expect(strategyForLocalAnswer("show-all")).toBe("parallel");
    expect(strategyForLocalAnswer("first-good")).toBe("race");
    expect(strategyForLocalAnswer("judged")).toBe("candidate-judge");
    expect(strategyForLocalAnswer("majority")).toBeNull();
    expect(LOCAL_ANSWER_CAPABILITIES.majority.wired).toBe(false);
    for (const key of ["show-all", "first-good", "judged"] as const) {
      expect(LOCAL_ANSWER_CAPABILITIES[key].wired).toBe(true);
      expect(localAnswerForStrategy(strategyForLocalAnswer(key)!)).toBe(key);
    }
  });

  it("Multi shows a strategy as not wired only when nothing runs it", () => {
    const wired = Object.values(STRATEGY_CAPABILITIES).filter((c) => !c.wired);
    expect(wired).toEqual([]);
  });
});

describe("multi roles run through the collaboration path", () => {
  it("asks for role steps only for Multi, a role strategy, two or more picks, a typed turn", () => {
    const base = { routeMode: "multi", strategy: "primary-critic", picks: ["a", "b"] };
    expect(multiRolesRequested(base)).toEqual({ requested: true, count: 2 });
    expect(multiRolesRequested({ ...base, picks: ["a", "b", "c", "d"] }).count).toBe(3);
    expect(multiRolesRequested({ ...base, picks: ["a"] }).requested).toBe(false);
    expect(multiRolesRequested({ ...base, strategy: "parallel" }).requested).toBe(false);
    expect(multiRolesRequested({ ...base, routeMode: "manual" }).requested).toBe(false);
    expect(multiRolesRequested({ ...base, surface: "voice" }).requested).toBe(false);
  });

  it("a forced request warrants collaboration with the owner as initiator, without overriding the off switch", () => {
    const forced = { count: 2, reason: "Multi with a role strategy" };
    const on = considerCollaboration("summarise this long report for me", { forced });
    expect(on.warranted).toBe(true);
    expect(on.initiator).toBe("owner");
    expect(on.count).toBe(2);
    const off = considerCollaboration("summarise this long report for me", {
      forced,
      enabled: false,
    });
    expect(off.warranted).toBe(false);
  });
});
