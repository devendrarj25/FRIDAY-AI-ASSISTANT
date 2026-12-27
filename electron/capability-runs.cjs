// FRIDAY · the one run log of everything she can run (main process).
//
// Every run of every kind (tool, skill, plugin, agent, workflow, module, connected service) writes one row to
// `<workspace>/logs/tool-runs.jsonl`. The pages, the health of an item, the self-model and "why did it fail" read only
// that. A row says what ran, who started it and how it went; never its input or its output.
const fs = require("node:fs");
const path = require("node:path");

const { lazyModule } = require("./lazy-module.cjs");
const { shippedIdOf } = require("./friday-contract.cjs");
const { formerKey } = require("./legacy-items.cjs");

const lifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));

const TREES = new Set([
  "tools",
  "plugins",
  "skills",
  "agents",
  "workflows",
  "modules",
  "connectors",
]);
/** Who started a run. */
const TRIGGERS = new Set([
  "chat",
  "voice",
  "page",
  "schedule",
  "event",
  "agent",
  "workflow",
  "model",
  "mcp",
  "channel",
]);

/** The tree of an id ("skills/custom/x" -> "skills"); an old bare id counts as a tool. */
const treeOf = (id) => {
  const tree = String(id || "").split("/")[0];
  return TREES.has(tree) ? tree : "tools";
};

/** One line that is safe to keep and to show: no key, token, password or long number run survives in it. */
function safeLine(value, max) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  return text
    .replace(/-----BEGIN[^-]+-----.*?(?:-----END[^-]+-----|$)/g, "[hidden]")
    .replace(/\b(?:bearer|basic)\s+[\w.~+/=-]{8,}/gi, "[hidden]")
    .replace(
      /\b([\w-]*(?:pass(?:word|phrase)?|secret|token|api[_-]?key|credential|authorization))(["']?\s*[:=]\s*)["']?[^\s"',;]+/gi,
      "$1$2[hidden]",
    )
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}\b/g, "[hidden]")
    .slice(0, max);
}

/* -------------------------------------------------------------------- runs */

const RUN_LOG = path.join("logs", "tool-runs.jsonl");
const RUN_LOG_OLD = path.join("logs", "tool-runs.1.jsonl");
const RUN_LOG_MAX = 1024 * 1024;

/** Why a run failed. Only "tool" and "timeout" say something about the tool itself. */
const FAILURE_CLASSES = new Set([
  "tool",
  "timeout",
  "input",
  "offline",
  "needsInstall",
  "unsupported",
  "denied",
  "cancelled",
]);
const COUNTED_FAILURES = new Set(["tool", "timeout"]);
/**
 * Does this run say something about the item? A refusal, a missing word, no internet, a program that is not there or the
 * owner's own Stop does not, so none of them counts as a use that failed. An old row without a class does.
 */
const countsForItem = (row) =>
  row.ok === true || COUNTED_FAILURES.has(row.failure) || !FAILURE_CLASSES.has(row.failure);

/**
 * The failure class of a result, from what the runtime said about it. The text of an error is read for one thing only:
 * a file or a thing the owner named that is not there, which is no fault of the tool.
 */
function failureClass(result) {
  if (!result || result.ok) return null;
  const value = result.value && typeof result.value === "object" ? result.value : {};
  const says = (key) => Boolean(result[key] || value[key]);
  if (says("cancelled") || says("halted") || says("aborted")) return "cancelled";
  if (says("denied") || result.disabled || result.changed || result.untested || result.draft)
    return "denied";
  if (says("invalid") || says("needsInput")) return "input";
  if (says("needsInstall") || says("needsSecret")) return "needsInstall";
  if (says("unsupported") || result.needsKernel) return "unsupported";
  if (says("offline")) return "offline";
  if (says("timedOut")) return "timeout";
  if (
    /\b(?:was not found|file not found|no such file)\b/i.test(
      String(result.error || value.error || ""),
    )
  )
    return "input";
  return "tool";
}

/**
 * Appends one run to `<workspace>/logs/tool-runs.jsonl` (rotated at 1 MB, two files kept).
 * A run records what ran and how it went; never its input or its output.
 */
