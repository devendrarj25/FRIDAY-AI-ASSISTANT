// FRIDAY · tools/knowledge/knowledge · lib/net
//
// The thin bridge the knowledge, productivity, time and math toolkits share to the one toolkit runtime
// (electron/toolkit-runtime.cjs): GET with its address guard (no loopback, LAN or FRIDAY port), time limit, size cap,
// identifying User-Agent and workspace cache (stale answers marked "cached"), the fixed-Python-script runner, and the
// folder rules for paths. It adds only what these toolkits read the same way: JSON parsing, a plain message for a
// rate limit, and one log line per host when a server announces a Deprecation header. Tests pass `runtime`.
const fs = require("node:fs");
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const DEFAULT_TIMEOUT = 15000;
const DEPRECATED_HOSTS = new Set();

const isJson = (text) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/**
 * A module of the desktop's main process. In the checkout it sits in electron/ beside tools/; in the installed app
 * tools/ is an extra resource and electron/ is inside app.asar, so both places are tried. Throws when neither has it.
 */
function electronModule(name) {
  const places = [path.join(ELECTRON, name)];
  if (process.resourcesPath)
    places.push(path.join(process.resourcesPath, "app.asar", "electron", name));
  let last = null;
  for (const file of places) {
    try {
      return require(file);
    } catch (error) {
      last = error;
    }
  }
  throw last || new Error(`${name} is not available.`);
}

const loadRuntime = () => electronModule("toolkit-runtime.cjs");

/**
 * The dependencies a toolkit's actions get: what the desktop passes as `ctx.services` (settings, secrets,
 * kernelMethod, notify, jobs, folders …), the workspace root of this call, the runtime context for the folder rules,
 * and anything a test injects as `ctx.deps` (which wins).
 */
function depsFromCtx(input = {}, ctx = {}, extra = {}) {
  const services = (ctx && ctx.services) || {};
  const root = input.root || (ctx && ctx.root) || services.root || null;
  const folders = services.folders || (ctx && ctx.folders) || undefined;
  return {
    ...services,
    root,
    // The desktop hands every shipped toolkit its runtime (tools.cjs invoke); a test may pass its own in ctx.deps.
    ...(ctx && ctx.runtime ? { runtime: ctx.runtime } : {}),
    toolCtx: { root, folders, toolkitId: ctx && ctx.toolkitId },
    ...extra,
    ...((ctx && ctx.deps) || {}),
  };
}

/** One toolkit's view of the runtime. `deps`: runtime, root, toolCtx, toolkit (cache folder), log. */
function createNet(deps = {}) {
  const rt = deps.runtime || loadRuntime();
  const toolkit = String(deps.toolkit || "toolkit");
  const toolCtx = deps.toolCtx || { root: deps.root || null };
  const log =
    typeof deps.log === "function" ? deps.log : (line) => console.warn(`[toolkits] ${line}`);

  function noteDeprecation(url, headers) {
    const value = headers && headers.deprecation;
    if (!value) return;
    const host = new URL(url).host;
    if (DEPRECATED_HOSTS.has(host)) return;
    DEPRECATED_HOSTS.add(host);
    try {
      log(`${host} announces a Deprecation (${value}) for ${new URL(url).pathname}`);
    } catch {
      /* logging never breaks a call */
    }
  }

  function reasonOf(text) {
    try {
      const parsed = JSON.parse(String(text || ""));
      const reason =
        parsed &&
        (parsed.reason || parsed.message || (typeof parsed.error === "string" ? parsed.error : ""));
      return reason ? String(reason).slice(0, 160) : "";
    } catch {
      return "";
    }
  }

  /**
   * GET a URL. `ttlMs` > 0 caches the body in the workspace (a stale copy answers `cached:true, stale:true` when the
   * network fails). `json:true` parses it. Answers `{ ok, body, cached, stale?, status }` or `{ ok:false, error, … }`.
   */
  async function get(url, options = {}) {
    const ttl = Number(options.ttlMs) || 0;
    const res = await rt.fetchText(url, {
      ttlMs: ttl,
      cacheKey: ttl > 0 ? options.cacheKey || url : undefined,
      cacheRoot: deps.root || undefined,
      toolkit,
      ctx: toolCtx,
      headers: { accept: options.json ? "application/json" : "*/*", ...(options.headers || {}) },
      timeoutMs: options.timeoutMs || DEFAULT_TIMEOUT,
      maxBytes: options.maxBytes,
      ...(options.json ? { keep: isJson } : {}),
    });
    if (res && res.headers) noteDeprecation(url, res.headers);
    if (!res || (!res.ok && !res.cached)) {
      const reason = reasonOf(res && res.text);
      if (res && res.status === 429)
        return {
          ok: false,
          status: 429,
          rateLimited: true,
          error: `The service is limiting requests right now${reason ? ` (${reason})` : ""}. Try again later.`,
        };
      if (res && res.status)
        return {
          ok: false,
          status: res.status,
          error: `The service answered ${res.status}${reason ? `: ${reason}` : "."}`,
        };
      const { text: _text, ...rest } = res || {};
      return {
        ...rest,
        ok: false,
        offline: Boolean(res && (res.offline || res.timedOut)),
        error: (res && res.error) || "No answer.",
      };
    }
    let body = res.text;
    if (options.json) {
      try {
        body = JSON.parse(res.text);
      } catch {
        return {
          ok: false,
          status: res.status,
          error: "The service sent something that is not JSON.",
        };
      }
    }
    return {
      ok: true,
      status: res.status || 200,
      body,
      cached: Boolean(res.cached),
      ...(res.stale ? { stale: true } : {}),
      ...(res.truncated ? { truncated: true } : {}),
    };
  }

  /** `{ok:true, url}` when the address may be read (public internet only), else `{ok:false, error}`. */
  async function checkUrl(url) {
    let parsed;
    try {
      parsed = new URL(String(url || "").trim());
    } catch {
      return { ok: false, error: "That is not a web address." };
    }
    const refused = await rt.checkUrl(parsed.toString());
    return refused ? { ok: false, error: refused } : { ok: true, url: parsed.toString() };
  }

  /** A path to read or write under the folder rules; throws a plain-language error. */
  function resolve(target, { write = false } = {}) {
    const checked = write ? rt.resolveWrite(toolCtx, target) : rt.resolveRead(toolCtx, target);
    if (!checked || !checked.ok)
      throw new Error((checked && checked.error) || "That path cannot be used.");
    return checked.path;
  }

  /** Write a text file atomically; an existing file is refused unless `overwrite`. */
  function write(file, text, { overwrite = false } = {}) {
    if (!overwrite && fs.existsSync(file))
      throw new Error(
        `${path.basename(file)} already exists. Say overwrite to replace it, or pick another name.`,
      );
    rt.writeOutput(file, text);
    return file;
  }

  const runPython = (script, payload, options = {}) => rt.runPython(script, payload, options);

  return {
    get,
    getJson: (url, options = {}) => get(url, { ...options, json: true }),
    getText: (url, options = {}) => get(url, { ...options, json: false }),
    checkUrl,
    resolve,
    write,
    runPython,
  };
}

module.exports = { depsFromCtx, createNet, electronModule };
