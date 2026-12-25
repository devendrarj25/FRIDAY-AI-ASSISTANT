/**
 * FRIDAY — Electron binary guard.
 *
 * Electron 42 and later publish no install script. npm ci therefore does not
 * download the binary. This guard runs the official installer (install.js)
 * and then the release archive and @electron/get if that installer does not
 * leave a usable binary.
 *
 * The fallback follows redirects, honours HTTP_PROXY/HTTPS_PROXY through
 * undici, validates the response/archive and extracts into electron/dist.
 *
 * Usage:
 *   node scripts/ensure-electron.cjs            verify, download if missing
 *   node scripts/ensure-electron.cjs --quiet    same, less output
 *
 * Exit code 0 = a runnable Electron binary is present.
 */
const fs = require("node:fs");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
if (require.main === module) require("./win-path.cjs").refreshWindowsPath();
const { recolorStream } = require("./live-console.cjs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const electronDir = path.join(root, "node_modules", "electron");
const installer = path.join(electronDir, "install.js");
const quiet = process.argv.includes("--quiet");

// Every printed line goes through `fitLine`: a sentence wider than the console wraps under its own tag.
const { fitLine } = require("./console-table.cjs");
const printLine = (text) => console.log(fitLine(text));
const printError = (text) => console.error(fitLine(text));

const log = (msg) => {
  if (!quiet) printLine(`[FRIDAY] ${msg}`);
};

/**
 * The finished row of a download (scripts/download-board.cjs, the one format of setup, Doctor and the build):
 * `electron zip  ▬▬▬ 100%  110 MB in 22s  5.0 MB/s  sha256 ok`, or `ready  110 MB  already on disk`. Silent with --quiet.
 */
const reportDone = (row) => {
  if (quiet) return;
  require("./download-board.cjs").reportDownloadDone(row, { idWidth: 14 });
};

const binaryName = () => {
  if (process.platform === "win32") return "electron.exe";
  if (process.platform === "darwin") return "Electron.app/Contents/MacOS/Electron";
  return "electron";
};

const binaryPath = () => path.join(electronDir, "dist", binaryName());

const declaredVersion = () => {
  try {
    return (
      JSON.parse(fs.readFileSync(path.join(electronDir, "package.json"), "utf8")).version || null
    );
  } catch {
    return null;
  }
};

/** The range this project accepts, e.g. "^45.2.1". */
const declaredRange = () => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    return (
      (pkg.devDependencies && pkg.devDependencies.electron) ||
      (pkg.dependencies && pkg.dependencies.electron) ||
      null
    );
  } catch {
    return null;
  }
};

const parse = (v) =>
  String(v || "")
    .trim()
    .replace(/^[\^~v=]+/, "")
    .split("-")[0]
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
const gte = (a, b) => {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i += 1) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return true;
};

/**
 * Latest stable release that still satisfies the project's range, taken from
 * the official npm registry (https://www.npmjs.com/package/electron).
 * Used only when the resolved version cannot be read from node_modules.
 */
