/**
 * The live download board: one row for every file that is queued, running or finished, and one line for the whole
 * step (how many are done, how much of the total has arrived, the speed of the line, the time left).
 *
 * In a terminal the rows are redrawn in place about ten times a second, so the bars move smoothly even with two
 * downloads side by side; any other message is printed above the board without breaking it. Anywhere else (a log
 * file, a CI run) there is no redrawing: a line per 25 percent of each file and one overall line per finished file.
 *
 * The one reporter every download of setup, Doctor and the build uses (the API other scripts call; keep it small):
 *
 *   renderRow(row, idWidth = 16, width) -> string   one row (a skipped or failed row is two or more lines, joined by "\n")
 *   renderOverall(total, width) -> string                 the `ALL` line, narrowed like a row
 *   reportDownloadDone(row, { stream, env })              write one finished row (colour on a colour console)
 *   paint(line, state)                                    colour a row already cut to the width
 *   new DownloadBoard({ stream, tty, ... }).start / update / finish / say / stop
 *
 * A finished row is `{ id, state, bytesTotal, seconds, speed, sha, present, note, items }`:
 *   done      `name  ▬▬▬ DONE  <size> in <elapsed>  <speed> MB/s  sha256 ok`   (a downloaded and verified file)
 *   present   `name  ▬▬▬ KEPT  <size>  already on disk`                        (no speed, no `in 0s`)
 *   skipped   nothing is drawn: a file this PC does not need has no row     (nothing counted as downloaded)
 *   failed    `name  !!! FAILED  <why>`                                          (the reason wraps, it is never cut)
 * Sizes are decimal (`820.0 MB`, console-table formatBytes) and speeds are MB/s of 1,000,000 bytes. A row carries no
 * `[FRIDAY]` tag (the tag is for sentences; the board is a table); one bar size and one id column serve every row of a
 * console width, and an id longer than its column is cut in the middle so the bars stay in line.
 * `finish(id, { ok, note, bytes, seconds, speed, sha, skipped, present, items })` fills them; an event
 * `{ verified: true, seconds, bytes, speed }` (electron/model-download.cjs sends it after the SHA-256 check) makes
 * the later `finish` print `sha256 ok`. `items` is free text such as `37/74` (a group row: one row for many files).
 *
 * Rows that are not on a console (a log file, CI, a pipe) never get a cursor move: a file prints one line at each 25% (never
 * at 0%, never at 99%), a heartbeat only when 60 s passed with no other line and bytes grew, and ONE closing row.
 *
 * The FRIDAYPROG line protocol (a child that runs under the live host, scripts/live-console.cjs, and so has a pipe for its
 * stdout, never draws a cursor row itself; it prints one record per line and the host, which owns the console, draws):
 *
 *   FRIDAYPROG<TAB>id<TAB>bytesDone<TAB>bytesTotal<TAB>speedBps<TAB>phase<TAB>source<TAB>percent
 *   FRIDAYDONE<TAB>id<TAB>{json of the finish() fields: ok, note, bytes, seconds, speed, sha, items, present, kept, ...}
 *   FRIDAYPLAN<TAB>[json of the planned rows: { id, approxBytes, present, onDisk, skipped }, ...]
 *
 * A plan record opens one phase: the host draws ONE board with every planned row (waiting until it starts), exactly as the
 * child's own board would, so rows that finish at once (KEPT) and text lines in between never split a phase into boards.
 * `encodeProgress` / `encodeDone` / `encodePlan` make a line (no newline), `decodeProgress(line)` reads it back (null for anything else, a
 * malformed line included, so a damaged record is never drawn), `progressMode({ stream, env })` says which of `tty`
 * (draw in place yourself), `protocol` (write these lines) and `log` (a line per 25%) a child uses, and
 * `createProgressEmitter({ stream, env, now })` writes the lines at most once a second for each id. One id in flight is one
 * in-place row; several are the board. The same module serves electron/run-bytes.cjs callers, prefetch-models and the toolkit.
 *
 * `update` also takes the downloader's own payload `{ id, source, done, total | null, speedBps, etaS | null, phase }`
 * (phase `probing`, `downloading`, `verifying`, `unpacking`; see `fromDownloadProgress`). With no total the row shows a
 * bouncing bar and the size so far; the source name and the phase follow the bar.
 */
"use strict";

const { markBoardActive, clearBoardActive } = require("./electron-module.cjs").load("activity.cjs");
const { solidBar, solidWindow, plainBounceOf } = require("./console-bar.cjs");
const { probe, hideCursor, showCursor, synchronized } = require("./console-probe.cjs");
const {
  displayWidth,
  fit: fitText,
  shortId,
  shortIds,
  compactId,
  wrapLines,
  PREFIX,
  say,
  consoleWidth,
  formatBytes,
  formatDuration,
} = require("./console-table.cjs");

const BAR = 24;
const HEARTBEAT_MS = 15_000;
// A file this small is over before a speed means anything (connect and first byte are most of its time): its closing row
// keeps the size and the time and says no MB/s, so a 2 MB script never reads `0.1 MB/s`.
const SPEED_MIN_BYTES = 1_000_000;
// One reading in three comes from the newest sample: the speed and the time left move gently, they do not jump.
const SPEED_ALPHA = 0.3;
/** The speed shown next, from the one shown now and the newest reading (both MB/s). The first reading is used as it is; a stop reads 0. */
function smoothSpeed(previous, next, alpha = SPEED_ALPHA) {
  const now = Number(next) || 0;
  const before = Number(previous) || 0;
  if (!(now > 0)) return 0;
  return before > 0 ? before * (1 - alpha) + now * alpha : now;
}
/** The longest time left the board prints; above it the row says `>99h left` (a crawl, or no real estimate). */
const MAX_LEFT_SECONDS = 99 * 3600;
const MAX_SPEED_MBPS = 10_000;
const MAX_BYTES = 1e15;
/** A number from a downloader made safe: not finite or below zero is 0, above `max` is `max`. */
const finite = (value, max = Infinity) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : n === Infinity ? max : 0;
};
/** A row shows no time left until this many bytes arrived or this many ms passed (the first bytes say nothing of the line). */
const ETA_AFTER_MS = 3000;

/**
 * The one meter of a running row (the board, the toolkit's own row, the stage rows): a smoothed speed, a time left that
 * follows the smoothed speed and what remains, none before a megabyte or three seconds, a percent held at 99 while running.
 * `push(event, at)` takes `{ bytesDone, bytesTotal, speedMbps, etaSeconds, percent }` and returns
 * `{ speed, eta, percent }`; the numbers from a downloader are made safe first.
 */
class RowMeter {
  constructor({ alpha = SPEED_ALPHA } = {}) {
    this.alpha = alpha;
    this.speed = 0;
    this.started = null;
  }

  push(event = {}, at = Date.now()) {
    if (this.started === null) this.started = at;
    const done = finite(event.bytesDone, MAX_BYTES);
    const total = finite(event.bytesTotal, MAX_BYTES);
    this.speed = smoothSpeed(this.speed, finite(event.speedMbps, MAX_SPEED_MBPS), this.alpha);
    let eta =
      this.speed > 0 && total > done
        ? (total - done) / (this.speed * 1e6)
        : finite(event.etaSeconds, MAX_LEFT_SECONDS + 1);
    eta = Math.min(eta, MAX_LEFT_SECONDS + 1);
    if (done < SPEED_MIN_BYTES && at - this.started < ETA_AFTER_MS) eta = 0;
    const own =
      event.percent == null ? (total > 0 ? (100 * done) / total : 0) : finite(event.percent, 100);
    return { speed: this.speed, eta, percent: Math.min(99, Math.max(0, own)) };
  }
}