function recordRun(workspaceRoot, entry) {
  if (!workspaceRoot || !entry || typeof entry !== "object") return false;
  const file = path.join(workspaceRoot, RUN_LOG);
  const row = {
    at: Number(entry.at) || Date.parse(String(entry.at || "")) || Date.now(),
    id: String(entry.id || ""),
    tree: treeOf(entry.id),
    action: entry.action == null ? null : String(entry.action),
    risk: entry.risk == null ? null : String(entry.risk),
    decision: entry.decision == null ? null : String(entry.decision),
    ok: Boolean(entry.ok),
    ms: Number(entry.ms) || 0,
    error: entry.ok
      ? null
      : entry.sensitive || entry.private
        ? "failed (details withheld)"
        : entry.error == null
          ? null
          : safeLine(entry.error, 300),
    ...(entry.via ? { via: String(entry.via) } : {}),
    ...(TRIGGERS.has(entry.trigger) ? { trigger: entry.trigger } : {}),
    ...(entry.summary && !entry.sensitive && !entry.private
      ? { summary: safeLine(entry.summary, 160) }
      : {}),
    ...(entry.ok
      ? {}
      : {
          failure:
            entry.decision === "deny"
              ? "denied"
              : FAILURE_CLASSES.has(entry.failure)
                ? entry.failure
                : "tool",
        }),
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size >= RUN_LOG_MAX)
        fs.renameSync(file, path.join(workspaceRoot, RUN_LOG_OLD));
    } catch {
      /* no log yet */
    }
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

/**
 * The newest runs (newest first) of an item, one action of it (`id#action`), a whole tree (`skills`), or all. `limit` is capped at 200 for a
 * caller; the usage summary reads the whole journal (`unbounded`).
 */
function runs(workspaceRoot, id, limit = 10, { unbounded = false } = {}) {
  if (!workspaceRoot) return [];
  // A bare tree name ("skills") asks for every run of that kind.
  const tree = TREES.has(String(id || "")) ? String(id) : "";
  const wanted = tree ? "" : String(id || "");
  // What ran under the id a shipped item had before is its history too.
  const before = wanted ? formerKey(workspaceRoot, wanted) : "";
  const isWanted = (id) => id === wanted || (before !== "" && id === before);
  const rows = [];
  for (const name of [RUN_LOG_OLD, RUN_LOG]) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(workspaceRoot, name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (!row?.id) continue;
        if (tree && treeOf(row.id) !== tree) continue;
        if (!wanted || isWanted(row.id) || isWanted(`${row.id}#${row.action}`) || isWanted(row.via))
          rows.push(row);
      } catch {
        /* a torn line */
      }
    }
  }
  if (unbounded) return rows.reverse();
  const max = Math.max(1, Math.min(200, Number(limit) || 10));
  return rows.slice(-max).reverse();
}

/** Removes the run journal (both files). The Tools page's "Clear history"; returns how many files went. */
function clearRuns(workspaceRoot) {
  if (!workspaceRoot) return { ok: false, removed: 0, error: "No FRIDAY workspace is selected." };
  let removed = 0;
  for (const name of [RUN_LOG, RUN_LOG_OLD]) {
    try {
      fs.rmSync(path.join(workspaceRoot, name));
      removed += 1;
    } catch {
      /* not there */
    }
  }
  return { ok: true, removed };
}

