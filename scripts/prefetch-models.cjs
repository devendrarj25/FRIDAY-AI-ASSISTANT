#!/usr/bin/env node
/**
 * Build-time model prefetch: the weights FRIDAY needs to hear, turn-take and
 * chat land in the selected FRIDAY folder during setup, so a fresh install
 * listens and answers offline on first boot instead of downloading on first
 * use.
 *
 * Everything goes through the app's own downloader (electron/model-download.cjs):
 * official sources first, the same allowlist, resumable parts, and a SHA-256
 * check against the publisher's digest (pinned here, or read from the Hugging
 * Face listing). The running app later reuses, repairs and updates the same
 * folders from Models and Install Manager. A download that does not finish is a
 * NOTICE, never a stop: the step names each model, records it in
 * <root>/runtime/setup-notices.json (scripts/setup-notices.cjs, listed later in
 * Install Manager / Models and Doctor) and exits 0, so setup and the build go on.
 * A step that does not run (hosted CI, offline, FRIDAY_PREFETCH=0) is skipped, not
 * failed. FRIDAY_SETUP_STRICT=1 (or FRIDAY_PREFETCH_STRICT=1) restores exit 1 for a
 * machine that must be complete. When a pinned file cannot be reached on its host,
 * it is tried once through the opt-in mirror (same SHA-256 and size, else refused).
 *
 * The offline neural voice (Supertonic 3, from its publisher's Hugging Face repo,
 * every file checked against the publisher's own digest) is fetched the same
 * way, so spoken answers work offline on the first launch.
 *
 * Running it again is cheap and quiet: every piece that is already on disk (and
 * matches its pinned digest where one exists) is only verified and the next one
 * is taken. `npm run setup` and `build:win` both run it, so nothing downloads twice.
 *
 * llama.cpp is the MAIN runner. Setup installs its newest official release first and then fetches the chat models of
 * this PC's plan as files (`ensureChatFile`): the official GGUF and its vision part into <root>/models/chat/<tag>,
 * resumable and held to the publisher's SHA-256. A model that is already here, also inside Ollama's own store, is used in
 * place and never fetched twice (electron/chat-files.cjs says where a tag's file lies). Each one is proved by one short
 * answer of llama.cpp (scripts/llama-proof.cjs). Ollama's registry is the second road.
 *
 * On Windows the same step also sets up Ollama, the second runner. An Ollama that is already on
 * this PC (running, on PATH, or in its standard folders) is reused as it is:
 * no installer is downloaded and nothing is reinstalled. Only a missing Ollama
 * is installed per user (the newest official release, SHA-256 and Authenticode
 * checked, no administrator). It is then started, and a file of models/chat joins its store as a hard link on the same
 * drive, so both runners serve the same bytes. Without a llama.cpp the models are pulled through Ollama as before; a model
 * Ollama already holds is not pulled again, and the Qwen GGUF below is fetched
 * only when Ollama could not provide the same small model.
 *
 * Opt out: FRIDAY_PREFETCH=0 skips all of it, FRIDAY_PREFETCH_CHAT=0 skips the
 * local chat model only, FRIDAY_PREFETCH_TTS=0 the offline voice, FRIDAY_PREFETCH_ESPEAK=0 the phonemiser
 * data of the Kokoro voice (GPL data, optional),
 * FRIDAY_PREFETCH_STT_FALLBACKS=1 also fetches the plan's spare speech sizes (tiny, small beside a GPU-sized ear); by default setup
 * fetches only the size Auto picks on this PC (`autoSttSize`, the voice plan's budget, the one the app resolves),
 * FRIDAY_PREFETCH_STT_LITE=0 the tiny size, FRIDAY_PREFETCH_STT_LARGE=0 the medium and large-v3 sizes,
 * FRIDAY_PREFETCH_STT_MAX=0 only large-v3, FRIDAY_PREFETCH_MOONSHINE=0 the English streaming speech,
 * FRIDAY_PREFETCH_OLLAMA=0 the Ollama install and the chat pulls. The large-v3-turbo speech size is not part of
 * setup (FRIDAY fetches it from inside the app when it is chosen); FRIDAY_PREFETCH_STT_BIG=1 adds it. The Kokoro voice
 * and its phonemiser data are on demand (voice-pins.cjs `onDemand`): FRIDAY_PREFETCH_KOKORO=1 fetches them in setup.
 * FRIDAY_PREFETCH_CORE=0 leaves the app-only FRIDAY Core job (`prefetchCore`, `--core`) out, FRIDAY_SETUP_OPTIONAL_LLAMA=1 the optional llama.cpp builds,
 * FRIDAY_MODEL_FRESHNESS=0 skips the "newer upstream" check and FRIDAY_OLLAMA_FREE_GB overrides the free space of the
 * drive Ollama writes to. Hosted CI skips the whole step unless FRIDAY_PREFETCH=1, so a workflow run does not pull
 * gigabytes on every build.
 *
 * The voice follows this PC: the hardware probe (memory, free memory, GPU) picks the profile in electron/voice-weights.cjs
 * (budgetFor), and setup fetches only the pinned voice models that profile can carry, plus the Hindi ear and its punctuation
 * model; a speech size the PC does not load on its own (medium, large-v3-turbo, large-v3 without a verified GPU) and a model
 * that does not fit the RAM or the disk is skipped with its reason, and stays an install from the Models page.
 * FRIDAY_PREFETCH_VOICE_BUDGET=0 returns to the plain list. `node scripts/prefetch-models.cjs --voice` fetches the voice
 * alone, and `--voice --dry-run` prints the plan and downloads nothing.
 *
 * Setup is hardware-first: before any download the measured facts of this PC (electron/hardware.cjs) become ONE plan
 * (electron/setup-plan.cjs) and its "this PC" block is printed. The chat model is the plan's tier for this PC's memory
 * (an installed model that is at least as good is kept, never deleted or pulled again; a better one is only offered; a
 * metered line, battery or no network defers the pull with a note), the speech sizes come from the same voice plan the
 * Doctor reads, and llama.cpp, the CUDA libraries and ONNX Runtime follow the plan: no graphics card means no GPU
 * download. `--plan` prints the block (one aligned table: the header line of this PC, then ITEM, CHOICE, WHY; the long
 * INFO list only under FRIDAY_VERBOSE=1) and `--plan --json` the required set, and downloads nothing; `--plan --delta`
 * prints only the rows that changed since the plan the last run recorded.
 *
 * The work runs in phases, one after another, in the owner's order: engines (llama.cpp, Ollama, the Ollama update),
 * ollama-models (the fast model, then the best one this PC carries), local-models (the chat GGUF copy
 * and the semantic-memory model), voice-packs (the small helper models), voice-models (the ears, Moonshine, the voice).
 * Setup, Doctor and the build never assemble or check FRIDAY weight packs. `--phase a,b` runs only those (`runtimes` is scripts/setup-python.cjs's), `--voice` is
 * voice-packs and voice-models, `--force` or FRIDAY_FORCE=1 ignores the stamps.
 * A phase that was verified a short while ago (scripts/verified-stamp.cjs, FRIDAY_VERIFIED_MINUTES, default 360) and whose
 * files are all in place prints one line instead of its work. `--quiet-plan` leaves the plan table out.
 *
 * The optional job that fetches the local brain FRIDAY Core (the variant `pickVariant` of electron/friday-core.cjs picks for
 * this PC's memory), the recall embedder, and pulls bge-m3 through Ollama (`coreJobs`, `runCoreJobs`) is not part of
 * `npm run setup`: the Models page and the Install Manager fetch it on demand (`prefetchCore`, `--core`). It runs only when the
 * disk keeps 1.3 times its files plus 10 GB free after the required items, checks every file on disk against its pinned size
 * (a fetched file against its size and SHA-256; the hash of a file already there is the Doctor's Verify mode), tries the upstream pin and ModelScope in the manifest's order, and never fetches what is
 * already there. A failure is a notice. It only places the weights: `brainCoreEnabled` stays off until the A/B gate says
 * otherwise. `node scripts/prefetch-models.cjs --core [--dry-run]` runs this job alone (the repair of the Doctor rows).
 */
const fs = require("node:fs");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
// A direct run has none of what setup-windows.ps1 exports: the Windows store's roots and proxy.
if (require.main === module) {
  require("./net-env.cjs").useSystemCa();
  require("./net-env.cjs").exportSystemProxySync();
}
// A tool an earlier step installed is on the registry PATH, not on the PATH this console started with.
if (require.main === module) require("./win-path.cjs").refreshWindowsPath();
const path = require("node:path");
const os = require("node:os");

const electronModule = require("./electron-module.cjs");
const voiceWeights = electronModule.load("voice-weights.cjs");
const voicePins = electronModule.load("voice-pins.cjs");
const stageToolchain = require("./stage-toolchain.cjs");
const downloadHosts = require("../config/download-hosts.json");
const downloadBoard = require("./download-board.cjs");
const { DownloadBoard } = downloadBoard;
const localLibrary = electronModule.load("local-library.cjs");
const updatePolicy = require("./update-policy.cjs");
const llamaRuntime = electronModule.load("llama-runtime.cjs");
const engineInstall = electronModule.load("engine-install.cjs");
const setupPlan = electronModule.load("setup-plan.cjs");
const setupNotices = require("./setup-notices.cjs");
const consoleTable = require("./console-table.cjs");
const netProbe = electronModule.load("net-probe.cjs");

/** About how large each piece is, for the plan and the overall bar before the real sizes are known. */
const APPROX_BYTES = {
  "silero-vad": 2.3 * 1024 ** 2,
  "smart-turn": 8.7 * 1024 ** 2,
  "llamacpp-runtime": 25_027_471,
  "moonshine-en": 78_075_147,
  "stt-tiny": 75 * 1024 ** 2,
  "stt-base": 141 * 1024 ** 2,
  "stt-small": 464 * 1024 ** 2,
  "stt-medium": 1457 * 1024 ** 2,
  "stt-large-v3-turbo": 1620 * 1024 ** 2,
  "stt-large-v3": 3100 * 1024 ** 2,
  "supertonic-3": 383 * 1024 ** 2,
  "hindi-ear": 131 * 1024 ** 2,
  "hindi-punct": 223 * 1024 ** 2,
  "qwen3-4b": 2500 * 1024 ** 2,
  "ollama-setup": 1.6 * 1024 ** 3,
  "bge-m3": 1.2 * 1024 ** 3,
};
// The sizes the voice manifest knows are exact and decimal (the board's unit): they replace the rounded estimates above,
// so the plan line and the board row of one file name the same MB.
for (const id of Object.keys(APPROX_BYTES)) {
  try {
    const exact = Number(voiceWeights.manifestOf(id)?.diskBytes);
    if (exact > 0) APPROX_BYTES[id] = exact;
  } catch {
    /* no manifest row: the estimate stays */
  }
}

/**
 * The board of one phase. Under the live host (scripts/live-console.cjs, which owns the console and gives this process a
 * pipe) a child draws no cursor frames: this one writes FRIDAYPROG / FRIDAYDONE records, one at most a second for each row
 * (scripts/download-board.cjs `createProgressEmitter`), and the host draws the row or the board. On a console of its own it is
 * the DownloadBoard (redrawn in place), and in a log file or CI the same board in its line mode. `options.protocol` and
 * `options.stream` are injectable for a test. Same calls either way: start, update, finish, say, stop, ensure and `rows`.
 */
function openProgressBoard(options = {}) {
  const env = options.env || process.env;
  const stream = options.stream || process.stdout;
  const mode =
    options.protocol === true
      ? "protocol"
      : options.protocol === false
        ? "tty"
        : downloadBoard.progressMode({ stream, env });
  const log = options.log;
  if (mode !== "protocol") return new DownloadBoard({ ...(log ? { log } : {}) });
  const emitter = downloadBoard.createProgressEmitter({
    stream,
    ...(options.now ? { now: options.now } : {}),
  });
  const say = log || ((line) => stream.write(`${line}\n`));
  const rows = new Map();
  let planned = false;
  const open = (id, approxBytes = 0) => {
    if (!rows.has(id)) rows.set(id, { id, approxBytes, finished: false });
    return rows.get(id);
  };
  return {
    protocol: true,
    rows,
    // The plan goes to the host too (a FRIDAYPLAN record): the host's board of this phase then holds every row, the way the
    // board of a console of its own does, so a row that is KEPT at once never draws as a board of its own.
    start(list = []) {
      for (const item of list) open(item.id, item.approxBytes || 0);
      planned = true;
      emitter.plan(list);
    },
    ensure(id, approxBytes = 0) {
      open(id, approxBytes);
    },
    update(id, event = {}) {
      const row = open(id);
      if (row.finished) return;
      emitter.progress(id, {
        ...event,
        bytesTotal:
          Number(event.bytesTotal ?? event.total) > 0
            ? Number(event.bytesTotal ?? event.total)
            : row.approxBytes,
      });
    },
    finish(id, fields = {}) {
      const row = open(id);
      row.finished = true;
      emitter.done(id, { ...fields, ok: fields.ok !== false });
    },
    say(line) {
      say(line);
    },
    allSettled: () => [...rows.values()].every((row) => row.finished),
    // The end of the phase goes to the host as an empty plan: its board closes there, so a planned row that never got a
    // record cannot hold the board (and its `waiting` row) open over what the child prints next.
    stop() {
      if (!planned) return;
      planned = false;
      emitter.plan([]);
    },
  };
}

/** The marker line `--plan --json` prints, so a console banner or a warning above it cannot be mistaken for the data. */
const PLAN_JSON = "FRIDAY_SETUP_PLAN_JSON ";

/** Ollama is the local engine FRIDAY starts and stops; the light chat model is pulled through it. */
const OLLAMA_API = "http://127.0.0.1:11434";
const OLLAMA_MODELS = localLibrary.ollamaModels();
/** The stores of Ollama and Hugging Face for this run and everything it starts (electron/tool-places.cjs). */
const applyToolPlaces = () =>
  electronModule.load("tool-places.cjs").applyToolPlaces({ root: process.env.FRIDAY_ROOT });

/** Speech sizes: base starts listening fast, small is the Hindi/Hinglish default. */
const STT_SIZES = ["base", "small"];

/**
 * A larger, more accurate size kept on disk for long or hard speech (pick it in Settings, Voice, Speech size). Whether
 * this PC may carry it is the voice plan's word (electron/voice-weights.cjs budgetFor: a verified GPU and the memory),
 * the same one the Doctor reads, so no memory threshold lives here.
 */
const STT_LARGE = { size: "medium" };
/** The big speech size for a strong PC: near large-v3, far less decoding work. About 1.6 GB. Only FRIDAY_PREFETCH_STT_BIG=1 fetches it. */
const STT_BIG = { size: "large-v3-turbo" };

/** The lite fallback: the smallest size, so a weak or busy PC can still hear. About 75 MB, every PC. */
const STT_LITE = { size: "tiny" };
/** The most accurate size. About 3 GB; optional, so a failed download never fails setup, and the voice plan decides whether this PC takes it. */
const STT_MAX = { size: "large-v3" };

/** The offline neural voice the kernel opens from `<root>/models/supertonic-3` (voice F2). */
const TTS_MODEL = {
  id: "supertonic-3",
  sources: [
    { kind: "hf-repo", repo: voiceWeights.TTS_REPO, label: "Hugging Face (Supertone)" },
    // The publisher's own archive of the same model: the same files at its own pinned revision (voice-pins.cjs MIRROR_REPOS).
    {
      kind: "hf-repo",
      repo: voiceWeights.TTS_ARCHIVE_REPO,
      label: "Hugging Face (Supertone archive, same files)",
    },
  ],
};

/** The same Qwen3 4B as the one Ollama pulls, from the publisher's own GGUF repo (Apache-2.0): the file copy used when Ollama's registry cannot be reached. */
const CHAT_MODEL = {
  id: "qwen3-4b",
  sources: [
    {
      kind: "hf-gguf",
      repo: "Qwen/Qwen3-4B-GGUF",
      match: ["q4_k_m", "q5_k_m", "q8_0"],
      label: "Hugging Face (Qwen official)",
    },
  ],
};

/**
 * The phases of the model step, in the order the owner wants things on this PC: the engines (llama.cpp, Ollama and its
 * update) first, so every pull uses the new Ollama; then the two Ollama chat models; then the other local models; then
 * the voice runtimes (the files the voice runners open; the pip wheels of the runners are scripts/setup-python.cjs's);
 * the voice packs (the small helper models and language packs); then the voice models (the ears and the voice). The
 * Setup's `runtimes` and `gpu-libs` phases (the Python side and the GPU libraries) belong to
 * scripts/setup-python.cjs, not to this list. Every job of `prefetchPlan` names its own phase, none is defaulted.
 */
const PHASES = [
  "engines",
  "ollama-models",
  "local-models",
  "voice-runtimes",
  "voice-packs",
  "voice-models",
];
const VOICE_PHASES = ["voice-packs", "voice-models"];
/** The phases a run without `--phase` does (what `npm run setup` asks for): every canonical phase. */
const DEFAULT_PHASES = [...PHASES];
/**
 * A phase that is not part of the canonical list above (that list is shared with scripts/setup-python.cjs and its stamps):
 * `candidates` fetches the evaluation weights only for the owner's override (FRIDAY_SETUP_CANDIDATES=1), after the voice models. A full run
 * from the CLI includes it; `--phase candidates` names it.
 */
const OPTIONAL_PHASES = ["candidates", "deferred-pulls"];

/**
 * The chat models that waited for the end of the run (a slow line, a second, larger model). Setup runs the model steps as
 * separate processes, with the voice and the other downloads after them, so the tags are handed over in a file keyed by the
 * run id (`runtime/deferred-pulls.json`), and the last model step of setup (`--phase deferred-pulls`) pulls them.
 */
function deferredPullsFile(root) {
  return path.join(root, "runtime", "deferred-pulls.json");
}
function writeDeferredPulls(root, runId, tags) {
  try {
    const file = deferredPullsFile(root);
    if (!tags.length) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ runId, at: new Date().toISOString(), tags }, null, 2) + "\n",
    );
  } catch {
    /* the model is then pulled later from Models, or by the Doctor */
  }
}
function readDeferredPulls(root, runId) {
  try {
    const record = JSON.parse(fs.readFileSync(deferredPullsFile(root), "utf8"));
    // A record of another run is not this run's promise (an empty run id is the owner calling the step by hand).
    if (runId && String(record.runId || "") !== runId) return [];
    return (Array.isArray(record.tags) ? record.tags : []).filter(
      (one) => one && typeof one.tag === "string" && one.tag,
    );
  } catch {
    return [];
  }
}

/**
 * `--phase a,b` (or the voice shortcut `--voice`) as a Set, in no particular order; `null` means every phase. An unknown
 * name is reported in `unknown` so the caller can refuse it (exit code 2) instead of silently doing nothing.
 */
function parsePhases(argv = process.argv.slice(2)) {
  const list = [];
  let named = false;
  let empty = false;
  for (let at = 0; at < argv.length; at += 1) {
    const arg = String(argv[at]);
    const inline = arg.startsWith("--phase=") ? arg.slice("--phase=".length) : null;
    if (arg === "--phase" || inline !== null) {
      named = true;
      // A flag after `--phase` is a flag, never a phase name (the same reading as scripts/python-runtime.cjs).
      const next = argv[at + 1] === undefined ? "" : String(argv[at + 1]);
      const value = inline !== null ? inline : next.startsWith("--") ? "" : ((at += 1), next);
      const names = value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      if (!names.length) empty = true;
      list.push(...names);
    } else if (arg === "--voice") {
      named = true;
      list.push(...VOICE_PHASES);
    }
  }
  if (!named) return { phases: null, unknown: [] };
  const names = list.filter(Boolean);
  return {
    phases: new Set(
      names.filter((name) => PHASES.includes(name) || OPTIONAL_PHASES.includes(name)),
    ),
    // An empty `--phase` is refused like scripts/setup-python.cjs does, not read as "nothing to do".
    unknown: [
      ...(empty ? ["(empty)"] : []),
      ...names.filter(
        (name) =>
          !PHASES.includes(name) &&
          !OPTIONAL_PHASES.includes(name) &&
          name !== "runtimes" &&
          name !== "gpu-libs",
      ),
    ],
    runtimes: names.includes("runtimes") || names.includes("gpu-libs"),
  };
}

/** A voice row that is a small helper or language pack (denoise, speaker, the Hindi punctuation model), not an ear or a voice:
 * the one rule of electron/setup-plan.cjs, so the plan's per-step voice bytes and the jobs of each step agree. */
const packRow = (row) => setupPlan.isVoicePack(row);

function enabled(env, key) {
  return String(env[key] ?? "1").trim() !== "0";
}

/**
 * The offline switch is on: the value is `1` after the whitespace is cut (CMD's `set FRIDAY_OFFLINE=1 && ...` stores "1 ").
 * An offline run downloads no model, whatever the network answers; the models already on this PC are used.
 */
function offlineSwitch(env) {
  return String(env.FRIDAY_OFFLINE ?? "").trim() === "1";
}

/** Off unless the owner asks for it with the value 1: the big speech sizes are fetched from inside FRIDAY later. */
function optedIn(env, key) {
  return String(env[key] ?? "0").trim() === "1";
}

const findOllama = localLibrary.findInstalledOllama;

/**
 * How many models download at once (FRIDAY_PREFETCH_PARALLEL, default 3, at most 6; the engine's connection budget caps the total). One big model already
 * uses a pool of connections, but the many small files (turn detector, speech detector, the base speech
 * size) spend most of their time waiting for a connection to open, so a second lane keeps the line busy.
 * FRIDAY_PREFETCH_PARALLEL=1 gives the old one-at-a-time order.
 */
function prefetchParallelism(env = process.env) {
  const wanted = Math.floor(Number(env.FRIDAY_PREFETCH_PARALLEL));
  return Number.isFinite(wanted) && wanted >= 1 ? Math.min(wanted, 6) : 3;
}

const { mapPool, registerGguf, hashFile } = electronModule.load("model-download.cjs");

/**
 * llama.cpp in setup. With this PC's plan (`llama` = plan.llama) the plan's word counts: the pinned CPU zip is
 * installed when the plan says install, and FRIDAY_PREFETCH_LLAMACPP=0 leaves it out. Without a plan it stays what it was:
 * not part of setup, added later from the Install Manager, and FRIDAY_PREFETCH_LLAMACPP=1 opts it in.
 */
function llamaCppWanted(env, platform, llama) {
  if (platform !== "win32" || !enabled(env, "FRIDAY_AUTO_INSTALL")) return false;
  const flag = String(env.FRIDAY_PREFETCH_LLAMACPP ?? "").trim();
  if (flag === "0") return false;
  if (flag === "1") return true;
  return llama?.action === "install";
}

/**
 * A llama.cpp build the plan found present (action "present", so no archive job) is still checked in the engines phase:
 * on Windows with auto-install on, unless FRIDAY_PREFETCH_LLAMACPP=0 leaves llama.cpp out, and only when a selected-ids
 * run names the runtime.
 */
function llamaCppPresentChecked(env, platform, llama, onlyIds) {
  if (platform !== "win32" || !enabled(env, "FRIDAY_AUTO_INSTALL")) return false;
  if (String(env.FRIDAY_PREFETCH_LLAMACPP ?? "").trim() === "0") return false;
  if (onlyIds && !onlyIds.has("llamacpp-runtime")) return false;
  return llama?.action === "present";
}

/**
 * The chat models of this PC are files for llama.cpp, the main runner: on Windows, unless the chat models or llama.cpp are
 * switched off. This is the plan's question (which drive, which sizes); whether the runner is really here is `llamaServes`.
 */
function chatFilesPlanned(env, platform) {
  return (
    platform === "win32" &&
    enabled(env, "FRIDAY_AUTO_INSTALL") &&
    enabled(env, "FRIDAY_PREFETCH_CHAT") &&
    enabled(env, "FRIDAY_PREFETCH_LLAMACPP")
  );
}

/**
 * One line about the main runner: its build, whether that is the newest official release (`deps.newest`, the tag this run
 * read), and whether it can hold several models at once.
 */
function sayMainRunner(root, log, deps = {}) {
  try {
    const server = llamaRuntime.findServer(root);
    const tag = llamaTag(llamaRuntime.readBackend(root)?.version);
    const newest = tag && deps.newest && llamaTag(deps.newest) === tag;
    const several =
      server && (deps.canServeSeveral || require("./llama-proof.cjs").canServeSeveral)(server);
    if (several === true)
      log(
        `[FRIDAY] ok       main runner: llama.cpp${tag ? ` ${tag}` : ""}${newest ? ", the newest official release" : ""}; it starts and can serve several models`,
      );
    else if (several === false)
      log(
        "[FRIDAY] NOTE     this llama.cpp build cannot serve several models; Ollama serves the chat models until a newer build is installed",
      );
  } catch {
    /* the line is a courtesy; the Doctor row says it again */
  }
}

/** Is a llama.cpp build on this PC that passed its start check? */
function llamaServes(root) {
  try {
    return llamaRuntime.installedBuild(root)?.trusted === true;
  } catch {
    return false;
  }
}

/** Ollama serves the chat model on Windows (the plan's tier for this PC), so the separate GGUF copy is not fetched there. */
function ollamaServesChat(env, platform) {
  return (
    platform === "win32" &&
    enabled(env, "FRIDAY_PREFETCH_OLLAMA") &&
    enabled(env, "FRIDAY_AUTO_INSTALL")
  );
}

/**
 * The release a runner job downloads, `{ tag, asset, url, sha256, bytes }`, or null when none is resolved. The choice of
 * the runner lives in config/local-runners.json; the release (tag, address, digest, size) is the resolver's answer
 * (`resolveRunner`, stored in <root>/cache/resolved.json): `have.pins[id]` (a resolved record, what a run hands over)
 * wins, then the stored answer, with no network. Pure.
 */
function runnerRelease(id, have = {}) {
  const given =
    have.pins && Object.prototype.hasOwnProperty.call(have.pins, id) ? have.pins[id] : undefined;
  let record = given;
  if (record === undefined && id === "llamacpp") {
    const pin = have.llamaPin !== undefined ? have.llamaPin : engineInstall.llamaPin();
    const cpu = Array.isArray(pin?.assets) ? pin.assets[0] : null;
    record =
      pin && cpu
        ? {
            ok: true,
            tag: pin.tag,
            url: cpu.url,
            sha256: cpu.sha256,
            size: cpu.bytes,
            assetName: cpu.name,
          }
        : null;
  }
  if (record === undefined) {
    try {
      record = electronModule.load("pin-resolver.cjs").readResolved(id);
    } catch {
      record = null;
    }
  }
  if (!record?.ok || !record.url || !/^[0-9a-f]{64}$/i.test(String(record.sha256 || "")))
    return null;
  const asset = record.assetName || decodeURIComponent(String(record.url).split("/").pop() || "");
  return {
    tag: String(record.tag || record.version || ""),
    asset,
    url: record.url,
    sha256: record.sha256,
    bytes: Number(record.size) || 0,
  };
}

/**
 * The ordered jobs for one FRIDAY root. Pure, so a test can read it.
 * `have.ollama` is an Ollama already on this PC: its installer is never planned.
 */
function prefetchPlan(root, env = process.env, platform = process.platform, have = {}) {
  if (!root || !enabled(env, "FRIDAY_PREFETCH") || offlineSwitch(env)) return [];
  const hosted = Boolean(env.CI || env.GITHUB_ACTIONS);
  if (hosted && String(env.FRIDAY_PREFETCH || "") !== "1") return [];
  const jobs = [];
  // Order is priority: the two tiny files that decide when she stops listening come first, then the speech sizes
  // she hears with, then her voice and her chat model, and the big optional size last.
  for (const pinned of voiceWeights.pinnedJobs()) {
    const dir = path.join(root, ...pinned.dir);
    jobs.push({
      id: pinned.id,
      kind: "pinned",
      phase: "voice-packs",
      ready: path.join(dir, pinned.file),
      // The two helpers are optional: FRIDAY listens and ends a turn without them, so a failed fetch is a note.
      ...(pinned.optional === true ? { optional: true } : {}),
      failureLine: pinned.failureLine,
      job: {
        modelId: path.basename(dir),
        dir: path.dirname(dir),
        // Every source the pin lists, tried in order (the immutable revision first, the release second).
        // The opt-in mirror (FRIDAY_HF_MIRROR=1) comes last, with the same digest, so it is only another road.
        sources: voiceWeights.withOptInMirrors(pinned.sources, env).map((source) => ({
          ...source,
          sha256: source.sha256 || pinned.sha256,
          bytes: source.bytes || pinned.bytes,
        })),
      },
    });
  }
  for (const size of STT_SIZES) {
    const plan = voiceWeights.sttPlan(size, root);
    jobs.push({
      id: plan.id,
      kind: "stt",
      phase: "voice-models",
      ready: plan.dir,
      job: { modelId: plan.size, sources: sttSources(plan), dir: path.dirname(plan.dir) },
    });
  }
  if (enabled(env, "FRIDAY_PREFETCH_STT_LITE")) {
    const plan = voiceWeights.sttPlan(STT_LITE.size, root);
    jobs.push({
      id: plan.id,
      kind: "stt",
      phase: "voice-models",
      ready: plan.dir,
      job: { modelId: plan.size, sources: sttSources(plan), dir: path.dirname(plan.dir) },
    });
  }
  if (enabled(env, "FRIDAY_PREFETCH_TTS")) jobs.push(ttsJob(root));
  // The voice plan of this PC (voice-weights.cjs voiceInstallPlan): the pinned models its RAM and disk can carry for
  // Hindi, English and Hinglish. Without a plan the list is exactly what it was.
  for (const item of planRows(have.plan)) {
    if (item.state === "skipped" || jobs.some((job) => job.id === voiceJobId(item.id))) continue;
    // FRIDAY_PREFETCH_STT_LARGE=0 keeps the two heavy sizes off this PC even when its plan could carry them.
    if (
      ["stt-medium", "stt-large-v3"].includes(voiceJobId(item.id)) &&
      !enabled(env, "FRIDAY_PREFETCH_STT_LARGE")
    ) {
      // The plan wanted it: the switch is named as the reason, so the Doctor sees a decision and not a missing item.
      const off = voiceModelJob(root, item.id, { required: false });
      if (off)
        jobs.push({
          ...off,
          skipReason: "switched off (FRIDAY_PREFETCH_STT_LARGE=0)",
          skippedByPlan: true,
        });
      continue;
    }
    const added = voiceModelJob(root, item.id, {
      required: (have.plan?.items || []).some((row) => row.id === item.id),
    });
    if (added) jobs.push(added);
  }
  // The files of the speech tier's plan pins (voice-pins.cjs PLAN_PINS): the Kokoro ONNX fallback voice and the Lekhani
  // pack. Files only: the sherpa-onnx runner stays `wired: false` until it lands; the Lekhani front end is wired in the kernel.
  const tier = have.plan?.speechTier;
  const fallbackVoice = tier?.tts?.chain?.find((entry) => entry.role === "fallback")?.id;
  for (const [id, phase] of [
    [fallbackVoice, "voice-models"],
    [tier?.tts?.frontend?.pin, "voice-packs"],
  ]) {
    const added = id && !jobs.some((job) => job.id === id) ? planPinJob(root, id, phase) : null;
    if (added) jobs.push(applyOnDemand(added, voicePins.planPinFor(id), env));
  }
  // The phonemiser data of the Kokoro runner (voice-pins.cjs DATA_PINS, GPL data, optional): fetched next to the Kokoro
  // weights this PC's tier chose, or named as skipped when the tier does not use Kokoro. No plan, no row.
  // The plan no longer names Kokoro (no working runner), so there is no row for its data either (voice-weights.cjs `decisions`).
  if (tier && fallbackVoice && enabled(env, "FRIDAY_PREFETCH_ESPEAK")) {
    const data = dataPinJob(root, "espeak-ng-data", fallbackVoice);
    if (data) jobs.push(applyOnDemand(data, voicePins.dataPinFor("espeak-ng-data"), env));
  }
  // `have.chatFiles`: this PC's plan has its own chat files (the main runner's), so the fixed fallback file is not fetched.
  // The chat GGUF file is the copy for a PC where Ollama does not serve chat (not Windows setup), or the one an owner
  // asks for with FRIDAY_PREFETCH_LLAMACPP=1. On Windows the chat model is the plan's tier, pulled through Ollama.
  const llamaOptIn = String(env.FRIDAY_PREFETCH_LLAMACPP ?? "").trim() === "1";
  if (
    enabled(env, "FRIDAY_PREFETCH_CHAT") &&
    !have.chatFiles &&
    (!ollamaServesChat(env, platform) || llamaOptIn)
  ) {
    jobs.push(chatJob(root));
  }
  // llama.cpp: the plan's step. The CPU zip (SHA-256 pinned) is fetched here as the build that always works; after the
  // pool `installLlamaEngine` installs the build the plan chose for this PC (CUDA with its cudart zip, ROCm, Vulkan or
  // the CPU zip), steps down on a failed health check, and ends on this very zip. The downloader writes a url source
  // to `<dir>/<modelId>/<file name>`, so `dir` is the installers folder and `ready` is that exact path.
  const llamaWanted = llamaCppWanted(env, platform, have.llama);
  const llamaRelease = runnerRelease("llamacpp", have);
  if (llamaWanted && llamaRelease?.url) {
    const dir = path.join(root, "runtime", "installers");
    jobs.push({
      id: "llamacpp-runtime",
      kind: "archive",
      phase: "engines",
      root,
      ready: path.join(dir, "llamacpp", llamaRelease.asset),
      tag: llamaRelease.tag,
      job: {
        modelId: "llamacpp",
        dir,
        sources: [
          {
            kind: "url",
            url: llamaRelease.url,
            sha256: llamaRelease.sha256,
            bytes: llamaRelease.bytes,
            label: `llama.cpp ${llamaRelease.tag} (official release)`,
          },
        ],
      },
    });
  }
  const release = runnerRelease("ollama", have);
  if (
    platform === "win32" &&
    release?.url &&
    !have.ollama &&
    enabled(env, "FRIDAY_PREFETCH_OLLAMA")
  ) {
    const dir = path.join(root, "runtime", "installers");
    jobs.push({
      id: "ollama-setup",
      kind: "installer",
      phase: "engines",
      ready: path.join(dir, "ollama", release.asset),
      job: {
        modelId: "ollama",
        dir,
        sources: [
          // The pinned release is an immutable file. The site's own url (ollama.com/download) always serves the newest
          // build, so it is added only by useLatestInstaller, with the digest of that newest release.
          {
            kind: "url",
            url: release.url,
            sha256: release.sha256,
            bytes: release.bytes,
            label: `Ollama ${release.tag} (official release)`,
          },
        ],
      },
    });
  }
  // The larger speech sizes (medium, large-v3) go last, so everything needed to listen, speak and chat is in place
  // first. large-v3-turbo is not part of setup: FRIDAY fetches it from inside the app (FRIDAY_PREFETCH_STT_BIG=1 adds it).
  // The plan alone says whether this PC carries one (a planned size is an item above and is not added twice; a size the
  // plan blocks or skips keeps its job only to be named with the plan's reason); without a plan the run asks the same
  // budget (`have.blocked`), so no memory threshold lives in this file.
  const sttExtra = (size, extra) => {
    const plan = voiceWeights.sttPlan(size, root);
    if (jobs.some((job) => job.id === plan.id)) return;
    jobs.push({
      id: plan.id,
      kind: "stt",
      phase: "voice-models",
      ready: plan.dir,
      ...extra,
      job: { modelId: plan.size, sources: sttSources(plan), dir: path.dirname(plan.dir) },
    });
  };
  if (enabled(env, "FRIDAY_PREFETCH_STT_LARGE")) {
    sttExtra(STT_LARGE.size, {});
    // The big size comes after everything else, and the owner can leave it out.
    if (enabled(env, "FRIDAY_PREFETCH_STT_MAX")) sttExtra(STT_MAX.size, { optional: true });
  }
  if (optedIn(env, "FRIDAY_PREFETCH_STT_BIG")) sttExtra(STT_BIG.size, { explicit: true });
  // A speech size this PC does not load on its own stays out of setup (the owner can still install it from the Models
  // page; FRIDAY_PREFETCH_STT_BIG=1 is a silent owner override); the run says why, in the same line as any other skip.
  // A size the plan itself skipped (its memory or disk does not carry it) is named with the plan's own reason.
  for (const item of planRows(have.plan)) {
    const job = item.state === "skipped" && jobs.find((row) => row.id === voiceJobId(item.id));
    if (job && !job.explicit && !job.skipReason) {
      job.skipReason = item.reason;
      job.skippedByPlan = true;
    }
  }
  for (const blocked of have.plan?.blocked || have.blocked || []) {
    const job = jobs.find((row) => row.id === `stt-${blocked.size}` && !row.explicit);
    if (job) {
      job.skipReason = blocked.reason;
      job.skippedByPlan = true;
    }
  }
  // With a plan, a speech size the plan does not list is an extra, and the plan alone decides which extras this PC
  // takes (`plan.extras`: the lite fallback, small beside a GPU-sized ear). A kept extra is fetched, its failure is a
  // note and the Doctor does not require it. Any other size is named with the reason and left to the Models page.
  if (have.plan) {
    const listed = new Set(
      planRows(have.plan)
        .filter((i) => i.state !== "skipped")
        .map((i) => voiceJobId(i.id)),
    );
    const extras = Array.isArray(have.plan.extras)
      ? new Map(have.plan.extras.map((extra) => [extra.id, extra]))
      : null;
    const ear = have.plan.budget?.sttSize;
    for (const job of jobs) {
      if (job.kind !== "stt" || listed.has(job.id)) continue;
      job.optional = true;
      if (!extras || job.explicit || job.skipReason) continue;
      const extra = extras.get(job.id);
      // Setup and the app agree on ONE speech size: the one Auto picks on this PC (the plan's budget). The plan's spare
      // sizes (the lite fallback, small beside a GPU-sized ear) are not fetched unless the owner opts in; the app
      // uses any installed size (nearestInstalled) and fetches the Auto size itself when it is missing.
      if (
        extra &&
        extra.state !== "skipped" &&
        ear &&
        job.id.slice(4) !== ear &&
        !optedIn(env, "FRIDAY_PREFETCH_STT_FALLBACKS")
      ) {
        job.skipReason = `the speech size Auto picks on this PC is ${ear}; ${job.id.slice(4)} is a spare (FRIDAY_PREFETCH_STT_FALLBACKS=1 fetches spares, or install it from the Models page)`;
        job.skippedByPlan = true;
        continue;
      }
      if (!extra)
        job.skipReason = `not in this PC's voice plan${ear ? ` (the speech size here is ${ear})` : ""}: install ${job.id.slice(4)} from the Models page if you want it`;
      else if (extra.state === "skipped") job.skipReason = extra.reason;
      else continue;
      job.skippedByPlan = true;
    }
  }
  return jobs;
}

/** The speech size Auto picks on this PC: the voice plan's budget, the same one the app resolves. "" without a plan. */
function autoSttSize(plan) {
  return String(plan?.budget?.sttSize || "");
}

/**
 * The rows of a voice plan setup fetches from: its items, the streaming ear when the plan decided one, then the optional
 * language and sound models of this PC (`optionalItems`; each is fetched as optional, see voiceModelJob).
 */
function planRows(plan) {
  return [
    ...(plan?.items || []),
    ...(plan?.streamEar ? [plan.streamEar] : []),
    ...(plan?.optionalItems || []),
  ];
}

/**
 * The voice items the plan itself left out and no job of this run covers (a model its memory or disk does not carry): one
 * row each, state `skipped-by-plan` with the plan's own reason. Such a row is a record of a decision, never a failure and
 * never a notice, and it is not part of the planned set the Doctor counts.
 */
function planSkippedRows(plan, jobs) {
  const rows = [];
  for (const item of planRows(plan)) {
    const id = voiceJobId(item.id);
    if (item.state !== "skipped" || jobs.some((job) => job.id === id)) continue;
    rows.push({
      id,
      ok: true,
      downloaded: false,
      skipped: true,
      state: "skipped-by-plan",
      reason: item.reason || "this PC's voice plan leaves it out",
    });
  }
  // The tier items the speech plan left out (a torch voice on a PC with no GPU, a GPU-only model): the plan's own reason.
  for (const item of Array.isArray(plan?.skippedByPlan) ? plan.skippedByPlan : []) {
    if (
      !item?.id ||
      jobs.some((job) => job.id === item.id) ||
      rows.some((row) => row.id === item.id)
    )
      continue;
    rows.push({
      id: item.id,
      ok: true,
      downloaded: false,
      skipped: true,
      state: "skipped-by-plan",
      reason: item.reason || "this PC's voice plan leaves it out",
      printed: true,
    });
  }
  // A speech size the plan blocks (its memory or video memory does not carry it) and that has no job of its own is a
  // row too, named by its setup job id (`stt-large-v3-turbo`), so the environment check and Doctor read the decision from
  // the run and never see a missing model. The plan already printed its line (`printed`).
  for (const blocked of Array.isArray(plan?.blocked) ? plan.blocked : []) {
    const id = `stt-${blocked.size ?? blocked.id}`;
    if (jobs.some((job) => job.id === id) || rows.some((row) => row.id === id)) continue;
    rows.push({
      id,
      ok: true,
      downloaded: false,
      skipped: true,
      state: "skipped-by-plan",
      reason: blocked.reason || "this PC's voice plan leaves it out",
      printed: true,
    });
  }
  return rows;
}

/**
 * The sources of one speech size: Hugging Face first, then the ModelScope copy of the same pinned files when one is known
 * (a `url-set` source, checked against the same SHA-256 and size). Reach ordering happens when the job runs.
 */
function sttSources(plan) {
  try {
    return voiceWeights.sttSourcesWithMirror(plan.size);
  } catch {
    return plan.sources;
  }
}

/** The setup job id of a catalog id: a speech size is `stt-<size>`, every other voice model keeps its own id. */
function voiceJobId(catalogId) {
  const size = Object.keys(voiceWeights.STT_CATALOG).find(
    (key) => voiceWeights.STT_CATALOG[key] === catalogId,
  );
  return size ? `stt-${size}` : catalogId;
}

/**
 * The job for a pinned voice model that setup does not already fetch by its own rule: a speech size, the Hindi ear and its
 * punctuation model, and the streaming ear when the plan carries it (fetched at their pinned revision into
 * `<root>/models/<id>`, every file checked against its pinned SHA-256, like the neural voice).
 */
function voiceModelJob(root, catalogId, { required = false } = {}) {
  const size = Object.keys(voiceWeights.STT_CATALOG).find(
    (key) => voiceWeights.STT_CATALOG[key] === catalogId,
  );
  if (size) {
    const plan = voiceWeights.sttPlan(size, root);
    // A speech size that stays optional in the plan (large-v3-turbo, the final pass) is fetched like the other optional
    // models: a failed fetch is a NOTE that names the fallback, never a FAIL, and the Doctor never requires it.
    // When the plan itself carries the size as its live ear (a GPU PC: `required`), it is a required row.
    const optional = !required && voiceWeights.isPlanOptional(catalogId);
    return {
      id: plan.id,
      kind: "stt",
      phase: "voice-models",
      ...(optional
        ? {
            optional: true,
            fallback: voiceWeights.planFallback(catalogId),
            failureLine: (result) => voiceWeights.pinnedFailureLine(catalogId, result),
          }
        : {}),
      ready: plan.dir,
      job: { modelId: plan.size, sources: sttSources(plan), dir: path.dirname(plan.dir) },
    };
  }
  // A derived ear installs through the Install Manager route (derivedEarJob), from its community conversion.
  if (derivedEarOf(catalogId)) return derivedEarJob(root, catalogId);
  const row = voiceWeights.modelRegistry().find((item) => item.catalogId === catalogId);
  if (!row?.repo || row.dir[0] !== "models") return null;
  // A plan model that stays optional (the streaming ear): like the two helpers, a failed fetch is a NOTE that names the
  // fallback, never a FAIL or ACTION REQUIRED, and the Doctor never requires it.
  const optional = voiceWeights.isPlanOptional(catalogId);
  return {
    id: catalogId,
    kind: "voice-model",
    phase: packRow(row) ? "voice-packs" : "voice-models",
    ...(optional
      ? {
          optional: true,
          fallback: voiceWeights.planFallback(catalogId),
          failureLine: (result) => voiceWeights.pinnedFailureLine(catalogId, result),
        }
      : {}),
    approxBytes: voiceWeights.manifestOf(catalogId)?.diskBytes || 0,
    ready: path.join(root, ...row.dir),
    job: {
      modelId: catalogId,
      dir: path.join(root, "models"),
      sources: [{ kind: "hf-repo", repo: row.repo, label: `Hugging Face (${row.label})` }],
    },
  };
}

/** Done only when a whole run finished: the repo is fetched file by file, so one file proves nothing. */
function ttsJob(root) {
  const dir = path.join(root, "models");
  return {
    id: TTS_MODEL.id,
    kind: "tts",
    phase: "voice-models",
    ready: path.join(dir, TTS_MODEL.id, ".friday-complete"),
    job: { modelId: TTS_MODEL.id, sources: TTS_MODEL.sources, dir },
  };
}

function chatJob(root) {
  return {
    id: CHAT_MODEL.id,
    kind: "chat",
    phase: "local-models",
    ready: path.join(root, "models", CHAT_MODEL.id),
    job: { modelId: CHAT_MODEL.id, sources: CHAT_MODEL.sources, dir: path.join(root, "models") },
  };
}

// ------------------------------------------------------------------ the download chains (one downloader)

/** The order of one Hugging Face file chain (config/download-hosts.json `chains["hf-file"]`). */
const HF_FILE_CHAIN = Array.isArray(downloadHosts.chains?.["hf-file"])
  ? downloadHosts.chains["hf-file"]
  : ["huggingface", "modelscope", "hf-mirror.com"];

/** The hosts the one probe at the start of the downloads asks (only hosts of config/download-hosts.json). */
const PROBE_HOSTS = ["huggingface.co", "modelscope.cn", "hf-mirror.com", "registry.ollama.ai"];

/** Which link of the chain a source is: huggingface, modelscope or hf-mirror.com. */
function chainFamily(source) {
  const kind = String(source?.kind || "");
  if (kind === "url-set") return "modelscope";
  let host = String(source?.host || "");
  if (!host && source?.url) {
    try {
      host = new URL(String(source.url)).hostname;
    } catch {
      host = "";
    }
  }
  host = host.toLowerCase();
  if (/(^|\.)modelscope\.(cn|ai)$/.test(host)) return "modelscope";
  if (host === "hf-mirror.com") return "hf-mirror.com";
  return "huggingface";
}

/**
 * The sources of one Hugging Face file in the chain's order: Hugging Face, ModelScope, then hf-mirror.
 * The one probe at the start (`probe`, electron/net-probe.cjs) may move a host that answered slowly or not at
 * all to the end and one that answered three times faster to the front; nothing is dropped. Pure.
 */
function hfFileChain(sources, { probe = null } = {}) {
  const list = (Array.isArray(sources) ? sources : []).map((source, at) => ({ source, at }));
  const rank = (item) => {
    const found = HF_FILE_CHAIN.indexOf(chainFamily(item.source));
    return found < 0 ? HF_FILE_CHAIN.length : found;
  };
  list.sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  const ordered = list.map((item) => item.source);
  if (!probe) return ordered;
  const wrapped = ordered.map((source) => ({
    source,
    host: chainFamily(source) === "huggingface" ? "huggingface.co" : source.host || "",
    kind: chainFamily(source) === "huggingface" ? "official" : "mirror",
  }));
  return netProbe.orderSources(wrapped, probe).map((item) => item.source);
}

/**
 * The sources of one pinned file of a Hugging Face repository (the commit in the path, never a branch), in chain order:
 * huggingface.co first, the ModelScope copy of the same repository, then hf-mirror.com. Only the pinned SHA-256 lets a
 * mirror copy be used (the downloader refuses a mirror for a file without one). `modelscope: false` leaves that link out.
 */
function hfFileSources({ repo, commit, file, modelscope = true }) {
  const encoded = String(file).split("/").map(encodeURIComponent).join("/");
  const list = [
    {
      url: `https://huggingface.co/${repo}/resolve/${commit}/${encoded}`,
      kind: "official",
      host: "huggingface.co",
    },
  ];
  if (modelscope)
    list.push({
      url: `https://modelscope.cn/models/${repo}/resolve/master/${encoded}`,
      kind: "mirror",
      host: "modelscope.cn",
    });
  list.push({
    url: `https://hf-mirror.com/${repo}/resolve/${commit}/${encoded}`,
    kind: "mirror",
    host: "hf-mirror.com",
  });
  return list;
}

/** The downloader's progress payload as the older event shape the line printer reads. Pure. */
function paintEvent(payload) {
  const total = Number(payload?.total) || 0;
  const done = Number(payload?.done) || 0;
  return {
    progress: total > 0 ? Math.min(100, (done / total) * 100) : null,
    bytesDone: done,
    bytesTotal: total,
    speedMbps: Number(payload?.speedBps) > 0 ? Number(payload.speedBps) / 1e6 : 0,
    etaSeconds: Number(payload?.etaS) > 0 ? Number(payload.etaS) : 0,
    ...(total > 0 ? {} : { unknownTotal: true }),
    phase: String(payload?.["phase"] ?? "downloading"),
    ...(payload?.source ? { source: payload.source } : {}),
  };
}

/** A caller's own downloader (the tests) as the one-file `fetchWithFallback` the plan pins and the chat GGUF use. */
const downloaderAsFetchFile = (download) => async (opts) => {
  const result = await download(
    {
      modelId: opts.id,
      dir: opts.destDir,
      sources: (opts.sources || []).map((source) => ({
        kind: "url",
        url: source.url,
        sha256: opts.sha256,
        bytes: opts.bytes,
        label: source.host,
      })),
    },
    opts.onProgress,
    undefined,
  );
  return { ...result, bytes: Number(result?.bytes) || Number(opts.bytes) || 0 };
};

/** `fetchWithFallback` of the one downloader, unless a caller hands over its own (the tests). */
const fetchFileOf = (deps = {}) =>
  deps.fetchFile || electronModule.load("model-download.cjs").fetchWithFallback;

/**
 * The files of one plan pin (`voice-pins.cjs` PLAN_PINS: the Kokoro ONNX files with their voices, the Lekhani files)
 * as `[{ name, sha256, bytes, sources }]`, every file at the pin's own revision. Files only, never code.
 */
function planPinFiles(catalogId, probe = null) {
  const pin = voicePins.planPinFor(catalogId);
  if (!pin) return [];
  return Object.entries(pin.files).map(([name, meta]) => ({
    name,
    sha256: meta.sha256,
    bytes: meta.bytes,
    sources: hfFileChain(
      // No resolved commit means no base (never the moving branch): such a file has no source until it is resolved.
      (pin.sources || [])
        .filter((hostRow) => hostRow.base)
        .map((hostRow) => ({
          url: `${hostRow.base}${name.split("/").map(encodeURIComponent).join("/")}`,
          kind: hostRow.family === "huggingface" ? "official" : "mirror",
          host: hostRow.host,
        })),
      { probe },
    ),
  }));
}

/**
 * A pin the speech tier names but that is fetched when the owner picks that voice (voice-pins.cjs `onDemand: true`) is not
 * a setup download: its row is a planned skip that says so. FRIDAY_PREFETCH_KOKORO=1 is a silent owner override that puts the
 * download back into setup (never printed as help text).
 */
function applyOnDemand(job, pin, env = process.env) {
  if (!job || !pin?.onDemand || job.skipReason) return job;
  if (String(env.FRIDAY_PREFETCH_KOKORO ?? "").trim() === "1") return job;
  return {
    ...job,
    skipReason: "on demand, not downloaded by setup",
    skippedByPlan: true,
  };
}

/** The job of one plan pin: its files into `<root>/models/<id>/`, optional (a tier extra the runner reads later). */
function planPinJob(root, catalogId, phase) {
  const files = planPinFiles(catalogId);
  if (!files.length) return null;
  const dir = path.join(root, "models", catalogId);
  return {
    id: catalogId,
    kind: "plan-pin",
    phase,
    optional: true,
    approxBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    ready: path.join(dir, ...files[0].name.split("/")),
    planPin: { id: catalogId, dir, files },
    job: {
      modelId: catalogId,
      dir: path.join(root, "models"),
      // One pinned url per file (the first road of its chain), each with its SHA-256: what the Doctor row reads.
      sources: files.map((file) => ({
        kind: "url",
        url: file.sources[0]?.url || "",
        sha256: file.sha256,
        bytes: file.bytes,
        label: `Hugging Face (${catalogId}/${file.name})`,
      })),
    },
  };
}

/** Is every file of a plan pin in place at its pinned size? */
function planPinThere(row) {
  return (
    Boolean(row.planPin) &&
    row.planPin.files.every((file) => {
      try {
        return fs.statSync(path.join(row.planPin.dir, ...file.name.split("/"))).size === file.bytes;
      } catch {
        return false;
      }
    })
  );
}

/** One line, cut at a word boundary with "..." (electron/vendor-sources.cjs clipWords). */
const clipWords = (text, max) => electronModule.load("vendor-sources.cjs").clipWords(text, max);

/**
 * Ask the official source (the pin resolver) for the commit, size and digest of every file of a plan pin, and make the
 * pin tables read the answers. `resolveSpec(spec)` is the resolver (a test hands over a fake). Resolves "" when every
 * file has an answer, else one line naming the first file that has none and why (offline only when the PC is).
 */
async function resolvePlanPin(catalogId, { resolveSpec = null, root = "" } = {}) {
  const resolve =
    resolveSpec ||
    ((spec) => electronModule.load("pin-resolver.cjs").resolve(spec, root ? { root } : {}));
  let failure = "";
  try {
    for (const spec of voicePins.pinSpec(catalogId)) {
      const got = await resolve(spec);
      if (got?.ok) continue;
      const name = String(spec.sources?.[0]?.file || spec.id);
      const why = String(got?.reason || "no answer");
      failure = `${name}: ${got?.offline === true ? "version not re-checked (offline): " : "the source could not be read: "}${clipWords(why, 200)}`;
      break;
    }
  } catch (error) {
    failure = `${catalogId}: the source could not be read: ${clipWords((error && error.message) || error, 200)}`;
  } finally {
    voicePins.refreshResolved();
  }
  return failure;
}

/**
 * Fetch the files of a plan pin one by one through the one downloader (`fetchWithFallback`: the pinned SHA-256 and
 * size judge every source, the chain is Hugging Face, ModelScope, hf-mirror). A file already in place at its size is
 * kept. Resolves `{ ok, bytes, source }`, or `{ ok: false, error }`; never throws.
 */
async function fetchPlanPin(
  row,
  {
    fetchFile,
    probe = null,
    onProgress = () => {},
    resolveSpec = null,
    root = "",
    resolve = true,
    hashFile = (file) => electronModule.load("model-download.cjs").hashFile(file),
    list = planPinFiles,
  } = {},
) {
  let bytes = 0;
  let source = "";
  let files = row.planPin.files;
  let newest = "";
  let notice = "";
  // The newest commit, size and SHA-256 of every file are asked of the publisher once per run (the resolver keeps one
  // answer per run id), exactly as for every other pinned file. A file that was never read (a first setup) has no
  // address until then; one that is here keeps its copy when the source cannot answer (`notice` says so).
  // (A small file the publisher lists without an LFS digest keeps no SHA-256 here; its size and commit still pin it.)
  const unresolved = (file) => !(Number(file.bytes) > 0) || !file.sources.length;
  if (resolve) {
    const failed = await resolvePlanPin(row.id, { resolveSpec, root });
    if (failed && files.some(unresolved)) return { ok: false, error: failed, bytes };
    if (failed) notice = failed;
    else {
      files = list(row.id, probe);
      const open = files.find(unresolved);
      if (open)
        return {
          ok: false,
          error: `${open.name}: the source gave no commit or size for it, so it cannot be fetched`,
          bytes,
        };
      newest = String(voicePins.planPinFor(row.id)?.revision || "");
    }
  }
  const resolver = newest ? electronModule.load("pin-resolver.cjs") : null;
  const stampId = (file) => `plan-pin:${row.id}/${file.name}`;
  const record = (file, target) => {
    if (!resolver) return;
    try {
      resolver.recordInstall(
        stampId(file),
        { version: newest, sha256: file.sha256 || "", path: target },
        { root },
      );
    } catch {
      /* the record is a convenience */
    }
  };
  for (const file of files) {
    const target = path.join(row.planPin.dir, ...file.name.split("/"));
    let sized = false;
    try {
      sized = fs.statSync(target).size === file.bytes;
    } catch {
      /* not there yet */
    }
    // A file at its size is kept when the newest commit was not read (size only, as before), when the install record
    // vouches for this commit and file, or when it hashes to the newest digest (then the record is written).
    if (sized && !resolver) continue;
    if (
      sized &&
      resolver.stampCovers(
        stampId(file),
        target,
        { version: newest, sha256: file.sha256 || undefined, bytes: file.bytes },
        { root },
      )
    )
      continue;
    if (sized && file.sha256) {
      let same = false;
      try {
        same = String(hashFile(target)).toLowerCase() === String(file.sha256).toLowerCase();
      } catch {
        same = false;
      }
      if (same) {
        record(file, target);
        continue;
      }
    }
    const got = await fetchFile({
      id: row.id,
      sources: hfFileChain(file.sources, { probe }),
      sha256: file.sha256,
      bytes: file.bytes,
      destDir: path.dirname(target),
      fileName: path.basename(target),
      onProgress,
    });
    if (!got?.ok)
      return { ok: false, error: `${file.name}: ${got?.error || "download failed"}`, bytes };
    bytes += Number(got.bytes) || file.bytes;
    source = got.source || source;
    record(file, target);
  }
  // `verified`: every file of the pin was held to a SHA-256 (the publisher lists none for a small file: then none is claimed).
  return {
    ok: true,
    bytes,
    source,
    verified: files.every((file) => Boolean(file.sha256)),
    ...(notice && !newest ? { kept: true, notice } : {}),
  };
}

/** What a plan-pin row holds on disk: every pinned file of its folder (the one size its DONE and KEPT rows both print). */
function planPinBytesOnDisk(row) {
  const dir = row?.planPin?.dir;
  if (!dir) return 0;
  return (row.planPin.files || []).reduce(
    (sum, file) => sum + sizeOfFile(path.join(dir, ...String(file.name).split("/"))),
    0,
  );
}

/**
 * What a pinned voice-model folder holds on disk: the pin's own files only (the size its plan line names), never the
 * `.friday-pin.json` / `.friday-complete` markers the downloader writes beside them. 0 without a pin or a file of it.
 */
function voiceModelBytesOnDisk(row) {
  const repo = row?.job?.sources?.find((source) => source?.repo)?.repo;
  const pin = repo ? voicePins.pinForRepo(repo) : null;
  if (!row?.ready || !pin || typeof pin.files !== "object" || !pin.files) return 0;
  return Object.keys(pin.files).reduce(
    (sum, name) => sum + sizeOfFile(path.join(row.ready, ...name.split("/"))),
    0,
  );
}

/** One measure for a row already on disk (its KEPT size): the pinned payload, then the file or folder itself. */
function rowBytesOnDisk(row) {
  if (row?.kind === "plan-pin") return planPinBytesOnDisk(row) || bytesOnDisk(row.ready);
  if (row?.kind === "voice-model") return voiceModelBytesOnDisk(row) || bytesOnDisk(row.ready);
  return bytesOnDisk(row.ready);
}

/** Size of a file in bytes, 0 when it is not there. */
function sizeOfFile(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/**
 * The job of a data pin (voice-pins.cjs DATA_PINS: `espeak-ng-data`, the phonemiser folder of the Kokoro runner). The
 * archive is fetched by the one downloader, unpacked into `<root>/models/<kokoro id>/<folder>` and kept optional: a
 * failed fetch is a note and the voice chain falls to Windows SAPI. `kokoroId` is the Kokoro build the tier chose; any
 * other value means the tier does not use Kokoro and the row is a planned skip with that reason. Null without a pin.
 */
function dataPinJob(root, dataId, kokoroId) {
  const pin = voicePins.dataPinFor(dataId);
  const [name, meta] = Object.entries(pin?.files || {})[0] || [];
  if (!pin || !name) return null;
  const used = pin.usedBy.includes(kokoroId);
  const dir = path.join(root, "models", used ? kokoroId : pin.usedBy[0]);
  const sources = pin.sources.map((hostRow) => ({
    url: `${hostRow.base}${encodeURIComponent(name)}`,
    kind: "official",
    host: hostRow.host,
  }));
  return {
    id: dataId,
    kind: "data-pin",
    phase: "voice-models",
    optional: true,
    approxBytes: meta.bytes,
    ready: path.join(dir, pin.unpack.folder),
    ...(used
      ? {}
      : {
          skipReason: `the Kokoro voice is not in this PC's speech tier${kokoroId ? ` (its voice after Supertonic is ${kokoroId})` : ""}, and only Kokoro reads this phonemiser data`,
          skippedByPlan: true,
        }),
    dataPin: {
      id: dataId,
      dir,
      stage: path.join(root, "runtime", "installers", dataId),
      folder: pin.unpack.folder,
      archive: pin.unpack.archive,
      license: pin.license,
      upstream: pin.upstream,
      file: { name, sha256: meta.sha256, bytes: meta.bytes, sources },
    },
    job: {
      modelId: dataId,
      dir: path.join(root, "models"),
      sources: [
        {
          kind: "url",
          url: sources[0].url,
          sha256: meta.sha256,
          bytes: meta.bytes,
          label: `k2-fsa sherpa-onnx release (${dataId})`,
        },
      ],
    },
  };
}

/** Is the unpacked data folder of a data-pin row whole (every pinned `needs` file there, not empty)? */
function dataPinThere(row) {
  return Boolean(row.dataPin) && voicePins.dataPinComplete(row.id, row.ready, sizeOfFile);
}

/** The interpreter that unpacks data archives: the named FRIDAY_PYTHON, else the kernel environment when it exists. */
function dataPython(env = process.env, deps = {}) {
  const named = require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
  if (named) return named;
  try {
    const venv = (deps.resolveVenvPython || require("./python-runtime.cjs").resolveVenvPython)();
    return venv && (deps.exists || fs.existsSync)(venv) ? venv : "";
  } catch {
    return "";
  }
}

/**
 * Name FRIDAY's kernel venv as FRIDAY_PYTHON when none is named (a named one that points nowhere is dropped first), so
 * the plan (`--plan`) and the download phases read the same installed state: the GPU libraries, ONNX Runtime and the
 * CUDA verdict all ask FRIDAY_PYTHON. No venv on disk leaves it unset. Returns the Python now named, or "".
 */
function adoptVenvPython(env = process.env, deps = {}) {
  require("./explicit-python.cjs").dropStalePython(env, deps.exists ? { exists: deps.exists } : {});
  if (!env.FRIDAY_PYTHON) {
    const venv = dataPython({}, deps);
    if (venv) env.FRIDAY_PYTHON = venv;
  }
  return String(env.FRIDAY_PYTHON || "");
}

/**
 * Unpack a pinned archive with scripts/unpack-data-archive.py (Python standard library only: the helper refuses a link,
 * an absolute or `..` name, anything outside the one folder, and a size past its cap, and moves a finished folder into
 * place with one rename). Resolves the helper's `{ ok, files, bytes }` or `{ ok: false, error }`; never throws.
 */
function unpackDataArchive(archive, parent, folder, { python, spawnSync, script } = {}) {
  if (!python) {
    return { ok: false, error: "no Python to unpack with (the kernel environment is not set up)" };
  }
  try {
    const run = spawnSync || require("node:child_process").spawnSync;
    const out = run(
      python,
      [
        "-I",
        script || path.join(__dirname, "unpack-data-archive.py"),
        archive,
        parent,
        "--folder",
        folder,
      ],
      { encoding: "utf8", timeout: 120000, windowsHide: true, shell: false },
    );
    const line = String(out?.stdout || "")
      .trim()
      .split(/\r?\n/)
      .pop();
    const parsed = line ? JSON.parse(line) : null;
    if (parsed && typeof parsed.ok === "boolean") return parsed;
    return {
      ok: false,
      error: String(out?.error?.message || out?.stderr || "the unpacker gave no answer").slice(
        0,
        300,
      ),
    };
  } catch (err) {
    return {
      ok: false,
      error: `the unpacker failed: ${String(err?.message || err).slice(0, 200)}`,
    };
  }
}

/** The licence note written next to an unpacked data folder (the data stays its own licence, read as data only). */
function dataLicenceNote(pin, meta) {
  return [
    `${pin.id}: ${pin.license}`,
    `Source: ${pin.upstream}`,
    `Archive SHA-256: ${meta.sha256}`,
    "",
    "This folder is the eSpeak NG phonemiser data, under the GNU General Public License v3.0 or later.",
    "FRIDAY downloads it on this PC only when its Kokoro voice is used, reads the files as data, and never",
    "bundles it into the installer. Delete the folder to remove it; the voice then falls back to Windows SAPI.",
    "",
  ].join("\n");
}

/**
 * Fetch and unpack a data pin: the archive through the one downloader (`fetchWithFallback`: the pinned SHA-256 and
 * size judge the source), checked again here before anything is unpacked (a mismatch deletes it and refuses), then
 * unpacked into the model folder, checked whole, with the licence note beside it. The archive is removed afterwards.
 * Resolves `{ ok, bytes, source }` or `{ ok: false, error }`; never throws.
 */
async function fetchDataPin(
  row,
  { fetchFile, onProgress = () => {}, unpack = unpackDataArchive, python = "", spawnSync } = {},
) {
  const { dataPin: pin } = row;
  const archive = path.join(pin.stage, pin.file.name);
  const cleanup = () => fs.rmSync(pin.stage, { recursive: true, force: true });
  try {
    const got = await fetchFile({
      id: row.id,
      sources: pin.file.sources,
      sha256: pin.file.sha256,
      bytes: pin.file.bytes,
      destDir: pin.stage,
      fileName: pin.file.name,
      onProgress,
    });
    if (!got?.ok) return { ok: false, error: got?.error || "download failed", bytes: 0 };
    const size = sizeOfFile(archive);
    const digest = size === pin.file.bytes ? sha256OfFile(archive) : "";
    if (digest !== pin.file.sha256) {
      cleanup();
      return {
        ok: false,
        error: `${pin.file.name} does not match its pinned size and SHA-256; refused, nothing unpacked`,
        bytes: 0,
      };
    }
    onProgress({
      id: row.id,
      source: "",
      done: size,
      total: size,
      speedBps: 0,
      etaS: null,
      phase: "unpacking",
    });
    const done = unpack(archive, pin.dir, pin.folder, {
      python,
      ...(spawnSync ? { spawnSync } : {}),
    });
    if (!done?.ok) return { ok: false, error: done?.error || "unpacking failed", bytes: 0 };
    if (!dataPinThere(row)) {
      fs.rmSync(row.ready, { recursive: true, force: true });
      return {
        ok: false,
        error: `${pin.folder} unpacked without its needed files; removed`,
        bytes: 0,
      };
    }
    fs.writeFileSync(
      path.join(pin.dir, `${pin.id.toUpperCase()}-LICENSE.txt`),
      dataLicenceNote(pin, pin.file),
    );
    return { ok: true, bytes: size, source: got.source || "" };
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 300), bytes: 0 };
  } finally {
    cleanup();
  }
}

/** SHA-256 of a file (the data archives are small, so it is read at once). */
function sha256OfFile(file) {
  const hash = require("node:crypto").createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

/** The derived ear of a catalog id (voice-weights.cjs DERIVED_EARS), or undefined. */
const derivedEarOf = (catalogId) =>
  voiceWeights.DERIVED_EARS.find((ear) => ear.catalogId === catalogId);

/**
 * The job of a derived ear (the community conversion of a source checkpoint, `hinglish-ear-pro`): it has no repository
 * of its own, so the Install Manager route of electron/model-download.cjs installs it from that conversion. The same
 * route runs here, never a second path; a failed fetch is a note naming the ear that stays in use.
 */
function derivedEarJob(root, catalogId) {
  if (!derivedEarOf(catalogId)) return null;
  const plan = voiceWeights.communityEarPlan(catalogId);
  const fallback = voiceWeights.planFallback(catalogId);
  return {
    id: catalogId,
    kind: "derived-ear",
    phase: "voice-models",
    root,
    optional: true,
    ...(fallback ? { fallback } : {}),
    failureLine: (result) =>
      `${catalogId} did not download (${(result && result.error) || "failed"})${fallback ? `; ${fallback} is in use` : ""}. Later: install it from FRIDAY > Install Manager / Models`,
    approxBytes: plan ? plan.files.reduce((sum, file) => sum + (Number(file.bytes) || 0), 0) : 0,
    ready: path.join(root, "models", catalogId),
    job: {
      modelId: catalogId,
      dir: path.join(root, "models"),
      // Every road names the SHA-256 of its first pinned file (the downloader holds each file to its own plan hash).
      sources: voiceWeights.derivedEarSources(catalogId).map((source) => ({
        ...source,
        sha256: source.plan?.files?.[0]?.sha256 || plan?.files?.[0]?.sha256 || "",
      })),
    },
  };
}

/** Is this piece already here? A pinned digest is checked; nothing is fetched to find out. */
/**
 * What a piece that is already here takes on disk, so the board's ALL total is the same whether this run
 * downloaded it (the bytes that arrived) or found it (the bytes on disk), not the catalogue's estimate. A
 * completion marker stands for the folder that holds it. 0 when it cannot be measured (the estimate is used).
 */
function bytesOnDisk(target) {
  try {
    const where = path.basename(target).startsWith(".friday-") ? path.dirname(target) : target;
    const stat = fs.statSync(where);
    if (stat.isFile()) return stat.size;
    if (stat.isDirectory())
      return require("./electron-module.cjs").load("activity.cjs").dirSize(where);
  } catch {
    /* unmeasurable: the estimate stays */
  }
  return 0;
}

/**
 * Whether a pinned helper row's file is the one FRIDAY last resolved (silero, smart-turn: a source with `resolveId`).
 * `true` / `false` for such a helper, judged by the resolved record's size (helperFits, the rule voiceModelsOnDisk uses);
 * `null` for any other row, whose own size rule applies. The size a helper job carries (`sizeHint`) is a planning number.
 */
function resolvedHelperFits(row) {
  if (row?.kind !== "pinned" || !row.ready) return null;
  const helper = voiceWeights.pinnedJobs().find((item) => item.id === row.id);
  if (!helper?.sources?.some((source) => source?.resolveId)) return null;
  // `ready` is <root>/<dir...>/<file>: the FRIDAY folder is that many levels up.
  let home = row.ready;
  for (let up = 0; up <= helper.dir.length; up += 1) home = path.dirname(home);
  return voiceWeights.helperFits(
    row.ready,
    helper,
    voiceWeights.fileSize,
    voiceWeights.helperRecord(helper, home),
  );
}

function alreadyThere(row) {
  if (!row.ready) return false;
  const sizeOf = voiceWeights.fileSize;
  if (row.kind === "stt") {
    // Present AND the pinned size: a cut-off model.bin is fetched again, not kept (the hash audit is the app's Verify).
    const pin = voicePins.pinForRepo(voiceWeights.STT_REPOS[row.job?.modelId]);
    return voiceWeights.weightsReady(row.ready, fs.existsSync, { pin, sizeOf });
  }
  // A pinned model folder is here when every pinned file is, at its pinned size (the repair and the pin audit run in the app).
  if (row.kind === "voice-model") {
    return voiceWeights
      .voiceModelsOnDisk(path.dirname(path.dirname(row.ready)), fs.existsSync, { sizeOf })
      .some((found) => found.catalogId === row.id);
  }
  if (row.kind === "plan-pin") return planPinThere(row);
  if (row.kind === "data-pin") return dataPinThere(row);
  if (row.kind === "derived-ear")
    return (
      voiceWeights.derivedEarState(row.root, row.id, { exists: fs.existsSync })?.state ===
      "installed"
    );
  // The zip is only the installer: the piece is here when the server it holds is unpacked and installed.
  if (row.kind === "archive") return llamaRuntime.installed(row.root);
  if (row.kind === "chat") {
    try {
      return fs.readdirSync(row.ready).some((name) => name.toLowerCase().endsWith(".gguf"));
    } catch {
      return false;
    }
  }
  if (row.kind === "tts") {
    // The marker is written by this script; the Install Manager and the repair write the pinned folder without it.
    // Every pinned file in place at its pinned size is the same proof here (the downloader checks digests when it runs),
    // and the marker no longer vouches for a file that was cut off afterwards.
    const pin = voiceWeights.TTS_REPO ? voicePins.pinForRepo(voiceWeights.TTS_REPO) : null;
    const dir = path.dirname(row.ready);
    if (fs.existsSync(row.ready)) return !pin || voiceWeights.pinFitsSizes(dir, pin, sizeOf);
    return (
      Boolean(pin) &&
      Object.keys(pin.files).every((name) => fs.existsSync(path.join(dir, ...name.split("/")))) &&
      voiceWeights.pinFitsSizes(dir, pin, sizeOf)
    );
  }
  if (!fs.existsSync(row.ready)) return false;
  // A pinned single file of a known size is checked by length first (cheap) before its digest is read.
  if (row.kind === "pinned") {
    // The size a helper job carries (`sizeHint`) is a planning number, never integrity: a helper that resolves its file from
    // the source (silero, smart-turn) is judged by the size of the file FRIDAY last resolved, the rule voiceModelsOnDisk uses.
    const resolved = resolvedHelperFits(row);
    if (resolved === false) return false;
    if (resolved === null && require("./doctor-probes.cjs").jobSizeProblem(row)) return false;
  }
  // A kept file is reused only when it is the exact bytes a publisher signed off: any digest the job lists counts,
  // so the pinned installer already on disk is kept even after a newer release changed the first source's digest.
  if (!row.job.sources[0]?.sha256) return true;
  const wanted = row.job.sources
    .map((source) => String(source.sha256 || "").toLowerCase())
    .filter(Boolean);
  try {
    return wanted.includes(electronModule.load("model-download.cjs").hashFile(row.ready));
  } catch {
    return false;
  }
}

/** Kinds whose "already here" answer is a size check (or presence) only: they are never worded as verified. */
const SIZE_CHECKED_KINDS = new Set(["stt", "voice-model", "tts", "plan-pin", "data-pin"]);

/**
 * Is this row's folder or file judged against the newest published commit by the downloader (the pin resolver asks
 * once per run, reuse is silent, a moved commit is swapped in)? Pinned Hugging Face repositories, plan pins and
 * the Hugging Face GGUF copy of a chat model; every other row keeps its own check.
 */
function judgedByDownloader(row) {
  return (
    row.kind === "plan-pin" ||
    row.kind === "derived-ear" ||
    row.job.sources.some(
      (source) =>
        source.kind === "hf-gguf" ||
        (source.kind === "hf-repo" && Boolean(voicePins.pinForRepo(source.repo))),
    )
  );
}

/**
 * What a finished model row records for the setup ledger and the inventory: the version (commit or digest) that is on
 * disk, where it is, what this run did (`reuse`, `update`, `install`), the newest it compared with, when and in which
 * run. `newest` is empty when no newest-version check ran for the row (a size-only answer claims no version).
 */
function modelRecord(row, { action, newest = false, env = process.env, now = Date.now() } = {}) {
  let version = "";
  let where = "";
  try {
    if (row.kind === "plan-pin") {
      version = String(voicePins.planPinFor(row.id)?.revision || "");
      where = row.planPin?.dir || "";
    } else if (row.ready) {
      const folder = path.dirname(row.ready);
      version = String(
        voicePins.readMarker(folder)?.revision ||
          voicePins.readMarker(row.ready)?.revision ||
          electronModule.load("pin-resolver.cjs").stampOf(row.id)?.version ||
          "",
      );
      where = fs.statSync(row.ready, { throwIfNoEntry: false })?.isFile() ? row.ready : folder;
    }
  } catch {
    /* a record without a version is still a record */
  }
  return {
    version,
    ...(where ? { path: where } : {}),
    action,
    newest: newest ? version : "",
    checkedAt: new Date(now).toISOString(),
    runId: String(env.FRIDAY_RUN_ID || ""),
  };
}

function printer(log, id, linesOnly = false) {
  // A terminal redraws one live line (size, speed, ETA, connections). A log, or downloads running
  // side by side, print one line each time another ten percent is done, never one per update.
  const tty = !linesOnly && Boolean(process.stdout.isTTY) && log === console.log;
  let last = "";
  let bucket = -1;
  let open = false;
  const said = new Set();
  const report = (event) => {
    // A source that failed and the move to the next one are said once on their own line, so a
    // slow download shows why (the log used to hide a Hugging Face client that gave up).
    const note = String(event?.status || "");
    if (event?.progress == null && /did not finish|source failed|using FRIDAY's own/i.test(note)) {
      if (said.has(note)) return;
      said.add(note);
      if (open) process.stdout.write("\n");
      open = false;
      log(`[FRIDAY] ${id.padEnd(14)} ${note.slice(0, 200)}`);
      return;
    }
    const line = stageToolchain.progressLine(id, event, tty);
    if (!line || line === last) return;
    if (tty) {
      last = line;
      require("./electron-module.cjs").load("activity.cjs").markBoardActive();
      process.stdout.write(line);
      open = true;
      return;
    }
    const step = Math.floor(Math.max(0, Math.min(100, Number(event?.progress))) / 10);
    if (step <= bucket) return;
    bucket = step;
    last = line;
    log(line);
  };
  /** End the redrawn progress line so the next message starts on its own line. */
  report.end = () => {
    if (open) process.stdout.write("\n");
    open = false;
  };
  return report;
}

async function ollamaUp(fetchImpl) {
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const body = await res.json();
    return new Set((body.models || []).map((row) => String(row.name || row.model || "")));
  } catch {
    return null;
  }
}

/**
 * One short real answer from a chat model, so "pulled" also means "loads and answers". The request carries the window the
 * app will use (`numCtx`, the plan's: Ollama loads the model again when a window differs, so a test with the default window
 * would load it twice) and `think: false`; `keepAlive` says how long it stays loaded. A slow first load on a CPU-only PC gets
 * a generous time; a timeout or a refusal is reported, never thrown.
 */
async function ollamaAnswers(tag, fetchImpl, timeoutMs = 240000, options = {}) {
  const numCtx = Number(options.numCtx) > 0 ? Math.round(Number(options.numCtx)) : 0;
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: tag,
        prompt: "Reply with the single word: ready",
        stream: false,
        // Qwen3 is a thinking model: left to think, a short reply budget is spent on the thinking and the
        // answer comes back empty. The check wants an answer, so thinking is off for it.
        think: false,
        options: { num_predict: 32, temperature: 0, ...(numCtx ? { num_ctx: numCtx } : {}) },
        keep_alive: options.keepAlive || "30s",
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // 404 is Ollama saying the model is not installed: nothing to test, which is not a failed answer.
    if (!res.ok)
      return { ok: false, error: `HTTP ${res.status}`, notInstalled: res.status === 404 };
    const body = await res.json();
    if (typeof body?.response !== "string") return { ok: false, error: "no answer field" };
    // A model that only produced thinking is alive and answering; an empty body is not.
    const spoke = body.response.trim().length > 0 || String(body.thinking || "").trim().length > 0;
    return { ok: spoke, error: "empty answer" };
  } catch (err) {
    return {
      ok: false,
      error: String((err && err.message) || err),
      timedOut: err?.name === "TimeoutError" || err?.name === "AbortError",
    };
  }
}

/** The tag as Ollama names it with and without the default `:latest`, so `qwen3.5:2b` and `QWEN3.5:2b:latest` compare equal. */
const sameOllamaTag = (a, b) =>
  String(a || "")
    .toLowerCase()
    .replace(/:latest$/, "") ===
  String(b || "")
    .toLowerCase()
    .replace(/:latest$/, "");

/** The models Ollama holds in memory right now (`/api/ps`); an empty list when it cannot be read. */
async function ollamaResident(fetchImpl) {
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/ps`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return [];
    const body = await res.json();
    return (body.models || []).map((row) => String(row.name || row.model || "")).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Unload every resident model that is not in `keep` (`keep_alive: 0`, Ollama's documented way: memory only, nothing on disk is
 * touched) and wait until Ollama no longer lists them, up to `waitMs`. On a 6 GB card a second model otherwise queues behind
 * the first until it is evicted, and a test prompt "did not answer within 90 s" for a model that was only waiting its turn.
 * Returns the tags it asked to leave. Never throws.
 */
async function unloadResident(keep, fetchImpl, { wait, waitMs = 30_000, stepMs = 500 } = {}) {
  const keepList = [...(keep || [])];
  const pause = wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const others = (list) => list.filter((name) => !keepList.some((tag) => sameOllamaTag(tag, name)));
  const asked = others(await ollamaResident(fetchImpl));
  for (const name of asked) {
    try {
      await fetchImpl(`${OLLAMA_API}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: name, prompt: "", keep_alive: 0, stream: false }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      /* the wait below says whether it left */
    }
  }
  let waited = 0;
  while (asked.length && waited < waitMs) {
    const left = others(await ollamaResident(fetchImpl)).filter((name) =>
      asked.some((tag) => sameOllamaTag(tag, name)),
    );
    if (!left.length) break;
    await pause(stepMs);
    waited += stepMs;
  }
  return asked;
}

/**
 * The window a test prompt of `tag` must carry so the app does not load the model again: the plan's (`numCtx` of the chat
 * model, the small window of the fast twin). 0 when the plan names none (the request then leaves the window to Ollama).
 */
function testWindowOf(chat, tag) {
  const whole = (value) => (Number.isInteger(value) && value > 0 ? value : 0);
  if (!chat || !tag) return 0;
  if (
    chat.fastModel?.tag &&
    sameOllamaTag(chat.fastModel.tag, tag) &&
    !sameOllamaTag(chat.bestModel?.tag, tag)
  )
    return whole(chat.fastModel.numCtx) || whole(chat.voice?.ctx);
  const own = [chat.bestModel, chat.fastModel].find(
    (model) => model?.tag && sameOllamaTag(model.tag, tag),
  );
  return whole(own?.numCtx) || whole(chat.numCtx);
}

/**
 * The speed measured on this PC after the pull (`ollamaSpeed`), recorded in <root>/runtime/chat-speed.json beside the
 * hardware fingerprint of the plan, so the next run plans with it (a model under its floor is not placed again) and the
 * Doctor can read it. Best effort: nothing without a root. `deps.writeSpeed` stands in for the file in tests.
 */
function recordChatSpeed(root, deps, tag, tokPerS, floor) {
  try {
    const entry = { tokPerS: Math.round(tokPerS * 10) / 10, floor: Number(floor) || null };
    if (typeof deps.writeSpeed === "function") return deps.writeSpeed(tag, entry);
    if (!root) return false;
    const file = path.join(root, "runtime", "chat-speed.json");
    let record = { schema: 1, fingerprint: deps.fingerprint || null, measured: {} };
    try {
      const old = JSON.parse(fs.readFileSync(file, "utf8"));
      if (old?.schema === 1 && old.fingerprint === (deps.fingerprint || null))
        record = { ...record, measured: { ...(old.measured || {}) } };
    } catch {
      /* a first record */
    }
    record.measured[String(tag).toLowerCase()] = { ...entry, at: new Date().toISOString() };
    require("./atomic-json.cjs").atomicWriteJson(file, record);
    return true;
  } catch {
    return false;
  }
}

/** The speeds this PC measured (`{ tag: tokPerS }`), only when they were taken on the PC the plan fingerprint names. */
function readChatSpeed(root, fingerprint) {
  try {
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "chat-speed.json"), "utf8"),
    );
    if (record?.schema !== 1 || record.fingerprint !== (fingerprint || null)) return {};
    const out = {};
    for (const [tag, row] of Object.entries(record.measured || {}))
      if (Number(row?.tokPerS) > 0) out[tag.toLowerCase()] = Number(row.tokPerS);
    return out;
  } catch {
    return {};
  }
}

/**
 * The generation speed of a model in tokens per second, from Ollama's own counters (`eval_count` over `eval_duration`) on
 * one short answer. Read after the pull: under the floor of its placement the plan moves one step down (the model is
 * never removed). Null when it cannot be read.
 */
async function ollamaSpeed(tag, fetchImpl, timeoutMs = 120000, options = {}) {
  const numCtx = Number(options.numCtx) > 0 ? Math.round(Number(options.numCtx)) : 0;
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: tag,
        prompt: "Count from one to twenty in words.",
        stream: false,
        think: false,
        options: { num_predict: 48, temperature: 0, ...(numCtx ? { num_ctx: numCtx } : {}) },
        keep_alive: options.keepAlive || "30s",
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const body = await res.json();
    const count = Number(body?.eval_count);
    const nanos = Number(body?.eval_duration);
    if (!(count > 0) || !(nanos > 0)) return null;
    return count / (nanos / 1e9);
  } catch {
    return null;
  }
}

/**
 * A pull that makes no progress for this long is given up, so a registry that cannot be reached
 * (a blocked or broken route to Ollama's storage host) hands over to the GGUF copy in about a
 * minute instead of retrying for many minutes.
 */
const PULL_IDLE_MS = Math.max(15, Number(process.env.FRIDAY_OLLAMA_PULL_IDLE_S) || 60) * 1000;

/** The speed of a pull is read over this long a window of the bytes that really arrived, so a stall reads 0 and a crawl reads its true rate. */
const PULL_SPEED_WINDOW_MS = 25_000;
/** Below this rate (bytes per second) no time left is promised; above 99 hours none is either. */
const PULL_MIN_ETA_BPS = 10_000;
const PULL_MAX_ETA_S = 99 * 3600;

/**
 * Totals across the layers of one pull. Ollama reports each layer (the weights, the template, the licence) with its
 * own `digest`, `total` and `completed`; the bar needs the whole model: bytes done and total, speed, time left.
 * The bar keeps the highest `completed` of each layer (it never steps back when Ollama retries a part), but the speed
 * comes from what `completed` is now, over a sliding window, and starts from the first event (so bytes already on disk
 * from an earlier run are never counted as just arrived). A window with no net growth reads 0 and promises no time left.
 * The total grows as layers appear, so every event says `totalGrows`. `now` is injectable so the speed is testable.
 */
function pullMeter(now = Date.now) {
  const layers = new Map();
  const samples = [];
  let speed = 0; // bytes per second over the window
  let measured = false;
  let held = 0; // bytes that were already there when each layer first appeared
  return (row) => {
    const key = String(row.digest || "layer");
    const prev = layers.get(key) || { total: 0, completed: 0, latest: 0 };
    const completed = Math.max(0, Number(row.completed) || 0);
    // What a layer already held when it was first seen is not this run's download (a resumed pull, a shared layer).
    if (!layers.has(key)) held += Math.min(completed, Number(row.total) || 0);
    layers.set(key, {
      total: Math.max(prev.total, Number(row.total) || 0),
      completed: Math.max(prev.completed, completed),
      latest: completed,
    });
    let total = 0;
    let done = 0;
    let latestDone = 0;
    for (const layer of layers.values()) {
      total += layer.total;
      done += Math.min(layer.completed, layer.total || layer.completed);
      latestDone += Math.min(layer.latest, layer.total || layer.latest);
    }
    const at = now();
    const fetched = Math.max(0, latestDone - held);
    if (!samples.length || at - samples[samples.length - 1].at >= 250)
      samples.push({ at, fetched });
    while (samples.length > 1 && samples[1].at <= at - PULL_SPEED_WINDOW_MS) samples.shift();
    const span = at - samples[0].at;
    if (span >= 500) {
      measured = true;
      speed = Math.max(0, (fetched - samples[0].fetched) / (span / 1000));
    }
    const left = speed >= PULL_MIN_ETA_BPS && total > done ? Math.round((total - done) / speed) : 0;
    return {
      progress: total > 0 ? (done / total) * 100 : 0,
      bytesDone: done,
      bytesTotal: total,
      bytesFetched: Math.max(0, done - held),
      totalGrows: true,
      ...(measured ? { speedMbps: Number((speed / 1e6).toFixed(4)) } : {}),
      ...(left > 0 && left <= PULL_MAX_ETA_S ? { etaSeconds: left } : {}),
    };
  };
}

/**
 * Watches the rate of a pull and says, once, when it crawls: under 1 MB/s for 3 minutes with more than 20 minutes still to
 * go. A calm note, never a failure; said again no sooner than 10 minutes later. Fed every meter event; `now` and `say` are
 * injectable. The rate is the meter's (bytes fetched in this run), so a resumed pull is judged on what it fetched.
 */
function slowPullWatch({
  tag,
  say,
  now = Date.now,
  floorBps = 1e6,
  afterMs = 180_000,
  minLeftS = 1200,
  repeatMs = 600_000,
}) {
  let slowSince = null;
  let saidAt = null;
  return (event) => {
    if (typeof event?.speedMbps !== "number") return;
    const bps = event.speedMbps * 1e6;
    const at = now();
    if (!(bps < floorBps)) {
      slowSince = null;
      return;
    }
    if (slowSince === null) slowSince = at;
    if (at - slowSince < afterMs || (saidAt !== null && at - saidAt < repeatMs)) return;
    const rest = Math.max(0, Number(event.bytesTotal) - Number(event.bytesDone));
    const leftS = bps > 0 ? rest / bps : Infinity;
    if (!(leftS > minLeftS)) return;
    saidAt = at;
    const rate = bps > 0 ? `${(bps / 1e6).toFixed(1)} MB/s` : "no new bytes";
    const time =
      Number.isFinite(leftS) && leftS <= PULL_MAX_ETA_S
        ? ` would take about ${elapsedText(leftS)}`
        : " has no time estimate yet";
    say(
      `[FRIDAY] INFO     ${tag} is arriving at ${rate}; the rest (${sizeLabel(rest)})${time}. A slow line to the registry is the usual cause (VPN, proxy, Wi-Fi, a busy disk or antivirus scanning). The pull goes on and keeps what is on disk; press Ctrl+C and run npm run setup again to continue it, or pull it later from Models.`,
    );
  };
}

/** Stream POST /api/pull and report size, speed and time left; resolves ok when the daemon says success. */
/**
 * The network bytes of one pull, for the run counter (electron/run-bytes.cjs): a layer's `completed` already includes what an
 * earlier ask left in Ollama's `-partial` blob, so only the growth after the first row of each digest is counted. Idle outside a
 * setup run (no FRIDAY_RUN_ID) and when the run record is not reachable.
 *
 * `finish({ id })` records the whole pull as ONE speed sample of the line (electron/net-line.cjs reads it): the bytes it
 * fetched now over the time from its first row to its last growth (Ollama fetches the layers side by side, so a sample per
 * layer would read as a fraction of the line; the hashing after the last byte is not network time). A pull that fetched
 * less than the line reader's smallest sample records none. `add`, `sample` and `now` are injected by the tests.
 */
function pullByteCounter({ env = process.env, add = null, sample = null, now = Date.now } = {}) {
  const seen = new Map();
  let sink = add;
  let sampleSink = sample;
  if (!sink) {
    if (!String(env.FRIDAY_RUN_ID || "").trim() || !String(env.FRIDAY_ROOT || "").trim()) {
      const idle = () => {};
      idle.finish = () => 0;
      return idle;
    }
    try {
      const counted = electronModule.load("run-bytes.cjs");
      const where = { root: env.FRIDAY_ROOT, runId: env.FRIDAY_RUN_ID };
      sink = (bytes) => counted.add("ollama-pull", bytes, where);
      if (!sampleSink) sampleSink = (fields) => counted.sample("ollama-pull", fields, where);
    } catch {
      const idle = () => {};
      idle.finish = () => 0;
      return idle;
    }
  }
  let grown = 0;
  let firstAt = null;
  let lastGrowAt = null;
  const count = (row) => {
    const digest = String(row?.digest || "");
    const done = Number(row?.completed);
    if (!digest || !(done >= 0)) return;
    const at = now();
    if (firstAt === null) firstAt = at;
    const last = seen.get(digest);
    seen.set(digest, done);
    if (last !== undefined && done > last) {
      sink(done - last);
      grown += done - last;
      lastGrowAt = at;
    }
  };
  count.finish = ({ id = "" } = {}) => {
    const seconds = firstAt !== null && lastGrowAt !== null ? (lastGrowAt - firstAt) / 1000 : 0;
    let minBytes = 0;
    try {
      minBytes = Number(electronModule.load("net-line.cjs").tiersConfig().sampleMinBytes) || 0;
    } catch {
      minBytes = 0;
    }
    if (!sampleSink || !(seconds > 0) || grown <= 0 || grown < minBytes) return 0;
    try {
      sampleSink({ id, bytes: grown, seconds });
    } catch {
      return 0;
    }
    return grown;
  };
  return count;
}

async function ollamaPull(tag, { fetchImpl = fetch, onEvent, idleMs = PULL_IDLE_MS } = {}) {
  const meter = pullMeter();
  const countBytes = pullByteCounter();
  const guard = new AbortController();
  let timer = null;
  let idled = false;
  // Ollama is silent while it hashes a finished multi-GB blob ("verifying sha256 digest") and writes the manifest: that
  // is work, not a stall, so the guard waits three times as long after such a status.
  let quietWork = false;
  const rearm = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        idled = true;
        guard.abort();
      },
      quietWork ? idleMs * 3 : idleMs,
    );
  };
  try {
    rearm();
    const res = await fetchImpl(`${OLLAMA_API}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: tag, stream: true }),
      signal: guard.signal,
    });
    if (!res.ok || !res.body) return { ok: false, error: `HTTP ${res.status}` };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let ok = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rearm();
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (!line) continue;
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          continue;
        }
        if (row.error) return { ok: false, error: String(row.error) };
        if (row.status === "success") ok = true;
        quietWork = /verifying|writing manifest/i.test(String(row.status || ""));
        if (row.total > 0 && row.completed >= 0) {
          countBytes(row);
          onEvent?.(meter(row));
        }
      }
      rearm(); // again, now that the status of this chunk says how long a silence may be
    }
    if (ok) {
      // The whole pull is one speed sample of the line (what it fetched now, over its own time).
      countBytes.finish({ id: tag });
      return { ok: true };
    }
    return { ok: false, error: "the pull ended without success" };
  } catch (err) {
    if (idled) return { ok: false, error: `no progress for ${Math.round(idleMs / 1000)}s` };
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** The first .gguf file in a folder, or "" when there is none. */
function firstGguf(dir) {
  try {
    const name = fs.readdirSync(dir).find((entry) => entry.toLowerCase().endsWith(".gguf"));
    return name ? path.join(dir, name) : "";
  } catch {
    return "";
  }
}

/** Status lines from registering a GGUF with Ollama, each said once (the file read repeats a percentage). */
function statusPrinter(log, id) {
  const said = new Set();
  return (event) => {
    const note = String(event?.status || "").replace(/\s+\d+%$/, "");
    if (!note || said.has(note)) return;
    said.add(note);
    log(`[FRIDAY] ${id.padEnd(14)} ${note.slice(0, 200)}`);
  };
}

/**
 * The chat models this PC holds, for the plan: what Ollama lists, and the files llama.cpp can open (`list`, a function: the
 * FRIDAY folder and Ollama's store, electron/chat-files.cjs). One row per tag. Null when neither could be read. Never throws.
 */
function heldModels(ollamaRows, list = null) {
  let files = null;
  try {
    files = typeof list === "function" ? list() : null;
  } catch {
    files = null;
  }
  if (!ollamaRows && !files) return null;
  const rows = [...(ollamaRows || [])];
  const known = new Set(rows.map((row) => row.name.toLowerCase().replace(/:latest$/, "")));
  for (const file of files || []) {
    const key = String(file?.tag || "")
      .toLowerCase()
      .replace(/:latest$/, "");
    if (!key || known.has(key)) continue;
    known.add(key);
    rows.push({ name: file.tag, size: Number(file.bytes) || 0, digest: "" });
  }
  return rows;
}

/** What Ollama holds: `{ name, size }` rows, or null when it does not answer (the plan then treats it as none installed). */
async function ollamaInstalled(fetchImpl) {
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const body = await res.json();
    return (body.models || [])
      .map((row) => ({
        name: String(row.name || row.model || ""),
        size: Number(row.size) || 0,
        digest: String(row.digest || "")
          .replace(/^sha256:/i, "")
          .toLowerCase(),
      }))
      .filter((row) => row.name);
  } catch {
    return null;
  }
}

/**
 * The models Ollama holds on disk, read from its own folder when its server does not answer (a PC where Ollama is installed
 * but not running): `{ name, size, digest }` rows like `ollamaInstalled`, from `<OLLAMA_MODELS or <home>/.ollama/models>/
 * manifests/registry.ollama.ai/<namespace>/<name>/<tag>`. A model counts as held only when every layer blob of its manifest
 * exists in `blobs/` with the size the manifest lists (a half-pulled model is not held). Null when the folder cannot be read
 * (the plan then treats it as none installed); a broken manifest is skipped. The pull step still asks Ollama itself.
 */
function ollamaHeldFromManifests(env = process.env, options = {}) {
  try {
    const configured = String(env?.OLLAMA_MODELS || "").trim();
    const base = configured || path.join(options.homeDir || os.homedir(), ".ollama", "models");
    const registry = path.join(base, "manifests", "registry.ollama.ai");
    const blobs = path.join(base, "blobs");
    const dirs = (folder) =>
      fs
        .readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    const rows = [];
    for (const ns of dirs(registry)) {
      for (const name of dirs(path.join(registry, ns))) {
        const folder = path.join(registry, ns, name);
        let tags = [];
        try {
          tags = fs
            .readdirSync(folder, { withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name);
        } catch {
          continue;
        }
        for (const tag of tags) {
          try {
            const raw = fs.readFileSync(path.join(folder, tag));
            const manifest = JSON.parse(raw.toString("utf8"));
            const layers = [
              manifest.config,
              ...(Array.isArray(manifest.layers) ? manifest.layers : []),
            ]
              .filter((layer) => layer && layer.digest)
              .map((layer) => ({ digest: String(layer.digest), size: Number(layer.size) || 0 }));
            if (!layers.length) continue;
            const complete = layers.every((layer) => {
              if (!/^sha256:[0-9a-f]{64}$/i.test(layer.digest)) return false;
              try {
                return (
                  fs.statSync(path.join(blobs, layer.digest.replace(":", "-"))).size === layer.size
                );
              } catch {
                return false;
              }
            });
            if (!complete) continue;
            const seen = new Set();
            const size = (Array.isArray(manifest.layers) ? manifest.layers : []).reduce(
              (sum, layer) => {
                const key = String(layer?.digest || "");
                if (!key || seen.has(key)) return sum;
                seen.add(key);
                return sum + (Number(layer.size) || 0);
              },
              0,
            );
            rows.push({
              name: `${ns === "library" ? "" : `${ns}/`}${name}:${tag}`,
              size,
              digest: require("node:crypto").createHash("sha256").update(raw).digest("hex"),
            });
          } catch {
            /* a broken or unreadable manifest is not a held model */
          }
        }
      }
    }
    return rows;
  } catch {
    return null;
  }
}

/**
 * Whether the registry holds a newer build of a model Ollama already has: the digest of the registry's manifest for the tag
 * (the resolver's `ollama-model` kind) against the digest Ollama lists for its local copy. `{ state, notice }`: `same`
 * (nothing to pull), `changed` (pull it: the tag moved), `unknown` (the registry or the local digest could not be read, or
 * the tag is not a registry tag: the copy on this PC is kept, said once). Never throws. `deps.registry(tag)` is the
 * resolver's answer (a test hands its own), `deps.digests` the local digests by name.
 */
async function registryState(tag, localDigest, deps = {}) {
  if (!/^[a-z0-9][a-z0-9._-]*:[\w.-]+$/i.test(tag) || !/^[0-9a-f]{64}$/.test(localDigest || ""))
    return { state: "unknown", notice: null };
  try {
    const friday = electronModule.load("friday-core.cjs");
    const got = await (deps.registry
      ? deps.registry(tag)
      : electronModule.load("pin-resolver.cjs").resolve(friday.ollamaSpec(tag), {
          ...(deps.resolverRoot ? { root: deps.resolverRoot } : {}),
        }));
    const remote = String(got?.version || "").toLowerCase();
    if (!got?.ok || !/^[0-9a-f]{64}$/.test(remote))
      return {
        state: "unknown",
        notice: `${tag}: the registry was not reachable; the copy on this PC is kept`,
      };
    return remote === localDigest
      ? { state: "same", notice: null }
      : { state: "changed", notice: null };
  } catch {
    return {
      state: "unknown",
      notice: `${tag}: the registry was not reachable; the copy on this PC is kept`,
    };
  }
}

/**
 * Qwen3.5 thinks by default; FRIDAY asks Ollama for `think: false` in chat and voice (`ollamaSettings.think` of
 * config/chat-tiers.json, and the plan's own settings when they carry it). True when thinking is off for these models.
 */
function thinkingOff(chat) {
  if (chat?.settings?.think === false) return true;
  try {
    return setupPlan.loadTiers({})?.ollamaSettings?.think === false;
  } catch {
    return false;
  }
}

/**
 * The Ollama chat models of a plan that pulls: the light and fast one first, then the best this PC carries (`fastModel`
 * and `bestModel`, one entry when they are the same tag), then the plan's own tier when it is neither. A plan without the
 * pair (an older one) pulls its tier alone, as before.
 */
function chatPullPlan(chat) {
  if (!chat || chat.action !== "pull" || !chat.tag) return [];
  const out = [];
  const pinOf = (pin, tag) => (pin && (pin.ollamaTag || tag) === tag ? { pin } : {});
  const add = (model, role, pin) => {
    if (!model || typeof model.tag !== "string" || !model.tag) return;
    const seen = out.find((item) => item.tag === model.tag);
    if (seen) {
      seen.role = "fast and best chat model for this PC";
      if (!seen.pin && pin) seen.pin = pin;
      return;
    }
    out.push({ tag: model.tag, role, sizeGb: model.sizeGb, ...pinOf(pin, model.tag) });
  };
  add(chat.fastModel, "fast chat model", chat.fastPin);
  add(chat.bestModel, "best chat model for this PC", chat.bestPin);
  if (!out.some((item) => item.tag === chat.tag))
    out.push({ tag: chat.tag, role: "chat model for this PC", sizeGb: chat.needs?.downloadGb });
  return out;
}

/**
 * The fast and the best chat model of a `keep` plan, beside the model in use: each one goes through the same registry
 * "tag moved?" check and the same test prompt as the model in use. The fast model also answers by voice, so a fast model
 * that is not in Ollama is pulled again; the best model is checked only when it is installed (a `keep` plan already holds
 * a model at least as good, so it is never pulled for it, and a plan that did not record what Ollama holds checks only the
 * fast model). A plan without the pair adds nothing.
 */
function keptPairTargets(chat, inUse, say) {
  const there = Array.isArray(chat.installedTags)
    ? new Set(chat.installedTags.map((tag) => String(tag).toLowerCase()))
    : null;
  // null: the plan did not record what Ollama holds (an older plan); the pull loop reads Ollama itself.
  const has = (tag) => (there ? there.has(String(tag).toLowerCase()) : null);
  const out = [];
  const add = (model, role, pin, pullWhenMissing) => {
    if (!model || typeof model.tag !== "string" || !model.tag || model.tag === inUse) return;
    const seen = out.find((item) => item.tag === model.tag);
    if (seen) {
      seen.role = "fast and best chat model for this PC";
      if (!seen.pin && pin && (pin.ollamaTag || model.tag) === model.tag) seen.pin = pin;
      return;
    }
    const installed = has(model.tag);
    if (installed !== true && !pullWhenMissing) return;
    if (installed === true)
      say(
        "ok",
        `${model.tag} is already installed (${role}); the registry decides whether its tag moved`,
      );
    else if (installed === false)
      say(
        "INFO",
        `${model.tag} (${role}) is not in Ollama; it is pulled beside ${inUse}, and nothing is deleted`,
      );
    else
      say(
        "INFO",
        `${model.tag} (${role}) is checked against what Ollama holds; nothing is deleted`,
      );
    out.push({
      tag: model.tag,
      role,
      sizeGb: model.sizeGb,
      ...(pin && (pin.ollamaTag || model.tag) === model.tag ? { pin } : {}),
    });
  };
  add(chat.fastModel, "fast chat model", chat.fastPin, true);
  add(chat.bestModel, "best chat model for this PC", chat.bestPin, false);
  return out;
}

/**
 * The chat step of this PC's plan as the models to pull: `pull` is the fast and the best model of this PC (an older
 * installed model stays on disk, never deleted); `keep` leaves the installed model in use (never deleted, never pulled
 * over); `defer` and `none` are a note, not a failure. The recorded Ollama settings are printed as data: FRIDAY applies them when it starts or calls Ollama.
 */
function chatTargets(chat, log, rows) {
  const say = (kind, line) => log(`[FRIDAY] ${kind.padEnd(8)} ${line}`);
  const inUse = chat.use || chat.tag || "";
  if (chat.settings && (chat.tag || chat.use)) {
    const o = chat.settings.options || {};
    // The window FRIDAY really sends is the plan's (what this PC's memory carries, electron/models.cjs ollamaNumCtx), the
    // same number the plan table prints as "Chat context"; the recorded config default is only the fallback.
    const planned = [chat.bestModel, chat.fastModel, chat].find(
      (m) => m && m.tag === inUse && Number(m.numCtx) > 0,
    )?.numCtx;
    say(
      "INFO",
      `Ollama settings for ${inUse}: context ${planned ?? o.num_ctx ?? "default"}, keep loaded ${chat.settings.keep_alive || "default"}${thinkingOff(chat) ? ", thinking off" : ""} (recorded as data; FRIDAY applies them when it starts or calls Ollama, never to your own setup)`,
    );
  }
  if (chat.action === "pull" && chat.tag) {
    // An older model that is installed and still works stays on disk: the better model that fits is pulled beside it.
    if (chat.installed && chat.installed !== chat.tag)
      say(
        "INFO",
        `${chat.installed} stays on disk (never deleted); ${chat.tag} is pulled and becomes the chat model`,
      );
    return chatPullPlan(chat);
  }
  if (chat.action === "keep") {
    // The installed model IS the tag this PC picks (its fast or best chat model): the registry is asked once, through
    // the pull list below, whether that tag moved; a moved tag is pulled, an unchanged one is left alone.
    const picked = [chat.fastModel, chat.bestModel, chat].find(
      (model) => model && model.tag && model.tag === inUse,
    );
    const out = [];
    // The fast model of the pair is pulled when Ollama may lack it: the kept-model line then does not say nothing is pulled.
    const known = Array.isArray(chat.installedTags)
      ? new Set(chat.installedTags.map((tag) => String(tag).toLowerCase()))
      : null;
    const fastTag = typeof chat.fastModel?.tag === "string" ? chat.fastModel.tag : "";
    const pairMayPull =
      Boolean(fastTag) && fastTag !== inUse && !(known && known.has(fastTag.toLowerCase()));
    if (picked) {
      say(
        "ok",
        `${inUse} is already installed and stays the chat model; the registry decides whether its tag moved, and nothing is deleted`,
      );
      const pin =
        chat.fastModel?.tag === inUse
          ? chat.fastPin
          : chat.bestModel?.tag === inUse
            ? chat.bestPin
            : null;
      out.push({
        tag: inUse,
        role: "chat model for this PC",
        sizeGb: picked.sizeGb ?? chat.needs?.downloadGb,
        ...(pin && (pin.ollamaTag || inUse) === inUse ? { pin } : {}),
      });
    } else {
      say(
        "ok",
        pairMayPull
          ? `${inUse} is already installed and stays the chat model; it is not pulled over, and nothing is deleted`
          : `${inUse} is already installed and stays the chat model; nothing is pulled or deleted`,
      );
      rows.push({ id: inUse, ok: true, downloaded: false, kept: true });
    }
    return [...out, ...keptPairTargets(chat, inUse, say)];
  }
  if (chat.action === "defer") {
    say(
      "INFO",
      `chat model ${chat.tag || ""} is not pulled now: ${chat.deferReason || chat.reason}; setup goes on and the Doctor pulls it later`,
    );
    rows.push({
      id: chat.tag || "chat-model",
      ok: true,
      downloaded: false,
      deferred: true,
      reason: chat.deferReason || chat.reason || "waiting for a better moment",
    });
    return [];
  }
  say("INFO", `no chat model is planned for this PC: ${chat.reason || "nothing fits"}`);
  return [];
}

/**
 * Free space, in GB, of the drive Ollama writes its models to (`ollamaStoreDir`: OLLAMA_MODELS, else the user profile,
 * which is not the FRIDAY folder's drive), read at the nearest folder that exists. FRIDAY_OLLAMA_FREE_GB overrides the
 * reading. Null when it cannot be read (a gate then has no number and does not block). `statfs` and `exists` are injectable.
 */
function ollamaStoreFreeGb(
  env = process.env,
  home = os.homedir(),
  statfs = (where) => fs.statfsSync(where),
  exists = fs.existsSync,
) {
  const forced = Number(String(env.FRIDAY_OLLAMA_FREE_GB ?? "").trim());
  if (String(env.FRIDAY_OLLAMA_FREE_GB ?? "").trim() && Number.isFinite(forced) && forced >= 0)
    return forced;
  try {
    let where = ollamaStoreDir(env, home);
    while (where && !exists(where) && path.dirname(where) !== where) where = path.dirname(where);
    const stat = statfs(where);
    const free = (Number(stat.bavail) * Number(stat.bsize)) / 1e9;
    return Number.isFinite(free) ? free : null;
  } catch {
    return null;
  }
}

/** Ollama's own copy of a pulled name under the tag FRIDAY routes to (`/api/copy`; the layers are shared, not duplicated). */
async function ollamaCopy(source, destination, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/copy`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source, destination }),
      signal: AbortSignal.timeout(30000),
    });
    return res.ok ? { ok: true } : { ok: false, error: `copy answered ${res.status}` };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

/**
 * The official Ollama build of a model names its prompt renderer, output parser and sampling values in the registry
 * manifest. A GGUF that reaches Ollama another way (hf.co, modelscope.cn, a direct file) gets the same three fields, or it
 * answers differently from the registry copy. Families FRIDAY has read are in config/chat-tiers.json `ollamaFamilies`.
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

function chatFamilyTable() {
  try {
    return electronModule.load("resource-paths.cjs").readConfigJson("chat-tiers.json", null).value
      ?.ollamaFamilies;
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
 * Name a pulled copy under FRIDAY's tag with the family's official config (`/api/create` from the pulled name; the layers
 * are shared, not duplicated). A server that refuses it still gets the plain copy, so the model is never left unnamed.
 */
async function ollamaCreateFrom(source, destination, config, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: destination,
        from: source,
        ...(config?.renderer ? { renderer: config.renderer } : {}),
        ...(config?.parser ? { parser: config.parser } : {}),
        ...(config?.parameters ? { parameters: config.parameters } : {}),
        stream: false,
      }),
      signal: AbortSignal.timeout(60000),
    });
    if (res.ok) return { ok: true };
  } catch {
    /* the plain copy below names it */
  }
  return ollamaCopy(source, destination, fetchImpl);
}

/** Where Ollama keeps its manifests: `OLLAMA_MODELS`, else `<home>/.ollama/models`. */
function ollamaStoreDir(env = process.env, home = os.homedir()) {
  const set = String(env.OLLAMA_MODELS || "").trim();
  return set || path.join(home, ".ollama", "models");
}

/**
 * The layer digests (bare hex) of a pulled model name, read from Ollama's own manifest file
 * (`<store>/manifests/<host>/<namespace>/<model>/<tag>`; the name is matched without regard to case). `{ model, projector }`
 * (each "" when that layer is absent), or null when there is no readable manifest. Never throws.
 */
function ollamaLayerDigests(ref, { store = ollamaStoreDir(), fsImpl = fs } = {}) {
  try {
    const colon = String(ref).lastIndexOf(":");
    const slash = String(ref).lastIndexOf("/");
    const name = colon > slash ? String(ref).slice(0, colon) : String(ref);
    const tag = colon > slash ? String(ref).slice(colon + 1) : "latest";
    let dir = path.join(store, "manifests");
    for (const segment of [...name.split("/").filter(Boolean), tag]) {
      const hit = fsImpl
        .readdirSync(dir)
        .find((entry) => entry.toLowerCase() === segment.toLowerCase());
      if (!hit) return null;
      dir = path.join(dir, hit);
    }
    const layers = JSON.parse(fsImpl.readFileSync(dir, "utf8")).layers;
    const digestOf = (kind) => {
      const layer = (Array.isArray(layers) ? layers : []).find(
        (row) => row?.mediaType === `application/vnd.ollama.image.${kind}`,
      );
      return String(layer?.digest || "")
        .replace(/^sha256:/i, "")
        .toLowerCase();
    };
    return { model: digestOf("model"), projector: digestOf("projector") };
  } catch {
    return null;
  }
}

/** Removes a pulled name from Ollama (`/api/delete`), so an unverified copy is never kept. Never throws. */
async function ollamaDelete(model, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/delete`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(30000),
    });
    return res.ok ? { ok: true } : { ok: false, error: `delete answered ${res.status}` };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

/**
 * A model pulled from a mirror (hf.co, modelscope.cn) by its name is only trusted when the model layer Ollama stored has the
 * SHA-256 of the pin's GGUF (and the projector layer, when there is one, the pin's mmproj). Without a pinned digest, a
 * manifest that cannot be read, or a different digest, it is `{ ok: false }`. Pure but for the manifest read (`deps.layers`).
 */
function checkPulledDigest(ref, pin, deps = {}) {
  const want = String(pin?.gguf?.sha256 || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want))
    return { ok: false, error: "no pinned digest to check the pull against" };
  const got = (deps.layers || ollamaLayerDigests)(ref);
  if (!got) return { ok: false, error: "the pulled model's manifest could not be read" };
  if (got.model !== want)
    return {
      ok: false,
      error: `the pulled model file is not the pinned one (${got.model.slice(0, 12) || "none"})`,
    };
  const wantProjector = String(pin?.mmproj?.sha256 || "").toLowerCase();
  if (wantProjector && got.projector && got.projector !== wantProjector)
    return {
      ok: false,
      error: `the pulled projector file is not the pinned one (${got.projector.slice(0, 12)})`,
    };
  return { ok: true };
}

/**
 * The ordered ways to one chat model (the pin's `sources` of config/chat-tiers.json): the Ollama tag, then `hf.co/<repo>:<quant>`,
 * then `modelscope.cn/<repo>:<quant>`, then the direct GGUF. The one probe at the start (`probe`) may move a slow or
 * unreachable host to the end; nothing is dropped. A model with no pin has the tag alone. `filesFirst` is the order of a PC
 * whose llama.cpp serves the chat models: the direct GGUF, then the others. Pure.
 */
function chatSourceOrder(pin, probe = null, { filesFirst = false, filesOnly = false } = {}) {
  const list = Array.isArray(pin?.sources) ? pin.sources.filter((source) => source?.kind) : [];
  if (filesFirst && pin?.gguf?.file) {
    // llama.cpp, the main runner, opens the publisher's own file: it comes first, and Ollama's registry is the second road.
    // Without an Ollama that answers there is no second road (`filesOnly`).
    const direct = list.find((source) => source.kind === "gguf") || {
      kind: "gguf",
      ref: pin.gguf.repo,
    };
    if (filesOnly) return [direct];
    return [
      direct,
      ...chatSourceOrder({ ...pin, sources: list.filter((source) => source !== direct) }, probe),
    ];
  }
  if (!list.length) return [{ kind: "ollama-registry", ref: pin?.ollamaTag || "" }];
  const hostOfKind = {
    "ollama-registry": ["registry.ollama.ai", "official"],
    "ollama-hf": ["huggingface.co", "official"],
    "ollama-modelscope": ["modelscope.cn", "mirror"],
    gguf: ["huggingface.co", "official"],
  };
  const wrapped = list.map((source) => ({
    source,
    host: (hostOfKind[source.kind] || ["", "mirror"])[0],
    kind: (hostOfKind[source.kind] || ["", "mirror"])[1],
  }));
  if (!probe) return list;
  const ordered = netProbe.orderSources(wrapped, probe).map((item) => item.source);
  // The direct GGUF is the last road, whatever the probe says.
  return [
    ...ordered.filter((source) => source.kind !== "gguf"),
    ...ordered.filter((source) => source.kind === "gguf"),
  ];
}

/** `(repo, file) => Promise<Resolved>`: the newest commit's record of one Hugging Face file (`deps.resolveFile` in tests). */
function fileResolver(root, deps = {}) {
  if (deps.resolveFile) return deps.resolveFile;
  const friday = electronModule.load("friday-core.cjs");
  return (repo, file) =>
    electronModule.load("pin-resolver.cjs").resolve(friday.hfSpec(repo, file), { root });
}

/** The chat pin with the SHA-256 of each file read from the source now (the one a mirror's layer is compared with). */
async function pinWithDigests(pin, root, deps = {}) {
  if (!pin?.gguf?.repo || !pin.gguf.file) return pin;
  const resolveFile = fileResolver(root, deps);
  const digestOf = async (file, fallback) => {
    try {
      const got = await resolveFile(pin.gguf.repo, file);
      return /^[0-9a-f]{64}$/i.test(String(got?.sha256 || "")) ? String(got.sha256) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    ...pin,
    gguf: { ...pin.gguf, sha256: await digestOf(pin.gguf.file, pin.gguf.sha256) },
    ...(pin.mmproj?.file
      ? { mmproj: { ...pin.mmproj, sha256: await digestOf(pin.mmproj.file, pin.mmproj.sha256) } }
      : {}),
  };
}

/**
 * After a chat model resolved: read its GGUF header by range from the resolved URL and record the cache and layer facts
 * (runtime/gguf-facts.json) the ModelSpec rows use. Best effort and never throws; a run with injected pulls does not read.
 */
async function recordGgufFacts(model, root, deps = {}) {
  try {
    const gguf = model.pin?.gguf;
    if (!root || !gguf?.repo || !gguf.file) return null;
    if (deps.pull && !deps.recordGgufFacts) return null;
    const got = await fileResolver(root, deps)(gguf.repo, gguf.file);
    if (!got?.url) return null;
    const record = deps.recordGgufFacts || electronModule.load("gguf-header.cjs").recordFactsFor;
    return await record(root, model.tag, model.pin, got);
  } catch {
    return null;
  }
}

/** The command that fetches the chat models of this PC's plan again (the rows, the notices and the Doctor name it). */
const CHAT_FILES_REPAIR = "node scripts/prefetch-models.cjs --phase ollama-models";

/** electron/chat-files.cjs: which file a chat tag is, and where FRIDAY keeps the ones she fetched. */
const chatFilesOf = (deps = {}) => deps.chatFiles || electronModule.load("chat-files.cjs");

/**
 * The pin of a chat model with its vision part: a row of the tier table may leave out the part another row of the same tag
 * lists, and one tag is one set of files.
 */
function wholePin(model, deps = {}) {
  const pin = model.pin || null;
  if (pin?.gguf?.file && pin.mmproj?.file) return pin;
  try {
    const known = chatFilesOf(deps).pinOf(model.tag);
    if (!known?.gguf?.file) return pin;
    if (!pin?.gguf?.file) return { ...(pin || { ollamaTag: model.tag }), ...known };
    return pin.gguf.file === known.gguf.file && known.mmproj?.file
      ? { ...pin, mmproj: known.mmproj }
      : pin;
  } catch {
    return pin;
  }
}

/**
 * The files of a chat model (the GGUF and its vision part) through the one downloader into `<root>/models/chat/<tag>/`.
 * The newest commit, size and SHA-256 of each file are read from the publisher first; a file that is here and is that very
 * file is kept (`vouched`, the record of an earlier run, saves the reading of gigabytes). Resolves
 * `{ ok, bytes, dir, parts: [{ name, size, sha256, commit }], kept }`, or `{ ok: false, error }`.
 */
async function fetchChatParts(
  model,
  { root, deps = {}, probe = null, onPayload = () => {}, log = console.log, vouched = null },
) {
  const gguf = model.pin?.gguf;
  if (!root || !gguf?.repo || !gguf.file)
    return { ok: false, error: "no GGUF named for this model" };
  const dir = chatFilesOf(deps).folderOf(root, model.tag);
  const settled = [];
  const fetchFile = fetchFileOf(deps);
  const friday = electronModule.load("friday-core.cjs");
  const resolveFile = fileResolver(root, deps);
  let bytes = 0;
  // One bar for the whole model: the parts that arrived, plus the one in flight, over what all of them weigh.
  const whole = [gguf, model.pin.mmproj].reduce(
    (sum, file) => sum + (Number(file?.bytes ?? file?.sizeHint) || 0),
    0,
  );
  const ofWhole = (payload) =>
    onPayload({
      ...payload,
      done: bytes + (Number(payload?.done) || 0),
      total: Math.max(whole, bytes + (Number(payload?.total) || 0)),
    });
  const parts = [
    { name: gguf.file, repo: gguf.repo },
    ...(model.pin.mmproj?.file
      ? [{ name: model.pin.mmproj.file, repo: model.pin.mmproj.repo || gguf.repo }]
      : []),
  ];
  for (const part of parts) {
    const target = path.join(dir, part.name);
    const repo = part.repo || gguf.repo;
    // The newest commit of the repository and this file's own digest and size, read now (the model's choice stays in config).
    let got = null;
    try {
      got = await resolveFile(repo, part.name);
    } catch (err) {
      got = { ok: false, reason: String((err && err.message) || err) };
    }
    const sha256 = String(got?.sha256 || "").toLowerCase();
    const size = Number(got?.size) || 0;
    if (!got?.ok || !/^[0-9a-f]{64}$/.test(sha256) || size <= 0 || !got.version) {
      // The engine-compat guard: a newest commit that no longer lists the file (or gives it no digest) changes nothing.
      let held = 0;
      try {
        held = fs.statSync(target).size;
      } catch {
        held = 0;
      }
      const why = /has no file|no such file|lists no file/i.test(String(got?.reason || ""))
        ? `the newest commit of ${repo} lacks ${part.name}`
        : `${part.name} could not be resolved (${String(got?.reason || "no digest").slice(0, 80)})`;
      if (held > 0) {
        log(`[FRIDAY] KEPT     ${model.tag}: ${why}; the copy on this PC stays`);
        const known = vouched?.get(part.name);
        settled.push({
          name: part.name,
          size: held,
          sha256: known?.size === held ? known.sha256 || "" : "",
          commit: known?.commit || "",
        });
        continue;
      }
      return { ok: false, error: why };
    }
    friday.refreshResolved();
    settled.push({ name: part.name, size, sha256, commit: String(got.version) });
    let present = false;
    try {
      present = fs.statSync(target).size === size;
    } catch {
      /* not there yet */
    }
    if (present) {
      // A file at the resolved size is kept only when its SHA-256 is the one the source lists: anything else is removed and fetched again.
      const known = vouched?.get(part.name);
      if (known && known.size === size && known.sha256 === sha256) continue;
      let same = false;
      try {
        same = String((deps.hashFile || hashFile)(target)).toLowerCase() === sha256;
      } catch {
        /* unreadable: fetched again */
      }
      if (same) continue;
      log(
        `[FRIDAY] NOTE     ${model.tag}: ${part.name} on disk is not the published file; fetching it again`,
      );
      try {
        fs.rmSync(target, { force: true });
      } catch {
        /* the downloader replaces it */
      }
    }
    const fetched = await fetchFile({
      id: model.tag,
      sources: hfFileChain(hfFileSources({ repo, commit: got.version, file: part.name }), {
        probe,
      }),
      sha256,
      bytes: size,
      destDir: dir,
      fileName: part.name,
      onProgress: ofWhole,
    });
    if (!fetched?.ok)
      return { ok: false, error: `${part.name}: ${fetched?.error || "download failed"}` };
    bytes += Number(fetched.bytes) || size;
    try {
      (deps.recordInstall || electronModule.load("pin-resolver.cjs").recordInstall)(
        friday.hfId(repo, part.name),
        {
          version: got.version,
          sha256,
          path: target,
          url: got.url || "",
          digestSource: got.digestSource || "official",
        },
        { root },
      );
    } catch {
      /* the record is a convenience */
    }
  }
  return { ok: true, bytes, dir, parts: settled, kept: bytes === 0 };
}

/**
 * A chat model as a file of llama.cpp, the main runner: its parts in models/chat with the record electron/chat-files.cjs
 * reads. `kept` says that everything was here and is still the newest published file. Never throws.
 */
async function ensureChatFile(model, options) {
  const { root, deps = {} } = options;
  try {
    const files = chatFilesOf(deps);
    const whole = { ...model, pin: wholePin(model, deps) };
    const dir = files.folderOf(root, model.tag);
    let before = null;
    try {
      before = JSON.parse(fs.readFileSync(path.join(dir, files.RECORD), "utf8"));
    } catch {
      /* the first fetch of this model */
    }
    const vouched = new Map(
      [before, before?.mmproj]
        .filter((row) => row?.file)
        .map((row) => [
          row.file,
          { size: Number(row.size), sha256: row.sha256, commit: row.commit },
        ]),
    );
    const got = await fetchChatParts(whole, { ...options, vouched });
    if (!got.ok) return got;
    const [main, vision] = got.parts;
    const entry = (part) => ({
      file: part.name,
      size: part.size,
      ...(part.sha256 ? { sha256: part.sha256 } : {}),
      ...(part.commit ? { commit: part.commit } : {}),
    });
    const row = files.writeRecord(root, model.tag, {
      repo: whole.pin.gguf.repo,
      ...entry(main),
      ...(vision ? { mmproj: entry(vision) } : {}),
      ...(before?.draft ? { draft: before.draft } : {}),
      kind: "chat",
      ...(whole.pin.quant ? { quant: whole.pin.quant } : {}),
    });
    if (!row) return { ok: false, error: `the record of the model could not be written in ${dir}` };
    // The publisher renamed the file: the older one of this folder is hers, and nothing names it any more.
    const named = new Set([row.model, row.mmproj, row.draft].filter(Boolean));
    for (const name of fs.readdirSync(dir)) {
      const other = path.join(dir, name);
      if (/\.gguf$/i.test(name) && !named.has(other)) fs.rmSync(other, { force: true });
    }
    return { ok: true, bytes: got.bytes, kept: got.kept, file: row, source: "official GGUF file" };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

/**
 * The GGUF of a chat model (and its vision part when the pin names one), handed to Ollama under the tag: the last road of a
 * PC without llama.cpp. A file in place at its size is kept until Ollama holds the model.
 */
async function fetchChatGguf(model, options) {
  const { fetchImpl, deps = {}, log = console.log } = options;
  const got = await fetchChatParts(model, options);
  if (!got.ok) return got;
  const { dir, bytes } = got;
  const gguf = model.pin.gguf;
  // The projector goes up with the model as one layer set, and the loose copies are removed once Ollama lists the tag
  // (registerGguf checks that itself): the model must not stay on disk twice.
  const family = await (deps.familyConfig || officialFamilyConfig)(model.tag, { fetchImpl });
  const registered = await (deps.register || registerGguf)(
    model.tag,
    path.join(dir, gguf.file),
    statusPrinter(log, model.tag),
    undefined,
    {
      removeSource: true,
      ...(model.pin.mmproj?.file ? { mmproj: path.join(dir, model.pin.mmproj.file) } : {}),
      ...(family || {}),
    },
  );
  if (!registered.ok)
    return { ok: false, error: `registering the GGUF failed: ${registered.error}` };
  return { ok: true, bytes, source: "GGUF file" };
}

/**
 * How long a pull may be silent before it is given up, by this PC's line (the tier's own silence window, doubled: a registry
 * answers in bursts, and Ollama keeps what it has, so the next ask resumes). The owner's FRIDAY_OLLAMA_PULL_IDLE_S wins.
 */
function pullIdleMs(line, env = process.env) {
  if (Number(env.FRIDAY_OLLAMA_PULL_IDLE_S) > 0) return PULL_IDLE_MS;
  return Math.max(PULL_IDLE_MS, (Number(line?.stallMs) || 0) * 2);
}

/** Does a failed pull look like a dropped line (worth asking the same registry again) rather than a refusal? */
function pullIsTransient(error) {
  const text = String(error || "");
  if (
    /newer version of ollama|manifest .*(?:unknown|not found)|file does not exist|not found|invalid|unauthorized|forbidden|digest mismatch|no space|disk full/i.test(
      text,
    )
  )
    return false;
  return (
    looksTransient(text) ||
    /no progress|fetch failed|terminated|aborted|ended without success|unexpected eof|\bEOF\b|connection|\bHTTP 5\d\d\b/i.test(
      text,
    )
  );
}

/**
 * One registry (or mirror) asked again before another road is tried: Ollama resumes a partly pulled layer from its own
 * `-partial` blob, so a second and third ask of the SAME source costs nothing already fetched, while a GGUF or a mirror starts
 * from byte 0. Three asks with 15 s and 45 s between them. Returns the last result; never throws.
 */
async function pullSameSource(
  pull,
  ref,
  { fetchImpl, onEvent, idleMs, log, tag, label, wait, attempts = 3, pauses = [15_000, 45_000] },
) {
  let res = { ok: false, error: "not asked" };
  for (let n = 1; n <= attempts; n += 1) {
    try {
      res = await pull(ref, { fetchImpl, onEvent, ...(idleMs ? { idleMs } : {}) });
    } catch (err) {
      res = { ok: false, error: String((err && err.message) || err) };
    }
    if (res && res.ok) return res;
    if (n >= attempts || !pullIsTransient(res?.error)) break;
    const ms = pauses[Math.min(n, pauses.length) - 1];
    log(
      `[FRIDAY] NOTE     ${tag}: ${label} stopped (${String(res?.error || "failed").slice(0, 100)}); Ollama keeps the layers it has, so the same source is asked again in ${Math.round(ms / 1000)} s (try ${n + 1} of ${attempts})`,
    );
    await wait(ms);
  }
  return res;
}

/**
 * Pull one chat model down the chain: the Ollama tag first, then the ordered `sources` of its pin (hf.co, modelscope, the
 * direct GGUF with its SHA-256). With `filesFirst` (llama.cpp serves the chat models) the publisher's GGUF comes first and
 * stays a file. A source that fails is said once, with the next one named. Resolves
 * `{ ok, bytes?, source?, error?, tried }`; never throws.
 */
async function pullChatModel(
  model,
  {
    root,
    fetchImpl,
    deps = {},
    log = console.log,
    onEvent,
    onPayload,
    probe = deps.probe,
    filesFirst = false,
    filesOnly = false,
  },
) {
  const pull = deps.pull || ollamaPull;
  const order = chatSourceOrder(filesFirst ? wholePin(model, deps) : model.pin, probe, {
    filesFirst,
    filesOnly,
  });
  const tried = [];
  const idleMs = pullIdleMs(deps.line || fetchLine(root, deps.env || process.env), deps.env);
  // A caller that hands in its own pull (a test) does not wait the real pauses.
  const wait =
    deps.wait ||
    (deps.pull ? async () => {} : (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const again = (ref, label) =>
    pullSameSource(pull, ref, { fetchImpl, onEvent, idleMs, log, tag: model.tag, label, wait });
  for (let at = 0; at < order.length; at += 1) {
    const source = order[at];
    let res;
    try {
      if (source.kind === "gguf") {
        res = await (filesFirst ? ensureChatFile : fetchChatGguf)(model, {
          root,
          fetchImpl,
          deps,
          probe,
          onPayload,
          log,
        });
      } else if (source.kind === "ollama-registry") {
        res = await again(model.tag, "the Ollama registry");
      } else {
        res = await again(source.ref, source.kind);
        if (res.ok) {
          // A mirror's file is checked against the pinned digest BEFORE it gets the official tag; a different one is deleted.
          const checked = checkPulledDigest(
            source.ref,
            await pinWithDigests(model.pin, root, deps),
            deps,
          );
          if (!checked.ok) {
            await (deps.remove || ollamaDelete)(source.ref, fetchImpl);
            res = { ok: false, error: checked.error };
          }
        }
        if (res.ok) {
          const config = await (deps.familyConfig || officialFamilyConfig)(model.tag, {
            fetchImpl,
          });
          const copied = config
            ? await (deps.create || ollamaCreateFrom)(source.ref, model.tag, config, fetchImpl)
            : await (deps.copy || ollamaCopy)(source.ref, model.tag, fetchImpl);
          if (!copied.ok)
            res = { ok: false, error: `could not name it ${model.tag}: ${copied.error}` };
        }
      }
    } catch (err) {
      res = { ok: false, error: String((err && err.message) || err) };
    }
    if (res && res.ok) {
      await recordGgufFacts(model, root, deps);
      return { ...res, source: source.kind, tried };
    }
    const why = String((res && res.error) || "failed");
    // The first road's own words come first (the failure report names the tag and what it said), then the others.
    tried.push(tried.length ? `${source.kind}: ${why}` : why);
    // "Needs a newer Ollama" is the answer of the engine, not of a source: the mirrors and the GGUF (hours on a slow line) would
    // end the same way. The chain stops so the caller can update Ollama once and ask again.
    if (
      /newer version of ollama/i.test(why) &&
      typeof deps.updateOllamaNow === "function" &&
      !deps.updatedForPull
    )
      break;
    const next = order[at + 1];
    if (next)
      log(
        `[FRIDAY] NOTE     ${model.tag}: ${source.kind} did not finish (${why.slice(0, 120)}), trying ${next.kind} (fallback ${at + 2}/${order.length})`,
      );
  }
  return { ok: false, error: tried.join("; ") || "no source answered", tried };
}

/**
 * The lowest Ollama version the planned chat models need, from `rules.ollamaMinVersion` of config/chat-tiers.json: a `default`
 * and a `byFamily` map (the part of a tag before the colon, `qwen3.5`). Empty when the table names none (the model pages publish
 * no minimum; a registry that refuses a pull with "requires a newer version of Ollama" is the other trigger). The highest
 * floor of the pulled families wins. Pure apart from reading the table; `rules` stands in for it in a test.
 */
function ollamaFloorOf(chat, rules = null) {
  let table = rules;
  if (!table) {
    try {
      table = electronModule.load("resource-paths.cjs").readConfigJson("chat-tiers.json", null)
        ?.value?.rules?.ollamaMinVersion;
    } catch {
      table = null;
    }
  }
  if (!table || typeof table !== "object") return "";
  const tags = new Set(
    [chat?.tag, chat?.use, chat?.fastModel?.tag, chat?.bestModel?.tag].filter(
      (tag) => typeof tag === "string" && tag,
    ),
  );
  const floors = [table.default];
  for (const tag of tags) floors.push(table.byFamily?.[String(tag).split(":")[0]]);
  let best = "";
  for (const floor of floors) {
    const version = String(floor || "").replace(/^v/, "");
    if (/^\d+(?:\.\d+)*$/.test(version) && (!best || localLibrary.newerTag(version, best)))
      best = version;
  }
  return best;
}

/**
 * Install Ollama from the pinned, already verified installer, start it, and bring the chat models of this PC's plan.
 *
 * `deps.files` (`{ server }`: llama.cpp is here and starts) makes the models FILES of the main runner: found on this PC they
 * are used in place, missing ones come as the official GGUF, each is proved by an answer of llama.cpp, and Ollama only
 * gets a hard link to them. Then an Ollama that is missing or does not answer stops nothing (`deps.noOllama`, or a start
 * that failed): it is the second road. Every step is injectable and none throws.
 */
async function ensureOllama(root, row, { log = console.log, deps = {} } = {}) {
  const fetchImpl = deps.fetch || fetch;
  const exists = deps.exists || fs.existsSync;
  const rows = [];
  // This PC's internet line decides how long a pull may be silent, how long a model may take to answer its first prompt, and
  // whether a second, larger model waits for the end of the run (electron/net-line.cjs).
  const line = deps.line || fetchLine(root, deps.env || process.env);
  // A row of the phase's board for this tag: the pull draws on it. Without one (or without a board) lines are printed.
  const onBoard = (tag) => Boolean(deps.board?.rows?.has?.(tag));
  const files = deps.stage === "engine" ? null : deps.files || null;
  const chatFiles = files ? chatFilesOf(deps) : null;
  const env = deps.env || process.env;
  // The file of a tag on this PC (models/chat, or Ollama's store read in place), or null.
  const fileOf = (tag) => {
    if (!files) return null;
    try {
      return chatFiles.find(tag, { root, env });
    } catch {
      return null;
    }
  };
  let have = deps.noOllama ? null : await ollamaUp(fetchImpl);
  let ollamaHere = Boolean(have);
  const bringUp = async () => {
    const installer = row?.ready;
    const exe =
      deps.ollamaExe ||
      findOllama({ exists })?.exe ||
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Ollama", "ollama.exe");
    if (!exists(exe)) {
      if (!installer || !exists(installer)) {
        log(
          "[FRIDAY] INFO     ollama not installed (installer missing); install it from Install Manager",
        );
        return { id: "ollama", ok: false, error: "installer missing" };
      }
      const signed = deps.signed ? await deps.signed(installer) : { ok: true };
      if (!signed.ok) {
        log(
          `[FRIDAY] INFO     ollama installer not used (signature: ${signed.reason || "not valid"})`,
        );
        return { id: "ollama", ok: false, error: "signature" };
      }
      log("[FRIDAY] installing Ollama for this user (no administrator)");
      const installStart = Date.now();
      const ran = await (deps.runInstaller || runInstaller)(installer);
      if (!ran.ok) {
        log(`[FRIDAY] INFO     ollama install did not finish (${ran.error}); use Install Manager`);
        return { id: "ollama", ok: false, error: ran.error };
      }
      log(
        `[FRIDAY] ok       ollama installed in ${elapsedText((Date.now() - installStart) / 1000)} (installer ${sizeLabel(bytesOnDisk(installer))}, signature valid)`,
      );
      // Ollama changed this PC (its store, its GPU runners): the run's recorded measurement is stale.
      if (!deps.runInstaller) forgetPcRecord(root);
    }
    await (deps.startOllama || startOllama)(exe);
    const tries = deps.waitTries ?? 30;
    const waitMs = deps.waitMs ?? 2000;
    log(
      `[FRIDAY] waiting for Ollama to answer on ${OLLAMA_API.replace(/^https?:\/\//, "")} (up to ${Math.round((tries * waitMs) / 1000)} s)`,
    );
    have = await waitUntilUp(() => ollamaUp(fetchImpl), {
      totalMs: tries * waitMs,
      capMs: waitMs,
      onQuiet: (seconds) => log(`[FRIDAY] ... still waiting for Ollama (${seconds} s)`),
    });
    if (!have) {
      log(
        `[FRIDAY] INFO     ollama is installed but did not answer on ${OLLAMA_API.replace(/^https?:\/\//, "")}; another program may be using port 11434 or OLLAMA_HOST may point elsewhere. FRIDAY starts it on launch`,
      );
      return { id: "ollama", ok: false, error: "not answering" };
    }
    return null;
  };
  if (!have) {
    const failed = deps.noOllama ? null : await bringUp();
    if (!files && (failed || !have))
      return [failed || { id: "ollama", ok: false, error: "not answering" }];
    if (failed) rows.push({ ...failed, optional: true });
    ollamaHere = Boolean(have);
    have = have || new Set();
  }
  if (ollamaHere) rows.push({ id: "ollama", ok: true });
  // The engine stage ends here: Ollama is installed and answering. The models are the next phase's work.
  if (deps.stage === "engine") return rows;
  // The chat model is this PC's plan (electron/setup-plan.cjs). Ollama is up now, so what it really holds is read and
  // the plan's chat step is taken again: a model already installed that is at least as good is kept, never pulled over.
  let chat = deps.chat || null;
  if (chat && typeof deps.rechat === "function") {
    const held = heldModels(
      ollamaHere ? await ollamaInstalled(fetchImpl) : null,
      files ? () => chatFiles.list({ root, env }) : null,
    );
    if (held) {
      try {
        const again = deps.rechat(held);
        if (again && again.action !== chat.action)
          log(
            `[FRIDAY] INFO     chat model: ${again.action} ${again.use || again.tag || ""} - ${again.reason}`,
          );
        if (again) chat = again;
      } catch {
        /* the first plan stands */
      }
    }
  }
  // The end-of-run pass (`pullOnly`) pulls just the models that waited; it prints none of the plan's settings again.
  const models = deps.pullOnly
    ? chatPullPlan(chat).filter((model) => deps.pullOnly.has(model.tag))
    : chat
      ? chatTargets(chat, log, rows)
      : deps.models || OLLAMA_MODELS;
  const ramGb = deps.ramGb ?? deps.totalGb ?? os.totalmem() / 1024 ** 3;
  const skip = new Set(
    String(deps.skipOptional ?? process.env.FRIDAY_PREFETCH_CHAT_SMART ?? "").trim() === "0"
      ? models.filter((m) => m.optional).map((m) => m.tag)
      : [],
  );
  // Ollama gets the file of a tag as a second name of the same bytes, never as a copy: one line says it, or why not.
  const linkLater = [];
  const shareWithOllama = async (tag) => {
    if (!files || !ollamaHere || have.has(tag)) return;
    let got;
    try {
      got = await chatFiles.linkIntoOllama(root, tag, { env, ...(deps.link || {}) });
    } catch (err) {
      got = { ok: false, reason: String((err && err.message) || err) };
    }
    linkLater.push(
      got?.ok
        ? `[FRIDAY] ok       ${tag} is shared with Ollama, the second runner (the same file, no second copy)`
        : `[FRIDAY] INFO     ${tag} runs on llama.cpp only: ${got?.reason || "Ollama did not take the file"}`,
    );
    if (got?.ok) have.add(tag);
  };
  // The light model comes first; the bigger ones are pulled after it, only on a PC with the memory.
  for (const model of models) {
    if (skip.has(model.tag)) continue;
    if (model.minRamGb && ramGb < model.minRamGb) {
      rows.push({
        id: model.tag,
        ok: true,
        downloaded: false,
        skipped: true,
        state: "skipped-by-plan",
        reason: `needs ${model.minRamGb} GB RAM, this PC has ${Math.floor(ramGb)}`,
      });
      continue;
    }
    // A model that is a file of this PC for llama.cpp: FRIDAY's own copy is compared with the publisher's newest file, and one
    // in Ollama's store is used in place (when Ollama answers, its own registry check below decides whether the tag moved).
    const found = fileOf(model.tag);
    if (found && (found.source === "friday" || !have.has(model.tag))) {
      const own = found.source === "friday" && Boolean(wholePin(model, deps)?.gguf?.file);
      const mayAsk = own && deps.newestCheck !== false;
      const started = Date.now();
      const checked = mayAsk
        ? await ensureChatFile(model, {
            root,
            deps,
            log,
            probe: deps.probe,
            onPayload: (payload) => {
              if (onBoard(model.tag)) deps.board.update(model.tag, payload);
            },
          })
        : null;
      const moved = checked?.ok && checked.kept === false;
      const how =
        found.source === "ollama"
          ? "in Ollama's store, used in place"
          : checked?.ok
            ? "on disk, the newest published file"
            : `on disk${checked ? ", newest not re-checked" : ""}`;
      if (moved && onBoard(model.tag))
        finishRow(deps.board, model.tag, {
          ok: true,
          bytes: checked.bytes,
          seconds: Math.max(1, (Date.now() - started) / 1000),
          sha: true,
        });
      else if (moved)
        log(
          `[FRIDAY] UPDATED  ${model.tag} had a newer official file: ${sizeLabel(checked.bytes)} fetched, SHA-256 checked`,
        );
      else if (onBoard(model.tag))
        finishRow(deps.board, model.tag, {
          ok: true,
          present: true,
          note: `${how}, not downloaded again`,
          bytes: Number(found.bytes) || 0,
        });
      else log(`[FRIDAY] ok       ${model.tag} is ${how}; not downloaded again`);
      rows.push({
        id: model.tag,
        ok: true,
        downloaded: moved === true,
        ...(moved ? { bytes: checked.bytes } : {}),
        path: found.model,
        via: found.source === "ollama" ? "ollama-store" : "file",
      });
      await shareWithOllama(model.tag);
      continue;
    }
    // A model Ollama already holds is pulled again only when the registry's digest for that tag differs from the local one.
    let tagMoved = false;
    let registryAnswer = null;
    let localDigest = "";
    if (have.has(model.tag)) {
      const rows = deps.digests ? null : await ollamaInstalled(fetchImpl);
      const local = deps.digests
        ? deps.digests[model.tag]
        : rows?.find((row) => row.name === model.tag)?.digest;
      const checked = await registryState(model.tag, local, deps);
      registryAnswer = checked.state;
      localDigest = String(local || "");
      if (checked.state === "changed") {
        tagMoved = true;
        log(`[FRIDAY] UPDATED  ${model.tag} has a newer build in the registry; pulling it`);
      } else if (checked.notice) log(`[FRIDAY] NOTICE   ${checked.notice}`);
    }
    if (have.has(model.tag) && !tagMoved) {
      // Only what was compared is worded as verified: the registry's digest equal to the local one.
      const how =
        registryAnswer === "same" ? "the registry digest matches" : "the registry was not compared";
      if (onBoard(model.tag))
        finishRow(deps.board, model.tag, {
          ok: true,
          present: true,
          note: `already in Ollama, ${how}, not pulled again`,
        });
      else log(`[FRIDAY] ok       ${model.tag} already in Ollama; ${how}, not pulled again`);
      rows.push({
        id: model.tag,
        ok: true,
        downloaded: false,
        ...(registryAnswer === "same"
          ? {
              action: "reuse",
              version: localDigest.slice(0, 12),
              newest: localDigest.slice(0, 12),
              checkedAt: new Date().toISOString(),
              runId: String(process.env.FRIDAY_RUN_ID || ""),
            }
          : {}),
      });
      continue;
    }
    // The same model as a GGUF already on this PC (an earlier run fetched it) is handed to Ollama
    // under its tag: nothing is downloaded, and a registry that cannot be reached is not asked.
    const local = deps.localGguf && ollamaHere ? deps.localGguf(model) : "";
    if (local) {
      log(`[FRIDAY] registering the GGUF already on disk as ${model.tag} (nothing to download)`);
      const family = await (deps.familyConfig || officialFamilyConfig)(model.tag, {
        fetchImpl: deps.fetchImpl || fetch,
      });
      const registered = await (deps.register || registerGguf)(
        model.tag,
        local,
        statusPrinter(log, model.tag),
        undefined,
        family || {},
      );
      if (registered.ok) {
        log(`[FRIDAY] ok       ${model.tag} registered with Ollama from the GGUF file`);
        rows.push({ id: model.tag, ok: true, downloaded: false, via: "gguf" });
        continue;
      }
      log(
        `[FRIDAY] INFO     ${model.tag} could not be registered from the file (${registered.error}); trying Ollama's registry`,
      );
    }
    // A file of llama.cpp lands on the drive of the FRIDAY folder; a tag that moved in Ollama's registry stays Ollama's.
    const asFile = Boolean(files) && !tagMoved && Boolean(wholePin(model, deps)?.gguf?.file);
    const byHand = asFile ? CHAT_FILES_REPAIR : `ollama pull ${model.tag}`;
    // Without an Ollama that answers and without an official file there is no road at all: said once, never tried.
    if (!asFile && !ollamaHere) {
      const why = `Ollama does not answer, and FRIDAY knows no official file of ${model.tag}`;
      log(`[FRIDAY] INFO     ${why}`);
      rows.push({ id: model.tag, ok: false, error: why, optional: true });
      continue;
    }
    // A slow or crawling line does not hold the run for a second, larger model: the first model (the small one) is what the
    // chat needs to start, and the others wait for the end of the run, after the voice and the other steps, in the pass that
    // `prefetch` makes for them. The owner can pull it earlier from Models.
    const modelBytes = (Number(model.sizeGb) || 0) * 1024 ** 3;
    if (
      deps.deferOptional !== false &&
      !deps.pullOnly &&
      models.indexOf(model) > 0 &&
      (line.tier === "slow" || line.tier === "crawl") &&
      Number.isFinite(line.deferOptional) &&
      modelBytes > line.deferOptional
    ) {
      const rate = line.bps > 0 ? ` at about ${(line.bps / 1e6).toFixed(2)} MB/s` : "";
      const why = `${sizeLabel(modelBytes)} on a ${line.tier} line${rate}: it waits for the end of the run`;
      log(
        `[FRIDAY] INFO     ${model.tag} (${model.role}) is pulled after the other steps: ${why}. Finish it any time: ${byHand}`,
      );
      if (onBoard(model.tag))
        finishRow(deps.board, model.tag, {
          ok: true,
          skipped: true,
          note: "waits for the end of the run",
        });
      if (Array.isArray(deps.deferred)) deps.deferred.push({ tag: model.tag, role: model.role });
      rows.push({
        id: model.tag,
        ok: true,
        downloaded: false,
        deferred: true,
        reason: why,
        repair: byHand,
      });
      continue;
    }
    // The drive Ollama writes to must hold the model before a byte is asked for: a full C: otherwise fails late, on
    // every road in turn, and each road refills the disk.
    const storeFreeGb = deps.ollamaFreeGb ? deps.ollamaFreeGb() : null;
    const freeGb = asFile ? (deps.folderFreeGb || (() => liveDiskFreeGb(root)))() : storeFreeGb;
    const needGb = (Number(model.sizeGb) || 0) * 1.1;
    if (freeGb !== null && needGb > 0 && freeGb < needGb) {
      const why = asFile
        ? `not enough free space for ${model.tag}: it needs about ${needGb.toFixed(1)} GB and ${freeGb.toFixed(1)} GB is free on the drive of the FRIDAY folder; free some space there`
        : `not enough free space for ${model.tag}: it needs about ${needGb.toFixed(1)} GB and ${freeGb.toFixed(1)} GB is free where Ollama stores models (${ollamaStoreDir()}); free some space or set OLLAMA_MODELS to a bigger drive`;
      log(`[FRIDAY] INFO     ${why}`);
      rows.push({
        id: model.tag,
        ok: false,
        error: why,
        ...(model.optional || deps.optionalTags?.has(model.tag) ? { optional: true } : {}),
      });
      continue;
    }
    // On the board a model is one row (size, elapsed time, speed, verified); without it, the older lines.
    const boarded = onBoard(model.tag);
    if (!boarded) log(`[FRIDAY] ${asFile ? "fetching" : "pulling"} ${model.tag} (${model.role})`);
    // Ollama's registry is the second road only when Ollama answers and its own drive has the room.
    const road = {
      filesFirst: asFile,
      filesOnly:
        asFile && (!ollamaHere || (storeFreeGb !== null && needGb > 0 && storeFreeGb < needGb)),
    };
    let result;
    const progress = boarded
      ? Object.assign((event) => deps.board.update(model.tag, event), { end() {} })
      : printer(log, model.tag);
    let pulledBytes = 0;
    let metered = false;
    const pullStart = Date.now();
    const slowNote = slowPullWatch({
      tag: model.tag,
      now: deps.now || Date.now,
      say: (line) => (typeof deps.board?.say === "function" ? deps.board.say(line) : log(line)),
    });
    try {
      result = await pullChatModel(model, {
        ...road,
        root,
        fetchImpl,
        deps,
        log,
        onEvent: (event) => {
          if (Number(event?.bytesTotal) > 0) {
            metered = true;
            pulledBytes = Number(event.bytesFetched ?? event.bytesTotal);
          }
          slowNote(event);
          progress(event);
        },
        onPayload: (payload) =>
          boarded ? deps.board.update(model.tag, payload) : progress(paintEvent(payload)),
      });
      if (result.ok && !pulledBytes) pulledBytes = Number(result.bytes) || 0;
    } catch (err) {
      result = { ok: false, error: String((err && err.message) || err) };
    }
    progress.end();
    // The registry refuses a model that needs a newer Ollama than this one: the one case where a working Ollama is updated
    // for a pull. Once per run, then the pull is asked again.
    if (
      !result.ok &&
      /newer version of ollama/i.test(String(result.error || "")) &&
      typeof deps.updateOllamaNow === "function" &&
      !deps.updatedForPull
    ) {
      deps.updatedForPull = true;
      log(
        `[FRIDAY] INFO     ${model.tag} needs a newer Ollama than the one installed (the registry said so); updating Ollama once, then asking again`,
      );
      let updated = { ok: false };
      try {
        updated = (await deps.updateOllamaNow()) || { ok: false };
      } catch {
        updated = { ok: false };
      }
      if (updated.ok) {
        try {
          result = await pullChatModel(model, {
            ...road,
            root,
            fetchImpl,
            deps,
            log,
            onEvent: (event) => progress(event),
            onPayload: (payload) =>
              boarded ? deps.board.update(model.tag, payload) : progress(paintEvent(payload)),
          });
        } catch (err) {
          result = { ok: false, error: String((err && err.message) || err) };
        }
        if (result.ok && !pulledBytes) pulledBytes = Number(result.bytes) || 0;
      }
    }
    if (result.ok) {
      const seconds = Math.max(1, (Date.now() - pullStart) / 1000);
      if (boarded)
        finishRow(deps.board, model.tag, {
          ok: true,
          bytes: pulledBytes,
          seconds,
          sha: true,
          // Qwen3.5 thinks by default; FRIDAY asks Ollama for `think: false` in chat and voice (config/chat-tiers.json).
          ...(thinkingOff(chat) ? { note: "thinking off" } : {}),
        });
      else if (pulledBytes > 0)
        log(
          `[FRIDAY] ok       ${model.tag} ${result.source === "gguf" && asFile ? "fetched" : "pulled"}: ${sizeLabel(pulledBytes)} in ${elapsedText(seconds)}, ${(pulledBytes / 1e6 / seconds).toFixed(1)} MB/s average, ${result.source === "gguf" && asFile ? "SHA-256 checked" : "every layer verified by Ollama"}${thinkingOff(chat) ? ", thinking off" : ""}`,
        );
    } else if (boarded) {
      // An optional model (the second one of the pair) that did not arrive is a notice, never a FAILED row.
      deps.board.finish(
        model.tag,
        model.optional || deps.optionalTags?.has(model.tag)
          ? { ok: true, skipped: true, note: String(result.error || "").slice(0, 80) }
          : { ok: false, note: String(result.error || "").slice(0, 80) },
      );
    }
    if (result.ok) {
      rows.push({
        id: model.tag,
        ok: true,
        downloaded: true,
        bytes: metered
          ? pulledBytes
          : pulledBytes || Math.round((Number(model.sizeGb) || 0) * 1024 ** 3),
        ...(result.source ? { source: result.source } : {}),
      });
      if (asFile && result.source === "gguf") await shareWithOllama(model.tag);
    } else {
      log(
        `[FRIDAY] INFO     ${model.tag} not pulled (${result.error}); run npm run doctor to pull it later, or pull it from Models`,
      );
      rows.push({
        id: model.tag,
        ok: false,
        error: result.error,
        ...(model.optional || deps.optionalTags?.has(model.tag) ? { optional: true } : {}),
      });
    }
  }
  for (const line of linkLater) (typeof deps.later === "function" ? deps.later : log)(line);
  // Both chat models (fast and best) are proved to load and answer, as notes (a slow first load is not a failure). The
  // lines come after the pull rows (`deps.later` hands them to the caller, which prints them once the board is closed),
  // each one names its model and role, and each test has a short time limit.
  const answerTag = chat ? chat.use || chat.tag : models[0]?.tag;
  const asked = [];
  const askFor = (tag, role) => {
    if (tag && !asked.some((one) => one.tag === tag)) asked.push({ tag, role });
  };
  if (chat?.fastModel?.tag || chat?.bestModel?.tag) {
    askFor(chat.fastModel?.tag, "fast");
    askFor(chat.bestModel?.tag, "best");
  } else askFor(answerTag, "");
  const say = typeof deps.later === "function" ? deps.later : log;
  // The tests run one after the other, the small model first and the best last, and each one starts from an empty memory:
  // another resident model (the owner's own, the one a previous test left) is unloaded first, because on a 6 GB card a second
  // model queues behind the first until it is evicted and a test then "did not answer" for a model that only waited its
  // turn. The prompt carries the window the app will use, so the app does not load the model a second time; the time it may
  // take follows this PC's line profile and is never under four minutes for a first load; a timeout is asked once more.
  const answerLimit = Math.max(240_000, Number(line.answerTimeoutMs) || 0);
  const waitFor = deps.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const unloadOthers = async (keep) => {
    if (deps.skipUnload || !ollamaHere) return [];
    const gone = await unloadResident(keep, fetchImpl, {
      wait: waitFor,
      // A caller that hands in its own fetch (a test) does not wait for a real Ollama to let go of a model.
      waitMs: deps.unloadWaitMs ?? (deps.fetch ? 0 : 30_000),
    });
    if (gone.length)
      log(
        `[FRIDAY] INFO     ${gone.join(", ")} was in memory and was unloaded (memory only; the files stay)${keep.length ? ` so ${keep.join(", ")} can load` : ""}`,
      );
    return gone;
  };
  let tested = false;
  // tag -> tokens per second llama.cpp reached in its proof
  const proved = new Map();
  for (const { tag, role } of asked) {
    const light = rows.find((row) => row.id === tag && row.ok && !row.skipped && !row.deferred);
    if (!light || deps.skipAnswerCheck) continue;
    if (deps.pullOnly && !deps.pullOnly.has(tag)) continue;
    tested = true;
    const name = role ? `${light.id} (${role} chat model)` : light.id;
    const window = testWindowOf(chat, light.id);
    const file = fileOf(light.id);
    // llama.cpp, the main runner, is asked first when the model is a file of this PC; the card is empty for it.
    if (file) {
      await unloadOthers([]);
      const proof = await (deps.prove || require("./llama-proof.cjs").proveModel)({
        server: files.server,
        model: file.model,
        mmproj: file.mmproj || "",
        ctx: window,
        timeoutMs: answerLimit,
      });
      if (proof.ok) {
        if (Number(proof.tokPerS) > 0) proved.set(light.id, Number(proof.tokPerS));
        say(`[FRIDAY] ok       ${name} loaded and answered a test prompt on llama.cpp`);
        continue;
      }
      const second = ollamaHere && have.has(light.id);
      say(
        `[FRIDAY] INFO     ${name} did not answer on llama.cpp (${proof.error})${second ? "; asking Ollama, the second runner" : "; Doctor checks it again"}`,
      );
      if (!second) {
        rows.push({
          id: "ollama-answers",
          ok: false,
          error: proof.error,
          optional: true,
          kind: "check",
        });
        continue;
      }
    }
    const ask = () =>
      (deps.answers || ollamaAnswers)(light.id, fetchImpl, answerLimit, {
        numCtx: window,
        keepAlive: "2m",
      });
    await unloadOthers([light.id]);
    let answer = await ask();
    if (answer.timedOut && !answer.ok) {
      // The first request is what loads the model: once more, after anything else that crept in has left.
      log(
        `[FRIDAY] INFO     ${name} was still loading after ${Math.round(answerLimit / 1000)} s; asking once more`,
      );
      await unloadOthers([light.id]);
      answer = await ask();
    }
    if (answer.ok) say(`[FRIDAY] ok       ${name} loaded and answered a test prompt`);
    else if (answer.notInstalled) {
      say(
        `[FRIDAY] INFO     ${name} is not installed in Ollama (${answer.error}), so no test prompt was run; the Doctor pulls and checks it later`,
      );
      rows.push({
        id: "ollama-answers",
        ok: true,
        downloaded: false,
        skipped: true,
        reason: `${light.id} is not installed`,
      });
    } else {
      say(
        answer.timedOut
          ? `[FRIDAY] INFO     ${name} is pulled but loading it took longer than ${Math.round(answerLimit / 1000)} s on this PC (asked twice); this is a note, not a failure: the app loads it on first use, and Doctor checks it again`
          : `[FRIDAY] INFO     ${name} is pulled but the test prompt failed: ${answer.error}; Doctor checks it again`,
      );
      rows.push({
        id: "ollama-answers",
        ok: false,
        error: answer.error,
        optional: true,
        kind: "check",
      });
    }
  }
  // The speed gate (config/chat-tiers.json speedGate): the best model's real speed is read once after the pull. Under the
  // floor of its placement the pick moves one step down: the plan is made again with the measurement, the model it names
  // is pulled, the measurement is recorded for the next run, and the slower model stays on disk (never deleted). The
  // plan's own estimate before the pull keeps this rare.
  const gate = chat?.speedGate;
  const bestTag = chat?.bestModel?.tag;
  if (
    gate &&
    Number(gate.minTokPerS) > 0 &&
    bestTag &&
    !deps.skipSpeedCheck &&
    !deps.skipAnswerCheck
  ) {
    const bestRow = rows.find(
      (row) => row.id === bestTag && row.ok && !row.skipped && !row.deferred,
    );
    if (bestRow && !(deps.pullOnly && !deps.pullOnly.has(bestTag))) {
      const tokPerS =
        proved.get(bestTag) ??
        (ollamaHere && (!files || have.has(bestTag))
          ? await (deps.speed || ollamaSpeed)(
              bestTag,
              fetchImpl,
              Math.max(120_000, answerLimit / 2),
              { numCtx: testWindowOf(chat, bestTag), keepAlive: "2m" },
            )
          : null);
      if (tokPerS === null) {
        log(
          `[FRIDAY] INFO     speed of ${bestTag} could not be measured; the plan floor is ${gate.minTokPerS} tokens/s`,
        );
      } else if (tokPerS >= Number(gate.minTokPerS)) {
        log(
          `[FRIDAY] ok       ${bestTag} runs at ${tokPerS.toFixed(1)} tokens/s (plan floor ${gate.minTokPerS})`,
        );
        recordChatSpeed(root, deps, bestTag, tokPerS, gate.minTokPerS);
      } else {
        recordChatSpeed(root, deps, bestTag, tokPerS, gate.minTokPerS);
        const measured = {
          ...(deps.measured || {}),
          [bestTag.toLowerCase()]: tokPerS,
        };
        const depth = Number(deps.speedDepth) || 0;
        let again = null;
        if (typeof deps.rechat === "function" && depth < 2) {
          try {
            again = deps.rechat(
              heldModels(
                ollamaHere ? await ollamaInstalled(fetchImpl) : null,
                files ? () => chatFiles.list({ root, env }) : null,
              ) || [],
              measured,
            );
          } catch {
            again = null;
          }
        }
        const stepDown = again?.bestModel?.tag || again?.tag || "";
        if (stepDown && stepDown !== bestTag) {
          log(
            `[FRIDAY] NOTE     ${bestTag} runs at ${tokPerS.toFixed(1)} tokens/s, below the plan floor of ${gate.minTokPerS}; the chat model moves one step down to ${stepDown} (${bestTag} stays on disk, never deleted)`,
          );
          const more = await ensureOllama(root, row, {
            log,
            deps: {
              ...deps,
              chat: again,
              measured,
              ...(ollamaHere ? {} : { noOllama: true }),
              speedDepth: depth + 1,
              rechat: (list) => deps.rechat(list, measured),
            },
          });
          for (const next of more)
            if (!rows.some((existing) => existing.id === next.id)) rows.push(next);
        } else {
          log(
            `[FRIDAY] NOTE     ${bestTag} runs at ${tokPerS.toFixed(1)} tokens/s, below the plan floor of ${gate.minTokPerS}; no smaller model fits better on this PC, so it stays`,
          );
        }
      }
    }
  }
  // The tests leave nothing in memory: the app (or the owner's next program) starts from a clean card, and its first turn
  // loads the model with its own window. Memory only; every file stays.
  if (tested && !deps.skipUnload && !deps.speedDepth) await unloadOthers([]);
  return rows;
}

/**
 * The pinned Ollama installer is Inno Setup: the standard silent switches apply. It runs through the live console
 * wrapper (scripts/live-console.cjs `runLive`): a spinner line with the time, no progress for 90 s or 10 minutes in all
 * ends it with the whole process tree killed, and the installer's stdin is closed so a prompt cannot hang it.
 */
async function runInstaller(file, extraArgs = [], { run = null } = {}) {
  const runLive = run || require("./live-console.cjs").runLive;
  const out = await runLive({
    label: "Ollama installer",
    cmd: file,
    args: ["/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES", ...extraArgs],
    limit: "ollama-install",
    mode: process.stdout.isTTY ? "live" : "log",
  });
  if (out && out.tripped)
    return {
      ok: false,
      error: `the installer made no progress or passed its time limit (${out.tripped}); it was stopped`,
    };
  if (out && out.error) return { ok: false, error: out.error.message || String(out.error) };
  return out && out.status === 0 ? { ok: true } : { ok: false, error: `exit code ${out?.status}` };
}

/** The two images Ollama's own Windows install runs: the tray app and the server (it also runs the model runners). */
const OLLAMA_IMAGES = ["ollama app.exe", "ollama.exe"];

/**
 * Close a running Ollama before its installer replaces the files (Ollama's tray app and server hold them, and a
 * silent Inno Setup answers its "file in use" prompt with Abort, exit code 5). Windows only; only those two Ollama
 * images are touched: a polite close first, a forced one only for what is still there after `graceMs`. Returns
 * `{ wasRunning }` so the caller starts Ollama again afterwards. `spawn` and `sleep` are injectable for tests.
 */
async function stopOllama({
  fetchImpl = fetch,
  platform = process.platform,
  run = require("node:child_process").spawnSync,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  graceMs = 8000,
} = {}) {
  if (platform !== "win32") return { wasRunning: false };
  const opts = { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, encoding: "utf8" };
  const present = (image) => {
    const out = run("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/NH"], opts);
    return String(out?.stdout || "")
      .toLowerCase()
      .includes(image);
  };
  const alive = () => OLLAMA_IMAGES.filter(present);
  const wasRunning = alive().length > 0 || Boolean(await ollamaUp(fetchImpl));
  let left = alive();
  for (const image of left) run("taskkill", ["/IM", image], opts);
  for (let waited = 0; left.length && waited < graceMs; waited += 500) {
    await sleep(500);
    left = alive();
  }
  for (const image of left) run("taskkill", ["/F", "/T", "/IM", image], opts);
  if (left.length) await sleep(500);
  return { wasRunning };
}

function startOllama(
  exe,
  {
    spawn = require("node:child_process").spawn,
    env = process.env,
    platform = process.platform,
    exists = fs.existsSync,
  } = {},
) {
  try {
    // The server FRIDAY starts gets the plan's OLLAMA_* settings in its own environment only; the owner's own
    // variables win and nothing is written to the system environment (electron/ollama-env.cjs).
    const file = exists(exe) ? exe : "ollama";
    const serveEnv = electronModule
      .load("ollama-env.cjs")
      .ollamaServeEnv({ root: env.FRIDAY_ROOT, env });
    // On Windows the server starts through a hidden cmd.exe (electron/hidden-process.cjs): a detached start has no console,
    // so its GPU-discovery children would each open and close a visible window. A path that form cannot carry safely
    // (or a bare name) answers null and keeps the detached start.
    const plan = electronModule
      .load("hidden-process.cjs")
      .servicePlan(file, ["serve"], { env: serveEnv, platform });
    const child = plan
      ? spawn(plan.command, plan.args, plan.options)
      : spawn(file, ["serve"], {
          env: serveEnv,
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* the probe below reports it */
  }
}

/** "1.8 GB" or "24 MB": the size a finish line names. */
const sizeLabel = (bytes) => consoleTable.formatBytes(Number(bytes) || 0);
/** "45s" or "2m05s": the time a finish line names. */
const elapsedText = (seconds) => {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return total >= 60 ? consoleTable.formatDuration(total * 1000) : `${total}s`;
};

/**
 * Bring an installed Ollama up to the newest official release. The release's own SHA-256 is checked by the
 * downloader and its Authenticode signature before it runs; the installer then replaces the old files in
 * place (it closes a running Ollama itself). Never throws, and a failure leaves the installed Ollama alone.
 */
async function updateOllama({ root, newest, current, fetchModel, log, deps = {} }) {
  if (!newest?.url || !newest.sha256) {
    log(
      `[FRIDAY] INFO     ollama ${newest?.tag || "a newer release"} is available, but its official digest could not be read; the installed ${current} stays`,
    );
    return { ok: false, error: "no digest" };
  }
  const dir = path.join(root, "runtime", "installers");
  let asset = "OllamaSetup.exe";
  try {
    asset = path.basename(new URL(newest.url).pathname) || asset;
  } catch {
    /* the default name is fine */
  }
  const file = path.join(dir, "ollama", asset);
  const row = {
    ready: file,
    job: {
      modelId: "ollama",
      dir,
      sources: [
        {
          kind: "url",
          url: newest.url,
          sha256: newest.sha256,
          bytes: newest.bytes,
          label: `Ollama ${newest.tag} (latest official release)`,
        },
      ],
    },
  };
  log(
    `[FRIDAY] updating Ollama ${current || "(version unknown)"} -> ${String(newest.tag).replace(/^v/, "")}${newest.bytes ? ` (${consoleTable.formatBytes(newest.bytes)} installer, checked against the published SHA-256)` : ""}`,
  );
  let fetchedBytes = 0;
  // On a board the download is the row `ollama-update` (size, elapsed time, speed, verified); otherwise a live line.
  // The row is settled once, after the installer has run: DONE only when the update really happened.
  const boarded = Boolean(deps.board?.rows?.has?.("ollama-update"));
  let arrived = null;
  const settle = (ok, note) => {
    if (boarded) {
      if (ok && arrived)
        finishRow(deps.board, "ollama-update", { ok: true, ...arrived, sha: true });
      else if (ok)
        finishRow(deps.board, "ollama-update", {
          ok: true,
          present: true,
          note: "verified on disk, not downloaded again",
          bytes: bytesOnDisk(file),
        });
      else deps.board.finish("ollama-update", { ok: false, note: String(note).slice(0, 80) });
    } else if (ok && arrived && arrived.bytes > 0) {
      log(
        `[FRIDAY] ok       ollama-update ${sizeLabel(arrived.bytes)} in ${elapsedText(arrived.seconds)}, ${(arrived.bytes / 1e6 / arrived.seconds).toFixed(1)} MB/s average, SHA-256 ${String(newest.sha256).slice(0, 12)} verified`,
      );
    }
  };
  if (!alreadyThere(row)) {
    const progress = boarded
      ? Object.assign((event) => deps.board.update("ollama-update", event), { end() {} })
      : printer(log, "ollama-update");
    let got;
    const fetchStart = Date.now();
    try {
      got = await fetchModel(row.job, progress, undefined);
    } catch (err) {
      got = { ok: false, error: String((err && err.message) || err) };
    }
    progress.end();
    if (!got || !got.ok) {
      const why = (got && got.error) || "download failed";
      if (boarded)
        deps.board.finish("ollama-update", { ok: false, note: String(why).slice(0, 80) });
      log(
        `[FRIDAY] INFO     ollama ${newest.tag} was not downloaded (${why}); the installed ${current} stays`,
      );
      return { ok: false, error: why };
    }
    const seconds = Math.max(1, (Date.now() - fetchStart) / 1000);
    const bytes = Number(got.bytes) || bytesOnDisk(file) || Number(newest.bytes) || 0;
    fetchedBytes = bytes;
    arrived = { bytes, seconds };
  }
  const runStart = Date.now();
  const signed = deps.signed ? await deps.signed(file) : { ok: true };
  if (!signed.ok) {
    settle(false, `signature: ${signed.reason || "not valid"}`);
    log(`[FRIDAY] INFO     ollama update not used (signature: ${signed.reason || "not valid"})`);
    return { ok: false, error: "signature" };
  }
  const fetchImpl = deps.fetch || fetch;
  // Ollama's tray app and server hold their own files: they are closed first (and started again after), so the
  // installer is never aborted by a file in use. Only Ollama's own processes are touched.
  let wasRunning = false;
  try {
    const stopped = await (deps.stopOllama || stopOllama)({ fetchImpl });
    wasRunning = Boolean(stopped && stopped.wasRunning);
  } catch {
    /* the installer closes it too (/CLOSEAPPLICATIONS) */
  }
  const ran = await (deps.runInstaller || runInstaller)(file, ["/CLOSEAPPLICATIONS"]);
  if (!ran.ok) {
    settle(false, ran.error);
    const hint = /exit code 5\b/.test(String(ran.error))
      ? "; Windows reports the installer was aborted because Ollama's files are in use: quit Ollama (tray icon, Quit) or run setup from an administrator window, then run it again. The verified installer is kept, so nothing is downloaded again"
      : "";
    log(
      `[FRIDAY] INFO     ollama update did not finish (${ran.error})${hint}; the installed version stays`,
    );
    if (wasRunning) await (deps.startOllama || startOllama)(deps.ollamaExe || "ollama");
    return { ok: false, error: ran.error };
  }
  settle(true);
  await (deps.startOllama || startOllama)(deps.ollamaExe || "ollama");
  const up = await waitUntilUp(() => ollamaUp(fetchImpl), {
    totalMs: (deps.waitTries ?? 30) * (deps.waitMs ?? 2000),
    capMs: deps.waitMs ?? 2000,
  });
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* a kept installer only costs disk */
  }
  // One spelling of a version on both sides (`0.40.16 -> 0.40.17`), as Doctor prints it.
  log(
    `[FRIDAY] ok       ollama updated to ${String(newest.tag).replace(/^v/, "")} in ${elapsedText((Date.now() - runStart) / 1000)}${up ? "" : "; it starts with FRIDAY"}`,
  );
  return { ok: true, bytes: fetchedBytes };
}

/** The version a running Ollama server reports (`GET /api/version`), or null. Bounded; never throws. */
async function ollamaApiVersion(fetchImpl) {
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/version`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const body = await res.json();
    const text = String(body?.version ?? "").trim();
    return /^\d+(?:\.\d+)+/.test(text) ? text.replace(/^v/, "") : null;
  } catch {
    return null;
  }
}

/**
 * Is an Ollama already on this PC? Running, on PATH, or in a standard folder. Its real version is read here, never left
 * unknown: `ollama --version` (bounded, 8 s) first, then what the running server reports at /api/version.
 */
async function detectOllama({
  fetchImpl = fetch,
  find = findOllama,
  readVersion = localLibrary.readOllamaVersion,
} = {}) {
  const running = Boolean(await ollamaUp(fetchImpl));
  const local = find();
  let version = local?.version || null;
  if (!version && local?.exe) version = (await readVersion(local.exe)) || null;
  if (!version && running) version = await ollamaApiVersion(fetchImpl);
  return {
    installed: running || Boolean(local),
    running,
    exe: local?.exe || "",
    version,
  };
}

/** The moving file the official site always serves: the newest build, so only the newest release's digest vouches for it. */
const OLLAMA_SITE_URL = "https://ollama.com/download/OllamaSetup.exe";

/**
 * Point the installer job at the newest official release when its own digest is known: that release first, the site's
 * newest-build url second (same digest), and the pinned release last, as the fallback that never moves. With no newer
 * release, no digest, or no answer, the pinned release stays the only source, so a pin that lags never makes the
 * moving site url download 1.8 GB only to fail its checksum.
 */
async function useLatestInstaller(row, latest) {
  const release = await latest("ollama");
  const [pin] = row.job.sources;
  if (!release?.url || !release.sha256 || !pin || release.url === pin.url) return release;
  row.job.sources.splice(
    0,
    row.job.sources.length,
    {
      ...pin,
      url: release.url,
      sha256: release.sha256,
      bytes: release.bytes,
      label: `Ollama ${release.tag} (${release.source === "live" ? "latest official release" : "official release"})`,
    },
    {
      ...pin,
      url: OLLAMA_SITE_URL,
      sha256: release.sha256,
      bytes: release.bytes,
      label: "ollama.com (official site, newest build)",
    },
    { ...pin, label: pin.label.replace("(official release)", "(pinned release, fallback)") },
  );
  return release;
}

/**
 * English streaming speech (Moonshine tiny, MIT): the fastest way to turn English into text while the owner is still
 * talking, in `<root>/models/moonshine-en` (the folder `kernel/stt.py` reads). The nine files are a pinned file set
 * (voice-weights.cjs `fileSets`): each one has its url, SHA-256 and size and goes through the same resumable,
 * hash-checked downloader as every other model, so no Python is needed. It is optional: a failed fetch is a note that
 * names the fallback, never a stop.
 */
const MOONSHINE_ID = "moonshine-en";

/** This PC's internet line (electron/net-line.cjs): `{ tier, ... }`; an unreadable one is an ordinary line. Never throws. */
function fetchLine(root, env = process.env) {
  try {
    return electronModule.load("net-line.cjs").lineProfile(root, { env });
  } catch {
    return { tier: "ok", measured: false, answerTimeoutMs: 240_000 };
  }
}
const MOONSHINE_DIR = ["models", MOONSHINE_ID];
const MOONSHINE_BASE_URL = (set) => String(set.files[0]?.url || "").replace(/\/[^/]*$/, "");

/**
 * The Doctor's reach map of this run (`{ "<host>": { state: "up" | "down" | "unchecked" } }`) from the file
 * `FRIDAY_REACH_CACHE` names, or null when there is none. A host that is down is only tried last; nothing is removed.
 */
function readReach(env = process.env) {
  const file = String(env.FRIDAY_REACH_CACHE || "");
  if (!file) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/** The sources in the order to try them: a host the reach map says is down goes last (scripts/doctor-probes.cjs). */
function orderByReach(sources, reach) {
  if (!reach) return sources;
  try {
    return require("./doctor-probes.cjs").orderSources(sources, reach);
  } catch {
    return sources;
  }
}

/** The same test the kernel uses (kernel/stt.py moonshine_model_dir): real model files, not a stub. */
function moonshineReady(dir) {
  const walk = (folder, depth) => {
    let found = 0;
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (depth < 8) found += walk(full, depth + 1);
      } else if (/\.(onnx|ort)$/i.test(entry.name)) {
        try {
          if (fs.statSync(full).size >= 100_000) found += 1;
        } catch {
          /* unreadable file */
        }
      }
    }
    return found;
  };
  return walk(dir, 0) > 0;
}

/**
 * Fetch the English streaming weights file by file with the shared downloader (`download` stands in for it in a test).
 * Every file already at its pinned size is kept; a missing or wrong one is fetched again and its SHA-256 is checked, so
 * no unverified file stays. Returns one result row; never throws.
 */
async function fetchMoonshine(
  root,
  { log = console.log, download, reach, board, wait, fileTries, line, verify } = {},
) {
  // `verify`: hold kept files to their SHA-256 and record the install. A real run passes the real downloader and
  // `verify: true`; a test that injects `download` alone stays on the size check and writes no record.
  const checkDigests = verify === undefined ? !download : Boolean(verify);
  const set = voiceWeights.fileSets().find((row) => row.id === MOONSHINE_ID);
  if (!root || !set) return { id: MOONSHINE_ID, ok: true, downloaded: false, skipped: true };
  // The row on the shared board (prefetch passes it), or its own board for a standalone run; a test that injects
  // `download` and no board stays quiet. `board === null` means no board at all.
  const ownBoard = board === undefined && !download;
  const ui =
    board !== undefined
      ? board
      : ownBoard
        ? openProgressBoard({ ...(log !== console.log ? { log } : {}) })
        : null;
  if (ownBoard && ui) {
    const here = voiceWeights.fileSetReady(root, MOONSHINE_ID);
    ui.start([
      { id: MOONSHINE_ID, approxBytes: APPROX_BYTES[MOONSHINE_ID], present: here, onDisk: here },
    ]);
  }
  const closeBoard = () => {
    if (ownBoard && ui) ui.stop();
  };
  // The pinned set is held to the folder its package asks for (config/version-caps.json `moonshine-english-model-set`).
  // Sizes are checked first; a run that is not a test then holds the nine files to their SHA-256 once and records it
  // (the install record), so a later run (and a later stage) trusts the record until a file is written again.
  let kept = false;
  let checkedBy = "size checked";
  if (voiceWeights.fileSetReady(root, MOONSHINE_ID)) {
    const resolver = electronModule.load("pin-resolver.cjs");
    const dir = path.join(root, ...MOONSHINE_DIR);
    const stamp = resolver.stampOf(MOONSHINE_ID, { root });
    const stampedAt = Date.parse(stamp?.installedAt);
    const fresh =
      stamp?.version === set.version &&
      Number.isFinite(stampedAt) &&
      set.files.every((file) => {
        try {
          return fs.statSync(path.join(dir, file.file)).mtimeMs <= stampedAt + 2000;
        } catch {
          return false;
        }
      });
    if (fresh) {
      kept = true;
      checkedBy = `SHA-256 recorded for ${set.version}`;
    } else if (checkDigests) {
      const hashFile = electronModule.load("model-download.cjs").hashFile;
      kept = set.files.every((file) => {
        try {
          return hashFile(path.join(dir, file.file)).toLowerCase() === file.sha256;
        } catch {
          return false;
        }
      });
      if (kept) {
        checkedBy = `SHA-256 checked for ${set.version}`;
        resolver.recordInstall(
          MOONSHINE_ID,
          { version: set.version, path: dir, url: MOONSHINE_BASE_URL(set) },
          { root },
        );
      }
    } else kept = true;
  }
  if (kept) {
    // With a board the KEPT row says it (as runJob does); a text line here would only repeat the row.
    if (!ui) log(`[FRIDAY] ok       moonshine-en present (${checkedBy}); not downloaded again`);
    // The shared board is attached after this call returns its promise; one tick later it can take the row.
    await Promise.resolve();
    if (ui)
      finishRow(ui, MOONSHINE_ID, {
        ok: true,
        present: true,
        note: `${checkedBy}, not downloaded again`,
        bytes: bytesOnDisk(path.join(root, ...MOONSHINE_DIR)),
      });
    closeBoard();
    return {
      id: MOONSHINE_ID,
      ok: true,
      downloaded: false,
      version: set.version,
      path: path.join(root, ...MOONSHINE_DIR),
      action: "reuse",
      newest: set.version,
    };
  }
  const fetchModel = download || electronModule.load("model-download.cjs").downloadModel;
  // Which file failed the quick check, so a repeated fetch of the set says why (its size on disk against the pin). A
  // first install (no file of the set on disk yet) says nothing: every file is simply missing.
  const quick = set.files.map((file) => {
    const where = path.join(root, ...MOONSHINE_DIR, file.file);
    const there = fs.existsSync(where);
    return { file, there, size: there ? sizeOfFile(where) : -1 };
  });
  if (quick.some((row) => row.there))
    for (const { file, there, size } of quick)
      if (size !== Number(file.bytes))
        log(
          `[FRIDAY] INFO     ${MOONSHINE_ID}: ${file.file} ${there ? `is ${size} bytes on disk, pinned ${file.bytes}` : "is missing"}`,
        );
  log("[FRIDAY] fetching moonshine-en (English streaming speech)");
  // `bytes` is what crossed the network; a file the downloader kept (already the pinned bytes) adds to `keptBytes` only.
  let bytes = 0;
  let keptBytes = 0;
  const fail = (why) => {
    const reason = String(why || "no files arrived").slice(0, 220);
    log(
      `[FRIDAY] NOTE     ${MOONSHINE_ID} did not download (${reason}); ${set.fallback} is in use. Finish: node scripts/setup-python.cjs --phase voice-models`,
    );
    if (ui)
      ui.finish(MOONSHINE_ID, {
        ok: true,
        skipped: true,
        note: `not installed: ${reason}`.slice(0, 80),
      });
    closeBoard();
    return {
      id: MOONSHINE_ID,
      ok: false,
      error: reason,
      optional: true,
      repair: "node scripts/setup-python.cjs --phase voice-models",
    };
  };
  const startedAt = Date.now();
  const jobs = voiceWeights.fileSetJobs(root, MOONSHINE_ID);
  const totalBytes = jobs.reduce((sum, item) => sum + (Number(item.job.sources[0]?.bytes) || 0), 0);
  // One file that stops on the line is asked again, resuming from the bytes its part already holds (the downloader keeps the
  // `.part` and its range table), before the set is given up: 3 tries and pauses that grow with how slow this PC's line is.
  const profile = line || fetchLine(root);
  const slowLine = profile.tier === "slow" || profile.tier === "crawl";
  const tries = Math.max(1, Number(fileTries) || 3);
  const pauses = (slowLine ? [15_000, 45_000] : [5_000, 15_000]).map((ms) =>
    download && !wait ? 0 : ms,
  );
  const pause =
    wait || ((ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : null));
  for (const job of jobs) {
    // The downloader hashes a file that is already there and keeps it only when it matches the pin.
    let result;
    for (let attempt = 1; attempt <= tries; attempt += 1) {
      try {
        result = await fetchModel(
          { ...job.job, sources: orderByReach(job.job.sources, reach) },
          (event) => {
            if (!ui) return;
            // One row for the whole file set: bytes of the finished files plus the file in flight.
            const inFlight = Number(event?.bytesDone) || 0;
            const fileSize = Number(job.job.sources[0]?.bytes) || 0;
            const done =
              bytes + keptBytes + (inFlight || ((Number(event?.progress) || 0) / 100) * fileSize);
            ui.update(MOONSHINE_ID, {
              ...event,
              bytesDone: done,
              bytesTotal: totalBytes,
              progress: totalBytes > 0 ? Math.min(100, (done / totalBytes) * 100) : event?.progress,
            });
          },
          undefined,
        );
      } catch (err) {
        result = { ok: false, error: String((err && err.message) || err) };
      }
      if (result && result.ok) break;
      const why = String((result && result.error) || "no files arrived");
      if (attempt >= tries || !looksTransient(why)) break;
      const ms = pauses[Math.min(attempt, pauses.length) - 1];
      log(
        `[FRIDAY] NOTE     ${MOONSHINE_ID}: ${String(job.id || "a file")
          .split("/")
          .pop()} stopped (${why.slice(0, 100)}); asking again in ${Math.round(ms / 1000)} s and carrying on from the bytes it has (try ${attempt + 1} of ${tries})`,
      );
      await pause(ms);
    }
    if (!result || !result.ok) return fail(result && result.error);
    const size = Number(result.bytes) || 0;
    const moved =
      result.reused === true || result.kept === true
        ? 0
        : result.downloaded !== undefined
          ? Number(result.downloaded) || 0
          : size;
    bytes += moved;
    keptBytes += Math.max(0, size - moved);
  }
  const fetched = bytes > 0;
  if (ui)
    finishRow(
      ui,
      MOONSHINE_ID,
      fetched
        ? {
            ok: true,
            bytes,
            seconds: Math.max(1, (Date.now() - startedAt) / 1000),
            sha: true,
            ...(keptBytes > 0 ? { note: `${gbOf(keptBytes)} already on disk kept` } : {}),
          }
        : {
            ok: true,
            present: true,
            note: "SHA-256 checked, not downloaded again",
            bytes: keptBytes || bytesOnDisk(path.join(root, ...MOONSHINE_DIR)),
          },
    );
  closeBoard();
  // With a board the DONE or KEPT row says it (as runJob does); a text line is for a run without one.
  if (!ui)
    log(
      fetched
        ? "[FRIDAY] ok       moonshine-en (pinned files, SHA-256 checked, English streaming speech)"
        : "[FRIDAY] ok       moonshine-en present (SHA-256 checked); not downloaded again",
    );
  if (checkDigests)
    electronModule.load("pin-resolver.cjs").recordInstall(
      MOONSHINE_ID,
      {
        version: set.version,
        path: path.join(root, ...MOONSHINE_DIR),
        url: MOONSHINE_BASE_URL(set),
      },
      { root },
    );
  return {
    id: MOONSHINE_ID,
    ok: true,
    downloaded: fetched,
    bytes,
    version: set.version,
    path: path.join(root, ...MOONSHINE_DIR),
    action: fetched ? "install" : "reuse",
    newest: set.version,
  };
}

/** Run every job; returns one row per job. Never throws. */
async function prefetch(
  root,
  {
    env = process.env,
    log = console.log,
    download,
    platform = process.platform,
    ollama,
    latest = localLibrary.latestOfficialRelease,
    totalGb,
    freshnessFetch,
    policyRoot,
    board,
    llama,
    probe,
    facts,
    thisPc,
    installedModels,
    quietPlan = false,
    onlyIds,
    mirrorRetry,
    candidates: candidateOptions,
    phases,
    stamps,
    fetchFile,
    unpackData,
    netProbe: netProbeFn,
    huggingFaceTools,
    diskSpeed,
    resolveRunner,
    llamaPin,
    newestCheck,
  } = {},
) {
  const rows = [];
  // A new call (not a retry round of the same call) starts without the plan of an earlier call in this process.
  if (!onlyIds) thisCall.plan = null;
  // The phases of this run, in the owner's order (PHASES); a caller names some of them (`--phase`), none means the default set (every phase).
  const wanted =
    phases instanceof Set ? phases : new Set(Array.isArray(phases) ? phases : DEFAULT_PHASES);
  // The candidate weights are not part of setup (R10): the phase runs only for the owner's override
  // (FRIDAY_SETUP_CANDIDATES=1), after the voice models, and without it returns no row and writes no tally. A caller that
  // injects its own downloader (the tests) stays offline unless it hands over `candidates` options, and
  // `candidates: false` leaves the phase out.
  const candidatesWanted =
    wanted.has("candidates") &&
    !onlyIds &&
    candidateOptions !== false &&
    (!download || Boolean(candidateOptions));
  const runCandidates = async () => {
    const before = rows.length;
    try {
      rows.push(...(await prefetchCandidates(root, { env, log, ...(candidateOptions || {}) })));
    } catch (err) {
      log(
        `[FRIDAY] NOTE     the candidates step did not finish (${String((err && err.message) || err)}); setup goes on`,
      );
    }
    if (stamps && typeof stamps === "object" && rows.length > before)
      tallyPhase(root, "candidates", rows.slice(before), {
        ...(Number.isFinite(stamps.now) ? { now: stamps.now } : {}),
      });
  };
  // `--phase candidates` alone needs no measurement of this PC and no plan: the catalog is the whole answer.
  if (candidatesWanted && wanted.size === 1) {
    await runCandidates();
    return rows;
  }
  const wantOllama = platform === "win32" && enabled(env, "FRIDAY_PREFETCH_OLLAMA");
  let existing = { installed: false };
  if (wantOllama && root) {
    try {
      existing = await detectOllama({ fetchImpl: ollama?.fetch || fetch, find: ollama?.find });
    } catch {
      existing = { installed: false };
    }
  }
  const ramGb = totalGb ?? os.totalmem() / 1024 ** 3;
  // THIS PC decides everything that is hardware-bound, in one plan (electron/setup-plan.cjs): the chat model, the
  // speech sizes (the voice profile), llama.cpp and the packages. A caller that injects its own downloader (the tests)
  // gets the plain list unless it also hands over a probe, facts or a plan; FRIDAY_PREFETCH_VOICE_BUDGET=0 keeps the
  // plain speech list.
  let voicePlan = null;
  let plan = null;
  let made = null;
  const active = Boolean(root) && prefetchPlan(root, env, platform).length > 0;
  if (active && (probe || facts || thisPc || !download)) {
    try {
      made =
        thisPc ||
        (await thisPcPlan(root, {
          env,
          fetchImpl: ollama?.fetch || fetch,
          // A caller that injects its own downloader (the tests) never scans this PC's toolchain.
          ...(download ? { toolkitBytes: 0, ollamaUpdateBytes: 0 } : {}),
          ...(facts ? { facts } : {}),
          ...(probe ? { probe } : {}),
          ...(installedModels ? { installedModels } : {}),
        }));
      plan = made.plan;
      voicePlan = enabled(env, "FRIDAY_PREFETCH_VOICE_BUDGET") ? made.voicePlan : null;
    } catch (err) {
      log(
        `[FRIDAY] INFO     this PC's plan could not be made (${String((err && err.message) || err)}); using the plain list`,
      );
    }
  }
  // A PC below the floor (Windows 11 and the RAM of config/setup-thresholds.json) downloads nothing, from whichever entry point this run came: the one floor text.
  if (plan && plan.supported === false) {
    log(`[FRIDAY] FAIL     ${plan.floor?.text || "this PC is below the FRIDAY floor"}`);
    env.FRIDAY_PLAN_BYTES = "0";
    return [
      {
        id: "pc-floor",
        ok: false,
        downloaded: false,
        error: plan.floor?.text || "this PC is below the FRIDAY floor",
      },
    ];
  }
  // The one download total of this run, for the steps that print "plan Y GB" at the end (they read it from the environment).
  if (plan) env.FRIDAY_PLAN_BYTES = String(planTotalBytes(plan));
  // The engine releases (llama.cpp, Ollama) are asked once, at the start: the newest official release, its address and
  // digest, through the resolver (`resolveRunner`). A caller that injects its own downloader (the tests) stays offline
  // unless it hands over `resolveRunner` itself. A release that cannot be read keeps the copy on this PC and is a notice.
  const pins = {};
  // The day stamps of scripts/update-policy.cjs: one llama.cpp cadence (topic "llamacpp") for setup, Doctor and the build.
  const policy = { env, ...(policyRoot ? { root: policyRoot } : {}) };
  // A llama.cpp build that is here and starts is compared with the newest release once a day, not on every run (upstream
  // publishes about ten builds a day, so a later run almost always finds a newer one); Doctor's models step leaves it to
  // Doctor's runner step. A missing build and a broken one are repairs and always read the release.
  let llamaUpdate = null;
  if (root && wanted.has("engines") && !onlyIds && (resolveRunner || !download)) {
    const ask = resolveRunner || engineInstall.resolveRunner;
    const llamaHere = llamaCppPresentChecked(env, platform, plan?.llama, null);
    const llamaWait = llamaHere ? llamaCheckWaits(root, env, policy) : "";
    if (llamaWait) log(`[FRIDAY] INFO     ${llamaWait}`);
    const ids = [
      // A present build is compared with the newest release too, so an older one is updated (never left behind silently).
      ...(llamaCppWanted(env, platform, plan?.llama) || (llamaHere && !llamaWait)
        ? ["llamacpp"]
        : []),
      ...(wantOllama && !existing.installed ? ["ollama"] : []),
    ];
    for (const id of ids) {
      try {
        const got = await ask(id, { root });
        if (got?.ok) pins[id] = got;
        if (got?.notice) log(`[FRIDAY] NOTE     ${id}: ${got.notice}`);
        else if (!got?.ok && got?.reason) log(`[FRIDAY] NOTE     ${id}: ${got.reason}`);
      } catch (err) {
        log(
          `[FRIDAY] NOTE     ${id}: the release could not be read (${String((err && err.message) || err)})`,
        );
      }
    }
    // Decided here, before the plan prints: a pending update is a row of the plan with its bytes, never a surprise later.
    // A release read only for a planned install (a backend upgrade) while the check waits decides no version update.
    if (llamaHere && !llamaWait && pins.llamacpp) {
      llamaUpdate = await decideLlamaUpdate(root, {
        pins,
        env,
        facts: made?.facts,
        llama,
      });
      if (llamaUpdate && llamaUpdate.state !== "update")
        log(`[FRIDAY] INFO     ${llamaUpdate.line}`);
      if (llamaUpdate?.state === "update" && plan) {
        plan = setupPlan.withLlamaUpdate(plan, llamaUpdate);
        env.FRIDAY_PLAN_BYTES = String(planTotalBytes(plan));
      }
    }
    // A real answer is the day's check, whatever it decided (current, update, a release rolled back here); an update that
    // waits for mains power or an unmetered line is asked again next run.
    if (
      llamaHere &&
      !llamaWait &&
      pins.llamacpp &&
      !pins.llamacpp.offline &&
      llamaUpdate?.state !== "waits" &&
      updatePolicy.mode(env) !== "off"
    ) {
      updatePolicy.markChecked("llamacpp", policy);
      updatePolicy.recordNewest(
        "llamacpp",
        llamaUpdate?.to ? { "llama.cpp": llamaUpdate.to } : {},
        policy,
      );
    }
  }
  if (plan && !onlyIds) thisCall.plan = plan;
  // ONE resolution of the Ollama release per run: the answer the pins read above (when Ollama is not installed) or the
  // first `latest` call, whichever comes first, is what the installer job and the update decision both use.
  const newestMemo = new Map();
  if (pins.ollama?.ok && pins.ollama.url && pins.ollama.tag && !pins.ollama.offline)
    newestMemo.set(
      "ollama",
      Promise.resolve({
        tag: pins.ollama.tag,
        url: pins.ollama.url,
        bytes: Number(pins.ollama.size) || 0,
        sha256: pins.ollama.sha256 || "",
        source: "live",
      }),
    );
  const latestOnce = (id) => {
    if (!newestMemo.has(id))
      newestMemo.set(
        id,
        Promise.resolve().then(() => latest(id)),
      );
    return newestMemo.get(id);
  };
  const have = {
    ollama: existing.installed,
    plan: voicePlan,
    ...(Object.keys(pins).length ? { pins } : {}),
    ...(llamaPin !== undefined ? { llamaPin } : {}),
    ...(plan?.llama ? { llama: plan.llama } : {}),
    ...(active && !voicePlan ? { blocked: plainBlocked(root, ramGb) } : {}),
    ...(plan?.chat && ["install", "present"].includes(plan.llama?.action)
      ? { chatFiles: chatFilesPlanned(env, platform) }
      : {}),
  };
  // A retry round names the rows that failed (`onlyIds`): only those are planned, drawn and fetched again.
  const jobs = prefetchPlan(root, env, platform, have).filter(
    (job) => !onlyIds || onlyIds.has(job.id),
  );
  if (!jobs.length && !onlyIds) {
    log(
      offlineSwitch(env) && root
        ? "[FRIDAY] model prefetch is off: FRIDAY_OFFLINE is on, so no model is downloaded and the installed ones are used"
        : "[FRIDAY] model prefetch is off",
    );
    return rows;
  }
  // Setup prints the block itself, ahead of its Python step (FRIDAY_PLAN_PRINTED=1), and a retry round does not repeat it.
  // The same plan printed a moment ago by another step of this run (setup, Doctor and the build call this script in
  // turn) is not printed again: `--quiet-plan` or FRIDAY_QUIET_PLAN=1 say it outright, the record says it by itself.
  const hush =
    quietPlan ||
    String(env.FRIDAY_QUIET_PLAN ?? "") === "1" ||
    (plan ? planJustPrinted(root, plan, { env }) : false);
  if (plan && !hush && String(env.FRIDAY_PLAN_PRINTED ?? "") !== "1") {
    // A plan table already printed earlier in this run (the start, step 4 or 6) is never printed whole again: only the
    // rows that changed since then print, and nothing when none did.
    const earlier = planRecordOfThisRun(root, env);
    if (earlier) {
      for (const line of planDelta(plan, earlier, { root, env, quiet: true, phases: wanted }))
        log(line);
    } else printPlan(plan, { log, root, env, phases: wanted });
  }
  // The PC this run planned for is kept, so Doctor can say that this PC changed since setup.
  // A record written before the download total was kept in it is renewed even when the table itself stays quiet.
  if (plan && (!hush || !planRecordHasTotal(root))) writePlanRecord(root, plan, { env });
  // Said by the call that installs llama.cpp (the engines phase, not a retry round), once: setup's other model steps and a
  // Doctor repair of other phases run this same code and would repeat it.
  if (
    wanted.has("engines") &&
    !onlyIds &&
    plan?.llama?.install &&
    plan.llama.install.backend !== "cpu" &&
    plan.llama.action !== "present"
  )
    log(
      `[FRIDAY] INFO     llama.cpp: the ${plan.llama.install.backend} build this PC qualifies for ${llamaBuildNote(plan.llama.install, electronModule.load("friday-core.cjs").read())}`,
    );
  if (voicePlan && !hush && (wanted.has("voice-models") || wanted.has("voice-packs"))) {
    // A skipped speech size that has its own job is named once, by that job, when the run reaches it.
    const sizeLines = new Set(
      voicePlan.blocked
        .filter((row) => jobs.some((job) => job.id === `stt-${row.size}`))
        .map((row) => row.line),
    );
    // "x will be fetched" per file is what the download board already shows; the list is kept under FRIDAY_VERBOSE=1.
    // So is "x already on disk" for a model that has a row of its own on a board of this pass: its KEPT row names it, with
    // the size on disk, so the same file is never named twice with two numbers.
    const boarded = new Set(
      jobs.filter((job) => wanted.has(job.phase) && !job.skipReason).map((job) => job.id),
    );
    const perFile = (line) =>
      /will be fetched/.test(line) ||
      boarded.has(/^\[FRIDAY\] ok\s+(\S+) already on disk \(/.exec(line)?.[1]);
    // A line about what this PC does not get is a plan decision (data): the voice plan names those lines in
    // `decisionLines`, and only those are never printed. A line is never hidden for the words it uses.
    const decision = new Set(voicePlan.decisionLines || []);
    const verbose = String(env.FRIDAY_VERBOSE ?? "") === "1";
    for (const line of voicePlan.lines)
      if (!sizeLines.has(line) && !decision.has(line) && (verbose || !perFile(line))) log(line);
  }
  const installer = jobs.find((row) => row.kind === "installer");
  if (installer && wanted.has("engines")) {
    try {
      await useLatestInstaller(installer, latestOnce);
    } catch {
      /* the pinned, verified release stays */
    }
  }
  // Whether a newer Ollama is to be installed this run (one network call); the update has a board of its own and runs right
  // after Ollama is installed, so every pull below uses the new one.
  const planOllamaUpdate = async () => {
    if (!existing.installed) return null;
    // ONE truthful line, printed after the latest-release check: what is installed and how it compares to the newest.
    const have = `ollama ${existing.version || "(version unknown)"}`;
    const where = existing.exe ? ` at ${existing.exe}` : " and running";
    const kept = `${have} already installed${where}; using it, nothing to download`;
    try {
      const newest = await latestOnce("ollama");
      const newer =
        existing.version && newest?.tag && localLibrary.newerTag(newest.tag, existing.version);
      const how = updatePolicy.mode(env);
      const policy = { env, ...(policyRoot ? { root: policyRoot } : {}) };
      // The real version compare decides: installed older than the newest official release updates now (no day gate). Only
      // switched-off updates (FRIDAY_SETUP_UPDATE=0, hosted CI, offline) and a missing auto-install switch keep the old one.
      const engineNow = {
        version: existing.version || "",
        newest: String(newest?.tag || "").replace(/^v/, ""),
        path: existing.exe || "",
        home: "machine",
      };
      // A working Ollama is kept: a 2 GB installer for a patch release is not fetched for a plan that runs on the one here.
      // It is updated when the version is under the floor the planned chat models need (`ollamaFloorOf`), when the owner
      // asks for the newest (FRIDAY_OLLAMA_UPDATE_NEWEST=1), or later in this run when a planned pull is refused for needing
      // a newer Ollama. Otherwise the line says what is installed and what is newest, and the Install Manager row stays an
      // update row.
      const floor = ollamaFloorOf(plan?.chat);
      const below =
        Boolean(floor) &&
        Boolean(existing.version) &&
        localLibrary.newerTag(floor, existing.version);
      const wantNewest = /^(?:1|true|yes|on)$/i.test(String(env.FRIDAY_OLLAMA_UPDATE_NEWEST ?? ""));
      if (newer && how !== "off" && enabled(env, "FRIDAY_AUTO_INSTALL") && (below || wantNewest)) {
        log(
          `[FRIDAY] ok       ${have} installed; ${below ? `the planned chat models need ${floor} or newer` : "the owner asked for the newest"}; the newest official release is ${String(newest.tag).replace(/^v/, "")}, updating`,
        );
        return { newest, policy };
      }
      if (newer && how !== "off" && enabled(env, "FRIDAY_AUTO_INSTALL")) {
        log(
          `[FRIDAY] ok       ${have} installed and enough for this plan; the newest official release is ${String(newest.tag).replace(/^v/, "")}, not needed now (the Install Manager can update it, and setup updates it if a planned model asks for a newer Ollama)`,
        );
        recordEngine(root, "ollama", { ...engineNow, action: "reuse" }, { env });
        return null;
      }
      if (newer) {
        log(
          how === "off"
            ? `[FRIDAY] INFO     ${kept}; ${newest.tag} is available, updates are switched off here (FRIDAY_SETUP_UPDATE=0, hosted CI or offline)`
            : `[FRIDAY] INFO     ${kept}; ${newest.tag} is available, automatic installs are switched off here (FRIDAY_AUTO_INSTALL=0)`,
        );
      } else if (existing.version && newest?.tag) {
        log(
          `[FRIDAY] ok       ${have} already installed${where} and the newest official release; nothing to download`,
        );
        if (how !== "off") updatePolicy.markChecked("ollama", policy);
        recordEngine(root, "ollama", { ...engineNow, action: "reuse" }, { env });
      } else {
        log(`[FRIDAY] ok       ${kept}`);
      }
    } catch {
      log(`[FRIDAY] ok       ${kept}`);
    }
    return null;
  };
  const uiRef = { current: null };
  const say = (line) => (uiRef.current ? uiRef.current.say(line) : log(line));
  const fetchModel = download || electronModule.load("model-download.cjs").downloadModel;
  // A host the Doctor found down in this run is tried last (never dropped); null when there is no reach cache.
  const reach = readReach(env);
  // ONE probe of the download hosts before the first byte (256 KB each, together, kept six hours in runtime/net-probe.json):
  // `chainOf` and the chat pulls order their sources by it. A caller that injects its own downloader (the tests) stays
  // offline unless it hands over `netProbe`.
  let probed = null;
  if (root && (!download || typeof netProbeFn === "function")) {
    try {
      probed = await (netProbeFn || ((hosts) => netProbe.probeHosts(hosts, { root })))(PROBE_HOSTS);
    } catch {
      probed = null;
    }
  }
  const fileFetcher = fetchFile || (download ? downloaderAsFetchFile(download) : undefined);
  // A big download first measures how fast the model drive writes (a 256 MB temporary file, removed again): one grey line.
  const bigBytes = plan ? planTotalBytes(plan, { phases: wanted }) : 0;
  // Said once per run and only by a call that downloads (not the runtimes call, not a retry round).
  const downloadsHere = ["ollama-models", "local-models", "voice-packs", "voice-models"].some(
    (phase) => wanted.has(phase),
  );
  if (
    root &&
    downloadsHere &&
    !quietPlan &&
    String(env.FRIDAY_DISK_SPEED_SAID ?? "") !== "1" &&
    bigBytes >= 5 * 1024 ** 3 &&
    (!download || typeof diskSpeed === "function")
  ) {
    env.FRIDAY_DISK_SPEED_SAID = "1";
    try {
      const measured = await (
        diskSpeed || ((o) => electronModule.load("hardware.cjs").diskSpeedBeforeDownload(o))
      )({ dir: root, plannedBytes: bigBytes });
      if (measured && Number(measured.mbPerSecond) > 0)
        log(
          `[FRIDAY] INFO     model drive writes about ${Math.round(measured.mbPerSecond)} MB/s (${gbOf(bigBytes)} to download)`,
        );
    } catch {
      /* the speed reading is a courtesy */
    }
  }
  /** The sources of one job in the chain's order; a pinned Hugging Face file also gets its hf-mirror copy (same SHA-256). */
  const chainOf = (row) => {
    const own = orderByReach(row.job.sources, reach);
    if (row.kind !== "pinned") return { sources: own, mirror: false };
    const seen = new Set(own.map((source) => source.url));
    const extra =
      !download || mirrorRetry === true
        ? voiceWeights
            .withOptInMirrors(own, { FRIDAY_HF_MIRROR: "1" })
            .filter(
              (source) =>
                source.url &&
                !seen.has(source.url) &&
                /^[0-9a-f]{64}$/i.test(String(source.sha256 || "")),
            )
        : [];
    return {
      sources: hfFileChain([...own, ...extra], { probe: probed }),
      mirror: extra.length > 0,
    };
  };
  // The English streaming speech is small and comes from its own host, so it downloads beside the big files.
  // With a plan, English streaming speech is one of its extras: kept unless the plan leaves it out (a disk too full).
  const moonshineExtra = Array.isArray(voicePlan?.extras)
    ? voicePlan.extras.find((extra) => extra.id === "moonshine-en")
    : undefined;
  const moonshineSkip = !Array.isArray(voicePlan?.extras)
    ? ""
    : !moonshineExtra
      ? "not in this PC's voice plan"
      : moonshineExtra.state === "skipped"
        ? moonshineExtra.reason
        : "";
  const moonshineWanted =
    enabled(env, "FRIDAY_PREFETCH_MOONSHINE") &&
    wanted.has("voice-models") &&
    (!onlyIds || onlyIds.has(MOONSHINE_ID));
  // The speech, voice and chat files are independent, so several download at once: one
  // connection per file rarely fills a fast line. Rows keep their order in the result.
  const parallel = prefetchParallelism(env);
  // Asked only for a real run: a caller that injects its own downloader (the tests) stays offline.
  const checkFreshness =
    (!download || Boolean(freshnessFetch)) && env.FRIDAY_MODEL_FRESHNESS !== "0";
  // Whether a pinned model that is already here is compared with the newest published commit: a real run asks (the
  // downloader resolves it once per run and reuses silently when nothing moved); a caller that injects its own
  // downloader (the tests) stays offline unless it asks with `newestCheck: true`.
  const newestWanted =
    newestCheck !== undefined
      ? Boolean(newestCheck)
      : !download && env.FRIDAY_MODEL_FRESHNESS !== "0";
  const sizeText = (bytes) => consoleTable.formatBytes(bytes);
  // The Ollama models this run pulls, as board rows (the fast model, then the best one).
  const pullRows = () =>
    chatPullPlan(plan?.chat).map((model) => ({
      id: model.tag,
      approxBytes: Number(model.sizeGb) > 0 ? Number(model.sizeGb) * 1024 ** 3 : 0,
    }));
  // Whether a row is already here, asked once per row (the files may be hashed): the board names only what it fetches.
  const thereMemo = new Map();
  const thereOf = (row) => {
    if (!thereMemo.has(row)) {
      let here = false;
      try {
        here = alreadyThere(row);
      } catch {
        here = false;
      }
      thereMemo.set(row, here);
    }
    return thereMemo.get(row);
  };
  const boardRow = (row) => ({
    id: row.id,
    approxBytes: APPROX_BYTES[row.id] || row.approxBytes || 0,
    present: !row.skipReason && thereOf(row) && !(newestWanted && judgedByDownloader(row)),
    // A file that is on disk but is still asked whether a newer one exists is not part of the download plan.
    onDisk: !row.skipReason && thereOf(row),
    // A size the plan left out finishes as skipped; it is neither named as a download nor counted in the expected bytes.
    skipped: Boolean(row.skipReason),
  });
  // Moonshine is a set of files: when every one is on disk at its pinned size it is checked, not downloaded.
  const moonshineBoardRow = () => {
    const here = voiceWeights.fileSetReady(root, MOONSHINE_ID);
    return {
      id: MOONSHINE_ID,
      approxBytes: APPROX_BYTES[MOONSHINE_ID],
      present: here,
      onDisk: here,
    };
  };
  // A real run in a terminal gets the live board; a log file gets a line per ten percent and an overall line. Each phase
  // draws its own board (the phases run one after another); a board handed in by a caller (the tests) is one board for
  // the whole run: it is started once with every row and stopped at the end.
  let sharedStarted = false;
  const openBoard = (planned) => {
    if (board !== undefined) {
      if (board && !sharedStarted) {
        sharedStarted = true;
        board.start([
          ...jobs.filter((row) => wanted.has(row.phase)).map(boardRow),
          ...(moonshineWanted && !moonshineSkip ? [moonshineBoardRow()] : []),
          ...(wanted.has("ollama-models") ? pullRows() : []),
        ]);
      }
      return board;
    }
    if (download) return null;
    const own = openProgressBoard({ ...(log !== console.log ? { log } : {}) });
    own.start(planned);
    return own;
  };
  const closeBoard = (ui) => {
    if (ui && board === undefined) ui.stop();
  };

  // The downloader's own class of the failure (network, timeout, redirect, ...) rides on the row; none is invented.
  const causeOf = (result) =>
    typeof result?.cause === "string" && result.cause ? { cause: result.cause } : {};
  /** The exact command that retries one failed row: its own phase of setup-python (Doctor and the notice name it). */
  const retryOf = (row) =>
    VOICE_PHASES.includes(row.phase)
      ? { repair: `node scripts/setup-python.cjs --phase ${row.phase}` }
      : {};

  /** One job of a phase: the file is verified on disk, skipped with a reason, or fetched and verified. */
  const runJob = async (row, ui) => {
    // The answer the board asked for is used once; a retry of the row asks the disk again.
    const wasThere = thereMemo.has(row) ? thereOf(row) : alreadyThere(row);
    thereMemo.delete(row);
    // A pinned folder, a plan pin or a Hugging Face GGUF that is here goes to the downloader anyway: it asks the source
    // for the newest commit once per run, reuses silently when the marker and digests match, and swaps a moved one in.
    const viaDownloader = wasThere && newestWanted && judgedByDownloader(row);
    if (wasThere && !viaDownloader) {
      // One listing request per repository says whether a file here has changed upstream. A network that
      // cannot answer keeps the folder as it is.
      // A pinned folder is judged against its pin (revision, size, SHA-256) by the downloader, never against a branch
      // that may have moved: asking the branch only said "changed upstream" about files the pin keeps as they are.
      const pinned = row.job.sources.some(
        (source) => source.kind === "hf-repo" && voicePins.pinForRepo(source.repo),
      );
      const stale =
        checkFreshness && !pinned
          ? await electronModule.load("model-freshness.cjs").staleFor(row, {
              ...(freshnessFetch ? { fetchImpl: freshnessFetch } : {}),
            })
          : [];
      if (!stale.length) {
        // Only what was really compared is worded as verified: a size (or presence) check says so.
        const sizeOnly = SIZE_CHECKED_KINDS.has(row.kind);
        const how = sizeOnly
          ? "size checked"
          : row.kind === "chat"
            ? "found on disk"
            : "verified on disk";
        if (ui)
          finishRow(ui, row.id, {
            ok: true,
            present: true,
            note: `${how}, not downloaded again`,
            bytes: rowBytesOnDisk(row),
          });
        else {
          const there = bytesOnDisk(row.ready);
          log(
            `[FRIDAY] ok       ${row.id} ${how}; not downloaded again (ready${there > 0 ? `, ${sizeLabel(there)}` : ""})`,
          );
        }
        return {
          id: row.id,
          ok: true,
          downloaded: false,
          ...modelRecord(row, { action: "reuse", env }),
        };
      }
      say(
        `[FRIDAY] update   ${row.id}: ${consoleTable.countText(stale.length, "file")} changed upstream, fetching them`,
      );
    }
    if (row.skipReason) {
      // A skipped row is a row without a bar: the reason is its whole text (the board wraps it, nothing is cut).
      if (ui) finishRow(ui, row.id, { ok: true, skipped: true, note: row.skipReason });
      return {
        id: row.id,
        ok: true,
        downloaded: false,
        skipped: true,
        reason: row.skipReason,
        ...(row.skippedByPlan ? { state: "skipped-by-plan" } : {}),
      };
    }
    if (!ui && !viaDownloader) log(`[FRIDAY] fetching ${row.id}`);
    let result;
    const progress = ui
      ? Object.assign(
          (event) => {
            const note = String(event?.status || "");
            if (
              event?.progress == null &&
              /did not finish|source failed|using FRIDAY's own/i.test(note)
            ) {
              ui.say(`[FRIDAY] ${row.id.padEnd(14)} ${note.slice(0, 200)}`);
            } else ui.update(row.id, event);
          },
          { end() {} },
        )
      : printer(log, row.id, parallel > 1);
    const startedAt = Date.now();
    try {
      if (row.kind === "plan-pin") {
        // The Kokoro and Lekhani files: one file at a time through the one downloader, the board fed its own payload.
        result = await fetchPlanPin(row, {
          fetchFile: fetchFileOf({ fetchFile: fileFetcher }),
          probe: probed,
          root,
          // A caller that injects its own downloader (the tests) stays offline and does its own addressing.
          ...(download ? { resolve: false } : {}),
          onProgress: (payload) =>
            ui ? ui.update(row.id, payload) : progress(paintEvent(payload)),
        });
      } else if (row.kind === "data-pin") {
        // The Kokoro phonemiser data: the archive through the one downloader, then the safe unpack into the model folder.
        result = await fetchDataPin(row, {
          fetchFile: fetchFileOf({ fetchFile: fileFetcher }),
          python: dataPython(env),
          ...(unpackData ? { unpack: unpackData } : {}),
          onProgress: (payload) =>
            ui ? ui.update(row.id, payload) : progress(paintEvent(payload)),
        });
      } else {
        const chained = chainOf(row);
        const run = () => fetchModel({ ...row.job, sources: chained.sources }, progress, undefined);
        result = chained.mirror
          ? await electronModule.load("download-safety.cjs").withOptInMirror(run)
          : await run();
      }
    } catch (err) {
      result = { ok: false, error: String((err && err.message) || err) };
    }
    // The host did not answer: one more try through the opt-in mirror, which the SHA-256 and size check still judges.
    // A caller that injects its own downloader (the tests) stays offline unless it asks for this (mirrorRetry: true).
    if (!download || mirrorRetry === true)
      result = await retryViaMirror(row, result, { fetchModel, progress, env, say });
    progress.end();
    const seconds = Math.max(1, (Date.now() - startedAt) / 1000);
    // A reused or kept helper reports the size of the file in place as bytes, but downloaded 0: bytes alone is not a download.
    const nothingMoved =
      result?.reused === true ||
      result?.kept === true ||
      !(Number(result?.downloaded ?? result?.bytes) > 0);
    if (viaDownloader && result && result.ok && nothingMoved) {
      // The newest commit was asked and nothing moved (or the source could not answer and the copy here is kept): no
      // file arrived, so nothing is said about a download.
      const note = result.kept
        ? `newest not re-checked: ${clipWords(result.notice || "the source did not answer", 120)}`
        : "newest checked, not downloaded again";
      if (ui)
        finishRow(ui, row.id, {
          ok: true,
          present: true,
          note,
          bytes: rowBytesOnDisk(row),
        });
      else log(`[FRIDAY] ok       ${row.id} ${note}`);
      return {
        id: row.id,
        ok: true,
        downloaded: false,
        ...modelRecord(row, { action: "reuse", newest: !result.kept, env }),
      };
    }
    if (result && result.ok) {
      if (row.kind === "tts") {
        try {
          fs.mkdirSync(path.dirname(row.ready), { recursive: true });
          fs.writeFileSync(row.ready, new Date().toISOString());
        } catch {
          /* without the marker the next run only checks the files again */
        }
      }
      const arrivedBytes =
        (row.kind === "plan-pin" && planPinBytesOnDisk(row)) ||
        Number(result.bytes) ||
        bytesOnDisk(row.ready) ||
        0;
      if (ui) {
        // Size, elapsed time, speed and the verified mark are the board's own words (finish() computes them).
        finishRow(ui, row.id, {
          ok: true,
          bytes: arrivedBytes,
          seconds,
          ...(pinnedDigest(row) || result.verified === true ? { sha: true } : {}),
          ...(result.verified === false ? { noDigest: true } : {}),
          ...(result.engine === "hub" ? { note: "Hugging Face client" } : {}),
        });
      } else {
        const average = Number(result.bytes) > 0 ? (result.bytes / 1e6 / seconds).toFixed(1) : "";
        const sized =
          Number(result.bytes) > 0
            ? `, ${sizeText(result.bytes)} in ${Math.round(seconds)}s, ${average} MB/s on average${result.engine === "hub" ? ", Hugging Face client" : ""}`
            : "";
        log(`[FRIDAY] ok       ${row.id} (${result.source || result.via || "downloaded"}${sized})`);
      }
      return {
        id: row.id,
        ok: true,
        downloaded: true,
        bytes: arrivedBytes,
        ...modelRecord(row, {
          action: wasThere ? "update" : "install",
          newest: newestWanted && judgedByDownloader(row),
          env,
        }),
      };
    }
    const why = (result && result.error) || "download failed";
    if (row.optional) {
      // A planned piece with a built-in fallback that did not arrive is a note naming the fallback: setup goes on. Its row
      // never reads FAILED (it is optional): the NOTE below carries the words and the repair command, the closing table
      // records a NOTICE, and the retry rounds ask for it again.
      if (ui) ui.finish(row.id, { ok: true, skipped: true, note: String(why).slice(0, 80) });
      say(
        `[FRIDAY] NOTE     ${
          typeof row.failureLine === "function"
            ? row.failureLine(result)
            : `${row.id} did not download (${why}). Finish: ${retryOf(row).repair || "npm run setup"}`
        }`,
      );
      return {
        id: row.id,
        ok: false,
        error: why,
        optional: true,
        ...causeOf(result),
        ...retryOf(row),
      };
    }
    if (ui) ui.finish(row.id, { ok: false, note: String(why) });
    // A download that did not arrive is a note here and one NOTICE line in the closing record (finish it later in
    // Install Manager / Models); strict mode keeps FAIL.
    say(
      strict(env)
        ? `[FRIDAY] FAIL     ${row.id} was not downloaded (${why})`
        : `[FRIDAY] NOTE     ${row.id} was not downloaded (${why}); setup goes on`,
    );
    return { id: row.id, ok: false, error: why, ...causeOf(result), ...retryOf(row) };
  };

  /** The jobs of one phase side by side (the pool stays inside the phase), on that phase's own board. */
  const runPool = async (list, { moonshine = false } = {}) => {
    const rowsOfRun = [];
    const withMoonshine = moonshine && moonshineWanted && !moonshineSkip;
    if (!list.length && !withMoonshine) return rowsOfRun;
    const ui = openBoard([...list.map(boardRow), ...(withMoonshine ? [moonshineBoardRow()] : [])]);
    uiRef.current = ui;
    // The shared board is made before this call starts; its rows are looked up when an event arrives.
    const moonshineRun = withMoonshine
      ? fetchMoonshine(root, {
          log: say,
          download: fetchModel,
          // The real downloader: kept files are held to their SHA-256 and the install is recorded.
          ...(download ? {} : { verify: true }),
          reach,
          board: {
            update: (id, event) => uiRef.current?.update(id, event),
            finish: (id, outcome) => uiRef.current?.finish(id, outcome),
          },
        })
      : null;
    rowsOfRun.push(...(await mapPool(list, parallel, (row) => runJob(row, ui))));
    // The moonshine row lives on the same board, so the board stops only after it has finished.
    if (moonshineRun) rowsOfRun.push(await moonshineRun);
    else if (moonshine && moonshineSkip && enabled(env, "FRIDAY_PREFETCH_MOONSHINE"))
      rowsOfRun.push({
        id: "moonshine-en",
        ok: true,
        downloaded: false,
        skipped: true,
        state: "skipped-by-plan",
        reason: moonshineSkip,
      });
    closeBoard(ui);
    uiRef.current = null;
    return rowsOfRun;
  };

  // Shared by the phases below.
  const deferredPulls = [];
  let ollamaRows = [];
  let ollamaStatus = { failed: false };
  const ollamaFirst = () => {
    const fetched = installer ? rows.find((row) => row.id === installer.id) : null;
    return existing.installed || fetched?.ok || (installer && alreadyThere(installer));
  };
  // The update a refused pull asks for (a planned model needs a newer Ollama than the one here): the newest official release.
  const updateOllamaNow = async () => {
    if (
      !existing.installed ||
      updatePolicy.mode(env) === "off" ||
      !enabled(env, "FRIDAY_AUTO_INSTALL")
    )
      return { ok: false, error: "updates are switched off" };
    const newest = await latestOnce("ollama");
    if (!newest?.tag) return { ok: false, error: "the newest release could not be read" };
    const done = await updateOllama({
      root,
      newest,
      current: existing.version,
      fetchModel,
      log: say,
      deps: {
        signed: async (file) => electronModule.load("download-safety.cjs").authenticodeStatus(file),
        ...(existing.exe ? { ollamaExe: existing.exe } : {}),
        ...ollama,
      },
    });
    if (done.ok) {
      recordEngine(
        root,
        "ollama",
        {
          version: String(newest.tag).replace(/^v/, ""),
          newest: String(newest.tag).replace(/^v/, ""),
          action: "update",
          path: existing.exe || "",
          home: "machine",
        },
        { env },
      );
      if (done.bytes > 0)
        rows.push({ id: "ollama-update", ok: true, downloaded: true, bytes: done.bytes });
    }
    return done;
  };
  const ollamaDeps = (extra) => ({
    updateOllamaNow,
    signed: async (file) => electronModule.load("download-safety.cjs").authenticodeStatus(file),
    ramGb,
    // The gate reads the live free space when this run measured the Ollama drive (measureThisPc) or an override names it.
    ollamaFreeGb: () =>
      Number.isFinite(Number(made?.facts?.disk?.ollamaStoreFreeGb)) ||
      String(env.FRIDAY_OLLAMA_FREE_GB ?? "").trim()
        ? ollamaStoreFreeGb(env)
        : null,
    skipOptional: env.FRIDAY_PREFETCH_CHAT_SMART,
    // The chat model is the plan's tier for this PC; with no plan the configured light model is pulled as before.
    // The downloaded GGUF is the light model only; a bigger tier must never be registered from it.
    localGguf: (model) =>
      model?.tag === OLLAMA_MODELS[0]?.tag ? firstGguf(chatJob(root).ready) : "",
    ...(plan
      ? {
          chat: plan.chat,
          fingerprint: plan.fingerprint,
          ...(made?.rechat ? { rechat: made.rechat } : {}),
        }
      : {}),
    ...(existing.exe ? { ollamaExe: existing.exe } : {}),
    ...(probed ? { probe: probed } : {}),
    ...(fileFetcher ? { fetchFile: fileFetcher } : {}),
    ...ollama,
    ...extra,
  });
  const ollamaOn = () => wantOllama && enabled(env, "FRIDAY_AUTO_INSTALL");
  // The chat models are files of llama.cpp when this PC's plan has them and a build that starts is here; else null.
  // A build that cannot hold several models leaves them to Ollama (asked of each program once).
  const severalMemo = new Map();
  const chatFilesHere = () => {
    if (!have.chatFiles || !llamaServes(root)) return null;
    const server = llamaRuntime.findServer(root);
    if (!server) return null;
    if (!severalMemo.has(server))
      severalMemo.set(server, require("./llama-proof.cjs").canServeSeveral(server));
    return severalMemo.get(server) === false ? null : { server };
  };
  // The GPU build of llama.cpp on a slow line: the small CPU build is installed now, and the large one waits for the end of
  // the run, after everything the run needs to work. `backend`, or "" when nothing waits.
  let lateEngine = "";
  const gpuBuildWaits = (backend, installed) => {
    if (onlyIds || !backend || backend === "cpu") return false;
    if (installed?.trusted && installed.backend && installed.backend !== "cpu") return false;
    const line = ollama?.line || fetchLine(root, env);
    const bytes = Number(plan?.llama?.bytes) || 0;
    return (
      (line.tier === "slow" || line.tier === "crawl") &&
      Number.isFinite(line.deferOptional) &&
      bytes > line.deferOptional
    );
  };
  // FRIDAY Core, recall and bge-m3 are not part of setup, Doctor or the build: only the app (`prefetchCore`) fetches them.

  const runPhase = {
    /** llama.cpp first, then Ollama and its update: the pulls of the next phase use the new Ollama. */
    async engines() {
      // The stage is named "Model runners": one row says whether the Hugging Face tools are in.
      if (!onlyIds && (!download || typeof huggingFaceTools === "function")) {
        const hf = (huggingFaceTools || hubVersion)(env);
        log(
          hf
            ? `[FRIDAY] ok       huggingface_hub ${hf} is installed in the Python environment`
            : "[FRIDAY] INFO     huggingface_hub is not installed in the Python environment; the Python step (npm run setup:python) installs it",
        );
      }
      const list = jobs.filter((row) => row.phase === "engines");
      const outcomes = await runPool(list);
      rows.push(...outcomes);
      // llama.cpp: the CPU zip is fetched above; here the build the plan chose is installed into FRIDAY's engines folder.
      // A build the plan found present (no archive job) gets the same check: the ok line and the reuse record when it is
      // current, the update when it is older than the newest release, broken, or outranked by the plan's backend.
      const llamaJob = list.find((row) => row.kind === "archive");
      const llamaPresent =
        !llamaJob && llamaCppPresentChecked(env, platform, plan?.llama, onlyIds)
          ? llamaRuntime.installedBuild(root)
          : null;
      if (llamaJob || llamaPresent) {
        const llamaId = llamaJob ? llamaJob.id : "llamacpp-runtime";
        const fetched = llamaJob ? outcomes.find((row) => row.id === llamaJob.id) : undefined;
        const have = llamaPresent || llamaRuntime.installedBuild(root);
        let planned =
          plan?.llama?.install?.backend || (llamaJob ? undefined : llamaPresent?.backend);
        if (gpuBuildWaits(planned, have)) {
          lateEngine = planned;
          planned = "cpu";
          log(
            `[FRIDAY] INFO     llama.cpp: the ${lateEngine} build (${sizeLabel(plan.llama.bytes)}) waits for the end of the run on this slow line; the CPU build works until then`,
          );
        }
        // A healthy build in use stays; a CPU build on a PC whose plan chose a better one is the only case that installs
        // over it (the CPU build stays beside it as the fallback until the new one has started).
        const upgrade =
          Boolean(have?.trusted) &&
          Boolean(have.backend) &&
          llamaRuntime.backendRank(planned) > llamaRuntime.backendRank(have.backend);
        const broken = Boolean(have) && have.marked && !have.trusted;
        // The installed build is older than the newest release the resolver read, and the decision made before the plan
        // printed (`decideLlamaUpdate`: the day's check, a release rolled back here, mains power) says to update it.
        const behind = Boolean(have?.trusted) && llamaUpdate?.state === "update";
        if (have && !upgrade && !broken && !behind) {
          const haveVersion = String(llamaRuntime.readBackend(root)?.version || "");
          const about = [haveVersion && `b${haveVersion.replace(/^b/i, "")}`, have.backend]
            .filter(Boolean)
            .join(", ");
          log(
            `[FRIDAY] ok       llama.cpp already installed at ${have.server}${about ? ` (${about})` : ""}`,
          );
          recordEngine(
            root,
            "llamacpp",
            {
              version: String(llamaRuntime.readBackend(root)?.version || ""),
              newest: pins.llamacpp?.tag || "",
              action: "reuse",
              path: have.server,
              home: "friday-runtime",
            },
            { env },
          );
        } else if (fetched && !fetched.ok && !upgrade && (!planned || planned === "cpu")) {
          /* the CPU zip failed and nothing better was planned: the download failure is already in the rows */
        } else {
          if (behind && !upgrade)
            log(
              `[FRIDAY] INFO     llama.cpp ${setupPlan.llamaUpdateWords(llamaUpdate)}; updating the ${llamaUpdate.backend} build${llamaUpdateWhy(llamaUpdate, env)}`,
            );
          const put = await installLlamaEngine(root, {
            facts: made?.facts,
            backend: planned,
            fetchModel,
            // The release the decision read is the one installed: no second read of the list, exactly the tag it named.
            llama: behind && llamaUpdate.pin ? { ...llama, pin: llamaUpdate.pin } : llama,
            ...(behind && !upgrade ? { tag: llamaUpdate.to } : {}),
            log,
            env,
            board: board === undefined && !download,
            ...(upgrade || behind ? { keepCurrent: have.backend } : {}),
            // An update of the build in use (same backend, newer release) stays on that backend: it never steps down, and
            // a CPU build is replaced by the newer CPU build (the chain without its CPU step would hold nothing to install).
            ...(behind && !upgrade && have.backend ? { only: have.backend } : {}),
          });
          const at = llamaJob ? rows.findIndex((row) => row.id === llamaJob.id) : -1;
          if (put.ok && at >= 0 && !rows[at].ok) rows[at] = { id: llamaJob.id, ok: true };
          // The GPU zips (and a CPU zip the pool did not bring) are fetched by the installer itself: they count too.
          // A fresh install and a decided update are in this call's plan; a backend upgrade or the repair of a broken build
          // is not, and the closing line names it.
          if (put.ok && put.bytes > 0)
            rows.push({
              id: `${llamaId}-engine`,
              ok: true,
              downloaded: true,
              bytes: put.bytes,
              ...(llamaJob || (behind && !upgrade)
                ? {}
                : { unplanned: broken ? "llama.cpp repair" : "llama.cpp update" }),
            });
          // A GPU build that did not start leaves the working CPU build in use: that is a notice, not a failure.
          if (put.ok) {
            const now = llamaRuntime.installedBuild(root);
            recordEngine(
              root,
              "llamacpp",
              {
                version: put.tag || pins.llamacpp?.tag || "",
                newest: pins.llamacpp?.tag || "",
                action: have ? "update" : "install",
                path: now?.server || "",
                home: "friday-runtime",
              },
              { env },
            );
          }
          const kept = !put.ok && (upgrade || (!llamaJob && behind)) && !strict(env);
          if (!put.ok && at >= 0 && !kept)
            rows[at] = { id: llamaJob.id, ok: false, error: put.error };
          // A present build whose update failed stays in use: the installer already said so (a notice, never a stop);
          // strict, or a broken build that could not be replaced, is a failure row.
          if (!put.ok && !llamaJob && !kept) {
            if (!put.kept)
              log(
                `[FRIDAY] ${strict(env) ? "FAIL    " : "NOTE    "} llama.cpp update did not finish (${put.error || "unknown error"})`,
              );
            rows.push({ id: llamaId, ok: false, error: put.error });
          }
        }
      }
      // A PC with no usable graphics part: its GPU llama.cpp build is one SKIP row with the plan's exact reason.
      if (!onlyIds && plan?.chat?.gpuSkipReason)
        rows.push({
          id: "llamacpp-gpu",
          item: "llama.cpp GPU build",
          ok: true,
          downloaded: false,
          skipped: true,
          state: "skipped",
          reason: plan.chat.gpuSkipReason,
        });
      if (!onlyIds && llamaServes(root))
        sayMainRunner(root, log, { newest: pins.llamacpp?.tag || "" });
      // Ollama is the second runner: its state is read and said after the main one is in place.
      const decision = onlyIds && !onlyIds.has("ollama-update") ? null : await planOllamaUpdate();
      if (ollamaOn() && ollamaFirst()) {
        try {
          const made1 = await ensureOllama(root, installer || null, {
            log,
            deps: ollamaDeps({ stage: "engine" }),
          });
          rows.push(...made1);
          ollamaStatus = { failed: made1.some((row) => row.id === "ollama" && !row.ok) };
        } catch (err) {
          const why = String((err && err.message) || err);
          log(
            `[FRIDAY] ${strict(env) ? "FAIL    " : "NOTE    "} ollama setup did not finish (${why})`,
          );
          rows.push({ id: "ollama", ok: false, error: why });
          ollamaStatus = { failed: true };
        }
      }
      // With the main runner in place a second runner that did not install is a note, never a blocker.
      if (llamaServes(root))
        for (const row of rows)
          if (!row.ok && (row.id === "ollama" || row.id === "ollama-setup")) row.optional = true;
      // A newer Ollama is a 1.6 GB installer: it comes right after the install, before any model is pulled.
      if (decision && !ollamaStatus.failed) {
        const ui = openBoard([
          {
            id: "ollama-update",
            approxBytes: Number(decision.newest.bytes) || APPROX_BYTES["ollama-setup"],
          },
        ]);
        try {
          const updated = await updateOllama({
            root,
            newest: decision.newest,
            current: existing.version,
            fetchModel,
            log: ui ? (line) => ui.say(line) : log,
            deps: {
              signed: async (file) =>
                electronModule.load("download-safety.cjs").authenticodeStatus(file),
              ...(existing.exe ? { ollamaExe: existing.exe } : {}),
              ...(ui ? { board: ui } : {}),
              ...ollama,
            },
          });
          if (updated.ok) {
            updatePolicy.markChecked("ollama", decision.policy);
            recordEngine(
              root,
              "ollama",
              {
                version: String(decision.newest.tag || "").replace(/^v/, ""),
                newest: String(decision.newest.tag || "").replace(/^v/, ""),
                action: "update",
                path: existing.exe || "",
                home: "machine",
              },
              { env },
            );
          }
          // The installer that arrived counts in the run tally (a kept one is 0).
          if (updated.ok && updated.bytes > 0)
            rows.push({ id: "ollama-update", ok: true, downloaded: true, bytes: updated.bytes });
        } catch {
          /* the version note is optional */
        }
        closeBoard(ui);
      }
    },

    /** The two chat models, one honest row each: the light and fast one first, then the best this PC carries. */
    async "ollama-models"() {
      const second = ollamaOn() && !ollamaStatus.failed && ollamaFirst();
      const files = chatFilesHere();
      if (!files && !second) return;
      if (
        onlyIds &&
        !onlyIds.has("ollama") &&
        !chatPullPlan(plan?.chat).some((model) => onlyIds.has(model.tag))
      )
        return;
      const announced = pullRows();
      const ui = announced.length ? openBoard(announced) : null;
      uiRef.current = ui;
      // The test-prompt results come after the pull rows: kept here and printed once the board is closed.
      const lateLines = [];
      const later = (line) => lateLines.push(line);
      try {
        ollamaRows = await ensureOllama(root, installer || null, {
          log: ui ? (line) => ui.say(line) : log,
          deps: ollamaDeps({
            stage: "models",
            ...(files ? { files } : {}),
            ...(second ? {} : { noOllama: true }),
            // A larger second model on a slow line waits for the end of the run (`runDeferredPulls`); not in a retry round.
            deferred: deferredPulls,
            deferOptional: !onlyIds,
            ...(ui ? { board: ui, later } : {}),
          }),
        });
      } catch (err) {
        const why = String((err && err.message) || err);
        log(
          `[FRIDAY] ${strict(env) ? "FAIL    " : "NOTE    "} ollama setup did not finish (${why})`,
        );
        ollamaRows = [{ id: "ollama", ok: false, error: why }];
      }
      closeBoard(ui);
      uiRef.current = null;
      for (const line of lateLines) log(line);
      // The engine stage already counted Ollama itself.
      rows.push(
        ...ollamaRows.filter(
          (row) => !(row.id === "ollama" && row.ok && rows.some((have) => have.id === "ollama")),
        ),
      );
    },

    /** The chat GGUF copy when Ollama cannot serve it; FRIDAY Core, recall and bge-m3 only when a caller names them. */
    async "local-models"() {
      rows.push(...(await runPool(jobs.filter((row) => row.phase === "local-models"))));
      // The chat model comes from Ollama's registry when that works. A planned tier has its own last road inside the pull
      // (pullChatModel: registry, hf.co, ModelScope, then the tier's own pinned GGUF with its SHA-256), so a pull that
      // still failed is a real failure of THAT tag: no other model is ever taken in its place, and a fast model that
      // arrived never hides a best model that did not. Only a run with no plan (the configured light Qwen) keeps the
      // old file copy of that one model, handed to Ollama under its tag.
      const small = OLLAMA_MODELS[0]?.tag;
      const extra = [];
      if (!plan?.chat && small) {
        let provided = ollamaRows.some((row) => row.id === small && row.ok);
        // This phase on its own (no pull ran in this process): what Ollama really holds says whether the model is there.
        if (!provided && !wanted.has("ollama-models") && ollamaOn()) {
          const held = await ollamaInstalled(ollama?.fetch || fetch);
          provided = Boolean(held && held.some((item) => item.name === small));
        }
        if (!provided && ollamaServesChat(env, platform) && enabled(env, "FRIDAY_PREFETCH_CHAT")) {
          const gguf = chatJob(root);
          let onDisk = alreadyThere(gguf);
          if (!onDisk) {
            log(
              `[FRIDAY] INFO     ${small} is not in Ollama; fetching the light Qwen GGUF copy (${small})`,
            );
            let result;
            const progress = printer(log, gguf.id);
            try {
              result = await fetchModel(gguf.job, progress, undefined);
            } catch (err) {
              result = { ok: false, error: String((err && err.message) || err) };
            }
            progress.end();
            onDisk = Boolean(result && result.ok);
            extra.push(
              onDisk
                ? { id: gguf.id, ok: true, downloaded: true, bytes: Number(result.bytes) || 0 }
                : { id: gguf.id, ok: false, error: (result && result.error) || "download failed" },
            );
          }
          const file = onDisk ? firstGguf(gguf.ready) : "";
          if (file && ollamaRows.some((row) => row.id === "ollama" && row.ok)) {
            const registered = await (ollama?.register || registerGguf)(
              small,
              file,
              statusPrinter(log, small),
            );
            if (registered.ok) {
              provided = true;
              log(`[FRIDAY] ok       ${small} registered with Ollama from the GGUF file`);
              extra.push({ id: small, ok: true, downloaded: false, via: "gguf" });
            } else {
              log(
                `[FRIDAY] INFO     ${small} is on disk as a GGUF file; Ollama did not register it (${registered.error}). FRIDAY loads the file with its own runner, and npm run doctor registers it again`,
              );
              provided = true;
              extra.push({ id: small, ok: true, downloaded: false, via: "gguf-file" });
            }
          }
        }
        // The pull that failed is replaced by the copy of that same model that arrived.
        if (provided)
          for (let at = rows.length - 1; at >= 0; at -= 1)
            if (rows[at].id === small && !rows[at].ok) rows.splice(at, 1);
      }
      rows.push(...extra);
    },

    /** The files the voice runners open (stage 7). The runners themselves are pip wheels, scripts/setup-python.cjs's. */
    async "voice-runtimes"() {
      rows.push(...(await runPool(jobs.filter((row) => row.phase === "voice-runtimes"))));
    },

    /** The small helper models and language packs: voice activity, turn taking, wake word, noise and punctuation. */
    async "voice-packs"() {
      rows.push(...(await runPool(jobs.filter((row) => row.phase === "voice-packs"))));
    },

    /** The ears (fast and best, per language), English streaming speech and the voice. */
    async "voice-models"() {
      rows.push(
        ...(await runPool(
          jobs.filter((row) => row.phase === "voice-models"),
          { moonshine: true },
        )),
      );
      for (const row of planSkippedRows(voicePlan, jobs)) {
        rows.push(row);
      }
    },
  };

  // Presence is a stat, never a hash: a file in its place at its pinned size. Ollama and the Core job answer from what
  // they hold right now.
  const presence = async (name) => {
    const list = jobs.filter((row) => row.phase === name && !row.skipReason);
    const here = (row) => {
      if (row.kind === "installer") return Boolean(existing.installed) || fs.existsSync(row.ready);
      if (row.kind === "pinned") {
        // A helper resolved from its source is judged by the size it resolved to, the rule alreadyThere uses: its size
        // hint is a planning number, so a newer file of another size still leaves the phase stamp fresh.
        const resolved = resolvedHelperFits(row);
        if (resolved !== null) return resolved && voiceWeights.fileSize(row.ready) > 0;
        try {
          const want = Number(row.job.sources[0]?.bytes) || 0;
          const size = fs.statSync(row.ready).size;
          return want ? size === want : size > 0;
        } catch {
          return false;
        }
      }
      return alreadyThere(row);
    };
    let count = list.filter(here).length;
    let ok = count === list.length;
    if (name === "voice-models" && moonshineWanted && !moonshineSkip) {
      const moon = voiceWeights.fileSetReady(root, MOONSHINE_ID);
      ok = ok && moon;
      if (moon) count += 1;
    }
    if (name === "engines" && list.some((row) => row.kind === "archive")) {
      ok = ok && llamaRuntime.installed(root);
    }
    if (name === "engines") {
      // A runner already held has no job, so it is counted here: a stage that verified two runners is not "0 kept".
      const held =
        (existing.installed ? 1 : 0) +
        ((llamaCppWanted(env, platform, plan?.llama) ||
          llamaCppPresentChecked(env, platform, plan?.llama, null)) &&
        llamaRuntime.installed(root)
          ? 1
          : 0);
      count = Math.max(count, held);
    }
    if (name === "ollama-models" || name === "local-models") {
      const held = ollamaOn() ? await ollamaUp(ollama?.fetch || fetch) : null;
      if (name === "ollama-models") {
        const tags = chatPullPlan(plan?.chat).map((model) => model.tag);
        const fileHere = (tag) => {
          try {
            return Boolean(chatFilesHere() && chatFilesOf().find(tag, { root, env }));
          } catch {
            return false;
          }
        };
        ok = tags.every((tag) => (held && held.has(tag)) || fileHere(tag));
        count = tags.length;
        if (!tags.length && plan?.chat?.action === "keep") {
          // Nothing to pull: the chat models this PC keeps, and that Ollama holds, are the ones verified.
          const kept = new Set(
            [plan.chat.fastModel?.tag, plan.chat.bestModel?.tag, plan.chat.tag].filter(Boolean),
          );
          count = [...kept].filter((tag) => (held && held.has(tag)) || fileHere(tag)).length;
        }
      }
    }
    return { ok, count };
  };
  const noticeIdsOf = (name) => [
    ...jobs.filter((row) => row.phase === name).map((row) => row.id),
    ...(name === "engines" ? ["ollama", "ollama-setup", "llamacpp-runtime"] : []),
    ...(name === "ollama-models" ? chatPullPlan(plan?.chat).map((model) => model.tag) : []),
    ...(name === "voice-models" ? [MOONSHINE_ID] : []),
  ];
  const phaseOwnsRetry = (name) => {
    if (jobs.some((row) => row.phase === name)) return true;
    if (name === "engines")
      return [...RUNTIME_ROWS].some((id) => id !== "ollama-answers" && onlyIds.has(id));
    if (name === "ollama-models")
      return (
        onlyIds.has("ollama") || chatPullPlan(plan?.chat).some((model) => onlyIds.has(model.tag))
      );
    if (name === "local-models") return onlyIds.has(OLLAMA_MODELS[0]?.tag);
    if (name === "voice-models") return moonshineWanted;
    return false;
  };
  const stampers =
    stamps && typeof stamps === "object"
      ? phaseStamps(root, { env, stamps, pc: plan?.pc || null, presence, noticeIds: noticeIdsOf })
      : null;
  for (const name of PHASES) {
    if (!wanted.has(name)) continue;
    // A retry round runs only the phases that own one of the rows it was asked for, and prints nothing else.
    if (onlyIds && !phaseOwnsRetry(name)) continue;
    // These phases are only their jobs. voice-runtimes has none here (the runners are scripts/setup-python.cjs's, which
    // wrote its tally and stamp): running it would settle an empty list over that record.
    if (JOB_ONLY_PHASES.has(name) && !jobs.some((row) => row.phase === name)) continue;
    if (stampers) {
      const hit = await stampers.fresh(name);
      // The stamp says this PC was verified minutes ago, not that the release feed has stood still: a newer official
      // llama.cpp build than the one here runs the phase (its own update path keeps the old build until the new one starts).
      // The engines phase then names the update itself (an INFO line with the size), once.
      const behind =
        hit && name === "engines" && llamaUpdate?.state === "update" ? llamaUpdate.words : "";
      if (hit && !behind) {
        log(hit);
        continue;
      }
    }
    const before = rows.length;
    await runPhase[name]();
    if (stampers) {
      const fresh = rows.slice(before);
      const held = fresh.length ? null : await presence(name);
      stampers.settle(name, fresh, held?.ok ? held.count : 0);
    }
  }
  // The chat models that waited for the end of the run (a slow line, a second, larger model). Under setup the tags are handed to
  // its last model step (`--phase deferred-pulls`, after the voice, the EXE packs and the tuning kit); a run by hand pulls them here.
  if (root && !onlyIds) {
    const runId = String(env.FRIDAY_RUN_ID ?? "").trim();

    const modelPhase = wanted.has("ollama-models") || wanted.has("local-models");
    if (
      String(env.FRIDAY_DEFERRED_PULLS ?? "").trim() === "last-step" &&
      modelPhase &&
      !wanted.has("deferred-pulls")
    ) {
      writeDeferredPulls(root, runId, [
        ...readDeferredPulls(root, runId).filter((one) => one.engine),
        ...deferredPulls.map((one) => ({ tag: one.tag, role: one.role })),
      ]);
      deferredPulls.length = 0;
    } else if (wanted.has("deferred-pulls")) {
      const kept = readDeferredPulls(root, runId);
      const known = new Set(deferredPulls.map((one) => one.tag));
      for (const one of kept)
        if (one.engine) lateEngine = String(one.engine);
        else if (!known.has(one.tag)) deferredPulls.push(one);
      // The promise is taken up once: a pull that fails is a notice with its own repair, not a record that returns every run.
      if (kept.length) writeDeferredPulls(root, runId, []);
    }
    // The waiting llama.cpp build is one row of the same record (`engine`): the runner step leaves it before the model step.
    if (
      lateEngine &&
      String(env.FRIDAY_DEFERRED_PULLS ?? "").trim() === "last-step" &&
      !wanted.has("deferred-pulls")
    ) {
      writeDeferredPulls(root, runId, [
        { tag: `llama.cpp:${lateEngine}`, role: "engine", engine: lateEngine },
        ...readDeferredPulls(root, runId).filter((one) => !one.engine),
      ]);
      lateEngine = "";
    }
  }
  // The chat models that waited for the end of the run: pulled now, after everything the run needs to work, each one optional
  // (a failure is a notice with `ollama pull <tag>`, and the retry rounds ask again).
  if (lateEngine && !onlyIds) {
    const inUse = llamaRuntime.installedBuild(root);
    const put = await installLlamaEngine(root, {
      facts: made?.facts,
      backend: lateEngine,
      fetchModel,
      llama,
      log,
      env,
      board: board === undefined && !download,
      ...(inUse?.trusted ? { keepCurrent: inUse.backend || "cpu" } : {}),
    });
    rows.push(
      put.ok
        ? {
            id: "llamacpp-gpu",
            ok: true,
            downloaded: put.bytes > 0,
            bytes: Number(put.bytes) || 0,
          }
        : { id: "llamacpp-gpu", ok: false, error: put.error, optional: true },
    );
  }
  const lateSecond = ollamaOn() && !ollamaStatus.failed;
  if (deferredPulls.length && !onlyIds && (lateSecond || chatFilesHere())) {
    const tags = new Set(deferredPulls.map((one) => one.tag));
    log(
      `[FRIDAY] INFO     the rest of the chat models waited for the end of the run: ${[...tags].join(", ")}`,
    );
    const announced = pullRows().filter((row) => tags.has(row.id));
    const ui = announced.length ? openBoard(announced) : null;
    uiRef.current = ui;
    const lateLines = [];
    try {
      const more = await ensureOllama(root, installer || null, {
        log: ui ? (line) => ui.say(line) : log,
        deps: ollamaDeps({
          stage: "models",
          ...(chatFilesHere() ? { files: chatFilesHere() } : {}),
          ...(lateSecond ? {} : { noOllama: true }),
          pullOnly: tags,
          optionalTags: tags,
          deferOptional: false,
          ...(ui ? { board: ui, later: (line) => lateLines.push(line) } : {}),
        }),
      });
      closeBoard(ui);
      for (const line of lateLines) log(line);
      for (const next of more) {
        if (next.id === "ollama") continue;
        const at = rows.findIndex((row) => row.id === next.id && row.deferred);
        if (at >= 0) rows.splice(at, 1, next);
        else rows.push(next);
      }
    } catch (err) {
      closeBoard(ui);
      log(
        `[FRIDAY] NOTE     the models that waited did not finish (${String((err && err.message) || err)}); ${CHAT_FILES_REPAIR} finishes them`,
      );
    }
    uiRef.current = null;
  }
  if (candidatesWanted) await runCandidates();
  if (board && sharedStarted) board.stop();
  return rows;
}

/** "b13524" for a llama.cpp build number or tag written either way ("13524", "b13524", "13524.0"). */
const llamaTag = (value) => {
  const plain = String(value ?? "")
    .trim()
    .replace(/^b(?=\d)/i, "")
    .split(".")[0];
  return /^\d+$/.test(plain) ? `b${plain}` : String(value ?? "").trim();
};

/**
 * The words naming a newer official llama.cpp build than the one installed, or "" when it is current, the release was not
 * read (offline, resolver down, or no check was due today) or updates are switched off. The build number is compared as a
 * number; both builds are named as b-tags.
 */
function llamaCppBehind(root, pins, env = process.env) {
  try {
    if (updatePolicy.mode(env) === "off" || pins?.llamacpp?.ok !== true) return "";
    const installed = llamaRuntime.readBackend(root)?.version;
    const have = Number(
      String(installed || "")
        .replace(/^b/i, "")
        .split(".")[0],
    );
    const newest = Number(
      String(pins.llamacpp.version || "")
        .replace(/^b/i, "")
        .split(".")[0],
    );
    if (!(have > 0) || !(newest > have)) return "";
    return `llama.cpp ${llamaTag(installed)} is older than the newest official release ${llamaTag(pins.llamacpp.tag || pins.llamacpp.version)}`;
  } catch {
    return "";
  }
}

/** "45 min" / "3 h" for an age in milliseconds. */
const ageText = (ms) =>
  ms >= 3_600_000
    ? `${Math.round(ms / 3_600_000)} h`
    : `${Math.max(1, Math.round(ms / 60_000))} min`;

/**
 * Why a llama.cpp build that is here and starts is NOT compared with the newest release in this call, or "" when it is:
 *   - Doctor's models step (FRIDAY_RUNNER_UPDATE=doctor-step): Doctor's runner step owns the update of a working runner;
 *   - the owner set a hold and the build is younger than it (scripts/runners-status.cjs `llamaUpdateHold`:
 *     FRIDAY_LLAMACPP_UPDATE_DAYS, a number of days from its install; none by default; FRIDAY_SETUP_UPDATE=1 or
 *     FRIDAY_FORCE=1 checks now);
 *   - the day's check already ran (scripts/update-policy.cjs topic "llamacpp", shared by setup, Doctor and the build;
 *     FRIDAY_SETUP_UPDATE=1 checks now).
 * A build that does not start (no trusted marker) is always checked: that is a repair. Never throws.
 */
function llamaCheckWaits(root, env = process.env, policy = { env }, now = Date.now()) {
  try {
    const have = llamaRuntime.installedBuild(root);
    if (!have?.trusted) return "";
    const tag = llamaTag(llamaRuntime.readBackend(root)?.version) || "the installed build";
    if (String(env.FRIDAY_RUNNER_UPDATE ?? "").trim() === "doctor-step")
      return `llama.cpp ${tag} is here and starts; Doctor's runner step compares it with the newest release`;
    if (updatePolicy.mode(env) !== "daily" || String(env.FRIDAY_FORCE ?? "").trim() === "1")
      return "";
    const hold = require("./runners-status.cjs").llamaUpdateHold(root, { env, now, build: have });
    if (hold) return `llama.cpp ${tag} kept: ${hold.text}`;
    if (updatePolicy.due("llamacpp", { ...policy, now })) return "";
    let at = NaN;
    try {
      at = Date.parse(
        JSON.parse(fs.readFileSync(updatePolicy.stampFile(policy.root), "utf8")).llamacpp,
      );
    } catch {
      /* the age is a courtesy */
    }
    const seen = updatePolicy.readNewest("llamacpp", policy)["llama.cpp"];
    return `llama.cpp ${tag} kept; the newest release was checked ${Number.isFinite(at) ? `${ageText(Math.max(0, now - at))} ago` : "today"}${seen ? ` (it was ${llamaTag(seen)})` : ""}, once a day (FRIDAY_SETUP_UPDATE=1 checks now)`;
  } catch {
    return "";
  }
}

/**
 * What to do with a llama.cpp build that is here, starts, and is older than the newest release the resolver read (`pins`):
 *   null                       current (or nothing comparable)
 *   { state: "kept", line }    that very release was rolled back on this PC (runtime/runner-update-failed.json, written by
 *                              Doctor's runner step); it waits for a newer one (FRIDAY_FORCE=1 or FRIDAY_DOCTOR_FULL=1 tries it)
 *   { state: "waits", line }   on battery or a metered line (the one rule of Doctor's runner step)
 *   { state: "update", words, from, to, backend, pin, bytes, keptBytes }
 * For an update the full release (every Windows zip with its digest) is read once, here, and handed to the installer, so
 * exactly the release named is installed (`pin`, `to`); `bytes` is what the build of the backend in use downloads, a
 * cudart zip already on this PC counted as 0 (`keptBytes`). `llama.pin` and `llama.resolveLatest` stand in for the read
 * (tests). Never throws.
 */
async function decideLlamaUpdate(root, { pins, env = process.env, facts = null, llama = {} } = {}) {
  try {
    const words = llamaCppBehind(root, pins, env);
    const have = llamaRuntime.installedBuild(root);
    if (!words || !have?.trusted) return null;
    const backend = have.backend || "cpu";
    const from = llamaTag(llamaRuntime.readBackend(root)?.version);
    const newest = llamaTag(pins.llamacpp.tag || pins.llamacpp.version);
    const retry =
      String(env.FRIDAY_FORCE || "").trim() === "1" ||
      String(env.FRIDAY_DOCTOR_FULL || "").trim() === "1";
    const tried = require("./runners-status.cjs").readFailed(root).llamacpp;
    if (
      !retry &&
      tried &&
      llamaTag(tried.tag) === newest &&
      (!tried.backend || tried.backend === backend)
    )
      return {
        state: "kept",
        line: `llama.cpp ${from} stays: ${newest} did not update here on ${String(tried.at || "").slice(0, 10) || "an earlier run"} (${tried.reason || "rolled back"}); it waits for a newer release (FRIDAY_FORCE=1 tries it again)`,
      };
    const allowed = require("./doctor-probes.cjs").runnerUpdateAllowed(root);
    if (!allowed.ok)
      return {
        state: "waits",
        line: `llama.cpp ${from} stays: ${newest} is out, the update waits (${allowed.why})`,
      };
    const read =
      llama.pin ||
      (await engineInstall.resolvedLlamaPin({
        root,
        ...(llama.resolveLatest ? { resolveLatest: llama.resolveLatest } : {}),
      })) ||
      engineInstall.llamaFullPin();
    // Exactly the release the resolver named; a list read a minute later that already starts with a newer build is
    // walked back to it. A list that does not hold it (older than the answer) leaves the installer to say so.
    const pin = read ? engineInstall.pinForTag(read, newest) : null;
    const sized = pin ? await engineInstall.llamaDownloadPlan(root, pin, { facts, backend }) : null;
    return {
      state: "update",
      words,
      from,
      to: newest,
      backend,
      pin,
      bytes: sized ? sized.bytes : 0,
      keptBytes: sized ? sized.keptBytes : 0,
      ...(Number(have.installedAt) > 0 ? { installedAt: Number(have.installedAt) } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Why a working llama.cpp build is replaced now, for the end of the update line: " (installed 9 days ago;
 * FRIDAY_LLAMACPP_UPDATE_DAYS=3 keeps a working build 3 days)" when the owner set a hold, " (FRIDAY_SETUP_UPDATE=1 or
 * FRIDAY_FORCE=1 asked for the newest now)", or "" (the default: the newest release, checked once a day).
 */
function llamaUpdateWhy(update, env = process.env, now = Date.now()) {
  try {
    if (
      updatePolicy.mode(env) === "force" ||
      String(env.FRIDAY_FORCE ?? "").trim() === "1" ||
      String(env.FRIDAY_DOCTOR_FULL ?? "").trim() === "1"
    )
      return " (FRIDAY_SETUP_UPDATE=1 or FRIDAY_FORCE=1 asked for the newest now)";
    const runners = require("./runners-status.cjs");
    const days = runners.llamaUpdateDays(env);
    const at = Number(update?.installedAt);
    if (!(days > 0) || !(at > 0) || now < at) return "";
    const age = now - at;
    const words =
      age >= 2 * 86_400_000 ? `${Math.round(age / 86_400_000)} days` : ageText(Math.max(0, age));
    return ` (installed ${words} ago; FRIDAY_LLAMACPP_UPDATE_DAYS=${days} keeps a working build ${days} day${days === 1 ? "" : "s"})`;
  } catch {
    return "";
  }
}

/**
 * The plan with the llama.cpp update this run will make, counted with its real bytes (a cudart zip already on this PC, or
 * held by the build in use, counts 0), for the plan printed and recorded at the START of setup, Doctor and the build: the
 * same decision the engines phase takes later (`llamaCheckWaits`, then `decideLlamaUpdate`), so "Download vs plan" holds
 * the update. Only a present build that starts and whose check is due reads the release; nothing is stamped here (the
 * engines phase records the check when it acts). Any failure leaves the plan as it was. Never throws.
 */
async function withPendingLlamaUpdate(
  root,
  plan,
  {
    env = process.env,
    facts = null,
    platform = process.platform,
    resolveRunner,
    llama = {},
    policyRoot,
  } = {},
) {
  try {
    if (!root || !plan?.llama || plan.llama.update) return plan;
    // Updates switched off (CI, FRIDAY_OFFLINE=1, FRIDAY_SETUP_UPDATE=0) never read the release: the plan stays offline.
    if (updatePolicy.mode(env) === "off") return plan;
    if (!llamaCppPresentChecked(env, platform, plan.llama, null)) return plan;
    const policy = { env, ...(policyRoot ? { root: policyRoot } : {}) };
    if (llamaCheckWaits(root, env, policy)) return plan;
    const got = await (resolveRunner || engineInstall.resolveRunner)("llamacpp", { root });
    if (!got?.ok) return plan;
    const decision = await decideLlamaUpdate(root, { pins: { llamacpp: got }, env, facts, llama });
    return decision?.state === "update" ? setupPlan.withLlamaUpdate(plan, decision) : plan;
  } catch {
    return plan;
  }
}

/** The plan THIS call made (with a pending llama.cpp update counted): the closing line compares against it. */
const thisCall = { plan: null };

/** Does a model that cannot be fetched fail the step? Off by default: it is a notice (opt in with FRIDAY_SETUP_STRICT=1). */
function strict(env = process.env) {
  return setupNotices.isStrict(env);
}

const JOB_ONLY_PHASES = new Set(["voice-runtimes", "voice-packs"]);

const RUNTIME_ROWS = new Set([
  "ollama",
  "ollama-setup",
  "ollama-answers",
  "ollama-update",
  "llamacpp-runtime",
  "llamacpp-gpu",
  "llama-answers",
]);

/** The kind of a row for the notice record: a runtime, a voice file (speech, voice, helpers) or a chat model. */
function noticeKind(row) {
  if (RUNTIME_ROWS.has(row.id)) return "runtime";
  // The speech tier's own files (Kokoro, Lekhani, the phonemiser data) are voice files whatever the Install Manager lists.
  try {
    if (voicePins.planPinFor(row.id) || voicePins.dataPinFor(row.id)) return "voice";
    const voiceIds = new Set([
      ...voiceWeights.pinnedJobs().map((job) => job.id),
      ...voiceWeights.modelRegistry().map((item) => item.catalogId),
      TTS_MODEL.id,
      "moonshine-en",
    ]);
    if (voiceIds.has(row.id) || /^stt-/.test(row.id)) return "voice";
  } catch {
    /* an unreadable registry leaves the row a model */
  }
  return "model";
}

/**
 * The Install Manager row that finishes a failed row: `voice:<catalogId>` for a speech or voice file, `model:ollama:<tag>`
 * for a chat model, `engine:llama.cpp` for its runtime; "" when the Install Manager has no row for it (Ollama itself).
 */
function installManagerIdOf(row, kind) {
  if (typeof row.installManagerId === "string") return row.installManagerId;
  const size = /^stt-(.+)$/.exec(row.id)?.[1];
  if (size && voiceWeights.STT_CATALOG[size]) return `voice:${voiceWeights.STT_CATALOG[size]}`;
  if (kind === "voice") {
    try {
      const known = new Set(voiceWeights.modelRegistry().map((item) => item.catalogId));
      return known.has(row.id) ? `voice:${row.id}` : "";
    } catch {
      return "";
    }
  }
  if (kind === "model") return `model:ollama:${row.id}`;
  return row.id === "llamacpp-runtime" || row.id === "llamacpp-gpu" ? "engine:llama.cpp" : "";
}

/** The reason setup-python.cjs gives its model:setup notice when this step failed as a whole (the same text clears it). */
const MODEL_STEP_UNFINISHED = "the model step did not finish";

/** The notice of one failed row (see scripts/setup-notices.cjs); the Install Manager id finishes it from inside FRIDAY. */
function noticeOf(row) {
  const kind = row.noticeKind || noticeKind(row);
  return {
    id: row.noticeId || `${kind}:${row.id}`,
    kind,
    label: row.id,
    reason: clipWords(row.error || "did not finish", 160),
    installManagerId: installManagerIdOf(row, kind),
    repair: row.repair || "npm run setup:python",
    // A piece that called itself optional (its own NOTE line says that setup goes on) is SKIPPED in the closing
    // table and never counted as a failure.
    ...(row.optional === true ? { optional: true } : {}),
    // A refused redirect (a moved repository, a blocked host) fails the same way on every retry of this run: the
    // Doctor ladder does not repeat it. A dropped line, a timeout, a rate limit or a bad checksum is never permanent.
    ...(row.cause === "redirect" ? { permanent: true } : {}),
  };
}

/**
 * Every failed row (an optional one too) becomes one NOTICE line and one entry of the notice record; every row that
 * verified clears its older entry. Never throws, never changes the rows. Returns the notices recorded.
 */
function recordRowNotices(rows, { root, log = console.log, print = true } = {}) {
  const recorded = [];
  try {
    const before = setupNotices.readNotices(root);
    const open = new Set(before.map((entry) => entry.id));
    // The step came back with its rows: an older "the model step crashed" notice no longer holds, and the
    // "model step did not finish" notice of setup:python goes once no row failed.
    if (open.has("model:step")) setupNotices.clearNotice("model:step", { root });
    const finished = before.find((entry) => entry.id === "model:setup");
    if (
      finished &&
      finished.reason === MODEL_STEP_UNFINISHED &&
      (rows || []).every((r) => !r || r.ok)
    )
      setupNotices.clearNotice("model:setup", { root });
    for (const row of rows || []) {
      if (!row || !row.id) continue;
      const entry = noticeOf(row);
      if (row.ok) {
        if (!row.skipped && !row.deferred && open.has(entry.id))
          setupNotices.clearNotice(entry.id, { root });
        // The speech weights are on disk: the "faster-whisper model is not cached" notice no longer holds.
        if (
          !row.skipped &&
          !row.deferred &&
          /^stt-/.test(row.id) &&
          open.has("voice:whisper-model")
        )
          setupNotices.clearNotice("voice:whisper-model", { root });
        continue;
      }
      setupNotices.recordNotice(entry, { root, log, print });
      recorded.push(entry);
    }
  } catch {
    /* the record is best effort: a full disk never stops the step */
  }
  return recorded;
}

const MIRROR_HOST = "hf-mirror.com";

/**
 * The host a row is fetched from, for the line that names it: the first source with a url (a llama.cpp zip is
 * github.com), a Hugging Face repo, else the official llama.cpp host for a llama.cpp row and Hugging Face for the rest.
 */
function sourceHostName(sources, modelId) {
  for (const source of Array.isArray(sources) ? sources : []) {
    try {
      return new URL(String(source?.url)).hostname;
    } catch {
      /* not a url source: the next one */
    }
  }
  return /^llama\.cpp$/i.test(String(modelId || "")) ? "github.com" : "huggingface.co";
}

/**
 * The mirror roads of a helper job (`resolveId` sources), as plain url sources that carry the resolved official SHA-256
 * and size. Empty when the resolver cannot answer or lists no digest for the file: nothing is mirrored on trust.
 */
async function helperMirrorSources(sources) {
  let settled;
  try {
    settled = await voiceWeights.settleHelperSources(sources, { mirror: true });
  } catch {
    return [];
  }
  return settled.sources
    .filter(
      (source) =>
        source?.resolveId &&
        source.record &&
        /^https:\/\/hf-mirror\.com\//.test(String(source.url)),
    )
    .map((source) => ({
      kind: "url",
      url: source.url,
      sha256: source.record.sha256,
      bytes: Number(source.record.size),
      label: source.label,
      ...(typeof source.fileName === "string" ? { fileName: source.fileName } : {}),
    }));
}

/**
 * A pinned file that could not be reached because its host did not answer is tried ONCE more through the opt-in mirror
 * (the same urls at the same commit, `voiceWeights.withOptInMirrors`). The downloader still checks the SHA-256 and the
 * size, so a wrong copy is refused and never kept; a source with no pinned digest is not mirrored. Returns the new
 * result, or the first one when nothing applies or the mirror failed too.
 */
async function retryViaMirror(
  row,
  result,
  { fetchModel, progress, env = process.env, say = console.log } = {},
) {
  if (!row || (result && result.ok) || typeof fetchModel !== "function") return result;
  if (String(env.FRIDAY_HF_MIRROR || "") === "1" || !looksTransient(result && result.error))
    return result;
  // A refused redirect fails the same way through the mirror: the resolver asks the same host first.
  if (result && result.cause === "redirect") return result;
  const sources = Array.isArray(row.job?.sources) ? row.job.sources : [];
  const mirrored = voiceWeights.withOptInMirrors(sources, { FRIDAY_HF_MIRROR: "1" });
  let extra = mirrored.slice(sources.length);
  // A helper names its file by resolver id: the commit and the digest are known only after the resolver has answered,
  // so the mirror road is built from that record (the commit address on the mirror host, the official SHA-256).
  if (!extra.length && sources.some((source) => source?.resolveId))
    extra = await helperMirrorSources(sources);
  if (
    !extra.length ||
    !extra.every((source) => /^[0-9a-f]{64}$/i.test(String(source.sha256 || "")))
  )
    return result;
  const host = sourceHostName(sources, row.job?.modelId);
  // The allowance belongs to this one call (and what it awaits), never to the process environment: rows that run
  // in parallel cannot leave the opt-in switch on, and a row that did not retry never sees it.
  let next;
  try {
    next = await electronModule
      .load("download-safety.cjs")
      .withOptInMirror(() => fetchModel({ ...row.job, sources: extra }, progress, undefined));
  } catch (err) {
    next = { ok: false, error: String((err && err.message) || err) };
  }
  if (next && next.ok) {
    say(`[FRIDAY] NOTICE: ${host} did not answer; used ${MIRROR_HOST}`);
    return next;
  }
  return result;
}

/**
 * The "this PC" block of a plan. FRIDAY Core, recall and bge-m3 are not in it: the app fetches them through `prefetchCore`.
 */
function planLines(plan, opts = {}) {
  const lines = setupPlan
    .describePlan(plan)
    .map((line) =>
      plan?.probeFailed && /^\[FRIDAY\] INFO {5}graphics: /.test(line)
        ? "[FRIDAY] INFO     graphics: unknown (the hardware probe failed); planned as if there were no GPU, so nothing GPU-only is downloaded"
        : line,
    );
  return lines;
}

/** The parts of the PC that make a different plan, rounded so free memory and the line never change it. */
function pcFingerprint(pc) {
  const crypto = require("node:crypto");
  const gpu = pc?.gpu || null;
  const stable = {
    ram: Math.round(Number(pc?.ramGb) || 0),
    gpu: gpu ? [gpu.name, Math.round(Number(gpu.vramGb) || 0), gpu.computeCap, gpu.driver] : null,
    cuda: [Boolean(pc?.cudaDriver), pc?.cudaVersion || null, Boolean(pc?.cudaLibs)],
    cpu: [Boolean(pc?.avx2), Boolean(pc?.avx512), Boolean(pc?.vulkan)],
    integratedOnly: Boolean(pc?.integratedOnly),
  };
  return crypto.createHash("sha256").update(JSON.stringify(stable)).digest("hex").slice(0, 16);
}

/** Does the recorded plan already carry its download total? */
function planRecordHasTotal(root) {
  try {
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "setup-plan.json"), "utf8"),
    );
    return Number.isFinite(record?.download?.totalBytes);
  } catch {
    return false;
  }
}

/**
 * <root>/runtime/setup-plan.json {schema 2, at, fingerprint, pcIdentity, stamp, runStarted, runId, pc, planData, table,
 * download, plannedFor, lastSeen}: THE plan of this PC, the one record Doctor, the build and every later step read instead
 * of planning again. `planData` is `toJSON(plan)` (the required rows with id, kind, action, status, reason, bytes);
 * `pcIdentity` is the stable identity of the PC record it was made from and `stamp` the installed state it was made for
 * (readPlanSync accepts the record while both still match). `plannedFor` is what SETUP planned for and is written only by a
 * setup call; a replan by Doctor refreshes `lastSeen` and the rest, never `plannedFor`. Best effort; never throws. Returns
 * the record, or null when nothing was written. With FRIDAY_PLAN_READONLY=1 (Doctor and the build) nothing is written
 * unless `force` is set (the one replan after this PC changed). The download total is written ONCE per setup run: while
 * FRIDAY_RUN_STARTED is the same as the record's `runStarted`, a later plan (the delta of Step 5, a quiet record) updates
 * the table (its rows, the `Skipped` ones too) and keeps the first `download`, so the start table, the closing line and
 * the delta never disagree.
 */
/** `{ drive, freeGb }` the plan was made against (the FRIDAY drive's free space from the plan's PC facts), or null. */
function planDisk(root, plan) {
  try {
    const free = Number(plan?.pc?.diskFreeGb);
    if (!Number.isFinite(free)) return null;
    return { drive: path.parse(path.resolve(root)).root || "", freeGb: Math.round(free * 10) / 10 };
  } catch {
    return null;
  }
}

function writePlanRecord(
  root,
  plan,
  { now = new Date().toISOString(), env = process.env, scope, force = false, stamp } = {},
) {
  try {
    if (!root || !plan || !plan.pc) return null;
    if (String(env.FRIDAY_PLAN_READONLY ?? "") === "1" && !force) return null;
    const runStarted = String(env.FRIDAY_RUN_STARTED || "");
    const runId = String(env.FRIDAY_RUN_ID || "");
    let firstDownload = null;
    let printedBefore = [];
    let plannedBefore = null;
    {
      try {
        const before = JSON.parse(
          fs.readFileSync(path.join(root, "runtime", "setup-plan.json"), "utf8"),
        );
        plannedBefore = before?.plannedFor || null;
        // No run id (a step run alone): the rows printed by an earlier standalone step are kept, not dropped.
        if (!runStarted && !before?.runStarted && Array.isArray(before?.printed))
          printedBefore = before.printed;
        if (before?.runStarted === runStarted && Number.isFinite(before?.download?.totalBytes))
          firstDownload = before.download;
        if (before?.runStarted === runStarted && Array.isArray(before?.printed))
          printedBefore = before.printed;
      } catch {
        /* no record of this run yet: this plan is the first */
      }
    }
    const fingerprint =
      typeof setupPlan.planFingerprint === "function"
        ? String(setupPlan.planFingerprint(plan))
        : pcFingerprint(plan.pc);
    // `table` is the plan as rows, so `--plan --delta` can print only what changed since this record.
    const planData = { ...setupPlan.toJSON(plan), pc: plan.pc };
    const pcIdentity = readStoredPcRecord(root)?.fingerprint || null;
    const seen = { at: now, fingerprint };
    const record = {
      schema: 2,
      at: now,
      fingerprint,
      pcIdentity,
      stamp: stamp !== undefined ? stamp : planInstalledStamp(root, env),
      pc: plan.pc,
      planData,
      // The ModelSpec rows of the chosen chat models for the run-time load manager (resource-governor getPlannedSpecs).
      specs:
        typeof setupPlan.specsFromPlan === "function"
          ? setupPlan.specsFromPlan(plan, {
              headerFacts: electronModule.load("gguf-header.cjs").readRecorded(root),
            })
          : [],
      // What setup planned for: only a setup call writes it (a forced replan keeps the one setup made).
      plannedFor: force && plannedBefore ? plannedBefore : { ...seen, pc: plan.pc },
      lastSeen: seen,
      table: planItems(plan, { root }),
      // The rows this run has printed so far: a scoped print adds its rows; the unscoped print is the two tables, so each step prints its own rows once.
      printed: scope
        ? [
            ...printedBefore.filter(
              (row) =>
                !scopeItems(planItems(plan, { root }), scope, printedBefore).some(
                  (n) => n.item === row.item && n.choice === row.choice,
                ),
            ),
            ...scopeItems(planItems(plan, { root }), scope, printedBefore),
          ]
        : [],
      // What this PC does not get and why (data for the Doctor), and what it gets.
      decisions: decisionsOf(plan),
      chosen: chosenOf(plan),
      // The OLLAMA_* settings of this PC's plan, read by electron/ollama-env.cjs when FRIDAY starts Ollama.
      ollamaEnv: plan.chat?.settings?.env ?? {},
      // The free space and the drive the plan was sized against: a download gate that reads the disk again later (live
      // statfs) and Doctor compare against this figure, so "fits" and "refused" are never two unrelated numbers.
      disk: planDisk(root, plan),
      ...(runStarted ? { runStarted } : {}),
      ...(runId ? { runId } : {}),
      // The one download total of the plan, read by the closing steps of setup ("plan Y GB") without re-planning.
      ...(firstDownload
        ? { download: firstDownload }
        : plan.download && Number.isFinite(plan.download.totalBytes)
          ? {
              download: {
                totalBytes: plan.download.totalBytes,
                byStage: Array.isArray(plan.download.byStage)
                  ? plan.download.byStage.map((s) => ({
                      stage: s.stage,
                      bytes: s.bytes,
                      ...(s.phases && typeof s.phases === "object"
                        ? { phases: { ...s.phases } }
                        : {}),
                    }))
                  : [],
                // What the named picks still fetched when this total was made: the closing table nets the picks off the
                // total with THIS number, because by then the picks are held and would read as fetching nothing.
                picksFetchBytes: chosenOf(plan).reduce(
                  (n, row) => n + (Number(row.fetchBytes ?? row.sizeBytes) || 0),
                  0,
                ),
              },
            }
          : {}),
    };
    const file = path.join(root, "runtime", "setup-plan.json");
    require("./atomic-json.cjs").atomicWriteJson(file, record);
    // The decisions are written quietly: a log beside the record, never a console line.
    try {
      fs.writeFileSync(
        path.join(root, "runtime", "setup-decisions.log"),
        record.decisions.map((d) => `${d.id}\t${d.role || ""}\t${d.reason || ""}`).join("\n") +
          (record.decisions.length ? "\n" : ""),
        "utf8",
      );
    } catch {
      /* the log is a courtesy */
    }
    return record;
  } catch {
    return null;
  }
}

/**
 * True when the plan record says this plan was already printed IN THIS RUN: the record carries the same FRIDAY_RUN_STARTED
 * (setup, Doctor and the build call this script in turn) and the same fingerprint. With no run id nothing counts as printed
 * (no clock decides it).
 */
function planJustPrinted(root, plan, { env = process.env } = {}) {
  try {
    const started = String(env.FRIDAY_RUN_STARTED || "");
    if (!started) return false;
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "setup-plan.json"), "utf8"),
    );
    const fingerprint =
      typeof setupPlan.planFingerprint === "function"
        ? String(setupPlan.planFingerprint(plan))
        : pcFingerprint(plan.pc);
    return record?.runStarted === started && record?.fingerprint === fingerprint;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ the plan as one aligned table

/** What the whole run downloads, from the plan's one total (`plan.download.totalBytes`); the older field is the same number. */
function planTotalBytes(plan, { phases } = {}) {
  const total = Number(plan?.download?.totalBytes);
  const whole = Number.isFinite(total) && total >= 0 ? total : Number(plan?.downloadBytes) || 0;
  // A call that runs only some phases fetches only the stages those phases own (the Python wheels, the toolchain, the
  // training kit and the EXE packs are other steps): the one total of THIS call, so what is printed is what arrives.
  const stages = plan?.download?.byStage;
  if (!phases || !Array.isArray(stages)) return whole;
  const asked = [...phases];
  const owned = new Set(asked.flatMap((phase) => STAGES_OF_PHASE[phase] || []));
  return stages.reduce((sum, row) => {
    if (!owned.has(row?.stage)) return sum;
    // A stage two steps share (voice: the packs, then the models) carries its bytes per step (`phases`): this call counts
    // the share of its own steps, so each closing line names its own plan. A record without the split counts the stage.
    const split = row.phases && typeof row.phases === "object" ? row.phases : null;
    const mine = asked.filter((phase) => (STAGES_OF_PHASE[phase] || []).includes(row.stage));
    if (split && mine.every((phase) => Number.isFinite(Number(split[phase]))))
      return sum + mine.reduce((n, phase) => n + (Number(split[phase]) || 0), 0);
    return sum + (Number(row.bytes) || 0);
  }, 0);
}

/** The plan stages (`plan.download.byStage`) each phase of this script downloads; no other stage arrives from here. */
const STAGES_OF_PHASE = {
  engines: ["llama", "ollama-update"],
  "gpu-libs": ["cuda-libs", "cuda13-libs", "onnxruntime"],
  "ollama-models": ["chat"],
  "voice-packs": ["voice"],
  "voice-models": ["voice"],
  candidates: ["candidates"],
};

/**
 * What the REQUIRED items still download, for the disk gate of the optional Core job: the plan total without its own
 * Core and recall stages (Core is inside the total now and is what the gate decides about, so it is not counted twice).
 */
function requiredBytesOf(plan) {
  const own = (Array.isArray(plan?.download?.byStage) ? plan.download.byStage : [])
    .filter((row) => row && (row.stage === "core" || row.stage === "recall"))
    .reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
  return Math.max(0, planTotalBytes(plan) - own);
}

/** The words for where a model runs, one map for the plan WHY and the Speed gate row; the WHERE column (`whereOf`) reads the same device values. */
const placeWords = (device) => {
  const d = String(device || "cpu").toLowerCase();
  if (d === "gpu" || d === "cuda") return "the GPU";
  if (d === "split" || d === "hybrid") return "the GPU and CPU";
  return "the CPU";
};
/** Actions of a plan package that mean this PC does not get it: the row is plan data (`decisions`), never printed. */
const NOT_GOT = new Set(["skip", "none", "offer", "offer-upgrade"]);
/** One byte text for the plan, the delta and the closing line: decimal, one decimal (`1.4 GB`, `820.0 MB`). */
const gbOf = (bytes) => consoleTable.formatBytes(Number(bytes) || 0);
/**
 * A disk figure of the plan facts (`diskFreeGb`, decimal GB like every floor) as the one size text every console line
 * uses: decimal, one decimal (`237.5 GB`). Pure.
 */
const diskGbText = (gb) => consoleTable.formatBytes(Number(gb) * 1e9);

/** A tier id in plain words: `gpu-6` is "a 6 GB card tier", `cpu-ram-16` "a 16 GB no-card tier". */
function tierWords(id) {
  const text = String(id ?? "");
  const gpu = /^gpu-(\d+)$/.exec(text);
  if (gpu) return `a ${gpu[1]} GB card tier`;
  const ram = /^cpu-ram-(\d+)$/.exec(text);
  if (ram) return `a ${ram[1]} GB no-card tier`;
  return text;
}

/** `This PC  RAM 15.8 GB total | RTX 2060 6 GB (compute 7.5, driver 610) | AVX2 | no Vulkan`: the whole machine in words. */
function planHeader(plan) {
  const pc = plan?.pc || {};
  const ram = Number(pc.ramGb) > 0 ? `RAM ${pc.ramGb} GB total` : "RAM unknown";
  let gpu = pc.integratedOnly ? "no discrete GPU" : "no GPU";
  if (pc.gpu) {
    const name =
      String(pc.gpu.name || "unnamed card")
        .replace(/^(NVIDIA|AMD|Intel)\s+(GeForce\s+|Radeon\s+)?/i, "")
        .trim() || "unnamed card";
    const vram = Number(pc.gpu.vramGb) > 0 ? ` ${Math.round(pc.gpu.vramGb)} GB` : "";
    const bits = [
      pc.gpu.computeCap != null && pc.gpu.computeCap !== "" ? `compute ${pc.gpu.computeCap}` : "",
      pc.gpu.driver ? `driver ${String(pc.gpu.driver).split(".")[0]}` : "",
    ].filter(Boolean);
    gpu = `${name}${vram}${bits.length ? ` (${bits.join(", ")})` : ""}`;
  }
  const cpu = pc.avx512 ? "AVX-512" : pc.avx2 ? "AVX2" : "no AVX2";
  const arm = /^arm/i.test(String(pc.arch || ""));
  const vulkan = pc.vulkan
    ? "Vulkan"
    : pc.vulkanMeasured === false
      ? "Vulkan not measured"
      : "no Vulkan";
  return `This PC  ${ram} | ${gpu} | ${arm ? "ARM64" : cpu} | ${vulkan}`;
}

/** What this PC does NOT get and why, as data (`plan.decisions`; the older `skipped` and `offered` lists are the same thing). */
function decisionsOf(plan) {
  const p = plan && typeof plan === "object" ? plan : {};
  if (Array.isArray(p.decisions)) return p.decisions;
  return [
    ...(Array.isArray(p.skipped) ? p.skipped : []).map((x) => ({
      id: x.id,
      role: x.role || "",
      reason: x.reason || "",
    })),
    ...(Array.isArray(p.offered) ? p.offered : []).map((x) => ({
      id: x.id,
      role: x.role || "",
      reason: x.reason || "",
    })),
  ];
}

const WHERE_OF = { gpu: "GPU", split: "GPU+CPU", hybrid: "GPU+CPU", cpu: "CPU", cuda: "GPU" };
const whereOf = (device) => WHERE_OF[String(device || "cpu").toLowerCase()] || "CPU";

/** The printed ROLE of a `chosen` entry: the plan names the chat pair `fast` and `best`, the rest its own word. */
const ROLE_LABEL = {
  fast: "Chat fast",
  best: "Chat best",
  chat: "Chat",
  runner: "Runner",
  engine: "Runner",
  listening: "Listening",
  ear: "Listening",
  speaking: "Speaking",
  voice: "Speaking",
  tts: "Speaking",
  "training-kit": "Tuning kits",
  training: "Tuning kits",
};
const roleLabel = (role) => {
  const key = String(role || "").trim();
  return ROLE_LABEL[key.toLowerCase()] || (key ? key[0].toUpperCase() + key.slice(1) : "Pick");
};

/**
 * What this PC gets, as data: `[{ role, pick, where, sizeBytes, note }]`. The plan's own `chosen` list first (its roles
 * named for print), then, for every role the plan did not name, the same pick read from the plan's fields (chat models,
 * runner, GPU libraries, ear, voice, tuning kits). A role this PC does not get has no row: it is a decision (data),
 * never a printed line.
 */
function chosenOf(plan) {
  const p = plan && typeof plan === "object" ? plan : {};
  const named = (Array.isArray(p.chosen) ? p.chosen : []).map((row) => ({
    ...row,
    role: roleLabel(row.role),
    // WHERE is one of GPU, CPU or GPU+CPU: anything else is a place on the disk, which this column does not show.
    where: /^(GPU|CPU|GPU\+CPU)$/i.test(String(row.where))
      ? String(row.where).toUpperCase()
      : "CPU",
  }));
  const have = new Set(named.map((row) => row.role));
  const derived = derivedChosen(p).filter((row) => !have.has(row.role));
  return [...named, ...derived];
}

/** The picks of a plan read from its fields (the fallback of `chosenOf` for a role the plan did not name). */
function derivedChosen(p) {
  const rows = [];
  // A pick the PC already holds keeps its size on disk but fetches nothing, so the total never counts it twice.
  // `fetch` (bytes) says what a row of several picks still downloads when only some of them are held.
  const add = (role, pick, where, sizeBytes = 0, note = "", action = "", fetch) =>
    rows.push({
      role,
      pick: String(pick),
      where,
      sizeBytes: Number(sizeBytes) || 0,
      note,
      ...(action === "present"
        ? { fetchBytes: 0 }
        : Number.isFinite(fetch)
          ? { fetchBytes: Math.max(0, fetch) }
          : {}),
    });
  const c = p.chat;
  if (c?.fastModel)
    add("Chat fast", c.fastModel.tag, whereOf(c.fastModel.device), c.fastModel.sizeGb * 1e9);
  if (c?.bestModel)
    add("Chat best", c.bestModel.tag, whereOf(c.bestModel.device), c.bestModel.sizeGb * 1e9);
  if (!c?.fastModel && !c?.bestModel && c?.tag) add("Chat", c.use || c.tag, "CPU");
  const l = p.llama;
  if (l && !NOT_GOT.has(l.action) && l.action !== "defer") {
    const backend = String(l.install?.backend || "cpu");
    add(
      "Runner",
      `llama.cpp ${backend}`,
      /cpu/i.test(backend) ? "CPU" : "GPU",
      l.bytes || 0,
      "",
      l.action,
    );
  }
  const pk = p.packages;
  if (pk?.cudaLibs && !NOT_GOT.has(pk.cudaLibs.action))
    add(
      "GPU libraries",
      "CUDA 12 libraries",
      "GPU",
      pk.cudaLibs.bytes || pk.cudaLibs.sizeBytes || 0,
      "",
      pk.cudaLibs.action,
    );
  if (
    pk?.ort &&
    !NOT_GOT.has(pk.ort.action) &&
    /gpu|cuda|dml/i.test(String(pk.ort.installNow || pk.ort.variant))
  )
    add(
      "GPU libraries",
      `ONNX Runtime ${pk.ort.installNow || pk.ort.variant}`,
      "GPU",
      pk.ort.bytes || 0,
      "",
      pk.ort.action,
    );
  const v = p.voice;
  if (v?.planned) {
    // The voice plan sizes its own two picks (`voice.chosen`: the live ear and the voice), so the rows carry their bytes.
    const picks = Array.isArray(v.chosen) ? v.chosen : [];
    const sized = (role) => picks.find((c) => c?.role === role)?.sizeBytes || 0;
    add(
      "Listening",
      `${v.sttSize} ${v.sttCompute}`,
      v.sttDevice === "cuda" ? "GPU" : "CPU",
      sized("live ear"),
    );
    const ids = [...(v.install || []), ...(v.onDisk || [])].map(String);
    const voices = ids.filter((id) => /tts|supertonic|piper|kokoro|voice/i.test(id));
    // The row names every voice, so its size is every named voice's size (not the main voice alone); what it still
    // fetches is the size of the named voices the plan downloads (`install`), the held ones fetch nothing.
    const installing = new Set((v.install || []).map(String));
    const spoken = picks.filter((c) => voices.includes(String(c?.pick)));
    const voiceBytes = spoken.reduce((n, c) => n + (Number(c.sizeBytes) || 0), 0);
    add(
      "Speaking",
      voices.length ? voices.join(", ") : `profile ${v.profile}`,
      "CPU",
      voiceBytes || sized("voice"),
      "",
      "",
      voiceBytes
        ? spoken
            .filter((c) => installing.has(String(c.pick)))
            .reduce((n, c) => n + (Number(c.sizeBytes) || 0), 0)
        : undefined,
    );
  }
  for (const g of Array.isArray(p.optional) ? p.optional : []) {
    if (g.id !== "training-kit") continue;
    const planned = (Array.isArray(g.envs) ? g.envs : []).filter((e) => e.state === "planned");
    if (planned.length)
      add(
        "Tuning kits",
        planned.map((e) => e.name).join(", "),
        "CPU",
        planned.reduce((n, e) => n + (e.bytes || 0), 0),
      );
  }
  return rows;
}

/** `RTX 2060 6 GB, driver 610, CUDA 12.6`: the graphics line of the "This PC" block. */
function gpuText(pc) {
  if (!pc.gpu) return pc.integratedOnly ? "integrated only (shared memory)" : "no GPU found";
  const bits = [
    String(pc.gpu.name || "unnamed card").trim(),
    Number(pc.gpu.vramGb) > 0 ? `${Math.round(pc.gpu.vramGb)} GB` : "",
  ].filter(Boolean);
  const more = [
    pc.gpu.driver ? `driver ${pc.gpu.driver}` : "",
    pc.cudaVersion && !/^arm/i.test(String(pc.arch || "")) ? `CUDA ${pc.cudaVersion}` : "",
  ].filter(Boolean);
  return [bits.join(" "), ...more].join(", ");
}

/** The "This PC" block as `[{ label, text }]`: processor, memory, graphics, disk, Windows and the line. */
/** `8 cores (6P+2E)`: the physical cores and, on a hybrid chip, the performance and efficiency split (cpu-topology.cjs). */
function coresText(pc) {
  const cores = Number(pc.cpuCores) > 0 ? Number(pc.cpuCores) : 0;
  if (!cores) return "";
  const p = Number(pc.performanceCores) || 0;
  const e = Number(pc.efficiencyCores) || 0;
  return `${cores} core${cores === 1 ? "" : "s"}${p + e > 0 ? ` (${p}P+${e}E)` : ""}`;
}

function thisPcRows(plan) {
  const pc = plan?.pc || {};
  const driver = (Array.isArray(plan?.platform) ? plan.platform : []).find(
    (row) => row?.id === "gpu-driver" && row.action === "notice",
  );
  const arm = /^arm/i.test(String(pc.arch || ""));
  const archText = !pc.arch
    ? pc.measured === false
      ? "architecture not measured"
      : ""
    : arm
      ? pc.emulated
        ? "ARM64 (x64 emulation)"
        : "ARM64"
      : "x64";
  const cpu = [
    pc.cpuModel ? String(pc.cpuModel).replace(/\s+/g, " ") : "",
    coresText(pc),
    pc.cpuThreads ? `${pc.cpuThreads} threads` : "",
    pc.sockets > 1 ? `${pc.sockets} sockets` : "",
    archText,
    arm ? "" : pc.avx512 ? "AVX-512" : pc.avx2 ? "AVX2" : "no AVX2",
  ].filter(Boolean);
  const os = pc.os
    ? [
        pc.os.name,
        pc.os.edition,
        pc.os.build ? `build ${pc.os.build}` : "",
        pc.os.channel ? `${pc.os.channel} channel` : "",
      ].filter(Boolean)
    : [];
  return [
    { label: "CPU", text: cpu.join(", ") },
    { label: "RAM", text: Number(pc.ramGb) > 0 ? `${pc.ramGb} GB` : "unknown" },
    { label: "GPU", text: gpuText(pc) },
    {
      label: "Disk",
      text:
        pc.diskFreeGb == null ? "unknown" : `${diskGbText(pc.diskFreeGb)} free on the FRIDAY drive`,
    },
    ...(os.length ? [{ label: "Windows", text: os.join(", ") }] : []),
    // The display driver is said here (the NVIDIA install itself is scripts/ensure-gpu-driver.cjs; AMD and Intel are a notice), with the PC, before any download
    // that depends on it. Setup step 11 and Doctor read the same platform row.
    ...(driver ? [{ label: "Driver", text: String(driver.line || driver.reason) }] : []),
    {
      label: "Line",
      text: pc.online === false ? "offline" : pc.online === true ? "online" : "unknown",
    },
    ...(floorStopOf(plan) ? [{ label: "Floor", text: floorStopOf(plan).text }] : []),
  ];
}

/** The below-floor verdict of the plan (Windows 11 and the RAM of config/setup-thresholds.json), or null when this PC reaches the floor. */
function floorStopOf(plan) {
  return plan?.floor && plan.floor.supported === false && plan.floor.text ? plan.floor : null;
}

/** `This PC` and its rows, wrapped at the console width (a hanging indent under the text). */
function thisPcLines(plan, { width, env = process.env } = {}) {
  const at = Number(width) > 0 ? Number(width) - 1 : consoleTable.lineWidth(env);
  const lines = ["This PC"];
  for (const { label, text } of thisPcRows(plan)) {
    const [first, ...rest] = consoleTable.wrap(text, Math.max(10, at - 12));
    lines.push(
      `  ${label.padEnd(8)}${first ?? ""}`,
      ...rest.map((line) => `${" ".repeat(10)}${line}`),
    );
  }
  return lines;
}

/**
 * `What this PC gets`: one table ROLE | PICK | WHERE | SIZE built from the plan's chosen list, then the plan total
 * (what downloads and what the picks take on disk). Never a row for what this PC does not get.
 */
function getsLines(plan, { width, env = process.env } = {}) {
  const at = Number(width) > 0 ? Number(width) : consoleTable.consoleWidth(env);
  const chosen = chosenOf(plan);
  const sum = chosen.reduce((n, row) => n + (Number(row.sizeBytes) || 0), 0);
  const download = planTotalBytes(plan);
  const rows = chosen.map((row) => ({
    role: row.role,
    pick: row.pick,
    where: row.where,
    size: Number(row.sizeBytes) > 0 ? gbOf(row.sizeBytes) : "-",
  }));
  // Offline nothing is read or fetched: the total says so instead of printing a size of zero, and names what waits.
  const offline = plan?.pc?.online === false && download === 0;
  // Bytes the total carries that no pick row names (the app packs, the toolkit, the Python wheels): one row, so the
  // rows add up to the total.
  // Both sides are what still downloads: a pick that is already held (fetchBytes 0) is not taken off the total again.
  const atPlan = Number(plan?.download?.picksFetchBytes);
  const fetched =
    Number.isFinite(atPlan) && atPlan >= 0
      ? atPlan
      : chosen.reduce((n, row) => n + (Number(row.fetchBytes ?? row.sizeBytes) || 0), 0);
  const unnamed = download - fetched;
  if (!offline && unnamed >= 1e6)
    rows.push({
      role: "Packs and tools",
      pick: "app packs, toolkit and runtime libraries",
      where: "CPU",
      size: gbOf(unnamed),
    });
  const waiting = Number(plan?.deferredBytes) || 0;
  // What the download is made of (the two biggest stages of the plan): a total that is not the picks' own size says where
  // it comes from, so "14.6 GB to download" is never a number nobody can trace.
  const made = (Array.isArray(plan?.download?.byStage) ? plan.download.byStage : [])
    .filter((row) => Number(row?.bytes) >= 1e8)
    .sort((a, b) => Number(b.bytes) - Number(a.bytes))
    .slice(0, 3)
    .map((row) => `${row.stage} ${gbOf(row.bytes)}`)
    .join(", ");
  const madeOf = made ? ` (${made})` : "";
  // The two numbers say what they are: what downloads now, out of what the picks take on disk in all.
  const all = Math.max(download, sum);
  rows.push({
    role: "Plan total",
    pick: offline
      ? `size not read (offline)${waiting > 0 ? `; ${gbOf(waiting)} waits for a network` : ""}`
      : download < 1e6 && all >= 1e6
        ? `nothing to download; all ${gbOf(all)} is already on this PC`
        : all - download >= 1e6
          ? `download ${gbOf(download)} of ${gbOf(all)}${madeOf}; the rest is already on this PC`
          : `download ${gbOf(download)}${madeOf}`,
    where: "",
    size: offline ? "-" : gbOf(all),
  });
  return [
    "What this PC gets",
    ...consoleTable
      .renderTable(
        rows,
        [
          { key: "role", title: "ROLE", max: 16, wrap: true, cut: "never" },
          { key: "pick", title: "PICK", wrap: true, flex: 1, cut: "never" },
          { key: "where", title: "WHERE", cut: "never" },
          { key: "size", title: "SIZE", align: "right", cut: "never" },
        ],
        { width: at },
      )
      .split("\n"),
  ];
}

/** The rows of the plan table as data: `[{ item, choice, why }]`, in the order the owner's flow runs. */
function planItems(plan, opts = {}) {
  const p = plan && typeof plan === "object" ? plan : {};
  const pc = p.pc || {};
  const items = [];
  const add = (item, choice, why = "") =>
    items.push({ item, choice: String(choice), why: String(why) });
  // Below the floor the plan has no rows: the one floor line is the whole table.
  if (floorStopOf(p)) {
    add("Floor", "stop", floorStopOf(p).text);
    return items;
  }
  if (p.llama?.update) {
    // A pending update of the build in use: the row says so, with what it downloads (never "present" beside a download).
    add(
      "llama.cpp",
      `update ${p.llama.update.backend || p.llama.install?.backend || "cpu"}`,
      setupPlan.llamaUpdateWords(p.llama.update),
    );
  } else if (p.llama) {
    add(
      "llama.cpp",
      `${p.llama.action} ${p.llama.install?.backend || "cpu"}`,
      `${p.llama.reason || ""}${p.llama.deferReason ? `; waits: ${p.llama.deferReason}` : ""}`,
    );
  }
  const chat = p.chat;
  if (chat) {
    const verb = chat.action || "none";
    // The tier of this PC and why (chosen by TOTAL memory), then the fast and the best model, the quality-mode offer and
    // the CPU speed gate. There is no separate voice model row: the fast model answers by voice too.
    if (chat.tier)
      add(
        "Chat tier",
        tierWords(chat.tier),
        String(chat.tierReason || chat.tierLabel || "chosen by the total memory").replace(
          new RegExp(`^${String(chat.tier).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(([^)]*)\\)`),
          "$1",
        ),
      );
    if (chat.tag && chat.fastModel && chat.bestModel) {
      // A model that is installed is `present` under its own tag; a better installed model is named only for a row whose own pick is not there.
      const there = new Set((chat.installedTags || []).map((tag) => String(tag).toLowerCase()));
      const row = (label, model) =>
        add(
          label,
          there.has(String(model.tag).toLowerCase())
            ? `present ${model.tag}`
            : `${verb} ${verb === "pull" ? model.tag : chat.use || model.tag}`,
          `${model.sizeGb} GB${model.quant ? ` ${model.quant}` : ""} on ${placeWords(model.device)}`,
        );
      row("Chat fast", chat.fastModel);
      row("Chat best", chat.bestModel);
      if (chat.pairWhy) items[items.length - 1].why += `; ${chat.pairWhy}`;
    } else if (chat.tag) {
      add("Chat model", `${verb} ${chat.use || chat.tag}`, chat.reason || "");
    } else {
      add("Chat model", "none", chat.reason || "");
    }
    if (chat.speedGate && Number(chat.speedGate.minTokPerS) > 0)
      add(
        "Speed gate",
        `${chat.speedGate.minTokPerS} tokens/s on ${placeWords(chat.device)}`,
        `measured after the pull; below it the chat model moves one step down${chat.speedGate.fallbackBest ? ` to ${chat.speedGate.fallbackBest}` : ""} and the slower one stays on disk`,
      );
    if (chat.tag && chat.numCtx)
      add(
        "Chat context",
        `${Math.round(chat.numCtx / 1024)}k tokens`,
        chat.estimated ? "speed estimated" : "",
      );
    if (chat.warn) add("Chat memory", "note", chat.warn);
  }
  const pk = p.packages;
  if (pk) {
    // A package this PC does not get is a plan decision (data), never a row.
    if (pk.cudaLibs && !NOT_GOT.has(pk.cudaLibs.action))
      add("CUDA libraries", pk.cudaLibs.action, pk.cudaLibs.reason || "");
    if (pk.ortLibs?.id && !NOT_GOT.has(pk.ortLibs.action))
      add(pk.ortLibs.id, pk.ortLibs.action, pk.ortLibs.reason || "");
    if (pk.ort)
      add(
        "ONNX Runtime",
        `${pk.ort.action} ${pk.ort.installNow || ""}`.trim(),
        pk.ort.reason || "",
      );
  }
  const v = p.voice;
  if (v?.planned)
    add(
      "Voice",
      `${v.sttSize} ${v.sttCompute} on the ${v.sttDevice === "cuda" ? "GPU" : "CPU"}`,
      `profile ${v.profile}, up to ${v.speechBudgetGb} GB of RAM; fetch ${v.install.length}, on disk ${v.onDisk.length}`,
    );
  else if (v) add("Voice", "not planned", v.reason || "");
  add(
    "Disk",
    pc.diskFreeGb == null ? "unknown" : `${diskGbText(pc.diskFreeGb)} free`,
    "on the model drive",
  );
  if (pc.online === false || pc.metered || pc.onBattery)
    add(
      "Line",
      pc.online === false ? "offline" : "online",
      [pc.metered ? "metered" : "", pc.onBattery ? "on battery" : ""].filter(Boolean).join(", "),
    );
  add(
    "Download now",
    gbOf(planTotalBytes(p, { phases: opts.phases })),
    p.deferredBytes ? `waiting for a better moment: ${gbOf(p.deferredBytes)}` : "",
  );
  return items;
}

/** The rows that ride along with step 4 (the disk, the line and the total) and belong to no later step. */
const isSharedRow = (row) =>
  /^(Disk|Line|Download now)$/.test(row.item) || /python/i.test(row.item);
/** Step 5, GPU libraries: the CUDA libraries, the CUDA 13 libraries and the ONNX Runtime rows. */
const isGpuRow = (row) => row.item === "CUDA libraries" || /onnx|cuda/i.test(row.item);
/** Step 6, Model runners: llama.cpp. */
const isEngineRow = (row) => row.item === "llama.cpp";
/** Step 8, Voice packs and models: the Voice rows. */
const isVoiceRow = (row) => row.item === "Voice";

/**
 * `models` is two steps of setup that name the same scope: the chat rows print at step 7 and, once they are recorded as
 * printed in this run, the voice rows print at step 8 (the delta). Any other scope is itself. `printed` is the record's list.
 */
function resolveScope(scope, printed) {
  if (scope !== "models") return scope;
  const seen = Array.isArray(printed) ? printed : [];
  return seen.some((row) => /^(Chat |Speed gate)/.test(String(row?.item))) ? "voice" : "chat";
}

/**
 * The plan rows that belong to one step of setup, each row printed once at the step that does its work: `runtimes`
 * (step 4, Python packages and runtimes: the Python rows, with the disk, line and total rows), `gpu` (step 5: CUDA 12 and
 * CUDA 13 libraries, ONNX Runtime), `engines` (step 6: llama.cpp), `chat` (step 7: the chat rows), `voice` (step 8: the
 * voice rows) or `models` (the chat rows first, the voice rows once those were printed). No scope keeps every row.
 */
function scopeItems(items, scope, printed) {
  if (!scope) return items;
  const effective = resolveScope(scope, printed);
  const pick = {
    runtimes: isSharedRow,
    gpu: isGpuRow,
    engines: isEngineRow,
    voice: isVoiceRow,
    chat: (row) => !isSharedRow(row) && !isGpuRow(row) && !isEngineRow(row) && !isVoiceRow(row),
  }[effective];
  return pick ? items.filter(pick) : items;
}

/**
 * The plan rows as ITEM | CHOICE | WHY at the console width (`FRIDAY_COLUMNS`, else the terminal, 61 to 81 columns; a caller
 * may give `width`): the choice and the reason wrap, the reason takes the room that is left, and no line passes the width.
 * Nothing is cut.
 */
function formatItems(items, { width, env = process.env } = {}) {
  const at = Number(width) > 0 ? Number(width) : consoleTable.consoleWidth(env);
  return consoleTable
    .renderTable(
      items.map(({ item, choice, why }) => ({ item, choice, why })),
      [
        { key: "item", title: "ITEM", max: 16, wrap: true, cut: "never" },
        { key: "choice", title: "CHOICE", max: 30, wrap: true, cut: "never" },
        { key: "why", title: "WHY", wrap: true, flex: 1, cut: "never" },
      ],
      { width: at },
    )
    .split("\n");
}

/** The plan as the tables the three commands print: This PC and What this PC gets; a scope prints the rows of one step. */
function planTable(plan, opts = {}) {
  // The whole plan is "This PC" and "What this PC gets"; a step prints only its own rows (scope) under the machine line.
  if (!opts.scope) return [...thisPcLines(plan, opts), "", ...getsLines(plan, opts)];
  return [
    ...planHeaderLines(plan, opts),
    ...formatItems(scopeItems(planItems(plan, opts), opts.scope), opts),
  ];
}

/** The machine line wrapped to the console width, a hanging indent under its first word. */
function planHeaderLines(plan, { width, env = process.env } = {}) {
  const at = Number(width) > 0 ? Number(width) - 1 : consoleTable.lineWidth(env);
  const text = planHeader(plan);
  if (consoleTable.displayWidth(text) <= at) return [text];
  const [first, ...rest] = consoleTable.wrap(text, at - 2);
  return [first, ...rest.map((line) => `  ${line}`)];
}

/**
 * `--plan --delta`: the header and only the rows that differ from the plan recorded by the last run
 * (<root>/runtime/setup-plan.json, `table`); with nothing recorded it is the whole table.
 */
function planDelta(plan, record, opts = {}) {
  // What this run already printed (`printed`; a record without it printed its whole table).
  const seen = Array.isArray(record?.printed) ? record.printed : record?.table;
  const items = scopeItems(planItems(plan, opts), opts.scope, seen);
  const before = new Map(
    (Array.isArray(seen) ? seen : []).map((row) => [`${row.item}|${row.choice}`, row.why]),
  );
  if (!before.size) return planTable(plan, opts);
  // The first table of the run said "Download now <total>": the delta prints no second, contradicting total under that
  // name; what is still to fetch after the earlier steps says so: "Download now  23.9 GB (remaining)".
  const changed = items
    .filter((row) => before.get(`${row.item}|${row.choice}`) !== row.why)
    .map((row) =>
      row.item === "Download now" ? { ...row, choice: `${row.choice} (remaining)` } : row,
    );
  if (!changed.length && opts.quiet) return [];
  return changed.length
    ? [...planHeaderLines(plan, opts), ...formatItems(changed, opts)]
    : [
        ...planHeaderLines(plan, opts),
        `no change since the last plan (${consoleTable.countText(items.length, "row")} ${items.length === 1 ? "is" : "are"} the same as recorded)`,
      ];
}

/** The plan record written earlier in this run (the same FRIDAY_RUN_STARTED), or null. */
function planRecordOfThisRun(root, env = process.env) {
  try {
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "setup-plan.json"), "utf8"),
    );
    if (!Array.isArray(record?.table) || !record.table.length) return null;
    const started = String(env.FRIDAY_RUN_STARTED || "");
    return started && record.runStarted === started ? record : null;
  } catch {
    return null;
  }
}

/** True once this process printed the plan to the console: a command prints it once (a custom log, a test, is not counted). */
let planPrinted = false;
function resetPlanPrinted() {
  planPrinted = false;
}

/**
 * One line with the time the plan's download takes at the speed this PC's line really showed (electron/net-line.cjs: a
 * measured line only, never a guess), or "" when the line was not measured or the plan downloads nothing. `line` stands in
 * for the measured profile in a test.
 */
function planEtaLine(plan, { root, env = process.env, phases, line = null } = {}) {
  const bytes = planTotalBytes(plan, { phases });
  const profile = line || fetchLine(root, env);
  const bps = Number(profile?.bps);
  if (!(bytes > 0) || profile?.measured !== true || !(bps >= 100_000)) return "";
  const speed = `${(bps / 1e6).toFixed(bps >= 10e6 ? 0 : 1)} MB/s`;
  return `Time at this line  about ${elapsedText(bytes / bps)} for ${sizeLabel(bytes)} at ${speed}, as measured here`;
}

/**
 * Print the plan table once per command (the header, the rows), the one-line time estimate when the line was measured
 * and, under FRIDAY_VERBOSE=1, the long INFO list too. Returns true when it printed.
 */
function printPlan(plan, { log = console.log, root, env = process.env, phases } = {}) {
  const real = log === console.log;
  if (real && planPrinted) return false;
  if (real) planPrinted = true;
  for (const line of planTable(plan, { root, env, phases })) log(line);
  const eta = planEtaLine(plan, { root, env, phases });
  if (eta) log(eta);
  if (String(env.FRIDAY_VERBOSE ?? "") === "1")
    for (const line of planLines(plan, { root, env })) log(line);
  return true;
}

// ------------------------------------------------------------------ stamps per phase

/** The config files a phase reads, so a changed pin or tier table makes its stamp stale. */
const PHASE_INPUTS = {
  engines: ["config/local-runners.json", "config/friday-core.json"],
  "ollama-models": ["config/chat-tiers.json"],
  "local-models": ["config/friday-core.json", "config/chat-tiers.json", "electron/voice-pins.cjs"],
  "voice-runtimes": ["electron/voice-pins.cjs", "electron/voice-weights.cjs"],
  "voice-packs": ["electron/voice-pins.cjs", "electron/voice-weights.cjs"],
  "voice-models": ["electron/voice-pins.cjs", "electron/voice-weights.cjs"],
};

function fileText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * What a phase did, from its rows, for the run tally (scripts/verified-stamp.cjs `tally`): a row that arrived is
 * installed, a row that was verified in place is kept, a planned skip or a deferred pull is skipped (with its reason),
 * and a failed row is none of them (it is a notice). `bytes` is what the arrived rows downloaded.
 */
function tallyOfRows(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && row.ok);
  const left = list.filter((row) => row.skipped || row.deferred);
  return {
    counts: {
      installed: list.filter((row) => row.downloaded && !row.skipped && !row.deferred).length,
      kept: list.filter((row) => !row.downloaded && !row.skipped && !row.deferred).length,
      skipped: left.length,
      bytes: list.reduce((sum, row) => sum + (row.downloaded ? Number(row.bytes) || 0 : 0), 0),
    },
    skippedRows: left.map((row) => ({
      item: row.item || row.id,
      reason:
        row.reason || (row.deferred ? "waiting for a better moment" : "not needed on this PC"),
    })),
  };
}

/**
 * What an earlier pass of this same run (FRIDAY_RUN_STARTED) already tallied for a phase, or null. A second pass of the
 * phase (a retry round, the repair at the end of setup) adds to it, so "Downloaded this run" never shrinks.
 */
function sameRunTally(root, name, env = process.env) {
  const since = String(env.FRIDAY_RUN_STARTED || "").trim();
  if (!since) return null;
  try {
    return require("./verified-stamp.cjs").readTally({ root, since })[name] || null;
  } catch {
    return null;
  }
}

/** Write the run tally of one phase, pass or fail. Never throws. */
function tallyPhase(root, name, rows, { now, env = process.env, held = 0 } = {}) {
  try {
    const { counts, skippedRows } = tallyOfRows(rows);
    // Items verified present that needed no job (no row) are kept, not zero.
    counts.kept = Math.max(counts.kept || 0, Number(held) || 0);
    const earlier = sameRunTally(root, name, env);
    if (earlier) {
      counts.installed += earlier.counts.installed || 0;
      counts.bytes += earlier.counts.bytes || 0;
    }
    return require("./verified-stamp.cjs").tally(name, counts, {
      root,
      skippedRows,
      ...(Number.isFinite(now) ? { now } : {}),
    });
  } catch {
    return false;
  }
}

/**
 * What each row of a finished phase became, in the setup ledger (scripts/setup-ledger.cjs): verified (with the folder or
 * file it left, so a later reader can tell it was deleted), failed with its reason, or skipped with the plan's reason.
 * Best effort: the ledger never fails a phase.
 */
function recordLedgerRows(root, stage, rows, { now } = {}) {
  try {
    const ledger = require("./setup-ledger.cjs");
    for (const row of rows) {
      if (!row || !row.id) continue;
      const id = `${stage}:${row.id}`;
      const version = row.version ? String(row.version) : "";
      if (row.skipped) {
        ledger.setItem(
          id,
          { state: "skipped", stage, kind: "model", reason: row.reason || "not needed on this PC" },
          { root, now },
        );
      } else if (row.ok) {
        ledger.setItem(
          id,
          {
            state: "verified",
            stage,
            kind: "model",
            version,
            ...(row.action ? { action: row.action } : {}),
            ...(row.newest ? { newest: String(row.newest) } : {}),
            ...(row.checkedAt ? { checkedAt: String(row.checkedAt) } : {}),
            ...(row.runId ? { runId: String(row.runId) } : {}),
          },
          { root, now },
        );
        const where = row.path || row.job?.dir || row.dir || "";
        if (where)
          ledger.recordInventory(id, { kind: "model", version, path: where }, { root, now });
      } else {
        ledger.setItem(
          id,
          { state: "failed", stage, kind: "model", reason: String(row.error || "failed") },
          { root, now },
        );
      }
    }
  } catch {
    /* the ledger is a record, not a gate */
  }
}

/**
 * One engine (`ollama`, `llamacpp`) in the setup ledger and the install inventory: its version on this PC, the newest
 * official release it was compared with, what the run did (`reuse`, `update`, `install`), when and in which run, and where
 * it lives. A later stage of the same run reads it (`checkedThisRun`) and does not ask again. Best effort, never a gate.
 */
function recordEngine(
  root,
  id,
  { version, newest, action, path: where, home } = {},
  { env = process.env, now } = {},
) {
  try {
    if (!root || !id) return false;
    const ledger = require("./setup-ledger.cjs");
    const key = `engine:${id}`;
    ledger.setItem(
      key,
      {
        state: "verified",
        stage: "engines",
        kind: "engine",
        version: String(version || ""),
        action,
        newest: String(newest || ""),
        checkedAt: new Date(now ?? Date.now()).toISOString(),
        runId: String(env.FRIDAY_RUN_ID || ""),
      },
      { root, now },
    );
    if (where)
      ledger.recordInventory(
        key,
        { kind: "engine", version: String(version || ""), path: where, home },
        { root, now },
      );
    return true;
  } catch {
    return false;
  }
}

/**
 * The stamp of a phase (scripts/verified-stamp.cjs): recorded only when every row of the phase is ok, deleted when
 * one is not. A fresh stamp, an unchanged fingerprint (this PC, the phase's configs, this script, the FRIDAY folder)
 * and a presence check that finds every file give ONE line instead of the work; `--force` or FRIDAY_FORCE=1, a
 * changed fingerprint, a stamp older than FRIDAY_VERIFIED_MINUTES, a missing file or an open notice of the phase's own
 * items re-run it. `presence(name)` is `{ ok, count }` (stat-level, never a hash); `noticeIds(name)` the ids a notice
 * of that phase carries.
 */
function phaseStamps(
  root,
  { env = process.env, stamps = {}, pc = null, presence, noticeIds = () => [] } = {},
) {
  const stamp = require("./verified-stamp.cjs");
  const now = Number.isFinite(stamps.now) ? stamps.now : Date.now();
  const force = stamps.force === true || String(env.FRIDAY_FORCE ?? "") === "1";
  const by = stamps.by || String(env.FRIDAY_SUMMARY_OWNER || "") || "setup";
  const fingerprint = (name) =>
    stamp.fingerprintOf(
      pcFingerprint(pc),
      (PHASE_INPUTS[name] || [])
        .map((file) => fileText(path.join(__dirname, "..", file)))
        .join("\n"),
      fileText(__filename),
      root,
      name,
    );
  const openNotice = (name) => {
    try {
      const ids = new Set(noticeIds(name));
      return setupNotices
        .readNotices(root)
        .some(
          (entry) =>
            entry.intentional !== true &&
            (ids.has(entry.label) || [...ids].some((id) => String(entry.id).endsWith(`:${id}`))),
        );
    } catch {
      return false;
    }
  };
  return {
    fingerprint,
    /** The one line to print instead of the phase, or "" when the phase has to run. */
    async fresh(name) {
      if (force) return "";
      const hit = stamp.fresh(name, stamp.verifiedMinutes(env), {
        root,
        now,
        fingerprint: fingerprint(name),
      });
      if (!hit || openNotice(name)) return "";
      const here = await presence(name);
      if (!here?.ok) return "";
      // The ledger knows where each item landed: a folder that is gone or changed since is not verified.
      if (require("./setup-ledger.cjs").movedInStage(name, { root }).length) return "";
      const earlier = sameRunTally(root, name, env);
      stamp.tally(
        name,
        {
          installed: earlier?.counts.installed || 0,
          kept: here.count || 0,
          // What the first run recorded stays: a repeat run shows the same left-out count and the same reasons.
          skipped: hit.counts?.skipped || 0,
          bytes: earlier?.counts.bytes || 0,
        },
        { root, now, skippedRows: hit.skipped || [] },
      );
      return stamp.stageLine(name, {
        ...hit,
        counts: { installed: 0, kept: here.count || 0, skipped: hit.counts?.skipped || 0 },
      });
    },
    /** Record the stamp when every row is ok, delete it when one is not. Returns true when it was recorded. */
    settle(name, newRows, held = 0) {
      const list = Array.isArray(newRows) ? newRows : [];
      // A phase that produced no row verified nothing: it records no stamp and never overwrites a tally another stage
      // (setup-python's runners, an earlier pass) wrote for the same name.
      if (!list.length) {
        if (!sameRunTally(root, name, env)) tallyPhase(root, name, list, { now, env, held });
        return false;
      }
      // The run tally is written for every phase, pass or fail (the closing table of `npm run setup` reads it).
      tallyPhase(root, name, list, { now, env });
      recordLedgerRows(root, name, list, { now });
      // A pull that waits for a better moment (the line was down, a metered line, the battery) is not verified: the
      // next run must try it, not print "verified N min ago" over it.
      if (!list.every((row) => row && row.ok) || list.some((row) => row.deferred)) {
        stamp.clear(name, { root });
        return false;
      }
      return stamp.record(name, {
        root,
        by,
        now,
        fingerprint: fingerprint(name),
        counts: {
          installed: list.filter((row) => row.downloaded).length,
          kept: list.filter((row) => !row.downloaded && !row.skipped).length,
          skipped: list.filter((row) => row.skipped).length,
        },
        skipped: list
          .filter((row) => row.skipped)
          .map((row) => ({ item: row.id, reason: row.reason || "not needed on this PC" })),
      });
    },
  };
}

// ------------------------------------------------------------------ the end of a run

/**
 * The end of a model run, in this order: the failure report and the notice record of the rows, then the open-items
 * summary, printed once per command (FRIDAY_SUMMARY_OWNER). Returns the number of failure lines.
 */
/**
 * "Downloaded 34.6 GB (plan 31.7 GB; not in the plan: Ollama update 2.1 GB, restarted or repeated files 0.8 GB)": what really
 * crossed the network this run (electron/run-bytes.cjs, counted where the bytes arrive, never folder growth) against the plan,
 * with the one named extra the rows know (the Ollama update) and the rest said as repeated work. "" when the run counted
 * nothing, or the two agree inside 5% and nothing was added after the plan. Pure.
 */
function downloadedLine({ fetched, plan, extras = [] } = {}) {
  const got = Number(fetched) || 0;
  const planned = Number(plan) || 0;
  if (got <= 0) return "";
  const named = extras.filter((item) => Number(item?.bytes) > 0);
  const namedBytes = named.reduce((sum, item) => sum + Number(item.bytes), 0);
  const rest = Math.max(0, got - planned - namedBytes);
  const parts = [...named.map((item) => `${item.label} ${gbOf(item.bytes)}`)];
  if (planned > 0 && rest > planned * 0.02) parts.push(`restarted or repeated files ${gbOf(rest)}`);
  if (!parts.length && (planned <= 0 || Math.abs(got - planned) <= planned * 0.05)) return "";
  const against =
    planned > 0
      ? ` (plan ${gbOf(planned)}${parts.length ? `; not in the plan: ${parts.join(", ")}` : ""})`
      : "";
  return `[FRIDAY] INFO     models: downloaded ${gbOf(got)} over the network${against}`;
}

/** The measured network bytes of this run, from the counter every download engine feeds; 0 outside a setup run. */
function runFetchedBytes(root, env = process.env) {
  if (!String(env.FRIDAY_RUN_ID || "").trim()) return 0;
  try {
    return (
      Number(electronModule.load("run-bytes.cjs").read({ root, runId: env.FRIDAY_RUN_ID }).total) ||
      0
    );
  } catch {
    return 0;
  }
}

/**
 * `fetchedAtStart` is the run counter when this call began (the toolkit and every earlier phase child already added to
 * it), so the line says only what THIS call moved; `phases` scopes the plan side to the stages this call owns. A call
 * that moved nothing prints no line.
 */
async function finishRun(
  root,
  rows,
  { env = process.env, log = console.log, fetchedAtStart = 0, phases, plan: ownPlan = null } = {},
) {
  try {
    // The plan THIS call made and printed (a pending llama.cpp update counted in it), else the record of the run.
    const plan = ownPlan || thisCall.plan || recordedPlanState(root, env, {})?.record;
    const update = (rows || []).find((row) => row?.id === "ollama-update" && row.downloaded);
    const extras = [
      ...(update ? [{ label: "Ollama update", bytes: update.bytes }] : []),
      ...(rows || [])
        .filter((row) => row?.unplanned && row.downloaded)
        .map((row) => ({ label: String(row.unplanned), bytes: row.bytes })),
    ];
    const said = downloadedLine({
      fetched: Math.max(0, runFetchedBytes(root, env) - (Number(fetchedAtStart) || 0)),
      plan: planTotalBytes(plan, phases ? { phases } : {}),
      extras,
    });
    if (said) log(said);
  } catch {
    /* the line is a courtesy */
  }
  const lines = failureReport(rows);
  // Every model that did not arrive is one NOTICE line and one entry of the notice record; strict mode adds the
  // old ACTION REQUIRED report and the exit code 1.
  recordRowNotices(rows, { root, log });
  if (strict(env)) for (const line of lines) console.error(line);
  for (const line of setupNotices.summaryLinesOnce(setupNotices.readNotices(root), { env }))
    log(line);
  return lines.length;
}

/** The way forward, by the kind of failure the rows show (a certificate, DNS, a timeout, an HTTP status, the disk). */
function failureHints(failed) {
  const cause = require("./electron-module.cjs").load("net-cause.cjs");
  const kinds = new Set(
    failed.map((row) => cause.classifyNetworkError(String(row.error || "")).kind),
  );
  const text = failed.map((row) => String(row.error || "")).join(" ");
  const again = "then run: npm run setup:python";
  const hints = [];
  if (/not enough disk|ENOSPC|disk full/i.test(text)) hints.push(`free disk space, ${again}`);
  if (/SHA-256|checksum/i.test(text))
    hints.push(`the file did not match its SHA-256 and was removed; ${again}`);
  if (kinds.has("cert"))
    hints.push(
      `the certificate was not trusted by Node (a TLS-inspecting proxy or antivirus): NODE_USE_SYSTEM_CA=1 uses the Windows store, ${again}`,
    );
  if (kinds.has("dns"))
    hints.push(`DNS did not resolve a model host (check the DNS server or a proxy), ${again}`);
  if (kinds.has("timeout") || kinds.has("reset"))
    hints.push(
      `the host timed out or reset the connection (a slow line, a proxy or a firewall), ${again}`,
    );
  if (kinds.has("notfound") || kinds.has("forbidden") || kinds.has("unauthorized"))
    hints.push(
      `the host refused or does not have the file (HTTP 401, 403 or 404), see the row above, ${again}`,
    );
  if (kinds.has("rate"))
    hints.push(`the host is rate limiting this IP (HTTP 429): wait a few minutes, ${again}`);
  if (
    kinds.has("refused") ||
    kinds.has("ipv6") ||
    kinds.has("network") ||
    kinds.has("tls") ||
    kinds.has("proxy")
  ) {
    hints.push(
      `check the network (a proxy or a firewall can block huggingface.co and ollama.com), ${again}`,
    );
  }
  if (!hints.length) hints.push(`see the rows above, ${again}`);
  return hints.map((hint) => `[FRIDAY] ${hint[0].toUpperCase()}${hint.slice(1)}`);
}

/** One line per model that could not be fetched, and the way forward. Empty when all is well. */
function failureReport(rows) {
  // An optional bigger model that could not be fetched is a note, not a failed setup.
  const failed = (rows || []).filter((row) => !row.ok && !row.optional);
  if (!failed.length) return [];
  // The floor refusal is not a download: it is said once, in its own words.
  const floor = failed.find((row) => row.id === "pc-floor");
  if (floor) return [`[FRIDAY] ACTION REQUIRED  ${floor.error}`];
  return [
    `[FRIDAY] ACTION REQUIRED  ${consoleTable.countText(failed.length, "model download")} did not finish:`,
    ...failed.map(
      (row) => `[FRIDAY]   - ${row.id}: ${String(row.error || "failed").slice(0, 160)}`,
    ),
    ...failureHints(failed),
    "[FRIDAY] (or npm run doctor, which repairs and checks again)",
  ];
}

/** True when the row's source carries a SHA-256 the downloader checked (a pinned file or a pinned repository). */
const pinnedDigest = (row) =>
  (row.job?.sources || []).some(
    (source) =>
      Boolean(source.sha256) ||
      (source.kind === "hf-repo" && Boolean(voicePins.pinForRepo(source.repo))),
  );

/** One board row for a zip of the llama.cpp release: "cuda-13.5-x64", "cudart-13.5-x64", "cpu-x64". */
const llamaRowId = (name) =>
  String(name)
    .replace(/^llama-b\d+-bin-win-/i, "")
    .replace(/^cudart-llama-bin-win-/i, "cudart-")
    .replace(/\.zip$/i, "");

/**
 * The one place a row of the board is finished. `present` (already on disk, nothing downloaded), `skipped` (not
 * needed, no bar) and `sha` (the digest was checked) are passed to the board as data; a board that predates them
 * still gets `ok`, `note` and `bytes`, which is all it ever read.
 */
function finishRow(ui, id, outcome) {
  if (!ui) return;
  const { present, skipped, sha, noDigest, seconds, ...legacy } = outcome;
  ui.finish(id, {
    ...legacy,
    ...(present ? { present: true } : {}),
    ...(skipped ? { skipped: true } : {}),
    ...(sha ? { sha: true } : {}),
    ...(noDigest ? { noDigest: true } : {}),
    ...(seconds ? { seconds } : {}),
  });
}

/**
 * The reason the build the plan chose was not installed: the attempt of that very step (a failed download, a plan or a
 * health problem), else the reason it was skipped. Another step's reason (no Vulkan driver) is never printed for it.
 * With no named step, the first real failure, then the first skip.
 */
function stepReason(attempts, backend) {
  const rows = (Array.isArray(attempts) ? attempts : []).filter(
    (row) => row && !row.ok && row.reason,
  );
  const own = backend ? rows.filter((row) => row.backend === backend) : rows;
  return (own.find((row) => row.stage !== "skipped") || own[0])?.reason;
}

/**
 * Install the llama.cpp build of this PC from the pinned release (electron/engine-install.cjs installPinnedLlama):
 * the zips the plan's first step needs (a CUDA build with its cudart zip), each SHA-256 checked, unpacked under
 * `<root>/runtime/engines/llama.cpp`, started once as a health check; a step that fails is removed and the next one
 * down is tried (CUDA, Vulkan, CPU). One calm line per step. Returns `{ ok, backend, bin }` or `{ ok: false, error }`.
 * `ctx`: `facts` (the measured PC; none means the CPU build), `backend` (the plan's first step), `fetchModel`, `llama`
 * (tests: `pin`, `download`, `extract`, `health`, `verify`, `diskFree`), `log`, `env`, `board` (draw a live board).
 */
async function installLlamaEngine(root, ctx) {
  const { facts, backend, fetchModel, llama = {}, log, env } = ctx;
  const installers = path.join(root, "runtime", "installers");
  const pooledDir = path.join(installers, "llamacpp");
  const sizes = new Map();
  const open = new Set();
  let ui = null;
  let fetchedBytes = 0; // the zips that really arrived here (a pooled or present one is not counted)
  const say = (line) => (ui ? ui.say(line) : log(line));
  const finish = (id, outcome) => {
    open.delete(id);
    finishRow(ui, id, outcome);
  };
  const python = env.FRIDAY_PYTHON || process.env.FRIDAY_PYTHON || "python";
  const fetchZip = async (url, dest, o) => {
    const name = path.basename(dest);
    const pooled = path.join(pooledDir, name);
    // The CPU zip the pool already fetched and checked is the same file: it moves into the installer's place.
    if (!fs.existsSync(dest) && fs.existsSync(pooled)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      require("./electron-module.cjs").load("safe-write.cjs").renameWithRetry(pooled, dest);
    }
    const id = llamaRowId(name);
    const wanted = String(o?.sha256 || "").toLowerCase();
    if (
      fs.existsSync(dest) &&
      wanted &&
      electronModule.load("model-download.cjs").hashFile(dest) === wanted
    ) {
      finish(id, { ok: true, present: true, bytes: bytesOnDisk(dest) });
      return;
    }
    // The seconds of THIS zip (the step-wide clock made the second zip's speed look slower than its line).
    const began = Date.now();
    const result = await fetchModel(
      {
        modelId: "llama.cpp",
        dir: installers,
        sources: [
          {
            kind: "url",
            url,
            sha256: wanted,
            ...(sizes.get(name) ? { bytes: sizes.get(name) } : {}),
            label: `llama.cpp ${name} (official release)`,
          },
        ],
      },
      (event) => ui?.update(id, event),
      undefined,
    );
    if (!result?.ok) {
      finish(id, { ok: false, note: String(result?.error || "download failed") });
      throw new Error(result?.error || "download failed");
    }
    const arrived = Number(result.bytes) || bytesOnDisk(dest);
    fetchedBytes += arrived;
    finish(id, {
      ok: true,
      bytes: arrived,
      seconds: Math.max(1, (Date.now() - began) / 1000),
      sha: true,
    });
  };
  const freeBytes = (dir) => {
    try {
      let where = dir;
      while (where && !fs.existsSync(where) && path.dirname(where) !== where)
        where = path.dirname(where);
      const stat = fs.statfsSync(where);
      return Number(stat.bavail) * Number(stat.bsize);
    } catch {
      return null;
    }
  };
  const out = await engineInstall.installPinnedLlama(
    root,
    {
      facts,
      ...(backend ? { backend } : {}),
      // `only` already holds the chain to one backend; dropping the CPU step there would leave a CPU update nothing.
      ...(ctx.keepCurrent && !ctx.only ? { keepCurrent: true } : {}),
      ...(ctx.only ? { only: ctx.only } : {}),
      ...(llama.pin ? { pin: llama.pin } : {}),
      ...(ctx.tag ? { tag: ctx.tag } : {}),
      // ROCm, SYCL, OpenVINO and the Adreno builds are optional: only FRIDAY_SETUP_OPTIONAL_LLAMA=1 tries them.
      optional:
        String(env.FRIDAY_SETUP_OPTIONAL_LLAMA ?? process.env.FRIDAY_SETUP_OPTIONAL_LLAMA ?? "") ===
        "1",
    },
    {
      // One calm line per step: the sizes before the download and a step that fell. The board rows (or the verified
      // line, where there is no board) carry the rest; "downloading", "unpacking" and "checking" are not repeated.
      emit: (line) => {
        if (/^(downloading|unpacking|checking that|copying) /.test(line)) return;
        if (ui && /^downloaded /.test(line)) return;
        say(`[FRIDAY] llama.cpp ${line}`);
      },
      dropArchives: true,
      extract:
        llama.extract ||
        ((zip, dest) =>
          llamaRuntime.extractZip(zip, dest, { python, ...(llama.run ? { run: llama.run } : {}) })),
      health:
        llama.health ||
        (async (bin, args) => {
          const started = await llamaRuntime.healthCheck(bin, args);
          // A newer build that cannot hold several models never replaces one that can: the build in use stays.
          if (
            started?.ok &&
            (ctx.keepCurrent || ctx.only) &&
            require("./llama-proof.cjs").canServeSeveral(bin) === false
          )
            return { ok: false, reason: "this build cannot serve several models" };
          return started;
        }),
      ...(llama.verify ? { verify: llama.verify } : {}),
      diskFree: llama.diskFree || freeBytes,
      download: llama.download || fetchZip,
      stepStart: (_entry, planned) => {
        for (const zip of planned.zips) sizes.set(path.basename(zip.name), zip.bytes);
        // A cudart zip whose files are copied from the build already here (`zip.reused`) gets no download row.
        const todo = planned.zips.filter(
          (zip) =>
            !zip.reused &&
            !fs.existsSync(path.join(installers, "llama.cpp", path.basename(zip.name))) &&
            !fs.existsSync(path.join(pooledDir, path.basename(zip.name))),
        );
        if (!ctx.board || !todo.length) return;
        ui = openProgressBoard(log !== console.log ? { log } : {});
        for (const zip of todo) open.add(llamaRowId(zip.name));
        ui.start(todo.map((zip) => ({ id: llamaRowId(zip.name), approxBytes: zip.bytes })));
      },
      stepEnd: (_entry, ok) => {
        if (!ui) return;
        if (!ok) for (const id of [...open]) finish(id, { ok: false, note: "step failed" });
        ui.stop();
        ui = null;
      },
    },
  );
  if (out.ok) {
    for (const f of out.steppedDown || [])
      log(
        `[FRIDAY] INFO     llama.cpp: the ${f.backend} build was not used (${f.reason}); stepped down`,
      );
    for (const f of out.optional || [])
      log(
        `[FRIDAY] ${f.ok ? "ok      " : "NOTE    "} llama.cpp ${f.backend} build ${f.ok ? "installed" : `not used (${f.reason})`}`,
      );
    for (const f of out.notApplicable || [])
      log(`[FRIDAY] INFO     llama.cpp: ${f.backend} build not applicable here (${f.reason})`);
    log(
      `[FRIDAY] ok       llama.cpp ${out.tag} installed: ${out.backend} build (${out.variant})${out.reused ? ", already current" : ""} at ${out.bin}`,
    );
    return {
      ok: true,
      backend: out.backend,
      bin: out.bin,
      bytes: fetchedBytes,
      tag: out.tag,
      newestTag: out.newestTag,
    };
  }
  if (ctx.keepCurrent) {
    // The CPU build is still in use and still healthy: one calm line, the reason in the step lines above it.
    const why = stepReason(out.attempts, backend);
    log(
      `[FRIDAY] ${strict(env) ? "FAIL    " : "NOTE    "} llama.cpp: the ${backend || "GPU"} build was not installed${why ? ` (${why})` : ""}; the ${ctx.keepCurrent} build stays in use`,
    );
    return { ok: false, error: out.error, kept: true };
  }
  log(`[FRIDAY] ${strict(env) ? "FAIL    " : "NOTE    "} ${out.error}`);
  return { ok: false, error: out.error };
}

/**
 * Finishes the sentence about the GPU llama.cpp build the plan chose, naming it by its release asset id, but only when that id is pinned in
 * `config/friday-core.json` (`runtime.assets`: cuda-12.4-x64, cuda-13.5-x64, rocm-10.0-x64, vulkan-x64, ...). A build with
 * no pinned asset is never named, so the message cannot promise an engine that does not exist.
 */
function llamaBuildNote(install, manifest) {
  const assets = Array.isArray(manifest?.runtime?.assets) ? manifest.runtime.assets : [];
  const id = install?.assetId;
  if (id && assets.some((a) => a && a.id === id))
    return `is planned as ${id}; setup downloads it, checks its SHA-256 and starts it once, and keeps the CPU build of the newest release as the fallback`;
  return "has no pinned release asset in this FRIDAY, so the CPU build stays";
}

// ---------------------------------------------------------------- FRIDAY Core, recall and bge-m3 (optional job)

const GIB = 1024 ** 3;
/** The embedding model the kernel asks Ollama for (kernel/embedder.py DEFAULT_MODEL, config/kernel.yaml memory.embed_model). */
const EMBED_MODEL = "bge-m3";
/** The one command that finishes or repairs this job; the notices and the Doctor rows name it. */
const CORE_REPAIR = "node scripts/prefetch-models.cjs --core";
/** The disk rule: free space after the required items must be at least this many times the files, plus the reserve. */
const { CORE_DISK_FACTOR, CORE_DISK_RESERVE_BYTES, ollamaHolds } = require("./doctor-probes.cjs");

const gbText = (bytes) => consoleTable.formatBytes(Number(bytes) || 0);

/** What is still to fetch of one planned Core job, in bytes (a file of the pinned size on disk counts as there). */
function coreBytesLeft(assets) {
  return assets.reduce(
    (sum, asset) => sum + (asset.present ? 0 : (asset.bytes ?? asset.sizeHint ?? 0)),
    0,
  );
}

/**
 * The optional FRIDAY Core job of this PC, as data (nothing is fetched here). `facts` carries `ramGb`, `ramFreeGb` and
 * `diskFreeGb` (the measured facts of electron/hardware.cjs, or the `pc` of a setup plan). `pickVariant` of
 * electron/friday-core.cjs picks the brain that fits that memory; the recall embedder and bge-m3 (Ollama) come with it.
 * `opts`: `root` (the FRIDAY folder), `env`, `requiredBytes` (what the required items still have to download),
 * `manifest` and `pack` (tests). The disk gate is all or nothing: the job runs only when the free space after the
 * required items is at least 1.3 times the files plus 10 GB; otherwise `jobs` is empty and `lines` says why.
 * Returns `{ enabled, pick, jobs, skipped, gate, lines }`; each job is optional and names its repair.
 */
function coreJobs(facts = {}, opts = {}) {
  const env = opts.env || process.env;
  const out = {
    enabled: enabled(env, "FRIDAY_PREFETCH_CORE"),
    pick: null,
    jobs: [],
    skipped: [],
    gate: { ok: true, needGb: 0, freeAfterGb: null },
    lines: [],
  };
  const info = (text) => out.lines.push(`[FRIDAY] INFO     ${text}`);
  if (!out.enabled) {
    info("FRIDAY Core is switched off here (FRIDAY_PREFETCH_CORE=0)");
    return out;
  }
  const friday = electronModule.load("friday-core.cjs");
  const deps = {
    ...(opts.manifest !== undefined ? { manifest: opts.manifest } : {}),
    ...(opts.pack !== undefined ? { pack: opts.pack } : {}),
  };
  const manifest = friday.read(deps);
  const kindOf = (id) => (manifest?.mirrors || []).find((m) => m.id === id)?.kind || "";
  const plan = (variant) => {
    const planned = friday.planAssets(opts.root, variant, deps);
    if (!planned.ok) return planned;
    return {
      ...planned,
      assets: planned.assets.map((asset) => ({
        ...asset,
        sources: asset.sources.map((source) => ({
          ...source,
          kind: source.kind || kindOf(source.id),
        })),
      })),
    };
  };
  const ramGb = Number(facts.ramGb);
  const freeGb = facts.ramFreeGb == null ? null : Number(facts.ramFreeGb);
  out.pick = friday.pickVariant(ramGb > 0 ? ramGb : null, freeGb, deps);
  const brain = out.pick.ok && out.pick.variant ? plan(out.pick.variant) : null;
  if (brain?.ok) {
    out.jobs.push({
      id: "friday-core",
      kind: "core",
      variant: out.pick.variant,
      fridayName: brain.fridayName,
      assets: brain.assets,
      unpinned: brain.skipped,
    });
  } else {
    out.skipped.push({ id: "friday-core", reason: brain?.reason || out.pick.reason });
  }
  // The recall embedder (bge-m3) is chosen by installed RAM from the manifest's recall tiers (Q8_0 from 15 GB; a smaller
  // tier is used only once the manifest carries it), never by the memory that happens to be free.
  const recallPick = friday.pickRecall(ramGb > 0 ? ramGb : null, deps);
  const recall = plan(recallPick.ok ? recallPick.variant : "recall");
  if (recall.ok)
    out.jobs.push({
      id: "friday-core-recall",
      kind: "core",
      variant: recallPick.ok ? recallPick.variant : "recall",
      ...(recallPick.ok && recallPick.quant ? { quant: recallPick.quant } : {}),
      fridayName: recall.fridayName,
      assets: recall.assets,
      unpinned: recall.skipped,
    });
  else out.skipped.push({ id: "friday-core-recall", reason: recall.reason });
  out.jobs.push({ id: EMBED_MODEL, kind: "ollama", tag: EMBED_MODEL, assets: [] });
  for (const job of out.jobs) {
    job.optional = true;
    job.repair = CORE_REPAIR;
    // A job whose files are not resolved yet plans again once they are (runCoreJobs): not part of the job's data.
    if (job.kind === "core") {
      Object.defineProperty(job, "replan", { value: () => plan(job.variant), enumerable: false });
      // The manifest this job was planned from (an injected one in a test), so the newest answer is asked for its files.
      Object.defineProperty(job, "wire", {
        value: opts.manifest !== undefined ? { manifest: opts.manifest } : {},
        enumerable: false,
      });
    }
    // A Core file is one Install Manager package (`friday-core`, electron/toolchain.cjs); bge-m3 is an ordinary Ollama model.
    if (job.kind === "core") job.installManagerId = "friday-core";
    // bge-m3 that Ollama already holds is not pulled, so it adds nothing to the disk gate.
    job.bytes =
      job.kind === "ollama"
        ? ollamaHolds(opts.ollamaHeld, job.tag)
          ? 0
          : APPROX_BYTES[EMBED_MODEL]
        : coreBytesLeft(job.assets);
  }
  const toFetch = out.jobs.reduce((sum, job) => sum + job.bytes, 0);
  const free = Number(facts.diskFreeGb);
  out.gate.needGb =
    Math.round(((toFetch * CORE_DISK_FACTOR + CORE_DISK_RESERVE_BYTES) / 1e9) * 100) / 100;
  if (toFetch > 0 && Number.isFinite(free) && free > 0) {
    out.gate.freeAfterGb = Math.round((free - (Number(opts.requiredBytes) || 0) / 1e9) * 100) / 100;
    out.gate.ok = out.gate.freeAfterGb >= out.gate.needGb;
  }
  if (!out.gate.ok) {
    const why = `not enough free disk space for FRIDAY Core (${diskGbText(out.gate.freeAfterGb)} left after the required items, ${diskGbText(out.gate.needGb)} wanted: 1.3 times its files plus ${gbOf(CORE_DISK_RESERVE_BYTES)})`;
    out.skipped.push({ id: "friday-core", reason: why });
    out.jobs = [];
    info(`FRIDAY Core skipped: ${why}`);
    return out;
  }
  for (const row of out.skipped)
    info(`${row.id === "friday-core" ? "FRIDAY Core" : row.id} skipped: ${row.reason}`);
  if (out.jobs.length) {
    const parts = out.jobs.map((job) =>
      job.kind === "ollama"
        ? `${job.tag} through Ollama`
        : `${job.fridayName}${job.variant === "recall" ? "" : ` (${job.variant})`}`,
    );
    info(
      toFetch > 0
        ? `${parts.join(", ")}, about ${gbText(toFetch)}; fetched last, a failure is only a notice, and the weights stay off until the brain A/B gate says otherwise`
        : `${parts.join(", ")} are already on this PC`,
    );
  }
  return out;
}

/**
 * Fetch one planned Core file, trying its roads in order (the upstream pin, ModelScope). A road that
 * fails, or whose bytes do not have the pinned size and SHA-256, is dropped (the file is removed) and the next one tried;
 * a file is kept only when it is whole and exact. Returns `{ ok, source }` or `{ ok: false, error }`.
 */
async function fetchCoreAsset(asset, { net, friday }) {
  const errors = [];
  for (const source of asset.sources) {
    try {
      await net.downloadUrl(source.urls[0], asset.dest, {
        sha256: asset.sha256,
        needBytes: asset.bytes,
        label: `downloading ${asset.disk} (${source.id})`,
      });
      const checked = await friday.verifySha(asset.dest, asset.sha256, { bytes: asset.bytes });
      if (!checked.ok) {
        fs.rmSync(asset.dest, { force: true });
        throw new Error(checked.reason);
      }
      return { ok: true, source: source.id };
    } catch (err) {
      fs.rmSync(asset.dest, { force: true });
      errors.push(`${source.id}: ${String((err && err.message) || err)}`);
    }
  }
  return { ok: false, error: errors.length ? errors.join("; ") : "no road to this file" };
}

/** The Ollama this job uses: the answer of its API, starting an installed one when it is not running. */
let coreOllamaStarting = null;
function coreOllama(inject = {}) {
  const net = inject.fetchImpl || fetch;
  const find = inject.find || findOllama;
  const start = inject.start || startOllama;
  const wait = inject.wait || waitUntilUp;
  return {
    up: async () => {
      const first = await ollamaUp(net);
      if (first) return first;
      // Overlapping callers share ONE start and ONE wait (a second `ollama serve` would only fight for the port).
      if (coreOllamaStarting) return coreOllamaStarting;
      const exe = find()?.exe;
      if (!exe) return null;
      coreOllamaStarting = (async () => {
        start(exe);
        return wait(() => ollamaUp(net), { totalMs: 10_000, capMs: 1000 });
      })().finally(() => {
        coreOllamaStarting = null;
      });
      return coreOllamaStarting;
    },
    pull: async (tag) => {
      let total = 0;
      const out = await ollamaPull(tag, {
        fetchImpl: fetch,
        onEvent: (event) => {
          if (Number(event?.bytesTotal) > 0) total = Number(event.bytesTotal);
        },
      });
      return out.ok ? { ...out, bytes: total } : out;
    },
  };
}

/**
 * Run a `coreJobs` set one job at a time. Every row is optional (`optional: true`), so a failure is a NOTE line and a
 * notice in the record, never a stop. Files already on disk with the pinned size are not fetched again, and an Ollama
 * that already holds bge-m3 is not asked to pull it. `deps`: `net` (`downloadUrl`, `headInfo`),
 * `ollama` (`up`, `pull`), `log`. Never throws.
 */
async function runCoreJobs(
  root,
  set,
  { net, ollama, log = console.log, resolver, newestCheck, env = process.env } = {},
) {
  const transfer = net || electronModule.load("model-download.cjs");
  const friday = electronModule.load("friday-core.cjs");
  const rows = [];
  // Every Core file is compared with the newest commit once per run (the resolver keeps one answer per run id); a caller
  // that injects its own downloader without a resolver (the tests) stays offline unless it asks with `newestCheck`.
  const newestWanted = newestCheck !== undefined ? Boolean(newestCheck) : !net || Boolean(resolver);
  for (const job of set?.jobs || []) {
    let row;
    try {
      if (job.kind === "ollama") {
        const engine = ollama || coreOllama();
        const held = await engine.up();
        if (!held)
          row = { ok: false, error: `Ollama is not running, so ${job.tag} was not pulled` };
        else if (ollamaHolds(held, job.tag)) row = { ok: true, downloaded: false };
        else {
          log(`[FRIDAY] fetching ${job.id} through Ollama`);
          const pulled = await engine.pull(job.tag);
          row = pulled.ok
            ? { ok: true, downloaded: true, source: "ollama", bytes: Number(pulled.bytes) || 0 }
            : { ok: false, error: pulled.error || "the pull failed" };
        }
      } else {
        let downloaded = false;
        let replaced = false;
        let sizeOnly = false;
        let newest = "";
        let fetched = 0;
        const sources = new Set();
        row = { ok: true, downloaded: false };
        let assets = job.assets;
        let records = null;
        // The files' commit, exact size and SHA-256 are read from the source first, every run (never only the first
        // one): a newest commit that lacks a file (or an unreachable source) leaves a copy that is already here alone
        // (KEPT) and is a notice otherwise.
        if (
          (newestWanted || assets.some((a) => a.resolved === false)) &&
          typeof job.replan === "function"
        ) {
          const here = assets.every(
            (a) => (fs.statSync(a.dest, { throwIfNoEntry: false })?.size || 0) > 0,
          );
          const got = await friday.resolveVariant(job.variant, {
            root,
            ...(job.wire || {}),
            ...(resolver ? { resolver } : {}),
            installed: here,
          });
          if (got.ok) {
            assets = job.replan().assets || assets;
            records = got.records;
          } else if (got.state === "kept") {
            log(`[FRIDAY] KEPT     ${got.notice}`);
            assets = [];
            row = { ok: true, downloaded: false, kept: true, notice: got.notice };
          } else {
            assets = [];
            row = { ok: false, error: got.reason };
          }
        }
        const remember = (asset, record) => {
          const from = asset.upstream;
          if (!record || !from) return;
          try {
            electronModule.load("pin-resolver.cjs").recordInstall(
              friday.hfId(from.repo, from.file),
              {
                version: record.version,
                sha256: asset.sha256,
                path: asset.dest,
                url: record.url || "",
                digestSource: record.digestSource || "official",
              },
              { root },
            );
          } catch {
            /* the record is a convenience */
          }
        };
        for (const listed of assets) {
          const there = fs.statSync(listed.dest, { throwIfNoEntry: false });
          const record = records?.[listed.disk];
          // The newest answer's own size and digest judge the file (the overlay of the resolver says the same).
          const asset = record
            ? {
                ...listed,
                sha256: /^[0-9a-f]{64}$/i.test(String(record.sha256 || ""))
                  ? String(record.sha256).toLowerCase()
                  : listed.sha256,
                bytes: Number(record.size) > 0 ? Number(record.size) : listed.bytes,
              }
            : listed;
          if (there && there.size === asset.bytes) {
            if (!record) {
              // The newest commit was not asked (a test, or no answer): the size is all that was compared.
              sizeOnly = true;
              continue;
            }
            newest = newest || String(record.version);
            const from = asset.upstream;
            const id = from ? friday.hfId(from.repo, from.file) : "";
            // The install record vouches for this commit and file, and the file was not written since: no new hash.
            if (
              id &&
              electronModule
                .load("pin-resolver.cjs")
                .stampCovers(
                  id,
                  asset.dest,
                  { version: record.version, sha256: asset.sha256, bytes: asset.bytes },
                  { root },
                )
            )
              continue;
            // No record yet (an older install) or the file changed: held to the newest digest once, then recorded.
            log(
              `[FRIDAY] checking ${job.id}: ${asset.disk} against the newest published SHA-256 (once)`,
            );
            const checked = await friday.verifySha(asset.dest, asset.sha256, {
              bytes: asset.bytes,
            });
            if (checked.ok) {
              remember(asset, record);
              continue;
            }
            log(
              `[FRIDAY] NOTE     ${job.id}: ${asset.disk} on disk is not the newest published file; fetching it again`,
            );
          }
          if (there) replaced = true;
          log(`[FRIDAY] fetching ${job.id}: ${asset.disk} (${gbText(asset.bytes)})`);
          const got = await fetchCoreAsset(asset, { net: transfer, friday });
          if (!got.ok) {
            row = { ok: false, error: `${asset.disk}: ${got.error}` };
            break;
          }
          downloaded = true;
          fetched += asset.bytes;
          sources.add(got.source);
          if (record) {
            newest = newest || String(record.version);
            remember(asset, record);
          }
        }
        if (row.ok)
          row = {
            ...row,
            ok: true,
            downloaded,
            ...(downloaded ? { source: [...sources].join(", "), bytes: fetched } : {}),
            ...(sizeOnly && !downloaded ? { sizeOnly: true } : {}),
            ...(records
              ? {
                  version: newest,
                  newest,
                  action: downloaded ? (replaced ? "update" : "install") : "reuse",
                }
              : {}),
            ...(assets[0]?.dest ? { path: path.dirname(assets[0].dest) } : {}),
            checkedAt: new Date().toISOString(),
            runId: String(env.FRIDAY_RUN_ID || ""),
          };
      }
    } catch (err) {
      row = { ok: false, error: String((err && err.message) || err) };
    }
    const done = {
      id: job.id,
      optional: true,
      repair: job.repair,
      ...(job.installManagerId !== undefined ? { installManagerId: job.installManagerId } : {}),
      ...row,
    };
    if (done.ok)
      log(
        done.downloaded
          ? `[FRIDAY] ok       ${job.id} (${done.source || "downloaded"})`
          : `[FRIDAY] ok       ${job.id} ${done.sizeOnly ? "size checked" : done.newest ? "newest checked" : "found on disk"}; not downloaded again`,
      );
    else
      log(
        `[FRIDAY] NOTE     ${job.id} did not arrive (${done.error}); setup goes on. Finish it with: ${CORE_REPAIR}`,
      );
    rows.push(done);
  }
  return rows;
}

// ------------------------------------------------------------------ candidates (opt-in evaluation weights)

/** The switch that fetches the candidate models (decision D7): off by default, never a notice when off. */
const { CANDIDATES_SWITCH } = setupPlan;
const CANDIDATE_REPAIR = `set ${CANDIDATES_SWITCH}=1 and run: node scripts/prefetch-models.cjs --phase candidates`;
const CANDIDATE_KINDS = new Set(["brain", "stt", "tts", "memory"]);
/** Scripts, pickles and programs are never fetched: a candidate is weights and plain data only. */
const CANDIDATE_BLOCKED =
  /\.(py|pyc|pt|pth|ckpt|pkl|pickle|exe|dll|bat|cmd|ps1|sh|msi|js|cjs|mjs|bin|npy|npz|joblib|dill)$/i;
/** The one `.bin` a candidate may carry: the CTranslate2 weights file, `model.bin`, of a ct2 row (plain tensors, no code). */
const isCt2Weights = (row, name) =>
  row.runner === "ct2" && path.posix.basename(name).toLowerCase() === "model.bin";
/** Names Windows cannot create or silently rewrites: CON, PRN, AUX, NUL, COM1-9, LPT1-9 (with any extension). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const huggingFaceUrl = (repo, revision, name) =>
  `https://huggingface.co/${repo}/resolve/${revision}/${name.split("/").map(encodeURIComponent).join("/")}`;

/**
 * Every candidate row of this FRIDAY, from the three places that list one: `CANDIDATES` of electron/voice-pins.cjs (speech
 * and voice), the `candidates.rows` of config/friday-core.json (brain and memory weights for a separate runner) and the
 * variants of that manifest flagged `candidate: true` (they keep their folder under models/friday-core). Each row names its
 * files with the pinned bytes and SHA-256; `folder` is where its manifest.json goes (models/candidates/<kind>/<id>).
 * `deps`: `manifest`, `pins`, `friday` (the tests).
 */
function candidateCatalog(root, deps = {}) {
  const friday = deps.friday || electronModule.load("friday-core.cjs");
  const manifest = deps.manifest !== undefined ? deps.manifest : friday.read();
  const pins = deps.pins !== undefined ? deps.pins : voicePins.CANDIDATES;
  const under = (...parts) => path.join(root, ...parts);
  const rows = [];
  for (const [id, row] of Object.entries(pins && typeof pins === "object" ? pins : {})) {
    if (!row || row.candidate !== true) continue;
    rows.push({
      id,
      kind: row.kind,
      runner: row.runner || "",
      repo: row.repo,
      revision: row.revision,
      licence: row.license || "",
      source: `https://huggingface.co/${row.repo}`,
      dir: String(row.dir || ""),
      via: "url",
      files: Object.entries(row.files || {}).map(([name, file]) => ({
        name,
        bytes: file?.bytes,
        sha256: file?.sha256,
        ...(file?.sizeHint ? { sizeHint: file.sizeHint } : {}),
      })),
    });
  }
  for (const row of Array.isArray(manifest?.candidates?.rows) ? manifest.candidates.rows : []) {
    if (!row || row.candidate === false) continue;
    rows.push({
      id: row.id,
      kind: row.kind,
      runner: row.runner || "",
      repo: row.repo,
      revision: row.revision,
      licence: row.licence?.id || "",
      source: row.licence?.source || `https://huggingface.co/${row.repo}`,
      dir: String(row.dir || ""),
      via: "url",
      files: (Array.isArray(row.files) ? row.files : []).map((file) => ({
        name: file?.name,
        bytes: file?.bytes,
        sha256: file?.sha256,
        ...(file?.sizeHint ? { sizeHint: file.sizeHint } : {}),
      })),
    });
  }
  for (const variant of Array.isArray(manifest?.variants) ? manifest.variants : []) {
    if (!variant || variant.candidate !== true) continue;
    const first = variant.files?.[0]?.upstream || {};
    rows.push({
      id: variant.id,
      kind: variant.kind,
      runner: variant.runner || "",
      repo: first.repo,
      revision: first.revision,
      licence: variant.licence?.id || "",
      source: variant.licence?.source || (first.repo ? `https://huggingface.co/${first.repo}` : ""),
      dir: "",
      via: "core",
      files: (Array.isArray(variant.files) ? variant.files : []).map((file) => ({
        name: file?.disk,
        bytes: file?.bytes,
        sha256: file?.sha256,
        ...(file?.sizeHint ? { sizeHint: file.sizeHint } : {}),
      })),
    });
  }
  return rows.map((row) => ({
    ...row,
    folder:
      CANDIDATE_ID.test(String(row.id)) && CANDIDATE_KINDS.has(row.kind)
        ? under("models", "candidates", row.kind, row.id)
        : "",
  }));
}

const CANDIDATE_ID = /^[a-z0-9][a-z0-9._-]*$/i;

/** Why a candidate row is not fetched (an unpinned, unsafe or unnamed row), or "" when it is fine. */
function candidateProblem(root, row) {
  if (!CANDIDATE_ID.test(String(row.id || ""))) return "the row has no safe id";
  if (!CANDIDATE_KINDS.has(row.kind)) return `unknown kind ${row.kind}`;
  if (row.via === "url") {
    if (!/^[\w.-]+\/[\w.-]+$/.test(String(row.repo || ""))) return "no repository";
    if (!/^[0-9a-f]{40}$/.test(String(row.revision || ""))) return "the revision is not resolved";
    const dir = String(row.dir || "");
    const full = path.resolve(root, dir);
    const inside = path.relative(path.resolve(root, "models"), full);
    if (!dir || dir.includes("\\") || inside.startsWith("..") || path.isAbsolute(inside))
      return "the folder is not under models";
  }
  if (!row.files.length) return "no files are listed";
  const seen = new Set();
  for (const file of row.files) {
    const name = String(file.name || "");
    const parts = name.split("/");
    if (
      !name ||
      name.includes("\\") ||
      name.includes(":") ||
      name.startsWith("/") ||
      parts.some((part) => !part || part === "." || part === "..")
    )
      return `unsafe file name ${name || "(empty)"}`;
    if (parts.some((part) => /[. ]$/.test(part) || WINDOWS_RESERVED.test(part.split(".")[0] || "")))
      return `unsafe file name ${name} (a name Windows cannot keep as it is)`;
    if (CANDIDATE_BLOCKED.test(name) && !isCt2Weights(row, name))
      return `${name} is a script or a pickle and is never fetched`;
    if (seen.has(name)) return `${name} is listed twice`;
    seen.add(name);
    if (
      !/^[0-9a-f]{64}$/.test(String(file.sha256 || "")) &&
      !/^[0-9a-f]{40}$/.test(String(file.gitBlob || ""))
    )
      return `${name} has no published SHA-256`;
    if (!Number.isInteger(file.bytes) || file.bytes <= 0) return `${name} has no published size`;
  }
  return "";
}

/** Disk the candidate step leaves free beyond 1.3 times its files. */
const CANDIDATE_RESERVE_BYTES = 2 * 1024 ** 3;

const sumCandidateBytes = (rows) =>
  rows.reduce(
    (sum, row) =>
      sum +
      row.files.reduce((n, file) => n + (Number(file.bytes) || Number(file.sizeHint) || 0), 0),
    0,
  );

/**
 * The commit, exact size and SHA-256 of every file of a candidate row, read from the source (the choice, repository and
 * file names, stays in config). A small file the source lists without an LFS digest keeps its git blob id: the fetch checks
 * it and records the hash it sees first. Returns `{ row }` (resolved) or `{ error }`; never throws.
 */
async function resolveCandidateRow(root, row, { friday, resolver }) {
  try {
    if (row.via === "core") {
      const got = await friday.resolveVariant(row.id, { root, ...(resolver ? { resolver } : {}) });
      return got.ok ? { row } : { error: got.reason };
    }
    if (row.via !== "url" || !row.repo) return { row };
    // A row that already carries its commit, sizes and digests (a caller's own pin) needs no answer from the source.
    if (
      /^[0-9a-f]{40}$/.test(String(row.revision || "")) &&
      row.files.every((f) => /^[0-9a-f]{64}$/.test(String(f.sha256 || "")) && Number(f.bytes) > 0)
    )
      return { row };
    const engine = resolver || electronModule.load("pin-resolver.cjs");
    const files = [];
    const commits = new Set();
    for (const file of row.files) {
      const rec = await engine.resolve(friday.hfSpec(row.repo, file.name), { root });
      if (!rec?.ok || !(Number(rec.size) > 0))
        return {
          error: `${file.name} could not be resolved (${String(rec?.reason || "no answer").slice(0, 80)})`,
        };
      commits.add(String(rec.version || ""));
      files.push({
        ...file,
        bytes: Number(rec.size),
        sha256: /^[0-9a-f]{64}$/.test(String(rec.sha256 || "")) ? String(rec.sha256) : null,
        ...(rec.gitBlob ? { gitBlob: String(rec.gitBlob) } : {}),
      });
    }
    if (commits.size !== 1) return { error: "the source moved while it was being read" };
    return { row: { ...row, revision: [...commits][0], files } };
  } catch (err) {
    return { error: String((err && err.message) || err) };
  }
}

function readCandidateManifest(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/** Write manifest.json next to the row's record folder; an unchanged one is left alone (its fetchedAt stays). */
function writeCandidateManifest(root, row, { now }) {
  const file = path.join(row.folder, "manifest.json");
  const body = {
    repo: row.repo || "",
    revision: row.revision || "",
    files: row.files.map((f) => ({ name: f.name, bytes: f.bytes, sha256: f.sha256 })),
    licence: row.licence || "",
    source: row.source || "",
    dir: row.dir || "models/friday-core",
  };
  const before = readCandidateManifest(file);
  if (before) {
    const { fetchedAt: _was, ...rest } = before;
    if (JSON.stringify(rest) === JSON.stringify(body)) return file;
  }
  require("./atomic-json.cjs").atomicWriteJson(file, {
    ...body,
    fetchedAt: new Date(now).toISOString(),
  });
  return file;
}

/**
 * A candidate file against its published size and SHA-256. A small file the source lists with no digest is checked against
 * its git blob id and takes the SHA-256 it has now as the one it keeps (`item.sha256`, first seen).
 */
async function checkCandidateFile(friday, item) {
  if (!item.sha256 && /^[0-9a-f]{40}$/.test(String(item.gitBlob || ""))) {
    try {
      const body = fs.readFileSync(item.dest);
      if (body.length !== item.bytes)
        return { ok: false, reason: `wrong size: ${body.length} bytes, expected ${item.bytes}` };
      const nodeCrypto = require("node:crypto");
      const blob = nodeCrypto
        .createHash("sha1")
        .update(`blob ${body.length}\0`)
        .update(body)
        .digest("hex");
      if (blob !== item.gitBlob)
        return { ok: false, reason: "the file does not match its git blob id" };
      item.sha256 = nodeCrypto.createHash("sha256").update(body).digest("hex");
      return { ok: true, sha256: item.sha256 };
    } catch {
      return { ok: false, reason: "the file could not be read" };
    }
  }
  return friday.verifySha(item.dest, item.sha256, { bytes: item.bytes });
}

/**
 * Fetch one candidate row into its folder through the same downloader as every other model, file by file. A file already
 * there at the pinned size is kept (hashed once when no earlier manifest vouches for it); every other file is fetched,
 * hashed (SHA-256 and size) and removed when it is wrong. The manifest is written only when the whole row is in place.
 * Never throws; a failure is the row's `error`.
 */
async function fetchCandidateRow(root, row, { net, friday, log, now, coreDeps }) {
  const head = {
    id: `candidate-${row.id}`,
    optional: true,
    repair: CANDIDATE_REPAIR,
    installManagerId: "",
    noticeKind: "model",
    noticeId: `model:candidate-${row.id}`,
  };
  const fail = (error) => {
    log(
      `[FRIDAY] NOTE     candidate ${row.id} did not arrive (${error}); setup goes on. Finish it with: ${CANDIDATE_REPAIR}`,
    );
    return { ...head, ok: false, error: String(error).slice(0, 300) };
  };
  const problem = candidateProblem(root, row);
  if (problem) return fail(problem);
  let fetched = 0;
  try {
    const earlier = readCandidateManifest(path.join(row.folder, "manifest.json"));
    const vouched = new Map((earlier?.files || []).map((f) => [f.name, f]));
    const items = [];
    if (row.via === "core") {
      const planned = friday.planAssets(root, row.id, coreDeps);
      if (!planned.ok) return fail(planned.reason);
      if (planned.skipped.length)
        return fail(`${planned.skipped[0].disk}: ${planned.skipped[0].reason}`);
      const kindOf = (id) =>
        (coreDeps.manifest?.mirrors || []).find((m) => m.id === id)?.kind || "";
      for (const asset of planned.assets)
        items.push({
          name: asset.disk,
          bytes: asset.bytes,
          sha256: asset.sha256,
          dest: asset.dest,
          fetch: async () => {
            const got = await fetchCoreAsset(
              {
                ...asset,
                sources: asset.sources.map((source) => ({
                  ...source,
                  kind: source.kind || kindOf(source.id),
                })),
              },
              { net, friday },
            );
            if (!got.ok) throw new Error(`${asset.disk}: ${got.error}`);
          },
          verified: true,
        });
    } else {
      const base = path.resolve(root, row.dir);
      for (const file of row.files)
        items.push({
          name: file.name,
          bytes: file.bytes,
          sha256: file.sha256,
          gitBlob: file.gitBlob,
          dest: path.join(base, ...file.name.split("/")),
          fetch: async () => {
            fs.mkdirSync(path.dirname(path.join(base, ...file.name.split("/"))), {
              recursive: true,
            });
            await net.downloadUrl(
              huggingFaceUrl(row.repo, row.revision, file.name),
              path.join(base, ...file.name.split("/")),
              {
                ...(file.sha256 ? { sha256: file.sha256 } : {}),
                needBytes: file.bytes,
                label: `downloading ${file.name} (${row.id})`,
              },
            );
          },
          verified: false,
        });
    }
    for (const item of items) {
      const there = fs.statSync(item.dest, { throwIfNoEntry: false });
      if (there && there.size === item.bytes) {
        const known = vouched.get(item.name);
        // The manifest vouches only for a file that has not been written since it was recorded.
        const recorded = Date.parse(String(earlier?.fetchedAt || ""));
        const changed = !Number.isFinite(recorded) || there.mtimeMs > recorded;
        if (known && !changed && known.sha256 === item.sha256 && known.bytes === item.bytes)
          continue;
        if ((await checkCandidateFile(friday, item)).ok) continue;
        fs.rmSync(item.dest, { force: true });
      } else if (there) fs.rmSync(item.dest, { force: true });
      log(`[FRIDAY] fetching candidate ${row.id}: ${item.name} (${gbOf(item.bytes)})`);
      await item.fetch();
      if (!item.verified) {
        const checked = await checkCandidateFile(friday, item);
        if (!checked.ok) {
          fs.rmSync(item.dest, { force: true });
          throw new Error(`${item.name}: ${checked.reason}`);
        }
      }
      fetched += item.bytes;
    }
    writeCandidateManifest(root, row, { now });
  } catch (err) {
    return fail((err && err.message) || err);
  }
  log(
    fetched > 0
      ? `[FRIDAY] ok       candidate ${row.id} (${gbOf(fetched)} fetched, SHA-256 checked${row.runner === "torch" ? "; weights only, FRIDAY has no runner for them yet" : ""}); never made active`
      : `[FRIDAY] ok       candidate ${row.id} verified on disk; not downloaded again`,
  );
  return { ...head, ok: true, downloaded: fetched > 0, bytes: fetched };
}

/**
 * The `candidates` phase: evaluation weights (decision D7), never active and not part of setup. Without the owner's
 * override it returns no row and prints nothing. With the silent override (FRIDAY_SETUP_CANDIDATES=1) every row of `candidateCatalog` is fetched, one after another, into
 * <root>/models/candidates/<kind>/<id>/ (or its own folder) with a manifest.json; a failure is a notice and the run goes
 * on. `opts`: `env`, `log`, `now`, `net` (the downloader), `manifest`, `pins`, `pack` (tests). Never throws.
 */
async function prefetchCandidates(root, opts = {}) {
  const { env = process.env, log = console.log, now = Date.now() } = opts;
  let catalog = [];
  const coreDeps = {
    ...(opts.manifest !== undefined ? { manifest: opts.manifest } : {}),
    ...(opts.pack !== undefined ? { pack: opts.pack } : {}),
  };
  const friday = opts.friday || electronModule.load("friday-core.cjs");
  try {
    catalog = candidateCatalog(root, { ...opts, friday });
    coreDeps.manifest = coreDeps.manifest !== undefined ? coreDeps.manifest : friday.read();
  } catch (err) {
    log(
      `[FRIDAY] NOTE     the candidate list could not be read (${String((err && err.message) || err)}); setup goes on`,
    );
    return [];
  }
  // R10: the candidate models are not part of setup. Without the owner's override there is no row and no line;
  // they stay in the catalogue, on the Models page and in the Install Manager.
  if (!optedIn(env, CANDIDATES_SWITCH)) return [];
  // Opted in does not mean unlimited: the candidates need 1.3 times their files plus the a 2 GB reserve.
  const wantBytes = sumCandidateBytes(catalog) * 1.3 + CANDIDATE_RESERVE_BYTES;
  const haveGb = Number.isFinite(Number(opts.diskFreeGb))
    ? Number(opts.diskFreeGb)
    : osFacts(root).diskFreeGb;
  if (haveGb !== null && haveGb !== undefined && haveGb * 1e9 < wantBytes) {
    const reason = `not enough free disk space (${diskGbText(haveGb)} free, ${gbOf(wantBytes)} wanted: 1.3 times the files plus ${gbOf(CANDIDATE_RESERVE_BYTES)})`;
    log(`[FRIDAY] INFO     Candidates not fetched: ${reason}`);
    return [
      {
        id: "candidates",
        item: `Candidates (about ${gbOf(sumCandidateBytes(catalog))}; ${CANDIDATES_SWITCH}=1)`,
        ok: true,
        downloaded: false,
        skipped: true,
        state: "skipped-by-plan",
        reason,
      },
    ];
  }
  const net = opts.net || electronModule.load("model-download.cjs");
  const rows = [];
  for (const row of catalog) {
    const settled = await resolveCandidateRow(root, row, { friday, resolver: opts.resolver });
    rows.push(
      settled.row
        ? await fetchCandidateRow(root, settled.row, { net, friday, log, now, coreDeps })
        : {
            id: `candidate-${row.id}`,
            optional: true,
            repair: CANDIDATE_REPAIR,
            installManagerId: "",
            noticeKind: "model",
            noticeId: `model:candidate-${row.id}`,
            ok: false,
            error: String(settled.error).slice(0, 300),
          },
    );
  }
  return rows;
}

/** This PC's memory and free disk from the operating system, for the facts a probe could not read. */
function osFacts(root, measured = {}) {
  let diskFreeGb = null;
  try {
    let where = root;
    while (where && !fs.existsSync(where) && path.dirname(where) !== where)
      where = path.dirname(where);
    const stat = fs.statfsSync(where);
    diskFreeGb = (Number(stat.bavail) * Number(stat.bsize)) / 1e9;
  } catch {
    /* the disk gate then has no number and does not block */
  }
  return {
    ramGb: os.totalmem() / GIB,
    ramFreeGb: os.freemem() / GIB,
    diskFreeGb,
    ...Object.fromEntries(Object.entries(measured).filter(([, value]) => value != null)),
  };
}

/**
 * The optional Core job from facts to rows: plan it for this PC, print the plan, and (unless `dryRun`) run it. With no
 * `facts` this PC is measured (electron/hardware.cjs). `node scripts/prefetch-models.cjs --core` is this function, and it
 * is the repair the Doctor rows name. Never throws; returns the rows (empty for a dry run or a job that is off).
 */
async function prefetchCore(root, opts = {}) {
  const { env = process.env, log = console.log, dryRun = false } = opts;
  const facts = opts.facts || osFacts(root, await measureThisPc(root));
  // A look at the models Ollama holds (never starting it), so a bge-m3 it already has does not count against the disk gate.
  let ollamaHeld = null;
  try {
    ollamaHeld = opts.ollama ? await opts.ollama.up() : await ollamaUp(fetch);
  } catch {
    /* no list: the pull is counted as before */
  }
  const set = coreJobs(facts, {
    root,
    env,
    ...(ollamaHeld ? { ollamaHeld } : {}),
    requiredBytes: opts.requiredBytes || 0,
    ...(opts.manifest !== undefined ? { manifest: opts.manifest } : {}),
    ...(opts.pack !== undefined ? { pack: opts.pack } : {}),
  });
  for (const line of set.lines) log(line);
  if (dryRun) {
    log(
      `[FRIDAY] INFO     dry run: nothing was downloaded (${consoleTable.formatBytes(set.jobs.reduce((sum, job) => sum + job.bytes, 0))} would be fetched)`,
    );
    return [];
  }
  return runCoreJobs(root, set, {
    log,
    env,
    ...(opts.newestCheck !== undefined ? { newestCheck: opts.newestCheck } : {}),
    ...(opts.net ? { net: opts.net } : {}),
    ...(opts.ollama ? { ollama: opts.ollama } : {}),
    ...(opts.resolver ? { resolver: opts.resolver } : {}),
  });
}

module.exports = {
  APPROX_BYTES,
  registryLayerBytes,
  ollamaPartialBytes,
  pullByteCounter,
  downloadedLine,
  runFetchedBytes,
  openProgressBoard,
  ollamaFloorOf,
  pullSameSource,
  pullIsTransient,
  pullIdleMs,
  unloadResident,
  ollamaResident,
  testWindowOf,
  isCheckRow,
  fetchLine,
  llamaCppBehind,
  llamaCheckWaits,
  decideLlamaUpdate,
  withPendingLlamaUpdate,
  llamaUpdateWhy,
  formatItems,
  thisPcRows,
  runnerRelease,
  registryState,
  PHASES,
  DEFAULT_PHASES,
  writeDeferredPulls,
  readDeferredPulls,
  VOICE_PHASES,
  OPTIONAL_PHASES,
  CANDIDATES_SWITCH,
  candidateCatalog,
  candidateProblem,
  prefetchCandidates,
  planTotalBytes,
  requiredBytesOf,
  tallyOfRows,
  tallyPhase,
  toolkitFetchBytes,
  parsePhases,
  chatPullPlan,
  chatSourceOrder,
  pullChatModel,
  fetchChatGguf,
  ensureChatFile,
  chatFilesPlanned,
  llamaServes,
  sayMainRunner,
  heldModels,
  pinnedFileBytes,
  CHAT_FILES_REPAIR,
  ollamaCopy,
  ollamaCreateFrom,
  officialFamilyConfig,
  pinnedFamilyConfig,
  ollamaLayerDigests,
  ollamaStoreFreeGb,
  ollamaSpeed,
  recordChatSpeed,
  readChatSpeed,
  runInstaller,
  checkPulledDigest,
  ollamaDelete,
  planHeader,
  planItems,
  decisionsOf,
  chosenOf,
  thisPcLines,
  getsLines,
  planTable,
  planDelta,
  printPlan,
  planEtaLine,
  resetPlanPrinted,
  phaseStamps,
  finishRun,
  llamaBuildNote,
  installLlamaEngine,
  gpuLibsOnDisk,
  finishRow,
  coreJobs,
  runCoreJobs,
  coreOllama,
  prefetchCore,
  EMBED_MODEL,
  CORE_REPAIR,
  STT_SIZES,
  autoSttSize,
  strict,
  failureReport,
  recordRowNotices,
  noticeOf,
  retryViaMirror,
  sourceHostName,
  stepReason,
  planSkippedRows,
  planLines,
  planJustPrinted,
  planInstalledStamp,
  pcMeasureLine,
  recordedPlanState,
  pcFingerprint,
  chatTargets,
  writePlanRecord,
  CHAT_MODEL,
  OLLAMA_MODELS,
  prefetchPlan,
  prefetch,
  prefetchParallelism,
  ensureOllama,
  ollamaPull,
  pullMeter,
  slowPullWatch,
  ollamaAnswers,
  firstGguf,
  findOllama,
  startOllama,
  stopOllama,
  updateOllama,
  ollamaUp,
  detectOllama,
  ollamaServesChat,
  looksTransient,
  prefetchWithRetries,
  retryWaitMs,
  waitUntilUp,
  fetchMoonshine,
  readReach,
  orderByReach,
  moonshineReady,
  alreadyThere,
  resolvedHelperFits,
  bytesOnDisk,
  rowBytesOnDisk,
  voiceModelBytesOnDisk,
  voiceDryRun,
  setupCudaVerdict,
  setupProbe,
  thisPcPlan,
  buildReserveGbFor,
  ollamaHeldFromManifests,
  onnxruntimeInstalled,
  useLatestInstaller,
  readPlanSync,
  readPcRecord,
  writePcRecord,
  forgetPcRecord,
  readStoredPcRecord,
  recordedNvidiaVerdict,
  retryProbeGroups,
  recordedGpus,
  measureThisPc,
  plainBlocked,
  voiceJobId,
  voiceModelJob,
  HF_FILE_CHAIN,
  chainFamily,
  hfFileChain,
  hfFileSources,
  paintEvent,
  planPinFiles,
  planPinJob,
  applyOnDemand,
  fetchPlanPin,
  recordLedgerRows,
  recordEngine,
  resolveCandidateRow,
  resolvePlanPin,
  dataPinJob,
  dataPinThere,
  dataPython,
  adoptVenvPython,
  fetchDataPin,
  unpackDataArchive,
  dataLicenceNote,
  derivedEarJob,
  PLAN_JSON,
  MOONSHINE_DIR,
};

/** Does this failure look like the network dropping out for a moment, rather than a file that is wrong? */
function looksTransient(error) {
  const text = String(error || "");
  // A refusal by policy or by a digest is a verdict, never a blip: "not installed unchecked" also contains "stalled".
  if (/no SHA-256|not installed unchecked|SHA-256 mismatch/i.test(text)) return false;
  // A certificate that is not trusted, a 401/403 and a 404 are the same on the next try: waiting 150 s cannot mend them.
  const kind = require("./electron-module.cjs")
    .load("net-cause.cjs")
    .classifyNetworkError(text).kind;
  if (["cert", "notfound", "forbidden", "unauthorized"].includes(kind)) return false;
  if (/not enough disk|ENOSPC|disk full|SHA-256|checksum/i.test(text)) return false;
  return /offline|no such host|getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ECONNREFUSED|timed? ?out|\bstalled\b|no byte|did not finish|socket|network|\bTLS\b|\b(?:503|502|504|429)\b/i.test(
    text,
  );
}

/**
 * Run the whole step, and when something failed only because the line dropped out (a DNS blip, a Wi-Fi
 * reconnect) wait and run it again: every piece already on disk is only verified, so a second round fetches
 * just what is missing. Three more rounds with growing waits cover a short outage without anyone typing a command.
 */
/**
 * Ask `probe` until it answers or `totalMs` has gone by: the first asks come fast (200 ms, then growing by half up to
 * `capMs`), so a server that is up a moment after the start is used at once instead of after a flat 2 s wait. `sleep` and
 * the elapsed count are injectable; `onQuiet(seconds)` is called about every ten seconds of silence. Returns the answer or null.
 */
async function waitUntilUp(probe, { totalMs, capMs = 2000, sleep, onQuiet } = {}) {
  const pause = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let waited = 0;
  let delay = Math.min(200, capMs);
  let nextNote = 10_000;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (waited >= totalMs) return null;
    const step = Math.min(delay, totalMs - waited);
    await pause(step);
    waited += step;
    delay = Math.min(capMs, Math.round(delay * 1.5));
    if (onQuiet && waited >= nextNote && waited < totalMs) {
      onQuiet(Math.round(waited / 1000));
      nextNote += 10_000;
    }
  }
}

const RETRY_WAITS_SECONDS = [2, 15, 45, 90];

/** The wait before retry round `round` (1 is the first retry): a quick one first (most stops are one blip), then longer. */
function retryWaitMs(round, jitter = () => Math.floor(Math.random() * 500)) {
  const seconds = RETRY_WAITS_SECONDS[Math.min(round, RETRY_WAITS_SECONDS.length) - 1];
  return seconds * 1000 + jitter();
}

/** A row that is a test and not a download (the test prompt of a pulled model): no retry of the download can mend it. */
function isCheckRow(row) {
  return row?.kind === "check" || row?.id === "ollama-answers";
}

async function prefetchWithRetries(root, options = {}, { wait, rounds, run, jitter } = {}) {
  const env = (options && options.env) || process.env;
  const maxExtra = Number.isFinite(rounds)
    ? rounds
    : Math.max(0, Math.min(6, Math.floor(Number(env.FRIDAY_PREFETCH_RETRIES ?? 3))));
  const sleep = wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = (options && options.log) || console.log;
  const step = run || prefetch;
  let rows = await step(root, options);
  // A row a retry round could not plan again (its phase has no job for it any more) is final: never counted, never retried.
  const final = new Set();
  for (let round = 1; round <= maxExtra; round += 1) {
    // What a retry round may run again: every required row that failed, and every OPTIONAL download that failed on a network
    // problem (moonshine-en, the helper models, the second chat model). An optional check (the test prompt of a pulled model,
    // `kind: "check"`) is a notice, not a download: no retry can mend it, and waiting for it would only delay setup. An
    // optional download whose failure is a verdict (a digest, a full disk) is not retried either.
    const failed = rows.filter(
      (row) =>
        !row.ok &&
        !final.has(row.id) &&
        !isCheckRow(row) &&
        (!row.optional || looksTransient(row.error)),
    );
    if (
      !failed.length ||
      !failed.filter((row) => !row.optional).every((row) => looksTransient(row.error))
    )
      break;
    const waitMs = retryWaitMs(round, jitter);
    const seconds = Math.max(1, Math.round(waitMs / 1000));
    log(
      `[FRIDAY] INFO     ${failed.length} download(s) stopped on a network problem (${failed.map((row) => row.id).join(", ")}); trying again in ${seconds}s (round ${round + 1} of ${maxExtra + 1})`,
    );
    await sleep(waitMs);
    // Only the rows that failed run again and print; the rows that arrived stay as they were.
    const again = await step(root, {
      ...options,
      quietPlan: true,
      onlyIds: new Set(failed.map((row) => row.id)),
    });
    const redone = new Map(again.map((row) => [row.id, row]));
    for (const row of failed) if (!redone.has(row.id)) final.add(row.id);
    rows = rows.map((row) => redone.get(row.id) || row);
    for (const row of again) if (!rows.includes(row)) rows.push(row);
  }
  return rows;
}

/**
 * Whether the speech kernel itself finds cuBLAS 12 and cuDNN 9 (kernel/stt.py `cuda_runtime_ready`, the one verdict
 * that may pick a GPU speech size). Setup asks it once, only when the first hardware probe saw a graphics card and a
 * Python runtime exists; the driver alone never counts. Any failure, timeout or odd answer is "no": the plan then keeps
 * the CPU default and offers the CUDA libraries instead.
 */
function setupCudaVerdict(env = process.env, first, deps = {}) {
  try {
    if (!first || !first.gpu || !(Number(first.gpu.vramGb) > 0)) return false;
    const python = require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
    if (!python) return false;
    // The verdict is recorded with the PC record under a key (driver, the GPU runtime libraries installed in the venv,
    // the Python path): it is asked of the kernel again only when that key changes.
    const key = cudaVerdictKey(python, deps);
    const stored = deps.root ? readStoredPcRecord(deps.root)?.cudaVerdict : null;
    if (stored && stored.key === key && typeof stored.ready === "boolean") return stored.ready;
    const ready = askCudaVerdict(python, env, deps);
    if (deps.root)
      writePcRecord(
        deps.root,
        env,
        { cudaVerdict: { key, ready, at: new Date(deps.now ?? Date.now()).toISOString() } },
        deps,
      );
    return ready;
  } catch {
    return false;
  }
}

/** The `site-packages` folders of the venv of `python` (Windows `Lib`, POSIX `lib/python*`) that exist. */
function venvSitePackages(python) {
  const venv = path.dirname(path.dirname(python));
  const libRoots = [path.join(venv, "Lib", "site-packages")];
  const lib = path.join(venv, "lib");
  if (fs.existsSync(lib))
    for (const dir of fs.readdirSync(lib)) libRoots.push(path.join(lib, dir, "site-packages"));
  return libRoots.filter((site) => fs.existsSync(site));
}

/** True when a file whose name matches `pattern` lies below `dir` (at most `depth` folders down). */
function fileBelow(dir, pattern, depth = 4) {
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of names) {
    if (entry.isFile()) {
      if (pattern.test(entry.name)) return true;
    } else if (
      entry.isDirectory() &&
      depth > 0 &&
      fileBelow(path.join(dir, entry.name), pattern, depth - 1)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Which GPU library sets already sit in the venv, read from the venv itself (no process is started): the CUDA 12
 * libraries (cuBLAS 12 and cuDNN 9) and the two ONNX Runtime library bundles (CUDA 13 and CUDA 12). A set counts as
 * present when every distribution its pip bundle names is installed (`engineInstall.bundleInstalled`, the same check the
 * GPU-library executor uses, so the plan and the install never disagree), or when its known DLLs are on disk. The setup
 * ledger cannot answer this alone: the later bundles add folders to `nvidia/`, which changes what the ledger recorded for
 * the earlier ones. Anything unreadable is false, so the plan falls back to counting the download.
 */
function gpuLibsOnDisk(env = process.env, deps = {}) {
  const none = { "cuda-libs": false, "cuda13-libs": false, "cuda12-ort-libs": false };
  try {
    const python =
      deps.python ?? require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
    if (!python) return none;
    const found = { ...none };
    const sites = venvSitePackages(python);
    for (const id of Object.keys(none))
      if (engineInstall.bundleInstalled(id, sites)) found[id] = true;
    // The pair is on disk but not whole (the CUDA 13 cuDNN wrote over it): the plan installs it again.
    const fault = engineInstall.cudaPairFault(sites);
    if (fault) Object.assign(found, { "cuda-libs": false, cudaPairFault: fault });
    for (const site of sites) {
      const nvidia = path.join(site, "nvidia");
      if (!fs.existsSync(nvidia)) continue;
      if (
        fs.existsSync(path.join(nvidia, "cublas", "bin", "cublas64_12.dll")) &&
        fs.existsSync(path.join(nvidia, "cudnn", "bin", "cudnn64_9.dll"))
      )
        found["cuda-libs"] = !fault;
      if (fileBelow(nvidia, /^cudart64_13.*\.dll$/i)) found["cuda13-libs"] = true;
      if (fileBelow(nvidia, /^cudart64_12.*\.dll$/i)) found["cuda12-ort-libs"] = true;
    }
    return found;
  } catch {
    return none;
  }
}

/** `name@mtime` of the GPU runtime packages (nvidia, onnxruntime, ctranslate2) in the venv of `python`; [] when it cannot be read. */
function runtimePackageParts(python) {
  const parts = [];
  try {
    for (const site of venvSitePackages(python)) {
      for (const name of fs.readdirSync(site).sort()) {
        if (!/^(nvidia|onnxruntime|ctranslate2)/i.test(name)) continue;
        parts.push(`${name}@${Math.floor(fs.statSync(path.join(site, name)).mtimeMs)}`);
      }
    }
  } catch {
    /* an unreadable environment keys on what could be read */
  }
  return parts;
}

/**
 * The installed state a recorded plan was made for, as one cheap hash (no process is started): the llama.cpp build in use,
 * the GPU runtime packages of the venv, and the speech model folders on disk. A plan is read back only while this still
 * matches; an install stage changes it, so the next reader plans once more and records.
 */
function planInstalledStamp(root, env = process.env, deps = {}) {
  const parts = [];
  try {
    const build = llamaRuntime.installedBuild(root);
    parts.push(`llama=${build ? `${build.backend || "?"}:${build.trusted ? 1 : 0}` : "none"}`);
  } catch {
    parts.push("llama=?");
  }
  try {
    const python =
      deps.python ?? require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
    parts.push(`python=${python || ""}`, ...(python ? runtimePackageParts(python) : []));
  } catch {
    parts.push("python=?");
  }
  for (const dir of [["models"], ["cache", "stt"]]) {
    try {
      const base = path.join(root, ...dir);
      parts.push(
        `${dir.join("/")}=${fs.existsSync(base) ? fs.readdirSync(base).sort().join(",") : ""}`,
      );
    } catch {
      parts.push(`${dir.join("/")}=?`);
    }
  }
  return require("node:crypto")
    .createHash("sha256")
    .update(parts.join("|"))
    .digest("hex")
    .slice(0, 32);
}

/** The key the recorded CUDA verdict is good for: driver, Python path and the installed state of the GPU runtime packages. */
function cudaVerdictKey(python, deps = {}) {
  const facts = typeof deps.hardwareFacts === "function" ? deps.hardwareFacts() : null;
  const card = Array.isArray(facts?.gpus) ? facts.gpus.find((g) => g?.vendor === "nvidia") : null;
  const parts = [
    `driver=${card?.driver ?? facts?.driverVersion ?? ""}`,
    `python=${python}`,
    ...runtimePackageParts(python),
  ];
  return require("node:crypto").createHash("sha256").update(parts.join("|")).digest("hex");
}

/** One run of the speech kernel's own CUDA probe (kernel/stt.py --probe); any failure, timeout or odd answer is false. */
function askCudaVerdict(python, env, deps = {}) {
  try {
    const script = path.join(__dirname, "..", "kernel", "stt.py");
    const run = deps.spawnSync || require("node:child_process").spawnSync;
    const out = run(python, [script, "--probe"], {
      encoding: "utf8",
      timeout: 30000,
      windowsHide: true,
      shell: false,
      env: { ...env, FRIDAY_STT_CUDA: "1" },
    });
    if (!out || out.error || out.status !== 0) return false;
    const lines = String(out.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("{"));
    for (let at = lines.length - 1; at >= 0; at -= 1) {
      try {
        const parsed = JSON.parse(lines[at]);
        if (parsed && typeof parsed === "object") return parsed.cudaRuntimeReady === true;
      } catch {
        /* an earlier line may be the JSON */
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * The voice-plan probe of this PC with the speech kernel's CUDA verdict (see setupCudaVerdict). `deps.hardwareFacts`
 * (a function returning the measured facts of electron/hardware.cjs) lets the probe read the same facts the plan uses.
 */
function setupProbe(env = process.env, deps = {}) {
  // One nvidia-smi read per setup probe: the second probe (with the CUDA verdict) reuses the first one's answer.
  let smi;
  const nvidiaSmi = () => {
    if (smi === undefined) {
      try {
        smi = String((deps.nvidiaSmi || voiceWeights.defaultNvidiaSmi)() || "");
      } catch (error) {
        smi = error;
      }
    }
    if (smi instanceof Error) throw smi;
    return smi;
  };
  const facts = {
    nvidiaSmi,
    ...(typeof deps.hardwareFacts === "function" ? { hardwareFacts: deps.hardwareFacts } : {}),
  };
  const first = voiceWeights.probeHardware(facts);
  const verdict = setupCudaVerdict(env, first, { ...deps, hardwareFacts: facts.hardwareFacts });
  return verdict ? voiceWeights.probeHardware({ ...facts, cudaRuntimeReady: true }) : first;
}

/**
 * Is ONNX Runtime in FRIDAY's Python environment? One short isolated call of the venv Python reads the installed
 * distributions (no import, so no DLL is loaded): the CPU, GPU or DirectML wheel counts, a look-alike package does
 * not. Any failure, a missing Python or no wheel answers false, and the plan then says "install".
 */
function onnxruntimeInstalled(env = process.env, deps = {}) {
  try {
    const python = require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
    if (!python) return false;
    const run = deps.spawnSync || require("node:child_process").spawnSync;
    const code = [
      "import importlib.metadata as m",
      "names = ('onnxruntime', 'onnxruntime-gpu', 'onnxruntime-directml')",
      "found = [(n, m.version(n)) for n in names if any(d.metadata['Name'].lower() == n for d in m.distributions())]",
      "print('%s %s' % found[0] if found else 'none')",
    ].join("\n");
    const out = run(python, ["-I", "-c", code], {
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
      shell: false,
      env: { ...env, PYTHONIOENCODING: "utf-8" },
    });
    if (!out || out.error || out.status !== 0) return false;
    return /^onnxruntime(-gpu|-directml)? \S+/m.test(String(out.stdout || ""));
  } catch {
    return false;
  }
}

/** The huggingface_hub version of FRIDAY's Python environment, or "" when it is not installed (or Python is not known). */
function hubVersion(env = process.env) {
  try {
    const python = require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
    if (!python) return "";
    const out = require("node:child_process").spawnSync(
      python,
      ["-I", "-c", "import importlib.metadata as m; print(m.version('huggingface_hub'))"],
      { encoding: "utf8", timeout: 15000, windowsHide: true, shell: false },
    );
    const text = String(out?.stdout || "").trim();
    return out && !out.error && out.status === 0 && /^\d[\w.+-]*$/.test(text) ? text : "";
  } catch {
    return "";
  }
}

/**
 * Does the venv's ONNX Runtime really offer CUDAExecutionProvider (the `onnxruntime-gpu` build) or DmlExecutionProvider (`onnxruntime-directml`), not just an import? The
 * plan calls the GPU build "present" only then. `null` when no FRIDAY Python can be asked.
 */
function onnxruntimeGpuReady(env = process.env, deps = {}) {
  try {
    const python = require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
    if (!python) return null;
    // The CUDA build (CUDAExecutionProvider) or the DirectML build (DmlExecutionProvider) is "the GPU build present": a
    // healthy DirectML wheel on a PC below driver 576 is not replaced on every run.
    const build = engineInstall.onnxRuntimeBuild(python, { ...deps, env });
    // Not read in time is unknown (null), never "no GPU build": the plan does not install over what it could not read.
    if (build.unreadable) return null;
    return build.gpu || build.directml === true;
  } catch {
    return null;
  }
}

/**
 * The measured facts of this PC (electron/hardware.cjs). When they cannot be read the answer is `{ probeFailed: true }`:
 * the plan is made as if there were no GPU (nothing GPU-only is downloaded) and the "this PC" block says the graphics
 * are unknown instead of "no GPU found".
 */
/**
 * The PC record <root>/runtime/pc-measure.json is DURABLE: it belongs to the machine, not to a run, and has no age limit.
 * It holds the stable identity (electron/pc-identity.cjs: processor, memory, cards, drivers, Windows build, drive) of the
 * facts it was measured from. It is read as valid while this process still sees the same thread count, memory, processor
 * model and Windows build (all free: os.cpus(), os.totalmem(), os.release()). A new graphics card or a driver changed
 * OUTSIDE FRIDAY is noticed only when one short nvidia-smi probe is asked for (the Doctor sets FRIDAY_CHECK_GPU=1, or a
 * caller passes `checkGpu`; NVIDIA cards and drivers only) or when the owner asks for `FRIDAY_REMEASURE=1` / `--remeasure`;
 * `forgetPcRecord` drops the record after a driver, Ollama or runtime install. Another vendor's card or driver swapped
 * outside FRIDAY is noticed by `--remeasure` only. The run id is kept only as a freshness hint (the toolkit scan size is good
 * for the run that scanned). A refinement (a part first not measured, now read) keeps the identity the ledger, the plan and
 * the stamps are bound to (`fingerprint`); `measuredHash` is the hash of the facts the record holds now.
 */
const PC_RECORD_FILE = "pc-measure.json";
const PC_SEED_FILE = "pc-seed.json";
const PC_RECORD_SCHEMA = 2;
/** A probe group that failed is tried again by the next measurement only after this long; readers never retry. */
const PC_GROUP_COOLDOWN_MS = 10 * 60 * 1000;
/** The preflight seed (scripts/setup-windows.ps1 Write-PcSeed) is a minutes-old hint, never an old fact. */
const PC_SEED_MAX_AGE_MS = 60 * 60 * 1000;
/** A toolkit scan size with no run id to tie it to is good this long. */
const PC_TOOLKIT_MAX_AGE_MS = 3 * 60 * 60 * 1000;
/** What moves while the PC stays the same: kept in the record's own timestamped block, refreshed cheaply, never in the identity. */
const PC_VOLATILE_KEYS = [
  "diskFreeGb",
  "ramFreeGb",
  "vramFreeGb",
  "ollamaStoreFreeGb",
  "network",
  "power",
  "admin",
];
/** The facts each probe group owns: a retry of the group replaces exactly these. */
const PC_GROUP_KEYS = {
  gpu: [
    "gpus",
    "gpuVendor",
    "gpuName",
    "vramGb",
    "driverVersion",
    "cudaReady",
    "cudaDriverVersion",
    "hybrid",
    "integrated",
    "multiGpu",
    "vulkan",
    "directxLevel",
    "driverDate",
    "npu",
    "npuDevice",
    "nvidia",
  ],
  capabilities: [
    "arch",
    "vm",
    "virtualization",
    "edge",
    "systemDrive",
    "amx",
    "os",
    "cpu",
    "cpuClass",
    "memory",
    "drives",
    "dataRootDrive",
    "modelCacheDrive",
    "modelDrive",
    "cuda",
    "cudaRuntimeFilesFound",
    "health",
  ],
  admin: ["admin"],
};
PC_GROUP_KEYS.nvidia = PC_GROUP_KEYS.gpu;
PC_GROUP_KEYS.cpu = PC_GROUP_KEYS.capabilities;
PC_GROUP_KEYS.os = PC_GROUP_KEYS.capabilities;

/** The free space of the FRIDAY drive in GB, measured now (null when it cannot be read). A live figure, never part of the identity. */
function liveDiskFreeGb(root, deps = {}) {
  try {
    const stat = (deps.statfs || fs.statfsSync)(root && fs.existsSync(root) ? root : os.homedir());
    const free = (Number(stat.bavail) * Number(stat.bsize)) / 1e9;
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch {
    return null;
  }
}

/** The stable identity of the PC the facts describe (electron/pc-identity.cjs): the one fingerprint every stage shares. */
function pcRecordIdentity(facts) {
  const identity = electronModule.load("pc-identity.cjs");
  return identity.identityOf(identity.fromFacts(facts));
}

function pcRecordPath(root) {
  return path.join(root, "runtime", PC_RECORD_FILE);
}

/** The facts without what moves (the record keeps those in its `volatile` block) and that block. */
function splitVolatile(facts) {
  const stable = { ...facts };
  const volatile = {};
  for (const key of PC_VOLATILE_KEYS) {
    if (key in stable) {
      volatile[key] = stable[key];
      delete stable[key];
    }
  }
  if (stable.disk && typeof stable.disk === "object" && "ollamaStoreFreeGb" in stable.disk) {
    const { ollamaStoreFreeGb: store, ...rest } = stable.disk;
    volatile.disk = { ollamaStoreFreeGb: store };
    if (Object.keys(rest).length) stable.disk = rest;
    else delete stable.disk;
  }
  return { stable, volatile };
}

function joinVolatile(stable, volatile) {
  // `at` is the block's own timestamp, not a fact.
  const { at: _measuredAt, ...figures } = volatile && typeof volatile === "object" ? volatile : {};
  const facts = { ...stable, ...figures };
  if (figures.disk) {
    delete facts.disk;
    facts.disk = { ...(stable.disk || {}), ...figures.disk };
  }
  return facts;
}

/** The record as stored (no age check, no live figures), or null for a missing, damaged or self-contradicting file. */
function readStoredPcRecord(root) {
  try {
    if (!root) return null;
    const record = JSON.parse(fs.readFileSync(pcRecordPath(root), "utf8"));
    if ((record?.schema !== 1 && record?.schema !== PC_RECORD_SCHEMA) || !record.facts) return null;
    if (record.facts.probeFailed) return null;
    const whole = joinVolatile(record.facts, record.volatile);
    // The record is the PC it was written for: its identity must still match its own facts.
    if ((record.measuredHash || record.fingerprint) !== pcRecordIdentity(whole).hash) return null;
    return record;
  } catch {
    return null;
  }
}

/** A processor name as text that two sources agree on (case, spacing and the "(R)" marks do not count). */
const cpuNameKey = (value) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/\((r|tm)\)/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * True when this process sees another thread count, memory, processor model or Windows build than the record was measured
 * on. All four are free reads (os.cpus, os.totalmem, os.release), so an unchanged PC never measures again. The processor
 * names count as different only when neither contains the other (the record may hold the WMI name).
 */
function pcMovedUnderRecord(record, deps = {}) {
  try {
    const identity = electronModule.load("pc-identity.cjs");
    const cpus = deps.cpus ? deps.cpus() : os.cpus();
    const live = identity.fromOs({
      cpus,
      totalmem: deps.totalmem ? deps.totalmem() : os.totalmem(),
      arch: os.arch(),
    });
    const now = identity.identityOf(live);
    const recorded = record.identity || identity.identityOf(identity.fromFacts(record.facts));
    if (
      identity
        .diffIdentity(recorded, now)
        .some((d) => d.state === "changed" && (d.part === "threads" || d.part === "ramGb"))
    )
      return true;
    const was = cpuNameKey(recorded.parts?.cpuModel);
    const is = cpuNameKey(cpus[0]?.model);
    if (was && is && was !== is && !was.includes(is) && !is.includes(was)) return true;
    if (typeof deps.release === "function" || process.platform === "win32") {
      const release = typeof deps.release === "function" ? deps.release() : os.release();
      const liveBuild = /^\d+\.\d+\.(\d+)/.exec(String(release))?.[1];
      const wasBuild = /^\d+/.exec(String(recorded.parts?.osBuild ?? ""))?.[0];
      if (liveBuild && wasBuild && liveBuild !== wasBuild) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** The NVIDIA cards of facts as sorted "name|driver" rows (the driver as the number the vendor prints). */
function nvidiaRowsOf(gpus) {
  const driverNumber = electronModule.load("pc-identity.cjs").nvidiaDriverNumber;
  return (Array.isArray(gpus) ? gpus : [])
    .filter((g) => g && g.vendor === "nvidia" && g.integrated !== true && g.name)
    .map((g) => `${String(g.name).trim().toLowerCase()}|${g.driver ? driverNumber(g.driver) : ""}`)
    .sort();
}

/**
 * One short nvidia-smi read (name and driver, never the heavy capability probes): true when the NVIDIA cards or their
 * driver are not the ones the record holds. An answer with no card is "cannot tell" (a sleeping card, a missing tool), so
 * a PC is never measured again on silence. `deps.detectNvidia` is injected by the tests.
 */
async function nvidiaMovedUnderRecord(record, deps = {}) {
  try {
    const detect = deps.detectNvidia || electronModule.load("hardware.cjs").detectNvidia;
    const live = await detect();
    const liveRows = nvidiaRowsOf(live?.gpus);
    if (!liveRows.length) return false;
    return JSON.stringify(liveRows) !== JSON.stringify(nvidiaRowsOf(record.facts?.gpus));
  } catch {
    return false;
  }
}

/** The stored facts with the cheap live figures read now: free disk, free memory, the Ollama drive. */
function withLiveFacts(record, root, env, deps = {}) {
  const facts = joinVolatile(record.facts, record.volatile);
  const freeNow = liveDiskFreeGb(root, deps);
  if (freeNow !== null && typeof facts.diskFreeGb === "number")
    facts.diskFreeGb = Math.round(freeNow * 10) / 10;
  if (typeof facts.ramFreeGb === "number") {
    const free = (deps.freemem ? deps.freemem() : os.freemem()) / 1024 ** 3;
    if (Number.isFinite(free) && free >= 0) facts.ramFreeGb = Math.round(free * 10) / 10;
  }
  if (facts.disk && typeof facts.disk.ollamaStoreFreeGb === "number") {
    const store = (deps.ollamaStoreFree || ollamaStoreFreeGb)(env);
    if (store !== null && store !== undefined && Number.isFinite(store))
      facts.disk = { ...facts.disk, ollamaStoreFreeGb: Math.round(store * 10) / 10 };
  }
  return { ...record, facts };
}

/**
 * The PC facts (and the toolkit download size) measured on this machine, or null: no record, a record whose identity no
 * longer matches the facts it holds, or a machine whose thread count or memory is not the one it was measured on means
 * "measure again". No run id and no age limit. The cheap live figures (free disk, free memory) are read now. `deps.statfs`,
 * `deps.totalmem`, `deps.cpus` and `deps.freemem` are injected by the tests.
 */
function readPcRecord(root, env = process.env, deps = {}) {
  try {
    const record = readStoredPcRecord(root);
    if (!record || pcMovedUnderRecord(record, deps)) return null;
    return withLiveFacts(record, root, env, deps);
  } catch {
    return null;
  }
}

/** The status of each probe group of a measurement: `{ name: { status: "ok" | "failed", at, error? } }`. */
function pcProbeGroups(facts, at, deps = {}) {
  const stamp = new Date(at).toISOString();
  const row = (ok, error) =>
    ok ? { status: "ok", at: stamp } : { status: "failed", at: stamp, error };
  const probes =
    facts?.probeErrors && typeof facts.probeErrors === "object" ? facts.probeErrors : {};
  // Facts that did not come from electron/hardware.cjs carry no probe record: nothing is known to have failed.
  const real = Array.isArray(facts?.sources);
  const platform = deps.platform || process.platform;
  const nvidiaAbsent = /not found/i.test(String(probes.nvidiaSmi ?? ""));
  return {
    cpu: row(!real || Boolean(facts.cpu?.model || facts.cpuClass), "the processor was not read"),
    gpu: row(!real || !probes.videoController, String(probes.videoController ?? "")),
    nvidia: row(
      !real || facts.nvidia?.present === true || !probes.nvidiaSmi || nvidiaAbsent,
      String(probes.nvidiaSmi ?? ""),
    ),
    os: row(
      !real || platform !== "win32" || Boolean(facts.os?.build),
      "the Windows build was not read",
    ),
    capabilities: row(
      !real || facts.sources.includes("capability-probe"),
      "the capability probes did not answer in time",
    ),
    admin: row(typeof facts?.admin === "boolean", "the administrator state was not read"),
  };
}

/** The NVIDIA block of the facts: `{ present, driver, cudaDriver, computeCap }`, present false when no NVIDIA card was found. */
function nvidiaBlockOf(facts) {
  const cards = (Array.isArray(facts?.gpus) ? facts.gpus : []).filter(
    (g) => g && g.vendor === "nvidia" && g.integrated !== true,
  );
  const card = cards[0] || null;
  const cuda = String(facts?.cudaDriverVersion ?? "");
  return {
    present: cards.length > 0,
    driver: card?.driver ?? null,
    cudaDriver: /^\d+(\.\d+)?$/.test(cuda) ? cuda : null,
    computeCap: card?.computeCap ?? null,
  };
}

/** Graphics-card rows ("name|memory|driver|compute capability") where the later rows only fill fields the earlier ones left empty. */
function gpuRowsRefined(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length)
    return false;
  const byName = new Map(after.map((row) => [String(row).split("|")[0], String(row).split("|")]));
  if (byName.size !== after.length) return false;
  return before.every((row) => {
    const was = String(row).split("|");
    const now = byName.get(was[0]);
    return (
      Boolean(now) && was.every((field, i) => field === "" || field === "null" || field === now[i])
    );
  });
}

/**
 * True when `after` differs from `before` only by parts `before` did not measure (a probe that timed out the first time and
 * answered on the retry): the same PC, read more completely. A part that changed, or that went from measured to missing, is not one.
 */
function isRefinement(before, after) {
  try {
    const identity = electronModule.load("pc-identity.cjs");
    const diff = identity.diffIdentity(before, after);
    return (
      diff.length > 0 &&
      diff.every(
        (d) =>
          (d.state === "not measured" && d.before === null) ||
          (d.part === "gpus" && gpuRowsRefined(d.before, d.now)),
      )
    );
  } catch {
    return false;
  }
}

/**
 * Records the facts (and any extra field, e.g. `toolkitBytes`); best effort. A patch without facts merges into the stored
 * record, however old. The read, the merge and the write happen under the record's lock, so two processes (a setup stage,
 * the Doctor, the build) never drop each other's keys. `fingerprint` (and `identity.hash`) is what the ledger, the plan and
 * the stamps are bound to: it stays when a retry only fills parts that were not measured before (a refinement), and moves
 * when a measured part changed. `measuredHash` is always the hash of the facts held now.
 */
function writePcRecord(root, env, patch, deps = {}) {
  try {
    if (!root) return null;
    const atomic = require("./atomic-json.cjs");
    return atomic.withFileLock(pcRecordPath(root), () =>
      writePcRecordLocked(root, env, patch, deps),
    );
  } catch {
    return null;
  }
}

function writePcRecordLocked(root, env, patch, deps) {
  const atomic = require("./atomic-json.cjs");
  const now = deps.now ?? Date.now();
  const runId = require("./run-state.cjs").currentRunId(env);
  if (patch.facts?.probeFailed) {
    // A failed measurement never replaces a good record; with none it leaves a marker so no reader re-measures at once.
    if (!readStoredPcRecord(root)) {
      atomic.atomicWriteJson(
        pcRecordPath(root),
        { schema: PC_RECORD_SCHEMA, probeFailedAt: new Date(now).toISOString() },
        { space: 0, newline: false },
      );
    }
    return null;
  }
  const before = readStoredPcRecord(root);
  if (!patch.facts && !before) return null;
  const { facts: given, groups: givenGroups, retried, ...extra } = patch;
  const whole = given || joinVolatile(before.facts, before.volatile);
  const identity = pcRecordIdentity(whole);
  const sameFacts =
    Boolean(before) && (before.measuredHash || before.fingerprint) === identity.hash;
  const refined = Boolean(before) && !sameFacts && isRefinement(before.identity, identity);
  const same = sameFacts || refined;
  // What the ledger, the plan and the stamps are bound to moves only when the PC did.
  const bound = refined ? before.fingerprint : identity.hash;
  const carry = before && (!given || same || retried) ? before : null;
  const { stable, volatile } = splitVolatile(whole);
  const record = {
    ...(carry
      ? Object.fromEntries(
          Object.entries(carry).filter(([key]) =>
            ["toolkitBytes", "toolkitRunId", "toolkitAt", "seed", "cudaVerdict"].includes(key),
          ),
        )
      : {}),
    ...extra,
    schema: PC_RECORD_SCHEMA,
    runId: runId || carry?.runId || null,
    at:
      given && !retried ? new Date(now).toISOString() : (carry?.at ?? new Date(now).toISOString()),
    facts: stable,
    volatile: { ...volatile, at: new Date(now).toISOString() },
    groups: givenGroups || (given ? pcProbeGroups(whole, now, deps) : carry.groups),
    identity: { ...identity, hash: bound },
    fingerprint: bound,
    measuredHash: identity.hash,
  };
  atomic.atomicWriteJson(pcRecordPath(root), record, { space: 0, newline: false });
  return record;
}

/** Forgets the record: called when the driver, Ollama or a runtime was just installed, so the next reader measures again. */
function forgetPcRecord(root) {
  try {
    if (root) fs.rmSync(pcRecordPath(root), { force: true });
  } catch {
    /* a record that cannot be removed is replaced by the next measurement */
  }
}

/** The GPU rows a valid record holds (`facts.gpus`), else null (the caller probes). */
function recordedGpus(root, env = process.env, deps = {}) {
  const record = readPcRecord(root, env, deps);
  return record && Array.isArray(record.facts.gpus) ? record.facts.gpus : null;
}

/**
 * The NVIDIA verdict of a valid record: `{ present, driver, cudaDriver, computeCap }`. A record whose NVIDIA probe group
 * answered is FINAL: `present: false` means no NVIDIA card, and no reader asks nvidia-smi again. Null (the caller probes)
 * when there is no record, no NVIDIA block, or the NVIDIA probe failed.
 */
function recordedNvidiaVerdict(root, env = process.env, deps = {}) {
  const record = readPcRecord(root, env, deps);
  const block = record?.facts?.nvidia;
  if (!record || !block || typeof block.present !== "boolean") return null;
  if (record.groups?.nvidia?.status === "failed") return null;
  return block;
}

/** Whether this process runs with administrator rights: `fltmc` answers only an elevated Windows process; a Unix process asks its uid. */
function adminNow(deps = {}) {
  try {
    if (typeof deps.admin === "function") return deps.admin();
    if (typeof deps.admin === "boolean") return deps.admin;
    if ((deps.platform || process.platform) !== "win32")
      return typeof process.getuid === "function" ? process.getuid() === 0 : null;
    const r = require("node:child_process").spawnSync("fltmc", [], {
      timeout: 5000,
      windowsHide: true,
      stdio: "ignore",
    });
    return r.error ? null : r.status === 0;
  } catch {
    return null;
  }
}

/** The preflight seed of this setup (<root>/runtime/pc-seed.json) when it is minutes old, else null. */
function readPcSeed(root, deps = {}) {
  try {
    const seed = JSON.parse(fs.readFileSync(path.join(root, "runtime", PC_SEED_FILE), "utf8"));
    const age = (deps.now ?? Date.now()) - Date.parse(seed?.at);
    return seed?.schema === 1 && age >= 0 && age < PC_SEED_MAX_AGE_MS ? seed : null;
  } catch {
    return null;
  }
}

/** Fills the facts the node probes left empty with what the preflight already measured, and returns what it merged. */
function mergePcSeed(root, facts, deps = {}) {
  const seed = readPcSeed(root, deps);
  const merged = [];
  if (!seed) return merged;
  if (typeof facts.admin !== "boolean" && typeof seed.admin === "boolean") {
    facts.admin = seed.admin;
    merged.push("admin");
  }
  if (!facts.os?.build && Number.isInteger(seed.osBuild) && seed.osBuild > 0) {
    facts.os = { ...(facts.os || {}), build: seed.osBuild };
    merged.push("osBuild");
  }
  if (
    typeof facts.diskFreeGb !== "number" &&
    Number.isFinite(seed.rootFreeGb) &&
    seed.rootFreeGb >= 0
  ) {
    facts.diskFreeGb = seed.rootFreeGb;
    merged.push("diskFreeGb");
  }
  try {
    fs.rmSync(path.join(root, "runtime", PC_SEED_FILE), { force: true });
  } catch {
    /* the next run replaces it */
  }
  return merged;
}

/** Probe groups that failed on the last measurement and whose cool-down is over: only these are tried again. */
function dueProbeGroups(record, now) {
  return Object.entries(record?.groups || {})
    .filter(([, g]) => g?.status === "failed" && now - Date.parse(g.at) >= PC_GROUP_COOLDOWN_MS)
    .map(([name]) => name);
}

/** Tries the due groups again and merges only their facts into the record; a group that fails again waits another cool-down. */
async function retryProbeGroups(root, env, record, options = {}) {
  const now = options.now ?? Date.now();
  const due = dueProbeGroups(record, now);
  if (!due.length) return record;
  try {
    const facts = { ...record.facts };
    const groups = { ...record.groups };
    const needFresh = due.some((name) => name !== "admin");
    const fresh = needFresh ? await (options.measure || measureThisPcFresh)(root) : null;
    if (fresh && !fresh.probeFailed) {
      for (const name of due.filter((n) => n !== "admin"))
        for (const key of PC_GROUP_KEYS[name]) if (key in fresh) facts[key] = fresh[key];
      facts.nvidia = nvidiaBlockOf(facts);
    }
    if (due.includes("admin")) {
      const admin = adminNow(options);
      if (typeof admin === "boolean") facts.admin = admin;
    }
    const after = pcProbeGroups(
      {
        ...facts,
        sources: fresh?.sources ?? facts.sources,
        probeErrors: fresh?.probeErrors ?? facts.probeErrors,
      },
      now,
      options,
    );
    for (const name of due) groups[name] = after[name];
    const written = writePcRecord(root, env, { facts, groups, retried: true }, options);
    return written ? withLiveFacts(written, root, env, options) : record;
  } catch {
    return record;
  }
}

async function measureThisPc(root, options = {}) {
  const env = options.env || process.env;
  const fresh = options.measure || measureThisPcFresh;
  if (options.record === false) return confirmLine(await fresh(root), options);
  const remeasure = options.remeasure === true || String(env.FRIDAY_REMEASURE ?? "") === "1";
  if (remeasure) {
    // Asked once: the switch is spent for this process and for every process it starts.
    env.FRIDAY_REMEASURE = "0";
    process.env.FRIDAY_REMEASURE = "0";
  }
  let recorded = remeasure ? null : readPcRecord(root, env, options);
  // The Doctor (or a caller) asks for one short NVIDIA read: a card or driver changed outside FRIDAY measures again.
  if (recorded && (options.checkGpu === true || String(env.FRIDAY_CHECK_GPU ?? "") === "1")) {
    env.FRIDAY_CHECK_GPU = "0";
    process.env.FRIDAY_CHECK_GPU = "0";
    if (await nvidiaMovedUnderRecord(recorded, options)) recorded = null;
  }
  if (recorded)
    return confirmLine(
      forgetLine((await retryProbeGroups(root, env, recorded, options)).facts, options),
      options,
    );
  // A measurement that just failed is not repeated by every reader: it waits out the cool-down.
  if (!remeasure) {
    try {
      const marker = JSON.parse(fs.readFileSync(pcRecordPath(root), "utf8"));
      if (
        marker?.probeFailedAt &&
        (options.now ?? Date.now()) - Date.parse(marker.probeFailedAt) < PC_GROUP_COOLDOWN_MS
      )
        return { probeFailed: true };
    } catch {
      /* no marker */
    }
  }
  const facts = await fresh(root);
  if (facts && !facts.probeFailed) {
    // What the preflight already read comes first; the process asks only for what is still missing.
    const merged = mergePcSeed(root, facts, options);
    if (typeof facts.admin !== "boolean") {
      const admin = adminNow(options);
      if (typeof admin === "boolean") facts.admin = admin;
    }
    facts.nvidia = nvidiaBlockOf(facts);
    writePcRecord(root, env, { facts, ...(merged.length ? { seed: { merged } } : {}) }, options);
  } else {
    writePcRecord(root, env, { facts }, options);
  }
  // The same confirmation as a recorded run: the measurement alone can leave the connection unknown (a Doctor run).
  return confirmLine(facts, options);
}

/**
 * The "Line" of the This PC block is the connection state. A record written before it was known keeps `online: null`,
 * which printed "unknown" on every run after: the setup hosts are asked now (HTTPS through the system proxy and trust
 * store) and the answer is put on the facts of this run. A measurement a caller supplied (tests) is left as it is.
 */
async function confirmLine(facts, options = {}) {
  if (!facts || facts.probeFailed || options.measure) return facts;
  if ((facts.network?.online ?? null) === true) return facts;
  try {
    const seen = await askLine(options);
    facts.network = {
      ...(facts.network || {}),
      online: seen.online,
      ...(seen.online ? {} : { unreachable: seen.failed }),
    };
    if (seen.online) delete facts.network.unreachable;
  } catch {
    /* the line stays unknown only when the probe itself could not run */
  }
  return facts;
}

/**
 * Whether the line answers is not a fact about this PC: a record written during a dropped line (a hotspot, a resolver
 * that was waking up) must never keep saying "offline" for the rest of the day. The connection TYPE and cost stay; the
 * verdict is asked again by `confirmLine`. A measurement a caller supplied is left as it is.
 */
function forgetLine(facts, options = {}) {
  if (!facts || options.measure || !facts.network || typeof facts.network !== "object")
    return facts;
  const { online: _stale, unreachable: _failed, ...kept } = facts.network;
  return { ...facts, network: { ...kept, online: null } };
}

/**
 * What this process saw of the line: an answer "online" is trusted for 90 s, an "offline" one for 15 s (several readers
 * of one run share it; the next run asks again). Nothing is written to disk.
 */
const LINE_OK_MS = 90 * 1000;
const LINE_DOWN_MS = 15 * 1000;
let lineSeen = null;

async function askLine(options = {}) {
  const env = options.env || process.env;
  // The owner's own switch is the answer: no probe, no pause.
  if (offlineSwitch(env)) return { online: false, answered: [], failed: [] };
  const now = options.now ?? Date.now();
  if (
    lineSeen &&
    !options.probeSetupHosts &&
    now - lineSeen.at < (lineSeen.seen.online ? LINE_OK_MS : LINE_DOWN_MS)
  )
    return lineSeen.seen;
  const probe = options.probeSetupHosts || electronModule.load("net-status.cjs").probeSetupHosts;
  // A resolver or hotspot that is still waking up gets one short pause before the answer is "offline".
  const seen = await probe({ settle: [2000] });
  if (!options.probeSetupHosts) lineSeen = { at: now, seen };
  return seen;
}

async function measureThisPcFresh(root) {
  try {
    const hardware = electronModule.load("hardware.cjs");
    const detected = await hardware.detectHardware({
      root,
      capabilityGraceMs: 15000,
      capabilityOptions: { confirmUnknown: true },
    });
    const facts = hardware.hardwareFacts(detected, { freeRamGb: os.freemem() / 1024 ** 3 });
    // The newest CUDA the display driver supports ("13.2"): kept with the record so setup-training asks nvidia-smi no more.
    const driverCuda = String(detected?.cuda?.driverCudaVersion ?? "");
    if (/^\d+(\.\d+)?$/.test(driverCuda)) facts.cudaDriverVersion = driverCuda;
    // The reasons the probes gave for what they could not read: the record keeps a status per probe group from them.
    facts.probeErrors = Object.fromEntries(
      Object.entries(detected?.probes || {})
        .filter(([, value]) => typeof value === "string" || value === null)
        .map(([key, value]) => [key, value === null ? null : String(value).slice(0, 200)]),
    );
    // Ollama's drive is not always the FRIDAY folder's: the plan's disk gate reads the smaller of the two (setup-plan.cjs).
    const ollamaStoreFree = ollamaStoreFreeGb(process.env);
    if (ollamaStoreFree !== null)
      facts.disk = {
        ...(facts.disk || {}),
        ollamaStoreFreeGb: Math.round(ollamaStoreFree * 10) / 10,
      };
    return facts;
  } catch {
    return { probeFailed: true };
  }
}

/**
 * What the PC's own runtimes look like, read from the files setup already left (no process is started): Git from the
 * install inventory, the kernel venv and its Python version from `pyvenv.cfg`, the Electron archive from its cache.
 * `{ git, python, venv, electron }`; a part that cannot be read is left out, and the plan then says "unmeasured".
 */
function platformRuntimes(root, env, options = {}) {
  if (options.runtimes !== undefined) return options.runtimes;
  const out = {};
  try {
    const entry = require("./setup-ledger.cjs").readInventory({ root }).entries?.["tool:Git"];
    if (entry) out.git = { installed: true, version: entry.version || null };
  } catch {
    /* no inventory yet */
  }
  try {
    const venvPython = require("./python-runtime.cjs").resolveVenvPython();
    const venvDir = path.dirname(path.dirname(venvPython));
    const present = fs.existsSync(venvPython);
    out.venv = { present, path: venvDir };
    if (present) {
      const cfg = fs.readFileSync(path.join(venvDir, "pyvenv.cfg"), "utf8");
      const version = /^\s*version(?:_info)?\s*=\s*(\d+(?:\.\d+){1,3})/m.exec(cfg)?.[1];
      out.python = { installed: true, version: version || null };
    }
  } catch {
    /* no venv yet */
  }
  try {
    const repo = path.join(__dirname, "..");
    const version = JSON.parse(
      fs.readFileSync(path.join(repo, "node_modules", "electron", "package.json"), "utf8"),
    ).version;
    const hit = require("./ensure-electron.cjs").cachedArchive(version, env);
    out.electron = {
      version,
      arch: process.arch === "arm64" ? "arm64" : "x64",
      cached: Boolean(hit),
      ...(hit ? { bytes: hit.bytes } : {}),
    };
  } catch {
    /* electron is not installed in this checkout */
  }
  return out;
}

/**
 * The free space the build needs after this setup (`buildNeedGb` of config/setup-thresholds.json, the number
 * scripts/build-pipeline.cjs refuses to start without), held back from the plan's
 * downloads when setup runs for the CMD build (FRIDAY_RUN_BY=build) and the FRIDAY folder is on the checkout's drive, so
 * the models never take the room `build:win` then refuses to start without. 0 for any other run, drive or system.
 */
function buildReserveGbFor(root, env = process.env, options = {}) {
  if (String(env.FRIDAY_RUN_BY || "").trim() !== "build") return 0;
  if ((options.platform || process.platform) !== "win32") return 0;
  const drive = (p) => path.win32.parse(path.win32.resolve(String(p || ""))).root.toLowerCase();
  const checkout = options.checkout || path.resolve(__dirname, "..");
  if (!root || drive(root) !== drive(checkout)) return 0;
  try {
    return Number(electronModule.load("setup-thresholds.cjs").load().buildNeedGb) || 0;
  } catch {
    return 0;
  }
}

/**
 * The ONE plan of this PC (electron/setup-plan.cjs buildSetupPlan), from its measured facts, the chat models Ollama
 * already holds and what is already installed. Returns the plan, the voice install plan it was built from (the very
 * object the speech jobs read, so setup and Doctor cannot disagree), the facts, and `rechat(list)`, which plans the chat
 * step again once Ollama answers with the models it really holds. Never throws.
 */
async function thisPcPlan(root, options = {}) {
  const env = options.env || process.env;
  const facts = options.facts || (await measureThisPc(root, { env, ...options.pcRecord }));
  const asFiles = chatFilesPlanned(env, options.platform || process.platform);
  // The server answers: its list. It does not (installed, not running): the models its own folder holds, else none.
  const held =
    options.installedModels ??
    heldModels(
      (await ollamaInstalled(options.fetchImpl || fetch)) ?? ollamaHeldFromManifests(env, options),
      // A file of the main runner is an installed chat model too: the plan keeps it and fetches nothing for it.
      asFiles ? () => chatFilesOf(options).list({ root, env }) : null,
    ) ??
    [];
  let voicePlan = null;
  const voice = {
    // A model already here is named with the bytes it holds (the size its KEPT board row prints), never the manifest's.
    voiceInstallPlan: (planRoot, probe, deps = {}) =>
      (voicePlan = voiceWeights.voiceInstallPlan(planRoot, probe, {
        sizeOf: voiceWeights.fileSize,
        ...deps,
      })),
  };
  const llamaHere = (() => {
    try {
      return llamaRuntime.installed(root) === true;
    } catch {
      return false;
    }
  })();
  // The whole run's download in ONE number (decision D6): the EXE packs, what the PC toolchain still fetches, and, when
  // the owner opted in (the plan reads `env`), the candidates and the training kit. FRIDAY Core, recall and bge-m3 are
  // not part of setup and never counted here (the app fetches them through `prefetchCore`). A caller that hands over `toolkitBytes` (a number, or a function returning one) skips the scan.
  const toolchainBytes = await toolkitFetchBytes(root, env, options);
  // An Ollama update planned for this run is a download too: it counts in the same one number (0 when none is planned).
  const ollamaBytes = await ollamaUpdateBytes(root, env, options);
  const runtimes = platformRuntimes(root, env, options);
  // One source for "already installed": the ledger says verified and the path it recorded is still there (the same read steps 5, 6 and 7 use).
  // The ledger names an item as written (`training:friday-train-lite`) or as a package (`package:cuda-libs`): both count.
  const ledgerHas = (id) => {
    try {
      const ledger = require("./setup-ledger.cjs");
      return ledger.isVerified(id, { root }) || ledger.isVerified(`package:${id}`, { root });
    } catch {
      return false;
    }
  };
  // The GPU libraries that already sit in the venv (read once for every plan of this call).
  const gpuLibs = options.gpuLibs ?? gpuLibsOnDisk(env, { python: options.python });
  const real = { sizes: {}, partialBytes: 0 };
  const buildReserveGb = buildReserveGbFor(root, env, options);
  // The chat models of the main runner are files of the FRIDAY folder, so its drive is the one that must hold them.
  let planFacts = facts;
  if (asFiles && facts?.disk && "ollamaStoreFreeGb" in facts.disk) {
    const { ollamaStoreFreeGb: _notWritten, ...disk } = facts.disk;
    planFacts = { ...facts, disk };
  }
  const deps = (installedModels, llamaHeld = llamaHere) => ({
    root,
    env,
    installedModels,
    ...(buildReserveGb > 0 ? { buildReserveGb } : {}),
    installed: {
      onnxruntime: onnxruntimeInstalled(env, { spawnSync: options.spawnSync }),
      onnxruntimeGpu: onnxruntimeGpuReady(env, { spawnSync: options.spawnSync }),
      llama: llamaHeld,
      "cuda-libs": !gpuLibs.cudaPairFault && (ledgerHas("cuda-libs") || gpuLibs["cuda-libs"]),
      ...(gpuLibs.cudaPairFault ? { cudaPairFault: gpuLibs.cudaPairFault } : {}),
      // The ONNX Runtime library bundles (CUDA 13 / CUDA 12) have no ledger item: their files are the answer.
      "cuda13-libs": gpuLibs["cuda13-libs"],
      "cuda12-ort-libs": gpuLibs["cuda12-ort-libs"],
      // The training environments setup already installed (ledger `training:friday-train-<name>`): they download nothing again.
      training: Object.fromEntries(
        ["lite", "voice", "memory", "brain", "llamafactory"].map((name) => [
          name,
          ledgerHas(`training:friday-train-${name}`) || ledgerHas(`training:${name}`),
        ]),
      ),
    },
    exists: options.exists || fs.existsSync,
    runtimes,
    // What the registry and the disk said about the chat pulls (`measureChat`, below): the plan counts real bytes.
    layerBytes: real.sizes,
    partialBytes: real.partialBytes,
    ...(options.statfs ? { statfs: options.statfs } : {}),
    voiceProbe: options.probe || setupProbe(env, { hardwareFacts: () => facts, root }),
    voiceWeights: voice,
    exePacks: {},
    extraStages: [
      { stage: "toolchain", bytes: toolchainBytes },
      { stage: "ollama-update", bytes: ollamaBytes },
    ],
  });
  // Speeds measured on this PC after an earlier pull: a model under its floor is not placed again (electron/setup-plan.cjs).
  const speeds = {};
  const plannedWith = (list, llamaHeld) => {
    const first = setupPlan.buildSetupPlan(planFacts, deps(list, llamaHeld));
    const seen = readChatSpeed(root, first.fingerprint);
    if (!Object.keys(seen).length) return first;
    Object.assign(speeds, seen);
    return setupPlan.buildSetupPlan(planFacts, { ...deps(list, llamaHeld), measured: seen });
  };
  let plan = plannedWith(held);
  // A CPU build already on this PC does not make the plan "present" when the plan chose a better build (CUDA, ROCm or
  // Vulkan): the plan then says install, and setup installs it beside the CPU build, which stays the fallback.
  if (plan.llama?.action === "present") {
    const have = llamaRuntime.installedBuild(root);
    const planned = plan.llama.install?.backend;
    if (
      have?.trusted &&
      have.backend &&
      llamaRuntime.backendRank(planned) > llamaRuntime.backendRank(have.backend)
    )
      plan = plannedWith(held, false);
  }
  // The chat stage by REAL bytes: the registry manifest's own size of each tag the plan pulls, less what Ollama's `-partial`
  // blobs already hold. Planned again only when something real was read (otherwise the table's figures stand, as before).
  const pulls = chatPullPlan(plan.chat).map((item) => item.tag);
  if (pulls.length) {
    // A file of the main runner has its size in the tier table; only the other tags are asked of Ollama's registry.
    real.sizes = asFiles && options.layerBytes === undefined ? pinnedFileBytes(pulls, options) : {};
    const rest = pulls.filter((tag) => !real.sizes[tag]);
    if (rest.length) {
      Object.assign(real.sizes, await registryLayerBytes(rest, env, options));
      real.partialBytes = ollamaPartialBytes(env, options);
    }
    if (Object.keys(real.sizes).length || real.partialBytes > 0)
      plan = plannedWith(held, plan.llama?.action === "present" ? llamaHere : false);
  }
  if (facts && facts.probeFailed === true) plan.probeFailed = true;
  return {
    plan,
    voicePlan,
    facts,
    rechat: (list, measured) =>
      setupPlan.buildSetupPlan(planFacts, {
        ...deps(list),
        ...(measured || Object.keys(speeds).length
          ? { measured: { ...speeds, ...(measured || {}) } }
          : {}),
      }).chat,
  };
}

/**
 * The real size of each Ollama tag the plan pulls: the registry's own manifest (config plus every layer), so the plan table's
 * `sizeGb` (a GGUF figure) no longer stands for a 2.7 GB Q8 pull with its projector. `{ [tag]: bytes }` for the tags it could
 * read; a tag that is not a registry tag, or whose manifest did not answer in 6 s, is left out (the table's size stands).
 * One short request per tag, only on Windows with the network on; `options.layerBytes` is the injected answer. Never throws.
 */
async function registryLayerBytes(tags, env, options = {}) {
  if (options.layerBytes !== undefined) return { ...options.layerBytes };
  if (
    (options.platform || process.platform) !== "win32" ||
    !enabled(env, "FRIDAY_PREFETCH_OLLAMA") ||
    offlineSwitch(env)
  )
    return {};
  const out = {};
  const fetchImpl = options.fetchImpl || fetch;
  await Promise.all(
    [...new Set(tags)].map(async (tag) => {
      const match = /^([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?):([\w.-]+)$/i.exec(
        String(tag),
      );
      if (!match) return;
      const name = match[1].includes("/") ? match[1] : `library/${match[1]}`;
      try {
        const res = await fetchImpl(`${OLLAMA_REGISTRY}/v2/${name}/manifests/${match[2]}`, {
          headers: { accept: "application/vnd.docker.distribution.manifest.v2+json" },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return;
        const body = await res.json();
        const layers = Array.isArray(body?.layers) ? body.layers : [];
        const sum =
          layers.reduce((n, row) => n + (Number(row?.size) || 0), 0) +
          (Number(body?.config?.size) || 0);
        if (sum > 0) out[tag] = sum;
      } catch {
        /* the table's size stands */
      }
    }),
  );
  return out;
}

/** What the official files of each tag weigh (the GGUF and its vision part, `sizeHint` of the tier table); unknown tags left out. */
function pinnedFileBytes(tags, options = {}) {
  const out = {};
  for (const tag of new Set(tags)) {
    try {
      const pin = chatFilesOf(options).pinOf(tag);
      const main = Number(pin?.gguf?.bytes ?? pin?.gguf?.sizeHint) || 0;
      if (main > 0) out[tag] = main + (Number(pin.mmproj?.bytes ?? pin.mmproj?.sizeHint) || 0);
    } catch {
      /* the registry's or the table's size stands */
    }
  }
  return out;
}

/** The bytes Ollama's `-partial` blobs already hold (a pull resumes them), 0 when the store cannot be read. */
function ollamaPartialBytes(env = process.env, options = {}) {
  if (options.partialBytes !== undefined) return Math.max(0, Number(options.partialBytes) || 0);
  try {
    const dir = path.join(ollamaStoreDir(env), "blobs");
    return fs
      .readdirSync(dir)
      .filter((name) => /-partial/i.test(name))
      .reduce((sum, name) => {
        try {
          return sum + fs.statSync(path.join(dir, name)).size;
        } catch {
          return sum;
        }
      }, 0);
  } catch {
    return 0;
  }
}

/**
 * The installer bytes of the Ollama update this run will fetch (the decision `planOllamaUpdate` takes in `prefetch`: a
 * newer official release, updates on, and the daily check due), else 0. `options.ollamaUpdateBytes` is the injected answer.
 */
async function ollamaUpdateBytes(root, env, options = {}) {
  if (options.ollamaUpdateBytes !== undefined)
    return Math.max(0, Number(options.ollamaUpdateBytes) || 0);
  if (
    (options.platform || process.platform) !== "win32" ||
    !enabled(env, "FRIDAY_PREFETCH_OLLAMA") ||
    !enabled(env, "FRIDAY_AUTO_INSTALL") ||
    offlineSwitch(env)
  )
    return 0;
  try {
    const have = await detectOllama({ fetchImpl: options.fetchImpl || fetch });
    if (!have.installed || !have.version || updatePolicy.mode(env) === "off") return 0;
    // The same decision `planOllamaUpdate` takes: a working Ollama is kept unless it is under the floor of the tier table
    // (`rules.ollamaMinVersion.default`; the per-model floors only join once the plan names the models) or the owner asked
    // for the newest. A patch release is not a 1.6 GB line of the plan.
    const floor = ollamaFloorOf(null);
    const wanted =
      /^(?:1|true|yes|on)$/i.test(String(env.FRIDAY_OLLAMA_UPDATE_NEWEST ?? "")) ||
      (Boolean(floor) && localLibrary.newerTag(floor, have.version));
    if (!wanted) return 0;
    const newest = await localLibrary.latestOfficialRelease("ollama", { root });
    return newest?.tag && localLibrary.newerTag(newest.tag, have.version)
      ? Math.max(0, Number(newest.bytes) || 0)
      : 0;
  } catch {
    return 0;
  }
}

/** The toolchain bytes the plan of THIS run already recorded (setup-plan.json `download.byStage`), else null. */
function plannedToolchainBytes(root, env) {
  try {
    const runStarted = String(env.FRIDAY_RUN_STARTED || "");
    if (!runStarted) return null;
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "setup-plan.json"), "utf8"),
    );
    if (record?.runStarted !== runStarted) return null;
    const row = (record?.download?.byStage || []).find((s) => s.stage === "toolchain");
    return row && Number.isFinite(Number(row.bytes)) ? Number(row.bytes) : null;
  } catch {
    return null;
  }
}

/**
 * What the PC toolchain step still fetches on this PC, in bytes (the `install` and `update` rows of the toolkit plan).
 * `options.toolkitBytes` (a number or a function) is the injected answer; otherwise it is read on Windows from the same
 * detection the toolkit step uses, under a time limit, and is 0 on any other system or on any failure.
 */
async function toolkitFetchBytes(root, env, options = {}) {
  if (options.toolkitBytes !== undefined) {
    const given =
      typeof options.toolkitBytes === "function"
        ? await options.toolkitBytes()
        : options.toolkitBytes;
    return Math.max(0, Number(given) || 0);
  }
  if (
    (options.platform || process.platform) !== "win32" ||
    !enabled(env, "FRIDAY_PREFETCH") ||
    !enabled(env, "FRIDAY_PREFETCH_TOOLKIT") ||
    offlineSwitch(env)
  )
    return 0;
  // Scanned once per run: the first plan of the run stores the size, every later plan of the same run (another
  // process, another step) reads it back instead of running pip freeze, winget list and the probes again.
  const seen = readPcRecord(root, env, options.pcRecord);
  if (seen && Number.isFinite(seen.toolkitBytes) && toolkitScanFresh(seen, env, options.pcRecord))
    return seen.toolkitBytes;
  const planned = plannedToolchainBytes(root, env);
  if (planned !== null) return planned;
  let timer;
  try {
    const toolkit = require("./prefetch-toolkit.cjs");
    const toolchain = electronModule.load("toolchain.cjs");
    const ids = [...require("../config/agent-toolkit.json").prefetch.map((entry) => entry.id)];
    const scan = await Promise.race([
      (options.detect || toolchain.detectTools)({ root, only: [...ids, "NVIDIA Driver"] }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 20000);
        timer.unref?.();
      }),
    ]);
    if (!scan) return 0;
    const detected = {};
    for (const row of scan.tools || []) detected[row.id] = row;
    // The same fit the toolkit step applies: a tool this PC does not fit is not part of its download.
    const fitFacts = await toolkit.readFacts({
      root,
      env,
      fitOnly: true,
      ...(options.detect ? { toolchain: {} } : {}),
    });
    const bytes = toolkit
      .toolkitPlan({
        detected,
        update: false,
        elevated: enabled(env, "FRIDAY_PREFETCH_TOOLKIT_ELEVATED"),
        force: String(env.FRIDAY_PREFETCH_TOOLKIT_OPTIONAL ?? "0").trim() === "1",
        facts: fitFacts,
      })
      .filter((row) => row.action === "install")
      .reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
    writePcRecord(
      root,
      env,
      {
        toolkitBytes: bytes,
        toolkitRunId: require("./run-state.cjs").currentRunId(env),
        toolkitAt: new Date(options.pcRecord?.now ?? Date.now()).toISOString(),
      },
      options.pcRecord,
    );
    return bytes;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

/** The toolkit scan size is a run's: good for the run that scanned (its run id), or for a few hours when there is no run id. */
function toolkitScanFresh(record, env, deps = {}) {
  const runId = require("./run-state.cjs").currentRunId(env);
  if (runId) return record.toolkitRunId === runId;
  const age = (deps.now ?? Date.now()) - Date.parse(record.toolkitAt);
  return age >= 0 && age < PC_TOOLKIT_MAX_AGE_MS;
}

/** Speech sizes this PC does not carry, from the same voice plan, for a run with no plan of its own (the plain list). */
function plainBlocked(root, ramGb) {
  try {
    return voiceWeights.voiceInstallPlan(
      root,
      { totalRamGb: ramGb, freeRamGb: 0, cpuThreads: 4, gpu: { name: "", vramGb: 0 } },
      { exists: () => false },
    ).blocked;
  } catch {
    return [];
  }
}

/** "PC measure: <date> (recorded)" when the durable record answered, else "PC measure: measured now"; printed after the plan is made. */
function pcMeasureLine(recordedAt) {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(String(recordedAt || ""))?.[0];
  return day ? `PC measure: ${day} (recorded)` : "PC measure: measured now";
}

/** A recorded plan that was made offline is trusted this long; then the line is asked again. */
const OFFLINE_PLAN_MAX_AGE_MS = 2 * 60 * 1000;

/**
 * The recorded plan of this PC as plain data (`{ valid, reason, data }`). It is valid while the PC identity it was made from
 * (runtime/pc-measure.json) and the installed state it was made for (`planInstalledStamp`) are still the same; otherwise
 * `reason` says which moved ("missing", "no PC record", "pc-changed", "installed-state-changed").
 */
function recordedPlanState(root, env = process.env, deps = {}) {
  let record = null;
  try {
    record = JSON.parse(fs.readFileSync(path.join(root, "runtime", "setup-plan.json"), "utf8"));
  } catch {
    return { valid: false, reason: "missing", record: null };
  }
  if (record?.schema < 2 || !Array.isArray(record?.planData?.required))
    return { valid: false, reason: "missing", record };
  const stored = readStoredPcRecord(root);
  if (!stored) return { valid: false, reason: "no PC record", record };
  if (
    !record.pcIdentity ||
    record.pcIdentity !== stored.fingerprint ||
    pcMovedUnderRecord(stored, deps)
  )
    return { valid: false, reason: "pc-changed", record };
  if (record.stamp !== planInstalledStamp(root, env, deps))
    return { valid: false, reason: "installed-state-changed", record };
  // A plan made while the line was down defers the CUDA libraries, the llama.cpp build and the chat models. Nothing
  // else in it changes when the line comes back, so after a couple of minutes it is planned again (the line is asked).
  if (
    record.pc?.online === false &&
    (deps.now ?? Date.now()) - Date.parse(record.at) > OFFLINE_PLAN_MAX_AGE_MS
  )
    return { valid: false, reason: "offline-plan-old", record };
  return {
    valid: true,
    reason: "",
    record,
    data: { ...record.planData, pc: record.pc, recorded: true, recordedAt: record.at },
  };
}

/**
 * The ONE plan of this PC, read by the other scripts (the Doctor, the Python step, the voice stack) as plain data. The
 * recorded plan (<root>/runtime/setup-plan.json) is returned as it is while this PC and what is installed are the ones it was
 * made for: no process is started. Only a missing or stale record, or `deps.replan`, runs the planner (this file with
 * `--plan --json`); with `deps.write` (setup, and Doctor's one replan after this PC changed) the planner records the result
 * and `plannedFor` stays what setup planned for. The answer carries `recorded` (read back) or `replanReason` (why the planner
 * ran). Returns null when it could not be read (the caller then says so; it never falls back to a fixed list).
 */
function readPlanSync(env = process.env, deps = {}) {
  try {
    let root = deps.root || "";
    if (!root) {
      try {
        root = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
      } catch {
        root = "";
      }
    }
    const state = root && !deps.replan ? recordedPlanState(root, env, deps) : null;
    if (state?.valid) return state.data;
    const reason = deps.replan ? "replan asked" : state?.reason || "missing";
    const run = deps.spawnSync || require("node:child_process").spawnSync;
    const readonly = String(env.FRIDAY_PLAN_READONLY ?? "") === "1";
    // A plan that was made offline and has aged out is recorded by whoever plans it again (the line was asked again), so
    // a reader that never writes does not start the planner at every call on an offline PC.
    const record =
      Boolean(root) &&
      (state?.reason === "offline-plan-old" ||
        (deps.write === true &&
          (!readonly || state?.reason === "pc-changed" || deps.force === true)));
    const out = run(
      process.execPath,
      [__filename, "--plan", "--json", ...(record ? ["--record", "--replan"] : [])],
      {
        encoding: "utf8",
        timeout: deps.timeoutMs || 120000,
        windowsHide: true,
        shell: false,
        env,
      },
    );
    if (!out || out.error || out.status !== 0) return null;
    for (const line of String(out.stdout || "")
      .split(/\r?\n/)
      .reverse()) {
      if (!line.startsWith(PLAN_JSON)) continue;
      const parsed = JSON.parse(line.slice(PLAN_JSON.length));
      return parsed && Array.isArray(parsed.required)
        ? {
            ...parsed,
            recorded: false,
            replanReason: reason,
            ...(record ? { replanRecorded: true } : {}),
          }
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * `node scripts/prefetch-models.cjs --voice [--dry-run]` (npm run voice:install): the voice models this PC can carry,
 * chosen from the hardware probe. `--dry-run` prints this plan and downloads nothing; without it only the voice is
 * fetched (the speech sizes, helpers, neural voice and Hindi ear), and the same plan is printed first by the run itself.
 */
async function voiceDryRun(root, log = console.log, deps = {}) {
  // The real run plans from this PC's measured facts (thisPcPlan); the dry run reads the same facts, so both choose the
  // same ear (a weak processor included).
  const facts = deps.facts !== undefined ? deps.facts : await measureThisPc(root);
  const plan = voiceWeights.voiceInstallPlan(
    root,
    setupProbe(deps.env || process.env, { hardwareFacts: () => facts, root }),
    { exists: deps.exists || fs.existsSync, sizeOf: deps.sizeOf || voiceWeights.fileSize },
  );
  for (const line of plan.lines) log(line);
  // What the run fetches: the plan's models, the streaming ear and the optional ears (each listed above as "will be fetched").
  const required = Number(plan.downloadBytes) || 0;
  const streaming = Number(plan.streamEarBytes) || 0;
  const optional = Number(plan.optionalBytes) || 0;
  log(
    `[FRIDAY] INFO     dry run: nothing was downloaded (${consoleTable.formatBytes(required + streaming + optional)} would be fetched: ${consoleTable.formatBytes(required)} planned models, ${consoleTable.formatBytes(streaming)} streaming ear, ${consoleTable.formatBytes(optional)} extra ears)`,
  );
  return plan;
}

if (require.main === module && process.argv.includes("--remeasure")) {
  // `--remeasure` (any entry point): the PC is measured again once, then the durable record is rewritten.
  process.env.FRIDAY_REMEASURE = "1";
}

if (require.main === module && process.argv.includes("--plan")) {
  // `--plan` prints this PC's table and downloads nothing; `--plan --json` prints the required set the Doctor reads;
  // `--plan --delta` prints only the rows that changed since the plan <root>/runtime/setup-plan.json recorded
  // (and records this one); `--plan --record` records it after the full table.
  const picked = require("./friday-root.cjs").workspaceRootOrDev({ record: false });
  const json = process.argv.includes("--json");
  const delta = process.argv.includes("--delta");
  // `--read-only` (the build, Doctor) never writes the record; `--replan` is the one forced write (Doctor, after this PC changed).
  const readOnly =
    process.argv.includes("--read-only") || String(process.env.FRIDAY_PLAN_READONLY ?? "") === "1";
  const replan = process.argv.includes("--replan");
  const record = (delta || process.argv.includes("--record")) && (!readOnly || replan);
  // `--scope runtimes|gpu|engines|models` (also `chat`, `voice`) prints (and records as printed) only the rows that belong to
  // that step of setup; `models` is the chat rows at step 7 and then the voice rows at step 8.
  const scopeAt = process.argv.indexOf("--scope");
  const scope = scopeAt >= 0 ? String(process.argv[scopeAt + 1] || "") : "";
  // Setup already printed the table ahead of Step 1 (FRIDAY_PLAN_PRINTED=1): Step 4 does not measure and print it twice.
  if (!json && !delta && String(process.env.FRIDAY_PLAN_PRINTED ?? "") === "1") process.exit(0);
  // The plan reads what is installed in the kernel venv (CUDA libraries, ONNX Runtime) the same way the download phases
  // do: setup never names FRIDAY_PYTHON, so without this every opening plan counted installed GPU libraries as downloads.
  process.env.FRIDAY_ROOT = process.env.FRIDAY_ROOT || picked.root;
  applyToolPlaces();
  adoptVenvPython(process.env);
  // When this PC was measured: read from the durable record BEFORE the plan, so the line below says the truth.
  const measuredBefore = json ? null : (readStoredPcRecord(picked.root)?.at ?? null);
  thisPcPlan(picked.root, { env: process.env })
    .then(async (made) => ({
      // A llama.cpp update this run will make is a row of the plan with its bytes, from the first print on.
      plan: await withPendingLlamaUpdate(picked.root, made.plan, {
        env: process.env,
        facts: made.facts,
      }),
    }))
    .then(
      ({ plan }) => {
        if (json) {
          if (record) writePlanRecord(picked.root, plan, { force: replan });
          process.stdout.write(
            `${PLAN_JSON}${JSON.stringify({ ...setupPlan.toJSON(plan), pc: plan.pc })}\n`,
          );
          return;
        }
        if (delta) {
          let before = null;
          try {
            before = JSON.parse(
              fs.readFileSync(path.join(picked.root, "runtime", "setup-plan.json"), "utf8"),
            );
          } catch {
            /* nothing recorded: the whole table is printed */
          }
          for (const line of planDelta(plan, before, { root: picked.root, scope }))
            console.log(line);
        } else if (scope) {
          for (const line of planTable(plan, { root: picked.root, env: process.env, scope }))
            console.log(line);
        } else printPlan(plan, { root: picked.root, env: process.env });
        console.log(pcMeasureLine(measuredBefore));
        if (record) writePlanRecord(picked.root, plan, { scope, force: replan });
      },
      (err) => {
        console.error(
          `[FRIDAY] INFO     this PC's plan could not be made: ${String((err && err.message) || err)}`,
        );
        process.exitCode = json ? 1 : 0;
      },
    );
} else if (require.main === module && process.argv.includes("--core")) {
  // `--core [--dry-run]`: only the optional FRIDAY Core, recall and bge-m3 job (the repair the Doctor rows name).
  const picked = require("./friday-root.cjs").workspaceRootOrDev({ record: false });
  const dry = process.argv.includes("--dry-run");
  process.env.FRIDAY_ROOT = process.env.FRIDAY_ROOT || picked.root;
  applyToolPlaces();
  prefetchCore(picked.root, { dryRun: dry }).then(
    (rows) => {
      if (!dry) {
        recordRowNotices(rows, { root: picked.root });
        for (const line of setupNotices.summaryLinesOnce(setupNotices.readNotices(picked.root), {
          env: process.env,
        }))
          console.log(line);
      }
      process.exitCode = strict() && rows.some((row) => !row.ok) ? 1 : 0;
    },
    (err) => {
      console.error(
        `[FRIDAY] NOTE     FRIDAY Core step did not finish: ${String((err && err.message) || err)}`,
      );
      process.exitCode = strict() ? 1 : 0;
    },
  );
} else if (
  require.main === module &&
  process.argv.includes("--voice") &&
  process.argv.includes("--dry-run")
) {
  voiceDryRun(require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root).catch(
    (err) => {
      console.error(
        `[FRIDAY] INFO     the voice dry run could not be made: ${String((err && err.message) || err)}`,
      );
      process.exitCode = 1;
    },
  );
} else if (require.main === module) {
  const fridayRoot = require("./friday-root.cjs");
  const picked = fridayRoot.workspaceRootOrDev();
  // `--phase a,b` runs only those phases, one after another (no flag: all, in order); `--voice` is voice-packs and
  // voice-models. An unknown name is refused (exit code 2). `runtimes` belongs to scripts/setup-python.cjs.
  const asked = parsePhases(process.argv.slice(2));
  const wanted = asked.phases;
  if (asked.unknown.length) {
    console.error(
      `[FRIDAY] FAIL     unknown phase ${asked.unknown.join(", ")}; the phases are ${["runtimes", "gpu-libs", ...PHASES, ...OPTIONAL_PHASES].join(", ")}`,
    );
    process.exitCode = 2;
  } else if (wanted && !wanted.size) {
    // Only `runtimes` was named: that is the Python side (scripts/setup-python.cjs), nothing for this script to do.
    process.exitCode = 0;
  } else {
    if (process.argv.includes("--voice")) {
      // Only the voice: the chat model, Ollama and llama.cpp belong to setup.
      Object.assign(process.env, {
        FRIDAY_PREFETCH: "1",
        FRIDAY_PREFETCH_CHAT: "0",
        FRIDAY_PREFETCH_OLLAMA: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
      });
    }
    process.env.FRIDAY_ROOT = process.env.FRIDAY_ROOT || picked.root;
    applyToolPlaces();
    // A FRIDAY_PYTHON that points nowhere is dropped; the kernel virtual environment is used instead (none: Moonshine
    // is then skipped with a note, as before).
    adoptVenvPython(process.env);
    // Every CMD run records the folder it built into: the development staging folder moves into the chosen root, any other
    // build root is copied from, so the installed app finds what this PC fetched. A hosted runner leaves no pointer.
    if (picked.development) electronModule.load("staged-assets.cjs").recordStaging(picked.root);
    else if (!(process.env.CI || process.env.GITHUB_ACTIONS))
      electronModule.load("staged-assets.cjs").recordBuildRoot(picked.root, { kind: "checkout" });
    // Leave through exitCode, not process.exit(): ending the process while the network layer is still closing
    // sockets makes Node on Windows abort with "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)".
    const finish = (code) => {
      process.exitCode = code;
      const force = setTimeout(() => process.exit(code), 5000);
      force.unref();
    };
    const phaseSet = wanted || new Set([...DEFAULT_PHASES, ...OPTIONAL_PHASES]);
    const stamps = {
      force: process.argv.includes("--force"),
      by: String(process.env.FRIDAY_SUMMARY_OWNER || "") || "setup",
    };
    // The run counter before this call: the closing line says only what this call fetched, not the toolkit's bytes.
    const fetchedAtStart = runFetchedBytes(picked.root, process.env);
    prefetchWithRetries(picked.root, {
      phases: phaseSet,
      stamps,
      ...(process.argv.includes("--quiet-plan") ? { quietPlan: true } : {}),
    }).then(
      async (rows) => {
        const failures = await finishRun(picked.root, rows, {
          env: process.env,
          fetchedAtStart,
          phases: phaseSet,
        });
        finish(failures && strict() ? 1 : 0);
      },
      (err) => {
        const why = String((err && err.message) || err);
        if (strict()) console.error(`[FRIDAY] FAIL     model step crashed: ${why}`);
        else
          setupNotices.recordNotice(
            {
              id: "model:step",
              kind: "model",
              label: "speech, voice and chat models",
              reason: `the model step crashed (${why.slice(0, 120)})`,
              repair: "npm run setup:python",
            },
            { root: picked.root },
          );
        finish(strict() ? 1 : 0);
      },
    );
  }
}
