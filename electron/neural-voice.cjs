/**
 * FRIDAY · neural voice
 *
 * Offline speech is FRIDAY Voice Live (her own voice, heard while it is made: `speakPcmStream`), then FRIDAY Voice,
 * whichever is on disk, through kernel/voice_runtime.py. Until then the Windows SAPI voice speaks.
 * The speaker process stays up so the model is not loaded again for every line.
 *
 * edge-tts is the cloud path: Microsoft neural voices, including
 * hi-IN-SwaraNeural and en-IN-NeerjaNeural. It runs only when the caller
 * passes one of those Neural voice ids and the text is not sensitive.
 * A fresh install asks for Swara. Privacy mode passes no Neural id.
 * Sensitive text stays on the local model or the system voice.
 *
 * The edge-tts gate lives in THIS process (`edgeRefusal`): privacy mode and the Local voice mode are read from the
 * saved preferences here, on every speak, exactly as `voice-cloud.cjs` reads them for Sarvam and Azure, so a renderer
 * that is buggy or compromised cannot send text to the edge endpoint by asking for a Neural voice. Sensitive text is
 * refused inside `speakCloud` as well (not only in `speak`), so no caller can skip it. The newest in-memory copy the
 * main process holds is read first (it is injected with `setPreferencesReader`; the saved file lags it a moment), then
 * the file. Where neither can be read (a damaged file, a throwing accessor) the cloud stays closed.
 *
 * Identity: every clip is asked for with her identity numbers (a pace, a pitch offset in semitones, a loudness
 * trim, `identityVersion`); the version is part of every cache key here, so a changed voice map or finishing step
 * never replays audio made before it.
 *
 * Rules kept from the rest of FRIDAY:
 *   · the interpreter comes from the shared resolver (electron/python.cjs)
 *   · every byte written stays inside the selected FRIDAY root (cache/tts)
 *   · nothing is faked: a missing local model is not called ready, and a
 *     failed synth falls back to the existing SAPI voices.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile, spawn } = require("child_process");
const paths = require("./friday-paths.cjs");
const { scrubPaths } = require("./path-scrub.cjs");
const { resolvePython } = require("./python.cjs");
const { parseJsonLine } = require("./json-line.cjs");
const { classify } = require("./privacy-firewall.cjs");
const { stageMode, STAYED_LOCAL_NOTE } = require("./voice-mode.cjs");
const { trackOwned } = require("./app-lifecycle.cjs");
const { createVoiceWorker, childEnv } = require("./voice-worker.cjs");

const RUNTIME_SCRIPT = path.join(__dirname, "..", "kernel", "voice_runtime.py");

/** Voices FRIDAY offers by default — Indian female, Hindi + Indian English. */
const PREFERRED = [
  { id: "hi-IN-SwaraNeural", label: "Swara · Hindi (India) · neural", lang: "hi-IN" },
  { id: "en-IN-NeerjaNeural", label: "Neerja · English (India) · neural", lang: "en-IN" },
  {
    id: "en-IN-NeerjaExpressiveNeural",
    label: "Neerja Expressive · English (India) · neural",
    lang: "en-IN",
  },
  { id: "hi-IN-MadhurNeural", label: "Madhur · Hindi (India) · neural", lang: "hi-IN" },
  { id: "en-IN-PrabhatNeural", label: "Prabhat · English (India) · neural", lang: "en-IN" },
];

let installing = null;
let cachedStatus = null;

/**
 * Keep `cache/tts` inside its size and file limits (voice-privacy.cjs). Off the thread that owns the window and never
 * awaited by a reply: an index built once is kept by each write, so a new line costs no folder walk. A cache that cannot
 * be trimmed never blocks speech.
 */
function trimTtsCache(keepFile) {
  try {
    return require("./voice-privacy.cjs").boundTtsCacheAsync(
      keepFile ? { keep: [keepFile], added: [keepFile] } : {},
    );
  } catch {
    /* the next write tries again */
    return Promise.resolve(null);
  }
}
let ttsCacheTrimmedAtStart = false;
/** The folder already made this run, so a spoken line does not create it again. */
let ttsDirMade = "";

const cacheDir = () => {
  const dir = path.join(paths.dir("cache"), "tts");
  if (ttsDirMade !== dir) {
    try {
      // Made through the path service (inside the selected FRIDAY root), once per root, not per spoken line.
      fs.mkdirSync(path.join(paths.ensureDir("cache"), "tts"), { recursive: true });
      ttsDirMade = dir;
    } catch {
      /* reported by the write that follows */
    }
  }
  if (!ttsCacheTrimmedAtStart) {
    ttsCacheTrimmedAtStart = true;
    trimTtsCache();
  }
  return dir;
};

/** The size of a file, or 0 when it is not there, without blocking the thread. */
async function sizeOf(file) {
  try {
    return (await fs.promises.stat(file)).size;
  } catch {
    return 0;
  }
}

