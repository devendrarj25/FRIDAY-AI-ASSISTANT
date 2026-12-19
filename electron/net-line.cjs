/**
 * What this PC's internet line is, and what every download should do about it.
 *
 * `lineProfile(root)` reads the speed this PC really gets (the files the run already downloaded, electron/run-bytes.cjs, else
 * the probe of the start of setup, electron/net-probe.cjs; nothing measured is `unknown`, treated as an ordinary line) and
 * returns the tier (`fast`, `ok`, `slow`, `crawl`) with the knobs of that tier from config/net-line-tiers.json:
 *
 *   { tier, bps, measured, source, stallMs, headersMs, retries, startConnections, connections,
 *     deferOptional, useHubClient, hfXetHighPerformance,
 *     hfDownloadTimeoutSec, answerTimeoutMs }
 *
 * The speed is the line's, not one file's: overlapping transfers are read together, a high quantile of the newest readings is
 * taken, and one sustained large transfer sets the floor (see `sampledBps`).
 * `deferOptional` is the size in bytes above which the second, larger chat model waits for the end of the run (null: never).
 * A reading older than `sampleMaxAgeMs` (a run of another day, on another line) says nothing about this one.
 * Pure apart from reading the two files: `lineProfile(root, { samples, probe, env })` takes the readings as arguments, so a
 * test (or a caller that already holds them) never touches the disk. A tier is data, not code: change the file, not this
 * module. The owner's own word wins: FRIDAY_LINE_TIER=fast|ok|slow|crawl pins the tier, FRIDAY_LINE_MBPS pins the speed.
 */
"use strict";

const resourcePaths = require("./resource-paths.cjs");

const TIERS = ["fast", "ok", "slow", "crawl"];

// Safe defaults when the file is missing or unreadable: an ordinary line, the waits and retries every engine had before.
const FALLBACK = {
  sampleFiles: 12,
  sampleMinBytes: 8_000_000,
  sampleQuantile: 0.8,
  sampleLargeBytes: 100_000_000,
  sampleMaxAgeMs: 6 * 60 * 60 * 1000,
  probeMaxAgeMs: 24 * 60 * 60 * 1000,
  unknown: "ok",
  tiers: {
    ok: {
      minBps: 0,
      stallMs: 30_000,
      headersMs: 30_000,
      retries: 4,
      startConnections: 6,
      connections: 12,
      deferOptionalAboveBytes: null,
      useHubClient: true,
      hfXetHighPerformance: false,
      hfDownloadTimeoutSec: 60,
      answerTimeoutMs: 240_000,
    },
  },
};

/** The tier table (config/net-line-tiers.json merged over the safe fallback). */
function tiersConfig() {
  let loaded = null;
  try {
    loaded = resourcePaths.readConfigJson("net-line-tiers.json", null).value;
  } catch {
    loaded = null;
  }
  const table = loaded && typeof loaded === "object" && loaded.tiers ? loaded.tiers : null;
  if (!table || !TIERS.some((name) => table[name])) return FALLBACK;
  return { ...FALLBACK, ...loaded, tiers: table };
}

/** The tier of a speed in bytes a second: the fastest tier whose floor is reached; the slowest when none is. */
function tierOf(bps, config = tiersConfig()) {
  const names = TIERS.filter((name) => config.tiers[name]);
  const ordered = [...names].sort(
    (a, b) => (Number(config.tiers[b].minBps) || 0) - (Number(config.tiers[a].minBps) || 0),
  );
  for (const name of ordered) if (bps >= (Number(config.tiers[name].minBps) || 0)) return name;
  return ordered[ordered.length - 1] || "ok";
}

/**
 * The speed of this PC's line, from the files this run finished. A sample is one file (or one set of files) with the bytes it
 * fetched now and its own seconds, which is a rate of that file, not of the line: a small file is mostly connecting, a slow
 * host is slow on any line, and files fetched side by side share the line, so each one alone reads as a fraction of it. So:
 *
 *   - only samples of at least `sampleMinBytes` within `sampleMaxAgeMs` count;
 *   - samples whose transfers overlapped in time (each ends at `at`, `seconds` long) are one reading: their bytes over the
 *     time they covered together, which is what the line carried then (never less than its fastest file alone);
 *   - of the newest `sampleFiles` readings the high quantile `sampleQuantile` (nearest rank) is the line, so one or two slow
 *     hosts never pull a fast line down, while a line that is slow for every file stays slow;
 *   - a reading of at least `sampleLargeBytes` (a sustained transfer) proves what the line carries: the best of those within
 *     the window is the floor of the answer.
 *
 * 0 when there is none. Pure.
 */
function sampledBps(samples, config = tiersConfig(), now = Date.now()) {
  const num = (key) => {
    const value = Number(config[key]);
    return Number.isFinite(value) && value > 0 ? value : FALLBACK[key];
  };
  const minBytes = num("sampleMinBytes");
  const maxAge = Number(config.sampleMaxAgeMs) || Infinity;
  const usable = (Array.isArray(samples) ? samples : [])
    .filter((one) => Number(one?.bytes) >= minBytes && Number(one?.seconds) > 0)
    // A sample carries the time it was taken (`at`); one older than the window is another day's line. One with no time is kept.
    .filter((one) => !Number.isFinite(Number(one?.at)) || now - Number(one.at) <= maxAge);
  if (!usable.length) return 0;
  const readings = concurrentReadings(usable);
  const rates = readings
    .slice(-Math.max(1, Math.floor(num("sampleFiles"))))
    .map((one) => one.bps)
    .sort((a, b) => a - b);
  const quantile = Math.min(1, num("sampleQuantile"));
  const typical = rates[Math.max(0, Math.ceil(quantile * rates.length) - 1)] || 0;
  const largeBytes = num("sampleLargeBytes");
  const sustained = readings
    .filter((one) => one.bytes >= largeBytes)
    .reduce((best, one) => Math.max(best, one.bps), 0);
  const bps = Math.max(typical, sustained);
  return bps > 0 ? Math.round(bps) : 0;
}

