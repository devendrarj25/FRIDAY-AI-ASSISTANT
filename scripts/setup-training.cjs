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
 * Newest first. LLaMA-Factory's installed version is read and compared with the newest stable PyPI release (equal: reused, older:
 * upgraded in place); an env is installed only when its interpreter starts on the lock minor (else it is recreated with
 * `uv venv --clear`); each item is recorded once in the setup ledger (scripts/setup-ledger.cjs). Every kit of the plan gets one
 * result line: `ok <env>: kept (lock <sha12>, N packages)` when its pins are current, `ok <env>: updated to the newest closure`
 * when a closure compiled now changes its pins (which ones are named first), `ok <env>: installed` for a new one. A compiled
 * closure is compared with the installed one by its pins and CUDA tag (`lockPins` of friday-env.json), not by its text, so a
 * release that only gained a wheel file rebuilds nothing.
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
 * friday-train-brain follows the PC's one tag through its closure compiled at run time (its committed cu126 lock is the
 * fallback). Every kit that takes a CUDA torch is on ONE Python minor (config/training-envs.json), and an overlay is held to
 * the torch the brain kit takes for that tag (closureTorch, heldTorchSpecs), so the PC downloads one CUDA torch wheel.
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
const { formatBytes, countText, wrap, lineWidth } = require("./console-table.cjs");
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
const SPACE_RESERVE_BYTES = THRESHOLDS.training.diskMarginGb * 1e9;
const LITE_RESERVE_BYTES = THRESHOLDS.training.liteReserveGb * 1e9;
// "6 GB" cards report 6144 binary megabytes (or a little less once the display takes its share).
const MIN_VRAM_MB = THRESHOLDS.training.minVramMb;
const MIN_FREE_BYTES = THRESHOLDS.training.minFreeGb * 1e9;
const RAM_SLACK = THRESHOLDS.ramSlack;
// A Full-kit env installs inside setup only while the disk keeps this much beyond what it needs (its size, the margin and this
// headroom): on a tighter disk it waits for the owner (`npm run setup:training`), so the drive is not filled by the last step.
const TIGHT_DISK_HEADROOM_BYTES = 10e9;
const REPAIR_COMMAND = "npm run setup:training";
const SWITCH = "FRIDAY_SETUP_TRAINING";
const TALLY_NAME = "training-envs";
/** The hard limit of `uv python install` (the same 15 minutes as uvPython of scripts/python-runtime.cjs). */
const UV_PYTHON_HARD_MS = 15 * 60_000;
// What the closing table prints before the env name of a skipped row: `Training kit friday-train-brain`.
const TALLY_ROW_PREFIX = "Training kit ";

const gb = (bytes) => formatBytes(Number(bytes));

