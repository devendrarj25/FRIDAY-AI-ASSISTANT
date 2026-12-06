#!/usr/bin/env node
/**
 * The training kit: three isolated Python environments (and the Lite kit) for fine-tuning and evaluation work.
 *
 *   node scripts/setup-training.cjs --root <FRIDAY_ROOT> [--envs brain,voice,memory] [--plan-only] [--strict]
 *   npm run setup:training
 *
 * What it is. config/training-envs.json lists the environments (friday-train-brain, -voice, -memory), each with its
 * Python, its hash lock (config/training-envs/<env>.lock.txt), the SHA-256 of that lock, an estimated size and every
 * package with its licence class and upload date. The manifest's `python` is the minor the lock was compiled for (the minor
 * scripts/python-fit.cjs answers for the kernel), and this script takes it from there: no Python minor is written in the
 * script. An environment is created under <root>/training/envs/<env> with the
 * uv the toolchain catalog already knows (`uv venv --python <the interpreter of that minor that was found>`) and filled with
 * `uv pip install --require-hashes --no-deps -r <lock>`, so nothing drifts and nothing outside the lock is installed.
 * The runtime .venv and kernel/requirements*.txt are never touched. setup-windows.ps1 runs this in step 10 on every PC (the
 * Lite kit by default, the Full kit when the PC can train); `npm run setup:training` runs it by hand and
 * FRIDAY_SETUP_TRAINING=0 turns the Full kit off.
 *
 * The pinned llama.cpp converter. Beside the envs this script puts `ggufConvert.script` of the manifest
 * (<root>/training/tools/convert_lora_to_gguf.py) on disk: downloaded with scripts/fetch-file.cjs from the pinned llama.cpp
 * tag and kept only when its SHA-256 equals `ggufConvert.scriptSha256`. A download that fails or does not match is
 * removed, recorded as a notice (repair: npm run setup:training) and never stops the run; without the file the fine-tune
 * flow says "the pinned convert_lora_to_gguf.py is not downloaded yet" and the adapter stays a candidate. The script is
 * not alone: at that tag it imports the llama.cpp `conversion/` package and `gguf-py/gguf`, so those 127 files
 * (`ggufConvert.siblings`, each with its own SHA-256) are fetched into the same folder in one pass.
 *
 * LLaMA-Factory (optional trainer). When the Full kit's friday-train-brain environment is in place, `uv pip install
 * llamafactory` (the newest stable PyPI resolves at run time, no pin) fills its OWN environment, named by
 * `trainers.backends[llamafactory].env`: its release caps transformers, peft and trl below the versions the brain lock
 * pins, so they cannot share one. It is the fifth row of the plan table and of the tally, from the same list as the others
 * (selectEnvs), with its size. A failed install is a notice (repair: npm run setup:training) and never stops the run;
 * FRIDAY_SETUP_LLAMAFACTORY=0 leaves it out.
 *
 * CUDA torch (decision G35). The hash locks of friday-train-voice and -memory hold the CPU torch, and PyPI's Windows torch
 * is CPU only. On a PC with an NVIDIA card the torch packages of those envs are reinstalled from the newest PyTorch wheel
 * index tag the driver supports (`manifest.gpuTorch`, resolved at run time with `uv pip compile`, no version pinned), and
 * LLaMA-Factory gets the same build before its own install. No card or no matching wheel: the CPU build stays (a notice).
 * friday-train-brain keeps its hash-locked cu126 build.
 *
 * Quiet, local, on the FRIDAY drive. Every uv run is `--quiet` with `UV_NO_PROGRESS=1`: the FRIDAY row of each env is the
 * progress, and a failure prints uv's own error lines. `UV_CACHE_DIR` is `<root>/cache/uv` (unless the owner set one) so
 * the cache and the environments share a volume and uv hardlinks instead of copying every package. A Python of the lock
 * minor that the PC already has (UV_PYTHON, FRIDAY's own, `uv python find`) is used before any network call; only a missing
 * one is asked for from the official source. Phase for setup-windows.ps1: `node scripts/setup-training.cjs --root <folder>`
 * prints the plan table, then one `ok|NOTE|SKIP <env>` line per env, then `training environments: N installed, N kept, N skipped`.
 *
 * Kits (R10, capability-driven). The Lite kit (`liteKit` of the manifest: jiwer, gguf, the CTranslate2 converter; llama-quantize
 * comes with the llama.cpp runner) is small, has no torch and is on every PC with 2.2 GB of free disk. Each Full-kit env is
 * judged on its own `requires`: friday-train-voice and friday-train-memory (CPU torch, no card) need 16 GB of memory and 25 GB
 * of free disk; friday-train-brain needs an NVIDIA card (6 GB or more video memory, compute capability 7.5 or newer, driver
 * 527.41 or newer) and 60 GB of free disk; the LLaMA-Factory trainer needs 12 GB of video memory and 80 GB of free disk.
 * FRIDAY_SETUP_TRAINING=0 and FRIDAY_SETUP_LLAMAFACTORY=0 are the owner's turn-off switches, FRIDAY_SETUP_TRAINING=1 forces the
 * Full kit (the floors and the CUDA 12.6 limit are waived; the brain env still needs an NVIDIA card with capability 7.5 and
 * driver 527.41). Naming envs with --envs counts as asking for them (forced).
 *
 * An env this PC does not qualify for is simply not part of its plan: no table row, no SKIP line, no skipped count. The reason
 * is a quiet record in `result.decisions` (`{id, role, reason}`), the envs it does carry are `result.chosen`
 * (`{role, pick, where, sizeBytes, note}`). Texts: `no GPU available` and `not enough disk space: needs X GB, Y GB free` (read
 * from skipReasons of electron/setup-plan.cjs when it loads, else the same words).
 * The lock file must hash to the manifest value BEFORE anything installs; a mismatch skips that env with a notice.
 *
 * Output: `[FRIDAY] ok|NOTE|SKIP <env> ...` lines; `--plan-only` prints the table (env, python, size, status) and
 * changes nothing. The exit code is 0 unless `--strict` (or FRIDAY_SETUP_STRICT=1) meets a failed or unsafe env. The run
 * is tallied as `training-envs` (scripts/verified-stamp.cjs) for the closing table of `npm run setup`.
 * Weights and datasets are never fetched here; the packages come from PyPI and the PyTorch index named in the manifest.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { formatBytes } = require("./console-table.cjs");
// The CUDA wheel-index tag rule lives in one place, shared with electron/toolchain.cjs (the on-demand PyTorch row).
const cudaTags = require("./electron-module.cjs").load("cuda-tags.cjs");
const {
  MIN_COMPUTE_CAP,
  MIN_DRIVER,
  GPU_TORCH_DEFAULTS,
  driverAtLeast,
  cudaNumber,
  cudaFromDriver,
  parseDriverCuda,
  gpuTagCandidates,
  fetchCudaTags,
} = cudaTags;
const CU126_MAX_CAP = cudaTags.CU126_MAX_CAP;

const MANIFEST_FILE = path.join(__dirname, "..", "config", "training-envs.json");
// The floors are the plan's (config/setup-thresholds.json through electron/setup-thresholds.cjs), never a second copy.
const THRESHOLDS = require("./electron-module.cjs").load("setup-thresholds.cjs").load();
const SPACE_RESERVE_BYTES = THRESHOLDS.training.diskMarginGb * 1024 ** 3;
const LITE_RESERVE_BYTES = THRESHOLDS.training.liteReserveGb * 1024 ** 3;
// "6 GB" cards report 6144 binary megabytes (or a little less once the display takes its share).
const MIN_VRAM_MB = THRESHOLDS.training.minVramMb;
const MIN_FREE_BYTES = THRESHOLDS.training.minFreeGb * 1024 ** 3;
const RAM_SLACK = THRESHOLDS.ramSlack;
const SWITCH = "FRIDAY_SETUP_TRAINING";
const TALLY_NAME = "training-envs";
// What the closing table prints before the env name of a skipped row: `Training kit friday-train-brain`.
const TALLY_ROW_PREFIX = "Training kit ";

const gb = (bytes) => formatBytes(Number(bytes));

/** `--root X --envs a,b --plan-only --strict` (and the `--k=v` spelling). Unknown flags are listed, never fatal. */
function parseArgs(argv = []) {
  const out = { root: "", envs: [], planOnly: false, strict: false, unknown: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = String(argv[i]).split(/=(.*)/s);
    const take = () => (inline !== undefined ? inline : String(argv[++i] ?? ""));
    if (flag === "--root") out.root = take();
    else if (flag === "--envs") {
      out.envs = take()
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    } else if (flag === "--plan-only") out.planOnly = true;
    else if (flag === "--strict") out.strict = true;
    else out.unknown.push(String(argv[i]));
  }
  return out;
}

/** The names asked for ("brain" or "friday-train-brain") against the manifest; `unknown` holds what matches nothing. */
function selectEnvs(manifest, wanted = []) {
  // One list for the plan table, the installs and the tally: the three Full-kit envs, the optional LLaMA-Factory trainer
  // (its own env, `kit: "trainer"`) and the Lite kit.
  const trainer = llamaFactoryEnv(manifest);
  const all = [
    ...(manifest.envs || []),
    ...(trainer ? [trainer] : []),
    ...(manifest.liteKit ? [{ ...manifest.liteKit, kit: "lite" }] : []),
  ];
  if (!wanted.length) return { envs: all, unknown: [] };
  const envs = [];
  const unknown = [];
  for (const want of wanted) {
    const full = want.startsWith("friday-train-") ? want : `friday-train-${want}`;
    const found = all.find((e) => e.name === full);
    if (found) envs.push(found);
    else unknown.push(want);
  }
  // LLaMA-Factory has always followed the brain environment: asking for brain brings it along (and the plan names it).
  if (trainer && !envs.includes(trainer) && envs.some((e) => e.name === "friday-train-brain")) {
    envs.push(trainer);
  }
  return { envs, unknown };
}

