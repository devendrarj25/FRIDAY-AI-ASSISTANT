/**
 * FRIDAY — environment check for a fresh Windows PC.
 *
 * Detects every runtime FRIDAY needs to build and run and prints the exact official
 * installation command for anything missing.
 *
 * Two tiers. A BLOCKER row (Node.js and npm, the Python environment and the kernel packages, Electron and its binary,
 * the build tools, the installer tools) is what the build cannot run without: a missing one prints MISSING and the
 * script exits 1. Every other row the setup downloads (FFmpeg, Tesseract, the Visual C++ runtime, Ollama, the agent
 * tools, the speech, voice and chat models, the voice packages) is a NOTICE when it is missing: it prints NOTICE, is
 * recorded in <FRIDAY_ROOT>/runtime/setup-notices.json (scripts/setup-notices.cjs) so FRIDAY > Install Manager / Models
 * can finish it, and the exit stays 0. FRIDAY_SETUP_STRICT=1 turns every notice back into a failure.
 * What cannot apply to this PC (CUDA without an NVIDIA driver, Windows Sandbox on an edition without it) is shown as
 * not applicable, not as a warning.
 *
 *   node scripts/check-environment.cjs          report
 *   node scripts/check-environment.cjs --fix    repair what FRIDAY can install through the fix engine (doctor-fix.cjs),
 *                                               then check again once (no loop)
 *   node scripts/check-environment.cjs --json   one JSON document of every row (id, phase, found, want, fix, ...) and
 *                                               nothing else: no table, nothing recorded; what the fix engine reads
 *   node scripts/check-environment.cjs --summary   the rows that need a look, as one 80-column table
 *   node scripts/check-environment.cjs --fix --in-setup   the same inside setup or Doctor: rows are recorded as notices and
 *                                               the table prints once; the open-items list is left to the owner command
 *   node scripts/check-environment.cjs --strict report + fail on warnings
 *
 * Without --fix nothing is downloaded, installed or modified: this is what step 11 of `npm run setup` runs (report only),
 * and a broken row becomes a recorded notice plus the exact command that finishes it. `npm run doctor` reads `--json` and
 * repairs through scripts/doctor-fix.cjs (it never runs --fix); the build runs `--fix --summary`; `npm run setup`
 * installs the whole list in its own steps. While pip's 30 minute stop of step 4
 * is open (notice package:pip-timeout), --fix leaves the Python repair alone and says `continue later`.
 */
const { spawnSync } = require("node:child_process");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const fs = require("node:fs");
const path = require("node:path");
const { spawnCaptured, spawnNpm } = require("./win-spawn.cjs");
const probes = require("./doctor-probes.cjs");
const setupNotices = require("./setup-notices.cjs");
const { PREFIX } = require("./console-table.cjs");
// The want of a voice file is a phrase that reads after the found state ("missing; npm run setup downloads it, so ...").
const VOICE_WANT = "npm run setup downloads it, so FRIDAY listens, talks and answers offline";
const VOICE_PHASES = ["voice-runtimes", "voice-packs", "voice-models"];
// Only a row whose want is such a phrase is joined to its found state with a semicolon; any other row (a chat model's "every
// layer of the model on disk", a tool's version) says "wanted ...".
const wantIsPhrase = (row) => row.want === VOICE_WANT || VOICE_PHASES.includes(row.phase);
// Tools that setup or Doctor just installed or upgraded are on the registry PATH, not on
// the PATH this console started with: read it first so they are not reported missing.
require("./win-path.cjs").refreshWindowsPath();

const root = path.resolve(__dirname, "..");
const win = process.platform === "win32";
const strict = process.argv.includes("--strict");
// --in-setup: a run started inside setup or Doctor. The notice record still gets every row, and the table prints once,
// but the list of open items is not repeated here: the command that owns the closing block prints it (once).
const inSetup = process.argv.includes("--in-setup");
// --json: the rows as data for the fix engine (scripts/doctor-fix.cjs). Prints one document and records nothing.
const jsonMode = process.argv.includes("--json");
// A read-only look at the FRIDAY folder never records the checkout as its home (a --json run changes nothing).
const rootOptions = jsonMode ? { record: false } : {};
// FRIDAY_SETUP_STRICT=1 (or the older prefetch strict switches): a notice fails again, for a machine that must be complete.
const noticesFail = setupNotices.isStrict();
const versions = JSON.parse(
  fs.readFileSync(path.join(root, "config", "toolchain-versions.json"), "utf8"),
);

const capture = (exe, args, timeout = 15000) => {
  try {
    const r = spawnCaptured(exe, args, {
      encoding: "utf8",
      cwd: root,
      windowsHide: true,
      timeout,
    });
    if (r.status !== 0) return null;
    // wsl.exe prints UTF-16; read as UTF-8 every letter is followed by a NUL.
    return `${r.stdout || ""}${r.stderr || ""}`.replace(/\u0000/g, "").trim();
  } catch {
    return null;
  }
};

// A tool whose newer copy was installed beside an older one (CMake, Pandoc) is found at the copy setup chose to
// use first (runtime/managed-path.json `first`), so this check names the version FRIDAY really runs.
if (win) {
  try {
    const managedPath = require("../electron/managed-path.cjs");
    const first = managedPath.readFirst(
      require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
    );
    if (first.length) process.env.PATH = managedPath.withFirstPath(process.env.PATH, first);
  } catch {
    /* without a recorded choice the PATH order stands */
  }
}

/** PATH first, then well-known install folders (winget often skips user PATH). */
/** An NVIDIA card nvidia-smi lists: the run's PC record answers it (no second nvidia-smi), the probe only without one. */
function nvidiaCardPresent() {
  try {
    const root = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
    // The record's NVIDIA verdict is final: a measured "no NVIDIA card" asks nvidia-smi nothing.
    const verdict = require("./prefetch-models.cjs").recordedNvidiaVerdict(root, process.env);
    if (verdict) return verdict.present;
  } catch {
    /* no record: the probe answers */
  }
  return !!capture("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]);
}

function captureCommand(names, args, extraDirs = []) {
  for (const name of names) {
    const hit = capture(name, args);
    if (hit) return hit;
  }
  if (!win) return null;
  for (const dir of extraDirs) {
    if (!dir) continue;
    for (const name of names) {
      const exe = path.join(dir, name);
      if (!fs.existsSync(exe)) continue;
      const hit = capture(exe, args);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * What a program printed on stdout AND stderr, whatever its exit code ("" when it could not start). `capture` drops a
 * failing run; this keeps the cause a failing run printed (a Tesseract with a bad TESSDATA_PREFIX lists nothing and says why).
 */
function captureAll(exe, args, { env = {}, timeout = 15000 } = {}) {
  try {
    const r = spawnCaptured(exe, args, {
      encoding: "utf8",
      cwd: root,
      windowsHide: true,
      timeout,
      env: { ...process.env, ...env },
    });
    if (r.error) return "";
    return `${r.stdout || ""}\n${r.stderr || ""}`.replace(/\u0000/g, "").trim();
  } catch {
    return "";
  }
}

/** The full path of the first of `names` found on PATH or in `extraDirs` (those only on Windows); "" when none. */
function locateProgram(names, extraDirs = []) {
  const dirs = [...String(process.env.PATH || "").split(path.delimiter), ...(win ? extraDirs : [])];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of names) {
      const file = path.join(dir.replace(/^"|"$/g, ""), name);
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {
        /* the next one */
      }
    }
  }
  return "";
}

/** The download hosts of a setup job by id (the Ollama installer, for one), from the real plan with every switch on. */
function jobHostsOf(id) {
  try {
    // A read-only look: it must never record the checkout as the FRIDAY home in the registry.
    const jobs = require("./prefetch-models.cjs").prefetchPlan(
      require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root,
      {
        ...process.env,
        CI: "",
        GITHUB_ACTIONS: "",
        FRIDAY_PREFETCH: "1",
        FRIDAY_PREFETCH_OLLAMA: "1",
      },
      "win32",
      {},
    );
    return probes.jobHosts(jobs.find((job) => job.id === id));
  } catch {
    return [];
  }
}

/** The hosts a tool of electron/toolchain.cjs is fetched from (winget's index, then the vendor installer). */
function toolHostsOf(id) {
  try {
    return probes.toolHosts(require("../electron/toolchain.cjs").toolById(id));
  } catch {
    return [];
  }
}

const firstVersion = (text) =>
  text ? (text.match(/\d+\.\d+(\.\d+)?/) || [text.split(/\r?\n/)[0]])[0] : null;
const parts = (v) =>
  String(v || "")
    .split(".")
    .map((part) => Number(part) || 0);
const compare = (left, right) => {
  const a = parts(left);
  const b = parts(right);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  }
  return 0;
};
const supported = (found, minimum) => !!found && compare(found, minimum) >= 0;
const minimumLabel = (minimum) => `>=${minimum}`;

/** Supported version set — keep in sync with INSTALL.md and package.json engines. */
const SUPPORTED = {
  node: minimumLabel(versions.nodeMinimum),
  npm: minimumLabel(versions.npmMinimum),
  python: minimumLabel(versions.pythonMinimum),
  git: minimumLabel(versions.gitMinimum),
  powershell: minimumLabel(versions.powershellMinimum),
};

/**
 * The setup downloads these on a Windows PC, so a missing one is a failure, not a
 * warning. Hosted CI, an offline build and FRIDAY_PREFETCH*=0 keep them optional
 * because the step that installs them does not run there either.
 */
const toolsRequired =
  win && require("./prefetch-toolkit.cjs").skipReason(process.env, process.platform) === "";
const elevatedRequired =
  toolsRequired && String(process.env.FRIDAY_PREFETCH_TOOLKIT_ELEVATED ?? "1").trim() !== "0";
/**
 * Why a tool row is not required on this run. A row that is not required is never
 * called "optional": it names the step that does not run here, so the report
 * never reads as a tool FRIDAY can do without.
 */
const notRequiredBecause = (elevated = false) => {
  const reason = require("./prefetch-toolkit.cjs").skipReason(process.env, process.platform);
  if (reason) return `not installed on this run (${reason}); npm run setup installs it on your PC`;
  if (elevated)
    return "not installed on this run (FRIDAY_PREFETCH_TOOLKIT_ELEVATED=0 skips administrator tools)";
  // Inside setup or Doctor (--in-setup) this pass is report only: it installs nothing, and the next command does.
  if (inSetup)
    return "report only: this final check installs nothing here; npm run setup (or npm run doctor) installs it";
  return "this run does not install it (hosted CI, FRIDAY_OFFLINE=1 or FRIDAY_PREFETCH_STRICT=0); npm run setup installs it on your PC";
};
/**
 * Capability packages (requirements-capabilities.txt) are required on a Windows PC that builds
 * FRIDAY, exactly where npm run setup:python stops when one is missing. Hosted CI, an offline
 * build and FRIDAY_PREFETCH_STRICT=0 keep them reported only. chromadb stays reported only
 * everywhere: FRIDAY falls back to SQLite memory without it.
 */
const capabilitiesRequired =
  win &&
  !process.env.CI &&
  !process.env.GITHUB_ACTIONS &&
  !probes.envFlag(process.env.FRIDAY_OFFLINE) &&
  String(process.env.FRIDAY_PREFETCH_STRICT ?? "1").trim() !== "0";
/**
 * Windows Sandbox needs Pro, Enterprise or Education; Home can never install it. The edition is read from the PC record
 * (the registry EditionID the one measurement stored); only a PC with no recorded edition is asked, once, by the registry.
 */
const windowsEdition = (recordedFacts = null) => {
  if (!win) return "";
  const recorded = String(recordedFacts?.os?.edition ?? "").trim();
  if (recorded) return recorded;
  return (
    capture("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion').EditionID",
    ]) || ""
  );
};

const checks = [];
const add = (c) => checks.push(c);
/** The fix of a missing npm: `npm run setup` cannot run then, the CMD wrapper needs no npm. */
const NODE_RECOVERY =
  "scripts\\setup-windows.cmd (it needs no npm; scripts\\update-node.cmd repairs only Node.js)";
/** Absolute path of the interpreter FRIDAY would use, filled in below. */
let pythonExecutable = null;

