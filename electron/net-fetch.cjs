/**
 * FRIDAY · outbound HTTP from the main process
 *
 * Node's built-in `fetch` (undici) ignores everything Windows knows about the
 * network: the system proxy, PAC scripts, corporate root certificates and
 * enterprise TLS inspection. On such a machine every provider call fails with
 * a bare "fetch failed" even though the same URL opens fine in a browser —
 * which is exactly what "network error while connecting a cloud model" is.
 *
 * Electron's `net.fetch` speaks through Chromium's network stack, so it picks
 * all of that up. This module is the ONE place that decides which stack to
 * use: Chromium when Electron is ready, Node's fetch otherwise (tests, CLI
 * scripts, or if Chromium refuses the request).
 */
let electron = null;
// Only the real Electron main process loads "electron": in plain Node the package index downloads its binary on
// require when it is missing and prints to stdout, which would break every `--json` command line.
if (process.versions && process.versions.electron) {
  try {
    electron = require("electron");
  } catch {
    electron = null;
  }
}

/**
 * The fetches as they were when this module loaded; anything else was put there
 * on purpose (a test double, a proxy shim) and is honoured.
 */
const LOAD_TIME_FETCH = globalThis.fetch;
// undici is large (its first read costs seconds on a cold disk with a virus scanner) and nothing needs it before the
// first network call, which is long after the first window. The original `fetch` is therefore recorded the first time
// undici is read, here or in `fetchCompat`, whichever comes first.
let LOAD_TIME_UNDICI_FETCH;
// undici is a package of node_modules. A script that runs BEFORE `npm ci` (the newest-version check of setup step 1)
// finds none, so it is read through one guarded loader: a missing package is "not here", never a crash, and the
// requests then go through `fallbackFetch` below (node:https, the same proxy, trust, redirect and time rules).
let undiciModule;
function loadUndici() {
  if (undiciModule === undefined) {
    try {
      undiciModule = require("undici");
    } catch {
      undiciModule = null;
    }
  }
  return undiciModule;
}
// Outside Electron (the test runner, the build scripts) the cost does not matter and a test double may replace
// `undici.fetch` before the first request, so the original is recorded now, as before.
if (!(process.versions && process.versions.electron)) {
  LOAD_TIME_UNDICI_FETCH = loadUndici()?.fetch ?? null;
}
function loadTimeUndiciFetch() {
  if (LOAD_TIME_UNDICI_FETCH === undefined) LOAD_TIME_UNDICI_FETCH = loadUndici()?.fetch ?? null;
  return LOAD_TIME_UNDICI_FETCH;
}

let dispatcher = null;
let dispatcherSignature = "";
let egressPolicy = null;

function setEgressPolicy(fn) {
  egressPolicy = typeof fn === "function" ? fn : null;
  return egressPolicy;
}

function hostOf(url) {
  try {
    return new URL(String(url)).hostname;
  } catch {
    return "";
  }
}

function isLoopback(host) {
  const name = String(host || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return name === "localhost" || name === "127.0.0.1" || name === "::1";
}

function egressDecision(url) {
  if (!egressPolicy) return { allow: true };
  let policy = {};
  try {
    policy = egressPolicy() || {};
  } catch {
    policy = {};
  }
  if (policy.localOnly && !isLoopback(hostOf(url))) {
    return { allow: false, code: "LOCAL_ONLY" };
  }
  return { allow: true };
}

const PROXY_ENV = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];

// The Windows proxy settings, read once per process when no proxy variable is set (see readSystemProxy).
let systemProxy = null;
let systemProxyRead = null;

/** The proxy variables as a string, so a changed environment builds a new dispatcher. */
function proxySignature(env = process.env) {
  const own = PROXY_ENV.map((name) => String(env[name] || "").trim()).join("|");
  return systemProxy && !envProxySet(env) ? `system:${systemProxy.url}` : own;
}

const envProxySet = (env = process.env) => PROXY_ENV.some((name) => String(env[name] || "").trim());

