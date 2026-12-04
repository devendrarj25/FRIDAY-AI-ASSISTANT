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
 *     --label X --reason Y [--repair CMD] [--install-manager-id ID] [--root DIR]
 *   node scripts/setup-notices.cjs clear --id <kind:id> [--root DIR]
 * The CLI is best effort and always exits 0, so a record that cannot be written never stops a step.
 *   node scripts/setup-notices.cjs --result setup [--root DIR] [--since ISO]
 * prints the ONE closing table of `npm run setup` (STAGE | INSTALLED | KEPT | SKIPPED | NEEDS YOU, built from the stamps
 * of this run in <FRIDAY_ROOT>/runtime/verified-stamps.json) and, once and only when something is open, the list of items
 * that could not be finished.
 *
 * One command prints each block once: the top-level command (setup, doctor or build) sets FRIDAY_SUMMARY_OWNER to its own
 * name; every child it starts prints only "N item(s) open, listed at the end" and the owner prints the list.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const consoleTable = require("./console-table.cjs");

const FILE_NAME = "setup-notices.json";
const KINDS = ["tool", "model", "package", "pack", "voice", "runtime", "other"];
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
  return `[friday] NOTICE ${item.label}: ${item.reason}. Not a stop: finish it later in ${WHERE}${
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

/** A table cell padded to `width` columns as the eye counts them (a Hindi word takes its real width); ASCII is unchanged. */
const cell = (value, width, align = "left") => consoleTable.pad(String(value), width, align);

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
  return `[friday] ${count} item(s) open, listed at the end`;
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
    return open ? [childSummaryLine(open)] : [];
  }
  return [
    `[friday] ${list.length} item(s) could not be finished here. This does not stop the build; finish them in ${WHERE}:`,
    ...list.map(
      (item) =>
        `[friday]   - ${item.label}: ${item.reason}${item.installManagerId ? ` (${item.installManagerId})` : ""}`,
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
  if (entry.optional === true || entry.intentional === true) return false;
  if (String(entry.id || "").startsWith("friday-core-")) return false;
  return !/^\s*(skipped|optional|off by default|not needed|the plan chose)\b/i.test(
    String(entry.reason || ""),
  );
}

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
    lines.push(childSummaryLine(real.length));
  } else if (real.length) {
    const shared = listedByCommand(env);
    if (real.every((item) => listedHere.has(item.id) || shared.ids.has(item.id))) {
      lines.push(
        `[friday] ${real.length} item(s) still open (listed above); finish them in ${WHERE}`,
      );
    } else {
      lines.push(...summaryLines(real, { env, owner }));
      markListed(real, shared);
    }
  }
  if (optional && ownsSummary(owner, env)) {
    lines.push(
      `[friday] ${optional} optional item(s) are off or not needed on this PC (not a fault; Install Manager lists them)`,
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
 * "Could not be finished (N) -> FRIDAY > Install Manager / Models" and one wrapped row per item: the real failures that
 * the owner cannot fix by hand (an item that needs the owner is in the NEEDS YOU rows, a planned skip in SKIPPED).
 * Printed ONCE per command, and only when N > 0: a later call of the same command returns []. Pure but for that guard.
 */
function couldNotBeFinished(notices, { env = process.env, width = 78 } = {}) {
  const items = dedupeNotices(notices).filter((item) => isRealFailure(item) && item.owner !== true);
  if (!items.length) return [];
  const shared = listedByCommand(env);
  if (items.every((item) => listedHere.has(item.id) || shared.ids.has(item.id))) return [];
  markListed(items, shared);
  return [
    `Could not be finished (${items.length}) -> ${WHERE}`,
    ...items.flatMap((item) => wrap(`  ${item.label}  ${item.reason}`, width, 4)),
  ];
}

/**
 * The eleven stages of `npm run setup` (`Step N of 11`), each with the stamps its work records
 * (scripts/verified-stamp.cjs). The names are the titles setup prints, in this order; the last stage downloads nothing.
 * `training-envs` is counted under stage 9 (the tuning kit) and `candidates` under stage 7 (the chat models).
 */
const STAGES = [
  { n: 1, name: "Node + Electron", stamps: ["node-deps"] },
  { n: 2, name: "Toolchain", stamps: ["toolchain"] },
  { n: 3, name: "Agent tools", stamps: ["agent-tools"] },
  { n: 4, name: "Python + GPU libraries", stamps: ["runtimes"] },
  { n: 5, name: "Packs for the EXE", stamps: ["exe-packs"] },
  { n: 6, name: "Ollama + llama.cpp + Hugging Face", stamps: ["engines"] },
  { n: 7, name: "Chat models (fast + best)", stamps: ["ollama-models", "local-models"] },
  { n: 8, name: "Voice runners and runtimes", stamps: ["voice-runtimes"] },
  { n: 9, name: "Voice packs, tools, libraries and tuning kit", stamps: ["voice-packs"] },
  { n: 10, name: "Voice models", stamps: ["voice-models"] },
  { n: 11, name: "Final check (no downloads)", stamps: ["environment"] },
];
/** The stage an item that needs the owner belongs to when the notice names none. */
const KIND_STAGE = { tool: 2, package: 4, runtime: 4, pack: 5, model: 7, voice: 10, other: 11 };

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
 * The ONE closing table of `npm run setup`: STAGE | INSTALLED | KEPT | SKIPPED | NEEDS YOU, a row per stage, built from the
 * stamps this run recorded (`stamps`, see verified-stamp.readStamps). Under it the SKIPPED rows (`item  reason`: what the
 * stages left out on purpose plus the planned skips of the notice record) and the NEEDS YOU rows (the notices that only the
 * owner can finish: a driver, a restart, WSL, a sign-in). `tallies` (verified-stamp.readTally) win over `stamps`; a stage
 * with neither and no earlier verification prints `not run`. Pure.
 */
function resultTable({
  stamps = {},
  tallies = {},
  earlier = {},
  now = Date.now(),
  notices = [],
  width = 78,
} = {}) {
  const list = dedupeNotices(notices);
  const mine = list.filter((item) => item.owner === true);
  const skippedRows = [];
  const seen = new Set();
  const addSkip = (item, reason) => {
    const key = String(item).toLowerCase();
    if (!item || seen.has(key)) return;
    seen.add(key);
    skippedRows.push({ item, reason });
  };
  // The table is exactly `width` columns: four number columns (34 with their gaps) and the stage name takes the rest, cut
  // with an ellipsis on a narrow console. The three count columns are 23 wide together, the room of a `kept (verified ...)` note.
  const nameWidth = Math.max(20, width - 34);
  const name = (text) => cell(consoleTable.fit(text, nameWidth), nameWidth);
  const head = [
    name("STAGE"),
    cell("INSTALLED", 9, "right"),
    cell("KEPT", 5, "right"),
    cell("SKIPPED", 7, "right"),
    cell("NEEDS YOU", 9, "right"),
  ];
  const rule = "-".repeat(nameWidth + 34);
  const lines = [head.join(" "), rule];
  for (const stage of STAGES) {
    // The run tally (every phase, pass or fail) first, then the clean-pass stamp of the same name.
    const names =
      stage.n === 9
        ? [...stage.stamps, "training-envs"]
        : stage.n === 7
          ? [...stage.stamps, "candidates"]
          : stage.stamps;
    const hits = names.map((name) => tallies[name] || stamps[name]).filter(Boolean);
    const sum = (key) =>
      hits.reduce((n, stamp) => n + ((stamp.counts && stamp.counts[key]) || 0), 0);
    for (const stamp of hits) for (const row of stamp.skipped || []) addSkip(row.item, row.reason);
    const needs = mine.filter(
      (item) => (item.stage || KIND_STAGE[item.kind] || 11) === stage.n,
    ).length;
    const needsText = needs ? String(needs) : "-";
    // A stage that was skipped because it was verified before this run started leaves a stamp older than the run: the row
    // says so (the oldest of its stamps) instead of three dashes, across the three count columns.
    const before = hits.length ? [] : stage.stamps.map((name) => earlier[name]).filter(Boolean);
    if (before.length) {
      const oldest = Math.max(...before.map((stamp) => minutesSince(stamp.at, now)));
      const age = agoText(oldest);
      const kept = `kept (verified ${age})`;
      // The note is wider than the three count columns (a two-digit minute count). With nothing that needs the owner it
      // runs on into the last column (33 columns); otherwise the number keeps its column and the note loses `kept ( )`.
      lines.push(
        needs || consoleTable.displayWidth(kept) <= 23
          ? `${name(stage.name)} ${cell(consoleTable.displayWidth(kept) > 23 ? `verified ${age}` : kept, 23)} ${cell(needsText, 9, "right")}`
          : `${name(stage.name)} ${cell(kept, 33)}`,
      );
      continue;
    }
    if (!hits.length) {
      lines.push(`${name(stage.name)} ${cell("not run", 23)} ${cell(needsText, 9, "right")}`);
      continue;
    }
    lines.push(
      [
        name(stage.name),
        cell(sum("installed"), 9, "right"),
        cell(sum("kept"), 5, "right"),
        cell(sum("skipped"), 7, "right"),
        cell(needsText, 9, "right"),
      ].join(" "),
    );
  }
  lines.push(rule);
  for (const item of list.filter((entry) => entry.intentional === true || entry.optional === true))
    addSkip(item.label, item.reason);
  if (skippedRows.length) {
    lines.push("SKIPPED (left out on purpose; FRIDAY > Install Manager / Models adds them)");
    for (const row of skippedRows)
      lines.push(...wrap(`  ${row.item}  ${row.reason}`.trimEnd(), width, 4));
  }
  if (mine.length) {
    lines.push("NEEDS YOU");
    for (const item of mine) lines.push(...wrap(`  ${item.label}  ${item.reason}`, width, 4));
  }
  return lines;
}

/** `1.4 GB`, `820 MB`, `0 GB` from a byte count. Pure. */
function gbText(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  return n >= 1e8 || n === 0 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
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

/**
 * The two closing lines before SETUP PASS: what this run downloaded (the tally bytes; the plan from FRIDAY_PLAN_BYTES when
 * set) and the verdict, READY TO BUILD or NOT READY with the number of open items that need the owner. Pure.
 */
function closingLines({ tallies = {}, notices = [], env = process.env, root = "" } = {}) {
  const bytes = Object.values(tallies).reduce((n, t) => n + ((t.counts && t.counts.bytes) || 0), 0);
  const plan = planBytes(env, root);
  const open = dedupeNotices(notices).filter((item) => item.owner === true).length;
  return [
    `Downloaded this run ${gbText(bytes)}${plan > 0 ? ` (plan ${gbText(plan)})` : ""}`,
    open
      ? `NOT READY  ${open} item(s) need you (listed above)`
      : "READY TO BUILD  npm run build:win",
  ];
}

/**
 * What `--result setup` prints: the table of this run's stamps (those newer than `since`; without it, the last
 * FRIDAY_VERIFIED_MINUTES) and, once, the list of the items that could not be finished. Never throws.
 */
function resultLines({ root, since = "", env = process.env, now = Date.now() } = {}) {
  try {
    // The table follows the console: 78 columns, or one less than the console has (never under 60).
    const columns =
      Number(env.FRIDAY_COLUMNS) || Number(process.stdout && process.stdout.columns) || 0;
    const width = columns ? Math.max(60, Math.min(78, columns - 1)) : 78;
    const stamps = require("./verified-stamp.cjs");
    const floor =
      since || String(env.FRIDAY_RUN_STARTED || "") || now - stamps.verifiedMinutes(env) * 60000;
    const open = readNotices(root);
    const thisRun = stamps.readStamps({ root, since: floor, now });
    // Stamps inside the window that this run did not write: the stage was verified before it and was not run again.
    const earlier = Object.fromEntries(
      Object.entries(
        stamps.readStamps({ root, since: now - stamps.verifiedMinutes(env) * 60000, now }),
      ).filter(([name]) => !thisRun[name]),
    );
    const tallies = stamps.readTally({ root, since: floor });
    return [
      ...resultTable({ stamps: thisRun, tallies, earlier, now, notices: open, width }),
      ...couldNotBeFinished(open, { env, width }),
      ...closingLines({ tallies, notices: open, env, root }),
    ];
  } catch {
    return [];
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
      const lines = resultLines({ ...(root ? { root } : {}), since: flags.since || "", env });
      for (const text of lines) log(text);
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
  summaryLines,
  summaryLinesOnce,
  couldNotBeFinished,
  resultTable,
  closingLines,
  gbText,
  resultLines,
  minutesSince,
  agoText,
  isRealFailure,
  dedupeNotices,
  resetListed,
  parseCliArgs,
  runCli,
};
