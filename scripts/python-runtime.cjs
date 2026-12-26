/**
 * FRIDAY — shared Python runtime policy.
 *
 * ONE place decides what "a supported Python" means, how an existing one is
 * discovered/reused, and how a missing one is installed from official sources.
 * Setup, Doctor, the Electron app and the installer all use this module, so a
 * single change applies to the EXE and the browser build at the same time.
 *
 * Policy: minimum version is a FLOOR (config/toolchain-versions.json).
 * Any newer stable CPython is detected, reused and never downgraded. The series
 * FRIDAY installs and prefers come from `pythonPrefer` (newest first), cut at
 * the python-fit answer (a newer series is used only once every kernel package installs on it).
 *
 * A brand-new CPython series often reaches a machine before every binary
 * wheel the kernel needs (ctranslate2 for faster-whisper, for example). The
 * newest series known to have those wheels is the python-fit answer (`WHEEL_PROVEN`, no typed value). Setup still
 * takes a newer series as soon as pip proves the kernel requirements install
 * from wheels on it; until then an installed proven series is used instead.
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const win = process.platform === "win32";
const versions = JSON.parse(
  fs.readFileSync(path.join(root, "config", "toolchain-versions.json"), "utf8"),
);
const MINIMUM = versions.pythonMinimum;
const PREFER = Array.isArray(versions.pythonPrefer) ? versions.pythonPrefer.map(String) : [];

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
/** Floor check: >= minimum passes, newer stable releases always pass. */
const isSupported = (version, minimum = MINIMUM) => !!version && compare(version, minimum) >= 0;
/** "3.14.2" -> "3.14". */
const seriesOf = (version) => parts(version).slice(0, 2).join(".");
/** The candidate series newer than `chosen` (`3.15` when python-fit chose 3.14): no kernel package set installs there yet. */
const seriesAbove = (prefer, chosen) => prefer.filter((series) => compare(series, chosen) > 0);
/**
 * The series scripts/python-fit.cjs found for this data root, else `pythonFallback` (offline, or nothing valid kept
 * yet). The kept file is read through the same rule python-fit uses (a candidate series, a date, an inputs key), so a
 * stale or tampered file cannot lift or empty the list. `root` is injected by tests.
 */
function fitSeries(root) {
  try {
    // electron/ sits beside scripts/ in a checkout and inside app.asar in the installed app (electron-module.cjs).
    const pack = require("./electron-module.cjs").load("toolchain-pack.cjs");
    const base = root !== undefined ? root : pack.defaultRoot();
    const kept = base ? pack.readFit(base, pack.candidateSeries(versions)) : null;
    if (kept && kept.minor) return String(kept.minor);
  } catch {
    /* an installed copy without electron/ answers with the fallback */
  }
  return String(versions.pythonFallback || PREFER[PREFER.length - 1] || seriesOf(MINIMUM));
}
/** The newest series every kernel package installs on: the python-fit answer, else `pythonFallback` (no typed series). */
const WHEEL_PROVEN = fitSeries();
/** The candidate series newer than the python-fit answer (was the typed `pythonNever` list). */
const NEVER = seriesAbove(PREFER, fitSeries());
/** True when the version's series is newer than the python-fit answer. */
const isNeverSeries = (version, never = NEVER) => !!version && never.includes(seriesOf(version));
/** The series to look for, newest preferred first: `pythonPrefer` up to the python-fit answer. */
const preferredSeries = () => PREFER.filter((series) => !NEVER.includes(series));
/** True when the version's series is at or below the wheel-proven series. */
const isWheelProven = (version, proven = WHEEL_PROVEN) =>
  !!version && compare(parts(version).slice(0, 2).join("."), proven) <= 0;

/**
 * The environment FRIDAY actually runs on.
 *
 * In a source checkout that is <project>/.venv. In an installed Windows build
 * the app files live in resources/, while the real interpreter is the one the
 * installer repaired at <install>/runtime/.venv — and a selected FRIDAY folder
 * may carry its own runtime/.venv with it. Every script (registry, doctor,
 * readiness) must probe the SAME interpreter the Electron app launches, so the
 * places and their order are the app's own list: electron/python-places.cjs.
 *
 * Voice runtime floors (faster-whisper, edge-tts) are declared in
 * kernel/requirements.txt and installed by setup-python into this same venv.
 * They are not FastAPI startup imports — the kernel still boots without them.
 */
const places = require("./electron-module.cjs").load("python-places.cjs");
const pythonIn = (dir) => places.environmentPython(dir);
const exists = (file) => {
  try {
    return !!file && fs.existsSync(file);
  } catch {
    return false;
  }
};

/** Same two packages first-run / Install Manager already install for hear/speak. */
const VOICE_PACKAGES = ["faster-whisper", "edge-tts"];

/**
 * Kernel modules already import these when present. They are not FastAPI
 * startup requirements. setup-python installs them into the live venv from
 * kernel/requirements-capabilities.txt.
 */
const CAPABILITY_PACKAGES = [
  "numpy",
  "chromadb",
  "bleak",
  "zeroconf",
  "onnxruntime",
  "pdfplumber",
  "pypdfium2",
  "Pillow",
  "pytesseract",
  "mss",
  "PyAutoGUI",
  "pywin32",
];

/** pip's name rule: case-insensitive, and `-`, `_` and `.` are the same character. */
const pipName = (name) =>
  String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[-_.]+/g, "-");

/** The GPU builds of ONNX Runtime. They hold the same `onnxruntime` module as the plain wheel and replace it. */
const GPU_ONNX_RUNTIMES = ["onnxruntime-gpu", "onnxruntime-directml"];

/**
 * Which ONNX Runtime wheels a venv holds, from `pip list --format=json`: `{ gpu: [{name, version}], plain }`. Pure.
 * Anything that is not the expected list shape reads as "none installed" (the plain requirement then installs as before).
 */
function onnxRuntimesIn(list) {
  const rows = Array.isArray(list) ? list : [];
  const named = (want) =>
    rows.filter((row) => pipName(row?.name) === want).map((row) => ({ ...row, name: want }));
  return {
    gpu: GPU_ONNX_RUNTIMES.flatMap((want) =>
      named(want).map((row) => ({ name: want, version: String(row.version || "") })),
    ),
    plain: named("onnxruntime").length > 0,
  };
}

/**
 * Requirement lines without the plain `onnxruntime` when a GPU or DirectML build is installed: pip treats them as two
 * different packages, so the plain line would put the CPU wheel on top of the GPU one (same module, same files).
 * Pure. Returns `{ lines, dropped }`.
 */
