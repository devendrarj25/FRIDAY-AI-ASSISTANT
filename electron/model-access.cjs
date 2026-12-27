/**
 * FRIDAY · model access classification (main process).
 *
 * One place that decides whether a discovered model is free to call. This is
 * not a second registry: `electron/models.cjs` still owns discovery, and
 * `electron/model-router.cjs` still owns selection. Callers keep the coarse
 * `access: "free" | "paid" | "unknown"` field they already read.
 *
 * Proof, not signals. A name containing "free", a `:free` suffix, a provider
 * that offers a free tier, a free signup, or a successful /models listing is
 * never enough on its own. UNKNOWN never becomes FREE by fallback.
 */

const localEngines = require("./local-engines.cjs");
const pricingPages = require("./pricing-pages.cjs");

const BILLING_MODES = Object.freeze(["ZERO_COST", "FREE_QUOTA", "FREE_CREDIT", "PAID", "UNKNOWN"]);

const ELIGIBILITY = Object.freeze([
  "ELIGIBLE",
  "RATE_LIMITED",
  "EXHAUSTED",
  "NOT_ELIGIBLE",
  "UNKNOWN",
]);

const VERIFICATION = Object.freeze(["VERIFIED", "UNVERIFIED", "FAILED"]);

const EVIDENCE_SOURCES = Object.freeze([
  "provider_pricing",
  "provider_free_plan",
  "provider_model_catalog",
  "provider_account",
  "provider_trial",
  "provider_router",
  "live_probe",
  "local_runtime",
  "owner_declared",
]);

const CREDIT_SOURCES = Object.freeze(["TRIAL", "PROMOTIONAL", "GRANT", "USER_FUNDED", "UNKNOWN"]);

const FREE_CREDIT_SOURCES = new Set(["TRIAL", "PROMOTIONAL", "GRANT"]);

const FREE_BILLING = new Set(["ZERO_COST", "FREE_QUOTA", "FREE_CREDIT"]);

// One table of local engines: kernel/local_engines.json (electron/local-engines.cjs).
const LOCAL_KINDS = new Set(localEngines.LOCAL_KINDS);

const LOCAL_PROVIDERS = localEngines.localProviderIds();

/** Dynamic TTLs for caching and background refresh. */
const CATALOGUE_TTL_MS = 10 * 60 * 1000;
const PRICING_TTL_MS = 30 * 60 * 1000;
const ENTITLEMENT_TTL_MS = 10 * 60 * 1000;
const PROBE_TTL_MS = 30 * 60 * 1000;

/** Isolated official knowledge. Fail closed when the record is past `ttlMs`. */
const DOC_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const KNOWLEDGE_CHECKED_AT = Date.parse("2026-12-26T00:00:00Z");
/** Ask for a refresh this long before a source expires. */
const REFRESH_LEAD_MS = 2 * 24 * 60 * 60 * 1000;
/**
 * A source is re-read once it is this old, at start and on every daily tick.
 * Age alone never turns a model that official evidence proved free into
 * "unknown": the last good table keeps serving, flagged as cached.
 */
const REFRESH_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * Pages re-read in this checkout. A date moves only after that page was read and its table compared with the one here.
 * Sources absent here keep `KNOWLEDGE_CHECKED_AT`: on that day every page of this file was read, and its table is the
 * one `electron/pricing-pages.cjs` takes from it.
 */
const RECHECKED_AT = Object.freeze({});

function checkedAtFor(id) {
  return RECHECKED_AT[id] || KNOWLEDGE_CHECKED_AT;
}

/**
 * Groq supported-models page. Published non-zero prices are the Developer
 * plan. Contact Sales ids are omitted and stay UNKNOWN.
 * Source: https://console.groq.com/docs/models.
 */
const GROQ_MODEL_PRICING = Object.freeze({
  source: "https://console.groq.com/docs/models",
  sourceName: "Groq supported models",
  checkedAt: checkedAtFor("groq"),
  ttlMs: DOC_TTL_MS,
  priced: Object.freeze({
    "openai/gpt-oss-120b": Object.freeze({ input: 0.33, output: 0.71, unit: "per_1m_tokens" }),
    "openai/gpt-oss-20b": Object.freeze({ input: 0.17, output: 0.36, unit: "per_1m_tokens" }),
    "openai/gpt-oss-safeguard-20b": Object.freeze({
      input: 0.17,
      output: 0.36,
      unit: "per_1m_tokens",
    }),
    "qwen/qwen3.8-27b": Object.freeze({ input: 0.8, output: 4, unit: "per_1m_tokens" }),
    "meta-llama/llama-prompt-guard-2-22m": Object.freeze({
      input: 0.03,
      output: 0.03,
      unit: "per_1m_tokens",
    }),
    "meta-llama/llama-prompt-guard-2-86m": Object.freeze({
      input: 0.04,
      output: 0.04,
      unit: "per_1m_tokens",
    }),
    "whisper-large-v3": Object.freeze({ input: 0.111, output: null, unit: "per_hour" }),
    "whisper-large-v3-turbo": Object.freeze({ input: 0.04, output: null, unit: "per_hour" }),
    "canopylabs/orpheus-arabic-saudi": Object.freeze({
      input: 40,
      output: null,
      unit: "per_1m_characters",
    }),
    "canopylabs/orpheus-v1-english": Object.freeze({
      input: 22,
      output: null,
      unit: "per_1m_characters",
    }),
  }),
});

/**
 * Groq's free plan: the "Free Plan Limits" table of its rate-limits page. The table proves which models the plan covers
 * and how much, not that a key is on it: the same key format is used by billed accounts. So a listed model is free only
 * when the account is known to be on the plan (the owner's word, or a limits header that says so), and PAID otherwise.
 * Source: https://console.groq.com/docs/rate-limits
 */
const groqFree = (requestsPerDay, tokensPerMinute) =>
  Object.freeze({ requestsPerDay, tokensPerMinute });
const GROQ_FREE_LIMITS = Object.freeze({
  "openai/gpt-oss-120b": groqFree(100, 8000),
  "openai/gpt-oss-20b": groqFree(100, 8000),
  "openai/gpt-oss-safeguard-20b": groqFree(100, 2000),
  "qwen/qwen3.8-27b": groqFree(100, 8000),
  "meta-llama/llama-prompt-guard-2-22m": groqFree(100, 15000),
  "meta-llama/llama-prompt-guard-2-86m": groqFree(100, 15000),
  "whisper-large-v3": groqFree(100, null),
  "whisper-large-v3-turbo": groqFree(100, null),
  "canopylabs/orpheus-arabic-saudi": groqFree(100, 1200),
  "canopylabs/orpheus-v1-english": groqFree(100, 1200),
});
const GROQ_FREE_PLAN = Object.freeze({
  source: "https://console.groq.com/docs/rate-limits",
  sourceName: "Groq rate limits",
  checkedAt: checkedAtFor("groq-limits"),
  ttlMs: DOC_TTL_MS,
  ids: Object.freeze(Object.keys(GROQ_FREE_LIMITS)),
  limits: GROQ_FREE_LIMITS,
});

/**
 * Z.ai pricing page marks three chat models Free on every token column.
 * Source: https://docs.z.ai/guides/overview/pricing. GLM-4.6V-FlashX has a price.
 */
const ZHIPU_FREE_IDS = Object.freeze({
  source: "https://docs.z.ai/guides/overview/pricing",
  pages: Object.freeze([
    "https://docs.z.ai/guides/overview/pricing.md",
    "https://docs.z.ai/guides/overview/pricing",
  ]),
  sourceName: "Z.ai pricing",
  checkedAt: checkedAtFor("zhipu"),
  ttlMs: DOC_TTL_MS,
  ids: Object.freeze(["glm-4.7-flash", "glm-4.5-flash", "glm-4.6v-flash"]),
});

/**
 * NVIDIA API catalog: every hosted NIM model offers a free trial tier and
 * no credit card is required. That applies to a row returned by the catalogue,
 * not to an id that was never listed. A positive price on a model row still
 * means PAID. Localhost NIM stays local.
 * Source: https://build.nvidia.com/llms.txt.
 */
const NVIDIA_FREE_TRIAL = Object.freeze({
  source: "https://build.nvidia.com/llms.txt",
  sourceName: "NVIDIA API catalog",
  checkedAt: checkedAtFor("nvidia"),
  ttlMs: DOC_TTL_MS,
});

/**
 * Gemini API Free Tier availability by model family. Studio/web free usage is not proof. A paid project overrides the
 * page. A missing project tier does not. Source: https://ai.google.dev/gemini-api/docs/pricing
 */
const GEMINI_FREE_TIER = Object.freeze({
  source: "https://ai.google.dev/gemini-api/docs/pricing",
  // Google serves the page as Markdown too; the page itself holds the same text, escaped.
  pages: Object.freeze([
    "https://ai.google.dev/gemini-api/docs/pricing.md.txt",
    "https://ai.google.dev/gemini-api/docs/pricing",
  ]),
  sourceName: "Gemini API pricing",
  checkedAt: checkedAtFor("gemini"),
  ttlMs: DOC_TTL_MS,
  // Every id whose Standard input and output are "Free of charge" on the Free Tier. A dated or preview form of a listed
  // id counts with it, unless the page names that longer id as not free (`notFreeIds`): the longest match decides.
  freeTierPrefixes: Object.freeze([
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-live-1",
    "gemini-4-live",
    "gemini-4-live-translate",
    "gemini-transcribe-1",
    "gemini-transcribe-live-1",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-transcribe",
    "gemini-3.5-transcribe-live",
    "gemini-3.5-flash-lite",
    "gemini-3.8-live",
    "gemini-3.8-live-extended-thinking",
    "gemini-3.1-flash-live-preview",
    "gemini-3.5-live-translate-preview",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash-tts",
    "gemini-3.8-flash-lite-tts",
    "gemini-3.1-flash-tts-preview",
    "gemini-3-flash-preview",
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash-native-audio-preview-12-2025",
    "gemini-2.5-flash-preview-tts",
    "gemini-decision-2",
    "gemini-decision-1",
    "gemini-embedding-2",
    "gemini-embedding-001",
    "gemini-robotics-er-2-preview",
    "gemini-robotics-er-2-streaming-preview",
    "gemma-4",
  ]),
  notFreeIds: Object.freeze([
    "gemini-4-carbon",
    "gemini-4-neon",
    "gemini-live-duplex-1",
    "genie-4",
    "gemini-omni-1.2-flash",
    "gemini-3.1-pro-preview",
    "gemini-3.1-pro-preview-customtools",
    "gemini-nano-banana-3",
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image",
    "gemini-3.1-flash-lite-image",
    "gemini-3-pro-image",
    "gemini-2.5-flash-image",
    "gemini-2.5-pro-preview-tts",
    "lyria-4",
    "lyria-3.5",
    "lyria-3-clip-preview",
    "lyria-3-pro-preview",
  ]),
});

/**
 * Official Mistral API pricing is consumption-based. /v1/models often omits
 * prices; missing catalogue pricing is not UNKNOWN when this knowledge is
 * fresh. Studio / Le Chat / web free is not API-free.
 * Flagship, specialized, and code rows that name a price
 * are non-zero, so defaultBilling stays PAID. The page shows "Mistral
 * Moderation 2" as Free and does not give an API model id, so zeroCostIds
 * stays empty. Voxtral TTS input is $0 per million characters and output is
 * $16, so that row is not a free model.
 * Source: https://docs.mistral.ai/inference/pricing (where https://mistral.ai/pricing/api now leads)
 */
