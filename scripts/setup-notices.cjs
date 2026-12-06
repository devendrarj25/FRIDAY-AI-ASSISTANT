/**
 * Setup notices: the one place where setup, Doctor and the build record what could not be finished.
 *
 * A failed download or an optional install is a NOTICE, never a stop: the step prints one line, records the item here
 * and carries on, so the build still runs. FRIDAY then lists the record under Install Manager / Models so the owner
 * finishes the item from inside the app. Only a real build blocker (Node.js, npm, the dependency install, Electron,
 * the packaging tools) still fails a step; those never come through this file.
 *
 * Strict mode is opt-in: FRIDAY_SETUP_STRICT=1 (or the older FRIDAY_PREFETCH_STRICT=1 and
 * FRIDAY_PREFETCH_TOOLKIT_STRICT=1) turns every notice back into a failure for a machine that must be complete.
 *
 * The record is <FRIDAY_ROOT>/runtime/setup-notices.json. Every function here is best effort and never throws.
 *
 * The PowerShell setup (scripts/setup-windows.ps1) has no JSON writer of its own and calls this file as a small CLI:
 *   node scripts/setup-notices.cjs record --id <kind:id> --kind tool|model|package|pack|voice|runtime|other
 *     --label X --reason Y [--repair CMD] [--install-manager-id ID] [--owner] [--state failed|skipped|needs-you|notice]
 *     [--stage 1..11] [--root DIR]
 *   node scripts/setup-notices.cjs clear --id <kind:id> [--root DIR]
 * The CLI is best effort and always exits 0, so a record that cannot be written never stops a step.
 *   node scripts/setup-notices.cjs --result setup [--root DIR] [--since ISO] [--stopped-at N] [--failure TEXT] [--count failed]
 * prints the ONE closing table of `npm run setup` (STAGE | DONE | KEPT | SKIPPED | FAILED | NEEDS YOU, built from the tallies
 * and stamps of this run in <FRIDAY_ROOT>/runtime), then ONE reasons table (STATE | ITEM | WHY | NEXT) for every FAILED,
 * NEEDS YOU, SKIPPED and reused item, the bytes downloaded and READY TO BUILD or NOT READY. `--count failed|notice` prints only the
 * number of FAILED (or NOTICE) items (the SETUP PASS line names them); `--stopped-at N` marks a run that stopped at step N.
 *
 * One command prints each block once: the top-level command (setup, doctor or build) sets FRIDAY_SUMMARY_OWNER to its own
 * name; every child it starts prints only "N item(s) open, listed at the end" and the owner prints the list.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const consoleTable = require("./console-table.cjs");
const categories = require("./setup-categories.cjs");
const { PREFIX } = require("./console-table.cjs");

const FILE_NAME = "setup-notices.json";
const KINDS = ["tool", "model", "package", "pack", "voice", "runtime", "other"];
const NOTICE_STATES = ["failed", "skipped", "needs-you", "notice"];
const WHERE = "FRIDAY > Install Manager / Models";

/** True only when the owner asked for the old stop-on-failure behaviour. */
function isStrict(env = process.env) {
  return ["FRIDAY_SETUP_STRICT", "FRIDAY_PREFETCH_STRICT", "FRIDAY_PREFETCH_TOOLKIT_STRICT"].some(
    (name) => String(env[name] || "").trim() === "1",
  );
}

function defaultRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
}

/** <root>/runtime/setup-notices.json, or "" when no root can be found. */
function noticesFile(root = defaultRoot()) {
  return root ? path.join(root, "runtime", FILE_NAME) : "";
}

/** One printable line: line breaks become a space, every other control character (C0, DEL, C1, U+2028/9) is dropped. */
function cleanText(value, max) {
  return String(value == null ? "" : value)
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .trim()
    .slice(0, max);
}

/** One normalised entry; null when there is no id. */
function normalise(entry, now) {
  if (!entry || !cleanText(entry.id, 120)) return null;
  const kind = KINDS.includes(entry.kind) ? entry.kind : "other";
  return {
    id: cleanText(entry.id, 120),
    kind,
    label: cleanText(entry.label || entry.id, 120),
    reason: cleanText(entry.reason || "not finished", 300),
    // The Install Manager or Models row that finishes it, when there is one.
    installManagerId: cleanText(entry.installManagerId || "", 120),
    // The command that repairs it from a terminal.
    repair: cleanText(entry.repair || "npm run doctor", 120),
    at: cleanText(entry.at || now, 40),
    // An item the owner never needed (off by default, optional): kept out of the failure count and the NOTICE rows.
    ...(entry.optional === true ? { optional: true } : {}),
    // A planned skip (FRIDAY Core is off by default, the plan chose another size): shown only as SKIPPED, never a NOTICE
    // and never in "could not be finished".
    ...(entry.intentional === true ? { intentional: true } : {}),
    // Only the owner can finish it (a driver, a restart, WSL, a sign-in): the NEEDS YOU column of the closing table.
    ...(entry.owner === true ? { owner: true } : {}),
    // How the closing table counts it when the kind of notice does not say: failed, skipped, needs-you or notice.
    ...(NOTICE_STATES.includes(entry.state) ? { state: entry.state } : {}),
    // The setup stage it belongs to (1 to 11); without one the kind decides (KIND_STAGE).
    ...(Number.isInteger(Number(entry.stage)) &&
    Number(entry.stage) >= 1 &&
    Number(entry.stage) <= 11
      ? { stage: Number(entry.stage) }
      : {}),
  };
}

