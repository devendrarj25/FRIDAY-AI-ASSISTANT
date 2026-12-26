/**
 * FRIDAY · canonical path service
 *
 * ONE authoritative resolver for every FRIDAY-owned location. The folder the
 * user selected is the home of the whole application; nothing FRIDAY owns may
 * be written anywhere else once that folder is known.
 *
 * Order in which main.cjs (resolveWorkspaceRoot) finds the root and applies it here via setRoot; the scripts keep the
 * same order (scripts/friday-root.cjs). The folder can have any name and lie anywhere:
 *   1. FRIDAY_WORKSPACE_ROOT;
 *   2. the folder the program itself lives in (<root>\App\FRIDAY.exe), or the one its data was moved to from there;
 *   3. the folder Setup or the CMD setup recorded (HKCU\Software\FRIDAY -> WorkspacePath);
 *   4. the pointer in FRIDAY's settings;
 *   5. nothing: the first run asks. No folder is ever invented.
 *
 * Before a root exists the service falls back to Electron's userData so the
 * very first launch can still log and store its bootstrap pointer. Every
 * caller must go through this module instead of building AppData/home paths.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Canonical folder names, each with the historical locations FRIDAY may
 * already have used. An existing folder always wins so no user data is
 * orphaned by the rename; otherwise the first (canonical) name is used.
 *
 * The names, aliases and required children all come from the ONE structure
 * contract (electron/friday-contract.cjs) that workspace verification and
 * capability discovery use as well — there is no second folder definition.
 */
const contract = require("./friday-contract.cjs");

const DIRS = Object.fromEntries(contract.NAMES.map((name) => [name, contract.candidates(name)]));

const NAMES = contract.NAMES;

let rootPath = null;
let fallbackPath = path.join(os.tmpdir(), "friday-bootstrap");

/** Electron's userData (or any bootstrap dir) used only before a root exists. */
function setFallbackRoot(dir) {
  if (dir) fallbackPath = dir;
  return fallbackPath;
}

function setRoot(next) {
  rootPath = next ? path.resolve(String(next)) : null;
  return rootPath;
}

const root = () => rootPath;
const hasRoot = () => Boolean(rootPath);
/** The base every path is resolved against right now. */
const base = () => rootPath || fallbackPath;

/**
 * Large, immutable/expensive resources are shared by every profile: models,
 * downloaded voices, the Python runtime, caches and static assets. Nothing in
 * this list is user state, so a test run reuses them instead of downloading a
 * second multi-gigabyte copy beside the production one.
 */
const SHARED_NAMES = new Set([
  "models",
  "voices",
  "runtime",
  "cache",
  "downloads",
  "assets",
  "docs",
  "installer",
  // The installed program (<root>/App) is one copy: a test profile runs the same App, never profiles/test/app.
  "app",
]);

/**
 * Mutable data is profile-scoped. "production" is the default and resolves
 * exactly as before (directly under the root) so existing installs are
 * untouched; any other profile (FRIDAY_PROFILE=test, automated runs) keeps its
 * mutable data isolated in <root>/profiles/<name>/… while still sharing the
 * immutable resources above.
 */
let profileName = String(process.env.FRIDAY_PROFILE || "production").trim() || "production";

function setProfile(next) {
  profileName = String(next || "production").trim() || "production";
  return profileName;
}
const profile = () => profileName;
const isSharedName = (name) => SHARED_NAMES.has(name);

/** Where a canonical folder is rooted for the active profile. */
function profileBase(name) {
  const from = base();
  if (profileName === "production" || isSharedName(name)) return from;
  return path.join(from, "profiles", profileName);
}

/**
 * Resolve a canonical folder. With a selected root, an already existing legacy
 * variant is preferred so previous installs keep working in place.
 */
function dir(name) {
  const candidates = DIRS[name];
  if (!candidates) throw new Error(`Unknown FRIDAY path: ${name}`);
  const from = profileBase(name);
  const live = liveEntry(from, candidates, name, { spelled: false });
  return live || path.join(from, ...candidates[0].split("/"));
}

/** Where each top folder lies that always exists (foldersToMake); a name of an older layout is no missing folder. */
const madeFolders = () => {
  const made = new Set(contract.requiredFolders());
  return NAMES.filter((name) => made.has(name)).map(dir);
};

/** What every Python program of FRIDAY is told: the folder, and whose data in it (kernel/paths.py reads both). */
const rootEnv = () => ({
  FRIDAY_ROOT: rootPath || process.env.FRIDAY_ROOT || "",
  FRIDAY_PROFILE: profileName,
});

/** Resolve a folder and make sure it exists (used before a write). */
function ensureDir(name) {
  const full = dir(name);
  try {
    fs.mkdirSync(full, { recursive: true });
  } catch {
    /* a read-only or missing drive is reported by the caller's own write */
  }
  return full;
}

/** A file inside a canonical folder; the folder is not created by this call. */
function file(name, ...parts) {
  return path.join(dir(name), ...parts);
}

