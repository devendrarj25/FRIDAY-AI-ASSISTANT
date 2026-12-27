/**
 * FRIDAY toolchain manager (main process only).
 *
 * Real detection + real installation of runtimes and developer tools.
 *  - detection: probes the local machine with `where/which` + `--version`
 *  - latest versions: official registries only (npm, PyPI, GitHub releases)
 *  - install/update/repair/uninstall: winget / npm / pip / cargo, streamed
 *
 * Every job is de-duplicated so the same package can never be installed twice
 * at the same time. A vendor installer comes only from the official release
 * (and the vendor's own mirrors), over the app's one verified downloader.
 */
const { execFile, execFileSync, spawn } = require("child_process");
const { killProcessTree, trackOwned, isQuitting } = require("./app-lifecycle.cjs");
const os = require("os");
const path = require("path");
const fs = require("fs");
const voiceInstall = require("./voice-install.cjs");
const vendorSources = require("./vendor-sources.cjs");
const pinResolver = require("./pin-resolver.cjs");
const hfRunner = require("./hf-runner.cjs");
const voiceDesigner = require("./voice-designer.cjs");
const llamaRuntime = require("./llama-runtime.cjs");
const cudaTags = require("./cuda-tags.cjs");
const engineInstall = require("./engine-install.cjs");
const zlib = require("zlib");
const { resolvePython } = require("./python.cjs");
const fridayPaths = require("./friday-paths.cjs");

const WIN = process.platform === "win32";
const PY = WIN ? "python" : "python3";

// Commands that open a window instead of printing to stdout. Executing one of
// these pops a native modal dialog that steals focus from FRIDAY and makes the
// whole app look frozen, so detection must never spawn them.
const GUI_COMMANDS = new Set([
  "wt",
  "wt.exe",
  "explorer",
  "explorer.exe",
  "notepad",
  "notepad.exe",
]);

/** GNU tar treats a drive colon in the archive path as a remote host. */
function extractTarArchive(file, dest) {
  const spec = require("./load-win-spawn.cjs")
    .loadWinSpawn(__dirname)
    .localTar(file, ["-xzf", file, "-C", dest]);
  execFileSync("tar", spec.args, { cwd: spec.cwd, stdio: "ignore", windowsHide: true });
}

const run = async (cmd, args, timeout = 6000) => {
  if (GUI_COMMANDS.has(String(cmd || "").toLowerCase())) return null;
  await require("./slice.cjs").turnToStart();
  return require("./load-win-spawn.cjs")
    .loadWinSpawn(__dirname)
    .captureOutput(cmd, args || [], {
      timeout,
      windowsHide: true,
    });
};

/** First match of `cmd` on PATH (PATHEXT on Windows), found in this process: no `which`/`where` process per probe. */
const which = async (cmd, env = process.env, platformIsWin = WIN) => {
  const name = String(cmd || "").trim();
  if (!name) return null;
  // A full path is the answer when the file is there (what `which`/`where` did for one).
  if (path.isAbsolute(name)) {
    try {
      return (await fs.promises.stat(name)).isFile() ? name : null;
    } catch {
      return null;
    }
  }
  const exts = platformIsWin
    ? [
        "",
        ...String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .filter(Boolean),
      ]
    : [""];
  const dirs = String(env.PATH || env.Path || "")
    .split(platformIsWin ? ";" : ":")
    .map((dir) => dir.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        if ((await fs.promises.stat(candidate)).isFile()) return candidate;
      } catch (error) {
        // A Windows app-execution alias (winget.exe under WindowsApps) cannot always be stat-ed: `where` lists it,
        // so a failure other than "not there" counts as found.
        const code = error && error.code;
        if (platformIsWin && code && code !== "ENOENT" && code !== "ENOTDIR") return candidate;
      }
    }
  }
  return null;
};

/**
 * Re-read PATH from the Windows registry into this process.
 *
 * A package manager writes the new PATH to the registry, but our already
 * running Electron process keeps the PATH it inherited at launch — so a tool
 * that installed perfectly still probes as "Missing" until FRIDAY restarts.
 * Pulling the machine + user PATH back in makes the post-install re-probe
 * honest without asking the owner to restart anything.
 */
const refreshPathFromRegistry = async (exec = run, platformIsWin = WIN) => {
  if (!platformIsWin) return false;
  const winPath = require("./windows-path.cjs");
  const out = await exec("powershell", winPath.READ_ARGS, 8000);
  return winPath.applyFreshPath(process.env, winPath.decodePathOutput(out));
};

/**
 * THE place that makes this process see what was installed (electron/windows-path.cjs): the registry PATH, then the folders
 * FRIDAY unpacked under runtime\<tool> and the folders PC-wide installs use (probe dirs of config/agent-toolkit.json,
 * WinGet Links and Packages, cargo), judged now, so a program folder an install created a moment ago is on PATH for the
 * very next probe. Called before every scan and after every install job. The registry is read at most every 20 s unless
 * `force` (after an install it always is). True when PATH changed. Never throws.
 */
let lastRegistryRead = 0;
const refreshProcessPath = async (root = "", opts = {}) => {
  const {
    force = true,
    exec = run,
    platformIsWin = WIN,
    tools = TOOLS,
    env = process.env,
    appPaths = null,
  } = opts;
  // A fresh read of the PC (after an install, before a scan) also re-lists the winget roots: a package folder an
  // install made a moment ago is never hidden by the scan memo below.
  forgetWingetScan();
  try {
    const winPath = require("./windows-path.cjs");
    let fresh = "";
    let vars = null;
    let programs;
    if (platformIsWin && (force || Date.now() - lastRegistryRead > 20_000)) {
      // PATH and the allow-listed variables (CUDA_PATH, TESSDATA_PREFIX, JAVA_HOME ...) in one PowerShell read, and
      // the App Paths index beside it: what an installer registered while FRIDAY ran is seen now, by the kernel too.
      const [out, index] = await Promise.all([
        exec("powershell", winPath.READ_ENV_ARGS, 8000),
        appPaths ? appPaths() : require("./registry-read.cjs").readAppPathsAsync({ force, env }),
      ]);
      ({ path: fresh, vars } = winPath.decodeEnvOutput(out));
      if (index instanceof Map && index.size) programs = Object.fromEntries(index);
      lastRegistryRead = Date.now();
    }
    return winPath.refreshProcessPath({
      root,
      tools,
      env,
      platform: platformIsWin ? "win32" : process.platform,
      fresh,
      vars,
      programs,
    }).changed;
  } catch {
    return false;
  }
};

/**
 * refreshProcessPath with a deadline, for the kernel start: the read keeps going after `ms` (and still updates this
 * process and runtime\managed-path.json, which the running kernel re-reads), but the caller waits no longer; the
 * managed folders are applied at once so the kernel never starts without them. Never rejects.
 */
const refreshProcessPathWithin = async (root = "", ms = 1500, opts = {}) => {
  let timer = null;
  const job = refreshProcessPath(root, { force: false, ...opts }).then(
    () => "done",
    () => "done",
  );
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve("late"), Math.max(0, ms));
    timer.unref?.();
  });
  const outcome = await Promise.race([job, late]);
  clearTimeout(timer);
  if (outcome === "late") {
    try {
      require("./managed-path.cjs").applyManagedPath(root, opts.tools || TOOLS);
    } catch {
      /* the kernel then starts with the PATH it already has */
    }
  }
  return outcome;
};

const semver = (answer) => {
  if (!answer) return null;
  // Java names the options it was given on the first line ("Picked up JAVA_TOOL_OPTIONS: -Dhost=127.0.0.1").
  const text = String(answer).replace(/^Picked up \w+:.*(?:\r?\n|$)/gm, "");
  const m = /(\d+\.\d+(?:\.\d+)?(?:[-.\w]*)?)/.exec(text.split(/\r?\n/)[0] || text);
  return m ? m[1].replace(/[.,]$/, "") : null;
};

/* ------------------------------------------------- real Windows detectors */

/** Read one registry value across both registry views, per-machine and per-user. */
async function regValue(key, name) {
  if (!WIN) return null;
  const views = ["64", "32"];
  for (const view of views) {
    const out = await run("reg", ["query", key, "/v", name, `/reg:${view}`], 6000);
    if (!out) continue;
    const m = new RegExp(`${name}\\s+REG_\\w+\\s+(.+)`, "i").exec(out);
    if (m) return m[1].trim();
  }
  return null;
}

const WEBVIEW2_CLIENT = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

/**
 * WebView2 is registered by Edge Update, per-machine (usually in the 32-bit
 * view) or per-user. Probing a single hard-coded key reports a perfectly
 * healthy runtime as missing, which is what made this row fail forever.
 */
async function detectWebView2() {
  const keys = [
    `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
    `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
    `HKCU\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
  ];
  for (const key of keys) {
    const version = await regValue(key, "pv");
    if (version && version !== "0.0.0.0") {
      return {
        installed: true,
        version: semver(version) || version,
        path: key.startsWith("HKCU") ? "per-user runtime" : "per-machine runtime",
        status: "Ready",
      };
    }
  }
  return { installed: false, version: null, path: null, status: "Missing" };
}

/**
 * Windows Sandbox is an optional Windows feature, not a downloadable package.
 * Report its real state instead of a failure the owner cannot act on.
 */
/**
 * The edition of this Windows from the registry (HKLM CurrentVersion): EditionID is instant and exact
 * ("Core*" is Home), ProductName names it for the notice. Both are empty when the key cannot be read.
 */
async function readWindowsEdition() {
  const key = "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
  const id = (await regValue(key, "EditionID")) || "";
  const caption = (await regValue(key, "ProductName")) || "";
  return { id, caption };
}

/** Whether this edition has Windows Sandbox: Home never does; an unreadable edition is unknown, not unsupported. */
function sandboxEdition(editionId = "", caption = "") {
  const id = String(editionId || "").trim();
  const name = String(caption || "").trim();
  if (/^core/i.test(id) || (!id && /\bhome\b/i.test(name))) {
    return { known: true, supported: false, label: name || id };
  }
  if (
    /^(professional|enterprise|education|iot)/i.test(id) ||
    (!id && /pro|enterprise|education/i.test(name))
  ) {
    return { known: true, supported: true, label: name || id };
  }
  return { known: Boolean(id), supported: false, label: name || id };
}

/**
 * Windows Sandbox is an optional Windows feature, not a downloadable package.
 * Report its real state instead of a failure the owner cannot act on.
 */
async function detectWindowsSandbox(deps = {}) {
  const win = deps.win === undefined ? WIN : deps.win;
  if (!win) {
    return { installed: false, status: "Manual", manual: "Windows-only feature" };
  }
  const exists = deps.exists || ((file) => fs.existsSync(file));
  const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsSandbox.exe");
  if (exists(exe)) {
    return { installed: true, version: null, path: exe, status: "Ready" };
  }
  const edition = await (deps.readEdition || readWindowsEdition)();
  const verdict = sandboxEdition(edition.id, edition.caption);
  if (!verdict.known) {
    return {
      installed: false,
      version: null,
      path: null,
      status: "Manual",
      manual:
        "could not read the Windows edition; if this is Pro, Enterprise or Education, enable the “Windows Sandbox” optional feature, then reboot",
    };
  }
  return {
    installed: false,
    version: null,
    path: null,
    status: "Manual",
    unsupported: !verdict.supported,
    manual: verdict.supported
      ? "supported on this Windows edition — enable the “Windows Sandbox” optional feature, then reboot"
      : `not available on this Windows edition${verdict.label ? ` (${verdict.label})` : ""} — Pro, Enterprise or Education is required`,
  };
}

/** Global npm bin directory, used to verify npm-installed CLIs for real. */
let npmPrefix = { at: 0, dir: null };
async function npmBinDir() {
  if (Date.now() - npmPrefix.at < 60_000) return npmPrefix.dir;
  const out = await run(WIN ? "npm.cmd" : "npm", ["prefix", "-g"], 12_000);
  const dir = (out || "").split(/\r?\n/).find((l) => l.trim()) || null;
  npmPrefix = { at: Date.now(), dir: dir ? dir.trim() : null };
  return npmPrefix.dir;
}

/**
 * resedit is a JavaScript library (it edits the icon, version and manifest of the packaged FRIDAY.exe), so it has
 * no command to run. Find the installed package in FRIDAY's own node_modules or in an npm global folder and read
 * its version, rather than trusting an npm exit code.
 */
async function detectResedit() {
  const prefix = await npmBinDir();
  // `npm prefix -g` and `npm root -g` do not always agree (nvm, Volta, a custom prefix).
  const roots = [path.join(__dirname, "..", "node_modules")];
  if (prefix)
    roots.push(path.join(prefix, "node_modules"), path.join(prefix, "lib", "node_modules"));
  const globalRoot = (await run(WIN ? "npm.cmd" : "npm", ["root", "-g"], 12_000)) || "";
  const globalDir = globalRoot.split(/\r?\n/).find((line) => line.trim());
  if (globalDir) roots.push(globalDir.trim());
  for (const base of roots) {
    const manifest = path.join(base, "resedit", "package.json");
    try {
      const version = JSON.parse(fs.readFileSync(manifest, "utf8")).version || null;
      return { installed: true, version, path: path.dirname(manifest), status: "Ready" };
    } catch {
      /* not in this folder */
    }
  }
  return { installed: false, version: null, path: null, status: "Missing" };
}

/**
 * Hugging Face Hub renamed its CLI from `huggingface-cli` to `hf`. Detect the
 * current command, the legacy one, and the Python package inside FRIDAY's own
 * managed interpreter — the same one pip installs into.
 */
async function detectHuggingFace() {
  for (const cmd of ["hf", "huggingface-cli"]) {
    const bin = await which(cmd);
    if (!bin) continue;
    const out = await run(cmd, ["version"], 10_000);
    return {
      installed: true,
      version: semver(out) || null,
      path: bin,
      status: "Ready",
    };
  }
  const python = await resolvePython(path.join(__dirname, ".."));
  if (python) {
    const out = await run(
      python.exe,
      [...python.prefix, "-c", "import huggingface_hub as h;print(h.__version__)"],
      12_000,
    );
    if (out && semver(out)) {
      return {
        installed: true,
        version: semver(out),
        path: `${python.exe} (huggingface_hub)`,
        status: "Ready",
      };
    }
  }
  return { installed: false, version: null, path: null, status: "Missing" };
}

/**
 * A FRIDAY-managed Python runtime, created on demand. With no argument it is the series FRIDAY takes now
 * (`managedPythonSeries`: the python-fit answer, the same minor the build packed in the python-embed pack).
 *
 * Some AI wheels (llama-cpp-python today) are simply not published for the
 * newest Python. Instead of telling the owner to downgrade the machine, FRIDAY
 * builds an isolated virtual environment of an older series inside her own runtime folder
 * and installs the package there. Returns { exe, prefix } or null.
 */
function useBundledEmbedDirect(chosen, embedFile) {
  if (!chosen || !chosen.exe || !embedFile) return false;
  const exe = String(chosen.exe);
  if (!path.isAbsolute(exe)) return false;
  try {
    return path.resolve(exe) === path.resolve(String(embedFile));
  } catch {
    return false;
  }
}

/**
 * An existing managed venv wins. The embeddable zip is used as itself.
 * A system interpreter still gets a venv. The embeddable package has no pip
 * and is not a base for `python -m venv`.
 */
function managedRuntimeChoice(input = {}) {
  if (input.venvExe) return { action: "venv-ready", exe: input.venvExe, prefix: [] };
  if (input.legacyFile) return { action: "legacy", exe: input.legacyFile, prefix: [] };
  if (input.embedExists && input.embedFile) {
    return { action: "embed", exe: input.embedFile, prefix: [] };
  }
  if (useBundledEmbedDirect(input.chosen, input.embedFile)) {
    return { action: "embed", exe: path.resolve(String(input.embedFile)), prefix: [] };
  }
  if (input.chosen && input.chosen.exe) {
    return {
      action: "venv",
      exe: input.chosen.exe,
      prefix: input.chosen.prefix || [],
    };
  }
  return { action: "missing", exe: "", prefix: [] };
}

/** The download, unpack and run hands of the standalone Python runtime (injected into python-bootstrap). */
function standaloneHands(base) {
  return {
    download: async (spec) => {
      const downloads = require("./model-download.cjs");
      const dest = path.join(base, "downloads", spec.file);
      await downloads.downloadUrl(spec.url, dest, {
        ...(spec.sha256 ? { sha256: spec.sha256 } : {}),
        needBytes: spec.bytes,
        label: "Python runtime",
      });
      return dest;
    },
    extract: async (file, dest) => {
      fs.mkdirSync(dest, { recursive: true });
      extractTarArchive(file, dest);
    },
    run: async (cmd, args) => (await run(cmd, args, 30_000)) || "",
  };
}

/**
 * The Python pip may write into: FRIDAY's own environment (electron/python.cjs `managed`), made when there is none
 * (`create`). A Python of the PC answers questions but never gets a package of FRIDAY's. Null when there is none.
 */
async function pythonForPip({ create = true } = {}) {
  const python = await resolvePython(path.join(__dirname, ".."));
  if (python && python.managed !== false) return python;
  return create ? ensureManagedPython() : null;
}

let standaloneChecked = null;

async function ensureManagedPython(series = managedPythonSeries(), onLine = () => {}) {
  // The bundled embed pack, the standalone runtime and the legacy folder are the runtime of the series FRIDAY takes now;
  // any other series is a venv built from an installed interpreter of that series.
  const isDefault = series === managedPythonSeries();
  const base = fridayPaths.hasRoot()
    ? fridayPaths.dir("runtime")
    : path.join(__dirname, "..", "runtime");
  const envDir = path.join(base, `py${series.replace(".", "")}`);
  const exe = WIN ? path.join(envDir, "Scripts", "python.exe") : path.join(envDir, "bin", "python");
  const runtimeLayout = require("./runtime-layout.cjs");
  const embedFile = runtimeLayout.entryFile(base, "python-embed");
  const present = managedRuntimeChoice({
    venvExe: fs.existsSync(exe) ? exe : "",
    legacyFile: isDefault ? require("./toolchain-pack.cjs").findPythonExe(base) || "" : "",
    embedFile,
    embedExists: Boolean(embedFile && fs.existsSync(embedFile)),
  });
  if (
    present.action === "venv-ready" ||
    present.action === "legacy" ||
    present.action === "embed"
  ) {
    // An installed standalone runtime is checked against its official source once per run (the resolver caches per run
    // id) and replaced when older; reuse, offline or an answer that cannot be read leave it as it is, with a notice.
    if (WIN && fridayPaths.hasRoot() && present.action !== "embed") {
      try {
        standaloneChecked ||= require("./python-bootstrap.cjs").refreshStandalone({
          root: fridayPaths.root(),
          runtimeDir: base,
          log: onLine,
          alsoCheck: [present.exe],
          ...(process.env.FRIDAY_RUN_ID ? { runId: process.env.FRIDAY_RUN_ID } : {}),
          ...standaloneHands(base),
        });
        const checked = await standaloneChecked;
        if (checked?.notice) onLine(checked.notice);
      } catch (error) {
        onLine(`Python runtime not re-checked (${String(error?.message || error).slice(0, 80)})`);
      }
    }
    return { exe: present.exe, prefix: present.prefix };
  }

  if (isDefault) {
    const resourcesRoots = runtimeLayout.resourceRoots({
      resourcesPath: process.resourcesPath,
      devRoot: path.join(__dirname, ".."),
      execPath: process.execPath,
      portableDir: process.env.PORTABLE_EXECUTABLE_DIR || "",
    });
    if (runtimeLayout.findPack("python-embed", resourcesRoots)) {
      const bundled = require("./bundled-runtime.cjs");
      const landed = bundled.materialise({
        resourcesRoots,
        runtimeRoot: base,
        ids: ["python-embed", "get-pip"],
        prove: process.platform === "win32",
      });
      const row = landed.tools && landed.tools["python-embed"];
      const file = row && row.file;
      if (process.platform === "win32" && row && row.proved && file && fs.existsSync(file)) {
        onLine(`using the bundled Python at ${file}`);
        return { exe: file, prefix: [] };
      }
      if (landed.log && landed.log.length) onLine(landed.log.join("; "));
    }
  }

  if (WIN && isDefault) {
    try {
      const boot = require("./python-bootstrap.cjs");
      const dataRoot = fridayPaths.hasRoot() ? fridayPaths.root() : "";
      // Latest stable from the official source at run time: reused when current, replaced (with a health check and a
      // rollback) when older, the installed copy kept with a notice when the source cannot be asked.
      const plan = dataRoot
        ? await boot.resolveStandalone({ root: dataRoot, runtimeDir: base })
        : { ok: false, action: "none", spec: null, notice: null };
      if (plan.notice) onLine(plan.notice);
      const execute = async (cmd, args) => {
        await run(cmd, args, 10 * 60 * 1000);
      };
      if (plan.spec && (plan.action === "install" || plan.action === "update")) {
        onLine(`Python runtime ${plan.spec.version} · ${plan.action}`);
        const landed = await boot.updateStandalone({
          plan,
          runtimeDir: base,
          root: dataRoot,
          log: onLine,
          ...standaloneHands(base),
        });
        if (landed.notice) onLine(landed.notice);
      }
      const minor = plan.spec?.minor || plan.installed?.minor || "";
      const chain = boot.installChain({
        python: fs.existsSync(boot.interpreterPath(base)),
      });
      onLine(
        chain.ok
          ? "the standalone Python runtime is already in the runtime folder"
          : `standalone Python runtime · ${chain.step}`,
      );
      const stood = await boot.materialise({
        runtimeDir: base,
        platform: "win32",
        minor,
        exists: (file) => fs.existsSync(file),
        onLine,
        run: execute,
      });
      if (stood?.exe && fs.existsSync(stood.exe)) return { exe: stood.exe, prefix: [] };
    } catch (error) {
      const boot = require("./python-bootstrap.cjs");
      onLine(boot.classifyBootstrapError(String(error?.message || error)).line);
    }
  }

  // Find a real interpreter of this series to build the environment from.
  const bases = WIN
    ? [
        { exe: "py", prefix: [`-${series}`] },
        { exe: `python${series}`, prefix: [] },
      ]
    : [{ exe: `python${series}`, prefix: [] }];
  let chosen = null;
  for (const candidate of bases) {
    const out = await run(
      candidate.exe,
      [...candidate.prefix, "-c", "import sys;print('%d.%d' % sys.version_info[:2])"],
      10_000,
    );
    if ((out || "").trim() === series) {
      chosen = candidate;
      break;
    }
  }
  if (!chosen && WIN) {
    onLine(`installing Python ${series} from the official winget package…`);
    await run(
      "winget",
      [
        "install",
        "--id",
        `Python.Python.${series}`,
        "--exact",
        "--silent",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--disable-interactivity",
        "--source",
        "winget",
      ],
      30 * 60 * 1000,
    );
    const out = await run(
      "py",
      [`-${series}`, "-c", "import sys;print('%d.%d' % sys.version_info[:2])"],
      10_000,
    );
    if ((out || "").trim() === series) chosen = { exe: "py", prefix: [`-${series}`] };
  }
  const picked = managedRuntimeChoice({ embedFile, chosen });
  if (picked.action === "embed") {
    onLine(`using the bundled Python at ${picked.exe}`);
    return { exe: picked.exe, prefix: [] };
  }
  if (!chosen) {
    const packApi = require("./toolchain-pack.cjs");
    const pinned = packApi.packById("python-embed");
    const listed = packApi.readManifest();
    const layout = packApi.materialisePython({ root: base, network: false });
    const chain = packApi.installChain({ python: false });
    const cause = packApi.classifyBootstrapError("python was not found");
    const site = packApi.embedPthText().includes("import site");
    const probe = packApi.windowsLongPath(base);
    const staged = packApi.previewBundledStage(listed);
    const resolved = packApi.resolvePackagedTool({
      id: "python-embed",
      entry: "python.exe",
      roots: [base],
    });
    const refresh = packApi.applyPackRefresh(
      { version: pinned?.version, sha256: pinned?.sha256 },
      pinned,
    );
    const drift = packApi.driftRows({});
    const extraction = packApi.planExtraction(pinned, base);
    onLine(
      `Pinned ${pinned?.name || "Python"} ${pinned?.version || ""} is not extracted (${layout.step}, ${chain.step}, ${cause}, ${listed.packs?.length || 0} packs, site ${site ? "on" : "off"}, ${probe}, stage ${staged.errors?.length || 0}, ${resolved ? "found" : "absent"}, ${refresh.action}, drift ${drift.length}, ${extraction.step}). Install it from Install Manager.`,
    );
    return null;
  }

  fs.mkdirSync(base, { recursive: true });
  onLine(`creating a managed Python ${series} runtime at ${envDir}`);
  await run(chosen.exe, [...chosen.prefix, "-m", "venv", envDir], 10 * 60 * 1000);
  if (!fs.existsSync(exe)) return null;
  await run(exe, ["-m", "pip", "install", "--upgrade", "pip"], 10 * 60 * 1000);
  return { exe, prefix: [] };
}

/** What the app measured about this PC (main.cjs hands over `routingHardwareFacts`); null before the first probe. */
let factsProvider = null;
const setFactsProvider = (fn) => {
  factsProvider = typeof fn === "function" ? fn : null;
};
const readFacts = () => {
  try {
    return factsProvider ? factsProvider() : null;
  } catch {
    return null;
  }
};

/**
 * The NVIDIA card as the one PC measurement recorded it (`{ name, driver, computeCap, cudaDriver }`), or null when no
 * facts were handed over or they list no NVIDIA card: the strategies below then ask nvidia-smi as they always did.
 * A record whose probe found no card at all (an empty `gpus` list) is final: `{ none: true }`.
 */
function recordedNvidia() {
  const facts = readFacts();
  if (!facts || !Array.isArray(facts.gpus)) return null;
  const card = facts.gpus.find((g) => g && g.vendor === "nvidia" && g.integrated !== true);
  if (!card) return facts.nvidia?.present === false ? { none: true } : null;
  const cuda = String(facts.cudaDriverVersion ?? facts.nvidia?.cudaDriver ?? "");
  return {
    name: String(card.name || ""),
    driver: String(card.driver || facts.driverVersion || ""),
    computeCap: Number(card.computeCap) > 0 ? Number(card.computeCap) : null,
    cudaDriver: /^\d+(\.\d+)?$/.test(cuda) ? cuda : null,
  };
}

/** CUDA compute capability from the recorded facts, else nvidia-smi (`compute_cap`, driver 510 and newer); null when it cannot say. */
async function readComputeCap(runCmd = run) {
  const known = recordedNvidia();
  if (known?.computeCap) return known.computeCap;
  const text = await runCmd(
    "nvidia-smi",
    ["--query-gpu=compute_cap", "--format=csv,noheader"],
    8000,
  );
  const first =
    String(text || "")
      .split(/\r?\n/)[0]
      ?.trim() || "";
  const cap = /^\d+(?:\.\d+)?$/.test(first) ? Number(first) : null;
  return cap;
}

/** -1, 0 or 1 for two series such as `3.9` and `3.14` (numeric, never alphabetic). */
function compareSeries(a, b) {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length, 2); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The wheel index page of llama-cpp-python for one backend (`cpu`, `cu124`), or "" when it cannot be read. */
async function readLlamaWheelIndex(backend) {
  try {
    const response = await fetch(
      `https://abetlen.github.io/llama-cpp-python/whl/${backend}/llama-cpp-python/`,
      { signal: AbortSignal.timeout(8000) },
    );
    return response.ok ? await response.text() : "";
  } catch {
    return "";
  }
}

/** The tag of the newest Windows wheel an index page lists (`py3-none-win_amd64`, `cp313-cp313-win_amd64`), or "". */
function newestWheelTag(page) {
  let best = null;
  for (const m of String(page).matchAll(
    /llama_cpp_python-(\d+(?:\.\d+)*)[^"<>\s-]*-([a-z0-9]+-[a-z0-9]+-win_amd64)\.whl/g,
  )) {
    const version = m[1];
    const order = best ? engineInstall.comparePep440(version, best.version) : 1;
    if (order > 0 || (order === 0 && m[2].startsWith("py3-"))) best = { version, tag: m[2] };
  }
  return best?.tag || "";
}

/**
 * The start check of a freshly unpacked engine. llama.cpp is the main runner and holds several models at once: a newer
 * build whose own help no longer names that mode does not replace one that is here (the installer keeps that one). A help
 * text that could not be read decides nothing. `deps` is injected by tests.
 */
async function mainRunnerHealth(root, spec, bin, args, deps = llamaRuntime) {
  const started = await deps.healthCheck(bin, args);
  if (!started?.ok || spec?.id !== "llama.cpp" || !deps.installedBuild(root)?.trusted)
    return started;
  const help = await deps.serverHelp(bin);
  return help && !deps.routerCapable(help)
    ? { ok: false, reason: "this build cannot serve several models" }
    : started;
}

/**
 * Whether the llama-cpp-python wheel indexes carry a Windows wheel for the Python in hand, and when they do not, the
 * newest series FRIDAY may take (python-fit, `pythonPrefer`) that every index needed has. Only the newest allowed
 * series can trail the indexes, so an older interpreter is never checked (no network). `{ series: "" }` keeps the
 * interpreter (it has a wheel, or an index cannot be read and pip answers); `{ none: true }` says no allowed series has one.
 * `readIndex` is injected by tests.
 */
async function llamaWheelPlan(version, backends, readIndex = readLlamaWheelIndex) {
  const pack = require("./toolchain-pack.cjs");
  const policy = pack.versionPolicy(undefined, { root: pack.defaultRoot() });
  const own = String(version || "")
    .split(".")
    .slice(0, 2)
    .join(".");
  if (compareSeries(own, pack.pythonSeries(policy)) < 0) return { series: "" };
  const pages = await Promise.all(backends.map((backend) => readIndex(backend)));
  if (pages.some((page) => !page)) return { series: "" };
  const has = (series) => {
    // The project's newer wheels carry one build for every Python 3 (`py3-none-win_amd64`); the older ones name a series.
    const tag = `cp${series.replace(".", "")}`;
    return pages.every(
      (page) =>
        page.includes(`${tag}-${tag}-win_amd64`) || newestWheelTag(page) === "py3-none-win_amd64",
    );
  };
  if (has(own)) return { series: "" };
  const pick = policy.pythonPrefer.find((series) => series !== own && has(series));
  return pick ? { series: pick } : { series: "", none: true };
}

/** llama-cpp-python's own wheel indexes: only the tags the project publishes, so the list read at run time decides. */
const LLAMA_WHEEL_INDEX = {
  base: "https://abetlen.github.io/llama-cpp-python/whl",
  // The project publishes no listing of its own any more (its base address answers 404): these are the pages that hold a
  // Windows wheel, newest first (each read on 2026-12-26; cu126 and cu128 hold none).
  fallbackTags: ["cu132", "cu130", "cu125", "cu124", "cu121"],
  minTag: 121,
  maxProbes: 1,
};

/**
 * The llama-cpp-python wheel index tag for a driver whose CUDA is `level` (12.4): the newest `cuNNN` the project's index
 * lists that the driver covers (the same tag rule as the PyTorch row and the training kit, electron/cuda-tags.cjs), and
 * the pages known to hold a Windows wheel when no listing can be read. `deps.wheelTags` is injected by tests.
 */
async function llamaWheelTag(level, deps = {}) {
  const cuda = Number(level) > 0 ? Number(level).toFixed(1) : "";
  const available =
    deps.wheelTags !== undefined
      ? deps.wheelTags
      : cuda
        ? await cudaTags.fetchIndexTags(`${LLAMA_WHEEL_INDEX.base}/`)
        : null;
  const policy = { ...cudaTags.GPU_TORCH_DEFAULTS, ...LLAMA_WHEEL_INDEX };
  return (
    cudaTags.gpuTagCandidates({ cuda, cap: 0, available, policy })[0] ||
    (Number(level) >= 12.4 ? "cu124" : "cu121")
  );
}

/**
 * The PyTorch (CUDA) row: the wheel index is the newest `cuNNN` index of download.pytorch.org that this PC's driver
 * covers and its card has kernels for (electron/cuda-tags.cjs, the rule scripts/setup-training.cjs uses), read from the
 * index listing at run time. With no NVIDIA driver, or no listing and no table row, the row's own `pipIndex` (the oldest
 * supported tag) stays. Unlike the training kit it does not probe the index with uv, so a tag that holds no wheel for
 * this Python fails at pip with its own message. `deps` is injected by tests.
 */
async function pytorchCudaStrategy(deps = {}) {
  const runCmd = deps.run || run;
  const policy = cudaTags.GPU_TORCH_DEFAULTS;
  const known = recordedNvidia();
  let cuda = known?.cudaDriver || null;
  if (!cuda && known?.driver) cuda = cudaTags.cudaFromDriver(known.driver, policy.driverCuda);
  if (!cuda && !known?.none) {
    const smi = await runCmd("nvidia-smi", [], 8000);
    const driver = String(
      (await runCmd("nvidia-smi", ["--query-gpu=driver_version", "--format=csv,noheader"], 8000)) ||
        "",
    )
      .split(/\r?\n/)[0]
      .trim();
    cuda = cudaTags.parseDriverCuda(smi) || cudaTags.cudaFromDriver(driver, policy.driverCuda);
  }
  if (!cuda)
    return { ok: true, note: "no NVIDIA driver was found - using the default PyTorch CUDA index" };
  const cap = await readComputeCap(runCmd);
  const available =
    deps.cudaTags !== undefined ? deps.cudaTags : await cudaTags.fetchCudaTags(policy);
  const tag = cudaTags.gpuTagCandidates({ cuda, cap, available, policy })[0];
  if (!tag)
    return { ok: true, note: `no PyTorch CUDA index fits CUDA ${cuda} - using the default index` };
  return {
    ok: true,
    pipIndex: `${policy.indexBase}/${tag}`,
    note: `NVIDIA driver with CUDA ${cuda} - using the PyTorch ${tag} index`,
  };
}

/**
 * llama-cpp-python compatibility. A blind `pip install` fails on a Python
 * version with no published wheel and, worse, a CPU wheel silently pretends to
 * be CUDA support. Decide the strategy from the real machine first: the same
 * facts the llama.cpp zip uses (`llama-runtime.cjs backendChain`: an NVIDIA card
 * with a CUDA 12 driver, compute capability 7.5 or newer and 4 GB free), and the
 * CPU wheel otherwise, with the reason said. The wheel index has CUDA and CPU
 * builds only, so a Vulkan step reads as CPU here. `deps` is injected by tests.
 */
async function llamaCppStrategy(deps = {}) {
  const runCmd = deps.run || run;
  const findPython = deps.resolvePython || resolvePython;
  const ensureManaged = deps.ensureManagedPython || ensureManagedPython;
  const python = await findPython(path.join(__dirname, ".."));
  if (!python) {
    return { ok: false, reason: "FRIDAY's managed Python runtime was not found — run Setup first" };
  }
  const raw = await runCmd(
    python.exe,
    [...python.prefix, "-c", "import sys;print('%d.%d' % sys.version_info[:2])"],
    8000,
  );
  const version = (raw || "").trim();
  const minor = Number(version.split(".")[1] || 0);
  if (!version.startsWith("3.") || minor < 9) {
    return {
      ok: false,
      reason: `Python ${version || "unknown"} is not supported by llama-cpp-python`,
    };
  }
  const known = recordedNvidia();
  const smi = known
    ? ""
    : await runCmd(
        "nvidia-smi",
        ["--query-gpu=name,driver_version", "--format=csv,noheader"],
        8000,
      );
  const gpuName = known ? known.name || "" : smi && smi.trim() ? smi.split(/\r?\n/)[0].trim() : "";
  const computeCap = gpuName ? await readComputeCap(runCmd) : null;
  const facts = deps.facts !== undefined ? deps.facts : readFacts();
  const { chain, skipped } = llamaRuntime.backendChain(facts, {
    computeCap,
    cudaFloor: llamaRuntime.MIN_COMPUTE_CAP,
    // the wheel index has a cu121 build for a CUDA 12.0 to 12.3 driver: the llama.cpp release floor (12.4) is not this one's
    cudaBuildMin: null,
  });
  // Without facts (a script, a first run before the probe) the old rule holds, with the compute-capability guard:
  // any NVIDIA card nvidia-smi can read gets the CUDA 12 wheel unless it is known to be too old.
  const wantsCuda = facts
    ? chain.some((entry) => entry.backend === "cuda")
    : Boolean(gpuName) && (computeCap === null || computeCap >= llamaRuntime.MIN_COMPUTE_CAP);
  const level = wantsCuda
    ? Number(chain.find((entry) => entry.backend === "cuda")?.driverCuda) || 12.4
    : 0;
  const wheel = wantsCuda ? await llamaWheelTag(level, deps) : "cu121";
  // The wheel index decides the series: when it has no wheel for this Python (the newest series trails it), build/reuse
  // FRIDAY's own virtual environment of the newest allowed series it does have, instead of stopping at a manual step.
  const wheelPlan = await (deps.llamaWheelPlan || llamaWheelPlan)(
    version,
    wantsCuda ? ["cpu", wheel] : ["cpu"],
  );
  let managed = null;
  if (wheelPlan.series) {
    managed = await ensureManaged(wheelPlan.series);
    if (!managed) {
      return {
        ok: false,
        reason:
          `no llama-cpp-python wheel is published for Python ${version} yet, and a managed ` +
          `Python ${wheelPlan.series} runtime could not be created — install Python ${wheelPlan.series} and retry.`,
      };
    }
  } else if (wheelPlan.none) {
    return {
      ok: false,
      reason: `no llama-cpp-python wheel is published for Python ${version} or any other series FRIDAY may take yet`,
    };
  }
  const inManaged = managed
    ? ` in FRIDAY's managed Python ${wheelPlan.series} runtime (${managed.exe})`
    : "";
  if (wantsCuda) {
    return {
      ok: true,
      ...(managed ? { python: managed } : {}),
      backend: "cuda",
      fallback: "cpu",
      extraIndex: `https://abetlen.github.io/llama-cpp-python/whl/${wheel}`,
      note:
        `NVIDIA GPU detected (${gpuName || "from the hardware facts"}) — using the CUDA wheel index (${wheel})` +
        inManaged,
      verify: "import llama_cpp;print(llama_cpp.__version__)",
    };
  }
  const why = skipped.find((s) => s.backend === "cuda")?.reason;
  return {
    ok: true,
    ...(managed ? { python: managed } : {}),
    backend: "cpu",
    note:
      (gpuName && why
        ? `NVIDIA GPU found, but ${why} — installing the CPU build (CUDA will NOT be available)`
        : "no NVIDIA GPU detected — installing the CPU build (CUDA will NOT be available)") +
      inManaged,
    verify: "import llama_cpp;print(llama_cpp.__version__)",
  };
}

/**
 * WinGet health. A broken WinGet source returns package-style failures
 * (0x8A150049, 0x8A15002B) that have nothing to do with the package, so the
 * install manager must not blame the package for them.
 */
const WINGET_SOURCE_CODES = new Map([
  [0x8a150049, "WinGet source agreements were not accepted"],
  // 0x8a15002b is "no newer version" (WINGET_NO_UPGRADE below), a normal answer, not a source fault:
  // listing it here sent a healthy winget through a source reset and a wrong "unavailable" message.
  [0x8a150044, "the WinGet source could not be updated"],
]);

function wingetSourceFailure(code) {
  if (code === null || code === undefined) return null;
  const unsigned = code < 0 ? code >>> 0 : code;
  return WINGET_SOURCE_CODES.get(unsigned) || null;
}

/** The package that carries winget on Windows 11 (config/agent-toolkit.json, wingetRepair). */
const WINGET_PACKAGE_FAMILY = "Microsoft.DesktopAppInstaller_8wekyb3d8bbwe";
const wingetRepairState = { tried: false };

/**
 * Whether winget answers. When it is not on PATH (a fresh PC where App Installer is not registered for this user) the
 * package is registered again once per run (Add-AppxPackage -RegisterByFamilyName, per user, no administrator rights)
 * and the source is updated, before a row gives up on winget; the setup script does the same in Repair-Winget.
 * `deps` (win, which, run, state) lets a test answer instead of the PC.
 */
async function wingetHealth(deps = {}) {
  if (!(deps.win ?? WIN)) return { available: false, reason: "WinGet is Windows-only" };
  const find = deps.which || which;
  const exec = deps.run || run;
  const state = deps.state || wingetRepairState;
  let bin = await find("winget");
  let repaired = false;
  if (!bin && !state.tried) {
    state.tried = true;
    await exec(
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `Add-AppxPackage -RegisterByFamilyName -MainPackage ${WINGET_PACKAGE_FAMILY}`,
      ],
      60_000,
    );
    bin = await find("winget");
    if (bin) {
      await exec("winget", ["source", "update", "--disable-interactivity"], 120_000);
      repaired = true;
    }
  }
  if (!bin) {
    return {
      available: false,
      reason:
        "WinGet (App Installer) is not installed and registering the package for this user did not help — install “App Installer” from the Microsoft Store",
    };
  }
  const version = await exec("winget", ["--version"], 8000);
  const sources = await exec("winget", ["source", "list", "--disable-interactivity"], 15_000);
  if (!sources || !/winget/i.test(sources)) {
    return {
      available: false,
      version: semver(version),
      reason:
        "the WinGet package source is unavailable — run `winget source reset --force` in an administrator terminal",
    };
  }
  return { available: true, version: semver(version), ...(repaired ? { repaired: true } : {}) };
}

/* --------------------------------------------------------- engine rows */
/**
 * Detection for the rows that install through electron/engine-install.cjs. A zip engine is found in
 * `<root>/runtime/engines/<name>/<tag>-<variant>` (its marker says which build), llama.cpp also in the
 * older places (`runtime/llama.cpp`, PATH); a wheel bundle is found in the Python environment.
 */
function engineDetector(id, { pathFallback = false } = {}) {
  return async ({ root } = {}) => {
    const spec = engineInstall.ENGINES[id];
    const found = engineInstall.detectEngine(root, spec);
    if (found.installed) {
      return {
        installed: true,
        version: found.version,
        path: found.path,
        status: "Ready",
        ...(found.backend ? { note: `${found.backend} build` } : {}),
      };
    }
    if (!pathFallback) return { installed: false, status: "Missing" };
    const tool = TOOL_BY_ID.get(id);
    const legacy =
      tool?.archiveBin && root ? require("./managed-install.cjs").installedBin(root, tool) : null;
    if (legacy)
      return { installed: true, version: legacy.version, path: legacy.bin, status: "Ready" };
    const bin = await which(spec.binNames[0].replace(/\.exe$/i, ""));
    if (!bin) return { installed: false, status: "Missing" };
    const out = await run(bin, spec.healthArgs, 8000);
    return { installed: true, version: semver(out), path: bin, status: out ? "Ready" : "Error" };
  };
}

/**
 * FRIDAY Core counts as installed when the variant that fits this PC and the recall weights are all on disk at their
 * pinned size (the SHA-256 is the Verify pass's job, not this probe's).
 */
async function detectFridayCore({ root } = {}) {
  if (!root) return { installed: false, status: "Missing" };
  let state = null;
  try {
    state = require("./installer-catalog.cjs").coreStateOf(root, {
      ramGb: os.totalmem() / 2 ** 30,
    });
  } catch {
    state = null;
  }
  const whole =
    Boolean(state) &&
    state.parts.length > 0 &&
    state.parts.every(
      (part) => part.total > 0 && part.present === part.total && part.unpinned === 0,
    );
  return whole
    ? { installed: true, status: "Ready", path: path.join(root, "models", "friday-core") }
    : { installed: false, status: "Missing" };
}

/** The CUDA runtime pair counts as installed only when both wheels are in the environment. */
async function detectCudaLibs() {
  const freeze = await loadPipFreeze(false);
  const cublas = freeze.get("nvidia-cublas-cu12") || null;
  const cudnn = freeze.get("nvidia-cudnn-cu12") || null;
  // pip lists the pair also after the CUDA 13 cuDNN wrote over its files: then it is installed again, not called ready.
  const python = cublas && cudnn ? await resolvePython(path.join(__dirname, "..")) : null;
  const fault = python
    ? engineInstall.cudaPairFault(require("./kernel-deps.cjs").sitePackagesOf(python))
    : "";
  if (fault)
    return {
      installed: false,
      version: cudnn,
      path: null,
      status: "Missing",
      note:
        fault === "two-families"
          ? "the CUDA 13 cuDNN wrote over its files; Install puts the right ones back"
          : "some of its files are damaged or gone; Install puts them back",
    };
  const both = Boolean(cublas && cudnn);
  return {
    installed: both,
    version: cudnn || cublas || null,
    path: both ? "site-packages" : null,
    status: both ? "Ready" : "Missing",
    ...(!both && (cublas || cudnn)
      ? { note: `only ${cublas ? "cuBLAS 12" : "cuDNN 9"} is installed; install the pair` }
      : {}),
  };
}

/** What a pinned wheel bundle writes to disk: the cp312 (or platform-independent) wheel of each part, from its pins. */
function bundleDiskBytes(bundleId) {
  const bundle = engineInstall.PIP_BUNDLES[bundleId];
  return bundle.parts.reduce((sum, part) => {
    const pin = engineInstall.PINNED_WHEELS[part.pin || part.dist];
    const asset = pin.assets.find((a) => /cp312|py3-none/.test(a.name)) || pin.assets[0];
    return sum + (Number(asset?.bytes) || 0);
  }, 0);
}

/** A wheel set counts as installed only when every part is in the environment (the CUDA 13 and CUDA 12 extras). */
function detectWheelSet(dists, label, versionDist) {
  return async () => {
    const freeze = await loadPipFreeze(false);
    const have = dists.filter((d) => freeze.get(d));
    const all = have.length === dists.length;
    return {
      installed: all,
      version: freeze.get(versionDist) || null,
      path: all ? "site-packages" : null,
      status: all ? "Ready" : "Missing",
      ...(!all && have.length
        ? { note: `only ${have.length} of ${dists.length} ${label} wheels are installed` }
        : {}),
    };
  };
}

/**
 * The CUDA 12 ONNX Runtime row is installed only when the feed build the resolver found is the one in the environment: its
 * version is the stored answer of `wheel:onnxruntime-gpu-cu12` and the CUDA 12 libraries it needs are there too (PyPI's
 * CUDA 13 build can carry the same version number). No answer yet means not installed, never a match of two empty versions.
 */
async function detectOrtGpuCu12() {
  const freeze = await loadPipFreeze(false);
  const version = freeze.get("onnxruntime-gpu") || null;
  const resolved = engineInstall.PINNED_WHEELS["onnxruntime-gpu-cu12"].version;
  const ours = Boolean(
    version && resolved && version === resolved && freeze.get("nvidia-cuda-runtime-cu12"),
  );
  return {
    installed: ours,
    version: ours ? version : null,
    path: ours ? "site-packages" : null,
    status: ours ? "Ready" : "Missing",
  };
}

/**
 * The distributions that hold the `onnxruntime` module, best first: a GPU or DirectML build provides the module the CPU
 * row names, so the CPU row reads Ready with either one (the same reading as scripts/doctor-probes.cjs).
 */
const ONNX_MODULE_HOLDERS = Object.freeze([
  Object.freeze({ dist: "onnxruntime-gpu", build: "GPU build" }),
  Object.freeze({ dist: "onnxruntime-directml", build: "DirectML build" }),
  Object.freeze({ dist: "onnxruntime", build: "" }),
]);

/** Which installed distribution holds the `onnxruntime` module (`{ dist, version, build }`), or null. Pure. */
function onnxRuntimeHolder(freeze) {
  for (const holder of ONNX_MODULE_HOLDERS) {
    const version = freeze?.get?.(holder.dist) || null;
    if (version) return { ...holder, version };
  }
  return null;
}

/**
 * The "ONNX Runtime" row: Ready when any build holds the module. With the GPU or DirectML build it says so
 * ("Ready (GPU build)"), so the row never offers the CPU wheel that would replace it.
 */
async function detectOnnxRuntimeModule({ freeze } = {}) {
  const holder = onnxRuntimeHolder(
    freeze && typeof freeze.get === "function" ? freeze : await loadPipFreeze(false),
  );
  if (!holder) return { installed: false, status: "Missing" };
  return {
    installed: true,
    version: holder.version,
    path: "site-packages",
    status: "Ready",
    ...(holder.build
      ? {
          providedBy: holder.dist,
          build: holder.build,
          note: `Ready (${holder.build}): ${holder.dist} ${holder.version} provides onnxruntime`,
        }
      : {}),
  };
}

/* ------------------------------------------------------------------ catalog */
/**
 * `id` matches the package name used by the renderer catalog so the UI can
 * overlay real data on the existing rows without renaming anything.
 * latest: { kind: "npm"|"pypi"|"github", ref } — official registries only.
 */
/** What vLLM's own docs say about Windows: no native build, so no native install is offered or run there. */
const VLLM_WINDOWS_NOTE =
  "vLLM does not run natively on Windows; run it inside WSL 2 or a Linux container (Docker).";

/** The install strategy of vLLM: a Windows PC gets the reason instead of a pip install that cannot work. `deps.platform` is injected by tests. */
async function vllmStrategy(deps = {}) {
  const platform = deps.platform || process.platform;
  return platform === "win32" ? { ok: false, reason: VLLM_WINDOWS_NOTE } : { ok: true };
}

const T = (id, category, opts) => ({ id, category, ...opts });

/** Microsoft keeps DirectML working but moved new feature work to Windows ML (Microsoft Learn, DirectML overview). */
const DIRECTML_NOTICE =
  "DirectML is maintained by Microsoft with no new features; new work goes into Windows ML";
/** The Windows build from which Windows ML downloads the NPU and GPU vendor execution providers (Windows 11 24H2). */
const WINDOWS_ML_EP_BUILD = 26100;

/** A vendor page of config/gpu-driver-floors.json (the one place they are written), or the vendor's home. */
function driverPage(key) {
  try {
    const page = require("./gpu-driver.cjs").loadFloors().vendorPages?.[key];
    if (page) return page;
  } catch {
    /* the file is read again on the next call */
  }
  return (
    { amd: "https://www.amd.com/", intel: "https://www.intel.com/" }[key] ||
    "https://www.intel.com/"
  );
}

/**
 * The display and NPU drivers of this PC (one CIM query, kept 60 s so the three driver rows share it). The scan probes
 * rows in parallel, so the query in flight is shared too: Win32_PnPSignedDriver takes seconds and runs once. A query
 * that gave no answer is null and is not kept, so the next scan asks again.
 */
let pnpDrivers = { at: 0, list: null, pending: null };
function pnpDriverList(deps = {}) {
  if (deps.run) return readPnpDrivers(deps);
  if (pnpDrivers.list && Date.now() - pnpDrivers.at < 60_000)
    return Promise.resolve(pnpDrivers.list);
  if (pnpDrivers.pending) return pnpDrivers.pending;
  const pending = readPnpDrivers(deps).then(
    (list) => {
      pnpDrivers = list
        ? { at: Date.now(), list, pending: null }
        : { ...pnpDrivers, pending: null };
      return list;
    },
    () => {
      pnpDrivers = { ...pnpDrivers, pending: null };
      return null;
    },
  );
  pnpDrivers = { ...pnpDrivers, pending };
  return pending;
}
/** The driver list, or null when the query failed (no output, a timeout, an error text). */
async function readPnpDrivers(deps = {}) {
  const gpuDriver = require("./gpu-driver.cjs");
  const exec = deps.run || run;
  const text = await exec(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      gpuDriver.PNP_DRIVER_SCRIPT,
    ],
    20_000,
  );
  return gpuDriver.pnpAnswered(text) ? gpuDriver.driversFromPnp(text) : null;
}

/**
 * One driver row: installed when this PC has that vendor's device with a driver, with the driver version Windows
 * reports. Off Windows, or with no such device, it is not installed. When the driver query itself failed the row is
 * not called missing: it says the list could not be read (status Error), so a working driver never reads "Missing".
 * deps: { run, platform } for tests.
 */
async function detectDriverRow(vendor, kind, deps = {}) {
  if ((deps.platform || process.platform) !== "win32") return { installed: false };
  const list = await pnpDriverList(deps);
  if (!list)
    return {
      installed: false,
      status: "Error",
      note: "Windows did not answer the driver query; the driver could not be read. Refresh to ask again.",
    };
  const found = require("./gpu-driver.cjs").driverOf(list, vendor, kind);
  if (!found) return { installed: false, status: "Missing" };
  return { installed: true, version: found.version || null, path: found.name || "Windows driver" };
}

/**
 * The AMD HIP SDK (ROCm on Windows): HIP_PATH, else the newest Program Files\AMD\ROCm\<version>, holding bin\hipInfo.exe.
 * The version is the folder's (6.4, 7.1). deps: { env, exists, readdir } for tests.
 */
function detectHipSdk(deps = {}) {
  const env = deps.env || process.env;
  const exists = deps.exists || fs.existsSync;
  const candidates = [];
  if (env.HIP_PATH) candidates.push(String(env.HIP_PATH));
  const programFiles = env.ProgramFiles || env.PROGRAMFILES || "C:\\Program Files";
  candidates.push(
    ...probeCandidates(path.win32.join(programFiles, "AMD", "ROCm", "*"), deps.readdir || null),
  );
  for (const dir of candidates) {
    const bin = path.win32.join(dir.replace(/[\\/]+$/, ""), "bin", "hipInfo.exe");
    if (!exists(bin)) continue;
    const version = /(\d+\.\d+(?:\.\d+)?)[\\/]*$/.exec(dir.replace(/[\\/]+$/, ""))?.[1] || null;
    return { installed: true, version, path: bin };
  }
  return { installed: false, status: "Missing" };
}

/**
 * The winget package id of the Python series FRIDAY takes (winget names each series on its own, Python.Python.3.14):
 * the answer of scripts/python-fit.cjs through the policy of config/toolchain-versions.json, never a typed series.
 */
function pythonWingetId() {
  try {
    const pack = require("./toolchain-pack.cjs");
    return `Python.Python.${pack.versionPolicy(undefined, { root: pack.defaultRoot() }).pythonChosen}`;
  } catch {
    return undefined;
  }
}

/** The Python install manager in the Microsoft Store source of winget (python.org's documented winget road). */
const PYTHON_MANAGER_STORE_ID = "9NQ7512CXL7T";

/**
 * The road for the catalog Python row when winget has no `Python.Python.<series>` package: python.org stops the
 * traditional installer with 3.16 and ships a series through the Python install manager (PEP 773), which installs a
 * per-user runtime with `py install <series>`. The manager itself comes from winget's msstore source; when it is already
 * there winget answers "already installed" and the runtime step runs. Pure: returns `{ label, cmd }`, or null for a
 * series that is not `3.N` or an action it has no step for. Unverified on Windows.
 */
function pythonManagerRoad(series, action = "install") {
  const minor = String(series || "").trim();
  if (!/^3\.\d{1,2}$/.test(minor)) return null;
  const verb = { install: "", update: "--update ", repair: "--force " }[action];
  if (verb === undefined) return null;
  const script =
    `winget install --id ${PYTHON_MANAGER_STORE_ID} --exact --source msstore --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Out-Host; ` +
    `$env:Path = [Environment]::GetEnvironmentVariable('Path','User') + ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + (Join-Path $env:LOCALAPPDATA 'Microsoft\\WindowsApps'); ` +
    `py install ${verb}${minor}; exit $LASTEXITCODE`;
  return {
    label: `Python install manager (py install ${minor})`,
    cmd: ["powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script]],
  };
}

/** The `3.N` series of a `Python.Python.3.N` winget id, or "". Pure. */
function pythonSeriesOfWingetId(id) {
  return /^Python\.Python\.(3\.\d{1,2})$/.exec(String(id || ""))?.[1] || "";
}

/**
 * The Python series of FRIDAY's managed runtime: the python-fit answer through the policy (toolchain-pack `pythonSeries`),
 * the same minor the build packed in the python-embed pack and the installer asks winget for.
 */
function managedPythonSeries() {
  const pack = require("./toolchain-pack.cjs");
  return pack.pythonSeries(pack.versionPolicy(undefined, { root: pack.defaultRoot() }));
}

/** The `py -3.x` series the Hugging Face runner may be built from, newest first: `pythonPrefer` cut at the python-fit answer. */
function hfRunnerMinors() {
  const pack = require("./toolchain-pack.cjs");
  return pack.versionPolicy(undefined, { root: pack.defaultRoot() }).pythonPrefer.map(String);
}

/**
 * The command that builds an environment with PyTorch of its own (the Hugging Face runner's, the voice designer's): an interpreter of an allowed series (newest first,
 * `hfRunnerMinors`) when one exists, otherwise the interpreter FRIDAY already resolved. An NVIDIA
 * GPU selects the CUDA build of PyTorch that its driver runs (`pytorchCudaStrategy`).
 */
async function hfRunnerInstallCommand(root, installArgs = hfRunner.installArgs) {
  if (!root) return null;
  let base = null;
  // FRIDAY's own Python of an allowed series first: it moves with her folder and no uninstall on the PC takes it away.
  for (const own of require("./python-places.cjs").ownBases(path.join(root, "runtime"))) {
    const said = String(
      (await run(own.exe, ["-c", "import sys;print('%d.%d' % sys.version_info[:2])"], 15_000)) ||
        "",
    );
    if (hfRunnerMinors().includes(said.trim())) {
      base = { exe: own.exe, prefix: [] };
      break;
    }
  }
  if (!base && WIN) {
    for (const minor of hfRunnerMinors()) {
      const ok = await run("py", [`-${minor}`, "-c", "print(1)"], 8000);
      if (ok && String(ok).trim() === "1") {
        base = { exe: "py", prefix: [`-${minor}`] };
        break;
      }
    }
  }
  if (!base) {
    const found = await resolvePython(path.join(__dirname, ".."));
    if (found) base = { exe: found.exe, prefix: found.prefix || [] };
  }
  if (!base) return null;
  const known = recordedNvidia();
  const gpu = known ? !known.none : await run("nvidia-smi", ["-L"], 6000);
  // The same choice as the PyTorch row and the training kits: the newest index this driver and this card can use.
  const chosen = gpu ? await pytorchCudaStrategy().catch(() => null) : null;
  return [base.exe, [...base.prefix, ...installArgs(root, chosen?.pipIndex || "")]];
}

/** The Chromium revision a Playwright package expects (its driver's browsers.json), or "" when it cannot be read. */
async function playwrightWantedRevision() {
  const python = await resolvePython(path.join(__dirname, ".."));
  if (!python) return "";
  const code =
    "import json,os,playwright;" +
    "p=os.path.join(os.path.dirname(playwright.__file__),'driver','package','browsers.json');" +
    "print(next(b['revision'] for b in json.load(open(p))['browsers'] if b['name']=='chromium'))";
  const out = await run(python.exe, [...python.prefix, "-c", code], 15_000);
  return /^\d+$/.test(String(out || "").trim()) ? String(out).trim() : "";
}

/**
 * Playwright's Chromium, measured against the package that drives it. The version is the installed `playwright`
 * package version (the scheme PyPI's newest uses, so the two compare); the cache folder counts only when it holds the
 * Chromium revision that package expects (browsers.json). A package with no matching browser is "Missing", so setup
 * fetches the revision it needs; revisions are compared as numbers (chromium-999 is older than chromium-1200).
 * `deps` lets a test answer instead of the PC: { env, platform, home, readdir, pipVersions, wantedRevision }.
 */
async function detectPlaywrightBrowsers(deps = {}) {
  const env = deps.env || process.env;
  const win = deps.platform ? deps.platform === "win32" : WIN;
  const home = deps.home || os.homedir();
  const readdir = deps.readdir || ((dir) => fs.readdirSync(dir));
  const root = deps.root ?? (deps.env ? "" : fridayPaths.hasRoot() ? fridayPaths.root() : "");
  const bases = [
    env.PLAYWRIGHT_BROWSERS_PATH,
    root ? path.join(root, "runtime", "browsers") : "",
    win
      ? path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "ms-playwright")
      : path.join(home, ".cache", "ms-playwright"),
  ].filter((dir) => dir && dir !== "0");
  let best = null;
  for (const base of bases) {
    try {
      for (const name of readdir(base)) {
        const m = /^chromium-(\d+)$/.exec(name);
        if (m && (!best || Number(m[1]) > best.revision))
          best = { revision: Number(m[1]), dir: path.join(base, name), base };
      }
    } catch {
      /* no cache here */
    }
  }
  if (!best) return { installed: false, status: "Missing" };
  let version = "";
  let wanted = "";
  try {
    const versions = deps.pipVersions ? await deps.pipVersions() : await loadPipFreeze();
    version = String(versions.get("playwright") || "");
    wanted = deps.wantedRevision
      ? await deps.wantedRevision()
      : version
        ? await playwrightWantedRevision()
        : "";
  } catch {
    version = "";
  }
  if (!version) {
    // Browsers with no package to drive them: not usable from FRIDAY's Python, so the install brings both.
    return { installed: false, status: "Missing", note: "the playwright package is not installed" };
  }
  if (wanted) {
    const have = bases.some((base) => {
      try {
        return readdir(base).includes(`chromium-${wanted}`);
      } catch {
        return false;
      }
    });
    if (!have)
      return {
        installed: false,
        status: "Missing",
        note: `playwright ${version} needs Chromium build ${wanted}, which is not in the cache`,
      };
  }
  return { installed: true, version, path: best.dir, status: "Ready" };
}

const TOOLS = [
  // --- languages & runtimes -------------------------------------------------
  T("Node.js LTS", "Languages & Runtimes", {
    cmd: "node",
    args: ["-v"],
    winget: "OpenJS.NodeJS.LTS",
    url: "https://nodejs.org/",
    source: "nodejs.org",
    required: true,
    // A machine-wide MSI: winget upgrade is an uninstall of the old MSI followed by an install of the new one (two
    // transactions), and a failure between them leaves the PC with no Node.js. Update goes through the official MSI
    // (the vendor feed: SHA-256 and signature checked, one Windows Installer upgrade), and the job re-detects Node.js
    // afterwards and installs it again when it is gone (see ensureStillInstalled).
    machineWide: true,
    noWingetUpgrade: true,
  }),
  T("npm", "Languages & Runtimes", {
    cmd: "npm",
    args: ["-v"],
    url: "https://www.npmjs.com/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "npm" },
    required: true,
    manual: "ships with Node.js",
    // `npm install -g npm@latest` is npm's documented way to update itself.
    npm: "npm",
    noUninstall: true,
  }),
  T("Python", "Languages & Runtimes", {
    cmd: PY,
    args: ["--version"],
    winget: pythonWingetId(),
    url: "https://www.python.org/downloads/",
    source: "python.org",
    required: true,
    machineWide: true,
    // winget has no package for this series (python.org's traditional installer ends with 3.16): the install manager.
    wingetMissingRoad(action) {
      return pythonManagerRoad(pythonSeriesOfWingetId(this.winget), action);
    },
  }),
  T("FRIDAY Python", "Languages & Runtimes", {
    url: "https://github.com/astral-sh/python-build-standalone",
    source: "github.com/astral-sh",
    archiveBin: "python/python.exe",
    manual:
      "Relocatable CPython (the newest of the preferred minors), PSF-2.0, from the official release. WinGet is the later path.",
  }),
  T("FRIDAY Python embed", "Languages & Runtimes", {
    url: "https://www.python.org/downloads/",
    source: "python.org",
    archiveBin: "python.exe",
    embedPth: true,
    manual:
      "Embeddable CPython (the newest of the preferred minors). PSF-2.0. The voice runtime stays install_only.",
  }),
  T("FRIDAY pip bootstrap", "Languages & Runtimes", {
    url: "https://pip.pypa.io/",
    source: "pypa.io",
    archiveBin: "get-pip.py",
    storeOnly: true,
    manual: "get-pip.py from the pypa repository, the newest commit, hashed on first sight. MIT.",
  }),
  T("FRIDAY Node", "Languages & Runtimes", {
    url: "https://nodejs.org/",
    source: "nodejs.org",
    archiveBin: "node-v*-win-x64/node.exe",
    manual:
      "Portable Node.js zip of the newest LTS of the line config/toolchain-versions.json names. MIT. Checked against nodejs.org SHASUMS256.txt.",
  }),
  T("whisper.cpp", "Voice", {
    url: "https://github.com/ggml-org/whisper.cpp",
    source: "github.com/ggml-org",
    archiveBin: "Release/whisper-cli.exe",
    manual:
      "whisper.cpp Windows zip of the newest release. MIT. Checked against the release digest.",
  }),
  T("ggml-base", "Voice", {
    url: "https://huggingface.co/ggerganov/whisper.cpp",
    source: "huggingface.co",
    archiveBin: "ggml-base.bin",
    storeOnly: true,
    manual:
      "ggml base weights. MIT. Size and hash read from the Hugging Face file id at install time.",
  }),
  T("ggml-tiny", "Voice", {
    url: "https://huggingface.co/ggerganov/whisper.cpp",
    source: "huggingface.co",
    archiveBin: "ggml-tiny.bin",
    storeOnly: true,
    manual: "ggml tiny weights. MIT. On demand.",
  }),
  T("MinGit", "Developer Tools", {
    url: "https://git-scm.com/",
    source: "git-scm.com",
    archiveBin: "cmd/git.exe",
    manual:
      "MinGit, the newest release. GPL-2.0. Separate process. Checked against the release digest.",
  }),
  T("Noto Sans Devanagari", "File Support", {
    url: "https://github.com/notofonts/devanagari",
    source: "github.com/notofonts/devanagari",
    postInstall: "font-copy",
    detect: async () => userFontPresent(),
    manual:
      "Noto Sans Devanagari v2.006 (OFL-1.1), copied for this Windows user only, and only when Windows has no Nirmala UI. The vendor publishes no checksum: the address, size and SHA-256 are FRIDAY's own SHA-256 pin from the toolkit record.",
  }),
  T("Temurin JDK zip", "Languages & Runtimes", {
    url: "https://adoptium.net/",
    source: "adoptium.net",
    archiveBin: "jdk-*/bin/java.exe",
    manual:
      "Temurin LTS portable zip, installed on demand from the Install Manager (the default row, OpenJDK (Temurin), installs the current LTS through winget; a newer one already on the PC is kept). GPL-2.0 with the classpath exception. Checksum from Adoptium.",
  }),
  T("FRIDAY GitHub CLI", "Developer Tools", {
    url: "https://cli.github.com/",
    source: "cli.github.com",
    archiveBin: "bin/gh.exe",
    manual:
      "GitHub CLI, the newest release. MIT. Checked against the checksum file of the release.",
  }),
  T("w64devkit", "Developer Tools", {
    url: "https://github.com/skeeto/w64devkit",
    source: "github.com/skeeto/w64devkit",
    archiveBin: "w64devkit-x64-{version}.7z.exe",
    storeOnly: true,
    manual: "w64devkit, the newest release. The kit contains GCC (GPL-3.0). Stored, not executed.",
  }),
  T("pip", "Python AI Libraries", {
    cmd: PY,
    args: ["-m", "pip", "--version"],
    url: "https://pip.pypa.io/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "pip" },
    pip: "pip",
    required: true,
  }),
  T("Bun", "Languages & Runtimes", {
    cmd: "bun",
    args: ["-v"],
    winget: "Oven-sh.Bun",
    // The release feed (github.com/oven-sh/bun) and the npm package the same project publishes.
    sources: [
      { kind: "feed", id: "Bun" },
      { kind: "npm", pkg: "bun" },
    ],
    url: "https://bun.sh/",
    source: "bun.sh",
  }),
  T("pnpm", "Languages & Runtimes", {
    cmd: "pnpm",
    args: ["-v"],
    npm: "pnpm",
    url: "https://pnpm.io/",
    source: "pnpm.io",
    latest: { kind: "npm", ref: "pnpm" },
  }),
  T("Yarn", "Languages & Runtimes", {
    cmd: "yarn",
    args: ["-v"],
    npm: "yarn",
    url: "https://yarnpkg.com/",
    source: "yarnpkg.com",
    latest: { kind: "npm", ref: "yarn" },
  }),
  T("Rust", "Languages & Runtimes", {
    cmd: "rustc",
    args: ["--version"],
    winget: "Rustlang.Rustup",
    // winget installs rustup, which has no compiler until a toolchain is added. Rust counts as
    // installed only when rustc runs, and the install adds the stable toolchain.
    requireCommand: true,
    postInstall: "rustup-stable",
    // The official rustup-init (SHA-256 from rust-lang.org) installs per user with -y and needs
    // no administrator rights and no prompt, so it goes before winget, which may only drop the
    // launcher and Chocolatey, which needs administrator rights.
    vendorFirst: true,
    fallbackBins: [
      path.join(process.env.CARGO_HOME || path.join(os.homedir(), ".cargo"), "bin", "rustc.exe"),
      path.join(os.homedir(), ".cargo", "bin", "rustc.exe"),
    ],
    url: "https://www.rust-lang.org/tools/install",
    source: "rust-lang.org",
  }),
  T("Go", "Languages & Runtimes", {
    cmd: "go",
    args: ["version"],
    winget: "GoLang.Go",
    url: "https://go.dev/dl/",
    source: "go.dev",
  }),
  T("OpenJDK (Temurin)", "Languages & Runtimes", {
    cmd: "java",
    args: ["-version"],
    winget: "EclipseAdoptium.Temurin.25.JDK",
    url: "https://adoptium.net/",
    source: "adoptium.net",
  }),
  T("Gradle", "Languages & Runtimes", {
    cmd: "gradle",
    args: ["-v"],
    url: "https://gradle.org/install/",
    source: "gradle.org",
    // The official binary distribution of the newest release, checked against the SHA-256 Gradle publishes beside it.
    pinRow: "Gradle",
    archiveBin: "gradle-*/bin/gradle.bat",
    manual:
      "Gradle, the newest release. Apache-2.0. Needs a JDK. Checksum from services.gradle.org.",
  }),
  T(".NET SDK", "Languages & Runtimes", {
    cmd: "dotnet",
    args: ["--version"],
    winget: "Microsoft.DotNet.SDK.10",
    url: "https://dotnet.microsoft.com/download",
    source: "microsoft.com",
  }),
  T("CMake", "Developer Tools", {
    cmd: "cmake",
    args: ["--version"],
    winget: "Kitware.CMake",
    url: "https://cmake.org/download/",
    source: "cmake.org",
    latest: { kind: "github", ref: "Kitware/CMake" },
  }),
  T("Ninja", "Developer Tools", {
    cmd: "ninja",
    args: ["--version"],
    winget: "Ninja-build.Ninja",
    url: "https://ninja-build.org/",
    source: "ninja-build.org",
    latest: { kind: "github", ref: "ninja-build/ninja" },
  }),
  T("LLVM / Clang", "Developer Tools", {
    cmd: "clang",
    args: ["--version"],
    winget: "LLVM.LLVM",
    url: "https://releases.llvm.org/",
    source: "llvm.org",
  }),
  T("MSYS2", "Developer Tools", {
    cmd: "gcc",
    // What gcc answers is the compiler's version, not MSYS2's (a date): against the newest MSYS2 it always read as old.
    noVersionProbe: true,
    winget: "MSYS2.MSYS2",
    url: "https://www.msys2.org/",
    source: "msys2.org",
  }),
  T("VS Build Tools", "Developer Tools", {
    cmd: "cl",
    args: [],
    winget: "Microsoft.VisualStudio.BuildTools",
    // The Visual Studio installer always needs an elevated process.
    elevate: true,
    noVersionProbe: true,
    // vswhere.exe (the installer ships it) names the installed version; electron/windows-versions.cjs.
    versionProbe: "vs-build-tools",
    wingetArgs: [
      "--override",
      "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended",
    ],
    url: "https://visualstudio.microsoft.com/downloads/",
    source: "microsoft.com",
  }),
  T("VC++ Redistributable", "Developer Tools", {
    // Detected by the runtime DLL Windows installs into System32.
    file: WIN
      ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "vcruntime140.dll")
      : null,
    // The file version of that DLL (PowerShell) or the runtime's registry value; electron/windows-versions.cjs.
    versionProbe: "vc-runtime",
    winget: "Microsoft.VCRedist.2015+.x64",
    elevate: true,
    url: "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist",
    source: "microsoft.com",
  }),

  // --- vcs / shells ---------------------------------------------------------
  T("Git", "Developer Tools", {
    cmd: "git",
    args: ["--version"],
    winget: "Git.Git",
    url: "https://git-scm.com/downloads",
    source: "git-scm.com",
    required: true,
    machineWide: true,
  }),
  T("Git LFS", "Developer Tools", {
    cmd: "git-lfs",
    args: ["--version"],
    winget: "GitHub.GitLFS",
    url: "https://git-lfs.com/",
    source: "git-lfs.com",
    latest: { kind: "github", ref: "git-lfs/git-lfs" },
  }),
  T("GitHub CLI", "Developer Tools", {
    cmd: "gh",
    args: ["--version"],
    winget: "GitHub.cli",
    url: "https://cli.github.com/",
    source: "cli.github.com",
    latest: { kind: "github", ref: "cli/cli" },
  }),
  T("PowerShell 7", "Automation", {
    cmd: "pwsh",
    args: ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"],
    winget: "Microsoft.PowerShell",
    url: "https://github.com/PowerShell/PowerShell",
    source: "microsoft.com",
    latest: { kind: "github", ref: "PowerShell/PowerShell" },
    machineWide: true,
  }),
  T("Windows Terminal", "Developer Tools", {
    // `wt --version` is a GUI app alias: running it pops a native modal dialog
    // that steals focus from FRIDAY. Presence-only detection instead.
    cmd: "wt",
    noVersionProbe: true,
    // The MSIX package version (Get-AppxPackage), read without running the alias.
    versionProbe: "windows-terminal",
    winget: "Microsoft.WindowsTerminal",
    url: "https://aka.ms/terminal",
    source: "microsoft.com",
  }),
  T("Visual Studio Code", "Developer Tools", {
    cmd: "code",
    args: ["--version"],
    winget: "Microsoft.VisualStudioCode",
    url: "https://code.visualstudio.com/",
    source: "code.visualstudio.com",
  }),

  // --- AI runtimes ----------------------------------------------------------
  T("llama.cpp", "AI Runtimes", {
    cmd: "llama-server",
    args: ["--version"],
    winget: "ggml.llamacpp",
    url: "https://github.com/ggml-org/llama.cpp",
    source: "github.com/ggml-org",
    latest: { kind: "github", ref: "ggml-org/llama.cpp" },
    // The newest b-tag release is resolved from config/local-runners.json (`resolveRunner("llamacpp")`), never retyped here.
    pinRunner: "llamacpp",
    archiveBin: "llama-server.exe",
    manual:
      "FRIDAY's main runner: it serves the local chat models. Windows build chosen by this PC (CUDA 13.5 or 12.4, Vulkan or CPU; ROCm, SYCL and OpenVINO optional) from the newest official release, SHA-256 from the release; the CPU zip of that release is the last source. MIT.",
    // Installs through electron/engine-install.cjs: the build follows the measured facts and falls back one step
    // (CUDA, Vulkan, CPU) when it does not start.
    engine: "llama.cpp",
    detect: engineDetector("llama.cpp", { pathFallback: true }),
    requirements: { diskBytes: 25_000_000 },
  }),
  T("Ollama", "AI Runtimes", {
    cmd: "ollama",
    args: ["--version"],
    winget: "Ollama.Ollama",
    url: "https://ollama.com/download",
    source: "ollama.com",
    latest: { kind: "github", ref: "ollama/ollama" },
    service: "http://127.0.0.1:11434/api/tags",
    // The client version, not a still-running older daemon's: right after an
    // update the daemon line is stale until it restarts and would keep the row
    // on "Update available".
    versionPattern: /client version is\s+v?(\d+(?:\.\d+)+)/i,
    // A per-user install is not always on this process's PATH yet.
    fallbackBins: WIN
      ? [
          process.env.LOCALAPPDATA &&
            path.join(process.env.LOCALAPPDATA, "Programs", "Ollama", "ollama.exe"),
          process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Ollama", "ollama.exe"),
        ].filter(Boolean)
      : [],
    // The newest official release (config/local-runners.json, sha256 from the
    // release itself), downloaded in parallel ranges before winget is tried.
    release: "ollama",
    installerArgs: ["/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES"],
    installerMirrors: ["https://ollama.com/download/OllamaSetup.exe"],
    startAfter: ["ollama", ["serve"]],
  }),
  T("friday-runtime-llm", "AI Runtimes", {
    // Where it lives (the install index reads this): FRIDAY's own engine folder under the FRIDAY folder.
    home: "friday-root",
    cmd: "friday-runtime-llm",
    args: ["--version"],
    url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
    source: "github.com/devendrarj25",
    manual:
      "FRIDAY's own build of the llama.cpp server for this PC. Sources in order: the release asset (only once its SHA-256 is recorded), a local build in runtime/own-build/friday-runtime-llm, then the official llama.cpp, which stays installed as the fallback and runs when this build does not.",
    // Installs through electron/engine-install.cjs `installOwnEngine`; it is used only when it is the same tag as the
    // official engine and starts, otherwise the official engine keeps running.
    engine: "friday-runtime-llm",
    detect: engineDetector("friday-runtime-llm"),
    requirements: { diskBytes: 25_000_000, recommended: false },
  }),
  T("friday-core", "AI Runtimes", {
    home: "friday-root",
    url: "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT",
    source: "github.com/devendrarj25",
    manual:
      "FRIDAY Core chat weights for this PC's memory, the recall weights and bge-m3 (Ollama), fetched and size-checked by scripts/prefetch-models.cjs --core. Optional: FRIDAY Core stays off until the owner's A/B gate turns it on.",
    // Install, update and repair run the Core job in process (`runCoreJob`); files of the pinned size are not fetched
    // again, and a failure is a Failed row that names the repair command.
    coreJob: true,
    noUninstall: true,
    detect: detectFridayCore,
    requirements: { diskBytes: 6_000_000_000, recommended: false },
  }),

  T("LM Studio", "AI Runtimes", {
    cmd: "lms",
    args: ["version"],
    winget: "ElementLabs.LMStudio",
    url: "https://lmstudio.ai/",
    source: "lmstudio.ai",
    // The desktop app registers `lms` only after its first launch, so a fresh
    // winget install is verified through the winget package list instead.
    noVersionProbe: false,
  }),
  T("LocalAI", "AI Runtimes", {
    cmd: "local-ai",
    args: ["--help"],
    url: "https://localai.io/docs/getting-started/",
    source: "localai.io",
    latest: { kind: "github", ref: "mudler/LocalAI" },
    service: "http://127.0.0.1:8081/v1/models",
    // Native Windows EXE is not in vendor docs (Docker is). Linux/macOS have
    // `local-ai run`. Never report a fake winget install.
    manual:
      "LocalAI has no native Windows EXE in the vendor docs (Docker or a local-ai binary on PATH). FRIDAY starts `local-ai run --address 127.0.0.1:8081` when that binary exists.",
  }),
  T("Jan", "AI Runtimes", {
    cmd: "jan",
    args: ["help"],
    winget: "Jan.Jan",
    url: "https://jan.ai/",
    source: "jan.ai",
    latest: { kind: "github", ref: "janhq/jan" },
    service: "http://127.0.0.1:1337/v1/models",
  }),
  ...(process.platform === "darwin"
    ? [
        T("MLX-LM", "AI Runtimes", {
          cmd: "mlx_lm.server",
          args: ["--help"],
          pipDist: "mlx-lm",
          pip: "mlx-lm",
          pipImport: "mlx_lm",
          url: "https://pypi.org/project/mlx-lm/",
          source: "pypi.org",
          latest: { kind: "pypi", ref: "mlx-lm" },
        }),
      ]
    : []),

  // --- GPU ------------------------------------------------------------------
  T("NVIDIA Driver", "GPU Support", {
    cmd: "nvidia-smi",
    args: ["--query-gpu=driver_version", "--format=csv,noheader"],
    url: "https://www.nvidia.com/Download/index.aspx",
    source: "nvidia.com",
    manual:
      "update it with the NVIDIA app or the driver package from nvidia.com/Download (GeForce Experience is retired)",
    requirements: { gpu: "nvidia" },
  }),
  // AMD and Intel display drivers, and the Intel NPU driver OpenVINO's NPU device needs: notify-only rows that read the
  // installed driver and point at the vendor page (config/gpu-driver-floors.json). winget carries no display driver, so
  // FRIDAY never installs one; the fit marks a row unsupported on a PC without that vendor's hardware.
  T("AMD Graphics Driver", "GPU Support", {
    detect: () => detectDriverRow("amd", "display"),
    requirements: { gpu: "amd", recommended: false },
    url: driverPage("amd"),
    source: "amd.com",
    manual:
      "update it with AMD Software: Adrenalin Edition from amd.com (a PC maker's laptop driver comes from the maker's support page)",
    noUninstall: true,
  }),
  T("Intel Graphics Driver", "GPU Support", {
    detect: () => detectDriverRow("intel", "display"),
    requirements: { gpu: "intel", recommended: false },
    url: driverPage("intel"),
    source: "intel.com",
    manual:
      "update it with Intel Driver & Support Assistant from intel.com (a PC maker's laptop driver comes from the maker's support page)",
    noUninstall: true,
  }),
  T("Intel NPU Driver", "GPU Support", {
    detect: () => detectDriverRow("intel", "npu"),
    requirements: { npu: "intel", recommended: false },
    url: driverPage("intelNpu"),
    source: "intel.com",
    manual:
      "install or update the Intel NPU driver from intel.com; OpenVINO uses the NPU only with this driver",
    noUninstall: true,
  }),
  T("CUDA Toolkit", "GPU Support", {
    cmd: "nvcc",
    args: ["--version"],
    // nvcc prints `Cuda compilation tools, release 12.9, V12.9.86`: V12.9.86 is the compiler's own build number, not the
    // toolkit release (12.9.1 is V12.9.86, 12.9.0 is V12.9.41), so the release number `12.9` is the version. The feed
    // (vendor-sources.cjs cudaFeed) answers in the same major.minor form, so neither a false update loop nor a
    // never-updating row can come from comparing two different numbers.
    versionPattern: /\brelease\s+(\d+\.\d+)\b/i,
    winget: "Nvidia.CUDA",
    elevate: true,
    url: "https://developer.nvidia.com/cuda-downloads",
    source: "developer.nvidia.com",
    requirements: { gpu: "nvidia" },
  }),
  T("PyTorch (CUDA)", "GPU Support", {
    // Real CUDA wheels come from the official PyTorch index, not plain PyPI.
    pipDist: "torch",
    pip: "torch",
    // The index when no driver answers; the strategy below picks the newest one the driver covers.
    pipIndex: `${cudaTags.GPU_TORCH_DEFAULTS.indexBase}/cu${cudaTags.GPU_TORCH_DEFAULTS.minTag}`,
    strategy: pytorchCudaStrategy,
    url: "https://pytorch.org/get-started/locally/",
    source: "download.pytorch.org",
    latest: { kind: "pypi", ref: "torch" },
    requirements: { gpu: "nvidia" },
  }),

  // --- python libraries -----------------------------------------------------
  ...[
    ["PyYAML (YAML)", "PyYAML"],
    ["Whisper", "openai-whisper"],
    ["OpenCV (Python)", "opencv-python"],
    ["Playwright", "playwright"],
  ].map(([id, dist]) =>
    T(id, "Python AI Libraries", {
      pipDist: dist,
      pip: dist,
      url: `https://pypi.org/project/${dist}/`,
      source: "pypi.org",
      latest: { kind: "pypi", ref: dist },
    }),
  ),

  // --- device control (cable / Bluetooth / WiFi) ---------------------------
  T("Android Platform Tools (adb)", "Device Control", {
    cmd: "adb",
    args: ["version"],
    winget: "Google.PlatformTools",
    url: "https://developer.android.com/tools/releases/platform-tools",
    source: "developer.android.com",
  }),
  T("Android SDK cmdline-tools", "Languages & Runtimes", {
    cmd: "sdkmanager",
    args: ["--version"],
    url: "https://developer.android.com/studio#command-line-tools-only",
    source: "developer.android.com",
    manual: "Official command-line tools only — not a second Android Studio inside FRIDAY.",
  }),
  T("scrcpy (phone screen mirroring)", "Device Control", {
    cmd: "scrcpy",
    args: ["--version"],
    winget: "Genymobile.scrcpy",
    url: "https://github.com/Genymobile/scrcpy",
    source: "github.com/Genymobile",
    latest: { kind: "github", ref: "Genymobile/scrcpy" },
  }),
  // electron/remote-access.cjs probes for this binary to offer the phone
  // companion off-LAN; without a catalog row the owner could see "Tailscale is
  // not installed" with no way to install it from inside FRIDAY.
  T("Tailscale", "Device Control", {
    cmd: "tailscale",
    args: ["version"],
    winget: "Tailscale.Tailscale",
    url: "https://tailscale.com/download/windows",
    source: "tailscale.com",
    latest: { kind: "github", ref: "tailscale/tailscale" },
  }),
  T("bleak (Bluetooth LE)", "Device Control", {
    pipDist: "bleak",
    pip: "bleak",
    url: "https://github.com/hbldh/bleak",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "bleak" },
  }),
  T("zeroconf (mDNS discovery)", "Device Control", {
    pipDist: "zeroconf",
    pip: "zeroconf",
    url: "https://github.com/python-zeroconf/python-zeroconf",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "zeroconf" },
  }),

  // --- media / containers / db ---------------------------------------------
  T("FFmpeg", "Media Tools", {
    cmd: "ffmpeg",
    args: ["-version"],
    winget: "Gyan.FFmpeg",
    url: "https://ffmpeg.org/download.html",
    source: "ffmpeg.org",
  }),
  T("FFmpeg (LGPL, portable)", "Media Tools", {
    // Where it lives (the install index reads this): a portable zip unpacked under the FRIDAY folder.
    home: "friday-root",
    url: "https://github.com/BtbN/FFmpeg-Builds",
    source: "github.com/BtbN",
    latest: { kind: "github", ref: "BtbN/FFmpeg-Builds" },
    engine: "FFmpeg (LGPL, portable)",
    detect: engineDetector("FFmpeg (LGPL, portable)"),
    manual:
      "The LGPL shared build runs as a separate process; FRIDAY downloads it on demand, checks the SHA-256 and never bundles or links it.",
    requirements: { diskBytes: 150_000_000, recommended: false },
  }),
  T("stable-diffusion.cpp", "AI Runtimes", {
    // Where it lives (the install index reads this): a zip engine unpacked under the FRIDAY folder.
    home: "friday-root",
    url: "https://github.com/leejet/stable-diffusion.cpp",
    source: "github.com/leejet",
    latest: { kind: "github", ref: "leejet/stable-diffusion.cpp", strip: "^master-" },
    engine: "stable-diffusion.cpp",
    detect: engineDetector("stable-diffusion.cpp"),
    manual:
      "Optional image engine (MIT); the CUDA 12, Vulkan or AVX build follows this PC's facts.",
    requirements: { diskBytes: 600_000_000, recommended: false },
  }),
  T("7-Zip", "Media Tools", {
    cmd: "7z",
    args: ["i"],
    winget: "7zip.7zip",
    url: "https://www.7-zip.org/",
    source: "7-zip.org",
  }),
  T("Tesseract OCR", "Computer Vision", {
    cmd: "tesseract",
    args: ["--version"],
    // The upstream project's own package id is tried first; the older UB Mannheim id stays the second road.
    wingetFirst: "tesseract-ocr.tesseract",
    winget: "UB-Mannheim.TesseractOCR",
    url: "https://github.com/UB-Mannheim/tesseract/wiki",
    source: "github.com/UB-Mannheim",
    pinRow: "Tesseract OCR",
    // /LANGUAGES=hin: the installer adds Hindi to its own tessdata (winget passes it on), so no TESSDATA_PREFIX is needed.
    installerArgs: [...vendorSources.TESSERACT_INSTALLER_ARGS],
    wingetArgs: ["--custom", vendorSources.TESSERACT_INSTALLER_ARGS.slice(1).join(" ")],
    // An installer that ignores the switch: the Hindi data is still added after the install (pinned, detect-first).
    postInstall: "tesseract-hindi",
  }),
  T("Docker Desktop", "Developer Tools", {
    cmd: "docker",
    args: ["--version"],
    winget: "Docker.DockerDesktop",
    url: "https://www.docker.com/products/docker-desktop/",
    source: "docker.com",
  }),
  T("Podman", "Developer Tools", {
    cmd: "podman",
    args: ["--version"],
    winget: "RedHat.Podman",
    url: "https://podman.io/",
    source: "podman.io",
    latest: { kind: "github", ref: "containers/podman" },
  }),
  T("Sandboxie-Plus", "Developer Tools", {
    cmd: "Start.exe",
    args: ["/box:DefaultBox", "/terminate_all"],
    winget: "Sandboxie.Plus",
    url: "https://sandboxie-plus.com/",
    source: "sandboxie-plus.com",
    latest: { kind: "github", ref: "sandboxie-plus/Sandboxie" },
  }),
  T("QEMU", "Developer Tools", {
    cmd: "qemu-system-x86_64",
    args: ["--version"],
    winget: "SoftwareFreedomConservancy.QEMU",
    url: "https://www.qemu.org/",
    source: "qemu.org",
  }),
  T("Docker Compose", "Developer Tools", {
    // Where it lives (the install index reads this): ships inside Docker Desktop, which installs system-wide.
    home: "machine",
    cmd: "docker",
    args: ["compose", "version"],
    url: "https://docs.docker.com/compose/",
    source: "docker.com",
    manual: "bundled with Docker Desktop",
    // Compose is part of Docker Desktop: installing it installs that.
    installVia: "Docker Desktop",
    noUninstall: true,
  }),
  T("SQLite", "Databases", {
    cmd: "sqlite3",
    args: ["--version"],
    winget: "SQLite.SQLite",
    // The Windows tools zip holds sqlite3.exe at its top level (no folder), next to sqldiff.exe and sqlite3_rsync.exe.
    archiveBin: "sqlite3.exe",
    url: "https://www.sqlite.org/download.html",
    source: "sqlite.org",
  }),
  T("SQLite (engine)", "Databases", {
    pythonStdlib: "sqlite3",
    builtin: true,
    url: "https://docs.python.org/3/library/sqlite3.html",
    source: "Python standard library",
    manual: "bundled with Python",
  }),
  T("JSON workflow engine", "Automation", {
    pythonStdlib: "json",
    builtin: true,
    url: "https://docs.python.org/3/library/json.html",
    source: "FRIDAY kernel",
    manual: "bundled with Python",
  }),
  T("YAML workflow engine", "Automation", {
    pipDist: "PyYAML",
    pip: "PyYAML",
    url: "https://pyyaml.org/",
    source: "FRIDAY kernel",
    latest: { kind: "pypi", ref: "PyYAML" },
  }),
  T("Cron scheduler", "Automation", {
    // FRIDAY schedules work through the operating system scheduler, which is
    // always present — there is nothing to download.
    cmd: WIN ? "schtasks" : "crontab",
    noVersionProbe: true,
    builtin: true,
    url: WIN
      ? "https://learn.microsoft.com/windows-server/administration/windows-commands/schtasks"
      : "https://man7.org/linux/man-pages/man5/crontab.5.html",
    source: WIN ? "Windows Task Scheduler" : "cron",
    manual: "built into the operating system — no install required",
  }),

  T("n8n", "Automation", {
    cmd: "n8n",
    args: ["--version"],
    npm: "n8n",
    url: "https://n8n.io/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "n8n" },
  }),
  T("WSL 2", "Developer Tools", {
    // Where it lives (the install index reads this): a Windows optional feature, installed by Windows itself.
    home: "machine",
    cmd: "wsl",
    args: ["--version"],
    url: "https://learn.microsoft.com/windows/wsl/install",
    source: "microsoft.com",
    manual: "run `wsl --install` in an elevated terminal",
    // Microsoft's own command, run with the owner's UAC approval. Windows
    // usually wants a restart before the feature answers.
    // The newest release is Microsoft's own (github.com/microsoft/WSL, what `wsl --update` installs); the installed
    // one is read from `wsl --version`. An older WSL is updated with `wsl --update`, a missing one installed.
    latest: { kind: "github", ref: "microsoft/WSL" },
    customCommand: async (action) =>
      WIN ? ["wsl", action === "update" ? ["--update"] : ["--install", "--no-distribution"]] : null,
    elevate: true,
    restartMayBeNeeded: true,
    noUninstall: true,
  }),

  // --- FRIDAY build & packaging toolchain -----------------------------------
  T("Electron", "Languages & Runtimes", {
    cmd: "electron",
    args: ["--version"],
    npm: "electron",
    url: "https://www.electronjs.org/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "electron" },
    manual: "bundled with FRIDAY — install globally only for development",
  }),
  T("Windows SDK", "Developer Tools", {
    cmd: "signtool",
    args: [],
    winget: "Microsoft.WindowsSDK.10.0.28000",
    url: "https://developer.microsoft.com/windows/downloads/windows-sdk/",
    source: "microsoft.com",
    noVersionProbe: true,
    // The Installed Roots of the Windows Kits registry key; electron/windows-versions.cjs.
    versionProbe: "windows-sdk",
  }),
  T("jq (JSON)", "Developer Tools", {
    cmd: "jq",
    args: ["--version"],
    winget: "jqlang.jq",
    url: "https://jqlang.github.io/jq/",
    source: "jqlang.github.io",
  }),
  T("yq (YAML)", "Developer Tools", {
    cmd: "yq",
    args: ["--version"],
    winget: "MikeFarah.yq",
    url: "https://github.com/mikefarah/yq",
    source: "github.com/mikefarah",
  }),

  // --- additional runtimes, engines, databases and sandboxing ---------------
  T("Ruby", "Languages & Runtimes", {
    cmd: "ruby",
    args: ["--version"],
    winget: "RubyInstallerTeam.Ruby.4.0",
    url: "https://rubyinstaller.org/",
    source: "rubyinstaller.org",
  }),
  T("PHP", "Languages & Runtimes", {
    cmd: "php",
    args: ["-v"],
    // The non-thread-safe zip is flat: php.exe sits at its top, so the official zip (config/tool-sources) can be unpacked.
    archiveBin: "php.exe",
    postInstall: "php-ini",
    winget: "PHP.PHP.8.6",
    url: "https://windows.php.net/",
    source: "windows.php.net",
  }),
  T("Zig", "Languages & Runtimes", {
    cmd: "zig",
    args: ["version"],
    winget: "zig.zig",
    url: "https://ziglang.org/",
    source: "ziglang.org",
  }),
  T("Perl", "Languages & Runtimes", {
    cmd: "perl",
    args: ["--version"],
    winget: "StrawberryPerl.StrawberryPerl",
    url: "https://strawberryperl.com/",
    source: "strawberryperl.com",
  }),
  T("Julia", "Languages & Runtimes", {
    cmd: "julia",
    args: ["--version"],
    winget: "Julialang.Julia",
    sources: [
      { kind: "feed", id: "Julia" },
      { kind: "github-api", repo: "JuliaLang/julia" },
    ],
    url: "https://julialang.org/",
    source: "julialang.org",
  }),
  T("Lua", "Languages & Runtimes", {
    cmd: "lua",
    args: ["-v"],
    winget: "DEVCOM.Lua",
    url: "https://www.lua.org/",
    source: "lua.org",
  }),
  T("Maven", "Developer Tools", {
    cmd: "mvn",
    args: ["-v"],
    url: "https://maven.apache.org/",
    source: "maven.apache.org",
    // Maven Central serves the newest release with the SHA-512 Apache publishes beside it.
    pinRow: "Maven",
    archiveBin: "apache-maven-*/bin/mvn.cmd",
    manual: "Maven, the newest release. Apache-2.0. Needs a JDK. SHA-512 from Maven Central.",
  }),
  T("Composer", "Languages & Runtimes", {
    // Where it lives (the install index reads this): a .phar kept next to a launcher under the FRIDAY folder.
    home: "friday-root",
    cmd: "composer",
    args: ["--version"],
    url: "https://getcomposer.org/download/",
    source: "getcomposer.org",
    // composer.phar is a PHP archive, not a program: the install keeps it beside a composer.bat that runs it.
    // No tool-sources row names Composer: its spec is written here (the release asset and its published digest).
    pinSource: {
      id: "Composer",
      compare: "semver",
      sources: [{ kind: "github-releases", repo: "composer/composer", asset: "^composer\\.phar$" }],
      // The project's own site serves the same file; it is held to the same SHA-256 as the GitHub release asset.
      download: { mirrors: ["https://getcomposer.org/download/{version}/composer.phar"] },
    },
    archiveBin: "composer.bat",
    pharFile: "composer.phar",
    latest: { kind: "github", ref: "composer/composer" },
    manual:
      "Composer, the newest release. MIT. Needs PHP. Checked against the digest GitHub publishes.",
  }),
  T("dotnet-script", "Languages & Runtimes", {
    // Where it lives (the install index reads this): a dotnet global tool in the user's profile.
    home: "machine",
    cmd: "dotnet-script",
    args: ["--version"],
    url: "https://github.com/dotnet-script/dotnet-script",
    source: "github.com/dotnet-script",
    // A .NET global tool: installed by the .NET SDK itself.
    dotnetTool: "dotnet-script",
    latest: { kind: "github", ref: "dotnet-script/dotnet-script" },
    customCommand: async (action) => [
      "dotnet",
      ["tool", action === "update" ? "update" : "install", "--global", "dotnet-script"],
    ],
  }),
  T("Terraform", "Developer Tools", {
    cmd: "terraform",
    args: ["version"],
    winget: "Hashicorp.Terraform",
    sources: [
      { kind: "feed", id: "Terraform" },
      { kind: "github-api", repo: "hashicorp/terraform" },
    ],
    url: "https://developer.hashicorp.com/terraform",
    source: "hashicorp.com",
  }),
  T("kubectl", "Developer Tools", {
    cmd: "kubectl",
    args: ["version", "--client"],
    winget: "Kubernetes.kubectl",
    url: "https://kubernetes.io/docs/tasks/tools/",
    source: "kubernetes.io",
  }),
  T("Helm", "Developer Tools", {
    cmd: "helm",
    args: ["version", "--short"],
    winget: "Helm.Helm",
    sources: [
      { kind: "feed", id: "Helm" },
      { kind: "github-api", repo: "helm/helm" },
    ],
    url: "https://helm.sh/",
    source: "helm.sh",
  }),
  T("AWS CLI", "Developer Tools", {
    cmd: "aws",
    args: ["--version"],
    winget: "Amazon.AWSCLI",
    url: "https://aws.amazon.com/cli/",
    source: "aws.amazon.com",
  }),
  T("soundfile", "Voice", {
    pipDist: "soundfile",
    pip: "soundfile",
    url: "https://pypi.org/project/soundfile/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "soundfile" },
  }),
  T("KoboldCpp", "AI Runtimes", {
    // Where it lives (the install index reads this): a single program kept under the FRIDAY folder.
    home: "friday-root",
    // One self-contained executable; it still needs a model file to start, so it
    // is stored under runtime\\ and run from there, never registered as a service.
    url: "https://github.com/LostRuins/koboldcpp",
    source: "github.com/LostRuins",
    // The newest release of the runner `koboldcpp` of config/local-runners.json (engine-install `resolveRunner`).
    pinRunner: "koboldcpp",
    storeOnly: true,
    archiveBin: "koboldcpp.exe",
    latest: { kind: "github", ref: "LostRuins/koboldcpp" },
    manual: "needs a GGUF model file to start; FRIDAY detects it on port 5001 once it runs",
  }),
  T("Hugging Face runner", "AI Runtimes", {
    // Where it lives (the install index reads this): its own environment is built under the FRIDAY folder.
    home: "friday-root",
    // `transformers serve` in its own virtual environment under runtime\\ (PyTorch
    // is too large for the kernel's environment). The folder is the proof.
    url: "https://huggingface.co/docs/transformers/serve-cli/serving",
    source: "huggingface.co",
    latest: { kind: "pypi", ref: "transformers" },
    detect: ({ root } = {}) => hfRunner.detect(root),
    customCommand: async (_action, opts = {}) => hfRunnerInstallCommand(opts.root),
    noUninstall: true,
    manual:
      "installs PyTorch and Transformers into the FRIDAY folder (large download); models are served offline",
  }),
  T("ONNX runner", "AI Runtimes", {
    // ONNX Runtime GenAI (MIT, Microsoft): the chat side of FRIDAY's ONNX runner (kernel/onnx_server.py), for a model folder
    // with a genai_config.json. It uses the ONNX Runtime that is already in the Python environment; the pip guard keeps a
    // GPU build of that in place (guardPipCommand).
    pipDist: "onnxruntime-genai",
    pip: "onnxruntime-genai",
    pipImport: "onnxruntime_genai",
    url: "https://onnxruntime.ai/docs/genai/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "onnxruntime-genai" },
    requirements: { diskBytes: 25_000_000, recommended: false },
    manual:
      "optional: runs chat models in the ONNX format (a folder with genai_config.json) that llama.cpp cannot open; ONNX embedding and rerank models need no extra package",
  }),
  T(voiceDesigner.TOOL_ID, "Voice", {
    // On demand only: "Make a voice" in Settings, Voice offers it. An environment of its own and its weights, both under
    // the FRIDAY folder; a job starts it and it ends with the job.
    home: "friday-root",
    url: "https://github.com/OpenBMB/VoxCPM",
    source: "github.com/OpenBMB",
    latest: { kind: "pypi", ref: "voxcpm" },
    detect: ({ root } = {}) => voiceDesigner.detect(root),
    customCommand: async (_action, opts = {}) =>
      hfRunnerInstallCommand(opts.root, voiceDesigner.installArgs),
    noUninstall: true,
    manual:
      "makes new voices for FRIDAY from a description (large download: PyTorch and a 5 GB voice model); needs 16 GB of memory",
    // The same limits the job itself holds, so a PC that would be refused afterwards is told before the download.
    requirements: {
      ramGb: voiceDesigner.NEEDS.ramTotalGb,
      ramFreeGb: voiceDesigner.NEEDS.ramFreeGb,
      downloadBytes: voiceDesigner.NEEDS.downloadGb * 1e9,
      diskBytes: 11e9,
      recommended: false,
    },
  }),
  T("Deno", "Languages & Runtimes", {
    cmd: "deno",
    args: ["-V"],
    winget: "DenoLand.Deno",
    // The release feed (github.com/denoland/deno) and the project's own release-latest file.
    sources: [
      { kind: "feed", id: "Deno" },
      {
        kind: "text-line",
        url: "https://dl.deno.land/release-latest.txt",
        line: 0,
        pattern: "^v([0-9.]+)",
      },
    ],
    url: "https://deno.com/",
    source: "deno.com",
  }),
  T("uv (Python)", "Languages & Runtimes", {
    cmd: "uv",
    args: ["--version"],
    winget: "astral-sh.uv",
    url: "https://docs.astral.sh/uv/",
    source: "astral.sh",
    latest: { kind: "github", ref: "astral-sh/uv" },
  }),
  T("vLLM", "AI Runtimes", {
    pipDist: "vllm",
    pip: "vllm",
    // docs.vllm.ai (installation, GPU): "vLLM does not support Windows natively"; WSL 2 or a Linux container runs it.
    strategy: vllmStrategy,
    unsupportedOn: { win32: VLLM_WINDOWS_NOTE },
    routeTools: ["WSL 2", "Docker Desktop"],
    url: "https://docs.vllm.ai/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "vllm" },
  }),
  T("Text Generation WebUI (llama-cpp-python)", "AI Runtimes", {
    pipDist: "llama-cpp-python",
    pip: "llama-cpp-python",
    pipImport: "llama_cpp",
    strategy: llamaCppStrategy,
    url: "https://github.com/abetlen/llama-cpp-python",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "llama-cpp-python" },
  }),
  T("Hugging Face CLI", "AI Runtimes", {
    cmd: "hf",
    args: ["version"],
    detect: detectHuggingFace,
    pipDist: "huggingface-hub",
    pip: "huggingface_hub",
    pipImport: "huggingface_hub",
    url: "https://huggingface.co/docs/huggingface_hub",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "huggingface-hub" },
  }),

  T("CUDA runtime libraries", "GPU Support", {
    pipDist: "nvidia-cudnn-cu12",
    pip: "nvidia-cudnn-cu12",
    pipBundle: "cuda-libs",
    detect: detectCudaLibs,
    url: "https://pypi.org/project/nvidia-cudnn-cu12/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "nvidia-cudnn-cu12" },
    manual:
      "cuBLAS 12 and cuDNN 9 (about 1.2 GB, NVIDIA proprietary licence) are fetched from PyPI on NVIDIA PCs only, checked against their SHA-256 and installed into the FRIDAY Python environment; never bundled.",
    requirements: {
      gpu: "nvidia",
      cudaMin: "12",
      computeCapMin: 7.5,
      diskBytes: 553162896 + 696300805,
    },
  }),
  T("cuDNN", "GPU Support", {
    pipDist: "nvidia-cudnn-cu12",
    pip: "nvidia-cudnn-cu12",
    pipBundle: "cuda-libs",
    url: "https://developer.nvidia.com/cudnn",
    source: "developer.nvidia.com",
    latest: { kind: "pypi", ref: "nvidia-cudnn-cu12" },
    requirements: { gpu: "nvidia", cudaMin: "12", computeCapMin: 7.5, diskBytes: 696300805 },
  }),
  // The CUDA 13 stack (driver 580 or newer), for the day the ear runs on CUDA 13. Until then it is not offered: its cuDNN
  // writes the same files as the speech pair above (engine-install.cjs SPEECH_CUDA_FAMILY).
  T("CUDA 13 runtime libraries", "GPU Support", {
    pipDist: "nvidia-cudnn-cu13",
    pip: "nvidia-cudnn-cu13",
    pipBundle: "cuda13-libs",
    detect: detectWheelSet(
      engineInstall.PIP_BUNDLES["cuda13-libs"].parts.map((p) => p.dist),
      "CUDA 13",
      "nvidia-cudnn-cu13",
    ),
    url: "https://pypi.org/project/nvidia-cudnn-cu13/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "nvidia-cudnn-cu13" },
    manual:
      "The CUDA 13 runtime, cuBLAS, cuFFT, cuRAND, NVRTC and cuDNN 9 that the CUDA 13 ONNX Runtime loads (NVIDIA proprietary licence) are fetched from PyPI on NVIDIA PCs with driver 580 or newer, checked against their SHA-256 and installed into the FRIDAY Python environment; never bundled.",
    requirements: {
      gpu: "nvidia",
      cudaMin: "13",
      computeCapMin: 7.5,
      diskBytes: bundleDiskBytes("cuda13-libs"),
      cudaFamily: 13,
    },
  }),
  // The CUDA 12.9 stack (driver 576 or newer): the extras the CUDA 12 ONNX Runtime needs next to the speech pair.
  T("CUDA 12 runtime libraries for ONNX Runtime", "GPU Support", {
    pipDist: "nvidia-cufft-cu12",
    pip: "nvidia-cufft-cu12",
    pipBundle: "cuda12-ort-libs",
    detect: detectWheelSet(
      engineInstall.PIP_BUNDLES["cuda12-ort-libs"].parts.map((p) => p.dist),
      "CUDA 12",
      "nvidia-cufft-cu12",
    ),
    url: "https://pypi.org/project/nvidia-cufft-cu12/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "nvidia-cufft-cu12" },
    manual:
      "The CUDA 12.9 runtime, cuFFT, cuRAND and NVRTC that the CUDA 12 ONNX Runtime needs next to cuBLAS 12 and cuDNN 9 (NVIDIA proprietary licence) are fetched from PyPI, checked against their SHA-256 and installed into the FRIDAY Python environment; never bundled.",
    requirements: {
      gpu: "nvidia",
      cudaMin: "12",
      computeCapMin: 7.5,
      diskBytes: bundleDiskBytes("cuda12-ort-libs"),
    },
  }),
  T("ONNX Runtime (GPU)", "GPU Support", {
    pipDist: "onnxruntime-gpu",
    pip: "onnxruntime-gpu",
    pipBundle: "ort-gpu",
    url: "https://onnxruntime.ai/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "onnxruntime-gpu" },
    manual:
      "The CUDA 13 build (driver 580 or newer); only with the CUDA 13 runtime libraries, and never installed together with another ONNX Runtime.",
    requirements: {
      gpu: "nvidia",
      cudaMin: "13",
      cudaLibs: true,
      computeCapMin: 7.5,
      diskBytes: bundleDiskBytes("ort-gpu"),
      cudaFamily: 13,
      alternative: "ONNX Runtime (DirectML)",
    },
  }),
  T("ONNX Runtime (GPU, CUDA 12)", "GPU Support", {
    pipDist: "onnxruntime-gpu",
    pip: "onnxruntime-gpu",
    pipBundle: "ort-gpu-cu12",
    detect: detectOrtGpuCu12,
    url: "https://onnxruntime.ai/",
    source: "aiinfra.pkgs.visualstudio.com",
    // The CUDA 12 build is not on PyPI under a newer version: its official feed is read at run time (final releases only).
    latest: { kind: "wheel-feed", ref: "onnxruntime-gpu-cu12" },
    sources: engineInstall.wheelSources("onnxruntime-gpu-cu12"),
    manual:
      "The newest final CUDA 12 build of ONNX Runtime from its official feed, for the CUDA 12.9 libraries (driver 576 or newer); never installed together with another ONNX Runtime.",
    requirements: {
      gpu: "nvidia",
      cudaMin: "12",
      cudaLibs: true,
      computeCapMin: 7.5,
      diskBytes: bundleDiskBytes("ort-gpu-cu12"),
      alternative: "ONNX Runtime (DirectML)",
    },
  }),
  T("ONNX Runtime (DirectML)", "GPU Support", {
    pipDist: "onnxruntime-directml",
    pip: "onnxruntime-directml",
    pipBundle: "ort-directml",
    url: "https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "onnxruntime-directml" },
    manual:
      "Runs ONNX voice models on any DirectX 12 GPU; never installed together with another ONNX Runtime.",
    requirements: { gpu: "any", diskBytes: 25111930 },
  }),
  // n8n is defined once, above, in the Automation group.

  T("PostgreSQL", "Databases", {
    cmd: "psql",
    args: ["--version"],
    winget: "PostgreSQL.PostgreSQL.18",
    url: "https://www.postgresql.org/download/windows/",
    source: "postgresql.org",
  }),
  T("Redis (Memurai)", "Databases", {
    cmd: "redis-cli",
    args: ["--version"],
    winget: "Memurai.MemuraiDeveloper",
    url: "https://www.memurai.com/",
    source: "memurai.com",
  }),
  T("DuckDB", "Databases", {
    cmd: "duckdb",
    args: ["--version"],
    winget: "DuckDB.cli",
    url: "https://duckdb.org/",
    source: "duckdb.org",
    latest: { kind: "github", ref: "duckdb/duckdb" },
  }),
  T("Qdrant (client)", "Vector Databases", {
    pipDist: "qdrant-client",
    pip: "qdrant-client",
    url: "https://qdrant.tech/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "qdrant-client" },
  }),
  T("FAISS", "Vector Databases", {
    pipDist: "faiss-cpu",
    pip: "faiss-cpu",
    url: "https://faiss.ai/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "faiss-cpu" },
  }),
  T("LanceDB", "Vector Databases", {
    pipDist: "lancedb",
    pip: "lancedb",
    url: "https://lancedb.com/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "lancedb" },
  }),
  T("Piper TTS", "Voice", {
    pipDist: "piper-tts",
    pip: "piper-tts",
    url: "https://github.com/rhasspy/piper",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "piper-tts" },
    manual:
      "Current PyPI piper-tts is GPL-3.0-or-later. FRIDAY does not install it for the voice runtime.",
  }),
  T("faster-whisper", "Voice", {
    pipDist: "faster-whisper",
    pip: "faster-whisper",
    url: "https://github.com/SYSTRAN/faster-whisper",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "faster-whisper" },
  }),
  T("supertonic", "Voice", {
    pipDist: "supertonic",
    pip: "supertonic",
    url: "https://pypi.org/project/supertonic/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "supertonic" },
    manual:
      "Code is MIT. Supertonic 3 weights are OpenRAIL-M and download on demand. They are not bundled in the EXE.",
  }),
  T("moonshine-voice", "Voice", {
    pipDist: "moonshine-voice",
    pip: "moonshine-voice",
    url: "https://pypi.org/project/moonshine-voice/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "moonshine-voice" },
    manual:
      "MIT package. Only the English streaming weights are downloaded. Non-English Moonshine weights are not used.",
  }),
  T("onnx-asr", "Voice", {
    pipDist: "onnx-asr",
    pip: "onnx-asr",
    url: "https://pypi.org/project/onnx-asr/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "onnx-asr" },
    manual:
      "MIT package (numpy and onnxruntime only). It runs the Hindi ear weights, which download on demand and are not bundled in the EXE.",
  }),
  T("sentencepiece", "Voice", {
    pipDist: "sentencepiece",
    pip: "sentencepiece",
    url: "https://pypi.org/project/sentencepiece/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "sentencepiece" },
    manual:
      "Apache-2.0 package (a 1.7 MB wheel, no torch). It is the tokeniser of the optional Hindi punctuation model, which downloads on demand and is not bundled in the EXE.",
  }),
  T("pyrnnoise", "Voice", {
    pipDist: "pyrnnoise",
    pip: "pyrnnoise",
    url: "https://pypi.org/project/pyrnnoise/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "pyrnnoise" },
  }),
  T("pyaec", "Voice", {
    pipDist: "pyaec",
    pip: "pyaec",
    url: "https://pypi.org/project/pyaec/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "pyaec" },
    manual:
      "Optional FRIDAY Echo: SpeexDSP echo canceller for her own voice on the microphone (MIT, 83 KB Windows wheel). Not wired into live capture yet; without it nothing changes.",
  }),
  T("ONNX DirectML", "Voice", {
    url: "https://pypi.org/project/onnxruntime-directml/",
    source: "pypi.org",
    manual:
      "Windows only. Installing onnxruntime-directml replaces the CPU onnxruntime wheel, so FRIDAY does not install it from requirements. CPUExecutionProvider stays the fallback.",
  }),
  T("Playwright browsers", "Web Automation", {
    // Where it lives (the install index reads this): the FRIDAY folder, or Playwright's own folder on a PC that had it.
    home: "machine",
    url: "https://playwright.dev/python/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "playwright" },
    // The browsers are a download, so the folder is the proof, not a command on PATH.
    detect: async () => detectPlaywrightBrowsers(),
    // One interpreter installs the package and then fetches Chromium, so a
    // fresh machine needs no second click and no terminal.
    customCommand: async () => {
      const python = await pythonForPip({ create: false });
      if (!python) return null;
      // What is fetched from now on goes into the FRIDAY folder; a revision this PC already has is never asked for again.
      const target =
        process.env.PLAYWRIGHT_BROWSERS_PATH ||
        (fridayPaths.hasRoot() ? path.join(fridayPaths.root(), "runtime", "browsers") : "");
      const code =
        "import os,subprocess,sys;" +
        (target ? `os.environ['PLAYWRIGHT_BROWSERS_PATH']=${JSON.stringify(target)};` : "") +
        "subprocess.check_call([sys.executable,'-m','pip','install','--upgrade','playwright']);" +
        "subprocess.check_call([sys.executable,'-m','playwright','install','chromium'])";
      return [python.exe, [...python.prefix, "-c", code]];
    },
    noUninstall: true,
  }),
  T("Sandbox runner (Windows Sandbox)", "Developer Tools", {
    cmd: "WindowsSandbox",
    detect: detectWindowsSandbox,
    optionalFeature: true,
    // The Isolation Engines panel already knows how to enable this feature
    // (DISM + elevation + restart tracking); the Install Queue reuses it
    // instead of falling back to a misleading "open the vendor page".
    engineId: "windows-sandbox",
    noVersionProbe: true,
    url: "https://learn.microsoft.com/windows/security/application-security/application-isolation/windows-sandbox/",
    source: "microsoft.com",
    manual: "enable the Windows Sandbox optional feature (Windows Pro/Enterprise)",
  }),

  // --- packaging & release (what "Build EXE" actually needs) ----------------
  T("NSIS", "Build & Packaging", {
    cmd: "makensis",
    args: ["/VERSION"],
    winget: "NSIS.NSIS",
    url: "https://nsis.sourceforge.io/",
    source: "nsis.sourceforge.io",
    manual: "electron-builder downloads its own copy; install this for offline builds",
  }),
  T("electron-builder", "Build & Packaging", {
    cmd: "electron-builder",
    args: ["--version"],
    npm: "electron-builder",
    url: "https://www.electron.build/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "electron-builder" },
  }),
  T("resedit", "Build & Packaging", {
    cmd: "resedit",
    npm: "resedit",
    detect: detectResedit,
    noVersionProbe: true,
    url: "https://github.com/jet2jet/resedit-js",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "resedit" },
  }),

  T("TypeScript", "Build & Packaging", {
    cmd: "tsc",
    args: ["-v"],
    npm: "typescript",
    url: "https://www.typescriptlang.org/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "typescript" },
  }),
  T("WebView2 Runtime", "Windows Integration", {
    winget: "Microsoft.EdgeWebView2Runtime",
    detect: detectWebView2,
    // Official Microsoft bootstrapper — the docs page is not an installer.
    installerUrl: "https://go.microsoft.com/fwlink/p/?LinkId=2124703",
    installerArgs: ["/silent", "/install"],
    noVersionProbe: true,
    url: "https://developer.microsoft.com/microsoft-edge/webview2/",
    source: "microsoft.com",
  }),

  T("aria2", "Developer Tools", {
    cmd: "aria2c",
    args: ["--version"],
    winget: "aria2.aria2",
    url: "https://aria2.github.io/",
    source: "aria2.github.io",
    manual: "used for fast, resumable model downloads",
  }),
  T("ripgrep", "Developer Tools", {
    cmd: "rg",
    args: ["--version"],
    winget: "BurntSushi.ripgrep.MSVC",
    url: "https://github.com/BurntSushi/ripgrep",
    source: "github.com",
    latest: { kind: "github", ref: "BurntSushi/ripgrep" },
  }),
  // --- code quality: what the self-development pipeline needs to lint, format,
  // type-check and test real code before it is ever applied -------------------
  T("ESLint", "Developer Tools", {
    cmd: "eslint",
    args: ["--version"],
    npm: "eslint",
    url: "https://eslint.org/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "eslint" },
    manual: "used by the self-development pipeline to lint JS/TS before applying a change",
  }),
  T("Prettier", "Developer Tools", {
    cmd: "prettier",
    args: ["--version"],
    npm: "prettier",
    url: "https://prettier.io/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "prettier" },
  }),
  T("Vitest", "Developer Tools", {
    cmd: "vitest",
    args: ["--version"],
    npm: "vitest",
    url: "https://vitest.dev/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "vitest" },
    manual: "the test runner this repository already uses for its own suite",
  }),
  T("Ruff", "Developer Tools", {
    cmd: "ruff",
    args: ["--version"],
    pipDist: "ruff",
    pip: "ruff",
    url: "https://docs.astral.sh/ruff/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "ruff" },
    manual: "Python linter used to check the kernel before a change is applied",
  }),
  T("Black", "Developer Tools", {
    cmd: "black",
    args: ["--version"],
    pipDist: "black",
    pip: "black",
    url: "https://black.readthedocs.io/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "black" },
  }),
  T("mypy", "Developer Tools", {
    cmd: "mypy",
    args: ["--version"],
    pipDist: "mypy",
    pip: "mypy",
    url: "https://mypy-lang.org/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "mypy" },
  }),
  T("pytest", "Developer Tools", {
    cmd: "pytest",
    args: ["--version"],
    pipDist: "pytest",
    pip: "pytest",
    url: "https://docs.pytest.org/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "pytest" },
    manual: "runs kernel/tests — the Python half of FRIDAY's own verification",
  }),
  T("git-delta (diff viewer)", "Developer Tools", {
    cmd: "delta",
    args: ["--version"],
    winget: "dandavison.delta",
    url: "https://github.com/dandavison/delta",
    source: "github.com",
    latest: { kind: "github", ref: "dandavison/delta" },
    manual: "readable diffs for self-development reviews; patches are applied with `git apply`",
  }),

  T("Pandoc", "Developer Tools", {
    cmd: "pandoc",
    args: ["--version"],
    winget: "JohnMacFarlane.Pandoc",
    // Pandoc's official MSI is a per-user package (jgm/pandoc windows/pandoc.wxs: MSIINSTALLPERUSER=1, the per-user folder
    // %LOCALAPPDATA%\Pandoc on a workstation). It is run as such (ALLUSERS=2 MSIINSTALLPERUSER=1, Windows Installer's
    // Single Package Authoring): no administrator prompt, and an older copy under Program Files stays where it is while the
    // newer per-user copy is used first.
    msiPerUser: true,
    url: "https://pandoc.org/",
    source: "pandoc.org",
  }),
  T("Graphviz", "Developer Tools", {
    cmd: "dot",
    args: ["-V"],
    winget: "Graphviz.Graphviz",
    url: "https://graphviz.org/",
    source: "graphviz.org",
    // The newest release zip of the tool-sources row, unpacked into FRIDAY's own folder.
    pinRow: "Graphviz",
    archiveBin: "Graphviz-*/bin/dot.exe",
  }),
  T("D2", "Developer Tools", {
    cmd: "d2",
    args: ["--version"],
    url: "https://github.com/terrastruct/d2",
    source: "github.com",
    // The newest release archive of the tool-sources row, unpacked into FRIDAY's own folder.
    pinRow: "D2",
    archiveBin: "d2-v*/bin/d2.exe",
  }),

  // --- Windows control & awareness (agents, tools, screen vision) -----------
  T("pywin32", "Windows Integration", {
    pipDist: "pywin32",
    pip: "pywin32",
    url: "https://github.com/mhammond/pywin32",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "pywin32" },
  }),
  T("comtypes", "Windows Integration", {
    pipDist: "comtypes",
    pip: "comtypes",
    url: "https://github.com/enthought/comtypes",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "comtypes" },
  }),
  T("psutil", "Windows Integration", {
    pipDist: "psutil",
    pip: "psutil",
    url: "https://github.com/giampaolo/psutil",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "psutil" },
  }),
  T("PyAutoGUI", "Windows Integration", {
    pipDist: "PyAutoGUI",
    pip: "pyautogui",
    url: "https://pyautogui.readthedocs.io/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "pyautogui" },
  }),
  T("mss (screen capture)", "Windows Integration", {
    pipDist: "mss",
    pip: "mss",
    url: "https://python-mss.readthedocs.io/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "mss" },
  }),
  T("watchdog (file watcher)", "Windows Integration", {
    pipDist: "watchdog",
    pip: "watchdog",
    url: "https://github.com/gorakhargosh/watchdog",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "watchdog" },
  }),
  T("pytesseract", "Windows Integration", {
    pipDist: "pytesseract",
    pip: "pytesseract",
    url: "https://github.com/madmaze/pytesseract",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "pytesseract" },
    manual: "needs the Tesseract OCR engine as well",
  }),

  // --- voice ----------------------------------------------------------------
  T("edge-tts", "Voice", {
    pipDist: "edge-tts",
    pip: "edge-tts",
    url: "https://github.com/rany2/edge-tts",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "edge-tts" },
  }),
  T("Azure Speech SDK", "Voice", {
    pipDist: "azure-cognitiveservices-speech",
    pip: "azure-cognitiveservices-speech",
    url: "https://learn.microsoft.com/azure/ai-services/speech-service/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "azure-cognitiveservices-speech" },
    manual: "required for the hi-IN Swara neural voice",
  }),
  T("sounddevice", "Voice", {
    pipDist: "sounddevice",
    pip: "sounddevice",
    url: "https://python-sounddevice.readthedocs.io/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "sounddevice" },
  }),
  T("openWakeWord", "Voice", {
    pipDist: "openwakeword",
    pip: "openwakeword",
    url: "https://github.com/dscripka/openWakeWord",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "openwakeword" },
  }),

  // --- brain, memory & models ----------------------------------------------
  T("transformers", "Python AI Libraries", {
    pipDist: "transformers",
    pip: "transformers",
    url: "https://huggingface.co/docs/transformers",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "transformers" },
  }),
  T("sentence-transformers", "Python AI Libraries", {
    pipDist: "sentence-transformers",
    pip: "sentence-transformers",
    url: "https://www.sbert.net/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "sentence-transformers" },
    manual: "powers FRIDAY's local memory embeddings",
  }),
  T("accelerate", "Python AI Libraries", {
    pipDist: "accelerate",
    pip: "accelerate",
    url: "https://huggingface.co/docs/accelerate",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "accelerate" },
  }),
  T("chromadb", "Databases & Memory", {
    pipDist: "chromadb",
    pip: "chromadb",
    url: "https://www.trychroma.com/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "chromadb" },
  }),
  T("openai (SDK)", "Python AI Libraries", {
    pipDist: "openai",
    pip: "openai",
    url: "https://github.com/openai/openai-python",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "openai" },
  }),
  T("anthropic (SDK)", "Python AI Libraries", {
    pipDist: "anthropic",
    pip: "anthropic",
    url: "https://github.com/anthropics/anthropic-sdk-python",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "anthropic" },
  }),

  /* ---------------------------------------------------------------------
   * Catalog-backed components. Every row the Install Manager catalog offers
   * needs a real detector and a real install command here, otherwise the row
   * can only ever report "Unknown" and its buttons fail with "unknown
   * package". These use the same pip/npm/winget pattern as everything above.
   * ------------------------------------------------------------------- */
  ...[
    ["FastAPI", "fastapi", "fastapi"],
    ["Uvicorn", "uvicorn", "uvicorn"],
    ["Pydantic", "pydantic", "pydantic"],
    ["NumPy", "numpy", "numpy"],
    ["SciPy", "scipy", "scipy"],
    ["Pandas", "pandas", "pandas"],
    ["Pillow", "pillow", "pillow"],
    ["LangChain", "langchain", "langchain"],
    ["Requests", "requests", "requests"],
    ["HTTPX", "httpx", "httpx"],
    ["BeautifulSoup", "beautifulsoup4", "beautifulsoup4"],
    ["lxml (XML/HTML)", "lxml", "lxml"],
    // PyMuPDF (AGPL-3.0) is on demand, not a default capability: the default PDF path is pdfplumber with pypdfium2
    // (kernel/pdf_text.py); the row stays for the document jobs' own merge and split; PDF Studio needs none of it.
    ["PyMuPDF (PDF)", "pymupdf", "pymupdf"],
    ["HarfBuzz (text shaping)", "uharfbuzz", "uharfbuzz"],
    ["openpyxl (XLSX)", "openpyxl", "openpyxl"],
    ["python-docx (DOCX)", "python-docx", "python-docx"],
    ["python-pptx (PPTX)", "python-pptx", "python-pptx"],
    ["Scrapy", "scrapy", "scrapy"],
    ["GGUF", "gguf", "gguf"],
    ["virtualenv", "virtualenv", "virtualenv"],
    ["Diffusers", "diffusers", "diffusers"],
    // Required by kernel/finetune_lora.py — LoRA/QLoRA training set loader.
    ["datasets", "datasets", "datasets"],
    ["PEFT", "peft", "peft"],
    ["BitsAndBytes", "bitsandbytes", "bitsandbytes"],
    ["TensorFlow", "tensorflow", "tensorflow"],
    ["LlamaIndex", "llama-index", "llama-index"],
    ["Milvus", "pymilvus", "pymilvus"],
    ["PyAV", "av", "av"],
    ["markitdown (MD/HTML)", "markitdown", "markitdown"],
    ["py7zr (7Z)", "py7zr", "py7zr"],
    ["pyzbar (barcodes)", "pyzbar", "pyzbar"],
    ["qrcode", "qrcode", "qrcode"],
    ["rarfile (RAR)", "rarfile", "rarfile"],
    ["ffmpeg-python", "ffmpeg-python", "ffmpeg-python"],
  ].map(([id, dist, pip]) =>
    T(id, "Python AI Libraries", {
      pipDist: dist,
      pip,
      url: `https://pypi.org/project/${dist}/`,
      source: "pypi.org",
      latest: { kind: "pypi", ref: dist },
    }),
  ),
  // Archived upstream: an installed copy is read and can be removed, but it is never installed or updated again.
  T("AutoGPTQ", "Python AI Libraries", {
    pipDist: "auto-gptq",
    pip: "auto-gptq",
    url: "https://huggingface.co/docs/transformers/main/en/quantization/gptq",
    source: "pypi.org",
    deprecated: {
      successor: "GPTQModel",
      reason:
        "AutoGPTQ is archived and no longer supported; Hugging Face Transformers uses GPTQModel (pip gptqmodel) for GPTQ models",
    },
  }),
  T("ONNX Runtime", "AI Runtimes", {
    pipDist: "onnxruntime",
    pip: "onnxruntime",
    pipBundle: "ort-cpu",
    detect: detectOnnxRuntimeModule,
    url: "https://onnxruntime.ai/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "onnxruntime" },
    requirements: { diskBytes: 16698767 },
  }),
  T("Intel OpenVINO", "GPU Support", {
    pipDist: "openvino",
    pip: "openvino",
    url: "https://docs.openvino.ai/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "openvino" },
  }),
  T("DirectML", "GPU Support", {
    pipDist: "torch-directml",
    pip: "torch-directml",
    url: "https://learn.microsoft.com/windows/ai/directml/dml",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "torch-directml" },
    requirements: { gpu: "any" },
    notice: DIRECTML_NOTICE,
  }),
  // Windows ML: ONNX Runtime with the execution providers Windows itself ships and updates (NPU and GPU vendor providers
  // from Windows 11 24H2, build 26100). It is read here and never installed next to FRIDAY's own ONNX Runtime: both
  // packages are the `onnxruntime` module, so installing one over the other would break the voice and vision stacks.
  T("Windows ML (ONNX Runtime)", "GPU Support", {
    pipDist: "onnxruntime-windowsml",
    url: "https://learn.microsoft.com/windows/ai/new-windows-ml/overview",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "onnxruntime-windowsml" },
    requirements: { osBuildRecommended: WINDOWS_ML_EP_BUILD, recommended: false },
    manual:
      "Windows ML replaces the onnxruntime package FRIDAY's voice and vision use, so FRIDAY does not install it beside them; a project of your own can use pip install onnxruntime-windowsml in its own environment",
  }),
  T("YOLO (Ultralytics)", "Computer Vision", {
    pipDist: "ultralytics",
    pip: "ultralytics",
    url: "https://docs.ultralytics.com/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "ultralytics" },
  }),
  T("Vosk", "Voice", {
    pipDist: "vosk",
    pip: "vosk",
    url: "https://alphacephei.com/vosk/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "vosk" },
  }),
  T("Coqui TTS", "Voice", {
    pipDist: "coqui-tts",
    pip: "coqui-tts",
    url: "https://pypi.org/project/coqui-tts/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "coqui-tts" },
  }),
  T("SpeechRecognition", "Voice", {
    pipDist: "SpeechRecognition",
    pip: "SpeechRecognition",
    url: "https://pypi.org/project/SpeechRecognition/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "SpeechRecognition" },
  }),
  T("Selenium", "Web Automation", {
    pipDist: "selenium",
    pip: "selenium",
    url: "https://www.selenium.dev/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "selenium" },
  }),
  T("Node-RED", "Automation", {
    cmd: "node-red",
    npm: "node-red",
    url: "https://nodered.org/",
    source: "npmjs.com",
    latest: { kind: "npm", ref: "node-red" },
  }),
  T("ImageMagick", "Media Tools", {
    cmd: "magick",
    winget: "ImageMagick.ImageMagick",
    url: "https://imagemagick.org/",
    source: "imagemagick.org",
  }),
  T("Android Studio", "Developer Tools", {
    winget: "Google.AndroidStudio",
    url: "https://developer.android.com/studio",
    source: "developer.android.com",
  }),
  T("Visual Studio", "Developer Tools", {
    winget: "Microsoft.VisualStudio.Community",
    url: "https://visualstudio.microsoft.com/downloads/",
    source: "visualstudio.microsoft.com",
  }),
  T("MongoDB", "Databases", {
    cmd: "mongod",
    winget: "MongoDB.Server",
    url: "https://www.mongodb.com/try/download/community",
    source: "mongodb.com",
  }),
  T("MySQL", "Databases", {
    cmd: "mysql",
    winget: "Oracle.MySQL",
    url: "https://dev.mysql.com/downloads/",
    source: "mysql.com",
  }),
  T("MariaDB", "Databases", {
    cmd: "mariadb",
    winget: "MariaDB.Server",
    url: "https://mariadb.org/download/",
    source: "mariadb.org",
  }),
  T("Whisper.cpp", "AI Runtimes", {
    // Where it lives (the install index reads this): comes with FRIDAY's own whisper.cpp under the FRIDAY folder.
    home: "friday-root",
    cmd: "whisper-cli",
    url: "https://github.com/ggml-org/whisper.cpp",
    source: "github.com/ggml-org",
    latest: { kind: "github", ref: "ggml-org/whisper.cpp" },
    manual: "build from the whisper.cpp repository — no unattended Windows package",
    // The same engine FRIDAY unpacks for herself from the pinned release.
    installVia: "whisper.cpp",
    noUninstall: true,
  }),
  T("AMD ROCm", "GPU Support", {
    // `rocminfo` exists only in Linux ROCm. On Windows AMD ships the HIP SDK: its installer sets HIP_PATH and puts
    // hipInfo.exe in <HIP_PATH>\bin (Program Files\AMD\ROCm\<version>).
    ...(WIN ? { detect: () => detectHipSdk() } : { cmd: "rocminfo" }),
    requirements: { gpu: "amd", recommended: false },
    url: "https://www.amd.com/en/products/software/rocm.html",
    source: "amd.com",
    manual:
      "On Windows ROCm is AMD's HIP SDK installer from amd.com, for supported Radeon and Ryzen AI hardware only; HIP SDK 7 does not run programs built for 6.x",
  }),
  T("OpenCL Runtime", "GPU Support", {
    file: WIN ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "OpenCL.dll") : null,
    builtin: true,
    url: "https://www.khronos.org/opencl/",
    source: "GPU driver",
  }),
  T("TensorRT", "GPU Support", {
    pipDist: "tensorrt",
    pip: "tensorrt",
    url: "https://developer.nvidia.com/tensorrt",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "tensorrt" },
    requirements: { gpu: "nvidia" },
  }),
  T("Segment Anything", "Computer Vision", {
    pipDist: "segment-anything-py",
    pip: "segment-anything-py",
    url: "https://github.com/facebookresearch/segment-anything",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "segment-anything-py" },
  }),
  T("MCP server/client", "Automation", {
    pipDist: "mcp",
    pip: "mcp",
    url: "https://modelcontextprotocol.io/",
    source: "pypi.org",
    latest: { kind: "pypi", ref: "mcp" },
  }),
];

/**
 * Catalog rows whose display name differs from the real component id above.
 * One component, one installer — the alias keeps the UI name working without
 * a second, duplicate tool definition.
 */
const CATALOG_ALIAS = new Map([
  ["OpenCV", "OpenCV (Python)"],
  ["Accelerate", "accelerate"],
  ["Transformers", "transformers"],
  ["SentenceTransformers", "sentence-transformers"],
  ["ChromaDB", "chromadb"],
  ["uv", "uv (Python)"],
  ["Qdrant", "Qdrant (client)"],
  ["Redis", "Redis (Memurai)"],
  ["Redis (server)", "Redis (Memurai)"],
  ["PostgreSQL + pgvector", "PostgreSQL"],
  ["Android SDK + ADB", "Android Platform Tools (adb)"],
  ["Tesseract OCR engine", "Tesseract OCR"],
  // The agent kit's names (config/agent-toolkit.json, Chocolatey and Scoop) for two built-in rows: one row each.
  ["scrcpy", "scrcpy (phone screen mirroring)"],
  ["delta", "git-delta (diff viewer)"],
]);

/** Catalog names a real component answers for (one component, many rows). */
const DISPLAY_IDS = new Map();
for (const [shown, real] of CATALOG_ALIAS) {
  DISPLAY_IDS.set(real, [...(DISPLAY_IDS.get(real) || []), shown]);
}

/**
 * Tools FRIDAY unpacks from a pinned archive are the packs of
 * config/toolchain-manifest.json. The pack carries the pinned version and the
 * extra download hosts, so the tool row knows both without a second copy.
 */
const PACK_OF_TOOL = {
  "FRIDAY Python": "python-standalone",
  "FRIDAY Python embed": "python-embed",
  "FRIDAY pip bootstrap": "get-pip",
  "FRIDAY Node": "node-win",
  "whisper.cpp": "whisper-cpp",
  "ggml-base": "ggml-base",
  "ggml-tiny": "ggml-tiny",
  MinGit: "mingit",
  "Temurin JDK zip": "temurin-jdk",
  "FRIDAY GitHub CLI": "gh-cli",
  w64devkit: "w64devkit",
};
try {
  // The pack names the tool-sources row the tool is resolved from; its resolved version, address and digest come
  // from the build's record (toolchain-pack readRecord), which is the staged copy used only when the PC is offline.
  const packs = require("./toolchain-pack.cjs").readManifest().packs || [];
  for (const tool of TOOLS) {
    const pack = packs.find((p) => p.id === PACK_OF_TOOL[tool.id]);
    if (!pack) continue;
    tool.packId = pack.id;
    if (pack.version) tool.pinVersion = pack.version;
  }
} catch {
  /* a missing manifest leaves the rows without a pack: they resolve from their own tool-sources row */
}

/**
 * The installer addresses written in this file (and the pack manifest) when it loaded. Only these may bring their own
 * host past `config/download-hosts.json`; an address that came from a feed, a data file or a release answer never
 * does, so a remote answer cannot widen the allowlist.
 */
const PINNED_INSTALLER_URLS = new Set(
  TOOLS.flatMap((tool) => [directInstaller(tool)?.url, ...(tool.installerMirrors || [])]).filter(
    (url) => typeof url === "string" && /^https:\/\//i.test(url),
  ),
);
const installerExtraHosts = (url) => (PINNED_INSTALLER_URLS.has(String(url)) ? [String(url)] : []);

const TOOL_BY_ID = new Map(TOOLS.map((t) => [t.id, t]));
const BUILT_IN_COUNT = TOOLS.length;

/**
 * Programs two rows may share on purpose: CUDA runtime libraries and cuDNN install the same NVIDIA wheel set, Docker
 * Compose comes with Docker Desktop, and a few rows read one program for two jobs. Every other pair of rows sharing a
 * winget id, a command or a pip package is a duplicate.
 */
const SHARED_PROGRAMS = new Set(["docker", "nvidia-cudnn-cu12"]);

/** The key a row's program is known by: `winget:<id>`, `cmd:<name>`, `pip:<dist>` (lower case). Pure. */
function programKeys(tool) {
  const keys = [];
  if (tool?.winget) keys.push(`winget:${String(tool.winget).toLowerCase()}`);
  if (typeof tool?.cmd === "string" && tool.cmd && !SHARED_PROGRAMS.has(tool.cmd.toLowerCase()))
    keys.push(
      `cmd:${path
        .basename(tool.cmd)
        .toLowerCase()
        .replace(/\.exe$/, "")}`,
    );
  const dist = tool?.pipDist || tool?.pip;
  if (typeof dist === "string" && dist && !SHARED_PROGRAMS.has(dist.toLowerCase()))
    keys.push(`pip:${dist.toLowerCase().replace(/_/g, "-")}`);
  return keys;
}

/** The id of the first row in `rows` that is the same program as `tool`, or null. Pure. */
function builtInTwinOf(tool, rows) {
  const mine = new Set(programKeys(tool));
  if (!mine.size) return null;
  const twin = rows.find(
    (row) => row && row.id !== tool.id && programKeys(row).some((k) => mine.has(k)),
  );
  return twin ? twin.id : null;
}

/** The ids an extension may not reuse, and the categories it may choose from. */
function extensionContext() {
  const builtIn = TOOLS.slice(0, BUILT_IN_COUNT);
  const taken = new Set(builtIn.map((tool) => tool.id));
  for (const alias of CATALOG_ALIAS.keys()) taken.add(alias);
  for (const id of extensionReport.tools) taken.add(id);
  return { categories: [...new Set(builtIn.map((tool) => tool.category))], taken };
}

/**
 * Tools described in config/install-extensions.json and the owner's install-extensions.user.json join the
 * catalog here (electron/install-extensions.cjs). The files are read again only when they change; a removed
 * entry leaves on the next scan. Built-in tools are never replaced.
 */
let extensionStamp = null;
let extensionReport = { tools: [], problems: [] };
function syncExtensions(root) {
  try {
    const ext = require("./install-extensions.cjs");
    const taken = new Set(TOOLS.slice(0, BUILT_IN_COUNT).map((t) => t.id));
    for (const alias of CATALOG_ALIAS.keys()) taken.add(alias);
    const loaded = ext.loadExtensions({
      shippedFile: require("./resource-paths.cjs").resolveConfigFile(ext.FILE_NAME),
      root,
      categories: [...new Set(TOOLS.slice(0, BUILT_IN_COUNT).map((t) => t.category))],
      taken,
    });
    if (loaded.stamp === extensionStamp) return extensionReport;
    extensionStamp = loaded.stamp;
    TOOLS.length = BUILT_IN_COUNT;
    for (const id of [...TOOL_BY_ID.keys()]) {
      if (!TOOLS.slice(0, BUILT_IN_COUNT).some((t) => t.id === id)) TOOL_BY_ID.delete(id);
    }
    // An entry that names the same program as a built-in row (its winget id, command or pip package) would be a
    // second row for one program, counted twice: it is skipped with the row it repeats.
    const problems = [...loaded.problems];
    const accepted = [];
    for (const tool of loaded.tools) {
      const twin = builtInTwinOf(tool, [...TOOLS.slice(0, BUILT_IN_COUNT), ...accepted]);
      if (twin) {
        problems.push({ id: tool.id, reason: `the same program as the row "${twin}"` });
        continue;
      }
      accepted.push(tool);
    }
    for (const tool of accepted) {
      TOOLS.push(tool);
      TOOL_BY_ID.set(tool.id, tool);
    }
    overlayToolkitLocations(TOOLS);
    extensionReport = { tools: accepted.map((t) => t.id), problems };
    // The scan cache predates the new list: read the machine again.
    lastDetect = { at: 0, tools: [], root: null };
  } catch {
    /* a broken extension file never breaks the built-in catalog */
  }
  return extensionReport;
}

/** The id Chocolatey and Scoop know a tool by: its own id, else the first catalog name it answers for that they know. */
function altManagerId(tool) {
  const alt = require("./alt-package-managers.cjs");
  if (!tool?.id || alt.managersFor(tool.id).length) return tool?.id;
  return (DISPLAY_IDS.get(tool.id) || []).find((name) => alt.managersFor(name).length) || tool.id;
}

/** Resolve either the real component id or the catalog display name. */
function toolById(id) {
  return TOOL_BY_ID.get(id) || TOOL_BY_ID.get(CATALOG_ALIAS.get(id)) || null;
}

/* ---------------------------------------------------------------- detection */

let pipFreeze = { at: 0, map: new Map() };
let wingetList = { at: 0, text: "" };

async function loadWingetList(force = false) {
  if (!WIN) return "";
  if (!force && Date.now() - wingetList.at < 30_000) return wingetList.text;
  const text =
    (await run(
      "winget",
      ["list", "--accept-source-agreements", "--disable-interactivity"],
      30_000,
    )) || "";
  wingetList = { at: Date.now(), text };
  return text;
}

/** Every winget id the catalog rows name (built-in and extension rows). */
function knownWingetIds() {
  return TOOLS.map((t) => t && t.winget).filter((id) => typeof id === "string" && id);
}

function wingetPackage(tool, text) {
  if (!tool.winget || !text) return null;
  const lines = text.split(/\r?\n/);
  const line = lines.find((candidate) => {
    const at = candidate.indexOf(tool.winget);
    if (at < 0) return false;
    const next = candidate[at + tool.winget.length];
    return !next || /\s/.test(next);
  });
  if (line) {
    const tail = line.slice(line.indexOf(tool.winget) + tool.winget.length).trim();
    return { version: semver(tail) || null, path: "installed Windows package" };
  }
  // A narrow console shortens a long Id with "…" (Microsoft.VisualStudio.2022.Build…): a cell that is the start of
  // this id and already names the package past its publisher ("Publisher.P…") stands for it, unless it is also the
  // start of another catalog row's id (then it could be either package, and it answers for neither).
  const others = knownWingetIds().filter((other) => other !== tool.winget);
  for (const candidate of lines) {
    for (const match of candidate.matchAll(/(\S{6,})(…|\.\.\.)(?=\s|$)/g)) {
      if (!/^[^.\s]+\.[^.\s]/.test(match[1]) || !tool.winget.startsWith(match[1])) continue;
      if (others.some((other) => other.startsWith(match[1]))) continue;
      const tail = candidate.slice((match.index || 0) + match[0].length).trim();
      return { version: semver(tail) || null, path: "installed Windows package" };
    }
  }
  return null;
}

async function loadPipFreeze(force = false) {
  if (!force && Date.now() - pipFreeze.at < 30_000) return pipFreeze.map;
  const python = await resolvePython(path.join(__dirname, ".."));
  const out = python
    ? await run(python.exe, [...python.prefix, "-m", "pip", "list", "--format=freeze"], 25_000)
    : null;
  const map = new Map();
  if (out) {
    out.split(/\r?\n/).forEach((line) => {
      const [name, version] = line.split("==");
      if (name && version) map.set(name.trim().toLowerCase(), version.trim());
    });
  }
  pipFreeze = { at: Date.now(), map };
  return map;
}

function safeToolDir(id) {
  const clean = String(id || "tool").replace(/[^\w.-]+/g, "_");
  return clean || "tool";
}

/** Where a pinned zip is unpacked. The archive is not executed. */
function archiveInstallCommand(file, root, tool) {
  const dest = path.join(root || os.tmpdir(), "runtime", safeToolDir(tool?.id));
  return {
    dest,
    command: [process.execPath, ["-e", "process.exit(0)"]],
    bin: tool?.archiveBin || null,
  };
}

/**
 * After an unpack, the files a row renames (`archiveRename`: from -> to, both inside the unpacked folder). A name that
 * leaves the folder is ignored; a missing source is left alone (the program check says what is wrong).
 */
function renameUnpacked(dest, renames) {
  if (!renames || typeof renames !== "object") return;
  const base = path.resolve(dest);
  const inside = (rel) => {
    const target = path.resolve(base, String(rel));
    const fromRoot = path.relative(base, target);
    return fromRoot && !fromRoot.startsWith("..") && !path.isAbsolute(fromRoot) ? target : null;
  };
  for (const [from, to] of Object.entries(renames)) {
    const source = inside(from);
    const target = inside(to);
    if (!source || !target || !fs.existsSync(source)) continue;
    fs.rmSync(target, { force: true });
    fs.renameSync(source, target);
  }
}

/** Most one unpacked file may hold, and most a whole archive may unpack to (generous, but finite). */
const ZIP_ENTRY_MAX_BYTES = 2 * 1024 ** 3;
const ZIP_TOTAL_MAX_BYTES = 8 * 1024 ** 3;
const ZIP_MAX_ENTRIES = 200_000;

/**
 * Unpack a zip into dest. Entries that leave dest are skipped. A zip that would unpack to more than `maxEntryBytes`
 * in one file or `maxTotalBytes` in all (a zip bomb) is refused: the sizes the archive declares are checked before
 * anything is written, and the real output of each entry is capped while it inflates (a declared size can lie).
 */
function extractZip(file, dest, limits = {}) {
  const maxEntry =
    Number(limits.maxEntryBytes) > 0 ? Number(limits.maxEntryBytes) : ZIP_ENTRY_MAX_BYTES;
  const maxTotal =
    Number(limits.maxTotalBytes) > 0 ? Number(limits.maxTotalBytes) : ZIP_TOTAL_MAX_BYTES;
  const buf = fs.readFileSync(file);
  const base = path.resolve(dest);
  let written = 0;
  const tooBig = (what) => new Error(`the zip is refused: ${what}`);
  const place = (name, method, data) => {
    if (!name || name.endsWith("/")) return;
    const rel = name.replace(/\\/g, "/");
    if (rel.startsWith("/") || rel.split("/").includes("..")) return;
    const target = path.resolve(dest, rel);
    const fromRoot = path.relative(base, target);
    if (fromRoot.startsWith("..") || path.isAbsolute(fromRoot)) return;
    let bytes;
    if (method === 0) bytes = data;
    else if (method === 8) {
      try {
        bytes = zlib.inflateRawSync(data, {
          maxOutputLength: Math.max(1, Math.min(maxEntry, maxTotal - written)),
        });
      } catch (error) {
        if (error && error.code === "ERR_BUFFER_TOO_LARGE")
          throw tooBig(`${rel} unpacks to more than the limit`);
        throw error;
      }
    } else throw new Error(`unsupported zip method ${method}`);
    if (bytes.length > maxEntry) throw tooBig(`${rel} is larger than ${maxEntry} bytes`);
    written += bytes.length;
    if (written > maxTotal) throw tooBig(`it unpacks to more than ${maxTotal} bytes`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  };
  // The central directory at the end of the file always carries the real sizes;
  // a local header may say 0 and put them in a data descriptor after the data
  // (many vendor zips do), so the directory is the one to read.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd >= 0) {
    const count = buf.readUInt16LE(eocd + 10);
    if (count > ZIP_MAX_ENTRIES) throw tooBig(`it has ${count} entries`);
    let at = buf.readUInt32LE(eocd + 16);
    const entries = [];
    let declared = 0;
    for (let n = 0; n < count; n += 1) {
      if (buf.readUInt32LE(at) !== 0x02014b50) break;
      const method = buf.readUInt16LE(at + 10);
      const compSize = buf.readUInt32LE(at + 20);
      const rawSize = buf.readUInt32LE(at + 24);
      const nameLen = buf.readUInt16LE(at + 28);
      const extraLen = buf.readUInt16LE(at + 30);
      const commentLen = buf.readUInt16LE(at + 32);
      const localAt = buf.readUInt32LE(at + 42);
      const name = buf.slice(at + 46, at + 46 + nameLen).toString("utf8");
      at += 46 + nameLen + extraLen + commentLen;
      if (compSize === 0xffffffff || localAt === 0xffffffff)
        throw new Error("zip64 is not supported");
      if (rawSize > maxEntry) throw tooBig(`${name} declares ${rawSize} bytes`);
      declared += rawSize;
      if (declared > maxTotal) throw tooBig(`it declares more than ${maxTotal} bytes in all`);
      const dataAt = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
      entries.push([name, method, dataAt, compSize]);
    }
    for (const [name, method, dataAt, compSize] of entries)
      place(name, method, buf.slice(dataAt, dataAt + compSize));
    return;
  }
  // No directory: walk the local headers (archives FRIDAY writes itself).
  let offset = 0;
  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    if (buf.readUInt16LE(offset + 6) & 0x8) throw new Error("zip data descriptor is not supported");
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buf.slice(nameStart, nameStart + nameLen).toString("utf8");
    const dataStart = nameStart + nameLen + extraLen;
    place(name, method, buf.slice(dataStart, dataStart + compSize));
    offset = dataStart + compSize;
  }
}

/**
 * The program of a tool whose install does not land on this process's PATH: the folders its record names (Program
 * Files\LibreOffice\program), winget's link folder and the winget package folders (`Packages\<id>_*`, with a `bin`
 * below). The first program that exists, or null. `deps`: { env, exists, readdir } for the tests.
 */
/**
 * The real paths a probe path with a `*` folder stands for (`C:\\Ruby*-x64\\bin\\ruby.exe`, `%ProgramFiles%\\ImageMagick*`),
 * newest series first (Ruby40-x64 before Ruby34-x64), so a fresh install of a new series is found before an old copy.
 * A path with no `*` is returned as it is. `readdir(dir) -> names` is injectable for tests. Never throws.
 */
function probeCandidates(file, readdir = null) {
  const text = String(file || "");
  if (!text.includes("*")) return text ? [text] : [];
  const list =
    readdir ||
    ((dir) =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name));
  const parts = text.split(/[\\/]+/);
  let bases = [/^[A-Za-z]:$/.test(parts[0]) ? `${parts[0]}\\` : parts[0] || "\\"];
  for (const part of parts.slice(1)) {
    if (!part.includes("*")) {
      bases = bases.map((base) => path.win32.join(base, part));
      continue;
    }
    const rx = new RegExp(
      `^${part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
      "i",
    );
    const next = [];
    for (const base of bases) {
      let names = [];
      try {
        names = list(base).filter((name) => rx.test(name));
      } catch {
        names = [];
      }
      names.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      for (const name of names) next.push(path.win32.join(base, name));
    }
    bases = next;
    if (!bases.length) return [];
  }
  return bases;
}

/**
 * One scan probes every catalogue row: the winget roots (settings.json) and the package-root listings are read once per
 * 5 s, not once per row. Only used when the caller injects nothing (the tests inject their own readers).
 */
let wingetScanMemo = { at: 0, roots: null, lists: new Map() };
function wingetScanState() {
  if (!wingetScanMemo.roots || Date.now() - wingetScanMemo.at > 5000)
    wingetScanMemo = {
      at: Date.now(),
      roots: require("./managed-path.cjs").wingetRoots(),
      lists: new Map(),
    };
  return wingetScanMemo;
}
function forgetWingetScan() {
  wingetScanMemo = { at: 0, roots: null, lists: new Map() };
}
function memoReaddir(dir) {
  const memo = wingetScanState();
  if (!memo.lists.has(dir)) {
    let names = null;
    try {
      names = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      names = null;
    }
    memo.lists.set(dir, names);
  }
  const names = memo.lists.get(dir);
  if (!names) throw new Error(`not a folder: ${dir}`);
  return names;
}

function locateInstalledProgram(tool, deps = {}) {
  const env = deps.env || process.env;
  const exists = deps.exists || fs.existsSync;
  const names =
    Array.isArray(tool.probeNames) && tool.probeNames.length
      ? tool.probeNames
      : [WIN && !/\.[A-Za-z]{2,4}$/.test(String(tool.cmd)) ? `${tool.cmd}.exe` : String(tool.cmd)];
  for (const file of tool.fallbackBins || [])
    for (const candidate of probeCandidates(file, deps.readdir || null))
      if (exists(candidate)) return candidate;
  const managedPath = require("./managed-path.cjs");
  // winget's link folders and package roots: user and machine scope, or the roots the owner set in winget's settings.
  const injected = Boolean(deps.env || deps.readWingetSettings || deps.readdir);
  const winget = injected
    ? managedPath.wingetRoots({ env, readJson: deps.readWingetSettings || null })
    : wingetScanState().roots;
  const dirs = [
    ...winget.links,
    ...managedPath.wingetPackageFoldersIn(
      tool.winget,
      winget.packages,
      deps.readdir || (injected ? null : memoReaddir),
    ),
  ];
  for (const dir of dirs) {
    for (const name of names) {
      const file = path.join(dir, name);
      if (exists(file)) return file;
    }
  }
  // App Paths: where Windows itself finds a program an installer registered without touching PATH (LibreOffice, VLC).
  const appPaths =
    deps.appPaths || (WIN ? require("./registry-read.cjs").peekAppPaths() : new Map());
  for (const name of names) {
    const file = appPaths.get(String(name).toLowerCase());
    if (file && exists(file)) return file;
  }
  return null;
}

/**
 * The program setup recorded for `tool` (`tool:<id>` in the setup ledger, status ok), when it is still on disk. The
 * ledger reader belongs to electron/install-inventory.cjs (`setupRecords(root)`); while that reader is absent this
 * answers null. A recorded folder is searched for the row's program names (and its bin folder). Read once per root
 * and scan (5 s), never throws.
 */
let setupRecordsMemo = { root: "", at: 0, records: null };
function setupRecordedProgram(tool, root, deps = {}) {
  try {
    const exists = deps.exists || fs.existsSync;
    let records = deps.records;
    if (!records) {
      const inventory = require("./install-inventory.cjs");
      if (typeof inventory.setupRecords !== "function") return null;
      if (setupRecordsMemo.root !== root || Date.now() - setupRecordsMemo.at > 5000)
        setupRecordsMemo = { root, at: Date.now(), records: inventory.setupRecords(root) || {} };
      records = setupRecordsMemo.records;
    }
    // install-inventory's reader answers `{ found, stale, records: Map }`; a stale ledger (another PC's) is not trusted.
    // A plain `{ "<key>": record }` object is read as is.
    if (records && records.stale) return null;
    const key = `tool:${tool.id}`;
    const record = !records
      ? null
      : records.records instanceof Map
        ? records.records.get(key)
        : records[key];
    if (!record || record.status !== "ok" || typeof record.path !== "string" || !record.path)
      return null;
    if (!exists(record.path)) return null;
    let isDir = false;
    try {
      isDir = (deps.isDir || ((p) => fs.statSync(p).isDirectory()))(record.path);
    } catch {
      isDir = false;
    }
    if (!isDir) return record.path;
    const names =
      Array.isArray(tool.probeNames) && tool.probeNames.length
        ? tool.probeNames
        : [
            WIN && !/\.[A-Za-z]{2,4}$/.test(String(tool.cmd))
              ? `${tool.cmd}.exe`
              : String(tool.cmd),
          ];
    for (const dir of [record.path, path.join(record.path, "bin")])
      for (const name of names) {
        const file = path.join(dir, name);
        if (exists(file)) return file;
      }
    return null;
  } catch {
    return null;
  }
}

async function probeTool(tool, freeze, installedPackages = "", root = "") {
  // Components with a real machine-level detector (registry, optional Windows
  // feature, packaged executable) decide their own state.
  if (typeof tool.detect === "function") {
    let found = null;
    try {
      found = await tool.detect({ root, freeze });
    } catch (err) {
      found = { installed: false, status: "Error", note: String(err && err.message) };
    }
    return {
      id: tool.id,
      category: tool.category,
      installed: Boolean(found.installed),
      version: found.version || null,
      path: found.path || null,
      source: tool.source,
      url: tool.url,
      manager: tool.winget ? "winget" : tool.npm ? "npm" : tool.pip ? "pip" : "vendor",
      required: Boolean(tool.required),
      manual: found.manual || tool.manual || null,
      status: found.status || (found.installed ? "Ready" : "Missing"),
      // A feature this Windows edition cannot have (Windows Sandbox on Home) is not a failed install.
      ...(found.unsupported ? { unsupported: true } : {}),
      ...(found.note ? { note: found.note } : {}),
      // Another distribution provides this row's module (the GPU build of ONNX Runtime for the CPU row).
      ...(found.providedBy ? { providedBy: found.providedBy, build: found.build || "" } : {}),
    };
  }
  if (tool.pythonStdlib) {
    const python = await resolvePython(path.join(__dirname, ".."));
    const out = python
      ? await run(
          python.exe,
          [
            ...python.prefix,
            "-c",
            `import ${tool.pythonStdlib};print(getattr(${tool.pythonStdlib}, '__version__', '1.0'))`,
          ],
          8000,
        )
      : null;
    return {
      id: tool.id,
      category: tool.category,
      installed: Boolean(out),
      version: semver(out) || (out ? "1.0" : null),
      path: out ? python.executable : null,
      source: tool.source,
      url: tool.url,
      manager: "builtin",
      required: Boolean(tool.required),
      manual: tool.manual || null,
      status: out ? "Ready" : "Missing",
    };
  }
  if (tool.pipDist) {
    const version = freeze.get(tool.pipDist.toLowerCase()) || null;
    return {
      id: tool.id,
      category: tool.category,
      installed: Boolean(version),
      version,
      path: version ? "site-packages" : null,
      source: tool.source,
      url: tool.url,
      manager: "pip",
      required: Boolean(tool.required),
      manual: tool.manual || null,
      status: version ? "Ready" : "Missing",
    };
  }
  // Some components are files Windows installs rather than commands on PATH.
  if (tool.file) {
    const present = Boolean(tool.file) && fs.existsSync(tool.file);
    const read = present ? await windowsVersionOf(tool) : null;
    return {
      id: tool.id,
      category: tool.category,
      installed: present,
      version: read?.version || null,
      path: present ? tool.file : null,
      source: tool.source,
      url: tool.url,
      manager: tool.winget ? "winget" : "vendor",
      required: Boolean(tool.required),
      manual: tool.manual || null,
      status: present ? "Ready" : "Missing",
    };
  }
  let markerBin = null;
  if ((tool.archiveBin || tool.programRequired) && root) {
    const managed = require("./managed-install.cjs");
    // A `*` in the program path is the folder the archive made (it carries the version).
    const bin = concreteBin(managed.toolRoot(root, tool), tool.archiveBin);
    const found = managed.installedBin(
      root,
      bin === tool.archiveBin ? tool : { ...tool, archiveBin: bin },
    );
    // A program a package manager placed (marker source "winget") is a location, not a copy of FRIDAY's: it is run for
    // its real version below.
    if (found?.marker?.source === "winget") markerBin = found.bin;
    else if (found) {
      return {
        id: tool.id,
        category: tool.category,
        installed: true,
        version: found.version,
        path: found.bin,
        source: tool.source,
        url: tool.url,
        manager: "vendor",
        required: Boolean(tool.required),
        manual: tool.manual || null,
        status: "Ready",
      };
    }
  }
  let bin = markerBin || (tool.cmd ? await which(tool.cmd) : null);
  let command = markerBin || tool.cmd;
  if (!bin && Array.isArray(tool.fallbackBins)) {
    const found = tool.fallbackBins
      .flatMap((file) => probeCandidates(file))
      .find((file) => fs.existsSync(file));
    if (found) {
      bin = found;
      command = found;
    }
  }
  // A winget or MSI install puts the program where this process's PATH does not look yet (WinGet\\Links, a package
  // folder, Program Files\\LibreOffice\\program): it is looked for there, so the scan and the job agree.
  // App Paths and the machine winget roots are read the same way, for every row with a command.
  if (!bin && tool.cmd) {
    const located = locateInstalledProgram(tool);
    if (located) {
      bin = located;
      command = located;
    }
  }
  // Last, where setup recorded it put the program (the setup ledger, read through electron/install-inventory.cjs):
  // a tool setup installed is found where it is and never offered for download again.
  if (!bin && tool.cmd && root) {
    const recorded = setupRecordedProgram(tool, root);
    if (recorded) {
      bin = recorded;
      command = recorded;
    }
  }
  const packageHit = !bin && !tool.requireCommand ? wingetPackage(tool, installedPackages) : null;
  if (packageHit && tool.programRequired) {
    // The package list names the package, but nothing that runs was found: not installed, whatever the list says.
    return {
      id: tool.id,
      category: tool.category,
      installed: false,
      version: packageHit.version || null,
      path: null,
      source: tool.source,
      url: tool.url,
      manager: "winget",
      required: Boolean(tool.required),
      manual: tool.manual || null,
      status: "Missing",
      note: "the Windows package is listed, but its program was not found",
    };
  }
  let version = packageHit?.version || null;
  let status = bin || packageHit ? "Ready" : "Missing";

  if ((bin || packageHit) && tool.versionProbe && !version) {
    // A presence-only row reads its real version from Windows itself (registry, vswhere, the MSIX package).
    version = (await windowsVersionOf(tool))?.version || null;
  }
  if (bin && !tool.noVersionProbe) {
    let out = await run(command, tool.args || ["--version"], 8000);
    // A GUI-subsystem launcher (soffice.exe) prints nothing to a pipe; its console twin (soffice.com) does.
    for (const name of out ? [] : tool.probeNames || []) {
      const twin = path.join(path.dirname(String(command)), name);
      if (twin === command || !fs.existsSync(twin)) continue;
      out = await run(twin, tool.args || ["--version"], 8000);
      if (out) break;
    }
    version = (tool.versionPattern && tool.versionPattern.exec(out || "")?.[1]) || semver(out);
    // A program found on disk is installed even when it says nothing about its version.
    if (!version && !out) status = tool.programRequired ? "Ready" : "Error";
    if (tool.requireCommand && !out) {
      // The launcher exists but runs nothing (rustup without a toolchain): not installed.
      return {
        id: tool.id,
        category: tool.category,
        installed: false,
        version: null,
        path: bin,
        source: tool.source,
        url: tool.url,
        manager: tool.winget ? "winget" : "vendor",
        required: Boolean(tool.required),
        manual: tool.manual || null,
        status: "Error",
        note: "the launcher is installed but has no working toolchain",
      };
    }
  }

  if (bin && tool.service) {
    const alive = await ping(tool.service);
    status = alive ? "Running" : "Ready";
  }
  return {
    id: tool.id,
    category: tool.category,
    installed: Boolean(bin || packageHit),
    version,
    path: bin || packageHit?.path || null,
    source: tool.source,
    url: tool.url,
    manager: tool.winget ? "winget" : tool.npm ? "npm" : tool.pip ? "pip" : "vendor",
    required: Boolean(tool.required),
    manual: tool.manual || null,
    status,
  };
}

/**
 * Reachability through the same network stack provider calls use (Chromium in
 * the app: system proxy and Windows certificates). Node's bare fetch ignores
 * both and called an online PC offline.
 */
async function ping(url, timeout = 1200, { anyAnswer = false } = {}) {
  const { fetchCompat } = require("./net-fetch.cjs");
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeout);
  try {
    const res = await fetchCompat(url, { signal: c.signal });
    // A host that answers at all (403, 405, 503) proves the line works; only a service check needs a 2xx.
    return anyAnswer ? res.status > 0 : res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/** Online when any one of several independent hosts answers with any HTTP status (a 403 or 405 is still an answer). */
async function anyReachable(urls, timeout = 6000) {
  const results = await Promise.all(urls.map((url) => ping(url, timeout, { anyAnswer: true })));
  return results.some(Boolean);
}

async function pool(items, size, worker) {
  const out = [];
  let cursor = 0;
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await worker(items[i]);
    }
  });
  await Promise.all(runners);
  return out;
}

let detectInflight = null;
let lastDetect = { at: 0, tools: [], root: null };

/** Detect every catalog tool. Concurrent, de-duplicated, never blocks twice. */
/** The home a row declares itself or in its data file (the install index reads it), else null. */
const declaredHomeOf = (tool) => vendorSources.declaredHome(tool);

/** A scan result with the home of its row, when the row declares one. */
function withHome(tool, probe, root = "") {
  const home = declaredHomeOf(tool);
  const out = home ? { ...probe, home } : { ...probe };
  // A row that stays but is no longer developed says so on the row (DirectML), and an archived one (AutoGPTQ) names
  // its successor instead of offering updates.
  if (tool.notice) out.notice = String(tool.notice);
  if (tool.deprecated) {
    out.deprecated = true;
    out.notice = String(tool.deprecated.reason);
    if (tool.deprecated.successor) out.successor = String(tool.deprecated.successor);
  }
  // The version a Rollback would put back (recorded before FRIDAY's last update of this copy); absent when there is
  // none, so the page can disable Rollback with the reason instead of offering a job that cannot work.
  if (out.installed && root) {
    const target = rollbackTarget(tool, out.version, { root });
    if (target.ok) out.rollbackTo = target.previous;
  }
  return out;
}

async function detectTools({ force = false, root: rootArg, only = null, lean = false } = {}) {
  syncExtensions(rootArg ?? fridayPaths.root() ?? "");
  // A caller that needs a handful of tools (the build-time toolkit step) probes
  // just those and leaves the app's full-scan cache alone.
  if (Array.isArray(only) && only.length) {
    const want = new Set(only);
    const root = rootArg ?? fridayPaths.root() ?? "";
    // A name the agent kit uses for a built-in row (config/agent-toolkit.json "scrcpy", "delta": CATALOG_ALIAS) is the
    // real row's probe. Without it the row was never probed, read as missing, and setup and Doctor planned a download of
    // a tool that winget had installed long ago.
    const ids = new Set(TOOLS.map((t) => t.id));
    const real = new Set([...want].map((id) => (ids.has(id) ? id : CATALOG_ALIAS.get(id) || id)));
    const wanted = TOOLS.filter((t) => real.has(t.id));
    // What an install put on the registry PATH, and the folders it created, are seen BEFORE the probes, not by the next scan.
    await refreshProcessPath(root, { force: lean });
    // `lean` (one tool probed again right after its install): the direct probe runs alone, and `pip list` and
    // `winget list` are read only for a tool the direct probe did not find, so the lists are not scanned per install.
    let freeze = new Map();
    let installedPackages = "";
    if (!lean) {
      [freeze, installedPackages] = await Promise.all([
        loadPipFreeze(force),
        loadWingetList(force),
      ]);
    }
    const probed = await pool(wanted, 6, async (t) => {
      let found = await probeTool(t, freeze, installedPackages, root);
      if (lean && !found.installed && (t.winget || t.pipDist)) {
        const [again, listed] = await Promise.all([loadPipFreeze(force), loadWingetList(force)]);
        found = await probeTool(t, again, listed, root);
      }
      return withHome(t, found, root);
    });
    try {
      require("./managed-path.cjs").applyManagedPath(root, TOOLS);
    } catch {
      /* a PATH addition is a convenience */
    }
    // Each name asked for answers under that name (the alias row carries the real row's state, as in the full scan).
    const tools = probed.flatMap((p) => [
      ...(want.has(p.id) ? [p] : []),
      ...(DISPLAY_IDS.get(p.id) || [])
        .filter((id) => want.has(id) && !ids.has(id))
        .map((id) => ({ ...p, id, aliasOf: p.id })),
    ]);
    return { at: Date.now(), tools, root };
  }
  // FRIDAY's own installs live under <root>\runtime; without the root a tool she
  // unpacked there read "Missing" on every scan and was downloaded again.
  const root = rootArg ?? fridayPaths.root() ?? "";
  if (lastDetect.root !== root) force = true;
  if (!force && Date.now() - lastDetect.at < 15_000) return lastDetect;
  if (detectInflight) {
    // A forced scan (after an install or update) must not adopt a scan that
    // began before the change: wait for it, then read the machine again.
    const running = detectInflight;
    if (!force) return running;
    await running.catch(() => {});
    if (detectInflight) return detectInflight;
  }
  detectInflight = (async () => {
    await refreshProcessPath(root, { force: false });
    const [freeze, installedPackages] = await Promise.all([
      loadPipFreeze(force),
      loadWingetList(force),
    ]);
    const probed = await pool(TOOLS, 6, async (t) =>
      withHome(t, await probeTool(t, freeze, installedPackages, root), root),
    );
    // A component that several catalog rows share is reported once per row, so
    // every row carries the same real machine state instead of "Unknown".
    const tools = probed.flatMap((p) => {
      const shown = DISPLAY_IDS.get(p.id) || [];
      const aliases = shown.map((id) => ({ ...p, id, aliasOf: p.id }));
      return [{ ...p, alsoKnownAs: shown }, ...aliases];
    });

    lastDetect = { at: Date.now(), tools, root };
    try {
      require("./managed-path.cjs").applyManagedPath(root, TOOLS);
    } catch {
      /* a PATH addition is a convenience */
    }
    return lastDetect;
  })().finally(() => {
    detectInflight = null;
  });
  return detectInflight;
}

/** The real version of a presence-only Windows row (`tool.versionProbe`); null off Windows or when Windows does not say. */
async function windowsVersionOf(tool) {
  if (!WIN || !tool.versionProbe) return null;
  return require("./windows-versions.cjs").readVersion(tool.versionProbe, { run });
}

/* --------------------------------------------------------- latest versions */

const latestCache = new Map(); // id -> { at, version }
const LATEST_TTL = 30 * 60 * 1000;

/** JSON through the app's network stack (system proxy, Windows certificates). */
async function jsonFrom(url, headers = {}) {
  const { fetchCompat } = require("./net-fetch.cjs");
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 6000);
  try {
    const r = await fetchCompat(url, {
      signal: c.signal,
      headers: { "user-agent": "FRIDAY-InstallManager", ...headers },
    });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/**
 * The version a release tag carries. The row's `strip` (a prefix or regex removed first) and `tagPattern` (a regex
 * whose first group is the version) apply, as the vendor feed's github reader does; with neither, the leading dotted
 * number is the version. A tag can carry build words after the number (WinLibs: "16.2.0posix-23.1.3-14.0.0-ucrt-r3");
 * only the leading release number counts, or the installed 16.2.0 would look older than its own release. A tag with
 * no dot at all (stable-diffusion.cpp "master-NNN-hash", BtbN "latest") has no version unless `tagPattern` names it.
 */
function versionFromTag(tag, spec = {}) {
  let text = String(tag ?? "");
  if (!text) return null;
  try {
    if (spec.tagPattern) {
      const m = new RegExp(spec.tagPattern).exec(text);
      return m ? m[1] || m[0] : null;
    }
    if (spec.strip) text = text.replace(new RegExp(spec.strip, "g"), "");
  } catch {
    return null;
  }
  const lead = /\d+(?:\.\d+){1,3}/.exec(text);
  if (lead) return lead[0];
  // A row that strips the tag down to a build number ("master-641-abc1234" with strip "^master-") is compared as that integer.
  const build = spec.strip ? /^\d+/.exec(text) : null;
  return build ? build[0] : null;
}

/** One registry lookup from the registry's own host. */
async function latestFromSpec(spec) {
  if (spec.kind === "pinned") return spec.ref || null;
  if (spec.kind === "npm") {
    // npmjs.org is the registry's one official host; a third-party mirror can lag and answer an older "newest".
    return (await jsonFrom(`https://registry.npmjs.org/${spec.ref}/latest`))?.version || null;
  }
  if (spec.kind === "pypi") {
    return (await jsonFrom(`https://pypi.org/pypi/${spec.ref}/json`))?.info?.version || null;
  }
  if (spec.kind === "wheel-feed") {
    // A wheel PyPI does not carry (engine-install WHEEL_FEEDS): the newest final wheel of its official feed.
    const got = await require("./vendor-sources.cjs").resolveLatest(
      spec.ref,
      engineInstall.wheelSources(spec.ref),
    );
    return got?.ok && !got.pinned ? got.version : null;
  }
  if (spec.kind === "github") {
    const release = await require("./vendor-sources.cjs").githubRelease(spec.ref);
    return versionFromTag(release?.tag, spec);
  }
  return null;
}

/**
 * Installed packages that winget says have a newer version: Id -> available.
 * One `winget upgrade` answers for every winget-managed tool at once, and it is
 * the version `winget upgrade --id` would install, so "update available" and the
 * Update button agree.
 */
let wingetUpgradeCache = { at: 0, table: {} };
async function wingetUpgrades(force = false) {
  if (!WIN) return {};
  if (!force && Date.now() - wingetUpgradeCache.at < LATEST_TTL) return wingetUpgradeCache.table;
  const text = await run(
    "winget",
    // --include-unknown lists a package whose installed version winget cannot read; without it that package never
    // shows an update and its upgrade answers "no applicable upgrade" while the row stays outdated.
    ["upgrade", "--include-unknown", "--accept-source-agreements", "--disable-interactivity"],
    60_000,
  );
  const table = text ? require("./vendor-sources.cjs").parseWingetUpgrade(text) : {};
  wingetUpgradeCache = { at: Date.now(), table };
  return table;
}

/** The newest release of a row from its `install.source` record (config/agent-toolkit.json), or null. Never throws. */
async function latestFromToolkitSource(tool, context = {}) {
  try {
    const subject = toolkitRecordOf(tool)?.source;
    if (!subject) return null;
    const spec = typeof subject === "string" ? subject : { ...subject, id: tool.id };
    const root = context.root || (fridayPaths.hasRoot() ? fridayPaths.root() : "");
    const resolver = require("./pin-resolver.cjs");
    const opts = {
      ...(root ? { root } : {}),
      ...(context.runId ? { runId: context.runId } : {}),
      ...(context.fetchImpl ? { fetchImpl: context.fetchImpl } : {}),
    };
    const got = await resolver.resolve(spec, opts);
    return got?.ok && got.version ? String(got.version) : null;
  } catch {
    return null;
  }
}

/**
 * The newest release of a row from the source chain of its data file (config/tool-sources): the same answer the
 * install side (`withResolvedPin`, `planRowDownload`, the pin resolver) uses, so the Install Manager, the setup plan and
 * the download name one "newest". The shared feed store keeps the ETag and the last answer, so a repeat asks with
 * If-None-Match. A pinned answer is not a release newer than anything, so it is never returned. Never throws.
 */
async function latestFromRowChain(tool, context = {}) {
  try {
    const vendor = require("./vendor-sources.cjs");
    const options = { toolSources: context.toolSources };
    if (!vendor.rowSpec(tool.id, options)) return null;
    const sources = vendor.chainFor(tool, options);
    if (!sources.some((s) => s && s.kind !== "pinned")) return null;
    const root = context.root || (fridayPaths.hasRoot() ? fridayPaths.root() : "");
    const got = await vendor.resolveLatest(tool.id, sources, {
      ...(context.fetchImpl ? { fetchImpl: context.fetchImpl } : {}),
      ...(root ? { store: vendor.storeFor(root) } : {}),
    });
    return got?.ok && !got.pinned && got.version ? String(got.version) : null;
  } catch {
    return null;
  }
}

/**
 * The newest version of one tool, from the first source that answers: its own
 * registry (npm, PyPI, GitHub), the vendor's release feed, the row's data file chain, then winget.
 */
async function latestFor(tool, context = {}) {
  const hit = latestCache.get(tool.id);
  if (hit && Date.now() - hit.at < LATEST_TTL) return hit.version;
  let version = null;
  try {
    const vendor = require("./vendor-sources.cjs");
    // The GitHub release answers and the vendor feed pages are asked with the stored ETag (a 304 costs no body or quota).
    const etagRoot = context.root || (fridayPaths.hasRoot() ? fridayPaths.root() : "");
    if (etagRoot) vendor.useEtagRoot(etagRoot);
    if (tool.latest) version = await latestFromSpec(tool.latest);
    if (!version && vendor.hasFeed(tool.id))
      version = (await vendor.resolveFeed(tool.id))?.version || null;
    // A row whose official source is declared once in config/agent-toolkit.json (the setup record) answers the
    // Install Manager from the same place; the resolver keeps its own run and freshness cache, so no extra fetch happens.
    if (!version) version = await latestFromToolkitSource(tool, context);
    // The data file's chain is what the install side downloads from; winget (which lags upstream) answers last.
    if (!version) version = await latestFromRowChain(tool, context);
    if (!version && tool.winget)
      version =
        vendor.wingetTableValue(context.wingetTable || {}, tool.winget, knownWingetIds()) || null;
  } catch {
    version = null;
  }
  if (version) latestCache.set(tool.id, { at: Date.now(), version });
  return version;
}

async function latestVersions({ force = false } = {}) {
  const vendor = require("./vendor-sources.cjs");
  // A refresh the owner asked for reads the sources again; the 30-minute memory is for the quiet background scan.
  if (force) {
    latestCache.clear();
    wingetUpgradeCache = { at: 0, table: {} };
  }
  const wingetTable = await wingetUpgrades().catch(() => ({}));
  const withSource = TOOLS.filter(
    (t) => t.latest || vendor.hasFeed(t.id) || t.winget || vendor.rowSpec(t.id),
  );
  const results = await pool(withSource, 5, async (t) => [
    t.id,
    await latestFor(t, { wingetTable }),
  ]);
  const map = Object.fromEntries(results.filter(([, v]) => v));
  // Shared components publish their version under every catalog row name too.
  for (const [real, shown] of DISPLAY_IDS) {
    if (map[real]) shown.forEach((id) => (map[id] = map[real]));
  }
  return map;
}

/** Start a tool's background service detached and wait briefly for it to answer. */
async function startService(tool, exe) {
  const [cmd, args] = tool.startAfter;
  try {
    // FRIDAY's recorded Ollama settings reach only the server FRIDAY starts; an owner's own variables win.
    let serveEnv = process.env;
    if (cmd === "ollama") {
      try {
        serveEnv = require("./ollama-env.cjs").ollamaServeEnv({
          root: fridayPaths.hasRoot() ? fridayPaths.root() : "",
        });
      } catch {
        serveEnv = process.env;
      }
    }
    // Through a hidden console on Windows: the service's own children (GPU discovery) open no windows.
    const started = await require("./hidden-process.cjs").spawnService(
      exe && fs.existsSync(exe) ? exe : cmd,
      args,
      { env: serveEnv },
    );
    if (!started.ok) return false;
  } catch {
    return false;
  }
  for (let i = 0; i < 10; i += 1) {
    if (await ping(tool.service, 1500)) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

/**
 * Repair the WinGet source in place.
 *
 * `winget source reset --force` + `winget source update` is exactly what the
 * error text used to ask the OWNER to type. FRIDAY runs it herself (elevated
 * when needed) so an install like Redis/Memurai does not stop on a manual step.
 */
async function repairedWingetSource(id, action, emit) {
  if (!WIN) return false;
  emit({ id, action, phase: "Running", line: "repairing the WinGet source (reset + update)" });
  try {
    const elevate = !(await isElevated());
    const runOne = async (args) => {
      const [cmd, cmdArgs] = elevate ? elevatedCommand("winget", args) : ["winget", args];
      return run(cmd, cmdArgs, 180_000);
    };
    await runOne(["source", "reset", "--force"]);
    await runOne(["source", "update"]);
    const health = await wingetHealth();
    emit({
      id,
      action,
      phase: "Running",
      line: health.available
        ? "WinGet source repaired — retrying the install"
        : `WinGet source still unavailable — ${health.reason}`,
    });
    return health.available;
  } catch (error) {
    emit({
      id,
      action,
      phase: "Running",
      line: `WinGet source repair failed: ${String(error.message || error)}`,
    });
    return false;
  }
}

/* ------------------------------------------------------------------- jobs */

const jobs = new Map(); // key `${id}:${action}` -> child process

/** winget's "no applicable installer" (0x8A150010): the manifest has no installer for the scope or architecture asked. */
const WINGET_NO_APPLICABLE_INSTALLER = 2316632080;

/**
 * Does a winget install of this row ask for the per-user installer (`--scope user`)? Only a row that does not live
 * machine-wide: not `machineWide` (Python, Node.js, Git), not `elevate`, not home `machine`, and not a toolkit record
 * marked `uac` or home `machine`. A manifest with no per-user installer answers 0x8A150010 and the job asks once more
 * without a scope (`relaxedWingetCommand`). An update never names a scope: winget upgrades the copy where it is.
 */
function wingetUserScope(tool) {
  if (!tool?.winget || tool.machineWide || tool.elevate || tool.home === "machine") return false;
  if (Array.isArray(tool.wingetArgs) && tool.wingetArgs.length) return false;
  const entry = toolkitEntryOf(tool);
  if (entry && (entry.uac === true || entry.home === "machine")) return false;
  const record = entry?.install || null;
  if (record && (record.home === "machine" || record.uac === true)) return false;
  return true;
}

/** The `--custom <switches>` pairs of a row's wingetArgs (the switches added to the installer's own), in order. Pure. */
function wingetCustomArgs(tool) {
  const args = Array.isArray(tool?.wingetArgs) ? tool.wingetArgs : [];
  const out = [];
  for (let i = 0; i < args.length - 1; i += 1)
    if (args[i] === "--custom") out.push("--custom", String(args[i + 1]));
  return out;
}

/**
 * The one easier winget command to try after an answer that a stricter argv caused, or null. Pure.
 * - 0x8A150010 (no applicable installer) after `--scope user`: the same command with no scope.
 * - 0x8A150014 (no package found) after `--exact`: an install or upgrade without `--exact` (an id whose letter case
 *   differs from the manifest). An uninstall keeps `--exact` and drops only `--source winget` (a copy that winget
 *   correlates only by its Programs and Features entry): an uninstall that matched by substring could remove another
 *   package (Gyan.FFmpeg.Essentials for Gyan.FFmpeg).
 */
function relaxedWingetCommand(cmd, code) {
  if (!Array.isArray(cmd) || cmd[0] !== "winget" || !Array.isArray(cmd[1])) return null;
  const args = cmd[1];
  const without = (list, flag, withValue) => {
    const at = list.indexOf(flag);
    if (at < 0) return list;
    return [...list.slice(0, at), ...list.slice(at + (withValue ? 2 : 1))];
  };
  if (code === WINGET_NO_APPLICABLE_INSTALLER && args.includes("--scope")) {
    return { cmd: ["winget", without(args, "--scope", true)], why: "no per-user installer" };
  }
  if (code === WINGET_NOT_MANAGED && args[0] === "uninstall") {
    if (!args.includes("--source")) return null;
    return { cmd: ["winget", without(args, "--source", true)], why: "any winget source" };
  }
  if (code === WINGET_NOT_MANAGED && args.includes("--exact")) {
    return { cmd: ["winget", without(args, "--exact", false)], why: "id matched without --exact" };
  }
  return null;
}

async function commandFor(tool, action, opts = {}) {
  const winget = tool.winget;
  if (action === "uninstall" && tool.noUninstall) return null;
  if (typeof tool.customCommand === "function" && action !== "uninstall") {
    return tool.customCommand(action, opts);
  }
  if (action === "uninstall") {
    // `--exact`: an id that is the prefix of another package (Gyan.FFmpeg, Gyan.FFmpeg.Essentials) never removes the
    // wrong one. Microsoft's documented form is `--id <id> -e --source winget`.
    if (winget)
      return [
        "winget",
        [
          "uninstall",
          "--id",
          winget,
          "--exact",
          "--silent",
          "--accept-source-agreements",
          "--disable-interactivity",
          "--source",
          "winget",
        ],
      ];
    if (tool.npm) return [WIN ? "npm.cmd" : "npm", ["uninstall", "-g", tool.npm]];
    if (tool.dotnetTool) return ["dotnet", ["tool", "uninstall", "--global", tool.dotnetTool]];
    if (tool.pip) {
      const python = await resolvePython(path.join(__dirname, ".."));
      return python
        ? [python.exe, [...python.prefix, "-m", "pip", "uninstall", "-y", tool.pip]]
        : null;
    }
    return null;
  }
  if (winget) {
    const base = [
      "install",
      "--id",
      winget,
      "--exact",
      "--silent",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
      "--source",
      "winget",
    ];
    base.push(...(tool.wingetArgs || []));
    // A fresh install of a row that does not live machine-wide asks for the per-user installer first (no UAC prompt).
    if (action === "install" && wingetUserScope(tool)) base.push("--scope", "user");
    // A row that must never be replaced by winget's uninstall-then-install (Node.js) has no winget update: the job goes
    // on to the official installer of its vendor feed.
    if (action === "update" && tool.noWingetUpgrade) return null;
    if (action === "update")
      return [
        "winget",
        [
          "upgrade",
          "--id",
          winget,
          "--exact",
          "--include-unknown",
          "--silent",
          "--accept-package-agreements",
          "--accept-source-agreements",
          "--disable-interactivity",
          "--source",
          "winget",
          // The installer's own extra switches (`--custom`, Tesseract's /LANGUAGES=hin) go with an upgrade too: an upgrade
          // runs the same installer. An `--override` (VS Build Tools) replaces every switch and is not repeated here.
          ...wingetCustomArgs(tool),
        ],
      ];
    if (action === "repair") return ["winget", [...base, "--force"]];
    return ["winget", base];
  }
  if (tool.npm)
    return [
      WIN ? "npm.cmd" : "npm",
      ["install", "-g", action === "update" ? `${tool.npm}@latest` : tool.npm],
    ];
  if (tool.pip) {
    if (voiceInstall.blockedPip(tool.manual)) return null;
    const python = opts.python || (await pythonForPip());
    if (!python) return null;
    const args = [...python.prefix, "-m", "pip", "install", "--prefer-binary"];
    if (action === "update") args.push("--upgrade");
    if (action === "repair") args.push("--force-reinstall");
    // Wheels that only exist on a vendor index (CUDA PyTorch, for example).
    if (tool.pipIndex) args.push("--index-url", opts.pipIndex || tool.pipIndex);
    // Hardware-specific wheel index chosen by the tool's own strategy
    // (llama-cpp-python CUDA builds, for example).
    if (opts.extraIndex) args.push("--extra-index-url", opts.extraIndex);
    args.push(tool.pip);
    return pipInstallCommand(python, args);
  }

  return null;
}

/**
 * A `python -m pip install` command of a row. It carries its Python (not enumerable, so the command still reads and
 * compares as `[exe, args]`) and the Install Manager guards it when it runs (guardPipCommand).
 */
function pipInstallCommand(python, args) {
  const cmd = [python.exe, args];
  Object.defineProperty(cmd, "pipPython", { value: python, enumerable: false });
  return cmd;
}

/**
 * Right before a row's pip install runs: with a GPU or DirectML build of ONNX Runtime in the venv, the install is kept
 * clear of the CPU onnxruntime wheel (supertonic, onnx-asr, moonshine-voice, piper-tts and faster-whisper declare it), and
 * `restore()` after the run puts the GPU build back if the CPU wheel landed beside it anyway. The guard is the one every
 * pip road shares (electron/kernel-deps.cjs). Any other command comes back as it is. `refused` (a reason) when the venv
 * could not be read at all: the caller runs nothing. `deps` (tests): the guard's `capture`, `run`, `fsx`, `engines`,
 * `ledger` and `readDistInfo`. Never throws.
 */
async function guardPipCommand(cmd, { root, log = () => {}, what = "", deps = {} } = {}) {
  const python = cmd?.pipPython;
  const none = { cmd, restore: async () => {} };
  if (!python) return none;
  try {
    const kernelDeps = require("./kernel-deps.cjs");
    const lead = [...(python.prefix || []), "-m", "pip", "install"];
    const args = cmd[1].slice(lead.length);
    const guard = await kernelDeps.guardPipInstallArgs({ ...deps, python, args, log, what, root });
    // The venv could not be read at all: nothing runs, the job reports why.
    if (guard.refuse) return { ...none, refused: guard.reason };
    if (!guard.before.gpu.length) return none;
    // Everything else is in place already: the row's own package is asked with --no-deps (pip says it is satisfied).
    const next = guard.nothing ? [...args, "--no-deps"] : guard.args;
    return {
      cmd: next === args ? cmd : pipInstallCommand(python, [...lead, ...next]),
      restore: () =>
        kernelDeps
          .restoreGpuOnnxRuntime({ ...deps, python, before: guard.before, root, log })
          .catch(() => ({ restored: false })),
    };
  } catch {
    return none;
  }
}

/* ------------------------------------------------------------- elevation */
let elevated = null;

/** True when FRIDAY already runs with administrator rights. */
async function isElevated() {
  if (elevated !== null) return elevated;
  if (!WIN) {
    elevated = typeof process.getuid === "function" ? process.getuid() === 0 : false;
    return elevated;
  }
  const out = await run("net", ["session"], 4000);
  elevated = Boolean(out !== null && !/access is denied/i.test(out));
  return elevated;
}

/**
 * Re-issue a command through a UAC prompt. FRIDAY itself stays a normal
 * (asInvoker) process; only the installers that genuinely need administrator
 * rights ask for them, one at a time.
 */
/**
 * Windows batch launchers (`npm.cmd`, `yarn.cmd`, …) are not executables:
 * since Node 20 `spawn` refuses them without a shell (EINVAL), which is why
 * npm-based installs such as n8n failed instantly with no output. Route those
 * through the command processor while every real .exe still spawns directly.
 */
/** Run a command with administrator rights (one UAC prompt); resolves {ok, error}. */
function runElevated(cmd, args) {
  return new Promise((resolve) => {
    const [exe, exeArgs] = elevatedCommand(cmd, args || []);
    let child;
    try {
      child = spawnCommand(exe, exeArgs);
    } catch (err) {
      resolve({ ok: false, error: String((err && err.message) || err) });
      return;
    }
    let output = "";
    child.stderr?.on("data", (chunk) => (output += String(chunk)));
    child.on("error", (err) => resolve({ ok: false, error: String(err.message) }));
    child.on("close", (code) =>
      resolve(
        code === 0
          ? { ok: true }
          : {
              ok: false,
              error: /canceled by the user|operation was canceled/i.test(output)
                ? "administrator approval was declined"
                : output.trim().slice(-200) || `exit code ${code}`,
            },
      ),
    );
  });
}

/**
 * Installers run without a keyboard: stdin is closed, so a "Do you want to
 * continue?" prompt can never wait for an answer nobody can type. Every
 * command below passes its own yes flags instead.
 */
/**
 * The .NET command line prints a welcome and telemetry text on its first run, sends usage data unless told not
 * to, and creates an ASP.NET Core HTTPS development certificate in the user's certificate store. A tool install
 * FRIDAY runs (`dotnet tool install`) needs none of that: no banner, no telemetry, no certificate.
 */
const DOTNET_QUIET = Object.freeze({
  DOTNET_NOLOGO: "1",
  DOTNET_CLI_TELEMETRY_OPTOUT: "1",
  DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
  DOTNET_GENERATE_ASPNET_CERTIFICATE: "false",
});

function childEnv(cmd, base = process.env) {
  const name = path.basename(String(cmd));
  if (/^dotnet(\.exe)?$/i.test(name)) return { ...base, ...DOTNET_QUIET };
  return /^python(3(\.\d+)?)?(\.exe)?$/i.test(name)
    ? require("./python-places.cjs").isolatedPythonEnv(base)
    : base;
}

function spawnCommand(cmd, args) {
  // Nothing is installed inside an app that is closing, and an installer FRIDAY started is tracked so closing her
  // ends it (the callers already catch a throw from here).
  if (isQuitting()) throw new Error("FRIDAY is closing");
  const { loadWinSpawn } = require("./load-win-spawn.cjs");
  const child = loadWinSpawn(__dirname).spawnChild(cmd, args || [], {
    stdio: ["ignore", "pipe", "pipe"],
    env: childEnv(cmd),
  });
  trackOwned("installer", child, cmd);
  return child;
}

function elevatedCommand(cmd, args) {
  const list = args.map((a) => `'${String(a).replace(/'/g, "''")}'`).join(",");
  const script =
    `$ErrorActionPreference='Stop';` +
    `$p=Start-Process -FilePath '${cmd.replace(/'/g, "''")}'` +
    (args.length ? ` -ArgumentList @(${list})` : "") +
    ` -Verb RunAs -Wait -PassThru; exit $p.ExitCode`;
  return ["powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script]];
}

/** ERROR_CANCELLED: the Windows answer when the person says No to the administrator (UAC) prompt. */
const ERROR_CANCELLED = 1223;

/**
 * Did the person decline the administrator prompt? PowerShell's Start-Process -Verb RunAs words it "The operation was
 * canceled by the user" (Win32 error 1223); an installer that exits with 1223 says the same. Pure.
 */
function isDeclinedElevation(text, code) {
  return (
    Number(code) === ERROR_CANCELLED ||
    /(operation was (canceled|cancelled) by the user|canceled by the user|cancelled by the user)/i.test(
      String(text || ""),
    )
  );
}

/** A line of the PowerShell error record that follows the message (position, category, error id): noise in a log. */
function isPowerShellTraceLine(line) {
  return /^(At line:\d+ char:\d+|\+\s|\+$|\s*(CategoryInfo|FullyQualifiedErrorId)\b)/.test(
    String(line || "").trim(),
  );
}

/** The one line a declined administrator prompt is worth, with the way to try again. Pure. */
function declinedLine(name) {
  return `the administrator prompt was declined, so ${name} stays at its installed version; choose Yes next time, or run setup from an administrator window (retry: npm run doctor)`;
}

/** How an attempt ended, for the list of what was tried. Pure. */
function exitLabel(attempt) {
  return attempt?.declined ? "declined the administrator prompt" : `exit ${attempt?.code}`;
}

/**
 * Whether a spawn error is Windows asking for administrator rights (ERROR_ELEVATION_REQUIRED, 740) for an installer that
 * was started without them. Node words it as EACCES, as `spawn UNKNOWN` or with the errno itself; a missing file or any
 * other failure is not this. The mapping is from libuv and unverified on a Windows PC.
 */
function isElevationSpawnError(err) {
  if (!err || typeof err !== "object") return false;
  const code = String(err.code || "");
  const errno = Math.abs(Number(err.errno));
  const text = String(err.message || "");
  return (
    errno === 740 ||
    code === "EACCES" ||
    (code === "UNKNOWN" && /spawn UNKNOWN/i.test(text)) ||
    /requires elevation/i.test(text)
  );
}

/**
 * One launch of an installer, and one more through the UAC wrapper (`elevatedCommand`) when the first could not start
 * because it needs administrator rights and FRIDAY has none. `launch(command)` resolves `{ code, fault }` (the exit
 * code, and the spawn error when the process never started). Never more than one retry.
 */
async function launchWithElevationRetry(command, { launch, canElevate, emit = () => {} }) {
  const first = await launch(command);
  if (!first.fault || !isElevationSpawnError(first.fault) || !(await canElevate()))
    return first.code;
  emit(
    "the installer needs administrator rights (error 740): asking again through the Windows prompt",
  );
  const [exe, args] = elevatedCommand(command[0], command[1]);
  const second = await launch([exe, args]);
  return second.code;
}

/** The verified machine state is authoritative; winget uses non-zero codes for
 * benign states such as "already installed" and "no upgrade available". */
const WINGET_NO_UPGRADE = 2316632107; // 0x8A15002B: no newer version is available
const WINGET_NOT_MANAGED = 2316632084; // 0x8A150014: no package installed by winget matches
const WINGET_ALREADY_INSTALLED = 2316632161; // 0x8A150061: this version is already installed
const MSI_OTHER_VERSION = 1638; // ERROR_PRODUCT_VERSION: another version of the product is installed
const WINGET_REBOOT_REQUIRED = 2316632329; // 0x8A150109: a restart is needed to finish
const WINGET_REBOOT_INITIATED = 2316632331; // 0x8A15010B: the installer started the restart itself
const MSI_RESTART_REQUIRED = 3010; // ERROR_SUCCESS_REBOOT_REQUIRED
const MSI_RESTART_INITIATED = 1641; // ERROR_SUCCESS_REBOOT_INITIATED
const WINGET_BENIGN_CODES = new Set([
  WINGET_NO_UPGRADE,
  WINGET_NOT_MANAGED,
  WINGET_ALREADY_INSTALLED,
  MSI_OTHER_VERSION,
]);
/** Answers that mean the install worked and Windows must restart to finish it. */
const RESTART_EXIT_CODES = new Set([
  MSI_RESTART_REQUIRED,
  MSI_RESTART_INITIATED,
  WINGET_REBOOT_REQUIRED,
  WINGET_REBOOT_INITIATED,
]);

function restartExitCode(code) {
  return RESTART_EXIT_CODES.has(code);
}

/** An exit code in words where winget's well-known answers are concerned (it prints 2316632107 for 0x8A15002B). */
function exitCodeText(code) {
  if (code === WINGET_NO_UPGRADE) return "winget: no newer version is available";
  if (code === WINGET_NOT_MANAGED) return "winget does not manage this copy";
  if (code === WINGET_ALREADY_INSTALLED || code === MSI_OTHER_VERSION) {
    return "already installed";
  }
  if (restartExitCode(code)) return `exit code ${code}: installed, restart Windows to finish`;
  return `exit code ${code}`;
}

/**
 * winget answered "already installed / nothing newer" (it matched an Apps & features entry), yet no copy of the program
 * answers on PATH or in the tool's probe folders: what both sides said, without claiming the program is absent. Pure.
 */
function wingetPhantomText(name, code) {
  return `winget counts ${name} as installed (${exitCodeText(code)}), but no ${name} program answers on PATH or in the folders FRIDAY looks in`;
}

function jobSucceeded(code, action, probe) {
  const desiredState = action === "uninstall" ? !probe.installed : probe.installed;
  return Boolean(
    desiredState && (code === 0 || WINGET_BENIGN_CODES.has(code) || RESTART_EXIT_CODES.has(code)),
  );
}

/**
 * The rustup-init launcher winget leaves behind, wherever it put it. winget reports the package
 * as installed ("existing package found") while its folder is not on this process's PATH, so the
 * launcher is also looked for in winget's link folder, its package folders and the cargo folder.
 */
function rustupInitCandidates({
  env = process.env,
  home = os.homedir(),
  readdir = (dir) => fs.readdirSync(dir),
} = {}) {
  const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const winget = path.join(local, "Microsoft", "WinGet");
  const out = [path.join(winget, "Links", "rustup-init.exe")];
  try {
    for (const name of readdir(path.join(winget, "Packages"))) {
      if (/^Rustlang\.Rustup/i.test(name)) {
        out.push(path.join(winget, "Packages", name, "rustup-init.exe"));
      }
    }
  } catch {
    /* no winget package folder on this PC */
  }
  out.push(path.join(env.CARGO_HOME || path.join(home, ".cargo"), "bin", "rustup-init.exe"));
  return out;
}

/** rustup itself (not the rustup-init launcher), on PATH or in the cargo folder. */
async function findRustup() {
  const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), ".cargo");
  const cargoBin = path.join(cargoHome, "bin", WIN ? "rustup.exe" : "rustup");
  return (await which("rustup")) || (fs.existsSync(cargoBin) ? cargoBin : null);
}

/**
 * Steps a package manager cannot do. rustup (winget Rustlang.Rustup) is only the
 * launcher: the stable toolchain, which holds rustc and cargo, is added here, and
 * an update brings the toolchain itself up to date.
 */
const NOTO_FONT_FILE = "NotoSansDevanagari-Regular.ttf";
const NOTO_FONT_NAME = "Noto Sans Devanagari Regular (TrueType)";
const FONTS_REGISTRY_KEY = "HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts";

/** The per-user fonts folder (`%LOCALAPPDATA%\\Microsoft\\Windows\\Fonts`), or "" without LOCALAPPDATA. */
function userFontsDir(env = process.env) {
  return env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, "Microsoft", "Windows", "Fonts") : "";
}

function nirmalaFile(env = process.env) {
  return path.win32.join(env.SystemRoot || env.windir || "C:\\Windows", "Fonts", "Nirmala.ttf");
}

/**
 * The version a TrueType font file carries: the "Version 2.006" string (name id 5) of its name table, as "2.006", or ""
 * when the file cannot be read as a font. Nothing is assumed: an unreadable file has no measured version.
 */
function fontVersionOf(file, read = fs.readFileSync) {
  try {
    const buf = read(file);
    if (!buf || buf.length < 12) return "";
    let table = null;
    for (let i = 0; i < buf.readUInt16BE(4); i += 1) {
      const at = 12 + i * 16;
      if (buf.toString("latin1", at, at + 4) === "name") table = buf.readUInt32BE(at + 8);
    }
    if (table === null) return "";
    const count = buf.readUInt16BE(table + 2);
    const strings = table + buf.readUInt16BE(table + 4);
    for (let i = 0; i < count; i += 1) {
      const at = table + 6 + i * 12;
      if (buf.readUInt16BE(at + 6) !== 5) continue;
      const length = buf.readUInt16BE(at + 8);
      const start = strings + buf.readUInt16BE(at + 10);
      const raw = buf.subarray(start, start + length);
      const text =
        buf.readUInt16BE(at) === 3 || buf.readUInt16BE(at) === 0
          ? Buffer.from(raw).swap16().toString("utf16le")
          : raw.toString("latin1");
      const found = /\d+(?:\.\d+)+/.exec(text);
      if (found) return found[0];
    }
  } catch {
    /* an unreadable font has no version */
  }
  return "";
}

/** Noto Sans Devanagari is there for this user, or Windows has Nirmala UI, which already shapes Devanagari. */
function userFontPresent({
  env = process.env,
  exists = fs.existsSync,
  read = fs.readFileSync,
} = {}) {
  const dir = userFontsDir(env);
  const noto = dir ? path.win32.join(dir, NOTO_FONT_FILE) : "";
  if (noto && exists(noto))
    return { installed: true, version: fontVersionOf(noto, read), path: noto, status: "Ready" };
  const nirmala = nirmalaFile(env);
  if (exists(nirmala))
    return {
      installed: true,
      path: nirmala,
      status: "Ready",
      note: "Nirmala UI is installed and already shapes Devanagari",
    };
  return { installed: false, status: "Missing" };
}

/**
 * Install one font for this Windows user: copy it to `%LOCALAPPDATA%\\Microsoft\\Windows\\Fonts` and register it under
 * HKCU. Never machine-wide (no administrator rights, no Windows\\Fonts), and not at all where Nirmala UI is present.
 * `deps` (env, exists, mkdir, copy, register, say) lets a test answer instead of the PC.
 */
async function installUserFont(source, deps = {}) {
  const env = deps.env || process.env;
  const exists = deps.exists || fs.existsSync;
  const say = deps.say || (() => {});
  const nirmala = nirmalaFile(env);
  if (exists(nirmala)) {
    say("Nirmala UI is installed and already shapes Devanagari, so the font was not copied");
    return { ok: true, skipped: true };
  }
  if (!source || !exists(source)) return { ok: false, reason: "the unpacked font was not found" };
  const dir = userFontsDir(env);
  if (!dir) return { ok: false, reason: "this Windows user has no per-user fonts folder" };
  const target = path.win32.join(dir, path.win32.basename(source));
  try {
    (deps.mkdir || ((folder) => fs.mkdirSync(folder, { recursive: true })))(dir);
    (deps.copy || fs.copyFileSync)(source, target);
  } catch (err) {
    return {
      ok: false,
      reason: `the font could not be copied (${String((err && err.message) || err)})`,
    };
  }
  const register =
    deps.register ||
    (async (name, file) =>
      (await run(
        "reg",
        ["add", FONTS_REGISTRY_KEY, "/v", name, "/t", "REG_SZ", "/d", file, "/f"],
        15_000,
      )) !== null);
  if (!(await register(NOTO_FONT_NAME, target)))
    return { ok: false, reason: "the font was copied but could not be registered for this user" };
  say(`font copied for this user: ${target}`);
  return { ok: true, target };
}

async function runPostInstall(tool, action, say, root = "") {
  if (tool.postInstall === "php-ini") {
    // The zip carries php.ini-development only: it becomes php.ini once, and an existing php.ini is never replaced.
    if (action === "uninstall" || !root) return;
    const dir = path.join(require("./managed-install.cjs").toolRoot(root, tool));
    const target = path.join(dir, "php.ini");
    const source = path.join(dir, "php.ini-development");
    try {
      if (!fs.existsSync(target) && fs.existsSync(source)) {
        fs.copyFileSync(source, target);
        say("php.ini created from php.ini-development");
      }
    } catch (error) {
      say(`php.ini not created: ${error?.message || error}`);
    }
    return;
  }
  if (tool.postInstall === "font-copy") {
    if (action === "uninstall" || !root || !tool.archiveBin) return;
    const managed = require("./managed-install.cjs");
    const source = path.join(managed.toolRoot(root, tool), ...String(tool.archiveBin).split("/"));
    const result = await installUserFont(source, { say });
    if (!result.ok) say(`font not added: ${result.reason}`);
    return;
  }
  if (tool.postInstall === "tesseract-hindi") {
    if (action === "uninstall") return;
    const ocr = require("./diagram-ocr.cjs");
    let fetched = null;
    let why = "";
    const result = await ocr.ensureHindiData({
      bin: ocr.findTesseract(),
      // The newest official Hindi data, asked of the resolver rows (best first, then fast) only when it is needed. The
      // resolver's own downloader checks the file (the published SHA-256, a repo-held pin or the git blob id); nothing
      // unchecked is installed.
      pin: async () => {
        for (const row of HINDI_DATA_ROWS) {
          try {
            const resolved = await pinResolver.resolve(row, { root });
            if (!resolved?.ok || !resolved.url) {
              why = resolved?.reason || why;
              continue;
            }
            const dest = path.join(
              installerDir(root),
              `tessdata-${row.split(" ")[3] || "x"}-hin.traineddata`,
            );
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            const got = await pinResolver.download(resolved, { dest, root });
            if (!got.ok) {
              why = got.reason || why;
              continue;
            }
            const data = fs.readFileSync(dest);
            fetched = data;
            return {
              url: resolved.url,
              bytes: data.length,
              sha256: require("node:crypto").createHash("sha256").update(data).digest("hex"),
            };
          } catch (error) {
            why = String(error?.message || error);
          }
        }
        return null;
      },
      say,
      download: async () => fetched,
    });
    if (result.skipped === "no-pin")
      say(`Hindi OCR data not added: ${why || "no checked file was available"}`);
    else if (!result.ok && !result.skipped) say(`Hindi OCR data not added: ${result.reason}`);
    return;
  }
  if (tool.postInstall !== "rustup-stable") return;
  let rustup = await findRustup();
  if (!rustup) {
    // winget's Rustlang.Rustup package can leave only the launcher (rustup-init), on PATH or not.
    // Running it installs rustup itself, per user, without a prompt.
    const init =
      (await which("rustup-init")) || rustupInitCandidates().find((file) => fs.existsSync(file));
    if (init) {
      say("running rustup-init (per user, no prompt)");
      await run(init, ["-y", "--default-toolchain", "stable", "--profile", "minimal"], 15 * 60_000);
      rustup = await findRustup();
    }
  }
  if (!rustup) {
    say("rustup was not found after the install, so the Rust toolchain was not added");
    return;
  }
  say("adding the stable Rust toolchain (rustup default stable)");
  await run(rustup, ["default", "stable"], 15 * 60_000);
  if (action === "update") {
    say("bringing the stable Rust toolchain up to date (rustup update stable)");
    await run(rustup, ["update", "stable"], 15 * 60_000);
  }
}

/**
 * Run an install/update/repair/uninstall/verify job.
 * `emit(event)` streams { id, action, phase, line, ok }.
 */
/** Human label for the package-manager method a tool declares. */
function pmMethodLabel(tool) {
  if (tool.winget) return "winget";
  if (tool.npm) return "npm";
  if (tool.pip) return "pip";
  if (tool.cargo) return "cargo";
  if (tool.dotnetTool) return "dotnet tool";
  return "package manager";
}

/**
 * Second install method: the vendor's own installer, taken from the `url`
 * field the tool list already records. Only direct installer downloads
 * qualify — a documentation page is not something we can run.
 */
function directInstaller(tool) {
  // An explicit installerUrl is a vendor bootstrapper we trust even when the
  // link carries no file extension (Microsoft fwlink, for example).
  if (tool.installerUrl && /^https:\/\//i.test(tool.installerUrl)) {
    return { url: tool.installerUrl };
  }
  const url = tool.url;
  if (!url || !/^https:\/\//i.test(url)) return null;
  if (!/\.(exe|msi|msixbundle|zip)(\?|$)/i.test(url)) return null;
  return { url };
}

function diskRoom(dir) {
  try {
    const stat = fs.statfsSync(dir || os.tmpdir());
    const free = Number(stat.bavail) * Number(stat.bsize);
    return Number.isFinite(free) ? free : null;
  } catch {
    return null;
  }
}

function fileSha256(file) {
  return require("crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** Keep a downloaded installer only when its SHA-256 matches the pin. */
function acceptPinnedFile(file, tool, options = {}) {
  const expected = String(tool?.sha256 || "").toLowerCase();
  if (!expected) return { ok: true, reason: "" };
  if (options.checkDisk !== false) {
    const need = Number(tool.needBytes || 0);
    const room = diskRoom(path.dirname(file));
    if (room === null)
      return { ok: false, reason: "Disk space is unknown. The installer was not kept." };
    if (need > 0 && room < need + 64 * 1024 * 1024) {
      return { ok: false, reason: "Not enough free disk for this installer." };
    }
  }
  let hash = "";
  try {
    hash = fileSha256(file);
  } catch {
    return { ok: false, reason: "The installer could not be read." };
  }
  if (hash !== expected) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* already gone */
    }
    return { ok: false, reason: "The installer hash did not match the pin." };
  }
  return { ok: true, reason: "" };
}

function cachedInstaller(url, root, fileName = "") {
  const name =
    fileName ||
    decodeURIComponent(
      String(url || "")
        .split("?")[0]
        .split("/")
        .pop() || "",
    );
  if (!name) return "";
  return path.join(installerDir(root), name);
}

/** Archives whose Windows signature is always checked before they run (an installer program). */
const SIGNED_ARCHIVES = new Set(["exe", "msi", "msix"]);
/** The resolver rows that carry the Hindi OCR data, best first (config/tool-sources/microsoft-gpu-ai.json). */
const HINDI_DATA_ROWS = ["Tesseract data best hin", "Tesseract data fast hin"];

/**
 * The file a data-file download is saved as: `<id>-<version>.<archive>`, from the row's own data, never from the URL
 * (an address such as `.../stable` has no extension, so the signature check and the installer command would never
 * recognise the file). Plain letters, digits and `._+-` only.
 */
function dataFileInstallerName(tool, alt) {
  const part = (v) => String(v ?? "").replace(/[^\w.+-]+/g, "_");
  const archive = part(alt?.archive).replace(/^\.+/, "");
  return `${part(safeToolDir(tool?.id))}-${part(alt?.version)}${archive ? `.${archive}` : ""}`;
}

/** Hex length of each digest kind a data-file plan may carry. */
const PLAN_DIGEST_HEX = { sha256: 64, sha512: 128, "sha3-256": 64 };

/**
 * The digest a data-file plan can be CHECKED with, as `{ algo, hex }`, or null. SHA-256 is the plan's `sha256`; SHA-512 and
 * SHA3-256 (sqlite.org) are the plan's `digest` at the right length. A plan with none is never downloaded or unpacked.
 */
function plannedDigest(plan) {
  const sha256 = String(plan?.sha256 || "").toLowerCase();
  if (/^[a-f0-9]{64}$/.test(sha256)) return { algo: "sha256", hex: sha256 };
  const algo = String(plan?.algo || "");
  const length = PLAN_DIGEST_HEX[algo];
  const hex = String(plan?.digest || "")
    .replace(/^(?:sha256|sha512|sha3-256):/i, "")
    .trim()
    .toLowerCase();
  return length && hex.length === length && /^[a-f0-9]+$/.test(hex) ? { algo, hex } : null;
}

/** Hash a file with the shared hasher of the plan's own digest kind and compare. `{ ok, actual, algo, error }`. */
function verifyPlannedFile(file, plan, { fs: fsApi = fs } = {}) {
  const want = plannedDigest(plan);
  if (!want)
    return Promise.resolve({
      ok: false,
      error: "the plan has no digest this file can be checked with",
    });
  const label = want.algo.toUpperCase();
  return new Promise((resolve) => {
    let hash;
    try {
      hash = pinResolver.createHasher(want.algo);
    } catch (err) {
      return resolve({ ok: false, error: String((err && err.message) || err) });
    }
    const stream = fsApi.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", () =>
      resolve({ ok: false, error: "the downloaded file could not be read" }),
    );
    stream.on("end", () => {
      const actual = hash.digest("hex");
      resolve(
        actual === want.hex
          ? { ok: true, actual, algo: want.algo }
          : { ok: false, actual, algo: want.algo, error: `${label} digest mismatch` },
      );
    });
  });
}

/**
 * The Windows signature gate of a downloaded file. A data-file installer (exe, msi, msix) is ALWAYS checked: its digest
 * comes from the same host as the file, so the signature is the second witness. A row may name its `signer`, and a
 * row whose digest only a community registry holds must. Only a row marked `allowUnsigned` (a vendor that really ships
 * no signature, with its reason in the data file) may pass as NotSigned. Where the signature cannot be read (not
 * Windows) the file is refused. Returns `{ checked, ok, line, reason }`; `line` is the console text.
 * deps: { win, authenticodeStatus }
 */
async function signatureGate(file, tool, alt, deps = {}) {
  const win = deps.win ?? WIN;
  const status = deps.authenticodeStatus || require("./download-safety.cjs").authenticodeStatus;
  const required = alt
    ? SIGNED_ARCHIVES.has(String(alt.archive || ""))
    : Boolean(win && (tool.release || tool.verifySignature) && /\.(exe|msi|msix)$/i.test(file));
  if (!required) return { checked: false, ok: true };
  if (alt?.needsSignature && !alt.signer)
    return {
      checked: true,
      ok: false,
      reason: "signature (no signer is named for a community-listed digest)",
      line: "only a community registry lists this digest and the row names no signer; nothing was run",
    };
  if (!win)
    return {
      checked: true,
      ok: false,
      reason: "signature (cannot be checked here)",
      line: "the Windows signature cannot be checked on this system; nothing was run",
    };
  const signed = await status(file, { signer: alt?.signer || "" });
  // A vendor that publishes no signature (rustup-init.exe) is accepted on its SHA-256 from
  // the vendor's own HTTPS site; a signature that is present but not valid never is.
  const unsignedOk = Boolean(
    tool.allowUnsigned && tool.sha256 && String(signed.reason) === "NotSigned",
  );
  const expired =
    signed.ok || unsignedOk ? null : await expiredSignerAccepted(file, tool, alt, signed, deps);
  return {
    checked: true,
    ok: Boolean(signed.ok || unsignedOk || expired?.ok),
    reason: "signature (failed)",
    line: signed.ok
      ? "Windows signature is valid"
      : unsignedOk
        ? "the vendor does not sign this installer; its SHA-256 from the vendor's own site matched"
        : expired?.ok
          ? expired.line
          : `Windows signature check: ${signed.reason}`,
  };
}

/** The whole common or organisation names of a certificate subject, lower-case (never a part of a name). */
function subjectWholeNames(subject) {
  const out = [];
  const re = /(?:^|,\s*)(?:CN|O)=(?:"((?:[^"]|"")*)"|([^,]*))/gi;
  for (const m of String(subject || "").matchAll(re))
    out.push(
      (m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]).normalize("NFC").trim().toLowerCase(),
    );
  return out.filter(Boolean);
}

/**
 * A row that says `verify.expiredCertOk` (a publisher whose signing certificate expired before its newest releases
 * were signed, Tesseract) is accepted when the ONLY fault is the expired signer certificate: the status is the
 * time-validity one, the certificate really is past its end date, its subject is the named publisher by whole name, and
 * the published SHA-256 matched (the file only reaches this gate after that check). Any other signature fault, an
 * expired certificate without a published digest, or another publisher is still refused. `{ ok, line }` or null.
 * The signer certificate must also chain to a trusted root (`chainTrusted`, an X509Chain with only the time check off).
 * deps: { certificateInfo(file) -> { status, subject, notAfter, chainTrusted } , now }
 */
async function expiredSignerAccepted(file, tool, alt, signed, deps = {}) {
  const row = tool.resolvedPin;
  if (!(alt?.expiredCertOk === true || row?.expiredCertOk === true)) return null;
  if (!/^[0-9a-f]{64}$/i.test(String(tool.sha256 || ""))) return null;
  const publisher = String(alt?.signer || row?.publisher || "")
    .normalize("NFC")
    .trim()
    .toLowerCase();
  if (!publisher) return null;
  try {
    const info = await (deps.certificateInfo || certificateInfo)(file);
    if (!info || !["NotTimeValid", "UnknownError"].includes(String(info.status))) return null;
    // The status alone never proves the chain: the signer must chain to a root this PC trusts (time check aside).
    if (info.chainTrusted !== true) return null;
    const ended = Date.parse(info.notAfter);
    const now = deps.now ? deps.now() : Date.now();
    if (!Number.isFinite(ended) || ended >= now) return null;
    if (!subjectWholeNames(info.subject).includes(publisher)) return null;
    return {
      ok: true,
      line: `the signing certificate expired on ${new Date(ended).toISOString().slice(0, 10)}; the published SHA-256 matched and is the check (${signed.reason})`,
    };
  } catch {
    return null;
  }
}

/**
 * The one PowerShell call behind `certificateInfo`: it prints ONE JSON object (status, subject, notAfter, chainTrusted),
 * so a subject that holds a separator can never move a field. `chainTrusted` is true only when an X509Chain built from
 * the signer certificate reaches a root the PC trusts, with the time check alone switched off (the one fault an expired
 * publisher certificate has); an untrusted or self-signed chain is false.
 */
const CERTIFICATE_INFO_SCRIPT =
  "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
  "$s = Get-AuthenticodeSignature -LiteralPath $env:FRIDAY_SIG; " +
  "$c = $s.SignerCertificate; $trusted = $false; " +
  "if ($c) { $chain = [Security.Cryptography.X509Certificates.X509Chain]::new(); " +
  "$chain.ChainPolicy.RevocationMode = [Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck; " +
  "$chain.ChainPolicy.VerificationFlags = [Security.Cryptography.X509Certificates.X509VerificationFlags]::IgnoreNotTimeValid; " +
  "$trusted = [bool]$chain.Build($c) }; " +
  "[ordered]@{ status = [string]$s.Status; subject = [string]$c.Subject; " +
  "notAfter = $(if ($c) { $c.NotAfter.ToUniversalTime().ToString('o') } else { '' }); " +
  "chainTrusted = $trusted } | ConvertTo-Json -Compress";

/** The JSON of `CERTIFICATE_INFO_SCRIPT` as `{ status, subject, notAfter, chainTrusted }`; anything else is an error. */
function parseCertificateInfo(stdout) {
  const parsed = JSON.parse(String(stdout).trim());
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("the certificate answer is not an object");
  return {
    status: String(parsed.status ?? "").trim(),
    subject: String(parsed.subject ?? "").trim(),
    notAfter: String(parsed.notAfter ?? "").trim(),
    chainTrusted: parsed.chainTrusted === true,
  };
}

/** Status, signer subject, end date and chain verdict of a file's signing certificate (Windows PowerShell, one hidden call). */
function certificateInfo(file, deps = {}) {
  return new Promise((resolve, reject) => {
    (deps.execFile || require("./hidden-process.cjs").execFile)(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", CERTIFICATE_INFO_SCRIPT],
      { encoding: "utf8", timeout: 60_000, env: { ...process.env, FRIDAY_SIG: String(file) } },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          return resolve(parseCertificateInfo(stdout));
        } catch (err) {
          return reject(err);
        }
      },
    );
  });
}

/**
 * Download an installer into the FRIDAY root's downloads folder through the
 * app's one verified downloader (electron/model-download.cjs): allowlisted
 * HTTPS hosts only, parallel range connections for big files, resume of a
 * partial file, and the SHA-256 check when the tool pins one. `report` gets
 * the downloader's progress events (percent, speed, ETA).
 */
async function downloadInstaller(
  url,
  root,
  report,
  { sha256, needBytes, label, signal, fileName } = {},
) {
  const name =
    fileName || decodeURIComponent(url.split("?")[0].split("/").pop() || "installer.exe");
  const target = path.join(installerDir(root), name);
  await require("./model-download.cjs").downloadUrl(url, target, {
    onEvent: report,
    signal,
    sha256,
    needBytes,
    label: label || name,
    // Only an address written in FRIDAY's own tool table brings its host along; a feed's, a data file's or a
    // release answer's address must already be on config/download-hosts.json.
    extraHosts: installerExtraHosts(url),
  });
  return target;
}

/**
 * A tool that names a launcher in config/local-runners.json installs the
 * newest official release: its URL, size and sha256 replace the pin, and the
 * pin is used when the lookup fails or is offline.
 */
/** Remember what the resolver installed (version, digest of the file, signer) for the next run's reuse and rollback. */
function recordResolvedInstall(tool, file, url, root) {
  try {
    // The record is about two files: the download (sha256, path) and, for an unpacked archive, the program inside the
    // folder (binSha256, binPath). The next run compares the program with binSha256, never with the archive's digest.
    const unpacked = require("./managed-install.cjs").installedBin(root, tool);
    const binSha256 = String(unpacked?.marker?.binSha256 || "").toLowerCase();
    pinResolver.recordInstall(
      tool.id,
      {
        version: tool.releaseTag || tool.pinVersion,
        sha256: fileSha256(file),
        path: file,
        ...(unpacked?.bin && /^[0-9a-f]{64}$/.test(binSha256)
          ? { binSha256, binPath: unpacked.bin }
          : {}),
        url,
        digestSource: tool.resolvedPin?.digestSource || "",
        signer: tool.resolvedPin?.publisher || "",
      },
      { root },
    );
  } catch {
    /* the record only speeds up the next run; the install itself is done */
  }
}

/**
 * One record per tool per outcome in the setup ledger and the install inventory (scripts/setup-ledger.cjs): the action
 * (reuse, update, install), the newest the version check saw, when, and the run, so a later process on the same PC
 * reads it instead of asking again. Written for every road (winget, npm, pip, vendor, data file), not only archives.
 * Where the program now is goes to the same install inventory (`recordInventory`, `tool:<id>`, with its home), so the
 * root index and setup's later runs read one record. Best effort; `FRIDAY_RUN_ID` names the run; `ledger` lets a test
 * inject the writer and `locate` the read of where the tool is. Returns the job's result unchanged.
 */
function recordedOutcome(tool, action, root, job, ledger = null, locate = null) {
  return job.then(async (result) => {
    try {
      if (!root || action === "uninstall" || action === "verify" || !result) return result;
      const file =
        ledger || require("./resource-paths.cjs").resolveResourceFile("scripts/setup-ledger.cjs");
      const book = ledger || (file ? require(file) : null);
      if (!book) return result;
      const id = `tool:${tool.id}`;
      if (!result.ok) return result;
      const newest = String(latestCache.get(tool.id)?.version || "");
      const version = String(result.version || "");
      const kind = result.reused ? "reuse" : action === "update" ? "update" : "install";
      book.setItem(
        id,
        {
          state: "verified",
          stage: "toolkit",
          kind: "tool",
          version,
          action: kind,
          newest,
          checkedAt: newest ? new Date().toISOString() : "",
          runId: String(process.env.FRIDAY_RUN_ID || ""),
        },
        { root },
      );
      if (typeof book.recordInventory === "function") {
        const found =
          result.path || result.probe?.path
            ? { path: result.path || result.probe.path, manager: result.probe?.manager }
            : locate
              ? await locate()
              : await probeTool(
                  tool,
                  await loadPipFreeze(false),
                  await loadWingetList(false),
                  root,
                );
        const where = typeof found?.path === "string" ? found.path : "";
        if (where) {
          const manager =
            found.manager ||
            (tool.winget ? "winget" : tool.npm ? "npm" : tool.pip ? "pip" : "vendor");
          const home = require("./install-inventory.cjs").homeOf(
            { ...tool, manager, path: where },
            root,
          );
          book.recordInventory(id, { kind: "tool", version, path: where, home }, { root });
        }
      }
    } catch {
      /* the record only saves a later check; the job is done */
    }
    return result;
  });
}

/**
 * An update after winget answered "nothing newer" or "not managed": the newest official release the pin resolver found
 * from the row's own source (a GitHub release with the digest it published), when it is newer than the installed
 * copy. winget's catalog lags upstream (yt-dlp, scrcpy), so that answer alone does not end the update. A road
 * without a 64-hex SHA-256 is never taken. Returns the resolver's answer, or null.
 */
function resolvedUpdateBeyondWinget({ action, last, resolved, fallback }) {
  if (action !== "update" || !last || !(last.upToDate || last.outsideWinget)) return null;
  if (!fallback || !resolved?.ok || !resolved.url || resolved.action === "reuse") return null;
  if (!/^[0-9a-f]{64}$/i.test(String(resolved.sha256 || ""))) return null;
  const installed = String(last.probe?.version || "");
  if (!/\d/.test(String(resolved.version || ""))) return null;
  if (/\d/.test(installed) && !vendorSources.isNewerVersion(resolved.version, installed))
    return null;
  return resolved;
}

/**
 * winget said "nothing newer" and the copy it manages (its Links and Packages folders) is already at or above the
 * newest official version: that copy is the answer, nothing is downloaded. `{ version, path }` or null.
 * deps: { newest, run, locate, env }.
 */
async function wingetManagedCopyAtNewest(tool, deps = {}) {
  try {
    const newest = String(deps.newest || "");
    if (!/\d/.test(newest) || !tool.winget) return null;
    const file = (deps.locate || locateInstalledProgram)(tool, deps.env ? { env: deps.env } : {});
    if (!file) return null;
    const out = await (deps.run || run)(file, tool.args || ["--version"], 8000);
    const version =
      (tool.versionPattern && tool.versionPattern.exec(out || "")?.[1]) || semver(out);
    if (!version || vendorSources.isNewerVersion(newest, version)) return null;
    return { version, path: file };
  } catch {
    return null;
  }
}

/**
 * `{ installed, newest }` when the version detected on this PC is the official newest (or newer), else null: nothing
 * to update. Both sides are compared as versions (vendor-sources `isNewerVersion`), never as text. A newest that cannot be
 * read, or a copy whose version cannot be read, is "unknown" and returns null so the update goes on.
 * `deps` lets a test answer: { probe, newest }.
 */
async function installedIsNewest(tool, root, deps = {}) {
  try {
    const now = deps.probe
      ? await deps.probe()
      : await probeTool(tool, await loadPipFreeze(false), await loadWingetList(false), root);
    const installed = String(now?.installed && now.status !== "Error" ? now.version || "" : "");
    if (!/\d/.test(installed)) return null;
    const newest = String(
      deps.newest ? await deps.newest() : (await latestFor(tool, { root })) || "",
    );
    if (!/\d/.test(newest)) return null;
    return vendorSources.isNewerVersion(newest, installed) ? null : { installed, newest };
  } catch {
    return null;
  }
}

/**
 * The first question of every update road (`runJobSteps`): when the version detected on this PC already is the official
 * newest (`installedIsNewest`, the same newest the Install Manager shows), the job ends here as done and reused, with
 * nothing downloaded, run or reinstalled. Any other action, or a version that cannot be read on either side, returns
 * null and the road goes on. The winget upgrade table already read is passed along, so a winget-only row is judged by
 * the same answer as its "Update available" badge. Never throws.
 * deps: { isNewest } (tests answer without a PC).
 */
async function alreadyNewestUpdate(tool, { action, root = "", emit = () => {} } = {}, deps = {}) {
  if (action !== "update" || !tool?.id) return null;
  let same = null;
  try {
    same = deps.isNewest
      ? await deps.isNewest(tool, root)
      : await installedIsNewest(tool, root, {
          newest: () => latestFor(tool, { root, wingetTable: wingetUpgradeCache.table }),
        });
  } catch {
    same = null;
  }
  if (!same || !/\d/.test(String(same.installed || ""))) return null;
  emit({
    id: tool.id,
    action,
    ok: true,
    phase: "Done",
    version: same.installed,
    line: `already the newest official version (${same.installed}); nothing was downloaded`,
  });
  return { ok: true, reused: true, upToDate: true, version: same.installed };
}

/**
 * Puts a verified file at `target` atomically: a sibling temp copy, its SHA-256 compared with the source's, then a rename.
 * `deps` lets a test inject the file system. Returns { ok: true } or { ok: false, error }.
 */
function placeStoredFile(file, target, deps = {}) {
  const fsApi = deps.fs || fs;
  const rename = deps.rename || ((a, b) => require("./safe-write.cjs").renameWithRetry(a, b));
  const temp = `${target}.${process.pid}.part`;
  try {
    fsApi.copyFileSync(file, temp);
    const sum = (f) =>
      require("crypto").createHash("sha256").update(fsApi.readFileSync(f)).digest("hex");
    if (sum(temp) !== sum(file)) throw new Error("the copy does not match the verified file");
    rename(temp, target);
    return { ok: true };
  } catch (error) {
    try {
      fsApi.rmSync(temp, { force: true });
    } catch {
      /* nothing left to remove */
    }
    return {
      ok: false,
      error: `could not store ${path.basename(target)}: ${error?.message || error}`,
    };
  }
}

/** The vendor feed's installer for a tool, or null (no feed, no answer, no digest). */
async function vendorFeedInstall(tool) {
  try {
    const feed = await require("./vendor-sources.cjs").resolveFeed(tool.id);
    return feed?.install ? feed : null;
  } catch {
    return null;
  }
}

/** The entry of config/agent-toolkit.json for a catalogue row (its probe, its install record), or null. */
function toolkitEntryOf(tool) {
  if (!tool) return null;
  try {
    const manifest = require("./resource-paths.cjs").readConfigJson("agent-toolkit.json", {
      prefetch: [],
    }).value;
    const rows = [...(manifest.prefetch || []), ...(manifest.onDemand || [])];
    return rows.find((row) => (row.catalog || row.id) === tool.id) || null;
  } catch {
    return null;
  }
}

/**
 * After a package-manager install, the program is found once and remembered (a marker with its full path, source
 * "winget"), so a later scan reads where it is before it reads PATH, even when the package manager changes PATH later.
 * Only a program outside FRIDAY's own folder is recorded; a copy FRIDAY unpacked already has its marker.
 */
function recordLocatedProgram(tool, probe, root) {
  try {
    if (!root || !tool.programRequired || !probe?.installed) return false;
    const file = String(probe.path || "");
    if (!path.isAbsolute(file) || !fs.existsSync(file)) return false;
    const managed = require("./managed-install.cjs");
    if (file.toLowerCase().startsWith(managed.toolRoot(root, tool).toLowerCase())) return false;
    return managed.writeMarker(root, tool, {
      version: probe.version || null,
      bin: file,
      source: "winget",
    });
  } catch {
    return false;
  }
}

/** The `install` record of config/agent-toolkit.json for a catalogue row (its choice and its `source`), or null. */
function toolkitRecordOf(tool) {
  return toolkitEntryOf(tool)?.install || null;
}

/**
 * Where a toolkit tool lives on this PC, from the one record the installer also reads (config/agent-toolkit.json):
 * `archiveBin` (the program inside FRIDAY's own folder; a `{version}` or `{tag}` in it is found as `*`), `fallbackBins`
 * (every probe folder with every program name, variables filled, unresolved ones dropped), `probeNames` and
 * `programRequired` (a package-list line alone does not make the tool installed: a program must be found).
 * The installer and every later scan (Install Manager, Doctor, the build) read the same description through this.
 * Pure: `env` and `platform` are injected.
 */
function toolkitLocations(
  tool,
  { env = process.env, platform = process.platform, entry: given = null } = {},
) {
  const entry = given || toolkitEntryOf(tool);
  if (!entry) return null;
  const managedPath = require("./managed-path.cjs");
  const win = platform === "win32";
  const names = [];
  for (const name of [].concat(entry.probe?.cmd || [])) {
    const plain = String(name || "");
    if (!plain) continue;
    const full = win && !/\.[A-Za-z]{2,4}$/.test(plain) ? `${plain}.exe` : plain;
    if (!names.includes(full)) names.push(full);
  }
  const out = { programRequired: true };
  if (names.length) out.probeNames = names;
  // Which line of the tool's version output carries the package version (adb prints its protocol version first).
  const pattern = entry.probe?.versionPattern;
  if (typeof pattern === "string" && pattern) {
    try {
      out.versionPattern = new RegExp(pattern, "i");
    } catch {
      /* an unreadable pattern leaves the first version number */
    }
  }
  const dirs = managedPath.toolkitProbeDirs(entry, env);
  const bins = [];
  for (const dir of dirs) for (const name of names) bins.push(path.win32.join(dir, name));
  if (win && bins.length) out.fallbackBins = bins;
  const install = entry.install || {};
  if (install.home === "friday-root" && ["zip", "file"].includes(String(install.archive || ""))) {
    const bin = String(install.archiveBin || "").replace(/\{(?:version|tag)\}/g, "*");
    if (bin) out.archiveBin = bin;
  }
  return out;
}

/**
 * The program of a toolkit entry on this PC, found the way the Install Manager finds it, for a scan that runs outside
 * the app (Doctor, the build's environment check): FRIDAY's own unpacked copy and its marker, then the folders of the
 * record, WinGet Links and the winget package folders. A path, or null; nothing is run. `deps`: { root, env, exists }.
 */
function findToolkitProgram(entry, deps = {}) {
  const env = deps.env || process.env;
  const id = String(entry?.catalog || entry?.id || "");
  if (!id) return null;
  const tool = {
    id,
    cmd: [].concat(entry.probe?.cmd || [])[0] || "",
    winget: entry.install?.winget || "",
    ...(toolkitLocations({ id }, { env, platform: deps.platform || "win32", entry }) || {}),
  };
  const exists = deps.exists || fs.existsSync;
  try {
    if (deps.root) {
      const managed = require("./managed-install.cjs");
      const concrete = concreteBin(managed.toolRoot(deps.root, tool), tool.archiveBin);
      const found = managed.installedBin(deps.root, { ...tool, archiveBin: concrete }, exists);
      if (found?.bin) return found.bin;
    }
  } catch {
    /* the folders below still answer */
  }
  return tool.cmd ? locateInstalledProgram(tool, { env, exists }) : null;
}

/**
 * Give the catalog rows the location the toolkit record holds, filling only what a row does not say itself. Without
 * this a row added by data (qpdf, Tectonic, LibreOffice) had no `archiveBin`: the install job, which merges the record,
 * found its program, and every later scan did not (so "Ready" and "not installed" were both true).
 */
function overlayToolkitLocations(tools, deps = {}) {
  for (const tool of tools) {
    try {
      const where = toolkitLocations(tool, deps);
      if (!where) continue;
      for (const [key, value] of Object.entries(where)) {
        if (tool[key] === undefined || tool[key] === null) tool[key] = value;
      }
    } catch {
      /* the row keeps what it had */
    }
  }
}

/** `{version}` and `{tag}` of a program path filled from the resolver's answer; a `*` segment is found after unpacking. */
function fillLayout(text, resolved) {
  return String(text || "")
    .replace(/\{version\}/g, String(resolved?.version ?? ""))
    .replace(/\{tag\}/g, String(resolved?.tag ?? resolved?.version ?? ""));
}

/**
 * The program of an unpacked archive: a path with a `*` segment (`node-v*-win-x64/node.exe`) names the folder the
 * archive made, which carries the version; the first folder that holds the program is taken. A plain path is returned
 * as it is.
 */
function concreteBin(dest, bin) {
  const parts = String(bin || "").split("/");
  if (!parts.some((part) => part.includes("*"))) return String(bin || "");
  let base = dest;
  const out = [];
  for (const part of parts) {
    if (!part.includes("*")) {
      out.push(part);
      base = path.join(base, part);
      continue;
    }
    const rx = new RegExp(`^${part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    let hit = null;
    try {
      hit = fs
        .readdirSync(base)
        .sort()
        .reverse()
        .find((name) => rx.test(name));
    } catch {
      hit = null;
    }
    if (!hit) return String(bin || "");
    out.push(hit);
    base = path.join(base, hit);
  }
  return out.join("/");
}

/**
 * A record written before programs were recorded (the digest of the download only) is completed once, from the marker
 * of the unpacked folder, when that folder still verifies: the next run then compares the program with its own digest.
 */
function upgradeArchiveStamp(tool, copy, root) {
  try {
    if (!root || !copy?.marker?.binSha256) return;
    const stamp = pinResolver.stampOf(tool.id, { root });
    if (!stamp || stamp.binSha256 || String(stamp.version) !== String(copy.version)) return;
    if (!require("./managed-install.cjs").verifyBin(root, tool).ok) return;
    pinResolver.recordInstall(
      tool.id,
      { ...stamp, binSha256: copy.marker.binSha256, binPath: copy.bin, previous: stamp.previous },
      { root },
    );
  } catch {
    /* the record only speeds up the next run */
  }
}

/**
 * The row with the resolver's answer applied as its vendor road: the versioned address, the digest the vendor
 * published (none for a signed installer taken on first sight), the size, the version, and the layout of the archive
 * (`{version}` filled). A record of config/agent-toolkit.json (fd, bat, adb, yt-dlp, the Vulkan SDK, LibreOffice) adds
 * the program inside the archive and the silent switches. Without an answer the row is returned as it is: it never
 * invents a road. The address is not added to the installer host allowlist: it came from a remote answer.
 */
function withToolkitPin(tool, resolved = null) {
  if (!tool || tool.installerUrl || !resolved?.ok || !resolved.url) return tool;
  const record = toolkitRecordOf(tool) || {};
  const archive = String(record.archive || "");
  if (record.archive && !["zip", "file", "exe", "msi"].includes(archive)) return tool;
  if ((archive === "zip" || archive === "file") && !record.archiveBin && !tool.archiveBin)
    return tool;
  const bin = record.archiveBin || tool.archiveBin;
  return {
    ...tool,
    installerUrl: resolved.url,
    sha256: /^[0-9a-f]{64}$/.test(String(resolved.sha256 || "")) ? resolved.sha256 : "",
    ...(Number(resolved.size) > 0 ? { needBytes: Number(resolved.size) } : {}),
    ...(Array.isArray(resolved.mirrors) && resolved.mirrors.length
      ? { installerMirrors: resolved.mirrors }
      : {}),
    releaseTag: resolved.version,
    pinVersion: resolved.version,
    ...(bin ? { archiveBin: fillLayout(bin, resolved) } : {}),
    // An address such as SourceForge's `.../<file>/download` is saved under the real file name, so it unpacks as a zip.
    ...(archive === "zip" ? { installerFileName: vendorSources.fileNameOfUrl(resolved.url) } : {}),
    // A program the archive names differently (exiftool(-k).exe) is renamed after unpacking.
    ...(record.archiveRename && typeof record.archiveRename === "object"
      ? {
          archiveRename: Object.fromEntries(
            Object.entries(record.archiveRename).map(([from, to]) => [
              fillLayout(from, resolved),
              fillLayout(to, resolved),
            ]),
          ),
        }
      : {}),
    ...(archive === "file" ? { storeOnly: true } : {}),
    ...(Array.isArray(record.silentArgs) ? { installerArgs: record.silentArgs } : {}),
    // A machine-wide installer (Program Files) asks for administrator rights itself, once, the way winget does.
    ...(record.home === "machine" ? { elevate: true } : {}),
    resolvedPin: {
      digestSource: resolved.digestSource || "none",
      publisher: resolved.publisher || "",
      ...(resolved.expiredCertOk === true ? { expiredCertOk: true } : {}),
      // A file with no published digest is taken by the resolver's own downloader (first-seen hash, signature).
      ownDownload: !/^[0-9a-f]{64}$/.test(String(resolved.sha256 || "")),
      resolved,
    },
  };
}

/** The staged pack of the build for a tool (its stored answer, used only when the PC is offline), or null. */
function stagedPackOf(tool, root) {
  if (!tool?.packId) return null;
  try {
    const pack = require("./toolchain-pack.cjs").packById(tool.packId, root ? { root } : {});
    if (!pack?.url || !/^[0-9a-f]{64}$/.test(String(pack.sha256 || ""))) return null;
    return {
      ok: true,
      id: tool.id,
      version: pack.version,
      tag: pack.version,
      url: pack.url,
      sha256: pack.sha256,
      size: Number(pack.bytes) || 0,
      digestSource: pack.digestSource || "official",
      action: "install",
      offline: true,
      staged: true,
    };
  } catch {
    return null;
  }
}

/** What the resolver is asked for a row: a runner id, a pack's spec, an inline spec, a tool-sources row id, or null. */
function resolverSubject(tool, root) {
  if (tool?.pinRunner) return { runner: tool.pinRunner };
  if (tool?.packId) {
    try {
      const packApi = require("./toolchain-pack.cjs");
      const pack = packApi.packById(tool.packId, root ? { root } : {});
      if (pack) return { spec: packApi.specFor(pack), pack };
    } catch {
      /* the row resolves from its own source below */
    }
  }
  if (tool?.pinSource) return { spec: tool.pinSource };
  const source = toolkitRecordOf(tool)?.source;
  if (source) return { spec: typeof source === "string" ? source : { ...source, id: tool.id } };
  if (tool?.pinRow) return { spec: tool.pinRow };
  return null;
}

/**
 * The second roads of a download: the `download.mirrors` of the row's data (a mirror in a region the vendor's own
 * host serves badly), filled with the resolved version. The digest is the same for every road; a mirror whose
 * placeholders cannot be filled is dropped.
 */
function mirrorsOf(subject, resolved) {
  let download = null;
  if (subject?.spec && typeof subject.spec === "object") download = subject.spec.download;
  else if (typeof subject?.spec === "string")
    download = vendorSources.rowSpec(subject.spec)?.download;
  const templates = Array.isArray(download?.mirrors) ? download.mirrors : [];
  const file = decodeURIComponent(
    String(resolved?.url || "")
      .split("?")[0]
      .split("/")
      .pop() || "",
  );
  const values = {
    version: String(resolved?.version ?? ""),
    tag: String(resolved?.tag ?? ""),
    major: String(resolved?.version ?? "").split(".")[0],
    file,
    fileVersion: (file.match(/\d+(?:\.\d+)+/) || [""])[0],
  };
  const out = [];
  for (const template of templates) {
    const url = String(template).replace(/\{(\w+)\}/g, (_m, key) => values[key] ?? `{${key}}`);
    if (/\{\w+\}/.test(url) || url === resolved?.url || out.includes(url)) continue;
    out.push(url);
  }
  return out;
}

/**
 * The newest official release of a catalogue row, asked from its source through the pin resolver (latest stable, the
 * vendor's digest, reused when the installed copy is current), and the row with that answer as its road. Offline, or
 * when the source gives nothing, the staged pack of the build is used and a notice says so. `{ tool, resolved, notice }`;
 * `resolved` is null for a row that names no source. Never throws.
 * deps: { root, offline, fetchImpl, installed }
 */
async function withResolvedPin(tool, deps = {}) {
  const subject = resolverSubject(tool, deps.root);
  if (!subject) return { tool, resolved: null, notice: null };
  const installedCopy = deps.root
    ? require("./managed-install.cjs").installedBin(deps.root, tool)
    : null;
  const installed = deps.installed
    ? deps.installed
    : installedCopy?.version
      ? { version: String(installedCopy.version), path: installedCopy.bin }
      : null;
  const opts = {
    ...(deps.root ? { root: deps.root } : {}),
    ...(installed ? { installed } : {}),
    ...(deps.offline ? { offline: true } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.runId ? { runId: deps.runId } : {}),
  };
  let resolved = null;
  try {
    resolved = subject.runner
      ? await engineInstall.resolveRunner(subject.runner, opts)
      : await pinResolver.resolve(subject.spec, opts);
  } catch {
    resolved = null;
  }
  if (resolved?.ok && subject.pack) {
    const checked = require("./toolchain-pack.cjs").checkResolved(subject.pack, resolved);
    if (!checked.ok) resolved = { ...resolved, ok: false, reason: checked.reason };
  }
  if (resolved?.ok && resolved.url) {
    const mirrors = mirrorsOf(subject, resolved);
    resolved = mirrors.length ? { ...resolved, mirrors } : resolved;
    return { tool: withToolkitPin(tool, resolved), resolved, notice: resolved.notice || null };
  }
  // Reused: the installed copy is the newest the source can tell, nothing to download.
  if (resolved?.ok && resolved.action === "reuse") {
    upgradeArchiveStamp(tool, installedCopy, deps.root);
    return { tool, resolved, notice: resolved.notice || null };
  }
  const staged = stagedPackOf(tool, deps.root);
  if (staged) {
    return {
      tool: withToolkitPin(tool, staged),
      resolved: staged,
      notice: `the official source could not be asked${resolved?.reason ? ` (${resolved.reason})` : ""}; the staged pack ${staged.version} is used`,
    };
  }
  return { tool, resolved: resolved || null, notice: resolved?.reason || null };
}

/**
 * The tool with the feed's installer, digest and arguments in place of any pin. A mirror written for the pin serves
 * the pinned file, so it is kept only when the feed names the same digest; a newer release has its own mirrors.
 */
function applyFeed(tool, feed) {
  const samePin = !!tool.sha256 && tool.sha256 === feed.install.sha256;
  return {
    ...tool,
    installerUrl: feed.install.url,
    sha256: feed.install.sha256,
    needBytes: feed.bytes || 0,
    installerMirrors: [...(feed.mirrors || []), ...(samePin ? tool.installerMirrors || [] : [])],
    ...(feed.installerArgs ? { installerArgs: feed.installerArgs } : {}),
    ...(feed.bin ? { feedBin: feed.bin, archiveBin: feed.bin } : {}),
    releaseTag: feed.version,
    ...(feed.portable ? { portableExe: true } : {}),
    // A bare program placed by FRIDAY is never run as an installer: its SHA-256 from the vendor's own host is the check.
    verifySignature: !feed.portable && (feed.kind === "exe" || feed.kind === "msi"),
    ...(feed.allowUnsigned ? { allowUnsigned: true } : {}),
  };
}

async function withLatestRelease(tool) {
  if (!tool.release) return tool;
  let latest = null;
  try {
    latest = await require("./local-library.cjs").latestOfficialRelease(tool.release);
  } catch {
    latest = null;
  }
  if (!latest?.url) return tool;
  return {
    ...tool,
    installerUrl: latest.url,
    sha256: latest.sha256 || tool.sha256,
    needBytes: latest.bytes || tool.needBytes,
    releaseTag: latest.tag,
  };
}

/** What FRIDAY can put in place from a data-file download: run an installer, or unpack into its own folder. */
const DATA_FILE_ARCHIVES = new Set(["exe", "msi", "zip", "tar.gz"]);

/** A row bundled in the app (data file `notifyOnly`) reports a newer version and never changes at run time. */
const isNotifyOnly = (tool) =>
  tool?.notifyOnly === true || vendorSources.rowSpec(tool?.id)?.notifyOnly === true;

/**
 * The row's own download from its data file, as a checked plan: the newest version from the row's source chain, the
 * address from `download.urlTemplate`, the digest read again from its digest source, the pin and the digest in
 * agreement, plain silent switches. `{ ok: false }` says why; `reused: true` means the installed copy is already the
 * newest (nothing to download). Nothing is downloaded here.
 * deps: { root, toolSources, fetchImpl, store, now, installedVersion }
 */
async function dataFileDownload(tool, deps = {}) {
  const spec = vendorSources.rowSpec(tool?.id, { toolSources: deps.toolSources });
  if (!spec?.download?.urlTemplate)
    return { ok: false, error: "the row has no download address in its data file" };
  if (spec.notifyOnly)
    return { ok: false, notifyOnly: true, error: "bundled: shows a newer version only" };
  const archive = spec.download.archive || "";
  if (!DATA_FILE_ARCHIVES.has(archive))
    return { ok: false, error: `FRIDAY cannot unpack a ${archive || "plain"} download yet` };
  if ((archive === "zip" || archive === "tar.gz") && !tool.archiveBin)
    return { ok: false, error: "the row names no program path inside the archive" };
  const plan = await vendorSources.planRowDownload(tool.id, {
    toolSources: deps.toolSources,
    sources: vendorSources.chainFor(tool, { toolSources: deps.toolSources }),
    fetchImpl: deps.fetchImpl,
    store: deps.store,
    now: deps.now,
    ...(tool.pinVersion && tool.sha256
      ? { pin: { version: tool.pinVersion, sha256: tool.sha256 } }
      : {}),
  });
  if (!plan.ok) return plan;
  const have = String(deps.installedVersion || "");
  if (/\d/.test(have) && vendorSources.compareVersions(have, plan.version) >= 0)
    return { ok: false, reused: true, version: plan.version, installed: have };
  return plan;
}

/**
 * The msiexec properties of a per-user install of a dual-purpose MSI: ALLUSERS=2 with MSIINSTALLPERUSER=1 installs for the
 * current user only, with no permission prompt (Windows Installer, Single Package Authoring).
 */
const MSI_PER_USER_PROPERTIES = Object.freeze(["ALLUSERS=2", "MSIINSTALLPERUSER=1"]);

/** Silent-run command for a downloaded installer. A zip is unpacked, not executed. */
function installerCommand(file, tool, root) {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".msi") {
    return [
      "msiexec",
      ["/i", file, "/qn", "/norestart", ...(tool?.msiPerUser ? MSI_PER_USER_PROPERTIES : [])],
    ];
  }
  if (ext === ".zip") {
    const plan = archiveInstallCommand(file, root, tool);
    fs.mkdirSync(plan.dest, { recursive: true });
    extractZip(file, plan.dest);
    renameUnpacked(plan.dest, tool.archiveRename);
    if (tool.embedPth) require("./toolchain-pack.cjs").writeEmbedPth(plan.dest);
    return plan.command;
  }
  if (ext === ".exe" && tool.portableExe) {
    // A program published as one bare file (jq, yq, kubectl): placed under the FRIDAY folder, never run as an installer.
    const plan = archiveInstallCommand(file, root, tool);
    const name = path.basename(String(tool.archiveBin || path.basename(file)));
    fs.mkdirSync(plan.dest, { recursive: true });
    const placed = placeStoredFile(file, path.join(plan.dest, name));
    if (!placed.ok) throw new Error(placed.error);
    return plan.command;
  }
  if (ext === ".phar") {
    // A PHP archive is kept next to a one-line launcher, so `composer` works from any terminal.
    const plan = archiveInstallCommand(file, root, tool);
    fs.mkdirSync(plan.dest, { recursive: true });
    const phar = tool.pharFile || path.basename(file);
    fs.copyFileSync(file, path.join(plan.dest, phar));
    fs.writeFileSync(
      path.join(plan.dest, tool.archiveBin || "composer.bat"),
      `@echo off\r\nphp "%~dp0${phar}" %*\r\n`,
    );
    return plan.command;
  }
  if (ext === ".gz" || file.toLowerCase().endsWith(".tar.gz")) {
    const plan = archiveInstallCommand(file, root, tool);
    fs.mkdirSync(plan.dest, { recursive: true });
    extractTarArchive(file, plan.dest);
    return plan.command;
  }
  const args = Array.isArray(tool.installerArgs) ? [...tool.installerArgs] : ["/S"];
  // Only tools that document a target-path switch get one, pointed at the
  // FRIDAY root the owner selected.
  if (tool.installerPathArg && root) {
    args.push(`${tool.installerPathArg}${path.join(root, "runtime", tool.id || "tool")}`);
  }
  return [file, args];
}

/**
 * The resource governor's lanes for the heavy steps of an engine install (set by main.cjs; without it they just run).
 * `run(kind, fn, signal)` is the governor's `run` with the install or download cap.
 */
let jobRunner = null;
const setJobRunner = (fn) => {
  jobRunner = typeof fn === "function" ? fn : null;
};
const inLane = (kind, fn, signal) => (jobRunner ? jobRunner(kind, fn, signal) : fn());

/** `execFile` as `{ code, output }` for pip and the Python probes of an engine install. */
function execCapture(exe, args, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) =>
        resolve({
          code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
          output: `${stdout || ""}${stderr || ""}`,
        }),
    );
  });
}

/**
 * The owner removed a GPU or DirectML build of ONNX Runtime from its own row: setup's proof of that build
 * (runtime/setup-ledger.json `package:<dist>`) is set to skipped, so neither the pip guard nor the boot self-heal
 * (electron/kernel-deps.cjs provenGpuOnnxRuntime) puts back a build the owner took out. Setup proves it again when it
 * installs it. `ledger` replaces the writer (tests). Best effort, never throws.
 */
function forgetProvenOnnxBuild(bundle, root, ledger = null) {
  try {
    const dists = (bundle?.parts || [])
      .map((part) => String(part.dist || "").toLowerCase())
      .filter((dist) => dist === "onnxruntime-gpu" || dist === "onnxruntime-directml");
    if (!root || !dists.length) return;
    const file = ledger
      ? null
      : require("./resource-paths.cjs").resolveResourceFile("scripts/setup-ledger.cjs");
    const book = ledger || (file ? require(file) : null);
    if (!book || typeof book.setItem !== "function") return;
    const items =
      typeof book.readLedger === "function" ? book.readLedger({ root })?.items || {} : {};
    for (const dist of dists)
      if (items[`package:${dist}`]?.state === "verified")
        book.setItem(
          `package:${dist}`,
          { state: "skipped", reason: "removed from the Install Manager by the owner" },
          { root },
        );
  } catch {
    /* the record is a courtesy; the removal itself is done */
  }
}

/**
 * The job of the CPU ONNX Runtime row while a GPU or DirectML build provides the module: `{ skipped, version, line }`
 * (nothing runs), `{ refused, line }` when the venv could not be read at all (nothing runs, the job fails), or null when
 * no such build is installed and the job goes ahead. A CPU wheel found beside that build
 * is the broken state the GPU build's restore repairs (electron/kernel-deps.cjs), so that runs here. Never throws.
 */
async function keptOnnxVariant(
  bundle,
  { root, freeze, restore, python, read, say = () => {} } = {},
) {
  let frozen = null;
  try {
    frozen = await freeze();
  } catch {
    frozen = null;
  }
  // An empty freeze is pip not answering (a venv always lists pip), not an empty venv: the one reader the guard uses
  // (pip list, else the `*.dist-info` folder names) decides, and a venv it cannot read at all installs nothing.
  if (!frozen || typeof frozen.get !== "function" || !frozen.size) {
    let venv = null;
    try {
      venv = python || (await resolvePython(path.join(__dirname, "..")));
    } catch {
      venv = null;
    }
    if (venv) {
      let state = null;
      try {
        state = await (read || require("./kernel-deps.cjs").installedOnnxRuntimes)(venv);
      } catch {
        state = null;
      }
      if (!state || state.unreadable)
        return {
          refused: "could not read the installed onnxruntime build",
          line: "not installed: could not read the installed onnxruntime build (pip list and the site-packages folders did not answer)",
        };
      frozen = new Map();
      for (const row of state.gpu || [])
        frozen.set(String(row.name).toLowerCase(), String(row.version || ""));
      if (state.plain) frozen.set("onnxruntime", state.plainVersion || "?");
    }
  }
  const holder = frozen ? onnxRuntimeHolder(frozen) : null;
  if (!holder?.build || !bundle.conflicts.includes(holder.dist)) return null;
  const skipped = `the ${holder.build} provides onnxruntime`;
  if (frozen.get("onnxruntime")) {
    say(`the CPU onnxruntime wheel sits beside ${holder.dist}; putting ${holder.dist} back`);
    try {
      const venv = python || (await resolvePython(path.join(__dirname, "..")));
      const kernelDeps = require("./kernel-deps.cjs");
      const put = await (restore || kernelDeps.restoreGpuOnnxRuntime)({
        python: venv,
        before: { gpu: [{ name: holder.dist, version: holder.version }], plain: true },
        root,
        log: say,
      });
      if (put?.restored && put.ok) loadPipFreeze(true).catch(() => {});
    } catch {
      /* the GPU row's repair stays the way back */
    }
  }
  return {
    skipped,
    version: holder.version,
    line: `${skipped} (${holder.dist} ${holder.version}); the CPU build is not installed over it. Update or repair the ${holder.build} from its own row.`,
  };
}

/**
 * Install, update, repair or remove a row that installs through electron/engine-install.cjs: a zip engine
 * (`tool.engine`: llama.cpp, FFmpeg LGPL build, stable-diffusion.cpp) or a bundle of pinned wheels
 * (`tool.pipBundle`: the CUDA runtime pair, the ONNX Runtime variants). The new copy is built next to the old one
 * and swapped in only after it was checked; any failure leaves the old install as it was.
 */
async function runEngineJob({ tool, action, root }, emit, hooks = {}) {
  const id = tool.id;
  const key = `${id}:${action}`;
  const say = (line, extra = {}) => emit({ id, action, phase: "Running", line, ...extra });
  const fail = (error, extra = {}) => {
    emit({ id, action, ok: false, phase: "Failed", error });
    return { ok: false, error, ...extra };
  };
  if (!root) return fail("no FRIDAY folder is selected; choose one first");
  const abort = new AbortController();
  downloadAborts.set(key, abort);
  const feeds = vendorSources.storeFor(root);
  const progress = (name) => (event) =>
    emit({
      id,
      action,
      phase: "Downloading",
      line: `${event.status || "downloading"}${event.percent != null ? ` ${event.percent}%` : ""}`,
      percent: event.percent,
      bytesDone: event.bytesDone,
      bytesTotal: event.bytesTotal,
      speedMbps: event.speedMbps,
      etaSeconds: event.etaSeconds,
      source: name,
    });
  try {
    if (tool.engine) {
      const spec = engineInstall.ENGINES[tool.engine];
      if (!spec) return fail(`${id} has no engine definition`);
      if (action === "uninstall") {
        const gone = engineInstall.uninstallEngine(root, spec);
        emit({ id, action, ok: true, phase: "Done", line: gone ? "removed" : "nothing to remove" });
        return { ok: true };
      }
      // FRIDAY's own build has no vendor feed: owner release asset, local build folder, then the official engine.
      const own = spec.origin === "friday-own";
      let release = null;
      if (!own) {
        const answer = await vendorSources.resolveLatest(
          spec.id,
          engineInstall.engineSources(spec),
          { store: feeds, force: true },
        );
        release = engineInstall.releaseForInstall(spec, answer);
        if (!release.ok) return fail(release.error);
        say(
          release.usedPin
            ? `the release list could not be read; using the pinned release ${release.tag}`
            : `newest official release is ${release.tag} (${release.source})`,
        );
      }
      const python = await resolvePython(path.join(__dirname, ".."));
      const pyRun = python
        ? (cmd, args) =>
            execCapture(cmd, [...(python.prefix || []), ...args], { timeoutMs: 10 * 60_000 }).then(
              (r) => ({
                ok: r.code === 0,
                output: r.output.trim(),
                error: r.code === 0 ? null : r.output.trim().slice(-300),
              }),
            )
        : null;
      const engineDeps = {
        download: (url, dest, o) =>
          require("./model-download.cjs").downloadUrl(url, dest, {
            onEvent: progress(new URL(url).hostname),
            signal: abort.signal,
            sha256: o.sha256,
            label: `Downloading ${path.basename(dest)}`,
            // Engine files come from release answers: their host must be on config/download-hosts.json (GitHub is).
          }),
        extract: (zip, dest) =>
          pyRun
            ? llamaRuntime.extractZip(zip, dest, { python: python.exe, run: pyRun })
            : Promise.resolve({
                ok: false,
                error: "a Python runtime is needed to unpack the zip safely",
              }),
        health: (bin, args) => mainRunnerHealth(root, spec, bin, args),
        fetchText: async (url) => {
          const { fetchCompat } = require("./net-fetch.cjs");
          return (await fetchCompat(url, { signal: AbortSignal.timeout(8000) })).text();
        },
        diskFree: (dir) => diskRoom(dir),
        run: (kind, fn) => inLane(kind, fn, abort.signal),
        emit: (line) => say(line),
      };
      const facts = { facts: readFacts(), computeCap: await readComputeCap() };
      if (own) {
        const done = await engineInstall.installOwnEngine(
          root,
          { ...facts, ...(hooks.own || {}) },
          { ...engineDeps, ...(hooks.deps || {}) },
        );
        for (const a of done.attempts.filter((x) => !x.ok)) say(`${a.source}: ${a.reason}`);
        if (!done.ok) return fail(done.error, { fellBack: done.fellBack });
        const note = done.reused
          ? "already the recorded build and healthy, nothing was downloaded"
          : `from the ${done.source === "release" ? "release asset" : "local build folder"}`;
        emit({
          id,
          action,
          ok: true,
          phase: "Done",
          version: done.tag,
          line: `installed ${spec.label} ${done.tag} (${note})${
            done.outdated ? "; own build outdated, the official engine stays active" : ""
          } at ${done.bin || root}`,
        });
        return {
          ok: true,
          version: done.tag,
          source: done.source,
          reused: Boolean(done.reused),
          outdated: Boolean(done.outdated),
        };
      }
      const out = await engineInstall.installEngine(root, spec, { release, ...facts }, engineDeps);
      if (!out.ok) {
        for (const a of out.attempts.filter((x) => !x.ok)) say(`${a.backend}: ${a.reason}`);
        return fail(out.error);
      }
      for (const f of out.steppedDown || out.fellBack)
        say(`${f.backend} was not used: ${f.reason}`);
      emit({
        id,
        action,
        ok: true,
        phase: "Done",
        version: out.version,
        line: `installed ${spec.label} ${out.version} (${out.backend} build) at ${out.bin || root}`,
      });
      return { ok: true, version: out.version, backend: out.backend, fellBack: out.fellBack };
    }

    // A bundle of pinned wheels.
    const bundle = engineInstall.PIP_BUNDLES[tool.pipBundle];
    if (!bundle) return fail(`${id} has no wheel bundle`);
    // The CPU ONNX Runtime row never installs, updates, repairs or removes anything while a GPU or DirectML build provides
    // the module: its wheel would replace that build's files (the bulk bar and update-all reach this same job).
    if (bundle.keepsVariants) {
      const kept = await keptOnnxVariant(bundle, {
        root,
        freeze: hooks.freeze || (() => loadPipFreeze(true)),
        restore: hooks.restoreGpu,
        ...(hooks.python ? { python: hooks.python } : {}),
        ...(hooks.readOnnx ? { read: hooks.readOnnx } : {}),
        say,
      });
      if (kept?.refused) return fail(kept.line);
      if (kept) {
        emit({ id, action, ok: true, phase: "Done", version: kept.version, line: kept.line });
        return { ok: true, skipped: kept.skipped, version: kept.version };
      }
    }
    const python = await pythonForPip({ create: action !== "uninstall" });
    if (!python) return fail("no Python runtime is available; run Setup first");
    const exec = (exe, args, o) => execCapture(exe, args, o);
    if (action === "uninstall") {
      const gone = await exec(python.exe, [
        ...(python.prefix || []),
        "-m",
        "pip",
        "uninstall",
        "-y",
        ...bundle.parts.map((p) => p.dist),
      ]);
      loadPipFreeze(true).catch(() => {});
      if (gone.code !== 0)
        return fail(`pip could not remove it: ${gone.output.trim().slice(-200)}`);
      forgetProvenOnnxBuild(bundle, root, hooks.ledger);
      emit({ id, action, ok: true, phase: "Done", line: "removed" });
      return { ok: true };
    }
    const tag = (
      await exec(python.exe, [
        ...(python.prefix || []),
        "-c",
        "import sys;print('cp%d%d' % sys.version_info[:2])",
      ])
    ).output.trim();
    // The dependencies the bundle's wheels declare are read first (PyPI's own metadata) and become parts of the bundle, so
    // the --no-deps install below is closed by itself. A reader the caller replaced (tests) keeps its own answers.
    if (!hooks.resolveLatest)
      await engineInstall
        .resolveBundleWheels([tool.pipBundle], {
          root,
          ...(/^cp\d+$/.test(tag) ? { python: tag } : {}),
        })
        .catch(() => null);
    const resolved = await resolveWheelAnswers(bundle, {
      tag,
      store: feeds,
      resolve: hooks.resolveLatest,
    });
    const plan = engineInstall.planWheels(bundle, resolved, {
      pyTag: /^cp\d+$/.test(tag) ? tag : null,
    });
    if (!plan.ok) return fail(plan.error);
    say(`installing ${plan.wheels.map((w) => `${w.dist} ${w.version}`).join(" and ")}`);
    const out = await engineInstall.installPinnedWheels(root, bundle, plan, python, {
      exec,
      freeze: () => loadPipFreeze(true),
      run: (kind, fn) => inLane(kind, fn, abort.signal),
      emit: (line) => say(line),
      force: action === "repair",
      warm: true,
    });
    loadPipFreeze(true).catch(() => {});
    if (!out.ok) return fail(out.error, { rolledBack: Boolean(out.rolledBack) });
    // The installed feed build is remembered as the resolver's stored answer, which the row's detection and Setup read.
    for (const part of bundle.parts) {
      if (part.pin && engineInstall.WHEEL_FEEDS[part.pin])
        await engineInstall
          .resolveRunner(`wheel:${part.pin}`, {
            root,
            ...(/^cp\d+$/.test(tag) ? { python: tag } : {}),
          })
          .catch(() => null);
    }
    const versions = Object.values(out.versions);
    emit({
      id,
      action,
      ok: true,
      phase: "Done",
      version: versions.at(-1),
      line: `installed ${Object.entries(out.versions)
        .map(([d, v]) => `${d} ${v}`)
        .join(", ")}${out.removed.length ? `; removed ${out.removed.join(", ")}` : ""}`,
    });
    return { ok: true, versions: out.versions };
  } catch (error) {
    return fail(String(error?.message || error).slice(0, 240));
  } finally {
    downloadAborts.delete(key);
  }
}

/** scripts/prefetch-models.cjs: in the checkout, or in the packaged copy beside the archive (resources/scripts). */
function loadPrefetchModels() {
  const file = require("./resource-paths.cjs").resolveResourceFile("scripts/prefetch-models.cjs");
  if (file) return require(file);
  const checkout = path.join(__dirname, "..", "scripts", "prefetch-models.cjs");
  if (fs.existsSync(checkout)) return require(checkout);
  throw new Error("Cannot find scripts/prefetch-models.cjs");
}

/**
 * The newest answer of every wheel of a bundle, kept under the name `planWheels` reads: the pin key of a part that has one
 * (the CUDA 12 ONNX Runtime is `onnxruntime-gpu-cu12`; its pip name `onnxruntime-gpu` is PyPI's CUDA 13 build), else the
 * distribution. A feed wheel is asked for the running Python (`tag`, `cp313`). `resolve` replaces the network reader (tests).
 */
async function resolveWheelAnswers(bundle, { tag = "", store = null, resolve, fetchImpl } = {}) {
  const ask = resolve || vendorSources.resolveLatest;
  const resolved = {};
  for (const part of bundle.parts) {
    const key = part.pin || part.dist;
    resolved[key] = await ask(
      key,
      engineInstall.wheelSources(key, { python: /^cp\d+$/.test(tag) ? tag : undefined }),
      { store, force: true, ...(fetchImpl ? { fetchImpl } : {}) },
    );
  }
  return resolved;
}

/**
 * Install, update or repair FRIDAY Core: the optional Core job of scripts/prefetch-models.cjs (`--core`), run in
 * process so its log lines are the job's progress and a failure is a Failed event, never a throw. `hooks.prefetch`
 * replaces the module (tests). Files already on disk at the pinned size are not fetched again.
 */
async function runCoreJob({ tool, action, root }, emit, hooks = {}) {
  const id = tool.id;
  const repair = "node scripts/prefetch-models.cjs --core";
  const fail = (error) => {
    emit({ id, action, ok: false, phase: "Failed", error: `${error}; finish it with: ${repair}` });
    return { ok: false, error };
  };
  if (!root) return fail("no FRIDAY folder is selected; choose one first");
  const notes = [];
  try {
    const prefetch = hooks.prefetch || loadPrefetchModels();
    const rows = await prefetch.prefetchCore(root, {
      log: (line) => {
        const text = String(line)
          .replace(/^\[FRIDAY\]\s+/, "")
          .trim();
        if (!text) return;
        notes.push(text);
        emit({ id, action, phase: "Running", line: text });
      },
    });
    if (!rows.length) return fail(notes.at(-1) || "nothing was fetched");
    const failed = rows.filter((row) => !row.ok);
    if (failed.length) return fail(failed.map((row) => `${row.id}: ${row.error}`).join("; "));
    emit({
      id,
      action,
      ok: true,
      phase: "Done",
      line: "FRIDAY Core and recall weights are on this PC",
    });
    return { ok: true };
  } catch (err) {
    return fail(String((err && err.message) || err));
  }
}

/**
 * `officialOnly` (set by scripts/prefetch-toolkit.cjs for a tool with no pinned hash or with fetchPolicy official-only):
 * the file is fetched from the vendor's own address only, never from a mirror, a proxy road or FRIDAY's release copy,
 * because no hash can judge those copies.
 */
/** One install, update or uninstall job; its outcome is recorded once (see `recordedOutcome`). */
function runJob(args, emit) {
  const tool = toolById(args.id);
  // The version on this PC before an update (read before the job starts), so a later rollback has a recorded version
  // to go back to.
  if (tool && args.action === "update" && !args.versionBefore) {
    return versionBeforeJob(tool, args.root).then((was) =>
      runJob({ ...args, versionBefore: was || "unknown" }, emit),
    );
  }
  const before = tool && /\d/.test(String(args.versionBefore || "")) ? args.versionBefore : null;
  let job = runJobSteps(args, emit);
  // An update of a machine-wide installer can remove the old copy and fail to put the new one: the tool is looked for
  // again afterwards and installed again when it is gone.
  if (tool && tool.machineWide && args.action === "update")
    job = Promise.resolve(job).then((outcome) => ensureStillInstalled(tool, args, emit, outcome));
  if (before)
    job = Promise.resolve(job).then((outcome) => {
      if (outcome?.ok && !outcome.reused && outcome.version)
        noteVersionChange(args.root, tool, before, String(outcome.version));
      return outcome;
    });
  const recorded = tool ? recordedOutcome(tool, args.action, args.root, Promise.resolve(job)) : job;
  // Only this tool's newest is read again after its job (and winget's upgrade row is dropped once the job worked), so
  // the row stops saying "Update available" without a full re-read of every source after each queued job.
  return Promise.resolve(recorded).then(
    (outcome) => {
      forgetLatest(tool, Boolean(outcome?.ok));
      if (tool?.installVia) forgetLatest(toolById(tool.installVia), Boolean(outcome?.ok));
      return outcome;
    },
    (error) => {
      forgetLatest(tool, false);
      throw error;
    },
  );
}

/**
 * Drop one tool's remembered newest version (and the names its catalog rows show), so the next quiet
 * `latestVersions()` asks its sources again for this tool alone. After a job that worked, winget's `upgrade` row for
 * the package is dropped too: the copy was just installed or updated, so the old "available" answer is spent.
 */
function forgetLatest(tool, succeeded = false) {
  if (!tool?.id) return;
  latestCache.delete(tool.id);
  for (const shown of DISPLAY_IDS.get(tool.id) || []) latestCache.delete(shown);
  if (succeeded && tool.winget && wingetUpgradeCache.table) {
    const vendor = require("./vendor-sources.cjs");
    const table = { ...wingetUpgradeCache.table };
    // The exact Id, and a cell winget shortened with "…" that stands for it.
    for (const key of Object.keys(table)) {
      if (
        key === tool.winget ||
        vendor.wingetTableValue({ [key]: 1 }, tool.winget, knownWingetIds()) === 1
      )
        delete table[key];
    }
    wingetUpgradeCache = { ...wingetUpgradeCache, table };
  }
}

/** The cached `winget upgrade` table, `{ at, table }`; `next` replaces it (tests and a caller that read it itself). */
function wingetUpgradeSnapshot(next) {
  if (next && typeof next === "object")
    wingetUpgradeCache = { at: Number(next.at) || 0, table: { ...(next.table || {}) } };
  return wingetUpgradeCache;
}

/* ---------------------------------------------------------- rollback record */

/**
 * The installer's own record of version changes it made (`<root>\temporary\downloads\tool-versions.json`):
 * per tool `{ previous, current, at }`, written after an update or a rollback that changed the version. A rollback
 * goes back only to a version recorded here, never to a version the renderer names.
 */
const VERSION_HISTORY_FILE = "tool-versions.json";

function versionHistoryFile(root) {
  return root ? path.join(root, "temporary", "downloads", VERSION_HISTORY_FILE) : "";
}

/**
 * The recorded version changes, `{ [toolId]: { previous, current, at } }`. A scan asks once per installed row, so the
 * parsed file is kept while its size and time stamp are unchanged (a write by `noteVersionChange` changes them); a copy
 * is returned, so a caller cannot change the kept one.
 */
let versionHistoryMemo = { file: "", stamp: "", tools: {} };
function readVersionHistory(root) {
  try {
    const file = versionHistoryFile(root);
    if (!file) return {};
    const stat = fs.statSync(file);
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    if (versionHistoryMemo.file !== file || versionHistoryMemo.stamp !== stamp) {
      const all = JSON.parse(fs.readFileSync(file, "utf8"));
      const tools =
        all && all.schema === 1 && all.tools && typeof all.tools === "object" ? all.tools : {};
      versionHistoryMemo = { file, stamp, tools };
    }
    return { ...versionHistoryMemo.tools };
  } catch {
    return {};
  }
}

/** Record that `tool` went from `before` to `after` on this PC. False when nothing changed or nothing could be written. */
function noteVersionChange(root, tool, before, after) {
  const was = String(before || "").trim();
  const now = String(after || "").trim();
  if (!root || !tool?.id || !/\d/.test(was) || !/\d/.test(now) || sameVersion(was, now))
    return false;
  try {
    const file = versionHistoryFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tools = readVersionHistory(root);
    tools[tool.id] = {
      previous: was.slice(0, 80),
      current: now.slice(0, 80),
      at: new Date().toISOString(),
    };
    fs.writeFileSync(file, `${JSON.stringify({ schema: 1, tools }, null, 2)}\n`);
    versionHistoryMemo = { file: "", stamp: "", tools: {} };
    return true;
  } catch {
    return false;
  }
}

/** Two version strings name the same release (2.45.1 and 2.45.1.windows.1 are not; 1.2 and 1.2.0 are). Pure. */
function sameVersion(a, b) {
  const x = String(a || "").trim();
  const y = String(b || "").trim();
  if (!x || !y) return false;
  if (x === y) return true;
  return !vendorSources.isNewerVersion(x, y) && !vendorSources.isNewerVersion(y, x);
}

/** The version shown for a tool by the last scan, else a fresh probe of it. Never throws; null when unknown. */
async function versionBeforeJob(tool, root) {
  try {
    const seen = (lastDetect.tools || []).find((row) => row && row.id === tool.id);
    if (seen?.installed && seen.version) return String(seen.version);
    const probe = await probeTool(
      tool,
      await loadPipFreeze(false),
      await loadWingetList(false),
      root,
    );
    return probe?.installed && probe.version ? String(probe.version) : null;
  } catch {
    return null;
  }
}

/**
 * Can this row go back, and to what? `{ ok: true, previous }` when the record holds the version before FRIDAY's last
 * update of it, the copy on this PC is still the version that update put there, and a package manager can install an
 * older version (winget `--version`, npm `pkg@x`, pip `pkg==x`). Otherwise `{ ok: false, reason }`. Pure apart from
 * reading the record (`history` injectable).
 */
function rollbackTarget(tool, installedVersion, { root = "", history = null } = {}) {
  const name = tool?.name || tool?.id || "this tool";
  if (!tool) return { ok: false, reason: "unknown tool" };
  // A row whose package manager is not its update road: bundled with FRIDAY, an MSI that winget would remove and put
  // back in two steps (Node.js), its own install logic, a wheel from a vendor index (CUDA PyTorch: plain pip would put
  // the CPU build back), a pip package FRIDAY never installs, or an archived package.
  const ownRoad =
    isNotifyOnly(tool) ||
    tool.noWingetUpgrade ||
    typeof tool.customCommand === "function" ||
    tool.pipIndex ||
    tool.deprecated ||
    (tool.pip && voiceInstall.blockedPip(tool.manual));
  if (ownRoad) {
    return {
      ok: false,
      reason: `${name} is not put back by a package manager here; install the release you want from ${tool.url || "its official site"}`,
    };
  }
  if (!tool.winget && !tool.npm && !(tool.pip && !/[<>=!~\s;@]/.test(String(tool.pip)))) {
    return {
      ok: false,
      reason: `${name} has no package manager that can put an older version back; install the release you want from ${tool.url || "its official site"}`,
    };
  }
  const record = (history || readVersionHistory(root))[tool.id];
  if (!record || !/\d/.test(String(record.previous || ""))) {
    return {
      ok: false,
      reason: `no earlier version of ${name} is recorded on this PC: rollback is offered after FRIDAY updates it`,
    };
  }
  const installed = String(installedVersion || "");
  if (installed && record.current && !sameVersion(installed, record.current)) {
    return {
      ok: false,
      reason: `${name} changed outside FRIDAY since its last update (recorded ${record.current}, found ${installed}), so the recorded ${record.previous} is not put back`,
    };
  }
  return { ok: true, previous: String(record.previous), current: String(record.current || "") };
}

/** The package-manager command that installs `version` of a row, or null. Pure apart from finding Python. */
async function rollbackCommand(tool, version, opts = {}) {
  const v = String(version || "").trim();
  if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/.test(v)) return null;
  if (tool.winget) {
    return [
      "winget",
      [
        "install",
        "--id",
        tool.winget,
        "--exact",
        "--version",
        v,
        "--force",
        "--silent",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--disable-interactivity",
        "--source",
        "winget",
      ],
    ];
  }
  if (tool.npm) return [WIN ? "npm.cmd" : "npm", ["install", "-g", `${tool.npm}@${v}`]];
  if (tool.pip && !/[<>=!~\s;@]/.test(String(tool.pip))) {
    const python = opts.python || (await pythonForPip({ create: false }));
    if (!python) return null;
    return pipInstallCommand(python, [
      ...python.prefix,
      "-m",
      "pip",
      "install",
      "--prefer-binary",
      `${tool.pip}==${v}`,
    ]);
  }
  return null;
}

/**
 * A rollback: the version recorded before FRIDAY's last update of the row is installed again through its package
 * manager, then the tool is probed. It succeeds only when the probe reads that version; otherwise it says what is on
 * the PC. With no recorded version it is a manual answer and nothing runs.
 * deps (tests): { probe(tool) -> probe, launch(cmd) -> exit code, history, python }
 */
async function runRollback({ tool, id, root }, emit, deps = {}) {
  const action = "rollback";
  const name = tool.name || id;
  const probeNow = async () =>
    deps.probe
      ? deps.probe(tool)
      : probeTool(tool, await loadPipFreeze(true), await loadWingetList(true), root);
  const manual = (line) => {
    emit({ id, action, ok: false, manual: true, phase: "Manual", line });
    return { ok: false, manual: true, error: line };
  };
  const before = await probeNow();
  if (!before?.installed)
    return manual(`${name} is not installed, so there is nothing to roll back`);
  const target = rollbackTarget(tool, before.version, { root, history: deps.history || null });
  if (!target.ok) return manual(target.reason);
  const cmd = await rollbackCommand(tool, target.previous, { python: deps.python });
  if (!cmd) return manual(`${name} cannot be put back to ${target.previous} automatically`);
  emit({
    id,
    action,
    phase: "Running",
    line: `[rollback] putting ${name} ${target.previous} back (now ${before.version || "unknown"}): ${cmd[0]} ${cmd[1].join(" ")}`,
  });
  const code = deps.launch
    ? await deps.launch(cmd)
    : await (async () => {
        const pipGuard = await guardPipCommand(cmd, {
          root,
          what: name,
          log: (line) => emit({ id, action, phase: "Running", line: `[rollback] ${line}` }),
        });
        if (pipGuard.refused) {
          emit({ id, action, phase: "Running", line: `[rollback] not run: ${pipGuard.refused}` });
          return 1;
        }
        const exit = await launchRollback(`${id}:${action}`, pipGuard.cmd);
        await pipGuard.restore();
        return exit;
      })();
  if (!deps.probe) await refreshProcessPath(root);
  const after = await probeNow();
  const back = Boolean(after?.installed) && sameVersion(after.version, target.previous);
  if (back) {
    if (root) noteVersionChange(root, tool, before.version, after.version);
    const line = `${name} rolled back to ${after.version}`;
    emit({ id, action, ok: true, phase: "Done", version: after.version, line });
    return { ok: true, version: after.version };
  }
  const error = `${name} is still at ${after?.version || (after?.installed ? "an unknown version" : "nothing (not found)")}: the installer did not put ${target.previous} back (exit ${code})`;
  emit({ id, action, ok: false, phase: "Failed", error });
  return { ok: false, error, version: after?.version || null };
}

/** Run one rollback command, tracked as a job (so Cancel can stop it); resolves with its exit code. */
function launchRollback(key, cmd) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCommand(cmd[0], cmd[1]);
    } catch {
      resolve(-1);
      return;
    }
    jobs.set(key, child);
    child.on("error", () => {
      jobs.delete(key);
      resolve(-1);
    });
    child.on("close", (code) => {
      jobs.delete(key);
      resolve(code);
    });
  });
}

/**
 * After an update of a machine-wide row (Node.js, Python, Git, PowerShell 7): the tool is detected again. When it no
 * longer answers (an installer removed the old copy and did not finish the new one) the same job runs as an install,
 * so the PC never stays without the tool the update started from. `probe` and `reinstall` are injectable for tests.
 * Returns the outcome of the update when the tool is still there, else the outcome of the install.
 */
async function ensureStillInstalled(tool, args, emit, outcome, deps = {}) {
  const name = tool.name || tool.id;
  let present = true;
  try {
    const probe =
      (await deps.probe?.(tool)) ||
      (await (async () => {
        await refreshProcessPath(args.root);
        return probeTool(tool, await loadPipFreeze(true), await loadWingetList(true), args.root);
      })());
    present = Boolean(probe && probe.installed);
  } catch {
    return outcome;
  }
  if (present) return outcome;
  emit({
    id: tool.id,
    action: "update",
    phase: "Running",
    line: `${name} is no longer installed after the update: installing it again from the official installer`,
  });
  const again = await (deps.reinstall
    ? deps.reinstall({ ...args, action: "install" })
    : runJobSteps({ ...args, action: "install" }, emit));
  if (again && again.ok) return { ...again, restoredAfterUpdate: true };
  const error = `${name} was removed by the update and could not be installed again${again && again.error ? ` (${again.error})` : ""}. Install it from ${tool.url || "its official site"}${tool.id === "Node.js LTS" ? " or run scripts\\update-node.cmd (it needs no Node.js)" : ""}.`;
  emit({ id: tool.id, action: "update", ok: false, phase: "Failed", error });
  return { ok: false, error, removedByUpdate: true };
}

function runJobSteps({ id, action, root, officialOnly = false }, emit) {
  let tool = toolById(id);
  const key = `${id}:${action}`;
  if (!tool) {
    emit({ id, action, phase: "Failed", error: `unknown package "${id}"` });
    return Promise.resolve({ ok: false });
  }
  if (jobs.has(key)) {
    emit({ id, action, phase: "Running", line: "job already running — reusing it" });
    return Promise.resolve({ ok: true, reused: true });
  }

  // A rollback never falls through to an install: it puts back only the version recorded before FRIDAY's last update.
  if (action === "rollback") return runRollback({ tool, id, root }, emit);

  // An archived package (AutoGPTQ) is never installed or updated again; an installed copy can still be removed.
  if (tool.deprecated && action !== "uninstall" && action !== "verify") {
    const line = `${tool.deprecated.reason}. Nothing was installed.`;
    emit({ id, action, ok: false, manual: true, phase: "Manual", line });
    return Promise.resolve({ ok: false, manual: true, deprecated: true, error: line });
  }

  // A bundled runtime (Electron, FRIDAY Node, the pip bootstrap) only reports a newer version; it is never swapped here.
  if (action === "update" && isNotifyOnly(tool)) {
    const line = `a newer version of ${tool.name || id} may be available; it is bundled with FRIDAY and changes only with a FRIDAY update`;
    emit({ id, action, ok: false, notifyOnly: true, manual: true, phase: "Manual", line });
    return Promise.resolve({ ok: false, notifyOnly: true, error: line });
  }

  // A component that is part of another tool (Compose in Docker Desktop, the
  // Whisper.cpp row in FRIDAY's own whisper.cpp) installs through that tool.
  if (tool.installVia && action !== "uninstall" && action !== "verify") {
    const target = toolById(tool.installVia);
    if (target && target.id !== tool.id) {
      emit({
        id,
        action,
        phase: "Running",
        line: `${tool.id} comes with ${target.id} — installing that`,
      });
      return runJob({ id: target.id, action, root, officialOnly }, (event) =>
        emit({ ...event, id }),
      );
    }
  }

  // Components that ship with the operating system or with FRIDAY itself have
  // nothing to download: report their real presence instead of a fake failure.
  if (tool.builtin && action !== "uninstall") {
    return (async () => {
      const probe = await probeTool(tool, await loadPipFreeze(false));
      emit({
        id,
        action,
        ok: probe.installed,
        phase: probe.installed ? "Done" : "Failed",
        line: probe.installed
          ? `provided by ${tool.source} — nothing to install`
          : `${tool.source} is not available on this machine`,
        ...(probe.installed ? {} : { error: `${tool.source} not found` }),
      });
      return { ok: probe.installed };
    })();
  }

  if (action === "verify") {
    return (async () => {
      const freeze = await loadPipFreeze(true);
      const probe = await probeTool(tool, freeze, await loadWingetList(true), root);
      emit({
        id,
        action,
        phase: probe.installed ? "Done" : "Failed",
        line: probe.installed
          ? `verified ${probe.version || "installed"} at ${probe.path || "site-packages"}`
          : "not present on this machine",
        version: probe.version,
        ok: probe.installed,
      });
      return { ok: probe.installed, version: probe.version };
    })();
  }

  // Engines and wheel bundles install through electron/engine-install.cjs: chosen by the measured facts, checked
  // against the official digest, built next to the old copy and swapped in only when it works.
  if (tool.coreJob && action !== "uninstall") return runCoreJob({ tool, action, root }, emit);
  if (tool.engine || tool.pipBundle) return runEngineJob({ tool, action, root }, emit);

  return (async () => {
    // Every road below (the package manager, the official installer first, the resolver's archive, the data file,
    // Chocolatey and Scoop, rustup) starts only when the copy on this PC is older than the official newest: an update of
    // a copy that already is the newest downloads, runs and reinstalls nothing (an npm-global row is not reinstalled).
    const current = await alreadyNewestUpdate(tool, { action, root, emit });
    if (current) return current;
    // Optional Windows features have no unattended installer: state the real
    // machine state instead of running a doomed package install.
    if (tool.optionalFeature && action !== "uninstall") {
      const probe = await probeTool(tool, await loadPipFreeze(false));
      // A Windows optional feature that the sandbox engine manager can enable
      // is enabled here for real — DISM, elevation and the restart banner —
      // rather than reported as a manual step the owner has to perform.
      if (!probe.installed && tool.engineId && WIN) {
        const engines = require("./sandbox-engines.cjs");
        const result = await engines.install(tool.engineId, (event) =>
          emit({ id, action, phase: event.phase || "Installing", line: event.line }),
        );
        if (result?.ok) {
          const after = await probeTool(tool, await loadPipFreeze(false));
          emit({
            id,
            action,
            ok: true,
            restartRequired: Boolean(result.restartRequired),
            phase: result.restartRequired ? "Restart required" : "Done",
            line: result.restartRequired
              ? `enabled — ${engines.RESTART_MESSAGE} to finish enabling ${tool.name || id}`
              : after.path
                ? `enabled — ${after.path}`
                : "enabled",
          });
          return { ok: true, restartRequired: Boolean(result.restartRequired) };
        }
        if (result?.declined) {
          emit({ id, action, ok: false, phase: "Declined", line: engines.DECLINED_MESSAGE });
          return { ok: false, error: engines.DECLINED_MESSAGE };
        }
        emit({
          id,
          action,
          ok: false,
          phase: "Failed",
          error: result?.error || `could not enable ${tool.name || id}`,
        });
        return { ok: false, error: result?.error || `could not enable ${tool.name || id}` };
      }
      emit({
        id,
        action,
        ok: probe.installed,
        manual: !probe.installed,
        phase: probe.installed ? "Done" : "Manual",
        line: probe.installed
          ? `already enabled — ${probe.path}`
          : probe.manual || "enable this Windows optional feature from Windows Features",
      });
      return { ok: probe.installed, manual: !probe.installed };
    }

    if (action !== "uninstall") tool = await withLatestRelease(tool);
    // A row that names a source (its pack, its tool-sources row, its runner or its toolkit record) installs the newest
    // official release the pin resolver finds, with the vendor's digest. The staged pack of the build is used only
    // when the PC is offline or the source gives nothing.
    let resolvedRoad = null;
    if (action !== "uninstall") {
      const road = await withResolvedPin(tool, { root });
      if (road.resolved) {
        tool = road.tool;
        resolvedRoad = road.resolved;
        if (road.notice) emit({ id, action, phase: "Running", line: `notice: ${road.notice}` });
        if (
          resolvedRoad.ok &&
          resolvedRoad.url &&
          resolvedRoad.action !== "reuse" &&
          !resolvedRoad.staged
        ) {
          emit({
            id,
            action,
            phase: "Running",
            line: `newest official release is ${resolvedRoad.version} (${resolvedRoad.source || new URL(resolvedRoad.url).hostname})`,
          });
        }
        if (resolvedRoad.ok && resolvedRoad.action === "reuse" && root) {
          const managed = require("./managed-install.cjs");
          const found = managed.installedBin(root, tool);
          if (found && managed.verifyBin(root, tool).ok) {
            emit({
              id,
              action,
              ok: true,
              phase: "Done",
              version: found.version,
              line: `already the newest official version (${found.version}); nothing was downloaded`,
            });
            return { ok: true, reused: true, version: found.version };
          }
        }
      }
    }
    // A pinned archive (Node, MinGit, gh, Temurin) that no resolver answered keeps the older vendor feed road.
    if (
      action !== "uninstall" &&
      !resolvedRoad &&
      tool.archiveBin &&
      vendorSources.hasFeed(tool.id)
    ) {
      const feed = await vendorFeedInstall(tool);
      if (feed) {
        emit({
          id,
          action,
          phase: "Running",
          line: `newest official release is ${feed.version} (${feed.source})`,
        });
        tool = applyFeed(tool, feed);
      }
    }

    // Packages whose installability depends on the real machine (Python
    // version, GPU, available wheels) decide their strategy before we spend a
    // download on an install that cannot succeed.
    let installOpts = { root };
    if (typeof tool.strategy === "function" && action !== "uninstall") {
      const plan = await tool.strategy();
      if (!plan.ok) {
        emit({ id, action, ok: false, manual: true, phase: "Manual", line: plan.reason });
        return { ok: false, manual: true, error: plan.reason };
      }
      if (plan.note) emit({ id, action, phase: "Running", line: plan.note });
      if (plan.extraIndex) installOpts = { ...installOpts, extraIndex: plan.extraIndex };
      if (plan.pipIndex) installOpts = { ...installOpts, pipIndex: plan.pipIndex };
      // A strategy may hand back a dedicated interpreter (a managed Python
      // runtime of an older series for wheels that are not published for a newer Python).
      if (plan.python) installOpts = { ...installOpts, python: plan.python };
    }

    // A broken WinGet source is not a package failure; say so before trying.
    if (tool.winget && action !== "uninstall") {
      const health = await wingetHealth();
      if (health.repaired) {
        emit({
          id,
          action,
          phase: "Running",
          line: "winget was not available: the App Installer package is registered again for this user",
        });
      }
      if (!health.available) {
        emit({
          id,
          action,
          phase: "Running",
          line: `package manager unavailable — ${health.reason}`,
        });
      }
    }

    const pmCmd = await commandFor(tool, action, installOpts);
    const fallback = action === "uninstall" ? null : directInstaller(tool);

    const vendorFeeds = require("./vendor-sources.cjs");
    const inventory = require("./install-inventory.cjs");
    // Chocolatey and Scoop know a tool by its id or by a catalog name it answers for (scrcpy, delta).
    const altId = altManagerId(tool);
    const altManagers =
      action === "uninstall" ? [] : require("./alt-package-managers.cjs").managersFor(altId);
    if (!pmCmd && !fallback && !vendorFeeds.hasFeed(tool.id) && !altManagers.length) {
      const vendorOnly = Boolean(tool.manual) && !tool.pip;
      const outcome = voiceInstall.installOutcome({
        pythonFound: false,
        vendorOnly: vendorOnly || voiceInstall.blockedPip(tool.manual),
        vendorStep: tool.manual
          ? `${tool.manual} (${tool.url})`
          : `no automated ${action} for ${tool.name || id} — ${tool.url}`,
        log: "",
        importOk: false,
        cause: tool.pip && !voiceInstall.blockedPip(tool.manual) ? "no-python" : "vendor-manual",
      });
      emit({
        id,
        action,
        manual: outcome.manual,
        ok: false,
        phase: outcome.phase,
        cause: outcome.cause,
        ...(outcome.manual ? { line: outcome.error } : { error: outcome.error }),
      });
      return { ok: false, manual: outcome.manual, error: outcome.error, cause: outcome.cause };
    }

    const wasRunning =
      Boolean(tool.service) && action !== "uninstall" ? await ping(tool.service) : false;

    /** Run one attempt to completion and report its raw exit code. */
    const attempt = async (label, asked) => {
      // A pip install is kept clear of the CPU onnxruntime wheel when a GPU build is installed, and the GPU build is put
      // back after if the wheel landed anyway (guardPipCommand).
      const pipGuard = await guardPipCommand(asked, {
        root,
        what: tool.name || id,
        log: (line) => emit({ id, action, phase: "Running", line: `[${label}] ${line}` }),
      });
      if (pipGuard.refused) {
        emit({ id, action, phase: "Running", line: `[${label}] not run: ${pipGuard.refused}` });
        const probe = await probeTool(
          tool,
          await loadPipFreeze(true),
          await loadWingetList(false),
          root,
        );
        return { code: 1, probe, ok: false };
      }
      const cmd = pipGuard.cmd;
      let command = cmd;
      // Installers that write to Program Files need administrator rights. FRIDAY
      // stays a normal process and asks for elevation only for those jobs.
      // A downloaded .msi installs for the whole PC (Go, Node), which msiexec refuses
      // without administrator rights, so it asks once, the way winget does for the same package.
      // The same goes for an update of a copy that lives under Program Files: an installer run
      // without rights would put a second, per-user copy next to it.
      // A per-user MSI (Pandoc) needs no rights at all: it installs into the user's own folder, beside an older machine copy.
      const perUserMsi =
        Boolean(tool.msiPerUser) &&
        /^msiexec(\.exe)?$/i.test(String(cmd[0])) &&
        MSI_PER_USER_PROPERTIES.every((property) => (cmd[1] || []).includes(property));
      const wantsAdmin =
        !perUserMsi && (tool.elevate || machineWide || /^msiexec(\.exe)?$/i.test(String(cmd[0])));
      if (WIN && wantsAdmin && !(await isElevated())) {
        emit({ id, action, phase: "Running", line: "requesting administrator rights (UAC)…" });
        command = elevatedCommand(command[0], command[1]);
      }
      emit({
        id,
        action,
        phase: "Running",
        line: `[${label}] ${command[0]} ${command[1].join(" ")}`,
      });
      let sawDeclined = false;
      const launch = (command) =>
        new Promise((resolve) => {
          let child;
          const viaUac = command !== cmd;
          try {
            child = spawnCommand(command[0], command[1]);
          } catch (err) {
            emit({
              id,
              action,
              phase: "Running",
              line: `[${label}] ${String(err && err.message)}`,
            });
            resolve({ code: -1, fault: err });
            return;
          }
          jobs.set(key, child);
          if (viaUac) elevatedJobs.add(key);
          const idleMs = installIdleMs(command !== cmd);
          const dog = idleWatchdog(idleMs, () => {
            emit({
              id,
              action,
              phase: "Running",
              line: `[${label}] no output for ${Math.round(idleMs / 60_000)} minutes - stopping it so the queue can move on`,
            });
            try {
              if (WIN) killProcessTree(child.pid);
              else child.kill("SIGTERM");
            } catch {
              /* already gone */
            }
          });
          // An installer that shows a window or a permission prompt prints nothing while it waits for an answer: after
          // 45 s of silence one line says where to look, and the proof-of-life line then comes every 30 s.
          const quiet = opensInstallerWindow(command, viaUac)
            ? quietInstallerNotice((line) =>
                emit({ id, action, phase: "Running", line: `[${label}] ${line}` }),
              )
            : null;
          // Installers and winget print no bar when their output is piped (and winget's own frames are dropped
          // below), so a long download looked like a hang: say it is still working every few seconds, and turn
          // winget's `12.3 MB / 45.0 MB` frames into a real percent, size and speed.
          const activity = require("./activity.cjs");
          const ticker = activity.startTicker({
            label: tool.name || id,
            every: quiet ? 30_000 : 15_000,
            watch: activity.watchDirsFor(tool),
            write: (_line, text) =>
              emit({ id, action, phase: "Running", line: `[${label}] ${text}` }),
          });
          let frame = { at: 0, bytes: 0 };
          const feed = (chunk) => {
            dog.poke();
            quiet?.poke();
            const output = require("./installer-output.cjs");
            // The administrator prompt was answered No: one line says so afterwards, never PowerShell's error record.
            if (viaUac && isDeclinedElevation(chunk)) sawDeclined = true;
            output
              .tidyChunk(chunk)
              .filter((line) => !(viaUac && (sawDeclined || isPowerShellTraceLine(line))))
              .slice(-4)
              .forEach((line) => emit({ id, action, phase: "Running", line }));
            const progress = output.progressFromChunk(chunk);
            const nowMs = Date.now();
            if (progress && nowMs - frame.at >= 1000) {
              const seconds = Math.max(0.001, (nowMs - frame.at) / 1000);
              const speed =
                frame.at && progress.bytesDone >= frame.bytes
                  ? (progress.bytesDone - frame.bytes) / seconds / 1024 ** 2
                  : 0;
              frame = { at: nowMs, bytes: progress.bytesDone };
              emit({
                id,
                action,
                phase: "Downloading",
                line: `downloading ${progress.percent}%`,
                percent: progress.percent,
                bytesDone: progress.bytesDone,
                bytesTotal: progress.bytesTotal,
                speedMbps: speed > 0 ? Number(speed.toFixed(1)) : undefined,
                source: "winget",
              });
            }
          };
          child.stdout?.on("data", feed);
          child.stderr?.on("data", feed);
          child.on("error", (err) => {
            dog.stop();
            quiet?.stop();
            ticker.stop();
            jobs.delete(key);
            elevatedJobs.delete(key);
            emit({ id, action, phase: "Running", line: `[${label}] ${String(err.message)}` });
            resolve({ code: -1, fault: err });
          });
          child.on("close", (code) => {
            dog.stop();
            quiet?.stop();
            ticker.stop();
            jobs.delete(key);
            elevatedJobs.delete(key);
            resolve({ code, fault: null });
          });
        });
      // An installer that needs administrator rights and was started plain is tried once more through UAC.
      const code = await launchWithElevationRetry(command, {
        launch,
        canElevate: async () => WIN && !(await isElevated()),
        emit: (line) => emit({ id, action, phase: "Running", line: `[${label}] ${line}` }),
      });
      await pipGuard.restore();
      const declined = code !== 0 && (sawDeclined || (command !== cmd && code === ERROR_CANCELLED));
      if (declined) emit({ id, action, phase: "Running", line: declinedLine(tool.name || id) });
      // Pick up any PATH entries the installer just wrote before verifying,
      // otherwise a successful install can still report "Missing".
      if (await refreshProcessPath(root)) {
        emit({ id, action, phase: "Running", line: `[${label}] PATH refreshed` });
      }
      if (
        tool.postInstall &&
        action !== "uninstall" &&
        (code === 0 || WINGET_BENIGN_CODES.has(code) || RESTART_EXIT_CODES.has(code))
      ) {
        await runPostInstall(
          tool,
          action,
          (line) => emit({ id, action, phase: "Running", line: `[${label}] ${line}` }),
          root,
        );
        await refreshProcessPath(root);
      }
      const freeze = await loadPipFreeze(true);
      let probe = await probeTool(tool, freeze, await loadWingetList(true), root);
      let ok = jobSucceeded(code, action, probe);
      // winget answered "already installed / nothing newer" but the probe finds no program: its link or package folder
      // may only have appeared on PATH now. PATH is read once more (registry, WinGet Links and Packages) and the tool
      // is probed again before a download is considered.
      if (!ok && action !== "uninstall" && WINGET_BENIGN_CODES.has(code) && !probe.installed) {
        emit({
          id,
          action,
          phase: "Running",
          line: `[${label}] ${exitCodeText(code)}, but ${tool.name || id} was not found; looking for it once more`,
        });
        await refreshProcessPath(root);
        probe = await probeTool(tool, await loadPipFreeze(true), await loadWingetList(true), root);
        ok = jobSucceeded(code, action, probe);
      }
      // A tool just unpacked under <root>\runtime is on PATH from now on, for
      // FRIDAY's own terminal, agents and the kernel, without a restart.
      if (ok && action !== "uninstall") {
        try {
          require("./managed-path.cjs").applyManagedPath(root, TOOLS);
        } catch {
          /* convenience only */
        }
        recordLocatedProgram(tool, probe, root);
      }
      // A service that was answering before the job (Ollama) is started again
      // by the same install, so it comes back on the version just installed.
      if (ok && wasRunning && tool.startAfter && probe.status !== "Running") {
        emit({
          id,
          action,
          phase: "Running",
          line: `[${label}] starting ${tool.name || id} again`,
        });
        await startService(tool, probe.path);
        probe = await probeTool(tool, freeze, await loadWingetList(false), root);
      }
      // A pip exit code of 0 is not proof: import the module with the SAME
      // interpreter pip installed into before calling it installed.
      if (ok && tool.pipImport && action !== "uninstall") {
        const python = await resolvePython(path.join(__dirname, ".."));
        const out = python
          ? await run(
              python.exe,
              [
                ...python.prefix,
                "-c",
                `import ${tool.pipImport};print(getattr(${tool.pipImport}, '__version__', 'ok'))`,
              ],
              30_000,
            )
          : null;
        if (!out) {
          ok = false;
          probe.status = "Failed";
          emit({
            id,
            action,
            phase: "Running",
            line: `[${label}] verification failed — \`import ${tool.pipImport}\` did not succeed in ${python ? python.exe : "the managed Python runtime"}`,
          });
        } else {
          probe.version = semver(out) || probe.version;
          emit({
            id,
            action,
            phase: "Running",
            line: `[${label}] verified \`import ${tool.pipImport}\` → ${out.trim()}`,
          });
        }
      }
      // Windows features (WSL) answer only after a restart: a clean exit then
      // is success, said as such, not a failure to retry.
      let restartRequired = false;
      const answeredRestart = restartExitCode(code) && action !== "uninstall";
      if (
        action !== "uninstall" &&
        (answeredRestart || (!ok && code === 0 && tool.restartMayBeNeeded))
      ) {
        // The installer finished and asks for a restart (MSI 3010 / 1641, winget 0x8A150109):
        // that is a success with a restart row, not a failure to retry.
        ok = true;
        restartRequired = true;
        emit({
          id,
          action,
          phase: "Running",
          line: `[${label}] finished — restart Windows to finish enabling ${tool.name || id}`,
        });
      }
      const sourceProblem = !ok ? wingetSourceFailure(code) : null;
      return {
        code,
        probe,
        ok,
        ...(declined ? { declined: true } : {}),
        // winget found nothing newer: the installed version is the newest it offers.
        ...(ok && action !== "uninstall" && code === WINGET_NO_UPGRADE ? { upToDate: true } : {}),
        // winget does not manage this install (Git LFS inside Git for Windows): left as it is.
        ...(ok && action === "update" && code === WINGET_NOT_MANAGED
          ? { outsideWinget: true }
          : {}),
        ...(restartRequired ? { restartRequired } : {}),
        ...(sourceProblem ? { sourceProblem } : {}),
      };
    };

    const tried = [];
    let last = null;
    // The official release installer is tried first when the tool names one:
    // it downloads in parallel from the vendor and is checked against the
    // digest GitHub published. The package manager stays as the fallback.
    const vendorFirst = Boolean(
      (tool.release && fallback) || (tool.vendorFirst && vendorFeeds.hasFeed(tool.id)),
    );

    // The installed copy, when winget says it is the newest winget offers but the vendor's own
    // feed lists a newer release: the official installer is tried for the update, and if it cannot
    // finish, this copy stays and the job still succeeds (an update is never worse than staying).
    let keptCurrent = null;
    let machineWide = false;

    const tryPackageManager = async () => {
      if (!pmCmd) return null;
      // An update the official newest says is not needed never reaches this step: `alreadyNewestUpdate` answered it
      // before any road was asked (the top of this job), so winget's catalog is not the judge of "already current".
      // A package that moved to a new winget id asks the new id first; the old id is the second road.
      if (tool.wingetFirst) {
        const firstCmd = await commandFor(
          { ...tool, winget: tool.wingetFirst },
          action,
          installOpts,
        );
        if (firstCmd) {
          last = await attempt(`winget ${tool.wingetFirst}`, firstCmd);
          tried.push(`winget ${tool.wingetFirst} (${exitLabel(last)})`);
        }
      }
      if (!last?.ok || !tool.wingetFirst) {
        last = await attempt(pmMethodLabel(tool), pmCmd);
        tried.push(`${pmMethodLabel(tool)} (${exitLabel(last)})`);
        // `--scope user` found no per-user installer, or `--exact` found no package (an id whose letter case differs
        // from the manifest): the same command once more without that flag.
        const relaxed =
          !last.ok || last.outsideWinget ? relaxedWingetCommand(pmCmd, last.code) : null;
        if (relaxed) {
          const label = `${pmMethodLabel(tool)} (${relaxed.why})`;
          const strict = last;
          last = await attempt(label, relaxed.cmd);
          tried.push(`${label} (${exitLabel(last)})`);
          // The easier command never makes an answer worse: an update winget does not manage ("not managed", ok) keeps
          // that answer, so the job still goes on to the row's own official download with the installed copy kept.
          if (!last.ok && strict.ok) last = strict;
        }
        // winget has no package by this id at all (a Python series past the traditional installer): the row's own road.
        if (
          !last.ok &&
          last.code === WINGET_NOT_MANAGED &&
          action !== "uninstall" &&
          typeof tool.wingetMissingRoad === "function"
        ) {
          const road = tool.wingetMissingRoad(action);
          if (road) {
            emit({
              id,
              action,
              phase: "Running",
              line: `winget has no ${tool.winget} package — using ${road.label}`,
            });
            last = await attempt(road.label, road.cmd);
            tried.push(`${road.label} (${exitLabel(last)})`);
          }
        }
      }
      // A refused/stale WinGet source is a package-manager problem FRIDAY can
      // repair herself: reset + update the source once, then retry the same
      // install instead of telling the owner to open a terminal.
      if (!last.ok && last.sourceProblem && tool.winget) {
        const repaired = await repairedWingetSource(id, action, emit);
        if (repaired) {
          last = await attempt(`${pmMethodLabel(tool)} (after source reset)`, pmCmd);
          tried.push(`${pmMethodLabel(tool)} retry (${exitLabel(last)})`);
        }
      }
      if (!last.ok) return null;
      const finished = {
        ok: true,
        code: last.code,
        version: last.probe.version,
        ...(last.upToDate ? { upToDate: true } : {}),
        ...(last.outsideWinget ? { outsideWinget: true } : {}),
        ...(last.restartRequired ? { restartRequired: true } : {}),
        // Why the official release road gave nothing, so the closing line names the real cause.
        ...(resolvedRoad && !resolvedRoad.ok && resolvedRoad.reason
          ? { resolverReason: String(resolvedRoad.reason).slice(0, 160) }
          : {}),
      };
      // A copy winget does not manage (answered "not managed") is updated from the row's official download when the
      // data file has one; the installed copy stays if that cannot finish.
      // The same when winget only says "nothing newer": its catalog lags the row's own official download (ExifTool).
      if (
        action === "update" &&
        (last.outsideWinget || last.upToDate) &&
        vendorSources.rowSpec(tool.id)?.download &&
        !vendorFeeds.hasFeed(tool.id)
      ) {
        // The copy winget manages may already be the newest although another, older copy is first on PATH (SQLite):
        // that copy is the answer, so no line says "did not finish" about an installer that was never needed.
        const managedCopy = await wingetManagedCopyAtNewest(tool, {
          newest: resolvedRoad?.version || (await latestFor(tool, { root })) || "",
        });
        if (managedCopy) {
          emit({
            id,
            action,
            ok: true,
            phase: "Done",
            version: managedCopy.version,
            line: `the copy winget manages is already the newest official version (${managedCopy.version}); nothing was downloaded`,
          });
          return { ...finished, version: managedCopy.version, managedCopy: managedCopy.path };
        }
        keptCurrent = { ...finished, viaDataFile: true };
        return null;
      }
      if (action === "update" && last.upToDate && vendorFeeds.hasFeed(tool.id)) {
        const feed = await vendorFeedInstall(tool);
        if (feed && inventory.newer(feed.version, last.probe.version)) {
          emit({
            id,
            action,
            phase: "Running",
            line: `winget has nothing newer, but ${feed.source} lists ${feed.version} (installed ${last.probe.version || "unknown"}) — updating from the official installer`,
          });
          keptCurrent = finished;
          // Only an msi/exe writes under Program Files; a zip is unpacked into FRIDAY's own folder, which needs no
          // administrator rights, so no prompt is raised for it.
          machineWide =
            /[\\/]Program Files/i.test(String(last.probe.path || "")) &&
            ["msi", "exe"].includes(String(feed.kind || ""));
          return null;
        }
      }
      // A tool whose only official source is its own GitHub release (yt-dlp, scrcpy): the resolver already holds the
      // newest release with its published digest, so the verified vendor installer takes the update.
      const beyond = resolvedUpdateBeyondWinget({ action, last, resolved: resolvedRoad, fallback });
      if (beyond) {
        emit({
          id,
          action,
          phase: "Running",
          line: `winget has nothing newer, but ${beyond.source || "the official release page"} lists ${beyond.version} (installed ${last.probe.version || "unknown"}) — updating from the official release, checked against its published SHA-256`,
        });
        keptCurrent = finished;
        machineWide =
          /[\\/]Program Files/i.test(String(last.probe.path || "")) &&
          /\.(msi|exe)(\?|$)/i.test(beyond.url);
        return null;
      }
      emit({
        id,
        action,
        ok: true,
        phase: last.restartRequired ? "Restart required" : "Done",
        ...(last.restartRequired ? { restartRequired: true } : {}),
        version: last.probe.version,
        line: `${exitCodeText(last.code)} · health check: ${last.probe.status}`,
      });
      return finished;
    };

    // `alt` is a checked plan from the row's data file (`dataFileDownload`): its address and digest replace the pin.
    const tryVendorInstaller = async (alt = null) => {
      let direct = alt ? { url: alt.url } : fallback;
      // A data-file plan with no digest this app can check is never downloaded, unpacked or run.
      if (alt && !plannedDigest(alt)) {
        emit({
          id,
          action,
          phase: "Running",
          line: "the official plan has no SHA-256, SHA-512 or SHA3-256 digest to check the file with; nothing was downloaded",
        });
        tried.push("digest (none to check)");
        return null;
      }
      if (alt) {
        tool = {
          ...tool,
          installerUrl: alt.url,
          sha256: alt.sha256 || "",
          installerMirrors: alt.mirrors || [],
          needBytes: 0,
          releaseTag: alt.version,
          allowUnsigned: alt.allowUnsigned === true,
          verifySignature: SIGNED_ARCHIVES.has(String(alt.archive || "")) || tool.verifySignature,
          ...(alt.args ? { installerArgs: alt.args } : {}),
        };
      }
      // No pinned installer: ask the vendor's own feed, which gives the newest
      // installer and its SHA-256. Without a digest nothing is downloaded.
      if (!direct && vendorFeeds.hasFeed(tool.id)) {
        const feed = await vendorFeedInstall(tool);
        if (feed) {
          tool = applyFeed(tool, feed);
          direct = { url: feed.install.url };
          emit({
            id,
            action,
            phase: "Running",
            line:
              vendorFirst || keptCurrent
                ? `using the official ${feed.source} installer ${feed.version}`
                : `${pmMethodLabel(tool)} did not install it — using the official ${feed.source} installer ${feed.version}`,
          });
        } else {
          // Never go quiet: say why the official feed gave nothing, then move to the next source.
          emit({
            id,
            action,
            phase: "Running",
            line: `the official feed for ${tool.name || id} gave no installer (${vendorFeeds.feedFailure(tool.id) || "it published no SHA-256"}); trying the next source`,
          });
        }
      }
      if (!direct) return null;
      // Same pinned digest for every source, so the fastest one right now goes first (one source: unchanged).
      const roads = officialOnly ? [] : tool.installerMirrors || [];
      const ranked = await require("./download-probe.cjs").orderByRate([direct.url, ...roads]);
      const sources = ranked.urls.length ? ranked.urls : [direct.url, ...roads];
      if (ranked.probes.some((p) => p.ok) && sources[0] !== direct.url) {
        emit({
          id,
          action,
          phase: "Running",
          line: `the fastest source right now is ${new URL(sources[0]).hostname}`,
        });
      }
      emit({
        id,
        action,
        phase: "Running",
        line:
          pmCmd && !vendorFirst && !keptCurrent
            ? `${pmMethodLabel(tool)} did not install it (${
                last && WINGET_BENIGN_CODES.has(last.code) && !last.probe?.installed
                  ? wingetPhantomText(tool.name || id, last.code)
                  : exitLabel(last)
              }) — falling back to the vendor installer at ${direct.url}`
            : `downloading the vendor installer${tool.releaseTag ? ` ${tool.releaseTag}` : ""} from ${new URL(sources[0]).hostname}${sources.length > 1 ? ` (${sources.length - 1} more official source${sources.length > 2 ? "s" : ""} ready if it fails)` : ""}: ${sources[0]}`,
      });
      let file = null;
      let usedUrl = direct.url;
      // A data-file download is named from its row, not from the address.
      const savedAs = alt ? dataFileInstallerName(tool, alt) : tool.installerFileName || "";
      // Cancel must stop a download too, not only a running installer (the download has no child process).
      const abort = new AbortController();
      downloadAborts.set(key, abort);
      for (const url of sources) {
        if (abort.signal.aborted) break;
        usedUrl = url;
        const cached = cachedInstaller(url, root, savedAs);
        // A file with no published digest (a signed installer) is taken by the resolver's own downloader: the host
        // allow-list on every hop, the first-seen hash and the Windows signature of the named publisher.
        if (tool.resolvedPin?.ownDownload && !tool.sha256 && cached) {
          fs.mkdirSync(path.dirname(cached), { recursive: true });
          emit({
            id,
            action,
            phase: "Downloading",
            line: `downloading ${path.basename(cached)}`,
          });
          const got = await pinResolver.download(tool.resolvedPin.resolved, {
            dest: cached,
            root,
          });
          if (got.ok) {
            file = cached;
            emit({
              id,
              action,
              phase: "Verifying",
              line: `${got.firstSeen ? "no published digest: the hash seen now is recorded" : "hash matches the record"}${got.signer ? `; signed by ${got.signer}` : ""}`,
              verified: true,
              // The resolver's own downloader sends no progress events: the size on disk is what the closing row shows.
              bytesTotal: (() => {
                try {
                  return fs.statSync(cached).size;
                } catch {
                  return 0;
                }
              })(),
            });
            break;
          }
          emit({ id, action, phase: "Running", line: `the download was refused: ${got.reason}` });
          tried.push("download (refused)");
          continue;
        }
        if (tool.sha256 && cached && fs.existsSync(cached)) {
          const ready = acceptPinnedFile(cached, tool, { checkDisk: false });
          if (ready.ok) {
            file = cached;
            break;
          }
        }
        if (tool.sha256) {
          const room = diskRoom(installerDir(root));
          const need = Number(tool.needBytes || 0);
          if (room === null || (need > 0 && room < need + 64 * 1024 * 1024)) {
            emit({
              id,
              action,
              phase: "Running",
              line:
                room === null
                  ? "Disk space is unknown. The download did not start."
                  : "Not enough free disk for this installer.",
            });
            tried.push("disk check (failed)");
            break;
          }
        }
        try {
          file = await downloadInstaller(
            url,
            root,
            (event) =>
              emit({
                id,
                action,
                phase: "Downloading",
                line: `${event.status || "downloading"}${event.percent != null ? ` ${event.percent}%` : ""}`,
                percent: event.percent,
                progress: event.progress,
                bytesDone: event.bytesDone,
                bytesTotal: event.bytesTotal,
                connections: event.connections,
                gbDone: event.gbDone,
                gbTotal: event.gbTotal,
                speedMbps: event.speedMbps,
                etaSeconds: event.etaSeconds,
                source: new URL(url).hostname,
              }),
            {
              sha256: tool.sha256,
              needBytes: tool.needBytes,
              label: `Downloading ${tool.name || id}`,
              signal: abort.signal,
              ...(savedAs ? { fileName: savedAs } : {}),
            },
          );
          break;
        } catch (err) {
          const why = String((err && err.message) || err);
          emit({
            id,
            action,
            phase: "Running",
            line: `download from ${new URL(url).hostname} failed: ${why}`,
          });
          tried.push(`download from ${url} (failed)`);
          file = null;
          if (err && err.code === "ENOSPC") break;
          if (abort.signal.aborted) break;
        }
      }
      downloadAborts.delete(key);
      if (abort.signal.aborted) {
        emit({
          id,
          action,
          phase: "Cancelled",
          ok: false,
          line: "cancelled before the installer ran",
        });
        return { ok: false, cancelled: true, error: "cancelled" };
      }
      if (!file && officialOnly) {
        emit({
          id,
          action,
          phase: "Running",
          line: `${tool.name || id} has no pinned hash, so only the official source was tried and it did not deliver; no mirror or release copy was used`,
        });
      }
      if (file && tool.sha256) {
        emit({
          id,
          action,
          phase: "Verifying",
          line: "checking the SHA-256 against the official release",
        });
        const pinned = acceptPinnedFile(file, tool, { checkDisk: false });
        if (!pinned.ok) {
          emit({ id, action, phase: "Running", line: pinned.reason });
          tried.push("sha256 (failed)");
          file = null;
        } else {
          // The closing row of the toolkit step says `sha256 ok` only from this event.
          emit({ id, action, phase: "Verifying", line: "sha256 verified", verified: true });
        }
      }
      if (file && alt) {
        const want = plannedDigest(alt);
        // SHA-256 was checked above (and by the downloader); SHA-512 and SHA3-256 are checked here with the shared hasher.
        if (want && want.algo !== "sha256") {
          emit({
            id,
            action,
            phase: "Verifying",
            line: `checking the ${want.algo.toUpperCase()} against the official release`,
          });
          const checked = await verifyPlannedFile(file, alt);
          if (!checked.ok) {
            emit({ id, action, phase: "Running", line: checked.error });
            tried.push(`${want.algo} (failed)`);
            try {
              fs.unlinkSync(file);
            } catch {
              /* already gone */
            }
            file = null;
          }
        }
      }
      // The installer's own Windows signature is the second witness (see signatureGate).
      if (file) {
        const gate = await signatureGate(file, tool, alt);
        if (gate.checked) {
          emit({ id, action, phase: "Verifying", line: gate.line });
          if (!gate.ok) {
            tried.push(gate.reason);
            try {
              fs.unlinkSync(file);
            } catch {
              /* already gone */
            }
            file = null;
          }
        }
      }
      if (file && tool.storeOnly) {
        const destDir = path.join(root || os.tmpdir(), "runtime", safeToolDir(tool.id));
        fs.mkdirSync(destDir, { recursive: true });
        const target = path.join(destDir, tool.archiveBin || path.basename(file));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // Copy beside the target, check the copy, then rename it over the target: an interrupted copy leaves the old
        // file (or nothing) at the final path, never a truncated one, and the marker below is written only after.
        const placed = placeStoredFile(file, target);
        if (!placed.ok) {
          tried.push(`vendor installer (${placed.error})`);
          emit({ id, action, phase: "Running", line: `${placed.error}; trying the next source` });
          return null;
        }
        require("./managed-install.cjs").writeMarker(root, tool, {
          version: tool.releaseTag || tool.pinVersion,
          bin: tool.archiveBin || path.basename(file),
          url: usedUrl,
        });
        if (tool.resolvedPin && root) recordResolvedInstall(tool, file, usedUrl, root);
        emit({
          id,
          action,
          ok: true,
          phase: "Done",
          line: `stored ${path.basename(target)} after the hash check`,
        });
        return { ok: true, via: "store" };
      }
      if (!file) return null;
      // An archive is unpacked and a .phar is put in place; only an installer program is run.
      const portableFile = Boolean(tool.portableExe) && /\.exe$/i.test(file);
      const verb = /\.(zip|7z|gz|tgz|tar)$/i.test(file)
        ? "unpacking"
        : /\.phar$/i.test(file) || portableFile
          ? "placing"
          : "running";
      emit({ id, action, phase: "Installing", line: `${verb} ${path.basename(file)}` });
      const unpacks = Boolean(
        tool.archiveBin && root && (/\.(zip|gz|tgz|phar)$/i.test(file) || portableFile),
      );
      const destDir = unpacks ? archiveInstallCommand(file, root, tool).dest : "";
      // An update of a copy FRIDAY manages is applied beside the old one: if the new program does not start, the old
      // folder is put back (the pin resolver's rollback) and the job still ends with the working copy.
      const hadCopy =
        Boolean(tool.resolvedPin) &&
        unpacks &&
        fs.existsSync(destDir) &&
        fs.readdirSync(destDir).length > 0;
      const aside = `${destDir}.previous`;
      const unpackAndProbe = async () => {
        last = await attempt("vendor installer", installerCommand(file, tool, root));
        tried.push(`vendor installer (${exitLabel(last)})`);
      };
      if (hadCopy) {
        const before = pinResolver.stampOf(tool.id, { root });
        fs.rmSync(aside, { recursive: true, force: true });
        fs.renameSync(destDir, aside);
        const rolled = await pinResolver.withRollback(id, {
          root,
          version: tool.releaseTag,
          ...(before?.version ? { previous: before.version } : {}),
          log: (line) => emit({ id, action, phase: "Running", line: `notice: ${line}` }),
          apply: unpackAndProbe,
          health: () =>
            last?.ok
              ? { ok: true }
              : { ok: false, reason: last?.probe?.status || "the program did not start" },
          restore: () => {
            fs.rmSync(destDir, { recursive: true, force: true });
            fs.renameSync(aside, destDir);
          },
        });
        if (rolled.state === "UPDATED") fs.rmSync(aside, { recursive: true, force: true });
        else {
          emit({
            id,
            action,
            ok: rolled.state === "KEPT",
            phase: rolled.state === "KEPT" ? "Done" : "Failed",
            line: rolled.notice || rolled.reason || "the update was rolled back",
          });
          return rolled.state === "KEPT"
            ? { ok: true, kept: true, version: before?.version || null, via: "url" }
            : null;
        }
      } else {
        await unpackAndProbe();
      }
      if (!last.ok) return null;
      // An unpacked archive records what it is, so the next scan finds it, knows
      // its version and can tell when a newer one exists.
      if (tool.archiveBin && (/\.(zip|gz|phar)$/i.test(file) || portableFile)) {
        require("./managed-install.cjs").writeMarker(root, tool, {
          version: tool.releaseTag || tool.pinVersion,
          bin: concreteBin(destDir, tool.feedBin || tool.archiveBin),
          url: usedUrl,
        });
        try {
          require("./managed-path.cjs").applyManagedPath(root, TOOLS);
        } catch {
          /* convenience only */
        }
        if (tool.postInstall === "php-ini")
          await runPostInstall(
            tool,
            action,
            (line) => emit({ id, action, phase: "Running", line: `[${tool.name || id}] ${line}` }),
            root,
          );
      }
      if (tool.resolvedPin && root) recordResolvedInstall(tool, file, usedUrl, root);
      emit({
        id,
        action,
        ok: true,
        phase: "Done",
        version: last.probe.version,
        line: `installed from ${usedUrl} · health check: ${last.probe.status}`,
      });
      return { ok: true, code: last.code, version: last.probe.version, via: "url" };
    };

    // The row's own address from its data file: only after the primary installer had no address or failed, and only
    // with a digest read again from its source. An installed copy that is already the newest is left alone.
    const tryDataFileInstaller = async () => {
      if (
        action === "uninstall" ||
        (keptCurrent && !keptCurrent.viaDataFile) ||
        !vendorSources.rowSpec(tool.id)?.download
      )
        return null;
      let installedVersion = null;
      try {
        const now = await probeTool(
          tool,
          await loadPipFreeze(false),
          await loadWingetList(false),
          root,
        );
        if (now.installed && now.status !== "Error") installedVersion = now.version;
      } catch {
        installedVersion = null;
      }
      // The marker's version is believed only while the program still has the hash recorded at install time.
      if (installedVersion && tool.archiveBin && root) {
        const intact = require("./managed-install.cjs").verifyBin(root, tool);
        if (!intact.ok) {
          emit({
            id,
            action,
            phase: "Running",
            line: `the installed ${tool.name || id} cannot be trusted (${intact.reason}); installing it again`,
          });
          installedVersion = null;
        }
      }
      const plan = await dataFileDownload(tool, {
        root,
        installedVersion,
        store: root ? vendorSources.storeFor(root) : undefined,
      });
      if (plan.reused) {
        emit({
          id,
          action,
          ok: true,
          phase: "Done",
          version: plan.installed,
          line: `already the newest official version (${plan.installed}); nothing was downloaded`,
        });
        return { ok: true, reused: true, version: plan.installed };
      }
      if (!plan.ok) {
        emit({
          id,
          action,
          phase: "Running",
          line: `the official address of ${tool.name || id} cannot be used (${plan.error || "no digest"}); trying the next source`,
        });
        return null;
      }
      const before = tool;
      const done = await tryVendorInstaller(plan);
      if (!done?.ok) tool = before;
      return done;
    };

    // Chocolatey and Scoop are last resorts, used only when already on this PC.
    const tryAlternateManagers = async () => {
      // An update that only could not use the newer official installer leaves the working copy.
      if (keptCurrent) return null;
      const alt = require("./alt-package-managers.cjs");
      for (const manager of altManagers) {
        const cmd = alt.commandFor(manager, altId, action);
        if (!cmd || !(await which(manager))) continue;
        // Chocolatey writes to C:\ProgramData and prompts "Do you want to continue?" when it
        // is not elevated; with no keyboard attached that can only fail, so it is skipped.
        if (WIN && alt.needsAdmin(manager) && !(await isElevated())) {
          emit({
            id,
            action,
            phase: "Running",
            line: `${manager} needs administrator rights and FRIDAY is not elevated, so it was not used`,
          });
          tried.push(`${manager} (skipped, needs administrator)`);
          continue;
        }
        emit({
          id,
          action,
          phase: "Running",
          line: `the earlier sources did not install it — trying ${manager}`,
        });
        last = await attempt(manager, cmd);
        tried.push(`${manager} (${exitLabel(last)})`);
        if (!last.ok) continue;
        emit({
          id,
          action,
          ok: true,
          phase: last.restartRequired ? "Restart required" : "Done",
          ...(last.restartRequired ? { restartRequired: true } : {}),
          version: last.probe.version,
          line: `installed with ${manager} · health check: ${last.probe.status}`,
        });
        return {
          ok: true,
          code: last.code,
          version: last.probe.version,
          via: manager,
          ...(last.restartRequired ? { restartRequired: true } : {}),
        };
      }
      return null;
    };

    // A tool whose launcher is already on this PC (rustup without a toolchain, or a working
    // rustup that only needs `rustup update`) is finished in place: nothing is downloaded.
    const tryExisting = async () => {
      if (tool.postInstall !== "rustup-stable" || action === "uninstall") return null;
      if (!(await findRustup())) return null;
      emit({
        id,
        action,
        phase: "Running",
        line: "rustup is already on this PC — using it, nothing to download",
      });
      await runPostInstall(tool, action, (line) =>
        emit({ id, action, phase: "Running", line: `[rustup] ${line}` }),
      );
      await refreshProcessPath(root);
      const probe = await probeTool(
        tool,
        await loadPipFreeze(true),
        await loadWingetList(true),
        root,
      );
      if (!probe.installed) return null;
      tried.push("existing rustup");
      emit({
        id,
        action,
        ok: true,
        phase: "Done",
        version: probe.version,
        line: `existing rustup · health check: ${probe.status}`,
      });
      return { ok: true, code: 0, version: probe.version, via: "existing" };
    };

    for (const step of [
      tryExisting,
      ...(vendorFirst
        ? [tryVendorInstaller, tryDataFileInstaller, tryPackageManager, tryAlternateManagers]
        : [tryPackageManager, tryVendorInstaller, tryDataFileInstaller, tryAlternateManagers]),
    ]) {
      const done = await step();
      if (done) return done;
    }

    if (keptCurrent) {
      const why = tried.filter((entry) => !entry.startsWith(pmMethodLabel(tool))).join(", ");
      const declinedAny = tried.some((entry) => /declined the administrator prompt/.test(entry));
      emit({
        id,
        action,
        ok: true,
        phase: "Done",
        version: keptCurrent.version,
        line: `the newer official installer did not finish${why ? ` (${why})` : ""}; the installed ${keptCurrent.version || "copy"} stays and works`,
      });
      return {
        ...keptCurrent,
        vendorUpdateFailed: why || "the official installer did not finish",
        ...(declinedAny ? { declined: true } : {}),
      };
    }

    // Everything failed: name the tool and give the owner a real next step.
    // A WinGet source problem is reported as such, not as a package failure.
    const pmProblem = last?.sourceProblem || null;
    const error = pmProblem
      ? `Windows package manager unavailable — ${pmProblem}. ` +
        `Run \`winget source reset --force\` in an administrator terminal, then retry, ` +
        `or install ${tool.name || id} manually from ${tool.url}.`
      : `${tool.name || id} could not be ${action === "update" ? "updated" : `${action}ed`}. ` +
        `Tried: ${tried.join(", ") || "no method available"}. ` +
        `Install it manually from ${tool.url}` +
        (tool.manual ? ` — ${tool.manual}` : "") +
        `.`;
    // A broken/absent Windows package manager is an environment limitation on
    // this machine, not a failed install of the tool. It is reported as the
    // manual step it really is, with the vendor page, so it stops sitting in
    // the queue as a red failure the owner cannot retry into success.
    emit({
      id,
      action,
      ok: false,
      phase: pmProblem ? "Manual" : "Failed",
      version: last?.probe?.version,
      ...(pmProblem ? { manual: true, line: error } : { error }),
      ...(pmProblem ? { reason: "package-manager-unavailable" } : {}),
      manualUrl: tool.url,
      tool: tool.name || id,
    });
    return {
      ok: false,
      error,
      ...(pmProblem ? { manual: true, reason: "package-manager-unavailable" } : {}),
      manualUrl: tool.url,
      tool: tool.name || id,
    };
  })();
}

/**
 * A job that prints nothing for a long time is stuck (a hidden prompt, a locked file, a dead network): without
 * a limit its row would say "Installing" forever and the queue behind it would never start. The limit is
 * generous because a silent installer (CUDA, a build-tools bundle) and an elevated one print nothing for long.
 * `FRIDAY_INSTALL_IDLE_MINUTES` changes it (5 to 240).
 */
function installIdleMs(elevated, env = process.env) {
  const asked = Number(env.FRIDAY_INSTALL_IDLE_MINUTES);
  const minutes = Number.isFinite(asked) && asked >= 5 && asked <= 240 ? asked : elevated ? 90 : 45;
  return Math.round(minutes * 60_000);
}

/** Calls `onIdle` once if `poke()` is not called for `ms`; `stop()` ends it. */
function idleWatchdog(ms, onIdle, timers = { set: setTimeout, clear: clearTimeout }) {
  let handle = null;
  let done = false;
  const arm = () => {
    if (done) return;
    if (handle) timers.clear(handle);
    handle = timers.set(() => {
      if (done) return;
      done = true;
      onIdle();
    }, ms);
    handle?.unref?.();
  };
  arm();
  return {
    poke: arm,
    stop() {
      done = true;
      if (handle) timers.clear(handle);
    },
  };
}

/** How long an installer may print nothing before the owner is told a window or a permission prompt may be waiting. */
const WAITING_FOR_YOU_MS = 45_000;
const WAITING_FOR_YOU_LINE =
  "waiting for you: an installer window or a Windows permission prompt may be open behind other windows - look for a flashing icon on the taskbar; answer it, or close it to skip only this tool";
/** Console tools that show no window of their own (an installer they start may; that is winget's own output). */
const CONSOLE_COMMANDS = new Set([
  "winget",
  "pip",
  "pip3",
  "python",
  "py",
  "npm",
  "npx",
  "node",
  "git",
]);

/** Whether a command is one that can open a window or a permission prompt: the UAC path, msiexec, a vendor setup .exe. */
function opensInstallerWindow(command, viaUac) {
  if (viaUac) return true;
  const name = String((command && command[0]) || "")
    .split(/[\\/]/)
    .pop()
    .toLowerCase();
  if (/^msiexec(\.exe)?$/.test(name)) return true;
  return name.endsWith(".exe") && !CONSOLE_COMMANDS.has(name.replace(/\.exe$/, ""));
}

/** Says `emit(<the waiting line>)` once when no output came for 45 s; `poke()` on output, `stop()` when the job ends. */
function quietInstallerNotice(emit, timers) {
  return idleWatchdog(WAITING_FOR_YOU_MS, () => emit(WAITING_FOR_YOU_LINE), timers);
}

const downloadAborts = new Map();

/** Jobs whose installer runs through the administrator prompt (UAC): FRIDAY cannot end those. */
const elevatedJobs = new Set();

/**
 * Cancel one job and say what really happened: `{ cancelled, stillRunning, reason? }`. A download is aborted and a
 * plain installer process tree is ended. An installer started through the administrator prompt runs with rights
 * FRIDAY does not have, so it cannot be ended from here: it is left alone, the job stays registered until it exits
 * (the same job cannot start twice), and `stillRunning` tells the queue to keep its slot until the job returns.
 */
function cancelJobDetailed({ id, action }) {
  const key = `${id}:${action}`;
  const abort = downloadAborts.get(key);
  if (abort) {
    abort.abort();
    downloadAborts.delete(key);
  }
  const child = jobs.get(key);
  if (!child) return { cancelled: Boolean(abort), stillRunning: false };
  if (elevatedJobs.has(key)) {
    return {
      cancelled: false,
      stillRunning: true,
      reason:
        "the installer runs with administrator rights, so FRIDAY cannot stop it; the queue waits until it finishes",
    };
  }
  try {
    if (WIN) killProcessTree(child.pid);
    else child.kill("SIGTERM");
  } catch {
    /* already gone */
  }
  jobs.delete(key);
  return { cancelled: true, stillRunning: false };
}

/** The yes/no form of `cancelJobDetailed` (the `tools:cancel` answer): true only when the job was really stopped. */
function cancelJob(job) {
  return cancelJobDetailed(job || {}).cancelled;
}

function activeJobs() {
  return [...jobs.keys()];
}

/** Where the installer keeps its own metadata inside the FRIDAY workspace. */
function installerDir(root) {
  const dir = path.join(root || os.tmpdir(), "temporary", "downloads");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* non-fatal */
  }
  return dir;
}

module.exports = {
  ensureStillInstalled,
  wingetPhantomText,
  wingetCustomArgs,
  MSI_PER_USER_PROPERTIES,
  forgetLatest,
  programKeys,
  builtInTwinOf,
  pythonManagerRoad,
  pythonSeriesOfWingetId,
  detectDriverRow,
  detectHipSdk,
  altManagerId,
  probeCandidates,
  wingetPackage,
  wingetUpgradeSnapshot,
  cancelJobDetailed,
  rollbackTarget,
  rollbackCommand,
  runRollback,
  guardPipCommand,
  pipInstallCommand,
  noteVersionChange,
  readVersionHistory,
  relaxedWingetCommand,
  wingetUserScope,
  WINGET_NO_APPLICABLE_INSTALLER,
  runElevated,
  childEnv,
  DOTNET_QUIET,
  installerCommand,
  commandFor,
  lastDetected: () => lastDetect,
  refreshPathFromRegistry,
  refreshProcessPath,
  refreshProcessPathWithin,
  findToolkitProgram,
  toolkitLocations,
  locateInstalledProgram,
  setupRecordedProgram,
  applyManagedPath: (root) => require("./managed-path.cjs").applyManagedPath(root, TOOLS),
  anyReachable,
  TOOLS,
  toolById,
  CATALOG_ALIAS,
  detectTools,
  latestVersions,
  latestFor,
  placeStoredFile,
  versionFromTag,
  installedIsNewest,
  alreadyNewestUpdate,
  recordedOutcome,
  latestFromRowChain,
  syncExtensions,
  extensionReport: () => extensionReport,
  /** Owner's list as the Install Manager shows it: what loaded, what was skipped and why, and the file. */
  listExtensions(root) {
    const ext = require("./install-extensions.cjs");
    const report = syncExtensions(root);
    const own = root ? ext.userFileOf(root) : null;
    const userIds = new Set();
    try {
      for (const entry of JSON.parse(fs.readFileSync(own, "utf8")).tools || []) {
        userIds.add(String(entry?.id || "").toLowerCase());
      }
    } catch {
      /* no owner file yet */
    }
    return {
      file: own,
      tools: report.tools.map((id) => ({ id, own: userIds.has(id.toLowerCase()) })),
      problems: report.problems.map((p) => ({ id: p.id || null, reason: p.reason })),
    };
  },
  addExtension(root, entry) {
    const ext = require("./install-extensions.cjs");
    syncExtensions(root);
    const context = extensionContext();
    // A valid entry for the same program as a row FRIDAY already has would be skipped by the next read: say so now
    // and write nothing (the file's own checks answer first for any other entry).
    if (root) {
      const checked = ext.validate(entry, {
        categories: context.categories,
        taken: new Set([...context.taken].map((id) => String(id).toLowerCase())),
      });
      const twin = checked.tool ? builtInTwinOf(checked.tool, TOOLS) : null;
      if (twin) return { ok: false, error: `the same program as the row "${twin}"` };
    }
    const result = ext.addUserTool(root, entry, context);
    if (result.ok) syncExtensions(root);
    return result;
  },
  removeExtension(root, id) {
    const ext = require("./install-extensions.cjs");
    const result = ext.removeUserTool(root, id);
    if (result.ok) syncExtensions(root);
    return result;
  },
  wingetUpgrades,
  runJob,
  cancelJob,
  installIdleMs,
  idleWatchdog,
  quietInstallerNotice,
  opensInstallerWindow,
  WAITING_FOR_YOU_MS,
  activeJobs,
  installerDir,
  probeTool,
  which,
  run,
  ping,
  pool,
  semver,
  jobSucceeded,
  restartExitCode,
  wingetSourceFailure,
  wingetHealth,
  installUserFont,
  userFontPresent,
  detectPlaywrightBrowsers,
  fontVersionOf,
  isElevationSpawnError,
  launchWithElevationRetry,
  isDeclinedElevation,
  isPowerShellTraceLine,
  declinedLine,
  exitLabel,
  isElevated,
  detectWebView2,
  detectWindowsSandbox,
  sandboxEdition,
  detectResedit,
  detectHuggingFace,
  llamaCppStrategy,
  mainRunnerHealth,
  llamaWheelTag,
  pytorchCudaStrategy,
  vllmStrategy,
  VLLM_WINDOWS_NOTE,
  setFactsProvider,
  setJobRunner,
  readComputeCap,
  runEngineJob,
  resolveWheelAnswers,
  onnxRuntimeHolder,
  detectOnnxRuntimeModule,
  loadPipFreeze,
  keptOnnxVariant,
  forgetProvenOnnxBuild,
  runCoreJob,
  repairedWingetSource,
  ensureManagedPython,
  managedPythonSeries,
  hfRunnerMinors,
  llamaWheelPlan,
  useBundledEmbedDirect,
  managedRuntimeChoice,
  acceptPinnedFile,
  dataFileDownload,
  runPostInstall,
  recordResolvedInstall,
  upgradeArchiveStamp,
  installerExtraHosts,
  withToolkitPin,
  withResolvedPin,
  resolvedUpdateBeyondWinget,
  wingetManagedCopyAtNewest,
  concreteBin,
  directInstaller,
  declaredHomeOf,
  isNotifyOnly,
  diskRoom,
  fileSha256,
  archiveInstallCommand,
  extractZip,
  renameUnpacked,
  signatureGate,
  expiredSignerAccepted,
  certificateInfo,
  parseCertificateInfo,
  CERTIFICATE_INFO_SCRIPT,
  plannedDigest,
  verifyPlannedFile,
  dataFileInstallerName,
  rustupInitCandidates,
  exitCodeText,
};
