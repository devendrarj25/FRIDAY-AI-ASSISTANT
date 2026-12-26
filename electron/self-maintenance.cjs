// FRIDAY · autonomous self-maintenance.
//
// The loop this module owns:
//
//   index → detect change → impact verdict → backup → sandbox verify →
//   apply (hot-reload | restart | rebuild+install) → health check →
//   keep or roll back → record
//
// It reuses the existing pieces instead of duplicating them: the architecture
// index, the impact engine, the sandbox, electron/builder-run.cjs for real
// builds and the same backup/restore style as electron/importer.cjs.
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const impact = require("./impact.cjs");
const sandbox = require("./sandbox.cjs");
const buildRunner = require("./builder-run.cjs");
const archIndex = require("./architecture-index.cjs");
const { DESCRIPTOR_FILES } = require("./root-registry.cjs");

const WIN = process.platform === "win32";
const HISTORY_FILE = path.join("database", "self-maintenance.json");
const MAX_HISTORY = 60;

let ctx = { root: null, send: () => {}, log: () => {}, health: async () => ({ ok: true }) };
let index = null;
let indexing = null; // the build in progress (a promise), or null
let indexingRoot = null;
let detecting = null; // the offline-change diff in progress (a promise), or null
let detectingRoot = null;
let generation = 0; // bumped by init(), so a result that arrives after a new root was chosen is dropped
let pending = new Map(); // id → assessment record
let history = [];
let queue = new Map(); // rel → change (debounced)
let queueTimer = null;
let busy = false;

const emit = (channel, payload) => {
  try {
    ctx.send(channel, payload);
  } catch {
    /* window gone */
  }
};

const newId = (prefix) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/* --------------------------------------------------------------- history -- */

function historyFile(root) {
  return path.join(root, HISTORY_FILE);
}

function loadHistory(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(historyFile(root), "utf8"));
    history = Array.isArray(parsed) ? parsed.slice(0, MAX_HISTORY) : [];
  } catch {
    history = [];
  }
  return history;
}

function record(entry) {
  history.unshift({ ...entry, at: entry.at || Date.now() });
  history = history.slice(0, MAX_HISTORY);
  if (ctx.root) {
    try {
      fs.mkdirSync(path.dirname(historyFile(ctx.root)), { recursive: true });
      fs.writeFileSync(historyFile(ctx.root), JSON.stringify(history, null, 2));
    } catch {
      /* history is best-effort */
    }
  }
  emit("self:record", entry);
  return entry;
}

/* ----------------------------------------------------------------- index -- */

/**
 * Build (or, with `reuse`, rebuild reusing the stored hashes and edges) the index in a worker thread so the
 * window never blocks. `init({ buildIndex })` replaces the worker for tests.
 */
function buildIndexAsync(root, reuse) {
  if (ctx.buildIndex) return Promise.resolve(ctx.buildIndex(root, { reuse }));
  return archIndex.runScanJob({ root, job: "index", reuse });
}

/**
 * Load the stored index, or build a fresh one. A failed build clears `indexing`, so the next call tries again.
 * Boot-time change detection is separate (detectOfflineChanges): it diffs the stored index against the disk.
 */
function ensureIndex({ root = ctx.root, rebuild = false } = {}) {
  if (!root) return Promise.resolve(null);
  if (index && index.root === root && !rebuild) return Promise.resolve(index);
  if (indexing && indexingRoot === root) return indexing;
  const run = (async () => {
    const mine = generation;
    try {
      const stored = rebuild ? null : await archIndex.loadIndexAsync(root);
      const built = stored || (await buildIndexAsync(root, true));
      // The module was re-initialised for another root while this ran: its result is not this root's index.
      if (mine !== generation) return built;
      index = built;
      emit("self:index", indexSummary(false));
      await archIndex.saveIndex(index);
      return index;
    } finally {
      if (indexing === run) {
        indexing = null;
        indexingRoot = null;
      }
    }
  })();
  indexing = run;
  indexingRoot = root;
  return run;
}

/** The index summary the renderer reads, as a plain object. */
function summarizeIndex() {
  return archIndex.summarizeIndex(index);
}

const EMPTY_SUMMARY = Object.freeze({
  at: 0,
  totals: Object.freeze({ files: 0, edges: 0, broken: 0 }),
  areas: Object.freeze({}),
  entryPoints: Object.freeze([]),
  broken: Object.freeze([]),
  externals: 0,
  truncated: null,
});