function run(exe, args, timeout = 60000) {
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      {
        timeout,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        env: childEnv(process.env, {
          ...paths.rootEnv(),
        }),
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

async function python() {
  const found = await resolvePython();
  return found ? [found.exe, found.prefix || []] : null;
}

/**
 * The local voice styles the speech worker understands. An id is only ever one of these exact words (matched
 * ignoring case, then sent in its canonical spelling), never a path, a flag or free text. An empty style means
 * FRIDAY's own default voice.
 */
const LOCAL_STYLES = [
  "friday",
  "friday-bright",
  "friday-calm",
  "sister-a",
  "sister-c",
  "sister-d",
  "sister-e",
  "sister-f",
  "sister-g",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "M1",
  "M2",
];
const LOCAL_STYLE_DEFAULT = "friday";
/** The engines the worker may name in its status: FRIDAY's own runner, the old package, or none. */
const FRIDAY_VOICE_ENGINES = new Set(["friday-live", "friday-voice", "supertonic-3", "none"]);
/** The two engines that are FRIDAY's own voice. */
const OWN_ENGINES = new Set(["friday-live", "friday-voice"]);
/** A voice the owner made himself (electron/own-voices.cjs), as a style: `own:<id>`. */
const OWN_STYLE = /^own:[a-z0-9][a-z0-9-]{0,47}$/;

/** The states the speech engine reports for itself (kernel `engineState`). */
const FRIDAY_VOICE_ENGINE_STATES = new Set(["idle", "ready", "failing", "stopped"]);

/** A failing or stopped engine says when it tries again, unless its own reason already does. */
function withRetryHint(reason, engineState, retryIn) {
  if (!retryIn || (engineState !== "failing" && engineState !== "stopped")) return reason;
  if (/next try in/i.test(reason)) return reason;
  const hint = `Next try in ${retryIn} s.`;
  return (reason ? `${reason} ${hint}` : hint).slice(0, 200);
}

/** The canonical style id for a value, or "" (the default voice) when it is not on the list. */
function normaliseLocalStyle(style) {
  if (typeof style !== "string") return "";
  const wanted = style.trim().toLowerCase();
  if (OWN_STYLE.test(wanted)) return wanted;
  if (!wanted || wanted.length > 16) return "";
  return LOCAL_STYLES.find((id) => id.toLowerCase() === wanted) || "";
}

/**
 * The own speech engine as the worker reports it, made safe to hand to the renderer: a known engine name, flags,
 * a style id from the allowed list, numbers, and a short reason. Anything else reads as "not reported".
 */
function normaliseFridayVoiceStatus(raw) {
  const tts =
    raw && typeof raw === "object" ? (raw.tts && typeof raw.tts === "object" ? raw.tts : raw) : {};
  const engine = FRIDAY_VOICE_ENGINES.has(tts.engine) ? tts.engine : "none";
  const voiceId = normaliseLocalStyle(tts.voiceId) || normaliseLocalStyle(tts.voice);
  const rate = Number(tts.sampleRate);
  const recipe = Number(tts.recipeVersion);
  const reason =
    typeof tts.reason === "string"
      ? scrubPaths(tts.reason.replace(/[\u0000-\u001f\u007f]/g, " ").trim()).slice(0, 200)
      : "";
  const failures = Number(tts.failures);
  const retryInS = Number(tts.retryInS);
  const stateRaw = typeof tts.engineState === "string" ? tts.engineState : tts.state;
  const state = typeof stateRaw === "string" ? stateRaw.toLowerCase().slice(0, 32) : "";
  const engineState = FRIDAY_VOICE_ENGINE_STATES.has(tts.engineState) ? tts.engineState : "";
  const retryIn =
    Number.isFinite(retryInS) && retryInS > 0 ? Math.min(3600, Math.ceil(retryInS)) : 0;
  return {
    engine,
    own: OWN_ENGINES.has(engine) && tts.own === true,
    ready: engine !== "none" && tts.ready !== false,
    voiceId,
    sampleRate: cleanSampleRate(rate),
    recipeVersion: Number.isFinite(recipe) && recipe >= 0 ? Math.floor(recipe) : 0,
    ...normaliseLiveVoice(tts.liveVoice),
    reason: withRetryHint(reason, engineState, retryIn),
    ...(engineState ? { engineState } : {}),
    ...(retryIn ? { retryInS: retryIn } : {}),
    ...(typeof tts.live === "boolean" ? { live: tts.live } : {}),
    ...(/^[a-z0-9-]+$/.test(state) ? { state } : {}),
    ...(Number.isFinite(failures) ? { failures: Math.max(0, Math.floor(failures)) } : {}),
  };
}

const LIVE_VOICE_STATES = new Set([
  "ready",
  "off",
  "missing-data",
  "missing-package",
  "broken",
  "stopped",
  "too-slow",
]);

/** The live voice by itself: its state, why it does not speak, and the voice that takes the line for it. */
function normaliseLiveVoice(raw) {
  if (!raw || typeof raw !== "object" || !LIVE_VOICE_STATES.has(raw.state)) return {};
  return {
    liveVoice: {
      state: raw.state,
      reason:
        typeof raw.reason === "string"
          ? scrubPaths(raw.reason.replace(/[\u0000-\u001f\u007f]/g, " ").trim()).slice(0, 200)
          : "",
      fallback: FRIDAY_VOICE_ENGINES.has(raw.fallback) ? raw.fallback : "none",
    },
  };
}

/** A worker's sample rate, or 0 when it is not a number from 8000 to 192000. */
function cleanSampleRate(value) {
  const rate = Number(value);
  return Number.isFinite(rate) && rate >= 8000 && rate <= 192000 ? Math.round(rate) : 0;
}

/** The running speech worker's own status line, or null when no worker is up (it is never started for this). */
async function askRunningWorker(py) {
  // A busy speaker is never asked (the question would queue behind the clause); the cold read answers instead.
  if (speakerState() !== "ready") return null;
  const answered = await speakerRequest(py, { op: "status" }, 15000);
  return answered && typeof answered === "object" ? answered : null;
}

/** A fresh process's status read: it knows what is installed, not what the running worker is doing. */
async function askColdProcess(py) {
  const probe = await run(py[0], [...py[1], runtimeScript(), "--status"], 20000);
  return probe.ok ? parseJsonLine(probe.stdout) : null;
}

/**
 * What the speech worker says about the own voice engine; never throws, and says why when it cannot tell. The
 * running worker is asked first (live:true); a cold read of the files is the fallback and says live:false.
 */
async function fridayVoiceStatus(py, { ask = askRunningWorker, cold = askColdProcess } = {}) {
  if (!py) {
    return {
      ...normaliseFridayVoiceStatus({ reason: "Python 3.12+ was not found." }),
      live: false,
    };
  }
  try {
    const answered = await ask(py);
    if (answered?.tts && typeof answered.tts === "object" && answered.tts.live === true) {
      return { ...normaliseFridayVoiceStatus(answered), live: true };
    }
  } catch {
    /* the running worker could not be asked: the cold read below is the honest fallback */
  }
  let parsed = null;
  try {
    parsed = await cold(py);
  } catch {
    parsed = null;
  }
  const status = normaliseFridayVoiceStatus(
    parsed || { reason: "the speech runtime did not answer" },
  );
  return { ...status, live: false };
}

/** A short token such as `kokoro` or `ready`; anything else reads "". */
const cleanToken = (value) =>
  typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/.test(value) ? value : "";

/**
 * The local voice chain as the speech runtime reports it, made safe for the renderer: each link's id, role and
 * state (`ready`, `missing-data`, `too-slow`, ...), and whether the light Hindi voice is installed. The running
 * worker is asked first, a cold read of the files second; with no Python the answer says so and lists nothing.
 */
async function chainStatus({
  ask = askRunningWorker,
  cold = askColdProcess,
  resolvePy = python,
} = {}) {
  const py = await resolvePy();
  if (!py) return { ok: false, chain: [], hindiLight: null, reason: "Python 3.12+ was not found." };
  let raw = null;
  try {
    raw = await ask(py);
  } catch {
    raw = null;
  }
  if (!Array.isArray(raw?.voiceChain)) {
    try {
      raw = await cold(py);
    } catch {
      raw = null;
    }
  }
  const chain = (Array.isArray(raw?.voiceChain) ? raw.voiceChain : [])
    .map((link) => ({
      id: cleanToken(String(link?.id || "").replace(/[^a-z0-9-]/g, "")),
      state: cleanToken(link?.state),
      role: typeof link?.role === "string" ? link.role.slice(0, 24) : "",
    }))
    .filter((link) => link.id);
  const light = raw?.hindiLight;
  return {
    ok: chain.length > 0,
    chain,
    hindiLight: light && typeof light === "object" ? { ready: light.ready === true } : null,
    // The Roman-to-Devanagari front end: `ready` or `missing-data`; "" when the runtime did not say.
    frontend: cleanToken(raw?.voiceFrontend),
    ...(chain.length ? {} : { reason: "the speech runtime did not report its voice chain" }),
  };
}

/** What Voice Diagnostics shows of the running speaker: its state, whether it is warm, and the last slow or failed request. */
function speakerSummary() {
  const health = speakerHealth();
  return {
    state: String(health.state || "cold"),
    warm: health.warm === true,
    ...(health.lastSlow ? { lastSlowMs: Math.round(Number(health.lastSlow.elapsedMs) || 0) } : {}),
    ...(health.lastFailure ? { lastFailure: String(health.lastFailure.code || "unknown") } : {}),
  };
}

/** The status with the live speaker health inside `fridayVoice` (read each time: the cached part is a minute old). */
function withSpeaker(value) {
  return { ...value, fridayVoice: { ...(value.fridayVoice || {}), speaker: speakerSummary() } };
}

/** Is edge-tts importable right now? Cached briefly — this spawns a process. */
async function status(force = false) {
  if (cachedStatus && !force && Date.now() - cachedStatus.at < 60000)
    return withSpeaker(cachedStatus.value);
  const py = await python();
  let value;
  const fridayVoice = await fridayVoiceStatus(py);
  if (!py) {
    value = {
      available: false,
      reason: "Python 3.12+ was not found — install it from Install Manager.",
      engine: "edge-tts",
      networkRequired: true,
      offline: false,
      fridayVoice,
    };
  } else {
    const probe = await run(
      py[0],
      [...py[1], "-c", "import edge_tts,sys;print(edge_tts.__version__)"],
      20000,
    );
    value = probe.ok
      ? {
          available: true,
          version: probe.stdout.trim(),
          python: scrubPaths(py[0]),
          engine: "edge-tts",
          networkRequired: true,
          offline: false,
          fridayVoice,
        }
      : {
          available: false,
          reason: "edge-tts is not installed yet.",
          python: scrubPaths(py[0]),
          engine: "edge-tts",
          networkRequired: true,
          offline: false,
          fridayVoice,
        };
  }
  cachedStatus = { at: Date.now(), value };
  return withSpeaker(value);
}

/** Install edge-tts with the same pip path every other Python dependency uses. */
async function install() {
  if (installing) return installing;
  installing = (async () => {
    const py = await python();
    if (!py) return { ok: false, error: "No supported Python interpreter found." };
    const result = await run(
      py[0],
      [...py[1], "-m", "pip", "install", "--upgrade", "edge-tts"],
      300000,
    );
    cachedStatus = null;
    const now = await status(true);
    return now.available
      ? { ok: true, version: now.version }
      : {
          ok: false,
          error: scrubPaths(result.stderr || "pip install edge-tts failed").slice(-600),
        };
  })().finally(() => {
    installing = null;
  });
  return installing;
}

/** The neural voices FRIDAY can actually use (live list when possible). */
async function voices() {
  const state = await status();
  if (!state.available) return { available: false, reason: state.reason, voices: PREFERRED };
  const py = await python();
  const listed = await run(py[0], [...py[1], "-m", "edge_tts", "--list-voices"], 45000);
  if (!listed.ok) return { available: true, voices: PREFERRED };
  const found = [];
  for (const line of listed.stdout.split(/\r?\n/)) {
    const name = line.trim().split(/\s+/)[0];
    if (!/^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(name || "")) continue;
    if (!/^(hi|en|mr|bn|ta|te|gu|kn|ml|pa|ur)-IN-/.test(name)) continue;
    found.push({
      id: name,
      label: `${name.split("-")[2].replace("Neural", "")} · ${name.slice(0, 5)} · neural`,
      lang: name.slice(0, 5),
    });
  }
  const merged = [...PREFERRED];
  for (const v of found) if (!merged.some((m) => m.id === v.id)) merged.push(v);
  return { available: true, voices: merged };
}

const pct = (value, base = 1) => {
  const delta = Math.round((Number(value ?? base) / base - 1) * 100);
  return `${delta >= 0 ? "+" : ""}${delta}%`;
};

/**
 * Synthesize one segment and return playable audio bytes.
 * The result is cached on disk by (text, voice, tuning) so repeated lines are
 * instant and cost nothing.
 */
function runtimeScript() {
  if (fs.existsSync(RUNTIME_SCRIPT)) return RUNTIME_SCRIPT;
  const packaged = path.join(process.resourcesPath || "", "kernel", "voice_runtime.py");
  return fs.existsSync(packaged) ? packaged : RUNTIME_SCRIPT;
}

/** Local neural speech is ready only when voice_runtime says so. */
async function localStatus() {
  const py = await python();
  if (!py) return { tts: { ready: false, reason: "Python 3.12+ was not found." } };
  const probe = await run(py[0], [...py[1], runtimeScript(), "--status"], 20000);
  if (!probe.ok) return { tts: { ready: false, reason: "local voice runtime did not answer" } };
  return (
    parseJsonLine(probe.stdout) || {
      tts: { ready: false, reason: "local voice runtime returned no status" },
    }
  );
}

/** The speech worker's lifecycle (spawn, stderr drain, exit, deadlines, breaker, idle unload) is electron/voice-worker.cjs. */
let speaker = null;

/** The speaker leaves memory after this long with no request; the next speak starts it and warms it again. */
const TTS_IDLE_UNLOAD_MS = 10 * 60 * 1000;
/** The idle unload the speech profile asks for (setIdleUnloadMs); 0 keeps the ten minute default. */
let profileIdleMs = 0;

function ttsIdleUnloadMs() {
  return profileIdleMs > 0 ? profileIdleMs : TTS_IDLE_UNLOAD_MS;
}

/**
 * The voice budget's idle unload (electron/voice-weights.cjs, read by main): the speaker built after this call leaves
 * memory after that long. A speaker that is up and idle is rebuilt on its next speak; a busy one is never touched.
 */
function setIdleUnloadMs(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return false;
  profileIdleMs = Math.round(value);
  return true;
}
/** A speak that has not answered after this long is slow (it keeps running); the hard deadline decides dead. */
const SPEAK_SOFT_MS = 8000;
const STREAM_SOFT_MS = 4000;
/** The hard deadline of a warm speaker: this long per PCM_TEXT_CAP characters, never under the minimum. */
const SPEAK_WARM_MS_PER_CAP = 15000;
const SPEAK_WARM_MIN_MS = 8000;
/** A cold or still loading speaker gets this much extra for its model load. */
const SPEAK_COLD_EXTRA_MS = 60000;
/**
 * The first warm-up of a speaker loads its model (an antivirus scan, a cold disk): slow is not dead. A miss at the soft
 * limit is only noted (the health view shows it); the hard limit, which kills the speaker, is the generous one.
 */
const SPEAK_FIRST_WARM_MS = 150000;
const SPEAK_FIRST_WARM_SOFT_MS = 20000;
/** A cancel never waits behind a clause; if even it is not answered the speaker is hung. */
const CANCEL_DEADLINE_MS = 10000;

/** The generation of the speaker that last finished a warm-up or a speak; any other generation is cold. */
let warmGeneration = -1;
/** The next start comes from a speak, so its init gate runs the warm-up op. */
let warmOnStart = false;
/** The deadlines of the speak requests sent and not yet answered. */
let speakQueuedMs = 0;
let lastSlow = null;
let lastFailure = null;

/** How long a speak of this many characters may take before the speaker is called hung. */
function speakDeadlineMs(chars, warm) {
  const length = Number.isFinite(chars) && chars > 0 ? chars : 0;
  const scaled = Math.max(
    SPEAK_WARM_MIN_MS,
    Math.round((length / PCM_TEXT_CAP) * SPEAK_WARM_MS_PER_CAP),
  );
  return warm ? scaled : scaled + SPEAK_COLD_EXTRA_MS;
}

/** Start-time gate: a speak-started worker is warmed (model loaded) before it counts as ready. */
async function speakerInit(send, { generation }) {
  if (!warmOnStart) return;
  warmOnStart = false;
  const answered = await send(
    { op: "warm-up", style: "" },
    {
      hardMs: SPEAK_FIRST_WARM_MS,
      softMs: SPEAK_FIRST_WARM_SOFT_MS,
      onSlow: (info) => {
        lastSlow = { op: info.op, elapsedMs: info.elapsedMs };
      },
    },
  );
  if (answered?.ok === true) {
    warmedOnce = true;
    warmGeneration = generation;
  }
}

function speakerWorker(py) {
  const key = JSON.stringify([py[0], py[1]]);
  if (speaker?.key === key) {
    const busy = speaker.worker.status().state === "busy";
    if (speaker.idleMs === ttsIdleUnloadMs() || busy) return speaker.worker;
  }
  if (speaker) speaker.worker.stop().catch(() => {});
  // A new worker counts its generations from 1 again: the old warm value must not match its first one.
  warmGeneration = -1;
  const worker = createVoiceWorker({
    role: "tts",
    script: py[0],
    args: () => [...py[1], runtimeScript(), "--serve"],
    env: () => paths.rootEnv(),
    idleUnloadMs: ttsIdleUnloadMs(),
    init: speakerInit,
    spawn: (exe, args, options) => {
      const child = spawn(exe, args, options);
      trackOwned("tts", child, exe);
      return child;
    },
    onExit: () => markSpeakerCold(),
  });
  speaker = { key, worker, idleMs: ttsIdleUnloadMs() };
  return worker;
}

/** "cold" | "starting" | "ready" | "busy" | "breaker-open" | "stopped" of the speaker; "cold" when none was made. */
function speakerState() {
  return speaker ? speaker.worker.status().state : "cold";
}

/** The speaker's cached lifecycle view with the last slow or failed request; it never waits for the speaker. */
function speakerHealth() {
  return {
    ...(speaker ? speaker.worker.status() : { role: "tts", state: "cold", pid: null }),
    warm: speaker !== null && speaker.worker.status().generation === warmGeneration,
    ...(lastSlow ? { lastSlow } : {}),
    ...(lastFailure ? { lastFailure } : {}),
  };
}

/**
 * Stop the speaker process. It used to have no stop at all: it stayed up after the app closed (a model held in
 * memory, and a file lock on the bundled Python that blocked an update or an uninstall) and a hung one answered
 * every later line with a timeout. The next speak starts a fresh one.
 */
function shutdown() {
  edgeStreamer.stop();
  const held = speaker;
  speaker = null;
  warmedOnce = false;
  warmGeneration = -1;
  lastFailure = null;
  lastSlow = null;
  if (held) held.worker.stop().catch(() => {});
}

/** Drop a hung speaker so the next clause is not queued behind it (the supervisor's restart-tts remedy). */
function restartSpeaker() {
  const had = speaker !== null;
  shutdown();
  return { ok: true, restarted: had };
}

const FAILURE_WORDS = {
  deadline: "the local voice took too long and was restarted",
  stalled: "the local voice took too long and was restarted",
  exit: "the local voice stopped unexpectedly",
  "breaker-open": "the local voice is paused after repeated crashes",
  "start-failed": "the local voice could not start",
  "write-failed": "the local voice did not take the request",
};

/** Why the last request got no reply (read once, and only when it is fresh), or "". */
function takeFailureReason() {
  const failure = lastFailure;
  lastFailure = null;
  if (!failure || Date.now() - failure.at > 5000) return "";
  return FAILURE_WORDS[failure.code] || "";
}

/**
 * The reason a worker reply gives: its `reason` string, else the `message` of an `error` object (a plain string
 * `error` of an older kernel stays valid), else the transport failure, else the caller's fallback.
 */
function replyReason(answered, fallback) {
  if (typeof answered?.reason === "string" && answered.reason) return scrubPaths(answered.reason);
  const error = answered?.error;
  if (typeof error === "string" && error) return scrubPaths(error).slice(0, 200);
  if (error && typeof error === "object" && typeof error.message === "string" && error.message) {
    return scrubPaths(error.message).slice(0, 200);
  }
  return (answered ? "" : takeFailureReason()) || fallback;
}

const SPEAK_OPS = new Set(["speak", "speak-pcm", "speak-stream"]);

/**
 * One request to the speech worker: its reply, or null when there is none (it hung, died, was stopped or is paused
 * by the breaker). A speak gets a deadline scaled to its text (and a longer one while the model loads), so a hung
 * speaker is killed and the next line starts a fresh one instead of waiting out a fixed two minutes. A status or an
 * echo check never queues behind a busy speaker.
 */
async function speakerRequest(py, payload, timeoutMs = 120000, onStream = undefined) {
  const op = String(payload?.op || "");
  const speaks = SPEAK_OPS.has(op);
  const worker = speakerWorker(py);
  try {
    if ((op === "echo-shadow" || op === "status") && worker.status().state === "busy") return null;
    if (speaks) {
      warmOnStart = true;
      try {
        await worker.ensure();
      } finally {
        warmOnStart = false;
      }
    }
    const view = worker.status();
    // The speaker answers in order, so a clause also waits for the clauses sent before it: their deadlines count.
    const own = speaks
      ? Math.min(
          timeoutMs,
          speakDeadlineMs(String(payload.text || "").length, view.generation === warmGeneration),
        )
      : timeoutMs;
    const hardMs = speaks ? own + speakQueuedMs : own;
    if (speaks) speakQueuedMs += own;
    let reply;
    try {
      reply = await worker.request(payload, {
        hardMs,
        ...(speaks
          ? {
              // Frames of a stream arrive all the time: a live voice silent for this long is slow.
              softMs: onStream ? STREAM_SOFT_MS : SPEAK_SOFT_MS,
              ...(onStream
                ? {
                    onStream,
                    // A clause waits for the one before it: silence on its own line is no stall. The deadline decides,
                    // and moves on while the worker is still sending frames (a slow PC is slow, not hung).
                    stallMisses: 1000,
                    extend: {
                      stepMs: STREAM_SOFT_MS,
                      maxMs: timeoutMs,
                      progress: ({ sinceOutputMs }) => sinceOutputMs < STREAM_SOFT_MS,
                    },
                  }
                : {}),
              onSlow: (info) => {
                lastSlow = { op: info.op, elapsedMs: info.elapsedMs };
              },
            }
          : {}),
      });
    } finally {
      if (speaks) speakQueuedMs = Math.max(0, speakQueuedMs - own);
    }
    if (speaks && reply?.ok === true) warmGeneration = worker.status().generation;
    return reply;
  } catch (error) {
    lastFailure = { code: String(error?.code || "unknown"), at: Date.now() };
    return null;
  }
}

/**
 * One line to the running speaker, reply ignored (the per-utterance cancel). It never starts a worker: with none
 * running there is nothing to cancel. True when the line was written; the line goes out before this returns.
 */
function speakerNotify(payload) {
  const state = speakerState();
  if (state !== "ready" && state !== "busy") return false;
  speaker.worker.request(payload, { hardMs: CANCEL_DEADLINE_MS }).catch(() => {});
  return true;
}

/**
 * One request of the app itself to the speech worker, which is started for it (making one of the owner's voices). The
 * reply, or null when there is none.
 */
async function askWorker(
  payload,
  timeoutMs,
  { request = speakerRequest, resolvePy = python } = {},
) {
  const py = await resolvePy();
  if (!py) return { ok: false, code: "no-python", reason: "Python 3.12+ was not found." };
  return request(py, payload, timeoutMs);
}

/** The reason a reply says a fallback engine spoke, or "" when it is absent or not a clean token. */
const fallbackToken = (value) =>
  typeof value === "string" && PCM_FALLBACK.test(value) ? value : "";

/** The recipe version of the voice recipe that last answered; the WAV cache key carries it. */
let knownRecipe = 0;
/** The engines whose files the WAV cache may hold; a line made by a fallback is never kept. */
const CACHEABLE_ENGINES = ["friday-live", "friday-voice", "supertonic-3"];

function wavCacheFile(
  dir,
  {
    rate,
    lang,
    style,
    spoken,
    recipe,
    engine,
    pitchSt = 0,
    identity = 0,
    finish = 0,
    frontend = "",
    textVersion = "",
  },
) {
  const key = crypto
    .createHash("sha1")
    .update(
      `local5|${recipe}|${engine}|${rate}|${lang}|${style || LOCAL_STYLE_DEFAULT}|p${pitchSt}|i${identity}|f${finish}|fe${frontend}|t${textVersion}|${spoken}`,
    )
    .digest("hex");
  return path.join(dir, `${key}.wav`);
}

/** The finishing version the worker last reported; the WAV cache key carries it. */
let knownFinish = 0;
/** The text front-end state the worker last reported (ready, missing-data or off); the WAV cache key carries it. */
let knownFrontend = "";
/** The pronunciation-map fingerprint the worker last reported; the WAV cache key carries it. */
let knownTextVersion = "";
/** A front-end state or map fingerprint the worker may report: a short token, never free text. */
const TEXT_TOKEN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const cleanTextToken = (value) =>
  typeof value === "string" && TEXT_TOKEN.test(value) ? value : "";
/** Latin letters: a line that holds them may read differently once the Roman-Hindi front-end has its data. */
const LATIN = /[A-Za-z]/;

/** The pitch offset of the identity in semitones: a finite number, bounded to +-2, rounded to 0.1. */
function cleanPitchSt(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(-2, Math.min(2, n)) * 10) / 10;
}

/** The identity version of the renderer: a whole number from 0 to 2^31 (0 when absent). */
function cleanIdentityVersion(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 2147483647 ? n : 0;
}

/** The owner's loudness trim in dB: finite, bounded to +-6, rounded to 0.1. */
function cleanGainDb(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(-6, Math.min(6, n)) * 10) / 10;
}

