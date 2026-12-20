/**
 * The one place a script may discover the selected FRIDAY folder.
 *
 * Order: explicit env -> installer registry entry -> persisted settings
 * pointer — the same order the app uses (electron/main.cjs
 * resolveWorkspaceRoot), so Setup and the app always pick the same folder.
 * The folder the CMD runs in is the root whatever it is called (FRIDAY,
 * FRIDAY-AI-ASSISTANT, "my friday", a unicode name, any depth): it is found by
 * where the scripts live, never by name. The only default name,
 * <profile>\FRIDAY-AI-ASSISTANT, belongs to the installer when there is no
 * checkout; a script that finds nothing uses a development-only folder inside
 * the source checkout and says so.
 *
 * A recorded folder inside a test sandbox (the installer smoke or readiness
 * run under %TEMP%) is never a real FRIDAY home: an interrupted test can leave
 * such a pointer behind, and Setup must not install the runtime there.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const projectRoot = path.resolve(__dirname, "..");

/** Test sandboxes created by windows-installer-smoke.ps1 and readiness-test.cjs. */
const THROWAWAY_ROOT =
  /[\\/]_?(?:temp|tmp)[\\/](?:friday-installer-smoke-[0-9a-f]{32}|friday-readiness-[A-Za-z0-9]{6})(?:[\\/]|$)/i;

function isThrowawayRoot(value) {
  return Boolean(value) && THROWAWAY_ROOT.test(String(value));
}

function fromSettingsPointer(existingOnly = true) {
  const appData =
    process.env.APPDATA ||
    (process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : path.join(os.homedir(), ".config"));
  for (const name of ["FRIDAY", "friday", "friday-desk"]) {
    const file = path.join(appData, name, "friday-settings.json");
    try {
      const value = homeOfPointer(JSON.parse(fs.readFileSync(file, "utf8")).workspaceRoot);
      if (value && !isThrowawayRoot(value) && (!existingOnly || fs.existsSync(value))) return value;
    } catch {
      /* no pointer here */
    }
  }
  return null;
}

/** The installed program folder's name: <root>\App, or <root>\TestApp for FRIDAY Test (installer.nsh FRIDAY_APP_DIR). */
const PROGRAM_FOLDER_NAME = /^(?:App|TestApp)$/i;

/** True when a folder is the resources folder of a packaged FRIDAY (installed or portable): it holds app.asar. */
function isPackagedResources(project, exists = fs.existsSync) {
  if (!project) return false;
  try {
    if (exists(path.join(String(project), "app.asar"))) return true;
  } catch {
    /* unreadable: not proven packaged by this check */
  }
  return Boolean(process.resourcesPath) && sameFolder(project, process.resourcesPath);
}

/** FRIDAY's data folders that keep a program folder a data folder (installer.nsh un.FridayRepairPointer's list). */
const POINTER_DATA_MARKS = [
  "root.json",
  "database",
  "memory",
  "conversations",
  "brain-data",
  "models",
  "config",
  "security",
  "voices",
];

/**
 * What a saved pointer means when it names program files instead of a FRIDAY folder. An older FRIDAY could record
 * <root>\App\resources (the packaged copy of these scripts treated it as the CMD folder), and the program folder
 * <root>\App is never the data root:
 *   null              the pointer names no program files (it is used as it is);
 *   { root: <root> }  it is a real program folder <root>\App (FRIDAY.exe or resources\app.asar in it) with no data of
 *                     its own, or its packaged resources (app.asar) or a folder inside them, so the FRIDAY folder is the
 *                     folder that holds App;
 *   { root: "" }      it is a packaged resources folder outside a program folder (a portable run under %TEMP%): no root.
 * Any other folder inside App (a root an older layout left there), and a program folder that holds data, are not
 * reinterpreted: null, so that data is never left behind; the uninstaller's own guard moves it out (installer.nsh
 * un.FridayRepairPointer keeps the same rule). Nothing is moved here; the caller decides any rewrite.
 * electron/friday-paths.cjs programPointerRoot keeps the same rule for the app (a test pins the match).
 */