/** The number of stages of the numbering a notice file was written with (the nine-step setup wrote none). */
const STAGE_COUNT = 11;

/**
 * Moves the `stage` of a notice recorded by the nine-step setup (1 toolchain, 2 Node, 3 agent tools, 4 Python, 5 Ollama and
 * the chat models, 6 other models, 7 voice packs and models, 8 FRIDAY weights and packs, 9 repair) to the eleven-step number.
 * Where one old stage held two new ones, the kind says which. A notice with no stage keeps none.
 */
function migrateStage(entry) {
  const old = Number(entry && entry.stage);
  if (!Number.isInteger(old) || old < 1 || old > 9) return entry;
  const model = entry.kind === "model";
  const voice = entry.kind === "voice";
  const to = [0, 2, 1, 3, 4, model ? 7 : 6, 7, voice ? 10 : 9, 5, 11][old];
  return { ...entry, stage: to };
}

function readNotices(root) {
  const file = noticesFile(root);
  if (!file) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed && parsed.notices)
        ? parsed.notices
        : [];
    // A record without the stage count was written by the nine-step setup: its stage numbers are moved once, here, and
    // the next write marks the file (`stages`), so the move never happens twice.
    const current = !Array.isArray(parsed) && parsed && parsed.stages === STAGE_COUNT;
    return list
      .map((entry) => (current ? entry : migrateStage(entry)))
      .map((entry) => normalise(entry, entry && entry.at))
      .filter(Boolean);
  } catch {
    return [];
  }
}

function writeAll(root, notices) {
  const file = noticesFile(root);
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmp,
      `${JSON.stringify({ schema: 1, stages: STAGE_COUNT, notices }, null, 2)}\n`,
      "utf8",
    );
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** The one line printed for a notice: what, why, and where to finish it. */
function formatNotice(entry) {
  const item = normalise(entry, "");
  if (!item) return "";
  return `${PREFIX} NOTICE ${item.label}: ${item.reason}. Not a stop: finish it later in ${WHERE}${
    item.installManagerId ? ` (${item.installManagerId})` : ""
  }, or run ${item.repair}.`;
}

/**
 * Records (replacing an older entry with the same id) and returns the printed line. Pass { print: false } to only
 * record. `now` is injectable so a test never depends on today's date.
 */
function recordNotice(
  entry,
  { root, now = new Date().toISOString(), log = console.log, print = true } = {},
) {
  const item = normalise(entry, now);
  if (!item) return "";
  const list = readNotices(root).filter((old) => old.id !== item.id);
  list.push(item);
  writeAll(root, list);
  const line = formatNotice(item);
  if (print && line) log(line);
  return line;
}

/** Removes a notice once its item is installed. True when something was removed. */
function clearNotice(id, { root } = {}) {
  const list = readNotices(root);
  const next = list.filter((old) => old.id !== id);
  if (next.length === list.length) return false;
  writeAll(root, next);
  return true;
}

/** The name the top-level command gave itself (FRIDAY_SUMMARY_OWNER=setup|doctor|build), or "" when none did. */
function summaryOwner(env = process.env) {
  const owner = String((env && env.FRIDAY_SUMMARY_OWNER) || "")
    .trim()
    .toLowerCase();
  return ["setup", "doctor", "build"].includes(owner) ? owner : "";
}

/**
 * True when `who` prints the closing blocks of this command: the command that named itself the owner, or any caller when
 * nothing did (a script run on its own). A child of a setup, Doctor or build run is never the owner.
 */
function ownsSummary(who, env = process.env) {
  const owner = summaryOwner(env);
  return !owner || owner === String(who || "");
}

/**
 * `text` wrapped on word boundaries to `width` columns; a continuation line starts with `indent` spaces. Never cuts a word
 * and never adds an ellipsis (a single word longer than the width stays whole). Pure.
 */
function wrap(text, width = 78, indent = 0) {
  const limit = Math.max(20, Number(width) || 78);
  const pad = " ".repeat(Math.max(0, Math.min(indent, limit - 10)));
  // Words and the runs of spaces between them: a break drops its space run, an inner run (a two-space gap) stays.
  const parts = String(text == null ? "" : text)
    .replace(/[\r\n\t]+/g, " ")
    .split(/( +)/);
  const lines = [];
  let current = "";
  let gap = "";
  for (const part of parts) {
    if (/^ +$/.test(part)) {
      gap = part;
      continue;
    }
    if (!part) continue;
    if (!current.trim()) {
      current = `${current}${gap}${part}`;
    } else if (
      consoleTable.displayWidth(current) + gap.length + consoleTable.displayWidth(part) >
      limit
    ) {
      lines.push(current.trimEnd());
      current = `${pad}${part}`;
    } else {
      current = `${current}${gap}${part}`;
    }
    gap = "";
  }
  if (current.trim()) lines.push(current.trimEnd());
  return lines.length ? lines : [""];
}

