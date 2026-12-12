"use strict";
/**
 * FRIDAY - update the whole FRIDAY folder from GitHub, without the app and without a release.
 *
 *   scripts\update-root.cmd [--check] [--branch main] [--keep-local | --discard-local] [--build]
 *   npm run update:root            the same, from the FRIDAY folder
 *   npm run update:root:build      the update, then `npm run build:win`
 *
 * It fast-forwards the Git checkout of the FRIDAY folder this script sits in (or --root) to the newest commit of the repository's branch
 * (default `main`), so a fix pushed to GitHub without a release reaches the sources, the scripts and the docs. The owner
 * then builds the EXE and runs the installer over the old install. The data of the folder (chats, brain data, memory,
 * database, projects, downloads, installations, models, settings, anything Git does not track) is listed, copied to
 * `backup/update-<UTC time>/` where it is small, counted and hashed before, and checked again after. Nothing is deleted,
 * overwritten, cleaned, reset or stashed; nothing is pushed. From the CMD window no token or login is read, stored or
 * sent (Git uses the owner's own credential helper when a repository needs one). Started by the app (options.token), the
 * token the owner saved in Settings travels only in the environment of the git child (never argv, a file, .git/config or
 * the remote URL) and never from GITHUB_TOKEN or a gh login.
 *
 * Exit codes: 0 done or already current, 1 failed before any change, 2 refused (folder, remote, branch, local change),
 * 3 histories diverged, 4 the update would overwrite one of your files, 5 a protected file changed and was restored.
 *
 * Steps (`update N/8`): 1 check the folder, 2 map your data, 3 fetch and compare, 4 local changes and collisions,
 * 5 snapshot, 6 apply, 7 dependencies, 8 verify your data.
 *
 * Dependency-free apart from scripts/console-table.cjs, scripts/identity.cjs and scripts/net-env.cjs. Exported for tests.
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");

const identity = require("./identity.cjs");
const table = require("./console-table.cjs");
const winSpawn = require("./win-spawn.cjs");
/**
 * A module of electron/: beside this file in a checkout, and inside app.asar when this file runs from resources/scripts
 * of an installed app (the app loads this engine in a worker; Windows packaging is unverified).
 */
function electronModule(name) {
  try {
    return require(`../electron/${name}`);
  } catch (first) {
    if (!process.resourcesPath) throw first;
    return require(path.join(process.resourcesPath, "app.asar", "electron", name));
  }
}
const updateRecord = electronModule("update-record.cjs");
const updateGit = require("./update-git.cjs");

const TOTAL_STEPS = 8;
const EXIT = Object.freeze({
  OK: 0,
  FAILED: 1,
  REFUSED: 2,
  DIVERGED: 3,
  COLLISION: 4,
  DATA_CHANGED: 5,
  CANCELLED: 6,
});
/** A file at most this big is hashed; a file at most COPY_CAP_BYTES big in a copied area is copied into the snapshot. */
/** A fetch that hangs (dead proxy, sleeping network) ends after this long; nothing has changed by then. */
const FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const HASH_CAP_BYTES = 8 * 1024 * 1024;
const COPY_CAP_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;
const SNAPSHOT_PREFIX = "backup/update-";
/** How many finished snapshots stay after a successful run (the newest ones). */
const SNAPSHOT_KEEP = 3;
/** `backup/update-YYYYMMDDTHHMMSSZ-99/files/`: how much deeper a file sits inside a snapshot than in the folder. */
const SNAPSHOT_PATH_EXTRA = 42;
const SNAPSHOT_NAME = /^update-\d{8}T\d{6}Z(-\d+)?$/;
const REPORTED_MARK = "reported-unfinished.txt";

/**
 * Every place under the FRIDAY folder that holds the owner's data, by the folder contract
 * (electron/friday-contract.cjs, docs/FRIDAY_STORAGE_CONTRACT.md). A file counts as the owner's only when Git does not
 * track it (tracked files are source and are what the update replaces); `copy` areas are small and are copied into the
 * snapshot, the others (models, downloads, installations, caches, logs) are counted and verified but never copied.
 */
const PROTECTED_AREAS = Object.freeze([
  { name: "conversations", copy: true, paths: ["conversations"] },
  { name: "brain-data", copy: true, paths: ["brain-data"] },
  { name: "memory", copy: true, paths: ["memory"] },
  { name: "database", copy: true, paths: ["database"] },
  { name: "projects", copy: true, paths: ["projects", "workspace", "sandbox"] },
  {
    name: "preferences",
    copy: true,
    paths: ["preferences", "state", "tasks", "knowledge", "library", "data"],
  },
  { name: "settings", copy: true, paths: ["config"], rootFiles: /^\.env(\..*)?$/i },
  {
    name: "capabilities",
    copy: true,
    paths: [
      "agents/installed",
      "agents/custom",
      "plugins/installed",
      "plugins/disabled",
      "skills/custom",
      "skills/installed",
      "modules/custom",
      "modules/ai",
      "workflows/saved",
      "tools/custom",
    ],
  },
  // The shared update record (electron/update-record.cjs). Its lock is the update's own heartbeat file, not data.
  {
    name: "update-state",
    copy: true,
    paths: [
      "system/update-record.json",
      "system/update-record.json.bak",
      "system/update-archive.json",
      "system/update-archive.json.bak",
    ],
  },
  { name: "downloads", copy: false, paths: ["downloads", "temporary/downloads", "updates"] },
  {
    name: "installations",
    copy: false,
    paths: [
      "installer/installers",
      "installer/logs",
      "installer/manifests",
      "App",
      "profiles",
      "runtime",
      "engines",
      "inventory.json",
      "integrity.json",
    ],
  },
  { name: "models", copy: false, paths: ["models"] },
  { name: "caches", copy: false, paths: ["cache", ".cache", "temporary", "voices", "training"] },
  { name: "logs", copy: false, paths: ["logs", "debug", "backup", "backups"] },
]);
const UNTRACKED_AREA = "untracked";

const SKIP_DIRS = new Set(["node_modules", ".git"]);

const posix = (p) => String(p).split(path.sep).join("/").replace(/\\/g, "/");

/** `https://github.com/o/r.git`, `git@github.com:o/r`, `ssh://git@github.com/o/r/` -> `github.com/o/r` (lower case). */
function normalizeRemote(url) {
  let text = String(url || "").trim();
  text = text.replace(/^[a-z+]+:\/\//i, "").replace(/^[^@/]+@/, "");
  text = text.replace(/^([^/:]+):(?!\/)/, "$1/");
  return text
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** Secrets of this process (the saved token and its encodings): they never reach the screen, a log or an event. */
const SECRETS = new Set();
function registerSecret(token) {
  const value = String(token || "");
  if (value.length < 8) return;
  SECRETS.add(value);
  SECRETS.add(Buffer.from(`x-access-token:${value}`).toString("base64"));
}

/** Credentials inside a URL (`https://name:secret@host`), an Authorization header and a registered token never reach the screen. */
const scrub = (text) => {
  let out = String(text || "")
    .replace(/(\/\/)[^/@\s]+@/g, "$1")
    .replace(/(authorization:\s*(?:basic|bearer)\s+)\S+/gi, "$1***");
  for (const secret of SECRETS) out = out.split(secret).join("***");
  return out;
};

/**
 * The environment that lets git read a PRIVATE github.com repository with the token the owner saved in Settings. It
 * is an environment (GIT_CONFIG_COUNT/KEY/VALUE, git 2.31+), not an argument or a file: nothing lands in .git/config
 * or the process list, the header is URL-scoped to https://github.com/ (no other host sees it), and the credential
 * helper is emptied so no helper, gh login or GITHUB_TOKEN is consulted. No token: an empty object (public repository).
 */
function gitAuthEnv(token, baseEnv = process.env) {
  const value = String(token || "").trim();
  if (!value) return {};
  const basic = Buffer.from(`x-access-token:${value}`).toString("base64");
  // Appended after any git settings the environment already carries (they are inherited, never replaced).
  const at = Math.max(0, Number.parseInt(baseEnv.GIT_CONFIG_COUNT ?? "0", 10) || 0);
  return {
    GIT_CONFIG_COUNT: String(at + 2),
    [`GIT_CONFIG_KEY_${at}`]: "http.https://github.com/.extraheader",
    [`GIT_CONFIG_VALUE_${at}`]: `Authorization: Basic ${basic}`,
    [`GIT_CONFIG_KEY_${at + 1}`]: "credential.helper",
    [`GIT_CONFIG_VALUE_${at + 1}`]: "",
  };
}

/** [major, minor] of `git version 2.43.0.windows.1`, or null. */
function gitVersionOf(text) {
  const hit = /(\d+)\.(\d+)/.exec(String(text || ""));
  return hit ? [Number(hit[1]), Number(hit[2])] : null;
}
const gitSupportsConfigEnv = (text) => {
  const v = gitVersionOf(text);
  return Boolean(v) && (v[0] > 2 || (v[0] === 2 && v[1] >= 31));
};

function runGit(root, args, { env = {}, input, timeout, raw = false } = {}) {
  const result = spawnSync(
    "git",
    ["-c", "core.longpaths=true", "-c", "core.quotepath=off", ...args],
    {
      cwd: root,
      encoding: raw ? "buffer" : "utf8",
      windowsHide: true,
      input,
      timeout,
      maxBuffer: 512 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...env },
    },
  );
  return {
    status: result.error ? -1 : (result.status ?? -1),
    stdout: result.stdout || (raw ? Buffer.alloc(0) : ""),
    stderr: scrub(
      (result.stderr && String(result.stderr)) ||
        (result.error ? String(result.error.message) : ""),
    ),
    missing: Boolean(result.error && result.error.code === "ENOENT"),
  };
}

/**
 * runGit for the one call that can take minutes (the fetch), without blocking this process: the update lock's heartbeat
 * keeps ticking meanwhile, so a slow connection never lets another update take the lock over. Same result shape.
 */
function runGitAsync(root, args, { timeout, env = {}, onLine, abort } = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let failure = null;
    let timer = null;
    let child;
    try {
      child = spawn("git", ["-c", "core.longpaths=true", "-c", "core.quotepath=off", ...args], {
        cwd: root,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...env },
      });
    } catch (error) {
      return resolve({
        status: -1,
        stdout: "",
        stderr: scrub(error && error.message),
        missing: false,
      });
    }
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      // git --progress writes "Receiving objects:  42% (...)" with carriage returns: the last one is the live figure.
      if (onLine)
        for (const line of String(chunk).split(/[\r\n]+/)) if (line.trim()) onLine(scrub(line));
      if (abort && abort()) child.kill();
    });
    child.on("error", (error) => (failure = error));
    if (timeout) {
      timer = setTimeout(() => {
        failure = failure || new Error("git timed out");
        child.kill();
      }, timeout);
    }
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        status: failure ? -1 : (code ?? -1),
        stdout,
        stderr: scrub(stderr || (failure ? String(failure.message) : "")),
        missing: Boolean(failure && failure.code === "ENOENT"),
      });
    });
  });
}

