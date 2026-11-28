// FRIDAY · safe update guard (verify → backup → install → health check → rollback).
//
// This is the ONLY place that decides whether a downloaded GitHub Release may
// replace the installed FRIDAY. It does not check for updates, does not talk to
// GitHub and does not build anything — electron/github-sync.cjs finds the
// release, this file makes applying it survivable:
//
//   verifyArtifact  — SHA-256 of the downloaded EXE must match the release
//                     manifest (friday-update.json / SHA256SUMS.txt)
//   backupState     — copy the irreplaceable parts of the FRIDAY root aside
//   beginInstall    — record a pending update before the installer runs
//   healthCheck     — on the next launch, confirm the new version came up
//   rollback        — restore the backup and hand back the previous stable
//                     installer when it did not
//
// Nothing here deletes user data. Backups are additive and kept per version.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { compareBuilds } = require("./release-engine-loader.cjs").releaseEngine();

/** Files/folders that must never be lost across an update. */
const { OWNERSHIP, NEVER_DELETED } = require("./friday-contract.cjs");

const PROTECTED = [...OWNERSHIP.backedUp];

/**
 * Everything an update/uninstall must leave in place. Large folders
 * (models, voices) live beside App and are not copied into the per-update
 * backup — copying them would duplicate gigabytes. They are still forbidden
 * to delete.
 */
const MUST_PRESERVE = [...NEVER_DELETED];

const stateFile = (root) => path.join(root, "updates", "pending-update.json");
const stableFile = (root) => path.join(root, "updates", "stable.json");

const readJson = (file, fallback = null) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
  return value;
};

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// ------------------------------------------------------------------ verify --

/**
 * Confirm a downloaded artifact really is the published one.
 * `expected` is the digest to match (the published sha256, or the digest recorded when FRIDAY downloaded the file);
 * `published` says whether that digest came from the release manifest. When a release carries no manifest the
 * artifact is reported unverified and the caller must ask the owner explicitly instead of installing silently.
 * `version` is the release version taken from FRIDAY's own record: when the running version is known it is required,
 * and a release that is not newer is refused (a deliberate channel switch skips only the "newer" comparison).
 */
function verifyArtifact({
  file,
  expected,
  version,
  currentVersion,
  channelSwitch = false,
  published,
  actual: known = "",
}) {
  if (!file || !fs.existsSync(file)) return { ok: false, error: "The downloaded file is missing." };
  const bytes = fs.statSync(file).size;
  if (bytes < 1024 * 1024)
    return { ok: false, error: "The downloaded installer is too small to be a FRIDAY build." };
  const actual = known || sha256(file);
  if (expected && actual.toLowerCase() !== String(expected).toLowerCase()) {
    return {
      ok: false,
      error: "Checksum mismatch — the download does not match the published release.",
      actual,
      expected,
    };
  }
  if (currentVersion) {
    if (!String(version || "").trim()) {
      return { ok: false, error: "The version of this release is not known. Download it again." };
    }
    if (!channelSwitch && compareBuilds(version, currentVersion) <= 0) {
      return {
        ok: false,
        error: `Release v${version} is not newer than the installed v${currentVersion}.`,
      };
    }
  }
  return {
    ok: true,
    sha256: actual,
    bytes,
    verified: Boolean(expected) && published !== false,
    channelSwitch: Boolean(channelSwitch),
  };
}

/**
 * The installer FRIDAY itself downloaded last, looked up from main's own record: the renderer's file, digest and
 * version are never trusted. The file must still be inside <root>/updates/installers (no symlink or `..` escape),
 * must be an .exe and the one the renderer names, and the record must be recent and carry a digest and a release
 * version.
 */
const STAGED_INSTALLER_TTL_MS = 30 * 60_000;