/** NO_PROXY as set (or the Windows override list), plus the loopback: the local engines never go through a proxy. */
function noProxyList(env = process.env) {
  const own = String(env.NO_PROXY || env.no_proxy || "").trim();
  return [own || systemProxy?.noProxy || "", "localhost", "127.0.0.1", "[::1]"]
    .filter(Boolean)
    .join(",");
}

/** The registry ProxyServer value ('host:port' or 'http=h:80;https=h:443;ftp=...') as one HTTP proxy URL, or "". */
function windowsProxyUrl(server) {
  const text = String(server || "").trim();
  if (!text) return "";
  let pick = "";
  if (text.includes("=")) {
    const bySchemeMap = {};
    for (const part of text.split(";")) {
      const [scheme, value] = part.split(/=(.*)/s).map((x) => x.trim());
      if (scheme && value) bySchemeMap[scheme.toLowerCase()] = value;
    }
    pick = bySchemeMap.https || bySchemeMap.http || "";
  } else pick = text.split(/[;\s]+/).find(Boolean) || "";
  if (!pick || /^socks/i.test(pick)) return "";
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(pick) ? pick : `http://${pick}`;
}

/** The list of hosts that skip the proxy, as undici reads it: `;` becomes `,` and `<local>` is dropped (loopback is added). */
const bypassList = (text) =>
  String(text || "")
    .split(/[;,\s]+/)
    .filter((entry) => entry && entry.toLowerCase() !== "<local>")
    .join(",");

/**
 * The proxy Windows itself would use, for Node's stack, which follows no system setting: the per-user Internet Options
 * (`reg query`, what Chromium reads) first, then the machine WinHTTP proxy (`netsh winhttp show proxy`). Resolves
 * `{ url, noProxy }`, or null when there is none, when a proxy variable is set (it wins), off Windows, with
 * FRIDAY_NO_SYSTEM_PROXY=1, on a SOCKS proxy, on a command that fails or takes longer than `timeoutMs` (3 s), and for a
 * PAC script (its rules are not evaluated). Dependency-free; `deps` injects platform, env, exec and the time limit.
 */
