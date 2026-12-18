/**
 * Manual pin policy and the hybrid lane.
 *
 * Manual keeps the owner's pin first. What may back the pin up is a named
 * policy, never an accident: fail-closed (nothing else), local-fallback (this
 * PC's models after the pin) or fallback-allowed (anything the firewalls let
 * through). Both firewalls run after the mode, so a paid or unknown pick and a
 * private turn behave the same under every policy. Hybrid is local first.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";
import {
  DEFAULT_MANUAL_FALLBACK as RENDERER_DEFAULT,
  MANUAL_FALLBACKS as RENDERER_POLICIES,
  normaliseManualFallback as rendererNormalise,
} from "../../src/lib/friday/model-routing-contract";

const require_ = createRequire(import.meta.url);
pinKnowledgeClock();
const router = require_("../../electron/model-router.cjs");
const access = require_("../../electron/model-access.cjs");

const model = (id: string, kind: "local" | "cloud", provider: string) => {
  const base = {
    id,
    label: id,
    provider,
    role: "brain",
    contextK: 32,
    meta: { providerId: provider, kind, modelName: id.split(":")[1] || id },
  };
  return kind === "cloud" && (provider === "gemini" || provider === "groq")
    ? access.stampVerified(base)
    : base;
};

const POOL = [
  model("ollama:llama3.1", "local", "ollama"),
  model("ollama:phi4-mini", "local", "ollama"),
  model("gemini:gemini-2.0-flash", "cloud", "gemini"),
  model("groq:llama-3.3-70b", "cloud", "groq"),
  model("openai:gpt-4o", "cloud", "openai"),
];

const ids = (list: Array<{ id: string }>) => list.map((m) => m.id);
const pick = (preferred: string[], manualFallback?: string, extra: object = {}) =>
  ids(
    router.selectEligible(POOL, {
      mode: "manual",
      preferred,
      limit: 8,
      ...(manualFallback ? { manualFallback } : {}),
      ...extra,
    }),
  );

describe("manual fallback policy vocabulary", () => {
  it("the router and the renderer agree on the policies and the default", () => {
    expect([...router.MANUAL_FALLBACKS]).toEqual([...RENDERER_POLICIES]);
    expect(router.DEFAULT_MANUAL_FALLBACK).toBe(RENDERER_DEFAULT);
    expect(RENDERER_DEFAULT).toBe("local-fallback");
  });

  it("an unknown value falls back to the given default on both sides", () => {
    expect(router.normaliseManualFallback("nonsense")).toBe("local-fallback");
    expect(router.normaliseManualFallback(undefined, "fail-closed")).toBe("fail-closed");
    expect(rendererNormalise("nonsense")).toBe("local-fallback");
    expect(rendererNormalise("fallback-allowed")).toBe("fallback-allowed");
  });
});

describe("manual pin under each policy", () => {
  it("a router call that names no policy keeps the strict pool of picks", () => {
    const out = pick(["ollama:llama3.1", "groq:llama-3.3-70b"]);
    expect(out).toEqual(["ollama:llama3.1", "groq:llama-3.3-70b"]);
    expect(out).toEqual(pick(["ollama:llama3.1", "groq:llama-3.3-70b"], "fail-closed"));
  });

  it("fail-closed adds no local model behind a cloud pin", () => {
    const out = pick(["groq:llama-3.3-70b", "gemini:gemini-2.0-flash"], "fail-closed");
    expect(out).toEqual(["groq:llama-3.3-70b", "gemini:gemini-2.0-flash"]);
    expect(out.some((id) => id.startsWith("ollama:"))).toBe(false);
  });

  it("local-fallback keeps the pin first and adds only this PC's models after it", () => {
    const out = pick(["groq:llama-3.3-70b", "gemini:gemini-2.0-flash"], "local-fallback");
    expect(out[0]).toBe("groq:llama-3.3-70b");
    expect(out).toContain("ollama:llama3.1");
    expect(out).toContain("ollama:phi4-mini");
    expect(out).not.toContain("openai:gpt-4o");
  });

  it("fallback-allowed may add other cloud models, but never a paid one on free-only", () => {
    const out = pick(["openai:gpt-4o"], "fallback-allowed", { policy: "free-only" });
    expect(out).not.toContain("openai:gpt-4o");
    expect(out).toEqual(
      expect.arrayContaining(["ollama:llama3.1", "groq:llama-3.3-70b", "gemini:gemini-2.0-flash"]),
    );
  });

  it("the billing firewall still refuses a paid pin under every policy", () => {
    for (const policy of ["fail-closed", "local-fallback", "fallback-allowed"]) {
      expect(pick(["openai:gpt-4o"], policy, { policy: "free-only" })).not.toContain(
        "openai:gpt-4o",
      );
      expect(pick(["openai:gpt-4o"], policy, { policy: "allow-paid" })[0]).toBe("openai:gpt-4o");
    }
  });

  it("the policy only widens a manual pin, never auto or multi", () => {
    for (const mode of ["auto", "multi"]) {
      const withPolicy = ids(
        router.selectEligible(POOL, {
          mode,
          preferred: ["groq:llama-3.3-70b"],
          limit: 8,
          manualFallback: "fallback-allowed",
        }),
      );
      const without = ids(
        router.selectEligible(POOL, { mode, preferred: ["groq:llama-3.3-70b"], limit: 8 }),
      );
      expect(withPolicy).toEqual(without);
    }
  });

  it("a private turn keeps every cloud model out under every policy", () => {
    for (const manualFallback of router.MANUAL_FALLBACKS) {
      const routed = router.routeRequest(POOL, {
        mode: "manual",
        preferred: ["groq:llama-3.3-70b"],
        manualFallback,
        requirements: { privacy: "private" },
        policy: "allow-paid",
      });
      expect(ids(routed.models).every((id: string) => id.startsWith("ollama:"))).toBe(true);
    }
  });

  it("the plan says which policy is in force", () => {
    const plan = router.planRoute(POOL, {
      mode: "manual",
      preferred: ["groq:llama-3.3-70b"],
      manualFallback: "local-fallback",
    });
    expect(plan.constraints.manualFallback).toBe("local-fallback");
    const auto = router.planRoute(POOL, { mode: "auto", manualFallback: "local-fallback" });
    expect(auto.constraints.manualFallback).toBeNull();
  });
});

describe("hybrid is local first", () => {
  it("answers on this PC first even when a free cloud model is connected", () => {
    const routed = router.routeRequest(POOL, { mode: "hybrid", policy: "free-preferred" });
    expect(routed.lane).toBe("hybrid");
    expect(ids(routed.models)[0]).toMatch(/^ollama:/);
    expect(routed.reason).toMatch(/local first/i);
  });

  it("a cloud pick leads inside hybrid without turning the mode into cloud-only", () => {
    const routed = router.routeRequest([POOL[2], POOL[3], POOL[0]], {
      mode: "hybrid",
      policy: "free-preferred",
      preferred: ["groq:llama-3.3-70b"],
    });
    expect(ids(routed.models)).toContain("ollama:llama3.1");
    expect(routed.lane).toBe("hybrid");
  });
});
