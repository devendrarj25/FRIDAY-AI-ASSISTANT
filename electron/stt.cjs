/**
 * FRIDAY · desktop speech-to-text
 *
 * The renderer's Web Speech API only works in Chromium with a live connection
 * to Google's servers — inside the packaged EXE that is neither private nor
 * reliable. This module runs REAL on-device transcription through
 * kernel/stt.py (FRIDAY Ear) using the same shared Python resolver every
 * other Python feature uses.
 *
 * A persistent `--serve` worker keeps WhisperModel loaded across utterances.
 * One-shot `--probe` / `--audio` remain for cheap import checks and tests.
 * One request is still one utterance file. Lines marked `stream` are partial
 * text from that same worker and do not finish the request.
 *
 * Contract:
 *   · audio bytes are written to the FRIDAY root cache and deleted afterwards
 *   · nothing is faked — a missing dependency is reported, not silently empty
 *   · Auto Mode can require the local engine so it remains fully offline
 */
const fs = require("fs");
const os = require("os");
const { scrubPaths } = require("./path-scrub.cjs");
const path = require("path");
const crypto = require("crypto");
const { execFile, spawn } = require("child_process");
const { trackOwned } = require("./app-lifecycle.cjs");
const { createVoiceWorker, childEnv } = require("./voice-worker.cjs");
const paths = require("./friday-paths.cjs");
const { parseJsonLine } = require("./json-line.cjs");
const { resolvePython } = require("./python.cjs");
const { boundedInit, fetchCompat } = require("./net-fetch.cjs");
// The credential store is owned by models.cjs — read it, never duplicate it.
const modelsApi = require("./models.cjs");
const earSafety = require("./stt-cloud-ear.cjs");

function whisperLanguage(raw) {
  const value = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (!value || value === "auto" || value === "mixed") return "";
  if (/^(hi|en)(-|$)/.test(value)) return "";
  const iso = value.slice(0, 2);
  return /^[a-z]{2}$/.test(iso) ? iso : "";
}

const SCRIPT = path.join(__dirname, "..", "kernel", "stt.py");
const MODELS = ["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"];
const DEFAULT_MODEL = "small";
/** The most audio one transcribe request may carry: about six minutes of 16 kHz mono 16-bit WAV (11.5 MB). */
const MAX_TRANSCRIBE_BYTES = 12 * 1024 * 1024;
/** The most an end-of-turn score may carry: a score reads the last moments of a turn, never a dictation. */
const MAX_SCORE_BYTES = 4 * 1024 * 1024;

/** What a test replaces: the interpreter, a one-shot run, the weights, the spawn and the cloud calls. Empty in the app. */
const hooks = {};

/**
 * Cloud transcription fallback.
 *
 * FRIDAY Ear needs Python plus a model download, so a fresh machine has
 * no on-device transcriber and the microphone would be dead. When the owner
 * has already connected a provider that exposes the OpenAI-compatible
 * /audio/transcriptions endpoint, that provider is used instead — same stored
 * key, same endpoint override, no new credential store.
 */
const CLOUD_STT = [
  { id: "openai", model: "gpt-transcribe" },
  { id: "groq", model: "whisper-large-v3-turbo" },
  { id: "openrouter", model: "openai/gpt-transcribe" },
];
// The ids above are the conservative defaults, used until the provider's own model list has been read (a day-old
// read stands): `modelFor` then returns the newest transcription model it lists, and a "model not found" answer
// is retried once with another id (askCloudEar). No id is a constant a provider can retire.
const earClock = () => (hooks.now ? hooks.now() : Date.now());
const laneHealth = earSafety.createLaneHealth({ now: earClock });
const modelResolver = earSafety.createModelResolver({
  now: earClock,
  list: (lane) => listCloudModels(lane),
});

/**
 * The cloud-voice gate (consent, allowed provider, privacy mode, billing), wired by main from electron/voice-cloud.cjs.
 * It is asked at the status check and again right before an upload. Nothing wired, a throw, or anything but
 * `{ ok: true }` is a refusal: the cloud transcriber stays closed (fail closed).
 */
let cloudGate = null;
function setCloudGate(gate) {
  cloudGate = typeof gate === "function" ? gate : null;
}
/**
 * The owner's own Whisper folder as the ear (Models > Add your own > Use as ear): main wires how to read the stored pick,
 * the name of a folder under models/imported. Asked for every read, so the live words, the test and a turn have one ear.
 */
let ownEarPick = () => "";
function setOwnEar(read) {
  ownEarPick = typeof read === "function" ? read : () => "";
}
/** What the last read said of it: `{ name, heard, note }`, or null before one. */
let lastOwnEar = null;

/** The folder of an own ear, or "" when the name is no plain folder name or its model file is not there. */
function ownEarFolder(name) {
  const slug = typeof name === "string" ? name.trim() : "";
  if (!/^[a-z0-9_][\w.-]{0,79}$/.test(slug)) return "";
  const dir = path.join(paths.root() || "", "models", "imported", slug);
  try {
    return fs.lstatSync(dir).isDirectory() && fs.existsSync(path.join(dir, "model.bin")) ? dir : "";
  } catch {
    return "";
  }
}

/** What a request carries for it: the folder, or nothing. A pick whose folder is gone is remembered with the reason. */
function ownEarFields(req) {
  const name = req.ownEarTest || ownEarPick() || "";
  if (!name) return {};
  const dir = ownEarFolder(name);
  if (!dir) lastOwnEar = { name, heard: false, note: "its folder is not on this PC any more" };
  return dir ? { own_ear: dir, ...(req.ownEarTest ? { own_ear_test: true } : {}) } : {};
}

function noteOwnEar(req, parsed) {
  const name = req.ownEarTest || ownEarPick() || "";
  if (!name || typeof parsed?.ownEar?.heard !== "boolean") return {};
  const note = scrubPaths(String(parsed.ownEar.note || "")).slice(0, 240);
  lastOwnEar = { name, heard: parsed.ownEar.heard, note };
  return { ownEar: { ...lastOwnEar }, ...(lastOwnEar.heard ? { model: name } : {}) };
}

/** The stored pick and what became of it: `{ name, state: "none" | "ready" | "waiting" | "missing" | "failed", note }`. */
function ownEarStatus() {
  const name = ownEarPick() || "";
  if (!name) return { name: "", state: "none", note: "" };
  if (!ownEarFolder(name))
    return { name, state: "missing", note: "its folder is not on this PC any more" };
  if (lastOwnEar?.name !== name) return { name, state: "waiting", note: "" };
  return { name, state: lastOwnEar.heard ? "ready" : "failed", note: lastOwnEar.note };
}

/**
 * Load an own Whisper folder and let it hear one clip. Only its own words count: when another ear had to step in, the
 * test failed, and the reason is said.
 */
async function testOwnEar(name, audioBytes) {
  if (!ownEarFolder(name)) return { ok: false, error: "its folder is not on this PC any more" };
  const started = Date.now();
  const out = await transcribe({
    audioBytes,
    mime: "audio/wav",
    localOnly: true,
    utteranceId: "own-ear-test",
    ownEarTest: name,
  });
  const text = String(out?.text || "").trim();
  if (!out?.ok)
    return { ok: false, error: String(out?.error || out?.reason || "it gave no answer") };
  if (out.ownEar?.heard !== true)
    return { ok: false, error: out.ownEar?.note || "another ear had to hear the test" };
  if (!text) return { ok: false, error: "it opened, but it heard no words in the test line" };
  return { ok: true, text: text.slice(0, 200), ms: Date.now() - started };
}

/**
 * What main wires beside the gate: `offline()` (this PC has no route to the internet, so a cloud ear is skipped at
 * once) and `record(lane, audioMinutes)` (the main-process count of uploads that the owner's quotas are read from).
 */
let cloudSupport = {};
function setCloudSupport(support) {
  cloudSupport = support && typeof support === "object" ? support : {};
}
/**
 * The owner's voice mode (Local, Cloud, Hybrid, Auto), wired by main from electron/voice-mode.cjs. Nothing wired, or a
 * throw, reads `auto`: the route only ever orders or narrows what the cloud gate above already allows.
 */
let routeMode = null;
function setRoute(fn) {
  routeMode = typeof fn === "function" ? fn : null;
}
function currentMode() {
  try {
    const mode = routeMode?.();
    return mode === "local" || mode === "cloud" || mode === "hybrid" ? mode : "auto";
  } catch {
    return "auto";
  }
}
let lastRouteSeen = "auto";
function cloudAllowed(engine, facts) {
  try {
    return (facts ? cloudGate?.(engine.id, facts) : cloudGate?.(engine.id))?.ok === true;
  } catch {
    return false;
  }
}

/**
 * Why a cloud ear may not be used for this clip right now, or "" when it may: the cloud-voice gate (asked with the
 * clip's length, so the quota sees it), a closed lane (it failed lately and is cooling), no route to the internet.
 * The local ear answers in every one of these cases.
 */
function cloudRefusal(engine, facts) {
  let answer;
  try {
    answer = facts ? cloudGate?.(engine.id, facts) : cloudGate?.(engine.id);
  } catch {
    return "the cloud gate could not be read";
  }
  if (answer?.ok !== true) return String(answer?.reason || "the cloud gate refused it");
  const wait = laneHealth.cooling(engine.id);
  if (wait > 0) return `the ${engine.id} ear is cooling for ${wait} s after a failure`;
  try {
    if (cloudSupport.offline?.() === true) return "this PC is offline";
  } catch {
    /* an unreadable network state does not block the lane */
  }
  return "";
}
const cloudUsable = (engine) => cloudRefusal(engine) === "";

/** Which cloud lanes are closed right now: a status read while a lane was closed (or open) is stale once that changes. */
const laneStateKey = () =>
  Object.entries(laneHealth.view())
    .map(([id, row]) => `${id}:${row.state}`)
    .join(",");

/** What voice:mode-status shows next to a cloud ear that failed: its cooldown and the short reason. */
const cloudEarLanes = () => laneHealth.view();

/**
 * The speech-to-text lanes of electron/voice-cloud.cjs (Gemini with the Models key, Sarvam with its own), wired by main
 * (its own gate and key store). The OpenAI-compatible lanes above stay closed until that gate names them.
 */
let sarvamLane = null;
function setSarvamLane(api) {
  sarvamLane =
    api && typeof api.transcribe === "function" && typeof api.gate === "function" ? api : null;
}

/** The cloud ears with a connection here, in the provider table's order; the gate has not been asked yet. */
function cloudEngines() {
  const root = paths.root();
  const found = [];
  if (root) {
    let keys = {};
    try {
      keys = modelsApi.readKeys(root) || {};
    } catch {
      keys = {};
    }
    // Gemini first: it is the one ear here with a free allowance on the provider's own price page.
    if (keys.gemini && sarvamLane)
      found.push({ id: "gemini", model: "gemini-transcribe-1", lane: true });
    for (const entry of CLOUD_STT) {
      const key = keys[entry.id] || process.env[modelsApi.CLOUD?.[entry.id]?.env || ""] || null;
      if (!key) continue;
      const urls = modelsApi.resolveEndpoints(root, entry.id);
      const base = urls?.base;
      if (!base) continue;
      found.push({
        id: entry.id,
        model: modelResolver.modelFor(entry.id, entry.model),
        defaultModel: entry.model,
        base,
        list: earSafety.earModelListUrl(entry.id, urls.list || ""),
        key,
      });
    }
  }
  if (sarvamLane) found.push({ id: "sarvam", model: "saaras:v4", lane: true });
  return found;
}

/** The cloud ear to use: the first one the gate allows, else the first one found (the gate then refuses it). */
function cloudEngine() {
  if (hooks.cloudEngine) return hooks.cloudEngine();
  const all = cloudEngines();
  return (
    all.find((engine) => cloudUsable(engine)) ||
    all.find((engine) => cloudAllowed(engine)) ||
    all[0] ||
    null
  );
}

/** The speech language as Sarvam names it; anything else is left to the provider to detect. */
const sarvamLanguage = (language) => {
  const code = String(language || "").toLowerCase();
  if (code.startsWith("hi")) return "hi-IN";
  if (code.startsWith("en")) return "en-IN";
  return "unknown";
};

/** The type of a recorded clip for a provider that wants it named; the recorder writes WAV unless it says otherwise. */
const clipMime = (file) =>
  ({ ".webm": "audio/webm", ".ogg": "audio/ogg", ".mp3": "audio/mp3", ".m4a": "audio/mp4" })[
    path.extname(file).toLowerCase()
  ] || "audio/wav";

async function laneTranscribe(engine, file, language) {
  const started = Date.now();
  const bytes = await fs.promises.readFile(file);
  const out = await sarvamLane.transcribe(
    engine.id,
    engine.id === "gemini"
      ? {
          audioBase64: bytes.toString("base64"),
          mime: clipMime(file),
          audioMinutes: earSafety.clipMinutes(bytes, path.extname(file)),
        }
      : {
          audioBase64: bytes.toString("base64"),
          language: sarvamLanguage(language),
          hinglish: true,
        },
  );
  if (!out?.ok) {
    return {
      ok: false,
      reason: "engine-failed",
      error: scrubPaths(String(out?.error || "the cloud transcriber did not answer")),
      ...(Number.isFinite(out?.status) ? { status: out.status } : {}),
    };
  }
  return {
    ok: true,
    text: String(out.text || "").trim(),
    language: out.language || "",
    model: out.model || engine.model,
    elapsedMs: Date.now() - started,
    engine: `cloud:${engine.id}`,
  };
}

async function cloudTranscribe(engine, file, language) {
  if (hooks.cloudTranscribe) return hooks.cloudTranscribe(engine, file, language);
  if (engine.lane === true && sarvamLane) return laneTranscribe(engine, file, language);
  const form = new FormData();
  const bytes = await fs.promises.readFile(file);
  form.append("file", new Blob([bytes]), path.basename(file));
  form.append("model", engine.model);
  const locked = whisperLanguage(language);
  if (locked) form.append("language", locked);
  const started = Date.now();
  // A spoken turn is seconds of audio: the call is bounded well below the provider client's own wait.
  const bounded = boundedInit(
    { method: "POST", headers: { Authorization: `Bearer ${engine.key}` }, body: form },
    earSafety.EAR_DEADLINE_MS,
  );
  let res;
  let body;
  try {
    res = await fetchCompat(`${engine.base}/audio/transcriptions`, bounded.init);
    body = await res.text();
  } finally {
    bounded.clear();
  }
  if (!res.ok) {
    return {
      ok: false,
      reason: "engine-failed",
      status: res.status,
      error: `HTTP ${res.status} — ${body.slice(-300)}`,
    };
  }
  let text = "";
  try {
    text = String(JSON.parse(body)?.text || "");
  } catch {
    text = body.trim();
  }
  return {
    ok: true,
    text,
    language: language || "",
    model: engine.model,
    elapsedMs: Date.now() - started,
    engine: `cloud:${engine.id}`,
  };
}

/** The provider's own model list (`GET /models`), bounded; null when it cannot be read. Only asked behind the gate. */
async function listCloudModels(engine) {
  if (hooks.cloudModels) return hooks.cloudModels(engine);
  if (!engine.list || !engine.key) return null;
  const bounded = boundedInit(
    { method: "GET", headers: { Authorization: `Bearer ${engine.key}` } },
    earSafety.MODEL_LIST_MS,
  );
  try {
    const res = await fetchCompat(engine.list, bounded.init);
    if (!res.ok) return null;
    return earSafety.listRows(JSON.parse(await res.text()));
  } catch {
    return null;
  } finally {
    bounded.clear();
  }
}

/** The minutes of audio in a clip file for the quota; 0 when the file cannot be read (the upload then fails on its own). */
async function clipMinutesOf(file) {
  try {
    return earSafety.clipMinutes(await fs.promises.readFile(file), path.extname(file));
  } catch {
    return 0;
  }
}

/**
 * One upload to a cloud ear with every guard that must hold at the moment of the call: the gate again (consent, mode,
 * privacy, billing, the owner's quota for this clip's length), a closed lane, no internet. A passed gate counts the
 * upload, the call has a hard deadline, and the answer opens or closes the lane: a hard failure closes it (60 s,
 * doubling to 10 min) so the next utterance is heard locally at once. "Model not found" is retried once with the
 * newest id the provider lists (else the default); no other retry is made in one utterance.
 * @returns {Promise<{ ok: true, text: string } | { ok: false, skipped?: string, why?: string, error?: string }>}
 */
async function askCloudEar(engine, file, language, audioMinutes) {
  const skipped = cloudRefusal(engine, { audioMinutes });
  if (skipped) return { ok: false, skipped };
  try {
    cloudSupport.record?.(engine.id, audioMinutes);
  } catch {
    /* a counter that cannot be written never blocks the ear */
  }
  const attempt = async () => {
    let out = await cloudTranscribe(engine, file, language);
    if (out?.ok !== true && earSafety.classifyFailure(out).modelMissing && !engine.lane) {
      const next = await modelResolver.refresh(engine, [engine.model]);
      const retry = next || (engine.model !== engine.defaultModel ? engine.defaultModel : "");
      if (retry) {
        if (!next) modelResolver.forget(engine.id);
        out = await cloudTranscribe({ ...engine, model: retry }, file, language);
      }
    }
    return out;
  };
  let out;
  try {
    out = await earSafety.withDeadline(
      attempt(),
      hooks.earDeadlineMs ?? earSafety.EAR_DEADLINE_MS,
      () => ({ ok: false, reason: "engine-failed", error: "the provider did not answer in time" }),
    );
  } catch (error) {
    out = {
      ok: false,
      reason: "engine-failed",
      error: scrubPaths(String(error?.message || error)),
    };
  }
  cachedStatus = null;
  if (out?.ok === true) {
    laneHealth.success(engine.id);
    if (!engine.lane && engine.list && modelResolver.stale(engine.id))
      void modelResolver.refresh(engine).catch(() => {});
    return out;
  }
  const verdict = earSafety.classifyFailure(out);
  if (verdict.hard) laneHealth.failure(engine.id, verdict.why);
  return { ok: false, why: verdict.why, error: scrubPaths(String(out?.error || verdict.why)) };
}

let cachedStatus = null;
let installing = null;

/**
 * One transcription runs at a time (the worker holds a single model). A second one used to be refused at once
 * with "busy", and the utterance it carried was lost: a short follow-up spoken while the last turn was still being
 * transcribed, or a wake probe that overlapped a turn. Now it waits its turn, in order. Only a real backlog (more
 * than `maxWaiting` waiting, or a wait longer than `waitMs`) is refused, and the caller still gets the same
 * "busy" answer it always handled.
 */
function createTurnGate({
  maxWaiting = 2,
  waitMs = 25_000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let running = false;
  const queue = [];
  function leave() {
    const next = queue.shift();
    if (next) {
      clearTimer(next.timer);
      next.resolve(once(leave));
    } else {
      running = false;
    }
  }
  function once(fn) {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      fn();
    };
  }
  return {
    /** Resolves to a release function, or null when the backlog is full or the wait ran out. */
    enter() {
      if (!running) {
        running = true;
        return Promise.resolve(once(leave));
      }
      if (queue.length >= maxWaiting) return Promise.resolve(null);
      return new Promise((resolve) => {
        const entry = { resolve, timer: null };
        entry.timer = setTimer(() => {
          const at = queue.indexOf(entry);
          if (at >= 0) queue.splice(at, 1);
          resolve(null);
        }, waitMs);
        if (entry.timer && typeof entry.timer.unref === "function") entry.timer.unref();
        queue.push(entry);
      });
    },
    /**
     * For a provisional (speculative) decode: the gate only when it is free right now, never a place in the line.
     * A speculative read that waited would take the place of a final one, or run after it for nothing.
     */
    tryEnter() {
      if (running) return null;
      running = true;
      return once(leave);
    },
    waiting: () => queue.length,
    busy: () => running,
  };
}
const turnGate = createTurnGate();
/**
 * The owner's own view of the resident speech worker: what it holds (model, weights folder, load count, lease) and
 * when it was last asked. The process itself belongs to electron/voice-worker.cjs; `alive` reads that module's cached
 * status, so a stale handle is simply not alive and is never set back to null.
 */
let worker = null;
let workerSeq = 0;
/** What the next start loads: written by loadWorker, read once by the module's init. */
let startPlan = null;
let voiceWorker = null;
const initialLayers = () => ({
  // Unknown until a probe or a worker answers: "missing" here used to show the Windows rung as the engine (and the
  // speech engine as not installed) for the whole first load.
  dependency: "unknown",
  worker: "stopped",
  inference: "unverified",
  loadCount: 0,
  model: DEFAULT_MODEL,
  reason: null,
  moonshineReady: false,
  windowsSpeech: false,
  cudaRuntimeReady: false,
});
let lastLocalLayers = initialLayers();

/** The first status ping of a run (a cold Python, its imports, an antivirus scan) gets 90 s; every later one 30 s. */
const INIT_FIRST_MS = 90_000;
const INIT_MS = 30_000;
/** One shared warm-up with a soft deadline (electron/stt-warm.cjs): a status asked to warm never waits minutes. */
const warmTracker = require("./stt-warm.cjs").createWarmTracker();
/** True once a start of this run answered its ping; useForTests clears it. */
let everReady = false;
/**
 * The model load. The first one of a run reads a ~1.6 GB file (an antivirus scan, the CUDA libraries, cuDNN) and may
 * take minutes on a small PC: 300 s, and a miss at LOAD_SOFT_MS is "still loading" (the warm view says so), never a
 * kill. Later loads of a run get 180 s. The hard cap stays, so a hung load still ends.
 */
const ADOPTION_STAGE = "moving downloaded models into place";
/** How often the wait for staged models re-checks whether the wanted weights already sit in their final folder (ms). */
const ADOPTION_POLL_MS = 1000;
const LOAD_FIRST_MS = 300_000;
const LOAD_MS = 180_000;
const LOAD_SOFT_MS = 30_000;
/** True once a load of this run succeeded; useForTests clears it. */
let everLoaded = false;

/**
 * The speech profile's idle unload (electron/voice-weights.cjs `budgetFor`, read only): how long the worker keeps its
 * models with nothing to do. `speechIdleMs` is what main last told us (setSpeechProfile); until then the profile this
 * PC's memory and processor give, with no GPU reading (a GPU PC refines it when main asks for the budget).
 */
let speechIdleMs = 0;
/** A changed idle time rides the next request to the worker, so a busy worker is never pinged for it. */
let idleDirty = false;

function profileIdleMs() {
  if (speechIdleMs > 0) return speechIdleMs;
  try {
    const gb = (bytes) => bytes / 1024 ** 3;
    const budget = require("./voice-weights.cjs").budgetFor(
      gb(os.totalmem()),
      gb(os.freemem()),
      0,
      {},
      { cpuThreads: os.cpus().length || 4 },
    );
    return Number(budget?.idleUnloadMs) || 0;
  } catch {
    return 0;
  }
}

/**
 * The last budget's device, size and the card's TOTAL video memory; null until a plan is known. One owner of the speech
 * size and device: main reads the budget (electron/voice-weights.cjs budgetFor), `setSpeechProfile` hands it here, and
 * this file keeps the last one in `<root>/runtime/voice-budget.json` (PLAN_FILE), so the next start of the app spawns the
 * worker on the planned device and size at once instead of guessing before the live budget answers.
 */
let speechPlan = null;

/** The one persisted plan of this PC (no second plan file): written by rememberSpeechPlan, read once per run. */
const PLAN_FILE = "voice-budget.json";
/**
 * How long a CUDA library that did not load keeps speech on the CPU (the same week a failed setup proof counts). Only the
 * `cuda-libs` kind gets the week; a native fault of the card or a second unexplained crash on it gets a day
 * (CUDA_BLOCK_SHORT_MS). FRIDAY's own deadline, stall or stop never blocks the card.
 */
