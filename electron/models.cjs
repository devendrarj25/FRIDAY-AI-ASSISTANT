/**
 * FRIDAY · real model operations (main process).
 *
 * Everything here talks to a real service or the real filesystem:
 *   · Ollama          — /api/tags, /api/pull (streamed), /api/delete, /api/show
 *   · OpenAI-compatible local servers (LM Studio, llama.cpp, vLLM, LocalAI, Jan) — /v1/models
 *   · Cloud providers — their real model-list endpoint, using the stored key
 *   · Local GGUF folders — a real directory walk
 *
 * Nothing is simulated and nothing is downloaded unless the renderer explicitly
 * asks for it. Keys are stored with Electron safeStorage when available.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
// The one canonical folder contract — model folders are never named locally.
const contract = require("./friday-contract.cjs");
// Outbound HTTP goes through Chromium when Electron is up so the system proxy,
// PAC config and corporate certificates apply (see net-fetch.cjs).
const { fetchCompat } = require("./net-fetch.cjs");
const cloudModels = require("./cloud-models.cjs");
const modelAccess = require("./model-access.cjs");
const setupPlan = require("./setup-plan.cjs");
const modelRouter = require("./model-router.cjs");
const modelCapabilities = require("./model-capabilities.cjs");
const hfRunner = require("./hf-runner.cjs");
const paths = require("./friday-paths.cjs");
const localEngines = require("./local-engines.cjs");

const OLLAMA =
  process.env.OLLAMA_HOST?.replace(/\/+$/, "") || localEngines.defaultEndpoint("ollama");

/**
 * Local OpenAI-compatible engines, by their documented default port. The rows live in
 * kernel/local_engines.json (electron/local-engines.cjs); MLX-LM is listed on macOS only.
 */
const LOCAL_ENGINES = localEngines.listedEngines();

/**
 * Cloud providers and the real endpoint used to validate a key.
 *
 * `chat` is the OpenAI-compatible base the kernel router streams from, and
 * `wire` is the protocol the router must speak. A provider without a `chat`
 * base is listed and testable but never offered for routing.
 */
const CLOUD = {
  // Any server that speaks the OpenAI wire (LiteLLM, a company gateway, Azure OpenAI's v1 surface, a vLLM
  // box on the network). There is no built-in address: the owner enters one, and it is stored and checked
  // like any other endpoint override (https, or localhost; no secrets in the URL; no metadata addresses).
  // A gateway that needs no key still takes a placeholder such as "none".
  "openai-compatible": {
    name: "OpenAI-compatible endpoint",
    env: "OPENAI_COMPATIBLE_API_KEY",
    url: null,
    chat: null,
    wire: "online",
    headers: (k) => (k && k !== "none" ? { Authorization: `Bearer ${k}` } : {}),
    list: (j) => (Array.isArray(j) ? j : j.data || []).map((m) => m.id),
  },
  openai: {
    name: "OpenAI",
    env: "OPENAI_API_KEY",
    url: "https://api.openai.com/v1/models",
    chat: "https://api.openai.com/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  anthropic: {
    name: "Anthropic",
    env: "ANTHROPIC_API_KEY",
    url: "https://api.anthropic.com/v1/models",
    chat: "https://api.anthropic.com/v1",
    wire: "anthropic",
    headers: (k) => ({ "x-api-key": k, "anthropic-version": "2023-06-01" }),
    list: (j) => (j.data || []).map((m) => m.id),
    // A page holds 20 rows by default; has_more + last_id -> after_id (docs: List Models).
    nextPage: (j, url) =>
      j?.has_more && j?.last_id ? withParam(url, "after_id", j.last_id) : null,
  },
  gemini: {
    name: "Google Gemini",
    env: "GEMINI_API_KEY",
    // ONE surface for Gemini: Google's OpenAI-compatible endpoint. The health
    // check lists models from the very base the chat router streams from, so a
    // "connected" badge can never mean a different API than the one used for
    // real turns. The native /v1beta/models surface (x-goog-api-key, a
    // different response shape) is deliberately not used here.
    url: "https://generativelanguage.googleapis.com/v1beta/openai/models",
    chat: "https://generativelanguage.googleapis.com/v1beta/openai",
    wire: "online",
    // OpenAI-compatible auth only — never x-goog-api-key, and never both.
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => String(m.id).replace(/^models\//, "")),
  },

  groq: {
    name: "Groq",
    env: "GROQ_API_KEY",
    url: "https://api.groq.com/openai/v1/models",
    chat: "https://api.groq.com/openai/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  mistral: {
    name: "Mistral",
    env: "MISTRAL_API_KEY",
    url: "https://api.mistral.ai/v1/models",
    chat: "https://api.mistral.ai/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  cohere: {
    name: "Cohere",
    env: "COHERE_API_KEY",
    // Cohere's own REST surface lists the catalogue (GET /v1/models →
    // { models: [{ name, endpoints: [...] }] }, docs.cohere.com/reference/list-models);
    // `endpoint=chat` asks the API itself which models can answer a chat turn,
    // so embed/rerank models never reach the router.
    url: "https://api.cohere.com/v1/models?endpoint=chat&page_size=100",
    // next_page_token -> page_token (docs.cohere.com/reference/list-models).
    nextPage: (j, url) =>
      j?.next_page_token ? withParam(url, "page_token", j.next_page_token) : null,
    // Cohere's documented OpenAI-compatible surface (Compatibility API), which
    // is the wire the kernel router already speaks for every other provider.
    chat: "https://api.cohere.ai/compatibility/v1",
    wire: "online",
    // Same compatibility surface on Cohere's primary api.cohere.com host.
    alternates: ["https://api.cohere.com/compatibility/v1"],
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) =>
      (j.models || [])
        .filter((m) => {
          if (m?.is_deprecated === true) return false;
          const eps = Array.isArray(m?.endpoints) ? m.endpoints : [];
          return eps.length ? eps.includes("chat") : true;
        })
        .map((m) => String(m.name || "")),
  },
  deepseek: {
    name: "DeepSeek",
    env: "DEEPSEEK_API_KEY",
    url: "https://api.deepseek.com/models",
    chat: "https://api.deepseek.com/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  nvidia: {
    name: "NVIDIA NIM",
    env: "NVIDIA_API_KEY",
    url: "https://integrate.api.nvidia.com/v1/models",
    chat: "https://integrate.api.nvidia.com/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
    // NVIDIA's catalogue is public: GET /v1/models answers 200 even with a
    // bogus key. Authentication is proved with a 1-token chat turn against a
    // listed model (retired models answer 410 before auth, so a few are tried).
    verify: { mode: "chat", fromListing: 6 },
  },

  fireworks: {
    name: "Fireworks AI",
    env: "FIREWORKS_API_KEY",
    url: "https://api.fireworks.ai/inference/v1/models",
    chat: "https://api.fireworks.ai/inference/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  deepinfra: {
    name: "DeepInfra",
    env: "DEEPINFRA_API_KEY",
    // Listing lives at the top level, not under /v1/openai (chat does).
    url: "https://api.deepinfra.com/v1/models",
    chat: "https://api.deepinfra.com/v1/openai",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  cerebras: {
    name: "Cerebras",
    env: "CEREBRAS_API_KEY",
    url: "https://api.cerebras.ai/v1/models",
    chat: "https://api.cerebras.ai/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  sambanova: {
    name: "SambaNova Cloud",
    env: "SAMBANOVA_API_KEY",
    url: "https://api.sambanova.ai/v1/models",
    chat: "https://api.sambanova.ai/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
    // SambaNova's listing is public too, so the key is proved with a
    // 1-token chat turn against a listed model (an unknown id answers 404
    // before auth is checked, so it cannot stand in for the probe).
    verify: { mode: "chat", fromListing: 3 },
  },

  // Workers AI: every address holds the owner's account id, and the token does not name it, so both are stored as one
  // key (`<account id>:<token>`); `accountBase` builds the addresses from the first half.
  cloudflare: {
    name: "Cloudflare Workers AI",
    env: "CLOUDFLARE_WORKERS_AI_KEY",
    url: null,
    chat: null,
    accountBase: (account) => `https://api.cloudflare.com/client/v4/accounts/${account}/ai`,
    keyHelp:
      "Cloudflare needs the account id and the token as one key: the account id, a colon, then the token",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    // GET /ai/models/search answers `result` rows whose `name` is the id (@cf/...).
    list: (j) => (j.result || []).map((m) => String(m.name || "")),
    nextPage: (j, url) => {
      const info = j?.result_info || {};
      const page = Number(info.page) || 1;
      return page * (Number(info.per_page) || 100) < Number(info.total_count || 0)
        ? withParam(url, "page", String(page + 1))
        : null;
    },
  },
  moonshot: {
    name: "Moonshot (Kimi)",
    env: "MOONSHOT_API_KEY",
    url: "https://api.moonshot.ai/v1/models",
    chat: "https://api.moonshot.ai/v1",
    wire: "online",
    // Moonshot serves the same OpenAI wire from a second official host for
    // mainland accounts; self-healing tries it when the default stops answering.
    alternates: ["https://api.moonshot.cn/v1"],
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  zhipu: {
    name: "Z.ai (GLM)",
    env: "ZHIPU_API_KEY",
    url: "https://api.z.ai/api/paas/v4/models",
    chat: "https://api.z.ai/api/paas/v4",
    wire: "online",
    // Z.ai's China platform (open.bigmodel.cn) serves the same v4 wire.
    alternates: ["https://open.bigmodel.cn/api/paas/v4"],
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  huggingface: {
    name: "Hugging Face Inference",
    env: "HF_TOKEN",
    url: "https://router.huggingface.co/v1/models",
    chat: "https://router.huggingface.co/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    // HF's router auto-selects a backing provider for a BARE model id, so the
    // id is sent unsuffixed (`owner/model`). What the id cannot express is
    // whether ANY provider is currently serving it — the listing does, in a
    // per-model `providers[]` array with a live/error `status`. Models whose
    // providers are all down are dropped here instead of failing mid-chat.
    // An explicit `owner/model:provider` pin is still honoured if it appears.
    list: (j) =>
      (j.data || [])
        .filter((m) => {
          const list = Array.isArray(m?.providers) ? m.providers : [];
          return list.length ? list.some((p) => (p?.status || "live") === "live") : true;
        })
        .map((m) => m.id),
    // The router's catalogue is public, so the token is proved against Hugging
    // Face's own identity endpoint (huggingface.co/api/whoami-v2).
    verify: { mode: "get", url: "https://huggingface.co/api/whoami-v2" },
  },
  together: {
    name: "Together AI",
    env: "TOGETHER_API_KEY",
    url: "https://api.together.ai/v1/models",
    chat: "https://api.together.ai/v1",
    wire: "online",
    // Retain the former official host as a compatibility fallback.
    alternates: ["https://api.together.xyz/v1"],
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (Array.isArray(j) ? j : j.data || []).map((m) => m.id),
  },

  xai: {
    name: "xAI (Grok)",
    env: "XAI_API_KEY",
    url: "https://api.x.ai/v1/models",
    chat: "https://api.x.ai/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  perplexity: {
    name: "Perplexity",
    env: "PERPLEXITY_API_KEY",
    url: "https://api.perplexity.ai/v1/models",
    chat: "https://api.perplexity.ai",
    // Perplexity serves the OpenAI wire straight off the host root.
    chatPath: "/chat/completions",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  nebius: {
    name: "Nebius Token Factory",
    env: "NEBIUS_API_KEY",
    // Nebius renamed "AI Studio" to "Token Factory"; the studio host still
    // answers but is no longer in their docs, so FRIDAY tracks the current one.
    url: "https://api.tokenfactory.nebius.com/v1/models",
    chat: "https://api.tokenfactory.nebius.com/v1",
    wire: "online",
    // The former "AI Studio" host still answers for older accounts.
    alternates: ["https://api.studio.nebius.com/v1"],
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
  },
  openrouter: {
    name: "OpenRouter",
    env: "OPENROUTER_API_KEY",
    url: "https://openrouter.ai/api/v1/models",
    chat: "https://openrouter.ai/api/v1",
    wire: "online",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    list: (j) => (j.data || []).map((m) => m.id),
    // OpenRouter's free line-up rotates constantly: a specific `:free` id can
    // be rate-limited, gated or retired without notice. `openrouter/free` is
    // OpenRouter's own free router, which picks a working free model for each
    // request, so it is pinned in front as the dependable free candidate.
    pinned: ["openrouter/free"],
    // OpenRouter's catalogue is public; the key is proved against its own
    // key-info endpoint (openrouter.ai/docs/api-reference/limits).
    verify: { mode: "get", url: "https://openrouter.ai/api/v1/key" },
  },
};

// ------------------------------------------------------------------ helpers
/**
 * The headers used for a provider's OpenAI-compatible chat surface. Most
 * providers authenticate the same way everywhere; the ones that do not (Gemini)
 * declare `chatHeaders` and that wins for chat/completions calls.
 */
function chatHeaders(spec, key) {
  return spec?.chatHeaders ? spec.chatHeaders(key) : spec.headers(key);
}

/**
 * The real chat-completions URL for an OpenAI-compatible base.
 * Mirrors kernel/router.py `openai_chat_url` so a health probe never hits a
 * different path than a live turn (the Gemini `/v1beta/openai/v1/...` class).
 */
function openaiChatUrl(base, chatPath) {
  return require("./protocol-openai-compatible.cjs").chatUrl(base, chatPath);
}

/**
 * The provider's own words for a failure. Never invent a reason: whatever the
 * API actually answered (JSON `error.message`, or the raw body) is what the
 * owner is shown, together with the real HTTP status.
 */
function providerMessage(res) {
  const body = res?.body;
  const fromJson =
    body?.error?.message ||
    (typeof body?.error === "string" ? body.error : null) ||
    body?.message ||
    body?.detail;
  const text = fromJson || (res?.text ? String(res.text).slice(0, 400) : "");
  return String(text || "").trim();
}

/** `HTTP 401 — <what the provider really said>`, or the transport error. */
function describeFailure(res) {
  if (res?.error) return res.error;
  const said = providerMessage(res);
  return said ? `HTTP ${res.status} — ${said}` : `HTTP ${res.status}`;
}

async function request(url, { timeout = 6000, ...init } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const started = Date.now();
  try {
    const res = await fetchCompat(url, { ...init, signal: controller.signal });
    const latencyMs = Date.now() - started;
    // Read the body once as text, then parse: a failing provider often answers
    // with a JSON error, and sometimes with plain text or HTML. Both are kept
    // so the real reason can be surfaced instead of a canned message.
    let text = "";
    try {
      text = await res.text();
    } catch {
      text = "";
    }
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { ok: res.ok, status: res.status, body, text, latencyMs, headers: headerMap(res) };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      body: null,
      text: "",
      headers: {},
      latencyMs: Date.now() - started,
      // Our own timeout fired: say that, not "This operation was aborted".
      error: controller.signal.aborted
        ? `no answer within ${Math.round(timeout / 100) / 10} s (not running, or still loading)`
        : String(err.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function headerMap(res) {
  const out = {};
  try {
    const headers = res?.headers;
    if (!headers) return out;
    if (typeof headers.forEach === "function") {
      headers.forEach((value, key) => {
        out[String(key).toLowerCase()] = String(value);
      });
      return out;
    }
    for (const [key, value] of Object.entries(headers || {})) {
      out[String(key).toLowerCase()] = String(value);
    }
  } catch {
    /* ignore */
  }
  return out;
}

const gb = (bytes) => Number(((bytes || 0) / 1024 ** 3).toFixed(2));

// ------------------------------------------------------------- key storage
// Same rule as credentials.cjs: encryption goes through electron/secret-box.cjs (the asynchronous
// safeStorage API, used only after ready). Reading it during module load deadlocks a headless
// Windows start.
const lazyElectron = require("./lazy-electron.cjs");
const secretBox = require("./secret-box.cjs");

function electronApp() {
  try {
    return lazyElectron.electron()?.app || null;
  } catch {
    return null;
  }
}

const productionMode = () => {
  try {
    return Boolean(electronApp()?.isPackaged);
  } catch {
    return false;
  }
};

/**
 * Provider credentials live in exactly ONE place: <FRIDAY_ROOT>/config.
 *
 * Without a selected root there is no credential store at all — FRIDAY never
 * writes keys into a temp folder or AppData, because that would become a
 * second, invisible store that survives an uninstall. Historical locations
 * (a `provider-keys.json` sitting directly in the root, or a pre-setup
 * bootstrap folder) are read ONCE by `migrateCredentials()` and moved into the
 * canonical file; after that the canonical file is the only authority.
 */
const keyFile = (root) => (root ? path.join(root, "config", "provider-keys.json") : null);
/** Historical, migration-only location. Never written to. */
const legacyKeyFile = (root) => (root ? path.join(root, "provider-keys.json") : null);

function readRawKeys(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/**
 * One-shot migration of legacy credential files into the canonical store.
 * Entries already present canonically always win; nothing is ever logged.
 * `sources` are extra legacy roots (e.g. the old Electron userData folder).
 */
function migrateCredentials(root, sources = []) {
  const target = keyFile(root);
  if (!target) return { ok: false, migrated: 0, error: "no FRIDAY root selected" };
  const candidates = [
    legacyKeyFile(root),
    ...sources
      .filter(Boolean)
      .flatMap((dir) => [
        path.join(dir, "config", "provider-keys.json"),
        path.join(dir, "provider-keys.json"),
      ]),
  ].filter((file) => file && path.resolve(file) !== path.resolve(target));

  const strict = secretBox.readRawStrict(target);
  if (strict.corrupt) {
    return { ok: false, migrated: 0, error: "canonical credential store is unreadable" };
  }
  const current = strict.raw;
  let migrated = 0;
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    for (const [id, value] of Object.entries(readRawKeys(file))) {
      if (current[id] !== undefined || value === undefined || value === null) continue;
      current[id] = value;
      migrated += 1;
    }
    try {
      fs.renameSync(file, `${file}.migrated`);
    } catch {
      /* left in place; the canonical copy is authoritative from now on */
    }
  }
  if (migrated) {
    try {
      secretBox.writeAtomic(target, JSON.stringify(current, null, 2));
    } catch {
      return { ok: false, migrated: 0, error: "canonical credential store is not writable" };
    }
  }
  return { ok: true, migrated };
}

/** Every stored provider key in clear text. Synchronous; empty for a key `primeKeys` has not opened yet. */
function readKeys(userData) {
  const file = keyFile(userData);
  if (!file) return {};
  return secretBox.readEntries(file).values;
}

/** Open every stored provider key once, after the app is ready. Safe to call again. */
function primeKeys(userData) {
  const file = keyFile(userData);
  return file ? secretBox.prime(file) : Promise.resolve({ ok: false, opened: 0, failed: 0 });
}

/** Store (or, with an empty key, delete) one provider key. Asynchronous and queued per file. */
async function writeKey(userData, id, apiKey) {
  const file = keyFile(userData);
  if (!file)
    return { ok: false, stored: false, encrypted: false, error: "no FRIDAY folder selected yet" };
  // Packaged FRIDAY refuses plaintext keys, same as credentials.cjs. Dev and
  // the test suite (no Electron safeStorage) still write so they keep running.
  const ownerRefusesUnencrypted = (() => {
    try {
      const prefs = path.join(userData, "config", "friday-preferences.json");
      const raw = JSON.parse(fs.readFileSync(prefs, "utf8"));
      return Boolean(raw && raw.toggles && raw.toggles.encryption === true);
    } catch {
      return false;
    }
  })();
  const refuse = productionMode() || ownerRefusesUnencrypted;
  if (apiKey && !(await secretBox.available()) && refuse) {
    return {
      ok: false,
      stored: false,
      encrypted: false,
      error:
        "Windows secure storage is unavailable, so FRIDAY refuses to save this credential. " +
        "Sign in to your normal Windows account (not a temporary or sandboxed profile) and try again.",
    };
  }
  const saved = await secretBox.setEntry(file, id, apiKey || "", {
    allowPlain: !refuse,
    mode: 0o600,
  });
  if (!saved.ok) return { ok: false, stored: false, encrypted: false, error: saved.error };
  return { ok: true, stored: saved.stored, encrypted: saved.encrypted };
}

const storedKey = (userData, id) =>
  readKeys(userData)[id] || process.env[CLOUD[id]?.env || ""] || null;

/** A provider whose addresses hold an account id keeps `<account id>:<token>` as its key; every other key is the token. */
function keyParts(id, raw) {
  const text = String(raw || "").trim();
  if (!CLOUD[id]?.accountBase) return { account: null, token: text || null };
  const hit = /^([a-f0-9]{32}):(\S+)$/i.exec(text);
  return hit ? { account: hit[1], token: hit[2] } : { account: null, token: null };
}

/** The part of the stored key that goes into the Authorization header. */
const resolveKey = (userData, id) => keyParts(id, storedKey(userData, id)).token;

// -------------------------------------------------------- endpoint overrides
/**
 * A provider may be reached through a custom base URL (self-hosted gateway,
 * Azure-style deployment, an OpenAI-compatible proxy). The owner's endpoint is
 * stored next to the keys and MUST win over the built-in default everywhere:
 * key validation, model discovery and the chat base handed to the router.
 *
 * An override is assumed to be OpenAI-compatible (`<base>/models`,
 * `<base>/chat/completions`) because that is the only base URL shape every
 * provider in FRIDAY documents for custom gateways.
 */
const endpointFile = (root) => (root ? path.join(root, "config", "provider-endpoints.json") : null);

const cleanBase = (value) =>
  String(value || "")
    .trim()
    .replace(/\s+/g, "")
    .replace(/\/+$/, "");

function endpointHost(value) {
  try {
    return new URL(value).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "";
  }
}

function loopbackHost(host) {
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/** Metadata and link-local addresses are never a provider base. */
function blockedEndpointHost(host) {
  if (!host) return true;
  if (host === "metadata.google.internal" || host.endsWith(".metadata.google.internal"))
    return true;
  if (host.startsWith("fe80:")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  return (a === 169 && b === 254) || a === 0;
}

/**
 * A cloud base is https, or http on localhost only.
 * A local engine may keep its loopback http port. Neither may target metadata.
 */
function acceptEndpoint(id, base) {
  if (!base) return { ok: true, endpoint: null };
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    return { ok: false, error: "endpoint must be a URL" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "endpoint must not contain a secret" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "endpoint must start with http:// or https://" };
  }
  const host = endpointHost(base);
  if (blockedEndpointHost(host)) {
    return { ok: false, error: "endpoint must not be a metadata or link-local address" };
  }
  if (CLOUD[id] && parsed.protocol !== "https:" && !loopbackHost(host)) {
    return { ok: false, error: "a cloud endpoint must be https, or localhost" };
  }
  return { ok: true, endpoint: base };
}

function readEndpoints(userData) {
  const source = endpointFile(userData);
  if (!source) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(source, "utf8"));
    const out = {};
    for (const [id, value] of Object.entries(raw || {})) {
      const decision = acceptEndpoint(id, cleanBase(value));
      if (decision.ok && decision.endpoint) out[id] = decision.endpoint;
    }
    return out;
  } catch {
    return {};
  }
}

function writeEndpoint(userData, id, endpoint) {
  const file = endpointFile(userData);
  if (!file) return { ok: false, error: "no FRIDAY folder selected yet" };
  const decision = acceptEndpoint(id, cleanBase(endpoint));
  if (!decision.ok) return decision;
  const base = decision.endpoint;
  // The privacy firewall treats a local engine as this PC, so a new address has to be on it.
  if (base && LOCAL_ENGINES[id] && !loopbackHost(endpointHost(base)))
    return { ok: false, error: "a local engine must be on this PC (127.0.0.1 or localhost)" };
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    raw = {};
  }
  if (!base) delete raw[id];
  else raw[id] = base;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  return { ok: true, id, endpoint: base || null };
}

/**
 * The real URLs used for one cloud provider right now.
 * `custom` says whether the owner's endpoint replaced the documented default.
 */
function resolveEndpoints(userData, id, rawKey = null) {
  const spec = CLOUD[id];
  const override = readEndpoints(userData)[id] || null;
  if (spec?.accountBase && !override) {
    const { account } = keyParts(id, rawKey || storedKey(userData, id));
    const base = account ? spec.accountBase(account) : null;
    return {
      base: base && `${base}/v1`,
      list: base && `${base}/models/search?per_page=100`,
      custom: false,
    };
  }
  if (!spec) return override ? { base: override, list: `${override}/models`, custom: true } : null;
  if (!override) return { base: spec.chat || null, list: spec.url, custom: false };
  return { base: override, list: `${override}/models`, custom: true };
}

// ------------------------------------------------------- access tier (cost)
/**
 * Per-provider cost tier chosen by the owner when connecting the provider:
 *
 *   auto — classify each model from provider pricing/access evidence
 *   free — use ONLY this provider's free-class candidates (fail closed)
 *   paid — use ONLY this provider's paid models (still gated by billing)

 *
 * Stored next to the keys so it travels with the workspace.
 */
const ACCESS_TIERS = ["auto", "free", "paid"];
const accessFile = (root) => (root ? path.join(root, "config", "provider-access.json") : null);

/** Name heuristic kept as a signal helper. It is never proof of free access. */
const looksFree = (name = "") => modelAccess.looksFreeName(name);

function readAccessTiers(userData) {
  const source = accessFile(userData);
  if (!source) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(source, "utf8")) || {};
    const out = {};
    for (const [id, value] of Object.entries(raw))
      if (ACCESS_TIERS.includes(value) && value !== "auto") out[id] = value;
    return out;
  } catch {
    return {};
  }
}

function writeAccessTier(userData, id, tier) {
  const value = ACCESS_TIERS.includes(tier) ? tier : "auto";
  const file = accessFile(userData);
  if (!file) return { ok: false, error: "no FRIDAY folder selected yet" };
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    raw = {};
  }
  if (value === "auto") delete raw[id];
  else raw[id] = value;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  return { ok: true, id, tier: value };
}

function readOwnerDeclarations(userData) {
  const source = accessFile(userData);
  if (!source) return { providers: {}, models: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(source, "utf8")) || {};
    const block = raw._owner && typeof raw._owner === "object" ? raw._owner : {};
    return {
      providers: block.providers && typeof block.providers === "object" ? block.providers : {},
      models: block.models && typeof block.models === "object" ? block.models : {},
    };
  } catch {
    return { providers: {}, models: {} };
  }
}

function writeOwnerDeclaration(userData, patch = {}) {
  const file = accessFile(userData);
  if (!file) return { ok: false, error: "no FRIDAY folder selected yet" };
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    raw = {};
  }
  const block = raw._owner && typeof raw._owner === "object" ? raw._owner : {};
  const providers = { ...(block.providers || {}) };
  const models = { ...(block.models || {}) };
  const id = String(patch.providerId || "");
  if (id && patch.ownerFreeTier != null) {
    providers[id] = { ...(providers[id] || {}), ownerFreeTier: Boolean(patch.ownerFreeTier) };
  }
  if (
    id &&
    patch.modelId &&
    (patch.mark === "free" || patch.mark === "paid" || patch.mark === "auto")
  ) {
    const key = `${id}/${patch.modelId}`;
    if (patch.mark === "auto") delete models[key];
    else models[key] = patch.mark;
  }
  raw._owner = { providers, models };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  return { ok: true, declarations: { providers, models } };
}