async function latestCompatibleVersion() {
  const range = declaredRange();
  try {
    const { fetch, ProxyAgent } = require("undici");
    const proxy =
      process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy;
    // Bounded (a registry that answers and then sends nothing cannot hold setup), and through the owner's proxy.
    const response = await fetch("https://registry.npmjs.org/electron", {
      headers: { accept: "application/vnd.npm.install-v1+json" },
      signal: AbortSignal.timeout(30_000),
      ...(proxy ? { dispatcher: new ProxyAgent(proxy) } : {}),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const latest = data["dist-tags"] && data["dist-tags"].latest;
    if (!range) return latest || null;
    const floor = parse(range).join(".");
    const major = parse(range)[0];
    const caret = range.startsWith("^");
    const stable = Object.keys(data.versions || {})
      .filter((v) => !v.includes("-"))
      .filter((v) => gte(v, floor) && (!caret || parse(v)[0] === major))
      .sort((a, b) => (gte(a, b) ? 1 : -1));
    return stable[stable.length - 1] || latest || null;
  } catch {
    return null;
  }
}

/** True only when the resolved package has a physical, non-empty binary. */
const isPresent = () => {
  try {
    return fs.statSync(binaryPath()).isFile() && fs.statSync(binaryPath()).size > 0;
  } catch {
    return false;
  }
};

/**
 * Execute the real binary and read the version it reports. This is the only
 * proof that the download produced a working Electron: ELECTRON_RUN_AS_NODE
 * keeps it headless (no window, no display server) while still starting the
 * actual electron.exe.
 *
 * Returns { present, runnable, version, error, systemLibs, inconclusive }. `inconclusive` is true when the binary gave
 * no answer at all (a timeout, a signal, a spawn error such as EBUSY while a scanner holds the file): that proves
 * nothing about the download, so the binary is kept, never deleted. `deps.spawnSync` and `deps.isPresent` are for tests.
 */
const verifyBinary = (deps = {}) => {
  const result = {
    present: (deps.isPresent || isPresent)(),
    runnable: false,
    version: null,
    error: "",
    systemLibs: false,
    inconclusive: false,
  };
  if (!result.present) return result;
  try {
    const r = (deps.spawnSync || spawnSync)(
      binaryPath(),
      ["-e", "process.stdout.write(process.versions.electron||'')"],
      {
        encoding: "utf8",
        cwd: root,
        timeout: 60000,
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    result.error =
      `${r.stderr || ""}`.trim().split(/\r?\n/)[0] ||
      (r.error ? String(r.error.code || r.error.message || r.error) : "");
    // It timed out (spawnSync's ETIMEDOUT) or never started (EBUSY, EPERM while a scanner holds the file): not a verdict
    // on the binary. A crash still has an exit code, or a signal with no error, and is reinstalled as before.
    result.inconclusive = Boolean(r.error);
    const reported = `${r.stdout || ""}`.trim();
    if (r.status === 0 && reported) {
      result.runnable = true;
      result.version = reported;
    }
  } catch (error) {
    result.error = String(error && error.message ? error.message : error);
    result.inconclusive = true;
  }
  if (result.runnable) result.inconclusive = false;
  // Missing desktop system libraries are an OS limitation (never Windows),
  // not a bad download.
  result.systemLibs = /shared librar|libglib|libgtk|libnss|\.so\.\d/i.test(result.error);
  return result;
};

/**
 * A binary is usable when it executes and reports a version. On non-Windows
 * hosts that simply lack desktop system libraries, a present binary of the
 * resolved version still counts — FRIDAY ships to Windows.
 */
const isUsable = () => {
  const v = verifyBinary();
  if (v.runnable) return true;
  return v.present && v.systemLibs && process.platform !== "win32";
};

/**
 * Environment that must not suppress the download. These are honoured by
 * electron/install.js and are the most common reason a clean install ends up
 * without a binary on a developer machine or CI runner.
 */
const PROXY_VARIABLES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];

/**
 * @electron/get (the electron installer, downloadArtifact, and app-builder-lib's NSIS tool fetch) only uses a proxy
 * when ELECTRON_GET_USE_PROXY is set; it then reads HTTP_PROXY, HTTPS_PROXY and NO_PROXY through undici's
 * EnvHttpProxyAgent (https://github.com/electron/get, section Proxies). Set it whenever a proxy is configured.
 */
function withProxyFlag(env) {
  if (!env.ELECTRON_GET_USE_PROXY && PROXY_VARIABLES.some((name) => env[name])) {
    env.ELECTRON_GET_USE_PROXY = "true";
  }
  return env;
}

const downloadEnv = () => {
  const env = withProxyFlag({ ...process.env });
  delete env.ELECTRON_SKIP_BINARY_DOWNLOAD;
  delete env.npm_config_electron_skip_binary_download;
  // Keep user-provided mirrors/caches (ELECTRON_MIRROR, ELECTRON_CACHE) intact.
  return env;
};

/**
 * The electron package's own installer (method 1). It runs under the `electron` step limit (scripts/live-console.cjs
 * STEP_LIMITS: no progress for 90 s or 10 minutes in all stops the whole tree), so a stalled download gives way to
 * the release zip instead of holding setup for ever; quiet mode has the same hard limit.
 */
const runInstaller = (deps = {}) => {
  const file = deps.installer || installer;
  if (!fs.existsSync(file)) return false;
  // The download shows no bar when its output is piped, so a proof-of-life line says it is still working.
  const cache =
    process.env.ELECTRON_CACHE ||
    (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "electron", "Cache") : "");
  // A zip that is already in the cache is only unpacked: the live row would call the unpacked files a download and give them a
  // speed, so that run goes without the live row (same hard limit) and its closing row says "unpacked" (reportCachedArchive).
  // Only the cache is watched: the zip in it is the download. The unpacked files in `dist` are the same bytes again (the two
  // added gave 309.7 MB for a 158.5 MB zip), and unpacking is not a transfer.
  const watched = [cache].filter(Boolean);
  const limit = { limit: "electron" };
  const unpackOnly = Boolean(deps.cachedBefore);
  const withActivityCommand =
    deps.withActivityCommand || require("./with-activity.cjs").withActivityCommand;
  const r =
    (deps.quiet ?? quiet) || unpackOnly
      ? (deps.spawnSync || spawnSync)(process.execPath, [file], {
          stdio: "ignore",
          cwd: electronDir,
          env: downloadEnv(),
          timeout: require("./live-console.cjs").STEP_LIMITS.electron.hardMs,
          windowsHide: true,
        })
      : withActivityCommand(
          "electron download",
          watched,
          process.execPath,
          [file],
          { cwd: electronDir, env: downloadEnv() },
          limit,
        );
  return r.status === 0 && !r.error && (deps.isUsable || isUsable)();
};

const archiveName = (version) =>
  `electron-v${version}-${process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}.zip`;

/**
 * Download endpoints, in order. Each is a release folder holding the archive and its SHASUMS256.txt:
 *   1. the official GitHub release (https://www.electronjs.org/download),
 *   2. the owner's own ELECTRON_MIRROR, when set,
 *   3. the Electron project's documented public mirror (npmmirror), which is the fast path from regions
 *      where GitHub release downloads are throttled or blocked.
 * The archive is always checked against the hash the electron package pins, else the published SHA-256 list of the
 * official GitHub release; with neither it is refused, so a mirror cannot hand over a different file.
 */
const releaseFolders = (version) => {
  const folders = [`https://github.com/electron/electron/releases/download/v${version}`];
  const mirror = process.env.ELECTRON_MIRROR;
  if (mirror) folders.push(`${mirror.replace(/\/$/, "")}/v${version}`);
  folders.push(`https://cdn.npmmirror.com/binaries/electron/v${version}`);
  return [...new Set(folders)];
};

const releaseArchives = (version) =>
  releaseFolders(version).map((folder) => `${folder}/${archiveName(version)}`);

/** The SHA-256 a SHASUMS256.txt ("<hash> *<name>" per line) lists for one file, or null. */
const shasumFor = (text, name) => {
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
};

const sha256File = (file) => {
  const hash = require("node:crypto").createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
};

/**
 * Published SHA-256 for the archive, from the official GitHub release list only. The SHASUMS256.txt that sits next to
 * a mirror's archive is never trusted: the mirror that serves the file could serve its own hash too.
 */
const publishedSha256 = async (fetchFn, dispatcher, version) => {
  const name = archiveName(version);
  const url = `https://github.com/electron/electron/releases/download/v${version}/SHASUMS256.txt`;
  try {
    const response = await fetchFn(url, {
      redirect: "follow",
      dispatcher,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return null;
    return shasumFor(await response.text(), name);
  } catch {
    return null; /* no checksum at all: the archive is refused */
  }
};

/** The SHA-256 the electron npm package pins for this archive (node_modules/electron/checksums.json), or null. */
const pinnedSha256 = (version, dir = electronDir) => {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(dir, "checksums.json"), "utf8"));
    const found = list && list[archiveName(version)];
    return /^[0-9a-fA-F]{64}$/.test(String(found || "")) ? String(found).toLowerCase() : null;
  } catch {
    return null;
  }
};

/**
 * The archive is run on this PC, so it is never accepted on its ZIP header alone, from any host: it must equal the
 * hash the electron package pins (the source of truth), else the published SHASUMS256.txt. No hash at all refuses it.
 */
const verifyArchiveDigest = (
  archive,
  { version, published = null, electronDir: dir = electronDir },
) => {
  const pinned = pinnedSha256(version, dir);
  const expected = pinned || published;
  if (!expected)
    throw new Error(
      `no pinned or published SHA-256 for ${archiveName(version)}; the download was refused and not run`,
    );
  const actual = sha256File(archive);
  if (actual !== expected)
    throw new Error(`SHA-256 mismatch (expected ${expected}, got ${actual})`);
  return { expected, source: pinned ? "pinned" : "published" };
};

/**
 * The Electron zip that Electron's own downloader (the npm installer, @electron/get) left in its cache, or null:
 * `<cache>/<hash>/electron-v<version>-<platform>-<arch>.zip`. The cache is ELECTRON_CACHE, else the user's default one.
 */
const cachedArchive = (version, env = process.env) => {
  const home = os.homedir();
  const folders = [
    env.ELECTRON_CACHE,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "electron", "Cache"),
    path.join(home, ".cache", "electron"),
    path.join(home, "Library", "Caches", "electron"),
  ].filter(Boolean);
  const name = archiveName(version);
  for (const folder of folders) {
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const file = entry.isDirectory() ? path.join(folder, entry.name, name) : null;
      const direct = entry.isFile() && entry.name === name ? path.join(folder, entry.name) : null;
      for (const candidate of [file, direct]) {
        if (!candidate) continue;
        try {
          const stat = fs.statSync(candidate);
          if (stat.isFile()) return { file: candidate, bytes: stat.size, finishedAt: stat.mtimeMs };
        } catch {
          /* not in this folder */
        }
      }
    }
  }
  return null;
};

