/**
 * FRIDAY · real multi-source model downloader
 *
 * A model install never depends on a single host. Each catalog entry carries an
 * ordered list of real sources (Ollama registry tag, Hugging Face GGUF repo,
 * full repo snapshot, direct URL); this module walks that list and keeps the
 * first source that genuinely delivers verified bytes to disk.
 *
 * What is real here, and nothing else is claimed:
 *   · HTTP downloads are streamed to `<file>.part`, resumed with Range on retry
 *     and only renamed into place after the byte count matches Content-Length.
 *   · Large files use several parallel range connections, which is where the
 *     download speed actually comes from.
 *   · Ollama pulls delegate to the daemon's own streamed progress.
 *   · A GGUF fetched from Hugging Face is written into `<FRIDAY_ROOT>/models`
 *     so llama.cpp can serve it. Registering that file with Ollama is
 *     best-effort afterwards — the download itself does not require Ollama.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
// The one canonical FRIDAY root contract — downloads never stage outside it.
const contract = require("./friday-contract.cjs");
const voiceInstall = require("./voice-install.cjs");
const voicePins = require("./voice-pins.cjs");
const voiceWeights = require("./voice-weights.cjs");
const localSources = require("./local-sources.cjs");
const pinResolver = require("./pin-resolver.cjs");
const { clipWords } = require("./vendor-sources.cjs");
const safety = require("./download-safety.cjs");
const netCause = require("./net-cause.cjs");
const safeWrite = require("./safe-write.cjs");
const { boundedInit, fetchCompat } = require("./net-fetch.cjs");
const netProbe = require("./net-probe.cjs");
const library = require("./local-library.cjs");
const localEngines = require("./local-engines.cjs");

const HF_HOSTS = voiceInstall.hfHostList(process.env);
const OLLAMA = process.env.OLLAMA_HOST || localEngines.defaultEndpoint("ollama");

/**
 * The Hugging Face token of the owner's own account, set for the length of one
 * download. It is sent to huggingface.co and hf.co only, so gated and private
 * repositories open; a redirect to another host drops it (download-safety strips
 * the authorization header on every cross-host hop), and it is never logged or
 * written.
 */