function keepGpuOnnxRuntime(lines, installed) {
  if (!installed?.gpu?.length) return { lines: [...lines], dropped: [] };
  const dropped = [];
  const kept = lines.filter((line) => {
    const name = pipName(
      String(line)
        .trim()
        .split(/[\s[<>=!~;#]/)[0],
    );
    if (name !== "onnxruntime") return true;
    dropped.push(line);
    return false;
  });
  return { lines: kept, dropped };
}

/**
 * A pip resolution report (`--dry-run --report`) without the plain `onnxruntime` wheel when a GPU or DirectML build is
 * installed. pip does not know that `onnxruntime-gpu` provides `onnxruntime`, so a capability package that lists it
 * (rapidocr, supertonic, faster-whisper) makes the closure carry the CPU wheel, and installing that closure puts it over
 * the GPU files. The rest of the closure (its own dependencies) stays. Pure; the input is not changed.
 */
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
 * Is every distribution of a pip bundle installed? `parts` is the bundle's parts (electron/engine-install.cjs PIP_BUNDLES
 * `[name].parts`, `{ dist }` each); `installed` is `{ <distribution>: version }` (a `pip list`, or distInfoVersions). The
 * one presence rule for a GPU library bundle (cuda13-libs, cuda12-ort-libs): the distributions pip installed, not a DLL
 * name, so the plan and the executor read the same answer. An empty bundle is never "present". Pure.
 */
function bundleDistsPresent(parts, installed) {
  const have = new Set(
    Object.entries(installed || {})
      .filter(([, version]) => Boolean(version))
      .map(([name]) => pipName(name)),
  );
  const list = Array.isArray(parts) ? parts.filter((part) => part?.dist) : [];
  return list.length > 0 && list.every((part) => have.has(pipName(part.dist)));
}

/**
 * `{ <distribution>: version }` from the `*.dist-info` folders of the given site-packages folders, read from the folder
 * names alone (no process is started): what bundleDistsPresent needs where no `pip list` is at hand. {} when unreadable.
 */
function distInfoVersions(siteDirs, fsx = fs) {
  const out = {};
  for (const dir of Array.isArray(siteDirs) ? siteDirs : []) {
    let names = [];
    try {
      names = fsx.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const m = /^(.+?)-([^-]+)\.dist-info$/i.exec(String(name));
      if (m) out[m[1]] = m[2];
    }
  }
  return out;
}

/**
 * The gpu-libs stage counts from what was there before (`had`) and after (`now`): `{ cuda, ort, libs? }` booleans, one per
 * item (the CUDA 12 speech libraries, the GPU ONNX Runtime, and the ONNX Runtime library bundle of the stack when it has
 * one). Pure. Returns `{ installed, kept, skipped }`.
 */
function gpuLibsCounts(had = {}, now = {}) {
  const items = Object.keys(now);
  return {
    installed: items.filter((key) => now[key] && !had[key]).length,
    kept: items.filter((key) => now[key] && had[key]).length,
    skipped: items.filter((key) => !now[key]).length,
  };
}

/** Selected FRIDAY folder `runtime` directory, or null when none is chosen. */
function selectedRuntimeParent() {
  try {
    const fridayRoot = require("./friday-root.cjs");
    // The folder the setup CMD runs in counts as selected on Windows (it is the FRIDAY folder the installer and
    // the app will use), so the venv lands in <root>\runtime\.venv, where the installed app looks for it.
    const picked = fridayRoot.workspaceRootOrDev({ record: false });
    if (!picked.development) return fridayRoot.layout(picked.root).runtime;
  } catch {
    /* a missing pointer keeps the checkout .venv */
  }
  if (process.env.FRIDAY_WORKSPACE_ROOT) {
    return path.join(path.resolve(process.env.FRIDAY_WORKSPACE_ROOT), "runtime");
  }
  return null;
}

/**
 * Where setup-python must create or reuse the venv. A selected FRIDAY folder
 * wins so pip lands in the interpreter the running app will launch.
 */
function targetVenvParent() {
  return selectedRuntimeParent() || root;
}

function targetVenvPython() {
  return pythonIn(targetVenvParent());
}

function resolveVenvPython() {
  const targeted = targetVenvPython();
  const known = [
    targeted,
    ...places
      .environmentPlaces({
        workspaceRoot: process.env.FRIDAY_WORKSPACE_ROOT,
        installDir: process.resourcesPath ? path.dirname(path.dirname(process.resourcesPath)) : "",
        programDir: path.join(root, ".."),
        checkout: root,
      })
      .map((row) => pythonIn(row.parent)),
  ].filter(exists);
  // One whose base Python is gone still has its python.exe: a whole environment goes before it.
  const stands = (exe) => places.environmentStands(path.dirname(path.dirname(exe)));
  return known.find(stands) || known[0] || targeted;
}

/**
 * The one get-pip.py FRIDAY runs: the get-pip pack the build resolved (size, SHA-256 and the resolved pypa/get-pip
 * address, read through electron/toolchain-pack.cjs from `<root>/cache/toolchain-packs.json`, which overlays the
 * manifest) and where a copy shipped with FRIDAY lives. config/toolchain-manifest.json holds none of those values.
 * Nothing resolved (or a manifest path with no record beside it): an empty pin with a `reason`, so no get-pip.py is
 * run (ensurepip and the repair step remain); never the string "undefined" and never an address list holding one.
 * `opts` is passed to `readManifest` (`{ root, record }`).
 */
function getPipPin(opts = {}) {
  const unresolved = (reason) => ({ sha256: "", bytes: -1, urls: [], shipped: [], reason });
  let pack = null;
  try {
    if (typeof opts === "string") return unresolved("no resolved record beside that manifest");
    pack = require("./electron-module.cjs").load("toolchain-pack.cjs").packById("get-pip", opts);
  } catch {
    pack = null;
  }
  const sha256 = pack && typeof pack.sha256 === "string" ? pack.sha256.toLowerCase() : "";
  const bytes = pack && Number.isInteger(pack.bytes) ? pack.bytes : -1;
  const urls = pack && typeof pack.url === "string" && pack.url ? [pack.url] : [];
  if (!/^[0-9a-f]{64}$/.test(sha256) || bytes < 0)
    return unresolved(
      "the get-pip pack is not resolved yet (run the build's toolchain resolve step)",
    );
  return {
    sha256,
    bytes,
    urls,
    shipped: [
      path.join(root, "resources", "toolchain", "get-pip", "pack.bin"),
      path.join(root, "toolchain", "get-pip", "pack.bin"),
    ],
    reason: "",
  };
}

/** True only for a file with the pinned size and SHA-256. */
function isPinnedGetPip(file, pin) {
  try {
    if (!fs.statSync(file).isFile() || fs.statSync(file).size !== pin.bytes) return false;
    return (
      require("node:crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex") ===
      pin.sha256
    );
  } catch {
    return false;
  }
}

/**
 * The one Windows Python build FRIDAY uses, in sysconfig's spelling: the 64-bit x86 build that scripts/python-fit.cjs
 * judges every series for (its PLATFORM, win_amd64). A 32-bit Python has no wheel for packages such as onnxruntime, and a
 * native ARM64 one is not what python-fit proved, so neither is chosen; on Windows on ARM the x64 build runs emulated.
 */
const { WINDOWS_PYTHON_PLATFORM } = places;

/** True when an interpreter reporting `platform` (sysconfig.get_platform()) may be used on `host` (the app's own rule). */
const platformFits = (platform, host = process.platform) =>
  places.platformFits(String(platform || "").trim(), host);

/** Plain words for a Python build FRIDAY does not use ("32-bit", "ARM64", else the platform as Python names it). */
function platformLabel(platform) {
  const tag = String(platform || "")
    .trim()
    .toLowerCase();
  if (tag === "win32") return "32-bit";
  if (tag === "win-arm64") return "ARM64";
  if (tag === "win-arm32") return "ARM32";
  return tag || "unknown";
}

/**
 * False only on a REAL non-zero exit: a venv whose base Python is gone keeps its folder but fails this way. A venv on a
 * Python below the floor (config/toolchain-versions.json pythonMinimum) exits 87. On Windows a
 * venv built on a 32-bit or ARM64 Python exits non-zero too (it cannot take FRIDAY's x64 packages), so setup sets it aside
 * and builds a new one on the x64 Python. A timeout, a signal or a spawn error (a slow antivirus scan) proves nothing, so
 * the venv is kept and one line says so.
 */
function interpreterRuns(
  exe,
  { spawn = spawnSync, log = console.log, host = process.platform } = {},
) {
  // Exit 87: the venv runs on a Python below the floor (an old FRIDAY folder, a hand-made .venv); findPython never picks
  // such a Python, so its venv is set aside and built again on the chosen one, instead of pip installing into it forever.
  const floor = `(${parts(MINIMUM).slice(0, 3).join(",")})`;
  const old = `sys.version_info[:3]<${floor}`;
  const check =
    host === "win32"
      ? `import sys,sysconfig;sys.exit(87 if ${old} else 0 if sysconfig.get_platform().lower()=='${WINDOWS_PYTHON_PLATFORM}' else 86)`
      : `import sys;sys.exit(87 if ${old} else 0)`;
  const result = spawn(exe, ["-c", check], {
    stdio: "ignore",
    cwd: root,
    shell: false,
    windowsHide: true,
    timeout: 60000,
  });
  if (result.status === 0) return true;
  if (typeof result.status === "number" && !result.error && !result.signal) return false;
  log(
    "[FRIDAY] the venv interpreter did not answer in time (slow scan?); the venv is kept as it is",
  );
  return true;
}

/**
 * A venv whose interpreter no longer starts (its base Python was removed or upgraded) is MOVED to .venv.old-<time>
 * beside it, never deleted: it holds the owner's site-packages. Returns the new folder, or "" when nothing moved.
 */
function setAsideBrokenVenv({
  dest = targetVenvPython(),
  usable = interpreterRuns,
  rename = fs.renameSync,
  now = Date.now,
  log = console.log,
} = {}) {
  if (!exists(dest) || usable(dest)) return "";
  const venv = path.dirname(path.dirname(dest));
  const aside = `${venv}.old-${now()}`;
  try {
    rename(venv, aside);
    return aside;
  } catch (error) {
    log(
      `[FRIDAY] the broken venv could not be moved aside (${String((error && error.code) || error).slice(0, 60)}); it may be locked`,
    );
    return "";
  }
}

/**
 * An environment that only points to an old place of its base Python (the FRIDAY folder was moved, renamed or copied, or the
 * Python of the PC it stood on was replaced by one of the same series) gets the path of the Python that is here: every
 * package stays and nothing is downloaded. Proven by a real start, else the old path is put back and the environment is set
 * aside and built again as before (electron/python-places.cjs).
 */
function repairMovedVenv(
  venvDir,
  systemPython = "",
  { log = (l) => console.log(`[FRIDAY] ${l}`) } = {},
) {
  const said = systemPython ? probe(systemPython) : null;
  return places.repairEnvironmentSync(venvDir, path.dirname(venvDir), {
    others: said ? [{ exe: said.executable, version: said.version }] : [],
    log,
    prove: (exe) => interpreterRuns(exe, { log: () => {} }),
  });
}

/** `repairMovedVenv` for every environment of the FRIDAY folder `base` (the service's, the tools' and the training kits'). */
function repairMovedEnvironments(base, options = {}) {
  for (const envDir of places.environmentsOf(base))
    places.repairEnvironmentSync(envDir, path.join(base, "runtime"), {
      log: options.log || ((l) => console.log(`[FRIDAY] ${l}`)),
      prove: options.prove || ((exe) => interpreterRuns(exe, { log: () => {} })),
    });
}

/**
 * Create the target venv when missing, using an already-discovered CPython.
 * Returns the venv interpreter path, or null if `python -m venv` failed.
 */
function ensureVenv(systemPython) {
  const dest = targetVenvPython();
  const venvDir = path.join(targetVenvParent(), ".venv");
  repairMovedVenv(venvDir, systemPython);
  setAsideBrokenVenv({ dest });
  if (exists(dest)) return dest;
  try {
    fs.mkdirSync(path.dirname(venvDir), { recursive: true });
  } catch {
    /* create proceeds; venv itself reports the real error */
  }
  const result = spawnSync(systemPython, ["-m", "venv", venvDir], {
    stdio: "inherit",
    cwd: root,
    shell: false,
    windowsHide: true,
    // ensurepip runs inside it: ten minutes is far beyond a healthy run, and a stuck one must not hold setup forever.
    timeout: 10 * 60_000,
  });
  if (result.status !== 0 || !exists(dest)) return null;
  return dest;
}

const venvPython = resolveVenvPython();
const venvDir = path.dirname(path.dirname(venvPython));

const capture = (exe, args, opts = {}) =>
  spawnSync(exe, args, {
    encoding: "utf8",
    cwd: root,
    shell: false,
    windowsHide: true,
    timeout: 60000,
    ...opts,
  });

/**
 * A real interpreter prints its own path; the Windows Store stub does not. It also prints its platform: on Windows only
 * the x64 build (WINDOWS_PYTHON_PLATFORM) is used, and any other build answers null and is named once through `skipped`
 * (`{ exe, executable, version, platform }`), so the caller can say why it was passed over. `run` and `existsFile` are
 * injected by tests.
 */
function probe(
  exe,
  prefix = [],
  { run = capture, existsFile = fs.existsSync, host = process.platform, skipped = null } = {},
) {
  if (path.isAbsolute(exe) && !existsFile(exe)) return null;
  const r = run(exe, [...prefix, "-c", places.PROBE_CODE], { env: places.isolatedPythonEnv() });
  const said = r && r.status === 0 ? places.readProbe(r.stdout) : null;
  if (!said || !existsFile(said.executable)) return null;
  const { executable, version, platform } = said;
  if (!isSupported(version)) return null;
  if (!platformFits(platform, host)) {
    if (typeof skipped === "function") skipped({ exe, executable, version, platform });
    return null;
  }
  return { exe, prefix, executable, version };
}

/** The one line that names a Python build FRIDAY passed over (32-bit or ARM64 on Windows). */
function skippedPythonLine({ executable, version, platform }, { named = false } = {}) {
  const what = `${platformLabel(platform)} Python ${version || ""}`.replace(/\s+/g, " ").trim();
  return named
    ? `FRIDAY_PYTHON names ${executable} (${what}); it is not used: FRIDAY needs the x64 build`
    : `${what} at ${executable} is not used; FRIDAY needs the x64 build`;
}

/**
 * Windows installations that are not on PATH: registry-registered CPython
 * (HKCU/HKLM PythonCore) plus the official per-user and machine-wide folders.
 * Detection only — nothing here installs or downloads anything.
 */
function windowsInstalledPythons() {
  const found = [];
  for (const hive of ["HKCU", "HKLM"]) {
    for (const key of [
      `${hive}\\Software\\Python\\PythonCore`,
      `${hive}\\Software\\Wow6432Node\\Python\\PythonCore`,
    ]) {
      const list = capture("reg", ["query", key], { timeout: 15000 });
      if (list.status !== 0 || !list.stdout) continue;
      for (const line of list.stdout.split(/\r?\n/)) {
        const version = line.trim().split("\\").pop();
        if (!/^\d+\.\d+/.test(version || "")) continue;
        const read = capture("reg", ["query", `${key}\\${version}\\InstallPath`, "/ve"], {
          timeout: 15000,
        });
        const match = read.stdout && read.stdout.match(/REG_SZ\s+(.+)/);
        if (match) found.push(path.join(match[1].trim(), "python.exe"));
      }
    }
  }
  const roots = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "Python") : null,
    process.env.ProgramFiles || null,
    process.env["ProgramFiles(x86)"] || null,
    "C:\\",
  ].filter(Boolean);
  for (const root_ of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root_);
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!/^Python3\d+$/i.test(entry)) continue;
      found.push(path.join(root_, entry, "python.exe"));
    }
  }
  // Newest first so a supported newer interpreter is preferred and reused.
  return [...new Set(found)].sort().reverse();
}

