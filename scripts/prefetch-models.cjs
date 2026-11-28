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
 * On Windows the same step also sets up Ollama. An Ollama that is already on
 * this PC (running, on PATH, or in its standard folders) is reused as it is:
 * no installer is downloaded and nothing is reinstalled. Only a missing Ollama
 * is installed per user (the newest official release, SHA-256 and Authenticode
 * checked, no administrator). It is then started and the one light, fast local
 * chat model of config/local-runners.json is pulled for quick replies and
 * talking; long, hard work goes to the larger models the router picks. A model
 * Ollama already holds is not pulled again, and the Qwen GGUF below is fetched
 * only when Ollama could not provide the same small model.
 *
 * Opt out: FRIDAY_PREFETCH=0 skips all of it, FRIDAY_PREFETCH_CHAT=0 skips the
 * local chat model only, FRIDAY_PREFETCH_TTS=0 the offline voice,
 * FRIDAY_PREFETCH_STT_LITE=0 the tiny size, FRIDAY_PREFETCH_STT_LARGE=0 the medium and large-v3 sizes,
 * FRIDAY_PREFETCH_STT_MAX=0 only large-v3, FRIDAY_PREFETCH_MOONSHINE=0 the English streaming speech,
 * FRIDAY_PREFETCH_OLLAMA=0 the Ollama install and the Qwen pull. The large-v3-turbo speech size is not part of
 * setup (FRIDAY fetches it from inside the app when it is chosen); FRIDAY_PREFETCH_STT_BIG=1 adds it.
 * install and pulls. Hosted CI skips it
 * unless FRIDAY_PREFETCH=1, so a workflow run does not pull gigabytes on every build.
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
 * download. `--plan` prints the block and `--plan --json` the required set, and downloads nothing.
 *
 * An optional last job fetches the local brain FRIDAY Core (the variant `pickVariant` of electron/friday-core.cjs picks for
 * this PC's memory), the recall embedder, and pulls bge-m3 through Ollama (`coreJobs`, `runCoreJobs`). It runs only when the
 * disk keeps 1.3 times its files plus 10 GB free after the required items, checks every file on disk against its pinned size
 * (a fetched file against its size and SHA-256; the hash of a file already there is the Doctor's Verify mode), tries the FRIDAY release, the upstream pin and ModelScope in the manifest's order, and never fetches what is
 * already there. A failure is a notice. It only places the weights: `brainCoreEnabled` stays off until the A/B gate says
 * otherwise. `node scripts/prefetch-models.cjs --core [--dry-run]` runs this job alone (the repair of the Doctor rows).
 */
const fs = require("node:fs");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const path = require("node:path");
const os = require("node:os");

const electronModule = require("./electron-module.cjs");
const voiceWeights = electronModule.load("voice-weights.cjs");
const voicePins = electronModule.load("voice-pins.cjs");
const stageToolchain = require("./stage-toolchain.cjs");
const localRunners = require("../config/local-runners.json");
const { DownloadBoard } = require("./download-board.cjs");
const localLibrary = electronModule.load("local-library.cjs");
const updatePolicy = require("./update-policy.cjs");
const llamaRuntime = electronModule.load("llama-runtime.cjs");
const setupPlan = electronModule.load("setup-plan.cjs");
const setupNotices = require("./setup-notices.cjs");

/** About how large each piece is, for the plan and the overall bar before the real sizes are known. */
const APPROX_BYTES = {
  "silero-vad": 2.3 * 1024 ** 2,
  "smart-turn": 8.7 * 1024 ** 2,
  "llamacpp-runtime": 18.6 * 1024 ** 2,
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

/** The marker line `--plan --json` prints, so a console banner or a warning above it cannot be mistaken for the data. */
const PLAN_JSON = "FRIDAY_SETUP_PLAN_JSON ";

/** Ollama is the local engine FRIDAY starts and stops; the light chat model is pulled through it. */
const OLLAMA_API = "http://127.0.0.1:11434";
const OLLAMA_MODELS = localLibrary.ollamaModels();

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

function enabled(env, key) {
  return String(env[key] ?? "1").trim() !== "0";
}

/** Off unless the owner asks for it with the value 1: the big speech sizes are fetched from inside FRIDAY later. */
function optedIn(env, key) {
  return String(env[key] ?? "0").trim() === "1";
}

const findOllama = localLibrary.findInstalledOllama;

/**
 * How many models download at once (FRIDAY_PREFETCH_PARALLEL, default 2, at most 4). One big model already
 * uses a pool of connections, but the many small files (turn detector, speech detector, the base speech
 * size) spend most of their time waiting for a connection to open, so a second lane keeps the line busy.
 * FRIDAY_PREFETCH_PARALLEL=1 gives the old one-at-a-time order.
 */
function prefetchParallelism(env = process.env) {
  const wanted = Math.floor(Number(env.FRIDAY_PREFETCH_PARALLEL));
  return Number.isFinite(wanted) && wanted >= 1 ? Math.min(wanted, 4) : 2;
}

const { mapPool, registerGguf } = electronModule.load("model-download.cjs");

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

/** Ollama serves the chat model on Windows (the plan's tier for this PC), so the separate GGUF copy is not fetched there. */
function ollamaServesChat(env, platform) {
  return (
    platform === "win32" &&
    enabled(env, "FRIDAY_PREFETCH_OLLAMA") &&
    enabled(env, "FRIDAY_AUTO_INSTALL")
  );
}

/**
 * The ordered jobs for one FRIDAY root. Pure, so a test can read it.
 * `have.ollama` is an Ollama already on this PC: its installer is never planned.
 */
function prefetchPlan(root, env = process.env, platform = process.platform, have = {}) {
  if (!root || !enabled(env, "FRIDAY_PREFETCH")) return [];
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
      ready: plan.dir,
      job: { modelId: plan.size, sources: sttSources(plan), dir: path.dirname(plan.dir) },
    });
  }
  if (enabled(env, "FRIDAY_PREFETCH_STT_LITE")) {
    const plan = voiceWeights.sttPlan(STT_LITE.size, root);
    jobs.push({
      id: plan.id,
      kind: "stt",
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
    )
      continue;
    const added = voiceModelJob(root, item.id);
    if (added) jobs.push(added);
  }
  // The chat GGUF file is the copy for a PC where Ollama does not serve chat (not Windows setup), or the one an owner
  // asks for with FRIDAY_PREFETCH_LLAMACPP=1. On Windows the chat model is the plan's tier, pulled through Ollama.
  const llamaOptIn = String(env.FRIDAY_PREFETCH_LLAMACPP ?? "").trim() === "1";
  if (enabled(env, "FRIDAY_PREFETCH_CHAT") && (!ollamaServesChat(env, platform) || llamaOptIn)) {
    jobs.push(chatJob(root));
  }
  // llama.cpp: the plan's step. Setup installs the pinned CPU zip (SHA-256 pinned) when the plan says install; a GPU
  // build, if the plan offers one, is installed from the Install Manager after setup, so no GPU download happens here.
  const llamaWanted = llamaCppWanted(env, platform, have.llama);
  const llamaRelease = (localRunners.runners || []).find((row) => row.id === "llamacpp")?.release;
  if (llamaWanted && llamaRelease?.url) {
    const dir = path.join(root, "runtime", "installers", "llamacpp");
    jobs.push({
      id: "llamacpp-runtime",
      kind: "archive",
      root,
      ready: path.join(dir, llamaRelease.asset),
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
  const release = (localRunners.runners || []).find((row) => row.id === "ollama")?.release;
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
  // page, or ask for it here with FRIDAY_PREFETCH_STT_BIG=1); the run says why, in the same line as any other skip.
  // A size the plan itself skipped (its memory or disk does not carry it) is named with the plan's own reason.
  for (const item of planRows(have.plan)) {
    const job = item.state === "skipped" && jobs.find((row) => row.id === voiceJobId(item.id));
    if (job && !job.explicit && !job.skipReason) job.skipReason = item.reason;
  }
  for (const blocked of have.plan?.blocked || have.blocked || []) {
    const job = jobs.find((row) => row.id === `stt-${blocked.size}` && !row.explicit);
    if (job) job.skipReason = blocked.reason;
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
      if (!extra)
        job.skipReason = `not in this PC's voice plan${ear ? ` (the speech size here is ${ear})` : ""}: install ${job.id.slice(4)} from the Models page if you want it`;
      else if (extra.state === "skipped") job.skipReason = extra.reason;
    }
  }
  return jobs;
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
function voiceModelJob(root, catalogId) {
  const size = Object.keys(voiceWeights.STT_CATALOG).find(
    (key) => voiceWeights.STT_CATALOG[key] === catalogId,
  );
  if (size) {
    const plan = voiceWeights.sttPlan(size, root);
    return {
      id: plan.id,
      kind: "stt",
      ready: plan.dir,
      job: { modelId: plan.size, sources: sttSources(plan), dir: path.dirname(plan.dir) },
    };
  }
  const row = voiceWeights.modelRegistry().find((item) => item.catalogId === catalogId);
  if (!row?.repo || row.dir[0] !== "models") return null;
  // A plan model that stays optional (the streaming ear): like the two helpers, a failed fetch is a NOTE that names the
  // fallback, never a FAIL or ACTION REQUIRED, and the Doctor never requires it.
  const optional = voiceWeights.isPlanOptional(catalogId);
  return {
    id: catalogId,
    kind: "voice-model",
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
    ready: path.join(dir, TTS_MODEL.id, ".friday-complete"),
    job: { modelId: TTS_MODEL.id, sources: TTS_MODEL.sources, dir },
  };
}

function chatJob(root) {
  return {
    id: CHAT_MODEL.id,
    kind: "chat",
    ready: path.join(root, "models", CHAT_MODEL.id),
    job: { modelId: CHAT_MODEL.id, sources: CHAT_MODEL.sources, dir: path.join(root, "models") },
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
  // The zip is kept only as the installer: the piece is here when the server it holds is unpacked.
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
  if (row.kind === "pinned" && require("./doctor-probes.cjs").jobSizeProblem(row)) return false;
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
      log(`[friday] ${id.padEnd(14)} ${note.slice(0, 200)}`);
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
 * One short real answer from the light model, so "pulled" also means "loads and answers". A slow first load
 * on a CPU-only PC gets a generous time; a timeout or a refusal is reported, never thrown.
 */
async function ollamaAnswers(tag, fetchImpl, timeoutMs = 240000) {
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
        options: { num_predict: 32, temperature: 0 },
        keep_alive: "30s",
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const body = await res.json();
    if (typeof body?.response !== "string") return { ok: false, error: "no answer field" };
    // A model that only produced thinking is alive and answering; an empty body is not.
    const spoke = body.response.trim().length > 0 || String(body.thinking || "").trim().length > 0;
    return { ok: spoke, error: "empty answer" };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

/**
 * A pull that makes no progress for this long is given up, so a registry that cannot be reached
 * (a blocked or broken route to Ollama's storage host) hands over to the GGUF copy in about a
 * minute instead of retrying for many minutes.
 */
const PULL_IDLE_MS = Math.max(15, Number(process.env.FRIDAY_OLLAMA_PULL_IDLE_S) || 60) * 1000;

/**
 * Totals across the layers of one pull. Ollama reports each layer (the weights, the template, the licence) with its
 * own `digest`, `total` and `completed`; the bar needs the whole model: bytes done and total, speed, time left.
 * `now` is injectable so the speed is testable.
 */
function pullMeter(now = Date.now) {
  const layers = new Map();
  const started = now();
  let lastAt = started;
  let lastBytes = 0;
  let speed = 0; // bytes per second, smoothed
  return (row) => {
    const key = String(row.digest || "layer");
    const prev = layers.get(key) || { total: 0, completed: 0 };
    layers.set(key, {
      total: Math.max(prev.total, Number(row.total) || 0),
      completed: Math.max(prev.completed, Number(row.completed) || 0),
    });
    let total = 0;
    let done = 0;
    for (const layer of layers.values()) {
      total += layer.total;
      done += Math.min(layer.completed, layer.total || layer.completed);
    }
    const at = now();
    if (at - lastAt >= 500 && done >= lastBytes) {
      const instant = ((done - lastBytes) / (at - lastAt)) * 1000;
      speed = speed > 0 ? speed * 0.7 + instant * 0.3 : instant;
      lastAt = at;
      lastBytes = done;
    }
    const left = speed > 0 && total > done ? Math.round((total - done) / speed) : 0;
    return {
      progress: total > 0 ? (done / total) * 100 : 0,
      bytesDone: done,
      bytesTotal: total,
      ...(speed > 0 ? { speedMbps: Number((speed / 1024 ** 2).toFixed(1)) } : {}),
      ...(left > 0 ? { etaSeconds: left } : {}),
    };
  };
}

/** Stream POST /api/pull and report size, speed and time left; resolves ok when the daemon says success. */
async function ollamaPull(tag, { fetchImpl = fetch, onEvent, idleMs = PULL_IDLE_MS } = {}) {
  const meter = pullMeter();
  const guard = new AbortController();
  let timer = null;
  let idled = false;
  const rearm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      idled = true;
      guard.abort();
    }, idleMs);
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
        if (row.total > 0 && row.completed >= 0) onEvent?.(meter(row));
      }
    }
    return ok ? { ok: true } : { ok: false, error: "the pull ended without success" };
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
    log(`[friday] ${id.padEnd(14)} ${note.slice(0, 200)}`);
  };
}

/** What Ollama holds: `{ name, size }` rows, or null when it does not answer (the plan then treats it as none installed). */
async function ollamaInstalled(fetchImpl) {
  try {
    const res = await fetchImpl(`${OLLAMA_API}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const body = await res.json();
    return (body.models || [])
      .map((row) => ({ name: String(row.name || row.model || ""), size: Number(row.size) || 0 }))
      .filter((row) => row.name);
  } catch {
    return null;
  }
}

/**
 * The chat step of this PC's plan as the models to pull: `pull` is the one tier tag; `keep` and `offer-upgrade` leave the
 * installed model in use (never deleted, never pulled over; an offer is only said); `defer` and `none` are a note, not a
 * failure. The recorded Ollama settings are printed as data: FRIDAY applies them when it starts or calls Ollama.
 */
function chatTargets(chat, log, rows) {
  const say = (kind, line) => log(`[friday] ${kind.padEnd(8)} ${line}`);
  const inUse = chat.use || chat.tag || "";
  if (chat.settings && (chat.tag || chat.use)) {
    const o = chat.settings.options || {};
    say(
      "INFO",
      `Ollama settings for ${inUse}: context ${o.num_ctx ?? "default"}, keep loaded ${chat.settings.keep_alive || "default"} (recorded as data; FRIDAY applies them when it starts or calls Ollama, never to your own setup)`,
    );
  }
  if (chat.action === "pull" && chat.tag)
    return [{ tag: chat.tag, role: "chat model for this PC" }];
  if (chat.action === "keep" || chat.action === "offer-upgrade") {
    say(
      "ok",
      `${inUse} is already installed and stays the chat model; nothing is pulled or deleted`,
    );
    if (chat.action === "offer-upgrade")
      say(
        "INFO",
        `${chat.offer} is a better fit for this PC; pull it from the Models page when you want it`,
      );
    rows.push({ id: inUse, ok: true, downloaded: false, kept: true });
    return [];
  }
  if (chat.action === "defer") {
    say(
      "INFO",
      `chat model ${chat.tag || ""} is not pulled now: ${chat.deferReason || chat.reason}; setup goes on and the Doctor pulls it later`,
    );
    rows.push({ id: chat.tag || "chat-model", ok: true, downloaded: false, deferred: true });
    return [];
  }
  say("INFO", `no chat model is planned for this PC: ${chat.reason || "nothing fits"}`);
  return [];
}

/**
 * Install Ollama from the pinned, already verified installer, start it, and pull
 * the lite models. Every step is injectable and none throws.
 */
async function ensureOllama(root, row, { log = console.log, deps = {} } = {}) {
  const fetchImpl = deps.fetch || fetch;
  const exists = deps.exists || fs.existsSync;
  const rows = [];
  let have = await ollamaUp(fetchImpl);
  if (!have) {
    const installer = row?.ready;
    const exe =
      deps.ollamaExe ||
      findOllama({ exists })?.exe ||
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Ollama", "ollama.exe");
    if (!exists(exe)) {
      if (!installer || !exists(installer)) {
        log(
          "[friday] INFO     ollama not installed (installer missing); install it from Install Manager",
        );
        return [{ id: "ollama", ok: false, error: "installer missing" }];
      }
      const signed = deps.signed ? await deps.signed(installer) : { ok: true };
      if (!signed.ok) {
        log(
          `[friday] INFO     ollama installer skipped (signature: ${signed.reason || "not valid"})`,
        );
        return [{ id: "ollama", ok: false, error: "signature" }];
      }
      log("[friday] installing Ollama for this user (no administrator)");
      const ran = await (deps.runInstaller || runInstaller)(installer);
      if (!ran.ok) {
        log(`[friday] INFO     ollama install did not finish (${ran.error}); use Install Manager`);
        return [{ id: "ollama", ok: false, error: ran.error }];
      }
    }
    await (deps.startOllama || startOllama)(exe);
    for (let i = 0; i < (deps.waitTries ?? 30) && !have; i += 1) {
      have = await ollamaUp(fetchImpl);
      if (!have) await new Promise((resolve) => setTimeout(resolve, deps.waitMs ?? 2000));
    }
    if (!have) {
      log("[friday] INFO     ollama installed but not answering yet; FRIDAY starts it on launch");
      return [{ id: "ollama", ok: false, error: "not answering" }];
    }
  }
  rows.push({ id: "ollama", ok: true });
  // The chat model is this PC's plan (electron/setup-plan.cjs). Ollama is up now, so what it really holds is read and
  // the plan's chat step is taken again: a model already installed that is at least as good is kept, never pulled over.
  let chat = deps.chat || null;
  if (chat && typeof deps.rechat === "function") {
    const held = await ollamaInstalled(fetchImpl);
    if (held) {
      try {
        const again = deps.rechat(held);
        if (again && again.action !== chat.action)
          log(
            `[friday] INFO     chat model: ${again.action} ${again.use || again.tag || ""} - ${again.reason}`,
          );
        if (again) chat = again;
      } catch {
        /* the first plan stands */
      }
    }
  }
  const models = chat ? chatTargets(chat, log, rows) : deps.models || OLLAMA_MODELS;
  // The small fast Qwen that answers by voice (plan.chat.voice, an older plan has none) is pulled AFTER the main tag and
  // is optional: a model Ollama already holds is not pulled again, and a failure is a notice, not a stop.
  const voiceChat = ["pull", "keep", "offer-upgrade"].includes(chat?.action) ? chat.voice : null;
  if (
    voiceChat &&
    typeof voiceChat.tag === "string" &&
    voiceChat.tag &&
    !models.some((model) => model.tag === voiceChat.tag)
  )
    models.push({ tag: voiceChat.tag, role: "fast voice chat model", voiceChat: true });
  const ramGb = deps.ramGb ?? deps.totalGb ?? os.totalmem() / 1024 ** 3;
  const skip = new Set(
    String(deps.skipOptional ?? process.env.FRIDAY_PREFETCH_CHAT_SMART ?? "").trim() === "0"
      ? models.filter((m) => m.optional).map((m) => m.tag)
      : [],
  );
  // The light model comes first; the bigger ones are pulled after it, only on a PC with the memory.
  for (const model of models) {
    if (skip.has(model.tag)) continue;
    if (model.minRamGb && ramGb < model.minRamGb) {
      log(
        `[friday] INFO     ${model.tag} skipped: needs ${model.minRamGb} GB RAM, this PC has ${Math.floor(ramGb)}`,
      );
      rows.push({ id: model.tag, ok: true, downloaded: false, skipped: true });
      continue;
    }
    if (have.has(model.tag)) {
      log(`[friday] ok       ${model.tag} already in Ollama; verified, not pulled again`);
      rows.push({
        id: model.tag,
        ok: true,
        downloaded: false,
        ...(model.voiceChat ? { voiceChat: true, noticeId: `model:chat-voice:${model.tag}` } : {}),
      });
      continue;
    }
    // The same model as a GGUF already on this PC (an earlier run fetched it) is handed to Ollama
    // under its tag: nothing is downloaded, and a registry that cannot be reached is not asked.
    const local = deps.localGguf ? deps.localGguf(model) : "";
    if (local) {
      log(`[friday] registering the GGUF already on disk as ${model.tag} (nothing to download)`);
      const registered = await (deps.register || registerGguf)(
        model.tag,
        local,
        statusPrinter(log, model.tag),
      );
      if (registered.ok) {
        log(`[friday] ok       ${model.tag} registered with Ollama from the GGUF file`);
        rows.push({ id: model.tag, ok: true, downloaded: false, via: "gguf" });
        continue;
      }
      log(
        `[friday] INFO     ${model.tag} could not be registered from the file (${registered.error}); trying Ollama's registry`,
      );
    }
    log(`[friday] pulling ${model.tag} (${model.role})`);
    let result;
    const progress = printer(log, model.tag);
    try {
      result = await (deps.pull || ollamaPull)(model.tag, {
        fetchImpl,
        onEvent: progress,
      });
    } catch (err) {
      result = { ok: false, error: String((err && err.message) || err) };
    }
    progress.end();
    if (result.ok)
      rows.push({
        id: model.tag,
        ok: true,
        downloaded: true,
        ...(model.voiceChat ? { voiceChat: true, noticeId: `model:chat-voice:${model.tag}` } : {}),
      });
    else {
      log(
        `[friday] INFO     ${model.tag} not pulled (${result.error}); FRIDAY pulls it on first use`,
      );
      rows.push({
        id: model.tag,
        ok: false,
        error: result.error,
        ...(model.optional || model.voiceChat ? { optional: true } : {}),
        ...(model.voiceChat
          ? {
              voiceChat: true,
              noticeId: `model:chat-voice:${model.tag}`,
              installManagerId: `model:ollama:${model.tag}`,
            }
          : {}),
      });
    }
  }
  // The light model is the voice model: prove it loads and answers, as a note (a slow first load is not a failure).
  const answerTag = chat ? chat.use || chat.tag : models[0]?.tag;
  const light = rows.find((row) => row.id === answerTag && row.ok && !row.skipped);
  if (light && !deps.skipAnswerCheck) {
    const answer = await (deps.answers || ollamaAnswers)(light.id, fetchImpl);
    if (answer.ok) log(`[friday] ok       ${light.id} loaded and answered a test prompt`);
    else {
      log(
        `[friday] INFO     ${light.id} is pulled but did not answer a test prompt (${answer.error}); Doctor checks it again`,
      );
      rows.push({ id: "ollama-answers", ok: false, error: answer.error, optional: true });
    }
  }
  return rows;
}

/** The pinned Ollama installer is Inno Setup: the standard silent switches apply. */
function runInstaller(file, extraArgs = []) {
  return new Promise((resolve) => {
    const { spawn } = require("node:child_process");
    const child = spawn(file, ["/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES", ...extraArgs], {
      stdio: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(
      () => {
        child.kill();
        resolve({ ok: false, error: "timed out after 10 minutes" });
      },
      10 * 60 * 1000,
    );
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? { ok: true } : { ok: false, error: `exit code ${code}` });
    });
  });
}

