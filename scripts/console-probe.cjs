/**
 * What this console can draw: one reading, shared by the live line, the download board and the closing table.
 *
 *   probe(env, stdout, { vtCheck, codePage }) -> { vt, unicode, colorDepth, columns, interactive }
 *
 *   vt           escape sequences and cursor movement work (a bar can be redrawn in place)
 *   unicode      the braille spinner, the ellipsis and Hindi text can be printed; false gives ASCII (`#`/`-`, `|/-\`)
 *   colorDepth   0 (no colour), 4, 8 or 24 bits
 *   columns      the width of the console
 *   interactive  a person is watching a real console (false for a log file, a pipe or CI: plain lines)
 *
 * Rules: NO_COLOR turns colour off, FORCE_COLOR turns it on, CI means plain lines, WT_SESSION / TERM_PROGRAM /
 * ConEmuANSI mean a full terminal. Anywhere else on Windows the answer comes from the injectable `vtCheck`
 * (the default asks whether this Windows build has virtual terminal processing) and `codePage` (65001 is UTF-8).
 * The probe never throws and never prints, so a failed reading only means the plainer output.
 */
"use strict";

const os = require("node:os");

const set = (value) => String(value ?? "") !== "";

/** Windows 10 from build 14393 (1607) turns virtual terminal processing on for the console Node writes to. */
const WINDOWS_VT_BUILD = 14393;

function windowsBuild(release = os.release()) {
  const parts = String(release).split(".");
  return Number(parts[2]) || 0;
}

/** The default check: does this Windows build know virtual terminal processing at all. Injectable for tests. */
function defaultVtCheck(platform = process.platform, release = os.release()) {
  if (platform !== "win32") return true;
  return windowsBuild(release) >= WINDOWS_VT_BUILD;
}

/** The active code page on Windows when the caller knows it (FRIDAY_CODEPAGE, set by setup-windows.ps1), else 0. */
function defaultCodePage(env) {
  return Number(env.FRIDAY_CODEPAGE) || 0;
}

const FULL_TERMINAL = (env) =>
  set(env.WT_SESSION) ||
  set(env.TERM_PROGRAM) ||
  String(env.ConEmuANSI ?? "").toUpperCase() === "ON";

const localeIsUtf8 = (env) => /utf-?8/i.test(String(env.LC_ALL || env.LC_CTYPE || env.LANG || ""));

function forcedColor(env) {
  if (!set(env.FORCE_COLOR) || String(env.FORCE_COLOR) === "0") return 0;
  const level = Number(env.FORCE_COLOR);
  if (level >= 3) return 24;
  if (level === 2) return 8;
  return 4;
}

function probe(env = process.env, stdout = process.stdout, hooks = {}) {
  const platform = hooks.platform || process.platform;
  const isTty = Boolean(stdout && stdout.isTTY) || String(env.FRIDAY_LIVE_TTY ?? "") === "1";
  const dumb = String(env.TERM || "") === "dumb";
  const noColor = set(env.NO_COLOR) || String(env.FRIDAY_ACTIVITY ?? "") === "0";
  const forced = forcedColor(env);
  const ci = set(env.CI) && String(env.CI) !== "0" && String(env.CI) !== "false";
  const full = FULL_TERMINAL(env);

  let vt = false;
  if (!dumb) {
    if (forced || full) vt = true;
    else if (isTty) {
      try {
        vt = Boolean((hooks.vtCheck || (() => defaultVtCheck(platform)))());
      } catch {
        vt = false;
      }
    }
  }

  let unicode;
  if (String(env.FRIDAY_ASCII ?? "") === "1" || dumb) unicode = false;
  else if (platform !== "win32")
    unicode = localeIsUtf8(env) || full || !set(env.LC_ALL || env.LANG);
  else if (full) unicode = true;
  else {
    let page = 0;
    try {
      page = Number((hooks.codePage || (() => defaultCodePage(env)))()) || 0;
    } catch {
      page = 0;
    }
    unicode = page === 65001;
  }

  let colorDepth = 0;
  if (!noColor && !dumb && vt) {
    if (forced) colorDepth = forced;
    else if (/truecolor|24bit/i.test(String(env.COLORTERM || "")) || set(env.WT_SESSION))
      colorDepth = 24;
    else if (stdout && typeof stdout.getColorDepth === "function") {
      try {
        colorDepth = Number(stdout.getColorDepth()) || 4;
      } catch {
        colorDepth = 4;
      }
    } else colorDepth = isTty ? 4 : 0;
  }

  const columns =
    Number(stdout && stdout.columns) || Number(env.FRIDAY_COLUMNS) || Number(env.COLUMNS) || 100;

  // CI means plain lines even when the runner gives the step a pseudo console.
  const interactive = isTty && !ci && !dumb && vt;

  return { vt, unicode, colorDepth, columns, interactive };
}

