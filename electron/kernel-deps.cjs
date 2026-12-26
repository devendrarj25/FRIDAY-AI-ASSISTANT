/**
 * FRIDAY · Python packages of the local AI service after an update.
 *
 * A new version can add a package to kernel/requirements.txt. The installer
 * ships the kernel code but the packages live in the managed Python
 * environment under the FRIDAY folder, which an update does not touch, so a
 * newly required package would be missing until something failed. Once per
 * change of that file (remembered by hash in <root>/updates/kernel-deps.json)
 * this runs `pip install -r` in the background:
 *
 *   - only the owner's managed interpreter is used, never a system one that
 *     could not take the packages;
 *   - nothing is uninstalled or downgraded (plain `install -r`), except
 *     the CPU onnxruntime wheel when a GPU or DirectML build of ONNX Runtime
 *     is installed: it is kept out of the install, and one found beside the
 *     GPU build is replaced by the GPU build again (the guard below, shared
 *     by every pip road of the app);
 *   - a failure is remembered for a day so a broken network does not retry on
 *     every start, and it never blocks or crashes start-up.
 */
const fs = require("node:fs");
const { stopChild, trackOwned, isQuitting } = require("./app-lifecycle.cjs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { isolatedPythonEnv } = require("./python-places.cjs");

const STAMP = path.join("updates", "kernel-deps.json");
const RETRY_AFTER_FAILURE_MS = 24 * 3600_000;
const PIP_TIMEOUT_MS = 20 * 60_000;

/** Same hash for the same requirements: comments, blank lines and CRLF do not count. */
function hashRequirements(file) {
  const lines = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+#.*$/, "").trim())
    .filter((line) => line && !line.startsWith("#"));
  return crypto.createHash("sha256").update(lines.join("\n")).digest("hex");
}

function readStamp(root) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(root, STAMP), "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function writeStamp(root, value) {
  try {
    fs.mkdirSync(path.join(root, "updates"), { recursive: true });
    fs.writeFileSync(path.join(root, STAMP), JSON.stringify(value, null, 2));
  } catch {
    /* the next start decides again */
  }
}

/** The mark inside the environment that the stamp speaks of: an environment that took its place does not carry it. */
const ENV_MARK = ".friday-kernel-deps";
const envDirOf = (python) => {
  const dir = path.dirname(path.dirname(String(python?.executable || python?.exe || "")));
  return fs.existsSync(path.join(dir, "pyvenv.cfg")) ? dir : "";
};

/**
 * Records that `python` holds the packages of this requirements hash: in the stamp, and as a mark in its environment. The
 * environment's place is written relative to the FRIDAY folder, so the record stays true when the folder moves.
 */
function recordCurrent(root, hash, python, now) {
  const dir = envDirOf(python);
  const rel = dir ? path.relative(root, dir) : "";
  const inside = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  let env = "";
  if (inside) {
    try {
      fs.writeFileSync(path.join(dir, ENV_MARK), `${hash}\n`);
      env = rel.split(path.sep).join("/");
    } catch {
      /* a read-only environment: the stamp alone speaks, as before */
    }
  }
  writeStamp(root, {
    hash,
    at: now,
    ...(env ? { env } : { python: python.executable || python.exe }),
  });
}

/** False only when the stamp names an environment that is there and does not carry its mark: another one took its place. */
function markStands(root, stamp) {
  if (typeof stamp.env !== "string" || !stamp.env || /(^|\/)\.\.(\/|$)/.test(stamp.env))
    return true;
  const dir = path.join(root, ...stamp.env.split("/"));
  if (!fs.existsSync(path.join(dir, "pyvenv.cfg"))) return true;
  try {
    return fs.readFileSync(path.join(dir, ENV_MARK), "utf8").trim() === stamp.hash;
  } catch {
    return false;
  }
}

/** What would happen on the next sync, without doing it. */
function status({ root, file, now = Date.now() }) {
  if (!root || !file || !fs.existsSync(file)) return { needed: false, reason: "no requirements" };
  const hash = hashRequirements(file);
  const stamp = readStamp(root);
  if (stamp.hash === hash && markStands(root, stamp))
    return { needed: false, hash, reason: "current" };
  if (stamp.failed?.hash === hash && now - Number(stamp.failed.at || 0) < RETRY_AFTER_FAILURE_MS) {
    return { needed: false, hash, reason: "failed recently", error: stamp.failed.error || "" };
  }
  if (stamp.hash === hash) return { needed: true, hash, reason: "the environment is a new one" };
  return { needed: true, hash, reason: stamp.hash ? "requirements changed" : "not recorded yet" };
}

/**
 * The packages pip really installed, from its own output ("Successfully installed a-1.0 b-2.0"). Empty when pip only
 * found everything "already satisfied": a successful exit alone never means anything changed.
 */
