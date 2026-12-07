/**
 * FRIDAY · wake-word engine bridge (bundled linear scorer + openWakeWord).
 *
 * status() copies resources/wake/friday.onnx into <FRIDAY_ROOT>/models/wake
 * when missing, then asks kernel/wake_word.py whether that model (or a custom
 * openWakeWord file) is ready. detect() scores one captured utterance BEFORE
 * it is transcribed, through a persistent `--serve` worker so the detector is
 * not reconstructed per clip.
 *
 * friday.onnx is installed for the default wake word "friday" only. A custom
 * word such as "jarvis" is ready only when jarvis.onnx (or an exact-stem
 * match) exists — never by silently scoring friday.onnx.
 *
 * This is not a live microphone tap. Clips still come from the shared
 * VoiceGate. When the configured model is missing, this reports that verbatim
 * and the caller keeps using the documented transcript fallback in
 * src/lib/friday/wake-word.ts.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile, spawn } = require("child_process");
const { killProcessTree, trackOwned } = require("./app-lifecycle.cjs");
const paths = require("./friday-paths.cjs");
const { resolvePython } = require("./python.cjs");
const { parseJsonLine } = require("./json-line.cjs");

const SCRIPT = path.join(__dirname, "..", "kernel", "wake_word.py");

function scriptPath() {
  if (fs.existsSync(SCRIPT)) return SCRIPT;
  const packaged = path.join(process.resourcesPath || "", "kernel", "wake_word.py");
  return fs.existsSync(packaged) ? packaged : SCRIPT;
}

function run(exe, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      {
        timeout,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, FRIDAY_ROOT: paths.root() || process.env.FRIDAY_ROOT || "" },
      },
      (error, stdout, stderr) =>
        resolve({
          ok: !error,
          stdout: stdout || "",
          stderr: stderr || String(error?.message || ""),
        }),
    );
  });
}

const parse = parseJsonLine;

async function python() {
  const found = await resolvePython();
  return found ? [found.exe, found.prefix || []] : null;
}

let cached = null;
let worker = null;
let workerSeq = 0;
let workerGeneration = 0;
let earlyDeathAt = 0;
const EARLY_DEATH_MS = 5000;
const RESPAWN_PAUSE_MS = 60000;

function bundledWakeDir() {
  const dirs = [
    path.join(__dirname, "..", "resources", "wake"),
    path.join(process.resourcesPath || "", "resources", "wake"),
    path.join(process.resourcesPath || "", "wake"),
  ];
  return dirs.find((dir) => fs.existsSync(path.join(dir, "friday-wake.json")));
}

const PRODUCTION_KINDS = new Set(["friday-linear-v2", "friday-embed-v1"]);

/**
 * May this manifest be installed as the wake detector? Only a model trained on real recordings whose held-out
 * evaluation met its targets (scripts/train-friday-wake.py). A synthetic or unevaluated scorer is never copied.
 */
function isProductionManifest(manifest) {
  const evaluation = (manifest && manifest.evaluation) || {};
  return Boolean(
    manifest &&
    PRODUCTION_KINDS.has(manifest.kind) &&
    manifest.provenance === "real-speech" &&
    manifest.production === true &&
    evaluation.meetsTargets === true &&
    evaluation.independent === true,
  );
}

/**
 * Copy the shipped real-speech FRIDAY wake model into <FRIDAY_ROOT>/models/wake when missing. FRIDAY ships none
 * until one has been trained and evaluated, and then the transcript matcher answers.
 */
function installBundledModel() {
  const root = paths.root() || process.env.FRIDAY_ROOT;
  if (!root) return null;
  const destDir = path.join(root, "models", "wake");
  const dest = path.join(destDir, "friday-wake.json");
  if (fs.existsSync(dest)) return dest;
  const fromDir = bundledWakeDir();
  if (!fromDir) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(fromDir, "friday-wake.json"), "utf8"));
    if (!isProductionManifest(manifest)) return null;
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(path.join(fromDir, "friday-wake.json"), dest);
    const onnx = path.join(fromDir, "friday.onnx");
    if (fs.existsSync(onnx)) fs.copyFileSync(onnx, path.join(destDir, "friday.onnx"));
    if (manifest.kind === "friday-embed-v1") {
      const recorded = manifest.embedding && manifest.embedding.file;
      const embedName = path.basename(String(recorded || "wake-embed.onnx"));
      const embed = path.join(fromDir, embedName);
      if (fs.existsSync(embed)) fs.copyFileSync(embed, path.join(destDir, embedName));
    }
    return dest;
  } catch {
    return null;
  }
}

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === "win32") {
      killProcessTree(child.pid);
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    /* already gone */
  }
}