const splitZ = (text) =>
  String(text || "")
    .split("\0")
    .filter(Boolean);

/** One file (not a folder) inside `rel`, or every file under it; links are listed, never followed. */
function walk(root, rel, add) {
  const abs = path.join(root, ...rel.split("/"));
  let stat;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return add(rel, 0);
  if (stat.isFile()) return add(rel, stat.size);
  if (!stat.isDirectory()) return;
  let entries = [];
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const child = `${rel}/${entry.name}`;
    if (child.startsWith(SNAPSHOT_PREFIX)) continue;
    if (entry.isDirectory()) walk(root, child, add);
    else if (entry.isSymbolicLink()) add(child, 0);
    else if (entry.isFile()) {
      let size = 0;
      try {
        size = fs.statSync(path.join(root, ...child.split("/"))).size;
      } catch {
        size = 0;
      }
      add(child, size);
    }
  }
}

const hashFile = (abs) => crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");

/**
 * The owner's files under `root`: `{ areas: { name: { copy, files: Map<rel, {size, sha256?}>, bytes } } }`. Tracked files
 * are source and are left out; so is the update's own snapshot folder.
 */
function inventory(root, { tracked, untracked = [], exclude = [] }) {
  const areas = {};
  const seen = new Set();
  const take = (area, rel, size) => {
    if (tracked.has(rel) || seen.has(rel)) return;
    if (rel.startsWith(SNAPSHOT_PREFIX) || rel.startsWith(".git/")) return;
    if (exclude.some((x) => rel === x || rel.startsWith(`${x}/`))) return;
    seen.add(rel);
    const entry = (areas[area.name] ||= { copy: area.copy, files: new Map(), bytes: 0 });
    const record = { size };
    if (size <= HASH_CAP_BYTES && size > 0) {
      try {
        record.sha256 = hashFile(path.join(root, ...rel.split("/")));
      } catch {
        /* unreadable: the size still counts */
      }
    }
    entry.files.set(rel, record);
    entry.bytes += size;
  };
  for (const area of PROTECTED_AREAS) {
    areas[area.name] ||= { copy: area.copy, files: new Map(), bytes: 0 };
    for (const p of area.paths) walk(root, p, (rel, size) => take(area, rel, size));
    if (area.rootFiles) {
      let names = [];
      try {
        names = fs.readdirSync(root);
      } catch {
        names = [];
      }
      for (const name of names) {
        if (area.rootFiles.test(name)) walk(root, name, (rel, size) => take(area, rel, size));
      }
    }
  }
  const other = { name: UNTRACKED_AREA, copy: true };
  areas[UNTRACKED_AREA] ||= { copy: true, files: new Map(), bytes: 0 };
  for (const item of untracked) {
    const rel = item.replace(/\/+$/, "");
    walk(root, rel, (file, size) => take(other, file, size));
  }
  return { areas };
}

/**
 * Copies the small areas of the owner's data into `filesDir` (budgeted) and records every file on `manifest`
 * (areas, files). Shared by the Git route and the archive route.
 */
function copyAreas(root, before, filesDir, manifest) {
  let copiedFiles = 0;
  let copiedBytes = 0;
  for (const [area, entry] of Object.entries(before.areas)) {
    manifest.areas[area] = { files: entry.files.size, bytes: entry.bytes, copied: entry.copy };
    for (const [rel, record] of entry.files) {
      if (!entry.copy) continue;
      const item = {
        path: rel,
        area,
        size: record.size,
        sha256: record.sha256 || null,
        copied: false,
      };
      if (record.size <= COPY_CAP_BYTES && copiedBytes + record.size <= SNAPSHOT_BUDGET_BYTES) {
        try {
          const dest = path.join(filesDir, ...rel.split("/"));
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(path.join(root, ...rel.split("/")), dest);
          item.copied = true;
          copiedFiles += 1;
          copiedBytes += record.size;
        } catch {
          item.copied = false;
        }
      }
      manifest.files.push(item);
    }
  }
  return { copiedFiles, copiedBytes };
}

const countsOf = (inv) =>
  Object.fromEntries(Object.entries(inv.areas).map(([name, a]) => [name, a.files.size]));

/** The names an updating commit changes between two trees (no rename detection: a rename is a delete plus an add). */
function changedNames(root, from, to) {
  const out = runGit(root, ["diff", "--name-only", "--no-renames", "-z", from, to]);
  return out.status === 0 ? splitZ(out.stdout) : null;
}

/** What each updating file does: [{ path, state: "added" | "modified" | "removed" }] (no rename detection). */
function changedStatus(root, from, to, limit = 500) {
  const out = runGit(root, ["diff", "--name-status", "--no-renames", "-z", from, to]);
  if (out.status !== 0) return [];
  const parts = splitZ(out.stdout);
  const rows = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i][0];
    rows.push({
      path: parts[i + 1],
      state: code === "A" ? "added" : code === "D" ? "removed" : "modified",
    });
  }
  return rows.slice(0, limit);
}

/** True when `rel` (or a folder-turned-file on its way) already exists on disk, whatever Git thinks of it. */
function occupies(root, rel) {
  const parts = rel.split("/");
  for (let i = 1; i <= parts.length; i += 1) {
    let stat;
    try {
      stat = fs.lstatSync(path.join(root, ...parts.slice(0, i)));
    } catch {
      return false;
    }
    if (i === parts.length) return true;
    if (!stat.isDirectory()) return true;
  }
  return false;
}

/** Earlier snapshots that never reached the end of a run (killed, power cut) and were not reported before. */
function unfinishedSnapshots(root) {
  const base = path.join(root, "backup");
  let entries = [];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SNAPSHOT_NAME.test(entry.name)) continue;
    const dir = path.join(base, entry.name);
    if (fs.existsSync(path.join(dir, REPORTED_MARK))) continue;
    const manifest = readJson(path.join(dir, "manifest.json"));
    if (manifest && manifest.finished === true) continue;
    found.push(`backup/${entry.name}`);
  }
  return found.sort();
}

/** Marks a snapshot as ended with `code`; after a clean end it also marks the earlier unfinished ones as reported. */
function closeSnapshot(dir, code, earlier, root, info = {}) {
  try {
    const file = path.join(dir, "manifest.json");
    const manifest = readJson(file);
    if (!manifest) return;
    manifest.finished = true;
    manifest.exitCode = code;
    if (info.phase) manifest.phase = info.phase;
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    if (code !== EXIT.OK) return;
    for (const name of earlier) {
      fs.writeFileSync(
        path.join(root, ...name.split("/"), REPORTED_MARK),
        "A later update ran to its end and reported this snapshot. Nothing in it was deleted.\n",
      );
    }
  } catch {
    /* the snapshot itself is already safe on disk */
  }
}

