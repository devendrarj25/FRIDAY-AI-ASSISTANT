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
 *  - the registry is read from registry.npmjs.org, then the registry `npm config` names, then registry.npmmirror.com, two
 *    tries each; the check goes on with the packages that answered and only reports "not re-checked" when fewer than half did,
 *    with the real cause. A "failed" verdict is reused for ten minutes whatever the run id, so setup and the build agree.
 *  - `npm run update:root` on a folder with no .git (FRIDAY_RUN_BY=update) refreshes the lock the same way and says so without
 *    git wording; the ledger item records who asked (`by`: setup or update) and the first six names that moved (`moved`).
 *  - the BUILD never rewrites package-lock.json (FRIDAY_LOCK_READONLY=1, or FRIDAY_RUN_BY=build): it reports how far behind
 *    the file is, and only the owner's own `npm run setup` writes it (git then shows the tracked file as changed).
 *
 * `node scripts/npm-newest.cjs [--root DIR]` always exits 0: an unreachable registry or a failed update never stops setup.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const LEDGER_ID = "npm-direct-deps";
const WINDOW_MS = 6 * 60 * 60 * 1000;
const FAILED_WINDOW_MS = 10 * 60 * 1000;
const MIRRORS = ["https://registry.npmjs.org", "https://registry.npmmirror.com"];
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

/**
 * What the Python packages, the Electron binary and the packs that ship inside the EXE are made from: `py` (kernel/requirements*.txt,
 * kernel/pyproject.toml) and `packs` (config/wheelhouse.lock.json without its `checked` day, config/toolchain-versions.json,
 * config/toolchain-manifest.json) as short hashes, `python` (the python pins of config/toolchain-versions.json) as a short hash and `electron` (the version
 * package-lock.json names, "-" when unreadable).
 * The readiness record keeps them next to the package fingerprint, so a build that finds only the package files changed
 * re-stages the packs or reinstalls the Python packages only when their own inputs changed.
 */
const inputsFingerprint = (root) => {
  const read = (file) => {
    try {
      return fs.readFileSync(file);
    } catch {
      return "-";
    }
  };
  // The wheelhouse lock without its `checked` day: a daily PyPI read that moved only the day is no new input for the packs.
  // A file that is not a JSON object is hashed as it is.
  const withoutChecked = (body) => {
    try {
      const lock = JSON.parse(String(body));
      if (!lock || typeof lock !== "object" || Array.isArray(lock)) return body;
      const { checked: _day, ...rest } = lock;
      return JSON.stringify(rest);
    } catch {
      return body;
    }
  };
  const hashOf = (files, shape = {}) => {
    const hash = crypto.createHash("sha256");
    for (const file of files) {
      const name = path.basename(file);
      const body = read(file);
      hash.update(name).update(shape[name] && body !== "-" ? shape[name](body) : body);
    }
    return hash.digest("hex").slice(0, 16);
  };
  let requirements = [];
  try {
    requirements = fs
      .readdirSync(path.join(root, "kernel"))
      .filter((name) => /^requirements[^/]*\.txt$/.test(name))
      .sort()
      .map((name) => path.join(root, "kernel", name));
  } catch {
    requirements = [];
  }
  // The Python series the kernel environment is made for (the pins of config/toolchain-versions.json that name it) and the
  // Electron release package-lock.json names: a moved pin refreshes the venv or the binary even when an update already
  // re-recorded the package files (scripts/update-root.cjs).
  const pins = (() => {
    try {
      const versions = JSON.parse(read(path.join(root, "config", "toolchain-versions.json")));
      return JSON.stringify(
        ["pythonMinimum", "pythonPrefer", "pythonFallback", "pythonWheelProven"].map(
          (key) => versions[key] ?? null,
        ),
      );
    } catch {
      return "-";
    }
  })();
  const electron = (() => {
    try {
      const lock = JSON.parse(read(path.join(root, "package-lock.json")));
      return String(((lock.packages || {})["node_modules/electron"] || {}).version || "-");
    } catch {
      return "-";
    }
  })();
  return {
    python: crypto.createHash("sha256").update(pins).digest("hex").slice(0, 16),
    electron,
    py: hashOf([...requirements, path.join(root, "kernel", "pyproject.toml")]),
    packs: hashOf(
      ["wheelhouse.lock.json", "toolchain-versions.json", "toolchain-manifest.json"].map((name) =>
        path.join(root, "config", name),
      ),
      { "wheelhouse.lock.json": withoutChecked },
    ),
  };
};

