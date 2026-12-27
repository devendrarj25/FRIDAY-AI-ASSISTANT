/**
 * FRIDAY — persistent dependency / environment registry.
 *
 * ONE shared implementation used by the Electron main process, the setup
 * scripts and the readiness test, so browser mode and the packaged Windows EXE
 * always see the same truth about the machine:
 *
 *   what is installed · version · path · health · source · capability
 *
 * The registry is a plain JSON file so it survives restarts, updates and
 * reinstalls, and can be inspected by a human. Nothing here guesses: every
 * entry comes from a real probe of the local machine.
 *
 * Repair is deliberately conservative and uses FRIDAY's own official-source
 * installers (scripts/setup-python.cjs, scripts/ensure-electron.cjs,
 * scripts/init-runtime.cjs, npm ci) — never a mirror, never a downgrade.
 */
const fs = require("node:fs");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const path = require("node:path");
const { spawnCaptured, spawnNpm, spawnDirect } = require("./win-spawn.cjs");

const runtime = require("./python-runtime.cjs");

const root = runtime.root;
const win = runtime.win;
const versions = JSON.parse(
  fs.readFileSync(path.join(root, "config", "toolchain-versions.json"), "utf8"),
);

// The registry lives inside the selected FRIDAY folder, like all other data. The folder is looked up when a read or a
// write needs it, never when this file is loaded, and without recording a checkout as the FRIDAY folder: a script that
// only reads the toolchain must not write to the registry of the PC.
const fridayRoot = require("./friday-root.cjs");
const pickedRoot = () => fridayRoot.workspaceRootOrDev({ record: false }).root;
const resolveDataRoot = () => process.env.FRIDAY_DATA_DIR || path.join(pickedRoot(), "data");
// ONE canonical database, the same file the kernel opens (kernel/main.py):
// <FRIDAY folder>/database/friday.sqlite3. FRIDAY_DB_PATH overrides it only
// when the runtime was explicitly pointed somewhere else.
const resolveDatabaseFile = () =>
  process.env.FRIDAY_DB_PATH || fridayRoot.layout(pickedRoot()).database;

/** Registry lives with FRIDAY's data so an app update never discards it. */
const resolveRegistryFile = () => path.join(resolveDataRoot(), "environment-registry.json");

// Repair logs: beside the scripts in a checkout; inside the installed app in the FRIDAY folder's debug folder, never in
// the program's own resources folder (program files that every update replaces).
const resolveLogDir = () => path.join(packagedApp() ? pickedRoot() : root, "debug", "diagnostics");

const spawnOfficial = spawnCaptured;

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
const meets = (found, minimum) => !minimum || (!!found && compare(found, minimum) >= 0);

/**
 * The installed FRIDAY.exe running this code, or null in a checkout or a
 * script. An installed app has no node_modules, no electron.exe download and
 * no dist folder on disk: those live inside app.asar. And process.execPath is
 * FRIDAY.exe itself, so it must never be spawned to read a Node version (that
 * started another FRIDAY window).
 */
function packagedApp() {
  // Set by electron/scan-worker.cjs, where Electron's `app` is not reachable.
  if (process.env.FRIDAY_PACKAGED_APP) {
    try {
      return JSON.parse(process.env.FRIDAY_PACKAGED_APP);
    } catch {
      return null;
    }
  }
  if (!process.versions.electron) return null;
  try {
    const { app } = require("electron");
    if (!app || !app.isPackaged) return null;
    return { exe: process.execPath, appPath: app.getAppPath(), version: app.getVersion() };
  } catch {
    return null;
  }
}

const capture = (exe, args, opts = {}) => {
  try {
    const r = spawnOfficial(exe, args, {
      encoding: "utf8",
      cwd: root,
      windowsHide: true,
      timeout: 20000,
      ...opts,
    });
    if (r.error || r.status !== 0) return null;
    return `${r.stdout || ""}${r.stderr || ""}`.trim();
  } catch {
    return null;
  }
};

const firstVersion = (text) => (text ? (text.match(/\d+\.\d+(?:\.\d+)?/) || [null])[0] : null);

const locate = (cmd) => {
  const out = capture(win ? "where" : "which", [cmd], { timeout: 8000 });
  if (!out) return null;
  const line = out.split(/\r?\n/).find((l) => l.trim() && !/^INFO:/i.test(l));
  return line ? line.trim() : null;
};

/* ------------------------------------------------------------------ probes */
/**
 * Every probe returns the same record shape. `health` is one of:
 *   ready      — present, supported, usable
 *   outdated   — present but below FRIDAY's minimum
 *   missing    — not installed
 *   broken     — present but failed its usability test
 */
const record = (id, extra) => ({
  id,
  version: null,
  path: null,
  health: "missing",
  source: null,
  capability: [],
  detail: null,
  minimum: null,
  repairable: false,
  ...extra,
});

