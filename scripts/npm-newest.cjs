#!/usr/bin/env node
"use strict";
/**
 * The newest-version check of the npm packages FRIDAY builds with (electron, electron-builder, vite and every other direct
 * dependency of package.json). Setup and the build install with `npm ci` from package-lock.json, which never asks the
 * registry; this runs first, once per run, and brings the lockfile up to the newest stable release the declared ranges
 * allow, so `npm ci` then installs exactly that:
 *
 *  - the newest stable version of each package (no prerelease, no deprecated one) inside the range package.json declares
 *    comes from the npm registry (the range is the cap: electron ^45 stays on 45.x, a documented hold sits in
 *    config/version-caps.json);
 *  - versions are compared as numbers, never as text; a package whose lockfile version is already the newest is left alone;
 *  - when something is behind, `npm update --package-lock-only <names>` rewrites only package-lock.json (package.json is
 *    never edited) and one line names what moved; when nothing is behind nothing is printed and nothing runs;
 *  - the answer is recorded once in the setup ledger (action, newest, checkedAt, runId) and reused by a later stage of the
 *    same run and by a run within six hours while package.json and package-lock.json are unchanged;
 *  - a hosted run (CI, GITHUB_ACTIONS), FRIDAY_OFFLINE=1 and FRIDAY_SETUP_UPDATE=0 keep the committed lockfile, so a
 *    hosted build stays reproducible; a registry that cannot be read keeps it too and says so in one line.
 *
 * `node scripts/npm-newest.cjs [--root DIR]` always exits 0: an unreachable registry or a failed update never stops setup.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const LEDGER_ID = "npm-direct-deps";
const WINDOW_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 20000;
const POOL = 8;
const STABLE = /^\d+\.\d+\.\d+$/;
const PREFIX = "[FRIDAY]";

const numbers = (version) => String(version).split(".").map(Number);

/** Positive when `a` is a newer x.y.z than `b`: number by number (1.10.0 is newer than 1.9.0). */
function compare(a, b) {
  const x = numbers(a);
  const y = numbers(b);
  for (let i = 0; i < 3; i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Whether `version` (a stable x.y.z) is inside `range`. Understood: `^x.y.z`, `~x.y.z`, `>=x.y.z`, a plain `x.y.z`,
 * `*` and an empty range. Anything else (an `||` list, `<`, an `npm:` alias, a URL) returns null: the package is left to
 * the lockfile and never guessed at.
 */
function satisfies(version, range) {
  const text = String(range == null ? "" : range).trim();
  if (text === "" || text === "*" || text === "latest") return true;
  const match = /^([\^~]|>=|=)?\s*v?(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (!match) return null;
  const [, op = "=", major, minor, patch] = match;
  const floor = `${major}.${minor}.${patch}`;
  if (compare(version, floor) < 0) return false;
  const [x, y, z] = numbers(version);
  if (op === ">=") return true;
  if (op === "=") return compare(version, floor) === 0;
  if (op === "~") return x === Number(major) && y === Number(minor);
  if (Number(major) > 0) return x === Number(major);
  if (Number(minor) > 0) return x === 0 && y === Number(minor);
  return x === 0 && y === 0 && z === Number(patch);
}

/** The newest stable, non-deprecated version of a packument inside `range`, or "" (none, or a range not understood). */
function newestInRange(packument, range) {
  let best = "";
  for (const [version, meta] of Object.entries((packument && packument.versions) || {})) {
    if (!STABLE.test(version) || (meta && meta.deprecated)) continue;
    if (satisfies(version, range) !== true) continue;
    if (!best || compare(version, best) > 0) best = version;
  }
  return best;
}

/** The direct dependencies a registry can answer: { name: range }, without aliases, URLs, files and workspaces. */
function directDependencies(pkg) {
  const out = {};
  for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, range] of Object.entries((pkg && pkg[group]) || {})) {
      if (satisfies("0.0.1", range) === null) continue;
      out[name] = String(range);
    }
  }
  return out;
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

const fingerprint = (root) => {
  const hash = crypto.createHash("sha256");
  for (const name of ["package.json", "package-lock.json"]) {
    try {
      hash.update(fs.readFileSync(path.join(root, name)));
    } catch {
      hash.update("-");
    }
  }
  return hash.digest("hex").slice(0, 16);
};

const registryUrl = (name) =>
  `https://registry.npmjs.org/${name.startsWith("@") ? name.replace("/", "%2F") : name}`;

async function defaultFetchJson(url) {
  const { fetchCompat } = require("../electron/net-fetch.cjs");
  const response = await fetchCompat(url, {
    headers: { accept: "application/vnd.npm.install-v1+json", "user-agent": "friday-setup" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`the npm registry answered ${response.status}`);
  return response.json();
}

/** `fn` over `items` with at most POOL at a time; a failure is a null result, never a throw. */
async function pooled(items, fn) {
  const results = new Array(items.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next;
      next += 1;
      try {
        results[at] = await fn(items[at]);
      } catch {
        results[at] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(POOL, items.length) }, worker));
  return results;
}

const skipReason = (env) => {
  if (env.CI || env.GITHUB_ACTIONS) return "a hosted run keeps the committed lockfile";
  if (String(env.FRIDAY_OFFLINE || "").trim() === "1") return "offline";
  if (/^(0|off|false)$/i.test(String(env.FRIDAY_SETUP_UPDATE || "").trim()))
    return "updates are off";
  return "";
};

/**
 * Brings package-lock.json to the newest stable versions the ranges allow. Returns
 * `{ action: "skipped"|"reuse"|"update"|"unchecked"|"failed", behind: [{ name, from, to }] }`.
 * deps (tests): fetchJson(url), run(cmd, args, opts), ledger, now, log.
 */
async function refreshLock(root, { env = process.env, ...deps } = {}) {
  const log = deps.log || ((line) => console.log(line));
  const why = skipReason(env);
  if (why) return { action: "skipped", reason: why, behind: [] };
  const pkg = readJson(path.join(root, "package.json"));
  const lock = readJson(path.join(root, "package-lock.json"));
  if (!pkg || !lock || !lock.packages)
    return { action: "skipped", reason: "no lockfile", behind: [] };
  const ledger = deps.ledger || require("./setup-ledger.cjs");
  const now = deps.now === undefined ? Date.now() : deps.now;
  const runId = String(env.FRIDAY_RUN_ID || "").trim();
  const before = fingerprint(root);
  const item = ledger.readLedger({ root }).items[LEDGER_ID];
  const sameRun = Boolean(runId) && item && item.runId === runId;
  if (
    item &&
    item.version === before &&
    (item.state === "verified" || (item.state === "failed" && sameRun))
  ) {
    const age = now - Date.parse(item.checkedAt || "");
    if (
      sameRun ||
      (item.state === "verified" && Number.isFinite(age) && age >= 0 && age < WINDOW_MS)
    ) {
      return { action: "reuse", cached: true, behind: [] };
    }
  }
  const names = Object.entries(directDependencies(pkg));
  const fetchJson = deps.fetchJson || defaultFetchJson;
  const answers = await pooled(names, async ([name, range]) => {
    const newest = newestInRange(await fetchJson(registryUrl(name)), range);
    return newest ? { name, newest } : null;
  });
  const read = answers.filter(Boolean);
  const record = (action, newestText) =>
    ledger.setItem(
      LEDGER_ID,
      {
        state: "verified",
        stage: "node-deps",
        kind: "tool",
        version: fingerprint(root),
        action,
        newest: newestText,
        checkedAt: new Date(now).toISOString(),
        runId,
      },
      { root, now },
    );
  const failed = (reason) =>
    ledger.setItem(
      LEDGER_ID,
      { state: "failed", stage: "node-deps", kind: "tool", version: before, reason, runId },
      { root, now },
    );
  if (!read.length) {
    failed("the npm registry could not be read");
    log(
      `${PREFIX} npm packages: the newest versions were not re-checked (the npm registry could not be read); package-lock.json is used as it is`,
    );
    return { action: "unchecked", behind: [] };
  }
  const behind = [];
  for (const { name, newest } of read) {
    const have = lock.packages[`node_modules/${name}`]?.version;
    if (have && STABLE.test(have) && compare(newest, have) > 0)
      behind.push({ name, from: have, to: newest });
  }
  if (!behind.length) {
    record("reuse", `${read.length} packages`);
    return { action: "reuse", behind };
  }
  const shown = behind.slice(0, 6).map((b) => `${b.name} ${b.from} -> ${b.to}`);
  log(
    `${PREFIX} updating package-lock.json to the newest stable versions: ${shown.join(", ")}${behind.length > shown.length ? ` and ${behind.length - shown.length} more` : ""}`,
  );
  const run = deps.run || require("./win-spawn.cjs").spawnDirect;
  const result = run(
    "npm",
    ["update", "--package-lock-only", "--no-audit", "--no-fund", ...behind.map((b) => b.name)],
    { cwd: root, encoding: "utf8", timeout: 5 * 60_000 },
  );
  if (!result || result.status !== 0) {
    log(
      `${PREFIX} npm packages: the lockfile update failed (exit ${result && result.status}); package-lock.json is used as it is`,
    );
    failed("the lockfile update failed");
    return { action: "failed", behind };
  }
  record("update", `${read.length} packages`);
  return { action: "update", behind };
}

async function main(argv) {
  const at = argv.indexOf("--root");
  const root = at >= 0 && argv[at + 1] ? path.resolve(argv[at + 1]) : path.resolve(__dirname, "..");
  try {
    await refreshLock(root);
  } catch (error) {
    console.log(
      `${PREFIX} npm packages: the newest versions were not re-checked (${error && error.message ? error.message : error})`,
    );
  }
}

module.exports = { compare, satisfies, newestInRange, directDependencies, refreshLock, LEDGER_ID };

if (require.main === module) {
  main(process.argv.slice(2)).then(() => {
    process.exitCode = 0;
  });
}