const startOfDay = (at) => {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

const RELIABILITY_WINDOW = 20;
const RELIABILITY_MIN = 5;
const RELIABILITY_COOL_MS = 10 * 60_000;

/**
 * How far one action can be trusted right now, from its newest runs (newest first): `{ state, score, failures, counted,
 * lastError, lastFailAt, until }`. Over the last 20 runs, 3 failures in a row or half of at least 5 pauses automatic use
 * for 10 minutes ("cooling"); then one trial is allowed ("trial"), and a success ends it. Only a failure of the tool itself
 * counts: a refusal, bad input, no internet or a missing program says nothing about it, and an old row without a class is
 * not guessed. It decides what FRIDAY offers by herself; the owner's own Run always works. Pure.
 */
function reliability(rows, now = Date.now()) {
  const counted = (Array.isArray(rows) ? rows : [])
    .slice(0, RELIABILITY_WINDOW)
    .filter((row) => row && (row.ok === true || COUNTED_FAILURES.has(row.failure)));
  const failed = counted.filter((row) => !row.ok);
  const streak = counted.findIndex((row) => row.ok);
  const inRow = streak === -1 ? counted.length : streak;
  const lastFailAt = failed.length ? Number(failed[0].at) || 0 : null;
  const tripped =
    inRow > 0 &&
    (inRow >= 3 || (counted.length >= RELIABILITY_MIN && failed.length * 2 >= counted.length));
  const until = tripped ? lastFailAt + RELIABILITY_COOL_MS : null;
  return {
    state: tripped
      ? now < until
        ? "cooling"
        : "trial"
      : counted.length < RELIABILITY_MIN
        ? "new"
        : "ready",
    score: Math.round(((counted.length - failed.length + 1) / (counted.length + 2)) * 100) / 100,
    failures: failed.length,
    counted: counted.length,
    lastError: failed.length ? failed[0].error || null : null,
    lastFailAt,
    until,
  };
}

/**
 * How the catalogue is used, from the run journal: per item (`toolkits`, of every tree) and per `item#action`, `{ runs, ok, okPct, lastAt,
 * avgMs }`, `today` (runs since local midnight), and `reliability` per `toolkit#action`. Nothing about inputs or outputs exists to read.
 */
function usage(workspaceRoot, { now = Date.now() } = {}) {
  const rows = runs(workspaceRoot, "", 0, { unbounded: true });
  const toolkits = {};
  const actions = {};
  const bump = (map, key, row) => {
    const entry = map[key] || (map[key] = { runs: 0, ok: 0, totalMs: 0, lastAt: 0 });
    // It needed something the owner had to say, which is no fault of the item (reliability leaves it out too).
    if (!row.ok && row.failure === "input") entry.asked = (entry.asked || 0) + 1;
    entry.lastAt = Math.max(entry.lastAt, Number(row.at) || 0);
    if (!countsForItem(row)) return;
    entry.runs += 1;
    if (row.ok) entry.ok += 1;
    entry.totalMs += Number(row.ms) || 0;
  };
  const midnight = startOfDay(now);
  const resets = lifecycle.reliabilityResets(workspaceRoot);
  const recent = {};
  let today = 0;
  for (const row of rows) {
    if (!row || !row.id) continue;
    bump(toolkits, row.id, row);
    if (row.action) {
      const key = `${row.id}#${row.action}`;
      bump(actions, key, row);
      const since = Math.max(resets[row.id] || 0, resets[key] || 0);
      if ((Number(row.at) || 0) > since) (recent[key] ||= []).push(row);
    }
    if ((Number(row.at) || 0) >= midnight) today += 1;
  }
  const finish = (map) =>
    Object.fromEntries(
      Object.entries(map).map(([key, entry]) => [
        key,
        {
          runs: entry.runs,
          ok: entry.ok,
          ...(entry.asked ? { asked: entry.asked } : {}),
          okPct: entry.runs ? Math.round((entry.ok / entry.runs) * 100) : 0,
          lastAt: entry.lastAt || null,
          avgMs: entry.runs ? Math.round(entry.totalMs / entry.runs) : 0,
        },
      ]),
    );
  const perAction = finish(actions);
  const perToolkit = finish(toolkits);
  for (const [id, entry] of Object.entries(perToolkit)) {
    // The page reads a toolkit's actions under it, keyed by the action name.
    entry.actions = {};
    for (const [key, row] of Object.entries(perAction))
      if (key.startsWith(`${id}#`)) entry.actions[key.slice(id.length + 1)] = row;
  }
  return {
    ok: true,
    total: rows.length,
    today,
    toolkits: perToolkit,
    actions: perAction,
    reliability: Object.fromEntries(
      Object.keys(actions).map((key) => [key, reliability(recent[key], now)]),
    ),
  };
}

/**
 * What the run log says about each item, for the listings: `{ [id]: { uses, lastRun, success, health } }`. `health` is
 * "ok", "warn" (the newest run failed) or "error" (it keeps failing); an item that never ran is not in it. Kept until the
 * log changes.
 */
const statsCache = new Map();
const NO_STATS = Object.freeze({});
function stats(workspaceRoot) {
  if (!workspaceRoot) return NO_STATS;
  const stamp = [RUN_LOG_OLD, RUN_LOG]
    .map((name) => {
      const stat = fs.statSync(path.join(workspaceRoot, name), { throwIfNoEntry: false });
      return stat ? `${stat.size}:${stat.mtimeMs}` : "-";
    })
    .join("|");
  const hit = statsCache.get(workspaceRoot);
  if (hit && hit.stamp === stamp) return hit.value;
  const byId = new Map();
  // A run under the id a shipped item had before counts for it as well (the listing asks by the id of today).
  const ids = new Map();
  for (const row of runs(workspaceRoot, "", 0, { unbounded: true })) {
    if (!row?.id) continue;
    if (!ids.has(row.id)) {
      const now = shippedIdOf(row.id);
      ids.set(row.id, now && formerKey(workspaceRoot, now) ? [row.id, now] : [row.id]);
    }
    for (const id of ids.get(row.id)) {
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(row);
    }
  }
  const value = {};
  for (const [id, rows] of byId) {
    const counted = rows.filter(countsForItem);
    const ok = counted.filter((row) => row.ok).length;
    const trust = reliability(rows);
    value[id] = {
      uses: counted.length,
      lastRun: Number(rows[0].at) || null,
      success: counted.length ? Math.round((ok / counted.length) * 100) : null,
      health:
        trust.state === "cooling" || trust.state === "trial"
          ? "error"
          : !rows[0].ok && COUNTED_FAILURES.has(rows[0].failure)
            ? "warn"
            : "ok",
    };
  }
  if (statsCache.size > 20) statsCache.clear();
  statsCache.set(workspaceRoot, { stamp, value });
  return value;
}

module.exports = {
  TRIGGERS,
  safeLine,
  recordRun,
  runs,
  clearRuns,
  usage,
  stats,
  reliability,
  failureClass,
};