function resolveStagedInstaller({ root, record, payloadFile = "", now = Date.now() } = {}) {
  const again = "Download the installer again.";
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  if (!record || typeof record.file !== "string" || !record.file)
    return { ok: false, error: `FRIDAY has no downloaded installer to install. ${again}` };
  // A download nobody installed within half an hour is stale: the release may have changed, the file may have too.
  if (!(Number(record.at) > 0) || now - Number(record.at) > STAGED_INSTALLER_TTL_MS)
    return { ok: false, error: `The downloaded installer is out of date. ${again}` };
  if (!payloadFile) return { ok: false, error: `Which installer to run was not named. ${again}` };
  if (!record.sha256 || !String(record.version || "").trim())
    return {
      ok: false,
      error: `The downloaded installer has no recorded checksum or version. ${again}`,
    };
  const real = (target) => {
    try {
      return fs.realpathSync(target);
    } catch {
      return "";
    }
  };
  const dir = real(path.join(root, "updates", "installers"));
  const file = real(record.file);
  if (!file || !dir) return { ok: false, error: `The installer file is missing. ${again}` };
  const rel = path.relative(dir, file);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || /[\\/]/.test(rel))
    return {
      ok: false,
      error: "The installer is not in FRIDAY's updates folder, so it was not run.",
    };
  // Only a Windows installer is ever started, whatever the release or the renderer called the file.
  if (!/\.exe$/i.test(file)) return { ok: false, error: "That file is not a Windows installer." };
  const named = real(String(payloadFile));
  const same =
    process.platform === "win32" ? named.toLowerCase() === file.toLowerCase() : named === file;
  if (!same) return { ok: false, error: `That is not the installer FRIDAY downloaded. ${again}` };
  return {
    ok: true,
    file,
    sha256: String(record.sha256),
    verified: record.verified === true,
    version: String(record.version).trim(),
    testBuild: record.testBuild === true,
    source: String(record.source || ""),
  };
}

/** SHA-256 of a file read in chunks: a 300 MB installer is never held in memory or read on the main thread's turn. */
function sha256Async(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Same checks as `verifyArtifact`, with the hash computed while the window stays responsive. This is the one the
 * update handler uses; a file that cannot be read falls back to the checks of the synchronous version.
 */
async function verifyArtifactAsync(input) {
  let actual = "";
  try {
    if (input.file && fs.existsSync(input.file) && fs.statSync(input.file).size >= 1024 * 1024) {
      actual = await sha256Async(input.file);
    }
  } catch {
    actual = "";
  }
  return verifyArtifact({ ...input, actual });
}

// ------------------------------------------------------------------ backup --

/** Bytes under a path (files only, symlinks not followed); unreadable parts count as 0. */
function treeBytes(target) {
  let total = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch {
    try {
      return fs.statSync(target).size;
    } catch {
      return 0;
    }
  }
  for (const entry of entries) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) total += treeBytes(full);
    else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        /* vanished */
      }
    }
  }
  return total;
}

function freeBytes(dir) {
  try {
    const stat = fs.statfsSync(dir);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

const mb = (bytes) => `${Math.ceil(bytes / 1048576)} MB`;

/**
 * Copy the protected parts of the root into <root>/backup/releases/<stamp>.
 * The drive is checked first (a backup that cannot fit stops the update before
 * anything is touched, with a plain message), and a copy that fails halfway is
 * removed instead of being left behind.
 */
function planBackup({ root, version, freeSpace }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(root, "backup", "releases", `${version || "update"}-${stamp}`);
  const need = PROTECTED.reduce((sum, name) => sum + treeBytes(path.join(root, name)), 0);
  fs.mkdirSync(path.join(root, "backup", "releases"), { recursive: true });
  const free = freeSpace(path.join(root, "backup", "releases"));
  const required = Math.ceil(need * 1.1) + 256 * 1048576;
  if (free !== null && free < required) {
    return {
      dir,
      error: `Not enough free disk space for the safety backup: about ${mb(required)} are needed and ${mb(free)} are free. Free some space (or remove old folders under backup\\releases) and try again — nothing was changed.`,
    };
  }
  return { dir, error: "" };
}

function backupState({ root, version, freeSpace = freeBytes }) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  let dir = "";
  const copied = [];
  try {
    const plan = planBackup({ root, version, freeSpace });
    dir = plan.dir;
    if (plan.error) return { ok: false, error: plan.error };
    fs.mkdirSync(dir, { recursive: true });
    for (const name of PROTECTED) {
      const source = path.join(root, name);
      if (!fs.existsSync(source)) continue;
      fs.cpSync(source, path.join(dir, name), { recursive: true });
      copied.push(name);
    }
    writeJson(path.join(dir, "backup.json"), { at: Date.now(), version: version || null, copied });
  } catch (error) {
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* what could not be removed is reported by the error below */
      }
    }
    return { ok: false, error: `Backup failed: ${error.message}` };
  }
  return { ok: true, backup: dir, copied };
}

