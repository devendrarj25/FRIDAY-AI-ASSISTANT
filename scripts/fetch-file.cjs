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
 * names a proxy this script cannot tunnel through (anything but an http:// address; an http:// proxy is used, through a
 * CONNECT tunnel with TLS checked end to end), so the caller uses its own transports.
 * The row is written to stderr and stdout stays empty, so a PowerShell function that captures its output still shows
 * the bar. TLS stays fully on: only https is followed, redirects included.
 */
"use strict";

// libuv writes files on a pool of 4 threads; a 16-connection download needs more, or the disk queue caps the speed.
// It must be set before the first file call, so it is the first thing this script does.
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = "16";
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const tls = require("node:tls");
const path = require("node:path");

const MAX_REDIRECTS = 10;
// A file is pulled as 8 MB ranges over up to 16 connections (a CDN that caps each connection leaves a fast line idle).
const CHUNK_BYTES = 8 * 1024 ** 2;
const POOL_CONNECTIONS = 16;
// Writes are made in big pieces, never the 16 KB default of a write stream.
const WRITE_BUFFER = 1024 ** 2;
const SAVE_TABLE_MS = 1500;
// The converter bundle is many small files: a few at once over the shared keep-alive agent, each asked again on a transient answer.
const BUNDLE_CONNECTIONS = 6;
const BUNDLE_TRIES = 4;
// The wait for the response headers: a CDN that redirects cold (Hugging Face to its xet bridge, a GitHub release to a signed
// objects address) can take longer than 20 s on a slow or high-latency line, and that is not a failed connection.
const CONNECT_MS = 45_000;
// A request that got no response at all (a connect timeout, a reset, a transient DNS answer) is made again this often.
const FIRST_BYTE_RETRIES = 2;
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

/** The proxy the environment names for this host: an http:// address, "" for none or when NO_PROXY lists the host. */
function proxyFor(host, env = process.env) {
  const raw = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
    .map((name) => String(env[name] || "").trim())
    .find(Boolean);
  if (!raw) return "";
  const skip = String(env.NO_PROXY || env.no_proxy || "")
    .split(",")
    .map((item) => item.trim().toLowerCase().replace(/^\./, ""))
    .filter(Boolean);
  const name = String(host || "").toLowerCase();
  if (skip.some((item) => item === "*" || name === item || name.endsWith(`.${item}`))) return "";
  return raw;
}

/** True when every proxy this environment names is one this script can tunnel through (http://host:port). */
function proxyUsable(env = process.env) {
  const named = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
    .map((name) => String(env[name] || "").trim())
    .filter(Boolean);
  return named.every((raw) => {
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
      return url.protocol === "http:" && Boolean(url.hostname);
    } catch {
      return false;
    }
  });
}

/** An https agent that reaches the server through an HTTP proxy's CONNECT tunnel, TLS verified end to end. */
class TunnelAgent extends https.Agent {
  constructor(proxy) {
    super({ keepAlive: true, maxSockets: 2 * POOL_CONNECTIONS, ...trust() });
    this.ca = trust().ca;
    this.proxy = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(proxy) ? proxy : `http://${proxy}`);
  }

  createConnection(options, callback) {
    const target = `${options.host || options.hostname}:${options.port || 443}`;
    const headers = { Host: target };
    if (this.proxy.username) {
      const login = `${decodeURIComponent(this.proxy.username)}:${decodeURIComponent(this.proxy.password)}`;
      headers["Proxy-Authorization"] = `Basic ${Buffer.from(login).toString("base64")}`;
    }
    const req = http.request({
      host: this.proxy.hostname,
      port: Number(this.proxy.port) || 80,
      method: "CONNECT",
      path: target,
      headers,
      timeout: CONNECT_MS,
    });
    req.once("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        callback(new Error(`the proxy refused the tunnel (HTTP ${res.statusCode})`));
        return;
      }
      const secure = tls.connect({
        socket,
        servername: options.servername || options.host || options.hostname,
        ...(this.ca ? { ca: this.ca } : {}),
      });
      callback(null, secure);
    });
    req.once("timeout", () => req.destroy(new Error("the proxy did not answer")));
    req.once("error", (error) => callback(error));
    req.end();
  }
}

/**
 * The roots this process trusts: Node's own plus the operating system's store (a company proxy or an antivirus that
 * inspects TLS has its root only there), read at run time with the same helper the app's own downloads use. `{}` keeps
 * Node's default.
 */
function trust() {
  try {
    return require("./electron-module.cjs").load("net-fetch.cjs").trustOptions();
  } catch {
    return {};
  }
}

// Connect options of every socket: 500 ms per address before the next is tried (IPv6 then IPv4, happy eyeballs).
const CONNECT_OPTIONS = { autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 500 };

const agents = new Map();
/** One keep-alive agent per route for the whole run, so the pool's chunks reuse their TLS connections. */
function sharedAgent(url = "") {
  if (typeof https.Agent !== "function") return undefined;
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    host = "";
  }
  const proxy = host ? proxyFor(host) : "";
  const key = proxy || "direct";
  if (!agents.has(key)) {
    try {
      agents.set(
        key,
        proxy
          ? new TunnelAgent(proxy)
          : new https.Agent({
              keepAlive: true,
              maxSockets: 2 * POOL_CONNECTIONS,
              ...CONNECT_OPTIONS,
              ...trust(),
            }),
      );
    } catch {
      return undefined;
    }
  }
  return agents.get(key);
}

/**
 * One GET that follows redirects and hands the final 200 or 206 response to `onResponse`. A try that failed before any
 * response arrived is repeated (FIRST_BYTE_RETRIES times, with a growing pause), so a slow first byte is not a failure;
 * once a response is being read the stall and resume logic of the caller takes over.
 */
async function request(url, headers, onResponse, redirects = 0, signal = null) {
  for (let tries = 0; ; tries += 1) {
    let responded = false;
    try {
      return await requestOnce(
        url,
        headers,
        (res, finalUrl) => {
          responded = true;
          return onResponse(res, finalUrl);
        },
        redirects,
        signal,
      );
    } catch (error) {
      const kind = require("./electron-module.cjs")
        .load("net-cause.cjs")
        .classifyNetworkError(error).kind;
      const early =
        !responded && !error.status && ["timeout", "reset", "dns", "network"].includes(kind);
      if (!early || tries >= FIRST_BYTE_RETRIES || signal?.aborted) throw error;
      await new Promise((resume) => setTimeout(resume, 400 * (tries + 1)));
    }
  }
}