function rejectPending(session, error) {
  for (const wait of session.pending.values()) {
    try {
      wait.reject(error);
    } catch {
      /* already settled */
    }
  }
  session.pending.clear();
}

function attachWorker(child, generation) {
  const session = {
    child,
    generation,
    alive: true,
    intentional: false,
    buf: "",
    pending: new Map(),
    err: "",
  };
  child.stderr?.on("data", (chunk) => {
    session.err += String(chunk);
    if (session.err.length > 4000) session.err = session.err.slice(-2000);
  });
  child.stdout?.on("data", (chunk) => {
    session.buf += String(chunk);
    const lines = session.buf.split(/\r?\n/);
    session.buf = lines.pop() || "";
    for (const line of lines) {
      const text = line.trim();
      if (!text) continue;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        continue;
      }
      const id = msg && msg.id;
      if (id != null && session.pending.has(id)) {
        const wait = session.pending.get(id);
        session.pending.delete(id);
        wait.resolve(msg);
      }
    }
  });
  const startedAt = Date.now();
  const fail = () => {
    if (!session.alive) return;
    session.alive = false;
    // A worker that dies right after it starts is not respawned in a loop.
    if (!session.intentional && Date.now() - startedAt < EARLY_DEATH_MS) earlyDeathAt = Date.now();
    rejectPending(session, new Error("wake worker exited"));
    if (worker && worker.generation === generation) worker = null;
    if (!session.intentional) cached = null;
  };
  child.on("error", fail);
  child.on("close", fail);
  // A worker that dies mid-write reports EPIPE on its stdin, asynchronously.
  child.stdin?.on("error", fail);
  return session;
}

function workerRequest(session, payload, timeoutMs) {
  const id = ++workerSeq;
  return new Promise((resolve, reject) => {
    if (!session?.alive || !session.child?.stdin || session.child.stdin.destroyed) {
      reject(new Error("wake worker is not running"));
      return;
    }
    const timer = setTimeout(() => {
      session.pending.delete(id);
      reject(new Error("wake worker timed out"));
      // Hung: stop it so the next request starts a fresh worker instead of waiting behind this one.
      killTree(session.child);
    }, timeoutMs);
    session.pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    try {
      session.child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    } catch (error) {
      session.pending.delete(id);
      clearTimeout(timer);
      reject(error);
    }
  });
}

async function ensureWorker() {
  if (worker?.alive) return worker;
  if (earlyDeathAt && Date.now() - earlyDeathAt < RESPAWN_PAUSE_MS) {
    throw new Error("the wake worker keeps exiting right after it starts; paused for a minute");
  }
  const py = await python();
  if (!py) throw new Error("Python 3.12+ was not found — install it from Install Manager.");
  const generation = ++workerGeneration;
  const child = spawn(py[0], [...py[1], scriptPath(), "--serve"], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
      FRIDAY_ROOT: paths.root() || process.env.FRIDAY_ROOT || "",
    },
  });
  trackOwned("wake", child, py[0]);
  const session = attachWorker(child, generation);
  session.lastUsedAt = Date.now();
  worker = session;
  return session;
}

/**
 * One request to the shared wake worker, with the generation of the process that answered. A worker that was
 * restarted has lost anything held in its memory (the owner's voice profile), so a caller compares generations.
 */
async function workerCall(payload, timeoutMs = 30000) {
  const session = await ensureWorker();
  session.lastUsedAt = Date.now();
  const result = await workerRequest(session, payload, timeoutMs);
  return { result, generation: session.generation };
}

