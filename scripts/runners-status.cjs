#!/usr/bin/env node
// FRIDAY - where do the local runners (llama.cpp, the main one, then Ollama, ...) stand against the newest official release?
//
// config/local-runners.json keeps the CHOICE of each runner and a `source` (where its newest release is read from).
// Nothing is pinned: the official source is asked (electron/pin-resolver.cjs through electron/engine-install.cjs
// `resolveRunner`) once a day per runner, on the day stamps setup uses (scripts/update-policy.cjs: topics llamacpp,
// ollama, runner:<id>; FRIDAY_SETUP_UPDATE=1, FRIDAY_FORCE=1 or FRIDAY_DOCTOR_FULL=1 ask now). A copy that is already the
// newest is reused without a download, an older one is updated with a health check and a rollback. Within the day the
// stored answer is shown with no network. An unreachable source is "unknown", never a failure. The newest llama.cpp is
// used: the once-a-day check alone decides by default; the owner may hold a working build for a number of days from its
// install with FRIDAY_LLAMACPP_UPDATE_DAYS (`llamaUpdateHold`), as setup and the build do.
//
//   node scripts/runners-status.cjs            -> print the table (exit 0)
//   node scripts/runners-status.cjs --strict   -> exit 1 when any runner is behind
//   node scripts/runners-status.cjs --json     -> rows { id, installed, latest, action, state }
//   node scripts/runners-status.cjs --line     -> one informational line (Doctor)
//   node scripts/runners-status.cjs --update   -> update each installed runner that is behind (rollback on a failed
//                                                 health check), states UPDATED / KEPT / FAILED; exit 0 when nothing
//                                                 was rolled back, exit 1 (the cause first on stderr) when an update
//                                                 was rolled back or failed: Doctor shows that as a NOTICE row. A release
//                                                 that was rolled back here is not tried again until a newer one appears
//                                                 (FRIDAY_FORCE=1 tries it again), and a repair's FRIDAY_STEP_DEADLINE_MS
//                                                 caps the update so the step is never killed in the middle of a swap
"use strict";
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();

const path = require("node:path");
const { lineWidth } = require("./console-table.cjs");

const load = (name) => require("./electron-module.cjs").load(name);

/** "b12230" -> [12230], "v0.40.15" -> [0, 40, 15]. Anything else (an rc, a date) has no comparable number. */
function tagNumbers(tag) {
  const match = /^[vb]?(\d+(?:\.\d+)*)$/i.exec(String(tag || "").trim());
  return match ? match[1].split(".").map(Number) : null;
}

/** -1 older, 0 same, 1 newer, null when either tag cannot be compared. */
function compareTags(a, b) {
  const left = tagNumbers(a);
  const right = tagNumbers(b);
  if (!left || !right) return null;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** current, behind, unknown (offline or an uncomparable tag). */
function classify(installed, newest) {
  if (!newest) return "unknown";
  const order = compareTags(installed, newest);
  if (order === null) return "unknown";
  return order < 0 ? "behind" : "current";
}

/** A Response-like for the chain from a fetch answer that only offers `json()`. */
function chainResponse(response) {
  if (typeof response?.text === "function") return response;
  return {
    status: Number(response?.status) || (response?.ok ? 200 : 0),
    ok: response?.ok !== false && Boolean(response),
    headers: response?.headers || { get: () => null },
    text: async () => JSON.stringify(await response.json()),
  };
}

/**
 * The newest release tag of a repository, or null. It asks the one source chain (the API, then the public feed, then
 * the last stored answer under FRIDAY_ROOT), so a rate limit or a blocked host does not hide it.
 */
async function newestTag(repo, options = {}) {
  return (await newestRelease(repo, options)).tag;
}

/** The newest release as `{ tag, publishedAt }` (both null when unreadable); same source chain as `newestTag`. */
async function newestRelease(
  repo,
  { fetchImpl = fetch, timeoutMs = 8000, store = null, root } = {},
) {
  try {
    const vendor = require("./electron-module.cjs").load("vendor-sources.cjs");
    const dir = root || process.env.FRIDAY_ROOT;
    const got = await vendor.resolveLatest(
      `release:${repo}`,
      vendor.chainFor({ latest: { kind: "github", ref: repo } }),
      {
        fetchImpl: async (url, init) =>
          chainResponse(
            await fetchImpl(url, {
              ...init,
              headers: { ...init?.headers, "user-agent": "friday-runners-status" },
            }),
          ),
        store: store || (dir ? vendor.storeFor(dir) : null),
        timeoutMs,
      },
    );
    const tag = got.ok && typeof got.tag === "string" && got.tag ? got.tag : null;
    return { tag, publishedAt: tag && got.publishedAt ? String(got.publishedAt) : null };
  } catch {
    return { tag: null, publishedAt: null };
  }
}

/** The data folder of this PC, or "" (then nothing is read from or stored in it). */
function defaultRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return String(process.env.FRIDAY_ROOT || "");
  }
}

/**
 * The runner versions found on this PC, `{ ollama: "v0.40.19", llamacpp: "b13040" }`: Ollama through the one detection
 * the app uses (electron/local-library.cjs findInstalledOllama: PATH, then its standard folders, `ollama --version`), at
 * most 3 s per call, and the llama.cpp build of the engine folder under `root`. Best effort: a missing runner, a slow
 * answer or any error leaves the id out, and never raises a fault. `find` is injectable for tests.
 */
function detectInstalled({ env = process.env, find, timeoutMs = 3000, root } = {}) {
  const found = {};
  try {
    const library = load("local-library.cjs");
    const finder = find || library.findInstalledOllama;
    const hit = finder({
      env,
      version: (file) => {
        const { execFileSync } = require("node:child_process");
        try {
          return library.ollamaClientVersion(
            execFileSync(file, ["--version"], {
              encoding: "utf8",
              timeout: timeoutMs,
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
            }),
          );
        } catch (err) {
          return library.ollamaClientVersion(`${err?.stdout || ""}${err?.stderr || ""}`);
        }
      },
    });
    if (hit && hit.version) found.ollama = `v${hit.version}`;
  } catch {
    /* no Ollama found */
  }
  try {
    // FRIDAY's own engine folder (<root>\runtime\engines\llama.cpp\b13023-cuda-13.5\llama-server.exe): the root is the
    // caller's, FRIDAY_ROOT, or the data folder this PC uses (Doctor runs this without FRIDAY_ROOT in its environment).
    const base = root || env.FRIDAY_ROOT || defaultRoot();
    if (base) {
      const engines = load("engine-install.cjs");
      const cpp = engines.detectEngine(base, engines.ENGINES["llama.cpp"]);
      // The folder is named `<b-tag>-<backend>-<runtime>`; the release it holds is the b-tag alone.
      const named = cpp.installed ? /^b\d+/i.exec(String(cpp.tag || "")) : null;
      if (cpp.installed && cpp.tag) found.llamacpp = named ? named[0] : String(cpp.tag);
    }
  } catch {
    /* no llama.cpp found */
  }
  return found;
}

