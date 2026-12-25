// FRIDAY · tools/data/http-client · HTTP API Client
//
// GET and HEAD a public web API (safe), send POST, PUT, PATCH or DELETE (asks: it sends data out), keep a small
// collection of saved requests, and turn a pasted curl command into a request without running it. Requests to
// this PC or the local network are blocked unless the owner allows local addresses for this toolkit; FRIDAY's
// own ports never. A secret header takes its value from the Secrets Vault inside FRIDAY and the value is never
// returned. Responses are capped at 2 MB and 20 s, with at most 5 redirects, each checked again.

const fs = require("node:fs");
const path = require("node:path");
const { createEnv, guarded, writeAtomic, Refusal } = require("../database/lib/toolkit-env.cjs");
const { send } = require("./lib/http.cjs");
const { parseCurl, SECRET_HEADER } = require("./lib/curl.cjs");
const { checkUrl } = require("./lib/guard.cjs");

const TITLE = "HTTP API Client";
const COLLECTION = path.join("config", "http-collections.json");
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];
const READ_METHODS = ["GET", "HEAD"];
const MAX_SAVED = 200;

/** The secret ids this toolkit may inject (its manifest's requires.secrets): one per saved API key. */
const SECRET_IDS = Array.from({ length: 8 }, (_, i) => `http.key${i + 1}`);
const SECRET_PREFIXES = ["", "Bearer", "Token", "Key", "ApiKey", "Api-Key"];

/**
 * Local addresses only when the owner switched them on for this toolkit in Tools (the toolkit setting
 * httpAllowLocal, read through main); never from the caller's input. FRIDAY's own ports stay refused even then.
 */
function allowLocalOf(env) {
  const settings = env.services && env.services.settings;
  if (!settings || typeof settings.get !== "function") return false;
  try {
    return settings.get("httpAllowLocal") === true;
  } catch {
    return false;
  }
}

function withQuery(url, query) {
  let target;
  try {
    target = new URL(String(url));
  } catch {
    throw new Refusal("That is not a valid URL.");
  }
  for (const [key, value] of Object.entries(query || {}))
    target.searchParams.append(key, String(value));
  return target.toString();
}

function checkHeaders(headers) {
  for (const name of Object.keys(headers || {}))
    if (SECRET_HEADER.test(name))
      throw new Refusal(
        `Put no credential in a plain ${name} header. Save it in the Secrets Vault as one of ${SECRET_IDS.join(", ")} and use secretHeader { name, secretId }.`,
      );
}

function checkSecretHeader(secretHeader) {
  if (!secretHeader) return null;
  const name = String(secretHeader.name || "").trim();
  const secretId = String(secretHeader.secretId || "").trim();
  const prefix = secretHeader.prefix == null ? "Bearer" : String(secretHeader.prefix);
  if (!/^[A-Za-z][A-Za-z0-9-]{0,39}$/.test(name))
    throw new Refusal("secretHeader.name must be a header name.");
  if (!SECRET_IDS.includes(secretId))
    throw new Refusal(
      `secretHeader.secretId must be one of ${SECRET_IDS.join(", ")} (saved in the Secrets Vault).`,
    );
  if (!SECRET_PREFIXES.includes(prefix))
    throw new Refusal(
      `secretHeader.prefix must be one of: ${SECRET_PREFIXES.map((p) => p || '""').join(", ")}.`,
    );
  return { name, secretId, prefix };
}

/**
 * A request with one stored secret in one header. Main reads the secret and sends the request (https only, the
 * header dropped at any redirect that leaves the site, the value cut from the answer); this toolkit never sees it.
 */
async function sendWithSecret(env, { method, url, headers, body, secret }) {
  const secrets = env.services && env.services.secrets;
  if (!secrets || typeof secrets.fetch !== "function")
    throw new Refusal("Secret headers work in the FRIDAY desktop app only.");
  const started = Date.now();
  const result =
    (await secrets.fetch(secret.secretId, url, {
      method,
      headers,
      body: body == null ? undefined : body,
      header: secret.name,
      prefix: secret.prefix,
      timeoutMs: 20000,
      maxBytes: 2 * 1024 * 1024,
    })) || {};
  const answer = {
    ok: result.ok === true,
    status: result.status ?? null,
    url: result.url || url,
    headers: result.headers || {},
    contentType: String((result.headers && result.headers["content-type"]) || ""),
    truncated: Boolean(result.truncated),
    ms: Date.now() - started,
  };
  if (result.needsSecret) answer.needsSecret = true;
  if (result.blocked) answer.blocked = true;
  if (method !== "HEAD" && typeof result.text === "string") {
    if (/json/i.test(answer.contentType) && !answer.truncated) {
      try {
        answer.json = JSON.parse(result.text);
      } catch {
        answer.text = result.text;
      }
    } else answer.text = result.text;
  }
  if (!answer.ok) answer.error = String(result.error || `The server answered ${answer.status}.`);
  return answer;
}