function programPointerRoot(value, { exists = fs.existsSync } = {}) {
  if (!value || isThrowawayRoot(value)) return null;
  const has = (dir, name) => {
    try {
      return Boolean(exists(path.join(dir, name)));
    } catch {
      return false;
    }
  };
  const start = path.resolve(String(value));
  let current = start;
  let packaged = false;
  for (let depth = 0; depth < 64; depth += 1) {
    const name = path.basename(current);
    if (
      PROGRAM_FOLDER_NAME.test(name) &&
      (has(current, "FRIDAY.exe") || has(current, path.join("resources", "app.asar")))
    ) {
      // Not reached through the packaged resources: only the program folder itself, and only without data, is program
      // files; a folder inside it is an older layout's data folder, whatever it holds.
      if (!packaged && (current !== start || POINTER_DATA_MARKS.some((mark) => has(start, mark))))
        return null;
      const parent = path.dirname(current);
      // A program folder straight on a drive (D:\App) has no FRIDAY folder above it that may be named.
      const tooShort = parent.replace(/[\\/]+$/, "").length < (/^[a-z]:/i.test(parent) ? 4 : 2);
      return { root: tooShort || parent === current ? "" : parent };
    }
    if (/^resources$/i.test(name) && has(current, "app.asar")) packaged = true;
    const up = path.dirname(current);
    if (up === current) break;
    current = up;
  }
  return packaged ? { root: "" } : null;
}

/** The pointer as a FRIDAY folder: unchanged, the folder that holds the program folder it names, or null for none. */
function homeOfPointer(value) {
  if (!value) return value || null;
  const mapped = programPointerRoot(value);
  return mapped ? mapped.root || null : value;
}

/**
 * The FRIDAY folder of the packaged app these scripts run in: <root>\App\resources holding app.asar, with the
 * folder's own data beside App (the same marks as electron/friday-paths.cjs ownRoot). That is the folder the app
 * itself uses, so a script the app loads (env-registry, the setup ledger) reads and writes the same root. null in a
 * checkout, a portable run, or a program folder with nothing beside it.
 */
function fromPackagedProgram(project = projectRoot) {
  if (!isPackagedResources(project)) return null;
  const mapped = programPointerRoot(project);
  if (!mapped || !mapped.root || isThrowawayRoot(mapped.root)) return null;
  const marks = ["root.json", "database", "config", "memory", "models"];
  return marks.some((name) => fs.existsSync(path.join(mapped.root, name))) ? mapped.root : null;
}

const REGISTRY_KEY = "HKCU\\Software\\FRIDAY";

/**
 * The ways to read HKCU\Software\FRIDAY WorkspacePath, best first. reg.exe prints in the console's OEM code
 * page, so a Hindi or accented user name turns into "?" or U+FFFD when the bytes are read as UTF-8:
 *   utf8-console  reg.exe under a hidden console switched to UTF-8 (chcp 65001);
 *   powershell    the value as Base64 of its UTF-8 bytes, which no code page can touch;
 *   plain         the old direct `reg query`, kept as the last resort.
 * electron/friday-paths.cjs keeps the same list for the app (core/__tests__/friday-root-checkout.test.ts pins the match).
 */
