/**
 * FRIDAY — shared Python runtime policy.
 *
 * ONE place decides what "a supported Python" means, how an existing one is
 * discovered/reused, and how a missing one is installed from official sources.
 * Setup, Doctor, the Electron app and the installer all use this module, so a
 * single change applies to the EXE and the browser build at the same time.
 *
 * Policy: minimum version is a FLOOR (config/toolchain-versions.json).
 * Any newer stable CPython is detected, reused and never downgraded.
 *
 * A brand-new CPython series often reaches a machine before every binary
 * wheel the kernel needs (ctranslate2 for faster-whisper, for example). The
 * newest series known to have those wheels is `pythonWheelProven`. Setup still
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
const WHEEL_PROVEN = versions.pythonWheelProven || "3.14";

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
 * search order below mirrors electron/python.cjs candidates().
 *
 * Voice runtime floors (faster-whisper, edge-tts) are declared in
 * kernel/requirements.txt and installed by setup-python into this same venv.
 * They are not FastAPI startup imports — the kernel still boots without them.
 */
const pythonIn = (dir) => path.join(dir, ".venv", win ? "Scripts/python.exe" : "bin/python");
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
  "pymupdf",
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
  const installDir =
    process.env.FRIDAY_INSTALL_DIR ||
    (process.resourcesPath ? path.dirname(path.dirname(process.resourcesPath)) : null);
  const targeted = targetVenvPython();
  const candidates = [
    targeted,
    process.env.FRIDAY_WORKSPACE_ROOT
      ? pythonIn(path.join(process.env.FRIDAY_WORKSPACE_ROOT, "runtime"))
      : null,
    installDir ? pythonIn(path.join(installDir, "runtime")) : null,
    pythonIn(path.join(root, "..", "runtime")),
    pythonIn(root),
  ].filter(Boolean);
  return candidates.find(exists) || targeted;
}

/**
 * The one get-pip.py FRIDAY runs: the get-pip pack of config/toolchain-manifest.json (size, SHA-256, the pinned
 * pypa/get-pip commit and its mirror) and where a copy shipped with FRIDAY lives. Nothing else is ever run.
 */
