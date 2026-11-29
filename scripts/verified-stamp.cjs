/**
 * A small record of what one command just verified, so the next command does not print the same block again.
 *
 * `npm run setup` checks the Python packages, the speech, voice and chat models and the voice files; `npm run doctor`
 * and the build's prepare step used to run and print all of it again seconds later. A step that finished clean calls
 * `record(name)`; the next command asks `fresh(name, 15)` and, when the stamp is that young and this PC is the same,
 * prints the one line `line(...)` ("verified by setup 3 min ago") instead of the block.
 *
 * The record is <FRIDAY_ROOT>/runtime/verified-stamps.json. Every function is best effort and never throws; a missing
 * root, an unreadable file or a stamp from another PC reads as "not verified" and the step runs in full. A stamp may
 * carry what the stage did, for the closing table of `npm run setup` (scripts/setup-notices.cjs --result setup):
 * `counts: { installed, kept, skipped }` and `skipped: [{ item, reason }]`.
 *
 * The hardware fingerprint is the CPU, the memory, the system and the GPU (name and video memory), so a new graphics
 * card or a RAM change invalidates every stamp. A stage that also depends on its inputs (the configs it reads, its own
 * script, the FRIDAY folder, the Python version) builds its own with fingerprintOf(...parts) and passes it to both
 * record and fresh.
 *
 * CLI for the PowerShell setup and the build (the exit code is the answer):
 *   node scripts/verified-stamp.cjs record <name> [--by setup|doctor|build] [--root DIR] [--fingerprint HEX]
 *        [--installed N] [--kept N] [--skipped N] [--skip "item|reason" ...]
 *   node scripts/verified-stamp.cjs fresh <name> [minutes] [--root DIR] [--fingerprint HEX] [--force]
 *        exit 0 and one line when fresh, 1 when not (--force or FRIDAY_FORCE=1: never fresh)
 * Without minutes `fresh` uses 15; FRIDAY_VERIFIED_MINUTES (default 360) is the window of the setup stages.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const FILE_NAME = "verified-stamps.json";
const DEFAULT_MINUTES = 15;
const STAGE_MINUTES = 360;

/** Minutes a setup stage stays verified (FRIDAY_VERIFIED_MINUTES, default 360). The Doctor window stays 15. */
function verifiedMinutes(env = process.env) {
  const value = Number(String((env && env.FRIDAY_VERIFIED_MINUTES) || "").trim());
  return Number.isFinite(value) && value > 0 ? value : STAGE_MINUTES;
}

let gpuCache = null;
/**
 * The graphics card as `name|video memory MB` ("" when none is found): nvidia-smi first, then (Windows) the video
 * controller list. FRIDAY_GPU_FINGERPRINT overrides it (a test, or a machine where the probes are slow). Read once per
 * process; never throws.
 */