let hfToken = null;
const HF_AUTH_HOSTS = /^(?:[\w-]+\.)?(?:huggingface\.co|hf\.co)$/i;
function withHfAuth(url, init = {}) {
  if (!hfToken) return init;
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return init;
  }
  if (!HF_AUTH_HOSTS.test(host)) return init;
  return { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${hfToken}` } };
}
// One connection to a CDN often tops out far below the line, so a file over a few tens of MB is cut
// into small chunks that a pool of connections pulls from (the way aria2 and hf_xet do): a slow or
// stuck connection only delays its own chunk, and the pool grows while more connections still add speed.
const SEGMENT_THRESHOLD = 24 * 1024 * 1024; // below this, one connection is as fast
const MAX_SEGMENTS = 16; // most connections one file may use
const START_CONNECTIONS = 8; // where the pool starts before it measures (a fast line is not left idle)
const GLOBAL_CONNECTIONS = 32; // most connections all files together may hold
const CHUNK_BYTES = 8 * 1024 * 1024;
const RAMP_MS = 1500; // how often the pool checks whether more connections still help
const STALL_MS = 20_000; // no byte for this long ends the connection and asks again
const HEADERS_MS = 20_000; // no response headers for this long ends the request
const PARALLEL_FILES = 3; // files of one repo fetched at the same time
// A connection that moves but crawls: after SLOW_AFTER_MS it is below SLOW_BPS and another official host is unmeasured
// or three times faster, so the chunk is asked again from that host at once (the bytes already written are kept).
const SLOW_BPS = 256 * 1024;
const SLOW_AFTER_MS = 8_000;
const EXPLORE_EVERY = 8; // one chunk in eight is given to the second best host, so a host that recovered is noticed
let liveConnections = 0;
const RETRIES = 3;

const gb = (bytes) => Number(((bytes || 0) / 1024 ** 3).toFixed(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * This PC's internet line (electron/net-line.cjs): the tier and the waits, retries and connections that go with it. A line
 * nothing measured is an ordinary one; any trouble reading it means that too. Never throws.
 */
function lineOf(root, env = process.env) {
  try {
    return require("./net-line.cjs").lineProfile(root || env.FRIDAY_ROOT || "", { env });
  } catch {
    return { tier: "ok", useHubClient: true, hfXetHighPerformance: false };
  }
}

/**
 * The knobs of a line for one file of the own downloader (`downloadUrl` options): waits, retries and connections that fit
 * the speed this PC really gets, so a crawl is not cut off by timeouts made for a fast line. A caller's own value wins.
 */
/** True for a line the engine may act on: one that was measured, or whose tier the owner pinned (the owner's word wins). */
const lineTrusted = (line) =>
  Boolean(line) && typeof line === "object" && (line.measured === true || line.source === "owner");

function lineOptions(line, options = {}) {
  // Only a line that was measured (this run's own downloads or the start-of-setup probe) or that the owner pinned changes the
  // engine's waits: a line nobody measured keeps the ones made for an ordinary line.
  if (!lineTrusted(line)) return {};
  const out = {};
  if (Number(line.stallMs) > 0 && options.stallMs === undefined) out.stallMs = line.stallMs;
  if (Number(line.headersMs) > 0 && options.headersMs === undefined) out.headersMs = line.headersMs;
  if (Number(line.retries) > 0 && options.retries === undefined) out.retries = line.retries;
  if (Number(line.connections) > 0 && options.maxSegments === undefined)
    out.maxSegments = line.connections;
  if (Number(line.startConnections) > 0 && options.startConnections === undefined)
    out.startConnections = Math.min(line.startConnections, line.connections || Infinity);
  return out;
}

/**
 * The run's own byte counter (electron/run-bytes.cjs) for one engine, only while a setup run has an id (FRIDAY_RUN_ID):
 * the in-app downloads keep no file. `add(bytes)` takes bytes that crossed the network now; `sample(...)` records a finished
 * transfer as a speed sample of the line. Never throws.
 */
function runCount(engine, root, env = process.env) {
  const idle = { add() {}, sample() {} };
  try {
    const runId = String(env.FRIDAY_RUN_ID || "").trim();
    const place = String(root || env.FRIDAY_ROOT || "");
    if (!runId || !place) return idle;
    const bytes = require("./run-bytes.cjs");
    const options = { root: place, runId };
    return {
      add: (n) => bytes.add(engine, n, options),
      sample: (fields) => bytes.sample(engine, fields, options),
    };
  } catch {
    return idle;
  }
}

function hashFile(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let read = 0;
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** Refuse a download that cannot fit. An unreadable volume is not treated as full. */
function assertDiskRoom(dir, needBytes) {
  const need = Number(needBytes || 0);
  if (!need || need <= 0) return { ok: true, free: null, measured: false };
  let free = null;
  try {
    const stat = fs.statfsSync(dir);
    free = Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return { ok: true, free: null, measured: false };
  }
  if (free < need) {
    const error = new Error(`disk full: ${free} bytes free, ${need} bytes required`);
    error.code = "ENOSPC";
    throw error;
  }
  return { ok: true, free, measured: true };
}

function assertSha256(file, expected, label) {
  if (!expected) return;
  const got = hashFile(file);
  if (got !== String(expected).toLowerCase()) {
    fs.rmSync(file, { force: true });
    const error = new Error(`checksum mismatch for ${path.basename(label || file)}`);
    error.code = "SHA_MISMATCH";
    throw error;
  }
}

// --------------------------------------------------------------- HF listing
const LISTING_MS = 60_000; // the whole listing answer, body included, per host

/** Real file listing for a Hugging Face repo (no guessing at filenames). */
async function hfFiles(repo, signal, revision = "", limitMs = LISTING_MS) {
  let lastError = "unreachable";
  for (const host of HF_HOSTS) {
    try {
      // blobs=true makes the listing carry each LFS file's sha256 and size,
      // so every weight is verified against the publisher's own digest.
      const listingUrl = revision
        ? `${host}/api/models/${repo}/revision/${revision}?blobs=true`
        : `${host}/api/models/${repo}?blobs=true`;
      safety.assertAllowedUrl(listingUrl);
      // A host that answers and then sends nothing gives way to the next one, the body included.
      const bounded = boundedInit(withHfAuth(listingUrl, signal ? { signal } : {}), limitMs);
      let json;
      try {
        const res = await fetchCompat(listingUrl, bounded.init);
        if (!res.ok) {
          lastError = `HTTP ${res.status}`;
          continue;
        }
        json = await res.json();
      } finally {
        bounded.clear();
      }
      const siblings = Array.isArray(json.siblings) ? json.siblings : [];
      const files = siblings.map((s) => s.rfilename).filter(Boolean);
      const meta = {};
      for (const sibling of siblings) {
        if (!sibling || !sibling.rfilename) continue;
        const lfs = sibling.lfs || {};
        meta[sibling.rfilename] = {
          sha256: lfs.sha256 ? String(lfs.sha256).toLowerCase() : "",
          size: Number(lfs.size) || Number(sibling.size) || 0,
        };
      }
      if (files.length) return { ok: true, host, files, meta };
      lastError = "repo lists no files";
    } catch (err) {
      lastError = errorText(err);
    }
  }
  return { ok: false, error: `${repo}: ${lastError}` };
}

/** The mirror road of a pinned Hugging Face repository (hf-mirror.com serves the same files; the SHA-256 decides). */
const HF_MIRROR_BASE = "https://hf-mirror.com";

/**
 * `sources` with, after each pinned `hf-repo` source, a mirror road for the same repository (`mirror: HF_MIRROR_BASE`).
 * Only a repository that has a pin gets one: every byte is then held to the pinned SHA-256 and size, so the mirror
 * is only another road to the same bytes. `FRIDAY_HF_MIRROR=0` leaves the list as it was.
 */
function withHfMirrorRoad(sources, deps = {}) {
  const list = Array.isArray(sources) ? sources : [];
  if (String((deps.env || process.env).FRIDAY_HF_MIRROR ?? "") === "0") return list;
  const pinFor = deps.pinForRepo || voicePins.pinForRepo;
  const out = [...list];
  const seen = new Set(list.filter((s) => s?.mirror).map((s) => s.repo));
  for (const source of list) {
    if (source?.kind !== "hf-repo" || !source.repo || source.mirror || seen.has(source.repo))
      continue;
    if (!pinFor(source.repo)) continue;
    seen.add(source.repo);
    out.push({
      kind: "hf-repo",
      repo: source.repo,
      mirror: HF_MIRROR_BASE,
      label: "hf-mirror.com (the pinned SHA-256 decides)",
    });
  }
  return out;
}

/**
 * The order a model is tried in: a build on this PC first (no network), then the official source and any other source
 * as the caller listed them, then ModelScope, then hf-mirror. A stable sort: sources of the same rank keep their order.
 */
const ROAD_RANK = { "local-bundle": 0, "url-set": 2 };
function orderRoads(sources) {
  const rank = (source) => (source?.mirror ? 3 : (ROAD_RANK[source?.kind] ?? 1));
  return sources
    .map((source, index) => ({ source, index }))
    .sort((a, b) => rank(a.source) - rank(b.source) || a.index - b.index)
    .map((row) => row.source);
}

/** Pick the best GGUF in a repo for the requested quant preferences. */
function pickGguf(files, match = []) {
  // The part that sees (mmproj) and a draft head (eagle3) belong to a model; neither is one.
  const ggufs = files.filter((f) => /\.gguf$/i.test(f) && !/(^|\/)(mmproj|eagle\d)[^/]*$/i.test(f));
  if (!ggufs.length) return null;
  // Multi-part shards need every piece; prefer a single-file build.
  const single = ggufs.filter((f) => !/-0000\d-of-0000\d/i.test(f));
  const pool = single.length ? single : ggufs;
  for (const want of match) {
    const hit = pool.find((f) => f.toLowerCase().includes(String(want).toLowerCase()));
    if (hit) return hit;
  }
  return pool[0];
}

// ------------------------------------------------------------- HTTP fetching
// Ask for the bytes as stored. Some hosts (raw.githubusercontent.com) gzip a text file; Content-Length is
// then the compressed size, so a downloader that sizes the file from it cuts the decompressed body short and
// the checksum fails. A range request over a compressed body is just as wrong.
const IDENTITY = { "accept-encoding": "identity" };

async function headInfo(url, signal, extraHosts = []) {
  try {
    const { res } = await safety.fetchAllowlisted(
      url,
      withHfAuth(url, { method: "HEAD", signal, headers: IDENTITY }),
      extraHosts,
    );
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    // A compressed answer reports the compressed length, which is not the file's size.
    const encoded =
      (res.headers.get("content-encoding") || "identity").toLowerCase() !== "identity";
    return {
      ok: true,
      size: encoded ? 0 : Number(res.headers.get("content-length") || 0),
      ranges: (res.headers.get("accept-ranges") || "").includes("bytes"),
      // The validators a resumed `.part` is matched against (fetchWithFallback keeps a part only on the same host
      // when these still agree).
      etag: res.headers.get("etag") || "",
      lastModified: res.headers.get("last-modified") || "",
    };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Bytes per second over the last few seconds, so the number follows what the line does now. */
function rateWindow(windowMs = 4000) {
  const samples = [];
  return {
    push(bytes, now = Date.now()) {
      samples.push([now, bytes]);
      while (samples.length > 2 && now - samples[0][0] > windowMs) samples.shift();
    },
    perSecond() {
      if (samples.length < 2) return 0;
      const [t0, b0] = samples[0];
      const [t1, b1] = samples[samples.length - 1];
      return t1 > t0 ? ((b1 - b0) * 1000) / (t1 - t0) : 0;
    },
  };
}

/** Megabytes per second as the download board prints them: decimal (1 MB = 1 000 000 bytes), one decimal. */
const mbOf = (bytes) => Number(((bytes || 0) / 1e6).toFixed(1));

function progressReporter(total, onEvent, label, stats = {}) {
  let done = 0;
  let last = 0;
  let window = rateWindow();
  window.push(0);
  return {
    add(bytes) {
      done += bytes;
      stats.onFetch?.(bytes);
      const now = Date.now();
      if (now - last < 400) return;
      last = now;
      window.push(done, now);
      const rate = window.perSecond();
      onEvent?.({
        status: label,
        gbTotal: gb(total),
        gbDone: gb(done),
        bytesTotal: total,
        bytesDone: done,
        connections: stats.connections || 0,
        host: stats.host || "",
        progress: total > 0 ? Math.min(100, (done / total) * 100) : null,
        speedMbps: mbOf(rate),
        etaSeconds: total > done && rate > 0 ? Math.round((total - done) / rate) : 0,
        percent: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null,
      });
    },
    /**
     * Bytes a resumed download already holds (or a restart's new count), so the percent starts where it stopped. The
     * speed window starts again from them: they did not arrive in this run, so they are no speed.
     */
    seed(bytes) {
      done = Math.max(0, Number(bytes) || 0);
      window = rateWindow();
      window.push(done);
    },
    rate: () => window.perSecond(),
    get bytes() {
      return done;
    },
  };
}

/** Run `fn` over `items`, at most `limit` at a time; results keep the order of `items`. */
async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  let failure = null;
  const worker = async () => {
    while (!failure && next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await fn(items[index], index);
      } catch (err) {
        failure = failure || err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  if (failure) throw failure;
  return results;
}

/**
 * Several files downloading together report as one transfer: the sizes add up, so the
 * bar never jumps back to the start of the next file. `totals` are the sizes the repo
 * listing gave, known before the first byte, so the percent is right from the start.
 */
function combinedProgress(count, onEvent, totals = []) {
  const rows = Array.from({ length: count }, (_, i) => ({
    done: 0,
    total: Number(totals[i]) || 0,
    connections: 0,
    verified: false,
  }));
  const startedAt = Date.now();
  const window = rateWindow();
  window.push(0);
  const exact = (event, key) => (event?.[key] != null ? Number(event[key]) : null);
  return {
    forFile(index, name) {
      return (event) => {
        const row = rows[index];
        const bytesTotal = exact(event, "bytesTotal");
        const bytesDone = exact(event, "bytesDone");
        if (bytesTotal != null && bytesTotal > 0) row.total = Math.max(row.total, bytesTotal);
        if (bytesDone != null) row.done = bytesDone;
        else if (event?.gbDone != null) row.done = event.gbDone * 1024 ** 3;
        if (event?.status === "downloaded") row.done = row.total = Math.max(row.total, row.done);
        row.connections = Number(event?.connections) || 0;
        if (event?.verified === true) row.verified = true;
        const total = rows.reduce((sum, r) => sum + r.total, 0);
        const done = rows.reduce((sum, r) => sum + Math.min(r.done, r.total || r.done), 0);
        window.push(done);
        const rate = window.perSecond();
        onEvent?.({
          ...event,
          status: event?.status === "downloaded" ? `downloaded ${name}` : event?.status,
          bytesTotal: total,
          bytesDone: done,
          gbTotal: gb(total),
          gbDone: gb(done),
          connections: rows.reduce((sum, r) => sum + r.connections, 0),
          progress: total > 0 ? Math.min(100, (done / total) * 100) : event?.progress,
          percent: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : event?.percent,
          speedMbps: mbOf(rate),
          etaSeconds: total > done && rate > 0 ? Math.round((total - done) / rate) : 0,
          // Several files report as one transfer: it is verified, with its own total size, time and speed, only when
          // every file of it has been checked.
          ...(event?.verified === true
            ? rows.every((r) => r.verified)
              ? (() => {
                  const seconds = Math.max(0.1, (Date.now() - startedAt) / 1000);
                  return {
                    verified: true,
                    seconds: Number(seconds.toFixed(1)),
                    bytes: total,
                    speed: Number((total / 1e6 / seconds).toFixed(1)),
                  };
                })()
              : { verified: false }
            : {}),
        });
      };
    },
  };
}

function abortError(signal) {
  return normaliseDownloadAbort(signal?.reason, signal);
}

/**
 * Pause and cancel always reject with the same Error.
 * A string reason, a DOMException, or an Error are all accepted.
 * Anything that is not an abort is returned unchanged.
 */
function normaliseDownloadAbort(err, signal) {
  const reason = signal?.reason;
  const message = typeof err === "string" ? err : String(err?.message || "");
  const abortName = err?.name === "AbortError" || err?.code === "ABORT_ERR";
  const aborted =
    Boolean(signal?.aborted) || abortName || err?.code === "PAUSE" || err?.code === "CANCEL";
  const reasonText = typeof reason === "string" ? reason : typeof err === "string" ? err : "";
  const paused =
    err?.code === "PAUSE" ||
    reasonText === "pause" ||
    reasonText === "paused" ||
    message === "paused";
  if (!aborted && !paused) return err instanceof Error ? err : err;
  const error = new Error(paused ? "paused" : "cancelled");
  error.code = paused ? "PAUSE" : "CANCEL";
  return error;
}

/**
 * Stream a response into the file at `position`. `limit` caps the bytes taken
 * (a segment never writes past its own range) and `onWrite` reports each
 * chunk after it is on disk. Returns the bytes written.
 */
async function pipeInto(
  handle,
  res,
  position,
  report,
  signal,
  control,
  limit = Infinity,
  onWrite = null,
  stallMs = STALL_MS,
) {
  const reader = res.body.getReader();
  // A pause, cancel or failed sibling ends a read that is waiting on a silent socket at once, whatever the transport
  // does with the request signal; the loop then reports the abort, never a short body as a finished one.
  const onAbort = () => reader.cancel(signal.reason).catch(() => {});
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await pipeReader(
      reader,
      handle,
      position,
      report,
      signal,
      control,
      limit,
      onWrite,
      stallMs,
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

// Pieces of one connection are gathered into writes of this size (a socket hands out 16 to 64 KB at a time).
const WRITE_BATCH_BYTES = 1024 * 1024;
const WRITE_BATCH_MS = 500;

/**
 * The read loop of `pipeInto` on its reader. The next piece is read while the previous batch is being written (one
 * write in flight), the pieces are gathered into ~1 MB writes, one stall timer is re-armed per read instead of a new
 * one, and a piece that already is a Uint8Array view is not copied.
 */
async function pipeReader(
  reader,
  handle,
  position,
  report,
  signal,
  control,
  limit = Infinity,
  onWrite = null,
  stallMs = STALL_MS,
) {
  // One timer for the whole loop: it counts only while a read is waiting.
  let reading = false;
  let rejectStall = null;
  const stallTimer = setTimeout(() => {
    if (!reading || !rejectStall) return;
    reader.cancel().catch(() => {});
    const error = new Error(`stalled: no data for ${Math.round(stallMs / 1000)}s`);
    error.code = "STALL";
    rejectStall(error);
  }, stallMs);
  const readOnce = () =>
    new Promise((resolve, reject) => {
      rejectStall = reject;
      reading = true;
      stallTimer.refresh();
      reader.read().then(
        (value) => {
          reading = false;
          resolve(value);
        },
        (err) => {
          reading = false;
          reject(err);
        },
      );
    });
  let pos = position;
  let taken = 0;
  let gathered = [];
  let gatheredBytes = 0;
  let gatheredAt = pos;
  let lastFlush = Date.now();
  let inFlight = null;
  /** Queue the gathered pieces as one write; the write before it must have finished first. */
  const flush = async () => {
    if (inFlight) await inFlight;
    if (!gatheredBytes) return;
    const buffer = gathered.length === 1 ? gathered[0] : Buffer.concat(gathered, gatheredBytes);
    const at = gatheredAt;
    gathered = [];
    gatheredAt += gatheredBytes;
    gatheredBytes = 0;
    lastFlush = Date.now();
    inFlight = handle.write(buffer, 0, buffer.length, at);
    inFlight.catch(() => {}); // observed by the next await of it
  };
  try {
    for (;;) {
      if (signal?.aborted) throw abortError(signal);
      while (control?.paused) {
        if (signal?.aborted) throw abortError(signal);
        await sleep(30);
      }
      const { value, done } = await readOnce();
      if (signal?.aborted) throw abortError(signal);
      if (done) break;
      let buf = Buffer.isBuffer(value)
        ? value
        : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      if (taken + buf.length > limit) buf = buf.subarray(0, limit - taken);
      if (buf.length) {
        gathered.push(buf);
        gatheredBytes += buf.length;
        pos += buf.length;
        taken += buf.length;
        report.add(buf.length);
        onWrite?.(buf.length);
        if (gatheredBytes >= WRITE_BATCH_BYTES || Date.now() - lastFlush >= WRITE_BATCH_MS)
          await flush();
      }
      if (taken >= limit) {
        await reader.cancel().catch(() => {});
        break;
      }
      await safety.paceBulk(buf.length);
      const rate = Number(control?.maxBytesPerSecond || 0);
      if (rate > 0) {
        const wait = Math.min(1000, Math.ceil((buf.length / rate) * 1000));
        if (wait > 0) await sleep(wait);
      }
    }
    await flush();
    if (inFlight) await inFlight;
  } catch (error) {
    // What was received is kept: a resume starts after it.
    try {
      await flush();
      if (inFlight) await inFlight;
    } catch {
      /* the original error is the one reported */
    }
    throw error;
  } finally {
    clearTimeout(stallTimer);
  }
  return taken;
}

const hubChecked = new Map(); // python -> whether huggingface_hub and hf_xet import there
async function hubReady(hub, python) {
  if (!python) return false;
  if (!hubChecked.has(python)) hubChecked.set(python, await hub.available(python));
  return hubChecked.get(python);
}

const SAVE_EVERY_MS = 1500;

// A host that does not have the file: asking it again after a pause cannot change that (another host still may).
const GONE = /^HTTP (?:404|410)$/;

/** Errors that end a download for good: retrying the same request cannot change them. */
function endsDownload(err, signal) {
  return (
    Boolean(signal?.aborted) ||
    ["PAUSE", "CANCEL", "OFF_ALLOWLIST", "UNSAFE_URL", "NO_RANGE", "ENOSPC"].includes(err?.code)
  );
}

/** Small chunks a pool of connections takes in turn; `count` is the most connections wanted. */
function planSegments(total, count) {
  const chunk = Math.max(1, Math.min(CHUNK_BYTES, Math.ceil(total / Math.max(1, count))));
  const segments = [];
  for (let start = 0; start < total; start += chunk) {
    segments.push({ start, end: Math.min(total - 1, start + chunk - 1), got: 0 });
  }
  return segments;
}

/** The segment table a stopped download left beside its .part, or null when it cannot be trusted. */
function readSegments(file, total) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    const rows = Array.isArray(saved?.segments) ? saved.segments : [];
    const ok =
      saved?.total === total &&
      rows.length > 0 &&
      rows.every(
        (row) =>
          Number.isInteger(row.start) &&
          Number.isInteger(row.end) &&
          Number.isInteger(row.got) &&
          row.start <= row.end &&
          row.got >= 0 &&
          row.got <= row.end - row.start + 1,
      );
    return ok ? rows.map((row) => ({ start: row.start, end: row.end, got: row.got })) : null;
  } catch {
    return null;
  }
}

/**
 * The official hosts of one file with what each has measured: bytes per second of its latest connection (`rate`, null
 * until it carried a chunk). With one host nothing changes. With several, a host nobody has asked yet gets the next
 * chunk (so every host is measured within the first connections), then the fastest host does, and one chunk in
 * `EXPLORE_EVERY` goes to the runner-up. Pure: no clock, no network.
 */
function hostBoard(urls) {
  const hosts = urls.map((url) => ({ url, rate: null, asked: 0 }));
  let picks = 0;
  return {
    hosts,
    pick() {
      if (hosts.length === 1) return 0;
      picks += 1;
      const fresh = hosts.findIndex((host) => host.asked === 0);
      const order = hosts
        .map((host, at) => ({ at, rate: host.rate ?? 0 }))
        .sort((a, b) => b.rate - a.rate || a.at - b.at);
      let at = fresh !== -1 ? fresh : order[0].at;
      if (fresh === -1 && picks % EXPLORE_EVERY === 0 && order[1]) {
        const best = order[0].rate;
        if (order[1].rate >= best * 0.25) at = order[1].at;
      }
      hosts[at].asked += 1;
      return at;
    },
    /** The host after `at` in the listed order (a failure moves on at once). */
    next: (at) => (at + 1) % hosts.length,
    /** Is a faster host known (or an unmeasured one that may be) than a connection crawling at `rate`? */
    betterThan(at, rate) {
      return hosts.some(
        (host, i) => i !== at && (host.rate === null || host.rate > Math.max(rate, 1) * 3),
      );
    },
  };
}

/** One request that gives up when the server sends no headers, and still honours pause and cancel. */
async function requestWithin(url, init, ctx) {
  const { signal, extraHosts, headersMs = HEADERS_MS } = ctx;
  const own = new AbortController();
  const timer = setTimeout(() => {
    const error = new Error(`no response from ${new URL(url).hostname} after ${headersMs / 1000}s`);
    error.code = "TIMEOUT";
    own.abort(error);
  }, headersMs);
  // Pause, cancel and a failed sibling (all on `signal`) stay joined to the request after the headers, so they end the
  // body read and close its socket; only the headers timer stops here.
  const joined = signal ? AbortSignal.any([signal, own.signal]) : own.signal;
  try {
    return await safety.fetchAllowlisted(
      url,
      withHfAuth(url, {
        ...init,
        signal: joined,
        headers: { ...IDENTITY, ...(init && init.headers) },
      }),
      extraHosts,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pull the chunks with a pool of connections. It starts at eight, then adds four connections at a
 * time while the speed still rises, so each PC and line finds its own best number instead of a
 * fixed guess, and stops adding the moment more connections stop helping or the global cap is hit.
 */
async function runSegments(segments, ctx, maxConnections, startConnections = START_CONNECTIONS) {
  const size = (segment) => segment.end - segment.start + 1;
  let next = 0;
  let failure = null;
  const take = () => {
    while (next < segments.length) {
      const segment = segments[next];
      next += 1;
      if (segment.got < size(segment)) return segment;
    }
    return null;
  };
  const running = [];
  const spawn = () => {
    ctx.stats.connections += 1;
    liveConnections += 1;
    running.push(
      (async () => {
        try {
          for (;;) {
            if (failure) return;
            const segment = take();
            if (!segment) return;
            try {
              await fetchSegment(segment, ctx);
            } catch (err) {
              failure = failure || err;
              ctx.stop?.(err);
              return;
            }
          }
        } finally {
          ctx.stats.connections -= 1;
          liveConnections -= 1;
        }
      })(),
    );
  };
  const waiting = () => segments.length - next;
  const first = Math.min(maxConnections, startConnections, Math.max(1, waiting()));
  for (let i = 0; i < first; i += 1) spawn();
  let best = 0;
  const ramp = setInterval(() => {
    if (failure || maxConnections <= ctx.stats.connections) return;
    const rate = ctx.report.rate();
    // Add connections only while the last step paid off (at least 12% more speed).
    if (best > 0 && rate < best * 1.12) return;
    best = Math.max(best, rate);
    if (waiting() <= ctx.stats.connections || liveConnections >= GLOBAL_CONNECTIONS) return;
    for (let i = 0; i < 4 && ctx.stats.connections < maxConnections; i += 1) spawn();
  }, ctx.rampMs || RAMP_MS);
  try {
    // Connections added later are appended while this waits, so loop until none is left.
    while (running.length) await Promise.all(running.splice(0));
  } finally {
    clearInterval(ramp);
  }
  if (failure) throw failure;
}

/**
 * Fetch one byte range to completion. The bytes already written are kept: a
 * stream that ends early, or a connection that drops, asks again for the rest
 * with a Range request. A server that answers a range request with anything
 * but 206 cannot be resumed or split, so that is reported, not written.
 */
async function fetchSegment(segment, ctx) {
  const { board, handle, report, signal, control, canRange, single, save } = ctx;
  const length = segment.end - segment.start + 1;
  const slowAfterMs = ctx.slowAfterMs ?? SLOW_AFTER_MS;
  const slowBps = ctx.slowBps ?? SLOW_BPS;
  let failures = 0;
  let slowMoves = 0;
  const retries = Number(ctx.retries) > 0 ? Number(ctx.retries) : RETRIES;
  let at = board.pick();
  while (segment.got < length) {
    const from = segment.start + segment.got;
    // The first try uses the best host measured so far; each failure moves on to the next one in the list.
    const host = board.hosts[at];
    const attempt = new AbortController();
    const joined = AbortSignal.any([signal, attempt.signal]);
    const started = Date.now();
    let moved = 0;
    try {
      const { res } = await requestWithin(
        host.url,
        { headers: canRange ? { Range: `bytes=${from}-${segment.end}` } : {} },
        { ...ctx, signal: joined },
      );
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      if (canRange && res.status !== 206 && !(single && from === 0)) {
        const error = new Error("the server ignored the Range request");
        error.code = "NO_RANGE";
        throw error;
      }
      const wrote = await pipeInto(
        handle,
        res,
        from,
        report,
        joined,
        control,
        length - segment.got,
        (bytes) => {
          segment.got += bytes;
          moved += bytes;
          save(false);
          const ms = Date.now() - started;
          if (ms < 1000) return;
          host.rate = (moved * 1000) / ms;
          // Crawling, with another official host to try and bytes still to fetch: ask that host for the rest at once.
          if (
            ms >= slowAfterMs &&
            host.rate < slowBps &&
            length - segment.got > 64 * 1024 &&
            slowMoves < board.hosts.length * 2 &&
            board.betterThan(at, host.rate)
          ) {
            attempt.abort(new Error("slow"));
          }
        },
        ctx.stallMs,
      );
      if (wrote > 0) {
        failures = 0;
        host.rate = (moved * 1000) / Math.max(1, Date.now() - started);
      }
      if (segment.got < length) throw new Error("the connection closed before the range ended");
    } catch (err) {
      if (attempt.signal.aborted && !signal?.aborted) {
        slowMoves += 1;
        at = board.next(at);
        continue;
      }
      if (endsDownload(err, signal)) throw err;
      // Without Range support there is nothing to resume from: start the file again, and the count with it.
      if (!canRange) {
        report.seed(report.bytes - segment.got);
        segment.got = 0;
      }
      failures += 1;
      const gone = GONE.test(String(err?.message || ""));
      if (gone && failures >= board.hosts.length) throw err;
      if (failures >= retries) {
        throw new Error(describeFailure(err));
      }
      at = board.next(at);
      // The next official host is asked at once; only a full round of failed hosts waits before the next round.
      if (!gone && failures % board.hosts.length === 0) await sleep(800 * failures);
    }
  }
}

/** A body of unknown length (no usable HEAD): one plain stream, tried again from the start. */
async function fetchUnknownLength(ctx) {
  const { url, handle, report, signal, control, extraHosts } = ctx;
  const retries = Number(ctx.retries) > 0 ? Number(ctx.retries) : RETRIES;
  for (let failures = 1; ; failures += 1) {
    try {
      await handle.truncate(0);
      report.seed(0);
      const { res } = await safety.fetchAllowlisted(url, withHfAuth(url, { signal }), extraHosts);
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      return await pipeInto(handle, res, 0, report, signal, control, Infinity, null, ctx.stallMs);
    } catch (err) {
      if (
        endsDownload(err, signal) ||
        failures >= retries ||
        GONE.test(String(err?.message || ""))
      ) {
        if (endsDownload(err, signal)) throw err;
        throw new Error(describeFailure(err));
      }
      await sleep(800 * failures);
    }
  }
}

async function downloadOnce(url, dest, options) {
  const {
    onEvent,
    signal,
    label = "downloading",
    sha256,
    needBytes,
    control,
    forceSingle = false,
    segmentThreshold = SEGMENT_THRESHOLD,
    maxSegments = MAX_SEGMENTS,
    alternates = [],
  } = options;
  // The same file on other hosts of the same publisher, tried in order when one fails or stalls.
  const urls = [url, ...alternates.filter((other) => other && other !== url)];
  // With a digest to check, the vendor may send us on to its own CDN.
  const extraHosts = sha256
    ? [...(options.extraHosts || []), safety.VERIFIED_REDIRECTS]
    : options.extraHosts || [];
  safety.assertAllowedUrl(url, extraHosts);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const table = `${part}.json`;
  // A part with its range table is resumed, so only the bytes it still misses need room on the disk.
  const held = fs.existsSync(table) ? sizeOf(part) : 0;
  assertDiskRoom(path.dirname(dest), Math.max(0, Number(needBytes || 0) - held));
  const startedAt = Date.now();
  // The first source that answers the size request is used; the others stay as alternates.
  let head = { ok: false };
  for (const candidate of urls) {
    head = await headInfo(candidate, signal, extraHosts);
    if (head.ok || signal?.aborted) break;
  }
  const total = head.ok ? head.size : 0;
  const canRange = head.ok && head.ranges && total > 0 && !forceSingle;
  const count = canRange && total > segmentThreshold ? maxSegments : 1;
  const stats = { connections: 0, host: new URL(url).hostname };
  // The bytes that crossed the network now, for the run's own counter (never the bytes a resumed part already held).
  const counted = runCount("model-download", options.runRoot);
  stats.onFetch = (bytes) => counted.add(bytes);
  const report = progressReporter(total, onEvent, label, stats);

  // A partial file is only trusted together with the table of what each range
  // already holds; a size alone says nothing about holes left by parallel ranges.
  let segments = canRange && fs.existsSync(part) ? readSegments(table, total) : null;
  if (!segments) {
    await fsp.rm(part, { force: true });
    await fsp.rm(table, { force: true });
    segments =
      total > 0
        ? canRange
          ? planSegments(total, count)
          : [{ start: 0, end: total - 1, got: 0 }]
        : [];
  }
  // Bytes a resumed download already held do not count towards this run's speed.
  const resumedBytes = segments.reduce((sum, row) => sum + row.got, 0);
  report.seed(resumedBytes);

  let lastSave = 0;
  const save = (force) => {
    if (!canRange) return;
    const now = Date.now();
    if (!force && now - lastSave < SAVE_EVERY_MS) return;
    lastSave = now;
    try {
      fs.writeFileSync(table, JSON.stringify({ total, segments }));
    } catch {
      /* the table only speeds up a resume */
    }
  };

  const handle = await fsp.open(part, fs.existsSync(part) ? "r+" : "w+");
  try {
    // One failed chunk stops the others at once; pause and cancel from outside reach them too.
    const inner = new AbortController();
    const link = () => inner.abort(signal.reason);
    if (signal?.aborted) link();
    else signal?.addEventListener("abort", link, { once: true });
    const ctx = {
      url,
      urls,
      board: hostBoard(urls),
      slowAfterMs: options.slowAfterMs,
      slowBps: options.slowBps,
      handle,
      report,
      stats,
      signal: inner.signal,
      control,
      extraHosts,
      canRange,
      single: segments.length === 1,
      save,
      stop: (err) => inner.abort(err),
      stallMs: options.stallMs,
      headersMs: options.headersMs,
      rampMs: options.rampMs,
      retries: options.retries,
    };
    try {
      if (total > 0) {
        await runSegments(
          segments,
          ctx,
          Math.max(1, Math.min(count, segments.length)),
          options.startConnections,
        );
      } else await fetchUnknownLength(ctx);
    } finally {
      signal?.removeEventListener("abort", link);
    }
  } catch (err) {
    const normalised = normaliseDownloadAbort(err, signal);
    const paused = normalised?.code === "PAUSE";
    // A pause, or a connection that kept failing, leaves the partial file and its
    // table so the next call carries on; anything else starts clean.
    if (paused || !normalised?.code) save(true);
    else {
      await fsp.rm(part, { force: true }).catch(() => {});
      await fsp.rm(table, { force: true }).catch(() => {});
    }
    if (normalised?.code === "PAUSE" || normalised?.code === "CANCEL") throw normalised;
    throw err instanceof Error ? err : new Error(String(err?.message || err));
  } finally {
    await handle.close();
  }

  const stat = await fsp.stat(part);
  if (total > 0 && stat.size !== total) {
    await fsp.rm(part, { force: true });
    await fsp.rm(table, { force: true });
    throw new Error(`incomplete download (${stat.size}/${total} bytes)`);
  }
  await fsp.rm(table, { force: true });
  // What this call fetched NOW (a resumed part or an adopted client prefix is not network time). A caller that samples the whole
  // set hands in a sink and reads the sum: the line's speed is bytes moved over the time they took, never the file sizes.
  const fetched = Math.max(0, stat.size - resumedBytes);
  if (options.fetchedSink && typeof options.fetchedSink === "object")
    options.fetchedSink.bytes = (Number(options.fetchedSink.bytes) || 0) + fetched;
  // fetchWithFallback checks the bytes and moves the file itself (with its rename retry), so it takes the part as is.
  if (options.keepPart) return stat.size;
  // The bytes are checked while they are still a part file: a working file at `dest` is never replaced by
  // something unverified, and a bad download leaves no file behind. The move is a rename inside one volume, and a
  // verified copy when the rename crosses volumes.
  assertSha256(part, sha256, dest);
  const moved = voicePins.moveVerified(part, dest);
  if (!moved.ok) throw new Error(`could not put ${path.basename(dest)} in place: ${moved.error}`);
  // The last event of a file: `verified` is true only when its SHA-256 was checked above, and `seconds`, `bytes` and
  // `speed` (MB/s over the bytes this run fetched) are what the finished row of the download board prints.
  const seconds = Math.max(0, (Date.now() - startedAt) / 1000);
  // One file is one speed sample of the line, unless its caller samples the whole set (files side by side share the line).
  if (!options.noSample) counted.sample({ id: path.basename(dest), bytes: fetched, seconds });
  onEvent?.({
    status: "downloaded",
    gbTotal: gb(stat.size),
    gbDone: gb(stat.size),
    progress: 100,
    percent: 100,
    speedMbps: 0,
    etaSeconds: 0,
    verified: Boolean(sha256),
    seconds: Number(seconds.toFixed(1)),
    bytes: stat.size,
    speed: seconds > 0 ? Number((fetched / 1e6 / seconds).toFixed(1)) : 0,
  });
  return stat.size;
}

/**
 * Download one URL to `dest`. Big files use parallel range connections, every
 * range is held to its exact length, and a stopped download resumes from the
 * bytes each range really wrote. A server that ignores Range, or a file that
 * fails its SHA-256, is fetched once more as a single clean stream before the
 * error is reported. Returns the number of bytes written.
 */
async function downloadUrl(url, dest, options = {}) {
  // The waits, retries and connections of this PC's measured line, for every file whose caller did not name its own.
  options = { ...lineOptions(lineOf(options.runRoot), options), ...options };
  // One writer per `.part`: a second download of this target waits here, and the folder is swept of week-old leftovers.
  let guard = null;
  try {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    guard = await guardDest(dest, { signal: options.signal, ...(options.lockDeps || {}) });
    // The download that held the lock may have finished the very file this call was asked for.
    if (guard.waited && options.sha256 && fs.existsSync(dest)) {
      const have = await hashFileAsync(dest).catch(() => "");
      if (have === String(options.sha256).toLowerCase()) return fs.statSync(dest).size;
    }
    try {
      return await downloadOnce(url, dest, options);
    } catch (err) {
      const again =
        (err?.code === "NO_RANGE" && !options.forceSingle) ||
        (err?.code === "SHA_MISMATCH" && !options.retried);
      if (!again) throw err;
      return await downloadOnce(url, dest, { ...options, forceSingle: true, retried: true });
    }
  } finally {
    guard?.release();
  }
}

// ------------------------------------------------------ multi-source fallback
// One file, an ordered list of sources (the official host first, then the mirrors of config/download-hosts.json), and
// one engine behind them: a source that stalls, rate-limits, fails or hands over the wrong bytes gives way to the next
// one with a short note, and the file is only moved into place after its bytes and its SHA-256 were checked.
const FALLBACK_STALL_MS = { model: 20_000, installer: 30_000, wheel: 30_000, "hf-client": 60_000 };
const RATE_WAIT_MS = 5_000; // the wait before the one retry of a 429 that names no reset time
const RATE_WAIT_CAP_MS = 60_000;
const RENAME_BACKOFF_MS = [250, 500, 1000, 2000, 2000]; // six tries in all (antivirus and indexers hold new files)
// A connection cut in the middle of a file is resumed on the same host from the kept `.part` (a Range request), after these
// waits: three tries in a row that add no byte end it, a try that adds bytes starts the count again (a 2 GB wheel on a line
// that drops now and then still finishes in the same run instead of being fetched again from byte 0 later).
const RESUME_BACKOFF_MS = [1000, 3000, 9000];
const RESUME_TRIES_CAP = 24; // a hard ceiling on resumes of one source, progress or not
const RESUMABLE_KINDS = new Set(["reset", "network", "timeout", "stall", "other"]);
const RENAME_RETRY_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const EXECUTABLE_FILE =
  /\.(?:exe|msi|msix|msixbundle|appx|appxbundle|dll|sys|bat|cmd|com|scr|ps1|psm1|vbs|jar|lnk)$/i;
const IPV6_FAILURE = /ENETUNREACH|EHOSTUNREACH|EADDRNOTAVAIL|EAFNOSUPPORT/;
const NETWORK_FAILURE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EPROTO|CERT_|certificate|TLS|SSL|UND_ERR_|socket|fetch failed|offline:|TIMEOUT|no response/i;

const hostOf = (url) => {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
};

/** The Hugging Face token goes to huggingface.co and hf.co hosts only, never to a mirror or a proxy. */
function authHeadersFor(url, token) {
  if (!token) return {};
  return HF_AUTH_HOSTS.test(hostOf(url)) ? { authorization: `Bearer ${token}` } : {};
}

/** A repo file path for a URL: every segment encoded (`#`, `?`, `&` and `+` included), the slashes kept. */
function encodeRepoPath(file) {
  return String(file).split("/").map(encodeURIComponent).join("/");
}

const LONGEST_PART_SUFFIX = ".part.src.json".length;

/** A Windows path past the old 260-character limit gets the `\\?\` prefix; any other path is left as it is. */
function longPath(file, platform = process.platform) {
  const p = platform === "win32" ? path.win32 : path;
  const full = p.resolve(String(file));
  // The longest side file of a part is `.part.src.json` (14 characters): it must stay under 260 too.
  if (platform !== "win32" || full.length + LONGEST_PART_SUFFIX < 260 || full.startsWith("\\\\?\\"))
    return full;
  return full.startsWith("\\\\") ? `\\\\?\\UNC\\${full.slice(2)}` : `\\\\?\\${full}`;
}

/**
 * The sources a download may use, in order. A mirror or a proxy is only used when the file
 * has a pinned SHA-256 (its bytes can be checked); a third-party proxy also needs FRIDAY_GH_PROXY=1 and never carries
 * an executable; every source must be on the allowlist of config/download-hosts.json. Returns `{ use, skipped }`.
 */
function planSources(
  sources,
  { sha256 = "", fileName = "", env = process.env, officialOffList = false } = {},
) {
  const pinned = /^[0-9a-f]{64}$/i.test(String(sha256 || ""));
  const executable = EXECUTABLE_FILE.test(String(fileName || ""));
  const proxyHosts = (() => {
    try {
      return safety.hostPolicy().ghProxyHosts || [];
    } catch {
      return [];
    }
  })();
  const use = [];
  const skipped = [];
  const seen = new Set();
  for (const raw of Array.isArray(sources) ? sources : []) {
    const url = String(raw?.url || "");
    const host = String(raw?.host || hostOf(url)).toLowerCase();
    const kind = String(raw?.kind || "official");
    if (seen.has(url)) continue;
    seen.add(url);
    let why = "";
    if (!/^https:\/\//i.test(url) || !host) why = "not an https url";
    else if (kind === "proxy" && String(env.FRIDAY_GH_PROXY || "") !== "1")
      why = "third-party proxies are off (FRIDAY_GH_PROXY=1 turns them on)";
    else if (kind === "proxy" && executable)
      why = "an executable never comes through a third-party proxy";
    else if (kind !== "official" && !pinned)
      why = "no pinned SHA-256, so a copy from another host cannot be checked";
    else {
      try {
        const check = () => safety.assertAllowedUrl(url, kind === "proxy" ? proxyHosts : []);
        // A caller that picked the official URL itself (setup's installer list) passes `officialOffList`.
        if (kind === "official") {
          if (!officialOffList) check();
        } else safety.withOptInMirror(check);
      } catch (err) {
        why = String(err?.message || err);
      }
    }
    if (why) skipped.push({ url, host, kind, why });
    else use.push({ url, host, kind });
  }
  return { use, skipped };
}

/** What went wrong with one try, as the fallback rules see it. */
function classifyFailure(err, stalled = false) {
  if (err?.code === "PAUSE" || err?.code === "CANCEL") return { kind: "abort", status: 0 };
  if (stalled || err?.code === "STALL") return { kind: "stall", status: 0 };
  if (err?.code === "SHA_MISMATCH") return { kind: "hash", status: 0 };
  if (err?.code === "ENOSPC") return { kind: "disk", status: 0 };
  const got = netCause.classifyNetworkError(err);
  const status = got.status;
  if (got.kind === "rate") return { kind: "rate", status };
  if (got.kind === "forbidden" || got.kind === "unauthorized") return { kind: "forbidden", status };
  if (got.kind === "notfound") return { kind: "notfound", status };
  if (got.kind === "server") return { kind: "server", status };
  if (got.kind === "ipv6") return { kind: "ipv6", status };
  if (["cert", "dns", "timeout", "reset", "refused", "tls", "proxy"].includes(got.kind)) {
    return { kind: got.kind, status };
  }
  if (got.kind === "network" || NETWORK_FAILURE.test(String(err?.message || ""))) {
    return { kind: "network", status };
  }
  return { kind: "other", status };
}

const FAILURE_LABEL = {
  rate: "rate limited (429)",
  forbidden: "refused (403)",
  notfound: "not found (404)",
  server: "server error",
  cert: "certificate not trusted",
  dns: "DNS lookup failed",
  timeout: "timed out",
  reset: "connection reset",
  refused: "connection refused",
  proxy: "proxy refused the request",
  tls: "TLS handshake failed",
  network: "network error",
  ipv6: "IPv6 route unreachable",
  hash: "SHA-256 mismatch",
  size: "wrong size",
  other: "failed",
};

/**
 * An error's text with the cause it carries: undici's bare "fetch failed" becomes "fetch failed (ENOTFOUND)", so a
 * reader that classifies text (voiceInstall.classifyDownloadError) still sees DNS, a timeout, a reset or an IPv6 route.
 */
function errorText(err) {
  const message = String(err?.message || err);
  const word = typeof netCause.causeWord === "function" ? netCause.causeWord(err) : "";
  return word && !message.includes(word) ? `${message} (${word})` : message;
}

/** The final message of a download that ran out of retries: the true cause first, never a guess that the PC is offline. */
function describeFailure(err) {
  const message = String(err?.message || err);
  const got = netCause.classifyNetworkError(err);
  return got.network ? `${netCause.describeNetworkError(err)}` : message;
}

/** The wait a 429 asks for (Retry-After seconds or date, or a rate-limit reset), capped; a default when it names none. */
function rateWaitMs(err, now = Date.now()) {
  const direct = Number(err?.retryAfterMs);
  if (Number.isFinite(direct) && direct >= 0) return Math.min(direct, RATE_WAIT_CAP_MS);
  const header = String(err?.retryAfter ?? "").trim();
  if (/^\d+$/.test(header)) return Math.min(Number(header) * 1000, RATE_WAIT_CAP_MS);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.min(Math.max(0, date - now), RATE_WAIT_CAP_MS);
  return RATE_WAIT_MS;
}

/** Move a verified `.part` into place, retrying while Windows (antivirus, the indexer) still holds the file. */
async function renameWithRetry(from, to, deps = {}) {
  const rename = deps.rename || fs.renameSync;
  const wait = deps.sleep || sleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(from, to);
      return { ok: true, attempts: attempt + 1 };
    } catch (err) {
      if (err?.code === "EXDEV") {
        const moved = voicePins.moveVerified(from, to);
        if (!moved.ok)
          throw new Error(`could not put ${path.basename(to)} in place: ${moved.error}`);
        return { ok: true, attempts: attempt + 1 };
      }
      if (!RENAME_RETRY_CODES.has(err?.code) || attempt >= RENAME_BACKOFF_MS.length) throw err;
      await wait(RENAME_BACKOFF_MS[attempt]);
    }
  }
}