async function perform(env, { method, url, query, headers, json, body, secretHeader }) {
  const verb = String(method || "GET").toUpperCase();
  checkHeaders(headers);
  const secret = checkSecretHeader(secretHeader);
  const target = withQuery(url, query);
  const allowLocal = secret ? false : allowLocalOf(env);
  const pre = checkUrl(target, { allowLocal });
  if (!pre.ok) return pre;
  if (secret && pre.url.protocol !== "https:")
    throw new Refusal("A secret header is only sent to an https address.");
  let payload = null;
  const sendHeaders = { ...(headers || {}) };
  if (json !== undefined && body !== undefined)
    throw new Refusal("Give json or body (text), not both.");
  if (json !== undefined) {
    payload = JSON.stringify(json);
    if (!Object.keys(sendHeaders).some((k) => k.toLowerCase() === "content-type"))
      sendHeaders["Content-Type"] = "application/json";
  } else if (body !== undefined) payload = String(body);
  if (READ_METHODS.includes(verb) && payload) throw new Refusal(`${verb} sends no body.`);
  if (env.probe)
    return {
      ok: true,
      probe: true,
      would: verb,
      url: target,
      secretHeader: secret ? secret.name : null,
    };
  if (secret) {
    const result = await sendWithSecret(env, {
      method: verb,
      url: target,
      headers: sendHeaders,
      body: payload,
      secret,
    });
    return { ...result, method: verb, secretHeader: secret.name };
  }
  const result = await send({
    method: verb,
    url: target,
    headers: sendHeaders,
    body: payload,
    allowLocal,
  });
  return { ...result, method: verb };
}

/* ------------------------------------------------------------- collection */

function collectionFile(env) {
  if (!env.workspace) throw new Refusal("The FRIDAY folder is not known.");
  return path.join(env.workspace, COLLECTION);
}

function readCollection(env) {
  try {
    const data = JSON.parse(fs.readFileSync(collectionFile(env), "utf8"));
    return data && typeof data === "object" && data.requests && typeof data.requests === "object"
      ? data
      : { version: 1, requests: {} };
  } catch {
    return { version: 1, requests: {} };
  }
}

function cleanSaved(request) {
  if (!request || typeof request !== "object") throw new Refusal("request must be an object.");
  const method = String(request.method || "GET").toUpperCase();
  if (![...READ_METHODS, ...WRITE_METHODS].includes(method))
    throw new Refusal(`method must be one of ${[...READ_METHODS, ...WRITE_METHODS].join(", ")}.`);
  const check = checkUrl(request.url, { allowLocal: true });
  if (!check.ok) throw new Refusal(check.error);
  const headers = request.headers && typeof request.headers === "object" ? request.headers : {};
  checkHeaders(headers);
  const out = { method, url: String(request.url), headers };
  const query = request.query || request.params;
  if (query && typeof query === "object") out.query = query;
  const json = request.json !== undefined ? request.json : request.data;
  if (json !== undefined) out.json = json;
  if (request.body !== undefined) out.body = String(request.body);
  if (request.secretHeader) out.secretHeader = checkSecretHeader(request.secretHeader);
  if (JSON.stringify(out).length > 100000)
    throw new Refusal("A saved request is capped at 100 KB.");
  return out;
}

/** The tier a saved request runs at: its method's tier (GET and HEAD safe; anything that sends data or a secret, write). */
function savedRisk(request) {
  const method = String((request && request.method) || "GET").toUpperCase();
  return READ_METHODS.includes(method) && !(request && request.secretHeader) ? "safe" : "write";
}