// ---------------------------------------------------------------- required
{
  const v = process.versions.node;
  add({
    name: "Node.js",
    blocker: true,
    required: true,
    ok: supported(v, versions.nodeMinimum),
    found: `v${v}`,
    want: SUPPORTED.node,
    // This check runs on Node.js, so `npm run setup` can still start; when npm is gone the npm row names the CMD wrapper.
    fix: "npm run setup",
    url: "https://nodejs.org/en/download",
  });
}
{
  const npmOut = (() => {
    try {
      const r = spawnNpm(["--version"], { cwd: root, timeout: 15000 });
      if (r.status !== 0) return null;
      return `${r.stdout || ""}${r.stderr || ""}`.trim();
    } catch {
      return null;
    }
  })();
  const v = firstVersion(npmOut);
  add({
    name: "npm",
    blocker: true,
    required: true,
    ok: supported(v, versions.npmMinimum),
    found: v ? `v${v}` : "not found",
    want: SUPPORTED.npm,
    // npm itself is gone: `npm run setup` cannot start, the CMD wrapper needs no npm (and update-node.cmd repairs Node.js only).
    fix: v ? "npm run setup" : NODE_RECOVERY,
    url: "https://docs.npmjs.com/downloading-and-installing-node-js-and-npm",
  });
}
if (win) {
  // The build and Doctor start node scripts directly, so a console whose cmd.exe cannot find node or npm no longer
  // stops them; it still breaks `npm run <script>` and tools that start a command by name, which is what ended a
  // build with "'node' is not recognized" on one PC. This asks cmd.exe itself, with the PATH this console has.
  const pathText = String(process.env.Path || process.env.PATH || "");
  const found = spawnSync(
    process.env.ComSpec || "cmd.exe",
    ["/d", "/s", "/c", "where node && where npm"],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    },
  );
  const reachable = found.status === 0;
  add({
    name: "Shell PATH (cmd.exe)",
    required: false,
    skip: "a console that cannot find node or npm by name does not stop the build; open a new terminal if a script says 'node' is not recognized",
    group: "shell-path",
    ok: reachable,
    found: reachable
      ? `node and npm found (PATH ${pathText.length} chars)`
      : `cmd.exe cannot find node or npm (PATH ${pathText.length} chars)`,
    want: "cmd.exe finds node and npm by name",
    fix: "open a new terminal (a console started before the install has the old PATH), then run npm run doctor",
    url: "https://docs.npmjs.com/cli/commands/npm-run-script",
  });
}
{
  // A real interpreter prints its own path; the Windows Store stub does not.
  const probe = (exe, prefix = []) => {
    const out = capture(exe, [
      ...prefix,
      "-c",
      "import sys;print(sys.executable);print('.'.join(map(str,sys.version_info[:3])))",
    ]);
    if (!out) return null;
    const [executable, version] = out.split(/\r?\n/);
    if (!executable || !fs.existsSync(executable)) return null;
    return { executable, version };
  };
  const runtime = require("./python-runtime.cjs");
  const venvPython = runtime.resolveVenvPython();
  const venvDir = path.dirname(path.dirname(venvPython));
  const candidates = [[venvPython, []]];

  let found = null;
  for (const [exe, prefix] of candidates) {
    if (path.isAbsolute(exe) && !fs.existsSync(exe)) continue;
    found = probe(exe, prefix);
    if (found) break;
  }
  const okVersion = found && supported(found.version, versions.pythonMinimum);

  // The isolated FRIDAY environment itself: folder + interpreter binary must exist.
  const places = require("./electron-module.cjs").load("python-places.cjs");
  // An environment whose base Python is gone keeps its files: python.exe is there and only answers with an error.
  const stands = places.environmentStands(venvDir);
  const venvFile =
    fs.existsSync(venvPython) &&
    (() => {
      try {
        return fs.statSync(venvPython).size > 0;
      } catch {
        return false;
      }
    })();
  add({
    name: "Python .venv (FRIDAY runtime)",
    blocker: true,
    required: true,
    group: "python-runtime",
    ok: !!venvFile && stands,
    found: venvFile
      ? stands
        ? venvPython
        : `${venvPython} points to a Python that is not there: ${places.environmentFacts(venvDir)?.home}`
      : fs.existsSync(venvDir)
        ? "present but interpreter binary missing/empty"
        : "not created",
    want: `isolated environment at ${venvDir} with a working interpreter`,
    fix: "npm run setup:python",
    url: "https://docs.python.org/3/library/venv.html",
  });

  add({
    name: "Python",
    blocker: true,
    required: true,
    group: "python-runtime",
    ok: !!okVersion,
    found: found ? `${found.version} (${found.executable})` : "not found",
    want: `${SUPPORTED.python} in ${venvDir}`,
    fix: "npm run setup",
    url: "https://www.python.org/downloads/windows/",
  });

  // Every Python series FRIDAY uses (the kernel venv, the training environments, the ones it installed itself): series,
  // patch, who uses it and the path. Information only: the rows above judge the kernel's own interpreter.
  try {
    const rows = runtime.pythonInventory();
    if (rows.length)
      add({
        name: "Python in use (every series, newest patch)",
        required: false,
        group: "python-runtime",
        intentional: true,
        info: true,
        ok: true,
        found: rows
          .map((r) => `${r.patch} ${r.usedBy.join(", ") || "available"} [${r.source}: ${r.path}]`)
          .join("; "),
        want: "the newest patch of each series FRIDAY needs, at FRIDAY's own paths",
        fix: "npm run setup",
        url: "https://www.python.org/downloads/windows/",
      });
  } catch {
    /* the inventory is information only */
  }

  // What the browser, Ollama and Hugging Face fetched before lies outside the FRIDAY folder on this PC: it is used there, never
  // moved and never removed with FRIDAY, so it is named here (electron/tool-places.cjs).
  const outside = require("./electron-module.cjs")
    .load("tool-places.cjs")
    .toolPlaces({ root: process.env.FRIDAY_ROOT || runtime.baseDirOf() })
    .filter((row) => row.where === "pc");
  if (outside.length)
    add({
      name: "Stores outside the FRIDAY folder",
      required: false,
      group: "python-runtime",
      intentional: true,
      info: true,
      ok: true,
      found: outside.map((row) => `${row.name}: ${row.dir}`).join("; "),
      want: "used where they are; they stay on this PC when FRIDAY is removed",
      fix: "npm run setup",
      url: "https://docs.ollama.com/faq",
    });

  // pip must actually run inside the isolated environment, not merely exist.
  const pipVersion = found
    ? firstVersion(capture(found.executable, ["-m", "pip", "--version"]))
    : null;
  add({
    name: "pip (in .venv)",
    blocker: true,
    required: true,
    group: "python-runtime",
    ok: !!pipVersion,
    found: pipVersion
      ? `v${pipVersion}`
      : found
        ? "not runnable in the FRIDAY environment"
        : "no Python interpreter",
    want: "pip runnable via python -m pip inside .venv",
    fix: "npm run setup:python",
    url: "https://pip.pypa.io/",
  });

  // ---- Python kernel packages, checked ONE BY ONE against the supported set.
  // A single "packages missing" line is never actionable, so every requirement
  // in kernel/requirements.txt becomes its own check with found/required
  // version. Requirements are compatibility FLOORS (>=): a newer compatible
  // release passes and is never downgraded.
  // A line with a PEP 508 marker (`python_version < "3.14" and sys_platform == "win32"`) is a requirement only where it holds.
  // No venv yet: the series the python-fit settled on (the one setup will create), so a pin that has no build for it is
  // known now and not asked for ("" would leave every marker applying and the pin a notice nobody can clear).
  const markerContext = {
    platform: process.platform,
    pythonVersion: found ? found.version : runtime.fitSeries(),
  };
  const pinApplies = (pin) => probes.markerApplies(pin.marker, markerContext);
  const pinsOf = (file) =>
    fs.existsSync(file)
      ? fs
          .readFileSync(file, "utf8")
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("#"))
          .map((l) => probes.parseRequirement(l))
          .filter(Boolean)
      : [];
  const reqFile = path.join(root, "kernel", "requirements.txt");
  const pins = pinsOf(reqFile).filter((pin) => pinApplies(pin));

  // Distribution name -> module name, where they differ.
  const MODULE = {
    PyYAML: "yaml",
    "uvicorn[standard]": "uvicorn",
    Pillow: "PIL",
    PyAutoGUI: "pyautogui",
    pywin32: "win32gui",
  };
  const voiceNames = new Set(runtime.VOICE_PACKAGES);

  const capFile = path.join(root, "kernel", "requirements-capabilities.txt");
  const capAll = pinsOf(capFile);
  const capPins = capAll.filter((pin) => pinApplies(pin));
  // A pin whose marker leaves this PC out is not dropped: it is one passing row that says why (and clears an old notice).
  const markerLeftOut = new Set();
  for (const pin of [...pinsOf(reqFile), ...capAll]) {
    const row = probes.markerExcludedRow(pin, markerContext);
    if (row && !markerLeftOut.has(pin.name)) {
      markerLeftOut.add(pin.name);
      add(row);
    }
  }
  // Every package of requirements-capabilities.txt is a capability package; the file is the one list.
  const capabilityNames = new Set(capPins.map((pin) => pin.name));
  const allPins = [...pins, ...capPins.filter((pin) => !pins.some((p) => p.name === pin.name))];

  let installed = {};
  if (found) {
    const script =
      "import json,sys\n" +
      "try:\n from importlib.metadata import version, PackageNotFoundError\n" +
      "except Exception:\n from importlib_metadata import version, PackageNotFoundError\n" +
      "names=json.loads(sys.argv[1])\n" +
      "out={}\n" +
      "for n in names:\n" +
      " try: out[n]=version(n)\n" +
      " except Exception: out[n]=None\n" +
      "print(json.dumps(out))";
    const raw = capture(found.executable, [
      "-c",
      script,
      // The distribution names of a requirement include the ones that hold the same module (onnxruntime-gpu for onnxruntime).
      JSON.stringify([
        ...new Set([...allPins.flatMap((p) => probes.distNamesFor(p.name)), probes.CUDA12_RUNTIME]),
      ]),
    ]);
    try {
      installed = JSON.parse((raw || "{}").split(/\r?\n/).pop());
    } catch {
      installed = {};
    }
  }

  for (const pin of allPins) {
    const have = probes.installedVersionOf(pin.name, installed);
    const voice = voiceNames.has(pin.name);
    const capability = capabilityNames.has(pin.name);
    // A `# import: <module>` hint of the requirements file wins (indic-num2words is imported as num_to_words).
    const importName =
      pin.importName || MODULE[pin.name] || pin.name.toLowerCase().replace(/-/g, "_");
    const importTimeout = voice || capability ? 120000 : 15000;
    const importable =
      have && found
        ? capture(found.executable, ["-c", `import ${importName}`], importTimeout) !== null
        : false;
    const versionOk =
      probes.requirementSatisfied(have, pin.clauses) || probes.heldByOwnLine(pin.name, installed);
    const ok = !!have && versionOk && importable;
    add({
      name: `Python package: ${pin.name}`,
      // A kernel package the build needs stops it; a voice or capability package is a notice.
      blocker: !voice && !capability,
      // A voice-only package is installed later from FRIDAY > Install Manager / Models; the build does not need it.
      ...(voice && !capability ? { buildRequired: false } : {}),
      required: capability ? capabilitiesRequired && pin.name !== "chromadb" : !voice || win,
      skip: capability
        ? pin.name === "chromadb"
          ? "FRIDAY falls back to SQLite memory when chromadb is missing"
          : "capability packages are required on a Windows PC build (not on hosted CI, offline or FRIDAY_PREFETCH_STRICT=0); npm run setup:python installs them"
        : "",
      group: "python-packages",
      hosts: probes.PYPI_HOSTS,
      ok,
      found: !found
        ? "no Python interpreter"
        : !have
          ? "not installed"
          : !versionOk
            ? pin.clauses.length > 1
              ? `${have} (outside the supported range ${pin.want.slice(pin.name.length)})`
              : `${have} (minimum supported is ${pin.version})`
            : importable
              ? have
              : `${have} installed but not importable`,
      want: `${pin.want}${pin.clauses.length === 1 && pin.operator === ">=" ? " (newer compatible releases pass)" : ""}`,
      fix: "npm run setup:python",
      url: `https://pypi.org/project/${pin.name}/`,
    });
  }

  // PyMuPDF (AGPL-3.0) is not a default package (decision D-10): the default PDF path is pdfplumber with pypdfium2 (listed
  // in kernel/requirements-capabilities.txt above). PyMuPDF is added on demand from kernel/requirements-ondemand.txt, so a
  // missing one is information, never a notice or a warning.
  {
    const present = found
      ? capture(found.executable, ["-c", "import pymupdf"], 15000) !== null
      : false;
    add({
      name: "Python package: pymupdf",
      required: false,
      group: "python-packages",
      intentional: true,
      info: true,
      ok: true,
      found: present ? "installed" : "not installed",
      want: "PDF merge, split and the scanned-page render; PDF reading works without it",
      fix: "install it from FRIDAY > Install Manager when you need it",
      url: "https://pypi.org/project/pymupdf/",
    });
  }

  // The wheelhouse lock (config/wheelhouse.lock.json) belongs to the Setup EXE's own offline wheelhouse: it is compared
  // only with the wheel files staged in resources/toolchain/wheelhouse/pack.bin, and only where that pack is staged. The
  // venv is never judged against it: a venv installed from PyPI is held to the ranges of kernel/requirements*.txt (rows
  // above), where a newer compatible release is a pass, so `npm run setup:python` never leaves a pin notice it cannot clear.
  if (win && probes.wheelhouseStaged(root)) {
    try {
      const lock = JSON.parse(
        fs.readFileSync(path.join(root, "config", "wheelhouse.lock.json"), "utf8"),
      );
      const locked = Object.keys(probes.wheelhouseVersions(lock)).length;
      const lacking = probes.wheelhouseMissingWheels(lock, probes.stagedWheelNames(root));
      if (lacking && !lacking.length) {
        // Always listed once the pack is staged, so a repair re-check finds the row (a row that appears only on failure
        // reads as "not listed" after a good staging).
        add({
          name: "Offline wheelhouse in the Setup EXE",
          required: false,
          group: "python-packages",
          ok: true,
          found: "every locked wheel is in pack.bin",
          want: "every wheel of config/wheelhouse.lock.json inside resources/toolchain/wheelhouse/pack.bin",
          url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
        });
      } else if (lacking && lacking.length) {
        add({
          name: "Offline wheelhouse in the Setup EXE",
          required: false,
          warn: true,
          group: "python-packages",
          ok: false,
          found: `${lacking.length} of ${locked} locked package(s) are not in pack.bin`.slice(
            0,
            160,
          ),
          want: "every wheel of config/wheelhouse.lock.json inside resources/toolchain/wheelhouse/pack.bin",
          fix: "node scripts/stage-toolchain.cjs",
          url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
        });
      }
    } catch {
      /* no readable lock or pack: the requirement rows above stand */
    }
  }

  // The packs the EXE carries (Python embed, Node, the toolchain packs, the wheelhouse): judged by the files in
  // .cache/toolchain and their recorded digests (`stage-toolchain.cjs --cache-complete` downloads nothing). Doctor repairs
  // the row through the exe-packs ladder and checks it again, so a failed staging is a broken row, not only an exit code.
  if (win) {
    const staged =
      process.env.FRIDAY_SKIP_TOOLCHAIN_STAGE === "1" ||
      capture(
        process.execPath,
        [path.join(root, "scripts", "stage-toolchain.cjs"), "--cache-complete"],
        60000,
      ) !== null;
    add({
      id: "exe-packs",
      name: "Packs that ship inside the EXE",
      phase: "exe-packs",
      required: true,
      group: "toolchain",
      ok: staged,
      found: staged ? "every pack is staged and verified" : "one or more packs are not staged",
      want: "every pack of config/toolchain-manifest.json whole in .cache/toolchain",
      fix: "node scripts/stage-toolchain.cjs",
      url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
    });
  }

  // All core kernel imports must load together in one interpreter session:
  // individually importable packages can still clash at runtime.
  const coreImports = found
    ? capture(found.executable, [
        "-c",
        "import fastapi, uvicorn, httpx, pydantic, yaml, sqlite3; print('ok')",
      ])
    : null;
  add({
    name: "Python core imports",
    blocker: true,
    required: true,
    group: "python-packages",
    ok: !!coreImports,
    found: coreImports
      ? "fastapi, uvicorn, httpx, pydantic, yaml, sqlite3 all import"
      : found
        ? "one or more core imports fail"
        : "no Python interpreter",
    want: "every FRIDAY kernel import loads in a single interpreter session",
    fix: "npm run setup:python",
    url: "https://pypi.org/",
  });

  // SQLite ships inside CPython; a build without it breaks FRIDAY's database.
  // Verified by an actual write/read round-trip, not just an import.
  const sqlite = found
    ? capture(found.executable, ["-c", "import sqlite3;print(sqlite3.sqlite_version)"])
    : null;
  const sqliteWorks = found
    ? capture(found.executable, [
        "-c",
        "import sqlite3;c=sqlite3.connect(':memory:');c.execute('create table t(a)');c.execute('insert into t values(1)');print(c.execute('select a from t').fetchone()[0]);c.close()",
      ])
    : null;
  add({
    name: "SQLite (python sqlite3 module)",
    blocker: true,
    required: true,
    group: "python-runtime",
    ok:
      supported(firstVersion(sqlite), versions.sqliteMinimum) &&
      (sqliteWorks || "").trim().endsWith("1"),
    found: !sqlite
      ? "not available in this Python build"
      : sqliteWorks
        ? `sqlite ${firstVersion(sqlite)} (read/write verified)`
        : `sqlite ${firstVersion(sqlite)} (module present but a query failed)`,
    want: `SQLite ${minimumLabel(versions.sqliteMinimum)}, bundled with supported Python`,
    fix: "npm run setup",
    url: "https://www.python.org/downloads/windows/",
  });

  pythonExecutable = found ? found.executable : null;
}