/**
 * Applies the owner's tier to one provider's real model list.
 * Free is fail-closed: no free-class evidence means an empty list, never the
 * leftover paid/unknown catalogue.
 */
function filterByTier(models, tier, providerId = null) {
  return modelAccess.filterByTier(models, tier, providerId);
}

/* ------------------------------------------------------------------ the main runner
 * A local model has one name, its tag, and rows, picks and bookings are kept under it. Which program serves it now is
 * asked here and nowhere else: llama.cpp first (electron/llama-service.cjs), and what follows in each function is the way
 * through Ollama. main.cjs hands both services in; without them (a test, a script) everything goes through Ollama.
 */
let mainRunner = null;
let memoryRunner = null;
function setMainRunner(service, embedder = null) {
  mainRunner = service || null;
  memoryRunner = embedder || null;
}
/** The runner of own models in the ONNX format (electron/onnx-runner.cjs), handed in the same way. */
let onnxRunner = null;
function setOnnxRunner(runner) {
  onnxRunner = runner || null;
}

/** Its row in the lists. Nothing is asked over the network: it starts by itself, so a model on disk can answer. */
function onnxEngine() {
  const models = (onnxRunner?.list() || []).filter((model) => model.kind === "chat");
  const able = models.length > 0 && require("./onnx-runner.cjs").ready("chat");
  return {
    id: "onnx",
    name: LOCAL_ENGINES.onnx.name,
    kind: "local",
    endpoint: `${LOCAL_ENGINES.onnx.endpoint}/v1`,
    online: able,
    latencyMs: null,
    error: able
      ? null
      : models.length
        ? "the ONNX runner package is not installed"
        : "no ONNX chat model",
    models: models.map((model) => ({
      id: model.tag,
      name: model.tag,
      provider: "onnx",
      kind: "local",
      sizeGb: gb(model.bytes),
      format: "ONNX",
      // It answers plain chat: this server takes no tools and no pictures.
      catalogue: { name: model.tag, capabilities: ["completion"] },
    })),
  };
}
/** Would a turn of this model go to llama.cpp now? Its server starts by itself with the first one. */
const mainRunnerServes = (tag) => Boolean(mainRunner?.serves(tag));

/** When Ollama last answered. A closed port costs two seconds to ask on Windows, so it is only asked after a sign of life. */
let ollamaSeenAt = 0;
const OLLAMA_SEEN_MS = 2 * 60 * 1000;
const ollamaSeen = () => Date.now() - ollamaSeenAt < OLLAMA_SEEN_MS;

/**
 * Have llama.cpp hold this model. Null when it does not take it: the caller goes on with Ollama. A copy Ollama still holds
 * from before goes first, so one model never fills the memory twice.
 */
async function onMainRunner(tag) {
  if (!mainRunner) return null;
  if (mainRunnerServes(tag) && ollamaSeen() && !mainRunner.residents().some((m) => m.id === tag)) {
    const held = await ollamaResidents(OLLAMA, 1500);
    if (held.models.some((m) => sameCtxTag(m.id, tag))) await unloadFromOllama(tag);
  }
  const got = await mainRunner.ensure(tag);
  // Called off (Stop, or a voice load that needs the place): the next runner must not load it after all.
  if (got.ok || got.busy || got.stopped) return got;
  if (got.tried) mainRunner.noteFallback(tag, "ollama", got.reason);
  return null;
}

/** Ollama for a model llama.cpp could not take: started when it is down. The caller holds the load slot already. */
async function ollamaInstead() {
  if (!mainRunner || (await ollamaModels()).online) return;
  await startEngineNow("ollama").catch(() => null);
}

function ollamaListError(res) {
  if (!res || res.ok) return null;
  return res.status ? res.error || `HTTP ${res.status}` : "Ollama not running";
}

function ollamaCatalog(body) {
  return (body?.models || []).map((m) => ({
    id: m.name,
    name: m.name,
    provider: "ollama",
    kind: "local",
    sizeGb: gb(m.size),
    family: m.details?.family || null,
    parameters: m.details?.parameter_size || null,
    quantization: m.details?.quantization_level || null,
    format: m.details?.format || "gguf",
    installedAt: m.modified_at || null,
    catalogue: m,
  }));
}

async function ollamaModels(base = OLLAMA) {
  const root = String(base || OLLAMA).replace(/\/+$/, "");
  const res = await request(`${root}/api/tags`, { timeout: 4000 });
  if (!res.ok)
    return {
      online: false,
      latencyMs: null,
      models: [],
      error: ollamaListError(res),
    };
  if (root === OLLAMA) ollamaSeenAt = Date.now();
  return {
    online: true,
    latencyMs: res.latencyMs,
    error: null,
    models: ollamaCatalog(res.body),
  };
}

/** Ollama names the window "<architecture>.context_length"; "general.context_length" is not a real key. */
function contextLengthOf(info) {
  if (!info || typeof info !== "object") return null;
  for (const [key, value] of Object.entries(info)) {
    if (!key.endsWith(".context_length")) continue;
    const tokens = Number(value);
    if (tokens > 0) return tokens;
  }
  return Number(info["general.context_length"]) > 0 ? Number(info["general.context_length"]) : null;
}

/**
 * What a running Ollama says about a model it holds (window, abilities), read through /api/show.
 * Cached per model and rate limited: a fresh answer lives 10 minutes, a failed one 2 minutes, and a routing refresh
 * reads at most `budget` new models, so an owner with 40 models never gets 40 requests at once. Read-only.
 */
const SHOW_TTL_MS = 10 * 60 * 1000;
const SHOW_FAIL_TTL_MS = 2 * 60 * 1000;
const SHOW_BUDGET = 6;
const showCache = new Map();

async function ollamaFacts(
  ids,
  { show = ollamaShow, now = Date.now(), budget = SHOW_BUDGET } = {},
) {
  const out = new Map();
  const todo = [];
  for (const id of ids) {
    const hit = showCache.get(id);
    if (hit && now - hit.at < (hit.facts ? SHOW_TTL_MS : SHOW_FAIL_TTL_MS)) {
      if (hit.facts) out.set(id, hit.facts);
    } else todo.push(id);
  }
  await Promise.all(
    todo.slice(0, budget).map(async (id) => {
      let facts = null;
      try {
        const res = await show(id);
        if (res?.ok) facts = { contextLength: res.contextLength, capabilities: res.capabilities };
      } catch {
        /* an engine that does not answer simply has no facts */
      }
      showCache.set(id, { at: now, facts });
      if (facts) out.set(id, facts);
    }),
  );
  return out;
}

/** The catalogue row with what the engine said folded in as source-declared evidence (window and abilities). */
function withEngineFacts(catalogue, facts) {
  if (!facts) return catalogue;
  const base = catalogue && typeof catalogue === "object" ? catalogue : {};
  return {
    ...base,
    ...(facts.contextLength
      ? { model_info: { ...(base.model_info || {}), "engine.context_length": facts.contextLength } }
      : {}),
    ...(facts.capabilities ? { capabilities: facts.capabilities } : {}),
  };
}

async function ollamaShow(model) {
  const res = await request(`${OLLAMA}/api/show`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: model }),
    timeout: 8000,
  });
  if (!res.ok) return { ok: false, error: res.error || `HTTP ${res.status}` };
  return {
    ok: true,
    parameters: res.body?.details?.parameter_size || null,
    quantization: res.body?.details?.quantization_level || null,
    family: res.body?.details?.family || null,
    contextLength: contextLengthOf(res.body?.model_info),
    capabilities: Array.isArray(res.body?.capabilities)
      ? res.body.capabilities.map((c) => String(c).toLowerCase()).slice(0, 16)
      : null,
    license: res.body?.license ? String(res.body.license).slice(0, 400) : null,
    template: res.body?.template || null,
  };
}

/**
 * Real streamed pull from the official Ollama registry.
 * `onEvent` receives genuine byte counters from the server, never estimates.
 */
async function ollamaPull(model, onEvent, signal) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(`${OLLAMA}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: model, stream: true }),
      signal,
    });
  } catch (err) {
    return {
      ok: false,
      error: `Ollama is not reachable on ${OLLAMA} — ${String(err.message || err)}`,
    };
  }
  if (!res.ok || !res.body) return { ok: false, error: `Ollama returned HTTP ${res.status}` };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let lastError = null;

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const text = line.trim();
      if (!text) continue;
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        continue;
      }
      if (payload.error) {
        lastError = payload.error;
        continue;
      }
      const total = Number(payload.total || 0);
      const completed = Number(payload.completed || 0);
      const elapsed = Math.max(0.001, (Date.now() - started) / 1000);
      onEvent?.({
        status: payload.status || "working",
        digest: payload.digest || null,
        gbTotal: gb(total),
        gbDone: gb(completed),
        progress: total > 0 ? Math.min(100, (completed / total) * 100) : null,
        speedMbps: completed > 0 ? Number((completed / 1024 ** 2 / elapsed).toFixed(1)) : 0,
        etaSeconds:
          total > completed && completed > 0
            ? Math.round((total - completed) / (completed / elapsed))
            : 0,
      });
    }
  }
  if (lastError) return { ok: false, error: lastError };
  return { ok: true, model, elapsedMs: Date.now() - started };
}

/**
 * Delete a model for good, wherever it lies: FRIDAY's own folder of it, and Ollama's store through Ollama itself. Only
 * the owner's Delete calls this. It leaves memory first, so no program holds a file that is about to go.
 */
async function ollamaDelete(model) {
  if (!mainRunner) return deleteInOllama(model);
  await mainRunner.refreshFiles();
  await mainRunner.unload(model).catch(() => null);
  const files = require("./chat-files.cjs");
  const own = files.remove(model, { root: paths.root() || "" });
  const inStore = files.find(model, { root: "" })?.source === "ollama";
  if (inStore) await ollamaInstead();
  let done = { ok: own.ok, ...(own.ok ? {} : { error: own.error }) };
  // A model that only Ollama knows, and one that both have: Ollama lets go of its part.
  if (inStore || !own.removed.length) done = await deleteInOllama(model);
  await mainRunner.filesChanged().catch(() => null);
  return done;
}

async function deleteInOllama(model) {
  const res = await request(`${OLLAMA}/api/delete`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: model }),
    timeout: 15000,
  });
  return res.ok ? { ok: true } : { ok: false, error: res.error || `HTTP ${res.status}` };
}

/** A real one-token generation, used for load/health and honest tok/s. */
async function ollamaProbeRun(model, prompt = "Reply with the single word: ready.") {
  const main = await onMainRunner(model);
  if (main?.busy || main?.stopped) return { ok: false, error: main.reason };
  if (main) {
    const seen = await mainRunner.test(model, prompt);
    if (seen.ok) return seen;
    mainRunner.noteFallback(model, "ollama", seen.error);
  }
  await ollamaInstead();
  const started = Date.now();
  const res = await request(`${OLLAMA}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, prompt, stream: false, options: { num_predict: 12 } }),
    timeout: 120000,
  });
  if (!res.ok) return { ok: false, error: res.error || `HTTP ${res.status}` };
  const b = res.body || {};
  const evalCount = Number(b.eval_count || 0);
  const evalNs = Number(b.eval_duration || 0);
  return {
    ok: true,
    latencyMs: res.latencyMs,
    firstTokenMs: b.prompt_eval_duration ? Math.round(b.prompt_eval_duration / 1e6) : null,
    tokensPerSec:
      evalNs > 0 && evalCount > 0 ? Number((evalCount / (evalNs / 1e9)).toFixed(1)) : null,
    promptTokensPerSec:
      b.prompt_eval_count && b.prompt_eval_duration
        ? Math.round(b.prompt_eval_count / (b.prompt_eval_duration / 1e9))
        : null,
    totalMs: Date.now() - started,
    response: String(b.response || "")
      .trim()
      .slice(0, 200),
  };
}

/**
 * One tiny real question to a model on a local OpenAI-compatible engine, so a
 * model only reads "ready" after it answered. The first call can include
 * loading the weights, so it waits far longer than a normal chat.
 */
async function engineProbeRun(
  id,
  model,
  prompt = "Reply with the single word: ready.",
  { kind = "chat", fetchImpl = fetch } = {},
) {
  const base = localEndpointCandidates(id)[0];
  if (!base) return { ok: false, error: `no endpoint for ${id}` };
  if (kind === "ear") return transcriptionProbeRun(base, model, fetchImpl);
  const res = await request(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: 16,
      stream: false,
    }),
    timeout: 300000,
  });
  if (!res.ok) return { ok: false, error: res.error || `HTTP ${res.status}` };
  const text = String(res.body?.choices?.[0]?.message?.content || "").trim();
  return text
    ? { ok: true, latencyMs: res.latencyMs, response: text.slice(0, 200) }
    : { ok: false, error: "empty answer" };
}

/** One second of quiet as a WAV file (16 kHz, 16 bit, one channel): enough to prove that an ear loads and answers. */
function quietWav(seconds = 1, rate = 16000) {
  const bytes = Math.round(seconds * rate) * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF", 0, "latin1");
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write("WAVEfmt ", 8, "latin1");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "latin1");
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

/** The test of a speech-to-text model: it must answer the transcription call. Silence has no words, so empty text passes. */
async function transcriptionProbeRun(base, model, fetchImpl) {
  const started = Date.now();
  try {
    const form = new FormData();
    form.append("model", model);
    form.append("file", new Blob([quietWav()], { type: "audio/wav" }), "quiet.wav");
    const res = await fetchImpl(`${base}/v1/audio/transcriptions`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(300000),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || typeof body?.text !== "string")
      return { ok: false, error: errorLine(body) || `HTTP ${res.status}` };
    return { ok: true, latencyMs: Date.now() - started, response: body.text.slice(0, 200) };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

const errorLine = (body) => {
  const said = body?.error?.message || body?.error || body?.detail || "";
  return typeof said === "string" ? said.slice(0, 200) : "";
};

/** The test of a memory (embedding) model: one short text must come back as numbers. */
async function ollamaEmbedProbe(model) {
  const at = await memoryRunner?.open(model).catch(() => null);
  if (at?.ok) {
    const res = await request(`${at.base}/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${at.key}` },
      body: JSON.stringify({ model, input: ["ready"] }),
      timeout: 60000,
    });
    const vector = res.body?.data?.[0]?.embedding;
    if (res.ok && Array.isArray(vector) && vector.length)
      return { ok: true, latencyMs: res.latencyMs, dimensions: vector.length, runner: "llamacpp" };
  }
  await ollamaInstead();
  const res = await request(`${OLLAMA}/api/embed`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, input: "ready" }),
    timeout: 120000,
  });
  if (!res.ok) return { ok: false, error: res.error || `HTTP ${res.status}` };
  const vector = res.body?.embeddings?.[0];
  return Array.isArray(vector) && vector.length
    ? { ok: true, latencyMs: res.latencyMs, dimensions: vector.length }
    : { ok: false, error: "it answered without a vector" };
}

/** Take a model out of memory, whichever runner holds it. */
async function ollamaUnload(model) {
  const main = await mainRunner?.unload(model);
  return main?.held
    ? { ok: main.ok, ...(main.error ? { error: main.error } : {}) }
    : unloadFromOllama(model);
}

