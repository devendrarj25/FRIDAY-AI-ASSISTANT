/**
 * FRIDAY — Python kernel dependency installer (cross-platform wrapper).
 *
 * `npm run setup:python` runs this. It finds a supported Python runtime,
 * creates/reuses the live venv (selected FRIDAY folder runtime/.venv when a
 * folder is selected, otherwise <project>/.venv), installs
 * kernel/requirements.txt there — including the voice floors the app already
 * uses — then kernel/requirements-capabilities.txt (memory, devices, OCR,
 * Windows control extras the kernel already imports when present).
 *
 * Usage: node scripts/setup-python.cjs [--phase <csv>] [--force] [--help]
 *
 * `--phase` runs only the named phases, in this order: runtimes (setup step 4, Python packages and runtimes: venv, pip,
 * kernel and capability packages, import check, then the check of the voice runners, which `--phase voice-runtimes` also
 * runs alone), gpu-libs (step 5, GPU libraries: the CUDA 12 libraries and the GPU build of ONNX Runtime; on a
 * PC with no NVIDIA card, or whose plan keeps the CPU, one line and nothing else), engines (step 6, Model runners),
 * ollama-models and local-models (step 7, Chat models), voice-packs and voice-models (step 8, Voice packs and models;
 * the GPU speech proof runs at the end of voice-models, it needs the voice models). The model phases are handed to
 * scripts/prefetch-models.cjs under the same names. No flag runs every phase. `npm run setup` runs one stage per call and
 * neither fetches FRIDAY Core nor assembles FRIDAY weights (setup has no weights phase).
 * A model phase needs the venv, so a run without one stops with "run --phase runtimes first". The runtimes phase leaves a
 * verified stamp: while it is fresh (FRIDAY_VERIFIED_MINUTES, default 360) and every package is present, a run prints one
 * line and installs nothing; `--force` or FRIDAY_FORCE=1 runs it in full.
 */
const { spawnSync } = require("node:child_process");
/** The phases in the order `npm run setup` runs them, each with the setup step that runs it (`--help` prints this). */
const PHASE_STEPS = [
  ["runtimes", "step 4  Python packages and runtimes"],
  ["gpu-libs", "step 5  GPU libraries"],
  ["engines", "step 6  Model runners"],
  ["ollama-models", "step 7  Chat models (fast + best)"],
  [
    "local-models",
    "step 7  Chat models (fast + best): the memory model, and the tier's fallback chat file when a model cannot be pulled",
  ],
  ["voice-runtimes", "step 4 (a check inside runtimes)"],
  ["voice-packs", "step 8  Voice packs and models"],
  ["voice-models", "step 8  Voice packs and models"],
];
/**
 * What the voice runtimes check (inside the runtimes phase) checks, one row per runner: the module the kernel imports and the PyPI name that provides
 * it. The list is the third-party imports of the kernel's listen and speak modules (core/__tests__ and
 * kernel/tests/test_voice_runtime_imports.py fail when a voice module imports a package that is neither here nor named
 * as not installed by setup). `required` runners are what the default listening and speaking path cannot work without
 * (a missing one is a notice, never a stop): faster-whisper and av listen, Supertonic speaks, onnxruntime runs it,
 * numpy and soundfile carry its audio. An optional one (cloud voice edge-tts, a second ear, the echo canceller, the wake
 * word) is installed only when kernel/requirements*.txt lists it and is otherwise one NOTE line.
 */
const VOICE_RUNTIME_CHECKS = [
  { id: "faster-whisper", module: "faster_whisper", pip: "faster-whisper", required: true },
  { id: "av", module: "av", pip: "av", required: true },
  { id: "supertonic", module: "supertonic", pip: "supertonic", required: true },
  { id: "onnxruntime", module: "onnxruntime", pip: "onnxruntime", required: true },
  { id: "numpy", module: "numpy", pip: "numpy", required: true },
  { id: "soundfile", module: "soundfile", pip: "soundfile", required: true },
  { id: "edge-tts", module: "edge_tts", pip: "edge-tts", required: false },
  { id: "ctranslate2", module: "ctranslate2", pip: "ctranslate2", required: false },
  { id: "moonshine-voice", module: "moonshine_voice", pip: "moonshine-voice", required: false },
  { id: "sherpa-onnx", module: "sherpa_onnx", pip: "sherpa-onnx", required: false },
  { id: "sentencepiece", module: "sentencepiece", pip: "sentencepiece", required: false },
  { id: "pyaec", module: "pyaec", pip: "pyaec", required: false },
  {
    id: "aec-audio-processing",
    module: "aec_audio_processing",
    pip: "aec-audio-processing",
    required: false,
  },
  { id: "pymicro-wakeword", module: "pymicro_wakeword", pip: "pymicro-wakeword", required: false },
  { id: "sounddevice", module: "sounddevice", pip: "sounddevice", required: false },
];
/** What each runner does for the owner, printed with its row (keyed by the row id). */
const VOICE_RUNTIME_ROLES = {
  "faster-whisper": "listens (speech to text)",
  av: "decodes audio files",
  supertonic: "default speaking voice",
  onnxruntime: "runs the voice, VAD and noise models",
  numpy: "audio arrays",
  soundfile: "writes the spoken audio",
  "edge-tts": "cloud voice (opt-in)",
  ctranslate2: "speech engine of faster-whisper",
  "moonshine-voice": "small live ear",
  "sherpa-onnx": "Kokoro speaking voice runtime",
  sentencepiece: "Hindi punctuation model",
  pyaec:
    "echo canceller: measure-only in the kernel; live echo control is the browser's AEC3 and the renderer's own canceller",
  "aec-audio-processing":
    "echo canceller (Windows): measure-only in the kernel; live echo control is the browser's AEC3 and the renderer's own canceller",
  "pymicro-wakeword": "wake word: installed, not used yet; wake is matched on the transcript",
  sounddevice:
    "microphone and speaker access: installed, not used yet (the app captures in the renderer)",
};
/**
 * Third-party packages the kernel's voice modules import that setup does not install on purpose, with the reason: each is
 * fetched on demand with its model pack, or only the fine-tuning kit uses it. The import-coverage tests read this list.
 */
const VOICE_IMPORTS_NOT_INSTALLED_BY_SETUP = {
  onnx_asr: "the Hindi ear pack installs it with its model (optional)",
  pyrnnoise: "the optional RNNoise denoiser; the ONNX denoiser and the energy gate cover it",
  openwakeword: "an optional wake scorer, installed on demand",
  psutil: "only the voice benchmark worker uses it",
  peft: "only the voice fine-tuning kit uses it",
  torch: "only the voice fine-tuning kit uses it",
  transformers: "only the voice fine-tuning kit uses it",
  voxcpm:
    "only the optional FRIDAY Voice Designer uses it, installed on demand in its own environment",
};

if (process.argv.slice(2).some((arg) => arg === "--help" || arg === "-h")) {
  console.log(
    "usage: node scripts/setup-python.cjs [--phase <csv>] [--force] [--pip-check [--method index|declared]] [--help]",
  );
  console.log("");
  console.log("phases (the setup step that runs each):");
  for (const [name, step] of PHASE_STEPS) console.log(`  ${name.padEnd(15)} ${step}`);
  console.log("");
  console.log("no --phase runs every phase; --force runs verified phases again.");
  console.log(
    "--pip-check runs only the consistency check (pip check) and its repair; exit 0, 1, or 3 (nothing it can install).",
  );
  process.exit(0);
}
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
// A direct `npm run setup:python` has none of what setup-windows.ps1 exports: the Windows store's roots and proxy.
if (require.main === module) {
  require("./net-env.cjs").useSystemCa();
  require("./net-env.cjs").exportSystemProxySync();
}
// A tool an earlier step installed is on the registry PATH, not on the PATH this console started with.
if (require.main === module) require("./win-path.cjs").refreshWindowsPath();
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const paths = require("../electron/friday-paths.cjs");
const restored = paths.restoreCheckoutCollisions(root);
if (restored.length) {
  for (const row of restored) {
    console.log(
      `[FRIDAY] restored source folder ${row.from}/ -> ${row.to}/ (checkout must not be a data alias)`,
    );
  }
}
const kernelDir = paths.resolveKernelSource(root) || path.join(root, "kernel");
const req = path.join(kernelDir, "requirements.txt");
const win = process.platform === "win32";
const versions = JSON.parse(
  fs.readFileSync(path.join(root, "config", "toolchain-versions.json"), "utf8"),
);
const parts = (v) =>
  String(v || "")
    .split(".")
    .map((part) => Number(part) || 0);
const compare = (left, right) => {
  const a = parts(left);
  const b = parts(right);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  }
  return 0;
};
const supportedPython = (version) => compare(version, versions.pythonMinimum) >= 0;

const { PREFIX, formatBytes, countText } = require("./console-table.cjs");
const log = (m) => console.log(`${PREFIX} ${m}`);
const setupNotices = require("./setup-notices.cjs");
const { leave } = require("./leave.cjs");
const runtime = require("./python-runtime.cjs");
const verifiedStamp = require("./verified-stamp.cjs");
// A switch typed in CMD (`set FRIDAY_OFFLINE=1 && ...`) keeps the space before `&&`: it is read trimmed.
const { envFlag } = require("./doctor-probes.cjs");
// The phases of this run: scripts/python-runtime.cjs knows every one of them, voice-runtimes included (the alias that runs
// only the voice runner check, which the runtimes phase runs as its last rows).
const PHASE_FLAG = "--phase";
const VOICE_RUNTIMES = "voice-runtimes";
const GPU_LIBS = "gpu-libs";
const SETUP_PHASES = PHASE_STEPS.map(([name]) => name);
const phaseArgs = runtime.parsePhases(process.argv.slice(2));
if (phaseArgs.unknown.length) {
  console.error(
    `[FRIDAY] unknown phase: ${phaseArgs.unknown.join(", ")}. Use ${PHASE_FLAG} with: ${SETUP_PHASES.join(", ")}.`,
  );
  process.exit(2);
}
const wantsPhase = (name) => phaseArgs.phases.includes(name);
const modelPhases = phaseArgs.phases.filter((name) => runtime.MODEL_PHASES.includes(name));
/** True once this run installed or checked the packages itself (a model-phase run or a verified stamp says nothing of the kind). */
let ranRuntimes = false;
// Declared before the first top-level call: finishRun() runs at load time and reaches nvidiaCard() before later lines execute.
let cardMemo;
/**
 * Where the CUDA 12 libraries' install record points (package:cuda-libs in the install inventory): nvidia/cublas, the
 * folder that set alone owns, never the shared nvidia/ folder. The GPU ONNX Runtime bundles add their own folders under
 * nvidia/ (cuda_runtime, cufft, curand ...), and a record on nvidia/ read those as "changed", so a set that was in place
 * was counted as a download again. The inventory holds one path per item; cuDNN is proven by the load probe every run.
 */
const CUDA_LIBS_FOLDER = path.join("nvidia", "cublas");
// The resolver, the wheel store and the resolver's audit log find the FRIDAY folder through FRIDAY_ROOT (or the app's own
// paths). A CMD run finds the folder in the registry and does not export it, so the PyPI answers of the GPU wheels were read
// but never stored ("the index could not be read ...") and no resolve line reached logs/pin-resolver.jsonl. Export what this
// script already found, before anything resolves; its child processes inherit it.
if (win && !process.env.FRIDAY_ROOT) {
  try {
    const found = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
    if (found) process.env.FRIDAY_ROOT = found;
  } catch {
    /* no recorded folder yet: the steps that need it say so */
  }
}
// The stores of the browser, Ollama and Hugging Face for this run and everything it starts (electron/tool-places.cjs).
if (win)
  require("./electron-module.cjs")
    .load("tool-places.cjs")
    .applyToolPlaces({ root: process.env.FRIDAY_ROOT });
/** The venv's pip versions before this run's installs (one `pip list`), for the per-package record. Declared here for the same reason. */
let pipBefore = null;
let pyVersionMemo = "";
/** The marker-excluded packages already named in this process (noteNotHere). */
const notedOnce = new Set();
/** The wheel keys the resolver was asked about in this process (one ask each; the resolver dedupes by run id as well). */
const ortResolved = new Set();
/**
 * A missing capability package, an uncached speech model or a voice package is a NOTICE, never a stop: one line is
 * printed, the item is recorded (<root>/runtime/setup-notices.json, finished later from the Install Manager) and the
 * setup goes on. Only a real blocker (no Python, no venv, the core kernel packages, SQLite, a kernel that no longer
 * loads) still fails. A Windows PC that must be complete opts in with FRIDAY_SETUP_STRICT=1 (or the older
 * FRIDAY_PREFETCH_STRICT=1): then every item below stops the setup as before. Hosted CI and an offline build only report.
 */
const mustComplete =
  process.platform === "win32" &&
  !process.env.CI &&
  !process.env.GITHUB_ACTIONS &&
  !envFlag(process.env.FRIDAY_OFFLINE) &&
  setupNotices.isStrict();
const incomplete = [];
// Real blockers found late in the run (the final verdict fails on any of them, strict mode or not).
const blockers = [];
/** The FRIDAY folder the notice record lives in; "" (nothing recorded, the line is still printed) where there is none. */
function noticeRoot() {
  if (process.env.FRIDAY_ROOT) return process.env.FRIDAY_ROOT;
  if (!win) return "";
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
}
/** One NOTICE line and one record entry for an item that did not finish; it never stops the setup. */
function notice(entry) {
  return setupNotices.recordNotice(
    { repair: runtime.repairCommandFor(entry && entry.kind), ...entry },
    { root: noticeRoot(), log: (line) => console.log(line) },
  );
}
/**
 * Remember that `name` was verified just now (scripts/verified-stamp.cjs), so Doctor and the build print one line
 * instead of the same block again. Only while no real model or voice failure is open.
 */
function stampIfClean(name) {
  try {
    const open = setupNotices
      .readNotices(noticeRoot())
      .some(
        (entry) =>
          (entry.kind === "model" || entry.kind === "voice") && setupNotices.isRealFailure(entry),
      );
    if (!open) require("./verified-stamp.cjs").record(name, { root: noticeRoot(), by: "setup" });
  } catch {
    /* the stamp is a courtesy */
  }
}
/** The item verified: its older notice goes away. */
function noticeCleared(id) {
  setupNotices.clearNotice(id, { root: noticeRoot() });
}
/**
 * True when every model phase that `npm run setup` runs left a fresh verified stamp. scripts/prefetch-models.cjs records a
 * phase's stamp only when every row of that phase is ok and deletes it when one is not, so a fresh stamp for every phase means the whole
 * model step is done even though setup runs each phase in its own process (the one-process check alone never fires
 * there). The stamps carry their own fingerprints, so only their age is read here. Setup never places
 * FRIDAY's own weights, so there is no weights phase.
 */
function everyModelPhaseVerified() {
  try {
    const root = noticeRoot();
    if (!root) return false;
    const minutes = verifiedStamp.verifiedMinutes(process.env);
    return runtime.MODEL_PHASES.every((name) =>
      Boolean(verifiedStamp.fresh(name, minutes, { root, fingerprint: "" })),
    );
  } catch {
    return false;
  }
}
/**
 * `{ models, files }` (minutes) when the voice-models phase AND its runtime check (the speech load probe and the speak test,
 * stamp `voice-files`) were both verified a short while ago on this PC, else null; a forced run (`--force`, FRIDAY_FORCE=1)
 * is never reused. Read before the model phases run, so a phase that was really broken (no fresh stamp) is checked again.
 */
function voiceRuntimeStillVerified() {
  try {
    const rootDir = noticeRoot();
    const argv = process.argv.slice(2);
    // Trimmed: CMD's `set FRIDAY_FORCE=1 && ...` keeps the space before `&&` in the value.
    if (
      !rootDir ||
      argv.includes("--force") ||
      String(process.env.FRIDAY_FORCE ?? "").trim() === "1"
    )
      return null;
    const minutes = verifiedStamp.verifiedMinutes(process.env);
    const options = { root: rootDir, fingerprint: "" };
    const models = verifiedStamp.fresh("voice-models", minutes, options);
    const files = verifiedStamp.fresh("voice-files", minutes, options);
    return models && files ? { models: models.minutes, files: files.minutes } : null;
  } catch {
    return null;
  }
}
/** A run that is not the last model phase: when every phase before it left its stamp, the model step is done. */
function settleModelStepFromStamps() {
  if (!everyModelPhaseVerified()) return;
  noticeCleared("model:setup");
  stampIfClean("models");
}
// Newest official release of every package setup installs, asked at most once a day (scripts/update-policy.cjs).
// A package that is not requested keeps the version it has (only-if-needed); a newest release that cannot be
// installed falls through to the methods below, so the installed, supported one stays and nothing fails.
const updatePolicy = require("./update-policy.cjs");
// Every run looks for newer releases once (the run id is shared by setup, Doctor and the build); off under CI or offline.
const upgradeDue = updatePolicy.dueThisRun("python-packages");
let upgradeTried = false;
{
  // A FRIDAY_PYTHON left over from an older install must not win over the Python this setup creates.
  const stale = require("./explicit-python.cjs").dropStalePython(process.env);
  if (stale) {
    console.log(
      `[FRIDAY] NOTE FRIDAY_PYTHON points at ${stale}, which does not exist; ignoring it and using the Python this setup prepares. Remove that variable (Windows: Settings, System, About, Advanced system settings, Environment Variables) so it stops appearing.`,
    );
  }
}
// pip prints a "Requirement already satisfied" line per package and redraws a progress bar per wheel,
// which floods (and, redrawn, flickers) a console; quiet pip prints the errors and one summary line.
// PIP_NO_INPUT keeps it from ever waiting on a prompt. A caller's own PIP_* choice wins.
// pip keeps its downloads in .cache/pip (a hosted CI run keeps pip's own cache), so the wheels of this step are not fetched
// again by the offline wheelhouse of step 9 (scripts/wheelhouse.cjs reads the same folder).
const quietPip = {
  // pip's own 15 s socket timeout and 5 retries read a slow first byte as a failed method: every method gets the long ones.
  ...require("./net-env.cjs").pipNetworkEnv(),
  PIP_QUIET: "1",
  PIP_PROGRESS_BAR: "off",
  PIP_NO_INPUT: "1",
  ...(process.env.CI || process.env.GITHUB_ACTIONS
    ? {}
    : { PIP_CACHE_DIR: path.join(__dirname, "..", ".cache", "pip") }),
};
const rawRun = (exe, args, opts = {}) =>
  spawnSync(exe, args, {
    stdio: "inherit",
    shell: false,
    cwd: root,
    ...opts,
    env: {
      ...quietPip,
      ...require("./core-env.cjs").buildJobsEnv(),
      ...process.env,
      ...(opts.env || {}),
    },
  });
// pip draws no bar when its output is piped and it is run quiet, so a package install that takes minutes (the
// 1 GB CUDA libraries, the capability packages) looked like a hung window. A "still working" line with the time,
// the size so far and the speed prints beside it (scripts/with-activity.cjs); the pip command itself is unchanged.
// Every pip install ends with one line, `√ pip  done in 44s · 311 MB · 7.1 MB/s` (a console shows the live line instead).
const isPipInstall = (args) => args.includes("pip") && args.includes("install");
// A `pip download` (the GPU ONNX Runtime wheel, the rollback copy of the CPU wheel) fetches hundreds of MB the same way: it
// runs under the same live line and the same pip step limits (idle and hard stop), never as a silent plain spawn.
const isPipDownload = (args) => args.includes("pip") && args.includes("download");
const run = (exe, args, opts = {}) =>
  args.includes("--require-hashes") && opts.summary === undefined
    ? runHashed(exe, args, opts)
    : isPipInstall(args) || isPipDownload(args)
      ? pipCounted(exe, args, opts, () =>
          require("./with-activity.cjs").withActivityCommand(
            "pip",
            pipStepWatch(exe, args),
            exe,
            args,
            { cwd: opts.cwd || root, env: { ...quietPip, ...process.env, ...(opts.env || {}) } },
            { combine: "max", summary: opts.summary !== false, limit: "pip" },
          ),
        )
      : rawRun(exe, args, opts);
/**
 * The run's byte counter (electron/run-bytes.cjs) for one pip step that reaches the network: the new files of pip's http
 * cache are what it fetched now (a cache hit writes nothing). A `--no-index` install reads a local folder (the wheel pool,
 * which fetch-file already counted) and is not measured. Counted as `pip`; never changes the step's result.
 */
function pipNetDirs(exe, opts = {}, deps = {}) {
  const env = { ...quietPip, ...process.env, ...(opts.env || {}) };
  // pip turns its cache off for any value of PIP_NO_CACHE_DIR: nothing is written, nothing is measured.
  if (String(env.PIP_NO_CACHE_DIR || "")) return [];
  const cache =
    env.PIP_CACHE_DIR ||
    (deps.pipWatchDirs || require("./with-activity.cjs").pipWatchDirs)("", env)[0];
  return (deps.runBytes || require("./electron-module.cjs").load("run-bytes.cjs")).pipHttpCacheDirs(
    cache || "",
  );
}
function pipCounted(exe, args, opts, step, deps = {}) {
  if (args.includes("--no-index")) return step();
  let watch = null;
  try {
    const bytes = deps.runBytes || require("./electron-module.cjs").load("run-bytes.cjs");
    watch = bytes.cacheWatch(
      "pip",
      () => ({ files: pipNetDirs(exe, opts, { ...deps, runBytes: bytes }) }),
      {
        root: noticeRoot(),
      },
    );
  } catch {
    watch = null;
  }
  const result = step();
  try {
    if (watch) watch.finish();
  } catch {
    /* a counter that fails only means a smaller number */
  }
  return result;
}
/** The name a pinned pip step goes by in its closing line: the bundle's own name, else the pinned list's folder or file. */
function hashedLabel(args) {
  const at = args.indexOf("-r");
  const file = at >= 0 ? String(args[at + 1] || "") : "";
  const base = path.basename(file).replace(/-pinned\.txt$/, "");
  const key = base === "requirements.txt" ? path.basename(path.dirname(file)) : base;
  const bundle = typeof PIP_BUNDLES === "object" && PIP_BUNDLES ? PIP_BUNDLES[key] : null;
  return (
    (bundle && bundle.id) ||
    {
      "cuda-libs": "CUDA 12 libraries",
      "ort-gpu": "onnxruntime-gpu wheel",
      kernel: "kernel packages",
      capabilities: "capability packages",
    }[key] ||
    key ||
    "pinned wheels"
  );
}

/** Bytes the hashed pip installs of this run reported (the largest watched folder's growth per install): the runtimes tally. */
let installedBytes = 0;

/**
 * A pip step whose files are pinned by SHA-256 (`--require-hashes`: the CUDA libraries, the GPU ONNX Runtime): it ends
 * with one line holding the size, the time, the speed and the hash check, `√ CUDA 12 libraries  done in 1m41s · 1.7 GB ·
 * 17.0 MB/s · sha256 ok`. On a console the live line already closes the step, so only the hash check is added.
 */
function runHashed(exe, args, opts = {}) {
  const activity = require("./with-activity.cjs");
  const label = hashedLabel(args);
  const watch = pipStepWatch(exe, args);
  const began = Date.now();
  const result = run(exe, args, { ...opts, summary: false });
  if (result.error || result.status !== 0) return result;
  const live = activity.liveWanted();
  let bytes = 0;
  try {
    bytes = require("./electron-module.cjs")
      .load("activity.cjs")
      .sizeOfAll(watch, "max", began - 1000);
  } catch {
    /* the line then holds the time and the hash check only */
  }
  // A `pip download` (a wheel fetched and hashed before it is installed) is not an install: its line says so, so the
  // pinned wheel's two steps (download, then install from the folder) never print the same sentence twice.
  const downloadOnly = args.includes("download");
  if (!downloadOnly) installedBytes += bytes;
  console.log(
    live
      ? `[FRIDAY] ${label}: ${downloadOnly ? "wheel downloaded, SHA-256 checked" : "SHA-256 checked for every file"}`
      : runtime.installDoneLine({ label, ms: Date.now() - began, bytes, sha: true }),
  );
  return result;
}
/**
 * The folders a pip step writes to: pip's cache and the venv, plus the `-d` folder of a `pip download`, so the live line
 * of a wheel download shows its real size and speed.
 */
