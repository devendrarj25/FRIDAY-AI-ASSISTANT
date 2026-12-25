// FRIDAY · her own browser.
//
// Search, read and download from the web without leaving FRIDAY. Everything
// runs in the main process (no renderer CORS limits) and returns plain data
// the UI or a skill can use directly. Nothing here is simulated: when the
// network is unavailable the call fails honestly.
const fs = require("fs");
const path = require("path");
const paths = require("./friday-paths.cjs");
// One browser: FRIDAY's programmatic requests use the very same persistent
// Chromium session as the visible FRIDAY Browser tabs (cookies, logins, cache).
const live = require("./browser-live.cjs");
const ladder = require("./search-ladder.cjs");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";

function sessionUserAgent() {
  try {
    const ses = live.browserSession();
    const ua = typeof ses?.getUserAgent === "function" ? String(ses.getUserAgent() || "") : "";
    if (ua) return ua.replace(/\sElectron\/[^\s]+/i, "").trim() || UA;
  } catch {
    /* not in Electron */
  }
  return UA;
}

/**
 * Wait until the page stops loading. A timeout and a failed load are
 * different results. Error -3 is ERR_ABORTED, which Chromium emits while a
 * redirect or a stop is still in progress, so that code does not finish the wait.
 * `schedule` is injectable so a test does not wait on a real timer.
 */
function waitForLoad(contents, ms = 8000, schedule = setTimeout) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (loaded, timedOut) => {
      if (done) return;
      done = true;
      try {
        contents.removeListener("did-stop-loading", onStop);
        contents.removeListener("did-fail-load", onFail);
      } catch {
        /* guest gone */
      }
      resolve({ loaded: Boolean(loaded), timedOut: Boolean(timedOut) });
    };
    const onStop = () => finish(true, false);
    const onFail = (_event, code) => {
      if (code === -3) return;
      finish(false, false);
    };
    if (!contents || typeof contents.once !== "function") {
      resolve({ loaded: false, timedOut: true });
      return;
    }
    contents.once("did-stop-loading", onStop);
    contents.on("did-fail-load", onFail);
    schedule(() => finish(false, true), ms);
  });
}

/** The address the owner asked for, and the address after redirects. */
function landedUrl(requested, responseUrl) {
  const asked = String(requested || "");
  const finalUrl = String(responseUrl || asked);
  return { url: asked, finalUrl, redirected: finalUrl !== asked };
}

const history = [];
const MAX_HISTORY = 200;

function speakableError(error, fallback, seen) {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (!error || typeof error !== "object") {
    const text = error == null ? "" : String(error);
    if (text && text !== "[object Object]") return text;
    return fallback || "network";
  }
  const trail = seen || new Set();
  if (trail.has(error)) return fallback || "network";
  trail.add(error);
  const message = error.message || error.error || error.detail;
  const head =
    typeof message === "string" && message.trim() && message !== "[object Object]"
      ? message.trim()
      : "";
  let out = head;
  if (!out) {
    const text = String(error);
    out = text && text !== "[object Object]" ? text : "";
  }
  if (error.cause && error.cause !== error) {
    const nested = speakableError(error.cause, "", trail);
    if (nested && nested !== out) out = out ? `${out}: ${nested}` : nested;
  }
  return out || fallback || "network";
}

function note(entry) {
  history.unshift({ ...entry, at: Date.now() });
  if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
  return entry;
}

function decode(text) {
  return String(text)
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x?([0-9a-fA-F]+);/g, (_m, code) =>
      String.fromCodePoint(parseInt(code, /^x/i.test(_m.slice(2, 3)) ? 16 : 10) || 32),
    );
}

