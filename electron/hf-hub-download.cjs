/**
 * Hugging Face's official client as the first way to fetch a repo's weights.
 *
 * A plain `resolve/main/<file>` request for a Xet-backed file is answered by Hugging Face's
 * LFS bridge, a compatibility path for older clients that rebuilds the file on the server. The
 * official `huggingface_hub` client with `hf_xet` (both already installed in FRIDAY's Python
 * environment, because faster-whisper depends on them) reads the chunks in parallel and is the
 * path Hugging Face documents for speed (`HF_XET_HIGH_PERFORMANCE=1` lets it use every core and
 * a high-bandwidth line). The downloader in model-download.cjs stays as the fallback: this one is
 * tried first, is cut off when no byte arrives for a minute, and every weight it fetches is
 * checked against the SHA-256 Hugging Face lists, so a bad or half result is never kept.
 *
 * Progress is read from the folder (finished files plus the client's `.incomplete` parts) rather
 * than from the client's own bars, so it needs nothing from the client but the files.
 */
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stopChild } = require("./app-lifecycle.cjs");

const STALL_MS = 60_000;
/** No byte at all this long after the start means this client cannot reach its servers from this PC. */
const START_MS = 25_000;
const POLL_MS = 500;
/** How long a failed client is left alone: the next files of the same run go straight to FRIDAY's downloader. */
const BROKEN_FOR_MS = 30 * 60_000;
let brokenUntil = 0;

const HF_OWN_HOST = /^(?:[\w-]+\.)?(?:huggingface\.co|hf\.co)$/i;
const TOKEN_VARS = ["HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HUGGINGFACE_HUB_TOKEN"];

/**
 * The client's environment for one attempt. The client gives up on a quiet read after 60 s
 * (HF_HUB_DOWNLOAD_TIMEOUT, unless the owner set another value). An attempt through a mirror
 * (`mirror` = its https base, or an HF_ENDPOINT that is not Hugging Face) turns Xet off
 * (HF_HUB_DISABLE_XET=1: a mirror serves plain files) and drops the Hugging Face token, which only
 * ever goes to huggingface.co and hf.co.
 */
function clientEnv(env = process.env, mirror = "") {
  const out = { ...env };
  if (!String(out.HF_HUB_DOWNLOAD_TIMEOUT || "").trim()) out.HF_HUB_DOWNLOAD_TIMEOUT = "60";
  if (mirror) out.HF_ENDPOINT = String(mirror).replace(/\/+$/, "");
  let endpointHost = "";
  try {
    endpointHost = out.HF_ENDPOINT ? new URL(String(out.HF_ENDPOINT)).hostname : "";
  } catch {
    endpointHost = "unparsable";
  }
  if (endpointHost && !HF_OWN_HOST.test(endpointHost)) {
    out.HF_HUB_DISABLE_XET = "1";
    for (const name of TOKEN_VARS) delete out[name];
    // The client also reads a saved login (HF_HOME/token) on its own: switch that off and point the
    // token file at a path that never exists, so no token reaches a host that is not Hugging Face.
    out.HF_HUB_DISABLE_IMPLICIT_TOKEN = "1";
    out.HF_TOKEN_PATH = path.join(
      String(out.HF_HOME || "").trim() || os.tmpdir(),
      "friday-no-token-for-mirrors",
    );
  }
  return out;
}

/**
 * The environment of one download: the client's own (`clientEnv`) plus FRIDAY's settings. High-performance Xet is the
 * default and only the default: a value the caller already set (Doctor's rungs send "0" on a PC where it stalls) is kept.
 */
function downloadEnv(dest, env = process.env, mirror = "") {
  const callerXet = String(env?.HF_XET_HIGH_PERFORMANCE ?? "").trim();
  return {
    ...clientEnv(env, mirror),
    HF_XET_HIGH_PERFORMANCE: callerXet || "1",
    HF_HUB_DISABLE_TELEMETRY: "1",
    HF_HUB_DISABLE_PROGRESS_BARS: "0", // the client reports its bytes through the bar (see SCRIPT)
    HF_XET_CACHE: path.join(dest, CACHE_DIR, "xet"), // inside the folder that is cleaned up afterwards
    HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
    PYTHONIOENCODING: "utf-8",
  };
}