function installedPackages(out) {
  const names = [];
  for (const line of String(out || "").split(/\r?\n/)) {
    const match = /^\s*Successfully installed\s+(.+)$/i.exec(line);
    if (!match) continue;
    for (const token of match[1].trim().split(/\s+/)) {
      const name = token.replace(/-\d[\w.!+]*$/, "");
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

/**
 * Real pip run: resolves { code, out, stdout } and never throws. `out` is the last 4000 characters of both streams (for a
 * log line); `stdout` is the whole standard output (a `pip list --format=json` answer is read from it).
 */
function runPip(exe, args, { timeoutMs = PIP_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let out = "";
    let stdout = "";
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out: out.slice(-4000), stdout });
    };
    let child;
    // Nothing is started inside an app that is closing: pip would outlive her and hold the FRIDAY folder.
    if (isQuitting()) {
      resolve({ code: -3, out: "FRIDAY is closing" });
      return;
    }
    try {
      child = spawn(exe, args, {
        windowsHide: true,
        // Never the program folder or a Portable extraction: a helper that stands there blocks deleting it.
        cwd: require("node:os").tmpdir(),
        env: {
          ...isolatedPythonEnv(process.env),
          PIP_DISABLE_PIP_VERSION_CHECK: "1",
          PYTHONIOENCODING: "utf-8",
        },
      });
    } catch (error) {
      out = String(error?.message || error);
      resolve({ code: -1, out });
      return;
    }
    trackOwned("installer", child, exe);
    const timer = setTimeout(() => {
      out += "\npip timed out";
      try {
        stopChild(child);
      } catch {
        /* already gone */
      }
      finish(-2);
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on("data", (d) => {
      out += d;
      stdout += d;
    });
    child.stderr?.on("data", (d) => (out += d));
    child.on("error", (error) => {
      out += String(error?.message || error);
      finish(-1);
    });
    child.on("close", (code) => finish(code ?? -1));
  });
}

/* ------------------------------------------------------------ the GPU build of ONNX Runtime stays */

/**
 * The one guard every pip road of the app uses (this sync, the speech engine repair, the toolchain's pip tools, the
 * Doctor's repair), and the module setup loads (scripts/setup-python.cjs, through scripts/electron-module.cjs).
 *
 * `onnxruntime-gpu` and `onnxruntime-directml` hold the same `onnxruntime` module as the plain CPU wheel, but pip treats
 * them as different packages: faster-whisper, rapidocr, chromadb, magika, supertonic, onnx-asr, moonshine-voice and
 * piper-tts declare plain `onnxruntime`, so a pip install that resolves dependencies itself puts the CPU wheel over the
 * GPU build's files (the GPU session then falls back to the CPU). With a GPU build in the venv, such an install is
 * resolved once without installing (`--dry-run --report`), the plain wheel is taken out, and the rest is installed as
 * exact `name==version` lines with `--no-deps`. A CPU wheel found beside the GPU build afterwards is removed and the GPU
 * build is put back (from its verified wheel on disk when it is there).
 */
const GPU_ONNX_RUNTIMES = ["onnxruntime-gpu", "onnxruntime-directml"];

/** pip's name rule: case-insensitive, and `-`, `_` and `.` are the same character. */
const pipName = (name) =>
  String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[-_.]+/g, "-");

/**
 * Which ONNX Runtime wheels a venv holds, from `pip list --format=json`: `{ gpu: [{ name, version }], plain }`. Pure.
 * Anything that is not the expected list shape reads as "none installed".
 */
function onnxRuntimesIn(list) {
  const rows = Array.isArray(list) ? list : [];
  const named = (want) => rows.filter((row) => pipName(row?.name) === want);
  return {
    gpu: GPU_ONNX_RUNTIMES.flatMap((want) =>
      named(want).map((row) => ({ name: want, version: String(row.version || "") })),
    ),
    plain: named("onnxruntime").length > 0,
  };
}

/** A pip resolution report (`--dry-run --report`) without the plain `onnxruntime` wheel when a GPU build is installed. Pure. */
function withoutPlainOnnxRuntime(report, installed) {
  if (!installed?.gpu?.length || !Array.isArray(report?.install)) return report;
  return {
    ...report,
    install: report.install.filter(
      (item) => pipName(String(item?.metadata?.name || "")) !== "onnxruntime",
    ),
  };
}

/**
 * The install lines of a resolution report: a direct URL as it is, everything else `name==version`. Pure.
 * `{ specs }`, or `{ unknown: name }` when an item carries no exact version (pip then resolves the set itself).
 */
function exactSpecs(report) {
  const specs = [];
  for (const item of Array.isArray(report?.install) ? report.install : []) {
    const name = String(item?.metadata?.name || "");
    const version = String(item?.metadata?.version || "");
    const url = String(item?.download_info?.url || "");
    if (item?.is_direct && url && !item?.download_info?.vcs_info) specs.push(url);
    else if (name && version) specs.push(`${name}==${version}`);
    else return { unknown: name || "a package" };
  }
  return { specs };
}

/** pip options that say where wheels come from or how pip behaves; they stay on the exact `--no-deps` install. */
const KEPT_FLAGS = new Set([
  "--disable-pip-version-check",
  "--prefer-binary",
  "--no-cache-dir",
  "--no-index",
  "--user",
  "--quiet",
  "-q",
  "--force-reinstall",
]);
const KEPT_WITH_VALUE = new Set([
  "--index-url",
  "-i",
  "--extra-index-url",
  "--find-links",
  "-f",
  "--trusted-host",
  "--only-binary",
  "--timeout",
  "--retries",
]);
/** Options whose value is dropped with them: the requirements file and the upgrade strategy are replaced by exact lines. */
const DROPPED_WITH_VALUE = new Set([
  "-r",
  "--requirement",
  "-c",
  "--constraint",
  "--upgrade-strategy",
]);

