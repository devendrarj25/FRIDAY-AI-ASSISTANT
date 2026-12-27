/**
 * The daily refresh reads the tables of the official pages (cut from the real ones in core/fixtures/pricing-pages.json)
 * and fails closed: a page without its table moves nothing, and a model a page no longer calls free stops being free.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const pages = JSON.parse(readFileSync("core/fixtures/pricing-pages.json", "utf8")) as Record<
  string,
  string
>;
const { parsePricingPage, PARSERS } = require_("../../electron/pricing-pages.cjs");
const access = require_("../../electron/model-access.cjs");
const DAY = 24 * 60 * 60 * 1000;
const now = access.KNOWLEDGE_CHECKED_AT + 2 * DAY;

const mode = (providerId: string, modelId: string, extra = {}) =>
  access.classifyModel({ providerId, modelId, ...extra }, now).billingMode;

/** Serve the fixture that belongs to an address, changed by `edit` when a test wants another table. */
const server =
  (edit: (id: string, text: string) => string = (_id, text) => text) =>
  async (url: string) => {
    const id = Object.entries({
      gemini: "gemini-api",
      "groq-limits": "groq.com/docs/rate-limits",
      groq: "groq.com/docs/models",
      zhipu: "z.ai",
      deepseek: "deepseek",
      anthropic: "claude.com",
      openai: "openai.com",
      mistral: "mistral",
      nvidia: "nvidia",
      perplexity: "perplexity",
      cloudflare: "cloudflare",
    }).find(([, part]) => url.includes(part))?.[0];
    return edit(id ?? "", pages[id ?? ""] ?? "");
  };
const refresh = (fetchPage: (url: string) => Promise<string>) =>
  access.refreshDueKnowledge({ now, online: true, privacy: false, fetchPage });

afterEach(() => access.clearKnowledgeOverlay());

describe("each official page gives its real table", () => {
  it("Gemini: free is Free of charge for input and output, per model id", () => {
    const table = parsePricingPage("gemini", pages["gemini"]);
    expect(table.freeTierPrefixes).toEqual(
      expect.arrayContaining([
        "gemini-helium",
        "gemini-3.5-flash-lite",
        "gemini-live-1",
        "gemini-3.8-live-extended-thinking",
        "gemini-3.1-flash-live-preview",
        "gemini-embedding-2",
        "gemma-4",
      ]),
    );
    expect(table.notFreeIds).toEqual(
      expect.arrayContaining(["gemini-4-carbon", "gemini-3.1-flash-image", "gemini-live-duplex-1"]),
    );
    // The page itself carries the same text escaped inside HTML.
    expect(parsePricingPage("gemini", pages["geminiEscaped"])).toEqual({
      freeTierPrefixes: ["gemini-helium"],
      notFreeIds: ["gemini-4-carbon"],
      priced: {
        "gemini-4-carbon": { input: 4, output: 20, unit: "per_1m_tokens" },
        "gemini-helium": { input: 1.5, output: 7.5, unit: "per_1m_tokens" },
      },
    });
  });

  it("Gemini: the paid price is the dearest one per million, and a price per picture is none", () => {
    const priced = (input: string, output: string) => {
      const page = pages["geminiEscaped"]!;
      const [from, to] = ["$4.00", "$20.00"];
      expect(page).toContain(from);
      return parsePricingPage("gemini", page.replace(from, input).replace(to, output)).priced[
        "gemini-4-carbon"
      ];
    };
    expect(
      priced(
        "$2.00, prompts <= 200k tokens $4.00, prompts > 200k tokens",
        "$12.00 (text) $18.00 or $0.018/min (audio)",
      ),
    ).toEqual({ input: 4, output: 18, unit: "per_1m_tokens" });
    expect(priced("$0.30", "$0.039 per image")).toBeUndefined();
  });

  it("Groq: Developer prices, and the free plan only from its own tab", () => {
    expect(parsePricingPage("groq", pages["groq"]).priced).toEqual({
      "openai/gpt-oss-120b": { input: 0.33, output: 0.71, unit: "per_1m_tokens" },
      "whisper-large-v3-turbo": { input: 0.04, output: null, unit: "per_hour" },
      "canopylabs/orpheus-v1-english": { input: 22, output: null, unit: "per_1m_characters" },
    });
    const limits = parsePricingPage("groq-limits", pages["groq-limits"]);
    expect(limits.limits["openai/gpt-oss-120b"]).toEqual({
      requestsPerDay: 100,
      tokensPerMinute: 8000,
    });
    // The Markdown copy calls the same numbers the Developer plan: no tab, no proof.
    expect(
      parsePricingPage("groq-limits", pages["groq-limits"]!.replace("Free Plan Limits", "Limits")),
    ).toBeNull();
  });

  it("Z.ai, DeepSeek, Anthropic, OpenAI and Cloudflare", () => {
    const zai = parsePricingPage("zhipu", pages["zhipu"]);
    expect(zai.ids).toEqual(["glm-4.7-flash", "glm-4.6v-flash"]);
    // A free cache beside a real price is not a free model.
    expect(zai.priced["glm-5.4"]).toMatchObject({ input: 1.4, output: 4.4 });
    // Peak hours cost double: the higher rate is the one kept.
    expect(parsePricingPage("deepseek", pages["deepseek"]).priced["deepseek-flash"]).toMatchObject({
      input: 0.3,
      output: 1.2,
    });
    const claude = parsePricingPage("anthropic", pages["anthropic"]).priced;
    expect(claude["claude-opus-5-6"]).toMatchObject({ input: 4, output: 20 });
    expect(claude["claude-haiku-5-5"]).toMatchObject({ input: 0.1, output: 0.5 });
    expect(claude["claude-sonnet-4-5"]).toBeUndefined();
    // Standard, not the doubled Fast table under it.
    expect(parsePricingPage("openai", pages["openai"]).priced["gpt-6.2-sol"]).toMatchObject({
      input: 2,
      output: 10,
    });
    const cf = parsePricingPage("cloudflare", pages["cloudflare"]);
    expect(cf.neuronsPerDay).toBe(10000);
    expect(cf.ids).toContain("@cf/black-forest-labs/flux-2-klein-4b");
    expect(cf.paidIds).toContain("@cf/zai-org/glm-5.3");
    expect(cf.ids).not.toContain("@cf/zai-org/glm-5.3");
  });

  it("a robot check, an empty page and a page cut before its table prove nothing", () => {
    for (const id of Object.keys(PARSERS)) {
      expect(parsePricingPage(id, pages["robotCheck"]), id).toBeNull();
      expect(parsePricingPage(id, ""), id).toBeNull();
      expect(parsePricingPage(id, "Pricing. Free tier. Price per 1M tokens."), id).toBeNull();
    }
  });
});

