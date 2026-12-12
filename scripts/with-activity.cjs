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
 * command's own. FRIDAY_ACTIVITY=0 turns the lines off.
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

/** Start the ticker as its own process (a synchronous call blocks this one). Returns `{ stop() }`. */
function startTickerProcess({
  label,
  watch = [],
  first = 8_000,
  every = 15_000,
  combine = "sum",
} = {}) {
  if (off()) return { stop() {} };
  let child = null;
  try {
    child = spawn(
      process.execPath,
      [
        __filename,
        "--ticker",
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
  return {
    stop() {
      try {
        child?.kill();
      } catch {
        /* already gone */
      }
    },
  };
}

/** Run a synchronous step with a ticker beside it. The step's own result is returned. */
function withActivity(label, watch, step, timing = {}) {
  const ticker = startTickerProcess({ label, watch, ...timing });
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
  const result = withActivity(label, watch, run, timing);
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

function main(argv) {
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
  limitArgs,
  pipWatchDirs: core.pipWatchDirs,
  wingetWatchDirs: core.wingetWatchDirs,
};