/** Flush a finished `.part` to the disk before it is hashed and renamed. */
function fsyncFile(file, io = fs) {
  const fd = io.openSync(file, "r+");
  try {
    io.fsyncSync(fd);
  } finally {
    io.closeSync(fd);
  }
}

/** `fsyncFile` off the event loop (a real file system); an injected `io` keeps the synchronous call. */
function fsyncFileAsync(file, io = fs) {
  if (io !== fs) return Promise.resolve().then(() => fsyncFile(file, io));
  return fsp.open(file, "r+").then(async (handle) => {
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  });
}

function findOnPath(name, env = process.env, exists = fs.existsSync, platform = process.platform) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const dirs = String(env.PATH || env.Path || "").split(p.delimiter);
  const names = platform === "win32" ? [`${name}.exe`, name] : [name];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const candidate of names) {
      const full = p.join(dir, candidate);
      if (exists(full)) return full;
    }
  }
  return null;
}

/**
 * The optional aria2c accelerator (GPL, a separate process, never bundled): only with a pinned SHA-256, only when
 * aria2c is on PATH and FRIDAY_ARIA2 is not 0, and never for a request that carries the Hugging Face token (a token
 * is not put on a command line).
 */
function aria2Plan({ sha256, env = process.env, which = findOnPath, headers = {} } = {}) {
  if (String(env.FRIDAY_ARIA2 ?? "") === "0") return null;
  if (!/^[0-9a-f]{64}$/i.test(String(sha256 || ""))) return null;
  if (headers.authorization) return null;
  const bin = which("aria2c", env);
  return bin ? { bin } : null;
}

function aria2Args({ url, part, sha256 }) {
  return [
    "-x",
    "16",
    "-s",
    "16",
    "-k",
    "5M",
    `--checksum=sha-256=${String(sha256).toLowerCase()}`,
    "--continue=true",
    "--allow-overwrite=true",
    "--auto-file-renaming=false",
    "--file-allocation=none",
    "--summary-interval=1",
    "--console-log-level=warn",
    // One plain file from one URL: never follow a torrent or metalink answer, never join the
    // DHT or local peer discovery, never read the owner's ~/.aria2/aria2.conf, fail over to FRIDAY's own chain.
    "--follow-torrent=false",
    "--follow-metalink=false",
    "--enable-dht=false",
    "--enable-dht6=false",
    "--bt-enable-lpd=false",
    "--no-conf=true",
    "--max-tries=1",
    "-d",
    path.dirname(part),
    "-o",
    path.basename(part),
    url,
  ];
}

const ARIA2_UNITS = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 };
/** `done` and `total` bytes of an aria2c summary line (`[#1 4.0MiB/33MiB(12%) CN:16 DL:9.1MiB]`), or null. */
function parseAria2Progress(line) {
  const m = /(\d+(?:\.\d+)?)(B|KiB|MiB|GiB)\/(\d+(?:\.\d+)?)(B|KiB|MiB|GiB)/.exec(String(line));
  if (!m) return null;
  const done = Math.round(Number(m[1]) * ARIA2_UNITS[m[2]]);
  const total = Math.round(Number(m[3]) * ARIA2_UNITS[m[4]]);
  return { done, total };
}

