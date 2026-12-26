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

const {
  PATHS,
  KINDS,
  OWNERSHIP,
  NEVER_DELETED,
  classOf,
  isHers,
} = require("./friday-contract.cjs");

/**
 * Which file is copied before an update is decided by its class in the one table (friday-contract.cjs PATHS), never by its
 * top folder alone: in a folder that is the source folder too, `config`, `skills` or `plugins` hold files of FRIDAY's beside
 * his, and a copy of those put back later would mix two versions. `store: false` = too big or too changing to copy.
 */
const isCopied = (one) => KINDS[one.kind].backup === "files" && one.store !== false;
/** The folders that hold something the backup copies. */
const PROTECTED = NEVER_DELETED.filter((top) =>
  PATHS.some((one) => isCopied(one) && one.path.split("/")[0].toLowerCase() === top),
);
const COPIED_ROWS = PATHS.filter(isCopied).map((one) => one.path.toLowerCase());
/** May something below this folder be copied? (`skills/core` no, `skills` yes, for `skills/custom`.) */
const holdsCopied = (rel) =>
  isCopied(classOf(rel)) || COPIED_ROWS.some((at) => at.startsWith(`${rel.toLowerCase()}/`));

/** The files of `base` the backup copies, [{ rel, size }], links left out. */
function filesToCopy(base) {
  const out = [];
  const visit = (rel) => {
    for (const entry of fs.readdirSync(path.join(base, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (holdsCopied(child)) visit(child);
      } else if (entry.isFile() && isCopied(classOf(child))) {
        let size = 0;
        try {
          size = fs.statSync(path.join(base, child)).size;
        } catch {
          /* vanished: the copy skips it too */
        }
        out.push({ rel: child, size });
      }
    }
  };
  for (const top of PROTECTED) if (isFolder(path.join(base, top))) visit(top);
  return out;
}
const isFolder = (full) => fs.statSync(full, { throwIfNoEntry: false })?.isDirectory() === true;

/**
 * Everything an update/uninstall must leave in place. Large folders
 * (models, voices) live beside App and are not copied into the per-update
 * backup — copying them would duplicate gigabytes. They are still forbidden
 * to delete.
 */
const MUST_PRESERVE = [...NEVER_DELETED];

const stateFile = (root) => path.join(root, "updates", "pending-update.json");
const stableFile = (root) => path.join(root, "updates", "stable.json");
const resultFile = (root) => path.join(root, "updates", "last-update-result.json");

/**
 * Two products share one FRIDAY root: FRIDAY (profile "production") and FRIDAY Test, whose data lives in
 * <root>/profiles/test. Every function here works on the folder of ONE product: the official folder is the root itself
 * (nothing moves), Test's is <root>/profiles/test, with its own updates/ and backup/releases/ and the Test data
 * folders as the backup copy list. Every record also carries the product id, and a record of the other product is
 * ignored, so neither can mark the other failed, roll it back or overwrite its rollback installer.
 */
const DEFAULT_PRODUCT = "production";
const productId = (product) => String(product || DEFAULT_PRODUCT).trim() || DEFAULT_PRODUCT;
/** A record of a TEST build (written by an older Test build into the shared folder): test versions or its own flag. */
const isTestRecord = (record) =>
  record.testBuild === true || /-test/i.test(`${record.version || ""} ${record.from || ""}`);
const productRoot = (root, product) =>
  productId(product) === DEFAULT_PRODUCT ? root : path.join(root, "profiles", productId(product));

const readJson = (file, fallback = null) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};

/** A record of this product only: one tagged for the other product (or damaged) reads as absent. */
const readFor = (file, product) => {
  const record = readJson(file);
  if (!record) return null;
  if (record.product) return productId(record.product) === productId(product) ? record : null;
  // Written before products were told apart: only an official record qualifies, never one of a test build.
  return productId(product) === DEFAULT_PRODUCT && !isTestRecord(record) ? record : null;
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
 * Copy the owner's settings, data and items (filesToCopy) into <root>/backup/releases/<stamp>.
 * The drive is checked first (a backup that cannot fit stops the update before
 * anything is touched, with a plain message), and a copy that fails halfway is
 * removed instead of being left behind.
 */
function planBackup({ root, version, freeSpace, extraBytes = 0 }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(root, "backup", "releases", `${version || "update"}-${stamp}`);
  const files = filesToCopy(root);
  const need = files.reduce((sum, file) => sum + file.size, 0);
  // Setup also keeps the old program aside (App.previous) and writes the new one: both live on this drive.
  const program = treeBytes(path.join(root, "App")) + Math.max(0, Number(extraBytes) || 0);
  fs.mkdirSync(path.join(root, "backup", "releases"), { recursive: true });
  const free = freeSpace(path.join(root, "backup", "releases"));
  const required = Math.ceil(need * 1.1) + program + 256 * 1048576;
  if (free !== null && free < required) {
    const drive = path.parse(path.resolve(root)).root || "this drive";
    return {
      dir,
      files,
      error: `Not enough free disk space for the safety backup and the new program on ${drive}: about ${mb(required)} are needed and ${mb(free)} are free. Free some space (or remove old folders under backup\\releases) and try again — nothing was changed.`,
    };
  }
  return { dir, files, error: "" };
}

/**
 * What a backup covers, so a caller never has to guess. `copied` are the folders his files were copied from; `absent` is a
 * backed-up folder that did not exist (nothing to lose); `keptInPlace` is owner data that exists but is too large to copy
 * into every backup (models, voices, downloads ...): an update never touches it, and a rollback does not restore it, so it is
 * not part of the safety copy. `complete` is true when every backed-up folder that exists was copied (a copy that fails is
 * an error, never a partial result).
 */
function backupScope(root, files) {
  const present = (name) => fs.existsSync(path.join(root, name));
  const copied = PROTECTED.filter((name) => isFolder(path.join(root, name)));
  const done = new Set(copied);
  const absent = PROTECTED.filter((name) => !present(name));
  const keptInPlace = MUST_PRESERVE.filter(
    (name) => !PROTECTED.includes(name) && present(name),
  ).sort();
  return {
    copied,
    files: files.length,
    absent,
    keptInPlace,
    complete: PROTECTED.every((name) => done.has(name) || !present(name)),
  };
}

function finishBackup({ root, dir, files, version, product }) {
  const scope = backupScope(root, files);
  writeJson(path.join(dir, "backup.json"), {
    at: Date.now(),
    version: version || null,
    product: productId(product),
    ...scope,
  });
  return { ok: true, backup: dir, ...scope };
}
/** A temporary file that is gone since it was listed is no loss; every other failure stops the backup. */
const vanished = (error, from) => error?.code === "ENOENT" && !fs.existsSync(from);

function backupState({ root, version, freeSpace = freeBytes, product }) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  let dir = "";
  try {
    const plan = planBackup({ root, version, freeSpace });
    dir = plan.dir;
    if (plan.error) return { ok: false, error: plan.error };
    fs.mkdirSync(dir, { recursive: true });
    for (const { rel } of plan.files) {
      const to = path.join(dir, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      try {
        fs.copyFileSync(path.join(root, rel), to);
      } catch (error) {
        if (!vanished(error, path.join(root, rel))) throw error;
      }
    }
    return finishBackup({ root, dir, files: plan.files, version, product });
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
}

/**
 * The same backup without freezing the window: the copy runs on the async file
 * API, so a large database or memory store does not make FRIDAY "Not responding"
 * while the safety copy is taken. The installer path uses this one.
 */
async function backupStateAsync({ root, version, freeSpace = freeBytes, product, extraBytes = 0 }) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  let dir = "";
  try {
    const plan = planBackup({ root, version, freeSpace, extraBytes });
    dir = plan.dir;
    if (plan.error) return { ok: false, error: plan.error };
    await fs.promises.mkdir(dir, { recursive: true });
    // Eight at a time: many small files are quick, and the disk is not flooded.
    const queue = [...plan.files];
    const copyNext = async () => {
      for (let file = queue.pop(); file; file = queue.pop()) {
        const to = path.join(dir, file.rel);
        await fs.promises.mkdir(path.dirname(to), { recursive: true });
        try {
          await fs.promises.copyFile(path.join(root, file.rel), to);
        } catch (error) {
          if (vanished(error, path.join(root, file.rel))) continue;
          queue.length = 0;
          throw error;
        }
      }
    };
    const ended = await Promise.allSettled(Array.from({ length: 8 }, copyNext));
    const failed = ended.find((one) => one.status === "rejected");
    if (failed) throw failed.reason;
    return finishBackup({ root, dir, files: plan.files, version, product });
  } catch (error) {
    if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, error: `Backup failed: ${error.message}` };
  }
}