// ---------------------------------------------------------------- recommended
{
  const v = firstVersion(capture("git", ["--version"]));
  add({
    name: "Git",
    required: true,
    group: "toolchain",
    ok: supported(v, versions.gitMinimum),
    found: v ? `v${v}` : "not found",
    want: SUPPORTED.git,
    fix: "npm run setup",
    url: "https://git-scm.com/download/win",
  });
}
if (win) {
  const v = firstVersion(
    capture("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"]),
  );
  add({
    name: "PowerShell",
    required: true,
    group: "toolchain",
    ok: supported(v, versions.powershellMinimum),
    found: v ? `v${v}` : "not found",
    want: SUPPORTED.powershell,
    fix: "npm run setup",
    url: "https://learn.microsoft.com/powershell/",
  });
  {
    const longPaths = require("./long-paths.cjs");
    const assessed = longPaths.assess({
      state: longPaths.readLongPathsEnabled(),
      root: require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root,
    });
    const placed = require("./folder-advice.cjs").assess(
      require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root,
    );
    add({
      name: "FRIDAY folder location",
      required: false,
      warn: true,
      group: "toolchain",
      ok: placed.ok,
      found: placed.note,
      want: "a plain local folder: not synced by OneDrive, Dropbox or Google Drive, and not under Program Files",
      fix: placed.fix,
      url: "https://learn.microsoft.com/windows/win32/fileio/maximum-file-path-limitation",
    });
    // Free space on the FRIDAY drive against the plan; the id is the one setup records for its low-disk notice.
    const diskRoot = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
    const disk = probes.diskRow(probes.freeBytesSync(diskRoot), diskRoot);
    if (disk)
      add({
        name: "Free disk space",
        noticeId: "low-disk",
        noticeKind: "runtime",
        required: toolsRequired,
        warn: true,
        group: "toolchain",
        ok: disk.ok,
        found: disk.found,
        want: disk.want,
        fix: "Free space or move FRIDAY to a bigger drive, then run the check again",
        url: "https://support.microsoft.com/windows/free-up-drive-space-in-windows-85529ccb-c365-490d-b548-831022bc9b32",
      });
    add({
      name: "Windows long paths",
      required: false,
      warn: true,
      group: "toolchain",
      ok: assessed.ok,
      found: assessed.note,
      want: "a FRIDAY folder shallow enough, or long paths enabled, so deep package paths can unpack",
      fix: assessed.fix,
      url: "https://learn.microsoft.com/windows/win32/fileio/maximum-file-path-limitation",
    });
  }
  const wg = firstVersion(capture("winget", ["--version"]));
  add({
    name: "winget (App Installer)",
    required: true,
    ok: !!wg,
    found: wg ? `v${wg}` : "not found",
    want: "used by FRIDAY's Install Manager for official-source installs",
    fix: "Install Microsoft's App Installer from https://aka.ms/getwinget",
    url: "https://learn.microsoft.com/windows/package-manager/",
  });
}

// The kernel's port: FRIDAY's kernel listens on 8765; a program that holds it stops the app from starting.
{
  const held = probes.localAnswersSync(8765);
  add(
    probes.portRow({
      port: 8765,
      held,
      holder: held ? probes.portHolderSync(8765) : "",
      own: held && probes.fridayKernelAnswersSync(8765),
    }),
  );
}

// ---------------------------------------------------------------- optional
{
  const electronDir = path.join(root, "node_modules", "electron");
  const electronBinary = path.join(
    electronDir,
    "dist",
    win
      ? "electron.exe"
      : process.platform === "darwin"
        ? "Electron.app/Contents/MacOS/Electron"
        : "electron",
  );
  let electronSize = 0;
  try {
    const stat = fs.statSync(electronBinary);
    if (stat.isFile()) electronSize = stat.size;
  } catch {
    electronSize = 0;
  }
  let electronVersion = null;
  try {
    electronVersion = JSON.parse(
      fs.readFileSync(path.join(electronDir, "package.json"), "utf8"),
    ).version;
  } catch {
    electronVersion = null;
  }

  // 1) npm package present with its own runtime dependencies resolvable.
  const electronDeps = (() => {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(electronDir, "package.json"), "utf8"));
      const names = Object.keys(meta.dependencies || {});
      const miss = names.filter((n) => {
        try {
          require.resolve(`${n}/package.json`, { paths: [electronDir, root] });
          return false;
        } catch {
          return !fs.existsSync(path.join(root, "node_modules", n));
        }
      });
      return { names, miss };
    } catch {
      return null;
    }
  })();
  add({
    name: "Electron package + dependencies",
    blocker: true,
    required: true,
    group: "electron-binary",
    ok: !!electronDeps && electronDeps.miss.length === 0,
    found: !electronDeps
      ? "electron npm package not installed"
      : electronDeps.miss.length
        ? `missing dependencies: ${electronDeps.miss.join(", ")}`
        : `installed with ${electronDeps.names.length} dependency(ies)`,
    want: "node_modules/electron plus every dependency it declares",
    fix: "npm run setup:electron",
    url: "https://www.electronjs.org/",
  });

  // 1b) The scripts the build runs (vite, electron-builder) must be installed; they are started with node, so no
  //     command link in node_modules/.bin is needed.
  const missingTools = require("./build-pipeline.cjs").missingBuildTools(root);
  add({
    name: "Build tools (vite, electron-builder)",
    blocker: true,
    required: true,
    group: "node-deps",
    ok: missingTools.length === 0,
    found: missingTools.length
      ? `not installed in node_modules: ${missingTools.join(", ")}`
      : "installed in node_modules",
    want: "node_modules has vite and electron-builder",
    fix: "npm ci",
    url: "https://docs.npmjs.com/cli/commands/npm-ci",
  });

  // 2) The binary must actually execute and report its version. The very same
  //    verification the Electron repair tool uses, so doctor and setup can
  //    never disagree about the state of node_modules/electron/dist.
  let runnable = null;
  let runError = "";
  // The ledger already vouches for the binary in this run (ensure-electron.cjs started it and recorded its version and path):
  // it is checked at that recorded path and version, and not started again.
  const recordedElectron = require("./doctor-ledger.cjs").vouched(["electron-binary"], {
    root: require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
  });
  if (
    electronSize > 0 &&
    recordedElectron &&
    path.resolve(recordedElectron.path) === path.resolve(electronBinary)
  ) {
    runnable = recordedElectron.version;
  } else if (electronSize > 0) {
    try {
      const probe = require(path.join(root, "scripts", "ensure-electron.cjs")).verifyBinary();
      runnable = probe.runnable ? probe.version : null;
      runError = probe.error || "";
    } catch (error) {
      runnable = null;
      runError = String(error && error.message ? error.message : error);
    }
  }

  // Missing desktop system libraries are an OS limitation, not a bad download,
  // and only matter on the platform FRIDAY ships to (Windows).
  const systemLibs = /shared librar|libglib|libgtk|libnss|\.so\.\d/i.test(runError);

  // 3) The binary itself: present, non-empty and — on Windows — only PASS when
  //    the executed binary itself reports a supported version.
  add({
    name: "Electron binary",
    blocker: true,
    required: true,
    group: "electron-binary",
    ok:
      electronSize > 0 &&
      (supported(runnable, versions.electronMinimum) ||
        (!win && systemLibs && supported(electronVersion, versions.electronMinimum))),
    found:
      electronSize > 0
        ? runnable
          ? `v${runnable} verified by executing ${electronBinary}`
          : systemLibs && !win
            ? `v${electronVersion || "unknown"} present at ${electronBinary} (cannot execute on this OS: ${runError})`
            : `present but did not report a supported version${runError ? ` - ${runError}` : ""}`
        : "missing (npm install did not run its download step)",
    want: `Electron ${minimumLabel(versions.electronMinimum)}: real binary at ${electronBinary} that executes and reports its version`,
    fix: "npm run setup:electron",
    url: "https://www.electronjs.org/",
  });

  add({
    name: "Electron binary runnable",
    blocker: true,
    required: win || !systemLibs,
    // Not launchable on this OS (missing desktop libraries) is a note about this machine, not a tool the run skipped.
    warn: true,
    group: systemLibs ? undefined : "electron-binary",
    ok: !!runnable && supported(runnable, versions.electronMinimum),
    found: runnable
      ? `executes and reports v${runnable}`
      : electronSize > 0
        ? systemLibs
          ? `not launchable on this OS: ${runError}`
          : `binary present but failed to execute (corrupt or incomplete download)${runError ? ` - ${runError}` : ""}`
        : "no binary to execute",
    want: "electron binary starts and reports a supported version",
    fix: systemLibs
      ? "Install the desktop system libraries for this OS (not needed on Windows)"
      : "npm run setup:electron",
    url: "https://www.electronjs.org/",
  });

  // 4) The installer tools electron-builder needs to make the NSIS installer. They are fetched with the
  //    Electron binary, so the build does not start its first big download in the middle of packaging.
  {
    const recordedTools = require("./doctor-ledger.cjs").vouched(["nsis-tools"], {
      root: require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
    });
    const tools = recordedTools
      ? { wanted: true, ready: true, reason: "recorded this run" }
      : require(path.join(root, "scripts", "ensure-electron.cjs")).installerToolsReady();
    add({
      name: "Installer tools (NSIS)",
      blocker: true,
      // The id scripts/ensure-electron.cjs records its failure under, so one item carries one notice and the closing table owns it.
      noticeId: "installer-tools-nsis",
      noticeKind: "other",
      required: win,
      group: win ? "electron-binary" : undefined,
      ok: tools.ready,
      found: tools.ready
        ? tools.wanted
          ? "fetched and cached for electron-builder"
          : "not needed on this OS"
        : `not ready (${tools.reason})`,
      want: "NSIS and its plugins in electron-builder's cache, fetched before the build",
      fix: "npm run setup:electron",
      url: "https://github.com/electron-userland/electron-builder-binaries/releases",
    });
  }

  // 5) The Windows SDK signtool: the newest installed one (numeric compare of the SDK folders) with its real version and
  //    path, read from the ledger when this run already recorded it. It is a requirement only when a signing certificate
  //    is configured; scripts/ensure-signtool.cjs updates or installs the SDK then.
  if (win) {
    const signing = require("./ensure-signtool.cjs");
    const certificate = signing.certificateConfigured(process.env);
    const recordedSign = require("./doctor-ledger.cjs").vouched([signing.LEDGER_ID], {
      root: require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
    });
    const sign = recordedSign
      ? { version: recordedSign.version, path: recordedSign.path }
      : signing.detect(process.env);
    add({
      name: "Windows SDK signtool",
      required: certificate,
      warn: !certificate,
      group: "electron-binary",
      ok: Boolean(sign) || !certificate,
      found: sign
        ? `v${sign.version} at ${sign.path}`
        : certificate
          ? "not installed"
          : "not installed (no signing certificate is configured, so the build is not signed)",
      want: certificate
        ? "the newest Windows SDK signtool.exe, installed from winget for the configured signing certificate"
        : "a signtool.exe of the Windows SDK once a signing certificate is configured",
      fix: "node scripts/ensure-electron.cjs",
      url: "https://learn.microsoft.com/windows/win32/seccrypto/signtool",
    });
  }
}