/** `--root X --envs a,b --plan-only --strict` (and the `--k=v` spelling). Unknown flags are listed, never fatal. */
function parseArgs(argv = []) {
  const out = { root: "", envs: [], planOnly: false, strict: false, now: false, unknown: [] };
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
    else if (flag === "--now") out.now = true;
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

/** True when a real PC is being asked (nothing that touches it was injected): the real probes below run only then. */
const realPc = (deps = {}) =>
  !deps.exec && !deps.exists && !deps.readFile && !deps.run && !deps.spawn;

/** `3.14.2` of a Python executable (it is started: a base interpreter that vanished answers ""). Never throws. */
function pythonVersionOf(python, deps = {}) {
  try {
    if (deps.readPyVersion) return String(deps.readPyVersion(python) || "");
    if (!realPc(deps) || !python) return "";
    const r = spawnSync(
      python,
      ["-I", "-c", "import sys;print('.'.join(map(str,sys.version_info[:3])))"],
      { encoding: "utf8", timeout: 20000, windowsHide: true },
    );
    const text = String((r && r.stdout) || "").trim();
    return r && r.status === 0 && /^\d+\.\d+\.\d+/.test(text) ? text : "";
  } catch {
    return "";
  }
}

/** The installed version of one package in an environment (`importlib.metadata`), "" when unreadable. Never throws. */
function packageVersionOf(python, pkg, deps = {}) {
  try {
    if (deps.readPkgVersion) return String(deps.readPkgVersion(python, pkg) || "");
    if (!realPc(deps) || !python) return "";
    const r = spawnSync(
      python,
      ["-I", "-c", `import importlib.metadata as m;print(m.version(${JSON.stringify(pkg)}))`],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    const text = String((r && r.stdout) || "").trim();
    return r && r.status === 0 ? text : "";
  } catch {
    return "";
  }
}

/** A real version compare (dotted numbers, local tails like `+cu128`, pre-releases): is `latest` newer than `have`? */
function isNewer(latest, have) {
  try {
    return Boolean(
      require("./electron-module.cjs").load("vendor-sources.cjs").isNewerVersion(latest, have),
    );
  } catch {
    return false;
  }
}

/**
 * The newest stable release of a PyPI project (`info.version` of its JSON), "" when it cannot be read. Never throws. The
 * request goes through the app's own network stack (the Windows proxy and certificate store), is asked twice (8 s, then
 * 25 s: a cold first request is slow, not failed), and a failure says its true cause instead of staying silent.
 */
async function newestOnPypi(name, fetchImpl = null, options = {}) {
  const ask =
    fetchImpl ||
    ((url, init) => require("./electron-module.cjs").load("net-fetch.cjs").fetchCompat(url, init));
  const say = options.log || ((line) => console.log(`[FRIDAY] ${line}`));
  const wait = options.sleep || ((ms) => new Promise((resume) => setTimeout(resume, ms)));
  let cause = "";
  for (const [index, limit] of [8000, 25000].entries()) {
    try {
      const res = await ask(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(limit),
      });
      if (res && res.ok) {
        const version = String((await res.json())?.info?.version || "").trim();
        return /^\d+(\.\d+)*$/.test(version) ? version : "";
      }
      cause = `PyPI answered ${res ? res.status : "nothing"}`;
      if (res && res.status >= 400 && res.status < 500 && res.status !== 429) break;
    } catch (error) {
      cause = require("./electron-module.cjs").load("net-cause.cjs").describeNetworkError(error);
    }
    if (index === 0) await wait(500);
  }
  say(`could not read PyPI for ${name}: ${cause}; the installed version stays`);
  return "";
}

/**
 * The proxy-aware transport of the pinned downloads: curl (curl.exe ships with Windows) honours HTTPS_PROXY. It runs under
 * the live line of scripts/live-console.cjs (a spinner with the file, the size done, the speed and the time, read from the
 * growing `.part`), never as a blocking silent call. `meta` is `{ label, watch, expectBytes }`. The stall limits are curl's
 * own (`--speed-limit` / `--speed-time` in downloadViaCurl), so a dead line ends the attempt instead of waiting half an hour.
 */
function curlRunner(deps = {}) {
  if (deps.curlRun) return deps.curlRun;
  return (args, meta = {}) => {
    const name = (deps.platform || process.platform) === "win32" ? "curl.exe" : "curl";
    const { withActivityCommand } = require("./with-activity.cjs");
    return withActivityCommand(
      meta.label || "download through the proxy",
      meta.watch || [],
      name,
      args,
      {},
      {
        summary: true,
        // The hard limit is a backstop; the stall limit above is what normally ends a dead transfer.
        idleMs: 5 * 60_000,
        hardMs: 30 * 60_000,
        ...(meta.expectBytes > 0 ? { expectBytes: meta.expectBytes } : {}),
      },
    );
  };
}

/**
 * One pinned file through the proxy-aware transport, resumed from a `.part` and placed atomically only when its SHA-256
 * equals the pin (a failed or mismatching part is removed). `{ status: 0 }` or `{ status: <nonzero> }`.
 */
function downloadViaCurl(url, dest, sha256, deps = {}) {
  const hashOf =
    deps.hashOf ||
    deps.sha256File ||
    ((file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
  const exists = deps.exists || fs.existsSync;
  const remove = deps.remove || ((file) => fs.rmSync(file, { force: true }));
  const mkdir = deps.mkdir || fs.mkdirSync;
  const rename = deps.rename || fs.renameSync;
  const part = `${dest}.part`;
  try {
    mkdir(path.dirname(dest), { recursive: true });
    // A part with a range table was written by the parallel pool and has holes: curl must not continue it.
    if (exists(`${part}.json`)) {
      remove(part);
      remove(`${part}.json`);
    }
    const r = curlRunner(deps)(
      [
        "--fail",
        "--location",
        "--silent",
        "--show-error",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--retry",
        "3",
        "--retry-delay",
        "2",
        "--connect-timeout",
        "30",
        // A line that moves less than 1 KB/s for 60 s is dead: end it (the retries above then start it again).
        "--speed-limit",
        "1024",
        "--speed-time",
        "60",
        "--continue-at",
        "-",
        "--output",
        part,
        url,
      ],
      {
        label: deps.label || path.basename(dest),
        watch: [path.dirname(dest)],
        expectBytes: deps.expectBytes,
      },
    );
    // A complete part answers a resumed request with 416: the hash decides, not the exit code.
    if (exists(part) && hashOf(part) === String(sha256).toLowerCase()) {
      remove(dest);
      rename(part, dest);
      return { status: 0 };
    }
    remove(part);
    return { status: (r && r.status) || 1 };
  } catch {
    remove(part);
    return { status: 1 };
  }
}

/** The pinned file through scripts/fetch-file.cjs; exit 3 (a proxy is set, its engine connects directly) goes through curl. */
function fetchPinnedFile({ label, url, out, sha256, watch }, deps = {}) {
  const exec = deps.exec || defaultExec;
  const got = exec(
    `${label} download`,
    [
      process.execPath,
      path.join(__dirname, "fetch-file.cjs"),
      "--url",
      url,
      "--out",
      out,
      "--label",
      label,
      "--sha256",
      sha256,
    ],
    { watch: watch || [path.dirname(out)] },
  );
  if (got && !got.error && got.status === 3)
    return downloadViaCurl(url, out, sha256, { ...deps, label: `${label} download` });
  return got;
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
    const got = fetchPinnedFile(
      {
        label: "GGUF converter",
        url: CONVERT_URL(spec.tag),
        out: dest,
        sha256: want,
        watch: [path.dirname(dest)],
      },
      { ...deps, exec, hashOf, exists, remove, mkdir },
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
    if (!bad().length) {
      pruneStaleModules(toolsDir, files, deps);
      return { status: "kept" };
    }
    mkdir(toolsDir, { recursive: true });
    const list = path.join(toolsDir, ".siblings.json");
    write(list, JSON.stringify(files));
    let got = exec(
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
    // Exit 3: a proxy is set and the engine connects directly. The files that are not right yet go through curl.
    if (got && !got.error && got.status === 3) {
      got = { status: 0 };
      for (const [rel, sha] of bad()) {
        const one = downloadViaCurl(
          `https://raw.githubusercontent.com/ggml-org/llama.cpp/${spec.tag}/${rel}`,
          path.join(toolsDir, ...rel.split("/")),
          String(sha).toLowerCase(),
          { ...deps, hashOf, exists, remove, mkdir },
        );
        if (one.status !== 0) {
          got = one;
          break;
        }
      }
    }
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
    pruneStaleModules(toolsDir, files, deps);
    return { status: "downloaded" };
  } catch (error) {
    return { status: "failed", reason: String(error.message || error) };
  }
}

/**
 * Remove what an older tag left behind in the two module folders (`conversion/`, `gguf-py/gguf/`): a file that is not in
 * the pinned list. The kernel refuses to run the converter while an unlisted file sits in those folders, so a pin that
 * moved would leave the fine-tune flow stuck. Byte-code caches (`__pycache__`) are left alone. Returns the removed paths.
 */
function pruneStaleModules(toolsDir, files, deps = {}) {
  const readdir = deps.readdir || ((d) => fs.readdirSync(d, { withFileTypes: true }));
  const remove = deps.remove || ((file) => fs.rmSync(file, { force: true }));
  const keep = new Set(Object.keys(files).map((rel) => path.join(toolsDir, ...rel.split("/"))));
  const roots = new Set(
    Object.keys(files).map((rel) =>
      rel.startsWith("gguf-py/") ? "gguf-py/gguf" : rel.split("/")[0],
    ),
  );
  const removed = [];
  const walk = (dir) => {
    let entries = [];
    try {
      entries = readdir(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "__pycache__") continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (!keep.has(file)) {
        try {
          remove(file);
          removed.push(file);
        } catch {
          /* a file that cannot be removed is reported by the kernel's own check */
        }
      }
    }
  };
  for (const rel of roots) walk(path.join(toolsDir, ...rel.split("/")));
  return removed;
}

/** SHA-256 of a lock file with line endings normalised to LF, so a Windows checkout hashes like the manifest. */
function lockSha256(file, readFile = fs.readFileSync) {
  const text = String(readFile(file, "utf8")).replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** Where the closure compiled on this PC for `env` is kept: <root>/training/locks/<env>.lock.txt. */
const compiledLockFile = (root, env) =>
  path.join(root, "training", "locks", `${env.name}.lock.txt`);

/** True when the compiled lock of `env` is on disk and its SHA-256 is the one `sha` the env record names. */
function compiledLockHolds(root, env, sha, deps = {}) {
  try {
    return Boolean(sha) && lockSha256(compiledLockFile(root, env), deps.readFile) === sha;
  } catch {
    return false;
  }
}

/**
 * True when `text` is the lock a kit record names: its SHA-256 (line endings normalised, as lockSha256) is the record's
 * `lockSha256`. A record from before the pins were kept can then be compared pin by pin with the lock it was installed from.
 */
function installedPinsProven(text, recordedSha) {
  if (!text || !recordedSha) return false;
  const sha = crypto.createHash("sha256").update(String(text).replace(/\r\n/g, "\n")).digest("hex");
  return sha === recordedSha;
}

/** The requirement lines a committed lock was compiled from (its `# Inputs:` header), caps such as `torchvision<0.29.2` kept. */
function lockInputs(lockText) {
  const m = /^# Inputs:[ \t]*(.+)$/m.exec(String(lockText || ""));
  return m ? m[1].trim().split(/\s+/).filter(Boolean) : [];
}

/**
 * The pinned set of a lock: its `name==version` lines (the name lowercased and normalised as PEP 503 does), sorted, without
 * the hash lines, the `# via` notes or the header. Two locks with the same pins install the same packages even when a
 * release gained a wheel file (a new `--hash=` line) or a note moved.
 */
function pinsOf(text) {
  const pins = new Set();
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s\\;]+)/.exec(line);
    if (m) pins.add(`${m[1].toLowerCase().replace(/[-_.]+/g, "-")}==${m[2]}`);
  }
  return [...pins].sort();
}

/**
 * The SHA-256 of what a lock installs: its pins (pinsOf) and the CUDA index tag it is installed from (cu126, cu132; "" for a
 * plain index). friday-env.json keeps it as `lockPins`, so a closure compiled again that only differs in hash lines keeps
 * the installed kit, and a move to another CUDA tag or any changed pin rebuilds it.
 */
function pinsSha(text, tag = "") {
  return crypto
    .createHash("sha256")
    .update(`index ${String(tag || "")}\n${pinsOf(text).join("\n")}\n`)
    .digest("hex");
}

/** The pins that differ between two locks: `[{ name, from, to }]` (`from` or `to` empty for a package added or gone). */
function pinChanges(beforeText, afterText) {
  const map = (text) => new Map(pinsOf(text).map((p) => p.split("==")));
  const before = map(beforeText);
  const after = map(afterText);
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  return names
    .filter((n) => before.get(n) !== after.get(n))
    .map((n) => ({ name: n, from: before.get(n) || "", to: after.get(n) || "" }));
}

/** A few changed pins as one short text (`torch 2.5.0 -> 2.6.0, peft new, +3 more`). */
function pinChangeText(changes, max = 4) {
  const one = (c) =>
    !c.from
      ? `${c.name} ${c.to} new`
      : !c.to
        ? `${c.name} ${c.from} gone`
        : `${c.name} ${c.from} -> ${c.to}`;
  const shown = changes.slice(0, max).map(one);
  if (changes.length > max) shown.push(`+${changes.length - max} more`);
  return shown.join(", ");
}

/** `uv pip compile` arguments for the closure of `env` on the newest releases the indexes list today (reads stdin, prints the lock). */
function compileArgs(uv, env, minor, platform = process.platform) {
  return [
    uv,
    "pip",
    "compile",
    "--no-config",
    "--quiet",
    "--generate-hashes",
    "--python-version",
    minor,
    "--python-platform",
    uvPlatformOf(platform) || "windows",
    "--only-binary",
    ":all:",
    ...(env.indexUrl || []).flatMap((u) => ["--index-url", u]),
    ...(env.extraIndexUrls || []).flatMap((u) => ["--extra-index-url", u]),
    "--index-strategy",
    "unsafe-best-match",
    "--no-header",
    "-",
  ];
}

/**
 * A compiled closure is usable only when every pinned entry carries at least one hash and every input package is in it, so
 * `--require-hashes` can install it. Returns the problem as text, or "" when it holds.
 */
function compiledLockProblem(text, inputs) {
  const entries = [];
  for (const line of String(text).split("\n")) {
    const m = /^([A-Za-z0-9._-]+)==/.exec(line);
    if (m) entries.push({ name: m[1].toLowerCase().replace(/[-_.]+/g, "-"), hashed: false });
    else if (/^\s+--hash=sha256:[0-9a-f]{64}/.test(line) && entries.length)
      entries[entries.length - 1].hashed = true;
  }
  if (!entries.length) return "the resolver listed no package";
  const bare = entries.find((e) => !e.hashed);
  if (bare) return `${bare.name} has no hash`;
  const names = new Set(entries.map((e) => e.name));
  for (const input of inputs) {
    const name = /^[A-Za-z0-9._-]+/.exec(input);
    if (name && !names.has(name[0].toLowerCase().replace(/[-_.]+/g, "-")))
      return `${name[0]} is missing from the closure`;
  }
  return "";
}

/**
 * Compile the newest closure of one env on this PC (`uv pip compile --generate-hashes`, the Inputs of the committed lock, the
 * env's indexes). `run(args, input)` returns `{ status, stdout }`. Returns `{ ok: true, text, sha256 }` (the caller writes
 * it to compiledLockFile once it installs) or `{ ok: false, reason }`; the committed lock is the caller's fallback, never an
 * unhashed install.
 */
function compileFreshLock({ uv, env, lockText, platform, run }) {
  const inputs = lockInputs(lockText);
  const minor = minorOf(env.python);
  if (!uv || typeof run !== "function" || !inputs.length || !minor)
    return { ok: false, reason: "nothing to compile from" };
  try {
    const r = run(compileArgs(uv, env, minor, platform), `${inputs.join("\n")}\n`);
    if (!r || r.status !== 0)
      return {
        ok: false,
        reason: `uv pip compile failed${r && r.status != null ? ` (exit ${r.status})` : ""}`,
      };
    const body = String(r.stdout || "").replace(/\r\n/g, "\n");
    const problem = compiledLockProblem(body, inputs);
    if (problem) return { ok: false, reason: problem };
    const header = [
      `# ${env.name}: closure compiled on this PC (uv pip compile --generate-hashes).`,
      `# Inputs: ${inputs.join(" ")}`,
      `# Resolved with: --python-version ${minor} --python-platform ${uvPlatformOf(platform) || "windows"} --only-binary :all: --index-strategy unsafe-best-match (the newest releases the indexes list now)`,
      "# Install: uv pip install --require-hashes --no-deps -r <this file>",
      "",
    ].join("\n");
    const text = `${header}${body.endsWith("\n") ? body : `${body}\n`}`;
    return { ok: true, text, sha256: crypto.createHash("sha256").update(text).digest("hex") };
  } catch (error) {
    return { ok: false, reason: String(error && error.message ? error.message : error) };
  }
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

/** Disk sizes in the one decimal GB (1e9 bytes) every printed size uses; memory and video memory stay in GiB through wholeGb. */
const diskGb = (bytes) => String(Math.round((Number(bytes) / 1e9) * 10) / 10);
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
  const gib = 1e9; // a floor is written in GB of 1e9 bytes, as every printed size says it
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
        .replace("{need}", diskGb(diskFloor))
        .replace("{free}", diskGb(facts.freeBytes)),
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
    const python = pythonOf(dir, deps.platform || process.platform);
    if (!(record && exists(python))) return false;
    // The committed lock, or the closure compiled on this PC at run time (compiledLockFile) that the record names.
    const sameLock =
      record.lockSha256 === env.lockSha256 ||
      (record.lockSource === "compiled" && compiledLockHolds(root, env, record.lockSha256, deps));
    if (!sameLock) return false;
    // The interpreter is started, not just found: a venv whose base Python was removed or replaced by another minor is
    // not an installed environment (it is rebuilt with `--clear`). Probed on a real PC, or where a test injects the probe.
    if (typeof deps.readPyVersion === "function" || realPc(deps)) {
      const version = pythonVersionOf(python, deps);
      if (!version || minorOf(version) !== minorOf(env.python)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Why a kit that is not in place will be installed, in the words of the plan table, worked out before the table prints:
 * `rebuild: 3.14 -> 3.13, wheels on disk` when its environment is there on another Python minor (the lock moved to
 * a new minor: the venv is rebuilt, and "wheels on disk" says the large wheels of the new minor are already in the shared
 * wheel folder, so nothing large is downloaded again), `update: lock changed` when it is there on the right minor with
 * another lock, and `install` when there is no environment yet. Never throws.
 */
function installWhy(root, env, deps = {}) {
  const exists = deps.exists || fs.existsSync;
  const readFile = deps.readFile || fs.readFileSync;
  const dir = envDirOf(root, env);
  const python = pythonOf(dir, deps.platform || process.platform);
  let record = null;
  try {
    record = JSON.parse(readFile(path.join(dir, "friday-env.json"), "utf8"));
  } catch {
    record = null;
  }
  try {
    if (!record || !exists(python)) return "install";
  } catch {
    return "install";
  }
  const want = minorOf(env.python);
  // The minor the venv runs on: started where a probe is allowed, else the one the record wrote down at install.
  const canProbe = typeof deps.readPyVersion === "function" || realPc(deps);
  const probed = canProbe ? pythonVersionOf(python, deps) : "";
  if (canProbe && !probed) return "rebuild: its Python does not start";
  const have = minorOf(probed || (record.python && record.python.version) || "");
  if (want && have && have !== want) {
    const tag = `cp${want.replace(".", "")}`;
    let onDisk = false;
    try {
      const fit = require("./fetch-file.cjs").wheelFitRank;
      const list = deps.readdir
        ? deps.readdir(sharedWheelDir(root))
        : fs.readdirSync(sharedWheelDir(root));
      onDisk = list.some(
        (name) =>
          /^(torch|torchvision|torchaudio)-/i.test(name) &&
          fit(name, { python: tag, platform: platformTag(deps.platform || process.platform) }) ===
            3,
      );
    } catch {
      onDisk = false;
    }
    return `rebuild: ${have} -> ${want}${onDisk ? ", wheels on disk" : ""}`;
  }
  const sameLock =
    record.lockSha256 === env.lockSha256 ||
    (record.lockSource === "compiled" && compiledLockHolds(root, env, record.lockSha256, deps));
  return sameLock ? "rebuild: the last install did not finish" : "update: lock changed";
}

/** The wheel platform tag of this PC (`win_amd64`, `linux_x86_64`, ...), "" elsewhere. */
function platformTag(platform = process.platform) {
  const arm = process.arch === "arm64";
  if (platform === "win32") return arm ? "win_arm64" : "win_amd64";
  if (platform === "linux") return arm ? "linux_aarch64" : "linux_x86_64";
  return "";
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

/** "about 2 h 10 min" / "about 25 min" at `bps` bytes a second; "" when the line was not measured. */
function etaText(bytes, bps) {
  if (!(Number(bps) > 0) || !(Number(bytes) > 0)) return "";
  const minutes = Math.max(1, Math.round(Number(bytes) / Number(bps) / 60));
  return minutes >= 60
    ? `about ${Math.floor(minutes / 60)} h ${minutes % 60} min`
    : `about ${minutes} min`;
}

/**
 * Why a Full-kit environment waits for the owner instead of installing inside setup (A2-10): the line is slow or a crawl
 * (the kit is the last and largest download, and is optional), or the disk would be left tight. "" when it installs now.
 * Only setup's own run defers (FRIDAY_RUN_ID set, no `--now`) and only on the automatic mode: naming envs, FRIDAY_SETUP_TRAINING=1
 * and a run by hand (`npm run setup:training`) install. The Lite kit is small and never waits. Pure: `line` is lineProfile's.
 */
function deferReason(
  env,
  facts = {},
  { mode = "auto", line = null, inSetup = false, now = false } = {},
) {
  if (mode !== "auto" || !inSetup || now || env.kit === "lite") return "";
  const size = Number(env.sizeBytes || 0);
  if (line && (line.tier === "slow" || line.tier === "crawl")) {
    const eta = etaText(size, line.bps);
    return `deferred on this ${line.tier} line (${gb(size)}${eta ? `, ${eta}` : ""}); run ${REPAIR_COMMAND} when the line is better`;
  }
  const need = size + SPACE_RESERVE_BYTES + TIGHT_DISK_HEADROOM_BYTES;
  if (Number.isFinite(facts.freeBytes) && facts.freeBytes !== null && facts.freeBytes < need)
    return `deferred, the disk would be left tight (${gb(size)} needed, ${gb(facts.freeBytes)} free); run ${REPAIR_COMMAND} after freeing space`;
  return "";
}

/**
 * One plan row per environment: `{ env, python, sizeBytes, status, reason }`; status is install, installed or skipped. An
 * install row also carries `why` (installWhy): a fresh install, a rebuild on another Python minor, or a changed lock.
 */
function planRows(manifest, envs, root, facts, deps = {}, mode = "auto", now = false) {
  const runEnv = deps.env || process.env;
  const defer = {
    mode,
    now,
    inSetup: deps.inSetup !== undefined ? Boolean(deps.inSetup) : Boolean(runEnv.FRIDAY_RUN_ID),
    line: (() => {
      if (deps.line !== undefined) return deps.line;
      if (mode !== "auto" || !runEnv.FRIDAY_RUN_ID) return null;
      try {
        return require("./electron-module.cjs")
          .load("net-line.cjs")
          .lineProfile(root, { env: runEnv });
      } catch {
        return null;
      }
    })(),
  };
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
      const wait = guard.ok ? deferReason(env, facts, defer) : "";
      rows.push(
        !guard.ok
          ? { ...base, status: "skipped", reason: guard.reason }
          : wait
            ? { ...base, status: "skipped", reason: wait, deferred: true }
            : { ...base, status: "install", reason: "", why: installWhy(root, env, deps) },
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

/**
 * The plan table as lines: env, python, size, status. Pure. With `width` (the console line width) a status longer than the
 * room left wraps on its own words under the status column, so no line of the table is wider than the console.
 */
function renderPlan(rows, { width = Infinity } = {}) {
  const head = ["env", "python", "size", "status"];
  // An env this PC does not carry is not part of its plan: no row (the decisions hold the reason).
  const body = rows
    .filter((r) => r.status !== "skipped")
    .map((r) => [
      r.env,
      r.python,
      `~${gb(r.sizeBytes)}`,
      r.status === "installed"
        ? "installed"
        : r.why && r.why !== "install"
          ? r.why
          : "will install",
    ]);
  const lead = head
    .slice(0, -1)
    .map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)) + 2)
    .reduce((a, b) => a + b, 0);
  // The status column holds at least "will install"; a longer reason wraps when the line would pass the width.
  const room = Math.max(12, Number(width) - lead);
  const statusOf = (text) => (text.length > room ? wrap(text, room) : [text]);
  const widths = head.map((h, i) =>
    Math.max(
      h.length,
      ...body.map((row) =>
        i === head.length - 1 ? Math.max(...statusOf(row[i]).map((t) => t.length)) : row[i].length,
      ),
    ),
  );
  const line = (cells) =>
    cells
      .map((c, i) => c.padEnd(widths[i]))
      .join("  ")
      .trimEnd();
  const rowLines = (row) =>
    statusOf(row[row.length - 1]).map((part, at) =>
      at === 0 ? line([...row.slice(0, -1), part]) : `${" ".repeat(lead)}${part}`,
    );
  return [line(head), line(widths.map((w) => "-".repeat(w))), ...body.flatMap(rowLines)];
}

/**
 * The record of runtime/managed-path.json under <FRIDAY_ROOT>: `dirs` (the managed tool folders, where a portable tool like
 * uv lives) and `first` (the folders the toolkit put in front of PATH because they hold the newer copy of a tool). Empty
 * lists without a root or a readable record. Never throws.
 */
function managedRecordOf(root, deps = {}) {
  if (!root) return { dirs: [], first: [] };
  try {
    const readFile = deps.readFile || fs.readFileSync;
    const record = JSON.parse(
      readFile(path.join(String(root), "runtime", "managed-path.json"), "utf8"),
    );
    const list = (v) => (Array.isArray(v) ? v.filter((d) => typeof d === "string" && d) : []);
    return { dirs: list(record && record.dirs), first: list(record && record.first) };
  } catch {
    return { dirs: [], first: [] };
  }
}

/** The tool folders setup recorded (<FRIDAY_ROOT>/runtime/managed-path.json): where a portable tool like uv lives. */
function managedDirsOf(root, deps = {}) {
  if (Array.isArray(deps.managedDirs)) return deps.managedDirs;
  return managedRecordOf(root, deps).dirs;
}

/** The folders the toolkit put first (`first` of runtime/managed-path.json): the newer copy of a tool lives there. */
function managedFirstOf(root, deps = {}) {
  if (Array.isArray(deps.managedFirst)) return deps.managedFirst;
  // A test that injects the managed folders and not these reads no record from the disk.
  if (Array.isArray(deps.managedDirs)) return [];
  return managedRecordOf(root, deps).first;
}

/**
 * The uv the toolchain catalog installs: FRIDAY_UV, then the folders the toolkit put first in runtime/managed-path.json
 * (`first`: the newer uv it chose; each setup step is its own process, so the PATH front the toolkit set in its own
 * process never reaches this one), then PATH (re-read from the registry first on a real Windows run: the winget that
 * installed uv in step 3 changed the registry PATH, not this console's), then the managed tool folders of the same record
 * (a portable uv is not on PATH at all), then the folders winget and uv's own installer use.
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
    ...managedFirstOf(deps.root, deps),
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

/** The number of a llama.cpp release tag (`b12230` -> 12230); 0 when the text is not a b-tag. */
function bNumber(tag) {
  const m = /^b(\d+)$/.exec(String(tag || "").trim());
  return m ? Number(m[1]) : 0;
}

const LOCK_MAX_AGE_DAYS = 30;

/** Whole days between a `YYYY-MM-DD` lock date and `nowMs`; 0 when the date is not readable. */
function lockAgeDays(date, nowMs) {
  const at = Date.parse(`${String(date || "")}T00:00:00Z`);
  return Number.isFinite(at) ? Math.floor((Number(nowMs) - at) / 86400000) : 0;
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
    // A Python the PC already has costs no network call, except FRIDAY's own lock-minor one: its patch is compared with the
    // newest of that minor, so an older one is replaced.
    const have = find(minor);
    if (have && !have.own) continue;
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
function findPythonFirst(rootDir, deps = {}) {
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
  // The lock-minor Python beside FRIDAY's own is this script's to keep current: its real version is read (the interpreter
  // is started) and compared with the newest patch the pin resolver named. Equal: used as it is. Older, or one that does
  // not start (an interrupted unpack): replaced below. FRIDAY's own standalone belongs to the app's bootstrap.
  const ours = folder !== "FRIDAY_Python";
  let have = "";
  let replace = false;
  if (exists(standalone)) {
    if (!ours) return { path: standalone, via: "FRIDAY Python" };
    have = pythonVersionOf(standalone, deps);
    const wanted = pinnedPythonSpec(deps, minor);
    const broken = !have && (typeof deps.readPyVersion === "function" || realPc(deps));
    replace = broken || Boolean(have && wanted && isNewer(wanted.version, have));
    if (!replace)
      return {
        path: standalone,
        via: "FRIDAY Python",
        ...(have ? { version: have } : {}),
        own: true,
      };
  }
  const uv = replace ? "" : deps.uv || "";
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
  const remove = deps.removeTree || ((p) => fs.rmSync(p, { recursive: true, force: true }));
  const rename = deps.rename || fs.renameSync;
  const downloads = path.join(rootDir, "runtime", "downloads");
  const file = path.join(downloads, spec.file);
  const dest = path.join(rootDir, "runtime", folder);
  // Unpacked beside the final folder and moved into place only once its interpreter starts: an interrupted unpack can
  // never leave a python.exe that looks installed.
  const staging = `${dest}.new`;
  const stagedPython = path.join(staging, "python", "python.exe");
  try {
    mkdir(downloads, { recursive: true });
    remove(staging);
    mkdir(staging, { recursive: true });
    const fetched = fetchPinnedFile(
      {
        label: `FRIDAY Python ${spec.version}`,
        url: spec.url,
        out: file,
        sha256: spec.sha256,
        watch: [downloads],
      },
      deps,
    );
    if (!fetched || fetched.error || fetched.status !== 0) {
      remove(staging);
      return null;
    }
    const unpacked = exec(
      `FRIDAY Python ${spec.version} unpack`,
      ["tar", "-xzf", file, "-C", staging],
      // A stalled unpack (a locked or full disk) ends after the idle limit instead of waiting for ever.
      { watch: [staging], limit: "default" },
    );
    if (!unpacked || unpacked.error || unpacked.status !== 0) {
      remove(staging);
      return null;
    }
    // The staged interpreter must start (and be the lock minor) before it replaces anything.
    if (typeof deps.readPyVersion === "function" || realPc(deps)) {
      const got = pythonVersionOf(stagedPython, deps);
      if (!got || minorOf(got) !== minor) {
        remove(staging);
        return null;
      }
    }
    remove(dest);
    rename(staging, dest);
    remove(file);
  } catch {
    try {
      remove(staging);
    } catch {
      /* nothing to clean */
    }
    return null;
  }
  const version = pythonVersionOf(standalone, deps) || spec.version;
  return exists(standalone)
    ? {
        path: standalone,
        via: `FRIDAY Python ${version} (${have ? "updated" : "downloaded"})`,
      }
    : null;
}

/** The newest `cpython-<minor>.*` interpreter uv installed under `<root>/runtime/python-uv`, or "". */
function uvInstalledPython(rootDir, minor, deps = {}) {
  const dir = path.join(rootDir, "runtime", "python-uv");
  const exists = deps.exists || fs.existsSync;
  let names = [];
  try {
    names = (deps.readdir || fs.readdirSync)(dir);
  } catch {
    return "";
  }
  const found = names
    .map((name) => ({ name, m: /^cpython-(\d+\.\d+)\.(\d+)/.exec(name) }))
    .filter((x) => x.m && x.m[1] === minor)
    .sort((a, b) => Number(b.m[2]) - Number(a.m[2]));
  for (const { name } of found) {
    const exe = path.join(dir, name, "python.exe");
    if (exists(exe)) return exe;
  }
  return "";
}

/**
 * The other official roads to a Python of the lock minor when FRIDAY's own standalone copy could not be fetched (its source
 * answered 403, or published no digest): `uv python install <minor>` into <root>/runtime/python-uv (uv takes the newest
 * patch and checks the SHA-256 it carries), then winget's `Python.Python.<minor>` (python.org's installer, its manifest
 * holds the hash), found again through `uv python find`. Per-user, no administrator. Windows only, and only on a real run
 * (`deps.otherPythonRoads`). `{ path, via }` or null.
 */
function installPythonOtherRoads(rootDir, deps = {}) {
  const platform = deps.platform || process.platform;
  const minor = lockMinor(deps);
  const exec = deps.exec;
  const uv = deps.uv || "";
  if (!deps.otherPythonRoads || platform !== "win32" || !minor || typeof exec !== "function")
    return null;
  const log = deps.log || (() => {});
  const mine = uvInstalledPython(rootDir, minor, deps);
  if (mine) return { path: mine, via: `uv python ${minor}` };
  const dir = path.join(rootDir, "runtime", "python-uv");
  if (uv) {
    (deps.mkdir || fs.mkdirSync)(dir, { recursive: true });
    log(`NOTE Python ${minor}: its first source did not answer; uv installs it into ${dir}`);
    // The same limits as uvPython of scripts/python-runtime.cjs: no idle limit (uv is quiet while it checks the archive),
    // a hard limit of 15 minutes, so a stalled download never holds step 10 for ever.
    const r = exec(`uv python ${minor}`, [uv, "python", "install", minor, "--no-config"], {
      watch: [dir],
      env: require("./python-runtime.cjs").uvPythonEnv(dir, deps.env || process.env),
      idleMs: 0,
      hardMs: UV_PYTHON_HARD_MS,
    });
    const got = r && !r.error && r.status === 0 ? uvInstalledPython(rootDir, minor, deps) : "";
    if (got) return { path: got, via: `uv python ${minor}` };
  }
  log(`NOTE Python ${minor}: trying winget (Python.Python.${minor}, python.org's own installer)`);
  const w = exec(
    `winget Python.Python.${minor}`,
    [
      "winget",
      "install",
      "--id",
      `Python.Python.${minor}`,
      "--exact",
      "--source",
      "winget",
      "--silent",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
    ],
    // winget's own limits (90 s without progress, 15 minutes in all): an installer that waits on a prompt is stopped.
    { limit: "winget" },
  );
  if (w && !w.error && [0, 0x8a15002b, 0x8a150061].includes(Number(w.status) >>> 0)) {
    const run =
      deps.run ||
      ((cmd, args) =>
        spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, timeout: 30000 }));
    if (uv) {
      try {
        const f = run(uv, ["python", "find", "--no-python-downloads", "--no-config", minor]);
        const line = String((f && f.stdout) || "")
          .split(/\r?\n/)
          .map((t) => t.trim())
          .find(Boolean);
        if (f && f.status === 0 && line)
          return { path: line, via: `winget Python.Python.${minor}` };
      } catch {
        /* no uv answer: nothing more to try */
      }
    }
  }
  return null;
}

function findPython(rootDir, deps = {}) {
  return findPythonFirst(rootDir, deps) || installPythonOtherRoads(rootDir, deps);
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
function uvCommands(
  uv,
  env,
  dir,
  lockFile,
  platform = process.platform,
  interpreter = "",
  clear = false,
) {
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
        // Its commands name no absolute folder, so they still start after the FRIDAY folder moved.
        "--relocatable",
        "--no-config",
        "--python",
        // The interpreter that was found (an absolute path), else the manifest's own version request.
        String(interpreter || env.python),
        "--no-python-downloads",
        // An environment that exists but is not the locked one (another lock, another Python minor, an interpreter that does
        // not start) is recreated, so no package of an older closure survives in it.
        clear ? "--clear" : "--allow-existing",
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
 * the newest on that index, or the one the brain kit takes for that tag when it resolves (one wheel for every kit of the
 * shared Python minor). friday-train-brain follows the same tag through its closure compiled at run time. When no CUDA
 * build resolves, the CPU build stays (a notice, never a failure of the kit).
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
  const ask = () => run(args, `${packages.join("\n")}\n`);
  try {
    let r = ask();
    let cause = networkCause(r);
    // A timeout, a TLS or DNS failure or an HTTP 5xx is a failed line, not a missing wheel: asked once more.
    if (r && r.status !== 0 && cause) {
      r = ask();
      cause = networkCause(r);
    }
    const m = new RegExp(`^torch==([^\\s]+\\+${tag})\\s*$`, "m").exec(
      String((r && r.stdout) || ""),
    );
    if (r && r.status === 0 && m) return { ok: true, version: m[1] };
    return cause ? { ok: false, network: true, cause } : { ok: false };
  } catch (error) {
    const cause = networkCause({ status: null, error });
    return cause ? { ok: false, network: true, cause } : { ok: false };
  }
}

/**
 * Why a `uv` run failed when the line is at fault (a timeout, DNS, TLS, a connection error, an HTTP 5xx or 429), as one
 * short sentence; "" when uv answered and simply found no match (a clean resolve with no wheel).
 */
function networkCause(r) {
  if (!r || r.status === 0) return "";
  const text = `${String(r.stderr || "")}\n${String(r.error?.message || "")}`;
  const last = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) =>
      /error|timed out|dns|tls|certificate|connect|network|http|50\d|429|reset|refused|resolve/i.test(
        line,
      ),
    )
    .pop();
  const classified = require("./electron-module.cjs")
    .load("net-cause.cjs")
    .classifyNetworkError(`${text}`);
  if (r.status === null || r.signal)
    return `timed out or stopped${last ? `: ${last.slice(0, 160)}` : ""}`;
  if (classified.network || classified.kind === "rate" || classified.kind === "server") {
    return `${classified.label}${last ? `: ${last.slice(0, 160)}` : ""}`;
  }
  return "";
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
  // The PC's one tag (resolveCommonTorchTag) is tried first when this card and driver allow it.
  const ordered =
    ctx.preferred && tags.includes(ctx.preferred)
      ? [ctx.preferred, ...tags.filter((t) => t !== ctx.preferred)]
      : tags;
  for (const tag of ordered) {
    const probe = probeTorchTag({ uv, minor, platform, tag, packages, policy, run });
    if (probe.ok) return { tag, version: probe.version };
    // The index could not be reached: every other tag would fail the same way, so none is tried (and none is called missing).
    if (probe.network) {
      return {
        network: true,
        reason: `could not reach download.pytorch.org (${probe.cause}); CPU torch stays, run setup:training again`,
      };
    }
  }
  return { reason: `no CUDA torch wheel for Python ${minor} on ${ordered.join(", ")}` };
}

/**
 * The ONE CUDA tag of this PC: the newest tag the driver and the card allow (the same candidates as resolveTorchTag) whose
 * index holds torch for EVERY Python minor the kit's CUDA environments use, so brain, voice, memory and LLaMA-Factory share
 * one CUDA stack (uv keeps one copy of each wheel in its cache) instead of two. `wants` is `[{ minor, packages }]`. Returns
 * `{ tag, versions: { "<minor>": "<torch version>" } }`, `{ none: true }` with no card or nothing to plan, or `{ reason }`
 * (no tag fits all; each environment then picks its own, as before).
 */
function resolveCommonTorchTag(ctx, wants) {
  const { card, policy, uv, platform, run } = ctx;
  if (!card || !uv || typeof run !== "function" || !wants.length) return { none: true };
  const cuda = ctx.driverCuda || cudaFromDriver(card.driver, policy.driverCuda);
  const tags = gpuTagCandidates({
    cuda,
    cap: Number(card.computeCap),
    available: ctx.available,
    policy,
  });
  if (!tags.length) return { reason: `no CUDA torch build fits driver ${card.driver}` };
  for (const tag of tags) {
    const versions = {};
    let all = true;
    for (const want of wants) {
      const probe = probeTorchTag({
        uv,
        minor: want.minor,
        platform,
        tag,
        packages: want.packages,
        policy,
        run,
      });
      if (probe.network) {
        return { network: true, reason: `could not reach download.pytorch.org (${probe.cause})` };
      }
      if (!probe.ok) {
        all = false;
        break;
      }
      versions[want.minor] = probe.version;
    }
    if (all) return { tag, versions };
  }
  return {
    reason: `no CUDA tag of ${tags.join(", ")} holds torch for Python ${wants.map((w) => w.minor).join(" and ")}`,
  };
}

/** `cu126` out of an index address `https://download.pytorch.org/whl/cu126`; "" for anything else. */
function indexTagOf(url) {
  const m = /\/whl\/(cu\d{3})\/?$/.exec(String(url || ""));
  return m ? m[1] : "";
}

/** The torch family packages (`torch`, `torchvision`, ...) a lock file pins, in the policy's order. */
function torchPackagesOf(lockText, names = GPU_TORCH_DEFAULTS.packages) {
  return names.filter((n) => new RegExp(`^${n}==`, "m").test(String(lockText || "")));
}

/** A hash lock without the entries of `names` (an entry is its `name==x` line and the indented lines that follow it). */
function lockWithout(lockText, names = []) {
  const drop = new Set(names);
  const out = [];
  let skipping = false;
  for (const line of String(lockText).split("\n")) {
    const m = /^([A-Za-z0-9._-]+)==/.exec(line);
    if (m) skipping = drop.has(m[1].toLowerCase());
    else if (line !== "" && !/^\s/.test(line) && !line.startsWith("#")) skipping = false;
    if (!skipping) out.push(line);
  }
  return out.join("\n");
}

/**
 * The uv command that swaps a locked CPU torch for the CUDA build of `tag`: reinstalls just the torch packages of the
 * lock from the tag's index (uv resolves a matching torch and torchvision pair) and leaves every other package alone.
 * `fresh` (an empty environment) leaves the reinstall flags out. `specs` (heldTorchSpecs) are the requirement lines
 * when the torch is held to the version the other kits of this PC take; the names are always the reinstall list.
 */
function torchOverlayArgs(
  uv,
  python,
  tag,
  packages,
  policy = GPU_TORCH_DEFAULTS,
  fresh = false,
  specs = null,
) {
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
    ...(Array.isArray(specs) && specs.length ? specs : packages),
  ];
}

/**
 * The CUDA torch a compiled closure holds for `tag` (`2.14.1+cu130` out of a `torch==2.14.1+cu130` line), or "": the
 * torch the brain kit installs, which the other kits of the same Python and tag are held to (one wheel, one download).
 */
function closureTorch(lockText, tag) {
  if (!/^cu\d+$/.test(String(tag || ""))) return "";
  const m = new RegExp(`^torch==([^\\s]+\\+${tag})\\s`, "m").exec(String(lockText || ""));
  return m ? m[1] : "";
}

/** The requirement lines of an overlay held to one torch version: `torch==2.14.1`, the other packages as they are. */
function heldTorchSpecs(names, version) {
  const pub = String(version || "").split("+")[0];
  return (names || []).map((n) => (n === "torch" && pub ? `torch==${pub}` : n));
}

/** The default probe runner: `uv` with the packages on stdin, output captured, never shown. */
function defaultProbe(root) {
  return (args, input) => {
    const [cmd, ...rest] = args;
    // The call blocks this process, so a ticker process prints "still working" with the time beside it: a probe that reads a
    // slow or filtered index never leaves the console silent.
    return require("./with-activity.cjs").withActivity(
      "checking which CUDA build of torch fits this PC",
      [],
      () =>
        spawnSync(cmd, rest, {
          input,
          encoding: "utf8",
          timeout: 120000,
          windowsHide: true,
          env: uvRunEnv(root),
        }),
      { first: 4000, every: 10000 },
    );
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
  const readFile = deps.readFile || fs.readFileSync;
  const recordFile = path.join(dir, "friday-env.json");
  const readRecord = () => {
    try {
      return JSON.parse(readFile(recordFile, "utf8")) || {};
    } catch {
      return {};
    }
  };
  const nowIso = () => new Date((deps.now || Date.now)()).toISOString();
  const newest = String(deps.newest || "");
  try {
    if (exists(python) && exists(cli)) {
      // In place: the installed version is read (importlib.metadata, else the env record) and compared with the newest
      // stable PyPI release resolved this run. Equal or newer: reused, nothing runs. Older: upgraded in place.
      if (!newest) return { status: "kept" };
      const saved = readRecord();
      const have =
        packageVersionOf(python, install.package || "llamafactory", deps) ||
        String(saved.version || "");
      if (have && !isNewer(newest, have)) return { status: "kept", version: have, newest };
      if (!deps.uv) {
        return {
          status: "kept",
          version: have,
          newest,
          note: `LLaMA-Factory ${have || "(version unreadable)"} is older than ${newest}, but uv was not found to upgrade it`,
        };
      }
      const r = exec(
        `${spec.env} llamafactory ${newest}`,
        [
          deps.uv,
          "pip",
          "install",
          "--quiet",
          "--no-config",
          "--python",
          python,
          "--only-binary",
          ":all:",
          "--upgrade",
          String(install.requirement),
        ],
        uvStep(dir, deps.uvEnv),
      );
      if (!r || r.error || r.status !== 0) {
        return {
          status: "failed",
          reason: `${spec.env} llamafactory ${newest} failed${r && r.status !== undefined && r.status !== null ? ` (exit ${r.status})` : ""}`,
        };
      }
      const now = packageVersionOf(python, install.package || "llamafactory", deps) || newest;
      writeFile(
        recordFile,
        `${JSON.stringify({ ...saved, name: spec.env, requirement: install.requirement, version: now, newest, checkedAt: nowIso(), updatedAt: nowIso() }, null, 2)}\n`,
      );
      return { status: "updated", version: now, newest, from: have };
    }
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
          "--relocatable",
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
                deps.gpuTorch.specs || null,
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
      const r = exec(step.label, step.args, uvStep(dir, deps.uvEnv));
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
    const version = packageVersionOf(python, install.package || "llamafactory", deps) || newest;
    writeFile(
      recordFile,
      `${JSON.stringify(
        {
          name: spec.env,
          requirement: install.requirement,
          ...(version ? { version } : {}),
          ...(newest ? { newest } : {}),
          ...(deps.gpuTorch && deps.gpuTorch.tag
            ? {
                gpuTorch: {
                  tag: deps.gpuTorch.tag,
                  ...(deps.gpuTorch.version ? { version: deps.gpuTorch.version } : {}),
                  ...(deps.gpuTorch.driver ? { driver: deps.gpuTorch.driver } : {}),
                  checkedAt: nowIso(),
                },
              }
            : {}),
          installedAt: nowIso(),
        },
        null,
        2,
      )}\n`,
    );
    return { status: "installed", version, newest };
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
    // Timeout 300 s, 8 retries, 16 parallel downloads and the system certificates (a TLS-inspecting network): one helper
    // shared with scripts/setup-python.cjs. An own value wins (uvChildEnv keeps it).
    ...Object.fromEntries(
      Object.entries(require("./net-env.cjs").uvNetworkEnv(env)).filter(
        ([name]) => !Object.keys(env).some((k) => k.toUpperCase() === name),
      ),
    ),
    UV_NO_PROGRESS: "1",
  };
  const own = Object.keys(out).some(
    (k) => k.toUpperCase() === "UV_CACHE_DIR" && String(out[k]).trim(),
  );
  if (!own && root) out.UV_CACHE_DIR = path.join(root, "cache", "uv");
  return out;
}

/**
 * The wheel tags of an environment's interpreter: `{ python: "cp314", platform: "win_amd64", freeThreaded }`. The real
 * interpreter answers (`sys.version_info`, `sysconfig.get_platform()`, `Py_GIL_DISABLED`); when it cannot be run the tag
 * comes from the manifest's Python minor and the PC's platform and architecture. Null when neither names a minor.
 */
function interpreterTags(python, { env = {}, platform = process.platform, probe } = {}) {
  const code =
    "import sys,sysconfig;print(f'cp{sys.version_info[0]}{sys.version_info[1]}',sysconfig.get_platform().replace('-','_').replace('.','_'),int(bool(sysconfig.get_config_var('Py_GIL_DISABLED'))))";
  try {
    const run =
      probe ||
      ((exe) =>
        spawnSync(exe, ["-I", "-c", code], {
          encoding: "utf8",
          windowsHide: true,
          timeout: 30000,
        }));
    const r = run(python);
    const [py, plat, gil] = String((r && r.stdout) || "")
      .trim()
      .split(/\s+/);
    if (/^cp\d{2,}$/.test(py || "") && plat)
      return { python: py, platform: plat, freeThreaded: gil === "1" };
  } catch {
    /* the manifest's minor below */
  }
  const minor = minorOf(env.python).replace(".", "");
  if (!minor) return null;
  const plat = platformTag(platform);
  return plat ? { python: `cp${minor}`, platform: plat, freeThreaded: false } : null;
}

/**
 * The wheel tags a kit WILL install with: its interpreter's tags when that venv already runs on the kit's Python minor, else
 * the kit's own minor (a venv left on Python 3.14 by an earlier lock is rebuilt on 3.13 before anything is installed, so a
 * fetch-ahead with the old venv's tags would download cp314 wheels no kit installs). Null when neither names a minor.
 */
function plannedTags(python, opts = {}) {
  const tags = interpreterTags(python, opts);
  const want = minorOf((opts.env || {}).python).replace(".", "");
  if (!tags || !want || tags.python.replace(/t$/, "") === `cp${want}`) return tags;
  return { python: `cp${want}`, platform: tags.platform, freeThreaded: false };
}

/** Removes the wheels of an earlier run that this environment cannot install (and the list that named them). Never throws. */
function dropWheelsThatDoNotFit(wheelDir, tags) {
  try {
    const fit = require("./fetch-file.cjs").wheelFitRank;
    for (const name of fs.readdirSync(wheelDir)) {
      if (/\.whl$/i.test(name) && !fit(name, tags))
        fs.rmSync(path.join(wheelDir, name), { force: true });
    }
    fs.rmSync(path.join(wheelDir, "prefetched.txt"), { force: true });
  } catch {
    /* no folder yet */
  }
}

/** The one wheel folder of the PC: a wheel's file name carries its Python ABI, platform and CUDA tag, so two environments with the same tag share one file and a cp313 and a cp314 wheel sit side by side. */
function sharedWheelDir(root) {
  return path.join(root, "cache", "wheels", "_shared");
}

/**
 * What the training wheel cache may still need: one reference per kit of the manifest, `{ tags, lockText }` for the Python
 * minor the kit installs on (and, while its venv still runs on another minor, that one too) with every lock it installs
 * from: the committed lock, the closure compiled on this PC, and the CUDA torch overlay and fetch-ahead list of its last run.
 * Null when a committed lock cannot be read: nothing is pruned on a guess. Never throws.
 */
function trainingWheelRefs(root, manifest, repoRoot, deps = {}) {
  const readFile = deps.readFile || fs.readFileSync;
  const platform = deps.platform || process.platform;
  const plat = platformTag(platform);
  if (!plat) return null;
  const read = (file) => {
    try {
      return String(readFile(file, "utf8"));
    } catch {
      return "";
    }
  };
  const refs = [];
  const kits = [...((manifest && manifest.envs) || []), manifest && manifest.liteKit].filter(
    (e) => e && e.name && e.lock,
  );
  if (!kits.length) return null;
  for (const env of kits) {
    const committed = read(path.join(repoRoot, env.lock));
    if (!committed) return null;
    const own = path.join(root, "cache", "wheels", env.name);
    const planDir = path.join(root, "cache", "wheels", "_plan");
    let planLocks = [];
    try {
      planLocks = fs
        .readdirSync(planDir)
        .filter((f) => f.endsWith(".lock.txt") && f.includes(`-${env.name}-`))
        .map((f) => read(path.join(planDir, f)));
    } catch {
      planLocks = [];
    }
    const texts = [
      committed,
      read(compiledLockFile(root, env)),
      read(path.join(own, "overlay.lock.txt")),
      read(path.join(own, "prefetched.txt")),
      ...planLocks,
    ];
    const minors = new Set([minorOf(env.python)]);
    try {
      const record = JSON.parse(read(path.join(envDirOf(root, env), "friday-env.json")) || "{}");
      if (record.python && record.python.version) minors.add(minorOf(record.python.version));
      // The CUDA torch the kit runs now is needed whatever lock named it.
      if (record.gpuTorch && record.gpuTorch.version)
        texts.push(`torch==${record.gpuTorch.version}`);
    } catch {
      /* no record: the manifest minor alone */
    }
    const lockText = texts.join("\n");
    for (const minor of minors) {
      if (!minor) continue;
      const python = `cp${minor.replace(".", "")}`;
      refs.push({ kit: env.name, tags: { python, platform: plat, freeThreaded: false }, lockText });
      refs.push({ kit: env.name, tags: { python, platform: plat, freeThreaded: true }, lockText });
    }
  }
  return refs;
}

/**
 * Removes from FRIDAY's own training wheel cache (<root>/cache/wheels/_shared and the per-kit folders named in `kitNames`,
 * nothing else) every wheel that no reference (trainingWheelRefs) installs: its name and version pinned in a kit's lock and
 * its Python tag one that kit's interpreter takes. A cp314 torch left by a kit that moved to Python 3.13 is such a wheel.
 * Only plain `.whl` files directly in those folders are touched (no link is followed, a `.part` download is left alone).
 * Returns `{ removed: [file names], freedBytes }`: a hard-linked wheel frees its bytes when its last link goes. Without
 * references nothing is removed. Never throws.
 */
function pruneTrainingWheels(root, refs, kitNames = [], deps = {}) {
  const out = { removed: [], freedBytes: 0 };
  if (!root || !Array.isArray(refs) || !refs.length) return out;
  const { lockEntries, wheelFitRank } = require("./fetch-file.cjs");
  const norm = (n) =>
    String(n)
      .toLowerCase()
      .replace(/[-_.]+/g, "-");
  // One spelling per PEP 440 version on both sides (a lock line and a file name of the same release must meet): lower
  // case, no leading `v`, and trailing `.0` release parts dropped (`2.14.0+cu130` and `2.14+cu130` are one version).
  const ver = (v) => {
    const text = String(v).toLowerCase().replace(/^v/, "");
    const m = /^(\d+(?:\.\d+)*)(.*)$/.exec(text);
    return m ? `${m[1].replace(/(?:\.0+)+$/, "")}${m[2]}` : text;
  };
  const pinned = refs.map((r) => ({
    tags: r.tags,
    pins: new Set(lockEntries(r.lockText).map((e) => `${e.name}==${ver(e.version)}`)),
  }));
  const needed = (file) => {
    try {
      const parts = file.replace(/\.whl$/i, "").split("-");
      if (parts.length < 5) return true; // not a wheel name this cache writes: left alone
      const key = `${norm(parts[0])}==${ver(decodeURIComponent(parts[1]))}`;
      return pinned.some((r) => r.pins.has(key) && wheelFitRank(file, r.tags) > 0);
    } catch {
      return true;
    }
  };
  const base = path.join(root, "cache", "wheels");
  const folders = [
    "_shared",
    ...kitNames.filter((n) => /^[\w.-]+$/.test(String(n)) && n !== "_plan"),
  ];
  const remove = deps.rm || ((file) => fs.rmSync(file, { force: true }));
  for (const folder of folders) {
    const dir = path.join(base, folder);
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/\.whl$/i.test(name) || needed(name)) continue;
      const file = path.join(dir, name);
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile()) continue;
        remove(file);
        if (Number(st.nlink || 1) <= 1) out.freedBytes += Number(st.size || 0);
        out.removed.push(name);
      } catch {
        /* in use or already gone: the next run looks again */
      }
    }
  }
  return out;
}

