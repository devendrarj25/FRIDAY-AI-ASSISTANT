"use strict";
/**
 * The cause of a failed step, in one place.
 *
 *   firstCause(text)       the first line of a stderr text that names an error, never Node's closing `Node.js v26` line
 *   stepReasonEnv(file)    the environment that makes a step script (a Node child of Doctor) write its cause to `file`
 *
 * As a preload (`node --require scripts/step-reason.cjs`, set through NODE_OPTIONS by `stepReasonEnv`) it records the head
 * and the tail of what the script wrote to stderr, and when the script ends with a non-zero code or an uncaught exception it
 * writes the cause to FRIDAY_STEP_REASON_FILE, unless the script already wrote its own. Only the step itself is watched
 * (FRIDAY_STEP_REASON_DEPTH is raised for everything it starts), so a failure of a tool the step handled never becomes the
 * step's reason. A failed step then says `ReferenceError: Cannot access 'x' before initialization`, never `Node.js v26`.
 */

const fs = require("node:fs");
const path = require("node:path");

/** The text without terminal colour codes. */
const stripAnsi = (value) =>
  String(value ?? "").replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g"), "");

/** Node's own closing line, a stack frame, a source pointer or a caret line: never the cause of a failure. */
const NOISE_LINE =
  /^(?:Node\.js v\d[\w.-]*|at\s.*|[\^~\s]+|(?:file|node):\S+|\S+\.[cm]?[jt]s:\d+(?::\d+)?|\d+\s*[|>].*|\.\.\.)$/i;
const ERROR_LINE =
  /^(?:\w*Error\b|Error\b|AssertionError|ERR_[A-Z_]+|ERROR:|FAIL\b|\[FRIDAY\].*\b(?:FAIL|failed)\b)|\b(?:ENOENT|EACCES|EPERM|ENOTFOUND|ECONNRESET|ETIMEDOUT|ERR_[A-Z_]+)\b|\bCannot (?:access|find|read)\b/;

/**
 * The CAUSE of a failed child, from the head and tail of its stderr: the first line that names an error (a `ReferenceError`,
 * an `ENOENT`, `ERROR:`, `[FRIDAY] FAIL ...`) with Node's trailer (`Node.js v26`), stack frames and caret lines dropped,
 * else the last line that is not such noise. A child that died on an uncaught exception reads `crashed: <first error line>`.
 */
function firstCause(tail, { max = 200 } = {}) {
  const lines = stripAnsi(tail)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const real = lines.filter((line) => !NOISE_LINE.test(line));
  const named = real.find((line) => ERROR_LINE.test(line));
  const frames = lines.some((line) => /^at\s/.test(line));
  const trailer = lines.some((line) => /^Node\.js v\d/i.test(line));
  const pick = named || (real.length ? real[real.length - 1] : "");
  if (!pick) return "";
  const crashed = (frames || trailer) && /^\w*Error\b|^Error\b/.test(pick);
  const line = `${crashed ? "crashed: " : ""}${pick}`;
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

/** The environment a step needs so its cause lands in `file`: the preload, the file and the depth marker. */
function stepReasonEnv(file, env = process.env) {
  const preload = `--require "${__filename.replace(/\\/g, "/")}"`;
  const options = String(env.NODE_OPTIONS || "").trim();
  return {
    FRIDAY_STEP_REASON_FILE: file,
    FRIDAY_STEP_REASON_DEPTH: "0",
    NODE_OPTIONS: options.includes(preload) ? options : `${options} ${preload}`.trim(),
  };
}

/** Starts watching this process when Doctor asked for it (the preload). */
function watch(env = process.env, proc = process) {
  const file = String(env.FRIDAY_STEP_REASON_FILE || "");
  if (!file || String(env.FRIDAY_STEP_REASON_DEPTH || "") !== "0") return false;
  // Everything this step starts is one level deeper and is not watched.
  env.FRIDAY_STEP_REASON_DEPTH = "1";
  // The live-console host only runs the step: its own exit code is the step's, and it has no cause to add.
  if (/live-console\.cjs$/.test(String((proc.argv && proc.argv[1]) || ""))) {
    env.FRIDAY_STEP_REASON_DEPTH = "0";
    return false;
  }
  let head = "";
  let tail = "";
  const keep = (chunk) => {
    const part = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (head.length < 1024) head += part.slice(0, 1024 - head.length);
    tail = (tail + part).slice(-3072);
  };
  const write = proc.stderr.write.bind(proc.stderr);
  proc.stderr.write = (chunk, ...rest) => {
    try {
      keep(chunk);
    } catch {
      /* the text still reaches the console */
    }
    return write(chunk, ...rest);
  };
  const said = () => {
    try {
      return fs.readFileSync(file, "utf8").trim() !== "";
    } catch {
      return false;
    }
  };
  const put = (reason) => {
    if (!reason || said()) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, String(reason).replace(/\s+/g, " ").trim().slice(0, 300));
    } catch {
      /* the exit code still says it failed */
    }
  };
  proc.on("uncaughtExceptionMonitor", (error) => {
    const what = error && error.name ? `${error.name}: ${error.message}` : String(error);
    put(`crashed: ${what}`);
  });
  proc.on("exit", (code) => {
    if (code) put(firstCause(`${head}\n${tail}`));
  });
  return true;
}

module.exports = { firstCause, stepReasonEnv, stripAnsi, watch };

if (require.main !== module) watch();