function startOllama(exe) {
  const { spawn } = require("node:child_process");
  try {
    const child = spawn(fs.existsSync(exe) ? exe : "ollama", ["serve"], {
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

/**
 * Bring an installed Ollama up to the newest official release. The release's own SHA-256 is checked by the
 * downloader and its Authenticode signature before it runs; the installer then replaces the old files in
 * place (it closes a running Ollama itself). Never throws, and a failure leaves the installed Ollama alone.
 */
async function updateOllama({ root, newest, current, fetchModel, log, deps = {} }) {
  if (!newest?.url || !newest.sha256) {
    log(
      `[friday] INFO     ollama ${newest?.tag || "a newer release"} is available, but its official digest could not be read; the installed ${current} stays`,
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
    `[friday] updating Ollama ${current || "(version unknown)"} -> ${String(newest.tag).replace(/^v/, "")}${newest.bytes ? ` (${(newest.bytes / 1024 ** 3).toFixed(1)} GB installer, checked against the published SHA-256)` : ""}`,
  );
  if (!alreadyThere(row)) {
    const progress = printer(log, "ollama-update");
    let got;
    try {
      got = await fetchModel(row.job, progress, undefined);
    } catch (err) {
      got = { ok: false, error: String((err && err.message) || err) };
    }
    progress.end();
    if (!got || !got.ok) {
      const why = (got && got.error) || "download failed";
      log(
        `[friday] INFO     ollama ${newest.tag} was not downloaded (${why}); the installed ${current} stays`,
      );
      return { ok: false, error: why };
    }
  }
  const signed = deps.signed ? await deps.signed(file) : { ok: true };
  if (!signed.ok) {
    log(`[friday] INFO     ollama update skipped (signature: ${signed.reason || "not valid"})`);
    return { ok: false, error: "signature" };
  }
  const ran = await (deps.runInstaller || runInstaller)(file, ["/CLOSEAPPLICATIONS"]);
  if (!ran.ok) {
    log(
      `[friday] INFO     ollama update did not finish (${ran.error}); the installed version stays`,
    );
    return { ok: false, error: ran.error };
  }
  const fetchImpl = deps.fetch || fetch;
  await (deps.startOllama || startOllama)(deps.ollamaExe || "ollama");
  let up = null;
  for (let i = 0; i < (deps.waitTries ?? 30) && !up; i += 1) {
    up = await ollamaUp(fetchImpl);
    if (!up) await new Promise((resolve) => setTimeout(resolve, deps.waitMs ?? 2000));
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* a kept installer only costs disk */
  }
  // One spelling of a version on both sides (`0.40.16 -> 0.40.17`), as Doctor prints it.
  log(
    `[friday] ok       ollama updated to ${String(newest.tag).replace(/^v/, "")}${up ? "" : "; it starts with FRIDAY"}`,
  );
  return { ok: true };
}

/** Is an Ollama already on this PC? Running, on PATH, or in a standard folder. */
async function detectOllama({ fetchImpl = fetch, find = findOllama } = {}) {
  const running = Boolean(await ollamaUp(fetchImpl));
  const local = find();
  return {
    installed: running || Boolean(local),
    running,
    exe: local?.exe || "",
    version: local?.version || null,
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
const MOONSHINE_DIR = ["models", MOONSHINE_ID];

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
async function fetchMoonshine(root, { log = console.log, download, reach, board } = {}) {
  const set = voiceWeights.fileSets().find((row) => row.id === MOONSHINE_ID);
  if (!root || !set) return { id: MOONSHINE_ID, ok: true, downloaded: false, skipped: true };
  // The row on the shared board (prefetch passes it), or its own board for a standalone run; a test that injects
  // `download` and no board stays quiet. `board === null` means no board at all.
  const ownBoard = board === undefined && !download;
  const ui =
    board !== undefined
      ? board
      : ownBoard
        ? new DownloadBoard({ ...(log !== console.log ? { log } : {}) })
        : null;
  if (ownBoard && ui) ui.start([{ id: MOONSHINE_ID, approxBytes: APPROX_BYTES[MOONSHINE_ID] }]);
  const closeBoard = () => {
    if (ownBoard && ui) ui.stop();
  };
  if (voiceWeights.fileSetReady(root, MOONSHINE_ID)) {
    log("[friday] ok       moonshine-en present (size checked); not downloaded again");
    // The shared board is attached after this call returns its promise; one tick later it can take the row.
    await Promise.resolve();
    if (ui) ui.finish(MOONSHINE_ID, { ok: true, note: "already on disk, not downloaded again" });
    closeBoard();
    return { id: MOONSHINE_ID, ok: true, downloaded: false };
  }
  const fetchModel = download || electronModule.load("model-download.cjs").downloadModel;
  log("[friday] fetching moonshine-en (English streaming speech)");
  let bytes = 0;
  const fail = (why) => {
    const reason = String(why || "no files arrived").slice(0, 220);
    log(
      `[friday] NOTE     ${MOONSHINE_ID} did not download (${reason}); optional, setup goes on and ${set.fallback} stays in use`,
    );
    if (ui)
      ui.finish(MOONSHINE_ID, {
        ok: false,
        note: `optional, not installed: ${reason}`.slice(0, 80),
      });
    closeBoard();
    return { id: MOONSHINE_ID, ok: false, error: reason, optional: true };
  };
  const jobs = voiceWeights.fileSetJobs(root, MOONSHINE_ID);
  const totalBytes = jobs.reduce((sum, item) => sum + (Number(item.job.sources[0]?.bytes) || 0), 0);
  for (const job of jobs) {
    // The downloader hashes a file that is already there and keeps it only when it matches the pin.
    let result;
    try {
      result = await fetchModel(
        { ...job.job, sources: orderByReach(job.job.sources, reach) },
        (event) => {
          if (!ui) return;
          // One row for the whole file set: bytes of the finished files plus the file in flight.
          const inFlight = Number(event?.bytesDone) || 0;
          const fileSize = Number(job.job.sources[0]?.bytes) || 0;
          const done = bytes + (inFlight || ((Number(event?.progress) || 0) / 100) * fileSize);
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
    if (!result || !result.ok) return fail(result && result.error);
    bytes += Number(result.bytes) || 0;
  }
  if (ui) ui.finish(MOONSHINE_ID, { ok: true, bytes });
  closeBoard();
  log("[friday] ok       moonshine-en (pinned files, SHA-256 checked, English streaming speech)");
  return { id: MOONSHINE_ID, ok: true, downloaded: true, bytes };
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
    mirrorRetry,
    core,
  } = {},
) {
  const rows = [];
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
          ...(facts ? { facts } : {}),
          ...(probe ? { probe } : {}),
          ...(installedModels ? { installedModels } : {}),
        }));
      plan = made.plan;
      voicePlan = enabled(env, "FRIDAY_PREFETCH_VOICE_BUDGET") ? made.voicePlan : null;
    } catch (err) {
      log(
        `[friday] INFO     this PC's plan could not be made (${String((err && err.message) || err)}); using the plain list`,
      );
    }
  }
  const have = {
    ollama: existing.installed,
    plan: voicePlan,
    ...(plan?.llama ? { llama: plan.llama } : {}),
    ...(active && !voicePlan ? { blocked: plainBlocked(root, ramGb) } : {}),
  };
  const jobs = prefetchPlan(root, env, platform, have);
  if (!jobs.length) {
    log("[friday] model prefetch skipped");
    return rows;
  }
  // Setup prints the block itself, ahead of its Python step (FRIDAY_PLAN_PRINTED=1), and a retry round does not repeat it.
  if (plan && !quietPlan && String(env.FRIDAY_PLAN_PRINTED ?? "") !== "1")
    for (const line of planLines(plan, { root, env })) log(line);
  // The PC this run planned for is kept, so Doctor can say that this PC changed since setup.
  if (plan && !quietPlan) writePlanRecord(root, plan);
  if (
    plan?.llama?.install &&
    plan.llama.install.backend !== "cpu" &&
    plan.llama.action !== "present"
  )
    log(
      `[friday] INFO     llama.cpp: setup installs the pinned CPU build; the ${plan.llama.install.backend} build this PC qualifies for ${llamaBuildNote(plan.llama.install, electronModule.load("friday-core.cjs").read())}`,
    );
  if (voicePlan && !quietPlan) {
    // A skipped speech size that has its own job is named once, by that job, when the run reaches it.
    const sizeLines = new Set(
      voicePlan.blocked
        .filter((row) => jobs.some((job) => job.id === `stt-${row.size}`))
        .map((row) => row.line),
    );
    for (const line of voicePlan.lines) if (!sizeLines.has(line)) log(line);
  }
  const installer = jobs.find((row) => row.kind === "installer");
  if (installer) {
    try {
      await useLatestInstaller(installer, latest);
    } catch {
      /* the pinned, verified release stays */
    }
  }
  if (existing.installed) {
    log(
      `[friday] ok       ollama ${existing.version || "(version unknown)"} already installed${existing.exe ? ` at ${existing.exe}` : " and running"}; using it, nothing to download`,
    );
  }
  const updateOllamaLast = async () => {
    if (!existing.installed) return;
    try {
      const newest = await latest("ollama");
      const newer =
        existing.version && newest?.tag && localLibrary.newerTag(newest.tag, existing.version);
      const how = updatePolicy.mode(env);
      const policy = { env, ...(policyRoot ? { root: policyRoot } : {}) };
      if (
        newer &&
        how !== "off" &&
        enabled(env, "FRIDAY_AUTO_INSTALL") &&
        updatePolicy.due("ollama", policy)
      ) {
        const updated = await updateOllama({
          root,
          newest,
          current: existing.version,
          fetchModel: download || electronModule.load("model-download.cjs").downloadModel,
          log,
          deps: {
            signed: async (file) =>
              electronModule.load("download-safety.cjs").authenticodeStatus(file),
            ...(existing.exe ? { ollamaExe: existing.exe } : {}),
            ...ollama,
          },
        });
        if (updated.ok) updatePolicy.markChecked("ollama", policy);
      } else if (newer) {
        log(
          how === "off"
            ? `[friday] INFO     ollama ${newest.tag} is available; updates are switched off here (FRIDAY_SETUP_UPDATE=0, hosted CI or offline)`
            : `[friday] INFO     ollama ${newest.tag} is available; the update check runs once a day (FRIDAY_SETUP_UPDATE=1 checks now)`,
        );
      } else if (existing.version && newest?.tag) {
        log(`[friday] ok       ollama ${existing.version} is the latest official release`);
        if (how !== "off") updatePolicy.markChecked("ollama", policy);
      }
    } catch {
      /* the version note is optional */
    }
  };
  const uiRef = { current: null };
  const fetchModel = download || electronModule.load("model-download.cjs").downloadModel;
  // A host the Doctor found down in this run is tried last (never dropped); null when there is no reach cache.
  const reach = readReach(env);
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
  if (moonshineSkip && enabled(env, "FRIDAY_PREFETCH_MOONSHINE"))
    log(`[friday] INFO     moonshine-en skipped: ${moonshineSkip}`);
  const moonshineRun =
    enabled(env, "FRIDAY_PREFETCH_MOONSHINE") && !moonshineSkip
      ? fetchMoonshine(root, {
          log: (line) => (uiRef.current ? uiRef.current.say(line) : log(line)),
          download: fetchModel,
          reach,
          // The shared board is made after this call starts; its rows are looked up when an event arrives.
          board: {
            update: (id, event) => uiRef.current?.update(id, event),
            finish: (id, outcome) => uiRef.current?.finish(id, outcome),
          },
        })
      : null;
  // The speech, voice and chat files are independent, so several download at once: one
  // connection per file rarely fills a fast line. Rows keep their order in the result.
  const parallel = prefetchParallelism(env);
  // Asked only for a real run: a caller that injects its own downloader (the tests) stays offline.
  const checkFreshness =
    (!download || Boolean(freshnessFetch)) && env.FRIDAY_MODEL_FRESHNESS !== "0";
  const sizeText = (bytes) =>
    bytes >= 1024 ** 3
      ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
      : `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  // A real run in a terminal gets the live board; a log file gets a line per ten percent and an overall line.
  const ui =
    board !== undefined
      ? board
      : download
        ? null
        : new DownloadBoard({ ...(log !== console.log ? { log } : {}) });
  uiRef.current = ui;
  const say = ui ? (line) => ui.say(line) : log;
  if (ui) {
    ui.start([
      ...jobs.map((row) => ({
        id: row.id,
        approxBytes: APPROX_BYTES[row.id] || row.approxBytes || 0,
      })),
      ...(moonshineRun ? [{ id: MOONSHINE_ID, approxBytes: APPROX_BYTES[MOONSHINE_ID] }] : []),
    ]);
  }
  const outcomes = await mapPool(jobs, parallel, async (row) => {
    if (alreadyThere(row)) {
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
        if (ui)
          ui.finish(row.id, {
            ok: true,
            note: "already on disk, not downloaded again",
            bytes: bytesOnDisk(row.ready),
          });
        else log(`[friday] ok       ${row.id} verified on disk; not downloaded again`);
        return { id: row.id, ok: true, downloaded: false };
      }
      say(`[friday] update   ${row.id}: ${stale.length} file(s) changed upstream, fetching them`);
    }
    if (row.skipReason) {
      if (ui) ui.finish(row.id, { ok: true, note: `skipped: ${row.skipReason}`.slice(0, 80) });
      say(`[friday] INFO     ${row.id} skipped: ${row.skipReason}`);
      return { id: row.id, ok: true, downloaded: false, skipped: true };
    }
    if (!ui) log(`[friday] fetching ${row.id}`);
    let result;
    const progress = ui
      ? Object.assign(
          (event) => {
            const note = String(event?.status || "");
            if (
              event?.progress == null &&
              /did not finish|source failed|using FRIDAY's own/i.test(note)
            )
              ui.say(`[friday] ${row.id.padEnd(14)} ${note.slice(0, 200)}`);
            else ui.update(row.id, event);
          },
          { end() {} },
        )
      : printer(log, row.id, parallel > 1);
    const startedAt = Date.now();
    try {
      result = await fetchModel(
        { ...row.job, sources: orderByReach(row.job.sources, reach) },
        progress,
        undefined,
      );
    } catch (err) {
      result = { ok: false, error: String((err && err.message) || err) };
    }
    // The host did not answer: one more try through the opt-in mirror, which the SHA-256 and size check still judges.
    // A caller that injects its own downloader (the tests) stays offline unless it asks for this (mirrorRetry: true).
    if (!download || mirrorRetry === true)
      result = await retryViaMirror(row, result, { fetchModel, progress, env, say });
    progress.end();
    const seconds = Math.max(1, (Date.now() - startedAt) / 1000);
    if (result && result.ok) {
      if (row.kind === "tts") {
        try {
          fs.mkdirSync(path.dirname(row.ready), { recursive: true });
          fs.writeFileSync(row.ready, new Date().toISOString());
        } catch {
          /* without the marker the next run only checks the files again */
        }
      }
      const average =
        Number(result.bytes) > 0 ? (result.bytes / 1024 ** 2 / seconds).toFixed(1) : "";
      const sized =
        Number(result.bytes) > 0
          ? `, ${sizeText(result.bytes)} in ${Math.round(seconds)}s, ${average} MB/s on average${result.engine === "hub" ? ", Hugging Face client" : ""}`
          : "";
      if (ui) {
        ui.finish(row.id, {
          ok: true,
          bytes: Number(result.bytes) || 0,
          note: `${average ? `${average} MB/s average` : "ready"}${result.engine === "hub" ? " (Hugging Face client)" : ""}`,
        });
      } else {
        log(`[friday] ok       ${row.id} (${result.source || result.via || "downloaded"}${sized})`);
      }
      return { id: row.id, ok: true, downloaded: true };
    }
    const why = (result && result.error) || "download failed";
    if (row.optional) {
      // An optional piece (a helper with a built-in fallback, a size this PC does not need) is a note: setup goes on.
      if (ui) ui.finish(row.id, { ok: true, note: `optional, not installed: ${why}`.slice(0, 80) });
      say(
        `[friday] NOTE     ${
          typeof row.failureLine === "function"
            ? row.failureLine(result)
            : `${row.id} did not download (${why}); optional, setup goes on`
        }`,
      );
      return { id: row.id, ok: false, error: why, optional: true };
    }
    if (ui) ui.finish(row.id, { ok: false, note: String(why).slice(0, 80) });
    // A download that did not arrive is a note here and one NOTICE line in the closing record (finish it later in
    // Install Manager / Models); strict mode keeps FAIL.
    say(
      strict(env)
        ? `[friday] FAIL     ${row.id} was not downloaded (${why})`
        : `[friday] NOTE     ${row.id} was not downloaded (${why}); setup goes on`,
    );
    return { id: row.id, ok: false, error: why };
  });
  // The moonshine row lives on the same board, so the board stops only after it has finished.
  if (moonshineRun) await moonshineRun;
  if (ui) ui.stop();
  uiRef.current = null;
  rows.push(...outcomes);
  // llama.cpp: the zip is downloaded and checked above; here it is unpacked into FRIDAY's engines folder.
  const llamaJob = jobs.find((row) => row.kind === "archive");
  if (llamaJob) {
    const fetched = outcomes.find((row) => row.id === llamaJob.id);
    if (fetched && !fetched.ok) {
      /* the download failure is already in the rows */
    } else if (llamaRuntime.installed(root)) {
      log(`[friday] ok       llama.cpp already installed at ${llamaRuntime.findServer(root)}`);
    } else {
      const put = await llamaRuntime.installFromZip(root, llamaJob.ready, llamaJob.tag, {
        ...(llama?.extract ? { run: llama.extract } : {}),
        ...(env.FRIDAY_PYTHON ? { python: env.FRIDAY_PYTHON } : {}),
      });
      if (put.ok) log(`[friday] ok       llama.cpp ${llamaJob.tag} installed (${put.server})`);
      else
        log(
          `[friday] ${strict(env) ? "FAIL    " : "NOTE    "} llama.cpp was not installed (${put.error})`,
        );
      const at = rows.findIndex((row) => row.id === llamaJob.id);
      if (!put.ok && at >= 0) rows[at] = { id: llamaJob.id, ok: false, error: put.error };
    }
  }
  let ollamaRows = [];
  if (wantOllama && enabled(env, "FRIDAY_AUTO_INSTALL")) {
    const fetched = installer ? rows.find((row) => row.id === installer.id) : null;
    if (existing.installed || fetched?.ok || (installer && alreadyThere(installer))) {
      try {
        ollamaRows = await ensureOllama(root, installer || null, {
          log,
          deps: {
            signed: async (file) =>
              electronModule.load("download-safety.cjs").authenticodeStatus(file),
            ramGb,
            skipOptional: env.FRIDAY_PREFETCH_CHAT_SMART,
            // The chat model is the plan's tier for this PC; with no plan the configured light model is pulled as before.
            // The downloaded GGUF is the light model only; a bigger tier must never be registered from it.
            localGguf: (model) =>
              model?.tag === OLLAMA_MODELS[0]?.tag ? firstGguf(chatJob(root).ready) : "",
            ...(plan ? { chat: plan.chat, ...(made?.rechat ? { rechat: made.rechat } : {}) } : {}),
            ...(existing.exe ? { ollamaExe: existing.exe } : {}),
            ...ollama,
          },
        });
      } catch (err) {
        const why = String((err && err.message) || err);
        log(
          `[friday] ${strict(env) ? "FAIL    " : "NOTE    "} ollama setup did not finish (${why})`,
        );
        ollamaRows = [{ id: "ollama", ok: false, error: why }];
      }
    }
  }
  // The chat model comes from Ollama's registry when that works. When it cannot (a blocked or broken route to the
  // registry) and this PC has the memory for it, the light Qwen is taken as a GGUF through FRIDAY's own multi-connection
  // downloader, then handed to Ollama under the tag FRIDAY routes to. Only a model that is in neither place is a failure,
  // so a registry timeout no longer stops the setup. With this PC's plan the fallback is tried only when the plan
  // wanted a pull, the pull failed, and the plan's usable memory fits that GGUF (never a bigger model than the PC carries).
  const small = OLLAMA_MODELS[0]?.tag;
  const ggufNeedGb = (APPROX_BYTES["qwen3-4b"] * 1.2) / 1024 ** 3;
  const planned = plan?.chat;
  const failedTag = planned ? (planned.action === "pull" ? planned.tag : "") : small;
  const fallbackAllowed =
    !planned || (planned.action === "pull" && Number(planned.memory?.usableGb) >= ggufNeedGb);
  const provides = (row) =>
    planned
      ? row.ok && row.id !== "ollama" && row.id !== "ollama-answers" && !row.voiceChat
      : row.id === small && row.ok;
  let provided = failedTag ? ollamaRows.some(provides) : true;
  const extra = [];
  const chatWanted =
    ollamaServesChat(env, platform) && enabled(env, "FRIDAY_PREFETCH_CHAT") && fallbackAllowed;
  if (chatWanted && !provided) {
    const gguf = chatJob(root);
    let onDisk = alreadyThere(gguf);
    if (!onDisk) {
      log(
        `[friday] INFO     ${failedTag || "the chat model"} is not in Ollama; fetching the light Qwen GGUF copy (${small})`,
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
          ? { id: gguf.id, ok: true, downloaded: true }
          : { id: gguf.id, ok: false, error: (result && result.error) || "download failed" },
      );
    }
    const file = onDisk ? firstGguf(gguf.ready) : "";
    if (file && small && ollamaRows.some((row) => row.id === "ollama" && row.ok)) {
      const registered = await (ollama?.register || registerGguf)(
        small,
        file,
        statusPrinter(log, small),
      );
      if (registered.ok) {
        provided = true;
        log(`[friday] ok       ${small} registered with Ollama from the GGUF file`);
        extra.push({ id: small, ok: true, downloaded: false, via: "gguf" });
      } else {
        log(
          `[friday] INFO     ${small} is on disk as a GGUF file; Ollama did not register it (${registered.error}). FRIDAY loads the file with its own runner, and npm run doctor registers it again`,
        );
        provided = true;
        extra.push({ id: small, ok: true, downloaded: false, via: "gguf-file" });
      }
    }
  }
  rows.push(
    ...ollamaRows.filter((row) => !(row.id === failedTag && !row.ok && provided)),
    ...extra,
  );
  if (moonshineRun) rows.push(await moonshineRun);
  else if (moonshineSkip && enabled(env, "FRIDAY_PREFETCH_MOONSHINE"))
    rows.push({ id: "moonshine-en", ok: true, downloaded: false, skipped: true });
  // The optional FRIDAY Core, recall and bge-m3 job comes after everything a PC needs to listen, speak and chat. A real run
  // does it; a caller that injects its own downloader (the tests) stays offline unless it hands over `core` options, and
  // `core: false` leaves it out. Its rows are optional: a failure is a notice and the step goes on.
  const coreOptions =
    core === false ? null : core && typeof core === "object" ? core : download ? null : {};
  if (active && coreOptions) {
    try {
      rows.push(
        ...(await prefetchCore(root, {
          env,
          log,
          ...(made?.facts ? { facts: made.facts } : {}),
          requiredBytes: Number(plan?.downloadBytes) || 0,
          ...coreOptions,
        })),
      );
    } catch (err) {
      log(
        `[friday] NOTE     FRIDAY Core step did not finish (${String((err && err.message) || err)}); setup goes on`,
      );
    }
  }
  // Last of all: a newer Ollama is a 1.6 GB installer and nothing waits on it, so every speech, voice and
  // chat file is already in place when it starts (it used to download first and hold everything else back).
  await updateOllamaLast();
  return rows;
}

/** Does a model that cannot be fetched fail the step? Off by default: it is a notice (opt in with FRIDAY_SETUP_STRICT=1). */
function strict(env = process.env) {
  return setupNotices.isStrict(env);
}

const RUNTIME_ROWS = new Set(["ollama", "ollama-setup", "ollama-answers", "llamacpp-runtime"]);

/** The kind of a row for the notice record: a runtime, a voice file (speech, voice, helpers) or a chat model. */
function noticeKind(row) {
  if (RUNTIME_ROWS.has(row.id)) return "runtime";
  try {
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
  return row.id === "llamacpp-runtime" ? "engine:llama.cpp" : "";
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
    reason: String(row.error || "did not finish").slice(0, 160),
    installManagerId: installManagerIdOf(row, kind),
    repair: row.repair || "npm run setup:python",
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
  const sources = Array.isArray(row.job?.sources) ? row.job.sources : [];
  const mirrored = voiceWeights.withOptInMirrors(sources, { FRIDAY_HF_MIRROR: "1" });
  const extra = mirrored.slice(sources.length);
  if (
    !extra.length ||
    !extra.every((source) => /^[0-9a-f]{64}$/i.test(String(source.sha256 || "")))
  )
    return result;
  let host = "huggingface.co";
  try {
    host = new URL(String(sources.find((source) => source.kind === "url")?.url)).hostname;
  } catch {
    /* the usual host is named */
  }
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
    say(`[friday] NOTICE: ${host} did not answer; used ${MIRROR_HOST}`);
    return next;
  }
  return result;
}

/** The "voice (fast)" line of the "this PC" block: the small fast chat model paired with the main one, when the plan has it. */
function fastVoiceLine(plan) {
  const voice = plan?.chat?.voice;
  return voice && typeof voice.tag === "string" && voice.tag
    ? `[friday] INFO     voice (fast): ${voice.tag}`
    : "";
}

/**
 * The "this PC" block of a plan, with the fast voice chat model line when the plan carries one and the optional Core job
 * (`coreLines`) when the plan knows this PC's memory and disk. `opts.root` is the FRIDAY folder, so a file already there is
 * not counted again.
 */
function planLines(plan, opts = {}) {
  const lines = setupPlan
    .describePlan(plan)
    .map((line) =>
      plan?.probeFailed && /^\[friday\] INFO {5}graphics: /.test(line)
        ? "[friday] INFO     graphics: unknown (the hardware probe failed); planned as if there were no GPU, so nothing GPU-only is downloaded"
        : line,
    );
  const extra = fastVoiceLine(plan);
  const withVoice =
    extra && !lines.some((line) => line.includes("voice (fast)")) ? [...lines, extra] : lines;
  return plan?.pc ? [...withVoice, ...coreLines(plan, opts)] : withVoice;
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

/**
 * <root>/runtime/setup-plan.json {schema, at, fingerprint, pc}: the PC this setup planned for, so Doctor can say that
 * this PC changed since setup. Best effort; never throws. Returns the record, or null when nothing was written.
 */
function writePlanRecord(root, plan, { now = new Date().toISOString() } = {}) {
  try {
    if (!root || !plan || !plan.pc) return null;
    const fingerprint =
      typeof setupPlan.planFingerprint === "function"
        ? String(setupPlan.planFingerprint(plan))
        : pcFingerprint(plan.pc);
    const record = { schema: 1, at: now, fingerprint, pc: plan.pc };
    const file = path.join(root, "runtime", "setup-plan.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
    return record;
  } catch {
    return null;
  }
}

/** One line per model that could not be fetched, and the way forward. Empty when all is well. */
function failureReport(rows) {
  // An optional bigger model that could not be fetched is a note, not a failed setup.
  const failed = (rows || []).filter((row) => !row.ok && !row.optional);
  if (!failed.length) return [];
  return [
    `[friday] ACTION REQUIRED  ${failed.length} model download(s) did not finish:`,
    ...failed.map(
      (row) => `[friday]   - ${row.id}: ${String(row.error || "failed").slice(0, 160)}`,
    ),
    "[friday] Check the network (a proxy or a firewall can block huggingface.co and ollama.com), then run: npm run setup:python",
    "[friday] (or npm run doctor, which repairs and checks again)",
  ];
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
    return `is installed from the Install Manager (Engines) as ${id}, with a hash check and a fallback`;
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

const gbText = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;

/** What is still to fetch of one planned Core job, in bytes (a file of the pinned size on disk counts as there). */
function coreBytesLeft(assets) {
  return assets.reduce((sum, asset) => sum + (asset.present ? 0 : asset.bytes), 0);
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
    partBytes: 0,
    lines: [],
  };
  const info = (text) => out.lines.push(`[friday] INFO     optional: ${text}`);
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
  out.partBytes =
    (manifest?.mirrors || []).find((m) => m.kind === "release")?.partBytes ||
    opts.pack?.partBytes ||
    0;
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
  const recall = plan("recall");
  if (recall.ok)
    out.jobs.push({
      id: "friday-core-recall",
      kind: "core",
      variant: "recall",
      fridayName: recall.fridayName,
      assets: recall.assets,
      unpinned: recall.skipped,
    });
  else out.skipped.push({ id: "friday-core-recall", reason: recall.reason });
  out.jobs.push({ id: EMBED_MODEL, kind: "ollama", tag: EMBED_MODEL, assets: [] });
  for (const job of out.jobs) {
    job.optional = true;
    job.repair = CORE_REPAIR;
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
    Math.round(((toFetch * CORE_DISK_FACTOR + CORE_DISK_RESERVE_BYTES) / GIB) * 100) / 100;
  if (toFetch > 0 && Number.isFinite(free) && free > 0) {
    out.gate.freeAfterGb = Math.round((free - (Number(opts.requiredBytes) || 0) / GIB) * 100) / 100;
    out.gate.ok = out.gate.freeAfterGb >= out.gate.needGb;
  }
  if (!out.gate.ok) {
    const why = `not enough free disk space for FRIDAY Core (${out.gate.freeAfterGb.toFixed(1)} GB left after the required items, ${out.gate.needGb.toFixed(1)} GB wanted: 1.3 times its files plus ${CORE_DISK_RESERVE_BYTES / GIB} GB)`;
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

/** The "this PC" lines of the optional Core job, from a setup plan (`plan.pc`, `plan.downloadBytes`). */
function coreLines(plan, { root, env = process.env } = {}) {
  const pc = plan?.pc || {};
  return coreJobs(
    { ramGb: pc.ramGb, ramFreeGb: pc.ramFreeGb, diskFreeGb: pc.diskFreeGb },
    {
      root: root || path.join(path.parse(process.cwd()).root, "FRIDAY"),
      env,
      requiredBytes: Number(plan?.downloadBytes) || 0,
    },
  ).lines;
}

/** Parts of a release file: its urls in order, with the size of each part the way the release was cut. */
function releaseParts(source, asset, partBytes) {
  const size = Number.isInteger(partBytes) && partBytes > 0 ? partBytes : 1_900_000_000;
  return source.urls.map((url, index) => ({
    url,
    file: decodeURIComponent(url.split("/").pop() || ""),
    bytes: Math.min(size, asset.bytes - index * size),
  }));
}

/**
 * Fetch one planned Core file, trying its roads in order (the FRIDAY release, the upstream pin, ModelScope). A road that
 * fails, or whose bytes do not have the pinned size and SHA-256, is dropped (the file is removed) and the next one tried;
 * a file is kept only when it is whole and exact. Returns `{ ok, source }` or `{ ok: false, error }`.
 */
async function fetchCoreAsset(asset, { net, friday, partBytes, runtimeDir }) {
  const errors = [];
  for (const source of asset.sources) {
    if (source.kind === "local-bundle") continue;
    try {
      if (source.kind === "release") {
        // One cheap look first: a release that is not published ends this road at once.
        const head = await (net.headRelease
          ? net.headRelease(source.urls[0], undefined, runtimeDir)
          : net.headInfo(source.urls[0]));
        if (!head.ok) throw new Error(`not in the FRIDAY release (${head.error})`);
        if (source.urls.length > 1)
          await net.fetchReleaseFile(
            {
              parts: releaseParts(source, asset, partBytes),
              sha256: asset.sha256,
              bytes: asset.bytes,
            },
            asset.dest,
            { dest: path.dirname(asset.dest), onEvent: undefined },
          );
        else
          await net.downloadUrl(source.urls[0], asset.dest, {
            sha256: asset.sha256,
            needBytes: asset.bytes,
            label: `downloading ${asset.disk} from the FRIDAY release`,
          });
      } else {
        await net.downloadUrl(source.urls[0], asset.dest, {
          sha256: asset.sha256,
          needBytes: asset.bytes,
          label: `downloading ${asset.disk} (${source.id})`,
        });
      }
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
function coreOllama() {
  return {
    up: async () => {
      const first = await ollamaUp(fetch);
      if (first) return first;
      const exe = findOllama()?.exe;
      if (!exe) return null;
      startOllama(exe);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const held = await ollamaUp(fetch);
        if (held) return held;
      }
      return null;
    },
    pull: (tag) => ollamaPull(tag, { fetchImpl: fetch }),
  };
}

/**
 * Run a `coreJobs` set one job at a time. Every row is optional (`optional: true`), so a failure is a NOTE line and a
 * notice in the record, never a stop. Files already on disk with the pinned size are not fetched again, and an Ollama
 * that already holds bge-m3 is not asked to pull it. `deps`: `net` (`downloadUrl`, `headInfo`, `fetchReleaseFile`),
 * `ollama` (`up`, `pull`), `log`. Never throws.
 */
async function runCoreJobs(root, set, { net, ollama, log = console.log } = {}) {
  const transfer = net || electronModule.load("model-download.cjs");
  const friday = electronModule.load("friday-core.cjs");
  const rows = [];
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
          log(`[friday] fetching ${job.id} through Ollama`);
          const pulled = await engine.pull(job.tag);
          row = pulled.ok
            ? { ok: true, downloaded: true, source: "ollama" }
            : { ok: false, error: pulled.error || "the pull failed" };
        }
      } else {
        let downloaded = false;
        const sources = new Set();
        row = { ok: true, downloaded: false };
        for (const asset of job.assets) {
          const there = fs.statSync(asset.dest, { throwIfNoEntry: false });
          // Size-checked only: hashing 4.6 GB on every run is not done; the SHA-256 of a file already there is the Doctor's Verify mode.
          if (there && there.size === asset.bytes) continue;
          log(`[friday] fetching ${job.id}: ${asset.disk} (${gbText(asset.bytes)})`);
          const got = await fetchCoreAsset(asset, {
            net: transfer,
            friday,
            partBytes: set.partBytes,
            runtimeDir: path.join(root, "runtime"),
          });
          if (!got.ok) {
            row = { ok: false, error: `${asset.disk}: ${got.error}` };
            break;
          }
          downloaded = true;
          sources.add(got.source);
        }
        if (row.ok)
          row = {
            ok: true,
            downloaded,
            ...(downloaded ? { source: [...sources].join(", ") } : {}),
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
          ? `[friday] ok       ${job.id} (${done.source || "downloaded"})`
          : `[friday] ok       ${job.id} verified on disk; not downloaded again`,
      );
    else
      log(
        `[friday] NOTE     ${job.id} did not arrive (${done.error}); optional, setup goes on. Finish it with: ${CORE_REPAIR}`,
      );
    rows.push(done);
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
    diskFreeGb = (Number(stat.bavail) * Number(stat.bsize)) / GIB;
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
      `[friday] INFO     dry run: nothing was downloaded (${Math.round(set.jobs.reduce((sum, job) => sum + job.bytes, 0) / 1024 ** 2)} MB would be fetched)`,
    );
    return [];
  }
  return runCoreJobs(root, set, {
    log,
    ...(opts.net ? { net: opts.net } : {}),
    ...(opts.ollama ? { ollama: opts.ollama } : {}),
  });
}

module.exports = {
  llamaBuildNote,
  coreJobs,
  coreLines,
  runCoreJobs,
  prefetchCore,
  EMBED_MODEL,
  CORE_REPAIR,
  STT_SIZES,
  strict,
  failureReport,
  recordRowNotices,
  noticeOf,
  retryViaMirror,
  planLines,
  fastVoiceLine,
  pcFingerprint,
  writePlanRecord,
  CHAT_MODEL,
  OLLAMA_MODELS,
  prefetchPlan,
  prefetch,
  prefetchParallelism,
  ensureOllama,
  ollamaPull,
  pullMeter,
  ollamaAnswers,
  firstGguf,
  findOllama,
  startOllama,
  ollamaUp,
  detectOllama,
  ollamaServesChat,
  looksTransient,
  prefetchWithRetries,
  fetchMoonshine,
  readReach,
  orderByReach,
  moonshineReady,
  alreadyThere,
  bytesOnDisk,
  voiceDryRun,
  setupCudaVerdict,
  setupProbe,
  thisPcPlan,
  onnxruntimeInstalled,
  useLatestInstaller,
  readPlanSync,
  plainBlocked,
  voiceJobId,
  voiceModelJob,
  PLAN_JSON,
  MOONSHINE_DIR,
};

/** Does this failure look like the network dropping out for a moment, rather than a file that is wrong? */
function looksTransient(error) {
  return /offline|no such host|getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ECONNREFUSED|timed? ?out|stalled|no byte|did not finish|socket|network|TLS|503|502|504|429/i.test(
    String(error || ""),
  );
}

/**
 * Run the whole step, and when something failed only because the line dropped out (a DNS blip, a Wi-Fi
 * reconnect) wait and run it again: every piece already on disk is only verified, so a second round fetches
 * just what is missing. Three more rounds with growing waits cover a short outage without anyone typing a command.
 */
async function prefetchWithRetries(root, options = {}, { wait, rounds } = {}) {
  const env = (options && options.env) || process.env;
  const maxExtra = Number.isFinite(rounds)
    ? rounds
    : Math.max(0, Math.min(6, Math.floor(Number(env.FRIDAY_PREFETCH_RETRIES ?? 3))));
  const sleep = wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = (options && options.log) || console.log;
  let rows = await prefetch(root, options);
  for (let round = 1; round <= maxExtra; round += 1) {
    const failed = rows.filter((row) => !row.ok);
    if (!failed.length || !failed.every((row) => looksTransient(row.error))) break;
    const seconds = Math.min(90, 15 * 2 ** (round - 1));
    log(
      `[friday] INFO     ${failed.length} download(s) stopped on a network problem (${failed.map((row) => row.id).join(", ")}); trying again in ${seconds}s (round ${round + 1} of ${maxExtra + 1})`,
    );
    await sleep(seconds * 1000);
    rows = await prefetch(root, { ...options, quietPlan: true });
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
  const facts =
    typeof deps.hardwareFacts === "function" ? { hardwareFacts: deps.hardwareFacts } : {};
  const first = voiceWeights.probeHardware(facts);
  const verdict = setupCudaVerdict(env, first, deps);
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

/**
 * The measured facts of this PC (electron/hardware.cjs). When they cannot be read the answer is `{ probeFailed: true }`:
 * the plan is made as if there were no GPU (nothing GPU-only is downloaded) and the "this PC" block says the graphics
 * are unknown instead of "no GPU found".
 */
async function measureThisPc(root) {
  try {
    const hardware = electronModule.load("hardware.cjs");
    const detected = await hardware.detectHardware({ root, capabilityGraceMs: 15000 });
    return hardware.hardwareFacts(detected, { freeRamGb: os.freemem() / 1024 ** 3 });
  } catch {
    return { probeFailed: true };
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
  const facts = options.facts || (await measureThisPc(root));
  const held = options.installedModels ?? (await ollamaInstalled(options.fetchImpl || fetch)) ?? [];
  let voicePlan = null;
  const voice = {
    voiceInstallPlan: (...args) => (voicePlan = voiceWeights.voiceInstallPlan(...args)),
  };
  const deps = (installedModels) => ({
    root,
    installedModels,
    installed: {
      onnxruntime: onnxruntimeInstalled(env, { spawnSync: options.spawnSync }),
      llama: (() => {
        try {
          return llamaRuntime.installed(root) === true;
        } catch {
          return false;
        }
      })(),
    },
    exists: options.exists || fs.existsSync,
    ...(options.statfs ? { statfs: options.statfs } : {}),
    voiceProbe: options.probe || setupProbe(env, { hardwareFacts: () => facts }),
    voiceWeights: voice,
  });
  const plan = setupPlan.buildSetupPlan(facts, deps(held));
  if (facts && facts.probeFailed === true) plan.probeFailed = true;
  return {
    plan,
    voicePlan,
    facts,
    rechat: (list) => setupPlan.buildSetupPlan(facts, deps(list)).chat,
  };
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

/**
 * The same plan, read by another script (the Doctor, the Python step) as plain data: this file runs itself with `--plan
 * --json`. Returns `toJSON(plan)` or null when it could not be read (the caller then keeps its old behaviour).
 */
function readPlanSync(env = process.env, deps = {}) {
  try {
    const run = deps.spawnSync || require("node:child_process").spawnSync;
    const out = run(process.execPath, [__filename, "--plan", "--json"], {
      encoding: "utf8",
      timeout: deps.timeoutMs || 120000,
      windowsHide: true,
      shell: false,
      env,
    });
    if (!out || out.error || out.status !== 0) return null;
    for (const line of String(out.stdout || "")
      .split(/\r?\n/)
      .reverse()) {
      if (!line.startsWith(PLAN_JSON)) continue;
      const parsed = JSON.parse(line.slice(PLAN_JSON.length));
      return parsed && Array.isArray(parsed.required) ? parsed : null;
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
function voiceDryRun(root, log = console.log) {
  const plan = voiceWeights.voiceInstallPlan(root, setupProbe(process.env), {
    exists: fs.existsSync,
  });
  for (const line of plan.lines) log(line);
  log(
    `[friday] INFO     dry run: nothing was downloaded (${Math.round(plan.downloadBytes / 1024 ** 2)} MB would be fetched)`,
  );
  return plan;
}

if (require.main === module && process.argv.includes("--plan")) {
  // `--plan` prints this PC's block and downloads nothing; `--plan --json` prints the required set the Doctor reads.
  const picked = require("./friday-root.cjs").workspaceRootOrDev({ record: false });
  const json = process.argv.includes("--json");
  // Setup already printed the block ahead of Step 1 (FRIDAY_PLAN_PRINTED=1): Step 4 does not measure and print it twice.
  if (!json && String(process.env.FRIDAY_PLAN_PRINTED ?? "") === "1") process.exit(0);
  thisPcPlan(picked.root, { env: process.env }).then(
    ({ plan }) => {
      if (json)
        process.stdout.write(
          `${PLAN_JSON}${JSON.stringify({ ...setupPlan.toJSON(plan), pc: plan.pc })}\n`,
        );
      else for (const line of planLines(plan, { root: picked.root })) console.log(line);
    },
    (err) => {
      console.error(
        `[friday] INFO     this PC's plan could not be made: ${String((err && err.message) || err)}`,
      );
      process.exitCode = json ? 1 : 0;
    },
  );
} else if (require.main === module && process.argv.includes("--core")) {
  // `--core [--dry-run]`: only the optional FRIDAY Core, recall and bge-m3 job (the repair the Doctor rows name).
  const picked = require("./friday-root.cjs").workspaceRootOrDev({ record: false });
  const dry = process.argv.includes("--dry-run");
  process.env.FRIDAY_ROOT = process.env.FRIDAY_ROOT || picked.root;
  prefetchCore(picked.root, { dryRun: dry }).then(
    (rows) => {
      if (!dry) {
        recordRowNotices(rows, { root: picked.root });
        for (const line of setupNotices.summaryLines(setupNotices.readNotices(picked.root)))
          console.log(line);
      }
      process.exitCode = strict() && rows.some((row) => !row.ok) ? 1 : 0;
    },
    (err) => {
      console.error(
        `[friday] NOTE     FRIDAY Core step did not finish: ${String((err && err.message) || err)}`,
      );
      process.exitCode = strict() ? 1 : 0;
    },
  );
} else if (
  require.main === module &&
  process.argv.includes("--voice") &&
  process.argv.includes("--dry-run")
) {
  voiceDryRun(require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root);
} else if (require.main === module) {
  const fridayRoot = require("./friday-root.cjs");
  const picked = fridayRoot.workspaceRootOrDev();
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
  // A FRIDAY_PYTHON that points nowhere is dropped; the kernel virtual environment is used instead.
  require("./explicit-python.cjs").dropStalePython(process.env);
  if (!process.env.FRIDAY_PYTHON) {
    try {
      const venv = require("./python-runtime.cjs").resolveVenvPython();
      if (venv && require("node:fs").existsSync(venv)) process.env.FRIDAY_PYTHON = venv;
    } catch {
      /* Moonshine is then skipped with a note, as before */
    }
  }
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
  prefetchWithRetries(picked.root).then(
    (rows) => {
      const lines = failureReport(rows);
      // Every model that did not arrive is one NOTICE line and one entry of the notice record; strict mode adds the
      // old ACTION REQUIRED report and the exit code 1.
      recordRowNotices(rows, { root: picked.root });
      if (strict()) for (const line of lines) console.error(line);
      // Opt-in (FRIDAY_BUILD_PACKS=1, default off): the FRIDAY weight packs, one model at a time. Never fails setup.
      try {
        const packs = require("./place-build.cjs");
        for (const line of packs.packsNote(packs.buildPacks({ root: picked.root })))
          console.log(line);
      } catch (err) {
        console.error(`[friday] note     packs not built: ${String((err && err.message) || err)}`);
      }
      for (const line of setupNotices.summaryLines(setupNotices.readNotices(picked.root)))
        console.log(line);
      finish(lines.length && strict() ? 1 : 0);
    },
    (err) => {
      const why = String((err && err.message) || err);
      if (strict()) console.error(`[friday] FAIL     model step crashed: ${why}`);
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