function requestOnce(url, headers, onResponse, redirects = 0, signal = null) {
  return new Promise((resolve, reject) => {
    // Once a response is being read, its reader decides the outcome: it settles only after the bytes it took are on the
    // disk. A request error then ends the response with that cause instead of settling here first (a pool that settled
    // early closed its file and saved a range table that claimed bytes still waiting to be written: a corrupt resume).
    let reading = null;
    const req = https.get(
      url,
      {
        headers: { "User-Agent": "FRIDAY-Setup", "Accept-Encoding": "identity", ...headers },
        timeout: CONNECT_MS,
        agent: sharedAgent(url),
      },
      (res) => {
        const status = Number(res.statusCode || 0);
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const next = nextUrl(url, res.headers.location);
          if (!next) return reject(new Error(`redirect to a URL that is not https`));
          if (redirects >= MAX_REDIRECTS) return reject(new Error("too many redirects"));
          return requestOnce(next, headers, onResponse, redirects + 1, signal).then(
            resolve,
            reject,
          );
        }
        if (status !== 200 && status !== 206) {
          res.resume();
          return reject(Object.assign(new Error(`HTTP ${status}`), { status }));
        }
        res.setTimeout(IDLE_MS, () => req.destroy(interrupted("the connection went quiet")));
        reading = res;
        return onResponse(res, url).then(resolve, reject);
      },
    );
    req.on("timeout", () => req.destroy(interrupted("connection timed out")));
    // The download engine's stall watchdog (or a stop) ends the request and keeps the bytes so far.
    signal?.addEventListener("abort", () => req.destroy(interrupted("the download was stopped")), {
      once: true,
    });
    req.on("error", (error) => {
      const cause = Object.assign(error, { keepPart: true });
      if (!reading) return reject(cause);
      if (reading.complete || reading.destroyed) return;
      // A reader with no error handler would turn the destroy into an uncaught error: it is settled here instead.
      if (reading.listenerCount("error") > 0) reading.destroy(cause);
      else {
        reading.destroy();
        reject(cause);
      }
    });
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
 * Write a 200 or 206 response into `part`: appended after the `have` bytes already kept on a 206 that begins exactly at
 * `have`, from scratch on a 200. A 206 anywhere else asks for a clean restart.
 */
function streamResponse(res, part, have, onProgress) {
  return new Promise((resolve, reject) => {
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
    const sink = fs.createWriteStream(part, {
      flags: status === 206 ? "a" : "w",
      highWaterMark: WRITE_BUFFER,
    });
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
  });
}

/** One try: continue after the `have` bytes already kept when there are any (a Range request), start over on a 200. */
function attempt(url, part, have, onProgress, signal = null) {
  const headers = have > 0 ? { Range: `bytes=${have}-` } : {};
  return request(url, headers, (res) => streamResponse(res, part, have, onProgress), 0, signal);
}

/** The range table a pool leaves beside its part (the same file the download engine clears with the part). */
function readTable(file, total) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    const rows = Array.isArray(saved && saved.segments) ? saved.segments : [];
    const ok =
      saved.total === total &&
      rows.length > 0 &&
      rows.every(
        (r) =>
          Number.isInteger(r.start) &&
          Number.isInteger(r.end) &&
          Number.isInteger(r.got) &&
          r.start <= r.end &&
          r.got >= 0 &&
          r.got <= r.end - r.start + 1,
      );
    return ok ? rows.map((r) => ({ start: r.start, end: r.end, got: r.got })) : null;
  } catch {
    return null;
  }
}

/** The file as chunks of CHUNK_BYTES; the first is the one the opening request asks for. */
function planChunks(total) {
  const rows = [];
  for (let start = 0; start < total; start += CHUNK_BYTES) {
    rows.push({ start, end: Math.min(total - 1, start + CHUNK_BYTES - 1), got: 0 });
  }
  return rows;
}

/**
 * Write one ranged response into the part at its own offset (positional writes, so chunks need no order). The socket
 * is paused while more than WRITE_BUFFER bytes wait for the disk, and read again when they are written. `want` is the
 * number of bytes this response must carry; fewer is a cut connection.
 */
function pipeRange(res, fd, row, want, onBytes, clock = Date.now) {
  return new Promise((resolve, reject) => {
    let pending = 0;
    let received = 0;
    let writing = Promise.resolve();
    let failed = false;
    // The pieces of one socket are gathered into WRITE_BUFFER writes (a socket hands out 16 KB records: one write each
    // would flood the disk threads). The row counter moves when a gathered piece is queued, so a retry asks only for
    // what was really written; a cut connection still writes what it had gathered.
    let gathered = [];
    let gatheredBytes = 0;
    let lastFlush = clock();
    const fail = (error) => {
      if (failed) return;
      failed = true;
      res.destroy();
      reject(error);
    };
    const flush = () => {
      if (!gatheredBytes) return;
      const buffer = gathered.length === 1 ? gathered[0] : Buffer.concat(gathered, gatheredBytes);
      gathered = [];
      gatheredBytes = 0;
      lastFlush = clock();
      const at = row.start + row.got;
      row.got += buffer.length;
      onBytes(buffer.length);
      writing = writing.then(
        () =>
          new Promise((done) => {
            fs.write(fd, buffer, 0, buffer.length, at, (error) => {
              pending -= buffer.length;
              // What is on the disk: the range table records only this (a run killed mid-write resumes cleanly).
              if (!error && Number.isInteger(row.written)) row.written += buffer.length;
              if (error) fail(error);
              else if (pending <= WRITE_BUFFER) res.resume();
              done();
            });
          }),
      );
    };
    res.on("data", (chunk) => {
      if (failed) return;
      pending += chunk.length;
      received += chunk.length;
      gathered.push(chunk);
      gatheredBytes += chunk.length;
      // A full piece goes out at once; a slow line also flushes every 250 ms so its progress and disk stay current.
      if (gatheredBytes >= WRITE_BUFFER || clock() - lastFlush >= 250) flush();
      if (pending > WRITE_BUFFER * 4) res.pause();
    });
    // A cut connection first writes what it had gathered (the file closes right after the failure is reported).
    const cutAfterWrites = (error) => {
      flush();
      writing.then(() => fail(error));
    };
    res.on("error", (error) => cutAfterWrites(Object.assign(error, { keepPart: true })));
    res.on("aborted", () => cutAfterWrites(interrupted("the connection was cut")));
    let ended = false;
    // A response closed with no end and no error (its request was destroyed) is a cut too, so this always settles.
    res.on("close", () => {
      if (!ended) cutAfterWrites(interrupted("the connection was cut"));
    });
    res.on("end", () => {
      ended = true;
      flush();
      writing.then(() => {
        if (failed) return;
        if (want && received < want) fail(interrupted("the connection ended early"));
        else resolve();
      });
    });
  });
}

