/** Resolve the same usable Python interpreter for kernel, Doctor and installer.
 *
 * Version policy is shared with scripts/python-runtime.cjs via
 * config/toolchain-versions.json: the minimum is a FLOOR, so any newer stable
 * CPython that is already installed is detected and reused (never rejected).
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { killProcessTree } = require("./app-lifecycle.cjs");
const paths = require("./friday-paths.cjs");
const resourcePaths = require("./resource-paths.cjs");

const WIN = process.platform === "win32";
let cached = null;
let cachedKey = "";

// The policy file is an extraResource (resources/config), not inside app.asar.
// A missing file must NEVER take the whole main process down before the window
// exists — it degrades to the built-in floor and is reported by Doctor instead.
// The built-in floor is the one last-resort policy object electron/toolchain-pack.cjs keeps (no second typed copy).
const DEFAULT_POLICY = (({ pythonMinimum, pythonPrefer, pythonFallback }) => ({
  pythonMinimum,
  pythonPrefer,
  pythonFallback,
}))(require("./toolchain-pack.cjs").lastResort());
let policyWarned = false;

function runtimePolicy() {
  const loaded = resourcePaths.readConfigJson("toolchain-versions.json", DEFAULT_POLICY);
  if (loaded.degraded && !policyWarned) {
    policyWarned = true;
    console.warn(
      `[FRIDAY] runtime version policy ${loaded.error || "unavailable"} (${loaded.file || "not found"}) — using default floor ${DEFAULT_POLICY.pythonMinimum}`,
    );
  }
  const value = loaded.value && typeof loaded.value === "object" ? loaded.value : DEFAULT_POLICY;
  return { ...DEFAULT_POLICY, ...value };
}

function minimumPython() {
  return runtimePolicy().pythonMinimum || DEFAULT_POLICY.pythonMinimum;
}

const parts = (v) =>
  String(v || "")
    .split(".")
    .map((p) => Number(p) || 0);
function compare(left, right) {
  const a = parts(left);
  const b = parts(right);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  }
  return 0;
}
const isSupported = (version) => !!version && compare(version, minimumPython()) >= 0;

const minorOf = (version) =>
  String(version || "")
    .split(".")
    .slice(0, 2)
    .join(".");

/**
 * The Python series FRIDAY may take, newest first: `pythonPrefer` of config/toolchain-versions.json cut at the series
 * scripts/python-fit.cjs found for the data root (the newest one every kernel package installs on), else `pythonFallback`.
 */
function allowedMinors(policy = runtimePolicy(), fit = "") {
  const pack = require("./toolchain-pack.cjs");
  const root = fit ? "" : pack.defaultRoot();
  return pack.versionPolicy(policy, { ...(fit ? { fit } : {}), ...(root ? { root } : {}) })
    .pythonPrefer;
}

/** True when the version sits on a series newer than python-fit allows (no kernel package set installs there yet). */
const isAboveFit = (version, policy = runtimePolicy(), fit = "") =>
  !allowedMinors(policy, fit).includes(minorOf(version)) &&
  (Array.isArray(policy.pythonPrefer) ? policy.pythonPrefer.map(String) : []).includes(
    minorOf(version),
  );

/**
 * The `py -3.x` launcher minors to try, newest preferred first: the series python-fit allows (see `allowedMinors`).
 * Without a `pythonPrefer` key the list is empty and the plain `py -3` entry still finds an interpreter.
 */
function launcherMinors(policy = runtimePolicy(), fit = "") {
  return allowedMinors(policy, fit).filter((minor) => /^3\.\d+$/.test(minor));
}

/**
 * Windows CPython installations that are not on PATH: registry-registered
 * interpreters plus the official per-user / machine-wide folders. Detection
 * only — an already installed supported Python is reused, never replaced.
 */
async function windowsInstalledPythons() {
  if (!WIN) return [];
  const found = [];
  try {
    // Asynchronous: a slow registry or a virus scanner must never freeze the main process while the window loads.
    const { execFile } = require("child_process");
    const read = (args) =>
      new Promise((resolve, reject) => {
        execFile(
          "reg",
          args,
          { encoding: "utf8", timeout: 8000, windowsHide: true },
          (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
        );
      });
    for (const hive of ["HKCU", "HKLM"]) {
      for (const key of [
        `${hive}\\Software\\Python\\PythonCore`,
        `${hive}\\Software\\Wow6432Node\\Python\\PythonCore`,
      ]) {
        let listing = "";
        try {
          listing = await read(["query", key]);
        } catch {
          continue;
        }
        for (const line of listing.split(/\r?\n/)) {
          const version = line.trim().split("\\").pop();
          if (!/^\d+\.\d+/.test(version || "")) continue;
          try {
            const value = await read(["query", `${key}\\${version}\\InstallPath`, "/ve"]);
            const match = value.match(/REG_SZ\s+(.+)/);
            if (match) found.push(path.join(match[1].trim(), "python.exe"));
          } catch {
            /* interpreter not registered with an install path */
          }
        }
      }
    }
  } catch {
    /* registry unavailable */
  }
  const roots = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "Python") : null,
    process.env.ProgramFiles || null,
    process.env["ProgramFiles(x86)"] || null,
    "C:\\",
  ].filter(Boolean);
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root);
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (/^Python3\d+$/i.test(entry)) found.push(path.join(root, entry, "python.exe"));
    }
  }
  return [...new Set(found)].sort().reverse();
}