// This PC's setup plan as plain data (prefetch-models.cjs --plan --json), read once by the model rows below.
let setupPlanData = null;
{
  // The installed client, on PATH or in its standard folders: a per-user
  // install is not on the PATH of a shell opened before it was installed.
  const installedOllama = require("../electron/local-library.cjs").findInstalledOllama();
  const ollama = installedOllama ? installedOllama.version || "installed" : null;
  // llama.cpp is the main runner and Ollama the second one: its rows come after the main runner's, and with a working main
  // runner (`mainRunner`) they are a recommendation, never an open requirement.
  let mainRunner = false;
  const addOllamaRows = () => {
    const weight = probes.secondRunnerWeight({ toolsRequired, mainRunner });
    add({
      name: "Ollama (local models)",
      ...weight,
      // The id the model step records for the same item (prefetch-models: runtime:ollama).
      noticeId: "ollama",
      group: "local-models",
      hosts: jobHostsOf("ollama-setup"),
      ok: !!ollama,
      found: ollama ? (/^\d/.test(ollama) ? `v${ollama}` : ollama) : "not installed",
      want: toolsRequired
        ? "the second runner, for models llama.cpp cannot run (npm run setup:python)"
        : "only for local LLMs",
      fix: toolsRequired
        ? "node scripts/setup-python.cjs --phase engines"
        : "winget install -e --id Ollama.Ollama",
      url: "https://ollama.com/download",
    });
    // Installed but not running: nothing answers on 127.0.0.1:11434, so no local model can load (the fix engine starts it).
    {
      const service = probes.ollamaServiceRow({
        installed: Boolean(ollama),
        answers: ollama ? probes.localAnswersSync(11434, { urlPath: "/api/version" }) : false,
      });
      if (service) add({ ...service, ...weight });
    }
  };
  // The speech, voice and chat weights that make FRIDAY listen, talk and answer. Doctor used to pass without
  // looking at them, so a setup that lost its network halfway still ended "ready" and the first launch then
  // downloaded gigabytes. One row each; `--fix` runs setup-python, which fetches what is missing.
  try {
    const prefetchModels = require("./prefetch-models.cjs");
    const pickedRoot = require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root;
    const ramGb = require("node:os").totalmem() / 1024 ** 3;
    // One label per installable id (doctor-probes MODEL_LABELS; core/__tests__/doctor-row-labels.test.ts keeps it complete).
    const labels = probes.MODEL_LABELS;
    const shown = new Set();
    // llama-server is judged by `llama-server --version` alone (never by its size), run once per path in this check.
    const llamaProblems = new Map();
    const llamaRuntime = require("../electron/llama-runtime.cjs");
    const llamaHere = (() => {
      try {
        return llamaRuntime.readBackend(pickedRoot);
      } catch {
        return null;
      }
    })();
    const llamaProblemOf = (server) => {
      if (!llamaProblems.has(server)) llamaProblems.set(server, probes.llamaServerProblem(server));
      return llamaProblems.get(server);
    };
    // The build here, and whether it can hold several models (asked of the program itself, once).
    const llamaSays = llamaHere?.server
      ? probes.llamaFound(llamaHere, require("./llama-proof.cjs").canServeSeveral(llamaHere.server))
      : null;
    mainRunner = Boolean(llamaSays?.ok) && !llamaProblemOf(llamaHere.server);
    // Where a chat tag lies as a file llama.cpp opens (electron/chat-files.cjs), or null.
    const chatFileOf = (tag) => {
      if (!mainRunner) return null;
      try {
        return require("../electron/chat-files.cjs").find(tag, { root: pickedRoot });
      } catch {
        return null;
      }
    };
    // Size of an installed piece against its pin (existence alone passed a cut-off download). Read-only, never hashes.
    const sizeProblemOf = (job) => {
      try {
        const voicePins = require("../electron/voice-pins.cjs");
        const voice = require("../electron/voice-weights.cjs");
        if (job.id === "llamacpp-runtime") {
          const backend = require("../electron/llama-runtime.cjs").readBackend(pickedRoot);
          return backend?.server ? llamaProblemOf(backend.server) : "";
        }
        return probes.jobSizeProblem(job, {
          pinFor: (item) => {
            if (item.kind === "stt") return voicePins.pinForRepo(voice.STT_REPOS[item.job.modelId]);
            if (item.kind === "tts") return voicePins.pinForRepo(voice.TTS_REPO);
            const repo = voice.modelRegistry().find((row) => row.catalogId === item.id)?.repo;
            return repo ? voicePins.pinForRepo(repo) : null;
          },
        });
      } catch {
        return "";
      }
    };
    const wrongSizeFound = (problem) =>
      `${problem}; fetch it again from FRIDAY > Install Manager`.slice(0, 160);
    // ONE required set for this PC: the plan setup itself followed (electron/setup-plan.cjs through prefetch-models.cjs
    // --plan --json), so a model the plan skipped here is shown as skipped, never missing, and a required one that is
    // absent is a real failure. Without a readable plan the older fixed list below is checked as before.
    // The recorded plan is read, never planned again while this PC and what is installed are the ones it was made for. When
    // this PC changed since setup it is planned once more through the same planner and recorded (plannedFor stays setup's).
    // The check is a reader: read-only, so only a changed PC (the one replan) can write the record.
    const planData = prefetchModels.readPlanSync(
      { ...process.env, FRIDAY_PLAN_READONLY: "1" },
      { root: pickedRoot, write: true },
    );
    setupPlanData = planData;
    // What the plan left out on purpose is read from ONE place: the plan setup recorded (<root>/runtime/setup-plan.json),
    // then the live plan, then, when there is no record or no live plan, the live voice plan of this PC (the same
    // budget, voice-weights.cjs voiceInstallPlan). A model in it is INFO "skipped by the plan", never missing.
    const planRecord = (() => {
      try {
        return JSON.parse(
          fs.readFileSync(path.join(pickedRoot, "runtime", "setup-plan.json"), "utf8"),
        );
      } catch {
        return null;
      }
    })();
    const recordedPlan = Boolean(
      planRecord && (Array.isArray(planRecord.required) || Array.isArray(planRecord.table)),
    );
    // Made at most once: the plan record's skips need it only without a record, the Moonshine row below always.
    let voicePlanMade = false;
    let voicePlanOfPc = null;
    const thisPcVoicePlan = () => {
      if (voicePlanMade) return voicePlanOfPc;
      voicePlanMade = true;
      try {
        voicePlanOfPc = require("../electron/voice-weights.cjs").voiceInstallPlan(
          pickedRoot,
          prefetchModels.setupProbe(process.env, {
            root: pickedRoot,
            hardwareFacts: () => {
              const facts = prefetchModels.readPcRecord(pickedRoot, process.env)?.facts;
              if (!facts) throw new Error("no PC record");
              return facts;
            },
          }),
          { exists: fs.existsSync },
        );
      } catch {
        voicePlanOfPc = null;
      }
      return voicePlanOfPc;
    };
    const liveVoicePlan = planRecord && planData ? null : thisPcVoicePlan();
    const planSkips = probes.planSkipMap({
      record: planRecord,
      planData,
      voicePlan: liveVoicePlan,
    });
    if (planData) {
      const weights = require("../electron/voice-weights.cjs");
      const needed = new Map(planData.required.map((row) => [row.id, row]));
      const neededJobs = new Set(
        planData.required
          .filter((row) => row.kind === "voice-model")
          .map((row) => prefetchModels.voiceJobId(row.id)),
      );
      const skippedBy = new Map(planSkips);
      const jobIdOfSkipped = (id) => (weights.SIZE_ORDER.includes(id) ? `stt-${id}` : id);
      // A model the plan left out is not needed here, even when a later reading of this PC would have wanted it.
      for (const id of skippedBy.keys()) {
        neededJobs.delete(jobIdOfSkipped(id));
        neededJobs.delete(prefetchModels.voiceJobId(id));
      }
      const skippedJobs = new Map(
        [...skippedBy].map(([id, reason]) => [jobIdOfSkipped(id), reason]),
      );
      const llamaNeeded =
        needed.has("llama.cpp") && ["install", "present"].includes(needed.get("llama.cpp").action);
      const synthetic = {
        items: planData.required
          .filter((row) => row.kind === "voice-model")
          .map((row) => ({
            id: row.id,
            state: row.action === "present" ? "on-disk" : "download",
          })),
        blocked: weights.SIZE_ORDER.filter((size) => skippedBy.has(size)).map((size) => ({
          id: size,
          size,
          reason: skippedBy.get(size),
        })),
      };
      const jobs = prefetchModels.prefetchPlan(pickedRoot, process.env, process.platform, {
        ollama: true,
        plan: synthetic,
        ...(llamaNeeded ? { llama: { action: "install" } } : {}),
      });
      for (const job of jobs) {
        if (!labels[job.id]) continue;
        if (job.id === "qwen3-4b" && win) continue; // Ollama holds the chat model; the file copy is a fallback
        shown.add(job.id);
        const planned = neededJobs.has(job.id) || (job.id === "llamacpp-runtime" && llamaNeeded);
        const reason = skippedJobs.get(job.id) || job.skipReason;
        const present =
          job.id === "llamacpp-runtime"
            ? require("../electron/llama-runtime.cjs").installed(pickedRoot) ||
              prefetchModels.alreadyThere(job)
            : prefetchModels.alreadyThere(job);
        // A folder with a wrong-sized file is not "already there", so its size is read whether or not `present` says yes.
        const sizeText = sizeProblemOf(job);
        const wrongSize = present || /wrong size/.test(sizeText) ? sizeText : "";
        const isLlama = job.id === "llamacpp-runtime";
        const here = present && !wrongSize && !(isLlama && llamaSays && !llamaSays.ok);
        if (!planned && reason) {
          add({
            name: labels[job.id],
            noticeId: job.id,
            required: false,
            group: "local-models",
            intentional: true,
            info: true,
            hosts: probes.jobHosts(job),
            ok: true,
            found: probes.planSkippedFound(reason),
            want: "the Models page adds it",
            fix: "npm run doctor",
            url: probes.jobSourceUrl(job.id),
          });
          continue;
        }
        add({
          name: labels[job.id],
          noticeId: job.id,
          ...(job.phase ? { phase: job.phase } : {}),
          required: planned && toolsRequired && !job.optional,
          group: "local-models",
          hosts: probes.jobHosts(job),
          // A piece setup fetches that this PC's plan does not need is an extra: never a failure.
          ok: planned ? here : true,
          found:
            isLlama && llamaSays && !wrongSize
              ? llamaSays.found
              : here
                ? "on disk"
                : wrongSize
                  ? wrongSizeFound(wrongSize)
                  : planned && job.optional && job.fallback
                    ? `missing; ${job.fallback} stay in use until it is fetched`.slice(0, 160)
                    : planned
                      ? "missing"
                      : "not on disk (the Models page adds it)",
          want: job.id === "llamacpp-runtime" ? probes.ENGINE_WANT : VOICE_WANT,
          fix: job.id === "llamacpp-runtime" ? probes.ENGINE_REPAIR : "npm run doctor",
          url: probes.jobSourceUrl(job.id),
        });
      }
      for (const [id, reason] of skippedJobs) {
        if (shown.has(id) || !labels[id] || neededJobs.has(id)) continue;
        add({
          name: labels[id],
          noticeId: id,
          required: false,
          group: "local-models",
          intentional: true,
          info: true,
          ok: true,
          found: probes.planSkippedFound(reason),
          want: "the Models page adds it",
          fix: "npm run doctor",
          url: probes.jobSourceUrl(id),
        });
      }
    } else if (recordedPlan) {
      // A plan was recorded: the fixed list is never checked in its place (it would call a model the plan left out missing).
      add({
        name: "This PC's setup plan",
        required: false,
        group: "local-models",
        ok: false,
        warn: true,
        found: "the recorded plan could not be read back; run npm run setup to plan this PC again",
        want: "node scripts/prefetch-models.cjs --plan prints it",
        fix: "npm run setup",
        url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
      });
    } else {
      add({
        name: "This PC's setup plan",
        required: false,
        group: "local-models",
        ok: false,
        warn: true,
        found:
          "no plan is recorded; run npm run setup first (the fixed model list is checked instead)",
        want: "node scripts/prefetch-models.cjs --plan prints it",
        skip: "the plan needs the hardware probe; the older fixed list below is checked as before",
        fix: "npm run setup",
        url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
      });
      // llama.cpp serves the chat model from its GGUF file, so on Windows the file is needed as well as Ollama's copy.
      const llamaPlanned = prefetchModels
        .prefetchPlan(pickedRoot, process.env, process.platform, { ollama: true })
        .some((job) => job.id === "llamacpp-runtime");
      for (const job of prefetchModels.prefetchPlan(pickedRoot, process.env, process.platform, {
        ollama: true,
      })) {
        if (!labels[job.id]) continue;
        if (job.minRamGb && ramGb < job.minRamGb) continue;
        // Ollama provides the small chat model on Windows; its file copy is only a fallback.
        if (job.id === "qwen3-4b" && win && !llamaPlanned) continue;
        const present = prefetchModels.alreadyThere(job);
        // A folder with a wrong-sized file is not "already there", so its size is read whether or not `present` says yes.
        const sizeText = sizeProblemOf(job);
        const wrongSize = present || /wrong size/.test(sizeText) ? sizeText : "";
        const isLlama = job.id === "llamacpp-runtime";
        const here = present && !wrongSize && !(isLlama && llamaSays && !llamaSays.ok);
        // Without a readable plan the live voice plan (and the job's own skip reason) still says what this PC leaves out.
        const leftOut =
          planSkips.get(job.id) || planSkips.get(job.id.replace(/^stt-/, "")) || job.skipReason;
        if (!here && leftOut) {
          add({
            name: labels[job.id],
            noticeId: job.id,
            required: false,
            group: "local-models",
            intentional: true,
            info: true,
            ok: true,
            hosts: probes.jobHosts(job),
            found: probes.planSkippedFound(leftOut),
            want: "the Models page adds it",
            fix: "npm run doctor",
            url: probes.jobSourceUrl(job.id),
          });
          continue;
        }
        add({
          name: labels[job.id],
          noticeId: job.id,
          ...(job.phase ? { phase: job.phase } : {}),
          required: toolsRequired && !job.optional,
          group: "local-models",
          hosts: probes.jobHosts(job),
          ok: here,
          found:
            isLlama && llamaSays && !wrongSize
              ? llamaSays.found
              : here
                ? "on disk"
                : wrongSize
                  ? wrongSizeFound(wrongSize)
                  : "missing",
          want: job.id === "llamacpp-runtime" ? probes.ENGINE_WANT : VOICE_WANT,
          fix: job.id === "llamacpp-runtime" ? probes.ENGINE_REPAIR : "npm run doctor",
          url: probes.jobSourceUrl(job.id),
        });
      }
    }
    const english = prefetchModels.moonshineReady(
      path.join(pickedRoot, ...prefetchModels.MOONSHINE_DIR),
    );
    // Setup fetches the tiny English ear (Moonshine) on a lite or low-end PC only (electron/voice-weights.cjs
    // englishTinyEarPlanned); every other PC has a better ear for that job. It is one of the voice plan's extras, which
    // the recorded plan (setup-plan.cjs toJSON) does not carry, so the row reads the same voice plan the model step
    // fetches by (prefetch-models.cjs: voiceInstallPlan(...).extras). It is required only where that plan carries it; with
    // no plan of this PC (a fresh folder, no PC measured yet) nothing says it is wanted, so it is never required then.
    // Not wanted here it is an INFO row ("not fetched here" and why), never open, never a NOTICE and never a repair.
    const moonshineOff = ["FRIDAY_PREFETCH_MOONSHINE", "FRIDAY_PREFETCH"].some(
      (key) => String(process.env[key] ?? "1").trim() === "0",
    );
    const moonshineExtra = (() => {
      const extras =
        english || moonshineOff || !pythonExecutable ? null : thisPcVoicePlan()?.extras;
      return Array.isArray(extras) ? extras.find((extra) => extra.id === "moonshine-en") : null;
    })();
    const moonshinePlanned = Boolean(moonshineExtra) && moonshineExtra.state !== "skipped";
    const moonshineWhy = english
      ? ""
      : moonshineOff
        ? "its prefetch is switched off (FRIDAY_PREFETCH_MOONSHINE=0)"
        : !pythonExecutable
          ? "no Python runtime yet; npm run setup:python fetches it"
          : moonshineExtra?.state === "skipped"
            ? String(moonshineExtra.reason || "this PC's voice plan leaves it out")
            : !moonshinePlanned
              ? "setup fetches it on lite or low-end PCs only"
              : "";
    add({
      name: "Speech model: English streaming (Moonshine)",
      required: toolsRequired && moonshinePlanned && !moonshineWhy,
      noticeId: "moonshine-en",
      group: "local-models",
      ...(moonshineWhy ? { intentional: true, info: true } : {}),
      hosts: ["download.moonshine.ai"],
      ok: english || !!moonshineWhy,
      found: english ? "on disk" : moonshineWhy ? `not fetched here: ${moonshineWhy}` : "missing",
      want: "the tiny English ear of a lite or low-end PC, fetched by npm run setup",
      fix: "npm run doctor",
      url: "https://github.com/moonshine-ai/moonshine",
    });
    // The installed ONNX Runtime build against the one this PC's plan installs: a different one is a warning.
    const ortProbe = probes.probeOrt(pythonExecutable);
    const ortPlanRow = setupPlanData?.required.find((row) => row.id === "onnxruntime");
    const ort = probes.ortRow(ortProbe, ortPlanRow);
    const ortOff = probes.ortMismatch(ortProbe, ortPlanRow);
    add({
      name: "ONNX Runtime build (cpu, gpu, directml)",
      // An NVIDIA PC installs its build in the gpu-libs phase, every other PC in the runtimes phase.
      phase: probes.planRowPhase("onnxruntime", {
        pcGpu: setupPlanData?.pc?.gpu?.vendor === "nvidia" ? "nvidia" : "",
      }),
      required: false,
      warn: true,
      group: "local-models",
      hosts: probes.PYPI_HOSTS,
      ok: !ortOff,
      found: ortOff ? `${ort.found} (${ortOff})` : ort.found,
      want: ort.want,
      note: [ort.want, ort.note].filter(Boolean).join("; "),
      fix: "npm run doctor",
      url: "https://onnxruntime.ai/",
    });
    // The llama.cpp build the plan chose against the one installed ("planned X, installed Y"). Not installed is a missing
    // item with a real repair (shown once: the engine's own job row above already says it when the plan fetches it).
    const llamaPlanRow = setupPlanData?.required.find((row) => row.id === "llama.cpp");
    const backend = llamaHere;
    const llamaRow = probes.llamaBackendRow(llamaPlanRow, backend);
    const serverProblem = backend?.server ? llamaProblemOf(backend.server) : "";
    if (llamaRow?.missing) {
      if (!shown.has("llamacpp-runtime"))
        add({
          name: "llama.cpp backend (cuda, vulkan, cpu)",
          noticeId: "llamacpp-runtime",
          required: toolsRequired,
          group: "local-models",
          ok: false,
          found: llamaRow.found,
          want: llamaRow.want,
          fix: llamaRow.fix,
          url: "https://github.com/ggml-org/llama.cpp/releases",
        });
    } else if (llamaRow)
      add({
        name: "llama.cpp backend (cuda, vulkan, cpu)",
        required: false,
        warn: true,
        group: "local-models",
        ok: llamaRow.ok && !serverProblem,
        found: serverProblem ? `${llamaRow.found}; ${serverProblem}` : llamaRow.found,
        want: llamaRow.want,
        fix: "npm run doctor",
        url: "https://github.com/ggml-org/llama.cpp/releases",
      });
    // Whether this PC changed since setup planned for it (the record setup wrote; skipped when either side is missing).
    const changed = (() => {
      try {
        // The same fingerprint the setup wrote the record with (setup-plan's when it has one, else prefetch-models').
        const own = require("../electron/setup-plan.cjs").planFingerprint;
        const fingerprint =
          typeof own === "function"
            ? own
            : typeof prefetchModels.pcFingerprint === "function"
              ? (plan) => prefetchModels.pcFingerprint(plan.pc)
              : null;
        if (!fingerprint || !setupPlanData) return null;
        const record = JSON.parse(
          fs.readFileSync(path.join(pickedRoot, "runtime", "setup-plan.json"), "utf8"),
        );
        // What setup planned for (`plannedFor`) is compared with this PC; a Doctor replan never replaces it.
        const planned = record?.plannedFor?.fingerprint
          ? { ...record, ...record.plannedFor }
          : record;
        return probes.setupChangedRow(planned, fingerprint(setupPlanData), setupPlanData.pc);
      } catch {
        return null;
      }
    })();
    if (changed)
      add({
        name: "This PC since setup",
        required: false,
        warn: true,
        group: "local-models",
        ok: changed.ok,
        found: changed.found,
        want: "the same hardware setup planned for, so the models and engine chosen still fit",
        fix: "npm run setup (plans again for this PC)",
        url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
      });
    // The thorough check (FRIDAY_DOCTOR_FULL=1, `npm run doctor -- --force`) lets the main runner answer once, for real.
    if (
      llamaHere?.server &&
      ["FRIDAY_DOCTOR_FULL", "FRIDAY_FORCE"].some((key) => String(process.env[key] ?? "") === "1")
    ) {
      const proof = probes.llamaProofRow(require("./llama-proof.cjs").proveRunnerSync());
      if (proof) add(proof);
    }
    if (win && (installedOllama || mainRunner)) {
      const listed = installedOllama
        ? capture(installedOllama.exe || "ollama", ["list"]) || ""
        : "";
      const listedHere = (tag) => Boolean(installedOllama) && probes.ollamaHolds(listed, tag);
      const holds = (tag) => Boolean(chatFileOf(tag)) || listedHere(tag);
      const placeOf = (tag) => {
        const file = chatFileOf(tag);
        return file
          ? file.source === "friday"
            ? "in the FRIDAY folder"
            : "in Ollama's store, opened there by llama.cpp"
          : listedHere(tag)
            ? "in Ollama"
            : "";
      };
      const chat = planData?.required.find((row) => row.kind === "chat-model");
      if (planData && chat) {
        // The tier model for this PC (or the installed model that stays in use), and the fast model the voice lane uses
        // when the plan pulls both (`fastModel` beside `bestModel`; the plan's one chat row names the best). The light Qwen
        // registered from its file when the registry could not be reached also answers.
        const light = prefetchModels.OLLAMA_MODELS[0]?.tag;
        const { pulls: models, listed: fastRows } = probes.chatModelRows(
          planData,
          chat,
          holds,
          placeOf,
        );
        // The fast model is named even when the plan pulls nothing now: pulled, or a planned skip.
        for (const row of fastRows) add(row);
        for (const model of models) {
          const has = holds(model.id);
          // `ollama show` reads the manifest and fails on a missing blob: a model that is listed but cannot be opened.
          // A file llama.cpp opens was checked against its record or its manifest, so Ollama is not asked about it.
          const opens = has && !chatFileOf(model.id) ? probes.ollamaShowProblem(model.id) : "";
          if (has && opens)
            add({
              name: `Chat model opens in Ollama: ${model.id}`,
              id: `model-open:${model.id}`,
              phase: "ollama-models",
              required: toolsRequired,
              group: "local-models",
              ok: false,
              found: `listed, but ollama cannot open it (${opens})`,
              want: "every layer of the model on disk",
              fix: `ollama pull ${model.id}`,
              url: "https://ollama.com/library",
            });
          const fallback = !has && chat.action === "pull" && light && holds(light);
          const waiting = !has && !fallback && chat.action === "defer";
          add({
            name: `Chat model: ${model.id}`,
            required: toolsRequired && !waiting,
            group: "local-models",
            ok: has || fallback || waiting,
            found: has
              ? chat.action === "keep" || chat.action === "offer-upgrade"
                ? `${placeOf(model.id)}, in use (kept, never replaced)`
                : model.fast
                  ? `${placeOf(model.id)} (the fast model for quick replies)`
                  : `${placeOf(model.id)} (this PC's tier)`
              : fallback
                ? `${light} is in use; the ${model.fast ? "fast" : "tier"} model ${model.id} was not pulled`
                : waiting
                  ? `waiting for a better moment (${chat.deferReason || "offline or metered line"})`
                  : "not pulled",
            want: model.fast
              ? "the fast chat model this PC's plan pulls for quick replies"
              : `the chat model this PC's memory carries (${planData.pc?.ramGb ?? "unknown"} GB RAM${planData.pc?.gpu ? `, ${planData.pc.gpu.vramGb ?? "unknown"} GB video memory` : ", no GPU"})`,
            fix: "npm run doctor",
            url: "https://ollama.com/library",
          });
        }
      } else if (!planData) {
        // The light model is required; the bigger tiers are checked only on a PC with the memory and never block.
        for (const model of prefetchModels.OLLAMA_MODELS) {
          if (model.minRamGb && ramGb < model.minRamGb) continue;
          const has = holds(model.tag);
          add({
            name: `Chat model: ${model.tag}`,
            required: toolsRequired && !model.optional,
            group: "local-models",
            ok: has,
            found: has ? placeOf(model.tag) : "not pulled",
            want: model.role || "a local chat model",
            fix: "npm run doctor",
            url: "https://ollama.com/library",
          });
        }
      }
    }
  } catch (error) {
    add({
      name: "Speech and chat models",
      required: false,
      warn: true,
      group: "local-models",
      ok: false,
      found: `could not be checked (${String((error && error.message) || error).slice(0, 80)})`,
      want: "the speech, voice and chat weights",
      fix: "npm run doctor",
      url: "https://huggingface.co",
    });
  }
  addOllamaRows();
  const ffmpeg = capture("ffmpeg", ["-version"]);
  add({
    name: "FFmpeg",
    noticeId: "FFmpeg",
    required: toolsRequired,
    group: "toolchain",
    hosts: toolHostsOf("FFmpeg"),
    ok: !!ffmpeg,
    found: ffmpeg ? firstVersion(ffmpeg) || "present" : "not installed",
    want: toolsRequired
      ? "installed by setup — media convert/trim tools"
      : "media convert/trim tools",
    fix: toolsRequired ? "npm run doctor" : "winget install -e --id Gyan.FFmpeg",
    url: "https://ffmpeg.org/download.html",
  });
  // ffprobe ships in the FFmpeg package: its row is the `probe.also` record of the FFmpeg entry and repairs through it.
  for (const extra of (() => {
    try {
      return (
        require(path.join(root, "config", "agent-toolkit.json")).prefetch.find(
          (entry) => entry.id === "FFmpeg",
        )?.probe?.also || []
      );
    } catch {
      return [];
    }
  })()) {
    const out = captureCommand(extra.cmd, extra.args || ["--version"]);
    add({
      name: extra.name,
      noticeId: "FFmpeg",
      required: toolsRequired,
      group: "toolchain",
      hosts: toolHostsOf("FFmpeg"),
      ok: !!out,
      found: out ? firstVersion(out) || "present" : "not installed",
      want: toolsRequired
        ? "installed by setup with FFmpeg — media length, codec and stream reader"
        : "media length, codec and stream reader",
      fix: toolsRequired ? "npm run doctor" : "winget install -e --id Gyan.FFmpeg",
      url: "https://ffmpeg.org/download.html",
    });
  }
  const tesseract = captureCommand(
    ["tesseract", "tesseract.exe"],
    ["--version"],
    [
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Tesseract-OCR"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Tesseract-OCR"),
    ],
  );
  add({
    name: "Tesseract OCR",
    noticeId: "Tesseract OCR",
    required: toolsRequired,
    group: "toolchain",
    hosts: toolHostsOf("Tesseract OCR"),
    ok: !!tesseract,
    found: tesseract ? firstVersion(tesseract) || "present" : "not installed",
    want: toolsRequired ? "installed by setup — screen and PDF OCR" : "screen and PDF OCR",
    fix: toolsRequired ? "npm run doctor" : "winget install -e --id tesseract-ocr.tesseract",
    url: "https://github.com/UB-Mannheim/tesseract/wiki",
  });
  if (tesseract) {
    // `tesseract --list-langs`: English is needed by the OCR tool; Hindi is a language pack that is read when present.
    // The answer keeps stdout AND stderr whatever the exit code (a bad TESSDATA_PREFIX prints its cause on stderr and
    // lists nothing), within 60 s. With no language listed it is asked once more with the engine's own tessdata folder.
    const tesseractDirs = [
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Tesseract-OCR"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Tesseract-OCR"),
    ];
    const tesseractExe = locateProgram(["tesseract.exe", "tesseract"], tesseractDirs);
    const english = probes.tesseractEnglish({
      ask: (prefix) =>
        tesseractExe
          ? captureAll(tesseractExe, ["--list-langs"], {
              env: prefix ? { TESSDATA_PREFIX: prefix } : {},
              timeout: 60000,
            })
          : "",
      exeDir: tesseractExe ? path.dirname(tesseractExe) : "",
      folders: probes.tessdataFolders({
        env: process.env,
        userPrefix: probes.userEnvValue("TESSDATA_PREFIX"),
        localAppData: process.env.LOCALAPPDATA || "",
      }),
      env: process.env,
    });
    const langs = english;
    add({
      name: "Tesseract language: English (eng)",
      required: toolsRequired,
      group: "toolchain",
      ok: langs.eng,
      found: english.found,
      want: "eng.traineddata, the language every OCR call needs",
      fix: toolsRequired ? "npm run doctor" : "reinstall Tesseract OCR with its English data",
      url: "https://github.com/tesseract-ocr/tessdata",
    });
    // English only works because of the retry: the prefix of this console points at a folder that holds none.
    if (english.eng && english.retried && english.badPrefix)
      add({
        name: "TESSDATA_PREFIX points at a folder without eng.traineddata",
        required: false,
        warn: true,
        group: "toolchain",
        ok: false,
        found: `TESSDATA_PREFIX=${english.badPrefix} holds no eng.traineddata (OCR read ${english.usedFolder} instead)`,
        want: "TESSDATA_PREFIX unset, or pointing at a tessdata folder that holds eng.traineddata",
        fix: "npm run doctor",
        url: "https://github.com/tesseract-ocr/tessdata",
      });
    // Setup puts hin into Tesseract's own folder (listed); until then it sits in FRIDAY's own folder, which FRIDAY's OCR points
    // at per process (no user TESSDATA_PREFIX is written), so the user's own value and the FRIDAY tessdata folder are read too.
    const hindi = probes.tesseractHindi({
      langs,
      folders: probes.tessdataFolders({
        env: process.env,
        userPrefix: probes.userEnvValue("TESSDATA_PREFIX"),
        localAppData: process.env.LOCALAPPDATA || "",
      }),
    });
    add({
      name: "Tesseract language pack: Hindi (hin)",
      required: false,
      noticeId: "tesseract-language-pack-hindi-hin",
      group: "toolchain",
      ok: hindi.present,
      found: hindi.listed
        ? "hin"
        : hindi.present
          ? `hin (in ${hindi.folder}, used by FRIDAY's OCR; Tesseract's own folder does not list it yet, npm run setup adds it)`
          : "not installed",
      want: "hin.traineddata, so Hindi text on the screen and in PDFs is read",
      skip: "the Hindi pack is a language pack: npm run setup installs it, and OCR of Devanagari text waits for it",
      fix: "npm run setup",
      url: "https://github.com/tesseract-ocr/tessdata",
    });
  }
}
if (win) {
  const vcDll = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "vcruntime140.dll");
  const vcReading = probes.vcRuntimeVersion(capture, { dll: vcDll });
  const vc = !!vcReading || fs.existsSync(vcDll);
  add({
    name: "Visual C++ 2015-2022 Redistributable",
    required: toolsRequired,
    group: "toolchain",
    ok: vc,
    found: vc ? "present" : "not detected",
    want: toolsRequired
      ? "installed by setup — native Python wheels and model runtimes need it"
      : "needed by some native model runtimes",
    fix: toolsRequired ? "npm run doctor" : "winget install -e --id Microsoft.VCRedist.2015+.x64",
    url: "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist",
  });
  // The version of that runtime (registry Version value, file version only when the key has none) against the floor in
  // config/toolchain-versions.json `vcRedistMinimum` (no floor, no row).
  const vcRow = vc ? probes.vcRedistRow(vcReading?.version, versions.vcRedistMinimum) : null;
  if (vcRow)
    add({
      name: "Visual C++ runtime version",
      required: false,
      warn: true,
      group: "toolchain",
      ok: vcRow.ok,
      found: vcRow.found,
      want: vcRow.want,
      fix: "winget install -e --id Microsoft.VCRedist.2015+.x64",
      url: "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist",
    });
  // The floor (Windows 11 and the RAM of config/setup-thresholds.json): one required row with the same text setup prints,
  // from the plan's own verdict.
  if (setupPlanData && setupPlanData.supported === false) {
    const floorLine = require("../electron/setup-thresholds.cjs").load();
    add({
      name: `PC floor (Windows 11, ${floorLine.ramFloorGb} GB)`,
      required: true,
      ok: false,
      found: setupPlanData.floor?.text || "this PC is below the FRIDAY floor",
      want: `Windows 11 (build ${floorLine.osMinBuild} or newer, any edition) and ${floorLine.ramFloorGb} GB of RAM or more; CPU-only is enough`,
      fix: "Update Windows or use a bigger PC, then run npm run setup",
    });
  }
  const cuda = nvidiaCardPresent();
  // Hardware, not software: no NVIDIA GPU means the CUDA libraries do not apply, so this row describes the PC and never
  // warns. With this PC's plan it names the measured facts (card, video memory, compute capability, driver, CUDA version).
  const pc = setupPlanData?.pc;
  const card = pc?.gpu && pc.gpu.vendor === "nvidia" ? pc.gpu : null;
  const known = (value, unit = "") =>
    value === null || value === undefined ? "unknown" : `${value}${unit}`;
  add({
    name: "NVIDIA GPU / CUDA",
    required: false,
    ok: true,
    found: card
      ? `${card.name || "NVIDIA card"}, ${known(card.vramGb, " GB")} video memory, compute ${known(card.computeCap)}, driver ${known(card.driver)}, CUDA ${known(pc.cudaVersion)}`
      : cuda
        ? "GPU detected"
        : "not applicable: no NVIDIA GPU (CPU inference is used)",
    want: cuda
      ? "CUDA libraries are installed by setup when the plan says so"
      : "nothing to install on this PC",
    fix: "Install the NVIDIA driver, then npm run doctor",
    url: "https://developer.nvidia.com/cuda-downloads",
  });
  // The display driver, judged by the setup plan's own row (electron/plan-platform.cjs driverRow, which reads
  // electron/gpu-driver.cjs): the same true notice line. Doctor only reports; the NVIDIA install is setup's (scripts/ensure-gpu-driver.cjs).
  const driverPlan = Array.isArray(setupPlanData?.platform)
    ? setupPlanData.platform.find((row) => row.id === "gpu-driver")
    : null;
  if (driverPlan && driverPlan.state && driverPlan.state !== "none") {
    const driverOk = driverPlan.state === "ok";
    add({
      name: "Graphics driver (display)",
      id: "gpu-driver",
      required: false,
      warn: true,
      group: "toolchain",
      ok: driverOk,
      found: driverOk
        ? `${driverPlan.installed ? `driver ${driverPlan.installed}: ` : ""}${driverPlan.reason}`
        : driverPlan.reason,
      want: driverPlan.line || "a display driver at or above the floor",
      advice: driverPlan.advice || undefined,
      // An NVIDIA card that is not an OEM laptop is repaired by scripts/ensure-gpu-driver.cjs (the gpu-driver entry); AMD,
      // Intel and an OEM laptop stay with the maker's page.
      phase: probes.planRowPhase("gpu-driver", {
        pcGpu: driverPlan.vendor === "nvidia" && !driverPlan.oemProtected ? "nvidia" : "",
      }),
      fix:
        driverPlan.vendor === "nvidia" && !driverPlan.oemProtected
          ? "node scripts/ensure-gpu-driver.cjs --admin 1 (an administrator window), or install it from the NVIDIA page"
          : driverPlan.vendor === "nvidia"
            ? "Install the driver from the PC maker's support page (an OEM laptop), then start the build"
            : "Install the maker's driver: AMD Software auto-detect (amd.com/support), Intel Driver & Support Assistant (intel.com/support), or the PC maker's page on a laptop",
      url: driverPlan.url || "https://www.nvidia.com/Download/index.aspx",
    });
  }
  // How the window is drawn: the app records it (<root>/runtime/gpu-status.json, electron/gpu-status.cjs) on every graphics
  // update, and this row reads that record; before the app ever ran it lists the Windows adapters instead.
  if (win) {
    try {
      const gpuRoot = require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root;
      const record = require("../electron/gpu-status.cjs").readStatus(gpuRoot);
      add(
        probes.graphicsRow({
          record,
          adapters: record ? null : probes.probeVideoController(),
        }),
      );
    } catch {
      /* a graphics row is a courtesy; it never stops the Doctor */
    }
  }
  // Every plan row records where it lives (electron/plan-platform.cjs destinationOf): a FRIDAY item under <FRIDAY_ROOT>, a PC item
  // at its system place. The FRIDAY ones are looked for at the recorded folder; a PC item keeps its own row above.
  if (setupPlanData) {
    const planned = [
      ...(setupPlanData.required || []).filter((row) => row.status === "present"),
      ...(setupPlanData.platform || []).filter((row) => row.status === "present"),
      ...(setupPlanData.toolkit || []).filter((row) => row.state === "installed"),
    ];
    const where = probes.destinationRow(planned, {
      root: require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
      exists: (target) => fs.existsSync(target),
    });
    if (where.checked)
      add({
        name: "Install destinations",
        required: false,
        warn: true,
        group: "toolchain",
        ok: where.ok,
        found: where.found,
        want: where.want,
        fix: "npm run setup (it records and fills the places again)",
      });
  }
  // The install inventory names an item that sits outside its recorded home (recorded place against actual place).
  {
    const misplaced = probes.wrongPlaceRow({
      root: require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
    });
    if (misplaced)
      add({
        name: "Install places (inventory)",
        required: false,
        warn: true,
        group: "toolchain",
        ok: false,
        found: misplaced.found,
        want: misplaced.want,
        fix: "npm run setup (it moves or reinstalls each item to its recorded place)",
      });
  }
  // A Python repair Setup could not finish: the reason and the install log, and no row at all when nothing is pending.
  {
    const pending = probes.setupPendingRow({
      reason: probes.setupPendingValue(),
      root: require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
    });
    if (pending)
      add({
        name: "Python runtime repair (Setup)",
        required: false,
        warn: true,
        group: "toolchain",
        ok: false,
        found: pending.found,
        want: pending.want,
        fix: "npm run setup (it finishes the Python runtime); the app clears this mark once the AI service is running",
      });
  }
  // The Windows window and system: restart pending, the installer busy, administrator or standard, controlled folder access.
  if (win) for (const row of probes.windowsStateRows(probes.windowsState())) add(row);
  // One disk row per drive of the plan's budgets plus TEMP (what is still to fetch, with headroom), each against the plan.
  {
    const leftovers = probes.leftoversRow(
      probes.scanLeftovers(require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root),
    );
    const freeSpacePhase = leftovers ? "cleanup" : "owner";
    for (const drive of probes.driveChecks(setupPlanData?.budgets, {
      tempFreeBytes: probes.freeBytesSync(require("node:os").tmpdir()),
    }))
      add({
        name: drive.name,
        id: drive.id,
        phase: freeSpacePhase,
        required: false,
        warn: true,
        group: "toolchain",
        ok: drive.ok,
        found: drive.found,
        want: drive.want,
        fix: "Free space or move FRIDAY to a bigger drive, then start the build",
        url: "https://support.microsoft.com/windows/free-up-drive-space-in-windows-85529ccb-c365-490d-b548-831022bc9b32",
      });
    if (leftovers) add(leftovers);
  }
  // Present but broken: inconsistent packages (pip check), a stale git lock, a Store stub python first on PATH, model files cut short.
  {
    const pipRow = probes.pipCheckRow(pythonExecutable);
    if (pipRow) add(pipRow);
    const lock = probes.indexLockRow({
      repo: path.resolve(__dirname, ".."),
      gitRunning: () => {
        const out = capture(
          win ? "tasklist" : "pgrep",
          win ? ["/FI", "IMAGENAME eq git.exe", "/NH"] : ["-x", "git"],
        );
        return out === null ? null : win ? /git\.exe/i.test(out) : out.trim().length > 0;
      },
    });
    if (lock) add(lock);
    if (win) {
      const where = capture("where", ["python"]);
      const stub = probes.pathPythonRow(String(where || "").split(/\r?\n/)[0]);
      if (stub) add(stub);
    }
    const modelRoot = path.join(
      require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
      "models",
    );
    const broken = probes.modelFilesRow(probes.brokenModelFiles(modelRoot));
    if (broken) add(broken);
  }
  // Vulkan is the llama.cpp road for AMD and Intel video cards: a recommended row, never a blocker.
  if (pc?.gpu && pc.gpu.vendor !== "nvidia") {
    const vulkan = fs.existsSync(
      path.join(process.env.SystemRoot || "C:\\Windows", "System32", "vulkan-1.dll"),
    );
    add({
      name: "Vulkan runtime (vulkan-1.dll)",
      required: false,
      warn: true,
      ok: vulkan,
      found: vulkan ? "present" : "not found",
      want: "installed with the video driver; the local chat engine uses it on this GPU",
      fix: "Update the video driver from the GPU maker, then npm run doctor",
      url: "https://vulkan.gpuinfo.org/",
    });
  }
  // The CUDA 12 libraries (cuBLAS, cuDNN): required only when this PC's plan installs them; the plan never installs them
  // without an NVIDIA card whose driver reports CUDA 12.
  const libs = setupPlanData?.required.find((row) => row.id === "cuda-libs");
  if (libs) {
    // The venv's own Python answers (the check above found it); FRIDAY_PYTHON only when the owner named one.
    const python =
      require("./explicit-python.cjs").explicitPython(process.env.FRIDAY_PYTHON) ||
      pythonExecutable ||
      "";
    const probe = [
      "import importlib.util as u, pathlib",
      "def ok(m, d):",
      "    s = u.find_spec(m)",
      "    return bool(s and s.submodule_search_locations and any((pathlib.Path(p) / 'bin' / d).is_file() for p in s.submodule_search_locations))",
      "raise SystemExit(0 if ok('nvidia.cublas', 'cublas64_12.dll') and ok('nvidia.cudnn', 'cudnn64_9.dll') else 1)",
    ].join("\n");
    const found = python ? capture(python, ["-c", probe]) !== null : false;
    // Found by name is not enough: the cuDNN of CUDA 13 writes the same names (engine-install.cjs cudaPairFault).
    const { load } = require("./electron-module.cjs");
    const fault = found
      ? load("engine-install.cjs").cudaPairFault(
          load("kernel-deps.cjs").sitePackagesOf({ exe: python }),
        )
      : "";
    const have = found && !fault;
    add({
      name: "CUDA 12 libraries (cuBLAS, cuDNN)",
      // They are pip wheels of the venv: `--fix` repairs them in the gpu-libs phase (step 5), not in a run of every phase.
      phase: "gpu-libs",
      required: toolsRequired && libs.action !== "defer" && !!python,
      group: "local-models",
      hosts: probes.PYPI_HOSTS,
      ok: have || libs.action === "defer",
      found: have
        ? "present"
        : libs.action === "defer"
          ? "waiting for a better moment (offline, metered line or battery)"
          : fault
            ? fault === "two-families"
              ? "the CUDA 13 cuDNN wrote over its files; the right ones are put back"
              : "some of its files are damaged or gone; they are put back"
            : python
              ? "not installed"
              : "cannot be checked (no Python runtime yet)",
      want: "installed by npm run setup:python on an NVIDIA PC whose driver reports CUDA 12",
      fix: "npm run doctor",
      url: "https://developer.nvidia.com/cuda-downloads",
    });
  }
  // The CUDA 13 and CUDA 12 libraries of the ONNX Runtime GPU build (the driver tier's bundle): without their DLLs ONNX
  // Runtime silently falls back to the CPU while the onnxruntime-gpu wheel itself is installed.
  for (const bundleId of Object.keys(probes.GPU_BUNDLE_FILES)) {
    const planned = setupPlanData?.required.find((row) => row.id === bundleId);
    if (!planned || planned.action === "skip") continue;
    const python =
      require("./explicit-python.cjs").explicitPython(process.env.FRIDAY_PYTHON) ||
      pythonExecutable ||
      "";
    const have = python
      ? capture(python, ["-c", probes.gpuBundleProbeSource(bundleId)]) !== null
      : null;
    const row = probes.gpuBundleRow(bundleId, planned, have);
    if (row) add({ ...row, required: row.required && toolsRequired, hosts: probes.PYPI_HOSTS });
  }
  // What setup proved on the card (runtime/gpu-smoke.json): a failed proof means the plan keeps speech on the CPU.
  try {
    const proofRow = require("./gpu-speech-proof.cjs").doctorRow(
      require("./gpu-speech-proof.cjs").readRecord(
        require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root,
      ),
    );
    if (proofRow) add(proofRow);
  } catch {
    /* no record, no row */
  }
}