const MISTRAL_API_PRICING = Object.freeze({
  source: "https://docs.mistral.ai/inference/pricing",
  pages: Object.freeze([
    "https://docs.mistral.ai/inference/pricing.md",
    "https://docs.mistral.ai/inference/pricing",
  ]),
  sourceName: "Mistral API pricing",
  checkedAt: checkedAtFor("mistral"),
  ttlMs: DOC_TTL_MS,
  defaultBilling: "PAID",
  zeroCostIds: Object.freeze([]),
});

const perMillion = (input, output) => Object.freeze({ input, output, unit: "per_1m_tokens" });

/**
 * Commercial APIs whose current published API price is metered, not $0. `priced` holds the standard rate per million
 * tokens by API id (DeepSeek: the peak rate, so a cost is never understated). A model without a row is still PAID.
 */
const METERED_API_DEFAULT = Object.freeze({
  openai: {
    source: "https://developers.openai.com/api/docs/pricing",
    sourceName: "OpenAI API pricing",
    checkedAt: checkedAtFor("openai"),
    ttlMs: DOC_TTL_MS,
    priced: Object.freeze({
      "gpt-6.3-astra": perMillion(8, 40),
      "gpt-6.2-sol": perMillion(2, 10),
      "gpt-6.1-terra": perMillion(1, 5),
      "gpt-6-luna": perMillion(0.1, 0.5),
    }),
  },
  anthropic: {
    source: "https://platform.claude.com/docs/en/about-claude/pricing",
    pages: Object.freeze(["https://platform.claude.com/docs/en/about-claude/pricing.md"]),
    sourceName: "Anthropic API pricing",
    checkedAt: checkedAtFor("anthropic"),
    ttlMs: DOC_TTL_MS,
    priced: Object.freeze({
      "claude-fable-5-2": perMillion(8, 40),
      "claude-mythos-5-2": perMillion(8, 40),
      "claude-fable-5-1": perMillion(10, 50),
      "claude-mythos-5-1": perMillion(10, 50),
      "claude-fable-5": perMillion(10, 50),
      "claude-mythos-5": perMillion(10, 50),
      "claude-opus-5-6": perMillion(4, 20),
      "claude-opus-5-5": perMillion(4, 20),
      "claude-opus-5": perMillion(5, 25),
      "claude-opus-4-8": perMillion(5, 25),
      "claude-opus-4-7": perMillion(5, 25),
      "claude-opus-4-6": perMillion(5, 25),
      "claude-opus-4-5": perMillion(5, 25),
      "claude-sonnet-5-6": perMillion(2, 10),
      "claude-sonnet-5-5": perMillion(2, 10),
      "claude-sonnet-5": perMillion(2, 10),
      "claude-sonnet-4-6": perMillion(3, 15),
      "claude-haiku-5-5": perMillion(0.1, 0.5),
      "claude-haiku-4-5": perMillion(1, 5),
    }),
  },
  deepseek: {
    source: "https://api-docs.deepseek.com/quick_start/pricing",
    sourceName: "DeepSeek API pricing",
    checkedAt: checkedAtFor("deepseek"),
    ttlMs: DOC_TTL_MS,
    priced: Object.freeze({
      "deepseek-flash": perMillion(0.3, 1.2),
      "deepseek-v4-pro": perMillion(1.32, 3.96),
    }),
  },
  perplexity: {
    source: "https://docs.perplexity.ai/docs/getting-started/pricing",
    sourceName: "Perplexity API pricing",
    checkedAt: checkedAtFor("perplexity"),
    ttlMs: DOC_TTL_MS,
  },
});

/**
 * Cloudflare Workers AI: 10,000 Neurons a day at no charge. On the Workers Free plan a call past that fails instead of
 * being billed; an account on Workers Paid is charged above it, so an owner who marks the provider paid gets PAID.
 * Some models need a payment method whatever the plan.
 */
const CLOUDFLARE_FREE = Object.freeze({
  source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
  pages: Object.freeze([
    "https://developers.cloudflare.com/workers-ai/platform/pricing/index.md",
    "https://developers.cloudflare.com/workers-ai/platform/pricing/",
  ]),
  sourceName: "Cloudflare Workers AI pricing",
  checkedAt: checkedAtFor("cloudflare"),
  ttlMs: DOC_TTL_MS,
  neuronsPerDay: 10000,
  paidIds: Object.freeze([
    "@cf/moonshotai/kimi-k2.6",
    "@cf/moonshotai/kimi-k2.7-code",
    "@cf/zai-org/glm-5.2",
    "@cf/zai-org/glm-5.3",
    "@cf/zai-org/glm-5.3-flash",
    "@cf/deepseek-ai/deepseek-v4-flash-0731",
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    "@cf/deepseek-ai/deepseek-v4-pro-0813",
    "@cf/thinkingmachines/inkling-2-small",
  ]),
  ids: Object.freeze([
    "@cf/meta/llama-3.2-1b-instruct",
    "@cf/meta/llama-3.2-3b-instruct",
    "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
    "@cf/meta/llama-3.2-11b-vision-instruct",
    "@cf/meta/llama-3.1-70b-instruct-fp8-fast",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b",
    "@cf/mistral/mistral-7b-instruct-v0.1",
    "@cf/mistralai/mistral-small-3.1-24b-instruct",
    "@cf/meta/llama-3.1-8b-instruct",
    "@cf/meta/llama-3.1-8b-instruct-fp8",
    "@cf/meta/llama-3.1-8b-instruct-awq",
    "@cf/meta/llama-3-8b-instruct",
    "@cf/meta/llama-3-8b-instruct-awq",
    "@cf/meta/llama-2-7b-chat-fp16",
    "@cf/meta/llama-guard-3-8b",
    "@cf/meta/llama-4-scout-17b-16e-instruct",
    "@cf/google/gemma-3-12b-it",
    "@cf/qwen/qwq-32b",
    "@cf/qwen/qwen2.5-coder-32b-instruct",
    "@cf/qwen/qwen3-30b-a3b-fp8",
    "@cf/qwen/qwen3.8-27b",
    "@cf/openai/gpt-oss-120b",
    "@cf/openai/gpt-oss-20b",
    "@cf/aisingapore/gemma-sea-lion-v4-27b-it",
    "@cf/ibm-granite/granite-4.0-h-micro",
    "@cf/zai-org/glm-4.7-flash",
    "@cf/nvidia/nemotron-3-120b-a12b",
    "@cf/moonshotai/kimi-k2.5",
    "@cf/google/gemma-4-26b-a4b-it",
    "@cf/daily-co/phonellm-mini-alpha-2",
    "@cf/baai/bge-small-en-v1.5",
    "@cf/baai/bge-base-en-v1.5",
    "@cf/baai/bge-large-en-v1.5",
    "@cf/baai/bge-m3",
    "@cf/pfnet/plamo-embedding-1b",
    "@cf/qwen/qwen3-embedding-0.6b",
    "@cf/google/embeddinggemma-2",
    "@cf/black-forest-labs/flux-1-schnell",
    "@cf/leonardo/lucid-origin",
    "@cf/leonardo/phoenix-1.0",
    "@cf/black-forest-labs/flux-2-dev",
    "@cf/black-forest-labs/flux-2-klein-4b",
    "@cf/black-forest-labs/flux-2-klein-9b",
    "@cf/openai/whisper",
    "@cf/openai/whisper-large-v3-turbo",
    "@cf/myshell-ai/melotts",
    "@cf/deepgram/aura-1",
    "@cf/deepgram/nova-3",
    "@cf/pipecat-ai/smart-turn-v2",
    "@cf/deepgram/aura-2-en",
    "@cf/deepgram/aura-2-es",
    "@cf/huggingface/distilbert-sst-2-int8",
    "@cf/baai/bge-reranker-base",
    "@cf/meta/m2m100-1.2b",
    "@cf/microsoft/resnet-50",
    "@cf/ai4bharat/indictrans2-en-indic-1B",
    "@cf/moondream/moondream3.1-9B-A2B",
    "@cf/cloudflare/clef-2",
    "@cf/cloudflare/clef",
    "@cf/cloudflare/clef-omni",
    "@cf/cloudflare/clef-flash",
    "@cf/cloudflare/clairic",
    "@cf/cloudflare/clairic-flash",
  ]),
});

const DEFAULT_RECORD = () => ({
  billingMode: "UNKNOWN",
  eligibility: "UNKNOWN",
  verification: "UNVERIFIED",
  creditSource: null,
  evidence: {
    source: "provider_model_catalog",
    checkedAt: 0,
    expiresAt: null,
    confidence: 0,
  },
  pricing: { input: null, output: null, currency: "USD", source: null, native: null },
  quota: null,
  rateLimits: null,
  liveProbe: null,
  failureReason: null,
});

/** Was this table ever read from an official source? Age is a refresh signal, not a verdict. */
function knowledgeProof(entry) {
  return Boolean(entry && Number(entry.checkedAt) > 0);
}

/**
 * A free record from an old table. It stays free, and says how old the table
 * is. Anything the table does not prove free still fails closed.
 */
function cachedFreeOrStale(table, now, record, source = "provider_pricing") {
  if (!record || !FREE_BILLING.has(record.billingMode) || !knowledgeProof(table)) {
    return staleUnknown(table, now, source);
  }
  return {
    ...record,
    evidence: {
      ...record.evidence,
      cached: true,
      cachedAgeMs: Math.max(0, now - Number(table.checkedAt)),
      stale: false,
      refreshDue: true,
    },
  };
}

function knowledgeFresh(entry, now) {
  if (!entry || !entry.checkedAt) return false;
  const ttl = Number(entry.ttlMs || DOC_TTL_MS);
  return now - Number(entry.checkedAt) < ttl;
}

/** Fail closed, and say the snapshot is stale instead of calling it a paid bill. */
function staleUnknown(table, now, source = "provider_pricing") {
  const checkedAt = Number(table?.checkedAt || 0);
  const ttlMs = Number(table?.ttlMs || DOC_TTL_MS);
  return makeRecord(
    {
      billingMode: "UNKNOWN",
      eligibility: "UNKNOWN",
      verification: "UNVERIFIED",
      failureReason: "pricing_stale",
      evidence: {
        source,
        stale: true,
        checkedAt,
        expiresAt: checkedAt ? checkedAt + ttlMs : null,
        confidence: 0,
      },
    },
    now,
  );
}

function looksFreeName(value = "") {
  const name = String(value || "").toLowerCase();
  return /(^|[:\-/])free($|[:\-/])/.test(name) || name.endsWith(":free");
}

/**
 * THE locality rule (same rule as kernel/privacy.py `trusted_engine_hosts` and `is_loopback_endpoint`).
 * A model is local only on a loopback host or on a host the OWNER set in this process's environment
 * (`OLLAMA_HOST` and any other `env` named in kernel/local_engines.json), so a LAN engine the owner
 * chose keeps working. The host comes from the environment at each call and from nowhere else: never
 * a model row, a renderer message or a kernel RPC. A name never makes a remote host local.
 */
function hostOf(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  try {
    const url = new URL(text.includes("://") ? text : `http://${text}`);
    return url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return "";
  }
}

function trustedEngineHosts(env = process.env) {
  const hosts = new Set();
  for (const row of localEngines.engines()) {
    const host = row.env ? hostOf(env[row.env]) : "";
    if (host) hosts.add(host);
  }
  return hosts;
}