function probeNode() {
  // Inside Electron the running Node is the one built into the app: read it, never spawn the app. The app brings its own,
  // so the Node.js floor of config/toolchain-versions.json (a requirement of the build and of a source checkout) does not
  // apply to it: it is ready whenever it is there.
  const inApp = Boolean(process.versions.electron);
  const version = inApp ? process.versions.node : firstVersion(capture(process.execPath, ["-v"]));
  return record("node", {
    label: "Node.js",
    kind: "runtime",
    version,
    path: process.execPath,
    minimum: inApp ? null : versions.nodeMinimum,
    source: "nodejs.org",
    capability: ["build", "electron-main", "scripts"],
    health: !version
      ? "missing"
      : inApp || meets(version, versions.nodeMinimum)
        ? "ready"
        : "outdated",
  });
}

function probeNpm() {
  const exe = win ? "npm.cmd" : "npm";
  const npmOut = (() => {
    try {
      const r = spawnNpm(["--version"], { cwd: root, timeout: 20000 });
      if (r.error || r.status !== 0) return null;
      return `${r.stdout || ""}${r.stderr || ""}`.trim();
    } catch {
      return null;
    }
  })();
  const version = firstVersion(npmOut);
  return record("npm", {
    label: "npm",
    kind: "runtime",
    version,
    path: locate(exe),
    minimum: versions.npmMinimum,
    source: "npmjs.com",
    capability: ["dependencies", "build"],
    health: !version ? "missing" : meets(version, versions.npmMinimum) ? "ready" : "outdated",
  });
}

function probeSystemPython() {
  // Detection first, always: a supported interpreter that already exists on
  // this PC is reused and never reinstalled or downgraded.
  const found = runtime.discoverPython();
  const version = found?.version || null;
  return record("python", {
    label: "Python",
    kind: "runtime",
    version,
    path: found?.executable || null,
    minimum: versions.pythonMinimum,
    source: "python.org",
    capability: ["kernel", "venv", "model-runtime"],
    repairable: true,
    health: !version ? "missing" : meets(version, versions.pythonMinimum) ? "ready" : "outdated",
    detail: found
      ? `reusing existing interpreter ${found.executable}`
      : "no supported interpreter found",
  });
}

function probeVenv() {
  const exe = runtime.venvPython;
  const exists = fs.existsSync(exe);
  const version = exists
    ? firstVersion(
        capture(exe, ["-c", "import sys;print('.'.join(map(str,sys.version_info[:3])))"]),
      )
    : null;
  return record("python-venv", {
    label: "FRIDAY Python environment",
    kind: "environment",
    version,
    path: exists ? exe : null,
    minimum: versions.pythonMinimum,
    source: "scripts/setup-python.cjs",
    capability: ["kernel", "database", "tools"],
    repairable: true,
    health: !exists ? "missing" : version ? "ready" : "broken",
  });
}

/**
 * The PC tools setup installs besides Node.js, npm and Python: Git, PowerShell 7, FFmpeg, Tesseract and the Visual C++
 * runtime. A missing one is a notice (setup carries on, Doctor and the Install Manager finish it), so each row is
 * optional and never makes the registry "not ready" on its own. The Tesseract language list and the Visual C++ floor
 * check come from scripts/doctor-probes.cjs, the same code Doctor uses.
 */
