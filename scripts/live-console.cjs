#!/usr/bin/env node
/**
 * The console look of setup, Doctor and the build: colour that means something, and one live line that moves.
 *
 * Three pieces, each small and testable:
 *
 *  1. `colorize(line)` gives a printed line its colours by what it says (ok green, FAIL red, INFO and NOTE yellow, a
 *     step that is working cyan, the `[FRIDAY]` tag dim, banners bold). `installColorConsole()` applies it to
 *     console.log/info/warn/error of a script that prints in plain text, only on a real console that wants colour.
 *
 *  2. `LiveLine` is the line at the bottom of the output that proves a step is alive: a spinner, the name of the step
 *     with a light that sweeps across its letters, and the time, size and speed so far. Any text printed meanwhile
 *     goes above it (the line is erased, the text printed, the line drawn again), so nothing is overwritten and the
 *     bottom line never sits in the middle of the output. It stays out of the way of a live download bar (a board or
 *     a bar touches the shared stamp, electron/activity.cjs) so there is never a bar and a spinner on one row.
 *
 *  3. `runLive` runs a command under that line: the command's output is read, coloured and printed above the line,
 *     and when it ends the line is replaced by one summary (`√ pip  DONE in 1m48s · 507.0 MB`).
 *
 * Off a real console (a log file, CI, NO_COLOR, FRIDAY_ACTIVITY=0) nothing here draws: callers fall back to the plain
 * "still working" lines of scripts/with-activity.cjs, so a log stays readable.
 *
 *   node scripts/live-console.cjs --label "pip" --watch <dir>;<dir> [--combine max] [--cwd <dir>] [--tidy] -- <command> [args]
 *
 * `--tidy` is for an installer such as winget: its progress frames are dropped, its readable lines are held back (only the
 * live line and the closing row show; the lines print if the step fails, and FRIDAY_VERBOSE=1 prints them as they come),
 * and the share it reports is drawn as a solid bar on the live line. `--ok` lists exit codes that are not a failure (the
 * code still goes back to the caller unchanged).
 */
"use strict";

const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { solidBarOf, bounceBarOf, recolorBars } = require("./console-bar.cjs");
const {
  probe,
  hideCursor,
  showCursor,
  restoreConsole,
  forceShowCursor,
  synchronized,
} = require("./console-probe.cjs");
const {
  displayWidth,
  fit,
  wrap,
  lineWidth,
  PREFIX,
  formatBytes,
  formatDuration,
} = require("./console-table.cjs");
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");

const ESC = "\x1b[";
const RESET = `${ESC}0m`;
const paint = (code, text) => (text === "" ? text : `${ESC}${code}m${text}${RESET}`);
const dim = (t) => paint("2", t);
const bold = (t) => paint("1", t);
const green = (t) => paint("32", t);
const red = (t) => paint("31", t);
const yellow = (t) => paint("33", t);
const cyan = (t) => paint("36", t);
const magenta = (t) => paint("35", t);
const boldGreen = (t) => paint("1;32", t);
const boldRed = (t) => paint("1;31", t);
const boldCyan = (t) => paint("1;36", t);
// The grey detail text of a finished or running step (time, size, speed) is a soft violet: readable on a dark console,
// where the dim grey was not what the owner wanted to read, and where the 16-colour purple is too dark. Consoles
// without 24-bit colour show the nearest colour.
const purple = (t) => paint("38;2;187;154;247", t);

/** Colour is wanted on a real console, never with NO_COLOR, never on a dumb terminal; FORCE_COLOR asks for it. */
function colorWanted(stream = process.stdout, env = process.env) {
  if (String(env.NO_COLOR ?? "") !== "") return false;
  if (String(env.FRIDAY_ACTIVITY ?? "") === "0") return false;
  if (String(env.TERM || "") === "dumb") return false;
  if (String(env.FORCE_COLOR ?? "") !== "" && String(env.FORCE_COLOR) !== "0") return true;
  // A step run under a live host is piped, but the host prints to a real console.
  if (String(env.FRIDAY_LIVE_TTY ?? "") === "1") return true;
  return Boolean(stream && stream.isTTY);
}

const hasEscape = (text) => text.includes("\x1b");
/** Cursor movement or an erase: the output redraws a row itself. A colour code alone is just a coloured line. */
const redrawsInPlace = (text) => text.includes("\r") || /\x1b\[[0-9;]*[A-HJKSTf]/.test(text);

/* ------------------------------------------------------------------------------------------------- colour */

const STATUS_WORD = [
  [/^(ok)(\s)/i, (w) => green(w)],
  [/^(PASS)\b/, (w) => boldGreen(w)],
  [/^(FAIL(?:ED)?|MISSING|ACTION REQUIRED|RESTART WINDOWS)\b/, (w) => boldRed(w)],
  [/^(INFO|NOTE|NOTICE|SKIP(?:PED)?|later|OPTIONAL|WARN)\b/i, (w) => yellow(w)],
  // The closing of a build: the first error in red, the next step in cyan.
  [/^(First error:)/, (w) => boldRed(w)],
  [/^(Next:)/, (w) => boldCyan(w)],
  [/^(fetching|updating|installing|downloading|pulling|running|checking)\b/i, (w) => cyan(w)],
];

/**
 * The line with colours. A line that already carries colour, or an empty one, is returned as it is. The text is never
 * changed, only wrapped in colour codes, so a log written without colour holds the same words.
 */
function colorize(line) {
  const original = String(line ?? "");
  if (!original.trim() || hasEscape(original)) return original;
  // A bar drawn as `[#####-----]` becomes one solid coloured line; the words around it do not change.
  const text = recolorBars(original);
  // The head of a stage (`[FRIDAY] doctor 4/10: ...`, `[FRIDAY] build 3/13: ...`).
  const stage = /^(\[FRIDAY\]) (doctor|build) (\d+)\/(\d+): (.*)$/.exec(text);
  if (stage) {
    const [, stageTag, name, n, total, title] = stage;
    // The same bar as the setup head (setup-windows.ps1 Write-Stage): 24 cells for every step, fewer only when the console
    // is too narrow for the words in front of it. The length of the title never shortens it: a long title wraps instead.
    const words = `${stageTag} ${name} ${n}/${total}  `;
    const cells = Math.min(24, lineWidth() - displayWidth(words) - 1);
    if (cells < 4) return `${dim(stageTag)} ${boldCyan(`${name} ${n}/${total}`)} ${bold(title)}`;
    const bar = solidBarOf(Number(n) / Math.max(1, Number(total)), cells, "running");
    return `${dim(stageTag)} ${boldCyan(`${name} ${n}/${total}`)} ${bar} ${bold(title)}`;
  }
  // Banners: the verdict of a whole step.
  if (
    /\b(SETUP PASS|DOCTOR PASS|TOOLCHAIN PASS|BUILD READY|READY TO INSTALL FRIDAY|ready to build)\b/i.test(
      text,
    )
  ) {
    return boldGreen(text);
  }
  if (
    /\b(SETUP FAIL|DOCTOR FAIL|BUILD FAILED|NOT READY FOR BUILD|FAILED)\b/.test(text) &&
    !/^\s*PASS\b/.test(text)
  ) {
    return boldRed(text);
  }
  if (/^FRIDAY BUILD PARTIAL\b/.test(text)) return yellow(text);
  // The headings of the closing table and the install guide.
  if (/^(WHAT WAS BUILT|CHECKS AND TESTS|NOTICES LEFT|INSTALL GUIDE|LATER, IN .+)\s*$/.test(text)) {
    return boldCyan(text);
  }
  // The names of the install guide lines (`  Install : ...`): cyan name, the text as it is.
  const guide =
    /^(\s{2})(Built|Kept|Install|Portable|Check|Repair|Update|Data|Later|Step \d)(\s*:)(.*)$/.exec(
      text,
    );
  if (guide) return `${guide[1]}${cyan(guide[2])}${guide[3]}${guide[4]}`;
  if (/^[-=]{10,}\s*$/.test(text)) return dim(text);
  const tagged = /^(\[FRIDAY\])(\s*)(.*)$/s.exec(text);
  if (tagged) {
    const [, tag, gap, rest] = tagged;
    return `${dim(tag)}${gap}${colorBody(rest)}`;
  }
  return colorBody(text);
}

function colorBody(text) {
  for (const [pattern, wrap] of STATUS_WORD) {
    const hit = pattern.exec(text);
    if (hit) return `${wrap(hit[1])}${text.slice(hit[1].length)}`;
  }
  // `numpy ok`, `chromadb ok (semantic memory enabled)`: the verdict closes the line.
  const closing = /^(\S[^]*?)(\s+)(ok)(\s.*)?$/.exec(text);
  if (closing && closing[1].length < 40) {
    return `${closing[1]}${closing[2]}${green(closing[3])}${purple(closing[4] ?? "")}`;
  }
  // Table rows: PASS / FAIL / MISSING / SKIPPED in the first column.
  const row = /^(PASS|FAIL|MISSING|SKIPPED|SKIP|WARN|NOTICE)(\s+)(\S.*)$/.exec(text);
  if (row) {
    const word =
      row[1] === "PASS"
        ? boldGreen(row[1])
        : /^SKIP/.test(row[1]) || row[1] === "WARN" || row[1] === "NOTICE"
          ? yellow(row[1])
          : boldRed(row[1]);
    return `${word}${row[2]}${row[3]}`;
  }
  return text;
}

/** Colour the output of a plain-text script: console.log/info/warn/error. Returns the function that undoes it. */
const cursorGuarded = new WeakSet();

function installColorConsole(env = process.env) {
  if (!colorWanted(process.stdout, env)) return () => {};
  // A child board or host killed by taskkill /F runs no exit hook and leaves the cursor hidden: the wrapper that owns this
  // console (Doctor, the build) puts it back on its own way out, whatever ended the children.
  if (!cursorGuarded.has(process)) {
    cursorGuarded.add(process);
    process.on("exit", () => forceShowCursor(process.stdout, env));
  }
  const originals = {};
  for (const name of ["log", "info", "warn", "error"]) {
    originals[name] = console[name];
    console[name] = (...args) => {
      if (args.length && typeof args[0] === "string") args[0] = colorize(args[0]);
      return originals[name].apply(console, args);
    };
  }
  return () => {
    for (const name of Object.keys(originals)) console[name] = originals[name];
  };
}

/**
 * A library that draws its own progress bar straight to the stream (electron-builder's download bar) bypasses console.log,
 * so its `[=====   ]` stayed plain text. While this is active every chunk written to the stream gets the same solid bar as
 * the rest of the console. Returns the function that undoes it.
 */
function recolorStream(stream = process.stdout, env = process.env) {
  if (!stream || typeof stream.write !== "function" || !colorWanted(stream, env)) return () => {};
  const original = stream.write;
  stream.write = function write(chunk, ...rest) {
    const text = typeof chunk === "string" ? chunk : null;
    return original.call(this, text === null ? chunk : recolorBars(text), ...rest);
  };
  return () => {
    stream.write = original;
  };
}

/* ------------------------------------------------------------------------------------------------ live line */

const BAR_CELLS = 16;

/** `text` cut to `width` columns with an ellipsis, at the last space when one leaves at least half of it. */
function fitWords(text, width) {
  const value = String(text);
  if (displayWidth(value) <= width) return value;
  const cut = fit(value, width);
  const body = cut.endsWith("…") ? cut.slice(0, -1) : cut;
  const space = body.lastIndexOf(" ");
  return space >= body.length / 2 ? `${body.slice(0, space).trimEnd()}…` : cut;
}
const BRAILLE = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ASCII = ["|", "/", "-", "\\"];

/** Windows Terminal and every modern console draw the braille spinner; an old console host gets plain ASCII. */
function spinnerFrames(env = process.env) {
  if (String(env.FRIDAY_ASCII ?? "") === "1") return ASCII;
  if (process.platform !== "win32") return BRAILLE;
  return probe(env, process.stdout).unicode ? BRAILLE : ASCII;
}

/** The label with one bright letter sweeping across it, so the words themselves look busy. */
function shimmer(label, tick) {
  const text = String(label);
  if (!text.length) return "";
  const at = tick % (text.length + 6);
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const d = Math.abs(i - at);
    out +=
      d === 0 ? paint("1;97", text[i]) : d === 1 ? paint("1;96", text[i]) : paint("36", text[i]);
  }
  return out;
}

