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
 * `backup/update-<UTC time>/` where it is small, and checked again after by the tier of its area (PROTECTED_AREAS
 * `verify`): the copied areas are hashed (SHA-256 up to 8 MiB); downloads, models, installations, logs and the browser
 * profile by size and modified time; the caches by name only. A never-copied area is never read. Nothing is deleted,
 * overwritten, cleaned, reset or stashed; nothing is pushed. From the CMD window no token or login is read, stored or
 * sent (Git uses the owner's own credential helper when a repository needs one). Started by the app (options.token), the
 * token the owner saved in Settings travels only in the environment of the git child (never argv, a file, .git/config or
 * the remote URL) and never from GITHUB_TOKEN or a gh login.
 *
 * Exit codes: 0 done or already current, 1 failed before any change, 2 refused (folder, remote, branch, local change),
 * 3 histories diverged (and --merge or --rebase was not chosen, or it hit a conflict and was aborted), 4 the update would
 * overwrite one of your files, 5 a protected file changed and was restored, 6 cancelled, 7 the sources are updated but the
 * packages are not installed (npm ci failed), so a requested build did not start: run npm run setup, then build; 8 the
 * build that --build started failed (after an update the sources are updated; on a folder that was already current nothing
 * changed; either way the installed app and your data are not touched and the build's own exit code is in buildCode). The Node.js / npm update window of the last setup still open is 2.
 *
 * A diverged branch (your own commits and GitHub's both moved) is refused by default. --merge or --rebase (or the console
 * question) joins them with git itself: a safety ref refs/friday/pre-update-<time> keeps your commits, a conflict is
 * aborted with git merge --abort / git rebase --abort (never reset, clean or stash), and Git needs your own user.name and
 * user.email (none is invented). --remote-name <name> picks the remote when none points at the official repository.
 * --json-events prints one JSON object per line (step, row, fetch, log, result) instead of the table.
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

/**
 * A run that was cut while it laid down the sources (power, a killed console) can leave files of two versions side by side
 * that do not load together, the helpers of this script among them. So, before any of them is loaded, the old files go
 * back from the backup the journal names (electron/source-update.cjs), with nothing but Node itself. The run that follows
 * closes the journal and takes the new files away. Answers how many files went back; 0 also while another update lives.
 */
function putBackCutFiles(root) {
  const read = (...at) => JSON.parse(fs.readFileSync(path.join(root, ...at), "utf8"));
  const living = () => {
    let holder = null;
    try {
      holder = read("system", "update.lock");
      if (Date.now() - (Number(holder.heartbeatAt) || 0) > 10 * 60 * 1000) return false;
      process.kill(holder.pid, 0);
      return true;
    } catch (error) {
      return Boolean(holder) && error.code === "EPERM";
    }
  };
  try {
    const journal = read("updates", "source-apply.journal.json");
    const swap = journal.steps.find((step) => step.name === "swap").status;
    if (journal.state !== "running" || !["running", "failed"].includes(swap)) return 0;
    if (!journal.backup || living()) return 0;
    const backup = ["backups", String(journal.backup).split(/[\\/]/).pop()];
    let count = 0;
    for (const { rel, existed } of read(...backup, "import-manifest.json").files) {
      const names = String(rel).split("/");
      if (!existed || names.includes("..")) continue;
      const target = path.join(root, ...names);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // Whole or untouched: this very file is one of them, and a second cut must not leave half of it.
      fs.copyFileSync(path.join(root, ...backup, "files", ...names), `${target}.partial`);
      fs.renameSync(`${target}.partial`, target);
      count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

if (
  require.main === module &&
  !process.env.FRIDAY_UPDATE_PUT_BACK &&
  putBackCutFiles(path.resolve(__dirname, "..")) > 0
) {
  // This very file may be the older one now: Node reads it again.
  const again = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: "inherit",
    env: { ...process.env, FRIDAY_UPDATE_PUT_BACK: "1" },
  });
  process.exit(again.status ?? 1);
}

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
  SETUP_PENDING: 7,
  BUILD_FAILED: 8,
});
/** A file at most this big is hashed; a file at most COPY_CAP_BYTES big in a copied area is copied into the snapshot. */
/** A fetch that hangs (dead proxy, sleeping network) ends after this long; nothing has changed by then. */
const FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const HASH_CAP_BYTES = 8 * 1024 * 1024;
/** A second fetch attempt waits this long, so a blip or a short server error can pass. */
const RETRY_WAIT_MS = 2000;
const TOKEN_TRIES = 3;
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
 * (electron/friday-contract.cjs, docs/FRIDAY_STORAGE_CONTRACT.md). It is the same set as OWNERSHIP.data plus
 * OWNERSHIP.backedUp plus the documented UPDATE_EXTRAS of that contract; core/__tests__/ownership-contract.test.ts fails
 * when a folder is missing from either side, and the archive route's write guard (isOwnerPath) and the importer's
 * isUserData read the same names. A file counts as the owner's only when Git does not
 * track it (tracked files are source and are what the update replaces); `copy` areas are small and are copied into the
 * snapshot, the others (models, downloads, installations, caches, logs) are counted and verified but never copied.
 */
const PROTECTED_AREAS = Object.freeze([
  { name: "conversations", copy: true, verify: "content", paths: ["conversations"] },
  { name: "brain-data", copy: true, verify: "content", paths: ["brain-data"] },
  { name: "memory", copy: true, verify: "content", paths: ["memory"] },
  { name: "database", copy: true, verify: "content", paths: ["database"] },
  { name: "projects", copy: true, verify: "content", paths: ["projects", "workspace", "sandbox"] },
  // The credential store and the recorded voices: owner data by OWNERSHIP.data (electron/friday-contract.cjs).
  { name: "security", copy: true, verify: "content", paths: ["security"] },
  { name: "voices", copy: true, verify: "content", paths: ["voices", "resources/voices"] },
  { name: "browser", copy: false, verify: "stat", paths: ["browser"] },
  {
    name: "preferences",
    copy: true,
    verify: "content",
    paths: [
      "preferences",
      "state",
      "tasks",
      "knowledge",
      "library",
      "data",
      "glossary",
      "plugins/data",
    ],
  },
  // Pictures and recordings made for him, what he imported or brought back: too big to copy, never touched.
  {
    name: "pictures-and-restored",
    copy: false,
    verify: "stat",
    paths: [
      "assets",
      "resources/assets",
      "resources/fonts",
      "resources/sounds",
      "Restored",
      ".friday-trash",
      "voice-eval",
    ],
  },
  {
    name: "settings",
    copy: true,
    verify: "content",
    paths: ["config"],
    rootFiles: /^\.env(\..*)?$/i,
  },
  {
    name: "capabilities",
    copy: true,
    verify: "content",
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
    verify: "content",
    paths: [
      "system/update-record.json",
      "system/update-record.json.bak",
      "system/update-archive.json",
      "system/update-archive.json.bak",
    ],
  },
  {
    name: "downloads",
    copy: false,
    verify: "stat",
    paths: ["downloads", "temporary/downloads", "updates"],
  },
  {
    name: "installations",
    copy: false,
    verify: "stat",
    paths: [
      "installer/installers",
      "installer/logs",
      "installer/manifests",
      "installer/packs",
      "App",
      "TestApp",
      "profiles",
      "runtime",
      "engines",
      "inventory.json",
      "integrity.json",
    ],
  },
  { name: "models", copy: false, verify: "stat", paths: ["models"] },
  {
    name: "caches",
    copy: false,
    verify: "names",
    paths: ["cache", ".cache", "temporary", "training", "samples", "reports", "Character"],
  },
  { name: "logs", copy: false, verify: "stat", paths: ["logs", "debug", "backup", "backups"] },
]);
const UNTRACKED_AREA = "untracked";

/**
 * The never-copied area `rel` lies in ("" for none): such a path is the machine's, never placed by an update. Matched
 * case-insensitively, as on Windows.
 */
function neverCopiedArea(rel) {
  const name = posix(rel).replace(/^\/+/, "").toLowerCase();
  const area = PROTECTED_AREAS.find(
    (a) =>
      !a.copy &&
      a.paths.some((p) => {
        const q = p.toLowerCase();
        return name === q || name.startsWith(`${q}/`);
      }),
  );
  return area ? area.name : "";
}

/**
 * Files this update itself writes or prunes: the shared record, its lock, the archive baseline and their copies, the
 * working area (staging, journal, downloaded archives), the backups it makes and retires, and the readiness record it
 * re-records after npm ci (setup-readiness.rerecordPackages writes runtime/readiness.json), and the setup ledger the
 * newest-packages check writes its answer into (scripts/npm-newest.cjs `by: update`). Never a "live write".
 */
const ENGINE_OWNED =
  /^(?:system\/update[-.][^/]*|updates\/.*|backups?\/(?:update|import|source|releases)[^/]*\/.*|temporary\/downloads\/.*|runtime\/readiness\.json|runtime\/setup-ledger\.json(?:\.bak|\.tmp|\.lock)?)$/i;
const isEngineOwned = (rel) => ENGINE_OWNED.test(posix(rel));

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

/** `git remote -v` -> [{ name, url }] (fetch URLs only, in git's order). */
function parseRemotes(text) {
  const seen = new Set();
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const hit = /^(\S+)\t(.*) \(fetch\)$/.exec(line.trim() ? line : "");
    if (hit && !seen.has(hit[1])) {
      seen.add(hit[1]);
      out.push({ name: hit[1], url: hit[2].trim() });
    }
  }
  return out;
}

/**
 * The remote that points at `expected`: `wanted` (--remote-name) when named, else origin first, then the others in git's
 * order. null when none matches. A renamed remote (upstream, github) is the official clone all the same.
 */
function selectRemote(remotes, expected, wanted = "") {
  const want = normalizeRemote(expected);
  const list = [...remotes].sort((a, b) => (b.name === "origin") - (a.name === "origin"));
  if (wanted) return remotes.find((r) => r.name === wanted) || null;
  return list.find((r) => normalizeRemote(r.url) === want) || null;
}

/** `owner/name` of a github.com remote URL (https or ssh), or "" for any other host. */
function githubRepoOf(url) {
  const hit = /^github\.com\/([^/]+\/[^/]+)$/.exec(normalizeRemote(url));
  return hit ? hit[1] : "";
}

/**
 * What `git fetch` is given. With a token and a remote that is not https (ssh), the token cannot travel on ssh: the fetch
 * goes to the explicit https URL of the same repository (nothing is written to .git/config). Without a token an ssh remote
 * is fetched as it is, with the owner's own key. The destination ref is always refs/remotes/<name>/<branch>.
 */
function fetchPlan(remote, token) {
  const repo = githubRepoOf(remote.url);
  const https = /^https:\/\//i.test(remote.url);
  if (token && repo && !https)
    return { from: `https://github.com/${repo}.git`, viaUrl: true, ssh: true };
  return {
    from: remote.name,
    viaUrl: false,
    ssh: !https && /^(ssh:\/\/|[^/\s]+@[^/\s]+:)/i.test(remote.url),
  };
}

/**
 * The repository, branch and update preferences the owner connected in Settings, Updates (config/github.json). Only
 * these non-secret keys are read; the token lives in Electron safeStorage and is never in that file or read here.
 */