/** True while the chunk still misses bytes. */
const open = (row) => row.got < row.end - row.start + 1;

/**
 * The parallel path. The first request asks for the first 8 MB with a Range header: a 200 answer means the server does
 * not do ranges (its body is read as one stream); a 206 gives the total, and the chunks are then taken by up to
 * `connections` workers at once, each writing at its own offset while the first chunk is still arriving. The range
 * table (`<part>.json`) records what each chunk holds, so a cut run continues where it stopped.
 * Resolves `{ mode: "plain" }` (read as one stream), `{ mode: "pool" }` (part complete) or `{ mode: "unranged" }`
 * (the answer was not usable: the caller falls back to the single stream).
 */
async function pooled(url, part, onProgress, options) {
  const table = `${part}.json`;
  const link = new AbortController();
  const stop = () => link.abort();
  options.signal?.addEventListener("abort", stop, { once: true });
  let fd = null;
  let rows = null;
  let total = 0;
  let live = url;
  let lastSave = 0;
  const sum = () => rows.reduce((n, r) => n + r.got, 0);
  const save = () => {
    try {
      const segments = rows.map((r) => ({
        start: r.start,
        end: r.end,
        got: Number.isInteger(r.written) ? r.written : r.got,
      }));
      fs.writeFileSync(table, JSON.stringify({ total, segments }));
    } catch {
      /* the table only allows a later resume */
    }
  };
  const bytes = () => {
    onProgress({ bytesDone: sum(), bytesTotal: total });
    const at = Date.now();
    if (at - lastSave >= SAVE_TABLE_MS) {
      lastSave = at;
      save();
    }
  };
  const jobs = [];
  let covered = null; // the chunk the opening response is writing
  let failure = null;
  const note = (error) => {
    failure = failure || error;
    link.abort();
  };
  try {
    const first = await request(
      url,
      { Range: `bytes=0-${CHUNK_BYTES - 1}` },
      async (res, finalUrl) => {
        if (Number(res.statusCode) !== 206) {
          await streamResponse(res, part, 0, onProgress);
          return "plain";
        }
        const range = parseContentRange(res.headers["content-range"]);
        if (!range || range.start !== 0 || !range.total) {
          res.destroy();
          return "unranged";
        }
        total = range.total;
        live = finalUrl;
        rows = readTable(table, total) || planChunks(total);
        for (const r of rows) r.written = r.got;
        fs.mkdirSync(path.dirname(part), { recursive: true });
        fd = fs.openSync(part, fs.existsSync(part) ? "r+" : "w+");
        fs.ftruncateSync(fd, total);
        const head = rows[0];
        if (head.got === 0) {
          const want = Number(res.headers["content-length"] || 0);
          // The first answer is chunk 0 itself: it arrives while the workers already take the other chunks.
          covered = head;
          jobs.push(pipeRange(res, fd, head, want, bytes).catch(note));
        } else res.destroy();
        return "ranged";
      },
      0,
      link.signal,
    );
    if (first !== "ranged") return first === "plain" ? "plain" : "unranged";
    save();
    // Chunk 0 is being written by the first response; it joins the queue again only if more of it is missing then.
    const queue = rows.filter((r) => r !== covered && open(r));
    const worker = async () => {
      for (;;) {
        const row = queue.shift();
        if (!row || failure) return;
        for (let tries = 0; ; tries += 1) {
          try {
            await request(
              live,
              { Range: `bytes=${row.start + row.got}-${row.end}` },
              async (res) => {
                const range = parseContentRange(res.headers["content-range"]);
                if (
                  Number(res.statusCode) !== 206 ||
                  !range ||
                  range.start !== row.start + row.got
                ) {
                  res.destroy();
                  throw Object.assign(new Error("the server sent the wrong range"), {
                    rangeless: true,
                  });
                }
                await pipeRange(res, fd, row, row.end - row.start + 1 - row.got, bytes);
              },
              0,
              link.signal,
            );
            break;
          } catch (error) {
            if (link.signal.aborted || error.rangeless) throw error;
            const client = error.status >= 400 && error.status < 500 && error.status !== 429;
            if (client && live !== url && tries === 0) {
              live = url; // a signed address may have expired: ask the first one again
              continue;
            }
            if (client || tries >= 3) throw error;
            await new Promise((resume) => setTimeout(resume, 200 * (tries + 1)));
          }
        }
      }
    };
    const count = Math.max(1, Math.min(options.connections || POOL_CONNECTIONS, queue.length || 1));
    await Promise.all([...jobs, ...Array.from({ length: count }, () => worker().catch(note))]);
    if (failure) {
      if (options.signal?.aborted) throw interrupted("the download was stopped");
      throw Object.assign(failure, { keepPart: !failure.rangeless });
    }
    onProgress({ bytesDone: total, bytesTotal: total });
    return "pool";
  } finally {
    options.signal?.removeEventListener("abort", stop);
    if (fd !== null) fs.closeSync(fd);
    if (rows && sum() < total) save();
    else if (rows) fs.rmSync(table, { force: true });
  }
}

/**
 * The run's own byte counter (electron/run-bytes.cjs) for one file: only while a setup run has an id (FRIDAY_RUN_ID), it
 * adds the bytes that crossed the network now, never the bytes a kept part already had (`resumedFrom`; null = the first
 * report of a pool part says, because a pool part is sparse). Returns the progress function to call and `finish()`, which
 * records the file as a speed sample of the line. It never throws and never changes what `onProgress` gets.
 */
function runCounted(id, resumedFrom, onProgress) {
  let count = null;
  let began = Date.now();
  const pass = (event) => {
    try {
      if (!count) {
        began = Date.now();
        count = require("./electron-module.cjs")
          .load("run-bytes.cjs")
          .forRun(
            "fetch-file",
            resumedFrom === null ? Number(event?.bytesDone) || 0 : resumedFrom,
            process.env.FRIDAY_ROOT || "",
          );
      }
      count.update(event?.bytesDone);
    } catch {
      /* a counter that fails only means a smaller number */
    }
    onProgress(event);
  };
  return {
    progress: pass,
    finish() {
      try {
        if (count) count.finish({ id, seconds: (Date.now() - began) / 1000 });
      } catch {
        /* see above */
      }
    },
  };
}