/** The options of a `pip install` argument list (after `install`) that the exact install keeps. Pure. */
function keptPipOptions(args) {
  const kept = [];
  const list = Array.isArray(args) ? args.map(String) : [];
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i];
    const [flag] = arg.split("=", 1);
    if (KEPT_FLAGS.has(arg)) kept.push(arg);
    else if (KEPT_WITH_VALUE.has(flag)) {
      if (arg.includes("=")) kept.push(arg);
      else if (i + 1 < list.length) kept.push(arg, list[(i += 1)]);
    } else if (DROPPED_WITH_VALUE.has(flag) && !arg.includes("=")) i += 1;
  }
  return kept;
}

/** `{ exe, prefix }` from either shape the app uses: `{ exe, prefix }` or `[exe, prefix]`. */
function pythonOf(python) {
  if (Array.isArray(python)) return { exe: python[0], prefix: python[1] || [] };
  return python?.exe ? { exe: python.exe, prefix: python.prefix || [] } : null;
}

/**
 * The site-packages folders of a Python, from its interpreter path (`executable`, else `exe`): a Windows venv or the
 * embedded runtime (`<dir>/Lib/site-packages` beside or above the interpreter) and a POSIX venv
 * (`<venv>/lib/python3.x/site-packages`). Only folders that exist. Never throws.
 */
function sitePackagesOf(python, fsx = fs) {
  const py = pythonOf(python);
  const exe = String((python && !Array.isArray(python) && python.executable) || py?.exe || "");
  if (!exe || !path.isAbsolute(exe)) return [];
  const dir = path.dirname(exe);
  const found = [];
  for (const base of [dir, path.dirname(dir)]) {
    found.push(path.join(base, "Lib", "site-packages"));
    try {
      for (const entry of fsx.readdirSync(path.join(base, "lib"))) {
        if (/^python\d/.test(String(entry)))
          found.push(path.join(base, "lib", String(entry), "site-packages"));
      }
    } catch {
      /* no POSIX lib folder */
    }
  }
  return [...new Set(found)].filter((folder) => {
    try {
      return fsx.statSync(folder).isDirectory();
    } catch {
      return false;
    }
  });
}

/**
 * scripts/python-runtime.cjs distInfoVersions (the one reader of `*.dist-info` folder names), from the packaged copy beside
 * the archive (resources/scripts) or the checkout. null when it cannot be loaded.
 */
function defaultDistInfoReader() {
  try {
    const file =
      require("./resource-paths.cjs").resolveResourceFile("scripts/python-runtime.cjs") ||
      path.join(__dirname, "..", "scripts", "python-runtime.cjs");
    const reader = require(file).distInfoVersions;
    return typeof reader === "function" ? reader : null;
  } catch {
    return null;
  }
}

/**
 * What the venv holds, as `pip list` rows `[{ name, version }]`, and where the answer came from: `pip` (one
 * `pip list`), `dist-info` (pip did not answer: the `*.dist-info` folder names of its site-packages, no process started)
 * or `none` (neither could be read). Never throws.
 */
async function readVenvRows(python, capture = runPip, { fsx = fs, readDistInfo } = {}) {
  const py = pythonOf(python);
  if (!py) return { rows: [], source: "none" };
  try {
    const listed = await capture(
      py.exe,
      [...py.prefix, "-m", "pip", "list", "--format=json", "--disable-pip-version-check"],
      { timeoutMs: 120_000 },
    );
    if (listed?.code === 0) {
      const rows = JSON.parse(String(listed.stdout ?? listed.out ?? "[]"));
      if (Array.isArray(rows)) return { rows, source: "pip" };
    }
  } catch {
    /* the folder names below */
  }
  const sites = sitePackagesOf(python, fsx);
  const reader = readDistInfo === undefined ? defaultDistInfoReader() : readDistInfo;
  if (!sites.length || typeof reader !== "function") return { rows: [], source: "none" };
  try {
    const versions = reader(sites, fsx) || {};
    return {
      rows: Object.entries(versions).map(([name, version]) => ({ name, version })),
      source: "dist-info",
    };
  } catch {
    return { rows: [], source: "none" };
  }
}

/**
 * The ONNX Runtime wheels of this Python right now: `{ gpu, plain, plainVersion, cu12Libs, source, unreadable? }`.
 * `pip list` first; when pip does not answer (an error, a 120 s timeout while the disk is scanned), the `*.dist-info`
 * folder names of its site-packages. `unreadable` when neither could be read: the guard then refuses an install rather
 * than run one that could put the CPU wheel over a GPU build. `cu12Libs`: the CUDA 12 runtime wheel the feed build of
 * onnxruntime-gpu needs is installed (PyPI's onnxruntime-gpu is the CUDA 13 build under the same version numbers).
 * Never throws.
 */
async function installedOnnxRuntimes(python, capture = runPip, opts = {}) {
  const { rows, source } = await readVenvRows(python, capture, opts);
  const plainRow = rows.find((row) => pipName(row?.name) === "onnxruntime");
  return {
    ...onnxRuntimesIn(rows),
    plainVersion: plainRow ? String(plainRow.version || "") : "",
    cu12Libs: rows.some((row) => pipName(row?.name) === "nvidia-cuda-runtime-cu12"),
    source,
    ...(source === "none" && pythonOf(python) ? { unreadable: true } : {}),
  };
}