/** The summary with `building` set: the shape every caller gets while there is nothing to show yet. */
function indexSummary(building, root = ctx.root) {
  return { ...(summarizeIndex() || { ...EMPTY_SUMMARY, root }), building };
}

/**
 * The answer to "what is the index?" in milliseconds, never a wait. With an index it is the summary; without one it
 * starts the build in the background and answers `building: true` with empty totals. `rebuild` starts a fresh build
 * behind the current summary. The finished index is pushed on the "self:index" event.
 */
function requestIndex({ root = ctx.root, rebuild = false } = {}) {
  if (!root) return null;
  const have = index && index.root === root;
  if (!have || rebuild) {
    ensureIndex({ root, rebuild }).catch((error) =>
      ctx.log?.(`self-maintenance index failed: ${error.message}`),
    );
  }
  return have ? indexSummary(Boolean(indexing), root) : { ...EMPTY_SUMMARY, root, building: true };
}

/**
 * Compare the stored index with the disk, so edits made while FRIDAY was closed are found. The work (one bounded walk,
 * sizes and modified times, a hash only for what moved) runs in the scan worker; the changes come back as a list. The
 * index in memory is then read again from the file the worker saved.
 */
function detectOfflineChanges(root = ctx.root) {
  if (!root) return Promise.resolve([]);
  if (detecting && detectingRoot === root) return detecting;
  const run = (async () => {
    try {
      // A build in progress writes the same file: let it finish first.
      if (indexing) await indexing.catch(() => null);
      const result = await archIndex.runScanJob({ root, job: "index-diff" });
      if (!index || index.root !== root || result.dirty) {
        const fresh = await archIndex.loadIndexAsync(root);
        if (fresh) index = fresh;
      }
      if (result.dirty) emit("self:index", indexSummary(false));
      return result.changes;
    } finally {
      if (detecting === run) {
        detecting = null;
        detectingRoot = null;
      }
    }
  })();
  detecting = run;
  detectingRoot = root;
  return run;
}

/* ---------------------------------------------------------------- detect -- */

/** What FRIDAY writes down herself while she runs, in the FRIDAY folder: her notes, never a change to adopt. */
const OWN_RECORDS = [
  /^(?:state|data|preferences|tasks|updates)\//,
  /^(?:storage|workspace)\.json$/,
  /^plugins\/(?:data|sandbox|marketplace|updates|disabled)\//,
  /^plugins\/installed\/[^/]+\/data\//,
  /^config\/(?:capabilit(?:ies|y-packs)|companion-features|connectors|github|models|mcp-servers|build-root|builtins-last|dev-changesets|voice-ear-usage|training-envs|provider-[a-z]+|friday-(?:settings|preferences|storage|camera|screen-vision))\.json$/,
  /^config\/security\/(?:capability-trust|plugin-[a-z]+)\.json$/,
];
const ownRecord = (rel) => DESCRIPTOR_FILES.includes(rel) || OWN_RECORDS.some((rx) => rx.test(rel));

/** Called by the workspace watcher. Bursts collapse into one assessment. */
function noteChange(change) {
  if (!ctx.root) return;
  const rel = String(change.path || `${change.component || ""}/${change.file || ""}`)
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  if (!rel || rel.includes("temporary/") || rel.includes("backups/") || rel.includes("database/")) {
    return;
  }
  queue.set(rel, { path: rel, state: "changed" });
  if (queueTimer) return;
  queueTimer = setTimeout(() => {
    queueTimer = null;
    const batch = [...queue.values()];
    queue.clear();
    void assessBatch(batch).catch((error) => ctx.log?.(`self-maintenance: ${error.message}`));
  }, 1500);
}

/** Update the index for a batch and publish the impact verdict. */
async function assessBatch(batch) {
  const current = await ensureIndex({});
  if (!current) return null;
  // A change that carries its area was already applied to the index by detectOfflineChanges; the others (the
  // watcher's) are read from the disk now.
  const applied = batch.filter((c) => c.area);
  const fresh = batch.filter((c) => !c.area);
  const { changes: read } = archIndex.updateIndex(
    current,
    fresh.map((c) => c.path),
  );
  // The copy a safe write leaves beside its file is no change of FRIDAY: the file itself is.
  const changes = [...applied, ...read].filter(
    (change) => !/\.(?:bak|tmp)$/i.test(change.path) && !ownRecord(change.path),
  );
  if (read.length) await archIndex.saveIndex(current);
  if (!changes.length) return null;

  const assessment = impact.assess({ index: current, changes, root: ctx.root });
  const entry = {
    id: newId("impact"),
    ...assessment,
    state: assessment.verdict === "blocked" ? "blocked" : "pending",
  };
  // The same files changed again: this look covers the older one, so it is not asked for twice.
  const now = new Set(entry.files.map((file) => file.path));
  for (const [id, older] of pending)
    if (older.state === "pending" && older.files.every((file) => now.has(file.path)))
      pending.delete(id);
  pending.set(entry.id, entry);
  emit("self:impact", entry);
  emit("self:index", indexSummary(false));
  record({
    id: entry.id,
    kind: "detect",
    verdict: entry.verdict,
    summary: entry.summary,
    files: entry.files.length,
  });
  return entry;
}