function getPipPin(manifestFile = path.join(root, "config", "toolchain-manifest.json")) {
  let pack;
  try {
    pack = (JSON.parse(fs.readFileSync(manifestFile, "utf8")).packs || []).find(
      (item) => item.id === "get-pip",
    );
  } catch {
    pack = null;
  }
  // No readable manifest: no pin, so no get-pip.py is run (ensurepip and the repair step remain).
  if (!pack) return { sha256: "", bytes: -1, urls: [], shipped: [] };
  return {
    sha256: String(pack.sha256).toLowerCase(),
    bytes: pack.bytes,
    urls: [pack.url, ...(pack.mirrors || [])],
    shipped: [
      path.join(root, "resources", "toolchain", "get-pip", "pack.bin"),
      path.join(root, "toolchain", "get-pip", "pack.bin"),
    ],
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
 * False only on a REAL non-zero exit: a venv whose base Python is gone keeps its folder but fails this way. A timeout,
 * a signal or a spawn error (a slow antivirus scan) proves nothing, so the venv is kept and one line says so.
 */
function interpreterRuns(exe, { spawn = spawnSync, log = console.log } = {}) {
  const result = spawn(exe, ["-c", "import sys"], {
    stdio: "ignore",
    cwd: root,
    shell: false,
    windowsHide: true,
    timeout: 60000,
  });
  if (result.status === 0) return true;
  if (typeof result.status === "number" && !result.error && !result.signal) return false;
  log(
    "[friday] the venv interpreter did not answer in time (slow scan?); the venv is kept as it is",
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
      `[friday] the broken venv could not be moved aside (${String((error && error.code) || error).slice(0, 60)}); it may be locked`,
    );
    return "";
  }
}

/**
 * Create the target venv when missing, using an already-discovered CPython.
 * Returns the venv interpreter path, or null if `python -m venv` failed.
 */
function ensureVenv(systemPython) {
  const dest = targetVenvPython();
  setAsideBrokenVenv({ dest });
  if (exists(dest)) return dest;
  const venvDir = path.join(targetVenvParent(), ".venv");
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

/** A real interpreter prints its own path; the Windows Store stub does not. */
function probe(exe, prefix = []) {
  if (path.isAbsolute(exe) && !fs.existsSync(exe)) return null;
  const r = capture(exe, [
    ...prefix,
    "-c",
    "import sys;print(sys.executable);print('.'.join(map(str,sys.version_info[:3])))",
  ]);
  if (r.status !== 0 || !r.stdout) return null;
  const [executable, version] = r.stdout.trim().split(/\r?\n/);
  if (!executable || !fs.existsSync(executable)) return null;
  if (!isSupported(version)) return null;
  return { exe, prefix, executable, version };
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

/** Candidate interpreters, best first. The project venv always wins. */
function candidates() {
  const list = [];
  const named = namedPython();
  if (named) list.push([named, []]);
  list.push([venvPython, []]);
  if (win) {
    // `py -3` reports the newest installed CPython; explicit minors follow.
    list.push(["py", ["-3"]]);
    for (const minor of [16, 15, 14, 13, 12]) list.push(["py", [`-3.${minor}`]]);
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
function choosePython(found, { wheelCheck = null, proven = WHEEL_PROVEN } = {}) {
  let unproven = null;
  const checked = new Set();
  for (const item of found) {
    if (!item) continue;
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
  for (const [exe, prefix] of candidates()) {
    const hit = probe(exe, prefix);
    if (!hit) continue;
    const explicit = (!!namedPython() && exe === namedPython()) || exe === venvPython;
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
  console.log(`[friday] ${message}`);
}

/** Newest stable CPython >= floor published on python.org (official index). */
function latestOfficialVersion() {
  const r = capture(process.execPath, [
    "-e",
    `const https=require('node:https');https.get('https://www.python.org/ftp/python/',{headers:{'user-agent':'friday-setup'}},(res)=>{let b='';res.on('data',(c)=>b+=c);res.on('end',()=>process.stdout.write(b));}).on('error',()=>process.exit(1));`,
  ]);
  if (r.status !== 0 || !r.stdout) return null;
  const found = [...r.stdout.matchAll(/href="(\d+\.\d+\.\d+)\//g)].map((m) => m[1]);
  // Only a wheel-proven series: python.org lists a new series folder from its
  // first alpha, and a new series can lack the kernel's binary wheels.
  const stable = found.filter((v) => isSupported(v) && isWheelProven(v));
  if (!stable.length) return null;
  return stable.sort(compare).pop();
}

/** Official winget package id for a version, e.g. 3.12.10 -> Python.Python.3.12 */
const wingetId = (version) => `Python.Python.${parts(version).slice(0, 2).join(".")}`;

function downloadOfficialFile(url, file) {
  const attempts = [
    {
      label: "node https",
      run: () =>
        spawnSync(
          process.execPath,
          [
            "-e",
            `const https=require('node:https'),fs=require('node:fs');const get=(u)=>https.get(u,{headers:{'user-agent':'friday-setup'}},(res)=>{if([301,302,307,308].includes(res.statusCode))return get(res.headers.location);if(res.statusCode!==200)process.exit(1);res.pipe(fs.createWriteStream(process.argv[1])).on('finish',()=>process.exit(0));}).on('error',()=>process.exit(1));get(${JSON.stringify(url)});`,
            file,
          ],
          { stdio: "inherit", cwd: root },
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
          { stdio: "inherit", cwd: root, windowsHide: true },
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
            `Invoke-WebRequest -Uri ${JSON.stringify(url)} -OutFile ${JSON.stringify(file)} -UseBasicParsing`,
          ],
          { stdio: "inherit", cwd: root, windowsHide: true },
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
    console.error(
      `[friday] download method failed: ${method.label} (exit ${result.status == null ? "spawn error" : result.status})`,
    );
  }
  return { status: 1 };
}

function wingetPython(id) {
  return {
    label: `winget ${id} (official Windows package source)`,
    run: () =>
      spawnSync(
        "winget",
        [
          "install",
          "--id",
          id,
          "--exact",
          "--source",
          "winget",
          "--silent",
          "--accept-package-agreements",
          "--accept-source-agreements",
          "--disable-interactivity",
        ],
        { stdio: "inherit", shell: false, cwd: root },
      ),
  };
}

/**
 * Install a compatible stable CPython from official sources only.
 * Method 1: the official python.org Windows installer, run silently (retried,
 *           newest compatible release first, then a known-good fallback).
 * Method 2: winget (Microsoft's package source, python.org publisher) for
 *           the 3.13 and 3.12 series.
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
      `[friday] install Python >=${MINIMUM} with your system package manager (https://www.python.org/downloads/).`,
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
      return spawnSync(
        file,
        [
          "/quiet",
          "InstallAllUsers=0",
          "PrependPath=1",
          "Include_pip=1",
          "Include_launcher=1",
          "Include_test=0",
        ],
        { stdio: "inherit", shell: false, cwd: root },
      );
    },
  });

  const methods = [
    // Two attempts each: a transient download failure must not end the install.
    ...officialVersions.flatMap((version) => [
      officialInstaller(version),
      officialInstaller(version),
    ]),
    wingetPython(wingetId(target || MINIMUM)),
    wingetPython("Python.Python.3.13"),
    wingetPython("Python.Python.3.12"),
  ];

  for (const method of methods) {
    log(`installing Python — ${method.label}`);
    const result = method.run();
    // winget returns success-ish HRESULTs when the package is already current;
    // the python.org installer returns 3010 when it wants a reboot.
    const ok = result && [0, 3010, 1638, -1978335189, -1978335135].includes(result.status);
    // Re-scan after every attempt: a partial install may still register a
    // usable interpreter that the previous sweep could not see.
    const found = discoverPython({ wheelCheck: requiredWheelsPublished });
    if (isBuildable(found)) return found;
    console.error(
      `[friday] method failed: ${method.label} (exit ${result ? result.status : "spawn error"}${ok ? ", but no interpreter found" : ""})`,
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

module.exports = {
  getPipPin,
  isPinnedGetPip,
  namedPython,
  setAsideBrokenVenv,
  interpreterRuns,
  MINIMUM,
  WHEEL_PROVEN,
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
  selectedRuntimeParent,
  targetVenvParent,
  targetVenvPython,
  resolveVenvPython,
  ensureVenv,
};
