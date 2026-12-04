/**
 * The network probe behind the download fallback (docs/FRIDAY_BUILD_AND_RELEASE.md, download layer). At the start of
 * setup every download host gets one small ranged GET (the first 256 KB, 6 s at most), all at the same time, and the
 * answer is kept in `<FRIDAY_ROOT>/runtime/net-probe.json` for six hours. `orderSources` then keeps the official host
 * first unless a mirror answered within 3 s at three times its speed; a host that failed or answered slowly moves to
 * the end of the list and is never dropped. Only hosts of config/download-hosts.json are asked, nothing is sent but
 * the request itself, and the Hugging Face token never goes with a probe.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const PROBE_BYTES = 256 * 1024;
const PROBE_TIMEOUT_MS = 6_000;
const CACHE_MS = 6 * 60 * 60 * 1000;
const FAST_WITHIN_MS = 3_000;
const FASTER_BY = 3;
const CACHE_FILE = "net-probe.json";

const hostOf = (url) => {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
};

function cachePath(root) {
  return path.join(String(root), "runtime", CACHE_FILE);
}

function readCache(file, io = fs) {
  try {
    const data = JSON.parse(io.readFileSync(file, "utf8"));
    return data && typeof data.hosts === "object" && data.hosts ? data : { hosts: {} };
  } catch {
    return { hosts: {} };
  }
}

/** The default probe request: through the download allowlist, the opt-in mirror allowed for this one call. */
function defaultFetch(url, init) {
  const safety = require("./download-safety.cjs");
  return safety.withOptInMirror(() => safety.fetchAllowlisted(url, init)).then(({ res }) => res);
}

/** One ranged GET: how long the first 256 KB took and how fast they came. Never throws. */
async function probeOne(target, { fetchImpl, now, timeoutMs, bytes }) {
  const started = now();
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(new Error("probe timed out")), timeoutMs);
  try {
    const res = await fetchImpl(target.url, {
      method: "GET",
      headers: { Range: `bytes=0-${bytes - 1}`, "accept-encoding": "identity" },
      signal: control.signal,
    });
    if (!res || (res.status !== 200 && res.status !== 206)) {
      return { ok: false, ms: now() - started, bps: 0, error: `HTTP ${res?.status || 0}` };
    }
    let got = 0;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      while (got < bytes) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value?.length || 0;
      }
      await reader.cancel().catch(() => {});
    } else if (typeof res.arrayBuffer === "function") {
      got = Math.min(bytes, (await res.arrayBuffer()).byteLength);
    }
    const ms = Math.max(1, now() - started);
    return { ok: got > 0, ms, bps: Math.round((got * 1000) / ms), bytes: got };
  } catch (err) {
    return { ok: false, ms: now() - started, bps: 0, error: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probe `hosts` (strings, or `{ host, url }` with a real file to range-read) in parallel. Results younger than six
 * hours come from the cache and are not asked again. Returns `{ checkedAt, hosts: { [host]: { ok, ms, bps, at } } }`.
 */
async function probeHosts(hosts, options = {}) {
  const now = options.now || Date.now;
  const io = options.fs || fs;
  const file = options.cacheFile || (options.root ? cachePath(options.root) : "");
  const cache = file ? readCache(file, io) : { hosts: {} };
  const maxAge = options.cacheMs ?? CACHE_MS;
  const targets = [];
  const seen = new Set();
  for (const item of Array.isArray(hosts) ? hosts : []) {
    const url = typeof item === "string" ? `https://${item}/` : String(item?.url || "");
    const host =
      typeof item === "string"
        ? item.toLowerCase()
        : String(item?.host || hostOf(url)).toLowerCase();
    if (!host || !/^https:\/\//i.test(url) || seen.has(host)) continue;
    seen.add(host);
    const old = cache.hosts[host];
    if (old && Number.isFinite(old.at) && now() - old.at < maxAge) continue;
    targets.push({ host, url });
  }
  const results = await Promise.all(
    targets.map((target) =>
      probeOne(target, {
        fetchImpl: options.fetch || defaultFetch,
        now,
        timeoutMs: options.timeoutMs || PROBE_TIMEOUT_MS,
        bytes: options.bytes || PROBE_BYTES,
      }),
    ),
  );
  const at = now();
  targets.forEach((target, i) => {
    cache.hosts[target.host] = { ...results[i], at };
  });
  cache.checkedAt = at;
  if (file && targets.length) {
    try {
      io.mkdirSync(path.dirname(file), { recursive: true });
      io.writeFileSync(file, `${JSON.stringify(cache, null, 2)}\n`);
    } catch {
      /* the cache only saves the next probe */
    }
  }
  return cache;
}

/**
 * Order the sources of one file by a probe result. Official sources keep their place at the front unless a mirror
 * answered within 3 s at three times the best official speed; a host that failed its probe (or was never measured
 * while others were) goes to the end. Nothing is removed.
 */
function orderSources(sources, probe) {
  const list = Array.isArray(sources) ? sources.slice() : [];
  const facts = (probe && probe.hosts) || {};
  const fact = (source) => facts[String(source.host || hostOf(source.url)).toLowerCase()];
  const good = (source) => {
    const f = fact(source);
    return !f || f.ok !== false;
  };
  const healthy = list.filter(good);
  const slow = list.filter((source) => !good(source));
  const official = healthy.filter((source) => (source.kind || "official") === "official");
  const others = healthy.filter((source) => (source.kind || "official") !== "official");
  const bestOfficial = Math.max(0, ...official.map((source) => Number(fact(source)?.bps) || 0));
  const fast = others.filter((source) => {
    const f = fact(source);
    return (
      f &&
      f.ok &&
      Number(f.ms) <= FAST_WITHIN_MS &&
      (official.length === 0 || (bestOfficial > 0 && Number(f.bps) >= bestOfficial * FASTER_BY))
    );
  });
  fast.sort((a, b) => (Number(fact(b)?.bps) || 0) - (Number(fact(a)?.bps) || 0));
  const rest = others.filter((source) => !fast.includes(source));
  return [...fast, ...official, ...rest, ...slow];
}

module.exports = {
  probeHosts,
  orderSources,
  cachePath,
  PROBE_BYTES,
  PROBE_TIMEOUT_MS,
  CACHE_MS,
  FAST_WITHIN_MS,
  FASTER_BY,
};