/** Remember that the client failed, so the rest of this run does not wait for it again. */
function markBroken(now = Date.now()) {
  brokenUntil = now + BROKEN_FOR_MS;
}

/** Did the client fail a moment ago? */
function isBroken(now = Date.now()) {
  return now < brokenUntil;
}

/** How long the client may take to move its first byte, by how much it has to fetch. */
function startWindowMs(totalBytes) {
  const extra = Math.floor((Number(totalBytes) || 0) / (100 * 1024 * 1024)) * 2000;
  return Math.min(120_000, START_MS + extra);
}

/** Test hook: forget a failure. */
function resetBroken() {
  brokenUntil = 0;
}
const CACHE_DIR = path.join(".cache", "huggingface");

/**
 * The client's own byte count, one tab-separated line at most four times a second:
 *   FRIDAYBYTES <bar name> <bytes so far> <bytes in all>
 * A Xet download writes its file late and in a jump (the disk shows nothing for minutes on a big file), so the
 * folder cannot say whether the client is alive; the client's progress bar can. The bar draws into a sink, so
 * nothing else is printed.
 */
const SCRIPT = [
  "import io, json, sys, time",
  "from tqdm.auto import tqdm",
  "from huggingface_hub import snapshot_download",
  "repo, dest, files = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])",
  "revision = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else None",
  "class Beat(tqdm):",
  "    def __init__(self, *a, **k):",
  "        k['disable'] = False",
  "        k['file'] = io.StringIO()",
  "        super().__init__(*a, **k)",
  "        self._beat = 0.0",
  "    def update(self, n=1):",
  "        out = super().update(n)",
  "        if getattr(self, 'unit', '') == 'B' and self.total:",
  "            now = time.time()",
  "            if now - self._beat >= 0.25 or self.n >= self.total:",
  "                self._beat = now",
  "                name = str(self.desc or '').replace('\\t', ' ')",
  "                sys.stdout.write('FRIDAYBYTES\\t%s\\t%d\\t%d\\n' % (name, self.n, self.total))",
  "                sys.stdout.flush()",
  "        return out",
  "snapshot_download(repo_id=repo, local_dir=dest, allow_patterns=files, revision=revision, tqdm_class=Beat)",
].join("\n");

/** Which engine to use: auto (this one first), hub (this one only) or own (the built-in one). */
function engineMode(env = process.env) {
  const mode = String(env.FRIDAY_HF_ENGINE || "auto")
    .trim()
    .toLowerCase();
  return ["auto", "hub", "own"].includes(mode) ? mode : "auto";
}

/** The Python that holds huggingface_hub: an explicit one, else this checkout's virtual environment. */
function findPython({ env = process.env, exists = fs.existsSync, root = null } = {}) {
  const win = process.platform === "win32";
  const venv = (base) =>
    path.join(base, ".venv", win ? "Scripts" : "bin", win ? "python.exe" : "python");
  const list = [
    env.FRIDAY_PYTHON,
    venv(path.join(__dirname, "..")),
    root ? venv(path.join(root, "runtime")) : null,
  ].filter(Boolean);
  return list.find((file) => exists(file)) || null;
}