/** Hard-links the wheels an earlier run left in an environment's own folder into the shared one (no second copy on disk, no second download). Never throws. */
function adoptEnvWheels(envDir, sharedDir, tags) {
  try {
    const fit = require("./fetch-file.cjs").wheelFitRank;
    fs.mkdirSync(sharedDir, { recursive: true });
    for (const name of fs.readdirSync(envDir)) {
      if (!/\.whl$/i.test(name) || !fit(name, tags)) continue;
      const target = path.join(sharedDir, name);
      if (!fs.existsSync(target)) fs.linkSync(path.join(envDir, name), target);
    }
  } catch {
    /* no folder yet, or no hard links here: the wheel is fetched once */
  }
}

/**
 * The big wheels of a lock (torch, torchvision, torchaudio, triton, nvidia-*) are fetched before uv runs, through the
 * parallel pool of scripts/fetch-file.cjs (uv pulls one wheel over one connection), into ONE shared folder of the PC
 * (sharedWheelDir), so a second environment with the same Python tag and CUDA tag finds the file there (the pool checks its
 * SHA-256 and skips it) and a wheel of another ABI is a separate file. Each environment keeps only its own list
 * (`prefetched.txt`, the lock lines with every hash) and installs from the shared folder with the lock's own hashes. Anything
 * that does not work here is a note and uv downloads the wheels itself, as before. Returns the number of wheels put in.
 */
