/**
 * Source-zip update, made crash-safe.
 *
 * The importer already unpacks into <root>/updates/import-<id> with guards, diffs,
 * backs up every top-level folder it will touch, copies file by file and restores
 * the backup on an error. This module wraps that path with what a power cut or a
 * crash in the middle needs:
 *
 *  - A journal, <root>/updates/source-apply.journal.json, written BEFORE each step
 *    (planned steps, finished steps, the staging folder, the backup folder). At the
 *    next start `recoverSourceApply` rolls an interrupted swap back from the backup
 *    (or drops a half-extracted staging folder) and never leaves a mixed tree.
 *  - A tree audit after any external extractor: no link, no entry outside the
 *    staging folder, entry and size limits.
 *  - Protection of the owner's local files (.env, config/*.local.*) on top of the
 *    importer's user-data rule (OWNERSHIP.data is never replaced).
 *  - needsSetup when package-lock.json, package.json or the kernel requirements
 *    changed. A source checkout never applies such an update by itself.
 *  - Retention: staged trees, old zips and import backups beyond the last two (and
 *    the backup a rollback would use) are removed; user data is never touched.
 * Nothing imports Electron; the importer, the downloader and the clock are injected.
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { isNeverPlaced, mayPlace, isHers } = require("./friday-contract.cjs");

const JOURNAL_VERSION = 1;
const STEPS = Object.freeze(["download", "verify", "extract", "scan", "backup", "swap", "record"]);

const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 20_000,
  maxTotalBytes: 512 * 1024 * 1024,
  maxMemberBytes: 256 * 1024 * 1024,
});

// One source update at a time in this process, and one update at a time on the folder: the shared lock of
// electron/update-record.cjs keeps this apply, `npm run update:root` and the assistant's own change from running together.
// A finished apply is written to the shared update record. Neither the result nor the messages change.
let activeRun = false;
async function exclusive(root, work, hint = "") {
  if (activeRun) {
    return {
      ok: false,
      applied: false,
      needsSetup: false,
      error: "A source update is already running. Wait for it to finish.",
    };
  }
  const gitBlock = gitCheckoutBlock(root);
  if (gitBlock) return gitBlock;
  activeRun = true;
  let lock = null;
  try {
    const shared = require("./update-record.cjs");
    const taken = root ? shared.acquireUpdateLock(root, "in-app") : null;
    if (taken && !taken.ok) {
      return { ok: false, applied: false, needsSetup: false, error: taken.message };
    }
    lock = taken;
    const result = await work();
    if (root && result?.ok && result.applied) {
      const state = await shared.gitStateAsync(root);
      // A folder without .git has no head to read: the commit this update installed (the branch channel passes it as the
      // ref) is the record, and an empty value never replaces a commit that was known.
      const commit = state.commit || (/^[0-9a-f]{40}$/i.test(String(hint)) ? String(hint) : "");
      shared.recordUpdate(root, {
        updatedBy: "in-app",
        ...(commit ? { sourceCommit: commit } : {}),
        ...(state.branch ? { branch: state.branch } : {}),
        localChanges: state.changed,
        // The packages and the build are older than this tree until the CMD chain runs: keep that fact (the build clears it).
        ...(result.needsSetup
          ? {
              pendingSetup: [
                ...new Set(
                  (result.dependencyChanges || [])
                    .map((d) => d.command)
                    .concat("npm run build:win"),
                ),
              ],
            }
          : {}),
      });
    }
    return result;
  } finally {
    if (lock) lock.release();
    activeRun = false;
  }
}

/**
 * A Git checkout is updated by `npm run update:root` (Git is its record of what is installed). A source archive laid
 * over it would leave a dirty tree that the next update:root refuses, so it is blocked here with the same pointer.
 * Returns the blocked result, or null when this folder is not a Git checkout.
 */
function gitCheckoutBlock(root) {
  try {
    if (!root || !fs.existsSync(path.join(root, ".git"))) return null;
  } catch {
    return null;
  }
  return {
    ok: false,
    applied: false,
    needsSetup: false,
    sourceUpdateBlocked: true,
    error:
      "This FRIDAY folder is a Git checkout. Update it from Settings > Updates > Update the whole folder, or with npm run update:root (npm run update:root:build also rebuilds it): a source archive would overwrite your Git tree.",
  };
}