/** FRIDAY_PYTHON without the quotes a Windows variable is often written with ("" when unset). */
const namedPython = () => require("./explicit-python.cjs").unquote(process.env.FRIDAY_PYTHON);

/** The folder FRIDAY keeps its own Python installs in: <FRIDAY_ROOT>/runtime (the venv's parent). */
const runtimeDirOf = () => path.dirname(venvDir);
/** Where `uv python install` puts a Python FRIDAY asked for (set as UV_PYTHON_INSTALL_DIR, never the owner's own uv folder). */
/** The FRIDAY folder the runtime folder belongs to (<root> of <root>/runtime); the checkout in a development tree. */
const baseDirOf = () => {
  const runtimeDir = runtimeDirOf();
  return path.basename(runtimeDir).toLowerCase() === "runtime" ? path.dirname(runtimeDir) : root;
};
const uvPythonDir = (runtimeDir = runtimeDirOf()) => path.join(runtimeDir, "python-uv");

/**
 * The interpreters FRIDAY installed itself under `<runtime>`: the standalone copies (`FRIDAY_Python`, `FRIDAY_Python313`,
 * ... with `python/python.exe`) and the uv ones (`python-uv/<cpython-x.y.z-...>/python.exe`), newest version first.
 * `list` and `exists` are injected by tests. Nothing here starts a program.
 */
function fridayOwnedPythons(
  runtimeDir = runtimeDirOf(),
  { list = (dir) => fs.readdirSync(dir), has = exists } = {},
) {
  return places.ownBases(runtimeDir, { list, has }).map((item) => item.exe);
}

/** Candidate interpreters, best first. The project venv always wins. */
function candidates() {
  const list = [];
  const named = namedPython();
  if (named) list.push([named, []]);
  list.push([venvPython, []]);
  // The Pythons FRIDAY keeps under her own runtime folder come before the PC's: they are in her folder and move with it.
  for (const exe of fridayOwnedPythons()) list.push([exe, []]);
  if (win) {
    // `py -3` reports the newest installed CPython; explicit minors follow.
    list.push(["py", ["-3"]]);
    for (const series of preferredSeries()) list.push(["py", [`-${series}`]]);
    list.push(["python", []], ["python3", []]);
    for (const exe of windowsInstalledPythons()) list.push([exe, []]);
  } else {
    list.push(["python3", []], ["python", []]);
  }
  return list;
}

/**
 * Ask pip, without installing anything, whether every kernel requirement has a
 * binary wheel for this interpreter. Used only for a series newer than the
 * wheel-proven one. No pip, no network, or a missing wheel all answer false.
 */
function requiredWheelsPublished(executable) {
  const requirements = path.join(root, "kernel", "requirements.txt");
  if (!exists(requirements)) return false;
  const r = capture(
    executable,
    [
      "-m",
      "pip",
      "install",
      "--dry-run",
      "--quiet",
      "--ignore-installed",
      "--only-binary=:all:",
      "--disable-pip-version-check",
      "-r",
      requirements,
    ],
    { timeout: 300000 },
  );
  return r.status === 0;
}