function mapStatus(parsed, key, fallbackReason) {
  if (parsed?.ok) {
    return {
      engine: parsed.ready ? parsed.engine || "openwakeword" : "transcript",
      installed: true,
      ready: Boolean(parsed.ready),
      model: parsed.model || null,
      modelDir: parsed.modelDir || null,
      models: parsed.models || [],
      embedModel: parsed.embedModel || null,
      wakeWord: key,
      loadCount: parsed.loadCount,
      reason: parsed.error || null,
    };
  }
  return {
    engine: "transcript",
    installed: false,
    ready: false,
    wakeWord: key,
    reason: parsed?.error || fallbackReason,
  };
}

/** Is the native detector usable right now, and with which model? */
async function status(wakeWord = "friday", force = false) {
  installBundledModel();
  const key = String(wakeWord || "friday").toLowerCase();
  if (cached && !force && cached.key === key && Date.now() - cached.at < 60000) return cached.value;
  const py = await python();
  let value;
  if (!py) {
    value = {
      engine: "transcript",
      installed: false,
      ready: false,
      wakeWord: key,
      reason: "Python 3.12+ was not found — install it from Install Manager.",
    };
  } else {
    try {
      const session = await ensureWorker();
      const parsed = await workerRequest(session, { op: "probe", wakeWord: key }, 30000);
      value = mapStatus(parsed, key, "wake probe failed");
    } catch (error) {
      const probe = await run(
        py[0],
        [...py[1], scriptPath(), "--probe", "--wake-word", key],
        30000,
      );
      const parsed = parse(probe.stdout);
      value = mapStatus(
        parsed,
        key,
        parsed?.error ||
          String(error?.message || probe.stderr || "openwakeword is not installed yet.").slice(
            -300,
          ),
      );
    }
  }
  cached = { at: Date.now(), key, value };
  return value;
}

/**
 * Install openWakeWord through the Install Manager row, into the interpreter FRIDAY itself runs. With no model for
 * the configured word (the word last probed unless one is given) there is nothing for the package to score, so it
 * returns early without running pip: the transcript matcher answers and that is not a fault.
 * `io` lets a test replace the interpreter, the probe and the command runner.
 */
async function install(wakeWord, io = {}) {
  const findPython = io.python || python;
  const probe = io.status || status;
  const exec = io.run || run;
  const py = await findPython();
  if (!py) return { ok: false, error: "No supported Python interpreter found." };
  const word = String(wakeWord || (cached && cached.key) || "friday").toLowerCase();
  const before = await probe(word, true);
  if (!before.model) {
    return { ok: true, ready: false, skipped: "no-model", reason: before.reason || null };
  }
  const toolchain = io.commandFor
    ? { toolById: () => ({}), commandFor: io.commandFor }
    : require("./toolchain.cjs");
  const tool = toolchain.toolById("openWakeWord");
  const command = tool
    ? await toolchain.commandFor(tool, "install", { python: { exe: py[0], prefix: py[1] } })
    : null;
  if (!command) return { ok: false, error: "The Install Manager has no wake-word install row." };
  const result = await exec(command[0], command[1], 600000);
  cached = null;
  const now = await probe(word, true);
  return now.installed
    ? { ok: true, ready: now.ready, reason: now.reason }
    : { ok: false, error: (result.stderr || "pip install openwakeword failed").slice(-600) };
}

function tmpFile(mime) {
  const ext = /ogg/.test(mime || "") ? "ogg" : /wav/.test(mime || "") ? "wav" : "webm";
  const dir = path.join(paths.root() ? paths.ensureDir("cache") : os.tmpdir(), "wake-in");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* reported by the write below */
  }
  return path.join(dir, `${crypto.randomBytes(8).toString("hex")}.${ext}`);
}

/**
 * Score one captured utterance. `detected` is only ever true when the real
 * model said so — an unavailable engine returns `ok:false` with the reason.
 */