/** Ollama keeps a model resident; keep_alive: 0 unloads it for real. */
async function unloadFromOllama(model) {
  const res = await request(`${OLLAMA}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, keep_alive: 0, prompt: "" }),
    timeout: 15000,
  });
  return res.ok ? { ok: true } : { ok: false, error: res.error || `HTTP ${res.status}` };
}

/**
 * The one context window FRIDAY asks Ollama for. Order: the owner's FRIDAY_OLLAMA_NUM_CTX (a number, or off) always
 * wins; then the window the setup plan says this PC carries (`plan.chat.numCtx` of electron/setup-plan.cjs, from the
 * CURRENT hardware facts, see `refreshChatPlan`); and only when no plan could be built the recorded default
 * (ollamaSettings.options.num_ctx, 8192) cut down by the RAM ladder below. The kernel reads the same record
 * (kernel/router.py `ollama_num_ctx`), so the warm-up and the chat ask Ollama for one window and never reload the model.
 */
const NUM_CTX_DEFAULT = 8192;
const NUM_CTX_MIN = 2048;
// A tampered plan record can never ask Ollama for more than this (kernel/router.py `_MAX_NUM_CTX` is the same value).
const NUM_CTX_MAX = 131072;
// The fast model of the pair gets its own planned window up to this (kernel/router.py `_FAST_MAX_NUM_CTX`): 4k was
// too small for a chat turn with the identity, memory and tools, and Ollama refused it as over its context length.
const NUM_CTX_FAST_MAX = 8192;
// The fallback ladder, used only when the plan cannot be built.
const NUM_CTX_BY_RAM_GB = [
  [6, 2048],
  [9, 4096],
  [12, 6144],
];

/** "Qwen3.5:2B", "qwen3.5:2b:latest" and "hf.co/org/qwen3.5:2b" are one tag. */
function ctxTagKey(value) {
  const t = typeof value === "string" ? value.trim().toLowerCase() : "";
  return t.endsWith(":latest") ? t.slice(0, -7) : t;
}

function sameCtxTag(a, b) {
  const x = ctxTagKey(a);
  const y = ctxTagKey(b);
  return Boolean(x) && Boolean(y) && (x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`));
}

function readChatTiers(tiers) {
  if (tiers !== undefined) return tiers;
  try {
    return require("./resource-paths.cjs").readConfigJson("chat-tiers.json", null)?.value;
  } catch {
    return null;
  }
}

/**
 * The window the plan assigns to `model`, or null when the plan has none for it. The planned chat model gets
 * `chat.numCtx` (never above its native context). The fast model of the pair gets its own planned window
 * (`chat.fast.numCtx`, else the voice record's `ctx`, else the plan's window), at most 8192 and never above its native
 * context, one value for the warm-up and every turn whatever the lane, so Ollama never reloads it. Any other model was
 * not what the plan measured: it gets the plan's window at most up to the recorded default (8192), and never above its
 * native context when the table knows it. kernel/router.py `planned_num_ctx` is the same rule.
 */
function plannedNumCtx(chat, model, cfg) {
  const planned = chat?.numCtx;
  if (!Number.isInteger(planned) || planned < NUM_CTX_MIN || !ctxTagKey(model)) return null;
  const native = (tag) => {
    const row = (Array.isArray(cfg?.tiers) ? cfg.tiers : []).find((t) => sameCtxTag(t?.tag, tag));
    return Number.isFinite(row?.contextK) && row.contextK > 0 ? row.contextK * 1024 : Infinity;
  };
  if (sameCtxTag(chat.tag, model)) return Math.min(planned, native(model), NUM_CTX_MAX);
  const fast = chat.fast && typeof chat.fast === "object" ? chat.fast : null;
  if (fast && sameCtxTag(fast.tag, model) && Number.isInteger(fast.numCtx) && fast.numCtx > 0) {
    return Math.max(NUM_CTX_MIN, Math.min(fast.numCtx, NUM_CTX_FAST_MAX, native(model)));
  }
  // A model that stands in for the planned voice brain gets the window that was planned for it beside the ear.
  const speaks = (Array.isArray(chat.voiceBrain?.order) ? chat.voiceBrain.order : []).find((o) =>
    sameCtxTag(o?.tag, model),
  );
  if (speaks && Number.isInteger(speaks.numCtx) && speaks.numCtx > 0) {
    return Math.max(NUM_CTX_MIN, Math.min(speaks.numCtx, NUM_CTX_FAST_MAX, native(model)));
  }
  const twins = [chat.voice?.tag, ...setupPlan.voiceModelTags(cfg ? { tiers: cfg } : {})];
  if (twins.some((tag) => sameCtxTag(tag, model))) {
    const own = Number.isInteger(chat.voice?.ctx) && chat.voice.ctx > 0 ? chat.voice.ctx : planned;
    return Math.max(NUM_CTX_MIN, Math.min(own, NUM_CTX_FAST_MAX, native(model)));
  }
  return Math.min(planned, NUM_CTX_DEFAULT, native(model), NUM_CTX_MAX);
}

function ollamaNumCtx({
  ramGb = os.totalmem() / 1024 ** 3,
  env = process.env,
  tiers = undefined,
  model = undefined,
  chat = undefined,
} = {}) {
  const raw = String(env.FRIDAY_OLLAMA_NUM_CTX || "")
    .trim()
    .toLowerCase();
  if (["0", "off", "none", "false"].includes(raw)) return null;
  if (/^\d+$/.test(raw) && Number(raw) >= NUM_CTX_MIN) return Number(raw);
  const plan = readChatTiers(tiers);
  const fromPlan = plannedNumCtx(chat === undefined ? chatPlanCache?.chat : chat, model, plan);
  if (fromPlan !== null) return fromPlan;
  const configured = plan?.ollamaSettings?.options?.num_ctx;
  const window = Number.isInteger(configured) && configured > 0 ? configured : NUM_CTX_DEFAULT;
  if (Number.isFinite(ramGb)) {
    for (const [ceiling, cap] of NUM_CTX_BY_RAM_GB) {
      if (ramGb < ceiling) return Math.max(NUM_CTX_MIN, Math.min(window, cap));
    }
  }
  return Math.max(NUM_CTX_MIN, window);
}

/**
 * The plan of THIS PC's chat model, from the current hardware facts (electron/setup-plan.cjs, the function the setup
 * used), kept per process and re-read after CHAT_PLAN_TTL_MS. Free disk is left out (it only decides what to
 * download); the plan's fingerprint says whether the PC changed. A changed plan is recorded for the kernel in
 * <FRIDAY_ROOT>/runtime/chat-ctx.json. Resolves null when no plan can be built (the RAM ladder then stands). Never throws.
 * `options`: `facts`, `detect()` (facts), `tiers`, `now()`, `force`, `root`.
 */
const CHAT_PLAN_TTL_MS = 15 * 60 * 1000;
let chatPlanCache = null;
let chatPlanJob = null;
let recordedPlan = { root: null, at: 0, chat: null };
/** What the live ear really took on this card (GB), once it was measured; the plan's estimate stands until then. */
let measuredEarGb = null;

/** Tell the plan the ear's measured video memory. A value out of any ear's range is ignored. Returns whether it changed. */
function setEarVramGb(gb) {
  const n = Math.round(Number(gb) * 10) / 10;
  if (!(n >= 0.3 && n <= 5) || n === measuredEarGb) return false;
  measuredEarGb = n;
  chatPlanCache = null;
  return true;
}

async function measureChatFacts(options) {
  if (typeof options.detect === "function") return options.detect();
  const hardware = require("./hardware.cjs");
  const detected = await hardware.detectHardware({ root: paths.root() || null });
  return hardware.hardwareFacts(detected);
}

/**
 * Planning uses total capacity only. Free RAM and free video memory are a live guard (electron/resource-governor.cjs),
 * so the plan is identical at 2 GB and at 20 GB free: the live figures are dropped from the facts here.
 */
function planningFacts(facts) {
  return { ...facts, ramFreeGb: null, vramFreeGb: null };
}

function writeChatCtxRecord(record, root) {
  try {
    if (!root) return false;
    const file = path.join(root, "runtime", "chat-ctx.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** The speeds setup measured after its pulls (runtime/chat-speed.json, scripts/prefetch-models.cjs), for this PC only. */
function measuredSpeeds(root, fingerprint) {
  try {
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "chat-speed.json"), "utf8"),
    );
    if (record?.schema !== 1 || !fingerprint || record.fingerprint !== fingerprint) return null;
    const rows = Object.entries(record.measured || {})
      .map(([tag, row]) => [tag.toLowerCase(), Number(row?.tokPerS)])
      .filter(([, speed]) => speed > 0);
    return rows.length ? Object.fromEntries(rows) : null;
  } catch {
    return null;
  }
}

async function computeChatPlan(options) {
  const now = typeof options.now === "function" ? options.now() : Date.now();
  try {
    const facts = {
      ...planningFacts(options.facts ?? (await measureChatFacts(options))),
      diskFreeGb: null,
    };
    // What Ollama holds only joins the lists of stand-ins (a model the table does not list); it never moves the plan.
    const held =
      options.installedModels ??
      (options.facts || options.detect
        ? []
        : ((await ollamaModels().catch(() => null))?.models || []).map((m) => ({
            name: m.name,
            size: m.catalogue?.size,
          })));
    const build = (measured) =>
      setupPlan.buildSetupPlan(facts, {
        ...(options.tiers ? { tiers: options.tiers } : {}),
        installedModels: held,
        ...(measuredEarGb ? { earVramGb: measuredEarGb } : {}),
        ...(measured ? { measured } : {}),
      });
    const first = build(null);
    // What setup measured on this very PC counts here too, or the app would plan the model setup found too slow.
    const seen = measuredSpeeds(options.root ?? paths.root(), first?.fingerprint);
    const plan = seen ? build(seen) : first;
    const picked = plan?.chat;
    const chat =
      picked?.tag && Number.isInteger(picked.numCtx) && picked.numCtx > 0
        ? {
            tag: picked.tag,
            numCtx: picked.numCtx,
            contextK: picked.contextK ?? null,
            // How this PC runs the model (key-value cache, flash attention, --fit-target, expert placement): the one
            // plan Ollama's variables, FRIDAY Core's launch and the kernel read (electron/setup-plan.cjs `runtime`).
            ...(picked.runtime && typeof picked.runtime === "object"
              ? { runtime: picked.runtime, device: picked.device ?? null }
              : {}),
            voice: picked.voice?.tag
              ? { tag: picked.voice.tag, ctx: picked.voice.ctx ?? null }
              : null,
            // The fast model of the pair and its own planned window (electron/setup-plan.cjs `fastModel`), read by
            // `plannedNumCtx` here and kernel/router.py `planned_num_ctx`, so the 2b gets the window setup measured.
            ...(picked.fastModel?.tag &&
            picked.fastModel.tag !== picked.tag &&
            Number.isInteger(picked.fastModel.numCtx) &&
            picked.fastModel.numCtx > 0
              ? { fast: { tag: picked.fastModel.tag, numCtx: picked.fastModel.numCtx } }
              : {}),
            // Who speaks and who writes on this PC, each with what stands in for it when it is not installed
            // (setup-plan.cjs voiceBrainFor, chatOrder, hardOrder): the router, the warm-up and the kernel read this record.
            ...(picked.voiceBrain ? { voiceBrain: picked.voiceBrain } : {}),
            ...(Array.isArray(picked.chatOrder) ? { chatOrder: picked.chatOrder } : {}),
            ...(Array.isArray(picked.hardOrder) ? { hardOrder: picked.hardOrder } : {}),
            ...(picked.placement?.kind
              ? { placement: { kind: picked.placement.kind, tokPerS: picked.placement.tokPerS } }
              : {}),
          }
        : null;
    const fingerprint = plan?.fingerprint || setupPlan.planFingerprint(plan);
    const changed =
      !chatPlanCache ||
      chatPlanCache.fingerprint !== fingerprint ||
      JSON.stringify(chatPlanCache.chat) !== JSON.stringify(chat);
    chatPlanCache = { chat, fingerprint, at: now };
    if (changed && chat)
      writeChatCtxRecord(
        { schema: 1, fingerprint, ...chat, ollamaEnv: picked?.settings?.env ?? {} },
        options.root ?? paths.root(),
      );
    return chat;
  } catch {
    return chatPlanCache?.chat ?? null;
  }
}

async function refreshChatPlan(options = {}) {
  const now = typeof options.now === "function" ? options.now() : Date.now();
  if (!options.force && chatPlanCache && now - chatPlanCache.at < CHAT_PLAN_TTL_MS)
    return chatPlanCache.chat;
  chatPlanJob ??= computeChatPlan(options).finally(() => {
    chatPlanJob = null;
  });
  return chatPlanJob;
}

/** The plan this process holds (tag, window, voiceBrain, chatOrder), or the one recorded for the kernel; null before either. */
function chatPlanNow(root = paths.root()) {
  if (chatPlanCache?.chat) return chatPlanCache.chat;
  // Before the first plan of this run the last one stands in, read at most twice a minute.
  if (recordedPlan.root === root && Date.now() - recordedPlan.at < 30_000) return recordedPlan.chat;
  recordedPlan = { root, at: Date.now(), chat: null };
  try {
    const found = JSON.parse(fs.readFileSync(path.join(root, "runtime", "chat-ctx.json"), "utf8"));
    if (found && typeof found.tag === "string") recordedPlan.chat = found;
  } catch {
    /* none yet */
  }
  return recordedPlan.chat;
}

function resetChatPlan() {
  chatPlanCache = null;
  chatPlanJob = null;
  measuredEarGb = null;
  recordedPlan = { root: null, at: 0, chat: null };
}

/**
 * How long Ollama keeps a warmed model: FRIDAY_OLLAMA_KEEP_ALIVE (a duration or whole seconds), then
 * ollamaSettings.keep_alive in config/chat-tiers.json (the plan the kernel follows too), then 20 minutes.
 */
const KEEP_ALIVE_DEFAULT = "20m";

function keepAliveValue(raw) {
  if (typeof raw === "number") return Number.isInteger(raw) ? raw : null;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const text = raw.trim();
  if (/^-?[0-9]+$/.test(text)) return Number(text);
  return /^[0-9]+(ms|s|m|h)$/.test(text) ? text : null;
}

/** The plan record (config/chat-tiers.json) unless a caller hands one in; null when it cannot be read. */
function chatTiersPlan(tiers) {
  if (tiers !== undefined) return tiers;
  try {
    return require("./resource-paths.cjs").readConfigJson("chat-tiers.json", null)?.value;
  } catch {
    return null;
  }
}

function ollamaKeepAlive({ env = process.env, tiers = undefined } = {}) {
  const fromEnv = keepAliveValue(env.FRIDAY_OLLAMA_KEEP_ALIVE);
  if (fromEnv !== null) return fromEnv;
  const plan = chatTiersPlan(tiers);
  return keepAliveValue(plan?.ollamaSettings?.keep_alive) ?? KEEP_ALIVE_DEFAULT;
}

const KEEP_ALIVE_EVICTABLE = "5m";

/**
 * keep_alive for one model: a pinned model (a live voice session's fast model, or one the owner keeps loaded) stays
 * resident (-1). Otherwise the row of `ollamaSettings.keepAliveByClass` for the model's class (`cls`: fast, best, embed,
 * vision, other or background; `best` when the caller names none) is the ceiling, the same table the kernel sends from
 * (kernel/router.py); FRIDAY's own idle sweep unloads sooner on a smaller PC. With no such row (an older plan record) a
 * model is evictable and is held for at most KEEP_ALIVE_EVICTABLE, or less when the configured window is shorter, so a
 * larger chat model on demand can take its place. FRIDAY_OLLAMA_KEEP_ALIVE still wins for all of it.
 */
function ollamaKeepAliveFor(
  model,
  { pinned = [], env = process.env, tiers = undefined, cls = undefined } = {},
) {
  const fromEnv = keepAliveValue(env.FRIDAY_OLLAMA_KEEP_ALIVE);
  if (fromEnv !== null) return fromEnv;
  const set = pinned instanceof Set ? pinned : new Set(pinned ?? []);
  if (model && set.has(model)) return -1;
  const byClass = chatTiersPlan(tiers)?.ollamaSettings?.keepAliveByClass;
  const classed =
    byClass && typeof byClass === "object" ? keepAliveValue(byClass[cls ?? "best"]) : null;
  if (classed !== null) return classed;
  const configured = ollamaKeepAlive({ env, tiers });
  const seconds = (v) => {
    if (typeof v === "number") return v < 0 ? Infinity : v;
    const m = /^([0-9]+)(ms|s|m|h)$/.exec(String(v));
    return m ? Number(m[1]) * { ms: 0.001, s: 1, m: 60, h: 3600 }[m[2]] : Infinity;
  };
  return seconds(configured) <= 300 ? configured : KEEP_ALIVE_EVICTABLE;
}

/**
 * Speculative decoding through Ollama. Some tags bring the model's own draft head (a draft layer, or heads inside the
 * file) and a depth for it (`draft_num_predict`). It is faster on most cards and slower on some PCs, so FRIDAY asks each
 * such model the same thing with and without it once, when it is installed or tested, and keeps the answer in
 * <root>/runtime/draft-speed.json. Until then the tag's own setting stands and nothing is sent. The depth is part of how
 * Ollama loads a model, so every request to one model carries the same value (kernel/router.py `ollama_draft_depth` reads
 * the same record); another value would load it again.
 */
const DRAFT_FILE = ["runtime", "draft-speed.json"];
const DRAFT_PROMPT =
  "Explain in about eighty words, in simple Hinglish, how to plan a small home party.";
let draftCache = { key: "", models: {} };

function draftRecords(root = paths.root()) {
  try {
    const file = path.join(root, ...DRAFT_FILE);
    const stat = fs.statSync(file);
    const key = `${file}|${stat.mtimeMs}|${stat.size}`;
    if (draftCache.key !== key) {
      const found = JSON.parse(fs.readFileSync(file, "utf8"));
      draftCache = { key, models: found?.schema === 1 && found.models ? found.models : {} };
    }
    return draftCache.models;
  } catch {
    return {};
  }
}

/** `{ draft_num_predict }` of a model that was measured on this PC (0 where drafting lost), else nothing. */
function ollamaDraftOptions(model, records = draftRecords()) {
  const row = records[ctxTagKey(model)];
  if (!row || !Number.isInteger(row.depth) || row.depth < 1) return {};
  return { draft_num_predict: row.enabled === true ? row.depth : 0 };
}

/** The draft depth a tag brings, from Ollama's own description of it (`/api/show`), or 0 when it has no draft head. */
function draftDepthOf(show) {
  const set = /^\s*draft_num_predict\s+(\d+)/m.exec(String(show?.parameters || ""));
  if (set) return Math.min(16, Number(set[1]));
  const info = show?.model_info && typeof show.model_info === "object" ? show.model_info : {};
  const heads = Object.entries(info).some(
    ([k, v]) => k.endsWith(".nextn_predict_layers") && Number(v) > 0,
  );
  return heads ? 2 : 0;
}

/**
 * Measure once whether a model's own draft head pays on this PC. `{ measured, depth, base, spec, enabled }`; `measured:
 * false` with a reason when it has none, was measured already or could not be read. Never throws.
 */
async function measureDraft(
  model,
  { root = paths.root(), ask = request, force = false, now = Date.now } = {},
) {
  try {
    const key = ctxTagKey(model);
    if (!root || !key) return { measured: false, reason: "no-model" };
    const known = draftRecords(root)[key];
    if (known && !force) return { measured: false, reason: "known", ...known };
    const main = ask === request && mainRunnerServes(model) ? mainRunner.fileOf(model) : null;
    const show = main
      ? null
      : await ask(`${OLLAMA}/api/show`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model }),
          timeout: 10000,
        });
    const depth = main
      ? Math.min(
          16,
          Number(main.params?.draft_num_predict) || (main.draft || main.draftLayers ? 2 : 0),
        )
      : show?.ok
        ? draftDepthOf(show.body)
        : 0;
    if (!depth) return { measured: false, reason: "no-draft-head" };
    const window = ollamaNumCtx({ model });
    const rate = async (draft) => {
      if (main) return mainRunner.speedWithDraft(model, draft, DRAFT_PROMPT);
      const res = await ask(`${OLLAMA}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          prompt: DRAFT_PROMPT,
          stream: false,
          think: false,
          options: {
            ...(window ? { num_ctx: window } : {}),
            num_predict: 96,
            temperature: 0,
            draft_num_predict: draft,
          },
        }),
        timeout: 180000,
      });
      const count = Number(res?.body?.eval_count);
      const nanos = Number(res?.body?.eval_duration);
      return res?.ok && count >= 16 && nanos > 0 ? count / (nanos / 1e9) : null;
    };
    const base = await rate(0);
    const spec = base === null ? null : await rate(depth);
    if (base === null || spec === null) return { measured: false, reason: "not-readable" };
    const verdict = require("./llama-runtime.cjs").speculativeDecision({
      baseTokPerSec: base,
      specTokPerSec: spec,
      ownHead: true,
      depth,
    });
    const row = {
      depth,
      base: Math.round(base * 10) / 10,
      spec: Math.round(spec * 10) / 10,
      enabled: verdict.enabled,
      at: new Date(now()).toISOString(),
    };
    const file = path.join(root, ...DRAFT_FILE);
    const models = { ...draftRecords(root), [key]: row };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ schema: 1, models }, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
    return { measured: true, ...row };
  } catch (error) {
    return { measured: false, reason: String(error?.message || error) };
  }
}

/** The options every request to one Ollama model shares: its window and its draft depth. */
function ollamaLoadOptions(model, options = {}) {
  const window = ollamaNumCtx({ ...options, model });
  return { ...(window ? { num_ctx: window } : {}), ...ollamaDraftOptions(model) };
}

/** The warm-up request: an empty prompt loads the model; the window is the chat's, so the chat does not reload it. */
function ollamaWarmBody(model, keepAlive = undefined, options = {}) {
  keepAlive = keepAlive === undefined ? ollamaKeepAlive(options) : keepAlive;
  const load = ollamaLoadOptions(model, options);
  return {
    model,
    prompt: "",
    keep_alive: keepAlive,
    stream: false,
    ...(Object.keys(load).length ? { options: load } : {}),
  };
}

/**
 * Load a model into memory now and keep it there, so the first spoken question after a quiet spell does not wait
 * for it to load. An empty prompt loads without generating anything. Best effort: no Ollama, no harm.
 */
async function ollamaWarm(model, keepAlive = undefined, options = {}) {
  if (!model) return { ok: false, error: "no model" };
  if (keepAlive === undefined) keepAlive = ollamaKeepAliveFor(model, options);
  await refreshChatPlan();
  const held = await onMainRunner(model);
  if (held)
    return held.ok
      ? { ok: true, runner: "llamacpp", cold: held.cold }
      : { ok: false, runner: "llamacpp", error: held.reason };
  await ollamaInstead();
  const res = await request(`${OLLAMA}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ollamaWarmBody(model, keepAlive)),
    timeout: 60000,
  });
  return res.ok ? { ok: true } : { ok: false, error: res.error || `HTTP ${res.status}` };
}