function isLocalEndpoint(endpoint, env = process.env) {
  const host = hostOf(endpoint);
  if (!host) return false;
  if (host === "localhost" || host === "::1" || host === "::" || host === "0.0.0.0") return true;
  if (/^127(\.\d{1,3}){3}$/.test(host)) return true;
  return trustedEngineHosts(env).has(host);
}

/** A model with an endpoint is local only when that endpoint is local; with none, its kind decides. */
function endpointAllowsLocal(model = {}) {
  const endpoint = String(model?.endpoint || model?.meta?.endpoint || "").trim();
  return !endpoint || isLocalEndpoint(endpoint);
}

function isLocalModel(model = {}) {
  const kind = String(model.kind || model.type || model.meta?.kind || "").toLowerCase();
  const provider = String(
    model.providerId || model.meta?.providerId || model.provider || "",
  ).toLowerCase();
  if ((LOCAL_KINDS.has(kind) || LOCAL_PROVIDERS.has(provider)) && endpointAllowsLocal(model)) {
    return true;
  }
  const endpoint = String(model.endpoint || model.meta?.endpoint || "");
  return provider === "nvidia" && isLocalEndpoint(endpoint);
}

function parseMoney(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const INPUT_PRICE_KEYS = Object.freeze([
  "prompt",
  "input",
  "input_cost",
  "input_price",
  "prompt_price",
  "prompt_text_token_price",
  "input_token_price",
  "prompt_token_price",
]);

const OUTPUT_PRICE_KEYS = Object.freeze([
  "completion",
  "output",
  "output_cost",
  "output_price",
  "completion_price",
  "completion_text_token_price",
  "output_token_price",
  "completion_token_price",
]);

const EXTRA_PAID_PRICE_KEYS = Object.freeze([
  "prompt_image_token_price",
  "completion_image_token_price",
  "input_image_token_price",
  "output_image_token_price",
  "prompt_audio_token_price",
  "completion_audio_token_price",
  "input_audio_token_price",
  "output_audio_token_price",
  "image_price",
  "audio_price",
  "request_price",
  "cached_prompt_token_price",
  "cached_input_token_price",
  "cache_read_input_token_price",
  "cache_write_input_token_price",
]);

function firstMoney(sources, keys) {
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const key of keys) {
      const n = parseMoney(src[key]);
      if (n != null) return n;
    }
  }
  return null;
}

function cataloguePricing(catalogue) {
  if (!catalogue || typeof catalogue !== "object") {
    return {
      input: null,
      output: null,
      currency: "USD",
      source: null,
      native: null,
      extraPaid: false,
    };
  }
  const pricing = catalogue.pricing || catalogue.price || {};
  const sources = [pricing, catalogue];
  const input = firstMoney(sources, INPUT_PRICE_KEYS);
  const output = firstMoney(sources, OUTPUT_PRICE_KEYS);
  const native = {};
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const key of [...INPUT_PRICE_KEYS, ...OUTPUT_PRICE_KEYS, ...EXTRA_PAID_PRICE_KEYS]) {
      if (src[key] != null && native[key] == null) native[key] = src[key];
    }
  }
  const pricingObject = pricing && typeof pricing === "object" ? pricing : {};
  for (const key of ["request", "image"]) {
    if (pricingObject[key] != null && native[key] == null) native[key] = pricingObject[key];
  }
  const extraPaid =
    EXTRA_PAID_PRICE_KEYS.some((key) => parseMoney(native[key]) > 0) ||
    ["request", "image"].some((key) => parseMoney(pricingObject[key]) > 0);
  return {
    input,
    output,
    currency: pricing.currency || catalogue.currency || "USD",
    source: null,
    native: Object.keys(native).length ? native : null,
    extraPaid,
  };
}

function zeroPrice(pricing) {
  return pricing && pricing.input === 0 && pricing.output === 0 && !pricing.extraPaid;
}

function paidPrice(pricing) {
  if (!pricing) return false;
  const inPaid = pricing.input != null && pricing.input > 0;
  const outPaid = pricing.output != null && pricing.output > 0;
  return inPaid || outPaid || Boolean(pricing.extraPaid);
}

function makeRecord(patch = {}, now = Date.now()) {
  const base = DEFAULT_RECORD();
  const evidence = { ...base.evidence, ...(patch.evidence || {}) };
  if (!evidence.checkedAt) evidence.checkedAt = now;
  if (!evidence.expiresAt) {
    const src = evidence.source;
    const ttl =
      src === "provider_pricing"
        ? PRICING_TTL_MS
        : src === "provider_account" || src === "provider_trial"
          ? ENTITLEMENT_TTL_MS
          : src === "live_probe"
            ? PROBE_TTL_MS
            : src === "provider_free_plan" || src === "owner_declared"
              ? DOC_TTL_MS
              : CATALOGUE_TTL_MS;
    evidence.expiresAt = now + ttl;
  }
  return {
    ...base,
    ...patch,
    evidence,
    pricing: { ...base.pricing, ...(patch.pricing || {}) },
  };
}

function effectiveStatus(record) {
  if (!record) return "UNKNOWN";
  const mode = record.billingMode;
  const elig = record.eligibility;
  const ver = record.verification;
  if (ver === "FAILED" && !FREE_BILLING.has(mode)) return "UNAVAILABLE";
  if (elig === "NOT_ELIGIBLE") return "UNAVAILABLE";
  if (elig === "EXHAUSTED") return "UNAVAILABLE";
  if (ver === "VERIFIED" && FREE_BILLING.has(mode) && elig === "RATE_LIMITED")
    return "FREE_RATE_LIMITED";
  if (ver === "VERIFIED" && elig === "ELIGIBLE") {
    if (mode === "ZERO_COST") return "VERIFIED_ZERO_COST";
    if (mode === "FREE_QUOTA") return "VERIFIED_FREE_QUOTA";
    if (mode === "FREE_CREDIT") return "VERIFIED_FREE_CREDIT";
  }
  if (mode === "PAID") return "PAID";
  if (mode === "UNKNOWN") return "UNKNOWN";
  // Unverified free-class evidence stays UNKNOWN at the coarse/effective layer.
  return "UNKNOWN";
}

function recordStale(record) {
  if (!record) return false;
  if (record.failureReason === "pricing_stale") return true;
  return record.evidence?.stale === true;
}

/** Official free evidence the owner can use before a live probe. */
function officialFreeUsable(record) {
  if (!record || recordStale(record) || !FREE_BILLING.has(record.billingMode)) return false;
  if (record.eligibility !== "ELIGIBLE" && record.eligibility !== "RATE_LIMITED") return false;
  const source = String(record.evidence?.source || "");
  return (
    source === "provider_pricing" ||
    source === "provider_free_plan" ||
    source === "provider_model_catalog" ||
    source === "provider_trial" ||
    source === "provider_router" ||
    source === "owner_declared" ||
    source === "live_probe" ||
    source === "local_runtime"
  );
}

function coarseAccess(record) {
  if (recordStale(record)) return "unknown";
  const status = effectiveStatus(record);
  if (status === "PAID") return "paid";
  if (
    status === "VERIFIED_ZERO_COST" ||
    status === "VERIFIED_FREE_QUOTA" ||
    status === "VERIFIED_FREE_CREDIT" ||
    status === "FREE_RATE_LIMITED"
  )
    return "free";
  // A catalogue list alone is not VERIFIED. Official free evidence is still
  // usable, and the record keeps verification UNVERIFIED until a probe.
  if (officialFreeUsable(record)) return "free";
  return "unknown";
}

/**
 * One model of one provider is free on official evidence right now (the per-model billing firewall of the voice lanes:
 * Gemini speech generation and Gemini Live). A model with no proof, a paid one, or a stale snapshot answers false, so
 * the caller asks for paid access instead. Never throws.
 */
function modelFreeOnEvidence(providerId, modelId, now = Date.now()) {
  const model = String(modelId || "").trim();
  if (!model) return false;
  try {
    return (
      coarseAccess(classifyModel({ providerId: String(providerId || ""), modelId: model }, now)) ===
      "free"
    );
  } catch {
    return false;
  }
}

/** Candidate for free-only *filtering* of a catalogue (not yet verified). */
function isFreeCandidate(record) {
  if (!record) return false;
  if (!FREE_BILLING.has(record.billingMode)) return false;
  return record.eligibility === "ELIGIBLE" || record.eligibility === "RATE_LIMITED";
}

/** May leave the machine under free-only. Unverified never qualifies. */
function isVerifiedFree(record) {
  const status = effectiveStatus(record);
  return (
    status === "VERIFIED_ZERO_COST" ||
    status === "VERIFIED_FREE_QUOTA" ||
    status === "VERIFIED_FREE_CREDIT"
  );
}

function isFreeOnlyEligible(record, { retryableLimit = false } = {}) {
  if (isVerifiedFree(record)) return true;
  if (retryableLimit && effectiveStatus(record) === "FREE_RATE_LIMITED") return true;
  if (!officialFreeUsable(record)) return false;
  if (record.eligibility === "RATE_LIMITED") return Boolean(retryableLimit);
  return record.eligibility === "ELIGIBLE";
}

function freeRank(record) {
  switch (effectiveStatus(record)) {
    case "VERIFIED_ZERO_COST":
      return 4;
    case "VERIFIED_FREE_QUOTA":
      return 3;
    case "VERIFIED_FREE_CREDIT":
      return 2;
    case "FREE_RATE_LIMITED":
      return 1;
    default:
      return 0;
  }
}

function readExistingRecord(model) {
  if (model?.accessRecord && typeof model.accessRecord === "object") return model.accessRecord;
  if (model?.meta?.accessRecord && typeof model.meta.accessRecord === "object")
    return model.meta.accessRecord;
  if (model?.access && typeof model.access === "object" && model.access.billingMode)
    return model.access;
  return null;
}