/**
 * "Source" is what the last commit holds; everything else (untracked, ignored, or only staged) is the owner's.
 * `untracked` lists what Git can name outside the commit; ignored files are found through the protected folders.
 */
function sourceAndData(git) {
  const tracked = new Set(splitZ(git(["ls-tree", "-r", "--name-only", "-z", "HEAD"]).stdout));
  const staged = splitZ(git(["ls-files", "-z"]).stdout).filter((name) => !tracked.has(name));
  const untracked = [
    ...splitZ(git(["ls-files", "-z", "-o", "--exclude-standard"]).stdout),
    ...staged,
  ].filter(
    (name) => !name.startsWith(SNAPSHOT_PREFIX) && !updateRecord.STATE_FILE_PATTERN.test(name),
  );
  return { tracked, untracked };
}

function defaultDeps() {
  return {
    out: (text) => process.stdout.write(`${text}\n`),
    now: () => new Date(),
    isRunning: (root) => appIsRunning(root),
    runNpm: (args, cwd, onLine) => runNpm(args, cwd, onLine),
    longPath: (input) => electronModule("windows-path-limit.cjs").longPathProblem(input),
    width: () => table.lineWidth(process.env, process.stdout),
  };
}

/** Warn-only check: FRIDAY.exe in the process list (Windows). Nothing is ever stopped. */
function appIsRunning() {
  if (process.platform !== "win32") return false;
  const out = spawnSync(
    "tasklist",
    ["/FI", `IMAGENAME eq ${identity.EXECUTABLE}`, "/FO", "CSV", "/NH"],
    {
      encoding: "utf8",
      windowsHide: true,
    },
  );
  return Boolean(
    out.stdout && out.stdout.toLowerCase().includes(identity.EXECUTABLE.toLowerCase()),
  );
}

/** Async so the update lock's heartbeat keeps ticking during a long `npm ci` or build. npm runs through win-spawn (no shell, no .cmd). */
function runNpm(args, cwd, onLine) {
  return new Promise((resolve) => {
    try {
      // With a listener the output is captured line by line (the app's panel shows it live); from CMD it stays inherited.
      const child = winSpawn.spawnChild("npm", args, {
        cwd,
        stdio: onLine ? ["ignore", "pipe", "pipe"] : "inherit",
      });
      if (onLine) {
        for (const stream of [child.stdout, child.stderr]) {
          stream?.on("data", (chunk) => {
            for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) onLine(scrub(line));
          });
        }
      }
      child.on("error", () => resolve(1));
      child.on("close", (code) => resolve(code ?? 1));
    } catch {
      resolve(1);
    }
  });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The four-part public version the build names its installer by. */
function publicVersion(root) {
  const v = readJson(path.join(root, "config", "friday-version.json"));
  if (v && Number.isInteger(v.major)) {
    const parts = [v.major, v.minor, v.patch];
    if (v.fourPart && Number.isInteger(v.revision)) parts.push(v.revision);
    return parts.join(".");
  }
  const pkg = readJson(path.join(root, "package.json"));
  return String(pkg?.version || "");
}

const stamp = (date) =>
  date
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/[-:]/g, "");

const STATE_ROWS = [
  { key: "state", title: "State", cut: "never" },
  { key: "what", title: "What", cut: "never" },
  { key: "detail", title: "Detail", wrap: true, flex: 1 },
];

/**
 * The update. `options`: { root, branch, remote, check, keepLocal, discardLocal, build }.
 * Resolves `{ code, rows, snapshot }` and prints through `deps.out`.
 */
