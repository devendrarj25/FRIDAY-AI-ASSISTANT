#!/usr/bin/env node
/**
 * Python fit: the newest Python series every kernel package can install on, read from PyPI at run time.
 *
 *   node scripts/python-fit.cjs [--json] [--offline]
 *
 * config/toolchain-versions.json names the candidate series (`pythonPrefer`, newest first), the floor
 * (`pythonMinimum`) and an offline answer (`pythonFallback`). Nothing there says which series is blocked. This script
 * reads the PyPI JSON of every package in kernel/requirements.txt and kernel/requirements-capabilities.txt, follows
 * their dependencies (the marker of a requirement is evaluated for the candidate and for Windows, so a line such as
 * `python_version < "3.14"` only counts on the series it holds for), and picks the newest candidate for which EVERY
 * package has a release that
 *   - allows that series (`requires_python`), and
 *   - installs without a compiler on win_amd64: a wheel built for it (or a stable-ABI or pure Python wheel), or a
 *     release that ships no wheel at all (an sdist-only release is pure Python, pip needs no C compiler for it).
 * The newest release is judged first. When it has no such file, python-fit does what pip does and judges the newest
 * older release (a yanked release and a prerelease are skipped) that still meets the specifier the kernel asks for
 * (`indic-transliteration>=2.3.110,<2.4` in a requirements file, or the one a dependent writes in `requires_dist`; a
 * name nobody constrains accepts any release). A package is a blocker only when no allowed release installs. The day onnxruntime or markitdown allows the next series, the answer moves to it by itself; no list holds it back.
 *
 * The answer is cached for 6 hours under `<root>/cache/python-fit.json` (the same cache folder as the pin resolver).
 * Offline, or when PyPI cannot be read, the last answer stays; with none, `pythonFallback` of the config is the
 * answer. Consumers read the answer through electron/toolchain-pack.cjs `versionPolicy` (`pythonPrefer` there is the
 * list of series the answer allows). The command always exits 0; `--json` prints one object.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const consoleTable = require("./console-table.cjs");
const capWatch = require("./cap-watch.cjs");
const { readCapped, DEFAULT_CAP_BYTES } = require("./capped-json.cjs");
const probes = require("./doctor-probes.cjs");
// A checkout has electron/ beside scripts/; the installed app keeps it inside app.asar (see scripts/electron-module.cjs).
const toolchainPack = require("./electron-module.cjs").load("toolchain-pack.cjs");

const ROOT = path.resolve(__dirname, "..");
const VERSIONS_FILE = path.join(ROOT, "config", "toolchain-versions.json");
const REQUIREMENT_FILES = ["kernel/requirements.txt", "kernel/requirements-capabilities.txt"];
const PYPI = "https://pypi.org/pypi";
const TTL_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 20000;
/**
 * One PyPI answer larger than this is refused. The JSON of zeroconf (the largest page of the kernel set, with every
 * release it lists) is about 9 MB today, so the cap leaves room to grow and still stops a runaway body.
 */
const MAX_BODY_BYTES = DEFAULT_CAP_BYTES;
/** One whole fit (every request, every series) stops here and answers from the last good result or the fallback. */
const DEADLINE_MS = 120000;
/**
 * The one Windows platform every series is judged for: the 64-bit x86 build (wheel tag win_amd64). Setup installs and
 * accepts only that build (scripts/python-runtime.cjs WINDOWS_PYTHON_PLATFORM, the sysconfig spelling win-amd64), also on
 * Windows on ARM, where it runs under the x64 emulation; a 32-bit or native ARM64 Python is never chosen.
 */
const PLATFORM = "win_amd64";
const SCHEMA = 1;
const POOL = 8;
/** A dependency graph larger than this is a mistake (a loop of names), not a kernel. */
const MAX_PACKAGES = 600;

const normalizeName = (name) =>
  String(name || "")
    .toLowerCase()
    .replace(/[-_.]+/g, "-");