/**
 * Every caller must land on the SAME interpreter, whether it passes a project
 * root or not. stt.cjs / neural-voice.cjs used to call resolvePython() with no
 * argument while toolchain.cjs (the module that pip-installs faster-whisper
 * and edge-tts) passed the project root — so in a source checkout the packages
 * were installed into <project>/.venv and then looked for in the system
 * Python. The app checkout's .venv is therefore ALWAYS a candidate, and the
 * order mirrors scripts/python-runtime.cjs so scripts and the app agree.
 *
 * Path helpers below are the single implementation of "where is the venv
 * interpreter". Default calls (no options) keep the historical join +
 * process.platform behaviour that candidates() already uses. Tests inject
 * path.win32 / a win32 flag / existsSync so Linux can assert Windows-shaped
 * strings without changing live resolution.
 */
function venvPython(parentDir, options = {}) {
  const p = options.path || path;
  const win32 = options.win32 ?? WIN;
  return p.join(parentDir, ".venv", win32 ? "Scripts/python.exe" : "bin/python");
}

function runtimeVenvPython(fridayRoot, options = {}) {
  const p = options.path || path;
  return venvPython(p.join(fridayRoot, "runtime"), options);
}

/** Same join candidates() has always used (platform path + process.platform). */
const venvIn = (dir) => venvPython(dir);

/**
 * Existence-only pick of the FRIDAY-managed interpreter for a given folder.
 * Primary is <root>/runtime/.venv (what setup/CMD actually creates). Legacy
 * is <root>/.venv (source checkout / older installs). Does not probe version
 * and does not consult PATH — resolvePython() still does that for the kernel.
 */
function resolveManagedPython(fridayRoot, options = {}) {
  const existsSync = options.existsSync || fs.existsSync;
  const present = (file) => {
    try {
      return Boolean(file) && existsSync(file);
    } catch {
      return false;
    }
  };
  const tried = [];
  if (!fridayRoot) {
    return {
      exe: null,
      source: null,
      tried,
      reason: "no FRIDAY folder was given",
    };
  }
  const primary = runtimeVenvPython(fridayRoot, options);
  tried.push(primary);
  if (present(primary)) {
    return {
      exe: primary,
      source: "runtime",
      tried,
      reason: "primary runtime/.venv interpreter exists",
    };
  }
  const legacy = venvPython(fridayRoot, options);
  tried.push(legacy);
  if (present(legacy)) {
    return {
      exe: legacy,
      source: "legacy",
      tried,
      reason: `runtime interpreter not found at ${primary}; using legacy .venv`,
    };
  }
  return {
    exe: null,
    source: null,
    tried,
    reason: `runtime interpreter not found at ${primary}; legacy interpreter not found at ${legacy}`,
  };
}

function bundledEmbedCandidate() {
  try {
    const layout = require("./runtime-layout.cjs");
    const roots = [];
    if (paths.hasRoot()) roots.push(paths.dir("runtime"));
    if (process.env.FRIDAY_RUNTIME) roots.push(process.env.FRIDAY_RUNTIME);
    const file = layout.findToolFile("python-embed", roots);
    return file ? { exe: file, prefix: [] } : null;
  } catch {
    return null;
  }
}

/** Explicit files and venvs stay ahead of a bare `py` or `python`. */
function interpreterPhase(candidate) {
  const exe = String(candidate && candidate.exe ? candidate.exe : "");
  if (!exe) return "skip";
  if (exe === "py" || exe === "python" || exe === "python3") return "system";
  return "explicit";
}

/**
 * Extract staged packs into the user runtime once, before any system
 * interpreter. A missing pack returns null and does not download.
 */