/**
 * Where a canonical folder is created for the active profile.
 * Production (and every shared resource) stays directly under the selected
 * root. A test profile's mutable folders live in <root>/profiles/<name>/ so
 * they match `dir()` and never occupy the production copies.
 */
function layoutBase(target, name) {
  if (profileName === "production" || isSharedName(name)) return target;
  return path.join(target, "profiles", profileName);
}

/**
 * Make every folder of the contract that has to exist (foldersToMake) inside the selected root, whatever its name and
 * whether it is also the source folder: the same list `workspace.verifyWorkspace()` checks. What exists is used as it is,
 * under an older name (`Models`, `temp`) or another letter case too; nothing is overwritten and nothing is made through a
 * link. Then the root says what is where, in FRIDAY-FOLDERS.txt.
 */
function ensureStructure(target = rootPath) {
  if (!target)
    return { root: null, created: [], existing: [], migrated: [], restored: [], failed: [] };
  const restored = restoreCheckoutCollisions(target);
  const migrated = migrateLegacy(target);
  const created = [];
  const existing = [];
  const failed = [];
  const known = new Map();
  /** The names in a folder, read once until something is made below it. */
  const list = (folder) => {
    if (!known.has(folder)) known.set(folder, readNames(folder));
    return known.get(folder);
  };
  const make = (full, present) => {
    const relative = path.relative(target, full).replace(/\\/g, "/");
    if (present) return void existing.push(relative);
    if (throughLink(target, full)) return;
    try {
      fs.mkdirSync(full, { recursive: true });
      created.push(relative);
    } catch (error) {
      failed.push({ path: relative, error: String(error?.code || error?.message || error) });
    }
    for (let up = path.dirname(full); known.has(up); up = path.dirname(up)) known.delete(up);
  };
  // Below its top folder a place goes under the name that is live there, so a legacy `Tools` never grows a second `tools`.
  const tops = new Map();
  for (const relative of contract.requiredFolders()) {
    const [top, ...rest] = relative.split("/");
    if (!tops.has(top)) {
      const candidates = DIRS[top] || [top];
      // A place outside the resolver's names (backup, training, …) is the same for every profile.
      const from = DIRS[top] ? layoutBase(target, top) : target;
      const found = liveEntry(from, candidates, top, { list });
      const full = found || path.join(from, ...candidates[0].split("/"));
      make(full, Boolean(found));
      tops.set(top, full);
    }
    if (!rest.length) continue;
    const parent = tops.get(top);
    const found = findEntry(parent, rest.join("/"), { list });
    make(found || path.join(parent, ...rest), Boolean(found));
  }
  // FRIDAY Test shares the root: the text there is the installed FRIDAY's.
  const guide = profileName === "production" && writeFolderGuide(target);
  return { root: target, created, existing, migrated, restored, failed, guide };
}

/**
 * The text of FRIDAY-FOLDERS.txt: what each folder is for, whose it is, and where chats, settings and models are. Built
 * from the contract, without the name of the root, so it stays true wherever the folder goes. With `source` it also names
 * the folders of the source code. A BOM and CRLF, so every editor of Windows shows it right.
 */