const minorOf = (version) =>
  String(version || "")
    .split(".")
    .slice(0, 2)
    .join(".");
const tagOf = (minor) => `cp${String(minor).replace(".", "")}`;

/* ------------------------------------------------------------------ requirements */

/**
 * One PEP 508 text (`name[extra]>=1.0; marker` or the `requires_dist` form `name (>=1.0) ; marker`) as
 * { name, extras, marker, spec }, or null for a comment or an option line. `spec` is the version specifier (`>=1.0,<2`),
 * empty when there is none (or for a direct URL reference).
 */
function parseLine(text) {
  const line = String(text || "")
    .replace(/\s#.*$/, "")
    .trim();
  if (!line || line.startsWith("#") || line.startsWith("-")) return null;
  const at = line.indexOf(";");
  const head = (at < 0 ? line : line.slice(0, at)).trim();
  const marker = at < 0 ? "" : line.slice(at + 1).trim();
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[([^\]]*)\])?/.exec(head);
  if (!m) return null;
  const rest = head
    .slice(m[0].length)
    .replace(/^\s*\(/, "")
    .replace(/\)\s*$/, "")
    .trim();
  const spec = rest.startsWith("@") ? "" : rest.replace(/\s+/g, "");
  const extras = (m[2] || "")
    .split(",")
    .map((extra) => normalizeName(extra))
    .filter(Boolean);
  return { name: normalizeName(m[1]), extras, marker, spec };
}

/**
 * Whether a marker holds for `minor` on Windows. A term `extra == "x"` is true only when x was asked for (the
 * requirement named that extra); every other variable goes through the doctor's marker reader.
 */
function markerHolds(marker, minor, extras = []) {
  let text = String(marker || "");
  if (!text.trim()) return true;
  text = text.replace(/extra\s*==\s*["']([^"']*)["']/g, (_, name) =>
    extras.includes(normalizeName(name)) ? 'os_name == "nt"' : 'os_name == "posix"',
  );
  return probes.markerApplies(text, { platform: "win32", pythonVersion: `${minor}.0` });
}

