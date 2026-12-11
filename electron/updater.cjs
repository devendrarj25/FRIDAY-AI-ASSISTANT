// Update checks for the app, plugins, modules, workflows, themes and deps.
// Nothing is ever installed without an explicit user answer.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { compareBuilds } = require("./release-engine-loader.cjs").releaseEngine();

const SHA256_RE = /^[a-f0-9]{64}$/i;

/** https only. Plain http is accepted for this PC's own loopback feed, nothing else. */
function downloadUrlAllowed(value) {
  try {
    const u = new URL(String(value));
    if (u.protocol === "https:") return true;
    return (
      u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]", "::1"].includes(u.hostname)
    );
  } catch {
    return false;
  }
}

function sha256OfFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// Manifests may declare { updateUrl } returning { version, notes, download }.
async function checkManifestUpdates(items, kind) {
  // Every item is asked at the same time, each with its own short limit, so one
  // slow or dead feed can neither stall the rest nor run into the 30 s budget.
  const { fetchCompat } = require("./net-fetch.cjs");
  const asked = await Promise.all(
    items.map(async (item) => {
      const manifest = item.manifestFile ? readJson(item.manifestFile) : null;
      const url = manifest?.updateUrl;
      if (!url) return null;
      try {
        const res = await fetchCompat(url, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return null;
        const remote = await res.json();
        // Only a NEWER version is offered (a rolled-back feed is never a
        // downgrade), and only with a SHA-256 and an https download: an entry
        // that cannot be verified is not offered, the same rule the
        // application path has.
        const newer =
          remote?.version &&
          (item.version ? compareBuilds(String(remote.version), String(item.version)) > 0 : true);
        const verifiable =
          SHA256_RE.test(String(remote?.sha256 || "")) && downloadUrlAllowed(remote?.download);
        if (newer && verifiable) {
          return {
            kind,
            id: item.id,
            name: item.name,
            current: item.version,
            available: remote.version,
            notes: remote.notes || "",
            download: remote.download,
            sha256: String(remote.sha256).toLowerCase(),
          };
        }
      } catch {
        /* offline or unreachable feed — silently skipped */
      }
      return null;
    }),
  );
  return asked.filter(Boolean);
}

/**
 * The application itself has exactly ONE update path: verified GitHub releases
 * (electron/github-sync.cjs · checkUpdate → downloadInstaller → install-update),
 * which knows the TEST and OFFICIAL channels, the release manifest checksums
 * and the owner approval + restart flow. This module never re-implements it and
 * never reads a second private JSON feed; main.cjs injects `appUpdate`, an async
 * resolver backed by that same real flow, so the Updates panel keeps listing the
 * application alongside plugins, modules, workflows and themes.
 */
async function checkAppUpdate(currentVersion, appUpdate) {
  if (typeof appUpdate !== "function") return { update: null, error: null };
  try {
    const found = await appUpdate(currentVersion);
    // A failed check (offline, 401, 403, 404, rate limit) is reported as a
    // failure, never folded into "nothing newer".
    if (found?.error) {
      return {
        update: null,
        error: {
          message: String(found.error),
          status: Number(found.status) || 0,
          resetAt: Number(found.resetAt) || 0,
        },
      };
    }
    if (!found?.available) return { update: null, error: null };
    // Public four-part identity (1.0.0.0) equals the npm encoding (1.0.0).
    // String equality would offer a fake update across that pair, or miss a
    // real 1.0.0.1. github-sync already uses compareBuilds; this guard must too.
    if (compareBuilds(found.available, currentVersion) <= 0) return { update: null, error: null };
    return {
      update: {
        kind: "application",
        id: "friday",
        name: "FRIDAY",
        current: currentVersion,
        available: found.available,
        channel: found.channel || "stable",
        testBuild: Boolean(found.testBuild),
        notes: found.notes || "",
        // Application installs are handled by the release channel, not by the
        // generic download/extract path below.
        download: null,
        managedByReleaseChannel: true,
      },
      error: null,
    };
  } catch (error) {
    return {
      update: null,
      error: { message: String(error?.message || error), status: 0, resetAt: 0 },
    };
  }
}

/** Collect every pending update. The renderer decides what happens next. */
async function checkAllUpdates({ version, scan, appUpdate }) {
  const results = [];
  const { update: app, error: checkError } = await checkAppUpdate(version, appUpdate);
  if (app) results.push(app);
  results.push(
    ...(await checkManifestUpdates(scan?.plugins || [], "plugin")),
    ...(await checkManifestUpdates(scan?.modules || [], "module")),
    ...(await checkManifestUpdates(scan?.workflows || [], "workflow")),
  );
  const themesDir = scan?.root ? path.join(scan.root, "Themes") : null;
  if (themesDir && fs.existsSync(themesDir)) {
    const themes = fs
      .readdirSync(themesDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => ({
        id: e.name,
        name: e.name,
        version: readJson(path.join(themesDir, e.name, "theme.json"))?.version || null,
        manifestFile: path.join(themesDir, e.name, "theme.json"),
      }));
    results.push(...(await checkManifestUpdates(themes, "theme")));
  }
  return { checkedAt: Date.now(), updates: results, ...(checkError ? { checkError } : {}) };
}

// --------------------------------------------------------------- applying ---
// Applying is deliberately conservative: download to <root>/updates, verify the
// bytes arrived, copy the current artifact to <root>/backups, swap, and record
// enough information for a one-click rollback.

function folderFor(root, kind, id) {
  const folders = {
    plugin: "plugins",
    module: "modules",
    workflow: "workflows",
    theme: "themes",
    agent: "agents",
    skill: "skills",
  };
  const folder = folders[kind];
  return folder ? path.join(root, folder, id) : null;
}

async function download(url, target, onProgress = () => {}, sha256 = "") {
  const resilient = require("./resilient-download.cjs");
  const got = await resilient.downloadToFile({
    url,
    dest: target,
    resume: false,
    onProgress,
    phase: "Downloading",
    headers: { accept: "*/*" },
    validate: async (file) => {
      const problem = resilient.archiveProblem(file);
      if (problem) return problem;
      const digest = await sha256OfFile(file);
      return digest === String(sha256).toLowerCase()
        ? null
        : "The download does not match its SHA-256, so it was not installed.";
    },
  });
  if (!got.ok) throw new Error(got.error || "Download failed");
  return { file: got.file, bytes: got.bytes };
}

async function extract(archive, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  try {
    require("./archive-safe.cjs").extractArchiveFile(archive, targetDir);
    return { ok: true, via: "archive-safe" };
  } catch (error) {
    return { ok: false, error: String(error.message || error), via: "archive-safe" };
  }
}

/**
 * Apply one update. Returns { ok, backup, restartRequired } so the caller can
 * offer a rollback and, when the shell itself changed, ask for a restart.
 */
async function applyUpdate({ root, update, onProgress = () => {}, installApp = null }) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };

  // The application is installed by the verified release channel only, so this
  // path hands over to it instead of downloading a second, unverified artifact.
  if (update?.kind === "application") {
    if (typeof installApp !== "function") {
      return {
        ok: false,
        error:
          "Application updates are installed from Settings → Updates (GitHub release channel).",
      };
    }
    onProgress({ id: update.id || "friday", phase: "Downloading" });
    const handed = await installApp(update);
    return { restartRequired: true, manual: true, ...handed };
  }

  if (!update?.download) {
    return { ok: false, error: "This update does not publish a download URL." };
  }

  if (!SHA256_RE.test(String(update.sha256 || ""))) {
    return {
      ok: false,
      error: "This update publishes no SHA-256, so it cannot be verified and was not installed.",
    };
  }
  if (!downloadUrlAllowed(update.download)) {
    return {
      ok: false,
      error: "This update must be downloaded over https, so it was not installed.",
    };
  }

  const stamp = Date.now();
  const updatesDir = path.join(root, "updates");
  const backupsDir = path.join(root, "backups");
  const ext = path.extname(new URL(update.download).pathname) || ".bin";
  const file = path.join(updatesDir, `${update.kind}-${update.id}-${update.available}${ext}`);

  onProgress({ id: update.id, phase: "Downloading" });
  let downloaded;
  try {
    downloaded = await download(
      update.download,
      file,
      (p) => onProgress({ id: update.id, ...p }),
      update.sha256,
    );
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }

  const target = folderFor(root, update.kind, update.id);
  if (!target) return { ok: false, error: `Unsupported update type "${update.kind}".` };

  let backup = null;
  if (fs.existsSync(target)) {
    onProgress({ id: update.id, phase: "Backing up" });
    backup = path.join(backupsDir, `${update.kind}-${update.id}-${stamp}`);
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.cpSync(target, backup, { recursive: true });
  }

  onProgress({ id: update.id, phase: "Installing" });
  const staging = path.join(updatesDir, `staging-${update.id}-${stamp}`);
  const extracted = await extract(downloaded.file, staging);
  if (!extracted.ok) {
    fs.rmSync(staging, { recursive: true, force: true });
    return {
      ok: false,
      error: extracted.error || "The downloaded package could not be extracted.",
    };
  }

  // A package may wrap its contents in a single top-level folder.
  const entries = fs.readdirSync(staging, { withFileTypes: true });
  const source =
    entries.length === 1 && entries[0].isDirectory()
      ? path.join(staging, entries[0].name)
      : staging;

  const replaced = require("./archive-safe.cjs").replaceDirectory({
    source,
    target,
    backup,
  });
  fs.rmSync(staging, { recursive: true, force: true });
  if (!replaced.ok) {
    const reason = replaced.error
      ? String(replaced.error.message || replaced.error)
      : "replace failed";
    return { ok: false, error: `Install failed and was rolled back: ${reason}` };
  }

  return {
    ok: true,
    kind: update.kind,
    id: update.id,
    version: update.available,
    backup,
    target,
    // Only the shell needs a restart; workspace content is hot-reloaded.
    restartRequired: false,
  };
}

/** Put a backup produced by applyUpdate back in place. */
function rollbackUpdate({ backup, target }) {
  if (!backup || !fs.existsSync(backup)) {
    return { ok: false, error: "No backup is available for this update." };
  }
  const safe = require("./archive-safe.cjs");
  const removed = safe.removeTree(target);
  if (!removed.ok && fs.existsSync(target)) {
    const reason = removed.error
      ? String(removed.error.message || removed.error)
      : "rollback failed";
    return { ok: false, error: reason };
  }
  try {
    fs.cpSync(backup, target, { recursive: true });
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
  return { ok: true, restored: target };
}

module.exports = { checkAllUpdates, applyUpdate, rollbackUpdate };