/** Milliseconds on a clock that only moves forward: a changed system time (a sync, a sleep, a manual change) cannot trip a limit. */
const mono = () => performance.now();

/** `14s` under a minute, else the one duration format of the console (`6m52s`, `1h03m`). */
const clock = (ms) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return total < 60 ? `${total}s` : formatDuration(total * 1000);
};

/** A piped step prints at most one line this often. */
const PIPED_EVERY_MS = 15_000;

class LiveLine {
  constructor({
    stream = process.stdout,
    env = process.env,
    now = Date.now,
    frames = spinnerFrames(env),
    everyMs = 110,
    boardActive = () => false,
  } = {}) {
    this.stream = stream;
    this.now = now;
    this.frames = frames;
    this.everyMs = everyMs;
    this.boardActive = boardActive;
    this.label = "";
    this.detail = "";
    this.progress = null;
    this.indeterminate = false;
    this.tick = 0;
    this.timer = null;
    this.drawn = false;
    this.paused = false;
    this.started = 0;
    this.env = env;
    // Output that is not a console (a pipe, a file, CI) is never redrawn: a spinner there would write a new frame ten times a
    // second into the log. `piped` lines stand in for it: the label once, then a plain line every 15 s (see start and draw).
    this.piped = Boolean(stream) && stream.isTTY !== true;
    this.lastFrame = "";
    this.lastPlain = "";
    this.lastPlainAt = 0;
    // Run on exit, a crash or Ctrl+C while a row is drawn: the frozen frame is wiped (console-probe restoreConsole).
    this.wipe = () => this.erase();
  }

  get active() {
    return this.timer !== null;
  }

  start(label) {
    this.label = label;
    this.started = this.now();
    this.paused = false;
    if (this.piped) {
      if (!this.timer) {
        // One quiet timer: a plain line every 15 s while the step runs, never a spinner frame.
        this.timer = setInterval(() => this.draw(), PIPED_EVERY_MS);
        this.timer.unref?.();
      }
      this.lastPlainAt = this.now();
      this.stream.write(`${this.label}\n`);
      return;
    }
    if (!this.timer) {
      // A visible cursor blinks at the end of a row that redraws ten times a second.
      hideCursor(this.stream, this.env, { erase: this.wipe });
      this.timer = setInterval(() => this.draw(), this.everyMs);
      this.timer.unref?.();
    }
    this.draw();
  }

  /** The time, size and speed after the label. */
  setDetail(text) {
    this.detail = String(text || "");
  }

  /** A step with no total (npm ci, pip, Electron): a lit window bounces along the bar, so it is seen to move. */
  setIndeterminate(on = true) {
    this.indeterminate = Boolean(on);
  }

  /** A known share (0..1) draws a solid bar after the label; null (the default) draws none. */
  setProgress(fraction) {
    this.progress = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : null;
  }

  width() {
    const columns =
      Number(this.stream && this.stream.columns) || Number(process.env.FRIDAY_COLUMNS) || 100;
    // A console that is narrower than the line must not wrap it: the cursor would then sit one row too low.
    return Math.max(10, columns - 1);
  }

  frame() {
    const elapsed = clock(this.now() - this.started);
    const spin = cyan(this.frames[this.tick % this.frames.length]);
    const detail = this.detail ? purple(` · ${this.detail}`) : purple(` · ${elapsed}`);
    const bar =
      this.progress === null
        ? this.indeterminate
          ? ` ${bounceBarOf(Math.floor(this.tick / 2), BAR_CELLS)}`
          : ""
        : ` ${solidBarOf(this.progress, BAR_CELLS, "running")} ${String(Math.round(this.progress * 100)).padStart(3)}%`;
    return `${spin} ${shimmer(this.label, this.tick)}${bar}${detail}`;
  }

  erase() {
    if (this.drawn) this.stream.write("\r\x1b[K");
    this.drawn = false;
    this.lastFrame = "";
  }

  draw() {
    if (!this.active) return;
    if (this.piped) {
      // A plain line only when the words changed or 15 s passed; the same line is never written twice in a row.
      const at = this.now();
      const text = `${this.label}${this.detail ? ` · ${this.detail}` : ` · ${clock(at - this.started)}`}`;
      if (at - this.lastPlainAt < PIPED_EVERY_MS - 1000) return;
      this.lastPlainAt = at;
      if (text !== this.lastPlain) this.stream.write(`${text}\n`);
      this.lastPlain = text;
      return;
    }
    this.tick += 1;
    // A live download bar or board owns the bottom row right now.
    if (this.paused || this.boardActive()) {
      this.erase();
      return;
    }
    const frame = this.fitted();
    // The same frame as the one on screen (a frozen label on an ASCII console) is not written again: no flicker.
    if (this.drawn && frame === this.lastFrame) return;
    this.lastFrame = frame;
    this.stream.write(synchronized(`\r\x1b[K${frame}`, this.env));
    this.drawn = true;
  }