/**
 * The closing row after Electron's own installer fetched the zip: its size, the time until the file was complete in
 * the cache, the speed, and `sha256 ok` only when the zip equals the SHA-256 the electron package pins. A zip that was
 * already in the cache before this run is `ready ... already on disk` (no speed, no time).
 */
const reportCachedArchive = (
  version,
  startedAt,
  { env = process.env, pinned = pinnedSha256(version), print = reportDone, unpacked = null } = {},
) => {
  const zip = cachedArchive(version, env);
  if (!zip) return;
  let sha = false;
  try {
    sha = Boolean(pinned) && sha256File(zip.file) === pinned;
  } catch {
    sha = false;
  }
  const fresh = zip.finishedAt >= startedAt - 2000;
  if (!fresh && Number(unpacked) > 0) {
    // The zip was already on disk: what this run did is unpack it. No time and no speed are claimed for a download.
    print({
      id: "electron zip",
      state: "done",
      present: true,
      bytesTotal: zip.bytes,
      note: `unpacked to ${require("./console-table.cjs").formatBytes(Number(unpacked) || 0)}`,
      sha,
    });
    return;
  }
  print({
    id: "electron zip",
    state: "done",
    bytesTotal: zip.bytes,
    ...(fresh ? { seconds: Math.max(0, (zip.finishedAt - startedAt) / 1000) } : { present: true }),
    sha,
  });
};

/** The bytes of every file under a folder (0 when it is not there): what unpacking the cached zip wrote. */
const folderBytes = (dir) => {
  let total = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      total += entry.isDirectory()
        ? folderBytes(full)
        : entry.isFile()
          ? fs.statSync(full).size
          : 0;
    } catch {
      /* a file that vanished is not counted */
    }
  }
  return total;
};

const loadExtractor = () => {
  try {
    const extractor = require("@electron-internal/extract-zip");
    return extractor.extract || extractor.default || extractor;
  } catch {
    const extractor = require("extract-zip");
    return extractor.extract || extractor.default || extractor;
  }
};

/**
 * Third official method: Electron's own @electron/get downloader, installed
 * on demand from the npm registry. It works even when the resolved electron
 * package's bundled install.js is missing or broken, and honours the same
 * official mirrors, caches and proxy settings.
 */
async function downloadViaElectronGet(version) {
  let get;
  try {
    get = require("@electron/get");
  } catch {
    const { spawnNpm } = require("./win-spawn.cjs");
    const install = spawnNpm(["install", "--no-save", "--no-audit", "--no-fund", "@electron/get"], {
      stdio: quiet ? "ignore" : "inherit",
      cwd: root,
      env: downloadEnv(),
    });
    if (install.status !== 0)
      throw new Error(`@electron/get could not be installed (exit ${install.status})`);
    get = require("@electron/get");
  }
  const archive = await get.downloadArtifact({
    version,
    artifactName: "electron",
    platform: process.platform,
    arch: process.arch,
  });
  const destination = path.join(electronDir, "dist");
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  await loadExtractor()(archive, { dir: destination });
  if (!isPresent()) throw new Error(`archive did not contain ${binaryName()}`);
  fs.writeFileSync(path.join(electronDir, "path.txt"), binaryName());
  if (!isUsable())
    throw new Error(
      `downloaded binary does not execute: ${verifyBinary().error || "no version reported"}`,
    );
  return true;
}