/**
 * Download `url` to `out` (through `<out>.part`), calling `onProgress({ bytesDone, bytesTotal })`. A connection that
 * breaks leaves the `.part` file, and the next call asks only for the rest (Range); the caller still checks the whole
 * file's SHA-256 or signature. Any other failure leaves nothing behind.
 */
async function fetchFile(url, out, onProgress = () => {}, options = {}) {
  const part = `${out}.part`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const table = `${part}.json`;
  let have = keptBytes(part);
  // A part with a range table belongs to the pool; a part without one continues as one stream (and the reverse).
  const poolPart = fs.existsSync(table);
  const counted = runCounted(path.basename(out), poolPart ? null : have, onProgress);
  onProgress = counted.progress;
  const usePool = options.parallel === true && !options.noRange && (have === 0 || poolPart);
  if (have === 0 || (poolPart && !usePool)) {
    fs.rmSync(part, { force: true });
    fs.rmSync(table, { force: true });
    have = 0;
  }
  try {
    if (usePool) {
      const mode = await pooled(url, part, onProgress, options);
      if (mode === "unranged") options.onNoRange?.();
      if (mode !== "unranged") have = -1;
      else {
        fs.rmSync(part, { force: true });
        fs.rmSync(table, { force: true });
        have = 0;
      }
    }
    for (let tries = 0; have >= 0; tries += 1) {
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
    if (options.keepPart) {
      counted.finish();
      return fs.statSync(part).size;
    }
    fs.rmSync(out, { force: true });
    fs.renameSync(part, out);
    counted.finish();
    return fs.statSync(out).size;
  } catch (error) {
    if (!(error && error.keepPart && keptBytes(part) > 0)) {
      fs.rmSync(part, { force: true });
      fs.rmSync(table, { force: true });
    }
    throw error;
  }
}

/**
 * The stream the live rows draw on: stderr on a console; stdout when only stdout is one (Doctor pipes a repair's
 * stderr to keep its tail for the failure cause, so a download there would otherwise fall back to `#` log rows and a
 * new line per update); stderr in a log or when both are pipes. Failure lines always go to stderr (failLine).
 */
function drawStream(proc = process) {
  if (proc.stderr && proc.stderr.isTTY) return proc.stderr;
  if (proc.stdout && proc.stdout.isTTY) return proc.stdout;
  return proc.stderr;
}

/**
 * A failure line on stderr, where a caller (Doctor's repair engine) reads the cause. When the live rows draw on another
 * console (drawStream is stdout), the open row there is erased first, so the next line does not land on a half-drawn bar.
 */
function failLine(text, proc = process, env = process.env) {
  const draw = drawStream(proc);
  if (draw && draw !== proc.stderr && draw.isTTY) {
    draw.write("\r\x1b[K");
    require("./console-probe.cjs").showCursor(draw);
  }
  proc.stderr.write(failureText(text, proc.stderr, env));
}

/**
 * The row printer: a redrawn coloured row on a console, a plain line every tenth in a log. Called with
 * `state = "done"` (and `{ sha: true }` when the file's SHA-256 was checked) it prints the closing row: the size,
 * the time it took, the average speed of the bytes fetched in this run and `sha256 ok`. A file under 1 MB (the pinned
 * converter script is 23 KB) prints that closing row only, once, never a progress row per quarter.
 */
function makeReporter(
  label,
  stream = drawStream(),
  env = process.env,
  now = Date.now,
  kept = null,
) {
  const board = require("./download-board.cjs");
  const { rollingSpeed } = require("./live-console.cjs");
  const { hideCursor, showCursor } = require("./console-probe.cjs");
  const { consoleWidth, fit: fitText, shortId } = require("./console-table.cjs");
  const tty = Boolean(stream && stream.isTTY);
  const colour = board.colourWanted(stream, env);
  const idWidth = Math.min(NAME_WIDTH, Math.max(8, label.length));
  const samples = [];
  let began = null;
  let firstBytes = 0;
  let lastDraw = 0;
  // A log (no cursor) gets a row at each 25% and one a minute while bytes arrive, never one per percent.
  const throttle = new board.LogThrottle();
  let shownSpeed = 0;
  let lastText = "";
  return (progress, state = "running", extra = {}) => {
    const at = now();
    if (began === null) {
      began = at;
      // The bytes of an earlier run are the part's size at the start (a fresh file has none, however fast the first event);
      // a caller that cannot tell takes the first event's count.
      firstBytes = kept === null ? progress.bytesDone : kept;
    }
    samples.push({ at, bytes: progress.bytesDone });
    // Samples are kept by time (about six seconds), not by count: a fast download reports many times a second.
    while (samples.length > 600 || (samples.length > 2 && at - samples[0].at > 6000))
      samples.shift();
    const percent = progress.bytesTotal > 0 ? (100 * progress.bytesDone) / progress.bytesTotal : 0;
    // A bundle of many small files has no total to draw a bar against (a row stuck at 0% says nothing): it only keeps
    // the clock for the closing row.
    if (state === "quiet") return;
    if (state === "done") {
      const seconds = (at - began) / 1000;
      const bytes = progress.bytesTotal || progress.bytesDone;
      if (tty) stream.write("\r\x1b[K");
      showCursor(stream);
      board.reportDownloadDone(
        {
          id: shortId(label, NAME_WIDTH),
          state: "done",
          bytesTotal: bytes,
          seconds,
          // Time and speed are of THIS run's bytes; a resumed file also says how much was already on disk.
          speed: board.averageSpeed(Math.max(0, progress.bytesDone - firstBytes), seconds),
          ...(firstBytes > 0 ? { kept: firstBytes } : {}),
          sha: Boolean(extra.sha),
        },
        { stream, env, idWidth },
      );
      return;
    }
    // A small file gets its closing row only: no 0%, 10% ... 100% lines for a few kilobytes, on a console or in a log.
    if (progress.bytesTotal > 0 && progress.bytesTotal < SMALL_BYTES) return;
    // The closing row is the only one at 100% (no bar twice at 100%).
    if (tty && at - lastDraw < 200) return;
    if (!tty && (percent >= 100 || !throttle.should(percent, progress.bytesDone, at))) return;
    lastDraw = at;
    // MB/s of 1,000,000 bytes, the unit of every size and of the closing row (a MiB divisor read 4.9% low), smoothed.
    shownSpeed = board.smoothSpeed(shownSpeed, rollingSpeed(samples, at) / 1e6);
    const speed = shownSpeed;
    const left =
      speed > 0 && progress.bytesTotal > progress.bytesDone
        ? (progress.bytesTotal - progress.bytesDone) / 1e6 / speed
        : 0;
    const row = board.renderRow(
      {
        id: shortId(label, NAME_WIDTH),
        state: "running",
        percent,
        bytesDone: progress.bytesDone,
        bytesTotal: progress.bytesTotal,
        speed,
        eta: left,
      },
      idWidth,
      // Sized to the console, live or in a log: the same 12-cell row as every other step. A live row is also cut to the
      // console, because a row that wraps leaves a stale copy of its first half on every redraw.
      consoleWidth(env, stream),
    );
    if (!tty) {
      if (row === lastText) return;
      lastText = row;
      stream.write(`${colour ? board.paint(row, "running") : row}\n`);
      return;
    }
    const cut = fitText(row.split("\n")[0], consoleWidth(env, stream) - 1, { ellipsis: "" });
    hideCursor(stream, env);
    // A live row owns this console line: a plain "still working" ticker of the step holds back, as for a board.
    require("./electron-module.cjs").load("activity.cjs").markBoardActive();
    stream.write(`\r${colour ? board.paint(cut, "running") : cut}\x1b[K`);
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
  if (proxyConfigured() && !proxyUsable()) return 3;
  const report = makeReporter(label);
  let finished = 0; // bytes of the files that are complete
  let fetched = 0;
  let checked = 0;
  const live = new Map(); // bytes of the files still arriving
  const draw = () => {
    let moving = 0;
    for (const bytes of live.values()) moving += bytes;
    report({ bytesDone: finished + moving, bytesTotal: 0 }, "quiet");
  };
  let failure = null;
  const queue = entries.slice();
  // A transient answer (429 from raw.githubusercontent.com after many quick requests, a 5xx, a reset) is asked again
  // with a growing pause; a hash mismatch or a 404 is final at once.
  const one = async ([rel, sha]) => {
    const out = path.resolve(outDir, ...rel.split("/"));
    if (fs.existsSync(out) && sha256File(out) === sha) {
      finished += fs.statSync(out).size;
      checked += 1;
      return;
    }
    for (let tries = 0; ; tries += 1) {
      fs.rmSync(out, { force: true });
      const id = `${label}/${rel}`;
      let result;
      try {
        result = await fetchVia(
          { url: `${base}/${rel}`, out, sha256: sha, id },
          {
            onProgress: (event) => {
              if (event.phase !== "downloading") return;
              live.set(rel, event.done || 0);
              draw();
            },
            onNotice: () => {},
          },
        );
      } catch (error) {
        result = { ok: false, error: String((error && error.message) || error), triedSources: [] };
      }
      live.delete(rel);
      if (result.ok) {
        finished += result.bytes;
        fetched += 1;
        checked += 1;
        draw();
        return;
      }
      fs.rmSync(out, { force: true });
      const text = String(result.error || "download failed");
      const kind = require("./electron-module.cjs")
        .load("net-cause.cjs")
        .classifyNetworkError(text).kind;
      const transient = ["rate", "server", "timeout", "reset", "network", "dns"].includes(kind);
      const hash = (result.triedSources || []).some((row) => row.outcome === "hash");
      if (!transient || hash || tries >= BUNDLE_TRIES - 1) {
        throw new Error(`${rel}: ${text}`);
      }
      await new Promise((resume) => setTimeout(resume, 500 * 2 ** tries));
    }
  };
  const worker = async () => {
    while (queue.length && !failure) {
      try {
        await one(queue.shift());
      } catch (error) {
        failure = failure || error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(BUNDLE_CONNECTIONS, entries.length) }, worker));
  if (failure) {
    failLine(`[FRIDAY] ${label}: ${String(failure.message || failure)}`);
    return 1;
  }
  const total = finished;
  report({ bytesDone: total, bytesTotal: total }, "done", { sha: true });
  drawStream().write(`[FRIDAY] ${label}: ${checked} files checked, ${fetched} fetched\n`);
  return 0;
}

async function main(argv) {
  // A direct run has none of what setup-windows.ps1 exports: the Windows store's roots and the Windows proxy.
  await require("./net-env.cjs").prepareNetworkEnv();
  if (argv.includes("--bundle")) return bundle(argv);
  if (argv.includes("--files")) return files(argv);
  if (argv.includes("--lock-wheels")) return lockWheels(argv);
  if (argv.includes("--wheel-plan")) return wheelPlan(argv);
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
  if (proxyConfigured() && !proxyUsable()) return 3;
  // A plain part is the bytes already on disk; a pool part (it has a range table) is sparse, so its first report says.
  const partFile = `${path.resolve(out)}.part`;
  const report = makeReporter(
    label,
    drawStream(),
    process.env,
    Date.now,
    fs.existsSync(`${partFile}.json`) ? null : keptBytes(partFile),
  );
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
        onNotice: (line) => drawStream().write(`[FRIDAY] ${label}: ${line}\n`),
      },
    );
    if (!result.ok) {
      const hashFailed = result.triedSources.some((row) => row.outcome === "hash");
      failLine(
        hashFailed && result.triedSources.length === 1
          ? `[FRIDAY] ${label}: SHA-256 does not match; the file was removed`
          : `[FRIDAY] ${label}: ${result.error || "download failed"}`,
      );
      return 1;
    }
    report({ bytesDone: last.bytesDone || result.bytes, bytesTotal: result.bytes }, "done", {
      sha: result.sha256Ok,
    });
    return 0;
  } catch (error) {
    failLine(`[FRIDAY] ${label}: ${String((error && error.message) || error)}`);
    return 1;
  }
}