// ---------------------------------------------------------------- training kit
// The Lite kit is built on every PC and the Full kit on a PC that can train (scripts/setup-training.cjs decides).
// An environment the plan wants but that is not built is an open item that `npm run doctor` repairs with that script;
// one the plan skips (no NVIDIA card, too little disk, switched off) is not an item.
if (win) {
  try {
    const training = require("./setup-training.cjs");
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, "config", "training-envs.json"), "utf8"),
    );
    const mode = training.trainingMode(process.env);
    if (mode !== "off") {
      const trainingRoot = require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root;
      const envs = manifest.envs || [];
      const facts = {
        freeBytes: training.freeBytes(trainingRoot),
        gpus: envs.some((e) => e.kit !== "lite") ? training.readGpus() : [],
      };
      // What setup recorded for each kit (scripts/setup-ledger.cjs, home friday-training): its real version and the
      // newest it compared with, so this check names them and reads the one record instead of probing again.
      let recorded = {};
      try {
        recorded = require("./setup-ledger.cjs").readLedger({ root: trainingRoot }).items || {};
      } catch {
        recorded = {};
      }
      for (const row of training.planRows(manifest, envs, trainingRoot, facts, {}, mode)) {
        if (row.status === "skipped") continue;
        const kept = recorded[`training:${row.env}`];
        const detail =
          row.status === "installed" && kept && kept.state === "verified" && kept.version
            ? `built (${kept.version}${kept.newest && kept.newest !== kept.version ? `, newest ${kept.newest}` : ""})`
            : "built";
        add({
          name: `Training kit ${row.env}`,
          phase: "training",
          required: row.status === "install",
          group: "training",
          hosts: probes.PYPI_HOSTS,
          ok: row.status === "installed",
          found: row.status === "installed" ? detail : "not built",
          want: "built by npm run setup (Python " + row.python + ")",
          fix: "npm run setup:training",
        });
      }
    }
  } catch {
    /* no training manifest in this checkout: nothing to report */
  }
}