function pipStepWatch(exe, args) {
  const dirs = require("./with-activity.cjs").pipWatchDirs(exe);
  const at = args.indexOf("-d");
  const download = args.includes("pip") && args.includes("download");
  const dest = download && at >= 0 ? String(args[at + 1] || "") : "";
  return dest && !dirs.includes(dest) ? [...dirs, dest] : dirs;
}
/** Exit 0 when the pip CUDA 12 libraries (cuBLAS 12, cuDNN 9) hold their DLLs in this venv. */
const CUDA_LIBS_PROBE = [
  "-c",
  [
    "import importlib.util as u, pathlib",
    "def ok(m, d):",
    "    s = u.find_spec(m)",
    "    return bool(s and s.submodule_search_locations and any((pathlib.Path(p) / 'bin' / d).is_file() for p in s.submodule_search_locations))",
    // The two files alone do not prove the pair: cuDNN of CUDA 13 writes the same names. Both installed, or a library that is
    // not the one its own wheel recorded, is a pair to put in again.
    "def whole():",
    "    import importlib.metadata as m, os",
    "    try:",
    "        m.version('nvidia-cudnn-cu13')",
    "        return False",
    "    except m.PackageNotFoundError:",
    "        pass",
    "    for name in ('nvidia-cublas-cu12', 'nvidia-cudnn-cu12'):",
    "        try:",
    "            files = m.files(name) or []",
    "        except m.PackageNotFoundError:",
    "            continue",
    "        for f in files:",
    "            if f.size is not None and f.suffix.lower() == '.dll':",
    "                if not os.path.isfile(f.locate()) or os.path.getsize(f.locate()) != f.size:",
    "                    return False",
    "    return True",
    "raise SystemExit(0 if ok('nvidia.cublas', 'cublas64_12.dll') and ok('nvidia.cudnn', 'cudnn64_9.dll') and whole() else 1)",
  ].join("\n"),
];
const capture = (exe, args, opts = {}) =>
  spawnSync(exe, args, {
    encoding: "utf8",
    cwd: root,
    shell: false,
    timeout: 120000,
    ...opts,
  });

if (!fs.existsSync(req)) {
  console.error(`[FRIDAY] kernel/requirements.txt not found in ${root}`);
  console.error(
    "[FRIDAY] looked at kernel/, resources/kernel/, App/resources/kernel/, and backend/ when it is the Python tree.",
  );
  console.error(
    "[FRIDAY] npm run build:win must run from the Git clone. Do not use only the installed FRIDAY data folder.",
  );
  process.exit(1);
}

/** Discovery + official installation live in the shared runtime policy module. */
function findPython() {
  const found = runtime.ensurePython({ install: true });
  return found ? found.executable : null;
}

const venvPython = runtime.targetVenvPython();
let python = null;

/** The number of kernel and capability requirement lines this venv satisfies, and how many it lacks. */
function requirementState() {
  const probes = require("./doctor-probes.cjs");
  const installed = installedVersions();
  const pythonVersion = String(
    capture(python, ["-c", "import platform; print(platform.python_version())"]).stdout || "",
  ).trim();
  const state = { satisfied: 0, missing: 0 };
  for (const file of [req, path.join(kernelDir, "requirements-capabilities.txt")]) {
    if (!fs.existsSync(file)) continue;
    const status = probes.checkRequirements(
      fs.readFileSync(file, "utf8").split(/\r?\n/),
      installed,
      {
        platform: process.platform,
        pythonVersion,
      },
    );
    state.satisfied += status.satisfied.length;
    state.missing += status.missing.length;
  }
  return { ...state, pythonVersion };
}

/**
 * What the runtimes phase depends on right now (scripts/python-runtime.cjs runtimesFingerprint): the requirement files,
 * this Python and the NVIDIA card. `python` is the venv's. (The CUDA libraries and the GPU ONNX Runtime are the gpu-libs phase.)
 */
function runtimesFingerprintNow(pythonVersion) {
  const gpu = win && nvidiaCard().present ? "nvidia" : "";
  return runtime.runtimesFingerprint({
    kernelDir,
    pythonVersion,
    gpu,
    root: noticeRoot(),
  });
}

/** What the gpu-libs phase depends on right now (scripts/python-runtime.cjs gpuLibsFingerprint). `python` is the venv's. */
function gpuLibsFingerprintNow() {
  const gpu = win && nvidiaCard().present ? "nvidia" : "";
  return runtime.gpuLibsFingerprint({
    pythonVersion: String(
      capture(python, ["-c", "import sys; print(sys.version.split()[0])"]).stdout || "",
    ).trim(),
    gpu,
    cudaLibs: gpu ? capture(python, CUDA_LIBS_PROBE).status === 0 : false,
    ortGpu: installedOnnxRuntimes().gpu.length > 0,
    root: noticeRoot(),
  });
}

/** True when a package notice (or the voice runtime) is still open, which a clean stamp cannot stand beside. */
function packageNoticeOpen() {
  try {
    return setupNotices
      .readNotices(noticeRoot())
      .some(
        (entry) =>
          String(entry.id || "").startsWith("package:") && setupNotices.isRealFailure(entry),
      );
  } catch {
    return false;
  }
}

/**
 * Is the runtimes phase still verified? A fresh stamp (this PC, these requirement files, this Python, the same GPU
 * libraries) AND every requirement present AND no package notice open: then one line is printed and pip never runs.
 * `{ reuse, hit }`; any doubt reads as "run it in full".
 */
function runtimesStillVerified() {
  try {
    if (!fs.existsSync(venvPython)) return { reuse: false };
    python = venvPython;
    const state = requirementState();
    const hit = verifiedStamp.fresh("runtimes", verifiedStamp.verifiedMinutes(process.env), {
      root: noticeRoot(),
      fingerprint: runtimesFingerprintNow(state.pythonVersion),
    });
    const kernelOk =
      !!hit &&
      capture(python, ["-c", "import fastapi, uvicorn, httpx, pydantic, yaml"]).status === 0;
    const verdict = runtime.runtimesVerdict({
      hit,
      present: kernelOk && state.satisfied > 0 && state.missing === 0 && !packageNoticeOpen(),
      argv: process.argv.slice(2),
      env: process.env,
    });
    return { reuse: verdict.reuse, hit, satisfied: state.satisfied };
  } catch {
    return { reuse: false };
  } finally {
    python = null;
  }
}

// Shared by every phase that installs or checks something with pip (runtimes, gpu-libs, voice-runtimes): declared above the
// phase switch so a run of only the later phases can use them (a `const` read before its line throws).
// The GPU tables are the Install Manager's own (electron/engine-install.cjs): which stack a driver can run, the
// health session, the driver floors and the PyPI mirrors. Setup never stops when they cannot be read.
const { gpuStackFor, GPU_HEALTH_PROBE, CUDA12_DRIVER_FLOOR, PIP_BUNDLES, pypiMirrors } = (() => {
  try {
    return require("./electron-module.cjs").load("engine-install.cjs");
  } catch {
    return {};
  }
})();

/**
 * The distributions PyPI publishes as a source archive only (PyAutoGUI and the helpers it needs). Lower case. Declared
 * before the phase switch: a run of one later phase (voice-runtimes) installs through installWithMethods too.
 */
const SOURCE_ONLY_PACKAGES = new Set([
  "pyautogui",
  "pymsgbox",
  "pytweening",
  "pyscreeze",
  "pygetwindow",
  "mouseinfo",
  "pyperclip",
  "pyrect",
]);
/** The distribution name at the start of a requirement line. Pure. */
const pipNameOf = (spec) => (/^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(String(spec)) || [String(spec)])[0];
const isSourceOnlyPackage = (spec) =>
  SOURCE_ONLY_PACKAGES.has(pipNameOf(spec).toLowerCase().replace(/[._]/g, "-")) ||
  SOURCE_ONLY_PACKAGES.has(pipNameOf(spec).toLowerCase());

const base = [
  "-m",
  "pip",
  "install",
  "--disable-pip-version-check",
  "--upgrade-strategy",
  "only-if-needed",
];
const pipMethods = (extra) => [
  {
    label: "PyPI wheels only (no source builds, no Rust toolchain)",
    args: [...base, "--only-binary=:all:", ...extra],
  },
  { label: "PyPI wheels preferred", args: [...base, "--prefer-binary", ...extra] },
  {
    label: "explicit official PyPI index",
    args: [...base, "--prefer-binary", "--index-url", "https://pypi.org/simple", ...extra],
  },
  // Last of the official ones: a fresh cache re-downloads everything, so it only helps when the cache itself is the fault.
  {
    label: "PyPI with a fresh download cache",
    args: [...base, "--prefer-binary", "--no-cache-dir", ...extra],
  },
  // A second official host for the NVIDIA wheels: pip checks every file against the pinned SHA-256, so a differing file is refused.
  ...(extra.includes("--require-hashes")
    ? [
        {
          label: "NVIDIA's official index pypi.nvidia.com (hashes checked by pip)",
          args: [...base, "--prefer-binary", "--index-url", "https://pypi.nvidia.com", ...extra],
        },
      ]
    : []),
  ...pypiMirrorIndexes().map((index) => ({
    label: `PyPI mirror ${new URL(index).hostname} (${extra.includes("--require-hashes") ? "opt-in, hashes checked by pip" : "opt-in, no hash check"})`,
    args: [...base, "--prefer-binary", "--index-url", index, ...extra],
  })),
];

// A newest-release install that breaks the kernel must not be the state the owner is left in: the
// package list is saved once before the first upgrade, and restored when the kernel no longer loads.
const upgradeSnapshot = path.join(root, "temporary", "downloads", "pip-before-upgrade.txt");
let snapshotTaken = false;

// pip's 30 minute stop (installWithMethods, exitIfPipStopped; the rules are explained at pipHitHardLimit).
const PIP_HARD_STOP_TEXT =
  "pip stopped after 30 min with no finish: run npm run setup again, it continues";
let pipHardStopped = false;

// Wheels already asked of the resolver in this run (resolveBundlesSync).
const bundleReads = new Map();
/** The true cause the resolver gave for a bundle it could not resolve (bundle id to text), for the log and the notices. */
const bundleCauses = new Map();
// GPU smoke check and the GPU speech proof module (gpuSmokeCheck, gpuSpeechProofStep).
const GPU_SMOKE_CODE = [
  "import ctypes, importlib.util as u, json, os, pathlib",
  "out = {'devices': 0, 'cublas': False, 'cudnn': False}",
  "def load(mod, dll):",
  "    s = u.find_spec(mod)",
  "    for p in (s.submodule_search_locations if s else None) or []:",
  "        f = pathlib.Path(p) / 'bin' / dll",
  "        if f.is_file():",
  "            os.add_dll_directory(str(f.parent))",
  "            ctypes.WinDLL(str(f))",
  "            return True",
  "    return False",
  "try:",
  "    out['cublas'] = load('nvidia.cublas', 'cublas64_12.dll')",
  "    out['cudnn'] = load('nvidia.cudnn', 'cudnn64_9.dll')",
  "    import ctranslate2",
  "    out['devices'] = int(ctranslate2.get_cuda_device_count())",
  "except Exception as e:",
  "    out['error'] = str(e)[:160]",
  "print(json.dumps(out))",
].join("\n");
const gpuProof = () => require("./gpu-speech-proof.cjs");
/**
 * Are the installed CUDA 12 libraries (cuBLAS, cuDNN) the newest wheels? The pinned lines are the newest wheels the resolver
 * read; each installed version is compared with its pin (PEP 440). True when the newest cannot be read (the libraries that
 * load are kept) or when every part is at the pin or newer; false when one part is older or missing.
 */
function cudaLibsCurrent() {
  const lines = pinnedCudaLibsLines();
  if (!lines) return true;
  const tables = engineTables();
  const have = Object.fromEntries(
    Object.entries(installedVersions()).map(([name, version]) => [runtime.pipName(name), version]),
  );
  return lines.every((line) => {
    const m = /^([A-Za-z0-9._-]+)==([^\s]+)/.exec(String(line));
    if (!m) return true;
    const installed = have[runtime.pipName(m[1])];
    return Boolean(installed) && tables.comparePep440(installed, m[2]) >= 0;
  });
}

/** This PC's plan, read once (thisPcPlan). */
let planMemo;
/**
 * The ONNX Runtime wheels the venv held when this run began. Set on every road that touches packages, including the
 * early roads below (the pip check, the model phases), so a GPU build is never replaced by the CPU wheel on any of them.
 */
let onnxBefore = null;
/** The install phase after which the CPU onnxruntime wheel first sat beside the GPU build in this run ("" until then). */
let onnxPlainSince = "";

// `--pip-check [--method index|declared]`: only the consistency check and its repair (what Doctor runs for a pip check row).
// Exit 0: consistent; 1: still inconsistent; 3: this method has nothing it can install for what pip check reported.
if (process.argv.includes("--pip-check")) {
  if (!fs.existsSync(venvPython)) {
    console.error(
      "[FRIDAY] the isolated Python environment is not there yet: run npm run setup:python first.",
    );
    process.exit(1);
  }
  python = venvPython;
  onnxBefore = installedOnnxRuntimes();
  const at = process.argv.indexOf("--method");
  const method = at >= 0 && process.argv[at + 1] === "declared" ? "declared" : "index";
  const done = pipConsistencyStep({ method });
  restoreGpuOnnxRuntime();
  if (done.state === "cannot") console.error(`[FRIDAY] ${done.reason}`);
  else if (done.state === "broken") console.error(`[FRIDAY] ${done.reason}`);
  leave(
    done.state === "consistent" || done.state === "repaired" ? 0 : done.state === "cannot" ? 3 : 1,
  );
  return;
}
if (!wantsPhase("runtimes")) {
  // Model phases only: they run in the venv the runtimes phase made.
  if (!fs.existsSync(venvPython)) {
    console.error(
      `[FRIDAY] the isolated Python environment is not there yet: run ${PHASE_FLAG} runtimes first (npm run setup:python).`,
    );
    process.exit(1);
  }
  python = venvPython;
  onnxBefore = installedOnnxRuntimes();
  finishRun();
  return;
}
/** A stage that verified as present in this run counts KEPT with the number its stamp recorded, never as nothing (and never DONE). */
function tallyVerified(name, hit) {
  const present = (Number(hit?.counts?.installed) || 0) + (Number(hit?.counts?.kept) || 0);
  if (present > 0)
    verifiedStamp.tally(
      name,
      { installed: 0, kept: present, skipped: 0, bytes: 0 },
      { root: noticeRoot() },
    );
}
// The FRIDAY folder was moved, renamed or copied with the Python in it: every environment gets the path of the Python that is
// here, before one of them is judged. Without this the environment reads as broken and all its packages are fetched again.
runtime.repairMovedEnvironments(runtime.baseDirOf());
const stillVerified = runtimesStillVerified();
if (stillVerified.reuse) {
  python = venvPython;
  console.log(verifiedStamp.stageLine("runtimes", stillVerified.hit));
  tallyVerified("runtimes", stillVerified.hit);
  // Still verified means the whole kernel list is met right now: the app's after-update sync is told so (recordKernelDepsStamp).
  recordKernelDepsStamp();
  onnxBefore = installedOnnxRuntimes();
  finishRun();
  return;
}
// A PC below the floor (Windows 11 and the floor RAM of config/setup-thresholds.json) installs nothing, from whichever entry point this run came: the plan says so
// with the same text setup prints (electron/setup-plan.cjs floor).
{
  const floorPlan = thisPcPlan();
  if (floorPlan && floorPlan.supported === false) {
    console.error(`[FRIDAY] ${floorPlan.floor?.text || "this PC is below the FRIDAY floor"}`);
    process.exit(1);
  }
}
// A real run starts here: an older stamp goes now and a new one is written only after a clean finish, so a run that
// stops half way never leaves one behind.
verifiedStamp.clear("runtimes", { root: noticeRoot() });
let satisfiedBefore = 0;
let siteBytesBefore = 0;
if (fs.existsSync(venvPython)) {
  python = venvPython;
  try {
    satisfiedBefore = requirementState().satisfied;
  } catch {
    satisfiedBefore = 0;
  }
  siteBytesBefore = siteBytes();
}

python = findPython();
if (!python) {
  console.error(`[FRIDAY] supported Python >=${versions.pythonMinimum} was not found.`);
  console.error(
    "[FRIDAY] Install the latest stable Python from https://www.python.org/downloads/windows/",
  );
  console.error("[FRIDAY]   tick 'Add python.exe to PATH', then open a NEW terminal.");
  console.error("[FRIDAY] Or run: npm run setup");
  console.error("[FRIDAY] If 'python' opens the Microsoft Store, disable the alias in");
  console.error("[FRIDAY]   Settings > Apps > Advanced app settings > App execution aliases.");
  process.exit(1);
}
log(`using Python: ${python}`);
const pyVersion = capture(python, ["-c", "import sys; print(sys.version.split()[0])"]);
if (pyVersion.status === 0) {
  log(
    `resolved Python ${String(pyVersion.stdout || "").trim()} (floor >=${versions.pythonMinimum}; a newer series is reused once its kernel wheels are published)`,
  );
}

const venv = path.dirname(path.dirname(venvPython));
// The Python of this PC it stood on was replaced by one of the same series: only the path is wrong, the packages stay.
runtime.repairMovedVenv(venv, python);
const brokenVenv = runtime.setAsideBrokenVenv({ dest: venvPython });
if (brokenVenv)
  log(
    `the isolated environment no longer starts, was built on a non-x64 Python or is below the supported floor (its Python was removed or upgraded, it is a 32-bit or ARM64 build, or older than ${versions.pythonMinimum}); it was moved to ${brokenVenv} and a new one is created`,
  );
if (!fs.existsSync(venvPython)) {
  log(`creating isolated virtual environment ${venv} ...`);
  if (!runtime.ensureVenv(python)) {
    console.error("[FRIDAY] virtual environment creation failed.");
    process.exit(1);
  }
}
python = venvPython;
log(`isolated runtime: ${venv}`);

// ---- pip bootstrap: official methods, tried in order, verified after each.
function pipReady() {
  return capture(python, ["-m", "pip", "--version"]).status === 0;
}
const getPipPin = runtime.getPipPin();
// A downloaded get-pip.py is run only when it has the pinned size and SHA-256 (the get-pip pack of
// config/toolchain-manifest.json); any other file is deleted and never run.
function downloadGetPip(url) {
  const target = path.join(root, "temporary", "downloads");
  fs.mkdirSync(target, { recursive: true });
  const file = path.join(target, "get-pip.py");
  fs.rmSync(file, { force: true });
  // The shared download row first (bar, size, speed, time, `sha256 ok`); where it cannot run (a proxy) or fails, the
  // plain transport below fetches the same file. Either way the file is run only after the size and SHA-256 check.
  const row = runtime.fetchRow(url, file, {
    label: "get-pip.py",
    sha256: getPipPin.sha256,
  });
  let download = row && row.status === 0 ? row : null;
  if (!download) {
    fs.rmSync(file, { force: true });
    download = run(python, [
      "-c",
      "import sys,urllib.request;urllib.request.urlretrieve(sys.argv[1],sys.argv[2])",
      url,
      file,
    ]);
  }
  if (download.status !== 0) return download;
  if (!runtime.isPinnedGetPip(file, getPipPin)) {
    fs.rmSync(file, { force: true });
    console.error(
      "[FRIDAY] the downloaded get-pip.py is not the pinned file; it was deleted and not run.",
    );
    return { status: 1 };
  }
  return run(python, [file]);
}
/** The copy FRIDAY ships (the EXE or the checkout), run only when it is the pinned file. */
function runShippedGetPip() {
  const shippedGetPip = getPipPin.shipped.find((file) => runtime.isPinnedGetPip(file, getPipPin));
  return shippedGetPip ? run(python, [shippedGetPip]) : { status: 1 };
}

if (!pipReady()) {
  // Nothing resolved for the get-pip pack (offline, or the build has not resolved it yet): say why, once, and go on with
  // the methods that need no download (ensurepip, the copy FRIDAY ships). Never a silent skip.
  if (!getPipPin.urls.length && getPipPin.reason)
    log(`get-pip.py is not resolved: ${getPipPin.reason}`);
  const bootstrap = [
    {
      label: "ensurepip (bundled with CPython)",
      exec: () => run(python, ["-m", "ensurepip", "--upgrade"]),
    },
    {
      label: "get-pip.py shipped with FRIDAY (size and SHA-256 recorded by the build)",
      exec: runShippedGetPip,
    },
    ...getPipPin.urls.map((url) => ({
      label: `get-pip.py (pypa/get-pip commit the build resolved, SHA-256 checked) from ${new URL(url).host}`,
      exec: () => downloadGetPip(url),
    })),
  ];
  let bootstrapped = false;
  for (const method of bootstrap) {
    log(`pip missing - trying ${method.label} ...`);
    const result = method.exec();
    if (result.status === 0 && pipReady()) {
      bootstrapped = true;
      break;
    }
    console.error(`[FRIDAY] method failed: ${method.label} (exit code ${result.status})`);
  }
  if (!bootstrapped) {
    console.error("[FRIDAY] every official pip bootstrap method failed.");
    console.error(
      "[FRIDAY] Reinstall Python from https://www.python.org/downloads/windows/ with pip enabled.",
    );
    process.exit(1);
  }
}

log("pip is available in the isolated environment.");
if (upgradeDue) {
  // pip itself, through `python -m pip` (the way Windows allows it). A failure keeps the pip that works.
  log("checking pip for a newer release ...");
  const bumped = run(python, [
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "--upgrade",
    "pip",
  ]);
  if (bumped.status !== 0) log("pip was not updated; the installed pip stays");
}

// ---- Requirement installation: multiple official PyPI mechanisms.
// Wheels first so a normal FRIDAY installation never needs Rust/Cargo.
// Already-installed newer compatible packages are reused, never downgraded.
log(`installing kernel requirements from ${req}`);
/**
 * The ONNX Runtime wheels the venv holds right now (`pip list`). A GPU or DirectML build the Install Manager put there
 * is kept: the plain `onnxruntime` requirement of the capability list would install the CPU wheel over its files.
 */
function installedOnnxRuntimes() {
  const listed = capture(python, [
    "-m",
    "pip",
    "list",
    "--format=json",
    "--disable-pip-version-check",
  ]);
  try {
    return runtime.onnxRuntimesIn(JSON.parse(String(listed.stdout || "[]")));
  } catch {
    return runtime.onnxRuntimesIn([]);
  }
}
/** `{ <distribution>: version }` of the venv (one `pip list`), or {} when pip does not answer. */
function installedVersions() {
  const listed = capture(python, [
    "-m",
    "pip",
    "list",
    "--format=json",
    "--disable-pip-version-check",
  ]);
  try {
    return Object.fromEntries(
      JSON.parse(String(listed.stdout || "[]")).map((row) => [row.name, row.version]),
    );
  } catch {
    return {};
  }
}
/** True when version `a` is older than `b`: a real PEP 440 compare (pre, post, dev and epoch handled; engine-install.cjs). */
function olderVersion(a, b) {
  return engineTables().comparePep440(a, b) < 0;
}
/**
 * One line when an installed package is older than the newest PyPI release seen at the last daily check. A check that ran in
 * this run asks pip once (`pip list --outdated`) and records the answer (scripts/update-policy.cjs); a run with no check due
 * reads the record and asks nothing. Only the packages of the requirements file are named. Never a stop.
 */
function reportNewestSeen() {
  try {
    const wanted = new Set(
      parsePins(req).map((pin) => pin.name.toLowerCase().replace(/[-_.]+/g, "-")),
    );
    const norm = (name) =>
      String(name)
        .toLowerCase()
        .replace(/[-_.]+/g, "-");
    let have = null;
    if (upgradeTried) {
      const out = capture(python, [
        "-m",
        "pip",
        "list",
        "--outdated",
        "--format=json",
        "--disable-pip-version-check",
        "--timeout",
        "15",
        "--retries",
        "0",
      ]);
      if (out.status === 0) {
        const rows = JSON.parse(String(out.stdout || "[]"));
        have = Object.fromEntries(rows.map((row) => [row.name, row.version]));
        updatePolicy.recordNewest(
          "python-packages",
          Object.fromEntries(rows.map((row) => [row.name, row.latest_version])),
        );
      }
    }
    const newest = updatePolicy.readNewest("python-packages");
    const installedNow = have || installedVersions();
    const behind = Object.entries(newest).filter(
      ([name, latest]) =>
        wanted.has(norm(name)) &&
        installedNow[name] &&
        !engineTables().isPrereleaseVersion(latest) &&
        olderVersion(installedNow[name], latest),
    );
    recordPipPackages([req, path.join(path.dirname(req), "requirements-capabilities.txt")], {
      installedNow,
      newest,
      checked: upgradeTried,
    });
    if (!behind.length) return;
    const [name, latest] = behind[0];
    const more = behind.length > 1 ? ` (+${behind.length - 1} more)` : "";
    log(
      upgradeTried
        ? `${name} ${installedNow[name]} is installed, ${latest} is out but does not install here${more}`
        : `${name} ${installedNow[name]} is installed, ${latest} is out${more}${updatePolicy.mode() === "off" ? ": updates are switched off here (CI, offline or FRIDAY_SETUP_UPDATE=0)" : ""}`,
    );
  } catch {
    /* the line is a courtesy */
  }
}
/** The venv's site-packages folder (where its pip packages live); "" when it cannot be named. */
function sitePackagesDir() {
  try {
    const lib = path.join(
      path.dirname(path.dirname(venvPython)),
      process.platform === "win32" ? "Lib" : "lib",
    );
    const direct = path.join(lib, "site-packages");
    if (fs.existsSync(direct)) return direct;
    const sub = fs.readdirSync(lib).find((n) => /^python\d/.test(n));
    return sub ? path.join(lib, sub, "site-packages") : "";
  } catch {
    return "";
  }
}