const journalFile = (root) => path.join(root, "updates", "source-apply.journal.json");

function readJournal(root) {
  try {
    const journal = JSON.parse(fs.readFileSync(journalFile(root), "utf8"));
    return journal?.v === JOURNAL_VERSION ? journal : null;
  } catch {
    return null;
  }
}

function writeJournal(root, journal) {
  const file = journalFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(journal, null, 2));
  fs.renameSync(temp, file);
  return journal;
}

function startJournal(root, { tag, repo = "", now = Date.now } = {}) {
  return writeJournal(root, {
    v: JOURNAL_VERSION,
    id: crypto.randomBytes(5).toString("hex"),
    tag: String(tag || ""),
    repo,
    startedAt: now(),
    state: "running",
    staging: "",
    backup: "",
    zip: "",
    steps: STEPS.map((name) => ({ name, status: "pending", at: 0 })),
  });
}

/** Mark one step and persist it before the work it announces (status "running") or after it ("done"). */
function markStep(root, journal, name, status, extra = {}, now = Date.now) {
  const step = journal.steps.find((row) => row.name === name);
  if (step) {
    step.status = status;
    step.at = now();
  }
  Object.assign(journal, extra);
  return writeJournal(root, journal);
}

function finishJournal(root, journal, state, extra = {}, now = Date.now) {
  Object.assign(journal, extra, { state, endedAt: now() });
  return writeJournal(root, journal);
}

/** Local files a repository update must never replace, whatever the archive holds. */
const PROTECTED_LOCAL = [
  /^\.env(\..*)?$/i,
  /^config\/[^/]*\.local\.[a-z]+$/i,
  /^config\/(github|credentials|secrets?)\.json$/i,
  /^\.git(\/|$)/,
  /^node_modules\//,
];
/**
 * Renames system/update-archive.json (and its .bak) to .stale: a baseline that no longer matches the files. Nothing is
 * deleted (an older .stale is replaced by the newer one). Returns true when no baseline is left in place, false when a
 * file could not be moved (a locked file stays; the archive route then compares by hash and saves every replaced file).
 */
function setBaselineAside(root) {
  let clear = true;
  for (const name of ["update-archive.json", "update-archive.json.bak"]) {
    const file = path.join(root, "system", name);
    try {
      if (fs.existsSync(file)) fs.renameSync(file, `${file}.stale`);
    } catch {
      clear = false;
    }
  }
  return clear;
}

// One definition of the owner's data (electron/friday-contract.cjs): the same names the importer, the archive route and the
// CMD update protect. A release archive never places a file there, whether or not a file of that name exists yet.
const isProtectedLocal = (dest) =>
  PROTECTED_LOCAL.some((pattern) => pattern.test(String(dest).replace(/\\/g, "/"))) ||
  isNeverPlaced(dest);

/**
 * May the archive unpacked at `contentRoot` lay a file at this path? One rule for every route (friday-contract.cjs mayPlace):
 * its own table (config/project-structure.json, read as data) says that it brings the file, so a place this version does not
 * know yet still arrives, and no table of an archive opens a named place of the owner. An archive of before that table is
 * judged by the table of this version. Returns `(rel) => { ok, kind, reason }`.
 */
function placementOf(contentRoot) {
  const table = readJson(path.join(contentRoot, "config", "project-structure.json"));
  const incoming = Number(table?.version) >= 3 ? table : null;
  return (rel) => mayPlace(rel, incoming);
}

const sha256File = (file) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });

/**
 * Walk an extracted tree and refuse anything an archive must not create: a link
 * (symlink, junction), an entry that resolves outside `dir`, too many entries,
 * a member or a total above the limits. Returns { ok, entries, bytes, problem }.
 */
