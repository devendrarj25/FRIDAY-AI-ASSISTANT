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
// DNS + TLS + the first 256 KB on a slow line take longer than 6 s; a host that answered but was slow is "slow", not failed.
const PROBE_TIMEOUT_MS = 15_000;
const CACHE_MS = 6 * 60 * 60 * 1000;
// A probe that failed outright is asked again after minutes, never held against the host for hours.
const FAIL_CACHE_MS = 10 * 60 * 1000;
// A name that did not resolve is a resolver waking up far more often than a dead host: it is asked again within seconds.
const DNS_FAIL_CACHE_MS = 30 * 1000;
const DNS_FAILURE = /ENOTFOUND|EAI_AGAIN|EAI_NODATA|getaddrinfo|could not be resolved/i;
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

/**
 * One ranged GET: how long the first 256 KB took and how fast they came. Never throws, and never takes longer than
 * `timeoutMs`, the body included. A bare host (`page: true`) is asked for its front page, whose size says nothing
 * about a file transfer: any HTTP answer below 500 (a registry front page answers 404) means the host is reachable,
 * and its speed is never compared with a file read (`orderSources`).
 */
async function probeOne(target, { fetchImpl, now, timeoutMs, bytes }) {
  const started = now();
  const control = new AbortController();
  let reader = null;
  let answered = 0; // the HTTP status once the headers are in
  let seen = 0; // body bytes read so far
  const timer = setTimeout(() => control.abort(new Error("probe timed out")), timeoutMs);
  // A transport that ignores the signal once the headers are in still has its body cancelled at the time limit.
  control.signal.addEventListener("abort", () => reader?.cancel().catch(() => {}), { once: true });
  const page = target.page === true;
  const expired = new Promise((_, reject) =>
    control.signal.addEventListener("abort", () => reject(control.signal.reason), { once: true }),
  );
  expired.catch(() => {});
  try {
    const res = await Promise.race([
      fetchImpl(target.url, {
        method: "GET",
        headers: { Range: `bytes=0-${bytes - 1}`, "accept-encoding": "identity" },
        signal: control.signal,
      }),
      expired,
    ]);
    const status = Number(res?.status) || 0;
    if (status === 200 || status === 206) answered = status;
    if (page && status > 0 && status < 500 && status !== 200 && status !== 206) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: true, page: true, ms: Math.max(1, now() - started), bps: 0, status };
    }
    if (status !== 200 && status !== 206) {
      return { ok: false, ms: now() - started, bps: 0, error: `HTTP ${status}` };
    }
    let got = 0;
    if (res.body && typeof res.body.getReader === "function") {
      reader = res.body.getReader();
      if (control.signal.aborted) throw control.signal.reason;
      while (got < bytes) {
        const { done, value } = await reader.read();
        if (control.signal.aborted) throw control.signal.reason;
        if (done) break;
        got += value?.length || 0;
        seen = got;
      }
      await reader.cancel().catch(() => {});
    } else if (typeof res.arrayBuffer === "function") {
      got = Math.min(bytes, (await res.arrayBuffer()).byteLength);
    }
    const ms = Math.max(1, now() - started);
    return {
      ok: got > 0 || page,
      ...(page ? { page: true } : { ranges: status === 206 }),
      ms,
      bps: Math.round((got * 1000) / ms),
      bytes: got,
    };
  } catch (err) {
    // The host answered (200 or 206) and then ran out of time while the body came: it works, slowly.
    if (answered) {
      const ms = Math.max(1, now() - started);
      return {
        ok: true,
        slow: true,
        ...(page ? { page: true } : { ranges: answered === 206 }),
        ms,
        bps: Math.round((seen * 1000) / ms),
        bytes: seen,
      };
    }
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
    const page = typeof item === "string";
    const url = page ? `https://${item}/` : String(item?.url || "");
    const host =
      typeof item === "string"
        ? item.toLowerCase()
        : String(item?.host || hostOf(url)).toLowerCase();
    if (!host || !/^https:\/\//i.test(url) || seen.has(host)) continue;
    seen.add(host);
    const old = cache.hosts[host];
    // An answer from the future (the clock was set back) is stale, not valid for years.
    const age = old && Number.isFinite(old.at) ? now() - old.at : -1;
    const failWindow = DNS_FAILURE.test(String(old?.error || ""))
      ? DNS_FAIL_CACHE_MS
      : FAIL_CACHE_MS;
    if (age >= 0 && age < (old.ok === false ? Math.min(maxAge, failWindow) : maxAge)) continue;
    targets.push({ host, url, page });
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
      // Written beside and renamed over, so a second setup or a crash never leaves half a file.
      const temp = `${file}.${process.pid}.tmp`;
      io.writeFileSync(temp, `${JSON.stringify(cache, null, 2)}\n`);
      if (typeof io.renameSync === "function") io.renameSync(temp, file);
      else io.writeFileSync(file, io.readFileSync(temp, "utf8"));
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
  // Only a file read is a speed: a front page (`page`) proves the host answers, never that it is fast.
  const speedOf = (source) => {
    const f = fact(source);
    return f && !f.page ? Number(f.bps) || 0 : 0;
  };
  const bestOfficial = Math.max(0, ...official.map(speedOf));
  const fast = others.filter((source) => {
    const f = fact(source);
    return (
      f &&
      f.ok &&
      !f.page &&
      Number(f.ms) <= FAST_WITHIN_MS &&
      (official.length === 0 || (bestOfficial > 0 && Number(f.bps) >= bestOfficial * FASTER_BY))
    );
  });
  fast.sort((a, b) => (Number(fact(b)?.bps) || 0) - (Number(fact(a)?.bps) || 0));
  const rest = others.filter((source) => !fast.includes(source));
  return [...fast, ...official, ...rest, ...slow];
}

// Hosts a download in this process found to ignore Range (the answer to a Range request was the whole file).
const learnedRangeless = new Set();

/** True when `host` answers a Range request with 200: the probe of a file URL said so, or a download learned it. */
function rangeless(probe, host) {
  const name = String(host || "").toLowerCase();
  return learnedRangeless.has(name) || probe?.hosts?.[name]?.ranges === false;
}

/** Remember that `host` ignores Range, for this run and in `probe` when one is passed. */
function learnRangeless(host, probe) {
  const name = String(host || "").toLowerCase();
  if (!name) return;
  learnedRangeless.add(name);
  if (probe && typeof probe.hosts === "object" && probe.hosts)
    probe.hosts[name] = { ...(probe.hosts[name] || { ok: true }), ranges: false };
}

/** The kept probe answer of this PC (`{ checkedAt, hosts }`), read without asking the network; an empty one when there is none. */
function readProbe(root, io = fs) {
  return root ? readCache(cachePath(root), io) : { hosts: {} };
}

module.exports = {
  probeHosts,
  readProbe,
  rangeless,
  learnRangeless,
  orderSources,
  cachePath,
  PROBE_BYTES,
  PROBE_TIMEOUT_MS,
  CACHE_MS,
  FAIL_CACHE_MS,
  FAST_WITHIN_MS,
  FASTER_BY,
};