  /**
   * The line cut to the console. The bar goes first (the percent stays as text), then the LABEL is shortened with an
   * ellipsis while the detail stays whole; the detail is only cut at ` · ` boundaries, never inside a size or a speed.
   */
  fitted() {
    const room = this.width();
    const spin = cyan(this.frames[this.tick % this.frames.length]);
    const note = this.detail || clock(this.now() - this.started);
    const full = this.frame();
    if (displayWidth(full) <= room) return full;
    const percent =
      this.progress === null ? "" : ` ${String(Math.round(this.progress * 100)).padStart(3)}%`;
    const tail = (text) => purple(` · ${text}`);
    const labelRoom = (text) => room - 2 - displayWidth(percent) - displayWidth(` · ${text}`);
    const shown = (label, text) =>
      `${spin} ${shimmer(label, this.tick)}${percent}${text ? tail(text) : ""}`;
    // Keep the whole detail when a readable label (about 12 columns) still fits beside it.
    if (labelRoom(note) >= Math.min(12, displayWidth(this.label)))
      return shown(fitWords(this.label, labelRoom(note)), note);
    // Otherwise drop trailing parts of the detail at ` · ` until the label can keep 12 columns.
    const parts = note.split(" · ");
    while (parts.length > 1) {
      parts.pop();
      const text = parts.join(" · ");
      if (labelRoom(text) >= 12) return shown(fitWords(this.label, labelRoom(text)), text);
    }
    // Last resort: the spinner and as much of the label as fits.
    return `${spin} ${shimmer(fit(this.label, Math.max(1, room - 2)), this.tick)}`;
  }

  /**
   * Print text above the line: erase, print with a newline, draw again. On the live stream that is ONE write (wrapped
   * in synchronized output where the terminal honours it), so the row is never seen blank between the three steps.
   */
  write(text, stream = this.stream) {
    // A message for stderr on the same console as the row is built like any other: one buffer, one write.
    const sameConsole = stream === this.stream || Boolean(stream.isTTY && this.stream.isTTY);
    if (
      this.piped ||
      !sameConsole ||
      !this.drawn ||
      !this.active ||
      this.paused ||
      this.boardActive()
    ) {
      this.erase();
      stream.write(`${text}\n`);
      if (this.active) this.draw();
      return;
    }
    this.tick += 1;
    this.stream.write(synchronized(`\r\x1b[K${text}\n${this.fitted()}`, this.env));
  }

  /** Output that moves the cursor on its own (a child's own bar): the line steps aside until `resume`. */
  raw(chunk) {
    // The row's erase and the child's chunk go out together, so the row is never seen blank before the chunk lands.
    if (this.piped) return void this.stream.write(chunk);
    const erase = this.drawn ? "\r\x1b[K" : "";
    this.drawn = false;
    this.paused = true;
    this.stream.write(synchronized(`${erase}${recolorBars(chunk)}`, this.env));
  }

  /** A download board takes the bottom rows: the line is erased and stays away until `resume`. */
  yield() {
    if (this.piped) return;
    if (this.drawn) this.stream.write("\r\x1b[K");
    this.drawn = false;
    this.paused = true;
  }

  /** The child's bar is over. `closeRow` ends a row left open by a bar so the line starts on a fresh one. */
  resume(closeRow) {
    if (closeRow) this.stream.write("\n");
    this.paused = false;
    if (this.active) this.draw();
  }

  stop(finalLine) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.erase();
    showCursor(this.stream, this.wipe);
    if (finalLine) this.stream.write(`${finalLine}\n`);
  }
}

/** How long a child's open `\r` row may stay silent before the live line comes back under it (see `settle`). */
const OPEN_ROW_QUIET_MS = 12_000;

/* -------------------------------------------------------------------------------------- sizes and summary */

/** A size beside a step, as the whole console prints it (decimal, one decimal: `311.0 MB`); nothing moved is empty. */
const sizeText = (bytes) => (Number(bytes) > 0 ? formatBytes(bytes) : "");

/**
 * Bytes per second over the newest samples (`{ at, bytes }`, oldest first) that fall inside `windowMs`. A rolling
 * window follows the real speed instead of the average since the start, and a stalled download reads 0. Pure.
 */
function rollingSpeed(samples, now, windowMs = 5000) {
  const recent = (samples || []).filter((sample) => now - sample.at <= windowMs);
  if (recent.length < 2) return 0;
  const first = recent[0];
  const last = recent[recent.length - 1];
  const seconds = (last.at - first.at) / 1000;
  const gained = last.bytes - first.bytes;
  return seconds > 0 && gained > 0 ? gained / seconds : 0;
}

/**
 * The text beside a download bar: `37.0 MB / 95.0 MB · 4.1 MB/s · 14s left · downloading` (the speed once it is known, the
 * time left from it, a status word when the caller has one). `etaSeconds` from the tool wins over the computed time. Pure.
 */
function downloadDetail(
  { bytesDone, bytesTotal },
  speed = 0,
  { etaSeconds = 0, status = "" } = {},
) {
  const done = sizeText(bytesDone) || "0 B";
  const total = sizeText(bytesTotal);
  if (!total) return "";
  const left = Number(bytesTotal) - Number(bytesDone);
  const eta =
    Number(etaSeconds) > 0 ? Number(etaSeconds) : speed > 0 && left > 0 ? left / speed : 0;
  const rate = speed > 0 ? ` · ${formatBytes(speed)}/s` : "";
  const time = eta > 0 ? ` · ${eta < 1 ? "<1s" : clock(eta * 1000)} left` : "";
  const word = status ? ` · ${status}` : "";
  return `${done} / ${total}${rate}${time}${word}`;
}

/* ------------------------------------------------------------------------ what a child tool says it is doing */

const UNIT_BYTES = {
  b: 1,
  byte: 1,
  bytes: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
};

/** `1.2` and `GiB` as bytes; null for a unit that is not a size. */
function toBytes(amount, unit) {
  const scale = UNIT_BYTES[String(unit || "").toLowerCase()];
  const value = Number(amount);
  return scale && Number.isFinite(value) ? value * scale : null;
}

/** `1m5s`, `1h02m03s`, `0:01:05`, `12s` as seconds; null when it is not a time. */
function parseEta(text) {
  const value = String(text || "").trim();
  let match = /^(\d+):(\d{2}):(\d{2})$/.exec(value);
  if (match) return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(value);
  if (match && value) {
    return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
  }
  return null;
}

/** The short name of a wheel or package in a status line: `torch-2.5.0-cp312-win_amd64.whl` is `torch 2.5.0`. */
function packageName(file) {
  const base = String(file || "").replace(/\.(whl|tar\.gz|zip)$/i, "");
  const parts = base.split("-");
  return /^\d/.test(parts[1] || "") ? `${parts[0]} ${parts[1]}` : parts[0] || base;
}

/**
 * What one line of a child tool says about its progress, or null: ollama pull (`pulling 6a0746: 45% ... 1.2 GB/2.0 GB
 * 12 MB/s 1m5s`), git (`Receiving objects: 45% (450/1000), 1.20 MiB | 2.00 MiB/s`), pip and uv (`Downloading torch-2.5.0.whl
 * (2.5 GB)`, `Collecting x`, `Installing collected packages`), npm (`npm http fetch`). Fields only when the tool printed
 * them: { phase, file, bytesDone, bytesTotal, percent (0..100), speed (bytes/s), etaSeconds }. A total the tool does not
 * state is never made up. Pure.
 */