async function runUpdate(options, depsIn, ctl) {
  const deps = { ...defaultDeps(), ...depsIn };
  const root = path.resolve(options.root || process.cwd());
  const branch = options.branch || "main";
  const expected = options.remote || identity.REPOSITORY;
  registerSecret(options.token);
  const authEnv = gitAuthEnv(options.token);
  // Every event the app's panel shows live: steps, rows as they are decided, fetch progress, the final result.
  const emit = (event) => {
    try {
      if (typeof options.onEvent === "function") options.onEvent({ at: Date.now(), ...event });
    } catch {
      /* a listener that throws never stops an update */
    }
  };
  const rows = [];
  const pushRow = rows.push.bind(rows);
  rows.push = (...items) => {
    for (const row of items) emit({ type: "row", row });
    return pushRow(...items);
  };
  const say = (text) =>
    String(text)
      .split("\n")
      .forEach((line, at) =>
        deps.out(table.say(line, { width: deps.width(), prefix: at === 0 ? table.PREFIX : "" })),
      );
  // Each step also refreshes the lock's heartbeat: the copying and comparing between two steps are synchronous.
  const step = (n, text) => {
    if (ctl && ctl.lock) ctl.lock.touch();
    emit({ type: "step", step: n, steps: TOTAL_STEPS, text });
    say(`update ${n}/${TOTAL_STEPS}  ${text}`);
  };
  const info = (ctl.info ||= {});
  const cancelled = () =>
    typeof options.isCancelled === "function" && Boolean(options.isCancelled());
  const finish = (code, message) => {
    if (snapshot) closeSnapshot(snapshot, code, interrupted, root, info);
    if (message) say(message);
    if (rows.length) {
      deps.out(table.renderTable(rows, STATE_ROWS, { width: deps.width(), unicode: false }));
    }
    // A plain copy: `rows` carries an own push() hook for the live events, which cannot cross to the app's worker thread.
    return { code, rows: [...rows], snapshot, message: message || "", ...info };
  };
  let snapshot = "";
  let interrupted = [];
  /**
   * A refusal after the snapshot was taken but before anything in the folder changed: your edited files go back exactly
   * as they were (from the saved copies) and the snapshot nobody needs is removed, so a refused run leaves nothing behind.
   */
  const refuseAndClean = (message) => {
    for (const rel of info.overlap || []) {
      try {
        const mine = path.join(snapshot, "local-files", ...rel.split("/"));
        const work = path.join(root, ...rel.split("/"));
        if (fs.existsSync(mine)) fs.copyFileSync(mine, work);
      } catch {
        /* the patch in the snapshot still holds it */
      }
    }
    // With edits of yours involved the snapshot (and its patch) stays; with none it holds nothing worth keeping.
    const holdsYourEdits = (info.localChanged || []).length > 0;
    if (snapshot && !holdsYourEdits) {
      snapshots().removeTree(root, snapshot);
      snapshot = "";
      return finish(EXIT.REFUSED, `${message} Nothing was changed.`);
    }
    return finish(
      EXIT.REFUSED,
      `${message} Your edits are back as they were; a copy is in ${snapshot ? posix(path.relative(root, snapshot)) : "the snapshot"}.`,
    );
  };
  /** The owner pressed Cancel: honoured until the sources start to change (the merge is the last, atomic step). */
  const stopIfCancelled = () => {
    if (!cancelled()) return null;
    if (snapshot && !(info.localChanged || []).length) {
      snapshots().removeTree(root, snapshot);
      snapshot = "";
    }
    return finish(EXIT.CANCELLED, "Cancelled before anything changed. Nothing was changed.");
  };
  const git = (args, extra) => runGit(root, args, { env: authEnv, ...extra });

  /**
   * Step 7, shared by the Git route and the archive route (scripts/update-root-archive.cjs): `npm ci` when the package
   * files changed, the Python requirements noted, the shared record refreshed. Resolves the line logger the build reuses.
   */
  const stepDependencies = async (pendingSetup) => {
    step(7, "Checking dependencies");
    const npmChanged = pendingSetup.includes("npm ci");
    const pythonChanged = pendingSetup.includes("npm run setup:python");
    const tail = [];
    const logFile = path.join(snapshot, "dependencies.log");
    const onLine = options.onEvent
      ? (line) => {
          tail.push(line);
          if (tail.length > 20) tail.shift();
          try {
            fs.appendFileSync(logFile, `${line}\n`);
          } catch {
            /* the panel still has the tail */
          }
          emit({ type: "log", line, scope: "npm" });
          if (ctl.lock) ctl.lock.touch();
        }
      : undefined;
    if (npmChanged) {
      const code = options.skipDependencies ? 0 : await deps.runNpm(["ci"], root, onLine);
      rows.push({
        state: code === 0 ? "DONE" : "NOTICE",
        what: "npm packages",
        detail:
          code === 0
            ? "installed from the lockfile (npm ci)"
            : `sources updated, packages not installed: npm ci ended with ${code}${tail.length ? ` (${tail[tail.length - 1].slice(0, 120)})` : ""}; run npm run setup, then build again`,
      });
      if (code !== 0) info.dependencyFailed = { command: "npm ci", code, tail: tail.slice(-20) };
      else ctl.pendingSetup = ctl.pendingSetup.filter((c) => c !== "npm ci");
    } else {
      rows.push({ state: "KEPT", what: "npm packages", detail: "package files did not change" });
    }
    rows.push({
      state: pythonChanged ? "NOTICE" : "KEPT",
      what: "python packages",
      detail: pythonChanged
        ? "the requirements changed; run npm run setup:python (the build gate runs Doctor once)"
        : "requirements did not change",
    });
    // What is still to do is on the shared record, so a stale build says why until a build or a retry clears it.
    ctl.record({ again: true });
    info.pendingSetup = ctl.pendingSetup;
    return onLine;
  };
  /**
   * Step 8 and the closing, shared by both routes. `measure()` returns the owner's inventory as it is now; a file that is
   * missing or truncated against the snapshot is put back, a live write is kept. Then the next-step rows and, with
   * --build, `npm run build:win`.
   */
  const stepVerify = async ({
    measure,
    before,
    beforeCounts,
    manifest,
    filesDir,
    protectedCount,
    onLine,
  }) => {
    step(8, "Verifying your data");
    const after = measure();
    // Only a file that is MISSING or TRUNCATED is a violation, and only then is it put back from the snapshot. A file that
    // exists with other content was written meanwhile (the app keeps writing chats and memory while this runs, and npm takes
    // minutes): the newer content is the live one, and putting the older snapshot copy back would destroy it.
    const bad = [];
    const restored = [];
    const liveChanged = [];
    for (const item of manifest.files) {
      const now = after.areas[item.area]?.files.get(item.path);
      const missing = !now;
      const truncated = Boolean(now) && item.size > 0 && now.size === 0;
      if (!missing && !truncated) {
        const same = now.size === item.size && (item.sha256 ? now.sha256 === item.sha256 : true);
        if (!same) liveChanged.push(item.path);
        continue;
      }
      bad.push(item.path);
      if (item.copied) {
        try {
          const dest = path.join(root, ...item.path.split("/"));
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const from = path.join(filesDir, ...item.path.split("/"));
          try {
            fs.copyFileSync(from, dest);
          } catch {
            fs.chmodSync(dest, 0o666); // a read-only file that changed is put back too
            fs.copyFileSync(from, dest);
          }
          restored.push(item.path);
        } catch {
          /* reported below */
        }
      }
    }
    info.liveChanged = liveChanged;
    const afterCounts = countsOf(after);
    const drift = Object.keys(beforeCounts).filter(
      (a) => !before.areas[a].copy && afterCounts[a] !== beforeCounts[a],
    );
    if (bad.length) {
      rows.push({
        state: "FAILED",
        what: "your data",
        detail: `${bad.length} file(s) differed: ${bad.slice(0, 6).join(", ")}; ${restored.length} restored from the snapshot`,
      });
      return finish(
        EXIT.DATA_CHANGED,
        "A protected file changed during the update and was put back from the snapshot where it could be. Check the names below.",
      );
    }
    info.dataCounts = beforeCounts;
    info.dataFiles = protectedCount;
    info.dataPlaces = Object.values(beforeCounts).filter(Boolean).length;
    const summary = Object.entries(beforeCounts)
      .filter(([, n]) => n > 0)
      .map(([a, n]) => `${n} in ${a}`)
      .join(", ");
    rows.push({
      state: "KEPT",
      what: "your data",
      detail: `${summary || "no files yet"} unchanged (snapshot in ${posix(path.relative(root, snapshot))})`,
    });
    if (liveChanged.length) {
      rows.push({
        state: "NOTICE",
        what: "live writes",
        detail: `${table.countText(liveChanged.length, "file")} changed while the update ran (FRIDAY keeps writing chats and memory); the newer content was kept: ${liveChanged.slice(0, 4).join(", ")}`,
      });
    }
    if (drift.length) {
      rows.push({
        state: "NOTICE",
        what: "live stores",
        detail: `${drift.join(", ")} changed while this ran (the app or a download is writing); nothing here was touched by the update`,
      });
    }

    const exe = `release\\FRIDAY-Setup-${publicVersion(root)}.exe`;
    rows.push({
      state: "DONE",
      what: "next",
      detail: options.build ? "building now with npm run build:win" : "npm run build:win",
    });
    rows.push({
      state: "DONE",
      what: "then",
      detail: `run ${exe} over your old install, in the same FRIDAY folder (your data stays)`,
    });
    // An installed FRIDAY that is older than this folder is said once; the build that follows makes it current.
    const older = options.build ? "" : updateRecord.staleLine({ root });
    const result = finish(EXIT.OK, older ? `Update finished. ${older}.` : "Update finished.");
    if (options.build) {
      ctl.record();
      say("Starting the build (npm run build:win).");
      const code = await deps.runNpm(["run", "build:win"], root, onLine);
      return { ...result, code: code === 0 ? EXIT.OK : code };
    }
    return result;
  };

  // 1. The folder.
  step(1, `Checking ${root}`);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return finish(EXIT.REFUSED, `${root} is not a folder, so nothing was changed.`);
  }
  if (!fs.existsSync(path.join(root, ".git"))) {
    // A downloaded copy (no .git): no Git is needed. The archive route (scripts/update-root-archive.cjs) updates it.
    say(
      `This folder has no .git, so it is a downloaded copy, not a Git checkout. It is updated from a source archive of ${branch}; your data, downloads and installations stay.`,
    );
    return require("./update-root-archive.cjs").run({
      options,
      deps,
      root,
      branch,
      say,
      step,
      rows,
      finish,
      info,
      ctl,
      emit,
      stepDependencies,
      stepVerify,
      setSnapshot: (dir, earlier) => {
        snapshot = dir;
        interrupted = earlier || [];
      },
    });
  }
  if (options.zip && fs.existsSync(path.join(root, ".git"))) {
    return finish(
      EXIT.REFUSED,
      "This folder is a Git checkout, so it is updated with Git, not from a zip. Run npm run update:root without --zip. Nothing was changed.",
    );
  }
  const version = git(["--version"]);
  if (version.missing) {
    return finish(
      EXIT.REFUSED,
      "Git is not installed. Install it with: winget install --id Git.Git -e   then open a new CMD window and run this again.",
    );
  }
  if (options.token && !gitSupportsConfigEnv(version.stdout)) {
    return finish(
      EXIT.REFUSED,
      `This Git (${version.stdout.trim()}) is older than 2.31, which the saved token needs to reach a private repository. Update Git (winget upgrade --id Git.Git), then try again. Nothing was changed.`,
    );
  }
  if (git(["check-ref-format", "--branch", branch]).status !== 0) {
    return finish(EXIT.REFUSED, `${branch} is not a branch name. Nothing was changed.`);
  }
  const origin = git(["remote", "get-url", "origin"]);
  if (origin.status !== 0) {
    if (DUBIOUS.test(origin.stderr)) {
      info.needsTrust = true;
      return finish(EXIT.REFUSED, dubiousAdvice(root, options.fromApp));
    }
    // Only git's "no such remote" (exit 2) means there is none; any other failure is reported as git says it.
    if (origin.status === 2 || /No such remote/i.test(origin.stderr)) {
      return finish(
        EXIT.REFUSED,
        "This checkout has no remote named origin, so nothing was changed.",
      );
    }
    return finish(
      EXIT.REFUSED,
      `Git could not read this folder's remote, so nothing was changed. Git says: ${origin.stderr.trim().split(/\r?\n/).slice(0, 3).join(" | ") || "no message"}.`,
    );
  }
  info.remote = normalizeRemote(origin.stdout);
  if (normalizeRemote(origin.stdout) !== normalizeRemote(expected)) {
    info.remoteMismatch = { origin: scrub(origin.stdout.trim()), expected };
    return finish(
      EXIT.REFUSED,
      `origin is ${scrub(origin.stdout.trim())}, not ${expected}. Nothing was changed. Use --remote <url> only when this fork is the one you mean.`,
    );
  }
  const gitDirOut = git(["rev-parse", "--absolute-git-dir"]);
  const gitDir = gitDirOut.status === 0 ? gitDirOut.stdout.trim() : path.join(root, ".git");
  const busy = [
    "rebase-merge",
    "rebase-apply",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
  ].find((n) => fs.existsSync(path.join(gitDir, n)));
  if (busy) {
    return finish(
      EXIT.REFUSED,
      `A ${busy.replace(/_HEAD$/, "").replace(/-/g, " ")} is still in progress in this folder. Finish it or abort it with git, then run this again. Nothing was changed.`,
    );
  }
  if (fs.existsSync(path.join(gitDir, "index.lock"))) {
    return finish(
      EXIT.REFUSED,
      "Git is busy in this folder (.git/index.lock exists). Close any Git window or editor using it; if an earlier update was killed and nothing else runs, delete .git/index.lock and run this again. Nothing was changed.",
    );
  }
  const onBranch = git(["symbolic-ref", "-q", "--short", "HEAD"]);
  let current = onBranch.status === 0 ? onBranch.stdout.trim() : "";
  info.currentBranch = current;
  info.detached = !current;
  if (current !== branch && options.switchBranch && !options.check) {
    // Switching is only done on request, only without tracked changes, and with git itself (never reset or checkout -f).
    const dirty = splitZ(git(["diff", "--name-only", "-z", "HEAD"]).stdout);
    if (dirty.length) {
      return finish(
        EXIT.REFUSED,
        `You changed tracked files (${dirty.slice(0, 4).join(", ")}), so FRIDAY did not switch to ${branch}. Nothing was changed.`,
      );
    }
    const switched = git(["switch", branch]);
    if (switched.status !== 0) {
      return finish(
        EXIT.REFUSED,
        `Git could not switch to ${branch} (${switched.stderr.trim().split(/\r?\n/)[0] || "no message"}). Nothing was changed.`,
      );
    }
    rows.push({ state: "DONE", what: "branch", detail: `switched to ${branch}` });
    current = branch;
    info.currentBranch = branch;
    info.detached = false;
  }
  if (current !== branch) {
    return finish(
      EXIT.REFUSED,
      `This folder is on ${current ? `branch ${current}` : "no branch (a detached commit)"}, not ${branch}. Nothing was changed. Switch with: git switch ${branch}${current ? `   (or pass --branch ${current})` : ""}.`,
    );
  }
  const headNow = git(["rev-parse", "--verify", "-q", "HEAD"]);
  if (headNow.status !== 0) {
    return finish(
      EXIT.REFUSED,
      `${branch} has no commit in this folder yet, so nothing was changed. Clone ${identity.REPOSITORY}.git into a new folder instead.`,
    );
  }
  if (deps.isRunning(root)) {
    say(
      `${identity.EXECUTABLE} is running. Close FRIDAY (tray, Quit) before the build so no file is held open. Nothing was stopped.`,
    );
    rows.push({ state: "NOTICE", what: "FRIDAY.exe", detail: "running; close it before building" });
  }
  // One update at a time on this folder, whichever way it runs (this script, the app, the assistant's own change). A check
  // changes nothing, so it never waits for the lock.
  if (!options.check) {
    const lock = updateRecord.acquireUpdateLock(root, "cmd");
    if (!lock.ok) return finish(EXIT.REFUSED, `${lock.message} Nothing was changed.`);
    ctl.lock = lock;
  }
  interrupted = unfinishedSnapshots(root);
  if (interrupted.length) {
    say(
      `An earlier update did not finish: ${interrupted.join(", ")}. Your data was copied there before anything changed and stays there; nothing in it was deleted. This run takes a fresh snapshot.`,
    );
    rows.push({
      state: "NOTICE",
      what: "earlier update",
      detail: `${interrupted.length} unfinished snapshot(s) kept: ${interrupted.slice(0, 3).join(", ")}`,
    });
  }

  // 2. The data map.
  step(2, "Mapping your data");
  const { tracked, untracked } = sourceAndData(git);
  const before = inventory(root, { tracked, untracked });
  const beforeCounts = countsOf(before);
  const protectedCount = Object.values(beforeCounts).reduce((a, b) => a + b, 0);
  say(
    `${table.countText(protectedCount, "file")} of yours found in ${Object.values(beforeCounts).filter(Boolean).length} places.`,
  );

  // 3. Fetch and compare.
  step(3, `Fetching ${branch} from GitHub`);
  const refspec = `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
  const fetchArgs = [
    "-c",
    "http.lowSpeedLimit=1000",
    "-c",
    "http.lowSpeedTime=60",
    "fetch",
    "--no-tags",
    "--progress",
    "origin",
    refspec,
  ];
  const adviceOptions = { app: Boolean(options.fromApp), hadToken: Boolean(options.token), root };
  const fetchOptions = {
    timeout: FETCH_TIMEOUT_MS,
    env: authEnv,
    abort: cancelled,
    onLine: (line) => {
      const hit =
        /(Receiving objects|Resolving deltas|Counting objects|Compressing objects):\s+(\d+)%/.exec(
          line,
        );
      if (hit) emit({ type: "fetch", phase: hit[1], percent: Number(hit[2]), line });
      if (ctl.lock) ctl.lock.touch();
    },
  };
  let fetched = await runGitAsync(root, fetchArgs, fetchOptions);
  // A missing branch or a missing credential does not change on a second try; a network blip may.
  if (fetched.status !== 0 && !fetchFailureAdvice(fetched.stderr, branch, adviceOptions)) {
    fetched = await runGitAsync(root, fetchArgs, fetchOptions);
  }
  if (fetched.status !== 0 && cancelled()) return stopIfCancelled();
  if (fetched.status !== 0) {
    const advice = fetchFailureAdvice(fetched.stderr, branch, adviceOptions);
    if (advice) {
      if (DUBIOUS.test(fetched.stderr)) info.needsTrust = true;
      return finish(EXIT.FAILED, advice);
    }
    const cause = fetched.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-4).join(" | ");
    return finish(
      EXIT.FAILED,
      `GitHub could not be reached, so nothing was changed. Git says: ${cause || "no message"}. Check the network, the proxy and the certificate, then run this again.`,
    );
  }
  {
    const stop = stopIfCancelled();
    if (stop) return stop;
  }
  const target = `refs/remotes/origin/${branch}`;
  const head = git(["rev-parse", "HEAD"]).stdout.trim();
  const upstream = git(["rev-parse", target]).stdout.trim();
  const short = (sha) => sha.slice(0, 8);
  info.branch = branch;
  info.from = head;
  info.to = upstream;
  if (head === upstream) {
    info.upToDate = true;
    rows.push({ state: "KEPT", what: "sources", detail: `already up to date at ${short(head)}` });
    return finish(
      EXIT.OK,
      `Already up to date. Nothing was changed.${options.build ? "" : ` ${updateRecord.staleLine({ root })}`}`.trim(),
    );
  }
  const upstreamKnown = git(["merge-base", "--is-ancestor", upstream, "HEAD"]).status === 0;
  if (upstreamKnown) {
    info.upToDate = true;
    rows.push({
      state: "KEPT",
      what: "sources",
      detail: `already contains ${short(upstream)} (your commits are ahead)`,
    });
    return finish(
      EXIT.OK,
      `Already up to date. Nothing was changed.${options.build ? "" : ` ${updateRecord.staleLine({ root })}`}`.trim(),
    );
  }
  const fastForward = git(["merge-base", "--is-ancestor", "HEAD", upstream]).status === 0;
  if (!fastForward) {
    rows.push({
      state: "NEEDS YOU",
      what: "history",
      detail: `local ${short(head)} and GitHub ${short(upstream)} diverged`,
    });
    return finish(
      EXIT.DIVERGED,
      [
        "Your commits and GitHub's both moved, so a safe fast-forward is not possible. Nothing was changed. Choose one:",
        `  1. Keep your commits on their own branch first (git branch my-work), then merge GitHub into this branch yourself (git merge origin/${branch}).`,
        `  2. Rebase your commits on top of GitHub yourself (git rebase origin/${branch}).`,
        `  3. Clone ${identity.REPOSITORY}.git into a new folder, copy conversations, brain-data, memory and database from this one into it, and use the new folder.`,
      ].join("\n"),
    );
  }
  const names = changedNames(root, "HEAD", target);
  if (!names) {
    return finish(
      EXIT.FAILED,
      "Git could not list what the update changes, so nothing was changed. Run this again.",
    );
  }
  const ahead = git(["rev-list", "--count", `HEAD..${target}`]).stdout.trim();
  info.commitsAhead = Number(ahead) || 0;
  info.changedFiles = changedStatus(root, "HEAD", target);
  info.changedCount = names.length;
  say(
    `${table.countText(Number(ahead), "new commit")} on GitHub, ${table.countText(names.length, "file")} change.`,
  );

  // 4. Local changes and collisions.
  step(4, "Checking your local changes and files");
  // Only files the last commit holds count as "local changes"; a file you only staged is yours, not source.
  let localChanged = splitZ(
    git(["diff", "--name-only", "--no-renames", "-z", "HEAD"]).stdout,
  ).filter((name) => tracked.has(name));
  // An earlier update that was killed while it rewrote files leaves them at the NEW content with HEAD still old: those
  // are not the owner's edits. A file whose content is exactly the commit that update was going to (and nothing else) is
  // put back with git itself, and is not counted as a local change.
  const partialApply = [];
  for (const earlier of interrupted) {
    const old = readJson(path.join(root, ...earlier.split("/"), "manifest.json"));
    if (!old || old.finished === true || old.from !== head || !/^[0-9a-f]{40}$/i.test(old.to || ""))
      continue;
    if (git(["cat-file", "-e", `${old.to}^{commit}`]).status !== 0) continue;
    for (const rel of localChanged) {
      if (partialApply.includes(rel)) continue;
      const now = git(["hash-object", "--", rel]).stdout.trim();
      const was = git(["rev-parse", "--verify", "-q", `${old.to}:${rel}`]).stdout.trim();
      if (now && was && now === was) partialApply.push(rel);
    }
  }
  if (partialApply.length) {
    localChanged = localChanged.filter((rel) => !partialApply.includes(rel));
    if (!options.check) git(["checkout", "HEAD", "--", ...partialApply]);
    rows.push({
      state: "NOTICE",
      what: "earlier update",
      detail: `${partialApply.length} file(s) were left half-applied by an update that stopped; ${options.check ? "they would be" : "they were"} put back to the commit (not your edits)`,
    });
    info.partialApply = partialApply;
  }
  // package-lock.json is written by FRIDAY's own setup (scripts/npm-newest.cjs refreshes it to the newest stable versions), so a
  // modified one is not an edit of the owner: it is saved in the patch like the rest, then put back to the commit, never
  // merged, never refused for, and `npm ci` rebuilds from the new commit's file.
  const lockGenerated = localChanged.filter((rel) => rel === "package-lock.json");
  localChanged = localChanged.filter((rel) => rel !== "package-lock.json");
  info.lockRefreshed = lockGenerated.length > 0;
  const nameSet = new Set(names);
  // Your edits to files the update ALSO changes: kept by a three-way merge after the update (never by stash or reset).
  const overlap = localChanged.filter((name) => nameSet.has(name));
  info.localChanged = localChanged;
  info.overlap = overlap;
  const owned = new Map();
  for (const [area, entry] of Object.entries(before.areas)) {
    for (const rel of entry.files.keys()) owned.set(rel, area);
  }
  // A name the update adds that already exists here (untracked, ignored or staged) is yours: Git would replace an
  // ignored one silently, so it is refused for every name, not only inside the known data folders.
  const collisions = names.filter((name) => !tracked.has(name) && occupies(root, name));
  for (const name of collisions) if (!owned.has(name)) owned.set(name, "your files");
  if (collisions.length) {
    rows.push({
      state: "NEEDS YOU",
      what: "your files",
      detail: `${collisions.slice(0, 6).join(", ")} would be overwritten`,
    });
    return finish(
      EXIT.COLLISION,
      `The update adds ${table.countText(collisions.length, "file")} where you already have your own (${collisions
        .slice(0, 6)
        .map((n) => `${n} in ${owned.get(n)}`)
        .join(", ")}). Nothing was changed. Move or rename them, then run this again.`,
    );
  }
  // Windows long paths: every place a file lands (the folder itself, the snapshot copy) must fit, not only the final path.
  {
    let longest = 0;
    for (const name of names) longest = Math.max(longest, name.length);
    for (const name of owned.keys()) longest = Math.max(longest, name.length);
    const problem = await deps.longPath({
      root,
      longest: longest + SNAPSHOT_PATH_EXTRA,
      platform: deps.platform || process.platform,
    });
    if (problem) {
      info.longPaths = "Disabled";
      return finish(EXIT.REFUSED, problem);
    }
  }
  // A file you deleted that the update also changes cannot be merged: it is named, nothing is changed.
  const deletedOverlap = overlap.filter(
    (rel) => !fs.existsSync(path.join(root, ...rel.split("/"))),
  );
  if (deletedOverlap.length && options.keepLocal && !options.discardLocal) {
    rows.push({
      state: "NEEDS YOU",
      what: "local changes",
      detail: `you deleted ${deletedOverlap.slice(0, 6).join(", ")}, which the update also changes`,
    });
    return finish(
      EXIT.REFUSED,
      "You deleted a tracked file that the update also changes, so nothing was changed. Restore it (git checkout -- <file>), or run again with --discard-local.",
    );
  }
  if (localChanged.length && !options.keepLocal && !options.discardLocal) {
    rows.push({
      state: "NEEDS YOU",
      what: "local changes",
      detail: `${localChanged.length} tracked file(s): ${localChanged.slice(0, 6).join(", ")}`,
    });
    return finish(
      EXIT.REFUSED,
      "You changed tracked files here, so nothing was changed. Run again with --keep-local (keeps them, the patch is saved first) or --discard-local (restores exactly those files after the patch is saved).",
    );
  }
  if (options.check) {
    rows.push({
      state: "DONE",
      what: "check",
      detail: `${short(head)} -> ${short(upstream)}, ${names.length} file(s) would change; nothing was changed`,
    });
    rows.push({
      state: "KEPT",
      what: "your data",
      detail: `${table.countText(protectedCount, "file")} would stay as they are`,
    });
    return finish(EXIT.OK, "Check only: nothing was changed.");
  }

  {
    const stop = stopIfCancelled();
    if (stop) return stop;
  }
  // 5. The snapshot, before anything is touched.
  step(5, "Saving a snapshot of your data");
  let snapName = `${SNAPSHOT_PREFIX}${stamp(deps.now())}`;
  for (let at = 2; fs.existsSync(path.join(root, ...snapName.split("/"))); at += 1) {
    snapName = `${SNAPSHOT_PREFIX}${stamp(deps.now())}-${at}`;
  }
  snapshot = path.join(root, ...snapName.split("/"));
  const filesDir = path.join(snapshot, "files");
  fs.mkdirSync(filesDir, { recursive: true });
  const manifest = {
    created: deps.now().toISOString(),
    branch,
    from: head,
    to: upstream,
    finished: false,
    areas: {},
    files: [],
  };
  const { copiedFiles, copiedBytes } = copyAreas(root, before, filesDir, manifest);
  if (localChanged.length || lockGenerated.length) {
    // The patch is a byte-exact record; the files themselves are copied too, so --discard-local loses nothing.
    const patch = git(["diff", "--binary", "HEAD"], { raw: true });
    if (patch.status !== 0) {
      return finish(
        EXIT.FAILED,
        "Your local changes could not be saved first, so nothing was changed. Run this again.",
      );
    }
    fs.writeFileSync(path.join(snapshot, "local-changes.patch"), patch.stdout);
    for (const rel of [...localChanged, ...lockGenerated]) {
      try {
        const dest = path.join(snapshot, "local-files", ...rel.split("/"));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(root, ...rel.split("/")), dest);
      } catch {
        /* a locally deleted file has nothing to copy; the patch records it */
      }
    }
  }
  fs.writeFileSync(path.join(snapshot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  rows.push({
    state: "DONE",
    what: "snapshot",
    detail: `${table.countText(copiedFiles, "file")} (${table.formatBytes(copiedBytes)}) copied to ${posix(path.relative(root, snapshot))}; the rest is counted`,
  });
  const notCopied = manifest.files.filter((item) => !item.copied);
  if (notCopied.length) {
    rows.push({
      state: "NOTICE",
      what: "not copied",
      detail: `${table.countText(notCopied.length, "file")} too big or unreadable for the snapshot (still checked by size): ${notCopied
        .slice(0, 3)
        .map((item) => item.path)
        .join(", ")}`,
    });
  }

  {
    const stop = stopIfCancelled();
    if (stop) return stop;
  }
  // 6. Apply.
  step(6, `Updating to ${short(upstream)}`);
  if (lockGenerated.length) {
    const lockBack = git(["checkout", "HEAD", "--", ...lockGenerated]);
    if (lockBack.status !== 0) {
      return finish(
        EXIT.FAILED,
        `package-lock.json could not be put back (${lockBack.stderr.trim()}). Nothing else was changed; your copy is in ${posix(path.relative(root, snapshot))}.`,
      );
    }
    rows.push({
      state: "DONE",
      what: "package-lock.json",
      detail: "refreshed by setup, restored to the new commit (the copy is in the snapshot)",
    });
  }
  if (localChanged.length && options.discardLocal && !options.keepLocal) {
    const restored = git(["checkout", "HEAD", "--", ...localChanged]);
    if (restored.status !== 0) {
      return finish(
        EXIT.FAILED,
        `The listed files could not be restored (${restored.stderr.trim()}). Nothing else was changed; your patch is in ${posix(path.relative(root, snapshot))}.`,
      );
    }
    rows.push({
      state: "DONE",
      what: "local changes",
      detail: `${localChanged.length} tracked file(s) restored; patch saved as local-changes.patch`,
    });
  } else if (localChanged.length) {
    rows.push({
      state: "KEPT",
      what: "local changes",
      detail: `${localChanged.length} tracked file(s) kept; patch saved as local-changes.patch`,
    });
  }
  // Files the update changes that you also edited: they are put back to the commit for the merge (a ff-merge refuses to
  // overwrite an edited file) and your edit is merged back in afterwards, three-way, file by file.
  const heldBack = options.keepLocal && !options.discardLocal ? overlap : [];
  if (heldBack.length) {
    const back = git(["checkout", "HEAD", "--", ...heldBack]);
    if (back.status !== 0) {
      return refuseAndClean(
        `Your edited files that the update also changes could not be set aside (${back.stderr.trim().split(/\r?\n/)[0] || "no message"}). Nothing was changed.`,
      );
    }
  }
  const merged = git(["merge", "--ff-only", target]);
  if (merged.status !== 0) {
    rows.push({ state: "FAILED", what: "sources", detail: "the update was not applied" });
    return refuseAndClean(
      `Git could not apply the update and left the folder as it was: ${merged.stderr.trim().split(/\r?\n/).slice(0, 4).join(" | ")}. Run with --discard-local, or merge by hand.`,
    );
  }
  info.phase = "applied";
  ctl.localChanged = localChanged;
  rows.push({
    state: "UPDATED",
    what: "sources",
    detail: `${short(head)} -> ${short(upstream)}, ${table.countText(names.length, "file")} changed`,
  });
  // The shared record is written the moment the sources moved, whatever the later steps end with.
  const pendingSetup = [
    ...(names.some((n) => n === "package.json" || n === "package-lock.json") ? ["npm ci"] : []),
    ...(names.some((n) => /(^|\/)requirements[^/]*\.txt$/.test(n)) ? ["npm run setup:python"] : []),
  ];
  ctl.pendingSetup = pendingSetup;
  ctl.record();
  // Your edits, merged back into the new versions.
  const needsYou = [];
  for (const rel of heldBack) {
    const mine = path.join(snapshot, "local-files", ...rel.split("/"));
    const work = path.join(root, ...rel.split("/"));
    const area = path.join(snapshot, "merge");
    let clean = false;
    try {
      if (!fs.existsSync(mine)) throw new Error("deleted here");
      const base = runGit(root, ["show", `${head}:${rel}`], { raw: true, env: authEnv });
      if (base.status !== 0) throw new Error("no base");
      fs.mkdirSync(area, { recursive: true });
      const baseFile = path.join(area, "base");
      const theirsFile = path.join(area, "theirs");
      fs.writeFileSync(baseFile, base.stdout);
      fs.copyFileSync(work, theirsFile);
      const out = runGit(root, ["merge-file", "-p", mine, baseFile, theirsFile], { raw: true });
      if (out.status === 0) {
        fs.writeFileSync(work, out.stdout);
        clean = true;
      }
    } catch {
      clean = false;
    }
    if (clean)
      rows.push({ state: "KEPT", what: "your edit", detail: `${rel} merged into the new version` });
    else needsYou.push(rel);
  }
  snapshots().removeTree(root, path.join(snapshot, "merge"));
  if (needsYou.length) {
    info.needsYou = needsYou;
    rows.push({
      state: "NEEDS YOU",
      what: "your edits",
      detail: `${needsYou.slice(0, 6).join(", ")}: the update changed the same lines. The new version is in place; your version is saved in ${posix(path.relative(root, path.join(snapshot, "local-files")))} and local-changes.patch`,
    });
  }

  // 7. Dependencies.
  const onLine = await stepDependencies(pendingSetup);

  // 8. Verify.
  return stepVerify({
    measure: () => {
      const { tracked: trackedAfter, untracked: untrackedAfter } = sourceAndData(git);
      return inventory(root, { tracked: trackedAfter, untracked: untrackedAfter });
    },
    before,
    beforeCounts,
    manifest,
    filesDir,
    protectedCount,
    onLine,
  });
}

/**
 * The update, under the shared update lock, and the shared record written once it ended well. Options and results are
 * those of runUpdate; a busy lock refuses with exit 2 and changes nothing.
 */
async function updateRoot(options = {}, depsIn = {}) {
  const root = path.resolve(options.root || process.cwd());
  const ctl = { lock: null, localChanged: [], recorded: false };
  // Written once the folder is updated, before a build starts (the build writes its own entry after it).
  ctl.record = ({ again = false } = {}) => {
    if (!ctl.lock || (ctl.recorded && !again)) return;
    // A second entry is written only when what is left to do changed since the first one.
    const pendingNow = JSON.stringify(ctl.pendingSetup || []);
    if (again && ctl.recordedPending === pendingNow) return;
    ctl.recorded = true;
    ctl.recordedPending = pendingNow;
    // A downloaded copy has no head to read: the archive route names the commit its archive carried.
    const state = ctl.archive
      ? { commit: ctl.archive.commit, branch: ctl.archive.branch }
      : updateGit.gitStateSync(root);
    updateRecord.recordUpdate(root, {
      updatedBy: options.by === "in-app" ? "in-app" : "cmd",
      ...(state.commit ? { sourceCommit: state.commit } : {}),
      branch: state.branch || options.branch || "main",
      version: publicVersion(root),
      localChanges: ctl.localChanged,
      // Only a run that moved the sources knows what is still to do; a run that changed nothing leaves it as it was.
      ...(Array.isArray(ctl.pendingSetup) ? { pendingSetup: ctl.pendingSetup } : {}),
    });
  };
  try {
    const result = await runUpdate(options, depsIn, ctl);
    if (result.code === EXIT.OK && !options.check) ctl.record();
    if (
      result.code === EXIT.OK &&
      !options.check &&
      result.phase === "applied" &&
      !result.dependencyFailed
    ) {
      // Only after a whole, verified run: older finished snapshots beyond the newest few are removed.
      result.removedSnapshots = snapshots().pruneSnapshots(root, {
        keep: options.keepSnapshots ?? SNAPSHOT_KEEP,
      }).removed;
    }
    return result;
  } finally {
    if (ctl.lock) ctl.lock.release();
  }
}

/**
 * What Git's stderr says about a failed fetch, as one plain sentence, or "" when it looks like a network blip.
 * From the CMD window this script never reads or stores a token: a private repository is reached through the credential Git
 * already holds. Started by the app the owner's own token (Settings, Updates) is the way, and the advice says so.
 */
function fetchFailureAdvice(stderr, branch, { app = false, hadToken = false, root = "" } = {}) {
  const text = String(stderr || "");
  if (DUBIOUS.test(text)) return dubiousAdvice(root || ".", app);
  if (/index\.lock|Unable to create .*\.lock/i.test(text)) {
    return "Git is busy in this folder (a .git/index.lock exists). Close any Git window or editor using it; if nothing else runs, delete that file and try again. Nothing was changed.";
  }
  if (/couldn't find remote ref/i.test(text)) {
    return `GitHub has no branch named ${branch} (a tag or a missing name does not work here), so nothing was changed. Pass --branch with the real branch name.`;
  }
  if (
    /could not read (Username|Password)|Authentication failed|terminal prompts disabled|Repository not found|HTTP (401|403)|returned error: (401|403)|Permission denied \(publickey\)/i.test(
      text,
    )
  ) {
    if (app) {
      return hadToken
        ? "GitHub did not accept the token saved in Settings, Updates for this repository. Check that it is not expired and can read this repository (Contents: Read-only; for an organization, authorize the token for SSO), or that the repository name is right. Nothing was changed."
        : "This repository is private (or the name is wrong). Save a read-only token in Settings, Updates (Contents: Read-only), or make the repository public, then try again. Nothing was changed.";
    }
    return "This repository is private or Git has no credential for it, so nothing was changed. Sign in once in a normal terminal (git fetch origin, with Git Credential Manager), then run this again. This script never reads or stores a token.";
  }
  if (/schannel|SSL certificate|unable to get local issuer|certificate verify failed/i.test(text)) {
    return "Git could not verify GitHub's certificate (a proxy or antivirus may be inspecting the connection), so nothing was changed. Try: git config --global http.sslBackend schannel, or install the company root certificate in Windows, then run this again.";
  }
  if (/rate limit|\b429\b/i.test(text)) {
    return "GitHub's rate limit is used up for now, so nothing was changed. Wait a little while, or sign in with Git Credential Manager, then run this again.";
  }
  return "";
}

/* ------------------------------------------------------------------- snapshots, undo, status -- */

/** The snapshot housekeeping (list, remove, prune, undo) lives in its own file, loaded when first needed. */
const snapshots = () => require("./update-root-snapshots.cjs");

/**
 * Runs the commands an update left pending (npm ci, npm run setup:python), under the update lock, and takes each off the
 * shared record when it worked. This is the "Retry" of a dependency step that failed.
 */
async function retrySetup(options = {}, depsIn = {}) {
  const deps = { ...defaultDeps(), ...depsIn };
  const root = path.resolve(options.root || process.cwd());
  const emit = (event) => {
    try {
      if (typeof options.onEvent === "function") options.onEvent({ at: Date.now(), ...event });
    } catch {
      /* listeners never stop a retry */
    }
  };
  const pending = updateRecord.readRecord(root).pendingSetup;
  if (!pending.length) return { code: EXIT.OK, rows: [], message: "Nothing is waiting." };
  const lock = updateRecord.acquireUpdateLock(root, options.by === "in-app" ? "in-app" : "cmd");
  if (!lock.ok) return { code: EXIT.REFUSED, rows: [], message: lock.message };
  const rows = [];
  const left = [];
  try {
    for (const command of pending) {
      const args =
        command === "npm ci"
          ? ["ci"]
          : command === "npm run setup:python"
            ? ["run", "setup:python"]
            : null;
      if (!args) continue;
      emit({ type: "step", step: rows.length + 1, steps: pending.length, text: command });
      const tail = [];
      const code = await deps.runNpm(args, root, (line) => {
        tail.push(line);
        if (tail.length > 20) tail.shift();
        emit({ type: "log", line, scope: "npm" });
        lock.touch();
      });
      rows.push({
        state: code === 0 ? "DONE" : "FAILED",
        what: command,
        detail:
          code === 0
            ? "finished"
            : `ended with ${code}${tail.length ? `: ${tail[tail.length - 1].slice(0, 120)}` : ""}`,
      });
      if (code !== 0) left.push(command);
    }
    const state = updateGit.gitStateSync(root);
    updateRecord.recordUpdate(root, {
      updatedBy: options.by === "in-app" ? "in-app" : "cmd",
      sourceCommit: state.commit,
      branch: state.branch,
      version: publicVersion(root),
      pendingSetup: left,
    });
    return {
      code: left.length ? EXIT.FAILED : EXIT.OK,
      rows,
      pendingSetup: left,
      message: left.length ? "Some steps did not finish." : "The packages are in place.",
    };
  } finally {
    lock.release();
  }
}

/** Everything the Updates panel shows about the folder, with no network and no change (async only for git). */
async function rootStatus(root, { resourcesDir = "" } = {}) {
  const folder = path.resolve(root);
  const out = { root: folder, isCheckout: fs.existsSync(path.join(folder, ".git")) };
  const record = updateRecord.readRecord(folder);
  const installed = resourcesDir
    ? updateRecord.readBuildInfo(path.join(resourcesDir, updateRecord.BUILD_INFO_NAME))
    : null;
  out.record = record;
  out.lock = updateRecord.lockStatus(folder);
  out.snapshots = snapshots().listSnapshots(folder);
  out.pendingSetup = record.pendingSetup;
  if (!out.isCheckout) {
    out.stale = updateRecord.staleBuild({ root: folder, installed, record });
    return out;
  }
  const head = updateRecord.readHead(folder);
  out.head = head.commit;
  out.branch = head.branch;
  out.detached = !head.branch;
  const git = (args) => runGit(folder, args);
  const remote = git(["remote", "get-url", "origin"]);
  if (remote.status !== 0 && DUBIOUS.test(remote.stderr)) out.needsTrust = true;
  out.remote = remote.status === 0 ? normalizeRemote(remote.stdout) : "";
  out.remoteOfficial = out.remote ? out.remote === normalizeRemote(identity.REPOSITORY) : false;
  const dirty = git(["diff", "--name-only", "-z", "HEAD"]);
  out.dirtyFiles = dirty.status === 0 ? splitZ(dirty.stdout).slice(0, 200) : [];
  out.shallow = git(["rev-parse", "--is-shallow-repository"]).stdout.trim() === "true";
  const branches = git(["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin"]);
  out.branches =
    branches.status === 0
      ? branches.stdout
          .split(/\r?\n/)
          .map((b) => b.trim().replace(/^origin\//, ""))
          .filter((b) => b && b !== "origin" && b !== "HEAD")
      : [];
  out.stale = updateRecord.staleBuild({ root: folder, head: head.commit, installed, record });
  return out;
}

/** Git's refusal to read a folder that belongs to another Windows user. */
const DUBIOUS = /detected dubious ownership|safe\.directory/i;

function dubiousAdvice(root, fromApp) {
  const command = `git config --global --add safe.directory "${String(root).replace(/\\/g, "/")}"`;
  return `Git does not trust this folder (it belongs to another Windows user, for example after an administrator build). ${
    fromApp ? "Press Trust this folder to run" : "Run"
  }: ${command}   Nothing was changed.`;
}

/**
 * Tells Git to trust `root` (global config, this one path). The only write outside the folder, so the app asks the owner
 * first. Returns { ok, error }.
 */
function trustFolder(root) {
  const folder = path.resolve(root).replace(/\\/g, "/");
  const out = runGit(process.cwd(), ["config", "--global", "--add", "safe.directory", folder]);
  return out.status === 0
    ? { ok: true, folder }
    : { ok: false, error: out.stderr.trim() || "git config failed" };
}

function parseArgs(argv) {
  const options = {};
  const list = [...argv];
  while (list.length) {
    const arg = list.shift();
    const [flag, inline] = arg.split(/=(.*)/s);
    const value = () => (inline !== undefined ? inline : list.shift());
    if (flag === "--check") options.check = true;
    else if (flag === "--keep-local") options.keepLocal = true;
    else if (flag === "--discard-local") options.discardLocal = true;
    else if (flag === "--build") options.build = true;
    else if (flag === "--root") options.root = value();
    else if (flag === "--github") options.source = "github";
    else if (flag === "--source") options.source = String(value() || "").toLowerCase();
    else if (flag === "--zip") options.zip = value();
    else if (flag === "--repo") options.repo = value();
    else if (flag === "--force") options.force = true;
    else if (flag === "--branch") options.branch = value();
    else if (flag === "--remote") options.remote = value();
    else if (flag === "--switch-branch") options.switchBranch = true;
    else if (flag === "--json-events") options.jsonEvents = true;
    else if (flag === "--help" || flag === "-h") options.help = true;
    else options.unknown = arg;
  }
  return options;
}

const HELP = `FRIDAY update-root: update this whole FRIDAY folder from GitHub (no release, no app).
  scripts\\update-root.cmd [--check] [--branch main] [--keep-local | --discard-local] [--build]
  --check           show what would change; change nothing
  --keep-local      keep your changes to files you edited (a copy or patch is saved first)
  --discard-local   replace those files (a copy or patch is saved first)
  --build           run npm run build:win after a successful update
  --root <folder>   the FRIDAY folder (default: the current folder)
  --remote <url>    accept this origin instead of the official repository