/** The line a child of a command prints instead of the list: the owner prints the list at the end. */
function childSummaryLine(count) {
  return `${PREFIX} ${count} item(s) open, listed at the end`;
}

/**
 * The child line of a step, printed only when the open count CHANGED since the last child line of this command: every step
 * of a setup run would otherwise repeat "9 item(s) open" after each of its lines. The last count is kept next to the
 * command's shared list file (FRIDAY_NOTICE_LIST_FILE, `<file>.open`); without that file (a step run alone) it always
 * prints. A count of 0 prints nothing. Best effort.
 */
function childSummaryLines(count, { env = process.env } = {}) {
  if (!(count > 0)) return [];
  const file = String((env && env.FRIDAY_NOTICE_LIST_FILE) || "");
  if (!file) return [childSummaryLine(count)];
  const memo = `${file}.open`;
  // The memo belongs to one run: it names the list file's creation time, so a later run that reuses the same process id
  // (and file name) never inherits an older count; a memo whose list file is gone is removed.
  let born = "";
  try {
    born = String(Math.round(fs.statSync(file).birthtimeMs));
  } catch {
    /* no list file yet */
  }
  const stamp = `${count}@${born}`;
  try {
    if (fs.readFileSync(memo, "utf8") === stamp) return [];
  } catch {
    /* nothing printed yet */
  }
  try {
    for (const name of fs.readdirSync(path.dirname(file))) {
      if (/^friday-notice-list.*\.json\.open$/.test(name)) {
        const list = path.join(path.dirname(file), name.slice(0, -".open".length));
        if (!fs.existsSync(list)) fs.rmSync(path.join(path.dirname(file), name), { force: true });
      }
    }
  } catch {
    /* tidying is best effort */
  }
  try {
    fs.writeFileSync(memo, stamp);
  } catch {
    /* the memo is best effort: the line may then repeat */
  }
  return [childSummaryLine(count)];
}

/**
 * The closing block of a step or of Doctor: one line per open notice, or [] when there are none. A child of a setup,
 * Doctor or build run (see ownsSummary; pass `owner` when the caller is the owner) prints one line only.
 */
function summaryLines(notices, { env = process.env, owner = "" } = {}) {
  const list = (notices || []).map((entry) => normalise(entry, "")).filter(Boolean);
  if (!list.length) return [];
  if (!ownsSummary(owner, env)) {
    const open = dedupeNotices(list).filter(isRealFailure).length;
    return childSummaryLines(open, { env });
  }
  return [
    `${PREFIX} ${list.length} item(s) could not be finished here. This does not stop the build; finish them in ${WHERE}:`,
    ...list.map(
      (item) =>
        `${PREFIX}   - ${item.label}: ${item.reason}${item.installManagerId ? ` (${item.installManagerId})` : ""}`,
    ),
  ];
}

/**
 * False for an item that is not a fault: an entry marked `optional`, a reason that says the item was skipped on purpose
 * ("skipped", "optional", "off by default", "not needed") and the FRIDAY Core files (Core is off until its A/B result
 * says otherwise). Only a real failure is counted, listed and turned into a NOTICE row of Doctor.
 */
function isRealFailure(entry) {
  if (!entry) return false;
  if (entry.optional === true || entry.intentional === true || entry.state === "skipped")
    return false;
  if (entry.state === "failed") return true;
  if (String(entry.id || "").startsWith("friday-core-")) return false;
  // The word was chosen on purpose (the final check prints NOTICE, an owner item says NEEDS YOU): the item is open, whatever
  // its reason reads like ("skipped on this PC: ..."), so the line that announces it and the table that lists it agree.
  if (entry.state === "notice" || entry.state === "needs-you" || entry.owner === true) return true;
  const reason = String(entry.reason || "");
  // Nothing to fetch yet (the release asset is not published, no digest is published): not a fault of this PC.
  if (UNPUBLISHED.test(reason)) return false;
  return !/^\s*(skipped|optional|off by default|not needed|the plan chose)\b/i.test(reason);
}

/** A reason that says the thing to download does not exist yet (a release not published, no published digest). */
const UNPUBLISHED =
  /\b(not published yet|no (?:sha-?256 |sha256 )?digest (?:is |was )?published)\b/i;

/** The entries once each: the same id, or the same label and reason, counts one item. */
function dedupeNotices(notices) {
  const seenId = new Set();
  const seenText = new Set();
  const out = [];
  for (const entry of notices || []) {
    const item = normalise(entry, "");
    if (!item) continue;
    const text = `${item.label}|${item.reason}`.toLowerCase();
    if (seenId.has(item.id) || seenText.has(text)) continue;
    seenId.add(item.id);
    seenText.add(text);
    out.push(item);
  }
  return out;
}

/** Ids already listed by this process; a command starts clean with `resetListed()`. */
const listedHere = new Set();
function resetListed() {
  listedHere.clear();
}