function preloadLargeWheels(ctx) {
  const { uv, env, dir, lockFile, python, root, exec, uvEnv, log, exists, readFile } = ctx;
  const wheelDir = path.join(root, "cache", "wheels", env.name);
  const sharedDir = sharedWheelDir(root);
  const indexes = [...(env.indexUrl || []), ...(env.extraIndexUrls || [])];
  const listed = indexes.length ? indexes : ["https://pypi.org/simple"];
  // The lock's hash set covers every Python and platform, so the environment's own interpreter decides which wheel fits.
  const tags = interpreterTags(python, { env, platform: ctx.platform, probe: ctx.probeTags });
  if (!tags) {
    log(
      `NOTE ${env.name}: the interpreter's wheel tag is not known (uv downloads the wheels itself)`,
    );
    return 0;
  }
  // The environment's own folder only keeps its list now; wheels left there by an earlier run are linked into the shared
  // folder, and those this environment cannot install are removed.
  adoptEnvWheels(wheelDir, sharedDir, tags);
  dropWheelsThatDoNotFit(wheelDir, tags);
  const list = path.join(wheelDir, "prefetched.txt");
  const got = exec(
    `${env.name} large wheels download`,
    [
      process.execPath,
      path.join(__dirname, "fetch-file.cjs"),
      "--lock-wheels",
      lockFile,
      "--out-dir",
      sharedDir,
      "--list",
      list,
      "--python-tag",
      tags.python,
      "--platform-tag",
      tags.platform,
      ...(tags.freeThreaded ? ["--free-threaded"] : []),
      ...listed.flatMap((u) => ["--index", u]),
    ],
    boardStep(uvEnv),
  );
  const fetched = Boolean(got && !got.error && got.status === 0);
  const text = fetched && exists(list) ? String(readFile(list, "utf8")) : "";
  const count = text.split("\n").filter(Boolean).length;
  if (!count) {
    log(
      fetched && exists(list)
        ? `ok ${env.name}: nothing in its lock is large enough to fetch ahead`
        : `NOTE ${env.name}: no wheel was fetched ahead (uv downloads them one by one)`,
    );
    return 0;
  }
  return installListedWheels({ ...ctx, sharedDir, list, count });
}