function folderGuide({ source = false } = {}) {
  const rows = contract
    .folderMap("owner")
    .filter((row) => row.make || row.kind === "program" || (source && row.kind === "source"));
  const shown = (rel) => rel.replace(/\//g, "\\");
  const width = Math.max(...rows.map((row) => row.path.length)) + 2;
  const line = (rel, about) => `  ${shown(rel).padEnd(width)}${about}`;
  const lines = [
    "FRIDAY: WHAT IS IN THIS FOLDER",
    "",
    "FRIDAY writes this file and makes it new when something changes. Nothing reads it.",
    "This folder can have any name and lie on any drive. Everything of FRIDAY is in it.",
    "",
    "WHERE YOUR THINGS ARE",
    line("state/", "your chats (friday.sqlite3 in database\\ holds the chats of the service)"),
    line("config/", "your settings"),
    line("security/", "your keys, encrypted for your Windows account"),
    line("memory/", "what FRIDAY remembers"),
    line("library/", "files you uploaded and files FRIDAY made for you"),
    line("projects/", "your projects"),
    line("models/", "downloaded models"),
    line("installer/installers/", "the Setup you built on this PC"),
    "",
    "WHAT HAPPENS TO THEM",
    "  An update replaces only FRIDAY's own files. It never writes into yours.",
    "  Uninstall keeps everything but the program, unless you choose to erase all data.",
    "  Install again into this same folder and FRIDAY finds and uses what is here.",
    "  A name that is not in this list is yours: FRIDAY leaves it alone.",
  ];
  let title = "";
  const order = Object.values(contract.KINDS).map((kind) => kind.group);
  const place = (row) => order.indexOf(row.group);
  for (const row of [...rows].sort((a, b) => place(a) - place(b))) {
    if (row.title !== title) lines.push("", (title = row.title).toUpperCase());
    lines.push(line(row.path, row.about));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** Writes the text when it differs. True when it was written; a folder or a link with that name is left alone. */
function writeFolderGuide(target) {
  const full = path.join(target, contract.FOLDERS_TEXT);
  try {
    const text = folderGuide({ source: isFridayCheckout(target) });
    try {
      if (!fs.lstatSync(full).isFile()) return false;
      if (fs.readFileSync(full, "utf8") === text) return false;
    } catch (error) {
      if (error?.code !== "ENOENT") return false;
    }
    const temp = `${full}.tmp`;
    fs.writeFileSync(temp, text, "utf8");
    fs.renameSync(temp, full);
    return true;
  } catch {
    return false; /* an unwritable root is reported by verifyRoot */
  }
}

/**
 * Legacy folders are a migration concern only — never a second active store.
 *
 * When a historical name exists and the canonical one does not, the folder is
 * *moved* into its canonical place, so exactly one copy stays live. When both
 * exist, nothing is touched (no user data is ever overwritten or merged) and
 * the canonical folder simply stays authoritative for every read and write.
 */
/**
 * The one lookup shared by ensureStructure and migrateLegacy: resolve a
 * relative path (`skills/core`) to the path that really exists on disk.
 * Every segment is read with readdir, so a symlink, a junction or a dangling
 * link counts as present, and `Models` is the same folder as `models` on a
 * case-insensitive disk (no second copy is ever created next to it).
 * `exact` demands the literal spelling instead, which migration needs to tell
 * a legacy name from the canonical one. Returns null when nothing matches.
 */
function findEntry(root, relative, { exact = false, list = readNames } = {}) {
  let current = path.resolve(root);
  for (const segment of String(relative).split("/")) {
    const entries = list(current);
    if (!entries) return null;
    let match = entries.includes(segment) ? segment : null;
    if (!match && !exact) {
      const lower = segment.toLowerCase();
      match = entries.filter((name) => name.toLowerCase() === lower).sort()[0] || null;
    }
    if (!match) return null;
    current = path.join(current, match);
  }
  return current;
}

/** The names in a folder, or null when it cannot be read. */
function readNames(folder) {
  try {
    return fs.readdirSync(folder);
  } catch {
    return null;
  }
}

/** A reader that remembers each folder it has listed, so one lookup pass reads a folder once. */
function scanner() {
  const memo = new Map();
  return (folder) => {
    if (!memo.has(folder)) memo.set(folder, readNames(folder));
    return memo.get(folder);
  };
}

/**
 * The folder that is live for a canonical name: the first candidate (canonical name, then the historical
 * aliases, in contract order) that exists with that spelling, and only then a differently cased copy of one
 * (`Models`), so a real second store (`data/models`) outranks a case-only spelling on a disk that tells them
 * apart. A link or a dangling link counts as present. `spelled: false` skips the directory read when the
 * candidate exists exactly as typed.
 */
function liveEntry(base, candidates, name, { list = scanner(), spelled = true } = {}) {
  for (const candidate of candidates) {
    const typed = path.join(base, ...candidate.split("/"));
    if (!fs.existsSync(typed)) continue;
    const full = spelled ? findEntry(base, candidate, { list }) || typed : typed;
    if (!isProtectedSourceDir(full, name)) return full;
  }
  for (const candidate of candidates) {
    const alias = findEntry(base, candidate, { list });
    if (alias && !isProtectedSourceDir(alias, name)) return alias;
  }
  return null;
}

/** Is there a link (symlink or junction) on the way from `root` to `full`? Nothing is created through one. */
function throughLink(root, full) {
  const relative = path.relative(path.resolve(root), path.resolve(full));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return false;
  let current = path.resolve(root);
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** Does this relative path exist on disk with EXACTLY this spelling? */
const existsExact = (root, relative) => findEntry(root, relative, { exact: true }) !== null;

/**
 * A Git checkout used as the FRIDAY folder: package.json next to src/ and
 * kernel/. Its source trees are never data folders, so backend/ and frontend/
 * are neither created nor migrated there.
 */
function isCheckoutShaped(target) {
  if (!target) return false;
  const isDir = (name) => {
    try {
      return fs.statSync(path.join(target, name)).isDirectory();
    } catch {
      return false;
    }
  };
  try {
    return (
      fs.statSync(path.join(target, "package.json")).isFile() && isDir("src") && isDir("kernel")
    );
  } catch {
    return false;
  }
}

/** Never renamed in a folder with source code: `kernel` and `src` are older names of these two. */
const CHECKOUT_SOURCE_NAMES = new Set(["backend", "frontend"]);

/**
 * The only names an older name may be RENAMED to in a folder that also holds FRIDAY's source code. The list is closed: in
 * such a folder `tests`, `tmp` or `data/tasks` may be anything of his, so a folder that is made there newer than this list
 * is made beside them or uses them as they are (ensureStructure), and nothing is renamed for it.
 */
const CHECKOUT_RENAMES = new Set([
  "config",
  "database",
  "memory",
  "models",
  "voices",
  "logs",
  "cache",
  "runtime",
  "downloads",
  "state",
  "backups",
  "updates",
  "security",
  "library",
  "knowledge",
  "sandbox",
]);

const REGISTRY_KEY = "HKCU\\Software\\FRIDAY";

/**
 * The ways to read HKCU\Software\FRIDAY WorkspacePath, best first. reg.exe prints in the console's OEM code
 * page, so a Hindi or accented user name turns into "?" or U+FFFD when the bytes are read as UTF-8:
 *   utf8-console  reg.exe under a hidden console switched to UTF-8 (chcp 65001);
 *   powershell    the value as Base64 of its UTF-8 bytes, which no code page can touch;
 *   plain         the old direct `reg query`, kept as the last resort.
 * scripts/friday-root.cjs keeps the same list for Setup and the build (core/__tests__/friday-root-checkout.test.ts
 * pins the match). That file ships as a resource, not inside the app archive, so the two stay separate copies.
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
 * The installer's WorkspacePath, read so a non-ASCII user name survives. `execFile(file, args, options, callback)`
 * is injectable. All attempts start together and the first CLEAN answer wins; otherwise the first non-empty one
 * (in attempt order) is returned, and null when nothing was readable. Every attempt is bounded by `timeoutMs`
 * plus one second, so the whole read never waits longer than that, and it never rejects.
 */
/**
 * Setup records `PythonSetupPending=<reason>` when its Python repair could not finish. The app reads it so the reason is
 * not lost with Setup's window, and clears it once the AI service is really up. Both are bounded and never throw.
 */
function setupPendingKey(profile) {
  return String(profile || "production") === "test"
    ? "HKCU\\Software\\FRIDAY Test"
    : "HKCU\\Software\\FRIDAY";
}

function parseSetupPending(output) {
  const match = /PythonSetupPending\s+REG_SZ\s+(.*)/i.exec(String(output || ""));
  return match ? match[1].trim() : "";
}

function readSetupPending({ execFile, profile, timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(
        "reg",
        ["query", setupPendingKey(profile), "/v", "PythonSetupPending"],
        { windowsHide: true, timeout: timeoutMs },
        (error, stdout) => resolve(error ? "" : parseSetupPending(stdout)),
      );
    } catch {
      resolve("");
    }
  });
}

function clearSetupPending({ execFile, profile, timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(
        "reg",
        ["delete", setupPendingKey(profile), "/v", "PythonSetupPending", "/f"],
        { windowsHide: true, timeout: timeoutMs },
        (error) => resolve(!error),
      );
    } catch {
      resolve(false);
    }
  });
}