function materialiseBundledRuntime() {
  const layout = require("./runtime-layout.cjs");
  const bundled = require("./bundled-runtime.cjs");
  const runtimeRoots = [];
  if (paths.hasRoot()) runtimeRoots.push(paths.dir("runtime"));
  if (process.env.FRIDAY_RUNTIME) runtimeRoots.push(process.env.FRIDAY_RUNTIME);
  if (!runtimeRoots.length) return null;
  const resourcesRoots = layout.resourceRoots({
    resourcesPath: process.resourcesPath,
    devRoot: path.join(__dirname, ".."),
    execPath: process.execPath,
    portableDir: process.env.PORTABLE_EXECUTABLE_DIR || "",
  });
  if (!layout.findPack("python-embed", resourcesRoots)) return null;
  return bundled.materialise({
    resourcesRoots,
    runtimeRoot: runtimeRoots[0],
    prove: process.platform === "win32",
  });
}

function candidates(projectRoot = null) {
  // Readiness must not scan the registry, the py launcher, or extract a
  // bundled runtime. Those calls are synchronous and held the packaged
  // process until the parent killed it. The parent passes --friday-python.
  if (process.env.FRIDAY_READINESS === "1") {
    const listed = [];
    if (process.env.FRIDAY_PYTHON) listed.push({ exe: process.env.FRIDAY_PYTHON, prefix: [] });
    if (paths.hasRoot()) listed.push({ exe: venvIn(paths.dir("runtime")), prefix: [] });
    if (process.env.FRIDAY_WORKSPACE_ROOT) {
      listed.push({
        exe: venvIn(path.join(process.env.FRIDAY_WORKSPACE_ROOT, "runtime")),
        prefix: [],
      });
    }
    return listed;
  }
  // A FRIDAY-managed environment inside the selected folder always wins, so a
  // moved or re-selected FRIDAY home brings its own runtime with it.
  const workspaceVenv = paths.hasRoot() ? venvIn(paths.dir("runtime")) : null;
  const workspaceEnv = process.env.FRIDAY_WORKSPACE_ROOT
    ? venvIn(path.join(process.env.FRIDAY_WORKSPACE_ROOT, "runtime"))
    : null;
  const installDir =
    process.env.FRIDAY_INSTALL_DIR ||
    (process.resourcesPath ? path.dirname(path.dirname(process.resourcesPath)) : null);
  const appRoot = path.join(__dirname, "..");
  return [
    workspaceVenv ? { exe: workspaceVenv, prefix: [] } : null,
    workspaceEnv ? { exe: workspaceEnv, prefix: [] } : null,
    installDir ? { exe: venvIn(path.join(installDir, "runtime")), prefix: [] } : null,
    projectRoot ? { exe: venvIn(projectRoot), prefix: [] } : null,
    // The checkout / unpacked app itself — the environment `npm run
    // setup:python` really creates.
    { exe: venvIn(appRoot), prefix: [] },
    WIN
      ? {
          // prettier-ignore
          exe: path.join(path.dirname(process.execPath), "runtime", ".venv", "Scripts", "python.exe"),
          prefix: [],
        }
      : null,

    process.env.FRIDAY_PYTHON ? { exe: process.env.FRIDAY_PYTHON, prefix: [] } : null,
    bundledEmbedCandidate(),

    WIN ? { exe: "py", prefix: ["-3"] } : null,
    { exe: WIN ? "python" : "python3", prefix: [] },
    WIN ? { exe: "python3", prefix: [] } : { exe: "python", prefix: [] },
    ...(WIN ? launcherMinors().map((v) => ({ exe: "py", prefix: [`-${v}`] })) : []),
  ].filter(Boolean);
}

/** App Execution Aliases under WindowsApps open the Store and never exit. */
function isWindowsStoreAlias(file) {
  return /[\\/]WindowsApps[\\/]/i.test(String(file || ""));
}

/** First PATH hit for a bare command, so a Store alias can be skipped unspawned. */
function commandOnPath(name) {
  if (!name || path.isAbsolute(name)) return name || "";
  const pathEnv = process.env.PATH || process.env.Path || "";
  const suffixes = WIN ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const suffix of suffixes) {
      if (suffix && name.toLowerCase().endsWith(suffix)) continue;
      const candidate = path.join(dir, name + suffix);
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        /* unreadable PATH entry */
      }
    }
  }
  return "";
}