/** The packages the kernel requirement files name, as parsed lines (a marker kept: it is read per series). */
function readRequirements(root = ROOT, files = REQUIREMENT_FILES) {
  const out = [];
  for (const file of files) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    for (const raw of text.split(/\r?\n/)) {
      const parsed = parseLine(raw);
      if (parsed) out.push({ ...parsed, line: raw.trim(), file });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ one package against one series */

/** Why one release (its `requires_python` and files) cannot install on `minor` for Windows x64, or "" when it can. */
function releaseReason(label, range, files, minor) {
  if (range && !capWatch.satisfies(minor, range))
    return `${label} requires Python ${range}, not ${minor}`;
  const wheels = files.filter((file) => String(file.filename || "").endsWith(".whl"));
  if (!wheels.length) return "";
  const tag = tagOf(minor);
  return wheels.some((file) => capWatch.wheelServes(file.filename, tag, PLATFORM))
    ? ""
    : `${label} has no ${tag} ${PLATFORM} wheel`;
}

/** A PEP 440 prerelease or development release (`1.0rc1`, `2.0.dev3`): pip skips it unless nothing else is asked for. */
const isPreRelease = (version) =>
  /\d(?:a|b|c|rc|alpha|beta|pre|preview)\d*$|\.?dev\d*/i.test(String(version || ""));

/** Numeric order of two release numbers (`2.3.117` after `2.3.99`); a label such as `post1` counts as 0. */
function versionOrder(a, b) {
  const x = String(a).split(".");
  const y = String(b).split(".");
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The older releases of a PyPI JSON answer that pip could still pick, newest first: not the newest itself, no
 * prerelease, no yanked file, at least one file, and the version meets `spec` (the specifier of the requirement).
 */
function olderReleases(doc, spec) {
  const newest = String(doc?.info?.version || "");
  const table = doc?.releases && typeof doc.releases === "object" ? doc.releases : {};
  return Object.keys(table)
    .filter((version) => version !== newest && !isPreRelease(version))
    .filter((version) => capWatch.satisfies(version, spec))
    .sort((a, b) => versionOrder(b, a))
    .map((version) => {
      const files = (Array.isArray(table[version]) ? table[version] : []).filter(
        (file) => file && !file.yanked,
      );
      return { version, files };
    })
    .filter((release) => release.files.length);
}

/**
 * Why package `doc` (a PyPI JSON answer) cannot install on `minor` for Windows x64, or "" when it can. The newest
 * release is judged first; when it cannot install, the newest older release that meets `spec` is (pip skips a file it
 * cannot use and takes the release before it), so a newest release that ships only a Linux wheel does not block a
 * series an older release serves. The reason names the newest release.
 */
function blockReason(doc, minor, spec = "") {
  const info = doc?.info || {};
  const name = info.name || "package";
  const files = Array.isArray(doc?.urls) ? doc.urls : [];
  const newest = releaseReason(
    `${name} ${info.version || ""}`.trim(),
    String(info.requires_python || ""),
    files,
    minor,
  );
  if (!newest) return "";
  for (const release of olderReleases(doc, spec)) {
    const range = String(release.files.find((file) => file.requires_python)?.requires_python || "");
    if (!releaseReason(`${name} ${release.version}`, range, release.files, minor)) return "";
  }
  return newest;
}

/* ------------------------------------------------------------------ the whole fit */

/**
 * Every blocker of one series: walk the requirements and their dependencies and collect what cannot install.
 * `getDoc(name)` returns the PyPI JSON (or null for an unknown package) and throws when PyPI cannot be read.
 */
async function blockersOf(minor, requirements, getDoc, { optional = new Set() } = {}) {
  const seen = new Map();
  const judged = [];
  let queue = requirements
    .filter((req) => markerHolds(req.marker, minor))
    .map((req) => ({ name: req.name, extras: req.extras, spec: req.spec }));
  while (queue.length) {
    const batch = [];
    for (const item of queue) {
      const known = seen.get(item.name);
      if (known) {
        for (const extra of item.extras) known.extras.add(extra);
        if (item.spec) known.specs.add(item.spec);
        continue;
      }
      seen.set(item.name, {
        extras: new Set(item.extras),
        specs: new Set(item.spec ? [item.spec] : []),
      });
      batch.push(item.name);
      if (seen.size > MAX_PACKAGES) throw new Error("the dependency graph is too large");
    }
    queue = [];
    const docs = await Promise.all(batch.map((name) => getDoc(name)));
    batch.forEach((name, index) => {
      const doc = docs[index];
      const entry = seen.get(name);
      if (optional.has(name)) return;
      judged.push({ name, doc, entry });
      if (!doc) return;
      for (const line of doc.info?.requires_dist || []) {
        const dep = parseLine(line);
        if (!dep || !markerHolds(dep.marker, minor, [...entry.extras])) continue;
        queue.push({ name: dep.name, extras: dep.extras, spec: dep.spec });
      }
    });
  }
  // Judged once the graph is walked, so every specifier a dependent wrote for a package is known.
  const blockers = [];
  for (const { name, doc, entry } of judged) {
    if (!doc) {
      blockers.push({ package: name, version: "", why: `${name} is not on PyPI` });
      continue;
    }
    const why = blockReason(doc, minor, [...entry.specs].join(","));
    if (why) blockers.push({ package: name, version: String(doc.info?.version || ""), why });
  }
  return blockers;
}

function readVersions(file = VERSIONS_FILE) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

/** The candidate series of the config, newest first, none below the floor (the one rule every reader shares). */
function candidatesOf(versions) {
  return toolchainPack.candidateSeries(versions);
}

function fallbackOf(versions, candidates) {
  const wanted = String(versions.pythonFallback || "");
  if (/^3\.\d+$/.test(wanted)) return wanted;
  return candidates[candidates.length - 1] || minorOf(versions.pythonMinimum || "3.12");
}

const inputsKey = (candidates, requirements, optional) =>
  crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        candidates,
        requirements.map((req) => req.line).sort(),
        [...optional].sort(),
      ]),
    )
    .digest("hex")
    .slice(0, 16);