/** The runners that name a `source`: the ones that have a newest release to ask. */
function sourcedRunners(config) {
  return (config?.runners || [])
    .filter((row) => row?.id && row.source)
    .map((row) => ({ id: row.id, name: row.name || row.id }));
}

const plain = (v) => String(v ?? "").replace(/^[vb](?=\d)/i, "");

/**
 * One row per runner with a source: `{ id, name, installed, latest, action, state }` (+ `notice`, `digestSource`).
 * `options.installed` maps a runner id to the version found on this PC, `options.resolve(id, opts)` is injectable (the
 * default is `resolveRunner`), `options.fetchImpl` and `options.root` reach the resolver. Never throws.
 */
async function report(config, options = {}) {
  const engines = options.resolve ? null : load("engine-install.cjs");
  const resolve = options.resolve || engines.resolveRunner;
  const root = options.root !== undefined ? options.root : defaultRoot();
  const env = options.env || process.env;
  const policy = cadenceOf(options, env);
  const rows = [];
  for (const runner of sourcedRunners(config)) {
    const installed = options.installed?.[runner.id] ? String(options.installed[runner.id]) : null;
    // An installed runner is compared with the newest release once a day (the topic setup and Doctor share): within the
    // day the stored answer is shown, with no network, and the update waits for the next check.
    const waits = installed ? checkedToday(runner.id, root, env, policy) : null;
    if (waits) {
      const latest = waits.stored ? waits.stored.tag || waits.stored.version || null : null;
      rows.push({
        id: runner.id,
        name: runner.name,
        installed,
        latest,
        action: "none",
        state: classify(installed, latest),
        cached: true,
        checked: waits.text,
      });
      continue;
    }
    let out;
    try {
      out = await resolve(runner.id, {
        root,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.offline !== undefined ? { offline: options.offline } : {}),
        installed: installed ? { version: plain(installed) } : null,
      });
    } catch (error) {
      out = { ok: false, reason: String(error?.message || error), action: "none" };
    }
    const latest = out.ok ? out.tag || out.version || null : null;
    // A real answer is the day's check of this runner (a stored or offline answer is not). A report alone (the build's
    // line, Doctor's line while the update waits for mains power) marks only a runner that is current: one that is behind
    // is left due, so the next update run acts on it instead of keeping it for a day it never compared.
    if (
      policy &&
      installed &&
      out.ok &&
      !out.offline &&
      (options.marksBehind || classify(installed, latest) !== "behind")
    )
      try {
        policy.api.markChecked(topicOf(runner.id), policy.opts);
      } catch {
        /* without a stamp the next run simply asks again */
      }
    rows.push({
      id: runner.id,
      name: runner.name,
      installed,
      latest,
      action: out.ok ? out.action : "none",
      state: installed ? classify(installed, latest) : latest ? "absent" : "unknown",
      ...(out.notice ? { notice: out.notice } : {}),
      ...(out.digestSource ? { digestSource: out.digestSource } : {}),
    });
  }
  return rows;
}

/** The update-policy topic of a runner: the one llama.cpp and Ollama topics setup uses, else `runner:<id>`. */
const topicOf = (id) => (id === "llamacpp" || id === "ollama" ? id : `runner:${id}`);

/**
 * The once-a-day cadence of scripts/update-policy.cjs, or null when it does not apply: a call without `options.cadence`
 * (the command line sets it; a caller of `report` or `runUpdate` asks for it) and every mode but "daily"
 * (FRIDAY_SETUP_UPDATE=1 checks now; off, CI and offline keep their own rules). `options.cadence` may carry
 * `{ root, now }`: the folder of the stamp file (default: this checkout, as setup) and the clock.
 */
function cadenceOf(options, env) {
  if (!options.cadence) return null;
  const api = require("./update-policy.cjs");
  if (api.mode(env) !== "daily") return null;
  const own = options.cadence && typeof options.cadence === "object" ? options.cadence : {};
  return {
    api,
    opts: { env, ...(own.root ? { root: own.root } : {}), ...(own.now ? { now: own.now } : {}) },
  };
}

/** "45 min" / "3 h". */
const agoText = (ms) =>
  ms >= 3_600_000
    ? `${Math.round(ms / 3_600_000)} h`
    : `${Math.max(1, Math.round(ms / 60_000))} min`;

const DAY_MS = 24 * 3_600_000;

/**
 * The default hold of a working llama.cpp build before a newer release replaces it: none. The newest llama.cpp is used and
 * the once-a-day check (update-policy topic llamacpp) is the only cadence (FRIDAY_STATE.md, Version policy).
 */
const LLAMA_UPDATE_DAYS = 0;

/**
 * The days a working llama.cpp build is kept (FRIDAY_LLAMACPP_UPDATE_DAYS, the owner's opt-in: a number of days; 0,
 * anything else, or nothing is LLAMA_UPDATE_DAYS, the once-a-day check alone).
 */
function llamaUpdateDays(env = process.env) {
  const raw = String(env.FRIDAY_LLAMACPP_UPDATE_DAYS ?? "").trim();
  const n = raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 365) : LLAMA_UPDATE_DAYS;
}

/** "45 min" / "3 h" / "2 days" for an age in milliseconds. */
const spanWords = (ms) =>
  ms >= 2 * DAY_MS
    ? `${Math.round(ms / DAY_MS)} days`
    : ms >= 3_600_000
      ? `${Math.round(ms / 3_600_000)} h`
      : `${Math.max(1, Math.round(ms / 60_000))} min`;

/**
 * The owner's opt-in hold: with FRIDAY_LLAMACPP_UPDATE_DAYS set to a number of days, a llama.cpp build that is here and
 * starts is replaced by a newer release at most once every that many days, counted from when it was installed (its
 * marker's `installedAt`). By default there is no hold (LLAMA_UPDATE_DAYS is 0): the newest release is used, checked once
 * a day. Setup, Doctor and the build read this one rule (update-policy topic llamacpp). `{ days, ageMs, waitMs, text }`
 * while the build is younger than the hold, else null: no hold set, no build, a build that does not start (a repair
 * installs at once), no install time, a forced run (FRIDAY_SETUP_UPDATE=1, FRIDAY_FORCE=1 or FRIDAY_DOCTOR_FULL=1) or
 * updates switched off (their own rule). A backend upgrade is a planned install and never asks this. Never throws.
 */