const cleanRecipe = (value) => {
  const recipe = Number(value);
  return Number.isFinite(recipe) && recipe >= 0 ? Math.floor(recipe) : 0;
};

/** The worker-reported parts of the WAV cache key, as last answered. */
const known = () => ({
  recipe: knownRecipe,
  finish: knownFinish,
  frontend: knownFrontend,
  textVersion: knownTextVersion,
});

async function speakLocal(
  { text, rate = 1, lang = "", style = "", pitchSt = 0, identityVersion = 0 } = {},
  { request = speakerRequest, resolvePy = python, cacheDir: dirOf = cacheDir } = {},
) {
  const spoken = String(text || "").trim();
  if (!spoken) return { ok: false, engine: "local", cloud: false, reason: "Nothing to speak." };
  const voiceStyle = normaliseLocalStyle(style);
  const dir = dirOf();
  const pitch = cleanPitchSt(pitchSt);
  const parts = {
    rate,
    lang,
    style: voiceStyle,
    spoken,
    pitchSt: pitch,
    identity: cleanIdentityVersion(identityVersion),
  };
  // Read without blocking the thread that owns the window: the HUD keeps moving while a line is loaded.
  const reply = async (engine, file, extra = {}) => ({
    ok: true,
    engine,
    own: OWN_ENGINES.has(engine) && extra.own === true,
    cloud: false,
    voice: voiceStyle || LOCAL_STYLE_DEFAULT,
    mime: "audio/wav",
    audioBase64: (await fs.promises.readFile(file)).toString("base64"),
    path: file,
    ...(extra.fallback ? { fallback: extra.fallback } : {}),
  });
  for (const engine of CACHEABLE_ENGINES) {
    const hit = wavCacheFile(dir, { ...parts, ...known(), engine });
    if ((await sizeOf(hit)) > 44) {
      try {
        return await reply(engine, hit, { own: OWN_ENGINES.has(engine) });
      } catch {
        /* removed since it was looked at: made again below */
      }
    }
  }
  const py = await resolvePy();
  if (!py)
    return { ok: false, engine: "local", cloud: false, reason: "Python 3.12+ was not found." };
  const scratch = wavCacheFile(dir, { ...parts, ...known(), engine: "pending" });
  const answered = await request(py, {
    op: "speak",
    text: spoken,
    speed: Number(rate) || 1,
    lang: String(lang || ""),
    style: voiceStyle,
    ...(pitch ? { pitchSt: pitch } : {}),
    out: scratch,
  });
  const written = !answered?.ok ? 0 : await sizeOf(scratch);
  if (!written) {
    ttsDirMade = ""; // the folder may be gone: made again at the next line
    await fs.promises.rm(scratch, { force: true }).catch(() => {
      /* nothing written */
    });
    return {
      ok: false,
      engine: "local",
      cloud: false,
      reason: replyReason(answered, "local neural voice is not installed"),
    };
  }
  const engine = CACHEABLE_ENGINES.includes(answered.engine) ? answered.engine : "supertonic-3";
  const fallback = fallbackToken(answered.fallback);
  if (answered.recipeVersion !== undefined) knownRecipe = cleanRecipe(answered.recipeVersion);
  if (answered.finishVersion !== undefined) knownFinish = cleanRecipe(answered.finishVersion);
  if (answered.frontend !== undefined) knownFrontend = cleanTextToken(answered.frontend);
  if (answered.textVersion !== undefined) knownTextVersion = cleanTextToken(answered.textVersion);
  const own = OWN_ENGINES.has(engine) && answered.own === true && !fallback;
  // Without the Roman-Hindi front-end data a line with Latin letters may be read as English: it is played but not
  // kept, so the line is made again (and read right) once the data is there. "off" is the owner's own choice.
  const unsettled =
    answered.frontend !== undefined &&
    knownFrontend !== "ready" &&
    knownFrontend !== "off" &&
    LATIN.test(spoken);
  if (fallback || unsettled) {
    // A line a fallback made is played but never kept: the next ask must try the FRIDAY engine again.
    const played = await reply(engine, scratch, { fallback, own });
    await fs.promises.rm(scratch, { force: true }).catch(() => {
      /* a leftover scratch file is overwritten by the next call */
    });
    return { ...played, path: "" };
  }
  const kept = wavCacheFile(dir, { ...parts, ...known(), engine });
  try {
    await fs.promises.rename(scratch, kept);
  } catch {
    return reply(engine, scratch, { own });
  }
  const answer = await reply(engine, kept, { own });
  // The bound runs after the line is read, off the reply's path: the line just made is always kept.
  trimTtsCache(kept);
  return answer;
}

