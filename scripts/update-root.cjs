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
 * overwritten, cleaned, reset or stashed; nothing is pushed; no token or login is read, stored or sent (Git uses the
 * owner's own credential helper when a repository needs one).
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
const updateRecord = require("../electron/update-record.cjs");
const updateGit = require("./update-git.cjs");

const TOTAL_STEPS = 8;
const EXIT = Object.freeze({
  OK: 0,
  FAILED: 1,
  REFUSED: 2,
  DIVERGED: 3,
  COLLISION: 4,
  DATA_CHANGED: 5,
});
/** A file at most this big is hashed; a file at most COPY_CAP_BYTES big in a copied area is copied into the snapshot. */
/** A fetch that hangs (dead proxy, sleeping network) ends after this long; nothing has changed by then. */
const FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const HASH_CAP_BYTES = 8 * 1024 * 1024;
const COPY_CAP_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;
const SNAPSHOT_PREFIX = "backup/update-";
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
    paths: ["system/update-record.json", "system/update-record.json.bak"],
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

/** Credentials inside a URL (`https://name:secret@host`) never reach the screen. */
const scrub = (text) => String(text || "").replace(/(\/\/)[^/@\s]+@/g, "$1");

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
function runGitAsync(root, args, { timeout } = {}) {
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
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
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
    child.stderr.on("data", (chunk) => (stderr += chunk));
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
function inventory(root, { tracked, untracked = [] }) {
  const areas = {};
  const seen = new Set();
  const take = (area, rel, size) => {
    if (tracked.has(rel) || seen.has(rel)) return;
    if (rel.startsWith(SNAPSHOT_PREFIX) || rel.startsWith(".git/")) return;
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

const countsOf = (inv) =>
  Object.fromEntries(Object.entries(inv.areas).map(([name, a]) => [name, a.files.size]));

/** The names an updating commit changes between two trees (no rename detection: a rename is a delete plus an add). */
function changedNames(root, from, to) {
  const out = runGit(root, ["diff", "--name-only", "--no-renames", "-z", from, to]);
  return out.status === 0 ? splitZ(out.stdout) : null;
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
function closeSnapshot(dir, code, earlier, root) {
  try {
    const file = path.join(dir, "manifest.json");
    const manifest = readJson(file);
    if (!manifest) return;
    manifest.finished = true;
    manifest.exitCode = code;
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
    runNpm: (args, cwd) => runNpm(args, cwd),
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
function runNpm(args, cwd) {
  return new Promise((resolve) => {
    try {
      const child = winSpawn.spawnChild("npm", args, { cwd, stdio: "inherit" });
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
  const rows = [];
  const say = (text) =>
    String(text)
      .split("\n")
      .forEach((line, at) =>
        deps.out(table.say(line, { width: deps.width(), prefix: at === 0 ? table.PREFIX : "" })),
      );
  // Each step also refreshes the lock's heartbeat: the copying and comparing between two steps are synchronous.
  const step = (n, text) => {
    if (ctl && ctl.lock) ctl.lock.touch();
    say(`update ${n}/${TOTAL_STEPS}  ${text}`);
  };
  const finish = (code, message) => {
    if (snapshot) closeSnapshot(snapshot, code, interrupted, root);
    if (message) say(message);
    if (rows.length) {
      deps.out(table.renderTable(rows, STATE_ROWS, { width: deps.width(), unicode: false }));
    }
    return { code, rows, snapshot };
  };
  let snapshot = "";
  let interrupted = [];
  const git = (args, extra) => runGit(root, args, extra);

  // 1. The folder.
  step(1, `Checking ${root}`);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return finish(EXIT.REFUSED, `${root} is not a folder, so nothing was changed.`);
  }
  const version = git(["--version"]);
  if (version.missing) {
    return finish(
      EXIT.REFUSED,
      "Git is not installed. Install it with: winget install --id Git.Git -e   then open a new CMD window and run this again.",
    );
  }
  if (!fs.existsSync(path.join(root, ".git"))) {
    return finish(
      EXIT.REFUSED,
      "This folder has no .git, so it is not a Git checkout and nothing was changed. Update it from the app (Settings, Updates, Apply source), or clone the repository into a new folder and run this there: git clone " +
        `${identity.REPOSITORY}.git`,
    );
  }
  if (git(["check-ref-format", "--branch", branch]).status !== 0) {
    return finish(EXIT.REFUSED, `${branch} is not a branch name. Nothing was changed.`);
  }
  const origin = git(["remote", "get-url", "origin"]);
  if (origin.status !== 0) {
    return finish(
      EXIT.REFUSED,
      "This checkout has no remote named origin, so nothing was changed.",
    );
  }
  if (normalizeRemote(origin.stdout) !== normalizeRemote(expected)) {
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
  const current = onBranch.status === 0 ? onBranch.stdout.trim() : "";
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
    "origin",
    refspec,
  ];
  let fetched = await runGitAsync(root, fetchArgs, { timeout: FETCH_TIMEOUT_MS });
  // A missing branch or a missing credential does not change on a second try; a network blip may.
  if (fetched.status !== 0 && !fetchFailureAdvice(fetched.stderr, branch)) {
    fetched = await runGitAsync(root, fetchArgs, { timeout: FETCH_TIMEOUT_MS });
  }
  if (fetched.status !== 0) {
    const advice = fetchFailureAdvice(fetched.stderr, branch);
    if (advice) return finish(EXIT.FAILED, advice);
    const cause = fetched.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-4).join(" | ");
    return finish(
      EXIT.FAILED,
      `GitHub could not be reached, so nothing was changed. Git says: ${cause || "no message"}. Check the network, the proxy and the certificate, then run this again.`,
    );
  }
  const target = `refs/remotes/origin/${branch}`;
  const head = git(["rev-parse", "HEAD"]).stdout.trim();
  const upstream = git(["rev-parse", target]).stdout.trim();
  const short = (sha) => sha.slice(0, 8);
  if (head === upstream) {
    rows.push({ state: "KEPT", what: "sources", detail: `already up to date at ${short(head)}` });
    return finish(
      EXIT.OK,
      `Already up to date. Nothing was changed.${options.build ? "" : ` ${updateRecord.staleLine({ root })}`}`.trim(),
    );
  }
  const upstreamKnown = git(["merge-base", "--is-ancestor", upstream, "HEAD"]).status === 0;
  if (upstreamKnown) {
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
  say(
    `${table.countText(Number(ahead), "new commit")} on GitHub, ${table.countText(names.length, "file")} change.`,
  );

  // 4. Local changes and collisions.
  step(4, "Checking your local changes and files");
  // Only files the last commit holds count as "local changes"; a file you only staged is yours, not source.
  const localChanged = splitZ(
    git(["diff", "--name-only", "--no-renames", "-z", "HEAD"]).stdout,
  ).filter((name) => tracked.has(name));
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
  if (localChanged.length) {
    // The patch is a byte-exact record; the files themselves are copied too, so --discard-local loses nothing.
    const patch = git(["diff", "--binary", "HEAD"], { raw: true });
    if (patch.status !== 0) {
      return finish(
        EXIT.FAILED,
        "Your local changes could not be saved first, so nothing was changed. Run this again.",
      );
    }
    fs.writeFileSync(path.join(snapshot, "local-changes.patch"), patch.stdout);
    for (const rel of localChanged) {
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

  // 6. Apply.
  step(6, `Updating to ${short(upstream)}`);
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
  const merged = git(["merge", "--ff-only", target]);
  if (merged.status !== 0) {
    rows.push({ state: "FAILED", what: "sources", detail: "the update was not applied" });
    return finish(
      EXIT.REFUSED,
      `Git could not apply the update and left the folder as it was: ${merged.stderr.trim().split(/\r?\n/).slice(0, 4).join(" | ")}. Your files changed locally overlap the update; run with --discard-local, or merge by hand. Your patch is in ${posix(path.relative(root, snapshot))}.`,
    );
  }
  ctl.localChanged = localChanged;
  rows.push({
    state: "UPDATED",
    what: "sources",
    detail: `${short(head)} -> ${short(upstream)}, ${table.countText(names.length, "file")} changed`,
  });

  // 7. Dependencies.
  step(7, "Checking dependencies");
  const npmChanged = names.some((n) => n === "package.json" || n === "package-lock.json");
  const pythonChanged = names.some((n) => /(^|\/)requirements[^/]*\.txt$/.test(n));
  if (npmChanged) {
    const code = await deps.runNpm(["ci"], root);
    rows.push({
      state: code === 0 ? "DONE" : "NOTICE",
      what: "npm packages",
      detail:
        code === 0
          ? "installed from the lockfile (npm ci)"
          : `npm ci ended with ${code}; run npm run setup, then build again`,
    });
  } else {
    rows.push({ state: "KEPT", what: "npm packages", detail: "package files did not change" });
  }
  rows.push({
    state: pythonChanged ? "NOTICE" : "KEPT",
    what: "python packages",
    detail: pythonChanged
      ? "the requirements changed; the build gate runs Doctor once"
      : "requirements did not change",
  });

  // 8. Verify.
  step(8, "Verifying your data");
  const { tracked: trackedAfter, untracked: untrackedAfter } = sourceAndData(git);
  const after = inventory(root, { tracked: trackedAfter, untracked: untrackedAfter });
  const bad = [];
  const restored = [];
  for (const item of manifest.files) {
    const now = after.areas[item.area]?.files.get(item.path);
    const same = now && now.size === item.size && (item.sha256 ? now.sha256 === item.sha256 : true);
    if (same) continue;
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
  const summary = Object.entries(beforeCounts)
    .filter(([, n]) => n > 0)
    .map(([a, n]) => `${n} in ${a}`)
    .join(", ");
  rows.push({
    state: "KEPT",
    what: "your data",
    detail: `${summary || "no files yet"} unchanged (snapshot in ${posix(path.relative(root, snapshot))})`,
  });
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
    const code = await deps.runNpm(["run", "build:win"], root);
    return { ...result, code: code === 0 ? EXIT.OK : code };
  }
  return result;
}

/**
 * The update, under the shared update lock, and the shared record written once it ended well. Options and results are
 * those of runUpdate; a busy lock refuses with exit 2 and changes nothing.
 */
async function updateRoot(options = {}, depsIn = {}) {
  const root = path.resolve(options.root || process.cwd());
  const ctl = { lock: null, localChanged: [], recorded: false };
  // Written once the folder is updated, before a build starts (the build writes its own entry after it).
  ctl.record = () => {
    if (ctl.recorded || !ctl.lock) return;
    ctl.recorded = true;
    const state = updateGit.gitStateSync(root);
    updateRecord.recordUpdate(root, {
      updatedBy: "cmd",
      sourceCommit: state.commit,
      branch: state.branch || options.branch || "main",
      version: publicVersion(root),
      localChanges: ctl.localChanged,
    });
  };
  try {
    const result = await runUpdate(options, depsIn, ctl);
    if (result.code === EXIT.OK && !options.check) ctl.record();
    return result;
  } finally {
    if (ctl.lock) ctl.lock.release();
  }
}

/**
 * What Git's stderr says about a failed fetch, as one plain sentence, or "" when it looks like a network blip.
 * This script never reads, stores or sends a token: a private repository is reached through the credential Git already holds.
 */
function fetchFailureAdvice(stderr, branch) {
  const text = String(stderr || "");
  if (/couldn't find remote ref/i.test(text)) {
    return `GitHub has no branch named ${branch} (a tag or a missing name does not work here), so nothing was changed. Pass --branch with the real branch name.`;
  }
  if (
    /could not read (Username|Password)|Authentication failed|terminal prompts disabled|Repository not found|HTTP (401|403)|returned error: (401|403)|Permission denied \(publickey\)/i.test(
      text,
    )
  ) {
    return "This repository is private or Git has no credential for it, so nothing was changed. Sign in once in a normal terminal (git fetch origin, with Git Credential Manager, or gh auth login), then run this again. This script never reads or stores a token.";
  }
  if (/schannel|SSL certificate|unable to get local issuer|certificate verify failed/i.test(text)) {
    return "Git could not verify GitHub's certificate (a proxy or antivirus may be inspecting the connection), so nothing was changed. Try: git config --global http.sslBackend schannel, or install the company root certificate in Windows, then run this again.";
  }
  if (/rate limit|\b429\b/i.test(text)) {
    return "GitHub's rate limit is used up for now, so nothing was changed. Wait a little while, or sign in with Git Credential Manager, then run this again.";
  }
  return "";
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
    else if (flag === "--branch") options.branch = value();
    else if (flag === "--remote") options.remote = value();
    else if (flag === "--help" || flag === "-h") options.help = true;
    else options.unknown = arg;
  }
  return options;
}

const HELP = `FRIDAY update-root: update this whole FRIDAY folder from GitHub (no release, no app).
  scripts\\update-root.cmd [--check] [--branch main] [--keep-local | --discard-local] [--build]
  --check           show what would change; change nothing
  --keep-local      keep your changes to tracked files (a patch is saved first)
  --discard-local   restore only those tracked files (a patch is saved first)
  --build           run npm run build:win after a successful update
  --root <folder>   the FRIDAY folder (default: the current folder)
  --remote <url>    accept this origin instead of the official repository`;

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