function probeToolchain() {
  const probes = (() => {
    try {
      return require("./doctor-probes.cjs");
    } catch {
      return null;
    }
  })();
  const row = (id, label, version, minimum, extra = {}) =>
    record(id, {
      label,
      kind: "tool",
      version,
      minimum: minimum || null,
      optional: true,
      repairable: false,
      health:
        !extra.path && !version
          ? "missing"
          : version && minimum && !meets(version, minimum)
            ? "outdated"
            : "ready",
      ...extra,
    });
  const gitVersion = firstVersion(capture("git", ["--version"]));
  const entries = [
    row("git", "Git", gitVersion, versions.gitMinimum, {
      path: locate(win ? "git.exe" : "git"),
      source: "git-scm.com",
      capability: ["version-control", "agent-tools"],
    }),
  ];
  if (win) {
    const pwshVersion = firstVersion(
      capture("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"]),
    );
    entries.push(
      row("powershell", "PowerShell 7", pwshVersion, versions.powershellMinimum, {
        path: locate("pwsh.exe"),
        source: "github.com/PowerShell/PowerShell",
        capability: ["scripts", "agent-tools"],
      }),
    );
  }
  const ffmpegOut = capture("ffmpeg", ["-version"]);
  entries.push(
    row("ffmpeg", "FFmpeg", firstVersion(ffmpegOut), null, {
      path: locate(win ? "ffmpeg.exe" : "ffmpeg"),
      source: "gyan.dev / ffmpeg.org",
      capability: ["audio", "voice"],
      health: ffmpegOut ? "ready" : "missing",
    }),
  );
  // The same places setup looks (scripts/setup-windows.ps1 Test-TesseractPresent, check-environment.cjs): PATH first, then
  // the installer's own folder, because the UB-Mannheim installer does not put itself on PATH.
  const tesseractExe = (() => {
    if (capture("tesseract", ["--version"])) return "tesseract";
    if (!win) return "tesseract";
    for (const base of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
      if (!base) continue;
      const exe = path.join(base, "Tesseract-OCR", "tesseract.exe");
      if (fs.existsSync(exe)) return exe;
    }
    return "tesseract";
  })();
  const tesseractOut = capture(tesseractExe, ["--list-langs"]);
  const langs = probes && tesseractOut ? probes.tesseractLanguages(tesseractOut) : null;
  const hindiFolder =
    langs && langs.listed && !langs.hin ? fridayTessdataLangs(tesseractExe, capture) : null;
  entries.push(
    row("tesseract", "Tesseract OCR", firstVersion(capture(tesseractExe, ["--version"])), null, {
      path:
        tesseractExe === "tesseract" ? locate(win ? "tesseract.exe" : "tesseract") : tesseractExe,
      source: "github.com/UB-Mannheim/tesseract",
      capability: ["screen-reading", "ocr"],
      health: tesseractOut ? "ready" : "missing",
      detail:
        langs && langs.listed
          ? `languages: ${langs.langs.join(", ")}${
              langs.hin
                ? ""
                : hindiFolder
                  ? `; Hindi: FRIDAY's folder (${hindiFolder.langs.join(", ")}), used by FRIDAY's OCR`
                  : " (Hindi data not added yet)"
            }`
          : null,
    }),
  );
  if (win) {
    const dll = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "vcruntime140.dll");
    const present = fs.existsSync(dll);
    const vcVersion =
      (probes ? probes.vcRuntimeVersion(capture, { dll: present ? dll : "" }) : null)?.version ||
      null;
    const floor = versions.vcRedistMinimum || null;
    const verdict = probes && floor ? probes.vcRedistRow(vcVersion, floor) : null;
    entries.push(
      row("vc-runtime", "Visual C++ runtime", vcVersion, null, {
        path: present ? dll : null,
        minimum: floor,
        source: "microsoft.com",
        capability: ["native-wheels", "model-runtimes"],
        health: !present ? "missing" : verdict && !verdict.ok ? "outdated" : "ready",
      }),
    );
  }
  return entries;
}

const KERNEL_IMPORTS = ["fastapi", "uvicorn", "httpx", "pydantic", "yaml"];

function probePythonDeps() {
  const exe = runtime.venvPython;
  if (!fs.existsSync(exe)) {
    return record("python-deps", {
      label: "Kernel Python packages",
      kind: "dependencies",
      source: "pypi.org",
      capability: ["kernel"],
      repairable: true,
      detail: "the FRIDAY Python environment is missing",
    });
  }
  const code = `import json;m=[]\nfor n in ${JSON.stringify(KERNEL_IMPORTS)}:\n    try:\n        __import__(n)\n    except Exception:\n        m.append(n)\nprint(json.dumps(m))`;
  const out = capture(exe, ["-c", code], { timeout: 60000 });
  let missing = null;
  try {
    missing = JSON.parse(
      String(out || "")
        .trim()
        .split(/\r?\n/)
        .pop(),
    );
  } catch {
    missing = null;
  }
  return record("python-deps", {
    label: "Kernel Python packages",
    kind: "dependencies",
    path: path.join(root, "kernel", "requirements.txt"),
    source: "pypi.org",
    capability: ["kernel", "chat", "memory"],
    repairable: true,
    version: missing && missing.length === 0 ? "complete" : null,
    health: missing === null ? "broken" : missing.length ? "missing" : "ready",
    detail: missing && missing.length ? `missing: ${missing.join(", ")}` : null,
  });
}

function electronBinary() {
  const dir = path.join(root, "node_modules", "electron");
  const pathFile = path.join(dir, "path.txt");
  if (!fs.existsSync(pathFile)) return null;
  const rel = fs.readFileSync(pathFile, "utf8").trim();
  const exe = path.join(dir, "dist", rel);
  return fs.existsSync(exe) ? exe : null;
}

function probeElectron() {
  const installed = packagedApp();
  if (installed) {
    return record("electron", {
      label: "Electron runtime",
      kind: "runtime",
      version: process.versions.electron,
      path: installed.exe,
      minimum: versions.electronMinimum,
      source: "github.com/electron/electron",
      capability: ["desktop", "windows-exe"],
      health: meets(process.versions.electron, versions.electronMinimum) ? "ready" : "outdated",
      detail: "built into the installed FRIDAY.exe",
    });
  }
  const exe = electronBinary();
  let version = null;
  try {
    version = JSON.parse(
      fs.readFileSync(path.join(root, "node_modules", "electron", "package.json"), "utf8"),
    ).version;
  } catch {
    version = null;
  }
  return record("electron", {
    label: "Electron runtime",
    kind: "runtime",
    version,
    path: exe,
    minimum: versions.electronMinimum,
    source: "github.com/electron/electron",
    capability: ["desktop", "windows-exe"],
    repairable: true,
    health: !exe ? "missing" : meets(version, versions.electronMinimum) ? "ready" : "outdated",
    detail: exe ? null : "electron.exe was not extracted by npm install",
  });
}

