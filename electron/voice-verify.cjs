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
          FRIDAY_ROOT: paths.root() || process.env.FRIDAY_ROOT || "",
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
function sttEnv(size, prepared) {
  const env = { FRIDAY_STT_MODEL: size };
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
  const folders = [...roots.filter(Boolean)];
  try {
    const pointer = require("./staged-assets.cjs").readPointer();
    if (pointer) folders.push(pointer);
  } catch {
    /* no staging record: only the folders given count */
  }
  for (const size of preferred) {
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

/** The size live listening picks on "auto" (electron/stt.cjs uses the same call). */
function liveAutoSize() {
  try {
    const picked = require("./voice-install.cjs").bootModel({ requested: "auto" }).model;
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
    [...(found.prefix || []), sttScript(), "--hearing-self-test"],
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
  return (parsed.levels || []).map((row) => ({
    id: `hearing-level-${row.level}`,
    label: `hearing at peak ${row.level} (${parsed.engine})`,
    ok: Boolean(row.ok),
    required: true,
    detail: row.ok
      ? `heard "${String(row.text).slice(0, 80)}" in ${row.ms}ms${row.denoiseNote ? ` · ${row.denoiseNote}` : ""}`
      : `${row.dropCode || row.sttClass || "empty"}: ${String(row.error || row.text || "nothing heard").slice(0, 120)}${row.recogniser ? ` · ${row.recogniser}${row.model ? ` ${row.model}` : ""}` : ""}`,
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
  hardwareFacts,
  nvidiaSmi,
  cudaRuntimeReady,
} = {}) {
  let size = STT_SIZES.includes(model) ? model : liveAutoSize();
  let prepared = null;
  const checks = [];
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
    } else {
      const load = await run(
        exe,
        [...prefix, sttScript(), "--load-probe", "--model", size],
        600000,
        sttEnv(size, prepared),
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

  const speech = await speechSelfTest(sttEnv(size, prepared));
  checks.push({
    id: "stt-transcribe",
    label: "speech transcription",
    ok: speech.ok,
    required: !speech.skipped,
    detail: speech.detail,
  });
  checks.push(...(await hearingSelfTest(sttEnv(size, prepared))));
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
  sttEnv,
  stagedSttEnv,
};