A folder with no .git (a downloaded copy) is updated from a source archive, no Git needed:
  --github          download the newest branch from GitHub (a private repository asks for a read-only token, hidden)
  --zip <file>      use a zip you already downloaded (or --source local to be asked for its path)
  --branch <name>   the branch (default main); --repo <owner/name> another repository; --force update even when current
  With npm, put the options after --:  npm run update:root -- --zip "C:\\Users\\you\\Downloads\\FRIDAY-AI-ASSISTANT-main.zip"`;

async function cli(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(`${HELP}\n`);
    return EXIT.OK;
  }
  if (options.unknown || (options.keepLocal && options.discardLocal)) {
    process.stderr.write(
      `${table.PREFIX} ${options.unknown ? `Unknown option ${options.unknown}.` : "Use --keep-local or --discard-local, not both."}\n${HELP}\n`,
    );
    return EXIT.REFUSED;
  }
  try {
    await require("./net-env.cjs").exportSystemProxy();
  } catch {
    /* a missing proxy reading never stops the update */
  }
  // The folder above scripts/ is the FRIDAY folder, so a double-click (which starts in scripts\) works too.
  return (await updateRoot({ root: path.resolve(__dirname, ".."), ...options })).code;
}

module.exports = {
  EXIT,
  PROTECTED_AREAS,
  SNAPSHOT_PREFIX,
  normalizeRemote,
  fetchFailureAdvice,
  inventory,
  parseArgs,
  publicVersion,
  updateRoot,
  runNpm,
  cli,
  gitAuthEnv,
  gitSupportsConfigEnv,
  registerSecret,
  scrub,
  dubiousAdvice,
  trustFolder,
  retrySetup,
  updateRecord,
  runGit,
  readJson,
  changedNames,
  defaultDeps,
  SNAPSHOT_NAME,
  rootStatus,
  SNAPSHOT_KEEP,
  electronModule,
  countsOf,
  copyAreas,
  stamp,
  unfinishedSnapshots,
  snapshotsModule: () => snapshots(),
};

if (require.main === module) {
  cli().then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(
        `${table.PREFIX} ${scrub(error && error.message ? error.message : error)}\n`,
      );
      process.exit(EXIT.FAILED);
    },
  );
}