describe("the refresh puts the page's table in force", () => {
  it("reads every source, and a new free model of the page is free", async () => {
    const outcome = await refresh(
      server((id, text) =>
        id === "gemini" ? text.replaceAll("gemini-helium", "gemini-9-new") : text,
      ),
    );
    expect(outcome.kept).toEqual([]);
    expect(outcome.applied.sort()).toEqual(Object.keys(PARSERS).sort());
    expect(mode("gemini", "gemini-9-new")).toBe("FREE_QUOTA");
    // The page no longer names it, so it is not free any more.
    expect(mode("gemini", "gemini-helium")).toBe("UNKNOWN");
    expect(mode("zhipu", "glm-5.4")).toBe("PAID");
  });

  it("a model whose free tier ends stops being free the same day", async () => {
    expect(mode("gemini", "gemini-3.5-flash-lite")).toBe("FREE_QUOTA");
    await refresh(
      server((id, text) => {
        if (id !== "gemini") return text;
        const at = text.indexOf("{#gemini-3.5-flash-lite}");
        return text.slice(0, at) + text.slice(at).replace("Free of charge", "Not available");
      }),
    );
    expect(mode("gemini", "gemini-3.5-flash-lite")).toBe("UNKNOWN");
  });

  it("a wall or a dead line keeps the last table and its date", async () => {
    const outcome = await refresh(
      server((id, text) => (id === "zhipu" ? pages["robotCheck"]! : text)),
    );
    expect(outcome.applied).not.toContain("zhipu");
    expect(outcome.kept).toEqual([{ id: "zhipu", reason: expect.any(String) }]);
    const row = access.knowledgeCatalogue(now).find((r: { id: string }) => r.id === "zhipu");
    expect(row.checkedAt).toBe(access.KNOWLEDGE_CHECKED_AT);
    expect(mode("zhipu", "glm-4.7-flash")).toBe("FREE_QUOTA");
  });

  it("falls back to the page itself when its Markdown copy is gone", async () => {
    const asked: string[] = [];
    const outcome = await refresh(async (url) => {
      asked.push(url);
      if (url.endsWith("pricing.md.txt")) throw new Error("404");
      return server()(url);
    });
    expect(outcome.applied).toContain("gemini");
    expect(asked).toContain("https://ai.google.dev/gemini-api/docs/pricing");
  });
});

describe("the longest id decides", () => {
  it("a dated or preview form is the same model, another word behind it is not", () => {
    expect(mode("gemini", "gemini-3.5-flash-lite-preview-09-2026")).toBe("FREE_QUOTA");
    expect(mode("gemini", "models/gemma-4-31b-it")).toBe("FREE_QUOTA");
    expect(mode("gemini", "gemini-3.8-flash-cyber")).toBe("UNKNOWN");
    expect(mode("gemini", "gemini-3.1-flash-lite-image")).toBe("UNKNOWN");
    expect(mode("gemini", "gemini-4-carbon")).toBe("UNKNOWN");
  });

  it("a metered model carries its published price, dated ids included", () => {
    const haiku = access.classifyModel(
      { providerId: "anthropic", modelId: "claude-haiku-4-5-20251001" },
      now,
    );
    expect(haiku.billingMode).toBe("PAID");
    expect(haiku.pricing).toMatchObject({ input: 1, output: 5 });
  });
});

describe("Groq's free plan needs proof of the account, not only of the model", () => {
  const id = "openai/gpt-oss-120b";
  const headers = (perDay: string) => ({ "x-ratelimit-limit-requests": perDay });

  it("a key alone is not free", () => {
    expect(mode("groq", id)).toBe("PAID");
  });

  it("the daily limit of the key's own answer says the plan", () => {
    expect(access.groqPlanFromHeaders(id, headers("100"))).toBe("free");
    expect(access.groqPlanFromHeaders(id, headers("500000"))).toBe("developer");
    expect(access.groqPlanFromHeaders("llama-unlisted", headers("100"))).toBeNull();
    expect(access.groqPlanFromHeaders(id, {})).toBeNull();
    expect(mode("groq", id, { account: { plan: "free" } })).toBe("FREE_QUOTA");
  });

  it("the owner's word counts, until an answer proves the key is billed", () => {
    const ownerDeclaration = { providerFreeTier: true };
    expect(mode("groq", id, { ownerDeclaration })).toBe("FREE_QUOTA");
    expect(mode("groq", id, { ownerDeclaration, account: { plan: "developer" } })).toBe("PAID");
  });
});