/**
 * When a log (no cursor) may print a line for a running file: one at each 25% (never at 0%, never at the last step, the
 * closing row is the one at 100%), and a heartbeat when `heartbeatMs` passed with no line of this file AND bytes arrived
 * since the last one. A slow line therefore prints a handful of lines for a whole download, never one per percent.
 */
class LogThrottle {
  constructor({ step = 25, heartbeatMs = 60_000 } = {}) {
    this.step = step;
    this.heartbeatMs = heartbeatMs;
    this.bucket = 0;
    this.lastAt = null;
    this.lastBytes = 0;
    this.seenBytes = 0;
  }

  /** True when this reading is worth a line. `percent` is null for a file with no known size. */
  should(percent, bytesDone, at = Date.now()) {
    if (this.lastAt === null) this.lastAt = at;
    const bucket =
      percent == null ? 0 : Math.floor(Math.max(0, Math.min(99, Number(percent) || 0)) / this.step);
    const bytes = Number(bytesDone) || 0;
    // Alive means bytes arrived since the reading before this one AND since the last line: a stalled file prints nothing.
    const alive = bytes > this.seenBytes && bytes > this.lastBytes;
    this.seenBytes = Math.max(this.seenBytes, bytes);
    let print = bucket > this.bucket;
    if (!print && at - this.lastAt >= this.heartbeatMs && alive) print = true;
    if (bucket > this.bucket) this.bucket = bucket;
    if (print) {
      this.lastAt = at;
      this.lastBytes = bytes;
    }
    return print;
  }
}

/** A size as the owner reads it everywhere: decimal, one decimal (`820.0 MB`); nothing known is `0 B`. */
const mb = (bytes) => formatBytes(Number(bytes) || 0);
/** Seconds as `14s`, `6m52s`, `1h03m` (a minute and more is console-table formatDuration). */
const clock = (seconds) => {
  const raw = Number(seconds);
  if (raw > MAX_LEFT_SECONDS) return ">99h";
  const total = Math.max(0, Math.round(Number.isFinite(raw) ? raw : 0));
  return total < 60 ? `${total}s` : formatDuration(total * 1000);
};
/** The bouncing bar of a row with no total: a lit window that travels along the bar and back (plain text in a log). */
const bounce = (tick, cells = BAR) =>
  plainBounceOf(tick, cells, { width: Math.min(4, cells >> 1) });
const bar = (fraction, cells = BAR) => {
  const filled = Math.round(Math.max(0, Math.min(1, fraction)) * cells);
  return `${"#".repeat(filled)}${"-".repeat(cells - filled)}`;
};

/** ANSI colours for a terminal board. NO_COLOR turns them off; FORCE_COLOR turns them on. */
function colourWanted(stream, env = process.env) {
  if (String(env.NO_COLOR ?? "") !== "") return false;
  if (String(env.FORCE_COLOR ?? "") !== "" && String(env.FORCE_COLOR) !== "0") return true;
  if (String(env.TERM || "") === "dumb") return false;
  return Boolean(stream && stream.isTTY);
}
const paintWith = (code) => (text) => (text === "" ? text : `\x1b[${code}m${text}\x1b[0m`);
const dim = paintWith("2");
const bold = paintWith("1");
const red = paintWith("31");
const green = paintWith("32");
const yellow = paintWith("33");
const blue = paintWith("34");
const magenta = paintWith("35");
const cyan = paintWith("36");

/**
 * Colour a line that has already been cut to the terminal width (so the width never counts the colour codes):
 * the bar as a solid line in the colour of its state, sizes in blue, speed in magenta, time left in yellow, FAILED in red.
 */