function parseToolProgress(raw) {
  const line = String(raw || "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/[\u2500-\u259f]+/g, " ")
    .trim();
  if (!line) return null;
  let m =
    /^pulling (\S+?):?\s+(\d+)%\s*(?:\s*([\d.]+)\s*([KMGT]?B)\s*\/\s*([\d.]+)\s*([KMGT]?B))?(?:\s+([\d.]+)\s*([KMGT]?B)\/s)?(?:\s+(\S+))?\s*$/i.exec(
      line,
    );
  if (m) {
    const out = { phase: "pulling", file: m[1], percent: Number(m[2]) };
    if (m[3]) {
      out.bytesDone = toBytes(m[3], m[4]);
      out.bytesTotal = toBytes(m[5], m[6]);
    }
    if (m[7]) out.speed = toBytes(m[7], m[8]);
    const eta = m[9] ? parseEta(m[9]) : null;
    if (eta !== null) out.etaSeconds = eta;
    return out;
  }
  m =
    /^(pulling manifest|verifying sha256 digest|writing manifest|removing any unused layers|success)\b/i.exec(
      line,
    );
  if (m) return { phase: m[1].toLowerCase() };
  m =
    /^(Enumerating objects|Counting objects|Compressing objects|Receiving objects|Resolving deltas|Unpacking objects|Updating files|Checking out files):\s+(\d+)%(?:\s*\((\d+)\/(\d+)\))?(?:,\s*([\d.]+)\s*([KMG]iB|bytes?)(?:\s*\|\s*([\d.]+)\s*([KMG]iB|bytes?)\/s)?)?/.exec(
      line,
    );
  if (m) {
    const out = { phase: m[1].toLowerCase(), percent: Number(m[2]) };
    if (m[5]) out.bytesDone = toBytes(m[5], m[6]);
    if (m[7]) out.speed = toBytes(m[7], m[8]);
    return out;
  }
  m = /^Downloading\s+(\S+)\s+\(\s*([\d.]+)\s*([A-Za-z]+)\s*\)/.exec(line);
  if (m) {
    const total = toBytes(m[2], m[3]);
    return {
      phase: "downloading",
      file: packageName(m[1]),
      ...(total ? { fileBytes: total } : {}),
    };
  }
  m = /^(?:Collecting|Resolving|Obtaining)\s+(\S+)/.exec(line);
  if (m) return { phase: "resolving", file: m[1] };
  m = /^Using cached\s+(\S+)/.exec(line);
  if (m) return { phase: "from cache", file: packageName(m[1]) };
  if (/^Installing collected packages/i.test(line)) return { phase: "installing packages" };
  if (/^(Building wheel|Preparing metadata|Building editable)/i.test(line))
    return { phase: "building" };
  if (/^(Resolved|Prepared|Installed) \d+ packages?/i.test(line))
    return { phase: line.split(" ")[0].toLowerCase() };
  if (/^(Uninstalled|Audited|Built) /i.test(line)) return { phase: "installing packages" };
  if (/^npm (?:http|info|verb|timing) (?:fetch|cache|reify|idealTree)/i.test(line))
    return { phase: "fetching packages" };
  return null;
}

// A tick and a cross from the Math and Latin-1 blocks (code page 437 has the tick): the dingbat check mark (U+2714) is
// drawn by Windows Terminal from the emoji font, in the emoji font's own purple, whatever colour is asked for.
const TICK = "√";
const CROSS = "×";

/**
 * The closing line of a step: a mark, its name, the state word (DONE, UPDATED or KEPT), how long it took and what it
 * moved, with the average speed (`speed`, bytes per second) and `sha256 ok` when the step checked its files:
 * `√ pip  DONE in 44s · 311.0 MB · 7.1 MB/s`. `plain` gives the same words without colour, for a log.
 */
function summaryLine({
  label,
  ok,
  ms,
  bytes,
  code,
  speed = 0,
  sha = false,
  plain = false,
  state = "done",
  width = 0,
  sizeWord = "",
}) {
  const took = clock(ms);
  const size = `${sizeWord}${sizeText(bytes)}`;
  const rate = Number(speed) > 0 ? ` · ${formatBytes(speed)}/s` : "";
  const word = state === "kept" ? "KEPT" : state === "updated" ? "UPDATED" : "DONE";
  const detail = `  ${word} in ${took}${size ? ` · ${size}` : ""}${size ? rate : ""}${sha ? " · sha256 ok" : ""}`;
  const failed = `  FAILED (exit ${code ?? "none"}) after ${took}`;
  const tail = ok ? detail : failed;
  const mark = ok ? TICK : CROSS;
  const paintMark = ok ? green : red;
  const paintTail = ok ? purple : red;
  const room = Math.max(20, Number(width) || lineWidth());
  if (displayWidth(`${mark} ${label}${tail}`) <= room) {
    if (plain) return `${mark} ${label}${tail}`;
    return `${paintMark(mark)} ${bold(label)}${paintTail(tail)}`;
  }
  // Too wide for the console: the name (wrapped) on its own, then the state text two columns in.
  const head = wrap(`${mark} ${label}`, room);
  const rest = wrap(tail.trim(), room - 2).map((line) => `  ${line}`);
  return [
    ...head.map((line, at) =>
      plain
        ? line
        : at === 0
          ? `${paintMark(mark)} ${bold(line.slice(mark.length + 1))}`
          : bold(line),
    ),
    ...rest.map((line) => (plain ? line : paintTail(line))),
  ].join("\n");
}

/* ------------------------------------------------------------------------------------------- never stuck */

const MINUTE = 60_000;
/** The growth of a step is a download speed only when it was measured over at least this long. */
const MIN_SPEED_SPAN_MS = 2000;
/** ...and only when that growth spans most of the step: resolving, unpacking and compiling around a short burst of disk writes is not download time. */
const MIN_SPEED_SHARE = 0.6;
/** No line this PC has reaches this rate over the network; a reading above it is a disk burst, not a speed. */
const MAX_PLAUSIBLE_BPS = 120e6;
/** Steps that unpack or install what they fetched: the folder growth is the installed size, never a download rate. */
const INSTALL_KINDS = new Set(["pip", "npm-ci", "winget", "vendor-installer", "ollama-install"]);
/**
 * The closing speed of a step from the growth of its watched folders, in bytes per second; 0 when it cannot be told. Only a
 * transfer step has one, only when the growth spans most of the step's time, and never above what a line can carry.
 */
function growthSpeed({ ms, bytes, first, last, kind }) {
  if (INSTALL_KINDS.has(kind) || !first || !last) return 0;
  const span = last - first.at;
  if (span < MIN_SPEED_SPAN_MS || span < ms * MIN_SPEED_SHARE) return 0;
  const speed = (bytes - first.bytes) / (span / 1000);
  return speed > 0 && speed <= MAX_PLAUSIBLE_BPS ? speed : 0;
}
/**
 * The limits of a step, in one table. `idleMs`: no output, no growth in the watched folders and no CPU for this long
 * ends the step (the caller then tries the next source). `hardMs`: the longest the step may run at all. A model
 * download has neither: its stall rule belongs to the downloader (electron/model-download.cjs). These are starting
 * values from the setup plan, not measured on the owner's PC.
 */
const STEP_LIMITS = Object.freeze({
  default: { idleMs: 90_000, hardMs: null },
  "npm-ci": { idleMs: 90_000, hardMs: 20 * MINUTE },
  electron: { idleMs: 90_000, hardMs: 10 * MINUTE },
  winget: { idleMs: 90_000, hardMs: 15 * MINUTE },
  pip: { idleMs: 90_000, hardMs: 30 * MINUTE },
  "vendor-installer": { idleMs: 90_000, hardMs: 15 * MINUTE },
  "ollama-install": { idleMs: 90_000, hardMs: 10 * MINUTE },
  // The agent toolkit step: many separate downloads and installs, each with its own limits, so no idle stop of the whole step.
  toolkit: { idleMs: null, hardMs: 45 * MINUTE },
  "model-download": { idleMs: null, hardMs: null },
});

/** The limits of one kind of step; an unknown kind gets the default (idle 90 s, no hard limit). */
function limitsFor(kind) {
  return STEP_LIMITS[String(kind || "default")] || STEP_LIMITS.default;
}

/** The clock behind `idleMs` and `hardMs`. `touch` says the step is alive; `check` says whether a limit was reached. */
class Watchdog {
  constructor({ idleMs = null, hardMs = null, now = mono } = {}) {
    this.idleMs = idleMs > 0 ? idleMs : null;
    this.hardMs = hardMs > 0 ? hardMs : null;
    this.now = now;
    this.began = now();
    this.last = this.began;
  }

  touch() {
    this.last = this.now();
  }

  /** `null` while the step may go on, else `{ kind: "idle" | "hard", ms }`. */
  check() {
    const at = this.now();
    if (this.hardMs !== null && at - this.began >= this.hardMs)
      return { kind: "hard", ms: at - this.began };
    if (this.idleMs !== null && at - this.last >= this.idleMs)
      return { kind: "idle", ms: at - this.last };
    return null;
  }
}

/** What the console says when a limit is reached. The caller decides what "next" is (the next mirror or transport). */
function tripMessage(trip, { idleMs, hardMs }) {
  if (trip.kind === "hard") {
    const span =
      hardMs >= MINUTE
        ? `${Math.round(hardMs / MINUTE)} min`
        : `${Math.max(1, Math.round(hardMs / 1000))} s`;
    return `time limit of ${span} reached, trying next source`;
  }
  return `no progress for ${Math.max(1, Math.round(idleMs / 1000))} s, trying next source`;
}

/**
 * Stop a command and everything it started. On Windows `taskkill /pid N /T /F` takes the whole tree and only works
 * while the parent still lives, so it runs first, then `child.kill()` as the fallback. Elsewhere the direct children
 * go first (`pkill -P`), then the command. `run` is injectable so a test needs no real process.
 */
function killTree(child, { platform = process.platform, run = spawnSync } = {}) {
  if (!child) return false;
  const pid = child.pid;
  const parentLives = child.exitCode == null && child.signalCode == null;
  if (pid && parentLives) {
    try {
      if (platform === "win32") {
        run("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      } else {
        run("pkill", ["-KILL", "-P", String(pid)], { stdio: "ignore" });
      }
    } catch {
      /* the fallback below still stops the command itself */
    }
  }
  try {
    child.kill(platform === "win32" ? undefined : "SIGKILL");
  } catch {
    /* already gone */
  }
  return true;
}

/** The process table rows `{ pid, ppid, cpu100ns }` of the CSV that `TREE_CPU_SCRIPT` prints; anything unreadable gives []. */
function parseProcessCsv(text) {
  const rows = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const cells = line.split(",").map((cell) => cell.replace(/^"|"$/g, ""));
    if (cells.length < 4 || !/^\d+$/.test(cells[0])) continue;
    rows.push({
      pid: Number(cells[0]),
      ppid: Number(cells[1]) || 0,
      cpu100ns: (Number(cells[2]) || 0) + (Number(cells[3]) || 0),
    });
  }
  return rows;
}

/** CPU time in ms of `rootPid` and everything it started (100 ns units in the table), or null when the pid is not listed. */
function treeCpuMs(rows, rootPid) {
  const byParent = new Map();
  let root = null;
  for (const row of rows) {
    if (row.pid === rootPid) root = row;
    if (!byParent.has(row.ppid)) byParent.set(row.ppid, []);
    byParent.get(row.ppid).push(row);
  }
  if (!root) return null;
  let total = 0;
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const row = stack.pop();
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    total += row.cpu100ns;
    for (const child of byParent.get(row.pid) || []) stack.push(child);
  }
  return total / 10_000;
}