function stripTags(html) {
  return decode(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<\/(p|div|section|article|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------------------------- public addresses only */
//
// A toolkit's address comes from a sentence, a search result or a model, so it may not lead to this PC or the home
// network. Such a caller passes `checkUrl` (electron/toolkit-runtime.cjs), and every address is checked before it is
// asked: each redirect of a request, and everything a hidden page loads. The owner's own Browser page passes none and
// opens what he types, a local address included.

const MAX_REDIRECTS = 10;

/** Why `checkUrl` refuses an address, or "". A name that is not found is left to the request (a proxy may know it). */
async function refusalOf(checkUrl, url) {
  if (typeof checkUrl !== "function") return "";
  const error = await checkUrl(url);
  return !error || /^Could not find /.test(error) ? "" : String(error);
}

const refusedError = (reason, url) => Object.assign(new Error(reason), { code: "REFUSED", url });
/** The part of a failed answer that says the address was refused, and which one. */
const refusedFacts = (error) =>
  error?.code === "REFUSED" ? { blocked: true, ...(error.url ? { url: error.url } : {}) } : {};

/**
 * One request of the shared session that does not follow a redirect: a Response with its own `url`, a 3xx with its
 * `location`. The session's fetch refuses `redirect: "manual"` ("Redirect was cancelled"), so Electron's request, which
 * names the next address and waits, is used there.
 */
function requestOnce(url, { headers, signal }) {
  let net = null;
  let ses = null;
  try {
    net = require("electron").net;
    ses = live.browserSession();
  } catch {
    /* not in Electron */
  }
  if (typeof net?.request !== "function" || !ses)
    return live.sessionFetch(url, { redirect: "manual", signal, headers });
  return new Promise((resolve, reject) => {
    const req = net.request({ url, session: ses, useSessionCookies: true, redirect: "manual" });
    for (const [name, value] of Object.entries(headers)) req.setHeader(name, value);
    const stop = () => {
      reject(new Error("No answer in time."));
      req.abort();
    };
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    req.on("error", reject);
    req.on("redirect", (status, _method, location) => {
      resolve(new Response(null, { status, headers: { location } }));
      req.abort();
    });
    req.on("response", (res) => {
      const kept = new Headers();
      for (const [name, value] of Object.entries(res.headers))
        for (const one of [value].flat()) kept.append(name, String(one));
      const bare = [204, 205, 304].includes(res.statusCode);
      const body = bare ? null : require("node:stream").Readable.toWeb(res);
      resolve(new Response(body, { status: res.statusCode, headers: kept }));
    });
    req.end();
  });
}

/** Follows redirects by hand: every address is checked before it is asked. */
async function requestChecked(url, checkUrl, init) {
  let current = String(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const refused = await refusalOf(checkUrl, current);
    if (refused) throw refusedError(refused, current);
    const response = await requestOnce(current, init);
    const next =
      response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (!next) {
      Object.defineProperty(response, "url", { value: current });
      return response;
    }
    await response.body?.cancel().catch(() => {});
    current = new URL(next, current).toString();
  }
  throw new Error("Too many redirects.");
}

async function request(url, { timeoutMs = 20000, headers = {}, checkUrl } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const init = {
    signal: controller.signal,
    headers: {
      "user-agent": sessionUserAgent(),
      accept: "text/html,application/json;q=0.9,*/*;q=0.8",
      ...headers,
    },
  };
  try {
    return checkUrl
      ? await requestChecked(url, checkUrl, init)
      : await live.sessionFetch(url, { redirect: "follow", ...init });
  } finally {
    clearTimeout(timer);
  }
}

/** The hidden windows that load public addresses only, by the id of their page. */
const guarded = new Map();

/** Answers one request of a session: a guarded page's own check decides, every other page goes on untouched. */
async function answerRequest(details, callback) {
  const guard = guarded.get(details.webContentsId);
  if (!guard) return callback({});
  let reason = "";
  try {
    const url = new URL(details.url);
    if (/^(?:https?|wss?):$/.test(url.protocol)) {
      const address = details.url.replace(/^ws/i, "http");
      const host = new URL(address).origin;
      if (!guard.hosts.has(host)) guard.hosts.set(host, refusalOf(guard.checkUrl, address));
      reason = await guard.hosts.get(host);
    } else if (url.protocol === "file:") reason = "A web page may not open a file of this PC.";
  } catch (error) {
    reason = speakableError(error, "That address could not be checked.");
  }
  if (reason && details.resourceType === "mainFrame")
    guard.refused = refusedError(reason, details.url);
  callback({ cancel: Boolean(reason) });
}

function releaseWindow(id) {
  const guard = guarded.get(id);
  guarded.delete(id);
  // The listener is there only while a guarded window is: the owner's tabs share this session.
  if (guard && ![...guarded.values()].some((other) => other.session === guard.session))
    guard.session.webRequest.onBeforeRequest(null);
}

/**
 * Holds a hidden window to what `checkUrl` allows: redirects, scripts, pictures and frames included, and no second window.
 * Without `checkUrl` the window is let go again. Answers the guard; `refused` is the error of a refused page.
 */
function guardWindow(win, checkUrl) {
  const contents = win.webContents;
  const id = contents.id;
  if (typeof checkUrl !== "function") {
    releaseWindow(id);
    return { refused: null };
  }
  const guard = { checkUrl, session: contents.session, hosts: new Map(), refused: null };
  if (!guarded.has(id)) {
    contents.once("destroyed", () => releaseWindow(id));
    contents.setWindowOpenHandler(() => ({ action: guarded.has(id) ? "deny" : "allow" }));
  }
  guarded.set(id, guard);
  guard.session.webRequest.onBeforeRequest(answerRequest);
  return guard;
}

/** Opens an address in a hidden window and waits for it; throws when it did not load or was refused. */
async function loadHidden(win, url, checkUrl) {
  const guard = guardWindow(win, checkUrl);
  try {
    await win.loadURL(String(url), { userAgent: sessionUserAgent() });
  } catch (error) {
    throw guard.refused || error;
  }
  const load = await waitForLoad(win.webContents, 8000);
  if (guard.refused) throw guard.refused;
  return load;
}

function parseDuckDuckGoHtml(html, limit = 8) {
  const results = [];
  const re =
    /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class="[^"]*result__a|<\/body>)/gi;
  let match;
  while ((match = re.exec(html)) && results.length < limit) {
    let href = decode(match[1]);
    const direct = /[?&]uddg=([^&]+)/.exec(href);
    if (direct) href = decodeURIComponent(direct[1]);
    if (!/^https?:/i.test(href)) continue;
    const snippetMatch = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(
      match[3] || "",
    );
    results.push({
      title: stripTags(match[2]).slice(0, 200),
      url: href,
      snippet: snippetMatch ? stripTags(snippetMatch[1]).slice(0, 400) : "",
    });
  }
  return results;
}

function parseBraveHtml(html, limit = 8) {
  return parseGenericResults(html, limit, ["search.brave.com", "cdn.search.brave.com"]);
}

function parseGenericResults(html, limit = 8, skipHosts = []) {
  const results = [];
  const seen = new Set();
  const skip = new Set([
    "duckduckgo.com",
    "html.duckduckgo.com",
    "google.com",
    "www.google.com",
    "bing.com",
    "www.bing.com",
    "search.brave.com",
    "startpage.com",
    "www.startpage.com",
    "ecosia.org",
    "www.ecosia.org",
    "search.yahoo.com",
    ...skipHosts,
  ]);
  const re = /<a[^>]+href="(https?:[^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = re.exec(html)) && results.length < limit) {
    let href = decode(match[1]).replace(/&amp;/g, "&");
    let host = "";
    try {
      host = new URL(href).hostname.toLowerCase();
    } catch {
      continue;
    }
    if ([...skip].some((name) => host === name || host.endsWith(`.${name}`))) continue;
    if (/\/url\?/.test(href) && /google\./.test(host)) continue;
    const title = stripTags(match[2]).slice(0, 200);
    if (title.length < 6) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    results.push({ title, url: href, snippet: "" });
  }
  return results;
}

