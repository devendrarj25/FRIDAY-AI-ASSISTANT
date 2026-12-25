// FRIDAY · tools/media/av-studio · lib/run
//
// Runs one FFmpeg-family process (ffmpeg, ffprobe, yt-dlp) with an argument array: no shell, a hidden window, a
// time limit, a bounded output tail, and a polite stop. FFmpeg is stopped by writing `q` to its input, so the file
// it was writing is finished and playable; anything that does not stop in a few seconds is killed (the whole tree
// on Windows).

const { spawn, execFile } = require("node:child_process");

const TAIL = 64 * 1024;

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
    return;
  }
  try {
    child.kill("SIGKILL");
  } catch {
    /* already gone */
  }
}

/**
 * start(exe, args, opts) → { child, done: Promise<{ok, code, stdout, stderr, stopped, timedOut}>, stop(reason) }.
 * `opts.politeStop` writes `q` (FFmpeg) before killing; `opts.onLine` hears each stderr/stdout line.
 */
function start(
  exe,
  args,
  { cwd, timeoutMs = 10 * 60 * 1000, politeStop = false, onLine, spawnImpl = spawn } = {},
) {
  const child = spawnImpl(exe, args, {
    cwd,
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let stopped = false;
  let timedOut = false;
  let graceTimer = null;
  const keep = (buf, chunk) => (buf + chunk).slice(-TAIL);
  const lines = (chunk) => {
    if (typeof onLine !== "function") return;
    for (const line of String(chunk).split(/\r?\n|\r/)) if (line.trim()) onLine(line);
  };
  child.stdout?.on("data", (chunk) => {
    stdout = keep(stdout, String(chunk));
    lines(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = keep(stderr, String(chunk));
    lines(chunk);
  });
  const stop = (why = "stopped") => {
    if (child.exitCode !== null || stopped) return;
    stopped = why;
    if (politeStop) {
      try {
        child.stdin?.write("q\n");
      } catch {
        /* input closed */
      }
      graceTimer = setTimeout(() => killTree(child), 8000);
    } else killTree(child);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop("timeout");
  }, timeoutMs);
  const done = new Promise((resolve) => {
    child.on("error", (error) => {
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve({
        ok: false,
        code: null,
        stdout,
        stderr,
        error: String(error.message || error),
        stopped,
        timedOut,
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve({ ok: code === 0, code, stdout, stderr, stopped, timedOut });
    });
  });
  return { child, done, stop };
}

/** Run to the end and answer. */
async function run(exe, args, opts = {}) {
  return start(exe, args, opts).done;
}

/** The last meaningful lines of FFmpeg's stderr, for an error the owner can read. */
function errorTail(stderr, lines = 4) {
  return String(stderr || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(frame=|size=|Press \[q\]|\s*Stream mapping)/.test(line))
    .slice(-lines)
    .join(" ")
    .slice(0, 600);
}

module.exports = { start, run, errorTail, killTree };
