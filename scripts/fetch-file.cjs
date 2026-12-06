/**
 * One file over HTTPS with the live download row the other setup downloads use (scripts/download-board.cjs): the
 * solid coloured bar, the percent, `done/total` in MB, the speed and the time left on a real console, a plain line
 * every tenth in a log file. setup-windows.ps1 runs it for the installers it downloads once Node.js is there; the
 * file is checked by the caller (SHA-256 or publisher signature), never here. A connection that breaks keeps the
 * `.part` file and the next run continues it with a Range request (a 206 that starts at the right byte, else a clean
 * restart).
 *
 *   node scripts/fetch-file.cjs --url <https url> --out <file> [--label <name>] [--sha256 <hex>]
 *
 * With --sha256 the finished file is checked here (a mismatch removes it and exits 1) and the closing row says so:
 *   `<name>  ▬▬▬ 100%  <size> in <elapsed>  <speed> MB/s  sha256 ok`
 * Without it the closing row has the size, time and speed only, and never claims a check that did not happen.
 * `reportDownloadDone(row, { stream, env })` (scripts/download-board.cjs) prints the same closing row for any other
 * download; it is exported here for scripts that already load this file.
 *
 * Exit 0 = the file is complete at --out; 1 = failed (a cut connection keeps the .part file for the next run, any other failure leaves nothing); 2 = bad arguments; 3 = this machine
 * reaches the network through a proxy, which this script does not use, so the caller uses its own transports.
 * The row is written to stderr and stdout stays empty, so a PowerShell function that captures its output still shows
 * the bar. TLS stays fully on: only https is followed, redirects included.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");

const MAX_REDIRECTS = 10;
const CONNECT_MS = 20_000;
const IDLE_MS = 30_000;
// A file this small (a script, one module) is done before a progress row could be read: only the closing row is printed.
const SMALL_BYTES = 1024 ** 2;
// The longest name a row shows whole (the board shortens the middle of a longer one, never the end).
const NAME_WIDTH = 32;

/** One argument value after its flag, or "". */
function argValue(argv, flag) {
  const at = argv.indexOf(flag);
  return at >= 0 && argv[at + 1] ? String(argv[at + 1]) : "";
}

/** Every value of a flag that may repeat (`--alt <url> --alt <url>`). */
function argValues(argv, flag) {
  const out = [];
  argv.forEach((item, at) => {
    if (item === flag && argv[at + 1]) out.push(String(argv[at + 1]));
  });
  return out;
}

/** The next URL of a redirect: relative or absolute, https only. Null when it is not one this script may follow. */
function nextUrl(current, location) {
  try {
    const next = new URL(String(location), current);
    return next.protocol === "https:" ? next.toString() : null;
  } catch {
    return null;
  }
}

/** True when the environment names a proxy: those downloads belong to curl.exe and Invoke-WebRequest. */
function proxyConfigured(env = process.env) {
  return ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"].some((name) =>
    String(env[name] || "").trim(),
  );
}

/** An error that keeps the `.part` file: the connection broke, the bytes so far are good and a retry can continue. */
function interrupted(message) {
  return Object.assign(new Error(message), { keepPart: true });
}

/** One GET that follows redirects and hands the final 200 or 206 response to `onResponse`. */
function request(url, headers, onResponse, redirects = 0, signal = null) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": "FRIDAY-Setup", ...headers }, timeout: CONNECT_MS },
      (res) => {
        const status = Number(res.statusCode || 0);
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const next = nextUrl(url, res.headers.location);
          if (!next) return reject(new Error(`redirect to a URL that is not https`));
          if (redirects >= MAX_REDIRECTS) return reject(new Error("too many redirects"));
          return request(next, headers, onResponse, redirects + 1, signal).then(resolve, reject);
        }
        if (status !== 200 && status !== 206) {
          res.resume();
          return reject(Object.assign(new Error(`HTTP ${status}`), { status }));
        }
        res.setTimeout(IDLE_MS, () => req.destroy(interrupted("the connection went quiet")));
        return onResponse(res).then(resolve, reject);
      },
    );
    req.on("timeout", () => req.destroy(interrupted("connection timed out")));
    // The download engine's stall watchdog (or a stop) ends the request and keeps the bytes so far.
    signal?.addEventListener("abort", () => req.destroy(interrupted("the download was stopped")), {
      once: true,
    });
    req.on("error", (error) => reject(Object.assign(error, { keepPart: true })));
  });
}

/** Size of the bytes already kept in `part`, 0 when there are none. */
function keptBytes(part) {
  try {
    return fs.statSync(part).size;
  } catch {
    return 0;
  }
}