/**
 * Pick one interpreter from probed candidates, in candidate order.
 * FRIDAY_PYTHON and an existing venv are explicit and always win. Otherwise the
 * first newer-than-proven interpreter wins only when `wheelCheck` passes; a
 * proven series is next; a newer series without proof is the last resort.
 */
function choosePython(found, { wheelCheck = null, proven = WHEEL_PROVEN, never = NEVER } = {}) {
  let unproven = null;
  const checked = new Set();
  for (const item of found) {
    if (!item) continue;
    if (!item.explicit && isNeverSeries(item.version, never)) continue;
    if (item.explicit || isWheelProven(item.version, proven)) return item;
    if (checked.has(item.executable)) continue;
    checked.add(item.executable);
    if (wheelCheck && wheelCheck(item.executable)) return { ...item, wheelsProven: true };
    if (!unproven) unproven = item;
  }
  return unproven;
}

/**
 * Best installed interpreter that satisfies the floor, or null.
 * `wheelCheck` is passed by setup; Doctor and the registry stay offline.
 */
function discoverPython({ wheelCheck = null } = {}) {
  const found = [];
  const passedOver = [];
  const seenSkip = new Set();
  for (const [exe, prefix] of candidates()) {
    const hit = probe(exe, prefix, {
      skipped: (item) => {
        if (seenSkip.has(item.executable)) return;
        seenSkip.add(item.executable);
        passedOver.push({ ...item, named: !!namedPython() && exe === namedPython() });
      },
    });
    if (!hit) continue;
    const explicit = (!!namedPython() && exe === namedPython()) || exe === venvPython;
    // A series on the never list (for example 3.15) is skipped unless the owner named it or it is the project venv.
    if (!explicit && isNeverSeries(hit.version)) continue;
    const item = { ...hit, explicit };
    // An explicit or proven interpreter ends the scan; later ones are older.
    if (explicit || isWheelProven(hit.version)) {
      found.push(item);
      break;
    }
    found.push(item);
  }
  const chosen = choosePython(found, { wheelCheck });
  // Only setup (which passes wheelCheck) prints; the registry reads stdout.
  if (!wheelCheck) return chosen;
  for (const item of passedOver) log(skippedPythonLine(item, { named: item.named }));
  if (chosen && !chosen.explicit && !isWheelProven(chosen.version)) {
    log(
      chosen.wheelsProven
        ? `Python ${chosen.version} is newer than ${WHEEL_PROVEN} and pip proved its kernel wheels`
        : `Python ${chosen.version} is newer than ${WHEEL_PROVEN}; no proven series is installed, so it is used`,
    );
  } else if (chosen && found.some((item) => !item.explicit && !isWheelProven(item.version))) {
    log(
      `Python ${chosen.version} chosen: a newer installed series has no published wheels yet for every kernel requirement`,
    );
  }
  return chosen;
}

// ------------------------------------------------------------------ install
function log(message) {
  console.log(`[FRIDAY] ${message}`);
}

/**
 * Exit codes of an installer (python.org's, winget's, an MSI) that mean "the program is there". Windows hands a code back
 * signed or unsigned depending on the caller (0x8A150061 is 2316632161 here and -1978335135 there), so a code is read as an
 * unsigned 32-bit number. `restart`: the install is done but a restart finishes it.
 */
const INSTALLER_SUCCESS = new Set([
  0, // success
  3010, // success, restart required
  1641, // success, a restart was started
  1638, // another version is already installed (python.org)
  0x8a15002b, // winget: no applicable update
  0x8a150061, // winget: already installed
  0x8a150109, // winget: a restart is needed to finish
]);
const INSTALLER_RESTART = new Set([3010, 1641, 0x8a150109]);
const unsigned32 = (code) =>
  typeof code === "number" && Number.isInteger(code) ? code >>> 0 : null;
const isInstallerSuccess = (code) => INSTALLER_SUCCESS.has(unsigned32(code));
const needsRestart = (code) => INSTALLER_RESTART.has(unsigned32(code));

/** True when the python.org folder listing `html` of a version holds its final Windows installer (not an rc, not source only). */
function folderHasInstaller(html, version) {
  const name = `python-${String(version).replace(/\./g, "\\.")}-amd64\\.exe`;
  return new RegExp(`href="${name}"`).test(String(html || ""));
}

/** The newest of `versions` (an array of x.y.z) for which `has(version)` is true; `has` is asked newest first. */
function pickInstallable(versions, has) {
  for (const version of [...(versions || [])].sort((a, b) => compare(b, a))) {
    if (has(version)) return version;
  }
  return null;
}

/**
 * What a run of pip really put on disk: the size of the venv's site-packages (purelib and platlib) before and after. The
 * hashed installs report their own bytes; every other install (the kernel and capability lists, the voice runners) did not,
 * so "downloaded this run" in the closing table undercounted. Python source, run with `python -c`; prints one integer.
 */
const SITE_BYTES_SCRIPT = [
  "import os, sysconfig",
  "seen = set()",
  "total = 0",
  "for key in ('purelib', 'platlib'):",
  "    folder = sysconfig.get_paths().get(key)",
  "    if not folder or folder in seen:",
  "        continue",
  "    seen.add(folder)",
  "    for here, _dirs, names in os.walk(folder):",
  "        for name in names:",
  "            try:",
  "                total += os.path.getsize(os.path.join(here, name))",
  "            except OSError:",
  "                pass",
  "print(total)",
].join("\n");
/** The growth between two size readings, never negative (an upgrade that removed more than it added counts 0). Pure. */
const bytesGrown = (before, after) => Math.max(0, (Number(after) || 0) - (Number(before) || 0));

/** One python.org page as text through a child node with a network limit (30 s to connect and 30 s idle); "" on any failure. */
function fetchPythonOrgPage(url) {
  const r = capture(
    process.execPath,
    [
      "-e",
      `const https=require('node:https');const q=https.get(process.argv[1],{headers:{'user-agent':'friday-setup'},timeout:30000},(res)=>{if(res.statusCode!==200){process.exit(1);}let b='';res.setEncoding('utf8');res.on('data',(c)=>b+=c);res.on('end',()=>process.stdout.write(b));});q.on('timeout',()=>q.destroy(new Error('timeout')));q.on('error',()=>process.exit(1));`,
      url,
    ],
    { timeout: 60000 },
  );
  return r.status === 0 && r.stdout ? String(r.stdout) : "";
}

/**
 * Newest stable CPython >= floor published on python.org (official index) that also has a final Windows installer: the
 * folders of the security-only releases (3.12.11 and later) hold source only, and a release candidate folder holds an rc
 * installer, so the newest few are asked before one is named (two downloads are never wasted on a 404).
 */