const registryUrl = (name, base = MIRRORS[0]) =>
  `${String(base).replace(/\/+$/, "")}/${name.startsWith("@") ? name.replace("/", "%2F") : name}`;

/** The registries to ask, in order: the official one, the one `npm config` names, then the mirror. No duplicates. */
function registryBases(configured) {
  const out = [];
  for (const base of [MIRRORS[0], configured, MIRRORS[1]]) {
    const text = String(base || "")
      .trim()
      .replace(/\/+$/, "");
    if (/^https?:\/\//i.test(text) && !out.includes(text)) out.push(text);
  }
  return out;
}

/** The registry `npm config get registry` names ("" when npm cannot say). Asked once, never throws. */
async function configuredRegistry(env = process.env) {
  const given = env.npm_config_registry || env.NPM_CONFIG_REGISTRY;
  if (given) return String(given);
  try {
    // Async: a console spinner and an update lock's heartbeat go on while npm answers.
    const result = await require("./win-spawn.cjs").spawnAsync(
      "npm",
      ["config", "get", "registry"],
      {
        timeout: 15000,
      },
    );
    return result && result.status === 0 ? String(result.stdout || "").trim() : "";
  } catch {
    return "";
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errorText = (error) => String((error && error.message) || error || "unknown").slice(0, 160);

/**
 * One packument, from the first registry that answers: each registry twice (a short pause between), then the next. Throws
 * the last error only when every road failed. `sleep` and `ms` are for the tests.
 */
async function fetchPackument(name, { fetchJson, bases, sleep = pause, ms = 600 }) {
  let last = null;
  for (const base of bases) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await fetchJson(registryUrl(name, base));
      } catch (error) {
        last = error;
        if (attempt === 0) await sleep(ms);
      }
    }
  }
  throw last || new Error("no registry answered");
}

