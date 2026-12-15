/**
 * Start-up evidence.
 *
 * 1. Debug-only milestones (`note`): a normal launch does not write them and does not arm the readiness watchdog.
 * 2. The boot timeline: every launch, once, after FRIDAY is ready, adds one row to `<FRIDAY_ROOT>/logs/boot-timeline.json`
 *    (the last 10 starts). A row holds the milestones with their milliseconds, how long each boot step took, the five
 *    worst main-thread stalls of that start (electron/stall-journal.cjs) and the cold flags (first run, first start
 *    after an update, an empty cache). Only names, durations and file names are kept: a path is cut to its file name,
 *    and no argument, URL, environment value or detail text is ever copied in. The Doctor "Start-up" row reads it
 *    (electron/diagnostics.cjs).
 *
 * Nothing here touches the disk when the module is loaded, and the timeline is written with asynchronous calls only.
 */
const fs = require("node:fs");
const path = require("node:path");

const startedAt = Date.now();

function enabled() {
  return process.env.FRIDAY_DEBUG === "1" || process.env.FRIDAY_STARTUP_TRACE === "1";
}

function note(milestone, extra, file) {
  if (!enabled() || !file) return null;
  const row = {
    milestone: String(milestone || ""),
    ms: Date.now() - startedAt,
    ...(extra && typeof extra === "object" ? extra : {}),
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  } catch {
    return null;
  }
  return row;
}

const TIMELINE_FILE = "boot-timeline.json";
/** Starts the file keeps: the newest ten. */
const TIMELINE_MAX = 10;
/** Stall rows kept for one start. */
const TIMELINE_STALLS = 5;
const MILESTONES_MAX = 40;
const STEPS_MAX = 40;
const COLD_MAX = 12;
const SCHEMA = 1;

const finite = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.round(value)) : 0);

/**
 * One plain word, name or `file.cjs:line`. Anything with a folder in it (`C:\Users\me\x.cjs`, `/home/me/x`) is cut to its
 * last part; `electron/file.cjs:12` keeps its repository-relative shape. Control characters are dropped.
 */
function plain(value, max = 80) {
  const text = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .replace(/\\/g, "/");
  const own = /^electron\/[^/]+$/.test(text);
  const last = own || !text.includes("/") ? text : text.split("/").filter(Boolean).pop() || "";
  return last.slice(0, max);
}

const rowsOf = (list, max, shape) =>
  (Array.isArray(list) ? list : [])
    .filter((row) => row && typeof row === "object")
    .slice(0, max)
    .map(shape);

/**
 * One start as it is stored: `{ at, version, tier, spanMs, milestones, steps, stalls, cold }`. `input.startedAt` is the
 * process start in ms since the epoch; the lists come from the scheduler's timeline, the boot steps and the stall journal.
 */
function buildRecord(input = {}) {
  const milestones = rowsOf(input.milestones, MILESTONES_MAX, (row) => ({
    name: plain(row.name, 40),
    ms: finite(row.ms),
  }));
  const cold = {};
  for (const [key, value] of Object.entries(
    input.cold && typeof input.cold === "object" ? input.cold : {},
  )) {
    if (
      typeof value === "boolean" &&
      /^[a-z][A-Za-z0-9]{0,31}$/.test(key) &&
      Object.keys(cold).length < COLD_MAX
    ) {
      cold[key] = value;
    }
  }
  return {
    at: Number.isFinite(Number(input.startedAt))
      ? new Date(Number(input.startedAt)).toISOString()
      : "",
    version: plain(input.version, 24),
    tier: plain(input.tier, 8),
    spanMs: milestones.reduce((most, row) => Math.max(most, row.ms), 0),
    milestones,
    steps: rowsOf(input.steps, STEPS_MAX, (row) => ({
      label: plain(row.label, 60),
      status: plain(row.status, 12),
      ms: finite(row.ms),
    })),
    stalls: rowsOf(input.stalls, TIMELINE_STALLS, (row) => ({
      kind: plain(row.kind, 16),
      ms: finite(row.ms),
      phase: plain(row.phase, 48),
      ...(row.label ? { label: plain(row.label, 80) } : {}),
      ...(row.where ? { where: plain(row.where, 80) } : {}),
    })),
    cold,
  };
}

/** The stored starts of a timeline file, oldest first. A missing or damaged file reads as no starts. */
async function readTimeline(file, { fsImpl = fs } = {}) {
  if (!file) return [];
  try {
    const parsed = JSON.parse(await fsImpl.promises.readFile(file, "utf8"));
    const starts = Array.isArray(parsed?.starts) ? parsed.starts : [];
    return starts.filter((row) => row && typeof row === "object").slice(-TIMELINE_MAX);
  } catch {
    return [];
  }
}

/**
 * Adds one start to the file (newest ten kept) through a temporary file and a rename, so a power cut never leaves half a
 * file. Returns the starts now stored, or null when the disk refused. Never throws.
 */
async function writeTimeline(file, record, { fsImpl = fs } = {}) {
  if (!file || !record) return null;
  try {
    const starts = [...(await readTimeline(file, { fsImpl })), record].slice(-TIMELINE_MAX);
    const temp = `${file}.tmp`;
    await fsImpl.promises.mkdir(path.dirname(file), { recursive: true });
    await fsImpl.promises.writeFile(
      temp,
      `${JSON.stringify({ schema: SCHEMA, starts }, null, 1)}\n`,
    );
    await fsImpl.promises.rename(temp, file);
    return starts;
  } catch {
    return null;
  }
}

/**
 * The writer of one start. `commit()` is called after FRIDAY is ready; it collects what is known by then
 * (`collect()` returns the input of buildRecord) and writes once, however often it is called.
 */
function createTimelineWriter({ file, collect, fsImpl = fs } = {}) {
  let pending = null;
  return {
    commit() {
      if (!pending) {
        pending = (async () => {
          try {
            return await writeTimeline(file, buildRecord(collect()), { fsImpl });
          } catch {
            return null;
          }
        })();
      }
      return pending;
    },
    get written() {
      return pending !== null;
    },
  };
}

module.exports = {
  note,
  enabled,
  TIMELINE_FILE,
  TIMELINE_MAX,
  TIMELINE_STALLS,
  plain,
  buildRecord,
  readTimeline,
  writeTimeline,
  createTimelineWriter,
};