function probeNodeModules() {
  // Accept any resolved install (npm, bun or pnpm): what matters is that the
  // packages FRIDAY actually loads are present and executable.
  const installed = packagedApp();
  if (installed) {
    return record("node-modules", {
      label: "Electron/app dependencies",
      kind: "dependencies",
      path: installed.appPath,
      source: "package-lock.json",
      capability: ["desktop"],
      version: "bundled",
      health: "ready",
      detail: "bundled inside the installed app",
    });
  }
  const required = ["electron", "vite", "react"];
  const present = required.every((name) => fs.existsSync(path.join(root, "node_modules", name)));
  return record("node-modules", {
    label: "Electron/app dependencies",
    kind: "dependencies",
    path: present ? path.join(root, "node_modules") : null,
    source: "package-lock.json",
    capability: ["build", "desktop", "browser"],
    repairable: true,
    version: present ? "installed" : null,
    health: present ? "ready" : "missing",
  });
}

function probeKernel() {
  // In the installed EXE the kernel ships as extraResources (resources/kernel);
  // in a source checkout it is <project>/kernel. The packaged copy wins so the
  // EXE never depends on a development tree that may not exist.
  const packaged = path.join(process.resourcesPath || "", "kernel", "main.py");
  const entry = path.join(root, "kernel", "main.py");
  const file = fs.existsSync(packaged) ? packaged : fs.existsSync(entry) ? entry : null;
  let health = file ? "ready" : "missing";
  let detail = null;
  if (file && fs.existsSync(runtime.venvPython)) {
    // py_compile must never write into the install directory: Program Files is
    // read-only for a normal user and the failed write reported a healthy
    // kernel as "broken", which blocked the whole ENVIRONMENT check.
    const cacheFile = path.join(
      fs.mkdtempSync(path.join(require("node:os").tmpdir(), "friday-kernel-")),
      "kernel.pyc",
    );
    // The raw result is used (not capture()) so the REAL reason is visible:
    // capture() collapses "interpreter could not even run" and "the file has a
    // syntax error" into the same null, which reported a healthy kernel as
    // broken and blocked the whole ENVIRONMENT check.
    let result = null;
    try {
      result = spawnDirect(
        runtime.venvPython,
        [
          "-c",
          "import sys,py_compile;py_compile.compile(sys.argv[1],cfile=sys.argv[2],doraise=True)",
          file,
          cacheFile,
        ],
        {
          cwd: root,
          timeout: 60000,
          env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
        },
      );
    } catch (error) {
      result = { error };
    }
    try {
      fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
    } catch {
      /* temp cleanup is best effort */
    }
    const output = `${result?.stdout || ""}${result?.stderr || ""}`.trim();
    if (result && !result.error && result.status === 0) {
      // compiles cleanly
    } else if (/SyntaxError|PyCompileError|IndentationError/i.test(output)) {
      health = "broken";
      detail = `kernel/main.py failed to compile — ${output.split(/\r?\n/).pop()}`;
    } else {
      // The kernel file exists and ships with FRIDAY; the compile check itself
      // could not run (interpreter busy, timeout, sandboxed temp dir). That is
      // not a broken kernel, so it must not block the environment.
      detail = `compile check did not run — ${result?.error?.message || output || `exit ${result?.status}`}`;
    }
  }

  return record("kernel", {
    label: "FRIDAY Python kernel",
    kind: "component",
    path: file,
    version: file ? "source" : null,
    source: "project",
    capability: ["chat", "tools", "memory"],
    health,
    detail,
  });
}

function probeDatabase() {
  const db = resolveDatabaseFile();
  if (!fs.existsSync(runtime.venvPython)) {
    return record("database", {
      label: "SQLite database",
      kind: "storage",
      path: db,
      source: "scripts/init-runtime.cjs",
      capability: ["chat-history", "memory", "tasks"],
      repairable: true,
      detail: "cannot be verified without the FRIDAY Python environment",
    });
  }
  const code = [
    "import json,sqlite3",
    `c=sqlite3.connect(${JSON.stringify(db)})`,
    "i=c.execute('PRAGMA integrity_check').fetchone()[0]",
    "t=[r[0] for r in c.execute(\"SELECT name FROM sqlite_master WHERE type='table'\")]",
    "v=c.execute('select sqlite_version()').fetchone()[0]",
    "c.close()",
    "print(json.dumps({'integrity':i,'tables':t,'version':v}))",
  ].join("\n");
  const out = capture(runtime.venvPython, ["-c", code], { timeout: 30000 });
  let report = null;
  try {
    report = JSON.parse(
      String(out || "")
        .trim()
        .split(/\r?\n/)
        .pop(),
    );
  } catch {
    report = null;
  }
  const ok = report && report.integrity === "ok" && (report.tables || []).includes("chats");
  return record("database", {
    label: "SQLite database",
    kind: "storage",
    path: db,
    version: report?.version || null,
    minimum: versions.sqliteMinimum,
    source: "scripts/init-runtime.cjs",
    capability: ["chat-history", "memory", "tasks"],
    repairable: true,
    health: ok ? "ready" : fs.existsSync(db) ? "broken" : "missing",
    detail: report ? `${(report.tables || []).length} tables` : "database could not be opened",
  });
}

