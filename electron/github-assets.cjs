/**
 * Every file a FRIDAY release offers, listed and downloaded one by one.
 *
 * `github:list-releases`, `github:download-asset` and `github:apply-source-zip` are
 * thin handlers over this module. It holds no Electron objects: the GitHub layer,
 * the downloader, the importer and the clock are injected, so tests run without a
 * network.
 *
 * What it adds on top of the installer path (electron/github-sync.cjs):
 *  - the whole release list, paged (100 per page, newest first, ETag cached by
 *    github-sync.api, so an unchanged list costs no request budget);
 *  - one contract kind per file (setup, portable, test-setup, test-portable,
 *    source-zip, update-manifest, checksums, changelog, bundle, other) and whether
 *    it is already on this PC;
 *  - the source zip of every tag, from github.com for a public repository read
 *    without a token (no API budget) and from the API zipball otherwise, with an
 *    estimated size so the bar moves although the archive has no Content-Length;
 *  - verified downloads (segmented when the server allows ranges, SHA-256 from the
 *    manifest or SHA256SUMS.txt), one in flight per file, a unique part file per
 *    download id;
 *  - live progress in the shared shape (doneBytes, totalBytes, speedBps, etaSec).
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const API = "https://api.github.com";
const MB = 1048576;

/** The contract kind of one published file, from its name alone. */
function contractKind(name = "") {
  const n = String(name).toLowerCase();
  if (/friday-update\.json$/.test(n)) return "update-manifest";
  if (/sha256sums(\.txt)?$|\.sha256$/.test(n)) return "checksums";
  if (/bundle\.json$/.test(n)) return "bundle";
  if (/changelog|release-notes|\.md$/.test(n)) return "changelog";
  if (/test[-_.]portable.*\.exe$/.test(n)) return "test-portable";
  if (/test[-_.]setup.*\.exe$|test.*installer.*\.exe$/.test(n)) return "test-setup";
  if (/portable.*\.exe$/.test(n)) return "portable";
  if (/(^|[-_.])setup([-_.]|$).*\.exe$|installer.*\.exe$/.test(n)) return "setup";
  if (/\.(zip|tar\.gz|tgz)$/.test(n)) return "source-zip";
  return "other";
}

const isExecutableKind = (kind) =>
  ["setup", "portable", "test-setup", "test-portable"].includes(kind);

const safeName = (value) =>
  String(value || "download")
    .replace(/[^\w.\-]+/g, "-")
    .replace(/^\.+/, "")
    .slice(0, 160) || "download";

/** The name the source archive of a tag is saved under (and listed as). */
const sourceZipName = (tag) => `FRIDAY-${safeName(tag).replace(/^v/i, "v")}-source.zip`;

/** Where a file of a release lives on this PC once downloaded. */
function assetPath({ root, home, tag, name, kind }) {
  const base = home || root;
  if (isExecutableKind(kind)) return path.join(base, "updates", "installers", safeName(name));
  if (kind === "source-zip" && name === sourceZipName(tag)) {
    return path.join(base, "updates", "sources", safeName(name));
  }
  return path.join(base, "updates", "release-files", safeName(tag), safeName(name));
}

function onDisk(file, size, fsImpl = fs) {
  try {
    const info = fsImpl.statSync(file);
    return info.isFile() && info.size > 0 && (!size || info.size === Number(size));
  } catch {
    return false;
  }
}

/**
 * The size of a source archive, estimated: the size of the previous one this PC
 * downloaded when known, else the repository's own size (GitHub reports it in KB).
 * Marked estimated everywhere it is shown.
 */
async function estimateSourceZipBytes({ root, cfg, githubSync }) {
  const stored = Number(githubSync.readConfig(root)?.sourceZipBytes) || 0;
  if (stored > 0) return stored;
  try {
    const repo = await githubSync.api(cfg, `/repos/${cfg.repo}`);
    const kb = Number(repo?.body?.size) || 0;
    // The working tree of a tag is smaller than the whole repository history; a safe middle.
    return kb > 0 ? Math.round(kb * 1024 * 0.6) : 0;
  } catch {
    return 0;
  }
}

/** github.com serves a public repository's archive without touching the 60-an-hour API budget. */
function sourceZipUrl(cfg, tag) {
  return sourceZipSources(cfg, tag)[0].url;
}

/** Every official address of a tag's source archive, in the order they are tried (see github-sync). */
function sourceZipSources(cfg, tag) {
  return require("./github-sync.cjs").sourceArchiveSources(cfg, tag);
}