/** The most text one local clause may carry (the kernel cuts at the same length). */
const PCM_TEXT_CAP = 500;
/**
 * The local engines a clause may ask for: the light Hindi voice, Kokoro, or FRIDAY Voice (the default). The kernel
 * (kernel/voice_runtime.py speak_pcm_payload) honours the same three words, and names the one that really spoke.
 */
const PCM_ENGINES = new Set(["hindi-light", "kokoro", "supertonic"]);
/** A fallback reason the worker may report: a short kebab-case token, never free text. */
const PCM_FALLBACK = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** An utterance id the renderer tags its clauses with: short, ASCII, safe to log and to send as one JSON field. */
const PCM_UTTERANCE = /^[A-Za-z0-9_-]{1,64}$/;
/** How many cancelled utterance ids are remembered (the newest win). */
const PCM_CANCELLED_KEEP = 512;
const pcmCancelled = new Set();

const cleanUtterance = (value) =>
  typeof value === "string" && PCM_UTTERANCE.test(value) ? value : "";

/** A clause of a cancelled utterance: no audio, and the reason says so. */
function pcmCancelledAnswer(utt, seq) {
  return {
    ok: false,
    engine: "local",
    cloud: false,
    reason: "cancelled",
    cancelled: true,
    utt,
    ...(Number.isInteger(seq) ? { seq } : {}),
  };
}

/**
 * Cancel one utterance (barge-in or stop). The id is remembered here, so a clause that is still in flight or
 * arrives later is dropped, and the running worker is told so it stops between language spans. The worker is never
 * killed and never started for this.
 */
async function cancelPcm(payload, { notify = speakerNotify } = {}) {
  const utt = cleanUtterance(payload?.utt);
  if (!utt) return { ok: false, reason: "bad-request" };
  pcmCancelled.delete(utt);
  pcmCancelled.add(utt);
  while (pcmCancelled.size > PCM_CANCELLED_KEEP)
    pcmCancelled.delete(pcmCancelled.values().next().value);
  return { ok: true, utt, sent: notify({ op: "cancel", utt }) === true };
}

const PCM_PAUSE_MAX_MS = 1200;
const PCM_PAUSED_REPLY_MAX_MS = 5000;
const WORD_TIMES_MAX = 400;
const WORD_MAX_CHARS = 64;

/** Silence the worker says it added: a finite whole number of milliseconds, 0 to 5000, else 0. */
function cleanPausedMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(PCM_PAUSED_REPLY_MAX_MS, Math.round(value));
}

/** How a word is spoken when that differs from how it is shown (Devanagari, a number in words): one short line. */
const cleanSaid = (value) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 240) : "";

/** Word timings from the worker: at most 400 items, each a short string with finite, forward-moving times. */
function cleanWordTimes(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  let last = 0;
  for (let i = 0; i < value.length && i < WORD_TIMES_MAX * 2 && out.length < WORD_TIMES_MAX; i++) {
    const item = value[i];
    if (!item || typeof item !== "object") continue;
    const { word, startMs, endMs } = item;
    if (typeof word !== "string" || !word || word.length > WORD_MAX_CHARS) continue;
    if (typeof startMs !== "number" || typeof endMs !== "number") continue;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    if (startMs < last || endMs < startMs || endMs > 3_600_000) continue;
    const said = cleanSaid(item.said);
    out.push({
      word,
      startMs: Math.round(startMs),
      endMs: Math.round(endMs),
      ...(said ? { said } : {}),
    });
    last = endMs;
  }
  return out;
}

let warmedOnce = false;
let warmTries = 0;
/** A warm-up that failed is asked again on the next call, this many times in all per app run. */
const WARM_TRIES_MAX = 3;