/** The ids another process of this command listed (FRIDAY_NOTICE_LIST_FILE is a temp file the command owns). */
function listedByCommand(env) {
  const file = String(env.FRIDAY_NOTICE_LIST_FILE || "");
  if (!file) return { file: "", ids: new Set() };
  try {
    return { file, ids: new Set(JSON.parse(fs.readFileSync(file, "utf8"))) };
  } catch {
    return { file, ids: new Set() };
  }
}

/**
 * The closing block of a step, printed ONCE per command: the first call lists every real failure (after the dedupe, with
 * the real count); a later call of the same command, in this process or in a child that shares
 * FRIDAY_NOTICE_LIST_FILE, prints one line instead. Items that are not a fault (see isRealFailure) are one count line.
 */
function summaryLinesOnce(notices, { env = process.env, owner = "" } = {}) {
  const items = dedupeNotices(notices);
  const real = items.filter(isRealFailure);
  const optional = items.length - real.length;
  const lines = [];
  if (real.length && !ownsSummary(owner, env)) {
    lines.push(...childSummaryLines(real.length, { env }));
  } else if (real.length) {
    const shared = listedByCommand(env);
    if (real.every((item) => listedHere.has(item.id) || shared.ids.has(item.id))) {
      lines.push(
        `${PREFIX} ${real.length} item(s) still open (listed above); finish them in ${WHERE}`,
      );
    } else {
      lines.push(...summaryLines(real, { env, owner }));
      markListed(real, shared);
    }
  }
  if (optional && ownsSummary(owner, env)) {
    lines.push(
      `${PREFIX} ${optional} optional item(s) are off or not needed on this PC (not a fault; Install Manager lists them)`,
    );
  }
  return lines;
}

/** Remembers `items` as listed in this process and in the command's shared record (best effort). */
function markListed(items, shared) {
  for (const item of items) listedHere.add(item.id);
  if (!shared.file) return;
  try {
    fs.writeFileSync(shared.file, JSON.stringify([...new Set([...shared.ids, ...listedHere])]));
  } catch {
    /* the guard is best effort: the list may then print twice */
  }
}

/**
 * The eleven stages of `npm run setup` (`Step N of 11`), each with the stamps its work records
 * (scripts/verified-stamp.cjs). The names are the titles setup prints, in this order; the last stage downloads nothing.
 * `training-envs` is counted under stage 10 (the tuning kits) and `candidates` under stage 7 (the chat models). The order follows what
 * depends on what: the environment and the tools, the Python packages, the GPU libraries, the model runners, the models, the tuning kits.
 */
const STAGES = [
  { n: 1, name: "Node + Electron", stamps: ["node-deps"] },
  { n: 2, name: "Toolchain", stamps: ["toolchain"] },
  { n: 3, name: "Agent tools", stamps: ["agent-tools"] },
  { n: 4, name: "Python packages and runtimes", stamps: ["runtimes", "voice-runtimes"] },
  { n: 5, name: "GPU libraries", stamps: ["gpu-libs"] },
  { n: 6, name: "Model runners", stamps: ["engines"] },
  { n: 7, name: "Chat models (fast + best)", stamps: ["ollama-models", "local-models"] },
  { n: 8, name: "Voice packs and models", stamps: ["voice-packs", "voice-models"] },
  { n: 9, name: "Packs for the EXE", stamps: ["exe-packs"] },
  { n: 10, name: "Tuning kits", stamps: ["training-envs"] },
  { n: 11, name: "Final check (no downloads)", stamps: ["environment"] },
];
/** The stage an item that needs the owner belongs to when the notice names none and no ITEM_STAGE rule matches. */
const KIND_STAGE = { tool: 2, package: 4, runtime: 4, pack: 9, model: 7, voice: 8, other: 11 };

/**
 * Which stage owns an item, as data (the first match wins; ids are compared in lower case). A notice's own `stage` beats
 * all of it; the kind (KIND_STAGE) is the last word. Without this table an agent tool (Maven, Gradle) would be counted under
 * the toolchain, an Ollama runtime row under Python, and the speech rows of the final check under a stage that never ran them.
 */
/** The id as a slug ("tool:Tesseract OCR" and "tool:tesseract-ocr" are the same item: notices are recorded with either). */
const slugOf = (id) =>
  String(id)
    .toLowerCase()
    .replace(/[^a-z0-9:]+/g, "-")
    .replace(/-+$/g, "");
const TOOLCHAIN_IDS = new Set([
  "tool:node-js",
  "tool:npm",
  "tool:python",
  "tool:git",
  "tool:powershell",
  "tool:ffmpeg",
  "tool:tesseract-ocr",
  "tool:tesseract-language-pack-hindi-hin",
  "tool:visual-c-2015-2022-redistributable",
]);
const ITEM_STAGE = [
  // The training kit (stage 10), whether setup-training or the final check names it.
  [/^(?:tool:training-|other:training-kit)/, 10],
  // The GPU libraries are stage 5; the Ollama and llama.cpp runtimes are stage 6; the local answer check that follows the chat
  // models is stage 7; the voice runtimes belong to the Python step (4) and the voice packs to stage 8.
  [/^(?:runtime:(?:gpu-libs|cuda-libs)|package:onnxruntime-gpu)$/, 5],
  [/^runtime:ollama-answers$/, 7],
  [/^runtime:(?:ollama|ollama-setup|ollama-update|llamacpp-runtime|llamacpp-gpu|engines)$/, 6],
  [/^runtime:voice-runtimes$/, 4],
  [/^voice:voice-packs$/, 8],
  // Every other tool is an agent tool (stage 3) unless the toolchain installs it (stage 2).
  [/^tool:/, 3, (id) => !TOOLCHAIN_IDS.has(slugOf(id))],
];