/**
 * The GPU build of ONNX Runtime that setup installed and proved on this PC (runtime/setup-ledger.json, item
 * `package:onnxruntime-gpu`, state verified, recorded for this PC): `{ name, version }`, or null. `ledger` replaces the
 * reader (tests). Never throws.
 */
function provenGpuOnnxRuntime(root, { ledger } = {}) {
  if (!root) return null;
  try {
    let book = ledger;
    if (book === undefined) {
      const file = require("./resource-paths.cjs").resolveResourceFile("scripts/setup-ledger.cjs");
      book = file ? require(file) : null;
    }
    if (!book || typeof book.readLedger !== "function") return null;
    const read = book.readLedger({ root });
    if (read?.stale) return null;
    for (const name of GPU_ONNX_RUNTIMES) {
      const item = read?.items?.[`package:${name}`];
      if (item?.state === "verified") return { name, version: String(item.version || "") };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The arguments (after `install`) a pip road runs, kept clear of the CPU onnxruntime wheel. Resolves
 * `{ args, before, guarded?, nothing? }`: `args` unchanged when no GPU build is installed, the install already pins
 * (`--no-deps`, `--require-hashes`), the closure holds no CPU wheel, or pip could not resolve ahead (the restore after the
 * install still puts the GPU build back then); `nothing` when every package is in place already. `before` is what the
 * venv held, for `restoreGpuOnnxRuntime`. `refuse` (with `reason`) when the venv could be read neither by `pip list` nor
 * by its `*.dist-info` folders: the caller reports it and runs nothing, because an unguarded install could put the CPU
 * wheel over a GPU build. A GPU build setup proved on this PC (`root`, the setup ledger) that is no longer listed counts
 * as `before` (`proven`), so the restore after the install puts it back. Never throws.
 */
async function guardPipInstallArgs({
  python,
  args,
  capture = runPip,
  fsx = fs,
  dir = require("node:os").tmpdir(),
  log = () => {},
  what = "these packages",
  root = "",
  ledger,
  readDistInfo,
}) {
  const list = Array.isArray(args) ? args.map(String) : [];
  let before = await installedOnnxRuntimes(python, capture, {
    fsx,
    ...(readDistInfo !== undefined ? { readDistInfo } : {}),
  });
  if (before.unreadable) {
    const reason = "could not read the installed onnxruntime build";
    log(
      `${what}: not installed: ${reason} (pip list and the site-packages folders did not answer)`,
    );
    return { args: list, before, refuse: true, reason };
  }
  if (!before.gpu.length) {
    const proven = provenGpuOnnxRuntime(root, { ledger });
    if (proven?.version) {
      log(
        `${what}: setup proved ${proven.name} ${proven.version} on this PC and it is no longer installed; it is put back after the install`,
      );
      before = { ...before, gpu: [proven], proven: true };
    }
  }
  const same = { args: list, before };
  const py = pythonOf(python);
  if (!py || !before.gpu.length) return same;
  if (list.some((a) => /^--(no-deps|require-hashes)$/.test(a))) return same;
  const reportFile = path.join(
    dir,
    `friday-pip-report-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`,
  );
  let report = null;
  try {
    fsx.mkdirSync(dir, { recursive: true });
    const dry = await capture(
      py.exe,
      [
        ...py.prefix,
        "-m",
        "pip",
        "install",
        "--dry-run",
        "--quiet",
        "--report",
        reportFile,
        ...list,
      ],
      { timeoutMs: 10 * 60_000 },
    );
    if (dry?.code === 0) report = JSON.parse(String(fsx.readFileSync(reportFile, "utf8")));
  } catch {
    report = null;
  } finally {
    try {
      fsx.rmSync(reportFile, { force: true });
    } catch {
      /* a temporary file */
    }
  }
  if (!Array.isArray(report?.install)) {
    log(
      `${what}: could not be resolved ahead to keep the CPU onnxruntime wheel out; pip installs them and the GPU build is put back after if needed`,
    );
    return same;
  }
  const kept = withoutPlainOnnxRuntime(report, before);
  if (kept.install.length === report.install.length) return same;
  if (!kept.install.length) return { args: [], before, guarded: true, nothing: true };
  const exact = exactSpecs(kept);
  if (!exact.specs) {
    log(
      `${what}: ${exact.unknown} has no exact version in pip's answer; pip resolves the set itself and the GPU build is put back after if needed`,
    );
    return same;
  }
  log(
    `${what}: the CPU onnxruntime wheel is left out (${before.gpu[0].name} is installed); ${exact.specs.length} package${exact.specs.length === 1 ? "" : "s"} installed by exact version`,
  );
  return { args: [...keptPipOptions(list), "--no-deps", ...exact.specs], before, guarded: true };
}

/** The folder setup keeps the verified GPU wheel in (scripts/setup-python.cjs installGpuOnnxRuntime). */
function ortGpuWheelsDir(root) {
  return root ? path.join(root, "temporary", "downloads", "ort-gpu", "wheels") : "";
}

/**
 * The pinned wheel (electron/engine-install.cjs PINNED_WHEELS, SHA-256 from the index) of a GPU build at this exact
 * version: `{ key, dist, version, asset, hashes, indexes, local }` (`hashes`: every verified SHA-256 of the pin), `local` being the verified file in `<root>/temporary/downloads/
 * ort-gpu/wheels` when it is there. `variant` narrows onnxruntime-gpu to one build: `cu12` (the feed build) or `cu13`
 * (PyPI's); without it both pins are read. null when no pin names that version. Never throws.
 */
function pinnedGpuWheel(gpu, { root, engines, fsx = fs, variant } = {}) {
  try {
    const tables = engines || require("./engine-install.cjs");
    const keys =
      gpu?.name === "onnxruntime-directml"
        ? ["onnxruntime-directml"]
        : variant === "cu12"
          ? ["onnxruntime-gpu-cu12"]
          : variant === "cu13"
            ? ["onnxruntime-gpu"]
            : ["onnxruntime-gpu", "onnxruntime-gpu-cu12"];
    const wheels = ortGpuWheelsDir(root);
    let fallback = null;
    for (const key of keys) {
      const pin = tables.PINNED_WHEELS?.[key];
      if (!pin?.version || pin.version !== gpu.version) continue;
      const dist = pin.dist || key;
      if (pipName(dist) !== pipName(gpu.name)) continue;
      const indexes = tables.WHEEL_FEEDS?.[key]?.indexes || [];
      const valid = (pin.assets || []).filter(
        (asset) => /^[a-f0-9]{64}$/.test(String(asset?.sha256 || "")) && asset.name,
      );
      // Every verified hash of the pin: pip picks the wheel of this Python and platform, and any of them matches.
      const hashes = [...new Set(valid.map((asset) => String(asset.sha256)))];
      for (const asset of valid) {
        const file = wheels ? path.join(wheels, asset.name) : "";
        const hit = { key, dist, version: pin.version, asset, hashes, indexes };
        if (file && fsx.existsSync(file)) return { ...hit, local: file };
        fallback = fallback || hit;
      }
    }
    return fallback;
  } catch {
    return null;
  }
}

/**
 * Which onnxruntime-gpu build a venv held: `cu12` when the CUDA 12 runtime wheel the feed build needs is installed
 * (electron/toolchain.cjs detectOrtGpuCu12 reads the same wheel), else `cu13`; the DirectML build has no variant. Pure.
 */
function gpuVariantOf(gpu, ...states) {
  if (pipName(gpu?.name) !== "onnxruntime-gpu") return undefined;
  return states.some((state) => state?.cu12Libs) ? "cu12" : "cu13";
}

/** The setup notice of a GPU build that could not be put back (scripts/setup-notices.cjs), best effort. */
function defaultRestoreNotice(root, gpu, reason) {
  if (!root) return;
  try {
    const file = require("./resource-paths.cjs").resolveResourceFile("scripts/setup-notices.cjs");
    if (!file) return;
    require(file).recordNotice(
      {
        id: `package:${gpu.name}`,
        kind: "package",
        label: `${gpu.name} ${gpu.version}`.trim(),
        reason: `GPU onnxruntime could not be restored: ${reason}`,
        installManagerId: "onnxruntime",
        repair: "node scripts/setup-python.cjs --phase gpu-libs",
      },
      { root, print: false },
    );
  } catch {
    /* the notice is a courtesy; the log line stays */
  }
}

/**
 * After a pip road: when a GPU build was there before (`before`, from guardPipInstallArgs) and the CPU wheel sits beside
 * it now (or the GPU build is gone while setup proved it, `before.proven`, or the caller forces the heal), the GPU build
 * is put back at the same version. The order keeps the module importable whatever fails:
 *   1. the GPU wheel is made ready first: its verified wheel on disk (nothing downloaded), else its pinned wheel fetched
 *      from its index into a temporary folder with the hash, else (only when no pin names the version, and never for the
 *      CUDA 12 feed build, whose name on PyPI is the CUDA 13 build) fetched by name;
 *   2. only then is the CPU wheel uninstalled and the GPU wheel installed offline from that folder;
 *   3. when that install fails, the CPU wheel is installed again so `import onnxruntime` still works, and a setup notice
 *      says the GPU build could not be restored.
 * Nothing fetched means nothing is uninstalled. Resolves `{ restored: false }` (nothing to do) or
 * `{ restored: true, ok, source, reason? }`. Never throws.
 */
async function restoreGpuOnnxRuntime({
  python,
  before,
  root,
  run = runPip,
  capture = runPip,
  fsx = fs,
  engines,
  log = () => {},
  notice = defaultRestoreNotice,
  dir = require("node:os").tmpdir(),
  readDistInfo,
  force = false,
}) {
  const py = pythonOf(python);
  if (!py || !before?.gpu?.length) return { restored: false };
  const gpu = before.gpu[0];
  const now = await installedOnnxRuntimes(python, capture, {
    fsx,
    ...(readDistInfo !== undefined ? { readDistInfo } : {}),
  });
  if (now.unreadable) return { restored: false };
  const gpuGone = !now.gpu.some((row) => pipName(row.name) === pipName(gpu.name));
  if (!now.plain && !(gpuGone && (before.proven || force))) return { restored: false };
  log(
    now.plain
      ? `the CPU onnxruntime wheel sits beside ${gpu.name}; restoring ${gpu.name} ${gpu.version}`
      : `${gpu.name} ${gpu.version} is gone from the venv; restoring it`,
  );
  const pip = (...args) =>
    run(py.exe, [...py.prefix, "-m", "pip", ...args, "--disable-pip-version-check"]);
  const failed = (reason) => {
    log(
      `${gpu.name} ${gpu.version} could not be restored (${reason}); the Install Manager repairs it`,
    );
    notice(root, gpu, reason);
    return { restored: true, ok: false, reason: `${gpu.name} could not be restored` };
  };
  const variant = gpuVariantOf(gpu, before, now);
  const pin = gpu.version ? pinnedGpuWheel(gpu, { root, engines, fsx, variant }) : null;
  const spec = gpu.version ? `${gpu.name}==${gpu.version}` : gpu.name;
  let stage = "";
  try {
    stage = fsx.mkdtempSync(path.join(dir, "friday-ort-gpu-"));
  } catch {
    stage = "";
  }
  try {
    // 1. The GPU wheel, ready before anything is removed.
    let from = "";
    let source = "";
    let lines = [spec];
    if (pin) {
      const req = stage ? path.join(stage, "requirements.txt") : "";
      if (req) {
        const hashes = (pin.hashes?.length ? pin.hashes : [pin.asset.sha256])
          .map((sha) => `--hash=sha256:${sha}`)
          .join(" ");
        fsx.writeFileSync(req, `${pin.dist}==${pin.version} ${hashes}\n`);
        lines = ["--require-hashes", "-r", req];
      }
      if (pin.local && req) {
        from = path.dirname(pin.local);
        source = "the verified wheel on disk";
      } else if (req) {
        const wheels = path.join(stage, "wheels");
        for (const index of pin.indexes.length ? pin.indexes : [null]) {
          const got = await pip(
            "download",
            "--no-deps",
            ...lines,
            "--dest",
            wheels,
            ...(index ? ["--index-url", index] : []),
          );
          if (got?.code === 0) {
            from = wheels;
            source = "its pinned wheel";
            break;
          }
        }
      }
    } else if (variant === "cu12") {
      return failed(
        "no pinned CUDA 12 wheel names this version, and PyPI's onnxruntime-gpu is the CUDA 13 build",
      );
    } else if (stage) {
      const wheels = path.join(stage, "wheels");
      const got = await pip("download", "--no-deps", spec, "--dest", wheels);
      if (got?.code === 0) {
        from = wheels;
        source = "the package index (no hash check)";
      }
    }
    if (!from) return failed("its wheel could not be fetched; nothing was removed");
    // 2. The CPU wheel out, the GPU wheel in, offline from the folder that holds it.
    if (now.plain) await pip("uninstall", "--yes", "onnxruntime");
    const put = await pip(
      "install",
      "--force-reinstall",
      "--no-deps",
      "--no-index",
      "--find-links",
      from,
      ...lines,
    );
    if (put?.code === 0) {
      log(`${gpu.name} ${gpu.version} restored from ${source}`);
      return { restored: true, ok: true, source };
    }
    // 3. The module stays importable: the CPU wheel goes back.
    if (now.plain) {
      const back = await pip(
        "install",
        "--force-reinstall",
        "--no-deps",
        now.plainVersion ? `onnxruntime==${now.plainVersion}` : "onnxruntime",
      );
      log(
        back?.code === 0
          ? "the CPU onnxruntime wheel was installed again so onnxruntime still imports"
          : "the CPU onnxruntime wheel could not be installed again either",
      );
    }
    return failed("its install did not finish");
  } catch (error) {
    return failed(String(error?.message || error).slice(0, 200));
  } finally {
    if (stage) {
      try {
        fsx.rmSync(stage, { recursive: true, force: true });
      } catch {
        /* a temporary folder */
      }
    }
  }
}

/**
 * One pip install road with the guard around it: the arguments are cleared of the CPU onnxruntime wheel first and the
 * GPU build is put back after. `install(args)` runs the real install (the caller's own runner and result shape) and its
 * result is returned as it is; when nothing is left to install it is not called and `{ skipped: true }` is returned
 * (with `nothingResult` merged in). When the guard refuses (the venv could not be read at all) nothing runs and a failed
 * result is returned in every shape the callers read (`{ ok: false, code: 1, out, stdout, stderr, refused, reason }`,
 * with `refusedResult` merged in). Never throws on the guard's part.
 */
async function withGpuOnnxRuntimeKept({
  python,
  args,
  install,
  root,
  capture = runPip,
  run = runPip,
  fsx = fs,
  dir,
  engines,
  log = () => {},
  what,
  nothingResult = {},
  refusedResult = {},
  ledger,
  readDistInfo,
}) {
  // No way to read the venv (a caller with only a fake runner): the install runs as asked.
  if (typeof capture !== "function") return install(Array.isArray(args) ? args.map(String) : []);
  const reading = {
    ...(ledger !== undefined ? { ledger } : {}),
    ...(readDistInfo !== undefined ? { readDistInfo } : {}),
  };
  const guard = await guardPipInstallArgs({
    python,
    args,
    capture,
    fsx,
    log,
    what,
    root,
    ...reading,
    ...(dir ? { dir } : {}),
  });
  if (guard.refuse) {
    const reason = `not installed: ${guard.reason}`;
    return {
      ok: false,
      code: 1,
      out: reason,
      stdout: "",
      stderr: reason,
      refused: true,
      reason,
      ...refusedResult,
    };
  }
  const result = guard.nothing ? { skipped: true, ...nothingResult } : await install(guard.args);
  await restoreGpuOnnxRuntime({
    python,
    before: guard.before,
    root,
    run,
    capture,
    fsx,
    engines,
    log,
    ...(readDistInfo !== undefined ? { readDistInfo } : {}),
    ...(dir ? { dir } : {}),
  });
  return result;
}

/** The execution providers the venv's onnxruntime lists, as one JSON line (the same question kernel/runtimes.py asks). */
const PROVIDERS_PROBE = [
  "import json",
  "try:",
  "    import onnxruntime as o",
  "    print(json.dumps(list(o.get_available_providers())))",
  "except Exception:",
  "    print(json.dumps(None))",
].join("\n");

let healing = null;

/**
 * Boot self-heal, once after the kernel is ready (electron/main.cjs): when onnxruntime runs with no CUDA or DirectML
 * provider, the CPU wheel took the place of the GPU build (or the GPU build is gone), and setup proved that GPU build on
 * this PC (the setup ledger), the GPU build is put back through restoreGpuOnnxRuntime (fetched and verified first, the
 * CPU wheel kept when that fails). `report` is the kernel's runtimes answer when the caller has it (`{ providers }`, the
 * `onnx` part of kernel/runtimes.py); otherwise the venv is asked once. A GPU build that is installed but lists no GPU
 * provider is left alone: its CUDA libraries are the Doctor's repair, not a reinstall. One heal at a time. Resolves
 * `{ healed, reason?, source? }` and never throws.
 */
function healOnnxRuntimeIfReplaced(opts = {}) {
  if (healing) return healing;
  healing = healOnce(opts)
    .catch((error) => ({ healed: false, reason: String(error?.message || error).slice(0, 200) }))
    .finally(() => {
      healing = null;
    });
  return healing;
}

async function healOnce({
  root,
  python,
  report,
  capture = runPip,
  run = runPip,
  fsx = fs,
  engines,
  ledger,
  readDistInfo,
  notice,
  dir,
  log = () => {},
} = {}) {
  const py = pythonOf(python);
  if (!py) return { healed: false, reason: "no managed Python found" };
  const proven = provenGpuOnnxRuntime(root, { ledger });
  if (!proven?.version)
    return { healed: false, reason: "setup did not prove a GPU build of onnxruntime on this PC" };
  let providers = Array.isArray(report?.providers) ? report.providers.map(String) : null;
  if (!providers) {
    const asked = await capture(py.exe, [...py.prefix, "-I", "-c", PROVIDERS_PROBE], {
      timeoutMs: 120_000,
    });
    try {
      const line = String(asked?.stdout ?? asked?.out ?? "")
        .trim()
        .split(/\r?\n/)
        .pop();
      const parsed = asked?.code === 0 ? JSON.parse(line || "null") : null;
      providers = Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      providers = [];
    }
  }
  if (providers.some((name) => /^(CUDA|Dml)ExecutionProvider$/.test(name)))
    return { healed: false, reason: "onnxruntime already lists its GPU provider" };
  const reading = { fsx, ...(readDistInfo !== undefined ? { readDistInfo } : {}) };
  const state = await installedOnnxRuntimes(python, capture, reading);
  if (state.unreadable) return { healed: false, reason: "the venv could not be read" };
  const gpuThere = state.gpu.some((row) => pipName(row.name) === pipName(proven.name));
  if (gpuThere && !state.plain)
    return {
      healed: false,
      reason: `${proven.name} is installed but lists no GPU provider; its CUDA libraries are the Doctor's repair`,
    };
  log(
    `onnxruntime lists no GPU provider and ${state.plain ? "the CPU wheel took the place of" : "is missing"} ${proven.name} ${proven.version}, which setup proved on this PC; putting it back`,
  );
  const out = await restoreGpuOnnxRuntime({
    python,
    before: { ...state, gpu: [proven], proven: true },
    root,
    run,
    capture,
    engines,
    log,
    force: true,
    ...reading,
    ...(notice ? { notice } : {}),
    ...(dir ? { dir } : {}),
  });
  if (!out.restored) return { healed: false, reason: "nothing to put back" };
  return out.ok
    ? { healed: true, source: out.source }
    : { healed: false, reason: out.reason || "the GPU build could not be put back" };
}

/**
 * `pip install -r requirements.txt` into the managed Python, with the GPU build of ONNX Runtime kept (faster-whisper,
 * rapidocr, chromadb and magika declare the CPU wheel). `capture` null runs pip as asked (a caller with a fake runner).
 * Resolves the runner's `{ code, out }`; a list already in place resolves `{ code: 0, out: "" }`.
 */
function installRequirements({ root, file, python, run, capture, log }) {
  return withGpuOnnxRuntimeKept({
    python,
    args: ["--disable-pip-version-check", "--prefer-binary", "-r", file],
    install: (args) => run(python.exe, [...(python.prefix || []), "-m", "pip", "install", ...args]),
    root,
    capture,
    run,
    log: (line) => log(`kernel packages: ${line}`),
    what: "the kernel packages",
    nothingResult: { code: 0, out: "" },
  });
}

/**
 * Install what the shipped requirements.txt asks for when it changed.
 * Returns { ok, skipped?, installed?, packages?, recorded?, current?, error? }. `installed` is true only when pip
 * reported "Successfully installed": a missing stamp on a Python that already imports the core packages is recorded
 * silently (`recorded`), and pip finding everything "already satisfied" changes nothing, so neither asks for a restart.
 */
async function syncKernelDeps({
  root,
  file,
  python,
  run = runPip,
  capture = run === runPip ? runPip : null,
  log = () => {},
  now = Date.now(),
}) {
  const state = status({ root, file, now });
  if (!state.needed)
    return { ok: true, skipped: true, current: state.reason === "current", reason: state.reason };
  if (!python?.exe) return { ok: true, skipped: true, reason: "no managed Python found" };
  // A Python of the PC (electron/python.cjs `managed` false) is never written to.
  if (python.managed === false)
    return { ok: true, skipped: true, reason: "that Python belongs to this PC, not to FRIDAY" };
  if (!readStamp(root).hash && (await canImportCore(python, run))) {
    recordCurrent(root, state.hash, python, now);
    log("kernel packages: already importable, recorded without installing");
    return { ok: true, installed: false, recorded: true, packages: [] };
  }
  log(`kernel packages: ${state.reason}, running pip install -r`);
  const result = await installRequirements({ root, file, python, run, capture, log });
  const stamp = readStamp(root);
  if (result.code === 0) {
    recordCurrent(root, state.hash, python, now);
    const packages = installedPackages(result.out);
    log(
      packages.length
        ? `kernel packages: installed ${packages.join(", ")}`
        : "kernel packages: everything was already satisfied",
    );
    return { ok: true, installed: packages.length > 0, packages };
  }
  const error = String(result.out || `pip exited with ${result.code}`)
    .trim()
    .slice(-600);
  writeStamp(root, { ...stamp, failed: { hash: state.hash, at: now, error } });
  log(`kernel packages: failed — ${error.split("\n").pop()}`);
  return { ok: false, error };
}

/** The packages the kernel cannot start without. */
const CORE_IMPORTS = "import fastapi, uvicorn, httpx, pydantic, yaml";

/** Real check: can this interpreter import the kernel's core packages? Resolves a boolean and never throws. */
function canImportCore(python, run = runPip) {
  return run(python.exe, [...(python.prefix || []), "-c", CORE_IMPORTS], {
    timeoutMs: 60_000,
  }).then((result) => result.code === 0);
}

/**
 * First start of a fresh Python (the portable EXE's own, in its own folder): the kernel cannot start until its core
 * packages are installed, and waiting for the idle task after the boot meant a broken first start and a restart.
 * Installs `requirements.txt` now when the core packages do not import, then checks again. Never throws.
 * Returns { ok, ready, installed?, error? }.
 */
async function ensureCoreImportable({
  root,
  file,
  python,
  run = runPip,
  capture = run === runPip ? runPip : null,
  log = () => {},
}) {
  if (!python?.exe) return { ok: false, ready: false, error: "no managed Python found" };
  if (python.managed === false && !(await canImportCore(python, run)))
    return { ok: false, ready: false, error: "that Python belongs to this PC, not to FRIDAY" };
  if (!file || !fs.existsSync(file)) return { ok: false, ready: false, error: "no requirements" };
  if (await canImportCore(python, run)) return { ok: true, ready: true, installed: false };
  log("kernel packages: the core packages do not import, running pip install -r");
  const result = await installRequirements({ root, file, python, run, capture, log });
  if (result.code !== 0) {
    const error = String(result.out || `pip exited with ${result.code}`)
      .trim()
      .slice(-600);
    log(`kernel packages: failed — ${error.split("\n").pop()}`);
    return { ok: false, ready: false, installed: false, error };
  }
  const ready = await canImportCore(python, run);
  if (ready && root) {
    recordCurrent(root, hashRequirements(file), python, Date.now());
  }
  log(ready ? "kernel packages: installed" : "kernel packages: installed but still not importable");
  return {
    ok: ready,
    ready,
    installed: true,
    ...(ready ? {} : { error: "the packages installed but the kernel still cannot import them" }),
  };
}

module.exports = {
  GPU_ONNX_RUNTIMES,
  pipName,
  onnxRuntimesIn,
  withoutPlainOnnxRuntime,
  exactSpecs,
  keptPipOptions,
  installedOnnxRuntimes,
  guardPipInstallArgs,
  pinnedGpuWheel,
  ortGpuWheelsDir,
  restoreGpuOnnxRuntime,
  withGpuOnnxRuntimeKept,
  healOnnxRuntimeIfReplaced,
  provenGpuOnnxRuntime,
  readVenvRows,
  sitePackagesOf,
  gpuVariantOf,
  hashRequirements,
  installedPackages,
  status,
  syncKernelDeps,
  ensureCoreImportable,
  canImportCore,
  runPip,
  CORE_IMPORTS,
  STAMP,
};