function readSavedSource(root) {
  const file = path.join(root, "config", "github.json");
  const parsed = readJson(file) || readJson(`${file}.bak`) || {};
  const repo = /^[\w.-]+\/[\w.-]+$/.test(String(parsed.repo || "")) ? String(parsed.repo) : "";
  const branch =
    /^[\w][\w./-]*$/.test(String(parsed.branch || "")) && !String(parsed.branch).includes("..")
      ? String(parsed.branch)
      : "";
  return {
    repo,
    branch,
    channel: typeof parsed.updateChannel === "string" ? parsed.updateChannel : "",
    autoCheck: parsed.autoCheck === true,
    autoDownload: parsed.autoDownload === true,
    metered: parsed.metered === true,
  };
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
function gitAuthEnv(token, baseEnv = process.env, scope = "https://github.com/") {
  const value = String(token || "").trim();
  if (!value) return {};
  const basic = Buffer.from(`x-access-token:${value}`).toString("base64");
  // Appended after any git settings the environment already carries (they are inherited, never replaced).
  const at = Math.max(0, Number.parseInt(baseEnv.GIT_CONFIG_COUNT ?? "0", 10) || 0);
  return {
    GIT_CONFIG_COUNT: String(at + 2),
    [`GIT_CONFIG_KEY_${at}`]: `http.${scope}.extraheader`,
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

/** Git's words for a file held by another program (Windows sharing violations, a lock), and the waits before each retry. */
const GIT_BUSY =
  /Permission denied|Device or resource busy|being used by another process|unable to unlink|unable to create file|Unlink of file .* failed|cannot lock|Unable to create .*\.lock/i;
const GIT_BUSY_WAITS_MS = [500, 1500, 3000];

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

/**
 * One file (not a folder) inside `rel`, or every file under it; links are listed, never followed. `add(rel, size,
 * mtimeMs)`. With `stat: false` (the names tier) a file in a folder is listed from readdir alone, size 0, no stat.
 */
function walk(root, rel, add, { stat: withStat = true } = {}) {
  const abs = path.join(root, ...rel.split("/"));
  let stat;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return add(rel, 0);
  if (stat.isFile()) return add(rel, stat.size, stat.mtimeMs);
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
    if (entry.isDirectory()) walk(root, child, add, { stat: withStat });
    else if (entry.isSymbolicLink()) add(child, 0);
    else if (entry.isFile()) {
      if (!withStat) {
        add(child, 0);
        continue;
      }
      let size = 0;
      let mtimeMs;
      try {
        const st = fs.statSync(path.join(root, ...child.split("/")));
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        size = 0;
      }
      add(child, size, mtimeMs);
    }
  }
}

const hashFile = (abs) => crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");

/**
 * The owner's files under `root`: `{ areas: { name: { copy, verify, files: Map<rel, {size, sha256?, mtimeMs?}>, bytes } } }`.
 * Tracked files are source and are left out; so is the update's own snapshot folder. Each area is measured by its
 * `verify` tier: "content" hashes every file up to HASH_CAP_BYTES, "stat" keeps size and modified time (no read),
 * "names" lists names only (no stat, no read). `tick()` is called every TICK_FILES files, so the caller's update lock
 * keeps beating through a long synchronous walk.
 */
const TICK_FILES = 5000;
/** The import and stage folders of the app's importer (and its backups): the engine's own staging, never the owner's data. */
const ENGINE_STAGING = /^(?:updates\/(?:import|stage)-[^/]+|backups\/import-[^/]+)\//;
function inventory(root, { tracked, untracked = [], exclude = [], tick = null }) {
  const areas = {};
  const seen = new Set();
  let walked = 0;
  const take = (area, rel, size, mtimeMs) => {
    if (tick && ++walked % TICK_FILES === 0) tick();
    if (tracked.has(rel) || seen.has(rel)) return;
    if (rel.startsWith(SNAPSHOT_PREFIX) || rel.startsWith(".git/")) return;
    if (ENGINE_STAGING.test(rel)) return;
    if (exclude.some((x) => rel === x || rel.startsWith(`${x}/`))) return;
    seen.add(rel);
    const verify = area.verify || "content";
    const entry = (areas[area.name] ||= { copy: area.copy, verify, files: new Map(), bytes: 0 });
    const record = { size };
    if (verify === "stat" && mtimeMs !== undefined) record.mtimeMs = mtimeMs;
    if (verify === "content" && size <= HASH_CAP_BYTES && size > 0) {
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
    const verify = area.verify || "content";
    areas[area.name] ||= { copy: area.copy, verify, files: new Map(), bytes: 0 };
    const opts = { stat: verify !== "names" };
    for (const p of area.paths)
      walk(root, p, (rel, size, mtime) => take(area, rel, size, mtime), opts);
    if (area.rootFiles) {
      let names = [];
      try {
        names = fs.readdirSync(root);
      } catch {
        names = [];
      }
      for (const name of names) {
        if (area.rootFiles.test(name))
          walk(root, name, (rel, size, mtime) => take(area, rel, size, mtime), opts);
      }
    }
  }
  const other = { name: UNTRACKED_AREA, copy: true, verify: "content" };
  areas[UNTRACKED_AREA] ||= { copy: true, verify: "content", files: new Map(), bytes: 0 };
  for (const item of untracked) {
    const rel = item.replace(/\/+$/, "");
    walk(root, rel, (file, size) => take(other, file, size));
  }
  return { areas };
}

/**
 * Copies the small areas of the owner's data into `filesDir` (budgeted) and records every file on `manifest`
 * (areas, files). Shared by the Git route and the archive route. `failed` counts the files whose copy was tried and
 * failed (a file over the size or budget cap is left out on purpose and is not a failure).
 */
function copyAreas(root, before, filesDir, manifest) {
  let copiedFiles = 0;
  let copiedBytes = 0;
  let failed = 0;
  const tooBig = [];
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
      if (fitsCopy(rel, record.size) && copiedBytes + record.size <= SNAPSHOT_BUDGET_BYTES) {
        try {
          const dest = path.join(filesDir, ...rel.split("/"));
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(path.join(root, ...rel.split("/")), dest);
          item.copied = true;
          copiedFiles += 1;
          copiedBytes += record.size;
        } catch {
          item.copied = false;
          failed += 1;
        }
      } else tooBig.push({ path: rel, size: record.size });
      manifest.files.push(item);
    }
  }
  return { copiedFiles, copiedBytes, failed, tooBig };
}

/** A single big file is left out of the snapshot, but never a database: his chats and memory are in it. */
const fitsCopy = (rel, size) =>
  size <= COPY_CAP_BYTES || /\.(?:sqlite3?|db)(?:-wal|-shm|-journal)?$/i.test(rel);

/** What copyAreas will write, for the check of the free space. */
function bytesToCopy(before) {
  let sum = 0;
  for (const entry of Object.values(before.areas))
    if (entry.copy)
      for (const [rel, record] of entry.files) if (fitsCopy(rel, record.size)) sum += record.size;
  return Math.min(sum, SNAPSHOT_BUDGET_BYTES);
}

/** One row that names the files the snapshot left out because of their size. */
const tooBigRows = ({ tooBig = [] } = {}) =>
  tooBig.length
    ? [
        {
          state: "NOTICE",
          what: "not copied",
          detail: `${table.countText(tooBig.length, "file")} of yours ${tooBig.length === 1 ? "is" : "are"} too big for the snapshot; the update does not write there and checks ${tooBig.length === 1 ? "it" : "them"} by size: ${tooBig
            .slice(0, 4)
            .map((one) => `${one.path} (${table.formatBytes(one.size)})`)
            .join(", ")}${tooBig.length > 4 ? ", ..." : ""}`,
        },
      ]
    : [];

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

/**
 * After a git apply that failed in the middle: the files that differ from the commit and are NOT edits of the owner's
 * (those were put back by the update itself and are yours). Pure, so it is tested on every OS.
 */
function halfApplied(dirty, ownerEdits) {
  const mine = new Set(ownerEdits || []);
  return (dirty || []).filter((name) => !mine.has(name));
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

/** The coloured console of an interactive run; null (plain lines) when this is not one or the module is not beside this file. */
function liveConsole() {
  try {
    return require("./update-console.cjs").create();
  } catch {
    return null;
  }
}

function defaultDeps() {
  return {
    out: (text) => process.stdout.write(`${text}\n`),
    now: () => new Date(),
    isRunning: (root) => runningFriday(root),
    runNpm: (args, cwd, onLine, extra) => runNpm(args, cwd, onLine, extra),
    // The newest-packages step and the running-process check load their scripts when they run (a copy of this engine without
    // them still updates; the step then reads as unchecked).
    refreshLock: (dir, opts) => require("./npm-newest.cjs").refreshLock(dir, opts),
    processesUnder: (dir) => require("./build-pipeline.cjs").processesUnder(dir),
    // The pid of the Node.js / npm update window that the last setup left open (0 when none is running).
    toolsUpgradePending: () => require("./running-tools-upgrade.cjs").pending(),
    longPath: (input) => electronModule("windows-path-limit.cjs").longPathProblem(input),
    width: () => table.lineWidth(process.env, process.stdout),
  };
}

/** Folders whose running programs the build replaces (electron/root-update.cjs BUILD_OUTPUTS keeps the same list). */
const RUNNING_BUILD_DIRS = ["release", "dist-desktop"];
/** Folders of the installed FRIDAY and the runtime it runs (kernel Python, llama.cpp): the build refreshes files there. */
const RUNNING_INSTALLED_DIRS = ["App", "TestApp", "runtime", "tools"];
/** The console, shells and Node.js that run this very update (a runtime\node\node.exe parent included) are never FRIDAY. */
const NOT_FRIDAY =
  /^(node|npm|npx|cmd|conhost|powershell|pwsh|git|bash|sh|openconsole|windowsterminal)(\.exe)?$/i;

/**
 * Which FRIDAY processes run from this FRIDAY folder, by full executable path (build-pipeline.cjs processesUnder, the
 * same CIM read the build uses): `build` runs from what the build replaces (release\, dist-desktop\), `installed` is
 * the installed copy in <root>\App or <root>\TestApp and its kernel (python.exe, llama-server.exe under runtime\ or
 * tools\). A FRIDAY.exe anywhere else holds nothing this update or build writes, so it is not listed.
 */
function runningFriday(root, deps = {}) {
  const empty = { build: [], installed: [] };
  if ((deps.platform || process.platform) !== "win32") return empty;
  const under =
    deps.processesUnder || ((dir) => require("./build-pipeline.cjs").processesUnder(dir));
  const skip = new Set([process.pid, process.ppid]);
  const read = (dir) => {
    try {
      return (under(dir) || []).filter(
        (item) =>
          item &&
          item.pid > 0 &&
          !skip.has(item.pid) &&
          !NOT_FRIDAY.test(String(item.name || "").trim()),
      );
    } catch {
      return [];
    }
  };
  // One read of the whole folder first: the usual answer (nothing runs) costs a single query.
  if (!read(root).length) return empty;
  const seen = new Set();
  const take = (dirs) => {
    const list = [];
    for (const dir of dirs) {
      for (const item of read(path.join(root, dir))) {
        if (seen.has(item.pid)) continue;
        seen.add(item.pid);
        list.push({ pid: item.pid, name: item.name, where: dir });
      }
    }
    return list;
  };
  const build = take(RUNNING_BUILD_DIRS);
  return { build, installed: take(RUNNING_INSTALLED_DIRS) };
}

/**
 * The answer of deps.isRunning as { build, installed }. An older probe answers true or false: true is the app's own
 * "running from the build output" (electron/root-update.cjs runningInside), so it reads as a build copy with no pid.
 */
function runningShape(value) {
  if (value && typeof value === "object")
    return {
      build: Array.isArray(value.build) ? value.build : [],
      installed: Array.isArray(value.installed) ? value.installed : [],
    };
  return value === true
    ? { build: [{ pid: 0, name: identity.EXECUTABLE, where: "release" }], installed: [] }
    : { build: [], installed: [] };
}

/** "FRIDAY.exe (pid 41, App)" for at most three processes, then "and N more". */
function runningLabel(list) {
  const shown = list
    .slice(0, 3)
    .map(
      (item) =>
        `${item.name}${item.pid > 0 ? ` (pid ${item.pid}${item.where ? `, ${item.where}` : ""})` : ""}`,
    );
  return list.length > 3 ? `${shown.join(", ")} and ${list.length - 3} more` : shown.join(", ");
}

/** Stops exactly these pids and their trees (taskkill /PID /T /F, as the installer and the build's clean step do). */
function stopPids(pids) {
  for (const pid of pids) {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: 15_000,
      });
    } catch {
      /* the check after the stop reports what still runs */
    }
  }
}

/**
 * A FRIDAY that runs from this folder, before anything changes. One consistent answer, never "run again" while the run
 * goes on:
 * - no build: the installed copy needs nothing (the update writes sources only); a build-output copy gets one line;
 * - a build from an interactive console: the owner is asked to close FRIDAY; yes stops exactly those pids and waits;
 * - no (or no console): a copy under release\ refuses before any change (the build would have to replace a running
 *   program); the installed copy stays open, the update and the build go on, and the line says what that means.
 * Resolves null to go on, or { refuse } with the message the caller finishes with.
 */
