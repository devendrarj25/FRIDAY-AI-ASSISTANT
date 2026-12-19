#!/usr/bin/env node
/**
 * Proof of life for the long, silent steps of setup, doctor and the build (see electron/activity.cjs).
 *
 *   node scripts/with-activity.cjs --label "npm ci" --watch node_modules -- npm ci --no-audit --no-fund
 *   (--first and --every, in milliseconds, change when the first line and the next ones print;
 *    --summary adds the closing line `√ npm ci  done in 44s · 311 MB · 7.1 MB/s` of a step run without the live line;
 *    --limit <kind>, --idle-ms and --hard-ms end a step that makes no progress or runs too long, killing its whole
 *    process tree and printing `no progress for 90 s, trying next source` (limits: scripts/live-console.cjs STEP_LIMITS);
 *    --indeterminate draws the bouncing bar of a step with no total)
 *
 * runs the command with its output untouched and, beside it, prints `still working · 1m20s · 412 MB so far · 5 MB/s`
 * every few seconds, so a console that shows nothing for minutes is not mistaken for a hung one. From code:
 * `withActivity(label, folders, () => spawnSync(...))` does the same around a synchronous call. The exit code is the
 * command's own. FRIDAY_ACTIVITY=0 turns the lines off. On a real console the ticker of a synchronous call draws ONE
 * live row in place (spinner, label, bouncing bar, the time and growth), and the row is erased when the call returns:
 * no permanent `still working` line is left behind. A log, a pipe or NO_COLOR keeps the plain lines.
 */
"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");

const core = require("./electron-module.cjs").load("activity.cjs");

const off = () => process.env.FRIDAY_ACTIVITY === "0";

/** True while the process `pid` exists (`signal 0` only asks); a pid we may not signal still exists. `kill` is injectable. */
function parentAlive(pid, kill = process.kill.bind(process)) {
  if (!pid) return true;
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === "EPERM";
  }
}

/** Block this thread for `ms` (a synchronous call is running anyway; this only lets a killed ticker's last frame land). */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));
  } catch {
    /* no wait: the erase still runs */
  }
}

/**
 * POSIX: how long stop() waits after the kill before it erases the live row. There the ticker's SIGTERM handler erases its
 * own row, and a killed child stays a zombie until this blocked process reaps it (it still answers `signal 0`), so only a
 * short settle is needed and asking whether it is gone would not help.
 */
const LIVE_SETTLE_MS = 120;

/** Windows: the longest stop() waits for a killed ticker to be gone before it erases the row anyway. */
const LIVE_GONE_MS = 2_000;

/** How often stop() asks whether the killed ticker is gone. */
const LIVE_GONE_POLL_MS = 15;

/**
 * Wait until the process `pid` is gone, at most `limitMs`. On Windows a kill is TerminateProcess, which only starts the
 * end of the process and runs no handler: a frame the ticker was writing can still land after a timed erase and glue the
 * next line to it. A process that is gone writes nothing more (`signal 0` there checks that the process has exited, and
 * the open ChildProcess handle keeps its pid from being reused). `alive`, `sleep` and `now` are injectable for tests.
 */
function waitGone(
  pid,
  { alive = parentAlive, sleep = sleepSync, now = Date.now, limitMs = LIVE_GONE_MS } = {},
) {
  if (!pid) return;
  const until = now() + limitMs;
  while (alive(pid) && now() < until) sleep(LIVE_GONE_POLL_MS);
}

/** How long the live ticker waits before its first frame (see runLiveTicker): a call that returns sooner draws nothing. */
const liveShowDelay = (first) => Math.min(Math.max(0, Number(first) || 0), 1_000);

/**
 * Start the ticker as its own process (a synchronous call blocks this one). Returns `{ stop() }`. `live` (a real console,
 * see liveWanted) makes the ticker draw one row in place instead of printing lines; stop() then kills it, waits until it
 * can draw no more (on Windows until the process is gone, see waitGone; elsewhere a short settle) and erases the row and
 * shows the cursor itself, because a ticker ended with TerminateProcess (Windows) runs no handler. A call that returned
 * before the ticker could draw its first frame is neither waited for nor erased: a quick call costs no pause and never
 * wipes a line the caller left open. `spawnChild`, `stream`, `sleep`, `now`, `alive` and `platform` are injectable for tests.
 */
