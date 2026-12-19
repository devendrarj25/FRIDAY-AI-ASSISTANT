/**
 * Setup notices: the one place where setup, Doctor and the build record what could not be finished.
 *
 * A failed download is a NOTICE, never a stop: the step prints one line, records the item here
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
 * prints the ONE closing table of `npm run setup` (STAGE | DONE | KEPT | FAILED | NEEDS YOU, built from the tallies
 * and stamps of this run in <FRIDAY_ROOT>/runtime), then a reasons table (STATE | ITEM | WHY | NEXT) for every category with a
 * FAILED, NEEDS YOU or NOTICE row, the bytes downloaded and the ONE readiness verdict (scripts/setup-readiness.cjs): READY TO BUILD
 * (with a `Later:` line when items install later from Install Manager / Models) or NOT READY FOR BUILD with a `Fix:` line per
 * required item. `--count failed|notice|required|later` prints only the number of FAILED (or NOTICE, or open REQUIRED, or open
 * LATER) items (the SETUP PASS line names them); `record` also takes `--required` or `--later`; `--stopped-at N` marks a run that stopped at step N.
 *
 * One command prints each block once: the top-level command (setup, doctor or build) sets FRIDAY_SUMMARY_OWNER to its own
 * name; every child it starts prints only "N items open, listed at the end" and the owner prints the list.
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
    repair: cleanText(entry.repair || "npm run doctor", 300),
    at: cleanText(entry.at || now, 40),
    // An item the owner never needed (off by default, optional): kept out of the failure count and the NOTICE rows.
    ...(entry.optional === true ? { optional: true } : {}),
    // A planned skip (FRIDAY Core is off by default, the plan chose another size): shown only as SKIPPED, never a NOTICE
    // and never in "could not be finished".
    ...(entry.intentional === true ? { intentional: true } : {}),
    // Only the owner can finish it (a driver, a restart, WSL, a sign-in): the NEEDS YOU column of the closing table.
    ...(entry.owner === true ? { owner: true } : {}),
    // A failure no retry fixes (the source is gone, the package has no build for this PC): the writer that knows says so and
    // Doctor reads it; without the field nothing is claimed.
    ...(entry.permanent === true ? { permanent: true } : {}),
    // Whether the build and the running app need it (true) or FRIDAY installs it later from Install Manager / Models (false);
    // without the field scripts/setup-categories.cjs requirementOf decides.
    ...(typeof entry.required === "boolean" ? { required: entry.required } : {}),
    // How the closing table counts it when the kind of notice does not say: failed, skipped, needs-you or notice.
    ...(NOTICE_STATES.includes(entry.state) ? { state: entry.state } : {}),
    // The setup stage it belongs to (1 to 11); without one scripts/setup-categories.cjs decides (stageOf).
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
    require("./atomic-json.cjs").atomicWriteJson(file, {
      schema: 1,
      stages: STAGE_COUNT,
      notices,
    });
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
  const all = readNotices(root);
  // Another writer of the same item may not know its Install Manager row: the one already recorded stays.
  const before = all.find((old) => old.id === item.id);
  if (!item.installManagerId && before && before.installManagerId)
    item.installManagerId = before.installManagerId;
  const list = all.filter((old) => old.id !== item.id);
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

/**
 * The notices a step may count while setup is still running. setup names its step (FRIDAY_STEP) and the run's start
 * (FRIDAY_RUN_STARTED): an item recorded by an EARLIER run for a LATER step has not been looked at again yet, so the count
 * of Steps 3 and 4 does not include it; the closing list still does. Without both facts every notice counts, as before.
 */
function countableNow(notices, env = process.env) {
  const step = Number(env && env.FRIDAY_STEP);
  const started = Date.parse(String((env && env.FRIDAY_RUN_STARTED) || ""));
  if (!Number.isInteger(step) || step < 1 || !Number.isFinite(started)) return notices || [];
  return (notices || []).filter((entry) => {
    // A notice that names no stage (the voice and model writers record none) is placed by its category, like the closing list.
    const stage = categories.categoryOf(entry);
    if (!Number.isInteger(stage) || stage <= step) return true;
    const at = Date.parse(String((entry && entry.at) || ""));
    return Number.isFinite(at) && at >= started;
  });
}