function latestOfficialVersion() {
  const index = fetchPythonOrgPage("https://www.python.org/ftp/python/");
  if (!index) return null;
  const found = [...index.matchAll(/href="(\d+\.\d+\.\d+)\//g)].map((m) => m[1]);
  // Only a wheel-proven series: python.org lists a new series folder from its
  // first alpha, and a new series can lack the kernel's binary wheels.
  const wanted = new Set(preferredSeries());
  const stable = found
    .filter(
      (v) =>
        isSupported(v) &&
        isWheelProven(v) &&
        !isNeverSeries(v) &&
        (wanted.size === 0 || wanted.has(seriesOf(v))),
    )
    .sort(compare);
  if (!stable.length) return null;
  // The newest preferred series that has a release; the order of `pythonPrefer` decides, not the version number.
  const rank = (v) => {
    const at = preferredSeries().indexOf(seriesOf(v));
    return at < 0 ? 99 : at;
  };
  const best = Math.min(...stable.map(rank));
  const newest = stable.filter((v) => rank(v) === best).slice(-4);
  return pickInstallable(newest, (version) =>
    folderHasInstaller(
      fetchPythonOrgPage(`https://www.python.org/ftp/python/${version}/`),
      version,
    ),
  );
}

/** Official winget package id for a version, e.g. 3.12.10 -> Python.Python.3.12 */
const wingetId = (version) => `Python.Python.${parts(version).slice(0, 2).join(".")}`;
/**
 * The winget packages tried after the official installers: the series of the version being installed, then every series
 * python-fit allows (`preferredSeries`, newest first). winget names each series on its own; none is typed here.
 */
const wingetIds = (version, series = preferredSeries()) => [
  ...new Set([
    wingetId(version || MINIMUM),
    ...series.map((entry) => `Python.Python.${seriesOf(entry)}`),
  ]),
];

/** SHA-256 of a file (streamed in one read; the installers are about 27 MB). */
function sha256OfFile(file) {
  return require("node:crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** The SHA-256 python.org's own SBOM (`<installer>.spdx.json`) lists for `fileName`, or "" when it lists none. Pure. */
function spdxSha256(text, fileName) {
  let doc;
  try {
    doc = JSON.parse(String(text || ""));
  } catch {
    return "";
  }
  let found = "";
  const walk = (node) => {
    if (found || !node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const named = [node.fileName, node.packageFileName, node.name].some(
      (n) =>
        String(n || "")
          .split("/")
          .pop() === fileName,
    );
    if (named && Array.isArray(node.checksums)) {
      const hit = node.checksums.find(
        (c) =>
          String(c.algorithm || "").toUpperCase() === "SHA256" &&
          /^[a-f0-9]{64}$/i.test(String(c.checksumValue || "")),
      );
      if (hit) found = String(hit.checksumValue).toLowerCase();
    }
    Object.values(node).forEach(walk);
  };
  walk(doc);
  return found;
}

/** The Authenticode answer of a Windows file: `{ status: "Valid", subject }`, or null when PowerShell cannot say. */
function authenticodeOf(file) {
  const r = capture(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "$s = Get-AuthenticodeSignature -LiteralPath $args[0]; Write-Output $s.Status; Write-Output $s.SignerCertificate.Subject",
      file,
    ],
    { timeout: 60000 },
  );
  if (r.status !== 0 || !r.stdout) return null;
  const [status, subject] = String(r.stdout).trim().split(/\r?\n/);
  return { status: String(status || "").trim(), subject: String(subject || "").trim() };
}

/**
 * Checks a downloaded python.org installer before it runs: the SHA-256 python.org's SBOM lists for it must match (a mismatch
 * refuses it), and when python.org lists none the file must carry a valid Authenticode signature of the Python Software
 * Foundation. With neither check possible the installer is refused (winget, whose manifest holds a hash, is the next road).
 * `{ ok, how, reason }`; `page`, `hash` and `signature` are injected by tests.
 */
function verifyOfficialInstaller(
  url,
  file,
  { page = fetchPythonOrgPage, hash = sha256OfFile, signature = authenticodeOf } = {},
) {
  const name = path.basename(file);
  const listed = spdxSha256(page(`${url}.spdx.json`), name);
  if (listed) {
    const actual = hash(file);
    return actual === listed
      ? { ok: true, how: "SHA-256 checked against python.org's own list" }
      : {
          ok: false,
          reason: `its SHA-256 (${actual.slice(0, 12)}...) is not the one python.org lists`,
        };
  }
  const sig = signature(file);
  if (sig && sig.status === "Valid" && /Python Software Foundation/i.test(sig.subject))
    return { ok: true, how: "signature of the Python Software Foundation checked" };
  return {
    ok: false,
    reason: sig
      ? `python.org lists no SHA-256 and its signature is ${sig.status || "not valid"}`
      : "python.org lists no SHA-256 and the signature could not be read",
  };
}

/**
 * The FRIDAY data root uv is looked up with: FRIDAY_ROOT, else the recorded FRIDAY folder, else the checkout. The toolkit
 * records the newer uv it put first in <data root>/runtime/managed-path.json, which a lookup in the checkout never reads.
 */
function uvLookupRoot(env = process.env, deps = {}) {
  if (env.FRIDAY_ROOT) return env.FRIDAY_ROOT;
  try {
    const picked = (deps.workspaceRootOrDev || require("./friday-root.cjs").workspaceRootOrDev)({
      record: false,
    });
    if (picked && picked.root) return picked.root;
  } catch {
    /* no recorded folder: the checkout */
  }
  return root;
}

/** The uv this PC has, or "" (the toolchain catalog installs it in step 3; setup-training.cjs knows where to look). */
function findUvForPython(deps = {}) {
  try {
    return (deps.findUv || require("./setup-training.cjs").findUv)({ root: uvLookupRoot() }) || "";
  } catch {
    return "";
  }
}

/**
 * What `uv python install` runs with: into `dir`, and nowhere else. Without the two switches uv also registers the copy in the
 * Windows registry (PEP 514) and puts a starter into the user's own bin folder; both stay behind when the folder moves or goes.
 */
const uvPythonEnv = (dir, env = process.env) => ({
  ...env,
  UV_PYTHON_INSTALL_DIR: dir,
  UV_PYTHON_INSTALL_REGISTRY: "0",
  UV_PYTHON_INSTALL_BIN: "0",
});

/**
 * `uv python install <series>` into FRIDAY's own folder (<runtime>/python-uv): uv takes the newest patch of the series from
 * python-build-standalone and checks the SHA-256 it carries for every build. A third official road after python.org and
 * winget; the interpreter is per-user and needs no administrator.
 */
function uvPython(series) {
  return {
    label: `uv python install ${series} (python-build-standalone, SHA-256 checked by uv) into ${uvPythonDir()}`,
    run: () => {
      const uv = findUvForPython();
      if (!uv) return { status: 1, skipped: true };
      fs.mkdirSync(uvPythonDir(), { recursive: true });
      return require("./with-activity.cjs").withActivityCommand(
        `uv python ${series}`,
        [uvPythonDir()],
        uv,
        ["python", "install", series, "--no-config"],
        { cwd: root, env: uvPythonEnv(uvPythonDir()) },
        { idleMs: 0, hardMs: 15 * 60_000 },
      );
    },
  };
}

function downloadOfficialFile(url, file) {
  const attempts = [
    // The shared download row (bar, size, speed, elapsed); a proxy skips it and the transports below carry on.
    {
      label: "FRIDAY download row",
      run: () =>
        fetchRow(url, file, { label: path.basename(file) }) || { status: 1, skipped: true },
    },
    {
      label: "node https",
      run: () =>
        spawnSync(
          process.execPath,
          [
            "-e",
            `const https=require('node:https'),fs=require('node:fs');const get=(u)=>{const q=https.get(u,{headers:{'user-agent':'friday-setup'},timeout:30000},(res)=>{if([301,302,307,308].includes(res.statusCode))return get(res.headers.location);if(res.statusCode!==200)process.exit(1);res.pipe(fs.createWriteStream(process.argv[1])).on('finish',()=>process.exit(0));});q.on('timeout',()=>q.destroy(new Error('timeout')));q.on('error',()=>process.exit(1));};get(${JSON.stringify(url)});`,
            file,
          ],
          // 30 s with no byte ends a request (the idle timeout above); 20 minutes is the longest the whole file may take.
          { stdio: "inherit", cwd: root, timeout: 20 * 60_000 },
        ),
    },
  ];
  if (win) {
    attempts.push({
      label: "curl.exe",
      run: () =>
        spawnSync(
          "curl.exe",
          [
            "--fail",
            "--location",
            "--silent",
            "--show-error",
            "--connect-timeout",
            "30",
            // A stream that stalls ends after a minute below 10 KB/s, and one attempt never runs past 30 minutes.
            "--speed-limit",
            "10240",
            "--speed-time",
            "60",
            "--max-time",
            "1800",
            "--retry",
            "5",
            "--retry-delay",
            "2",
            "-C",
            "-",
            "--output",
            file,
            url,
          ],
          { stdio: "inherit", cwd: root, windowsHide: true, timeout: 40 * 60_000 },
        ),
    });
    attempts.push({
      label: "PowerShell Invoke-WebRequest",
      run: () =>
        spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `Invoke-WebRequest -Uri ${JSON.stringify(url)} -OutFile ${JSON.stringify(file)} -UseBasicParsing -TimeoutSec 600`,
          ],
          { stdio: "inherit", cwd: root, windowsHide: true, timeout: 20 * 60_000 },
        ),
    });
  }
  for (const method of attempts) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* missing file is the starting state */
    }
    const result = method.run();
    if (result.status === 0 && exists(file) && fs.statSync(file).size > 0) return result;
    if (result.skipped) continue;
    console.error(
      `[FRIDAY] download method failed: ${method.label} (exit ${result.status == null ? "spawn error" : result.status})`,
    );
  }
  return { status: 1 };
}

/**
 * One command under the step host (scripts/live-console.cjs through with-activity.cjs): it ends with its whole process tree
 * after `hardMs` and answers 124 then. No idle limit: an installer is silent for minutes and Windows has no CPU reading to
 * tell a quiet one from a stuck one, so only the hard limit applies.
 */