// ---------------------------------------------------------------- agent toolkit
// The tools FRIDAY leans on to run, build, test, search, convert, containerise
// and use the GPU (config/agent-toolkit.json). Where the setup installs them they
// are required: a missing one fails the check and `npm run doctor` installs it.
// Not applicable to this PC (no NVIDIA driver, a Windows edition without the
// Sandbox) is shown as such; administrator tools switched off on purpose
// (FRIDAY_PREFETCH_TOOLKIT_ELEVATED=0) stay optional.
if (win) {
  const toolkit = require(path.join(root, "config", "agent-toolkit.json"));
  // One reading of %VAR% for every location (electron/managed-path.cjs): an unset variable drops the folder.
  const managedPathApi = require("../electron/managed-path.cjs");
  const expand = (text) => managedPathApi.expandEnv(text, process.env);
  let managedDirs = [];
  let toolchainApi = null;
  let toolRootDir = "";
  try {
    const picked = require("./friday-root.cjs").workspaceRootOrDev(rootOptions);
    // From the install markers as they are now: the recorded list was written before the toolkit step installed Maven and Gradle.
    const toolchain = require("./electron-module.cjs").load("toolchain.cjs");
    toolchainApi = toolchain;
    toolRootDir = picked.root;
    require("./prefetch-toolkit.cjs").bindRecordedFacts(toolchain, picked.root, process.env);
    managedDirs = require("../electron/managed-path.cjs").liveManagedDirs(
      picked.root,
      toolchain.TOOLS,
    );
  } catch {
    managedDirs = [];
  }
  const gpu = nvidiaCardPresent();
  // The PC checkup comes first: an entry this PC does not fit is not part of its plan, so it is not a row here.
  const toolkitFit = require("./prefetch-toolkit.cjs");
  let fitFacts = null;
  let recordedFacts = null;
  try {
    recordedFacts =
      require("./prefetch-models.cjs").readPcRecord(
        require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root,
        process.env,
      )?.facts ?? null;
    fitFacts = toolkitFit.gateFactsOf(recordedFacts);
  } catch {
    fitFacts = null;
  }
  const edition = toolsRequired ? windowsEdition(recordedFacts) : "";
  // What the toolkit step decided this PC does not carry (<root>/runtime/toolkit-decisions.json): the same answer, read back.
  // Bound to this PC (scripts/setup-ledger.cjs): decisions made on another PC, or before this one changed, are ignored.
  let declined = new Set();
  try {
    declined = new Set(
      require("./setup-ledger.cjs")
        .readDecisions(require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root)
        .map((row) => String(row.id)),
    );
  } catch {
    declined = new Set();
  }
  // THE plan's toolkit rows (read, never planned again while this PC is the one it was made for) say which entries this PC
  // carries; only a PC with no readable plan falls back to the decisions file and the same gate on the facts.
  let planRows = null;
  try {
    const planned = require("./prefetch-models.cjs").readPlanSync(
      { ...process.env, FRIDAY_PLAN_READONLY: "1" },
      { root: require("./friday-root.cjs").workspaceRootOrDev(rootOptions).root },
    );
    if (Array.isArray(planned?.toolkit))
      planRows = new Map(planned.toolkit.map((row) => [row.id, row]));
  } catch {
    planRows = null;
  }
  for (const entry of toolkit.prefetch) {
    if (entry.requires === "nvidia-gpu" && !gpu) continue;
    // FFmpeg and Tesseract have their own rows above.
    if (entry.id === "FFmpeg" || entry.id === "Tesseract OCR") continue;
    const probe = entry.probe || {};
    let found = null;
    if (probe.file) {
      found = fs.existsSync(expand(probe.file)) ? "present" : null;
    } else if (probe.cmd) {
      // A `*` probe folder (Ruby*-x64, ImageMagick*) is matched against the folders on this PC, never searched as text.
      const dirs = [
        ...managedPathApi.toolkitProbeDirs(entry, process.env, { expand: true }),
        ...managedDirs,
      ];
      let out = captureCommand(probe.cmd, probe.args || ["--version"], dirs);
      // The same locator the Install Manager uses (marker, the record's folders, WinGet Links and Packages): a program
      // that exists is installed even when this process's PATH does not list its folder or --version prints nothing.
      if (!out) {
        let where = null;
        try {
          where = toolchainApi?.findToolkitProgram?.(entry, {
            root: toolRootDir,
            env: process.env,
          });
        } catch {
          where = null;
        }
        if (where) out = capture(where, probe.args || ["--version"]) || "present";
      }
      found = out ? firstVersion(out) || "present" : null;
    }
    const plannedRow = planRows?.get(entry.id);
    const notCarried = plannedRow
      ? plannedRow.state === "skipped-by-plan"
      : declined.has(entry.id) || toolkitFit.fitReason(entry, fitFacts);
    if (!found && notCarried) continue;
    const sandboxMissing = entry.id.startsWith("Sandbox runner") && !found;
    const notApplicable = sandboxMissing && edition && !/pro|enterprise|education/i.test(edition);
    const mustHave = entry.elevated ? elevatedRequired : toolsRequired;
    add({
      name: entry.id,
      noticeId: entry.id,
      group: "agent-toolkit",
      hosts: toolHostsOf(entry.id),
      elevated: Boolean(entry.elevated),
      required: mustHave && !notApplicable,
      ok: !!found || notApplicable,
      found: found
        ? found
        : notApplicable
          ? `not applicable: not available on this Windows edition (${edition.trim()})`
          : "not installed",
      want: mustHave ? `installed by setup — ${entry.why}` : entry.why,
      fix: "npm run doctor (installs what is missing; accept the Windows administrator prompt)",
      url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
    });
  }
}

