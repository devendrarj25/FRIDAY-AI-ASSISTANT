/**
 * FRIDAY · real voice-runtime verification.
 *
 * First run used to mark "voice ready" as soon as the pip commands finished.
 * A finished install is not a working engine: the wheel may be for the wrong
 * interpreter, the model may fail to load, edge-tts may not resolve a voice.
 * This module runs the REAL probes through the shared Python resolver so the
 * first-run screen (and Voice Diagnostics) reports the truth:
 *
 *   · python -c "import faster_whisper"   — the dependency is importable
 *   · kernel/stt.py --load-probe          — the model really loads
 *   · python -c "import edge_tts"         — the dependency is importable
 *   · edge_tts --list-voices              — a real voice is really available
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const paths = require("./friday-paths.cjs");
const { resolvePython } = require("./python.cjs");
const { parseJsonLine } = require("./json-line.cjs");

const STT_SCRIPT = path.join(__dirname, "..", "kernel", "stt.py");
const RUNTIME_SCRIPT = path.join(__dirname, "..", "kernel", "voice_runtime.py");
const PIN_SELFTEST_SCRIPT = path.join(__dirname, "..", "kernel", "voice_pin_selftest.py");

function sttScript() {
  if (fs.existsSync(STT_SCRIPT)) return STT_SCRIPT;
  const packaged = path.join(process.resourcesPath || "", "kernel", "stt.py");
  return fs.existsSync(packaged) ? packaged : STT_SCRIPT;
}

function runtimeScript() {
  if (fs.existsSync(RUNTIME_SCRIPT)) return RUNTIME_SCRIPT;
  const packaged = path.join(process.resourcesPath || "", "kernel", "voice_runtime.py");
  return fs.existsSync(packaged) ? packaged : RUNTIME_SCRIPT;
}

function pinSelfTestScript() {
  if (fs.existsSync(PIN_SELFTEST_SCRIPT)) return PIN_SELFTEST_SCRIPT;
  const packaged = path.join(process.resourcesPath || "", "kernel", "voice_pin_selftest.py");
  return fs.existsSync(packaged) ? packaged : PIN_SELFTEST_SCRIPT;
}

function run(exe, args, timeout = 120000, env) {
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      {
        timeout,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          ...paths.rootEnv(),
          ...(env || {}),
        },
      },
      (error, stdout, stderr) =>
        resolve({
          ok: !error,
          stdout: stdout || "",
          stderr: stderr || String(error?.message || ""),
          timedOut: Boolean(error && error.killed),
        }),
    );
  });
}

const tail = (text, fallback) => (String(text || "").trim() || fallback).slice(-400);

const OPTIONAL_INSTALL = {
  "local-tts": "supertonic-3",
  "friday-live-voice": "friday-live-voice",
  "vad-silero": "silero-vad",
  "smart-turn": "smart-turn",
  "wake-embed": "wake-embed",
  "hindi-ear": "hindi-ear",
  "hinglish-ear": "hinglish-ear",
  "hindi-fallback-ear": "hindi-fallback-ear",
  "hindi-punct": "hindi-punct",
  "hindi-light-tts": "hindi-light-tts",
};

/** The runner behind every `selftest-<id>` row and the Smart Turn load row: `voice_pin_selftest.py` in the kernel Python. */
function runPinSelfTest(exe, prefix) {
  return async ({ dir, spec }) => {
    const out = await run(
      exe,
      [...prefix, pinSelfTestScript(), "--dir", dir, "--spec", JSON.stringify(spec)],
      120000,
    );
    return (
      parseJsonLine(out.stdout) || {
        ok: false,
        reason: "no-answer",
        detail: tail(out.stderr, "the self-test printed nothing"),
      }
    );
  };
}

/**
 * The FRIDAY Runtime row: `voice_pin_selftest.py --runtime-info` through the same runner and timeout as the
 * `selftest-<id>` rows. A crash, a timeout, or bad JSON gives a visible not-ready row with a plain reason; it never throws.
 */
/** One Doctor row per own ear (`kernel/stt.py --ears-self-test`). The three ears are never required. */
const OWN_EARS = [
  ["friday-ear-swift", "FRIDAY Ear Swift"],
  ["friday-ear-quick", "FRIDAY Ear Quick"],
  ["friday-ear-english", "FRIDAY Ear English"],
];

const HINGLISH_PRO_EAR = ["friday-ear-hinglish-pro", "FRIDAY Ear Hinglish Pro"];

/** The one line of an own-ear answer: ok, missing, refused or could not open. */
function earDetail(row) {
  const reason = String(row.reason || "").slice(0, 200);
  const ms = Number.isFinite(Number(row.ms)) ? Number(row.ms) : 0;
  const status = String(row.status || "");
  return status === "ok"
    ? `heard the probe clip in ${ms}ms`
    : status === "missing"
      ? "not installed; the speech engine of today answers"
      : status === "refused"
        ? `declined to open: ${reason || "low memory"}`
        : `could not open: ${reason || "unknown reason"}`;
}