function readRegistryWorkspace({ execFile, env = process.env, timeoutMs = 4000 } = {}) {
  const run = execFile || require("node:child_process").execFile;
  const attempts = workspaceRegistryAttempts(env);
  const runOne = (attempt) =>
    new Promise((resolve) => {
      let settled = false;
      const finish = (output) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(output ? workspaceFromOutput(attempt, output) : null);
      };
      // The built-in timeout ends the child; this timer still resolves if the callback never arrives.
      const timer = setTimeout(() => finish(null), timeoutMs + 1000);
      try {
        run(
          attempt.file,
          attempt.args,
          // windowsHide keeps a console window off the screen and gives cmd.exe its own hidden console.
          { windowsHide: true, timeout: timeoutMs, encoding: "buffer" },
          (err, stdout) => finish(err ? null : stdout),
        );
      } catch {
        finish(null);
      }
    });
  return new Promise((resolve) => {
    const values = attempts.map(() => undefined);
    let pending = attempts.length;
    let done = false;
    const settle = () => resolve(values.find((value) => value) || null);
    attempts.forEach((attempt, index) => {
      runOne(attempt).then((value) => {
        if (done) return;
        values[index] = value;
        pending -= 1;
        if (value && !isGarbledPath(value)) {
          done = true;
          resolve(value);
        } else if (pending === 0) {
          done = true;
          settle();
        }
      });
    });
  });
}