/** The line a child of a command prints instead of the list: the owner prints the list at the end. */
function childSummaryLine(count) {
  return `${PREFIX} ${consoleTable.countText(count)} open, listed at the end`;
}

/** The line for what FRIDAY installs later: informational, never part of the open count; it has its own heading at the end. */
function childLaterLine(count) {
  return `${PREFIX} ${consoleTable.countText(count)} for later in ${WHERE}, listed at the end`;
}

/**
 * The two counts a child prints, split the way the closing lists split them: `open` is every real failure the build or the
 * running app needs (the blocker and notice rows listed under "open"), `later` the real failures FRIDAY installs later (the
 * "Later" list). An item is counted once; one that is not a fault is in neither. Pure.
 */
function openAndLater(notices, env = process.env) {
  const real = dedupeNotices(countableNow(notices, env)).filter(isRealFailure);
  const open = real.filter((item) => categories.blocksBuild(item, env)).length;
  return { open, later: real.length - open };
}

/**
 * The child line of a step, printed only when the open count CHANGED since the last child line of this command: every step
 * of a setup run would otherwise repeat "9 items open" after each of its lines. The last count is kept next to the
 * command's shared list file (FRIDAY_NOTICE_LIST_FILE, `<file>.open`); without that file (a step run alone) it always
 * prints. A count of 0 prints nothing. Best effort.
 */
function childSummaryLines(count, { env = process.env, later = 0 } = {}) {
  const laterCount = later > 0 ? later : 0;
  const shown = (counted) => [
    ...(counted > 0 ? [childSummaryLine(counted)] : []),
    ...(laterCount > 0 ? [childLaterLine(laterCount)] : []),
  ];
  if (!(count > 0) && !(laterCount > 0)) return [];
  const file = String((env && env.FRIDAY_NOTICE_LIST_FILE) || "");
  if (!file) return shown(count);
  const memo = `${file}.open`;
  // The memo belongs to one run: it names the list file's creation time, so a later run that reuses the same process id
  // (and file name) never inherits an older count; a memo whose list file is gone is removed.
  let born = "";
  try {
    born = String(Math.round(fs.statSync(file).birthtimeMs));
  } catch {
    /* no list file yet */
  }
  const stamp = `${count}+${laterCount}@${born}`;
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
  return shown(count);
}

/**
 * The closing block of a step or of Doctor: one line per open notice, or [] when there are none. A child of a setup,
 * Doctor or build run (see ownsSummary; pass `owner` when the caller is the owner) prints one line only.
 */
function summaryLines(
  notices,
  { env = process.env, owner = "", header = "", byCategory = false } = {},
) {
  const list = (notices || []).map((entry) => normalise(entry, "")).filter(Boolean);
  if (!list.length) return [];
  if (!ownsSummary(owner, env)) {
    const { open, later } = openAndLater(list, env);
    return childSummaryLines(open, { env, later });
  }
  const lineOf = (item) =>
    `${PREFIX}   - ${item.label}: ${item.reason}${item.installManagerId ? ` (${item.installManagerId})` : ""}`;
  const head =
    header ||
    `${PREFIX} ${consoleTable.countText(list.length)} could not be finished here. This does not stop the build; finish them in ${WHERE}:`;
  if (!byCategory) return [head, ...list.map(lineOf)];
  // One block per setup category, in setup order (the order `npm run setup` ran in); an item sits in one place.
  const lines = [head];
  for (const category of categories.CATEGORIES) {
    const own = list.filter((item) => categories.categoryOf(item) === category.n);
    if (!own.length) continue;
    const width = consoleTable.lineWidth(env);
    lines.push(
      `${PREFIX} Step ${category.n}  ${category.title}`,
      ...own.flatMap((item) => wrap(lineOf(item), width, `${PREFIX}     `.length)),
    );
  }
  return lines;
}