// A fixed command with no input from outside: the table of running processes as CSV (Windows PowerShell 5.1 and later).
const TREE_CPU_SCRIPT =
  "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,KernelModeTime,UserModeTime | ConvertTo-Csv -NoTypeInformation";

function runTreeCpuScript(done) {
  try {
    require("node:child_process").execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", TREE_CPU_SCRIPT],
      { windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => done(error ? null : String(stdout)),
    );
  } catch {
    done(null);
  }
}

/**
 * Windows has no /proc: the CPU of a step is read from the process table every `everyMs` (a reading takes about a
 * second, so it never runs on the guard's own tick). `read(pid)` answers from the last good reading, starts a new one
 * when it is due, and never throws; a failed reading keeps the old number, so the step is judged on output and growth.
 */
function createTreeCpuSampler({ run = runTreeCpuScript, now = mono, everyMs = 10_000 } = {}) {
  const wanted = new Set();
  const cache = new Map();
  let lastAt = null;
  let inFlight = false;
  return {
    read(pid) {
      wanted.add(pid);
      const value = cache.has(pid) ? cache.get(pid) : null;
      const at = now();
      if (!inFlight && (lastAt === null || at - lastAt >= everyMs)) {
        inFlight = true;
        lastAt = at;
        try {
          run((text) => {
            inFlight = false;
            const rows = parseProcessCsv(text);
            if (!rows.length) return;
            for (const id of wanted) {
              const cpu = treeCpuMs(rows, id);
              if (cpu !== null) cache.set(id, cpu);
            }
          });
        } catch {
          inFlight = false;
        }
      }
      return value;
    },
  };
}

let sharedSampler = null;

/** Cumulative CPU time of a process (and its tree on Windows) in ms, or null when this machine cannot say. */
function defaultCpuMs(pid, { platform = process.platform, sampler } = {}) {
  if (!pid) return null;
  if (platform === "win32") {
    sharedSampler = sampler || sharedSampler || createTreeCpuSampler();
    return sharedSampler.read(pid);
  }
  if (platform !== "linux") return null;
  try {
    const stat = require("node:fs").readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return (Number(fields[11]) + Number(fields[12])) * 10;
  } catch {
    return null;
  }
}

const BLIND_IDLE_MS = 10 * MINUTE;

/**
 * The idle limit while no CPU reading exists. A limit that comes from a step kind (pip, npm ci, winget: they can run
 * silent for minutes while they resolve or unpack) is lifted to 10 minutes; a limit a caller asked for in numbers is kept.
 */
function idleWithoutCpu(idleMs, { fromKind = false } = {}) {
  if (idleMs === null || idleMs === undefined) return null;
  return fromKind ? Math.max(idleMs, BLIND_IDLE_MS) : idleMs;
}

const PROMPT_PATTERNS = [
  /\[\s*[yY](?:es)?\s*\/\s*[nN](?:o)?\s*\]/,
  /\(\s*[yY](?:es)?\s*\/\s*[nN](?:o)?\s*\)/,
  /press any key/i,
  /do you accept/i,
  /\bpassword\b[^\n]*[:?]\s*$/i,
];

/** True when the text ends in a question that waits for a person: `[Y/n]`, a password, `press any key`, `Do you accept`. */
function detectPrompt(text) {
  const tail = String(text).split(/\r|\n/).filter(Boolean).pop() || "";
  return PROMPT_PATTERNS.some((pattern) => pattern.test(tail));
}

/** Commands started by runLive that are still running: Ctrl+C stops these. */
const LIVE_CHILDREN = new Set();
/** Commands (`--protect`: winget installs and upgrades) that Ctrl+C must not cut off halfway: an interrupted Node.js
 * upgrade removes the old Node.js and never installs the new one, and then `npm` is gone from the PC. */
const PROTECTED_CHILDREN = new Set();
const SHOW_CURSOR = `${ESC}?25h`;
/** What a Ctrl+C keeps, said after the line that says where to continue. The cmd layer's own `Terminate batch job (Y/N)?` comes first or after; Y is the answer. */
const STOP_KEPT_SETUP =
  "Kept on this PC: finished steps and downloads. A partial download of an Ollama model, a wheel or a file continues from where it stopped. If Windows asks Terminate batch job (Y/N)?, answer Y.";
const STOP_KEPT_OTHER =
  "Kept on this PC: finished steps and downloads. A partial download continues from where it stopped when you run the same command again. If Windows asks Terminate batch job (Y/N)?, answer Y.";

/**
 * Ctrl+C (and a closed console) end a step cleanly: the children are killed with their trees, the cursor is shown again,
 * the console leaves raw mode, one line says how to continue, and the process exits 130. Setup stamps each finished stage,
 * so `npm run setup` continues where it stopped. Returns the function that removes the handlers.
 */
function installTrapHandlers(
  stepName,
  {
    proc = process,
    stream = process.stdout,
    exit = (code) => process.exit(code),
    kill = killTree,
  } = {},
) {
  const step = /\d+/.exec(String(stepName ?? ""))?.[0] ?? String(stepName ?? "");
  let fired = false;
  let waiting = null;
  const handler = () => {
    if (fired) return;
    // A protected installer is allowed to finish first; a second Ctrl+C stops it anyway.
    if (PROTECTED_CHILDREN.size > 0 && !waiting) {
      const note =
        "Ctrl+C: an installer is running and is let finish first (stopping it halfway can remove Node.js); press Ctrl+C again to stop it anyway";
      stream.write(
        `${SHOW_CURSOR}\r${stream.isTTY ? "\x1b[K" : ""}\n${stream.isTTY ? yellow(note) : note}\n`,
      );
      waiting = setInterval(() => {
        if (PROTECTED_CHILDREN.size === 0) handler();
      }, 250);
      return;
    }
    if (waiting) clearInterval(waiting);
    fired = true;
    for (const child of [...LIVE_CHILDREN]) kill(child);
    LIVE_CHILDREN.clear();
    try {
      if (proc.stdin && proc.stdin.isTTY && typeof proc.stdin.setRawMode === "function") {
        proc.stdin.setRawMode(false);
      }
    } catch {
      /* the console is closing anyway */
    }
    // Doctor and the build have no step number: the line then only says that nothing is left running.
    const text = step
      ? `Ctrl+C: stopped safely, run npm run setup again, it continues at step ${step} (npm not found? powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\setup-windows.ps1)`
      : "Ctrl+C: stopped safely, nothing is left running";
    const kept = step ? STOP_KEPT_SETUP : STOP_KEPT_OTHER;
    // The spinner row is erased and the cursor shown first: a frozen frame must not stay above the line.
    restoreConsole();
    const show = (line) => (stream.isTTY ? yellow(line) : line);
    stream.write(`${SHOW_CURSOR}\r${stream.isTTY ? "\x1b[K" : ""}\n${show(text)}\n${show(kept)}\n`);
    // Setup's own Ctrl+C line stays quiet when this one was printed: it reads this file.
    try {
      const mark = proc.env && proc.env.FRIDAY_STOP_NOTE_FILE;
      if (mark) require("node:fs").writeFileSync(mark, "said\n");
    } catch {
      /* the mark only keeps the line from printing twice */
    }
    exit(130);
  };
  const signals = [
    "SIGINT",
    "SIGTERM",
    ...(process.platform === "win32" || proc.platform === "win32" ? ["SIGBREAK"] : []),
  ];
  for (const signal of signals) proc.on(signal, handler);
  return () => {
    for (const signal of signals) proc.removeListener(signal, handler);
  };
}

/** The log-mode stand-in for the live line: the same calls, nothing drawn, every message one plain line. */
class LogLine {
  constructor(stream) {
    this.stream = stream;
    this.paused = false;
    this.timer = {};
  }

  get active() {
    return true;
  }

  start() {}
  setDetail() {}
  setProgress() {}
  setIndeterminate() {}
  yield() {}
  resume() {}

  write(text, stream = this.stream) {
    stream.write(`${text}\n`);
  }

  raw(chunk) {
    this.stream.write(chunk);
  }

  stop(finalLine) {
    if (finalLine) this.stream.write(`${finalLine}\n`);
  }
}

/* ------------------------------------------------------------------------------------------------ the host */

/**
 * Run `cmd args` with its output coloured above the live line. Resolves to { status, ms, error, tripped }. The command's
 * stdin is closed (a prompt could never be answered: it is reported as `waiting for input` instead); `stdin: "inherit"`
 * gives it the console back. The step ends by itself when it makes no progress (`idleMs`: no output, no growth in the
 * watched folders, no CPU) or runs too long (`hardMs`); the whole process tree is then killed and `tripped` says which
 * limit was reached (`limit` picks both from STEP_LIMITS). `mode: "log"` draws nothing: plain lines, and every 15 s
 * one line with the last sign of life (`disk +12 MB`, `child output`, `waiting for antivirus?`).
 */