function workspaceRegistryAttempts(env = process.env) {
  const query = `reg query ${REGISTRY_KEY} /v WorkspacePath`;
  const read = `(Get-ItemProperty -LiteralPath 'HKCU:\\Software\\FRIDAY' -Name WorkspacePath -ErrorAction Stop).WorkspacePath`;
  return [
    {
      kind: "utf8-console",
      file: env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `chcp 65001>nul & ${query}`],
      decode: "reg",
    },
    {
      kind: "powershell",
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string](${read})))`,
      ],
      decode: "base64",
    },
    {
      kind: "plain",
      file: "reg",
      args: ["query", REGISTRY_KEY, "/v", "WorkspacePath"],
      decode: "reg",
    },
  ];
}

/** The folder one attempt printed (`output` is the raw stdout bytes), or null. */
function workspaceFromOutput(attempt, output) {
  const buffer = Buffer.isBuffer(output) ? output : Buffer.from(String(output || ""), "utf8");
  const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
  if (attempt.decode === "base64") {
    const encoded = text.trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
    return Buffer.from(encoded, "base64").toString("utf8").trim() || null;
  }
  const match = /WorkspacePath\s+REG_SZ\s+(.+)/i.exec(text);
  return match ? match[1].trim() : null;
}

/** A name that lost characters on the way: reg.exe writes "?" for what its code page lacks, a bad decode gives U+FFFD. */
const isGarbledPath = (value) => /[\uFFFD?]/.test(String(value));

/**
 * Pick the first clean folder from the attempts; a garbled one is returned only when nothing better exists. The
 * attempts run one after the other under ONE shared deadline (`budgetMs`, 5 s): each gets the time that is left,
 * so a hung reg.exe can never stretch a build past that. A missing value fails at once and falls through.
 */
function readRegistryWorkspace(run = runRegistryAttempt, env = process.env, clock = {}) {
  const now = clock.now || Date.now;
  const deadline = now() + (clock.budgetMs || 5000);
  let garbled = null;
  for (const attempt of workspaceRegistryAttempts(env)) {
    const left = deadline - now();
    if (left <= 0) break;
    let output = null;
    try {
      output = run(attempt, left);
    } catch {
      output = null;
    }
    const value = output ? workspaceFromOutput(attempt, output) : null;
    if (!value) continue;
    if (!isGarbledPath(value)) return value;
    garbled = garbled || value;
  }
  return garbled;
}

/** Any other string value of a HKCU key, read the same Unicode-safe way (UTF-8 console, then Base64 through PowerShell). Never throws. */
function readRegistryValue(key, name, run = runRegistryAttempt, env = process.env) {
  const hive = `HKCU\\${key}`;
  const attempts = [
    {
      file: env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `chcp 65001>nul & reg query "${hive}" /v ${name}`],
      decode: "reg",
    },
    {
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]((Get-ItemProperty -LiteralPath 'HKCU:\\${key}' -Name ${name} -ErrorAction Stop).${name})))`,
      ],
      decode: "base64",
    },
  ];
  const deadline = Date.now() + 5000;
  for (const attempt of attempts) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    try {
      const out = run(attempt, left);
      const text = out
        ? Buffer.from(out)
            .toString("utf8")
            .replace(/^\uFEFF/, "")
        : "";
      let value = null;
      if (attempt.decode === "base64") {
        const encoded = text.trim();
        if (/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
          value = Buffer.from(encoded, "base64").toString("utf8").trim();
      } else {
        const match = new RegExp(`${name}\\s+REG_SZ\\s+(.+)`, "i").exec(text);
        value = match ? match[1].trim() : null;
      }
      if (value && !isGarbledPath(value)) return value;
    } catch {
      /* try the next way */
    }
  }
  return null;
}

/** Registry value reader a test can replace (`deps.readRegistryValue(key, name)`). */
let injectedValueRead = null;

const APP_GUID = "f934f804-69bf-5e7e-9941-2ea1d0cabea6";

/**
 * A pointer the installer made and owns is never stale, even while it is still empty: the wizard writes
 * WorkspacePath and OwnedRoot (or AdoptedRoot) before the first launch, and the program folder <root>\App is
 * remembered under the app's own key. Best effort; one extra read only when the pointer looks empty.
 */