function skipUnusableInterpreter(exe) {
  if (isWindowsStoreAlias(exe)) return true;
  const located = !exe || path.isAbsolute(exe) ? exe : commandOnPath(exe);
  if (located && isWindowsStoreAlias(located)) return true;
  if (exe && path.isAbsolute(exe)) {
    try {
      if (!fs.existsSync(exe)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function probe(candidate) {
  return new Promise((resolve) => {
    if (skipUnusableInterpreter(candidate.exe)) return resolve(null);
    let settled = false;
    let timer;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const child = execFile(
      candidate.exe,
      [
        ...candidate.prefix,
        "-c",
        "import sys;print(sys.executable);print('.'.join(map(str,sys.version_info[:3])))",
      ],
      { timeout: 8000, windowsHide: true },
      (error, stdout) => {
        if (error || !stdout) return finish(null);
        const [executable, version = ""] = stdout.trim().split(/\r?\n/);
        if (!executable || !isSupported(version.trim()) || isAboveFit(version.trim()))
          return finish(null);
        finish({
          exe: candidate.exe,
          prefix: candidate.prefix,
          executable,
          version: version.trim(),
        });
      },
    );
    timer = setTimeout(() => {
      try {
        if (child.pid) killProcessTree(child.pid);
      } catch {
        /* already gone */
      }
      finish(null);
    }, 8000);
  });
}

/**
 * The resolved interpreter depends on the selected FRIDAY folder (its
 * runtime/.venv wins). Caching it by value alone kept a stale interpreter
 * after the owner picked or moved a folder, so the cache is keyed by the
 * inputs that decide the answer and re-probes when they change.
 */
function cacheKey(projectRoot) {
  return [
    paths.hasRoot() ? paths.dir("runtime") : "",
    projectRoot || "",
    process.env.FRIDAY_PYTHON || "",
    process.env.FRIDAY_WORKSPACE_ROOT || "",
    process.env.FRIDAY_INSTALL_DIR || "",
  ].join("|");
}

/**
 * Probes in flight, by cache key. The kernel start, the speech engine, the voice, the toolchain and the Doctor all ask for
 * the interpreter, and the first start asks several of them at once (the main process also starts one early, beside the
 * window): the callers that ask for the same interpreter at the same time share one probe instead of each running its own
 * `python -c` per candidate. A forced call (the runtime was repaired) always starts a new probe.
 */
const inflight = new Map();

async function resolvePython(projectRoot = null, force = false) {
  // The packaged boot self-test only has to mount the window. Extracting the
  // bundled runtime and probing every interpreter is synchronous or several
  // seconds each, and that work was holding the probe past the smoke limit.
  if (process.env.FRIDAY_BOOT_SELFTEST) return null;
  if (process.env.FRIDAY_READINESS === "1") {
    const key = cacheKey(projectRoot);
    if (cached && cachedKey === key && !force && fs.existsSync(cached.executable)) return cached;
    cached = null;
    cachedKey = key;
    for (const candidate of candidates(projectRoot)) {
      const found = await probe(candidate);
      if (found) {
        cached = found;
        return found;
      }
    }
    return null;
  }
  const key = cacheKey(projectRoot);
  if (cached && cachedKey === key && !force && fs.existsSync(cached.executable)) return cached;
  const running = inflight.get(key);
  if (running && !force) return running;
  const run = probeInterpreters(projectRoot, key).finally(() => {
    if (inflight.get(key) === run) inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}

/** The sequential probe of every candidate for one cache key (see resolvePython). */
async function probeInterpreters(projectRoot, key) {
  cached = null;
  cachedKey = key;
  let staged = false;
  for (const candidate of candidates(projectRoot)) {
    // Sequential by design: explicit configuration and the project venv win.
    // The bundled embed is extracted once, before py or the system interpreter.
    if (!staged && interpreterPhase(candidate) === "system") {
      staged = true;
      try {
        materialiseBundledRuntime();
      } catch {
        /* a missing pack stays missing */
      }
      const embed = bundledEmbedCandidate();
      if (embed) {
        const landed = await probe(embed);
        if (landed) {
          cached = landed;
          return landed;
        }
      }
    }
    const found = await probe(candidate);
    if (found) {
      cached = found;
      return found;
    }
  }
  // Registry interpreters are last, so a working venv never waits on reg.exe during startup.
  if (WIN) {
    for (const exe of await windowsInstalledPythons()) {
      const found = await probe({ exe, prefix: [] });
      if (found) {
        cached = found;
        return found;
      }
    }
  }
  return null;
}

/** Drop the cached interpreter (workspace changed / runtime repaired). */
function invalidatePython() {
  cached = null;
  cachedKey = "";
  inflight.clear();
}

module.exports = {
  resolvePython,
  invalidatePython,
  interpreterPhase,
  materialiseBundledRuntime,
  get MINIMUM() {
    return minimumPython();
  },
  runtimePolicy,
  isSupported,
  isAboveFit,
  launcherMinors,
  venvPython,
  runtimeVenvPython,
  resolveManagedPython,
  isWindowsStoreAlias,
  skipUnusableInterpreter,
};