async function readSystemProxy(deps = {}) {
  const env = deps.env || process.env;
  if ((deps.platform || process.platform) !== "win32") return null;
  if (String(env.FRIDAY_NO_SYSTEM_PROXY || "") === "1") return null;
  if (envProxySet(env)) return null;
  const limit = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : 3000;
  const exec =
    deps.exec ||
    ((command, args) =>
      new Promise((resolve, reject) =>
        require("node:child_process").execFile(
          command,
          args,
          { timeout: limit, windowsHide: true, encoding: "utf8" },
          (err, out) => (err ? reject(err) : resolve(String(out))),
        ),
      ));
  const ask = (command, args) => {
    let timer = null;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${command} timed out`)), limit);
      if (typeof timer.unref === "function") timer.unref();
    });
    return Promise.race([Promise.resolve().then(() => exec(command, args)), late])
      .catch(() => "")
      .finally(() => clearTimeout(timer));
  };
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
  const values = {};
  for (const line of (await ask("reg", ["query", key])).split(/\r?\n/)) {
    const hit = /^\s*(\w+)\s+REG_\w+\s+(.*?)\s*$/.exec(line);
    if (hit) values[hit[1]] = hit[2];
  }
  const enabled = /^(?:0x0*1|1)$/i.test(values.ProxyEnable || "");
  const own = enabled ? windowsProxyUrl(values.ProxyServer) : "";
  if (own) return { url: own, noProxy: bypassList(values.ProxyOverride) };
  // The machine proxy: the label is localized, so the line is found by its value (host:port), not by its name.
  const lines = (await ask("netsh", ["winhttp", "show", "proxy"])).split(/\r?\n/);
  const at = lines.findIndex((line) =>
    /:\s*(?:\w+=)?[\w.-]+:\d{1,5}\s*(?:;|$)/.test(line.replace(/^[^:]*:/, ":")),
  );
  if (at < 0) return null;
  const valueOf = (line) =>
    String(line || "")
      .replace(/^[^:]*:/, "")
      .trim();
  const url = windowsProxyUrl(valueOf(lines[at]));
  return url ? { url, noProxy: bypassList(valueOf(lines[at + 1])) } : null;
}

/** Read the Windows proxy once (never throws, never blocks the event loop) so the next dispatcher can use it. */
function primeSystemProxy(deps = {}) {
  if (!systemProxyRead || deps.force) {
    systemProxyRead = readSystemProxy(deps)
      .then((found) => {
        systemProxy = found;
        return found;
      })
      .catch(() => null);
  }
  return systemProxyRead;
}

/** Forget the Windows proxy (a test, or a setting that changed). */
function resetSystemProxy() {
  systemProxy = null;
  systemProxyRead = null;
}

/**
 * The roots Node's own stack trusts: its bundled list (plus NODE_EXTRA_CA_CERTS) and the operating system's store,
 * so a root CA that Windows trusts (a corporate proxy, an antivirus that inspects TLS) works for downloads as it does
 * in Chromium. Empty when the runtime cannot read the store or the store adds nothing: Node's default stays.
 */
function trustOptions(tlsImpl = require("node:tls")) {
  if (typeof tlsImpl?.getCACertificates !== "function") return {};
  try {
    const own = tlsImpl.getCACertificates("default") || [];
    const system = tlsImpl.getCACertificates("system") || [];
    const ca = [...new Set([...own, ...system])];
    return ca.length > own.length ? { ca } : {};
  } catch {
    return {};
  }
}

/**
 * Node's own stack follows no system proxy. When a proxy variable is set (setup exports one from the Windows
 * Internet Options) the dispatcher is undici's EnvHttpProxyAgent, which also honours NO_PROXY; otherwise the plain
 * Agent it always was.
 */
function nodeDispatcher() {
  const undici = loadUndici();
  if (!undici) return null;
  const signature = proxySignature();
  if (!dispatcher || dispatcherSignature !== signature) {
    const { Agent, EnvHttpProxyAgent } = undici;
    const proxied = signature.replace(/\|/g, "") !== "" && typeof EnvHttpProxyAgent === "function";
    const trust = trustOptions();
    // Connect budget: 30 s for DNS + TCP + TLS (undici's 10 s reads a slow first handshake as a failure), and 500 ms per
    // address before the next one is tried (the 250 ms default drops a slow IPv6 or IPv4 answer a good line would give).
    const connect = {
      timeout: 30_000,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 500,
      ...trust,
    };
    const tls = { connect, ...(trust.ca ? { requestTls: trust, proxyTls: trust } : {}) };
    dispatcher = proxied
      ? new EnvHttpProxyAgent({
          keepAliveTimeout: 30_000,
          noProxy: noProxyList(),
          ...(signature.startsWith("system:")
            ? { httpProxy: systemProxy.url, httpsProxy: systemProxy.url }
            : {}),
          ...tls,
        })
      : new Agent({
          keepAliveTimeout: 30_000,
          connections: 16,
          connect,
        });
    dispatcherSignature = signature;
  }
  return dispatcher;
}

const chromiumReady = () => {
  try {
    return Boolean(electron?.net?.fetch && electron.app?.isReady?.());
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Proxy for the Node path, decided by Chromium. Redirects that are read by hand
// (every GitHub download) cannot use Chromium's fetch, so without this a PC that
// reaches the internet through a PAC script would have no proxy at all on that
// path. session.resolveProxy answers exactly what the browser would use, PAC
// rules and WPAD included; the answer is cached per host for a few minutes.

const PROXY_CACHE_MS = 5 * 60_000;
const proxyAnswers = new Map();
const proxyAgents = new Map();
let directAgent = null;

/** "PROXY a:80; HTTPS b:443; DIRECT" as an ordered list; SOCKS entries are kept so the caller can skip them. */
function parseProxyList(text) {
  const out = [];
  for (const part of String(text || "").split(";")) {
    const hit = /^\s*(DIRECT|PROXY|HTTPS|HTTP|SOCKS5?|SOCKS4)\s*(\S*)\s*$/i.exec(part);
    if (!hit) continue;
    const kind = hit[1].toUpperCase();
    if (kind === "DIRECT") out.push({ type: "direct" });
    else if (hit[2]) {
      const scheme = kind === "HTTPS" ? "https" : kind.startsWith("SOCKS") ? "socks" : "http";
      out.push({ type: scheme === "socks" ? "socks" : "proxy", url: `${scheme}://${hit[2]}` });
    }
  }
  return out;
}

