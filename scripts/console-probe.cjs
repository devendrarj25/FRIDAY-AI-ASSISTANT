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

module.exports = { probe, defaultVtCheck, windowsBuild, WINDOWS_VT_BUILD };