function auditTree(dir, limits = {}, fsImpl = fs) {
  const cap = { ...DEFAULT_LIMITS, ...limits };
  const base = path.resolve(dir);
  let entries = 0;
  let bytes = 0;
  let longest = 0;
  const stack = [base];
  while (stack.length) {
    const current = stack.pop();
    let names = [];
    try {
      names = fsImpl.readdirSync(current);
    } catch (error) {
      return { ok: false, entries, bytes, problem: `unreadable folder: ${error.message}` };
    }
    const lowered = new Set();
    for (const name of names) {
      const full = path.join(current, name);
      const rel = path.relative(base, full);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        return { ok: false, entries, bytes, problem: `unsafe archive entry: ${name}` };
      }
      // The same rules the pure-Node reader applies, for what an external extractor left behind: a name a Windows disk
      // cannot hold, and two names that are one file on a case-insensitive disk.
      if (require("./archive-safe.cjs").isUnsafeSegment(name) || lowered.has(name.toLowerCase())) {
        return { ok: false, entries, bytes, problem: `unsafe archive entry: ${rel}` };
      }
      lowered.add(name.toLowerCase());
      let info;
      try {
        info = fsImpl.lstatSync(full);
      } catch (error) {
        return { ok: false, entries, bytes, problem: `unreadable entry: ${error.message}` };
      }
      if (info.isSymbolicLink()) {
        return { ok: false, entries, bytes, problem: `unsafe archive entry (link): ${rel}` };
      }
      entries += 1;
      longest = Math.max(longest, rel.length);
      if (entries > cap.maxEntries) {
        return {
          ok: false,
          entries,
          bytes,
          problem: `archive has more than ${cap.maxEntries} entries`,
        };
      }
      if (info.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (info.size > cap.maxMemberBytes) {
        return { ok: false, entries, bytes, problem: `${rel} is larger than the member cap` };
      }
      bytes += info.size;
      if (bytes > cap.maxTotalBytes) {
        return { ok: false, entries, bytes, problem: "archive expands past the total cap" };
      }
    }
  }
  return { ok: true, entries, bytes, longest, problem: "" };
}

const hashFileSync = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/**
 * Whether node_modules was installed from the lockfile that is in the folder now. npm writes
 * node_modules/.package-lock.json at every install; each package it names must be the lockfile's version, and every
 * package the lockfile names must be there unless it is optional or for another OS or CPU. Returns
 * "missing" (no node_modules or no package.json: npm ci is due), "match" (nothing to install), "mismatch" (npm ci is due)
 * or "unknown" (no record of what was installed: only a changed package file decides).
 */
function npmInstallState(root) {
  if (!fs.existsSync(path.join(root, "package.json"))) return "match";
  const modules = path.join(root, "node_modules");
  if (!fs.existsSync(modules)) return "missing";
  const installed = readJson(path.join(modules, ".package-lock.json"));
  const lock = readJson(path.join(root, "package-lock.json"));
  if (!installed || !installed.packages || !lock || !lock.packages) return "unknown";
  for (const [name, entry] of Object.entries(installed.packages)) {
    const want = lock.packages[name];
    if (!want || want.version !== entry.version) return "mismatch";
  }
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!name || installed.packages[name]) continue;
    if (entry.optional || entry.devOptional || entry.os || entry.cpu || entry.link) continue;
    return "mismatch";
  }
  return "match";
}

/**
 * Which dependency files the incoming tree changes: package.json, package-lock.json
 * and the kernel's requirements / pyproject. `needsSetup` follows from any of them.
 */
function detectDependencyChanges({ root, contentRoot }) {
  const found = [];
  const check = (rel, command) => {
    const incoming = path.join(contentRoot, rel);
    if (!fs.existsSync(incoming)) return;
    const current = path.join(root, rel);
    if (!fs.existsSync(current) || hashFileSync(current) !== hashFileSync(incoming)) {
      found.push({ file: rel.replace(/\\/g, "/"), command });
    }
  };
  check("package.json", "npm ci");
  check("package-lock.json", "npm ci");
  check(path.join("kernel", "pyproject.toml"), "npm run setup:python");
  try {
    for (const name of fs.readdirSync(path.join(contentRoot, "kernel"))) {
      if (/^requirements[^/]*\.txt$/.test(name))
        check(path.join("kernel", name), "npm run setup:python");
    }
  } catch {
    /* no kernel folder in this archive */
  }
  return found;
}

/**
 * Download -> verify -> extract -> scan -> backup -> swap -> record, journaled.
 * `download()` returns { ok, file, bytes } (the verified engine in github-assets);
 * `expectedSha256` is the published digest of that exact archive when the release
 * lists one. `record(result)` stores the installed ref.
 */