/** The one-line reason a series is not the answer: `python-fit chose 3.14 because onnxruntime ... blocks 3.15`. */
function explain(answer) {
  const above = Object.keys(answer.blockers || {});
  if (!above.length && answer.source === "cache")
    return `python-fit chose ${answer.minor} (kept answer; --force reads PyPI again and lists what blocks a newer series).`;
  if (!above.length)
    return `python-fit chose ${answer.minor}: no newer candidate series is listed.`;
  const parts = above.map((minor) => {
    const list = answer.blockers[minor];
    const shown = list
      .slice(0, 6)
      .map((b) => b.why)
      .join("; ");
    return `${minor}: ${shown}${list.length > 6 ? `; and ${list.length - 6} more` : ""}`;
  });
  return `python-fit chose ${answer.minor} because ${parts.join(" | ")}`;
}

/**
 * The newest series every package fits.
 * input: { root?, versions?, requirements?, getJson?, fetch?, offline?, now?, ttlMs?, force? }
 * Returns { schema, minor, candidates, blockers: { "3.15": [{ package, version, why }] }, source, checkedAt, notice }.
 * `source` is "network" (read now), "cache" (an answer younger than the TTL, or the last one while offline), or
 * "fallback" (nothing could be read and no answer was kept). Never throws.
 */