function aria2Transfer(ctx, bin, spawnImpl = require("node:child_process").spawn) {
  return new Promise((resolve, reject) => {
    // A download stopped before the accelerator started never starts it: nothing would stop it afterwards.
    if (ctx.signal?.aborted) {
      reject(ctx.signal.reason || new Error("aborted"));
      return;
    }
    const child = spawnImpl(bin, aria2Args(ctx), {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stop = () => child.kill();
    ctx.signal?.addEventListener("abort", stop, { once: true });
    const read = (chunk) => {
      for (const line of String(chunk).split(/\r?\n|\r/)) {
        const got = parseAria2Progress(line);
        if (got) ctx.onBytes(got.done, got.total);
      }
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.on("error", reject);
    child.on("close", (code) => {
      ctx.signal?.removeEventListener("abort", stop);
      if (ctx.signal?.aborted) reject(ctx.signal.reason || new Error("aborted"));
      else if (code === 0) resolve();
      else reject(new Error(`aria2c exited with code ${code}`));
    });
  });
}

/** The Node engine for one source: parallel 8 MB ranges, its own per-connection stall check, the part kept as is. */
async function engineTransfer(ctx) {
  const options = {
    signal: ctx.signal,
    keepPart: true,
    // A host known to ignore Range is read as one plain stream, with no Range request to be refused.
    ...(ctx.noRange ? { forceSingle: true } : {}),
    sha256: ctx.sha256 || undefined,
    maxSegments: ctx.connections,
    startConnections: Math.min(START_CONNECTIONS, ctx.connections),
    stallMs: ctx.stallMs,
    onEvent: (event) => {
      if (event && typeof event.bytesDone === "number")
        ctx.onBytes(event.bytesDone, event.bytesTotal || 0);
    },
  };
  try {
    return await downloadOnce(ctx.url, ctx.dest, options);
  } catch (err) {
    if (err?.code !== "NO_RANGE") throw err;
    ctx.onNoRange?.();
    return downloadOnce(ctx.url, ctx.dest, { ...options, forceSingle: true });
  }
}

const sizeOf = (file, io = fs) => {
  try {
    return io.statSync(file).size;
  } catch {
    return 0;
  }
};

/** The bytes a part really holds: its range table's count for a sparse pool part, else its size. */
function keptOf(part, table, io = fs) {
  const saved = readJson(table, io);
  if (Array.isArray(saved?.segments)) {
    return saved.segments.reduce((n, row) => n + (Number(row?.got) > 0 ? Number(row.got) : 0), 0);
  }
  return sizeOf(part, io);
}

function readJson(file, io = fs) {
  try {
    return JSON.parse(io.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// ---------------------------------------------- one downloader per destination
// A `.part` has one writer. The lock is a file next to it (`<dest>.part.lock`, created exclusively, holding the pid and
// the start time, touched every 30 s while the download runs): a second download of the same target waits for the first
// instead of writing into the same part, and a lock whose process is gone, or that nobody has touched for five minutes
// (a reused pid), is taken over. The lock only guards: a folder it cannot be written into never stops a download.
const LOCK_STALE_MS = 5 * 60 * 1000;
const LOCK_BEAT_MS = 30_000;
const LOCK_POLL_MS = 250;
const LOCK_WAIT_MS = 15 * 60 * 1000;
const SWEEP_AGE_MS = 7 * 24 * 3600 * 1000;
const LEFTOVER = /(?:\.part(?:\.json|\.src\.json|\.aria2)?|\.unpack-[^\\/]*)$/i;

function pidAlive(pid) {
  if (!(Number(pid) > 0)) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    // EPERM: the process exists and belongs to someone else.
    return err?.code === "EPERM";
  }
}

/** `{ pid, live }` of the lock file at `file`; `live` is false for a lock that can be taken over. */
function inspectLock(file, deps = {}) {
  const io = deps.fs || fs;
  const now = (deps.now || Date.now)();
  let mtime = 0;
  try {
    mtime = io.statSync(file).mtimeMs;
  } catch {
    return { pid: 0, live: false };
  }
  let pid = 0;
  try {
    pid = Number(JSON.parse(io.readFileSync(file, "utf8")).pid) || 0;
  } catch {
    // A lock being written has no content yet; a young one is respected, an old one is debris.
    return { pid: 0, live: now - mtime < 10_000 };
  }
  const alive = (deps.isAlive || pidAlive)(pid);
  return { pid, live: alive && now - mtime < LOCK_STALE_MS };
}

/**
 * Take the lock of one destination. Resolves `{ release(), waited }`; waits (polling) while a live holder has it and
 * rejects with `code: "LOCKED"` after `waitMs` (15 min), or with the abort of `signal`. `deps` injects fs, clock, sleep,
 * pid, the liveness check and the heartbeat timers.
 */
async function acquireDestLock(dest, deps = {}) {
  const io = deps.fs || fs;
  const now = deps.now || Date.now;
  const wait = deps.sleep || sleep;
  const pid = deps.pid || process.pid;
  const timers = deps.timers || { set: setInterval, clear: clearInterval };
  const file = `${dest}.part.lock`;
  const limit = Number(deps.waitMs) > 0 ? Number(deps.waitMs) : LOCK_WAIT_MS;
  const started = now();
  let waited = false;
  for (;;) {
    try {
      const fd = io.openSync(file, "wx");
      try {
        io.writeSync(fd, JSON.stringify({ pid, startedAt: now() }));
      } finally {
        io.closeSync(fd);
      }
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") return { waited, release() {} };
      const holder = inspectLock(file, deps);
      if (!holder.live) {
        try {
          io.rmSync(file, { force: true });
        } catch {
          /* the next round sees what is left */
        }
        continue;
      }
      if (deps.signal?.aborted) throw abortError(deps.signal);
      if (now() - started >= limit) {
        throw Object.assign(
          new Error(
            `another download of ${path.basename(dest)} is running (pid ${holder.pid}); try again when it has finished`,
          ),
          { code: "LOCKED" },
        );
      }
      waited = true;
      await wait(LOCK_POLL_MS);
    }
  }
  const beat = timers.set(() => {
    try {
      const at = new Date(now());
      io.utimesSync(file, at, at);
    } catch {
      /* a missed beat is made up by the next one */
    }
  }, LOCK_BEAT_MS);
  if (beat && typeof beat.unref === "function") beat.unref();
  let released = false;
  return {
    waited,
    release() {
      if (released) return;
      released = true;
      timers.clear(beat);
      try {
        // Only a lock this process wrote is removed: a taken-over one belongs to its new holder.
        if (Number(JSON.parse(io.readFileSync(file, "utf8")).pid) === pid)
          io.rmSync(file, { force: true });
      } catch {
        /* already gone */
      }
    },
  };
}

/**
 * Remove the leftovers of abandoned downloads from `dir`: `.part`, `.part.json`, `.part.src.json`, `.part.aria2` and
 * `.unpack-*` entries not touched for seven days, plus the stale lock files of dead processes. A part that a live lock
 * holds, with its side files, stays. Never throws. Resolves `{ removed: [names] }`.
 */
function sweepStaleLeftovers(dir, deps = {}) {
  const io = deps.fs || fs;
  const now = (deps.now || Date.now)();
  const maxAge = Number(deps.maxAgeMs) > 0 ? Number(deps.maxAgeMs) : SWEEP_AGE_MS;
  const removed = [];
  let names = [];
  try {
    names = io.readdirSync(dir);
  } catch {
    return { removed };
  }
  const held = new Set();
  for (const name of names) {
    if (!name.endsWith(".part.lock")) continue;
    const lock = path.join(dir, name);
    if (inspectLock(lock, deps).live) held.add(name.slice(0, -".lock".length));
    else if (now - (io.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? now) > maxAge) {
      try {
        io.rmSync(lock, { force: true });
        removed.push(name);
      } catch {
        /* left for the next sweep */
      }
    }
  }
  for (const name of names) {
    if (!LEFTOVER.test(name)) continue;
    const base = name.replace(/\.(?:json|src\.json|aria2)$/i, "");
    if (held.has(base)) continue;
    const file = path.join(dir, name);
    try {
      const stat = io.statSync(file);
      if (now - stat.mtimeMs <= maxAge) continue;
      io.rmSync(file, { recursive: true, force: true });
      removed.push(name);
    } catch {
      /* in use or already gone: the next sweep tries again */
    }
  }
  return { removed };
}

/** The lock and the sweep of one destination, for the two entry points that write a `.part`. */
async function guardDest(dest, deps = {}) {
  const lock = await acquireDestLock(dest, deps);
  try {
    sweepStaleLeftovers(path.dirname(dest), deps);
  } catch {
    /* the sweep is housekeeping */
  }
  return lock;
}

/**
 * Download one file from an ordered list of sources (IC-3):
 *   fetchWithFallback({ id, sources: [{ url, kind, host }], sha256, bytes, destDir, fileName?, onProgress, onNotice?,
 *                       stallMs?, class?, probe?, hfToken?, signal? })
 *   -> { ok, source, bytes, sha256Ok, elapsedMs, triedSources[], notices[], skipped[], error? }
 * `onProgress` gets `{ id, source, done, total|null, speedBps, etaS|null, phase }` with phase probing, downloading or
 * verifying. The rules (docs/FRIDAY_BUILD_AND_RELEASE.md, download layer): a source switches on a stall (no byte for
 * `stallMs`: models 20 s, installers and wheels 30 s, the HF client 60 s), on 5xx, on a DNS, TLS or connect error and
 * on a hash or size mismatch (the `.part` is removed first); a 429 waits once for its reset, a 429 or 403 drops the
 * connections to 4 and then 1 before the source is given up; an IPv6 route failure retries once IPv4-first. A `.part`
 * is resumed only on the same host while its ETag, Last-Modified and size still agree. `deps` injects the transfer,
 * head, clock, timers, sleep, hashing, rename, fs and the IPv4 switch for tests.
 */
async function fetchWithFallback(opts = {}, deps = {}) {
  const guard = {};
  try {
    return await fetchFromSources(opts, deps, guard);
  } finally {
    guard.lock?.release();
  }
}

async function fetchFromSources(opts, deps, guard) {
  const now = deps.now || Date.now;
  const wait = deps.sleep || sleep;
  const timers = deps.timers || { set: setInterval, clear: clearInterval };
  const io = deps.fs || fs;
  const env = deps.env || process.env;
  const started = now();
  const id = String(opts.id || "");
  const sha = String(opts.sha256 || "").toLowerCase();
  const expectBytes = Number(opts.bytes) || 0;
  const first = Array.isArray(opts.sources) ? opts.sources[0] : null;
  let fileName = String(opts.fileName || "");
  if (!fileName && first?.url) {
    try {
      fileName = decodeURIComponent(path.posix.basename(new URL(first.url).pathname));
    } catch {
      fileName = "";
    }
  }
  const tried = [];
  const notices = [];
  const done = (ok, extra = {}) => ({
    ok,
    source: null,
    bytes: 0,
    sha256Ok: false,
    elapsedMs: Math.max(0, now() - started),
    triedSources: tried,
    notices,
    skipped: plan.skipped,
    ...extra,
  });
  const plan =
    fileName && !/[\\/]/.test(fileName) && fileName !== "." && fileName !== ".."
      ? planSources(opts.sources, {
          sha256: sha,
          fileName,
          env,
          officialOffList: opts.officialOffList === true,
        })
      : { use: [], skipped: [] };
  if (!opts.destDir) return done(false, { error: "no destination folder" });
  if (!plan.use.length) return done(false, { error: "no usable source" });
  if (opts.probe) plan.use = netProbe.orderSources(plan.use, opts.probe);
  const dest = longPath(path.join(String(opts.destDir), fileName), deps.platform);
  const part = `${dest}.part`;
  const table = `${part}.json`;
  const meta = `${part}.src.json`;
  const dropPart = () => {
    for (const file of [part, table, meta, `${part}.aria2`]) io.rmSync(file, { force: true });
  };
  try {
    io.mkdirSync(String(opts.destDir), { recursive: true });
    (deps.assertRoom || assertDiskRoom)(
      String(opts.destDir),
      Math.max(0, expectBytes - sizeOf(part, io)),
    );
  } catch (err) {
    return done(false, { error: String(err?.message || err), code: err?.code || "" });
  }
  // One writer per `.part` (a fake `deps.fs` has no real folder to lock, so a test double skips it).
  if (!deps.fs) {
    try {
      guard.lock = await guardDest(dest, {
        now,
        sleep: wait,
        signal: opts.signal,
        ...(deps.lock || {}),
      });
    } catch (err) {
      return done(false, { error: String(err?.message || err), code: err?.code || "" });
    }
  }
  // A line measured slow or crawling (electron/net-line.cjs) is given the longer silence its tier names; an unmeasured or
  // ordinary line keeps the waits made for it. The caller's own stall window always wins. The line is read from the run's
  // record under the FRIDAY folder (`opts.root`, else FRIDAY_ROOT), the same place the counter below writes to: the folder
  // the file lands in holds no record of the line.
  const line = opts.line || (deps.fs || deps.transfer ? null : lineOf(opts.root, env));
  const slowLine = lineTrusted(line) && (line.tier === "slow" || line.tier === "crawl");
  const stallMs =
    Number(opts.stallMs) > 0
      ? Number(opts.stallMs)
      : Math.max(
          FALLBACK_STALL_MS[opts.class || "model"] || 20_000,
          slowLine ? Number(line.stallMs) || 0 : 0,
        );
  const tally = runCount("model-download", opts.root, env);
  let tallied = null;
  const emit = (source, phase, got, total, speedBps = 0, etaS = null) =>
    opts.onProgress?.({
      id,
      source: source.host,
      done: got,
      total: total || null,
      speedBps,
      etaS,
      phase,
    });
  const notice = (line) => {
    notices.push(line);
    opts.onNotice?.(line);
  };
  const head = deps.head || ((source) => headInfo(source.url, opts.signal));
  const hashOf = deps.hashFile || ((file) => hashFileAsync(file));
  const preferIPv4 =
    deps.preferIPv4 || (() => require("node:dns").setDefaultResultOrder("ipv4first"));
  let ipv4 = false;
  const total = plan.use.length;

  for (let index = 0; index < total; index += 1) {
    const source = plan.use[index];
    const next = plan.use[index + 1];
    const entry = { url: source.url, host: source.host, kind: source.kind, outcome: "", error: "" };
    tried.push(entry);
    const switchTo = (line) => {
      if (next) notice(`${line}, trying ${next.host} (fallback ${index + 2}/${total})`);
    };

    // A part is resumed only on the host that wrote it, while that host still serves the same file.
    emit(source, "probing", 0, expectBytes);
    const facts = await Promise.resolve()
      .then(() =>
        source.kind === "official" ? head(source) : safety.withOptInMirror(() => head(source)),
      )
      .catch(() => ({ ok: false }));
    const kept = readJson(meta, io);
    const same =
      kept &&
      facts?.ok &&
      kept.host === source.host &&
      // A transport that checks the resumed range itself (scripts/fetch-file.cjs) says so; the hash still decides.
      (facts.selfValidating === true ||
        (Number(kept.size) === Number(facts.size) &&
          ((kept.etag && kept.etag === facts.etag) ||
            (!kept.etag && kept.lastModified && kept.lastModified === facts.lastModified))));
    if (!same) dropPart();
    try {
      io.writeFileSync(
        meta,
        JSON.stringify({
          host: source.host,
          etag: facts?.etag || "",
          lastModified: facts?.lastModified || "",
          size: Number(facts?.size) || 0,
        }),
      );
    } catch {
      /* the note only allows a later resume */
    }

    // A host that ignores Range gets one plain connection: parallel ranges there only fail and start over.
    const noRange = netProbe.rangeless(opts.probe, source.host);
    let connections = noRange
      ? 1
      : slowLine
        ? Math.max(1, Number(line.connections) || MAX_SEGMENTS)
        : MAX_SEGMENTS;
    let waited = false;
    // Resumes of a cut connection on this source: in a row without progress, in all; the furthest byte count the transfer
    // reported (a pool part is sparse, its size says nothing) and that count before the last try.
    let resumesIdle = 0;
    let resumes = 0;
    let reached = 0;
    let reachedBefore = 0;
    for (;;) {
      const control = new AbortController();
      const link = () => control.abort(opts.signal.reason);
      if (opts.signal?.aborted) link();
      else opts.signal?.addEventListener("abort", link, { once: true });
      let lastDone = -1;
      let lastAt = now();
      let sampleAt = lastAt;
      let sampleDone = null;
      let speed = 0;
      let stalled = false;
      const onBytes = (got, size) => {
        const at = now();
        // A transport that starts again below its old mark (the accelerator failed, the engine restarts) is alive:
        // the watchdog and the speed sample start again from the new count.
        if (got !== lastDone) {
          lastDone = got;
          lastAt = at;
        }
        if (got > reached) reached = got;
        // The first report may carry bytes a resumed part already held: speed is measured from it, not from zero.
        if (sampleDone === null || got < sampleDone) {
          sampleDone = got;
          sampleAt = at;
        }
        if (at - sampleAt >= 1000) {
          speed = Math.max(0, ((got - sampleDone) * 1000) / (at - sampleAt));
          sampleAt = at;
          sampleDone = got;
        }
        const left = (size || expectBytes) - got;
        emit(
          source,
          "downloading",
          got,
          size || expectBytes,
          Math.round(speed),
          speed > 0 && left > 0 ? Math.ceil(left / speed) : null,
        );
      };
      const tick = timers.set(
        () => {
          if (stalled || now() - lastAt < stallMs) return;
          stalled = true;
          control.abort(
            Object.assign(new Error(`no data for ${Math.round(stallMs / 1000)} s`), {
              code: "STALL",
            }),
          );
        },
        Math.max(50, Math.min(1000, Math.floor(stallMs / 4))),
      );
      const headers = authHeadersFor(source.url, opts.hfToken);
      const ctx = {
        id,
        source,
        url: source.url,
        dest,
        part,
        signal: control.signal,
        onBytes,
        connections,
        noRange,
        onNoRange: () => netProbe.learnRangeless(source.host, opts.probe),
        headers,
        sha256: sha,
        bytes: expectBytes,
        stallMs,
      };
      let failure = null;
      try {
        const accel =
          deps.transfer || noRange
            ? null
            : aria2Plan({ sha256: sha, env, which: deps.which, headers });
        const run = async () => {
          if (deps.transfer) return deps.transfer(ctx);
          if (accel) {
            try {
              // The accelerator's bytes are counted here (the Node engine counts its own).
              const counting = {
                ...ctx,
                onBytes: (got, size) => {
                  if (tallied === null) tallied = got;
                  else if (got > tallied) {
                    tally.add(got - tallied);
                    tallied = got;
                  }
                  ctx.onBytes(got, size);
                },
              };
              return await aria2Transfer(counting, accel.bin, deps.spawn);
            } catch (err) {
              if (control.signal.aborted) throw err;
              // The accelerator is only a faster road: the Node engine takes the same source when it fails.
            }
          }
          return engineTransfer(ctx);
        };
        await (source.kind === "official" ? run() : safety.withOptInMirror(run));
      } catch (err) {
        failure =
          control.signal.aborted && control.signal.reason && !opts.signal?.aborted
            ? control.signal.reason
            : err;
      } finally {
        timers.clear(tick);
        opts.signal?.removeEventListener("abort", link);
      }

      if (!failure) {
        emit(source, "verifying", sizeOf(part, io), expectBytes);
        // The flush to the disk runs beside the hash (the hash reads the file from the cache while the disk writes), not
        // before it: a multi-gigabyte file no longer waits for the one and then the other, and the flush no longer blocks
        // the event loop. A part that cannot be flushed is still checked below.
        const flushing = (
          deps.fsync ? Promise.resolve().then(() => deps.fsync(part, io)) : fsyncFileAsync(part, io)
        ).catch(() => {});
        const size = sizeOf(part, io);
        let mismatch = false;
        if (!(expectBytes && size !== expectBytes) && sha) {
          const [have] = await Promise.all([hashOf(part), flushing]);
          mismatch = have !== sha;
        } else await flushing;
        if (expectBytes && size !== expectBytes) {
          failure = Object.assign(new Error(`got ${size} of ${expectBytes} bytes`), {
            code: "SIZE",
          });
        } else if (mismatch) {
          failure = Object.assign(new Error(`checksum mismatch for ${fileName}`), {
            code: "SHA_MISMATCH",
          });
        } else {
          try {
            await renameWithRetry(part, dest, {
              rename: deps.rename || io.renameSync,
              sleep: wait,
            });
          } catch (err) {
            entry.outcome = "rename";
            entry.error = String(err?.message || err);
            return done(false, { error: entry.error, code: err?.code || "" });
          }
          for (const file of [meta, table, `${part}.aria2`]) io.rmSync(file, { force: true });
          entry.outcome = "ok";
          return done(true, { source, bytes: size, sha256Ok: Boolean(sha), path: dest });
        }
      }

      if (opts.signal?.aborted) {
        entry.outcome = "aborted";
        return done(false, { error: "stopped", code: opts.signal.reason?.code || "CANCEL" });
      }
      const { kind, status } =
        failure.code === "SIZE" ? { kind: "size", status: 0 } : classifyFailure(failure, stalled);
      entry.error = String(failure?.message || failure);
      if (kind === "abort" || kind === "disk") {
        entry.outcome = kind;
        return done(false, { error: entry.error, code: failure.code || "" });
      }
      if (kind === "rate" && !waited) {
        waited = true;
        connections = Math.min(connections, 4);
        await wait(rateWaitMs(failure, now()));
        continue;
      }
      if ((kind === "rate" || kind === "forbidden") && connections > 1) {
        connections = connections > 4 ? 4 : 1;
        continue;
      }
      if (kind === "ipv6" && !ipv4) {
        ipv4 = true;
        try {
          preferIPv4();
        } catch {
          /* an older runtime keeps its own order */
        }
        continue;
      }
      // A cut mid-file keeps its bytes: resume them on this host (another host cannot continue this part). A stall with
      // another host left still switches, as before; a cut before any byte arrived (a pool part is sparse, so its size alone
      // is no proof: its range table says what it holds), a refusal or wrong bytes never come here.
      if (
        RESUMABLE_KINDS.has(kind) &&
        keptOf(part, table, io) > 0 &&
        (kind !== "other" || failure?.keepPart === true) &&
        !(kind === "stall" && next)
      ) {
        if (reached > reachedBefore) resumesIdle = 0;
        reachedBefore = reached;
        if (resumesIdle < RESUME_BACKOFF_MS.length && resumes < RESUME_TRIES_CAP) {
          const pause = RESUME_BACKOFF_MS[resumesIdle];
          resumesIdle += 1;
          resumes += 1;
          notice(
            `${FAILURE_LABEL[kind] || "connection lost"} after ${(reached / 1e6).toFixed(1)} MB, resuming from ${source.host} in ${Math.round(pause / 1000)} s (${resumesIdle}/${RESUME_BACKOFF_MS.length})`,
          );
          // A stop during the wait ends it at once (the real wait is up to 9 s); the part stays for the next run.
          await new Promise((resume) => {
            if (opts.signal?.aborted) return resume();
            const over = () => {
              opts.signal?.removeEventListener("abort", over);
              resume();
            };
            opts.signal?.addEventListener("abort", over, { once: true });
            Promise.resolve(wait(pause)).then(over, over);
          });
          if (opts.signal?.aborted) {
            entry.outcome = "aborted";
            return done(false, { error: "stopped", code: opts.signal.reason?.code || "CANCEL" });
          }
          continue;
        }
      }
      entry.outcome = kind;
      if (kind === "hash" || kind === "size") dropPart();
      if (kind === "stall") switchTo(`no data for ${Math.round(stallMs / 1000)} s`);
      else if (kind === "server") switchTo(`server error (HTTP ${status}) from ${source.host}`);
      else switchTo(`${FAILURE_LABEL[kind] || "failed"} from ${source.host}`);
      break;
    }
  }
  const last = tried[tried.length - 1];
  // A part with bytes stays for the next run; with none, its side files (source note, range table) go too.
  if (sizeOf(part, io) === 0) dropPart();
  return done(false, { error: last?.error || "every source failed" });
}

// ------------------------------------------------------------------- ollama
async function ollamaReachable(signal) {
  try {
    const res = await fetch(`${OLLAMA}/api/tags`, { signal });
    return res.ok;
  } catch {
    return false;
  }
}

/** sha256 of a file without blocking the main process (a GGUF is gigabytes). A signal stops the read at once. */
function hashFileAsync(file, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const total = fs.statSync(file).size || 1;
    let done = 0;
    const stream = fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 });
    const stop = () => stream.destroy(abortError(signal));
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    stream
      .on("data", (chunk) => {
        hash.update(chunk);
        done += chunk.length;
        onProgress?.(done / total);
      })
      .on("error", (err) => {
        signal?.removeEventListener("abort", stop);
        reject(err);
      })
      .on("end", () => {
        signal?.removeEventListener("abort", stop);
        resolve(hash.digest("hex"));
      });
  });
}

/** What Ollama said went wrong: its own JSON error, else the HTTP status. */
async function ollamaFailure(res) {
  let detail = "";
  try {
    const text = await res.text();
    try {
      detail = String(JSON.parse(text).error || "");
    } catch {
      detail = text.trim().split("\n").pop() || "";
    }
  } catch {
    /* the status line is all there is */
  }
  return detail ? `HTTP ${res.status}: ${detail.slice(0, 240)}` : `HTTP ${res.status}`;
}

// Importing a GGUF hashes it, uploads it and lets Ollama build the tag: minutes on a slow disk, but never open-ended.
const REGISTER_LIMIT_MS = 30 * 60 * 1000;

/**
 * Register an on-disk GGUF with the local Ollama daemon.
 *
 * Current Ollama no longer reads a file path from a Modelfile: the file is
 * uploaded as a blob (POST /api/blobs/sha256:<digest>) and /api/create names it
 * under `files`. A server too old for blobs still gets the Modelfile form.
 * https://github.com/ollama/ollama/blob/main/docs/api.md
 *
 * `io.mmproj` is the vision projector of the same model: it goes up as a second blob and is named in the same
 * `files` map, and Ollama files it as the projector layer from its GGUF header (the Modelfile has no instruction for
 * it, so a server that only reads a Modelfile registers the language model alone). `io.removeSource` deletes the
 * loose GGUF files once the tag is listed by Ollama, so the model does not stay twice on the disk; the projector copy
 * goes only when `/api/show` confirms the projector. `io.timeoutMs` (default 30 min) ends a registration Ollama never
 * finishes, with the reason in `error`. `io.renderer`, `io.parser` and `io.parameters` are the model family's official
 * Ollama settings, sent with the create call when given. Resolves `{ ok, already?, projector?, removed?, error? }`; never throws.
 */
async function registerGguf(name, file, onEvent, signal, io = {}) {
  const limitMs = Number(io.timeoutMs) > 0 ? Number(io.timeoutMs) : REGISTER_LIMIT_MS;
  const guard = new AbortController();
  const link = () => guard.abort(signal.reason);
  if (signal?.aborted) link();
  else signal?.addEventListener("abort", link, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    guard.abort(new Error("registration timed out"));
  }, limitMs);
  if (typeof timer.unref === "function") timer.unref();
  try {
    const result = await registerOnce(name, file, onEvent, guard.signal, io);
    if (timedOut && !result.ok)
      return {
        ok: false,
        code: "REGISTER_TIMEOUT",
        error: `Ollama did not finish importing ${name} within ${Math.max(1, Math.round(limitMs / 60000))} min; the model file is kept and doctor tries again`,
      };
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", link);
  }
}