function gpuIdentity() {
  const given = process.env.FRIDAY_GPU_FINGERPRINT;
  if (given !== undefined) return String(given);
  if (gpuCache !== null) return gpuCache;
  const ask = (command, args) => {
    try {
      const r = spawnSync(command, args, { encoding: "utf8", timeout: 6000, windowsHide: true });
      return r.status === 0 ? String(r.stdout || "").trim() : "";
    } catch {
      return "";
    }
  };
  let found = ask("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
  if (!found && process.platform === "win32") {
    found = ask("powershell", [
      "-NoProfile",
      "-Command",
      "(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }) -join ';'",
    ]);
  }
  gpuCache = found.replace(/\s+/g, " ");
  return gpuCache;
}

/**
 * The hardware of this PC as one short hash: CPU model and count, memory in whole GB, system, architecture and the GPU
 * (name and video memory). `gpu` is injectable for a test.
 */
function hardwareFingerprint({ cpus = os.cpus(), totalmem = os.totalmem(), gpu } = {}) {
  const first = Array.isArray(cpus) && cpus.length ? cpus[0] : {};
  const text = [
    String(first.model || "").trim(),
    Array.isArray(cpus) ? cpus.length : 0,
    Math.round(Number(totalmem) / 1024 ** 3),
    process.platform,
    process.arch,
    String(gpu === undefined ? gpuIdentity() : gpu).trim(),
  ].join("|");
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** The hardware fingerprint plus the inputs one stage depends on (config text, a script hash, the root, the Python version). */
function fingerprintOf(...parts) {
  const text = [
    hardwareFingerprint(),
    ...parts.map((part) => String(part == null ? "" : part)),
  ].join("\n");
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function defaultRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
}

function stampFile(root) {
  const base = root || defaultRoot();
  return base ? path.join(base, "runtime", FILE_NAME) : "";
}

function readAll(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const whole = (value) =>
  Number.isFinite(Number(value)) && Number(value) > 0 ? Math.floor(Number(value)) : 0;
/** `{ installed, kept, skipped }` as whole numbers. */
function cleanCounts(counts) {
  return {
    installed: whole(counts.installed),
    kept: whole(counts.kept),
    skipped: whole(counts.skipped),
  };
}
/** `[{ item, reason }]`, one printable line each. */
function cleanSkipped(list) {
  return list
    .map((row) => ({
      item: String((row && row.item) || "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .trim()
        .slice(0, 120),
      reason: String((row && row.reason) || "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .trim()
        .slice(0, 200),
    }))
    .filter((row) => row.item);
}

/** Stamp `name` as verified now. Returns true when the stamp was written. */
function record(
  name,
  {
    root,
    by = "setup",
    now = Date.now(),
    fingerprint = hardwareFingerprint(),
    counts,
    skipped,
  } = {},
) {
  const file = stampFile(root);
  const key = String(name || "").trim();
  if (!file || !key) return false;
  try {
    const all = readAll(file);
    all[key] = {
      at: new Date(now).toISOString(),
      by: String(by),
      fingerprint,
      ...(counts ? { counts: cleanCounts(counts) } : {}),
      ...(Array.isArray(skipped) && skipped.length ? { skipped: cleanSkipped(skipped) } : {}),
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** Drop the stamp of `name` (a step that failed must not leave an older clean stamp standing). */
function clear(name, { root } = {}) {
  const file = stampFile(root);
  if (!file) return false;
  try {
    const all = readAll(file);
    if (!(name in all)) return false;
    delete all[name];
    fs.writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

/**
 * `{ minutes, by, at }` when `name` was verified at most `maxMinutes` ago on this same hardware, else null. A stamp from
 * the future (a clock moved back) is not fresh.
 */
function fresh(
  name,
  maxMinutes = DEFAULT_MINUTES,
  { root, now = Date.now(), fingerprint = hardwareFingerprint() } = {},
) {
  const file = stampFile(root);
  if (!file) return null;
  const stamp = readAll(file)[String(name || "").trim()];
  if (!stamp || typeof stamp.at !== "string") return null;
  const then = Date.parse(stamp.at);
  if (!Number.isFinite(then) || then > now) return null;
  if (stamp.fingerprint && fingerprint && stamp.fingerprint !== fingerprint) return null;
  const minutes = Math.floor((now - then) / 60000);
  if (minutes > Number(maxMinutes)) return null;
  return {
    minutes,
    by: String(stamp.by || "setup"),
    at: stamp.at,
    ...(stamp.counts ? { counts: cleanCounts(stamp.counts) } : {}),
  };
}

/**
 * Every stamp of this PC as `{ name: { at, by, counts?, skipped? } }`, newest rules of `fresh` applied: a stamp from
 * another PC (fingerprint differs), from the future or older than `since` (an ISO time, a number of ms or "") is left
 * out. The input of the closing table of `npm run setup`.
 */
function readStamps({
  root,
  since = "",
  now = Date.now(),
  fingerprint = hardwareFingerprint(),
} = {}) {
  const file = stampFile(root);
  if (!file) return {};
  const floor = since ? (Number.isFinite(Number(since)) ? Number(since) : Date.parse(since)) : 0;
  const out = {};
  for (const [name, stamp] of Object.entries(readAll(file))) {
    if (!stamp || typeof stamp.at !== "string") continue;
    const then = Date.parse(stamp.at);
    if (!Number.isFinite(then) || then > now || (Number.isFinite(floor) && then < floor)) continue;
    if (stamp.fingerprint && fingerprint && stamp.fingerprint !== fingerprint) continue;
    out[name] = {
      at: stamp.at,
      by: String(stamp.by || "setup"),
      ...(stamp.counts ? { counts: cleanCounts(stamp.counts) } : {}),
      ...(Array.isArray(stamp.skipped) ? { skipped: cleanSkipped(stamp.skipped) } : {}),
    };
  }
  return out;
}

/** The one printed line: `verified by setup 3 min ago` (the word "now" under a minute). */
function line(hit, label = "") {
  if (!hit) return "";
  const age = hit.minutes < 1 ? "a moment ago" : `${hit.minutes} min ago`;
  return `[friday] ok       ${label ? `${label}: ` : ""}verified by ${hit.by} ${age}; not repeated (FRIDAY_DOCTOR_FULL=1 checks it in full)`;
}

/** The line a setup stage prints when its stamp is fresh: `[friday] ok  voice-models  verified 14 min ago (8 present)`. */
function stageLine(name, hit) {
  if (!hit) return "";
  const age = hit.minutes < 1 ? "a moment ago" : `${hit.minutes} min ago`;
  const present = hit.counts ? hit.counts.installed + hit.counts.kept : 0;
  return `[friday] ok  ${name}  verified ${age}${present ? ` (${present} present)` : ""}`;
}

function runCli(argv = process.argv.slice(2), log = console.log, env = process.env) {
  const [command, name, third] = argv;
  const flag = (key) => {
    const at = argv.indexOf(`--${key}`);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const flagAll = (key) =>
    argv.flatMap((arg, at) =>
      arg === `--${key}` && argv[at + 1] !== undefined ? [argv[at + 1]] : [],
    );
  const root = flag("root");
  const fingerprint = flag("fingerprint");
  if (command === "record") {
    const skipped = flagAll("skip").map((text) => {
      const cut = String(text).indexOf("|");
      return cut < 0
        ? { item: String(text), reason: "" }
        : { item: String(text).slice(0, cut), reason: String(text).slice(cut + 1) };
    });
    const counts = ["installed", "kept", "skipped"].some((key) => flag(key) !== undefined)
      ? {
          installed: flag("installed"),
          kept: flag("kept"),
          skipped: flag("skipped") ?? skipped.length,
        }
      : undefined;
    return record(name, {
      ...(root ? { root } : {}),
      by: flag("by") || "setup",
      ...(fingerprint ? { fingerprint } : {}),
      ...(counts ? { counts } : {}),
      ...(skipped.length ? { skipped } : {}),
    })
      ? 0
      : 1;
  }
  if (command === "clear") {
    // A stage that failed or raised a notice drops its older clean stamp; a stamp that is not there is already clear.
    clear(name, { ...(root ? { root } : {}) });
    return 0;
  }
  if (command === "fresh") {
    if (argv.includes("--force") || String(env.FRIDAY_FORCE || "") === "1") return 1;
    const given = third && !String(third).startsWith("--") ? Number(third) : DEFAULT_MINUTES;
    const hit = fresh(name, given, {
      ...(root ? { root } : {}),
      ...(fingerprint ? { fingerprint } : {}),
    });
    if (hit) log(third && Number(third) !== DEFAULT_MINUTES ? stageLine(name, hit) : line(hit));
    return hit ? 0 : 1;
  }
  return 1;
}

module.exports = {
  FILE_NAME,
  DEFAULT_MINUTES,
  STAGE_MINUTES,
  verifiedMinutes,
  gpuIdentity,
  hardwareFingerprint,
  fingerprintOf,
  readStamps,
  stageLine,
  stampFile,
  record,
  clear,
  fresh,
  line,
  runCli,
};

if (require.main === module) process.exitCode = runCli();