async function runningFridayGate({ root, options, deps, canAsk, ask, say, rows }) {
  const found = runningShape(await deps.isRunning(root));
  if (!found.build.length && !found.installed.length) return null;
  const outputs = "release\\";
  if (!options.build || options.check) {
    if (found.build.length) {
      say(
        `FRIDAY is running from the build output (${runningLabel(found.build)}). The update goes on; a build replaces ${outputs}, so FRIDAY must be closed for it (the CMD build closes it itself).`,
      );
      rows.push({
        state: "NOTICE",
        what: "FRIDAY.exe",
        detail: `running from ${outputs}; a build needs it closed`,
      });
    }
    return null;
  }
  const targets = [...found.build, ...found.installed].filter((item) => item.pid > 0);
  if (canAsk && targets.length) {
    const what = [
      found.build.length ? `replaces ${outputs}` : "",
      "refreshes files it uses (the kernel's Python packages and the llama.cpp engine under runtime\\)",
    ]
      .filter(Boolean)
      .join(" and ");
    const said = await ask(
      `FRIDAY is running (${runningLabel(targets)}). The build ${what}. Close FRIDAY now? [Y/n]`,
      { eof: null },
    );
    if (said !== null && !/^n/i.test(String(said).trim())) {
      const pids = targets.map((item) => item.pid);
      await (deps.stopPids || stopPids)(pids);
      const waitMs = deps.stopWaitMs ?? 10_000;
      const pollMs = deps.stopPollMs ?? 500;
      const started = Date.now();
      let left = pids;
      for (;;) {
        const now = runningShape(await deps.isRunning(root));
        const alive = new Set([...now.build, ...now.installed].map((item) => item.pid));
        left = pids.filter((pid) => alive.has(pid));
        if (!left.length || Date.now() - started >= waitMs) break;
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
      if (!left.length) {
        say(`FRIDAY was closed (${runningLabel(targets)}); start it again after the build.`);
        rows.push({
          state: "DONE",
          what: "FRIDAY.exe",
          detail: "closed for the build; start it again after the build",
        });
        return null;
      }
      say(`FRIDAY did not close (pid ${left.join(", ")} still runs).`);
      found.build = found.build.filter((item) => left.includes(item.pid));
      found.installed = found.installed.filter((item) => left.includes(item.pid));
    }
  }
  if (found.build.length) {
    return {
      refuse: `FRIDAY is running from ${outputs} (${runningLabel(found.build)}), and the build replaces ${outputs} (Windows will not replace a running program). Close FRIDAY (tray, Quit), then start the update again. Nothing was changed.`,
    };
  }
  if (found.installed.length) {
    say(
      `FRIDAY keeps running (${runningLabel(found.installed)}). The update and the build go on; files it holds (the kernel's Python packages, the llama.cpp engine) may stay at their current version until the next setup or build; installing the new EXE needs FRIDAY closed.`,
    );
    rows.push({
      state: "NOTICE",
      what: "FRIDAY.exe",
      detail: "running (installed copy), kept open; close it before installing",
    });
  }
  return null;
}

/**
 * Async so the update lock's heartbeat keeps ticking during a long `npm ci` or build. npm runs through win-spawn (no shell,
 * no .cmd). `extra.isCancelled` is polled: when it turns true the npm child and its tree are stopped (taskkill /T on Windows).
 */
function runNpm(args, cwd, onLine, extra = {}) {
  return new Promise((resolve) => {
    let timer = null;
    const finishWith = (code) => {
      if (timer) clearInterval(timer);
      resolve(code);
    };
    // `npm ci` on a real console runs under the live line (spinner, bar, size, idle watchdog); a cancel poll keeps the plain path.
    if (!onLine && extra.ui && args[0] === "ci" && typeof extra.isCancelled !== "function") {
      extra.ui
        .npm(args, cwd, { FRIDAY_UPDATE_LOCK_PID: String(process.pid) })
        .then(finishWith, () => finishWith(1));
      return;
    }
    try {
      // With a listener the output is captured line by line (the app's panel shows it live); from CMD it stays inherited.
      const child = winSpawn.spawnChild("npm", args, {
        cwd,
        // `extra.inherit`: the build started from CMD shows its own live console (colour, bars, progress) in this window.
        stdio: onLine && !extra.inherit ? ["ignore", "pipe", "pipe"] : "inherit",
        // The build that follows an update runs under this update's lock: it names the holder so it is not refused.
        env: { ...process.env, FRIDAY_UPDATE_LOCK_PID: String(process.pid) },
      });
      if (onLine && !extra.inherit) {
        for (const stream of [child.stdout, child.stderr]) {
          stream?.on("data", (chunk) => {
            for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) onLine(scrub(line));
          });
        }
      }
      if (typeof extra.isCancelled === "function") {
        timer = setInterval(() => {
          if (!extra.isCancelled()) return;
          clearInterval(timer);
          timer = null;
          stopTree(child);
          // A grandchild that keeps the pipes open would hold 'close' back: after a short grace the build is over for us.
          setTimeout(() => {
            for (const stream of [child.stdout, child.stderr]) stream?.destroy();
            finishWith(1);
          }, 2000).unref?.();
        }, 400);
      }
      child.on("error", () => finishWith(1));
      child.on("close", (code) => finishWith(code ?? 1));
    } catch {
      finishWith(1);
    }
  });
}

/**
 * The files SQLite keeps beside a database (write-ahead log, shared memory, rollback journal). They belong to their
 * database: SQLite deletes or empties them itself, so the data check never restores one on its own (stepVerify), and the
 * undo of a snapshot reads the same rule (scripts/update-root-snapshots.cjs).
 */
const SQLITE_SIDECAR = /-(wal|shm|journal)$/i;
const SQLITE_SIDECAR_SUFFIXES = Object.freeze(["-wal", "-shm", "-journal"]);

/** The database a sidecar path belongs to ("database/friday.sqlite3-wal" -> "database/friday.sqlite3"), or "". */
function sqliteDatabaseOf(rel) {
  const text = String(rel || "");
  return SQLITE_SIDECAR.test(text) ? text.replace(SQLITE_SIDECAR, "") : "";
}

/**
 * A process found anywhere under the FRIDAY folder that can hold files in node_modules: a Node.js runtime (node.exe of
 * runtime\node, or a node from the folder) may run a tool out of node_modules. The installed FRIDAY.exe in App or
 * TestApp (and its renderer, GPU and utility children) and the kernel's python.exe never open node_modules, so they do
 * not stop npm ci. A process whose executable is inside node_modules is counted by the node_modules scan itself.
 */
function holdsNodeModules(item) {
  return /^node(\.exe)?$/i.test(String((item && item.name) || "").trim());
}

/** True while the Node.js / npm update window of the last setup is still running. An unreadable state never stops the update. */
function toolsUpgradeOpen(deps) {
  try {
    return typeof deps.toolsUpgradePending === "function" && Number(deps.toolsUpgradePending()) > 0;
  } catch {
    return false;
  }
}

/** The build that follows an update runs in this console (its own output, bars and colours) unless the app or --json-events listens. */
function buildInCmd(options) {
  return !(options.onEvent || options.fromApp || options.jsonEvents);
}