/**
 * Several large files, each pulled through the parallel pool with its own live row: `--files <json>` where the JSON is
 * `[{ "url": "<https url>", "out": "<file>", "sha256": "<hex>", "label": "<name>" }]`. A file that already matches its
 * SHA-256 is skipped; every other file is fetched and checked. The first failure stops with exit 1. Used for the wheels
 * of pinned installs (torch and CUDA wheels are single files of gigabytes: one pip or uv stream per wheel is slow).
 */
async function files(argv) {
  let list = null;
  try {
    list = JSON.parse(fs.readFileSync(argValue(argv, "--files"), "utf8"));
  } catch {
    list = null;
  }
  const rows = Array.isArray(list) ? list : [];
  if (
    !rows.length ||
    rows.some(
      (row) =>
        !row ||
        !/^https:\/\//i.test(String(row.url || "")) ||
        !row.out ||
        !/^[0-9a-f]{64}$/.test(String(row.sha256 || "")),
    )
  ) {
    process.stderr.write(
      "usage: node scripts/fetch-file.cjs --files <json [{url, out, sha256, label}]>\n",
    );
    return 2;
  }
  if (proxyConfigured() && !proxyUsable()) return 3;
  return fetchList(rows);
}

/**
 * How many files are fetched at once, from this PC: a 4-core PC with 6 GB takes two, an 8-core PC with 12 GB three, a smaller
 * one a single file (each file already runs over up to 16 connections). `FRIDAY_DOWNLOAD_FILES` (1 to 6) sets it by hand.
 */
