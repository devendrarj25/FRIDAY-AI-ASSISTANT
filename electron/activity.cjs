/**
 * Proof of life for a long step that prints nothing.
 *
 * pip, npm, winget and rustup draw their progress bars only on a real console; FRIDAY runs them with their output
 * piped, so a 1 GB download looked like a hung window. This module measures what such a step is doing from the
 * outside (how many bytes appeared in the folders it writes to, and how long it has run) and says so on one line
 * every few seconds: `[FRIDAY] pip  still working · 1m20s · 412 MB so far · 5.1 MB/s`. It never touches the step
 * itself, so a measuring failure can only mean fewer lines, never a failed install.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Bytes under `dir`, walking for at most `budgetMs` and `maxFiles` files; a folder that vanishes counts as 0. */
function dirSize(dir, { budgetMs = 1_500, maxFiles = 200_000, since = 0 } = {}) {
  const started = Date.now();
  let total = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length) {
    if (Date.now() - started > budgetMs || files > maxFiles) break;
    const here = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(here, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(here, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          files += 1;
          // `since`: only what was written after the step began, so a cache that already holds gigabytes is not
          // counted as the step's own download and a time-limited walk cannot read it inconsistently.
          if (!since || stat.mtimeMs >= since) total += stat.size;
        } catch {
          /* a file that is being replaced */
        }
      }
    }
  }
  return total;
}

/**
 * A reader of how much a step has WRITTEN into folders (the growth, not the folder size). Every file is remembered by path
 * with the size it had when it was first seen; only growth after that counts, so a half-fetched file left by an earlier
 * run (a `.part`, pip's cache) counts the bytes that arrive now, not the whole file. A file first seen after the start with
 * a time before `since` is an old one and counts as nothing; one with a time from `since` on is new and counts whole
 * (also on the very first reading, which can come after a fast download is over). With no `since`, what is on disk at the
 * first reading is the start.
 * Returns `measure()`: the bytes grown so far (the largest folder under `combine: "max"`).
 */
function growthMeter(
  dirs,
  { combine = "sum", since = 0, budgetMs = 8_000, maxFiles = 2_000_000 } = {},
) {
  const seen = new Map();
  const perDir = dirs.map(() => 0);
  // The first reading is the start: whatever is on disk then (a resumed file included) is not this step's growth.
  let baseline = true;
  const walk = (dir, index) => {
    const started = Date.now();
    let files = 0;
    let grown = 0;
    const stack = [dir];
    while (stack.length) {
      if (Date.now() - started > budgetMs || files > maxFiles) break;
      let entries = [];
      const here = stack.pop();
      try {
        entries = fs.readdirSync(here, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(here, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!entry.isFile()) continue;
        try {
          const stat = fs.statSync(full);
          files += 1;
          // The first sight of a file: one written after `since` is this step's download and counts whole, even when the first
          // reading comes after it finished (a fast small file); an older one (a resumed `.part`, a cache) counts only its growth.
          if (!seen.has(full))
            seen.set(full, (since ? stat.mtimeMs < since : baseline) ? stat.size : 0);
          grown += Math.max(0, stat.size - seen.get(full));
        } catch {
          /* a file that is being replaced */
        }
      }
    }
    // A walk cut short must not take the reading back down: a folder only ever reads higher.
    perDir[index] = Math.max(perDir[index], grown);
  };
  return function measure() {
    dirs.forEach(walk);
    baseline = false;
    return combine === "max" ? Math.max(0, ...perDir) : perDir.reduce((sum, n) => sum + n, 0);
  };
}

/**
 * One number for several folders. `sum` adds them; `max` takes the largest, for a step whose bytes pass through
 * two folders (pip downloads a wheel into its cache and then unpacks it into site-packages, so adding both counts
 * every package twice). The largest of two growing folders still only grows.
 */
function sizeOfAll(dirs, combine = "sum", since = 0) {
  const sizes = dirs.map((dir) => dirSize(dir, { since }));
  return combine === "max" ? Math.max(0, ...sizes) : sizes.reduce((sum, n) => sum + n, 0);
}

function duration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours >= 1) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  if (minutes < 1) return `${rest}s`;
  return `${minutes}m${String(rest).padStart(2, "0")}s`;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/**
 * One size text, decimal with one decimal (`104.9 MB`): the same as scripts/console-table.cjs `formatBytes` (electron never
 * imports scripts/), so the live line, the download board and the closing row all print the same number.
 */