/**
 * False for an item that is not a fault: an entry marked `optional` or `intentional`, one whose `state` is "skipped" (a
 * planned decision, recorded as a field by the stage that made it) and the FRIDAY Core files (Core is off until its A/B
 * result says otherwise). The decision is read from those fields, never from the words of the reason. Only a real failure
 * is counted, listed and turned into a NOTICE row of Doctor.
 */
function isRealFailure(entry) {
  if (!entry) return false;
  if (entry.optional === true || entry.intentional === true || entry.state === "skipped")
    return false;
  if (entry.state === "failed") return true;
  if (String(entry.id || "").startsWith("friday-core-")) return false;
  // The word was chosen on purpose (the final check prints NOTICE, an owner item says NEEDS YOU): the item is open.
  if (entry.state === "notice" || entry.state === "needs-you" || entry.owner === true) return true;
  // Nothing to fetch yet (the release asset is not published, no digest is published): not a fault of this PC.
  return !UNPUBLISHED.test(String(entry.reason || ""));
}

/** The Install Manager id (or the item id) that names a later item in FRIDAY > Install Manager / Models. */
function laterHintOf(entry) {
  const item = normalise(entry, "");
  if (!item) return "";
  const id = String(item.installManagerId || item.id || "");
  return id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
}

/** Item ids only the owner can finish (never an Install Manager row): a restart, free disk, a busy port, long paths, winget. */
const OWNER_ONLY_ID = /^(?:restart-pending|disk(?::[\w-]+)?|port-[\w-]+|long-paths|winget)$/i;

/** True for an owner-only id, with or without a `kind:` prefix. */
const ownerIdOf = (id) =>
  OWNER_ONLY_ID.test(id) || OWNER_ONLY_ID.test(String(id).replace(/^[a-z]+:/i, ""));

/** True when only the owner can finish the item, so the later list names the action and not an Install Manager id. */
function isOwnerOnly(entry) {
  const item = normalise(entry, "");
  if (!item) return false;
  return (
    ownerIdOf(item.id) ||
    item.state === "needs-you" ||
    (item.owner === true && !item.installManagerId && !["model", "voice"].includes(item.kind))
  );
}

/** What the owner does for an owner-only item: its own repair when it has one, a restart in words, else the reason. */
function ownerActionOf(item) {
  if (/(?:^|:)restart-pending$/i.test(item.id)) return "restart Windows, then start the build";
  const own = String(item.repair || "").trim();
  if (own && own !== "npm run doctor") return own;
  return item.reason;
}

/**
 * The short list of what FRIDAY installs later: a heading and one line per item (its label and the Install Manager id),
 * with no reason and no command. [] when there is none. Never part of any NOTICE or STILL BROKEN count.
 */