/**
 * The worker's `warm-up` op: once it worked it is not asked again this run; a failure is retried on the next call,
 * at most three tries. A failure is only a reason string.
 */
async function warmUp(style, { request = speakerRequest, resolvePy = python } = {}) {
  if (warmedOnce) return { ok: true, warmed: false, engine: "local", cloud: false };
  if (warmTries >= WARM_TRIES_MAX) {
    return { ok: false, engine: "local", cloud: false, reason: "warm-up gave up for this run" };
  }
  try {
    const py = await resolvePy();
    if (!py)
      return { ok: false, engine: "local", cloud: false, reason: "Python 3.12+ was not found." };
    warmTries += 1;
    const answered = await request(py, { op: "warm-up", style }, 60000);
    if (answered?.ok === true) {
      warmedOnce = true;
      // Only failures in a row count: a speaker that was unloaded when idle and warmed again is not a strike.
      warmTries = 0;
      return { ok: true, warmed: true, engine: "local", cloud: false };
    }
    return {
      ok: false,
      engine: "local",
      cloud: false,
      reason: replyReason(answered, "warm-up failed").slice(0, 120),
    };
  } catch {
    return { ok: false, engine: "local", cloud: false, reason: "warm-up failed" };
  }
}

/**
 * A worker that left (idle unload, crash, restart) is cold: its successor loads the model again, and the next
 * `warm: true` call (Auto mode asks for one at each voice onset) starts that load while the owner is still talking.
 */
function markSpeakerCold() {
  warmedOnce = false;
}

/** Test hook: lets a test run the once-per-run warm-up again. */
function resetWarmUp() {
  warmedOnce = false;
  warmTries = 0;
}

/**
 * One clause as raw 16-bit mono PCM from the persistent FRIDAY Voice worker. Local only: no cloud voice, no SAPI
 * fallback, no disk write and no cache, so sensitive text never leaves this PC. The samples are returned as a
 * Buffer, which the renderer receives as a Uint8Array through the structured clone (no base64 round trip).
 * On any failure the answer is { ok: false, reason } and the caller keeps the existing speak path.
 */
async function speakPcm(
  {
    text,
    rate = 1,
    lang = "",
    style = "",
    seq,
    engine,
    utt,
    trusted,
    first,
    pauseMs,
    warm,
    pitchSt,
    gainDb,
    finish,
  } = {},
  { request = speakerRequest, resolvePy = python } = {},
) {
  if (warm === true) return warmUp(normaliseLocalStyle(style), { request, resolvePy });
  const spoken = String(text || "")
    .trim()
    .slice(0, PCM_TEXT_CAP);
  if (!spoken) return { ok: false, engine: "local", cloud: false, reason: "Nothing to speak." };
  const voiceStyle = normaliseLocalStyle(style);
  const askedEngine = typeof engine === "string" && PCM_ENGINES.has(engine) ? engine : "";
  const utterance = cleanUtterance(utt);
  if (utterance && pcmCancelled.has(utterance)) return pcmCancelledAnswer(utterance, seq);
  const py = await resolvePy();
  if (!py)
    return { ok: false, engine: "local", cloud: false, reason: "Python 3.12+ was not found." };
  const answered = await request(
    py,
    {
      op: "speak-pcm",
      text: spoken,
      speed: Number(rate) || 1,
      lang: String(lang || ""),
      style: voiceStyle,
      ...(trusted === true ? { trusted: true } : {}),
      ...(first === true ? { first: true } : {}),
      ...(Number.isFinite(pauseMs) && pauseMs > 0
        ? { pauseMs: Math.min(PCM_PAUSE_MAX_MS, Math.round(pauseMs)) }
        : {}),
      ...(askedEngine ? { engine: askedEngine } : {}),
      ...(Number.isInteger(seq) ? { seq } : {}),
      ...(utterance ? { utt: utterance } : {}),
      // The identity: a pitch offset FRIDAY Voice honours, and the shared finishing step for the engines without a chain.
      ...(cleanPitchSt(pitchSt) ? { pitchSt: cleanPitchSt(pitchSt) } : {}),
      ...(finish === true ? { finish: true } : {}),
      ...(finish === true && cleanGainDb(gainDb) ? { gainDb: cleanGainDb(gainDb) } : {}),
    },
    60000,
  );
  // Cancelled while it ran (here, or the worker saw the cancel first): the samples are dropped, never played.
  if (utterance && (pcmCancelled.has(utterance) || answered?.reason === "cancelled")) {
    return pcmCancelledAnswer(utterance, seq);
  }
  if (!answered?.ok || typeof answered.pcm16 !== "string" || !answered.pcm16) {
    return {
      ok: false,
      engine: "local",
      cloud: false,
      reason: replyReason(answered, "local neural voice is not installed"),
    };
  }
  const pcm = Buffer.from(answered.pcm16, "base64");
  if (pcm.length < 2) {
    return {
      ok: false,
      engine: "local",
      cloud: false,
      reason: "the local voice returned no audio",
    };
  }
  const fallback =
    typeof answered.fallback === "string" && PCM_FALLBACK.test(answered.fallback)
      ? answered.fallback
      : "";
  const wordTimes = cleanWordTimes(answered.wordTimes);
  const engineName =
    answered.engine === "hindi-light"
      ? "hindi-light"
      : answered.engine === "kokoro"
        ? "kokoro"
        : OWN_ENGINES.has(answered.engine)
          ? answered.engine
          : "supertonic-3";
  const answeredVoice = normaliseLocalStyle(answered.voiceId);
  const recipe = Number(answered.recipeVersion);
  if (Number.isFinite(recipe) && recipe >= 0) knownRecipe = Math.floor(recipe);
  if (answered.finishVersion !== undefined) knownFinish = cleanRecipe(answered.finishVersion);
  if (answered.frontend !== undefined) knownFrontend = cleanTextToken(answered.frontend);
  if (answered.textVersion !== undefined) knownTextVersion = cleanTextToken(answered.textVersion);
  const lufs = Number(answered.lufs);
  return {
    ok: true,
    ...(answered.finished === true ? { finished: true } : {}),
    ...(answered.finished === true && Number.isFinite(lufs)
      ? { lufs: Math.round(lufs * 10) / 10 }
      : {}),
    engine: engineName,
    own: OWN_ENGINES.has(engineName) && answered.own === true && !fallback,
    cloud: false,
    voice: voiceStyle || LOCAL_STYLE_DEFAULT,
    ...(answeredVoice ? { voiceId: answeredVoice } : {}),
    ...(Number.isFinite(recipe) && recipe >= 0 ? { recipeVersion: Math.floor(recipe) } : {}),
    sampleRate: cleanSampleRate(answered.sampleRate),
    pcm,
    ms: Number(answered.ms) || 0,
    pausedMs: cleanPausedMs(answered.pausedMs),
    ...(wordTimes.length ? { wordTimes } : {}),
    ...(fallback ? { fallback } : {}),
    ...(Number.isInteger(seq) ? { seq } : {}),
    ...(utterance ? { utt: utterance } : {}),
  };
}

/** The most samples one stream line may carry (a clip made whole is cut into 240 ms lines at up to 48 kHz). */
const STREAM_LINE_MAX_BYTES = 256 * 1024;

/** The shown words that begin in one line: whole forward-moving numbers, at most 400. */
function cleanStreamWords(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value.slice(0, WORD_TIMES_MAX)) {
    const i = item?.i;
    const startMs = item?.startMs;
    if (!Number.isInteger(i) || i < 0 || i >= WORD_TIMES_MAX * 5) continue;
    if (typeof startMs !== "number" || !Number.isFinite(startMs) || startMs < 0) continue;
    const said = cleanSaid(item.said);
    out.push({ i, startMs: Math.round(startMs * 10) / 10, ...(said ? { said } : {}) });
  }
  return out;
}

/** One line of the worker's stream as the page gets it, or null when it is not one. */
function streamFrame(line, streamId) {
  if (!line || typeof line !== "object" || !Number.isInteger(line.n) || line.n < 0) return null;
  if (typeof line.pcm16 !== "string" || line.pcm16.length > STREAM_LINE_MAX_BYTES) return null;
  const pcm = Buffer.from(line.pcm16, "base64");
  const words = cleanStreamWords(line.words);
  const rate = cleanSampleRate(line.sampleRate);
  return {
    stream: streamId,
    n: line.n,
    pcm: pcm.length % 2 ? pcm.subarray(0, pcm.length - 1) : pcm,
    ...(rate ? { sampleRate: rate } : {}),
    ...(cleanToken(line.engine) ? { engine: line.engine } : {}),
    ...(words.length ? { words } : {}),
  };
}

/** A name the page gives one stream, echoed on every frame of it. */
const cleanStreamId = (value) =>
  typeof value === "string" && PCM_UTTERANCE.test(value) ? value : "";

/**
 * One clause handed out while it is made (`speak-stream`), whatever local voice makes it. `onFrame` gets
 * `{ stream, n, pcm (Buffer, 16-bit mono), sampleRate (first frame), words: [{ i, startMs }] }`; `i` counts the words
 * of `text` without its delivery tags and `startMs` is on this clause's own clock. The promise is the end of the
 * stream: `{ ok, engine, own, voiceId, sampleRate, durMs, firstMs, rtf, wordTimes, measuredTimes, pausedMs }` or
 * `{ ok: false, reason }`. Local only, nothing on disk; frames of a cancelled utterance are dropped here.
 */
