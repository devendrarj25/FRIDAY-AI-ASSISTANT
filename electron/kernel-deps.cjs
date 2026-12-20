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

/** What would happen on the next sync, without doing it. */
function status({ root, file, now = Date.now() }) {
  if (!root || !file || !fs.existsSync(file)) return { needed: false, reason: "no requirements" };
  const hash = hashRequirements(file);
  const stamp = readStamp(root);
  if (stamp.hash === hash) return { needed: false, hash, reason: "current" };
  if (stamp.failed?.hash === hash && now - Number(stamp.failed.at || 0) < RETRY_AFTER_FAILURE_MS) {
    return { needed: false, hash, reason: "failed recently", error: stamp.failed.error || "" };
  }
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
        env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1", PYTHONIOENCODING: "utf-8" },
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

/** The ONNX Runtime wheels of this Python right now (one `pip list`); none when pip does not answer. Never throws. */
async function installedOnnxRuntimes(python, capture = runPip) {
  const py = pythonOf(python);
  if (!py) return onnxRuntimesIn([]);
  try {
    const listed = await capture(
      py.exe,
      [...py.prefix, "-m", "pip", "list", "--format=json", "--disable-pip-version-check"],
      { timeoutMs: 120_000 },
    );
    if (listed?.code !== 0) return onnxRuntimesIn([]);
    return onnxRuntimesIn(JSON.parse(String(listed.stdout ?? listed.out ?? "[]")));
  } catch {
    return onnxRuntimesIn([]);
  }
}

/**
 * The arguments (after `install`) a pip road runs, kept clear of the CPU onnxruntime wheel. Resolves
 * `{ args, before, guarded?, nothing? }`: `args` unchanged when no GPU build is installed, the install already pins
 * (`--no-deps`, `--require-hashes`), the closure holds no CPU wheel, or pip could not resolve ahead (the restore after the
 * install still puts the GPU build back then); `nothing` when every package is in place already. `before` is what the
 * venv held, for `restoreGpuOnnxRuntime`. Never throws.
 */
async function guardPipInstallArgs({
  python,
  args,
  capture = runPip,
  fsx = fs,
  dir = require("node:os").tmpdir(),
  log = () => {},
  what = "these packages",
}) {
  const list = Array.isArray(args) ? args.map(String) : [];
  const before = await installedOnnxRuntimes(python, capture);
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
 * version: `{ key, dist, version, asset, indexes, local }`, `local` being the verified file in `<root>/temporary/downloads/
 * ort-gpu/wheels` when it is there. null when no pin names that version. Never throws.
 */
function pinnedGpuWheel(gpu, { root, engines, fsx = fs } = {}) {
  try {
    const tables = engines || require("./engine-install.cjs");
    const keys =
      gpu?.name === "onnxruntime-directml"
        ? ["onnxruntime-directml"]
        : ["onnxruntime-gpu", "onnxruntime-gpu-cu12"];
    const wheels = ortGpuWheelsDir(root);
    let fallback = null;
    for (const key of keys) {
      const pin = tables.PINNED_WHEELS?.[key];
      if (!pin?.version || pin.version !== gpu.version) continue;
      const dist = pin.dist || key;
      if (pipName(dist) !== pipName(gpu.name)) continue;
      const indexes = tables.WHEEL_FEEDS?.[key]?.indexes || [];
      for (const asset of pin.assets || []) {
        if (!/^[a-f0-9]{64}$/.test(String(asset?.sha256 || "")) || !asset.name) continue;
        const file = wheels ? path.join(wheels, asset.name) : "";
        const hit = { key, dist, version: pin.version, asset, indexes };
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
 * After a pip road: when a GPU build was there before (`before`, from guardPipInstallArgs) and the CPU wheel sits beside
 * it now, the CPU wheel is removed and the GPU build reinstalled at the same version, from its verified wheel on disk when
 * it is there (nothing downloaded), else from its pinned index with the hash, else by name. Resolves
 * `{ restored: false }` (nothing to do) or `{ restored: true, ok, source, reason? }`. Never throws.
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
}) {
  const py = pythonOf(python);
  if (!py || !before?.gpu?.length) return { restored: false };
  const now = await installedOnnxRuntimes(python, capture);
  if (!now.plain) return { restored: false };
  const gpu = before.gpu[0];
  log(`the CPU onnxruntime wheel sits beside ${gpu.name}; restoring ${gpu.name} ${gpu.version}`);
  const pip = (...args) =>
    run(py.exe, [...py.prefix, "-m", "pip", ...args, "--disable-pip-version-check"]);
  await pip("uninstall", "--yes", "onnxruntime");
  const exact = ["install", "--force-reinstall", "--no-deps"];
  const pin = gpu.version ? pinnedGpuWheel(gpu, { root, engines, fsx }) : null;
  let source = "";
  if (pin) {
    let req = "";
    try {
      req = path.join(
        require("node:os").tmpdir(),
        `friday-ort-gpu-${process.pid}-${crypto.randomBytes(4).toString("hex")}.txt`,
      );
      fsx.writeFileSync(req, `${pin.dist}==${pin.version} --hash=sha256:${pin.asset.sha256}\n`);
      const hashed = [...exact, "--require-hashes", "-r", req];
      if (pin.local) {
        const local = await pip(...hashed, "--no-index", "--find-links", path.dirname(pin.local));
        if (local?.code === 0) source = "the verified wheel on disk";
      }
      if (!source) {
        for (const index of pin.indexes.length ? pin.indexes : [null]) {
          const got = await pip(...hashed, ...(index ? ["--index-url", index] : []));
          if (got?.code === 0) {
            source = "its pinned wheel";
            break;
          }
        }
      }
    } catch {
      /* the plain install below */
    } finally {
      if (req) {
        try {
          fsx.rmSync(req, { force: true });
        } catch {
          /* a temporary file */
        }
      }
    }
  }
  if (!source) {
    const spec = gpu.version ? `${gpu.name}==${gpu.version}` : gpu.name;
    const got = await pip(...exact, spec);
    if (got?.code === 0) source = "the package index (no hash check)";
  }
  if (!source) {
    log(`${gpu.name} ${gpu.version} could not be restored; the Install Manager repairs it`);
    return { restored: true, ok: false, reason: `${gpu.name} could not be restored` };
  }
  log(`${gpu.name} ${gpu.version} restored from ${source}`);
  return { restored: true, ok: true, source };
}

/**
 * One pip install road with the guard around it: the arguments are cleared of the CPU onnxruntime wheel first and the
 * GPU build is put back after. `install(args)` runs the real install (the caller's own runner and result shape) and its
 * result is returned as it is; when nothing is left to install it is not called and `{ skipped: true }` is returned
 * (with `nothingResult` merged in). Never throws on the guard's part.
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
}) {
  // No way to read the venv (a caller with only a fake runner): the install runs as asked.
  if (typeof capture !== "function") return install(Array.isArray(args) ? args.map(String) : []);
  const guard = await guardPipInstallArgs({
    python,
    args,
    capture,
    fsx,
    log,
    what,
    ...(dir ? { dir } : {}),
  });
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
  });
  return result;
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
  if (!readStamp(root).hash && (await canImportCore(python, run))) {
    writeStamp(root, { hash: state.hash, at: now, python: python.executable || python.exe });
    log("kernel packages: already importable, recorded without installing");
    return { ok: true, installed: false, recorded: true, packages: [] };
  }
  log(`kernel packages: ${state.reason}, running pip install -r`);
  const result = await installRequirements({ root, file, python, run, capture, log });
  const stamp = readStamp(root);
  if (result.code === 0) {
    writeStamp(root, { hash: state.hash, at: now, python: python.executable || python.exe });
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
    writeStamp(root, {
      hash: hashRequirements(file),
      at: Date.now(),
      python: python.executable || python.exe,
    });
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