/** The chat and memory models in memory now, in both runners: `ok` when at least one of them answered. */
async function ollamaRunning(base = OLLAMA) {
  if (!mainRunner || String(base || OLLAMA).replace(/\/+$/, "") !== OLLAMA)
    return ollamaResidents(base);
  const [ollama, main] = await Promise.all([ollamaResidents(base), mainRunner.running()]);
  return { ok: ollama.ok || mainRunner.isRunning(), models: [...main, ...ollama.models] };
}

/** Models Ollama holds in memory, straight from /api/ps. */
async function ollamaResidents(base = OLLAMA, timeout = 3000) {
  const root = String(base || OLLAMA).replace(/\/+$/, "");
  const res = await request(`${root}/api/ps`, { timeout });
  if (!res.ok) return { ok: false, models: [] };
  if (root === OLLAMA) ollamaSeenAt = Date.now();
  return {
    ok: true,
    models: (res.body?.models || []).map((m) => ({
      id: m.name,
      sizeGb: gb(m.size),
      vramGb: gb(m.size_vram),
      expiresAt: m.expires_at || null,
    })),
  };
}

// ------------------------------------------------- local OpenAI-compatible
function localEndpointCandidates(id, userData = null) {
  const spec = LOCAL_ENGINES[id];
  if (!spec) return [];
  const configured = userData ? readEndpoints(userData)[id] : null;
  const fromEnv = spec.env ? cleanBase(process.env[spec.env]) : null;
  return [
    ...new Set(
      [configured, fromEnv, spec.endpoint, ...(spec.alternates || [])]
        .map(cleanBase)
        .filter((value) => value && /^https?:\/\//i.test(value)),
    ),
  ];
}

/**
 * LM Studio native lists say which models are loaded. The OpenAI-compatible
 * list can include every download when JIT is on, and chatting with one of
 * those returns "No models loaded". Only a loaded row is routable.
 * Sources: https://lmstudio.ai/docs/developer/rest/list and
 * https://lmstudio.ai/docs/developer/openai-compat/models
 */
function lmStudioCatalog(body, kind) {
  if (kind === "v1") {
    const rows = Array.isArray(body?.models)
      ? body.models
      : Array.isArray(body?.data)
        ? body.data
        : [];
    return rows
      .map((row) => ({
        id: String(row?.key || row?.id || ""),
        loaded: Array.isArray(row?.loaded_instances) && row.loaded_instances.length > 0,
        raw: row,
      }))
      .filter((row) => row.id);
  }
  if (kind === "v0") {
    const rows = Array.isArray(body?.data) ? body.data : [];
    return rows
      .map((row) => ({
        id: String(row?.id || ""),
        loaded: row?.state === "loaded",
        raw: row,
      }))
      .filter((row) => row.id);
  }
  const rows = Array.isArray(body?.data) ? body.data : [];
  // The OpenAI list is what that server will serve. JIT may include every
  // download; a later "load a model" reply marks that id unavailable.
  return rows
    .map((row) => ({ id: String(row?.id || ""), loaded: true, raw: row }))
    .filter((row) => row.id);
}

function lmStudioResult(endpoint, rows, latencyMs) {
  const loaded = rows.filter((row) => row.loaded);
  const held = rows.filter((row) => !row.loaded);
  const notice = "model not loaded in LM Studio";
  return {
    id: "lmstudio",
    name: "LM Studio",
    kind: "local",
    endpoint,
    online: true,
    latencyMs: latencyMs || null,
    error: loaded.length ? null : held.length ? notice : "LM Studio running, no model loaded",
    models: [
      ...loaded.map((row) => ({
        id: row.id,
        name: row.id,
        provider: "lmstudio",
        kind: "local",
        sizeGb: 0,
        format: "server",
        loaded: true,
        catalogue: row.raw,
      })),
      ...held.map((row) => ({
        id: row.id,
        name: row.id,
        provider: "lmstudio",
        kind: "local",
        sizeGb: 0,
        format: "server",
        loaded: false,
        notice,
        catalogue: row.raw,
      })),
    ],
  };
}

async function lmStudioEngine(endpoints) {
  const fallback = endpoints[0] || LOCAL_ENGINES.lmstudio.endpoint;
  let lastError = "LM Studio is not running";
  for (const candidate of endpoints) {
    const native = await request(`${candidate}/api/v1/models`, { timeout: 2500 });
    if (native.ok) {
      return lmStudioResult(candidate, lmStudioCatalog(native.body, "v1"), native.latencyMs);
    }
    const legacy = await request(`${candidate}/api/v0/models`, { timeout: 2500 });
    if (legacy.ok) {
      return lmStudioResult(candidate, lmStudioCatalog(legacy.body, "v0"), legacy.latencyMs);
    }
    const compat = await request(`${candidate}${localEngines.modelsPath("lmstudio")}`, {
      timeout: 2500,
    });
    if (compat.ok) {
      return lmStudioResult(candidate, lmStudioCatalog(compat.body, "openai"), compat.latencyMs);
    }
    lastError = native.error || legacy.error || compat.error || lastError;
  }
  return {
    id: "lmstudio",
    name: "LM Studio",
    kind: "local",
    endpoint: fallback,
    online: false,
    latencyMs: null,
    error: lastError,
    models: [],
  };
}

async function localEngine(id, userData = null) {
  const spec = LOCAL_ENGINES[id];
  const endpoints = localEndpointCandidates(id, userData);
  if (id === "lmstudio") return lmStudioEngine(endpoints);
  if (id === "onnx") return onnxEngine();
  let endpoint = endpoints[0] || spec.endpoint;
  let res = null;
  for (const candidate of endpoints) {
    const attempt = await request(`${candidate}${localEngines.modelsPath(id)}`, { timeout: 2500 });
    if (!res) res = attempt;
    if (!attempt.ok) continue;
    endpoint = candidate;
    res = attempt;
    break;
  }
  res ||= { ok: false, status: 0, error: "no endpoint configured", body: null };
  return {
    id,
    name: spec.name,
    kind: "local",
    endpoint,
    online: res.ok,
    latencyMs: res.ok ? res.latencyMs : null,
    error: res.ok ? null : res.error || `no response on ${endpoints.join(" or ")}`,
    models: res.ok
      ? (res.body?.data || []).map((m) => ({
          id: m.id,
          name: m.id,
          provider: id,
          kind: "local",
          sizeGb: 0,
          format: "server",
          catalogue: m,
        }))
      : [],
  };
}

// ------------------------------------------------------------------- cloud
/** OpenAI-compatible list shape, with the provider parser as a fallback. */
function listModelIds(spec, body, custom) {
  const openAiShape = Array.isArray(body?.data)
    ? body.data.map((m) => String(m?.id || m?.name || "")).filter(Boolean)
    : [];
  if (custom) return openAiShape.length ? openAiShape : safeList(spec, body);
  const native = safeList(spec, body);
  return native.length ? native : openAiShape;
}

function withParam(url, key, value) {
  const next = new URL(url);
  next.searchParams.set(key, String(value));
  return next.toString();
}

const MAX_LIST_PAGES = 10;

/**
 * Follow a provider's documented next-page cursor so a long catalogue is read
 * whole. Rows from every page are merged into the first page's shape; a page
 * that fails keeps the rows already read.
 */
async function followPages(spec, first, url, headers, fetchPage = request) {
  if (typeof spec.nextPage !== "function" || !first?.ok) return first;
  const key = Array.isArray(first.body?.data) ? "data" : "models";
  const rows = Array.isArray(first.body?.[key]) ? [...first.body[key]] : [];
  let body = first.body || {};
  let next = spec.nextPage(body, url);
  const seen = new Set([url]);
  for (let page = 1; next && page < MAX_LIST_PAGES && !seen.has(next); page += 1) {
    seen.add(next);
    const res = await fetchPage(next, { headers, timeout: 8000 });
    if (!res?.ok || !Array.isArray(res.body?.[key])) break;
    rows.push(...res.body[key]);
    body = res.body;
    next = spec.nextPage(body, next);
  }
  return { ...first, body: { ...first.body, [key]: rows } };
}

function listModelEntries(spec, body, custom) {
  const ids = listModelIds(spec, body, custom);
  const rows = Array.isArray(body?.data)
    ? body.data
    : Array.isArray(body?.models)
      ? body.models
      : Array.isArray(body?.result)
        ? // Cloudflare: the id is in `name`, the kind of model in `task.name`.
          body.result.map((row) => ({ ...row, id: row?.name, task: row?.task?.name }))
        : Array.isArray(body)
          ? body
          : [];
  const byId = new Map();
  for (const row of rows) {
    const rawId = String(row?.id || row?.name || "");
    const id = rawId.replace(/^models\//, "");
    if (id) byId.set(id, row);
    if (rawId && rawId !== id) byId.set(rawId, row);
  }
  return ids.map((id) => ({ id, name: id, raw: byId.get(id) || null }));
}

function safeList(spec, body) {
  try {
    return (spec?.list?.(body || {}) || []).map(String).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Did the provider reject the key? 401/403 is the usual answer; Google and
 * xAI answer an invalid key with 400 plus an explicit "API key" message, so
 * that shape counts too — otherwise those read as a generic HTTP error.
 */
function authRejected(res) {
  if (res.status === 401 || res.status === 403) return true;
  if (res.status !== 400) return false;
  let text = "";
  try {
    text = JSON.stringify(res.body || "");
  } catch {
    text = "";
  }
  return /api[\s_-]?key/i.test(text);
}

/**
 * Some catalogues are public: NVIDIA, SambaNova, Hugging Face and OpenRouter
 * answer their model listing with 200 even for a bogus key. For those a
 * second, authenticated call decides — so "connected" always means the
 * provider really accepted this key, never just that the host answered.
 * A transport failure on the side-check never invalidates a working listing.
 */
const VERIFY_TTL_MS = 10 * 60 * 1000;
const verifyCache = new Map();

const CATALOGUE_TTL_MS = modelAccess.CATALOGUE_TTL_MS || 10 * 60 * 1000;
const STALE_CATALOGUE_GRACE_MS = 30 * 60 * 1000;
const cloudCatalogueCache = new Map();

function invalidateProviderCache(providerId = null) {
  if (providerId) {
    for (const k of cloudCatalogueCache.keys()) {
      if (k.startsWith(`${providerId}:`)) cloudCatalogueCache.delete(k);
    }
  } else {
    cloudCatalogueCache.clear();
    verifyCache.clear();
  }
}

async function verifyKey(spec, key, headers, base, ids) {
  const rule = spec.verify;
  if (!rule) return { ok: true };
  // Verification can cost a token, and the registry refreshes often, so the
  // answer for this exact key is remembered for a few minutes.
  const cacheKey = `${spec.name}:${key}`;
  const cached = verifyCache.get(cacheKey);
  if (cached && Date.now() - cached.at < VERIFY_TTL_MS)
    return { ok: cached.ok, detail: cached.detail || "", account: cached.account || null };
  const remember = (ok, detail = "", account = null) => {
    verifyCache.set(cacheKey, { ok, detail, account, at: Date.now() });
    return { ok, detail, account };
  };
  if (rule.mode === "get") {
    const res = await request(rule.url, { headers, timeout: 8000 });
    if (res.ok) return remember(true, "", res.body);
    return authRejected(res) ? remember(false, describeFailure(res)) : { ok: true };
  }
  if (rule.mode === "chat" && base) {
    const candidates = rule.model
      ? [rule.model]
      : (ids || []).slice(0, Math.max(1, rule.fromListing || 3));
    for (const model of candidates) {
      const res = await request(`${base.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        // The chat surface may authenticate differently from the listing one.
        headers: { ...headers, ...chatHeaders(spec, key), "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], max_tokens: 1 }),
        timeout: 12000,
      });
      if (authRejected(res)) return remember(false, describeFailure(res));
      // 404/400 = the key passed and only the probe model was refused.
      if (res.ok || res.status === 404 || res.status === 400) return remember(true);
      // 410 (retired model) and friends: try the next candidate.
    }
  }
  return { ok: true };
}

/** What the limits headers of its own answers said about the plan of a Groq key ("free" or "developer"), by key hash. */
const groqPlans = new Map();
const keyHash = (key) =>
  require("node:crypto").createHash("sha256").update(String(key)).digest("hex").slice(0, 16);

/** Read the plan off one answer. Returns it when the headers name it, else null. */
function noteGroqPlan(id, key, modelId, headers) {
  if (id !== "groq" || !key) return null;
  const plan = modelAccess.groqPlanFromHeaders(modelId, headers);
  if (plan) groqPlans.set(keyHash(key), plan);
  return plan;
}

/**
 * Is this model of this provider free for this key? Official evidence, the plan the key's own answers proved, and the
 * owner's word (his cost choice for the provider, "this key is on the free plan", one model marked free or paid).
 */
function classifyFor(id, modelId, { userData, key, catalogue, account, custom, endpoint } = {}) {
  const tier = (userData ? readAccessTiers(userData)[id] : null) || "auto";
  const words = readOwnerDeclarations(userData);
  const mark = words.models[`${id}/${modelId}`];
  const plan = id === "groq" ? groqPlans.get(keyHash(key || "")) : null;
  const ownerDeclaration = {
    providerFreeTier: Boolean(words.providers[id]?.ownerFreeTier),
    model: mark === "free" || mark === "paid" ? mark : null,
  };
  const record = modelAccess.classifyModel({
    providerId: id,
    modelId,
    kind: "cloud",
    catalogue: catalogue || { id: modelId },
    account: plan ? { ...(account || {}), plan } : account,
    declaredAccess: tier === "auto" ? null : tier,
    ownerDeclaration,
    customEndpoint: Boolean(custom),
    endpoint,
  });
  // A test answer of the last half hour is newer evidence; his word about one model still stands above it.
  const probed = cachedProbeRecord(id, modelId, key, tier);
  if (!probed) return record;
  return ownerDeclaration.model
    ? modelAccess.applyOwnerDeclaration(probed, { model: ownerDeclaration.model }, Date.now(), id)
    : probed;
}

async function cloudProvider(id, userData, { apiKey = null, force = false } = {}) {
  const spec = CLOUD[id];
  if (!spec) return { id, online: false, error: "unknown provider", models: [] };
  const key = apiKey ? keyParts(id, apiKey).token : resolveKey(userData, id);
  const urls = resolveEndpoints(userData, id, apiKey);
  // A key is there, but without its account id no address can be built from it.
  const halfKey = !key && Boolean(spec.accountBase && (apiKey || storedKey(userData, id)));
  if (!key)
    return {
      id,
      name: spec.name,
      kind: "cloud",
      endpoint: urls.list,
      customEndpoint: urls.custom,
      online: false,
      configured: halfKey,
      latencyMs: null,
      error: halfKey ? spec.keyHelp : "no API key connected",
      models: [],
      validation: modelAccess.validationState({ keyConfigured: false }),
    };

  const cacheKey = `${id}:${key}:${urls.list}`;
  const now = Date.now();
  const cached = cloudCatalogueCache.get(cacheKey);

  let res;
  let entries = [];
  let rejected = false;
  let rejectedDetail = "";
  let account = null;
  let isStale = false;
  let base = urls.base;
  let listUrl = urls.list;

  if (cached && !force && !apiKey && now - cached.at < CATALOGUE_TTL_MS) {
    res = cached.res;
    entries = cached.entries;
    rejected = cached.rejected;
    rejectedDetail = cached.rejectedDetail;
    account = cached.account;
  } else {
    // A custom gateway is reached the OpenAI-compatible way; the provider's own
    // auth header is kept alongside it so a same-provider proxy also works.
    const headers = urls.custom
      ? { Authorization: `Bearer ${key}`, ...spec.headers(key) }
      : spec.headers(key);

    res = await request(listUrl, { headers, timeout: 8000 });
    if (!urls.custom) res = await followPages(spec, res, listUrl, headers);
    // Self-healing: when the configured host cannot answer for a reason that is
    // not the key, the provider's own alternate official host is tried in place
    // so the list still loads. Nothing is written to disk here — the Doctor's
    // repair owns making a switch permanent.
    if (!res.ok && !urls.custom && !authRejected(res) && Array.isArray(spec.alternates)) {
      for (const alt of spec.alternates) {
        const altBase = alt.replace(/\/+$/, "");
        const retry = await request(`${altBase}/models`, { headers, timeout: 8000 });
        if (!retry.ok && !authRejected(retry)) continue;
        res = retry;
        listUrl = `${altBase}/models`;
        base = altBase;
        break;
      }
    }

    if (!res.ok && !authRejected(res) && cached && now - cached.at < STALE_CATALOGUE_GRACE_MS) {
      // Retain last-known metadata temporarily if provider is temporarily unreachable
      res = cached.res;
      entries = cached.entries;
      rejected = cached.rejected;
      rejectedDetail = cached.rejectedDetail;
      account = cached.account;
      isStale = true;
    } else {
      entries = res.ok ? listModelEntries(spec, res.body || {}, urls.custom) : [];
      // Provider-declared routers (e.g. openrouter/free) are always callable even
      // when they do not appear as ordinary entries in the catalogue.
      if (res.ok && !urls.custom && Array.isArray(spec.pinned)) {
        const have = new Set(entries.map((e) => e.id));
        entries = [
          ...spec.pinned
            .filter((pid) => !have.has(pid))
            .map((pid) => ({ id: pid, name: pid, raw: { id: pid } })),
          ...entries,
        ];
      }
      const ids = entries.map((e) => e.id);

      // Public catalogue: prove the key before calling the provider connected.
      if (res.ok && !urls.custom) {
        const verified = await verifyKey(spec, key, headers, base, ids);
        rejected = !verified.ok;
        rejectedDetail = verified.detail || "";
        account = verified.account || null;
      }

      if (res.ok) {
        cloudCatalogueCache.set(cacheKey, {
          at: now,
          res,
          entries,
          rejected,
          rejectedDetail,
          account,
        });
      }
    }
  }

  const online = res.ok && !rejected;
  // What the owner is told is what the provider actually said — the real HTTP
  // status and its own error body — never a guessed cause. A provider-specific
  // hint is appended after that, never in place of it.
  const said = rejectedDetail || describeFailure(res);
  const hint =
    id === "gemini"
      ? " Checked with GET /v1beta/openai/models using Authorization: Bearer. A Google AI Studio key can list models without Cloud Billing; that listing is not proof that a given model is free to call."
      : "";

  const declared = (userData ? readAccessTiers(userData)[id] : null) || null;
  const accountInfo = accountFromVerify(id, account, declared);
  const classified = online
    ? entries.map((entry) => {
        const catalogue = { id: entry.id, name: entry.name, ...(entry.raw || {}) };
        const accessRecord = classifyFor(id, entry.id, {
          userData,
          key,
          catalogue,
          account: accountInfo,
          custom: urls.custom,
          endpoint: base,
        });
        if (isStale) {
          accessRecord.stale = true;
          if (accessRecord.evidence) accessRecord.evidence.stale = true;
        }
        return {
          id: entry.id,
          name: entry.name,
          provider: id,
          kind: "cloud",
          sizeGb: 0,
          catalogue,
          accessRecord,
          access: modelAccess.coarseAccess(accessRecord),
          stale: isStale,
        };
      })
    : [];
  const freeCandidates = classified.filter((m) => modelAccess.isFreeCandidate(m.accessRecord));
  const pricingKnown =
    classified.length > 0 &&
    classified.every(
      (m) => m.accessRecord?.billingMode && m.accessRecord.billingMode !== "UNKNOWN",
    );
  const eligibilityKnown =
    classified.length > 0 &&
    classified.every(
      (m) => m.accessRecord?.eligibility && m.accessRecord.eligibility !== "UNKNOWN",
    );
  const chatVerified = classified.some((m) => m.accessRecord?.liveProbe?.chatVerified === true);
  const streamVerified = classified.some((m) => m.accessRecord?.liveProbe?.streamVerified === true);

  return {
    id,
    name: spec.name,
    kind: "cloud",
    endpoint: listUrl,
    customEndpoint: urls.custom,
    online,
    configured: true,
    latencyMs: online ? res.latencyMs : null,
    error: online
      ? null
      : rejected || authRejected(res)
        ? `${spec.name} rejected this key — ${said}.${hint}`
        : describeFailure(res),
    models: classified,
    validation: modelAccess.validationState({
      keyConfigured: true,
      authenticated: online,
      catalogueAvailable: online && classified.length > 0,
      pricingKnown: online && pricingKnown,
      freeEligibilityKnown: online && eligibilityKnown,
      freeModelAvailable: freeCandidates.length > 0,
      liveChatVerified: chatVerified,
      streamVerified,
    }),
  };
}

function accountFromVerify(providerId, body, declared) {
  const data = body && typeof body === "object" ? body.data || body : {};
  const credits = data.credits ?? data.credit_balance ?? data.balance;
  const usage = parseFloat(data.usage);
  const limit = parseFloat(data.limit);
  const remaining = Number.isFinite(limit) && Number.isFinite(usage) ? limit - usage : credits;
  return {
    providerId,
    declaredAccess: declared && declared !== "auto" ? declared : null,
    // "free" is a desired routing tier, not evidence that this key/project is
    // actually entitled to a provider Free Tier. "paid" is safe to fail closed.
    projectTier: declared === "paid" ? "paid" : data.project_tier || data.projectTier,
    billingEnabled: data.billing_enabled === true,
    keyType: data.key_type || data.type || null,
    trial: data.trial === true,
    promotional: data.promotional === true || data.grant === true,
    hfMonthlyCredits: data.monthly_credits === true || data.monthlyCredits === true,
    userFunded: data.user_funded === true || data.prepaid === true,
    creditSource: modelAccess.creditSourceOf({
      creditSource: data.credit_source || data.creditSource || data.balance_type,
      trial: data.trial === true,
      keyType: data.key_type || data.type,
      promotional: data.promotional === true,
      grant: data.grant === true,
      hfMonthlyCredits: data.monthly_credits === true || data.monthlyCredits === true,
      userFunded: data.user_funded === true || data.prepaid === true,
    }),
    credits,
    creditsRemaining: remaining,
    usage: Number.isFinite(usage) ? usage : null,
    limit: Number.isFinite(limit) ? limit : null,
  };
}

// ------------------------------------------------------- local GGUF folders
const MODEL_EXT = new Set([".gguf", ".bin", ".safetensors", ".onnx", ".pt"]);

function scanModelFolder(dir, depth = 2) {
  const found = [];
  const walk = (current, level) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (level > 0) walk(full, level - 1);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!MODEL_EXT.has(ext)) continue;
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch {
        size = 0;
      }
      found.push({
        id: `file:${full}`,
        name: entry.name,
        path: full,
        provider: "local",
        kind: "local",
        format: ext.replace(".", ""),
        sizeGb: gb(size),
      });
    }
  };
  walk(dir, depth);
  return found;
}

/**
 * One root per real folder. The folder contract lists "models" and its legacy alias "Models": on Windows (and any
 * case-insensitive file system) both name the same folder, which was then scanned twice and every model listed twice.
 * The key is the folder's device and file id when the stat gives one, else its resolved path (lower case on Windows).
 */
function folderKey(target, stat) {
  if (stat && Number(stat.ino) > 0) return `id:${stat.dev}:${stat.ino}`;
  const full = path.resolve(target);
  return process.platform === "win32" ? full.toLowerCase() : full;
}

function distinctFolders(paths, stats) {
  const seen = new Set();
  const out = [];
  paths.forEach((p, i) => {
    if (!stats[i]) return;
    const key = folderKey(p, stats[i]);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  });
  return out;
}

function localFolders({ workspace = null, userData = null } = {}) {
  // FRIDAY-managed models always live in <FRIDAY_ROOT>\models. Before a root is
  // selected the bootstrap folder stands in for it. The LM Studio and Hugging
  // Face caches belong to those external engines: they are read so already
  // downloaded models are usable, never written to by FRIDAY.
  // The canonical folder contract owns the name (and its legacy alias), so a
  // root created by an older build still resolves without a second store.
  const ownedBase = workspace || userData;
  const owned = ownedBase
    ? (contract.candidates("models") || ["models"]).map((name) =>
        path.join(ownedBase, ...name.split("/")),
      )
    : [];
  const external = [
    path.join(os.homedir(), ".cache", "lm-studio", "models"),
    path.join(os.homedir(), ".cache", "huggingface", "hub"),
  ];
  const paths = [...new Set([...owned, ...external].filter(Boolean))];
  const roots = distinctFolders(
    paths,
    paths.map((p) => {
      try {
        return fs.statSync(p);
      } catch {
        return null;
      }
    }),
  );
  const models = roots.flatMap((r) => scanModelFolder(r));
  return { roots, models, externalRoots: external.filter((p) => fs.existsSync(p)) };
}

/**
 * The same scan without blocking the thread that owns the window: an asynchronous walk to the same depth (the file
 * calls queue on the libuv pool, never on the window's thread). The answer is the same rows as scanModelFolder, in the
 * same order.
 */
async function scanModelFolderAsync(dir, depth = 2, { fsApi = fs.promises, atOnce = 16 } = {}) {
  // A folder of thousands of files must not put thousands of reads in front of what the voice and the chat read.
  let free = atOnce;
  const waiting = [];
  const limited = async (work) => {
    if (free > 0) free -= 1;
    else await new Promise((resolve) => waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
  const walk = async (current, level) => {
    let entries = [];
    try {
      entries = await limited(() => fsApi.readdir(current, { withFileTypes: true }));
    } catch {
      return [];
    }
    const parts = await Promise.all(
      entries.map(async (entry) => {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) return level > 0 ? walk(full, level - 1) : [];
        const ext = path.extname(entry.name).toLowerCase();
        if (!MODEL_EXT.has(ext)) return [];
        let size = 0;
        try {
          size = (await limited(() => fsApi.stat(full))).size;
        } catch {
          size = 0;
        }
        return [
          {
            id: `file:${full}`,
            name: entry.name,
            path: full,
            provider: "local",
            kind: "local",
            format: ext.replace(".", ""),
            sizeGb: gb(size),
          },
        ];
      }),
    );
    return parts.flat();
  };
  return walk(dir, depth);
}

/**
 * The folder scan is remembered for a minute per set of roots, and while no root's own time changed: the inventory
 * runs before routing and after a failed turn, and walking the Hugging Face and LM Studio caches each time stalled
 * the HUD. A download, import or delete calls forgetLocalFolders, so the next inventory looks again.
 */
const LOCAL_FOLDERS_MEMO_MS = 60 * 1000;
let localFoldersMemo = null;

function forgetLocalFolders() {
  localFoldersMemo = null;
}

const existsAsync = (target) =>
  fs.promises.stat(target).then(
    (stat) => stat,
    () => null,
  );

/** localFolders without a synchronous file call; the same answer. */
async function localFoldersAsync(
  { workspace = null, userData = null } = {},
  { now = Date.now } = {},
) {
  const ownedBase = workspace || userData;
  const owned = ownedBase
    ? (contract.candidates("models") || ["models"]).map((name) =>
        path.join(ownedBase, ...name.split("/")),
      )
    : [];
  const external = [
    path.join(os.homedir(), ".cache", "lm-studio", "models"),
    path.join(os.homedir(), ".cache", "huggingface", "hub"),
  ];
  const candidates = [...new Set([...owned, ...external].filter(Boolean))];
  const stats = await Promise.all(candidates.map((p) => existsAsync(p)));
  const roots = distinctFolders(candidates, stats);
  const stamp = candidates.map((p, i) => `${p}|${stats[i] ? stats[i].mtimeMs : "-"}`).join("\n");
  const t = now();
  if (
    localFoldersMemo &&
    localFoldersMemo.stamp === stamp &&
    t - localFoldersMemo.at < LOCAL_FOLDERS_MEMO_MS
  ) {
    return localFoldersMemo.result;
  }
  const scans = await Promise.all(roots.map((r) => scanModelFolderAsync(r)));
  const result = {
    roots,
    models: scans.flat(),
    externalRoots: external.filter((p) => roots.includes(p)),
  };
  localFoldersMemo = { stamp, at: t, result };
  return result;
}

/**
 * Ollama's offline store, read at most once a minute and in a worker thread: with the daemon down it walks every
 * manifest and blob. Calls made while one runs share it.
 */
const OLLAMA_HELD_MEMO_MS = 60 * 1000;
let ollamaHeldMemo = null;
function ollamaHeldCached({
  now = Date.now,
  worker = require("./disk-worker.cjs").diskWorker,
} = {}) {
  const key = String(process.env.OLLAMA_MODELS || "");
  const t = now();
  if (ollamaHeldMemo && ollamaHeldMemo.key === key && t - ollamaHeldMemo.at < OLLAMA_HELD_MEMO_MS) {
    return ollamaHeldMemo.rows;
  }
  const rows = worker
    .run({ job: "ollama-held" }, () => require("./local-library.cjs").ollamaHeldFromManifests())
    .catch(() => null);
  ollamaHeldMemo = { key, at: t, rows };
  return rows;
}

/**
 * The Ollama models the provider row lists. A running daemon answers for itself (/api/tags). When it does not answer, the
 * models it holds on disk are still installed: they are read offline from its own store (local-library
 * ollamaHeldFromManifests: OLLAMA_MODELS or ~/.ollama/models, a model counts only with every layer blob whole) and listed
 * with `offline: true`, so the Models page shows them installed and never offers them for download again. Using one
 * starts the engine through the same path as any local turn. `held` is what `ollamaHeldCached` answered.
 */
function ollamaProviderModels(ollama, { held = null, files = null, serves = () => false } = {}) {
  const rows = heldByOllama(ollama, held);
  if (!files) return rows;
  // One row a tag: what llama.cpp serves says so, and a file Ollama does not list (or while it is closed) joins the list.
  const known = new Set(rows.map((row) => ctxTagKey(row.id)));
  return [
    ...rows.map((row) => {
      if (!serves(row.id)) return row;
      const { offline: _off, state: _said, ...rest } = row;
      return { ...rest, runner: "llamacpp" };
    }),
    ...files
      .filter((file) => !known.has(ctxTagKey(file.tag)) && (ollama?.online || serves(file.tag)))
      .map((file) => ({
        id: file.tag,
        name: file.tag,
        provider: "ollama",
        kind: "local",
        sizeGb: gb(file.bytes),
        family: file.family || file.arch || null,
        parameters: file.size || null,
        quantization: file.quant || null,
        format: "gguf",
        installedAt: file.mtimeMs ? new Date(file.mtimeMs).toISOString() : null,
        ...(serves(file.tag) ? { runner: "llamacpp" } : {}),
        catalogue: {
          name: file.tag,
          size: file.bytes,
          details: { family: file.family || file.arch || null, format: "gguf" },
          ...(file.contextLength
            ? { model_info: { "engine.context_length": file.contextLength } }
            : {}),
        },
      })),
  ];
}

function heldByOllama(ollama, held) {
  if (ollama?.online) return ollama.models || [];
  return (Array.isArray(held) ? held : []).map((row) => ({
    id: row.name,
    name: row.name,
    provider: "ollama",
    kind: "local",
    sizeGb: gb(row.size),
    family: null,
    parameters: null,
    quantization: null,
    format: "gguf",
    installedAt: null,
    offline: true,
    state: "Ollama not running",
  }));
}

// ------------------------------------------------------------------ facade
/** One real inventory of everything FRIDAY can run right now. */
async function inventory({ userData = null, workspace = null, voiceRoot = null } = {}) {
  const localIds = Object.keys(LOCAL_ENGINES);
  const [ollama, running, ...rest] = await Promise.all([
    ollamaModels(),
    ollamaRunning(),
    ...localIds.map((id) => localEngine(id, userData)),
    ...Object.keys(CLOUD).map((id) => cloudProvider(id, userData)),
  ]);
  const locals = rest.slice(0, localIds.length);
  const cloud = rest.slice(localIds.length);
  const folders = await localFoldersAsync({ workspace, userData });
  const voice = require("./voice-weights.cjs").voiceModelsOnDisk(voiceRoot || workspace, (file) =>
    fs.existsSync(file),
  );

  const files = mainRunner ? [...(await mainRunner.refreshFiles()).values()] : null;
  const ollamaHeld = ollamaProviderModels(ollama, {
    held: ollama.online ? null : await ollamaHeldCached(),
    files,
    serves: mainRunnerServes,
  });
  const providers = [
    {
      id: "ollama",
      name: "Ollama",
      kind: "local",
      endpoint: OLLAMA,
      online: ollama.online,
      latencyMs: ollama.latencyMs,
      error: ollama.error,
      models: ollamaHeld,
      ...(!ollama.online && ollamaHeld.length ? { state: "Ollama not running" } : {}),
    },
    ...locals,
    {
      id: "local",
      name: "Local files",
      kind: "local",
      endpoint: folders.roots[0] || null,
      online: folders.models.length > 0,
      latencyMs: null,
      error: folders.models.length ? null : "no model files found",
      models: folders.models,
    },
    ...cloud,
  ];

  return {
    at: Date.now(),
    providers,
    running: running.models,
    voice,
    roots: folders.roots,
    totals: {
      providersOnline: providers.filter((p) => p.online).length,
      models: providers.reduce((n, p) => n + p.models.length, 0),
      localModels: providers
        .filter((p) => p.kind === "local")
        .reduce((n, p) => n + p.models.length, 0),
    },
  };
}

/** Real single-provider health check (used by the Test button). */
async function testProvider(id, { userData = null, apiKey = null } = {}) {
  if (id === "ollama") {
    const r = await ollamaModels();
    return {
      id,
      online: r.online,
      latencyMs: r.latencyMs,
      error: r.error,
      models: r.models.length,
    };
  }
  if (LOCAL_ENGINES[id]) {
    const r = await localEngine(id, userData);
    return {
      id,
      online: r.online,
      latencyMs: r.latencyMs,
      error: r.error,
      models: r.models.length,
    };
  }
  if (CLOUD[id]) {
    // One code path for both cases: a key being tried before it is saved is
    // just an override on the same real check (endpoint overrides, pinned
    // routers, alternate hosts and key verification all still apply).
    const r = await cloudProvider(id, userData, { apiKey });

    return {
      id,
      online: r.online,
      latencyMs: r.latencyMs,
      error: r.error,
      models: r.models.length,
    };
  }
  if (id === "local") {
    const f = await localFoldersAsync({ userData });
    return {
      id,
      online: f.models.length > 0,
      latencyMs: null,
      error: f.models.length ? null : "no model files found",
      models: f.models.length,
    };
  }
  return { id, online: false, latencyMs: null, error: "unknown provider", models: 0 };
}

function openAiChatUrl(base, chatPath) {
  return openaiChatUrl(base, chatPath);
}

/**
 * One streamed token through the same router the chat window uses.
 * A model the router would hide is not called.
 */
async function testProviderChat(
  id,
  {
    userData = null,
    apiKey = null,
    fetchImpl = null,
    policy = "free-preferred",
    modelId = null,
  } = {},
) {
  const cloud = CLOUD[id];
  if (!cloud)
    return { ok: false, id, category: "unknown-provider", detail: "not a cloud provider" };
  const key = apiKey ? keyParts(id, apiKey).token : resolveKey(userData, id);
  if (!key) return { ok: false, id, category: "not-connected", detail: "no API key", usable: 0 };
  const urls = resolveEndpoints(userData, id, apiKey);
  const started = Date.now();
  const fetcher = fetchImpl || fetchCompat;
  let listed = [];
  try {
    const listRes = await fetcher(urls.list || cloud.url, { headers: cloud.headers(key) });
    const body = await listRes.json().catch(() => ({}));
    listed = typeof cloud.list === "function" ? cloud.list(body || {}) : [];
  } catch {
    return {
      ok: false,
      id,
      category: "list",
      detail: "list failed",
      latencyMs: Date.now() - started,
      usable: 0,
    };
  }
  const ids = (modelId ? [modelId] : listed).filter(Boolean).slice(0, 12);
  if (!ids.length) {
    return {
      ok: false,
      id,
      category: "empty",
      detail: "no models listed",
      latencyMs: Date.now() - started,
      usable: 0,
    };
  }
  const pool = ids.map((target) => ({
    id: `${id}:${target}`,
    type: "cloud",
    providerId: id,
    providerModelId: target,
    contextK: 8,
    meta: {
      providerId: id,
      providerName: cloud.name,
      kind: "cloud",
      modelName: target,
      connected: true,
    },
    accessRecord: classifyFor(id, target, {
      userData,
      key,
      custom: urls.custom,
      endpoint: urls.base,
    }),
  }));
  const plan = modelRouter.planRoute(pool, { mode: "auto", policy, task: "chat" });
  const winnerId = Array.isArray(plan.candidates) ? plan.candidates[0] : null;
  const winner = pool.find((model) => model.id === winnerId) || null;
  if (!winner) {
    return {
      ok: false,
      id,
      category: plan.rejected[0]?.reason || "not-usable",
      detail: "router would not use a listed model",
      latencyMs: Date.now() - started,
      list: listed.length,
      usable: 0,
    };
  }
  const target = winner.providerModelId || winner.meta?.modelName;
  const url =
    cloud.wire === "anthropic"
      ? `${String(urls.base || "").replace(/\/+$/, "")}/messages`
      : openAiChatUrl(urls.base, cloud.chatPath);
  const headers = { ...cloud.headers(key), "content-type": "application/json" };
  const payload =
    cloud.wire === "anthropic"
      ? { model: target, max_tokens: 1, stream: true, messages: [{ role: "user", content: "Hi" }] }
      : { model: target, max_tokens: 1, stream: true, messages: [{ role: "user", content: "Hi" }] };
  try {
    const res = await fetcher(url, { method: "POST", headers, body: JSON.stringify(payload) });
    const latencyMs = Date.now() - started;
    const text = await res.text();
    const streamed = text.includes("data:");
    if (noteGroqPlan(id, key, target, headerMap(res)) === "developer") {
      invalidateProviderCache(id);
      return {
        ok: false,
        id,
        modelId: target,
        display: winner.displayName || `${cloud.name} · ${target}`,
        category: "paid-plan",
        detail: "this key is on Groq's billed plan, so its models count as paid",
        latencyMs,
        stream: streamed,
        list: listed.length,
        usable: 0,
      };
    }
    if (!res.ok) {
      const category =
        res.status === 429
          ? "rate_limited"
          : res.status === 401 || res.status === 403
            ? "auth"
            : "http";
      return {
        ok: false,
        id,
        modelId: target,
        display: winner.displayName || `${cloud.name} · ${target}`,
        category,
        detail: `status ${res.status}`,
        latencyMs,
        stream: streamed,
        list: listed.length,
        usable: Array.isArray(plan.candidates) ? plan.candidates.length : 0,
      };
    }
    return {
      ok: true,
      id,
      modelId: target,
      display: winner.displayName || `${cloud.name} · ${target}`,
      category: "ok",
      detail: streamed ? "stream OK" : "chat OK",
      latencyMs,
      stream: streamed,
      list: listed.length,
      usable: Array.isArray(plan.candidates) ? plan.candidates.length : 0,
    };
  } catch {
    return {
      ok: false,
      id,
      modelId: target,
      category: "network",
      detail: "chat failed",
      latencyMs: Date.now() - started,
      list: listed.length,
      usable: Array.isArray(plan.candidates) ? plan.candidates.length : 0,
    };
  }
}

// ------------------------------------------------------- engine processes
// Start/stop the real local engine process. Nothing is faked: when an engine
// has no documented CLI to start it, the caller gets an honest error with the
// official instruction instead of a green light.
const { spawn, execFile } = require("node:child_process");

/** The one vision projector (mmproj) lying beside a model file, so an own vision model can see. "" when none or several. */
function projectorBeside(file) {
  try {
    const dir = path.dirname(String(file));
    const found = fs
      .readdirSync(dir)
      .filter((name) => /mmproj/i.test(name) && /\.gguf$/i.test(name));
    return found.length === 1 ? path.join(dir, found[0]) : "";
  } catch {
    return "";
  }
}

const ENGINE_CONTROL = {
  ollama: {
    start: ["ollama", ["serve"]],
    stopHint: "Ollama runs as a Windows service — stop it from the tray icon or Services.",
    probe: () => ollamaModels().then((r) => r.online),
  },
  lmstudio: {
    start: ["lms", ["server", "start"]],
    stop: ["lms", ["server", "stop"]],
    probe: () => localEngine("lmstudio").then((r) => r.online),
  },
  llamacpp: {
    stopHint:
      "llama.cpp is started with your own llama-server command line, so FRIDAY does not own the process.",
    // FRIDAY's own server first; a llama-server the owner started on the stock port is listed and never stopped.
    probe: async () =>
      Boolean(mainRunner?.isRunning()) || (await localEngine("llamacpp").then((r) => r.online)),
    // No zero-argument start. A start argv is built only when exactly one GGUF
    // exists in the FRIDAY models folder (see resolveEngineStart).
    modelStart: {
      kind: "gguf",
      // The llama-server setup installed under the FRIDAY folder; the one on PATH is the fallback.
      bin: () =>
        require("./llama-runtime.cjs").findServer(paths.root() || paths.base()) || "llama-server",
      // A user's own GGUF keeps the stock command line. FRIDAY Core has its own start (`startCore`).
      args: (file) => {
        const projector = projectorBeside(file);
        return [
          ...["-m", file, "--host", "127.0.0.1", "--port", "8080", "-c", "4096"],
          ...(projector ? ["--mmproj", projector] : []),
        ];
      },
      // FRIDAY starts this one and so keeps its process id, to stop it again.
      managed: true,
      timeoutMs: 45000,
      zeroHint:
        "llama.cpp needs a GGUF path (`llama-server -m <file>`). None is in the FRIDAY models folder, so it must be started manually.",
      manyHint: (n) =>
        `llama.cpp needs exactly one GGUF to auto-start; ${n} are present so FRIDAY will not guess. Start llama-server yourself with -m <file>.`,
    },
  },
  vllm: {
    stopHint: "vLLM is started with your own `vllm serve` command line.",
    probe: () => localEngine("vllm").then((r) => r.online),
    modelStart: {
      kind: "safetensors",
      bin: "vllm",
      args: (dir) => ["serve", dir, "--host", "127.0.0.1", "--port", "8000"],
      timeoutMs: 45000,
      zeroHint:
        "vLLM needs `vllm serve <model>` with a Hugging Face / safetensors folder. GGUF files are not a vLLM start path. Start it yourself once you have exactly one such model.",
      manyHint: (n) =>
        `vLLM needs exactly one safetensors model folder to auto-start; ${n} are present so FRIDAY will not guess. Run vllm serve <model> yourself.`,
    },
  },
  localai: {
    start: ["local-ai", ["run", "--address", "127.0.0.1:8081"]],
    stopHint:
      "LocalAI was started with `local-ai run`. Stop that process if FRIDAY did not start it.",
    probe: () => localEngine("localai").then((r) => r.online),
  },
  jan: {
    stopHint:
      "Jan has no zero-argument headless start. Open Jan → Settings → Local API Server → Start Server (127.0.0.1:1337), or run `jan serve <MODEL_ID>` (omitting the model id is interactive).",
    probe: () => localEngine("jan").then((r) => r.online),
  },
  koboldcpp: {
    stopHint:
      "KoboldCpp needs a model file to start. Run koboldcpp.exe with your GGUF (port 5001), or load one from its launcher.",
    probe: () => localEngine("koboldcpp").then((r) => r.online),
  },
  transformers: {
    // The runner is installed from the Install Manager into the FRIDAY folder;
    // its start command exists only once that has happened.
    get start() {
      const root = paths.root();
      const found = root ? hfRunner.detect(root) : null;
      return found?.installed ? hfRunner.serveCommand(root) : null;
    },
    installed: () => Boolean(paths.root() && hfRunner.detect(paths.root())?.installed),
    startEnv: () => hfRunner.serveEnv(paths.root()),
    startTimeoutMs: 90000,
    stopHint:
      "Stop the Hugging Face runner from the Install Manager (Services), or use Stop everything.",
    probe: () => localEngine("transformers").then((r) => r.online),
  },
  onnx: {
    installed: () => require("./onnx-runner.cjs").detect().installed,
    stopHint:
      "It starts by itself with the first use of an ONNX model and ends when nothing uses it.",
    probe: async () => Boolean(onnxRunner?.running()),
  },
  gpt4all: {
    stopHint: "Open GPT4All → Settings → Application → Enable Local API Server (127.0.0.1:4891).",
    probe: () => localEngine("gpt4all").then((r) => r.online),
  },
};
if (process.platform === "darwin") {
  ENGINE_CONTROL.mlx = {
    stopHint:
      "MLX-LM (`mlx_lm.server`) requires `--model` and only runs on macOS/Apple silicon. FRIDAY will not invent a model path.",
    probe: () => localEngine("mlx").then((r) => r.online),
    modelStart: {
      kind: "safetensors",
      bin: "mlx_lm.server",
      args: (dir) => ["--model", dir, "--host", "127.0.0.1", "--port", "8082"],
      timeoutMs: 45000,
      zeroHint:
        "MLX-LM needs `mlx_lm.server --model <path>`. None is in the FRIDAY models folder, so it must be started manually.",
      manyHint: (n) =>
        `MLX-LM needs exactly one safetensors model folder to auto-start; ${n} are present so FRIDAY will not guess.`,
    },
  };
}

const engineJobs = new Set(); // one start/stop per engine at a time
const startingEngines = new Map(); // engine id -> the child it is bringing up (stopped when its load overruns)
/** Engines FRIDAY started herself and so may stop again: id -> process id. */
const managedEngines = new Map();
/**
 * The idle stop of an engine FRIDAY started for a model (not Ollama, which stays up as the one cheap server): a start
 * records it, every routed turn touches it, and the governor's sweep stops it after its idle time
 * (`engineLifecycle.sweep({ engineTtlMs })`). An engine the owner started is never recorded and never stopped.
 */
const engineLifecycle = require("./model-residency.cjs").createEngineLifecycle({
  ttlMsOf: (_id, extra) => (Number(extra?.engineTtlMs) >= 0 ? Number(extra.engineTtlMs) : Infinity),
  stop: (id) => stopEngine(id),
});

/** Stop a process FRIDAY started (the whole tree on Windows). True when the endpoint went down. */
async function killManaged(id) {
  const pid = managedEngines.get(id);
  if (!pid) return false;
  managedEngines.delete(id);
  if (process.platform === "win32") {
    await runCommand("taskkill", ["/PID", String(pid), "/T", "/F"], 8000);
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  return waitUntil(async () => !(await ENGINE_CONTROL[id].probe().catch(() => false)), 8000, 400);
}

/** Stop every engine FRIDAY started. Called when the app quits or on Stop everything. */
async function stopManagedEngines() {
  await Promise.all([
    stopCore().catch(() => false),
    mainRunner?.stop().catch(() => false),
    memoryRunner?.stop(),
    onnxRunner?.stop(),
    ...[...managedEngines.keys()].map((id) => killManaged(id).catch(() => false)),
  ]);
}

// ------------------------------------------------------- FRIDAY Core server
// FRIDAY Core runs on FRIDAY Runtime LLM (llama.cpp), started from config/friday-core.json on its own free loopback
// port with a key made for this launch. The key is held here, in memory, and handed to the one caller that registers
// the endpoint with the router (`coreEndpoint`, `onCoreChange`); it is never logged, written to a file or put on argv.
/** The running Core: `{ child, pid, port, key, baseUrl, variant, fridayName, vision }`, or null. */
let coreServer = null;
let coreJob = false;
const coreListeners = new Set();

/** The endpoint the router registers: `{ baseUrl, apiKey, model, variant, vision, port }`, or null when Core is down. */
function coreEndpoint() {
  if (!coreServer) return null;
  const { baseUrl, key, variant, fridayName, vision, port } = coreServer;
  return { baseUrl, apiKey: key, model: "friday-core", variant, fridayName, vision, port };
}

/** The layers Core's engine put on the graphics card (`{ gpuLayers, totalLayers }` from its own log), or null. */
function coreOffload() {
  if (!coreServer?.child) return null;
  try {
    return require("./llama-runtime.cjs").offloadOf(coreServer.child);
  } catch {
    return null;
  }
}

/** Call `fn(endpoint | null)` whenever Core comes up or goes down. Returns the function that stops listening. */
function onCoreChange(fn) {
  coreListeners.add(fn);
  return () => coreListeners.delete(fn);
}

/** What the last launch can do; kept after a stop so the "unavailable" row still describes the same model. */
let coreCapabilities = { chat: true, vision: false, audio: false, tools: true };
/** The kernel call `(method, params) => Promise`, bound by the main process (see `bindCoreKernel`). */
let coreKernelRequest = null;

/**
 * The router row for FRIDAY Core: the running endpoint and this launch's key, or (Core down) the same row marked
 * unavailable with no endpoint and no key. The kernel keeps the key in memory only and stores the row without it.
 */
function coreKernelRow(endpoint = coreEndpoint()) {
  const up = Boolean(endpoint);
  return {
    id: "friday-core",
    label: "FRIDAY Core",
    provider: "llamacpp",
    role: "brain",
    endpoint: up ? endpoint.baseUrl : "",
    apiKey: up ? endpoint.apiKey : "",
    // `local` goes with the loopback endpoint only: it lets the router treat the row as on this PC.
    ...(up ? { type: "local" } : {}),
    status: up ? "ready" : "unavailable",
    capabilities: coreCapabilities,
  };
}

/** Tell the kernel router where Core is (or that it is gone). A failure never breaks start or stop, and never logs the row. */
async function pushCoreToKernel() {
  if (!coreKernelRequest) return false;
  try {
    await coreKernelRequest("model.add", coreKernelRow(), 20000);
    return true;
  } catch {
    return false;
  }
}

/**
 * The main process hands in its kernel call once (`modelsApi.bindCoreKernel(kernelRequest)`). From then on every
 * start and stop pushes the Core row; call `pushCoreToKernel()` again after the kernel restarts. Returns an unbind.
 */
function bindCoreKernel(request) {
  coreKernelRequest = typeof request === "function" ? request : null;
  return () => {
    if (coreKernelRequest === request) coreKernelRequest = null;
  };
}

function announceCore() {
  const endpoint = coreEndpoint();
  for (const fn of [...coreListeners]) {
    try {
      fn(endpoint);
    } catch {
      /* a listener must never break the engine */
    }
  }
  return pushCoreToKernel();
}

/** `/health` is public on the server (no key) and answers 200 only once the model is loaded. */
const coreHealthy = async (port, probe) => {
  const res = await (probe || request)(`http://127.0.0.1:${port}/health`, { timeout: 2000 });
  return Boolean(res && res.ok);
};

/**
 * The port is ours only if it refuses a caller without this launch's key (401) and accepts the key (200). Anything
 * else (a squatter that answers `/health` for the port we were handed, a server with another key, no answer) is not
 * FRIDAY Core. The key goes in one request header and is never logged.
 */
const coreKeyed = async (port, key, probe) => {
  const ask = probe || request;
  const url = `http://127.0.0.1:${port}/v1/models`;
  const bare = await ask(url, { timeout: 2000 });
  if (!bare || bare.status !== 401) return false;
  const keyed = await ask(url, { timeout: 2000, headers: { Authorization: `Bearer ${key}` } });
  return Boolean(keyed && keyed.status === 200);
};

/** The runtime child while it loads (spawned, not yet ready): `stopCore` can end it, and `coreJob` knows it was told to. */
let pendingChild = null;
let coreCancelled = false;
/** Aborts the start in flight: the engine start path stops waiting and tries no other engine. */
let coreAbort = null;

/** What the engine start path says (`llama-runtime.startEngine`) in the words the owner already reads. */
function coreStartError(reason) {
  const text = String(reason || "FRIDAY Core could not be started");
  return /never became healthy/.test(text) ? "the runtime started but never became healthy" : text;
}

/**
 * Start FRIDAY Core. Returns `{ ok, running, engine, endpoint }` once the server answers `/health` and this launch's
 * key, or `{ ok: false, error }`. The engine is chosen and started by `llama-runtime.startEngine` (own build or official
 * engine, the other one when the first does not come up, health recorded in the folder marker); everything around it
 * stays here: the stop during a slow load, the key proof, the setting re-read, the tracked child.
 * `options`: `variant`, `prefer` (auto, own or official), plus injections for tests (`launch`, `spawn`, `probe`,
 * `timeoutMs`, `stepMs`, `root`, `engine` for the engine start path).
 */
/**
 * The one sequential model-load lane (electron/load-lease.cjs `runLoad`, wired by main.cjs): Core's start and the
 * Ollama server's start wait their turn behind every other model load. `lane(run, { waitMs, deadlineMs, onTimeout })`
 * resolves `{ ran, value, reason }`; with no lane (a test, a failed governor) the start runs exactly as before.
 */
let loadLane = null;
const LANE_WAIT_MS = 120_000;
function setLoadLane(lane) {
  loadLane = typeof lane === "function" ? lane : null;
}
async function inLoadLane(run, options = {}) {
  if (!loadLane) return run();
  const slot = await loadLane(run, { waitMs: LANE_WAIT_MS, ...options });
  if (slot.ran) return slot.value;
  // Stop everything is on: nothing starts. A start that ran over its deadline was stopped: it is a failure, never run
  // again outside the slot. Any other miss (waited too long, queue full) must never block the start.
  if (slot.reason === "halted")
    return { ok: false, running: false, error: "everything is stopped" };
  if (slot.reason === "deadline") {
    return {
      ok: false,
      running: false,
      error: "the model load ran over its time limit and was stopped",
    };
  }
  return run();
}

let coreStartSeq = 0;
async function startCore(options = {}) {
  if (coreServer)
    return { ok: true, running: true, endpoint: coreEndpoint(), detail: "already running" };
  if (coreJob) return { ok: false, error: "a start/stop job is already running" };
  const ticket = (coreStartSeq += 1);
  return inLoadLane(
    async () => {
      // Stopped while it waited for its turn: nothing was started, so nothing needs undoing.
      if (ticket !== coreStartSeq)
        return { ok: false, running: false, error: "FRIDAY Core was stopped while loading" };
      return startCoreNow(options);
    },
    // A load that ran over its deadline: its child is stopped and the slot freed (the governor reports one line).
    { onTimeout: () => stopCore() },
  );
}

async function startCoreNow(options = {}) {
  if (coreServer)
    return { ok: true, running: true, endpoint: coreEndpoint(), detail: "already running" };
  if (coreJob) return { ok: false, error: "a start/stop job is already running" };
  coreJob = true;
  coreCancelled = false;
  const abort = new AbortController();
  coreAbort = abort;
  const stopped = () => ({
    ok: false,
    running: false,
    error: "FRIDAY Core was stopped while loading",
  });
  try {
    const runtime = require("./llama-runtime.cjs");
    const root = options.root || paths.root() || paths.base();
    // Not detached: Core ends with FRIDAY. It stands in a neutral folder (the engine start path sets that).
    const spawnWatched = (bin, args, opts) => {
      if (coreCancelled) throw new Error("FRIDAY Core was stopped while loading");
      const child = (options.spawn || spawn)(bin, args, opts);
      pendingChild = child;
      child.once("exit", () => {
        if (coreServer && coreServer.child === child) {
          coreServer = null;
          announceCore();
        }
      });
      return child;
    };
    let result;
    try {
      result = await runtime.startEngine(root, {
        isHealthy: (entry) => fs.existsSync(entry.bin),
        ...(options.engine || {}),
        ...(options.variant ? { variant: options.variant } : {}),
        ...(options.prefer ? { prefer: options.prefer } : {}),
        ...(options.launch ? { launch: options.launch } : {}),
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.stepMs ? { stepMs: options.stepMs } : {}),
        spawn: spawnWatched,
        stop: killChild,
        signal: abort.signal,
        probe: async (url) => (options.probe || request)(url, { timeout: 2000 }),
      });
    } catch (err) {
      if (coreCancelled) return stopped();
      return {
        ok: false,
        running: false,
        error: `could not be started: ${String(err.message || err)}`,
      };
    }
    if (coreCancelled) {
      if (result.child) killChild(result.child);
      return stopped();
    }
    if (!result.ok) {
      const last = result.tried?.at(-1);
      return {
        ok: false,
        running: false,
        error: coreStartError(last?.reason || result.reason),
        ...(result.tried?.length ? { tried: result.tried } : {}),
      };
    }
    const { child, port, key } = result;
    if (!(await coreKeyed(port, key, options.probe).catch(() => false))) {
      killChild(child);
      return {
        ok: false,
        running: false,
        error: "the port did not answer to this launch's key, so it was stopped",
      };
    }
    // The owner may have turned Core off while the model loaded.
    if (
      coreCancelled ||
      (typeof options.isEnabled === "function" && options.isEnabled() !== true)
    ) {
      killChild(child);
      return stopped();
    }
    coreCapabilities = result.capabilities || coreCapabilities;
    coreServer = {
      child,
      pid: child.pid,
      port,
      key,
      baseUrl: result.baseUrl,
      variant: result.variant,
      fridayName: result.fridayName,
      vision: result.vision,
      engine: result.engine ?? null,
    };
    pendingChild = null;
    await announceCore();
    return { ok: true, running: true, engine: result.engine ?? null, endpoint: coreEndpoint() };
  } finally {
    pendingChild = null;
    coreAbort = null;
    coreJob = false;
  }
}

const killedChildren = new WeakSet();

/** Stops a child FRIDAY started through the one lifecycle owner (a process tree on Windows). Once per child; never throws. */
function killChild(child) {
  if (!child || killedChildren.has(child)) return;
  killedChildren.add(child);
  try {
    require("./app-lifecycle.cjs").stopChild(child, "SIGTERM");
  } catch {
    /* already gone */
  }
}

/** Stop the Core FRIDAY started. True when none is left running. */
async function stopCore() {
  // A start still waiting for its turn in the load lane is cancelled too.
  coreStartSeq += 1;
  if (coreJob) {
    // Stopped mid-load: end the runtime now; the start in flight sees the flag and returns without a Core.
    coreCancelled = true;
    coreAbort?.abort();
  }
  if (pendingChild) {
    const loading = pendingChild;
    pendingChild = null;
    killChild(loading);
  }
  if (!coreServer) return true;
  const { child } = coreServer;
  coreServer = null;
  killChild(child);
  await announceCore();
  return true;
}

const runCommand = (cmd, args, timeout = 20000) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        output: String(stdout || stderr || "")
          .trim()
          .slice(-2000),
        error: err ? String(err.message) : null,
      });
    });
  });