/**
 * What Chromium would do for `url`: { via: "proxy", url }, { via: "direct" }, or { via: "unknown" } when Chromium is not
 * available, a proxy variable is set (it wins), the host is loopback or the answer cannot be read.
 * `deps` injects resolve, now and env for tests.
 */
async function electronProxyFor(url, deps = {}) {
  const env = deps.env || process.env;
  const resolve =
    deps.resolve ||
    (chromiumReady() && electron.session?.defaultSession?.resolveProxy
      ? (target) => electron.session.defaultSession.resolveProxy(target)
      : null);
  if (!resolve || envProxySet(env)) return { via: "unknown" };
  const host = hostOf(url);
  if (!host || isLoopback(host.replace(/:\d+$/, ""))) return { via: "unknown" };
  const now = (deps.now || Date.now)();
  const cached = proxyAnswers.get(host);
  if (cached && now - cached.at < PROXY_CACHE_MS) return cached.answer;
  let answer = { via: "unknown" };
  try {
    const list = parseProxyList(await resolve(String(url)));
    const first = list.find((entry) => entry.type !== "socks");
    if (first?.type === "proxy") answer = { via: "proxy", url: first.url };
    else if (first?.type === "direct") answer = { via: "direct" };
  } catch {
    answer = { via: "unknown" };
  }
  proxyAnswers.set(host, { at: now, answer });
  if (proxyAnswers.size > 64) proxyAnswers.delete(proxyAnswers.keys().next().value);
  return answer;
}

function resetElectronProxy() {
  proxyAnswers.clear();
  proxyAgents.clear();
  directAgent = null;
}

/** An undici dispatcher for the proxy Chromium chose (cached per proxy), or the plain direct one. */
function dispatcherFor(answer) {
  const undici = loadUndici();
  if (!undici) return null;
  const { Agent, ProxyAgent } = undici;
  const trust = trustOptions();
  if (answer?.via === "proxy" && typeof ProxyAgent === "function") {
    if (!proxyAgents.has(answer.url)) {
      proxyAgents.set(
        answer.url,
        new ProxyAgent({
          uri: answer.url,
          keepAliveTimeout: 30_000,
          connect: { timeout: 30_000, ...trust },
          ...(trust.ca ? { requestTls: trust, proxyTls: trust } : {}),
        }),
      );
    }
    return proxyAgents.get(answer.url);
  }
  if (answer?.via === "direct") {
    if (!directAgent) {
      directAgent = new Agent({
        keepAliveTimeout: 30_000,
        connections: 16,
        connect: {
          timeout: 30_000,
          autoSelectFamily: true,
          autoSelectFamilyAttemptTimeout: 500,
          ...trust,
        },
      });
    }
    return directAgent;
  }
  return null;
}

/**
 * fetch() with Chromium's network stack when it is available.
 * The signature is the standard one, so callers need no special handling.
 */