function citeToUrl(cite) {
  const cleaned = stripTags(cite)
    .replace(/\s*[›»].*$/, "")
    .trim();
  if (!cleaned) return "";
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  if (/^[\w.-]+\.[a-z]{2,}([/:].*)?$/i.test(cleaned)) return `https://${cleaned}`;
  return "";
}

function parseBingHtml(html, limit = 8) {
  const results = [];
  const blocks = String(html)
    .split(/class="b_algo"/)
    .slice(1);
  for (const block of blocks) {
    if (results.length >= limit) break;
    const titleMatch = /<h2[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    const citeMatch = /<cite[^>]*>([\s\S]*?)<\/cite>/i.exec(block);
    const capMatch =
      /class="b_caption"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i.exec(block) ||
      /<p class="b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const url = citeToUrl(citeMatch ? citeMatch[1] : "");
    if (!url) continue;
    const title = titleMatch ? stripTags(titleMatch[1]).slice(0, 200) : url;
    results.push({
      title: title || url,
      url,
      snippet: capMatch ? stripTags(capMatch[1]).slice(0, 400) : "",
    });
  }
  return results;
}

function parseWikipediaOpenSearch(json, limit = 8) {
  if (!Array.isArray(json) || json.length < 4) return [];
  const titles = json[1] || [];
  const snippets = json[2] || [];
  const urls = json[3] || [];
  const results = [];
  for (let i = 0; i < titles.length && results.length < limit; i++) {
    const url = String(urls[i] || "");
    if (!/^https?:\/\//i.test(url)) continue;
    results.push({
      title: String(titles[i] || url).slice(0, 200),
      url,
      snippet: String(snippets[i] || "").slice(0, 400),
    });
  }
  return results;
}

function formatSearchError(detail, source) {
  const text = String(detail || "network");
  const labelled = source ? `${source}: ${text}` : text;
  return /search failed|network|fetch|ENOTFOUND|offline|abort/i.test(labelled)
    ? labelled
    : `search failed: ${labelled}`;
}

async function searchFrom(source, query, limit, fetchImpl) {
  try {
    const response = fetchImpl
      ? await fetchImpl(source.url(query, limit), {
          headers: { accept: source.accept },
        })
      : await request(source.url(query, limit), {
          timeoutMs: source.timeoutMs,
          headers: { accept: source.accept },
        });
    if (!response.ok) {
      return { ok: false, results: [], error: `search failed [${source.id} ${response.status}]` };
    }
    if (String(source.accept || "").includes("html")) {
      const html = typeof response.text === "function" ? await response.text() : "";
      if (ladder.looksLikeBotWall(html)) {
        return {
          ok: false,
          results: [],
          error: `search failed [${source.id} bot-wall]`,
          botWall: true,
        };
      }
      const results = await source.parse(
        { text: async () => html, json: async () => JSON.parse(html), ok: true },
        limit,
      );
      if (!results.length) {
        return { ok: false, results: [], error: `search failed [${source.id} empty]` };
      }
      return {
        ok: true,
        results: results.map((row) => ({ ...row, provenance: "web", instruction: false })),
      };
    }
    const results = await source.parse(response, limit);
    if (!results.length) {
      return { ok: false, results: [], error: `search failed [${source.id} empty]` };
    }
    return { ok: true, results };
  } catch (error) {
    return {
      ok: false,
      results: [],
      error: formatSearchError(speakableError(error, "network"), source.id),
    };
  }
}

const SEARCH_SOURCES = [
  {
    id: "duckduckgo",
    timeoutMs: 6000,
    accept: "text/html",
    url: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
    parse: async (response, limit) => parseDuckDuckGoHtml(await response.text(), limit),
  },
  {
    id: "bing",
    timeoutMs: 8000,
    accept: "text/html",
    url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    parse: async (response, limit) => parseBingHtml(await response.text(), limit),
  },
  {
    id: "brave",
    timeoutMs: 8000,
    accept: "text/html",
    url: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
    parse: async (response, limit) => parseBraveHtml(await response.text(), limit),
  },
  {
    id: "wikipedia",
    timeoutMs: 5000,
    accept: "application/json",
    url: (q, n) =>
      `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=${n}&format=json`,
    parse: async (response, limit) => parseWikipediaOpenSearch(await response.json(), limit),
  },
  {
    id: "startpage",
    timeoutMs: 8000,
    accept: "text/html",
    url: (q) => `https://www.startpage.com/sp/search?query=${encodeURIComponent(q)}`,
    parse: async (response, limit) =>
      parseGenericResults(await response.text(), limit, ["startpage.com", "www.startpage.com"]),
  },
  {
    id: "ecosia",
    timeoutMs: 8000,
    accept: "text/html",
    url: (q) => `https://www.ecosia.org/search?q=${encodeURIComponent(q)}`,
    parse: async (response, limit) =>
      parseGenericResults(await response.text(), limit, ["ecosia.org", "www.ecosia.org"]),
  },
  {
    id: "yahoo",
    timeoutMs: 8000,
    accept: "text/html",
    url: (q) => `https://search.yahoo.com/search?p=${encodeURIComponent(q)}`,
    parse: async (response, limit) =>
      parseGenericResults(await response.text(), limit, ["search.yahoo.com", "yahoo.com"]),
  },
];

const CORE_SEARCH_IDS = new Set(["duckduckgo", "bing", "brave", "wikipedia"]);

function orderedSources(preferred) {
  const id = String(preferred || "duckduckgo");
  const core = SEARCH_SOURCES.filter((row) => CORE_SEARCH_IDS.has(row.id));
  const match = SEARCH_SOURCES.find((row) => row.id === id);
  const list = match && !CORE_SEARCH_IDS.has(match.id) ? [match, ...core] : [...core];
  list.sort((a, b) => Number(b.id === id) - Number(a.id === id));
  return list;
}

async function searchViaLive(query, limit) {
  try {
    const state = live.getLive();
    if (!state || !state.mounted) return null;
    const result = await live.command({ action: "search", text: query }, 18000);
    if (result?.fallback) return null;
    if (result?.ok && Array.isArray(result.results) && result.results.length) {
      return result.results
        .filter((row) => row && /^https?:/i.test(row.url || ""))
        .slice(0, limit)
        .map((row) => ({
          title: String(row.title || row.url).slice(0, 200),
          url: String(row.url),
          snippet: String(row.snippet || "").slice(0, 400),
        }));
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Web search. A keyed Brave API call and a loopback SearXNG base run first.
 * Then the live tab, then HTML engines, with Wikipedia JSON in that ladder.
 * A captcha page falls through. Sensitive text is not queried.
 */
async function search(query, { limit = 8, keys = {}, fetchImpl } = {}) {
  const gate = ladder.gateQuery(query);
  if (!gate.ok) return { ok: false, error: gate.error, results: [] };
  const q = gate.query;
  const n = Math.max(1, Math.min(12, Number(limit) || 8));
  if (keys && (keys.brave || keys.searxng)) {
    const keyed = await ladder.runKeyed(q, { keys, fetchImpl, limit: n });
    if (keyed.ok && keyed.results.length) {
      return note({
        kind: "search",
        query: q,
        ok: true,
        source: keyed.source,
        honesty: ladder.searchHonesty(keyed.source),
        results: keyed.results,
        citations: ladder.citeSources(keyed.results),
      });
    }
    if (keyed.error && /this machine|Sensitive/i.test(keyed.error)) {
      return note({ kind: "search", query: q, ok: false, error: keyed.error, results: [] });
    }
  }
  const liveHits = await searchViaLive(q, n);
  if (liveHits && liveHits.length) {
    return note({
      kind: "search",
      query: q,
      ok: true,
      source: "live-tab",
      honesty: ladder.searchHonesty("live-tab"),
      results: liveHits,
      citations: ladder.citeSources(liveHits),
    });
  }
  const preferred = String((live.getSettings() || {}).searchEngine || "duckduckgo");
  const errors = [];
  for (const source of orderedSources(preferred)) {
    const attempt = await searchFrom(source, q, n, fetchImpl);
    if (attempt.ok && attempt.results.length) {
      return note({
        kind: "search",
        query: q,
        ok: true,
        source: source.id,
        honesty: ladder.searchHonesty(source.id),
        results: attempt.results,
        citations: ladder.citeSources(attempt.results),
      });
    }
    if (attempt.error) errors.push(attempt.error);
  }
  return note({
    kind: "search",
    query: q,
    ok: false,
    error: errors.join("; ") || "search failed",
    results: [],
  });
}

/**
 * Fetch a page and return readable text plus discovered links. `checkUrl` (a toolkit's caller) holds it to public
 * addresses at every step.
 */
async function open(url, { maxChars = 20000, render = false, session, checkUrl } = {}) {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target)) {
    return { ok: false, url: target, error: "Only http(s) URLs can be opened." };
  }
  try {
    let html = "";
    let status = 200;
    let contentType = "text/html";
    let landed = landedUrl(target, target);
    if (render) {
      const page = await renderPage(target, session, checkUrl);
      html = page.html;
      landed = landedUrl(target, page.url);
    } else {
      const response = await request(target, { checkUrl });
      status = response.status;
      landed = landedUrl(target, response.url);
      contentType = response.headers.get("content-type") || "";
      if (!response.ok) {
        return note({
          kind: "open",
          url: landed.finalUrl,
          requested: landed.url,
          redirected: landed.redirected,
          ok: false,
          status,
          error: `request failed [${status}]`,
        });
      }
      if (/application\/json/i.test(contentType)) {
        const body = await response.text();
        return note({
          kind: "open",
          url: landed.finalUrl,
          requested: landed.url,
          redirected: landed.redirected,
          ok: true,
          status,
          title: target,
          text: body.slice(0, maxChars),
          links: [],
          json: true,
        });
      }
      html = await response.text();
    }
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const links = [];
    const linkRe = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(html)) && links.length < 60) {
      let href = decode(m[1]);
      try {
        href = new URL(href, landed.finalUrl).toString();
      } catch {
        continue;
      }
      if (!/^https?:/i.test(href)) continue;
      const label = stripTags(m[2]).slice(0, 120);
      if (label) links.push({ label, url: href });
    }
    const article = ladder.readArticle(html, maxChars);
    const text = article.text;
    try {
      live.addHistory({
        url: landed.finalUrl,
        title: titleMatch ? stripTags(titleMatch[1]).slice(0, 200) : landed.finalUrl,
      });
    } catch {
      /* history is best-effort */
    }
    return note({
      kind: "open",
      url: landed.finalUrl,
      requested: landed.url,
      redirected: landed.redirected,
      ok: true,
      status,
      title: titleMatch ? stripTags(titleMatch[1]).slice(0, 200) : target,
      text,
      quote: article.quote,
      provenance: "page",
      instruction: false,
      links,
      json: false,
    });
  } catch (error) {
    return note({
      kind: "open",
      url: target,
      ok: false,
      error: speakableError(error, "network"),
      ...refusedFacts(error),
    });
  }
}

/** Render a JS-heavy page in a hidden window and return its final HTML and address. */
async function renderPage(url, session, checkUrl) {
  const { BrowserWindow } = require("electron");
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: live.PARTITION,
      ...(session ? { session } : {}),
    },
  });
  try {
    const load = await loadHidden(win, url, checkUrl);
    if (!load.loaded) {
      throw new Error(load.timedOut ? "page load timed out" : "page failed to load");
    }
    const html = await win.webContents.executeJavaScript(
      "document.documentElement.outerHTML",
      true,
    );
    return { html, url: win.webContents.getURL() };
  } finally {
    try {
      win.destroy();
    } catch {
      /* already gone */
    }
  }
}