/** One state/phase key for the screen, whatever text the engine used. */
function stageOf(info = {}) {
  const state = String(info.state || "").toUpperCase();
  if (state === "VERIFYING") return "verify";
  if (state === "STAGED") return "done";
  if (state === "RETRYING") return "retry";
  if (state === "APPLYING") return "apply";
  return "download";
}

/** The shared progress shape; every field the older events carried stays. */
function normalizeProgress(info = {}, ctx = {}) {
  const done = Number(info.doneBytes ?? info.received ?? 0) || 0;
  const total = Number(info.totalBytes ?? info.total ?? 0) || 0;
  const eta = info.etaSec ?? info.etaSeconds;
  return {
    ...info,
    id: ctx.id ?? info.id,
    name: ctx.name ?? info.name,
    version: ctx.version ?? info.version,
    state: info.state || "DOWNLOADING",
    stage: info.stage || stageOf(info),
    doneBytes: done,
    totalBytes: total,
    totalEstimated: Boolean(info.totalEstimated),
    speedBps: Number(info.speedBps) || 0,
    etaSec: eta === undefined || eta === null ? null : Number(eta),
    phase: info.phase,
  };
}

/** Newest first by build order (not by date), the way the update check ranks releases. */
function rankReleases(rows, compareBuilds) {
  return [...rows].sort((a, b) => {
    const byBuild = compareBuilds(b.tag_name, a.tag_name);
    if (byBuild !== 0) return byBuild;
    return (
      (Date.parse(b.published_at || b.created_at || "") || 0) -
      (Date.parse(a.published_at || a.created_at || "") || 0)
    );
  });
}

/**
 * github:list-releases. Pages of 100 until the list ends (at most `maxPages`); each page is a
 * conditional request, so an unchanged repository answers 304 and costs nothing.
 */
async function listReleases({
  root,
  home = "",
  override = {},
  githubSync,
  compareBuilds,
  maxPages = 5,
  fsImpl = fs,
}) {
  const cfg = githubSync.updateCfg(githubSync.readConfig(root));
  const merged = {
    ...cfg,
    ...(override.repo ? { repo: githubSync.normalizeRepo(override.repo) } : {}),
  };
  if (!merged.repo) return { ok: false, releases: [], error: "No repository is connected." };
  const raw = [];
  let rate = null;
  for (let page = 1; page <= maxPages; page += 1) {
    const got = await githubSync.api(
      merged,
      `/repos/${merged.repo}/releases?per_page=100&page=${page}`,
    );
    if (!got.ok) {
      if (raw.length) break; // a later page failing keeps what was read
      return {
        ok: false,
        releases: [],
        error: got.error || "The releases could not be read.",
        ...(got.offline ? { offline: true } : {}),
        ...(got.rateLimited ? { rateLimited: true, resetAt: got.resetAt || 0 } : {}),
        ...(got.cause ? { cause: got.cause } : {}),
      };
    }
    if (got.rate) rate = got.rate;
    const rows = Array.isArray(got.body) ? got.body : [];
    raw.push(...rows.filter((r) => !r.draft));
    if (rows.length < 100) break;
  }
  const releases = rankReleases(raw, compareBuilds).map((release) => {
    const tag = release.tag_name;
    const assets = (release.assets || []).map((a) => {
      const mapped = githubSync.mapReleaseAsset(a);
      const kind = contractKind(mapped.name);
      return {
        name: mapped.name,
        kind,
        size: mapped.bytes,
        downloaded: onDisk(
          assetPath({ root, home, tag, name: mapped.name, kind }),
          mapped.bytes,
          fsImpl,
        ),
      };
    });
    const zipName = sourceZipName(tag);
    assets.push({
      name: zipName,
      kind: "source-zip",
      size: 0,
      downloaded: onDisk(
        assetPath({ root, home, tag, name: zipName, kind: "source-zip" }),
        0,
        fsImpl,
      ),
      estimated: true,
    });
    const test = githubSync.isTestRelease(release);
    return {
      tag,
      name: release.name || tag,
      prerelease: Boolean(release.prerelease),
      channel: test ? "test" : "stable",
      publishedAt: Date.parse(release.published_at || release.created_at || "") || 0,
      assets,
    };
  });
  return { ok: true, releases, ...(rate ? { rate } : {}) };
}

const inflight = new Map();