const CUDA_BLOCK_MS = 7 * 24 * 3600 * 1000;
const CUDA_BLOCK_SHORT_MS = 24 * 3600 * 1000;
const CUDA_BLOCK_KINDS = ["cuda-libs", "native-fault", "repeat-unknown"];
/** The block cause the old code wrote for any unexplained exit (a deadline kill read as a CUDA death): never trusted. */
const LEGACY_DEFAULT_CAUSE = "the speech model did not run on the card";
/** Windows native fault codes (access violation, DLL not found, stack buffer overrun, illegal instruction). */
const NATIVE_FAULT_CODES = new Set([0xc0000005, 0xc0000135, 0xc0000409, 0xc000001d]);
const NATIVE_FAULT_SIGNALS = new Set(["SIGSEGV", "SIGABRT", "SIGBUS", "SIGILL"]);
let persistedRead = false;
/**
 * A CUDA load that ended the worker: `{ at, cause, kind, appVersion }` or null. Speech then runs on the CPU. `memoryOnly`
 * marks a block for this run alone (a native fault while the CUDA libraries still check ready): it is never persisted.
 */
let cudaBlock = null;
/** Unexplained crashes on the card, in a row (two consecutive generations block the card for a day). */
let unknownCardCrashes = 0;

/** The running app's version (a block written by another version is dropped at start: the libraries may differ). */
function appVersion() {
  if (hooks.appVersion !== undefined) return String(hooks.appVersion || "");
  try {
    return String(require("./friday-version.cjs").displayVersion() || "");
  } catch {
    return "";
  }
}

/** True for a Windows native fault exit code or a POSIX crash signal (the process died in native code). */
function nativeFault(info) {
  const code = Number(info?.code);
  if (Number.isFinite(code) && NATIVE_FAULT_CODES.has(code >>> 0)) return true;
  return NATIVE_FAULT_SIGNALS.has(String(info?.signal || ""));
}

function planFile() {
  if (hooks.planFile !== undefined) return hooks.planFile;
  try {
    return paths.hasRoot() ? path.join(paths.dir("runtime"), PLAN_FILE) : "";
  } catch {
    return "";
  }
}

/**
 * The machine the plan was made for: the ONE identity of this PC (electron/pc-identity.cjs, the same hash the setup
 * stamps use), so a new processor or new memory plans again. A plan made on another PC is never read.
 */
function machineKey() {
  const identity = require("./pc-identity.cjs");
  return identity.identityOf(
    identity.fromOs({ cpus: os.cpus(), totalmem: os.totalmem(), arch: process.arch }),
  ).hash;
}

function cudaBlockSpanMs(block) {
  return block?.kind === "cuda-libs" ? CUDA_BLOCK_MS : CUDA_BLOCK_SHORT_MS;
}

function cudaBlocked() {
  loadPersistedPlan();
  if (!cudaBlock) return "";
  const age = Date.now() - Date.parse(cudaBlock.at);
  if (!(age >= -3600 * 1000 && age <= cudaBlockSpanMs(cudaBlock))) {
    cudaBlock = null;
    return "";
  }
  return cudaBlock.cause || "the GPU speech load ended the worker";
}

/** The block as the status shows it: `{ at, cause, kind }`, or null when the card is not blocked. */
function cudaBlockInfo() {
  if (!cudaBlocked() || !cudaBlock) return null;
  return {
    at: cudaBlock.at,
    cause: cudaBlock.cause,
    kind: cudaBlock.kind,
    ...(cudaBlock.memoryOnly ? { thisRunOnly: true } : {}),
  };
}

/** A persisted block worth keeping: a known kind, a real cause, written by this version of the app. */
function persistedBlockOf(raw) {
  if (!raw || typeof raw.at !== "string") return null;
  const cause = String(raw.cause || "").slice(0, 200);
  const kind = String(raw.kind || "");
  // Migration: the old default cause (any unexplained exit, a deadline kill included) and a block with no kind were
  // never proof that the card failed; a block from another app version is asked again (the libraries may differ).
  if (!CUDA_BLOCK_KINDS.includes(kind)) return null;
  if (!cause || cause === LEGACY_DEFAULT_CAUSE) return null;
  const version = appVersion();
  if (version && String(raw.appVersion || "") !== version) return null;
  return { at: raw.at, cause, kind, appVersion: String(raw.appVersion || "") };
}

/** Reads the persisted plan once per run (a file for another machine, or an unreadable one, is ignored). */
function loadPersistedPlan() {
  if (persistedRead) return;
  persistedRead = true;
  const file = planFile();
  if (!file) return;
  try {
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!rec || rec.key !== machineKey()) return;
    if (rec.cudaBlock) {
      cudaBlock = persistedBlockOf(rec.cudaBlock);
      // A dropped block leaves the file: the next write carries none.
      if (!cudaBlock) migratedBlock = true;
    }
    if (!speechPlan && (rec.sttDevice === "cuda" || rec.sttDevice === "cpu")) {
      speechPlan = planFrom(rec, rec);
    }
  } catch {
    /* no record yet: the live budget decides */
  }
  if (migratedBlock) {
    migratedBlock = false;
    persistPlan();
  }
}
let migratedBlock = false;