async function fetchCompat(url, init = {}) {
  const decision = egressDecision(url);
  if (!decision.allow) {
    const error = new Error("privacy mode keeps this request on the device");
    error.code = decision.code || "LOCAL_ONLY";
    throw error;
  }
  let chromiumError = null;
  // Chromium cancels a manual-redirect request on any 3xx, so a caller that reads redirects itself goes straight to Node.
  if (chromiumReady() && init?.redirect !== "manual") {
    try {
      return await electron.net.fetch(String(url), init);
    } catch (error) {
      // An aborted request is the caller's own timeout — never retry it.
      if (init?.signal?.aborted || error?.name === "AbortError") throw error;
      // Anything else (an unsupported option, a Chromium-side refusal) falls
      // back to Node's stack rather than reporting the provider as offline.
      chromiumError = error;
    }
  }
  // Node's own stack (undici). A replaced undici fetch wins, then a replaced
  // global fetch; otherwise the real undici one.
  // Windows' own proxy settings, read once and never in the way of a request that has none to read.
  await primeSystemProxy();
  const original = loadTimeUndiciFetch();
  const undici = loadUndici();
  const globalReplaced =
    typeof globalThis.fetch === "function" && globalThis.fetch !== LOAD_TIME_FETCH;
  // No undici (before `npm ci`): a replaced global fetch still wins, otherwise node:https answers.
  if (!undici && !globalReplaced) {
    try {
      return await fallbackFetch(String(url), init);
    } catch (error) {
      throw combinedNetworkError(chromiumError, error);
    }
  }
  const undiciFetch = !undici
    ? globalThis.fetch
    : undici.fetch !== original
      ? undici.fetch
      : globalReplaced
        ? globalThis.fetch
        : undici.fetch;
  try {
    // Manual-redirect requests (the GitHub downloads) land here even inside Electron: ask Chromium which proxy its
    // own rules (PAC, WPAD, system settings) would pick, so a corporate PC works on this path too.
    const chosen = init.dispatcher ? null : dispatcherFor(await electronProxyFor(String(url)));
    return await undiciFetch(String(url), {
      ...init,
      ...((init.dispatcher || chosen || nodeDispatcher()) && {
        dispatcher: init.dispatcher || chosen || nodeDispatcher(),
      }),
    });
  } catch (error) {
    throw combinedNetworkError(chromiumError, error);
  }
}

// ---------------------------------------------------------------------------
// fetch without undici. Before `npm ci` there is no node_modules, so the newest-version check of setup step 1 (and
// every other pre-install read) cannot load undici. This is the same request over node:http(s), which ships with Node:
// the proxy (a proxy variable, else the Windows one), NO_PROXY, the operating system's trusted roots, a 30 s connect
// and idle limit, the caller's AbortSignal, `redirect: "manual" | "follow" | "error"` and gzip/deflate/br bodies.
// It answers with a standard Response (streamed), so callers do not know which stack served them.

const FALLBACK_IDLE_MS = 30_000;
const FALLBACK_MAX_REDIRECTS = 20;

/** The proxy URL for this target ("" for none): proxy variables first, else the Windows proxy; NO_PROXY and loopback skip it. */
function fallbackProxyFor(target, env = process.env) {
  const secure = target.protocol === "https:";
  const pick = (...names) =>
    names.map((name) => String(env[name] || "").trim()).find(Boolean) || "";
  let proxy = secure
    ? pick("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy")
    : pick("HTTP_PROXY", "http_proxy");
  if (!proxy && !envProxySet(env) && systemProxy) proxy = systemProxy.url;
  if (!proxy) return "";
  const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  for (const raw of noProxyList(env).split(",")) {
    const entry = raw
      .trim()
      .toLowerCase()
      .replace(/:\d+$/, "")
      .replace(/^\*?\./, "");
    if (!entry) continue;
    if (entry === "*" || host === entry || host.endsWith(`.${entry}`)) return "";
  }
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(proxy) ? proxy : `http://${proxy}`;
}