function downloadSlots(
  env = process.env,
  hw = { cpus: require("node:os").cpus().length, memGb: require("node:os").totalmem() / 1024 ** 3 },
) {
  const asked = Number(env.FRIDAY_DOWNLOAD_FILES);
  if (Number.isInteger(asked) && asked >= 1) return Math.min(6, asked);
  if (hw.cpus >= 8 && hw.memGb >= 12) return 3;
  if (hw.cpus >= 4 && hw.memGb >= 6) return 2;
  return 1;
}

/** Notices already said in this run: the same one is never printed twice. */
const noticed = new Set();

/**
 * One file of a list through the pool. Returns 0 when it is on disk and checked, else 1 after the failure was reported.
 * `report(progress, state, extra)` is the row of one file alone; `board` (several files at once) takes its place. With
 * `failures` (the board draws on a stream other than stderr) a failed row's cause line is also kept there, for fetchList
 * to write to stderr once the board has closed.
 */
async function fetchRow(row, { board = null, failures = null } = {}) {
  const out = path.resolve(row.out);
  const label = String(row.label || path.basename(out));
  const samples = [];
  let shown = 0;
  try {
    if (fs.existsSync(out) && sha256File(out) === row.sha256) {
      board?.finish(label, { ok: true, present: true, bytes: fs.statSync(out).size });
      return 0;
    }
    const report = board ? null : makeReporter(label);
    let last = { bytesDone: 0, bytesTotal: 0 };
    const result = await fetchVia(
      { url: row.url, out, sha256: row.sha256, id: label },
      {
        onProgress: (event) => {
          if (event.phase !== "downloading") return;
          last = { bytesDone: event.done, bytesTotal: event.total || 0 };
          if (!board) return report(last);
          const at = Date.now();
          samples.push({ at, bytes: event.done });
          while (samples.length > 2 && at - samples[0].at > 6000) samples.shift();
          const { rollingSpeed } = require("./live-console.cjs");
          shown = require("./download-board.cjs").smoothSpeed(
            shown,
            rollingSpeed(samples, at) / 1e6,
          );
          board.update(label, { ...event, speedBps: shown * 1e6 });
        },
        onNotice: (line) => {
          const text = `[FRIDAY] ${label}: ${line}`;
          // The same notice is said once, whatever file or source asked.
          if (noticed.has(text)) return;
          noticed.add(text);
          if (board) board.say(text);
          else drawStream().write(`${text}\n`);
        },
      },
    );
    if (!result.ok) {
      fs.rmSync(out, { force: true });
      const why = result.error || "download failed";
      if (board) {
        board.finish(label, { ok: false, note: why });
        failures?.push(`[FRIDAY] ${label}: ${why}`);
      } else failLine(`[FRIDAY] ${label}: ${why}`);
      return 1;
    }
    if (board) board.finish(label, { ok: true, bytes: result.bytes, sha: result.sha256Ok });
    else
      report({ bytesDone: last.bytesDone || result.bytes, bytesTotal: result.bytes }, "done", {
        sha: result.sha256Ok,
      });
    return 0;
  } catch (error) {
    const why = String((error && error.message) || error);
    if (board) {
      board.finish(label, { ok: false, note: why });
      failures?.push(`[FRIDAY] ${label}: ${why}`);
    } else failLine(`[FRIDAY] ${label}: ${why}`);
    return 1;
  }
}

/**
 * Each row `{ url, out, sha256, label }` fetched through the pool, a matching file skipped. A single file (or a PC that
 * takes one at a time) gets its own live row as always; several files run side by side (downloadSlots) under one board:
 * a row per file and one `ALL` line with the whole size, speed and time left. A failed file stops new ones from starting
 * (the others that run finish and keep their part files for the next run); the exit code is then 1. The board draws on
 * drawStream(); when that is not stderr, each failed row's cause line is written to stderr after the board has closed,
 * so a caller that reads stderr (Doctor's repair engine) still gets it and nothing lands on a live row.
 */
async function fetchList(
  rows,
  { slots = downloadSlots(), stream = drawStream(), run = fetchRow } = {},
) {
  const width = Math.max(1, Math.min(slots, rows.length));
  if (width === 1) {
    for (const row of rows) if ((await run(row)) !== 0) return 1;
    return 0;
  }
  const { DownloadBoard } = require("./download-board.cjs");
  const board = new DownloadBoard({ stream });
  board.start(
    rows.map((row) => ({ id: String(row.label || path.basename(path.resolve(row.out))) })),
  );
  let next = 0;
  let failed = false;
  const failures = stream === process.stderr ? null : [];
  const worker = async () => {
    while (!failed && next < rows.length) {
      const row = rows[next++];
      if ((await run(row, { board, failures })) !== 0) failed = true;
    }
  };
  try {
    await Promise.all(Array.from({ length: width }, worker));
  } finally {
    board.stop();
    for (const line of failures || []) process.stderr.write(failureText(line));
  }
  return failed ? 1 : 0;
}

/** The pinned entries of a hash lock: `{ name, version, hashes }` (name lower-cased, `-` for `_` and `.`). */
function lockEntries(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([A-Za-z0-9._-]+)==([^\s\\;]+)/.exec(line);
    if (m)
      out.push({ name: m[1].toLowerCase().replace(/[-_.]+/g, "-"), version: m[2], hashes: [] });
    const h = /^\s+--hash=sha256:([0-9a-f]{64})/.exec(line);
    if (h && out.length) out[out.length - 1].hashes.push(h[1]);
  }
  return out;
}