const ACTIONS = {
  get: (input, env) =>
    guarded(async () => {
      if (input.secretHeader)
        throw new Refusal(
          "A request with a secret header asks first: use the request action with method GET.",
        );
      return perform(env, {
        url: input.url,
        query: input.query,
        headers: input.headers,
        method: "GET",
      });
    }),
  head: (input, env) => guarded(async () => perform(env, { url: input.url, method: "HEAD" })),
  request: (input, env) =>
    guarded(async () => {
      const verb = String(input.method || "").toUpperCase();
      // GET and HEAD come here only to carry a secret header (a plain GET is the get action, which needs no ask).
      if (!WRITE_METHODS.includes(verb) && !(READ_METHODS.includes(verb) && input.secretHeader))
        throw new Refusal(
          `method must be one of ${WRITE_METHODS.join(", ")} (or GET and HEAD with a secretHeader).`,
        );
      return perform(env, { ...input, method: verb });
    }),
  save: (input, env) =>
    guarded(async () => {
      const name = String(input.name || "").trim();
      if (!/^[\w .-]{1,64}$/.test(name))
        throw new Refusal("The name may use letters, digits, space, . _ and - (64 at most).");
      const request = cleanSaved(input.request);
      const data = readCollection(env);
      if (!data.requests[name] && Object.keys(data.requests).length >= MAX_SAVED)
        throw new Refusal(`At most ${MAX_SAVED} saved requests.`);
      if (env.probe) return { ok: true, probe: true, would: "save", name };
      data.requests[name] = { ...request, savedAt: new Date().toISOString() };
      writeAtomic(collectionFile(env), `${JSON.stringify(data, null, 2)}\n`);
      return { ok: true, name, method: request.method, url: request.url, risk: savedRisk(request) };
    }),
  collections: (_input, env) =>
    guarded(async () => {
      const data = readCollection(env);
      const list = Object.entries(data.requests).map(([name, r]) => ({
        name,
        method: r.method,
        url: r.url,
        risk: savedRisk(r),
        secretHeader: r.secretHeader ? r.secretHeader.name : null,
        savedAt: r.savedAt || null,
      }));
      return { ok: true, count: list.length, requests: list };
    }),
  run_saved: (input, env, ctx) =>
    guarded(async () => {
      const data = readCollection(env);
      const key = String(input.name || "");
      const saved = Object.prototype.hasOwnProperty.call(data.requests, key)
        ? data.requests[key]
        : null;
      if (!saved) throw new Refusal(`No saved request "${key}".`);
      const request = cleanSaved(saved);
      const risk = savedRisk(request);
      // The saved request runs as the action its method belongs to, through FRIDAY's gate again, so a saved
      // POST (or any request with a secret) asks exactly as a new one would.
      const target = risk === "write" ? "request" : request.method === "HEAD" ? "head" : "get";
      const args = { url: request.url };
      if (target !== "head") {
        if (request.query) args.query = request.query;
        if (Object.keys(request.headers || {}).length) args.headers = request.headers;
      }
      if (target === "request") {
        args.method = request.method;
        if (request.json !== undefined) args.json = request.json;
        if (request.body !== undefined) args.body = request.body;
        if (request.secretHeader) args.secretHeader = request.secretHeader;
      }
      const invoke = env.services && env.services.invoke;
      const toolkitId = ctx && ctx.toolkitId;
      if (env.probe) return { ok: true, probe: true, would: target, name: key, risk };
      if (typeof invoke === "function" && toolkitId) {
        const answer = (await invoke(`${toolkitId}#${target}`, args)) || {};
        const value = answer.value && typeof answer.value === "object" ? answer.value : {};
        return {
          ...value,
          ok: answer.ok === true,
          ...(answer.ok
            ? {}
            : { error: String(answer.error || value.error || "The saved request did not run.") }),
          name: key,
          ranAs: target,
          risk,
        };
      }
      if (risk !== "safe")
        throw new Refusal(
          "A saved request that sends data or a secret runs only inside FRIDAY, where it asks first.",
        );
      const result = await ACTIONS[target](args, env, ctx);
      return { ...result, name: key, ranAs: target, risk };
    }),
  curl_import: async (input) => {
    try {
      const { request, warnings } = parseCurl(input.curl);
      return { ok: true, request, warnings, risk: savedRisk(request), ran: false };
    } catch (error) {
      return { ok: false, error: String(error.message || error) };
    }
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params, createEnv(params, ctx || {}), ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), savedRisk, SECRET_IDS };