/**
 * The Hinglish Pro row. It is a derived ear: it installs only from its pinned community conversion, so a PC with no
 * pinned conversion says so and offers no install button, never the 1.6 GB source.
 */
function hinglishProRow(parsed, deps = {}) {
  const [id, label] = HINGLISH_PRO_EAR;
  const weights = deps.weights || require("./voice-weights.cjs");
  const row = parsed && typeof parsed.hinglishPro === "object" ? parsed.hinglishPro : null;
  if (!row) {
    return { id, label, ok: false, required: false, detail: "the kernel did not list this ear" };
  }
  const status = String(row.status || "");
  const base = {
    id,
    label: String(row.label || label).slice(0, 80),
    ok: status === "ok",
    required: false,
    detail: earDetail(row),
  };
  if (status !== "missing") return base;
  let state = null;
  try {
    state = weights.derivedEarState(deps.root || "", "hinglish-ear-pro", {
      exists: deps.exists || ((file) => fs.existsSync(file)),
      ...deps.earDeps,
    });
  } catch {
    /* the install state could not be read: the row stays a plain missing ear */
  }
  if (state?.state === "unavailable") return { ...base, detail: state.text, installId: "" };
  if (state?.state === "community") {
    return {
      ...base,
      detail:
        "not installed; installs from its community conversion (the Models page), the speech engine of today answers",
      installId: "hinglish-ear-pro",
    };
  }
  return base;
}

async function ownEarsRows(exe, prefix, runner = run, options = {}) {
  const withPro = options.hinglishPro === true;
  const notReady = (detail) =>
    [...OWN_EARS, ...(withPro ? [HINGLISH_PRO_EAR] : [])].map(([id, label]) => ({
      id,
      label,
      ok: false,
      required: false,
      detail,
    }));
  try {
    const out = await runner(exe, [...prefix, sttScript(), "--ears-self-test"], 120000);
    if (out && out.timedOut) return notReady("the ear check timed out");
    const parsed = parseJsonLine((out && out.stdout) || "");
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.ears)) {
      return notReady(tail(out && out.stderr, "the ear check printed no readable answer"));
    }
    const rows = OWN_EARS.map(([id, label]) => {
      const row = parsed.ears.find((ear) => ear && ear.catalogId === id);
      if (!row)
        return {
          id,
          label,
          ok: false,
          required: false,
          detail: "the kernel did not list this ear",
        };
      return {
        id,
        label: String(row.label || label).slice(0, 80),
        ok: String(row.status || "") === "ok",
        required: false,
        detail: earDetail(row),
      };
    });
    return withPro ? [...rows, hinglishProRow(parsed, options)] : rows;
  } catch (error) {
    return notReady(
      `the ear check could not run: ${String(error?.message || error).slice(0, 200)}`,
    );
  }
}

async function runtimeRow(exe, prefix, runner = run) {
  const label = "FRIDAY Runtime";
  const notReady = (detail) => ({
    id: "friday-runtime",
    label,
    ok: false,
    required: false,
    detail,
  });
  try {
    const out = await runner(exe, [...prefix, pinSelfTestScript(), "--runtime-info"], 120000);
    if (out && out.timedOut) return notReady("the runtime check timed out");
    const row = parseJsonLine((out && out.stdout) || "");
    if (!row || typeof row !== "object" || typeof row.ok !== "boolean") {
      return notReady(tail(out && out.stderr, "the runtime check printed no readable answer"));
    }
    return {
      id: "friday-runtime",
      label: String(row.label || label),
      ok: row.ok,
      required: false,
      detail: String(row.detail || (row.ok ? "ready" : "not ready")).slice(0, 400),
    };
  } catch (error) {
    return notReady(
      `the runtime check could not run: ${String(error?.message || error).slice(0, 200)}`,
    );
  }
}

const STT_SIZES = ["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"];

/**
 * The model folder the live worker uses. The load probe, the transcription
 * self-test, and the hearing self-test all open this same folder. Without it
 * the self-tests looked up a model by name, found nothing on disk, and the
 * hearing test fell back to Windows speech recognition.
 */
function sttEnv(size, prepared, gpuEnv) {
  // `gpuEnv` is the live worker's own device choice (electron/stt.cjs speechGpuEnv): without it these processes loaded
  // the model on the CPU while the app's worker used the card, so the check tested a different engine.
  const env = { ...(gpuEnv && typeof gpuEnv === "object" ? gpuEnv : {}), FRIDAY_STT_MODEL: size };
  if (prepared && prepared.ok && prepared.dir) env.FRIDAY_STT_MODEL_PATH = prepared.dir;
  return env;
}

/**
 * Where the speech weights are during a build check. The readiness run uses a throwaway FRIDAY folder, so the
 * weights `npm run setup` fetched into the checkout's staging folder were never seen and the speech test said
 * "model not installed" and verified nothing. This looks in the folder in use first, then in the staging
 * folder the build recorded, and returns the environment that points the test at real weights (or nothing).
 */