function isFridayCheckout(target) {
  if (!isCheckoutShaped(target)) return false;
  try {
    // An editor may save package.json with a UTF-8 byte-order mark; JSON.parse refuses it.
    const text = fs.readFileSync(path.join(target, "package.json"), "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(text).name === "friday";
  } catch {
    return false;
  }
}

/** True when `dir` is the Python kernel source tree, not a data folder. */
function isSourceKernel(dir) {
  try {
    return (
      fs.existsSync(path.join(dir, "main.py")) && fs.existsSync(path.join(dir, "requirements.txt"))
    );
  } catch {
    return false;
  }
}

/** True when `dir` is the renderer source tree (`src/`), not a data folder. */
function isSourceFrontend(dir) {
  try {
    return (
      fs.existsSync(path.join(dir, "routes")) && fs.existsSync(path.join(dir, "lib", "friday"))
    );
  } catch {
    return false;
  }
}

/** Folders nothing reads any more: a folder of another name (`src`, `server`, `tests`) is never FRIDAY's older one of these. */
const UNREAD_NAMES = new Set(["backend", "frontend", "docs", "testing"]);

/**
 * An older name that is an everyday word (`tests`, `server`, `tmp`, `db`) is mostly a folder of the owner's, who may choose any
 * folder as the FRIDAY folder. It is FRIDAY's only with her mark: a database of hers in `db`, the records of an older FRIDAY
 * beside `temp`. His is not renamed, not used and never swept.
 */
function isHisOwnFolder(dir, canonicalName) {
  const word = path.basename(dir).toLowerCase();
  if (word === canonicalName) return false;
  if (UNREAD_NAMES.has(canonicalName)) return true;
  if (word === "db")
    return !["friday.sqlite3", "friday.db"].some((one) => fs.existsSync(path.join(dir, one)));
  if (word !== "temp" && word !== "tmp") return false;
  const top = path.dirname(dir);
  return isFridayCheckout(top) || !fs.existsSync(path.join(top, "workspace.json"));
}

/**
 * Data-folder aliases (`backend` ← `kernel`, `frontend` ← `src`) must never
 * steal the Git checkout, nor a folder of the owner's. A selected FRIDAY folder that is also the clone
 * used to rename kernel/ → backend/ and src/ → frontend/.
 */
function isProtectedSourceDir(dir, canonicalName) {
  if (isHisOwnFolder(dir, canonicalName)) return true;
  if (canonicalName === "backend") return isSourceKernel(dir);
  if (canonicalName === "frontend") return isSourceFrontend(dir);
  return false;
}

/**
 * Undo a checkout collision: FastAPI tree sitting in `backend/` or renderer
 * tree sitting in `frontend/` because migrateLegacy ran on the Git root.
 */
function restoreCheckoutCollisions(target) {
  const restored = [];
  if (!target) return restored;
  if (!existsExact(target, "kernel") && existsExact(target, "backend")) {
    const backend = path.join(target, "backend");
    if (isSourceKernel(backend)) {
      try {
        moveDir(backend, path.join(target, "kernel"));
        restored.push({ from: "backend", to: "kernel" });
      } catch {
        /* setup-python still resolves backend/ when it holds requirements.txt */
      }
    }
  }
  if (!existsExact(target, "src") && existsExact(target, "frontend")) {
    const frontend = path.join(target, "frontend");
    if (isSourceFrontend(frontend)) {
      try {
        moveDir(frontend, path.join(target, "src"));
        restored.push({ from: "frontend", to: "src" });
      } catch {
        /* pack still needs src/; the owner can rename by hand if this fails */
      }
    }
  }
  return restored;
}

/** Kernel source used by setup-python / Doctor, never the data `backend` folder. */
function resolveKernelSource(checkoutRoot) {
  if (!checkoutRoot) return null;
  const candidates = [
    path.join(checkoutRoot, "kernel"),
    path.join(checkoutRoot, "resources", "kernel"),
    path.join(checkoutRoot, "App", "resources", "kernel"),
    path.join(checkoutRoot, "backend"),
  ];
  return (
    candidates.find((dir) => {
      try {
        return fs.existsSync(path.join(dir, "requirements.txt")) && isSourceKernel(dir);
      } catch {
        return false;
      }
    }) ||
    candidates.find((dir) => {
      try {
        return fs.existsSync(path.join(dir, "requirements.txt"));
      } catch {
        return false;
      }
    }) ||
    null
  );
}
function moveDir(from, to) {
  const staging = path.join(path.dirname(to), `.friday-migrate-${Date.now().toString(36)}`);
  fs.renameSync(from, staging);
  try {
    fs.renameSync(staging, to);
  } catch (error) {
    fs.renameSync(staging, from);
    throw error;
  }
}

function migrateLegacy(target = rootPath) {
  const moved = [];
  if (!target) return moved;
  const checkout = isCheckoutShaped(target);
  const dataOnly = isFridayCheckout(target);
  for (const name of NAMES) {
    if (checkout && CHECKOUT_SOURCE_NAMES.has(name)) continue;
    if (dataOnly && !CHECKOUT_RENAMES.has(name)) continue;
    const candidates = DIRS[name];
    const canonicalRel = candidates[0];
    const canonical = path.join(target, ...canonicalRel.split("/"));
    // The canonical folder is live when it exists with that exact spelling, or when the disk folds case and a
    // differently cased copy (`Models`) answers to the canonical name: used in place, never renamed or duplicated.
    // On a disk that tells them apart `Models` is another folder, and a real legacy store still migrates.
    if (existsExact(target, canonicalRel) || fs.existsSync(canonical)) continue;
    for (const alias of candidates.slice(1)) {
      if (alias.toLowerCase() === canonicalRel.toLowerCase()) continue;
      if (!existsExact(target, alias)) continue;
      const legacy = path.join(target, ...alias.split("/"));
      if (isProtectedSourceDir(legacy, name)) continue;
      try {
        fs.mkdirSync(path.dirname(canonical), { recursive: true });
        moveDir(legacy, canonical);
        moved.push({ from: alias, to: canonicalRel });
      } catch {
        /* still readable in place; verifyRoot reports an unwritable root */
      }
      break;
    }
  }
  return moved;
}

/**
 * Is this folder usable as a FRIDAY home? Real checks only — existence,
 * directory-ness and a write probe.
 */
function verifyRoot(target) {
  const value = String(target || "").trim();
  if (!value) return { ok: false, error: "No folder selected." };
  const resolved = path.resolve(value);
  try {
    if (!fs.existsSync(resolved)) fs.mkdirSync(resolved, { recursive: true });
    if (!fs.statSync(resolved).isDirectory())
      return { ok: false, error: `${resolved} is a file, not a folder.` };
    const probe = path.join(resolved, ".friday-write-test");
    fs.writeFileSync(probe, "ok");
    fs.rmSync(probe, { force: true });
  } catch (error) {
    return { ok: false, error: `${resolved} is not writable: ${error?.message || error}` };
  }
  return {
    ok: true,
    root: resolved,
    existing: describeExisting(resolved),
    outside: foldersOutside(resolved),
  };
}

/**
 * Folders in the root (and the required children of the canonical ones) that are links whose real path is not
 * inside the root, or is gone. They are used as they are, but FRIDAY never creates anything through them, and
 * the owner is told where his data really lives. Never throws.
 */
function foldersOutside(resolved) {
  const found = [];
  try {
    const realRoot = fs.realpathSync(resolved);
    const stray = (full) => {
      try {
        if (!fs.lstatSync(full).isSymbolicLink()) return false;
        const rel = path.relative(realRoot, fs.realpathSync(full));
        return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
      } catch {
        return true;
      }
    };
    for (const entry of fs.readdirSync(resolved)) {
      if (stray(path.join(resolved, entry))) found.push(entry);
    }
    for (const name of NAMES) {
      const live = findEntry(resolved, name);
      if (!live || stray(live)) continue;
      for (const child of contract.FOLDERS[name].children) {
        const inner = findEntry(live, child);
        if (inner && stray(inner)) found.push(path.relative(resolved, inner).replace(/\\/g, "/"));
      }
    }
  } catch {
    /* an unreadable root is reported by the write probe */
  }
  return found.sort();
}

/** True when the folder holds at least one file at any depth (a placeholder is none); empty folders are no data. */
function holdsAFile(folder) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (holdsAFile(path.join(folder, entry.name))) return true;
    } else if (!PLACEHOLDERS.has(entry.name)) return true;
  }
  return false;
}