function runLive({
  label,
  watch = [],
  combine = "sum",
  cmd,
  args = [],
  cwd,
  env = process.env,
  stream = process.stdout,
  tidy = false,
  okCodes = [],
  verbose = String(env.FRIDAY_VERBOSE || "") === "1",
  mode = "live",
  limit,
  idleMs,
  hardMs,
  stdin = "ignore",
  protect = false,
  indeterminate,
  expectBytes = 0,
  cpu = defaultCpuMs,
  kill = killTree,
  now = mono,
  checkEveryMs = 1000,
  graceMs = 3000,
  openRowQuietMs = OPEN_ROW_QUIET_MS,
  exitGraceMs = 2000,
}) {
  return new Promise((resolve) => {
    const win = require("./win-spawn.cjs");
    const activity = require("./electron-module.cjs").load("activity.cjs");
    const {
      decodeProgress,
      mayBeRecord,
      RECORD_HEAD,
      DownloadBoard,
    } = require("./download-board.cjs");
    const logMode = mode === "log";
    // A step is limited only when its caller asks (a `limit` kind, or `idleMs` / `hardMs`): without a CPU reading (only
    // Linux has one here) a silent but busy step could not be told from a hung one, so no step is stopped by surprise.
    const idle =
      idleMs !== undefined ? idleMs : limit !== undefined ? limitsFor(limit).idleMs : null;
    // A limit that came from a step kind is lifted while no CPU reading exists (see idleWithoutCpu).
    const idleFromKind = idleMs === undefined && limit !== undefined;
    const hard =
      hardMs !== undefined ? hardMs : limit !== undefined ? limitsFor(limit).hardMs : null;
    const boardId = activity.ensureBoardId(process.env);
    const live = logMode
      ? new LogLine(stream)
      : new LiveLine({ stream, env, now, boardActive: () => activity.boardIsActive(1500) });
    const tint = logMode ? (line) => line : colorize;
    const started = now();
    // File times are wall-clock times: the monotonic clock only measures how long the step ran.
    const sinceWall = now === mono ? Date.now() - 1000 : started - 1000;
    const dog = new Watchdog({ idleMs: idle, hardMs: hard, now });
    const childEnv = {
      ...env,
      FRIDAY_LIVE_TTY: logMode ? "" : "1",
      // One name for this console's "a board is drawing" flag, shared with every child it starts.
      FRIDAY_BOARD_ID: env.FRIDAY_BOARD_ID || boardId,
      FRIDAY_COLUMNS: String(stream.columns || ""),
    };
    const child = win.spawnChild(cmd, args, {
      cwd,
      env: childEnv,
      stdio: [stdin === "inherit" ? "inherit" : "ignore", "pipe", "pipe"],
    });
    LIVE_CHILDREN.add(child);
    if (protect) PROTECTED_CHILDREN.add(child);

    // Sizes come from a worker so a big folder never stalls the spinner.
    let bytes = 0;
    let worker = null;
    if (watch.length) {
      try {
        worker = new Worker(__filename, { workerData: { watch, combine, since: sinceWall } });
        worker.on("message", (value) => {
          bytes = Math.max(bytes, Number(value) || 0);
        });
        worker.on("error", () => {});
        worker.unref();
      } catch {
        worker = null;
      }
    }
    let downloadNote = "";
    // What the child says it is doing (parseToolProgress) and the last reading of the watched folders.
    let tool = {};
    let lastText = "";
    const speeds = [];
    const growth = { first: null, last: null };
    let lastOutputAt = null;
    let lastCpuGrowthAt = null;
    const samples = [];
    // The text beside the spinner: the tool's own phase, size and speed when it prints them, otherwise the measured growth
    // of the watched folders (against `expectBytes` when the caller knows the total). A total is never made up.
    const composeDetail = () => {
      const phaseWord = tool.phase
        ? `${tool.phase}${tool.file ? ` ${tool.file}` : ""}${tool.fileBytes ? ` (${sizeText(tool.fileBytes)})` : ""}`
        : "";
      if (tool.bytesTotal > 0 && tool.bytesDone >= 0) {
        const speed = tool.speed > 0 ? tool.speed : rollingSpeed(speeds, now());
        return downloadDetail(tool, speed, { etaSeconds: tool.etaSeconds, status: tool.phase });
      }
      const why = /(waiting for antivirus\?|no disk growth for \d+ s)$/.exec(lastText);
      const text = lastText.replace(/^still working · /, "");
      if (expectBytes > 0 && bytes > 0) {
        const speed = rollingSpeed(speeds, now());
        const total = Math.max(expectBytes, bytes);
        return [
          downloadDetail({ bytesDone: bytes, bytesTotal: total }, speed, { status: phaseWord }),
          clock(now() - started),
          why && why[1],
        ]
          .filter(Boolean)
          .join(" · ");
      }
      return [phaseWord, text].filter(Boolean).join(" · ");
    };
    const refreshDetail = () => {
      const text = downloadNote || composeDetail();
      if (text) live.setDetail(text);
    };
    const applyTool = (found) => {
      // A new phase forgets the last file's sizes; a line that only repeats the phase keeps them.
      if (found.phase && found.phase !== tool.phase) tool = {};
      tool = { ...tool, ...found };
      if (found.bytesDone !== undefined && found.bytesTotal > 0) {
        const at = now();
        speeds.push({ at, bytes: found.bytesDone });
        while (speeds.length > 40) speeds.shift();
      }
      if (!logMode) {
        if (found.percent !== undefined)
          live.setProgress(found.percent >= 100 ? null : found.percent / 100);
        else if (expectBytes > 0 && bytes > 0)
          live.setProgress(Math.min(0.99, bytes / expectBytes));
        refreshDetail();
      }
    };
    const ticker = activity.startTicker({
      label,
      watch: watch.length ? watch : [],
      // The live line moves every second with the time; a log gets one line every 15 s with the last sign of life.
      first: logMode ? 15_000 : 1000,
      every: logMode ? 15_000 : 1000,
      boardActive: () => false,
      size: () => bytes,
      cause: logMode ? true : "stall",
      lastOutputAt: () => lastOutputAt,
      // A step that burns CPU is working, whatever the folders say: the hint then does not blame the antivirus.
      cpuBusy: () => lastCpuGrowthAt !== null && now() - lastCpuGrowthAt <= 30_000,
      now,
      // While a download reports its size, that (and the speed) stays beside the bar instead of the time.
      write: (line, text) => {
        lastText = String(text);
        const at = now();
        if (bytes > 0 || speeds.length) {
          if (!tool.bytesTotal) speeds.push({ at, bytes });
          while (speeds.length > 40) speeds.shift();
        }
        if (logMode) {
          // The heartbeat line says what the live line says: phase, size, speed and the time left where they are known.
          const detail = composeDetail();
          stream.write(
            tool.phase || expectBytes > 0 || tool.bytesTotal
              ? `${PREFIX} ${String(label).padEnd(14)} still working · ${detail}\n`
              : `${line}\n`,
          );
        } else {
          if (!downloadNote && expectBytes > 0 && bytes > 0)
            live.setProgress(Math.min(0.99, bytes / expectBytes));
          refreshDetail();
        }
      },
    });
    // A step that cannot say how far it is (npm ci, pip, Electron) shows a bar that bounces and the growth beside it.
    if (!logMode && (indeterminate ?? (watch.length > 0 && !tidy))) live.setIndeterminate(true);
    live.start(label);

    let partial = { out: "", err: "" };
    const flushTimers = { out: null, err: null };
    let openRow = false;
    let quiet = null;
    let promptShown = false;
    // A row the command left open (a `\r` frame with no newline) stays the command's own until it prints a newline or ends:
    // a slow download needs longer than any quiet time between two frames, and closing the row on a timer turned every
    // percent into a permanent line. Only a finished line that moved the cursor (its own board) hands the row back after a pause.
    // A row left open is handed back only after a long silence (`openRowQuietMs`, 12 s, longer than the gap between two frames of a slow
    // download): the live line, its time and its size come back, and the row ends where it stood. Without that a step that shows
    // a bar and then verifies, installs or compiles silently for minutes would look frozen.
    const settle = () => {
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(
        () => {
          if (!live.paused || (pboard && pboard.tty && !pboard.stopped)) return;
          if (openRow) {
            live.resume(true);
            openRow = false;
          } else live.resume(false);
        },
        openRow ? openRowQuietMs : 1200,
      );
    };
    // The download board of the FRIDAYPROG records (scripts/download-board.cjs): the host owns the console, so the host draws
    // ONE in-place row for one file, or the board for several. Nothing else is printed over it: other lines go above it.
    // A FRIDAYPLAN record opens the board of one phase with every planned row, so the phase stays one board until its last
    // row settles: a row that finishes at once (KEPT) or a text line in between never splits it.
    let pboard = null;
    const closeBoard = () => {
      if (!pboard) return;
      const old = pboard;
      pboard = null;
      try {
        // A planned row no record ever came for draws no `waiting` line on the closing frame.
        old.settleWaiting();
        old.stop();
      } finally {
        live.resume(false);
      }
    };
    const newBoard = () => {
      const drawsInPlace = !logMode && !live.piped;
      pboard = new DownloadBoard({
        stream,
        env,
        now,
        overall: "auto",
        tty: drawsInPlace ? undefined : false,
        log: (line) => live.write(tint(line), stream),
      });
      // A board that cannot draw in place (an old console) prints lines through the live line instead.
      if (pboard.tty) live.yield();
      return pboard;
    };
    const boardOf = (id) => {
      if (pboard && pboard.tty && pboard.allSettled() && !pboard.rows.has(id)) closeBoard();
      if (pboard && !pboard.stopped) return pboard;
      return newBoard();
    };
    // A new phase: the board of the last one is closed (the phases run one after another) and the new one holds its plan.
    // A log gets no extra `download plan` line: the child has said its plan in its own words.
    const onPlan = (rows) => {
      closeBoard();
      if (!rows.length) return;
      newBoard().start(rows, { announce: false });
    };
    const onRecord = (record) => {
      try {
        if (record.type === "plan") return void onPlan(record.rows);
        const board = boardOf(record.id);
        board.ensure(record.id, record.type === "progress" ? record.event.bytesTotal : 0);
        if (record.type === "progress") board.update(record.id, record.event);
        else board.finish(record.id, { ...record.fields, ok: record.fields.ok !== false });
        // The first frame of a row is drawn at once, not at the next tick of the board's timer.
        if (board.tty) board.draw();
      } catch {
        /* a record that cannot be drawn is never allowed to stop the step */
      }
    };
    // One line of the command's text: above the board while one is drawn, else above the live line.
    const emit = (text, kind) => {
      if (pboard && pboard.tty && !pboard.stopped) {
        if (pboard.allSettled()) closeBoard();
        else return void pboard.say(text);
      }
      live.write(text, kind === "err" ? process.stderr : stream);
    };
    // A question that waits for a person: said once, until the command prints something else.
    const notePrompt = (text) => {
      const asking = detectPrompt(text);
      if (asking && !promptShown) emit(logMode ? "waiting for input" : yellow("waiting for input"));
      promptShown = asking;
    };
    // An installer (winget) redraws one progress frame over and over: read as a pipe that is noise. `tidy` keeps the
    // readable lines, shows the share it reports as a solid bar on the live line, and prints a repeat once.
    // A tidied step is quiet: only the live line and the closing row stay. What the installer said is kept (the last lines)
    // and printed if the step fails, so a reason is never lost; FRIDAY_VERBOSE=1 prints every line as it comes.
    let lastTidy = "";
    const held = [];
    const feedTidy = (kind) => (chunk) => {
      dog.touch();
      lastOutputAt = now();
      const installer = require("./electron-module.cjs").load("installer-output.cjs");
      const text = partial[kind] + String(chunk);
      const cut = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1;
      partial[kind] = text.slice(cut);
      const ready = text.slice(0, cut);
      const progress = installer.progressFromChunk(ready);
      // The bar follows the download and goes away when it is over: the install that follows has no share to show.
      if (progress) {
        live.setProgress(progress.percent >= 100 ? null : progress.percent / 100);
        const at = now();
        samples.push({ at, bytes: progress.bytesDone });
        while (samples.length > 40) samples.shift();
        downloadNote =
          progress.percent >= 100 ? "" : downloadDetail(progress, rollingSpeed(samples, at));
        if (downloadNote) live.setDetail(downloadNote);
      }
      notePrompt(`${ready}${partial[kind]}`);
      for (const line of installer.tidyChunk(ready)) {
        if (line === lastTidy) continue;
        lastTidy = line;
        if (verbose) live.write(tint(line), kind === "err" ? process.stderr : stream);
        else {
          held.push({ line, kind });
          if (held.length > 40) held.shift();
        }
      }
    };
    const feedPlain = (kind) => (chunk) => {
      dog.touch();
      lastOutputAt = now();
      // A bar a tool redraws with \r is read by its last frame; every line is read for the phase and the sizes it states.
      let latest = null;
      for (const piece of String(chunk).split(/[\r\n]+/)) {
        // A FRIDAYPROG record is the child's progress for the board, not the output of a tool: it is read below.
        if (mayBeRecord(piece)) continue;
        const found = parseToolProgress(piece);
        if (found) latest = found;
      }
      if (latest) applyTool(latest);
      const text = partial[kind] + String(chunk);
      const parts = text.split("\n");
      partial[kind] = parts.pop() ?? "";
      for (const rawLine of parts) {
        const line = rawLine.replace(/\r$/, "");
        const record = decodeProgress(line);
        if (record) {
          onRecord(record);
          continue;
        }
        // A damaged record is dropped, never printed as text.
        if (mayBeRecord(line) && RECORD_HEAD.test(line)) continue;
        if (redrawsInPlace(line) && !logMode) {
          // The command draws in place (its own bar): let it, and keep the line out of its way.
          live.raw(`${rawLine}\n`);
          openRow = false;
          settle();
        } else {
          // A row the command left open ends with this newline: close it in place (its last frame stays), then go on.
          if (openRow) {
            live.resume(true);
            openRow = false;
            if (line !== "") emit(tint(line), kind);
          } else {
            if (live.paused && !(pboard && pboard.tty && !pboard.stopped)) live.resume(false);
            emit(tint(line), kind);
          }
        }
      }
      notePrompt(partial[kind] || parts[parts.length - 1] || "");
      if (flushTimers[kind]) {
        clearTimeout(flushTimers[kind]);
        flushTimers[kind] = null;
      }
      if (partial[kind] && !logMode) {
        const passThrough = () => {
          flushTimers[kind] = null;
          if (!partial[kind] || finished) return;
          // The first half of a progress record (the pipe cut it) waits for its other half.
          if (mayBeRecord(partial[kind]) || RECORD_HEAD.test(partial[kind])) return;
          live.raw(partial[kind]);
          partial[kind] = "";
          openRow = true;
          settle();
        };
        // A row the command has not finished is passed through now when it is a bar redrawn with \r (or the tail of one);
        // a plain line cut by the pipe in the middle of a word waits a moment for the rest of it (a prompt that never
        // gets a newline still shows after the pause), so "aiohttp==3.14.5" is never printed as two lines.
        if (/\r/.test(partial[kind])) passThrough();
        else if (!mayBeRecord(partial[kind])) flushTimers[kind] = setTimeout(passThrough, 300);
      }
    };
    const feed = tidy ? feedTidy : feedPlain;
    child.stdout?.on("data", feed("out"));
    child.stderr?.on("data", feed("err"));

    let finished = false;
    let tripped = null;
    let lastBytes = 0;
    let lastCpu = null;
    let stillRunning = false;
    // When the watched bytes first and last grew: the closing speed is measured over that span, so resolving, unpacking
    // and compiling around the download do not count as slow download time.
    const noteGrowth = () => {
      if (bytes <= 0) return;
      const at = now();
      if (!growth.first) growth.first = { at, bytes };
      if (bytes > (growth.lastBytes || 0)) {
        growth.lastBytes = bytes;
        growth.last = at;
      }
    };
    const finish = (code, error) => {
      if (finished) return;
      finished = true;
      clearInterval(guard);
      LIVE_CHILDREN.delete(child);
      PROTECTED_CHILDREN.delete(child);
      if (quiet) clearTimeout(quiet);
      ticker.stop();
      try {
        worker?.terminate();
      } catch {
        /* already gone */
      }
      for (const kind of ["out", "err"]) {
        if (flushTimers[kind]) clearTimeout(flushTimers[kind]);
        flushTimers[kind] = null;
        // The last, unfinished line of a plain step is a line: said with its newline, never lost.
        if (!tidy && partial[kind] && RECORD_HEAD.test(partial[kind])) {
          const record = decodeProgress(partial[kind]);
          if (record) onRecord(record);
          partial[kind] = "";
        } else if (!tidy && partial[kind] && mayBeRecord(partial[kind])) partial[kind] = "";
        if (!tidy && partial[kind] && !logMode) {
          live.raw(partial[kind]);
          openRow = true;
        } else if (!tidy && partial[kind])
          live.write(tint(partial[kind]), kind === "err" ? process.stderr : stream);
        if (!tidy) partial[kind] = "";
      }
      closeBoard();
      if (openRow) live.resume(true);
      if (tidy) {
        for (const kind of ["out", "err"]) {
          if (partial[kind]) feedTidy(kind)(`${partial[kind]}\n`);
          partial[kind] = "";
        }
      }
      const ms = now() - started;
      noteGrowth();
      const status = tripped ? 124 : code === null || code === undefined ? 1 : code;
      // winget answers "already installed" and "nothing newer" with a code that is not 0 but is not a failure either.
      const ok = !tripped && (code === 0 || okCodes.includes(Number(code) | 0)) && !error;
      if (!ok) {
        for (const { line, kind } of held.splice(0))
          live.write(tint(line), kind === "err" ? process.stderr : stream);
      }
      // A step that finished at once and moved nothing needs no summary; one that moved bytes always has its closing row.
      const speed = growthSpeed({
        ms,
        bytes,
        first: growth.first,
        last: growth.last,
        kind: limit,
      });
      live.stop(
        ms > 1500 || !ok || bytes > 0
          ? summaryLine({
              label,
              ok,
              ms,
              bytes,
              code: status,
              speed,
              plain: logMode,
              ...(INSTALL_KINDS.has(limit) && bytes > 0 ? { sizeWord: "installed " } : {}),
            })
          : "",
      );
      resolve({
        status,
        ms,
        error,
        tripped: tripped ? tripped.kind : null,
        ...(stillRunning ? { stillRunning: true } : {}),
      });
    };
    // Every second: did the step show a sign of life (output, a bigger folder, CPU)? If not for `idleMs`, or if it has run
    // for `hardMs`, say so, kill the tree and hand the decision to the caller.
    const guard = setInterval(() => {
      if (finished || tripped) return;
      if (bytes > lastBytes) {
        lastBytes = bytes;
        noteGrowth();
        dog.touch();
      }
      try {
        const spent = cpu(child.pid);
        if (spent != null && (lastCpu === null || spent > lastCpu + 10)) {
          dog.touch();
          lastCpuGrowthAt = now();
        }
        if (spent != null) lastCpu = spent;
      } catch {
        /* no CPU reading: output and growth still count */
      }
      dog.idleMs =
        lastCpu === null && idleFromKind ? idleWithoutCpu(idle, { fromKind: true }) : idle;
      const trip = dog.check();
      if (!trip) return;
      tripped = trip;
      live.write(tint(tripMessage(trip, { idleMs: dog.idleMs, hardMs: hard })), process.stderr);
      kill(child);
      // A command that does not close after the kill is let go after a short grace, and said so: a tree that runs with
      // higher rights (an elevated installer) cannot be ended by this console, and the next source must not start blind.
      setTimeout(() => {
        if (!finished && child.exitCode == null && child.signalCode == null) {
          stillRunning = true;
          live.write(
            tint(
              `${label} could not be stopped (it may run as administrator): close it, then run the step again`,
            ),
            process.stderr,
          );
        }
        finish(124);
      }, graceMs).unref?.();
    }, checkEveryMs);
    guard.unref?.();
    child.on("error", (error) => {
      process.stderr.write(`${PREFIX} ${label}: ${error.message}\n`);
      finish(1, error);
    });
    // 'close' waits for every holder of the pipes. A helper the command started with inherited handles (an installer's
    // updater, a tool's server) can hold them long after the command itself exited: the step would spin on, then trip
    // its idle limit and turn a success into 124. Once the command has exited, its pipes get a short grace to drain;
    // then they are let go and the step ends with the command's own exit code.
    child.on("exit", (code) => {
      if (finished) return;
      const late = setTimeout(() => {
        if (finished) return;
        try {
          child.stdout?.destroy();
          child.stderr?.destroy();
        } catch {
          /* already closed */
        }
        finish(code);
      }, exitGraceMs);
      late.unref?.();
    });
    child.on("close", (code) => finish(code));
  });
}