/**
 * The official Ollama build of a model names its prompt renderer, output parser and sampling values in the registry
 * manifest. A GGUF that reaches Ollama another way (hf.co, modelscope.cn, a direct file) gets the same three fields, or it
 * answers differently from the registry copy. Families FRIDAY has read are in config/chat-tiers.json `ollamaFamilies`.
 * scripts/prefetch-models.cjs keeps the same rules for the setup path (core/__tests__/model-download-net-edges.test.ts
 * holds the two equal).
 */
const FAMILY_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/i;
const FAMILY_SAMPLING = [
  "temperature",
  "top_k",
  "top_p",
  "min_p",
  "presence_penalty",
  "frequency_penalty",
  "repeat_penalty",
];
const OLLAMA_REGISTRY = "https://registry.ollama.ai";

function chatFamilyTable() {
  try {
    return require("./resource-paths.cjs").readConfigJson("chat-tiers.json", null).value
      ?.ollamaFamilies;
  } catch {
    return null;
  }
}

/** The pinned config of the family a tag belongs to (`qwen3.5:9b` -> `qwen3.5`), or null. */
function pinnedFamilyConfig(tag, table) {
  try {
    const name = String(tag || "").split(":")[0];
    const row = (table ?? chatFamilyTable())?.families?.[name];
    if (!row || typeof row !== "object") return null;
    return {
      ...(row.renderer ? { renderer: String(row.renderer) } : {}),
      ...(row.parser ? { parser: String(row.parser) } : {}),
      ...(row.parameters && typeof row.parameters === "object"
        ? { parameters: { ...row.parameters } }
        : {}),
    };
  } catch {
    return null;
  }
}