function persistPlan() {
  const file = planFile();
  if (!file || !speechPlan) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const rec = {
      key: machineKey(),
      at: new Date().toISOString(),
      sttDevice: speechPlan.planned === "cuda" ? "cuda" : "cpu",
      ...(speechPlan.size ? { sttSize: speechPlan.size } : {}),
      ...(speechPlan.cardVramGb !== undefined ? { cardVramGb: speechPlan.cardVramGb } : {}),
      ...(speechPlan.computeCap !== undefined ? { computeCap: speechPlan.computeCap } : {}),
      ...(speechPlan.ownPick ? { ownPickOnCard: true } : {}),
      ...(cudaBlock && !cudaBlock.memoryOnly
        ? {
            cudaBlock: {
              at: cudaBlock.at,
              cause: cudaBlock.cause,
              kind: cudaBlock.kind,
              appVersion: cudaBlock.appVersion || appVersion(),
            },
          }
        : {}),
    };
    fs.writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`);
  } catch {
    /* the record only makes the next start quicker */
  }
}

function planFrom(profile, card) {
  const device = profile?.sttDevice;
  const total = Number(card?.cardVramGb);
  return {
    planned: device,
    // A CUDA load that ended the worker keeps this run (and the next, for a week) on the CPU until a repair clears it.
    cuda: device === "cuda" && !cudaBlocked(),
    // A card that belongs to the brain: only a large size the owner picks himself opens on it.
    ...(profile?.ownPickOnCard === true && !cudaBlocked() ? { ownPick: true } : {}),
    ...(typeof profile?.sttSize === "string" && MODELS.includes(profile.sttSize)
      ? { size: profile.sttSize }
      : {}),
    ...(total >= 0 && card?.cardVramGb !== undefined && card?.cardVramGb !== null
      ? { cardVramGb: Math.round(total * 10) / 10 }
      : {}),
    ...(Number(card?.computeCap) > 0 ? { computeCap: Number(card.computeCap) } : {}),
    // The size a card plan falls back to on the processor when the card is blocked, when the profile names one (a
    // profile without it falls back to small, stepped down to the nearest installed CPU size: planSizeNow).
    ...(typeof profile?.cpuSize === "string" && CPU_SAFE_SIZES.includes(profile.cpuSize)
      ? { cpuSize: profile.cpuSize }
      : {}),
  };
}

/** Sizes that only make sense on the card: on the processor they cost seconds per clip (the owner's 10 s turns). */
const GPU_ONLY_SIZES = ["medium", "large-v3-turbo", "large-v3"];
/** Sizes the processor runs inside the live budget, best first. */
const CPU_SAFE_SIZES = ["small", "base", "tiny"];

/** One status snapshot reads the disk once: the sizes found are kept for that snapshot only (null outside one). */
let installedMemo = null;

function installedNow() {
  if (installedMemo?.value) return installedMemo.value;
  let value;
  try {
    value = require("./voice-weights.cjs").installedSizes(paths.root() || "", (file) =>
      fs.existsSync(file),
    );
  } catch {
    value = [];
  }
  if (installedMemo) installedMemo.value = value;
  return value;
}

/** True while a card plan runs on the processor (the card is blocked): the plan's GPU size is not the one to load. */
function cpuFallbackActive() {
  loadPersistedPlan();
  return Boolean(speechPlan && speechPlan.planned === "cuda" && plannedDevice() !== "cuda");
}

/**
 * The size the plan listens with on the device it really runs on: the plan's own size, except that a card plan on the
 * processor (the card blocked) uses the profile's CPU size (`cpuSize`, small by default), stepped down to the nearest
 * CPU size that is installed. "" without a plan.
 */
function planSizeNow() {
  loadPersistedPlan();
  const size = speechPlan?.size || "";
  if (!size || !cpuFallbackActive() || !GPU_ONLY_SIZES.includes(size)) return size;
  const preferred = speechPlan.cpuSize || "small";
  const have = installedNow();
  const from = Math.max(0, CPU_SAFE_SIZES.indexOf(preferred));
  return CPU_SAFE_SIZES.slice(from).find((cpu) => have.includes(cpu)) || preferred;
}

/**
 * The size that stands in for the planned one because the planned one is not on disk: `{ wanted, used, why }`, or null.
 * On the processor a stand-in that is a card size says it is slow, so the owner reads why a short clip takes seconds.
 */
function sizeSubstitute() {
  const wanted = planSizeNow();
  if (!wanted) return null;
  const have = installedNow();
  if (!have.length || have.includes(wanted)) return null;
  const used = require("./voice-weights.cjs").nearestInstalled(wanted, have);
  if (!used || used === wanted) return null;
  const slow = plannedDevice() !== "cuda" && GPU_ONLY_SIZES.includes(used);
  return {
    wanted,
    used,
    why: slow
      ? `${wanted} not installed, so ${used} runs on the CPU (slow)`
      : `${wanted} not installed`,
  };
}

/** An explicit size asked for a turn, capped to a CPU size while a card plan runs on the processor. */
function capExplicitSize(size) {
  if (!size || !cpuFallbackActive() || !GPU_ONLY_SIZES.includes(size)) return size;
  return planSizeNow() || size;
}

/** "cuda" or "cpu" once a plan is known, "auto" before (the worker then runs on the CPU: no card was asked for). */
function plannedDevice() {
  loadPersistedPlan();
  if (!speechPlan) return "auto";
  return speechPlan.cuda && !cudaBlocked() ? "cuda" : "cpu";
}

/** The device the running worker was started with (plannedDevice at its spawn); null while none was spawned. */
let spawnedDevice = null;
/** The speech threads the running worker was started with (it reads them once, at its start). */
let spawnedCores = "";

/** Two plans are the same when they say the same device, size, card and CPU size. */
function samePlan(a, b) {
  if (!a || !b) return false;
  return ["planned", "cuda", "ownPick", "size", "cardVramGb", "computeCap", "cpuSize"].every(
    (key) => a[key] === b[key],
  );
}

function rememberSpeechPlan(profile, card) {
  const device = profile?.sttDevice;
  if (device !== "cuda" && device !== "cpu") return;
  loadPersistedPlan();
  const next = planFrom(profile, card);
  planLive = true;
  // Every `voice:budget` read hands the plan again: the same plan changes nothing (no write, no restart of the worker).
  if (samePlan(speechPlan, next)) return;
  speechPlan = next;
  persistPlan();
  restartForPlan();
}

/**
 * A plan that arrives after the worker started and says another device restarts the idle worker once, on purpose, so
 * it loads on the planned device. A worker spawned before any plan ("auto") had no card asked for (kernel/stt.py
 * cuda_runtime_ready needs FRIDAY_GPU) and no planned size: any plan restarts it once, a CUDA plan included (it used to
 * be kept on the guess that it had picked the card itself, which it never could). The restart is the module's
 * own intentional stop, so the crash-loop breaker never counts it, and the new spawn starts with the plan, so it cannot
 * repeat. A different planned SIZE needs no restart: the next request loads it (loadWorker compares the size).
 */
function restartForPlan() {
  const session = worker;
  if (!session?.alive || spawnedDevice === null) return;
  const now = plannedDevice();
  if (spawnedDevice === now || now === "auto") return;
  if (session.pending.size > 0 || streamEar.active()) return;
  spawnedDevice = now;
  // A live Auto session is listening: the worker comes straight back on the planned device (it used to stay stopped
  // until a request that a waiting renderer never sent, the "not running yet" deadlock). Outside Auto, or while
  // stopped, paused or muted, the next turn starts it, as before.
  const comeBack = rewarmAllowedNow();
  restartNote = `Speech worker restarting on the ${now === "cuda" ? "GPU" : "CPU"} (plan changed)`;
  void getVoiceWorker()
    .stop()
    .catch(() => undefined)
    .then(() => {
      if (comeBack && rewarmAllowedNow()) rewarmNow();
      else restartNote = "";
    });
}

/**
 * The share of the cores the speech stack gets has changed (the chat model moved between the card and the processor).
 * An idle worker outside a voice session stops, and the next one starts with the new figure; one that listens or works
 * is never touched: `setVoiceHold(false)` asks again.
 */
function noteVoiceCores() {
  const session = worker;
  if (!session?.alive || voiceHold || spawnedCores === (process.env.FRIDAY_VOICE_CORES || ""))
    return false;
  if (session.pending.size > 0 || streamEar.active() || turnGate.busy()) return false;
  void getVoiceWorker()
    .stop()
    .catch(() => undefined);
  return true;
}

/**
 * The re-warm after a plan restart: at most REWARM_MAX in a minute (a breaker, so a plan that flips cannot loop), never
 * while the live hold is off, the microphone is muted, or the app gate (Stop everything, tray pause) says no. Loading is
 * not listening: this opens no microphone.
 */
const REWARM_MAX = 2;
const REWARM_WINDOW_MS = 60_000;
let rewarmTimes = [];
let restartNote = "";
let rewarmGate = () => true;

/** main hands the app gate here (false while Stop everything or the tray pause holds): no re-warm runs then. */
function setRewarmGate(fn) {
  rewarmGate = typeof fn === "function" ? fn : () => true;
}

function rewarmAllowedNow() {
  // The hold is Auto with the microphone on (main: residency.voiceEnginesWanted): muted or paused drops it.
  if (!voiceHold) return false;
  try {
    if (rewarmGate() === false) return false;
  } catch {
    return false;
  }
  const since = Date.now() - REWARM_WINDOW_MS;
  rewarmTimes = rewarmTimes.filter((at) => at > since);
  return rewarmTimes.length < REWARM_MAX;
}

function rewarmNow() {
  rewarmTimes.push(Date.now());
  void status(false, { localOnly: true, warm: true })
    .catch(() => undefined)
    .finally(() => {
      restartNote = "";
    });
}

/**
 * A worker that died from native code while it opened the model on the card (a missing cuDNN 9 sub-library ends the
 * process where Python cannot catch it): speech moves to the CPU for this run and the next week, the record says why,
 * and the next start loads on the CPU. A repair of the speech engine clears it (clearCudaBlock).
 */
function noteCudaDeath(cause, kind = "cuda-libs", { memoryOnly = false } = {}) {
  cudaBlock = {
    at: new Date().toISOString(),
    cause: String(cause || "").slice(0, 200),
    kind: CUDA_BLOCK_KINDS.includes(kind) ? kind : "cuda-libs",
    appVersion: appVersion(),
    ...(memoryOnly ? { memoryOnly: true } : {}),
  };
  if (speechPlan) speechPlan.cuda = false;
  if (!memoryOnly) persistPlan();
}

/**
 * Whether an exit of a worker started on the card proves the card failed, and how (`cuda-libs`, `native-fault`,
 * `repeat-unknown`), or "" when it does not. FRIDAY's own kills (deadline, stall, stop) never do; nor does anything
 * after the model loaded and warmed on the card; nor an unexplained exit with code 0 or 1. An unexplained crash counts
 * only the second time in a row.
 */
function cardFailureKind(info, session) {
  if (spawnedDevice !== "cuda" || info?.intentional) return "";
  if (info?.killKind) {
    unknownCardCrashes = 0;
    return "";
  }
  if (session?.loaded) return "";
  if (info?.cause === "cuda-libs") return "cuda-libs";
  if (nativeFault(info)) return "native-fault";
  const code = Number(info?.code);
  if (info?.cause && info.cause !== "unknown") return "";
  if (code === 0 || code === 1) return "";
  unknownCardCrashes += 1;
  return unknownCardCrashes >= 2 ? "repeat-unknown" : "";
}

/**
 * The card died from native code: block it for this run at once (the retry starts on the CPU), then ask the CUDA
 * libraries once. Ready libraries keep the block for this run only (a one-off fault); libraries that do not check
 * ready persist it for a day.
 */
function noteNativeFault(line) {
  noteCudaDeath(line || "the speech worker crashed in native code on the card", "native-fault", {
    memoryOnly: true,
  });
  const blockAt = cudaBlock?.at;
  cudaProbe = { job: null, at: 0, value: null };
  // The block itself would answer "no" through cudaRuntimeVerdict: the libraries are asked directly, bounded.
  let timer = null;
  void Promise.race([
    Promise.resolve().then(() => (hooks.cudaStatusFn || cudaStatus)()),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), 30_000);
      timer.unref?.();
    }),
  ])
    .then((value) => value?.cudaRuntimeReady === true)
    .catch(() => false)
    .then((ready) => {
      if (timer) clearTimeout(timer);
      if (ready || !cudaBlock || cudaBlock.at !== blockAt) return;
      delete cudaBlock.memoryOnly;
      persistPlan();
    });
}

/**
 * Setup's or the Doctor's GPU proof (`{ ok, at }`): a passed proof newer than the block clears it, so a proof run
 * after the block put the card back. main calls this once at start, after the plan source is set.
 */
function noteGpuProof(proof = {}) {
  loadPersistedPlan();
  if (!cudaBlock || proof?.ok !== true) return false;
  const provedAt = Date.parse(String(proof.at || ""));
  if (!Number.isFinite(provedAt) || !(provedAt > Date.parse(cudaBlock.at))) return false;
  clearCudaBlock();
  return true;
}

/**
 * The machine code of the last crash of the speech worker (electron/voice-worker.cjs exitCause: cuda-libs,
 * missing-module, memory, python, unknown), or "" while the worker did not crash. A repair reads this code, never the
 * reason sentence.
 */
function lastExitCause() {
  return lastLocalLayers.worker === "crashed" ? String(lastLocalLayers.exitCause || "") : "";
}

function clearCudaBlock() {
  loadPersistedPlan();
  cudaProbe = { job: null, at: 0, value: null };
  unknownCardCrashes = 0;
  if (!cudaBlock) return;
  cudaBlock = null;
  if (speechPlan) speechPlan.cuda = speechPlan.planned === "cuda";
  persistPlan();
}

/** How long the first spawn waits for the live plan when no persisted plan exists (the persisted one makes it instant). */
const PLAN_WAIT_MS = 3_000;
let planSource = null;

/** main hands over the function that reads this PC's speech budget; the first worker start waits for it, bounded. */
function setPlanSource(read) {
  planSource = typeof read === "function" ? read : null;
}

let planRefresh = null;
/** True once main handed a live plan (setSpeechProfile) this run; a persisted plan alone still asks for one. */
let planLive = false;
/** True once a start waited its PLAN_WAIT_MS this run: later starts never wait again for a plan that did not come. */
let planWaited = false;
async function awaitSpeechPlan() {
  loadPersistedPlan();
  if (planLive || !planSource) return;
  // One live read per run: with a persisted plan it runs in the background (a difference restarts the idle worker once).
  if (!planRefresh) {
    planRefresh = Promise.resolve()
      .then(planSource)
      .catch(() => undefined);
  }
  if (speechPlan || planWaited) return;
  planWaited = true;
  let timer = null;
  try {
    await Promise.race([
      planRefresh,
      new Promise((resolve) => {
        timer = setTimeout(resolve, PLAN_WAIT_MS);
        timer.unref?.();
      }),
    ]);
  } catch {
    /* no plan: the worker runs on the CPU, and a plan that arrives later restarts it once if it differs */
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The speech worker's GPU env from the plan (kernel/stt.py gpu_compute_type, hindi_ear, resolve_model_name): nothing
 * without a plan, FRIDAY_STT_CUDA=0 when the plan keeps speech on the CPU, and FRIDAY_GPU=1 with the card's total video
 * memory (and its compute capability, FRIDAY_STT_GPU_CC) only when the plan runs speech on CUDA; FRIDAY_STT_CUDA=own when
 * the card belongs to the brain and only a large size the owner picked himself may open on it. FRIDAY_STT_PLAN_SIZE
 * is the planned size, so the kernel's own Auto pick is the plan's and never a second answer.
 */
function speechGpuEnv() {
  loadPersistedPlan();
  if (!speechPlan) return {};
  // On the processor a card plan sends its CPU size: the kernel never opens a card-only size on the CPU by plan.
  const planSize = planSizeNow();
  const size = planSize ? { FRIDAY_STT_PLAN_SIZE: planSize } : {};
  const onCard = plannedDevice() === "cuda";
  const ownPick = !onCard && speechPlan.ownPick === true && !cudaBlocked();
  if (!onCard && !ownPick) return { FRIDAY_STT_CUDA: "0", ...size };
  return {
    // "own" (kernel/stt.py cuda_for_own_pick): the processor, except for a large size the owner picked himself
    ...(onCard ? { FRIDAY_GPU: "1" } : { FRIDAY_STT_CUDA: "own" }),
    // CUDA numbers the cards in nvidia-smi's (PCI bus) order, so kernel/stt.py opens the card it measured: on a PC with two
    // NVIDIA cards, the one with the most video memory, the card this plan sized the ear for (speech_gpu_index).
    CUDA_DEVICE_ORDER: "PCI_BUS_ID",
    ...size,
    ...(speechPlan.cardVramGb !== undefined
      ? { FRIDAY_STT_VRAM_GB: String(speechPlan.cardVramGb) }
      : {}),
    // kernel/stt.py gpu_compute_capability: a card below 6.1 is not used, 6.1 to 6.9 run int8_float32
    ...(speechPlan.computeCap !== undefined
      ? { FRIDAY_STT_GPU_CC: String(speechPlan.computeCap) }
      : {}),
  };
}

/**
 * The model the running worker holds, or null when none is loaded and answering. Read only: it never starts a worker
 * and never loads a model, so a check that asks it adds no load of its own.
 */
function residentEar() {
  if (!worker?.alive || !worker.loaded || lastLocalLayers.inference !== "verified") return null;
  return { model: worker.modelName || lastLocalLayers.model || "" };
}

/**
 * True while a live voice session holds the ear (Auto with the microphone on: electron/model-residency.cjs
 * voiceEnginesWanted). The worker then never unloads its models for idle time (`idleUnloadSec` 0, kernel/stt.py
 * configure_idle), so a wake after a quiet spell never pays the model load again; memory pressure still frees them.
 */
let voiceHold = false;
/** A hold was sent to this worker run: its end must send an idle time back, or the worker keeps 0 for good. */
let holdSent = false;
/** The worker's own idle time when it was told none (kernel/stt.py `_idle_limit_s`). */
const WORKER_IDLE_DEFAULT_S = 600;

/** `{ idleUnloadSec }` for a request to the worker (kernel/stt.py configure_idle), or nothing when no profile is known. */
function idleUnloadField() {
  if (voiceHold) {
    holdSent = true;
    return { idleUnloadSec: 0 };
  }
  const ms = profileIdleMs();
  if (ms > 0) return { idleUnloadSec: Math.round(ms / 1000) };
  // No profile: after a hold the worker's own default comes back (an empty field would leave the hold's 0 in place).
  return holdSent ? { idleUnloadSec: WORKER_IDLE_DEFAULT_S } : {};
}

/**
 * The live voice session starts or ends holding the ear (main calls this with every voice state). A change rides the
 * next request; a live idle worker is told at once with a light status. Returns the idle time the worker gets.
 */
async function setVoiceHold(on) {
  const next = Boolean(on);
  if (next === voiceHold) return idleUnloadField();
  voiceHold = next;
  idleDirty = true;
  if (!next && noteVoiceCores()) return idleUnloadField();
  const session = worker;
  if (session?.alive && session.pending.size === 0 && !streamEar.active()) {
    try {
      await workerRequest(session, { op: "status" }, INIT_MS);
    } catch {
      /* the next request carries it */
    }
  }
  return idleUnloadField();
}

/**
 * After the owner's model is loaded and warm, the worker opens the Hindi ear too when the listening language reaches it
 * (kernel/stt.py warm_ears: Hindi or auto), so the first Hindi or auto turn pays no ear load. Not awaited: the ready
 * state never waits for it, and a failure only means the first such turn opens the ear, as before.
 */
function warmEarsSoon(session) {
  if (!session?.alive) return;
  const own = ownEarFields({});
  workerRequest(
    session,
    { op: "warm-ears", speech_pref: listeningPref, ...own },
    own.own_ear ? loadLimits().hardMs : INIT_MS,
  )
    .then((reply) => noteOwnEar({}, reply))
    .catch(() => {
      /* the first turn opens it */
    });
}

/**
 * The voice budget's profile (main calls this after it reads one): its `idleUnloadMs` is the worker's idle time from now
 * on. A live idle worker is told at once with a light status; a busy one gets it on its next request.
 */
async function setSpeechProfile(profile, card = {}) {
  rememberSpeechPlan(profile, card);
  const ms = Number(profile?.idleUnloadMs);
  if (!Number.isFinite(ms) || ms <= 0) return { ok: false };
  if (ms === speechIdleMs && !idleDirty) return { ok: true, idleUnloadSec: Math.round(ms / 1000) };
  speechIdleMs = ms;
  idleDirty = true;
  const session = worker;
  if (session?.alive && session.pending.size === 0 && !streamEar.active()) {
    try {
      await workerRequest(session, { op: "status" }, INIT_MS);
    } catch {
      /* the next request carries it */
    }
  }
  return { ok: true, idleUnloadSec: Math.round(ms / 1000) };
}

/**
 * The crash-loop breaker. The module opens it after three crashes in a minute and cools 30 s (one probe start, closed
 * by a good start). A second open with no good turn between holds the next start for 5 minutes. There is no offline
 * recogniser outside this worker except the Windows-speech rung, which a one-shot PowerShell can serve without the
 * child (`windowsSpeechOneShot`, a wav and a rung seen ready before): while the breaker is open a short turn is
 * heard through it. When that rung is not there the bridge says listening is paused and Retry works after the cool-down.
 */
const BREAKER_COOL_MS = 30_000;
const CRASH_LOOP_HOLD_MS = 300_000;
const crashLoop = { seenUntil: 0, opens: 0, holdUntil: 0 };
const CRASH_LOOP_LINES = {
  en: "Listening paused. Press Retry in a moment.",
  hi: "सुनना रुका हुआ है। थोड़ी देर में Retry दबाइए।",
  hinglish: "Sunna ruka hua hai. Thodi der mein Retry dabao.",
};

/** Counts each new open of the module's breaker once; the second one in a row sets the 5 minute hold. */
function noteBreaker() {
  const until = Number(getVoiceWorker().status().breakerUntil) || 0;
  if (until <= 0 || until === crashLoop.seenUntil) return;
  crashLoop.seenUntil = until;
  crashLoop.opens += 1;
  if (crashLoop.opens >= 2) {
    crashLoop.holdUntil = Math.max(
      crashLoop.holdUntil,
      until - BREAKER_COOL_MS + CRASH_LOOP_HOLD_MS,
    );
  }
}

/** Milliseconds until a start is allowed again; 0 when it is. */
function crashLoopWaitMs() {
  noteBreaker();
  const until = Math.max(Number(getVoiceWorker().status().breakerUntil) || 0, crashLoop.holdUntil);
  return Math.max(0, until - Date.now());
}

/** A turn went well: the loop is over and the next open is a first one again. */
function crashLoopClear() {
  crashLoop.seenUntil = 0;
  crashLoop.opens = 0;
  crashLoop.holdUntil = 0;
}

/** What the owner reads wherever the one-shot rung is shown: System.Speech dictation may use Microsoft's online service. */
const WINDOWS_SPEECH_ONLINE_LABEL = "Windows speech (may use the online service)";

/**
 * Why online-backed speech may not run now, or "" when it may (the privacy firewall of the main process): Local mode,
 * or the saved Keep speech on this PC switch. Settings that exist and cannot be read refuse; no settings file is a
 * fresh install (switch off). A test may set `hooks.privacyMode`.
 */
function onlineSpeechForbidden() {
  if (currentMode() === "local") return "voice mode is Local";
  if (typeof hooks.privacyMode === "boolean")
    return hooks.privacyMode ? "Keep speech on this PC is on" : "";
  let file;
  try {
    file = paths.preferencesFile();
  } catch {
    return "";
  }
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    return error?.code === "ENOENT" ? "" : "voice settings could not be read";
  }
  try {
    return JSON.parse(text)?.voice?.privacyMode === true ? "Keep speech on this PC is on" : "";
  } catch {
    return "voice settings could not be read";
  }
}

/**
 * The one-shot Windows-speech rung (System.Speech dictation, installed language pack, no download). Null when it
 * cannot hear, and always null while Local mode or privacy mode forbids online-backed speech: the dictation grammar
 * may be served by Microsoft's online service, so it never runs in the main process then.
 */
async function windowsSpeechOneShot(file) {
  if ((hooks.platform || process.platform) !== "win32") return null;
  if (!lastLocalLayers.windowsSpeech || !/\.wav$/i.test(String(file))) return null;
  if (onlineSpeechForbidden()) return null;
  // The path travels in an environment variable: pasted into the script, U+2018 and U+2019 would act as quotes.
  const script =
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Speech; " +
    "$e = New-Object System.Speech.Recognition.SpeechRecognitionEngine; " +
    "$e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar)); " +
    "$e.SetInputToWaveFile($env:FRIDAY_STT_WAV); $r = $e.Recognize(); if ($r) { $r.Text }";
  try {
    const result = await run(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      20_000,
      { FRIDAY_STT_WAV: String(file) },
    );
    const text = String(result?.stdout || "").trim();
    return result?.ok && text ? text : null;
  } catch {
    return null;
  }
}

function crashLoopReply(waitMs) {
  return {
    ok: false,
    reason: "crash-loop",
    error: CRASH_LOOP_LINES.en,
    lines: { ...CRASH_LOOP_LINES },
    retry: true,
    retryAfterMs: Math.max(1, waitMs),
  };
}

/** What the speech worker last said it holds (models, load times, idle time, unloads, memory, fallbacks). */
let lastWorkerCache = null;

const finiteOrNull = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * The cache fields of a worker `status` answer, trimmed to plain values for the Voice Diagnostics rows. Null when the
 * answer carries none (an older worker): the rows then say so instead of showing zeros.
 */
function workerCacheOf(ping) {
  if (!ping || typeof ping !== "object" || !Array.isArray(ping.loadedModels)) return null;
  const level = String(ping.memory?.level || "");
  const byKind = {};
  for (const [kind, count] of Object.entries(ping.fallbacks?.byKind || {}).slice(0, 16)) {
    if (finiteOrNull(count) !== null) byKind[String(kind).slice(0, 40)] = count;
  }
  return {
    loadedModels: ping.loadedModels.slice(0, 8).map((row) => ({
      name: String(row?.name || "").slice(0, 80),
      engine: String(row?.engine || "").slice(0, 24),
      loadMs: finiteOrNull(row?.loadMs),
    })),
    idleSec: finiteOrNull(ping.idleSec),
    unloadCount: finiteOrNull(ping.unloadCount) ?? 0,
    memory: {
      level: level === "high" || level === "critical" ? level : "ok",
      known: ping.memory?.known === true,
      availableMb: finiteOrNull(ping.memory?.availableMb),
      totalMb: finiteOrNull(ping.memory?.totalMb),
    },
    fallbacks: { total: finiteOrNull(ping.fallbacks?.total) ?? 0, byKind },
    ...workerCacheExtras(ping),
  };
}

/**
 * The two optional parts of a newer worker's cache (kernel/stt.py cache_status): the model runs a turn skipped
 * (`skips`, beside the fallbacks and never one of them) and the split of the last load (`loadStages`), plain values
 * only. An older worker reports neither and gets neither.
 */
function workerCacheExtras(ping) {
  const out = {};
  if (ping.skips && typeof ping.skips === "object") {
    const byKind = {};
    for (const [kind, count] of Object.entries(ping.skips.byKind || {}).slice(0, 16)) {
      if (finiteOrNull(count) !== null) byKind[String(kind).slice(0, 40)] = count;
    }
    out.skips = { total: finiteOrNull(ping.skips.total) ?? 0, byKind };
  }
  const stages = ping.loadStages;
  if (stages && typeof stages === "object" && Object.keys(stages).length) {
    const row = {};
    for (const key of ["vramProbeMs", "openMs", "warmMs", "earMs"]) {
      if (finiteOrNull(stages[key]) !== null) row[key] = stages[key];
    }
    for (const key of ["model", "device", "computeType"]) {
      if (typeof stages[key] === "string") row[key] = stages[key].slice(0, 80);
    }
    if (typeof stages.converted === "boolean") row.converted = stages.converted;
    out.loadStages = row;
  }
  return out;
}

function noteWorkerCache(ping) {
  const cache = workerCacheOf(ping);
  if (cache) lastWorkerCache = cache;
  // The worker's own idle timer unloaded its models: the process is only a baseline now, so the memory the lease
  // booked goes back to the governor. The next turn books it again (ensureWorker) before the worker reloads.
  if (cache && cache.loadedModels.length === 0 && worker?.alive && worker.loaded && speechHeld) {
    speechHeld.release();
    speechHeld = null;
    worker.leasedFor = null;
  }
}

/** What the worker last said about the optional large Hinglish ear: its files are ready, and why a request for it was skipped. */
let lastHinglishEar = { ready: null, skipped: "" };

/** The three own ears as the kernel's status last listed them (kernel/stt.py own_ears_status), trimmed to plain values. */
let lastOwnEars = [];

function cleanOwnEars(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((ear) => ear && typeof ear === "object" && typeof ear.id === "string")
    .slice(0, 8)
    .map((ear) => ({
      id: ear.id.slice(0, 60),
      label: String(ear.label || ear.id).slice(0, 80),
      catalogId: String(ear.catalogId || "").slice(0, 60),
      ready: ear.ready === true,
      loaded: ear.loaded === true,
      error: ear.error ? scrubPaths(String(ear.error)).slice(0, 300) : "",
    }));
}

function copyLadder(parsed) {
  if (!parsed || typeof parsed !== "object") return;
  if (Array.isArray(parsed.ownEars)) lastOwnEars = cleanOwnEars(parsed.ownEars);
  if (typeof parsed.hinglishEarTrelisReady === "boolean")
    lastHinglishEar.ready = parsed.hinglishEarTrelisReady;
  // The kernel's own verdict (kernel/stt.py cuda_runtime_ready: cuBLAS 12 and cuDNN 9 found), never a driver reading.
  if (typeof parsed.cudaRuntimeReady === "boolean")
    lastLocalLayers.cudaRuntimeReady = parsed.cudaRuntimeReady;
  if (typeof parsed.moonshineReady === "boolean")
    lastLocalLayers.moonshineReady = parsed.moonshineReady;
  if (typeof parsed.windowsSpeech === "boolean")
    lastLocalLayers.windowsSpeech = parsed.windowsSpeech;
}

function scriptPath() {
  if (fs.existsSync(SCRIPT)) return SCRIPT;
  const packaged = path.join(process.resourcesPath || "", "kernel", "stt.py");
  return fs.existsSync(packaged) ? packaged : SCRIPT;
}

function audioDir() {
  const dir = path.join(paths.ensureDir("cache"), "stt-in");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* reported by the write that follows */
  }
  return dir;
}

/** The capture folder already made this run: a heard utterance does not create it again. */
let audioDirMade = "";

/** audioDir for the turn's path: made once per folder, without blocking the thread; made again after it vanished. */
async function audioDirReady({ again = false } = {}) {
  const dir = path.join(paths.dir("cache"), "stt-in");
  if (again || audioDirMade !== dir) {
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      audioDirMade = dir;
    } catch {
      /* reported by the write that follows */
    }
  }
  return dir;
}

/**
 * Writes one heard clip into the capture folder off the thread that owns the window. On Windows a new file is scanned
 * as it is written and closed, which held the window for tens of milliseconds on every utterance when done in place.
 */
async function writeCaptureFile(bytes, ext) {
  const name = `${crypto.randomBytes(8).toString("hex")}.${ext}`;
  let file = path.join(await audioDirReady(), name);
  try {
    await fs.promises.writeFile(file, bytes);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    file = path.join(await audioDirReady({ again: true }), name);
    await fs.promises.writeFile(file, bytes);
  }
  return file;
}

function run(exe, args, timeout = 120000, extraEnv = {}) {
  if (hooks.run) return hooks.run(exe, args, timeout, extraEnv);
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      {
        timeout,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        // Never the program folder: a child that stands in it keeps it alive after an uninstall.
        cwd: os.tmpdir(),
        env: childEnv(process.env, {
          ...paths.rootEnv(),
          ...extraEnv,
        }),
      },
      (error, stdout, stderr) =>
        resolve({
          ok: !error,
          stdout: stdout || "",
          stderr: stderr || String(error?.message || ""),
          // execFile ends a child that ran past `timeout` (killed): a slow check, not a missing engine.
          ...(error && error.killed ? { timedOut: true } : {}),
        }),
    );
  });
}

async function python() {
  if (hooks.python) return hooks.python();
  const found = await resolvePython();
  return found ? [found.exe, found.prefix || []] : null;
}

const parse = parseJsonLine;

/** The one lifecycle owner for the speech child. This file never spawns, buffers or kills a process itself. */
function getVoiceWorker() {
  if (voiceWorker) return voiceWorker;
  voiceWorker = createVoiceWorker({
    role: "stt",
    script: async () => (startPlan?.py || (await python()))?.[0],
    args: async () => {
      const py = startPlan?.py || (await python());
      return py ? [...py[1], scriptPath(), "--serve"] : [];
    },
    env: () => {
      spawnedDevice = plannedDevice();
      spawnedCores = process.env.FRIDAY_VOICE_CORES || "";
      return {
        ...paths.rootEnv(),
        FRIDAY_STT_TIER: "auto",
        // The app's resource governor planned and leased this worker's memory: the worker's own eviction is only the
        // last-resort live guard (kernel/stt.py admit).
        FRIDAY_GOVERNED: loadLeases ? "1" : "0",
        FRIDAY_RAM_GB: String(Math.round((os.totalmem() / 1024 ** 3) * 10) / 10),
        ...speechGpuEnv(),
      };
    },
    idleUnloadMs: 0,
    // The first open cools 30 s (one probe start then); the second in a row holds CRASH_LOOP_HOLD_MS (noteBreaker).
    breaker: { max: 3, windowMs: 60_000, coolMs: BREAKER_COOL_MS },
    init: initWorker,
    spawn: (command, args, options) => {
      const child = (hooks.spawn || spawn)(command, args, options);
      trackOwned("stt", child, command);
      return child;
    },
    ...(hooks.killTree ? { killTree: hooks.killTree } : {}),
    onExit: onWorkerExit,
  });
  return voiceWorker;
}

/** A handle for one generation of the child: it is alive exactly while the module says that generation is up. */
function makeSession(generation) {
  return {
    generation,
    loaded: false,
    modelName: null,
    modelPath: "",
    loadCount: 0,
    leasedFor: null,
    // Set by init when the child started but cannot serve (no speech package, model did not load).
    failure: "",
    // A worker that has not been asked anything yet is new, not idle (releaseIdle).
    lastUsedAt: Date.now(),
    // Requests this file has in flight on that child (an idle check and a score never queue behind them).
    pending: new Map(),
    get alive() {
      const view = getVoiceWorker().status();
      return view.generation === generation && (view.state === "ready" || view.state === "busy");
    },
  };
}

/**
 * The module's ready gate: the status ping and the model load. A transport failure here (exit, deadline) throws and the
 * module stops the child; a child that answers "no package" or "model did not load" is flagged on its handle and
 * stopped by startWorker, so a missing package never counts as a crash.
 */
async function initWorker(send, info) {
  const plan = startPlan || { wanted: DEFAULT_MODEL, modelPath: "", loadModel: false };
  const session = makeSession(info.generation);
  worker = session;
  lastLocalLayers.worker = "ready";
  warmTracker.setStage("engine");
  // The first ping of a run may wait out an antivirus scan of a cold Python and its imports; later ones are warm.
  const ping = await send(
    { op: "status", ...idleUnloadField() },
    { hardMs: everReady ? INIT_MS : INIT_FIRST_MS },
  );
  everReady = true;
  idleDirty = false;
  copyLadder(ping);
  noteWorkerCache(ping);
  if (ping?.dependency === "missing" || ping?.available === false) {
    // The light status leaves the Windows recogniser question out until it is probed; this is the one branch that
    // needs it (no speech package: does a ladder rung serve instead?), so the probe runs here, once per start.
    if (typeof ping?.windowsSpeech !== "boolean") {
      try {
        copyLadder(await send({ op: "probe" }, { hardMs: INIT_FIRST_MS }));
      } catch {
        /* the rung stays off: a dead worker is reported by the module */
      }
    }
    lastLocalLayers.dependency = "missing";
    lastLocalLayers.reason = scrubPaths(
      ping?.error || "The FRIDAY Ear speech engine is not installed yet.",
    );
    if (!(lastLocalLayers.moonshineReady || lastLocalLayers.windowsSpeech) || plan.loadModel) {
      session.failure = lastLocalLayers.reason;
    }
    return;
  }
  if (ping?.dependency === "ready" || ping?.available === true)
    lastLocalLayers.dependency = "ready";
  if (!plan.loadModel) return;
  lastLocalLayers.dependency = "ready";
  warmTracker.setStage("model");
  const loaded = await guardedLoad(
    () => send({ op: "load", model: plan.wanted, model_path: plan.modelPath }, loadLimits()),
    plan.wanted,
  );
  if (!loaded?.ok) {
    lastLocalLayers.inference = "failed";
    lastLocalLayers.reason = scrubPaths(loaded?.error || "STT model failed to load");
    session.failure = lastLocalLayers.reason;
    return;
  }
  everLoaded = true;
  noteLoaded(loaded);
  session.loaded = true;
  session.modelName = plan.wanted;
  session.modelPath = plan.modelPath;
  session.loadCount = loaded.loadCount || 1;
  // The Hindi ear opens once the start has finished (startWorker): a request inside the start would queue behind it.
  session.earsPending = true;
  lastLocalLayers = {
    dependency: "ready",
    worker: "ready",
    inference: "verified",
    loadCount: session.loadCount,
    model: plan.wanted,
    reason: null,
    moonshineReady: Boolean(lastLocalLayers.moonshineReady),
    windowsSpeech: Boolean(lastLocalLayers.windowsSpeech),
    cudaRuntimeReady: Boolean(lastLocalLayers.cudaRuntimeReady),
  };
}

/**
 * What the last load reported (kernel/stt.py `loadStages`: device, compute type, the free-memory probe, the open and
 * the warm-up times): the status names the real device and precision from it, never a guess.
 */
let lastLoadStages = null;
function noteLoaded(reply) {
  const stages = reply?.loadStages && typeof reply.loadStages === "object" ? reply.loadStages : {};
  const num = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value)) : undefined);
  lastLoadStages = {
    device: stages.device === "cuda" || stages.device === "cpu" ? stages.device : "",
    computeType: String(stages.computeType || "").slice(0, 32),
    ...(num(stages.vramProbeMs) !== undefined ? { vramProbeMs: num(stages.vramProbeMs) } : {}),
    ...(num(stages.openMs) !== undefined ? { openMs: num(stages.openMs) } : {}),
    ...(num(stages.warmMs ?? reply?.warmMs) !== undefined
      ? { warmMs: num(stages.warmMs ?? reply?.warmMs) }
      : {}),
    ...(lastQueueWaitMs > 0 ? { queueMs: lastQueueWaitMs } : {}),
  };
  if (lastLoadStages.device === "cuda") unknownCardCrashes = 0;
  restartNote = "";
}

/** How far a first load may run while it keeps showing progress (60 s steps, 600 s in all), past LOAD_FIRST_MS. */
const LOAD_EXTEND_STEP_MS = 60_000;
const LOAD_EXTEND_MAX_MS = 600_000;
/** A worker that wrote nothing at all for this long during a load counts as stalled (no heartbeat). */
const LOAD_STALL_MS = 90_000;

/**
 * Whether a load past its deadline is still going: the child wrote something lately (a stream line, a log line), or
 * its processor time moved since the last check. A worker that is silent and idle is a true stall and is killed.
 */
function loadProgressCheck() {
  let lastCpu = null;
  return async ({ sinceOutputMs, pid }) => {
    if (hooks.loadProgress) return hooks.loadProgress({ sinceOutputMs, pid });
    // A test's fake child has no process of its own to read.
    if (hooks.spawn) return false;
    if (sinceOutputMs < LOAD_STALL_MS) return true;
    const cpu = await processCpuMs(pid);
    if (cpu === null) return false;
    const moved = lastCpu === null ? cpu > 0 : cpu > lastCpu + 500;
    lastCpu = cpu;
    return moved;
  };
}

/** The processor time of a process in ms (Linux /proc; Windows through one short PowerShell read), or null. */
async function processCpuMs(pid) {
  if (!pid) return null;
  try {
    if (process.platform === "linux") {
      const stat = await fs.promises.readFile(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = Number(fields[11]) + Number(fields[12]);
      return Number.isFinite(ticks) ? ticks * 10 : null;
    }
    if (process.platform === "win32") {
      const out = await run(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-Process -Id ${Number(pid)} -ErrorAction Stop).TotalProcessorTime.TotalMilliseconds`,
        ],
        10_000,
      );
      const ms = Number(String(out.stdout || "").trim());
      return out.ok && Number.isFinite(ms) ? ms : null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * The deadlines of one load op: the hard cap kills, the soft miss only tells the warm view that it is still going. The
 * first load of a run may go past its cap in 60 s steps while it shows progress (a cold disk, an antivirus scan, a
 * weight conversion on a small card), up to 600 s; a silent, idle worker is still killed at the cap.
 */
function loadLimits() {
  return {
    hardMs: everLoaded ? LOAD_MS : LOAD_FIRST_MS,
    softMs: LOAD_SOFT_MS,
    onSlow: () => warmTracker.noteSlow(),
    ...(everLoaded
      ? {}
      : {
          extend: {
            stepMs: LOAD_EXTEND_STEP_MS,
            maxMs: LOAD_EXTEND_MAX_MS,
            progress: loadProgressCheck(),
          },
        }),
  };
}