async function detect({
  audioBase64,
  audioBytes,
  mime,
  wakeWord = "friday",
  threshold = 0.5,
} = {}) {
  const state = await status(wakeWord);
  if (!state.ready) return { ok: false, engine: "transcript", reason: state.reason };
  const bytes =
    audioBytes && (audioBytes.length || audioBytes.byteLength)
      ? Buffer.from(audioBytes)
      : audioBase64
        ? Buffer.from(String(audioBase64), "base64")
        : null;
  if (!bytes || !bytes.length)
    return { ok: false, engine: "transcript", reason: "no audio supplied" };
  const file = tmpFile(mime);
  try {
    fs.writeFileSync(file, bytes);
    let parsed;
    try {
      const session = await ensureWorker();
      parsed = await workerRequest(
        session,
        {
          op: "detect",
          audio: file,
          wakeWord: String(wakeWord || "friday"),
          threshold,
        },
        30000,
      );
    } catch {
      worker = null;
      const py = await python();
      if (!py) return { ok: false, engine: "transcript", reason: "no Python interpreter" };
      const session = await ensureWorker();
      parsed = await workerRequest(
        session,
        {
          op: "detect",
          audio: file,
          wakeWord: String(wakeWord || "friday"),
          threshold,
        },
        30000,
      );
    }
    if (!parsed?.ok)
      return {
        ok: false,
        engine: "transcript",
        reason: parsed?.error || "wake detection failed",
      };
    return {
      ok: true,
      engine: parsed.engine || "openwakeword",
      detected: Boolean(parsed.detected),
      score: parsed.score,
      threshold: parsed.threshold,
      model: parsed.model,
      loadCount: parsed.loadCount,
    };
  } catch (error) {
    return { ok: false, engine: "transcript", reason: String(error?.message || error) };
  } finally {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* already gone */
    }
  }
}

/**
 * Score a chunk of live 16 kHz mono PCM16 (base64) taken from the one shared capture. The worker keeps a streaming
 * scorer per `session`, so a phrase that spans chunks is still one trigger. Needs an openWakeWord model; the bundled
 * linear scorer scores whole clips only and says so. `reset: true` ends the session's scorer. With no `threshold`
 * the kernel runs the manifest's evaluated one (raised to 0.5 at least).
 */
async function scoreFrames({
  session: sessionId = "default",
  pcmBase64 = "",
  wakeWord = "friday",
  threshold,
  reset = false,
  minFrames = 2,
  cooldownMs = 1500,
} = {}) {
  if (!reset && !pcmBase64) return { ok: false, engine: "transcript", reason: "no audio supplied" };
  try {
    const worker = await ensureWorker();
    const parsed = await workerRequest(
      worker,
      {
        op: "frame",
        session: String(sessionId).slice(0, 64),
        pcm: reset ? "" : String(pcmBase64),
        reset: Boolean(reset),
        wakeWord: String(wakeWord || "friday"),
        // Only a caller's own level is sent: otherwise the kernel uses the model manifest's evaluated threshold (never below 0.5).
        ...(Number.isFinite(threshold) && threshold > 0 ? { threshold } : {}),
        minFrames,
        cooldownMs,
      },
      5000,
    );
    if (!parsed?.ok)
      return { ok: false, engine: "transcript", reason: parsed?.error || "wake scoring failed" };
    return {
      ok: true,
      engine: parsed.engine || "openwakeword",
      detected: Boolean(parsed.detected),
      score: parsed.score,
      frames: parsed.frames,
      threshold: parsed.threshold,
    };
  } catch (error) {
    return { ok: false, engine: "transcript", reason: String(error?.message || error) };
  }
}

function shutdown() {
  const session = worker;
  worker = null;
  cached = null;
  if (!session?.child) return;
  session.intentional = true;
  try {
    if (session.alive && session.child.stdin && !session.child.stdin.destroyed) {
      session.child.stdin.write(`${JSON.stringify({ id: ++workerSeq, op: "shutdown" })}\n`);
    }
  } catch {
    /* closing anyway */
  }
  rejectPending(session, new Error("wake worker shutting down"));
  const child = session.child;
  setTimeout(() => killTree(child), 400);
}

/**
 * The wake worker is only needed while Auto mode listens (Chat and Manual never open the microphone, and a muted
 * microphone sends it nothing). The governor's idle sweep closes it once nothing asked it anything for `minIdleMs` and
 * nothing is in flight; the next wake check starts it again. Returns whether it was closed.
 */
function releaseIdle(minIdleMs = 60_000, session = worker) {
  if (!session?.alive || session.pending.size > 0) return false;
  if (Date.now() - (session.lastUsedAt || 0) < minIdleMs) return false;
  shutdown();
  return true;
}

module.exports = {
  releaseIdle,
  workerCall,
  status,
  install,
  detect,
  scoreFrames,
  shutdown,
  installBundledModel,
  bundledWakeDir,
  isProductionManifest,
};