/** The stage that owns a notice: its own `stage`, then ITEM_STAGE, then its kind, else the final check. */
function stageOf(item) {
  if (item && item.stage) return item.stage;
  const id = String((item && item.id) || "").toLowerCase();
  for (const [pattern, stage, when] of ITEM_STAGE) {
    if (pattern.test(id) && (!when || when(id))) return stage;
  }
  return KIND_STAGE[item && item.kind] || 11;
}

/** Whole minutes from the ISO time `at` to `now` (0 when unreadable). */
function minutesSince(at, now = Date.now()) {
  const then = Date.parse(at);
  return Number.isFinite(then) ? Math.max(0, Math.floor((now - then) / 60000)) : 0;
}

/** `5 min ago` under an hour, `2 h ago` from then on (a minute at least: the table cell has a fixed width). */
function agoText(minutes) {
  const m = Math.max(1, Math.floor(Number(minutes) || 0));
  return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
}

/**
 * Items that are never a blocker whatever recorded them: the environment check shows them as NOTICE, so the closing table
 * does too (never FAILED), with the command that really repairs them (`npm run doctor` does not touch an optional build).
 * The ONNX Runtime GPU build is one: the CPU build keeps FRIDAY running and phase `gpu-libs` of step 5 retries the GPU one.
 */
const NOTICE_ONLY = Object.freeze({
  "package:onnxruntime-gpu": "node scripts/setup-python.cjs --phase gpu-libs",
});

/**
 * The word the closing table counts a notice under: NEEDS YOU (only the owner can finish it), FAILED (tried and did not
 * work), SKIPPED (left out on purpose) or NOTICE (a warning that is not counted). An explicit `state` of the entry says
 * which; without one the owner flag, the planned-skip flags and the reason decide (isRealFailure).
 */
function itemState(entry) {
  const item = normalise(entry, "");
  if (!item) return "NOTICE";
  if (item.owner === true || item.state === "needs-you") return "NEEDS YOU";
  if (NOTICE_ONLY[item.id.toLowerCase()] && item.state !== "skipped" && !item.optional)
    return "NOTICE";
  if (item.state === "failed") return "FAILED";
  if (item.state === "skipped" || item.intentional === true || item.optional === true)
    return "SKIPPED";
  if (item.state === "notice") return "NOTICE";
  return isRealFailure(item) ? "FAILED" : "SKIPPED";
}

/** The command or action that finishes an item: its own repair line, never a bare `npm run doctor`. */
function nextFor(item, state, stage) {
  const repair = String(item.repair || "").trim();
  if (repair && !/^npm run doctor$/i.test(repair)) return repair;
  if (NOTICE_ONLY[String(item.id || "").toLowerCase()]) return NOTICE_ONLY[item.id.toLowerCase()];
  if (state === "NEEDS YOU") return "do it yourself, then run npm run setup";
  if (state === "SKIPPED") return "Install Manager / Models adds it";
  return item.installManagerId
    ? "Install Manager / Models, or npm run setup"
    : `npm run setup (continues at step ${stage})`;
}

/** The row name of an installable model (doctor-probes MODEL_LABELS), or the text itself when it names none. */
function skipLabel(item) {
  const text = String(item || "").trim();
  try {
    return require("./doctor-probes.cjs").MODEL_LABELS[text] || text;
  } catch {
    return text;
  }
}

const RERUN = "FRIDAY_FORCE=1 npm run setup repeats it";
const STATE_ORDER = ["FAILED", "NEEDS YOU", "SKIPPED", "KEPT", "NOTICE"];

/**
 * What the closing table of `npm run setup` says, as data: one row per stage with its five counts, and one reason per item
 * that needs a word. `tallies` (verified-stamp.readTally: every phase, pass or fail) win over `stamps` (a clean pass only); a
 * stage with neither but a stamp from before this run was reused (KEPT, "verified N min ago"); a stage with nothing, in a
 * run that `stoppedAt` a step, is FAILED ("not reached: setup stopped at step N"), and in a run that did not stop it is
 * SKIPPED ("no result was recorded in this run"). FAILED counts the larger of the stage's failed tally and its failed
 * notices. Pure.
 */