function startTickerProcess({
  label,
  watch = [],
  first = 8_000,
  every = 15_000,
  combine = "sum",
  live = false,
  spawnChild = spawn,
  stream = process.stdout,
  sleep = sleepSync,
  now = Date.now,
  alive = parentAlive,
  platform = process.platform,
} = {}) {
  if (off()) return { stop() {} };
  const began = now();
  let child = null;
  try {
    child = spawnChild(
      process.execPath,
      [
        __filename,
        live ? "--ticker-live" : "--ticker",
        label,
        watch.join(path.delimiter),
        String(first),
        String(every),
        combine,
        String(process.pid),
      ],
      { stdio: ["ignore", "inherit", "inherit"], windowsHide: true },
    );
    child.on("error", () => {});
  } catch {
    child = null;
  }
  let stopped = false;
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        child?.kill();
      } catch {
        /* already gone */
      }
      // Only a live ticker drew a row: a log keeps its lines byte for byte, and nothing is written there.
      if (!live || !child) return;
      if (now() - began < liveShowDelay(first)) return;
      // The erase is written only once the ticker can write no more frame, so the next line starts on a clean row.
      if (platform === "win32") waitGone(child.pid, { alive, sleep, now });
      else sleep(LIVE_SETTLE_MS);
      try {
        stream.write("\r\x1b[K\x1b[?25h");
      } catch {
        /* the console is gone */
      }
    },
  };
}

/** Run a synchronous step with a ticker beside it. The step's own result is returned. */
function withActivity(label, watch, step, timing = {}) {
  const ticker = startTickerProcess({ label, watch, live: liveWanted(), ...timing });
  try {
    return step();
  } finally {
    ticker.stop();
  }
}

/** A real console that wants the live line (colour, a moving spinner). A log file, CI or NO_COLOR gets plain lines. */
function liveWanted(env = process.env, stream = process.stdout) {
  if (off()) return false;
  if (String(env.FRIDAY_LIVE_LINE ?? "") === "0") return false;
  return require("./live-console.cjs").colorWanted(stream, env) && Boolean(stream && stream.isTTY);
}

/** The limit flags of a step (see STEP_LIMITS in scripts/live-console.cjs), as host arguments. */
function limitArgs(timing = {}) {
  return [
    ...(timing.limit ? ["--limit", String(timing.limit)] : []),
    ...(timing.idleMs !== undefined ? ["--idle-ms", String(timing.idleMs)] : []),
    ...(timing.hardMs !== undefined ? ["--hard-ms", String(timing.hardMs)] : []),
    ...(timing.indeterminate ? ["--indeterminate"] : []),
    ...(Number(timing.expectBytes) > 0
      ? ["--expect-bytes", String(Math.round(timing.expectBytes))]
      : []),
  ];
}

/**
 * Run `cmd args` and return its { status, error } like spawnSync. On a real console the command runs under the live
 * line of scripts/live-console.cjs (colour, a spinner, the time, size and speed, one summary line at the end); anywhere
 * else it runs as before with a "still working" line every few seconds.
 */
function withActivityCommand(label, watch, cmd, args, spawnOptions = {}, timing = {}) {
  const win = require("./win-spawn.cjs");
  // A step with a limit always runs under the host, on a console or in a log: only the host can stop its whole tree.
  const limited = !off() && Boolean(timing.limit || timing.idleMs || timing.hardMs);
  // A command that draws its own live board (the wheel downloads) owns the console: its output is not piped through the
  // host, so the board sees a real console and redraws its rows in place, and its own speed and sizes stay the only ones.
  if (!timing.board && (liveWanted() || limited)) {
    const hostArgs = [
      path.join(__dirname, "live-console.cjs"),
      "--label",
      label,
      "--watch",
      (watch || []).join(path.delimiter),
      "--combine",
      timing.combine === "max" ? "max" : "sum",
      ...(spawnOptions.cwd ? ["--cwd", spawnOptions.cwd] : []),
      ...limitArgs(timing),
      "--",
      cmd,
      ...args,
    ];
    return win.spawnDirect(process.execPath, hostArgs, {
      stdio: "inherit",
      ...(spawnOptions.env ? { env: spawnOptions.env } : {}),
    });
  }
  const run = () =>
    /^npm(\.cmd)?$/i.test(path.basename(String(cmd)))
      ? win.spawnNpm(args, { stdio: "inherit", ...spawnOptions })
      : win.spawnDirect(cmd, args, { stdio: "inherit", ...spawnOptions });
  const began = Date.now();
  // The command writes to this console itself (and may draw its own board): a row redrawn in place would be glued to its
  // lines, so its ticker keeps the plain lines, held back while a board is drawn.
  const result = withActivity(label, watch, run, { ...timing, live: false });
  // A step that draws its own board (`timing.board`) has its sizes and speeds in the board's rows: a folder-growth summary
  // after it would print a second, different size (a 23.3 KB file read as 112 B).
  if (timing.summary && !off() && !timing.board) {
    const ms = Date.now() - began;
    let bytes = 0;
    try {
      bytes = (watch || []).length ? core.sizeOfAll(watch, timing.combine, began - 1000) : 0;
    } catch {
      /* the closing line then holds the time only */
    }
    const ok = !result.error && result.status === 0;
    process.stdout.write(
      `${require("./live-console.cjs").summaryLine({ label, ok, ms, bytes, code: result.status, speed: 0, plain: true })}\n`,
    );
  }
  return result;
}