/** `start` and `total` of a `Content-Range: bytes 100-199/200` header, or null. */
function parseContentRange(value) {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(String(value || "").trim());
  return match ? { start: Number(match[1]), total: match[3] === "*" ? 0 : Number(match[3]) } : null;
}

/**
 * One try: continue after the `have` bytes already kept when there are any (a Range request), start over on a 200.
 * A 206 counts only when its range begins exactly at `have`; anything else asks for a clean restart.
 */
function attempt(url, part, have, onProgress, signal = null) {
  const headers = have > 0 ? { Range: `bytes=${have}-` } : {};
  return request(
    url,
    headers,
    (res) =>
      new Promise((resolve, reject) => {
        const status = Number(res.statusCode || 0);
        let done = 0;
        let total = 0;
        if (status === 206) {
          const range = parseContentRange(res.headers["content-range"]);
          if (have <= 0 || !range || range.start !== have) {
            res.resume();
            return reject(
              Object.assign(new Error("the server sent the wrong range"), { restart: true }),
            );
          }
          done = have;
          total = range.total || have + Number(res.headers["content-length"] || 0);
        } else {
          total = Number(res.headers["content-length"] || 0);
        }
        const sink = fs.createWriteStream(part, { flags: status === 206 ? "a" : "w" });
        const cut = (error) => sink.end(() => reject(error));
        res.on("data", (chunk) => {
          done += chunk.length;
          onProgress({ bytesDone: done, bytesTotal: total });
        });
        res.on("error", (error) => cut(Object.assign(error, { keepPart: true })));
        res.on("aborted", () => cut(interrupted("the connection was cut")));
        sink.on("error", reject);
        sink.on("finish", () => {
          if (total && done !== total) reject(new Error(`got ${done} of ${total} bytes`));
          else resolve(done);
        });
        res.pipe(sink);
      }),
    0,
    signal,
  );
}

/**
 * Download `url` to `out` (through `<out>.part`), calling `onProgress({ bytesDone, bytesTotal })`. A connection that
 * breaks leaves the `.part` file, and the next call asks only for the rest (Range); the caller still checks the whole
 * file's SHA-256 or signature. Any other failure leaves nothing behind.
 */
async function fetchFile(url, out, onProgress = () => {}, options = {}) {
  const part = `${out}.part`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  let have = keptBytes(part);
  if (have === 0) fs.rmSync(part, { force: true });
  try {
    for (let tries = 0; ; tries += 1) {
      try {
        await attempt(url, part, have, onProgress, options.signal || null);
        break;
      } catch (error) {
        const stale = have > 0 && (error.restart || error.status === 416);
        if (!stale || tries > 0) throw error;
        fs.rmSync(part, { force: true });
        have = 0;
      }
    }
    // The download engine checks the bytes and moves the part into place itself.
    if (options.keepPart) return fs.statSync(part).size;
    fs.rmSync(out, { force: true });
    fs.renameSync(part, out);
    return fs.statSync(out).size;
  } catch (error) {
    if (!(error && error.keepPart && keptBytes(part) > 0)) fs.rmSync(part, { force: true });
    throw error;
  }
}

/**
 * The row printer: a redrawn coloured row on a console, a plain line every tenth in a log. Called with
 * `state = "done"` (and `{ sha: true }` when the file's SHA-256 was checked) it prints the closing row: the size,
 * the time it took, the average speed of the bytes fetched in this run and `sha256 ok`. A file under 1 MB (the pinned
 * converter script is 23 KB) prints that closing row only, once, never a progress row per tenth.
 */
