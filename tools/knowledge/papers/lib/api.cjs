// FRIDAY · tools/knowledge/papers · lib/api
//
// Polite access to the public web services behind Papers, Books & Shows, Package Lookup and Security Advisories. Every
// request goes through the one toolkit runtime (address guard, size cap, workspace cache with a marked stale answer);
// this adds what those services ask of a client: one queue per host with a gap between requests, a pause when a server
// says 429 or 503, no retry of a 403, an identifying User-Agent, and a key from the Secrets Vault put in by the desktop
// (this code never sees its value). A toolkit gives its services as one table: { name: { base, label, gapMs } }.
const { electronModule } = require("../../knowledge/lib/net.cjs");

const USER_AGENT =
  "FRIDAY-desktop/1.0 (https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT; local assistant)";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A server that asks for longer than this gets no waiting call: the answer says when to try again. */
const MAX_WAIT_MS = 10_000;
const DEFAULT_PAUSE_MS = 30_000;

/** host → { tail, next, until }: shared by every call in this process, so two actions never crowd one server. */
const QUEUES = new Map();
const resetQueues = () => QUEUES.clear();

const isJson = (text) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Milliseconds of a Retry-After header (seconds or a date), or null. */
function retryAfterMs(value, at) {
  if (!value) return null;
  if (/^\d+$/.test(String(value).trim())) return Number(value) * 1000;
  const when = Date.parse(value);
  return Number.isFinite(when) ? Math.max(0, when - at) : null;
}

function createApi(deps = {}, { toolkit, hosts }) {
  const runtime = deps.runtime || electronModule("toolkit-runtime.cjs");
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || realSleep;
  const table = {};
  for (const [name, row] of Object.entries(hosts))
    table[name] = { ...row, ...((deps.hosts && deps.hosts[name]) || {}) };

  const pauseError = (row, ms) => ({
    ok: false,
    rateLimited: true,
    error: `${row.label} asked FRIDAY to slow down. Try again in ${Math.max(1, Math.ceil(ms / 1000))} s.`,
  });

  /** Runs `job` when this host's turn comes; a host without a gap is not queued. */
  function turn(row, job) {
    const key = new URL(row.base).host;
    const queue = QUEUES.get(key) || { tail: Promise.resolve(), next: 0, until: 0 };
    QUEUES.set(key, queue);
    const go = async () => {
      if (queue.until - now() > MAX_WAIT_MS) return pauseError(row, queue.until - now());
      const wait = Math.max(queue.next, queue.until) - now();
      if (wait > 0) await sleep(wait);
      const result = await job(queue);
      if (row.gapMs && !(result && result.cached)) queue.next = now() + row.gapMs;
      return result;
    };
    if (!row.gapMs) return go();
    const run = queue.tail.then(go);
    queue.tail = run.catch(() => undefined);
    return run;
  }

  async function fetchOnce(row, url, options) {
    const headers = {
      "user-agent": deps.userAgent || USER_AGENT,
      accept: options.accept || (options.text ? "*/*" : "application/json"),
      ...(options.headers || {}),
    };
    const timeoutMs = options.timeoutMs || 20_000;
    if (options.secret)
      return deps.secrets.fetch(options.secret.id, url, {
        header: options.secret.header,
        prefix: options.secret.prefix,
        headers,
        timeoutMs,
        maxBytes: options.maxBytes,
      });
    return runtime.fetchText(url, {
      method: options.method,
      body: options.body,
      headers,
      timeoutMs,
      maxBytes: options.maxBytes,
      ttlMs: options.ttlMs || HOUR,
      cacheKey: options.cacheKey || `${url}${options.body ? `\n${options.body}` : ""}`,
      cacheRoot: deps.root || undefined,
      toolkit,
      ...(options.text ? {} : { keep: isJson }),
      ctx: deps.toolCtx || { root: deps.root || null },
    });
  }

  /**
   * One request. `path` is appended to the service's base. Answers `{ ok, body, cached, stale }` or an honest
   * `{ ok:false, status, notFound, rateLimited, offline, error }`. `text: true` keeps the body as text.
   */
  async function request(name, path, options = {}) {
    const row = table[name];
    const url = `${row.base}${path}`;
    const res = await turn(row, async (queue) => {
      let got = await fetchOnce(row, url, options);
      const busy = () =>
        got && !got.ok && !got.cached && (got.status === 429 || got.status === 503);
      const asked = () => retryAfterMs(got.headers && got.headers["retry-after"], now());
      const dropped = got && !got.ok && got.offline && (!deps.online || deps.online() !== false);
      if (busy() ? (asked() ?? 0) <= MAX_WAIT_MS : dropped) {
        await sleep(busy() ? Math.max(asked() ?? 0, row.gapMs || 0, 1500) : 400);
        got = await fetchOnce(row, url, options);
      }
      if (busy()) queue.until = now() + (asked() ?? DEFAULT_PAUSE_MS);
      return got;
    });
    if (!res || (!res.ok && !res.cached)) {
      const status = res && res.status;
      if (res && res.rateLimited) return res;
      if (status === 429 || status === 503)
        return {
          ok: false,
          status,
          rateLimited: true,
          error: `${row.label} is limiting requests right now. Try again in a minute.`,
        };
      if (status === 404)
        return { ok: false, status, notFound: true, error: `${row.label} has no such entry.` };
      if (options.secret && (status === 401 || status === 403))
        return {
          ok: false,
          status,
          error: `${row.label} refused the key saved as ${options.secret.id} in the Secrets Vault.`,
        };
      return {
        ok: false,
        ...(status ? { status } : {}),
        // A name that does not resolve is what an offline PC sees first.
        ...(res && (res.offline || res.timedOut || /^Could not find /.test(res.error || ""))
          ? { offline: true }
          : {}),
        error: status ? `${row.label} answered ${status}.` : (res && res.error) || "No answer.",
      };
    }
    let body = res.text;
    if (!options.text) {
      try {
        body = JSON.parse(res.text);
      } catch {
        return {
          ok: false,
          error: res.truncated
            ? `The answer from ${row.label} is too large to read.`
            : `${row.label} sent something FRIDAY cannot read.`,
        };
      }
    }
    return { ok: true, body, cached: Boolean(res.cached), stale: Boolean(res.stale) };
  }

  /** Is a key saved in the Secrets Vault? Only yes or no; the desktop puts the value into the request. */
  async function hasSecret(id) {
    try {
      return Boolean(
        deps.secrets && typeof deps.secrets.has === "function" && (await deps.secrets.has(id)),
      );
    } catch {
      return false;
    }
  }

  return { request, hasSecret, now };
}