/**
 * How well a wheel file name (PEP 427: `name-version(-build)?-python-abi-platform.whl`) fits an environment, or 0 when it
 * does not fit at all. `tags` is `{ python: "cp314", platform: "win_amd64", freeThreaded: false }`; a missing `python` or
 * `platform` fits nothing (a fetch-ahead never guesses). Ranks: 3 the exact interpreter ABI (cp314-cp314), 2 the stable ABI
 * (cp39-abi3, only up to the interpreter and never with the free-threaded build), 1 pure Python (py3-none-any) or the
 * interpreter-free platform wheel (py3-none-win_amd64). The free-threaded build (`cp314t`) only takes its own `t` wheels;
 * a lower or higher cpXY, another platform and a Linux wheel for a Windows env are 0.
 */
function wheelFitRank(fileName, tags = {}) {
  const base = String(fileName || "")
    .replace(/\.whl$/i, "")
    .split("-");
  if (base.length < 5) return 0;
  const [pyTags, abiTags, platTags] = base.slice(-3).map((part) => part.split("."));
  const want = /^cp(\d)(\d+)$/.exec(String(tags.python || ""));
  const platform = String(tags.platform || "").toLowerCase();
  if (!want || !platform) return 0;
  const minor = Number(want[2]);
  const ownAbi = `${tags.python}${tags.freeThreaded ? "t" : ""}`;
  const platformFits = platTags.some((plat) => {
    const p = plat.toLowerCase();
    if (p === "any" || p === platform) return true;
    // manylinux/musllinux wheels fit a Linux env of the same architecture only.
    const arch = /^(?:linux|manylinux[\w]*|musllinux[\w]*?)_?(x86_64|aarch64)$/.exec(p);
    return Boolean(arch) && /^linux_/.test(platform) && platform.endsWith(`_${arch[1]}`);
  });
  if (!platformFits) return 0;
  if (pyTags.includes(ownAbi) && abiTags.includes(ownAbi)) return 3;
  if (
    !tags.freeThreaded &&
    abiTags.includes("abi3") &&
    pyTags.some((py) => {
      const m = /^cp(\d)(\d+)$/.exec(py);
      return m && m[1] === want[1] && Number(m[2]) <= minor;
    })
  )
    return 2;
  const purePy = pyTags.some((py) => /^py\d*$/.test(py));
  return purePy && abiTags.includes("none") ? 1 : 0;
}

/**
 * Wheel links of a PEP 503 index page whose `#sha256=` fragment is one of `hashes`: `[{ url, sha256 }]`. With `tags` (see
 * wheelFitRank) only wheels the environment can install are kept, best fit first (the exact ABI before the stable ABI before
 * a pure wheel), the index order breaking ties; without `tags` every hash match is listed in page order.
 */