// ---------------------------------------------------------------- rows as data
// Every row gets its stable id (`node`, `electron-binary`, `model:ollama:<tag>`, ...), its repair phase and an exact repair
// (never the circular "npm run doctor"): the table below, the recorded notices, --json and the fix engine all read these.
for (const c of checks) {
  c.id = probes.rowIdOf(c);
  c.phase = probes.envPhaseOf(c);
  if (c.ok !== true) c.fix = probes.exactFix(c, c.phase, { win });
}
const envDocumentOf = () =>
  probes.envDocument(checks, {
    win,
    skipReason: (c) => notRequiredBecause(c.elevated),
  });
// The confirming pass of a setup run (--in-setup, no --fix) leaves its rows for the Doctor that follows in the SAME run
// (FRIDAY_RUN_ID): scripts/doctor.cjs reads <root>/runtime/env-check.json once instead of checking the whole PC again.
if (inSetup && !process.argv.includes("--fix") && !jsonMode) {
  try {
    const runId = require("./run-state.cjs").currentRunId(process.env);
    if (runId) {
      const file = path.join(
        require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root,
        "runtime",
        "env-check.json",
      );
      require("./atomic-json.cjs").atomicWriteJson(
        file,
        {
          schema: 1,
          runId,
          pc: require("./setup-ledger.cjs").currentPc(),
          at: new Date().toISOString(),
          rows: envDocumentOf().rows,
        },
        { space: 0, newline: false },
      );
    }
  } catch {
    /* Doctor then checks the PC itself */
  }
}
// --json: the rows as data for the fix engine. One document, no table, nothing recorded, exit 0 (2 when this crashes).
if (jsonMode) {
  try {
    process.stdout.write(`${JSON.stringify(envDocumentOf())}\n`);
    process.exitCode = 0;
  } catch (error) {
    console.error(
      `${PREFIX} environment check failed: ${String((error && error.message) || error)}`,
    );
    process.exitCode = 2;
  }
  return;
}

// ---------------------------------------------------------------- repair
// `--fix` hands the broken rows to the one fix engine (scripts/doctor-fix.cjs): it groups them by phase, repairs each phase
// once per run through the script that owns it (setup-python.cjs --phase, ensure-electron.cjs, prefetch-toolkit.cjs, the
// toolchain ps1, ...), re-probes only what it repaired and writes the ledger. This script keeps no repair list of its own.
// It is idempotent, and the check runs once more afterwards (never a loop). Node itself is never replaced from inside a
// running Node.
const wantsFix = process.argv.includes("--fix");
// pip stopped at its 30 minute limit in step 4 (a notice setup-python recorded): a repair would start pip again and spend
// another half hour on the same slow line, so the Python repair waits for `npm run setup`.
const pipStopOpen = (() => {
  try {
    return setupNotices.readNotices().some((n) => n.id === "package:pip-timeout");
  } catch {
    return false;
  }
})();
if (wantsFix && checks.some((c) => !c.ok && c.required && !probes.isIntentional(c))) {
  console.log("");
  // pip stopped at its limit: the Python repair waits (the engine's pre-check holds it), and this says so.
  const brokenPython = checks.filter(
    (c) => (c.group === "python-packages" || c.group === "python-runtime") && !c.ok && c.required,
  );
  const brokenModels = checks.filter(
    (c) =>
      c.group === "local-models" &&
      !c.ok &&
      c.required &&
      !probes.isIntentional(c) &&
      c.phase !== "core",
  );
  if (
    pipStopOpen &&
    probes.pythonRepairStep({
      brokenPython,
      brokenModels,
      win,
      supportsPhase: probes.setupPythonSupportsPhase(
        fs.readFileSync(path.join(root, "scripts", "setup-python.cjs"), "utf8"),
      ),
    })
  )
    console.log(probes.continueLaterLine());
  const fixRows = envDocumentOf().rows;
  probes
    .fixThroughEngine({
      engine: require("./doctor-fix.cjs"),
      rows: fixRows,
      ctx: {
        root: require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root,
        mode: "full",
        platform: process.platform,
        env: process.env,
        offline: probes.envFlag(process.env.FRIDAY_OFFLINE),
        strict: noticesFail,
        pipStopOpen,
        width: require("./console-table.cjs").lineWidth(),
      },
      args: process.argv.slice(2),
      rerun: (args) =>
        spawnSync(process.execPath, [__filename, ...args], { stdio: "inherit", cwd: root })
          .status ?? 1,
    })
    .then((code) => {
      // exitCode instead of an exit call: ending the process while the table is still draining to a pipe cuts its tail off.
      process.exitCode = code;
    })
    .catch(() => {
      // the engine or the re-check itself crashed: the same code as a crash of --json
      process.exitCode = 2;
    });
  return;
}

// ---------------------------------------------------------------- report
const pad = (s, n) => String(s).padEnd(n);
// The table follows the width of the console (never narrower than 100, never wider than 160): a long value is cut with
// an ellipsis, and the whole text of a row that is not fine follows below it.
const STATUS_W = 10;
const tableWidth = Math.max(100, Math.min(Number(process.stdout.columns) || 120, 160));
// A path inside the FRIDAY folder is shown from the folder (`.\\runtime\\.venv`): the full folder is printed once at the top
// of every run, and repeating it cut the end off every long row.
const shortPath = (text) => {
  const value = String(text);
  const base = String(root || "");
  if (!base) return value;
  return value.split(`${base}${path.sep}`).join(`.${path.sep}`).split(base).join(".");
};
const longest = (pick) => checks.reduce((n, c) => Math.max(n, shortPath(pick(c)).length), 0);
const nameW = Math.min(40, Math.max(24, longest((c) => c.name) + 2));
const foundW = Math.min(38, Math.max(16, longest((c) => c.found) + 2));
const wantW = Math.max(24, tableWidth - STATUS_W - nameW - foundW);
// The heading already says that newer compatible releases pass, so the row does not repeat it.
const BOILERPLATE = / \(newer compatible releases pass\)$/;
// A value that does not fit is cut at a word boundary (never in the middle of a word); the whole text of a row that
// is not fine follows below it (found / wanted lines).
const clip = (text, n) => {
  const value = shortPath(text).replace(BOILERPLATE, "");
  return value.length > n - 1 ? probes.clipWords(value, n - 1) : value;
};
// Two tiers: a blocker is what the build cannot run without (exit 1); every other required row that is missing is a
// NOTICE (printed, recorded for FRIDAY > Install Manager / Models, exit 0). A row that does not apply here is only warned.
const { blockers: missing, notices: noticed, warned } = probes.classifyChecks(checks);
// The one verdict (1 for a blocker; for a notice only with FRIDAY_SETUP_STRICT=1; for a warned row only with --strict).
// Inside setup a blocker that an earlier step already recorded as a failed required item (the NSIS installer tools, with
// Electron verified) is the closing table's to name ("NOT READY FOR BUILD"), so it does not also end this check with exit 1.
const verdict = inSetup
  ? probes.environmentExitCode(checks, {
      strict,
      noticesFail,
      recordedFailed: (() => {
        try {
          return setupNotices
            .readNotices()
            .filter((n) => n.state === "failed" && n.required === true)
            .map((n) => n.id);
        } catch {
          return [];
        }
      })(),
    })
  : probes.environmentExitCode(checks, { strict, noticesFail });
/** The Install Manager row that finishes an item, when its id is certain. */
const installManagerIdOf = (c) =>
  c.group === "local-models" && String(c.name).startsWith("Chat model: ")
    ? `model:ollama:${String(c.name).slice("Chat model: ".length)}`
    : c.name.startsWith("CUDA 12 libraries")
      ? "cuda-libs"
      : "";
/**
 * Writes (or clears, once the item is there) the notice of every row that has a notice id; never throws. The id is
 * `<kind>:<id>` (doctor-probes noticeIdOf), the one the download steps record, so this pass clears what they recorded;
 * the bare id an older run recorded is cleared with it.
 */
/** True when an earlier step recorded this item as a real failure (it was announced as open; its word stays FAILED). */
function recordedFailure(id) {
  try {
    return setupNotices
      .readNotices()
      .some((n) => n.id === id && n.state !== "notice" && setupNotices.isRealFailure(n));
  } catch {
    return false;
  }
}
function recordRowNotices() {
  const modelNoticeId = (job) => require("./prefetch-models.cjs").noticeOf({ id: job }).id;
  for (const c of checks) {
    // A pass on purpose (a package with no build for this Python) clears the notices an earlier run recorded for it.
    if (c.ok && c.intentional && Array.isArray(c.clearNotices)) {
      for (const stale of c.clearNotices) setupNotices.clearNotice(stale);
      continue;
    }
    if (!c.noticeId && !(c.required && c.blocker !== true)) continue;
    const id = probes.noticeIdOf(c, { modelNoticeId });
    const wantText = shortPath(c.want).replace(BOILERPLATE, "");
    const reason = wantIsPhrase(c) ? `${c.found}; ${wantText}` : `${c.found}; wanted ${wantText}`;
    if (c.ok) {
      for (const stale of [id, ...probes.legacyNoticeIds(c)]) setupNotices.clearNotice(stale);
    } else if (c.required && c.blocker !== true)
      setupNotices.recordNotice(
        {
          id,
          kind: id.slice(0, id.indexOf(":")),
          label: c.name,
          reason: reason.slice(0, 280),
          installManagerId: installManagerIdOf(c),
          // the category (step) of the row, decided once by scripts/setup-categories.cjs: the closing table lists it there
          stage: require("./setup-categories.cjs").categoryOf(c),
          // A planned skip is listed as SKIPPED in the closing table, never as a NOTICE or an open item.
          ...(probes.isIntentional(c) ? { intentional: true } : {}),
          // The table above says NOTICE for this row, so the record says it too: without the word the closing table read the
          // reason ("skipped on this PC ...") and listed the same item as SKIPPED. A download that really failed (announced as open) keeps FAILED.
          ...(probes.isIntentional(c) ? {} : { state: recordedFailure(id) ? "failed" : "notice" }),
          // the exact command or owner action of the row (probes.exactFix), never the circular "npm run doctor"
          repair: String(c.fix || "").split(" (")[0],
          // A row that says whether the build needs it (a voice-only package does not) decides its class itself.
          ...(typeof c.buildRequired === "boolean" ? { required: c.buildRequired } : {}),
        },
        { print: false },
      );
  }
}
// Every download source of every row, in order, and which host answers now: one parallel probe per distinct host
// (offline: "not checked"). A row that is fine and shares its package or tool index with its group says it once, below.
const SHARED_SOURCES = { "python-packages": "package index", "agent-toolkit": "tool index" };
const reachOf = (list) => probes.reachSync([...new Set(list.flatMap((c) => c.hosts || []))]);

