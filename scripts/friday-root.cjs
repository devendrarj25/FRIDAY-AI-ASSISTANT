/**
 * The one place a script may discover the selected FRIDAY folder.
 *
 * Order: explicit env -> installer registry entry -> persisted settings
 * pointer — the same order the app uses (electron/main.cjs
 * resolveWorkspaceRoot), so Setup and the app always pick the same folder.
 * There is deliberately no C:\FRIDAY / %USERPROFILE%\FRIDAY guess: a script
 * that finds nothing uses a development-only folder inside the source
 * checkout and says so.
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

function fromSettingsPointer() {
  const appData =
    process.env.APPDATA ||
    (process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : path.join(os.homedir(), ".config"));
  for (const name of ["FRIDAY", "friday", "friday-desk"]) {
    const file = path.join(appData, name, "friday-settings.json");
    try {
      const value = JSON.parse(fs.readFileSync(file, "utf8")).workspaceRoot;
      if (value && !isThrowawayRoot(value) && fs.existsSync(value)) return value;
    } catch {
      /* no pointer here */
    }
  }
  return null;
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

function fromRegistry() {
  if (process.platform !== "win32") return null;
  const value = readRegistryWorkspace();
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
  const registry = fromRegistry();
  if (registry) return { root: registry, source: "registry" };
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
  const lowered = `${String(project).toLowerCase().replace(/\//g, "\\")}\\`;
  if (/\\(program files( \(x86\))?|windows|node_modules)\\/.test(lowered)) return false;
  try {
    fs.accessSync(project, fs.constants.W_OK);
    return true;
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
function workspaceRootOrDev({
  platform = process.platform,
  project = projectRoot,
  record = true,
} = {}) {
  const found = findWorkspaceChoice();
  if (found) {
    if (record) clearDevFolderNotice(project);
    const picked = { root: found.root, development: false, source: found.source };
    // A recorded folder that is not the checkout the CMD was opened in is named, never switched to silently.
    if (
      (found.source === "registry" || found.source === "settings") &&
      !sameFolder(found.root, project, platform)
    ) {
      picked.note = otherFolderNote(found.root, found.source, project);
    }
    return picked;
  }
  if (platform === "win32" && isUsableHome(project)) {
    if (record) {
      recordWorkspaceRoot(project);
      clearDevFolderNotice(project);
    }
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
    `to use the CMD folder run: set FRIDAY_WORKSPACE_ROOT="${shown(project).replace(/"/g, "")}" and start the command again`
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
  recordWorkspaceRoot,
  layout,
  RUNTIME_FOLDERS,
  THROWAWAY_ROOT,
  isThrowawayRoot,
  workspaceRegistryAttempts,
  workspaceFromOutput,
  readRegistryWorkspace,
  isGarbledPath,
  printable,
  sameFolder,
};