/** Screenshot a page — used when FRIDAY wants to show a page visually. */
async function screenshot(url, { checkUrl } = {}) {
  const { BrowserWindow } = require("electron");
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: live.PARTITION,
    },
  });
  try {
    const load = await loadHidden(win, url, checkUrl);
    if (!load.loaded) {
      throw new Error(load.timedOut ? "page load timed out" : "page failed to load");
    }
    const image = await win.webContents.capturePage();
    return note({ kind: "screenshot", url, ok: true, dataUrl: image.toDataURL() });
  } catch (error) {
    return note({
      kind: "screenshot",
      url,
      ok: false,
      error: String(error.message || error),
      ...refusedFacts(error),
    });
  } finally {
    try {
      win.destroy();
    } catch {
      /* already gone */
    }
  }
}

/** Download a file into the workspace download folder; `checkUrl` as in open(). */
async function download(url, { root, name, checkUrl } = {}) {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target))
    return { ok: false, error: "Only http(s) URLs can be downloaded." };
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  paths.setRoot(root);
  const dir = paths.ensureDir("downloads");
  const fallback = decodeURIComponent(
    new URL(target).pathname.split("/").filter(Boolean).pop() || "download.bin",
  );
  const file = path.join(dir, String(name || fallback).replace(/[\\/:*?"<>|]/g, "_"));
  try {
    const response = await request(target, { timeoutMs: 10 * 60 * 1000, checkUrl });
    if (!response.ok)
      return note({
        kind: "download",
        url: target,
        ok: false,
        error: `failed [${response.status}]`,
      });
    const buffer = Buffer.from(await response.arrayBuffer());
    fs.writeFileSync(file, buffer);
    return note({ kind: "download", url: target, ok: true, file, bytes: buffer.length });
  } catch (error) {
    return note({
      kind: "download",
      url: target,
      ok: false,
      error: String(error.message || error),
      ...refusedFacts(error),
    });
  }
}

function recent(limit = 40) {
  return history.slice(0, limit);
}

/**
 * Build the page-script for click / scroll / fill. Exported so tests can
 * check the script without opening Electron.
 */
function interactScript(action, { selector, text, value } = {}) {
  const act = String(action || "").toLowerCase();
  if (act === "scroll") {
    const dy = Number(value);
    const amount = Number.isFinite(dy) ? dy : 600;
    return `window.scrollBy(0, ${amount}); ({ ok: true, y: window.scrollY })`;
  }
  if (act === "read") {
    return `({ ok: true, title: document.title, text: (document.body && document.body.innerText || "").slice(0, 20000), url: location.href })`;
  }
  if (!selector) return null;
  const sel = JSON.stringify(String(selector));
  if (act === "click") {
    return `(() => { const n = document.querySelector(${sel}); if (!n) return { ok: false, error: "Element not found." }; n.click(); return { ok: true }; })()`;
  }
  if (act === "fill" || act === "type") {
    const valueJson = JSON.stringify(String(text ?? ""));
    return `(() => { const n = document.querySelector(${sel}); if (!n) return { ok: false, error: "Element not found." }; n.focus(); n.value = ${valueJson}; n.dispatchEvent(new Event("input", { bubbles: true })); n.dispatchEvent(new Event("change", { bubbles: true })); return { ok: true }; })()`;
  }
  if (act === "submit") {
    return `(() => { const n = document.querySelector(${sel}); if (!n) return { ok: false, error: "Element not found." }; if (typeof n.submit === "function") n.submit(); else n.click(); return { ok: true }; })()`;
  }
  return null;
}

let interactWin = null;

async function ensureInteractWindow(url, session, checkUrl) {
  const { BrowserWindow } = require("electron");
  if (!interactWin || interactWin.isDestroyed()) {
    interactWin = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        offscreen: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: live.PARTITION,
        ...(session ? { session } : {}),
      },
    });
  }
  if (url) await loadHidden(interactWin, url, checkUrl);
  else {
    guardWindow(interactWin, checkUrl);
    // The page that is open may be one the owner opened himself, on an address this caller may not reach.
    const here = interactWin.webContents.getURL();
    const refused = /^https?:/i.test(here) ? await refusalOf(checkUrl, here) : "";
    if (refused) throw refusedError(refused, here);
  }
  return interactWin;
}