function resultModel({
  stamps = {},
  tallies = {},
  earlier = {},
  now = Date.now(),
  notices = [],
  stoppedAt = 0,
  failure = "",
} = {}) {
  const list = dedupeNotices(notices);
  const stopped = Number(stoppedAt) > 0 ? Math.floor(Number(stoppedAt)) : 0;
  const reasons = [];
  const seenSkip = new Set();
  const addSkip = (rawItem, reason, category) => {
    // One row per item: a tally names a model by its job id (`stt-medium`), a notice by the row name of the environment check.
    const item = skipLabel(rawItem);
    const key = String(item || "").toLowerCase();
    if (!item || seenSkip.has(key)) return;
    seenSkip.add(key);
    reasons.push({
      state: "SKIPPED",
      item,
      why: reason || "left out on purpose",
      next: nextFor({}, "SKIPPED", 0),
      at: category,
      offered: true,
    });
  };
  const stages = [];
  for (const stage of STAGES) {
    const names = stage.n === 7 ? [...stage.stamps, "candidates"] : stage.stamps;
    const hits = names.map((name) => tallies[name] || stamps[name]).filter(Boolean);
    const sum = (key) =>
      hits.reduce((n, stamp) => n + ((stamp.counts && stamp.counts[key]) || 0), 0);
    for (const stamp of hits)
      for (const row of stamp.skipped || []) addSkip(row.item, row.reason, stage.n);
    const mine = list.filter((item) => categories.categoryOf(item) === stage.n);
    const failedItems = mine.filter((item) => itemState(item) === "FAILED");
    const row = {
      n: stage.n,
      name: stage.name,
      done: sum("installed"),
      kept: sum("kept"),
      skipped: sum("skipped"),
      failed: Math.max(sum("failed"), failedItems.length),
      needsYou: mine.filter((item) => itemState(item) === "NEEDS YOU").length,
      notices: mine.filter((item) => itemState(item) === "NOTICE").length,
    };
    for (const item of mine) {
      const state = itemState(item);
      if (state === "SKIPPED") continue;
      reasons.push({
        state,
        item: item.label,
        why: item.reason,
        next: nextFor(item, state, stage.n),
        at: stage.n,
      });
    }
    // Failures the stage counted that no notice names: one row for the rest, so the number is never unexplained.
    const unnamed = sum("failed") - failedItems.length;
    if (unnamed > 0) {
      reasons.push({
        state: "FAILED",
        item: stage.name,
        why: `${consoleTable.countText(unnamed)} failed in this step (see the lines above)`,
        next: `npm run setup (continues at step ${stage.n})`,
        at: stage.n,
      });
    }
    const before = hits.length ? [] : stage.stamps.map((name) => earlier[name]).filter(Boolean);
    if (!hits.length && before.length) {
      // Verified before this run started: setup did not run the stage again, and says how long ago it was checked.
      const oldest = Math.max(...before.map((stamp) => minutesSince(stamp.at, now)));
      const present = before.reduce(
        (n, stamp) => n + ((stamp.counts && stamp.counts.installed + stamp.counts.kept) || 0),
        0,
      );
      row.kept = Math.max(1, present);
      reasons.push({
        state: "KEPT",
        item: stage.name,
        why: `verified ${agoText(oldest)}; not repeated`,
        next: RERUN,
        at: stage.n,
      });
    } else if (!hits.length && stopped && stage.n >= stopped) {
      row.failed = Math.max(row.failed, 1);
      if (stage.n === stopped) {
        reasons.push({
          state: "FAILED",
          item: stage.name,
          why: failure ? `setup stopped here: ${failure}` : "setup stopped at this step",
          next: `npm run setup (continues at step ${stage.n})`,
          at: stage.n,
        });
      } else {
        reasons.push({
          state: "FAILED",
          item: stage.name,
          why: `not reached: setup stopped at step ${stopped}`,
          unreached: true,
          next: `npm run setup (continues at step ${stopped})`,
          at: stage.n,
        });
      }
    } else if (!hits.length) {
      row.skipped = 1;
      reasons.push({
        state: "SKIPPED",
        item: stage.name,
        why: "no result was recorded in this run",
        next: "npm run setup",
        at: stage.n,
      });
    } else if (stopped && stage.n === stopped && row.failed === 0) {
      // The stage that threw left its tally; it still did not finish.
      row.failed = 1;
      reasons.push({
        state: "FAILED",
        item: stage.name,
        why: failure ? `setup stopped here: ${failure}` : "setup stopped at this step",
        next: `npm run setup (continues at step ${stage.n})`,
        at: stage.n,
      });
    }
    stages.push(row);
  }
  for (const item of list) {
    if (itemState(item) === "SKIPPED")
      addSkip(item.label, item.reason, categories.categoryOf(item));
  }
  reasons.sort(
    (a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || a.at - b.at,
  );
  const total = (key) => stages.reduce((n, stage) => n + stage[key], 0);
  return {
    stages,
    reasons,
    totals: {
      done: total("done"),
      kept: total("kept"),
      skipped: total("skipped"),
      failed: total("failed"),
      needsYou: total("needsYou"),
      notices: total("notices"),
    },
  };
}

const NUMBER_COLUMN = { align: "right", cut: "never" };
const STAGE_COLUMNS = [
  { key: "stage", title: "STAGE", wrap: true },
  { key: "done", title: "DONE", ...NUMBER_COLUMN },
  { key: "kept", title: "KEPT", ...NUMBER_COLUMN },
  { key: "skipped", title: "SKIPPED", ...NUMBER_COLUMN },
  { key: "failed", title: "FAILED", ...NUMBER_COLUMN },
  { key: "needs", title: "NEEDS YOU", ...NUMBER_COLUMN },
];
const REASON_COLUMNS = [
  { key: "state", title: "STATE", cut: "never" },
  { key: "item", title: "ITEM", wrap: true },
  { key: "why", title: "WHY", wrap: true },
  { key: "next", title: "NEXT", wrap: true, hold: true },
];

/**
 * The closing tables of `npm run setup` (step 11), by category in the order of the steps. First the tally,
 * STAGE | DONE | KEPT | SKIPPED | FAILED | NEEDS YOU, a row per category with all five numbers (a category that fully
 * passes is only that row). Then, for each category that has something to say, `Step N  <title>` with its open items
 * (STATE | ITEM | WHY | NEXT: failed, needs the owner, a notice, a stage that did not run or was reused, each with its one
 * command) and, under them, the items it only offers (`Offered, not installed`, one line each). The category of an item is
 * decided once (scripts/setup-categories.cjs). Built by resultModel; every line is at most `width` columns. Pure.
 */
function resultTable({ width = consoleTable.lineWidth(), ...input } = {}) {
  const model = resultModel(input);
  const lines = consoleTable
    .renderTable(
      model.stages.map((stage) => ({
        stage: stage.name,
        done: String(stage.done),
        kept: String(stage.kept),
        skipped: String(stage.skipped),
        failed: String(stage.failed),
        needs: String(stage.needsYou),
      })),
      STAGE_COLUMNS,
      { width: width + 1 },
    )
    .split("\n");
  const unreached = model.reasons.filter((reason) => reason.unreached);
  for (const { n } of STAGES) {
    const block = categories.categoryBlock({
      n,
      width,
      columns: REASON_COLUMNS,
      rows: model.reasons
        .filter((reason) => reason.at === n && !reason.offered && !reason.unreached)
        .map(({ state, item, why, next }) => ({ state, item, why, next })),
      offered: model.reasons
        .filter((reason) => reason.at === n && reason.offered)
        .map(({ item, why }) => ({ name: item, why })),
    });
    if (block.length) lines.push("", ...block);
  }
  // The steps a stopped run never reached are one block, not one per step.
  if (unreached.length) {
    const steps = unreached.map((reason) => reason.at);
    const range = steps.every((n, at) => at === 0 || n === steps[at - 1] + 1)
      ? `${steps[0]} to ${steps[steps.length - 1]}`
      : steps.join(", ");
    lines.push(
      "",
      `${steps.length === 1 ? "Step" : "Steps"} ${steps.length === 1 ? steps[0] : range}  not reached`,
      ...consoleTable
        .renderTable(
          [{ state: "FAILED", ...unreached[0], item: "these steps" }].map(
            ({ state, item, why, next }) => ({ state, item, why, next }),
          ),
          REASON_COLUMNS,
          { width: width + 1 },
        )
        .split("\n"),
    );
  }
  return lines;
}

/** The planned download size: FRIDAY_PLAN_BYTES, else download.totalBytes of <root>/runtime/setup-plan.json, else 0. */
function planBytes(env, root) {
  const fromEnv = Number(String((env && env.FRIDAY_PLAN_BYTES) || "").trim());
  if (fromEnv > 0) return fromEnv;
  if (!root) return 0;
  try {
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "setup-plan.json"), "utf8"),
    );
    const total = Number(record && record.download && record.download.totalBytes);
    return total > 0 ? total : 0;
  } catch {
    return 0;
  }
}