async function speakPcmStream(
  {
    text,
    rate = 1,
    lang = "",
    style = "",
    stream,
    seq,
    utt,
    trusted,
    first,
    pauseMs,
    pitchSt,
    gainDb,
  } = {},
  onFrame = () => undefined,
  { request = speakerRequest, resolvePy = python } = {},
) {
  const refuse = (reason) => ({ ok: false, engine: "local", cloud: false, reason });
  const spoken = String(text || "")
    .trim()
    .slice(0, PCM_TEXT_CAP);
  if (!spoken) return refuse("Nothing to speak.");
  const streamId = cleanStreamId(stream);
  if (!streamId) return refuse("bad-request");
  const utterance = cleanUtterance(utt);
  if (utterance && pcmCancelled.has(utterance)) return pcmCancelledAnswer(utterance, seq);
  const py = await resolvePy();
  if (!py) return refuse("Python 3.12+ was not found.");
  const voiceStyle = normaliseLocalStyle(style);
  let frames = 0;
  const answered = await request(
    py,
    {
      op: "speak-stream",
      text: spoken,
      speed: Number(rate) || 1,
      lang: String(lang || ""),
      style: voiceStyle,
      finish: true,
      ...(trusted === true ? { trusted: true } : {}),
      ...(first === true ? { first: true } : {}),
      ...(Number.isFinite(pauseMs) && pauseMs > 0
        ? { pauseMs: Math.min(PCM_PAUSE_MAX_MS, Math.round(pauseMs)) }
        : {}),
      ...(Number.isInteger(seq) ? { seq } : {}),
      ...(utterance ? { utt: utterance } : {}),
      ...(cleanPitchSt(pitchSt) ? { pitchSt: cleanPitchSt(pitchSt) } : {}),
      ...(cleanGainDb(gainDb) ? { gainDb: cleanGainDb(gainDb) } : {}),
    },
    60000,
    (line) => {
      if (utterance && pcmCancelled.has(utterance)) return;
      const frame = streamFrame(line, streamId);
      if (!frame || frame.n !== frames) return; // a line that does not follow the last one is never played
      frames += 1;
      onFrame(frame);
    },
  );
  if (utterance && (pcmCancelled.has(utterance) || answered?.reason === "cancelled")) {
    return pcmCancelledAnswer(utterance, seq);
  }
  if (!answered?.ok) {
    return { ...refuse(replyReason(answered, "local neural voice is not installed")), frames };
  }
  const engine = [...OWN_ENGINES, "supertonic-3", "kokoro", "hindi-light"].includes(answered.engine)
    ? answered.engine
    : "supertonic-3";
  const fallback = fallbackToken(answered.fallback);
  const wordTimes = cleanWordTimes(answered.wordTimes);
  const count = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
  return {
    ok: true,
    engine,
    own: OWN_ENGINES.has(engine) && answered.own === true,
    cloud: false,
    voice: voiceStyle || LOCAL_STYLE_DEFAULT,
    voiceId: normaliseLocalStyle(answered.voiceId) || LOCAL_STYLE_DEFAULT,
    sampleRate: cleanSampleRate(answered.sampleRate),
    frames,
    ms: count(answered.ms),
    firstMs: count(answered.firstMs),
    rtf: count(answered.rtf),
    durMs: count(answered.durMs),
    pausedMs: cleanPausedMs(answered.pausedMs),
    measuredTimes: answered.measuredTimes === true,
    ...(wordTimes.length ? { wordTimes } : {}),
    ...(fallback ? { fallback } : {}),
    ...(Number.isInteger(seq) ? { seq } : {}),
    ...(utterance ? { utt: utterance } : {}),
  };
}

/** One call per 160 ms microphone chunk at most; a faster caller is answered without touching the worker. */
const ECHO_SHADOW_MIN_GAP_MS = 160;
/** Base64 characters one call may carry: 160 ms at 16 kHz is 6828, so this leaves room for a slightly larger chunk. */
const ECHO_SHADOW_MAX_B64 = 8192;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;

function monotonicMs() {
  return Number(process.hrtime.bigint() / 1000000n);
}

/** A plain data object with own fields only: no class instance, no array, no getter tricks. */
function isPlainRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** The decoded byte length of a well-formed base64 audio string, or 0 when it is not one. */
function audioBase64Bytes(value) {
  if (typeof value !== "string" || value.length < 4 || value.length > ECHO_SHADOW_MAX_B64) return 0;
  if (value.length % 4 !== 0 || !BASE64_BODY.test(value)) return 0;
  const pad = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - pad;
}

/**
 * Echo-shadow measurement from the persistent worker: how much the echo canceller would remove from one microphone
 * chunk. Local only: no cloud, no SAPI fallback. The microphone and reference audio go to the worker over its pipe
 * and are never written to disk, cached or logged here, and the answer carries levels only, never audio. Nothing
 * runs unless the renderer asks. Each call is checked first (plain object, base64 strings of bounded length, equal
 * decoded length, boolean reset, integer seq), then rate limited (one call per 160 ms and one in flight), so a
 * flood never reaches the worker and never queues behind a speak.
 */
function createEchoShadow({
  request = speakerRequest,
  resolvePy = python,
  now = monotonicMs,
  minGapMs = ECHO_SHADOW_MIN_GAP_MS,
} = {}) {
  let lastAt = -Infinity;
  let busy = false;
  const refuse = (reason) => ({ ok: false, engine: "local", cloud: false, reason });
  return async function echoShadow(payload) {
    if (!isPlainRecord(payload)) return refuse("bad-request");
    const { mic, ref, reset, seq } = payload;
    const micBytes = audioBase64Bytes(mic);
    if (micBytes < 2 || micBytes % 2) return refuse("bad-audio");
    let refBytes = 0;
    if (ref !== undefined && ref !== null && ref !== "") {
      refBytes = audioBase64Bytes(ref);
      if (refBytes < 2 || refBytes % 2) return refuse("bad-audio");
      if (refBytes !== micBytes) return refuse("length-mismatch");
    }
    if (reset !== undefined && typeof reset !== "boolean") return refuse("bad-request");
    if (seq !== undefined && !Number.isSafeInteger(seq)) return refuse("bad-request");
    const at = now();
    if (busy || at - lastAt < minGapMs) return refuse("rate-limited");
    lastAt = at;
    busy = true;
    try {
      const py = await resolvePy();
      if (!py) return { ...refuse("Python 3.12+ was not found."), ready: false };
      // The worker is the same process that speaks: a missed deadline kills it, so the wait is generous.
      const answered = await request(
        py,
        {
          op: "echo-shadow",
          mic,
          ...(refBytes ? { ref } : {}),
          ...(reset === true ? { reset: true } : {}),
          ...(seq !== undefined ? { seq } : {}),
        },
        5000,
      );
      if (!answered || typeof answered !== "object") {
        return { ...refuse("the local voice worker did not answer"), ready: false };
      }
      if (!answered.ok) {
        return {
          ...refuse(String(answered.reason || "echo-shadow-failed")),
          ready: answered.ready === true,
          ...(seq !== undefined ? { seq } : {}),
        };
      }
      const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
      return {
        ok: true,
        engine: "local",
        cloud: false,
        ready: answered.ready === true,
        playing: answered.playing === true,
        cancelled: answered.cancelled === true,
        micDb: num(answered.micDb),
        residualDb: num(answered.residualDb),
        reductionDb:
          typeof answered.reductionDb === "number" && Number.isFinite(answered.reductionDb)
            ? answered.reductionDb
            : null,
        delayMs: num(answered.delayMs),
        confidence: num(answered.confidence),
        gate: false,
        ...(seq !== undefined ? { seq } : {}),
      };
    } finally {
      busy = false;
    }
  };
}

const echoShadow = createEchoShadow();

/**
 * Pitch multiplier (1 = the voice's own pitch) to the Hz offset the online service takes. The old mapping sent
 * (pitch - 1) * 12 Hz, so the whole slider moved the voice by about 6 Hz, which cannot be heard; 150 Hz per 1.0
 * moves a female voice about a semitone per 0.06, and the offset is clamped to +-40 Hz so no setting sounds broken.
 */
function pitchOffsetHz(pitch) {
  const value = Number(pitch);
  if (!Number.isFinite(value)) return 0;
  return Math.max(-40, Math.min(40, Math.round((value - 1) * 150)));
}

/**
 * Why the edge-tts endpoint may not be asked now, or null. Privacy mode and the Local voice mode of the speaker stage
 * (the same two checks `voice-cloud.cjs` makes for Sarvam and Azure) are read from the saved preferences, in this
 * process. Preferences that cannot be read close the cloud; a missing file is the defaults (both off).
 */
function edgeRefusal(readPrefs = readVoicePrefs) {
  let voice;
  try {
    voice = readPrefs() || {};
  } catch {
    return { error: "voice settings could not be read", stayedLocal: STAYED_LOCAL_NOTE.local };
  }
  if (voice.privacyMode === true)
    return { error: "Keep speech on this PC is on", stayedLocal: STAYED_LOCAL_NOTE.privacy };
  if (stageMode(voice, "speaker") === "local")
    return { error: "voice mode is Local", stayedLocal: STAYED_LOCAL_NOTE.local };
  return null;
}

/**
 * The newest preferences body the main process holds in memory (`electron/main.cjs` keeps it because the write queue
 * lags the disk), or null when none arrived yet. Injected once, so this module never reaches into main.cjs.
 */
let newestPreferences = null;

/** Wire (or, with no argument, clear) the accessor for the newest in-memory preferences body. */
function setPreferencesReader(reader) {
  newestPreferences = typeof reader === "function" ? reader : null;
}

/**
 * The `voice` part of the preferences: the newest in-memory copy when main.cjs has one (a save reaches the disk a
 * moment later, so the file can still hold the previous body), else the saved file. `{}` when there is nothing yet
 * (no copy, no file); a throw when either cannot be read, so the caller keeps the cloud closed.
 */