/** Optional local engines must never be allowed to crash FRIDAY's main process.
 * `spawn()` reports a missing executable asynchronously through `error`, so a
 * try/catch around spawn is not enough on Windows. Probe PATH first and return
 * an ordinary unavailable result instead. */
const COMMAND_CACHE_MS = 60_000;
const commandCache = new Map();

/** Look for `cmd` on PATH in this process (fs.stat per candidate, PATHEXT on Windows): no `which`/`where` process. */
function findOnPath(cmd, env = process.env, platform = process.platform) {
  const name = String(cmd || "");
  if (!name) return false;
  const win = platform === "win32";
  // The delimiter is the injected platform's, not this host's: a Windows host answering for "linux" splits on ':'.
  const sep = win ? ";" : ":";
  const exts = win
    ? [
        "",
        ...String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .filter(Boolean),
      ]
    : [""];
  const dirs = String(env.PATH || env.Path || "")
    .split(sep)
    .map((dir) => dir.replace(/^"|"$/g, ""))
    .filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        if (fs.statSync(path.join(dir, name + ext)).isFile()) return true;
      } catch (error) {
        // A Windows app-execution alias cannot always be stat-ed; `where` lists it, so anything but "not there" is found.
        const code = error && error.code;
        if (win && code && code !== "ENOENT" && code !== "ENOTDIR") return true;
      }
    }
  }
  return false;
}

