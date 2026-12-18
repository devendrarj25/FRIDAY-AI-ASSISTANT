/**
 * What the Models page Cloud tab shows and says, as pure logic (src/lib/friday/models-cloud.ts): the key cards (Connected
 * and Verified are two facts), the proven-free board, the allowlist summary and the words for a model that waits for paid
 * access, and the runners behind "Refresh free list" and "Test my free models". Nothing here touches a store or a network.
 */
import { describe, expect, it, vi } from "vitest";
import { providerById, providers } from "../../src/lib/friday/model-catalog";
import type { RegistryModel } from "../../src/lib/friday/model-registry";
import {
  FREE_TEST_MAX,
  allowSummary,
  buildProviderCard,
  connectFormFor,
  connectedCards,
  freeBoard,
  freeTestRefusal,
  freeTestTargets,
  isOwnerDeclared,
  keyStatusWords,
  moreProvidersLine,
  pricingAgeLine,
  refreshCatalogue,
  rowUsable,
  runFreeTest,
  testSummary,
  waitingReason,
  waitsForBilling,
} from "../../src/lib/friday/models-cloud";

const row = (id: string, over: Record<string, unknown> = {}): RegistryModel =>
  ({
    id,
    label: id,
    provider: id.split(":")[0],
    providerId: id.split(":")[0],
    providerName: id.split(":")[0],
    modelName: id.split(":")[1],
    choiceLabel: id.split(":")[1],
    type: "cloud",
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
    visibility: "show",
    ...over,
  }) as unknown as RegistryModel;

const FREE = row("gemini:flash");
const PAID = row("openai:gpt", { access: "paid", visibility: "hide", reason: "paid-off" });
const UNKNOWN = row("mystery:x", { access: "unknown", visibility: "hide", reason: "cost-unknown" });
const LOCAL = row("ollama:llama", { type: "local" });
const MODELS = [FREE, PAID, UNKNOWN, LOCAL];

const provider = (id: string) => providerById.get(id as never)!;
const ps = (over: Record<string, unknown> = {}) =>
  ({
    apiKey: "stored",
    online: true,
    checking: false,
    models: 3,
    latencyMs: 120,
    error: null,
    ...over,
  }) as never;

describe("key cards", () => {
  it("keeps Connected and Verified as two separate facts", () => {
    const connectedOnly = buildProviderCard(provider("gemini"), ps(), MODELS);
    expect(connectedOnly).toMatchObject({ state: "connected", connected: true, verified: false });
    const verified = buildProviderCard(provider("gemini"), ps(), [
      row("gemini:flash", { accessRecord: { verification: "VERIFIED", evidence: {} } }),
    ]);
    expect(verified).toMatchObject({ connected: true, verified: true });
  });

  it("is never Verified when the key was not accepted, whatever the rows say", () => {
    const card = buildProviderCard(provider("gemini"), ps({ online: false, error: "bad key" }), [
      row("gemini:flash", { accessRecord: { verification: "VERIFIED", evidence: {} } }),
    ]);
    expect(card).toMatchObject({
      state: "not-accepted",
      connected: false,
      verified: false,
      error: "bad key",
    });
    expect(card.line).toContain("Did not connect: bad key");
  });

  it("counts what was found, what can answer now and what waits for paid access", () => {
    const card = buildProviderCard(provider("openai"), ps({ models: 0 }), [
      PAID,
      row("openai:mini", { access: "paid", visibility: "hide", reason: "paid-off" }),
    ]);
    expect(card).toMatchObject({ found: 2, usable: 0, waiting: 2 });
    expect(card.line).toContain("paid access");
  });

  it("says checking while a probe runs and has no card for a provider without a key", () => {
    expect(buildProviderCard(provider("gemini"), ps({ checking: true }), []).state).toBe(
      "checking",
    );
    const cloud = providers.filter((p) => p.kind === "cloud");
    const cards = connectedCards(cloud, { gemini: ps() } as never, MODELS);
    expect(cards.map((c) => c.id)).toEqual(["gemini"]);
    expect(moreProvidersLine(cloud.length, cards.length)).toBe(
      `+ ${cloud.length - 1} more providers`,
    );
    expect(moreProvidersLine(2, 2)).toBe("");
  });

  it("describes the key without ever showing it", () => {
    const card = buildProviderCard(provider("gemini"), ps(), MODELS);
    expect(keyStatusWords(card)).toBe("Stored on this PC. It is never shown.");
    expect(JSON.stringify(card)).not.toContain("sk-");
  });
});