function readVoicePrefs() {
  if (newestPreferences) {
    const body = newestPreferences();
    if (body !== null && body !== undefined) {
      if (typeof body !== "object" || Array.isArray(body))
        throw new Error("the newest preferences are not readable");
      const voice = body.voice;
      if (voice === undefined || voice === null) return {};
      if (typeof voice !== "object" || Array.isArray(voice))
        throw new Error("the newest voice preferences are not readable");
      return voice;
    }
  }
  let raw;
  try {
    raw = fs.readFileSync(paths.preferencesFile(), "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return {};
    throw error;
  }
  return JSON.parse(raw)?.voice || {};
}

/**
 * The online voice (edge-tts, an unofficial free endpoint) is a convenience, never a dependency: a failed or timed-out
 * run closes it for 60 s, doubling to 10 min, so an offline or blocked endpoint costs one clause of waiting, not
 * every clause, and the reply falls to this PC's voice at once. A cached clip needs no network and ignores it.
 */
const edgeHealth = require("./stt-cloud-ear.cjs").createLaneHealth();
/** One online clause: a short sentence takes seconds; a longer wait is a dead endpoint. */
const EDGE_RUN_MS = 20_000;
/** Until one online run has succeeded, a run may start Python and load edge_tts cold (a disk and antivirus scan on Windows). */
const EDGE_FIRST_RUN_MS = 45_000;
let edgeStarted = false;

/** The online voice's rate: 0.5 to 2.0 times the voice's own pace, as the percent edge-tts takes. */
const edgeRate = (rate) => pct(Math.min(2, Math.max(0.5, Number(rate) || 1)));

/**
 * One long-lived edge-tts process for the online voice, so a clause no longer pays a cold Python start and a whole MP3
 * before it can play. stdin takes one JSON line per clause ({ id, text, voice, rate, volume, pitch }); stdout answers
 * JSON lines: { id, chunk } (base64 MP3 bytes, in order, as edge-tts streams them), then { id, done } or
 * { id, error }. The caller hears each chunk as it arrives (`onChunk`) and gets the whole clip at the end for the
 * cache. The process is started on the first online clause, stopped after two idle minutes, and a crash only fails
 * the clauses in flight (the one-shot run stays the fallback). Same gates as before: they run before it is asked.
 */
const EDGE_STREAMER_SOURCE = [
  "import sys, json, asyncio, base64",
  "import edge_tts",
  "def out(row):",
  "    sys.stdout.write(json.dumps(row) + '\\n')",
  "    sys.stdout.flush()",
  "async def one(req):",
  "    rid = req.get('id')",
  "    try:",
  "        com = edge_tts.Communicate(req['text'], req['voice'], rate=req.get('rate', '+0%'), volume=req.get('volume', '+0%'), pitch=req.get('pitch', '+0Hz'))",
  "        async for part in com.stream():",
  "            if part.get('type') == 'audio' and part.get('data'):",
  "                out({'id': rid, 'chunk': base64.b64encode(part['data']).decode('ascii')})",
  "        out({'id': rid, 'done': True})",
  "    except Exception as error:",
  "        out({'id': rid, 'error': str(error)[:300]})",
  "out({'ready': True})",
  "for line in sys.stdin:",
  "    line = line.strip()",
  "    if not line:",
  "        continue",
  "    try:",
  "        req = json.loads(line)",
  "    except Exception:",
  "        continue",
  "    asyncio.run(one(req))",
].join("\n");
const EDGE_STREAMER_IDLE_MS = 120_000;

/**
 * @param {{ spawnImpl?: typeof spawn, python?: () => Promise<[string, string[]] | null>, idleMs?: number }} [deps]
 */
function createEdgeStreamer({
  spawnImpl = spawn,
  python: pythonOf = python,
  idleMs = EDGE_STREAMER_IDLE_MS,
} = {}) {
  let child = null;
  let starting = null;
  let seq = 0;
  let idleTimer = null;
  /** @type {Map<string, { chunks: Buffer[], onChunk?: (b64: string) => void, resolve: (v: any) => void, timer: any }>} */
  const pending = new Map();

  const failAll = (why) => {
    for (const [id, row] of pending) {
      clearTimeout(row.timer);
      pending.delete(id);
      row.resolve({ ok: false, error: why });
    }
  };
  const armIdle = () => {
    clearTimeout(idleTimer);
    if (pending.size) return;
    idleTimer = setTimeout(() => stop(), idleMs);
    if (idleTimer && typeof idleTimer.unref === "function") idleTimer.unref();
  };
  const onLine = (line) => {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      return;
    }
    const entry = row && pending.get(String(row.id));
    if (!entry) return;
    if (typeof row.chunk === "string") {
      const bytes = Buffer.from(row.chunk, "base64");
      entry.chunks.push(bytes);
      try {
        entry.onChunk?.(row.chunk);
      } catch {
        /* a listener that throws never stops the clause */
      }
      return;
    }
    clearTimeout(entry.timer);
    pending.delete(String(row.id));
    entry.resolve(
      row.done === true
        ? { ok: true, audio: Buffer.concat(entry.chunks) }
        : { ok: false, error: scrubPaths(String(row.error || "edge-tts gave no audio")) },
    );
    armIdle();
  };

  async function ensure() {
    if (child) return child;
    if (starting) return starting;
    starting = (async () => {
      const py = await pythonOf();
      if (!py) throw new Error("Python 3.12+ was not found.");
      const proc = spawnImpl(py[0], [...py[1], "-u", "-c", EDGE_STREAMER_SOURCE], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv(process.env, paths.rootEnv()),
      });
      // Each process has its own line buffer, so a stopped one's late output never mixes into the next one's.
      let buffer = "";
      // A write to a process that has just died raises EPIPE on its stdin; with no listener that would throw in main.
      proc.stdin?.on?.("error", () => {
        /* the exit handler fails the clauses in flight */
      });
      proc.stdout?.setEncoding?.("utf8");
      proc.stdout?.on("data", (data) => {
        buffer += String(data);
        let at = buffer.indexOf("\n");
        while (at >= 0) {
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (line) onLine(line);
          at = buffer.indexOf("\n");
        }
        if (buffer.length > 16 * 1024 * 1024) buffer = "";
      });
      proc.stderr?.on("data", () => {
        /* drained, never shown: it can name folders */
      });
      // Only the current process fails the clauses in flight: a stopped one (already failed by stop) that exits
      // later must not fail the clauses its replacement is speaking.
      proc.on("exit", () => {
        buffer = "";
        if (child !== proc) return;
        child = null;
        failAll("the online voice process ended");
      });
      proc.on("error", () => {
        if (child !== proc) return;
        child = null;
        failAll("the online voice process could not start");
      });
      child = proc;
      return proc;
    })().finally(() => {
      starting = null;
    });
    return starting;
  }

  /**
   * One clause. Resolves `{ ok, audio }` (the whole MP3) or `{ ok: false, error }`; never throws.
   * @param {{ text: string, voice: string, rate: string, volume: string, pitch: string }} request
   * @param {{ onChunk?: (b64: string) => void, timeoutMs?: number }} [options]
   */
  async function speak(request, { onChunk, timeoutMs = EDGE_RUN_MS } = {}) {
    let proc;
    try {
      proc = await ensure();
    } catch (error) {
      return { ok: false, error: scrubPaths(String(error?.message || error)) };
    }
    clearTimeout(idleTimer);
    const id = `e${(seq += 1)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: "the online voice did not answer in time" });
        // A stuck streamer is restarted on the next clause.
        stop();
      }, timeoutMs);
      if (timer && typeof timer.unref === "function") timer.unref();
      pending.set(id, { chunks: [], onChunk, resolve, timer });
      try {
        proc.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ ok: false, error: "the online voice process could not be asked" });
      }
    });
  }

  function stop() {
    clearTimeout(idleTimer);
    const proc = child;
    child = null;
    failAll("the online voice process was stopped");
    if (proc) {
      try {
        proc.stdin?.end?.();
        proc.kill?.();
      } catch {
        /* already gone */
      }
    }
  }

  return { speak, stop, running: () => child !== null, pending: () => pending.size };
}

/** The shared online voice streamer of this main process. */
const edgeStreamer = createEdgeStreamer();

async function speakCloud(
  { text, voice, rate = 1, volume = 1, pitch = 1, gainDb = 0, identityVersion = 0 } = {},
  {
    prefs = readVoicePrefs,
    runner = run,
    statusOf = status,
    python: pythonOf = python,
    cacheDir: dirOf = cacheDir,
    // The long-lived streamer is used only with the real runner; a caller that supplies its own runner keeps it.
    streamer = runner === run ? edgeStreamer : null,
    onChunk = null,
  } = {},
) {
  const spoken = String(text || "").trim();
  const voiceId = String(voice || "");
  // The adapter checks the gates itself, whoever called it: sensitive text, then privacy mode and the Local mode.
  if (classify(spoken).level === "sensitive")
    return {
      ok: false,
      engine: "edge-tts",
      cloud: true,
      sensitive: true,
      stayedLocal: STAYED_LOCAL_NOTE.sensitive,
      reason: "cloud speech is blocked for sensitive text",
    };
  const refused = edgeRefusal(prefs);
  if (refused)
    return {
      ok: false,
      engine: "edge-tts",
      cloud: true,
      refused: true,
      stayedLocal: refused.stayedLocal,
      reason: refused.error,
    };
  const state = await statusOf();
  if (!state.available) return { ok: false, reason: state.reason, engine: "edge-tts", cloud: true };

  // The loudness trim of the identity rides on edge-tts's own volume (an MP3 cannot be finished here without a decoder).
  const level = Math.min(
    2,
    Math.max(0.1, (Number(volume) || 1) * 10 ** (cleanGainDb(gainDb) / 20)),
  );
  const key = crypto
    .createHash("sha1")
    .update(
      `edge2|${voiceId}|${rate}|${level}|${pitch}|i${cleanIdentityVersion(identityVersion)}|${spoken}`,
    )
    .digest("hex");
  const file = path.join(dirOf(), `${key}.mp3`);

  if ((await sizeOf(file)) === 0) {
    const resting = edgeHealth.cooling("edge");
    if (resting > 0)
      return {
        ok: false,
        engine: "edge-tts",
        cloud: true,
        cooling: true,
        reason: `the online voice is resting for ${resting} s after a failure`,
      };
    const py = await pythonOf();
    if (!py)
      return { ok: false, reason: "Python 3.12+ was not found.", engine: "edge-tts", cloud: true };
    const offsetHz = pitchOffsetHz(pitch);
    const pitchArg = `${offsetHz >= 0 ? "+" : ""}${offsetHz}Hz`;
    // The streamer first: chunks play as they arrive; a failed stream falls to the one-shot run below.
    if (streamer) {
      const streamed = await streamer.speak(
        { text: spoken, voice: voiceId, rate: edgeRate(rate), volume: pct(level), pitch: pitchArg },
        {
          timeoutMs: edgeStarted ? EDGE_RUN_MS : EDGE_FIRST_RUN_MS,
          ...(typeof onChunk === "function" ? { onChunk } : {}),
        },
      );
      if (streamed.ok && streamed.audio?.length) {
        await fs.promises.writeFile(file, streamed.audio);
        edgeStarted = true;
        edgeHealth.success("edge");
        trimTtsCache(file);
        return {
          ok: true,
          engine: "edge-tts",
          cloud: true,
          voice: voiceId,
          mime: "audio/mpeg",
          streamed: true,
          audioBase64: streamed.audio.toString("base64"),
          path: file,
        };
      }
    }
    const args = [
      ...py[1],
      "-m",
      "edge_tts",
      "--voice",
      voiceId,
      "--text",
      spoken,
      `--rate=${edgeRate(rate)}`,
      `--volume=${pct(level)}`,
      `--pitch=${offsetHz >= 0 ? "+" : ""}${offsetHz}Hz`,
      "--write-media",
      file,
    ];
    const cap = edgeStarted ? EDGE_RUN_MS : EDGE_FIRST_RUN_MS;
    const result = await runner(py[0], args, cap);
    if (!result.ok || (await sizeOf(file)) === 0) {
      edgeHealth.failure("edge", "the online voice failed");
      await fs.promises.rm(file, { force: true }).catch(() => {
        /* nothing written */
      });
      return {
        ok: false,
        engine: "edge-tts",
        cloud: true,
        reason: scrubPaths(result.stderr || "edge-tts produced no audio").slice(-400),
      };
    }
    edgeStarted = true;
    edgeHealth.success("edge");
    trimTtsCache(file);
  }
  return {
    ok: true,
    engine: "edge-tts",
    cloud: true,
    voice: voiceId,
    mime: "audio/mpeg",
    audioBase64: (await fs.promises.readFile(file)).toString("base64"),
    path: file,
  };
}

/** When the spoken "no Hindi voice" note was last made, so a reply of many clauses says it once, not every clause. */
let hindiNoteAt = -Infinity;
const HINDI_NOTE_EVERY_MS = 10 * 60 * 1000;

async function speakSystem(
  text,
  options = {},
  { now = Date.now, exec = execFile, sapiModule = null } = {},
) {
  const sapi = sapiModule || require("./sapi-voice.cjs");
  if (!sapi.sapiAvailable()) return { ok: false, engine: "sapi", reason: "not-windows" };
  const dir = path.join(os.tmpdir(), "friday-sapi");
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${crypto.randomBytes(8).toString("hex")}.wav`);
  const noteDue = now() - hindiNoteAt >= HINDI_NOTE_EVERY_MS;
  const command = sapi.sapiCommand(text, {
    wav: file,
    rate: options.rate,
    volume: options.volume,
    pitchSt: cleanPitchSt(options.pitchSt),
    noteIfNoHindi: noteDue,
  });
  const exe = command[0];
  const args = command.slice(1);
  const result = await new Promise((resolve) => {
    exec(
      exe,
      args,
      { timeout: 20000, windowsHide: true, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        resolve({
          ok: !error,
          error: error ? String(error.message || error) : "",
          stdout: String(stdout || ""),
        });
      },
    );
  });
  const line = (result.stdout.match(/VOICE\s+(\S.*)/) || [])[1]?.trim() || "";
  // The Hindi guard: a Devanagari line with no Hindi voice is not read letter by letter. One English note says why
  // (at most once in ten minutes); every other clause of the reply is refused quietly.
  if (line === "no-hindi") {
    const spokenNote = (await sizeOf(file)) > 44;
    const audioBase64 = spokenNote ? (await fs.promises.readFile(file)).toString("base64") : "";
    await fs.promises.rm(file, { force: true }).catch(() => {
      /* nothing written */
    });
    if (spokenNote) hindiNoteAt = now();
    return spokenNote
      ? {
          ok: true,
          engine: "sapi",
          cloud: false,
          mime: "audio/wav",
          audioBase64,
          voice: "",
          note: sapi.NO_HINDI_SPOKEN_NOTE,
          noHindiVoice: true,
          path: "",
        }
      : {
          ok: false,
          engine: "sapi",
          reason: "no-hindi-voice",
          noHindiVoice: true,
          note: sapi.NO_HINDI_SPOKEN_NOTE,
        };
  }
  const ready = result.ok && (await sizeOf(file)) > 44;
  if (!ready) {
    await fs.promises.rm(file, { force: true }).catch(() => {
      /* nothing written */
    });
    return {
      ok: false,
      engine: "sapi",
      reason: scrubPaths(result.error || "sapi wrote no audio").slice(0, 240),
    };
  }
  const audioBase64 = (await fs.promises.readFile(file)).toString("base64");
  await fs.promises.rm(file, { force: true }).catch(() => {
    /* the clip is already in memory */
  });
  const other = line.startsWith("other ");
  const indian = Boolean(line) && line !== "none-indian" && !other;
  return {
    ok: true,
    engine: "sapi",
    cloud: false,
    mime: "audio/wav",
    audioBase64,
    voice: indian ? line : other ? line.slice(6).trim() : "",
    note: indian ? "" : sapi.NO_INDIAN_VOICE,
    path: "",
  };
}

