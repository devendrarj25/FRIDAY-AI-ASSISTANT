/** Resolve the same usable Python interpreter for kernel, Doctor and installer.
 *
 * The places, their order and the question asked are electron/python-places.cjs, the one list the scripts read too.
 * The answer says what it is: `managed` (an environment or a Python of FRIDAY's own; only there pip may install) and
 * `ready` (the service's core packages are in it). A Python of the PC is taken only when it is ready, so the service is
 * never started on one that lacks its packages, and it is never written to.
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
const places = require("./python-places.cjs");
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
 * One whose pyvenv.cfg names a base Python that is not there counts as missing.
 */
function resolveManagedPython(fridayRoot, options = {}) {
  const existsSync = options.existsSync || fs.existsSync;
  // An environment whose base Python is gone (removed, or a folder that moved) still has its python.exe: it is not one.
  const present = (file) => {
    try {
      return (
        Boolean(file) &&
        existsSync(file) &&
        places.environmentStands(path.dirname(path.dirname(file)))
      );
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
    const file = layout.findToolFile("python-embed", roots);
    return file ? { exe: file, prefix: [], managed: true } : null;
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

/** FRIDAY_PYTHON without the quotes a Windows variable is often written with; "" when unset. */
const namedPython = (env = process.env) =>
  String(env.FRIDAY_PYTHON || "")
    .trim()
    .replace(/^["']|["']$/g, "");

/**
 * The interpreter FRIDAY's helpers run on, without starting one: the one named by FRIDAY_PYTHON while it exists, the
 * environment of the FRIDAY folder, then the checkout's (development). "" when there is none: a Python of the PC lacks her
 * packages, so it never stands in. `root` undefined = the chosen folder.
 */
function helperPython({ root, env = process.env, existsSync = fs.existsSync } = {}) {
  const named = namedPython(env);
  if (named && existsSync(named)) return named;
  const chosen = root !== undefined ? root : paths.hasRoot() ? paths.root() : "";
  return (
    (chosen && resolveManagedPython(chosen, { existsSync }).exe) ||
    resolveManagedPython(path.join(__dirname, ".."), { existsSync }).exe ||
    ""
  );
}

function candidates(projectRoot = null) {
  // Readiness must not scan the registry, the py launcher, or extract a
  // bundled runtime. Those calls are synchronous and held the packaged
  // process until the parent killed it. The parent passes --friday-python.
  const named = namedPython();
  if (process.env.FRIDAY_READINESS === "1") {
    return [
      named ? { exe: named, prefix: [], managed: true } : null,
      ...places
        .environmentPlaces({
          root: paths.hasRoot() ? paths.root() : "",
          workspaceRoot: process.env.FRIDAY_WORKSPACE_ROOT,
        })
        .map((row) => ({ exe: venvIn(row.parent), prefix: [], managed: true })),
    ].filter(Boolean);
  }
  // A FRIDAY-managed environment inside the selected folder always wins, so a
  // moved or re-selected FRIDAY home brings its own runtime with it.
  return [
    ...places
      .environmentPlaces({
        root: paths.hasRoot() ? paths.root() : "",
        workspaceRoot: process.env.FRIDAY_WORKSPACE_ROOT,
        installDir: process.resourcesPath ? path.dirname(path.dirname(process.resourcesPath)) : "",
        programDir: WIN ? path.dirname(process.execPath) : "",
        checkout: projectRoot || "",
        // The checkout / unpacked app itself — the environment `npm run
        // setup:python` really creates.
        app: path.join(__dirname, ".."),
      })
      .map((row) => ({ exe: venvIn(row.parent), prefix: [], managed: true })),
    named ? { exe: named, prefix: [], managed: true } : null,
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
      [...candidate.prefix, "-c", places.PROBE_CODE],
      { timeout: 8000, windowsHide: true, env: places.isolatedPythonEnv() },
      (error, stdout) => {
        const said = error ? null : places.readProbe(stdout);
        if (!said || !isSupported(said.version) || isAboveFit(said.version)) return finish(null);
        // A 32-bit or ARM64 Python starts too, but no package of FRIDAY's exists for it.
        if (!places.platformFits(said.platform)) return finish(null);
        finish({
          exe: candidate.exe,
          prefix: candidate.prefix,
          executable: said.executable,
          version: said.version,
          managed: candidate.managed === true,
          ready: said.missing.length === 0,
          missing: said.missing,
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
      if (found?.ready) {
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

/** The folders whose environments were looked at in this run (repairMovedRoot): once per folder and start. */
const lookedAt = new Set();

/**
 * The FRIDAY folder was renamed, moved or copied: every environment whose base Python came along gets the new path before
 * the first interpreter is asked (python-places.cjs repairEnvironments; proven by a real start, else put back). Nothing is
 * downloaded, and nothing happens in a folder that did not move.
 */
async function repairMovedRoot() {
  if (!paths.hasRoot() || lookedAt.has(paths.root())) return;
  lookedAt.add(paths.root());
  const done = await places
    .repairEnvironments(paths.root(), {
      log: (line) => console.log(`[FRIDAY] ${line}`),
      prove: async (exe) => Boolean(await startsAt(exe)),
    })
    .catch(() => []);
  for (const row of done)
    if (row.state === "failed")
      console.warn(`[FRIDAY] the Python path in ${row.envDir} was not repaired: ${row.reason}`);
}

/** Whether an interpreter starts and answers (its packages are not asked). */
function startsAt(exe) {
  return new Promise((resolve) => {
    execFile(
      exe,
      ["-c", places.PROBE_CODE],
      { timeout: 20_000, windowsHide: true, env: places.isolatedPythonEnv() },
      (error, stdout) => resolve(!error && places.readProbe(stdout)),
    );
  });
}

/** The sequential probe of every candidate for one cache key (see resolvePython). */
async function probeInterpreters(projectRoot, key) {
  cached = null;
  cachedKey = key;
  let staged = false;
  // FRIDAY's own environment that starts but lacks its packages (an install that was cut): the best one is the answer when
  // no whole one is found, so that it is filled again (kernel-deps.cjs ensureCoreImportable) instead of being passed over.
  let unfilled = null;
  const take = (found) => {
    if (!found) return null;
    if (found.ready) return (cached = found);
    if (found.managed) unfilled ||= found;
    return null;
  };
  await repairMovedRoot();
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
        const landed = take(await probe(embed));
        if (landed) return landed;
      }
      // A Python of the PC never stands in for an environment of FRIDAY's that only has to be filled.
      if (unfilled) return (cached = unfilled);
    }
    const found = take(await probe(candidate));
    if (found) return found;
  }
  if (unfilled) return (cached = unfilled);
  // Registry interpreters are last, so a working venv never waits on reg.exe during startup.
  if (WIN) {
    for (const exe of await windowsInstalledPythons()) {
      const found = take(await probe({ exe, prefix: [] }));
      if (found) return found;
    }
  }
  return null;
}

/** Drop the cached interpreter (workspace changed / runtime repaired). */
function invalidatePython() {
  cached = null;
  cachedKey = "";
  inflight.clear();
  lookedAt.clear();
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
  helperPython,
  namedPython,
  isWindowsStoreAlias,
  skipUnusableInterpreter,
};