describe("rows and the billing words", () => {
  it("reads usable and waiting from the router's own verdict", () => {
    expect(rowUsable(FREE)).toBe(true);
    expect(rowUsable(PAID)).toBe(false);
    expect(waitsForBilling(PAID)).toBe(true);
    expect(waitsForBilling(UNKNOWN)).toBe(true);
    expect(waitsForBilling(FREE)).toBe(false);
  });

  it("says why an allowed paid model waits and what to do", () => {
    const closed = { paidOpen: false, killSwitch: false, listPaidConfirmed: false };
    expect(waitingReason(PAID, closed)).toContain("Paid access is off");
    expect(waitingReason(UNKNOWN, closed)).toContain("No price proof");
    expect(waitingReason(PAID, { ...closed, killSwitch: true })).toContain("kill switch");
    expect(waitingReason(PAID, { ...closed, paidOpen: true })).toContain("Confirm paid");
    expect(waitingReason(PAID, { ...closed, paidOpen: true, listPaidConfirmed: true })).toBe("");
    expect(waitingReason(FREE, closed)).toBe("");
    expect(waitingReason(LOCAL, closed)).toBe("");
  });

  it("recognises a model the owner declared free", () => {
    const declared = row("groq:x", { accessRecord: { evidence: { source: "owner_declared" } } });
    expect(isOwnerDeclared(declared)).toBe(true);
    expect(isOwnerDeclared(FREE)).toBe(false);
  });
});

describe("the free board", () => {
  it("lists only proven-free cloud rows, grouped, and says why a connected provider has none", () => {
    const board = freeBoard(MODELS, ["gemini", "openai", "mystery"]);
    expect(board.groups.map((g) => g.providerId)).toEqual(["gemini"]);
    expect(board.total).toBe(1);
    expect(board.without.map((w) => w.providerId)).toEqual(["openai", "mystery"]);
    expect(board.without.find((w) => w.providerId === "mystery")).toMatchObject({
      found: 1,
      unknown: 1,
    });
  });

  it("never lists a paid, unknown or local model as free", () => {
    const board = freeBoard(MODELS, []);
    const ids = board.groups.flatMap((g) => g.rows.map((r) => r.id));
    expect(ids).toEqual(["gemini:flash"]);
  });

  it("reports how old the oldest cached proof is", () => {
    const old = row("gemini:pro", {
      accessRecord: { evidence: { cached: true, cachedAgeMs: 3 * 86_400_000 } },
    });
    const board = freeBoard([FREE, old], ["gemini"]);
    expect(board.oldestCachedMs).toBe(3 * 86_400_000);
    expect(pricingAgeLine(board.oldestCachedMs)).toContain("cached");
    expect(pricingAgeLine(null)).toBe("");
  });
});

describe("the allowlist summary", () => {
  it("counts allowed, usable and waiting from a saved list", () => {
    const saved = { saved: true, ids: ["gemini:flash", "openai:gpt"], paidEnabled: false };
    const s = allowSummary(MODELS, saved);
    expect(s).toMatchObject({ total: 3, restricted: true, allowed: 2, usable: 1, waiting: 1 });
    expect(s.line).toBe("2 of 3 allowed / 1 usable now / 1 wait for paid access");
  });

  it("says no list is saved when none is", () => {
    const s = allowSummary(MODELS, { saved: false, ids: [], paidEnabled: false });
    expect(s.restricted).toBe(false);
    expect(s.line).toContain("No list saved");
    expect(allowSummary(MODELS, null).allowed).toBe(3);
  });
});

describe("the connect form comes from the registry", () => {
  it("names the key by the provider's auth and says how it is reached", () => {
    const api = connectFormFor(provider("openai"));
    expect(api.needsKey).toBe(true);
    expect(api.keyLabel).toBe("API key");
    expect(api.how).toContain("OpenAI-compatible");
    for (const p of providers.filter((x) => x.kind === "cloud")) {
      const form = connectFormFor(p);
      expect(form.keyLabel).toBe(p.auth === "cloud-iam" ? "Access credentials" : "API key");
      expect(form.how.length).toBeGreaterThan(10);
    }
  });
});

