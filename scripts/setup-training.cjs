#!/usr/bin/env node
/**
 * The opt-in training kit: three isolated Python 3.12 environments for fine-tuning and evaluation work.
 *
 *   node scripts/setup-training.cjs --root <FRIDAY_ROOT> [--envs brain,voice,memory] [--plan-only] [--strict]
 *   npm run setup:training
 *
 * What it is. config/training-envs.json lists the environments (friday-train-brain, -voice, -memory), each with its
 * Python, its hash lock (config/training-envs/<env>.lock.txt), the SHA-256 of that lock, an estimated size and every
 * package with its licence class and upload date. An environment is created under <root>/training/envs/<env> with the
 * uv the toolchain catalog already knows (`uv venv --python 3.12`) and filled with
 * `uv pip install --require-hashes --no-deps -r <lock>`, so nothing drifts and nothing outside the lock is installed.
 * The runtime .venv and kernel/requirements*.txt are never touched; setup never runs this by itself (FRIDAY_SETUP_TRAINING=1,
 * the -Training switch of setup-windows.ps1 or `npm run setup:training` start it).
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
 * Output: `[friday] ok|NOTE|SKIP <env> ...` lines; `--plan-only` prints the table (env, python, size, status) and
 * changes nothing. The exit code is 0 unless `--strict` (or FRIDAY_SETUP_STRICT=1) meets a failed or unsafe env. The run
 * is tallied as `training-envs` (scripts/verified-stamp.cjs) for the closing table of `npm run setup`.
 * Weights and datasets are never fetched here; the packages come from PyPI and the PyTorch index named in the manifest.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const MANIFEST_FILE = path.join(__dirname, "..", "config", "training-envs.json");
const SPACE_RESERVE_BYTES = 20 * 1024 ** 3;
const LITE_RESERVE_BYTES = 2 * 1024 ** 3;
const MIN_COMPUTE_CAP = 7.5;
const MIN_DRIVER = "525.60";
const MIN_VRAM_MB = 6000; // "6 GB" cards report 6144 MiB (or a little less once the display takes its share)
const MIN_FREE_BYTES = 60 * 1024 ** 3;
// The CUDA 12.6 torch build has no kernels for Blackwell (compute capability 10 or newer); a CUDA 12.8 lock is not pinned yet.
const CU126_MAX_CAP = 10;
const SWITCH = "FRIDAY_SETUP_TRAINING";
const TALLY_NAME = "training-envs";
// What the closing table prints before the env name of a skipped row: `Training kit friday-train-brain`.
const TALLY_ROW_PREFIX = "Training kit ";

const gb = (bytes) => `${(Number(bytes) / 1024 ** 3).toFixed(1)} GB`;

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

/** The uv the toolchain catalog installs (winget astral-sh.uv puts it on PATH); FRIDAY_UV names one explicitly. */
function findUv(deps = {}) {
  const env = deps.env || process.env;
  const exists = deps.exists || fs.existsSync;
  const platform = deps.platform || process.platform;
  if (env.FRIDAY_UV && exists(env.FRIDAY_UV)) return env.FRIDAY_UV;
  const names = platform === "win32" ? ["uv.exe"] : ["uv"];
  const sep = platform === "win32" ? ";" : ":";
  for (const dir of String(env.PATH || env.Path || "")
    .split(sep)
    .filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return "";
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
 * The uv commands of one install: create the venv on the pinned Python (the manifest's `python`, 3.12.15; uv never
 * downloads a second one, so no unpinned interpreter source exists), then the hashed, binary-only install.
 *
 * `--index-strategy unsafe-best-match` is acceptable here because every file in the lock is pinned by hash
 * (`--require-hashes`): uv may look at all indexes for a version, but a file whose hash is not in the lock is refused,
 * so a look-alike package on another index cannot be installed. `--only-binary :all:` and `--no-build` keep a source
 * distribution (and its build script) from ever running; `--no-config` ignores any uv.toml on the PC.
 */
function uvCommands(uv, env, dir, lockFile, platform = process.platform) {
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
        String(env.python || "3.12.15"),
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
        "--no-build",
        "--index-strategy",
        "unsafe-best-match",
        ...indexArgs,
        "-r",
        lockFile,
      ],
    },
  ];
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
  const log = deps.log || ((m) => console.log(`[friday] ${m}`));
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
  const uv = deps.uv !== undefined ? deps.uv : findUv(deps);

  for (const row of rows) {
    const env = envs.find((e) => e.name === row.env);
    if (!env) continue;
    if (row.status === "installed") {
      counts.kept += 1;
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
      failed += 1;
      skip(env, `lock file cannot be read (${error.message})`, "NOTE");
      continue;
    }
    if (actual !== env.lockSha256) {
      failed += 1;
      skip(
        env,
        `lock file ${env.lock} does not match config/training-envs.json (SHA-256 ${actual.slice(0, 12)} instead of ${env.lockSha256.slice(0, 12)}); nothing was installed`,
        "NOTE",
      );
      continue;
    }
    if (!uv) {
      failed += 1;
      skip(
        env,
        "uv was not found; install it from the Install Manager (uv) or run: winget install astral-sh.uv",
        "NOTE",
      );
      continue;
    }
    const dir = envDirOf(root, env);
    const started = now();
    let bad = "";
    try {
      mkdir(path.dirname(dir), { recursive: true });
      for (const step of uvCommands(uv, env, dir, lockFile, platform)) {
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
      failed += 1;
      skip(env, `${bad}; the environment is not usable, run setup:training again`, "NOTE");
      continue;
    }
    counts.installed += 1;
    counts.bytes += Number(env.sizeBytes || 0);
    log(
      `ok ${env.name}: installed in ${secs}s (~${gb(env.sizeBytes)}, ${env.packages.length} packages)`,
    );
    result.results.push({ env: env.name, status: "installed", seconds: secs });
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
  process.exitCode = main().code;
}

module.exports = {
  parseArgs,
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
  readGpus,
  freeBytes,
  uvCommands,
  uvChildEnv,
  envDirOf,
  pythonOf,
  main,
};