/** What an answer says about where its data came from: cached, and the network-is-down note of a stale copy. */
function freshness(...results) {
  const used = results.filter((entry) => entry && entry.ok);
  return {
    cached: used.length > 0 && used.every((entry) => entry.cached),
    ...(used.some((entry) => entry.stale)
      ? { stale: true, note: "A service did not answer; part of this is the last copy FRIDAY had." }
      : {}),
  };
}

/** `job` over `items`, at most `width` at a time, results in order. */
async function pool(items, width, job) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      out[index] = await job(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return out;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Plain text of a piece of HTML or XML: tags dropped, the common entities decoded, spaces tidied. */
function plainText(value, max = 4000) {
  const text = String(value ?? "")
    .replace(/<\/(?:p|div|li|jats:p|jats:title)>|<br\s*\/?>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
      if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? whole;
      const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
    })
    .replace(/\s+/g, " ")
    // Unseen characters that turn or hide text; the joiners of Indian scripts stay.
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (/[\u200c\u200d]/.test(char) ? char : ""))
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const clampInt = (value, low, high, fallback) => {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && value != null ? Math.max(low, Math.min(high, n)) : fallback;
};

/** The run() of a toolkit: dispatches on `action` to what `create(deps)` built; an error is an answer, never a throw. */
function runner(title, manifest, create, depsFromCtx) {
  const actions = Object.freeze(Object.keys(manifest.actions));
  return {
    actions: [...actions],
    async run(input = {}, ctx = {}) {
      const { action, ...params } = input && typeof input === "object" ? input : {};
      const name = String(action || "");
      if (!actions.includes(name))
        return {
          ok: false,
          error: `Unknown action "${name}". ${title} actions: ${actions.join(", ")}.`,
        };
      try {
        return await create(depsFromCtx(params, ctx || {}, {}))[name](params);
      } catch (error) {
        return { ok: false, action: name, error: String((error && error.message) || error) };
      }
    },
  };
}

module.exports = {
  createApi,
  freshness,
  pool,
  plainText,
  clampInt,
  runner,
  resetQueues,
  USER_AGENT,
  HOUR,
  DAY,
};