function groqIdMatch(modelId, listed) {
  const a = String(modelId || "").toLowerCase();
  const b = String(listed || "").toLowerCase();
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

const knowledgeOverlay = {};

function applyKnowledgeOverlay(patch) {
  if (!patch || typeof patch !== "object") return knowledgeOverlay;
  for (const [id, row] of Object.entries(patch)) {
    if (!row || typeof row !== "object") continue;
    knowledgeOverlay[id] = row;
  }
  return knowledgeOverlay;
}

function clearKnowledgeOverlay() {
  for (const key of Object.keys(knowledgeOverlay)) delete knowledgeOverlay[key];
}

function overlayTable(base, over, now) {
  if (!over || !(Number(over.checkedAt) > Number(base.checkedAt))) return base;
  const merged = { ...base, ...over, ttlMs: over.ttlMs || base.ttlMs || DOC_TTL_MS };
  if (over.priced == null && base.priced) merged.priced = base.priced;
  if (over.freeTierPrefixes == null && base.freeTierPrefixes)
    merged.freeTierPrefixes = base.freeTierPrefixes;
  if (over.ids == null && base.ids) merged.ids = base.ids;
  // The two halves of one page travel together: a new free list never meets an old "not free" list.
  if (over.freeTierPrefixes && !over.notFreeIds) merged.notFreeIds = [];
  if (!knowledgeFresh(merged, now)) return base;
  return merged;
}

function groqTable(now) {
  return overlayTable(GROQ_MODEL_PRICING, knowledgeOverlay.groq, now);
}

function groqPricedEntry(modelId, now) {
  const table = groqTable(now);
  if (!knowledgeFresh(table, now)) return null;
  const id = String(modelId || "").toLowerCase();
  const priced = table.priced || {};
  const hit = Object.keys(priced).find((item) => groqIdMatch(id, item));
  return hit ? { table, price: priced[hit] } : null;
}

function geminiFreeTierMatch(modelId, now) {
  const table = geminiTable(now);
  if (!knowledgeProof(table)) return false;
  const id = String(modelId || "")
    .toLowerCase()
    .replace(/^models\//, "");
  // Image-generation models (Nano Banana family) list Free Tier "Not
  // available" on the official pricing page, even though their id starts
  // with a Flash family prefix. Never let a prefix or the 3.x regex below
  // classify them as free.
  if (/-image(-|@|$)/.test(id) || id.startsWith("gemini-omni") || id.startsWith("veo-"))
    return false;
  if (id.startsWith("lyria-") || id.includes("nano-banana")) return false;
  // A dated, preview or "latest" form is the same model. Another word behind the id is another model with its own row.
  // Gemma has one row for the whole family, so any size of it counts.
  const sameModel = (item, whole) =>
    (item.startsWith("gemma-") ? /^-/ : /^(@|-(preview|latest|exp|\d))/).test(
      whole.slice(item.length),
    );
  const best = (list) =>
    (list || [])
      .filter((item) => id === item || (id.startsWith(item) && sameModel(item, id)))
      .reduce((longest, item) => Math.max(longest, item.length), 0);
  const free = best(table.freeTierPrefixes);
  return free > 0 && free > best(table.notFreeIds);
}

function geminiTable(now) {
  return overlayTable(GEMINI_FREE_TIER, knowledgeOverlay.gemini, now);
}

function liveMeta(id, base, now) {
  return overlayTable(base, knowledgeOverlay[id], now);
}

function pickHfZeroRoute(catalogue) {
  const list = Array.isArray(catalogue?.providers) ? catalogue.providers : [];
  for (const row of list) {
    if ((row?.status || "live") !== "live") continue;
    const pricing = cataloguePricing(row);
    if (zeroPrice(pricing)) return { row, pricing };
  }
  return null;
}

function candidateRank(record) {
  if (!record || !isFreeCandidate(record)) return 0;
  switch (record.billingMode) {
    case "ZERO_COST":
      return 4;
    case "FREE_QUOTA":
      return 3;
    case "FREE_CREDIT":
      return 2;
    default:
      return 0;
  }
}

function creditSourceOf(account) {
  if (!account || typeof account !== "object") return "UNKNOWN";
  const raw = String(account.creditSource || account.credit_source || account.balanceType || "")
    .trim()
    .toUpperCase();
  if (CREDIT_SOURCES.includes(raw)) return raw;
  if (account.trial === true || account.keyType === "trial" || account.key_type === "trial")
    return "TRIAL";
  if (account.promotional === true || account.grant === true || account.credit_type === "grant")
    return "GRANT";
  if (account.hfMonthlyCredits === true || account.monthlyCredits === true) return "GRANT";
  if (account.userFunded === true || account.prepaid === true || account.user_funded === true)
    return "USER_FUNDED";
  return "UNKNOWN";
}

function applyAccountCredits(record, account, now) {
  const remaining = parseMoney(
    account?.creditsRemaining ?? account?.credits ?? account?.limit_remaining ?? account?.balance,
  );
  if (remaining == null) return record;
  const source = creditSourceOf(account);
  const freeCredit = FREE_CREDIT_SOURCES.has(source);
  if (remaining > 0) {
    if (!freeCredit) {
      return makeRecord(
        {
          ...record,
          billingMode: record.billingMode === "ZERO_COST" ? "ZERO_COST" : "PAID",
          eligibility: "ELIGIBLE",
          creditSource: source,
          evidence: {
            source: "provider_account",
            checkedAt: now,
            expiresAt: null,
            confidence: Math.max(record.evidence?.confidence || 0, 0.55),
          },
        },
        now,
      );
    }
    return makeRecord(
      {
        ...record,
        billingMode:
          record.billingMode === "ZERO_COST"
            ? "ZERO_COST"
            : source === "TRIAL"
              ? "FREE_QUOTA"
              : "FREE_CREDIT",
        eligibility: "ELIGIBLE",
        creditSource: source,
        evidence: {
          source: "provider_account",
          checkedAt: now,
          expiresAt: null,
          confidence: Math.max(record.evidence?.confidence || 0, 0.6),
        },
      },
      now,
    );
  }
  if (!freeCredit) {
    return makeRecord(
      {
        ...record,
        billingMode: record.billingMode === "ZERO_COST" ? "ZERO_COST" : "PAID",
        eligibility: remaining === 0 ? "ELIGIBLE" : "UNKNOWN",
        creditSource: source,
        evidence: {
          source: "provider_account",
          checkedAt: now,
          expiresAt: null,
          confidence: 0.55,
        },
      },
      now,
    );
  }
  return makeRecord(
    {
      ...record,
      billingMode:
        record.billingMode === "ZERO_COST"
          ? "ZERO_COST"
          : source === "TRIAL"
            ? "FREE_QUOTA"
            : "FREE_CREDIT",
      eligibility: "EXHAUSTED",
      creditSource: source,
      evidence: {
        source: "provider_account",
        checkedAt: now,
        expiresAt: null,
        confidence: 0.7,
      },
    },
    now,
  );
}

function classifyLocal(now) {
  return makeRecord(
    {
      billingMode: "ZERO_COST",
      eligibility: "ELIGIBLE",
      verification: "VERIFIED",
      evidence: { source: "local_runtime", checkedAt: now, confidence: 1 },
    },
    now,
  );
}

function classifyOpenRouter(input, now) {
  const id = String(input.modelId || "");
  const pricing = cataloguePricing(input.catalogue);
  const freeName = looksFreeName(id);
  if (id === "openrouter/free" || id.toLowerCase() === "openrouter/free") {
    return makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: {
          source: "provider_router",
          checkedAt: now,
          confidence: 0.7,
        },
        pricing: { input: 0, output: 0, currency: "USD" },
      },
      now,
    );
  }
  if (zeroPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: {
          source: "provider_pricing",
          checkedAt: now,
          confidence: freeName ? 0.8 : 0.75,
        },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  if (paidPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.85 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  // `:free` is a signal only. Without catalogue prices this stays UNKNOWN.
  return makeRecord(
    {
      billingMode: "UNKNOWN",
      eligibility: "UNKNOWN",
      verification: "UNVERIFIED",
      evidence: {
        source: freeName ? "provider_model_catalog" : "provider_model_catalog",
        checkedAt: now,
        confidence: freeName ? 0.2 : 0,
      },
    },
    now,
  );
}

const groqFreePlan = (now) => overlayTable(GROQ_FREE_PLAN, knowledgeOverlay["groq-limits"], now);

function groqFreeLimits(modelId, now) {
  const table = groqFreePlan(now);
  if (!knowledgeProof(table)) return null;
  const hit = (table.ids || []).find((item) => groqIdMatch(modelId, item));
  return hit ? table.limits?.[hit] || {} : null;
}

/**
 * The plan a Groq key is on, read from the limits header of one of its own answers: `x-ratelimit-limit-requests` is the
 * daily request limit of that model. The published free limit (or less) is the Free plan, more is a billed one, and
 * no header or an unlisted model says nothing.
 */
function groqPlanFromHeaders(modelId, headers, now = Date.now()) {
  const perDay = Number(parseRateLimitHeaders(headers)?.limitRequests);
  const free = Number(groqFreeLimits(modelId, now)?.requestsPerDay);
  if (!(perDay > 0) || !(free > 0)) return null;
  return perDay <= free ? "free" : "developer";
}

const groqAccountPlan = (input) =>
  String(input.account?.plan || input.account?.tier || "").toLowerCase();

function groqDeveloperAccount(input) {
  const plan = groqAccountPlan(input);
  return input.declaredAccess === "paid" || plan === "developer" || plan === "paid";
}

function classifyGroqTable(input, now) {
  const id = String(input.modelId || "");
  const table = groqTable(now);
  const listed = groqPricedEntry(id, now);
  const developerPrice = listed
    ? {
        input: listed.price.input,
        output: listed.price.output,
        currency: "USD",
        source: table.source,
        native: { unit: listed.price.unit, developerPlan: true },
      }
    : null;
  const freeLimits = groqFreeLimits(id, now);
  const plan = groqFreePlan(now);
  if (freeLimits && groqAccountPlan(input) === "free" && !groqDeveloperAccount(input)) {
    return makeRecord(
      {
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: {
          source: "provider_free_plan",
          checkedAt: plan.checkedAt,
          expiresAt: plan.checkedAt + plan.ttlMs,
          confidence: 0.85,
        },
        pricing: developerPrice || {
          input: 0,
          output: 0,
          currency: "USD",
          source: plan.source,
        },
      },
      now,
    );
  }
  if (listed && paidPrice(listed.price)) {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: {
          // A header of this key's own answer said it is billed: the owner's "free plan" word no longer fits it.
          source: groqDeveloperAccount(input) ? "provider_account" : "provider_pricing",
          checkedAt: table.checkedAt,
          expiresAt: table.checkedAt + table.ttlMs,
          confidence: 0.8,
        },
        pricing: developerPrice,
      },
      now,
    );
  }
  return makeRecord(
    {
      billingMode: "UNKNOWN",
      eligibility: "UNKNOWN",
      verification: "UNVERIFIED",
      evidence: { source: "provider_pricing", checkedAt: table.checkedAt, confidence: 0.4 },
    },
    now,
  );
}

function classifyGroq(input, now) {
  const table = groqTable(now);
  const record = classifyGroqTable(input, now);
  if (knowledgeFresh(table, now)) return record;
  // Only the free-plan list is proof that outlives its refresh date.
  return cachedFreeOrStale(
    table,
    now,
    record.evidence?.source === "provider_free_plan" ? record : null,
  );
}

function classifyGeminiTable(input, now) {
  const projectPaid =
    input.account?.projectTier === "paid" ||
    input.account?.billingEnabled === true ||
    input.declaredAccess === "paid";
  // The owner-facing provider tier is a routing preference, not project
  // entitlement evidence. Only provider/account evidence may prove Free Tier.
  const projectFree = input.account?.projectTier === "free";
  const table = geminiTable(now);
  const inTable = geminiFreeTierMatch(input.modelId, now);
  if (projectPaid) {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_account", checkedAt: now, confidence: 0.7 },
      },
      now,
    );
  }
  // The pricing page is the free-tier evidence. A paid project or an owner
  // declaration of paid access overrides it. A missing project tier does not.
  if (inTable) {
    return makeRecord(
      {
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: {
          source: "provider_pricing",
          checkedAt: table.checkedAt,
          expiresAt: table.checkedAt + table.ttlMs,
          confidence: projectFree ? 0.85 : 0.75,
        },
      },
      now,
    );
  }
  return makeRecord(
    {
      billingMode: "UNKNOWN",
      eligibility: "UNKNOWN",
      verification: "UNVERIFIED",
      evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.2 },
    },
    now,
  );
}

function classifyGemini(input, now) {
  const table = geminiTable(now);
  const record = classifyGeminiTable(input, now);
  if (knowledgeFresh(table, now)) return record;
  return cachedFreeOrStale(
    table,
    now,
    record.evidence?.source === "provider_pricing" && FREE_BILLING.has(record.billingMode)
      ? record
      : null,
  );
}