/**
 * github:download-asset. Resolves the tag, finds the file (or the tag's source archive), checks the
 * published digest and saves it where `assetPath` says. `installer`, when given, may take over the
 * files FRIDAY would install herself (the running variant's Setup or Portable) so they go through the
 * normal staged-installer path; it returns null to decline.
 */
async function downloadAsset({
  root,
  home = "",
  tag,
  name,
  githubSync,
  downloadToFile,
  onProgress = () => {},
  signal,
  id = crypto.randomBytes(4).toString("hex"),
  installer = null,
  fsImpl = fs,
}) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  if (!tag || !name) return { ok: false, error: "Choose a release file to download." };
  const key = `${tag}\u0000${name}`;
  if (inflight.has(key)) return inflight.get(key);
  const job = run();
  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }

  async function run() {
    const hashFile = (f) =>
      typeof githubSync.sha256FileAsync === "function"
        ? githubSync.sha256FileAsync(f)
        : Promise.resolve(githubSync.sha256File(f));
    const cfg = githubSync.updateCfg(githubSync.readConfig(root));
    if (!cfg.repo) return { ok: false, error: "No repository is connected." };
    const ctx = { id, name, version: String(tag).replace(/^v/i, "") };
    const emit = (info) => onProgress(normalizeProgress(info, ctx));
    const release = await githubSync.api(
      cfg,
      `/repos/${cfg.repo}/releases/tags/${encodeURIComponent(tag)}`,
    );
    if (!release.ok) {
      return {
        ok: false,
        error: release.error || "That release could not be read.",
        ...(release.offline ? { offline: true } : {}),
        ...(release.rateLimited ? { rateLimited: true } : {}),
      };
    }
    const assets = (release.body?.assets || []).map(githubSync.mapReleaseAsset);
    const isZip = name === sourceZipName(tag);
    const asset = isZip ? null : assets.find((a) => a.name === name);
    if (!isZip && !asset)
      return { ok: false, error: "This release does not list that file. Refresh the list." };
    const kind = isZip ? "source-zip" : contractKind(name);

    if (installer && isExecutableKind(kind)) {
      const handled = await installer({
        release: release.body,
        asset,
        assets,
        kind,
        emit,
        signal,
        id,
      });
      if (handled) return handled;
    }

    const { manifest, status } = await githubSync.readReleaseManifest(cfg, assets);
    if (status === "unreadable") {
      return {
        ok: false,
        error: "Could not read the release checksum list. Check the connection and try again.",
        manifestUnreadable: true,
      };
    }
    const expected = isZip ? null : githubSync.expectedChecksum(manifest, name, asset);
    const file = assetPath({ root, home, tag, name, kind });
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });

    // Already here and proven: nothing to fetch.
    if (onDisk(file, asset?.bytes, fsImpl)) {
      const digest = await hashFile(file);
      const sidecar = readSidecar(file, fsImpl);
      if (
        expected ? digest.toLowerCase() === expected.toLowerCase() : !isZip || sidecar === digest
      ) {
        emit({
          phase: "Already downloaded",
          state: "STAGED",
          received: fsImpl.statSync(file).size,
          total: fsImpl.statSync(file).size,
          percent: 100,
        });
        return {
          ok: true,
          path: file,
          sha256: digest,
          sha256Verified: Boolean(expected),
          reused: true,
        };
      }
      fsImpl.rmSync(file, { force: true });
    }

    const sources = isZip
      ? sourceZipSources(cfg, tag)
      : githubSync.assetSources(asset, cfg.repo, cfg.token || "");
    const url = sources[0]?.url || "";
    if (!url) return { ok: false, error: "This file has no download address." };
    const estimated = isZip ? await estimateSourceZipBytes({ root, cfg, githubSync }) : 0;
    let validatedDigest = "";
    const part = isZip ? path.join(path.dirname(file), `.download-${id}.part`) : undefined;
    emit({
      phase: "Starting download",
      state: "DOWNLOADING",
      percent: 0,
      total: asset?.bytes || estimated,
      totalEstimated: !asset && estimated > 0,
    });
    const got = await downloadToFile({
      url,
      dest: file,
      ...(part ? { part, resume: false } : {}),
      token: sources[0]?.token || "",
      alternates: sources.slice(1),
      expectedBytes: asset?.bytes || 0,
      estimatedBytes: estimated,
      segments: Boolean(asset && asset.bytes >= 16 * MB),
      signal,
      phase: isZip ? "Downloading source archive" : `Downloading ${name}`,
      headers: isZip ? { accept: "*/*" } : {},
      onProgress: emit,
      validate: async (candidate) => {
        emit({ phase: "Verifying download", state: "VERIFYING", percent: 100 });
        if (isZip) return require("./resilient-download.cjs").archiveProblem(candidate);
        validatedDigest = await hashFile(candidate);
        if (expected && validatedDigest.toLowerCase() !== expected.toLowerCase()) {
          return "Checksum mismatch: the download does not match the published release.";
        }
        return "";
      },
    });
    if (!got.ok) {
      // A source archive is never resumed (resume:false, a new id each time): its part would only fill the disk.
      if (part) {
        try {
          fsImpl.rmSync(part, { force: true });
        } catch {
          /* pruneUpdates sweeps it after a day */
        }
      }
      return {
        ok: false,
        error: got.error || "The download failed.",
        ...(got.cancelled ? { cancelled: true } : {}),
        ...(got.resumable ? { resumable: true } : {}),
        ...(got.status ? { status: got.status } : {}),
      };
    }
    const digest = validatedDigest || (await hashFile(got.file));
    if (isZip) {
      writeSidecar(got.file, digest, fsImpl);
      try {
        githubSync.writeStoredConfig(root, { sourceZipBytes: got.bytes });
      } catch {
        /* the estimate just stays rougher */
      }
    }
    emit({
      phase: "Download complete",
      state: "STAGED",
      percent: 100,
      received: got.bytes,
      total: got.bytes,
    });
    return {
      ok: true,
      path: got.file,
      bytes: got.bytes,
      sha256: digest,
      sha256Verified: Boolean(expected),
      ...(got.segmented ? { segmented: true, workers: got.workers } : {}),
      ...(got.resumed ? { resumed: true } : {}),
    };
  }
}