/**
 * The ordered sources of one Electron zip for the one download engine (electron/model-download.cjs): the GitHub
 * release first, then the owner's ELECTRON_MIRROR and the public npmmirror copy as mirrors (used only because the
 * SHA-256 is known up front and only on hosts of config/download-hosts.json).
 */
const releaseSources = (version) =>
  releaseArchives(version).map((url, index) => ({
    url,
    kind: index === 0 ? "official" : "mirror",
  }));

/** The SHA-256 the zip must have before any byte is fetched: the package pin, else a published list. */
async function expectedSha256(version, fetchFn, dispatcher) {
  const pinned = pinnedSha256(version);
  if (pinned) return pinned;
  return publishedSha256(fetchFn, dispatcher, version);
}

const DOWNLOAD_DIR = "friday-electron-download";
const STALE_MS = 24 * 60 * 60 * 1000;

/**
 * Remove what earlier runs left in `root`: one-off `friday-electron-XXXXXX` folders (older scripts made one per run)
 * older than a day, and the download folders of other Electron versions. Never throws.
 */
function sweepStaleDownloads(root, version, now = Date.now()) {
  const remove = (dir) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* in use or already gone: the next run tries again */
    }
  };
  try {
    for (const name of fs.readdirSync(root)) {
      if (!/^friday-electron-[A-Za-z0-9]{6}$/.test(name)) continue;
      const dir = path.join(root, name);
      try {
        if (now - fs.statSync(dir).mtimeMs > STALE_MS) remove(dir);
      } catch {
        /* gone already */
      }
    }
  } catch {
    /* no temp folder to read */
  }
  try {
    for (const name of fs.readdirSync(path.join(root, DOWNLOAD_DIR))) {
      if (name !== `v${version}`) remove(path.join(root, DOWNLOAD_DIR, name));
    }
  } catch {
    /* no download folder yet */
  }
}

/**
 * Puts a staged folder in place of `destination` and keeps the old one until the new one proved itself: the old folder is
 * renamed aside, the staged one renamed into its place, `verify()` must say true, and only then the old one is removed. A
 * failure (a rename refused because a file is in use, a binary that does not run) puts the old folder back, so a healthy
 * Electron is never replaced by nothing. Throws the cause after the rollback.
 */
function swapDirectory(staged, destination, verify = () => true) {
  const aside = `${destination}.old`;
  fs.rmSync(aside, { recursive: true, force: true });
  const hadOld = fs.existsSync(destination);
  if (hadOld) fs.renameSync(destination, aside);
  try {
    fs.renameSync(staged, destination);
    if (!verify()) throw new Error("the new folder did not pass its check");
  } catch (error) {
    fs.rmSync(destination, { recursive: true, force: true });
    if (hadOld) fs.renameSync(aside, destination);
    throw error;
  }
  fs.rmSync(aside, { recursive: true, force: true });
}