/** Every exit of the child, on purpose or not: the stream ends, the layers say what happened. */
function onWorkerExit(info) {
  if (!info.intentional) noteBreaker();
  if (worker && worker.generation > info.generation) return; // an older child, already replaced
  if (worker && worker.generation === info.generation) streamEar.drop(worker);
  if (info.intentional) {
    lastLocalLayers.worker = "stopped";
    if (lastLocalLayers.inference !== "failed") lastLocalLayers.inference = "unverified";
    return;
  }
  lastLocalLayers.worker = "crashed";
  lastLocalLayers.inference = "failed";
  // The cause (electron/voice-worker.cjs exitCause): its line leads the reason, so the owner reads what ended it.
  const line = String(info.causeLine || "");
  const tail = String(info.stderrTail || "").slice(-400);
  lastLocalLayers.reason = line
    ? `STT worker exited (code ${info.code ?? "none"}): ${line}`
    : tail
      ? `STT worker exited — ${scrubPaths(tail)}`
      : `STT worker exited (code ${info.code ?? "none"}, no message from the speech engine)`;
  lastLocalLayers.exitCause = String(info.cause || "unknown");
  // The kill kind of this exit only: a later crash with no kill of FRIDAY's own must not read as the old deadline.
  if (info.killKind) lastLocalLayers.killKind = String(info.killKind);
  else delete lastLocalLayers.killKind;
  // Started on the card and gone before its model ran because the card failed (a CUDA library that did not load, a
  // native fault, or an unexplained crash twice in a row): speech moves to the CPU, so the next start hears instead of
  // crashing again the same way. FRIDAY's own deadline or stall kill is not the card's failure and never blocks it.
  const session = worker && worker.generation === info.generation ? worker : null;
  const kind = cardFailureKind(info, session);
  if (kind === "native-fault") {
    noteNativeFault(line);
    lastLocalLayers.reason += "; speech now runs on the CPU";
  } else if (kind) {
    noteCudaDeath(
      line ||
        (kind === "repeat-unknown"
          ? "the speech worker crashed twice on the card with no message"
          : "a CUDA library did not load"),
      kind,
    );
    lastLocalLayers.reason += "; speech now runs on the CPU";
  } else if (info.killKind === "deadline" || info.killKind === "stalled") {
    lastLocalLayers.reason = `STT worker stopped: it ${info.killKind === "deadline" ? "missed its deadline" : "stalled"} (${info.killKind}); it starts again on the next try`;
  }
  cachedStatus = null;
}

/**
 * One request to the resident worker, through the module: `hardMs` is the deadline that kills the child, `limits` may
 * add a soft miss (slow is not dead) and a stall count for a stream feed. Resolves with the reply envelope, ok:false
 * included; rejects only when the transport fails (a typed VoiceWorkerError).
 */
async function workerRequest(session, payload, hardMs, onStream, limits = {}) {
  if (!session?.alive) throw new Error("STT worker is not running");
  const key = ++workerSeq;
  session.lastUsedAt = Date.now();
  session.pending.set(key, { op: payload?.op });
  const body =
    idleDirty && payload && payload.idleUnloadSec === undefined
      ? { ...payload, ...idleUnloadField() }
      : payload;
  idleDirty = false;
  try {
    return await getVoiceWorker().request(body, {
      hardMs,
      ...(limits.softMs ? { softMs: limits.softMs } : {}),
      ...(limits.stallMisses ? { stallMisses: limits.stallMisses } : {}),
      ...(typeof onStream === "function" ? { onStream } : {}),
      ...(typeof limits.onSlow === "function" ? { onSlow: limits.onSlow } : {}),
      ...(limits.extend ? { extend: limits.extend } : {}),
    });
  } finally {
    session.pending.delete(key);
    session.lastUsedAt = Date.now();
  }
}

/** Start the child (single flight in the module). A child that started but cannot serve is stopped, never left alive. */
async function startWorker() {
  const voice = getVoiceWorker();
  // A second crash loop holds the next start for 5 minutes, past the module's own 30 s cool-down.
  if (crashLoopWaitMs() > 0) {
    throw Object.assign(new Error("The speech worker is paused after repeated crashes."), {
      code: "breaker-open",
    });
  }
  await voice.ensure();
  const session = worker;
  if (session?.failure && session.generation === voice.status().generation) {
    await voice.stop();
    throw new Error(session.failure);
  }
  if (session?.earsPending) {
    session.earsPending = false;
    warmEarsSoon(session);
  }
}

/**
 * Runs `fn` once the speech ear's own warm has ended (at once when none runs). The fast chat model is warmed after the
 * ear, so the two never compete for memory or the disk while the speech model loads. Never throws.
 */
function afterEarWarm(fn) {
  return warmTracker.idle().then(fn, fn);
}

/**
 * Downloaded models are being moved into this root (staged-assets): wait for that instead of fetching them again, and
 * say so as a warm stage so the status reads "moving downloaded models into place" rather than a silent hang. A
 * multi-GB copy may take minutes, so the wait ends when the move finishes or when the wanted weights are already in
 * their final folder (a model that is in place never waits for unrelated items). The move rules are the owner's
 * (staged-assets.cjs); this only waits.
 */
async function awaitAdoption(wanted) {
  const adopting = require("./staged-assets.cjs").whenIdle();
  const inPlace = () => {
    if (!wanted) return false;
    try {
      return require("./voice-weights.cjs")
        .installedSizes(paths.root() || "", (file) => fs.existsSync(file))
        .includes(wanted);
    } catch {
      return false;
    }
  };
  const stage = warmTracker.view()?.stage || "";
  if (stage) warmTracker.setStage(ADOPTION_STAGE);
  let timer = null;
  const placed = new Promise((resolve) => {
    timer = setInterval(() => {
      if (inPlace()) resolve();
    }, ADOPTION_POLL_MS);
    timer.unref?.();
  });
  try {
    await Promise.race([adopting, placed]);
  } finally {
    if (timer) clearInterval(timer);
    if (stage && warmTracker.view()?.stage === ADOPTION_STAGE) warmTracker.setStage(stage);
  }
}

async function prepareWeights(model, onEvent, signal) {
  // Weights the build already downloaded are being moved into this root: wait
  // for that instead of fetching the same model a second time.
  await awaitAdoption(model);
  const weights = require("./voice-weights.cjs");
  return weights.ensureSttWeights(model, paths.root() || "", {
    exists: (file) => fs.existsSync(file),
    downloadModel: require("./model-download.cjs").downloadModel,
    verify: "size",
    onEvent,
    ...(signal ? { signal } : {}),
  });
}

/**
 * Progress for any speech download, as one event shape for the whole app (the window draws a bar from it).
 * The sink is set once by the main process; a missing sink drops the event and nothing else changes.
 */
let progressSink = null;
function setProgressSink(sink) {
  progressSink = typeof sink === "function" ? sink : null;
}
function reportProgress(payload) {
  try {
    progressSink?.(payload);
  } catch {
    /* progress is a view, never a reason to stop a download */
  }
}

/** A download event from the model downloader, as the bar needs it. */
function downloadReporter(size, label) {
  return (event) => {
    const raw = String(event?.status || "");
    if (!raw || raw === "already on disk") return;
    reportProgress({
      stage: "download",
      model: size,
      status: label,
      progress: typeof event?.progress === "number" ? Math.round(event.progress) : null,
      gbDone: typeof event?.gbDone === "number" ? event.gbDone : null,
      gbTotal: typeof event?.gbTotal === "number" ? event.gbTotal : null,
      speedMbps: typeof event?.speedMbps === "number" ? event.speedMbps : null,
      etaSeconds: typeof event?.etaSeconds === "number" ? event.etaSeconds : null,
      host: String(event?.host || ""),
    });
  };
}

/** The listening language the last real request named (a warm-up or a turn). A preview sends none and keeps it. */
let listeningPref = "";

function noteListeningPref(req) {
  const pref = String(req?.speechPref || req?.speech_pref || "").trim();
  if (pref) listeningPref = pref.slice(0, 32);
}

/**
 * Which small sizes are on disk, so the first choice is one that needs no download, and what this PC and the
 * listening language allow (memory, language) so Auto picks a size that fits instead of always small.
 */
function cachedSizes() {
  loadPersistedPlan();
  const have = require("./voice-weights.cjs").installedSizes(paths.root() || "", (file) =>
    fs.existsSync(file),
  );
  return {
    baseCached: have.includes("base"),
    smallCached: have.includes("small"),
    // The sizes on disk always ride along (voice-install bootModel never fetches a size while a fitting one is installed),
    // and the plan of this PC (persisted, or read live by main): Auto listens with the largest installed size that does
    // not pass the plan.
    installed: have,
    ...(planSizeNow() ? { planned: planSizeNow() } : {}),
    ramGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    language: listeningPref,
  };
}

/** The size Auto loads next (bootModel over the plan and the sizes on disk): the honest label while none is loaded. */
function nextModelLabel() {
  try {
    return require("./voice-install.cjs").bootModel({ requested: "auto", ...cachedSizes() }).model;
  } catch {
    return planSizeNow() || DEFAULT_MODEL;
  }
}

/**
 * Sizes the owner asked for (a size chosen in Voice settings, or the repair). A size that is not on disk is fetched in
 * the background only for these: Auto never starts a download of its own while any speech model is installed.
 */
const askedSizes = new Set();
function noteSizeAsked(size) {
  if (MODELS.includes(size)) askedSizes.add(size);
}

/**
 * The processor's own ear on disk: while speech runs on the CPU (a CPU plan or a blocked card), `small` (the CPU live
 * ear) and `base` (the light model of the language cue) are fetched in the background when they are missing. Fix voice
 * calls this; Auto never starts a download of its own. Returns the sizes queued.
 */
function ensureCpuEar() {
  const onCpu = plannedDevice() === "cpu" || Boolean(cudaBlocked());
  if (!onCpu) return { queued: [] };
  const have = installedNow();
  const queued = [];
  for (const size of ["small", "base"]) {
    if (have.includes(size)) continue;
    noteSizeAsked(size);
    if (fetchInBackground(size)) queued.push(size);
  }
  return { queued };
}

const backgroundFetches = new Map();
const failedFetches = new Map();
const FETCH_RETRY_MS = 10 * 60 * 1000;

/**
 * Fetch a size that is not on disk while listening carries on with one that is. One fetch per size at
 * a time; a failed one is not started again for ten minutes, so a bad line does not retry on every word.
 */
function fetchInBackground(size) {
  if (backgroundFetches.has(size)) return backgroundFetches.get(size);
  if (Date.now() - (failedFetches.get(size) || 0) < FETCH_RETRY_MS) return null;
  const job = prepareWeights(size, downloadReporter(size, `Downloading speech model ${size}`))
    .then((result) => {
      if (result?.ok) {
        failedFetches.delete(size);
        reportProgress({
          stage: "ready",
          model: size,
          status: `Speech model ${size} is ready`,
          progress: 100,
        });
      } else {
        failedFetches.set(size, Date.now());
        reportProgress({
          stage: "failed",
          model: size,
          status: `Speech model ${size} did not download`,
          progress: null,
          error: scrubPaths(String(result?.error || "").slice(0, 200)),
        });
      }
      return result;
    })
    .catch((error) => {
      failedFetches.set(size, Date.now());
      return { ok: false, error: scrubPaths(error?.message || error) };
    })
    .finally(() => backgroundFetches.delete(size));
  backgroundFetches.set(size, job);
  return job;
}

/**
 * Which weights to open for a request: the size asked for when it is on disk, otherwise the nearest size
 * that is (listening never waits on a download while any speech model is installed) and the asked-for
 * size is fetched in the background. Only a PC with no speech model at all waits for a download.
 */
async function chooseWeights(wanted, onEvent) {
  await awaitAdoption(wanted);
  if (hooks.weights) return hooks.weights(wanted, onEvent);
  const weights = require("./voice-weights.cjs");
  const root = paths.root() || "";
  const have = weights.installedSizes(root, (file) => fs.existsSync(file));
  if (have.includes(wanted)) return { ...(await prepareWeights(wanted, onEvent)), size: wanted };
  const stand = weights.nearestInstalled(wanted, have);
  if (stand) {
    if (askedSizes.has(wanted)) void fetchInBackground(wanted);
    return {
      ok: true,
      dir: path.join(root, "cache", "stt", stand),
      size: stand,
      substituted: wanted,
      downloaded: false,
    };
  }
  return {
    ...(await prepareWeights(
      wanted,
      onEvent || downloadReporter(wanted, "Downloading speech model, first time only"),
    )),
    size: wanted,
  };
}

// The resource governor's load leases (electron/load-lease.cjs). Absent: the worker loads exactly as it always did.
let loadLeases = null;
let speechHeld = null;
/** The most the speech worker waits for the governor's answer before it loads as before (ms). */
const SPEECH_LEASE_BOUND_MS = 400;
/**
 * On the card the wait is longer: the governor grants only after it evicted the lower-priority chat model, and a worker
 * that loads before that sees a full card and steps down (kernel/stt.py cuda_load_plan). Only a cold load waits.
 */
const SPEECH_GPU_LEASE_BOUND_MS = 2500;
function setLoadLeases(api) {
  loadLeases = api && typeof api.acquire === "function" ? api : null;
}
/** Model residency (electron/model-residency.cjs): builds the speech worker's ModelSpec; absent, the lease carries none. */
let residency = null;
function setResidency(api) {
  residency = api && typeof api.specForSpeech === "function" ? api : null;
}

/** Speech sizes the PC could load for `wanted`: itself first, then smaller installed ones, each with its weight memory. */
function speechLoadOptions(wanted) {
  const weights = require("./voice-weights.cjs");
  const have = new Set(weights.installedSizes(paths.root() || "", (file) => fs.existsSync(file)));
  const at = weights.SIZE_ORDER.indexOf(wanted);
  const sizes = [wanted, ...weights.SIZE_ORDER.slice(0, Math.max(0, at)).reverse()].filter(
    (size, index) => index === 0 || have.has(size),
  );
  const onGpu = speechOnCard();
  return sizes
    .map((size) => ({
      size,
      need: Number(weights.manifestOf(weights.STT_CATALOG[size])?.minRamGb) || 0,
    }))
    .filter((row) => row.need > 0)
    .map((row) => ({
      size: row.size,
      // On the card the lease books the ear's video memory, the same figure setup's headroom keeps for it and the
      // kernel's load guard expects (config/chat-tiers.json budget.gpuHeadroom.speechVramGb, kernel EAR_VRAM_GB).
      option: onGpu
        ? { vramGb: speechVramGbFor(row.size), hint: row.size }
        : { ramGb: row.need, hint: row.size },
    }));
}

/** Whether the next speech load goes on the card: the plan's device, else the worker's own CUDA flag. */
function speechOnCard() {
  if (process.env.FRIDAY_STT_CUDA === "1") return true;
  try {
    return plannedDevice() === "cuda";
  } catch {
    return false;
  }
}

/** The ear's video memory by size class (config/chat-tiers.json `rules.budget.gpuHeadroom.speechVramGb`). */
function speechVramGbFor(size) {
  const cls = String(size || "")
    .toLowerCase()
    .includes("large")
    ? "large"
    : "small";
  let table = null;
  try {
    table = require("./resource-paths.cjs").readConfigJson("chat-tiers.json", null)?.value?.rules
      ?.budget?.gpuHeadroom?.speechVramGb;
  } catch {
    table = null;
  }
  const figure = Number(table?.[cls]);
  // The same defaults as electron/setup-plan.cjs speechVramOf when the table has no figure.
  return figure > 0 ? figure : cls === "large" ? 1.6 : 0.4;
}

/**
 * Ask the governor for the speech worker's memory before it loads, as the voice priority. Resolves the size to load
 * (a smaller installed one when `wanted` does not fit) and `done` / `fail` for the caller to settle the lease. The
 * lease stays held while the worker lives (its `alive` check lets the governor drop it when the worker is gone).
 * Voice is never blocked: a refusal loads the smallest installed size anyway, and the owner already has the reason.
 */
async function leaseSpeechLoad(wanted) {
  const plain = { size: wanted, done() {}, fail() {}, release() {} };
  try {
    const rows = speechLoadOptions(wanted);
    if (!rows.length) return plain;
    const bound =
      rows[0].option.vramGb !== undefined ? SPEECH_GPU_LEASE_BOUND_MS : SPEECH_LEASE_BOUND_MS;
    const holder = { loading: true };
    const asked = loadLeases.acquire({
      owner: "speech-worker",
      kind: "speech",
      priority: "voice",
      label: "The speech model",
      options: rows.map((row) => row.option),
      // The worker is a resident of this PC's plan: carried as a spec, pinned while a voice session is live.
      ...(residency
        ? {
            bookSpec: residency.specForSpeech({
              needGb: Number(rows[0].option.ramGb ?? rows[0].option.vramGb) || 0,
              onGpu: rows[0].option.vramGb !== undefined,
            }),
          }
        : {}),
      alive: () => holder.loading || Boolean(worker?.alive),
    });
    // Voice never waits long for the governor: past the bound the worker loads as before, and a lease that lands
    // afterwards is handed back, since no worker holds it.
    let timer = null;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), bound);
      timer.unref?.();
    });
    const taken = await Promise.race([Promise.resolve(asked), late]);
    clearTimeout(timer);
    if (!taken) {
      Promise.resolve(asked).then(
        (after) => {
          try {
            after?.lease?.release?.();
          } catch {
            /* already gone */
          }
        },
        () => {},
      );
      return plain;
    }
    if (taken.state === "refused") return { ...plain, size: rows[rows.length - 1].size };
    if (taken.state !== "granted") return plain;
    const size = rows.find((row) => row.size === taken.hint)?.size ?? wanted;
    const giveBack = () => {
      holder.loading = false;
      taken.lease.release();
    };
    return {
      size,
      done() {
        holder.loading = false;
        taken.lease.loaded?.();
      },
      fail: giveBack,
      // The worker is gone (closed for memory, muted, shut down): its lease goes back with it.
      release: giveBack,
    };
  } catch {
    return plain;
  }
}

/**
 * The load itself runs in the governor's one-at-a-time model-load slot. Only the pinned speech size (the fast model
 * voice always keeps) goes first and never gives up waiting; any other size takes its turn behind the rest of the
 * model loads (chat priority, a longer wait) and still runs when the wait ends, so voice is never left without an ear.
 */
async function guardedLoad(run, model = DEFAULT_MODEL) {
  loadsInFlight += 1;
  const asked = Date.now();
  lastQueueWaitMs = 0;
  // The hard deadline of the load starts when the load is sent (workerRequest inside `run`), so time spent waiting for
  // the slot never counts against it; while it waits the status says what holds the slot ("waiting-slot").
  const load = run;
  run = () => {
    lastQueueWaitMs = Date.now() - asked;
    waitingFor = "";
    if (warmTracker.view()?.stage === "waiting-slot") warmTracker.setStage("model");
    // The load itself counts as in flight until it settles (the wait above counts through the outer counter).
    loadsInFlight += 1;
    return Promise.resolve()
      .then(load)
      .finally(() => {
        loadsInFlight -= 1;
      });
  };
  try {
    if (!loadLeases) return await run();
    const busy = typeof loadLeases.slotHolders === "function" ? loadLeases.slotHolders() : [];
    if (busy.length) {
      waitingFor = String(busy[0]?.label || "another model load").slice(0, 80);
      warmTracker.setStage("waiting-slot");
    }
    // The pinned size is the one this PC's plan listens with (large-v3-turbo on a verified card), or small without a plan.
    const pinned = !model || model === (planSizeNow() || DEFAULT_MODEL);
    const slot = pinned
      ? await loadLeases.runLoad("voice", run)
      : await loadLeases.runLoad("chat", run, { waitMs: 30_000 });
    return slot.ran ? slot.value : run();
  } finally {
    loadsInFlight -= 1;
    waitingFor = "";
  }
}

/** Loads in flight through guardedLoad, the holder a load waits behind, and the last wait for the slot (ms). */
let loadsInFlight = 0;
let waitingFor = "";
let lastQueueWaitMs = 0;

/**
 * True while the speech ear is being started or loaded: the shared warm runs, the child is starting, or a load is in
 * flight. A self-check reads this and starts no load of its own beside it.
 */
function loadingNow() {
  if (warmTracker.active() || loadsInFlight > 0) return true;
  try {
    return getVoiceWorker().status().state === "starting";
  } catch {
    return false;
  }
}

async function ensureWorker(model, onEvent, options = {}) {
  const wanted = MODELS.includes(model) ? model : DEFAULT_MODEL;
  const resident =
    worker?.alive && worker.loaded && (worker.modelName === wanted || worker.leasedFor === wanted);
  if (!loadLeases || options.load === false) return loadWorker(model, onEvent, options);
  // A resident worker that still holds its lease just answers; one whose models were unloaded books its memory again.
  if (resident && speechHeld) return loadWorker(model, onEvent, options);
  // One lease per resident worker: the one it holds is replaced, never stacked.
  speechHeld?.fail();
  const held = await leaseSpeechLoad(wanted);
  speechHeld = held;
  try {
    const session = await loadWorker(held.size, onEvent, options);
    // Only a worker that got the size it asked for counts as already leased for it; a smaller one asks again later.
    if (session && held.size === wanted) session.leasedFor = wanted;
    return session;
  } catch (error) {
    held.fail();
    throw error;
  } finally {
    held.done();
  }
}

async function loadWorker(model, onEvent, options = {}) {
  let wanted = MODELS.includes(model) ? model : DEFAULT_MODEL;
  const loadModel = options.load !== false;
  let modelPath = "";
  if (loadModel) {
    const prepared = await chooseWeights(wanted, onEvent);
    if (!prepared.ok) throw new Error(prepared.error || "speech weights are not on disk");
    modelPath = prepared.dir;
    if (prepared.size) wanted = prepared.size;
  }
  if (!worker?.alive) {
    const py = await python();
    if (!py) throw new Error("Python 3.12+ was not found — install it from Install Manager.");
    await awaitSpeechPlan();
    startPlan = { py, wanted, modelPath, loadModel };
    const onCard = plannedDevice() === "cuda";
    try {
      await startWorker();
    } catch (error) {
      // A start on the card that died from native code (onWorkerExit moved speech to the CPU): one more start, on the
      // CPU, so this turn is heard. Any other failure is the caller's.
      if (!(onCard && plannedDevice() === "cpu" && cudaBlocked())) throw error;
      await startWorker();
    }
  }
  const session = worker;
  if (!session?.alive) throw new Error("STT worker is not running");
  if (!loadModel) return session;
  // A different size (a start shared with another caller), or a worker whose model is gone (the kernel unloaded it
  // after idle, or the last ping said so) is loaded again: a status that only looked at the size answered "not
  // verified" for ever on a worker that was alive but empty.
  const stale = !session.loaded || lastLocalLayers.inference !== "verified";
  if (session.modelName !== wanted || stale) {
    const limits = loadLimits();
    const loaded = await guardedLoad(
      () =>
        workerRequest(
          session,
          { op: "load", model: wanted, model_path: modelPath },
          limits.hardMs,
          undefined,
          { softMs: limits.softMs, onSlow: limits.onSlow, extend: limits.extend },
        ),
      wanted,
    );
    if (!loaded?.ok) throw new Error(loaded?.error || "STT model reload failed");
    everLoaded = true;
    noteLoaded(loaded);
    session.loaded = true;
    session.modelName = wanted;
    session.modelPath = modelPath;
    session.loadCount = loaded.loadCount || session.loadCount;
    warmEarsSoon(session);
    lastLocalLayers = {
      dependency: "ready",
      worker: "ready",
      inference: "verified",
      loadCount: session.loadCount,
      model: wanted,
      reason: null,
      moonshineReady: Boolean(lastLocalLayers.moonshineReady),
      windowsSpeech: Boolean(lastLocalLayers.windowsSpeech),
      cudaRuntimeReady: Boolean(lastLocalLayers.cudaRuntimeReady),
    };
  }
  return session;
}

/** The streaming ear (voice.streamEngine). The same words kernel/stream_ear.py accepts; "off" is the shipped default. */
const STREAM_ENGINES = ["off", "auto", "nemotron", "stream-ear-nemotron"];
/** kernel/stream_ear.py MAX_FEED_BYTES: the largest chunk of audio one feed may carry. */
const MAX_FEED_BYTES = 1_048_576;
const STREAM_HOTWORDS_MAX = 64;
const STREAM_HOTWORD_CHARS = 40;
const STREAM_ID_CHARS = 64;
/** A stream nobody feeds is closed (audio dropped) after this long, so the turn gate is never held for good. */
const STREAM_IDLE_MS = 15_000;
/** Per-call worker limits (ms). A hard deadline kills the worker (voice-worker.cjs), so they are generous. */
const STREAM_OPEN_MS = 25_000;
/** A feed that has not answered in this long is a soft miss: slow, not dead. Two in a row, with no stream line between, kill it. */
const STREAM_FEED_MS = 8_000;
/** The most a feed may take before it is killed whatever its misses (the quick IPC budget is 30 s). */
const STREAM_FEED_HARD_MS = 30_000;
const STREAM_CLOSE_MS = 20_000;
/**
 * The model warm-up (op stream-warm) is the one slow load, so it has its own limit. A miss ends only the warm attempt
 * (the renderer falls back to the ordinary decode); it never kills the worker and never counts toward the breaker.
 */