async function applySourceZip(options) {
  return exclusive(options && options.root, () => runSourceZip(options), options && options.tag);
}

async function runSourceZip({
  root,
  importer,
  tag,
  repo = "",
  download,
  expectedSha256 = "",
  record = () => {},
  onProgress = () => {},
  now = Date.now,
  limits = {},
  blockOnDependencies = false,
  longPaths = {},
  archiveProblem = (file) => require("./resilient-download.cjs").archiveProblem(file),
}) {
  if (!root)
    return {
      ok: false,
      applied: false,
      needsSetup: false,
      error: "No FRIDAY workspace is selected.",
    };
  // A journal still "running" here belongs to a process that died: undo it before starting again.
  recoverSourceApply({ root, importer, now, alive: () => false });
  const step = (phase, percent) => onProgress({ phase, state: "APPLYING", percent });
  let journal = startJournal(root, { tag, repo, now });
  const fail = (error, extra = {}) => {
    finishJournal(root, journal, "failed", { error: String(error) }, now);
    return { ok: false, applied: false, needsSetup: false, error: String(error), ...extra };
  };

  journal = markStep(root, journal, "download", "running", {}, now);
  const got = await download();
  if (!got?.ok) {
    return fail(got?.error || "The source archive could not be downloaded.", {
      ...(got?.cancelled ? { cancelled: true } : {}),
    });
  }
  journal = markStep(root, journal, "download", "done", { zip: got.file }, now);

  // The archive must be whole, and match the published digest when the release lists one.
  journal = markStep(root, journal, "verify", "running", {}, now);
  step("Verifying the archive", 15);
  const problem = archiveProblem(got.file);
  if (problem) {
    fs.rmSync(got.file, { force: true });
    return fail(problem);
  }
  const digest = await sha256File(got.file);
  if (expectedSha256 && digest.toLowerCase() !== String(expectedSha256).toLowerCase()) {
    fs.rmSync(got.file, { force: true });
    return fail("Checksum mismatch: the source archive does not match the published release.");
  }
  journal = markStep(
    root,
    journal,
    "verify",
    "done",
    { sha256: digest, verified: Boolean(expectedSha256) },
    now,
  );

  journal = markStep(root, journal, "extract", "running", {}, now);
  step("Extracting the archive safely", 30);
  const scan = await importer.scanImport({ root, source: got.file, layout: "repo", onProgress });
  if (!scan?.ok) return fail(scan?.error || "The archive could not be extracted.");
  journal = markStep(root, journal, "extract", "done", { staging: scan.staging }, now);

  return runStaged({
    root,
    importer,
    scan,
    journal,
    tag,
    record,
    onProgress,
    now,
    limits,
    blockOnDependencies,
    digest,
    verified: Boolean(expectedSha256),
    longPaths,
  });
}

/**
 * Audit, back up and swap an archive that is already extracted (`scan` from importer.scanImport), journaled.
 * Used by applySourceZip and by the background auto-apply of a source checkout. With `blockOnDependencies`
 * nothing is applied when package.json, the lock file or the kernel requirements would change: the result is
 * { ok:true, applied:false, needsSetup:true, blocked:true } and the staged tree is removed.
 */
async function applyStaged(options) {
  return exclusive(options && options.root, () => runStaged(options), options && options.tag);
}

