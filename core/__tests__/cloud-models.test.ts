/**
 * Cloud model choices by evidence (config/cloud-models.json, electron/cloud-models.cjs): what follows a model a vendor
 * shut down, and which free cloud model answers an ordinary, a spoken and a hard turn. No network and no real clock.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  apiIdFor,
  modelById,
  modelCatalog,
  routeRefs,
  specById,
} from "../../src/lib/friday/model-catalog";
import { replacedCatalogId } from "../../src/lib/friday/cloud-models";

const require_ = createRequire(import.meta.url);
const cloud = require_("../../electron/cloud-models.cjs");
const router = require_("../../electron/model-router.cjs");
const access = require_("../../electron/model-access.cjs");
const caps = require_("../../electron/model-capabilities.cjs");
const table = require_("../../config/cloud-models.json");

// Noon in Los Angeles on the day the price pages of the checkout were read.
const NOW = Date.parse("2026-12-26T20:00:00Z");

const row = (providerId: string, name: string, extra: Record<string, unknown> = {}) => ({
  id: `${providerId}:${name}`,
  type: "cloud",
  providerId,
  providerModelId: name,
  contextK: 1000,
  accessRecord: access.classifyModel({ providerId, modelId: name }, NOW),
  capabilities: caps.resolveCapabilities({ id: name, contextK: 1000, meta: { modelName: name } }),
  meta: { providerId, kind: "cloud", modelName: name },
  ...extra,
});
const GEMINI = [
  "gemini-2.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-4-hydrogen",
  "gemini-helium",
  "gemini-live-1",
  "gemini-decision-2",
  "gemma-4-31b-it",
].map((name) => row("gemini", name));

const plan = (options: Record<string, unknown>, models: unknown[] = GEMINI) =>
  router.planRoute(models, { mode: "auto", policy: "free-only", limit: 4, now: NOW, ...options })
    .candidates as string[];

describe("the automatic free cloud model", () => {
  it("an ordinary and a spoken turn take the quick one with the large daily limit", () => {
    expect(plan({ task: "chat", surface: "chat" })[0]).toBe("gemini:gemini-3.5-flash-lite");
    expect(plan({ task: "fast", surface: "voice" })[0]).toBe("gemini:gemini-3.5-flash-lite");
    expect(plan({ task: "reasoning", surface: "voice" })[0]).toBe("gemini:gemini-3.5-flash-lite");
  });

  it("a hard, coding or picture turn takes the strongest one, the next ones behind it", () => {
    for (const task of ["reasoning", "coding", "vision"])
      expect(plan({ task, surface: "chat" }).slice(0, 3), task).toEqual([
        "gemini:gemini-helium",
        "gemini:gemini-4-hydrogen",
        "gemini:gemini-3.8-flash",
      ]);
  });

  it("a free model of another provider that nobody measured never goes first by its name", () => {
    const others = [row("cloudflare", "@cf/ibm-granite/granite-4.0-h-micro"), ...GEMINI];
    expect(others[0]!.accessRecord.billingMode).toBe("FREE_QUOTA");
    expect(plan({ task: "chat", surface: "chat" }, others)[0]).toBe("gemini:gemini-3.5-flash-lite");
    expect(plan({ task: "coding", surface: "chat" }, others)[0]).toBe("gemini:gemini-helium");
  });

  it("never sends a chat turn to a live-talk or a decision model", () => {
    const all = plan({ task: "chat", surface: "chat", limit: 20 });
    expect(all).not.toContain("gemini:gemini-live-1");
    expect(all).not.toContain("gemini:gemini-decision-2");
  });

  it("a model whose day is used up waits behind the others until the daily reset", () => {
    const health = new router.ProviderHealthManager();
    health.noteFailure(
      "gemini:gemini-helium",
      { status: 429, message: "Quota exceeded: GenerateRequestsPerDayPerProjectPerModel-FreeTier" },
      NOW - 3 * 60 * 60 * 1000,
    );
    const now = plan({ task: "coding", surface: "chat", health });
    expect(now[0]).toBe("gemini:gemini-4-hydrogen");
    // Midnight in Los Angeles is 08:00 UTC in winter: the new day has its own requests.
    const tomorrow = plan({
      task: "coding",
      surface: "chat",
      health,
      now: Date.parse("2026-12-27T08:01:00Z"),
    });
    expect(tomorrow[0]).toBe("gemini:gemini-helium");
  });

  it("keeps the few requests of a day for answers: no test request goes to those models", () => {
    const probes = router
      .selectVerificationCandidates(GEMINI, { policy: "free-preferred", now: NOW })
      .map((model: { id: string }) => model.id);
    expect(probes).toContain("gemini:gemini-3.5-flash-lite");
    expect(probes).not.toContain("gemini:gemini-helium");
    expect(probes).not.toContain("gemini:gemini-4-hydrogen");
  });

  it("only trades places among free cloud models: a local and a paid row stay where they were", () => {
    const local = { id: "ollama:x", type: "local", access: "free" };
    const paid = { id: "openai:gpt", type: "cloud", access: "paid", providerId: "openai" };
    const free = (name: string) => ({ ...row("gemini", name), access: "free" });
    const out = cloud.orderFreeCloud(
      [local, free("gemini-helium"), paid, free("gemini-3.5-flash-lite")],
      { task: "chat", now: NOW },
    );
    expect(out.map((model: { id: string }) => model.id)).toEqual([
      "ollama:x",
      "gemini:gemini-3.5-flash-lite",
      "openai:gpt",
      "gemini:gemini-helium",
    ]);
  });

  it("knows how each Gemini model turns its thinking down, and leaves the older ones alone", () => {
    const of = (name: string) => caps.resolveReasoning({ id: name, meta: { modelName: name } });
    expect(of("gemini-3.5-flash-lite")).toMatchObject({ off: "minimal", effort: "none" });
    expect(of("gemini-helium")).toMatchObject({ control: "effort", off: "minimal" });
    // These answer `minimal` with an error 400.
    expect(of("gemini-4-hydrogen")).toMatchObject({ control: "effort", off: "low" });
    expect(of("gemini-3.8-flash")).toMatchObject({ off: "low" });
    expect(of("gemini-2.5-flash-lite").control).toBe("none");
  });
});

describe("a model the vendor shut down", () => {
  const groq = row("groq", "openai/gpt-oss-120b");

  it("a stored pick means its successor at the same provider", () => {
    expect(cloud.livePick([groq], "groq:llama-3.3-70b-versatile")).toBe(groq.id);
    expect(cloud.livePick([groq], "llama-3.3-70b-versatile")).toBe(groq.id);
    const claude = row("anthropic", "claude-sonnet-5-6");
    expect(cloud.livePick([claude], "anthropic:claude-sonnet-4-20250514")).toBe(claude.id);
    expect(cloud.livePick([claude], "claude-sonnet-4")).toBe(claude.id);
  });

  it("the provider's live list wins while it still names the old one", () => {
    const old = row("openai", "gpt-4o");
    const next = row("openai", "gpt-6-luna");
    expect(cloud.livePick([old, next], "openai:gpt-4o")).toBe("openai:gpt-4o");
    expect(cloud.livePick([next], "openai:gpt-4o")).toBe(next.id);
  });

  it("never moves a pick to another provider, and leaves an unknown one as it is", () => {
    expect(cloud.livePick([groq], "cerebras:llama-3.3-70b")).toBe("cerebras:llama-3.3-70b");
    expect(cloud.livePick([groq], "openai:gpt-5")).toBe("openai:gpt-5");
    expect(cloud.livePick([groq], "ollama:qwen3.5:4b")).toBe("ollama:qwen3.5:4b");
  });

  it("a manual pick of a dead model is answered by its successor", () => {
    const helium = row("gemini", "gemini-3.8-flash");
    const out = router.planRoute([helium, ...GEMINI.slice(0, 3)], {
      mode: "manual",
      preferred: ["gemini:gemini-2.5-pro"],
      policy: "free-only",
      now: NOW,
    });
    expect(out.candidates).toEqual(["gemini:gemini-3.8-flash"]);
  });
});

describe("the catalogue names only models that answer", () => {
  it("no hosted row carries an id its vendor shut down", () => {
    for (const spec of modelCatalog.filter((model) => model.kind === "cloud"))
      expect(cloud.successorOf(spec.provider, apiIdFor(spec)), spec.id).toBeNull();
  });

  it("an old catalogue id opens the row that follows it", () => {
    for (const next of Object.values(table.handles as Record<string, string>))
      expect(modelById.has(next), next).toBe(true);
    expect(specById("claude-opus-4")?.id).toBe("claude-opus-5-6");
    expect(specById("groq-llama-70b")?.id).toBe("groq-gpt-oss-120b");
    expect(specById("gemini-2.5-flash")?.id).toBe("gemini-3.5-flash-lite");
    expect(replacedCatalogId("bge-m3")).toBeNull();
    // The old id goes first: while the provider still lists it, it answers.
    expect(routeRefs(["groq-llama-70b"])).toEqual(["groq-llama-70b", "openai/gpt-oss-120b"]);
  });

  it("every successor is a different id and no chain of dead ones", () => {
    for (const [provider, rows] of Object.entries(
      table.retired as Record<string, Record<string, string>>,
    ))
      for (const [old, next] of Object.entries(rows))
        expect(cloud.successorOf(provider, next), `${provider} ${old}`).toBeNull();
  });
});