/* ------------------------------------------------------------------------------------- cursor and synchronized output */

const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const SYNC_BEGIN = "\x1b[?2026h";
const SYNC_END = "\x1b[?2026l";

/**
 * One redraw as one write. Windows Terminal, WezTerm, iTerm2 and other modern terminals hold a frame wrapped in
 * synchronized output (mode 2026) until it is whole, so a row never shows blank between its erase and its redraw; the
 * legacy console host ignores the mode. Anywhere else the text is returned as it is.
 */
function synchronized(text, env = process.env) {
  return set(env.WT_SESSION) || set(env.TERM_PROGRAM) ? `${SYNC_BEGIN}${text}${SYNC_END}` : text;
}

const hiddenOn = new Set();
const restorers = new Set();
const hooked = new WeakSet();

/** Put the cursor back, run every registered eraser (a live row left on screen) and reset the colour. Idempotent. */
function restoreConsole() {
  for (const erase of [...restorers]) {
    try {
      erase();
    } catch {
      /* the console is closing anyway */
    }
  }
  for (const stream of [...hiddenOn]) {
    hiddenOn.delete(stream);
    try {
      stream.write(`\x1b[0m${SHOW_CURSOR}`);
    } catch {
      /* a closed stream has nothing left to restore */
    }
  }
}

/** Restore the console when the process ends in any way: a normal exit, process.exit, a crash, Ctrl+C or a closed window. */
function hookProcess(proc) {
  if (hooked.has(proc)) return;
  hooked.add(proc);
  proc.on("exit", restoreConsole);
  // A monitor: it sees a crash and never turns it into a silent exit.
  proc.on("uncaughtExceptionMonitor", restoreConsole);
  const signals = [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ...(proc.platform === "win32" || process.platform === "win32" ? [["SIGBREAK", 149]] : []),
  ];
  for (const [signal, code] of signals) {
    const handler = () => {
      restoreConsole();
      // The default of Node.js is to end the process; a program with its own handler (runLive's) keeps deciding.
      if (proc.listenerCount(signal) <= 1) proc.exit(code);
    };
    proc.on(signal, handler);
  }
}

/**
 * Hide the cursor while a live row or board redraws (a visible cursor blinks at the end of the row and jumps between
 * rows). Only on a real terminal with escape sequences; the cursor is shown again by `showCursor`, at the process end
 * and on a crash or a signal. `erase` (optional) is run on those paths first: it wipes the row left on screen.
 * Returns true when the cursor was hidden.
 */
function hideCursor(stream, env = process.env, { erase, proc } = {}) {
  if (!stream || !stream.isTTY || !probe(env, stream).vt) return false;
  const real = proc || (stream === process.stdout || stream === process.stderr ? process : null);
  if (real) hookProcess(real);
  if (erase) restorers.add(erase);
  if (!hiddenOn.has(stream)) {
    hiddenOn.add(stream);
    stream.write(HIDE_CURSOR);
  }
  return true;
}

/** Show the cursor again (the live row ended). Safe to call when it was never hidden. */
function showCursor(stream, erase) {
  if (erase) restorers.delete(erase);
  if (!stream || !hiddenOn.delete(stream)) return;
  stream.write(SHOW_CURSOR);
}

/**
 * Show the cursor and reset the colour whatever this process did: a live host or a board killed by `taskkill /F` (no exit
 * hook runs on TerminateProcess) leaves the cursor hidden in the window. Idempotent; nothing on a pipe or a plain console.
 */
function forceShowCursor(stream = process.stdout, env = process.env) {
  if (!stream || !stream.isTTY || !probe(env, stream).vt) return false;
  try {
    stream.write(`\x1b[0m${SHOW_CURSOR}`);
  } catch {
    return false;
  }
  return true;
}

module.exports = {
  probe,
  forceShowCursor,
  defaultVtCheck,
  windowsBuild,
  WINDOWS_VT_BUILD,
  hideCursor,
  showCursor,
  restoreConsole,
  synchronized,
  HIDE_CURSOR,
  SHOW_CURSOR,
};