function runLimited(label, cmd, args, hardMs) {
  return require("./with-activity.cjs").withActivityCommand(
    label,
    [],
    cmd,
    args,
    { cwd: root },
    { idleMs: 0, hardMs },
  );
}

function wingetPython(id) {
  return {
    label: `winget ${id} (official Windows package source)`,
    run: () =>
      runLimited(
        `winget ${id}`,
        "winget",
        [
          "install",
          "--id",
          id,
          "--exact",
          "--source",
          "winget",
          // The x64 build, which python-fit judges: without it winget picks the native ARM64 installer on Windows on ARM.
          "--architecture",
          "x64",
          "--silent",
          "--accept-package-agreements",
          "--accept-source-agreements",
          "--disable-interactivity",
        ],
        15 * 60_000,
      ),
  };
}

/**
 * Install a compatible stable CPython from official sources only.
 * Method 1: the official python.org Windows installer, run silently (retried,
 *           newest compatible release first, then a known-good fallback).
 * Method 2: winget (Microsoft's package source, python.org publisher) for
 *           the series python-fit allows.
 * Detection always runs first, so an already installed supported Python is
 * reused and nothing is downloaded.
 */
/** True when setup can build the kernel on this choice without guessing. */
const isBuildable = (found) =>
  !!found && (found.explicit || found.wheelsProven || isWheelProven(found.version));

/**
 * `fallback` is an installed newer series without proven wheels. It is
 * returned when no proven series could be installed, so setup still tries it.
 */
function installPython({ fallback = null } = {}) {
  if (!win) {
    if (fallback) return fallback;
    console.error(
      `[FRIDAY] install Python >=${MINIMUM} with your system package manager (https://www.python.org/downloads/).`,
    );
    return null;
  }
  const target = latestOfficialVersion();
  const officialVersions = [...new Set([target, MINIMUM].filter(Boolean))];

  const officialInstaller = (version) => ({
    label: `official python.org installer ${version}`,
    run: () => {
      const dir = path.join(root, "temporary", "downloads");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `python-${version}-amd64.exe`);
      const url = `https://www.python.org/ftp/python/${version}/python-${version}-amd64.exe`;
      const download = downloadOfficialFile(url, file);
      if (download.status !== 0) return download;
      const verdict = verifyOfficialInstaller(url, file);
      if (!verdict.ok) {
        console.error(`[FRIDAY] Python ${version} installer refused: ${verdict.reason}`);
        fs.rmSync(file, { force: true });
        return { status: 1 };
      }
      log(`Python ${version} installer: ${verdict.how}`);
      const began = Date.now();
      // Under the step host: the installer and its children end after 15 minutes (a hidden UAC prompt never answers).
      const installed = runLimited(
        `Python ${version} installer`,
        file,
        [
          "/quiet",
          "InstallAllUsers=0",
          "PrependPath=1",
          "Include_pip=1",
          "Include_launcher=1",
          "Include_test=0",
        ],
        15 * 60_000,
      );
      // The installer is silent: one closing line says that it ran and for how long.
      console.log(
        installDoneLine({
          label: `Python ${version} installer`,
          ok: isInstallerSuccess(installed.status),
          ms: Date.now() - began,
          code: installed.status,
        }),
      );
      return installed;
    },
  });

  const methods = [
    // Two attempts each: a transient download failure must not end the install.
    ...officialVersions.flatMap((version) => [
      officialInstaller(version),
      officialInstaller(version),
    ]),
    ...wingetIds(target).map((id) => wingetPython(id)),
    // The third official road: uv's python-build-standalone, newest patch of each series python-fit allows.
    ...(findUvForPython()
      ? [...new Set([seriesOf(target || MINIMUM), ...preferredSeries()])].map((series) =>
          uvPython(series),
        )
      : []),
  ];

  for (const method of methods) {
    log(`installing Python — ${method.label}`);
    const result = method.run();
    if (result && result.skipped) continue;
    // winget returns success-ish HRESULTs when the package is already current;
    // the python.org installer returns 3010 when it wants a reboot.
    const ok = Boolean(result) && isInstallerSuccess(result.status);
    if (ok && needsRestart(result.status)) {
      log(
        "the installer finished; Windows asks for a restart to complete it (setup goes on without one)",
      );
    }
    // Re-scan after every attempt: a partial install may still register a
    // usable interpreter that the previous sweep could not see.
    const found = discoverPython({ wheelCheck: requiredWheelsPublished });
    if (isBuildable(found)) return found;
    console.error(
      `[FRIDAY] method failed: ${method.label} (exit ${result ? result.status : "spawn error"}${ok ? ", but no interpreter found" : ""})`,
    );
  }
  return fallback;
}

/** Discover a supported Python, installing one from official sources if needed. */
function ensurePython({ install = true } = {}) {
  const found = discoverPython({ wheelCheck: requiredWheelsPublished });
  if (isBuildable(found) || !install) return found;
  if (found) {
    log(
      `Python ${found.version} has no published wheel for every kernel requirement; installing the newest ${WHEEL_PROVEN} series from python.org`,
    );
  }
  return installPython({ fallback: found });
}

// ------------------------------------------------------------------ phases, stamp and closing lines
/**
 * The eight phases of setup in the owner's order: Python packages and runtimes (step 4), the GPU libraries (step 5), the
 * model runners (step 6), then each kind of model (steps 7 and 8). `setup-python.cjs --phase <csv>` runs the ones named
 * (none named: all of them); the six after `gpu-libs` are the model phases that scripts/prefetch-models.cjs runs under
 * the same names. `voice-runtimes` is the voice runner check that setup-python.cjs runs inside `runtimes` (step 4); named
 * alone it runs just that check.
 */
const PHASES = [
  "runtimes",
  "gpu-libs",
  "engines",
  "ollama-models",
  "local-models",
  "voice-runtimes",
  "voice-packs",
  "voice-models",
];
const MODEL_PHASES = PHASES.slice(2);

/** The exact command that finishes one phase again (a notice names it; "npm run doctor" would only point back here). */
const phaseRepairCommand = (phase) => `node scripts/setup-python.cjs --phase ${phase}`;
/** The phase an unfinished item of this notice kind belongs to (package -> runtimes, model -> local-models, voice -> voice-runtimes). */
const PHASE_OF_KIND = { package: "runtimes", model: "local-models", voice: "voice-runtimes" };
const repairCommandFor = (kind) => phaseRepairCommand(PHASE_OF_KIND[kind] || "runtimes");

// ------------------------------------------------------------------ package update with rollback
/** The import check of the kernel's core packages: the one health check after every package update. */
const CORE_IMPORT_PROBE =
  "import fastapi, uvicorn, httpx, pydantic, yaml; print('core kernel packages ok')";

/** `pip freeze` text -> Map(lower-case name -> version) for the `name==version` lines. */
function parseFreeze(text) {
  const out = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const hit = /^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;]+)/.exec(line.trim());
    if (hit) out.set(hit[1].toLowerCase().replace(/[-_.]+/g, "-"), hit[2]);
  }
  return out;
}

/** The packages whose version differs between two freeze texts: [{ name, before, after }] (before/after null when absent). */
function changedPackages(beforeText, afterText) {
  const before = parseFreeze(beforeText);
  const after = parseFreeze(afterText);
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  return names
    .filter((name) => before.get(name) !== after.get(name))
    .map((name) => ({ name, before: before.get(name) || null, after: after.get(name) || null }));
}

