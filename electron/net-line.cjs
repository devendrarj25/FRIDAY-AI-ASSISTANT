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
  sampleFiles: 5,
  sampleMinBytes: 1_000_000,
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
 * The speed of the files this run finished: bytes over seconds of the newest `sampleFiles` samples of at least
 * `sampleMinBytes` (a small file is mostly connecting). 0 when there is none. Pure.
 */
function sampledBps(samples, config = tiersConfig(), now = Date.now()) {
  const usable = (Array.isArray(samples) ? samples : [])
    .filter((one) => Number(one?.bytes) >= config.sampleMinBytes && Number(one?.seconds) > 0)
    // A sample carries the time it was taken (`at`); one older than the window is another day's line. One with no time is kept.
    .filter(
      (one) =>
        !Number.isFinite(Number(one?.at)) ||
        now - Number(one.at) <= (Number(config.sampleMaxAgeMs) || Infinity),
    )
    .slice(-config.sampleFiles);
  const bytes = usable.reduce((sum, one) => sum + Number(one.bytes), 0);
  const seconds = usable.reduce((sum, one) => sum + Number(one.seconds), 0);
  return bytes > 0 && seconds > 0 ? Math.round(bytes / seconds) : 0;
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

module.exports = { lineProfile, profileOf, tierOf, sampledBps, probedBps, tiersConfig, TIERS };
