/**
 * Router upgrade: one model's failure stays on that model, free proof stays
 * fail-closed, and a local id that is not loaded is not routed.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";

const require_ = createRequire(import.meta.url);
pinKnowledgeClock();

const access = require_("../../electron/model-access.cjs");
const router = require_("../../electron/model-router.cjs");
const models = require_("../../electron/models.cjs");

const cloud = (providerId: string, modelId: string, extra: Record<string, unknown> = {}) => ({
  id: `${providerId}:${modelId}`,
  type: "cloud" as const,
  contextK: 8,
  providerId,
  providerModelId: modelId,
  meta: {
    providerId,
    kind: "cloud",
    modelName: modelId,
    connected: true,
    ...extra,
  },
});

const local = (id: string, extra: Record<string, unknown> = {}, status?: string) => ({
  id,
  type: "local" as const,
  contextK: 8,
  status,
  meta: {
    providerId: "ollama",
    kind: "local",
    modelName: id.split(":")[1] || id,
    connected: true,
    ...extra,
  },
});

describe("provider errors stay on the model that failed", () => {
  const sibling = cloud("groq", "other-model");
  const other = cloud("gemini", "gemini-3.5-flash-lite");
  const resident = local("ollama:llama3.2");
  const failed = cloud("groq", "openai/gpt-oss-20b");

  it("does not treat a 403 as a dead key", () => {
    const denied = router.classifyError({
      status: 403,
      message: "this key does not have access to this model",
    });
    expect(denied.category).toBe("model_access");
    expect(denied.retryable).toBe(false);
    expect(denied.cooldownMs).toBe(15 * 60_000);
    expect(denied.nextStep).toMatch(/other models on this provider/i);
    expect(router.classifyError({ status: 401, message: "invalid api key" }).category).toBe(
      "invalid_key",
    );
    expect(
      router.classifyError({ status: 403, message: "not available in your region" }).category,
    ).toBe("region_block");
    expect(router.classifyError({ status: 402, message: "payment required" }).category).toBe(
      "billing_required",
    );
    expect(
      router.classifyError({ status: 403, message: "free tier is not enabled" }).category,
    ).toBe("model_access");
  });

  it("splits a daily cap from a burst and honours Retry-After", () => {
    const daily = router.classifyError({
      status: 429,
      message: "rate limit",
      headers: { "x-ratelimit-remaining-requests": "0" },
      retryAfter: 120,
    });
    expect(daily.category).toBe("daily_limit");
    expect(daily.cooldownMs).toBe(120_000);
    const words = router.classifyError({ status: 429, message: "free-models-per-day exceeded" });
    expect(words.category).toBe("daily_limit");
    expect(words.cooldownMs).toBe(60 * 60_000);
    const burst = router.classifyError({
      status: 429,
      message: "rate limit",
      headers: { "x-ratelimit-remaining-requests": "10" },
    });
    expect(burst.category).toBe("rate_limited");
    // No wait is stated, so the guess is 20 s (it was a full minute), and a
    // wait the provider does state is used as told.
    expect(burst.cooldownMs).toBe(20_000);
    const told = router.classifyError({ status: 429, message: "rate limit", retryAfter: 7 });
    expect(told.cooldownMs).toBe(7000);
  });

  it("keeps a sibling eligible after one model's paid or access refusal", () => {
    expect(router.fallbackAdvances("billing_required")).toBe(true);
    expect(router.fallbackAdvances("model_access")).toBe(true);
    expect(router.fallbackAdvances("invalid_key")).toBe(true);
    const paid = router.orderFallbacks([sibling, other, resident], failed, "billing_required");
    expect(paid.map((model: { id: string }) => model.id)[0]).toBe(sibling.id);
    const accessDenied = router.orderFallbacks([sibling, other, resident], failed, "model_access");
    expect(accessDenied.map((model: { id: string }) => model.id)).toContain(sibling.id);
    const key = router.orderFallbacks([sibling, other, resident], failed, "invalid_key");
    expect(key.map((model: { id: string }) => model.id)).not.toContain(sibling.id);
    expect(key.map((model: { id: string }) => model.id)).toContain(other.id);
    const text = router.explainFailure({
      failures: [
        { label: "Groq · openai/gpt-oss-20b", category: "billing_required" },
        { label: "Groq · other-model", category: "model_access" },
      ],
    });
    expect(text).toContain("Groq · openai/gpt-oss-20b");
    expect(text).toContain("needs paid access");
    expect(text).toContain("Other models on this provider are still eligible");
    expect(text).not.toMatch(/sk-[a-z0-9]/i);
  });

  it("moves a free quota end only onto another free model", () => {
    const paid = { ...sibling, access: "paid" };
    const free = { ...other, access: "free" };
    const next = router.orderFallbacks(
      [paid, free, resident],
      { ...failed, access: "free" },
      "quota_exceeded",
    );
    const ids = next.map((model: { id: string }) => model.id);
    expect(ids).toContain(free.id);
    expect(ids).toContain(resident.id);
    expect(ids).not.toContain(paid.id);
    const limited = router.classifyError({ status: 429, message: "rate limit" });
    expect(limited.category).toBe("rate_limited");
    expect(limited.nextStep).toMatch(/another free model/i);
    expect(limited.nextStep).not.toMatch(/billing/i);
  });
});

describe("free proof and the firewall", () => {
  it("does not probe or route a priced or unknown model in free-only", () => {
    const priced = cloud("groq", "openai/gpt-oss-20b");
    const unknown = cloud("groq", "llama-3.3-70b-versatile");
    const free = cloud("gemini", "gemini-3.5-flash-lite");
    const plan = router.planRoute([priced, unknown, free, local("ollama:llama3.2")], {
      mode: "auto",
      policy: "free-only",
      limit: 10,
    });
    expect(plan.candidates).not.toContain(priced.id);
    expect(plan.candidates).not.toContain(unknown.id);
    expect(plan.candidates).toContain(free.id);
    const probes = router.selectVerificationCandidates([priced, unknown, free], {
      policy: "free-preferred",
    });
    expect(probes.map((model: { id: string }) => model.id)).toEqual([free.id]);
    const record = access.classifyModel({ providerId: "groq", modelId: "openai/gpt-oss-20b" });
    expect(record.billingMode).toBe("PAID");
    expect(access.isFreeCandidate(record)).toBe(false);
  });

  it("keeps a private turn on local models", () => {
    const plan = router.planRoute(
      [cloud("gemini", "gemini-3.5-flash-lite"), local("ollama:llama3.2")],
      {
        requirements: { privacy: "private" },
        policy: "free-preferred",
      },
    );
    expect(plan.candidates).toEqual(["ollama:llama3.2"]);
    expect(plan.rejected).toContainEqual({
      id: "gemini:gemini-3.5-flash-lite",
      reason: "privacy",
    });
    expect(plan.whyThisModel).toMatch(/local/);
  });
});

describe("per-model breaker and score", () => {
  it("opens, half-opens, and closes from the cooldown clock", () => {
    const health = new router.ProviderHealthManager();
    const now = 1_700_000_000_000;
    const id = "gemini:gemini-3.5-flash-lite";
    health.noteFailure(id, { status: 500, message: "provider error" }, now);
    health.noteFailure(id, { status: 500, message: "provider error" }, now + 1);
    health.noteFailure(id, { status: 500, message: "provider error" }, now + 2);
    expect(health.breakerState(id, now + 2)).toBe("OPEN");
    expect(health.isCoolingDown(id, now + 2)).toBe(true);
    const until = health.get(id).cooldownUntil as number;
    expect(health.breakerState(id, until)).toBe("HALF-OPEN");
    expect(health.isCoolingDown(id, until)).toBe(false);
    health.noteSuccess(id, 80);
    expect(health.breakerState(id, until + 1)).toBe("CLOSED");
    const again = health.exportState();
    const restored = new router.ProviderHealthManager();
    restored.importState(again);
    expect(restored.breakerState(id, until + 1)).toBe("CLOSED");
  });

  it("redacts a key from the health record and the debug report", () => {
    const health = new router.ProviderHealthManager();
    // Repeated characters stay inside the redaction rule and outside the
    // generic key rule (that rule matched a mixed token in 1fc8c60).
    const sample = "sk-aaaaaaaaaaaaaaaa";
    health.noteFailure(
      "gemini:gemini-3.5-flash-lite",
      { status: 401, message: `invalid api key ${sample} api_key=supersecretvalue` },
      1_700_000_000_000,
    );
    health.noteDecision({
      modelId: "gemini:gemini-3.5-flash-lite",
      why: `bearer ${sample}`,
      outcome: "invalid_key",
    });
    const dumped = JSON.stringify({
      entry: health.get("gemini:gemini-3.5-flash-lite"),
      report: health.debugReport(1_700_000_000_000),
    });
    expect(dumped).not.toContain(sample);
    expect(dumped).not.toContain("supersecretvalue");
    expect(dumped).toContain("secret");
    const src = readFileSync(new URL(import.meta.url), "utf8");
    const oldFixture = "sk-" + "abcdefghij123456";
    expect(src).not.toContain(oldFixture);
    const ignore = readFileSync(path.resolve(__dirname, "../../.gitleaksignore"), "utf8").trim();
    // Exactly the known history hits are ignored, nothing else: four fake fixtures, and two public SHA-256 pins of
    // files whose name holds `token` (`tokenizer.bin` in electron/voice-weights.cjs, `conversion/wavtokenizer.py` in
    // config/training-envs.json) that the scanner's key-value rule read as a key, and four decoy `GITHUB_TOKEN` values in the update tests of
    // commit 37c590c (the tests now build the decoy from parts; the pushed commit cannot be rewritten), and three fake
    // fixtures of the toolkit tests of commit b066293 (a made-up password and an api-key and curl-user decoy), and the same
    // public `conversion/wavtokenizer.py` pin again in commit ab18150, where the file grew and the line moved to 2865,
    // and the published RFC 6238 test key (the digits 1234567890 twice, in base32) in the one-time-code tests and example of
    // commit 9a645aa.
    expect(ignore.split("\n")).toEqual([
      "1fc8c6073be152b1f676ac56d813a1b676e35c02:core/__tests__/model-router-max.test.ts:generic-api-key:178",
      "9be8ad49459946516ffff49efa683067b52f28ab:core/__tests__/voice-turn-brain.test.ts:generic-api-key:558",
      "2df14b2e5b729ab19a338b971887d8a3364ec6e4:core/__tests__/friday-runtime-llm-args.test.ts:generic-api-key:20",
      "fc8da975f0dc631ce379d865fc7d70b1fa88e18c:core/__tests__/finetune-gate.test.ts:generic-api-key:353",
      "9a155f7b7d7897e88eb3b24a48f71d8c69745518:electron/voice-weights.cjs:generic-api-key:2025",
      "70bd614f364e39c2f84e884491ab03cfbf59caee:config/training-envs.json:generic-api-key:2863",
      "37c590ca1cfa70c5826d2a45d406470edeb86d85:core/__tests__/update-app-cli.test.ts:generic-api-key:322",
      "37c590ca1cfa70c5826d2a45d406470edeb86d85:core/__tests__/update-root.test.ts:generic-api-key:1410",
      "37c590ca1cfa70c5826d2a45d406470edeb86d85:core/__tests__/update-methods-matrix.test.ts:generic-api-key:349",
      "37c590ca1cfa70c5826d2a45d406470edeb86d85:core/__tests__/update-methods-matrix.test.ts:generic-api-key:1104",
      "b0662939ae48a1786992ca9a3578f9d3c446d9b5:core/__tests__/tool-result-voice-summary.test.ts:generic-api-key:101",
      "b0662939ae48a1786992ca9a3578f9d3c446d9b5:core/__tests__/toolkits-data-dev.test.ts:curl-auth-user:820",
      "b0662939ae48a1786992ca9a3578f9d3c446d9b5:core/__tests__/toolkits-data-dev.test.ts:generic-api-key:721",
      "ab18150f2520f3f42ab62ccadb7db5c3984fd0bc:config/training-envs.json:generic-api-key:2865",
      "9a645aa4e7bade0a018142f855831b27e49e84d6:core/__tests__/toolkits-pccare.test.ts:generic-api-key:1339",
      "9a645aa4e7bade0a018142f855831b27e49e84d6:core/__tests__/toolkits-pccare.test.ts:generic-api-key:1342",
      "9a645aa4e7bade0a018142f855831b27e49e84d6:core/__tests__/toolkits-pccare.test.ts:generic-api-key:1351",
      "9a645aa4e7bade0a018142f855831b27e49e84d6:tools/filesystem/private-files/tool.json:generic-api-key:256",
    ]);
  });

  it("picks the same model for the same pool, and skips a model that lacks the task", () => {
    const blind = local("ollama:blind", { capabilities: { vision: false, chat: true } });
    const eyes = local("ollama:eyes", { capabilities: { vision: true, chat: true } });
    const options = { task: "vision", policy: "free-preferred", limit: 5, now: 1_700_000_000_000 };
    const first = router.planRoute([blind, eyes], options);
    const second = router.planRoute([blind, eyes], options);
    expect(first.candidates).toEqual(["ollama:eyes"]);
    expect(second.candidates).toEqual(first.candidates);
    expect(second.whyThisModel).toBe(first.whyThisModel);
    expect(first.whyThisModel).toMatch(/vision/);
    expect(first.rejected).toContainEqual({ id: "ollama:blind", reason: "capability" });
    expect(router.scoreModel(router.describe(eyes), options)).toBe(
      router.scoreModel(router.describe(eyes), options),
    );
  });
});

describe("local discovery", () => {
  it("routes only a loaded LM Studio model", () => {
    const native = models.lmStudioCatalog(
      {
        models: [
          { key: "loaded-one", loaded_instances: [{ id: "loaded-one" }] },
          { key: "sitting", loaded_instances: [] },
        ],
      },
      "v1",
    );
    expect(native.find((row: { id: string }) => row.id === "loaded-one").loaded).toBe(true);
    expect(native.find((row: { id: string }) => row.id === "sitting").loaded).toBe(false);
    const running = models.lmStudioResult("http://127.0.0.1:1234", native, 12);
    expect(
      running.models
        .filter((row: { loaded: boolean }) => row.loaded)
        .map((row: { id: string }) => row.id),
    ).toEqual(["loaded-one"]);
    expect(running.models.find((row: { id: string }) => row.id === "sitting")?.notice).toBe(
      "model not loaded in LM Studio",
    );
    expect(running.error).toBeNull();
    const empty = models.lmStudioResult(
      "http://127.0.0.1:1234",
      native.filter((row: { loaded: boolean }) => !row.loaded),
      4,
    );
    expect(empty.models.map((row: { id: string }) => row.id)).toEqual(["sitting"]);
    expect(empty.models[0].loaded).toBe(false);
    expect(empty.error).toBe("model not loaded in LM Studio");
    const legacy = models.lmStudioCatalog(
      {
        data: [
          { id: "old", state: "loaded" },
          { id: "idle", state: "not-loaded" },
        ],
      },
      "v0",
    );
    expect(legacy.map((row: { id: string; loaded: boolean }) => [row.id, row.loaded])).toEqual([
      ["old", true],
      ["idle", false],
    ]);
    const compat = models.lmStudioCatalog({ data: [{ id: "served-by-the-server" }] }, "openai");
    expect(compat[0].loaded).toBe(true);
    expect(
      models
        .lmStudioResult("http://127.0.0.1:1234", compat, 1)
        .models.map((row: { id: string }) => row.id),
    ).toEqual(["served-by-the-server"]);
    const tags = models.ollamaCatalog({
      models: [
        { name: "llama3.2:latest", size: 2_000_000_000, details: { family: "llama" } },
        { name: "nomic-embed-text", size: 200_000_000, details: { family: "nomic" } },
      ],
    });
    expect(tags.map((row: { id: string }) => row.id)).toEqual([
      "llama3.2:latest",
      "nomic-embed-text",
    ]);
    const chat = local("ollama:llama3.2:latest");
    const embed = local("ollama:nomic-embed-text");
    const cloudFree = cloud("openrouter", "openrouter/free");
    const served = models.lmStudioResult("http://127.0.0.1:1234", compat, 1).models[0];
    const studio = local(`lmstudio:${served.id}`, { providerId: "lmstudio", loaded: true });
    const plan = router.routeRequest([embed, chat, studio, cloudFree], {
      mode: "auto",
      policy: "free-preferred",
      task: "chat",
      requirements: { privacy: "private" },
    });
    expect(plan.candidates).toContain("ollama:llama3.2:latest");
    expect(plan.candidates).toContain(`lmstudio:${served.id}`);
    expect(plan.candidates).not.toContain("ollama:nomic-embed-text");
    expect(plan.candidates).not.toContain("openrouter:openrouter/free");
    const hidden = router.usableModels([embed], { policy: "free-preferred", task: "chat" });
    expect(hidden.rows[0].reason).toBe("flagged embedding-only");
    const unloaded = router.classifyError({ message: "Please load a model in LM Studio" });
    expect(unloaded.nextStep).toBe("model not loaded in LM Studio");
    const mismatch = router.classifyError({ message: "does not expose this model id" });
    expect(mismatch.nextStep).toBe("id mismatch");
  });

  it("says when Ollama is down and does not route a stale id", () => {
    expect(models.ollamaListError({ ok: false, status: 0, error: "connect ECONNREFUSED" })).toBe(
      "Ollama not running",
    );
    expect(models.ollamaListError({ ok: false, status: 500, error: "HTTP 500" })).toBe("HTTP 500");
    expect(models.ollamaListError({ ok: true, status: 200 })).toBeNull();
    const stale = local("ollama:coder-ds", { loaded: false }, "unavailable");
    const plan = router.planRoute([stale, local("ollama:llama3.2")], {
      policy: "free-preferred",
    });
    expect(plan.candidates).toEqual(["ollama:llama3.2"]);
    expect(plan.rejected).toContainEqual({ id: "ollama:coder-ds", reason: "unavailable" });
    const view = router.usableModels([stale], { policy: "free-preferred", task: "chat" });
    expect(view.rows[0].visibility).toBe("disabled");
    expect(view.rows[0].disabledReason).toBe("Not available locally");
    const removed = router.classifyError({ status: 404, message: "model 'coder-ds' not found" });
    expect(removed.category).toBe("model_unavailable");
    expect(removed.delist).toBe(true);
  });
});