function llamaUpdateHold(root, { env = process.env, now = Date.now(), build } = {}) {
  try {
    if (require("./update-policy.cjs").mode(env) !== "daily") return null;
    if (
      String(env.FRIDAY_FORCE || "").trim() === "1" ||
      String(env.FRIDAY_DOCTOR_FULL || "").trim() === "1"
    )
      return null;
    const days = llamaUpdateDays(env);
    if (!(days > 0) || !root) return null;
    const have = build !== undefined ? build : load("llama-runtime.cjs").installedBuild(root);
    const at = Number(have?.installedAt);
    if (!have?.trusted || !Number.isFinite(at) || at <= 0) return null;
    const ageMs = now - at;
    const keepMs = days * DAY_MS;
    if (ageMs < 0 || ageMs >= keepMs) return null;
    const waitMs = keepMs - ageMs;
    return {
      days,
      ageMs,
      waitMs,
      text: `installed ${spanWords(ageMs)} ago and starts; FRIDAY_LLAMACPP_UPDATE_DAYS=${days} keeps a working build ${days} day${days === 1 ? "" : "s"}, the next check is in ${spanWords(waitMs)} (FRIDAY_SETUP_UPDATE=1 or FRIDAY_FORCE=1 checks now)`,
    };
  } catch {
    return null;
  }
}

/**
 * `{ text, stored }` when runner `id` was already compared with the newest release today (FRIDAY_FORCE=1 or
 * FRIDAY_DOCTOR_FULL=1 ask again), or, for llama.cpp, when the owner set a hold and the working build is younger than it
 * (`llamaUpdateHold`), else null. `stored` is the resolver's last answer, read with no network.
 */
function checkedToday(id, root, env, policy) {
  if (!policy) return null;
  if (
    String(env.FRIDAY_FORCE || "").trim() === "1" ||
    String(env.FRIDAY_DOCTOR_FULL || "").trim() === "1"
  )
    return null;
  const storedAnswer = () => {
    try {
      return load("pin-resolver.cjs").readResolved(id, root ? { root } : {});
    } catch {
      return null;
    }
  };
  if (id === "llamacpp") {
    const hold = llamaUpdateHold(root, { env, now: policy.opts.now || Date.now() });
    if (hold) return { text: hold.text, stored: storedAnswer() };
  }
  try {
    if (policy.api.due(topicOf(id), policy.opts)) return null;
    let at = NaN;
    try {
      at = Date.parse(
        JSON.parse(require("node:fs").readFileSync(policy.api.stampFile(policy.opts.root), "utf8"))[
          topicOf(id)
        ],
      );
    } catch {
      /* the age is a courtesy */
    }
    const now = policy.opts.now || Date.now();
    let stored = null;
    try {
      stored = load("pin-resolver.cjs").readResolved(id, root ? { root } : {});
    } catch {
      stored = null;
    }
    return {
      text: `checked ${Number.isFinite(at) ? `${agoText(Math.max(0, now - at))} ago` : "today"}; the next check is after 24 h (FRIDAY_FORCE=1 checks now)`,
      stored,
    };
  } catch {
    return null;
  }
}

/**
 * `text` as lines of at most `width` columns (a continuation hangs `hang` columns in; the spacing inside a line stays).
 * No width: the text as it is, one line.
 */
function fitTo(text, width, hang) {
  if (!(Number(width) > 0)) return [text];
  return require("./setup-notices.cjs").wrap(text, Number(width), hang);
}

function format(rows, { width } = {}) {
  const lines = fitTo(
    "Local runners (config/local-runners.json choice, newest release read from the source)",
    width,
    2,
  );
  for (const row of rows) {
    const note =
      row.state === "behind"
        ? `${row.latest} is newer: node scripts/runners-status.cjs --update installs it with a health check`
        : row.state === "current"
          ? "the newest release"
          : row.state === "absent"
            ? `not installed (newest ${row.latest})`
            : "newest release could not be read (offline, rate limit or an uncomparable tag)";
    lines.push(
      ...fitTo(
        `  ${row.state.toUpperCase().padEnd(8)} ${String(row.name).padEnd(12)} ${String(row.installed || "-").padEnd(10)} ${note}`,
        width,
        11,
      ),
    );
    if (row.notice) lines.push(...fitTo(`           ${row.notice}`, width, 11));
    if (row.cached) lines.push(...fitTo(`           ${row.checked}`, width, 11));
  }
  return lines.join("\n");
}

/**
 * One informational line for `npm run doctor` (step 10): every runner with what is installed and the newest release.
 * A runner that is behind is never a fault; the detail rows are `format` (FRIDAY_VERBOSE=1 or this script on its own).
 */
function oneLine(rows, { width } = {}) {
  if (!rows.length) return "Local runners: none to compare (informational)";
  const parts = rows.map((row) => {
    const label = `${row.name} ${row.installed ? `${row.installed} installed` : "not installed"}`;
    // Compared today already: what that check saw (the stored answer, when one is kept), and when.
    if (row.cached) {
      const when = String(row.checked).split(";")[0];
      if (row.state === "behind") return `${label} (newer ${row.latest}; ${when})`;
      if (row.state === "current") return `${label} (current; ${when})`;
      return `${label} (${when})`;
    }
    if (row.state === "behind") return `${label} (newer ${row.latest})`;
    if (row.state === "current") return `${label} (current)`;
    if (row.state === "absent") return `${label} (newest ${row.latest})`;
    return `${label} (newest not read)`;
  });
  return fitTo(`Local runners (informational, never a fault): ${parts.join(", ")}`, width, 2).join(
    "\n",
  );
}

/* ------------------------------------------------------------------ --update */