/**
 * Every update copies the protected data aside, so the copies would pile up
 * until a later backup no longer fits. After a healthy start keep the newest
 * few; never touch the one a pending rollback still needs.
 */
function pruneBackups({ root, keep = 2, product } = {}) {
  if (!root) return { ok: false, removed: [] };
  const base = path.join(root, "backup", "releases");
  let names = [];
  try {
    names = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return { ok: true, removed: [] };
  }
  const pending = readFor(stateFile(root), product);
  const inUse = pending?.backup ? path.resolve(pending.backup) : "";
  const all = names
    .map((e) => ({ name: e.name, full: path.join(base, e.name) }))
    .map((row) => ({ ...row, at: fs.statSync(row.full).mtimeMs }))
    .map((row) => ({
      ...row,
      // Cut short = something was copied but backup.json (written last) never was.
      whole:
        fs.existsSync(path.join(row.full, "backup.json")) ||
        (() => {
          try {
            return fs.readdirSync(row.full).length === 0;
          } catch {
            return true;
          }
        })(),
    }));
  // A copy that was cut short (power loss) has no backup.json: it never counts toward the ones kept, and it is removed
  // once it is old enough not to be a copy in progress.
  const rows = all.filter((row) => row.whole).sort((a, b) => b.at - a.at);
  const removed = [];
  for (const row of all.filter((r) => !r.whole && Date.now() - r.at > 10 * 60 * 1000)) {
    if (inUse && path.resolve(row.full) === inUse) continue;
    try {
      fs.rmSync(row.full, { recursive: true, force: true });
      removed.push(row.name);
    } catch {
      /* next time */
    }
  }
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
function beginInstall({
  root,
  version,
  currentVersion,
  installer,
  backup,
  sha256: hash,
  signed = null,
  product,
  channel = null,
}) {
  try {
    return {
      ok: true,
      pending: writeJson(stateFile(root), {
        state: "installing",
        // The update channel the owner chose for this install: applied only once the new version comes up healthy.
        targetChannel: channel || null,
        bootAttempts: 0,
        product: productId(product),
        startedAt: Date.now(),
        version,
        from: currentVersion,
        installer,
        backup,
        sha256: hash || null,
        // true: a valid FRIDAY publisher signature; false: unsigned (the hash is the only proof); null: not checked.
        signed,
        // The build that is being replaced is the one we roll back to.
        previousInstaller: readFor(stableFile(root), product)?.installer || null,
      }),
    };
  } catch (error) {
    return { ok: false, error: `Update state could not be recorded: ${error.message}` };
  }
}

/**
 * How a Portable update ended, written into the same records a Setup update leaves, so the page shows the same
 * "Update complete" notice or the same failed offer. `ok` true: the new file came up. `ok` false: the old file is
 * running again. The failed record names no `from`, so the health check offers it instead of clearing it.
 */
function recordPortableOutcome({
  root,
  product,
  ok,
  from = "",
  to = "",
  backup = "",
  now = Date.now,
}) {
  if (!root || !to) return { ok: false };
  try {
    if (ok) {
      writeJson(resultFile(root), {
        product: productId(product),
        from: from || null,
        to: String(to),
        at: now(),
        backup: backup ? path.basename(String(backup)) : null,
        installer: null,
        seen: false,
      });
    } else {
      writeJson(stateFile(root), {
        state: "failed",
        product: productId(product),
        version: String(to),
        from: null,
        backup: backup || null,
        failedAt: now(),
        offerShown: false,
      });
    }
    return { ok: true };
  } catch {
    return { ok: false };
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

// ------------------------------------------------------------ confirmation --

/**
 * The owner's yes, asked by main itself. The page's own flags (acceptChannelSwitch, acceptTest, acceptUnverified)
 * only say the page already showed its confirmation; a page that is not trusted could forge them, so main opens a
 * native dialog of its own for each of them. `ask(options)` shows it and answers the index of the pressed button;
 * with no window (readiness, self-test, headless) there is no `ask`, and the answer is no. An answer is used once for
 * the one downloaded installer the dialog names (version, channel and checksum) and is never remembered.
 */
async function approveInstall({
  kind,
  staged = {},
  fromChannel = "stable",
  toChannel = "stable",
  ask,
} = {}) {
  if (typeof ask !== "function") return false;
  const test = kind === "test" || (kind === "channel" && toChannel === "test");
  const message =
    kind === "downgrade"
      ? `Go back to an older version (v${staged.version || "?"})?`
      : kind === "unverified"
        ? "This release has no checksum. Install anyway?"
        : kind === "channel"
          ? `Switch to the ${toChannel === "test" ? "test" : "stable"} channel?`
          : "Install this TEST build?";
  const yes =
    kind === "downgrade"
      ? "Install older version"
      : kind === "unverified"
        ? "Install anyway"
        : kind === "channel"
          ? "Switch and install"
          : "Install test build";
  const detail = [
    `FRIDAY v${staged.version || "?"}${staged.source ? ` (${staged.source})` : ""}, checksum ${String(staged.sha256 || "").slice(0, 12)}.`,
    kind === "channel"
      ? `This moves FRIDAY from the ${fromChannel} channel to the ${toChannel} channel.`
      : "",
    test
      ? "A TEST build is for trying things out and may be less stable than an official release."
      : "",
    kind === "unverified"
      ? "The release publishes no checksum list, so FRIDAY cannot prove this file is the published one."
      : "",
    kind === "downgrade"
      ? `This FRIDAY is v${staged.currentVersion || "newer"}. The newer version may have changed your data in ways the older one does not understand. A backup of your data is taken first and stays available to restore.`
      : "",
    "Your data is backed up first.",
  ]
    .filter(Boolean)
    .join("\n\n");
  try {
    const answer = await ask({
      type: "warning",
      buttons: [yes, "Cancel"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: "FRIDAY update",
      message,
      detail,
    });
    return answer === 0;
  } catch {
    return false;
  }
}

/**
 * Work an update would cut short: Setup closes FRIDAY, and a fine-tune has no checkpoint to resume from. `counts` is
 * `{ finetune: boolean, downloads: number, installJobs: number }`. Returns the plain names of what is running.
 */
function runningWork(counts = {}) {
  const names = [];
  if (counts.finetune) names.push("a fine-tune");
  if (counts.downloads > 0)
    names.push(counts.downloads === 1 ? "a model download" : `${counts.downloads} model downloads`);
  if (counts.installJobs > 0)
    names.push(
      counts.installJobs === 1
        ? "an Install Manager job"
        : `${counts.installJobs} Install Manager jobs`,
    );
  if (counts.assetDownloads > 0)
    names.push(
      counts.assetDownloads === 1
        ? "a release download"
        : `${counts.assetDownloads} release downloads`,
    );
  if (counts.agents > 0)
    names.push(counts.agents === 1 ? "an agent run" : `${counts.agents} agent runs`);
  if (counts.tasks > 0)
    names.push(counts.tasks === 1 ? "a chat or task" : `${counts.tasks} chats or tasks`);
  if (counts.auto) names.push("an Auto mode session");
  else if (counts.listening) names.push("a voice session");
  return names;
}

/**
 * The owner's second yes when work is running, asked by main itself. Nothing running: true without asking. With work
 * running and no way to ask (no window), the answer is no, so a silent path never cuts a fine-tune short.
 */
async function confirmWorkLoss({ work = [], ask } = {}) {
  if (!work.length) return true;
  if (typeof ask !== "function") return false;
  try {
    const answer = await ask({
      type: "warning",
      buttons: ["Install anyway", "Wait"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: "FRIDAY update",
      message: `FRIDAY is busy with ${work.join(" and ")}.`,
      detail:
        "Installing now stops it. Downloads continue from where they stopped, but a fine-tune starts over. Install anyway?",
    });
    return answer === 0;
  } catch {
    return false;
  }
}

// --------------------------------------------------------------- signature --

const SIGNATURE_TIMEOUT_MS = 20_000;
const SIGNATURE_SCRIPT =
  "$ErrorActionPreference='Stop';" +
  "$s=Get-AuthenticodeSignature -LiteralPath $env:FRIDAY_SIGN_FILE;" +
  "$n='';$t='';if($s.SignerCertificate){$n=$s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false);$t=$s.SignerCertificate.Thumbprint};" +
  "ConvertTo-Json -Compress @{Status=[string]$s.Status;Signer=$n;Thumbprint=$t}";

/** Whether the PE file carries a certificate table (data directory 4): a signature is present, valid or not. */
function hasEmbeddedSignature(file) {
  let fd = -1;
  try {
    fd = fs.openSync(file, "r");
    const head = Buffer.alloc(64);
    if (fs.readSync(fd, head, 0, 64, 0) < 64 || head.toString("latin1", 0, 2) !== "MZ")
      return false;
    const pe = head.readUInt32LE(0x3c);
    if (pe < 64 || pe > 1_048_576) return false;
    const buffer = Buffer.alloc(24 + 240);
    const got = fs.readSync(fd, buffer, 0, buffer.length, pe);
    if (got < 24 + 112 + 40 || buffer.toString("latin1", 0, 4) !== "PE\0\0") return false;
    const magic = buffer.readUInt16LE(24);
    const directories = 24 + (magic === 0x20b ? 112 : magic === 0x10b ? 96 : -1);
    if (directories < 24 || directories + 40 > got) return false;
    return buffer.readUInt32LE(directories + 4 * 8 + 4) > 0;
  } catch {
    return false;
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {
        /* closed */
      }
    }
  }
}

/** PowerShell with an argument array: the path travels in an environment variable, never inside a command string. */
function powershellRunner(execFile) {
  const exe = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return ({ file, timeoutMs }) =>
    new Promise((resolve, reject) => {
      execFile(
        exe,
        ["-NoProfile", "-NonInteractive", "-Command", SIGNATURE_SCRIPT],
        {
          env: { ...process.env, FRIDAY_SIGN_FILE: file },
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 1_048_576,
        },
        (error, stdout) => (error ? reject(error) : resolve(String(stdout || ""))),
      );
    });
}

/**
 * Optional Authenticode check, run right before the installer starts. FRIDAY's builds are unsigned today, so an
 * unsigned file is allowed on the strength of its hash (and recorded signed:false); a valid signature must be the
 * FRIDAY publisher's; every other status refuses. A check that cannot run or times out refuses only when the file
 * carries a signature block, since then a signature IS present. Never throws; skipped off Windows.
 */
async function checkSignature({
  file,
  publisher = "",
  platform = process.platform,
  run,
  execFile = require("node:child_process").execFile,
  timeoutMs = SIGNATURE_TIMEOUT_MS,
  pinned = [],
} = {}) {
  if (platform !== "win32") return { ok: true, skipped: true, signed: null, status: "Skipped" };
  let answer = null;
  try {
    const raw = await (run || powershellRunner(execFile))({ file, timeoutMs });
    const parsed = JSON.parse(String(raw).trim());
    if (parsed && typeof parsed.Status === "string") answer = parsed;
  } catch {
    answer = null;
  }
  if (!answer) {
    if (hasEmbeddedSignature(file)) {
      return {
        ok: false,
        signed: null,
        status: "Unchecked",
        error:
          "The installer carries a digital signature that could not be checked, so it was not run.",
      };
    }
    return { ok: true, signed: false, status: "Unchecked" };
  }
  const status = answer.Status;
  const signer = String(answer.Signer || "").trim();
  if (status === "NotSigned") return { ok: true, signed: false, status };
  if (status !== "Valid") {
    return {
      ok: false,
      signed: null,
      status,
      error: `The installer's digital signature is not valid (${status}), so it was not run.`,
    };
  }
  // The publisher is "<owner> (<github>)"; a certificate names the owner, so the name before " (" is what must match.
  const owner = String(publisher).split(" (")[0].trim().toLowerCase();
  const named = signer.toLowerCase();
  const thumbprint = String(answer.Thumbprint || "")
    .replace(/\s+/g, "")
    .toUpperCase();
  const pins = (pinned || [])
    .map((value) => String(value).replace(/\s+/g, "").toUpperCase())
    .filter(Boolean);
  if (!owner || (named !== owner && named !== String(publisher).trim().toLowerCase())) {
    return {
      ok: false,
      signed: null,
      status,
      signer,
      error: "The installer is signed by another publisher than FRIDAY's, so it was not run.",
    };
  }
  if (pins.length && !pins.includes(thumbprint)) {
    return {
      ok: false,
      signed: null,
      status,
      signer,
      error:
        "The installer's certificate is not the one FRIDAY has pinned for updates, so it was not run.",
    };
  }
  return { ok: true, signed: true, status, signer };
}

// ------------------------------------------------------------------ launch --

/**
 * The flags of an in-place update, the same ones electron-updater passes to an
 * electron-builder NSIS installer: /S runs it without the wizard, --updated
 * marks it as an upgrade of the installed copy (same folder, same data), and
 * --force-run starts FRIDAY again when the install is finished.
 */
const SILENT_UPDATE_ARGS = ["/S", "--updated", "--force-run"];

const escapePercent = (value) => String(value).replace(/%/g, "%%");
// Outside quotes a batch file also needs the operators of cmd made literal.
const escapeUnquoted = (value) => escapePercent(value).replace(/([\^&|<>()])/g, "^$1");

function writeScriptFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

/**
 * How to start the verified installer so the update needs no clicks and always ends with FRIDAY open. `start /wait`
 * makes cmd wait for the installer; if it exits with an error the still-installed app is opened instead, so a failed
 * update never leaves FRIDAY closed. `root` adds /D=<root>, the last and unquoted argument NSIS reads.
 *
 * Setup always runs from <updates>\run-update.cmd (rewritten every time, with only these paths in it): it records
 * Setup's exit code in last-setup-exit.txt so a refused update is explained by its real reason (2 = folder refused or
 * FRIDAY could not be closed, 3 = new program not written, previous restored), reopens the app on a non-zero code,
 * switches to UTF-8 and doubles percent signs. Returns null off Windows, for a path that holds a quote or a line break
 * (which Windows never allows), and when that batch file cannot be written or no folder is known to keep it in: the
 * caller refuses the update and never starts Setup directly, because a refused Setup would then leave FRIDAY closed.
 */
function installerLaunch({
  file,
  appExe = "",
  root = "",
  platform = process.platform,
  writeScript = writeScriptFile,
  scriptDir = "",
} = {}) {
  if (platform !== "win32" || !file) return null;
  if (/["\r\n]/.test(`${file}${appExe}${root}`)) return null;
  let folder = "";
  if (root) {
    const normal = path.win32.normalize(String(root)).replace(/(?<=[^:\\])\\+$/, "");
    if (/^[A-Za-z]:\\[^*?]+$/.test(normal) && !/\s$/.test(normal)) folder = normal;
  }
  const args = SILENT_UPDATE_ARGS.join(" ");
  const options = {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    windowsVerbatimArguments: true,
  };
  const dir = scriptDir || (root ? path.join(root, "updates") : "");
  if (!dir) return null;
  const script = path.join(dir, "run-update.cmd");
  // The exit code of Setup is left in last-setup-exit.txt (digits only) for the next start to explain.
  const lines = [
    "@echo off",
    "setlocal DisableDelayedExpansion",
    "chcp 65001 >nul",
    `start "" /wait "${escapePercent(file)}" ${args}${folder ? ` /D=${escapeUnquoted(folder)}` : ""}`,
    'set "FRIDAY_SETUP_EXIT=%errorlevel%"',
    '>"last-setup-exit.txt" echo %FRIDAY_SETUP_EXIT%',
    ...(appExe ? [`if not "%FRIDAY_SETUP_EXIT%"=="0" start "" "${escapePercent(appExe)}"`] : []),
  ];
  try {
    writeScript(script, `${lines.join("\r\n")}\r\n`);
  } catch {
    return null;
  }
  // cmd runs the file by an explicit .\ path from its own folder: a percent sign in the folder is never parsed, and a
  // bare name would not be looked up in the current folder where NoDefaultCurrentDirectoryInExePath is set.
  return {
    command: "cmd.exe",
    args: ["/d", "/c", ".\\run-update.cmd"],
    options: { ...options, cwd: dir },
  };
}

/**
 * The folder Setup is told to install into (/D=), or "" to let Setup use the folder it registered. Only the folder
 * that really holds the running program counts: <root>/App/FRIDAY.exe (or TestApp). After "Change FRIDAY folder"
 * the workspace root can differ from it, and forcing it would install a second program there.
 */
function installFolderFor({ execPath = "", root = "", platform = process.platform } = {}) {
  if (platform !== "win32" || !execPath || !root) return "";
  const win = path.win32;
  const appDir = win.dirname(win.normalize(String(execPath)));
  if (!/^(?:App|TestApp)$/i.test(win.basename(appDir))) return "";
  const parent = win.dirname(appDir).replace(/\\+$/, "");
  const workspace = win.normalize(String(root)).replace(/\\+$/, "");
  return parent.toLowerCase() === workspace.toLowerCase() ? workspace : "";
}

/**
 * Keep the newest few downloaded installers and delete the rest. Each one is
 * about 200 MB and an update leaves it behind. The installer that stable.json
 * names (the last build that started healthy) and the one a pending update
 * would roll back to are kept as well, however old, so a rollback installer
 * always exists. Only files in <root>/updates/installers are touched.
 */
function pruneInstallers({ root, keep = 2, product } = {}) {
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
    [
      readFor(stableFile(root), product)?.installer,
      readFor(stateFile(root), product)?.previousInstaller,
    ]
      .filter((value) => typeof value === "string" && value)
      .map((value) => value.split(/[\\/]/).pop().toLowerCase()),
  );
  const removed = [];
  // A half-finished download nobody resumed within a week is just disk space.
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(part|verified)$|\.segments\.part\.json(\.tmp)?$/i.test(name)) continue;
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
      fs.rmSync(path.join(dir, `${row.name}.segments.part`), { force: true });
      fs.rmSync(path.join(dir, `${row.name}.segments.part.json`), { force: true });
      removed.push(row.name);
    } catch {
      /* a file the OS still holds is left for next time */
    }
  }
  return { ok: true, removed };
}

/** The last version that started up healthy — FRIDAY's stable anchor. */
const stable = (root, product) => readFor(stableFile(root), product);

const cleanVersion = (v) => String(v || "").replace(/^v/i, "");

function markStable({ root, version, installer, sha256: hash, product }) {
  // A plain start of the same version keeps the installer (and the checksum) recorded when that version was installed.
  const previous = readFor(stableFile(root), product);
  const same = previous && cleanVersion(previous.version) === cleanVersion(version);
  const kept = same ? previous.installer : null;
  return writeJson(stableFile(root), {
    product: productId(product),
    version,
    installer: installer || kept || null,
    // The checksum travels with its installer: "run the previous installer" refuses a file it cannot verify.
    sha256:
      installer || kept ? hash || (same && !installer ? previous.sha256 : null) || null : null,
    at: Date.now(),
  });
}

/**
 * The installer of the version that was running before an update, for the one-step "run the previous installer" after
 * a rollback. It is the stable record's installer, and it is only offered when it is still inside FRIDAY's
 * updates\\installers folder, is a .exe, and its SHA-256 equals the one recorded when that version was installed: a file
 * that went missing, changed, or has no recorded checksum is not run, and the error names where it was kept.
 */
async function previousInstaller({ root, product, hash = sha256Async }) {
  const record = root ? readFor(stableFile(root), product) : null;
  const file = typeof record?.installer === "string" ? record.installer : "";
  if (!file) return { ok: false, error: "FRIDAY has no record of the previous installer." };
  const where = `The previous installer was kept at ${file}.`;
  const real = (target) => {
    try {
      return fs.realpathSync(target);
    } catch {
      return "";
    }
  };
  const dir = real(path.join(root, "updates", "installers"));
  const actual = real(file);
  if (!actual || !dir) return { ok: false, error: `${where} It is no longer there.` };
  const rel = path.relative(dir, actual);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || /[\\/]/.test(rel))
    return {
      ok: false,
      error: `${where} It is not in FRIDAY's updates folder, so it was not run.`,
    };
  if (!/\.exe$/i.test(actual))
    return { ok: false, error: `${where} It is not a Windows installer.` };
  if (!/^[0-9a-f]{64}$/i.test(String(record.sha256 || "")))
    return { ok: false, error: `${where} No checksum was recorded for it, so it was not run.` };
  let digest = "";
  try {
    digest = await hash(actual);
  } catch {
    return { ok: false, error: `${where} It could not be read.` };
  }
  if (String(digest).toLowerCase() !== String(record.sha256).toLowerCase())
    return { ok: false, error: `${where} Its checksum no longer matches, so it was not run.` };
  return { ok: true, file: actual, version: String(record.version || ""), sha256: record.sha256 };
}

/**
 * Called once on every launch. Outcomes:
 *   • no pending record            → nothing happened, remember this version
 *   • pending matches this version → the update worked; it becomes stable (its installer is the next rollback target)
 *   • pending, still on the old version it came from → Setup never ran (refused, or the app could not close): nothing
 *     was changed, the record is cleared and no rollback is offered
 *   • pending is another version   → unhealthy; reported once, the next start clears the record
 */
/** The plain reason a Setup that never changed anything gives the owner, from the exit code its launcher left. */
function setupNotRunMessage(running, exitCode) {
  const reason =
    exitCode === 2
      ? "Setup refused the folder or could not close FRIDAY"
      : exitCode === 3
        ? "Setup could not write the new program completely, so it put the previous one back"
        : Number.isInteger(exitCode) && exitCode > 0
          ? `Setup stopped with code ${exitCode}`
          : "Setup did not run";
  return `The update did not start: ${reason}. FRIDAY is still v${running}.`;
}

/** The exit code the batch launcher left in <updates>/last-setup-exit.txt, read once and deleted; null when absent. */
function takeSetupExit({ root }) {
  if (!root) return null;
  const file = path.join(root, "updates", "last-setup-exit.txt");
  let code = null;
  try {
    const value = Number.parseInt(fs.readFileSync(file, "utf8").trim(), 10);
    code = Number.isInteger(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* read once is enough */
  }
  return code;
}

function failedHealth(pending, running) {
  return {
    ok: false,
    state: "failed",
    expected: pending.version,
    running,
    backup: pending.backup || null,
    previousInstaller: pending.previousInstaller || null,
    message: failedMessage(pending, running),
  };
}

/** The sentence that tells the owner a failed update did not come up. */
function failedMessage(pending, running) {
  if (pending.reason && cleanVersion(running) === cleanVersion(pending.version))
    return `Update to v${cleanVersion(pending.version)} started, but ${pending.reason}.`;
  return `Update to v${cleanVersion(pending.version)} did not start — FRIDAY is running v${cleanVersion(running)}.`;
}

/** The rollback offer of a failed update reached a visible window: the next start may clear the record. */
function offerCanBeSeen(win) {
  try {
    return Boolean(win && !win.isDestroyed?.() && win.isVisible() && !win.isMinimized());
  } catch {
    return false;
  }
}

/** The page says the offer was shown: counted only when the main window is visible and not minimised (not a tray start). */
function acknowledgeOffer({ root, product, win }) {
  return offerCanBeSeen(win) ? markOfferShown({ root, product }) : { ok: false };
}

/** The saved state the page may show: a failed update whose offer was already acknowledged is not offered again. */
function offerPending(root, product) {
  const pending = root ? readFor(stateFile(root), product) : null;
  return pending && pending.state === "failed" && pending.offerShown ? null : pending;
}

function markOfferShown({ root, product }) {
  if (!root) return { ok: false };
  const pending = readFor(stateFile(root), product);
  if (!pending || pending.state !== "failed") return { ok: false };
  try {
    writeJson(stateFile(root), { ...pending, offerShown: true });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Count a launch of the version a pending update installed. A new version that crashes before its health check ever
 * runs leaves the record at "installing"; the second launch on the same record is the signal to offer the recovery
 * from an early path (before any window). The health check clears the record, which resets the count.
 */
function noteBoot({ root, version, product }) {
  if (!root) return { attempts: 0, stuck: false };
  const pending = readFor(stateFile(root), product);
  if (!pending || pending.state !== "installing") return { attempts: 0, stuck: false };
  if (cleanVersion(pending.version) !== cleanVersion(version)) return { attempts: 0, stuck: false };
  const attempts = Number(pending.bootAttempts || 0) + 1;
  try {
    writeJson(stateFile(root), { ...pending, bootAttempts: attempts });
  } catch {
    /* the count is a bonus */
  }
  return {
    attempts,
    stuck: attempts >= 2,
    backup: pending.backup || null,
    previousInstaller: pending.previousInstaller || null,
    version: pending.version,
  };
}

/**
 * `proof` says whether the new version really works: `{ kernelReady, migrationError }`. A version that is up but whose
 * kernel is not ready, or whose data migration failed, is not "healthy" yet: the record is kept (state "waiting")
 * until `final` is true, then it becomes a failed update with the reason and the rollback is offered.
 */
/** The last completed update that the owner has not been told about yet (null once acknowledged). */
function updateResult(root, product, { ack = false } = {}) {
  if (!root) return null;
  const record = readFor(resultFile(root), product);
  if (!record || record.seen) return null;
  if (ack) writeJson(resultFile(root), { ...record, seen: true, seenAt: Date.now() });
  return record;
}

function healthCheck({
  root,
  version,
  installer,
  product,
  setupExit = null,
  proof = null,
  final = false,
}) {
  if (!root) return { ok: true, state: "no-root" };
  const pending = readFor(stateFile(root), product);
  const running = cleanVersion(version);
  // A record with no product (an older build wrote it, possibly a Test build into this shared folder): when it is not
  // this very update coming up it is reported once and cleared, never shown as a failure with a rollback.
  const legacy = readJson(stateFile(root));
  if (
    legacy &&
    !legacy.product &&
    productId(product) === DEFAULT_PRODUCT &&
    !(pending && running && cleanVersion(pending.version) === running)
  ) {
    fs.rmSync(stateFile(root), { force: true });
    markStable({ root, version, product });
    return {
      ok: true,
      state: "stable",
      version,
      legacy: true,
      message: `An update record from an older build (v${cleanVersion(legacy.from)} to v${cleanVersion(legacy.version)}) was cleared.`,
    };
  }
  if (!pending) {
    markStable({ root, version, product });
    return { ok: true, state: "stable", version };
  }
  const sameVersion = running && cleanVersion(pending.version) === running;
  if (sameVersion && pending.state === "installing" && proof) {
    const problem = proof.migrationError
      ? "its data migration failed"
      : proof.kernelReady === false
        ? "its AI service did not start"
        : "";
    if (problem && !final)
      return { ok: true, state: "waiting", version, expected: pending.version, reason: problem };
    if (problem) {
      const failed = { ...pending, state: "failed", reason: problem, failedAt: Date.now() };
      writeJson(stateFile(root), failed);
      return failedHealth(failed, running);
    }
  }
  // A failed record that names a reason (the version ran but was not healthy) stays offered until the page showed it.
  // A record that failed only because the AI service was slow to start is settled as updated when the service is up now.
  const lateRecovered =
    sameVersion &&
    pending.state === "failed" &&
    /AI service did not start/i.test(String(pending.reason || "")) &&
    proof?.kernelReady === true &&
    !proof?.migrationError;
  const failedButRunning =
    !lateRecovered &&
    sameVersion &&
    pending.state === "failed" &&
    pending.reason &&
    !pending.offerShown;
  if (failedButRunning) return failedHealth(pending, running);
  if (running && cleanVersion(pending.version) === running) {
    fs.rmSync(stateFile(root), { force: true });
    markStable({
      root,
      version,
      installer: installer || pending.installer,
      sha256: installer ? null : pending.sha256,
      product,
    });
    // Saved before the record above is gone, so the "Update complete" notice survives a window that was not up yet.
    try {
      writeJson(resultFile(root), {
        product: productId(product),
        from: pending.from || null,
        to: String(version || ""),
        at: Date.now(),
        backup: pending.backup ? path.basename(String(pending.backup)) : null,
        installer:
          installer || pending.installer
            ? path.basename(String(installer || pending.installer))
            : null,
        seen: false,
      });
    } catch {
      /* the notice is a courtesy; the update itself is already healthy */
    }
    return {
      ok: true,
      state: "updated",
      version,
      from: pending.from || null,
      targetChannel: pending.targetChannel || null,
    };
  }
  const fromRunning = Boolean(running) && cleanVersion(pending.from) === running;
  if (pending.state === "installing" && !fromRunning) {
    // The installer ran but the new version is not what is running now.
    const attempts = Number(pending.attempts || 0) + 1;
    const failed = { ...pending, state: "failed", attempts, failedAt: Date.now() };
    writeJson(stateFile(root), failed);
    return failedHealth(failed, running);
  }
  // A failed record whose rollback offer never reached a visible window stays and is offered again; one that was
  // shown is cleared now. The owner acting (rollback) or a newer update that comes up clears it too.
  if (pending.state === "failed" && !pending.offerShown && !fromRunning) {
    return failedHealth(pending, running);
  }
  // Nothing new came up, so the installer the caller offers never ran: the stable record keeps its own installer.
  fs.rmSync(stateFile(root), { force: true });
  markStable({ root, version, product });
  if (pending.state === "installing") {
    return {
      ok: true,
      state: "setup-not-run",
      version,
      expected: pending.version,
      message: setupNotRunMessage(running, setupExit),
    };
  }
  return { ok: true, state: "stable", version };
}

function ownBackup(root, named, product) {
  try {
    const base = fs.realpathSync(path.join(root, "backup", "releases"));
    const real = fs.realpathSync(String(named));
    const rel = path.relative(base, real);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || /[\\/]/.test(rel)) return "";
    const meta = readJson(path.join(real, "backup.json"));
    // A backup that names no product is never restored: it may belong to the other one.
    return meta && meta.product && productId(meta.product) === productId(product) ? real : "";
  } catch {
    return "";
  }
}

/** What a rollback needs before it touches anything: the backup to read and the folder the replaced data moves into. */
function rollbackPlan({ root, backup, product }) {
  const pending = readFor(stateFile(root), product);
  const named = backup || pending?.backup;
  if (!named || !fs.existsSync(named)) return { error: "No backup is available to roll back to." };
  // Only a backup FRIDAY made: a folder directly under <root>/backup/releases that holds its backup.json.
  const source = ownBackup(root, named, product);
  if (!source) return { error: "That folder is not one of FRIDAY's update backups." };
  // What the rollback replaces is moved aside, never deleted: the data the owner made after the update stays on disk.
  const aside = path.join(
    root,
    "backup",
    "rolled-back",
    new Date().toISOString().replace(/[:.]/g, "-"),
  );
  return { pending, source, aside };
}

function rollbackResult({ root, product, plan, restored }) {
  fs.rmSync(stateFile(root), { force: true });
  return {
    ok: true,
    restored,
    backup: plan.source,
    keptCurrent: fs.existsSync(plan.aside) ? plan.aside : null,
    previousInstaller: plan.pending?.previousInstaller || stable(root, product)?.installer || null,
  };
}

/**
 * What a rollback does, as steps, so the synchronous and the asynchronous run are one piece of code. Each file is judged by
 * its class today, so the backup of an older FRIDAY, which copied whole folders with FRIDAY's own files in them, is read
 * through the same filter: what is hers is never put back beside a newer version of the rest.
 *
 *   whole     settings, memory, brain data, database, old chats, plugin data: as they were at the backup, so what was made
 *             since lies in backup/rolled-back and never beside an older database
 *   items     his agents, skills, plugins, modules, workflows and tools: each one the backup holds comes back, one he made
 *             since stays
 *   missing   chats and pages (state), voice choices, corrected words, module data: a file comes back only when it is gone
 *             or damaged, so newer chats are never replaced by older ones
 */
const WHOLE = new Set(OWNERSHIP.backedUp);
const isDatabase = (rel) => /\.(?:sqlite3?|db)$/i.test(rel);
const SIDECARS = ["-wal", "-shm", "-journal"];

/** Is the live file unusable where the copy is good: empty, or no longer the JSON or the database the copy is? */
function isDamaged(live, copy) {
  try {
    const now = fs.readFileSync(live);
    if (!now.length) return fs.statSync(copy).size > 0;
    if (isDatabase(live)) return now.subarray(0, 15).toString("latin1") !== "SQLite format 3";
    if (/\.json$/i.test(live)) JSON.parse(now.toString("utf8"));
    return false;
  } catch (error) {
    if (!(error instanceof SyntaxError)) return false; // it cannot be read right now: it stays as it is
    try {
      JSON.parse(fs.readFileSync(copy, "utf8"));
      return true;
    } catch {
      return false;
    }
  }
}

function rollbackUnits(root, source) {
  const units = []; // { rel, mode: "swap" | "missing" }
  const newer = []; // settings and data made since the backup: they go aside, as they always did
  const list = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  const mixed = (rel) =>
    PATHS.some(
      (one) =>
        one.path.toLowerCase().startsWith(`${rel.toLowerCase()}/`) &&
        one.path.length > rel.length + 1 &&
        (isHers(one.path) || !isCopied(one)),
    );
  const his = (rel) => KINDS[classOf(rel).kind].group === "data";
  const visit = (rel, isDir) => {
    const one = classOf(rel);
    const whole = WHOLE.has(rel.split("/")[0]);
    if (isDir && mixed(rel)) {
      for (const entry of list(path.join(source, rel)))
        visit(`${rel}/${entry.name}`, entry.isDirectory());
      if (his(rel) && whole)
        for (const entry of list(path.join(root, rel))) {
          const child = `${rel}/${entry.name}`;
          if (his(child) && !fs.existsSync(path.join(source, child)))
            if (!/\.restoring$/.test(child)) newer.push(child);
        }
      return;
    }
    if (!KINDS[one.kind].putBack || !isCopied(one)) return;
    const items =
      one.kind === "custom" && isDir && one.path.toLowerCase() === `${rel}/`.toLowerCase();
    const missing = one.putBack === "missing" || (one.kind !== "custom" && !whole);
    if (isDir && (items || missing))
      for (const entry of list(path.join(source, rel)))
        visit(`${rel}/${entry.name}`, entry.isDirectory());
    else units.push({ rel, mode: missing ? "missing" : "swap" });
  };
  for (const top of PROTECTED) if (isFolder(path.join(source, top))) visit(top, true);
  return { units, newer };
}

/** Yields [operation, from, to]; the runner does it and sends an error back in, so the clean-up below is written once. */
function* rollbackSteps({ root, source, aside, restored }) {
  const moveAside = function* (rel) {
    const to = path.join(aside, rel);
    yield ["mkdir", path.dirname(to)];
    yield ["rename", path.join(root, rel), to];
    return to;
  };
  const { units, newer } = rollbackUnits(root, source);
  for (const { rel, mode } of units) {
    const from = path.join(source, rel);
    const to = path.join(root, rel);
    const staged = `${to}.restoring`;
    // A '.restoring' copy left by an interrupted rollback: put it in place when the folder is gone, else drop it.
    // It may be half a copy, so it is no reason to leave the whole one of the backup out below.
    const cut = fs.existsSync(staged) && !fs.existsSync(to);
    if (cut) yield ["rename", staged, to];
    const sidecar = SIDECARS.find((end) => rel.endsWith(end));
    if (mode === "missing") {
      // The working file of a database belongs to its database and to one moment: it comes with it, never alone.
      if (sidecar && isDatabase(rel.slice(0, -sidecar.length))) continue;
      if (!cut && fs.existsSync(to) && !isDamaged(to, from)) continue;
      if (isDatabase(rel))
        for (const end of SIDECARS)
          if (fs.existsSync(`${to}${end}`)) yield* moveAside(`${rel}${end}`);
    }
    // Copy beside the original first and swap it in only once the copy is whole: a copy that fails halfway (disk
    // full, a locked file) leaves the current one as it was instead of a half-restored one.
    let moved = "";
    try {
      yield ["rm", staged];
      yield ["mkdir", path.dirname(to)];
      yield ["cp", from, staged];
      if (fs.existsSync(to)) moved = yield* moveAside(rel);
      yield ["rename", staged, to];
      if (mode === "missing" && isDatabase(rel))
        for (const end of SIDECARS)
          if (fs.existsSync(`${from}${end}`)) yield ["cp", `${from}${end}`, `${to}${end}`];
    } catch (error) {
      // Put the current one back, so a failed swap never leaves it missing.
      if (moved && !fs.existsSync(to)) {
        try {
          yield ["rename", moved, to];
        } catch {
          /* it still exists under backup/rolled-back */
        }
      }
      yield ["rm", staged];
      throw error;
    }
    restored.add(rel.split("/")[0]);
  }
  for (const rel of newer) yield* moveAside(rel);
}

const HELD = /^(EPERM|EBUSY|EACCES)$/;
const RENAME_TRIES = 6;

/**
 * Put the owner's data back from a backup and report which installer can
 * reinstall the previous stable build. FRIDAY never runs it by herself.
 * Synchronous: used before any window exists (boot recovery). The Updates page uses `rollbackAsync`.
 */
function rollback({ root, backup, product }) {
  const plan = rollbackPlan({ root, backup, product });
  if (plan.error) return { ok: false, error: plan.error };
  const restored = new Set();
  const run = {
    mkdir: (at) => fs.mkdirSync(at, { recursive: true }),
    rm: (at) => fs.rmSync(at, { recursive: true, force: true }),
    cp: (from, to) => fs.cpSync(from, to, { recursive: true }),
    // An antivirus or the indexer can hold a folder for a moment.
    rename: (from, to) => {
      for (let i = 0; ; i += 1) {
        try {
          return fs.renameSync(from, to);
        } catch (error) {
          if (i >= RENAME_TRIES - 1 || !HELD.test(String(error?.code))) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150 * (i + 1));
        }
      }
    },
  };
  try {
    const steps = rollbackSteps({ root, ...plan, restored });
    for (let at = steps.next(); !at.done;) {
      const [what, ...args] = at.value;
      let failed = null;
      try {
        run[what](...args);
      } catch (error) {
        failed = error;
      }
      at = failed ? steps.throw(failed) : steps.next();
    }
  } catch (error) {
    return { ok: false, error: `Rollback failed: ${error.message}` };
  }
  return rollbackResult({ root, product, plan, restored: [...restored] });
}

/**
 * The same rollback with every copy and rename asynchronous: a data folder of several GB is restored while the
 * window keeps drawing and answering.
 */
async function rollbackAsync({ root, backup, product }) {
  const plan = rollbackPlan({ root, backup, product });
  if (plan.error) return { ok: false, error: plan.error };
  const restored = new Set();
  const run = {
    mkdir: (at) => fs.promises.mkdir(at, { recursive: true }),
    rm: (at) => fs.promises.rm(at, { recursive: true, force: true }),
    cp: (from, to) => fs.promises.cp(from, to, { recursive: true }),
    rename: async (from, to) => {
      for (let i = 0; ; i += 1) {
        try {
          return await fs.promises.rename(from, to);
        } catch (error) {
          if (i >= RENAME_TRIES - 1 || !HELD.test(String(error?.code))) throw error;
          await new Promise((resolve) => setTimeout(resolve, 150 * (i + 1)));
        }
      }
    },
  };
  try {
    const steps = rollbackSteps({ root, ...plan, restored });
    for (let at = steps.next(); !at.done;) {
      const [what, ...args] = at.value;
      let failed = null;
      try {
        await run[what](...args);
      } catch (error) {
        failed = error;
      }
      at = failed ? steps.throw(failed) : steps.next();
    }
  } catch (error) {
    return { ok: false, error: `Rollback failed: ${error.message}` };
  }
  return rollbackResult({ root, product, plan, restored: [...restored] });
}

/** Pending update record, for the Settings → Updates panel. */
const pendingUpdate = (root, product) => (root ? readFor(stateFile(root), product) : null);

module.exports = {
  PROTECTED,
  MUST_PRESERVE,
  SILENT_UPDATE_ARGS,
  pruneInstallers,
  pruneBackups,
  installerLaunch,
  installFolderFor,
  verifyArtifact,
  verifyArtifactAsync,
  productRoot,
  failedMessage,
  takeSetupExit,
  resolveStagedInstaller,
  approveInstall,
  checkSignature,
  markOfferShown,
  acknowledgeOffer,
  offerPending,
  offerCanBeSeen,
  sha256Async,
  backupState,
  backupStateAsync,
  beginInstall,
  recordPortableOutcome,
  healthCheck,
  updateResult,
  noteBoot,
  runningWork,
  confirmWorkLoss,
  rollback,
  rollbackAsync,
  previousInstaller,
  markStable,
  stable,
  pendingUpdate,
  cancelInstall,
  sha256,
};