/** Installs the wheels of one list from the shared folder, with their hashes, no index and no dependencies. Returns the count, 0 when uv refused (the caller lets uv download). */
function installListedWheels(ctx) {
  const { uv, env, dir, python, exec, uvEnv, log, sharedDir, list, count, reinstall = [] } = ctx;
  const put = exec(
    `${env.name} large wheels`,
    [
      uv,
      "pip",
      "install",
      "--quiet",
      "--no-config",
      "--python",
      python,
      "--no-index",
      "--find-links",
      sharedDir,
      "--require-hashes",
      "--no-deps",
      "--only-binary",
      ":all:",
      ...reinstall.flatMap((p) => ["--reinstall-package", p]),
      "-r",
      list,
    ],
    uvStep(dir, uvEnv),
  );
  if (!put || put.error || put.status !== 0) {
    log(`NOTE ${env.name}: the fetched wheels did not install; uv downloads them itself`);
    return 0;
  }
  return count;
}

/**
 * The hash lock of the CUDA torch packages of one Python minor on the index of `tag` (`uv pip compile --generate-hashes`,
 * nothing is installed): the text, or "" when uv could not list it. `run(args, input)` returns `{ status, stdout }`.
 */
function compileOverlayLock({ uv, minor, platform, tag, packages, policy, run }) {
  const uvPlatform = uvPlatformOf(platform);
  if (!uvPlatform || !minor || typeof run !== "function") return "";
  const resolved = run(
    [
      uv,
      "pip",
      "compile",
      "--no-config",
      "--quiet",
      "--generate-hashes",
      "--python-version",
      minor,
      "--python-platform",
      uvPlatform,
      "--only-binary",
      ":all:",
      ...torchIndexArgs(tag, policy),
      "--no-header",
      "-",
    ],
    `${packages.join("\n")}\n`,
  );
  return resolved && resolved.status === 0 && String(resolved.stdout || "").includes("--hash=")
    ? String(resolved.stdout)
    : "";
}

/**
 * The ONE download plan of the training kits: every wheel set that will be installed, as groups for the pool of
 * scripts/fetch-file.cjs (`--wheel-plan`). A kit is `{ name, tags, indexes, lockText, overlay }`: `tags` the interpreter's
 * `{ python, platform, freeThreaded }`, `lockText` the hash lock the kit installs its packages from (the CUDA torch taken out
 * of it when `overlay` is set), `overlay` `{ lockText, indexes }` the CUDA torch the kit gets instead. A group holds the lock
 * text, the tags and the indexes of one wheel set; a set with no large wheel is left out and two kits with the same set
 * (the same lock text, ABI and indexes) are one group. The pool then names every distinct file by its exact file name, ABI
 * tag included, so the cp314 and the cp313 torch are two files and the torch two kits share is one.
 */
function wheelPlanGroups(kits) {
  const { lockEntries } = require("./fetch-file.cjs");
  const large = (text) =>
    lockEntries(text).some((e) => /^(torch|torchvision|torchaudio|triton|nvidia-.+)$/.test(e.name));
  const groups = [];
  const seen = new Set();
  const add = (kit, kind, lockText, indexes) => {
    if (!kit.tags || !lockText || !large(lockText)) return;
    const key = JSON.stringify([lockText, kit.tags, indexes]);
    if (seen.has(key)) return;
    seen.add(key);
    groups.push({
      kit: kit.name,
      kind,
      lockText,
      python: kit.tags.python,
      platform: kit.tags.platform,
      freeThreaded: Boolean(kit.tags.freeThreaded),
      indexes,
    });
  };
  for (const kit of kits) {
    add(kit, "lock", kit.lockText, kit.indexes);
    if (kit.overlay) add(kit, "cuda", kit.overlay.lockText, kit.overlay.indexes);
  }
  return groups;
}

/**
 * Fetches the wheel plan ahead through the shared folder, every distinct large wheel of every kit once and side by side
 * (one board). The plan file and the lock texts are written under `<root>/cache/wheels/_plan`. Returns true when the pool
 * ran clean; the per-kit steps then find every file in the folder, and a failure only leaves them to fetch their own.
 */
function fetchWheelPlan({ root, groups, exec, uvEnv, log, write = fs.writeFileSync }) {
  if (!groups.length) return false;
  const dir = path.join(root, "cache", "wheels", "_plan");
  const shared = sharedWheelDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const plan = { outDir: shared, groups: [] };
  groups.forEach((g, i) => {
    const lock = path.join(dir, `${i + 1}-${g.kit}-${g.kind}.lock.txt`);
    write(lock, g.lockText);
    plan.groups.push({
      lock,
      python: g.python,
      platform: g.platform,
      freeThreaded: g.freeThreaded,
      indexes: g.indexes,
      list: path.join(dir, `${i + 1}-${g.kit}-${g.kind}.list.txt`),
    });
  });
  const planFile = path.join(dir, "plan.json");
  write(planFile, JSON.stringify(plan, null, 2));
  const got = exec(
    "large wheels download",
    [process.execPath, path.join(__dirname, "fetch-file.cjs"), "--wheel-plan", planFile],
    boardStep(uvEnv),
  );
  const ok = Boolean(got && !got.error && got.status === 0);
  if (!ok) log("NOTE the wheel plan was not fetched ahead (each kit fetches its own large wheels)");
  return ok;
}

/**
 * The CUDA torch overlay through the same shared folder: the exact wheels uv would take (`uv pip compile --generate-hashes`
 * on the CUDA index, the hashes come from the index) are fetched once by the parallel pool and installed from the folder,
 * so brain and voice (the same Python and CUDA tag) download torch once. Returns the number of wheels put in; 0 on any
 * failure, and the caller then runs the plain overlay (uv downloads them itself), as before.
 */
function preloadOverlayWheels(ctx) {
  const {
    uv,
    env,
    dir,
    python,
    root,
    exec,
    uvEnv,
    log,
    exists,
    readFile,
    run,
    packages,
    tag,
    policy,
  } = ctx;
  const specs = Array.isArray(ctx.specs) && ctx.specs.length ? ctx.specs : packages;
  const uvPlatform = uvPlatformOf(ctx.platform);
  const minor = minorOf(env.python);
  const tags = interpreterTags(python, { env, platform: ctx.platform, probe: ctx.probeTags });
  if (!uvPlatform || !minor || !tags || typeof run !== "function") return 0;
  const resolved = compileOverlayLock({
    uv,
    minor,
    platform: ctx.platform,
    tag,
    packages: specs,
    policy,
    run,
  });
  if (!resolved) {
    log(
      `NOTE ${env.name}: the CUDA torch wheels could not be listed ahead (uv downloads them itself)`,
    );
    return 0;
  }
  const sharedDir = sharedWheelDir(root);
  const wheelDir = path.join(root, "cache", "wheels", env.name);
  const lockFile = path.join(wheelDir, "overlay.lock.txt");
  const list = path.join(wheelDir, "prefetched.txt");
  try {
    fs.mkdirSync(wheelDir, { recursive: true });
    fs.writeFileSync(lockFile, resolved);
  } catch {
    return 0;
  }
  const got = exec(
    `${env.name} CUDA torch download`,
    [
      process.execPath,
      path.join(__dirname, "fetch-file.cjs"),
      "--lock-wheels",
      lockFile,
      "--out-dir",
      sharedDir,
      "--list",
      list,
      "--python-tag",
      tags.python,
      "--platform-tag",
      tags.platform,
      ...(tags.freeThreaded ? ["--free-threaded"] : []),
      "--index",
      `${policy.indexBase}/${tag}`,
      "--index",
      policy.defaultIndex,
    ],
    boardStep(uvEnv),
  );
  const text =
    got && !got.error && got.status === 0 && exists(list) ? String(readFile(list, "utf8")) : "";
  const count = text.split("\n").filter(Boolean).length;
  if (!count) {
    log(`NOTE ${env.name}: no CUDA torch wheel was fetched ahead (uv downloads them one by one)`);
    return 0;
  }
  return installListedWheels({ ...ctx, sharedDir, list, count, reinstall: packages });
}

/**
 * The default command runner: the live activity line on a console, plain output elsewhere. `env` is the child environment;
 * `limit` (a STEP_LIMITS kind of scripts/live-console.cjs) or `idleMs`/`hardMs` stop a step that hangs, on a console and
 * in a log alike, so no step of the kit can wait for ever.
 */
function defaultExec(label, args, { watch = [], env, combine, limit, board, idleMs, hardMs } = {}) {
  const { withActivityCommand } = require("./with-activity.cjs");
  const [cmd, ...rest] = args;
  return withActivityCommand(
    label,
    watch,
    cmd,
    rest,
    { env: env || uvChildEnv() },
    {
      summary: true,
      ...(combine ? { combine } : {}),
      ...(limit ? { limit } : {}),
      ...(idleMs !== undefined ? { idleMs } : {}),
      ...(hardMs !== undefined ? { hardMs } : {}),
      ...(board ? { board: true } : {}),
    },
  );
}