function classifyHuggingFace(input, now) {
  const customKey = Boolean(input.customEndpoint || input.account?.customProviderKey);
  const zero = pickHfZeroRoute(input.catalogue);
  if (zero && !customKey) {
    return makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.75 },
        pricing: { ...zero.pricing, currency: "USD" },
      },
      now,
    );
  }
  // The router list prices each live provider route. A model with routes and no
  // free one is priced at its cheapest route.
  const routes = (Array.isArray(input.catalogue?.providers) ? input.catalogue.providers : [])
    .filter((item) => (item?.status || "live") === "live")
    .map((item) => cataloguePricing(item))
    .filter((price) => paidPrice(price));
  const cheapest = routes.sort((a, b) => Number(a.input || 0) - Number(b.input || 0))[0];
  const pricing = cheapest || cataloguePricing(input.catalogue);
  if (paidPrice(pricing) || customKey) {
    const basePaid = makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.7 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
    if (customKey) return basePaid;
    return applyAccountCredits(basePaid, input.account, now);
  }
  if (input.account && parseMoney(input.account.creditsRemaining ?? input.account.credits) > 0) {
    return applyAccountCredits(makeRecord({ billingMode: "UNKNOWN" }, now), input.account, now);
  }
  return makeRecord(
    {
      billingMode: "UNKNOWN",
      eligibility: "UNKNOWN",
      verification: "UNVERIFIED",
      evidence: { source: "provider_model_catalog", checkedAt: now, confidence: 0.1 },
    },
    now,
  );
}

function classifyCohere(input, now) {
  const trial = input.account?.keyType === "trial" || input.account?.trial === true;
  const production =
    input.account?.keyType === "production" ||
    input.account?.trial === false ||
    input.declaredAccess === "paid";
  const pricing = cataloguePricing(input.catalogue);
  if (zeroPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.8 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  if (trial && !production) {
    return makeRecord(
      {
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_trial", checkedAt: now, confidence: 0.65 },
      },
      now,
    );
  }
  if (production) {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_account", checkedAt: now, confidence: 0.7 },
      },
      now,
    );
  }
  return makeRecord(
    {
      billingMode: "UNKNOWN",
      eligibility: "UNKNOWN",
      verification: "UNVERIFIED",
      evidence: { source: "provider_account", checkedAt: now, confidence: 0.15 },
    },
    now,
  );
}

/** The price row of an API id, dated forms included (`claude-haiku-4-5-20251001`): the longest listed id wins. */
function pricedEntry(priced, modelId) {
  const id = String(modelId || "")
    .toLowerCase()
    .replace(/^models\//, "");
  const hit = Object.keys(priced || {})
    .filter(
      (item) => id === item || (id.startsWith(`${item}-`) && /^-\d/.test(id.slice(item.length))),
    )
    .sort((a, b) => b.length - a.length)[0];
  return hit ? priced[hit] : null;
}

/** Catalogues that send dollars per single token; every other catalogue price has a unit FRIDAY does not assume. */
const PER_TOKEN_CATALOGUES = new Set(["openrouter", "vercel", "aigateway"]);

/**
 * What one million tokens of a cloud model cost, `{ input, output }` in dollars, or null when no official table or
 * catalogue with a known unit says it. For the owner's spending cap: null is "unknown", and unknown is never 0. The
 * standard rate counts, so a cached or batched call is over-counted, never under-counted.
 */
function usdPerMillion(model = {}, now = Date.now()) {
  if (!model || typeof model !== "object" || isLocalModel(model)) return null;
  // A key at an address of the owner's own is billed by whoever runs it, whatever the provider's page says.
  if (model.meta?.customEndpoint) return null;
  const rawId = String(model.id || "");
  const providerId = String(
    model.meta?.providerId || model.providerId || (rawId.includes(":") ? rawId.split(":")[0] : ""),
  ).toLowerCase();
  const modelId = String(
    model.meta?.modelName ||
      model.providerModelId ||
      (rawId.includes(":") ? rawId.slice(rawId.indexOf(":") + 1) : rawId),
  );
  let row = null;
  if (providerId === "groq") {
    const priced = groqTable(now).priced || {};
    row = priced[Object.keys(priced).find((item) => groqIdMatch(modelId, item))];
  } else if (providerId === "gemini") row = pricedEntry(geminiTable(now).priced, modelId);
  else if (METERED_API_DEFAULT[providerId])
    row = pricedEntry(liveMeta(providerId, METERED_API_DEFAULT[providerId], now).priced, modelId);
  else if (PER_TOKEN_CATALOGUES.has(providerId)) {
    const price = readExistingRecord(model)?.pricing || cataloguePricing(model.catalogue || model);
    // A fee per call or per picture stands beside the token price there: the tokens alone would understate it.
    const perCall = ["request", "request_price"].some((key) => parseMoney(price.native?.[key]) > 0);
    if (!perCall && price.input != null && price.output != null) {
      row = { input: price.input * 1e6, output: price.output * 1e6, unit: "per_1m_tokens" };
    }
  }
  if (!row || row.unit !== "per_1m_tokens" || row.input == null || row.output == null) return null;
  return { input: Number(row.input), output: Number(row.output) };
}

function classifyMeteredDefault(providerId, input, now) {
  const meta = liveMeta(providerId, METERED_API_DEFAULT[providerId], now);
  const pricing = cataloguePricing(input.catalogue);
  if (zeroPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.8 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  if (paidPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.85 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  if (!knowledgeFresh(meta, now)) return staleUnknown(meta, now);
  const listed = pricedEntry(meta.priced, input.modelId);
  return makeRecord(
    {
      billingMode: "PAID",
      eligibility: "ELIGIBLE",
      verification: "UNVERIFIED",
      evidence: {
        source: "provider_pricing",
        checkedAt: meta.checkedAt,
        expiresAt: meta.checkedAt + meta.ttlMs,
        confidence: 0.7,
      },
      pricing: listed
        ? {
            input: listed.input,
            output: listed.output,
            currency: "USD",
            source: meta.source,
            native: { unit: listed.unit },
          }
        : { ...pricing, source: meta.source },
    },
    now,
  );
}

function classifyCreditProvider(input, now, { zeroMeansZero = true } = {}) {
  const pricing = cataloguePricing(input.catalogue);
  if (zeroMeansZero && zeroPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.8 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  if (
    paidPrice(pricing) &&
    !(parseMoney(input.account?.creditsRemaining ?? input.account?.credits) > 0)
  ) {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.75 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  if (input.account)
    return applyAccountCredits(makeRecord({ billingMode: "UNKNOWN" }, now), input.account, now);
  return makeRecord(
    {
      billingMode: "UNKNOWN",
      eligibility: "UNKNOWN",
      verification: "UNVERIFIED",
      evidence: { source: "provider_account", checkedAt: now, confidence: 0.1 },
    },
    now,
  );
}

function nvidiaCatalogueRow(catalogue) {
  if (!catalogue || typeof catalogue !== "object") return false;
  // classifyAccess falls back to the model record. That record is not a
  // GET /v1/models row, so a random probe id stays unknown.
  if (catalogue.meta && typeof catalogue.meta === "object") return false;
  const id = String(catalogue.id || "");
  return Boolean(id) && !id.includes(":");
}

function classifyNvidia(input, now) {
  if (input.customEndpoint || isLocalEndpoint(input.endpoint)) {
    return classifyLocal(now);
  }
  const pricing = cataloguePricing(input.catalogue);
  if (zeroPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.7 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  if (input.catalogue?.free === true || input.catalogue?.is_free === true) {
    return makeRecord(
      {
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_model_catalog", checkedAt: now, confidence: 0.65 },
      },
      now,
    );
  }
  if (paidPrice(pricing) || input.declaredAccess === "paid") {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.7 },
        pricing: { ...pricing, currency: "USD" },
      },
      now,
    );
  }
  const nvidia = liveMeta("nvidia", NVIDIA_FREE_TRIAL, now);
  if (!knowledgeProof(nvidia)) return staleUnknown(nvidia, now, "provider_free_plan");
  if (!nvidiaCatalogueRow(input.catalogue)) {
    return makeRecord(
      {
        billingMode: "UNKNOWN",
        eligibility: "UNKNOWN",
        verification: "UNVERIFIED",
        evidence: {
          source: "provider_free_plan",
          checkedAt: nvidia.checkedAt,
          confidence: 0,
        },
      },
      now,
    );
  }
  const trial = makeRecord(
    {
      billingMode: "FREE_QUOTA",
      eligibility: "ELIGIBLE",
      verification: "UNVERIFIED",
      evidence: {
        source: "provider_free_plan",
        checkedAt: nvidia.checkedAt,
        expiresAt: nvidia.checkedAt + nvidia.ttlMs,
        confidence: 0.7,
      },
    },
    now,
  );
  return knowledgeFresh(nvidia, now)
    ? trial
    : cachedFreeOrStale(nvidia, now, trial, "provider_free_plan");
}

function zhipuTable(now) {
  return liveMeta("zhipu", ZHIPU_FREE_IDS, now);
}

function zhipuFreeMatch(modelId, now) {
  const table = zhipuTable(now);
  if (!knowledgeProof(table)) return false;
  const id = String(modelId || "")
    .toLowerCase()
    .replace(/^models\//, "");
  return table.ids.includes(id);
}

function classifyZhipu(input, now) {
  const table = zhipuTable(now);
  if (!knowledgeProof(table) && !cataloguePricing(input.catalogue)) {
    return staleUnknown(table, now, "provider_free_plan");
  }
  if (zhipuFreeMatch(input.modelId, now) && input.declaredAccess !== "paid") {
    const free = makeRecord(
      {
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: {
          source: "provider_free_plan",
          checkedAt: table.checkedAt,
          expiresAt: table.checkedAt + table.ttlMs,
          confidence: 0.8,
        },
        pricing: { input: 0, output: 0, currency: "USD", source: table.source },
      },
      now,
    );
    return knowledgeFresh(table, now)
      ? free
      : cachedFreeOrStale(table, now, free, "provider_free_plan");
  }
  if (!knowledgeFresh(table, now) && !cataloguePricing(input.catalogue)) {
    return staleUnknown(table, now, "provider_free_plan");
  }
  // A model the page prices is paid, not unknown. Only a page read inside its time may say so.
  const priced = knowledgeFresh(table, now) ? pricedEntry(table.priced, input.modelId) : null;
  const record = classifyCreditProvider(input, now);
  if (record.billingMode !== "UNKNOWN" || !priced || !(priced.input > 0 || priced.output > 0))
    return record;
  return makeRecord(
    {
      billingMode: "PAID",
      eligibility: "ELIGIBLE",
      verification: "UNVERIFIED",
      evidence: {
        source: "provider_pricing",
        checkedAt: table.checkedAt,
        expiresAt: table.checkedAt + table.ttlMs,
        confidence: 0.8,
      },
      pricing: {
        input: priced.input,
        output: priced.output,
        currency: "USD",
        source: table.source,
        native: { unit: priced.unit },
      },
    },
    now,
  );
}

function classifyMistral(input, now) {
  const pricing = cataloguePricing(input.catalogue);
  if (zeroPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.8 },
        pricing: { ...pricing, currency: "USD", source: "provider_pricing" },
      },
      now,
    );
  }
  if (input.catalogue?.labs === true || input.catalogue?.free_labs === true) {
    const expiresAt = parseMoney(input.catalogue?.expiresAt) || now + 24 * 60 * 60 * 1000;
    if (expiresAt <= now) {
      return makeRecord(
        {
          billingMode: "PAID",
          eligibility: "ELIGIBLE",
          verification: "UNVERIFIED",
          evidence: { source: "provider_trial", checkedAt: now, expiresAt, confidence: 0.5 },
        },
        now,
      );
    }
    return makeRecord(
      {
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_trial", checkedAt: now, expiresAt, confidence: 0.5 },
      },
      now,
    );
  }
  if (paidPrice(pricing)) {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { source: "provider_pricing", checkedAt: now, confidence: 0.75 },
        pricing: { ...pricing, currency: "USD", source: "provider_pricing" },
      },
      now,
    );
  }
  const mistral = liveMeta("mistral", MISTRAL_API_PRICING, now);
  const id = String(input.modelId || "").toLowerCase();
  const mistralZero = (mistral.zeroCostIds || []).some((item) => item === id);
  if (!knowledgeFresh(mistral, now)) {
    if (!mistralZero) return staleUnknown(mistral, now);
  }
  if (mistralZero) {
    const zero = makeRecord(
      {
        billingMode: "ZERO_COST",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: {
          source: "provider_pricing",
          checkedAt: mistral.checkedAt,
          expiresAt: mistral.checkedAt + mistral.ttlMs,
          confidence: 0.7,
        },
        pricing: { input: 0, output: 0, currency: "USD", source: mistral.source },
      },
      now,
    );
    return knowledgeFresh(mistral, now) ? zero : cachedFreeOrStale(mistral, now, zero);
  }
  return makeRecord(
    {
      billingMode: "PAID",
      eligibility: "ELIGIBLE",
      verification: "UNVERIFIED",
      evidence: {
        source: "provider_pricing",
        checkedAt: mistral.checkedAt,
        expiresAt: mistral.checkedAt + mistral.ttlMs,
        confidence: 0.7,
      },
      pricing: { ...pricing, currency: "USD", source: mistral.source },
    },
    now,
  );
}