/**
 * One ledger record per package of the requirement files this run installed or checked (`pip:<name>`): what it was
 * (`reuse`, `update`, `install`), the version now, the newest the run saw, when and by which run, so setup, Doctor and the
 * build read it and do not ask again. The site-packages folder is the one inventory path (home friday-python-env).
 * `newest` is the installed version when this run's `pip list --outdated` did not name the package; empty when no check ran.
 */
function recordPipPackages(files, { installedNow, newest, checked }) {
  try {
    const root_ = noticeRoot();
    if (!root_) return;
    const ledger = require("./setup-ledger.cjs");
    const norm = (name) =>
      String(name)
        .toLowerCase()
        .replace(/[-_.]+/g, "-");
    const have = new Map(Object.entries(installedNow).map(([n, v]) => [norm(n), v]));
    const was = new Map(Object.entries(pipBefore || {}).map(([n, v]) => [norm(n), v]));
    const latest = new Map(Object.entries(newest || {}).map(([n, v]) => [norm(n), v]));
    const stamp = new Date().toISOString();
    const runId = process.env.FRIDAY_RUN_ID || "";
    let count = 0;
    for (const file of files) {
      if (!fs.existsSync(file)) continue;
      for (const pin of parsePins(file)) {
        const key = norm(pin.name);
        const version = have.get(key);
        if (!version) continue;
        const seen = latest.get(key);
        const behind =
          seen && !engineTables().isPrereleaseVersion(seen) && olderVersion(version, seen);
        ledger.setItem(
          `pip:${key}`,
          {
            state: "verified",
            stage: "runtimes",
            kind: "package",
            version,
            action:
              !was.has(key) && pipBefore
                ? "install"
                : was.get(key) !== version && pipBefore
                  ? "update"
                  : "reuse",
            newest: behind ? seen : checked ? version : "",
            checkedAt: stamp,
            runId,
          },
          { root: root_ },
        );
        count += 1;
      }
    }
    const place = sitePackagesDir();
    if (count && place)
      ledger.recordInventory(
        "pip:venv",
        {
          kind: "package",
          version: countText(count, "package"),
          path: place,
          home: "friday-python-env",
        },
        { root: root_ },
      );
  } catch {
    /* the record is a courtesy */
  }
}
/** The venv interpreter's version (read once, from any phase: a model-phase run never reaches the runtimes flow). */
function venvPythonVersionNow() {
  if (!pyVersionMemo)
    pyVersionMemo = String(
      capture(python, ["-c", "import platform; print(platform.python_version())"]).stdout || "",
    ).trim();
  return pyVersionMemo;
}
/**
 * The requirement lines of `file` that this venv already satisfies, or null when something is missing or too old (pip must
 * run). The GPU and DirectML builds of ONNX Runtime satisfy `onnxruntime`. When everything is there pip is NOT run: it
 * would put the CPU `onnxruntime` wheel beside the GPU one (chromadb and faster-whisper list it) and a restore of 231 MB
 * would follow on every run.
 */
function alreadySatisfied(file) {
  const probes = require("./doctor-probes.cjs");
  const status = probes.checkRequirements(
    fs.readFileSync(file, "utf8").split(/\r?\n/),
    installedVersions(),
    { platform: process.platform, pythonVersion: venvPythonVersionNow() },
  );
  return !status.missing.length && status.satisfied.length ? status.satisfied : null;
}
/** The disk size of the installed files of `names`, in MB (one Python run); 0 when it cannot be read. */
function installedSizeMb(names) {
  const answer = capture(python, [
    "-c",
    "import json,sys\nfrom importlib.metadata import distribution\ntotal=0\nfor n in json.loads(sys.argv[1]):\n    try:\n        for f in distribution(n).files or []:\n            try: total+=f.locate().stat().st_size\n            except Exception: pass\n    except Exception: pass\nprint(total)",
    JSON.stringify(names),
  ]);
  const bytes = Number(String(answer.stdout || "").trim());
  return Number.isFinite(bytes) ? Math.round(bytes / 1048576) : 0;
}
/** The size of the venv's site-packages in bytes (one Python run, 2 minutes at most); 0 when it cannot be read. */
function siteBytes() {
  const answer = capture(python, ["-c", runtime.SITE_BYTES_SCRIPT], { timeout: 120000 });
  const bytes = Number(String(answer.stdout || "").trim());
  return Number.isFinite(bytes) ? bytes : 0;
}
onnxBefore = installedOnnxRuntimes();
if (onnxBefore.gpu.length) {
  log(
    `ONNX Runtime ${onnxBefore.gpu.map((row) => `${row.name} ${row.version}`).join(", ")} is installed; the plain CPU wheel is not installed over it`,
  );
}

/**
 * The unhashed `pip --index-url` fallback is opt-in: FRIDAY_PYPI_MIRROR=1 lists the PyPI mirrors of
 * config/download-hosts.json (tried in order after the official index), or an https PIP_INDEX_URL the PC already has
 * is tried as a last method. Nothing is added by default, and a second index is never added beside the official one (it
 * could win a package name). The hashed wheel downloads of the Install Manager use the mirrors on their own, checked by
 * SHA-256 (electron/engine-install.cjs).
 */
function pypiMirrorIndexes(env = process.env) {
  // Trimmed: CMD's `set FRIDAY_PYPI_MIRROR=1 && ...` keeps the space before `&&` in the value.
  if (String(env.FRIDAY_PYPI_MIRROR ?? "").trim() === "1") {
    return (typeof pypiMirrors === "function" ? pypiMirrors() : []).map((m) => m.simple);
  }
  const existing = String(env.PIP_INDEX_URL || "").trim();
  return /^https:\/\//.test(existing) ? [existing] : [];
}

function takeUpgradeSnapshot() {
  if (snapshotTaken) return;
  snapshotTaken = true;
  const frozen = capture(python, ["-m", "pip", "freeze", "--disable-pip-version-check"]);
  if (frozen.status !== 0 || !String(frozen.stdout || "").trim()) return;
  fs.mkdirSync(path.dirname(upgradeSnapshot), { recursive: true });
  fs.writeFileSync(upgradeSnapshot, String(frozen.stdout));
}
// Only the packages the kernel needs to start (kernel/requirements.txt). A capability package such as numpy that
// did not install is a package notice, never a reason to call the newest releases broken or to block setup.
const kernelLoads = () => capture(python, ["-c", runtime.CORE_IMPORT_PROBE]).status === 0;
/**
 * Put the packages back as they were before the newest-release install, when that install broke the kernel (health check
 * and way back: runtime.rollbackToSnapshot). The package and the reason are recorded as a notice.
 */
function rollbackUpgrade() {
  if (!upgradeTried || !fs.existsSync(upgradeSnapshot)) return false;
  const outcome = runtime.rollbackToSnapshot({
    python,
    snapshotFile: upgradeSnapshot,
    capture,
    install: (exe, args) => run(exe, args),
  });
  if (!outcome.rolledBack) return outcome.healthy;
  console.error(
    "[FRIDAY] the newest package releases broke the kernel imports - restored the packages saved before the upgrade",
  );
  upgradeTried = false; // not recorded as checked: the next run asks again
  notice({
    id: "package:upgrade-rolled-back",
    kind: "package",
    label: "package update",
    reason: runtime.rollbackNoticeText(outcome),
    repair: runtime.phaseRepairCommand("runtimes"),
  });
  return outcome.restored && outcome.healthy;
}

// The step host (scripts/live-console.cjs) answers 124 when it stopped pip: no progress for 90 s, or the 30 minute hard limit
// of the `pip` kind. Only the hard limit ends the install: every further method would spend another half hour on the same
// slow line, so the run says so once, as a notice, and `npm run setup` run again continues where pip stopped.
function pipHitHardLimit(result, startedAt) {
  if (!result || result.status !== 124) return false;
  const hardMs = require("./live-console.cjs").limitsFor("pip").hardMs;
  return Boolean(hardMs) && Date.now() - startedAt >= hardMs - 60_000;
}

/**
 * The decision of the owner for a pip stop at the 30 minute limit: step 4 ends here, cleanly, with one `continue later`
 * line and a non-zero exit (124, the step host's own "stopped" code), so the later steps never run on an unfinished
 * environment and step 11 never starts pip again. `npm run setup` run again continues where pip stopped. The notice
 * (package:pip-timeout) is already recorded by installWithMethods.
 */
function exitIfPipStopped() {
  if (!pipHardStopped) return;
  const line = require("./doctor-probes.cjs").continueLaterLine();
  log(line.replace(/^\[FRIDAY\] /, ""));
  console.error(line);
  process.exit(124);
}

function installWithMethods(extra, options = {}) {
  // pip already hit its limit in this run: no further pip call starts (each would spend another half hour).
  if (pipHardStopped) return false;
  // A pinned bundle (`options.bundle`): its wheels come first through the parallel pool, pip installs them from there.
  if (options.bundle && !options.wheelhouse) {
    const house = prefetchBundleWheels([options.bundle]);
    try {
      // The other CUDA family's cuDNN writes the same files: it leaves only once every new wheel is on disk and checked.
      if (!clearSharedCudaFiles(options.bundle, house)) return false;
      return installWithMethods(extra, {
        ...options,
        bundle: undefined,
        ...(house ? { wheelhouse: house.dir, wheelhouseComplete: house.complete } : {}),
      });
    } finally {
      dropBundleWheels(house);
    }
  }
  // `options.satisfied`: the packages of this list that the venv already holds. Nothing is left to install, so pip is not
  // run at all (it would put the CPU `onnxruntime` wheel beside the GPU one that chromadb and faster-whisper do not see).
  if (options.satisfied) {
    log(
      `${options.what || "packages"} already installed (${countText(options.satisfied.length, "requirement")} met, ${installedSizeMb(options.satisfied)} MB on disk without what they depend on); pip not run`,
    );
    return true;
  }
  // Hash-pinned first: the closure pip resolves is written down with its SHA-256 and installed with --require-hashes.
  // Only what cannot be pinned (a package with no wheel, no resolution report) goes on to pip's own resolution below, and
  // the line says so.
  if (
    typeof hashedKernelInstall === "function" &&
    !options.unhashed &&
    !extra.some((a) => /^--(require-hashes|force-reinstall|no-deps)$/.test(a))
  ) {
    const pinned = hashedKernelInstall(extra, options);
    if (pinned.done) {
      if (pinned.failed) return false;
      // The packages that publish no wheel were left out of the pinned list on purpose: pip installs them now (their
      // dependencies that have wheels are already in place), and the log has said that they are not hash-checked.
      if (pinned.leftover?.length) {
        const known = pinned.leftover.every((spec) => isSourceOnlyPackage(spec));
        if (known)
          log(
            `${pinned.leftover.map(pipNameOf).slice(0, 3).join(", ")}${pinned.leftover.length > 3 ? ", ..." : ""} ${pinned.leftover.length === 1 ? "has" : "have"} no wheel; installing ${pinned.leftover.length === 1 ? "it" : "them"} from source with the third method`,
          );
        return installWithMethods(pinned.leftover, {
          what: `${options.what || "packages"} without a wheel`,
          unhashed: true,
          ...(known ? { sourceOnly: true } : {}),
        });
      }
      return true;
    }
    log(
      `NOTE ${options.what || "these packages"} cannot be pinned by SHA-256 (${pinned.reason}); pip resolves them itself and their files are not hash-checked by FRIDAY`,
    );
  }
  // A GPU or DirectML ONNX Runtime is in the venv and pip is about to resolve dependencies itself: the CPU wheel a
  // package declares (rapidocr, chromadb, faster-whisper, magika) is taken out of that resolution first.
  const guarded = withoutCpuOnnxRuntimeArgs(extra, options);
  if (guarded.nothing) return true;
  if (guarded.extra) extra = guarded.extra;
  let methods = options.preferBinaryFirst
    ? pipMethods(extra).filter((method) => !method.args.includes("--only-binary=:all:"))
    : pipMethods(extra);
  // A package known to publish no wheel (PyAutoGUI and its helpers): the wheels-only and the plain prefer-binary calls
  // are certain to print pip's "no matching distribution" error, so they are not run; the explicit official index
  // (which builds the source archive) goes first and every other method stays behind it for a real failure.
  if (options.sourceOnly) {
    const doomed = (method) =>
      method.args.includes("--only-binary=:all:") ||
      (method.args.includes("--prefer-binary") &&
        !method.args.includes("--index-url") &&
        !method.args.includes("--no-cache-dir"));
    methods = [...methods.filter((m) => !doomed(m))];
  }
  // Pinned wheels already fetched in parallel (scripts/fetch-file.cjs, each SHA-256 checked) install from that folder
  // first; pip's own methods below stay the fallback. The offline method runs only when EVERY wheel of the list is in
  // the folder: a wheel with no address in the plan is left out of the pool, and `--no-index` would then fail on it with
  // "from versions: none". Every pip method also looks in the folder (`--find-links`), so a wheel the pool did fetch is
  // never downloaded a second time by the fallback.
  if (options.wheelhouse) {
    for (const method of methods)
      method.args = [...method.args, "--find-links", options.wheelhouse];
    if (options.wheelhouseComplete !== false) {
      methods.unshift({
        label: "wheels fetched in parallel (SHA-256 checked)",
        args: [
          ...base,
          "--no-index",
          "--find-links",
          options.wheelhouse,
          "--only-binary=:all:",
          ...extra,
        ],
      });
    } else {
      log(
        "some wheels of this list have no download address for the parallel pool; pip fetches only those and reuses the wheels already downloaded",
      );
    }
  }
  if (upgradeDue && !options.noUpgrade) {
    methods.unshift({
      label: "newest releases from PyPI (checked once per run)",
      args: [
        ...base.slice(0, 4),
        "--upgrade",
        ...base.slice(4),
        // A package that publishes no wheel (PyAutoGUI) can never pass `--only-binary`: it is asked for the way its own method is.
        ...(options.sourceOnly
          ? ["--prefer-binary", "--index-url", "https://pypi.org/simple"]
          : [options.preferBinaryFirst ? "--prefer-binary" : "--only-binary=:all:"]),
        ...extra,
      ],
    });
    takeUpgradeSnapshot();
    upgradeTried = true;
  }
  for (const method of methods) {
    log(`method: ${method.label}`);
    const startedAt = Date.now();
    const result = run(python, method.args);
    if (result.status === 0) return true;
    console.error(`[FRIDAY] method failed: ${method.label} (pip exit code ${result.status})`);
    if (pipHitHardLimit(result, startedAt)) {
      pipHardStopped = true;
      notice({
        id: "package:pip-timeout",
        kind: "package",
        label: "pip install",
        reason: PIP_HARD_STOP_TEXT,
        repair: "npm run setup",
      });
      return false;
    }
  }
  return false;
}

/**
 * The parts of a library bundle that are installed whole, `{ <distribution>: version }`: every library has the size its own
 * RECORD names and no wheel of the other CUDA family that writes the same files is there. The repair of cuDNN then does not
 * fetch the 527 MB of cuBLAS again, which nothing wrote over.
 */
function bundlePartsInPlace(name, deps = {}) {
  const tables = deps.engines || engineTables();
  const bundle = tables?.PIP_BUNDLES?.[name];
  if (!bundle || typeof tables.installedDists !== "function") return {};
  const sites = [(deps.sitePackagesDir || sitePackagesDir)()].filter(Boolean);
  const have = tables.installedDists(sites);
  const family = (dist) => dist.replace(/-cu\d+$/, "");
  const shared = (bundle.sharesFiles || []).filter((dist) => have.has(dist)).map(family);
  const versions = Object.fromEntries(
    Object.entries((deps.installedVersions || installedVersions)()).map(([dist, version]) => [
      dist.toLowerCase().replace(/[-_.]+/g, "-"),
      version,
    ]),
  );
  const out = {};
  for (const { dist } of bundle.parts)
    if (
      have.has(dist) &&
      !shared.includes(family(dist)) &&
      !tables.distFilesDamaged(dist, sites).length
    )
      out[dist] = String(versions[dist] || "");
  return out;
}

/**
 * Before a CUDA library bundle is installed: the wheels of the other CUDA family that write the same files, and this
 * bundle's own copy of them, are removed together (engine-install.cjs `sharesFiles`; removing one alone would delete the files of
 * the other), or this bundle's own copy alone when its files were already written over. Nothing is removed before every new
 * wheel lies checked in the folder of the pool: `false` then, and the installed set stays as it is.
 */
function clearSharedCudaFiles(name, house, deps = {}) {
  const tables = deps.engines || engineTables();
  const bundle = tables?.PIP_BUNDLES?.[name];
  if (!bundle?.sharesFiles?.length || typeof tables.installedDists !== "function") return true;
  const sites = [(deps.sitePackagesDir || sitePackagesDir)()].filter(Boolean);
  const have = tables.installedDists(sites);
  const others = bundle.sharesFiles.filter((dist) => have.has(dist));
  const own = bundle.parts
    .map((part) => part.dist)
    .filter(
      (dist) =>
        have.has(dist) &&
        (others.some((other) => other.replace(/-cu\d+$/, "") === dist.replace(/-cu\d+$/, "")) ||
          tables.distFilesDamaged(dist, sites).length > 0),
    );
  if (!others.length && !own.length) return true;
  const say = deps.log || log;
  if (!house || house.complete === false) {
    say(
      `NOTE the new ${bundle.id} could not be fetched completely, so the installed files stay as they are (npm run doctor tries again)`,
    );
    return false;
  }
  say(
    others.length
      ? `${others.join(", ")} wrote over files of ${bundle.id}; they are removed and the right ones are put in`
      : `files of ${bundle.id} are damaged or gone; they are put in again`,
  );
  return (
    (deps.run || run)(python, [
      "-m",
      "pip",
      "uninstall",
      "--yes",
      "--disable-pip-version-check",
      ...others,
      ...own,
    ]).status === 0
  );
}

/**
 * The roads where pip resolves dependencies itself (an unhashed leftover, the fallback after the hashed road could not pin,
 * a repair, a voice runtime installed on its own) would put the CPU `onnxruntime` wheel back next to a GPU or DirectML
 * build: rapidocr, chromadb, faster-whisper and magika declare it, and pip does not know that the GPU build provides it.
 * With such a build in the venv and an install that lets pip resolve (no --no-deps, no --require-hashes), the set is
 * resolved once without installing (`--dry-run --report`, source archives allowed), the plain wheel is taken out
 * (scripts/python-runtime.cjs withoutPlainOnnxRuntime) and the rest is installed as exact `name==version` lines with
 * --no-deps. Returns `{ extra }` (the arguments to install), `{ nothing: true }` (everything is in place already), or `{}`
 * when the arguments stay as they are (no GPU build, the closure holds no CPU wheel, or pip could not resolve: the closing
 * restoreGpuOnnxRuntime still puts the GPU build back then).
 */
function withoutCpuOnnxRuntimeArgs(extra, options = {}, deps = {}) {
  const before = deps.onnxBefore !== undefined ? deps.onnxBefore : onnxBefore;
  if (!before?.gpu?.length) return {};
  if (extra.some((a) => /^--(no-deps|require-hashes)$/.test(a))) return {};
  const fsx = deps.fs || fs;
  const dir = deps.dir || path.join(root, "temporary", "downloads");
  const reportFile = path.join(dir, "pip-report-no-cpu-ort.json");
  try {
    fsx.mkdirSync(dir, { recursive: true });
    fsx.rmSync(reportFile, { force: true });
  } catch {
    /* pip writes the report below */
  }
  const upgrading =
    (deps.upgradeDue !== undefined ? deps.upgradeDue : upgradeDue) && !options.noUpgrade;
  const dry = (deps.capture || capture)(
    deps.python || python,
    [
      ...base.slice(0, 4),
      ...(upgrading ? ["--upgrade"] : []),
      ...base.slice(4),
      "--prefer-binary",
      "--dry-run",
      "--quiet",
      "--report",
      reportFile,
      ...extra,
    ],
    { timeout: 600_000, env: { ...process.env, ...quietPip } },
  );
  let report = null;
  try {
    report = dry.status === 0 ? JSON.parse(String(fsx.readFileSync(reportFile, "utf8"))) : null;
  } catch {
    report = null;
  }
  const say = deps.log || log;
  if (!Array.isArray(report?.install)) {
    say(
      `NOTE ${options.what || "these packages"} could not be resolved ahead to keep the CPU onnxruntime wheel out; pip installs them and the GPU build is put back after if needed`,
    );
    return {};
  }
  const kept = runtime.withoutPlainOnnxRuntime(report, before);
  if (kept.install.length === report.install.length) return {};
  if (!kept.install.length) return { nothing: true };
  const specs = [];
  for (const item of kept.install) {
    const name = String(item?.metadata?.name || "");
    const version = String(item?.metadata?.version || "");
    const url = String(item?.download_info?.url || "");
    if (item?.is_direct && url && !item?.download_info?.vcs_info) specs.push(url);
    else if (name && version) specs.push(`${name}==${version}`);
    else {
      say(
        `NOTE ${options.what || "these packages"}: ${name || "a package"} has no exact version in pip's answer; pip resolves the set itself and the GPU build is put back after if needed`,
      );
      return {};
    }
  }
  say(
    `${options.what || "packages"}: the CPU onnxruntime wheel is left out (a GPU build of it is installed); ${countText(specs.length, "package")} installed by exact version without pip's own resolution`,
  );
  return { extra: ["--no-deps", ...specs] };
}

/**
 * After an install phase, while a GPU or DirectML build was there when the run began: is the CPU onnxruntime wheel beside it
 * now? The first phase after which it is says so once, so the log names the road that added it (restoreGpuOnnxRuntime puts
 * the GPU build back at the end).
 */
function notePlainOnnx(phase) {
  if (!onnxBefore?.gpu?.length || onnxBefore.plain || onnxPlainSince) return;
  if (!installedOnnxRuntimes().plain) return;
  onnxPlainSince = phase;
  log(`NOTE the CPU onnxruntime wheel appeared beside ${onnxBefore.gpu[0].name} after ${phase}`);
}

// A requirement line may end with `# import: <module>` when the module a package is imported as differs from its
// name, so a new package is added in the requirements file alone. The comment is never handed to pip.
function parsePins(file) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((raw) => {
      const hint = raw.match(/\s#\s*import:\s*([A-Za-z_][\w.]*)\s*$/);
      const line = raw.replace(/\s+#.*$/, "").trim();
      const match = line.match(/^([A-Za-z0-9._-]+)(\[[^\]]+\])?(>=|==)([^\s;]+)/);
      const pin = match
        ? { name: match[1], spec: line }
        : { name: line.split(/[[>=<]/)[0], spec: line };
      return hint ? { ...pin, importName: hint[1] } : pin;
    });
}

/**
 * The pins of `files` that apply on this PC, split from the ones whose marker excludes it (a platform, or a Python newer than
 * the package has a wheel for). One filter for the capability install and the voice runtime check, so a marker-excluded pin is
 * never installed or checked, and is named once per run (`notedOnce`).
 */
function pinsForThisPc(files) {
  const probes = require("./doctor-probes.cjs");
  const pythonVersion = venvPythonVersionNow();
  const applies = [];
  const notHere = [];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    for (const pin of parsePins(file)) {
      const marker = probes.parseRequirement(pin.spec)?.marker || "";
      if (probes.markerApplies(marker, { platform: process.platform, pythonVersion }))
        applies.push(pin);
      else notHere.push({ pin, marker, pythonVersion });
    }
  }
  return { applies, notHere };
}

/** One line saying why a marker-excluded pin is not installed on this PC (printed once per process). */
function noteNotHere({ pin, marker, pythonVersion }) {
  if (notedOnce.has(pin.name)) return;
  notedOnce.add(pin.name);
  const why = /python_version/.test(marker)
    ? `no wheel for Python ${pythonVersion.split(".").slice(0, 2).join(".") || "this version"} on this PC`
    : `not for ${process.platform === "win32" ? "this system" : process.platform}`;
  log(
    `${pin.name}: ${why}${pin.name === "aec-audio-processing" ? "; FRIDAY uses pyaec (echo canceller)" : ""}`,
  );
  // A notice an older run recorded can never clear by itself: the package is not for this PC.
  noticeCleared(`package:${pin.name}`);
}