function laterLines(list, { env = process.env } = {}) {
  const items = dedupeNotices(list);
  if (!items.length) return [];
  const width = consoleTable.lineWidth(env);
  return [
    `${PREFIX} ${items.every(isOwnerOnly) ? "Waiting for you" : `Later, in ${WHERE}`}:`,
    ...items.flatMap((item) => {
      // An item only the owner can finish names the action, never an Install Manager id.
      if (isOwnerOnly(item))
        return wrap(
          `${PREFIX}   - ${item.label}: ${ownerActionOf(item)}`,
          width,
          `${PREFIX}     `.length,
        );
      const hint = laterHintOf(item);
      return wrap(
        `${PREFIX}   - ${item.label}${hint && hint !== item.label ? ` (${hint})` : ""}`,
        width,
        `${PREFIX}     `.length,
      );
    }),
  ];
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
function summaryLinesOnce(
  notices,
  { env = process.env, owner = "", header = "", byCategory = false } = {},
) {
  const items = dedupeNotices(notices);
  const real = items.filter(isRealFailure);
  const lines = [];
  if (real.length && !ownsSummary(owner, env)) {
    const { open, later } = openAndLater(real, env);
    lines.push(...childSummaryLines(open, { env, later }));
  } else if (real.length) {
    const shared = listedByCommand(env);
    if (real.every((item) => listedHere.has(item.id) || shared.ids.has(item.id))) {
      lines.push(
        `${PREFIX} ${consoleTable.countText(real.length)} still open (listed above); finish them in ${WHERE}`,
      );
    } else {
      lines.push(...summaryLines(real, { env, owner, header, byCategory }));
      markListed(real, shared);
    }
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
/**
 * The stage that owns a notice. One place decides it, scripts/setup-categories.cjs categoryOf (its own `stage`, then the id
 * rules, the repair phase, the id prefix, the kind, else the final check), so the closing table, its skip list and this
 * answer can never put one item in two stages.
 */
function stageOf(item) {
  return categories.categoryOf(item);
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
 * work), SKIPPED (not planned for this PC) or NOTICE (a warning that is not counted). An explicit `state` of the entry says
 * which; without one the owner flag and the planned-skip fields decide (isRealFailure).
 */
function itemState(entry) {
  const item = normalise(entry, "");
  if (!item) return "NOTICE";
  if (item.owner === true || item.state === "needs-you") return "NEEDS YOU";
  if (NOTICE_ONLY[item.id.toLowerCase()] && item.state !== "skipped" && !item.optional)
    return "NOTICE";
  if (item.state === "failed") return categories.blocksBuild(item) ? "FAILED" : "NOTICE";
  if (item.state === "skipped" || item.intentional === true || item.optional === true)
    return "SKIPPED";
  const required = categories.blocksBuild(item);
  // A required item that is open is FAILED whatever word the recorder chose; a later one is only ever a NOTICE.
  if (item.state === "notice") return required ? "FAILED" : "NOTICE";
  if (!isRealFailure(item)) return "SKIPPED";
  return required ? "FAILED" : "NOTICE";
}

/** The text of a later item's NEXT cell: nothing to run now, FRIDAY installs it. */
const LATER_NEXT = `later: install from ${WHERE} (npm run doctor repairs it)`;

/** The command that repairs a required item of a stage when the item names none of its own. */
const STAGE_REPAIR = {
  2: "npm run setup (continues at step 2)",
  4: "node scripts/setup-python.cjs --phase runtimes",
  5: "node scripts/setup-python.cjs --phase gpu-libs",
  6: "node scripts/setup-python.cjs --phase engines",
  9: "node scripts/stage-toolchain.cjs",
};

/**
 * The command or action that finishes an item: a later item says FRIDAY installs it; a required item names its own repair
 * line, else the repair of its stage; never a bare `npm run doctor`.
 */
function nextFor(item, state, stage) {
  const repair = String(item.repair || "").trim();
  // An item with its own retry command (the ONNX Runtime GPU build) keeps it; every other later item is installed by FRIDAY.
  if (NOTICE_ONLY[String(item.id || "").toLowerCase()]) return NOTICE_ONLY[item.id.toLowerCase()];
  // A later item only the owner can finish (a restart, free disk) names the action, never the Install Manager.
  if (state === "NOTICE" && isOwnerOnly(item) && !categories.blocksBuild(item))
    return ownerActionOf(item);
  if (state !== "NEEDS YOU" && state !== "SKIPPED" && item.id && !categories.blocksBuild(item))
    return LATER_NEXT;
  // The bare `npm run doctor` and `npm run setup` are not a repair of one item: the stage's own command is named instead.
  if (repair && !/^npm run (?:doctor|setup)$/i.test(repair)) return repair;
  if (state === "NEEDS YOU") return "do it yourself, then run npm run setup";
  if (state === "SKIPPED") return "Install Manager / Models adds it";
  return STAGE_REPAIR[stage] || `npm run setup (continues at step ${stage})`;
}

/**
 * One closing-table row (`{ state, item, why, next, at, cls, id }`) for a notice, or null for a planned skip. The same row
 * feeds the table and the readiness verdict (scripts/setup-readiness.cjs), so they cannot disagree.
 */
function reasonOfNotice(entry) {
  const item = normalise(entry, "");
  if (!item) return null;
  const state = itemState(item);
  if (state === "SKIPPED") return null;
  const at = categories.categoryOf(item);
  return {
    id: item.id,
    state,
    item: item.label,
    why: item.reason,
    next: nextFor(item, state, at),
    at,
    cls: categories.requirementOf(item),
    ...(isOwnerOnly(item) ? { owner: true } : {}),
  };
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
const STATE_ORDER = ["FAILED", "NEEDS YOU", "SKIPPED", "NO RECORD", "KEPT", "NOTICE"];

/**
 * What the closing table of `npm run setup` says, as data: one row per stage with its five counts, and one reason per item
 * that needs a word. `tallies` (verified-stamp.readTally: every phase, pass or fail) win over `stamps` (a clean pass only); a
 * stage with neither but a stamp from before this run was reused (KEPT, "verified N min ago"); a stage with nothing, in a
 * run that `stoppedAt` a step, is FAILED ("not reached: setup stopped at step N"), and in a run that did not stop it is
 * "no record" ("no result was recorded in this run"). FAILED counts the larger of the stage's failed tally and its failed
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
      why: reason || "not planned for this PC",
      next: nextFor({}, "SKIPPED", 0),
      at: category,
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
    // A failure the stage tally counted that no notice names belongs to the class of the stage (unnamedRequirementOf).
    const stageClass = categories.unnamedRequirementOf(stage.n);
    const row = {
      n: stage.n,
      name: stage.name,
      done: sum("installed"),
      kept: sum("kept"),
      skipped: sum("skipped"),
      failed: Math.max(stageClass === "required" ? sum("failed") : 0, failedItems.length),
      needsYou: mine.filter((item) => itemState(item) === "NEEDS YOU").length,
      notices:
        mine.filter((item) => itemState(item) === "NOTICE").length +
        (stageClass === "later" ? Math.max(0, sum("failed") - failedItems.length) : 0),
    };
    for (const item of mine) {
      const state = itemState(item);
      if (state === "SKIPPED") continue;
      reasons.push({
        id: item.id,
        state,
        item: item.label,
        why: item.reason,
        next: nextFor(item, state, stage.n),
        at: stage.n,
        cls: categories.requirementOf(item),
        ...(isOwnerOnly(item) ? { owner: true } : {}),
      });
    }
    // Failures the stage counted that no notice names: one row for the rest, so the number is never unexplained.
    const unnamed = sum("failed") - failedItems.length;
    if (unnamed > 0) {
      reasons.push({
        id: `stage:${stage.n}`,
        state: stageClass === "later" ? "NOTICE" : "FAILED",
        item: stage.name,
        why: `${consoleTable.countText(unnamed)} failed in this step (see the lines above)`,
        next:
          stageClass === "later"
            ? LATER_NEXT
            : STAGE_REPAIR[stage.n] || `npm run setup (continues at step ${stage.n})`,
        at: stage.n,
        cls: stageClass,
      });
    }
    const before = hits.length ? [] : stage.stamps.map((name) => earlier[name]).filter(Boolean);
    if (!hits.length && before.length) {
      // Verified before this run started: setup did not run the stage again, and says how long ago it was checked.
      const oldest = Math.max(...before.map((stamp) => minutesSince(stamp.at, now)));
      const present = before.reduce(
        (n, stamp) =>
          n + (Number(stamp.counts?.installed) || 0) + (Number(stamp.counts?.kept) || 0),
        0,
      );
      // Only a recorded number counts: a stamp that counted nothing present keeps 0.
      row.kept = present;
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
          id: `stage:${stage.n}`,
          state: "FAILED",
          item: stage.name,
          why: failure ? `setup stopped here: ${failure}` : "setup stopped at this step",
          next: `npm run setup (continues at step ${stage.n})`,
          at: stage.n,
          cls: "required",
        });
      } else {
        reasons.push({
          id: `stage:${stage.n}`,
          state: "FAILED",
          item: stage.name,
          why: `not reached: setup stopped at step ${stopped}`,
          cls: "required",
          unreached: true,
          next: `npm run setup (continues at step ${stopped})`,
          at: stage.n,
        });
      }
    } else if (!hits.length) {
      // Nothing recorded this stage in this run: that is "no record", not a skip and not a pass.
      row.noRecord = true;
      reasons.push({
        state: "NO RECORD",
        item: stage.name,
        why: "no result was recorded in this run",
        next: "npm run setup",
        at: stage.n,
      });
    } else if (stopped && stage.n === stopped && row.failed === 0) {
      // The stage that threw left its tally; it still did not finish.
      row.failed = 1;
      reasons.push({
        id: `stage:${stage.n}`,
        state: "FAILED",
        item: stage.name,
        why: failure ? `setup stopped here: ${failure}` : "setup stopped at this step",
        next: `npm run setup (continues at step ${stage.n})`,
        at: stage.n,
        cls: "required",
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
  const readiness = require("./setup-readiness.cjs").assess({
    reasons,
    stoppedAt: stopped,
    failure,
  });
  return {
    stages,
    reasons,
    readiness,
    totals: {
      required: readiness.blockers.length,
      later: readiness.later,
      done: total("done"),
      kept: total("kept"),
      skipped: total("skipped"),
      failed: total("failed"),
      needsYou: total("needsYou"),
      notices: total("notices"),
      noRecord: stages.filter((stage) => stage.noRecord).length,
    },
  };
}

/** The states a category table prints: what failed, what needs the owner and a warning (a stage with no record is data: `noRecord`). The rest is data, never a row. */
const PRINTED_STATES = ["FAILED", "NEEDS YOU", "NOTICE"];
const NUMBER_COLUMN = { align: "right", cut: "never" };
const STAGE_COLUMNS = [
  { key: "stage", title: "STAGE", wrap: true },
  { key: "done", title: "DONE", ...NUMBER_COLUMN },
  { key: "kept", title: "KEPT", ...NUMBER_COLUMN },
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
 * STAGE | DONE | KEPT | FAILED | NEEDS YOU, a row per category with all four numbers (a category that fully
 * passes is only that row). Then, for each category with something open, `Step N  <title>` with its open items
 * (STATE | ITEM | WHY | NEXT: failed, needs the owner or a notice, each with its one command). The SKIPPED tally stays in
 * the run record (resultModel, `--count skipped`) and is never printed. The category of an item is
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
        .filter(
          (reason) => reason.at === n && !reason.unreached && PRINTED_STATES.includes(reason.state),
        )
        .map(({ state, item, why, next }) => ({ state, item, why, next })),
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

/**
 * The bytes this run fetched over the network as the download engines counted them (electron/run-bytes.cjs,
 * <root>/runtime/run-bytes.json), or null when there is no record for this run id: the closing line then falls back to
 * what the stages measured as disk growth.
 */
function measuredBytes(env, root) {
  const runId = String((env && env.FRIDAY_RUN_ID) || "").trim();
  if (!runId || !root) return null;
  try {
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "run-bytes.json"), "utf8"),
    );
    const total = Number(record && record.total);
    return record && record.runId === runId && total > 0 ? Math.floor(total) : null;
  } catch {
    return null;
  }
}

/**
 * The bytes this run downloaded, the one number every closing line prints: the network counter of this run (measuredBytes,
 * at the first of `roots` that has this run's record), else the sum of the stages' `counts.bytes`.
 */
function downloadedBytes(tallies, env, roots) {
  let measured = null;
  for (const at of roots) if (measured === null && at) measured = measuredBytes(env, at);
  return measured !== null
    ? measured
    : Object.values(tallies || {}).reduce((n, t) => n + ((t.counts && t.counts.bytes) || 0), 0);
}

/** One line, wrapped under itself only when it is wider than `width` (a normal line keeps its own spacing). */
function fitLine(text, width) {
  return consoleTable.displayWidth(text) <= width
    ? [text]
    : consoleTable.say(text, { width, prefix: "" }).split("\n");
}

/**
 * The closing lines before SETUP PASS: what this run downloaded and the plan (both through the one byte formatter, so the same
 * bytes read the same everywhere) and the ONE readiness verdict (scripts/setup-readiness.cjs): `Later: ...` when items install
 * later, then READY TO BUILD, or NOT READY FOR BUILD with a `Fix:` line for every required item that is open, or NOT READY
 * FOR BUILD with the step setup stopped at. Pass `model` (a resultModel) to reuse the one already built, and `downloaded` (bytes)
 * to print a number already measured (resultLines does, so its details block and this line agree). Pure.
 */
function closingLines({
  tallies = {},
  notices = [],
  env = process.env,
  root = "",
  stoppedAt = 0,
  failure = "",
  stamps = {},
  earlier = {},
  now = Date.now(),
  model = null,
  downloaded = null,
  width = consoleTable.lineWidth(),
} = {}) {
  // `bytes` is what crossed the network (the engines' own count when this run has one, else the stages' disk growth); `unpacked` is what a stage grew on disk by installing (node_modules). Two facts,
  // two numbers: the plan is a download plan and is only ever set against the first.
  const bytes =
    Number.isFinite(downloaded) && downloaded >= 0
      ? downloaded
      : downloadedBytes(tallies, env, [root]);
  const unpacked = Object.values(tallies).reduce(
    (n, t) => n + ((t.counts && t.counts.unpacked) || 0),
    0,
  );
  const plan = planBytes(env, root);
  const assessment = (
    model || resultModel({ stamps, tallies, earlier, notices, stoppedAt, failure, now })
  ).readiness;
  return [
    ...fitLine(
      `Downloaded this run ${consoleTable.formatBytes(bytes)}${plan > 0 ? ` (plan ${consoleTable.formatBytes(plan)})` : ""}${unpacked > 0 ? `; unpacked on disk ${consoleTable.formatBytes(unpacked)}` : ""}`,
      width,
    ),
    ...require("./setup-readiness.cjs")
      .verdictLines(assessment)
      .flatMap((line) => fitLine(line, width)),
  ];
}

/** This run's tallies, clean-pass stamps, the stamps of stages verified before it, and the notice record. */
function readRun({ root, since = "", env = process.env, now = Date.now() } = {}) {
  const stamps = require("./verified-stamp.cjs");
  // This run began when the run record says so; only a PC with no run record at all falls back to the verified window.
  const floor =
    since || stamps.runStartedAt({ root, env }) || now - stamps.verifiedMinutes(env) * 60000;
  const thisRun = stamps.readStamps({ root, since: floor, now, trustFingerprint: true });
  // Stamps inside the window that this run did not write: the stage was verified before it and was not run again.
  const earlier = Object.fromEntries(
    Object.entries(
      stamps.readStamps({
        root,
        since: now - stamps.verifiedMinutes(env) * 60000,
        now,
        trustFingerprint: true,
      }),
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
  details = false,
} = {}) {
  try {
    // ONE root for every read below: setup calls `--result setup` without --root, and the network counter
    // (<root>/runtime/run-bytes.json) is only found with a root. Without it the closing fell back to the stages' disk growth
    // (whole venvs, site-packages) and printed it as the download.
    const at = root || defaultRoot();
    const run = readRun({ root: at, since, env, now });
    // The download engines write the counter under the FRIDAY_ROOT they were given; it is read there when `at` has none.
    const downloaded = downloadedBytes(run.tallies, env, [
      at,
      String((env && env.FRIDAY_ROOT) || "").trim(),
    ]);
    const width = consoleTable.lineWidth(env);
    // Every Python FRIDAY uses (series, patch, used by, path), read from the ledger's own files; empty when none is known.
    // Without --root the inventory keeps its own base (the folder of the kernel venv), as before.
    let pythons = [];
    try {
      const runtime = require("./python-runtime.cjs");
      pythons = runtime.pythonInventoryLines(runtime.pythonInventory(root ? { base: root } : {}), {
        width,
      });
    } catch {
      pythons = [];
    }
    const model = resultModel({ ...run, now, stoppedAt, failure });
    // The verdict is kept for later commands (Doctor and the build read it for this PC): written once, at the end.
    require("./setup-readiness.cjs").persist(model.readiness, { root: at, by: "setup", now });
    // `details` (the setup command): this PC, what it got, the download against the plan, the later items and the next command,
    // between the tables and the closing lines. The closing lines stay last, whatever is added above them.
    // The details block and the closing line read the SAME downloaded bytes, so "Download vs plan" never disagrees with
    // "Downloaded this run".
    const readiness = require("./setup-readiness.cjs");
    const detail = details
      ? readiness.detailLines({
          record: readiness.readPlanRecord({ root: at }),
          reasons: model.reasons,
          assessment: model.readiness,
          bytes: downloaded,
          planned: planBytes(env, at),
          earlierBytes: earlierRunBytes({ root: at, env, since: since || "" }),
          stoppedAt,
          width,
          env,
        })
      : [];
    return [
      ...resultTable({ ...run, now, width, stoppedAt, failure }),
      ...(pythons.length ? ["", ...pythons] : []),
      ...(detail.length ? ["", ...detail] : []),
      "",
      ...closingLines({ ...run, env, root: at, stoppedAt, failure, width, model, now, downloaded }),
    ];
  } catch {
    return [];
  }
}

/**
 * The bytes the interrupted run before this one fetched: the tallies written since that run began and before this one
 * began. 0 when the run record names no earlier unfinished run.
 */
function earlierRunBytes({ root, env = process.env, since = "" } = {}) {
  try {
    const stamps = require("./verified-stamp.cjs");
    const prev = require("./run-state.cjs").read({ root })?.previous;
    const from = Date.parse(String(prev?.startedAt || ""));
    const to = since ? Date.parse(since) || Number(since) : stamps.runStartedAt({ root, env });
    if (!Number.isFinite(from) || !(to > from)) return 0;
    return Object.values(stamps.readTally({ root, since: from })).reduce(
      (n, t) => n + (Date.parse(t.at) < to ? (t.counts && t.counts.bytes) || 0 : 0),
      0,
    );
  } catch {
    return 0;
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
    return {
      done: 0,
      kept: 0,
      skipped: 0,
      failed: 0,
      needsYou: 0,
      notices: 0,
      required: 0,
      later: 0,
    };
  }
}

/** The closing in colour on a real console (the palette of scripts/live-console.cjs), plain everywhere else. */
function readinessPaint(lines, env = process.env) {
  try {
    const live = require("./live-console.cjs");
    const wanted = live.colorWanted(process.stdout, env);
    return require("./setup-readiness.cjs").paintClosing(lines, { wanted });
  } catch {
    return lines;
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
          required: "required",
          later: "later",
        }[flags.count];
        log(String(key ? resultTotals(options)[key] : 0));
        return "count";
      }
      for (const text of readinessPaint(resultLines({ ...options, details: true }), env)) log(text);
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
          ...(flags.required !== undefined ? { required: true } : {}),
          ...(flags.later !== undefined ? { required: false } : {}),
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
  readRun,
  earlierRunBytes,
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
  countableNow,
  childSummaryLines,
  childLaterLine,
  openAndLater,
  stageOf,
  summaryLines,
  summaryLinesOnce,
  laterLines,
  isOwnerOnly,
  laterHintOf,
  itemState,
  resultModel,
  resultTable,
  closingLines,
  reasonOfNotice,
  LATER_NEXT,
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