/** Optional local engines must never be allowed to crash FRIDAY's main process. A missing executable is an ordinary
 * unavailable result. The PATH is scanned in this process and the answer is kept for a minute: engineStatus asks for
 * every engine on every poll, and a `which` process each time cost the main thread seconds in the first minute. A
 * start request passes `fresh` so it never acts on an answer that is a minute old. */
const commandAvailable = (cmd, { fresh = false } = {}) =>
  new Promise((resolve) => {
    // A full path (FRIDAY's own llama-server) is available when the file is there; no PATH lookup needed.
    if (path.isAbsolute(String(cmd))) return resolve(fs.existsSync(cmd));
    const key = String(cmd);
    const hit = commandCache.get(key);
    if (!fresh && hit && Date.now() - hit.at < COMMAND_CACHE_MS) return resolve(hit.ok);
    // Deferred one turn so a burst of lookups never runs inside one long synchronous block.
    setImmediate(() => {
      const ok = findOnPath(key);
      commandCache.set(key, { ok, at: Date.now() });
      resolve(ok);
    });
  });

async function waitUntil(probe, timeoutMs = 15000, stepMs = 700) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await probe()) return true;
    if (Date.now() > until) return false;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

function ownedModelFiles() {
  try {
    const download = require("./model-download.cjs");
    const root = paths.root() || paths.base();
    if (!root) return [];
    return download.listLocalWeights(path.join(root, "models"));
  } catch {
    return [];
  }
}

/**
 * The real start argv for an engine, or null with the honest reason.
 * llama.cpp / vLLM (and MLX on macOS) get a start command when an explicit
 * selected model resolves exactly, or when only one compatible weight exists.
 */
function resolveEngineStart(id, files, selection = null) {
  const spec = ENGINE_CONTROL[id];
  if (!spec) return { start: null, hint: `unknown engine "${id}"`, timeoutMs: 20000 };
  if (spec.start) {
    return {
      start: spec.start,
      hint: spec.stopHint || null,
      timeoutMs: spec.startTimeoutMs || 20000,
    };
  }
  if (spec.modelStart) {
    const download = require("./model-download.cjs");
    const inventory = Array.isArray(files) ? files : ownedModelFiles();
    // A projector (mmproj) or a FRIDAY Core file next to a chat model does not make the pick ambiguous.
    const picked =
      spec.modelStart.kind === "gguf"
        ? require("./llama-runtime.cjs").chatCandidates(download.uniqueGgufPaths(inventory))
        : download.uniqueSafetensorDirs(inventory);
    const selected = exactSelectedWeight(id, selection, picked, inventory);
    // Several GGUF files and no choice: the chat model setup downloaded is used rather than guessing.
    // Every model it could be started with, so the page can ask which one instead of guessing.
    const startModels = picked.map((file) => ({ path: file, name: path.basename(file) }));
    const chosen =
      selected ||
      (picked.length === 1 ? picked[0] : null) ||
      (!selection && id === "llamacpp" ? require("./llama-runtime.cjs").preferred(picked) : null);
    if (chosen) {
      const target = chosen;
      const bin =
        typeof spec.modelStart.bin === "function" ? spec.modelStart.bin() : spec.modelStart.bin;
      return {
        start: [bin, spec.modelStart.args(target)],
        hint: null,
        timeoutMs: spec.modelStart.timeoutMs || 45000,
        startModels,
      };
    }
    if (selection) {
      return {
        start: null,
        hint: `The selected model does not resolve exactly to one ${spec.modelStart.kind} model in the FRIDAY models folder. FRIDAY will not guess.`,
        timeoutMs: 20000,
      };
    }
    if (picked.length === 0) {
      return {
        start: null,
        hint: spec.modelStart.zeroHint || spec.stopHint,
        timeoutMs: 20000,
      };
    }
    const many =
      typeof spec.modelStart.manyHint === "function"
        ? spec.modelStart.manyHint(picked.length)
        : spec.stopHint;
    const bin =
      typeof spec.modelStart.bin === "function" ? spec.modelStart.bin() : spec.modelStart.bin;
    return { start: null, hint: many, timeoutMs: 20000, startModels, needs: bin };
  }
  return {
    start: null,
    hint: spec.stopHint || "this engine must be started manually",
    timeoutMs: 20000,
  };
}