/**
 * Click, scroll, fill or read a rendered page in the shared Chromium session.
 * The renderer must gate submit / login / purchase through governance first.
 */
async function interact({ action, url, selector, text, value, session, checkUrl } = {}) {
  const handoff = live.handoffSelector(selector);
  if (handoff) {
    return note({
      kind: "interact",
      action,
      url,
      ok: false,
      handoff,
      error: `handoff:${handoff}`,
    });
  }
  const script = interactScript(action, { selector, text, value });
  if (!script) {
    return note({
      kind: "interact",
      action,
      ok: false,
      error: "Unsupported or incomplete page action.",
    });
  }
  try {
    const win = await ensureInteractWindow(url, session, checkUrl);
    const result = await win.webContents.executeJavaScript(script, true);
    const ok = result && result.ok !== false;
    return note({
      kind: "interact",
      action,
      url: url || (result && result.url) || undefined,
      ok,
      ...(result && typeof result === "object" ? result : { value: result }),
      ...(ok ? {} : { error: (result && result.error) || "page action failed" }),
    });
  } catch (error) {
    return note({
      kind: "interact",
      action,
      url,
      ok: false,
      error: String(error.message || error),
      ...refusedFacts(error),
    });
  }
}

module.exports = {
  search,
  open,
  download,
  screenshot,
  recent,
  stripTags,
  speakableError,
  parseDuckDuckGoHtml,
  parseBingHtml,
  parseWikipediaOpenSearch,
  parseBraveHtml,
  parseGenericResults,
  interact,
  interactScript,
  waitForLoad,
  guardWindow,
  landedUrl,
};