async function runStaged({
  root,
  importer,
  scan,
  journal: given = null,
  tag,
  repo = "",
  record = () => {},
  onProgress = () => {},
  now = Date.now,
  limits = {},
  blockOnDependencies = false,
  digest = "",
  verified = false,
  longPaths = {},
  keep = null,
  writesBaseline = false,
}) {
  // A journal an earlier apply left "running" (a swap it could not undo) is put back first, never overwritten by this one.
  if (!given) recoverSourceApply({ root, importer, now, alive: () => false });
  let journal = given || startJournal(root, { tag, repo, now });
  if (!given) {
    for (const name of ["download", "verify", "extract"]) {
      journal = markStep(
        root,
        journal,
        name,
        "done",
        name === "extract" ? { staging: scan.staging } : {},
        now,
      );
    }
  }
  const step = (phase, percent) => onProgress({ phase, state: "APPLYING", percent });
  const fail = (error, extra = {}) => {
    finishJournal(root, journal, "failed", { error: String(error) }, now);
    return { ok: false, applied: false, needsSetup: false, error: String(error), ...extra };
  };
  // A swap that failed and could not be undone: the journal stays "running" with the swap failed and the backup named, so
  // recoverSourceApply puts the old files back at the next app start or update run (never "failed", which nothing retries).
  const leaveForRecovery = (backup, error, undone) => {
    const details = {
      backup,
      error: String((error && error.message) || error || ""),
      ...(undone && undone.error ? { rollbackError: String(undone.error) } : {}),
    };
    try {
      journal = markStep(root, journal, "swap", "failed", details, now);
    } catch {
      /* no room for a line more: the journal on the disk already names the backup, and that is enough to go back */
    }
    const why = String((error && error.message) || error || "The update could not be applied.");
    return {
      ok: false,
      applied: false,
      needsSetup: false,
      rolledBack: false,
      recoveryPending: true,
      backup,
      error: /could not all be put back/.test(why)
        ? `${why} The next start of FRIDAY or the next npm run update:root puts them back from it.`
        : `${why} The old files could not all be put back; the next start of FRIDAY or the next npm run update:root puts them back from ${backup}.`,
    };
  };
  journal = markStep(root, journal, "scan", "running", {}, now);
  const audit = auditTree(scan.staging, limits);
  if (!audit.ok) {
    fs.rmSync(scan.staging, { recursive: true, force: true });
    return fail(`The archive was refused: ${audit.problem}`);
  }
  const dependencyChanges = detectDependencyChanges({ root, contentRoot: scan.contentRoot });
  journal = markStep(
    root,
    journal,
    "scan",
    "done",
    { dependencyChanges, entries: audit.entries },
    now,
  );
  if (blockOnDependencies && dependencyChanges.length) {
    fs.rmSync(scan.staging, { recursive: true, force: true });
    finishJournal(root, journal, "blocked", {}, now);
    return {
      ok: true,
      applied: false,
      needsSetup: true,
      blocked: true,
      dependencyChanges,
      backup: null,
    };
  }

  // Windows without long paths: a file that would land past the limit stops the apply before anything is backed up.
  const prefix = scan.contentRoot ? path.relative(scan.staging, scan.contentRoot) : "";
  const pathsProblem = await require("./windows-path-limit.cjs").longPathProblem({
    root,
    longest: Math.max(0, (audit.longest || 0) - (prefix ? prefix.length + 1 : 0)),
    ...longPaths,
  });
  if (pathsProblem) {
    fs.rmSync(scan.staging, { recursive: true, force: true });
    return fail(pathsProblem);
  }

  step("Backing up and applying", 55);
  journal = markStep(root, journal, "backup", "running", {}, now);
  // A path the archive's own .gitignore names is never source (a GitHub archive never carries one): a local zip of a used
  // folder that carries the owner's settings (config/friday-settings.json and the like) never lays them over this folder.
  const ignoredByArchive =
    typeof importer.gitignoreMatcher === "function" && scan.contentRoot
      ? importer.gitignoreMatcher(scan.contentRoot)
      : () => false;
  const place = scan.contentRoot ? placementOf(scan.contentRoot) : () => ({ ok: true });
  let applied;
  try {
    applied = await importer.applyImport({
      root,
      scan: { ...scan, githubRef: tag, layout: "repo" },
      keep: (dest) =>
        isProtectedLocal(dest) ||
        !place(dest).ok ||
        ignoredByArchive(dest) ||
        (typeof keep === "function" && keep(dest)),
      onBackup: (backup) => {
        // Written before the first file is copied: a crash after this point rolls back from it.
        journal = markStep(root, journal, "backup", "done", { backup }, now);
        journal = markStep(root, journal, "swap", "running", {}, now);
      },
      onProgress,
    });
  } catch (error) {
    // An unexpected throw mid-swap: undo from the backup the journal already names.
    const undone =
      journal.backup && importer.rollbackImport
        ? importer.rollbackImport({ root, backup: journal.backup })
        : { ok: false };
    if (!undone.ok && journal.backup) return leaveForRecovery(journal.backup, error, undone);
    finishJournal(
      root,
      journal,
      undone.ok ? "rolled-back" : "failed",
      { error: String(error?.message || error) },
      now,
    );
    return {
      ok: false,
      applied: false,
      needsSetup: false,
      rolledBack: Boolean(undone.ok),
      backup: journal.backup || null,
      error: `The update was undone: ${String(error?.message || error)}`,
    };
  }
  if (!applied?.ok) {
    // The copy failed and so did putting the old files back: the tree is part old, part new.
    if (applied && applied.rolledBack === false && (applied.backup || journal.backup)) {
      return leaveForRecovery(applied.backup || journal.backup, applied.error, null);
    }
    journal = markStep(root, journal, "swap", "failed", {}, now);
    return fail(applied?.error || "The update could not be applied.", {
      backup: applied?.backup || null,
    });
  }
  journal = markStep(root, journal, "swap", "done", {}, now);
  // The archive route of `npm run update:root` writes its own baseline of what it laid down. Any other apply (the app's
  // source update) leaves that baseline older than the files: it is put aside, so the next archive run takes the safe
  // "no baseline" path (everything it replaces is saved first) instead of reading the new files as the owner's edits.
  if (!writesBaseline) setBaselineAside(root);

  journal = markStep(root, journal, "record", "running", {}, now);
  try {
    record({ ref: tag, applied: applied.applied, areas: applied.areas, backup: applied.backup });
  } catch (error) {
    return fail(`The update was applied but could not be recorded: ${error.message}`, {
      applied: true,
      backup: applied.backup,
    });
  }
  journal = markStep(root, journal, "record", "done", {}, now);
  finishJournal(root, journal, "done", {}, now);
  pruneUpdates({ root, keepNames: new Set([path.basename(applied.backup || "")]) });
  return {
    ok: true,
    applied: applied.applied > 0,
    count: applied.applied,
    needsSetup: dependencyChanges.length > 0,
    dependencyChanges,
    backup: applied.backup || null,
    restartRequired: Boolean(applied.restartRequired),
    preserved: applied.preserved || 0,
    ...(digest ? { sha256: digest } : {}),
    verified,
    areas: applied.areas || [],
  };
}