function paint(line, state = "running") {
  return (
    line
      .replace(/^\[(?:FRIDAY|friday)\]/, (tag) => dim(tag))
      // The bar is one solid coloured line: lit cells in the colour of the state, the rest in dark grey.
      .replace(/\[([#!]*)(-*)\]/, (_all, filled, rest) =>
        solidBar(
          filled.length,
          filled.length + rest.length,
          state === "failed" ? "failed" : state === "done" ? "done" : "running",
        ),
      )
      .replace(/\[(-+)(#+)(-*)\]/, (_all, before, lit, after) =>
        solidWindow(
          before.length,
          lit.length,
          before.length + lit.length + after.length,
          "running",
        ),
      )
      .replace(/FAILED/, red(bold("FAILED")))
      .replace(/ (DONE|KEPT) {2}/, (_all, word) => ` ${green(word)}  `)
      .replace(/waiting/, yellow("waiting"))
      .replace(
        /(\d+(?:\.\d+)? (?:B|KB|MB|GB|TB))\/(\d+(?:\.\d+)? (?:B|KB|MB|GB|TB))/,
        (_all, a, b) => `${blue(a)}/${blue(b)}`,
      )
      .replace(/(\d+(?:\.\d+)? (?:B|KB|MB|GB)\/s)/g, (v) => magenta(v))
      .replace(/([<>]?\d+h?\d*m?\d*s? left)/, (v) => yellow(v))
      .replace(/ (\d+)%/, (_all, n) => ` ${Number(n) === 100 ? green(`${n}%`) : bold(`${n}%`)}`)
      .replace(/(\d+\/\d+ ready)/, (v) => bold(v))
      .replace(/(sha256 ok)/, (v) => green(v))
      .replace(/(already on disk[^]*|ready|average in \d+s|in \d+m?\d*s)\s*$/, (v) =>
        state === "done" ? green(v) : v,
      )
  );
}

/**
 * A speed in MB/s (1,000,000 bytes) as the console reads it: `12.3 MB/s`, and `30.0 KB/s` on a slow link, never `0.0 MB/s`.
 */
function speedText(mbps) {
  const raw = Number(mbps);
  // A speed that is not a number, or not above zero, is not a speed: an empty text, never `1 B/s`.
  if (!(raw > 0)) return "";
  // A link above the cap is a wrong reading: the text is bounded (`>10000 MB/s`), never `99999.0 MB/s`.
  if (raw > MAX_SPEED_MBPS) return `>${MAX_SPEED_MBPS} MB/s`;
  if (raw >= 0.1) return `${raw.toFixed(1)} MB/s`;
  return `${formatBytes(Math.max(1, raw * 1e6))}/s`;
}

/** Time left as `1m05s left`; a last fraction of a second is `<1s left`, never `0s left`. */
const leftText = (seconds) =>
  Number(seconds) > MAX_LEFT_SECONDS
    ? ">99h left"
    : Number(seconds) < 1
      ? "<1s left"
      : `${clock(seconds)} left`;

/** Elapsed time of a finished row: `40s`, `3m26s`, `<1s` for a download that took less than a second. */
function elapsed(seconds) {
  const value = Number(seconds) || 0;
  return value > 0 && value < 1 ? "<1s" : clock(value);
}

/** Average speed in MB/s (1,000,000 bytes, like every size on the board) of `bytes` over `seconds`; 0 when either is unknown. */
function averageSpeed(bytes, seconds) {
  return bytes > 0 && seconds > 0 ? bytes / 1e6 / seconds : 0;
}

/** The tail of a finished row: what arrived, how long it took, how fast, and whether it was checked. */
function doneDetail(row, drop = 0) {
  const said = String(row.note || "");
  // On a narrow console the words go first, never the size, the time, the speed or the `sha256 ok`.
  const note = said === "ready" || drop >= 2 ? "" : said;
  const items = row.items && drop < 1 ? `${row.items}  ` : "";
  if (row.present) {
    const size = row.bytesTotal > 0 ? mb(row.bytesTotal) : "";
    const why = drop >= 2 ? "" : note || "already on disk";
    return `${items}${[size, why].filter(Boolean).join("  ")}`;
  }
  const arrived = row.bytesTotal > 0 && row.seconds > 0;
  // A download that went on from an earlier run: the time and the speed are of the bytes fetched NOW, so the row says how
  // much that was (`820.0 MB (30.0 MB new) in 3s`; on a narrow console `30.0 MB new in 3s`), never the whole file in 3 s.
  const kept = Number(row.kept) > 0 && Number(row.kept) < row.bytesTotal ? Number(row.kept) : 0;
  // The speed of a finished file is what it fetched in THIS file's time, never the last live reading of its bar.
  const speed =
    Number(row.speed) > 0
      ? Number(row.speed)
      : averageSpeed(Math.max(0, row.bytesTotal - kept), row.seconds);
  const parts = [];
  if (row.bytesTotal > 0) {
    const fresh = row.bytesTotal - kept;
    const size =
      kept > 0
        ? drop < 2
          ? `${mb(row.bytesTotal)} (${mb(fresh)} new)`
          : `${mb(fresh)} new`
        : mb(row.bytesTotal);
    parts.push(arrived ? `${size} in ${elapsed(row.seconds)}` : size);
  } else parts.push(note || "ready");
  if (!(row.bytesTotal > 0) && row.seconds > 0) parts.push(`in ${elapsed(row.seconds)}`);
  if (note && row.bytesTotal > 0) {
    // An older caller words the speed itself (`8.0 MB/s average`): it is shown once, as it wrote it.
    if (/MB\/s/.test(note)) parts.push(note);
    else {
      if (arrived && speed > 0 && row.bytesTotal >= SPEED_MIN_BYTES) parts.push(speedText(speed));
      parts.push(note);
    }
  } else if (arrived && speed > 0 && row.bytesTotal >= SPEED_MIN_BYTES)
    parts.push(speedText(speed));
  if (row.sha) parts.push("sha256 ok");
  else if (row.noDigest) parts.push("no vendor digest");
  return `${items}${parts.join("  ")}`;
}

/**
 * The bar and the id column of a console width: one size for every row, so the bars stand in line. No width asked for
 * (or a wide console) gives the full row; the board itself never asks for more than 81 columns.
 */
function layoutFor(width, idWidth) {
  const columns = Number(width);
  if (width === undefined || !(columns < 100)) return { cells: BAR, id: idWidth };
  if (columns >= 76) return { cells: 12, id: idWidth };
  // From 70 columns a finished row (`4.7 GB in 1h01m  1.2 MB/s  sha256 ok`) still fits beside 8 cells, so the layout never splits.
  // A column the board sized for its own ids (wider than the default 16) is kept; the default shrinks with the console.
  if (columns >= 70) return { cells: 8, id: idWidth > 16 ? idWidth : Math.min(idWidth, 12) };
  return { cells: 4, id: idWidth > 16 ? idWidth : Math.min(idWidth, 8) };
}

/** The longest running row there is (`99%  99.9 GB/99.9 GB  99.9 MB/s  99m59s left`): the room an id may take is what it leaves. */
const WORST_ROW = {
  state: "running",
  percent: 99,
  bytesDone: 99.9e9,
  bytesTotal: 99.9e9,
  speed: 99.9,
  eta: 99 * 60 + 59,
};
/**
 * The id column of a console `width`: the longest id of the board, at least 16, and no more than the worst-case running
 * row leaves beside an 8-cell bar with the connections and the mirror dropped.
 */
function idColumn(longest, width) {
  const want = Math.max(16, Number(longest) || 0);
  if (width === undefined) return want;
  const room = Math.max(20, Number(width) - 1);
  const rest = displayWidth(
    buildRow(WORST_ROW, { id: 0, cells: layoutFor(width, 16).cells, drop: 1, room }),
  );
  return Math.max(16, Math.min(want, room - rest - 1));
}

/** A row with no line on the board: skipped, or left out by the plan and not started (it finishes as skipped). */
const leftOut = (row) =>
  row.state === "skipped" || (row.skipped === true && row.state === "queued");

/**
 * One row. `row` is { id, state, percent, bytesDone, bytesTotal, speed, eta, connections, note, seconds, sha, present,
 * items }. A skipped or failed row puts its reason on lines of its own, wrapped to `width` and never cut (joined by "\n").
 * Asked for a width, a row narrows in steps: the connections and the mirror go first, then the item count and the phase,
 * then the size; then the bar and the id shrink, then the bar goes. The percent, the speed, the time left and
 * `sha256 ok` stay.
 */
function renderRow(row, idWidth = 16, width, shorten = shortId) {
  const lay = layoutFor(width, idWidth);
  if (width === undefined)
    return buildRow(row, { id: lay.id, cells: lay.cells, drop: 0, room: 100, shorten });
  const room = Math.max(20, Number(width) - 1);
  const fits = (text) => text.split("\n").every((line) => displayWidth(line) <= room);
  // The id is cut last: first the extras go (connections, mirror, items, phase, size), then the id comes down to 16
  // columns (the bar keeps one size for every row of a width, so the bars stand in line), and only then the old narrow
  // fallbacks shrink the bar and the id further.
  const tries = [];
  for (const id of [...new Set([lay.id, Math.min(lay.id, 16)])])
    for (const drop of [0, 1, 2, 3]) tries.push([lay.cells, drop, id]);
  tries.push(
    [Math.min(lay.cells, 4), 3, Math.min(lay.id, 8)],
    [3, 3, Math.min(lay.id, 6)],
    [0, 3, Math.min(lay.id, 6)],
  );
  let line = "";
  for (const [cells, drop, id] of tries) {
    line = buildRow(row, { id, cells, drop, room, shorten });
    if (fits(line)) return line;
  }
  // Nothing fits: a finished row keeps its size, time, speed and `sha256 ok` whole on a line of its own; any other row is cut.
  if (row.state === "done") {
    const [head, ...rest] = buildRow(row, { id: 6, cells: 0, drop: 3, room, shorten }).split("  ");
    return [head, `${" ".repeat(Math.min(6, head.length) + 1)}${rest.join("  ")}`].join("\n");
  }
  return fitText(line, room);
}

/** One row at a given id column, bar size (`cells`; 0 is no bar) and `drop` level (0 none ... 3 most extras left out). */
function buildRow(row, { id: idWidth, cells, drop, room, shorten = shortId }) {
  const id = shorten(String(row.id ?? ""), idWidth).padEnd(idWidth);
  const sep = id ? " " : "";
  const barOf = (inner) => (cells > 0 ? `[${inner}] ` : "");
  const lead = `${id}${sep}`;
  if (row.state === "queued") return `${lead}${barOf("-".repeat(cells))}  0%  waiting`;
  // A row for a file this PC does not need draws nothing: that decision is plan data, never a line.
  if (row.state === "skipped") return "";
  if (row.state === "failed") {
    const head = `${lead}${barOf("!".repeat(cells))}FAILED`;
    const reason = row.note || "";
    // The reason is never cut: it follows the word and wraps.
    const hang = " ".repeat(lead.length);
    if (!reason) return head;
    const first = Math.max(8, room - displayWidth(head) - 2);
    const why = wrapLines(reason, (at) => (at === 0 ? first : Math.max(20, room - hang.length)));
    return [`${head}  ${why[0]}`, ...why.slice(1).map((text) => `${hang}${text}`)].join("\n");
  }
  if (row.state === "done") {
    const word = row.present ? "KEPT" : "DONE";
    return `${lead}${barOf(bar(1, cells))}${word}  ${doneDetail(row, drop)}`.trimEnd();
  }
  const via = drop >= 1 ? "" : viaSource(row);
  if (row.indeterminate) {
    // No total (a download without a length, an unpack): the bar bounces and the size so far shows that it grows.
    const soFar = row.bytesDone > 0 ? `  ${mb(row.bytesDone)}` : "";
    const rate = row.speed > 0 ? `  ${speedText(row.speed)}` : "";
    return `${lead}${barOf(bounce(row.tick || 0, cells))}     ${row.phase && row.phase !== "downloading" ? row.phase : "..."}${soFar}${rate}${via}`;
  }
  // A row that is still running never reads 100%: the bar ends at exactly 100% on DONE, after the file was checked.
  const percent = Math.max(0, Math.min(99, Math.round(finite(row.percent, 100))));
  const items = row.items && drop < 2 ? `  ${row.items}` : "";
  const size = row.bytesTotal > 0 && drop < 3 ? `  ${mb(row.bytesDone)}/${mb(row.bytesTotal)}` : "";
  const speed = row.speed > 0 ? `  ${speedText(row.speed)}` : "";
  const eta = row.eta > 0 && Number.isFinite(row.eta) ? `  ${leftText(row.eta)}` : "";
  const conns = row.connections > 0 && drop < 1 ? `  ${row.connections} conn` : "";
  const phase = row.phase && row.phase !== "downloading" && drop < 2 ? `  ${row.phase}` : "";
  return `${lead}${barOf(bar(percent / 100, cells))}${String(percent).padStart(3)}%${items}${size}${speed}${eta}${conns}${phase}${via}`;
}

/** `  via <source>` when the downloader names the mirror it is using (one source name, never a URL). */
const viaSource = (row) => (row.source ? `  via ${row.source}` : "");

/** True for an event that reports a check of a file already on disk, never a transfer. Pure. */
function isCheckOnly(event, row) {
  if (/already on disk|not downloaded again|verified on disk/i.test(String(event?.status || "")))
    return true;
  if (row.state !== "queued" || row.speed > 0) return false;
  const checking = event?.phase === "verifying" || event?.phase === "probing";
  const nearlyDone =
    Number(event?.progress) >= 99 ||
    (event?.bytesTotal > 0 && event?.bytesDone >= event.bytesTotal);
  return checking && nearlyDone && !(Number(event?.speedMbps) > 0);
}

/**
 * The downloader's progress payload `{ id, source, done, total | null, speedBps, etaS | null, phase }` as the event
 * `update` reads (`progress` in percent, `speedMbps`, `etaSeconds`). Anything else is returned as it is. Pure.
 */
function fromDownloadProgress(event) {
  if (!event || !("done" in event || "phase" in event || "speedBps" in event)) return event;
  // An event already in the board's own shape (`bytesDone` or `progress`, as the FRIDAYPROG decoder makes it) is not converted.
  if ("bytesDone" in event || "progress" in event) return event;
  const total = finite(event.total, MAX_BYTES);
  const done = finite(event.done, MAX_BYTES);
  return {
    bytesDone: done,
    bytesTotal: total,
    progress: total > 0 ? Math.min(100, (done / total) * 100) : null,
    speedMbps: finite(event.speedBps, MAX_SPEED_MBPS * 1e6) / 1e6,
    etaSeconds: finite(event.etaS, MAX_LEFT_SECONDS + 1),
    source: event.source ? String(event.source) : "",
    phase: String(event.phase || "downloading"),
    unknownTotal: total === 0,
    ...(event.totalGrows ? { totalGrows: true } : {}),
    ...(event.verified === true || event.verified === false ? { verified: event.verified } : {}),
  };
}

/**
 * The whole-step line. Asked for a width it narrows like a row: the time elapsed goes first, then the two sizes, then the
 * speed; the bar and the id column shrink last. The percent, `done/count ready` and the time left stay.
 */
function renderOverall(total, width, idWidth = 16) {
  const lay = layoutFor(width, idWidth);
  const knownTotal = finite(total.bytesTotal, MAX_BYTES);
  const arrived = finite(total.bytesDone, MAX_BYTES);
  total = {
    ...total,
    bytesTotal: knownTotal,
    bytesDone: knownTotal > 0 ? Math.min(arrived, knownTotal) : arrived,
    speed: finite(total.speed, MAX_SPEED_MBPS),
  };
  const failed = Number(total.failed) > 0 ? Number(total.failed) : 0;
  // A board with a failed file is never drawn as 100%: the share stops at 99 until the file is fetched again.
  const share = total.bytesTotal > 0 ? total.bytesDone / total.bytesTotal : 0;
  const own = Number.isFinite(total.percent) ? Math.max(0, Math.min(1, total.percent)) : share;
  const settled = failed === 0 && total.count > 0 && total.done >= total.count;
  const percent = failed > 0 ? Math.min(own, 0.99) : settled ? 1 : Math.min(own, 0.99);
  const leftOf =
    total.speed > 0 && total.bytesTotal > total.bytesDone
      ? `  ${leftText((total.bytesTotal - total.bytesDone) / 1e6 / total.speed)}`
      : "";
  // Everything has arrived: one size (`19/19 ready  7.3 GB`), not `7.3 GB/7.3 GB`.
  // No size is known yet (the plan had none and nothing has arrived): no `0 B/0 B`.
  const sizeOf =
    total.bytesTotal > 0 && total.bytesDone >= total.bytesTotal
      ? mb(total.bytesTotal)
      : total.bytesTotal > 0
        ? `${mb(total.bytesDone)}/${mb(total.bytesTotal)}`
        : total.bytesDone > 0
          ? mb(total.bytesDone)
          : "";
  const build = ({ id, cells, drop }) => {
    if (total.indeterminate) {
      // No size is known: bytes so far and the speed, and a bar that moves, but no percent and no total that is not there.
      const moving = cells > 0 ? `[${bounce(total.tick || 0, cells)}]  ` : "";
      const got = drop < 2 ? `  ${mb(total.bytesDone)}` : "";
      const rate = total.speed > 0 && drop < 3 ? `  ${speedText(total.speed)}` : "";
      const time = drop < 1 ? `  elapsed ${clock(total.elapsed)}` : "";
      return `${"ALL".padEnd(id)} ${moving}${total.done}/${total.count} ready${failed ? `, ${failed} failed` : ""}${got}${rate}${time}`;
    }
    const bars = cells > 0 ? `[${bar(percent, cells)}] ` : "";
    const speed = total.speed > 0 && drop < 3 ? `  ${speedText(total.speed)}` : "";
    const sizes = drop < 2 && sizeOf ? `  ${sizeOf}` : "";
    const elapsedText = drop < 1 ? `  elapsed ${clock(total.elapsed)}` : "";
    return `${"ALL".padEnd(id)} ${bars}${String(Math.round(percent * 100)).padStart(3)}%  ${total.done}/${total.count} ready${failed ? `, ${failed} failed` : ""}${sizes}${speed}${leftOf}${elapsedText}`;
  };
  if (width === undefined) return build({ id: lay.id, cells: lay.cells, drop: 0 });
  const room = Math.max(20, Number(width) - 1);
  const tries = [
    [lay.cells, 0, lay.id],
    [lay.cells, 1, lay.id],
    [lay.cells, 2, lay.id],
    [lay.cells, 3, lay.id],
    [Math.min(lay.cells, 4), 3, Math.min(lay.id, 8)],
    [0, 3, 3],
  ];
  let line = "";
  for (const [cells, drop, id] of tries) {
    line = build({ id, cells, drop });
    if (displayWidth(line) <= room) return line;
  }
  return fitText(line, room);
}

/** The columns a drawn line takes, without its colour codes. */
const plainWidth = (line) => displayWidth(String(line).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""));

class DownloadBoard {
  constructor({
    stream = process.stdout,
    tty,
    now = Date.now,
    intervalMs = 250,
    log,
    color,
    env,
    // `ALL` line: true always, false never, "auto" only while more than one file is on the board (a single download is
    // one row, nothing to add up).
    overall = true,
  } = {}) {
    this.stream = stream;
    this.overall = overall;
    this.env = env || process.env;
    // A console that cannot move the cursor (an old Windows console host) gets lines, not a board redrawn in place.
    this.tty = tty ?? (Boolean(stream && stream.isTTY) && probe(env || process.env, stream).vt);
    this.color = color ?? (this.tty && colourWanted(stream, env || process.env));
    this.now = now;
    this.intervalMs = intervalMs;
    const write = log || ((line) => stream.write(`${line}\n`));
    // A log never gets the same line twice in a row: the same row text, or the same `ALL` state, is printed once.
    this.lastLine = new Map();
    this.lastOverall = "";
    this.log = (line) => write(line);
    this.logOnce = (key, line) => {
      if (this.lastLine.get(key) === line) return;
      this.lastLine.set(key, line);
      write(line);
    };
    this.logOverall = () => {
      if (!this.showOverall()) return;
      const total = this.total();
      const state = `${total.done}/${total.count}/${total.failed}/${Math.round(total.percent * 100)}/${total.bytesDone}`;
      if (state === this.lastOverall) return;
      this.lastOverall = state;
      write(renderOverall(total, this.width(), this.idColumn()));
    };
    this.lastFrame = "";
    this.rows = new Map();
    this.order = [];
    this.started = now();
    this.drawn = 0;
    // The display width of each line drawn last: a window made narrower wraps them into more rows (see rowsUp).
    this.drawnWidths = [];
    this.lastDraw = -Infinity;
    this.lastBucket = new Map();
    this.timer = null;
    this.stopped = false;
    this.peak = 0;
    this.peakTotal = 0;
    this.longestId = 16;
    this.shortCache = null;
    // The cursor is shown again and the board left as it is on an exit or a crash (console-probe restoreConsole).
    this.leave = () => {};
  }

  /**
   * Announce the plan: [{ id, approxBytes, present?, onDisk?, skipped? }] in the order they will run. A `skipped` row
   * (the plan left it out) is kept so it can finish as skipped and the counter reaches the end, but it is not named as
   * a download and its size is never expected. `announce: false` adds the rows without the `download plan` line of a log
   * (the host board of a FRIDAYPLAN record: the child has already said its plan in its own words).
   */
  start(planned, { announce = true } = {}) {
    this.started = this.now();
    for (const item of planned) {
      this.order.push(item.id);
      this.longestId = Math.max(this.longestId, displayWidth(compactId(String(item.id))));
      this.rows.set(item.id, {
        id: item.id,
        state: "queued",
        approx: item.skipped === true ? 0 : Number(item.approxBytes) || 0,
        skipped: item.skipped === true,
        present: item.present === true,
        // On disk and only asked about a newer version: it is checked, not downloaded, so the plan does not count it.
        onDisk: item.onDisk === true,
        bytesDone: 0,
        bytesTotal: 0,
        percent: 0,
        speed: 0,
        eta: 0,
        connections: 0,
        startedAt: 0,
      });
    }
    if (this.tty) {
      this.begin();
      this.draw(true);
    } else if (announce) {
      // Only what really needs a fetch is named: a row already on disk (`present`) is checked, not downloaded.
      const fetching = this.order.filter((id) => {
        const row = this.rows.get(id);
        return !row.present && !row.onDisk && !row.skipped;
      });
      // A row the plan left out is not on disk: it is counted apart, in its own words.
      const leftOut = this.order.filter((id) => this.rows.get(id).skipped).length;
      const checked = this.order.length - fetching.length - leftOut;
      const left = leftOut
        ? `${checked || fetching.length ? "; " : ", "}${leftOut} left out by the plan`
        : "";
      const names = fetching
        .map((id) => {
          const approx = this.rows.get(id).approx;
          return approx > 0 ? `${id} ${mb(approx)}` : id;
        })
        .join(", ");
      const text = !fetching.length
        ? `download plan (0): nothing to download${
            checked ? `, ${checked} file${checked === 1 ? "" : "s"} already on disk` : ""
          }${left}`
        : `download plan (${fetching.length}): ${names}${checked ? `; ${checked} more already on disk` : ""}${left}`;
      this.log(say(text, { width: this.width() - 1, prefix: PREFIX }));
    }
  }

  /** The redraw timer of a console board (one, unref'd, gone with `stop`). */
  begin() {
    if (!this.tty || this.timer || this.stopped) return;
    this.timer = setInterval(() => this.draw(), this.intervalMs);
    this.timer.unref?.();
  }

  /**
   * A row the plan did not announce (a child's FRIDAYPROG record names a file when its first bytes arrive): added in order,
   * once. `approxBytes` is only a guess for the sums until the real total is known.
   */
  ensure(id, approxBytes = 0) {
    if (this.rows.has(id)) return;
    this.order.push(id);
    this.longestId = Math.max(this.longestId, displayWidth(compactId(String(id))));
    this.rows.set(id, {
      id,
      state: "queued",
      approx: Number(approxBytes) || 0,
      skipped: false,
      present: false,
      onDisk: false,
      bytesDone: 0,
      bytesTotal: 0,
      percent: 0,
      speed: 0,
      eta: 0,
      connections: 0,
      startedAt: 0,
    });
    this.begin();
  }

  /**
   * Every row that is still waiting and never started (its child ended, or the phase moved on, before a record of it came)
   * is settled as skipped: it draws no line and is not counted, so a closing board never keeps a `waiting` row.
   */
  settleWaiting() {
    for (const row of this.rows.values()) if (row.state === "queued") row.state = "skipped";
  }

  /** True when the board holds files and every one is finished, failed or skipped. */
  allSettled() {
    if (!this.rows.size) return false;
    for (const row of this.rows.values())
      if (row.state === "queued" || row.state === "running") return false;
    return true;
  }

  /**
   * The rows the board draws. A skipped row has no line, and neither has a row the plan left out while it waits to be
   * finished as skipped: neither is counted, so `ALL n/m ready` never counts a row that is not on screen.
   */
  shownCount() {
    let shown = 0;
    for (const row of this.rows.values()) if (!leftOut(row)) shown += 1;
    return shown;
  }

  /**
   * Whether the `ALL` line is drawn (see the `overall` option). A board whose every row was skipped draws no `ALL` line
   * (never `0/0 ready`); `auto` draws it only over more than one drawn row.
   */
  showOverall() {
    const shown = this.shownCount();
    if (this.rows.size > 0 && shown === 0) return false;
    return this.overall === "auto" ? shown > 1 : Boolean(this.overall);
  }

  total() {
    let bytesDone = 0;
    let bytesTotal = 0;
    let known = 0;
    let speed = 0;
    let done = 0;
    let failed = 0;
    let skipped = 0;
    for (const row of this.rows.values()) {
      // A skipped file draws no row: it is settled, but it is neither counted nor ready, and its size is neither expected
      // nor done, so `ALL n/m ready` counts exactly the rows on screen.
      if (leftOut(row)) {
        skipped += 1;
        continue;
      }
      // A failed file is not ready and its size is no longer expected: it neither fills the bar nor counts as ready.
      if (row.state === "failed") {
        failed += 1;
        continue;
      }
      const expected = row.bytesTotal || row.approx;
      known += expected;
      // A size that was only guessed (or none yet) never sits below what has already arrived.
      const size =
        row.state === "running" && !row.bytesTotal ? Math.max(expected, row.bytesDone) : expected;
      bytesTotal += size;
      if (row.state === "done") {
        bytesDone += size;
        done += 1;
      } else if (row.state === "running") {
        bytesDone += Math.min(row.bytesDone, size);
        speed += row.speed;
      }
    }
    // The share of the whole step only moves forward while the total it was measured against holds still. A total that
    // grows (a pull lists its layers one by one, a real size replaces a small first one) starts the share again from
    // what is true now, so the bar never sits at 99% for a step that is about two thirds done. It is never 100% before
    // every file is ready.
    const share = bytesTotal > 0 ? bytesDone / bytesTotal : 0;
    const was = this.peakTotal || 0;
    if (bytesTotal > was * 1.01 || bytesTotal < was * 0.99) {
      this.peak = share;
      this.peakTotal = bytesTotal;
    } else this.peak = Math.max(this.peak || 0, share);
    const count = this.rows.size - skipped;
    const percent = done + failed < count || failed > 0 ? Math.min(this.peak, 0.99) : this.peak;
    return {
      done,
      failed,
      count,
      bytesDone,
      bytesTotal,
      speed,
      percent,
      // Not one size is known (every file arrives with no length): the line shows bytes and speed, not a percent.
      indeterminate: known === 0 && bytesDone > 0,
      tick: Math.floor(this.now() / this.intervalMs),
      elapsed: (this.now() - this.started) / 1000,
    };
  }

  /** A progress event from one download. */
  update(id, payload) {
    const event = fromDownloadProgress(payload);
    const row = this.rows.get(id);
    if (!row || row.state === "done" || row.state === "failed" || row.state === "skipped") return;
    // The last event of a download that was checked against its SHA-256: finish() prints `sha256 ok` from it.
    if (event?.verified === true) {
      row.verified = {
        sha: true,
        seconds: Number(event.seconds) || 0,
        bytes: Number(event.bytes) || 0,
        speed: Number(event.speed) || 0,
      };
    }
    // The last event says whether a digest was there to check the file against: without one the row says so.
    if (event?.verified === false) row.noDigest = true;
    else if (event?.verified === true) row.noDigest = false;
    // A phase change counts even before a byte arrived (`probing`, `verifying`): the row says what it is doing.
    if (event?.phase) row.phase = event.phase;
    if (event?.source) row.source = event.source;
    if (event?.progress == null && !(event?.bytesDone > 0) && !event?.phase) return;
    // A file that is already here is only checked: the downloader says so ("already on disk") or reports its checking phase
    // at once complete. That is no download, so it draws and logs no progress frame; the row ends KEPT in one line.
    if (isCheckOnly(event, row)) return;
    if (row.state === "queued") {
      row.state = "running";
      row.startedAt = this.now();
    }
    row.indeterminate = Boolean(event.unknownTotal) && event.phase !== "verifying";
    // Every number from a downloader is made safe first: finite, not negative, and within what a console can mean.
    row.percent = event.progress == null ? row.percent : finite(event.progress, 100);
    row.bytesDone =
      typeof event.bytesDone === "number" ? finite(event.bytesDone, MAX_BYTES) : row.bytesDone;
    row.bytesTotal = finite(event.bytesTotal, MAX_BYTES) || row.bytesTotal;
    // A pull that lists its layers as it goes reports a total that grows: until it is final the row never expects less than
    // the plan did, so a small first layer does not turn the bar to 100%.
    if (event.totalGrows) row.growing = true;
    if (row.growing && row.approx > row.bytesTotal) {
      row.bytesTotal = row.approx;
      row.percent = Math.min(100, (100 * row.bytesDone) / row.bytesTotal);
    }
    // One meter for every row (RowMeter): the speed is smoothed, the time left follows it, and none is promised until a
    // megabyte has arrived or three seconds have passed (`1.1 KB/135.1 MB  11h19m left`).
    const reading = (row.meter ||= new RowMeter()).push(
      {
        bytesDone: row.bytesDone,
        bytesTotal: row.bytesTotal,
        speedMbps: finite(event.speedMbps, MAX_SPEED_MBPS),
        etaSeconds: event.etaSeconds,
      },
      this.now(),
    );
    row.speed = reading.speed;
    row.eta = reading.eta;
    row.connections = finite(event.connections, 999);
    if (!this.tty) {
      // A log has no moving bar: a line at each 25%, a heartbeat only when 60 s passed and bytes grew (LogThrottle). The
      // last line of a file is its DONE row, never a second row at 100%.
      const at = this.now();
      const throttle = (row.throttle ||= new LogThrottle());
      if (throttle.should(row.indeterminate ? null : row.percent, row.bytesDone, at)) {
        row.lastLogAt = at;
        this.logOnce(id, this.rowText(row));
      }
    }
  }

  /**
   * A download finished. `bytes` is what arrived (0 when it is not known); `present` marks a file that was already on
   * disk (no speed, no elapsed time); `skipped` a file that was not needed (no bar, `note` says why); `sha` that the
   * SHA-256 was checked; `seconds` and `speed` (MB/s) override the board's own clock.
   */
  finish(
    id,
    {
      ok,
      note = "",
      bytes = 0,
      seconds,
      speed,
      sha,
      noDigest,
      skipped = false,
      present = false,
      items,
      kept,
    },
  ) {
    const row = this.rows.get(id);
    if (!row) return;
    row.state = !ok ? "failed" : skipped ? "skipped" : "done";
    row.note = note;
    row.present = Boolean(present);
    if (items) row.items = items;
    // A download that went on from an earlier run: the row says how much of the file was fetched now.
    if (Number(kept) > 0) row.kept = Number(kept);
    const proof = row.verified || {};
    const size = finite(bytes, MAX_BYTES) > 0 ? finite(bytes, MAX_BYTES) : proof.bytes || 0;
    if (size > 0) row.bytesTotal = size;
    const own = row.startedAt ? (this.now() - row.startedAt) / 1000 : 0;
    // The time of THIS file, as the caller measured it (every caller times its own file, never its whole step); the board's
    // own clock of the row is the fallback.
    row.seconds = row.present
      ? 0
      : Number(seconds) >= 0 && seconds != null && Number.isFinite(Number(seconds))
        ? Number(seconds)
        : proof.seconds || own;
    row.speed = row.present
      ? 0
      : finite(speed, MAX_SPEED_MBPS) > 0
        ? finite(speed, MAX_SPEED_MBPS)
        : proof.speed || 0;
    row.sha = row.present || row.state !== "done" ? false : Boolean(sha ?? proof.sha);
    if (noDigest !== undefined) row.noDigest = Boolean(noDigest);
    if (row.sha || row.present || row.state !== "done") row.noDigest = false;
    if (!this.tty) {
      const text = this.rowText(row);
      if (text) this.logOnce(id, text);
      // A file already on disk only repeats what its row says: the overall line waits until the board is whole.
      const total = this.total();
      if (!row.present || total.done + total.failed >= total.count) this.logOverall();
    } else {
      this.draw(true);
    }
  }

  /** The id column of this console width: wide enough for the longest id of the board, never more than a worst-case row leaves. */
  idColumn() {
    return idColumn(this.longestId, this.width());
  }

  /** One row at this console's id column, its id cut so no two ids of the board print the same. */
  rowText(row) {
    const width = this.width();
    return renderRow(row, this.idColumn(), width, (id, at) => this.shortOf(id, at));
  }

  /** The id cut to `at` columns by the board's own list of ids (so two long ids never read the same). */
  shortOf(id, at) {
    if (!this.shortCache || this.shortCache.at !== at || this.shortCache.size !== this.order.length)
      this.shortCache = { at, size: this.order.length, map: shortIds(this.order, at) };
    return this.shortCache.map.get(id) ?? shortId(id, at);
  }

  /** Any other message: printed above the board in a terminal, as a plain line elsewhere. */
  say(line) {
    if (!this.tty || this.stopped) return this.log(line);
    // The board is taken down, the message printed and the board drawn again in ONE write: no blank board in between.
    const lines = this.frame();
    let out = this.drawn > 0 ? `\x1b[${this.rowsUp()}A\x1b[J` : "";
    out += `${line}\n${lines.map((text) => `${text}\x1b[K`).join("\n")}\n`;
    this.lastDraw = this.now();
    this.drawn = lines.length;
    this.drawnWidths = lines.map(plainWidth);
    this.lastFrame = lines.join("\n");
    markBoardActive();
    this.stream.write(synchronized(out, this.env));
  }

  /**
   * How many rows the cursor must go up to reach the top of what was drawn. A line wider than the window now (it was made
   * narrower since the last draw) wraps into several rows, so the plain line count would stop short and leave a stale copy.
   */
  rowsUp() {
    const columns = Number(this.stream && this.stream.columns) || 0;
    if (!(columns > 0) || !this.drawnWidths.length) return this.drawn;
    return this.drawnWidths.reduce((sum, w) => sum + Math.max(1, Math.ceil(w / columns)), 0);
  }

  clear() {
    if (this.drawn > 0) this.stream.write(`\x1b[${this.rowsUp()}A\x1b[J`);
    this.drawn = 0;
    this.drawnWidths = [];
  }

  /**
   * Columns the board may draw (the terminal can be resized while a download runs): the console width of every command,
   * 61..81, and never more than the terminal really has.
   */
  width() {
    const wide = consoleWidth(this.env, this.stream);
    const real = Number(this.stream && this.stream.columns);
    return real > 20 ? Math.min(wide, real) : wide;
  }

  /**
   * The lines to draw. Every line is cut to the terminal width, because a line that wraps takes two rows and
   * the cursor then moves up one row too few, leaving a stale copy of the first row behind on every redraw.
   * When the board is taller than the terminal can hold, only the running and failed rows and the overall line
   * are drawn, so the cursor can always reach the top. `all` keeps every row (the last frame, see stop).
   */
  frame({ all = false } = {}) {
    const rows = this.order.map((id) => this.rows.get(id)).filter((row) => !leftOut(row));
    for (const row of rows) row.tick = Math.floor(this.now() / this.intervalMs);
    const high = Number(this.stream && this.stream.rows) || 0;
    const room = high > 6 ? high - 3 : Infinity;
    const fit = this.width() - 1;
    const cut = (line) => fitText(line, fit, { ellipsis: "" });
    // A failed row is a tag and its reason on wrapped lines: a row can take more than one line.
    const linesOf = (row) => {
      const [first, ...rest] = this.rowText(row).split("\n");
      const head = cut(first);
      return [
        this.color ? paint(head, row.state) : head,
        ...rest.map((line) => (this.color ? dim(cut(line)) : cut(line))),
      ];
    };
    let shown = rows.map(linesOf);
    if (!all && shown.reduce((sum, lines) => sum + lines.length, 0) + 1 > room) {
      shown = rows
        .filter((row) => row.state === "running" || row.state === "failed")
        .slice(0, room - 2)
        .map(linesOf);
    }
    const lines = shown.flat();
    if (this.showOverall()) {
      const overall = cut(renderOverall(this.total(), this.width(), this.idColumn()));
      lines.push(this.color ? paint(overall, "running") : overall);
    }
    return lines;
  }

  /**
   * Redraw in place: go up to the first row, overwrite each row and clear only the rest of that row (no screen
   * wipe, so there is no flicker), and erase below only when the board got shorter.
   */
  draw(force = false) {
    if (!this.tty || this.stopped) return;
    markBoardActive();
    const at = this.now();
    if (!force && at - this.lastDraw < this.intervalMs) return;
    this.lastDraw = at;
    const lines = this.frame();
    // A board with nothing to show (every row was skipped and the overall line is hidden) writes no blank line: what was
    // drawn before is erased, and the next frame starts clean.
    if (lines.length === 0) {
      if (this.drawn > 0) this.stream.write(synchronized(`\x1b[${this.rowsUp()}A\x1b[J`, this.env));
      this.drawn = 0;
      this.drawnWidths = [];
      this.lastFrame = "";
      return;
    }
    // Nothing changed since the last draw (and the window is the same): no write, so nothing can flicker.
    const same = lines.join("\n");
    if (!force && this.drawn > 0 && same === this.lastFrame && this.rowsUp() === this.drawn) return;
    this.lastFrame = same;
    const up = this.rowsUp();
    let out = this.drawn > 0 ? `\x1b[${up}A` : "";
    out += lines.map((line) => `${line}\x1b[K`).join("\n") + "\n";
    // The board got shorter, or the window got narrower and the old lines took more rows: erase what is left below.
    if (this.drawn > lines.length || up > lines.length) out += "\x1b[J";
    // A visible cursor would blink at the end of the board and jump between its rows on every redraw.
    if (!this.cursorHidden)
      this.cursorHidden = hideCursor(this.stream, this.env, { erase: this.leave });
    this.stream.write(synchronized(out, this.env));
    this.drawn = lines.length;
    this.drawnWidths = lines.map(plainWidth);
  }

  /**
   * The last frame: every row, DONE and KEPT included, even when the board is taller than the console. The live redraws
   * keep only the running and failed rows there (so the cursor can reach the top); the record of what was fetched and
   * kept must not vanish with them. It is written once, after what was drawn is erased, and the console scrolls.
   */
  drawLast() {
    if (!this.tty || this.stopped) return;
    const lines = this.frame({ all: true });
    let out = this.drawn > 0 ? `\x1b[${this.rowsUp()}A\x1b[J` : "";
    if (lines.length) out += lines.map((line) => `${line}\x1b[K`).join("\n") + "\n";
    if (out) this.stream.write(synchronized(out, this.env));
    this.lastFrame = lines.join("\n");
    this.drawn = lines.length;
    this.drawnWidths = lines.map(plainWidth);
  }

  /** Leave the final state on screen and stop redrawing. */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.tty) this.drawLast();
    else this.logOverall();
    this.stopped = true;
    // The spinner of the step may come back at once: the flag that held it away goes with the board.
    clearBoardActive();
    showCursor(this.stream, this.leave);
    this.cursorHidden = false;
  }
}

/**
 * Print one finished row now: `reportDownloadDone({ id, state: "done", bytesTotal, seconds, sha: true })`. For scripts
 * that download without a board (fetch-file.cjs, ensure-electron.cjs, the pack stager). Coloured on a colour console
 * (NO_COLOR respected), plain text anywhere else; a log gets the same words.
 */
function reportDownloadDone(
  row,
  { stream = process.stdout, env = process.env, idWidth = 16 } = {},
) {
  const plain = renderRow({ state: "done", ...row }, idWidth, consoleWidth(env, stream));
  const lines = plain.split("\n");
  const colour = colourWanted(stream, env);
  const shown = lines.map((line, at) =>
    colour ? (at === 0 ? paint(line, row.state || "done") : dim(line)) : line,
  );
  stream.write(`${shown.join("\n")}\n`);
}

/* ------------------------------------------------------------------------------- the FRIDAYPROG line protocol */

const PROGRESS_TAG = "FRIDAYPROG";
const DONE_TAG = "FRIDAYDONE";
const PLAN_TAG = "FRIDAYPLAN";
/** The most rows one plan record carries (a phase is a handful; a damaged or hostile record is not drawn). */
const PLAN_MAX_ROWS = 200;
/** A field of a record: no tab, no line break, a bounded length. */
const field = (value, max = 120) =>
  String(value ?? "")
    .replace(/[\t\r\n]+/g, " ")
    .slice(0, max);
const wholeNumber = (value) => {
  const n = Math.round(finite(value, MAX_BYTES));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * One progress record of a download, as a line (no newline). `{ id, done, total, speedBps, phase, source, percent }`; a
 * size that is not known is 0 and a percent that is not known is empty. Pure.
 */
function encodeProgress({ id, done, total, speedBps, phase, source, percent } = {}) {
  const share = percent == null || percent === "" ? "" : String(Math.round(finite(percent, 100)));
  return [
    PROGRESS_TAG,
    field(id, 80),
    wholeNumber(done),
    wholeNumber(total),
    wholeNumber(speedBps),
    field(phase, 24) || "downloading",
    field(source, 40),
    share,
  ].join("\t");
}

/** The closing record of a download: the fields of `DownloadBoard.finish` as JSON. Pure. */
function encodeDone(id, fields = {}) {
  const keep = {};
  for (const key of [
    "ok",
    "note",
    "bytes",
    "seconds",
    "speed",
    "sha",
    "noDigest",
    "skipped",
    "present",
    "items",
    "kept",
  ]) {
    if (fields[key] !== undefined && fields[key] !== null) keep[key] = fields[key];
  }
  if (keep.ok === undefined) keep.ok = true;
  return `${DONE_TAG}\t${field(id, 80)}\t${JSON.stringify(keep).replace(/[\r\n]+/g, " ")}`;
}

/**
 * The plan of one phase as a line (no newline): `[{ id, approxBytes, present, onDisk, skipped }]` in the order the rows run.
 * Only those fields travel, each made safe; a row without an id is left out. An empty plan (`[]`) closes the phase: the
 * child's board stopped, so the host settles and closes its board even when a planned row never got a record. Pure.
 */
function encodePlan(planned = []) {
  const rows = [];
  const seen = new Set();
  for (const item of Array.isArray(planned) ? planned : []) {
    const id = field(item?.id, 80);
    // A row without an id, or a second row of the same id, is left out: the reader drops a whole plan that repeats one.
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const row = { id, approxBytes: wholeNumber(item.approxBytes) };
    for (const flag of ["present", "onDisk", "skipped"]) if (item[flag] === true) row[flag] = true;
    rows.push(row);
    if (rows.length >= PLAN_MAX_ROWS) break;
  }
  return `${PLAN_TAG}\t${JSON.stringify(rows).replace(/[\r\n]+/g, " ")}`;
}

/** The rows of a plan record, each checked: null when the record is damaged. Pure. */
function planRows(json) {
  let rows;
  try {
    rows = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(rows) || rows.length > PLAN_MAX_ROWS) return null;
  const out = [];
  const seen = new Set();
  for (const item of rows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const id = typeof item.id === "string" ? field(item.id, 80) : "";
    if (!id || seen.has(id)) return null;
    seen.add(id);
    out.push({
      id,
      approxBytes: wholeNumber(item.approxBytes),
      present: item.present === true,
      onDisk: item.onDisk === true,
      skipped: item.skipped === true,
    });
  }
  return out;
}

/**
 * A record read back: `{ type: "progress", id, event }` (the event in the board's own shape, ready for `update`) or
 * `{ type: "done", id, fields }` (ready for `finish`) or `{ type: "plan", rows }` (ready for `start`); null for any other
 * text and for a damaged record. Pure.
 */
function decodeProgress(line) {
  const text = String(line ?? "").replace(/\r?\n$/, "");
  if (text.startsWith(`${PROGRESS_TAG}\t`)) {
    const [, id, done, total, speed, phase, source, percent] = text.split("\t");
    if (!id) return null;
    for (const value of [done, total, speed])
      if (!/^\d{1,16}$/.test(String(value ?? ""))) return null;
    const bytesTotal = Number(total);
    const bytesDone = Number(done);
    const known =
      percent !== undefined && /^\d{1,3}$/.test(percent) ? Math.min(100, Number(percent)) : null;
    const progress =
      known !== null
        ? known
        : bytesTotal > 0
          ? Math.min(100, (bytesDone / bytesTotal) * 100)
          : null;
    return {
      type: "progress",
      id,
      event: {
        bytesDone,
        bytesTotal,
        progress,
        speedMbps: finite(Number(speed) / 1e6, MAX_SPEED_MBPS),
        source: source || "",
        phase: phase || "downloading",
        unknownTotal: bytesTotal === 0 && progress === null,
      },
    };
  }
  if (text.startsWith(`${DONE_TAG}\t`)) {
    const [, id, json] = text.split("\t");
    if (!id) return null;
    try {
      const fields = JSON.parse(json);
      return fields && typeof fields === "object" && !Array.isArray(fields)
        ? { type: "done", id, fields }
        : null;
    } catch {
      return null;
    }
  }
  if (text.startsWith(`${PLAN_TAG}\t`)) {
    const parts = text.split("\t");
    if (parts.length !== 2) return null;
    const rows = planRows(parts[1]);
    return rows ? { type: "plan", rows } : null;
  }
  return null;
}

/** True for a line that starts like a record (a tag and its tab), whole or damaged: it is never shown as text. */
const RECORD_HEAD = /^FRIDAY(?:PROG|DONE|PLAN)\t/;

/** True while the text could still become a record: a partial chunk of a line must not be shown as output. */
const mayBeRecord = (text) => {
  const head = String(text ?? "");
  if (!head) return false;
  return [PROGRESS_TAG, DONE_TAG, PLAN_TAG].some((tag) =>
    head.length < tag.length ? tag.startsWith(head) : head.startsWith(tag),
  );
};

/**
 * How a child draws its downloads. `protocol`: it runs under the live host (FRIDAY_LIVE_TTY=1) and its stdout is a pipe,
 * so it writes FRIDAYPROG lines and the host draws; `tty`: its own stdout is a console, it redraws in place; `log`: a pipe,
 * a file or CI, one line at each 25%. `FRIDAY_PROGRESS=lines` or `=log` forces the lines.
 */
function progressMode({ stream = process.stdout, env = process.env } = {}) {
  const forced = String(env.FRIDAY_PROGRESS || "").toLowerCase();
  if (forced === "log") return "log";
  if (stream && stream.isTTY) return forced === "lines" ? "protocol" : "tty";
  if (forced === "lines" || String(env.FRIDAY_LIVE_TTY || "") === "1") return "protocol";
  return "log";
}

/**
 * The writer of a protocol child: `plan(rows)` opens a phase (its board), `progress(id, event)` at most once a second for
 * each id (the first, a change of phase and the last always go), `done(id, fields)` the closing record. `event` is the board's shape (`bytesDone`, `bytesTotal`,
 * `speedMbps`, `phase`, `source`, `progress`) or the downloader's (`done`, `total`, `speedBps`). Never throws.
 */
function createProgressEmitter({ stream = process.stdout, now = Date.now, everyMs = 1000 } = {}) {
  const last = new Map();
  const send = (line) => {
    try {
      stream.write(`${line}\n`);
    } catch {
      /* a closed pipe only means no row */
    }
  };
  return {
    plan(planned = []) {
      send(encodePlan(planned));
    },
    progress(id, event = {}) {
      const at = now();
      const before = last.get(id);
      const phase = String(event.phase || "downloading");
      if (before && before.phase === phase && at - before.at < everyMs) return false;
      last.set(id, { at, phase });
      send(
        encodeProgress({
          id,
          done: event.bytesDone ?? event.done,
          total: event.bytesTotal ?? event.total,
          speedBps: event.speedBps ?? finite(event.speedMbps, MAX_SPEED_MBPS) * 1e6,
          phase,
          source: event.source,
          percent: event.progress ?? event.percent,
        }),
      );
      return true;
    },
    done(id, fields = {}) {
      last.delete(id);
      send(encodeDone(id, fields));
    },
  };
}

module.exports = {
  PROGRESS_TAG,
  DONE_TAG,
  PLAN_TAG,
  RECORD_HEAD,
  RowMeter,
  LogThrottle,
  encodeProgress,
  encodeDone,
  encodePlan,
  decodeProgress,
  mayBeRecord,
  progressMode,
  createProgressEmitter,
  DownloadBoard,
  renderRow,
  renderOverall,
  fromDownloadProgress,
  reportDownloadDone,
  averageSpeed,
  elapsed,
  mb,
  clock,
  speedText,
  smoothSpeed,
  paint,
  colourWanted,
};