/** The last meaningful line of an error text, short enough for a notice. */
function lastErrorLine(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const line = lines[lines.length - 1] || "the kernel packages no longer import";
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/**
 * Health check after a package update, and the way back when it fails.
 *
 * `snapshotFile` is the `pip freeze` saved before the update. When the core-import probe passes nothing happens. When it
 * fails the saved set is put back (an install of the saved list without dependencies), the probe runs again, and the
 * answer names the packages the update changed and the error, so a notice can say which package and why.
 *
 * Injected: `capture(cmd, args)` -> { status, stdout, stderr } (quick commands) and `install(cmd, args)` -> { status } (the
 * pip run that puts the saved set back); `readFile` and `exists` default to the file system.
 *
 * Returns { rolledBack, healthy, restored, reason, packages }.
 */
function rollbackToSnapshot({
  python,
  snapshotFile,
  capture,
  install,
  readFile = (file) => fs.readFileSync(file, "utf8"),
  exists = (file) => fs.existsSync(file),
}) {
  const probe = () => capture(python, ["-c", CORE_IMPORT_PROBE]);
  const first = probe();
  if (first && first.status === 0) {
    return { rolledBack: false, healthy: true, restored: false, reason: "", packages: [] };
  }
  const reason = lastErrorLine(first && (first.stderr || first.stdout));
  if (!snapshotFile || !exists(snapshotFile)) {
    return { rolledBack: false, healthy: false, restored: false, reason, packages: [] };
  }
  let packages = [];
  try {
    const now = capture(python, ["-m", "pip", "freeze", "--disable-pip-version-check"]);
    if (now && now.status === 0) packages = changedPackages(readFile(snapshotFile), now.stdout);
  } catch {
    /* the list is information for the notice only */
  }
  const back = install(python, [
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "--no-deps",
    "-r",
    snapshotFile,
  ]);
  const restored = Boolean(back) && back.status === 0;
  const after = probe();
  return {
    rolledBack: true,
    healthy: Boolean(after) && after.status === 0,
    restored,
    reason,
    packages,
  };
}

/** One line for a notice: the changed packages (at most three) and the error that made the update fail its check. */
function rollbackNoticeText({ packages = [], reason = "" } = {}) {
  const named = packages
    .filter((entry) => entry.after)
    .slice(0, 3)
    .map((entry) => `${entry.name} ${entry.before || "new"} -> ${entry.after}`);
  const what = named.length ? named.join(", ") : "the newest package releases";
  return `${what} failed the kernel import check (${reason || "import error"}); the earlier set was restored`;
}

/**
 * `{ explicit, phases, unknown }` from the command line: `--phase a,b` or `--phase=a,b`. `phases` is in canonical order
 * without repeats; no flag means every phase. An empty value or a name that is not a phase is listed in `unknown`.
 */
function parsePhases(argv = process.argv.slice(2)) {
  let value;
  for (let at = 0; at < argv.length; at += 1) {
    const arg = String(argv[at]);
    if (arg === "--phase") {
      value =
        argv[at + 1] === undefined || String(argv[at + 1]).startsWith("--") ? "" : argv[at + 1];
      break;
    }
    if (arg.startsWith("--phase=")) {
      value = arg.slice("--phase=".length);
      break;
    }
  }
  if (value === undefined) return { explicit: false, phases: [...PHASES], unknown: [] };
  const asked = String(value)
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = asked.filter((name) => !PHASES.includes(name));
  const wanted = new Set(asked);
  return {
    explicit: true,
    phases: PHASES.filter((name) => wanted.has(name)),
    unknown: asked.length ? unknown : ["(empty)"],
  };
}

/** The arguments that hand the model phases of `parsed` to prefetch-models.cjs; none when no `--phase` was given. */
function modelPhaseArgs(parsed) {
  if (!parsed || !parsed.explicit) return [];
  const models = parsed.phases.filter((name) => MODEL_PHASES.includes(name));
  return models.length ? ["--phase", models.join(",")] : [];
}

const sha256Of = (file) => {
  try {
    return require("node:crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return "";
  }
};

/**
 * What the runtimes phase depends on, as one short hash (scripts/verified-stamp.cjs fingerprintOf: this PC's CPU, memory,
 * system and graphics card, plus): every kernel/requirements*.txt, the Python version, whether an NVIDIA card is there,
 * whether the CUDA 12 libraries and a GPU ONNX Runtime are installed, the FRIDAY folder and the scripts that do the work.
 * Any change makes the stamp stale, so the phase runs in full. The CUDA libraries and the GPU ONNX Runtime belong to the
 * gpu-libs phase (gpuLibsFingerprint), so installing them never makes this stamp stale.
 */
function runtimesFingerprint({
  kernelDir,
  pythonVersion = "",
  gpu = "",
  root: fridayRoot = "",
  scripts = ["scripts/setup-python.cjs", "scripts/python-runtime.cjs"],
} = {}) {
  let requirementFiles = [];
  try {
    requirementFiles = fs
      .readdirSync(kernelDir)
      .filter((name) => /^requirements.*\.txt$/.test(name))
      .sort();
  } catch {
    /* no folder: the fingerprint then holds no requirement hash and never matches a stamp that had one */
  }
  return require("./verified-stamp.cjs").fingerprintOf(
    ...requirementFiles.map((name) => `${name}:${sha256Of(path.join(kernelDir, name))}`),
    `python:${pythonVersion}`,
    `gpu:${gpu}`,
    `root:${fridayRoot}`,
    ...scripts.map((file) => `${file}:${sha256Of(path.join(root, file))}`),
  );
}

/**
 * What the gpu-libs phase (setup step 5) depends on, as one short hash: the NVIDIA card, whether the CUDA 12 libraries
 * and a GPU ONNX Runtime are installed, the Python version, the FRIDAY folder and the scripts that do the work.
 */
function gpuLibsFingerprint({
  pythonVersion = "",
  gpu = "",
  cudaLibs = false,
  ortGpu = false,
  root: fridayRoot = "",
  scripts = ["scripts/setup-python.cjs", "scripts/python-runtime.cjs"],
} = {}) {
  return require("./verified-stamp.cjs").fingerprintOf(
    `python:${pythonVersion}`,
    `gpu:${gpu}`,
    `cuda-libs:${cudaLibs ? 1 : 0}`,
    `ort-gpu:${ortGpu ? 1 : 0}`,
    `root:${fridayRoot}`,
    ...scripts.map((file) => `${file}:${sha256Of(path.join(root, file))}`),
  );
}

/**
 * Whether the runtimes phase may print one line and stop. `hit` is the fresh stamp (null when stale, missing or from
 * another PC or another set of inputs), `present` the cheap presence check (every requirement installed, no open package
 * notice). `--force` and FRIDAY_FORCE=1 always run it in full.
 */
function runtimesVerdict({ hit, present, argv = [], env = process.env } = {}) {
  if (argv.includes("--force") || String(env.FRIDAY_FORCE ?? "").trim() === "1")
    return { reuse: false, why: "forced" };
  if (!hit) return { reuse: false, why: "no fresh stamp" };
  if (!present) return { reuse: false, why: "a package or file is missing" };
  return { reuse: true, why: "verified" };
}

/**
 * The closing line of one install, in the shared format of scripts/live-console.cjs summaryLine:
 * `√ CUDA 12 libraries  done in 1m41s · 1.7 GB · 17.0 MB/s · sha256 ok`. `sha` is true only for a step whose files were
 * checked against a pinned SHA-256 (`pip --require-hashes`).
 */
function installDoneLine({
  label,
  ok = true,
  ms = 0,
  bytes = 0,
  code = 0,
  sha = false,
  plain = true,
}) {
  return require("./live-console.cjs").summaryLine({
    label,
    ok,
    ms,
    bytes,
    code,
    speed: bytes / Math.max(1, ms / 1000),
    sha: Boolean(sha && ok),
    plain,
  });
}

/**
 * One file over HTTPS with the shared download row (scripts/fetch-file.cjs: bar, size, speed, elapsed, and `sha256 ok`
 * when `sha256` is given). Returns the child's result, or null when the row cannot run here (a proxy is set: that road
 * belongs to the caller's own transports), so the caller keeps downloading the way it did before. The file is checked by
 * the caller too.
 */
function fetchRow(url, file, { label, sha256 = "", env = process.env } = {}) {
  try {
    const fetcher = require("./fetch-file.cjs");
    if (fetcher.proxyConfigured(env)) return null;
    return spawnSync(
      process.execPath,
      [
        path.join(__dirname, "fetch-file.cjs"),
        "--url",
        url,
        "--out",
        file,
        "--label",
        label || path.basename(file),
        ...(sha256 ? ["--sha256", sha256] : []),
      ],
      { stdio: "inherit", cwd: root, env, windowsHide: true },
    );
  } catch {
    return null;
  }
}

/**
 * The lines that close a Python step. The command that owns the list of open items (setup, doctor or build: it sets
 * FRIDAY_SUMMARY_OWNER for its children) prints it once itself; a step it runs prints one count line. A step run on its
 * own lists them (scripts/setup-notices.cjs summaryLinesOnce keeps that to once per command).
 */
function openItemsLines(
  notices,
  { env = process.env, setupNotices = require("./setup-notices.cjs") } = {},
) {
  if (!String((env && env.FRIDAY_SUMMARY_OWNER) || "").trim())
    return setupNotices.summaryLinesOnce(notices, { env });
  // The two counts of the closing lists (open: the build needs it; later: FRIDAY installs it later), through the shared memo
  // (setup-notices childSummaryLines): the same pair is never printed twice in one command.
  const { open, later } = setupNotices.openAndLater(notices, env);
  return setupNotices.childSummaryLines(open, { env, later });
}

// ------------------------------------------------------------------ the Python inventory
/** `version = 3.14.10` of a venv's pyvenv.cfg ("" when the file or the key is missing). Pure. */
function pyvenvVersion(text) {
  const m = /^\s*version(?:_info)?\s*=\s*(\d+\.\d+\.\d+)/im.exec(String(text || ""));
  return m ? m[1] : "";
}

/** Where an interpreter came from, in words, by its path. */
function sourceOfPython(exe, runtimeDir = runtimeDirOf()) {
  const norm = (p) => path.resolve(String(p || "")).toLowerCase();
  const at = norm(exe);
  if (at.startsWith(norm(uvPythonDir(runtimeDir)))) return "uv (python-build-standalone)";
  if (at.startsWith(norm(runtimeDir)) && /friday_python/.test(at)) return "FRIDAY standalone";
  if (/[\\/]programs[\\/]python[\\/]/.test(at) || /[\\/]python3\d+[\\/]/.test(at))
    return "python.org installer or winget";
  return "this PC";
}

/**
 * Every Python FRIDAY uses, one row per series (newest first): `{ series, patch, path, usedBy: [..], source }`. The kernel
 * venv (its pyvenv.cfg), the training environments (their friday-env.json) and the Pythons FRIDAY installed itself under
 * <runtime>. The path is the interpreter that serves the series: the one its environments were made from, else FRIDAY's own
 * copy. Reads files only; `readFile`, `list` and `has` are injected by tests. Never throws.
 */
function pythonInventory({
  base = baseDirOf(),
  runtimeDir = runtimeDirOf(),
  venv = venvDir,
  readFile = (file) => fs.readFileSync(file, "utf8"),
  list = (dir) => fs.readdirSync(dir),
  has = exists,
  probeVersion = (exe) => {
    const r = capture(exe, ["-I", "-c", "import platform;print(platform.python_version())"], {
      timeout: 20000,
    });
    return r.status === 0 ? String(r.stdout || "").trim() : "";
  },
} = {}) {
  const rows = new Map();
  const add = (patch, exe, usedBy) => {
    if (!/^\d+\.\d+\.\d+/.test(String(patch || ""))) return;
    const series = seriesOf(patch);
    const row = rows.get(series) || { series, patch, path: exe || "", usedBy: [], source: "" };
    if (compare(patch, row.patch) > 0) row.patch = patch;
    // The Python an environment was really made from; a copy of FRIDAY's own only names a series nobody uses yet.
    if (exe && (!row.path || (usedBy ? !row.usedBy.length : !has(row.path)))) row.path = exe;
    if (usedBy && !row.usedBy.includes(usedBy)) row.usedBy.push(usedBy);
    rows.set(series, row);
  };
  const read = (file) => {
    try {
      return readFile(file);
    } catch {
      return "";
    }
  };
  const homeOf = (cfg) => {
    const m = /^\s*home\s*=\s*(.+)$/im.exec(cfg);
    return m ? path.join(m[1].trim(), win ? "python.exe" : "python3") : "";
  };
  try {
    const cfg = read(path.join(venv, "pyvenv.cfg"));
    add(pyvenvVersion(cfg), homeOf(cfg) || venvPython, "kernel (AI service)");
  } catch {
    /* no venv yet */
  }
  try {
    const envs = path.join(base, "training", "envs");
    let names = [];
    try {
      names = list(envs);
    } catch {
      names = [];
    }
    for (const name of names) {
      const dir = path.join(envs, name);
      let version = "";
      let exe = "";
      try {
        const record = JSON.parse(read(path.join(dir, "friday-env.json")) || "{}");
        version = record.python?.version || "";
        exe = record.python?.path || "";
      } catch {
        /* an env without a record */
      }
      const cfg = read(path.join(dir, "pyvenv.cfg"));
      add(
        version || pyvenvVersion(cfg),
        homeOf(cfg) || exe,
        `training ${name.replace(/^friday-train-/, "")}`,
      );
    }
  } catch {
    /* no training kit */
  }
  try {
    for (const exe of fridayOwnedPythons(runtimeDir, { list, has })) {
      const named = /cpython-(\d+\.\d+\.\d+)/.exec(exe);
      add(named ? named[1] : probeVersion(exe), exe, "");
    }
  } catch {
    /* none installed by FRIDAY */
  }
  for (const row of rows.values()) row.source = sourceOfPython(row.path, runtimeDir);
  return [...rows.values()].sort((a, b) => compare(b.series, a.series));
}

/** The inventory as printed lines (a table: PYTHON | VERSION | USED BY | PATH); [] when none is found. */
function pythonInventoryLines(rows = pythonInventory(), { width } = {}) {
  if (!rows.length) return [];
  const table = require("./console-table.cjs");
  return [
    "Python on this PC",
    ...table
      .renderTable(
        rows.map((row) => ({
          series: `Python ${row.series}`,
          patch: row.patch,
          usedBy: row.usedBy.join(", ") || "available",
          path: `${row.path} (${row.source})`,
        })),
        [
          { key: "series", title: "PYTHON", cut: "never" },
          { key: "patch", title: "VERSION", cut: "never" },
          { key: "usedBy", title: "USED BY", wrap: true },
          { key: "path", title: "PATH", wrap: true, hold: true },
        ],
        { width: width || table.lineWidth() + 1 },
      )
      .split("\n"),
  ];
}

/** Writes one inventory entry per series (`python:<series>`) into the setup ledger, so Doctor and the build read the same answer. */
function recordPythonInventory({ base = baseDirOf(), rows = pythonInventory({ base }) } = {}) {
  try {
    const ledger = require("./setup-ledger.cjs");
    for (const row of rows) {
      const inside = path
        .resolve(row.path)
        .toLowerCase()
        .startsWith(path.resolve(base).toLowerCase());
      ledger.recordInventory(
        `python:${row.series}`,
        {
          kind: "python",
          version: row.patch,
          path: row.path,
          home: inside ? "friday-runtime" : "machine",
          usedBy: row.usedBy.join(", "),
        },
        { root: base },
      );
    }
    return rows.length;
  } catch {
    return 0;
  }
}

/** `node scripts/python-runtime.cjs --inventory [--json]` */
if (require.main === module && process.argv.includes("--inventory")) {
  const rows = pythonInventory();
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows, null, 2));
  else console.log(pythonInventoryLines(rows).join("\n") || "no Python found");
}