function installerOwnsFolder(folder, platform = process.platform) {
  const read = injectedValueRead || (platform === "win32" ? readRegistryValue : () => null);
  try {
    for (const name of ["OwnedRoot", "AdoptedRoot"]) {
      const value = read("Software\\FRIDAY", name);
      if (value && sameFolder(value, folder, platform)) return true;
    }
    // electron-builder keeps the per-user install location under Software\<APP_GUID>, the v5 UUID of appId
    // dev.friday.desk (a test recomputes it from electron-builder's own formula).
    const location = read(`Software\\${APP_GUID}`, "InstallLocation");
    return Boolean(
      location && sameFolder(path.dirname(location.replace(/[\\/]+$/, "")), folder, platform),
    );
  } catch {
    return false;
  }
}

function runRegistryAttempt(attempt, timeoutMs = 5000) {
  // reg.exe with no timeout has hung a GUI boot on CI. windowsHide stops the console allocation deadlock and
  // gives cmd.exe its own hidden console, so chcp never changes the code page of the console Setup runs in.
  const out = spawnSync(attempt.file, attempt.args, {
    windowsHide: true,
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return out.error || out.status !== 0 ? null : out.stdout;
}

/** Set only while workspaceRootOrDev runs with `deps.readRegistry` (tests), so no real registry is read. */
let injectedRegistryRead = null;

/** The project folder of the running workspaceRootOrDev call (tests pass their own), read by findWorkspaceChoice. */
let injectedProject = null;

/** The registry value findWorkspaceChoice read last, kept so a missing folder is named without a second read. */
let lastRegistryPointer = null;

/** The raw registry value when fromRegistry read it as the folder that holds a program folder (null otherwise). */
let lastHealedPointer = null;

function fromRegistry() {
  lastRegistryPointer = null;
  lastHealedPointer = null;
  if (!injectedRegistryRead && process.platform !== "win32") return null;
  const raw = (injectedRegistryRead || readRegistryWorkspace)();
  // A pointer to program files (<root>\App\resources) means the folder that holds App; a portable run's files mean none.
  const value = homeOfPointer(raw);
  if (value && raw && value !== raw) lastHealedPointer = raw;
  if (!value || !isThrowawayRoot(value)) lastRegistryPointer = value || null;
  return value && !isThrowawayRoot(value) && fs.existsSync(value) ? value : null;
}

/**
 * FRIDAY installed into its own checkout (<checkout>\App\FRIDAY.exe next to
 * <checkout>\database\friday.sqlite3). The checkout is then the home, even
 * when the registry entry or settings pointer is gone, so a rebuild keeps
 * using the folder the installed app already uses instead of a second copy of
 * every model under .friday-dev.
 */
function fromOwnCheckout(project = projectRoot) {
  const installed = ["FRIDAY.exe", "FRIDAY"].some((name) =>
    fs.existsSync(path.join(project, "App", name)),
  );
  const hasData = fs.existsSync(path.join(project, "database", "friday.sqlite3"));
  return installed && hasData && !isThrowawayRoot(project) ? project : null;
}

/**
 * The selected FRIDAY home and where the choice came from: { root, source } with source env, registry, settings or
 * own-checkout, or null when nothing has been chosen. Same order as findWorkspaceRoot, which returns only the root.
 */
function findWorkspaceChoice() {
  const explicit = process.env.FRIDAY_WORKSPACE_ROOT;
  if (explicit) return { root: path.resolve(explicit), source: "env" };
  // Inside the installed app the program's own folder is the root, ahead of any pointer (as in electron/main.cjs).
  const program = fromPackagedProgram(injectedProject || projectRoot);
  if (program) return { root: program, source: "own-program" };
  const registry = fromRegistry();
  if (registry)
    return lastHealedPointer
      ? { root: registry, source: "registry", healedFrom: lastHealedPointer }
      : { root: registry, source: "registry" };
  const settings = fromSettingsPointer();
  if (settings) return { root: settings, source: "settings" };
  const own = fromOwnCheckout();
  return own ? { root: own, source: "own-checkout" } : null;
}

/** The selected FRIDAY home, or null when the user has not chosen one yet. */
function findWorkspaceRoot() {
  const choice = findWorkspaceChoice();
  return choice ? choice.root : null;
}

const sameFolder = (a, b, platform = process.platform) => {
  const norm = (value) => {
    const resolved = path.resolve(String(value || "")).replace(/[\\/]+$/, "");
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return norm(a) === norm(b);
};

/**
 * The folder the setup CMD runs in is FRIDAY's home when nothing else has been chosen: the checkout can be named
 * anything and sit anywhere, because the path comes from where this script lives, never from a guessed name.
 * A program-files, Windows, node_modules or unwritable folder is never a home, and neither is a test sandbox.
 */
function isUsableHome(project = projectRoot) {
  if (!project || isThrowawayRoot(project)) return false;
  // The resources folder of a packaged FRIDAY (installed <root>\App\resources, or a portable run's temp folder) holds
  // a copy of these scripts but is program files: never the CMD folder, so the app never records it as a pointer.
  if (isPackagedResources(project)) return false;
  const lowered = `${String(project).toLowerCase().replace(/\//g, "\\").replace(/\\+$/, "")}\\`;
  // The name of the folder never matters, only where it is: a drive root, a network share, Program Files, the Windows
  // folder (anchored to the drive, so D:\work\windows\friday is a normal folder) and node_modules are not homes.
  if (/^[a-z]:\\$/.test(lowered) || lowered.startsWith("\\\\")) return false;
  if (/^[a-z]:\\(program files( \(x86\))?|windows)\\/.test(lowered)) return false;
  if (/\\node_modules\\/.test(lowered)) return false;
  for (const name of ["ProgramFiles", "ProgramFiles(x86)", "SystemRoot"]) {
    const guarded = String(process.env[name] || "")
      .toLowerCase()
      .replace(/\//g, "\\")
      .replace(/\\+$/, "");
    if (guarded && lowered.startsWith(`${guarded}\\`)) return false;
  }
  try {
    fs.accessSync(project, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Folders whose content proves a folder is a real FRIDAY home (the same names electron/friday-paths.cjs keeps). */
const DATA_FOLDERS = ["database", "config", "models", "memory", "runtime"];

/** True when the folder exists, is writable and holds FRIDAY data (one of DATA_FOLDERS with content). */
function holdsFridayData(dir) {
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    fs.accessSync(dir, fs.constants.W_OK);
    return DATA_FOLDERS.some((name) => {
      try {
        return fs.readdirSync(path.join(dir, name)).length > 0;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

let recordedCheckout = false;

/**
 * Writes the checkout into HKCU\Software\FRIDAY\WorkspacePath, the key the installer wizard reads for its
 * default folder and the app reads first, so setup, the build, the installer and the installed app all name the
 * same folder. Only called when no other folder was chosen; never throws; once per process.
 */
function recordWorkspaceRoot(root) {
  if (process.platform !== "win32" || recordedCheckout) return false;
  // A hosted runner is thrown away; it must not leave a registry pointer behind or depend on one.
  if (process.env.CI || process.env.GITHUB_ACTIONS) return false;
  recordedCheckout = true;
  const out = spawnSync(
    "reg",
    ["add", "HKCU\\Software\\FRIDAY", "/v", "WorkspacePath", "/t", "REG_SZ", "/d", root, "/f"],
    { encoding: "utf8", windowsHide: true, timeout: 8000 },
  );
  return !out.error && out.status === 0;
}

/**
 * Root to use for a script that must write something now. On Windows, with no chosen folder, that is the folder
 * the setup CMD runs in (recorded so the installer and the app agree); elsewhere, or when that folder cannot be
 * a home, a clearly named development folder inside the checkout, never the user home.
 */
function workspaceRootOrDev(options = {}) {
  const previous = [injectedRegistryRead, injectedValueRead, injectedProject];
  injectedRegistryRead = (options.deps && options.deps.readRegistry) || null;
  injectedValueRead = (options.deps && options.deps.readRegistryValue) || null;
  injectedProject = options.project || null;
  try {
    return pickWorkspaceRoot(options);
  } finally {
    [injectedRegistryRead, injectedValueRead, injectedProject] = previous;
  }
}

/**
 * The drive or network share a folder lives on: D:\ for D:\FRIDAY, \\server\share\ for a UNC path, / elsewhere.
 * Windows paths are parsed with path.win32 whatever this machine is, so the rule is testable everywhere.
 */
function driveRootOf(value, platform = process.platform) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const text = String(value || "");
  return p.parse(p.isAbsolute(text) ? text : p.resolve(text)).root || text;
}

/**
 * True when the drive (or share) of a folder is there and readable now. A missing drive letter, a removed disk,
 * a locked BitLocker volume, an empty card reader or a disconnected mapped or UNC drive all throw, and count as
 * not ready: only then is a missing saved folder treated as an unplugged drive.
 */
function driveReady(value, deps = {}) {
  const stat = deps.statSync || fs.statSync;
  try {
    return stat(driveRootOf(value, deps.platform)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * True only when the folder itself is reported absent (ENOENT, or a path through a file: ENOTDIR). A folder that is there
 * but cannot be read now (access denied, busy, a share that refuses this user) is not gone, so its pointer is never
 * rewritten.
 */
function folderGone(value, deps = {}) {
  const stat = deps.statSync || fs.statSync;
  try {
    return !stat(value).isDirectory();
  } catch (error) {
    return error?.code === "ENOENT" || error?.code === "ENOTDIR";
  }
}

/** Folders already repaired in this process: the pointer is rewritten once per run, never again. */
const repairedPointers = new Set();

/**
 * Makes the saved pointers (HKCU WorkspacePath and the settings workspaceRoot) name the CMD folder. Once per process,
 * win32 only, never on a hosted runner. Only the pointers change: the old folder and its data are never touched.
 * Returns true when a rewrite was attempted.
 */
function repairSavedPointer(project, oldRoot, platform, injectedRecord) {
  if (platform !== "win32" || process.env.CI || process.env.GITHUB_ACTIONS) return false;
  const key = `${path.resolve(oldRoot)}=>${path.resolve(project)}`;
  if (repairedPointers.has(key)) return true;
  repairedPointers.add(key);
  try {
    (injectedRecord || recordWorkspaceRoot)(project);
  } catch {
    /* a pointer that cannot be written never stops a script */
  }
  const appData =
    process.env.APPDATA ||
    (process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : path.join(os.homedir(), ".config"));
  for (const name of ["FRIDAY", "friday", "friday-desk"]) {
    const file = path.join(appData, name, "friday-settings.json");
    try {
      const settings = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!settings.workspaceRoot || sameFolder(settings.workspaceRoot, project, platform))
        continue;
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ ...settings, workspaceRoot: project }, null, 2));
      fs.renameSync(temp, file);
    } catch {
      /* no pointer here, or it cannot be written */
    }
  }
  return true;
}

function pickWorkspaceRoot({
  platform = process.platform,
  project = projectRoot,
  record = true,
  persist = false,
  deps = {},
} = {}) {
  const found = findWorkspaceChoice();
  const record_ = deps.recordRoot || recordWorkspaceRoot;
  const cmdHome = platform === "win32" && found?.source !== "env" && isUsableHome(project);
  if (cmdHome && found && (found.source === "registry" || found.source === "settings")) {
    if (!sameFolder(found.root, project, platform)) {
      // The CMD folder is the FRIDAY root whatever its name, and it beats any other saved pointer. Opt-outs: an env
      // folder (handled above), FRIDAY_USE_CMD_FOLDER=0, and an empty folder the installer made and still owns.
      const optOut = process.env.FRIDAY_USE_CMD_FOLDER === "0";
      const keepInstallerFolder =
        !holdsFridayData(found.root) && installerOwnsFolder(found.root, platform);
      if (!optOut && !keepInstallerFolder) {
        if (record) clearDevFolderNotice(project);
        const repaired = repairSavedPointer(project, found.root, platform, deps.recordRoot);
        const old = printable(found.root);
        return {
          root: project,
          development: false,
          fromCheckout: true,
          source: "cmd-override",
          note:
            `the CMD folder ${printable(project)} is the FRIDAY folder; the saved FRIDAY folder ${old} (${found.source}) ` +
            `differed, ${repaired ? "so the saved pointer now names the CMD folder" : "so the saved pointer is not changed in this run"}; ` +
            `the data in ${old} was left in place (nothing was deleted or moved); ` +
            `to keep using that folder set FRIDAY_WORKSPACE_ROOT="${old.replace(/"/g, "")}"`,
        };
      }
    }
  } else if (cmdHome && !found) {
    // A saved pointer to a folder that is not there. When its drive (or network share) is present the folder was
    // deleted or moved: the pointer is stale, and it is re-pointed to the CMD folder once, so the line never repeats.
    // Only when the drive itself is missing (an unplugged disk, a locked or disconnected volume) is the CMD folder
    // used for this run only and the pointer kept, so plugging the drive back in restores it.
    const gone = lastRegistryPointer || fromSettingsPointer(false);
    if (gone && !sameFolder(gone, project, platform)) {
      if (record) clearDevFolderNotice(project);
      // Re-pointed only when the drive is there and the folder is really absent from it (never merely unreadable).
      const driveUp = (deps.driveReady || ((value) => driveReady(value, { platform })))(gone);
      const absent = driveUp && (deps.folderGone || folderGone)(gone);
      const optOut = process.env.FRIDAY_USE_CMD_FOLDER === "0";
      const drive = printable(driveRootOf(gone, platform));
      if (absent && !optOut) {
        const repaired = repairSavedPointer(project, gone, platform, deps.recordRoot);
        return {
          root: project,
          development: false,
          fromCheckout: true,
          source: "cmd-override",
          note:
            `the saved folder ${printable(gone)} no longer exists (drive ${drive} is present), ` +
            `${repaired ? "so the saved pointer now names" : "so this run uses"} the CMD folder ${printable(project)}; ` +
            "nothing was deleted or moved",
        };
      }
      const why = !driveUp
        ? `is missing (unplugged drive?): its drive ${drive} is not connected`
        : absent
          ? `no longer exists (drive ${drive} is present), and FRIDAY_USE_CMD_FOLDER=0 keeps the saved pointer`
          : "cannot be read now (access is refused or the folder is busy), so it is not treated as deleted";
      return {
        root: project,
        development: false,
        fromCheckout: true,
        source: "cmd-override",
        note: `the saved folder ${printable(gone)} ${why}; using ${printable(project)} for this run; the saved pointer is kept${driveUp ? "" : " so the drive works again when it is plugged back in"}; to choose a folder permanently set FRIDAY_WORKSPACE_ROOT`,
      };
    }
  }
  if (found) {
    if (record) clearDevFolderNotice(project);
    // The saved pointer named this CMD folder's program files (<root>\App\resources, written by an older FRIDAY): the
    // CMD folder is already the answer, and the pointers are repaired to name it (nothing is moved).
    if (cmdHome && found.healedFrom && sameFolder(found.root, project, platform))
      repairSavedPointer(project, found.healedFrom, platform, deps.recordRoot);
    const picked = { root: found.root, development: false, source: found.source };
    // A recorded folder that holds data and is not the checkout the CMD was opened in is named, never switched silently.
    if (
      (found.source === "registry" || found.source === "settings") &&
      !sameFolder(found.root, project, platform)
    ) {
      picked.note = otherFolderNote(found.root, found.source, project);
    }
    return picked;
  }
  if (platform === "win32" && isUsableHome(project)) {
    if (record) clearDevFolderNotice(project);
    if (persist) record_(project);
    return { root: project, development: false, fromCheckout: true, source: "cmd-folder" };
  }
  const root = path.join(project, ".friday-dev");
  if (record) recordDevFolderNotice(root);
  return { root, development: true, source: "dev" };
}

/** One clear line: which folder the build uses, why, where CMD was opened and how to use that folder instead. */
function otherFolderNote(root, source, project) {
  const shown = (value) => printable(value);
  return (
    `the build uses ${shown(root)} (${shown(source)}); the folder where CMD was opened is ${shown(project)}; ` +
    `to use the CMD folder instead set FRIDAY_WORKSPACE_ROOT="${shown(project).replace(/"/g, "")}" and start the command again`
  );
}

/** Text for the console: C0, DEL and C1 characters (the escape that starts a terminal sequence included) are dropped. */
function printable(value) {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

/**
 * Records, best effort and never throwing, that the development folder inside the checkout is in use. The explicit
 * root is passed so the notice file never asks workspaceRootOrDev for its own folder.
 */
let recordedDevNotice = false;
function recordDevFolderNotice(root) {
  // Once per process, and never on a hosted runner that is thrown away.
  if (recordedDevNotice || process.env.CI || process.env.GITHUB_ACTIONS) return;
  recordedDevNotice = true;
  try {
    require("./setup-notices.cjs").recordNotice(
      {
        id: "other:friday-dev-folder",
        kind: "other",
        label: "FRIDAY folder",
        reason: `no FRIDAY folder is selected, so the development folder ${root} is used`,
        repair: "npm run setup",
      },
      { root, print: false },
    );
  } catch {
    /* a notice that cannot be written never stops a script */
  }
}

/**
 * A later run that no longer falls back to the development folder removes its notice, so the setup summary can say
 * every check passed again. Best effort, never throws, never on a hosted runner (which does not record it either).
 */
function clearDevFolderNotice(project) {
  if (process.env.CI || process.env.GITHUB_ACTIONS) return;
  try {
    require("./setup-notices.cjs").clearNotice("other:friday-dev-folder", {
      root: path.join(project, ".friday-dev"),
    });
  } catch {
    /* a notice that cannot be cleared never stops a script */
  }
}

/** Runtime folders a checkout must ignore. Source trees are not in this list. */
const RUNTIME_FOLDERS = [
  "cache",
  "data",
  "voices",
  "downloads",
  "memory",
  "state",
  "knowledge",
  "library",
  "sandbox",
  "preferences",
  "database",
  "runtime",
  "logs",
];

/** Canonical data locations derived from one root. */
const layout = (root) => ({
  root,
  data: path.join(root, "data"),
  database: path.join(root, "database", "friday.sqlite3"),
  memory: path.join(root, "memory"),
  config: path.join(root, "config"),
  logs: path.join(root, "logs"),
  runtime: path.join(root, "runtime"),
  cache: path.join(root, "cache"),
});

module.exports = {
  projectRoot,
  findWorkspaceRoot,
  findWorkspaceChoice,
  fromOwnCheckout,
  workspaceRootOrDev,
  isUsableHome,
  isPackagedResources,
  programPointerRoot,
  fromPackagedProgram,
  holdsFridayData,
  recordWorkspaceRoot,
  layout,
  RUNTIME_FOLDERS,
  THROWAWAY_ROOT,
  isThrowawayRoot,
  workspaceRegistryAttempts,
  workspaceFromOutput,
  readRegistryWorkspace,
  readRegistryValue,
  isGarbledPath,
  printable,
  sameFolder,
  driveRootOf,
  driveReady,
  folderGone,
};