/**
 * The uv this PC has (the toolchain catalog installs it in step 3), or "" (FRIDAY_PIP_ONLY=1 keeps pip). It is looked up
 * with the FRIDAY data root, where the toolkit records the newer uv it put first (<root>/runtime/managed-path.json); the
 * checkout is only the fallback, so an older uv PATH finds first does not shadow it.
 */
function uvForWheels(deps = {}) {
  if (String((deps.env || process.env).FRIDAY_PIP_ONLY || "") === "1") return "";
  try {
    return deps.findUv
      ? deps.findUv() || ""
      : require("./setup-training.cjs").findUv({ root: noticeRoot() || root }) || "";
  } catch {
    return "";
  }
}

/** The arguments and environment of `uv pip install` for a pinned list: every wheel at once, hashes required. */
function uvInstallPlan(uv, pythonExe, file, env = process.env) {
  return {
    exe: uv,
    args: [
      "pip",
      "install",
      "--python",
      pythonExe,
      "--require-hashes",
      "--no-deps",
      "--only-binary",
      ":all:",
      "-r",
      file,
    ],
    env: {
      UV_NO_PROGRESS: "1",
      // uv's own default (50 downloads at once) stays unless the owner sets a value: a lower number here is a throttle.
      ...(env.UV_CONCURRENT_DOWNLOADS
        ? { UV_CONCURRENT_DOWNLOADS: String(env.UV_CONCURRENT_DOWNLOADS) }
        : {}),
      UV_HTTP_TIMEOUT: String(env.UV_HTTP_TIMEOUT || "120"),
      UV_CACHE_DIR: env.UV_CACHE_DIR || path.join(root, "cache", "uv"),
    },
  };
}

/** One live `uv pip install` of a pinned list; true when it installed. A failure is said and pip takes over. */
function uvPinnedInstall(file, options = {}, deps = {}) {
  const uv = uvForWheels(deps);
  if (!uv) return false;
  const plan = uvInstallPlan(uv, python, file);
  log(
    `method: uv, wheels downloaded in parallel${plan.env.UV_CONCURRENT_DOWNLOADS ? ` (${plan.env.UV_CONCURRENT_DOWNLOADS} at once)` : ""}`,
  );
  const result = (deps.runUv || runUv)(plan);
  if (result && result.status === 0) {
    console.log(`[FRIDAY] ${options.what || "packages"}: SHA-256 checked for every file`);
    return true;
  }
  console.error(
    `[FRIDAY] method failed: uv (exit code ${result && result.status}); pip installs the same pinned list next`,
  );
  return false;
}

function runUv(plan, deps = {}) {
  // uv reports no byte count: the new wheels of its cache are what it fetched now (counted as `uv`, an upper bound,
  // because uv keeps them unpacked); the venv is never measured.
  let watch = null;
  try {
    const bytes = deps.runBytes || require("./electron-module.cjs").load("run-bytes.cjs");
    watch = bytes.cacheWatch("uv", () => bytes.uvCacheDirs(plan.env.UV_CACHE_DIR), {
      root: noticeRoot(),
    });
  } catch {
    watch = null;
  }
  const result = (deps.withActivityCommand || require("./with-activity.cjs").withActivityCommand)(
    "pip",
    [plan.env.UV_CACHE_DIR],
    plan.exe,
    plan.args,
    { cwd: root, env: { ...quietPip, ...process.env, ...plan.env } },
    { combine: "max", summary: false, limit: "pip" },
  );
  try {
    if (watch && result && result.status === 0) watch.finish();
  } catch {
    /* a counter that fails only means a smaller number */
  }
  return result;
}

/**
 * The wheels of a resolved pip run fetched through the parallel pool (`scripts/fetch-file.cjs --files`). Returns the
 * folder and the count, or null when nothing was fetched (then pip downloads as before).
 */
function prefetchWheelhouse(report, tables, dir, deps = {}) {
  if (!tables || typeof tables.wheelRowsFromReport !== "function") return null;
  const house = path.join(dir, "wheelhouse");
  const rows = tables.wheelRowsFromReport(report, house);
  if (!rows.length) return null;
  try {
    fs.mkdirSync(house, { recursive: true });
    const list = path.join(dir, "wheelhouse.json");
    fs.writeFileSync(list, JSON.stringify(rows));
    const result = (deps.spawn || spawnSync)(
      process.execPath,
      [path.join(__dirname, "fetch-file.cjs"), "--files", list],
      { stdio: "inherit", shell: false, cwd: root, env: process.env },
    );
    fs.rmSync(list, { force: true });
    if (!result || result.error || result.status !== 0) {
      console.error(
        "[FRIDAY] the parallel wheel download did not finish; pip downloads the wheels itself",
      );
      return null;
    }
    return { dir: house, count: rows.length };
  } catch {
    return null;
  }
}

/**
 * The hash-pinned road for a plain `-r file` or `name>=x` install (PY-11): pip resolves the closure once without installing
 * (`--dry-run --report`, wheels only), every file it names is written down with the SHA-256 the index publishes, and the
 * install runs `--require-hashes --no-deps` from that list, so a file that is cut, swapped or damaged in transit is refused
 * and the closure is the one that was resolved. Returns `{ done: true }` when it installed (or nothing was to install),
 * `{ done: true, failed: true }` when the pinned install itself failed (a mismatch is never retried unpinned), and
 * `{ done: false, reason }` when the set cannot be pinned (a package with no wheel, an old pip, no answer), which the caller
 * says out loud before pip resolves on its own.
 */
function hashedKernelInstall(extra, options = {}) {
  const tables = engineTables();
  if (!tables || typeof tables.hashedLinesFromReport !== "function")
    return { done: false, reason: "the hash tables could not be read" };
  const dir = path.join(root, "temporary", "downloads");
  const reportFile = path.join(dir, "pip-report.json");
  const upgrading = upgradeDue && !options.noUpgrade;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.rmSync(reportFile, { force: true });
  } catch {
    /* the report is written by pip below */
  }
  const dryRun = (list) =>
    capture(
      python,
      [
        ...base.slice(0, 4),
        ...(upgrading ? ["--upgrade"] : []),
        ...base.slice(4),
        "--only-binary=:all:",
        "--dry-run",
        "--quiet",
        "--report",
        reportFile,
        ...list,
      ],
      { timeout: 600_000, env: { ...process.env, ...quietPip } },
    );
  let dry = dryRun(extra);
  // Packages left out of the pinned list because they publish no wheel (PyAutoGUI and its helpers are source-only): the
  // rest is still hash-pinned, and these are installed by pip afterwards.
  let leftover = [];
  let leftoverTotal = 0;
  if (dry.status !== 0) {
    const part = partialHashPlan(extra, dry, dryRun, { fs, path, dir });
    if (!part)
      return {
        done: false,
        reason: `pip could not resolve a wheel for every package${
          lastPipError(dry) ? ` (${lastPipError(dry)})` : ""
        }`,
      };
    leftover = part.left;
    leftoverTotal = part.total;
  }
  let report = null;
  try {
    report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  } catch {
    return { done: false, reason: "pip wrote no resolution report (an older pip)" };
  }
  // The CPU onnxruntime wheel never goes over a GPU or DirectML build: it is left out of the resolved closure.
  report = runtime.withoutPlainOnnxRuntime(report, onnxBefore);
  const { lines, unhashed } = tables.hashedLinesFromReport(report);
  // A package of the closure that has no pinnable file (a source archive, a direct URL) is left to pip, as a root.
  if (unhashed.length) {
    if (!lines.length)
      return { done: false, reason: `no pinned wheel for ${unhashed.slice(0, 3).join(", ")}` };
    leftover = [...leftover, ...unhashed];
  }
  if (leftover.length) {
    const names = leftover.map((spec) => (/^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(spec) || [spec])[0]);
    log(
      `NOTE ${leftoverTotal ? `${leftover.length} of ${leftoverTotal}` : leftover.length} ${options.what || "packages"} ${leftover.length === 1 ? "has" : "have"} no wheel on PyPI (${names.slice(0, 6).join(", ")}${names.length > 6 ? ", ..." : ""}): pip installs ${leftover.length === 1 ? "it" : "them"} and ${leftover.length === 1 ? "it is" : "they are"} not hash-checked; the other ${lines.length} wheels are SHA-256 checked`,
    );
  }
  const left = leftover.length ? { leftover } : {};
  if (!lines.length) {
    // Everything is in place at the newest release the index lists: that is a finished check.
    if (upgrading) upgradeTried = true;
    return { done: true, nothing: true, ...left };
  }
  const file = path.join(dir, `${options.pinnedName || "kernel"}-pinned.txt`);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  if (upgrading) {
    takeUpgradeSnapshot();
    upgradeTried = true;
  }
  log(`${options.what || "packages"}: ${lines.length} wheels, each checked against its SHA-256`);
  // uv downloads the wheels in parallel (pip fetches one at a time over one connection) and checks the same hashes, so it
  // goes first when this PC has it; any failure goes on to pip's methods below with the same pinned list.
  const viaUv = uvPinnedInstall(file, options);
  if (viaUv) return { done: true, count: lines.length, ...left };
  // pip fetches one wheel at a time over one connection: the wheels come first through the parallel pool of
  // scripts/fetch-file.cjs (each checked against its SHA-256), and pip installs them from that folder. Any failure here
  // leaves pip's own methods below, unchanged.
  const methods = pipMethods(["--no-deps", "--require-hashes", "-r", file]);
  const house = prefetchWheelhouse(report, tables, dir);
  if (house) {
    methods.unshift({
      label: `wheels fetched in parallel (${countText(house.count, "file")}, SHA-256 checked)`,
      args: [
        ...base,
        "--no-index",
        "--find-links",
        house.dir,
        "--only-binary=:all:",
        "--no-deps",
        "--require-hashes",
        "-r",
        file,
      ],
    });
  }
  for (const method of methods) {
    log(`method: ${method.label}`);
    const startedAt = Date.now();
    const result = run(python, method.args);
    if (result.status === 0) return { done: true, count: lines.length, ...left };
    console.error(`[FRIDAY] method failed: ${method.label} (pip exit code ${result.status})`);
    if (pipHitHardLimit(result, startedAt)) {
      pipHardStopped = true;
      notice({
        id: "package:pip-timeout",
        kind: "package",
        label: "pip install",
        reason: PIP_HARD_STOP_TEXT,
        repair: "npm run setup",
      });
      return { done: true, failed: true };
    }
  }
  return { done: true, failed: true };
}