/** The plan entry of the LLaMA-Factory trainer (`trainers.backends[llamafactory]`), or null when the manifest has no install road. */
function llamaFactoryEnv(manifest) {
  const spec = llamaFactorySpec(manifest);
  return spec
    ? {
        name: spec.env,
        purpose: "LLaMA-Factory YAML-job trainer (optional, its own environment)",
        python: String(spec.install.python),
        sizeBytes: Number(spec.install.sizeBytes || 0),
        kit: "trainer",
        packages: [],
        ...(spec.install.requires ? { requires: spec.install.requires } : {}),
        spec,
      }
    : null;
}

const CONVERT_NAME = "convert_lora_to_gguf.py";
const CONVERT_URL = (tag) =>
  `https://raw.githubusercontent.com/ggml-org/llama.cpp/${tag}/${CONVERT_NAME}`;

/**
 * Put the pinned llama.cpp converter on disk. Returns { status: "kept" | "downloaded" | "failed", reason }.
 * The bytes are checked against `ggufConvert.scriptSha256` here, so a moved tag or a hijacked mirror cannot slip in; a
 * file that does not match is deleted. Never throws.
 */
function ensureConvertScript(manifest, root, deps = {}) {
  const spec = manifest?.ggufConvert;
  const want = String(spec?.scriptSha256 || "").toLowerCase();
  if (!spec?.script || !spec?.tag || !/^[0-9a-f]{64}$/.test(want)) {
    return { status: "failed", reason: "no pinned converter is configured in training-envs.json" };
  }
  const dest = path.join(root, ...String(spec.script).split("/"));
  const hashOf =
    deps.sha256File ||
    ((file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
  const exists = deps.exists || fs.existsSync;
  const exec = deps.exec || defaultExec;
  const remove = deps.remove || ((file) => fs.rmSync(file, { force: true }));
  const mkdir = deps.mkdir || fs.mkdirSync;
  try {
    if (exists(dest) && hashOf(dest) === want) {
      const kept = ensureConvertSiblings(manifest, root, {
        ...deps,
        exec,
        hashOf,
        exists,
        remove,
        mkdir,
      });
      if (kept.status === "failed") return kept;
      return { status: kept.status === "downloaded" ? "downloaded" : "kept" };
    }
    remove(dest);
    mkdir(path.dirname(dest), { recursive: true });
    const got = exec(
      `llama.cpp ${spec.tag} ${CONVERT_NAME} download`,
      [
        process.execPath,
        path.join(__dirname, "fetch-file.cjs"),
        "--url",
        CONVERT_URL(spec.tag),
        "--out",
        dest,
        "--label",
        "GGUF converter",
        "--sha256",
        want,
      ],
      { watch: [path.dirname(dest)] },
    );
    if (!got || got.error || got.status !== 0) {
      remove(dest);
      return {
        status: "failed",
        reason: `the download failed${got && got.status ? ` (exit ${got.status})` : ""}`,
      };
    }
    if (!exists(dest) || hashOf(dest) !== want) {
      remove(dest);
      return {
        status: "failed",
        reason: "the downloaded file does not match its pinned SHA-256, so it was removed",
      };
    }
    const siblings = ensureConvertSiblings(manifest, root, {
      ...deps,
      exec,
      hashOf,
      exists,
      remove,
      mkdir,
    });
    return siblings.status === "failed" ? siblings : { status: "downloaded" };
  } catch (error) {
    return { status: "failed", reason: String(error.message || error) };
  }
}

/**
 * The files convert_lora_to_gguf.py imports from beside itself. At the pinned tag that is the `conversion/` package and
 * the `gguf-py/gguf` package of llama.cpp (read from the tag's own sources: `from conversion import ...`, and a
 * `gguf-py` folder put first on sys.path unless NO_LOCAL_GGUF is set); it does not import convert_hf_to_gguf.py. Every
 * file is listed with its SHA-256 in `ggufConvert.siblings`, fetched in one pass with scripts/fetch-file.cjs --bundle
 * and kept only when it matches. Returns { status: "kept" | "downloaded" | "failed" | "none", reason }; never throws.
 */
function ensureConvertSiblings(manifest, root, deps = {}) {
  const spec = manifest?.ggufConvert;
  const files = spec?.siblings;
  if (!files || typeof files !== "object" || !Object.keys(files).length) return { status: "none" };
  const hashOf =
    deps.hashOf ||
    deps.sha256File ||
    ((file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
  const exists = deps.exists || fs.existsSync;
  const exec = deps.exec || defaultExec;
  const remove = deps.remove || ((file) => fs.rmSync(file, { force: true }));
  const mkdir = deps.mkdir || fs.mkdirSync;
  const write = deps.writeFile || fs.writeFileSync;
  const toolsDir = path.dirname(path.join(root, ...String(spec.script).split("/")));
  const bad = () =>
    Object.entries(files).filter(([rel, sha]) => {
      const file = path.join(toolsDir, ...rel.split("/"));
      try {
        return !exists(file) || hashOf(file) !== String(sha).toLowerCase();
      } catch {
        return true;
      }
    });
  try {
    if (!bad().length) return { status: "kept" };
    mkdir(toolsDir, { recursive: true });
    const list = path.join(toolsDir, ".siblings.json");
    write(list, JSON.stringify(files));
    const got = exec(
      `llama.cpp ${spec.tag} converter modules download`,
      [
        process.execPath,
        path.join(__dirname, "fetch-file.cjs"),
        "--bundle",
        list,
        "--base-url",
        `https://raw.githubusercontent.com/ggml-org/llama.cpp/${spec.tag}`,
        "--out-dir",
        toolsDir,
        "--label",
        "GGUF modules",
      ],
      { watch: [toolsDir] },
    );
    remove(list);
    const left = bad();
    if (!got || got.error || got.status !== 0 || left.length) {
      for (const [rel] of left) remove(path.join(toolsDir, ...rel.split("/")));
      return {
        status: "failed",
        reason: left.length
          ? `${left.length} converter module file(s) are missing or do not match their pinned SHA-256`
          : `the converter modules download failed (exit ${got && got.status})`,
      };
    }
    return { status: "downloaded" };
  } catch (error) {
    return { status: "failed", reason: String(error.message || error) };
  }
}

/** SHA-256 of a lock file with line endings normalised to LF, so a Windows checkout hashes like the manifest. */
function lockSha256(file, readFile = fs.readFileSync) {
  const text = String(readFile(file, "utf8")).replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** The skip words: skipReasons of electron/setup-plan.cjs when it loads, else the same text. Never throws. */
function skipTexts(deps = {}) {
  let shipped = {};
  try {
    shipped =
      deps.skipReasons || require("./electron-module.cjs").load("setup-plan.cjs").skipReasons || {};
  } catch {
    shipped = {};
  }
  return {
    noGpu: typeof shipped.noGpu === "string" ? shipped.noGpu : "no GPU available",
    lowDisk:
      typeof shipped.lowDisk === "string"
        ? shipped.lowDisk
        : "not enough disk space: needs {need} GB, {free} GB free",
  };
}

const wholeGb = (bytes) => String(Math.round((Number(bytes) / 1024 ** 3) * 10) / 10);

/** FRIDAY_SETUP_TRAINING: "0" off, "1" force, anything else the hardware decision. */
function trainingMode(env = process.env) {
  const v = String(env[SWITCH] ?? "").trim();
  return v === "0" ? "off" : v === "1" ? "force" : "auto";
}

/**
 * The guard for one environment: `{ ok: true }` or `{ ok: false, reason }`. `facts` is `{ freeBytes, gpus }` where
 * gpus are `{ name, driver, computeCap, vramTotalMb }` as electron/hardware.cjs parseNvidiaSmi returns them. `opts` is
 * `{ mode: "auto" | "force" | "off", policy, texts }`; a Lite env (`kit: "lite"`) only needs its disk.
 */
function guardEnv(env, facts = {}, opts = {}) {
  const mode = opts.mode || "auto";
  const policy = opts.policy || {};
  const texts = opts.texts || skipTexts();
  const lite = env.kit === "lite";
  // THE plan's row for this env (electron/setup-plan.cjs planTraining) is the decision: this script executes it. Only a
  // PC with no recorded plan is judged by the same floors below.
  const planned = opts.planRows?.get(String(env.name || "").replace(/^friday-train-/, ""));
  if (planned && mode !== "off")
    return planned.state === "skipped-by-plan"
      ? { ok: false, reason: String(planned.reason || "this PC's plan does not carry it") }
      : { ok: true };
  const req = env.requires && typeof env.requires === "object" ? env.requires : {};
  const gib = 1024 ** 3;
  // The disk floor of an env: its own `requires.minFreeDiskGb`, else the kit policy, and never less than its size plus a margin.
  const ownFloor =
    Number(req.minFreeDiskGb) > 0
      ? Number(req.minFreeDiskGb) * gib
      : Number(policy.minFreeDiskGb) > 0
        ? Number(policy.minFreeDiskGb) * gib
        : MIN_FREE_BYTES;
  const diskFloor = lite
    ? Number(env.sizeBytes || 0) + LITE_RESERVE_BYTES
    : mode === "force"
      ? Number(env.sizeBytes || 0) + SPACE_RESERVE_BYTES
      : Math.max(ownFloor, Number(env.sizeBytes || 0) + SPACE_RESERVE_BYTES);
  if (!lite) {
    if (mode === "off") return { ok: false, reason: `turned off (${SWITCH}=0)` };
    // Each env is judged on its own `requires`: only an env that names an NVIDIA card waits for one.
    const wantsCard = Boolean(req.gpu === "nvidia");
    if (wantsCard) {
      const floorCap = Number(req.minComputeCap || MIN_COMPUTE_CAP);
      const floorDriver = String(req.minDriver || MIN_DRIVER);
      const floorVram =
        mode === "auto" ? Number(req.minVramMb) || Number(policy.minVramMb) || MIN_VRAM_MB : 0;
      const cards = (facts.gpus || []).filter((g) => g && g.vendor === "nvidia");
      if (!cards.length) return { ok: false, reason: texts.noGpu };
      const fits = (g) =>
        Number(g.computeCap) >= floorCap &&
        driverAtLeast(g.driver, floorDriver) &&
        (floorVram === 0 || Number(g.vramTotalMb) >= floorVram);
      const good = cards.find(fits);
      if (!good) {
        const top = cards[0];
        return {
          ok: false,
          reason: `needs an NVIDIA card with ${floorVram ? `${wholeGb(floorVram * 1024 ** 2)} GB video memory, ` : ""}compute capability ${floorCap} or newer and driver ${floorDriver} or newer (found ${top.name || "a card"}, ${top.vramTotalMb ? `${wholeGb(top.vramTotalMb * 1024 ** 2)} GB, ` : ""}capability ${top.computeCap ?? "unknown"}, driver ${top.driver ?? "unknown"})`,
        };
      }
      if (
        mode === "auto" &&
        /\+cu126$/.test(String(env.torch || "")) &&
        Number(good.computeCap) >= CU126_MAX_CAP
      ) {
        return {
          ok: false,
          reason: `this card (capability ${good.computeCap}) needs the CUDA 12.8 torch build, which is not pinned yet; ${SWITCH}=1 tries the CUDA 12.6 one`,
        };
      }
    }
    // Memory: a measured shortfall leaves the env out; a figure that was not measured never does.
    const ram = Number(facts.ramGb);
    // Windows reports a little less than the nominal memory: 93% of it counts as the whole (a 16 GB PC says 15.4 to 15.9).
    if (
      mode === "auto" &&
      Number(req.minRamGb) > 0 &&
      ram > 0 &&
      ram < Number(req.minRamGb) * RAM_SLACK
    ) {
      return {
        ok: false,
        reason: `needs ${req.minRamGb} GB memory (this PC has ${Math.round(ram)} GB)`,
      };
    }
  }
  if (Number.isFinite(facts.freeBytes) && facts.freeBytes !== null && facts.freeBytes < diskFloor) {
    return {
      ok: false,
      reason: texts.lowDisk
        .replace("{need}", wholeGb(diskFloor))
        .replace("{free}", wholeGb(facts.freeBytes)),
    };
  }
  return { ok: true };
}

const envDirOf = (root, env) => path.join(root, "training", "envs", env.name);
const pythonOf = (dir, platform = process.platform) =>
  platform === "win32" ? path.join(dir, "Scripts", "python.exe") : path.join(dir, "bin", "python");

/** What is already there: the env record friday-env.json with this lock hash and a Python that exists. */
function installedState(root, env, deps = {}) {
  const exists = deps.exists || fs.existsSync;
  const readFile = deps.readFile || fs.readFileSync;
  const dir = envDirOf(root, env);
  try {
    const record = JSON.parse(readFile(path.join(dir, "friday-env.json"), "utf8"));
    return Boolean(
      record &&
      record.lockSha256 === env.lockSha256 &&
      exists(pythonOf(dir, deps.platform || process.platform)),
    );
  } catch {
    return false;
  }
}

/** A card of 6 GB or less (a "6 GB" card reports 6144 MB, or a little less once the display takes its share). */
const TIGHT_VRAM_MB = 6500;

/**
 * The note for a 6 GB card on the brain (unsloth) kit, or null: the Windows display and the desktop already use part of
 * the card, so the training headroom is smaller than the number on the box. Printed only; nothing is changed or skipped.
 * `rows` are the plan rows, `facts.gpus` as `guardEnv` reads them. Pure.
 */
function vramHeadroomNote(rows, facts = {}) {
  const planned = (Array.isArray(rows) ? rows : []).some(
    (r) => /brain/.test(String(r?.env)) && r.status !== "skipped",
  );
  const top = Math.max(
    0,
    ...(Array.isArray(facts.gpus) ? facts.gpus : []).map((g) => Number(g?.vramTotalMb) || 0),
  );
  if (!planned || top <= 0 || top > TIGHT_VRAM_MB) return null;
  return `the brain kit trains on a ${wholeGb(top * 1024 ** 2)} GB card: the display and other programs use part of the video memory, so keep other GPU programs closed while it trains and use a small model and a short sequence length (an out-of-memory stop leaves the files as they were)`;
}

/**
 * The training rows of THE plan (`training` of the recorded plan: id, state, reason), keyed by the env's short name, or
 * null when no plan is recorded (the floors above then judge the PC). `deps.plan` stands in for the record (tests).
 */
function planTrainingRows(deps = {}) {
  try {
    const plan =
      deps.plan !== undefined
        ? deps.plan
        : deps.readPlan
          ? deps.readPlan()
          : deps.facts !== undefined || deps.gpus !== undefined || deps.freeBytes !== undefined
            ? null
            : require("./prefetch-models.cjs").readPlanSync(process.env);
    if (!Array.isArray(plan?.training)) return null;
    return new Map(
      plan.training.map((row) => [String(row.name || row.id).replace(/^friday-train-/, ""), row]),
    );
  } catch {
    return null;
  }
}

/** One plan row per environment: `{ env, python, sizeBytes, status, reason }`; status is install, installed or skipped. */
function planRows(manifest, envs, root, facts, deps = {}, mode = "auto") {
  const opts = {
    mode,
    policy: manifest.kitPolicy || {},
    texts: skipTexts(deps),
    // The plan was made under the owner's switch: naming envs on the command line (force) is a different question.
    planRows: mode === trainingMode(deps.env || process.env) ? planTrainingRows(deps) : null,
  };
  const rows = [];
  for (const env of envs) {
    const base = { env: env.name, python: env.python, sizeBytes: Number(env.sizeBytes || 0) };
    if (env.kit === "trainer") {
      const plan = trainerPlan(env, rows, root, deps);
      // Its own floors (video memory, disk) apply to an env that would be installed now.
      const guard = plan.status === "install" ? guardEnv(env, facts, opts) : { ok: true };
      rows.push({
        ...base,
        ...(guard.ok ? plan : { status: "skipped", reason: guard.reason }),
      });
    } else if (installedState(root, env, deps)) {
      rows.push({ ...base, status: "installed", reason: "" });
    } else {
      const guard = guardEnv(env, facts, opts);
      rows.push(
        guard.ok
          ? { ...base, status: "install", reason: "" }
          : { ...base, status: "skipped", reason: guard.reason },
      );
    }
  }
  return rows;
}

const LLAMAFACTORY_SWITCH = "FRIDAY_SETUP_LLAMAFACTORY";

/** True when the LLaMA-Factory environment is in place: its Python and its command exist. */
function trainerInstalled(spec, root, deps = {}) {
  const platform = deps.platform || process.platform;
  const exists = deps.exists || fs.existsSync;
  const python = pythonOf(envDirOf(root, { name: spec.env }), platform);
  const cli = path.join(
    path.dirname(python),
    platform === "win32" ? `${spec.command}.exe` : spec.command,
  );
  return exists(python) && exists(cli);
}

/**
 * The plan status of the trainer env: installed when it is there, skipped when its switch is 0 or the brain env of the
 * same plan is skipped (it only follows the brain environment), else install. `rows` are the rows planned before it.
 */
function trainerPlan(env, rows, root, deps = {}) {
  if (trainerInstalled(env.spec, root, deps)) return { status: "installed", reason: "" };
  const procEnv = deps.env || process.env;
  if (String(procEnv[LLAMAFACTORY_SWITCH] ?? "").trim() === "0") {
    return { status: "skipped", reason: `turned off (${LLAMAFACTORY_SWITCH}=0)` };
  }
  const brain = rows.find((r) => r.env === "friday-train-brain");
  if (brain && brain.status === "skipped") {
    return { status: "skipped", reason: `only with friday-train-brain (${brain.reason})` };
  }
  return { status: "install", reason: "" };
}

/** The plan table as lines: env, python, size, status. Pure. */
function renderPlan(rows) {
  const head = ["env", "python", "size", "status"];
  // An env this PC does not carry is not part of its plan: no row (the decisions hold the reason).
  const body = rows
    .filter((r) => r.status !== "skipped")
    .map((r) => [
      r.env,
      r.python,
      `~${gb(r.sizeBytes)}`,
      r.status === "installed" ? "installed" : "will install",
    ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const line = (cells) =>
    cells
      .map((c, i) => c.padEnd(widths[i]))
      .join("  ")
      .trimEnd();
  return [line(head), line(widths.map((w) => "-".repeat(w))), ...body.map(line)];
}

/** The tool folders setup recorded (<FRIDAY_ROOT>/runtime/managed-path.json): where a portable tool like uv lives. */
function managedDirsOf(root, deps = {}) {
  if (Array.isArray(deps.managedDirs)) return deps.managedDirs;
  try {
    const readFile = deps.readFile || fs.readFileSync;
    const record = JSON.parse(
      readFile(path.join(String(root || ""), "runtime", "managed-path.json"), "utf8"),
    );
    return Array.isArray(record.dirs) ? record.dirs.filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * The uv the toolchain catalog installs: FRIDAY_UV, then PATH (re-read from the registry first on a real Windows run: the
 * winget that installed uv in step 3 changed the registry PATH, not this console's), then the managed tool folders of
 * runtime/managed-path.json (a portable uv is not on PATH at all), then the folders winget and uv's own installer use.
 */
function findUv(deps = {}) {
  const env = deps.env || process.env;
  const exists = deps.exists || fs.existsSync;
  const platform = deps.platform || process.platform;
  if (env.FRIDAY_UV && exists(env.FRIDAY_UV)) return env.FRIDAY_UV;
  if (platform === "win32" && !deps.env && !deps.exists) {
    try {
      require("./win-path.cjs").refreshWindowsPath();
    } catch {
      /* the PATH of this console is searched as it is */
    }
  }
  const names = platform === "win32" ? ["uv.exe"] : ["uv"];
  const sep = platform === "win32" ? ";" : ":";
  const home = env.USERPROFILE || env.HOME || "";
  const known =
    platform === "win32"
      ? [
          env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"),
          home && path.join(home, ".local", "bin"),
          home && path.join(home, ".cargo", "bin"),
        ]
      : [];
  const dirs = [
    ...String(env.PATH || env.Path || "")
      .split(sep)
      .filter(Boolean),
    ...managedDirsOf(deps.root, deps),
    ...known.filter(Boolean),
  ];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return "";
}

/** `3.14` from `3.14`, `3.14.2` or `cp314`-less text; "" when the text names no minor. */
function minorOf(text) {
  const m = /^(\d+)\.(\d+)/.exec(String(text ?? "").trim());
  return m ? `${m[1]}.${m[2]}` : "";
}

/**
 * The Python minor the locks of this checkout were compiled for: the `python` field of the Lite kit in the manifest
 * (`deps.manifestFile` in tests). Every env of one manifest shares it unless a cap entry holds one back.
 */
function lockMinor(deps = {}) {
  if (deps.minor) return minorOf(deps.minor);
  try {
    const manifest = JSON.parse(
      (deps.readFile || fs.readFileSync)(deps.manifestFile || MANIFEST_FILE, "utf8"),
    );
    return minorOf(manifest.liteKit?.python || manifest.envs?.[0]?.python);
  } catch {
    return "";
  }
}

/** The folder of a standalone Python of another minor than FRIDAY's own, beside it: `FRIDAY_Python314` for 3.14. */
const folderFor = (minor) => `FRIDAY_Python${String(minor).replace(".", "")}`;

/** The pinned standalone CPython of the app's bootstrap as resolved for this run for one minor, or null. */
function pinnedPythonSpec(deps = {}, minor = "") {
  if (deps.specs && minor && deps.specs[minor] !== undefined) return deps.specs[minor];
  return deps.spec !== undefined ? deps.spec : null;
}

/** The FRIDAY folder when no `--root` is named: the one the other scripts use. Empty when it cannot be found. */
function defaultRoot(deps = {}) {
  try {
    return (deps.defaultRoot || (() => require("./friday-root.cjs").workspaceRootOrDev().root))();
  } catch {
    return "";
  }
}

/**
 * The standalone CPython of one minor (`deps.minor`, default the manifest's) the pin resolver names today, for the
 * training kit (its locks hold wheels of that one minor, so only that minor is asked for): the newest release of it from
 * the official source, its address and its official digest. `{ spec, notice }`: `spec` is null with a notice that says why
 * when nothing could be resolved or the source published no digest. Never throws.
 */
async function resolvePinnedPython(rootDir, deps = {}) {
  const minor = lockMinor(deps);
  try {
    const boot = deps.boot || require("./electron-module.cjs").load("python-bootstrap.cjs");
    const plan = await boot.resolveStandalone({
      root: rootDir,
      runtimeDir: path.join(rootDir, "runtime"),
      policy: { ...boot.loadPolicy(), pythonPrefer: [minor] },
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    const spec = plan && plan.spec;
    if (!spec) {
      return {
        spec: null,
        notice: `no standalone Python ${minor} was resolved (${(plan && (plan.reason || plan.notice)) || "the source gave none"})`,
      };
    }
    if (!/^[a-f0-9]{64}$/i.test(String(spec.sha256 || ""))) {
      return {
        spec: null,
        notice: `the standalone Python ${spec.version} was not downloaded: its source published no digest`,
      };
    }
    return { spec, notice: plan.notice || null };
  } catch (error) {
    return {
      spec: null,
      notice: `no standalone Python ${minor} was resolved (${String((error && error.message) || error).slice(0, 120)})`,
    };
  }
}

/**
 * The pinned standalone Python (GitHub API, official digest) for the lock minors that have NO local interpreter, as
 * `{ <minor>: spec }`. A minor that UV_PYTHON, FRIDAY's own Python or `uv python find` (any installed patch, no download)
 * already answers is not asked for at all: no network call for a Python the PC has (G34). `deps.findPython` and
 * `deps.resolve` replace the two lookups in tests.
 */
async function resolveMissingPythons(rootDir, minors, deps = {}) {
  const find =
    deps.findPython || ((minor) => findPython(rootDir, { minor, uv: deps.uv, platform: "win32" }));
  const resolve = deps.resolve || ((minor) => resolvePinnedPython(rootDir, { minor }));
  const specs = {};
  for (const minor of minors) {
    if (find(minor)) continue;
    const got = await resolve(minor);
    if (got.notice && deps.log) deps.log(`NOTE ${got.notice}`);
    if (got.spec) specs[minor] = got.spec;
  }
  return specs;
}

/** The minor of FRIDAY's own standalone; "" when no stamp is recorded (then the lock minor is fetched beside it). */
function standaloneMinor(rootDir, deps = {}) {
  if (deps.standaloneMinor !== undefined) return deps.standaloneMinor;
  try {
    const boot = require("./electron-module.cjs").load("python-bootstrap.cjs");
    return boot.installedMinor({ root: rootDir, runtimeDir: path.join(rootDir, "runtime") }) || "";
  } catch {
    return "";
  }
}

/**
 * A Python of the lock minor (`deps.minor`, default the manifest's) for the training envs: `{ path, via }`, or null.
 * Looked for in this order: UV_PYTHON (the owner's own choice), FRIDAY's standalone Python (<root>/runtime/FRIDAY_Python)
 * when it is that minor, uv's own search of the minor (the registry and PATH, never a download: any patch counts), and
 * last the pinned FRIDAY Python of that minor, downloaded with its SHA-256 and unpacked beside the other runtimes
 * (Windows only). The locks hold wheels of one minor, so any patch of it serves; asking uv for an exact patch failed on
 * every PC that had another one.
 */
function findPython(rootDir, deps = {}) {
  const minor = lockMinor(deps);
  const env = deps.env || process.env;
  const exists = deps.exists || fs.existsSync;
  const platform = deps.platform || process.platform;
  const own = String(env.UV_PYTHON || "").trim();
  if (own && exists(own)) return { path: own, via: "UV_PYTHON" };
  // The app's standalone Python follows the newest fitting minor; the training locks need their own minor, so another one
  // is left alone and the lock minor is kept beside it.
  const folder = standaloneMinor(rootDir, deps) === minor ? "FRIDAY_Python" : folderFor(minor);
  const standalone = path.join(rootDir, "runtime", folder, "python", "python.exe");
  if (exists(standalone)) return { path: standalone, via: "FRIDAY Python" };
  const uv = deps.uv || "";
  if (uv) {
    const run =
      deps.run ||
      ((cmd, args) =>
        spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, timeout: 30000 }));
    try {
      const r = run(uv, ["python", "find", "--no-python-downloads", "--no-config", minor]);
      const line = String((r && r.stdout) || "")
        .split(/\r?\n/)
        .map((text) => text.trim())
        .find(Boolean);
      if (r && r.status === 0 && line) return { path: line, via: `uv python find ${minor}` };
    } catch {
      /* uv could not answer: the pinned runtime is next */
    }
  }
  const spec = platform === "win32" ? pinnedPythonSpec(deps, minor) : null;
  const exec = deps.exec;
  if (!spec || typeof exec !== "function") {
    if (platform === "win32" && typeof deps.log === "function")
      deps.log(
        `NOTE no standalone Python ${minor} was fetched: the pin resolver gave no release for it`,
      );
    return null;
  }
  const mkdir = deps.mkdir || fs.mkdirSync;
  const downloads = path.join(rootDir, "runtime", "downloads");
  const file = path.join(downloads, spec.file);
  const dest = path.join(rootDir, "runtime", folder);
  try {
    mkdir(downloads, { recursive: true });
    mkdir(dest, { recursive: true });
    const fetched = exec(
      `FRIDAY Python ${spec.version} download`,
      [
        process.execPath,
        path.join(__dirname, "fetch-file.cjs"),
        "--url",
        spec.url,
        "--out",
        file,
        "--label",
        `FRIDAY Python ${spec.version}`,
        "--sha256",
        spec.sha256,
      ],
      { watch: [downloads] },
    );
    if (!fetched || fetched.error || fetched.status !== 0) return null;
    const unpacked = exec(
      `FRIDAY Python ${spec.version} unpack`,
      ["tar", "-xzf", file, "-C", dest],
      {
        watch: [dest],
      },
    );
    if (!unpacked || unpacked.error || unpacked.status !== 0) return null;
  } catch {
    return null;
  }
  return exists(standalone)
    ? { path: standalone, via: `FRIDAY Python ${spec.version} (downloaded)` }
    : null;
}

/** The bytes of every file under `dir` (what an install really put on disk); 0 when it cannot be read. Never throws. */
function dirBytes(dir, deps = {}) {
  const readdir = deps.readdir || ((d) => fs.readdirSync(d, { withFileTypes: true }));
  const stat = deps.stat || ((f) => fs.statSync(f));
  let total = 0;
  const walk = (d) => {
    let entries = [];
    try {
      entries = readdir(d);
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = path.join(d, entry.name);
      try {
        if (entry.isDirectory()) walk(file);
        else total += Number(stat(file).size) || 0;
      } catch {
        /* a file that vanished or cannot be read counts 0 */
      }
    }
  };
  walk(dir);
  return total;
}

/** The NVIDIA cards (as parseNvidiaSmi shapes them) and driver CUDA of this run's PC record, or null without one. */
function recordedNvidia(deps = {}) {
  try {
    const env = deps.env || process.env;
    const root = deps.root || env.FRIDAY_ROOT || "";
    const models = require("./prefetch-models.cjs");
    const record = models.readPcRecord(root, env);
    if (!record) return null;
    // A record whose NVIDIA probe answered "no card" is final: no cards, and nvidia-smi is not asked.
    if (record.facts.nvidia?.present === false && record.groups?.nvidia?.status !== "failed")
      return [];
    return (record.facts.gpus || [])
      .filter((g) => g.vendor === "nvidia" && g.vramSource === "nvidia-smi")
      .map((g) => ({
        vendor: "nvidia",
        name: g.name,
        vramTotalMb: g.vramGb ? Math.round(g.vramGb * 1024) : null,
        vramKnown: Boolean(g.vramGb),
        vramUsedMb: null,
        vramSource: "nvidia-smi",
        driver: g.driver,
        utilizationPercent: null,
        temperatureC: null,
        computeCap: g.computeCap,
      }));
  } catch {
    return null;
  }
}

/** nvidia-smi through electron/hardware.cjs's own parser; [] when there is no card or no tool. Never throws. */
function readGpus(deps = {}) {
  try {
    // The cards this run's PC record already measured (a matching fingerprint) answer it; nvidia-smi runs only without one.
    if (!deps.spawn) {
      const recorded = recordedNvidia(deps);
      if (recorded) return recorded.map((g) => ({ ...g }));
    }
    const run = deps.spawn || spawnSync;
    const r = run(
      "nvidia-smi",
      [
        "--query-gpu=name,memory.total,memory.used,driver_version,utilization.gpu,temperature.gpu,compute_cap",
        "--format=csv,noheader,nounits",
      ],
      { encoding: "utf8", timeout: 8000, windowsHide: true },
    );
    if (!r || r.status !== 0) return [];
    return require("./electron-module.cjs").load("hardware.cjs").parseNvidiaSmi(r.stdout);
  } catch {
    return [];
  }
}

/** Free bytes on the drive of `dir` (nearest existing parent); null when unreadable. */
function freeBytes(dir, deps = {}) {
  const exists = deps.exists || fs.existsSync;
  const statfs = deps.statfs || fs.statfsSync;
  try {
    let at = path.resolve(dir);
    while (at && !exists(at) && path.dirname(at) !== at) at = path.dirname(at);
    const st = statfs(at);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

/**
 * The uv commands of one install: create the venv on the Python of the lock minor that findPython found (an absolute path;
 * without one the manifest's `python` minor; uv never downloads a second one, so no unpinned interpreter source exists), then the
 * hashed, binary-only install.
 *
 * `--index-strategy unsafe-best-match` is acceptable here because every file in the lock is pinned by hash
 * (`--require-hashes`): uv may look at all indexes for a version, but a file whose hash is not in the lock is refused,
 * so a look-alike package on another index cannot be installed. `--only-binary :all:` keeps a source
 * distribution (and its build script) from ever running (uv refuses `--no-build` beside it, so it is not passed); `--no-config` ignores any uv.toml on the PC.
 */
function uvCommands(uv, env, dir, lockFile, platform = process.platform, interpreter = "") {
  const python = pythonOf(dir, platform);
  const indexArgs = [
    ...(env.indexUrl || []).flatMap((u) => ["--index-url", u]),
    ...(env.extraIndexUrls || []).flatMap((u) => ["--extra-index-url", u]),
  ];
  return [
    {
      label: `${env.name} venv`,
      args: [
        uv,
        "venv",
        "--quiet",
        "--no-config",
        "--python",
        // The interpreter that was found (an absolute path), else the manifest's own version request.
        String(interpreter || env.python),
        "--no-python-downloads",
        "--allow-existing",
        dir,
      ],
    },
    {
      label: `${env.name} packages`,
      args: [
        uv,
        "pip",
        "install",
        "--quiet",
        "--no-config",
        "--python",
        python,
        "--require-hashes",
        "--no-deps",
        "--only-binary",
        ":all:",
        "--index-strategy",
        "unsafe-best-match",
        ...indexArgs,
        "-r",
        lockFile,
      ],
    },
  ];
}

/**
 * CUDA torch for the envs that can use the GPU (decision G35). The hash locks of friday-train-voice and -memory hold the
 * CPU build of torch (PyPI's Windows wheel is CPU only, so an unpinned install gets it too); on a PC with an NVIDIA card
 * this script puts the CUDA build over it after the locked install, and LLaMA-Factory gets it before its own install.
 * Nothing is pinned: the CUDA generation is the newest PyTorch wheel index (`https://download.pytorch.org/whl/cuNNN`)
 * that the driver supports (the `CUDA Version` nvidia-smi prints, else a driver table) and that really holds a torch
 * wheel for the env's Python and platform (`uv pip compile` resolves it without installing anything); the torch version is
 * the newest on that index. friday-train-brain keeps its hash-locked cu126 build. When no CUDA build resolves, the CPU build
 * stays (a notice, never a failure of the kit).
 */
const GPU_TORCH_NOTICE = (env) => `tool:training-gpu-torch-${env}`;

/** The `gpuTorch` policy of the manifest over the defaults. */
function gpuTorchPolicy(manifest) {
  return { ...GPU_TORCH_DEFAULTS, ...((manifest && manifest.gpuTorch) || {}) };
}

/** The CUDA version nvidia-smi reports for the driver; "" when there is no card or no tool. Never throws. */
function readDriverCuda(deps = {}) {
  try {
    if (!deps.spawn) {
      const env = deps.env || process.env;
      const record = require("./prefetch-models.cjs").readPcRecord(
        deps.root || env.FRIDAY_ROOT || "",
        env,
      );
      if (record?.facts?.cudaDriverVersion) return String(record.facts.cudaDriverVersion);
      // A record whose NVIDIA probe answered "no card" is final: there is no driver CUDA to ask for.
      if (record?.facts?.nvidia?.present === false && record.groups?.nvidia?.status !== "failed")
        return "";
    }
    const r = (deps.spawn || spawnSync)("nvidia-smi", [], {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
    });
    return r && r.status === 0 ? parseDriverCuda(r.stdout) : "";
  } catch {
    return "";
  }
}

/** The first NVIDIA card whose driver the kit supports (the card torch would run on), or null. */
function torchCard(gpus = []) {
  return (
    (gpus || []).find(
      (g) => g && g.vendor === "nvidia" && g.driver && driverAtLeast(g.driver, MIN_DRIVER),
    ) || null
  );
}

/** `windows` or `linux` for `uv pip compile --python-platform`; "" elsewhere (no NVIDIA torch build to plan for). */
const uvPlatformOf = (platform) =>
  platform === "win32" ? "windows" : platform === "linux" ? "linux" : "";

/**
 * The index arguments of a CUDA torch install: the tag's index first (`--index`, so uv takes torch from it, not from
 * PyPI's CPU build) and PyPI as the default index for everything else.
 */
function torchIndexArgs(tag, policy = GPU_TORCH_DEFAULTS) {
  return ["--index", `${policy.indexBase}/${tag}`, "--default-index", policy.defaultIndex];
}

/**
 * Does the index of `tag` hold a CUDA torch for this Python and platform? `uv pip compile` resolves the packages and
 * installs nothing; the answer must name `torch==<version>+<tag>`. `run(args, input)` returns `{ status, stdout }`.
 * Returns `{ ok, version }`.
 */
function probeTorchTag({ uv, minor, platform, tag, packages, policy, run }) {
  const uvPlatform = uvPlatformOf(platform);
  if (!uvPlatform || !minor) return { ok: false };
  const args = [
    uv,
    "pip",
    "compile",
    "--no-config",
    "--quiet",
    "--python-version",
    minor,
    "--python-platform",
    uvPlatform,
    "--only-binary",
    ":all:",
    ...torchIndexArgs(tag, policy),
    "--no-header",
    "-",
  ];
  try {
    const r = run(args, `${packages.join("\n")}\n`);
    const m = new RegExp(`^torch==([^\\s]+\\+${tag})\\s*$`, "m").exec(
      String((r && r.stdout) || ""),
    );
    return r && r.status === 0 && m ? { ok: true, version: m[1] } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * The CUDA tag for one Python minor and package set: `{ tag, version }`, `{ none: true }` when this PC has no card to
 * plan for, or `{ reason }` when a card is there and no index holds a build for it. The probes run newest first.
 */
function resolveTorchTag(ctx, minor, packages) {
  const { card, policy, uv, platform, run } = ctx;
  if (!card || !uv || typeof run !== "function") return { none: true };
  const cuda = ctx.driverCuda || cudaFromDriver(card.driver, policy.driverCuda);
  const tags = gpuTagCandidates({
    cuda,
    cap: Number(card.computeCap),
    available: ctx.available,
    policy,
  });
  if (!tags.length) {
    return {
      reason: `no CUDA torch build fits driver ${card.driver}${cuda ? ` (CUDA ${cuda})` : ""} and capability ${card.computeCap ?? "unknown"}`,
    };
  }
  for (const tag of tags) {
    const probe = probeTorchTag({ uv, minor, platform, tag, packages, policy, run });
    if (probe.ok) return { tag, version: probe.version };
  }
  return { reason: `no CUDA torch wheel for Python ${minor} on ${tags.join(", ")}` };
}

/** The torch family packages (`torch`, `torchvision`, ...) a lock file pins, in the policy's order. */
function torchPackagesOf(lockText, names = GPU_TORCH_DEFAULTS.packages) {
  return names.filter((n) => new RegExp(`^${n}==`, "m").test(String(lockText || "")));
}

/**
 * The uv command that swaps a locked CPU torch for the CUDA build of `tag`: reinstalls just the torch packages of the
 * lock from the tag's index (uv resolves a matching torch and torchvision pair) and leaves every other package alone.
 * `fresh` (an empty environment) leaves the reinstall flags out.
 */
function torchOverlayArgs(uv, python, tag, packages, policy = GPU_TORCH_DEFAULTS, fresh = false) {
  return [
    uv,
    "pip",
    "install",
    "--quiet",
    "--no-config",
    "--python",
    python,
    "--only-binary",
    ":all:",
    ...(fresh ? [] : packages.flatMap((p) => ["--reinstall-package", p])),
    ...torchIndexArgs(tag, policy),
    ...packages,
  ];
}

/** The default probe runner: `uv` with the packages on stdin, output captured, never shown. */
function defaultProbe(root) {
  return (args, input) => {
    const [cmd, ...rest] = args;
    return spawnSync(cmd, rest, {
      input,
      encoding: "utf8",
      timeout: 180000,
      windowsHide: true,
      env: uvRunEnv(root),
    });
  };
}

const LLAMAFACTORY_ID = "llamafactory";
const LLAMAFACTORY_NOTICE = "tool:training-llamafactory";

/** The `llamafactory` backend of the manifest when it carries an install road, else null. */
function llamaFactorySpec(manifest) {
  const list = Array.isArray(manifest?.trainers?.backends) ? manifest.trainers.backends : [];
  const found = list.find((b) => b && b.id === LLAMAFACTORY_ID && b.install && b.env);
  return found || null;
}

/**
 * Put LLaMA-Factory in its own environment (`trainers.backends[llamafactory].env`) with the uv of the toolchain:
 * `uv venv`, the CUDA torch (when `deps.gpuTorch` names a tag: see torchOverlayArgs), then `uv pip install llamafactory`, the
 * newest stable PyPI resolves at run time. It is NOT put into friday-train-brain: its release caps transformers, peft, trl,
 * accelerate and datasets below what that hash lock pins, so the two cannot share one site-packages. Because the
 * requirement floats it cannot be hash-locked; the install is binary-only (`--only-binary :all:`, no sdist build script
 * ever runs) and ignores any uv.toml on the PC. It comes from PyPI alone: a PyTorch index as the first index made uv fall
 * back to llamafactory 0.8.2 (that index holds an old `requests`), and as an extra index PyPI's CPU torch won. The torch
 * the venv already holds satisfies llamafactory's own `torch` requirement, so the CUDA build stays.
 * Returns { status: "kept" | "installed" | "failed", reason }; never throws.
 */
function ensureLlamaFactory(spec, root, deps = {}) {
  const platform = deps.platform || process.platform;
  const exists = deps.exists || fs.existsSync;
  const exec = deps.exec || defaultExec;
  const mkdir = deps.mkdir || fs.mkdirSync;
  const writeFile = deps.writeFile || fs.writeFileSync;
  const install = spec.install;
  const dir = envDirOf(root, { name: spec.env });
  const python = pythonOf(dir, platform);
  const cli = path.join(
    path.dirname(python),
    platform === "win32" ? `${spec.command}.exe` : spec.command,
  );
  try {
    if (exists(python) && exists(cli)) return { status: "kept" };
    if (!deps.uv) {
      return {
        status: "failed",
        reason:
          "uv was not found; install it from the Install Manager (uv) or run: winget install astral-sh.uv",
      };
    }
    mkdir(path.dirname(dir), { recursive: true });
    const steps = [
      {
        label: `${spec.env} venv`,
        args: [
          deps.uv,
          "venv",
          "--quiet",
          "--no-config",
          "--python",
          String(deps.interpreter || install.python),
          "--no-python-downloads",
          "--allow-existing",
          dir,
        ],
      },
      ...(deps.gpuTorch && deps.gpuTorch.tag
        ? [
            {
              label: `${spec.env} torch ${deps.gpuTorch.tag}`,
              args: torchOverlayArgs(
                deps.uv,
                python,
                deps.gpuTorch.tag,
                ["torch"],
                deps.gpuTorch.policy,
                true,
              ),
            },
          ]
        : []),
      {
        label: `${spec.env} llamafactory`,
        args: [
          deps.uv,
          "pip",
          "install",
          "--quiet",
          "--no-config",
          "--python",
          python,
          "--only-binary",
          ":all:",
          String(install.requirement),
        ],
      },
    ];
    for (const step of steps) {
      const r = exec(step.label, step.args, { watch: [dir], env: deps.uvEnv });
      if (!r || r.error || r.status !== 0) {
        return {
          status: "failed",
          reason: `${step.label} failed${r && r.status !== undefined && r.status !== null ? ` (exit ${r.status})` : ""}`,
        };
      }
    }
    if (!exists(cli)) {
      return { status: "failed", reason: `the install finished without ${spec.command}` };
    }
    writeFile(
      path.join(dir, "friday-env.json"),
      `${JSON.stringify({ name: spec.env, requirement: install.requirement, ...(deps.gpuTorch && deps.gpuTorch.tag ? { gpuTorch: { tag: deps.gpuTorch.tag } } : {}), installedAt: new Date((deps.now || Date.now)()).toISOString() }, null, 2)}\n`,
    );
    return { status: "installed" };
  } catch (error) {
    return { status: "failed", reason: String(error.message || error) };
  }
}

/** The environment variables that would send uv to another index or Python source than the manifest names. */
const UV_REDIRECTS =
  /^(UV_INDEX(_.*)?|UV_DEFAULT_INDEX|UV_EXTRA_INDEX_URL|UV_PYTHON_INSTALL_MIRROR)$/i;

/** The child environment of uv: this one without the index and Python-mirror redirects (names are case-blind on Windows). */
function uvChildEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !UV_REDIRECTS.test(key)));
}

/**
 * The environment every uv run of this script gets: the child environment without index redirects, `UV_NO_PROGRESS=1`,
 * and `UV_CACHE_DIR` on the FRIDAY drive (`<root>/cache/uv`) unless the owner set one. The cache has to sit on the same
 * volume as the environments (`<root>/training/envs`) for uv to hardlink; with the cache on C: and the environments on D:
 * every package was copied in full ("Failed to hardlink files; falling back to full copy") and a 7 GB kit took 14 GB.
 */
function uvRunEnv(root, env = process.env) {
  // FRIDAY_TRAIN_CORES (the one thread rule's training budget) sizes uv's builds and the maths libraries; an own value wins.
  const out = {
    ...require("./core-env.cjs").trainCoresEnv(env),
    ...uvChildEnv(env),
    UV_NO_PROGRESS: "1",
  };
  const own = Object.keys(out).some(
    (k) => k.toUpperCase() === "UV_CACHE_DIR" && String(out[k]).trim(),
  );
  if (!own && root) out.UV_CACHE_DIR = path.join(root, "cache", "uv");
  return out;
}

/** The default command runner: the live activity line on a console, plain output elsewhere. `env` is the child environment. */
function defaultExec(label, args, { watch = [], env } = {}) {
  const { withActivityCommand } = require("./with-activity.cjs");
  const [cmd, ...rest] = args;
  return withActivityCommand(
    label,
    watch,
    cmd,
    rest,
    { env: env || uvChildEnv() },
    { summary: true },
  );
}

/**
 * The whole run. `deps` injects everything that touches the PC (tests): exec, uv, gpus, freeBytes, now, log, tally,
 * readFile, writeFile, mkdir, exists, platform, manifestFile, repoRoot. Returns `{ code, rows, results }`.
 */
function main(argv = process.argv.slice(2), deps = {}) {
  const log = deps.log || ((m) => console.log(`[FRIDAY] ${m}`));
  const out = deps.out || ((m) => console.log(m));
  const args = parseArgs(argv);
  const platform = deps.platform || process.platform;
  const readFile = deps.readFile || fs.readFileSync;
  const strict = args.strict || (deps.env || process.env).FRIDAY_SETUP_STRICT === "1";
  const repoRoot = deps.repoRoot || path.join(__dirname, "..");
  // `decisions` is the quiet record of what this PC does not carry (`{id, role, reason}`), `chosen` what it does
  // (`{role, pick, where, sizeBytes, note}`); neither is printed.
  const result = { code: 0, rows: [], results: [], decisions: [], chosen: [] };

  let manifest;
  try {
    manifest = JSON.parse(readFile(deps.manifestFile || MANIFEST_FILE, "utf8"));
  } catch (error) {
    log(`NOTE training environments: config/training-envs.json cannot be read (${error.message})`);
    result.code = strict ? 1 : 0;
    return result;
  }
  for (const u of args.unknown) log(`NOTE unknown option ${u} ignored`);
  const { envs, unknown } = selectEnvs(manifest, args.envs);
  for (const u of unknown) log(`NOTE unknown training environment "${u}" ignored`);
  // `npm run setup:training` and Doctor name no folder: the FRIDAY folder is the one the other scripts use.
  if (!args.root) args.root = defaultRoot(deps);
  if (!args.root) {
    log("NOTE training environments: --root <FRIDAY folder> is required");
    result.code = strict ? 1 : 0;
    return result;
  }
  const root = path.resolve(args.root);
  const facts = {
    freeBytes: deps.freeBytes !== undefined ? deps.freeBytes : freeBytes(root, deps),
    ramGb: deps.ramGb !== undefined ? deps.ramGb : (deps.totalmem || os.totalmem)() / 1024 ** 3,
    gpus:
      deps.gpus !== undefined
        ? deps.gpus
        : envs.some((e) => e.kit !== "lite")
          ? readGpus(deps)
          : [],
  };
  // Naming envs is asking for them; otherwise FRIDAY_SETUP_TRAINING (0 off, 1 force, unset by hardware) decides.
  const mode = args.envs.length ? "force" : trainingMode(deps.env || process.env);
  const rows = planRows(manifest, envs, root, facts, deps, mode);
  result.rows = rows;
  for (const row of rows) {
    if (row.status === "skipped")
      result.decisions.push({ id: row.env, role: "training-kit", reason: row.reason });
    else
      result.chosen.push({
        role: "training-kit",
        pick: row.env,
        where: envDirOf(root, { name: row.env }),
        sizeBytes: row.sizeBytes,
        note: row.status === "installed" ? "already in place" : "planned",
      });
  }
  for (const line of renderPlan(rows)) out(line);
  // The 6 GB headroom advice is a quiet decision, never a printed note.
  const vramNote = vramHeadroomNote(rows, facts);
  if (vramNote)
    result.decisions.push({ id: "friday-train-brain", role: "training-kit", reason: vramNote });
  if (args.planOnly) {
    log(
      `plan only: nothing was installed (${rows.filter((r) => r.status !== "skipped").length} environment(s))`,
    );
    return result;
  }

  const now = deps.now || Date.now;
  const exec = deps.exec || defaultExec;
  const writeFile = deps.writeFile || fs.writeFileSync;
  const mkdir = deps.mkdir || fs.mkdirSync;
  const counts = { installed: 0, kept: 0, skipped: 0, bytes: 0 };
  const skippedRows = [];
  let failed = 0;
  const began = now();
  const skip = (env, reason, kind = "SKIP") => {
    if (kind === "SKIP") {
      // Not part of this PC's plan (its floors, or the owner's switch): no line, no count, no row; the decision holds it.
      result.results.push({ env: env.name, status: "skipped", reason });
      return;
    }
    counts.skipped += 1;
    // The closing table of `npm run setup` names the row by the kit, not the bare env: "Training kit friday-train-brain".
    skippedRows.push({ item: `${TALLY_ROW_PREFIX}${env.name}`, reason });
    log(`${kind} ${env.name}: ${reason}`);
    result.results.push({ env: env.name, status: "skipped", reason });
  };
  const uv = deps.uv !== undefined ? deps.uv : findUv({ ...deps, root });
  // Every uv run: quiet (the FRIDAY row of the env is the progress), no progress bars, its cache on the FRIDAY drive.
  const uvEnv = uvRunEnv(root, deps.env || process.env);
  const runUv = (label, stepArgs, dir) => exec(label, stepArgs, { watch: [dir], env: uvEnv });
  // CUDA torch: planned only on a real run (an injected `exec` without a `probe` keeps the CPU locks, like the Python lookup).
  const policy = gpuTorchPolicy(manifest);
  const probe = deps.probe || (deps.exec ? null : defaultProbe(root));
  const card = probe ? torchCard(facts.gpus) : null;
  const torchTags = new Map();
  let driverCuda;
  const torchTagFor = (minor, packages) => {
    const key = `${minor}|${packages.join(",")}`;
    if (!torchTags.has(key)) {
      if (card && driverCuda === undefined) {
        driverCuda = deps.driverCuda !== undefined ? deps.driverCuda : readDriverCuda(deps);
      }
      torchTags.set(
        key,
        resolveTorchTag(
          {
            card,
            policy,
            uv,
            platform,
            run: probe,
            driverCuda,
            available: deps.cudaTags,
          },
          minor,
          packages,
        ),
      );
    }
    return torchTags.get(key);
  };
  // A failed env is a recorded notice (FRIDAY > Install Manager and the closing table), never a silent skip; a planned skip
  // (no card, too little disk, switched off) is not. The ids differ from the one setup-windows.ps1 owns for the whole kit.
  const noticeId = (env) => `tool:training-${env.name}`;
  const record =
    deps.notice ||
    ((entry) => {
      try {
        require("./setup-notices.cjs").recordNotice(entry, { root, print: false });
      } catch {
        /* the NOTE line above is the record then */
      }
    });
  const clear =
    deps.clearNotice ||
    ((id) => {
      try {
        require("./setup-notices.cjs").clearNotice(id, { root });
      } catch {
        /* nothing recorded, nothing to clear */
      }
    });
  const fail = (env, reason) => {
    failed += 1;
    skip(env, reason, "NOTE");
    record({
      id: noticeId(env),
      kind: "tool",
      stage: 10,
      label: `Training kit ${env.name}`,
      reason: String(reason).slice(0, 280),
      repair: "npm run setup:training",
    });
  };
  // The Python of each lock minor of this run: looked up once per minor, on the first env that really installs. An injected
  // `exec` without a `findPython` (the older tests) keeps the manifest's own version request.
  const pythons = new Map();
  const interpreterFor = (minor) => {
    if (pythons.has(minor)) return pythons.get(minor);
    const find =
      deps.findPython ||
      (deps.exec
        ? null
        : (dir, wanted) =>
            findPython(dir, { ...deps, minor: wanted, uv, exec: defaultExec, platform, log }));
    const python = find ? find(root, minor) : "";
    pythons.set(minor, python);
    if (python) log(`ok Python ${minor} for the training kit: ${python.path} (${python.via})`);
    return python;
  };

  // LLaMA-Factory, the optional YAML-job trainer, is the fifth row of the plan: its own environment, only where the Full
  // kit's brain environment is, never a reason to fail the run. FRIDAY_SETUP_LLAMAFACTORY=0 leaves it out.
  const runTrainer = (env, row) => {
    const spec = env.spec;
    const label = `${TALLY_ROW_PREFIX}${spec.env}`;
    if (row.status === "skipped") {
      skip(env, row.reason);
      return;
    }
    if (row.status === "installed") {
      // Already there: a CPU torch from an earlier run is swapped for the CUDA build when this PC has a card for it.
      ensureGpuTorch(env, envDirOf(root, env));
      counts.kept += 1;
      clear(LLAMAFACTORY_NOTICE);
      log(`ok ${spec.env}: already installed`);
      result.results.push({ env: spec.env, status: "kept" });
      return;
    }
    const brain = result.results.find((x) => x.env === "friday-train-brain");
    if (brain && brain.status !== "installed" && brain.status !== "kept") {
      skip(env, "only with friday-train-brain, which was not installed");
      return;
    }
    const interpreter = interpreterFor(minorOf(spec.install.python));
    const pick = torchTagFor(minorOf(spec.install.python), ["torch"]);
    if (pick.reason) gpuNotice(env, pick.reason, "PyPI's torch is used");
    const lf = ensureLlamaFactory(spec, root, {
      ...deps,
      exec,
      uv,
      platform,
      uvEnv,
      interpreter: interpreter ? interpreter.path : "",
      gpuTorch: pick.tag ? { tag: pick.tag, policy } : null,
    });
    if (lf.status === "failed") {
      counts.skipped += 1;
      skippedRows.push({ item: label, reason: lf.reason });
      log(
        `NOTE ${spec.env}: ${lf.reason}; the optional LLaMA-Factory trainer stays unavailable, run setup:training again`,
      );
      record({
        id: LLAMAFACTORY_NOTICE,
        kind: "tool",
        stage: 10,
        label,
        reason: String(lf.reason).slice(0, 280),
        repair: "npm run setup:training",
      });
      result.results.push({ env: spec.env, status: "skipped", reason: lf.reason });
      if (strict) failed += 1;
      return;
    }
    clear(LLAMAFACTORY_NOTICE);
    if (lf.status === "kept") counts.kept += 1;
    else {
      counts.installed += 1;
      counts.bytes +=
        (deps.dirBytes || dirBytes)(envDirOf(root, env), deps) || Number(env.sizeBytes || 0);
    }
    log(
      `ok ${spec.env}: ${lf.status === "kept" ? "already installed" : `installed (newest stable LLaMA-Factory${pick.tag ? `, CUDA torch ${pick.tag}` : ""})`}`,
    );
    result.results.push({ env: spec.env, status: lf.status === "kept" ? "kept" : "installed" });
  };

  // The CUDA torch of an env whose lock holds the CPU build (`gpuTorch: "runtime"` in the manifest): on a PC with an NVIDIA
  // card the torch packages of the lock are reinstalled from the newest wheel index the driver supports. A failure keeps
  // the CPU build and is a notice (strict mode counts it).
  const gpuNotice = (env, reason, outcome = "the CPU torch stays, run setup:training again") => {
    log(`NOTE ${env.name}: ${reason}; ${outcome}`);
    record({
      id: GPU_TORCH_NOTICE(env.name),
      kind: "tool",
      stage: 10,
      label: `Training kit ${env.name} CUDA torch`,
      reason: String(reason).slice(0, 280),
      repair: "npm run setup:training",
    });
    if (strict) failed += 1;
  };
  const ensureGpuTorch = (env, dir) => {
    if (!card || !uv) return;
    let packages = ["torch"];
    if (env.kit !== "trainer") {
      if (env.gpuTorch !== "runtime") return;
      try {
        packages = torchPackagesOf(
          readFile(path.join(repoRoot, env.lock), "utf8"),
          policy.packages,
        );
      } catch {
        return;
      }
    }
    if (!packages.length) return;
    const pick = torchTagFor(minorOf(env.python), packages);
    if (pick.none) return;
    if (!pick.tag) return gpuNotice(env, pick.reason);
    const recordFile = path.join(dir, "friday-env.json");
    let saved = {};
    try {
      saved = JSON.parse(readFile(recordFile, "utf8")) || {};
    } catch {
      saved = {};
    }
    if (saved.gpuTorch && saved.gpuTorch.tag === pick.tag) {
      clear(GPU_TORCH_NOTICE(env.name));
      return;
    }
    const r = runUv(
      `${env.name} torch ${pick.tag}`,
      torchOverlayArgs(uv, pythonOf(dir, platform), pick.tag, packages, policy),
      dir,
    );
    if (!r || r.error || r.status !== 0) {
      return gpuNotice(
        env,
        `the CUDA torch install (${pick.tag}) failed${r && r.status !== undefined && r.status !== null ? ` (exit ${r.status})` : ""}`,
      );
    }
    try {
      writeFile(
        recordFile,
        `${JSON.stringify({ ...saved, gpuTorch: { tag: pick.tag, version: pick.version } }, null, 2)}\n`,
      );
    } catch {
      /* the next run installs it again */
    }
    clear(GPU_TORCH_NOTICE(env.name));
    log(
      `ok ${env.name}: CUDA torch ${pick.version} (driver CUDA ${driverCuda || "from the driver table"})`,
    );
  };

  for (const row of rows) {
    const env = envs.find((e) => e.name === row.env);
    if (!env) continue;
    if (env.kit === "trainer") {
      runTrainer(env, row);
      continue;
    }
    if (row.status === "installed") {
      counts.kept += 1;
      clear(noticeId(env));
      log(`ok ${env.name}: already installed (lock ${env.lockSha256.slice(0, 12)})`);
      result.results.push({ env: env.name, status: "kept" });
      ensureGpuTorch(env, envDirOf(root, env));
      continue;
    }
    if (row.status === "skipped") {
      skip(env, row.reason);
      continue;
    }
    const lockFile = path.join(repoRoot, env.lock);
    let actual = "";
    try {
      actual = lockSha256(lockFile, readFile);
    } catch (error) {
      fail(env, `lock file cannot be read (${error.message})`);
      continue;
    }
    if (actual !== env.lockSha256) {
      fail(
        env,
        `lock file ${env.lock} does not match config/training-envs.json (SHA-256 ${actual.slice(0, 12)} instead of ${env.lockSha256.slice(0, 12)}); nothing was installed`,
      );
      continue;
    }
    if (!uv) {
      fail(
        env,
        "uv was not found; install it from the Install Manager (uv) or run: winget install astral-sh.uv",
      );
      continue;
    }
    const minor = minorOf(env.python);
    const interpreter = interpreterFor(minor);
    if (interpreter === null) {
      fail(
        env,
        `no Python ${minor} was found and the pinned FRIDAY Python could not be fetched; install Python ${minor} or check the network, then run setup:training again`,
      );
      continue;
    }
    const dir = envDirOf(root, env);
    const started = now();
    let bad = "";
    try {
      mkdir(path.dirname(dir), { recursive: true });
      for (const step of uvCommands(
        uv,
        env,
        dir,
        lockFile,
        platform,
        interpreter ? interpreter.path : "",
      )) {
        const r = runUv(step.label, step.args, dir);
        if (!r || r.error || r.status !== 0) {
          bad = `${step.label} failed${r && r.error ? ` (${r.error.message})` : r && r.status !== undefined && r.status !== null ? ` (exit ${r.status})` : ""}`;
          break;
        }
      }
      if (!bad) {
        mkdir(dir, { recursive: true });
        writeFile(
          path.join(dir, "friday-env.json"),
          `${JSON.stringify({ name: env.name, lockSha256: env.lockSha256, installedAt: new Date(now()).toISOString() }, null, 2)}\n`,
        );
      }
    } catch (error) {
      bad = error.message;
    }
    const secs = Math.max(0, Math.round((now() - started) / 1000));
    if (bad) {
      fail(env, `${bad}; the environment is not usable, run setup:training again`);
      continue;
    }
    clear(noticeId(env));
    counts.installed += 1;
    // What the install really put on disk; the manifest's estimate only when the folder cannot be measured.
    counts.bytes += (deps.dirBytes || dirBytes)(dir, deps) || Number(env.sizeBytes || 0);
    log(
      `ok ${env.name}: installed in ${secs}s (~${gb(env.sizeBytes)}, ${env.packages.length} packages)`,
    );
    result.results.push({ env: env.name, status: "installed", seconds: secs });
    ensureGpuTorch(env, dir);
  }

  // The pinned converter the fine-tune flow needs (the Lite kit has no torch, so it belongs to every PC's kit).
  const wantsConverter = !args.envs.length || envs.some((e) => e.kit === "lite");
  if (wantsConverter && manifest.ggufConvert) {
    const converter = ensureConvertScript(manifest, root, { ...deps, exec });
    const label = `${TALLY_ROW_PREFIX}${CONVERT_NAME}`;
    if (converter.status === "failed") {
      counts.skipped += 1;
      skippedRows.push({ item: label, reason: converter.reason });
      log(`NOTE ${CONVERT_NAME}: ${converter.reason}; run setup:training again`);
      record({
        id: "tool:training-convert-script",
        kind: "tool",
        stage: 10,
        label,
        reason: String(converter.reason).slice(0, 280),
        repair: "npm run setup:training",
      });
      if (strict) failed += 1;
    } else {
      clear("tool:training-convert-script");
      log(
        `ok ${CONVERT_NAME}: ${converter.status === "kept" ? "already in place" : "downloaded"} (pinned SHA-256 checked)`,
      );
    }
  }

  const tally =
    deps.tally ||
    ((name, c, o) => {
      try {
        return require("./verified-stamp.cjs").tally(name, c, o);
      } catch {
        return false;
      }
    });
  tally(TALLY_NAME, counts, { root, skippedRows, now: now(), startedAt: began });
  log(
    `training environments: ${counts.installed} installed, ${counts.kept} kept${counts.skipped ? `, ${counts.skipped} not installed` : ""}`,
  );
  result.code = strict && failed > 0 ? 1 : 0;
  return result;
}

if (require.main === module) {
  require("./live-console.cjs").installColorConsole();
  (async () => {
    const argv = process.argv.slice(2);
    // The same folder main() uses, so the bare `npm run setup:training` resolves the pinned Python like `--root` does.
    const root = parseArgs(argv).root || defaultRoot();
    const deps = {};
    if (root) deps.defaultRoot = () => root;
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, "utf8"));
    } catch {
      /* main() reports an unreadable manifest */
    }
    const picked = manifest ? selectEnvs(manifest, parseArgs(argv).envs).envs : [];
    // The standalone Python of a lock minor is asked from its official source (the GitHub API) only when no local
    // interpreter of that minor exists: UV_PYTHON, FRIDAY's own Python and `uv python find` (any installed patch) are
    // looked at first, so a PC that has Python 3.14 and 3.13 makes no network call for them. Windows only.
    if (process.platform === "win32" && root) {
      deps.specs = await resolveMissingPythons(
        root,
        [...new Set(picked.map((e) => minorOf(e.python)))],
        { uv: findUv({ root }), log: (m) => console.log(`[FRIDAY] ${m}`) },
      );
    }
    // The CUDA generations the PyTorch index lists today, only when this PC has a card a CUDA torch could run on.
    if (picked.some((e) => e.kit !== "lite") && torchCard(readGpus())) {
      const tags = await fetchCudaTags(gpuTorchPolicy(manifest));
      if (tags) deps.cudaTags = tags;
    }
    process.exitCode = main(argv, deps).code;
  })();
}

module.exports = {
  parseArgs,
  defaultRoot,
  selectEnvs,
  lockSha256,
  driverAtLeast,
  guardEnv,
  trainingMode,
  skipTexts,
  installedState,
  planRows,
  planTrainingRows,
  renderPlan,
  vramHeadroomNote,
  findUv,
  findPython,
  lockMinor,
  minorOf,
  resolvePinnedPython,
  resolveMissingPythons,
  ensureConvertScript,
  ensureConvertSiblings,
  ensureLlamaFactory,
  llamaFactorySpec,
  managedDirsOf,
  dirBytes,
  readGpus,
  freeBytes,
  uvCommands,
  uvChildEnv,
  uvRunEnv,
  gpuTorchPolicy,
  cudaNumber,
  cudaFromDriver,
  parseDriverCuda,
  readDriverCuda,
  torchCard,
  gpuTagCandidates,
  probeTorchTag,
  resolveTorchTag,
  torchPackagesOf,
  torchOverlayArgs,
  fetchCudaTags,
  trainerPlan,
  llamaFactoryEnv,
  envDirOf,
  pythonOf,
  main,
};