/**
 * The same backup without freezing the window: the copy runs on the async file
 * API, so a large database or memory store does not make FRIDAY "Not responding"
 * while the safety copy is taken. The installer path uses this one.
 */
async function backupStateAsync({ root, version, freeSpace = freeBytes }) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  let dir = "";
  const copied = [];
  try {
    const plan = planBackup({ root, version, freeSpace });
    dir = plan.dir;
    if (plan.error) return { ok: false, error: plan.error };
    await fs.promises.mkdir(dir, { recursive: true });
    for (const name of PROTECTED) {
      const source = path.join(root, name);
      if (!fs.existsSync(source)) continue;
      await fs.promises.cp(source, path.join(dir, name), { recursive: true });
      copied.push(name);
    }
    writeJson(path.join(dir, "backup.json"), { at: Date.now(), version: version || null, copied });
  } catch (error) {
    if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, error: `Backup failed: ${error.message}` };
  }
  return { ok: true, backup: dir, copied };
}

/**
 * Every update copies the protected data aside, so the copies would pile up
 * until a later backup no longer fits. After a healthy start keep the newest
 * few; never touch the one a pending rollback still needs.
 */
function pruneBackups({ root, keep = 2 } = {}) {
  if (!root) return { ok: false, removed: [] };
  const base = path.join(root, "backup", "releases");
  let names = [];
  try {
    names = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return { ok: true, removed: [] };
  }
  const pending = readJson(stateFile(root));
  const inUse = pending?.backup ? path.resolve(pending.backup) : "";
  const rows = names
    .map((e) => ({ name: e.name, full: path.join(base, e.name) }))
    .map((row) => ({ ...row, at: fs.statSync(row.full).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  const removed = [];
  for (const row of rows.slice(Math.max(1, keep))) {
    if (inUse && path.resolve(row.full) === inUse) continue;
    try {
      fs.rmSync(row.full, { recursive: true, force: true });
      removed.push(row.name);
    } catch {
      /* in use by the OS — next time */
    }
  }
  return { ok: true, removed };
}

// ----------------------------------------------------------------- install --

/**
 * Record that an update is about to be installed. If FRIDAY never reports a
 * healthy start on the new version, `healthCheck` finds this record and offers
 * the rollback.
 */
function beginInstall({ root, version, currentVersion, installer, backup, sha256: hash }) {
  try {
    return {
      ok: true,
      pending: writeJson(stateFile(root), {
        state: "installing",
        startedAt: Date.now(),
        version,
        from: currentVersion,
        installer,
        backup,
        sha256: hash || null,
        // The build that is being replaced is the one we roll back to.
        previousInstaller: readJson(stableFile(root))?.installer || null,
      }),
    };
  } catch (error) {
    return { ok: false, error: `Update state could not be recorded: ${error.message}` };
  }
}

function cancelInstall({ root }) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  try {
    fs.rmSync(stateFile(root), { force: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `Pending update could not be cleared: ${error.message}` };
  }
}

// ------------------------------------------------------------------ launch --

/**
 * The flags of an in-place update, the same ones electron-updater passes to an
 * electron-builder NSIS installer: /S runs it without the wizard, --updated
 * marks it as an upgrade of the installed copy (same folder, same data), and
 * --force-run starts FRIDAY again when the install is finished.
 */
const SILENT_UPDATE_ARGS = ["/S", "--updated", "--force-run"];

const unsafeForCmd = (value) => /["%^&|<>\r\n]/.test(String(value));
// A path written inside double quotes: `& | < > ^` are literal there, `"` ends the quote and `%` is still expanded.
const unquotable = (value) => /["%\r\n]/.test(String(value));

/**
 * How to start the verified installer so the update needs no clicks and always
 * ends with FRIDAY open. `start /wait` makes cmd wait for the installer; if it
 * exits with an error the still-installed app is opened instead, so a failed
 * update never leaves FRIDAY closed. Returns null off Windows or when a path
 * cannot be quoted safely (the caller then starts the installer directly). `root` adds /D=<root>.
 */
function installerLaunch({ file, appExe = "", root = "", platform = process.platform } = {}) {
  // Inside the quotes of `start "" /wait "<file>"` only a quote, a percent sign or a line break can be misread by cmd.
  if (platform !== "win32" || !file || unquotable(file) || unquotable(appExe)) return null;
  let folder = "";
  if (root) {
    // /D=<root> keeps the silent update in the owner's folder when the registry pointer was lost. NSIS reads the rest
    // of the line as the folder, so it is the last argument and unquoted. A folder cmd could reinterpret loses only
    // /D= (Setup then finds the folder itself): the update still runs under cmd and the app still reopens on failure.
    const normal = path.win32.normalize(String(root)).replace(/(?<=[^:\\])\\+$/, "");
    if (/^[A-Za-z]:\\[^*?]+$/.test(normal) && !unsafeForCmd(normal) && !/\s$/.test(normal))
      folder = normal;
  }
  // No space between the folder and the cmd operator: it would become part of the folder NSIS reads.
  const setup = `start "" /wait "${file}" ${SILENT_UPDATE_ARGS.join(" ")}${folder ? ` /D=${folder}` : ""}`;
  const reopen = appExe ? `${folder ? "" : " "}|| start "" "${appExe}"` : "";
  return {
    command: "cmd.exe",
    args: ["/d", "/s", "/c", `"${setup}${reopen}"`],
    options: { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true },
  };
}

/**
 * Keep the newest few downloaded installers and delete the rest. Each one is
 * about 200 MB and an update leaves it behind. The installer that stable.json
 * names (the last build that started healthy) and the one a pending update
 * would roll back to are kept as well, however old, so a rollback installer
 * always exists. Only files in <root>/updates/installers are touched.
 */
function pruneInstallers({ root, keep = 2 } = {}) {
  if (!root) return { ok: false, removed: [] };
  const dir = path.join(root, "updates", "installers");
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => /\.exe$/i.test(name));
  } catch {
    return { ok: true, removed: [] };
  }
  // A file that vanished or cannot be read between the listing and the stat is skipped, never fatal.
  const rows = names
    .flatMap((name) => {
      try {
        return [{ name, at: fs.statSync(path.join(dir, name)).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at);
  // Rollback targets are matched by file name only, so a record can never point the cleanup elsewhere.
  const rollbackNames = new Set(
    [readJson(stableFile(root))?.installer, readJson(stateFile(root))?.previousInstaller]
      .filter((value) => typeof value === "string" && value)
      .map((value) => value.split(/[\\/]/).pop().toLowerCase()),
  );
  const removed = [];
  // A half-finished download nobody resumed within a week is just disk space.
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(part|verified)$/i.test(name)) continue;
      const file = path.join(dir, name);
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > 7 * 86_400_000) {
          fs.rmSync(file, { force: true });
          removed.push(name);
        }
      } catch {
        /* one unreadable leftover must not stop the rest */
      }
    }
  } catch {
    /* next time */
  }
  for (const row of rows.slice(Math.max(1, keep))) {
    if (rollbackNames.has(row.name.toLowerCase())) continue;
    try {
      fs.rmSync(path.join(dir, row.name), { force: true });
      fs.rmSync(path.join(dir, `${row.name}.part`), { force: true });
      fs.rmSync(path.join(dir, `${row.name}.blockmap`), { force: true });
      fs.rmSync(path.join(dir, `${row.name}.diff.part`), { force: true });
      removed.push(row.name);
    } catch {
      /* a file the OS still holds is left for next time */
    }
  }
  return { ok: true, removed };
}

/** The last version that started up healthy — FRIDAY's stable anchor. */
const stable = (root) => readJson(stableFile(root));

const cleanVersion = (v) => String(v || "").replace(/^v/i, "");

function markStable({ root, version, installer }) {
  // A plain start of the same version keeps the installer recorded when that version was installed.
  const previous = readJson(stableFile(root));
  const kept =
    previous && cleanVersion(previous.version) === cleanVersion(version)
      ? previous.installer
      : null;
  return writeJson(stableFile(root), {
    version,
    installer: installer || kept || null,
    at: Date.now(),
  });
}

/**
 * Called once on every launch. Outcomes:
 *   • no pending record            → nothing happened, remember this version
 *   • pending matches this version → the update worked; it becomes stable (its installer is the next rollback target)
 *   • pending, still on the old version it came from → Setup never ran (refused, or the app could not close): nothing
 *     was changed, the record is cleared and no rollback is offered
 *   • pending is another version   → unhealthy; reported once, the next start clears the record
 */
function healthCheck({ root, version, installer }) {
  if (!root) return { ok: true, state: "no-root" };
  const pending = readJson(stateFile(root));
  if (!pending) {
    markStable({ root, version });
    return { ok: true, state: "stable", version };
  }
  const running = cleanVersion(version);
  if (running && cleanVersion(pending.version) === running) {
    fs.rmSync(stateFile(root), { force: true });
    markStable({ root, version, installer: installer || pending.installer });
    return { ok: true, state: "updated", version, from: pending.from || null };
  }
  if (pending.state === "installing" && !(running && cleanVersion(pending.from) === running)) {
    // The installer ran but the new version is not what is running now.
    const attempts = Number(pending.attempts || 0) + 1;
    writeJson(stateFile(root), { ...pending, state: "failed", attempts, failedAt: Date.now() });
    return {
      ok: false,
      state: "failed",
      expected: pending.version,
      running,
      backup: pending.backup || null,
      previousInstaller: pending.previousInstaller || null,
      message: `Update to v${cleanVersion(pending.version)} did not start — FRIDAY is running v${running}.`,
    };
  }
  // A failed record was reported at its own launch, and one whose old version is running again changed nothing.
  // Nothing new came up, so the installer the caller offers never ran: the stable record keeps its own installer.
  fs.rmSync(stateFile(root), { force: true });
  markStable({ root, version });
  if (pending.state === "installing") {
    return {
      ok: true,
      state: "setup-not-run",
      version,
      expected: pending.version,
      message: `Setup did not run, so FRIDAY is still on v${running} and nothing was changed.`,
    };
  }
  return { ok: true, state: "stable", version };
}

function ownBackup(root, named) {
  try {
    const base = fs.realpathSync(path.join(root, "backup", "releases"));
    const real = fs.realpathSync(String(named));
    const rel = path.relative(base, real);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || /[\\/]/.test(rel)) return "";
    return fs.statSync(path.join(real, "backup.json")).isFile() ? real : "";
  } catch {
    return "";
  }
}

/**
 * Put the protected data back from a backup and report which installer can
 * reinstall the previous stable build. FRIDAY never runs it by herself.
 */
function rollback({ root, backup }) {
  const pending = readJson(stateFile(root));
  const named = backup || pending?.backup;
  if (!named || !fs.existsSync(named))
    return { ok: false, error: "No backup is available to roll back to." };
  // Only a backup FRIDAY made: a folder directly under <root>/backup/releases that holds its backup.json.
  const source = ownBackup(root, named);
  if (!source) return { ok: false, error: "That folder is not one of FRIDAY's update backups." };
  const restored = [];
  try {
    for (const name of PROTECTED) {
      const from = path.join(source, name);
      if (!fs.existsSync(from)) continue;
      const to = path.join(root, name);
      // Copy beside the folder first and swap it in only once the copy is whole: a copy that fails halfway (disk
      // full, a locked file) leaves the current folder as it was instead of a half-restored one.
      const staged = `${to}.restoring`;
      try {
        fs.rmSync(staged, { recursive: true, force: true });
        fs.cpSync(from, staged, { recursive: true });
        fs.rmSync(to, { recursive: true, force: true });
        fs.renameSync(staged, to);
      } catch (error) {
        fs.rmSync(staged, { recursive: true, force: true });
        throw error;
      }
      restored.push(name);
    }
  } catch (error) {
    return { ok: false, error: `Rollback failed: ${error.message}` };
  }
  fs.rmSync(stateFile(root), { force: true });
  return {
    ok: true,
    restored,
    backup: source,
    previousInstaller: pending?.previousInstaller || stable(root)?.installer || null,
  };
}

/** Pending update record, for the Settings → Updates panel. */
const pendingUpdate = (root) => (root ? readJson(stateFile(root)) : null);

module.exports = {
  PROTECTED,
  MUST_PRESERVE,
  SILENT_UPDATE_ARGS,
  pruneInstallers,
  pruneBackups,
  installerLaunch,
  verifyArtifact,
  verifyArtifactAsync,
  resolveStagedInstaller,
  sha256Async,
  backupState,
  backupStateAsync,
  beginInstall,
  healthCheck,
  rollback,
  markStable,
  stable,
  pendingUpdate,
  cancelInstall,
  sha256,
};