/**
 * One line, in the order the owner's settings allow: the online voice (a Neural id was asked for, the line is not
 * sensitive, and `speakCloud` itself finds privacy mode and the Local mode open), then FRIDAY Voice on this PC, then
 * the system voice. A refused online voice leaves a `stayedLocal` note on the local answer.
 */
async function speak(
  {
    text,
    voice,
    rate = 1,
    volume = 1,
    pitch = 1,
    lang = "",
    style = "",
    pitchSt = 0,
    gainDb = 0,
    identityVersion = 0,
    prefer = "",
    localRate = 0,
  } = {},
  { cloud = speakCloud, local = speakLocal, system = speakSystem } = {},
) {
  const spoken = String(text || "").trim();
  if (!spoken) throw new Error("Nothing to speak.");
  // The owner picked the Windows voice by hand (Settings > Voice): only the system voice is asked, nothing online.
  if (prefer === "system") {
    const only = await system(spoken, { rate, volume, pitchSt });
    return only.ok
      ? only
      : {
          ok: false,
          engine: "sapi",
          cloud: false,
          reason: only.reason || "the system voice made no audio",
        };
  }
  const voiceId = String(voice || "");
  const wantsCloud = /Neural$/i.test(voiceId);
  const sensitive = classify(spoken).level === "sensitive";
  let stayedLocal = "";
  // Why the online voice did not speak (a failure or a rest, not a refusal by a mode): shown with the voice that did.
  let onlineNote = "";
  if (wantsCloud && !sensitive) {
    const online = await cloud({
      text: spoken,
      voice: voiceId,
      rate,
      volume,
      pitch,
      gainDb,
      identityVersion,
    });
    if (online.ok) return online;
    if (online.refused) stayedLocal = online.stayedLocal || "";
    else
      onlineNote = `The online voice did not speak (${String(online.reason || "no audio").slice(0, 80)}); this PC's voice did.`;
  }
  const withNote = (reply) => {
    const out = stayedLocal ? { ...reply, stayedLocal } : reply;
    return onlineNote ? { ...out, note: [reply.note, onlineNote].filter(Boolean).join(" ") } : out;
  };
  // FRIDAY Voice multiplies its recipe's own speed, so the pace it is asked for can differ from the online voice's.
  const localPace = Number(localRate) > 0 ? Number(localRate) : rate;
  const localReply = await local({
    text: spoken,
    rate: localPace,
    lang,
    style,
    pitchSt,
    identityVersion,
  });
  if (localReply.ok) return withNote(localReply);
  const systemReply = await system(spoken, { rate, volume, pitchSt });
  if (systemReply.ok) return withNote(systemReply);
  return {
    ok: false,
    engine: wantsCloud && !sensitive && !stayedLocal ? "edge-tts" : "local",
    cloud: Boolean(wantsCloud && !sensitive && !stayedLocal),
    ...(stayedLocal ? { stayedLocal } : {}),
    reason: sensitive
      ? "cloud speech is blocked for sensitive text"
      : localReply.reason || "local neural voice is not installed",
  };
}

module.exports = {
  run,
  status,
  normaliseFridayVoiceStatus,
  fridayVoiceStatus,
  chainStatus,
  PCM_ENGINES,
  normaliseLocalStyle,
  LOCAL_STYLES,
  install,
  voices,
  speak,
  speakCloud,
  edgeHealth,
  createEdgeStreamer,
  edgeStreamer,
  EDGE_STREAMER_SOURCE,
  speakSystem,
  edgeRefusal,
  readVoicePrefs,
  setPreferencesReader,
  cleanPitchSt,
  speakLocal,
  speakPcm,
  speakPcmStream,
  askWorker,
  resetWarmUp,
  markSpeakerCold,
  cancelPcm,
  PCM_CANCELLED_KEEP,
  echoShadow,
  createEchoShadow,
  ECHO_SHADOW_MIN_GAP_MS,
  ECHO_SHADOW_MAX_B64,
  shutdown,
  restartSpeaker,
  speakerHealth,
  replyReason,
  speakDeadlineMs,
  TTS_IDLE_UNLOAD_MS,
  ttsIdleUnloadMs,
  setIdleUnloadMs,
  speakerRequest,
  PREFERRED,
  pitchOffsetHz,
};
