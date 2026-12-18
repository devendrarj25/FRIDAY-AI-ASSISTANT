/**
 * Segmented parallel download for large release files (Setup, Portable, test
 * builds, source archives that announce a length).
 *
 * One connection to GitHub's storage host rarely fills a fast line; 4 to 8
 * ranged connections do. The routine:
 *  - Probes with `Range: bytes=0-0`. Only a 206 with a `Content-Range` total
 *    qualifies; a server that answers 200, or a file below `minTotalBytes`,
 *    returns { ok:false, fallback:true } and the caller uses the single stream.
 *  - Walks GitHub's redirect by hand (resilient-download.followRedirects), so the
 *    token goes to the first host only and never to the signed storage host. The
 *    signed address the chain ended on is reused for every segment; when it
 *    expires (401/403/400 from the storage host) it is resolved again once.
 *  - Splits the file into pieces (about four per connection, never smaller than
 *    `minPieceBytes`), a queue feeds the connections, and every piece resumes on
 *    its own with a growing pause.
 *  - Keeps a part table next to the sparse part file, so a restart continues from
 *    what each piece already holds. The table is only a hint: the finished file
 *    is size-checked and hashed (`validate`) before the one rename into place.
 *  - Paces bulk bytes through the governor (download-safety.paceBulk).
 *  - Reports live progress across all pieces (bytes, speed, time left).
 * Nothing here imports Electron; the network layer and the clock are injected.
 */
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const {
  followRedirects,
  DownloadError,
  hostOf,
  authAllowed,
  commitFile,
  looksLikeHtml,
  freeBytes,
} = require("./resilient-download.cjs");

const MB = 1048576;
// Network chunks are gathered into writes of about this size (no artificial 64 KB writes).
const WRITE_BATCH = MB;

const DEFAULTS = Object.freeze({
  minTotalBytes: 16 * MB,
  minPieceBytes: 4 * MB,
  pieceAttempts: 5,
  stallMs: 30_000,
  backoffMs: [500, 1_000, 2_000, 4_000],
  tableEveryMs: 750,
});

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A line slower than this (about 20 Mbit/s, in bytes a second) gets few connections: each piece then finishes and resumes cleanly. */
const SLOW_LINE_BPS = 2_500_000;
const SLOW_LINE_WORKERS = 3;

/**
 * 4 connections for a mid-size file, up to 8 for the biggest. `lineBps` is the line speed the resource governor already
 * learned from earlier downloads (0 or absent: unknown, so the table above decides); a slow line takes at most 3.
 */
function workersFor(total, wanted, lineBps = 0) {
  const clamp = (n) => Math.max(1, Math.min(8, Math.floor(n)));
  if (Number(wanted) > 0) return clamp(wanted);
  const bySize = total >= 200 * MB ? 8 : total >= 64 * MB ? 6 : 4;
  const speed = Number(lineBps);
  return speed > 0 && speed < SLOW_LINE_BPS ? Math.min(bySize, SLOW_LINE_WORKERS) : bySize;
}

/** Inclusive byte ranges that cover [0, total). */
function planPieces(total, workers, minPiece = DEFAULTS.minPieceBytes) {
  const size = Math.max(minPiece, Math.ceil(total / (workers * 4)));
  const pieces = [];
  for (let start = 0; start < total; start += size) {
    pieces.push({ start, end: Math.min(total - 1, start + size - 1), done: 0 });
  }
  return pieces;
}

const tableFile = (part) => `${part}.json`;

async function readTable(part, total, etag) {
  try {
    const table = JSON.parse(await fsp.readFile(tableFile(part), "utf8"));
    if (table?.v !== 1 || table.total !== total || !Array.isArray(table.pieces)) return null;
    if (etag && table.etag && table.etag !== etag) return null;
    let covered = 0;
    for (const piece of table.pieces) {
      if (
        !Number.isInteger(piece.start) ||
        !Number.isInteger(piece.end) ||
        piece.start !== covered ||
        piece.end < piece.start ||
        !Number.isInteger(piece.done) ||
        piece.done < 0 ||
        piece.done > piece.end - piece.start + 1
      ) {
        return null;
      }
      covered = piece.end + 1;
    }
    return covered === total ? table : null;
  } catch {
    return null;
  }
}

async function writeTable(part, text) {
  const temp = `${tableFile(part)}.tmp`;
  await fsp.writeFile(temp, text);
  await fsp.rename(temp, tableFile(part));
}

const rangeTotal = (res) => {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(res.headers?.get?.("content-range") || "");
  return match ? { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) } : null;
};

const cancelBody = async (res) => {
  try {
    await res?.body?.cancel?.();
  } catch {
    /* already closed */
  }
};

/**
 * Ask for the first byte. Returns the real size, the signed address the chain
 * ended on and the validator, or { ok:false, reason } when ranges cannot be used.
 */