/**
 * Samples whose transfers overlapped in time, joined into one reading `{ bytes, seconds, bps, end }` each: the summed bytes
 * over the time the group covered from its first start to its last end. Both that and each file's own rate are speeds the
 * line did carry, so `bps` is the higher of the group's rate and its fastest file's. A sample with no time (`at`) stays a
 * reading of its own.
 * Ordered by when each reading ended (no time: where it stood in the list), oldest first. Pure.
 */
function concurrentReadings(samples) {
  const timed = [];
  const readings = [];
  samples.forEach((one, index) => {
    const bytes = Number(one.bytes);
    const seconds = Number(one.seconds);
    const end = Number(one?.at);
    const best = bytes / seconds;
    if (Number.isFinite(end)) timed.push({ bytes, start: end - seconds * 1000, end, best, index });
    else readings.push({ bytes, seconds, bps: best, end: -Infinity, index });
  });
  timed.sort((a, b) => a.start - b.start);
  let group = null;
  const close = () => {
    if (!group) return;
    const seconds = (group.end - group.start) / 1000;
    readings.push({
      bytes: group.bytes,
      seconds,
      bps: Math.max(group.bytes / seconds, group.best),
      end: group.end,
      index: group.index,
    });
  };
  for (const one of timed) {
    if (group && one.start < group.end) {
      group.bytes += one.bytes;
      group.end = Math.max(group.end, one.end);
      group.best = Math.max(group.best, one.best);
      group.index = Math.max(group.index, one.index);
    } else {
      close();
      group = { ...one };
    }
  }
  close();
  return readings
    .filter((one) => one.seconds > 0)
    .sort((a, b) => (a.end === b.end ? a.index - b.index : a.end - b.end));
}

/**
 * The best speed of a host probe (`{ hosts: { [host]: { ok, page, bps, at } } }`): the fastest file read of a host that
 * answered; a front page says nothing about speed. Answers older than `probeMaxAgeMs` are ignored. 0 when none counts. Pure.
 */
function probedBps(probe, config = tiersConfig(), now = Date.now()) {
  let best = 0;
  for (const fact of Object.values(probe?.hosts || {})) {
    if (!fact || fact.ok === false || fact.page === true) continue;
    const age = Number.isFinite(fact.at) ? now - fact.at : 0;
    if (age > config.probeMaxAgeMs) continue;
    best = Math.max(best, Number(fact.bps) || 0);
  }
  return best;
}

/** The knobs of a named tier (the table row, `tier` and `bps` added). Pure. */
function profileOf(tier, bps = 0, config = tiersConfig()) {
  const row = config.tiers[tier] || config.tiers[config.unknown] || FALLBACK.tiers.ok;
  return {
    tier: config.tiers[tier] ? tier : config.tiers[config.unknown] ? config.unknown : "ok",
    bps,
    stallMs: row.stallMs,
    headersMs: row.headersMs,
    retries: row.retries,
    startConnections: row.startConnections,
    connections: row.connections,
    deferOptional: row.deferOptionalAboveBytes == null ? null : Number(row.deferOptionalAboveBytes),
    useHubClient: row.useHubClient !== false,
    hfXetHighPerformance: row.hfXetHighPerformance === true,
    hfDownloadTimeoutSec: row.hfDownloadTimeoutSec,
    answerTimeoutMs: row.answerTimeoutMs,
  };
}

/**
 * This PC's line profile. `options`: `env`, `now`, `config` (a tier table), and the readings themselves, `samples` (finished
 * files of the run) and `probe` (a host probe): without them the two files under `<root>/runtime` are read. Never throws.
 */
function lineProfile(root, options = {}) {
  const env = options.env || process.env;
  const config = options.config || tiersConfig();
  const now = (options.now || Date.now)();
  try {
    const pinned = String(env.FRIDAY_LINE_TIER || "").toLowerCase();
    if (config.tiers[pinned]) {
      return { ...profileOf(pinned, 0, config), measured: false, source: "owner" };
    }
    const mbps = Number(env.FRIDAY_LINE_MBPS);
    if (Number.isFinite(mbps) && mbps > 0) {
      const bps = Math.round(mbps * 1e6);
      return { ...profileOf(tierOf(bps, config), bps, config), measured: true, source: "owner" };
    }
    let samples = options.samples;
    if (samples === undefined && root) {
      try {
        samples = require("./run-bytes.cjs").read({ root, runId: env.FRIDAY_RUN_ID || "" }).samples;
      } catch {
        samples = [];
      }
    }
    const fromFiles = sampledBps(samples, config, now);
    if (fromFiles > 0) {
      return {
        ...profileOf(tierOf(fromFiles, config), fromFiles, config),
        measured: true,
        source: "downloads",
      };
    }
    let probe = options.probe;
    if (probe === undefined && root) {
      try {
        probe = require("./net-probe.cjs").readProbe(root);
      } catch {
        probe = null;
      }
    }
    const fromProbe = probedBps(probe, config, now);
    if (fromProbe > 0) {
      return {
        ...profileOf(tierOf(fromProbe, config), fromProbe, config),
        measured: true,
        source: "probe",
      };
    }
  } catch {
    /* nothing measured: the safe defaults below */
  }
  return { ...profileOf(config.unknown, 0, config), measured: false, source: "none" };
}

module.exports = {
  lineProfile,
  profileOf,
  tierOf,
  sampledBps,
  concurrentReadings,
  probedBps,
  tiersConfig,
  TIERS,
};