async function downloadResolvedRelease(version, deps = {}) {
  const engine = deps.engine || require("./electron-module.cjs").load("model-download.cjs");
  const extract = deps.extract || loadExtractor();
  const proxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy;
  // One stable folder per version: a failed or stopped run leaves its part for the next run to resume (a 120 MB zip
  // on a flaky line), a finished one leaves nothing, and what older runs left is swept first.
  const tempRoot = deps.tempRoot || os.tmpdir();
  sweepStaleDownloads(tempRoot, version);
  const tempDir = path.join(tempRoot, DOWNLOAD_DIR, `v${version}`);
  fs.mkdirSync(tempDir, { recursive: true });
  const archive = path.join(tempDir, `electron-v${version}.zip`);
  let finished = false;
  const destination = path.join(electronDir, "dist");
  let rowOpen = false;
  try {
    // The package pin answers at once (no request, no HTTP client loaded); only an unpinned version asks the published list.
    let expected = deps.sha256 || pinnedSha256(version) || null;
    if (!expected) {
      const { fetch, ProxyAgent } = require("undici");
      expected = await expectedSha256(version, fetch, proxy ? new ProxyAgent(proxy) : undefined);
    }
    if (!expected)
      throw new Error(
        `no pinned or published SHA-256 for ${archiveName(version)}; the download was refused and not run`,
      );
    // The zip is the one big download here: a live row with the size, speed and time left, then the closing row.
    const report = quiet
      ? null
      : require("./fetch-file.cjs").makeReporter("electron zip", process.stdout);
    let last = { bytesDone: 0, bytesTotal: 0 };
    const result = await engine.fetchWithFallback(
      {
        id: "electron zip",
        sources: releaseSources(version),
        sha256: expected,
        destDir: tempDir,
        fileName: path.basename(archive),
        class: "installer",
        onProgress: (event) => {
          if (!report || event.phase !== "downloading") return;
          rowOpen = Boolean(process.stdout.isTTY);
          last = { bytesDone: event.done, bytesTotal: event.total || 0 };
          report(last);
        },
        onNotice: (line) => {
          if (rowOpen) process.stdout.write("\n");
          rowOpen = false;
          log(line);
        },
      },
      deps.fetchDeps || {},
    );
    if (!result.ok) {
      if (rowOpen) process.stdout.write("\n");
      rowOpen = false;
      for (const row of result.triedSources)
        log(`download failed for ${row.url} — ${row.error || row.outcome}`);
      throw new Error(result.error || "no official release endpoint responded");
    }
    const header = Buffer.alloc(4);
    const fd = fs.openSync(archive, "r");
    try {
      fs.readSync(fd, header, 0, header.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (header[0] !== 0x50 || header[1] !== 0x4b || fs.statSync(archive).size === 0) {
      throw new Error("release response is not a valid ZIP archive");
    }
    // The engine already held the bytes to this hash; the pin (or the published list) is checked once more here.
    const verified = verifyArchiveDigest(archive, {
      version,
      published: pinnedSha256(version) ? null : expected,
    });
    if (report) {
      report({ bytesDone: last.bytesDone || result.bytes, bytesTotal: result.bytes }, "done", {
        sha: true,
      });
      rowOpen = false;
    }
    log(
      `verified SHA-256 ${verified.expected.slice(0, 12)}... (${verified.source}) for ${archiveName(version)}`,
    );
    if (deps.skipInstall) {
      finished = true;
      return true;
    }
    // Extracted beside the live folder (dist.new), checked, and swapped in with a rollback: a stopped or failed
    // extraction never leaves Electron without its binary.
    const staged = `${destination}.new`;
    fs.rmSync(staged, { recursive: true, force: true });
    fs.mkdirSync(staged, { recursive: true });
    try {
      await extract(archive, { dir: staged });
      const stagedBinary = path.join(staged, binaryName());
      if (!fs.existsSync(stagedBinary) || fs.statSync(stagedBinary).size === 0) {
        throw new Error(`archive did not contain ${binaryName()}`);
      }
      swapDirectory(staged, destination, () => {
        fs.writeFileSync(path.join(electronDir, "path.txt"), binaryName());
        if (isUsable()) return true;
        throw new Error(
          `downloaded binary does not execute: ${verifyBinary().error || "no version reported"}`,
        );
      });
    } finally {
      fs.rmSync(staged, { recursive: true, force: true });
    }
    finished = true;
    return true;
  } finally {
    if (rowOpen) process.stdout.write("\n");
    // A verified zip that was installed (or a run that only checked it) is gone; a failure keeps the part.
    if (finished) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * The run's one check of the Electron version: the newest stable release of the declared major from the npm registry against
 * the binary that runs (scripts/toolchain-newest.cjs records it in the setup ledger and the inventory, once per run). A copy that is the
 * newest is reused without a word. package-lock.json holds the version npm ci installs, so a newer release in the range is
 * named and left to the lockfile: a copy swapped in from here would differ from the lockfile and the next npm ci would undo it.
 */
async function checkNewest(installed, deps = {}) {
  const env = process.env;
  if (env.CI || env.GITHUB_ACTIONS || String(env.FRIDAY_OFFLINE || "").trim() === "1") return null;
  if (/^(0|off|false)$/i.test(String(env.FRIDAY_SETUP_UPDATE || "").trim())) return null;
  try {
    const run =
      deps.check ||
      ((item, input) => require("./toolchain-newest.cjs").check(item, input, deps.checkDeps || {}));
    const answer = await run("electron", {
      installed,
      path: binaryPath(),
      floor: require("../config/toolchain-versions.json").electronMinimum,
      range: declaredRange() || "",
      runId: env.FRIDAY_RUN_ID || env.FRIDAY_TOOLCHAIN_RUN || "",
      stage: "node-deps",
    });
    if (answer && answer.note) log(`note     ${answer.note}`);
    if (answer && answer.action === "update" && answer.newest) {
      log(
        `note     Electron v${answer.installed || installed} runs; v${answer.newest} is the newest ${answer.newest.split(".")[0]}.x, and package-lock.json names the version npm ci installs`,
      );
    }
    return answer;
  } catch {
    return null;
  }
}

/**
 * The run's record of what this script already verified (setup ledger: action, newest, checkedAt, runId; install inventory:
 * the binary's path and modification time). A later stage of the same run (setup, Doctor, the build, the boot check) finds
 * the entry fresh for FRIDAY_RUN_ID with the file unchanged and returns without starting the binary or printing again.
 */
const ledgerRoot = (deps = {}, env = process.env) => deps.root || env.FRIDAY_ROOT || undefined;

function seenThisRun(id, deps = {}, env = process.env) {
  const runId = String(env.FRIDAY_RUN_ID || "").trim();
  if (!runId) return false;
  try {
    const ledger = deps.ledger || require("./setup-ledger.cjs");
    const opts = { root: ledgerRoot(deps, env) };
    return Boolean(ledger.checkedThisRun(id, runId, opts)) && ledger.isVerified(id, opts);
  } catch {
    return false;
  }
}

function recordRun(id, entry, deps = {}, env = process.env) {
  try {
    const ledger = deps.ledger || require("./setup-ledger.cjs");
    const opts = { root: ledgerRoot(deps, env) };
    ledger.setItem(
      id,
      {
        state: "verified",
        stage: "node-deps",
        kind: "tool",
        version: entry.version,
        action: entry.action,
        newest: entry.newest || entry.version,
        checkedAt: new Date().toISOString(),
        runId: String(env.FRIDAY_RUN_ID || "").trim(),
      },
      opts,
    );
    ledger.recordInventory(
      id,
      { kind: "tool", version: entry.version, path: entry.path, home: "" },
      opts,
    );
  } catch {
    /* the record is a convenience: a missing one only means the next stage checks again */
  }
}

async function ensureElectron(deps = {}) {
  if (!fs.existsSync(electronDir)) {
    // Production/deploy install without devDependencies — nothing to do.
    log("skip     electron is not installed in this tree");
    return true;
  }
  if (seenThisRun("electron-binary", deps)) return true;
  let version = declaredVersion();
  const initial = verifyBinary(deps.probe || {});
  if (initial.runnable || (initial.present && initial.systemLibs && process.platform !== "win32")) {
    log(
      initial.runnable
        ? `ok       electron binary verified (v${initial.version}) at ${binaryPath()}`
        : `ok       electron binary present (v${version || "unknown"}) — not launchable on this OS: ${initial.error}`,
    );
    if (initial.runnable) {
      // A copy that runs is kept even when package-lock.json names another release of the range: nothing is downloaded for it.
      if (version && initial.version && initial.version !== version)
        log(
          `note     electron v${initial.version} runs and is kept; package-lock.json names v${version} (no download)`,
        );
      const answer = await checkNewest(initial.version || version, deps);
      recordRun(
        "electron-binary",
        {
          version: initial.version || version || "",
          action: "reuse",
          newest: answer && answer.newest,
          path: binaryPath(),
        },
        deps,
      );
    }
    return true;
  }
  if (initial.present && initial.inconclusive) {
    // A slow disk or an antivirus scan held the first start past its time: the binary is kept (offline it could not be
    // fetched again) and is not recorded as verified, so the next run asks it again.
    log(
      `note     electron binary did not answer in time (slow scan?); it is kept as it is (${initial.error || "no answer"})`,
    );
    return true;
  }
  if (initial.present) {
    log(
      `electron binary present but not runnable — reinstalling (${initial.error || "no version reported"})`,
    );
    fs.rmSync(path.join(electronDir, "dist"), { recursive: true, force: true });
  }
  if (!version) {
    // Fall back to the latest stable release compatible with package.json,
    // discovered from the official npm registry.
    log("resolved Electron version unreadable — querying the official npm registry ...");
    version = await latestCompatibleVersion();
  }
  if (!version) {
    printError("[FRIDAY] error    cannot determine a compatible Electron version.");
    printError("[FRIDAY]          see https://www.npmjs.com/package/electron");
    return false;
  }
  // Official methods, tried in order. Each one is verified against the real
  // binary; the actual failure reason of every method is printed.
  const methods = [
    {
      label: "Electron's official npm installer",
      run: async () => runInstaller({ cachedBefore: Boolean(cachedArchive(version)) }),
    },
    {
      label: `official GitHub release archive for v${version}`,
      reports: true,
      run: () => downloadResolvedRelease(version),
    },
    {
      label: "official @electron/get downloader",
      run: () => downloadViaElectronGet(version),
    },
  ];
  const lifecycle = (() => {
    try {
      const scripts =
        JSON.parse(fs.readFileSync(path.join(electronDir, "package.json"), "utf8")).scripts || {};
      return Boolean(scripts.install || scripts.postinstall || scripts.preinstall);
    } catch {
      return false;
    }
  })();
  if (!initial.present && !lifecycle) {
    log(
      `installing Electron v${version} (the package has no install script, so npm ci does not download the binary)`,
    );
  } else if (!initial.present) {
    log("electron install script did not leave a binary — installing it now");
  }
  for (const method of methods) {
    log(`trying ${method.label} ...`);
    const startedAt = Date.now();
    try {
      const done = await method.run();
      if (done && isUsable()) {
        // The release-archive method draws its own rows; the other two leave the zip in Electron's cache.
        if (!method.reports)
          reportCachedArchive(version, startedAt, {
            unpacked: folderBytes(path.join(electronDir, "dist")),
          });
        const verified = verifyBinary();
        log(
          `ok       Electron v${verified.version || version} installed and verified via ${method.label}` +
            (verified.runnable ? " (binary executed successfully)" : ""),
        );
        if (verified.runnable) {
          const answer = await checkNewest(verified.version || version, deps);
          recordRun(
            "electron-binary",
            {
              version: verified.version || version || "",
              action: initial.present ? "update" : "install",
              newest: answer && answer.newest,
              path: binaryPath(),
            },
            deps,
          );
        }
        return true;
      }
      printError(`[FRIDAY] method failed: ${method.label} — no usable binary was produced`);
    } catch (error) {
      printError(
        `[FRIDAY] method failed: ${method.label} — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  printError("[FRIDAY] error    electron binary could not be installed by any official method.");
  printError(`[FRIDAY]          expected: ${binaryPath()}`);
  printError("[FRIDAY]          official sources:");
  printError("[FRIDAY]            https://www.npmjs.com/package/electron");
  printError("[FRIDAY]            https://github.com/electron/electron/releases");
  printError("[FRIDAY]            https://www.electronjs.org/download");
  return false;
}

/**
 * The installer tools electron-builder downloads while it packages (NSIS and its plugins, from the
 * electron-builder-binaries releases on GitHub, each pinned by SHA-256 inside electron-builder). Without this the
 * first download happens in the middle of the build, and a dropped connection there fails the whole pack. They are
 * fetched here, with electron-builder's own downloader and cache folder, so setup and Doctor have already fetched
 * and checked them, and the build only reads them. The pins come from the installed electron-builder, so a newer
 * one is followed without editing this file. A mirror set in ELECTRON_BUILDER_BINARIES_MIRROR is honoured.
 * Only a Windows build makes an NSIS installer, so only Windows fetches them (FRIDAY_PREFETCH_BUILDER_TOOLS=1
 * forces it elsewhere).
 */
const builderCacheDir = (env = process.env, base = root) =>
  env.ELECTRON_BUILDER_CACHE || path.join(base, ".cache", "electron-builder");

const installerToolsMarker = (env = process.env) =>
  path.join(builderCacheDir(env), ".friday-installer-tools.json");

const installerToolsWanted = (env = process.env, platform = process.platform) =>
  platform === "win32" || String(env.FRIDAY_PREFETCH_BUILDER_TOOLS || "") === "1";

function builderVersion() {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(root, "node_modules", "app-builder-lib", "package.json"), "utf8"),
    ).version;
  } catch {
    return null;
  }
}

/** Ready = fetched by this electron-builder version and every recorded folder is still there. */
function installerToolsReady(env = process.env, platform = process.platform) {
  if (!installerToolsWanted(env, platform))
    return { wanted: false, ready: true, reason: "not needed here" };
  try {
    const marker = JSON.parse(fs.readFileSync(installerToolsMarker(env), "utf8"));
    if (marker.builder !== builderVersion()) {
      return { wanted: true, ready: false, reason: "fetched by another electron-builder version" };
    }
    const gone = [marker.nsis, marker.plugins].filter((dir) => !dir || !fs.existsSync(dir));
    if (gone.length) return { wanted: true, ready: false, reason: "a cached folder is missing" };
    return { wanted: true, ready: true, reason: "cached", paths: [marker.nsis, marker.plugins] };
  } catch {
    return { wanted: true, ready: false, reason: "not fetched yet" };
  }
}

/**
 * The second source for the installer tools: the public npmmirror copy of the electron-builder-binaries releases.
 * electron-builder checks every archive against the SHA-256 it pins, so a mirror can only be a different road to
 * the same bytes. Used only after the GitHub tries failed, and never over a mirror the owner set.
 */
const BUILDER_BINARIES_MIRROR = "https://cdn.npmmirror.com/binaries/electron-builder-binaries/";
const BUILDER_MIRROR_VARS = [
  "NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR",
  "npm_config_electron_builder_binaries_mirror",
  "npm_package_config_electron_builder_binaries_mirror",
  "ELECTRON_BUILDER_BINARIES_MIRROR",
];
const builderMirrorOwned = (env = process.env) =>
  BUILDER_MIRROR_VARS.some((name) => Boolean(String(env[name] || "").trim()));

/** The archives (.7z, .zip, .tar.*) under `dir` written since `since` (ms), three folders deep: [{ file, bytes }]. */
function archiveFilesSince(dir, since, depth = 3) {
  const found = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) found.push(...archiveFilesSince(full, since, depth - 1));
    } else if (/\.(7z|zip|tar\.(gz|xz|bz2)|tgz)$/i.test(entry.name)) {
      try {
        const stat = fs.statSync(full);
        if (stat.mtimeMs >= since) found.push({ file: full, bytes: stat.size });
      } catch {
        /* gone while reading */
      }
    }
  }
  return found;
}

/** Bytes of the archives under `dir` written since `since` (ms). */
const archiveBytesSince = (dir, since) =>
  archiveFilesSince(dir, since).reduce((sum, item) => sum + item.bytes, 0);

/**
 * electron-builder's downloader (app-builder-lib/out/binDownload.js) keeps one promise per archive for the whole process and
 * never drops a rejected one, so a second try in the same process got the first failure back at once, without a request, and
 * the mirror switch never took effect. Each try loads the downloader and the toolset again, so it is a real network try.
 */
function loadBuilderToolset() {
  const out = path.join(root, "node_modules", "app-builder-lib", "out");
  for (const file of [path.join(out, "binDownload.js"), path.join(out, "toolsets", "windows.js")]) {
    try {
      delete require.cache[require.resolve(file)];
    } catch {
      /* not loaded yet */
    }
  }
  return require(path.join(out, "toolsets", "windows.js"));
}

async function ensureInstallerTools({
  env = process.env,
  platform = process.platform,
  root: ledgerBase,
  ledger,
  loadToolset = loadBuilderToolset,
  waits = [5000, 15000],
  mirrorLead = 30000,
  mirrorWait = 10000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!installerToolsWanted(env, platform)) {
    log("skip     installer tools are fetched on Windows only");
    return true;
  }
  if (!fs.existsSync(path.join(root, "node_modules", "app-builder-lib"))) {
    log("skip     electron-builder is not installed in this tree");
    return true;
  }
  const recordDeps = { root: ledgerBase, ledger };
  if (seenThisRun("nsis-tools", recordDeps, env)) return true;
  const ready = installerToolsReady(env, platform);
  if (ready.ready) {
    // The tools are at the version this electron-builder pins and still on disk: nothing to fetch, nothing to say.
    recordRun(
      "nsis-tools",
      { version: builderVersion() || "", action: "reuse", path: ready.paths[0] },
      recordDeps,
      env,
    );
    return true;
  }
  env.ELECTRON_BUILDER_CACHE = builderCacheDir(env);
  fs.mkdirSync(env.ELECTRON_BUILDER_CACHE, { recursive: true });
  let lastError = null;
  const fetchTools = async () => {
    const toolset = loadToolset();
    // electron-builder draws its download bars itself, wider than the window; they get the console's bar.
    const restoreBars = recolorStream(process.stdout, env);
    let make;
    let plugins;
    const began = Date.now();
    try {
      make = await toolset.getMakeNsisPath(undefined);
      plugins = await toolset.getNsisPluginsPath(undefined);
    } finally {
      restoreBars();
    }
    const nsis = path.dirname(make.path);
    if (!fs.existsSync(make.path) || !fs.existsSync(plugins)) {
      throw new Error(`the download left no makensis at ${make.path}`);
    }
    fs.writeFileSync(
      installerToolsMarker(env),
      JSON.stringify({ builder: builderVersion(), nsis, plugins, at: new Date().toISOString() }),
    );
    // electron-builder checks each archive against the SHA-256 it pins before it keeps it, so a fetch that got here is
    // verified. The size is the archives written since the fetch began (a cache hit writes none).
    const bytes = archiveBytesSince(env.ELECTRON_BUILDER_CACHE, began - 1000);
    reportDone({
      id: "nsis tools",
      state: "done",
      seconds: (Date.now() - began) / 1000,
      // Archives that were not kept are not measured: the row then says what is known and claims no size.
      ...(bytes > 0 ? { bytesTotal: bytes, sha: true } : { note: "checked by electron-builder" }),
    });
    log(`ok       installer tools ready at ${nsis}`);
    recordRun(
      "nsis-tools",
      { version: builderVersion() || "", action: "install", path: nsis },
      recordDeps,
      env,
    );
  };
  for (let attempt = 0; attempt <= waits.length; attempt += 1) {
    try {
      log(
        `fetching installer tools (NSIS) for electron-builder${attempt ? `, try ${attempt + 1}` : ""} ...`,
      );
      await fetchTools();
      return true;
    } catch (error) {
      lastError = error;
      if (attempt < waits.length) await sleep(waits[attempt]);
    }
  }
  // GitHub failed every try: a second source, the npmmirror copy of the same releases (the pinned SHA-256 still
  // decides). A mirror the owner set is theirs and is never replaced.
  if (!builderMirrorOwned(env)) {
    log("second source: cdn.npmmirror.com");
    await sleep(mirrorLead);
    env.ELECTRON_BUILDER_BINARIES_MIRROR = BUILDER_BINARIES_MIRROR;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          log(
            `fetching installer tools (NSIS) from cdn.npmmirror.com${attempt ? `, try ${attempt + 1}` : ""} ...`,
          );
          await fetchTools();
          return true;
        } catch (error) {
          lastError = error;
          if (attempt < 1) await sleep(mirrorWait);
        }
      }
    } finally {
      delete env.ELECTRON_BUILDER_BINARIES_MIRROR;
    }
  }
  printError(
    `[FRIDAY] installer tools could not be fetched: ${lastError instanceof Error ? lastError.message.split("\n")[0] : String(lastError)}`,
  );
  printError(
    "[FRIDAY]          source: https://github.com/electron-userland/electron-builder-binaries/releases",
  );
  printError(
    "[FRIDAY]          behind a proxy or a firewall: allow github.com and release-assets.githubusercontent.com,",
  );
  printError(
    "[FRIDAY]          or point ELECTRON_BUILDER_BINARIES_MIRROR at a mirror of that release list, then run: npm run setup:electron",
  );
  return false;
}

module.exports = {
  withProxyFlag,
  downloadEnv,
  cachedArchive,
  reportCachedArchive,
  archiveBytesSince,
  archiveFilesSince,
  releaseArchives,
  releaseSources,
  expectedSha256,
  downloadResolvedRelease,
  swapDirectory,
  checkNewest,
  sweepStaleDownloads,
  runInstaller,
  archiveName,
  pinnedSha256,
  verifyArchiveDigest,
  shasumFor,
  sha256File,
  ensureElectron,
  ensureInstallerTools,
  loadBuilderToolset,
  runEnsure,
  installerToolsReady,
  builderMirrorOwned,
  builderCacheDir,
  builderVersion,
  isPresent,
  isUsable,
  verifyBinary,
  binaryPath,
};

const NSIS_NOTICE_ID = "other:installer-tools-nsis";

/**
 * The whole script, as an exit code: 0 = Electron and the NSIS installer tools are fine, 1 = Electron is not installed or
 * verified (or an unexpected error came before that), 3 = Electron is verified and only the NSIS tools failed (an exception
 * inside the tools part gives 3 too). `--installer-tools` runs the tools only (0 or 3). The failed tools are recorded as
 * a required notice of setup stage 1 (cleared again once they are fetched, cached or not wanted) so the closing table of
 * setup and Doctor name them. The signtool step runs whenever Electron is ok.
 */
async function runEnsure({
  argv = process.argv.slice(2),
  platform = process.platform,
  notices = require("./setup-notices.cjs"),
  signing = null,
  ensureElectron: electronStep = ensureElectron,
  ensureInstallerTools: toolsStep = ensureInstallerTools,
} = {}) {
  const toolsOnly = argv.includes("--installer-tools");
  if (!toolsOnly) {
    let electronOk = false;
    try {
      electronOk = Boolean(await electronStep());
    } catch (error) {
      printError(`[FRIDAY] error    ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!electronOk) return 1;
  }
  let toolsOk = false;
  try {
    toolsOk = Boolean(await toolsStep());
  } catch (error) {
    printError(
      `[FRIDAY] error    installer tools: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    if (toolsOk) notices.clearNotice(NSIS_NOTICE_ID);
    else
      notices.recordNotice(
        {
          id: NSIS_NOTICE_ID,
          kind: "other",
          label: "Installer tools (NSIS)",
          reason: "the NSIS installer tools could not be fetched; Electron is verified",
          stage: 1,
          state: "failed",
          required: true,
          repair: "npm run setup:electron",
        },
        { print: false },
      );
  } catch {
    /* the record is a convenience: the exit code still says what happened */
  }
  if (!toolsOk)
    printError(
      "[FRIDAY] error    Electron is installed; the NSIS installer tools are the step that failed.",
    );
  if (!toolsOnly && platform === "win32") {
    // The Windows SDK signtool is kept at the newest version only when a signing certificate is configured.
    try {
      const sign = signing || require("./ensure-signtool.cjs");
      if (sign.certificateConfigured(process.env)) sign.ensureSigntool(sign.realDeps());
    } catch (error) {
      printError(`[FRIDAY] error    ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return toolsOk ? 0 : 3;
}

if (require.main === module) {
  const { leave } = require("./leave.cjs");
  withProxyFlag(process.env);
  runEnsure({ argv: process.argv.slice(2) })
    .then((code) => leave(code))
    .catch((error) => {
      printError(`[FRIDAY] error    ${error instanceof Error ? error.message : String(error)}`);
      leave(1);
    });
}