/** Another process (npm run update:root, the assistant) holds the update lock right now: its journal is not abandoned. */
function updateLockHeld(root) {
  try {
    return Boolean(root && require("./update-record.cjs").lockStatus(root).held);
  } catch {
    return false;
  }
}

/**
 * At start: finish or undo whatever a crashed source update left.
 *  - swap running with a backup: restore it (the tree is whole again);
 *  - extraction or scan only: remove the staging folder, nothing was changed;
 *  - swap done, record missing: ask `record` to store the ref now.
 * Returns { recovered, ... } or { pending:true } when a live run, or another process holding the update lock, owns the journal.
 */
function recoverSourceApply({
  root,
  importer,
  record = () => {},
  now = Date.now,
  alive = () => activeRun || updateLockHeld(root),
}) {
  const journal = readJournal(root);
  if (!journal || journal.state !== "running") return { recovered: "none" };
  if (alive(journal)) return { pending: true };
  const stage = (name) => journal.steps.find((row) => row.name === name)?.status;
  try {
    if (stage("swap") === "running" || stage("swap") === "failed") {
      if (journal.backup && importer?.rollbackImport) {
        const back = importer.rollbackImport({ root, backup: journal.backup });
        finishJournal(
          root,
          journal,
          back.ok ? "rolled-back" : "failed",
          { error: back.error || "" },
          now,
        );
        return {
          recovered: back.ok ? "rolled-back" : "failed",
          backup: journal.backup,
          error: back.error,
        };
      }
      finishJournal(root, journal, "failed", { error: "no backup recorded" }, now);
      return { recovered: "failed", error: "no backup recorded" };
    }
    if (stage("swap") === "done" && stage("record") !== "done") {
      record({ ref: journal.tag, backup: journal.backup, recovered: true });
      finishJournal(root, journal, "done", { recoveredRecord: true }, now);
      return { recovered: "recorded", tag: journal.tag };
    }
    if (journal.staging) {
      const updates = path.join(root, "updates");
      const rel = path.relative(updates, journal.staging);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        fs.rmSync(journal.staging, { recursive: true, force: true });
      }
    }
    finishJournal(root, journal, "abandoned", {}, now);
    return { recovered: "abandoned" };
  } catch (error) {
    return { recovered: "failed", error: String(error?.message || error) };
  }
}