module.exports = {
  PHASES,
  MODEL_PHASES,
  phaseRepairCommand,
  repairCommandFor,
  CORE_IMPORT_PROBE,
  parseFreeze,
  changedPackages,
  rollbackToSnapshot,
  rollbackNoticeText,
  parsePhases,
  modelPhaseArgs,
  runtimesFingerprint,
  gpuLibsFingerprint,
  runtimesVerdict,
  installDoneLine,
  isInstallerSuccess,
  SITE_BYTES_SCRIPT,
  bytesGrown,
  needsRestart,
  folderHasInstaller,
  pickInstallable,
  fetchRow,
  openItemsLines,
  getPipPin,
  isPinnedGetPip,
  namedPython,
  setAsideBrokenVenv,
  interpreterRuns,
  WINDOWS_PYTHON_PLATFORM,
  platformFits,
  skippedPythonLine,
  MINIMUM,
  WHEEL_PROVEN,
  PREFER,
  NEVER,
  seriesAbove,
  fitSeries,
  seriesOf,
  isNeverSeries,
  preferredSeries,
  wingetIds,
  root,
  win,
  venvDir,
  venvPython,
  VOICE_PACKAGES,
  CAPABILITY_PACKAGES,
  GPU_ONNX_RUNTIMES,
  pipName,
  onnxRuntimesIn,
  keepGpuOnnxRuntime,
  withoutPlainOnnxRuntime,
  bundleDistsPresent,
  gpuLibsCounts,
  distInfoVersions,
  compare,
  isSupported,
  isWheelProven,
  isBuildable,
  choosePython,
  requiredWheelsPublished,
  probe,
  windowsInstalledPythons,
  discoverPython,
  latestOfficialVersion,
  installPython,
  ensurePython,
  fridayOwnedPythons,
  repairMovedVenv,
  repairMovedEnvironments,
  uvPythonEnv,
  baseDirOf,
  pythonInventory,
  pythonInventoryLines,
  recordPythonInventory,
  pyvenvVersion,
  sourceOfPython,
  uvPythonDir,
  uvLookupRoot,
  findUvForPython,
  verifyOfficialInstaller,
  spdxSha256,
  uvPython,
  selectedRuntimeParent,
  targetVenvParent,
  targetVenvPython,
  resolveVenvPython,
  ensureVenv,
};