/** One request, one response (no redirect handling): resolves { status, statusText, headers, stream }. */
function fallbackRequest(target, method, headers, body, init) {
  const http = require("node:http");
  const https = require("node:https");
  const tls = require("node:tls");
  const zlib = require("node:zlib");
  const trust = trustOptions();
  const secure = target.protocol === "https:";
  const proxyText = fallbackProxyFor(target);
  return new Promise((resolve, reject) => {
    let request = null;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const signal = init.signal;
    const onAbort = () => {
      const reason =
        signal.reason instanceof Error ? signal.reason : new Error("This operation was aborted");
      if (!(signal.reason instanceof Error)) reason.name = "AbortError";
      request?.destroy(reason);
      fail(reason);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const idle = () => {
      const error = new Error(`no answer for ${FALLBACK_IDLE_MS / 1000}s`);
      error.code = "ETIMEDOUT";
      request?.destroy(error);
      fail(error);
    };
    const answer = (res) => {
      if (settled) return res.destroy();
      settled = true;
      let stream = res;
      const encoding = String(res.headers["content-encoding"] || "").toLowerCase();
      const outHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        if (encoding && /^content-(encoding|length)$/i.test(key)) continue;
        for (const one of Array.isArray(value) ? value : [value]) outHeaders.append(key, one);
      }
      if (encoding === "gzip" || encoding === "x-gzip") stream = res.pipe(zlib.createGunzip());
      else if (encoding === "deflate") stream = res.pipe(zlib.createInflate());
      else if (encoding === "br") stream = res.pipe(zlib.createBrotliDecompress());
      res.on("error", (error) => stream.destroy(error));
      resolve({
        status: res.statusCode,
        statusText: res.statusMessage || "",
        headers: outHeaders,
        stream,
        request,
      });
    };
    const send = (agentOptions) => {
      const mod = agentOptions.secure ? https : http;
      request = mod.request(agentOptions.options, answer);
      request.setTimeout(FALLBACK_IDLE_MS, idle);
      request.on("error", fail);
      if (body != null) request.write(body);
      request.end();
    };
    const base = { method, headers, ...(secure ? trust : {}) };
    try {
      if (!proxyText) {
        send({
          secure,
          options: {
            ...base,
            protocol: target.protocol,
            hostname: target.hostname.replace(/^\[|\]$/g, ""),
            port: target.port || undefined,
            path: `${target.pathname}${target.search}`,
          },
        });
        return;
      }
      const proxy = new URL(proxyText);
      const proxyAuth =
        proxy.username || proxy.password
          ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`
          : "";
      const proxyMod = proxy.protocol === "https:" ? https : http;
      const proxyPort = proxy.port || (proxy.protocol === "https:" ? 443 : 80);
      if (!secure) {
        send({
          secure: proxy.protocol === "https:",
          options: {
            method,
            headers: { ...headers, ...(proxyAuth ? { "proxy-authorization": proxyAuth } : {}) },
            protocol: proxy.protocol,
            hostname: proxy.hostname.replace(/^\[|\]$/g, ""),
            port: proxyPort,
            path: target.href,
          },
        });
        return;
      }
      // https through a proxy: CONNECT, then TLS to the real host over that tunnel.
      const authority = `${target.hostname}:${target.port || 443}`;
      const connect = proxyMod.request({
        method: "CONNECT",
        protocol: proxy.protocol,
        hostname: proxy.hostname.replace(/^\[|\]$/g, ""),
        port: proxyPort,
        path: authority,
        headers: { host: authority, ...(proxyAuth ? { "proxy-authorization": proxyAuth } : {}) },
      });
      connect.setTimeout(FALLBACK_IDLE_MS, () => {
        const error = new Error(`the proxy did not answer in ${FALLBACK_IDLE_MS / 1000}s`);
        error.code = "ETIMEDOUT";
        connect.destroy(error);
      });
      connect.on("error", fail);
      connect.on("connect", (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          fail(new Error(`the proxy refused the tunnel (${res.statusCode})`));
          return;
        }
        const secureSocket = tls.connect({ socket, servername: target.hostname, ...trust });
        secureSocket.on("error", fail);
        send({
          secure: true,
          options: {
            ...base,
            hostname: target.hostname,
            path: `${target.pathname}${target.search}`,
            agent: false,
            createConnection: () => secureSocket,
          },
        });
      });
      connect.end();
    } catch (error) {
      fail(error);
    }
  });
}

/** `fetch(url, init)` over node:http(s) alone. Body: string, Buffer, Uint8Array or URLSearchParams. */
async function fallbackFetch(url, init = {}) {
  const { Readable } = require("node:stream");
  let target = new URL(url);
  if (!/^https?:$/.test(target.protocol))
    throw new TypeError(`unsupported protocol ${target.protocol}`);
  let method = String(init.method || "GET").toUpperCase();
  const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
  if (!headers["accept-encoding"]) headers["accept-encoding"] = "gzip, deflate, br";
  let body = init.body ?? null;
  if (body instanceof URLSearchParams) {
    body = body.toString();
    if (!headers["content-type"])
      headers["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
  }
  if (body != null && typeof body !== "string" && !(body instanceof Uint8Array))
    throw new TypeError("this request body type needs undici (run npm ci first)");
  if (body != null && !headers["content-length"])
    headers["content-length"] = String(Buffer.byteLength(body));
  const redirect = init.redirect || "follow";
  for (let hops = 0; ; hops += 1) {
    const got = await fallbackRequest(target, method, headers, body, init);
    const location = got.headers.get("location");
    const isRedirect = [301, 302, 303, 307, 308].includes(got.status) && location;
    if (isRedirect && redirect !== "manual") {
      got.stream.destroy();
      if (redirect === "error") throw new TypeError(`unexpected redirect from ${target.href}`);
      if (hops >= FALLBACK_MAX_REDIRECTS) throw new TypeError("too many redirects");
      const next = new URL(location, target);
      if (next.origin !== target.origin) {
        delete headers.authorization;
        delete headers.cookie;
        delete headers.host;
      }
      if (got.status === 303 || ((got.status === 301 || got.status === 302) && method === "POST")) {
        if (method !== "HEAD") method = "GET";
        body = null;
        delete headers["content-length"];
        delete headers["content-type"];
      }
      target = next;
      continue;
    }
    const empty = method === "HEAD" || [101, 204, 205, 304].includes(got.status);
    if (empty) got.stream.destroy();
    const response = new Response(empty ? null : Readable.toWeb(got.stream), {
      status: got.status,
      statusText: got.statusText,
      headers: got.headers,
    });
    Object.defineProperty(response, "url", { value: target.href });
    return response;
  }
}

/**
 * Node's own message is a bare "fetch failed". When Chromium also refused the
 * request, its reason (net::ERR_PROXY_CONNECTION_FAILED, a certificate error)
 * is the one the owner can act on, so it leads.
 */
function combinedNetworkError(chromiumError, nodeError) {
  if (!chromiumError) return nodeError;
  const nodeCause = nodeError?.cause?.code || nodeError?.cause?.message || nodeError?.message;
  const error = new Error(
    `${chromiumError.message || String(chromiumError)} (Node fallback: ${nodeCause || "fetch failed"})`,
  );
  error.cause = nodeError;
  error.code = chromiumError.code || nodeError?.code;
  return error;
}

/**
 * A request that cannot hang forever. Returns a fetch `init` that aborts after `ms` (with an ETIMEDOUT error that says
 * so) and a `clear` that stops that timer once the answer is in. A caller's own signal still wins: if it aborts first,
 * that is what the caller sees, and it stays joined to the request after `clear`, so a pause or cancel during the
 * body ends the body read and closes the socket instead of waiting for the caller's stall timer.
 */
function boundedInit(init = {}, ms = 20_000) {
  const timeout = new AbortController();
  const timer = setTimeout(() => {
    const error = new Error(`request timed out after ${Math.round(ms / 1000)}s`);
    error.code = "ETIMEDOUT";
    timeout.abort(error);
  }, ms);
  if (typeof timer.unref === "function") timer.unref();
  const outer = init && init.signal;
  let signal = timeout.signal;
  if (outer && typeof AbortSignal.any === "function") {
    // The joined signal holds its sources weakly: nothing is left on a long-lived caller signal per request.
    signal = AbortSignal.any([outer, timeout.signal]);
  } else if (outer) {
    const forward = () => timeout.abort(outer.reason);
    if (outer.aborted) forward();
    else outer.addEventListener("abort", forward, { once: true });
  }
  return {
    init: { ...init, signal },
    clear: () => clearTimeout(timer),
  };
}

module.exports = {
  boundedInit,
  parseProxyList,
  electronProxyFor,
  resetElectronProxy,
  dispatcherFor,
  readSystemProxy,
  windowsProxyUrl,
  bypassList,
  primeSystemProxy,
  resetSystemProxy,
  fetchCompat,
  fallbackFetch,
  fallbackProxyFor,
  loadUndici,
  combinedNetworkError,
  chromiumReady,
  nodeDispatcher,
  trustOptions,
  setEgressPolicy,
  egressDecision,
};