/* ---------------------------------------------------------------- backup -- */

const TOP = (rel) => rel.split("/")[0];

/** Snapshot every top-level folder the change touches. */
function backupAreas(root, files) {
  const tops = [...new Set(files.map((f) => TOP(f.path)).filter(Boolean))];
  const dir = path.join(root, "backups", `self-${Date.now().toString(36)}`);
  const saved = [];
  for (const top of tops) {
    const source = path.join(root, top);
    if (!fs.existsSync(source)) continue;
    const target = path.join(dir, top);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.cpSync(source, target, { recursive: true });
      saved.push(top);
    } catch (error) {
      return { ok: false, error: `Backup of ${top} failed: ${error.message}` };
    }
  }
  return { ok: true, dir, entries: saved };
}

function restoreBackup({ root, backup }) {
  if (!backup?.dir || !fs.existsSync(backup.dir)) {
    return { ok: false, error: "No backup is available for this change." };
  }
  try {
    for (const top of backup.entries || fs.readdirSync(backup.dir)) {
      const from = path.join(backup.dir, top);
      const to = path.join(root, top);
      fs.rmSync(to, { recursive: true, force: true });
      fs.cpSync(from, to, { recursive: true });
    }
    return { ok: true, restored: backup.entries || [] };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

/* ----------------------------------------------------------------- apply -- */

function runBuild(kind, onProgress) {
  return new Promise((resolve) => {
    const started = buildRunner.startBuild({
      kind,
      context: ctx.buildContext ? ctx.buildContext() : { projectRoot: ctx.root },
      onProgress: (progress) => {
        onProgress(progress);
        if (progress.status === "done")
          resolve({ ok: true, artifact: progress.artifact, artifacts: progress.artifacts });
        else if (progress.status === "error") resolve({ ok: false, error: progress.step });
      },
    });
    if (!started.ok) resolve({ ok: false, error: started.error });
  });
}

/**
 * Run the produced NSIS installer silently over the current install, the same way a release update does:
 * the file must be a real installer inside the workspace, is hashed before and after the backup/verify wait
 * (a changed file is not run), and starts through update-safety's launcher, which reopens the installed
 * FRIDAY when Setup refuses, so a failed install never leaves her closed. `deps` injects platform, spawn
 * and the safety module for tests.
 */
function installSilently(installer, deps = {}) {
  const platform = deps.platform || process.platform;
  const safety = deps.updateSafety || require("./update-safety.cjs");
  const start = deps.spawn || spawn;
  const root = deps.root || ctx.root;
  return new Promise((resolve) => {
    if (platform !== "win32" || !installer || !/\.exe$/i.test(installer)) {
      resolve({ ok: false, error: "A Windows installer is required for an in-place upgrade." });
      return;
    }
    // A different drive makes path.relative return an absolute path, which is outside the root.
    const rel = root ? path.relative(path.resolve(root), path.resolve(installer)) : "..";
    const inside = Boolean(root) && !rel.startsWith("..") && !path.isAbsolute(rel);
    if (!inside) {
      resolve({
        ok: false,
        error: "The installer is outside the FRIDAY folder, so it was not run.",
      });
      return;
    }
    const checked = safety.verifyArtifact({ file: installer });
    if (!checked.ok) {
      resolve({ ok: false, error: checked.error });
      return;
    }
    // Hash again just before launch: a file swapped after the check is never run.
    if (typeof safety.sha256 === "function" && safety.sha256(installer) !== checked.sha256) {
      resolve({
        ok: false,
        error: "The installer changed after it was checked, so it was not run.",
      });
      return;
    }
    const launch = safety.installerLaunch({
      file: installer,
      appExe: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
      root,
      platform,
      scriptDir: path.join(root, "updates"),
    });
    if (!launch) {
      resolve({
        ok: false,
        error: "FRIDAY could not prepare the update launcher, so Setup was not started.",
      });
      return;
    }
    try {
      const child = start(launch.command, launch.args, launch.options);
      child.on?.("error", (error) => resolve({ ok: false, error: error.message }));
      child.unref?.();
    } catch (error) {
      resolve({ ok: false, error: String(error?.message || error) });
      return;
    }
    resolve({ ok: true, installer, sha256: checked.sha256 });
  });
}

/**
 * Adopt a detected change.
 * Every verdict — including hot-reload — passes the approval gate first;
 * `mode` only records who approved it. Nothing self-applies silently.
 */
async function apply({ id, mode = "manual", onProgress = () => {} } = {}) {
  const entry = pending.get(id);
  if (!entry) return { ok: false, error: "That change is no longer pending." };
  if (busy) return { ok: false, error: "Another self-maintenance run is already in progress." };
  if (entry.verdict === "blocked") {
    return {
      ok: false,
      error: `Blocked: ${entry.blockers.map((b) => `${b.file} — ${b.reason}`).join("; ")}`,
    };
  }
  const root = ctx.root;
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };

  // One update at a time on the folder (electron/update-record.cjs): an in-app update or `npm run update:root` running now
  // refuses this change instead of racing it.
  const shared = require("./update-record.cjs");
  const lock = shared.acquireUpdateLock(root, "self");
  if (!lock.ok) return { ok: false, error: lock.message };
  let installerLaunched = false;

  busy = true;
  const step = (stage, status, detail) => {
    const payload = { id, stage, status, detail, at: Date.now() };
    onProgress(payload);
    emit("self:progress", payload);
  };

  try {
    entry.state = "running";
    step("backup", "running", "Snapshotting affected folders");
    const backup = backupAreas(root, entry.files);
    if (!backup.ok) {
      step("backup", "failed", backup.error);
      entry.state = "failed";
      record({ id, kind: "apply", verdict: entry.verdict, ok: false, summary: backup.error });
      return { ok: false, error: backup.error };
    }
    step("backup", "done", `${backup.entries.length} folder(s) backed up`);

    step("sandbox", "running", "Verifying the change in an isolated clone");
    const verification = await sandbox.verify({
      root,
      areas: entry.areas,
      onProgress: (p) => step("sandbox", "running", p.step),
    });
    const failedChecks = (verification.checks || []).filter((c) => !c.ok);
    if (!verification.ok) {
      step("sandbox", "failed", failedChecks.map((c) => `${c.label}: ${c.detail}`).join(" · "));
      entry.state = "failed";
      entry.verification = verification;
      record({
        id,
        kind: "apply",
        verdict: entry.verdict,
        ok: false,
        summary: `Sandbox verification failed (${failedChecks.map((c) => c.label).join(", ")})`,
      });
      return { ok: false, error: "Sandbox verification failed.", verification, backup };
    }
    step("sandbox", "done", `${verification.checks.length} check(s) passed`);
    entry.verification = verification;

    // Owner decision: EVERY self-change stops for approval — including
    // hot-reloadable ones. There is no silent path. The renderer owns the
    // prompt; the approved decision arrives here as `mode`.
    if (mode === "manual") {
      step("approval", "done", "approved by user");
    } else {
      step("approval", "done", `approved by user (${entry.verdict})`);
    }

    let restartRequired = false;
    let artifact = null;

    if (entry.verdict === "hot-reload") {
      step("apply", "done", "Workspace components reloaded in place");
      emit("workspace:hot-reload", { areas: entry.areas, files: entry.files.length });
    } else if (entry.verdict === "restart") {
      step("apply", "done", "Runtime code updated — restart required");
      restartRequired = true;
    } else {
      step("build", "running", "Rebuilding the Windows application");
      const build = await runBuild("exe", (progress) =>
        step("build", "running", `${progress.progress}% · ${progress.step}`),
      );
      if (!build.ok) {
        step("build", "failed", build.error || "build failed");
        const rolled = restoreBackup({ root, backup });
        entry.state = "rolled-back";
        record({
          id,
          kind: "apply",
          verdict: entry.verdict,
          ok: false,
          summary: `Build failed — ${rolled.ok ? "rolled back" : "rollback failed"}`,
        });
        return { ok: false, error: build.error, rolledBack: rolled.ok, backup };
      }
      artifact = build.artifact;
      step("build", "done", artifact ? path.basename(artifact) : "build finished");
      step("install", "running", "Installing the new version over the current one");
      const installed = await installSilently(artifact);
      if (!installed.ok) {
        step("install", "failed", installed.error);
        entry.state = "needs-install";
        record({
          id,
          kind: "apply",
          verdict: entry.verdict,
          ok: false,
          summary: installed.error,
          artifact,
        });
        return { ok: false, error: installed.error, artifact, backup };
      }
      step("install", "done", "Installer launched — FRIDAY restarts when it finishes");
      installerLaunched = true;
      restartRequired = true;
    }

    step("health", "running", "Running the post-change health check");
    const health = await ctx.health();
    if (!health.ok) {
      step("health", "failed", health.detail || "health check failed");
      const rolled = restoreBackup({ root, backup });
      entry.state = "rolled-back";
      record({
        id,
        kind: "apply",
        verdict: entry.verdict,
        ok: false,
        summary: `Health check failed — ${rolled.ok ? "rolled back" : "rollback failed"}`,
      });
      return {
        ok: false,
        error: health.detail || "Health check failed.",
        rolledBack: rolled.ok,
        backup,
      };
    }
    step("health", "done", health.detail || "all health probes passed");

    entry.state = "applied";
    entry.backup = backup;
    pending.delete(id);
    // The one place the assistant's own changes to its files take effect: the files it changed go into the shared record.
    shared.recordUpdate(root, {
      updatedBy: "self",
      localChanges: entry.files.map((file) => String(file.path || "")).filter(Boolean),
      ...(artifact ? { installerPath: artifact } : {}),
    });
    record({
      id,
      kind: "apply",
      verdict: entry.verdict,
      ok: true,
      summary: entry.summary,
      backup: backup.dir,
      artifact,
    });
    return {
      ok: true,
      verdict: entry.verdict,
      backup,
      artifact,
      restartRequired,
      verification,
      health,
    };
  } catch (error) {
    entry.state = "failed";
    const message = String(error.message || error);
    record({ id, kind: "apply", verdict: entry.verdict, ok: false, summary: message });
    return { ok: false, error: message };
  } finally {
    busy = false;
    // An installer that was started replaces this process next: its lock is left to the dead-process takeover.
    lock.release({ keep: installerLaunched });
  }
}

function rollback({ backup }) {
  if (!ctx.root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const result = restoreBackup({ root: ctx.root, backup });
  record({
    id: newId("rollback"),
    kind: "rollback",
    ok: result.ok,
    summary: result.ok ? `Restored ${(result.restored || []).join(", ")}` : result.error,
  });
  return result;
}

/* ------------------------------------------------------------------ state -- */

function snapshot() {
  return {
    root: ctx.root,
    busy,
    index: summarizeIndex(),
    pending: [...pending.values()],
    history,
  };
}

/**
 * Verify the workspace WITHOUT applying anything.
 *
 * Same sandbox checks the apply path runs (typecheck, lint, tests), used by
 * the self-development pipeline to compare a candidate against the current
 * known-good baseline before the owner is ever asked to approve it.
 */
async function verifyOnly({ areas = [], onProgress = () => {} } = {}) {
  const root = ctx.root;
  if (!root) return { ok: false, checks: [], error: "No FRIDAY workspace is selected." };
  if (busy) {
    return { ok: false, checks: [], error: "Another self-maintenance run is already in progress." };
  }
  busy = true;
  try {
    return await sandbox.verify({
      root,
      areas,
      onProgress: (p) => {
        const payload = {
          id: "verify",
          stage: "sandbox",
          status: "running",
          detail: p.step,
          at: Date.now(),
        };
        onProgress(payload);
        emit("self:progress", payload);
      },
    });
  } catch (error) {
    return { ok: false, checks: [], error: String(error.message || error) };
  } finally {
    busy = false;
  }
}

/**
 * Wire the module up once, from the Electron main process.
 * `health` must return { ok, detail } using the real doctor/kernel probes.
 */
function init(options) {
  ctx = { ...ctx, ...options };
  if (ctx.root) loadHistory(ctx.root);
  pending = new Map();
  index = null;
  indexing = null;
  indexingRoot = null;
  detecting = null;
  detectingRoot = null;
  generation += 1;
  return snapshot();
}

module.exports = {
  installSilently,
  init,
  ensureIndex,
  requestIndex,
  detectOfflineChanges,
  noteChange,
  assessBatch,
  apply,
  verifyOnly,
  rollback,
  snapshot,
  summarizeIndex,
  loadHistory,
};