async function fit(input = {}) {
  const versions = input.versions || readVersions();
  const candidates = candidatesOf(versions);
  const fallback = fallbackOf(versions, candidates);
  const requirements = input.requirements || readRequirements();
  const optional = new Set((versions.pythonFitOptional || []).map(normalizeName));
  const key = inputsKey(candidates, requirements, optional);
  const now = (input.now || Date.now)();
  // The same validation every reader uses (electron/toolchain-pack.cjs validFit): schema, a candidate series, a date, an inputs key.
  const kept = input.root ? toolchainPack.readFit(input.root, candidates) : null;
  const keptOk = !!kept;
  const answerOf = (minor, source, extra = {}) => ({
    schema: SCHEMA,
    minor,
    candidates,
    blockers: {},
    source,
    checkedAt: new Date(now).toISOString(),
    inputs: key,
    notice: null,
    ...extra,
  });

  // A kept file is data: only its validated series, date and inputs key are taken. Its blockers and notice are never
  // read back (a crafted one would crash `explain` or print its own text), so a cached answer lists no blockers.
  const fromKept = (extra = {}) =>
    answerOf(kept.minor, "cache", {
      checkedAt: new Date(Date.parse(kept.checkedAt)).toISOString(),
      inputs: kept.inputs,
      ...extra,
    });
  if (keptOk && !input.force) {
    const age = now - Date.parse(kept.checkedAt || "");
    const ttl = Number.isFinite(input.ttlMs) ? input.ttlMs : TTL_MS;
    if (kept.inputs === key && age >= 0 && age < ttl) return fromKept();
  }
  // A kept answer is reused only for the requirements it was cut for: after a change of kernel/requirements*.txt it
  // proves nothing, so the configured fallback answers (with the reason) until PyPI can be read.
  const stale = (why) => {
    if (keptOk && kept.inputs === key)
      return fromKept({ notice: `Python series not re-checked (${why})` });
    const reason = keptOk ? `${why}; the requirements changed since the kept answer` : why;
    return answerOf(fallback, "fallback", {
      notice: `Python series not checked (${reason}); ${fallback} is the configured fallback`,
    });
  };
  if (input.offline) return stale("offline");

  const fetchFn = input.fetch || globalThis.fetch;
  const maxBody = Number.isFinite(input.maxBodyBytes) ? input.maxBodyBytes : MAX_BODY_BYTES;
  const deadlineMs = Number.isFinite(input.deadlineMs) ? input.deadlineMs : DEADLINE_MS;
  const stop = new AbortController();
  const requestSignal = () =>
    typeof AbortSignal !== "undefined" && AbortSignal.any && AbortSignal.timeout
      ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), stop.signal])
      : stop.signal;
  const getJson =
    input.getJson ||
    (async (url) => {
      const res = await fetchFn(url, {
        headers: { accept: "application/json" },
        signal: requestSignal(),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      return readCapped(res, maxBody, url);
    });
  const docs = new Map();
  let active = 0;
  const waiting = [];
  const slot = () =>
    new Promise((resolve) => {
      const go = () => {
        active += 1;
        resolve();
      };
      if (active < POOL) go();
      else waiting.push(go);
    });
  const release = () => {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  };
  const getDoc = (name) => {
    if (!docs.has(name)) {
      docs.set(
        name,
        (async () => {
          await slot();
          try {
            return await getJson(`${PYPI}/${encodeURIComponent(name)}/json`);
          } finally {
            release();
          }
        })(),
      );
    }
    return docs.get(name);
  };

  let timer = null;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      stop.abort();
      reject(new Error(`the fit passed its deadline of ${Math.round(deadlineMs / 1000)} s`));
    }, deadlineMs);
    if (timer.unref) timer.unref();
  });
  const work = (async () => {
    const blockers = {};
    let chosen = "";
    for (const minor of candidates) {
      const found = await blockersOf(minor, requirements, getDoc, { optional });
      if (!found.length) {
        chosen = minor;
        break;
      }
      blockers[minor] = found;
    }
    return { chosen, blockers };
  })();
  work.catch(() => {});
  try {
    const { chosen, blockers } = await Promise.race([work, expired]);
    if (!chosen) return stale("no candidate series fits every package");
    return answerOf(chosen, "network", { blockers });
  } catch (error) {
    return stale(`PyPI could not be read: ${String((error && error.message) || error)}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Writes the answer under `<root>/cache`; a failure is a notice, never an error. */
function save(root, answer) {
  if (!root || !answer || answer.source !== "network") return false;
  try {
    const file = toolchainPack.fitFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(answer, null, 2)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

/** `fit` and then the cache write: what a build step or setup calls. */
async function resolve(input = {}) {
  const answer = await fit(input);
  if (input.root) save(input.root, answer);
  return answer;
}

/* ------------------------------------------------------------------ command */

function defaultRoot(env = process.env) {
  return toolchainPack.defaultRoot(env);
}

async function run({
  argv = [],
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  write = (text) => process.stdout.write(text),
  root = defaultRoot(env),
} = {}) {
  const json = argv.includes("--json");
  const answer = await resolve({
    root,
    fetch: fetchFn,
    offline: argv.includes("--offline"),
    force: argv.includes("--force"),
  });
  if (json) {
    write(`${JSON.stringify(answer, null, 2)}\n`);
    return 0;
  }
  const width = consoleTable.lineWidth(env, null);
  const lines = [`Python ${answer.minor} (${answer.source}): ${explain(answer)}`];
  if (answer.notice) lines.push(`NOTICE: ${answer.notice}`);
  write(`${lines.map((line) => consoleTable.say(line, { width })).join("\n")}\n`);
  return 0;
}

module.exports = {
  PLATFORM,
  REQUIREMENT_FILES,
  TTL_MS,
  MAX_BODY_BYTES,
  DEADLINE_MS,
  readCapped,
  parseLine,
  markerHolds,
  readRequirements,
  blockReason,
  blockersOf,
  candidatesOf,
  explain,
  fit,
  save,
  resolve,
  run,
};

if (require.main === module) {
  run({ argv: process.argv.slice(2) }).then(
    () => process.exit(0),
    (error) => {
      process.stdout.write(
        `${consoleTable.say(`NOTICE: python-fit stopped (${String((error && error.message) || error)}).`)}\n`,
      );
      process.exit(0);
    },
  );
}
