/**
 * FRIDAY - synchronous git facts for the command-line scripts (update-root, build-pipeline). They are not main-loop
 * code, so they may wait on git. The app's own code reads the head from files and asks git asynchronously
 * (electron/update-record.cjs) and never spawns a process synchronously.
 */
const { spawnSync } = require("node:child_process");
const updateRecord = (() => {
  try {
    return require("../electron/update-record.cjs");
  } catch (first) {
    if (!process.resourcesPath) throw first;
    return require(
      require("node:path").join(process.resourcesPath, "app.asar", "electron", "update-record.cjs"),
    );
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

/** { commit, branch, changed }; all empty when there is no checkout. */
function gitStateSync(root) {
  const head = updateRecord.readHead(root);
  if (!head.commit) return { commit: "", branch: "", changed: [] };
  return { ...head, changed: gitChangedSync(root) };
}

/** updateRecord.makeBuildInfo with the changed list measured by git. */
function makeBuildInfo(options = {}) {
  return updateRecord.makeBuildInfo({ ...options, git: gitStateSync(options.root) });
}

module.exports = { gitChangedSync, gitStateSync, makeBuildInfo };