function stagedSttEnv({ roots = [], preferred = ["small", "base"] } = {}) {
  // The preferred sizes first, then any other size on disk (largest first): a build or a PC that staged only the size
  // its plan picked (large-v3-turbo on a card) still has its speech test pointed at real weights.
  const order = [
    ...preferred,
    ...[...STT_SIZES].reverse().filter((size) => !preferred.includes(size)),
  ];
  const folders = [...roots.filter(Boolean)];
  try {
    const pointer = require("./staged-assets.cjs").readPointer();
    if (pointer) folders.push(pointer);
  } catch {
    /* no staging record: only the folders given count */
  }
  for (const size of order) {
    for (const folder of folders) {
      const dir = path.join(folder, "cache", "stt", size);
      if (
        fs.existsSync(path.join(dir, "model.bin")) &&
        fs.existsSync(path.join(dir, "config.json"))
      ) {
        return { FRIDAY_STT_MODEL: size, FRIDAY_STT_MODEL_PATH: dir };
      }
    }
  }
  return undefined;
}

/**
 * The size live listening picks on "auto" (electron/stt.cjs uses the same call): the plan of this PC (`planned`, the
 * FRIDAY_STT_PLAN_SIZE of the live worker's env) and the sizes on disk, so the check tests the ear the app listens with
 * and never a size that is not installed.
 */
function liveAutoSize(planned = "") {
  try {
    const installed = require("./voice-weights.cjs").installedSizes(paths.root() || "", (file) =>
      fs.existsSync(file),
    );
    const picked = require("./voice-install.cjs").bootModel({
      requested: "auto",
      installed,
      ...(STT_SIZES.includes(planned) ? { planned } : {}),
    }).model;
    return STT_SIZES.includes(picked) ? picked : "base";
  } catch {
    return "base";
  }
}

async function speechSelfTest(env) {
  const found = await resolvePython();
  if (!found) {
    return {
      ok: true,
      skipped: true,
      detail: "skipped: no Python interpreter for the speech self-test",
      av: null,
    };
  }
  const runResult = await run(
    found.exe,
    [...(found.prefix || []), sttScript(), "--self-test"],
    600000,
    env,
  );
  const parsed = parseJsonLine(runResult.stdout);
  if (!parsed) {
    return {
      ok: false,
      skipped: false,
      detail: tail(runResult.stderr, "speech self-test did not return JSON"),
      av: null,
    };
  }
  if (parsed.skipped) {
    return {
      ok: true,
      skipped: true,
      detail: `skipped: ${parsed.reason || "speech model is not installed"} · audio path verified`,
      engine: parsed.engine || "",
      model: parsed.model || "",
      loadMs: parsed.loadMs || 0,
      transcribeMs: parsed.transcribeMs || 0,
      av: parsed.av || null,
    };
  }
  if (!parsed.ok) {
    return {
      ok: false,
      skipped: false,
      detail: parsed.error || parsed.reason || "transcription failed",
      engine: parsed.engine || "",
      model: parsed.model || "",
      loadMs: parsed.loadMs || 0,
      transcribeMs: parsed.transcribeMs || 0,
      av: parsed.av || null,
    };
  }
  return {
    ok: true,
    skipped: false,
    detail: `${parsed.engine} · ${parsed.model} · load ${parsed.loadMs}ms · transcribe ${parsed.transcribeMs}ms`,
    engine: parsed.engine || "",
    model: parsed.model || "",
    loadMs: parsed.loadMs || 0,
    transcribeMs: parsed.transcribeMs || 0,
    av: parsed.av || null,
  };
}

/**
 * Only the normal input level (peak 0.5) decides whether the ear works. The two quiet levels (0.05, 0.008) are a
 * measure of a very quiet microphone, not a fault of the engine: a healthy ear can miss a clip at 0.8% of full scale,
 * and one such miss used to turn the whole voice red. They stay in the list, as advice.
 */
const REQUIRED_HEARING_PEAK = 0.5;
const levelRequired = (level) => Number(level) >= REQUIRED_HEARING_PEAK;

/**
 * Spoken clip -> WAV -> denoise -> Whisper at three input levels. One check per
 * level so the diagnostics screen shows PASS or FAIL for each. A machine with no
 * synthesiser or no speech model gets one visible skip, never a pass.
 */
