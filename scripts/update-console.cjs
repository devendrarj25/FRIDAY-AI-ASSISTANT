/**
 * The look of `npm run update:root` and `npm run update:app` on a real console: the same coloured head, bar, spinner and
 * green "DONE in Ns" row that setup, Doctor and the build show. It only CALLS the shared helpers (scripts/live-console.cjs,
 * scripts/download-board.cjs, scripts/console-bar.cjs, scripts/console-table.cjs); none of them is changed here.
 *
 * `create()` returns null unless this is a real colour console (a TTY, colour wanted, FRIDAY_LIVE_LINE not 0). A caller with
 * no ui keeps today's plain lines: one line per event, the same words, no cursor codes. The app's panel and --json-events
 * never get a ui, so nothing but their own output is written.
 */
"use strict";

const path = require("node:path");
const table = require("./console-table.cjs");
const bar = require("./console-bar.cjs");
const live = require("./live-console.cjs");
const board = require("./download-board.cjs");
const spinnerThread = require("./spinner-thread.cjs");

const STATE_COLOUR = {
  DONE: "1;32",
  UPDATED: "1;32",
  KEPT: "33",
  NOTICE: "33",
  FAILED: "1;31",
  "NEEDS YOU": "1;36",
};
const STATE_WORD = /^(\s*)(NEEDS YOU|DONE|UPDATED|KEPT|NOTICE|FAILED)(?=\s{2,}|$)/;

/** Whether this stream is a real console that shows colour (and the owner has not turned the live line off). */
function liveWanted(stream = process.stdout, env = process.env) {
  if (String(env.FRIDAY_LIVE_LINE ?? "") === "0") return false;
  return Boolean(stream && stream.isTTY) && live.colorWanted(stream, env);
}

/** One table line with its state word painted; the header, the rule and any other line pass through unchanged. */
function paintStateLine(line) {
  const match = STATE_WORD.exec(line);
  if (!match) return line;
  const [whole, lead, word] = match;
  return `${lead}${bar.paint(STATE_COLOUR[word], word)}${line.slice(whole.length)}`;
}

/** The whole table text with every state word painted (live mode only). */
function paintTable(text) {
  return String(text).split("\n").map(paintStateLine).join("\n");
}

/** The head of a step: `[FRIDAY] update 3/8 ▬▬▬▬  title`, the bar the same size rule as the Doctor head. */
function headLine(n, total, title, width = table.lineWidth()) {
  const name = `update ${n}/${total}`;
  const words = `${table.PREFIX} ${name}  `;
  const cells = Math.min(24, width - table.displayWidth(words) - 1);
  const tag = bar.paint("2", table.PREFIX);
  const mark = bar.paint("1;36", name);
  if (cells < 4) return `${tag} ${mark} ${bar.paint("1", title)}`;
  const solid = bar.solidBarOf(Number(n) / Math.max(1, Number(total)), cells, "running");
  return `${tag} ${mark} ${solid} ${bar.paint("1", title)}`;
}

/**
 * The console of one update run. `now` and `stream` are injectable so a test draws into a fake console without timers.
 */
function create({
  stream = process.stdout,
  env = process.env,
  now = Date.now,
  force = false,
  activity,
} = {}) {
  if (!force && !liveWanted(stream, env)) return null;
  let busy = () => false;
  try {
    activity = activity || require("./electron-module.cjs").load("activity.cjs");
    busy = () => activity.boardIsActive(1500);
  } catch {
    /* no board flag: the spinner is simply never held back */
  }
  // The update has synchronous stretches (hashing, reading the archive, copying): on the real console a second thread keeps
  // the spinner turning through them (scripts/spinner-thread.cjs); a test, a pipe and the app's panel use the plain line.
  const Line = spinnerThread.available(stream, env)
    ? spinnerThread.guardedLine(live.LiveLine)
    : live.LiveLine;
  const line = new Line({ stream, env, now, boardActive: busy });
  let open = null;
  let spinning = false;

  const ui = {
    stream,
    line,
    /** Text above the spinner row (or alone when no row is drawn). */
    write(text) {
      if (spinning) line.write(text);
      else stream.write(`${text}\n`);
    },
    /** A step's completion row, then the next step's head and spinner. */
    step(n, total, title) {
      ui.endStep(true);
      ui.write(headLine(n, total, title, line.width() + 1));
      open = { label: title, at: now() };
      spinning = true;
      line.start(title);
    },
    /** Closes the open step with the green `√ label  DONE in Ns` row (a red `×` row when it failed). */
    endStep(ok = true, code) {
      if (!open) return;
      const { label, at } = open;
      open = null;
      spinning = false;
      line.stop(
        live.summaryLine({ label, ok, ms: Math.max(0, now() - at), code, width: line.width() + 1 }),
      );
    },
    /** Takes the spinner off while something else owns the bottom row (a prompt, a board, a child's own output). */
    suspend() {
      if (!spinning) return;
      spinning = false;
      line.stop("");
    },
    resume() {
      if (!open || spinning) return;
      spinning = true;
      line.start(open.label);
    },
    /** Runs `fn` with the spinner off (a question must not be redrawn over). */
    async quiet(fn) {
      const was = spinning;
      ui.suspend();
      try {
        return await fn();
      } finally {
        if (was) ui.resume();
      }
    },
    /**
     * One download on the shared board: `progress(p)` takes the downloader's events, `finish({...})` closes the row with
     * `DONE size in time speed` (and `sha256 ok` only when a digest was really checked).
     */
    download({ id, approxBytes = 0 }) {
      ui.suspend();
      const rows = new board.DownloadBoard({
        stream,
        env,
        now,
        log: (text) => stream.write(`${text}\n`),
      });
      rows.start([{ id, approxBytes }]);
      let closed = false;
      return {
        progress(p) {
          if (closed || !p) return;
          rows.update(id, {
            done: Number(p.received ?? p.done) || 0,
            total: Number(p.total) || approxBytes || 0,
            speedBps: Number(p.speedBps) || 0,
            phase: /verif/i.test(String(p.phase || "")) ? "verifying" : "downloading",
          });
        },
        finish({ ok, bytes = 0, seconds, speed, sha = false, note = "" } = {}) {
          if (closed) return;
          closed = true;
          rows.finish(id, {
            ok: Boolean(ok),
            bytes,
            seconds,
            speed: speed > 0 ? speed / 1e6 : speed,
            sha: Boolean(sha),
            note,
          });
          rows.stop();
          ui.resume();
        },
      };
    },
    /** `npm ci` with the spinner, the bouncing bar, the size and the idle watchdog. Resolves the exit code. */
    async npm(args, cwd, env2 = {}) {
      ui.suspend();
      try {
        const result = await live.runLive({
          label: `npm ${args.join(" ")}`,
          watch: [path.join(cwd, "node_modules")],
          limit: "npm-ci",
          cmd: "npm",
          args,
          cwd,
          env: { ...process.env, ...env2 },
          stream,
        });
        if (result.tripped) return 1;
        return typeof result.status === "number" ? result.status : 1;
      } finally {
        ui.resume();
      }
    },
    /** The closing sentence: green when the update went through. */
    message(text, ok) {
      ui.write(ok ? bar.paint("1;32", text) : text);
    },
    table: paintTable,
    done() {
      ui.endStep(true);
    },
  };
  return ui;
}

module.exports = { create, liveWanted, paintTable, paintStateLine, headLine, STATE_COLOUR };