function sizeText(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "-";
  if (value < 1000) return `${Math.round(value)} B`;
  let unit = 1;
  let scaled = value / 1000;
  while (unit < BYTE_UNITS.length - 1 && Math.round(scaled * 10) / 10 >= 1000) {
    scaled /= 1000;
    unit += 1;
  }
  return `${scaled.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

/**
 * The line printed for a step that is still running. `grownBytes` is what appeared in the watched folders since
 * the step began, `recentBytes` over the last interval (for the speed). Pure.
 */
function activityText({ elapsedMs, grownBytes = 0, recentBytes = 0, recentMs = 0 }) {
  const parts = [`still working`, duration(elapsedMs)];
  if (grownBytes > 0) parts.push(`${sizeText(grownBytes)} so far`);
  // Nothing moved in the window (an unpack or a compile step): no speed, rather than "0.0 MB/s". Any real speed is
  // shown, `30.0 KB/s` on a slow link.
  if (recentBytes > 0 && recentMs > 0) parts.push(`${sizeText((recentBytes / recentMs) * 1000)}/s`);
  return parts.join(" \u00b7 ");
}

/** No growth for this long in the folders a step writes to: a virus scanner holding the files is the likely reason. */
const ANTIVIRUS_AFTER_MS = 30_000;

/**
 * The reason a step is believed to be alive, for a log that has no moving line: `disk +12 MB` (the folders grew in the
 * last interval), `child output` (the command printed something lately), `waiting for antivirus?` (watched folders did
 * not grow for 30 s and the command said nothing; `no disk growth for 45 s` when the step is also using the CPU).
 * An empty string when nothing is known. Pure.
 */
function activityCause({
  recentBytes = 0,
  sinceGrowthMs = 0,
  sinceOutputMs = null,
  quietMs = 15_000,
  watching = false,
  cpuBusy = false,
} = {}) {
  if (recentBytes > 0) return `disk +${sizeText(recentBytes)}`;
  if (sinceOutputMs !== null && sinceOutputMs <= quietMs) return "child output";
  if (watching && sinceGrowthMs >= ANTIVIRUS_AFTER_MS) {
    // A step that is using the CPU is computing, not waiting for a scanner: say only what is known.
    return cpuBusy
      ? `no disk growth for ${Math.round(sinceGrowthMs / 1000)} s`
      : "waiting for antivirus?";
  }
  return "";
}

function activityLine({ label, ...rest }) {
  return `[FRIDAY] ${String(label).padEnd(14)} ${activityText(rest)}`;
}

/**
 * A file in the temp folder that a live board or bar touches while it draws; tickers read how old it is. One file per
 * console: `FRIDAY_BOARD_ID` (set once by the console's owner, inherited by every child) is part of the name, so a second
 * FRIDAY window never hides this window's spinner. Without an id (a bare run) the one machine-wide name is used.
 */
const BOARD_STAMP = path.join(os.tmpdir(), "friday-live-board.stamp");

function stampPath(env = process.env) {
  const id = String(env.FRIDAY_BOARD_ID || "").replace(/[^A-Za-z0-9_-]/g, "");
  return id ? path.join(os.tmpdir(), `friday-live-board-${id}.stamp`) : BOARD_STAMP;
}

/** Make this process the owner of a console's stamp name: children started after this inherit it. */
function ensureBoardId(env = process.env) {
  if (!env.FRIDAY_BOARD_ID) env.FRIDAY_BOARD_ID = String(process.pid);
  return env.FRIDAY_BOARD_ID;
}

let stamped = 0;
let markedHere = 0;
let statCache = { at: 0, mtime: 0, path: "" };

/** Called by anything that redraws lines in place. Cheap: at most one write a second. */
function markBoardActive(now = Date.now()) {
  markedHere = now;
  if (now - stamped < 1_000) return;
  stamped = now;
  try {
    fs.writeFileSync(stampPath(), String(now));
  } catch {
    /* a board that cannot be marked only means a ticker line may share its console */
  }
}

/** The board has stopped drawing: the flag goes at once, so the spinner is back on the next tick, not 1.5 s later. */
function clearBoardActive() {
  markedHere = 0;
  stamped = 0;
  statCache = { at: 0, mtime: 0, path: "" };
  try {
    fs.unlinkSync(stampPath());
  } catch {
    /* already gone */
  }
}

/**
 * True while a board or bar redrew this console in the last few seconds. The in-process mark is read first (no disk);
 * the file serves boards in other processes of this console, and its age is read at most four times a second.
 */
function boardIsActive(maxAgeMs = 4_000, now = Date.now()) {
  if (markedHere && now - markedHere < maxAgeMs) return true;
  try {
    const file = stampPath();
    if (statCache.path !== file || now - statCache.at >= 250 || now < statCache.at) {
      statCache = { at: now, mtime: fs.statSync(file).mtimeMs, path: file };
    }
    return now - statCache.mtime < maxAgeMs;
  } catch {
    statCache = { at: now, mtime: 0, path: stampPath() };
    return false;
  }
}

/**
 * A ticker for async code. `first` and `every` are in milliseconds; `watch` is a list of folders whose growth is
 * reported. `now`, `size` and `write` are injectable for tests. Returns `{ stop() }`.
 */
function startTicker({
  label,
  watch = [],
  first = 8_000,
  every = 15_000,
  now = Date.now,
  combine = "sum",
  size = null,
  write = (line) => console.log(line),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  boardActive = boardIsActive,
  cause = false,
  lastOutputAt = null,
  cpuBusy = null,
} = {}) {
  const began = now();
  // The default measure counts only files written since the step began (baseline 0). A caller that injects `size`
  // (the tests) keeps the old reading-minus-baseline meaning.
  const measure = size || ((dirs) => sizeOfAll(dirs, combine, began - 1_000));
  const baseline = size && watch.length ? size(watch) : 0;
  // A folder walk is time-limited and a download can move between folders (pip's cache, then site-packages), so one
  // reading can be lower than the one before. Only the high-water mark is reported, and the speed is the growth
  // over the last few readings, so a single noisy reading cannot show 246 MB/s or take the total back to 0.2 MB.
  let high = baseline;
  let grewAt = began;
  const recent = [{ at: began, bytes: baseline }];
  let timer = null;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const at = now();
    try {
      if (watch.length) {
        const before = high;
        high = Math.max(high, measure(watch));
        if (high > before) grewAt = at;
      }
    } catch {
      /* measuring is best effort */
    }
    recent.push({ at, bytes: high });
    while (recent.length > 5) recent.shift();
    const from = recent[0];
    const measured = {
      elapsedMs: at - began,
      grownBytes: Math.max(0, high - baseline),
      recentBytes: Math.max(0, high - from.bytes),
      recentMs: at - from.at,
    };
    // A live download board or bar is on this console: a line from here would push it off its rows (one stale copy of
    // its first row per tick) or glue itself to the end of a bar. The measuring goes on; only the line is held back.
    // `cause` adds why the step is believed alive (log mode); "stall" adds only the no-growth hint (the live line).
    let why = "";
    if (cause) {
      const output = typeof lastOutputAt === "function" ? lastOutputAt() : null;
      why = activityCause({
        recentBytes:
          cause === "stall" ? 0 : Math.max(0, high - (recent[recent.length - 2]?.bytes ?? high)),
        sinceGrowthMs: at - grewAt,
        sinceOutputMs: cause === "stall" || output == null ? null : at - output,
        quietMs: every,
        watching: watch.length > 0,
        cpuBusy: typeof cpuBusy === "function" ? Boolean(cpuBusy()) : false,
      });
    }
    const suffix = why ? ` · ${why}` : "";
    if (!boardActive())
      write(
        `${activityLine({ label, ...measured })}${suffix}`,
        `${activityText(measured)}${suffix}`,
      );
    timer = setTimer(tick, every);
    timer?.unref?.();
  };
  timer = setTimer(tick, first);
  timer?.unref?.();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
    },
  };
}

/** Folders a Python package install writes to: pip's cache, the environment's packages, winget's download folder. */
function pipWatchDirs(python, env = process.env) {
  const dirs = [];
  const cache =
    env.PIP_CACHE_DIR ||
    (env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "pip", "Cache") : "") ||
    (env.HOME ? path.join(env.HOME, ".cache", "pip") : "");
  if (cache) dirs.push(cache);
  if (python) {
    const venv = path.resolve(path.dirname(python), "..");
    dirs.push(path.join(venv, "Lib", "site-packages"));
    dirs.push(path.join(venv, "lib"));
  }
  return dirs;
}

function wingetWatchDirs(env = process.env) {
  const temp = env.TEMP || env.TMPDIR || "";
  return temp ? [path.join(temp, "WinGet")] : [];
}

function npmWatchDirs(env = process.env) {
  if (env.npm_config_cache) return [env.npm_config_cache];
  if (env.LOCALAPPDATA) return [path.join(env.LOCALAPPDATA, "npm-cache")];
  return env.HOME ? [path.join(env.HOME, ".npm")] : [];
}

/** The folders an install of this tool writes to, by the way it installs. */
function watchDirsFor(tool, env = process.env) {
  if (tool?.pip) return pipWatchDirs("", env);
  if (tool?.npm) return npmWatchDirs(env);
  return wingetWatchDirs(env);
}

module.exports = {
  markBoardActive,
  clearBoardActive,
  ensureBoardId,
  stampPath,
  boardIsActive,
  BOARD_STAMP,
  dirSize,
  sizeOfAll,
  growthMeter,
  duration,
  sizeText,
  activityText,
  activityLine,
  activityCause,
  ANTIVIRUS_AFTER_MS,
  startTicker,
  pipWatchDirs,
  wingetWatchDirs,
  npmWatchDirs,
  watchDirsFor,
};