const sidecarOf = (file) => `${file}.sha256`;
function readSidecar(file, fsImpl = fs) {
  try {
    return fsImpl.readFileSync(sidecarOf(file), "utf8").trim().toLowerCase();
  } catch {
    return "";
  }
}
function writeSidecar(file, digest, fsImpl = fs) {
  try {
    fsImpl.writeFileSync(sidecarOf(file), `${digest}\n`);
  } catch {
    /* the archive is still checked for completeness when it is used */
  }
}

/**
 * github:apply-source-zip. The tag's source archive is downloaded and checked (or reused), then
 * extracted, backed up and applied through the journaled path in electron/source-update.cjs.
 */
async function applySourceZip({
  root,
  home = "",
  tag,
  githubSync,
  downloadToFile,
  importer,
  sourceUpdate,
  onProgress = () => {},
  signal,
  id = crypto.randomBytes(4).toString("hex"),
}) {
  if (!root)
    return {
      ok: false,
      applied: false,
      needsSetup: false,
      error: "No FRIDAY workspace is selected.",
    };
  const cfg = githubSync.updateCfg(githubSync.readConfig(root));
  const ctx = { id, name: sourceZipName(tag), version: String(tag).replace(/^v/i, "") };
  const emit = (stage, label, extra = {}) =>
    onProgress(normalizeProgress({ ...extra, phase: stage, label, state: "APPLYING", stage }, ctx));
  return sourceUpdate.applySourceZip({
    root,
    importer,
    tag,
    repo: cfg.repo,
    onProgress: (info) => {
      const text = String(info?.phase || "");
      const stage = /verif/i.test(text)
        ? "verify"
        : /extract|recogn|scan/i.test(text)
          ? "extract"
          : /back|install|apply/i.test(text)
            ? "swap"
            : "journal";
      emit(stage, text || stage, { percent: info?.percent });
    },
    download: async () => {
      emit("download", "Downloading the source archive", { percent: 0 });
      const got = await downloadAsset({
        root,
        home,
        tag,
        name: sourceZipName(tag),
        githubSync,
        downloadToFile,
        onProgress,
        signal,
        id,
      });
      return got.ok ? { ok: true, file: got.path, bytes: got.bytes } : got;
    },
    record: ({ ref, applied, areas, backup }) =>
      githubSync.recordApplied(root, {
        ref,
        applied,
        areas,
        backup,
        notes: `Source archive ${ref}`,
      }),
  });
}

module.exports = {
  API,
  contractKind,
  isExecutableKind,
  sourceZipName,
  sourceZipUrl,
  assetPath,
  estimateSourceZipBytes,
  normalizeProgress,
  rankReleases,
  listReleases,
  downloadAsset,
  applySourceZip,
};