/** pip's last `ERROR:` line of a failed run (what pip really said), shortened; "" when there is none. Pure. */
function lastPipError(result) {
  const lines = `${result?.stderr || ""}\n${result?.stdout || ""}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^ERROR:/.test(line))
    .map((line) => line.replace(/^ERROR\s*:\s*/, ""));
  return String(lines[lines.length - 1] || "").slice(0, 160);
}

/** The package pip names as the one it cannot resolve to a wheel, or "". Pure. */
function pipFailureName(result) {
  const text = `${result?.stderr || ""}\n${result?.stdout || ""}`;
  const hit =
    /Could not find a version that satisfies the requirement ([A-Za-z0-9][A-Za-z0-9._-]*)/i.exec(
      text,
    ) || /No matching distribution found for ([A-Za-z0-9][A-Za-z0-9._-]*)/i.exec(text);
  return hit ? hit[1] : "";
}

/**
 * The hash plan when pip cannot resolve a wheel for every requirement of a `-r file` list: the requirements it names are
 * moved to a leftover set (installed by pip, not hash-checked) and the others are resolved again, until pip answers. A
 * package that only a root needs (a source-only dependency) is found by resolving the roots one at a time. At most 8
 * requirements are set aside; null when the list is not a plain `-r file`, nothing named can be found, or nothing would
 * stay pinned. Returns `{ extra, left, total }`: the arguments for the pinned resolution, the lines set aside, the count.
 */
function partialHashPlan(extra, failed, dryRun, { fs, path, dir }) {
  const at = extra.indexOf("-r");
  if (at < 0 || !extra[at + 1]) return null;
  let roots = [];
  try {
    roots = String(fs.readFileSync(extra[at + 1], "utf8"))
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  } catch {
    return null;
  }
  if (!roots.length || roots.some((line) => line.startsWith("-"))) return null;
  const nameOf = (line) =>
    ((/^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(line) || [""])[0] || "")
      .toLowerCase()
      .replace(/[-_.]+/g, "-");
  const withRoots = (lines, file) => {
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
    return [...extra.slice(0, at + 1), file, ...extra.slice(at + 2)];
  };
  let kept = roots.slice();
  const left = [];
  let result = failed;
  let probes = 0;
  for (let round = 0; round < 8; round += 1) {
    const bad = pipFailureName(result)
      .toLowerCase()
      .replace(/[-_.]+/g, "-");
    if (!bad) return null;
    let victims = kept.filter((line) => nameOf(line) === bad);
    if (!victims.length) {
      // A dependency of a requirement has no wheel: the requirement that needs it is the one that fails alone.
      for (const line of kept) {
        if (probes >= 40) break;
        probes += 1;
        if (dryRun(withRoots([line], path.join(dir, "kernel-root-check.txt"))).status !== 0) {
          victims = [line];
          break;
        }
      }
    }
    if (!victims.length) return null;
    kept = kept.filter((line) => !victims.includes(line));
    left.push(...victims);
    if (!kept.length) return null;
    const next = withRoots(kept, path.join(dir, "kernel-resolvable.txt"));
    result = dryRun(next);
    if (result.status === 0) return { extra: next, left, total: roots.length };
  }
  return null;
}

const voiceNames = new Set(runtime.VOICE_PACKAGES);

// Nothing to install and no newest-release check due: pip is left alone (see installWithMethods).
pipBefore = installedVersions();
const kernelSatisfied = upgradeDue ? null : alreadySatisfied(req);
let installed = installWithMethods(["-r", req], {
  satisfied: kernelSatisfied,
  what: "kernel requirements",
  pinnedName: "kernel",
});
// The whole kernel list is in place (installed now, or already met): the app's own after-update sync is told so below.
const kernelListInstalled = installed;
if (!installed) {
  const pins = parsePins(req);
  const startup = pins.filter((pin) => !voiceNames.has(pin.name));
  const voicePins = pins.filter((pin) => voiceNames.has(pin.name));
  const startupFile = path.join(root, "temporary", "downloads", "kernel-startup-requirements.txt");
  fs.mkdirSync(path.dirname(startupFile), { recursive: true });
  fs.writeFileSync(startupFile, `${startup.map((pin) => pin.spec).join("\n")}\n`);
  log("full kernel/requirements.txt install did not finish — retrying startup packages only");
  installed = installWithMethods(["-r", startupFile]);
  if (installed && voicePins.length) {
    log("installing voice runtime packages (faster-whisper, edge-tts)");
    if (!installWithMethods(voicePins.map((pin) => pin.spec))) {
      // The kernel boots without them and the Install Manager adds them: a notice, not a stop.
      notice({
        id: "package:voice-runtime",
        stage: 4,
        kind: "voice",
        label: "voice runtime packages (faster-whisper, edge-tts)",
        reason: "they did not install",
      });
    }
  }
}
notePlainOnnx("the kernel packages");
if (!installed && pipHardStopped) {
  // The notice is recorded and printed; the packages are not complete, so nothing after this can run (owner decision).
  log("the kernel packages did not finish installing - step 4 stops here");
  exitIfPipStopped();
}
if (!installed) {
  console.error("[FRIDAY] every official PyPI installation method failed.");
  console.error("[FRIDAY] Behind a proxy / TLS inspection, set HTTPS_PROXY and retry, or run:");
  console.error(`[FRIDAY]   "${python}" -m pip install --prefer-binary -r "${req}"`);
  console.error(
    `[FRIDAY] FRIDAY requires Python >=${versions.pythonMinimum} (newer versions are supported).`,
  );
  console.error("[FRIDAY] Remove the isolated .venv and run npm run setup:python to recreate it.");
  process.exit(1);
}

log("verifying imports ...");
if (
  run(python, [
    "-c",
    "import fastapi, uvicorn, httpx, pydantic, yaml; print('core kernel packages ok')",
  ]).status !== 0
) {
  if (!(rollbackUpgrade() && kernelLoads())) {
    console.error("[FRIDAY] core kernel packages are still not importable.");
    process.exit(1);
  }
}
// The FRIDAY database needs a working sqlite3 module, verified by a real query.
if (
  run(python, [
    "-c",
    "import sqlite3;c=sqlite3.connect(':memory:');c.execute('create table t(a)');c.execute('insert into t values(1)');assert c.execute('select a from t').fetchone()[0]==1;c.close();print('sqlite3 ok', sqlite3.sqlite_version)",
  ]).status !== 0
) {
  console.error("[FRIDAY] this Python build cannot use SQLite - reinstall Python from python.org.");
  process.exit(1);
}

/**
 * The app's after-update package sync (electron/kernel-deps.cjs) runs a plain `pip install -r kernel/requirements.txt`
 * in the background whenever that file's hash differs from <root>/updates/kernel-deps.json. Plain pip does not know that
 * onnxruntime-gpu provides `onnxruntime`, so faster-whisper's requirement puts the CPU wheel over the GPU build, and the
 * next setup restores the GPU build again (237 MB) and its plan counts the GPU build as missing. Setup has just installed
 * that same list (the CPU wheel kept out), so it records the hash the way the app does and the app has nothing to sync.
 * Only that stamp file is written; a failure to write it changes nothing else. Returns true when it was written.
 */
function recordKernelDepsStamp(deps = {}) {
  const at = deps.root !== undefined ? deps.root : noticeRoot();
  const file = deps.file || req;
  if (!at || !file) return false;
  try {
    // Through electron-module: in the installed app scripts/ sits outside app.asar, where electron/ is.
    const kernelDeps = deps.kernelDeps || require("./electron-module.cjs").load("kernel-deps.cjs");
    const fsx = deps.fs || fs;
    const stampFile = path.join(at, kernelDeps.STAMP);
    const hash = kernelDeps.hashRequirements(file);
    fsx.mkdirSync(path.dirname(stampFile), { recursive: true });
    fsx.writeFileSync(
      stampFile,
      JSON.stringify(
        { hash, at: deps.now !== undefined ? deps.now : Date.now(), python: deps.python || python },
        null,
        2,
      ),
    );
    return true;
  } catch {
    return false;
  }
}
if (kernelListInstalled) recordKernelDepsStamp();

/**
 * Speech, turn-taking and the small chat model. This runs AFTER every Python package is installed, so a
 * model that cannot be fetched (a blocked host, a slow line) is reported at the end with the rest and
 * can never leave the capability packages uninstalled, which is how one failed model once stopped
 * Doctor and the build from repairing anything.
 */
function fetchModelsAndProbe() {
  // Only the model phases this run was asked for (no --phase flag: all of them, handed over as one run).
  if (!modelPhases.length) return;
  if (win) {
    const fridayRoot = require("./friday-root.cjs");
    const picked = fridayRoot.workspaceRootOrDev({ persist: true });
    // Named once per run: the folder the weights land in and how it was chosen, before any weight is placed. Every
    // stage of setup starts this script again, so the stage runner sets FRIDAY_FOLDER_ANNOUNCED=1 after the first one.
    const firstStage = !envFlag(process.env.FRIDAY_FOLDER_ANNOUNCED);
    process.env.FRIDAY_FOLDER_ANNOUNCED = "1";
    if (firstStage) {
      log(`FRIDAY folder: ${picked.root}${picked.source ? ` (${picked.source})` : ""}`);
    }
    if (firstStage && picked.note) log(`NOTE ${fridayRoot.printable(picked.note)}`);
    if (firstStage && picked.fromCheckout) {
      log(
        `The folder this setup runs in is the FRIDAY folder. Models, runtimes and tools are installed and detected there, and the installer offers it as the install folder. To use another folder, set FRIDAY_WORKSPACE_ROOT before setup.`,
      );
    }
    if (picked.development) {
      require("../electron/staged-assets.cjs").recordStaging(picked.root);
      if (firstStage)
        log(
          `NOTE no FRIDAY folder is selected, so speech, voice and chat models are staged in ${picked.root}. The installed FRIDAY moves them into the folder you choose on first launch, so nothing is downloaded twice. To download straight into your real FRIDAY folder instead, set FRIDAY_WORKSPACE_ROOT=<that folder> before npm run setup and build:win (details: INSTALL.md section 8).`,
        );
    }
    const stt = path.join(kernelDir, "stt.py");
    // Read before the fetch: the repair at the end of setup finds the voice stage verified and must not print its runtime
    // check a second time; a phase that was really broken has no fresh stamp and is probed again.
    const voiceVerifiedBefore = wantsPhase("voice-models") ? voiceRuntimeStillVerified() : null;
    // Speech, turn-taking and a small chat model land in the FRIDAY folder
    // through the app's own verified downloader. A model that does not arrive
    // fails the setup at the end (FRIDAY is not ready without its voice and chat
    // model), after every package above is already in place.
    const fetched = run(
      process.execPath,
      [path.join(__dirname, "prefetch-models.cjs"), ...runtime.modelPhaseArgs(phaseArgs)],
      {
        env: {
          ...process.env,
          FRIDAY_ROOT: picked.root,
          FRIDAY_PYTHON:
            require("./explicit-python.cjs").explicitPython(process.env.FRIDAY_PYTHON) || python,
        },
        timeout: 4 * 3600 * 1000,
      },
    );
    const fetchFailed = fetched.status !== 0;
    if (fetchFailed) {
      console.error("[FRIDAY] the speech, voice and chat models are not complete (see above).");
      console.error(
        "[FRIDAY] Fix the network, then run: npm run setup:python  (or npm run doctor)",
      );
      incomplete.push("the speech, voice and chat models are not complete");
      notice({
        id: "model:setup",
        kind: "model",
        label: "speech, voice and chat models",
        reason: "the model step did not finish", // same text as MODEL_STEP_UNFINISHED in prefetch-models.cjs
        repair: "npm run setup:python",
      });
    }
    // The semantic-memory embedding model belongs to the local-models phase and needs Chroma, not the voice packages.
    fetchMemoryModel();
    // The speech load probe and the speak test run after the voice models (their phase) and need the voice packages.
    if (!wantsPhase("voice-models")) {
      // A stage without the voice models (a local-models run) settles the model step when every phase of setup left its stamp.
      if (!fetchFailed && voiceImportable()) settleModelStepFromStamps();
      return;
    }
    if (!voiceImportable()) {
      log("speech model probe and voice check not run: the voice packages are not importable yet");
      if (!fetchFailed)
        notice({
          id: "model:setup",
          kind: "model",
          label: "speech model check",
          reason: "the voice packages are not importable, so the speech model was not checked",
          repair: "npm run setup:python",
        });
      return;
    }
    // The fetch ran and the voice packages import: an older "models not finished" notice no longer holds.
    // Only every model phase can say the whole model step is done (one run of all of them, or one fresh stamp per phase
    // from the separate runs of setup); a part clears nothing it did not check.
    if (
      !fetchFailed &&
      (modelPhases.length === runtime.MODEL_PHASES.length || everyModelPhaseVerified())
    ) {
      noticeCleared("model:setup");
      stampIfClean("models");
    }
    // The GPU speech proof needs the weights the fetch above placed (it is skipped when the card was proven today). Its
    // verdict goes to the voice check's summary, so that line never says "GPU use not run" beside a proof that passed.
    const speechProof = gpuSpeechProofStep(picked.root);
    // A CPU PC with the RAM and the cores measures large-v3-turbo once; the plan promotes it only on a measured pass.
    cpuSpeechBenchStep(picked.root);
    // The voice stage of this setup already ran the speech load probe and the speak test, and the fetch above found every
    // voice model verified: one line, not the same ~25 lines again.
    if (!fetchFailed && voiceVerifiedBefore) {
      log(
        `voice models and the speech and voice check verified ${Math.max(voiceVerifiedBefore.models, voiceVerifiedBefore.files)} min ago; not run again (--force runs them)`,
      );
      return;
    }
    // The probe opens the speech size the plan chose (the Auto size the fetch above placed), as the voice check does:
    // the same --model, FRIDAY_STT_MODEL and FRIDAY_STT_MODEL_PATH. Nothing on disk keeps the planned size and no folder.
    let probeModel = { size: "small", dir: "", catalogId: "faster-whisper-small" };
    try {
      const probeWeights = require("./electron-module.cjs").load("voice-weights.cjs");
      probeModel = require("./electron-module.cjs")
        .load("voice-install.cjs")
        .setupProbeModel({
          planned: probeWeights.budgetForProbe(probeWeights.probeHardware()).sttSize,
          root: picked.root,
          weights: probeWeights,
          exists: fs.existsSync,
        });
    } catch {
      /* the plan is advice: a probe that cannot read it opens small and, finding nothing, writes the notice */
    }
    const sttDir = probeModel.dir;
    log(
      `probing faster-whisper model ${probeModel.size} in ${sttDir || path.join(picked.root, "cache", "stt")} (offline miss does not fail the build)`,
    );
    const probe = capture(python, [stt, "--load-probe", "--model", probeModel.size], {
      env: {
        ...process.env,
        FRIDAY_ROOT: picked.root,
        FRIDAY_STT_MODEL: probeModel.size,
        ...(sttDir ? { FRIDAY_STT_MODEL_PATH: sttDir } : {}),
        HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
      },
      timeout: 600000,
    });
    const probeText = `${probe.stdout || ""}\n${probe.stderr || ""}`;
    const jsonLine =
      probeText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"))
        .pop() || "";
    let payload = null;
    try {
      payload = jsonLine ? JSON.parse(jsonLine) : null;
    } catch {
      payload = null;
    }
    try {
      const reportDir = path.join(root, "debug", "reports");
      fs.mkdirSync(reportDir, { recursive: true });
      fs.writeFileSync(
        path.join(reportDir, "whisper-load-probe.json"),
        JSON.stringify(
          {
            at: new Date().toISOString(),
            status: probe.status,
            payload,
            stdout: String(probe.stdout || "").slice(-4000),
            stderr: String(probe.stderr || "").slice(-4000),
          },
          null,
          2,
        ),
      );
    } catch {
      /* the debug report is diagnostic; a write failure must not fail the build */
    }
    if (payload && payload.ok) {
      log(`speech model cached (${payload.model || "whisper"})`);
      noticeCleared("voice:whisper-model");
    } else {
      log("speech model is not cached");
      incomplete.push("the faster-whisper speech model is not cached");
      notice({
        id: "voice:whisper-model",
        kind: "voice",
        label: "faster-whisper speech model",
        reason: "it is not cached yet",
        installManagerId: `voice:${probeModel.catalogId}`,
      });
    }
    voiceSmokeTest(picked.root, speechProof);
  }
}

/** The voice files are run for real, not only looked for (scripts/voice-smoke.cjs, which Doctor runs too). */
function voiceSmokeTest(fridayRoot, speechProof = null) {
  const result = require("./voice-smoke.cjs").voiceSmoke({
    python,
    fridayRoot,
    kernelDir,
    run: capture,
    log,
    gpuProof: speechProof,
  });
  incomplete.push(...result.problems);
  // One fixed id: a notice that names its problem in the id could never be cleared once the problem changed.
  if (!result.problems.length) {
    noticeCleared("voice:check");
    stampIfClean("voice-files");
    // Older runs named the problem in the id (voice:check:<slug>): those entries can never match again, so clear them.
    try {
      for (const entry of setupNotices.readNotices(noticeRoot()))
        if (String(entry.id).startsWith("voice:check:")) noticeCleared(entry.id);
    } catch {
      /* notices are best effort */
    }
  } else
    notice({
      id: "voice:check",
      kind: "voice",
      label: "voice check",
      reason: result.problems.map(String).join("; ").slice(0, 160),
    });
}

function voiceImportable() {
  return (
    capture(python, ["-c", "import faster_whisper, av, edge_tts; print('voice packages ok')"])
      .status === 0
  );
}

if (!voiceImportable()) {
  const voicePins = parsePins(req).filter((pin) => voiceNames.has(pin.name));
  if (voicePins.length) {
    log("installing voice runtime packages (faster-whisper, edge-tts)");
    installWithMethods(voicePins.map((pin) => pin.spec));
    exitIfPipStopped();
  }
}
if (!voiceImportable()) {
  // The kernel still boots and the Install Manager adds them: a notice on every platform, never a stop.
  incomplete.push("voice packages (faster-whisper, av, edge-tts) are not importable");
  notice({
    id: "package:voice-runtime",
    stage: 4,
    kind: "voice",
    label: "voice packages (faster-whisper, av, edge-tts)",
    reason: "they are not importable",
  });
} else {
  log("voice packages ok (faster-whisper, av, edge-tts)");
  noticeCleared("package:voice-runtime");
}

const capReq = path.join(kernelDir, "requirements-capabilities.txt");
if (fs.existsSync(capReq)) {
  log(`installing capability extras from ${capReq}`);
  // A line whose marker does not hold on this PC (a platform, or a Python newer than the package has a wheel for) is not
  // installed and so is not checked either: it is one INFO line saying why, never a repeating NOTICE.
  const { applies: capPins, notHere } = pinsForThisPc([capReq]);
  notHere.forEach(noteNotHere);
  // With a GPU or DirectML ONNX Runtime in the venv, the plain `onnxruntime` line is left out (a filtered copy of
  // the list is installed), so every other capability package still installs and the GPU build keeps its files.
  let capFile = capReq;
  const keep = runtime.keepGpuOnnxRuntime(
    fs.readFileSync(capReq, "utf8").split(/\r?\n/),
    onnxBefore,
  );
  if (keep.dropped.length) {
    capFile = path.join(root, "temporary", "downloads", "kernel-capabilities-requirements.txt");
    fs.mkdirSync(path.dirname(capFile), { recursive: true });
    fs.writeFileSync(capFile, `${keep.lines.join("\n")}\n`);
    log("onnxruntime is not in the capability install (a GPU build of it is installed)");
  }
  const capInstall = keep.dropped.length
    ? capPins.filter((pin) => runtime.pipName(pin.name) !== "onnxruntime")
    : capPins;
  const capSatisfied = upgradeDue ? null : alreadySatisfied(capFile);
  if (
    !installWithMethods(["-r", capFile], {
      preferBinaryFirst: true,
      satisfied: capSatisfied,
      what: "capability packages",
      pinnedName: "capabilities",
    })
  ) {
    // pip stopped at its 30 minute limit: step 4 ends here (a second half hour per package is never spent).
    exitIfPipStopped();
    // pip -r is all or nothing: one package without a wheel must not leave the other sixteen uninstalled.
    log("the capability list did not install as one set - installing each package on its own");
    // A line that does not answer fails every package with every method (17 packages x 6 methods): ask the index once.
    const index = require("./doctor-probes.cjs").reachSync(["pypi.org"])["pypi.org"];
    if (index && index.state === "down") {
      log(
        "pypi.org does not answer, so the packages are not tried one by one; run npm run setup again when the line is back",
      );
    } else {
      for (const pin of capInstall) {
        if (!installWithMethods([pin.spec], { preferBinaryFirst: true, noUpgrade: true })) {
          exitIfPipStopped();
          log(`${pin.name} did not install`);
          incomplete.push(`${pin.name} did not install`);
          notice({
            id: `package:${pin.name}`,
            kind: "package",
            label: pin.name,
            reason: "it did not install",
            installManagerId: runtime.pipName(pin.name),
          });
        }
      }
    }
  }
  notePlainOnnx("the capability packages");
  for (const pin of capPins) {
    if (pin.name === "chromadb") continue;
    const mod =
      pin.importName ||
      (pin.name === "Pillow"
        ? "PIL"
        : pin.name === "PyAutoGUI"
          ? "pyautogui"
          : pin.name === "pywin32"
            ? "win32gui"
            : pin.name.toLowerCase().replace(/-/g, "_"));
    const importOk = capture(python, ["-c", `import ${mod}`]).status === 0;
    if (importOk) {
      log(`${pin.name} ok`);
      noticeCleared(`package:${pin.name}`);
    } else {
      log(`${pin.name} is not importable`);
      incomplete.push(`${pin.name} is not importable`);
      notice({
        id: `package:${pin.name}`,
        kind: "package",
        label: pin.name,
        reason: "it is not importable",
        installManagerId: runtime.pipName(pin.name),
      });
    }
  }
}

/**
 * A package of the lists above can depend on `onnxruntime` (faster-whisper, onnx-asr): pip does not know that the GPU
 * build already provides it and installs the CPU wheel on top. When that happened to a GPU or DirectML build, the plain
 * wheel is removed and the GPU build is put back from the same release, so the venv ends as the Install Manager left it.
 * The line says whether this run added the CPU wheel (and after which phase) or an earlier run left it there.
 */
function restoreGpuOnnxRuntime() {
  if (!onnxBefore || !onnxBefore.gpu.length) return;
  const now = installedOnnxRuntimes();
  if (!now.plain) return;
  const gpu = onnxBefore.gpu[0];
  log(
    onnxBefore.plain
      ? `a CPU onnxruntime wheel left by an earlier run sits beside ${gpu.name}; restoring ${gpu.name} ${gpu.version}`
      : `the CPU onnxruntime wheel was installed beside ${gpu.name}${onnxPlainSince ? ` (after ${onnxPlainSince})` : ""}; restoring ${gpu.name} ${gpu.version}`,
  );
  run(python, ["-m", "pip", "uninstall", "--yes", "--disable-pip-version-check", "onnxruntime"]);
  const back = putBackGpuOnnxRuntime(gpu);
  if (!back.ok) {
    notice({
      id: `package:${gpu.name}`,
      kind: "package",
      label: gpu.name,
      reason: back.reason || "it could not be restored beside the CPU wheel",
      installManagerId: "onnxruntime",
    });
  } else {
    noticeCleared(`package:${gpu.name}`);
  }
}

/** The CUDA family (12 or 13) of the installed onnxruntime-gpu, read from its own metadata; 0 when it does not say. */
function installedOrtFamily() {
  return engineTables()?.ortGpuFamily?.([sitePackagesDir()].filter(Boolean)) || 0;
}

/** The GPU stack tier a restored ONNX Runtime build belongs to: "directml", "cuda12", "cuda13", or "" when unknown. */
function restoreTier(gpu, deps = {}) {
  if (gpu.name === "onnxruntime-directml") return "directml";
  // The build that is there says itself which CUDA family it is: it comes back from the source of that family.
  const family = (deps.ortGpuFamily || installedOrtFamily)();
  if (family) return `cuda${family}`;
  const stackFor = deps.gpuStackFor !== undefined ? deps.gpuStackFor : gpuStackFor;
  if (typeof stackFor !== "function") return "";
  const tier = stackFor((deps.driver || nvidiaDriverVersion)()).tier;
  return tier === "cuda12" || tier === "cuda13" ? tier : "";
}

/**
 * Puts the GPU or DirectML build `gpu` ({ name, version }) back, the way installGpuOnnxRuntime installs it: the pinned,
 * SHA-256 checked wheel of this PC's tier (pinnedGpuOrtLines), from the verified wheel still in
 * temporary/downloads/ort-gpu/wheels when it is there (nothing is downloaded), else from the tier's own index (the CUDA 12
 * build only from its feed: PyPI holds another build under the same name). The health check of that install runs after
 * (a real GPU session; DirectML an import). When no pin names that version, the same version is installed by name: from
 * the CUDA 12 feed on that tier (never PyPI), from PyPI otherwise, and the line says it is not hash-checked.
 * `{ ok, reason? }`; never throws.
 */
function putBackGpuOnnxRuntime(gpu, deps = {}) {
  const say = deps.log || log;
  const runPip = deps.run || run;
  const check = deps.capture || capture;
  const fsx = deps.fs || fs;
  const py = deps.python || python;
  const pip = (...args) => runPip(py, ["-m", "pip", ...args, "--disable-pip-version-check"]);
  const tier = restoreTier(gpu, deps);
  const pinned =
    tier && gpu.version
      ? (deps.pinnedGpuOrtLines || pinnedGpuOrtLines)((deps.pyTag || venvPyTag)(), tier)
      : null;
  const pinFits =
    pinned &&
    pinned.version === gpu.version &&
    runtime.pipName(String(pinned.line).split("==")[0]) === runtime.pipName(gpu.name);
  let put = false;
  let hashed = false;
  if (pinFits) {
    const dir = deps.dir || path.join(root, "temporary", "downloads", "ort-gpu");
    // The same file name the install uses: the hashed step's closing line then names it "onnxruntime-gpu wheel"
    // (hashedLabel reads the folder of a requirements.txt), never the file name.
    const file = path.join(dir, "requirements.txt");
    const wheels = path.join(dir, "wheels");
    try {
      fsx.mkdirSync(dir, { recursive: true });
      fsx.writeFileSync(file, `${pinned.line}\n`);
      const exact = ["install", "--force-reinstall", "--no-deps", "--require-hashes"];
      const local = pinned.wheel?.name && fsx.existsSync(path.join(wheels, pinned.wheel.name));
      if (local) {
        say(
          `restoring ${gpu.name} ${gpu.version} from the verified wheel already on disk (SHA-256 checked)`,
        );
        put = pip(...exact, "--no-index", "--find-links", wheels, "-r", file).status === 0;
      }
      if (!put) {
        say(`restoring ${gpu.name} ${gpu.version} from its pinned wheel (SHA-256 checked)`);
        put = (pinned.indexes?.length ? pinned.indexes : [null]).some(
          (index) =>
            pip(...exact, ...(index ? ["--index-url", index] : []), "-r", file).status === 0,
        );
      }
      hashed = put;
    } catch {
      put = false;
    }
  }
  if (!put) {
    const spec = gpu.version ? `${gpu.name}==${gpu.version}` : gpu.name;
    if (tier === "cuda12") {
      // The CUDA 12 build lives on its own feed only: the same version is asked there by name, never from PyPI.
      const feeds =
        (deps.engines || engineTables())?.WHEEL_FEEDS?.["onnxruntime-gpu-cu12"]?.indexes || [];
      if (feeds.length)
        say(
          `NOTE ${spec} has no pinned wheel of this version; it is restored from the CUDA 12 feed without a hash check`,
        );
      put = feeds.some(
        (index) =>
          pip("install", "--force-reinstall", "--no-deps", "--index-url", index, spec).status === 0,
      );
      if (!put)
        return { ok: false, reason: "the CUDA 12 build could not be restored from its feed" };
    } else {
      say(
        `NOTE ${spec} has no pinned wheel of this version; it is restored from PyPI without a hash check`,
      );
      put = (deps.installWithMethods || installWithMethods)(
        ["--force-reinstall", "--no-deps", spec],
        {
          noUpgrade: true,
        },
      );
      if (!put) return { ok: false, reason: "it could not be restored beside the CPU wheel" };
    }
  }
  // The same health check the install runs: a real session on the card (a provider list names CUDA even when its DLLs are
  // missing), or an import for DirectML. A build that does not pass stays (it is the one that was there) and is named.
  // With no engine tables (no probe text) the check cannot run; the install itself is the answer then.
  const probe =
    gpu.name === "onnxruntime-directml"
      ? "import onnxruntime"
      : deps.probe !== undefined
        ? deps.probe
        : GPU_HEALTH_PROBE;
  const healthy = !probe || check(py, ["-c", probe]).status === 0;
  if (!healthy) {
    say(
      `NOTE ${gpu.name} ${gpu.version} is back${hashed ? " (SHA-256 checked)" : ""}, but its health check did not pass${gpu.name === "onnxruntime-directml" ? "" : " (a session on the GPU fell back to the CPU or did not open)"}`,
    );
    return { ok: false, reason: "it was restored, but its health check did not pass" };
  }
  say(`${gpu.name} ${gpu.version} restored and healthy${hashed ? " (SHA-256 checked)" : ""}`);
  return { ok: true };
}
restoreGpuOnnxRuntime();

if (upgradeTried && !kernelLoads() && !rollbackUpgrade()) {
  blockers.push(
    "the newest package releases broke the kernel and the earlier set could not be restored",
  );
}

// PyMuPDF (AGPL-3.0) is no default package (decision D-10): pdfplumber and pypdfium2 read PDF files. A missing PyMuPDF is
// one information line, never a notice.
if (capture(python, ["-c", "import pymupdf"]).status !== 0) {
  log("info: pymupdf is not installed (PDF reading uses pdfplumber and pypdfium2)");
}

if (capture(python, ["-c", "import chromadb"]).status !== 0) {
  log("note: chromadb not importable - FRIDAY falls back to SQLite memory.");
} else {
  log("chromadb ok (semantic memory enabled)");
}

/**
 * The semantic-memory embedding model is one of the local models: it is fetched in the local-models phase, after the
 * runtimes phase made sure Chroma imports. Without Chroma there is nothing to fetch (memory then uses the local index).
 */
function fetchMemoryModel() {
  if (!wantsPhase("local-models")) return;
  if (capture(python, ["-c", "import chromadb"]).status !== 0) return;
  fetchChromaEmbeddingModel();
}

/**
 * Chroma embeds every memory with a 79 MB model (all-MiniLM-L6-v2) that it downloads the first time memory is
 * used. Left to that moment it made the first recall slow, and on a slow line it froze the kernel long enough for
 * the readiness restart to time out. It is fetched here once, with a "still working" line, where a failure only
 * costs a note: without it FRIDAY downloads it on first use, off the event loop, or uses the local index.
 */
/** The FRIDAY folder the app and this setup share: FRIDAY_ROOT, else the folder Windows setup picked; "" elsewhere. */
function chromaFridayRoot() {
  if (process.env.FRIDAY_ROOT) return process.env.FRIDAY_ROOT;
  if (!win) return "";
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
  } catch {
    return "";
  }
}

function fetchChromaEmbeddingModel() {
  if (
    String(process.env.FRIDAY_PREFETCH ?? "").trim() === "0" ||
    envFlag(process.env.FRIDAY_OFFLINE)
  )
    return;
  // The model lives in the FRIDAY folder (<FRIDAY_ROOT>/cache/chroma), the same files the installed app's kernel reads
  // (electron/main.cjs sets the same CHROMA_CACHE_DIR; kernel/memory.py points Chroma at it). Chroma 1.x ignores the
  // variable itself and always uses ~/.cache/chroma, so the probe sets the class path the same way. Without a FRIDAY
  // folder (a hosted run) the home cache stays.
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const fridayRoot = chromaFridayRoot();
  const cache =
    process.env.CHROMA_CACHE_DIR ||
    (fridayRoot ? path.join(fridayRoot, "cache", "chroma") : path.join(home, ".cache", "chroma"));
  const probe = [
    "import os, pathlib",
    // Chroma's own download bar is a raw tqdm line next to FRIDAY's bars; the activity row of this step shows the progress.
    "os.environ['TQDM_DISABLE'] = '1'",
    "from chromadb.utils import embedding_functions as e",
    "cache = os.environ.get('CHROMA_CACHE_DIR', '')",
    "if cache and hasattr(e, 'ONNXMiniLM_L6_V2'):",
    "    m = e.ONNXMiniLM_L6_V2",
    "    m.DOWNLOAD_PATH = pathlib.Path(cache) / 'onnx_models' / m.MODEL_NAME",
    // The CPU provider only (the GPU build of ONNX Runtime would try TensorRT first and print a block of loader errors)
    // and ONNX Runtime's own log kept to errors, the same as kernel/memory.py does for the running kernel.
    "try:",
    "    import onnxruntime as ort",
    "    ort.set_default_logger_severity(3)",
    "except Exception:",
    "    pass",
    "if hasattr(e, 'ONNXMiniLM_L6_V2'):",
    "    m = e.ONNXMiniLM_L6_V2",
    "    first = m.__init__",
    "    def cpu_only(self, preferred_providers=None, *a, **k):",
    "        first(self, preferred_providers or ['CPUExecutionProvider'], *a, **k)",
    "    m.__init__ = cpu_only",
    "f = getattr(e, 'DefaultEmbeddingFunction', None) or getattr(e, 'ONNXMiniLM_L6_V2')",
    "f()(['FRIDAY memory'])",
  ].join("\n");
  // Chroma keeps the model under <cache>/onnx_models/all-MiniLM-L6-v2/onnx. When it is there the step only loads it once
  // to prove it works, and says so (it used to say "fetching ... once" on every run).
  const present = fs.existsSync(
    path.join(cache, "onnx_models", "all-MiniLM-L6-v2", "onnx", "model.onnx"),
  );
  log(
    present
      ? "the semantic-memory embedding model (all-MiniLM-L6-v2) is already on disk; checking that it loads"
      : "fetching the semantic-memory embedding model (all-MiniLM-L6-v2, about 79 MB, once)",
  );
  const result = require("./with-activity.cjs").withActivityCommand(
    "semantic-memory model",
    [cache],
    python,
    ["-c", probe],
    { cwd: root, env: { ...process.env, CHROMA_CACHE_DIR: cache } },
    // A download of 79 MB: three minutes with nothing growing in the cache ends it, and fifteen minutes is the longest it
    // may take (the step then tries again on the next run). Starting values, not measured on the owner's PC.
    { combine: "sum", idleMs: 180_000, hardMs: 15 * 60_000 },
  );
  log(
    result.status === 0
      ? "semantic-memory embedding model ready"
      : "NOTE the semantic-memory model was not downloaded; it is fetched on first use, or memory uses the local index (npm run doctor tries again)",
  );
  if (result.status === 0) noticeCleared("model:chroma-minilm");
  else
    notice({
      id: "model:chroma-minilm",
      kind: "model",
      label: "semantic-memory embedding model (all-MiniLM-L6-v2)",
      reason: "it was not downloaded; it is fetched on first use",
    });
}

/**
 * An NVIDIA card makes speech several times faster, but faster-whisper needs the CUDA 12 math libraries
 * (cuBLAS and cuDNN 9) next to it, and a Windows PC with only a newer CUDA toolkit has neither: speech
 * silently stayed on the CPU. pip ships both as ordinary wheels, so they are installed on an NVIDIA PC.
 * Best effort: without them speech works on the CPU as before.
 */
/** The venv Python's wheel tag (`cp314`), or "" when it cannot be read. */
function venvPyTag() {
  const tag = capture(python, [
    "-c",
    "import sys; print(f'cp{sys.version_info[0]}{sys.version_info[1]}')",
  ]);
  const text = String(tag.stdout || "").trim();
  return /^cp\d+$/.test(text) ? text : "";
}

/** The engine tables (electron/engine-install.cjs), or null when they cannot be read. */
function engineTables() {
  try {
    return require("./electron-module.cjs").load("engine-install.cjs");
  } catch {
    return null;
  }
}

/**
 * Runs one resolver call of electron/engine-install.cjs in a child (this script is synchronous) with a ticker process
 * beside it, so a PyPI read that takes a minute shows "still working" with the time instead of a silent console. `call` is
 * the JavaScript expression that returns the resolver's promise; its JSON answer comes back as `{ answer, why }`, where
 * `why` is the true cause (DNS, TLS, timeout, an HTTP status) when the child could not read the index at all.
 */
function runResolver(label, call, timeout) {
  const code = [
    `const net = require(${JSON.stringify(require.resolve("./electron-module.cjs"))});`,
    `Promise.resolve().then(() => net.load("engine-install.cjs").${call})`,
    ".then((answer) => { process.stdout.write(JSON.stringify(answer ?? null)); process.exit(0); },",
    "  (error) => { process.stderr.write(net.load('net-cause.cjs').describeNetworkError(error)); process.exit(1); });",
  ].join("\n");
  const done = require("./with-activity.cjs").withActivity(
    label,
    [],
    () =>
      require("node:child_process").spawnSync(process.execPath, ["-e", code], {
        timeout,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      }),
    { first: 4000, every: 10000 },
  );
  let answer = null;
  try {
    answer = JSON.parse(String(done.stdout || "null"));
  } catch {
    answer = null;
  }
  const timedOut = done.error && done.error.code === "ETIMEDOUT";
  const why = timedOut
    ? `no answer within ${Math.round(timeout / 1000)} s`
    : String(done.stderr || (done.error && done.error.message) || "")
        .trim()
        .slice(0, 200);
  return { answer, why: done.status === 0 ? "" : why };
}

/** The child resolver's budget: 4 minutes for the parallel read and its retry; a one-part-at-a-time read (the Doctor's later ways) asks each part for its own long wait, so it gets 10. */
function resolverChildTimeoutMs(env = process.env) {
  return String(env.FRIDAY_RESOLVE_SERIAL || "") === "1" ? 600_000 : 240_000;
}

/**
 * Reads, once per run, the wheels of `bundleIds` from the official source (PyPI JSON: the exact wheel file of this
 * platform and Python with the SHA-256 PyPI publishes, or the CUDA 12 feed) and stores them with the resolver, BEFORE
 * the plan and the pinned lines are read: they are installed with --require-hashes, and the plan's sizes are the real
 * wheel sizes. Wheels already stored are not asked again. Offline, or when PyPI cannot be read, nothing is stored and
 * the status stays "unresolved". The resolver runs in a child process (this script is synchronous).
 * Returns `{ <bundle>: { state: "resolved"|"unavailable"|"unresolved", bytes, reason? } }`.
 */
function resolveBundlesSync(bundleIds) {
  const engines = engineTables();
  if (!win || process.arch !== "x64" || !engines?.bundleWheelStatus) return {};
  const tag = venvPyTag();
  const todo = bundleIds.filter((id) => !bundleReads.has(id));
  if (todo.length && !envFlag(process.env.FRIDAY_OFFLINE)) {
    // One child resolves every wheel of every bundle at once (Promise.all inside resolveBundleWheels).
    const read = runResolver(
      "reading the newest wheels from PyPI",
      `resolveBundleWheels(${JSON.stringify(todo)},{python:${JSON.stringify(tag)}})`,
      resolverChildTimeoutMs(),
    );
    if (read.why) {
      log(`could not read PyPI for the GPU wheels: ${read.why}`);
      for (const id of todo) bundleCauses.set(id, read.why);
    }
    for (const id of todo) {
      const status = read.answer?.bundles?.[id];
      if (status && status.state === "unresolved" && status.reason) {
        if (status.cause) bundleCauses.set(id, String(status.cause));
        log(`${id}: not resolved (${String(status.reason).slice(0, 400)})`);
      }
    }
  }
  for (const id of todo) bundleReads.set(id, true);
  return Object.fromEntries(
    bundleIds.map((id) => [id, engines.bundleWheelStatus(id, tag ? { python: tag } : {})]),
  );
}

/** True when the venv's onnxruntime-gpu really lists CUDAExecutionProvider (engine-install.cjs onnxRuntimeBuild). */
function ortReportsCuda() {
  return engineTables()?.onnxRuntimeBuild?.(python)?.gpu === true;
}

/** Why a bundle cannot be installed hashed, as a clause: "not available for this PC: ..." or the resolver's own reason. */
function bundleWhy(name) {
  const engines = engineTables();
  if (win && process.arch !== "x64")
    return "not available for this PC: Windows on ARM has no hashed GPU wheel";
  const status = engines?.bundleWheelStatus?.(name, { python: venvPyTag() });
  if (status?.state === "unavailable") return `not available for this PC: ${status.reason}`;
  const generic = String(
    status?.reason || "the index could not be read, so no hashed wheel could be resolved",
  );
  const cause = bundleCauses.get(name);
  return cause && !generic.includes(cause) ? `${generic} (${cause})` : generic;
}

/**
 * A cheap check that the CUDA 12 libraries really load on the card (ctranslate2 sees the GPU, cuBLAS 12 and cuDNN 9 load),
 * recorded in <root>/runtime/gpu-smoke.json for the voice plan and the Models page. A failure is a notice (optional),
 * never a failed setup.
 */

/**
 * The bounded GPU speech proof (kernel/gpu_proof.py through scripts/gpu-speech-proof.cjs), run once the voice models are on
 * disk: the speech size this PC's plan picks (the plan as if the card were verified) opens on CUDA and decodes a generated
 * clip. One line says the result; the answer is stored in runtime/gpu-smoke.json, which the voice plan and Doctor read. A
 * failure is an optional notice, never a failed setup. Nothing runs where the plan keeps speech on the CPU or there is no card.
 * Returns `{ proven, when }` (scripts/gpu-speech-proof.cjs proofOutcome), which the voice check's summary line reads.
 */
function gpuSpeechProofStep(fridayRoot) {
  const none = { proven: false, when: null };
  if (!win || process.env.FRIDAY_GPU_SPEECH_LIBS === "0") return none;
  try {
    if (!nvidiaCard().present) return none;
    const weights = require("./electron-module.cjs").load("voice-weights.cjs");
    const planned = weights.budgetForProbe(
      weights.probeHardware({ cudaRuntimeReady: true, ignoreGpuProof: true }),
    );
    if (planned.sttDevice !== "cuda") {
      log("GPU speech proof: not needed (this PC's plan keeps speech on the CPU)");
      return none;
    }
    const wanted = { size: planned.sttSize, compute: planned.sttCompute, python: venvPyTag() };
    const proof = gpuProof();
    const stored = proof.readRecord(fridayRoot);
    if (!proof.proofStale(stored, wanted)) {
      log("GPU speech proof: already proven today; not run again");
      return proof.proofOutcome(stored?.proof, "today");
    }
    if (gpuSmokeStale()) {
      const check = gpuSmokeCheck();
      if (!check.ok) {
        log(
          "NOTE GPU speech proof: not run, the CUDA 12 libraries did not load (see the check above)",
        );
        return none;
      }
    }
    log(
      `GPU speech proof: loading ${wanted.size} ${wanted.compute} on the GPU for a 1.5 s clip (at most 60 s, no download)`,
    );
    const result = proof.runWanted(wanted, { python, kernelDir, root: fridayRoot });
    log(proof.proofLine(result, wanted));
    proof.storeProof(fridayRoot, result, wanted);
    if (result.ok === false) {
      notice({
        id: "package:gpu-proof",
        stage: 8,
        repair: runtime.phaseRepairCommand("voice-models"),
        kind: "voice",
        label: "GPU speech proof",
        reason: `${result.reason}; speech stays on the CPU`.slice(0, 160),
        installManagerId: "cuda-libs",
        optional: true,
      });
    } else if (result.ok === true) noticeCleared("package:gpu-proof");
    return proof.proofOutcome(result, "this run");
  } catch (error) {
    log(`NOTE GPU speech proof: could not run (${String(error?.message || error).slice(0, 120)})`);
    return none;
  }
}

/**
 * The CPU speech bench (kernel/gpu_proof.py `--cpu-bench`): large-v3-turbo int8 on a generated clip, once per PC, when this
 * PC's plan says `pending-bench` (24 GB of RAM, 8 physical cores, the weights fetched above). The record it writes is what
 * the voice plan and kernel/stt.py read to promote turbo to the live ear; no record, or a slow one, keeps small.
 */
function cpuSpeechBenchStep(fridayRoot) {
  try {
    const voice = thisPcPlan()?.voice;
    if (voice?.cpuPromotion?.state !== "pending-bench") return;
    const weights = require("./electron-module.cjs").load("voice-weights.cjs");
    const proof = gpuProof();
    log(
      "CPU speech bench: measuring large-v3-turbo int8 on an 8 s clip (at most 3 min, no download)",
    );
    const result = proof.runCpuBench({
      python,
      kernelDir,
      root: fridayRoot,
      ramGb: voice.totalRamGb,
      cores: voice.physicalCores,
    });
    log(proof.cpuBenchLine(result, { maxRtf: weights.CPU_PROMOTION.maxRtf }));
    proof.storeCpuBench(fridayRoot, result, {
      ramGb: voice.totalRamGb,
      cores: voice.physicalCores,
    });
  } catch (error) {
    log(`NOTE CPU speech bench: could not run (${String(error?.message || error).slice(0, 120)})`);
  }
}

/** True when the recorded smoke check is missing, unreadable, failed, older than a day, or made for another Python tag. */
function gpuSmokeStale() {
  try {
    const file = path.join(noticeRoot() || root, "runtime", "gpu-smoke.json");
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    const age = Date.now() - Date.parse(rec?.at);
    return (
      rec?.ok !== true ||
      !Number.isFinite(age) ||
      age > 24 * 3600 * 1000 ||
      age < -3600 * 1000 ||
      rec.python !== venvPyTag()
    );
  } catch {
    return true;
  }
}

function gpuSmokeCheck() {
  let result = { ok: false, devices: 0, cublas: false, cudnn: false, reason: "not run" };
  try {
    const got = capture(python, ["-I", "-c", GPU_SMOKE_CODE], { timeout: 60000 });
    const parsed = JSON.parse(
      String(got.stdout || "")
        .trim()
        .split(/\r?\n/)
        .pop(),
    );
    const ok = parsed.devices > 0 && parsed.cublas === true && parsed.cudnn === true;
    result = {
      ok,
      devices: parsed.devices,
      cublas: parsed.cublas === true,
      cudnn: parsed.cudnn === true,
      reason: ok
        ? ""
        : parsed.error ||
          (parsed.devices > 0
            ? "cuBLAS 12 or cuDNN 9 did not load"
            : "ctranslate2 reports no CUDA device"),
    };
  } catch {
    result.reason = "the check could not run";
  }
  try {
    const file = path.join(noticeRoot() || root, "runtime", "gpu-smoke.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // The speech proof (scripts/gpu-speech-proof.cjs) lives in the same record: a library recheck keeps it.
    const proof = gpuProof().readRecord(noticeRoot() || root)?.proof;
    fs.writeFileSync(
      file,
      `${JSON.stringify({ ...result, ...(proof ? { proof } : {}), at: new Date().toISOString(), python: venvPyTag() }, null, 2)}\n`,
    );
  } catch {
    /* the record is a courtesy */
  }
  if (result.ok) {
    log(`GPU speech check passed (${result.devices} CUDA device(s), cuBLAS 12 and cuDNN 9 load)`);
    noticeCleared("package:gpu-smoke");
  } else {
    log(
      `NOTE GPU speech check: ${result.reason}; speech large models stay on what the card can prove`,
    );
    notice({
      id: "package:gpu-smoke",
      stage: 5,
      repair: "node scripts/setup-python.cjs --phase gpu-libs",
      kind: "package",
      label: "GPU speech check (CUDA 12 libraries)",
      reason: `${result.reason}; setup checks it again when it next runs (the record is older than a day, failed, or for another Python)`,
      installManagerId: "cuda-libs",
      optional: true,
    });
  }
  return result;
}

/** The pinned `name==version --hash=sha256:...` lines of one PIP_BUNDLES entry for Windows x64, or null when no pin fits. */
function pinnedBundleLines(name, want = "lines") {
  if (!win || process.arch !== "x64") return null;
  try {
    const { PIP_BUNDLES, PINNED_WHEELS, planWheels } =
      require("./electron-module.cjs").load("engine-install.cjs");
    const bundle = PIP_BUNDLES[name];
    if (!bundle) return null;
    const resolved = Object.fromEntries(
      bundle.parts.map((part) => {
        const pin = PINNED_WHEELS[part.pin || part.dist];
        return [
          part.pin || part.dist,
          pin ? { ok: true, version: pin.version, assets: pin.assets } : { ok: false },
        ];
      }),
    );
    const plan = planWheels(bundle, resolved);
    // `want` "plan": the whole plan (`lines` and `wheels` with name, SHA-256, size and address) for the parallel fetch.
    return plan.ok ? (want === "plan" ? plan : plan.lines) : null;
  } catch {
    return null;
  }
}

/**
 * The wheels of pinned bundles fetched through the parallel pool of scripts/fetch-file.cjs (16 connections, resumable,
 * each file checked against its SHA-256) into temporary/downloads/wheelhouse, so the pip install that follows only
 * unpacks them. pip alone fetches one wheel at a time over one connection (1.3 GB took 3m16s). A wheel whose version is
 * already installed whole (`deps.inPlace`) is not fetched again: pip finds it satisfied. Returns the folder, or null when nothing was fetched or the pool did not finish (pip then downloads the wheels itself, as before).
 */
function prefetchBundleWheels(names, deps = {}) {
  const inPlace =
    deps.inPlace ||
    (typeof bundlePartsInPlace === "function"
      ? Object.assign({}, ...names.map((name) => bundlePartsInPlace(name)))
      : {});
  const here = (wheel) => Boolean(wheel.dist) && inPlace[wheel.dist] === wheel.version;
  if (String((deps.env || process.env).FRIDAY_PIP_ONLY || "") === "1") return null;
  const house = path.join(root, "temporary", "downloads", "wheelhouse");
  const rows = [];
  for (const name of names) {
    for (const wheel of (deps.planOf || ((id) => pinnedBundleLines(id, "plan")))(name)?.wheels ||
      []) {
      if (here(wheel)) continue;
      if (
        !/^https:\/\//i.test(String(wheel.url || "")) ||
        !/^[a-f0-9]{64}$/.test(wheel.sha256 || "")
      )
        continue;
      if (!/^[\w.+-]+\.whl$/i.test(String(wheel.name || ""))) continue;
      rows.push({
        url: wheel.url,
        out: path.join(house, wheel.name),
        sha256: wheel.sha256,
        label: wheel.name,
      });
    }
  }
  if (!rows.length) return null;
  const planned = names.reduce(
    (sum, name) =>
      sum +
      ((deps.planOf || ((id) => pinnedBundleLines(id, "plan")))(name)?.wheels || []).filter(
        (wheel) => !here(wheel),
      ).length,
    0,
  );
  const list = path.join(root, "temporary", "downloads", "bundle-wheels.json");
  try {
    fs.mkdirSync(house, { recursive: true });
    fs.writeFileSync(list, JSON.stringify(rows));
    const result = (deps.spawn || spawnSync)(
      process.execPath,
      [path.join(__dirname, "fetch-file.cjs"), "--files", list],
      { stdio: "inherit", shell: false, cwd: root, env: process.env },
    );
    fs.rmSync(list, { force: true });
    if (!result || result.error || result.status !== 0) {
      console.error(
        "[FRIDAY] the parallel wheel download did not finish; pip downloads the wheels itself",
      );
      return null;
    }
    // `complete`: every wheel of the plan is in the folder (the offline method may run); false when one had no address.
    return { dir: house, files: rows.map((row) => row.out), complete: rows.length === planned };
  } catch {
    return null;
  }
}

/** Removes the wheels a bundle install used from the wheelhouse (they are scratch; pip's own cache keeps what it needs). */
function dropBundleWheels(house) {
  for (const file of house?.files || []) fs.rmSync(file, { force: true });
}

/** The pinned lines of the CUDA 12 speech libraries (ctranslate2 keeps CUDA 12 on every NVIDIA tier). */
function pinnedCudaLibsLines() {
  return pinnedBundleLines("cuda-libs");
}

/** This PC's plan, read once (a second reader would measure the PC again). */
function thisPcPlan() {
  if (planMemo === undefined)
    planMemo = require("./prefetch-models.cjs").readPlanSync(process.env, { write: true });
  return planMemo;
}

/**
 * The ONE plan could not be read (the planner failed): the GPU items are not decided from the card alone. One NOTICE and
 * a repair, never a silent second rule. Returns undefined, like the steps that call it.
 */
function planUnreadable(id, label) {
  notice({
    id,
    kind: "package",
    label,
    reason: "this PC's plan could not be read, so nothing was decided for it",
    repair: "npm run setup",
  });
  return undefined;
}

function installGpuSpeechLibraries() {
  if (!win || process.env.FRIDAY_GPU_SPEECH_LIBS === "0") return;
  // nvidia-smi answers once per run (nvidiaCard reads the run's record first).
  if (!nvidiaCard().present) return;
  // The wheels this card's stack needs are read from PyPI (exact file and SHA-256) before the plan is made, so the plan
  // states real sizes and the installs below run with --require-hashes.
  resolveBundlesSync([
    "cuda-libs",
    ...(typeof gpuStackFor === "function" ? gpuStackFor(nvidiaDriverVersion()).bundles : []),
  ]);
  // This PC's plan decides (electron/setup-plan.cjs): the libraries are installed only when it says install (an NVIDIA
  // card whose driver reports CUDA 12, a compute capability the libraries support, room on the disk, a line that may
  // carry about 1.2 GB). Without a readable plan nothing is decided here: that is an error to repair, not a second rule.
  const plan = thisPcPlan();
  if (!plan) return planUnreadable("package:cuda-libs", "GPU speech libraries");
  const libs = plan?.required.find((row) => row.id === "cuda-libs");
  if (plan && libs?.action !== "install" && libs?.action !== "defer") {
    const why = (plan.skipped || []).find((row) => row.id === "cuda-libs")?.reason;
    log(
      libs?.action === "present"
        ? "GPU speech libraries ok (this PC's plan: already present)"
        : `GPU speech libraries not installed: ${why || "this PC's plan does not need them"}`,
    );
    return;
  }
  if (libs?.action === "defer") {
    log(
      "GPU speech libraries wait for a better moment (offline, metered line or battery); npm run doctor installs them later",
    );
    return;
  }
  // An earlier stage of this run already found the libraries current (the ledger): nothing is probed or listed again.
  if (checkedAction("package:cuda-libs") === "reuse") {
    noticeCleared("package:cuda-libs");
    return;
  }
  if (capture(python, CUDA_LIBS_PROBE).status === 0 && cudaLibsCurrent()) {
    const pins = pinnedCudaLibsLines();
    // A present set keeps its size (on disk, like the ONNX Runtime line), so the closing row never shows it as "-".
    const onDisk = installedSizeMb(["nvidia-cublas-cu12", "nvidia-cudnn-cu12"]);
    if (pins) {
      log(`GPU speech libraries ok (cuBLAS 12, cuDNN 9, the newest wheels, ${onDisk} MB on disk)`);
      const libsNow = pins.map((line) => String(line).split(/\s/)[0]).join(", ");
      recordItem(
        "package:cuda-libs",
        { version: libsNow, newest: libsNow, action: "reuse" },
        CUDA_LIBS_FOLDER,
      );
    } else {
      // The wheels were not resolved: the DLLs load, but nothing proves they are the newest, so the line says so.
      log(
        `GPU speech libraries ok (cuBLAS 12, cuDNN 9 load, ${onDisk} MB on disk; the newest wheel was not re-checked: ${bundleWhy("cuda-libs")})`,
      );
      const have = installedVersions();
      const libsNow = ["nvidia-cublas-cu12", "nvidia-cudnn-cu12"]
        .map((name) => {
          const version = have[name] || have[name.replace(/-/g, "_")];
          return version ? `${name}==${version}` : "";
        })
        .filter(Boolean)
        .join(", ");
      recordItem(
        "package:cuda-libs",
        { version: libsNow || "installed", newest: "", action: "reuse" },
        CUDA_LIBS_FOLDER,
      );
    }
    noticeCleared("package:cuda-libs");
    if (gpuSmokeStale()) gpuSmokeCheck();
    return;
  }
  log(
    "NVIDIA GPU found: installing the CUDA 12 libraries speech needs on the card (cuBLAS and cuDNN, about 1 GB, once)",
  );
  // The plan names exact wheels with SHA-256 (electron/engine-install.cjs PINNED_WHEELS, the same pins the Install
  // Manager installs): pip checks every file against them (--require-hashes, --no-deps because every part is pinned).
  // A hash that does not match fails the install and is never retried unpinned. Plain pip is used only when no pin
  // fits this PC (a platform the pins do not cover), and it says so.
  const pinned = pinnedCudaLibsLines();
  let ok;
  if (pinned) {
    const file = path.join(root, "temporary", "downloads", "cuda-libs-pinned.txt");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${pinned.join("\n")}\n`);
    log(
      `installing the pinned CUDA 12 libraries (${pinned.map((l) => l.split(" ")[0]).join(", ")}) with SHA-256 checks`,
    );
    ok = installWithMethods(["--require-hashes", "--no-deps", "-r", file], {
      preferBinaryFirst: true,
      noUpgrade: true,
      bundle: "cuda-libs",
    });
  } else {
    log(
      `NOTE the CUDA 12 libraries have no hashed wheel (${bundleWhy("cuda-libs")}); they are installed from PyPI WITHOUT a hash check`,
    );
    ok = installWithMethods(["nvidia-cublas-cu12", "nvidia-cudnn-cu12>=9,<10"], {
      preferBinaryFirst: true,
      noUpgrade: true,
    });
  }
  // pip stopped at its limit inside this install: step 4 ends here, it never goes on with a half-installed set.
  exitIfPipStopped();
  log(
    ok
      ? "GPU speech libraries installed"
      : "NOTE the GPU speech libraries did not install; speech runs on the CPU (npm run doctor tries again)",
  );
  if (ok) {
    noticeCleared("package:cuda-libs");
    const libsNow = (pinned || []).map((line) => String(line).split(/\s/)[0]).join(", ");
    recordItem(
      "package:cuda-libs",
      { version: libsNow, newest: libsNow, action: "install" },
      CUDA_LIBS_FOLDER,
    );
    gpuSmokeCheck();
  } else
    notice({
      id: "package:cuda-libs",
      stage: 5,
      repair: "node scripts/setup-python.cjs --phase gpu-libs",
      kind: "package",
      label: "GPU speech libraries (cuBLAS 12, cuDNN 9)",
      reason: "they did not install; speech runs on the CPU",
      installManagerId: "cuda-libs",
    });
}

