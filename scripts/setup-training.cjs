#!/usr/bin/env node
/**
 * The opt-in training kit: three isolated Python environments (and the Lite kit) for fine-tuning and evaluation work.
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
 * The runtime .venv and kernel/requirements*.txt are never touched. setup-windows.ps1 runs this in step 9 on every PC (the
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
 * llamafactory` (the newest stable the index resolves at run time, no pin) fills its OWN environment, named by
 * `trainers.backends[llamafactory].env`: its release caps transformers, peft and trl below the versions the brain lock
 * pins, so they cannot share one. A failed install is a notice (repair: npm run setup:training) and never stops the run;
 * FRIDAY_SETUP_LLAMAFACTORY=0 leaves it out.
 *
 * Kits (decision D-5). The Lite kit (`liteKit` of the manifest: jiwer, gguf, the CTranslate2 converter; llama-quantize comes
 * with the llama.cpp runner) is small, has no torch and is the default on every PC. The Full kit (the three torch envs) is
 * default ON only on an NVIDIA card with 6 GB or more video memory (compute capability 7.5 or newer, driver 525.60 or newer)
 * and 60 GB or more free disk. FRIDAY_SETUP_TRAINING=0 turns the Full kit off, =1 forces it (the 6 GB and 60 GB floors and the
 * CUDA 12.6 limit are waived; the brain env still needs an NVIDIA card with capability 7.5 and driver 525.60), unset is the
 * hardware decision. Naming envs with --envs counts as asking for them (forced).
 *
 * Guards (an env that fails one is "skipped by plan" with the reason, not an error): a PC without a usable NVIDIA card skips
 * the Full kit with exactly `no GPU available`; too little disk gives `not enough disk space: needs X GB, Y GB free`
 * (texts read from skipReasons of electron/setup-plan.cjs when it loads, else the same words).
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
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { formatBytes } = require("./console-table.cjs");

const MANIFEST_FILE = path.join(__dirname, "..", "config", "training-envs.json");
const SPACE_RESERVE_BYTES = 20 * 1024 ** 3;
const LITE_RESERVE_BYTES = 2 * 1024 ** 3;
const MIN_COMPUTE_CAP = 7.5;
const MIN_DRIVER = "525.60";
// "6 GB" cards report 6144 binary megabytes (or a little less once the display takes its share).
const MIN_VRAM_MB = 6000;
const MIN_FREE_BYTES = 60 * 1024 ** 3;
// The CUDA 12.6 torch build has no kernels for Blackwell (compute capability 10 or newer); a CUDA 12.8 lock is not pinned yet.
const CU126_MAX_CAP = 10;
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
  const all = [
    ...(manifest.envs || []),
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
  return { envs, unknown };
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
        `llama.cpp ${CONVERT_NAME}`,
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
        "llama.cpp converter modules",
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

/** `525.60` against `581.15`: dotted numbers compared part by part. */
function driverAtLeast(driver, floor = MIN_DRIVER) {
  const a = String(driver || "")
    .split(".")
    .map(Number);
  const b = String(floor).split(".").map(Number);
  if (!a.length || a.some((n) => !Number.isFinite(n))) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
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
  const diskFloor = lite
    ? Number(env.sizeBytes || 0) + LITE_RESERVE_BYTES
    : mode === "force"
      ? Number(env.sizeBytes || 0) + SPACE_RESERVE_BYTES
      : Math.max(
          Number(policy.minFreeDiskGb) > 0
            ? Number(policy.minFreeDiskGb) * 1024 ** 3
            : MIN_FREE_BYTES,
          Number(env.sizeBytes || 0) + SPACE_RESERVE_BYTES,
        );
  if (!lite) {
    if (mode === "off") return { ok: false, reason: `turned off (${SWITCH}=0)` };
    // The Full kit is one unit by default: every env waits for a card that can train. Forced, only the brain env needs one.
    const wantsCard = mode === "auto" || Boolean(env.requires && env.requires.gpu === "nvidia");
    if (wantsCard) {
      const floorCap = Number(env.requires?.minComputeCap || MIN_COMPUTE_CAP);
      const floorDriver = String(env.requires?.minDriver || MIN_DRIVER);
      const floorVram = mode === "auto" ? Number(policy.minVramMb) || MIN_VRAM_MB : 0;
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

/** One plan row per environment: `{ env, python, sizeBytes, status, reason }`; status is install, installed or skipped. */
function planRows(manifest, envs, root, facts, deps = {}, mode = "auto") {
  const opts = { mode, policy: manifest.kitPolicy || {}, texts: skipTexts(deps) };
  return envs.map((env) => {
    const base = { env: env.name, python: env.python, sizeBytes: Number(env.sizeBytes || 0) };
    if (installedState(root, env, deps)) return { ...base, status: "installed", reason: "" };
    const guard = guardEnv(env, facts, opts);
    return guard.ok
      ? { ...base, status: "install", reason: "" }
      : { ...base, status: "skipped", reason: guard.reason };
  });
}

/** The plan table as lines: env, python, size, status. Pure. */
function renderPlan(rows) {
  const head = ["env", "python", "size", "status"];
  const body = rows.map((r) => [
    r.env,
    r.python,
    `~${gb(r.sizeBytes)}`,
    r.status === "skipped"
      ? "skipped by plan"
      : r.status === "installed"
        ? "installed"
        : "will install",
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

/** nvidia-smi through electron/hardware.cjs's own parser; [] when there is no card or no tool. Never throws. */
function readGpus(deps = {}) {
  try {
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
 * `uv venv`, then `uv pip install llamafactory`, the newest stable the index resolves at run time. It is NOT put into
 * friday-train-brain: its release caps transformers, peft, trl, accelerate and datasets below what that hash lock pins, so the
 * two cannot share one site-packages. Because the requirement floats it cannot be hash-locked; the install is binary-only
 * (`--only-binary :all:`, no sdist build script ever runs), uses uv's default first-index strategy (a package comes from the
 * first index that has its name: the PyTorch index for torch, PyPI for the rest) and ignores any uv.toml on the PC.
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
          "--no-config",
          "--python",
          String(deps.interpreter || install.python),
          "--no-python-downloads",
          "--allow-existing",
          dir,
        ],
      },
      {
        label: `${spec.env} llamafactory`,
        args: [
          deps.uv,
          "pip",
          "install",
          "--no-config",
          "--python",
          python,
          "--only-binary",
          ":all:",
          ...(install.indexUrl || []).flatMap((u) => ["--index-url", u]),
          ...(install.extraIndexUrls || []).flatMap((u) => ["--extra-index-url", u]),
          String(install.requirement),
        ],
      },
    ];
    for (const step of steps) {
      const r = exec(step.label, step.args, { watch: [dir] });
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
      `${JSON.stringify({ name: spec.env, requirement: install.requirement, installedAt: new Date((deps.now || Date.now)()).toISOString() }, null, 2)}\n`,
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

/** The default command runner: the live activity line on a console, plain output elsewhere. */
function defaultExec(label, args, { watch = [] } = {}) {
  const { withActivityCommand } = require("./with-activity.cjs");
  const [cmd, ...rest] = args;
  return withActivityCommand(label, watch, cmd, rest, { env: uvChildEnv() }, { summary: true });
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
  const result = { code: 0, rows: [], results: [] };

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
  for (const line of renderPlan(rows)) out(line);
  if (args.planOnly) {
    for (const row of rows) if (row.status === "skipped") log(`SKIP ${row.env}: ${row.reason}`);
    log(`plan only: nothing was installed (${rows.length} environment(s))`);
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
    counts.skipped += 1;
    // The closing table of `npm run setup` names the row by the kit, not the bare env: "Training kit friday-train-brain".
    skippedRows.push({ item: `${TALLY_ROW_PREFIX}${env.name}`, reason });
    log(`${kind} ${env.name}: ${reason}`);
    result.results.push({ env: env.name, status: "skipped", reason });
  };
  const uv = deps.uv !== undefined ? deps.uv : findUv({ ...deps, root });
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
      stage: 9,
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

  for (const row of rows) {
    const env = envs.find((e) => e.name === row.env);
    if (!env) continue;
    if (row.status === "installed") {
      counts.kept += 1;
      clear(noticeId(env));
      log(`ok ${env.name}: already installed (lock ${env.lockSha256.slice(0, 12)})`);
      result.results.push({ env: env.name, status: "kept" });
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
        const r = exec(step.label, step.args, { watch: [dir] });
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
  }

  // LLaMA-Factory, the optional YAML-job trainer: its own environment, only where the Full kit's brain environment is,
  // never a reason to fail the run. FRIDAY_SETUP_LLAMAFACTORY=0 leaves it out.
  const lfSpec = llamaFactorySpec(manifest);
  const brain = result.results.find((r) => r.env === "friday-train-brain");
  if (
    lfSpec &&
    brain &&
    (brain.status === "installed" || brain.status === "kept") &&
    (deps.env || process.env).FRIDAY_SETUP_LLAMAFACTORY !== "0"
  ) {
    const interpreter = interpreterFor(minorOf(lfSpec.install.python));
    const lf = ensureLlamaFactory(lfSpec, root, {
      ...deps,
      exec,
      uv,
      platform,
      interpreter: interpreter ? interpreter.path : "",
    });
    const label = `${TALLY_ROW_PREFIX}${lfSpec.env}`;
    if (lf.status === "failed") {
      counts.skipped += 1;
      skippedRows.push({ item: label, reason: lf.reason });
      log(
        `NOTE ${lfSpec.env}: ${lf.reason}; the optional LLaMA-Factory trainer stays unavailable, run setup:training again`,
      );
      record({
        id: LLAMAFACTORY_NOTICE,
        kind: "tool",
        stage: 9,
        label,
        reason: String(lf.reason).slice(0, 280),
        repair: "npm run setup:training",
      });
      if (strict) failed += 1;
    } else {
      clear(LLAMAFACTORY_NOTICE);
      log(
        `ok ${lfSpec.env}: ${lf.status === "kept" ? "already installed" : "installed (newest stable LLaMA-Factory)"}`,
      );
    }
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
        stage: 9,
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
    `training environments: ${counts.installed} installed, ${counts.kept} kept, ${counts.skipped} skipped`,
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
    // The standalone Python of each lock minor is asked from its official source before the (synchronous) install, on
    // Windows only.
    if (process.platform === "win32" && root) {
      const minors = new Set();
      try {
        const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, "utf8"));
        for (const env of selectEnvs(manifest, parseArgs(argv).envs).envs)
          minors.add(minorOf(env.python));
      } catch {
        /* main() reports an unreadable manifest */
      }
      deps.specs = {};
      for (const minor of minors) {
        const got = await resolvePinnedPython(root, { minor });
        if (got.notice) console.log(`[FRIDAY] NOTE ${got.notice}`);
        if (got.spec) deps.specs[minor] = got.spec;
      }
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
  renderPlan,
  findUv,
  findPython,
  lockMinor,
  minorOf,
  resolvePinnedPython,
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
  envDirOf,
  pythonOf,
  main,
};