function probeConfig() {
  const files = [
    path.join(root, "config", "kernel.yaml"),
    path.join(root, "config", "models.yaml"),
    path.join(root, "config", "toolchain-versions.json"),
  ];
  const missing = files.filter((f) => !fs.existsSync(f));
  return record("config", {
    label: "Configuration",
    kind: "component",
    path: path.join(root, "config"),
    version: missing.length ? null : "complete",
    source: "project",
    capability: ["kernel", "models", "versions"],
    health: missing.length ? "missing" : "ready",
    detail: missing.length ? `missing: ${missing.map((f) => path.basename(f)).join(", ")}` : null,
  });
}

function probeBrowserBundle() {
  const installed = packagedApp();
  const desktop = installed
    ? path.join(installed.appPath, "dist-desktop", "index.html")
    : path.join(root, "dist-desktop", "index.html");
  const web = path.join(root, "dist", "index.html");
  const file = fs.existsSync(desktop) ? desktop : fs.existsSync(web) ? web : null;
  return record("renderer", {
    label: "FRIDAY interface bundle",
    kind: "component",
    path: file,
    version: file ? "built" : null,
    source: "vite",
    capability: ["browser", "desktop-window"],
    repairable: true,
    // Missing until `npm run build:desktop` / `npm run build:win`. Setup and
    // Doctor must still PASS so a fresh clone can pack; the pack step builds it.
    optional: true,
    health: file ? "ready" : "missing",
    detail: file ? null : "run npm run build:desktop or npm run build:win",
  });
}