function exactSelectedWeight(id, selection, candidates, inventory) {
  const raw =
    typeof selection === "string"
      ? selection
      : selection?.modelPath || selection?.path || selection?.modelId || selection?.id || "";
  if (!raw) return null;
  const value = String(raw).trim();
  const withoutProvider = value.startsWith(`${id}:`) ? value.slice(id.length + 1) : value;
  const withoutFile = withoutProvider.startsWith("file:")
    ? withoutProvider.slice(5)
    : withoutProvider;
  const wanted = new Set([value, withoutProvider, withoutFile].filter(Boolean));
  const matches = (candidates || []).filter((candidate) => {
    const names = new Set([
      candidate,
      `file:${candidate}`,
      path.basename(candidate),
      path.basename(candidate, path.extname(candidate)),
    ]);
    if (path.extname(candidate).toLowerCase() !== ".gguf") {
      names.add(path.basename(path.dirname(candidate)));
    }
    for (const file of inventory || []) {
      if (!file?.path) continue;
      const same =
        path.resolve(file.path) === path.resolve(candidate) ||
        path.resolve(path.dirname(file.path)) === path.resolve(candidate);
      if (!same) continue;
      names.add(String(file.id || ""));
      names.add(String(file.name || ""));
    }
    return [...wanted].some((item) => names.has(item));
  });
  return matches.length === 1 ? matches[0] : null;
}

/** Start a local engine for real and only report success once it answers. Ollama's start takes its turn in the load lane. */
async function startEngine(id, options = {}) {
  if (id !== "ollama" || !loadLane) return startEngineNow(id, options);
  // Already running (or unknown) answers at once, without waiting behind a model load.
  if (await ENGINE_CONTROL.ollama?.probe?.()) return startEngineNow(id, options);
  return inLoadLane(() => startEngineNow(id, options), {
    onTimeout: () => killStartingEngine(id),
  });
}

/** A start that ran over its deadline: the engine process it spawned is stopped. */
function killStartingEngine(id) {
  const child = startingEngines.get(id);
  startingEngines.delete(id);
  // A hidden Ollama start has no process of its own to stop (its cmd.exe is gone, and its pid may belong to something
  // else by now, so it is never signalled): the server images FRIDAY just started are ended by name. The tray app is
  // the owner's and stays.
  if (child && child.hiddenImages) {
    for (const name of child.hiddenImages) {
      try {
        require("./app-lifecycle.cjs").killImage(name);
      } catch {
        /* already gone */
      }
    }
    return;
  }
  killChild(child);
}

/** Is llama.cpp FRIDAY's own main runner here (switched on, installed, able to serve several models)? */
const mainRunnerReady = () => {
  const now = mainRunner?.state();
  return Boolean(now?.enabled && now.installed && !now.needsUpdate);
};

/** Start the main runner; a model named by its file or tag is loaded with it. */
async function startMainRunner(selection) {
  const up = await mainRunner.start();
  const told = (more) => ({ id: "llamacpp", running: mainRunner.isRunning(), ...more });
  if (!up.ok) return told({ ok: false, error: up.reason });
  const wanted = String(
    typeof selection === "string" ? selection : selection?.modelPath || selection?.path || "",
  ).replace(/^(llamacpp:)?(file:)?/, "");
  const row = wanted
    ? [...(await mainRunner.refreshFiles()).values()].find(
        (file) => file.model === wanted || sameCtxTag(file.tag, wanted),
      )
    : null;
  const held = row ? await mainRunner.ensure(row.tag) : null;
  if (held && !held.ok) return told({ ok: false, error: held.reason });
  return told({ ok: true, detail: row ? `llama.cpp holds ${row.tag}` : "llama.cpp is running" });
}

async function startEngineNow(id, options = {}) {
  const spec = ENGINE_CONTROL[id];
  if (!spec) return { ok: false, id, error: `unknown engine "${id}"` };
  if (id === "llamacpp" && mainRunnerReady()) return startMainRunner(options.selectedModel);
  if (await spec.probe())
    return {
      ok: true,
      id,
      running: true,
      ...(id === "ollama" ? { planEnvApplied: false } : {}),
      detail:
        id === "ollama"
          ? "already running (its own settings stand; FRIDAY's plan applies only when FRIDAY starts it)"
          : "already running",
    };
  if (engineJobs.has(id)) return { ok: false, id, error: "a start/stop job is already running" };
  const resolved = resolveEngineStart(id, options.files, options.selectedModel || null);
  if (!resolved.start)
    return {
      ok: false,
      id,
      running: false,
      error: resolved.hint || spec.stopHint || "this engine must be started manually",
    };

  engineJobs.add(id);
  try {
    const [named, args] = resolved.start;
    // A per-user Ollama is not always on this process's PATH: use the install
    // that is actually on this PC, wherever it is.
    const installed =
      id === "ollama" ? require("./local-library.cjs").findInstalledOllama()?.exe : null;
    const cmd = installed || named;
    if (!(await commandAvailable(cmd, { fresh: true }))) {
      return {
        ok: false,
        id,
        running: false,
        error: `${cmd} is not installed or is not available on PATH`,
      };
    }
    // Ollama starts through a hidden console (its own GPU-discovery children would otherwise open visible windows);
    // any other engine keeps the plain detached start because FRIDAY holds its pid.
    // An engine outlives FRIDAY. It must not stand in the program folder (or the FRIDAY folder), which would then
    // refuse to be replaced or deleted.
    let started;
    try {
      started = await require("./hidden-process.cjs").spawnService(cmd, args, {
        cwd: require("node:os").tmpdir(),
        ...(id !== "ollama" ? { form: "detached" } : {}),
        ...(spec.startEnv
          ? { env: spec.startEnv() }
          : id === "ollama"
            ? { env: require("./ollama-env.cjs").ollamaServeEnv({ root: paths.root() }) }
            : {}),
      });
    } catch (err) {
      return {
        ok: false,
        id,
        running: false,
        error: `${cmd} could not be started — ${String(err.message || err)}`,
      };
    }
    if (!started.ok) {
      return { ok: false, id, running: false, error: started.error };
    }
    const child = started.child;
    // The engine steps aside for the window (below-normal, Windows only, best effort). The hidden form already
    // started it below normal, and its cmd.exe pid is not the engine's.
    if (!started.hidden) {
      try {
        require("./process-priority.cjs")
          .createPriorityManager()
          .lowerChild(child.pid, `${id} engine`);
      } catch {
        /* a refused priority change never stops the engine */
      }
    }
    if (started.hidden) child.hiddenImages = ["ollama.exe", "ollama_llama_server.exe"];
    startingEngines.set(id, child);
    // An engine FRIDAY starts is FRIDAY's own child: the registry stops it (and its tree) when she closes, so it
    // never keeps the FRIDAY folder open. Ollama and the owner's own runtimes are refused by the registry itself.
    if (id !== "ollama") require("./app-lifecycle.cjs").trackOwned("runner", child, cmd);
    child.unref();
    if (spec.modelStart?.managed && child.pid) managedEngines.set(id, child.pid);
    const up = await waitUntil(spec.probe, resolved.timeoutMs || 20000);
    if (up && id !== "ollama") engineLifecycle.noteStarted(id);
    return up
      ? { ok: true, id, running: true, detail: `${cmd} ${args.join(" ")} is answering` }
      : { ok: false, id, running: false, error: `${cmd} started but the endpoint never answered` };
  } finally {
    startingEngines.delete(id);
    engineJobs.delete(id);
  }
}

/**
 * A turn routes to this engine: start it when it is down (the lazy start that replaced the boot start), and count the
 * turn as use so an engine FRIDAY started stays up while it is used. A failed start is an answer, never a throw.
 */
async function ensureEngine(id, options = {}) {
  const spec = ENGINE_CONTROL[id];
  if (!spec) return { ok: false, id, error: `unknown engine "${id}"` };
  try {
    if (await spec.probe()) {
      engineLifecycle.touch(id);
      return { ok: true, id, running: true, started: false };
    }
  } catch {
    /* a probe that fails is a down engine */
  }
  const started = await startEngine(id, options);
  if (started?.ok) engineLifecycle.touch(id);
  return { ...started, started: Boolean(started?.ok) };
}

/** Stop a local engine for real, when the engine exposes a documented stop. */
async function stopEngine(id) {
  const spec = ENGINE_CONTROL[id];
  if (!spec) return { ok: false, id, error: `unknown engine "${id}"` };
  if (id === "llamacpp" && mainRunner?.isRunning()) {
    await mainRunner.stop();
    return { ok: true, id, running: false, detail: "stopped the server FRIDAY started" };
  }
  if (!(await spec.probe())) return { ok: true, id, running: false, detail: "already stopped" };
  if (engineJobs.has(id)) return { ok: false, id, error: "a start/stop job is already running" };
  if (!spec.stop && managedEngines.has(id)) {
    const stopped = await killManaged(id);
    return stopped
      ? { ok: true, id, running: false, detail: "stopped the process FRIDAY started" }
      : { ok: false, id, running: true, error: "the process FRIDAY started did not stop" };
  }
  if (!spec.stop)
    return { ok: false, id, running: true, error: spec.stopHint || "no documented stop command" };

  engineJobs.add(id);
  try {
    const [cmd, args] = spec.stop;
    const result = await runCommand(cmd, args);
    const down = await waitUntil(async () => !(await spec.probe()), 12000);
    return down
      ? { ok: true, id, running: false, detail: result.output || `${cmd} ${args.join(" ")}` }
      : { ok: false, id, running: true, error: result.error || "the endpoint is still answering" };
  } finally {
    engineJobs.delete(id);
  }
}

/**
 * Is the program of an engine on this PC? True or false when FRIDAY can see it, null for a desktop program she has no
 * command of (Jan, GPT4All, KoboldCpp): then nobody may call it "installed but stopped".
 */
async function engineInstalled(spec) {
  try {
    if (spec.installed) return Boolean(spec.installed());
    const bin = spec.start ? spec.start[0] : spec.modelStart?.bin;
    return bin ? await commandAvailable(typeof bin === "function" ? bin() : bin) : null;
  } catch {
    return null;
  }
}

async function engineStatus() {
  const ids = Object.keys(ENGINE_CONTROL);
  const resolved = ids.map((id) => resolveEngineStart(id));
  const [running, there, available] = await Promise.all([
    Promise.all(ids.map((id) => ENGINE_CONTROL[id].probe().catch(() => false))),
    Promise.all(ids.map((id) => engineInstalled(ENGINE_CONTROL[id]))),
    Promise.all(
      resolved.map((entry) =>
        entry.start || entry.needs
          ? commandAvailable(entry.start ? entry.start[0] : entry.needs)
          : Promise.resolve(false),
      ),
    ),
  ]);
  const main = mainRunnerReady() ? mainRunner.state() : null;
  return ids.map((id, i) => ({
    id,
    name: id === "ollama" ? "Ollama" : LOCAL_ENGINES[id]?.name || id,
    running: running[i],
    installed: running[i] ? true : there[i],
    canStart: Boolean(resolved[i].start) && available[i],
    canStop: Boolean(ENGINE_CONTROL[id].stop) || managedEngines.has(id),
    startModels: resolved[i].startModels || [],
    // Installed, stopped, and several models to choose from: it starts once one is named.
    needsModel: !resolved[i].start && Boolean(resolved[i].needs) && available[i],
    hint: running[i]
      ? ENGINE_CONTROL[id].stopHint || null
      : resolved[i].start && !available[i]
        ? `${resolved[i].start[0]} is not installed or is not available on PATH`
        : resolved[i].hint || ENGINE_CONTROL[id].stopHint || null,
    // The main runner needs no model to start and picks the models itself.
    ...(id === "llamacpp" && main
      ? {
          installed: true,
          canStart: true,
          canStop: main.running || managedEngines.has(id),
          startModels: [],
          needsModel: false,
          hint: main.reason || null,
        }
      : {}),
  }));
}

// ------------------------------------------------------- routable catalogue
/** Role inference from the real model name — used by capability routing. */
function inferRole(name = "") {
  const n = String(name).toLowerCase();
  if (/embed|bge|e5|nomic/.test(n)) return "embed";
  if (/cod(er|e)|starcoder|devstral|codestral/.test(n)) return "coder";
  // A small parameter count is a fast model: 0.5b, 1.5b, 3b and 3.8b alike.
  const sized = /(?:^|[^0-9.])(\d+(?:\.\d+)?)b(?![a-z])/.exec(n);
  if (sized && Number(sized[1]) <= 4) return "fast";
  if (/mini|flash|haiku|small|tiny|phi/.test(n)) return "fast";
  if (/research|search|sonar|perplex/.test(n)) return "researcher";
  return "brain";
}

const contextKFor = (name = "") => {
  const n = String(name).toLowerCase();
  if (/1m|gemini|deepseek-(flash|v4)/.test(n)) return 1000;
  if (/128k|gpt-[4-9]|gpt-oss|claude|llama-?3\.[1-3]|gemma-?4|grok-[4-9]|glm-[45]|kimi/.test(n))
    return 128;
  if (/32k|qwen|mistral-large/.test(n)) return 32;
  return 8;
};

/**
 * Every model FRIDAY can actually route to right now, ordered best-first:
 * resident local models, then reachable local models, then cloud providers
 * whose key just passed a real API call. A cloud model never appears here
 * without a working key.
 */
async function routable(ctx = {}) {
  const inv = await inventory(ctx);
  const resident = new Set(inv.running.map((m) => m.id));
  const ollamaProvider = inv.providers.find((p) => p.id === "ollama" && p.online);
  const engineFacts = ollamaProvider
    ? await ollamaFacts(
        (ollamaProvider.models || []).filter((m) => m.loaded !== false).map((m) => m.id),
        { show: ctx.ollamaShow || ollamaShow },
      )
    : new Map();
  const tiers = readAccessTiers(ctx.userData);
  const out = [];

  for (const provider of inv.providers) {
    const servedHere = (m) => provider.id === "ollama" && m.runner === "llamacpp";
    if (!provider.online && !(provider.models || []).some(servedHere)) continue;
    if (provider.id === "local") continue; // raw files need an engine to serve them
    const cloud = CLOUD[provider.id];
    // The owner's custom base URL is a documented streaming surface too, so a
    // provider without a built-in `chat` base is routable once one is set.
    const urls = cloud ? resolveEndpoints(ctx.userData, provider.id) : null;
    if (cloud && !urls?.base) continue;
    const key = cloud ? resolveKey(ctx.userData, provider.id) : null;
    if (cloud && !key) continue;
    // Cost tier the owner picked for this provider (free-only / paid-only).
    const tier = tiers[provider.id] || "auto";

    for (const model of filterByTier(provider.models, cloud ? tier : "auto", provider.id)) {
      // Ollama is closed: only what llama.cpp serves can answer.
      if (!provider.online && !servedHere(model)) continue;
      const wire = cloud
        ? urls.custom
          ? "online" // custom gateways are OpenAI-compatible
          : cloud.wire
        : provider.id === "ollama"
          ? "ollama"
          : provider.id;
      const endpoint = cloud ? urls.base : provider.endpoint;
      const accessRecord =
        model.accessRecord ||
        modelAccess.classifyModel({
          providerId: provider.id,
          modelId: model.id,
          kind: provider.kind,
          catalogue: model.catalogue || model,
          declaredAccess: cloud && tier !== "auto" ? tier : null,
          customEndpoint: Boolean(urls?.custom),
          endpoint,
        });
      const catalogue = withEngineFacts(
        model.catalogue || model,
        provider.id === "ollama" ? engineFacts.get(model.id) : null,
      );
      const capabilities = modelCapabilities.resolveCapabilities({
        id: model.id,
        contextK: contextKFor(model.id),
        catalogue,
        meta: {
          modelName: model.id,
          catalogue,
        },
      });
      // The window the engine or provider reported is real; the name guess is the last resort and says so.
      const reportedWindow = capabilities.sources?.longContext === "measured";
      const registryId = `${provider.id}:${model.id}`;
      const providerModelId = model.id;
      const modelTitle = model.name && model.name !== model.id ? model.name : model.id;
      const displayName = `${servedHere(model) ? "llama.cpp" : provider.name} · ${modelTitle}`;
      const canonicalModelId = `${provider.id}/${model.id}`;
      const now = Date.now();
      const pricing = accessRecord?.pricing || accessRecord?.pricingEvidence || null;
      const entitlement = accessRecord?.entitlement || null;
      const verification = accessRecord?.verification || "UNVERIFIED";
      const lastSeen = now;
      const lastVerified = accessRecord?.lastVerified || 0;
      // The kernel's own pick among cloud models follows the same evidence as the desktop's (kernel/router.py rank_key).
      const quality = cloud ? cloudModels.kernelQuality(provider.id, model.id) : null;

      out.push({
        id: registryId,
        registryId,
        providerId: provider.id,
        providerModelId,
        displayName,
        canonicalModelId,
        endpoint,
        wireProtocol: wire,
        kind: provider.kind,
        type: provider.kind,
        capabilities,
        pricing,
        entitlement,
        health: "unknown",
        verification,
        lastSeen,
        lastVerified,
        label: displayName,
        provider: wire,
        role: inferRole(model.id),
        api_key: provider.id === "onnx" ? (onnxRunner?.key ?? null) : key,
        params: model.parameters || "",
        contextK: reportedWindow ? capabilities.contextK : contextKFor(model.id),
        contextSource: reportedWindow ? "declared" : "inferred",
        accessRecord,
        supportsStreaming: capabilities.streaming,
        supportsTools: capabilities.tools,
        supportsVision: capabilities.vision,
        status: model.loaded === false ? "unavailable" : "ready",
        options: {
          model: model.id,
          registryId,
          providerId: provider.id,
          providerModelId,
          canonicalModelId,
          wireProtocol: wire,
          kind: provider.kind,
          pricing,
          entitlement,
          verification,
          lastSeen,
          lastVerified,
          access: modelAccess.coarseAccess(accessRecord),
          accessRecord,
          ...(quality === null ? {} : { quality }),
          ...(model.notice ? { notice: model.notice } : {}),
          ...(model.loaded === false ? { loaded: false } : {}),
          ...(cloud?.chatPath && !urls.custom ? { chat_path: cloud.chatPath } : {}),
        },
        // routing metadata (not sent to the kernel router constructor)
        meta: {
          registryId,
          providerId: provider.id,
          providerName: provider.name,
          ...(provider.id === "ollama"
            ? { runner: servedHere(model) ? "llamacpp" : "ollama" }
            : {}),
          providerModelId,
          displayName,
          canonicalModelId,
          wireProtocol: wire,
          kind: provider.kind,
          modelName: model.id,
          endpoint,
          customEndpoint: Boolean(urls?.custom),
          resident: provider.id === "ollama" && resident.has(model.id),
          loaded: model.loaded !== false,
          ...(model.notice ? { notice: model.notice } : {}),
          sizeGb: model.sizeGb ?? 0,
          accessTier: cloud ? tier : "auto",
          declaredAccess: cloud && tier !== "auto" ? tier : null,
          accessRecord,
          capabilities,
          catalogue: model.catalogue || null,
          pricing,
          entitlement,
          verification,
          lastSeen,
          lastVerified,
        },
      });
    }
  }

  const rank = (m) => (m.meta.resident ? 0 : m.meta.kind === "local" ? 1 : 2);
  out.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  return publishCatalogue({ at: Date.now(), models: out });
}

let lastGoodCatalogue = { at: 0, models: [] };

/** Swap in a validated catalogue. A broken refresh keeps the previous generation. */
function publishCatalogue(next) {
  const committed = modelRouter.commitCatalogue(lastGoodCatalogue.models, next.models);
  if (!committed.ok) {
    return { at: lastGoodCatalogue.at, models: lastGoodCatalogue.models, keptPrevious: true };
  }
  lastGoodCatalogue = { at: next.at, models: committed.snapshot };
  return { at: lastGoodCatalogue.at, models: lastGoodCatalogue.models, keptPrevious: false };
}

const ROLE_BY_TASK = {
  chat: "brain",
  reasoning: "brain",
  code: "coder",
  fast: "fast",
  research: "researcher",
  embed: "embed",
};

/**
 * Auto mode: the best AVAILABLE model for a task, then honest fallbacks.
 * Returns [] when nothing qualifies so the caller can say so plainly.
 */
function selectForTask(models, task = "chat", preferred = []) {
  const wanted = ROLE_BY_TASK[task] || "brain";
  const byId = new Map(models.map((m) => [m.id, m]));
  // Catalogue ids ("qwen2.5-32b") rarely equal engine tags ("qwen2.5:32b"),
  // so match loosely on the normalised name before giving up on a preference.
  const norm = (value) =>
    String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const explicit = preferred
    .map((id) => {
      const direct = byId.get(id) || models.find((m) => m.meta.modelName === id);
      if (direct) return direct;
      const key = norm(id);
      if (!key) return null;
      return (
        models.find((m) => norm(m.meta.modelName) === key) ||
        models.find(
          (m) => norm(m.meta.modelName).startsWith(key) || key.startsWith(norm(m.meta.modelName)),
        ) ||
        null
      );
    })
    .filter((m, index, list) => m && list.indexOf(m) === index);

  const matching = models.filter((m) => m.role === wanted && !explicit.includes(m));
  const rest = models.filter(
    (m) => m.role !== wanted && !explicit.includes(m) && m.role !== "embed",
  );
  return [...explicit, ...matching, ...rest];
}