/**
 * The run's byte counter (electron/run-bytes.cjs) for one uv step of a kit: uv reports no byte count, so the new wheels of
 * its cache (`UV_CACHE_DIR`) are what it fetched now, counted as `uv` (an upper bound: uv keeps them unpacked), never the
 * size of the environment it installs into. Wheels the local wheel folders already held (<root>/cache/wheels, the parallel
 * pool counted them as it fetched them) are left out. Null when the counter cannot be loaded; never throws.
 */
function uvCacheBytes(root, uvEnv, deps = {}) {
  try {
    const bytes = deps.runBytes || require("./electron-module.cjs").load("run-bytes.cjs");
    const key = Object.keys(uvEnv || {}).find((k) => k.toUpperCase() === "UV_CACHE_DIR");
    const cache = key ? String(uvEnv[key] || "") : "";
    if (!cache || !root) return null;
    const wheels = path.join(root, "cache", "wheels");
    const localDirs = () => {
      try {
        return [
          wheels,
          ...fs
            .readdirSync(wheels, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => path.join(wheels, entry.name)),
        ];
      } catch {
        return [wheels];
      }
    };
    return bytes.cacheWatch("uv", () => bytes.uvCacheDirs(cache), {
      root,
      env: deps.env || process.env,
      localDists: () => bytes.wheelDistsIn(localDirs()),
    });
  } catch {
    return null;
  }
}

/**
 * The exec options of one uv step that downloads. uv writes every wheel into its cache (`UV_CACHE_DIR`) while it is on the
 * network and only then links it into the environment, so the live line watches both folders and shows the larger one:
 * the network speed during the download, the install after it. The step has the idle and hard limits of a pip step, so a
 * hung uv says so instead of sitting silent.
 */
function uvStep(dir, env) {
  const cache = env && env.UV_CACHE_DIR ? [env.UV_CACHE_DIR] : [];
  return { watch: [...cache, dir], env, combine: "max", limit: "pip" };
}

/**
 * The exec options of a step that draws its own download board (the wheel fetch of scripts/fetch-file.cjs): it runs on the
 * real console, not behind the live line, so its rows are redrawn in place and the sizes and speeds shown are the board's
 * own. (A watched folder is no measure here: the pool reserves a wheel's full size on disk before its bytes arrive.)
 */
