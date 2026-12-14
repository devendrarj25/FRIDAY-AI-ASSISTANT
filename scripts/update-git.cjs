/**
 * FRIDAY - synchronous git facts for the command-line scripts (update-root, build-pipeline). They are not main-loop
 * code, so they may wait on git. The app's own code reads the head from files and asks git asynchronously
 * (electron/update-record.cjs) and never spawns a process synchronously.
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const updateRecord = (() => {
  try {
    return require("../electron/update-record.cjs");
  } catch (first) {
    if (!process.resourcesPath) throw first;
    return require(path.join(process.resourcesPath, "app.asar", "electron", "update-record.cjs"));
  }
})();

/** Tracked paths that differ from HEAD (at most 500); [] when git fails. */
function gitChangedSync(root, timeout = 15000) {
  const r = spawnSync(
    "git",
    [
      "-c",
      "core.longpaths=true",
      "-c",
      "core.quotepath=off",
      "diff",
      "--name-only",
      "--no-renames",
      "HEAD",
    ],
    {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    },
  );
  if (r.error || r.status !== 0) return [];
  return String(r.stdout || "")
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean)
    .slice(0, 500);
}

/** The commit and branch the last downloaded archive left in system/update-archive.json (its baseline), or null. */
function baselineCommit(root) {
  try {
    const file = path.join(root, "system", "update-archive.json");
    const baseline = JSON.parse(fs.readFileSync(file, "utf8"));
    if (baseline && /^[0-9a-f]{40}$/i.test(String(baseline.commit || "")))
      return { commit: baseline.commit, branch: String(baseline.branch || "") };
  } catch {
    /* no baseline, or one that cannot be read */
  }
  return null;
}

/**
 * { commit, branch, changed, source? }. A Git checkout is measured with git. A folder without .git (updated from a downloaded
 * archive by scripts/update-root-archive.cjs) has the commit its last archive carried: on the shared record, else in the
 * archive baseline (a build that found no commit overwrites the record's empty one, the baseline stays), and `source` is
 * "archive" so the build names it `<12 hex>-<UTC>` instead of `nogit-...`; with neither everything stays empty. The baseline
 * is read as a plain file (no import of the archive writer).
 */
function gitStateSync(root) {
  const head = updateRecord.readHead(root);
  if (head.commit) return { ...head, changed: gitChangedSync(root) };
  const record = updateRecord.readRecord(root);
  if (/^[0-9a-f]{40}$/i.test(record.sourceCommit)) {
    return { commit: record.sourceCommit, branch: record.branch, changed: [], source: "archive" };
  }
  const baseline = baselineCommit(root);
  if (baseline) return { ...baseline, changed: [], source: "archive" };
  return { commit: "", branch: "", changed: [] };
}

/** updateRecord.makeBuildInfo with the changed list measured by git. */
function makeBuildInfo(options = {}) {
  return updateRecord.makeBuildInfo({ ...options, git: gitStateSync(options.root) });
}

module.exports = { gitChangedSync, gitStateSync, makeBuildInfo };