/** What FRIDAY data already lives in a folder (drives migrate/reuse choices). */
function describeExisting(target) {
  const found = [];
  const dbFile = path.join(target, "database", "friday.sqlite3");
  const legacyDb = path.join(target, "database", "friday.db");
  if (fs.existsSync(dbFile) || fs.existsSync(legacyDb)) found.push("database");
  for (const name of ["memory", "models", "voices", "config", "state", "skills", "agents"]) {
    const candidates = DIRS[name] || [name];
    const hit = candidates
      .map((candidate) => path.join(target, ...candidate.split("/")))
      .find((full) => {
        try {
          return holdsAFile(full);
        } catch {
          return false;
        }
      });
    if (hit) found.push(name);
  }
  return found;
}

/* ------------------------------------------------------------ known files */

const settingsFile = () => file("config", "friday-settings.json");
const preferencesFile = () => file("config", "friday-preferences.json");
const providerKeysFile = () => file("config", "provider-keys.json");
const screenVisionFile = () => file("config", "friday-screen-vision.json");
const cameraFile = () => file("config", "friday-camera.json");
/**
 * The installed program folder, `<root>/App`. One root holds both roles: the
 * application here, every data folder as its sibling. Returned even when it
 * does not exist yet (development checkouts run from the source tree), so
 * callers can decide whether to read it.
 */
const programDir = () => dir(contract.PROGRAM_FOLDER);

/** True when a path is the program folder or lives inside it. */
function isProgramPath(target) {
  const from = base();
  if (!from || !target) return false;
  const relative = path.relative(from, path.resolve(target)).replace(/\\/g, "/");
  if (relative.startsWith("..") || path.isAbsolute(relative)) return false;
  return contract.isProgramPath(relative);
}

/**
 * The FRIDAY folder an installed app belongs to, read from where the program itself runs: <root>\App\FRIDAY.exe (TestApp
 * for FRIDAY Test) with the folder's own data beside it (a data folder or root.json). "" when the program is not in
 * such a folder (portable, development, a program folder with nothing beside it). Windows only; never reads a pointer.
 * `exists(path)` is injectable so the check runs on any machine.
 */
function ownRoot({ execPath = process.execPath, platform = process.platform, exists } = {}) {
  if (platform !== "win32" || !execPath) return "";
  const win = path.win32;
  const appDir = win.dirname(win.normalize(String(execPath)));
  if (!/^(?:App|TestApp)$/i.test(win.basename(appDir))) return "";
  const parent = win.dirname(appDir).replace(/\\+$/, "");
  if (parent.length < 4) return "";
  const has = exists || ((target) => fs.existsSync(target));
  const marks = ["root.json", "database", "config", "memory", "models"];
  return marks.some((name) => has(win.join(parent, name))) ? parent : "";
}