function boardStep(env) {
  return { env, board: true };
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
  const rows = planRows(manifest, envs, root, facts, deps, mode, args.now);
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
  for (const line of renderPlan(rows, { width: lineWidth(deps.env || process.env) })) out(line);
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
  // `bytes` is what crossed the network and `unpacked` what an install grew on disk (scripts/verified-stamp.cjs tally): a
  // venv's size is disk, never a download, so it goes to `unpacked` and the closing table never reads it as one.
  const counts = { installed: 0, kept: 0, skipped: 0, bytes: 0, unpacked: 0 };
  const skippedRows = [];
  let failed = 0;
  const began = now();
  // The record of this run (scripts/setup-ledger.cjs): what became of each training item, with the newest version that
  // was seen, when, and by which run; and where it lives (the install inventory). A later stage of the same run (or a
  // second run on the same PC) trusts it and neither checks nor downloads the item again. Only on a real PC, or where a
  // test injects `deps.ledger`; best effort, never a reason to fail.
  const ledger =
    deps.ledger !== undefined
      ? deps.ledger
      : realPc(deps)
        ? (() => {
            try {
              return require("./setup-ledger.cjs");
            } catch {
              return null;
            }
          })()
        : null;
  const runId = String((deps.env || process.env).FRIDAY_RUN_ID || "");
  const checkedBefore = (id) => {
    try {
      return Boolean(
        ledger &&
        runId &&
        ledger.checkedThisRun(id, runId, { root }) &&
        ledger.inventoryStatus(id, { root }) === "ok",
      );
    } catch {
      return false;
    }
  };
  const remember = (id, { state = "verified", action, version, newest, reason, place, kind }) => {
    try {
      if (!ledger) return;
      ledger.setItem(
        id,
        {
          state,
          stage: "training",
          kind: kind || "training-env",
          version: version || "",
          reason: reason || "",
          action,
          newest: newest || "",
          checkedAt: new Date(now()).toISOString(),
          runId,
        },
        { root, now: now() },
      );
      if (state === "verified" && place)
        ledger.recordInventory(
          id,
          { kind: kind || "training-env", version, path: place, home: "friday-training" },
          { root, now: now() },
        );
    } catch {
      /* the record is best effort */
    }
  };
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
  const runUv = (label, stepArgs, dir) => {
    const watch = uvCacheBytes(root, uvEnv, deps);
    const r = exec(label, stepArgs, uvStep(dir, uvEnv));
    try {
      if (watch && r && !r.error && r.status === 0) watch.finish();
    } catch {
      /* a counter that fails only means a smaller number */
    }
    return r;
  };
  // CUDA torch: planned only on a real run (an injected `exec` without a `probe` keeps the CPU locks, like the Python lookup).
  const policy = gpuTorchPolicy(manifest);
  const probe = deps.probe || (deps.exec ? null : defaultProbe(root));
  const card = probe ? torchCard(facts.gpus) : null;
  const torchTags = new Map();
  let driverCuda;
  // One CUDA tag for the whole PC (resolved on the first need, once per run): every environment that takes a CUDA torch
  // is offered it first. `null` keeps the per-environment pick (no card, no common tag, the probe could not run).
  let pcTag;
  const pcTagOf = () => {
    if (pcTag !== undefined) return pcTag;
    pcTag = null;
    if (!card || !uv || !probe) return pcTag;
    const wants = new Map();
    for (const e of envs) {
      const lockPath = e.lock ? path.join(repoRoot, e.lock) : "";
      const cudaEnv =
        e.kit === "trainer" || e.gpuTorch === "runtime" || indexTagOf((e.indexUrl || [])[0]);
      if (!cudaEnv) continue;
      const minor = minorOf(e.kit === "trainer" ? e.spec?.install?.python : e.python);
      if (!minor) continue;
      let names = ["torch"];
      try {
        if (lockPath) names = torchPackagesOf(readFile(lockPath, "utf8"), policy.packages);
      } catch {
        names = ["torch"];
      }
      const have = wants.get(minor) || new Set();
      (names.length ? names : ["torch"]).forEach((n) => have.add(n));
      wants.set(minor, have);
    }
    if (!wants.size) return pcTag;
    if (driverCuda === undefined)
      driverCuda = deps.driverCuda !== undefined ? deps.driverCuda : readDriverCuda(deps);
    const common = resolveCommonTorchTag(
      { card, policy, uv, platform, run: probe, driverCuda, available: deps.cudaTags },
      [...wants].map(([minor, names]) => ({ minor, packages: [...names] })),
    );
    if (common.tag) {
      pcTag = common.tag;
      log(
        `ok one CUDA tag for this PC: ${pcTag} (driver ${card.driver}, Python ${[...wants.keys()].join(" and ")})`,
      );
    } else if (common.reason) {
      log(
        `NOTE one CUDA tag for this PC was not found (${common.reason}); each environment picks its own`,
      );
    }
    return pcTag;
  };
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
            preferred: pcTagOf(),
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
  // A kit that is built (kept or installed now) is settled under both ids: its own, and the one the environment check records
  // an unbuilt kit under (other:training-kit-<name>), so step 11 never lists a kit step 10 just built.
  const clearKit = (env) => {
    clear(noticeId(env));
    clear(`other:training-kit-${env.name}`);
  };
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
            findPython(dir, {
              ...deps,
              minor: wanted,
              uv,
              exec: defaultExec,
              platform,
              log,
              otherPythonRoads: true,
            }));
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
    const id = `training:${spec.env}`;
    const dir = envDirOf(root, env);
    if (row.status === "skipped") {
      skip(env, row.reason);
      return;
    }
    const inPlace = row.status === "installed";
    if (inPlace && checkedBefore(id)) {
      counts.kept += 1;
      result.results.push({ env: spec.env, status: "kept" });
      return;
    }
    if (!inPlace) {
      const brain = result.results.find((x) => x.env === "friday-train-brain");
      if (brain && brain.status !== "installed" && brain.status !== "kept") {
        skip(env, "only with friday-train-brain, which was not installed");
        return;
      }
    }
    const minor = minorOf(spec.install.python);
    // A new environment is built on the CUDA torch straight away (no CPU torch is installed and thrown away); one that is
    // in place keeps what it has and is only upgraded when the newest stable LLaMA-Factory is newer.
    const interpreter = inPlace ? null : interpreterFor(minor);
    const pick = inPlace
      ? { none: true }
      : alignPick(minor, ["torch"], torchTagFor(minor, ["torch"]));
    if (pick.reason) gpuNotice(env, pick.reason, "PyPI's torch is used");
    const lf = ensureLlamaFactory(spec, root, {
      ...deps,
      exec,
      uv,
      platform,
      uvEnv,
      newest: deps.newest?.[LLAMAFACTORY_ID] || "",
      interpreter: interpreter ? interpreter.path : "",
      gpuTorch: pick.tag
        ? { tag: pick.tag, version: pick.version, driver: card?.driver, policy, specs: pick.specs }
        : null,
    });
    if (lf.status === "failed") {
      counts.skipped += 1;
      skippedRows.push({ item: label, reason: lf.reason });
      log(
        `NOTE ${spec.env}: ${lf.reason}; the optional LLaMA-Factory trainer ${inPlace ? "was not upgraded" : "stays unavailable"}, run setup:training again`,
      );
      record({
        id: LLAMAFACTORY_NOTICE,
        kind: "tool",
        stage: 10,
        label,
        reason: String(lf.reason).slice(0, 280),
        repair: "npm run setup:training",
      });
      remember(id, { state: "failed", reason: lf.reason, newest: deps.newest?.[LLAMAFACTORY_ID] });
      result.results.push({ env: spec.env, status: "skipped", reason: lf.reason });
      if (strict) failed += 1;
      return;
    }
    if (lf.note) log(`NOTE ${spec.env}: ${lf.note}`);
    clear(LLAMAFACTORY_NOTICE);
    if (lf.status === "kept") counts.kept += 1;
    else {
      counts.installed += 1;
      // Unpacked on disk, not downloaded (the run's network counter carries the download).
      counts.unpacked += (deps.dirBytes || dirBytes)(dir, deps) || Number(env.sizeBytes || 0);
    }
    // Only an install or an upgrade is announced; an environment that is already the newest says nothing.
    if (lf.status === "installed")
      log(
        `ok ${spec.env}: installed (LLaMA-Factory ${lf.version || "newest stable"}${pick.tag ? `, CUDA torch ${pick.tag}` : ""})`,
      );
    else if (lf.status === "updated")
      log(`ok ${spec.env}: LLaMA-Factory ${lf.from || "older"} -> ${lf.version}`);
    if (inPlace) ensureGpuTorch(env, dir);
    remember(id, {
      action: lf.status === "installed" ? "install" : lf.status === "updated" ? "update" : "reuse",
      version: lf.version,
      newest: lf.newest || deps.newest?.[LLAMAFACTORY_ID],
      place: path.join(dir, "friday-env.json"),
    });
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
  const DAY_MS = 24 * 60 * 60 * 1000;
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
    const recordFile = path.join(dir, "friday-env.json");
    let saved = {};
    try {
      saved = JSON.parse(readFile(recordFile, "utf8")) || {};
    } catch {
      saved = {};
    }
    const python = pythonOf(dir, platform);
    const have = packageVersionOf(python, "torch", deps);
    // Asked once a day, not on every run: a CUDA build recorded for this card and driver within a day, and still the torch
    // that is installed (a pip install by hand is noticed), is the answer; the PyTorch index is not probed again.
    const sameDriver = !saved.gpuTorch?.driver || saved.gpuTorch.driver === card.driver;
    const fresh = Date.parse(saved.gpuTorch?.checkedAt || "") > now() - DAY_MS;
    if (
      saved.gpuTorch?.tag &&
      saved.gpuTorch.version &&
      sameDriver &&
      fresh &&
      (!have || have === saved.gpuTorch.version)
    ) {
      clear(GPU_TORCH_NOTICE(env.name));
      return;
    }
    const pick = alignPick(
      minorOf(env.python),
      packages,
      torchTagFor(minorOf(env.python), packages),
    );
    if (pick.none) return;
    if (!pick.tag) return gpuNotice(env, pick.reason);
    const checkedAt = new Date(now()).toISOString();
    const keepRecord = (patch) => {
      try {
        writeFile(
          recordFile,
          `${JSON.stringify({ ...saved, gpuTorch: { ...patch, driver: card.driver, checkedAt } }, null, 2)}\n`,
        );
      } catch {
        /* the next run checks again */
      }
    };
    // The build that is there: the recorded one, else what is installed. Reinstalled only when it is another index tag
    // or an older torch of the same tag (a real version compare), or when what is installed is not the recorded build.
    // A record from before versions were kept (a tag only) counts as the current build until the installed torch is readable.
    const current =
      (saved.gpuTorch?.tag === pick.tag && (have || saved.gpuTorch.version || pick.version)) || "";
    if (current && !isNewer(pick.version, current) && (!have || !isNewer(pick.version, have))) {
      keepRecord({ tag: pick.tag, version: have || current, newest: pick.version });
      clear(GPU_TORCH_NOTICE(env.name));
      return;
    }
    // The big wheels come ahead through the shared folder (a real run, or a test that asks for it); the overlay below then
    // only fills in what is still missing, and does not reinstall what the folder put in.
    const ahead =
      probe && (!deps.exec || deps.largeWheels)
        ? preloadOverlayWheels({
            uv,
            env,
            dir,
            python,
            platform,
            root,
            exec,
            uvEnv,
            log,
            exists: deps.exists || fs.existsSync,
            readFile: readFile || fs.readFileSync,
            run: probe,
            probeTags: deps.probeTags,
            packages,
            specs: pick.specs,
            tag: pick.tag,
            policy,
          })
        : 0;
    const r = runUv(
      `${env.name} torch ${pick.tag}`,
      torchOverlayArgs(uv, python, pick.tag, packages, policy, ahead > 0, pick.specs),
      dir,
    );
    if (!r || r.error || r.status !== 0) {
      return gpuNotice(
        env,
        `the CUDA torch install (${pick.tag}) failed${r && r.status !== undefined && r.status !== null ? ` (exit ${r.status})` : ""}`,
      );
    }
    keepRecord({ tag: pick.tag, version: pick.version, newest: pick.version });
    clear(GPU_TORCH_NOTICE(env.name));
    log(
      `ok ${env.name}: CUDA torch ${pick.version} (driver CUDA ${driverCuda || "from the driver table"})`,
    );
  };

  // The closure of today for one kit, compiled once per run (the plan below and the install share it): `{ fresh, installEnv }`.
  const closures = new Map();
  const freshClosureOf = (env, committedText) => {
    if (closures.has(env.name)) return closures.get(env.name);
    const compile = deps.compileLock || compileFreshLock;
    const own = indexTagOf((env.indexUrl || [])[0]);
    const wantTag = own ? pcTagOf() : null;
    const tagged =
      wantTag && wantTag !== own ? { ...env, indexUrl: [`${policy.indexBase}/${wantTag}`] } : env;
    let fresh = compile({ uv, env: tagged, lockText: committedText, platform, run: probe });
    let installEnv = env;
    if (fresh.ok) installEnv = tagged;
    else if (tagged !== env) {
      log(
        `NOTE ${env.name}: the closure for ${wantTag} was not compiled (${fresh.reason}); the lock's own ${own} is tried`,
      );
      fresh = compile({ uv, env, lockText: committedText, platform, run: probe });
    }
    const made = { fresh, installEnv };
    closures.set(env.name, made);
    return made;
  };
  // The CUDA torch a kit gets instead of its lock's CPU torch (the same rule the install below follows), or null.
  // The torch every CUDA kit of one Python minor and tag is held to: the CUDA torch the brain kit takes this run (its
  // closure compiled for the PC's tag, or the build it keeps), so voice, memory and brain install ONE wheel, downloaded
  // once. "" when no brain kit of that minor and tag is in this run (each overlay then takes the newest of the tag).
  const keptTorch = new Map();
  const kitTorchFor = (minor, tag) => {
    const key = `${minor}|${tag}`;
    if (keptTorch.has(key)) return keptTorch.get(key);
    let version = "";
    for (const e of envs) {
      if (version) break;
      if (e.kit === "trainer" || !indexTagOf((e.indexUrl || [])[0]) || minorOf(e.python) !== minor)
        continue;
      const row = rows.find((r) => r.env === e.name);
      if (!row || row.status === "skipped") continue;
      if (row.status === "installed" && checkedBefore(`training:${e.name}`)) {
        const have = packageVersionOf(pythonOf(envDirOf(root, e), platform), "torch", deps);
        if (closureTorch(`torch==${have} `, tag)) version = have;
        continue;
      }
      let committed = "";
      try {
        committed = String(readFile(path.join(repoRoot, e.lock), "utf8"));
      } catch {
        committed = "";
      }
      if (!committed || !probe || !uv) continue;
      const made = freshClosureOf(e, committed);
      if (made.fresh && made.fresh.ok) version = closureTorch(made.fresh.text, tag);
    }
    keptTorch.set(key, version);
    return version;
  };
  // A pick held to that torch when it is another version than the newest of the tag and still resolves with the kit's
  // torch packages (uv pip compile on the tag's index); otherwise the newest stays and the line says why.
  const alignPick = (minor, names, pick) => {
    if (!pick || !pick.tag || !names.includes("torch")) return pick;
    const version = kitTorchFor(minor, pick.tag);
    if (!version || version === pick.version) return pick;
    const specs = heldTorchSpecs(names, version);
    const held = probeTorchTag({
      uv,
      minor,
      platform,
      tag: pick.tag,
      packages: specs,
      policy,
      run: probe,
    });
    if (!held.ok) {
      log(
        `NOTE the brain kit's torch ${version} does not resolve with ${names.join(", ")} for Python ${minor}; the newest ${pick.version} is used`,
      );
      return pick;
    }
    return { ...pick, version: held.version, specs };
  };
  const gpuOf = (env, lockText) => {
    if (env.gpuTorch !== "runtime" || !card || !uv) return null;
    const names = torchPackagesOf(lockText, policy.packages);
    const minor = minorOf(env.python);
    const pick = names.length ? alignPick(minor, names, torchTagFor(minor, names)) : { none: true };
    return pick.tag ? { ...pick, names } : null;
  };
  // One download plan for the whole run, before the first kit: every distinct large wheel of every kit that will be
  // installed (by exact file name, the Python ABI in it), fetched together into the shared folder. No kit then downloads a
  // large wheel by itself, and a wheel two kits share (the same torch for the same Python) is fetched once.
  if (probe && uv && (!deps.exec || deps.largeWheels)) {
    try {
      const kits = [];
      for (const row of rows) {
        const env = envs.find((e) => e.name === row.env);
        if (!env || env.kit === "trainer" || row.status === "skipped" || row.status === "installed")
          continue;
        let committedText = "";
        try {
          committedText = String(readFile(path.join(repoRoot, env.lock), "utf8"));
        } catch {
          continue;
        }
        if (checkedBefore(`training:${env.name}`)) continue;
        const dir = envDirOf(root, env);
        const { fresh, installEnv } = freshClosureOf(env, committedText);
        const lockText = fresh.ok ? fresh.text : committedText;
        const tags = plannedTags(pythonOf(dir, platform), {
          env,
          platform,
          probe: deps.probeTags,
        });
        const listed = [...(installEnv.indexUrl || []), ...(installEnv.extraIndexUrls || [])];
        const gpu = gpuOf(env, lockText);
        const kit = {
          name: env.name,
          tags,
          indexes: listed.length ? listed : ["https://pypi.org/simple"],
          lockText: gpu ? lockWithout(lockText, gpu.names) : lockText,
          overlay: null,
        };
        if (gpu) {
          const overlayLock = compileOverlayLock({
            uv,
            minor: minorOf(env.python),
            platform,
            tag: gpu.tag,
            packages: gpu.specs || gpu.names,
            policy,
            run: probe,
          });
          if (overlayLock)
            kit.overlay = {
              lockText: overlayLock,
              indexes: [`${policy.indexBase}/${gpu.tag}`, policy.defaultIndex],
            };
        }
        kits.push(kit);
      }
      fetchWheelPlan({
        root,
        groups: wheelPlanGroups(kits),
        exec,
        uvEnv,
        log,
        write: deps.writeFile || fs.writeFileSync,
      });
    } catch (error) {
      log(`NOTE the wheel plan could not be made (${error.message}); each kit fetches its own`);
    }
  }

  for (const row of rows) {
    const env = envs.find((e) => e.name === row.env);
    if (!env) continue;
    if (env.kit === "trainer") {
      runTrainer(env, row);
      continue;
    }
    const id = `training:${env.name}`;
    const dir = envDirOf(root, env);
    const recordPath = path.join(dir, "friday-env.json");
    if (row.status === "skipped") {
      skip(env, row.reason, row.deferred ? "NOTE" : "SKIP");
      continue;
    }
    // The closure of today: compiled on this PC from the Inputs of the committed lock (uv pip compile --generate-hashes),
    // once per run. The committed lock is the fallback when it cannot be compiled (offline, no uv, a resolver error).
    const committedFile = path.join(repoRoot, env.lock);
    let committedText = "";
    try {
      committedText = String(readFile(committedFile, "utf8"));
    } catch {
      committedText = "";
    }
    let fresh = null;
    // The env the closure is compiled and installed from: a lock that names a CUDA index (brain: cu126) follows the PC's one
    // CUDA tag, so brain, voice and memory share one stack. The committed lock keeps its own tag as the fallback.
    let installEnv = env;
    if (probe && uv && committedText && !checkedBefore(id)) {
      const made = freshClosureOf(env, committedText);
      fresh = made.fresh;
      installEnv = made.installEnv;
      if (!fresh.ok)
        log(
          `NOTE ${env.name}: the newest closure was not compiled (${fresh.reason}); ${row.status === "installed" ? "the installed one is kept" : `the lock of ${env.lockCompiled} is used`}`,
        );
    }
    const recorded = (() => {
      try {
        return JSON.parse(readFile(recordPath, "utf8")) || {};
      } catch {
        return {};
      }
    })();
    const recordedLock = String(recorded.lockSha256 || "");
    // The lock the kit was installed from (the closure compiled on this PC that the record names, else the committed one):
    // what a newer closure is compared with, pin by pin.
    const installedText = (() => {
      if (recorded.lockSource !== "compiled") return committedText;
      try {
        return String(readFile(compiledLockFile(root, env), "utf8"));
      } catch {
        return "";
      }
    })();
    const freshTag = indexTagOf((installEnv.indexUrl || [])[0]) || "";
    // A record from before the pins were kept: its pins are read from the lock it was installed from, once that lock is
    // proven to be the one the record names (the same SHA-256 of the whole text). An unproven record is compared by the
    // SHA-256 of the whole text, as it was.
    const backfilledPins =
      !recorded.lockPins && installedPinsProven(installedText, recordedLock)
        ? pinsSha(installedText, String(recorded.cudaTag || freshTag))
        : "";
    const recordedPins = String(recorded.lockPins || backfilledPins);
    // A newer closure is one that installs other packages: other pins, or another CUDA tag. The compiled text alone changes
    // when a release gains a wheel file (a new hash line), which installs nothing new.
    const newerClosure = Boolean(
      fresh &&
      fresh.ok &&
      (recordedPins
        ? pinsSha(fresh.text, freshTag) !== recordedPins
        : fresh.sha256 !== recordedLock),
    );
    const changes = newerClosure && installedText ? pinChanges(installedText, fresh.text) : [];
    // What makes the closure newer, in words: the pins that moved, the CUDA tag that moved, or (a record from before the
    // pins were kept) a text that changed with the same pins.
    const recordedTag = String(recorded.cudaTag || (backfilledPins ? freshTag : ""));
    const tagMoved = newerClosure && Boolean(recordedPins) && recordedTag !== freshTag;
    const changeWhy = changes.length
      ? `${countText(changes.length, "package")} changed`
      : tagMoved
        ? `CUDA ${recordedTag || "none"} -> ${freshTag || "none"}`
        : "the same pins";
    if (row.status === "installed" && !newerClosure) {
      counts.kept += 1;
      clearKit(env);
      result.results.push({ env: env.name, status: "kept" });
      // Every kit of the plan table gets its result line; a kept one names the lock it keeps.
      log(
        `ok ${env.name}: kept (lock ${(recordedLock || env.lockSha256).slice(0, 12)}, ${countText(pinsOf(installedText).length || env.packages.length, "package")})`,
      );
      // The pins read from a proven older record are written into it, so the next run uses the pin rule directly.
      if (backfilledPins) {
        try {
          writeFile(
            recordPath,
            `${JSON.stringify(
              {
                ...recorded,
                lockPins: backfilledPins,
                ...(recordedTag ? { cudaTag: recordedTag } : {}),
              },
              null,
              2,
            )}\n`,
          );
        } catch {
          /* the next run proves the lock again */
        }
      }
      // Already checked by an earlier stage of this run on this PC: not looked at again.
      if (checkedBefore(id)) continue;
      ensureGpuTorch(env, dir);
      remember(id, {
        action: "reuse",
        version: `lock ${(recordedLock || env.lockSha256).slice(0, 12)}`,
        newest: `lock ${(fresh && fresh.ok ? fresh.sha256 : recordedLock || env.lockSha256).slice(0, 12)}`,
        place: recordPath,
      });
      continue;
    }
    if (row.status === "installed" && newerClosure)
      log(
        `NOTE ${env.name}: a newer closure (${changes.length ? `${changeWhy}: ${pinChangeText(changes)}` : changeWhy})`,
      );
    // What is installed from: the closure compiled now, else the committed lock (its SHA-256 must match the manifest).
    const compiledNow = Boolean(fresh && fresh.ok);
    let lockFile = compiledNow ? compiledLockFile(root, env) : committedFile;
    let lockText = compiledNow ? fresh.text : committedText;
    let actual = "";
    try {
      if (compiledNow) {
        mkdir(path.dirname(lockFile), { recursive: true });
        writeFile(lockFile, lockText);
        actual = fresh.sha256;
      } else {
        if (!committedText) throw new Error("the file is empty or missing");
        actual = lockSha256(committedFile, readFile);
      }
    } catch (error) {
      fail(env, `lock file cannot be read (${error.message})`);
      continue;
    }
    if (!compiledNow && actual !== env.lockSha256) {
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
    const started = now();
    let bad = "";
    // An environment folder that is already there but is not the installed locked one (another lock, another Python minor,
    // an interpreter that does not start, an install that was interrupted) is recreated with `--clear`, so nothing of an
    // older closure stays in it.
    const rebuild = (deps.exists || fs.existsSync)(pythonOf(dir, platform));
    // On a PC with an NVIDIA card the CUDA torch is resolved first and installed instead of the lock's CPU torch, so the
    // CPU wheels are never downloaded and thrown away.
    const gpu = gpuOf(env, lockText);
    let tempLock = "";
    let compiledUsed = compiledNow;
    let installLock = lockFile;
    try {
      mkdir(path.dirname(dir), { recursive: true });
      installLock = lockFile;
      if (gpu) {
        tempLock = path.join(path.dirname(dir), `.${env.name}.lock.txt`);
        writeFile(tempLock, lockWithout(lockText, gpu.names));
        installLock = tempLock;
      }
      const steps = uvCommands(
        uv,
        installEnv,
        dir,
        installLock,
        platform,
        interpreter ? interpreter.path : "",
        rebuild,
      );
      for (const step of steps) {
        // The large wheels come ahead through the parallel pool (a real run, or a test that asks for it).
        if (step.label === `${env.name} packages` && (!deps.exec || deps.largeWheels)) {
          preloadLargeWheels({
            uv,
            env: installEnv,
            dir,
            lockFile: installLock,
            python: pythonOf(dir, platform),
            platform,
            root,
            exec,
            uvEnv,
            log,
            exists: deps.exists || fs.existsSync,
            readFile: readFile || fs.readFileSync,
          });
        }
        const r = runUv(step.label, step.args, dir);
        if (!r || r.error || r.status !== 0) {
          bad = `${step.label} failed${r && r.error ? ` (${r.error.message})` : r && r.status !== undefined && r.status !== null ? ` (exit ${r.status})` : ""}`;
          break;
        }
      }
      // The closure compiled now did not install: the committed lock (hash-checked against the manifest) goes in instead.
      if (
        bad &&
        compiledNow &&
        committedText &&
        lockSha256(committedFile, readFile) === env.lockSha256
      ) {
        log(
          `NOTE ${env.name}: the closure compiled now did not install (${bad}); the lock of ${env.lockCompiled} is used`,
        );
        bad = "";
        compiledUsed = false;
        lockFile = committedFile;
        lockText = committedText;
        installLock = committedFile;
        installEnv = env;
        if (gpu) {
          writeFile(tempLock, lockWithout(lockText, gpu.names));
          installLock = tempLock;
        }
        for (const step of uvCommands(
          uv,
          env,
          dir,
          installLock,
          platform,
          interpreter ? interpreter.path : "",
          true,
        )) {
          const r = runUv(step.label, step.args, dir);
          if (!r || r.error || r.status !== 0) {
            bad = `${step.label} failed${r && r.error ? ` (${r.error.message})` : r && r.status !== undefined && r.status !== null ? ` (exit ${r.status})` : ""}`;
            break;
          }
        }
      }
      let gpuDone = false;
      if (!bad && gpu) {
        // The CUDA torch comes through the shared wheel folder like every other large wheel (the lock above has no torch
        // left in it, so the packages step fetched none): files the plan already put there are only checked.
        if (probe && (!deps.exec || deps.largeWheels))
          preloadOverlayWheels({
            uv,
            env,
            dir,
            python: pythonOf(dir, platform),
            platform,
            root,
            exec,
            uvEnv,
            log,
            exists: deps.exists || fs.existsSync,
            readFile: readFile || fs.readFileSync,
            run: probe,
            probeTags: deps.probeTags,
            packages: gpu.names,
            specs: gpu.specs,
            tag: gpu.tag,
            policy,
          });
        const r = runUv(
          `${env.name} torch ${gpu.tag}`,
          torchOverlayArgs(
            uv,
            pythonOf(dir, platform),
            gpu.tag,
            gpu.names,
            policy,
            true,
            gpu.specs,
          ),
          dir,
        );
        gpuDone = Boolean(r) && !r.error && r.status === 0;
        if (!gpuDone) {
          // No CUDA build installed: the lock's own CPU torch goes in, and the notice says so.
          const cpu = uvCommands(
            uv,
            env,
            dir,
            lockFile,
            platform,
            interpreter ? interpreter.path : "",
          )[1];
          const again = runUv(cpu.label, cpu.args, dir);
          if (!again || again.error || again.status !== 0) bad = `${cpu.label} failed`;
          else
            gpuNotice(
              env,
              `the CUDA torch install (${gpu.tag}) failed${r && r.status !== undefined && r.status !== null ? ` (exit ${r.status})` : ""}`,
            );
        }
      }
      if (!bad) {
        mkdir(dir, { recursive: true });
        const pyPath = pythonOf(dir, platform);
        const pyVersion = pythonVersionOf(pyPath, deps);
        const stamp = new Date(now()).toISOString();
        writeFile(
          recordPath,
          `${JSON.stringify(
            {
              name: env.name,
              lockSha256: compiledUsed ? fresh.sha256 : env.lockSha256,
              // The pins it installs, with the CUDA tag, for the committed lock as much as for a compiled one: the next
              // run keeps the kit when a compiled closure brings the same pins.
              lockPins: pinsSha(lockText, indexTagOf((installEnv.indexUrl || [])[0]) || ""),
              ...(compiledUsed ? { lockSource: "compiled" } : {}),
              ...(indexTagOf((installEnv.indexUrl || [])[0])
                ? { cudaTag: indexTagOf((installEnv.indexUrl || [])[0]) }
                : {}),
              ...(pyVersion ? { python: { version: pyVersion, path: pyPath } } : {}),
              ...(gpuDone
                ? {
                    gpuTorch: {
                      tag: gpu.tag,
                      version: gpu.version,
                      newest: gpu.version,
                      driver: card.driver,
                      checkedAt: stamp,
                    },
                  }
                : {}),
              installedAt: stamp,
            },
            null,
            2,
          )}\n`,
        );
        if (gpuDone) {
          clear(GPU_TORCH_NOTICE(env.name));
          log(
            `ok ${env.name}: CUDA torch ${gpu.version} (driver CUDA ${driverCuda || "from the driver table"})`,
          );
        }
      }
    } catch (error) {
      bad = error.message;
    }
    if (tempLock) {
      try {
        (deps.remove || ((f) => fs.rmSync(f, { force: true })))(tempLock);
      } catch {
        /* a scratch lock that stays is overwritten next run */
      }
    }
    const secs = Math.max(0, Math.round((now() - started) / 1000));
    if (bad) {
      fail(env, `${bad}; the environment is not usable, run setup:training again`);
      remember(id, { state: "failed", reason: bad });
      continue;
    }
    clearKit(env);
    // An update counts with the installs (the tally has no column of its own), but its line says what it was.
    counts.installed += 1;
    // What the install really put on disk (unpacked, not downloaded: uv links most of it from its cache, and the run's own
    // network counter carries the download); the manifest's estimate only when the folder cannot be measured.
    counts.unpacked += (deps.dirBytes || dirBytes)(dir, deps) || Number(env.sizeBytes || 0);
    // A kit that was installed and is rebuilt on a newer closure is an update, never called a first install.
    const updated = rebuild && compiledUsed && row.status === "installed" && newerClosure;
    log(
      updated
        ? `ok ${env.name}: updated to the newest closure in ${secs}s (${changeWhy})`
        : `ok ${env.name}: installed in ${secs}s (~${gb(env.sizeBytes)}, ${countText(env.packages.length, "package")})`,
    );
    result.results.push({ env: env.name, status: "installed", seconds: secs });
    // An env planned with the CUDA torch got it with the install (and its record); only a plain one is looked at here.
    if (!gpu) ensureGpuTorch(env, dir);
    remember(id, {
      action: rebuild ? "update" : "install",
      version: `lock ${(compiledUsed ? fresh.sha256 : env.lockSha256).slice(0, 12)}`,
      newest: `lock ${(compiledNow ? fresh.sha256 : env.lockSha256).slice(0, 12)}`,
      place: recordPath,
    });
  }

  // The pinned converter the fine-tune flow needs (the Lite kit has no torch, so it belongs to every PC's kit).
  const wantsConverter = !args.envs.length || envs.some((e) => e.kit === "lite");
  if (wantsConverter && manifest.ggufConvert) {
    const spec = manifest.ggufConvert;
    const id = "training:convert-script";
    const place = path.join(root, ...String(spec.script || CONVERT_NAME).split("/"));
    const newestTag = String(deps.newestLlamaTag || "");
    // The newest llama.cpp tag this run read is written down once (ledger id training:llama-cpp), next to the pin it was
    // compared with, so a later stage or Doctor reads it and does not ask GitHub again.
    if (newestTag)
      remember("training:llama-cpp", {
        action: bNumber(newestTag) > bNumber(spec.tag) ? "update" : "reuse",
        version: spec.tag,
        newest: newestTag,
        kind: "training-tool",
      });
    // The pin is a documented cap (config/version-caps.json gguf-converter-llama-tag): the kernel runs only the files whose
    // SHA-256 it knows. The newest llama.cpp tag is read once per run and compared by its b-number, so a pin that fell
    // behind is named here instead of waiting for `caps:check`, with the plain reason it stays and the one command that
    // moves it; the pin itself is moved only by the owner (see the cap), never by setup.
    if (newestTag && bNumber(newestTag) > bNumber(spec.tag)) {
      log(
        `NOTE ${CONVERT_NAME}: pinned to llama.cpp ${spec.tag}, the newest is ${newestTag}; it stays on purpose because the kernel runs only converter files whose SHA-256 is recorded (kernel/finetune_lora.py), and a newer tag needs a new record of every file, written by the owner (the change step of config/version-caps.json gguf-converter-llama-tag)`,
      );
    }
    if (checkedBefore(id)) {
      counts.kept += 1;
    } else {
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
        remember(id, { state: "failed", reason: converter.reason, kind: "training-tool" });
        if (strict) failed += 1;
      } else {
        clear("tool:training-convert-script");
        // Only a download is announced; a converter that is in place and matches its pin says nothing.
        if (converter.status === "downloaded")
          log(`ok ${CONVERT_NAME}: downloaded (pinned SHA-256 checked)`);
        remember(id, {
          action: converter.status === "downloaded" ? "install" : "reuse",
          version: spec.tag,
          newest: newestTag,
          place,
          kind: "training-tool",
        });
      }
    }
  }

  // The hash locks are capped (config/version-caps.json training-lock-*): after 30 days a newer closure is due. The lift
  // is read here too, once, so a setup run says so without waiting for `caps:check`; nothing newer is installed unhashed.
  const staleLocks = (manifest.envs || [])
    .filter((e) => lockAgeDays(e.lockCompiled, now()) > LOCK_MAX_AGE_DAYS)
    .map((e) => e.name);
  if (staleLocks.length) {
    log(
      `NOTE the hash locks of ${staleLocks.join(", ")} were compiled more than ${LOCK_MAX_AGE_DAYS} days ago; recompile them (see config/version-caps.json training-lock-*)`,
    );
  }

  // The other half of the lift of those caps: python-fit chose a newer Python series than the locks were compiled for. It
  // is read once per run (the bootstrap below, or a test's `deps.pythonFit`); the kits stay on their minor until the owner
  // moves it, and this says so instead of waiting for `caps:check`.
  const fitMinor = minorOf(deps.pythonFit && deps.pythonFit.minor);
  if (fitMinor) {
    const behind = [...(manifest.envs || []), manifest.liteKit]
      .filter((e) => e && e.python && isNewer(fitMinor, minorOf(e.python)))
      .map((e) => `${e.name} (Python ${minorOf(e.python)})`);
    if (behind.length)
      log(
        `NOTE python-fit now chooses Python ${fitMinor}; ${behind.join(", ")} stay on the minor their lock was compiled for (see config/version-caps.json training-lock-*)`,
      );
  }

  // FRIDAY's own training wheel cache keeps only the wheels a kit lock still installs (a real run, or a test that asks).
  if (!deps.exec || deps.pruneWheels) {
    const refs = trainingWheelRefs(root, manifest, repoRoot, deps);
    const kitNames = [...(manifest.envs || []), manifest.liteKit]
      .filter((e) => e && e.name)
      .map((e) => e.name);
    const pruned = pruneTrainingWheels(root, refs, kitNames, deps);
    if (pruned.removed.length)
      log(
        `ok training wheel cache: removed ${countText(pruned.removed.length, "wheel")} no kit lock uses any more (${gb(pruned.freedBytes)} freed)`,
      );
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
  // Every Python this kit and the kernel use is one row of the setup ledger (`python:<series>`): series, patch, path, used by.
  if (!deps.exec && !deps.recordPython) {
    try {
      require("./python-runtime.cjs").recordPythonInventory({ base: root });
    } catch {
      /* the inventory is a courtesy record */
    }
  }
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
    // A direct `npm run setup:training` has none of what setup-windows.ps1 exports: the Windows store's roots and proxy.
    await require("./net-env.cjs").prepareNetworkEnv();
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
    // The newest stable versions are read once per run, from their official sources (PyPI JSON for LLaMA-Factory, the
    // llama.cpp release for the converter pin), unless an earlier stage of this run already recorded them.
    const runId = String(process.env.FRIDAY_RUN_ID || "");
    const seen = (id) => {
      try {
        return (
          (runId &&
            root &&
            require("./setup-ledger.cjs").checkedThisRun(id, runId, { root })?.newest) ||
          ""
        );
      } catch {
        return "";
      }
    };
    if (picked.some((e) => e.kit === "trainer") && llamaFactorySpec(manifest)) {
      const have = seen(`training:${llamaFactorySpec(manifest).env}`);
      const newest = have || (await newestOnPypi("llamafactory"));
      if (newest) deps.newest = { [LLAMAFACTORY_ID]: newest };
    }
    if (
      manifest &&
      manifest.ggufConvert &&
      (!parseArgs(argv).envs.length || picked.some((e) => e.kit === "lite"))
    ) {
      const have = seen("training:convert-script");
      const tag = /^b\d+$/.test(have)
        ? have
        : await require("./runners-status.cjs").newestTag("ggml-org/llama.cpp", { root });
      if (/^b\d+$/.test(String(tag || ""))) deps.newestLlamaTag = tag;
    }
    // python-fit's answer (PyPI and the kernel requirements, cached by its own TTL), read once per run for the lock notes.
    if (picked.length) {
      try {
        const fit = await require("./python-fit.cjs").resolve({ root });
        if (fit && fit.source === "network") deps.pythonFit = { minor: fit.minor };
      } catch {
        /* the lift is read by caps:check then */
      }
    }
    process.exitCode = main(argv, deps).code;
  })();
}