function runQuiet(python, args, { env, timeout = 20_000, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(python, args, {
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve({ code: -1, out: "" });
      return;
    }
    let out = "";
    const timer = setTimeout(() => {
      try {
        stopChild(child);
      } catch {
        /* already gone */
      }
      resolve({ code: -1, out });
    }, timeout);
    child.stdout?.on("data", (chunk) => (out += chunk));
    child.stderr?.on("data", (chunk) => (out += chunk));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: -1, out });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

/** True when the client and its Xet transport import in that Python. */
async function available(python, options = {}) {
  if (!python) return false;
  const res = await runQuiet(python, ["-c", "import huggingface_hub, hf_xet"], {
    env: options.env || process.env,
    spawnImpl: options.spawnImpl,
  });
  return res.code === 0;
}

function sizeOf(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** Every `.incomplete` part the client keeps for one file, whatever its hash suffix. */
function partsOf(dest, name) {
  const dir = path.join(dest, CACHE_DIR, "download", path.dirname(name));
  const base = path.basename(name);
  try {
    return fs
      .readdirSync(dir)
      .filter((entry) => entry.startsWith(`${base}.`) && entry.endsWith(".incomplete"))
      .map((entry) => path.join(dir, entry));
  } catch {
    return [];
  }
}

/**
 * Bytes on disk for the wanted files. A part counts for at most 99 percent of its file, so a client
 * that reserves the whole length up front can never show a finished download that is not.
 */
function bytesOnDisk(dest, files) {
  let done = 0;
  let touched = 0;
  for (const file of files) {
    const final = sizeOf(path.join(dest, file.name));
    if (final > 0 && (!file.size || final >= file.size)) {
      done += final;
      continue;
    }
    for (const part of partsOf(dest, file.name)) {
      const size = sizeOf(part);
      done += file.size ? Math.min(size, Math.floor(file.size * 0.99)) : size;
      try {
        touched = Math.max(touched, fs.statSync(part).mtimeMs);
      } catch {
        /* the client moved it */
      }
    }
  }
  return { done, touched };
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/** What the client left must be what Hugging Face lists, or none of it is kept. */
async function verify(dest, files) {
  for (const file of files) {
    const target = path.join(dest, file.name);
    const size = sizeOf(target);
    if (!size) return `${file.name} is missing`;
    if (file.size && size !== file.size) return `${file.name} has the wrong size`;
    if (file.sha256) {
      const got = await sha256File(target);
      if (got !== String(file.sha256).toLowerCase()) return `${file.name} fails its SHA-256`;
    }
  }
  return "";
}

/**
 * Remove the client's cache folder in `dest` (its `.incomplete` parts and the Xet chunk cache), and `.cache` itself
 * only when nothing else is in it. A failed client keeps it for its own one retry; the caller discards it once FRIDAY's
 * own downloader has the files.
 */
function discardCache(dest) {
  fs.rmSync(path.join(dest, CACHE_DIR), { recursive: true, force: true });
  try {
    fs.rmdirSync(path.join(dest, ".cache")); // only when nothing else is in it
  } catch {
    /* not empty or already gone */
  }
}

/**
 * Fetch `files` of `repo` into `dest` with the official client.
 * Resolves { ok: true, bytes } or { ok: false, error }; never throws. A file that fails its check is removed with the
 * client's cache folder; a client that stops early keeps its cache for its one retry, and the caller discards it
 * (`discardCache`) once its own downloader has the files.
 */
async function download({
  repo,
  dest,
  files,
  python,
  revision = "",
  env = process.env,
  mirror = "",
  onProgress = null,
  signal = null,
  stallMs = STALL_MS,
  startMs = null,
  pollMs = POLL_MS,
  spawnImpl = spawn,
}) {
  if (!python) return { ok: false, error: "no Python with huggingface_hub was found" };
  const wanted = files.map((file) => ({ ...file }));
  const total = wanted.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  // A big model takes the client longer to open (it lists the pieces and sets up the file first): two more
  // seconds of patience for every 100 MB, up to two minutes, instead of giving up on a 1.4 GB file after 25 s.
  const firstByteMs = startMs ?? startWindowMs(total);
  fs.mkdirSync(dest, { recursive: true });
  const childEnv = downloadEnv(dest, env, mirror);
  const args = [
    "-c",
    SCRIPT,
    repo,
    dest,
    JSON.stringify(wanted.map((file) => file.name)),
    revision,
  ];
  const started = Date.now();
  let failure = "";
  let reached = 0; // the most bytes the client reported or left on disk, even when it then failed
  const code = await new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(python, args, {
        env: childEnv,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      failure = String(err?.message || err);
      resolve(-1);
      return;
    }
    let log = "";
    child.stdout?.on("data", (chunk) => {
      log = (log + chunk).slice(-2000);
      feed(String(chunk));
    });
    child.stderr?.on("data", (chunk) => (log = (log + chunk).slice(-2000)));
    let best = 0;
    let lastMove = Date.now();
    let lastTouched = 0;
    // The client's own bytes: what it says it has downloaded, and when that last grew.
    let clientDone = 0;
    let pending = "";
    const barTop = new Map();
    const feed = (text) => {
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("FRIDAYBYTES\t")) continue;
        const [, bar, count] = line.split("\t");
        const bytes = Number(count) || 0;
        if (bytes > (barTop.get(bar) || 0)) {
          barTop.set(bar, bytes);
          lastMove = Math.max(lastMove, Date.now());
          if (/^download/i.test(bar) && bytes > clientDone) clientDone = bytes;
        }
      }
    };
    const samples = [];
    const stop = (why) => {
      failure = why;
      try {
        stopChild(child);
      } catch {
        /* already gone */
      }
    };
    const timer = setInterval(() => {
      if (signal?.aborted) return stop(String(signal.reason || "cancelled"));
      const onDisk = bytesOnDisk(dest, wanted);
      const touched = onDisk.touched;
      const done = total > 0 ? Math.min(total, Math.max(onDisk.done, clientDone)) : onDisk.done;
      // A part file that changed is a sign of life; its time stamp is never compared with this clock (a clock set
      // back would leave a "future" part alive for ever).
      const moved = done > best || (touched > 0 && touched !== lastTouched);
      lastTouched = touched;
      if (moved) lastMove = Date.now();
      best = Math.max(best, done);
      reached = best;
      const now = Date.now();
      samples.push([now, best]);
      while (samples.length > 2 && now - samples[0][0] > 4000) samples.shift();
      const [t0, b0] = samples[0];
      const rate = now > t0 ? ((best - b0) * 1000) / (now - t0) : 0;
      onProgress?.({
        status: "downloading with the Hugging Face client",
        bytesDone: best,
        bytesTotal: total,
        gbDone: Number((best / 1024 ** 3).toFixed(2)),
        gbTotal: Number((total / 1024 ** 3).toFixed(2)),
        connections: 0,
        host: "huggingface.co",
        progress: total > 0 ? Math.min(100, (best / total) * 100) : null,
        percent: total > 0 ? Math.min(100, Math.round((best / total) * 100)) : null,
        speedMbps: Number((rate / 1e6).toFixed(1)),
        etaSeconds: total > best && rate > 0 ? Math.round((total - best) / rate) : 0,
      });
      if (best === 0 && now - started > firstByteMs && now - lastMove > firstByteMs) {
        stop(`no byte in the first ${Math.round(firstByteMs / 1000)}s`);
      } else {
        // Once every byte has arrived the client still assembles and hashes the file: give that more time.
        const limit =
          total > 0 && clientDone >= total * 0.999 ? Math.max(stallMs, 180_000) : stallMs;
        if (now - lastMove > limit) stop(`no byte for ${Math.round(limit / 1000)}s`);
      }
    }, pollMs);
    child.on("error", (err) => {
      clearInterval(timer);
      failure = failure || String(err?.message || err);
      resolve(-1);
    });
    child.on("close", (exit) => {
      clearInterval(timer);
      if (exit !== 0 && !failure)
        failure = log.trim().split(/\r?\n/).slice(-1)[0] || `exit ${exit}`;
      resolve(exit);
    });
  });
  const cleanup = () => discardCache(dest);
  if (code !== 0) {
    return { ok: false, error: failure || `the client exited with ${code}`, reached };
  }
  const problem = await verify(dest, wanted);
  if (problem) {
    for (const file of wanted) fs.rmSync(path.join(dest, file.name), { force: true });
    cleanup();
    return { ok: false, error: problem };
  }
  cleanup();
  const bytes = wanted.reduce((sum, file) => sum + sizeOf(path.join(dest, file.name)), 0);
  return { ok: true, bytes, seconds: (Date.now() - started) / 1000 };
}

module.exports = {
  engineMode,
  clientEnv,
  downloadEnv,
  findPython,
  available,
  download,
  discardCache,
  bytesOnDisk,
  verify,
  markBroken,
  isBroken,
  resetBroken,
  startWindowMs,
  SCRIPT,
};