/**
 * The FRIDAY folder a saved pointer (HKCU WorkspacePath, the settings workspaceRoot) really means when it names program
 * files. An older FRIDAY could record <root>\App\resources, its own packaged resources folder, as the FRIDAY folder.
 *   null              no program files: the pointer is used as it is;
 *   { root: <root> }  a real program folder <root>\App (TestApp; FRIDAY.exe or resources\app.asar in it) with no data
 *                     of its own, or its packaged resources (app.asar) or a folder inside them: the FRIDAY folder is the
 *                     one that holds App;
 *   { root: "" }      packaged resources outside a program folder (a portable run's temp files): no FRIDAY folder.
 * Any other folder inside App (a root an older layout left there), and a program folder that holds data, stay null, so
 * that data is never left behind: the uninstaller's keep guard moves it out (installer.nsh un.FridayRepairPointer keeps
 * the same rule and the same data folders).
 * Nothing is moved. scripts/friday-root.cjs programPointerRoot keeps the same rule (core/__tests__ pins the match).
 * `exists(path)` and `platform` are injectable so the check runs on any machine.
 */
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

function programPointerRoot(value, { platform = process.platform, exists } = {}) {
  if (!value) return null;
  const p = platform === "win32" ? path.win32 : path;
  const has = (dir, name) => {
    try {
      return Boolean((exists || ((target) => fs.existsSync(target)))(p.join(dir, name)));
    } catch {
      return false;
    }
  };
  const marks = POINTER_DATA_MARKS;
  const start = p.resolve(String(value));
  let current = start;
  let packaged = false;
  for (let depth = 0; depth < 64; depth += 1) {
    const name = p.basename(current);
    if (
      /^(?:App|TestApp)$/i.test(name) &&
      (has(current, "FRIDAY.exe") || has(current, p.join("resources", "app.asar")))
    ) {
      // Not reached through the packaged resources: only the program folder itself, and only without data, is program
      // files; a folder inside it is an older layout's data folder, whatever it holds.
      if (!packaged && (current !== start || marks.some((mark) => has(start, mark)))) return null;
      const parent = p.dirname(current);
      // A program folder straight on a drive (D:\App) has no FRIDAY folder above it that may be named.
      const tooShort = parent.replace(/[\\/]+$/, "").length < (/^[a-z]:/i.test(parent) ? 4 : 2);
      return { root: tooShort || parent === current ? "" : parent };
    }
    if (/^resources$/i.test(name) && has(current, "app.asar")) packaged = true;
    const up = p.dirname(current);
    if (up === current) break;
    current = up;
  }
  return packaged ? { root: "" } : null;
}

/** True when two Windows folder spellings name the same folder (case and a trailing backslash aside). */
function sameFolder(a, b) {
  const norm = (value) =>
    String(value || "")
      .replace(/[\\/]+$/, "")
      .toLowerCase();
  return Boolean(a) && Boolean(b) && norm(a) === norm(b);
}

const databaseFile = () => file("database", "friday.sqlite3");
const vectorsDir = () => file("memory", "vectors");
const logFile = () => file("logs", "main.log");
const discoveryCacheFile = () => file("cache", "model-discovery.json");
const stateFile = (namespace) => file("state", `${namespace}.json`);
const storageIdentityFile = () => file("config", "friday-storage.json");

const sameRoot = (a, b) =>
  process.platform === "win32" ? sameFolder(a, b) : path.resolve(String(a || "")) === b;

/**
 * Identity of the store the renderer is allowed to cache.
 *
 * The renderer keeps a fast synchronous copy of every namespace in browser
 * storage, which lives with Chromium's profile — NOT inside the FRIDAY root.
 * Without a stamp, deleting the root (uninstall, fresh folder, restore) would
 * leave that copy behind and it would silently become a second store. The id
 * is created once per root and rewritten whenever the root changes, so the
 * renderer can detect "this cache belongs to a different/removed root" and
 * drop it before any engine hydrates.
 */