function coerceChatText(raw) {
  if (raw == null) return "";
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") return item.text || item.content || "";
        return "";
      })
      .join("");
  }
  return String(raw);
}

/** Ollama chat is newline JSON. The native adapter owns the parser. */
function parseOllamaStream(text) {
  return require("./protocol-ollama-native.cjs").parseStream(text);
}

function parseOpenAiSse(text) {
  return require("./protocol-openai-compatible.cjs").parseStream(text);
}

function extractChatText(res, provider) {
  if (!res) return "";
  if (provider === "anthropic") {
    return String(res.body?.content?.[0]?.text || "").trim();
  }
  const sse = parseOpenAiSse(res.text);
  if (sse.content) return sse.content;
  return String(
    coerceChatText(res.body?.choices?.[0]?.message?.content) ||
      coerceChatText(res.body?.choices?.[0]?.text) ||
      coerceChatText(res.body?.content?.[0]?.text) ||
      "",
  ).trim();
}

function probeResult(res, provider, extra = {}) {
  const headers = res?.headers || {};
  const status = res?.status || 0;
  if (!res?.ok) {
    return {
      ok: false,
      error: describeFailure(res),
      status,
      headers,
      latencyMs: res?.latencyMs ?? null,
      ...extra,
    };
  }
  const response = extractChatText(res, provider);
  if (!response && !extra.allowEmpty) {
    return {
      ok: false,
      error: "empty model response",
      status,
      headers,
      latencyMs: res?.latencyMs ?? null,
      response: "",
      ...extra,
    };
  }
  return {
    ok: true,
    latencyMs: res.latencyMs,
    response,
    status,
    headers,
    ...extra,
  };
}

async function probeModel(spec, prompt = "Reply with the single word: ok.") {
  if (!spec) return { ok: false, error: "unknown model", status: 0, headers: {} };
  if (spec.provider === "ollama") {
    const result = await ollamaProbeRun(spec.options.model, prompt);
    return { headers: {}, status: result.ok ? 200 : 0, ...result };
  }
  const base = String(spec.endpoint || "").replace(/\/+$/, "");
  if (!base) return { ok: false, error: "no endpoint", status: 0, headers: {} };
  if (spec.provider === "anthropic") {
    const res = await request(`${base}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": spec.api_key || "",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: spec.options.model,
        max_tokens: 8,
        messages: [{ role: "user", content: prompt }],
      }),
      timeout: 30000,
    });
    return probeResult(res, "anthropic");
  }
  const url = openaiChatUrl(base, spec.options?.chat_path);
  const cloudSpec = spec.meta?.providerId ? CLOUD[spec.meta.providerId] : null;
  const authHeaders =
    cloudSpec && spec.api_key
      ? chatHeaders(cloudSpec, spec.api_key)
      : spec.api_key
        ? { Authorization: `Bearer ${spec.api_key}` }
        : {};
  const payload = {
    model: spec.options.model,
    messages: [{ role: "user", content: prompt }],
    max_tokens: 8,
  };
  const streamed = await request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeaders,
    },
    body: JSON.stringify({ ...payload, stream: true }),
    timeout: 30000,
  });
  const streamText = extractChatText(streamed, spec.provider);
  if (streamed.ok && streamText) {
    return probeResult(streamed, spec.provider, { streamed: true });
  }
  const res = await request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeaders,
    },
    body: JSON.stringify(payload),
    timeout: 30000,
  });
  return probeResult(res, spec.provider, {
    streamed: false,
    streamError: streamed.ok
      ? "stream returned no usable assistant text"
      : describeFailure(streamed),
  });
}

const PROBE_TTL_MS = 30 * 60 * 1000;
const probeCache = new Map();

function probeCacheKey(providerId, modelId, key = "", accessScope = "auto") {
  const secretHash = key ? keyHash(key) : "no-key";
  return `${providerId}:${modelId}:${secretHash}:${accessScope || "auto"}`;
}

function cachedProbeRecord(providerId, modelId, key = "", accessScope = "auto") {
  const cached = probeCache.get(probeCacheKey(providerId, modelId, key, accessScope));
  if (!cached || Date.now() - cached.at >= PROBE_TTL_MS) return null;
  return cached.record || null;
}

function stampProbe(spec, record, result) {
  spec.meta = spec.meta || {};
  spec.options = spec.options || {};
  spec.meta.accessRecord = record;
  spec.meta.probe = result
    ? {
        ok: result.ok,
        status: result.status || 0,
        error: result.error || null,
        streamed: Boolean(result.streamed),
      }
    : spec.meta.probe;
  spec.options.accessRecord = record;
  spec.options.access = modelAccess.coarseAccess(record);
  spec.accessRecord = record;
  spec.access = modelAccess.coarseAccess(record);
}

async function probeAndStamp(spec) {
  if (!spec || spec.meta?.kind === "local" || spec.type === "local") return spec;
  const current = spec.meta?.accessRecord || spec.options?.accessRecord || spec.accessRecord;
  if (current?.verification === "VERIFIED") {
    const expires = Number(current.evidence?.expiresAt || 0);
    if (!expires || expires > Date.now()) return spec;
  }
  const cacheKey = probeCacheKey(
    spec.meta?.providerId || spec.provider,
    spec.meta?.modelName || spec.options?.model || spec.id,
    spec.api_key || "",
    spec.meta?.declaredAccess || "auto",
  );
  const cached = probeCache.get(cacheKey);
  if (cached && Date.now() - cached.at < PROBE_TTL_MS) {
    stampProbe(spec, cached.record, null);
    return spec;
  }
  const result = await probeModel(spec);
  const providerId = spec.meta?.providerId || spec.provider;
  const modelId = spec.meta?.modelName || spec.options?.model || spec.id;
  const plan = noteGroqPlan(providerId, spec.api_key, modelId, result.headers);
  const record =
    plan === "developer"
      ? modelAccess.classifyModel({ providerId, modelId, kind: "cloud", account: { plan } })
      : modelAccess.applyProbe(current, result);
  stampProbe(spec, record, result);
  probeCache.set(cacheKey, { at: Date.now(), record });
  return spec;
}

/**
 * Lazy live verification: classify from official evidence, then probe only the
 * highest-ranked free candidates the router is about to use. No global 3-model
 * discovery cap. Successful probes stay cached; the next candidate is probed
 * only when needed.
 */
async function lazyVerifyForRoute(models, options = {}) {
  const list = Array.isArray(models) ? models : [];
  if (!list.length) return list;
  const {
    task = "chat",
    preferred = [],
    policy = "free-preferred",
    mode = "auto",
    offline = false,
    health = null,
    limit = 4,
    requirements = {},
    qualityTarget = null,
  } = options;
  if (offline) return list;
  const usage = modelRouter.normalisePolicy(policy);
  if (usage === "paid-only") return list;
  if (requirements?.privacy === "private" || qualityTarget === "private") return list;

  const ordered = modelRouter.selectVerificationCandidates(list, {
    task,
    preferred,
    policy: usage,
    mode,
    offline,
    health,
    requirements,
    qualityTarget,
  });

  let verified = 0;
  const want = Math.max(1, Number(limit) || 4);
  const needed = [];
  for (const spec of ordered) {
    if (verified + needed.length >= want) break;
    const current = spec.meta?.accessRecord || spec.options?.accessRecord;
    if (
      modelAccess.isVerifiedFree(current) ||
      modelAccess.effectiveStatus(current) === "FREE_RATE_LIMITED"
    ) {
      verified += 1;
    } else {
      needed.push(spec);
    }
  }
  if (needed.length) {
    await Promise.all(needed.map((spec) => probeAndStamp(spec)));
  }
  return list;
}

/** @deprecated numeric limit was a global 3-model cap — ignored. */
async function verifyRoutableFree(models, options = {}) {
  const opts = typeof options === "number" ? {} : options || {};
  return lazyVerifyForRoute(models, opts);
}

/* ------------------------------------------------------- online discovery */
/**
 * Real model discovery from official indexes.
 *  - Hugging Face public API (GGUF + safetensors repos, includes NVIDIA
 *    Nemotron and everything newly released).
 *  - The local Ollama library tags for anything already pullable.
 * Results are cached on disk so the list still works offline.
 */
let discoveryCache = { at: 0, query: "", items: [] };

function discoveryFile(root) {
  // Canonical: <FRIDAY_ROOT>\cache\model-discovery.json. No root, no disk cache.
  return root ? path.join(root, "cache", "model-discovery.json") : null;
}

function readDiscoveryCache(userData) {
  const source = discoveryFile(userData);
  if (!source) return { at: 0, query: "", items: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(source, "utf8"));
    if (Array.isArray(parsed.items)) return parsed;
  } catch {
    /* no cache yet */
  }
  return { at: 0, query: "", items: [] };
}

function writeDiscoveryCache(userData, payload) {
  const target = discoveryFile(userData);
  if (!target) return;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(payload), "utf8");
  } catch {
    /* cache is best-effort */
  }
}

/**
 * What each kind asks the public index for: its task there, whether only GGUF counts (what the engines here run), the
 * page's category, and for a kind no engine here loads from the index, why there is no Install.
 */
const SEARCH_KINDS = Object.freeze({
  chat: { gguf: true },
  coding: { gguf: true },
  vision: { gguf: true, task: "image-text-to-text", category: "Vision" },
  memory: { gguf: true, task: "feature-extraction", category: "Embedding" },
  ears: {
    task: "automatic-speech-recognition",
    category: "Speech to Text",
    reason: "FRIDAY hears with the ears listed here. Another one has no engine yet.",
  },
  voices: {
    task: "text-to-speech",
    category: "Text to Speech",
    reason: "FRIDAY speaks with the voices listed here. Another one has no engine yet.",
  },
  images: {
    task: "text-to-image",
    category: "Image",
    reason:
      "ComfyUI runs image models. Get the checkpoint file from its page and add it in Add your own.",
  },
});

function hfToSpec(m, kind = "chat") {
  const spec = hfSpecOf(m);
  const ask = SEARCH_KINDS[kind] || SEARCH_KINDS.chat;
  return {
    ...spec,
    ...(ask.category ? { category: ask.category } : {}),
    ...(ask.reason ? { sources: [], pullRef: null, noRunner: ask.reason } : {}),
  };
}

function hfSpecOf(m) {
  const id = String(m.modelId || m.id || "");
  const tags = Array.isArray(m.tags) ? m.tags : [];
  const gguf = tags.includes("gguf");
  const vendor = id.split("/")[0] || "community";
  const name = id.split("/").slice(1).join("/") || id;
  const paramsHit = /(\d+(?:\.\d+)?)\s*[bB]\b/.exec(name);
  const category = /embed/i.test(name)
    ? "Embedding"
    : /whisper|speech|stt/i.test(name)
      ? "Speech to Text"
      : /vision|vl|llava/i.test(name)
        ? "Vision"
        : /coder|code/i.test(name)
          ? "Coding"
          : "Chat";
  return {
    id: `hf:${id}`,
    name,
    vendor,
    provider: gguf ? "ollama" : "transformers",
    kind: "local",
    category,
    format: gguf ? "GGUF" : "Safetensors",
    params: paramsHit ? `${paramsHit[1]}B` : "—",
    downloads: Number(m.downloads || 0),
    likes: Number(m.likes || 0),
    updatedAt: m.lastModified || null,
    url: `https://huggingface.co/${id}`,
    pullRef: gguf ? null : id,
    source: "huggingface.co",
    // Real, resolvable download routes for this repo — never a dead button.
    sources: gguf
      ? [
          {
            kind: "hf-gguf",
            repo: id,
            match: ["Q4_K_M", "Q4_K_S", "Q5_K_M", "Q8_0"],
            label: `Hugging Face · ${id}`,
          },
        ]
      : [{ kind: "hf-repo", repo: id, label: `Hugging Face · ${id}` }],
  };
}

async function searchOnlineModels(
  query = "",
  { userData = null, limit = 40, sort = "downloads", kind = "chat", fetchList = request } = {},
) {
  const ask = SEARCH_KINDS[kind] || SEARCH_KINDS.chat;
  const q = `${String(query || "").trim()}|${sort}|${kind}`;
  const fresh = Date.now() - discoveryCache.at < 5 * 60_000 && discoveryCache.query === q;
  if (fresh && discoveryCache.items.length)
    return { at: discoveryCache.at, items: discoveryCache.items, cached: true };

  const params = new URLSearchParams({
    limit: String(limit),
    sort: sort === "latest" ? "lastModified" : "downloads",
    direction: "-1",
    full: "false",
  });
  const search = String(query || "").trim();
  if (search) params.set("search", search);
  // FRIDAY's local engines run GGUF. A search for text must not return a
  // multi-gigabyte safetensors repo that "Install" would then pull whole.
  if (ask.gguf) params.set("filter", "gguf");
  if (ask.task) params.set("pipeline_tag", ask.task);

  const res = await fetchList(`https://huggingface.co/api/models?${params.toString()}`, {
    timeout: 12_000,
  });
  let items = [];
  if (res.ok && Array.isArray(res.body)) items = res.body.map((row) => hfToSpec(row, kind));

  // Anything the local Ollama daemon already knows about is pullable directly.
  try {
    const wanted = search.toLowerCase();
    const local = ask.reason ? [] : (await ollamaModels()).models || [];
    const localItems = local
      .filter((m) => wanted && String(m.name).toLowerCase().includes(wanted))
      .map((m) => ({
        id: `ollama:${m.name}`,
        name: m.name,
        vendor: "ollama",
        provider: "ollama",
        kind: "local",
        category: "Chat",
        format: "GGUF",
        params: m.parameters || "—",
        downloads: 0,
        likes: 0,
        updatedAt: m.installedAt || null,
        url: `https://ollama.com/library/${String(m.name).split(":")[0]}`,
        pullRef: m.name,
        source: "ollama.com",
        sources: [{ kind: "ollama", ref: m.name, label: `Ollama registry · ${m.name}` }],
        installedLocally: true,
      }));
    const seen = new Set(items.map((i) => i.name.toLowerCase()));
    items = [...localItems.filter((i) => !seen.has(i.name.toLowerCase())), ...items];
  } catch {
    /* Ollama not running — HF results still stand */
  }

  if (items.length === 0) {
    const cached = readDiscoveryCache(userData);
    // Only an answer to the same question: the last list may be another search, or another kind of model.
    if (cached.items.length && cached.query === q)
      return { at: cached.at, items: cached.items, cached: true, offline: true };
    return {
      at: Date.now(),
      items: [],
      cached: false,
      error: res.error || "discovery unavailable",
    };
  }

  discoveryCache = { at: Date.now(), query: q, items };
  writeDiscoveryCache(userData, discoveryCache);
  return { at: discoveryCache.at, items, cached: false };
}

/**
 * AI-assisted catalogue refresh.
 *
 * When the user has configured a cloud provider key, FRIDAY asks that model
 * which local models are current right now and where they live, then verifies
 * every suggestion against the real Hugging Face API before offering it. A
 * suggestion that cannot be resolved to a downloadable repo is dropped, so the
 * list never contains a model that cannot actually be installed.
 */
async function aiModelSuggestions({
  userData = null,
  system = null,
  query = "",
  candidates = [],
  ask = request,
} = {}) {
  // `candidates` are the cloud chat models both firewalls allow now, free ones first (main.cjs). Nothing else is asked.
  const usable = candidates
    .map((row) => ({ id: row.providerId, model: row.modelId, cfg: CLOUD[row.providerId] }))
    .map((row) => ({ ...row, key: row.cfg ? resolveKey(userData, row.id) : null }))
    .filter((row) => row.key && row.model && row.cfg.wire === "online")
    .map((row) => ({ ...row, base: resolveEndpoints(userData, row.id)?.base }))
    .filter((row) => row.base)
    .slice(0, 3);
  if (!usable.length)
    return {
      ok: false,
      items: [],
      error:
        "no cloud model may be asked now: connect a provider with a free model, or turn paid access on",
    };

  const profile = system
    ? `The PC has ${system.vramGb || 0} GB VRAM, ${system.ramGb || 0} GB RAM, GPU ${system.gpu || "unknown"}.`
    : "";
  const prompt = [
    "List the strongest currently-released open-weight local LLMs that can be downloaded today.",
    profile,
    query ? `Focus on: ${query}.` : "",
    'Reply with JSON only: {"models":[{"name":"","huggingfaceRepo":"owner/repo","ollamaTag":"","params":"","use":""}]}.',
    "huggingfaceRepo must be a real GGUF repository. Maximum 12 entries.",
  ]
    .filter(Boolean)
    .join(" ");

  let res = null;
  let picked = usable[0];
  for (const row of usable) {
    picked = row;
    res = await ask(`${row.base}/chat/completions`, {
      method: "POST",
      timeout: 30_000,
      headers: { "content-type": "application/json", ...chatHeaders(row.cfg, row.key) },
      body: JSON.stringify({ model: row.model, messages: [{ role: "user", content: prompt }] }),
    });
    if (res.ok) break;
  }
  if (!res.ok)
    return { ok: false, items: [], error: res.error || `${picked.id} returned HTTP ${res.status}` };

  let parsed = null;
  try {
    // Not every model answers with bare JSON: the object is taken out of the words around it.
    const said = String(res.body?.choices?.[0]?.message?.content || "");
    parsed = JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1) || "{}");
  } catch {
    parsed = null;
  }
  const raw = Array.isArray(parsed?.models) ? parsed.models.slice(0, 12) : [];
  if (!raw.length)
    return { ok: false, items: [], error: "the model returned no usable suggestions" };

  const download = require("./model-download.cjs");
  const items = [];
  for (const entry of raw) {
    const repo = String(entry.huggingfaceRepo || "").trim();
    if (!repo.includes("/")) continue;
    const listing = await download.hfFiles(repo);
    if (!listing.ok) continue; // unverifiable → not offered
    const file = download.pickGguf(listing.files, ["Q4_K_M", "Q5_K_M", "Q8_0"]);
    const sources = [];
    if (entry.ollamaTag)
      sources.push({
        kind: "ollama",
        ref: String(entry.ollamaTag),
        label: `Ollama registry · ${entry.ollamaTag}`,
      });
    sources.push(
      file
        ? {
            kind: "hf-gguf",
            repo,
            match: ["Q4_K_M", "Q5_K_M", "Q8_0"],
            label: `Hugging Face · ${repo}`,
          }
        : { kind: "hf-repo", repo, label: `Hugging Face · ${repo}` },
    );
    items.push({
      id: `ai:${repo}`,
      name: String(entry.name || repo.split("/").pop()),
      vendor: repo.split("/")[0],
      provider: file ? "ollama" : "transformers",
      kind: "local",
      category: /coder|code/i.test(entry.use || entry.name || "") ? "Coding" : "Chat",
      format: file ? "GGUF" : "Safetensors",
      params: String(entry.params || "—"),
      downloads: 0,
      likes: 0,
      updatedAt: null,
      url: `https://huggingface.co/${repo}`,
      pullRef: entry.ollamaTag || null,
      source: `AI suggestion · verified on huggingface.co`,
      note: String(entry.use || ""),
      sources,
    });
  }
  return {
    ok: items.length > 0,
    items,
    via: picked.id,
    error: items.length ? null : "no suggestion could be verified",
  };
}

module.exports = {
  setMainRunner,
  setOnnxRunner,
  mainRunnerServes,
  ollamaHeldCached,
  ollamaProviderModels,
  findOnPath,
  commandAvailable,
  followPages,
  OLLAMA,
  request,
  ollamaListError,
  lmStudioCatalog,
  ollamaCatalog,
  lmStudioResult,
  chatHeaders,
  providerMessage,
  describeFailure,
  migrateCredentials,
  searchOnlineModels,
  aiModelSuggestions,
  CLOUD,
  LOCAL_ENGINES,
  localEndpointCandidates,
  openaiChatUrl,
  acceptEndpoint,
  inventory,
  localEngine,
  testProvider,
  ollamaModels,
  ollamaShow,
  ollamaFacts,
  withEngineFacts,
  ollamaPull,
  ollamaDelete,
  ollamaEmbedProbe,
  ollamaProbeRun,
  engineProbeRun,
  ollamaUnload,
  ollamaWarm,
  ollamaWarmBody,
  ollamaKeepAlive,
  ollamaKeepAliveFor,
  planningFacts,
  ollamaNumCtx,
  refreshChatPlan,
  chatPlanNow,
  setEarVramGb,
  measureDraft,
  draftDepthOf,
  ollamaDraftOptions,
  resetChatPlan,
  ollamaRunning,
  coreOffload,
  localFolders,
  localFoldersAsync,
  scanModelFolderAsync,
  forgetLocalFolders,
  readKeys,
  primeKeys,
  writeKey,
  readEndpoints,
  writeEndpoint,
  resolveEndpoints,
  invalidateProviderCache,
  ACCESS_TIERS,
  looksFree,
  filterByTier,
  readAccessTiers,
  writeAccessTier,
  readOwnerDeclarations,
  writeOwnerDeclaration,
  testProviderChat,
  openAiChatUrl,
  startEngine,
  stopEngine,
  stopManagedEngines,
  ensureEngine,
  engineLifecycle,
  startCore,
  setLoadLane,
  stopCore,
  coreEndpoint,
  onCoreChange,
  bindCoreKernel,
  pushCoreToKernel,
  coreKernelRow,
  engineStatus,
  resolveEngineStart,
  ENGINE_CONTROL,
  routable,
  selectForTask,
  probeModel,
  probeAndStamp,
  lazyVerifyForRoute,
  verifyRoutableFree,
  parseOpenAiSse,
  parseOllamaStream,
  lmStudioEngine,
  extractChatText,
  inferRole,
};