/** The installed Windows app, when FRIDAY has been installed on this PC. */
function installedApp() {
  if (!win) return null;
  const candidates = [
    path.join(process.env.LOCALAPPDATA || "", "Programs", "FRIDAY", "FRIDAY.exe"),
    path.join(process.env.PROGRAMFILES || "", "FRIDAY", "FRIDAY.exe"),
    path.join(root, "release", "win-unpacked", "FRIDAY.exe"),
  ];
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

function probeInstalledApp() {
  const running = packagedApp();
  const exe = running ? running.exe : installedApp();
  let version = null;
  if (running) version = running.version;
  else if (exe) {
    try {
      version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    } catch {
      version = "installed";
    }
  }
  return record("installed-app", {
    label: "Installed FRIDAY (Windows)",
    kind: "application",
    path: exe,
    version,
    source: "FRIDAY-Setup.exe",
    capability: ["windows-exe"],
    optional: true,
    health: exe ? "ready" : "missing",
    // The installer is made by the build, not fetched by the Install Manager: the row names its own command.
    detail: win
      ? exe
        ? null
        : "run npm run build:win, then install the FRIDAY-Setup.exe it makes"
      : "Windows only — not applicable on this platform",
  });
}

/**
 * The languages of FRIDAY's own tessdata folder (diagram-ocr.userTessdataDir, where setup puts hin when Tesseract's
 * folder is not writable), read with the same rule FRIDAY's OCR uses (diagram-ocr.chooseLanguages): the engine is asked
 * with TESSDATA_PREFIX set to that folder. `{ folder, langs }` when the folder holds hin, else null. Never throws.
 */
function fridayTessdataLangs(
  exe,
  run = capture,
  { env = process.env, platform = process.platform, folder: given } = {},
) {
  try {
    const ocr = require("./electron-module.cjs").load("diagram-ocr.cjs");
    const folder = given === undefined ? ocr.userTessdataDir(env, platform) : given;
    if (!folder || !fs.existsSync(path.join(folder, "hin.traineddata"))) return null;
    const out = run(exe, ["--list-langs"], { env: { ...env, TESSDATA_PREFIX: folder } });
    const langs = out ? ocr.parseLangList(out) : [];
    return langs.includes("hin") ? { folder, langs } : null;
  } catch {
    return null;
  }
}

/**
 * The llama.cpp engine setup's engines phase installs (runtime/engines/llama.cpp/<tag>), read from its folder marker
 * (electron/llama-runtime.cjs installedBuild): version is the build tag, `backend` cuda / vulkan / cpu, health ready,
 * broken (an unverified build) or missing. The main runner; repaired by the same engines phase as Ollama.
 */
function probeLlamaCpp(dataRoot = pickedRoot(), { needed = false, llama } = {}) {
  let build = null;
  let marker = null;
  try {
    const runtime = llama || require("./electron-module.cjs").load("llama-runtime.cjs");
    build = runtime.installedBuild(dataRoot);
    const folders = runtime.orderedFolders(runtime.engineDir(dataRoot));
    marker = folders[0]?.marker || null;
  } catch {
    build = null;
  }
  const tag = marker && typeof marker.tag === "string" ? marker.tag : null;
  return record("llama.cpp", {
    label: "llama.cpp (main runner)",
    kind: "model-runtime",
    version: tag,
    path: build?.server || null,
    source: "github.com/ggml-org/llama.cpp",
    capability: ["local-chat", "friday-core"],
    backend:
      build?.backend || (marker && typeof marker.backend === "string" ? marker.backend : null),
    health: !build ? "missing" : build.trusted ? "ready" : "broken",
    detail: !build
      ? "not in runtime/engines/llama.cpp - npm run doctor runs the engines phase that installs it"
      : build.trusted
        ? `${build.backend || "cpu"} build${tag ? ` ${tag}` : ""}`
        : "the build in use is not verified - npm run doctor installs it again",
    optional: !needed,
    repairable: true,
  });
}

/**
 * Summary rows read from the root index (electron/install-inventory.cjs, <root>/inventory.json; the folders themselves
 * when no index is written yet), so the registry knows what setup installed without a probe of its own: the speech
 * weights, the training kits and the CUDA libraries in the venv (setup's `package:cuda-libs` record). All optional.
 */
function probeIndexed(dataRoot = pickedRoot(), { inventory: injected } = {}) {
  let items = [];
  try {
    const index = require("./electron-module.cjs").load("install-inventory.cjs");
    const saved = injected === undefined ? index.readInventory(dataRoot) : injected;
    if (saved && Array.isArray(saved.items) && saved.schemaVersion >= 2) items = saved.items;
    else {
      items = [
        ...index.diskRows(dataRoot).filter((row) => row.category === "Speech"),
        ...index.trainingRows(dataRoot),
      ];
      const cuda = index.setupRecords(dataRoot).records.get("package:cuda-libs");
      if (cuda)
        items.push({
          id: cuda.id,
          installed: cuda.status === "ok",
          version: cuda.version,
          path: cuda.path,
        });
    }
  } catch {
    items = [];
  }
  const ready = (rows) => rows.filter((row) => row.installed === true);
  const names = (rows) =>
    rows.map((row) => String(row.fridayName || row.id).replace(/^(stt-|training:)/, ""));
  const speech = items.filter((row) => row.category === "Speech");
  const kits = items.filter((row) => row.category === "Training kit");
  const cuda = items.find((row) => row.id === "package:cuda-libs");
  const summary = (id, label, rows, capability, none) => {
    const good = ready(rows);
    return record(id, {
      label,
      kind: "indexed",
      version: good.length ? `${good.length} ready` : null,
      source: "FRIDAY root index (inventory.json)",
      capability,
      health: good.length ? "ready" : "missing",
      detail: good.length
        ? `${names(good).join(", ")}${rows.length > good.length ? `; not whole: ${names(rows.filter((row) => row.installed !== true)).join(", ")}` : ""}`
        : rows.length
          ? `not whole yet: ${names(rows).join(", ")} - npm run doctor`
          : none,
      optional: true,
    });
  };
  return [
    summary(
      "speech-runtime",
      "Speech weights (cache/stt)",
      speech,
      ["voice", "stt"],
      "none on disk yet - the voice setup fetches the size this PC plans",
    ),
    summary(
      "training-kit",
      "Training kits (training/envs)",
      kits,
      ["fine-tune"],
      "none installed - setup adds them where the PC can train",
    ),
    record("cuda-libs", {
      label: "CUDA libraries for speech (venv)",
      kind: "indexed",
      version: cuda?.version || null,
      source: "FRIDAY root index (setup's package:cuda-libs record)",
      capability: ["voice", "gpu"],
      health: cuda
        ? cuda.installed === true || cuda.status === "Ready"
          ? "ready"
          : "missing"
        : "missing",
      detail: cuda ? null : "not installed - setup adds them on a PC with an NVIDIA GPU",
      optional: true,
    }),
  ];
}

function probeModelRuntimes() {
  const installedOllama = require("./electron-module.cjs")
    .load("local-library.cjs")
    .findInstalledOllama();
  const ollama = locate(win ? "ollama.exe" : "ollama") || installedOllama?.exe || null;
  const ollamaVersion = installedOllama?.version || null;
  // The setup installs Ollama on a Windows PC that builds FRIDAY, so there it is needed, not optional.
  const needed =
    win && require("./prefetch-toolkit.cjs").skipReason(process.env, process.platform) === "";
  // llama.cpp is the main runner: with it in place a missing Ollama, the second one, holds nothing up.
  const main = probeLlamaCpp(pickedRoot(), { needed });
  const ollamaNeeded = needed && main.health !== "ready";
  const entries = [
    main,
    record("ollama", {
      label: "Ollama (local models)",
      kind: "model-runtime",
      version: ollamaVersion,
      path: ollama,
      source: "ollama.com",
      capability: ["local-chat", "embeddings"],
      health: ollama ? "ready" : "missing",
      detail: ollama
        ? null
        : needed
          ? "installed by setup - run npm run doctor"
          : "not installed on this run; cloud models still work, and npm run setup installs it on your PC",
      optional: !ollamaNeeded,
    }),
    ...probeIndexed(pickedRoot()),
  ];
  return entries;
}

/* ---------------------------------------------------------------- registry */

function readRegistry() {
  try {
    return JSON.parse(fs.readFileSync(resolveRegistryFile(), "utf8"));
  } catch {
    return { version: 1, updatedAt: null, platform: process.platform, components: [] };
  }
}

function writeRegistry(registry) {
  try {
    const file = resolveRegistryFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(registry, null, 2));
  } catch {
    /* read-only data folder — the in-memory registry is still returned */
  }
  return registry;
}