describe("Refresh free list is the real catalogue refresh", () => {
  it("reports the status line and the changes, and what pricing was re-read", async () => {
    const api = {
      catalogueRefresh: vi.fn(async () => ({ knowledge: { applied: ["gemini", "groq"] } })),
      catalogueStatus: vi.fn(async () => ({ summary: "12 models", changes: ["added x"] })),
    };
    const out = await refreshCatalogue(api);
    expect(api.catalogueRefresh).toHaveBeenCalledTimes(1);
    expect(out).toEqual({
      ok: true,
      text: "12 models Pricing re-read for gemini, groq.",
      changes: ["added x"],
    });
  });

  it("keeps the cached copy when privacy skipped the read, and says so", async () => {
    const out = await refreshCatalogue({
      catalogueRefresh: async () => ({ knowledge: { skipped: "privacy" } }),
      catalogueStatus: async () => ({ summary: "ok", changes: [] }),
    });
    expect(out.text).toContain("kept as cached (privacy)");
  });

  it("says plainly when there is no desktop app or the refresh fails", async () => {
    expect((await refreshCatalogue(null)).ok).toBe(false);
    const failed = await refreshCatalogue({
      catalogueRefresh: async () => {
        throw new Error("offline");
      },
    });
    expect(failed).toMatchObject({ ok: false, text: "Refresh failed: offline" });
  });
});

describe("Test my free models never spends and never skips privacy", () => {
  it("targets only proven-free cloud models that can answer now", () => {
    expect(freeTestTargets(MODELS).map((m) => m.id)).toEqual(["gemini:flash"]);
  });

  it("leaves out a model that is free only because the owner said so", () => {
    const declared = row("groq:x", {
      access: "free",
      visibility: "show",
      accessRecord: { evidence: { source: "owner_declared" } },
    });
    expect(freeTestTargets([...MODELS, declared]).map((m) => m.id)).toEqual(["gemini:flash"]);
  });

  it("refuses first on the Private target and on Local only, before it looks at targets", () => {
    const base = { desktop: true, qualityTarget: "balanced", routeMode: "auto", targets: 2 };
    expect(freeTestRefusal(base)).toBe("");
    expect(freeTestRefusal({ ...base, qualityTarget: "private" })).toContain(
      "Private quality target",
    );
    expect(freeTestRefusal({ ...base, routeMode: "local-only" })).toContain("Local only");
    expect(freeTestRefusal({ ...base, targets: 0 })).toContain("nothing to test");
    expect(freeTestRefusal({ ...base, desktop: false })).toContain("desktop app");
  });

  it("probes each target once with a chat probe, sequentially, and reports each result", async () => {
    const calls: unknown[][] = [];
    const api = {
      testModelProvider: vi.fn(async (...args: unknown[]) => {
        calls.push(args);
        return calls.length === 1
          ? { ok: true, category: "ok", detail: "", latencyMs: 90 }
          : { ok: false, category: "rate_limited", detail: "slow down", latencyMs: null };
      }),
    };
    const steps: number[] = [];
    const run = await runFreeTest([FREE, row("gemini:pro")], api as never, {
      onStep: (d) => steps.push(d),
    });
    expect(calls).toEqual([
      ["gemini", null, { chat: true, modelId: "flash" }],
      ["gemini", null, { chat: true, modelId: "pro" }],
    ]);
    expect(run.results.map((r) => r.ok)).toEqual([true, false]);
    expect(run.results[1]!.line).toContain("rate_limited");
    expect(steps).toEqual([0, 1, 2]);
    expect(testSummary(run)).toBe("1 of 2 free models answered.");
  });

  it("limits a run, can be stopped, and reports a failing call as a result", async () => {
    const many = Array.from({ length: FREE_TEST_MAX + 3 }, (_, i) => row(`gemini:m${i}`));
    const api = {
      testModelProvider: vi.fn(async () => ({
        ok: true,
        category: "ok",
        detail: "",
        latencyMs: 1,
      })),
    };
    const run = await runFreeTest(many, api as never);
    expect(api.testModelProvider).toHaveBeenCalledTimes(FREE_TEST_MAX);
    expect(run.skipped).toBe(3);
    expect(testSummary(run)).toContain("3 more were not tested");

    let n = 0;
    const stopped = await runFreeTest(many, api as never, { shouldStop: () => n++ >= 1 });
    expect(stopped.stopped).toBe(true);
    expect(testSummary(stopped)).toContain("Stopped");

    const failing = await runFreeTest([FREE], {
      testModelProvider: async () => {
        throw new Error("boom");
      },
    } as never);
    expect(failing.results[0]).toMatchObject({ ok: false, line: "Did not answer: boom" });
  });
});