const EVIDENCE_AT = Date.parse("2026-10-08T00:00:00.000Z");

const PROVIDER_EVIDENCE = {
  cerebras: {
    sourceUrl: "https://inference-docs.cerebras.ai/support/rate-limits",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse: "Promotional credit only. No always-free model list.",
  },
  sambanova: {
    sourceUrl: "https://cloud.sambanova.ai/",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse: "No free model list was verified on 2026-10-08.",
  },
  together: {
    sourceUrl: "https://www.together.ai/pricing",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse: "A zero catalogue price is the evidence.",
  },
  fireworks: {
    sourceUrl: "https://docs.fireworks.ai/guides/pricing",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse: "Trial credit is not a permanent free model.",
  },
  xai: {
    sourceUrl: "https://docs.x.ai/docs/models",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse: "Published token prices are paid.",
  },
  moonshot: {
    sourceUrl: "https://platform.moonshot.ai/",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse: "No always-free model list was verified.",
  },
  nebius: {
    sourceUrl: "https://docs.tokenfactory.nebius.com/other-capabilities/billing-new",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse:
      "A new account gets a short trial credit and must add a card. That credit is not a free model list.",
  },
  deepinfra: {
    sourceUrl: "https://deepinfra.com/pricing",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse: "A zero catalogue price is the evidence.",
  },
  siliconflow: {
    sourceUrl: "https://docs.siliconflow.com/en/userguide/rate-limits/rate-limit-and-upgradation",
    checkedAt: EVIDENCE_AT,
    prefixPaid: "Pro/",
    freeIds: [],
    dataUse: "Free models are billed at zero after identity verification. Prompts may be logged.",
  },
  hyperbolic: {
    sourceUrl: "https://docs.hyperbolic.xyz/",
    checkedAt: EVIDENCE_AT,
    freeIds: [],
    dataUse: "No free inference tier was verified.",
  },
  github: {
    sourceUrl: "https://github.blog/changelog/2026-07-30-github-models-is-now-retired/",
    checkedAt: EVIDENCE_AT,
    retired: true,
    freeIds: [],
    dataUse: "Retired on 2026-07-30. Do not send prompts.",
  },
};

function classifyDocumented(providerId, input, now) {
  const spec = PROVIDER_EVIDENCE[providerId];
  if (!spec) return classifyCreditProvider(input, now);
  const id = String(input.modelId || input.model?.id || input.catalogue?.id || "");
  const evidence = {
    source: "provider_docs",
    sourceUrl: spec.sourceUrl,
    checkedAt: spec.checkedAt,
    confidence: 0.8,
    dataUse: spec.dataUse,
  };
  if (spec.retired) {
    return makeRecord(
      {
        billingMode: "UNKNOWN",
        eligibility: "NOT_ELIGIBLE",
        verification: "UNVERIFIED",
        evidence,
      },
      now,
    );
  }
  if ((spec.prefixPaid && id.startsWith(spec.prefixPaid)) || (spec.paidIds || []).includes(id)) {
    return makeRecord(
      {
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence,
      },
      now,
    );
  }
  let record = classifyCreditProvider(input, now);
  if (
    record.billingMode === "UNKNOWN" &&
    (spec.freeIds || []).includes(id) &&
    knowledgeProof({ checkedAt: spec.checkedAt })
  ) {
    record = makeRecord(
      {
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        verification: "UNVERIFIED",
        evidence: { ...evidence, source: "provider_free_plan" },
      },
      now,
    );
    if (input.account) record = applyAccountCredits(record, input.account, now);
    if (!knowledgeFresh({ checkedAt: spec.checkedAt, ttlMs: DOC_TTL_MS }, now)) {
      record = cachedFreeOrStale({ checkedAt: spec.checkedAt }, now, record, "provider_docs");
    }
  }
  record.evidence = {
    ...record.evidence,
    sourceUrl: record.evidence.sourceUrl || spec.sourceUrl,
    dataUse: record.evidence.dataUse || spec.dataUse,
  };
  return record;
}

function classifyCloudflare(input, now) {
  const table = overlayTable(CLOUDFLARE_FREE, knowledgeOverlay.cloudflare, now);
  const id = String(input.modelId || "").toLowerCase();
  const has = (list) => (list || []).some((item) => item.toLowerCase() === id);
  const evidence = {
    source: "provider_free_plan",
    sourceUrl: table.source,
    checkedAt: table.checkedAt,
    expiresAt: table.checkedAt + table.ttlMs,
    confidence: 0.8,
    dataUse:
      "Free allocation is 10,000 Neurons a day. On the Workers Free plan a call past it fails; Workers Paid bills it.",
  };
  const make = (billingMode, eligibility = "ELIGIBLE", patch = {}) =>
    makeRecord({ billingMode, eligibility, verification: "UNVERIFIED", evidence, ...patch }, now);
  if (
    has(table.paidIds) ||
    input.declaredAccess === "paid" ||
    input.account?.projectTier === "paid"
  )
    return make("PAID");
  if (!knowledgeProof(table) || !has(table.ids)) return make("UNKNOWN", "UNKNOWN");
  const free = make("FREE_QUOTA");
  return knowledgeFresh(table, now)
    ? free
    : cachedFreeOrStale(table, now, free, "provider_free_plan");
}

const ADAPTERS = {
  openrouter: classifyOpenRouter,
  groq: classifyGroq,
  gemini: classifyGemini,
  huggingface: classifyHuggingFace,
  cohere: classifyCohere,
  nvidia: classifyNvidia,
  mistral: classifyMistral,
  cerebras: (input, now) => classifyDocumented("cerebras", input, now),
  fireworks: (input, now) => classifyDocumented("fireworks", input, now),
  sambanova: (input, now) => classifyDocumented("sambanova", input, now),
  moonshot: (input, now) => classifyDocumented("moonshot", input, now),
  zhipu: classifyZhipu,
  together: (input, now) => classifyDocumented("together", input, now),
  xai: (input, now) => classifyDocumented("xai", input, now),
  nebius: (input, now) => classifyDocumented("nebius", input, now),
  deepinfra: (input, now) => classifyDocumented("deepinfra", input, now),
  siliconflow: (input, now) => classifyDocumented("siliconflow", input, now),
  hyperbolic: (input, now) => classifyDocumented("hyperbolic", input, now),
  github: (input, now) => classifyDocumented("github", input, now),
  cloudflare: classifyCloudflare,
  openai: (input, now) => classifyMeteredDefault("openai", input, now),
  anthropic: (input, now) => classifyMeteredDefault("anthropic", input, now),
  deepseek: (input, now) => classifyMeteredDefault("deepseek", input, now),
  perplexity: (input, now) => classifyMeteredDefault("perplexity", input, now),
};

function fitsQuota({ limit, used, need, headroom } = {}) {
  const cap = Number(limit);
  if (!Number.isFinite(cap)) return false;
  const spent = Number(used) || 0;
  const want = Number(need) || 0;
  const reserve = Number(headroom) || 0;
  return spent + want + reserve <= cap;
}

function refreshFreeKnowledge(previous, fetchResult) {
  const prior = previous && typeof previous === "object" ? previous : { models: [] };
  const models = Array.isArray(prior.models) ? prior.models : [];
  const parsed = fetchResult && fetchResult.ok === true ? fetchResult.parsed : null;
  if (!Array.isArray(parsed)) {
    return { kept: true, models, diff: { added: [], removed: [] }, reason: "kept-last-good" };
  }
  const before = new Set(models.map((row) => (typeof row === "string" ? row : row.id)));
  const after = new Set(parsed.map((row) => (typeof row === "string" ? row : row.id)));
  return {
    kept: false,
    models: parsed,
    diff: {
      added: [...after].filter((id) => id && !before.has(id)),
      removed: [...before].filter((id) => id && !after.has(id)),
    },
    reason: "parsed",
  };
}

function cloudAllowed(privacy) {
  const tier = String(privacy || "standard").toLowerCase();
  return tier !== "sensitive" && tier !== "private";
}

function scheduleFreeRefresh(enabled) {
  return { download: Boolean(enabled), blockStartup: false, optIn: true };
}

function parseRateLimitHeaders(headers) {
  if (!headers || typeof headers !== "object") return null;
  const get = (name) => {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? headers[key] : null;
  };
  const num = (name) => {
    const v = parseMoney(get(name));
    return v;
  };
  const remainingReq =
    num("x-ratelimit-remaining-requests") ?? num("anthropic-ratelimit-requests-remaining");
  const remainingTok =
    num("x-ratelimit-remaining-tokens") ?? num("anthropic-ratelimit-tokens-remaining");
  const limitReq = num("x-ratelimit-limit-requests") ?? num("anthropic-ratelimit-requests-limit");
  const limitTok = num("x-ratelimit-limit-tokens") ?? num("anthropic-ratelimit-tokens-limit");
  const retryAfter =
    get("retry-after") ||
    get("x-ratelimit-reset-requests") ||
    get("anthropic-ratelimit-requests-reset");
  if (
    remainingReq == null &&
    remainingTok == null &&
    limitReq == null &&
    limitTok == null &&
    !retryAfter
  )
    return null;
  return {
    remainingRequests: remainingReq,
    remainingTokens: remainingTok,
    limitRequests: limitReq,
    limitTokens: limitTok,
    retryAfter: retryAfter || null,
  };
}

/** Quota copied off headers the provider already sent. This does not call out. */
function quotaMeter(headers) {
  const parsed = parseRateLimitHeaders(headers);
  if (!parsed) return null;
  return { ...parsed, source: "response-headers" };
}