/** One line, wrapped under itself only when it is wider than `width` (a normal line keeps its own spacing). */
function fitLine(text, width) {
  return consoleTable.displayWidth(text) <= width
    ? [text]
    : consoleTable.say(text, { width, prefix: "" }).split("\n");
}

/**
 * The closing lines before SETUP PASS: what this run downloaded and the plan (both through the one byte formatter, so the same
 * bytes read the same everywhere) and the verdict: READY TO BUILD, NOT READY with the number of items that need the owner, or
 * NOT READY with the step setup stopped at. Pure.
 */
function closingLines({
  tallies = {},
  notices = [],
  env = process.env,
  root = "",
  stoppedAt = 0,
  width = consoleTable.lineWidth(),
} = {}) {
  const bytes = Object.values(tallies).reduce((n, t) => n + ((t.counts && t.counts.bytes) || 0), 0);
  const plan = planBytes(env, root);
  const open = dedupeNotices(notices).filter((item) => itemState(item) === "NEEDS YOU").length;
  const stopped = Number(stoppedAt) > 0 ? Math.floor(Number(stoppedAt)) : 0;
  const verdict = stopped
    ? `NOT READY  setup stopped at step ${stopped}; run npm run setup again`
    : open
      ? `NOT READY  ${consoleTable.countText(open)} ${open === 1 ? "needs" : "need"} you (listed above)`
      : "READY TO BUILD  npm run build:win";
  return [
    ...fitLine(
      `Downloaded this run ${consoleTable.formatBytes(bytes)}${plan > 0 ? ` (plan ${consoleTable.formatBytes(plan)})` : ""}`,
      width,
    ),
    ...fitLine(verdict, width),
  ];
}