function makeReporter(label, stream = process.stderr, env = process.env, now = Date.now) {
  const board = require("./download-board.cjs");
  const { rollingSpeed } = require("./live-console.cjs");
  const tty = Boolean(stream && stream.isTTY);
  const colour = board.colourWanted(stream, env);
  const idWidth = Math.min(NAME_WIDTH, Math.max(8, label.length));
  const samples = [];
  let began = null;
  let firstBytes = 0;
  let lastDraw = 0;
  let lastTenth = -1;
  return (progress, state = "running", extra = {}) => {
    const at = now();
    if (began === null) {
      began = at;
      firstBytes = progress.bytesDone;
    }
    samples.push({ at, bytes: progress.bytesDone });
    while (samples.length > 40) samples.shift();
    const percent = progress.bytesTotal > 0 ? (100 * progress.bytesDone) / progress.bytesTotal : 0;
    if (state === "done") {
      const seconds = (at - began) / 1000;
      const bytes = progress.bytesTotal || progress.bytesDone;
      if (tty) stream.write("\r\x1b[K");
      board.reportDownloadDone(
        {
          id: label.slice(0, NAME_WIDTH),
          state: "done",
          bytesTotal: bytes,
          seconds,
          speed: board.averageSpeed(Math.max(0, progress.bytesDone - firstBytes), seconds),
          sha: Boolean(extra.sha),
        },
        { stream, env, idWidth },
      );
      return;
    }
    // A small file gets its closing row only: no 0%, 10% ... 100% lines for a few kilobytes, on a console or in a log.
    if (progress.bytesTotal > 0 && progress.bytesTotal < SMALL_BYTES) return;
    if (tty && at - lastDraw < 200) return;
    if (!tty && Math.floor(percent / 10) === lastTenth) return;
    lastDraw = at;
    lastTenth = Math.floor(percent / 10);
    const speed = rollingSpeed(samples, at) / 1024 ** 2;
    const left =
      speed > 0 && progress.bytesTotal > progress.bytesDone
        ? (progress.bytesTotal - progress.bytesDone) / 1024 ** 2 / speed
        : 0;
    const row = board.renderRow(
      {
        id: label.slice(0, NAME_WIDTH),
        state: "running",
        percent,
        bytesDone: progress.bytesDone,
        bytesTotal: progress.bytesTotal,
        speed,
        eta: left,
      },
      idWidth,
    );
    const shown = colour ? board.paint(row, "running") : row;
    stream.write(tty ? `\r${shown}\x1b[K` : `${shown}\n`);
  };
}

/**
 * The line for a failed download. On a console it first clears the live progress row (`\r` and erase-line, so the red
 * line does not land on the half-drawn bar) and is red; in a log it is the plain text and a newline.
 */
function failureText(text, stream = process.stderr, env = process.env) {
  const board = require("./download-board.cjs");
  const tty = Boolean(stream && stream.isTTY);
  const shown = tty && board.colourWanted(stream, env) ? `\x1b[31m${text}\x1b[0m` : text;
  return `${tty ? "\r\x1b[K" : ""}${shown}\n`;
}

/** The SHA-256 of a file, read in pieces (an installer can be gigabytes). */
function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * Many small files under one base URL with one closing row: `--bundle <json> --base-url <https prefix> --out-dir <dir>`.
 * The JSON is `{ "<relative path>": "<sha256>" }`; every file is fetched through the same engine and checked against its
 * own SHA-256, a file that already matches is skipped, and the first failure stops with exit 1 (nothing half-checked is
 * kept). Used for the pinned llama.cpp converter package, which is a folder of modules, not one file.
 */