function classifyProbeFailure(probe = {}) {
  const status = Number(probe.status || 0);
  const text = String(probe.error || probe.message || probe.body || "").toLowerCase();
  if (status === 429 || /rate limit|too many requests/.test(text)) {
    if (/quota|insufficient_quota|credit|balance/.test(text)) return "exhausted";
    return "rate_limited";
  }
  if (status === 402 || /payment required|billing/.test(text)) return "billing";
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "unavailable";
  if (status === 408 || /timeout|timed out|deadline/.test(text)) return "timeout";
  if (/context.{0,20}(length|window|overflow|maximum)|too many tokens/.test(text))
    return "context_overflow";
  if (/stream.{0,20}(failed|failure|closed|reset|invalid)/.test(text)) return "stream_failure";
  if (status >= 500) return "provider_outage";
  if (/dns|enotfound|econnrefused|network|socket|name resolution/.test(text))
    return "network_failure";
  return "failed";
}

function applyProbe(record, probe, now = Date.now()) {
  const current = record && typeof record === "object" ? record : DEFAULT_RECORD();
  if (!probe) return current;
  const rateLimits = parseRateLimitHeaders(probe.headers) || current.rateLimits;
  if (probe.ok && String(probe.response || "").trim()) {
    const remaining =
      rateLimits &&
      ((rateLimits.remainingRequests != null && rateLimits.remainingRequests <= 0) ||
        (rateLimits.remainingTokens != null && rateLimits.remainingTokens <= 0));
    return makeRecord(
      {
        ...current,
        eligibility: remaining ? "RATE_LIMITED" : "ELIGIBLE",
        verification: "VERIFIED",
        rateLimits,
        liveProbe: {
          chatVerified: true,
          streamVerified: probe.streamed === true,
          status: Number(probe.status || 200),
          checkedAt: now,
          latencyMs: probe.latencyMs ?? null,
          streamFailure: probe.streamError || null,
        },
        failureReason: null,
        evidence: {
          source: "live_probe",
          checkedAt: now,
          expiresAt: now + 30 * 60 * 1000,
          confidence: 0.95,
        },
      },
      now,
    );
  }
  const kind = classifyProbeFailure(probe);
  if (kind === "rate_limited") {
    return makeRecord(
      {
        ...current,
        eligibility: "RATE_LIMITED",
        verification: current.verification === "VERIFIED" ? "VERIFIED" : "UNVERIFIED",
        rateLimits,
        failureReason: kind,
        evidence: { source: "live_probe", checkedAt: now, confidence: 0.8 },
      },
      now,
    );
  }
  if (kind === "exhausted") {
    return makeRecord(
      {
        ...current,
        eligibility: "EXHAUSTED",
        verification: "FAILED",
        rateLimits,
        failureReason: kind,
        evidence: { source: "live_probe", checkedAt: now, confidence: 0.85 },
      },
      now,
    );
  }
  if (kind === "billing") {
    return makeRecord(
      {
        ...current,
        eligibility: "NOT_ELIGIBLE",
        verification: "FAILED",
        failureReason: kind,
        evidence: { source: "live_probe", checkedAt: now, confidence: 0.85 },
      },
      now,
    );
  }
  return makeRecord(
    {
      ...current,
      verification: "FAILED",
      failureReason: kind,
      liveProbe: {
        chatVerified: false,
        streamVerified: false,
        status: Number(probe.status || 0),
        checkedAt: now,
        latencyMs: probe.latencyMs ?? null,
        streamFailure: probe.streamError || null,
      },
      evidence: { source: "live_probe", checkedAt: now, confidence: 0.5 },
    },
    now,
  );
}

function classifyModel(input = {}, now = Date.now()) {
  const existing = readExistingRecord(input);
  if (existing && input.probe) return applyProbe(existing, input.probe, now);
  if (existing && !input.reclassify) return existing;

  if (
    isLocalModel(input) ||
    isLocalModel({ kind: input.kind, provider: input.providerId, endpoint: input.endpoint })
  ) {
    const local = classifyLocal(now);
    return input.probe ? applyProbe(local, input.probe, now) : local;
  }

  const providerId = String(input.providerId || input.provider || "").toLowerCase();
  const adapter = ADAPTERS[providerId];
  let record = adapter
    ? adapter(input, now)
    : makeRecord(
        {
          billingMode: "UNKNOWN",
          eligibility: "UNKNOWN",
          verification: "UNVERIFIED",
          evidence: { source: "provider_model_catalog", checkedAt: now, confidence: 0 },
        },
        now,
      );
  record = applyOwnerDeclaration(record, input.ownerDeclaration, now, providerId);
  if (input.probe) record = applyProbe(record, input.probe, now);
  return record;
}

/**
 * Owner-declared evidence. A provider "this key is on the free tier" promotes
 * UNKNOWN only — a published PAID price stays PAID. A per-model mark free or
 * mark paid is stored as owner_declared and is shown as the owner's word.
 */
/**
 * Providers whose Free plan has no payment method behind it, so a request past
 * its limits is refused, not billed. When the owner says this key is on that plan,
 * the provider's published developer-plan prices do not apply to it. Groq is the
 * one built in: its pricing table lists the Developer plan.
 */
const FREE_PLAN_HAS_NO_BILLING = new Set(["groq"]);

function applyOwnerDeclaration(record, declaration, now, providerId = "") {
  if (!declaration || typeof declaration !== "object") return record;
  const mark =
    declaration.model === "free" || declaration.model === "paid" ? declaration.model : null;
  if (mark === "paid") {
    return makeRecord(
      {
        ...record,
        billingMode: "PAID",
        eligibility: "ELIGIBLE",
        failureReason: null,
        evidence: { source: "owner_declared", checkedAt: now, confidence: 0.9 },
      },
      now,
    );
  }
  if (mark === "free") {
    return makeRecord(
      {
        ...record,
        billingMode: record.billingMode === "ZERO_COST" ? "ZERO_COST" : "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        // The owner's word replaces a stale-snapshot verdict. It must not keep
        // "pricing_stale" and stay blocked after the owner marked it free.
        failureReason: null,
        evidence: { source: "owner_declared", checkedAt: now, confidence: 0.9 },
      },
      now,
    );
  }
  if (
    declaration.providerFreeTier === true &&
    record.billingMode === "PAID" &&
    record.evidence?.source !== "provider_account" &&
    FREE_PLAN_HAS_NO_BILLING.has(String(providerId))
  ) {
    return makeRecord(
      {
        ...record,
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        failureReason: null,
        evidence: { source: "owner_declared", checkedAt: now, confidence: 0.6 },
      },
      now,
    );
  }
  if (declaration.providerFreeTier === true && record.billingMode === "UNKNOWN") {
    return makeRecord(
      {
        ...record,
        billingMode: "FREE_QUOTA",
        eligibility: "ELIGIBLE",
        evidence: { source: "owner_declared", checkedAt: now, confidence: 0.6 },
      },
      now,
    );
  }
  return record;
}

/**
 * Coarse free/paid/unknown for existing callers.
 * A pre-stamped coarse `access` string is honoured only when it came from
 * this classifier (accessRecord present) — never as a name heuristic.
 */
function classifyAccess(model = {}, now = Date.now()) {
  if (isLocalModel(model)) return "free";
  const existing = readExistingRecord(model);
  if (existing) return coarseAccess(existing);
  const record = classifyModel(
    {
      providerId: model.meta?.providerId || model.provider,
      provider: model.provider,
      modelId: model.meta?.modelName || model.id,
      kind: model.meta?.kind || model.type || model.kind,
      catalogue: model.catalogue || model.meta?.catalogue || model,
      account: model.account || model.meta?.account,
      declaredAccess: model.meta?.declaredAccess,
      ownerDeclaration: model.ownerDeclaration || model.meta?.ownerDeclaration,
      customEndpoint: model.meta?.customEndpoint,
      endpoint: model.endpoint || model.meta?.endpoint,
      probe: model.probe || model.meta?.probe,
      accessRecord: existing,
    },
    now,
  );
  return coarseAccess(record);
}

function accessOf(model = {}, now = Date.now()) {
  const existing = readExistingRecord(model);
  if (existing) return existing;
  if (isLocalModel(model)) return classifyLocal(now);
  return classifyModel(
    {
      providerId: model.meta?.providerId || model.provider,
      provider: model.provider,
      modelId: model.meta?.modelName || model.id,
      kind: model.meta?.kind || model.type || model.kind,
      catalogue: model.catalogue || model.meta?.catalogue || model,
      account: model.account || model.meta?.account,
      declaredAccess: model.meta?.declaredAccess,
      ownerDeclaration: model.ownerDeclaration || model.meta?.ownerDeclaration,
      customEndpoint: model.meta?.customEndpoint,
      endpoint: model.endpoint || model.meta?.endpoint,
      probe: model.probe || model.meta?.probe,
    },
    now,
  );
}

/**
 * Owner's per-provider tier filter. Fail closed: free never returns the
 * leftover catalogue when nothing qualifies.
 */
function filterByTier(models, tier, providerId = null) {
  const list = Array.isArray(models) ? models : [];
  if (tier !== "free" && tier !== "paid") return list;
  const kept = [];
  for (const model of list) {
    const record =
      readExistingRecord(model) ||
      classifyModel({
        providerId: providerId || model.provider,
        modelId: model.id,
        kind: model.kind,
        catalogue: model,
        account: model.account,
        declaredAccess: tier,
      });
    if (tier === "free") {
      if (isFreeCandidate(record)) kept.push({ ...model, accessRecord: record });
    } else if (coarseAccess(record) === "paid") {
      kept.push({ ...model, accessRecord: record });
    }
  }
  return kept;
}

function stampVerified(model, billingMode = "FREE_QUOTA") {
  const record = makeRecord({
    billingMode,
    eligibility: "ELIGIBLE",
    verification: "VERIFIED",
    evidence: { source: "live_probe", checkedAt: Date.now(), confidence: 1 },
  });
  return {
    ...model,
    accessRecord: record,
    access: "free",
    meta: { ...(model.meta || {}), accessRecord: record },
  };
}

function decorateModel(model, now = Date.now()) {
  const record = accessOf(model, now);
  return {
    ...model,
    accessRecord: record,
    access: coarseAccess(record),
    accessStatus: effectiveStatus(record),
    accessObject: toAccessObject(model, record),
    pricingVerified: record.verification === "VERIFIED" && record.billingMode !== "UNKNOWN",
    lastVerified: record.evidence?.checkedAt || null,
  };
}