/**
 * The live ticker (`--ticker-live`): ONE row redrawn in place on this console, the label with the spinner, the bouncing
 * bar and the time and growth beside it. It keeps away while a download board owns the console, and is erased on a
 * signal, when the process that asked for it is gone, and (from outside, see stop) after a kill that runs no handler.
 */
function runLiveTicker({ label, watch, combine, owner, first }) {
  const ui = require("./live-console.cjs");
  const live = new ui.LiveLine({ boardActive: () => core.boardIsActive(1500) });
  live.setIndeterminate(true);
  const ticker = core.startTicker({
    label,
    watch,
    first: 1000,
    every: 1000,
    combine,
    boardActive: () => false,
    cause: "stall",
    write: (_line, text) => live.setDetail(String(text || "").replace(/^still working · /, "")),
  });
  // A call that returns within a second never flashes a row; a longer one shows it at once after that (not after `first`,
  // which only spaces the plain lines of a log).
  const show = setTimeout(() => live.start(label), liveShowDelay(first));
  const leave = () => {
    clearTimeout(show);
    ticker.stop();
    live.stop("");
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGBREAK", "SIGHUP"]) {
    try {
      process.on(signal, leave);
    } catch {
      /* a signal this platform does not have */
    }
  }
  setInterval(() => {
    if (!parentAlive(owner)) leave();
  }, 1_000);
}

function main(argv) {
  if (argv[0] === "--ticker-live") {
    const [, label, watchText, first, , combine, owner] = argv;
    runLiveTicker({
      label,
      first: Number.isFinite(Number(first)) ? Number(first) : 1_000,
      watch: watchText ? watchText.split(path.delimiter).filter(Boolean) : [],
      combine: combine === "max" ? "max" : "sum",
      owner: Number(owner) || 0,
    });
    return;
  }
  if (argv[0] === "--ticker") {
    const [, label, watchText, first, every, combine, owner] = argv;
    core.startTicker({
      label,
      watch: watchText ? watchText.split(path.delimiter).filter(Boolean) : [],
      first: Number(first) || 8_000,
      every: Number(every) || 15_000,
      combine: combine === "max" ? "max" : "sum",
      // A log has no moving line: each line says why the step is believed alive (disk +12 MB, child output, antivirus).
      cause: true,
    });
    // The ticker's timers are unref'd for library use; this process exists only to tick, so keep it alive.
    // ...but never longer than the process that asked for it: a killed parent must not leave a ticker printing for ever.
    const parent = Number(owner) || 0;
    setInterval(() => {
      if (!parentAlive(parent)) process.exit(0);
    }, 5_000);
    return;
  }
  const split = argv.indexOf("--");
  const options = split === -1 ? argv : argv.slice(0, split);
  const command = split === -1 ? [] : argv.slice(split + 1);
  if (!command.length) {
    console.error(
      'usage: node scripts/with-activity.cjs --label "<name>" [--watch <dir>;<dir>] -- <command> [args]',
    );
    process.exit(2);
  }
  const value = (flag) => {
    const at = options.indexOf(flag);
    return at === -1 ? "" : options[at + 1] || "";
  };
  const label = value("--label") || path.basename(command[0]);
  const watch = value("--watch")
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => path.resolve(dir));
  const win = require("./win-spawn.cjs");
  const [cmd, ...args] = command;
  const timing = {};
  if (value("--first")) timing.first = Number(value("--first"));
  if (value("--every")) timing.every = Number(value("--every"));
  if (options.includes("--summary")) timing.summary = true;
  if (value("--limit")) timing.limit = value("--limit");
  if (value("--idle-ms")) timing.idleMs = Number(value("--idle-ms"));
  if (value("--hard-ms")) timing.hardMs = Number(value("--hard-ms"));
  if (options.includes("--indeterminate")) timing.indeterminate = true;
  void win;
  const result = withActivityCommand(label, watch, cmd, args, {}, timing);
  if (result.error) {
    console.error(`[FRIDAY] ${label}: ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status === null ? 1 : result.status);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = {
  withActivity,
  withActivityCommand,
  liveWanted,
  startTickerProcess,
  parentAlive,
  waitGone,
  limitArgs,
  pipWatchDirs: core.pipWatchDirs,
  wingetWatchDirs: core.wingetWatchDirs,
};