const newestFirst = (dir, names) =>
  names
    .map((name) => {
      try {
        return { name, at: fs.statSync(path.join(dir, name)).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);

/**
 * Retention for the update working area. Keeps the newest `keep` of each kind (and anything in
 * `keepNames`, the backup a rollback would use) and removes the rest: staged import trees
 * (updates/import-*, updates/stage-*), downloaded zips (updates/*.zip), leftover .part files older
 * than a day, and import backups (backups/import-*) that hold nothing of the owner's. Only those names, only those two
 * folders.
 */
function pruneUpdates({
  root,
  home = "",
  keep = 2,
  keepNames = new Set(),
  partsOnly = false,
  now = Date.now,
} = {}) {
  const removed = [];
  if (!root) return { ok: false, removed };
  const journal = readJournal(root);
  const busyStaging =
    journal?.state === "running" && journal.staging ? path.basename(journal.staging) : "";
  // The backup a pending recovery will restore from is never pruned.
  const busyBackup =
    journal?.state === "running" && journal.backup ? path.basename(journal.backup) : "";
  const updates = path.join(root, "updates");
  const backups = path.join(root, "backups");
  const drop = (dir, name, label) => {
    try {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
      removed.push(`${label}/${name}`);
    } catch {
      /* a file the OS still holds is left for next time */
    }
  };
  // The only copy of something of his: a file an import replaced, or what he took back with his own work in it.
  const holdsHis = (dir) => {
    const files = readJson(path.join(dir, "import-manifest.json"))?.files;
    return (
      fs.existsSync(path.join(dir, "undone")) ||
      (Array.isArray(files) && files.some((one) => one?.existed && !isHers(String(one.rel))))
    );
  };
  const sweep = (dir, label, pattern, protect) => {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((name) => pattern.test(name));
    } catch {
      return;
    }
    for (const row of newestFirst(dir, names).slice(Math.max(1, keep))) {
      if (protect.has(row.name) || (dir === backups && holdsHis(path.join(dir, row.name))))
        continue;
      drop(dir, row.name, label);
    }
  };
  const protect = new Set([...keepNames].filter(Boolean));
  if (busyStaging) protect.add(busyStaging);
  if (busyBackup) protect.add(busyBackup);
  if (!partsOnly) {
    sweep(updates, "updates", /^(import|stage)-[\w-]+$/, protect);
    sweep(updates, "updates", /^\d+-[\w.-]+\.(zip|tgz|tar|tar\.gz)$/i, protect);
    sweep(backups, "backups", /^import-\d+$/, protect);
  }
  // Half-downloaded files older than a day: the top of updates/, the source archives, and every release's files.
  // `home` is the product folder when it differs from the workspace (FRIDAY Test keeps its own updates/).
  const partFolders = [];
  for (const base of new Set([updates, home ? path.join(home, "updates") : ""].filter(Boolean))) {
    partFolders.push(base, path.join(base, "sources"));
    try {
      const releases = path.join(base, "release-files");
      for (const tag of fs.readdirSync(releases)) partFolders.push(path.join(releases, tag));
    } catch {
      /* no release files downloaded */
    }
  }
  for (const dir of partFolders) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!/\.part$/.test(name)) continue;
        const full = path.join(dir, name);
        if (now() - fs.statSync(full).mtimeMs > 86_400_000) {
          try {
            fs.rmSync(full, { force: true });
            removed.push(`${path.basename(dir)}/${name}`);
          } catch {
            /* a file the OS still holds is left for next time */
          }
        }
      }
    } catch {
      /* nothing to clean here */
    }
  }
  return { ok: true, removed };
}

module.exports = {
  gitCheckoutBlock,
  STEPS,
  DEFAULT_LIMITS,
  journalFile,
  readJournal,
  applySourceZip,
  applyStaged,
  runStaged,
  recoverSourceApply,
  auditTree,
  detectDependencyChanges,
  npmInstallState,
  isProtectedLocal,
  placementOf,
  setBaselineAside,
  pruneUpdates,
  sha256File,
};