async function probe({ url, headers, auth, fetchImpl, signal }) {
  const track = { url: null };
  const res = await followRedirects(url, {
    fetchImpl,
    headers: { ...headers, range: "bytes=0-0" },
    auth,
    signal,
    track,
  });
  const info = res.status === 206 ? rangeTotal(res) : null;
  const etag = res.headers?.get?.("etag") || "";
  await cancelBody(res);
  if (!info || info.start !== 0 || !(info.total > 0)) {
    return { ok: false, reason: res.status === 206 ? "no-total" : `status-${res.status}` };
  }
  return { ok: true, total: info.total, finalUrl: track.url || url, etag };
}

/**
 * Download `url` to `dest` in parallel pieces.
 * Returns { ok, file, bytes, segmented:true, workers, resumed, attempts:1 } or
 * { ok:false, fallback:true } (ranges unusable: use one stream), or
 * { ok:false, cancelled|fatal|error, resumable }.
 */
async function downloadSegmented(options = {}) {
  const {
    url,
    dest,
    headers = {},
    token = "",
    expectedBytes = 0,
    signal: outer,
    onProgress = () => {},
    fetchImpl,
    sleep = defaultSleep,
    now = Date.now,
    validate = null,
    freeSpace = freeBytes,
    phase = "Downloading",
    workers: wantedWorkers,
    minTotalBytes = DEFAULTS.minTotalBytes,
    minPieceBytes = DEFAULTS.minPieceBytes,
    pieceAttempts = DEFAULTS.pieceAttempts,
    stallMs = DEFAULTS.stallMs,
    backoffMs = DEFAULTS.backoffMs,
    tableEveryMs = DEFAULTS.tableEveryMs,
    pace = (bytes) => require("./download-safety.cjs").paceBulk(bytes),
    lineBps = () => require("./download-safety.cjs").learnedLineBps(),
  } = options;
  if (!url || !dest) return { ok: false, fallback: true, reason: "no-target" };
  const part = options.part || `${dest}.segments.part`;
  const auth = token ? { authorization: `Bearer ${token}` } : null;
  const baseHeaders = {
    "user-agent": "FRIDAY",
    accept: "application/octet-stream",
    "accept-encoding": "identity",
    ...headers,
  };
  if (outer?.aborted) return { ok: false, cancelled: true, error: "Cancelled.", resumable: true };

  // A file announced as small never needs the extra request of a probe.
  if (Number(expectedBytes) > 0 && Number(expectedBytes) < minTotalBytes) {
    return { ok: false, fallback: true, reason: "small" };
  }
  await fsp.mkdir(path.dirname(part), { recursive: true });
  let found;
  try {
    found = await probe({ url, headers: baseHeaders, auth, fetchImpl, signal: outer });
  } catch (error) {
    if (outer?.aborted) return { ok: false, cancelled: true, error: "Cancelled.", resumable: true };
    return { ok: false, fallback: true, reason: String(error?.message || error) };
  }
  if (!found.ok) return { ok: false, fallback: true, reason: found.reason };
  const total = found.total;
  if (total < minTotalBytes) return { ok: false, fallback: true, reason: "small" };
  if (Number(expectedBytes) > 0 && Number(expectedBytes) !== total) {
    return { ok: false, fallback: true, reason: "size-differs" };
  }
  const need = total + 64 * MB;
  const free = await freeSpace(path.dirname(part));
  if (free !== null && free < need) {
    return {
      ok: false,
      fatal: true,
      error: `Not enough free disk space: about ${Math.ceil(need / MB)} MB are needed and ${Math.ceil(free / MB)} MB are free on that drive. Free some space and press Retry.`,
      resumable: false,
    };
  }

  const workers = workersFor(
    total,
    wantedWorkers,
    typeof lineBps === "function" ? lineBps() : lineBps,
  );
  let table = await readTable(part, total, found.etag);
  let resumed = false;
  let sparse = null;
  try {
    sparse = (await fsp.stat(part)).size;
  } catch {
    sparse = null;
  }
  if (table && sparse === total) resumed = table.pieces.some((piece) => piece.done > 0);
  else {
    table = null;
    await fsp.rm(part, { force: true });
  }
  if (!table) {
    table = {
      v: 1,
      total,
      etag: found.etag,
      pieces: planPieces(total, workers, minPieceBytes),
    };
  }
  const handle = await fsp.open(part, sparse === total ? "r+" : "w+");
  if (sparse !== total) await handle.truncate(total);

  // The signed address, shared by every connection and renewed once it expires.
  const link = { url: found.finalUrl, renewing: null };
  const renew = () => {
    if (!link.renewing) {
      link.renewing = probe({ url, headers: baseHeaders, auth, fetchImpl, signal: outer })
        .then((again) => {
          if (!again.ok || again.total !== total) {
            throw new DownloadError("The download address could not be renewed.", {});
          }
          link.url = again.finalUrl;
        })
        .finally(() => {
          link.renewing = null;
        });
    }
    return link.renewing;
  };

  let received = table.pieces.reduce((sum, piece) => sum + piece.done, 0);
  const started = { at: now(), bytes: received };
  let smoothed = 0;
  let windowAt = now();
  let windowBytes = 0;
  let lastEmit = 0;
  let lastTable = 0;
  let active = 0;
  const emit = (force = false) => {
    const t = now();
    if (!force && t - lastEmit < 250) return;
    const seconds = Math.max(0.001, (t - windowAt) / 1000);
    const instant = windowBytes / seconds;
    smoothed = smoothed ? smoothed * 0.7 + instant * 0.3 : instant;
    windowAt = t;
    windowBytes = 0;
    lastEmit = t;
    const percent = Math.min(99, Math.round((received / total) * 100));
    onProgress({
      phase,
      percent: force && received >= total ? 100 : percent,
      received,
      total,
      speedBps: Math.round(smoothed),
      speedMbps: Math.round((smoothed / MB) * 10) / 10,
      etaSeconds: smoothed > 0 ? Math.max(0, Math.round((total - received) / smoothed)) : null,
      attempt: 1,
      attempts: 1,
      state: "DOWNLOADING",
      segments: table.pieces.length,
      connections: Math.min(workers, active || workers),
    });
  };
  // One table write at a time (a shared temp file); a snapshot of the table is taken when the write starts.
  let saving = null;
  const saveTable = async (force = false) => {
    const t = now();
    if (!force && (saving || t - lastTable < tableEveryMs)) return;
    if (saving) await saving;
    lastTable = t;
    saving = writeTable(part, JSON.stringify(table))
      .catch(() => {
        /* the table is a hint; the next save may work */
      })
      .finally(() => {
        saving = null;
      });
    await saving;
  };

  let stop = null; // the first fatal error ends every connection
  const inner = new AbortController();
  const onOuter = () => inner.abort();
  outer?.addEventListener?.("abort", onOuter, { once: true });

  async function runPiece(piece) {
    let last = null;
    for (let attempt = 1; attempt <= pieceAttempts; attempt += 1) {
      if (inner.signal.aborted || stop) return;
      const from = piece.start + piece.done;
      if (from > piece.end) return;
      const guard = new AbortController();
      const onInner = () => guard.abort();
      inner.signal.addEventListener("abort", onInner, { once: true });
      let stalled = false;
      let timer = null;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stalled = true;
          guard.abort();
        }, stallMs);
        timer.unref?.();
      };
      try {
        arm();
        const res = await followRequest(from, piece.end, guard.signal);
        if (res.status !== 206) {
          await cancelBody(res);
          throw new DownloadError(
            res.status === 200
              ? "The server stopped honouring byte ranges."
              : `The server answered ${res.status}.`,
            { code: res.status === 200 ? "RANGE" : "", fatal: [404, 410].includes(res.status) },
          );
        }
        const info = rangeTotal(res);
        if (!info || info.start !== from || info.total !== total) {
          await cancelBody(res);
          throw new DownloadError("The server answered a different part than asked for.", {
            code: "RANGE",
          });
        }
        const reader = res.body.getReader();
        let position = from;
        // Network chunks are small (16 to 64 KB): they are gathered and written in pieces of WRITE_BATCH bytes (one
        // positional write each), so the disk is asked a few times a second instead of thousands. Only written bytes count
        // toward the piece, so a cut connection resumes from what is really on disk.
        let pending = [];
        let pendingBytes = 0;
        let flushedAt = now();
        const flush = async () => {
          if (!pendingBytes) return;
          flushedAt = now();
          const block = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingBytes);
          pending = [];
          pendingBytes = 0;
          await handle.write(block, 0, block.length, position);
          await pace(block.length);
          position += block.length;
          piece.done += block.length;
          received += block.length;
          windowBytes += block.length;
          emit();
          void saveTable();
        };
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          arm();
          const room = piece.end + 1 - position - pendingBytes;
          const chunk = value.length > room ? value.subarray(0, room) : value;
          if (!chunk.length) break;
          pending.push(chunk);
          pendingBytes += chunk.length;
          // A slow connection still reports its bytes: a write is made at the latest every 250 ms.
          if (
            pendingBytes >= WRITE_BATCH ||
            position + pendingBytes > piece.end ||
            now() - flushedAt >= 250
          )
            await flush();
          if (position > piece.end) break;
        }
        await flush();
        try {
          await reader.cancel();
        } catch {
          /* closed */
        }
        if (piece.done < piece.end - piece.start + 1) {
          throw new DownloadError("The connection closed early.", { code: "SHORT" });
        }
        return;
      } catch (error) {
        last = error;
        if (inner.signal.aborted || stop) return;
        if (error?.fatal || error?.code === "RANGE") throw error;
        if (attempt >= pieceAttempts) break;
        const wait = Math.max(
          error?.waitMs || 0,
          backoffMs[Math.min(attempt - 1, backoffMs.length - 1)] ?? 4_000,
        );
        await sleep(wait);
      } finally {
        clearTimeout(timer);
        inner.signal.removeEventListener("abort", onInner);
      }
    }
    throw last || new DownloadError("A segment of the download failed.", {});
  }

  // One ranged request bound to the per-attempt stall guard; renews an expired signed address once.
  async function followRequest(from, to, guardSignal) {
    const res = await followRedirects(link.url, {
      fetchImpl,
      headers: { ...baseHeaders, range: `bytes=${from}-${to}` },
      auth: authAllowed(url, link.url) ? auth : null,
      signal: guardSignal,
    });
    const limited =
      res.status === 429 ||
      (res.status === 403 && res.headers?.get?.("x-ratelimit-remaining") === "0");
    if (limited) {
      await cancelBody(res);
      const error = new DownloadError("GitHub's request limit is used up. FRIDAY waits.", {
        status: res.status,
      });
      error.waitMs = Math.min(Number(res.headers?.get?.("retry-after")) || 5, 60) * 1000;
      // Another official source is waiting: report the limit at once instead of waiting here.
      if (options.failFast) error.fatal = true;
      throw error;
    }
    if ([400, 401, 403].includes(res.status)) {
      await cancelBody(res);
      await renew();
      const again = await followRedirects(link.url, {
        fetchImpl,
        headers: { ...baseHeaders, range: `bytes=${from}-${to}` },
        auth: authAllowed(url, link.url) ? auth : null,
        signal: guardSignal,
      });
      return again;
    }
    return res;
  }

  const queue = table.pieces.filter((piece) => piece.done < piece.end - piece.start + 1);
  let cursor = 0;
  const lanes = Array.from({ length: Math.min(workers, Math.max(1, queue.length)) }, async () => {
    for (;;) {
      if (stop || inner.signal.aborted) return;
      const piece = queue[cursor];
      cursor += 1;
      if (!piece) return;
      active += 1;
      try {
        await runPiece(piece);
      } catch (error) {
        stop = stop || error;
        inner.abort();
        return;
      } finally {
        active -= 1;
      }
    }
  });

  try {
    await Promise.all(lanes);
  } finally {
    outer?.removeEventListener?.("abort", onOuter);
  }
  await saveTable(true);
  try {
    await handle.close();
  } catch {
    /* closed */
  }

  if (outer?.aborted) {
    return { ok: false, cancelled: true, error: "Cancelled.", resumable: true, attempts: 1 };
  }
  if (stop) {
    if (stop.code === "RANGE") {
      // The server changed its mind about ranges or the file: restart as one stream.
      await fsp.rm(part, { force: true });
      await fsp.rm(tableFile(part), { force: true });
      return { ok: false, fallback: true, reason: "range-changed" };
    }
    if (stop.fatal) {
      await fsp.rm(part, { force: true });
      await fsp.rm(tableFile(part), { force: true });
      return { ok: false, fatal: true, error: stop.message, status: stop.status, attempts: 1 };
    }
    return {
      ok: false,
      error: `${stop.message || "The download failed."} What arrived is kept and the next try continues from it.`,
      resumable: true,
      attempts: 1,
    };
  }

  const size = (await fsp.stat(part)).size;
  if (size !== total || table.pieces.some((piece) => piece.done !== piece.end - piece.start + 1)) {
    return { ok: false, error: "The download is incomplete.", resumable: true, attempts: 1 };
  }
  emit(true);
  if (looksLikeHtml(part)) {
    await fsp.rm(part, { force: true });
    await fsp.rm(tableFile(part), { force: true });
    return {
      ok: false,
      fatal: true,
      error: "The server returned a web page instead of the file.",
      attempts: 1,
    };
  }
  if (validate) {
    const problem = await validate(part, size);
    if (problem) {
      // Something on disk or on the wire was wrong: drop everything and let the
      // single stream (which restarts cleanly) have the next try.
      await fsp.rm(part, { force: true });
      await fsp.rm(tableFile(part), { force: true });
      return { ok: false, fallback: true, reason: "invalid", error: String(problem) };
    }
  }
  await commitFile(part, dest, { sleep });
  await fsp.rm(tableFile(part), { force: true });
  return {
    ok: true,
    file: dest,
    bytes: size,
    attempts: 1,
    resumed,
    segmented: true,
    workers,
    elapsedMs: now() - started.at,
  };
}

module.exports = {
  DEFAULTS,
  downloadSegmented,
  planPieces,
  workersFor,
  SLOW_LINE_BPS,
  probe,
  readTable,
};