/* ------------------------------------------------------------------------------------------------- the worker */

/** How often the worker reads the watched folders (the ticker samples every second too). */
const WORKER_EVERY_MS = 1000;

if (!isMainThread && workerData && Array.isArray(workerData.watch)) {
  const activity = require("./electron-module.cjs").load("activity.cjs");
  // The growth of the folders (not their size), read once a second: the same beat as the spinner, so the speed is smooth.
  // The walk runs in this thread, so it may take as long as a big folder needs without stalling the spinner.
  const grown = activity.growthMeter(workerData.watch, {
    combine: workerData.combine,
    since: workerData.since,
  });
  const measure = () => {
    try {
      parentPort.postMessage(grown());
    } catch {
      /* a failed reading means a smaller number, never a failed step */
    }
  };
  measure();
  setInterval(measure, WORKER_EVERY_MS);
}

/** Arms Ctrl+C (and a closed console) for this process; `env.FRIDAY_STEP` names the setup step it continues at. */
function armCtrlC(env = process.env, options = {}) {
  return installTrapHandlers(env.FRIDAY_STEP || "", options);
}

/** `live` draws the spinner line on a real console; `log` prints plain lines (not a console, no colour, or `--log`). */
function hostMode({ tty, colorOk, options = [] }) {
  return tty && colorOk && !options.includes("--log") ? "live" : "log";
}