/**
 * The NVIDIA card as nvidia-smi answers it, asked ONCE per run: the GPU rows the run's PC record holds (a matching
 * fingerprint, prefetch-models.cjs readPcRecord) answer it when one holds an NVIDIA row, and `nvidia-smi -L` runs once when none does.
 * `driver` is null when only the probe answered (nvidiaDriverVersion then asks once).
 */
function nvidiaCard() {
  if (cardMemo) return cardMemo;
  if (win) {
    try {
      // The record's NVIDIA verdict is final: a measured "no NVIDIA card" asks nvidia-smi nothing (M15).
      const verdict = require("./prefetch-models.cjs").recordedNvidiaVerdict(
        noticeRoot(),
        process.env,
      );
      if (verdict) {
        cardMemo = { present: verdict.present, driver: verdict.driver || "" };
        return cardMemo;
      }
    } catch {
      /* no record: the probe below answers */
    }
  }
  // No record, or one whose NVIDIA probe failed: nvidia-smi -L answers, once (memoised).
  const smi = win ? capture("nvidia-smi", ["-L"]) : null;
  cardMemo = {
    present: Boolean(smi) && smi.status === 0 && /GPU/i.test(String(smi.stdout || "")),
    driver: null,
  };
  return cardMemo;
}

/** The `driver_version` nvidia-smi reports for the first GPU ("581.15"), or "" when it cannot be read. */
function nvidiaDriverVersion() {
  // The run's record answers first (nvidiaCard); `nvidia-smi` is asked only when no record holds the card.
  const card = typeof nvidiaCard === "function" ? nvidiaCard() : { driver: null };
  if (card.driver !== null) return card.driver;
  const out = capture("nvidia-smi", ["--query-gpu=driver_version", "--format=csv,noheader"]);
  if (out.status !== 0) return "";
  return (
    String(out.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || ""
  );
}

/**
 * Installs the library bundles of a GPU stack (everything before its ONNX Runtime bundle), in order, each by SHA-256 pin
 * (`--require-hashes --no-deps`, never retried unpinned). The CUDA 12 pair is skipped when its DLLs are already there.
 * `{ ok: true }`, or `{ ok: false, reason }` for the first bundle that did not install.
 */
function installTierLibraries(stack, { force = false } = {}) {
  for (const name of stack.bundles) {
    const bundle = PIP_BUNDLES[name];
    if (!bundle || bundle.conflicts.length) continue;
    if (
      !force &&
      name === "cuda-libs" &&
      capture(python, CUDA_LIBS_PROBE).status === 0 &&
      cudaLibsCurrent()
    )
      continue;
    const lines = pinnedBundleLines(name);
    if (!lines)
      return {
        ok: false,
        reason: `the ${bundle.id} cannot be installed: ${bundleWhy(name)} (never installed unhashed)`,
      };
    const file = path.join(root, "temporary", "downloads", `${name}-pinned.txt`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
    log(`installing the ${bundle.id} (${lines.length} pinned wheels) with SHA-256 checks`);
    if (
      !installWithMethods(["--require-hashes", "--no-deps", "-r", file], {
        preferBinaryFirst: true,
        noUpgrade: true,
        bundle: name,
      })
    )
      return { ok: false, reason: `the ${bundle.id} did not install` };
  }
  return { ok: true };
}

/**
 * The GPU build of ONNX Runtime, when this PC's plan says so (`onnxruntime` variant gpu). The NVIDIA driver picks the stack
 * (electron/engine-install.cjs gpuStackFor): the CUDA 12.9 set and the newest final CUDA 12 ONNX Runtime of its official
 * feed from driver 576, DirectML below that (CUDA 13 only once the ear runs on it: one environment holds one family); the
 * stack's libraries are installed first, in order. The same resolved, hash-checked wheel the Install Manager installs
 * (electron/engine-install.cjs PINNED_WHEELS, the resolver's stored answer), in the same order as its bundle: the wheel is
 * downloaded and verified first, a copy of the CPU wheel is kept, the CPU wheel is removed (two builds never sit together,
 * they share one module), the GPU wheel is installed, and a health check must pass. A failure puts the CPU wheel back from
 * the kept copy and records a notice; it never stops the setup, and the CPU wheel that was working keeps working.
 * With no stored answer yet it is asked once (a short node run of the resolver; offline it stays null and the step says so).
 */
function pinnedGpuOrtLines(pyTag, tier = "cuda13") {
  try {
    const key =
      tier === "cuda12"
        ? "onnxruntime-gpu-cu12"
        : tier === "directml"
          ? "onnxruntime-directml"
          : "onnxruntime-gpu";
    const engines = require("./electron-module.cjs").load("engine-install.cjs");
    const find = () => {
      const pin = engines.PINNED_WHEELS[key];
      const wheel = pin?.assets.find((asset) => asset.name.includes(`-${pyTag}-`));
      return pin && wheel && /^[a-f0-9]{64}$/.test(wheel.sha256) ? { pin, wheel } : null;
    };
    let hit = find();
    // The newest wheel is asked every time a decision needs it (the resolver applies its TTL, ETag and run-id dedupe, so
    // the same run never reads the index twice); a stored answer is only the fallback when nothing could be read.
    if (/^cp\d+$/.test(pyTag) && !envFlag(process.env.FRIDAY_OFFLINE) && !ortResolved.has(key)) {
      ortResolved.add(key);
      // The resolver writes its answer into the FRIDAY data root; a child process keeps this script synchronous.
      const read = runResolver(
        `reading the newest ${key} wheel from its index`,
        `resolveRunner(${JSON.stringify(`wheel:${key}`)},{python:${JSON.stringify(pyTag)}})`,
        90_000,
      );
      if (read.why) log(`could not read the index for ${key}: ${read.why}`);
      else if (read.answer && read.answer.ok === false && read.answer.reason)
        log(`${key}: ${String(read.answer.reason).slice(0, 160)}`);
      hit = find();
    }
    return hit
      ? {
          line: `${hit.pin.dist || key}==${hit.pin.version} --hash=sha256:${hit.wheel.sha256}`,
          version: hit.pin.version,
          wheel: hit.wheel,
          ...(engines.WHEEL_FEEDS[key] ? { indexes: engines.WHEEL_FEEDS[key].indexes } : {}),
        }
      : null;
  } catch (error) {
    // A programming error (a name used before its declaration) must show up, not read as "no pin".
    if (error instanceof ReferenceError) throw error;
    return null;
  }
}

function installedPlainOrtVersion() {
  const listed = capture(python, [
    "-m",
    "pip",
    "list",
    "--format=json",
    "--disable-pip-version-check",
  ]);
  try {
    const row = JSON.parse(String(listed.stdout || "[]")).find(
      (item) => runtime.pipName(item?.name) === "onnxruntime",
    );
    return row ? String(row.version || "") : "";
  } catch {
    return "";
  }
}

/**
 * The record of one Python runtime item in the setup ledger (scripts/setup-ledger.cjs): `{ state, kind, version, action,
 * newest, checkedAt, runId }`, so a later stage of the same run reads it (`checkedThisRun`) and does not check or download
 * the same item again. `where` (a folder of the installed files) also goes into the install inventory. Never throws.
 */
function recordItem(id, fields, folder) {
  try {
    const root = noticeRoot();
    if (!root) return;
    // `folder` is the package folder inside the venv's site-packages (nvidia, onnxruntime): the inventory path.
    const where = folder ? path.join(sitePackagesDir(), folder) : "";
    const ledger = require("./setup-ledger.cjs");
    ledger.setItem(
      id,
      {
        state: "verified",
        stage: "runtimes",
        kind: "package",
        ...fields,
        checkedAt: new Date().toISOString(),
        runId: process.env.FRIDAY_RUN_ID || "",
      },
      { root },
    );
    if (where)
      ledger.recordInventory(
        id,
        { kind: "package", version: fields.version, path: where, home: "friday-python-env" },
        { root },
      );
  } catch {
    /* the record is a courtesy */
  }
}

/** The action this run already decided for `id` ("reuse", "update", "install"), or "" when this run did not check it yet. */
function checkedAction(id) {
  try {
    const runId = process.env.FRIDAY_RUN_ID;
    const root = noticeRoot();
    if (!runId || !root) return "";
    return require("./setup-ledger.cjs").checkedThisRun(id, runId, { root })?.action || "";
  } catch {
    return "";
  }
}

/**
 * The GPU or DirectML build of ONNX Runtime the venv really has, from ONE Python run (engine-install.cjs onnxRuntimeBuild):
 * `{ usable, dist, version, tier }`. CUDA counts when the module lists CUDAExecutionProvider, DirectML when it lists
 * DmlExecutionProvider; a dist without its provider is not usable (it is repaired).
 */
function installedOrtGpu() {
  const build = engineTables()?.onnxRuntimeBuild?.(python);
  // A probe that timed out is "could not be read", never "not installed": the build there is kept.
  if (build?.unreadable) return { usable: true, dist: "", version: "", tier: "", unreadable: true };
  if (build?.gpu)
    return {
      usable: true,
      dist: "onnxruntime-gpu",
      version: build.versions?.["onnxruntime-gpu"] || "",
      tier: "cuda",
      family: typeof installedOrtFamily === "function" ? installedOrtFamily() : 0,
    };
  if (build?.directml)
    return {
      usable: true,
      dist: "onnxruntime-directml",
      version: build.versions?.["onnxruntime-directml"] || "",
      tier: "directml",
    };
  return { usable: false, dist: "", version: "", tier: "" };
}

/**
 * Is the installed GPU or DirectML ONNX Runtime the newest release (a real PEP 440 compare against the wheel the resolver
 * read)? When the newest cannot be read (offline), the build that works is kept.
 */
function ortIsCurrent(have) {
  const tables = engineTables();
  const pyTag = String(
    capture(python, ["-c", "import sys; print(f'cp{sys.version_info[0]}{sys.version_info[1]}')"])
      .stdout || "",
  ).trim();
  let tier = have.tier === "directml" ? "directml" : "cuda13";
  if (have.tier === "cuda" && typeof tables?.gpuStackFor === "function") {
    const stack = tables.gpuStackFor(nvidiaDriverVersion());
    // A driver that now fits another stack than the installed build: the stack of the driver decides. A build of the other
    // CUDA family is never current, whatever its version number says (both builds use one project name).
    if (stack.tier === "directml") return false;
    if (have.family && stack.tier !== `cuda${have.family}`) return false;
    tier = stack.tier;
  } else if (have.tier === "directml" && typeof tables?.gpuStackFor === "function") {
    if (tables.gpuStackFor(nvidiaDriverVersion()).tier !== "directml") return false;
  }
  const newest = pinnedGpuOrtLines(pyTag, tier);
  if (!newest?.version || !have.version) return true;
  return tables.comparePep440(have.version, newest.version) >= 0;
}

/** The library bundle that sits next to a stack's ONNX Runtime ("cuda13-libs" or "cuda12-ort-libs"), or "" (DirectML). */
function ortLibraryBundle(stack) {
  return (
    (stack?.bundles || []).find((name) => name === "cuda13-libs" || name === "cuda12-ort-libs") ||
    ""
  );
}

/**
 * Is the ONNX Runtime library bundle of this driver's stack installed? `{ name, present }` from the distributions pip
 * installed (scripts/python-runtime.cjs bundleDistsPresent, one `pip list`), or `{ name: "" }` when the stack has none.
 */
function ortLibrariesNow(deps = {}) {
  const stackFor = deps.gpuStackFor !== undefined ? deps.gpuStackFor : gpuStackFor;
  const bundles = deps.PIP_BUNDLES || PIP_BUNDLES;
  if (typeof stackFor !== "function" || !bundles) return { name: "" };
  const name = ortLibraryBundle(stackFor((deps.driver || nvidiaDriverVersion)()));
  if (!name || !bundles[name]) return { name: "" };
  const installed = (deps.installedVersions || installedVersions)();
  const have = Object.fromEntries(
    Object.entries(installed).map(([dist, version]) => [runtime.pipName(dist), version]),
  );
  const versions = bundles[name].parts
    .map(
      (part) =>
        have[runtime.pipName(part.dist)] && `${part.dist}==${have[runtime.pipName(part.dist)]}`,
    )
    .filter(Boolean)
    .join(", ");
  return { name, present: runtime.bundleDistsPresent(bundles[name].parts, installed), versions };
}

/**
 * Where the install record of an ONNX Runtime library bundle points: the `.dist-info` folder of its first part (for
 * example nvidia_cuda_runtime-13.0.96.dist-info), a folder only that distribution owns. The shared nvidia/ folder, and
 * its subfolders (torch's CUDA dependencies install into the same nvidia/cu13 and nvidia/cufft), change whenever a sibling
 * is installed, and the inventory then read "changed". "" when it cannot be found: only the ledger item is recorded.
 */
function bundleRecordFolder(name, deps = {}) {
  try {
    const site = (deps.sitePackagesDir || sitePackagesDir)();
    const dist = (deps.PIP_BUNDLES || PIP_BUNDLES)?.[name]?.parts?.[0]?.dist;
    if (!site || !dist) return "";
    const want = runtime.pipName(dist);
    const names = (deps.readdirSync || fs.readdirSync)(site);
    return (
      names.find((entry) => {
        const m = /^(.+?)-([^-]+)\.dist-info$/i.exec(String(entry));
        return Boolean(m) && runtime.pipName(m[1]) === want;
      }) || ""
    );
  } catch {
    return "";
  }
}

/**
 * A GPU ONNX Runtime that is kept (current, so nothing is swapped) still needs the library bundle of its stack (CUDA 13
 * libraries from driver 580, the CUDA 12 extras from 576): the swap installs it first, a kept build never reached that.
 * Present: one ok line with its size on disk and a reuse record. Missing: installed (installTierLibraries, SHA-256 pinned)
 * when this PC's plan row for it says install or present; a row that defers or skips it is said in one line. A failed
 * install is a NOTE and a notice, never a stop. Returns `{ name, state: "present" | "installed" | "missing" | "none" }`.
 */
function ortLibrariesForKeptBuild(plan, { quiet = false } = {}, deps = {}) {
  const say = deps.log || log;
  const now = (deps.ortLibrariesNow || ortLibrariesNow)();
  if (!now.name) return { name: "", state: "none" };
  const bundles = deps.PIP_BUNDLES || PIP_BUNDLES;
  const label = bundles[now.name]?.id || now.name;
  const id = `package:${now.name}`;
  if (now.present) {
    if (!quiet) {
      const dists = (bundles[now.name]?.parts || []).map((part) => part.dist);
      say(
        `${label} ok (already installed, ${(deps.installedSizeMb || installedSizeMb)(dists)} MB on disk)`,
      );
    }
    (deps.noticeCleared || noticeCleared)(id);
    (deps.recordItem || recordItem)(
      id,
      { version: now.versions || "installed", newest: "", action: "reuse" },
      (deps.bundleRecordFolder || bundleRecordFolder)(now.name),
    );
    return { name: now.name, state: "present" };
  }
  const row = plan?.required?.find((item) => item.id === now.name);
  if (!row || !["install", "present"].includes(row.action)) {
    const why =
      row?.action === "defer"
        ? "they wait for a better moment (offline, metered line or battery); npm run doctor installs them later"
        : (plan?.skipped || []).find((item) => item.id === now.name)?.reason ||
          "this PC's plan does not install them";
    say(
      `NOTE ${label} are not installed: ${why}; the GPU build of ONNX Runtime may run on the CPU until they are`,
    );
    return { name: now.name, state: "missing" };
  }
  say(`${label} are missing next to the installed GPU build of ONNX Runtime; installing them`);
  const libs = (deps.installTierLibraries || installTierLibraries)({ bundles: [now.name] });
  if (libs.ok) {
    say(`${label} installed`);
    (deps.noticeCleared || noticeCleared)(id);
    (deps.recordItem || recordItem)(
      id,
      { version: "", newest: "", action: "install" },
      (deps.bundleRecordFolder || bundleRecordFolder)(now.name),
    );
    return { name: now.name, state: "installed" };
  }
  say(
    `NOTE ${label} did not install (${libs.reason}); the GPU build of ONNX Runtime may run on the CPU`,
  );
  (deps.notice || notice)({
    id,
    stage: 5,
    repair: "node scripts/setup-python.cjs --phase gpu-libs",
    kind: "package",
    label,
    reason: String(libs.reason || "they did not install").slice(0, 160),
    installManagerId: now.name,
  });
  return { name: now.name, state: "missing" };
}

function installGpuOnnxRuntime() {
  if (!win || process.arch !== "x64" || process.env.FRIDAY_GPU_ORT === "0") return;
  const plan = thisPcPlan();
  const row = plan?.required.find((item) => item.id === "onnxruntime");
  if (!row || row.variant !== "gpu") return;
  // The same check the plan makes (the distribution AND its provider), now also against the NEWEST wheel: a working build
  // that is older than the newest release is swapped for the newest one; one that is current is reused with no download.
  const have = installedOrtGpu();
  if (have.unreadable) {
    log("ONNX Runtime could not be read in time; the build that is installed stays as it is");
    return;
  }
  // A stage that already found it current in this run (the ledger) says nothing and asks nobody again; the library bundle
  // of its stack is still made sure of (quietly when it is there).
  if (have.usable && checkedAction("package:onnxruntime-gpu") === "reuse") {
    ortLibrariesForKeptBuild(plan, { quiet: true });
    return;
  }
  // A kept CUDA build whose GPU session failed on an earlier run too is installed again (the stack's libraries forced,
  // the same pinned wheel reinstalled from its verified download), so the notice's repair really repairs.
  let repairKept = false;
  const keptCurrent = have.usable && ortIsCurrent(have);
  if (keptCurrent) {
    // The build is kept, so the swap below (which installs the stack's libraries first) does not run: the CUDA 13 (or
    // CUDA 12) library bundle of the driver's stack is checked and, when the plan wants it, installed here.
    ortLibrariesForKeptBuild(plan);
    // A provider list names CUDA even when its DLLs are missing: a kept CUDA build is proven by a real session once.
    if (have.tier === "cuda" && typeof GPU_HEALTH_PROBE === "string" && GPU_HEALTH_PROBE) {
      const session = capture(python, ["-c", GPU_HEALTH_PROBE]);
      if (session.status !== 0) {
        const why =
          session.status === 3
            ? "a session on the GPU fell back to the CPU"
            : "a session on the GPU did not open";
        // Read before this run records its own notice: open already means an earlier run saw the same failure. A reinstall
        // that already failed on this driver is not tried again on every run (each would fetch the same libraries and wheel);
        // a new driver, or a forced run (--force, FRIDAY_FORCE=1), tries once more.
        const openBefore = ortGpuNoticeOpen();
        const driverNow = openBefore ? nvidiaDriverVersion() : "";
        const triedOnThisDriver =
          Boolean(openBefore) &&
          String(openBefore.reason || "").trim() === keptRepairFailedReason(driverNow) &&
          !process.argv.slice(2).includes("--force") &&
          String(process.env.FRIDAY_FORCE ?? "").trim() !== "1";
        log(
          `NOTE ONNX Runtime ${have.dist} ${have.version} is installed and the newest, but ${why}; speech and the other ONNX models run on the CPU until it passes (npm run doctor checks again)`,
        );
        if (triedOnThisDriver) {
          // The open notice already says the reinstall failed on this driver: it stays as it is (not overwritten, so the
          // next run does not read it as a first failure and reinstall again).
          log(
            `the GPU build of ONNX Runtime was already installed again on NVIDIA driver ${driverNow || "unknown"} and did not pass either; it is tried again after a driver update (or with --force)`,
          );
          return;
        }
        notice({
          id: "package:onnxruntime-gpu",
          stage: 5,
          repair: "node scripts/setup-python.cjs --phase gpu-libs",
          kind: "package",
          label: "ONNX Runtime GPU build",
          reason: `${why} (the health session did not pass)`,
          installManagerId: "onnxruntime",
        });
        if (!openBefore) return;
        log(
          "an earlier run saw the same failure: the GPU libraries and the GPU build of ONNX Runtime are installed again",
        );
        repairKept = true;
      }
    }
  }
  if (keptCurrent && !repairKept) {
    log(
      `ONNX Runtime ${have.dist} ${have.version} ok (already installed and the newest, ${installedSizeMb([have.dist])} MB on disk)`,
    );
    noticeCleared("package:onnxruntime-gpu");
    recordItem(
      "package:onnxruntime-gpu",
      { version: have.version, newest: have.version, action: "reuse" },
      "onnxruntime",
    );
    return;
  }
  // The swap brings the libraries of the stack with it (about 1.5 GB), so it waits when the plan lets one of them wait. A
  // build that works stays as it is, without a notice.
  const waits = (plan.required || []).some(
    (item) =>
      ["cuda-libs", "cuda12-ort-libs", "cuda13-libs"].includes(item.id) && item.action === "defer",
  );
  if (waits && have.usable) {
    log(
      `the new GPU build of ONNX Runtime waits for a better moment (offline, metered line or battery); the installed ${have.dist} ${have.version} stays; npm run doctor installs it later`,
    );
    return;
  }
  if (row.action === "defer") {
    log(
      "the GPU build of ONNX Runtime waits for a better moment (offline, metered line or battery); the CPU build stays; npm run doctor installs it later",
    );
    return;
  }
  const before = installedPlainOrtVersion();
  // `state` says what is installed now: the CPU build kept (or put back), no build at all because none was there
  // before, or none because the CPU build could not be put back.
  const fail = (reason, state = before ? "kept" : have.usable ? "previous" : "none") => {
    const now = {
      kept: "the CPU build stays in use",
      previous: `the installed ${have.dist} ${have.version} stays in use`,
      none: "no ONNX Runtime build is installed",
      lost: "the CPU build could not be put back either, so no ONNX Runtime is installed",
    }[state];
    log(`NOTE the GPU build of ONNX Runtime was not installed: ${reason}; ${now}`);
    notice({
      id: "package:onnxruntime-gpu",
      stage: 5,
      repair: "node scripts/setup-python.cjs --phase gpu-libs",
      kind: "package",
      label: "ONNX Runtime GPU build",
      reason: String(reason).slice(0, 160),
      installManagerId: "onnxruntime",
    });
    if (state === "lost")
      notice({
        id: "package:onnxruntime",
        kind: "package",
        label: "ONNX Runtime",
        stage: 5,
        repair: "node scripts/setup-python.cjs --phase gpu-libs",
        reason:
          "no ONNX Runtime is installed: the swap failed and the CPU build could not be restored",
        installManagerId: "onnxruntime",
      });
  };
  // The driver picks the stack: its libraries go in first, in order, because the GPU build needs them (without them it
  // loads and runs on the CPU anyway). A driver that cannot be read gets DirectML, which needs no CUDA libraries.
  if (typeof gpuStackFor !== "function") {
    fail("the GPU install tables could not be read");
    return;
  }
  const driver = nvidiaDriverVersion();
  const stack = gpuStackFor(driver);
  log(
    `NVIDIA driver ${driver || "unknown"}: ${stack.tier} stack (the CUDA 12 set needs driver ${CUDA12_DRIVER_FLOOR}+, DirectML below)`,
  );
  // A repair of a kept build installs the libraries again even where they read as present.
  const libs = repairKept
    ? installTierLibraries(stack, { force: true })
    : installTierLibraries(stack);
  if (!libs.ok) {
    fail(libs.reason);
    return;
  }
  if (stack.tier === "cuda12" && capture(python, CUDA_LIBS_PROBE).status !== 0) {
    fail("the CUDA 12 libraries are not in place");
    return;
  }
  const tag = capture(python, [
    "-c",
    "import sys; print(f'cp{sys.version_info[0]}{sys.version_info[1]}')",
  ]);
  const pinned = pinnedGpuOrtLines(String(tag.stdout || "").trim(), stack.tier);
  if (!pinned) {
    fail(
      typeof bundleWhy === "function"
        ? `the GPU build of ONNX Runtime cannot be installed: ${bundleWhy(stack.tier === "cuda12" ? "ort-gpu-cu12" : stack.tier === "directml" ? "ort-directml" : "ort-gpu")}`
        : "no pinned GPU wheel fits this Python",
    );
    return;
  }
  const ortDist = pinned.line.split("==")[0];
  const dir = path.join(root, "temporary", "downloads", "ort-gpu");
  const wheels = path.join(dir, "wheels");
  const previous = path.join(dir, "previous");
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(wheels, { recursive: true });
    fs.mkdirSync(previous, { recursive: true });
    fs.writeFileSync(path.join(dir, "requirements.txt"), `${pinned.line}\n`);
  } catch (error) {
    fail(`the download folder could not be prepared (${String(error?.message || error)})`);
    return;
  }
  log(
    `installing the GPU build of ONNX Runtime (${pinned.wheel.name}, about ${formatBytes(pinned.wheel.bytes)}, SHA-256 checked)`,
  );
  const pip = (...args) => run(python, ["-m", "pip", ...args, "--disable-pip-version-check"]);
  // 1. The new wheel is downloaded and verified while the CPU build is still in place; a hash that does not match stops here.
  // A wheel of the CUDA 12 feed is fetched from that feed's index only (PyPI holds another build under the same name).
  const downloadNew = (index) =>
    pip(
      "download",
      "--no-deps",
      "--require-hashes",
      ...(index ? ["--index-url", index] : []),
      "-r",
      path.join(dir, "requirements.txt"),
      "-d",
      wheels,
    ).status === 0;
  if (!(pinned.indexes?.length ? pinned.indexes : [null]).some(downloadNew)) {
    fail("the pinned wheel could not be downloaded or did not match its SHA-256");
    return;
  }
  // 2. A copy of the CPU wheel is kept so a failure can put it back.
  if (
    before &&
    pip("download", "--no-deps", `onnxruntime==${before}`, "-d", previous).status !== 0
  ) {
    fail("a copy of the CPU build could not be kept for a rollback");
    return;
  }
  // Puts the CPU build back and says whether one is installed afterwards (true when there was none to begin with).
  const restoreCpu = () => {
    run(python, ["-m", "pip", "uninstall", "--yes", "--disable-pip-version-check", ortDist]);
    // An older GPU build that worked before the swap is put back from the same source it came from.
    if (have.usable && have.version && have.dist === ortDist) {
      const back = `${ortDist}==${have.version}`;
      // PyPI's CUDA 13 build is not on the CUDA 12 feed: it goes back from PyPI.
      const from = pinned.indexes?.length && have.family !== 13 ? pinned.indexes : [null];
      const ok = from.some(
        (index) =>
          pip("install", "--no-deps", ...(index ? ["--index-url", index] : []), back).status === 0,
      );
      if (ok) return true;
    }
    if (!before) return !have.usable;
    return (
      pip("install", "--no-index", "--find-links", previous, "--no-deps", `onnxruntime==${before}`)
        .status === 0
    );
  };
  const giveUp = (reason) => fail(reason, restoreCpu() ? undefined : "lost");
  // 3. The CPU build goes (one module, two builds never together), then the GPU wheel comes from the verified folder.
  // A CPU wheel that would not go stops here: the GPU wheel is never installed beside it.
  if (
    before &&
    run(python, ["-m", "pip", "uninstall", "--yes", "--disable-pip-version-check", "onnxruntime"])
      .status !== 0
  ) {
    giveUp("the CPU build of ONNX Runtime could not be removed to make room for the GPU build");
    return;
  }
  // The same version that is installed is put in again on a repair (pip would otherwise call it satisfied).
  const put = pip(
    "install",
    "--no-index",
    "--find-links",
    wheels,
    "--no-deps",
    "--require-hashes",
    ...(repairKept ? ["--force-reinstall"] : []),
    "-r",
    path.join(dir, "requirements.txt"),
  );
  // 4. Health: a real session must run on the card (GPU_HEALTH_PROBE: CUDAExecutionProvider listed first; a provider
  // list alone names CUDA even when its DLLs are missing); DirectML only has to import. Otherwise the CPU build is restored.
  const healthy =
    put.status === 0 &&
    capture(python, ["-c", stack.tier === "directml" ? "import onnxruntime" : GPU_HEALTH_PROBE])
      .status === 0 &&
    // The module must also report CUDAExecutionProvider (the plan's "GPU build present" is this same check).
    (stack.tier === "directml" || typeof ortReportsCuda !== "function" || ortReportsCuda());
  if (!healthy) {
    giveUp(
      repairKept
        ? keptRepairFailedReason(driver)
        : stack.tier === "directml"
          ? "it did not pass its health check (import)"
          : "it did not pass its health check (a real session on the GPU)",
    );
    return;
  }
  log("ONNX Runtime GPU build installed and healthy");
  recordItem(
    "package:onnxruntime-gpu",
    {
      version: pinned.version || "",
      newest: pinned.version || "",
      action: have.usable ? "update" : "install",
    },
    "onnxruntime",
  );
  noticeCleared("package:onnxruntime-gpu");
  noticeCleared("package:onnxruntime-directml");
  noticeCleared("package:onnxruntime");
  if (stack.tier === "cuda12" && typeof dropOtherCudaSet === "function") dropOtherCudaSet();
}

/**
 * The CUDA 13 libraries an earlier setup put beside the CUDA 12 set (about 1 GB) have no reader once the CUDA 12 build of
 * ONNX Runtime is healthy: the ones no other installed package asks for are removed. Best effort, never a stop.
 */
function dropOtherCudaSet() {
  const names = (PIP_BUNDLES?.["cuda13-libs"]?.parts || []).map((part) => part.dist);
  const probe = [
    "import importlib.metadata as m, json, re, sys",
    "norm = lambda n: re.sub(r'[-_.]+', '-', n or '').lower()",
    "ask = {norm(n) for n in sys.argv[1:]}",
    "have, needed = set(), set()",
    "for d in m.distributions():",
    "    name = norm(d.metadata['Name'])",
    "    if name in ask:",
    "        have.add(name)",
    "        continue",
    "    for r in d.requires or []:",
    "        if 'extra ==' not in r:",
    "            needed.add(norm(re.match(r'[A-Za-z0-9._-]+', r).group(0)))",
    "print(json.dumps([] if needed & have else sorted(have)))",
  ].join("\n");
  try {
    const found = JSON.parse(String(capture(python, ["-c", probe, ...names]).stdout || "[]"));
    if (!names.length || !found.length) return;
    log(`removing the CUDA 13 libraries of an earlier setup (${found.length} packages, not used)`);
    run(python, [
      "-m",
      "pip",
      "uninstall",
      "--yes",
      "--disable-pip-version-check",
      // The CUDA 12 cuDNN shares its files with the CUDA 13 one: that wheel never goes this way (clearSharedCudaFiles).
      ...found.filter((name) => !/cudnn/.test(name)),
    ]);
  } catch {
    /* unused files are no fault */
  }
}

// Everything above is the runtimes phase. A clean finish is stamped (scripts/verified-stamp.cjs) with this PC, the
// requirement files, the Python and the GPU libraries it ran on, so the next run inside the window prints one line.
try {
  const done = requirementState();
  // The hashed installs count their own bytes; every other install shows in the growth of site-packages.
  installedBytes = Math.max(installedBytes, runtime.bytesGrown(siteBytesBefore, siteBytes()));
  verifiedStamp.tally(
    "runtimes",
    {
      installed: Math.max(0, done.satisfied - satisfiedBefore),
      kept: Math.min(satisfiedBefore, done.satisfied),
      // A package that is missing after the install is a failure, not a skip.
      failed: done.missing,
      bytes: installedBytes,
    },
    { root: noticeRoot() },
  );
} catch {
  /* the tally is a courtesy */
}
if (!blockers.length) {
  try {
    const state = requirementState();
    if (state.missing === 0 && state.satisfied > 0 && !packageNoticeOpen()) {
      verifiedStamp.record("runtimes", {
        root: noticeRoot(),
        by: "setup",
        fingerprint: runtimesFingerprintNow(state.pythonVersion),
        counts: {
          installed: Math.max(0, state.satisfied - satisfiedBefore),
          kept: Math.min(satisfiedBefore, state.satisfied),
        },
      });
    }
  } catch {
    /* the stamp is a courtesy: without it the next run installs in full */
  }
}
// The last barrier: whatever ran after pip's 30 minute stop, this phase never ends as a success.
exitIfPipStopped();
ranRuntimes = true;
finishRun();

/**
 * The ONNX Runtime build the venv really has, in words: " (GPU, CUDA provider)" or " (CPU build)". Same provider check the
 * plan uses (electron/engine-install.cjs onnxRuntimeBuild); "" when it cannot be read.
 */
function onnxBuildKind() {
  const build = engineTables()?.onnxRuntimeBuild?.(python);
  if (!build?.present) return "";
  return build.gpu ? " (GPU, CUDA provider)" : " (CPU build)";
}

/** Which of the voice runtime modules import in the venv: `{ module: true|false }` from ONE Python process. */
function importableVoiceRuntimes() {
  const modules = VOICE_RUNTIME_CHECKS.map((check) => check.module);
  const script = [
    "import importlib, json",
    "found = {}",
    `for name in ${JSON.stringify(modules)}:`,
    "    try:",
    "        importlib.import_module(name)",
    "        found[name] = True",
    "    except Exception:",
    "        found[name] = False",
    "print(json.dumps(found))",
  ].join("\n");
  const result = capture(python, ["-c", script], { timeout: 180000 });
  try {
    const line = String(result.stdout || "")
      .split(/\r?\n/)
      .filter((text) => text.trim().startsWith("{"))
      .pop();
    return line ? JSON.parse(line) : {};
  } catch {
    return {};
  }
}

/**
 * The voice runtimes check (the last rows of setup step 4, Python packages and runtimes; `--phase voice-runtimes` runs it
 * alone): the Python runners of listening and speaking are checked, a missing one that
 * the requirement files list is installed, and every runner gets one row. A required runner that stays missing is a
 * notice (the kernel boots without it and the Install Manager adds it); an optional one is a NOTE. The run tally and,
 * when every required runner imports, the verified stamp are written. Never a stop.
 */
function voiceRuntimesPhase() {
  if (!wantsPhase("runtimes") && !wantsPhase(VOICE_RUNTIMES)) return;
  log("voice runners and runtimes: checking what the kernel imports to listen and speak");
  const { applies: listed, notHere } = pinsForThisPc([
    req,
    path.join(kernelDir, "requirements-capabilities.txt"),
  ]);
  const notHereNames = new Set(notHere.map(({ pin }) => runtime.pipName(pin.name)));
  notHere.forEach(noteNotHere);
  let found = importableVoiceRuntimes();
  let installedNow = 0;
  let kept = 0;
  let skipped = 0;
  const siteBefore = siteBytes();
  const missingRequired = [];
  for (const check of VOICE_RUNTIME_CHECKS) {
    const before = Boolean(found[check.module]);
    const pin = listed.find((entry) => runtime.pipName(entry.name) === check.pip);
    let ok = before;
    if (!ok && pin) {
      log(`voice runtime ${check.id} is missing - installing ${pin.spec}`);
      // The full list of install methods, in the runtimes flow and in a run of this phase alone: the hashed road first, and
      // with a GPU build of ONNX Runtime in the venv the CPU wheel stays out of whatever pip resolves itself.
      installWithMethods([pin.spec], {
        preferBinaryFirst: true,
        noUpgrade: true,
        what: `voice runtime ${check.id}`,
      });
      notePlainOnnx(`the voice runtime ${check.id}`);
      found = importableVoiceRuntimes();
      ok = Boolean(found[check.module]);
    }
    const role = VOICE_RUNTIME_ROLES[check.id] ? `  (${VOICE_RUNTIME_ROLES[check.id]})` : "";
    if (ok) {
      if (before) kept += 1;
      else installedNow += 1;
      const state = before ? "present" : "installed";
      log(
        `ok       ${check.id}  ${state}${check.id === "onnxruntime" ? onnxBuildKind() : ""}${role}`,
      );
    } else if (check.required) {
      missingRequired.push(check.id);
      log(`NOTICE   ${check.id}  not importable${role}`);
    } else {
      skipped += 1;
      log(
        `NOTE     ${check.id}  not installed (${notHereNames.has(check.pip) ? "no build for this PC; FRIDAY uses its other echo canceller" : `not required${pin ? "" : "; not in this build's package list"}`})${role}`,
      );
    }
  }
  if (missingRequired.length) {
    incomplete.push(`voice runtimes are not importable: ${missingRequired.join(", ")}`);
    notice({
      id: "package:voice-runtime",
      stage: 4,
      kind: "voice",
      label: `voice runtimes (${missingRequired.join(", ")})`,
      reason: "they are not importable",
    });
  } else {
    noticeCleared("package:voice-runtime");
  }
  try {
    verifiedStamp.tally(
      VOICE_RUNTIMES,
      {
        installed: installedNow,
        kept,
        skipped,
        bytes: runtime.bytesGrown(siteBefore, siteBytes()),
      },
      { root: noticeRoot() },
    );
    if (!missingRequired.length) {
      verifiedStamp.record(VOICE_RUNTIMES, {
        root: noticeRoot(),
        by: "setup",
        counts: { installed: installedNow, kept },
      });
    } else verifiedStamp.clear(VOICE_RUNTIMES, { root: noticeRoot() });
  } catch {
    /* the tally and the stamp are a courtesy */
  }
}

/** The notice of the GPU build of ONNX Runtime (package:onnxruntime-gpu) while it is open as a real failure, else null. */
function ortGpuNoticeOpen() {
  try {
    return (
      setupNotices
        .readNotices(noticeRoot())
        .find(
          (entry) =>
            String(entry.id || "") === "package:onnxruntime-gpu" &&
            setupNotices.isRealFailure(entry),
        ) || null
    );
  } catch {
    return null;
  }
}

/** The notice reason of a kept GPU ONNX Runtime that was installed again and still failed its session on `driver`. */
function keptRepairFailedReason(driver) {
  return `the build installed again did not pass its GPU session on NVIDIA driver ${driver || "unknown"}`;
}

/** True while a notice of the GPU libraries is open (a stamp cannot stand beside it). */
function gpuNoticeOpen() {
  try {
    return setupNotices
      .readNotices(noticeRoot())
      .some(
        (entry) =>
          /^package:(cuda-libs|cuda13-libs|cuda12-ort-libs|onnxruntime-gpu|gpu-smoke)$/.test(
            String(entry.id || ""),
          ) && setupNotices.isRealFailure(entry),
      );
  } catch {
    return false;
  }
}

/**
 * The gpu-libs phase (setup step 5, GPU libraries): the CUDA 12 speech libraries, their extras and the GPU build
 * of ONNX Runtime this PC's driver can run, then the GPU smoke check. A PC with no NVIDIA card, or whose plan keeps
 * everything on the CPU, prints ONE line and does nothing. A clean finish is stamped (`gpu-libs`); inside the window the
 * next run prints one line. The GPU speech proof is not here: it needs the voice models and runs at the end of voice-models.
 */
function gpuLibsPhase() {
  if (!wantsPhase(GPU_LIBS)) return;
  if (!win || !nvidiaCard().present) {
    log("GPU libraries: not needed (no NVIDIA GPU on this PC)");
    return;
  }
  // The wheels this card's stack needs are read from PyPI before the plan is made (the plan states real sizes).
  resolveBundlesSync([
    "cuda-libs",
    ...(typeof gpuStackFor === "function" ? gpuStackFor(nvidiaDriverVersion()).bundles : []),
  ]);
  const plan = thisPcPlan();
  if (!plan) return planUnreadable("package:cuda-libs", "GPU libraries");
  const libs = plan?.required.find((row) => row.id === "cuda-libs");
  const ort = plan?.required.find((row) => row.id === "onnxruntime");
  if (plan && !["install", "defer", "present"].includes(libs?.action) && ort?.variant !== "gpu") {
    log("GPU libraries: not needed (this PC's plan keeps speech and ONNX Runtime on the CPU)");
    return;
  }
  // A notice an earlier setup left about the CUDA 13 set names libraries this PC no longer gets: no install would ever end it.
  if (!(plan.required || []).some((row) => row.id === "cuda13-libs"))
    noticeCleared("package:cuda13-libs");
  const hit = verifiedStamp.fresh(GPU_LIBS, verifiedStamp.verifiedMinutes(process.env), {
    root: noticeRoot(),
    fingerprint: gpuLibsFingerprintNow(),
  });
  const verdict = runtime.runtimesVerdict({
    hit,
    present: !gpuNoticeOpen(),
    argv: process.argv.slice(2),
    env: process.env,
  });
  if (verdict.reuse) {
    console.log(verifiedStamp.stageLine(GPU_LIBS, hit));
    tallyVerified(GPU_LIBS, hit);
    return;
  }
  verifiedStamp.clear(GPU_LIBS, { root: noticeRoot() });
  // The ONNX Runtime library bundle of the stack (CUDA 13 libraries, or the CUDA 12 extras) counts as its own item, so
  // the stage's counts match the plan's rows; DirectML has none.
  const libsBefore = ortLibrariesNow();
  const had = {
    cuda: capture(python, CUDA_LIBS_PROBE).status === 0,
    ort: installedOnnxRuntimes().gpu.length > 0,
    ...(libsBefore.name ? { libs: libsBefore.present === true } : {}),
  };
  const bytesBefore = installedBytes;
  installGpuSpeechLibraries();
  installGpuOnnxRuntime();
  exitIfPipStopped();
  try {
    const libsNow = libsBefore.name ? ortLibrariesNow() : { name: "" };
    const now = {
      cuda: capture(python, CUDA_LIBS_PROBE).status === 0,
      ort: installedOnnxRuntimes().gpu.length > 0,
      ...(libsBefore.name ? { libs: libsNow.present === true } : {}),
    };
    const counts = runtime.gpuLibsCounts(had, now);
    verifiedStamp.tally(
      GPU_LIBS,
      {
        installed: counts.installed,
        kept: counts.kept,
        skipped: counts.skipped,
        bytes: Math.max(0, installedBytes - bytesBefore),
      },
      { root: noticeRoot() },
    );
    // A plan that defers the libraries (the line was down, a metered line) verified nothing: the next run tries them.
    const extras = (plan.required || []).find((row) => /^cuda1[23]-(ort-)?libs$/.test(row.id));
    const waiting = [libs, ort, extras].some((row) => row?.action === "defer");
    if (!gpuNoticeOpen() && !blockers.length && !waiting) {
      verifiedStamp.record(GPU_LIBS, {
        root: noticeRoot(),
        by: "setup",
        fingerprint: gpuLibsFingerprintNow(),
        counts: { installed: counts.installed, kept: counts.kept },
      });
    }
  } catch {
    /* the tally and the stamp are a courtesy */
  }
}

/* ------------------------------------------------------------------------------------------ pip check */

/** `pip check` of the venv: `{ status, issues }`, the issues parsed (scripts/doctor-probes.cjs parsePipCheck). */
function pipCheckNow() {
  const out = capture(python, ["-m", "pip", "check"], { timeout: 180000 });
  // "requires onnxruntime, which is not installed" is expected only while a GPU or DirectML build provides the module: the
  // venv's pip list decides (a list pip did not answer keeps the old reading, the line is skipped).
  const installed = installedVersions();
  const issues = require("./doctor-probes.cjs").parsePipCheck(
    `${out.stdout || ""}\n${out.stderr || ""}`,
    Object.keys(installed).length ? installed : undefined,
  );
  const said = String(out.stdout || "").trim().length > 0;
  return { status: out.status, issues, said };
}

/** Removes the half-removed `~name` folders pip left in a site-packages folder (an interrupted uninstall); returns how many. */
function removeHalfRemoved(issues) {
  let removed = 0;
  for (const issue of issues.filter((i) => i.kind === "invalid" && i.dir)) {
    if (path.basename(issue.dir).toLowerCase() !== "site-packages" || !issue.folder.startsWith("~"))
      continue;
    try {
      for (const entry of fs.readdirSync(issue.dir)) {
        if (!entry.startsWith("~")) continue;
        fs.rmSync(path.join(issue.dir, entry), { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      /* a folder that cannot be removed stays an issue the check reports again */
    }
  }
  return removed;
}

/** The names of the declared sets that own a package: the Install Manager bundles (by their parts), else the kernel requirements. */
function owningSets(names) {
  const keys = new Set(names.map((n) => runtime.pipName(n)));
  const bundles = [];
  try {
    const { PIP_BUNDLES } = engineTables();
    for (const [id, bundle] of Object.entries(PIP_BUNDLES))
      if (bundle.parts.some((part) => keys.has(runtime.pipName(part.dist)))) bundles.push(id);
  } catch {
    /* no engine tables: only the kernel requirements can own it */
  }
  let kernel = false;
  for (const file of [req, path.join(kernelDir, "requirements-capabilities.txt")]) {
    try {
      const listed = fs
        .readFileSync(file, "utf8")
        .split(/\r?\n/)
        .map((line) => /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line)?.[1])
        .filter(Boolean)
        .map((n) => runtime.pipName(n));
      if (listed.some((n) => keys.has(n))) kernel = true;
    } catch {
      /* the file is not in this layout */
    }
  }
  return { bundles, kernel };
}

/**
 * Settles what `pip check` reported. Method "index": exactly the missing or too-old requirements are resolved against the
 * official index (newest final wheel that meets the specifier, closed under its own dependencies, the SHA-256 from PyPI) and
 * installed with --require-hashes --no-deps. Method "declared": the declared set that owns the package is installed again
 * (the Install Manager bundle, else kernel/requirements*.txt). Returns `{ done, cannot, reason }`: `cannot` is true when this
 * method has nothing it can install for what was reported (so the next way is not tried either).
 */
function repairPipIssues(issues, method) {
  const wanted = issues.filter((i) => i.kind === "missing" || i.kind === "conflict");
  if (removeHalfRemoved(issues) && !wanted.length) return { done: true };
  if (!wanted.length)
    return {
      cannot: true,
      reason: `pip check says something no install can settle: ${(issues[0]?.line || issues[0]?.folder || "see pip check").slice(0, 160)}`,
    };
  if (method === "declared") {
    const owner = owningSets([...wanted.map((i) => i.name), ...wanted.map((i) => i.package)]);
    if (owner.bundles.length) {
      resolveBundlesSync(owner.bundles);
      const stack = { bundles: owner.bundles };
      const result = installTierLibraries(stack, { force: true });
      return result.ok
        ? { done: true }
        : { done: false, reason: result.reason || "the declared set did not install" };
    }
    if (owner.kernel) {
      const ok = installWithMethods(["-r", req], { what: "kernel requirements", noUpgrade: true });
      return ok
        ? { done: true }
        : { done: false, reason: "the kernel requirements did not install" };
    }
    return {
      cannot: true,
      reason: `no engine step and no requirements file declares ${[...new Set(wanted.map((i) => i.name))].join(", ")}`,
    };
  }
  const requirements = [...new Set(wanted.map((i) => i.requirement))];
  if (win && process.arch === "x64") {
    const have = Object.fromEntries(
      Object.entries(installedVersions()).map(([name, version]) => [
        runtime.pipName(name),
        version,
      ]),
    );
    const tag = venvPyTag();
    const read = runResolver(
      "reading the missing requirements from PyPI",
      `requirementWheels(${JSON.stringify(requirements)},{python:${JSON.stringify(tag)},installed:${JSON.stringify(have)}})`,
      resolverChildTimeoutMs(),
    );
    const answer = read.answer;
    if (!answer || !answer.ok) {
      const reason = (answer?.problems || [read.why || "PyPI could not be read"])
        .join("; ")
        .slice(0, 400);
      return answer?.unsatisfiable ? { cannot: true, reason } : { done: false, reason };
    }
    const file = path.join(root, "temporary", "downloads", "pip-check-pinned.txt");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${answer.lines.join("\n")}\n`);
    log(
      `installing what pip check named (${answer.wheels.map((w) => `${w.dist} ${w.version}`).join(", ")}) with SHA-256 checks`,
    );
    const ok = installWithMethods(["--require-hashes", "--no-deps", "-r", file], {
      preferBinaryFirst: true,
      noUpgrade: true,
    });
    return ok ? { done: true } : { done: false, reason: "pip could not install them" };
  }
  log(
    "NOTE this PC has no hashed wheel plan for the requirements; they are installed from PyPI without a hash check",
  );
  const ok = installWithMethods(requirements, {
    preferBinaryFirst: true,
    noUpgrade: true,
    unhashed: true,
  });
  return ok ? { done: true } : { done: false, reason: "pip could not install them" };
}

/**
 * The closing consistency check of the Python environment: `pip check`, one repair of what it names, `pip check` again, and the
 * honest result. A set that is still inconsistent is a notice: a conflict that touches a package the kernel needs is
 * `package:pip-check` (a required item of step 4, the build waits for it), a conflict among the optional engine packages only
 * is `package:pip-check-optional` (FRIDAY installs those later). Returns `{ state: "consistent" | "repaired" | "broken" |
 * "cannot", issues, reason }`.
 */
function pipConsistencyStep({ method = "index", repair = true } = {}) {
  if (!python || !fs.existsSync(python)) return { state: "consistent", issues: [] };
  const probes = require("./doctor-probes.cjs");
  const before = pipCheckNow();
  if (!before.issues.length) {
    log("Python packages consistent (pip check: no broken requirements)");
    noticeCleared("package:pip-check");
    noticeCleared("package:pip-check-optional");
    return { state: "consistent", issues: [] };
  }
  const shown = (issue) =>
    issue.kind === "missing"
      ? `${issue.package} ${issue.version} requires ${issue.requirement}, which is not installed`
      : issue.kind === "conflict"
        ? `${issue.package} ${issue.version} has requirement ${issue.requirement}, but ${issue.name} ${issue.have} is installed`
        : issue.kind === "invalid"
          ? `a half-removed package folder (${issue.folder})`
          : issue.line;
  log(
    `pip check found ${before.issues.length} problem${before.issues.length === 1 ? "" : "s"}: ${before.issues.map(shown).join("; ").slice(0, 300)}`,
  );
  let outcome = { done: false, reason: "" };
  if (repair) {
    outcome = repairPipIssues(before.issues, method);
    notePlainOnnx("the pip check repair");
  }
  const after = outcome.done ? pipCheckNow() : before;
  if (!after.issues.length) {
    log("pip check passes now: the packages are consistent");
    noticeCleared("package:pip-check");
    noticeCleared("package:pip-check-optional");
    return { state: "repaired", issues: [] };
  }
  const scope = probes.pipIssueScope(after.issues);
  const reason = `${after.issues.map(shown).join("; ").slice(0, 300)}${outcome.reason ? ` (${outcome.reason.slice(0, 200)})` : ""}`;
  noticeCleared(scope === "optional" ? "package:pip-check" : "package:pip-check-optional");
  notice({
    id: scope === "optional" ? "package:pip-check-optional" : "package:pip-check",
    stage: 4,
    kind: "package",
    label: "Python packages consistent (pip check)",
    reason,
    repair: probes.pipFixCommand(after.issues, python, { why: false }),
  });
  return {
    state: outcome.cannot ? "cannot" : "broken",
    issues: after.issues,
    reason: outcome.reason || reason,
  };
}

/**
 * The model phases of this run (every weight download runs on Windows whether or not the voice packages import; the venv
 * exists here, a missing one is a blocker above; only the load probe and the voice smoke test wait for voiceImportable()),
 * then the verdict. A run that is not the runtimes phase, or a runtimes phase that is still verified, comes here directly.
 */
function finishRun() {
  voiceRuntimesPhase();
  gpuLibsPhase();
  // The closing consistency check of the Python environment (what the GPU libraries and the kernel packages left behind).
  if (wantsPhase("runtimes") || wantsPhase(GPU_LIBS)) pipConsistencyStep();
  // Every road ends here: a CPU onnxruntime wheel a repair put beside a GPU build is replaced by the GPU build again.
  restoreGpuOnnxRuntime();
  if (win) {
    fetchModelsAndProbe();
  } else if (phaseArgs.phases.some((name) => name !== GPU_LIBS)) {
    fetchMemoryModel();
  }
  if (blockers.length) {
    console.error("[FRIDAY] ACTION REQUIRED  the Python setup cannot continue:");
    for (const line of blockers) console.error(`[FRIDAY]   - ${line}`);
    console.error("[FRIDAY] Fix the package named above, then run: npm run doctor");
    leave(1);
  } else if (incomplete.length && mustComplete) {
    console.error("[FRIDAY] ACTION REQUIRED  the Python setup is not complete (strict mode):");
    for (const line of incomplete) console.error(`[FRIDAY]   - ${line}`);
    console.error("[FRIDAY] Fix the network or the package named above, then run: npm run doctor");
    leave(1);
  } else {
    if (upgradeTried) updatePolicy.markChecked("python-packages");
    reportNewestSeen();
    if (ranRuntimes) {
      log("Python kernel dependencies installed.");
      log(`FRIDAY will use: ${python}`);
    }
    // Every Python FRIDAY uses (kernel venv, training environments, the ones it installed itself) is written once into the
    // setup ledger (`python:<series>`): the closing table, Doctor and the app read the same interpreter.
    if (noticeRoot()) runtime.recordPythonInventory({ base: noticeRoot() });
    // Every item that could not be finished is named once more, as a notice that does not stop the build. The command
    // that owns the list (setup, doctor, the build) prints it itself; its step prints one count line.
    const open = setupNotices.readNotices(noticeRoot());
    const lines = String(process.env.FRIDAY_SUMMARY_OWNER || "").trim()
      ? runtime.openItemsLines(open)
      : setupNotices.summaryLinesOnce(open);
    for (const line of lines) console.log(line);
  }
}