/** Runners this script can replace by itself; the others are updated from their own app. */
const AUTO_UPDATE = new Set(["ollama", "llamacpp"]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What setup measured about this PC (its GPU and driver), or null when there is no record that still fits this PC. */
function pcFacts(root) {
  try {
    return require("./prefetch-models.cjs").readPcRecord(root, process.env)?.facts ?? null;
  } catch {
    return null;
  }
}

/** The cause inside the engine installer's long sentence, so the one line Doctor prints says what failed. */
function installCause(error) {
  const text = String(error || "the build did not install");
  const inner = text.match(
    /^llama\.cpp was not installed \((.*)\)(?:; the previous install is untouched)?$/s,
  );
  return inner ? inner[1] : text;
}

/** The notice of the llama.cpp runtime (config/setup-requirements.json classes it as required, category 6). */
const LLAMA_NOTICE = "llamacpp-runtime";
const LLAMA_REPAIR = "node scripts/setup-python.cjs --phase engines";

/** The longest a whole `--update` of one runner may take before its download is stopped and the old build is kept. */
const UPDATE_DEADLINE_MS = 15 * 60_000;

/** Held back before the caller's step deadline for the restore (and the repair) after an update that is stopped. */
const RESTORE_RESERVE_MS = 3 * 60_000;

/** With less than this left before the caller's step deadline no update starts, and no reinstall either. */
const MIN_UPDATE_MS = 5 * 60_000;

/** The epoch ms the calling step must be finished by (`FRIDAY_STEP_DEADLINE_MS`, set by Doctor's repair), or null. */
function stepDeadline(env = process.env) {
  const at = Number(env && env.FRIDAY_STEP_DEADLINE_MS);
  return Number.isFinite(at) && at > 0 ? at : null;
}

/** The record of the releases whose update was rolled back on this PC (one per runner, the last attempt). */
const FAILED_FILE = "runner-update-failed.json";
const failedFile = (root) => path.join(root, "runtime", FAILED_FILE);

/** `{ <id>: { id, tag, backend, at, reason } }`, or `{}` when there is no record (or no root). */
function readFailed(root, fsApi = require("node:fs")) {
  if (!root) return {};
  try {
    const data = JSON.parse(fsApi.readFileSync(failedFile(root), "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

/** Records (`entry`) or clears (`entry` null) the rolled-back release of runner `id`, best effort. */
function writeFailed(root, id, entry, fsApi = require("node:fs")) {
  if (!root) return;
  try {
    const all = readFailed(root, fsApi);
    if (entry) all[id] = entry;
    else if (all[id]) delete all[id];
    else return;
    fsApi.mkdirSync(path.dirname(failedFile(root)), { recursive: true });
    fsApi.writeFileSync(failedFile(root), JSON.stringify(all, null, 2));
  } catch {
    /* the record only saves a repeated download; the update itself is safe without it */
  }
}

/** The b-tag of a llama.cpp folder name or marker tag (`b13040-cuda-13.5` -> `b13040`); any other tag as it is. */
const bTag = (tag) => {
  const hit = /^b\d+/i.exec(String(tag || ""));
  return hit ? hit[0] : String(tag || "");
};

/** The certificate name runner `id`'s installer must be signed by (config/local-runners.json `source.verify`), or "". */
function expectedSigner(config, id) {
  const row = ((config && config.runners) || []).find((r) => r && r.id === id);
  return String(row?.source?.verify?.authenticode?.publisher || row?.source?.signer || "");
}

/** The Ollama notice: required (category 6), recorded when no Ollama answers after a failed update. */
const OLLAMA_NOTICE = "runtime:ollama";

/** "15 min" / "40 s" for a limit in milliseconds. */
const spanText = (ms) =>
  ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`;

/** A fetch whose requests also end when `signal` aborts (the caller's own signal still counts). */
function fetchWithSignal(fetchImpl, signal) {
  const base = fetchImpl || fetch;
  if (!signal) return base;
  return (url, init = {}) =>
    base(url, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal,
    });
}

/**
 * Real steps (Windows only; unverified off it). Tests inject `apply`, `health` and `restore` (and `ready`, `readFacts`),
 * or the parts below them: `detect`, `install`, `check` (the health check of a binary), `demote` and `fs`.
 * llama.cpp is replaced with the GPU build this PC already runs (the PC record setup measured, the installed backend as
 * the first step of the chain), by setup's own installer: a build that would step down (CUDA to CPU) is not accepted.
 * A rollback never deletes first: the new folder is taken out of use (its marker), the old build is found again and must
 * start, and only then is the new folder removed, best effort.
 */
function defaultSteps({
  root,
  fetchImpl,
  run = require("node:child_process").spawnSync,
  readFacts = pcFacts,
  platform = process.platform,
  detect = null,
  install = null,
  check = null,
  demote = null,
  serveSeveral = (bin) => require("./llama-proof.cjs").canServeSeveral(bin),
  pause = sleep,
  fs: fsApi = require("node:fs"),
} = {}) {
  const pins = load("pin-resolver.cjs");
  const engines = load("engine-install.cjs");
  const llama = load("llama-runtime.cjs");
  const base = engines.ENGINES["llama.cpp"];
  const engineRoot = root ? path.join(root, "runtime", "engines", base.dirName) : "";
  const before = new Map();
  // Runners whose update stopped before anything on this PC changed (the download was refused or stopped, so no
  // installer ran and nothing was closed): their restore has nothing to put back.
  const untouched = new Set();
  const detectNow = () => (detect ? detect() : engines.detectEngine(root, base));
  const installNow = (ctx) =>
    install ? install(ctx) : require("./prefetch-models.cjs").installLlamaEngine(root, ctx);
  const timeoutMs = llama.HEALTH_TIMEOUT_MS || 20_000;
  // The check is awaited, always: an answer that is still running is no answer, and its process must have ended before
  // anything in its folder is touched.
  const starts = async (bin) => {
    try {
      // One rule with Doctor's environment check (doctor-probes llamaServerProblem): exit 0 and a version line, one retry
      // after a timeout. A build that prints an error and exits non-zero does not "start".
      const checked = await (check
        ? check(bin, ["--version"], { timeoutMs, strict: true })
        : llama.healthCheck(bin, ["--version"], { timeoutMs, strict: true }));
      return checked && checked.ok
        ? { ok: true }
        : { ok: false, reason: String(checked?.reason || "llama-server --version failed") };
    } catch (error) {
      return { ok: false, reason: String(error?.message || error) };
    }
  };
  /** The engine folder (directly under the llama.cpp engines folder) that holds `bin`, or "". */
  const folderOf = (bin) => {
    if (!engineRoot || !bin) return "";
    const top = path.relative(engineRoot, bin).split(path.sep)[0];
    return top && top !== ".." && !path.isAbsolute(top) ? path.join(engineRoot, top) : "";
  };
  /** The llama.cpp install, the way setup does it, at `backend` (none: what setup would choose). */
  const reinstall = async (backend, signal) => {
    const facts = readFacts(root);
    if (!facts)
      return { ok: false, reason: "this PC has not been measured yet (run npm run setup)" };
    const lines = [];
    const download = load("model-download.cjs").downloadModel;
    const put = await installNow({
      facts,
      ...(backend ? { backend, only: backend } : {}),
      fetchModel: (job, onEvent, own, ...rest) =>
        download(
          job,
          onEvent,
          own && signal ? AbortSignal.any([own, signal]) : own || signal,
          ...rest,
        ),
      log: (line) => lines.push(String(line)),
      env: process.env,
      board: false,
      llama: {},
    });
    return put;
  };
  /** The version the running Ollama answers on 127.0.0.1:11434, or "" when none answers within about 30 s. */
  const ollamaAnswer = async () => {
    for (let i = 0; i < 20; i += 1) {
      try {
        // Each look is bounded: a port that takes the connection and never answers cannot hold the repair.
        const response = await (fetchImpl || fetch)("http://127.0.0.1:11434/api/version", {
          signal: AbortSignal.timeout(5000),
        });
        const body = JSON.parse(await response.text());
        if (body?.version) return String(body.version);
      } catch {
        /* not up yet */
      }
      if (i < 19) await pause(1500);
    }
    return "";
  };
  return {
    /** The backend of the installed build (llama.cpp only; null for another runner or none found). */
    backend(id) {
      if (id !== "llamacpp") return null;
      try {
        return detectNow().backend || null;
      } catch {
        return null;
      }
    },
    /** Whether the update can be tried at all: the llama.cpp build is chosen from the PC record, never guessed. */
    ready(id) {
      if (id !== "llamacpp" || platform !== "win32") return { ok: true };
      const facts = readFacts(root);
      if (!facts)
        return {
          ok: false,
          reason:
            "the update needs the measurement of this PC (its GPU) from setup; run npm run setup, nothing was changed",
        };
      // ROCm, SYCL, OpenVINO and the Adreno builds are optional builds of setup: they update from setup, not from here.
      const was = detectNow();
      let chain = [];
      try {
        chain = llama.backendChain(facts).chain.map((entry) => entry.backend);
      } catch {
        chain = [];
      }
      if (was.installed && was.backend && chain.length && !chain.includes(was.backend))
        return {
          ok: false,
          reason: `the ${was.backend} build is an optional build; it updates from setup (FRIDAY_SETUP_OPTIONAL_LLAMA=1 npm run setup), nothing was changed`,
        };
      return { ok: true };
    },
    async apply(id, resolved, { signal } = {}) {
      if (platform !== "win32") throw new Error("updating a runner needs Windows");
      if (id === "llamacpp") {
        const was = detectNow();
        before.set(id, was);
        if (!readFacts(root)) throw new Error("this PC has not been measured yet");
        // The same installer as setup, at the backend that is installed now; a working GPU build is never swapped for CPU.
        const put = await reinstall(was.backend || null, signal);
        if (!put.ok)
          throw new Error(
            `the ${was.backend || "llama.cpp"} build did not install (${installCause(put.error || put.reason)})`,
          );
        if (was.backend && put.backend !== was.backend)
          throw new Error(
            `the ${was.backend} build did not install (it fell back to ${put.backend})`,
          );
        // The installer reads the newest release by itself and, for a GPU build, walks back to the newest release that
        // has that build for this PC. What counts is what is active now against what was active before:
        //   newer     -> an update (the tag really installed is the one recorded, even when older than the newest);
        //   the same  -> nothing changed: the newest release has no such build yet, the build in use stays (no rollback);
        //   older     -> a step back, never accepted.
        const now = detectNow();
        const order = was.installed && now.tag ? compareTags(bTag(now.tag), bTag(was.tag)) : null;
        if (order === 0)
          return { unchanged: true, tag: bTag(now.tag), backend: was.backend || null };
        if (order === -1)
          throw new Error(`the installer left ${bTag(now.tag)}, older than ${bTag(was.tag)}`);
        if (order === 1) return { tag: bTag(now.tag), version: String(now.version || "") };
        // Nothing to compare with (no build was found before, or an uncomparable tag): the resolved release must be there.
        if (resolved?.tag && now.tag && compareTags(bTag(now.tag), resolved.tag) === -1)
          throw new Error(
            `${resolved.tag} was not installed (the installer's own release read still gives ${now.tag})`,
          );
        return now.tag ? { tag: bTag(now.tag), version: String(now.version || "") } : undefined;
      }
      const dir = path.join(root, "runtime", "installers", "ollama", String(resolved.version));
      untouched.delete(id);
      const got = await pins.download(resolved, {
        dest: path.join(dir, "OllamaSetup.exe"),
        root,
        fetchImpl: fetchWithSignal(fetchImpl, signal),
      });
      if (!got.ok || signal?.aborted) {
        // Nothing was stopped or installed yet: the Ollama in use is exactly as it was.
        untouched.add(id);
        throw new Error(
          got.ok
            ? "the time limit of the update was reached"
            : String(got.reason || "the download was refused"),
        );
      }
      before.set(id, { path: got.path });
      // The running app must not hold its files: stop it, then run the signed installer silently.
      for (const name of ["ollama app.exe", "ollama.exe"])
        run("taskkill", ["/IM", name, "/F"], { windowsHide: true, timeout: 30_000 });
      const ran = run(got.path, ["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], {
        windowsHide: true,
        timeout: 10 * 60_000,
      });
      if (ran.status !== 0) throw new Error(`the installer exited with ${ran.status}`);
    },
    async health(id, resolved) {
      if (id === "llamacpp") {
        const found = detectNow();
        if (!found.installed)
          return { ok: false, reason: "no llama-server was found after the update" };
        const started = await starts(found.path);
        // The main runner holds several models at once: a build that lost that is rolled back like one that does not start.
        return started.ok && serveSeveral(found.path) === false
          ? { ok: false, reason: "this build cannot serve several models" }
          : started;
      }
      for (let i = 0; i < 20; i += 1) {
        try {
          // Each look is bounded, as in the repair: a port that takes the connection and never answers cannot hold it.
          const response = await (fetchImpl || fetch)("http://127.0.0.1:11434/api/version", {
            signal: AbortSignal.timeout(5000),
          });
          const body = JSON.parse(await response.text());
          if (body?.version) {
            return plain(body.version) === plain(resolved.version)
              ? { ok: true }
              : { ok: false, reason: `Ollama answers ${body.version}, not ${resolved.version}` };
          }
        } catch {
          /* not up yet */
        }
        await pause(1500);
      }
      return { ok: false, reason: "Ollama /api/version did not answer on 127.0.0.1:11434" };
    },
    async restore(id) {
      if (id === "llamacpp") {
        const was = before.get(id);
        let now = detectNow();
        if (now.installed && was?.installed && was.tag !== now.tag) {
          const dir = folderOf(now.path);
          if (!dir) throw new Error(`the new build ${now.tag} is outside the engines folder`);
          // 1. Out of use first: the marker, which a running binary does not lock.
          const demoted = demote ? demote(dir) : engines.demoteFolder(dir, { fs: fsApi });
          // 2. The folder itself, best effort: a file Windows still holds only leaves it for the next install's clean-up.
          try {
            fsApi.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
          } catch {
            /* demoted is enough; the installer prunes it later */
          }
          now = detectNow();
          // An old build that never had a marker sorts after any marked folder: move the new one aside by name too.
          if (now.installed && now.tag !== was.tag && folderOf(now.path) === dir) {
            // A `.prev` left by an earlier rollback of the same build would make the rename fail on Windows.
            try {
              fsApi.rmSync(`${dir}.prev`, {
                recursive: true,
                force: true,
                maxRetries: 5,
                retryDelay: 250,
              });
            } catch {
              /* the rename below says whether it mattered */
            }
            try {
              fsApi.renameSync(dir, `${dir}.prev`);
            } catch {
              /* said below */
            }
            now = detectNow();
          }
          if (now.installed && now.tag !== was.tag)
            throw new Error(
              `${now.tag} is still the active build${demoted && demoted.ok === false ? ` (${demoted.error})` : ""}`,
            );
        }
        // 3. The old build must be the one in use again, and it must start: "restored" is never claimed unchecked.
        if (!now.installed)
          throw new Error(`no llama.cpp build is left (${was?.tag || "the old one"} is gone)`);
        if (was?.tag && now.tag !== was.tag)
          throw new Error(`${was.tag} is not the active build again (${now.tag} is)`);
        const checked = await starts(now.path);
        if (!checked.ok) throw new Error(`${now.tag} does not start (${checked.reason})`);
        return;
      }
      // The update stopped before any change: nothing is reinstalled, and the restore says so instead of "restored".
      if (untouched.has(id)) return { untouched: true };
      const stamp = pins.stampOf(id, { root });
      const old = stamp?.previous?.path;
      if (!old) throw new Error("no earlier installer was kept");
      const ran = run(old, ["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], {
        windowsHide: true,
        timeout: 10 * 60_000,
      });
      if (ran.status !== 0) throw new Error(`the earlier installer exited with ${ran.status}`);
    },
    /**
     * After a FAILED update: the llama.cpp build in use must start. When none does, setup's installer puts the build of
     * this PC back (the backend that was installed), unless `reinstall: false` (no time is left in the caller's step).
     * Ollama must answer on its port: it is reinstalled from setup's engine phase, never from here.
     * `{ ok, tag, how: "in use" | "reinstalled" }` or `{ ok:false, reason }`.
     */
    async repair(id, _resolved, { signal, reinstall: mayReinstall = true } = {}) {
      if (id === "ollama") {
        const answered = await ollamaAnswer();
        return answered
          ? { ok: true, tag: `v${plain(answered)}`, how: "in use" }
          : { ok: false, reason: "Ollama /api/version did not answer on 127.0.0.1:11434" };
      }
      if (id !== "llamacpp")
        return { ok: false, reason: `${id} is repaired from its own installer` };
      const active = detectNow();
      if (active.installed) {
        const checked = await starts(active.path);
        if (checked.ok) return { ok: true, tag: active.tag, how: "in use" };
      }
      if (!mayReinstall)
        return {
          ok: false,
          reason: "no time left in this repair for a reinstall",
        };
      if (platform !== "win32") return { ok: false, reason: "a reinstall needs Windows" };
      const backend = before.get(id)?.backend || active.backend || null;
      let put;
      try {
        put = await reinstall(backend, signal || null);
      } catch (error) {
        put = { ok: false, error: String(error?.message || error) };
      }
      if (!put?.ok)
        return {
          ok: false,
          reason: `the reinstall failed (${installCause(put?.error || put?.reason)})`,
        };
      const again = detectNow();
      if (!again.installed) return { ok: false, reason: "the reinstall left no llama-server" };
      const checked = await starts(again.path);
      return checked.ok
        ? { ok: true, tag: again.tag, how: "reinstalled" }
        : { ok: false, reason: `the reinstalled ${again.tag} does not start (${checked.reason})` };
    },
  };
}

/** The notice record of this PC (setup, Doctor and the build read it), best effort. */
function noteLlama(root, broken) {
  try {
    const notices = require("./setup-notices.cjs");
    if (!broken) {
      notices.clearNotice(LLAMA_NOTICE, { root });
      return;
    }
    notices.recordNotice(
      {
        id: LLAMA_NOTICE,
        kind: "runtime",
        label: "Local engine: llama.cpp (llama-server)",
        reason: broken,
        repair: LLAMA_REPAIR,
        state: "failed",
        required: true,
        stage: 6,
      },
      { root, print: false },
    );
  } catch {
    /* the exit code still says it */
  }
}

/** The Ollama notice (required, category 6) after a failed update that left no Ollama answering; cleared otherwise. */
function noteOllama(root, broken) {
  try {
    const notices = require("./setup-notices.cjs");
    if (!broken) {
      notices.clearNotice(OLLAMA_NOTICE, { root });
      return;
    }
    notices.recordNotice(
      {
        id: OLLAMA_NOTICE,
        kind: "runtime",
        label: "Local engine: Ollama",
        reason: broken,
        repair: LLAMA_REPAIR,
        state: "failed",
        required: true,
        stage: 6,
      },
      { root, print: false },
    );
  } catch {
    /* the exit code still says it */
  }
}

/** The notice of runner `id` (llama.cpp or Ollama): cleared with "", recorded as required with a cause. */
function noteRunner(id, root, broken) {
  if (id === "llamacpp") noteLlama(root, broken);
  else if (id === "ollama") noteOllama(root, broken);
}

/**
 * Update every installed runner that is behind: resolve it, then `pinResolver.withRollback` (apply, health check, restore
 * on failure). States: UPDATED, KEPT (current, not installed, unreadable, rolled back, no newer build for this PC yet, a
 * release that was already rolled back here, or no time left; the reason says which) and FAILED (the restore failed). A
 * rolled-back or FAILED row carries `attention: true` (the update did not happen, Doctor shows a NOTICE), and its release
 * is recorded in <root>/runtime/runner-update-failed.json: the next run keeps the runner (KEPT, no attention) until a
 * newer release appears or FRIDAY_FORCE=1 / FRIDAY_DOCTOR_FULL=1 asks for it again. After a FAILED row the runner in use
 * is checked: a llama.cpp build that does not start is reinstalled, and when that fails too (or no Ollama answers) the row
 * carries `broken` and the required `llamacpp-runtime` (or `runtime:ollama`) notice is recorded. Each update has
 * `deadlineMs` (UPDATE_DEADLINE_MS), capped by the caller's FRIDAY_STEP_DEADLINE_MS less RESTORE_RESERVE_MS: then its
 * downloads are stopped, the install fails and the old build is kept; with less than MIN_UPDATE_MS left no update (and no
 * reinstall) starts. Never throws. `options` as for `report`, plus `apply`, `health`, `restore`, `repair`, `backend`,
 * `deadlineMs`, `env` and `now`.
 */
async function runUpdate(config, options = {}) {
  const pins = load("pin-resolver.cjs");
  const root = options.root !== undefined ? options.root : defaultRoot();
  const env = options.env || process.env;
  const clock = typeof options.now === "function" ? options.now : Date.now;
  const steps =
    options.apply || options.health || options.restore
      ? options
      : defaultSteps({ root, fetchImpl: options.fetchImpl });
  const deadlineMs =
    Number(options.deadlineMs) > 0 ? Number(options.deadlineMs) : UPDATE_DEADLINE_MS;
  const stepEnd = stepDeadline(env);
  const timeLeft = () => (stepEnd ? stepEnd - clock() : Number.POSITIVE_INFINITY);
  const retryFailed =
    String(env.FRIDAY_FORCE || "").trim() === "1" ||
    String(env.FRIDAY_DOCTOR_FULL || "").trim() === "1";
  // The update acts on the answer it reads, so its read is the day's check even for a runner that is behind.
  const rows = await report(config, { ...options, root, marksBehind: true });
  const results = [];
  for (const row of rows) {
    const done = (state, reason, extra = {}) =>
      results.push({
        id: row.id,
        installed: row.installed,
        latest: row.latest,
        state,
        reason,
        ...extra,
      });
    if (!row.installed) {
      done(
        "KEPT",
        "not installed here: the engine installer adds it, the updater only updates an installed runner",
      );
      continue;
    }
    if (row.cached) {
      // Compared with the newest release today already (setup, an earlier Doctor or the build): no network, no update.
      done(
        "KEPT",
        `${row.installed} stays: ${row.checked}${row.state === "behind" ? `; ${row.latest} was the newest then` : ""}`,
      );
      continue;
    }
    if (row.state !== "behind" || row.action !== "update") {
      done(
        "KEPT",
        row.state === "current"
          ? `already the newest (${row.latest})`
          : "the newest release could not be read",
      );
      continue;
    }
    if (!options.apply && !AUTO_UPDATE.has(row.id)) {
      done("KEPT", `${row.name} updates from its own app`);
      continue;
    }
    // An update that cannot be tried honestly (no measurement of this PC) leaves the runner as it is and says why.
    const gate = typeof steps.ready === "function" ? await steps.ready(row.id) : null;
    if (gate && gate.ok === false) {
      done("KEPT", `${row.installed} stays: ${gate.reason}`);
      continue;
    }
    const backend = typeof steps.backend === "function" ? steps.backend(row.id) || null : null;
    // A release that was already rolled back on this PC is not downloaded again on every run: it waits for a newer one.
    const tried = readFailed(root)[row.id];
    const signer = expectedSigner(config, row.id);
    // A release refused for its signature is tried again once the expected publisher changed (a corrected name): the
    // refusal was about the name FRIDAY expected, and the new name decides again, as strictly.
    const signerChanged =
      !!tried &&
      /signature was refused/i.test(String(tried.reason || "")) &&
      (tried.signer || "") !== signer;
    if (
      !retryFailed &&
      tried &&
      !signerChanged &&
      plain(tried.tag) === plain(row.latest) &&
      (!tried.backend || !backend || tried.backend === backend)
    ) {
      done(
        "KEPT",
        `${row.installed} stays: ${row.latest} did not update here on ${String(tried.at || "").slice(0, 10) || "an earlier run"} (${tried.reason || "rolled back"}); it waits for a newer release (FRIDAY_FORCE=1 tries it again)`,
      );
      continue;
    }
    // The caller's step deadline (a Doctor repair): no update starts that the step could kill in the middle of a swap.
    if (timeLeft() < MIN_UPDATE_MS) {
      done("KEPT", `${row.installed} stays: no time left in this repair for an update`);
      continue;
    }
    // At least MIN_UPDATE_MS is left here, so the limit is always above zero.
    const limitMs = Math.min(deadlineMs, timeLeft() - RESTORE_RESERVE_MS);
    const resolve = options.resolve || load("engine-install.cjs").resolveRunner;
    const resolved = await resolve(row.id, {
      root,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      installed: { version: plain(row.installed) },
    });
    // The time limit stops the downloads; apply then fails on its own and only after it settled does the rollback run,
    // so the installer can never swap a build in after the restore.
    const limit = new AbortController();
    const timer = setTimeout(
      () => limit.abort(new Error(`stopped after ${spanText(limitMs)}`)),
      limitMs,
    );
    let applied = null;
    let restored = null;
    let out;
    try {
      out = await pins.withRollback(row.id, {
        root,
        version: resolved.tag || resolved.version,
        previous: row.installed,
        apply: async () => {
          try {
            applied = (await steps.apply(row.id, resolved, { signal: limit.signal })) || null;
          } catch (error) {
            if (limit.signal.aborted)
              throw new Error(`stopped after ${spanText(limitMs)}, the time limit of the update`);
            throw error;
          }
        },
        health: () => steps.health(row.id, resolved),
        restore: async () => {
          restored = (await steps.restore(row.id, resolved)) || null;
        },
      });
    } finally {
      clearTimeout(timer);
    }
    // An update stopped only because the caller's step had less time than the update's own limit says nothing about the
    // release: it is not recorded, so the next run with its full time tries it again.
    const cutByStep = limitMs < deadlineMs && limit.signal.aborted;
    const remember = (reason) =>
      !cutByStep &&
      writeFailed(root, row.id, {
        id: row.id,
        tag: String(resolved.tag || resolved.version || row.latest || ""),
        backend,
        ...(signer ? { signer } : {}),
        at: new Date(clock()).toISOString(),
        reason: String(reason || "rolled back").slice(0, 200),
      });
    if (out.state === "UPDATED" && applied && applied.unchanged) {
      // The installer found no newer build of this backend than the one in use (the newest release has none for this PC
      // yet): nothing was swapped, the build in use passed its check, and nothing is rolled back or asked of the owner.
      noteRunner(row.id, root, "");
      done(
        "KEPT",
        `the newest release ${row.latest} has no ${applied.backend || backend || "matching"} build for this PC yet; ${applied.tag || row.installed} stays`,
      );
      continue;
    }
    if (out.state === "UPDATED") {
      // The tag that is really installed (a GPU build can come from an older release than the newest) is the one stamped.
      const got = applied && applied.tag ? String(applied.tag) : "";
      const same = !got || plain(got) === plain(resolved.tag || resolved.version);
      try {
        pins.recordInstall(
          row.id,
          same
            ? {
                version: plain(resolved.version),
                sha256: resolved.sha256 || "",
                url: resolved.url || "",
                digestSource: resolved.digestSource || "",
              }
            : { version: plain(applied.version || got), sha256: "", url: "", digestSource: "" },
          { root },
        );
      } catch {
        /* the stamp is a convenience; the install itself is done */
      }
      writeFailed(root, row.id, null);
      // The new build passed its check: an older "does not start" notice no longer holds.
      noteRunner(row.id, root, "");
      done(
        "UPDATED",
        same
          ? null
          : `${row.installed} -> ${got} (the newest release ${row.latest} has no build for this PC yet)`,
        same ? {} : { installedTag: got },
      );
      continue;
    }
    if (out.state === "KEPT") {
      // An update that stopped before any change restored nothing: the runner in use was never touched, and that is said.
      const untouched = Boolean(restored && restored.untouched);
      // The restore found the old build again and it started (the default restore checks it before it returns). An
      // untouched runner was not checked here, so an earlier "does not start" notice stays as it was.
      if (!untouched) noteRunner(row.id, root, "");
      remember(out.reason || out.notice);
      const notice = untouched
        ? `${row.id} ${resolved.tag || resolved.version || row.latest} ${out.reason}; nothing was changed, ${row.installed} stays in use as it was`
        : out.notice || out.reason || null;
      done("KEPT", notice, { attention: true });
      continue;
    }
    if (out.state !== "FAILED") {
      done(out.state, out.notice || out.reason || null, { attention: true });
      continue;
    }
    remember(out.notice || out.reason);
    let reason = out.notice || out.reason || "the update failed";
    let broken = "";
    if (typeof steps.repair === "function") {
      // The repair has its own time limit: a reinstall download never runs unbounded after a failed update, and with no
      // time left in the caller's step only the build in use is checked (no reinstall starts).
      const fixLeft = timeLeft();
      const reinstall = fixLeft >= MIN_UPDATE_MS;
      // Without a reinstall only a quick check runs, under the update's own limit.
      const fixMs = reinstall ? Math.min(deadlineMs, fixLeft - 60_000) : deadlineMs;
      const fixLimit = new AbortController();
      const fixTimer = setTimeout(
        () => fixLimit.abort(new Error(`stopped after ${spanText(fixMs)}`)),
        fixMs,
      );
      let fixed;
      try {
        fixed = await steps.repair(row.id, resolved, {
          signal: fixLimit.signal,
          ...(reinstall ? {} : { reinstall: false }),
        });
      } catch (error) {
        fixed = { ok: false, reason: String(error?.message || error) };
      } finally {
        clearTimeout(fixTimer);
      }
      if (fixed && !fixed.ok && fixLimit.signal.aborted)
        fixed = {
          ok: false,
          reason: `the reinstall was stopped after ${spanText(fixMs)}, the time limit of the update`,
        };
      if (fixed?.ok) {
        reason = `${reason}; ${fixed.tag || "the build"} ${fixed.how === "reinstalled" ? "was reinstalled and" : "is in use and"} starts`;
        noteRunner(row.id, root, "");
      } else if (row.id === "llamacpp") {
        broken = `no llama.cpp build starts after the update (${fixed?.reason || "no reason given"})`;
        reason = `${reason}; ${broken}. Next: ${LLAMA_REPAIR}`;
        noteLlama(root, broken);
      } else if (row.id === "ollama") {
        broken = `no Ollama answers after the update (${fixed?.reason || "no reason given"})`;
        reason = `${reason}; ${broken}. Next: ${LLAMA_REPAIR}`;
        noteOllama(root, broken);
      }
    }
    done("FAILED", reason, { attention: true, ...(broken ? { broken: true } : {}) });
  }
  return results;
}

/** The one line Doctor shows for an update that did not happen, or "" when every row is fine. */
function attentionLine(results) {
  const hit = (results || []).filter((r) => r && r.attention);
  if (!hit.length) return "";
  return hit
    .map((r) => `${r.state} ${r.id}: ${r.reason || "the update did not finish"}`)
    .join("; ");
}

/**
 * The command line. `deps` (tests): config, root, fetchImpl, installed, out, err, env, apply, health, restore, repair,
 * deadlineMs. Returns the exit code: `--update` exits 1 when an update was rolled back or failed (its cause first on
 * stderr, and in the step's reason file when Doctor asked for one), 0 otherwise.
 */
async function main(argv, deps = {}) {
  const args = new Set(argv);
  const config =
    deps.config || require(path.resolve(__dirname, "..", "config", "local-runners.json"));
  const out = deps.out || ((text) => console.log(text));
  const installed = deps.installed || detectInstalled(deps.root ? { root: deps.root } : {});
  const options = { ...deps, installed };
  if (args.has("--update")) {
    const results = await runUpdate(config, options);
    const cause = attentionLine(results);
    if (cause) {
      (deps.err || ((text) => console.error(text)))(cause);
      const file = String((deps.env || process.env).FRIDAY_STEP_REASON_FILE || "");
      if (file)
        try {
          require("node:fs").writeFileSync(file, cause.slice(0, 300));
        } catch {
          /* the exit code still says it */
        }
    }
    if (args.has("--json")) out(JSON.stringify(results, null, 2));
    else
      for (const r of results)
        out(
          fitTo(
            `${r.state.padEnd(8)} ${r.id.padEnd(10)} ${r.reason || `${r.installed} -> ${r.latest}`}`,
            lineWidth(),
            19,
          ).join("\n"),
        );
    return cause ? 1 : 0;
  }
  const rows = await report(config, options);
  if (args.has("--json")) out(JSON.stringify(rows, null, 2));
  else if (args.has("--line")) out(oneLine(rows, { width: lineWidth() }));
  else out(format(rows, { width: lineWidth() }));
  return args.has("--strict") && rows.some((row) => row.state === "behind") ? 1 : 0;
}

module.exports = {
  FAILED_FILE,
  topicOf,
  checkedToday,
  llamaUpdateHold,
  llamaUpdateDays,
  LLAMA_UPDATE_DAYS,
  MIN_UPDATE_MS,
  RESTORE_RESERVE_MS,
  readFailed,
  expectedSigner,
  stepDeadline,
  tagNumbers,
  compareTags,
  classify,
  newestTag,
  newestRelease,
  sourcedRunners,
  detectInstalled,
  report,
  runUpdate,
  defaultSteps,
  main,
  format,
  oneLine,
};

if (require.main === module) {
  // The command line (Doctor's runner step, the build's report) follows the once-a-day cadence setup uses.
  main(process.argv.slice(2), { cadence: {} }).then((code) => {
    process.exitCode = code;
  });
}