async function hearingSelfTest(env) {
  const found = await resolvePython();
  if (!found) {
    return [
      {
        id: "hearing-self-test",
        label: "hearing self-test",
        ok: true,
        required: false,
        detail: "skipped: no Python interpreter",
      },
    ];
  }
  const runResult = await run(
    found.exe,
    [
      ...(found.prefix || []),
      sttScript(),
      "--hearing-self-test",
      // FRIDAY's own voice speaks the test clip when its folder is known (else the kernel finds it under FRIDAY_ROOT).
      ...(env?.FRIDAY_VOICE_DIR ? ["--voice-dir", String(env.FRIDAY_VOICE_DIR)] : []),
    ],
    600000,
    env,
  );
  const parsed = parseJsonLine(runResult.stdout);
  if (!parsed) {
    return [
      {
        id: "hearing-self-test",
        label: "hearing self-test",
        ok: false,
        required: true,
        detail: tail(runResult.stderr, "hearing self-test did not return JSON"),
      },
    ];
  }
  if (parsed.skipped) {
    return [
      {
        id: "hearing-self-test",
        label: "hearing self-test",
        ok: true,
        required: false,
        detail: `skipped: ${String(parsed.reason || "not available").slice(0, 160)}`,
      },
    ];
  }
  const rows = (parsed.levels || []).map((row) => hearingRow(row, parsed.engine));
  // The live clean-up chain of a real turn reads the middle level once more: never required, it says what the chain did.
  if (parsed.chain && typeof parsed.chain === "object") {
    rows.push({
      ...hearingRow(parsed.chain, parsed.engine),
      id: "hearing-chain",
      label: `hearing through the live clean-up chain (${parsed.engine})`,
      required: false,
    });
  }
  return rows;
}

/**
 * The facts a hearing row reads back: model, device, language with its probability, the average log probability and
 * the gain the clean-up applied. Missing facts are left out.
 */
function hearingFacts(row) {
  const parts = [];
  const model = String(row.model || "").slice(0, 40);
  const device = String(row.device || "").slice(0, 12);
  if (model || device) parts.push([model, device].filter(Boolean).join(" on "));
  if (row.language) {
    const p = Number(row.languageProbability);
    parts.push(
      `language ${String(row.language).slice(0, 8)}${Number.isFinite(p) ? ` ${p.toFixed(2)}` : ""}`,
    );
  }
  const logprob = Number(row.avgLogprob);
  if (row.avgLogprob !== null && row.avgLogprob !== undefined && Number.isFinite(logprob))
    parts.push(`avg logprob ${logprob.toFixed(2)}`);
  const gain = Number(row.gainDb);
  if (row.gainDb !== undefined && Number.isFinite(gain)) parts.push(`gain ${gain.toFixed(1)} dB`);
  return parts.join(" · ");
}

/**
 * One row of the process-based hearing test. A row the kernel marks `advice` (a robotic espeak clip that was not
 * heard) is advice: it never fails the check.
 */
function hearingRow(row, engine) {
  const facts = hearingFacts(row);
  const advice = row.advice === true;
  return {
    id: `hearing-level-${row.level}`,
    label: `hearing at peak ${row.level} (${engine})`,
    ok: Boolean(row.ok) || advice,
    required: advice ? false : levelRequired(row.level),
    ...(advice ? { advice: true } : {}),
    detail: `${
      row.ok
        ? `heard "${String(row.text).slice(0, 80)}" in ${row.ms}ms${row.denoiseNote ? ` · ${row.denoiseNote}` : ""}`
        : `${advice ? "advice (robotic test voice): " : ""}${row.dropCode || row.sttClass || "empty"}: ${String(row.error || row.text || "nothing heard").slice(0, 120)}${row.recogniser ? ` · ${row.recogniser}${row.model ? ` ${row.model}` : ""}` : ""}`
    }${facts ? ` · ${facts}` : ""}`.slice(0, 400),
  };
}

const LOOP_PHRASE = "Friday, what time is it";
const LOOP_WORDS = ["friday", "what", "time"];
const LOOP_LEVELS = [0.5, 0.05, 0.008];
const LOOP_RATE = 16000;
/** One spoken clip is at most this many seconds of samples (a runaway voice answer is not decoded). */
const LOOP_MAX_SECONDS = 20;

/** 16-bit mono PCM at `rate` to float samples at 16 kHz (linear interpolation: the test clip, not a recording). */
function pcm16To16k(pcm, rate) {
  const source = Math.floor(pcm.length / 2);
  const from = Number.isFinite(rate) && rate >= 8000 && rate <= 192000 ? rate : 24000;
  const count = Math.min(Math.floor((source * LOOP_RATE) / from), LOOP_RATE * LOOP_MAX_SECONDS);
  const out = new Float32Array(count);
  for (let at = 0; at < count; at += 1) {
    const position = (at * from) / LOOP_RATE;
    const left = Math.floor(position);
    const right = Math.min(left + 1, source - 1);
    const weight = position - left;
    out[at] =
      (pcm.readInt16LE(left * 2) * (1 - weight) + pcm.readInt16LE(right * 2) * weight) / 32768;
  }
  return out;
}

/** A 16 kHz mono WAV from float samples scaled so the loudest one sits at `peak`. */
function wavAtPeak(samples, peak) {
  let top = 0;
  for (const value of samples) top = Math.max(top, Math.abs(value));
  const gain = top > 0 ? peak / top : 0;
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + samples.length * 2, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(LOOP_RATE, 24);
  bytes.writeUInt32LE(LOOP_RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, at) => {
    const scaled = Math.max(-1, Math.min(1, value * gain));
    bytes.writeInt16LE(Math.round(scaled * 32767), 44 + at * 2);
  });
  return bytes;
}