module.exports = {
  deferReason,
  etaText,
  preloadLargeWheels,
  preloadOverlayWheels,
  compileOverlayLock,
  wheelPlanGroups,
  fetchWheelPlan,
  plannedTags,
  installWhy,
  trainingWheelRefs,
  pruneTrainingWheels,
  boardStep,
  sharedWheelDir,
  interpreterTags,
  parseArgs,
  defaultRoot,
  selectEnvs,
  lockSha256,
  pinsOf,
  pinsSha,
  installedPinsProven,
  uvCacheBytes,
  pinChanges,
  managedRecordOf,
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
  pruneStaleModules,
  fetchPinnedFile,
  downloadViaCurl,
  pythonVersionOf,
  packageVersionOf,
  newestOnPypi,
  isNewer,
  bNumber,
  lockAgeDays,
  ensureLlamaFactory,
  llamaFactorySpec,
  managedDirsOf,
  dirBytes,
  readGpus,
  freeBytes,
  uvCommands,
  uvChildEnv,
  uvRunEnv,
  uvStep,
  gpuTorchPolicy,
  cudaNumber,
  cudaFromDriver,
  parseDriverCuda,
  readDriverCuda,
  torchCard,
  gpuTagCandidates,
  probeTorchTag,
  installPythonOtherRoads,
  defaultExec,
  resolveTorchTag,
  resolveCommonTorchTag,
  indexTagOf,
  torchPackagesOf,
  lockWithout,
  lockInputs,
  compileFreshLock,
  compiledLockFile,
  torchOverlayArgs,
  closureTorch,
  heldTorchSpecs,
  fetchCudaTags,
  trainerPlan,
  llamaFactoryEnv,
  envDirOf,
  pythonOf,
  main,
};
