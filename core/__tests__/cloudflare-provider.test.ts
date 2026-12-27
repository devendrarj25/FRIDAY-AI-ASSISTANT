/**
 * Cloudflare Workers AI: one key that holds the account id and the token, the model list in Cloudflare's own shape, the
 * free daily allowance, and a picture through its multipart request. A stand-in fetch; no network and no real key.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";

const require_ = createRequire(import.meta.url);
pinKnowledgeClock();
const models = require_("../../electron/models.cjs");
const images = require_("../../electron/image-generation.cjs");
const access = require_("../../electron/model-access.cjs");

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const KEY = `${ACCOUNT}:cf-token-for-tests`;
const BASE = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai`;
const LIST = {
  success: true,
  result: [
    { id: "u1", name: "@cf/openai/gpt-oss-120b", task: { name: "Text Generation" } },
    { id: "u2", name: "@cf/zai-org/glm-5.3", task: { name: "Text Generation" } },
    { id: "u3", name: "@cf/black-forest-labs/flux-2-klein-4b", task: { name: "Text-to-Image" } },
    { id: "u4", name: "@cf/baai/bge-m3", task: { name: "Text Embeddings" } },
    { id: "u5", name: "@cf/meta/m2m100-1.2b", task: { name: "Translation" } },
  ],
  result_info: { page: 1, per_page: 100, total_count: 5 },
};

const roots: string[] = [];
const root = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-cf-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllGlobals();
  models.invalidateProviderCache?.();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Cloudflare Workers AI", () => {
  it("builds every address from the account half of the key and sends only the token", async () => {
    const asked: Array<{ url: string; auth: string }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push({
        url: String(url),
        auth: new Headers(init?.headers).get("authorization") ?? "",
      });
      return new Response(JSON.stringify(LIST), { status: 200 });
    });
    const dir = root();
    const tested = await models.testProvider("cloudflare", { userData: dir, apiKey: KEY });
    expect(tested).toMatchObject({ online: true, models: 5 });
    expect(asked[0]?.url).toBe(`${BASE}/models/search?per_page=100`);
    expect(asked[0]?.auth).toBe("Bearer cf-token-for-tests");
  });

  it("says what is missing when only a token was pasted, and asks nobody", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const tested = await models.testProvider("cloudflare", {
      userData: root(),
      apiKey: "only-a-token",
    });
    expect(tested.online).toBe(false);
    expect(tested.error).toMatch(/account id/);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("free inside the daily allowance, paid where a payment method is needed or he says so", () => {
    const mode = (modelId: string, extra = {}) =>
      access.classifyModel({ providerId: "cloudflare", modelId, ...extra }).billingMode;
    expect(mode("@cf/openai/gpt-oss-120b")).toBe("FREE_QUOTA");
    expect(mode("@cf/zai-org/glm-5.3")).toBe("PAID");
    expect(mode("@cf/openai/gpt-oss-120b", { declaredAccess: "paid" })).toBe("PAID");
    expect(mode("@cf/new/model-nobody-priced")).toBe("UNKNOWN");
  });

  it("draws with FLUX.2 through a multipart form and reads the base64 picture", async () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("pixels"),
    ]);
    let sent: { url: string; init: RequestInit } | null = null;
    const drawn = await images.draw({
      providerId: "cloudflare",
      model: "@cf/black-forest-labs/flux-2-klein-4b",
      prompt: "a red kite",
      key: "cf-token-for-tests",
      endpoint: `${BASE}/v1`,
      fetchImpl: async (url: string, init: RequestInit) => {
        sent = { url, init };
        return new Response(JSON.stringify({ result: { image: png.toString("base64") } }));
      },
    });
    expect(drawn).toMatchObject({ ok: true, type: "image/png" });
    expect(sent!.url).toBe(`${BASE}/run/@cf/black-forest-labs/flux-2-klein-4b`);
    expect((sent!.init.body as FormData).get("prompt")).toBe("a red kite");
    expect(new Headers(sent!.init.headers).get("content-type")).toBeNull();
  });

  it("refuses to draw at an address that is not the account's own", async () => {
    const fetchImpl = vi.fn();
    const drawn = await images.draw({
      providerId: "cloudflare",
      model: "@cf/black-forest-labs/flux-2-klein-4b",
      prompt: "x",
      key: "k",
      endpoint: "https://example.com/ai/v1",
      fetchImpl,
    });
    expect(drawn.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("the owner's word about a free plan reaches the model list", () => {
  it("a Groq key he marked as the free plan has free models", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }] })),
    );
    const dir = root();
    const list = async () => {
      const saved = process.env["GROQ_API_KEY"];
      process.env["GROQ_API_KEY"] = "gsk-for-tests";
      try {
        const { models: rows } = await models.routable({ userData: dir });
        return rows.find((row: { providerId: string }) => row.providerId === "groq");
      } finally {
        if (saved === undefined) delete process.env["GROQ_API_KEY"];
        else process.env["GROQ_API_KEY"] = saved;
      }
    };
    expect((await list()).accessRecord.billingMode).toBe("PAID");
    models.writeOwnerDeclaration(dir, { providerId: "groq", ownerFreeTier: true });
    const row = await list();
    expect(row.accessRecord.billingMode).toBe("FREE_QUOTA");
    expect(row.accessRecord.evidence.source).toBe("owner_declared");
  });
});