/** Re-probe the machine and persist the result. */
function refreshRegistry() {
  const previous = readRegistry();
  const seen = new Map((previous.components || []).map((c) => [c.id, c]));
  const components = [
    probeNode(),
    probeNpm(),
    probeSystemPython(),
    probeVenv(),
    probePythonDeps(),
    probeNodeModules(),
    probeElectron(),
    probeKernel(),
    probeDatabase(),
    probeConfig(),
    probeBrowserBundle(),
    probeInstalledApp(),
    ...probeToolchain(),
    ...probeModelRuntimes(),
  ].map((component) => ({
    ...component,
    checkedAt: Date.now(),
    // Keep the moment a component first became usable, for diagnostics.
    readySince:
      component.health === "ready" ? seen.get(component.id)?.readySince || Date.now() : null,
  }));

  const blocking = components.filter(
    (c) =>
      !c.optional && (c.health === "missing" || c.health === "broken" || c.health === "outdated"),
  );
  return writeRegistry({
    version: 1,
    updatedAt: Date.now(),
    platform: process.platform,
    root,
    dataRoot: resolveDataRoot(),
    registryFile: resolveRegistryFile(),
    ready: blocking.length === 0,
    blocking: blocking.map((c) => c.id),
    components,
  });
}

/* ------------------------------------------------------------------ repair */
/**
 * Official-source repair chain per component. Each step is a real command that
 * downloads → verifies → installs; the component is re-probed afterwards and is
 * only reported repaired when the probe itself says it is usable.
 */
const REPAIRS = {
  // One phase of setup-python.cjs each (the same phases the fix engine of the Doctor runs): never the whole setup.
  python: [
    [process.execPath, [path.join(root, "scripts", "setup-python.cjs"), "--phase", "runtimes"]],
  ],
  "python-venv": [
    [process.execPath, [path.join(root, "scripts", "setup-python.cjs"), "--phase", "runtimes"]],
  ],
  "python-deps": [
    [process.execPath, [path.join(root, "scripts", "setup-python.cjs"), "--phase", "runtimes"]],
  ],
  // The engines phase installs Ollama and llama.cpp (prefetch-models.cjs), no chat models.
  ollama: [
    [process.execPath, [path.join(root, "scripts", "setup-python.cjs"), "--phase", "engines"]],
  ],
  "llama.cpp": [
    [process.execPath, [path.join(root, "scripts", "setup-python.cjs"), "--phase", "engines"]],
  ],
  electron: [[process.execPath, [path.join(root, "scripts", "ensure-electron.cjs")]]],
  // The clean install only: `npm install` can rewrite package-lock.json and resolve versions the lock does not hold.
  "node-modules": [[win ? "npm.cmd" : "npm", ["ci", "--no-audit", "--no-fund"]]],
  database: [[process.execPath, [path.join(root, "scripts", "init-runtime.cjs")]]],
  // vite's own script run by node: no npm, no cmd.exe, no command link (see win-spawn.cjs viteBuildPlan).
  renderer: [
    [
      process.execPath,
      [
        path.join(root, "node_modules", "vite", "bin", "vite.js"),
        "build",
        "--config",
        "vite.electron.config.ts",
      ],
    ],
  ],
};

function repairComponent(id, { onLog = () => {} } = {}) {
  const steps = REPAIRS[id];
  if (!steps) return { ok: false, id, error: `"${id}" cannot be repaired automatically.` };
  const attempts = [];
  for (const [cmd, args] of steps) {
    onLog(`[FRIDAY] repairing ${id}: ${cmd} ${args.join(" ")}`);
    const options = { encoding: "utf8", cwd: root, windowsHide: true, timeout: 20 * 60 * 1000 };
    // npm runs as node + npm-cli.js with a cleaned environment (win-spawn.cjs), not as npm.cmd through cmd.exe,
    // whose PATH on one PC held neither node nor vite ("'node' is not recognized").
    const result = /^npm(\.cmd)?$/i.test(path.basename(String(cmd)))
      ? require("./win-spawn.cjs").spawnNpm(args, options)
      : spawnOfficial(cmd, args, options);
    const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
    attempts.push({
      command: `${cmd} ${args.join(" ")}`,
      code: result.status,
      output: output.slice(-4000),
    });
    if (result.status === 0) break;
  }
  const registry = refreshRegistry();
  const component = registry.components.find((c) => c.id === id) || null;
  const ok = component?.health === "ready";
  writeLog(`repair-${id}`, { id, ok, attempts, component });
  return { ok, id, component, attempts };
}