/** Stops a child and everything it started: taskkill /T /F on Windows, a plain signal elsewhere. */
function stopTree(child) {
  try {
    if (process.platform === "win32" && child.pid) {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    /* already gone */
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** "1.3.5.7" of a config/friday-version.json (parsed), "" when it names none. */
function versionOf(v) {
  if (!v || !Number.isInteger(v.major)) return "";
  const parts = [v.major, v.minor, v.patch];
  if (v.fourPart && Number.isInteger(v.revision)) parts.push(v.revision);
  return parts.join(".");
}

/** The four-part public version the build names its installer by. */
function publicVersion(root) {
  const named = versionOf(readJson(path.join(root, "config", "friday-version.json")));
  if (named) return named;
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

/** One line, on the npm packages row: the committed lockfile is the authority; setup's newest-packages run never undoes an update. */
const LOCK_POLICY =
  "the committed package-lock.json stays the authority (setup's newest-packages run happens only inside setup)";
/** The same line when the update itself brought the lockfile to the newest stable versions (a folder without .git). */
const LOCK_POLICY_LATEST =
  "lockfile brought to newest stable inside the ranges (scripts/npm-newest.cjs), then installed with npm ci";

/** Every reason the newest-packages step stays out of a run; "" when it may run. The env wins over the folder kind. */
function latestPackagesOff(root, options, env) {
  if (options.check || options.skipDependencies) return "not on this run";
  if (env.CI || env.GITHUB_ACTIONS) return "a hosted run keeps the committed lockfile";
  if (String(env.FRIDAY_OFFLINE || "").trim() === "1") return "offline";
  if (/^(0|off|false)$/i.test(String(env.FRIDAY_SETUP_UPDATE || "").trim()))
    return "updates are off";
  const want = String(env.FRIDAY_UPDATE_LATEST || "").trim();
  if (want === "0") return "FRIDAY_UPDATE_LATEST=0";
  if (want === "1") return "";
  // A git checkout keeps the committed lockfile (the commit is the authority); a downloaded copy has no commit to follow.
  return fs.existsSync(path.join(root, ".git")) ? "git checkout" : "";
}

/**
 * The update. `options`: { root, branch, remote, check, keepLocal, discardLocal, build }.
 * Resolves `{ code, rows, snapshot }` and prints through `deps.out`.
 */
async function runUpdate(options, depsIn, ctl) {
  const deps = { ...defaultDeps(), ...depsIn };
  // A real colour console gets the coloured head, spinner, download bar and DONE rows (scripts/update-console.cjs). A test,
  // the app's panel and --json-events inject their own sink or listener and keep the plain lines.
  const consoleUi =
    depsIn.out || options.jsonEvents || options.onEvent || options.fromApp
      ? null
      : (depsIn.ui ?? liveConsole());
  if (consoleUi) {
    deps.out = consoleUi.write;
    deps.ui = consoleUi;
    if (!depsIn.runNpm) {
      deps.runNpm = (args, cwd, onLine, extra) =>
        consoleUi.quiet(() => runNpm(args, cwd, onLine, { ...extra, ui: consoleUi }));
    }
  }
  const root = path.resolve(options.root || process.cwd());
  // The repository and branch the owner connected in Settings, Updates steer the CMD run too (one folder, one source).
  const saved = readSavedSource(root);
  const branch = options.branch || saved.branch || "main";
  const expected =
    options.remote || (saved.repo ? `https://github.com/${saved.repo}` : identity.REPOSITORY);
  const followsSettings = !options.branch && !options.remote && Boolean(saved.repo || saved.branch);
  registerSecret(options.token);
  // The header is scoped to github.com; a test points deps.hosts.web at a loopback server and the scope follows it.
  const authScope =
    deps.hosts && deps.hosts.web ? `${String(deps.hosts.web).replace(/\/+$/, "")}/` : undefined;
  let authEnv = gitAuthEnv(options.token, process.env, authScope);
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
    if (consoleUi) consoleUi.step(n, TOTAL_STEPS, text);
    else say(`update ${n}/${TOTAL_STEPS}  ${text}`);
  };
  const info = (ctl.info ||= {});
  const cancelled = () =>
    typeof options.isCancelled === "function" && Boolean(options.isCancelled());
  const finish = (code, message) => {
    if (snapshot) closeSnapshot(snapshot, code, interrupted, root, info);
    if (consoleUi) consoleUi.endStep(code === 0, code);
    if (message && consoleUi && code === 0 && /^Update finished/.test(message)) {
      consoleUi.message(table.say(message, { width: deps.width(), prefix: table.PREFIX }), true);
    } else if (message) say(message);
    if (rows.length) {
      const text = table.renderTable(rows, STATE_ROWS, { width: deps.width(), unicode: false });
      deps.out(consoleUi ? consoleUi.table(text) : text);
    }
    // A plain copy: `rows` carries an own push() hook for the live events, which cannot cross to the app's worker thread.
    return { code, rows: [...rows], snapshot, message: message || "", ...info };
  };
  let snapshot = "";
  let interrupted = [];
  // What stops the run without a word of its own (updateRoot): closed like every other end, so the table is shown too.
  ctl.failed = finish;
  /**
   * A refusal after the snapshot was taken but before anything in the folder changed: your edited files go back exactly
   * as they were (from the saved copies) and the snapshot nobody needs is removed, so a refused run leaves nothing behind.
   */
  const refuseAndClean = (message, code = EXIT.REFUSED) => {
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
      return finish(code, `${message} Nothing was changed.`);
    }
    return finish(
      code,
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
  const canAsk =
    !options.fromApp &&
    !options.jsonEvents &&
    (typeof deps.canAsk === "function"
      ? deps.canAsk()
      : Boolean(process.stdin.isTTY && process.stdout.isTTY));

  /**
   * Step 7, shared by the Git route and the archive route (scripts/update-root-archive.cjs): `npm ci` when the package
   * files changed, the Python requirements noted, the shared record refreshed. Resolves the line logger the build reuses.
   */
  const stepDependencies = async (pendingSetup) => {
    step(7, "Checking dependencies");
    const logFile = path.join(snapshot, "dependencies.log");
    const addPending = (label) => {
      if (!pendingSetup.includes(label)) pendingSetup.push(label);
      if (!(ctl.pendingSetup || []).includes(label))
        ctl.pendingSetup = [...(ctl.pendingSetup || []), label];
    };
    // The newest stable versions inside package.json, before anything is installed. The lock the folder came with is kept
    // byte for byte (and saved in the snapshot): whatever goes wrong, it is what gets installed.
    const lockFile = path.join(root, "package-lock.json");
    const latest = { action: "", behind: [], kept: null };
    const restoreKept = () => {
      if (!latest.kept) return;
      try {
        if (!fs.readFileSync(lockFile).equals(latest.kept)) fs.writeFileSync(lockFile, latest.kept);
      } catch {
        try {
          fs.writeFileSync(lockFile, latest.kept);
        } catch {
          /* the committed copy stays in the snapshot */
        }
      }
    };
    // A caller that replaced npm with its own runner (a test) and gave no refresh of its own never reaches the registry: a lock
    // rewritten for packages that no real npm installs would not match anything.
    const npmStandIn = Boolean(depsIn && depsIn.runNpm && !depsIn.refreshLock);
    if (!npmStandIn && !latestPackagesOff(root, options, process.env) && fs.existsSync(lockFile)) {
      try {
        latest.kept = fs.readFileSync(lockFile);
        let result;
        try {
          result = await deps.refreshLock(root, {
            env: { ...process.env, FRIDAY_RUN_BY: "update" },
            log: (line) => {
              try {
                fs.appendFileSync(logFile, `${line}\n`);
              } catch {
                /* the rows still say what happened */
              }
            },
          });
        } catch {
          result = { action: "unchecked", behind: [] };
        }
        latest.action = String((result && result.action) || "skipped");
        latest.behind = Array.isArray(result && result.behind) ? result.behind : [];
        if (latest.action === "update") {
          try {
            if (fs.readFileSync(lockFile).equals(latest.kept)) {
              latest.action = "reuse";
            } else {
              fs.writeFileSync(path.join(snapshot, "package-lock.committed.json"), latest.kept);
              addPending("npm ci");
            }
          } catch {
            // No committed copy in the snapshot means no refreshed lock: the committed one is installed.
            restoreKept();
            latest.action = "failed";
          }
        } else if (latest.action === "unchecked" || latest.action === "failed") {
          restoreKept();
        }
      } catch {
        restoreKept();
        latest.action = "unchecked";
      }
    }
    const refreshed = latest.action === "update";
    // npm ci runs when a package file changed and node_modules was not installed from the lockfile that is in the folder
    // now (or has no record of it). A lockfile the installed packages already match is KEPT. The archive route adds
    // "npm ci" itself when node_modules is missing.
    let installState = electronModule("source-update.cjs").npmInstallState(root);
    // Setup, Doctor and the build trust the stamp node_modules/.friday-lock-sha (build-pipeline installedMatchesLock). When that
    // stamp says the installed packages are this very lockfile, the two checks must not disagree: npm ci would wipe a good node_modules.
    if (
      installState !== "match" &&
      installState !== "missing" &&
      String(process.env.FRIDAY_FORCE_NPM_CI || "") !== "1"
    ) {
      try {
        if (require("./build-pipeline.cjs").installedMatchesLock(root)) installState = "match";
      } catch {
        /* the first check stands */
      }
    }
    const packageFilesChanged = pendingSetup.includes("npm ci");
    const npmChanged = (packageFilesChanged && installState !== "match") || refreshed;
    if (packageFilesChanged && !npmChanged) {
      ctl.pendingSetup = (ctl.pendingSetup || []).filter((c) => c !== "npm ci");
    }
    const pythonChanged = pendingSetup.includes("npm run setup:python");
    const tail = [];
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
    const lockNotice =
      latest.action === "unchecked"
        ? "the npm registry could not be read, so the newest versions were not checked; the committed package-lock.json is used as it is"
        : latest.action === "failed"
          ? "the newest-packages update of package-lock.json failed; the committed package-lock.json is used as it is"
          : "";
    // On Windows a program that holds files in node_modules makes npm ci fail in the middle of its delete. It is said before
    // anything is removed. Only two kinds can hold them: a program that runs from node_modules itself (the Electron of a dev
    // run, an esbuild or rollup binary), and a Node.js run from this folder (a runtime node.exe running a tool out of
    // node_modules). The installed FRIDAY in App or TestApp, its renderer and GPU children, and the kernel's Python never
    // open node_modules, so they never stop the install (holdsNodeModules).
    const running = [];
    if (
      npmChanged &&
      !options.skipDependencies &&
      (deps.platform || process.platform) === "win32"
    ) {
      try {
        const seen = new Set();
        const modules = path.join(root, "node_modules");
        for (const dir of [modules, root]) {
          for (const item of (await deps.processesUnder(dir)) || []) {
            if (!item || seen.has(item.pid)) continue;
            if (dir === root && !holdsNodeModules(item)) continue;
            seen.add(item.pid);
            running.push(item);
          }
        }
      } catch {
        running.length = 0;
      }
    }
    if (npmChanged && running.length) {
      restoreKept();
      const first = `${running[0].name} (pid ${running[0].pid})`;
      const again = options.build ? "npm run update:root:build again (or npm ci)" : "npm ci";
      const detail =
        running.length === 1
          ? `${first} from this folder holds node_modules; close it, then run ${again}`
          : `${first} and ${running.length - 1} more from this folder hold node_modules; close them, then run ${again}`;
      rows.push({ state: "NOTICE", what: "npm packages", detail });
      info.dependencyFailed = { command: "npm ci", code: "running", tail: [detail] };
    } else if (npmChanged) {
      let code = options.skipDependencies ? 0 : await deps.runNpm(["ci"], root, onLine);
      let fellBack = false;
      if (code !== 0 && refreshed) {
        // The newest set did not install: the committed lock goes back and installs, once.
        restoreKept();
        fellBack = true;
        code = await deps.runNpm(["ci"], root, onLine);
      }
      let state = code === 0 ? "DONE" : "NOTICE";
      let detail;
      if (code !== 0) {
        detail = `sources updated, packages not installed: npm ci ended with ${code}${tail.length ? ` (${tail[tail.length - 1].slice(0, 120)})` : ""}; run npm run setup, then build again`;
      } else if (fellBack) {
        state = "NOTICE";
        detail = "newest did not install, committed lock installed instead";
      } else if (refreshed) {
        const top = latest.behind[0];
        const shown = top ? `${top.name} ${top.from} -> ${top.to}` : "package-lock.json";
        const more = latest.behind.length > 1 ? ` (+${latest.behind.length - 1} more)` : "";
        detail = `newest stable inside package.json: ${shown}${more}; installed (npm ci)`;
      } else if (lockNotice) {
        state = "NOTICE";
        detail = `${lockNotice} (installed with npm ci)`;
      } else {
        detail =
          installState === "missing"
            ? "installed from the lockfile (npm ci): node_modules was missing"
            : "installed from the lockfile (npm ci)";
      }
      rows.push({ state, what: "npm packages", detail });
      if (code !== 0) info.dependencyFailed = { command: "npm ci", code, tail: tail.slice(-20) };
      else ctl.pendingSetup = ctl.pendingSetup.filter((c) => c !== "npm ci");
    } else if (lockNotice) {
      rows.push({ state: "NOTICE", what: "npm packages", detail: lockNotice });
    } else {
      rows.push({
        state: "KEPT",
        what: "npm packages",
        detail:
          latest.action === "reuse"
            ? packageFilesChanged
              ? `lockfile unchanged for the installed packages (node_modules already matches it); ${LOCK_POLICY_LATEST}`
              : "package-lock.json already holds the newest stable versions"
            : packageFilesChanged
              ? `lockfile unchanged for the installed packages (node_modules already matches it); ${LOCK_POLICY}`
              : `lockfile unchanged; ${LOCK_POLICY}`,
      });
    }
    rows.push({
      state: pythonChanged ? "NOTICE" : "KEPT",
      what: "python packages",
      detail: pythonChanged
        ? options.build
          ? "the requirements changed; the build that starts now refreshes the Python packages (no Doctor needed)"
          : "the requirements changed; run npm run setup:python; the build refreshes the Python packages (no Doctor needed)"
        : "requirements did not change",
    });
    // Electron and the packs for the EXE are refreshed by the build itself; the update only says which inputs changed.
    if (!info.dependencyFailed) {
      let extra = [];
      try {
        extra = require("./setup-readiness.cjs").pendingRefresh({
          project: root,
          packageFilesChanged,
        });
      } catch {
        extra = [];
      }
      for (const label of extra) {
        if (!(ctl.pendingSetup || []).includes(label))
          ctl.pendingSetup = [...(ctl.pendingSetup || []), label];
        rows.push({
          state: "NOTICE",
          what: label,
          detail: options.build
            ? "inputs differ from this PC's last verdict; the build that starts now refreshes it (no Doctor needed)"
            : "inputs differ from this PC's last verdict; npm run build:win refreshes it (no Doctor needed)",
        });
      }
    }
    // node_modules now matches the package files in the folder: the readiness record of this PC takes their fingerprint, so the
    // next build does not read an install that already happened as a changed dependency set.
    if (!info.dependencyFailed && !options.skipDependencies) {
      try {
        require("./setup-readiness.cjs").rerecordPackages({ project: root });
      } catch {
        /* the build refreshes the packages itself */
      }
    }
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
    //
    // A SQLite -wal, -shm or -journal belongs to its database: SQLite itself deletes it on a clean close and empties the
    // -wal on a checkpoint, so a sidecar that went missing or empty is a live write. It is never put back on its own: an
    // older -wal next to a newer database replays stale pages over newer ones (newer chats and memory lost, forgotten items
    // back) and nothing flags it. A database that went missing or empty is put back together with the sidecars of the same
    // snapshot, and any live sidecar of it is moved into the snapshot first, so the pair is always from one moment.
    const bad = [];
    const restored = [];
    const liveChanged = [];
    const setAside = [];
    const listed = new Map(manifest.files.map((item) => [item.path, item]));
    const nowOf = (item) => after.areas[item.area]?.files.get(item.path);
    const putBack = (rel) => {
      const dest = path.join(root, ...rel.split("/"));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const from = path.join(filesDir, ...rel.split("/"));
      try {
        fs.copyFileSync(from, dest);
      } catch {
        fs.chmodSync(dest, 0o666); // a read-only file that changed is put back too
        fs.copyFileSync(from, dest);
      }
    };
    for (const item of manifest.files) {
      const now = nowOf(item);
      // The update's own record, lock, baseline and working files are written by this run, never a live write.
      const own = isEngineOwned(item.path);
      const missing = !now;
      const truncated = Boolean(now) && item.size > 0 && now.size === 0;
      if (!missing && !truncated) {
        const same = now.size === item.size && (item.sha256 ? now.sha256 === item.sha256 : true);
        if (!same && !own) liveChanged.push(item.path);
        continue;
      }
      const database = sqliteDatabaseOf(item.path);
      const dbItem = database ? listed.get(database) : undefined;
      if (database && (dbItem || after.areas[item.area]?.files.has(database))) {
        // A sidecar of a database: a live write, or (when the database itself is put back) handled with it below.
        const dbNow = dbItem ? nowOf(dbItem) : undefined;
        const dbDamaged = Boolean(dbItem) && (!dbNow || (dbItem.size > 0 && dbNow.size === 0));
        if (!dbDamaged) liveChanged.push(item.path);
        continue;
      }
      bad.push(item.path);
      if (item.copied) {
        try {
          // A database goes back only with its own sidecars from the same snapshot. A live sidecar of it is moved into the
          // snapshot's set-aside/ folder first (the same folder the Undo uses: kept, never deleted); when one cannot be
          // moved, the ones already moved go back where they were and the database is not put back beside them.
          const moved = [];
          try {
            for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
              const sidecar = `${item.path}${suffix}`;
              const live = path.join(root, ...sidecar.split("/"));
              if (!fs.existsSync(live)) continue;
              let aside = path.join(snapshot, "set-aside", ...sidecar.split("/"));
              for (let i = 1; fs.existsSync(aside); i += 1) {
                aside = path.join(snapshot, "set-aside", ...`${sidecar}.${i}`.split("/"));
              }
              fs.mkdirSync(path.dirname(aside), { recursive: true });
              fs.renameSync(live, aside);
              moved.push({ sidecar, live, aside });
            }
          } catch (error) {
            for (const back of moved.reverse()) {
              try {
                fs.renameSync(back.aside, back.live);
              } catch {
                setAside.push(back.sidecar); // it stays in the snapshot, never deleted
              }
            }
            throw error;
          }
          for (const back of moved) setAside.push(back.sidecar);
          putBack(item.path);
          restored.push(item.path);
          for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
            const sidecar = listed.get(`${item.path}${suffix}`);
            if (!sidecar || !sidecar.copied) continue;
            try {
              putBack(sidecar.path);
              restored.push(sidecar.path);
            } catch {
              /* the database alone opens; its snapshot copy of the sidecar stays in the snapshot */
            }
          }
        } catch {
          /* reported below */
        }
      }
    }
    info.liveChanged = liveChanged;
    // A live store (downloads, logs, caches, models, installations) is reported only for a file that was there before and
    // changed or went missing without this update writing it. New files (npm, a download, the engine's own log) are not.
    // Each area is compared by its tier: a "names" area by a missing name, a "stat" area by size and modified time.
    const driftFiles = {};
    for (const a of Object.keys(beforeCounts)) {
      if (before.areas[a].copy) continue;
      const tier = before.areas[a].verify;
      for (const [rel, was] of before.areas[a].files) {
        if (isEngineOwned(rel)) continue;
        const now = after.areas[a]?.files.get(rel);
        const differs =
          !now ||
          (tier !== "names" &&
            (now.size !== was.size ||
              (tier === "stat"
                ? now.mtimeMs !== was.mtimeMs
                : Boolean(was.sha256) && now.sha256 !== was.sha256)));
        if (differs) (driftFiles[a] ||= []).push(rel);
      }
    }
    const drift = Object.keys(driftFiles);
    if (bad.length) {
      rows.push({
        state: "FAILED",
        what: "your data",
        detail: `${bad.length} file(s) differed: ${bad.slice(0, 6).join(", ")}; ${restored.length} restored from the snapshot`,
      });
      if (setAside.length) {
        rows.push({
          state: "NOTICE",
          what: "database working files",
          detail: `${table.countText(setAside.length, "file")} of another moment moved to ${posix(path.relative(root, path.join(snapshot, "set-aside")))} (kept, not deleted): ${setAside.slice(0, 4).join(", ")}`,
        });
      }
      info.setAside = setAside;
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
        detail: `${drift.map((a) => `${a} (${driftFiles[a].slice(0, 3).join(", ")})`).join(", ")} changed while this ran (the app or a download is writing); nothing here was touched by the update`,
      });
    }

    // What this update brought and what of his stayed, in plain words, for the table and for FRIDAY (update-summary.cjs).
    if (ctl.changes) {
      try {
        const words = require("./update-summary.cjs");
        const summary = words.describe({
          ...ctl.changes,
          at: deps.now().toISOString(),
          dataFiles: protectedCount,
        });
        words.save(root, summary);
        rows.push(...words.rowsOf(summary, { builds: Boolean(options.build) }));
        info.summary = summary;
      } catch {
        /* the update itself is done; only its words are missing */
      }
    }

    const exe = `release\\FRIDAY-Setup-${publicVersion(root)}.exe`;
    const setupFailed = Boolean(info.dependencyFailed);
    // npm ci did not run because a program held node_modules: closing it and running npm ci is the whole repair.
    const heldOpen = setupFailed && info.dependencyFailed.code === "running";
    const left = Array.isArray(ctl.pendingSetup) ? ctl.pendingSetup : [];
    const pythonLeft = left.includes("npm run setup:python");
    rows.push({
      state: setupFailed ? "NOTICE" : "DONE",
      what: "next",
      detail: setupFailed
        ? heldOpen
          ? "close the program named above, then npm ci (the packages did not install), then npm run build:win"
          : "npm run setup (the packages did not install), then npm run build:win"
        : options.build
          ? "building now with npm run build:win"
          : pythonLeft
            ? "npm run setup:python (or npm run build:win, which runs setup first)"
            : "npm run build:win",
    });
    // With the packages missing there is no build to run, so no installer row is promised.
    if (!setupFailed) {
      rows.push({
        state: "DONE",
        what: "then",
        detail: `run ${exe} over your old install, in the same FRIDAY folder (your data stays)`,
      });
    }
    const needs = Array.isArray(info.needsYou) ? info.needsYou : [];
    // An installed FRIDAY that is older than this folder is said once; the build that follows makes it current.
    const older = options.build ? "" : updateRecord.staleLine({ root });
    // With --build the build that follows does that work itself, so it is not listed as still to do.
    const todo = left.length && !options.build ? ` Still to do: ${left.join(", ")}.` : "";
    const closing = needs.length
      ? `Update finished, but ${needs.length} of your edits need you: ${needs.slice(0, 6).join(", ")}${needs.length > 6 ? ", ..." : ""}.`
      : "Update finished.";
    const result = finish(EXIT.OK, `${closing}${older ? ` ${older}.` : ""}${todo}`);
    if (options.build && setupFailed) {
      // A build on top of missing packages fails later and louder: it is not started, and the code says why.
      say(
        heldOpen
          ? "The build was not started because npm ci could not run: a program from this folder holds node_modules. Close it, then run npm run update:root:build again (or npm ci, then npm run build:win)."
          : "The build was not started because npm ci failed. Run npm run setup, then npm run update:root:build (or npm run build:win).",
      );
      return { ...result, code: EXIT.SETUP_PENDING };
    }
    if (options.build) {
      ctl.record();
      deps.ui?.done?.();
      say("Starting the build (npm run build:win).");
      const buildTail = [];
      const code = await deps.runNpm(
        ["run", "build:win"],
        root,
        (line) => {
          buildTail.push(String(line).slice(0, 300));
          if (buildTail.length > 40) buildTail.shift();
          if (onLine) onLine(line);
        },
        { isCancelled: options.isCancelled, inherit: buildInCmd(options) },
      );
      // The sources are new whatever the build did: say so structurally, so no one reads a failed build as "nothing changed".
      // The build's own exit code stays in buildCode; the update's code is BUILD_FAILED, so a build that ended with 1..7
      // is never read as one of the update's own codes (failed before any change, refused, ...).
      Object.assign(info, {
        built: code === 0,
        buildCode: code,
        buildLogTail: buildTail.slice(-20),
        phase: code === 0 ? info.phase : "sources-updated-build-failed",
      });
      if (code !== 0) {
        say(
          `The folder was updated, but the build failed (exit ${code}). Your installed FRIDAY and your data are unchanged. Fix the build output above, then run npm run build:win.`,
        );
      }
      return { ...result, ...info, code: code === 0 ? EXIT.OK : EXIT.BUILD_FAILED };
    }
    return result;
  };

  /**
   * Parts of a checkout that a plain fast-forward does not carry: submodules are brought to the new commit, a large-file
   * (LFS) tree is named, a sparse checkout is said. All are notices; none stops the update.
   */
  const sideTrees = async (touched) => {
    if (fs.existsSync(path.join(root, ".gitmodules"))) {
      const sub = await runGitAsync(root, ["submodule", "update", "--init", "--recursive"], {
        timeout: FETCH_TIMEOUT_MS,
        env: authEnv,
      });
      rows.push({
        state: sub.status === 0 ? "DONE" : "NOTICE",
        what: "submodules",
        detail:
          sub.status === 0
            ? "brought to the commits this update names"
            : `not updated (${sub.stderr.trim().split(/\r?\n/)[0] || "git failed"}); run git submodule update --init --recursive`,
      });
    }
    const attributes = fs.existsSync(path.join(root, ".gitattributes"))
      ? fs.readFileSync(path.join(root, ".gitattributes"), "utf8")
      : "";
    if (/filter=lfs/.test(attributes)) {
      rows.push({
        state: "NOTICE",
        what: "large files",
        detail: "this repository uses Git LFS; run git lfs pull to fetch its large files",
      });
    }
    if (git(["config", "--get", "core.sparseCheckout"]).stdout.trim() === "true") {
      rows.push({
        state: "NOTICE",
        what: "sparse checkout",
        detail: `this folder is a sparse checkout; ${table.countText(touched.length, "changed file")} outside it are not written (git sparse-checkout list shows what is in)`,
      });
    }
  };

  // 1. The folder.
  step(1, `Checking ${root}`);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return finish(EXIT.REFUSED, `${root} is not a folder, so nothing was changed.`);
  }
  // The Node.js / npm update window that setup opens replaces node.exe and npm: npm ci and the build on a Node.js that is
  // being replaced can stop halfway through the delete of node_modules. The update waits for nothing (it runs on node.exe
  // itself, which would hold the window back) and changes nothing until that window is done. A check changes nothing.
  if (!options.check && toolsUpgradeOpen(deps)) {
    return finish(
      EXIT.REFUSED,
      "The Node.js / npm update window from the last setup is still open: answer its Windows prompt and wait until it says it is done (or close it), then run the update again. Nothing was changed.",
    );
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
  const remoteList = git(["remote", "-v"]);
  if (remoteList.status !== 0) {
    if (DUBIOUS.test(remoteList.stderr)) {
      info.needsTrust = true;
      return finish(EXIT.REFUSED, dubiousAdvice(root, options.fromApp));
    }
    return finish(
      EXIT.REFUSED,
      `Git could not read this folder's remote, so nothing was changed. Git says: ${remoteList.stderr.trim().split(/\r?\n/).slice(0, 3).join(" | ") || "no message"}.`,
    );
  }
  const remotes = parseRemotes(remoteList.stdout);
  if (!remotes.length) {
    return finish(
      EXIT.REFUSED,
      "This checkout has no remote named origin, so nothing was changed.",
    );
  }
  if (options.remoteName && !remotes.some((r) => r.name === options.remoteName)) {
    return finish(
      EXIT.REFUSED,
      `This checkout has no remote named ${options.remoteName} (it has ${remotes.map((r) => r.name).join(", ")}), so nothing was changed.`,
    );
  }
  // The remote is chosen by what it points at, not by its name: a renamed clone (upstream, github) is the same repository.
  const remote = selectRemote(remotes, expected, options.remoteName);
  if (!remote) {
    const first = remotes.find((r) => r.name === "origin") || remotes[0];
    info.remoteMismatch = { origin: scrub(first.url.trim()), expected };
    if (remotes.length === 1 && first.name === "origin") {
      return finish(
        EXIT.REFUSED,
        `origin is ${scrub(first.url.trim())}, not ${expected}. Nothing was changed. Use --remote <url> only when this fork is the one you mean.`,
      );
    }
    return finish(
      EXIT.REFUSED,
      `None of this folder's remotes points at ${expected} (${remotes.map((r) => `${r.name}: ${scrub(r.url.trim())}`).join("; ")}). Nothing was changed. Use --remote <url> when one of them is the repository you mean, or --remote-name <name> to pick it.`,
    );
  }
  info.remote = normalizeRemote(remote.url);
  info.remoteName = remote.name;
  if (followsSettings) {
    say(`Following ${saved.repo || expected} branch ${branch} as connected in Settings, Updates.`);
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
  // A FRIDAY that runs from this folder is settled before the lock and the snapshot, while nothing has changed yet.
  const runningGate = await runningFridayGate({
    root,
    options,
    deps,
    canAsk,
    // The question is never drawn over by the live spinner of a real console.
    ask: (...args) => {
      const askFn = deps.ask || require("./update-root-archive.cjs").askLine;
      return deps.ui && deps.ui.quiet ? deps.ui.quiet(() => askFn(...args)) : askFn(...args);
    },
    say,
    rows,
  });
  if (runningGate) return finish(EXIT.REFUSED, runningGate.refuse);
  // One update at a time on this folder, whichever way it runs (this script, the app, the assistant's own change). A check
  // changes nothing, so it never waits for the lock.
  if (!options.check) {
    const lock = updateRecord.acquireUpdateLock(root, options.by === "in-app" ? "in-app" : "cmd");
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
  const before = inventory(root, { tracked, untracked, tick: () => ctl.lock?.touch() });
  const beforeCounts = countsOf(before);
  const protectedCount = Object.values(beforeCounts).reduce((a, b) => a + b, 0);
  say(
    `${table.countText(protectedCount, "file")} of yours found in ${Object.values(beforeCounts).filter(Boolean).length} places.`,
  );

  // 3. Fetch and compare.
  step(3, `Fetching ${branch} from GitHub`);
  const remoteName = remote.name;
  // owner/name for the token check: github.com, or the host a test points deps.hosts.web at.
  const tokenRepo = (() => {
    const hit = githubRepoOf(remote.url);
    if (hit) return hit;
    if (!(deps.hosts && deps.hosts.web)) return "";
    const web = normalizeRemote(deps.hosts.web);
    const mine = normalizeRemote(remote.url);
    return mine.startsWith(`${web}/`) ? mine.split("/").slice(-2).join("/") : "";
  })();
  const refspec = `+refs/heads/${branch}:refs/remotes/${remoteName}/${branch}`;
  let tokenNow = String(options.token || "");
  const fetchArgsFor = () => {
    const plan = fetchPlan(remote, tokenNow);
    return {
      plan,
      args: [
        "-c",
        "http.lowSpeedLimit=1000",
        "-c",
        "http.lowSpeedTime=60",
        "fetch",
        "--no-tags",
        "--progress",
        plan.from,
        refspec,
      ],
    };
  };
  const adviceOptions = () => ({
    app: Boolean(options.fromApp),
    hadToken: Boolean(tokenNow),
    root,
    ssh: fetchArgsFor().plan.ssh && !tokenNow,
  });
  const fetchOptions = {
    timeout: FETCH_TIMEOUT_MS,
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
  const doFetch = () => runGitAsync(root, fetchArgsFor().args, { ...fetchOptions, env: authEnv });
  let fetched = await doFetch();
  // A missing branch or a missing credential does not change on a second try; a network blip may (after a short wait).
  if (fetched.status !== 0 && !fetchFailureAdvice(fetched.stderr, branch, adviceOptions())) {
    await (deps.sleep || ((ms) => new Promise((done) => setTimeout(done, ms))))(RETRY_WAIT_MS);
    fetched = await doFetch();
  }
  // A private repository from a console: the owner's own read-only token, typed hidden, kept in memory for this run only.
  if (
    fetched.status !== 0 &&
    !cancelled() &&
    authFailure(fetched.stderr) &&
    canAsk &&
    !options.token &&
    tokenRepo &&
    gitSupportsConfigEnv(version.stdout)
  ) {
    const archive = require("./update-root-archive.cjs");
    const askSecret = deps.askHidden || archive.askHidden;
    const repo = tokenRepo;
    const note = (text) => deps.out(scrub(text));
    note(
      fetchArgsFor().plan.ssh
        ? `GitHub did not accept the ssh key of this computer for ${repo}. A read-only token can be used instead (https, in memory only).`
        : `GitHub shows no access to ${repo} without a sign-in (it is private, or the name is wrong).`,
    );
    note(
      "         Create one at https://github.com/settings/personal-access-tokens/new : this repository only, Contents: Read-only (a classic token needs the repo scope).",
    );
    for (let tries = 0; tries < TOKEN_TRIES && fetched.status !== 0; tries += 1) {
      const typed = await askSecret(
        "Paste a read-only token for this repository (hidden, used in memory only, never saved) or press Enter to stop:",
      );
      if (typed === null) return finish(EXIT.CANCELLED, "Stopped. Nothing was changed.");
      if (!typed) return finish(EXIT.CANCELLED, "No token was given. Nothing was changed.");
      registerSecret(typed);
      const probe = await archive.probeToken({
        repo,
        token: typed,
        hosts: deps.hosts || {},
        fetchImpl: deps.fetch || globalThis.fetch,
      });
      if (!probe.ok) {
        note(probe.message);
        continue;
      }
      tokenNow = typed;
      authEnv = gitAuthEnv(typed, process.env, authScope);
      fetched = await doFetch();
      if (fetched.status !== 0 && !authFailure(fetched.stderr)) break;
      if (fetched.status !== 0) {
        note(`GitHub did not accept that token for the fetch of ${repo}.`);
        tokenNow = "";
        authEnv = gitAuthEnv(options.token, process.env, authScope);
      }
    }
    if (fetched.status !== 0 && authFailure(fetched.stderr)) {
      return finish(EXIT.FAILED, "The token was not accepted three times. Nothing was changed.");
    }
  }
  if (fetched.status !== 0 && cancelled()) return stopIfCancelled();
  if (fetched.status !== 0) {
    const advice = fetchFailureAdvice(fetched.stderr, branch, adviceOptions());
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
  const target = `refs/remotes/${remoteName}/${branch}`;
  const head = git(["rev-parse", "HEAD"]).stdout.trim();
  const upstream = git(["rev-parse", target]).stdout.trim();
  const short = (sha) => sha.slice(0, 8);
  info.branch = branch;
  info.from = head;
  info.to = upstream;
  /**
   * Already on the newest commit: nothing changes. With --build the EXE is still built, and the outcome is structured the
   * same way as after a real update (built, buildCode, buildLogTail), so no one reads a failed build as "up to date, fine".
   */
  const upToDate = async () => {
    const closing =
      `Already up to date. Nothing was changed.${options.build ? "" : ` ${updateRecord.staleLine({ root })}`}`.trim();
    if (!options.build || options.check) return finish(EXIT.OK, closing);
    deps.ui?.done?.();
    say("Starting the build (npm run build:win).");
    const tail = [];
    const code = await deps.runNpm(
      ["run", "build:win"],
      root,
      (line) => {
        tail.push(String(line).slice(0, 300));
        if (tail.length > 40) tail.shift();
        if (ctl.lock) ctl.lock.touch();
      },
      { isCancelled: options.isCancelled, inherit: buildInCmd(options) },
    );
    Object.assign(info, { built: code === 0, buildCode: code, buildLogTail: tail.slice(-20) });
    rows.push({
      state: code === 0 ? "DONE" : "FAILED",
      what: "build",
      detail: code === 0 ? "npm run build:win finished" : `npm run build:win ended with ${code}`,
    });
    const result = finish(
      EXIT.OK,
      code === 0
        ? "Already up to date. The build finished."
        : `Already up to date. The build failed (exit ${code}); the sources were not changed.`,
    );
    return { ...result, code: code === 0 ? EXIT.OK : EXIT.BUILD_FAILED };
  };
  if (head === upstream) {
    info.upToDate = true;
    rows.push({ state: "KEPT", what: "sources", detail: `already up to date at ${short(head)}` });
    return upToDate();
  }
  const upstreamKnown = git(["merge-base", "--is-ancestor", upstream, "HEAD"]).status === 0;
  if (upstreamKnown) {
    info.upToDate = true;
    rows.push({
      state: "KEPT",
      what: "sources",
      detail: `already contains ${short(upstream)} (your commits are ahead)`,
    });
    return upToDate();
  }
  const fastForward = git(["merge-base", "--is-ancestor", "HEAD", upstream]).status === 0;
  // Both sides moved: refused by default; --merge or --rebase (or the console question) joins them with git itself.
  let joinMode = "";
  let divergedMessage = "";
  let compareFrom = "HEAD";
  if (!fastForward) {
    const base = git(["merge-base", "HEAD", upstream]);
    compareFrom = base.status === 0 && base.stdout.trim() ? base.stdout.trim() : "";
    joinMode = options.rebase ? "rebase" : options.merge ? "merge" : "";
    if (!joinMode && canAsk && !options.check && compareFrom) {
      const archive = require("./update-root-archive.cjs");
      const ask = deps.ask || archive.askLine;
      deps.out(
        scrub(
          `${table.PREFIX} Your commits and GitHub's both moved (local ${short(head)}, GitHub ${short(upstream)}).`,
        ),
      );
      deps.out(
        "         1  Merge GitHub into this branch (a merge commit; your commits stay as they are)",
      );
      deps.out("         2  Rebase your commits on top of GitHub");
      deps.out("         3  Stop, change nothing");
      for (let tries = 0; tries < 3 && !joinMode; tries += 1) {
        const answer = String((await ask("Choose 1, 2 or 3:")) || "")
          .trim()
          .toLowerCase();
        if (["1", "m", "merge"].includes(answer)) joinMode = "merge";
        else if (["2", "r", "rebase"].includes(answer)) joinMode = "rebase";
        else if (["3", "s", "stop", ""].includes(answer)) break;
      }
    }
    // What each side holds that the other lacks, for the panel's choice (read-only, no choice is made for the owner).
    const count = (range) => Number(git(["rev-list", "--count", range]).stdout.trim()) || 0;
    info.diverged = { local: count(`${upstream}..HEAD`), remote: count(`HEAD..${upstream}`) };
    if (!joinMode || !compareFrom) {
      const message = [
        "Your commits and GitHub's both moved, so a safe fast-forward is not possible. Nothing was changed. Choose one:",
        "  1. Run again with --merge: GitHub is merged into this branch, your commits stay (a safety copy of them is kept under refs/friday/).",
        "  2. Run again with --rebase: your commits are replayed on top of GitHub.",
        `  3. Clone ${identity.REPOSITORY}.git into a new folder, copy conversations, brain-data, memory and database from this one into it, and use the new folder.`,
        "A conflict is aborted by git itself and leaves the folder as it was.",
      ].join("\n");
      rows.push({
        state: "NEEDS YOU",
        what: "history",
        detail: `local ${short(head)} and GitHub ${short(upstream)} diverged`,
      });
      if (!(options.check && compareFrom)) return finish(EXIT.DIVERGED, message);
      // A preview goes on read-only, so the answer carries what a merge or a rebase would change and which edits overlap.
      divergedMessage = message;
    } else {
      // Git needs YOUR identity to write the merge or the rebased commits; none is invented.
      const who = git(["-c", "user.useConfigOnly=true", "var", "GIT_COMMITTER_IDENT"]);
      if (who.status !== 0) {
        return finish(
          EXIT.REFUSED,
          `Git has no user.name and user.email for this folder, so it cannot write a ${joinMode}. Set them (git config --global user.name "Your Name", git config --global user.email "you@example.com"), then run this again. Nothing was changed.`,
        );
      }
      info.join = joinMode;
      rows.push({
        state: "NOTICE",
        what: "history",
        detail: `local ${short(head)} and GitHub ${short(upstream)} diverged; they will be joined by a ${joinMode}`,
      });
    }
  }
  const names = changedNames(root, compareFrom, target);
  if (!names) {
    return finish(
      EXIT.FAILED,
      "Git could not list what the update changes, so nothing was changed. Run this again.",
    );
  }
  const ahead = git(["rev-list", "--count", `HEAD..${target}`]).stdout.trim();
  info.commitsAhead = Number(ahead) || 0;
  info.changedFiles = changedStatus(root, compareFrom, target);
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
  // config/wheelhouse.lock.json is the same kind of file: setup and the build write it (the Windows wheel closure), so it is
  // treated the same way.
  const isMachineLock = (rel) =>
    rel === "package-lock.json" || rel === "config/wheelhouse.lock.json";
  const lockGenerated = localChanged.filter(isMachineLock);
  localChanged = localChanged.filter((rel) => !isMachineLock(rel));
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
  // A merge or a rebase is done by git on a tree it can trust: edits to files the update also changes (merge), or any edit
  // (rebase), go back to the commit first (--discard-local, the patch is saved), never into a three-way guess.
  if (
    joinMode &&
    !options.check &&
    !options.discardLocal &&
    ((joinMode === "rebase" && localChanged.length) || (joinMode === "merge" && overlap.length))
  ) {
    const which = joinMode === "rebase" ? localChanged : overlap;
    rows.push({
      state: "NEEDS YOU",
      what: "local changes",
      detail: `${which.length} tracked file(s) in the way of the ${joinMode}: ${which.slice(0, 6).join(", ")}`,
    });
    return finish(
      EXIT.REFUSED,
      `You edited tracked files that a ${joinMode} cannot carry over, so nothing was changed. Commit them (git commit), or run again with --discard-local (restores exactly those files after the patch is saved).`,
    );
  }
  if (options.check && localChanged.length && !options.keepLocal && !options.discardLocal) {
    // A preview never refuses for your edits: it says what would happen and which flag the real run needs.
    rows.push({
      state: "NOTICE",
      what: "local changes",
      detail: `${localChanged.length} tracked file(s) edited by you, ${overlap.length} of them also change upstream (${(overlap.length ? overlap : localChanged).slice(0, 4).join(", ")}); the real run needs --keep-local (keeps them) or --discard-local (restores them, the patch is saved first)`,
    });
  } else if (localChanged.length && !options.keepLocal && !options.discardLocal) {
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
      detail: `${short(head)} -> ${short(upstream)}${joinMode ? ` by a ${joinMode}` : ""}, ${names.length} file(s) would change; nothing was changed`,
    });
    rows.push({
      state: "KEPT",
      what: "your data",
      detail: `${table.countText(protectedCount, "file")} would stay as they are`,
    });
    if (!latestPackagesOff(root, {}, process.env)) {
      rows.push({
        state: "KEPT",
        what: "npm packages",
        detail:
          "would update: package-lock.json would be brought to the newest stable versions inside package.json; nothing was changed",
      });
    }
    if (divergedMessage) return finish(EXIT.DIVERGED, divergedMessage);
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
  const copiedAreas = copyAreas(root, before, filesDir, manifest);
  const { copiedFiles, copiedBytes } = copiedAreas;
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
  // Before a merge or a rebase your commits get a name of their own, so nothing git does can lose them.
  if (joinMode) {
    info.safetyRef = `refs/friday/pre-update-${stamp(deps.now())}`;
    const made = git(["update-ref", info.safetyRef, head]);
    if (made.status !== 0) {
      return finish(
        EXIT.FAILED,
        `A safety reference for your commits could not be written (${made.stderr.trim().split(/\r?\n/)[0] || "no message"}), so nothing was changed.`,
      );
    }
    manifest.safetyRef = info.safetyRef;
    manifest.join = joinMode;
  }
  fs.writeFileSync(path.join(snapshot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  rows.push({
    state: "DONE",
    what: "snapshot",
    detail: `${table.countText(copiedFiles, "file")} (${table.formatBytes(copiedBytes)}) copied to ${posix(path.relative(root, snapshot))}; the rest is counted`,
  });
  if (copiedAreas.failed) {
    rows.push({
      state: "NOTICE",
      what: "snapshot",
      detail: `${table.countText(copiedAreas.failed, "data file")} could not be copied (locked or unreadable); ${copiedAreas.failed === 1 ? "it stays" : "they stay"} in place untouched`,
    });
  }
  rows.push(...tooBigRows(copiedAreas));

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
        `${lockGenerated.join(" and ")} could not be put back (${lockBack.stderr.trim()}). Nothing else was changed; your copy is in ${posix(path.relative(root, snapshot))}.`,
      );
    }
    for (const rel of lockGenerated) {
      rows.push({
        state: "DONE",
        what: rel,
        detail: "refreshed by setup, restored to the new commit (the copy is in the snapshot)",
      });
    }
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
  const heldBack = options.keepLocal && !options.discardLocal && !joinMode ? overlap : [];
  if (heldBack.length) {
    const back = git(["checkout", "HEAD", "--", ...heldBack]);
    if (back.status !== 0) {
      return refuseAndClean(
        `Your edited files that the update also changes could not be set aside (${back.stderr.trim().split(/\r?\n/)[0] || "no message"}). Nothing was changed.`,
      );
    }
  }
  const applyArgs = !joinMode
    ? ["merge", "--ff-only", target]
    : joinMode === "merge"
      ? ["-c", "user.useConfigOnly=true", "merge", "--no-edit", target]
      : ["-c", "user.useConfigOnly=true", "rebase", target];
  // A file held open (FRIDAY.exe, an editor, antivirus) can stop git in the middle of the checkout: what it had already
  // changed and is not an edit of yours goes back to the commit, with git itself.
  const putBackHalf = () => {
    const half = halfApplied(
      splitZ(git(["diff", "--name-only", "--no-renames", "-z", "HEAD"]).stdout),
      localChanged,
    );
    let putBack = 0;
    if (half.length) {
      putBack = git(["checkout", "HEAD", "--", ...half]).status === 0 ? half.length : 0;
    }
    return { half, putBack };
  };
  let merged = git(applyArgs);
  // A file another program holds for a moment (a scanner, the indexer, an editor) is waited for: for the plain
  // fast-forward what git had changed goes back to the commit, and the step is tried again after a short wait. A merge or a
  // rebase is never retried: git's own --abort below is its way back.
  for (const wait of joinMode ? [] : GIT_BUSY_WAITS_MS) {
    if (merged.status === 0 || !GIT_BUSY.test(merged.stderr)) break;
    const { half, putBack } = putBackHalf();
    if (half.length && !putBack) break;
    await (deps.sleep || ((ms) => new Promise((done) => setTimeout(done, ms))))(wait);
    merged = git(applyArgs);
  }
  if (merged.status !== 0) {
    rows.push({ state: "FAILED", what: "sources", detail: "the update was not applied" });
    const first = merged.stderr.trim().split(/\r?\n/).slice(0, 4).join(" | ");
    if (joinMode) {
      // git's own way back: nothing but --abort (never reset, clean or stash).
      git([joinMode, "--abort"]);
      const back = git(["rev-parse", "HEAD"]).stdout.trim();
      info.aborted = true;
      const clean = back === head;
      return refuseAndClean(
        `The ${joinMode} stopped (${first || "a conflict"}) and was aborted${clean ? ", so the folder is as it was" : `; HEAD is ${short(back)}, not ${short(head)}: check git status`}. Your commits are also kept as ${info.safetyRef}. Use --${joinMode === "merge" ? "rebase" : "merge"}, or resolve it by hand.`,
        EXIT.DIVERGED,
      );
    }
    const { half, putBack } = putBackHalf();
    info.restoredAfterFailure = half.slice(0, 50);
    return refuseAndClean(
      `Git could not apply the update${putBack ? ` and stopped part-way; ${putBack} file(s) it had already changed were put back to the commit` : " and left the folder as it was"}: ${first}. If a file is open in another program, close FRIDAY from the tray and any editor, then run this again; or run with --discard-local, or merge by hand.`,
    );
  }
  info.phase = "applied";
  const versionBefore = (() => {
    try {
      return versionOf(JSON.parse(git(["show", `${head}:config/friday-version.json`]).stdout));
    } catch {
      return "";
    }
  })();
  ctl.localChanged = localChanged;
  const after = joinMode ? git(["rev-parse", "HEAD"]).stdout.trim() : upstream;
  const touched = joinMode ? changedNames(root, head, "HEAD") || names : names;
  rows.push({
    state: "UPDATED",
    what: "sources",
    detail: `${short(head)} -> ${short(after)}${joinMode ? ` (${joinMode})` : ""}, ${table.countText(touched.length, "file")} changed`,
  });
  // The shared record is written the moment the sources moved, whatever the later steps end with.
  const pendingSetup = [
    ...(touched.some((n) => n === "package.json" || n === "package-lock.json") ? ["npm ci"] : []),
    ...(touched.some((n) => /(^|\/)requirements[^/]*\.txt$/.test(n))
      ? ["npm run setup:python"]
      : []),
  ];
  ctl.pendingSetup = pendingSetup;
  ctl.record();
  await sideTrees(touched);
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
  const states = changedStatus(root, head, "HEAD", Infinity);
  const named = (state) => states.filter((one) => one.state === state).map((one) => one.path);
  const shown = (at, rel) => {
    const out = git(["show", `${at}:${rel}`]);
    return out.status === 0 ? out.stdout : "";
  };
  ctl.changes = {
    route: "git",
    from: head,
    to: after,
    version: { from: versionBefore, to: publicVersion(root) },
    added: named("added"),
    changed: named("modified"),
    removed: named("removed"),
    readOld: (rel) => shown(head, rel),
    readNew: (rel) => shown("HEAD", rel),
    edited: {
      kept:
        options.discardLocal && !options.keepLocal
          ? []
          : localChanged.filter((rel) => !needsYou.includes(rel)),
      replaced: options.discardLocal && !options.keepLocal ? localChanged : needsYou,
    },
  };
  // Git lays down what the commit holds; a file in a place of his is a fault of that version, and he is told.
  const place = electronModule("source-update.cjs").placementOf(root);
  const misplaced = ctl.changes.added.filter((rel) => !place(rel).ok);
  if (misplaced.length) {
    rows.push({
      state: "NOTICE",
      what: "your folders",
      detail: `this version brought ${table.countText(misplaced.length, "file")} into places that are yours; nothing of yours was replaced: ${misplaced.slice(0, 4).join(", ")}`,
    });
  }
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
      // A name the new .gitignore hides is as much his as before: what was measured then is measured again.
      const still = untracked.filter((name) => !trackedAfter.has(name) && occupies(root, name));
      return inventory(root, {
        tracked: trackedAfter,
        untracked: [...new Set([...untrackedAfter, ...still])],
        tick: () => ctl.lock?.touch(),
      });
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
  } catch (error) {
    const why = DISK_TROUBLE[error?.code];
    if (!why || !ctl.failed) throw error;
    return ctl.failed(
      EXIT.FAILED,
      `The update stopped: ${why} (${scrub(String(error.message || error))}). Your data was not touched. Then run npm run update:root again: it puts back what was half done and goes on.`,
    );
  } finally {
    if (ctl.lock) ctl.lock.release();
  }
}

const HELD =
  "another program holds a file; close FRIDAY, editors and the antivirus scan of this folder";
const DISK_TROUBLE = {
  ENOSPC: "the disk is full; make some room on it",
  EDQUOT: "the disk is full; make some room on it",
  EROFS: "the disk is read-only",
  EIO: "the disk could not be read or written; check the drive",
  EBUSY: HELD,
  EPERM: HELD,
  EACCES: HELD,
};

/** True when git's stderr says the credential is missing or refused (the cases a token can fix). */
const authFailure = (stderr) =>
  /could not read (Username|Password)|Authentication failed|terminal prompts disabled|Repository not found|HTTP (401|403)|returned error: (401|403)|Permission denied \(publickey\)/i.test(
    String(stderr || ""),
  );

/**
 * What Git's stderr says about a failed fetch, as one plain sentence, or "" when it looks like a network blip.
 * From the CMD window this script never reads or stores a token: a private repository is reached through the credential Git
 * already holds. Started by the app the owner's own token (Settings, Updates) is the way, and the advice says so.
 */
function fetchFailureAdvice(
  stderr,
  branch,
  { app = false, hadToken = false, root = "", ssh = false } = {},
) {
  const text = String(stderr || "");
  if (DUBIOUS.test(text)) return dubiousAdvice(root || ".", app);
  if (/index\.lock|Unable to create .*\.lock/i.test(text)) {
    return "Git is busy in this folder (a .git/index.lock exists). Close any Git window or editor using it; if nothing else runs, delete that file and try again. Nothing was changed.";
  }
  if (/couldn't find remote ref/i.test(text)) {
    return `GitHub has no branch named ${branch} (a tag or a missing name does not work here), so nothing was changed. Pass --branch with the real branch name.`;
  }
  if (!app && /HTTP 403|error: 403|SAML|SSO/i.test(text) && !/Repository not found/i.test(text)) {
    return `GitHub refused (403) the access to this repository, so nothing was changed. For an organization that uses SSO, authorize your token or credential for the organization (github.com/settings/tokens, Configure SSO); a fine-grained token needs Contents: Read-only; a classic token needs the repo scope. Then run this again.`;
  }
  if (
    /could not read (Username|Password)|Authentication failed|terminal prompts disabled|Repository not found|HTTP (401|403)|returned error: (401|403)|Permission denied \(publickey\)/i.test(
      text,
    )
  ) {
    if (ssh && !hadToken) {
      return "GitHub did not accept the ssh key of this computer for this repository (or the repository is private or the name is wrong), so nothing was changed. Check that your ssh key is added to your GitHub account and can read the repository (ssh -T git@github.com), then run this again.";
    }
    if (app) {
      return hadToken
        ? "GitHub did not accept the token saved in Settings, Updates for this repository. Check that it is not expired and can read this repository (Contents: Read-only; for an organization, authorize the token for SSO), or that the repository name is right. Nothing was changed."
        : "This repository is private (or the name is wrong). Save a read-only token in Settings, Updates (Contents: Read-only), or make the repository public, then try again. Nothing was changed.";
    }
    return "This repository is private or Git has no credential for it, so nothing was changed. Run this in a normal console and it asks for a read-only token (typed hidden, used in memory only), or sign in once with Git Credential Manager (git fetch), then run this again. This script never reads or stores a token and never uses GITHUB_TOKEN or a gh login.";
  }
  if (/repository ['"][^\n]*['"] not found/i.test(text)) {
    return "GitHub has no repository at this address, or it is private and the name is wrong, so nothing was changed. Check the name of the remote (git remote -v), or pass --remote <url> of the repository you mean.";
  }
  if (
    /(error|status|HTTP\/\S+)[: ]+5\d\d\b|returned error: 5\d\d|The requested URL returned error: 5\d\d/i.test(
      text,
    )
  ) {
    return "GitHub answered with a server error (5xx): the problem is on its side, so nothing was changed. Try again in a few minutes.";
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
/** Is `child` inside `parent`? (case-insensitive on Windows paths) */
function insideFolder(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Node, npm and git as the build needs them: { ok, missing: [names] } (git only noted, the build does not need it). */
function buildTools() {
  const missing = [];
  for (const [name, args] of [
    ["npm", ["--version"]],
    ["git", ["--version"]],
  ]) {
    const seen = winSpawn.spawnCaptured(name, args, { timeout: 15000, windowsHide: true });
    if (!seen || seen.status !== 0) missing.push(name);
  }
  return { ok: !missing.includes("npm"), missing };
}

/**
 * Build the EXE of this source folder without updating it (the app's "Build the EXE"): the same `npm run build:win` the
 * update's --build runs. Refused when this folder has no build script, when npm is missing, or when the running app is the
 * EXE of this very folder (the build replaces release/, and Windows will not replace a running program). Cancel stops the
 * npm child. Resolves { code, built, buildCode, buildLogTail, message, rows }.
 */
async function buildOnly(options = {}, depsIn = {}) {
  const deps = { ...defaultDeps(), tools: buildTools, ...depsIn };
  const root = path.resolve(options.root || process.cwd());
  const rows = [];
  const emit = (event) => {
    try {
      if (typeof options.onEvent === "function") options.onEvent({ at: Date.now(), ...event });
    } catch {
      /* listeners never stop a build */
    }
  };
  const done = (code, message, extra = {}) => ({ code, rows: [...rows], message, ...extra });
  emit({ type: "step", step: 1, steps: 2, text: "Checking the folder, Node and npm" });
  const pkg = readJson(path.join(root, "package.json"));
  if (!pkg || !pkg.scripts || !pkg.scripts["build:win"]) {
    return done(
      EXIT.REFUSED,
      options.packaged
        ? "This is an installed FRIDAY: it has no sources to build. Its program updates from the release installer. Open Install new EXE. Nothing was changed."
        : "This folder has no build script (npm run build:win), so there is nothing to build. Nothing was changed.",
      { packagedInstall: Boolean(options.packaged) },
    );
  }
  if (options.runningInside || (options.runningExe && insideFolder(root, options.runningExe))) {
    return done(
      EXIT.REFUSED,
      "FRIDAY is running from inside this folder, and the build replaces release/ (Windows will not replace a running program). Close FRIDAY and build from CMD: scripts\\build-windows.cmd. Nothing was changed.",
      { runningInside: true },
    );
  }
  const tools = deps.tools();
  if (!tools.ok) {
    return done(
      EXIT.REFUSED,
      `${tools.missing.join(" and ")} could not be started, so the build cannot run. Install Node.js (it brings npm) from nodejs.org, open a new window, then press Build again. Nothing was changed.`,
      { missingTools: tools.missing },
    );
  }
  const lock = updateRecord.acquireUpdateLock(root, options.by === "in-app" ? "in-app" : "cmd");
  if (!lock.ok) return done(EXIT.REFUSED, lock.message, { busy: true });
  const tail = [];
  try {
    emit({ type: "step", step: 2, steps: 2, text: "Building the EXE (npm run build:win)" });
    const code = await deps.runNpm(
      ["run", "build:win"],
      root,
      (line) => {
        tail.push(String(line).slice(0, 300));
        if (tail.length > 40) tail.shift();
        emit({ type: "log", line: String(line).slice(0, 400), scope: "npm" });
        lock.touch();
      },
      { isCancelled: options.isCancelled },
    );
    const cancelled = typeof options.isCancelled === "function" && options.isCancelled();
    rows.push({
      state: code === 0 ? "DONE" : "FAILED",
      what: "build",
      detail: code === 0 ? "npm run build:win finished" : `npm run build:win ended with ${code}`,
    });
    if (cancelled && code !== 0) {
      return done(
        EXIT.CANCELLED,
        "The build was stopped. The sources are as they were; no data was touched.",
        {
          built: false,
          buildCode: code,
          buildLogTail: tail.slice(-20),
        },
      );
    }
    return done(
      code === 0 ? EXIT.OK : EXIT.FAILED,
      code === 0
        ? `The build finished. Run release\\FRIDAY-Setup-${publicVersion(root)}.exe over your old install, in the same FRIDAY folder (your data stays).`
        : `The build failed (exit ${code}). Your data is unchanged. Read the build output, fix it, then press Build again.`,
      { built: code === 0, buildCode: code, buildLogTail: tail.slice(-20) },
    );
  } finally {
    lock.release();
  }
}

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
  // All three kinds of saved copy (folder snapshots, release backups, source-update backups) with their restore command.
  out.backups = require("./update-backups.cjs").listAllBackups(folder);
  out.pendingSetup = record.pendingSetup;
  // A FRIDAY source tree (package.json and the version file): the data folder of an installed app is not one.
  out.sourceFolder = require("./update-root-archive.cjs").isSourceFolder(folder);
  if (!out.isCheckout) {
    out.stale = updateRecord.staleBuild({ root: folder, installed, record });
    return out;
  }
  const head = updateRecord.readHead(folder);
  out.head = head.commit;
  out.branch = head.branch;
  out.detached = !head.branch;
  const git = (args) => runGit(folder, args);
  const remoteList = git(["remote", "-v"]);
  if (remoteList.status !== 0 && DUBIOUS.test(remoteList.stderr)) out.needsTrust = true;
  const savedSource = readSavedSource(folder);
  const wantedRemote = savedSource.repo
    ? `https://github.com/${savedSource.repo}`
    : identity.REPOSITORY;
  const remotes = remoteList.status === 0 ? parseRemotes(remoteList.stdout) : [];
  const chosen =
    selectRemote(remotes, wantedRemote) || remotes.find((r) => r.name === "origin") || remotes[0];
  out.remote = chosen ? normalizeRemote(chosen.url) : "";
  out.remoteName = chosen ? chosen.name : "";
  out.remoteOfficial = out.remote ? out.remote === normalizeRemote(identity.REPOSITORY) : false;
  out.savedRepo = savedSource.repo;
  out.savedBranch = savedSource.branch;
  const dirty = git(["diff", "--name-only", "-z", "HEAD"]);
  out.dirtyFiles = dirty.status === 0 ? splitZ(dirty.stdout).slice(0, 200) : [];
  out.shallow = git(["rev-parse", "--is-shallow-repository"]).stdout.trim() === "true";
  const branches = git([
    "for-each-ref",
    "--format=%(refname:short)",
    `refs/remotes/${out.remoteName || "origin"}`,
  ]);
  out.branches =
    branches.status === 0
      ? branches.stdout
          .split(/\r?\n/)
          .map((b) => b.trim().replace(`${out.remoteName || "origin"}/`, ""))
          .filter((b) => b && b !== (out.remoteName || "origin") && b !== "HEAD")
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
    else if (flag === "--keep-extra") options.keepExtra = true;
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
    else if (flag === "--merge") options.merge = true;
    else if (flag === "--rebase") options.rebase = true;
    else if (flag === "--remote-name") options.remoteName = value();
    else if (flag === "--json-events") options.jsonEvents = true;
    else if (flag === "--help" || flag === "-h") options.help = true;
    else options.unknown = arg;
  }
  return options;
}

const HELP = `FRIDAY update-root: update this whole FRIDAY folder from GitHub (no release, no app).
  scripts\\update-root.cmd [--check] [--branch main] [--keep-local | --discard-local] [--keep-extra] [--build]
  --check           show what would change; change nothing
  --keep-local      keep your changes to files you edited (a copy or patch is saved first)
  --discard-local   replace those files (a copy or patch is saved first)
  --keep-extra      a folder without .git: leave the files the new sources no longer carry where they are
  --build           run npm run build:win after a successful update
  --root <folder>   the FRIDAY folder (default: the current folder)
  --remote <url>    accept this remote instead of the official repository
  --remote-name <n> use the remote with this name (default: the one that points at the repository, origin first)
  --merge           when your commits and GitHub's both moved: merge GitHub into this branch (a safety ref keeps your commits)
  --rebase          the same, but replay your commits on top of GitHub (a conflict is aborted, nothing is lost)
  --switch-branch   switch to --branch first (only without tracked edits)
  --json-events     print one JSON object per line (step, row, fetch, log, result) instead of the table
  Exit codes: 0 done, 1 failed, 2 refused, 3 diverged or a merge conflict, 4 would overwrite your file, 5 data changed,
              6 stopped, 7 sources updated but npm ci failed (run npm run setup, then build),
              8 the build that --build started failed (the build's own output says why; run npm run build:win again)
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
  if (
    options.unknown ||
    (options.keepLocal && options.discardLocal) ||
    (options.merge && options.rebase)
  ) {
    process.stderr.write(
      `${table.PREFIX} ${options.unknown ? `Unknown option ${options.unknown}.` : options.merge && options.rebase ? "Use --merge or --rebase, not both." : "Use --keep-local or --discard-local, not both."}\n${HELP}\n`,
    );
    return EXIT.REFUSED;
  }
  try {
    await require("./net-env.cjs").exportSystemProxy();
  } catch {
    /* a missing proxy reading never stops the update */
  }
  // The folder above scripts/ is the FRIDAY folder, so a double-click (which starts in scripts\) works too.
  const root = path.resolve(__dirname, "..");
  if (!options.jsonEvents) return (await updateRoot({ root, ...options })).code;
  // --json-events: the same events the app's panel gets, one JSON object per line; nothing else on stdout.
  const folder = path.resolve(options.root || root);
  const line = (event) => {
    let text = JSON.stringify(event);
    if (folder.length > 1) text = text.split(JSON.stringify(folder).slice(1, -1)).join("<root>");
    process.stdout.write(`${scrub(text)}\n`);
  };
  const result = await updateRoot(
    { root, ...options, onEvent: line },
    {
      out: () => {},
      canAsk: () => false,
      runNpm: (args, cwd, onLine) =>
        runNpm(args, cwd, onLine || ((text) => line({ type: "log", line: text, scope: "npm" }))),
    },
  );
  line({
    type: "result",
    code: result.code,
    message: result.message || "",
    pendingSetup: result.pendingSetup || [],
    upToDate: Boolean(result.upToDate),
    from: result.from || "",
    to: result.to || "",
  });
  return result.code;
}

module.exports = {
  putBackCutFiles,
  buildInCmd,
  EXIT,
  PROTECTED_AREAS,
  neverCopiedArea,
  SNAPSHOT_PREFIX,
  normalizeRemote,
  fetchFailureAdvice,
  inventory,
  parseArgs,
  latestPackagesOff,
  parseRemotes,
  selectRemote,
  githubRepoOf,
  fetchPlan,
  readSavedSource,
  halfApplied,
  GIT_BUSY,
  GIT_BUSY_WAITS_MS,
  authFailure,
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
  buildOnly,
  insideFolder,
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
  bytesToCopy,
  tooBigRows,
  versionOf,
  stamp,
  unfinishedSnapshots,
  snapshotsModule: () => snapshots(),
  SQLITE_SIDECAR,
  sqliteDatabaseOf,
  holdsNodeModules,
  runningFriday,
  runningShape,
  runningFridayGate,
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