const STREAM_WARM_MS = 120_000;
/** The least time a decode gets on a worker that already holds the model (a helper ear may still open beside it). */
const WARM_DECODE_MS = 60_000;
/** A background load that failed (a missing file, no memory) is tried again after this long, not at every utterance. */
const STREAM_WARM_RETRY_MS = 30_000;

/** At most four execution-provider names (letters and digits); anything else is dropped. Warm and open send the same list. */
function cleanStreamProviders(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === "string" && /^[A-Za-z0-9]{2,32}$/.test(item))
    .slice(0, 4);
}

/** "hi", "en", "hi-en" or "": a short lowercase language tag; anything else reads as no preference. */
function cleanStreamLocale(value) {
  const text = typeof value === "string" ? value.trim().toLowerCase().replace(/_/g, "-") : "";
  return /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(text) ? text : "";
}

/** At most 64 trimmed, deduplicated words of at most 40 characters; a non-string or longer entry is dropped. */
function cleanStreamHotwords(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const word = item.trim();
    if (word && word.length <= STREAM_HOTWORD_CHARS) seen.add(word);
    if (seen.size >= STREAM_HOTWORDS_MAX) break;
  }
  return [...seen];
}

const EARS_ENUMS = {
  vad: ["auto", "silero", "energy"],
  eagerness: ["eager", "normal", "patient"],
  denoise: ["off", "gtcrn", "dpdfnet2"],
  scene: ["score", "off"],
  otherVoice: ["off", "score", "hold"],
};
const EARS_BOOLS = ["eagerTurn", "pcAudioRef"];

const earsNumber = (value, lo, hi, whole) => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const n = Math.min(hi, Math.max(lo, value));
  return whole ? Math.round(n) : Math.round(n * 100) / 100;
};

/**
 * The listening settings the renderer sends with stream-open, clamped here again (main never trusts the renderer):
 * vadStart 0.2-0.9, vadEnd 0.05 up to vadStart - 0.05, minSpeechMs 60-400, preRollMs 200-1000, enum words from their
 * lists, booleans only as booleans. Anything else is dropped, so the worker falls back to its own defaults.
 */
function cleanStreamEars(value) {
  const out = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, list] of Object.entries(EARS_ENUMS)) {
    // A stored `rnnoise` (an engine nothing ships) is the small denoiser that is installed: `gtcrn`.
    const word = key === "denoise" && value[key] === "rnnoise" ? "gtcrn" : value[key];
    if (typeof word === "string" && list.includes(word)) out[key] = word;
  }
  for (const key of EARS_BOOLS) if (typeof value[key] === "boolean") out[key] = value[key];
  const start = earsNumber(value.vadStart, 0.2, 0.9, false);
  if (start !== null) out.vadStart = start;
  const ceiling = Math.round(((start ?? 0.5) - 0.05) * 100) / 100;
  const end = earsNumber(value.vadEnd, 0.05, ceiling, false);
  if (end !== null) out.vadEnd = end;
  const minSpeech = earsNumber(value.minSpeechMs, 60, 400, true);
  if (minSpeech !== null) out.minSpeechMs = minSpeech;
  const preRoll = earsNumber(value.preRollMs, 200, 1000, true);
  if (preRoll !== null) out.preRollMs = preRoll;
  const owner = value.ownerEmbedding;
  if (
    Array.isArray(owner) &&
    owner.length >= 64 &&
    owner.length <= 1024 &&
    owner.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    out.ownerEmbedding = owner.map((n) => Math.min(100, Math.max(-100, n)));
  }
  return out;
}

const refused = (reason) => ({ ok: false, fallback: true, reason });

/** An "auto" ear this PC is too small or too slow for reads `auto-<reason>`; any other reason is the worker's own. */
const autoRefusal = (reason) =>
  reason === "few-cores" || reason === "slow" ? `auto-${reason}` : reason;

/** The stored bench of the "auto" streaming ear, `<FRIDAY_ROOT>/cache/stream-ear-auto.json`; a wiped cache re-benches once. */
const STREAM_AUTO_FILE = "stream-ear-auto.json";
const STREAM_AUTO_VERSION = 1;

/** A first "slow" reading may be the start of the PC, not the PC: it is measured again after this long. */
const STREAM_SLOW_FIRST_RETRY_MS = 30 * 60_000;
/** A PC that measured slow twice is asked again once a day. A pass is kept. */
const STREAM_SLOW_RETRY_MS = 24 * 3_600_000;
/** An ear that passed its check and was too slow beside a real talk: the check alone cannot see that, so for a week. */
const STREAM_SLOW_IN_USE_MS = 7 * STREAM_SLOW_RETRY_MS;
/** A feed or a final that takes longer than this keeps him waiting (stream-session.ts STREAM_DEAF_MS); twice is enough. */
const STREAM_LAGS_MS = 1_200;
const STREAM_LAGS = 2;
/** The speed check runs up to this many times and keeps the best: another program's burst is not this PC's speed. */
const STREAM_BENCH_RUNS = 3;

/** What this PC is, for the "auto" rule: RAM, processor count and model, the threads the speech stack was given, whether
 * the speech kernel verified CUDA, and the FRIDAY version (a new one may be faster). */
function streamAutoFacts() {
  const cpus = os.cpus() || [];
  return {
    totalRamGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    cores: cpus.length,
    cpu: String(cpus[0]?.model || "").slice(0, 80),
    gpu: Boolean(lastLocalLayers.cudaRuntimeReady),
    voiceCores: Number(process.env.FRIDAY_VOICE_CORES) || 0,
    app: streamAppVersion(),
  };
}

let streamAppVersionMemo = null;
function streamAppVersion() {
  if (streamAppVersionMemo === null) {
    try {
      streamAppVersionMemo = require("./friday-version.cjs").displayVersion();
    } catch {
      streamAppVersionMemo = "";
    }
  }
  return streamAppVersionMemo;
}

/** The facts that decide whether a stored bench still describes this PC: any change re-runs it. */
function streamAutoFingerprint(facts) {
  return [
    Math.round(Number(facts?.totalRamGb) || 0),
    Math.floor(Number(facts?.cores) || 0),
    String(facts?.cpu || ""),
    facts?.gpu ? "gpu" : "cpu",
    Math.floor(Number(facts?.voiceCores) || 0),
    String(facts?.app || ""),
  ].join("|");
}

function readStreamAutoFile() {
  try {
    // A read never creates the folder; only a measured bench writes.
    return JSON.parse(fs.readFileSync(path.join(paths.dir("cache"), STREAM_AUTO_FILE), "utf8"));
  } catch {
    return null;
  }
}

function writeStreamAutoFile(record) {
  try {
    const file = path.join(paths.ensureDir("cache"), STREAM_AUTO_FILE);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(record));
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    /* an unwritable cache costs one more bench on the next start, never the stream */
  }
}

/**
 * The "auto" verdict of the streaming ear (rule and numbers: electron/voice-weights.cjs STREAM_AUTO). `decide(bench)`
 * answers `{ on, reason }`: the hardware check first (no worker call), then the stored bench when its fingerprint is
 * this PC's, else `bench()` once (the kernel's stream-warm with `bench`, which also loads the model) and the measured
 * p95 is stored with its date. A bench that measured nothing is not stored, so the next turn tries again. A slow verdict
 * runs out (`STREAM_SLOW_FIRST_RETRY_MS`, then once a day) and is measured again; a pass is kept. `view()` is the
 * status and Doctor line. Every dependency is injectable, so tests use fake facts, a fake store and a fake bench.
 */
function createStreamAuto({
  facts = streamAutoFacts,
  readStore = readStreamAutoFile,
  writeStore = writeStreamAutoFile,
  now = Date.now,
} = {}) {
  // Looked up on use: the weights table is not loaded with this module.
  const weights = {
    get rule() {
      return require("./voice-weights.cjs").STREAM_AUTO;
    },
    streamAutoHardware: (f) => require("./voice-weights.cjs").streamAutoHardware(f),
    streamAutoBenchPassed: (ms) => require("./voice-weights.cjs").streamAutoBenchPassed(ms),
  };
  let last = { on: null, reason: "not-checked", p95Ms: null, until: 0 };

  const note = (verdict) => {
    last = verdict;
    return verdict;
  };

  /** When a stored slow verdict runs out (0: at once, it carries no date). */
  const slowUntil = (record) => {
    const at = Number(record?.at) || 0;
    if (!(at > 0) || at > now()) return 0;
    if (record.inUse === true) return at + STREAM_SLOW_IN_USE_MS;
    return at + (Number(record.slow) > 1 ? STREAM_SLOW_RETRY_MS : STREAM_SLOW_FIRST_RETRY_MS);
  };

  function readRecord() {
    try {
      return readStore();
    } catch {
      return null;
    }
  }

  /** The stored record of this PC while it still counts, or null when the check must run (again). */
  function stored(fingerprint) {
    const record = readRecord();
    if (!record || record.v !== STREAM_AUTO_VERSION || record.fingerprint !== fingerprint)
      return null;
    const p95 = record.p95Ms;
    if (typeof p95 !== "number" || !Number.isFinite(p95) || p95 < 0) return null;
    if (!passes(record) && slowUntil(record) <= now()) return null;
    return record;
  }

  /** The check was passed and no real talk has shown otherwise. */
  const passes = (record) => record.inUse !== true && weights.streamAutoBenchPassed(record.p95Ms);

  /** The ear kept him waiting in real use: it stays off for a week, whatever its check says. */
  function foundSlow() {
    let current;
    try {
      current = facts();
    } catch {
      return;
    }
    const before = readRecord();
    const record = {
      ...(before && typeof before === "object" ? before : {}),
      v: STREAM_AUTO_VERSION,
      fingerprint: streamAutoFingerprint(current),
      p95Ms: Number(before?.p95Ms) || 0,
      at: now(),
      inUse: true,
    };
    note({ on: false, reason: "slow", p95Ms: record.p95Ms, until: slowUntil(record), inUse: true });
    try {
      writeStore(record);
    } catch {
      /* not stored: this run remembers it, the next start measures again */
    }
  }

  /** The stored p95 for this PC, or null when the bench must (re)run. */
  function known() {
    let current;
    try {
      current = facts();
    } catch {
      return false;
    }
    return (
      !weights.streamAutoHardware(current).eligible ||
      stored(streamAutoFingerprint(current)) !== null
    );
  }

  async function decide(bench) {
    let current;
    try {
      current = facts();
    } catch {
      current = {};
    }
    const hardware = weights.streamAutoHardware(current);
    if (!hardware.eligible) return { ...note({ on: false, reason: hardware.reason, p95Ms: null }) };
    const fingerprint = streamAutoFingerprint(current);
    const kept = stored(fingerprint);
    if (kept !== null) {
      const on = passes(kept);
      return note({
        on,
        reason: on ? "ok" : "slow",
        p95Ms: kept.p95Ms,
        until: on ? 0 : slowUntil(kept),
        ...(kept.inUse === true ? { inUse: true } : {}),
      });
    }
    let reply = null;
    try {
      const rule = weights.rule;
      reply = await bench({
        chunks: rule.benchChunks,
        chunkMs: rule.chunkMs,
        runs: STREAM_BENCH_RUNS,
        limitMs: rule.p95LimitMs,
      });
    } catch {
      reply = null;
    }
    const p95 = reply?.bench?.p95Ms;
    if (!reply?.ok || typeof p95 !== "number" || !Number.isFinite(p95) || p95 < 0) {
      // Nothing measured (no pin yet, a load that failed, a slow first load): the same fallback, and no verdict kept.
      const reason = String(reply?.reason || "bench-failed").slice(0, 48);
      return { ...note({ on: false, reason, p95Ms: null }), reply };
    }
    const providers = Array.isArray(reply.bench.providers)
      ? reply.bench.providers.filter((p) => typeof p === "string").slice(0, 4)
      : [];
    const passed = weights.streamAutoBenchPassed(p95);
    const before = readRecord();
    const slowBefore =
      before?.v === STREAM_AUTO_VERSION && before.fingerprint === fingerprint
        ? Number(before.slow) || 0
        : 0;
    const record = {
      v: STREAM_AUTO_VERSION,
      fingerprint,
      p95Ms: Math.round(p95 * 10) / 10,
      providers,
      at: now(),
      ...(passed ? {} : { slow: slowBefore + 1 }),
    };
    try {
      writeStore(record);
    } catch {
      /* not stored: the next start benches again */
    }
    const until = passed ? 0 : slowUntil(record);
    return { ...note({ on: passed, reason: passed ? "ok" : "slow", p95Ms: p95, until }), reply };
  }

  /** The status and Doctor line: `{ state, reason, p95Ms, limitMs, detail }`. */
  function view() {
    const rule = weights.rule;
    if (last.reason === "slow" && last.until <= now()) {
      return {
        state: "unknown",
        reason: "recheck",
        p95Ms: last.p95Ms,
        limitMs: rule.p95LimitMs,
        detail:
          "the live streaming ear was too slow last time and is measured again on its next use",
      };
    }
    const state = last.on === null ? "unknown" : last.on ? "on" : "off";
    let detail = "the live streaming ear decides on its first use (a quick speed check)";
    if (last.on === true) {
      detail = `the live streaming ear is on: a 320 ms chunk took ${last.p95Ms} ms (limit ${rule.p95LimitMs} ms)`;
    } else if (last.inUse === true) {
      detail =
        "the live streaming ear stays off: it could not keep up beside a real talk on this PC (it is measured again in a week); choose an engine in Settings to use it anyway";
    } else if (last.reason === "slow") {
      detail = `the live streaming ear stays off: a 320 ms chunk took ${last.p95Ms} ms, over the ${rule.p95LimitMs} ms limit (it is measured again later); choose an engine in Settings to use it anyway`;
    } else if (last.on === false && last.reason !== "few-cores") {
      detail = `the live streaming ear could not be measured yet (${last.reason}); the ordinary listening path runs`;
    } else if (last.on === false) {
      let current = {};
      try {
        current = facts();
      } catch {
        current = {};
      }
      detail = weights.streamAutoHardware(current).detail || detail;
    }
    return { state, reason: last.reason, p95Ms: last.p95Ms, limitMs: rule.p95LimitMs, detail };
  }

  return { decide, known, foundSlow, view };
}

/**
 * FRIDAY's own streaming ear, the Electron side: stream-open, stream-feed and stream-close ride the one speech worker
 * (kernel/stream_ear.py StreamHost). One stream at a time. It holds the one turn gate from open to close, so a final
 * decode never runs beside it and a second stream is refused "busy". It is local only (no cloud call exists on this
 * path, so privacy mode holds by construction) and it never opens the microphone: the renderer owns capture.
 *
 * Every refusal is `{ ok: false, fallback: true, reason }` and never a throw, and a reply that carries `fallback`
 * means the stream is over (the gate is already free): the renderer then uses the ordinary transcribe call.
 * `getWorker` may return nothing: a worker that is not up is a "worker" fallback, never a cold start paid for a guess.
 * `guard` wraps the model load (the governor's one-at-a-time load slot, as loadWorker does); an open on a model that is
 * known to be loaded loads nothing and never waits for that slot.
 * With `warmFirst` an open never waits for a load either: a model that is not known to be warm answers "warming" at once
 * and loads in the background, and this utterance is read the ordinary way. `settle` is waited for before such a load:
 * the model and its speed check use every core, and beside the first sentence of a session they made its reading five
 * seconds slow.
 */
function createStreamEar({
  gate,
  getWorker,
  request,
  guard = (run) => run(),
  ownerEmbedding = async () => null,
  warmFirst = false,
  auto = null,
  settle = async () => undefined,
  warmMs = STREAM_WARM_MS,
  idleMs = STREAM_IDLE_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now,
}) {
  let current = null; // { id, session, release, timer }
  let ready = null; // the worker session whose streaming model a good warm loaded, until the worker or the model goes
  let coldReason = ""; // why the last background load failed, told instead of "warming" until it is tried again
  let coldUntil = 0;
  let seq = 0;
  let warming = null; // the one warm-up in flight: a second asker joins it
  let lags = 0; // how often the "auto" ear kept a real sentence waiting
  let settling = false; // a background load waits for the sentence in hand to be read

  const engineOf = (payload) =>
    typeof payload.streamEngine === "string" ? payload.streamEngine.trim().toLowerCase() : "";

  /** The engine word, or the refusal for it. */
  function engineCheck(payload) {
    const engine = engineOf(payload);
    if (!engine || engine === "off") return { refusal: refused("off") };
    if (!STREAM_ENGINES.includes(engine)) return { refusal: refused("bad-engine") };
    return { engine };
  }

  /**
   * Loads the streaming model on the live worker without opening a stream (op stream-warm), so the next stream-open is
   * quick. It holds no turn gate and starts no worker. Its own limit is `warmMs`: a miss answers "warming" (a fallback,
   * the worker keeps loading and is neither killed nor counted by the breaker); a reply of "warming" from the worker
   * is the same fallback.
   */
  function warm(payload = {}) {
    const checked = engineCheck(payload);
    if (checked.refusal) return Promise.resolve(checked.refusal);
    if (warming) return warming;
    const providers = cleanStreamProviders(payload.providers);
    const run = (async () => {
      let session = null;
      try {
        session = await getWorker();
      } catch {
        session = null;
      }
      if (!session?.alive) return refused("worker");
      let timer = null;
      const MISS = Symbol("warm-miss");
      const missed = new Promise((resolve) => {
        timer = setTimer(() => resolve(MISS), warmMs);
        if (timer && typeof timer.unref === "function") timer.unref();
      });
      const ask = (extra = {}) =>
        Promise.race([
          guard(() =>
            request(
              session,
              {
                op: "stream-warm",
                streamEngine: checked.engine,
                locale: cleanStreamLocale(payload.locale),
                ...(providers.length ? { providers } : {}),
                ...extra,
              },
              {},
            ),
          ),
          missed,
        ]);
      try {
        let reply = null;
        if (checked.engine === "auto" && auto) {
          // "auto": the hardware rule, then the stored bench or one bench now (the bench is a warm that also measures).
          const verdict = await auto.decide(async (bench) => {
            reply = await ask({ bench });
            return reply === MISS ? { ok: false, reason: "warming" } : reply;
          });
          if (!verdict.on) return refused(autoRefusal(verdict.reason));
        }
        if (reply === null) reply = await ask();
        if (reply === MISS) return refused("warming");
        if (!reply?.ok) return refused(String(reply?.reason || "engine-failed").slice(0, 64));
        ready = session;
        coldReason = "";
        const { op: _op, id: _id, ...rest } = reply;
        return { ...rest, ok: true };
      } catch {
        return refused("worker");
      } finally {
        clearTimer(timer);
      }
    })();
    warming = run.finally(() => {
      warming = null;
    });
    return warming;
  }

  /**
   * The "auto" ear passed its check on a quiet PC and is too slow beside a talk (the reader, the voice and the brain want
   * the same cores): every turn of the first minute came late, each day anew. It is let go, with its memory.
   */
  function letGo(session) {
    auto?.foundSlow?.();
    lags = 0;
    ready = null;
    Promise.resolve()
      .then(() =>
        request(session, { op: "stream-close", unload: true }, { hardMs: STREAM_CLOSE_MS }),
      )
      .catch(() => {});
  }

  /** A feed or a final of this stream took `ms`: the second one that keeps him waiting is the last. */
  function took(stream, ms) {
    if (!stream.gated || ms <= STREAM_LAGS_MS) return;
    lags += 1;
    if (lags < STREAM_LAGS) return;
    if (end(stream)) discard(stream);
    letGo(stream.session);
  }

  /** Load the model beside the turn: nobody waits for it. A load that failed is not tried again for each utterance. */
  function warmSoon(payload) {
    if (warming || settling || now() < coldUntil) return refused(coldReason || "warming");
    settling = true;
    void settle()
      .catch(() => undefined)
      .then(() => {
        settling = false;
        return warm(payload);
      })
      .then((reply) => {
        coldReason = reply.ok || reply.reason === "warming" ? "" : String(reply.reason);
        coldUntil = coldReason ? now() + STREAM_WARM_RETRY_MS : 0;
      });
    return refused("warming");
  }

  function end(stream) {
    if (!stream || current !== stream) return false;
    current = null;
    clearTimer(stream.timer);
    stream.timer = null;
    stream.release();
    return true;
  }

  function arm(stream) {
    clearTimer(stream.timer);
    stream.timer = setTimer(() => {
      if (current === stream) abort();
    }, idleMs);
    if (stream.timer && typeof stream.timer.unref === "function") stream.timer.unref();
  }

  /** Tells the worker to drop the audio, best effort: the stream is over for the renderer either way. */
  function discard(stream) {
    if (!stream.session?.alive) return;
    Promise.resolve()
      .then(() => {
        // A newer stream may hold the same id by now (a retried open): its open already replaced this one in the worker,
        // so a close with the shared id would end the wrong stream.
        if (current && current !== stream && current.id === stream.id) return null;
        return request(
          stream.session,
          { op: "stream-close", streamId: stream.id, finalize: false },
          { hardMs: STREAM_CLOSE_MS },
        );
      })
      .catch(() => {});
  }

  /** Mute, idle, shutdown: finishes the stream without finalizing and frees the gate at once. */
  function abort() {
    const stream = current;
    if (!end(stream)) return false;
    discard(stream);
    return true;
  }

  /** The worker is gone: nothing to tell it. Only that session's stream is dropped when one is named. */
  function drop(session) {
    if (!session || ready === session) ready = null;
    const stream = current;
    if (!stream || (session && stream.session !== session)) return false;
    return end(stream);
  }

  function match(payload) {
    const stream = current;
    if (!stream) return null;
    const asked = typeof payload.streamId === "string" ? payload.streamId : stream.id;
    return asked === stream.id ? stream : null;
  }

  async function open(payload = {}) {
    const checked = engineCheck(payload);
    if (checked.refusal) return checked.refusal;
    const { engine } = checked;
    const providers = cleanStreamProviders(payload.providers);
    const gated = engine === "auto" && auto;
    if (gated && auto.known()) {
      // A verdict this PC already has: no bench, no worker call.
      const verdict = await auto.decide(async () => null);
      if (!verdict.on) return refused(autoRefusal(verdict.reason));
    }
    let session = null;
    try {
      session = await getWorker();
    } catch {
      session = null;
    }
    if (!session?.alive) return refused("worker");
    // A cold model load is minutes on a slow PC and would outlast the open's 25 s limit, which kills the worker: it runs
    // beside the turn (its own limit, no gate held) and the open only ever reuses the loaded model. An "auto" ear with
    // no verdict yet warms first too: the warm runs its bench.
    if ((warmFirst && ready !== session) || (gated && !auto.known()))
      return warmSoon({ ...payload, streamEngine: engine });
    const rawId =
      typeof payload.streamId === "string" ? payload.streamId.replace(/[^\w.:-]/g, "") : "";
    const id = rawId.slice(0, STREAM_ID_CHARS) || `stream-${++seq}`;
    // The same stream asking again (a renderer that lost its reply) starts over; a different one waits for the gate.
    if (current?.id === id) abort();
    const release = gate.tryEnter();
    if (!release) return refused("busy");
    const stream = { id, session, release, timer: null, gated };
    current = stream;
    const hotwords = cleanStreamHotwords(payload.hotwords);
    const ears = cleanStreamEars(payload.ears);
    // The voiceprint never rides the renderer payload: a renderer-sent one is dropped, and main adds its own stored
    // centroid (safeStorage) to the worker request only. A missing or wrong-size one leaves the speaker unknown.
    delete ears.ownerEmbedding;
    try {
      const owner = cleanStreamEars({ ownerEmbedding: await ownerEmbedding() }).ownerEmbedding;
      if (owner) ears.ownerEmbedding = owner;
    } catch {
      /* no voiceprint: the speaker stays unknown */
    }
    let reply;
    const loaded = ready === session;
    const asked = loaded ? (run) => run() : guard;
    try {
      reply = await asked(() =>
        request(
          session,
          {
            op: "stream-open",
            streamId: id,
            streamEngine: engine,
            locale: cleanStreamLocale(payload.locale),
            ...(hotwords.length ? { hotwords } : {}),
            ...(Object.keys(ears).length ? { ears } : {}),
            ...(typeof payload.endpoint === "boolean" ? { endpoint: payload.endpoint } : {}),
            ...(providers.length ? { providers } : {}),
            // The kernel refuses ("cold") instead of loading when it has dropped the model since (its idle unload).
            ...(loaded ? { loadedOnly: true } : {}),
          },
          { hardMs: STREAM_OPEN_MS },
        ),
      );
    } catch {
      end(stream);
      return refused("worker");
    }
    if (current !== stream) {
      // Muted or shut down while the model was loading: the worker may hold a stream nobody wants.
      discard(stream);
      return refused("aborted");
    }
    if (!reply?.ok) {
      end(stream);
      if (reply?.reason === "cold") {
        ready = null;
        return warmSoon({ ...payload, streamEngine: engine });
      }
      // The kernel's own ledger of real sentences says so.
      if (gated && reply?.reason === "too-slow") letGo(session);
      return refused(String(reply?.reason || "engine-failed").slice(0, 64));
    }
    arm(stream);
    const { op: _op, ...rest } = reply;
    return { ...rest, ok: true, streamId: id };
  }

  async function feed(payload = {}) {
    const stream = match(payload);
    if (!stream) return refused("no-stream");
    const pcm = payload.pcm;
    if (typeof pcm !== "string" || !pcm) {
      end(stream);
      discard(stream);
      return refused("bad-audio");
    }
    if (pcm.length > Math.ceil((MAX_FEED_BYTES * 4) / 3) + 8) {
      end(stream);
      discard(stream);
      return refused("too-large");
    }
    let reply;
    const askedAt = now();
    try {
      // A slow feed is a soft miss: the first one closes the stream politely (finalize:false, the renderer falls back to
      // the ordinary transcribe call) and keeps the worker; a second miss in a row, with no stream line between, is a
      // stall and the module stops the child. The no-op onStream is what puts the feed under that stall watch.
      reply = await request(
        stream.session,
        { op: "stream-feed", streamId: stream.id, pcm },
        {
          hardMs: STREAM_FEED_HARD_MS,
          softMs: STREAM_FEED_MS,
          stallMisses: 2,
          onStream: () => {},
          onSlow: ({ misses }) => {
            if (misses === 1 && end(stream)) discard(stream);
          },
        },
      );
    } catch {
      end(stream);
      return refused("worker");
    }
    took(stream, now() - askedAt);
    if (current !== stream) return refused("no-stream");
    if (!reply?.ok) {
      end(stream);
      discard(stream);
      return refused(String(reply?.reason || "engine-failed").slice(0, 64));
    }
    arm(stream);
    const { op: _op, ...rest } = reply;
    return {
      ...rest,
      ok: true,
      streamId: stream.id,
      events: Array.isArray(reply.events) ? reply.events : [],
      text: typeof reply.text === "string" ? reply.text : "",
      committed: typeof reply.committed === "string" ? reply.committed : "",
      audioMs: Number(reply.audioMs) || 0,
      endpoint: reply.endpoint && typeof reply.endpoint === "object" ? reply.endpoint : {},
    };
  }

  async function close(payload = {}) {
    const stream = match(payload);
    if (!stream) return refused("no-stream");
    const finalize = payload.finalize !== false;
    clearTimer(stream.timer);
    stream.timer = null;
    // Audio nobody wants the words of: the turn gate is free at once, so the ordinary decode never waits for this.
    if (!finalize) end(stream);
    const askedAt = now();
    let reply;
    try {
      reply = await request(
        stream.session,
        { op: "stream-close", streamId: stream.id, finalize },
        { hardMs: STREAM_CLOSE_MS },
      );
    } catch {
      end(stream);
      return refused("worker");
    }
    end(stream);
    if (finalize) took(stream, now() - askedAt);
    if (!reply?.ok) return refused(String(reply?.reason || "engine-failed").slice(0, 64));
    const { op: _op, ...rest } = reply;
    return {
      ...rest,
      ok: true,
      streamId: stream.id,
      final: reply.final === true,
      text: typeof reply.text === "string" ? reply.text : "",
      words: Array.isArray(reply.words) ? reply.words : [],
      audioMs: Number(reply.audioMs) || 0,
      rtf: Number(reply.rtf) || 0,
    };
  }

  return { open, warm, feed, close, abort, drop, active: () => current?.id ?? "" };
}