/** Repair everything that is blocking, in dependency order. */
function repairAll(options = {}) {
  const skip = new Set(options.skip || []);
  const order = [
    "node-modules",
    "electron",
    "python",
    "python-venv",
    "python-deps",
    "llama.cpp",
    "ollama",
    "database",
    "renderer",
  ];
  let registry = refreshRegistry();
  const results = [];
  for (const id of order) {
    if (skip.has(id)) continue;
    const component = registry.components.find((c) => c.id === id);
    if (!component || component.health === "ready") continue;
    // A runner is repaired only where the setup installs it (not on hosted CI or when switched off).
    if ((id === "ollama" || id === "llama.cpp") && component.optional) continue;
    results.push(repairComponent(id, options));
    registry = readRegistry();
  }
  return { registry: refreshRegistry(), results };
}

/* -------------------------------------------------------------------- logs */

function writeLog(name, payload) {
  try {
    const logDir = resolveLogDir();
    fs.mkdirSync(logDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.writeFileSync(
      path.join(logDir, `${name}-${stamp}.json`),
      JSON.stringify({ at: Date.now(), ...payload }, null, 2),
    );
  } catch {
    /* diagnostics are best-effort and never block a repair */
  }
}

module.exports = {
  packagedApp,
  resolveLogDir,
  /** The probes that differ between a checkout and the installed app. */
  installedProbes: {
    probeNode,
    probeNodeModules,
    probeElectron,
    probeBrowserBundle,
    probeInstalledApp,
  },
  /** Resolved on each read, so a FRIDAY folder chosen after this file loaded is followed. */
  get registryFile() {
    return resolveRegistryFile();
  },
  get dataRoot() {
    return resolveDataRoot();
  },
  readRegistry,
  refreshRegistry,
  repairComponent,
  repairAll,
  installedApp,
  writeLog,
  REPAIRS,
  /** The rows read from the llama.cpp engine folder and the root index (setup's installs). */
  indexProbes: { probeLlamaCpp, probeIndexed, fridayTessdataLangs },
  registryLines,
};

/**
 * The printed rows of the registry. Every component, or (compact) only those that are not ready followed by one count line:
 * `[FRIDAY] 14 components ready, 1 for later (the command for each is on its row above)`. Pure.
 */
function registryLines(registry, { compact = false } = {}) {
  const lines = [];
  const rows = registry.components || [];
  const ready = rows.filter((c) => c.health === "ready");
  const later = rows.filter((c) => c.health !== "ready" && c.optional);
  for (const c of compact ? rows.filter((row) => row.health !== "ready") : rows) {
    const mark =
      c.health === "ready"
        ? "ok      "
        : c.optional
          ? "later   "
          : c.health.toUpperCase().padEnd(8);
    // Each later item says how it is made: its own command when it has one (the interface bundle and the installer come from
    // the build), the Install Manager only for the rest.
    const own = c.detail && /\b(?:run|npm|node)\b/i.test(c.detail);
    const how =
      compact && c.health !== "ready" && c.optional && !own
        ? `${c.detail ? "; " : " — "}install it in FRIDAY > Install Manager`
        : "";
    lines.push(
      `[FRIDAY] ${mark} ${c.label}${c.version ? ` ${c.version}` : ""}${c.detail ? ` — ${c.detail}` : ""}${how}`,
    );
  }
  if (compact)
    lines.push(
      `[FRIDAY] ${ready.length} components ready${later.length ? `, ${later.length} for later (the command for each is on its row above)` : ""}`,
    );
  return lines;
}

/* ------------------------------------------------------------------- CLI */
if (require.main === module) {
  const command = (process.argv[2] || "report").toLowerCase();
  // `npm run build:win` runs repair then deletes dist-desktop. Do not spend a
  // Vite build on a bundle that the pack step rebuilds. Pass --with-renderer
  // when Doctor/Install Manager should compile the interface now.
  const skipRenderer = command === "repair" && !process.argv.includes("--with-renderer");
  let repaired = null;
  if (command === "repair") repaired = repairAll({ skip: skipRenderer ? ["renderer"] : [] });
  const registry = repaired ? repaired.registry : refreshRegistry();
  // What the repair really did, for Doctor's table (a step that repaired nothing is KEPT, one that did is DONE).
  if (repaired) {
    try {
      require("./verified-stamp.cjs").tally("registry", {
        installed: repaired.results.filter((item) => item.ok).length,
        kept: registry.components.filter((item) => item.health === "ready").length,
        failed: repaired.results.filter((item) => !item.ok).length,
      });
    } catch {
      /* the tally is a courtesy */
    }
  }
  // Doctor's step 9 prints what needs a look and one count; every row is FRIDAY_VERBOSE=1, --verbose, or `report`.
  const compact =
    command === "repair" &&
    !process.argv.includes("--verbose") &&
    String(process.env.FRIDAY_VERBOSE || "") !== "1";
  for (const line of registryLines(registry, { compact })) console.log(line);
  console.log(`[FRIDAY] registry: ${resolveRegistryFile()}`);
  if (!registry.ready) {
    console.error(`[FRIDAY] not ready: ${registry.blocking.join(", ")}`);
    process.exit(1);
  }
  console.log("[FRIDAY] environment registry: READY");
}