function storageIdentity({ create = false } = {}) {
  const current = rootPath;
  const target = storageIdentityFile();
  let record = null;
  try {
    record = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch {
    record = null;
  }
  // `C:\FRIDAY` and `c:\friday` are one folder on Windows: the same folder keeps its id however it was typed.
  if (record && record.id && (!current || sameRoot(record.root, current))) return record;
  const next = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    root: current,
    createdAt: new Date().toISOString(),
  };
  if (!create || !current) return record?.id ? { ...record, root: current } : next;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(next, null, 2)}\n`);
  } catch {
    /* unwritable root is reported by verifyRoot; the id stays in-memory */
  }
  return next;
}

/** Everything the UI/diagnostics may want to show, resolved in one call. */
function describe() {
  const out = { root: rootPath, fallback: fallbackPath, usingFallback: !rootPath };
  for (const name of NAMES) out[name] = dir(name);
  return out;
}

/** Whether the FRIDAY folder is the source folder too, with the plain words Settings shows about it. */
function checkoutGuard(dir) {
  if (!dir) return { checkout: false, message: "" };
  const resolved = path.resolve(String(dir));
  const git = path.join(resolved, ".git");
  const manifest = path.join(resolved, "package.json");
  if (!fs.existsSync(git) || !fs.existsSync(manifest)) return { checkout: false, message: "" };
  try {
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8"));
    if (parsed.name !== "friday") return { checkout: false, message: "" };
  } catch {
    return { checkout: false, message: "" };
  }
  return {
    checkout: true,
    message:
      "FRIDAY's source code, the installed app and your data are together in this folder. An update replaces only FRIDAY's own files; yours are not changed and not deleted.",
  };
}

/**
 * Write a file ONLY when its content really differs.
 *
 * Several parts of FRIDAY republish the same derived data (the companion
 * feature registry above all) whenever anything upstream notifies. Rewriting
 * an identical file still changes its mtime, which wakes the workspace watcher
 * and shows the owner a "config reloaded" toast for a change that never
 * happened. Returns true only when a real write took place.
 */
function writeIfChanged(target, body) {
  let existing = null;
  try {
    existing = fs.readFileSync(target, "utf8");
  } catch {
    existing = null;
  }
  if (existing === body) return false;
  fs.writeFileSync(target, body, "utf8");
  return true;
}

const PLACEHOLDERS = new Set([".gitkeep", ".keep", "desktop.ini"]);

/** True when the tree holds only folders and placeholder files, or a link anywhere (which is never walked). */
function holdsNoRealFile(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) return false;
    if (entry.isDirectory()) {
      if (!holdsNoRealFile(full)) return false;
    } else if (!PLACEHOLDERS.has(entry.name)) return false;
  }
  return true;
}

/** Removes a tree that holds only empty folders and placeholders (checked by holdsNoRealFile just before). */
function removeEmptySkeleton(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) removeEmptySkeleton(full);
    else fs.unlinkSync(full);
  }
  fs.rmdirSync(dir);
}

/**
 * FRIDAY Test update safety net. The installer sets <root>/profiles/test aside as profiles/.test-keep-<tick> before
 * the old uninstaller runs and renames it back afterwards; an interrupted update can leave it aside. At boot of the
 * test profile only, the newest set-aside folder goes back when profiles/test is missing or holds no real file (an empty folder skeleton counts as none).
 * Data in profiles/test is never merged, older copies are never touched, nothing is deleted recursively.
 */
function restoreTestProfile(rootDir, options = {}) {
  const result = { restored: false, kept: false, left: 0 };
  const env = options.env || process.env;
  const log = typeof options.log === "function" ? options.log : () => {};
  try {
    if ((options.profile || profileName) !== "test") return result;
    if (env.FRIDAY_READINESS || env.FRIDAY_BOOT_SELFTEST) return result;
    if (!rootDir) return result;
    const profiles = path.join(String(rootDir), "profiles");
    const keeps = fs
      .readdirSync(profiles, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith(".test-keep-"))
      .map((e) => ({ name: e.name, time: fs.statSync(path.join(profiles, e.name)).mtimeMs }))
      .sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : -1));
    if (!keeps.length) return result;
    result.left = keeps.length;
    const target = path.join(profiles, "test");
    let exists = false;
    let empty = true;
    try {
      fs.readdirSync(target);
      exists = true;
      // The empty folder skeleton that ensureStructure creates (and placeholder files) is no data.
      empty = holdsNoRealFile(target);
    } catch {
      exists = false;
    }
    if (exists && !empty) {
      result.kept = true;
      log(
        `test profile: a set-aside copy (${keeps[0].name}) exists next to profiles/test; left as it is`,
      );
      return result;
    }
    if (exists) removeEmptySkeleton(target);
    fs.renameSync(path.join(profiles, keeps[0].name), target);
    result.restored = true;
    result.left = keeps.length - 1;
    log(`test profile: restored ${keeps[0].name} to profiles/test`);
  } catch (error) {
    log(`test profile restore skipped: ${error?.message || error}`);
  }
  return result;
}

module.exports = {
  restoreTestProfile,
  findEntry,
  DIRS,
  NAMES,
  setRoot,
  setFallbackRoot,
  root,
  hasRoot,
  base,
  setProfile,
  profile,
  SHARED_NAMES,
  isSharedName,
  layoutBase,
  rootEnv,
  dir,
  ensureDir,
  file,
  ensureStructure,
  madeFolders,
  folderGuide,
  writeIfChanged,
  checkoutGuard,
  isFridayCheckout,
  workspaceRegistryAttempts,
  workspaceFromOutput,
  readRegistryWorkspace,
  readSetupPending,
  clearSetupPending,
  parseSetupPending,
  setupPendingKey,
  isGarbledPath,
  programDir,
  isProgramPath,
  ownRoot,
  programPointerRoot,
  sameFolder,
  migrateLegacy,
  restoreCheckoutCollisions,
  resolveKernelSource,
  isProtectedSourceDir,
  isSourceKernel,
  isSourceFrontend,
  verifyRoot,
  describeExisting,
  describe,
  settingsFile,
  preferencesFile,
  providerKeysFile,
  screenVisionFile,
  cameraFile,
  databaseFile,
  vectorsDir,
  logFile,
  discoveryCacheFile,
  stateFile,
  storageIdentityFile,
  storageIdentity,
};