function wheelLinks(html, pageUrl, hashes, tags) {
  const found = [];
  const want = new Set(hashes);
  for (const m of String(html || "").matchAll(/href=["']([^"']+)["']/gi)) {
    const link = m[1].replace(/&amp;/g, "&");
    const sha = /#sha256=([0-9a-f]{64})$/i.exec(link);
    if (!sha || !want.has(sha[1].toLowerCase())) continue;
    const url = nextUrl(pageUrl, link.replace(/#.*$/, ""));
    if (!url || !/\.whl$/i.test(new URL(url).pathname)) continue;
    const rank = tags
      ? wheelFitRank(decodeURIComponent(new URL(url).pathname.split("/").pop()), tags)
      : 1;
    if (rank) found.push({ url, sha256: sha[1].toLowerCase(), rank });
  }
  const ordered = tags
    ? found
        .map((hit, i) => ({ hit, i }))
        .sort((a, b) => b.hit.rank - a.hit.rank || a.i - b.i)
        .map(({ hit }) => hit)
    : found;
  return ordered.map(({ url, sha256 }) => ({ url, sha256 }));
}

/** The text of one https page. */
function pageText(url) {
  return request(url, { Accept: "text/html" }, (res) => {
    return new Promise((resolve, reject) => {
      const parts = [];
      res.on("data", (chunk) => parts.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    });
  });
}

/**
 * The big wheels of a hash lock (torch, torchvision, torchaudio, triton, nvidia-*) through the parallel pool:
 * `--lock-wheels <lock file> --out-dir <dir> --python-tag cp314 --platform-tag win_amd64 [--free-threaded] --index <simple
 * index url>...`. Each wheel is found on the index pages by its SHA-256 AND by the environment's tags (the lock's hash set
 * covers every Python and platform, so the hash alone would pick the first, oldest wheel), fetched in ranges and checked, and `<dir>/prefetched.txt` lists the lock lines (with every hash) of the wheels
 * that are now in the folder, for `uv pip install --no-index --find-links <dir> --require-hashes --no-deps -r`.
 * uv itself pulls one wheel over one connection; this is what uses the whole line for a multi-gigabyte wheel.
 */
async function lockWheels(argv) {
  const lock = argValue(argv, "--lock-wheels");
  const outDir = argValue(argv, "--out-dir");
  const indexes = argValues(argv, "--index").map((u) => u.replace(/\/+$/, ""));
  let text = null;
  try {
    text = fs.readFileSync(lock, "utf8");
  } catch {
    text = null;
  }
  if (text === null || !outDir || !indexes.length || indexes.some((u) => !/^https:\/\//i.test(u))) {
    process.stderr.write(
      "usage: node scripts/fetch-file.cjs --lock-wheels <lock> --out-dir <dir> --python-tag cp314 --platform-tag win_amd64 [--free-threaded] --index <https simple index>... [--list <file>]\n",
    );
    return 2;
  }
  return fetchWheelGroups(
    [
      {
        lockText: text,
        python: String(argValue(argv, "--python-tag") || "").toLowerCase(),
        platform: String(argValue(argv, "--platform-tag") || "").toLowerCase(),
        freeThreaded: argv.includes("--free-threaded"),
        indexes,
        list: argValue(argv, "--list") || path.join(outDir, "prefetched.txt"),
      },
    ],
    outDir,
  );
}

/**
 * The one download plan of every training kit: `--wheel-plan <plan.json>` where the file holds
 * `{ outDir, groups: [{ lock, python, platform, freeThreaded, indexes, list }] }`, one group per wheel set (a kit's lock, or
 * the CUDA torch of a kit). Every distinct large wheel (by file name, so the cp314 and the cp313 torch are two files and the
 * same torch two kits use is one) is fetched ahead together, side by side, under one board into the shared folder; each
 * group's list then names the lock lines of its own wheels.
 */
async function wheelPlan(argv) {
  let plan = null;
  try {
    plan = JSON.parse(fs.readFileSync(argValue(argv, "--wheel-plan"), "utf8"));
  } catch {
    plan = null;
  }
  const groups = Array.isArray(plan?.groups) ? plan.groups : [];
  if (!plan || !plan.outDir || !groups.length) {
    process.stderr.write("usage: node scripts/fetch-file.cjs --wheel-plan <plan.json>\n");
    return 2;
  }
  const loaded = groups.map((g) => {
    let lockText = "";
    try {
      lockText = fs.readFileSync(g.lock, "utf8");
    } catch {
      lockText = "";
    }
    return {
      lockText,
      python: String(g.python || "").toLowerCase(),
      platform: String(g.platform || "").toLowerCase(),
      freeThreaded: Boolean(g.freeThreaded),
      indexes: (g.indexes || []).map((u) => String(u).replace(/\/+$/, "")),
      list: g.list,
    };
  });
  return fetchWheelGroups(loaded, plan.outDir);
}

/**
 * What the board shows for a wheel file: `torch 2.14.1+cu130 cp314`. The file names of the cp314 and the cp313 torch are
 * the same for 40 characters and a narrow board cuts the tag away, so two different 2 GB wheels looked like one file
 * fetched twice. A wheel with no CPython tag (pure Python) keeps its file name. Pure.
 */
function wheelLabel(file) {
  const parts = String(file)
    .replace(/\.whl$/i, "")
    .split("-");
  const tag = parts.length >= 5 ? parts[parts.length - 3] : "";
  return /^cp\d+/.test(tag) ? `${parts[0]} ${parts[1]} ${tag}` : String(file);
}

/** The lock entries that are large wheels (the torch family, triton, nvidia-*). */
const isLargeWheel = (name) => /^(torch|torchvision|torchaudio|triton|nvidia-.+)$/.test(name);

/**
 * The wheels one group needs, found on its indexes by SHA-256 and the group's tags: `{ rows, kept }` (`kept` the lock
 * entries that have a wheel, for the group's list). `page(url)` reads an index page (cached by the caller).
 */
async function resolveGroupWheels(group, outDir, page) {
  const tags = { python: group.python, platform: group.platform, freeThreaded: group.freeThreaded };
  const rows = [];
  const kept = [];
  for (const entry of lockEntries(group.lockText).filter((e) => isLargeWheel(e.name))) {
    let hit = null;
    for (const base of group.indexes) {
      try {
        const url = `${base}/${entry.name}/`;
        hit = wheelLinks(await page(url), url, entry.hashes, tags)[0] || null;
      } catch {
        hit = null; // this index does not answer or does not list it: the next one is asked
      }
      if (hit) break;
    }
    if (!hit) continue; // uv downloads this one itself
    const file = decodeURIComponent(new URL(hit.url).pathname.split("/").pop());
    rows.push({
      url: hit.url,
      out: path.join(outDir, file),
      sha256: hit.sha256,
      label: wheelLabel(file),
    });
    kept.push(entry);
  }
  return { rows, kept };
}

/**
 * Groups of wheels fetched ahead in ONE run: the distinct files of all groups go through the pool together (a file two
 * groups need once), then each group's list is written. Without a group's interpreter tag and platform nothing is fetched
 * for it (a wheel the environment cannot install is never downloaded; uv fetches its own) and its list is empty.
 */
async function fetchWheelGroups(groups, outDir, { page = pageText, fetch = fetchList } = {}) {
  const pages = new Map();
  const cached = (url) => {
    if (!pages.has(url)) pages.set(url, page(url));
    return pages.get(url);
  };
  const known = groups.filter((g) => /^cp\d{2,}$/.test(g.python) && g.platform);
  if (known.length < groups.length) {
    process.stderr.write(
      "[FRIDAY] large wheels: the environment's Python tag and platform are not known, so nothing is fetched ahead\n",
    );
  }
  if (known.length && proxyConfigured() && !proxyUsable()) return 3;
  const wanted = new Map();
  const found = new Map();
  for (const group of known) {
    const { rows, kept } = await resolveGroupWheels(group, outDir, cached);
    for (const row of rows) if (!wanted.has(row.out)) wanted.set(row.out, row);
    found.set(group, kept);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const code = wanted.size ? await fetch([...wanted.values()]) : 0;
  if (code !== 0) return code;
  for (const group of groups) {
    const kept = found.get(group) || [];
    fs.mkdirSync(path.dirname(group.list), { recursive: true });
    fs.writeFileSync(
      group.list,
      kept
        .map(
          (e) => `${e.name}==${e.version} ${e.hashes.map((h) => `--hash=sha256:${h}`).join(" ")}`,
        )
        .join("\n") + (kept.length ? "\n" : ""),
    );
  }
  return 0;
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
  { onProgress, onNotice, sleep } = {},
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
      // The wait before a cut connection is resumed on the same host (the engine's own backoff; a test passes a short one).
      ...(sleep ? { sleep } : {}),
      // The transport asks the server itself (its first request is a Range request, so one answer gives the size, the
      // range support and the first bytes), checks a resumed range (a 206 must start at the kept byte), and the SHA-256
      // decides. The parallel pool of up to 16 connections runs here: a CDN that caps each connection is not left idle.
      head: () => ({ ok: true, size: 0, etag: "", lastModified: "", selfValidating: true }),
      transfer: (ctx) =>
        fetchFile(ctx.url, ctx.dest, (p) => ctx.onBytes(p.bytesDone, p.bytesTotal), {
          keepPart: true,
          signal: ctx.signal,
          parallel: true,
          noRange: ctx.noRange,
          connections: ctx.connections,
          onNoRange: ctx.onNoRange,
        }),
    },
  );
}

module.exports = {
  fetchFile,
  pipeRange,
  fetchVia,
  bundle,
  files,
  lockEntries,
  wheelLabel,
  wheelLinks,
  wheelFitRank,
  lockWheels,
  wheelPlan,
  fetchWheelGroups,
  fetchList,
  downloadSlots,
  argValues,
  nextUrl,
  proxyConfigured,
  proxyUsable,
  proxyFor,
  TunnelAgent,
  makeReporter,
  failureText,
  failLine,
  drawStream,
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