/** The family config as the registry says it today, checked field by field; null when it cannot be read or is odd. */
async function registryFamilyConfig(tag, fetchImpl, timeoutMs = 4000) {
  const [name, variant = "latest"] = String(tag || "").split(":");
  if (!FAMILY_NAME.test(name) || !FAMILY_NAME.test(variant)) return null;
  const get = async (rest, accept) => {
    const res = await fetchImpl(`${OLLAMA_REGISTRY}/v2/library/${name}/${rest}`, {
      headers: accept ? { accept } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res && res.ok ? await res.json() : null;
  };
  const digestOf = (row) =>
    /^sha256:[0-9a-f]{64}$/.test(String(row?.digest || "")) ? String(row.digest) : "";
  try {
    const manifest = await get(
      `manifests/${variant}`,
      "application/vnd.docker.distribution.manifest.v2+json",
    );
    const configDigest = digestOf(manifest?.config);
    if (!configDigest) return null;
    const config = await get(`blobs/${configDigest}`);
    const identifier = (value) => value === undefined || FAMILY_NAME.test(String(value));
    if (!config || !identifier(config.renderer) || !identifier(config.parser)) return null;
    if (!config.renderer && !config.parser) return null;
    const paramsLayer = (manifest.layers || []).find(
      (layer) => layer?.mediaType === "application/vnd.ollama.image.params",
    );
    const paramsDigest = digestOf(paramsLayer);
    const raw = paramsDigest ? await get(`blobs/${paramsDigest}`) : null;
    const parameters = Object.fromEntries(
      FAMILY_SAMPLING.filter((key) => Number.isFinite(raw?.[key])).map((key) => [key, raw[key]]),
    );
    return {
      ...(config.renderer ? { renderer: String(config.renderer) } : {}),
      ...(config.parser ? { parser: String(config.parser) } : {}),
      ...(Object.keys(parameters).length ? { parameters } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * The official Ollama config for a model tag: the registry's own manifest when it answers, else the copy pinned in
 * config/chat-tiers.json. Null for a family FRIDAY has not read (such a model is named with a plain copy, as before).
 */
async function officialFamilyConfig(tag, { fetchImpl = fetch, table } = {}) {
  const pinned = pinnedFamilyConfig(tag, table);
  if (!pinned) return null;
  return (await registryFamilyConfig(tag, fetchImpl)) || pinned;
}

/**
 * registerGguf with the family's official config added (`io.renderer`, `io.parser` and `io.parameters` given by the
 * caller win). The registry is asked only for a family FRIDAY has read and only while Ollama answers; a family not
 * listed, or a registry that does not answer, gives the pinned copy or the plain copy as before. Never throws.
 */
async function registerGgufWithFamily(name, file, onEvent, signal, io = {}) {
  let family = null;
  const given = io.renderer || io.parser || io.parameters;
  if (!given && pinnedFamilyConfig(name, io.familyTable)) {
    try {
      family = (await ollamaReachable(signal))
        ? await officialFamilyConfig(name, {
            fetchImpl: io.familyFetch || io.fetch || fetch,
            table: io.familyTable,
          })
        : null;
    } catch {
      family = null;
    }
  }
  const { familyFetch: _fetch, familyTable: _table, ...rest } = io;
  return registerGguf(name, file, onEvent, signal, { ...rest, ...(family || {}) });
}

async function registerOnce(name, file, onEvent, signal, io) {
  // Local Ollama on loopback: plain Node fetch, so a multi-GB blob stream is never replayed through a second stack.
  const call = io.fetch || fetch;
  if (!(await ollamaReachable(signal))) return { ok: false, error: "ollama not running" };
  const mmproj = io.mmproj && fs.existsSync(io.mmproj) ? String(io.mmproj) : "";
  // A split model goes to the engine as all its parts, in order; `file` is the first of them.
  const shards = (Array.isArray(io.shards) ? io.shards : []).filter(
    (part) => part !== file && fs.existsSync(part),
  );
  try {
    // Creating a tag imports the whole file into Ollama's own store, so a tag
    // that is already there is verified by name and left alone.
    if (await tagListed(call, name, signal)) {
      onEvent?.({ status: `already registered with Ollama as ${name}` });
      const removed = io.removeSource ? dropLooseCopies([file], io) : [];
      return { ok: true, already: true, ...(removed.length ? { removed } : {}) };
    }
    const digestOf = async (target, label) =>
      `sha256:${await hashFileAsync(
        target,
        (f) => onEvent?.({ status: `reading ${label} ${Math.round(f * 100)}%` }),
        signal,
      )}`;
    onEvent?.({ status: "reading the model file" });
    const digest = await digestOf(file, "the model file");
    const projectorDigest = mmproj ? await digestOf(mmproj, "the vision projector") : "";
    const uploaded = await uploadBlob(call, file, digest, signal, onEvent);
    if (uploaded === "legacy") return legacyRegister(call, name, file, signal);
    if (uploaded) return { ok: false, error: uploaded };
    const partDigests = {};
    for (const part of shards) {
      const partDigest = await digestOf(part, path.basename(part));
      const sent = await uploadBlob(call, part, partDigest, signal, onEvent);
      if (sent)
        return {
          ok: false,
          error:
            sent === "legacy" ? "this Ollama is too old for a split model; update Ollama" : sent,
        };
      partDigests[path.basename(part)] = partDigest;
    }
    if (mmproj) {
      const extra = await uploadBlob(call, mmproj, projectorDigest, signal, onEvent);
      if (extra && extra !== "legacy") return { ok: false, error: extra };
      if (extra === "legacy") return legacyRegister(call, name, file, signal);
    }
    const res = await call(`${OLLAMA}/api/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: name,
        files: {
          [path.basename(file)]: digest,
          ...partDigests,
          ...(mmproj ? { [path.basename(mmproj)]: projectorDigest } : {}),
        },
        // The family's official prompt renderer, output parser and sampling values (config/chat-tiers.json
        // `ollamaFamilies`): a GGUF registered here then answers like the registry copy. Absent when not given.
        ...(typeof io.renderer === "string" && io.renderer ? { renderer: io.renderer } : {}),
        ...(typeof io.parser === "string" && io.parser ? { parser: io.parser } : {}),
        ...(io.parameters && typeof io.parameters === "object" && !Array.isArray(io.parameters)
          ? { parameters: io.parameters }
          : {}),
        stream: false,
      }),
      signal,
    });
    if (!res.ok) return { ok: false, error: await ollamaFailure(res) };
    onEvent?.({ status: `registered with Ollama as ${name}` });
    const out = { ok: true };
    if (mmproj) out.projector = await projectorKnown(call, name, signal);
    if (io.removeSource && (await tagListed(call, name, signal))) {
      const removed = dropLooseCopies(mmproj && !out.projector ? [file] : [file, mmproj], io);
      if (removed.length) out.removed = removed;
    }
    return out;
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

async function tagListed(call, name, signal) {
  const listed = await call(`${OLLAMA}/api/tags`, { signal });
  if (!listed.ok) return false;
  const have = ((await listed.json()).models || []).map((row) => String(row.name || row.model));
  return have.some((tag) => tag === name || tag === `${name}:latest`);
}

/** Puts one file up as a blob. "" when Ollama holds it, "legacy" on a server without the route, else the error. */
async function uploadBlob(call, file, digest, signal, onEvent) {
  const blob = `${OLLAMA}/api/blobs/${digest}`;
  const have = await call(blob, { method: "HEAD", signal });
  if (have.status !== 404) return have.ok || have.status === 200 ? "" : "legacy";
  onEvent?.({ status: "handing the model file to Ollama" });
  const up = await call(blob, {
    method: "POST",
    headers: { "content-length": String(fs.statSync(file).size) },
    body: require("node:stream").Readable.toWeb(fs.createReadStream(file)),
    duplex: "half",
    signal,
  });
  if (up.status === 404 || up.status === 405) return "legacy";
  return up.ok ? "" : await ollamaFailure(up);
}

/**
 * The sources of a model the chat table knows (`pin`: electron/chat-files.cjs `pinOf`): its own official GGUF with the
 * part that sees goes first, since one file serves both runners. A pin without that part stays behind the registry.
 */
function withOfficialGguf(sources, pin) {
  const list = Array.isArray(sources) ? sources : [];
  if (!pin?.gguf?.repo || !pin.gguf.file) return list;
  const { repo, file } = pin.gguf;
  const eyes = pin.mmproj?.file && (pin.mmproj.repo || repo) === repo ? pin.mmproj.file : "";
  const own = {
    kind: "hf-gguf",
    repo,
    match: [path.posix.basename(file)],
    ...(eyes ? { projector: eyes } : {}),
    label: `Hugging Face · ${repo}`,
  };
  const rest = list.filter((source) => !(source?.kind === "hf-gguf" && source.repo === repo));
  return eyes ? [own, ...rest] : [...rest, own];
}

/** True when `/api/show` says the registered tag carries a projector (vision) layer. */
async function projectorKnown(call, name, signal) {
  try {
    const res = await call(`${OLLAMA}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: name }),
      signal,
    });
    if (!res.ok) return false;
    const body = await res.json();
    return Boolean(body?.projector_info) || (body?.capabilities || []).includes("vision");
  } catch {
    return false;
  }
}

function dropLooseCopies(files, io = {}) {
  const rm = io.rmSync || fs.rmSync;
  const removed = [];
  for (const file of files) {
    if (!file) continue;
    try {
      rm(file, { force: true });
      removed.push(file);
    } catch {
      /* a copy that stays costs disk, nothing else */
    }
  }
  return removed;
}

async function legacyRegister(call, name, file, signal) {
  const res = await call(`${OLLAMA}/api/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, modelfile: `FROM ${file}`, stream: false }),
    signal,
  });
  return res.ok ? { ok: true } : { ok: false, error: await ollamaFailure(res) };
}

function remember(root, job, fields) {
  if (job.persist === false || !root) return;
  const file = job.storePath || path.join(root, "transfers.json");
  const id = String(job.transferId || job.modelId || "transfer");
  const jobs = safety.loadTransfers(file).filter((row) => row.id !== id);
  const row = safety.blankTransfer({
    id,
    modelId: job.modelId,
    sourceUrl: fields.sourceUrl,
    dest: fields.dest,
    bytes: fields.bytes,
    sha256: fields.sha256,
  });
  row.status = fields.status || "queued";
  row.done = Number(fields.done) || 0;
  row.error = fields.error || "";
  safety.saveTransfers(file, [...jobs, row]);
}

// ------------------------------------------------------- pinned model folders
/**
 * A pinned revision that changed over a complete, verified folder keeps that folder whole as `<id>.prev` and starts
 * the new revision beside it, so the working model is never overwritten part way. `keepPrevious(error)` puts the
 * previous revision back when the new one did not verify, and returns the error for the caller to throw.
 */
function beginPinnedSwap(dest, repo, pin, onEvent) {
  const swap = pin ? voicePins.beginRevisionSwap(dest, repo, pin) : { swapped: false, seeded: [] };
  if (swap.swapped) {
    onEvent?.({
      status: `kept the previous verified revision as ${path.basename(swap.prev)}; fetching the pinned revision ${pin.revision.slice(0, 8)}`,
    });
  }
  const keepPrevious = (error) => {
    if (!swap.swapped) return error;
    const back = voicePins.rollbackToPrevious(dest);
    if (back.ok) {
      onEvent?.({
        status: `the pinned revision did not verify; restored the previous verified revision ${back.revision.slice(0, 8)}`,
      });
    } else {
      // The old verified copy is still beside the folder; say where, so it is never a silent loss.
      const note = `the pinned revision did not verify and the previous revision could not restore (${back.error || "unknown reason"}); it is kept as ${path.basename(swap.prev)}`;
      onEvent?.({ status: note });
      console.warn(`[model-download] ${note}`);
    }
    return error;
  };
  return { swap, keepPrevious };
}

/**
 * One single-file helper (Smart Turn, Silero VAD, the wake embedding) from the record the resolver read: the bytes
 * are fetched at the commit URL of that record, held to its official SHA-256 (`lfs.oid`; the first-seen digest of the
 * version when the source lists none) and written beside the old file first, so a refused file never replaces a good
 * one. Reuse: the file on disk already has the resolved SHA-256, nothing is fetched. A source that cannot answer, or
 * a newest commit that lacks the file, keeps the installed copy and says so (`notice`). Never throws.
 * `ctx`: `{ source, root, modelId, deps, onEvent }`; `deps.pinFetch` is the resolver's fetch (a test passes a fixture).
 */
async function installResolvedHelper(ctx) {
  const { source, root, modelId, deps = {}, onEvent } = ctx;
  const record = source.record || {};
  const pinRoot =
    deps.pinRoot !== undefined ? deps.pinRoot : contract.rootFromEnv() || path.dirname(root);
  const name = String(source.fileName || path.basename(new URL(source.url).pathname));
  const dest = path.join(root, modelId, name);
  const have = fs.existsSync(dest);
  const stamp = pinResolver.stampOf(record.id || source.resolveId, { root: pinRoot });
  const before = stamp?.version ? String(stamp.version).slice(0, 8) : "";
  const kept = (why) => ({
    ok: true,
    kept: true,
    path: dest,
    bytes: fs.statSync(dest).size,
    notice: `${modelId}: ${why}; kept${before ? ` ${before}` : " the installed copy"}`,
  });
  if (!record.ok) {
    const lacks = /has no file|no such file|lists no file|no release/i.test(
      String(record.reason || ""),
    );
    const why = lacks
      ? `newest commit lacks ${name}`
      : record.offline === true || !record.reason
        ? "version not re-checked (offline)"
        : `version not re-checked (${clipWords(record.reason, 160)})`;
    if (have) return kept(why);
    return {
      ok: false,
      error: `${modelId}: cannot resolve ${name} (${clipWords(record.reason || "no answer", 220)})`,
    };
  }
  // The public release pages print rounded sizes, so a GitHub answer may carry none: its digest and address still bind it.
  if (!(Number(record.size) > 0) && !/^github-/.test(String(record.source || ""))) {
    if (have) return kept(`newest commit lacks ${name}`);
    return { ok: false, error: `${modelId}: the newest commit lists ${name} with no content` };
  }
  const official = /^[0-9a-f]{64}$/.test(String(record.sha256 || "")) ? record.sha256 : "";
  // The install record vouches for this very file at this commit and digest, and the file is not newer than the
  // record: it is reused with no new hash (the same file is not read again by every stage of every run).
  if (
    have &&
    official &&
    pinResolver.stampCovers(
      source.resolveId,
      dest,
      { version: record.version, sha256: official, bytes: Number(record.size) },
      { root: pinRoot },
    )
  ) {
    onEvent?.({ status: "already on disk", progress: 100 });
    return { ok: true, reused: true, path: dest, bytes: fs.statSync(dest).size, downloaded: 0 };
  }
  if (have && official && hashFile(dest) === official) {
    pinResolver.recordInstall(
      source.resolveId,
      {
        version: record.version,
        sha256: official,
        path: dest,
        url: record.url,
        digestSource: record.digestSource,
      },
      { root: pinRoot },
    );
    onEvent?.({ status: "already on disk", progress: 100 });
    return { ok: true, reused: true, path: dest, bytes: fs.statSync(dest).size, downloaded: 0 };
  }
  if (
    have &&
    !official &&
    stamp &&
    stamp.version === record.version &&
    hashFile(dest) === stamp.sha256
  ) {
    onEvent?.({ status: "already on disk", progress: 100 });
    return { ok: true, reused: true, path: dest, bytes: fs.statSync(dest).size, downloaded: 0 };
  }
  const part = `${dest}.resolve.part`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  onEvent?.({ status: `downloading ${name} (${String(record.version).slice(0, 8)})` });
  const got = await pinResolver.download(record, {
    dest: part,
    root: pinRoot,
    ...(deps.pinFetch ? { fetchImpl: deps.pinFetch } : {}),
  });
  if (!got.ok) {
    fs.rmSync(part, { force: true });
    return { ok: false, error: `${modelId}: ${got.reason || "download refused"}` };
  }
  const size = fs.statSync(part).size;
  // Defender or the indexer may hold the new file for a moment: the move retries EPERM, EBUSY and EACCES.
  require("./safe-write.cjs").renameWithRetry(part, dest);
  pinResolver.recordInstall(
    source.resolveId,
    {
      version: record.version,
      sha256: got.sha256,
      path: dest,
      url: record.url,
      digestSource: got.digestSource,
      ...(have && stamp
        ? { previous: { version: stamp.version, sha256: stamp.sha256, path: stamp.path } }
        : {}),
    },
    { root: pinRoot },
  );
  return {
    ok: true,
    path: dest,
    bytes: size,
    downloaded: size,
    sha256: got.sha256,
    ...(got.firstSeen ? { notice: `${modelId}: first-seen sha256 recorded` } : {}),
  };
}

/**
 * Everything fetched was checked against its pinned SHA-256 as it arrived. Files that were already on disk (not
 * fetched this run) are hashed once, before a folder is certified; then the sizes of all of them. A pinned model
 * folder holds the pinned files and nothing else: the rest is moved out, kept, not deleted. Throws on a mismatch.
 */
async function certifyPinnedFolder(ctx) {
  const { dest, repo, todo, modelId, root, canonical, deps, onEvent } = ctx;
  // A file the source listed without a digest is checked against its git blob id and sealed with its first-seen hash.
  const pin = voiceWeights.sealFirstSeen(ctx.pin, dest);
  const fetched = new Set(todo);
  const kept = Object.fromEntries(Object.entries(pin.files).filter(([name]) => !fetched.has(name)));
  const marker = voicePins.readMarker(dest);
  // `verified`: the caller already held every file to its pinned SHA-256, so it is not hashed a second time.
  const certified = ctx.verified === true || (marker && marker.revision === pin.revision);
  const final = await voicePins.auditDir(dest, pin);
  const recheck = certified
    ? { ok: true, wrongDigest: [] }
    : await voicePins.auditDir(dest, { ...pin, files: kept }, { hash: true });
  if (!final.ok || !recheck.ok) {
    const bad = [...final.missing, ...final.wrongSize, ...recheck.wrongDigest];
    voicePins.removeBad(dest, { wrongSize: [], wrongDigest: recheck.wrongDigest });
    throw new Error(`checksum mismatch: ${bad.join(", ")} do not match the pinned revision`);
  }
  const extras = voicePins.unexpectedFiles(dest, pin);
  if (extras.length) {
    const stamp = (deps.now ? deps.now() : new Date()).toISOString().replace(/[:.]/g, "-");
    const where =
      deps.quarantineRoot ||
      path.join(canonical ? path.join(canonical, "cache") : path.dirname(root), "quarantine");
    const out = voicePins.quarantineFiles(dest, extras, path.join(where, `${modelId}-${stamp}`));
    onEvent?.({
      status: `moved ${out.moved.length} unexpected file(s) out of ${modelId} to ${out.to}${out.failed.length ? `; ${out.failed.length} could not be moved` : ""}`,
    });
  }
  voicePins.writeMarker(dest, repo, pin);
  recordPinnedInstall(repo, pin, dest, deps, canonical || path.dirname(root));
}

/** Remember the resolved revision of a certified folder (`<root>/cache/pin-stamps.json`): the rollback and the reuse rule read it. */
function recordPinnedInstall(repo, pin, dest, deps, root) {
  if (!COMMIT_REVISION.test(String(pin?.revision || ""))) return;
  const digest = crypto
    .createHash("sha256")
    .update(
      Object.keys(pin.files)
        .sort()
        .map((name) => `${name}:${pin.files[name]?.sha256 || ""}`)
        .join("\n"),
    )
    .digest("hex");
  pinResolver.recordInstall(
    repo,
    {
      version: pin.revision,
      sha256: digest,
      path: dest,
      url: `https://huggingface.co/${repo}/tree/${pin.revision}`,
      digestSource: "official",
    },
    { root: deps?.pinRoot !== undefined ? deps.pinRoot : root },
  );
}
const COMMIT_REVISION = /^[0-9a-f]{40}$/;

/** Slack for a clock that rounds a file time a little past the marker's own time. */
const MARKER_SLACK_MS = 2000;
/** A record dated later than this past "now" cannot be true: it is ignored and every file is hashed. */
const MARKER_FUTURE_SLACK_MS = 5 * 60 * 1000;

/**
 * True when the folder's own record (`.friday-pin.json`) certifies exactly this pin and no pinned file was written
 * after the record was made. A file touched later is not trusted by size alone: it is hashed again.
 */
function markerCertifies(dest, pin, deps = {}) {
  const marker = voicePins.readMarker(dest);
  if (!marker || marker.revision !== pin.revision) return false;
  const verifiedAt = Date.parse(marker.verifiedAt);
  if (!Number.isFinite(verifiedAt)) return false;
  const now = (deps.now ? deps.now() : new Date()).getTime();
  if (verifiedAt > now + MARKER_FUTURE_SLACK_MS) return false;
  for (const [name, row] of Object.entries(pin.files)) {
    if (marker.files?.[name]?.sha256 !== row.sha256) return false;
    try {
      if (fs.statSync(path.join(dest, ...name.split("/"))).mtimeMs > verifiedAt + MARKER_SLACK_MS)
        return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Look at a pinned folder on disk without any network: sizes first; when they are right and no fresh record vouches
 * for the folder, every file is held to its pinned SHA-256 too (`hashed: true` in the result). Never changes a file.
 * `deps.now` and `deps.hashFile` are the clock and the hasher (injected by tests).
 */
async function auditPinnedFolder(dest, pin, deps = {}) {
  const sized = await voicePins.auditDir(dest, pin);
  if (!sized.ok || markerCertifies(dest, pin, deps)) return sized;
  return voicePins.auditDir(dest, pin, {
    hash: true,
    ...(typeof deps.hashFile === "function" ? { hashFile: deps.hashFile } : {}),
  });
}

/** Which source served a pinned model folder, written beside it (`<folder>.source.json`) for the Doctor and the Install Manager. */
function writeServedSource(dest, source, pin, deps = {}, extra = {}) {
  try {
    const at = (deps.now ? deps.now() : new Date()).toISOString();
    fs.writeFileSync(
      voiceWeights.sourceNotePath(dest),
      JSON.stringify(
        { schema: 1, source, pinRevision: pin?.revision || "", ...extra, at },
        null,
        2,
      ),
    );
  } catch {
    /* the note is a display aid; a folder that cannot take it is still installed */
  }
}

/**
 * Hash and size of the parts of one file, in order, joined into `target`; the bytes are written only after
 * they are whole. `target` is created exclusively (`wx`): a file or a link someone left there is never written through.
 */
function joinParts(partFiles, target) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const out = fs.createWriteStream(target, { flags: "wx" });
    let bytes = 0;
    let index = 0;
    out.on("error", reject);
    const next = () => {
      if (index >= partFiles.length) {
        out.end(() => resolve({ sha256: hash.digest("hex"), bytes }));
        return;
      }
      const input = fs.createReadStream(partFiles[index]);
      index += 1;
      input.on("data", (chunk) => {
        hash.update(chunk);
        bytes += chunk.length;
        if (!out.write(chunk)) {
          input.pause();
          out.once("drain", () => input.resume());
        }
      });
      input.on("error", reject);
      input.on("end", next);
    };
    next();
  });
}

/**
 * Fetch one planned file of a derived ear's community conversion to `finalPath`: one download held to its pinned SHA-256
 * and size. Returns the bytes written.
 */
async function fetchPlanFile(asset, finalPath, ctx) {
  const bytes = await downloadUrl(asset.parts[0].url, finalPath, {
    onEvent: ctx.onEvent,
    signal: ctx.signal,
    label: `downloading ${path.basename(finalPath)} from the community conversion`,
    control: ctx.control,
    sha256: asset.sha256,
    needBytes: asset.bytes,
  });
  if (bytes !== asset.bytes) {
    fs.rmSync(finalPath, { force: true });
    throw new Error(`incomplete download (${bytes}/${asset.bytes} bytes)`);
  }
  return bytes;
}

/**
 * Copy one file of a local build into the model folder's stage (`.cache/local-bundle`), joining its `.partNNN` files in
 * order, and hold it to the pinned size and SHA-256 while it streams. Only a whole, matching file is moved into place
 * (`moveVerified`, an atomic rename inside the folder); a wrong one is removed and throws, so the next source starts
 * clean. The source files are only read: never changed, moved or deleted.
 */
async function copyLocalFile(file, finalPath, ctx) {
  for (const part of file.parts) {
    const have = fs.lstatSync(part.path, { throwIfNoEntry: false });
    if (!have || !have.isFile() || have.size !== part.bytes)
      throw new Error(`the local file ${path.basename(part.path)} is missing or changed`);
  }
  const stage = path.join(ctx.dest, ".cache", "local-bundle");
  fs.mkdirSync(stage, { recursive: true });
  fs.mkdirSync(path.dirname(finalPath), { recursive: true });
  const staged = path.join(stage, `${crypto.randomBytes(6).toString("hex")}.copy`);
  try {
    ctx.onEvent?.({ status: `copying ${path.basename(finalPath)} from the local build` });
    const joined = await joinParts(
      file.parts.map((part) => part.path),
      staged,
    );
    if (ctx.signal?.aborted) throw abortError(ctx.signal);
    if (joined.bytes !== file.bytes || joined.sha256 !== file.sha256) {
      const error = new Error(`checksum mismatch for ${path.basename(finalPath)}`);
      error.code = "SHA_MISMATCH";
      throw error;
    }
    if (fs.existsSync(finalPath)) return file.bytes;
    const moved = voicePins.moveVerified(staged, finalPath);
    if (!moved.ok)
      throw new Error(`could not put ${path.basename(finalPath)} in place: ${moved.error}`);
  } finally {
    fs.rmSync(staged, { force: true });
  }
  return file.bytes;
}

// ------------------------------------------------------------------- driver
/**
 * Every file of a pinned file set into `<root>/<id>/`, each one resumable and checked against its pinned SHA-256 and size
 * (a file already there with the right hash is kept, a wrong one is fetched again, never kept). Progress is combined.
 */
async function downloadFileSet(set, { root, job, onEvent, signal, deps = {}, attempts = [] }) {
  const fetchOne = deps.downloadUrl || downloadUrl;
  const total = set.files.reduce((sum, file) => sum + file.bytes, 0);
  const folder = path.join(root, set.id);
  let done = 0;
  try {
    for (const file of set.files) {
      const dest = path.join(folder, file.file);
      if (fs.existsSync(dest) && hashFile(dest) === file.sha256.toLowerCase()) {
        done += file.bytes;
        continue;
      }
      onEvent?.({ status: `${set.label}: ${file.file}` });
      remember(root, job, {
        status: "downloading",
        dest,
        sourceUrl: file.url,
        sha256: file.sha256,
      });
      await fetchOne(file.url, dest, {
        onEvent: (event) =>
          onEvent?.({
            ...event,
            ...(Number.isFinite(event?.progress)
              ? {
                  progress: Math.min(
                    99,
                    Math.round(((done + (event.progress / 100) * file.bytes) / total) * 100),
                  ),
                }
              : {}),
          }),
        signal,
        sha256: file.sha256,
        needBytes: file.bytes,
        label: set.label,
        control: job.control,
      });
      done += file.bytes;
    }
    remember(root, job, {
      status: "installed",
      dest: folder,
      sourceUrl: set.files[0]?.url,
      bytes: total,
    });
    onEvent?.({ status: "installed", progress: 100 });
    return { ok: true, via: "file-set", path: folder, bytes: total, source: set.label, attempts };
  } catch (err) {
    if (signal?.aborted && signal.reason === "pause")
      return { ok: false, error: "paused", cause: "pause", attempts };
    if (signal?.aborted || err?.name === "AbortError") {
      const cancelled = voiceInstall.classifyDownloadError("cancelled");
      return { ok: false, error: cancelled.line, cause: cancelled.cause, attempts };
    }
    const classified = voiceInstall.classifyDownloadError(errorText(err));
    attempts.push({ source: set.label, error: classified.line, cause: classified.cause });
    return { ok: false, error: classified.line, cause: classified.cause, attempts };
  }
}

/** A catalog id is one plain folder name: letters, digits, dot, underscore, dash; no separator, no `..`, 81 characters at most. */
function isSafeModelId(id) {
  return typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,80}$/i.test(id) && !id.includes("..");
}

/**
 * Try every source in order until one really succeeds.
 *
 * @param {object} job
 * @param {string} job.modelId          catalog id, used for the folder name
 * @param {Array}  job.sources          ordered sources from model-sources.ts
 * @param {string} job.dir              destination root for file downloads
 * @param {object} deps                 { ollamaPull } injected from models.cjs
 */
/**
 * The range table that makes a `.part` of adopted bytes resumable: `<file>.part.json` with the same chunks the own downloader
 * would plan, the first `<size of the part>` bytes marked as held. A file with no part, or a part that is not shorter than the
 * file, gets none (the own downloader starts it clean).
 */
function writeAdoptedTables(dest, files, listedSize, line) {
  for (const file of files) {
    const target = path.join(dest, file);
    const total = Number(listedSize(file)) || 0;
    const held = sizeOf(`${target}.part`);
    if (!(total > 0) || held <= 0 || held >= total) continue;
    const count = total > SEGMENT_THRESHOLD ? Number(line?.connections) || MAX_SEGMENTS : 1;
    const segments = planSegments(total, count).map((row) => ({
      ...row,
      got: Math.max(0, Math.min(row.end - row.start + 1, held - row.start)),
    }));
    try {
      fs.writeFileSync(`${target}.part.json`, JSON.stringify({ total, segments }));
    } catch {
      /* without the table the part is started again, which is only slower */
    }
  }
}

/**
 * The files of `todo` that are not whole in `dest`. A file that is there with the listed size is kept when its SHA-256 (the
 * listing's) agrees, and removed when it does not, so it is fetched again; this is what the Hugging Face client left when it
 * finished some files and dropped on another.
 */
async function filesStillMissing(dest, todo, meta, deps = {}) {
  const rest = [];
  for (const file of todo) {
    const target = path.join(dest, file);
    const row = meta && meta[file] ? meta[file] : {};
    const have = sizeOf(target);
    if (have <= 0) {
      rest.push(file);
      continue;
    }
    const sizeOk = !row.size || have === Number(row.size);
    let hashOk = true;
    if (sizeOk && row.sha256)
      hashOk =
        (await (deps.hashFileAsync || hashFileAsync)(target).catch(() => "")) ===
        String(row.sha256).toLowerCase();
    if (sizeOk && hashOk) continue;
    fs.rmSync(target, { force: true });
    rest.push(file);
  }
  return rest;
}

/** `{ repo, file }` of a Hugging Face file address, or null. */
function hfFileOf(url) {
  const hit = /^https:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)\/resolve\/[^/]+\/([^?#]+)/.exec(
    String(url || ""),
  );
  return hit ? { repo: hit[1], file: decodeURIComponent(hit[2]) } : null;
}

/**
 * The files a model needs beside its main one (an image model's text encoder and VAE, a vision model's projector), into
 * the same folder. They come first, so the main file on the disk means the whole model is there. Each one is held to
 * the publisher's size and SHA-256 from the repository listing; a file that already matches is kept.
 */
async function fetchParts(urls, folder, { onEvent, signal, control, listings, deps = {} }) {
  for (const url of urls) {
    if (signal?.aborted) throw abortError(signal);
    const facts = await officialFile(url, listings, signal);
    const name = path.basename(new URL(url).pathname);
    const dest = path.join(folder, name);
    const kept = fs.statSync(dest, { throwIfNoEntry: false })?.size;
    if (
      facts.size &&
      kept === facts.size &&
      (!facts.sha256 || (deps.hashFile || hashFile)(dest).toLowerCase() === facts.sha256)
    )
      continue;
    await downloadUrl(url, dest, {
      onEvent,
      signal,
      sha256: facts.sha256 || undefined,
      needBytes: facts.size || undefined,
      label: `downloading ${name}`,
      control,
    });
  }
}

/** Size and SHA-256 the publisher lists for one file of a repository; empty when the listing does not name it. */
async function officialFile(url, listings, signal) {
  const at = hfFileOf(url);
  if (!at) return { size: 0, sha256: "" };
  if (!listings.has(at.repo)) listings.set(at.repo, await hfFiles(at.repo, signal));
  const listing = listings.get(at.repo);
  if (!listing.ok) throw new Error(listing.error);
  const row = listing.meta?.[at.file];
  if (!row) throw new Error(`${at.repo} no longer has ${at.file}`);
  return { size: Number(row.size) || 0, sha256: String(row.sha256 || "").toLowerCase() };
}

async function downloadModelInner(job, onEvent, signal, deps = {}) {
  const { modelId, dir } = job;
  // The id becomes a folder name under the models root: a path is refused before anything is fetched or made.
  if (!isSafeModelId(modelId)) {
    return { ok: false, error: "model id is not valid", cause: "bad-id", attempts: [] };
  }
  // Every downloaded byte is persistent FRIDAY data, so it must land inside
  // the selected FRIDAY folder. There is no temp-folder fallback: a caller
  // without a canonical destination is a bug, not something to work around.
  const canonical = contract.rootFromEnv();
  const root = dir || (canonical ? path.join(canonical, "models") : null);
  // A build made on this PC (a `friday-bundle.json` folder) that holds the same pinned files is tried before the
  // official source. `deps.localBundles` is injected by tests and by a caller that already discovered them.
  const installRoot = canonical || (root ? path.dirname(root) : null);
  const chainDeps = {
    ...deps,
    env: deps.env || process.env,
    modelId,
    ...(installRoot ? { installRoot } : {}),
    localBundles:
      deps.localBundles !== undefined
        ? deps.localBundles
        : await localSources.discoverLocalBundlesAsync(installRoot, {
            env: deps.env || process.env,
            ...(deps.readRegistry ? { readRegistry: deps.readRegistry } : {}),
            ...(deps.portableDir !== undefined ? { portableDir: deps.portableDir } : {}),
            ...(deps.appVersion ? { appVersion: deps.appVersion } : {}),
            ...(typeof deps.useLocalBuilds === "boolean"
              ? { useLocalBuilds: deps.useLocalBuilds }
              : {}),
          }),
  };
  // A derived ear (the community conversion of a 1.6 GB source checkpoint) installs from that conversion alone: the
  // sources a caller sent are never used for it, and with no pinned conversion nothing is fetched at all.
  const derived = voiceWeights.DERIVED_EARS.find((ear) => ear.catalogId === modelId);
  let sources = derived
    ? voiceWeights.derivedEarSources(modelId, chainDeps)
    : orderRoads(
        withHfMirrorRoad(
          voiceWeights.withModelscopeRoad(voiceWeights.withLocalBundle(job.sources, chainDeps)),
          {
            ...(deps.env ? { env: deps.env } : {}),
            ...(deps.pinForRepo ? { pinForRepo: deps.pinForRepo } : {}),
          },
        ),
      );
  if (derived && !sources.length) {
    return {
      ok: false,
      error: "no pinned conversion is known for this model",
      cause: "unavailable",
      attempts: [],
    };
  }
  const localInChain = sources.some((source) => source?.kind === "local-bundle");
  const attempts = [];
  let active = null;

  if (!sources.length) return { ok: false, error: "no download source is known", attempts };
  if (!root)
    return {
      ok: false,
      error: "no FRIDAY models folder is available — select the FRIDAY folder first",
      attempts,
    };

  // A pinned file set (voice-weights.cjs `fileSets`, English streaming speech) is several single files from the
  // publisher's own host. A job for its id that carries no pinned file of its own (the Models page sends the catalog's
  // link) installs the whole set from the pins; a job that carries a pinned file (setup, one file per job) is one file.
  const fileSet = voiceWeights.fileSets().find((set) => set.id === modelId);
  if (fileSet && !sources.some((source) => source?.sha256)) {
    return downloadFileSet(fileSet, { root, job, onEvent, signal, deps, attempts });
  }

  // The resolver's facts (commit, size, official SHA-256) are asked from the source, never typed into the code: a repository
  // pin is settled once per job (`settleRepo`), a single-file helper once before its first source is tried.
  const pinRoot = deps.pinRoot !== undefined ? deps.pinRoot : canonical || path.dirname(root);
  // The run's byte counter and line record live under the FRIDAY folder itself (`<FRIDAY_ROOT>/runtime/run-bytes.json`),
  // never under the models folder or the speech cache this job writes into: the closing "downloaded X" line and the line
  // tier read that one record. Empty falls back to FRIDAY_ROOT in electron/run-bytes.cjs (and counts nothing in the app).
  const runRoot = canonical || "";
  const settledRepos = new Map();
  const settleRepo = (repo) => {
    if (!settledRepos.has(repo)) {
      settledRepos.set(
        repo,
        voiceWeights.resolvePinnedRepo(repo, {
          root: pinRoot,
          folder: path.join(root, modelId),
          modelId,
          ...(deps.pinForRepo ? { pinForRepo: deps.pinForRepo } : {}),
          ...(deps.pinSpec ? { pinSpec: deps.pinSpec } : {}),
          ...(deps.resolver ? { resolver: deps.resolver } : {}),
          ...(deps.pinFetch ? { fetchImpl: deps.pinFetch } : {}),
          ...(deps.offline !== undefined ? { offline: deps.offline } : {}),
        }),
      );
    }
    return settledRepos.get(repo);
  };
  const pinOfRepo = async (repo) => (await settleRepo(repo)).pin;
  if (sources.some((source) => source?.resolveId || source?.sha256From)) {
    sources = (
      await voiceWeights.settleHelperSources(sources, {
        root: pinRoot,
        mirror: String((deps.env || process.env).FRIDAY_HF_MIRROR ?? "") === "1",
        ...(deps.resolver ? { resolver: deps.resolver } : {}),
        ...(deps.pinFetch ? { fetchImpl: deps.pinFetch } : {}),
        ...(deps.offline !== undefined ? { offline: deps.offline } : {}),
      })
    ).sources;
  }

  // A repository whose official source was refused at the resolve step because Hugging Face sent the request on to
  // another repository: its hf-mirror road asks the same resolver first, so it can only fail the same way.
  const redirectRefused = new Set();
  for (const source of sources) {
    const label = source.label || source.kind;
    if (source.mirror && redirectRefused.has(source.repo)) continue;
    onEvent?.({ status: `source: ${label}` });
    try {
      if (source.kind === "ollama") {
        if (!deps.ollamaPull) throw new Error("ollama pull unavailable");
        if (!(await ollamaReachable(signal))) throw new Error(`Ollama not running on ${OLLAMA}`);
        const res = await deps.ollamaPull(source.ref, onEvent, signal);
        if (!res.ok) throw new Error(res.error || "pull failed");
        return { ok: true, via: "ollama", ref: source.ref, source: label, attempts };
      }

      if (source.gated)
        throw new Error("gated repo: accept the license on the official page first");

      if (source.resolveId) {
        const got = await installResolvedHelper({ source, root, modelId, deps, onEvent });
        if (!got.ok) throw new Error(got.error);
        if (got.notice) onEvent?.({ status: got.notice });
        remember(root, job, { status: "installed", dest: got.path, sourceUrl: source.url });
        return {
          ok: true,
          via: source.kind,
          path: got.path,
          bytes: got.bytes,
          ...(got.downloaded !== undefined ? { downloaded: got.downloaded } : {}),
          source: label,
          attempts,
          ...(got.kept ? { kept: true } : {}),
          ...(got.reused ? { reused: true } : {}),
          ...(got.notice ? { notice: got.notice } : {}),
        };
      }

      if (source.kind === "github" || source.kind === "url") {
        const fileUrl = source.url;
        if (!fileUrl) throw new Error("source has no url");
        if (Array.isArray(source.parts)) {
          const listings = new Map();
          await fetchParts(source.parts, path.join(root, modelId), {
            onEvent,
            signal,
            control: job.control,
            listings,
            deps,
          });
          if (!source.sha256) {
            const facts = await officialFile(fileUrl, listings, signal);
            if (facts.sha256) source.sha256 = facts.sha256;
            if (facts.size) source.bytes = facts.size;
          }
        }
        // A pin may name the file it must land as (the kernel looks it up by that name); a bare file name only.
        const pinned = typeof source.fileName === "string" ? source.fileName : "";
        const name =
          pinned && pinned === path.basename(pinned) && /^[\w.-]+\.onnx$/.test(pinned)
            ? pinned
            : path.basename(new URL(fileUrl).pathname) || `${modelId}.bin`;
        const dest = path.join(root, modelId, name);
        // A kept file is the pinned bytes: its SHA-256 when the source names one, else the size it names (a file of
        // another length is fetched again, never accepted because it merely exists).
        const sizeOk =
          !(Number(source.bytes) > 0) ||
          (fs.statSync(dest, { throwIfNoEntry: false })?.size ?? -1) === Number(source.bytes);
        if (
          fs.existsSync(dest) &&
          sizeOk &&
          (!source.sha256 || hashFile(dest) === String(source.sha256).toLowerCase())
        ) {
          onEvent?.({ status: "already on disk", progress: 100 });
          remember(root, job, { status: "installed", dest, sourceUrl: fileUrl });
          // Kept, not fetched: `bytes` is the size in place and `downloaded: 0` says nothing crossed the network, the
          // same shape every other reuse road returns.
          return {
            ok: true,
            via: source.kind,
            path: dest,
            bytes: fs.statSync(dest).size,
            downloaded: 0,
            reused: true,
            source: label,
            attempts,
          };
        }
        active = { dest, sourceUrl: fileUrl, sha256: source.sha256 || "" };
        remember(root, job, { status: "downloading", ...active });
        const bytes = await downloadUrl(fileUrl, dest, {
          onEvent,
          signal,
          sha256: source.sha256,
          needBytes: source.bytes,
          label: source.label,
          control: job.control,
        });
        remember(root, job, {
          status: "installed",
          dest,
          sourceUrl: fileUrl,
          bytes,
          sha256: source.sha256,
        });
        return { ok: true, via: source.kind, path: dest, bytes, source: label, attempts };
      }

      if (source.kind === "hf-gguf") {
        // Bytes land in `<FRIDAY_ROOT>/models` for llama.cpp. Ollama
        // registration is optional: if the daemon is up, the same file is
        // also created as an Ollama tag. Never refuse the download just
        // because Ollama is not running.
        const listing = await hfFiles(source.repo, signal);
        if (!listing.ok) throw new Error(listing.error);
        const file = pickGguf(listing.files, source.match || []);
        if (!file) throw new Error(`no GGUF file in ${source.repo}`);
        const dest = path.join(root, modelId, path.basename(file));
        // The part that sees: fetched first and registered with the model, so Ollama serves both as one.
        const mmproj = source.projector
          ? path.join(root, modelId, path.basename(source.projector))
          : "";
        if (mmproj)
          await fetchParts(
            [
              `https://huggingface.co/${source.repo}/resolve/main/${encodeRepoPath(source.projector)}`,
            ],
            path.dirname(dest),
            {
              onEvent,
              signal,
              control: job.control,
              listings: new Map([[source.repo, listing]]),
              deps,
            },
          );
        const withEyes = mmproj ? { mmproj } : {};
        // The newest commit of this file, its official SHA-256 and exact size, asked once per run (the resolver keeps one
        // answer per run id). Nothing answering leaves the listing's own digest and size as the judge.
        const friday = require("./friday-core.cjs");
        const fileId = friday.hfId(source.repo, file);
        const engine = deps.resolver || pinResolver;
        let newest = null;
        try {
          const got = await engine.resolve(friday.hfSpec(source.repo, file), {
            root: pinRoot,
            ...(deps.pinFetch ? { fetchImpl: deps.pinFetch } : {}),
            ...(deps.offline !== undefined ? { offline: deps.offline } : {}),
          });
          if (got?.ok && /^[0-9a-f]{64}$/i.test(String(got.sha256 || "")) && got.version)
            newest = got;
        } catch {
          newest = null;
        }
        const listed = listing.meta && listing.meta[file] ? listing.meta[file] : {};
        const wantSha = String(newest?.sha256 || listed.sha256 || "").toLowerCase();
        const wantSize = Number(newest?.size) || Number(listed.size) || 0;
        // The main runner reads the file where it lies (`deps.adopt`: a record beside it gives it its tag). Only without one,
        // or when that runner cannot take it, does Ollama get a copy of its own.
        // It goes by the tag the asker knows it by, so the plan, his picks and both runners find the same model.
        const name = job.tag || modelId;
        const register = async () => {
          const taken = await Promise.resolve(
            deps.adopt?.(name, dest, {
              ...withEyes,
              repo: source.repo,
              ...(newest?.version ? { commit: String(newest.version) } : {}),
              ...(wantSha ? { sha256: wantSha } : {}),
            }),
          ).catch(() => null);
          return taken?.ok ? taken : registerGgufWithFamily(name, dest, onEvent, signal, withEyes);
        };
        const remember2 = (version) => {
          if (!version) return;
          try {
            (deps.recordInstall || pinResolver.recordInstall)(
              fileId,
              {
                version,
                sha256: wantSha,
                path: dest,
                url: newest?.url || "",
                digestSource: newest?.digestSource || "official",
              },
              { root: pinRoot },
            );
          } catch {
            /* the record is a convenience */
          }
        };
        if (fs.existsSync(dest)) {
          // An existing file counts only at the newest size and digest (or, with no digest published, its size): the
          // install record skips the hash when it already vouches for this very file at this commit.
          let current = false;
          try {
            const size = fs.statSync(dest).size;
            if (wantSize && size !== wantSize) current = false;
            else if (
              newest &&
              pinResolver.stampCovers(
                fileId,
                dest,
                { version: newest.version, sha256: wantSha, bytes: size },
                { root: pinRoot },
              )
            )
              current = true;
            else if (wantSha) {
              current = (deps.hashFile || hashFile)(dest).toLowerCase() === wantSha;
              if (current && newest) remember2(newest.version);
            } else current = wantSize > 0;
          } catch {
            current = false;
          }
          if (current) {
            onEvent?.({ status: "already on disk", progress: 100 });
            remember(root, job, {
              status: "installed",
              dest,
              sourceUrl: `https://huggingface.co/${source.repo}`,
            });
            const already = await register();
            return {
              ok: true,
              via: "hf-gguf",
              path: dest,
              registered: already.ok,
              source: label,
              attempts,
            };
          }
          onEvent?.({
            status: `${path.basename(file)} on disk is not the newest published file; fetching it again`,
          });
        }

        let bytes = 0;
        let lastError = null;
        active = {
          dest,
          sourceUrl: `https://huggingface.co/${source.repo}`,
          sha256: wantSha,
        };
        remember(root, job, { status: "downloading", ...active });
        // The file at the commit the answer names, never the moving branch: the bytes are the ones whose digest was read.
        const ref =
          newest?.version && /^[0-9a-f]{40}$/i.test(String(newest.version))
            ? newest.version
            : "main";
        for (const host of HF_HOSTS) {
          try {
            bytes = await downloadUrl(
              `${host}/${source.repo}/resolve/${ref}/${encodeRepoPath(file)}?download=true`,
              dest,
              {
                alternates: HF_HOSTS.filter((other) => other !== host).map(
                  (other) =>
                    `${other}/${source.repo}/resolve/${ref}/${encodeRepoPath(file)}?download=true`,
                ),
                onEvent,
                signal,
                label: `downloading ${path.basename(file)}`,
                control: job.control,
                sha256: wantSha,
                needBytes: wantSize,
              },
            );
            lastError = null;
            break;
          } catch (err) {
            if (signal?.aborted) throw err;
            lastError = err;
          }
        }
        if (lastError) throw lastError;
        if (newest) remember2(newest.version);
        remember(root, job, { status: "installed", dest, sourceUrl: active.sourceUrl, bytes });
        const registered = await register();
        return {
          ok: true,
          via: "hf-gguf",
          path: dest,
          bytes,
          registered: registered.ok,
          source: label,
          attempts,
        };
      }

      if (source.kind === "local-bundle") {
        // A build made on this PC that holds exactly the pinned files (electron/local-sources.cjs). The pin is read again
        // here and the plan must agree with it file by file; each file is copied from the build (its `.partNNN` files
        // joined) into the folder's stage, held to the pinned SHA-256 and size, moved into place, and the folder is
        // certified like a downloaded one. An existing verified folder is never overwritten and the build is only read.
        // Any failure only moves on to the official source behind it.
        const pin = await pinOfRepo(source.repo);
        const plan = source.plan;
        if (!pin || !plan?.files?.length) throw new Error(`no local build plan for ${source.repo}`);
        const agrees =
          plan.files.length === Object.keys(pin.files).length &&
          plan.files.every(
            (file) =>
              pin.files[file.name]?.sha256 === file.sha256 &&
              pin.files[file.name]?.bytes === file.bytes,
          );
        if (!agrees) throw new Error("the local build does not match the pinned files");
        const dest = path.join(root, modelId);
        const present = (name) => fs.existsSync(path.join(dest, ...name.split("/")));
        const names = plan.files.map((file) => file.name);
        // The sizes, and (no fresh record) the SHA-256 of what is already there: a same-size corrupt file is damaged too.
        const audit0 = await auditPinnedFolder(dest, pin, deps);
        // Already installed and verified: nothing to copy; the sources behind this one audit and certify it as before.
        if (audit0.ok && names.every(present)) continue;
        const { swap, keepPrevious } = beginPinnedSwap(dest, source.repo, pin, onEvent);
        try {
          const audit =
            audit0.hashed && !swap.swapped
              ? audit0
              : await voicePins.auditDir(dest, pin, audit0.hashed ? { hash: true } : {});
          const removed = voicePins.removeBad(dest, audit);
          if (removed.length) onEvent?.({ status: `repairing ${removed.length} damaged file(s)` });
          const todo = plan.files.filter((file) => !present(file.name));
          if (todo.length) {
            const room = voicePins.diskPreflight(
              dest,
              todo.reduce((sum, file) => sum + file.bytes, 0),
              deps.statfs ? { statfs: deps.statfs } : {},
            );
            if (!room.ok) {
              onEvent?.({ status: room.error });
              const error = new Error(`disk full: ${room.error}`);
              error.code = "ENOSPC";
              throw error;
            }
          }
          const progress = combinedProgress(
            todo.length,
            onEvent,
            todo.map((file) => file.bytes),
          );
          const sizes = [];
          for (const [index, file] of todo.entries()) {
            if (signal?.aborted) throw abortError(signal);
            sizes.push(
              await copyLocalFile(file, path.join(dest, ...file.name.split("/")), {
                dest,
                onEvent: progress.forFile(index, path.basename(file.name)),
                signal,
              }),
            );
          }
          await certifyPinnedFolder({
            dest,
            pin,
            repo: source.repo,
            todo: todo.map((file) => file.name),
            modelId,
            root,
            canonical,
            deps,
            onEvent,
          });
          fs.rmSync(path.join(dest, ".cache", "local-bundle"), { recursive: true, force: true });
          if (todo.length)
            writeServedSource(dest, voiceWeights.LOCAL_LABEL, pin, deps, {
              kind: "local-bundle",
              origin: plan.origin,
            });
          const bytes = sizes.reduce((sum, size) => sum + size, 0);
          remember(root, job, { status: "installed", dest, sourceUrl: plan.dir, bytes });
          return {
            ok: true,
            via: "local-bundle",
            path: dest,
            bytes,
            source: label,
            servedFrom: voiceWeights.LOCAL_LABEL,
            engine: "own",
            attempts,
          };
        } catch (err) {
          if (signal?.aborted && signal.reason === "pause") throw err;
          fs.rmSync(path.join(dest, ".cache", "local-bundle"), { recursive: true, force: true });
          throw keepPrevious(err);
        }
      }

      if (source.kind === "community-conversion") {
        // The community CTranslate2 conversion of a derived ear: single files from its own Hugging Face repository at the
        // pinned commit. The pin and the plan are read again here from voice-pins.cjs, never from what the source object
        // says, and the folder is the ear's catalog id. Every file is held to the pinned SHA-256 and size, then the
        // folder is certified exactly like a pinned Hugging Face folder.
        if (source.derived !== true || source.catalogId !== modelId)
          throw new Error(`${modelId} is not the ear this source is for`);
        // The newest commit of the community conversion is asked once per run (the resolver keeps one answer per run id)
        // before the pin is read, so a moved conversion is fetched and an unmoved one is reused. A source that cannot
        // answer leaves the stored pin as it is (`unchecked` says so in the result).
        let unchecked = "";
        const community = voiceWeights.communityEarPlan(modelId, chainDeps)?.communityRepo;
        // A caller that hands over its own pin (a test) is its own answer: nothing is asked unless it also hands a resolver.
        if (community && (!deps.communityPinForRepo || deps.resolver)) {
          const settled = await voiceWeights.resolvePinnedRepo(community, {
            root: pinRoot,
            folder: path.join(root, modelId),
            modelId,
            pinForRepo: voicePins.communityPinForRepo,
            pinSpec: deps.pinSpec || voicePins.pinSpec,
            ...(deps.resolver ? { resolver: deps.resolver } : {}),
            ...(deps.pinFetch ? { fetchImpl: deps.pinFetch } : {}),
            ...(deps.offline !== undefined ? { offline: deps.offline } : {}),
          });
          if (settled.state === "kept" || settled.state === "unresolved")
            unchecked = settled.notice || settled.error || "the source did not answer";
        }
        const pin = voiceWeights.communityEarPin(modelId, chainDeps);
        const plan = voiceWeights.communityEarPlan(modelId, chainDeps);
        if (!pin || !plan?.files?.length)
          throw new Error(`no pinned conversion for ${source.repo}`);
        const dest = path.join(root, modelId);
        const present = (name) => fs.existsSync(path.join(dest, ...name.split("/")));
        const { keepPrevious } = beginPinnedSwap(dest, source.repo, pin, onEvent);
        try {
          // Sizes first; when no record of this folder vouches for this commit, every file is held to its digest too.
          const audit = await auditPinnedFolder(dest, pin, deps);
          const removed = voicePins.removeBad(dest, audit);
          if (removed.length) onEvent?.({ status: `repairing ${removed.length} damaged file(s)` });
          const todo = plan.files.filter((file) => !present(file.name));
          if (todo.length) {
            const room = voicePins.diskPreflight(
              dest,
              todo.reduce((sum, file) => sum + file.bytes, 0),
              deps.statfs ? { statfs: deps.statfs } : {},
            );
            if (!room.ok) {
              onEvent?.({ status: room.error });
              const error = new Error(`disk full: ${room.error}`);
              error.code = "ENOSPC";
              throw error;
            }
          }
          // One cheap look first: a host that does not hold the commit ends this source at once, not after the retries
          // of every file.
          if (todo.length) {
            const head = await headInfo(todo[0].parts[0].url, signal);
            if (signal?.aborted) throw abortError(signal);
            if (!head.ok) throw new Error(`not available at the pinned commit (${head.error})`);
          }
          const progress = combinedProgress(
            todo.length,
            onEvent,
            todo.map((file) => file.bytes),
          );
          const sizes = await mapPool(todo, PARALLEL_FILES, (file, index) =>
            fetchPlanFile(file, path.join(dest, ...file.name.split("/")), {
              onEvent: progress.forFile(index, path.basename(file.name)),
              signal,
              control: job.control,
            }),
          );
          await certifyPinnedFolder({
            dest,
            pin,
            repo: source.repo,
            todo: todo.map((file) => file.name),
            modelId,
            root,
            canonical,
            deps,
            onEvent,
          });
          for (const file of plan.files)
            fs.rmSync(path.join(dest, `${file.name}.part`), { force: true });
          if (todo.length) writeServedSource(dest, voiceWeights.COMMUNITY_LABEL, pin, deps);
          const bytes = sizes.reduce((sum, size) => sum + size, 0);
          remember(root, job, {
            status: "installed",
            dest,
            sourceUrl: plan.files[0].parts[0].url,
            bytes,
          });
          return {
            ok: true,
            via: "community-conversion",
            path: dest,
            bytes,
            source: label,
            servedFrom: voiceWeights.COMMUNITY_LABEL,
            engine: "own",
            attempts,
            ...(unchecked && !todo.length
              ? { kept: true, notice: `${modelId}: ${unchecked}` }
              : {}),
          };
        } catch (err) {
          // A pause keeps the part files so the download carries on; anything else puts the working revision back.
          if (signal?.aborted && signal.reason === "pause") throw err;
          throw keepPrevious(err);
        }
      }

      if (source.kind === "url-set") {
        // Only the repository name is taken from the caller: the urls, hashes, sizes and file names are rebuilt from
        // FRIDAY's own pin (voice-weights.cjs modelscopeSource), so a renderer cannot point the set at another host.
        const mirror = (deps.mirrorSource || voiceWeights.modelscopeSource)(source.repo);
        if (!mirror) throw new Error("not a known mirror set");
        // A mirror copy of a pinned repository (voice-weights.cjs modelscopeSource): every file by its own url, each one
        // checked against the pinned SHA-256 and size, then the whole folder is audited and the pin record written.
        // Each file lands under its `relPath` (never the url's last segment, which a mirror may share between files).
        // A file that fails the check is removed, never kept; one that already passed is not fetched again.
        const folder = path.join(root, modelId);
        remember(root, job, {
          status: "downloading",
          dest: folder,
          sourceUrl: `https://${mirror.host}`,
        });
        const got = await voiceWeights.downloadMirrorSet(mirror, folder, {
          ...(deps.pinForRepo ? { pinForRepo: deps.pinForRepo } : {}),
          downloadUrl: (fileUrl, fileDest, options = {}) =>
            (deps.downloadUrl || downloadUrl)(fileUrl, fileDest, {
              ...options,
              ...(job.control ? { control: job.control } : {}),
            }),
          ...(onEvent ? { onEvent } : {}),
          ...(signal ? { signal } : {}),
        });
        if (!got.ok) throw new Error(got.error || "mirror download failed");
        remember(root, job, {
          status: "installed",
          dest: folder,
          sourceUrl: `https://${mirror.host}`,
        });
        return { ok: true, via: "url-set", path: folder, source: mirror.label || label, attempts };
      }

      if (source.kind === "hf-repo") {
        // A repository FRIDAY pins (electron/voice-pins.cjs) is fetched at its pinned revision, only the
        // pinned files, each checked against the pinned SHA-256 and size. Any other repository is unchanged.
        const settledRepo = await settleRepo(source.repo);
        if (settledRepo.state === "kept") {
          // Engine-compat guard or no answer from the source: the installed folder stays exactly as it is.
          onEvent?.({ status: settledRepo.notice });
          return {
            ok: true,
            via: "hf-repo",
            path: path.join(root, modelId),
            bytes: 0,
            source: label,
            engine: "own",
            kept: true,
            notice: settledRepo.notice,
            attempts,
          };
        }
        if (settledRepo.state === "unresolved") {
          if (voiceInstall.classifyDownloadError(settledRepo.error).cause === "redirect")
            redirectRefused.add(source.repo);
          throw new Error(settledRepo.error);
        }
        const pin = settledRepo.pin;
        // A folder that is already whole needs no listing: it is looked at on disk first, so it also works offline.
        // Sizes right and a fresh record: certified as it is. No record: every file is hashed once, then certified.
        const folder = path.join(root, modelId);
        const early = pin ? await auditPinnedFolder(folder, pin, deps) : null;
        if (early?.ok) {
          await certifyPinnedFolder({
            dest: folder,
            pin,
            repo: source.repo,
            todo: [],
            modelId,
            root,
            canonical,
            deps,
            onEvent,
            verified: early.hashed,
          });
          onEvent?.({ status: "already on disk", progress: 100 });
          remember(root, job, {
            status: "installed",
            dest: folder,
            sourceUrl: `https://huggingface.co/${source.repo}`,
            bytes: 0,
          });
          const servedFrom = localInChain ? voiceWeights.servedSource(folder, pin) : "";
          return {
            ok: true,
            via: "hf-repo",
            path: folder,
            bytes: 0,
            source: label,
            engine: "own",
            ...(servedFrom ? { servedFrom } : {}),
            attempts,
          };
        }
        // The mirror road lists nothing: the pin names every file with its size and SHA-256.
        const listing =
          source.mirror && pin
            ? {
                ok: true,
                host: source.mirror,
                files: Object.keys(pin.files),
                meta: Object.fromEntries(
                  Object.entries(pin.files).map(([name, row]) => [
                    name,
                    { sha256: row.sha256, size: row.bytes },
                  ]),
                ),
              }
            : await hfFiles(source.repo, signal, pin?.revision || "");
        if (!listing.ok) throw new Error(listing.error);
        let wanted = listing.files.filter((f) =>
          /\.(safetensors|onnx|json|model|txt|bin)$/i.test(f),
        );
        if (pin) {
          const chosen = voicePins.selectPinned(listing, pin);
          if (!chosen.ok) throw new Error(`${source.repo}: ${chosen.error}`);
          wanted = chosen.files;
          listing.meta = { ...listing.meta, ...chosen.meta };
        }
        if (!wanted.length) throw new Error(`no weight files in ${source.repo}`);
        const dest = path.join(root, modelId);
        const { swap, keepPrevious } = beginPinnedSwap(dest, source.repo, pin, onEvent);
        let bytes = 0;
        let engine = "own";
        let fetchedCount = 0;
        try {
          if (pin) {
            // Repair: a file with the wrong size (or, hashed above, the wrong SHA-256) is removed here so the loop below
            // fetches it again.
            const audit =
              early?.hashed && !swap.swapped ? early : await voicePins.auditDir(dest, pin);
            const removed = voicePins.removeBad(dest, audit);
            if (removed.length)
              onEvent?.({ status: `repairing ${removed.length} damaged file(s)` });
          }
          const todo = wanted.filter((file) => !fs.existsSync(path.join(dest, file)));
          fetchedCount = todo.length;
          const sizeOf = (file) => Number(listing.meta?.[file]?.size) || 0;
          if (pin && todo.length) {
            // Room for the whole download and its part files before the first byte: 1.3 times the bytes still to fetch.
            const room = voicePins.diskPreflight(
              dest,
              todo.reduce((sum, file) => sum + sizeOf(file), 0),
              deps.statfs ? { statfs: deps.statfs } : {},
            );
            if (!room.ok) {
              onEvent?.({ status: room.error });
              const error = new Error(`disk full: ${room.error}`);
              error.code = "ENOSPC";
              throw error;
            }
          }
          // First choice on a line that can carry it: Hugging Face's official client with hf_xet (see hf-hub-download.cjs). It
          // is used only against huggingface.co itself, never on a slow or crawling line (electron/net-line.cjs: there
          // FRIDAY's own downloader is the better road, it resumes and keeps its part), and any failure falls through to the
          // downloader below, which takes over the bytes the client already moved.
          const hub = deps.hub || require("./hf-hub-download.cjs");
          const mode = hub.engineMode(process.env);
          const line = deps.line || lineOf(runRoot, process.env);
          const counted = runCount("model-download", runRoot);
          // A client that already failed in this run (no byte, or a dead route) is not waited for again:
          // each large model used to cost another minute before FRIDAY's own downloader took over.
          const hubFailedEarlier = mode === "auto" && Boolean(hub.isBroken && hub.isBroken());
          const slowLine = mode === "auto" && line.useHubClient === false;
          if (hubFailedEarlier && todo.length) {
            onEvent?.({
              status:
                "the Hugging Face client failed earlier in this run; using FRIDAY's own downloader",
            });
          } else if (slowLine && todo.length) {
            onEvent?.({
              status: `own downloader (${line.tier} line): it resumes and keeps its part`,
            });
          }
          if (
            todo.length &&
            mode !== "own" &&
            !hubFailedEarlier &&
            !slowLine &&
            listing.host === (source.mirror || "https://huggingface.co")
          ) {
            const python =
              deps.hubPython !== undefined ? deps.hubPython : hub.findPython({ root: installRoot });
            if (await hubReady(hub, python)) {
              onEvent?.({ status: "source: Hugging Face official client (hf_xet)" });
              const hubFiles = todo.map((file) => ({
                name: file,
                size: sizeOf(file),
                sha256: listing.meta?.[file]?.sha256 || "",
              }));
              const attemptClient = () =>
                hub.download({
                  repo: source.repo,
                  dest,
                  python,
                  files: hubFiles,
                  ...(pin ? { revision: pin.revision } : {}),
                  ...(source.mirror ? { mirror: source.mirror } : {}),
                  onProgress: onEvent,
                  signal,
                  line,
                  root: runRoot,
                });
              let res = await attemptClient();
              // A client that had started (bytes moved) and then dropped with an error of its own is a network hiccup, not
              // a dead route: once more, resuming from what it kept. A client cut off for a quiet window made no progress
              // for that long: asking it again would only spend the window twice, so FRIDAY's own downloader takes over now.
              const quiet =
                res.stalled === true ||
                /no byte (?:for|in the first)/i.test(String(res.error || ""));
              if (!res.ok && res.reached > 0 && !quiet && !signal?.aborted && mode !== "own") {
                onEvent?.({
                  status: `the Hugging Face client dropped after ${Math.round(res.reached / 1024 ** 2)} MB (${res.error}); trying it once more`,
                });
                res = await attemptClient();
              }
              if (signal?.aborted) throw abortError(signal);
              if (res.ok) {
                bytes = res.bytes;
                engine = "hub";
                // The client's own counter recorded this set's speed sample (bytes fetched now, in its own seconds): a second
                // one here would carry the whole size of a resumed set.
              } else {
                if (hub.markBroken) hub.markBroken();
                // What the client did fetch is not thrown away: the longest `.incomplete` prefix of each file becomes the
                // `.part` the own downloader resumes from (a wrong byte is still caught by the file's SHA-256).
                let adopted = 0;
                if (typeof hub.takeIncomplete === "function") {
                  // A table is written only for a file whose part the client's prefix replaced: a part of the own downloader
                  // (ranges written at their offsets, holes between them) keeps the table that says which ranges it holds.
                  const taken = [];
                  for (const file of todo) {
                    const got = hub.takeIncomplete(dest, file, sizeOf(file));
                    adopted += got;
                    if (got > 0) taken.push(file);
                  }
                  if (taken.length) writeAdoptedTables(dest, taken, sizeOf, line);
                }
                onEvent?.({
                  status: `the Hugging Face client did not finish (${res.error}); using FRIDAY's own downloader${
                    adopted > 0
                      ? `, which carries on from the ${Math.round(adopted / 1024 ** 2)} MB the client fetched`
                      : ""
                  }`,
                });
                if (mode === "hub") throw new Error(`Hugging Face client: ${res.error}`);
              }
            } else if (mode === "hub") {
              throw new Error(
                "the Hugging Face client (huggingface_hub with hf_xet) is not installed",
              );
            }
          }
          if (engine === "own") {
            // A file the client finished (and a file this run already has whole) is not fetched again.
            const rest = await filesStillMissing(dest, todo, listing.meta, deps);
            const progress = combinedProgress(rest.length, onEvent, rest.map(sizeOf));
            const ref = pin?.revision || "main";
            const fileUrl = (host, file) =>
              `${host}/${source.repo}/resolve/${ref}/${encodeRepoPath(file)}?download=true`;
            const knobs = lineOptions(line);
            const fetchedSink = { bytes: 0 };
            const ownStarted = Date.now();
            const fetchAll = () =>
              mapPool(rest, PARALLEL_FILES, async (file, index) => {
                const row = listing.meta && listing.meta[file] ? listing.meta[file] : {};
                return (deps.downloadUrl || downloadUrl)(
                  fileUrl(listing.host, file),
                  path.join(dest, file),
                  {
                    alternates: source.mirror
                      ? []
                      : HF_HOSTS.filter((host) => host !== listing.host).map((host) =>
                          fileUrl(host, file),
                        ),
                    onEvent: progress.forFile(index, path.basename(file)),
                    signal,
                    label: `downloading ${path.basename(file)}`,
                    control: job.control,
                    sha256: row.sha256 || "",
                    needBytes: row.size || 0,
                    ...knobs,
                    runRoot,
                    // The files of one set share the line: the set is one speed sample, not each file.
                    noSample: true,
                    fetchedSink,
                  },
                );
              });
            // The mirror host is on the allowlist only for this call (download-safety withOptInMirror).
            const sizes = await (source.mirror ? safety.withOptInMirror(fetchAll) : fetchAll());
            bytes =
              sizes.reduce((sum, size) => sum + size, 0) +
              todo
                .filter((file) => !rest.includes(file))
                .reduce((sum, file) => sum + sizeOf(file), 0);
            // Only the bytes this run fetched, over the time they took (a resumed part is not network time).
            if (fetchedSink.bytes > 0)
              counted.sample({
                id: modelId,
                bytes: fetchedSink.bytes,
                seconds: (Date.now() - ownStarted) / 1000,
              });
            // What a Hugging Face client left behind when it gave up (parts, chunk cache) is of no use any more.
            const hub = deps.hub || require("./hf-hub-download.cjs");
            if (typeof hub.discardCache === "function") hub.discardCache(dest);
          }
          if (pin) {
            await certifyPinnedFolder({
              dest,
              pin,
              repo: source.repo,
              todo,
              modelId,
              root,
              canonical,
              deps,
              onEvent,
            });
          }
        } catch (err) {
          // A pause keeps the part files so the download carries on; anything else puts the working revision back.
          if (signal?.aborted && signal.reason === "pause") throw err;
          throw keepPrevious(err);
        }
        remember(root, job, {
          status: "installed",
          dest,
          sourceUrl: `${source.mirror || "https://huggingface.co"}/${source.repo}`,
          bytes,
        });
        // When a local build was in the chain, say which source served this folder (the build failed or has no file).
        // A mirror copy is left unnamed: the served-source note knows no mirror label.
        if (localInChain && pin && fetchedCount > 0 && !source.mirror)
          writeServedSource(dest, voiceWeights.OFFICIAL_LABEL, pin, deps);
        const servedFrom = localInChain && pin ? voiceWeights.servedSource(dest, pin) : "";
        return {
          ok: true,
          via: "hf-repo",
          path: dest,
          bytes,
          source: label,
          engine,
          ...(servedFrom ? { servedFrom } : {}),
          attempts,
        };
      }

      throw new Error(`unsupported source kind: ${source.kind}`);
    } catch (err) {
      if (signal?.aborted) {
        if (signal.reason === "pause") {
          if (active) {
            remember(root, job, {
              status: "paused",
              dest: active.dest,
              sourceUrl: active.sourceUrl,
              sha256: active.sha256,
              error: "paused",
            });
          }
          return { ok: false, error: "paused", cause: "pause", attempts };
        }
        const cancelled = voiceInstall.classifyDownloadError("cancelled");
        return { ok: false, error: cancelled.line, cause: cancelled.cause, attempts };
      }
      const classified = voiceInstall.classifyDownloadError(errorText(err));
      attempts.push({ source: label, error: classified.line, cause: classified.cause });
      onEvent?.({
        status: `source failed (${label}): ${classified.line}`,
        cause: classified.cause,
      });
    }
  }

  const last = attempts[attempts.length - 1];
  return {
    ok: false,
    error: last?.error || `all ${sources.length} source(s) failed`,
    cause: last?.cause || "network",
    attempts,
  };
}

/**
 * Weights FRIDAY itself downloaded into `<FRIDAY_ROOT>/models`.
 * Used by llama.cpp / vLLM conditional start — never the LM Studio or
 * Hugging Face caches, which are not this registry.
 */
function listLocalWeights(dir) {
  const found = [];
  if (!dir) return found;
  const walk = (current, level) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (level > 0) walk(full, level - 1);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (ext !== ".gguf" && ext !== ".safetensors") continue;
      found.push({ path: full, name: entry.name, format: ext.slice(1) });
    }
  };
  if (fs.existsSync(dir)) walk(dir, 2);
  return found;
}