function inside(target, folder) {
  const relative = path.relative(folder, target);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function bundle(argv) {
  const listFile = argValue(argv, "--bundle");
  const base = argValue(argv, "--base-url").replace(/\/+$/, "");
  const outDir = argValue(argv, "--out-dir");
  const label = argValue(argv, "--label") || path.basename(outDir || "bundle");
  let files = null;
  try {
    files = JSON.parse(fs.readFileSync(listFile, "utf8"));
  } catch {
    files = null;
  }
  const entries = files && typeof files === "object" ? Object.entries(files) : [];
  const safe = (rel) =>
    typeof rel === "string" &&
    rel !== "" &&
    !/[\\:]/.test(rel) &&
    !path.isAbsolute(rel) &&
    rel.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
    inside(path.resolve(outDir || "", ...rel.split("/")), path.resolve(outDir || ""));
  if (
    !/^https:\/\//i.test(base) ||
    !outDir ||
    !entries.length ||
    entries.some(([rel, sha]) => !safe(rel) || !/^[0-9a-f]{64}$/.test(String(sha)))
  ) {
    process.stderr.write(
      "usage: node scripts/fetch-file.cjs --bundle <json {path: sha256}> --base-url <https prefix> --out-dir <dir> [--label <name>]\n",
    );
    return 2;
  }
  if (proxyConfigured()) return 3;
  const report = makeReporter(label);
  let total = 0;
  let fetched = 0;
  for (const [rel, sha] of entries) {
    const out = path.resolve(outDir, ...rel.split("/"));
    try {
      if (fs.existsSync(out) && sha256File(out) === sha) {
        total += fs.statSync(out).size;
        continue;
      }
      fs.rmSync(out, { force: true });
      const result = await fetchVia(
        { url: `${base}/${rel}`, out, sha256: sha, id: `${label}/${rel}` },
        { onNotice: (line) => process.stderr.write(`[FRIDAY] ${label}: ${line}\n`) },
      );
      if (!result.ok) {
        fs.rmSync(out, { force: true });
        process.stderr.write(
          failureText(`[FRIDAY] ${label}: ${rel}: ${result.error || "download failed"}`),
        );
        return 1;
      }
      total += result.bytes;
      fetched += 1;
    } catch (error) {
      fs.rmSync(out, { force: true });
      process.stderr.write(
        failureText(`[FRIDAY] ${label}: ${rel}: ${String((error && error.message) || error)}`),
      );
      return 1;
    }
  }
  report({ bytesDone: total, bytesTotal: total }, "done", { sha: true });
  process.stderr.write(`[FRIDAY] ${label}: ${entries.length} files checked, ${fetched} fetched\n`);
  return 0;
}

async function main(argv) {
  if (argv.includes("--bundle")) return bundle(argv);
  const url = argValue(argv, "--url");
  const out = argValue(argv, "--out");
  const label = argValue(argv, "--label") || path.basename(out || "download");
  const expected = argValue(argv, "--sha256").toLowerCase();
  const alternates = argValues(argv, "--alt");
  if (
    !/^https:\/\//i.test(url) ||
    !out ||
    (expected && !/^[0-9a-f]{64}$/.test(expected)) ||
    alternates.some((alt) => !/^https:\/\//i.test(alt))
  ) {
    process.stderr.write(
      "usage: node scripts/fetch-file.cjs --url <https url> --out <file> [--label <name>] [--sha256 <64 hex>] [--alt <https mirror url>]...\n",
    );
    return 2;
  }
  if (proxyConfigured()) return 3;
  const report = makeReporter(label);
  let last = { bytesDone: 0, bytesTotal: 0 };
  try {
    const result = await fetchVia(
      { url, out: path.resolve(out), sha256: expected, alternates, id: label },
      {
        onProgress: (event) => {
          if (event.phase !== "downloading") return;
          last = { bytesDone: event.done, bytesTotal: event.total || 0 };
          report(last);
        },
        onNotice: (line) => process.stderr.write(`[FRIDAY] ${label}: ${line}\n`),
      },
    );
    if (!result.ok) {
      const hashFailed = result.triedSources.some((row) => row.outcome === "hash");
      process.stderr.write(
        failureText(
          hashFailed && result.triedSources.length === 1
            ? `[FRIDAY] ${label}: SHA-256 does not match; the file was removed`
            : `[FRIDAY] ${label}: ${result.error || "download failed"}`,
        ),
      );
      return 1;
    }
    report({ bytesDone: last.bytesDone || result.bytes, bytesTotal: result.bytes }, "done", {
      sha: result.sha256Ok,
    });
    return 0;
  } catch (error) {
    process.stderr.write(
      failureText(`[FRIDAY] ${label}: ${String((error && error.message) || error)}`),
    );
    return 1;
  }
}

/**
 * The file through the one download engine (electron/model-download.cjs `fetchWithFallback`) with this script's own
 * dependency-free https transport, so it works before the Node packages are installed. The URL setup-windows.ps1
 * chose is the official source (the ps1 picks it, so it is not held to the model allowlist); each `--alt` is a
 * mirror, used only with a pinned --sha256 and only on an allowlisted host. A cut connection keeps the `.part` for
 * the next run on the same host; a hash mismatch removes it.
 */
function fetchVia(
  { url, out, sha256 = "", alternates = [], id = "" },
  { onProgress, onNotice } = {},
) {
  const engine = require("./electron-module.cjs").load("model-download.cjs");
  return engine.fetchWithFallback(
    {
      id,
      sources: [
        { url, kind: "official" },
        ...alternates.map((alt) => ({ url: alt, kind: "mirror" })),
      ],
      sha256,
      destDir: path.dirname(out),
      fileName: path.basename(out),
      class: "installer",
      officialOffList: true,
      onProgress,
      onNotice,
    },
    {
      // The transport checks a resumed range itself (a 206 must start at the kept byte), and the SHA-256 decides.
      head: () => ({ ok: true, size: 0, etag: "", lastModified: "", selfValidating: true }),
      transfer: (ctx) =>
        fetchFile(ctx.url, ctx.dest, (p) => ctx.onBytes(p.bytesDone, p.bytesTotal), {
          keepPart: true,
          signal: ctx.signal,
        }),
    },
  );
}

module.exports = {
  fetchFile,
  fetchVia,
  bundle,
  argValues,
  nextUrl,
  proxyConfigured,
  makeReporter,
  failureText,
  reportDownloadDone: (...args) => require("./download-board.cjs").reportDownloadDone(...args),
  sha256File,
  main,
  argValue,
  parseContentRange,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