/** The "auto" verdict of this PC (status and Doctor read `streamAuto.view()`). */
const streamAuto = createStreamAuto();
/** A background load begins this long after it was wanted, once the reader has had nothing to do for a moment. */
const STREAM_SETTLE_MS = 8_000;
const STREAM_CALM_MS = 2_000;
const STREAM_SETTLE_MOST_MS = 60_000;

/** The sentence that asked for the streaming ear is spoken, read and out of the way (a minute at the most). */
async function readerCalm(gate = turnGate) {
  const step = 500;
  const pause = (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  await pause(STREAM_SETTLE_MS);
  let calm = 0;
  for (let waited = STREAM_SETTLE_MS; calm < STREAM_CALM_MS; waited += step) {
    if (waited >= STREAM_SETTLE_MOST_MS) return;
    calm = gate.busy() ? 0 : calm + step;
    await pause(step);
  }
}

const streamEar = createStreamEar({
  gate: turnGate,
  settle: () => readerCalm(),
  // The live worker, or nothing: the stream ear never starts one (the ordinary transcribe path does that).
  getWorker: () => (worker?.alive ? worker : null),
  request: (session, payload, limits) =>
    workerRequest(session, payload, limits.hardMs, limits.onStream, limits),
  guard: guardedLoad,
  ownerEmbedding: () => require("./voiceprint.cjs").loadOwnerEmbedding(),
  warmFirst: true,
  auto: streamAuto,
  // Looked up at call time, so a test's fake timers and the real ones both work.
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => clearTimeout(timer),
});
const streamOpen = (payload) => streamEar.open(payload || {});
const streamWarm = (payload) => streamEar.warm(payload || {});
const streamFeed = (payload) => streamEar.feed(payload || {});
const streamClose = (payload) => streamEar.close(payload || {});

/**
 * Why a PC whose speech package is installed is not listening yet, in plain words from what is measured: never an
 * empty reason, so no caller has to guess ("speech recognition is not verified yet") what the ear is waiting for.
 */
function notReadyReason(layers, loading) {
  if (restartNote && !loading) return restartNote;
  if (loading) {
    const seconds = Math.round((loading.elapsedMs || 0) / 1000);
    if (loading.stage === "waiting-slot") {
      return `The speech model is waiting for ${waitingFor || "another model load"} to finish (${seconds} s).`;
    }
    const part = loading.stage === "model" ? "speech model" : "speech engine";
    return loading.slow
      ? `The ${part} is still loading (${seconds} s). The first start on this PC can take a few minutes.`
      : `The ${part} is loading (${seconds} s).`;
  }
  if (layers.worker === "crashed")
    return "The speech worker stopped; it starts again on the next try.";
  if (layers.inference === "failed") return "The speech model could not load.";
  if (layers.worker === "stopped")
    return voiceHold
      ? "The speech worker is not running; it starts again for Auto mode."
      : "The speech worker is not running yet; it starts when listening starts.";
  return "The speech model is not loaded (it unloads when idle); it loads again when listening starts.";
}

/** The status snapshot, with the installed sizes read from the disk once for the whole snapshot (main-thread work). */
function snapshotStatus(args) {
  installedMemo = { value: null };
  try {
    return snapshotStatusNow(args);
  } finally {
    installedMemo = null;
  }
}

function snapshotStatusNow({ localOnly, py, probeReason, pythonPath }) {
  const layers = { ...lastLocalLayers };
  // Still starting after the soft deadline: the stage and seconds, so the caller polls instead of waiting blind.
  const loading = warmTracker.view();
  const localReady = layers.dependency === "ready" && layers.inference === "verified";
  let value;
  if (localReady) {
    value = {
      available: true,
      ready: true,
      engine: "faster-whisper",
      model: layers.model,
      python: pythonPath,
      dependency: layers.dependency,
      worker: layers.worker,
      inference: layers.inference,
      loadCount: layers.loadCount,
      reason: null,
    };
  } else if (layers.dependency === "ready") {
    value = {
      available: true,
      ready: false,
      engine: "faster-whisper",
      model: layers.model,
      python: pythonPath,
      dependency: layers.dependency,
      worker: layers.worker,
      inference: layers.inference,
      loadCount: layers.loadCount,
      reason: layers.reason || notReadyReason(layers, loading),
    };
  } else {
    value = {
      available: false,
      ready: false,
      engine: "faster-whisper",
      python: pythonPath,
      dependency: layers.dependency,
      worker: layers.worker,
      inference: layers.inference,
      loadCount: layers.loadCount,
      reason:
        layers.reason ||
        probeReason ||
        (layers.dependency === "unknown"
          ? loading
            ? notReadyReason(layers, loading)
            : "Checking the speech engine on this PC."
          : "The FRIDAY Ear speech engine is not installed yet."),
    };
  }
  if (loading && !value.ready) value.loading = loading;
  value.moonshineReady = Boolean(layers.moonshineReady);
  value.windowsSpeech = Boolean(layers.windowsSpeech);
  value.cudaRuntimeReady = Boolean(layers.cudaRuntimeReady);
  if (layers.worker === "crashed" && layers.exitCause) value.exitCause = layers.exitCause;
  const blocked = cudaBlocked();
  if (blocked) value.cudaBlocked = blocked;
  value.ownEars = lastOwnEars;
  value.streamAuto = streamAuto.view();
  if (typeof lastHinglishEar.ready === "boolean")
    value.hinglishEarTrelisReady = lastHinglishEar.ready;
  if (lastHinglishEar.skipped) value.hinglishEarSkipped = lastHinglishEar.skipped;
  value.cache = worker?.alive ? lastWorkerCache : null;
  // Windows speech may be served online: while Local mode or privacy mode forbids that it is not a rung, and says why.
  const windowsRefused = value.windowsSpeech ? onlineSpeechForbidden() : "";
  if (windowsRefused) value.windowsSpeechBlocked = windowsRefused;
  if (!value.available && (value.moonshineReady || (value.windowsSpeech && !windowsRefused))) {
    const rung = value.moonshineReady ? "moonshine" : "windows-speech";
    // The FRIDAY Ear is installed and only checking or loading: it stays the engine, and the rung is named as the
    // fallback that hears meanwhile (the owner's "engine windows-speech" while the real ear loaded). Only a speech
    // engine that is really missing hands the engine name to the rung.
    if (layers.dependency !== "missing" && installedNow().length > 0) {
      value.fallback = rung;
    } else {
      value.available = true;
      value.ready = false;
      value.engine = rung;
      if (!value.moonshineReady) value.engineLabel = WINDOWS_SPEECH_ONLINE_LABEL;
    }
  }
  Object.assign(value, earFacts(value, layers, loading));
  // The cloud ear as the status of this PC: the local ear stays the safety net (`localReady`).
  const withCloudEar = (engine) => ({
    ...value,
    available: true,
    ready: true,
    engine: `cloud:${engine.id}`,
    model: engine.model,
    reason: value.reason,
    localReady: value.available === true,
    moonshineReady: Boolean(layers.moonshineReady),
    windowsSpeech: Boolean(layers.windowsSpeech),
  });
  if (!value.available && !localOnly) {
    const engine = cloudEngine();
    // A connected key is not consent: the cloud-voice gate must also say yes (consent, provider, privacy, billing).
    if (engine && cloudUsable(engine)) value = withCloudEar(engine);
  } else if (value.available && !localOnly && currentMode() === "cloud") {
    // Cloud mode: an allowed cloud lane is the first choice even while the local ear is ready; the local ear stays
    // the safety net (transcribeNow falls back to it when the cloud call fails). Auto and Hybrid use the cloud only
    // as the fallback of a missing local ear, Hybrid also for a hard clip (see hybridUpgrade).
    const engine = cloudEngine();
    if (engine && cloudUsable(engine)) value = withCloudEar(engine);
  }
  if (py && !pythonPath) value.python = py[0];
  // Nothing in the status that reaches the renderer names a folder of this PC.
  if (typeof value.reason === "string") value.reason = scrubPaths(value.reason);
  if (typeof value.python === "string") value.python = scrubPaths(value.python);
  return value;
}

/** The warm stage words of electron/stt-warm.cjs as the status contract's stages. */
const STAGE_OF_WARM = {
  engine: "starting",
  "waiting-slot": "waiting-slot",
  model: "loading",
  warming: "warming",
  [ADOPTION_STAGE]: "loading",
};

/**
 * The named facts of the ear for the status line and diagnostics: the model, the device it runs on and its precision,
 * the stage and its seconds, what a load waits for, the CUDA block, a stand-in size and the plan. The device is the one
 * the last load reported; before a load it is the device the worker is planned on ("unknown" with no plan).
 */
function earFacts(value, layers, loading) {
  const worker = getVoiceWorker().status();
  let stage;
  if (value.ready === true && layers.inference === "verified") stage = "ready";
  else if (loading) stage = STAGE_OF_WARM[loading.stage] || "loading";
  else if (worker.state === "starting") stage = "starting";
  else if (layers.worker === "crashed" || layers.inference === "failed") stage = "failed";
  else stage = "resting";
  const planned = plannedDevice();
  const loadedDevice =
    worker.state === "cold" || worker.state === "stopped" ? "" : lastLoadStages?.device;
  const device = loadedDevice || (planned === "auto" ? "unknown" : planned);
  const seconds = loading
    ? Math.round((Number(loading.stageElapsedMs ?? loading.elapsedMs) || 0) / 1000)
    : 0;
  loadPersistedPlan();
  return {
    model: value.model || layers.model || planSizeNow() || nextModelLabel(),
    device,
    computeType: (loadedDevice && lastLoadStages?.computeType) || "",
    stage,
    stageSeconds: seconds,
    ...(stage === "waiting-slot" && waitingFor ? { waitingFor } : {}),
    cudaBlock: cudaBlockInfo(),
    substitute: sizeSubstitute(),
    planned: speechPlan
      ? { device: speechPlan.planned === "cuda" ? "cuda" : "cpu", size: speechPlan.size || "" }
      : null,
    ...(lastLoadStages ? { loadStages: { ...lastLoadStages } } : {}),
    ...(restartNote ? { restarting: restartNote } : {}),
  };
}

/**
 * What a live worker says about itself, read without ever standing in a turn's way. The module's cached status and
 * lastLocalLayers (the model this file loaded) answer by themselves; the worker is asked for its cache rows only
 * when it is idle (not busy, no turn at the gate, no stream open). A ping queued behind a decode used to miss its
 * 15 s deadline and kill the healthy worker; now a missed ping proves nothing and changes nothing.
 */
async function refreshFromWorker() {
  const session = worker;
  const view = getVoiceWorker().status();
  lastLocalLayers.worker = "ready";
  if (view.state !== "ready" || turnGate.busy() || streamEar.active()) return;
  try {
    const ping = await workerRequest(session, { op: "status" }, 60000);
    copyLadder(ping);
    noteWorkerCache(ping);
    lastLocalLayers.dependency =
      ping?.dependency === "ready" || ping?.available ? "ready" : "missing";
    lastLocalLayers.inference =
      ping?.inference === "verified" || ping?.modelLoaded ? "verified" : "unverified";
    // The kernel dropped its model (idle unload): the next start must load again, not call this worker resident.
    if (ping?.modelLoaded === false) session.loaded = false;
    lastLocalLayers.loadCount = ping?.loadCount || lastLocalLayers.loadCount;
    lastLocalLayers.model = ping?.model || lastLocalLayers.model;
    lastLocalLayers.reason = ping?.error ? scrubPaths(ping.error) : null;
  } catch {
    /* the module's own view above is the health check */
  }
}

/** Can FRIDAY transcribe on this machine right now? Cached — this may spawn. */
/**
 * The boot-safe fallback ear (whisper.cpp with ggml-base, bundled in the EXE): its status when its files are on disk,
 * else null. It hears when there is no Python at all, and also when Python is there but the speech engine is not
 * (faster-whisper or numpy missing, or the kernel itself cannot start), so a broken runtime still leaves an ear.
 */
function whisperCppStatus(localOnly, reason = "") {
  const whisperApi = require("./whisper-cpp.cjs");
  const layout = require("./runtime-layout.cjs");
  const runtimeRoot = paths.hasRoot() ? paths.dir("runtime") : "";
  const packRoots = layout.resourceRoots({
    resourcesPath: process.resourcesPath,
    devRoot: path.join(__dirname, ".."),
    execPath: process.execPath,
  });
  if (
    runtimeRoot &&
    (layout.findPack("whisper-cpp", packRoots) || layout.findPack("ggml-base", packRoots))
  ) {
    try {
      require("./bundled-runtime.cjs").materialise({
        resourcesRoots: packRoots,
        runtimeRoot,
        ids: ["whisper-cpp", "ggml-base"],
        prove: false,
      });
    } catch {
      /* a missing pack stays a missing engine */
    }
  }
  const whisper = whisperApi.locateFrom([runtimeRoot, paths.root(), process.resourcesPath]);
  if (whisper) {
    const value = {
      available: true,
      ready: false,
      engine: "whisper.cpp",
      model: "base",
      python: null,
      dependency: "ready",
      worker: "stopped",
      inference: "unverified",
      loadCount: 0,
      reason: reason
        ? `The speech engine in Python cannot run (${String(reason).slice(0, 160)}), so the FRIDAY Ear fallback (whisper.cpp, base) hears instead until Fix voice repairs it.`
        : "The FRIDAY Ear fallback is on disk. Listening still needs a wav capture; this build does not mark it ready.",
    };
    if (!localOnly) cachedStatus = { at: Date.now(), value, lanes: laneStateKey() };
    return value;
  }
  return null;
}

async function status(force = false, options = {}) {
  // This PC only, unless the caller says otherwise in so many words (fail closed). Voice mode Local says it too.
  const mode = currentMode();
  if (mode !== lastRouteSeen) {
    lastRouteSeen = mode;
    cachedStatus = null;
  }
  if (mode === "local") options = { ...options, localOnly: true };
  const localOnly = options?.localOnly !== false;
  const warm = Boolean(options?.warm);
  if (
    cachedStatus &&
    !force &&
    !warm &&
    Date.now() - cachedStatus.at < 60000 &&
    cachedStatus.lanes === laneStateKey() &&
    (!localOnly || cachedStatus.value.engine === "faster-whisper")
  )
    return cachedStatus.value;

  const py = await python();
  if (!py) {
    const fallback = whisperCppStatus(localOnly);
    if (fallback) return fallback;
    lastLocalLayers = {
      dependency: "missing",
      worker: worker?.alive ? lastLocalLayers.worker : "stopped",
      inference: "unverified",
      loadCount: lastLocalLayers.loadCount || 0,
      model: nextModelLabel(),
      reason: require("./voice-install.cjs").explain("no-python"),
      moonshineReady: false,
      windowsSpeech: false,
      cudaRuntimeReady: false,
    };
    const value = snapshotStatus({ localOnly, py: null, pythonPath: null });
    if (!localOnly) cachedStatus = { at: Date.now(), value, lanes: laneStateKey() };
    return value;
  }

  if (warm) {
    // The run itself records a failure in the layers; the caller waits at most the soft deadline and then polls.
    await warmTracker.run(async () => {
      try {
        const voiceInstall = require("./voice-install.cjs");
        // The plan first (persisted: at once; live: at most PLAN_WAIT_MS), so Auto never names a size the plan rules out.
        await awaitSpeechPlan();
        const boot = voiceInstall.bootModel({ requested: "auto", ...cachedSizes() });
        await ensureWorker(boot.model);
      } catch (error) {
        const voiceInstall = require("./voice-install.cjs");
        const message = String(error?.message || error);
        lastLocalLayers.reason = scrubPaths(voiceInstall.classifyDownloadError(message).line);
        // Only a missing speech package makes the engine "missing"; a slow or failed load keeps what is known.
        if (/No module named ['"]?faster_whisper/i.test(message)) {
          lastLocalLayers.dependency = "missing";
        }
        if (lastLocalLayers.inference !== "verified") lastLocalLayers.inference = "failed";
      }
    });
  } else if (worker?.alive) {
    await refreshFromWorker();
  } else if (getVoiceWorker().status().state === "starting" || warmTracker.active()) {
    // Loading: the layers are what the start leaves behind. No probe process and no ping queued behind the load.
  } else {
    const probe = await run(py[0], [...py[1], scriptPath(), "--probe"], 30000);
    const parsed = parse(probe.stdout);
    copyLadder(parsed);
    if (probe.timedOut && !parsed) {
      // A slow check (a cold Python, an antivirus scan) proves nothing: unknown, said plainly, asked again in the
      // background with the first start's 90 s budget.
      lastLocalLayers.dependency = "unknown";
      lastLocalLayers.reason = "The speech check timed out; trying again.";
      lastLocalLayers.worker = "stopped";
      lastLocalLayers.inference = "unverified";
      probeAgainSoon(py);
    } else if (parsed?.ok && parsed.dependency !== "missing" && parsed.available !== false) {
      lastLocalLayers.dependency = "ready";
      lastLocalLayers.reason = null;
      // A probe has no model open: the label is the size Auto will load (the plan's, or the installed one that
      // stands for it), never the "small" placeholder of a size that is not on disk.
      lastLocalLayers.model = (parsed.modelLoaded === true && parsed.model) || nextModelLabel();
    } else {
      lastLocalLayers.dependency = "missing";
      lastLocalLayers.reason = scrubPaths(
        parsed?.error ||
          (probe.stderr || "The FRIDAY Ear speech engine is not installed yet.").slice(-400),
      );
    }
    lastLocalLayers.worker = "stopped";
    lastLocalLayers.inference = "unverified";
    // Python is there but its speech engine is not (or the kernel cannot start): the bundled fallback ear hears, unless
    // a ladder rung of the kernel itself (moonshine, Windows speech) already serves.
    if (
      lastLocalLayers.dependency === "missing" &&
      !lastLocalLayers.moonshineReady &&
      !lastLocalLayers.windowsSpeech
    ) {
      const fallback = whisperCppStatus(localOnly, lastLocalLayers.reason);
      if (fallback) return fallback;
    }
  }

  const value = snapshotStatus({ localOnly, py, pythonPath: py[0] });
  if (!localOnly) cachedStatus = { at: Date.now(), value, lanes: laneStateKey() };
  return value;
}

/**
 * The ear's named facts now (engine, model, device, stage and its seconds, the card block, a stand-in size, the plan),
 * from what the last status, load and warm left behind: no probe process, no ping, no load. The Auto strip's named
 * status line polls this while it is on screen, so watching the ear never costs the ear anything.
 */
function earFactsNow() {
  return snapshotStatus({ localOnly: true, py: null, pythonPath: null });
}

/** One background re-check after a probe timed out, with the first start's budget (single flight). */
let probeRetry = null;
function probeAgainSoon(py) {
  if (probeRetry) return probeRetry;
  probeRetry = run(py[0], [...py[1], scriptPath(), "--probe"], INIT_FIRST_MS)
    .then((probe) => {
      const parsed = parse(probe.stdout);
      // A worker that started meanwhile answers for itself.
      if (worker?.alive || lastLocalLayers.dependency !== "unknown") return;
      copyLadder(parsed);
      if (parsed?.ok && parsed.dependency !== "missing" && parsed.available !== false) {
        lastLocalLayers.dependency = "ready";
        lastLocalLayers.reason = null;
        lastLocalLayers.model = nextModelLabel();
      } else if (parsed) {
        lastLocalLayers.dependency = "missing";
        lastLocalLayers.reason = scrubPaths(
          parsed.error || "The FRIDAY Ear speech engine is not installed yet.",
        );
      } else {
        lastLocalLayers.reason = "The speech check timed out again; it is asked on the next start.";
      }
      cachedStatus = null;
    })
    .catch(() => undefined)
    .finally(() => {
      probeRetry = null;
    });
  return probeRetry;
}

/** How long a CUDA answer of the light probe stands within a run (a repair of the libraries asks again: clearCudaBlock). */
const CUDA_PROBE_TTL_MS = 10 * 60 * 1000;
let cudaProbe = { job: null, at: 0, value: null };

/**
 * The status the CUDA verdict reads. A worker started on the card answers for itself; otherwise the kernel's light
 * probe (`stt.py --cuda-probe`) runs with FRIDAY_STT_CUDA=1, the same question setup asks (scripts/prefetch-models.cjs
 * askCudaVerdict), because kernel/stt.py cuda_runtime_ready answers false to anyone who did not ask for the card. A
 * worker started on the CPU plan is never asked: its "false" would only repeat the plan it was started with.
 */
async function cudaStatus() {
  if (worker?.alive && spawnedDevice === "cuda") return status(false);
  if (cudaProbe.value !== null && Date.now() - cudaProbe.at < CUDA_PROBE_TTL_MS)
    return { cudaRuntimeReady: cudaProbe.value };
  if (!cudaProbe.job) {
    cudaProbe.job = (async () => {
      const py = await python();
      if (!py) return null;
      const out = await run(py[0], [...py[1], scriptPath(), "--cuda-probe"], 30000, {
        FRIDAY_STT_CUDA: "1",
      });
      const parsed = parse(out.stdout);
      if (typeof parsed?.cudaRuntimeReady === "boolean") {
        cudaProbe.value = parsed.cudaRuntimeReady;
        cudaProbe.at = Date.now();
        lastLocalLayers.cudaRuntimeReady = parsed.cudaRuntimeReady;
      }
      return parsed;
    })().finally(() => {
      cudaProbe.job = null;
    });
  }
  return cudaProbe.job;
}

/**
 * The kernel's own CUDA verdict for the voice budget: true only when the speech kernel found cuBLAS 12 and cuDNN 9 (and
 * the card was asked for). Read from a worker on the card, or from the light probe that asks for the card; it never
 * starts a worker. Slow, failed or unknown is false, or `unknown` when the caller passes it (`null`: main then lets
 * setup's fresh GPU proof decide, voice-weights probeHardware). A CUDA load that ended the worker is false.
 */
async function cudaRuntimeVerdict({
  statusFn = cudaStatus,
  // Under the 30 s quick IPC budget of voice:budget (electron/ipc-budget-table.cjs) with room for the rest of the read;
  // the probe itself runs on to its own 30 s and caches a late answer for the next read (cudaStatus).
  timeoutMs = 15_000,
  unknown = false,
} = {}) {
  if (cudaBlocked()) return false;
  let timer = null;
  try {
    const value = await Promise.race([
      Promise.resolve().then(() => statusFn(false)),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    if (typeof value?.cudaRuntimeReady === "boolean") return value.cudaRuntimeReady;
    return unknown;
  } catch {
    return unknown;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const PACKAGE_FLOOR = { "faster-whisper": "1.2.1", av: "18.1.1" };

/** Versions of the two speech packages in this interpreter, and the newest faster-whisper on PyPI (read only, 4 s). */
async function probePackages(py) {
  const voiceInstall = require("./voice-install.cjs");
  const code =
    "import json, importlib.metadata as m\n" +
    "o = {}\n" +
    "for n in ('faster-whisper', 'av'):\n" +
    "    try:\n        o[n] = m.version(n)\n" +
    "    except Exception:\n        o[n] = None\n" +
    "print(json.dumps(o))";
  const out = await run(py[0], [...py[1], "-c", code], 30000);
  let versions = {};
  try {
    versions = JSON.parse(
      String(out.stdout || "")
        .trim()
        .split(/\r?\n/)
        .pop() || "{}",
    );
  } catch {
    versions = {};
  }
  const fw = versions["faster-whisper"] || null;
  const av = versions.av || null;
  const satisfied = Boolean(
    fw &&
    av &&
    voiceInstall.versionAtLeast(fw, PACKAGE_FLOOR["faster-whisper"]) &&
    voiceInstall.versionAtLeast(av, PACKAGE_FLOOR.av),
  );
  let latest = null;
  try {
    const bounded = boundedInit({}, 4000);
    try {
      const res = await fetchCompat("https://pypi.org/pypi/faster-whisper/json", bounded.init);
      const body = res.ok ? await res.json() : null;
      latest = String(body?.info?.version || "") || null;
    } finally {
      bounded.clear();
    }
  } catch {
    latest = null; // offline: the installed engine is still used
  }
  return {
    versions: { "faster-whisper": fw, av },
    satisfied,
    latest,
    updateAvailable: Boolean(fw && latest && !voiceInstall.versionAtLeast(fw, latest)),
  };
}

/**
 * The repair of the speech weights: the size the owner chose (or Auto's pick) is made ready, awaited, with real progress
 * through the same sink as every other speech download. A size that is on disk and whole needs no download. Never throws.
 */
async function repairWeights(size, onEvent, signal) {
  try {
    const voiceInstall = require("./voice-install.cjs");
    // Auto repairs the size the plan of this PC names, or the installed size that stands for it: a size on disk is made
    // whole (no download), and a smaller size is never fetched while a fitting one is installed.
    if (!MODELS.includes(size)) await awaitSpeechPlan();
    const wanted = MODELS.includes(size)
      ? size
      : voiceInstall.bootModel({ requested: "auto", ...cachedSizes() }).model;
    noteSizeAsked(wanted);
    const bytes = downloadReporter(wanted, `Downloading speech model ${wanted}`);
    // Byte progress goes to the speech sink; a per-file note (`event.file`) also goes to the caller's own line.
    const report = (event) => {
      bytes(event);
      if (event?.file) onEvent?.(event);
    };
    const prepared = await prepareWeights(wanted, report, signal);
    if (!prepared.ok) {
      reportProgress({
        stage: "failed",
        model: wanted,
        status: `Speech model ${wanted} did not download`,
        progress: null,
        error: scrubPaths(String(prepared.error || "").slice(0, 200)),
      });
      return {
        ok: false,
        size: wanted,
        error: scrubPaths(prepared.error || "the speech weights did not download"),
      };
    }
    reportProgress({
      stage: "ready",
      model: wanted,
      status: `Speech model ${wanted} is ready`,
      progress: 100,
    });
    return { ok: true, size: wanted, downloaded: prepared.downloaded !== false };
  } catch (error) {
    return { ok: false, size: "", error: scrubPaths(error?.message || error) };
  }
}

/** Install the transcriber into the same interpreter Install Manager uses. */
async function install(options = {}) {
  if (installing) return installing;
  installing = (async () => {
    const voiceInstall = require("./voice-install.cjs");
    let py = await python();
    if (!py) {
      const { ensureManagedPython } = require("./toolchain.cjs");
      const managed = await ensureManagedPython();
      if (managed?.exe) py = [managed.exe, managed.prefix || []];
    }
    if (!py) {
      return { ok: false, cause: "no-python", error: voiceInstall.explain("no-python") };
    }
    const pip = await run(py[0], [...py[1], "-m", "pip", "--version"], 20000);
    if (!pip.ok) {
      const cause =
        voiceInstall.classifyInstallLog(pip.stderr) === "unknown"
          ? "no-pip"
          : voiceInstall.classifyInstallLog(pip.stderr);
      return { ok: false, cause, error: scrubPaths(voiceInstall.explain(cause, pip.stderr)) };
    }
    // Look first: a package that is already there and in range is not installed again, and a Fix voice
    // press on a working engine no longer runs pip. The newest release is only read, never forced.
    const found = await probePackages(py);
    const needed = options.upgrade || !found.satisfied;
    reportProgress({
      stage: "check",
      status: found.satisfied
        ? `Speech engine is installed (FRIDAY Ear ${found.versions["faster-whisper"]})`
        : "Speech engine needs an install",
      progress: null,
      versions: found.versions,
      latest: found.latest,
      updateAvailable: found.updateAvailable,
    });
    const result = needed
      ? await (async () => {
          reportProgress({
            stage: "install",
            status: "Installing the speech engine",
            progress: null,
          });
          // faster-whisper declares the CPU onnxruntime wheel: with a GPU build installed it is kept out, and put back
          // if it lands beside it anyway (electron/kernel-deps.cjs, the guard every pip road shares).
          const pipRun = (exe, args, opts = {}) =>
            run(exe, args, opts.timeoutMs || 600000).then((r) => ({
              code: r.ok ? 0 : 1,
              stdout: r.stdout,
              out: `${r.stdout}${r.stderr}`,
            }));
          return require("./kernel-deps.cjs").withGpuOnnxRuntimeKept({
            python: py,
            args: ["--upgrade", "faster-whisper>=1.2.1", "av>=18.1.1"],
            install: (args) => run(py[0], [...py[1], "-m", "pip", "install", ...args], 600000),
            root: paths.root() || "",
            capture: pipRun,
            run: pipRun,
            what: "the speech engine",
            nothingResult: { ok: true, stdout: "", stderr: "" },
          });
        })()
      : { ok: true, stdout: "", stderr: "" };
    if (!result.ok) {
      const cause = voiceInstall.classifyInstallLog(`${result.stderr} ${result.stdout}`);
      return { ok: false, cause, error: scrubPaths(voiceInstall.explain(cause, result.stderr)) };
    }
    const imported = await run(py[0], [...py[1], "-c", "import faster_whisper"], 60000);
    if (!imported.ok) {
      return {
        ok: false,
        cause: "import-failed",
        error: scrubPaths(voiceInstall.explain("import-failed", imported.stderr)),
      };
    }
    cachedStatus = null;
    lastLocalLayers.dependency = "ready";
    // A repaired engine gives the card one more try: a CUDA load that ended the worker before is asked again (and moves
    // speech back to the CPU at once if it ends it again). A voice repair whose CUDA library repair failed keeps the
    // block (`keepCudaBlock`, electron/voice-repair.cjs): the same libraries would end the worker the same way.
    if (options.keepCudaBlock !== true) clearCudaBlock();
    const now = await status(true, { warm: true, localOnly: true });
    return now.ready
      ? {
          ok: true,
          model: now.model,
          skippedInstall: !needed,
          versions: found.versions,
          latest: found.latest,
          updateAvailable: found.updateAvailable,
        }
      : {
          ok: false,
          cause: "import-failed",
          error: scrubPaths(voiceInstall.explain("import-failed", now.reason)),
        };
  })().finally(() => {
    installing = null;
  });
  return installing;
}

/**
 * The owner's decoding settings, sent to the worker only when set: `hotwords` (the owner's dictionary, never empty)
 * and `multilingual` (the opt-in language check on every phrase). Nothing is sent otherwise, so listening is as before.
 */
function decodeExtras(req) {
  const hotwords = String(req.hotwords || "")
    .trim()
    .slice(0, 200);
  const earPick = cleanEarPick(req.earPick ?? req.ear_pick);
  const denoise = cleanDenoiseAsk(req.denoise);
  return {
    // The listening plan's clean-up for this turn, clamped here again: "off" or an engine the worker can run. Nothing
    // (an older caller) leaves the worker's earlier behaviour. The final reader obeys it; it no longer always cleans.
    ...(denoise ? { denoise } : {}),
    ...(hotwords ? { hotwords } : {}),
    // The owner's manual ear for this turn's language (Settings, Voice, Engines (manual)): an id the kernel knows, or
    // nothing (Auto). The kernel orders its own local ears with it and says whether it could; an unknown id changes nothing.
    ...(earPick ? { ear_pick: earPick } : {}),
    ...ownEarFields(req),
    // The worker's own Windows-speech fallback may be served online: it stays off while Local or privacy mode is on.
    ...(onlineSpeechForbidden() ? { no_online_speech: true } : {}),
    ...(req.multilingual === true ? { multilingual: true } : {}),
    // The streaming ear's own final, in English letters: the Hindi ear looks at the same audio before it stands.
    ...(typeof req.streamText === "string" && req.streamText.trim()
      ? { stream_text: req.streamText.trim().slice(0, 2000) }
      : {}),
    // The owner's Hinglish script (Settings, Voice): "roman" keeps a mixed turn off the Devanagari Hindi ear. Only
    // the two known values are passed on.
    ...(req.script === "roman" || req.script === "devanagari" ? { script: req.script } : {}),
    // A caller that knows the language (the hearing self-test reads English) locks the decode: "en" or "hi" only.
    ...(req.lock === "en" || req.lock === "hi" ? { lock: req.lock } : {}),
    // The opt-in Hinglish ear: only the one named engine is passed on; anything else sends nothing.
    ...(req.hinglishEar === "trelis" ? { hinglishEar: "trelis" } : {}),
    // A provisional pass is a not-final read of the audio so far: the worker never counts or records it, and it
    // alone can be cancelled by the utterance id it carries.
    ...(req.provisional === true ? { provisional: true } : {}),
    ...(req.provisional === true && cleanUtteranceId(req.utteranceId)
      ? { utteranceId: cleanUtteranceId(req.utteranceId) }
      : {}),
    // A live pass (live words) is a provisional read that wants timed words from the lean path of the worker.
    ...(req.provisional === true && req.livePass === true ? { live: true } : {}),
  };
}

/** The clean-up a transcribe request names, from the same list as stream-open: "off", "gtcrn" or "dpdfnet2", else "" (nothing asked). A stored `rnnoise` is `gtcrn`. */
function cleanDenoiseAsk(value) {
  const word = typeof value === "string" ? value.trim().toLowerCase() : "";
  const named = word === "rnnoise" ? "gtcrn" : word;
  return EARS_ENUMS.denoise.includes(named) ? named : "";
}

/** An ear id shaped like a registry id (lower case, digits, dot, dash, underscore; 64 at most), or "". */
function cleanEarPick(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(text) && text !== "auto" ? text : "";
}

/** The kernel's account of a manual ear pick, trimmed to plain bounded values; null when the reply carries none. */
function cleanEarPickReply(raw) {
  if (!raw || typeof raw !== "object") return null;
  const asked = cleanEarPick(raw.asked);
  if (!asked) return null;
  return {
    asked,
    heardBy: String(raw.heardBy || "").slice(0, 60),
    honoured: raw.honoured === true,
    note: scrubPaths(String(raw.note || "")).slice(0, 240),
  };
}

/** What an early read answers on an engine that is not the local speech worker; live words then read the plain way. */
const EARLY_READ_UNSUPPORTED = {
  error: "Early reads need the local speech worker.",
  unsupportedEngine: true,
};

const LIVE_MAX_WORDS = 400;
const LIVE_MAX_SEGMENTS = 64;
const finite = (n) => typeof n === "number" && Number.isFinite(n);

/** The timed words and segments of a live pass, kept only when well formed and bounded; nothing for any other reply. */
function liveReplyFields(parsed) {
  if (!parsed || !Array.isArray(parsed.words)) return {};
  const words = [];
  for (const w of parsed.words) {
    if (words.length >= LIVE_MAX_WORDS) break;
    const text = typeof w?.text === "string" ? w.text.trim().slice(0, 64) : "";
    if (text && finite(w.start) && finite(w.end)) words.push({ text, start: w.start, end: w.end });
  }
  const segments = (Array.isArray(parsed.segments) ? parsed.segments : [])
    .filter((g) => finite(g?.start) && finite(g?.end))
    .slice(0, LIVE_MAX_SEGMENTS)
    .map((g) => ({ start: g.start, end: g.end }));
  return { words, segments };
}

/**
 * The model name a live pass reads with: the one the worker already holds (a guess never loads or switches a model),
 * or "" when this is not a live pass or no worker is loaded.
 */
function liveModel(req, session) {
  if (req?.provisional !== true || req.livePass !== true) return "";
  return session?.alive && session.loaded && session.modelName ? String(session.modelName) : "";
}

/** A plain token (letters, digits, dot, dash, underscore, colon; 64 at most) or empty: it is written to the worker. */
function cleanUtteranceId(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9._:-]{1,64}$/.test(text) ? text : "";
}

/** Provisional decodes in flight, by utterance id ("" for one without a clean id). A cancel marks the entry. */
const provisionals = new Map();

/**
 * Run one provisional decode: it never waits for the gate (a final decode owns the worker, or it is not wanted), a
 * cancel makes its answer "cancelled" whatever the worker returned, and the text of a cancelled one is never given
 * back. `run` is the decode itself (injected so a test needs no worker).
 */
async function runProvisional(req, run, gate = turnGate) {
  const release = gate.tryEnter();
  if (!release) {
    return { ok: false, reason: "busy", error: "A transcription is already running." };
  }
  const key = cleanUtteranceId(req.utteranceId);
  const entry = { cancelled: false };
  provisionals.set(key, entry);
  try {
    const result = await run(req);
    if (entry.cancelled || result?.reason === "cancelled") {
      return {
        ok: false,
        reason: "cancelled",
        cancelled: true,
        final: false,
        ...(key ? { utteranceId: key } : {}),
      };
    }
    return provisionalReply(req, result);
  } finally {
    if (provisionals.get(key) === entry) provisionals.delete(key);
    release();
  }
}

/**
 * Cancel a provisional decode (this utterance, or every one when the id is empty). It does not enter the gate and
 * does not wait for the decode: it marks the entry and sends one cancel op to the worker, which reads its input on its
 * own thread and answers it at once. The worker is not stopped for a cancel.
 */
function cancelTranscribe(req = {}, session = worker) {
  const key = cleanUtteranceId(req.utteranceId);
  let flagged = 0;
  for (const [id, entry] of provisionals) {
    if (key && id !== key) continue;
    entry.cancelled = true;
    flagged += 1;
  }
  let signalled = false;
  if (flagged > 0 && session?.alive) {
    // The kernel reads its input on its own thread and answers a cancel at once, whatever the decode is doing. The
    // request is written before this call returns; a missing answer is dropped, the decode is flagged anyway.
    signalled = true;
    workerRequest(session, { op: "cancel", utteranceId: key }, 30000).catch(() => {});
  }
  return { ok: true, cancelled: flagged > 0, signalled };
}

/** The not-final marker a provisional answer carries (the same text fields, plus final:false and the utterance). */
function provisionalReply(req, result) {
  if (req.provisional !== true || !result?.ok) return result;
  const utteranceId = String(req.utteranceId || "")
    .trim()
    .slice(0, 64);
  const heard = Number(result.audio?.durationMs ?? 0);
  return {
    ...result,
    final: false,
    audioMs: Number.isFinite(heard) && heard > 0 ? Math.round(heard) : 0,
    ...(utteranceId ? { utteranceId } : {}),
  };
}

/**
 * Transcribe one utterance.
 * @param {{ audioBase64?: string, audioBytes?: Uint8Array, mime?: string, language?: string, model?: string, initialPrompt?: string, hotwords?: string, multilingual?: boolean, localOnly?: boolean, provisional?: boolean, utteranceId?: string }} req
 */
async function transcribe(req = {}, onPartial) {
  const refusal = refuseUnsafeAudio(req, MAX_TRANSCRIBE_BYTES);
  if (refusal) return refusal;
  if (req.provisional === true) {
    // Only a worker that is already up and loaded reads speculatively: a cold start is never paid for a guess.
    return runProvisional(req, (r) =>
      worker?.alive && worker.loaded
        ? transcribeNow(r, onPartial)
        : { ok: false, reason: "not-ready", error: "The speech worker is not loaded yet." },
    );
  }
  const release = await turnGate.enter();
  if (!release) {
    return { ok: false, reason: "busy", error: "A transcription is already running." };
  }
  try {
    return await transcribeNow(req, onPartial);
  } finally {
    release();
  }
}

/** The size of the audio a request carries, from its length alone: nothing is decoded or written to find it out. */
function audioSizeOf(req = {}) {
  const raw = req.audioBytes;
  if (raw && (raw.length || raw.byteLength)) return raw.byteLength ?? raw.length;
  const text = String(req.audioBase64 || "");
  const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((text.length * 3) / 4) - pad);
}

/** Main never reads a path the renderer names, and never takes more audio than a spoken turn is worth. */
function refuseUnsafeAudio(req, cap) {
  if (req.path !== undefined && req.path !== null && req.path !== "") {
    return {
      ok: false,
      reason: "path-not-allowed",
      error: "Audio is sent as bytes only; a file path is not accepted.",
    };
  }
  if (audioSizeOf(req) > cap) {
    return {
      ok: false,
      reason: "audio-too-large",
      error: "That audio is too long to transcribe in one piece.",
    };
  }
  return null;
}

/**
 * Hybrid mode: this PC's ear answered first; when it was not sure (no text with no known reason, or its own score is
 * low) an allowed cloud lane is asked for a second reading of the same clip. Never for silence, never when voice mode
 * is not Hybrid, never when the clip is local-only, and never when the local text is SENSITIVE (the privacy firewall:
 * that audio does not leave this PC). A cloud answer with text replaces the local one; anything else keeps it.
 */
async function hybridUpgrade(req, heard, file, asLocalOnly) {
  if (asLocalOnly || currentMode() !== "hybrid" || req.provisional === true) return heard;
  const voiceMode = require("./voice-mode.cjs");
  if (!voiceMode.isHardClip(heard)) return heard;
  try {
    if (
      require("./privacy-firewall.cjs").classify(String(heard.text || "")).level === "sensitive"
    ) {
      // Shown, not silent: the answer says it stayed on this PC and why (the same object, so callers keep it).
      heard.stayedLocal = voiceMode.STAYED_LOCAL_NOTE.sensitive;
      return heard;
    }
  } catch {
    return heard;
  }
  const engine = cloudEngine();
  if (!engine || !cloudAllowed(engine)) return heard;
  try {
    const cloud = await askCloudEar(engine, file, req.language, await clipMinutesOf(file));
    if (cloud?.ok === true && String(cloud.text || "").trim())
      return { ...cloud, hybrid: "cloud", localText: String(heard.text || "") };
  } catch {
    /* the cloud second reading failed: the local words stand */
  }
  return heard;
}

/** How long the last local transcribe took (ms): over RACE_SLOW_MS the local ear counts as slow for the Hybrid race. */
let lastLocalTranscribeMs = 0;
const RACE_SLOW_MS = 2500;
/** The cloud leg of a race gets this long before the local answer stands alone (the cloud ear's deadline). */
const RACE_DEADLINE_MS = 15_000;

/** True while the local ear is known slow: a card plan running on the CPU, or the last transcribe over 2.5 s. */
function localEarSlow() {
  return cpuFallbackActive() || lastLocalTranscribeMs > RACE_SLOW_MS;
}

/**
 * The cloud engine to race against a slow local ear, or null: Hybrid only, never a local-only, speculative or sensitive
 * turn, only through the cloud-voice gate (consent, provider, privacy mode, billing), and only when the race exists.
 * The race uploads the clip before its words are known, so the privacy firewall cannot read them first (the second
 * reading of hybridUpgrade does): it runs only when the caller says the turn is NOT sensitive (`sensitive: false`,
 * the conversation's own classification). A turn that says nothing stays local first, as before.
 */
function raceWanted(req, asLocalOnly) {
  if (asLocalOnly || currentMode() !== "hybrid" || req.provisional === true) return null;
  if (req.sensitive !== false || req.privacy === true) return null;
  if (typeof earSafety.raceRead !== "function" || !localEarSlow()) return null;
  const engine = cloudEngine();
  // The gate, a cooling lane and an offline PC all say no before a clip leaves (askCloudEar asks the gate again with
  // the clip's length, so the quota sees it).
  if (!engine || !cloudUsable(engine)) return null;
  return engine;
}

/** The race itself: resolves the cloud's answer when the cloud won with text, or null when the local answer stands. */
async function raceCloud(engine, req, session, localCall, file, bytes, ext) {
  try {
    const raced = await earSafety.raceRead({
      // The local leg is the decode already sent. A cloud win drops its answer; the kernel cancels only provisional
      // decodes (kernel/stt.py begin_decode), so a final one runs to its end in the worker and is then ignored.
      local: (signal) => {
        signal?.addEventListener?.("abort", () => cancelTranscribe(req, session), { once: true });
        return localCall;
      },
      cloud: {
        lane: engine.id,
        args: { model: engine.model, language: String(req.language || "") },
        run: () => askCloudEar(engine, file, req.language, earSafety.clipMinutes(bytes, ext)),
      },
      deadlineMs: RACE_DEADLINE_MS,
    });
    if (raced?.by !== "cloud" || !String(raced.text || "").trim()) return null;
    return {
      ok: true,
      text: String(raced.text),
      language: String(raced.result?.language || raced.language || ""),
      model: engine.model,
      engine: `cloud:${engine.id}`,
      hybrid: "race",
      heardBy: engine.id,
    };
  } catch {
    return null;
  }
}

async function transcribeNow(req = {}, onPartial) {
  noteListeningPref(req);
  const asLocalOnly = req.localOnly !== false || currentMode() === "local";
  const state = await status(false, { localOnly: req.localOnly !== false });
  const ladderReady = Boolean(
    state.moonshineReady || (state.windowsSpeech && !state.windowsSpeechBlocked),
  );
  if (!state.available && !ladderReady)
    return { ok: false, reason: "unavailable", error: state.reason };

  // A speculative read is only ever made by the local speech worker that already holds the model. A cloud engine
  // (a paid, remote call for every guess, and not cancellable) or a one-shot process never reads early.
  if (req.provisional === true && state.engine !== "faster-whisper") {
    return { ok: false, reason: "not-ready", ...EARLY_READ_UNSUPPORTED };
  }

  const bytes = req.audioBytes
    ? Buffer.from(req.audioBytes)
    : Buffer.from(String(req.audioBase64 || ""), "base64");
  if (!bytes.length) return { ok: false, reason: "no-audio", error: "No audio was captured." };
  const ext = /wav/i.test(req.mime || "") ? "wav" : /ogg/i.test(req.mime || "") ? "ogg" : "webm";
  let file = "";
  try {
    file = await writeCaptureFile(bytes, ext);
  } catch (error) {
    return { ok: false, reason: "write-failed", error: scrubPaths(error?.message || error) };
  }

  const started = Date.now();
  try {
    if (String(state.engine || "").startsWith("cloud:")) {
      const engine = cloudEngine();
      // Cloud mode keeps this PC's ear as the safety net: a refused, cooling, offline, failed or empty cloud answer
      // is heard locally instead, with the lane and the reason on the result (`cloudTried`).
      const heardLocally = async (cloudTried) => {
        const local = await transcribeNow({ ...req, localOnly: true }, onPartial);
        return local && typeof local === "object" ? { ...local, cloudTried } : local;
      };
      if (!engine) {
        if (state.localReady === true)
          return heardLocally({ lane: "", why: "the connected transcriber went away" });
        return { ok: false, reason: "unavailable", error: "the connected transcriber went away" };
      }
      // Asked again here: a consent or privacy mode changed since the status check still wins over the upload.
      const asked = asLocalOnly
        ? { ok: false, skipped: "this clip stays on this PC" }
        : await askCloudEar(engine, file, req.language, earSafety.clipMinutes(bytes, ext));
      if (asked.ok === true && (String(asked.text || "").trim() || state.localReady !== true))
        return asked;
      if (state.localReady === true)
        return heardLocally({ lane: engine.id, why: asked.skipped || asked.why || "no text" });
      if (asked.skipped)
        return {
          ok: false,
          reason: "cloud-stt-not-allowed",
          error: `Cloud transcription is not allowed right now (${asked.skipped}).`,
        };
      return { ok: false, reason: "engine-failed", error: asked.error };
    }
    if (state.engine === "whisper.cpp") {
      const whisperApi = require("./whisper-cpp.cjs");
      const found = whisperApi.locateFrom([paths.root(), process.resourcesPath]);
      if (!found) {
        return {
          ok: false,
          reason: "unavailable",
          error: "The FRIDAY Ear fallback files are missing",
        };
      }
      if (!/\.wav$/i.test(file)) {
        return {
          ok: false,
          reason: "format",
          error: "The FRIDAY Ear fallback needs a wav capture. This clip is not wav.",
        };
      }
      const warm = await openWhisperServer(found);
      if (warm && warm.mode() === "server") {
        const job = await warm.submit(file);
        if (job?.url) {
          try {
            const bounded = boundedInit({ method: "POST" }, 120_000);
            let res;
            let body;
            try {
              res = await fetch(job.url, bounded.init);
              body = await res.json().catch(() => ({}));
            } finally {
              bounded.clear();
            }
            const heard = String(body?.text || "").trim();
            if (res.ok && heard) {
              return {
                ok: true,
                text: heard,
                language: "",
                model: "base",
                elapsedMs: Date.now() - started,
                engine: "whisper.cpp",
                mode: "server",
              };
            }
          } catch {
            /* fall through to the one-shot cli */
          }
        }
      }
      const argv = whisperApi.transcribeArgv(found.cli, found.model, file);
      const result = await run(argv[0], argv.slice(1), 120000);
      const text = whisperApi.parseWhisperText(result.stdout);
      if (!result.ok || !text) {
        return {
          ok: false,
          reason: "engine-failed",
          error: scrubPaths(
            (result.stderr || "The FRIDAY Ear fallback returned no text").slice(-400),
          ),
        };
      }
      return {
        ok: true,
        text,
        language: "",
        model: "base",
        elapsedMs: Date.now() - started,
        engine: "whisper.cpp",
      };
    }
    const voiceInstall = require("./voice-install.cjs");
    const liveWith = liveModel(req, worker);
    // An explicit card size while the card is blocked is capped to the CPU size (never a 10 s turn by request).
    const explicit = MODELS.includes(req.model) ? capExplicitSize(req.model) : "";
    if (explicit) noteSizeAsked(explicit);
    if (!explicit && !liveWith) await awaitSpeechPlan();
    const boot = voiceInstall.bootModel({ requested: explicit || "auto", ...cachedSizes() });
    const model = liveWith || explicit || boot.model;
    const loadBudget = voiceInstall.loadBudgetMs(model);
    const locked = whisperLanguage(req.language);
    const prompt = String(req.initialPrompt || req.initial_prompt || "").trim();
    let parsed;
    const ladderEngine = state.engine === "moonshine" || state.engine === "windows-speech";
    try {
      const session = await ensureWorker(model, undefined, { load: !ladderEngine && !liveWith });
      const askedAt = Date.now();
      const warm = session.loaded && session.modelName === model;
      const turnBudget = warm ? Math.min(loadBudget, WARM_DECODE_MS) : loadBudget;
      const localCall = workerRequest(
        session,
        {
          op: "transcribe",
          audio: file,
          model,
          model_path: session.modelPath || "",
          language: locked || req.language || "",
          initial_prompt: prompt.slice(0, 800),
          speech_pref: String(req.speechPref || req.speech_pref || req.language || ""),
          sttSize: String(req.sttSize || req.stt_size || ""),
          keep_wav: Boolean(req.keepWav || req.keep_wav),
          ...decodeExtras(req),
        },
        // A worker that already holds this model loads nothing: a decode that goes quiet is noticed in seconds, not after
        // the minutes a cold load may take, and the turn is read again by a fresh worker.
        transcribeDeadlineMs(turnBudget, file, bytes.length),
        onPartial,
      );
      // Hybrid, with the local ear known slow: the cloud reads the same clip in a race and the first confident answer
      // wins (electron/stt-cloud-ear.cjs raceRead); the other is cancelled. Never for a local-only or sensitive turn.
      const raceEngine = raceWanted(req, asLocalOnly);
      if (raceEngine) {
        const raced = await raceCloud(raceEngine, req, session, localCall, file, bytes, ext);
        if (raced) {
          localCall.catch(() => undefined);
          return { ...raced, elapsedMs: Date.now() - started };
        }
      }
      parsed = await localCall;
      if (parsed?.ok) lastLocalTranscribeMs = Date.now() - askedAt;
    } catch (error) {
      lastLocalLayers.worker = "crashed";
      lastLocalLayers.inference = "failed";
      // A child that took no more requests (write failed) is stopped by the module, never left running unreferenced.
      if (error?.code === "write-failed") void getVoiceWorker().stop();
      // The module counts every crash, deadline and failed start: three in a minute open its breaker.
      const waitMs = crashLoopWaitMs();
      if (
        error?.code === "breaker-open" ||
        getVoiceWorker().status().state === "breaker-open" ||
        waitMs > 0
      ) {
        const heard = await windowsSpeechOneShot(file);
        if (heard) {
          return {
            ok: true,
            text: heard,
            language: "",
            model: "windows-speech",
            elapsedMs: Date.now() - started,
            engine: "windows-speech",
            engineLabel: WINDOWS_SPEECH_ONLINE_LABEL,
            onlineBacked: true,
            notice: `Heard by ${WINDOWS_SPEECH_ONLINE_LABEL} while the speech worker restarts.`,
          };
        }
        const refused = lastLocalLayers.windowsSpeech ? onlineSpeechForbidden() : "";
        return {
          ...crashLoopReply(waitMs || 30_000),
          ...(refused
            ? {
                windowsSpeechSkipped: `${WINDOWS_SPEECH_ONLINE_LABEL} stays off: ${refused}.`,
              }
            : {}),
        };
      }
      try {
        if (!ladderEngine && ladderReady) {
          const session = await ensureWorker(model, undefined, { load: false });
          parsed = await workerRequest(
            session,
            {
              op: "transcribe",
              audio: file,
              model,
              model_path: session.modelPath || "",
              language: locked || req.language || "",
              initial_prompt: prompt.slice(0, 800),
              speech_pref: String(req.speechPref || req.speech_pref || req.language || ""),
              sttSize: String(req.sttSize || req.stt_size || ""),
              keep_wav: Boolean(req.keepWav || req.keep_wav),
              ...decodeExtras(req),
            },
            transcribeDeadlineMs(loadBudget, file, bytes.length),
            onPartial,
          );
        } else if (!ladderEngine) {
          const fallback = voiceInstall.bootModel({
            requested: model,
            failed: true,
            elapsedMs: loadBudget + 1,
            budgetMs: loadBudget,
          }).model;
          const session = await ensureWorker(fallback);
          parsed = await workerRequest(
            session,
            {
              op: "transcribe",
              audio: file,
              model: fallback,
              model_path: session.modelPath || "",
              language: locked || req.language || "",
              initial_prompt: prompt.slice(0, 800),
              speech_pref: String(req.speechPref || req.speech_pref || req.language || ""),
              sttSize: String(req.sttSize || req.stt_size || ""),
              keep_wav: Boolean(req.keepWav || req.keep_wav),
              ...decodeExtras(req),
            },
            transcribeDeadlineMs(voiceInstall.loadBudgetMs(fallback), file, bytes.length),
            onPartial,
          );
        } else {
          throw error;
        }
      } catch (retryError) {
        return {
          ok: false,
          reason: "engine-failed",
          error: scrubPaths(
            String(retryError?.message || error?.message || retryError).slice(-500),
          ),
        };
      }
    }
    if (!parsed) {
      return { ok: false, reason: "engine-failed", error: "the transcriber returned nothing" };
    }
    if (!parsed.ok)
      return {
        ok: false,
        reason: parsed.reason || "failed",
        error: parsed.error === undefined ? parsed.error : scrubPaths(parsed.error),
        sttClass: parsed.sttClass || parsed.reason || "",
        fix: parsed.fix || "",
      };
    lastLocalLayers.inference = "verified";
    crashLoopClear();
    lastLocalLayers.loadCount = parsed.loadCount || lastLocalLayers.loadCount;
    lastLocalLayers.model = model;
    cachedStatus = null;
    if (req.hinglishEar === "trelis") {
      lastHinglishEar.skipped = String(parsed.hinglishEarSkipped || "").slice(0, 160);
    }
    const heardLocally = {
      ok: true,
      text: String(parsed.text || ""),
      language: parsed.language || locked || "",
      model,
      elapsedMs: Date.now() - started,
      engine: parsed.engine || "faster-whisper",
      noSpeechProb: typeof parsed.noSpeechProb === "number" ? parsed.noSpeechProb : undefined,
      // How sure the model was, so a fluent guess about the wrong language is not trusted as a clear command.
      languageProbability:
        typeof parsed.languageProbability === "number" ? parsed.languageProbability : null,
      avgLogprob: typeof parsed.avgLogprob === "number" ? parsed.avgLogprob : null,
      languageNote: String(parsed.languageNote || ""),
      ...(parsed.hinglishEarSkipped
        ? { hinglishEarSkipped: String(parsed.hinglishEarSkipped).slice(0, 160) }
        : {}),
      ...(cleanEarPickReply(parsed.earPick) ? { earPick: cleanEarPickReply(parsed.earPick) } : {}),
      ...noteOwnEar(req, parsed),
      turnProbability: typeof parsed.turnProbability === "number" ? parsed.turnProbability : null,
      loadCount: parsed.loadCount,
      emptyReason: String(parsed.emptyReason || (parsed.audio && parsed.audio.emptyReason) || ""),
      audio: parsed.audio || null,
      ...liveReplyFields(parsed),
    };
    return await hybridUpgrade(req, heardLocally, file, asLocalOnly);
  } finally {
    // Removed off the reply's path; a file that stays is cleaned by the start-up sweep.
    fs.promises.rm(file, { force: true }).catch(() => {});
  }
}

function turnAudioBuffer(req = {}) {
  const raw = req.audioBytes;
  if (raw && (raw.length || raw.byteLength)) {
    return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  }
  return Buffer.from(String(req.audioBase64 || ""), "base64");
}

/**
 * Score the clip in the speech worker that is already running, which holds the model: about a tenth of a second,
 * where a fresh interpreter with its imports took one to three on Windows and held every turn open until the cap.
 * Not while a transcription runs (the answer would only arrive after it, and a quiet turn is better closed on
 * the plain pause than held for a score). Null means no worker is up, and the one-shot process answers as before.
 * The module's own busy view counts as well as this file's requests: a score never sits in a queue.
 */
async function scoreInWorker(clip, session = worker) {
  // A worker that is still loading is not "no worker": the plain pause closes the turn, no one-shot process starts.
  if (session === worker && getVoiceWorker().status().state === "starting") {
    return { ok: true, ready: false, probability: null, reason: "busy" };
  }
  if (!session?.alive) return null;
  // A score is a short request with its own 20 s deadline, and a request that misses its deadline kills the worker.
  // Queued behind a cold load (or a model reload) it would take the half-loaded worker down with it: only a loaded
  // worker with nothing in flight is asked, and anything else closes the turn on the plain pause.
  if (
    turnGate.busy() ||
    !session.loaded ||
    session.pending.size > 0 ||
    getVoiceWorker().status().state === "busy"
  ) {
    return { ok: true, ready: false, probability: null, reason: "busy" };
  }
  try {
    const audioB64 = Buffer.from(clip).toString("base64");
    const parsed = await workerRequest(session, { op: "score-turn", audioB64 }, 20000);
    if (!parsed || typeof parsed !== "object" || parsed.reason === "unknown-op") return null;
    return {
      ok: true,
      ready: Boolean(parsed.ready),
      probability: typeof parsed.probability === "number" ? parsed.probability : null,
      reason: scrubPaths(String(parsed.reason || "")),
    };
  } catch {
    return null;
  }
}

/**
 * The worker's deadline for one transcribe: the model's load budget, or three times the clip's length when that is longer.
 * A 3 to 5 minute dictation on a CPU decodes in chunks and can outlast a load budget sized for a short utterance.
 * Only a 16 kHz mono 16-bit WAV (what the capture ring sends) is measured; any other clip keeps the load budget.
 */
function transcribeDeadlineMs(loadBudget, file, size) {
  try {
    if (!/\.wav$/i.test(String(file || ""))) return loadBudget;
    // The caller knows the clip's size (it wrote it): no look at the disk on the turn's path.
    const bytes = Number.isFinite(size) ? size : fs.statSync(file).size;
    const seconds = Math.max(0, bytes - 44) / 32000;
    return Math.max(loadBudget, Math.round(seconds * 3000));
  } catch {
    return loadBudget;
  }
}

async function scoreTurn(req = {}) {
  if (audioSizeOf(req) > MAX_SCORE_BYTES) {
    return { ok: true, ready: false, probability: null, reason: "audio-too-large" };
  }
  const bytes = turnAudioBuffer(req);
  if (!bytes.length) return { ok: true, ready: false, probability: null, reason: "no-audio" };
  // The clip rides to the warm worker as bytes (no file). A cold worker is skipped: a fresh interpreter with its
  // imports costs one to three seconds, longer than the plain pause it would improve on.
  const warm = await scoreInWorker(bytes);
  if (warm) return warm;
  return { ok: true, ready: false, probability: null, skipped: "cold", reason: "cold" };
}

let whisperSession = null;
let whisperServerTried = false;

function onMute(muted) {
  if (!muted) return { stopped: false };
  streamEar.abort();
  if (whisperSession && typeof whisperSession.stop === "function") whisperSession.stop();
  whisperSession = null;
  whisperServerTried = false;
  return { stopped: true };
}

async function openWhisperServer(found) {
  const whisperApi = require("./whisper-cpp.cjs");
  if (!found?.server || whisperServerTried) return whisperSession;
  whisperServerTried = true;
  const session = whisperApi.createWhisperSession({
    binary: found.server,
    cli: found.cli,
    model: found.model,
    port: whisperApi.WHISPER_PORT,
    spawn: (argv) => {
      const { spawn } = require("child_process");
      const child = spawn(argv[0], argv.slice(1), { windowsHide: true, stdio: "ignore" });
      // Tracked like the speech worker, so a quit or a crash of FRIDAY never leaves the whisper server behind.
      trackOwned("stt", child, argv[0]);
      return child;
    },
    health: async () => {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 400);
        const res = await fetch(`http://127.0.0.1:${whisperApi.WHISPER_PORT}/health`, {
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        return res.ok;
      } catch {
        return false;
      }
    },
  });
  const started = await session.start();
  if (!started.ok) return null;
  whisperSession = session;
  return session;
}

function shutdown(session = worker) {
  if (worker === session) streamEar.drop(session);
  onMute(true);
  if (worker === session) {
    speechHeld?.release();
    speechHeld = null;
  }
  lastLocalLayers.worker = "stopped";
  lastLocalLayers.inference = "unverified";
  cachedStatus = null;
  // The child is stopped on purpose (not a crash): the next turn starts a new one. One that is still starting is
  // stopped too, so a quit never leaves a half-started child behind.
  if (session?.alive || (session === worker && getVoiceWorker().status().state === "starting")) {
    void getVoiceWorker().stop();
  }
}

/**
 * A clean slate with the given replacements (python, run, weights, spawn, killTree, cloudEngine, cloudTranscribe),
 * for tests only: the app never calls it. Calling it with nothing restores every default.
 */
function useForTests(overrides = {}) {
  streamEar.abort();
  const previous = voiceWorker;
  for (const key of Object.keys(hooks)) delete hooks[key];
  Object.assign(hooks, overrides);
  voiceWorker = null;
  worker = null;
  startPlan = null;
  cachedStatus = null;
  cloudGate = null;
  cloudSupport = {};
  laneHealth.clear();
  modelResolver.clear();
  routeMode = null;
  sarvamLane = null;
  lastRouteSeen = "auto";
  speechHeld = null;
  lastLocalLayers = initialLayers();
  lastWorkerCache = null;
  lastHinglishEar = { ready: null, skipped: "" };
  everReady = false;
  everLoaded = false;
  speechIdleMs = 0;
  idleDirty = false;
  voiceHold = false;
  holdSent = false;
  speechPlan = null;
  spawnedDevice = null;
  planSource = null;
  planRefresh = null;
  planLive = false;
  planWaited = false;
  persistedRead = false;
  migratedBlock = false;
  cudaBlock = null;
  unknownCardCrashes = 0;
  cudaProbe = { job: null, at: 0, value: null };
  rewarmTimes = [];
  restartNote = "";
  rewarmGate = () => true;
  loadsInFlight = 0;
  waitingFor = "";
  lastQueueWaitMs = 0;
  lastLoadStages = null;
  probeRetry = null;
  lastLocalTranscribeMs = 0;
  crashLoopClear();
  provisionals.clear();
  if (previous) void previous.stop();
}

/**
 * Memory pressure (electron/resource-governor.cjs): close the speech worker when it has nothing in flight and has
 * not been asked anything for `minIdleMs`. It starts again on the next turn. Returns whether it was closed.
 */
function releaseIdle(minIdleMs = 60_000, session = worker) {
  if (!session?.alive || session.pending.size > 0 || streamEar.active()) return false;
  if (getVoiceWorker().status().state === "busy") return false;
  if (Date.now() - (session.lastUsedAt || 0) < minIdleMs) return false;
  shutdown(session);
  return true;
}

/** Drop stale capture files left behind by a crash. Called at startup. */
function sweep(maxAgeMs = 6 * 60 * 60 * 1000) {
  let removed = 0;
  try {
    const dir = audioDir();
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      try {
        if (Date.now() - fs.statSync(full).mtimeMs > maxAgeMs) {
          fs.rmSync(full, { force: true });
          removed += 1;
        }
      } catch {
        /* another process owns it */
      }
    }
  } catch {
    /* no cache yet */
  }
  return { removed };
}

module.exports = {
  status,
  cudaRuntimeVerdict,
  earFactsNow,
  cudaBlocked,
  cudaBlockInfo,
  clearCudaBlock,
  noteGpuProof,
  loadingNow,
  setRewarmGate,
  planSizeNow,
  sizeSubstitute,
  ensureCpuEar,
  lastExitCause,
  scrubPaths,
  cleanStreamEars,
  cleanDenoiseAsk,
  cleanOwnEars,
  transcribeDeadlineMs,
  install,
  repairWeights,
  noteSizeAsked,
  reportProgress,
  setProgressSink,
  setLoadLeases,
  setResidency,
  speechLoadOptions,
  speechVramGbFor,
  leaseSpeechLoad,
  transcribe,
  runProvisional,
  cancelTranscribe,
  provisionalReply,
  decodeExtras,
  cleanEarPick,
  windowsSpeechOneShot,
  onlineSpeechForbidden,
  WINDOWS_SPEECH_ONLINE_LABEL,
  liveReplyFields,
  liveModel,
  createTurnGate,
  noteVoiceCores,
  createStreamEar,
  readerCalm,
  createStreamAuto,
  streamAutoFingerprint,
  streamOpen,
  streamWarm,
  setSpeechProfile,
  speechGpuEnv,
  residentEar,
  afterEarWarm,
  setPlanSource,
  streamFeed,
  streamClose,
  STREAM_ENGINES,
  workerRequest,
  setCloudGate,
  setOwnEar,
  ownEarStatus,
  testOwnEar,
  setCloudSupport,
  cloudEarLanes,
  setRoute,
  setSarvamLane,
  hybridUpgrade,
  useForTests,
  scoreInWorker,
  workerCacheOf,
  scoreTurn,
  run,
  turnAudioBuffer,
  sweep,
  shutdown,
  releaseIdle,
  setVoiceHold,
  onMute,
  MODELS,
  DEFAULT_MODEL,
  tmpdir: os.tmpdir,
};