/** One path per GGUF model; multi-part `-00001-of-00002` shards count as one. */
function uniqueGgufPaths(files) {
  const groups = new Map();
  for (const file of files || []) {
    if (String(file.format || "").toLowerCase() !== "gguf" || !file.path) continue;
    const base = path.basename(file.path);
    const shard = /^(.+)-\d{5}-of-\d{5}\.gguf$/i.exec(base);
    const key = shard ? path.join(path.dirname(file.path), shard[1].toLowerCase()) : file.path;
    if (!groups.has(key)) groups.set(key, file.path);
  }
  return [...groups.values()];
}

/** Parent folders that contain at least one `.safetensors` file (vLLM / MLX). */
function uniqueSafetensorDirs(files) {
  const dirs = new Set();
  for (const file of files || []) {
    if (String(file.format || "").toLowerCase() !== "safetensors" || !file.path) continue;
    dirs.add(path.dirname(file.path));
  }
  return [...dirs];
}

function selfCheckPlan(input) {
  return voiceInstall.downloadSelfCheck(input);
}

/** One download, with the owner's Hugging Face token (deps.hfToken) in place while it runs. */
let tokenUsers = 0;
async function downloadModel(job, onEvent, signal, deps = {}) {
  if (deps.hfToken) {
    hfToken = String(deps.hfToken);
    tokenUsers += 1;
  }
  try {
    return await downloadModelInner(job, onEvent, signal, deps);
  } finally {
    if (deps.hfToken && (tokenUsers -= 1) <= 0) {
      tokenUsers = 0;
      hfToken = null;
    }
  }
}