// --summary (the confirming pass inside `npm run setup` and the build): a count when all is well, and when something is not
// the table holds only the rows that need a look. FRIDAY_VERBOSE=1 prints the whole table; `npm run doctor` on its own
// and `npm run check:env` run without --summary and print it too.
// A row for something this PC does not get (a plan decision, an informational or not-asked row) is data in the plan record
// and in `--json`; it is never a printed row, a count or a note.
const notThisPc = (c) =>
  probes.isIntentional(c) || (c.ok ? Boolean(c.info || c.skipped) : !c.required && !c.warn);
const summaryMode =
  process.argv.includes("--summary") && !probes.envFlag(process.env.FRIDAY_VERBOSE);
const summaryOnly =
  summaryMode && missing.length === 0 && noticed.length === 0 && !warned.some((c) => !notThisPc(c));
const needsLook = (c) => !c.ok && !probes.isIntentional(c);
const printable = checks.filter((c) => !notThisPc(c));
const rowsShown = summaryOnly ? [] : summaryMode ? printable.filter(needsLook) : printable;
const envCounts = probes.environmentCounts(checks);
// --summary fits the console: every line is wrapped to the line width (60..80, FRIDAY_COLUMNS or the console), and the
// rows that need a look are one table (STATE | COMPONENT | FOUND | WANT) with the shared notes printed once below it.
// The full report (npm run check:env, FRIDAY_VERBOSE=1) keeps its wide table.
const consoleTable = require("./console-table.cjs");
const lineW = consoleTable.lineWidth();
const sentence = (text) =>
  summaryMode ? consoleTable.say(text, { prefix: "", width: lineW }) : text;
const emit = (text) => console.log(sentence(text));
const stateOf = (c) =>
  c.ok
    ? c.info
      ? "INFO"
      : c.skipped
        ? "KEPT"
        : "PASS"
    : probes.isIntentional(c)
      ? "KEPT"
      : c.required
        ? c.blocker === true
          ? "MISSING"
          : "NOTICE"
        : c.warn
          ? "WARN"
          : "KEPT";
// The open rows (what needs a look) of each category as `Step N  <title>` and a small table. A category with none is not printed.
const categoryTables = (open) => {
  const categories = require("./setup-categories.cjs");
  const blocks = [];
  for (const { n } of categories.CATEGORIES) {
    const mine = (list) => list.filter((c) => categories.categoryOf(c) === n);
    const rows = mine(open).filter((c) => !notThisPc(c));
    const lines = categories.categoryBlock({
      n,
      width: lineW,
      columns: [
        { key: "state", title: "STATE", min: 7, cut: "never" },
        { key: "component", title: "COMPONENT", wrap: true, max: 26 },
        { key: "found", title: "FOUND", wrap: true, max: 30 },
        { key: "next", title: "NEXT", wrap: true, hold: true },
      ],
      rows: rows.map((c) => ({
        // the one state vocabulary of setup, Doctor and the build (MISSING is FAILED, WARN is NOTICE)
        state: consoleTable.statusWord(stateOf(c)),
        component: shortPath(c.name),
        found: probes.clipWords(shortPath(c.found).replace(BOILERPLATE, ""), 60),
        next: String(c.fix || "").split(" (")[0],
      })),
    });
    if (lines.length) blocks.push(`${blocks.length ? "\n" : ""}${lines.join("\n")}`);
  }
  return blocks;
};
// Step 11 of setup and Doctor's repair: nothing was broken, so nothing ran (one line, however many phases were verified).
if (wantsFix && !missing.length) {
  try {
    const stamps = require("./verified-stamp.cjs");
    emit(
      probes.repairIdleLine(stamps.readStamps(), { minutes: stamps.verifiedMinutes(process.env) }),
    );
  } catch {
    emit(probes.repairIdleLine({}));
  }
}
if (summaryOnly) {
  console.log(
    envCounts.skipped
      ? sentence(
          `${PREFIX} environment check: ${probes.environmentPassLine(envCounts, checks.length)}`,
        )
      : sentence(`${PREFIX} environment check: all ${checks.length} components pass`),
  );
} else {
  console.log("");
}
if (!summaryOnly) {
  console.log("FRIDAY — environment check");
  if (summaryMode) {
    // The open rows by category, in the order of the steps: one small table per category that has something to say
    // (scripts/setup-categories.cjs); a category that fully passes is not printed. Inside setup the notices recorded below
    // are listed by the closing tables of step 11, so only a blocker (which stops setup) is printed here.
    if (inSetup && !missing.length) {
      emit(`${PREFIX} ${probes.environmentSetupLine(envCounts)}`);
    } else {
      for (const block of categoryTables(inSetup ? missing : rowsShown)) console.log(block);
    }
  } else {
    console.log(
      consoleTable.say(
        "Minimum versions are compatibility floors; newer compatible releases PASS.",
        {
          prefix: "",
        },
      ),
    );
    console.log("-".repeat(tableWidth));
    console.log(
      `${pad("STATUS", STATUS_W)}${pad("COMPONENT", nameW)}${pad("INSTALLED", foundW)}MINIMUM SUPPORTED`,
    );
    console.log("-".repeat(tableWidth));
  }
}
const reach = summaryOnly ? {} : reachOf(checks);
const sourcesOf = (c) => probes.sourcesLine(c.hosts, reach, { missing: !c.ok && c.required });
for (const c of summaryMode ? [] : rowsShown) {
  const state = stateOf(c);
  console.log(
    `${pad(state, STATUS_W)}${pad(clip(c.name, nameW), nameW)}${pad(clip(c.found, foundW), foundW)}${clip(c.want, wantW)}`,
  );
  if (c.note) console.log(`          note:   ${c.note}`);
  if (c.hosts && c.hosts.length && (!c.ok || !SHARED_SOURCES[c.group]))
    console.log(`          ${sourcesOf(c)}`);
  if (!c.ok) {
    if (shortPath(c.found).length > foundW - 1) console.log(`          found:  ${c.found}`);
    if (c.required && c.blocker !== true && !probes.isIntentional(c))
      console.log(
        `          notice:  not a stop; finish it later in ${setupNotices.WHERE}, or run the fix below`,
      );
    console.log(`          wanted: ${c.want}`);
    console.log(`          fix:    ${c.fix}`);
    console.log(`          source: ${c.url}`);
  }
}
// --summary: each shared source note once (never once per row); the NEXT command of a row is in its category table.
if (summaryMode && !summaryOnly && !(inSetup && !missing.length)) {
  const noted = new Set(
    rowsShown
      .filter((c) => c.hosts && c.hosts.length && (!c.ok || !SHARED_SOURCES[c.group]))
      .map(sourcesOf),
  );
  for (const line of noted) emit(line);
}
if (!summaryOnly && !summaryMode) console.log("-".repeat(tableWidth));
if (!summaryOnly && summaryMode && !(inSetup && !missing.length)) {
  emit(
    `${checks.filter((c) => c.ok).length} of ${checks.length} components pass and are not listed (FRIDAY_VERBOSE=1 prints them)`,
  );
}
if (!summaryOnly && !summaryMode) {
  for (const [group, label] of Object.entries(SHARED_SOURCES)) {
    const row = checks.find((c) => c.group === group && c.hosts && c.hosts.length);
    if (row)
      console.log(`${label}: ${probes.sourcesLine(row.hosts, reach).replace(/^sources: /, "")}`);
  }
}

// Record what is missing (and clear what is there now), so FRIDAY lists it under Install Manager / Models.
recordRowNotices();
// A row that is fine now clears every id it was ever recorded under, also the ones this run never records (a notice an earlier
// run left for a tool or a kit that a later step installed): Doctor's own rule, so step 11 and Doctor agree. --fix leaves it to
// the fix engine and the Doctor that ran it; a notice that cannot be cleared stays, and Doctor clears it.
if (!wantsFix) {
  try {
    require("./doctor.cjs").clearSettledNotices(
      envDocumentOf().rows,
      setupNotices.readNotices(),
      setupNotices.clearNotice,
    );
  } catch (error) {
    // never fatal: the report goes on, one line says the notices stay and who clears them
    console.log(
      `${PREFIX} NOTE stale notices were not cleared (${String((error && error.message) || error).slice(0, 120)}); npm run doctor clears them`,
    );
  }
}
// A run without --fix (step 11 of setup) only reports: one line says nothing was installed and which command finishes it.
{
  const line = probes.reportOnlyLine({
    open: missing.length + noticed.length,
    fix: wantsFix,
    pipStopOpen,
  });
  if (line) emit(line);
}
// The run tally of this stage (pass or fail): real counts for the closing table of setup, and the sign Doctor reads to
// skip its own environment step inside setup.
try {
  require("./verified-stamp.cjs").tally(
    "environment",
    { installed: 0, kept: envCounts.ready, skipped: envCounts.skipped, open: envCounts.open },
    {
      skippedRows: envCounts.leftOut.map((c) => ({
        item: c.name,
        reason: String(c.found).slice(0, 120),
      })),
    },
  );
} catch {
  /* the tally is a courtesy */
}

// The failure text goes to stderr; under --summary it is wrapped to the console like everything else (a detail hangs in).
const fail = (text, hang = 0) => {
  if (!summaryMode) console.error(text);
  else for (const line of setupNotices.wrap(text, lineW, hang)) console.error(line);
};
if (missing.length && verdict !== 0) {
  // Never a generic failure: name every missing component and its exact fix.
  console.error("");
  fail(`FAILED — ${missing.length} required component(s) missing:`, 2);
  for (const c of missing) {
    console.error("");
    fail(`  * ${c.name}`, 4);
    fail(`      installed: ${c.found}`, 8);
    fail(`      required:  ${c.want}`, 8);
    fail(`      install:   ${c.fix}`, 8);
    fail(`      source:    ${c.url}`, 8);
    if (c.hosts && c.hosts.length) fail(`      ${sourcesOf(c)}`, 8);
  }
  const repairablePython = missing.filter(
    (c) => c.group === "python-packages" || c.group === "python-runtime",
  );
  const repairableElectron = missing.filter((c) => c.group === "electron-binary");
  const repairable = [...repairablePython, ...repairableElectron];
  console.error("");
  if (repairable.length === missing.length) {
    fail("All of the above can be repaired automatically:", 2);
    console.error("      npm run check:env:fix");
  } else {
    fail("Run the idempotent official-source setup, then re-run the check:", 2);
    console.error("      npm run setup");
    if (repairablePython.length) fail("Python environment only:  npm run setup:python", 8);
    if (repairableElectron.length) fail("Electron binary only:     npm run setup:electron", 8);
  }
  if (noticed.length)
    fail(
      inSetup
        ? setupNotices.childSummaryLines(noticed.length)[0] ||
            setupNotices.childSummaryLine(noticed.length)
        : `${consoleTable.countText(noticed.length, "more item")} ${noticed.length === 1 ? "is a NOTICE row" : "are NOTICE rows"} (not a stop): ${noticed.map((c) => c.name).join(", ")}`,
      2,
    );
  process.exitCode = verdict;
  return;
}
if (noticed.length && noticesFail) {
  fail(
    `FAILED (strict) — ${consoleTable.countText(noticed.length)} not finished: ${noticed.map((c) => c.name).join(", ")}`,
    2,
  );
  for (const c of noticed) fail(`      ${c.name}: ${c.fix}`, 8);
  process.exitCode = verdict;
  return;
}
if (warned.length && strict) {
  fail(
    `FAILED (strict) — ${warned.length} component(s) not installed on this run: ${warned.map((c) => c.name).join(", ")}`,
    2,
  );
  process.exitCode = verdict;
  return;
}
// A clean pass is remembered for a few minutes: Doctor and the build then print one line instead of this block again.
if (!missing.length && !noticed.length) {
  try {
    // What this pass found, for the closing table of `npm run setup`: the rows that pass, and the ones left out on purpose.
    const leftOut = checks.filter((c) => c.ok && (c.info || c.skipped || c.intentional));
    require("./verified-stamp.cjs").record("environment", {
      by: "the environment check",
      counts: {
        installed: 0,
        kept: checks.filter((c) => c.ok).length - leftOut.length,
        skipped: leftOut.length,
      },
      skipped: leftOut.map((c) => ({ item: c.name, reason: String(c.found).slice(0, 120) })),
    });
  } catch {
    /* the stamp is a courtesy */
  }
}
if (!summaryOnly) {
  // The closing sentences wrap on word boundaries at the width of the table (never cut, never an ellipsis).
  const say = (text) => {
    for (const line of setupNotices.wrap(text, summaryMode ? lineW : Math.min(tableWidth, 120), 2))
      console.log(line);
  };
  if (noticed.length && inSetup) {
    for (const line of setupNotices.childSummaryLines(noticed.length)) say(line);
  } else if (noticed.length) {
    say(
      `NOTICE: ${consoleTable.countText(noticed.length)} could not be finished here. This does not stop the build; finish them in ${setupNotices.WHERE} or run npm run doctor: ${noticed.map((c) => c.name).join(", ")}`,
    );
  }
  // The verdict is the closing table's (scripts/setup-readiness.cjs prints READY TO BUILD or NOT READY FOR BUILD, last): inside
  // setup this check says nothing about readiness, and a plain `npm run check:env` only says whether a required item is open.
  if (!inSetup) {
    const readiness = require("./setup-readiness.cjs").assessNotices(setupNotices.readNotices());
    say(
      readiness.blockers.length
        ? `Required items open: ${readiness.blockers.map((row) => row.label).join(", ")}. Run npm run doctor.`
        : "No required component is missing.",
    );
  }
}