/** This run's tallies, clean-pass stamps, the stamps of stages verified before it, and the notice record. */
function readRun({ root, since = "", env = process.env, now = Date.now() } = {}) {
  const stamps = require("./verified-stamp.cjs");
  const floor =
    since || String(env.FRIDAY_RUN_STARTED || "") || now - stamps.verifiedMinutes(env) * 60000;
  const thisRun = stamps.readStamps({ root, since: floor, now });
  // Stamps inside the window that this run did not write: the stage was verified before it and was not run again.
  const earlier = Object.fromEntries(
    Object.entries(
      stamps.readStamps({ root, since: now - stamps.verifiedMinutes(env) * 60000, now }),
    ).filter(([name]) => !thisRun[name]),
  );
  return {
    stamps: thisRun,
    earlier,
    tallies: stamps.readTally({ root, since: floor }),
    notices: readNotices(root),
  };
}

/**
 * What `--result setup` prints: the stage table, the reasons table and the closing lines, at the width of the console
 * (FRIDAY_COLUMNS, else the terminal, never under 60 or over 80). `stoppedAt` and `failure` come from a setup that stopped.
 * Never throws.
 */
function resultLines({
  root,
  since = "",
  env = process.env,
  now = Date.now(),
  stoppedAt = 0,
  failure = "",
} = {}) {
  try {
    const run = readRun({ root, since, env, now });
    const width = consoleTable.lineWidth(env);
    return [
      ...resultTable({ ...run, now, width, stoppedAt, failure }),
      "",
      ...closingLines({ ...run, env, root, stoppedAt, width }),
    ];
  } catch {
    return [];
  }
}

/** `{ done, kept, skipped, failed, needsYou }` of this run (the totals row of the stage table). Never throws. */
function resultTotals({
  root,
  since = "",
  env = process.env,
  now = Date.now(),
  stoppedAt = 0,
  failure = "",
} = {}) {
  try {
    return resultModel({ ...readRun({ root, since, env, now }), now, stoppedAt, failure }).totals;
  } catch {
    return { done: 0, kept: 0, skipped: 0, failed: 0, needsYou: 0, notices: 0 };
  }
}

/** `--name value` pairs after the command; a flag with no value is "". Pure. */
function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (!arg.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || String(next).startsWith("--")) out[arg.slice(2)] = "";
    else {
      out[arg.slice(2)] = String(next);
      i += 1;
    }
  }
  return out;
}

/**
 * The CLI the PowerShell setup calls: `record` or `clear`, quiet (the caller prints its own line), never throws.
 * Returns what it did ("recorded", "cleared", "unchanged", "ignored") so a test can read it; the exit code is always 0.
 */
function runCli(argv = process.argv.slice(2), { log = console.log, env = process.env } = {}) {
  try {
    const [command, ...rest] = argv;
    const flags = parseCliArgs(command === "--result" ? rest.slice(1) : rest);
    const root = flags.root || undefined;
    if (command === "--result") {
      if (rest[0] !== "setup") return "ignored";
      const options = {
        ...(root ? { root } : {}),
        since: flags.since || "",
        env,
        stoppedAt: Number(flags["stopped-at"]) || 0,
        failure: cleanText(flags.failure, 300),
      };
      if (flags.count) {
        const key = {
          failed: "failed",
          "needs-you": "needsYou",
          skipped: "skipped",
          notice: "notices",
        }[flags.count];
        log(String(key ? resultTotals(options)[key] : 0));
        return "count";
      }
      for (const text of resultLines(options)) log(text);
      return "result";
    }
    const id = cleanText(flags.id, 120);
    if (!id) return "ignored";
    if (command === "record") {
      const line = recordNotice(
        {
          id,
          kind: flags.kind,
          label: flags.label,
          reason: flags.reason,
          repair: flags.repair,
          installManagerId: flags["install-manager-id"],
          owner: flags.owner !== undefined && !/^(0|false|no)$/i.test(flags.owner),
          state: flags.state,
          stage: flags.stage,
        },
        { root, print: false },
      );
      return line ? "recorded" : "ignored";
    }
    if (command === "clear") return clearNotice(id, { root }) ? "cleared" : "unchanged";
    return "ignored";
  } catch {
    return "ignored";
  }
}

if (require.main === module) {
  runCli();
  process.exit(0);
}

module.exports = {
  FILE_NAME,
  KINDS,
  WHERE,
  isStrict,
  noticesFile,
  readNotices,
  recordNotice,
  clearNotice,
  formatNotice,
  STAGES,
  summaryOwner,
  ownsSummary,
  wrap,
  childSummaryLine,
  childSummaryLines,
  stageOf,
  ITEM_STAGE,
  summaryLines,
  summaryLinesOnce,
  itemState,
  resultModel,
  resultTable,
  closingLines,
  resultLines,
  resultTotals,
  minutesSince,
  agoText,
  isRealFailure,
  dedupeNotices,
  resetListed,
  parseCliArgs,
  runCli,
};