function toAccessObject(model = {}, record = null) {
  const rec = record || accessOf(model);
  const provider = String(model.providerId || model.meta?.providerId || model.provider || "");
  const modelId = String(model.modelId || model.meta?.modelName || model.id || "");
  return {
    provider,
    modelId,
    displayName: String(model.displayName || model.label || model.name || modelId),
    kind: isLocalModel(model) ? "local" : "cloud",
    endpoint: model.endpoint || model.meta?.endpoint || null,
    protocol: model.wire || model.provider || model.meta?.wire || null,
    capabilities: model.capabilities || model.meta?.capabilities || null,
    pricing: {
      input: rec.pricing?.input ?? null,
      output: rec.pricing?.output ?? null,
      currency: rec.pricing?.currency || "USD",
      source: rec.pricing?.source || rec.evidence?.source || null,
      native: rec.pricing?.native || null,
    },
    pricingEvidence: {
      source: rec.pricing?.source || rec.evidence?.source || null,
      checkedAt: rec.evidence?.checkedAt || 0,
      expiresAt: rec.evidence?.expiresAt || null,
    },
    entitlementEvidence: {
      source: rec.evidence?.source || null,
      confidence: rec.evidence?.confidence ?? 0,
      creditSource: rec.creditSource || "UNKNOWN",
    },
    access: {
      billingMode: rec.billingMode,
      eligibility: rec.eligibility,
      verification: rec.verification,
      confidence: rec.evidence?.confidence ?? 0,
      source: rec.evidence?.source || null,
      checkedAt: rec.evidence?.checkedAt || 0,
      expiresAt: rec.evidence?.expiresAt || null,
      creditSource: rec.creditSource || null,
    },
    quota: rec.quota || {
      remaining: rec.rateLimits?.remainingRequests ?? null,
      limit: rec.rateLimits?.limitRequests ?? null,
      resetAt: rec.rateLimits?.retryAfter || null,
      source: rec.evidence?.source || null,
    },
    rateLimits: rec.rateLimits || null,
    liveProbe: rec.liveProbe || null,
    failureReason: rec.failureReason || null,
    health: {
      status: effectiveStatus(rec),
      lastSuccess: rec.verification === "VERIFIED" ? rec.evidence?.checkedAt || null : null,
      lastFailure: rec.verification === "FAILED" ? rec.evidence?.checkedAt || null : null,
      cooldownUntil: null,
    },
  };
}

function validationState({
  keyConfigured = false,
  authenticated = false,
  catalogueAvailable = false,
  pricingKnown = false,
  freeEligibilityKnown = false,
  freeModelAvailable = false,
  liveChatVerified = false,
  streamVerified = false,
} = {}) {
  return {
    keyConfigured: Boolean(keyConfigured || authenticated),
    authenticated: Boolean(authenticated),
    catalogueFetched: Boolean(catalogueAvailable),
    catalogueAvailable: Boolean(catalogueAvailable),
    pricingKnown: Boolean(pricingKnown),
    freeEligibilityKnown: Boolean(freeEligibilityKnown),
    modelAvailable: Boolean(freeModelAvailable || catalogueAvailable),
    freeModelAvailable: Boolean(freeModelAvailable),
    chatVerified: Boolean(liveChatVerified),
    liveChatVerified: Boolean(liveChatVerified),
    streamVerified: Boolean(streamVerified),
  };
}

const PAGE_MARKERS = Object.freeze({
  groq: /supported models|price per 1m tokens/i,
  gemini: /free tier/i,
  openai: /per 1m tokens/i,
  anthropic: /pricing/i,
  deepseek: /(?:\$|usd|¥)\s*\d|\b\d+(?:\.\d+)?\s*(?:\/|per)\s*(?:1m|million)\b/i,
  perplexity: /pricing/i,
  mistral: /pricing/i,
  nvidia: /free trial|no credit card/i,
  zhipu: /glm-4[\w.-]*flash/i,
  "groq-limits": /free plan limits/i,
  cloudflare: /neurons per day/i,
});

const KNOWLEDGE_TABLES = Object.freeze({
  groq: GROQ_MODEL_PRICING,
  "groq-limits": GROQ_FREE_PLAN,
  gemini: GEMINI_FREE_TIER,
  mistral: MISTRAL_API_PRICING,
  nvidia: NVIDIA_FREE_TRIAL,
  zhipu: ZHIPU_FREE_IDS,
  cloudflare: CLOUDFLARE_FREE,
  ...METERED_API_DEFAULT,
});

function knowledgeCatalogue(now = Date.now()) {
  return Object.entries(KNOWLEDGE_TABLES).map(([id, base]) => {
    const live = liveMeta(id, base, now);
    return {
      id,
      source: base.source,
      sourceName: base.sourceName,
      checkedAt: live.checkedAt,
      ttlMs: live.ttlMs || base.ttlMs,
    };
  });
}

function planKnowledgeRefresh(now = Date.now()) {
  return knowledgeCatalogue(now)
    .map((entry) => {
      const expiresAt = Number(entry.checkedAt) + Number(entry.ttlMs);
      const remainingMs = expiresAt - now;
      return {
        id: entry.id,
        source: entry.source,
        sourceName: entry.sourceName,
        checkedAt: entry.checkedAt,
        expiresAt,
        remainingMs,
        ageMs: now - Number(entry.checkedAt),
        due: now - Number(entry.checkedAt) >= REFRESH_EVERY_MS || remainingMs <= REFRESH_LEAD_MS,
        expired: remainingMs <= 0,
      };
    })
    .filter((row) => row.due);
}

/**
 * What the Models page shows per provider source: when it was last read from
 * the official page, whether it is inside the daily window or serving as the
 * last good copy, and the plain basis for calling a model free.
 */
const KNOWLEDGE_BASIS = Object.freeze({
  groq: "Groq's published Developer plan prices",
  "groq-limits": "Groq's documented free plan",
  cloudflare: "Cloudflare's documented daily free allocation",
  gemini: "Google's documented Gemini API free tier",
  nvidia: "NVIDIA's documented free trial catalogue",
  zhipu: "Zhipu's documented free model list",
  mistral: "Mistral's published API pricing",
  openai: "OpenAI's published pricing (metered, not free)",
  anthropic: "Anthropic's published pricing (metered, not free)",
  deepseek: "DeepSeek's published pricing (metered, not free)",
  perplexity: "Perplexity's published pricing (metered, not free)",
});

function knowledgeStatus(now = Date.now()) {
  return knowledgeCatalogue(now).map((entry) => {
    const checkedAt = Number(entry.checkedAt) || 0;
    const ageMs = checkedAt ? Math.max(0, now - checkedAt) : null;
    const cached = ageMs == null || ageMs >= REFRESH_EVERY_MS;
    return {
      id: entry.id,
      source: entry.source,
      sourceName: entry.sourceName,
      basis: KNOWLEDGE_BASIS[entry.id] || "the provider's own model list",
      checkedAt,
      ageMs,
      state: ageMs == null ? "no-proof" : cached ? "cached" : "fresh",
    };
  });
}

/** What a parsed page may put into the live table. Anything else it holds is ignored. */
const TABLE_KEYS = Object.freeze([
  "priced",
  "freeTierPrefixes",
  "notFreeIds",
  "ids",
  "limits",
  "paidIds",
  "neuronsPerDay",
]);

/**
 * Re-read the official pages that are due. Each one is parsed (electron/pricing-pages.cjs), and only a page that holds
 * its table moves the date and replaces the table: a model the page no longer calls free stops being free with it. A page
 * that cannot be read or parsed leaves the last table and its date alone.
 */
async function refreshDueKnowledge({
  now = Date.now(),
  privacy = false,
  online = true,
  fetchPage,
} = {}) {
  if (privacy) return { skipped: "privacy", applied: [], kept: [] };
  if (!online) return { skipped: "offline", applied: [], kept: [] };
  if (typeof fetchPage !== "function") return { skipped: "no-fetch", applied: [], kept: [] };
  const read = async (row) => {
    let reason = "fetch-failed";
    for (const url of KNOWLEDGE_TABLES[row.id].pages || [row.source]) {
      let text = "";
      try {
        const result = await fetchPage(url);
        text = typeof result === "string" ? result : String(result?.text || "");
      } catch {
        continue;
      }
      const done = commitParsedKnowledge({
        id: row.id,
        pageText: text,
        parsed: pricingPages.parsePricingPage(row.id, text),
        now,
        sourceUrl: row.source,
      });
      if (done.applied) return { id: row.id, applied: true };
      reason = done.reason;
    }
    return { id: row.id, reason };
  };
  const rows = await Promise.all(planKnowledgeRefresh(now).map(read));
  return {
    skipped: null,
    applied: rows.filter((row) => row.applied).map((row) => row.id),
    kept: rows.filter((row) => !row.applied),
  };
}

/** Put one parsed page into the live table. The page's table replaces the old one whole. */
function commitParsedKnowledge({ id, pageText, parsed, now, sourceUrl } = {}) {
  const decision = acceptPageEvidence({ id, pageText, parsed, now, sourceUrl });
  if (!decision.ok) return { applied: false, reason: decision.reason };
  if (!KNOWLEDGE_TABLES[id]) return { applied: false, reason: "no-price-table" };
  const row = {
    checkedAt: decision.staged.checkedAt,
    source: decision.staged.source,
    ttlMs: decision.staged.ttlMs,
  };
  for (const key of TABLE_KEYS) if (parsed[key] != null) row[key] = parsed[key];
  applyKnowledgeOverlay({ [id]: row });
  return { applied: true, reason: "parsed", checkedAt: row.checkedAt };
}

function acceptPageEvidence({ id, pageText, parsed, now, sourceUrl } = {}) {
  const text = String(pageText || "").trim();
  if (text.length < 40) return { ok: false, reason: "empty" };
  const marker = PAGE_MARKERS[id];
  if (!marker) return { ok: false, reason: "unknown-source" };
  if (!marker.test(text)) return { ok: false, reason: "unrecognized" };
  if (!parsed || typeof parsed !== "object") return { ok: false, reason: "no-parse" };
  if (!sourceUrl) return { ok: false, reason: "no-source" };
  return {
    ok: true,
    staged: {
      id,
      source: String(sourceUrl),
      checkedAt: now,
      ttlMs: DOC_TTL_MS,
      parsed,
    },
  };
}

module.exports = {
  CATALOGUE_TTL_MS,
  PRICING_TTL_MS,
  ENTITLEMENT_TTL_MS,
  PROBE_TTL_MS,
  BILLING_MODES,
  ELIGIBILITY,
  VERIFICATION,
  EVIDENCE_SOURCES,
  CREDIT_SOURCES,
  FREE_CREDIT_SOURCES,
  FREE_BILLING,
  LOCAL_KINDS,
  LOCAL_PROVIDERS,
  GROQ_MODEL_PRICING,
  GROQ_FREE_PLAN,
  CLOUDFLARE_FREE,
  groqPlanFromHeaders,
  ZHIPU_FREE_IDS,
  NVIDIA_FREE_TRIAL,
  GEMINI_FREE_TIER,
  MISTRAL_API_PRICING,
  METERED_API_DEFAULT,
  knowledgeCatalogue,
  knowledgeStatus,
  planKnowledgeRefresh,
  refreshDueKnowledge,
  acceptPageEvidence,
  commitParsedKnowledge,
  applyKnowledgeOverlay,
  clearKnowledgeOverlay,
  looksFreeName,
  isLocalModel,
  isLocalEndpoint,
  trustedEngineHosts,
  endpointAllowsLocal,
  cataloguePricing,
  makeRecord,
  effectiveStatus,
  coarseAccess,
  officialFreeUsable,
  modelFreeOnEvidence,
  usdPerMillion,
  isFreeCandidate,
  isVerifiedFree,
  isFreeOnlyEligible,
  freeRank,
  candidateRank,
  creditSourceOf,
  parseRateLimitHeaders,
  quotaMeter,
  applyProbe,
  applyOwnerDeclaration,
  classifyModel,
  classifyAccess,
  accessOf,
  filterByTier,
  decorateModel,
  toAccessObject,
  stampVerified,
  validationState,
  knowledgeFresh,
  knowledgeProof,
  REFRESH_EVERY_MS,
  KNOWLEDGE_CHECKED_AT,
  DOC_TTL_MS,
  PROVIDER_EVIDENCE,
  classifyDocumented,
  fitsQuota,
  refreshFreeKnowledge,
  cloudAllowed,
  scheduleFreeRefresh,
};