/**
 * The silent loopback: FRIDAY's own voice speaks the test phrase into memory (never to a speaker), and the clip, at
 * three input levels, goes to the speech worker that is already running. No microphone, no speaker, no second model
 * load, so it tests the engine the app really uses. `speakPcm` and `transcribe` are injected (the main process gives
 * the local voice and the live ear). Null means the loopback could not run and the caller keeps the process-based
 * test; it never fakes a pass. Quiet levels are advice only (`levelRequired`).
 */
async function loopbackHearing({ speakPcm, transcribe, levels = LOOP_LEVELS } = {}) {
  if (typeof speakPcm !== "function" || typeof transcribe !== "function") return null;
  let spoken;
  try {
    spoken = await speakPcm({ text: LOOP_PHRASE, lang: "en" });
  } catch (error) {
    return {
      skipped: `the local voice could not speak the test phrase: ${String(error?.message || error).slice(0, 120)}`,
    };
  }
  if (!spoken?.ok || !Buffer.isBuffer(spoken.pcm) || spoken.pcm.length < 4) {
    return { skipped: String(spoken?.reason || "the local voice gave no audio").slice(0, 160) };
  }
  const clip = pcm16To16k(spoken.pcm, Number(spoken.sampleRate));
  const rows = [];
  let engine = "faster-whisper";
  for (const level of levels) {
    const started = Date.now();
    let result;
    try {
      result = await transcribe({
        audioBytes: wavAtPeak(clip, level),
        mime: "audio/wav",
        language: "en",
        // The test phrase is English: the decode is locked to English (no language guess, no Hindi ear).
        lock: "en",
        localOnly: true,
        provisional: true,
        utteranceId: "voice-selftest",
      });
    } catch (error) {
      result = { ok: false, reason: "failed", error: String(error?.message || error) };
    }
    if (result?.reason === "busy" || result?.reason === "not-ready") {
      return {
        busy: true,
        skipped: `the speech engine was busy (${result.reason}), so the hearing check waits for the next run`,
      };
    }
    if (result?.engine) engine = String(result.engine);
    const text = String(result?.text || "");
    const heard = new Set(
      text.split(/\s+/).map((word) => word.replace(/[.,!?;:'"]/g, "").toLowerCase()),
    );
    const hit = LOOP_WORDS.filter((word) => heard.has(word));
    const ok = result?.ok === true && hit.length >= 2;
    rows.push({
      level,
      ok,
      transcribed: result?.ok === true,
      text: text.trim().slice(0, 80),
      ms: Date.now() - started,
      detail: ok
        ? `heard "${text.slice(0, 80)}" in ${Date.now() - started}ms`
        : result?.ok === true
          ? `${text.trim() ? "misheard" : "empty"}: ${text.trim().slice(0, 80) || "nothing heard"}${result.emptyReason ? ` (${String(result.emptyReason).slice(0, 60)})` : ""}`
          : `${String(result?.sttClass || result?.reason || "failed")}: ${String(result?.error || "the speech engine did not answer").slice(0, 120)}`,
    });
  }
  return { engine, rows };
}

/**
 * The loopback in plain words: what FRIDAY's voice said (silently, into memory) and what the running ear read back.
 * Nothing is played and no microphone is opened, so it says what the engines did, not what a room would do.
 */
function loopbackSummary(loop) {
  const read = loop.rows.find((row) => row.ok) || loop.rows.find((row) => row.text);
  const back = read?.text ? `read it back as "${read.text}"` : "returned no words for it";
  return `${loop.engine}: FRIDAY's own voice said "${LOOP_PHRASE}" silently (no speaker, no microphone) and the ear ${back}`;
}

/** The hearing rows of a loopback, in the shape and ids the process-based test uses. */
function loopbackRows(loop) {
  return loop.rows.map((row) => ({
    id: `hearing-level-${row.level}`,
    label: `hearing at peak ${row.level} (${loop.engine})`,
    ok: row.ok,
    required: levelRequired(row.level),
    detail: row.detail,
  }));
}

/**
 * @returns {Promise<{ok:boolean, python:string|null, checks:Array<{id:string,label:string,ok:boolean,detail:string}>}>}
 */
/**
 * Every folder a speech size is looked for: the FRIDAY folder in use, then the staging folder setup and the build
 * recorded. The check reports these so a "not installed" answer says where it looked.
 */
function searchedFolders(root) {
  const folders = [];
  if (root) folders.push(path.join(root, "cache", "stt"));
  try {
    const staged = require("./staged-assets.cjs");
    for (const dir of staged.candidates(root || "")) folders.push(path.join(dir, "cache", "stt"));
  } catch {
    /* no staging record: only the FRIDAY folder counts */
  }
  return folders;
}

/**
 * @param {object} options
 * @param {boolean} [options.download] A check is read-only: it never fetches or deletes a weight. Only the repair
 *   (`voice:repair`) downloads, through `electron/stt.cjs`. `download: true` is kept for the build's readiness run.
 */
async function verifyVoiceRuntime({
  loadModel = true,
  model = "",
  download = false,
  loading = null,
  cudaBlocked = false,
  cudaBlock = null,
  hardwareFacts,
  nvidiaSmi,
  cudaRuntimeReady,
  gpuEnv,
  live,
} = {}) {
  // A speech model load in flight (the live ear starting): nothing here loads a second copy beside it.
  if (loading && typeof loading === "object") loadModel = false;
  // The resident ear's own size when one is loaded, else the size Auto loads on this PC.
  const residentModel = typeof live?.resident === "function" ? live.resident()?.model : "";
  let size = STT_SIZES.includes(model)
    ? model
    : STT_SIZES.includes(residentModel)
      ? residentModel
      : liveAutoSize(String(gpuEnv?.FRIDAY_STT_PLAN_SIZE || ""));
  let prepared = null;
  const checks = [];
  // The speech worker the app listens with, when it is loaded (`live.resident()`): the checks then ask it, so no
  // second copy of the model is loaded beside it and the verdict is about the engine in use. Never started here.
  const resident = typeof live?.resident === "function" ? live.resident() : null;
  const found = await resolvePython();
  if (!found) {
    return {
      ok: false,
      python: null,
      checks: [
        {
          id: "python",
          label: "Python runtime",
          ok: false,
          detail: "no supported Python interpreter was found",
        },
      ],
    };
  }
  const exe = found.exe;
  const prefix = found.prefix || [];
  checks.push({
    id: "python",
    label: "Python runtime",
    ok: true,
    detail: `${found.executable} (${found.version})`,
  });

  // What this PC can carry (the 16 GB budget) and what setup would fetch or leave out: one informational row, so a small
  // or slow PC is named, not guessed. Nothing is downloaded.
  try {
    const weightsApi = require("./voice-weights.cjs");
    // The main process passes the shared detected facts (electron/hardware.cjs hardwareFacts, already resolved); the speech
    // size follows the card's TOTAL video memory only, never what a chat model holds. Without them this is today's nvidia-smi-only read.
    const plan = weightsApi.voiceInstallPlan(
      paths.root() || "",
      weightsApi.probeHardware({
        ...(typeof hardwareFacts === "function" ? { hardwareFacts } : {}),
        ...(typeof nvidiaSmi === "function" ? { nvidiaSmi } : {}),
        ...(cudaRuntimeReady === true ? { cudaRuntimeReady: true } : {}),
        // A CUDA death of the speech worker keeps this row on the CPU too, as the live plan does.
        ...(cudaBlocked ? { cudaBlocked: true } : {}),
      }),
      {
        exists: (file) => fs.existsSync(file),
      },
    );
    const budget = plan.budget;
    const counts = (state) => plan.items.filter((item) => item.state === state);
    const skipped = counts("skipped").map((item) => `${item.id} (${item.reason})`);
    checks.push({
      id: "voice-budget",
      label: "voice budget for this PC",
      ok: true,
      optional: true,
      required: false,
      detail:
        `${budget.profile}: ${budget.sttSize} ${budget.sttCompute} on the ${budget.sttDevice === "cuda" ? "GPU" : "CPU"}, up to ${budget.speechBudgetGb} GB for speech, ${budget.maxResidentModels} models resident, idle unload after ${Math.round(budget.idleUnloadMs / 60000)} min; ${counts("on-disk").length} planned model(s) on disk, ${counts("download").length} to fetch${skipped.length ? `, skipped: ${skipped.join("; ")}` : ""}`.slice(
          0,
          600,
        ),
    });
  } catch {
    /* the budget is advice; the checks below do not depend on it */
  }

  // The speech card block (electron/stt.cjs cudaBlockInfo): when, why and which kind. Advice: the Retry on GPU button clears it.
  if (cudaBlock && typeof cudaBlock === "object") {
    checks.push({
      id: "gpu-speech",
      label: "GPU speech",
      ok: true,
      required: false,
      optional: true,
      detail: `the speech model runs on the CPU: ${String(cudaBlock.cause || "the card failed").slice(0, 160)} (${String(cudaBlock.kind || "unknown")}, since ${String(cudaBlock.at || "").slice(0, 19)}); Retry on GPU clears it`,
    });
  }

  const whisperImport = await run(
    exe,
    [...prefix, "-c", "import faster_whisper;print(faster_whisper.__version__)"],
    60000,
  );
  checks.push({
    id: "stt-import",
    label: "import faster_whisper",
    ok: whisperImport.ok,
    detail: whisperImport.ok
      ? `faster-whisper ${whisperImport.stdout.trim()}`
      : tail(whisperImport.stderr, "faster_whisper could not be imported"),
  });

  if (whisperImport.ok && loadModel) {
    const weights = require("./voice-weights.cjs");
    // Checking the voice must not start a download: when the size asked for is not on disk but another
    // speech size is (the build fetched it), the check runs on that one. Only a PC with none fetches.
    const onDisk = weights.installedSizes(paths.root() || "", (file) => fs.existsSync(file));
    const asked = size;
    size = weights.nearestInstalled(size, onDisk) || size;
    // Without `download` there is no downloader and no verify pass: a size on disk is used as it is (the hashed pin
    // rows below report a damaged file), a missing one is reported, and nothing is fetched or removed here.
    prepared = await weights.ensureSttWeights(size, paths.root() || "", {
      exists: (file) => fs.existsSync(file),
      ...(download
        ? { downloadModel: require("./model-download.cjs").downloadModel, verify: "hash" }
        : {}),
    });
    if (prepared.ok && size !== asked) {
      prepared = { ...prepared, note: `${asked} is not installed, so ${size} listens` };
    }
    let pinRows = [];
    if (prepared.ok) {
      pinRows = await weights.pinChecks(paths.root() || "", {
        exists: (file) => fs.existsSync(file),
        hash: true,
      });
      checks.push(...pinRows);
      // The voice language packs (English, Hindi, Hinglish): one optional row each, from the same pin rows.
      checks.push(
        ...(await weights.packChecks(paths.root() || "", {
          exists: (file) => fs.existsSync(file),
          pinRows,
        })),
      );
    }
    if (!prepared.ok) {
      checks.push({
        id: "stt-model",
        label: "speech model loads",
        ok: false,
        detail: download
          ? prepared.error || "speech weights are not on disk"
          : "no speech model is installed on this PC yet",
      });
    } else if (resident) {
      checks.push({
        id: "stt-model",
        label: "speech model loads",
        ok: true,
        detail: `model "${resident.model || size}" is loaded in the running speech engine${prepared.note ? ` · ${prepared.note}` : ""}`,
      });
    } else {
      const load = await run(
        exe,
        [...prefix, sttScript(), "--load-probe", "--model", size],
        600000,
        sttEnv(size, prepared, gpuEnv),
      );
      const parsed = parseJsonLine(load.stdout);
      checks.push({
        id: "stt-model",
        label: "speech model loads",
        ok: Boolean(parsed?.ok),
        detail: parsed?.ok
          ? `model "${parsed.model}" loaded in ${parsed.elapsedMs}ms${prepared.note ? ` · ${prepared.note}` : ""}`
          : tail(parsed?.error || load.stderr, "the speech model could not be loaded"),
      });
      // The model folders themselves: a folder that passed its hashed pin check is certified (so the next pinned
      // revision keeps it as `.prev`), files the pin does not list are named, and a kept previous revision is offered
      // for restore when the current one failed its pin or did not load.
      checks.push(
        ...(await weights.folderChecks(paths.root() || "", {
          exists: (file) => fs.existsSync(file),
          pinRows,
          adopt: true,
          loadFailed: parsed?.ok ? [] : [weights.STT_CATALOG[size]].filter(Boolean),
        })),
      );
    }
  } else if (loadModel) {
    checks.push({
      id: "stt-model",
      label: "speech model loads",
      ok: false,
      detail: "skipped — faster_whisper is not importable",
    });
  }

  const ttsImport = await run(
    exe,
    [...prefix, "-c", "import edge_tts;print(edge_tts.__version__)"],
    60000,
  );
  checks.push({
    id: "tts-import",
    label: "import edge_tts",
    ok: ttsImport.ok,
    detail: ttsImport.ok
      ? `edge-tts ${ttsImport.stdout.trim()}`
      : tail(ttsImport.stderr, "edge_tts could not be imported"),
  });

  if (ttsImport.ok) {
    const voices = await run(exe, [...prefix, "-m", "edge_tts", "--list-voices"], 90000);
    const names = (voices.stdout.match(/\b[a-z]{2}-[A-Z]{2}-\w+Neural\b/g) || []).filter(Boolean);
    checks.push({
      id: "tts-voice",
      label: "a neural voice is available",
      ok: names.length > 0,
      detail: names.length
        ? `${names.length} voices · e.g. ${names.slice(0, 2).join(", ")}`
        : tail(voices.stderr, "edge-tts returned no voices"),
    });
  } else {
    checks.push({
      id: "tts-voice",
      label: "a neural voice is available",
      ok: false,
      detail: "skipped — edge_tts is not importable",
    });
  }

  const local = await run(exe, [...prefix, runtimeScript(), "--check"], 60000);
  const stages = local.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(PASS|FAIL|OPTIONAL)\s+\S+/.test(line));
  if (!stages.length) {
    checks.push({
      id: "voice-check",
      label: "voice self-check",
      ok: false,
      required: false,
      detail: tail(local.stderr, "voice runtime did not print a stage"),
    });
  } else {
    for (const line of stages) {
      const optional = line.startsWith("OPTIONAL");
      const ok = line.startsWith("PASS");
      const rest = line.slice(line.indexOf(" ") + 1).trim();
      const id = rest.split(/\s+/)[0] || "stage";
      // The runtime already writes "optional - not installed" in its line; say it once, not three times.
      const name = rest.replace(/\s*optional\s*-\s*not installed\s*/gi, " ").trim() || id;
      checks.push({
        id,
        label: optional ? `${name} (optional, not installed)` : rest,
        ok,
        optional,
        installId: OPTIONAL_INSTALL[id] || "",
        required: false,
        detail: optional ? "not installed; optional, voice works without it" : line,
      });
    }
  }

  // Smart Turn: the kernel line only says the file is present. Open it with the pinned signature self-test, and
  // replace that row with the answer (red when the file does not load).
  const turnAt = checks.findIndex(
    (check) => check.id === "smart-turn" && check.ok && !check.optional,
  );
  if (turnAt >= 0) {
    const loaded = await require("./voice-weights.cjs").smartTurnLoadCheck(paths.root() || "", {
      exists: (file) => fs.existsSync(file),
      runSelfTest: runPinSelfTest(exe, prefix),
    });
    if (loaded) checks[turnAt] = loaded;
  }

  // The optional pins (denoiser, speaker model, Hindi Vaani ear): installed ones open and run one pass, the rest offer
  // their install button. Never required, and a green row does not mean the engine is used (see voice-pins.cjs SELF_TESTS).
  checks.push(
    ...(await require("./voice-weights.cjs").pinSelfTests(paths.root() || "", {
      exists: (file) => fs.existsSync(file),
      runSelfTest: runPinSelfTest(exe, prefix),
    })),
  );

  checks.push(await runtimeRow(exe, prefix));
  checks.push(
    ...(await ownEarsRows(exe, prefix, run, { hinglishPro: true, root: paths.root() || "" })),
  );

  // Through the running engine when it is loaded (silent, no second load); otherwise the process-based tests, on the same
  // device the live worker uses.
  const loop = resident && !loading ? await loopbackHearing(live) : null;
  let speech = { ok: true, skipped: true, detail: "", av: null };
  if (loop?.rows) {
    const answered = loop.rows.some((row) => row.transcribed);
    speech = {
      ok: answered,
      skipped: false,
      detail: answered
        ? loopbackSummary(loop)
        : loop.rows[0]?.detail || "the running speech engine did not answer",
      av: null,
    };
    checks.push({
      id: "stt-transcribe",
      label: "speech transcription",
      ok: speech.ok,
      required: true,
      detail: speech.detail,
    });
    checks.push(...loopbackRows(loop));
  } else if (loop?.busy || (!loadModel && !resident)) {
    // Busy, or the caller asked for no model load (a load of the live ear is in flight): a visible skip, never a pass.
    const loadingLine =
      loading && typeof loading === "object"
        ? `speech model loading (${String(loading.stage || "loading").slice(0, 20)}${Number.isFinite(Number(loading.seconds)) ? `, ${Math.round(Number(loading.seconds))} s` : ""})`
        : "";
    const detail = `skipped: ${loop?.skipped || loadingLine || "the speech engine is loading; the check runs again when it is ready"}`;
    checks.push({
      id: "stt-transcribe",
      label: "speech transcription",
      ok: true,
      required: false,
      detail,
    });
    checks.push({
      id: "hearing-self-test",
      label: "hearing self-test",
      ok: true,
      required: false,
      detail,
    });
  } else {
    speech = await speechSelfTest(sttEnv(size, prepared, gpuEnv));
    checks.push({
      id: "stt-transcribe",
      label: "speech transcription",
      ok: speech.ok,
      required: !speech.skipped,
      detail: speech.detail,
    });
    checks.push(...(await hearingSelfTest(sttEnv(size, prepared, gpuEnv))));
  }
  if (speech.av && speech.av.installed && !speech.av.ok) {
    checks.push({
      id: "av-pin",
      label: "PyAV range",
      ok: false,
      required: true,
      detail: `${speech.av.reason}. ${speech.av.fix}`,
    });
  } else if (speech.av) {
    checks.push({
      id: "av-pin",
      label: "PyAV range",
      ok: true,
      required: false,
      detail: speech.av.installed
        ? `av ${speech.av.version} is inside ${speech.av.requirement}`
        : speech.av.reason,
    });
  }

  const requiredOk = checks.filter((check) => check.required !== false).every((check) => check.ok);
  return {
    ok: requiredOk,
    python: found.executable,
    checks,
    localReady: checks.some((check) => check.id === "local-tts" && check.ok),
    root: paths.root() || "",
    searched: searchedFolders(paths.root() || ""),
  };
}

/** The Doctor repair for a `rollback-<id>` row: put the previous verified revision of a voice model back. */
function restoreVoiceModel(catalogId) {
  return require("./voice-weights.cjs").restoreModel(paths.root() || "", String(catalogId || ""));
}

module.exports = {
  verifyVoiceRuntime,
  searchedFolders,
  runtimeRow,
  ownEarsRows,
  hinglishProRow,
  restoreVoiceModel,
  speechSelfTest,
  hearingSelfTest,
  hearingRow,
  pcm16To16k,
  wavAtPeak,
  loopbackHearing,
  loopbackRows,
  loopbackSummary,
  levelRequired,
  sttEnv,
  stagedSttEnv,
};