async function defaultFetchJson(url) {
  const { fetchCompat } = require("./electron-module.cjs").load("net-fetch.cjs");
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
  const readOnly =
    deps.readOnly === true ||
    String(env.FRIDAY_LOCK_READONLY || "").trim() === "1" ||
    String(env.FRIDAY_RUN_BY || "").trim() === "build";
  if (item && item.version === before && (item.state === "verified" || item.state === "failed")) {
    const age = now - Date.parse(item.at || item.checkedAt || "");
    const fresh = Number.isFinite(age) && age >= 0;
    // A failure that was a name not resolving is a resolver waking up, not a verdict on the registry: it is asked again.
    const dnsFailure =
      item.state === "failed" &&
      /ENOTFOUND|EAI_AGAIN|EAI_NODATA|getaddrinfo|could not be resolved/i.test(
        String(item.reason || ""),
      );
    // An answer is reused by the same run, by a verified one within six hours, and by a FAILED one within ten minutes
    // whatever the run id: setup and the build, minutes apart, then agree on what the registry said.
    if (
      !dnsFailure &&
      (sameRun ||
        (item.state === "verified" && fresh && age < WINDOW_MS) ||
        (item.state === "failed" && fresh && age < FAILED_WINDOW_MS))
    ) {
      return { action: "reuse", cached: true, behind: [] };
    }
  }
  const names = Object.entries(directDependencies(pkg));
  const fetchJson = deps.fetchJson || defaultFetchJson;
  const bases = registryBases(
    deps.configuredRegistry !== undefined
      ? deps.configuredRegistry
      : deps.fetchJson
        ? ""
        : await configuredRegistry(env),
  );
  const pauseMs = Number(env.FRIDAY_RETRY_PAUSE_MS);
  const retry = {
    fetchJson,
    bases,
    sleep: deps.sleep || pause,
    ms: Number.isFinite(pauseMs) && pauseMs >= 0 ? pauseMs : 600,
  };
  let lastError = "";
  const answers = await pooled(names, async ([name, range]) => {
    try {
      return { name, newest: newestInRange(await fetchPackument(name, retry), range) };
    } catch (error) {
      lastError = errorText(error);
      return null;
    }
  });
  // A package that answered counts even when no version inside its range is newer; one that did not answer does not.
  const read = answers.filter(Boolean);
  // Who asked: `npm run update:root` (FRIDAY_RUN_BY=update) or setup; the build never gets here with a write.
  const by = String(env.FRIDAY_RUN_BY || "").trim() === "update" ? "update" : "setup";
  const record = (action, newestText, moved = "") =>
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
        by,
        moved,
      },
      { root, now },
    );
  const failed = (reason) =>
    ledger.setItem(
      LEDGER_ID,
      { state: "failed", stage: "node-deps", kind: "tool", version: before, reason, runId },
      { root, now },
    );
  if (!read.length || read.length < names.length / 2) {
    const cause = lastError || "the npm registry did not answer";
    failed(`the npm registry could not be read (${cause})`);
    log(
      `${PREFIX} npm packages: the newest versions were not re-checked (the npm registry could not be read: ${cause}); package-lock.json is used as it is`,
    );
    return { action: "unchecked", behind: [] };
  }
  const behind = [];
  for (const { name, newest } of read) {
    const have = lock.packages[`node_modules/${name}`]?.version;
    if (newest && have && STABLE.test(have) && compare(newest, have) > 0)
      behind.push({ name, from: have, to: newest });
  }
  if (!behind.length) {
    record("reuse", `${read.length} packages`);
    return { action: "reuse", behind };
  }
  const shown = behind.slice(0, 6).map((b) => `${b.name} ${b.from} -> ${b.to}`);
  const moved = behind
    .slice(0, 6)
    .map((b) => `${b.name} ${b.from}->${b.to}`)
    .join(", ");
  const more = behind.length > shown.length ? ` and ${behind.length - shown.length} more` : "";
  if (readOnly) {
    // The build never writes the tracked lockfile: it says how far behind it is, and `npm run setup` brings it up. Nothing
    // is recorded, so a later setup still asks.
    log(
      `${PREFIX} package-lock.json is ${behind.length} version${behind.length === 1 ? "" : "s"} behind the newest (${shown.join(", ")}${more}); the build keeps it as it is, npm run setup updates it`,
    );
    return { action: "behind", readOnly: true, behind };
  }
  // The git advice belongs to a checkout; a folder from a downloaded archive has no .git to show a change in.
  const hasGit = deps.hasGit !== undefined ? deps.hasGit : fs.existsSync(path.join(root, ".git"));
  log(
    `${PREFIX} updating package-lock.json to the newest stable versions: ${shown.join(", ")}${more}${
      hasGit
        ? " (git will show package-lock.json as changed; that is expected: npm run update:root saves a copy in its snapshot and restores the committed file before it updates, and git checkout -- package-lock.json undoes it by hand)"
        : ""
    }`,
  );
  const run = deps.run || require("./win-spawn.cjs").spawnAsync;
  const result = await run(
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
  record("update", `${read.length} packages`, moved);
  return { action: "update", behind, moved, by };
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

module.exports = {
  fingerprint,
  inputsFingerprint,
  compare,
  satisfies,
  newestInRange,
  directDependencies,
  registryBases,
  fetchPackument,
  refreshLock,
  LEDGER_ID,
};

if (require.main === module) {
  main(process.argv.slice(2)).then(() => {
    process.exitCode = 0;
  });
}