/**
 * Remove what a download of one catalog model created: its engine registration
 * (the tag registerGguf made under the catalog id), its folder under the models
 * root and, for a Hugging Face repo snapshot, its runner cache link. Only a plain
 * catalog id is accepted and only inside the models root; an absent piece is
 * reported as absent, never as removed.
 *
 * @param {string} modelId  catalog id (the folder name the download used)
 * @param {object} io
 * @param {string} io.modelsRoot      <ROOT>/models
 * @param {(tag: string) => Promise<{ok: boolean, error?: string}>} io.ollamaDelete
 * @param {string[]} [io.repos]        Hugging Face repo ids this model was fetched from
 * @param {{listRegistered: Function, unregister: Function, root: string}|null} [io.hf]
 * @param {object} [io.fs]
 */
async function removeDownloaded(modelId, io = {}) {
  if (!isSafeModelId(modelId)) return { ok: false, removed: [], error: "model id is not valid" };
  const fsx = io.fs || fs;
  const removed = [];
  const failed = [];
  try {
    const res = await io.ollamaDelete(modelId);
    if (res?.ok) removed.push("engine registration");
    else if (
      res &&
      !/404|not found|no such|not running|unreachable|ECONNREFUSED/i.test(String(res.error || ""))
    )
      failed.push(`engine registration: ${res.error || "refused"}`);
  } catch (err) {
    failed.push(`engine registration: ${String(err?.message || err)}`);
  }
  if (io.hf && Array.isArray(io.repos) && io.repos.length) {
    try {
      const listed = new Set(io.hf.listRegistered(io.hf.root));
      for (const repo of io.repos) {
        if (!listed.has(repo)) continue;
        if (io.hf.unregister(io.hf.root, repo)) removed.push(`runner cache ${repo}`);
        else failed.push(`runner cache ${repo}`);
      }
    } catch (err) {
      failed.push(`runner cache: ${String(err?.message || err)}`);
    }
  }
  if (io.modelsRoot) {
    const root = path.resolve(io.modelsRoot);
    const folder = path.resolve(root, modelId);
    try {
      const st = fsx.lstatSync(folder);
      // A link or a path that left the models root is never followed or deleted.
      if (st.isSymbolicLink() || !st.isDirectory() || path.dirname(folder) !== root) {
        failed.push("model folder is not a plain folder inside the models folder");
      } else {
        fsx.rmSync(folder, { recursive: true, force: true });
        removed.push("model files");
      }
    } catch (err) {
      if (err?.code !== "ENOENT") failed.push(`model files: ${String(err?.message || err)}`);
    }
  }
  return failed.length ? { ok: false, removed, error: failed.join("; ") } : { ok: true, removed };
}

module.exports = {
  lineOf,
  lineOptions,
  runCount,
  writeAdoptedTables,
  filesStillMissing,
  pipeReader,
  fsyncFileAsync,
  removeDownloaded,
  installResolvedHelper,
  certifyPinnedFolder,
  isSafeModelId,
  auditPinnedFolder,
  withHfAuth,
  HF_HOSTS,
  selfCheckPlan,
  hfFiles,
  pickGguf,
  headInfo,
  hashFile,
  hashFileAsync,
  assertDiskRoom,
  assertSha256,
  downloadUrl,
  fetchWithFallback,
  engineTransfer,
  acquireDestLock,
  sweepStaleLeftovers,
  withHfMirrorRoad,
  withOfficialGguf,
  orderRoads,
  planSources,
  classifyFailure,
  authHeadersFor,
  renameWithRetry,
  longPath,
  encodeRepoPath,
  rateWaitMs,
  aria2Plan,
  aria2Args,
  aria2Transfer,
  parseAria2Progress,
  FALLBACK_STALL_MS,
  joinParts,
  fetchPlanFile,
  mapPool,
  combinedProgress,
  planSegments,
  hostBoard,
  CHUNK_BYTES,
  SEGMENT_THRESHOLD,
  MAX_SEGMENTS,
  PARALLEL_FILES,
  normaliseDownloadAbort,
  registerGguf,
  registerGgufWithFamily,
  officialFamilyConfig,
  downloadModel,
  errorText,
  listLocalWeights,
  uniqueGgufPaths,
  uniqueSafetensorDirs,
  safety,
  library,
};