function main(argv) {
  const split = argv.indexOf("--");
  const options = split === -1 ? argv : argv.slice(0, split);
  const command = split === -1 ? [] : argv.slice(split + 1);
  if (!command.length) {
    console.error(
      'usage: node scripts/live-console.cjs --label "<name>" [--watch <dir>;<dir>] [--tidy] [--ok <code>,<code>] [--limit <kind>] [--idle-ms <n>] [--hard-ms <n>] [--indeterminate] [--expect-bytes <n>] [--protect] [--stdin inherit] [--log] -- <command> [args]',
    );
    process.exit(2);
  }
  const value = (flag) => {
    const at = options.indexOf(flag);
    return at === -1 ? "" : options[at + 1] || "";
  };
  const [cmd, ...args] = command;
  // Ctrl+C stops every command of this host and its whole tree, in setup, Doctor and the build alike; a step number from
  // setup (FRIDAY_STEP) makes it say where `npm run setup` continues.
  armCtrlC();
  const number = (flag) => (value(flag) ? Number(value(flag)) : undefined);
  const guarded = ["--limit", "--idle-ms", "--hard-ms", "--log"].some((flag) =>
    options.includes(flag),
  );
  const live =
    hostMode({
      tty: Boolean(process.stdout.isTTY),
      colorOk: colorWanted(process.stdout),
      options,
    }) === "live";
  // Not a real console (a log file, a pipe, NO_COLOR): run the command as it is, with nothing drawn, unless a limit was
  // asked for: then it runs in log mode (plain lines, a line every 15 s with the last sign of life) so it can still be stopped.
  if (!(process.stdout.isTTY && colorWanted(process.stdout))) {
    if (!guarded) {
      const plain = require("./win-spawn.cjs").spawnChild(cmd, args, {
        cwd: value("--cwd") || undefined,
        stdio: "inherit",
      });
      // Ctrl+C then ends this command's whole tree too, not only this host.
      LIVE_CHILDREN.add(plain);
      plain.on("error", (error) => {
        process.stderr.write(`${PREFIX} ${cmd}: ${error.message}\n`);
        process.exit(1);
      });
      plain.on("close", (code) => process.exit(code === null ? 1 : code));
      return;
    }
  }
  void runLive({
    tidy: options.includes("--tidy"),
    okCodes: value("--ok")
      .split(",")
      .filter(Boolean)
      .map((n) => Number(n) | 0),
    label: value("--label") || path.basename(cmd),
    watch: value("--watch")
      .split(path.delimiter)
      .filter(Boolean)
      .map((dir) => path.resolve(dir)),
    combine: value("--combine") === "max" ? "max" : "sum",
    cmd,
    args,
    cwd: value("--cwd") || undefined,
    mode: live ? "live" : "log",
    ...(value("--limit") ? { limit: value("--limit") } : {}),
    ...(number("--idle-ms") !== undefined ? { idleMs: number("--idle-ms") } : {}),
    ...(number("--hard-ms") !== undefined ? { hardMs: number("--hard-ms") } : {}),
    ...(options.includes("--indeterminate") ? { indeterminate: true } : {}),
    ...(number("--expect-bytes") > 0 ? { expectBytes: number("--expect-bytes") } : {}),
    ...(options.includes("--protect") ? { protect: true } : {}),
    ...(value("--stdin") === "inherit" ? { stdin: "inherit" } : {}),
  }).then(({ status }) => process.exit(Number(status) | 0));
}

if (require.main === module && isMainThread) main(process.argv.slice(2));

module.exports = {
  colorWanted,
  colorize,
  redrawsInPlace,
  installColorConsole,
  recolorStream,
  spinnerFrames,
  shimmer,
  LiveLine,
  LogLine,
  Watchdog,
  STEP_LIMITS,
  growthSpeed,
  INSTALL_KINDS,
  limitsFor,
  tripMessage,
  killTree,
  detectPrompt,
  installTrapHandlers,
  armCtrlC,
  hostMode,
  parseProcessCsv,
  treeCpuMs,
  createTreeCpuSampler,
  defaultCpuMs,
  idleWithoutCpu,
  LIVE_CHILDREN,
  PROTECTED_CHILDREN,
  runLive,
  summaryLine,
  formatBytes,
  rollingSpeed,
  downloadDetail,
  parseToolProgress,
  clock,
};
