/**
 * Official, machine-readable release feeds for the tools FRIDAY installs.
 *
 * One feed answers two questions from the vendor itself: "what is the newest
 * version?" (for the Install Manager's update check, even when winget has no
 * answer) and "where is the installer, and what is its SHA-256?" (the fallback
 * when winget is missing, broken or refused). A feed never guesses: an install
 * is offered only when the vendor published a digest for the exact file, and
 * the downloader refuses the file if the digest does not match.
 *
 * Feeds are read through the app's network stack (system proxy, Windows
 * certificates). Every feed result is cached for 30 minutes and every failure
 * reads as "no answer", never as an error that stops a scan.
 */
const { fetchCompat } = require("./net-fetch.cjs");

const TTL_MS = 30 * 60 * 1000;
const UA = { "user-agent": "FRIDAY-InstallManager", accept: "application/json, text/plain, */*" };
const cache = new Map(); // key -> { at, value }
const failures = new Map(); // key -> why the last lookup gave nothing

/**
 * The two small stores below (ETags, release feeds) are written after every network answer. A synchronous write plus
 * rename of a fresh file is scanned by the virus scanner and blocked the message loop for up to 300 ms, about eight
 * times per catalogue refresh. `flushSoon()` coalesces them: one asynchronous write (promises, same temp file and
 * rename) about 400 ms after the last change, and one synchronous flush when the process exits.
 */
const deferredStores = new Set();
let deferredExitHooked = false;
const FLUSH_SOON_MS = 400;
async function writeAtomicAsync(fsApi, file, text) {
  const nodePathLocal = require("node:path");
  const promises = fsApi.promises;
  if (!promises) {
    fsApi.mkdirSync(nodePathLocal.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fsApi.writeFileSync(tmp, text);
    fsApi.renameSync(tmp, file);
    return;
  }
  await promises.mkdir(nodePathLocal.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await promises.writeFile(tmp, text);
  await promises.rename(tmp, file);
}
/** Adds `flushSoon()` and `flushAsync()` to a store that has `flush()`, `file`, a JSON `snapshot()` and a dirty hook. */
function addDeferredFlush(store, { fsApi, snapshot, isDirty, setDirty }) {
  let timer = null;
  store.flushAsync = async () => {
    if (!isDirty() || !store.file) return false;
    setDirty(false);
    try {
      await writeAtomicAsync(fsApi, store.file, JSON.stringify(snapshot()));
      return true;
    } catch {
      setDirty(true);
      return false;
    }
  };
  store.flushSoon = () => {
    if (timer || !isDirty() || !store.file) return;
    deferredStores.add(store);
    if (!deferredExitHooked) {
      deferredExitHooked = true;
      process.once("exit", () => {
        for (const pending of deferredStores) pending.flush();
      });
    }
    timer = setTimeout(() => {
      timer = null;
      deferredStores.delete(store);
      void store.flushAsync();
    }, FLUSH_SOON_MS);
    timer.unref?.();
  };
  return store;
}

/**
 * The persisted conditional-request cache of the small release answers (GitHub releases, vendor feed pages): per URL the
 * ETag and the body that came with it, kept in `<root>/cache/vendor-etags.json`. A repeat asks with If-None-Match, a
 * 304 costs no body and the answer is served from here. An anonymous 304 from api.github.com still counts against the
 * hourly limit (only a signed-in 304 is free), so the run memo, not the ETag, is what saves GitHub quota. Bodies are
 * capped, the oldest entries drop.
 */
const ETAG_SCHEMA = 1;
const ETAG_MAX_ENTRIES = 96;
const ETAG_MAX_BODY = 256 * 1024;
function createEtagCache({ file, fs: fsApi = require("node:fs"), now = Date.now } = {}) {
  const path = require("node:path");
  let data = null;
  let dirty = false;
  const load = () => {
    if (data) return data;
    data = { schema: ETAG_SCHEMA, urls: {} };
    try {
      const parsed = JSON.parse(fsApi.readFileSync(file, "utf8"));
      if (parsed?.schema === ETAG_SCHEMA && parsed.urls && typeof parsed.urls === "object")
        data = parsed;
    } catch {
      /* none yet, or damaged: start empty */
    }
    return data;
  };
  const store = {
    file,
    get: (url) => load().urls[url] || null,
    put(url, etag, body) {
      if (!etag || typeof body !== "string" || body.length > ETAG_MAX_BODY) return;
      const urls = load().urls;
      urls[url] = { etag, body, at: now() };
      const keys = Object.keys(urls);
      if (keys.length > ETAG_MAX_ENTRIES) {
        keys
          .sort((a, b) => (urls[a].at || 0) - (urls[b].at || 0))
          .slice(0, keys.length - ETAG_MAX_ENTRIES)
          .forEach((k) => delete urls[k]);
      }
      dirty = true;
    },
    flush() {
      if (!dirty || !file) return false;
      try {
        fsApi.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fsApi.writeFileSync(tmp, JSON.stringify(load()));
        fsApi.renameSync(tmp, file);
        dirty = false;
        return true;
      } catch {
        return false;
      }
    },
  };
  return addDeferredFlush(store, {
    fsApi,
    snapshot: load,
    isDirty: () => dirty,
    setDirty: (value) => (dirty = value),
  });
}
const etagCaches = new Map();
let defaultEtags = null;
/** The one ETag cache of a data root; the readers below use it for every call that names no cache of its own. */
function etagCacheFor(root, options = {}) {
  const file = require("node:path").join(String(root), "cache", "vendor-etags.json");
  if (options.fresh) etagCaches.delete(file);
  if (!etagCaches.has(file)) etagCaches.set(file, createEtagCache({ file, fs: options.fs }));
  return etagCaches.get(file);
}
/** Make the cache of `root` the default of the release readers (the desktop app calls it once the data root is known). */
function useEtagRoot(root) {
  defaultEtags = root ? etagCacheFor(root) : null;
  return defaultEtags;
}

async function request(url, { timeout = 8000, fetchImpl = fetchCompat, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetchImpl(url, {
      headers: { ...UA, ...headers },
      signal: controller.signal,
      redirect: "follow",
    });
  } finally {
    clearTimeout(timer);
  }
}

/** The error of a refused request, with the status and the limit signals a gate needs (`githubRateLimited`). */
async function statusError(url, res) {
  const header = (name) =>
    (typeof res.headers?.get === "function" ? res.headers.get(name) : null) || null;
  const status = Number(res.status) || 0;
  const reset = Number(header("x-ratelimit-reset"));
  const remaining = header("x-ratelimit-remaining");
  const retryAfterRawMs = retryAfterMs(header("retry-after"), Infinity);
  return Object.assign(new Error(`${new URL(url).hostname} answered ${res.status}`), {
    status,
    ...(remaining !== null && Number.isFinite(Number(remaining))
      ? { rateRemaining: Number(remaining) }
      : {}),
    ...(Number.isFinite(reset) && reset > 0 ? { rateResetMs: reset * 1000 } : {}),
    retryAfterRawMs,
    ...(await rateLimitMessageOf(res, status, remaining, retryAfterRawMs)),
  });
}

/**
 * Whether a refused answer's body names a rate limit (GitHub's secondary limit can come as a bare 403 with only that
 * message). Read only for a 403 that carries no other limit signal, and only its first 2000 characters.
 */
async function rateLimitMessageOf(res, status, remaining, retryAfterRawMs) {
  if (status !== 403 || String(remaining) === "0" || retryAfterRawMs > 0) return {};
  try {
    return /rate limit/i.test(String(await res.text()).slice(0, 2000))
      ? { rateLimitMessage: true }
      : {};
  } catch {
    return {};
  }
}

/**
 * Whether a refused request is GitHub's rate limit, by GitHub's own signals (docs.github.com, rate limits for the REST
 * API), the same rule as scripts/update-root-archive.cjs `rateLimitOf`: a 429; or a 403 with x-ratelimit-remaining 0
 * (the hourly limit), a retry-after header, or a body that names a rate limit (the secondary limit). Any other 403 is a
 * refusal of this read (a private repository, SSO, a blocked address), never a limit, so it never closes the gate.
 */
function githubRateLimited(error) {
  const status = Number(error?.status);
  if (status === 429) return true;
  if (status !== 403) return false;
  return (
    error.rateRemaining === 0 ||
    Number(error.retryAfterRawMs) > 0 ||
    error.rateLimitMessage === true
  );
}

/** The body text of a GET, asked with the stored ETag; a 304 (or a fresh 200 that sent an ETag) goes through the cache. */
async function bodyText(url, options = {}) {
  const cache = options?.etagCache || defaultEtags;
  const prior = cache ? cache.get(url) : null;
  const res = await request(url, {
    ...options,
    headers: prior?.etag ? { "if-none-match": prior.etag } : {},
  });
  if (res.status === 304 && prior) return prior.body;
  if (!res.ok) throw await statusError(url, res);
  const text = await res.text();
  const etag = typeof res.headers?.get === "function" ? res.headers.get("etag") : null;
  if (cache && etag) {
    cache.put(url, etag, text);
    (cache.flushSoon || cache.flush).call(cache);
  }
  return text;
}

async function getJson(url, options) {
  if (options?.etagCache || defaultEtags) return JSON.parse(await bodyText(url, options));
  const res = await request(url, options);
  if (!res.ok) throw await statusError(url, res);
  return res.json();
}

async function getText(url, options) {
  if (options?.etagCache || defaultEtags) return bodyText(url, options);
  const res = await request(url, options);
  if (!res.ok) throw await statusError(url, res);
  return res.text();
}

const stripSha = (digest) =>
  String(digest || "")
    .replace(/^sha256:/i, "")
    .trim()
    .toLowerCase();
const isSha = (value) => /^[a-f0-9]{64}$/.test(String(value || ""));

/**
 * `hash  filename` lines (SHASUMS256.txt, *.sha256) -> hash of one file. A digest file that
 * belongs to a single download (rustup-init.exe.sha256) holds the bare hash and no filename, so
 * with no filename asked for, a line that is only a hash counts too.
 */
function hashFromSums(text, filename) {
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
    if (m && (m[2] === filename || !filename)) return m[1].toLowerCase();
    const bare = /^([a-f0-9]{64})$/i.exec(line.trim());
    if (bare && !filename) return bare[1].toLowerCase();
  }
  return null;
}

/* ------------------------------------------------------------------ GitHub */

/**
 * Newest GitHub release of a repo. The API gives assets and their digests; when it is rate-limited or unreachable,
 * the public release pages answer the same question (`githubWebRelease`: the Atom feed or the /releases/latest
 * redirect names the tag, the release's asset fragment lists the files and the digests GitHub prints). Only when
 * the pages fail too is the answer the bare tag of the redirect, which names the version but no installer.
 */
async function githubRelease(repo, options = {}) {
  const gate = options.githubGate || defaultGithubGate();
  try {
    if (gate.limitedUntil())
      throw new Error("api.github.com is limited; the github.com pages answer");
    let json;
    try {
      json = await getJson(`https://api.github.com/repos/${repo}/releases/latest`, options);
    } catch (error) {
      if (githubRateLimited(error))
        gate.note({
          resetMs: error.rateResetMs,
          retryAfterMs: error.retryAfterRawMs,
          status: error.status,
        });
      throw error;
    }
    return {
      tag: String(json.tag_name || ""),
      assets: (json.assets || []).map((a) => ({
        name: a.name,
        url: a.browser_download_url,
        bytes: Number(a.size) || 0,
        sha256: stripSha(a.digest),
      })),
      viaApi: true,
    };
  } catch {
    try {
      const web = await githubWebRelease(
        { repo, allowPrerelease: false },
        { fetchImpl: options.fetchImpl, timeout: options.timeout },
      );
      return { tag: web.tag, assets: web.assets, viaApi: false };
    } catch {
      /* the pages failed too: the redirect alone still names the tag */
    }
    try {
      const res = await request(`https://github.com/${repo}/releases/latest`, options);
      const tag = decodeURIComponent(String(res.url || "").split("/tag/")[1] || "").split("?")[0];
      return tag ? { tag, assets: [], viaApi: false } : null;
    } catch {
      return null;
    }
  }
}

/**
 * A GitHub feed that falls back to cmake.org: when the answer names a version but no installer (the release files and
 * their digests could not be read), the zip and its `cmake-<version>-SHA-256.txt` list are read from
 * cmake.org/files/v<major.minor>/. The digest is the vendor's own list for that exact file; with no list, no installer.
 */
function cmakeFeed(github) {
  return async (options) => {
    const out = await github(options);
    if (!out?.version || out.url) return out;
    const minor = /^(\d+\.\d+)/.exec(out.version)?.[1];
    if (!minor) return out;
    const name = `cmake-${out.version}-windows-x86_64.zip`;
    const base = `https://cmake.org/files/v${minor}/`;
    try {
      const sha256 = hashFromSums(
        await getText(`${base}cmake-${out.version}-SHA-256.txt`, options),
        name,
      );
      if (!sha256) return out;
      return {
        ...out,
        source: "cmake.org",
        url: `${base}${name}`,
        sha256,
        bin: `${name.replace(/\.zip$/, "")}/bin/cmake.exe`,
      };
    } catch {
      return out;
    }
  };
}

/** A feed for one asset of a GitHub release. */
function githubFeed({
  repo,
  asset,
  version,
  versionFromAsset,
  kind,
  installerArgs,
  bin,
  mirrors,
  portable,
}) {
  return async (options) => {
    const release = await githubRelease(repo, options);
    if (!release?.tag) return null;
    const tagVersion = version ? version(release.tag) : release.tag.replace(/^v/, "");
    const hit = release.assets.find((a) => asset.test(a.name));
    // A tag shorter than the version the file ships (Tesseract tag 5.5.3, file 5.5.3.20260724): the version is read from
    // the file's name, and must start with the tag's own version (the resolver row reads it the same way).
    const named = hit && versionFromAsset ? versionFromAsset.exec(hit.name)?.[1] || "" : "";
    const v =
      named && (named === tagVersion || named.startsWith(`${tagVersion}.`)) ? named : tagVersion;
    const out = {
      version: v,
      source: `github.com/${repo}`,
      kind,
      ...(portable ? { portable: true } : {}),
    };
    if (hit && isSha(hit.sha256)) {
      Object.assign(out, {
        url: hit.url,
        sha256: hit.sha256,
        bytes: hit.bytes,
        ...(installerArgs ? { installerArgs } : {}),
        ...(bin ? { bin: typeof bin === "function" ? bin(hit.name, v) : bin } : {}),
        // The vendor's own site serves the same file, so the same digest checks every source.
        ...(mirrors ? { mirrors: mirrors(hit.name, v).filter(Boolean) } : {}),
      });
    }
    return out;
  };
}

/**
 * GitLab project releases (graphviz/graphviz is published there, not on GitHub). Only the newest version is
 * read: the project lists installers without digests, so an install is never offered from this feed.
 */
function gitlabVersionFeed({ project, source, kind }) {
  return async (options) => {
    const list = await getJson(
      `https://gitlab.com/api/v4/projects/${project}/releases?per_page=1`,
      options,
    );
    const tag = Array.isArray(list) ? list[0]?.tag_name : null;
    if (!tag || list[0]?.upcoming_release) return null;
    return { version: String(tag).replace(/^v/, ""), source, kind };
  };
}

/**
 * Docker Desktop publishes a Sparkle appcast; the newest <item> carries the marketing version in
 * `sparkle:shortVersionString`. Version only: no digest is published there, so no install is offered.
 */
function dockerFeed() {
  return async (options) => {
    const xml = await getText("https://desktop.docker.com/win/main/amd64/appcast.xml", options);
    const version = newestAppcastVersion(xml);
    return version ? { version, source: "desktop.docker.com", kind: "exe" } : null;
  };
}

function newestAppcastVersion(xml) {
  const found = [];
  const pattern = /sparkle:shortVersionString(?:="|>)\s*([\d.]+)/g;
  let m = pattern.exec(String(xml || ""));
  while (m) {
    found.push(m[1]);
    m = pattern.exec(String(xml || ""));
  }
  return found.sort(compareDotted).pop() || null;
}

function compareDotted(a, b) {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

/**
 * NVIDIA publishes one `redistrib_<version>.json` per CUDA release under /compute/cuda/redist/. The directory
 * page is read for the names and the highest version wins. Version only: the toolkit installer is large and
 * stays in the Install Manager.
 */
function cudaFeed() {
  return async (options) => {
    const html = await getText(
      "https://developer.download.nvidia.com/compute/cuda/redist/",
      options,
    );
    const versions = [...String(html || "").matchAll(/redistrib_(\d+\.\d+\.\d+)\.json/g)].map(
      (m) => m[1],
    );
    const newest = [...new Set(versions)].sort(compareDotted).pop();
    // nvcc reports only the release (`release 12.9`), so the feed answers in that major.minor form too; a patch
    // release (12.9.1) is not told apart from 12.9 by anything the PC can read.
    return newest
      ? {
          version: newest.split(".").slice(0, 2).join("."),
          source: "developer.download.nvidia.com",
          kind: "exe",
        }
      : null;
  };
}

/* ------------------------------------------------------------ vendor feeds */

/** nodejs.org: index.json lists releases; SHASUMS256.txt carries the digests. */
function nodeFeed({ major = null, kind }) {
  return async (options) => {
    const index = await getJson("https://nodejs.org/dist/index.json", options);
    // `major` is a number, a string, or a function read at call time (the Node line of config/toolchain-versions.json).
    const line = typeof major === "function" ? major(options) : major;
    const entry = (index || []).find(
      (e) => e.lts && (line === null || String(e.version).startsWith(`v${line}.`)),
    );
    if (!entry) return null;
    const v = entry.version;
    const file = kind === "zip" ? `node-${v}-win-x64.zip` : `node-${v}-x64.msi`;
    const out = { version: v.replace(/^v/, ""), source: "nodejs.org", kind };
    try {
      const sums = await getText(`https://nodejs.org/dist/${v}/SHASUMS256.txt`, options);
      const sha256 = hashFromSums(sums, file);
      if (sha256) {
        Object.assign(out, {
          url: `https://nodejs.org/dist/${v}/${file}`,
          mirrors: [
            `https://npmmirror.com/mirrors/node/${v}/${file}`,
            `https://mirrors.huaweicloud.com/nodejs/${v}/${file}`,
          ],
          sha256,
          ...(kind === "zip" ? { bin: `node-${v}-win-x64/node.exe` } : {}),
        });
      }
    } catch {
      /* the version is still known; an install needs the digest */
    }
    return out;
  };
}

/** go.dev/dl: the JSON feed lists every file with its SHA-256. */
async function goFeed(options) {
  const list = await getJson("https://go.dev/dl/?mode=json", options);
  const release = (list || []).find((r) => r.stable);
  if (!release) return null;
  const file = (release.files || []).find(
    (f) => f.os === "windows" && f.arch === "amd64" && f.kind === "installer",
  );
  const out = {
    version: String(release.version).replace(/^go/, ""),
    source: "go.dev",
    kind: "msi",
  };
  if (file && isSha(file.sha256)) {
    Object.assign(out, {
      url: `https://go.dev/dl/${file.filename}`,
      sha256: file.sha256.toLowerCase(),
      bytes: Number(file.size) || 0,
    });
  }
  return out;
}

/**
 * static.rust-lang.org: rustup-init has a .sha256 and the stable channel names the version.
 * The installer comes first and needs only the small digest file; the channel document is large
 * (about a megabyte) and on a slow line it can miss the short default timeout, so it gets a long
 * one and, failing that, the version is read from the compiler's own GitHub release. The install
 * must never depend on the version lookup.
 */
async function rustFeed(options) {
  const base = "https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe";
  // The digest is one small file; a slow line gets a longer wait and one more try before the
  // feed gives up, because without it no installer is offered at all.
  const digestOptions = { ...options, timeout: 20_000 };
  let digest = "";
  try {
    digest = await getText(`${base}.sha256`, digestOptions);
  } catch {
    digest = await getText(`${base}.sha256`, digestOptions);
  }
  const sha256 = hashFromSums(digest, "") || null;
  let version = null;
  try {
    const toml = await getText("https://static.rust-lang.org/dist/channel-rust-stable.toml", {
      ...options,
      timeout: 45_000,
    });
    version = /\[pkg\.rust\][\s\S]*?\nversion = "(\d+\.\d+\.\d+)/.exec(toml)?.[1] || null;
  } catch {
    /* the compiler's release below names it */
  }
  if (!version) {
    try {
      const tag = (await githubRelease("rust-lang/rust", options)).tag;
      version = /^(\d+\.\d+\.\d+)/.exec(tag)?.[1] || null;
    } catch {
      /* installed without a known newest version */
    }
  }
  if (!sha256 && !version) return null;
  const out = { version: version || "stable", source: "rust-lang.org", kind: "exe" };
  if (sha256) {
    Object.assign(out, {
      url: base,
      sha256,
      // rustup-init.exe carries no Authenticode signature; its integrity rests on this SHA-256
      // read over HTTPS from rust-lang.org. A signature that is present must still be valid.
      allowUnsigned: true,
      installerArgs: ["-y", "--default-toolchain", "stable", "--profile", "minimal"],
    });
  }
  return out;
}

/** update.code.visualstudio.com: one JSON document with the URL and SHA-256. */
async function vscodeFeed(options) {
  const info = await getJson(
    "https://update.code.visualstudio.com/api/update/win32-x64-user/stable/latest",
    options,
  );
  const version = String(info.productVersion || info.name || "");
  if (!version) return null;
  const out = { version, source: "code.visualstudio.com", kind: "exe" };
  if (info.url && isSha(info.sha256hash)) {
    Object.assign(out, {
      url: info.url,
      sha256: info.sha256hash.toLowerCase(),
      installerArgs: ["/VERYSILENT", "/NORESTART", "/MERGETASKS=!runcode"],
    });
  }
  return out;
}

/** api.adoptium.net: latest Temurin build with installer and zip checksums. */
function adoptiumFeed({ feature = 21, kind }) {
  return async (options) => {
    const list = await getJson(
      `https://api.adoptium.net/v3/assets/latest/${feature}/hotspot?architecture=x64&image_type=jdk&os=windows&vendor=eclipse`,
      options,
    );
    const entry = (list || [])[0];
    if (!entry) return null;
    const release = entry.release_name || "";
    const version = String(entry.version?.semver || "").replace(/\+.*$/, "") || release;
    const pick = kind === "zip" ? entry.binary?.package : entry.binary?.installer;
    const out = { version, source: "adoptium.net", kind };
    if (pick?.link && isSha(pick.checksum)) {
      Object.assign(out, {
        url: pick.link,
        sha256: pick.checksum.toLowerCase(),
        bytes: Number(pick.size) || 0,
        ...(kind === "zip" ? { bin: `${release}/bin/java.exe` } : {}),
      });
    }
    return out;
  };
}

/* ------------------------------------------------------------------ vendor hosts with their own release feed */

/** The newest plain `1.2.3` key of an object of releases (a pre-release key such as `1.2.3-rc1` or `master` never wins). */
function newestStableKey(keys) {
  return (
    keys
      .filter((key) => /^\d+(?:\.\d+)+$/.test(key))
      .sort(compareDotted)
      .pop() || null
  );
}

/**
 * A feed from a vendor's own host (not GitHub): `version` and the file come from the vendor's index, the SHA-256 from
 * the checksum file or index the vendor publishes beside it. No digest, no install (the version is still reported).
 */
function terraformFeed() {
  return async (options) => {
    const index = await getJson("https://releases.hashicorp.com/terraform/index.json", options);
    const version = newestStableKey(Object.keys(index?.versions || {}));
    if (!version) return null;
    const build = (index.versions[version].builds || []).find(
      (b) => b.os === "windows" && b.arch === "amd64",
    );
    const out = { version, source: "releases.hashicorp.com", kind: "zip", bin: "terraform.exe" };
    if (!build?.url) return out;
    const sums = await getText(
      `https://releases.hashicorp.com/terraform/${version}/terraform_${version}_SHA256SUMS`,
      options,
    );
    const sha256 = hashFromSums(sums, build.filename);
    return isSha(sha256) ? { ...out, url: build.url, sha256 } : out;
  };
}

/** dl.k8s.io: `stable.txt` names the release, `kubectl.exe.sha256` holds the bare digest of the one file. */
function kubectlFeed() {
  return async (options) => {
    const tag = String(await getText("https://dl.k8s.io/release/stable.txt", options)).trim();
    const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
    if (!version) return null;
    const url = `https://dl.k8s.io/release/${tag}/bin/windows/amd64/kubectl.exe`;
    const out = { version, source: "dl.k8s.io", kind: "exe", portable: true, bin: "kubectl.exe" };
    const sha256 = hashFromSums(await getText(`${url}.sha256`, options), "");
    return isSha(sha256) ? { ...out, url, sha256 } : out;
  };
}

/** get.helm.sh: `helm-latest-version` names the release, the zip has a `.sha256sum` file beside it. */
function helmFeed() {
  return async (options) => {
    const tag = String(await getText("https://get.helm.sh/helm-latest-version", options)).trim();
    const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
    if (!version) return null;
    const file = `helm-${tag}-windows-amd64.zip`;
    const url = `https://get.helm.sh/${file}`;
    const out = { version, source: "get.helm.sh", kind: "zip", bin: "windows-amd64/helm.exe" };
    const sha256 = hashFromSums(await getText(`${url}.sha256sum`, options), file);
    return isSha(sha256) ? { ...out, url, sha256 } : out;
  };
}

/** ziglang.org/download/index.json: each release lists `x86_64-windows` with its tarball address, size and shasum. */
function zigFeed() {
  return async (options) => {
    const index = await getJson("https://ziglang.org/download/index.json", options);
    const version = newestStableKey(Object.keys(index || {}));
    if (!version) return null;
    const entry = index[version]?.["x86_64-windows"];
    const out = { version, source: "ziglang.org", kind: "zip" };
    if (!entry?.tarball || !isSha(String(entry.shasum || "").toLowerCase())) return out;
    const name = String(entry.tarball)
      .split("/")
      .pop()
      .replace(/\.zip$/, "");
    return {
      ...out,
      url: entry.tarball,
      sha256: entry.shasum.toLowerCase(),
      bytes: Number(entry.size) || 0,
      bin: `${name}/zig.exe`,
    };
  };
}

/** julialang-s3 versions.json: stable releases with their Windows installer (an Inno Setup program), address and sha256. */
function juliaFeed() {
  return async (options) => {
    const index = await getJson("https://julialang-s3.julialang.org/bin/versions.json", options);
    const stable = Object.keys(index || {}).filter((v) => index[v]?.stable === true);
    const version = newestStableKey(stable);
    if (!version) return null;
    const file = (index[version].files || []).find(
      (f) => f.triplet === "x86_64-w64-mingw32" && f.kind === "installer" && f.extension === "exe",
    );
    const out = { version, source: "julialang.org", kind: "exe" };
    if (!file?.url || !isSha(String(file.sha256 || ""))) return out;
    return {
      ...out,
      url: file.url,
      sha256: file.sha256.toLowerCase(),
      bytes: Number(file.size) || 0,
      // The switches winget passes for this Inno Setup installer (manifest Julialang.Julia, scope user: no UAC).
      installerArgs: [
        "/VERYSILENT",
        "/SUPPRESSMSGBOXES",
        "/NORESTART",
        "/SP-",
        "/MERGETASKS=addtopath",
      ],
    };
  };
}

const gitVersion = (tag) => tag.replace(/^v/, "");

/**
 * The official Tesseract installer (tesseract-ocr/tesseract nsis/tesseract.nsi) downloads extra tessdata_fast languages into
 * its OWN tessdata folder with `/LANGUAGES=<list>`, with and without `/S`. Hindi goes there whenever the installer runs, so
 * every program on the PC (the console, pytesseract, PyMuPDF, FRIDAY's OCR) lists hin without TESSDATA_PREFIX. The same
 * switch is passed by setup (scripts/setup-windows.ps1, $script:TesseractLanguagesArg) and by the Install Manager.
 */
const TESSERACT_LANGUAGES = Object.freeze(["hin"]);
const TESSERACT_INSTALLER_ARGS = Object.freeze([
  "/S",
  `/LANGUAGES=${TESSERACT_LANGUAGES.join(",")}`,
]);

/** Feeds by Install Manager tool id. */
const FEEDS = {
  "Node.js LTS": nodeFeed({ kind: "msi" }),
  "FRIDAY Node": nodeFeed({
    major: (options) =>
      toolSourceTokens({ tokens: options?.tokens, versions: options?.versions }).nodeLine,
    kind: "zip",
  }),
  Go: goFeed,
  Rust: rustFeed,
  "Visual Studio Code": vscodeFeed,
  "OpenJDK (Temurin)": adoptiumFeed({ kind: "msi" }),
  "Temurin JDK zip": adoptiumFeed({ kind: "zip" }),
  Git: githubFeed({
    repo: "git-for-windows/git",
    asset: /^Git-[\d.]+-64-bit\.exe$/,
    version: gitVersion,
    kind: "exe",
    installerArgs: ["/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES"],
  }),
  MinGit: githubFeed({
    repo: "git-for-windows/git",
    asset: /^MinGit-[\d.]+-64-bit\.zip$/,
    version: gitVersion,
    kind: "zip",
    bin: "cmd/git.exe",
  }),
  "7-Zip": githubFeed({
    repo: "ip7z/7zip",
    asset: /^7z\d+-x64\.exe$/,
    kind: "exe",
    installerArgs: ["/S"],
  }),
  Pandoc: githubFeed({
    repo: "jgm/pandoc",
    asset: /^pandoc-[\d.]+-windows-x86_64\.msi$/,
    kind: "msi",
  }),
  "Tesseract OCR": githubFeed({
    repo: "tesseract-ocr/tesseract",
    asset: /^tesseract-ocr-w64-setup-[\d.]+\.exe$/,
    versionFromAsset: /^tesseract-ocr-w64-setup-(\d+(?:\.\d+)+)\.exe$/,
    kind: "exe",
    installerArgs: TESSERACT_INSTALLER_ARGS,
  }),
  Graphviz: gitlabVersionFeed({
    project: "4207231",
    source: "gitlab.com/graphviz/graphviz",
    kind: "exe",
  }),
  "Docker Desktop": dockerFeed(),
  "CUDA Toolkit": cudaFeed(),
  "LLVM / Clang": githubFeed({
    repo: "llvm/llvm-project",
    asset: /^LLVM-[\d.]+-win64\.exe$/,
    version: (tag) => tag.replace(/^llvmorg-/, ""),
    kind: "exe",
    installerArgs: ["/S"],
  }),
  aria2: githubFeed({
    repo: "aria2/aria2",
    asset: /^aria2-[\d.]+-win-64bit-build\d+\.zip$/,
    version: (tag) => tag.replace(/^release-/, ""),
    kind: "zip",
    bin: (name) => `${name.replace(/\.zip$/, "")}/aria2c.exe`,
  }),
  // Rows that winget lags behind (the newest is read from the project's release, never from winget). Asset names are
  // the ones the winget-pkgs manifests of the same release list; each digest is the vendor's own (GitHub's API digest or the
  // vendor host's checksum file). A bare program (`portable`) is placed under the FRIDAY folder, never run.
  Bun: githubFeed({
    repo: "oven-sh/bun",
    asset: /^bun-windows-x64\.zip$/,
    version: (tag) => tag.replace(/^bun-v/, ""),
    kind: "zip",
    bin: "bun-windows-x64/bun.exe",
  }),
  Deno: githubFeed({
    repo: "denoland/deno",
    asset: /^deno-x86_64-pc-windows-msvc\.zip$/,
    version: gitVersion,
    kind: "zip",
    bin: "deno.exe",
  }),
  "jq (JSON)": githubFeed({
    repo: "jqlang/jq",
    asset: /^jq-windows-amd64\.exe$/,
    version: (tag) => tag.replace(/^jq-/, ""),
    kind: "exe",
    portable: true,
    bin: "jq.exe",
  }),
  "yq (YAML)": githubFeed({
    repo: "mikefarah/yq",
    asset: /^yq_windows_amd64\.exe$/,
    version: gitVersion,
    kind: "exe",
    portable: true,
    bin: "yq.exe",
  }),
  Zig: zigFeed(),
  Julia: juliaFeed(),
  Terraform: terraformFeed(),
  kubectl: kubectlFeed(),
  Helm: helmFeed(),
  KoboldCpp: githubFeed({
    repo: "LostRuins/koboldcpp",
    asset: /^koboldcpp\.exe$/,
    version: (tag) => tag.replace(/^v/, ""),
    kind: "exe",
    bin: "koboldcpp.exe",
  }),
  // Portable zip feeds for the command-line tools an agent leans on. They are the
  // fallback when winget is missing or fails; the unpacked folder joins PATH.
  ripgrep: githubFeed({
    repo: "BurntSushi/ripgrep",
    asset: /^ripgrep-[\d.]+-x86_64-pc-windows-msvc\.zip$/,
    kind: "zip",
    bin: (name) => `${name.replace(/\.zip$/, "")}/rg.exe`,
  }),
  "uv (Python)": githubFeed({
    repo: "astral-sh/uv",
    asset: /^uv-x86_64-pc-windows-msvc\.zip$/,
    kind: "zip",
    bin: "uv.exe",
  }),
  // The GitHub release (API, then its public pages) first; Kitware's own site holds the same zip and a SHA-256 list for
  // it, so with GitHub out of reach the installer still comes from cmake.org (Kitware's download page links there).
  CMake: cmakeFeed(
    githubFeed({
      repo: "Kitware/CMake",
      asset: /^cmake-[\d.]+-windows-x86_64\.zip$/,
      kind: "zip",
      bin: (name) => `${name.replace(/\.zip$/, "")}/bin/cmake.exe`,
      // cmake.org/files/v4.5/ holds every release file.
      mirrors: (name, v) => {
        const minor = /^(\d+\.\d+)/.exec(v);
        return minor ? [`https://cmake.org/files/v${minor[1]}/${name}`] : [];
      },
    }),
  ),
  Ninja: githubFeed({
    repo: "ninja-build/ninja",
    asset: /^ninja-win\.zip$/,
    kind: "zip",
    bin: "ninja.exe",
  }),
  // sharkdp's fd and bat: winget lags the GitHub release by days, so the release zip (GitHub publishes its
  // SHA-256) is the road that keeps them on the newest version. Asset names checked on the release pages 2026-12-06.
  fd: githubFeed({
    repo: "sharkdp/fd",
    asset: /^fd-v[\d.]+-x86_64-pc-windows-msvc\.zip$/,
    kind: "zip",
    bin: (name) => `${name.replace(/\.zip$/, "")}/fd.exe`,
  }),
  bat: githubFeed({
    repo: "sharkdp/bat",
    asset: /^bat-v[\d.]+-x86_64-pc-windows-msvc\.zip$/,
    kind: "zip",
    bin: (name) => `${name.replace(/\.zip$/, "")}/bat.exe`,
  }),
  // The machine-wide GitHub CLI (winget cli.cli) is the same release as the portable one, as the MSI.
  "GitHub CLI": githubFeed({
    repo: "cli/cli",
    asset: /^gh_[\d.]+_windows_amd64\.msi$/,
    kind: "msi",
  }),
  "FRIDAY GitHub CLI": githubFeed({
    repo: "cli/cli",
    asset: /^gh_[\d.]+_windows_amd64\.zip$/,
    kind: "zip",
    bin: "bin/gh.exe",
  }),
};

const hasFeed = (toolId) => Boolean(FEEDS[toolId]);
const feedIds = () => Object.keys(FEEDS);

/**
 * Resolve one tool's feed. Returns null when there is none or it did not answer.
 * `install` is set only when the vendor gave a digest for the installer.
 */
async function resolveFeed(toolId, options = {}) {
  const feed = FEEDS[toolId];
  if (!feed) return null;
  const now = options.now ? options.now() : Date.now();
  const hit = cache.get(toolId);
  if (hit && now - hit.at < TTL_MS && !options.force) return hit.value;
  let value = null;
  try {
    const result = await feed(options);
    if (result?.version) {
      const { url, sha256, ...rest } = result;
      value = { ...rest, version: result.version, install: url && sha256 ? { url, sha256 } : null };
    }
  } catch (err) {
    value = null;
    failures.set(toolId, String(err?.message || err));
  }
  if (value) {
    failures.delete(toolId);
    cache.set(toolId, { at: now, value });
  } else if (!failures.has(toolId)) failures.set(toolId, "the vendor feed gave no answer");
  return value;
}

/** Why the last lookup for a tool returned nothing, so an install can say it instead of going quiet. */
const feedFailure = (toolId) => failures.get(toolId) || "";

const clearFeedCache = () => cache.clear();

/* ------------------------------------------------------------------ winget */

/**
 * `winget upgrade` prints a table of installed packages that have a newer
 * version: Name, Id, Version, Available, Source. The columns are fixed-width, so
 * their start positions come from the header line. Returns Id -> available.
 */
function parseWingetUpgrade(text) {
  // A progress spinner is drawn with carriage returns: only the text after the last one is the line.
  const lines = String(text || "")
    .split(/\n/)
    .map((l) => l.replace(/\r+$/, ""))
    .map((l) => l.slice(l.lastIndexOf("\r") + 1));
  const out = {};
  // Every table winget prints (the upgrades, then "require explicit targeting") is found by its dashed separator,
  // which no display language changes; its columns come from the header line's word positions, not from its words.
  for (let at = 0; at < lines.length; at++) {
    if (!/^-{10,}\s*$/.test(lines[at] || "")) continue;
    let headerAt = at - 1;
    while (headerAt >= 0 && !String(lines[headerAt]).trim()) headerAt -= 1;
    if (headerAt < 0) continue;
    const col = wingetColumns(lines[headerAt]);
    if (!col) continue;
    for (const line of lines.slice(at + 1)) {
      if (!line.trim() || /^-{10,}\s*$/.test(line.trim())) break;
      if (/upgrades? available|^\d+ package/i.test(line)) break;
      const cells = cellsOf(line);
      const id = sliceCells(cells, col.id, col.version);
      const available = sliceCells(cells, col.available, col.source);
      if (id && available && /^\S+$/.test(id) && /^\S+$/.test(available) && /\d/.test(available))
        out[id] = available;
    }
  }
  return out;
}

/** Terminal cells of one character: an East Asian wide character takes two (winget pads its columns by cells). Pure. */
function cellWidthOf(ch) {
  const c = ch.codePointAt(0) || 0;
  return c >= 0x1100 &&
    (c <= 0x115f ||
      (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe4f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x20000 && c <= 0x3fffd))
    ? 2
    : 1;
}

/** A line as terminal cells: the second cell of a wide character is `null`. Pure. */
function cellsOf(line) {
  const cells = [];
  for (const ch of Array.from(String(line || ""))) {
    cells.push(ch);
    if (cellWidthOf(ch) === 2) cells.push(null);
  }
  return cells;
}

function sliceCells(cells, from, to) {
  return cells
    .slice(from, to === undefined || to <= from ? undefined : to)
    .filter((c) => c !== null)
    .join("")
    .trim();
}

/**
 * The cell where each column of a winget table starts, from its header: `{ id, version, available, source }`.
 * The upgrade table is Name, Id, Version, Available[, Source] in every display language (German "Name ID Version
 * Verfügbar Quelle"), so the 2nd to 5th words are the columns. A header of another shape is read by the English names
 * as before; anything else is not a table this reader knows (null). Pure.
 */
function wingetColumns(header) {
  const cells = cellsOf(header);
  const starts = [];
  const words = [];
  for (let i = 0; i < cells.length; i++) {
    const here = cells[i];
    if (here === null || !String(here).trim()) continue;
    const before = i === 0 ? " " : cells[i - 1];
    if (before !== null && !String(before).trim()) {
      starts.push(i);
      words.push("");
    }
    words[words.length - 1] += here;
  }
  if (starts.length === 4 || starts.length === 5) {
    return {
      id: starts[1],
      version: starts[2],
      available: starts[3],
      source: starts[4],
    };
  }
  const named = (word) => {
    const at = words.findIndex((w) => w === word);
    return at < 0 ? undefined : starts[at];
  };
  const id = named("Id");
  const available = named("Available");
  if (id === undefined || available === undefined) return null;
  return { id, version: named("Version"), available, source: named("Source") };
}

/**
 * The value winget's table holds for a package id. A narrow console shortens a long Id with "…"
 * (Microsoft.VisualStudio.2022.Build…): such a cell answers for the id it is the start of (the longest such cell).
 * `known` lists the other package ids the caller knows: a shortened cell that is also the start of one of them
 * (Microsoft.DotNet.DesktopRu… for runtime 8 and 9) could be either package, so it answers for neither. Pure.
 */
function wingetTableValue(table, id, known = []) {
  const want = String(id || "");
  if (!want || !table || typeof table !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(table, want)) return table[want];
  let best = null;
  for (const key of Object.keys(table)) {
    if (!/(…|\.\.\.)$/.test(key)) continue;
    const stem = key.replace(/(…|\.\.\.)$/, "");
    if (
      /^[^.\s]+\.[^.\s]/.test(stem) &&
      want.startsWith(stem) &&
      !(Array.isArray(known) ? known : []).some(
        (other) => other && other !== want && String(other).startsWith(stem),
      ) &&
      (!best || stem.length > best.stem.length)
    )
      best = { stem, key };
  }
  return best ? table[best.key] : undefined;
}

/* ------------------------------------------------- ordered source chains */
/**
 * One row, several official places to ask. A chain is an ordered list of source specs; each is tried with its own
 * short timeout and the first that answers wins, so a rate limit, an outage or a slow host never blocks the catalogue.
 *
 *   github-api    api.github.com releases/latest      version, assets and their `digest`
 *   github-list   api.github.com releases?per_page=15  newest tag matching `tagPattern` whose `assetPattern` file has a
 *                 digest (a release whose file has none is skipped); for repos whose "latest" is not the build tag
 *   github-atom   github.com releases.atom            version only (no API quota, no digest); `tagPattern` filters
 *                 the entries and `requireDigest` makes the answer usable only with the pinned digest of that tag
 *   pypi-json     pypi.org/pypi/<pkg>/json            newest release with a wheel for the platform, sha256 per file
 *   pypi-simple   pypi.org/simple/<pkg>/ (PEP 691)    the same answer from the index itself
 *   pypi-index-json  `url` of an allow-listed PEP 691 JSON index (the CUDA 12 ONNX Runtime feed)   the newest FINAL
 *                 wheel for the platform and Python tag, with the index's own sha256 and size
 *   npm, npm-mirror   registry.npmjs.org, registry.npmmirror.com
 *   hf-api        huggingface.co/api/models/<repo>    the revision and the LFS sha256 of each file
 *   feed          a vendor feed above (nodejs.org, go.dev, ...)
 *   pinned        the catalogue's own pin; used last, after the cached answer
 *
 * A source that sent an ETag or Last-Modified is asked again with If-None-Match / If-Modified-Since, so a 304 costs
 * no body (an anonymous 304 from api.github.com still counts against its hourly limit). Answers live in a small JSON file in the data root; with every source down the last
 * answer is served marked `stale`, never an empty row. Nothing here owns a timer: the daily pass is planned by
 * `planFeedRefresh` and started by the refresh scheduler that already runs.
 */
const nodeFs = require("node:fs");
const nodePath = require("node:path");
const nodeCrypto = require("node:crypto");

const DAY_MS = 24 * 60 * 60 * 1000;
const FEED_FRESH_MS = DAY_MS;
const MANUAL_MIN_MS = 60 * 1000;
// DNS, the TLS handshake and a cold CDN each take seconds on a slow first request; 6 s read a good line as unreachable.
const SOURCE_TIMEOUT_MS = 25_000;
const STORE_SCHEMA = 1;
/** The largest vendor page a reader accepts. A version page is a few kilobytes; anything near this is not one. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/**
 * `text` on one line, at most `max` characters, cut at a word boundary with "..." (never in the middle of a word).
 * Text that fits comes back as it is.
 */
function clipWords(text, max = 160) {
  const line = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (line.length <= max) return line;
  const room = Math.max(1, max - 3);
  const cut = line.slice(0, room + 1);
  const space = cut.lastIndexOf(" ");
  const head = space > room / 2 ? cut.slice(0, space) : line.slice(0, room);
  return `${head.replace(/[\s,;:(\-]+$/, "")}...`;
}

/**
 * A bare "fetch failed" (undici) says nothing; its cause names the real one, so it is appended:
 * "fetch failed (ENOTFOUND: getaddrinfo ENOTFOUND github.com)". The "fetch failed" prefix stays for every reader of it.
 */
function withCause(error) {
  const message = String(error?.message || error || "failed");
  if (!/^\s*fetch failed\s*$/i.test(message)) return message;
  const word = require("./net-cause.cjs").causeWord(error);
  if (!word) return message;
  const said = String(error?.cause?.message || "").trim();
  return `fetch failed (${said && said !== word ? `${word}: ${said}` : word})`;
}
const shortError = (error) => clipWords(withCause(error), 160);

/**
 * True when no answer came back at all (DNS, connect, a timeout, a reset): the PC or the host is unreachable. A
 * certificate that is not trusted is NOT this (the host answered the handshake; the trust store is the problem), and
 * neither is an HTTP status.
 */
function isNetworkFailure(error) {
  const text = `${error?.code || ""} ${error?.cause?.code || ""} ${error?.message || error || ""} ${error?.cause?.message || ""}`;
  if (/\banswered \d{3}\b|\bHTTP \d{3}\b|sent the request on|sent a (?:page|document)/i.test(text))
    return false;
  if (require("./net-cause.cjs").classifyNetworkError(error).kind === "cert") return false;
  return /fetch failed|timed out|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR|socket|network|offline|unreachable|aborted/i.test(
    text,
  );
}

/** Numeric dotted compare; a pre-release (1.0.0rc1, 2.0a3, 1.0.dev4) is older than its release. */
function compareVersions(a, b) {
  const parse = (v) => {
    const m = /^v?(\d+(?:\.\d+)*)(.*)$/.exec(String(v ?? "").trim());
    if (!m) return { n: [], pre: false };
    return {
      n: m[1].split(".").map(Number),
      pre: /^[-._]?(a|b|c|rc|alpha|beta|dev|pre)/i.test(m[2]),
    };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.n.length, y.n.length); i += 1) {
    const d = (x.n[i] || 0) - (y.n[i] || 0);
    if (d) return d;
  }
  return Number(y.pre) - Number(x.pre);
}
/**
 * Is `latest` a newer release than `have`? The one comparator of the toolkit plan, the setup ledger and the install
 * inventory: dotted numbers, a pre-release (3.0.0-rc1) older than its release, a packaging revision (3.4.13-1) the same
 * release, a vendor build tail (2.56.0.windows.4) compared by its number. Text with no number is "not newer".
 */
function isNewerVersion(latest, have) {
  const read = (value) => {
    const text = String(value ?? "")
      .trim()
      .replace(/^v/i, "")
      .replace(/^(\d+(?:\.\d+)+)-\d+$/, "$1");
    const m = /(\d+(?:\.\d+)*)(.*)$/.exec(text);
    if (!m) return null;
    return {
      numbers: m[1],
      tail: m[2]
        .split(/[^0-9]+/)
        .filter(Boolean)
        .map(Number),
      pre: /^[-._]?(alpha|beta|rc|dev|pre|a|b|c)\d*(?:[-._]|$)/i.test(m[2]),
    };
  };
  const a = read(latest);
  const b = read(have);
  if (!a || !b) return false;
  const byNumber = compareVersions(a.numbers, b.numbers);
  if (byNumber) return byNumber > 0;
  if (a.pre !== b.pre) return b.pre;
  for (let i = 0; i < Math.max(a.tail.length, b.tail.length); i += 1) {
    if ((a.tail[i] || 0) !== (b.tail[i] || 0)) return (a.tail[i] || 0) > (b.tail[i] || 0);
  }
  return false;
}
const isPrerelease = (version) => /\d[-._]?(a|b|c|rc|alpha|beta|dev|pre)\d*/i.test(String(version));

/**
 * One request with a hard deadline (abort signal AND a race, for a fetch that ignores the signal) and a size cap
 * (`maxBytes`, from the length header and again on the text). `bodyless` reads status and headers only and drops the
 * body unread (a redirect probe); `method` may be HEAD for that.
 */
async function httpGet(
  url,
  {
    fetchImpl = fetchCompat,
    timeout = SOURCE_TIMEOUT_MS,
    headers = {},
    cond = null,
    method = "GET",
    bodyless = false,
    maxBytes = MAX_BODY_BYTES,
    pathPrefix = "",
    redirectHosts = [],
  } = {},
) {
  const host = new URL(url).hostname;
  const controller = new AbortController();
  let timer = null;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`${host} timed out after ${timeout} ms`));
    }, timeout);
  });
  const send = {
    ...UA,
    ...headers,
    ...(cond?.etag ? { "if-none-match": cond.etag } : {}),
    ...(cond?.lastModified ? { "if-modified-since": cond.lastModified } : {}),
  };
  try {
    return await Promise.race([
      (async () => {
        const res = await fetchImpl(url, {
          headers: send,
          signal: controller.signal,
          redirect: "follow",
          ...(method === "GET" ? {} : { method }),
        });
        const status = Number(res.status) || 0;
        const header = (name) =>
          (typeof res.headers?.get === "function" ? res.headers.get(name) : null) || null;
        const remaining = header("x-ratelimit-remaining");
        const reset = Number(header("x-ratelimit-reset"));
        const rate = {
          ...(remaining !== null && Number.isFinite(Number(remaining))
            ? { rateRemaining: Number(remaining) }
            : {}),
          ...(Number.isFinite(reset) && reset > 0 ? { rateResetMs: reset * 1000 } : {}),
        };
        const meta = {
          status,
          etag: header("etag"),
          lastModified: header("last-modified"),
          url: res.url || url,
          ...rate,
        };
        if (status === 304) return { ...meta, notModified: true, text: "" };
        if (!res.ok) {
          const retryAfterRawMs = retryAfterMs(header("retry-after"), Infinity);
          throw Object.assign(new Error(`${host} answered ${status}`), {
            status,
            retryAfterMs: retryAfterMs(header("retry-after")),
            retryAfterRawMs,
            ...rate,
            ...(await rateLimitMessageOf(res, status, remaining, retryAfterRawMs)),
          });
        }
        if (bodyless) {
          try {
            await res.body?.cancel?.();
          } catch {
            /* the body was never wanted */
          }
          // The address a redirect probe led to is the answer: it must be a place downloads may come from.
          checkFinalUrl(url, meta.url, pathPrefix, redirectHosts);
          return { ...meta, notModified: false, text: "" };
        }
        // A page the request was sent on to must still be a place downloads may come from, and for the
        // community registries the path stays inside its own project.
        checkFinalUrl(url, meta.url, pathPrefix, redirectHosts);
        if (Number(header("content-length")) > maxBytes)
          throw new Error(`${host} sent a page that is too large (over ${maxBytes} bytes)`);
        const text = await readCapped(res, maxBytes, host, () => controller.abort());
        return { ...meta, notModified: false, text };
      })(),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A `Retry-After` header (seconds or a date) as milliseconds, capped at one minute; 0 when absent or unreadable. */
function retryAfterMs(value, cap = 60_000) {
  const text = String(value ?? "").trim();
  if (!text) return 0;
  const seconds = /^\d+$/.test(text) ? Number(text) : (Date.parse(text) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(cap, Math.round(seconds * 1000)) : 0;
}

/** The body as text, counted while it streams: more than `maxBytes` aborts the request at once. */
async function readCapped(res, maxBytes, host, abort) {
  const tooLarge = () =>
    new Error(`${host} sent a page that is too large (over ${maxBytes} bytes)`);
  const reader = typeof res.body?.getReader === "function" ? res.body.getReader() : null;
  if (!reader) {
    const text = await res.text();
    if (text.length > maxBytes) throw tooLarge();
    return text;
  }
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      abort();
      try {
        await reader.cancel();
      } catch {
        /* already closed */
      }
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * A version page that the network sent on to another host is read only when that host is on the download
 * allowlist (`config/download-hosts.json`); `pathPrefix` pins the path of a registry page (Scoop) so a redirect
 * cannot swap in another project's manifest. `redirectHosts` are the official hosts a data row names itself (`hosts`):
 * the vendor's own download host a page is sent on to (windows.php.net -> downloads.php.net); any other host is refused.
 */
function checkFinalUrl(requested, finalUrl, pathPrefix = "", redirectHosts = []) {
  if (!finalUrl || finalUrl === requested) return;
  const from = new URL(requested);
  let to;
  try {
    to = new URL(finalUrl);
  } catch {
    throw new Error("the page was sent on to an address that is not a URL");
  }
  if (to.protocol !== "https:")
    throw new Error(`${from.hostname} sent the request on to a non-https address`);
  const named = (Array.isArray(redirectHosts) ? redirectHosts : []).map((h) =>
    String(h).toLowerCase(),
  );
  if (to.hostname !== from.hostname && !named.includes(to.hostname.toLowerCase())) {
    try {
      require("./download-safety.cjs").assertAllowedUrl(finalUrl, []);
    } catch {
      throw new Error(
        `${from.hostname} sent the request on to ${to.hostname}, which is not an allowed host`,
      );
    }
  }
  // `pathPrefix` is one prefix or a list (a renamed repository answers on both of its names).
  const prefixes = [pathPrefix].flat().filter(Boolean);
  // A prefix matches at a path-segment boundary: `/api/models/a/b` accepts `/api/models/a/b/revision/x`, never `/api/models/a/b-evil`.
  const within = (prefix) =>
    to.pathname === prefix || to.pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
  if (prefixes.length && !prefixes.some(within))
    throw new Error(
      `${to.hostname} sent the request on to another project (${clipWords(to.pathname, 80)})`,
    );
}

const parseJson = (text, what) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} sent a document that is not JSON`);
  }
};

function stripTag(tag, strip) {
  const text = String(tag || "");
  if (strip) return text.replace(new RegExp(strip, "g"), "");
  return text.replace(/^v(?=\d)/, "");
}

function parseGithubRelease(json, strip) {
  const tag = String(json?.tag_name || "");
  if (!tag) throw new Error("the release has no tag");
  return {
    version: stripTag(tag, strip),
    tag,
    ...(json.published_at ? { publishedAt: String(json.published_at) } : {}),
    assets: (Array.isArray(json.assets) ? json.assets : []).map((a) => ({
      name: String(a.name || ""),
      url: String(a.browser_download_url || ""),
      bytes: Number(a.size) || 0,
      sha256: stripSha(a.digest),
    })),
  };
}

/**
 * A tag that names a pre-release by a word (rc, alpha, beta, preview, pre, nightly, canary, dev, snapshot), as in
 * `v2.98.0-rc1.windows.1`, `7.2.0-preview.3` or `v5.5.3-rc.1`. Narrow on purpose: a build number (`7.1.1-39`, `b13171`)
 * or a prefix (`release-1.2.3`, `jq-1.8.2`) is a real release, so this is not `isStableVersion`.
 */
const PRERELEASE_TAG =
  /(?:^|[\d._-])(?:rc|alpha|beta|preview|pre|nightly|canary|dev|snapshot)(?=$|[\d._-])/i;
const isPrereleaseTag = (tag) => PRERELEASE_TAG.test(String(tag ?? ""));

/**
 * The newest atom entry (optionally the newest whose tag matches `tagPattern`). The feed lists pre-releases too; one is
 * taken only when the source says `allowPrerelease: true`.
 */
function parseAtomTag(xml, strip, tagPattern, allowPrerelease = false) {
  const want = tagPattern ? new RegExp(tagPattern) : null;
  const tags = [
    ...String(xml || "").matchAll(/<entry>[\s\S]*?href="[^"]*\/releases\/tag\/([^"]+)"/g),
  ]
    .map((m) => decodeURIComponent(m[1]))
    .filter((tag) => !want || want.test(tag))
    .filter((tag) => allowPrerelease === true || !isPrereleaseTag(tag));
  if (!tags.length) throw new Error("the feed lists no release");
  return { version: stripTag(tags[0], strip), tag: tags[0], assets: [] };
}

/**
 * The newest release of a `releases` list whose tag fits `tagPattern` and whose `assetPattern` file carries a digest.
 * Drafts and pre-releases are never taken; a release whose matching file has no digest is skipped for an older one.
 * The answer lists every file of that release (each with its own digest or none), so the caller plans CUDA or Vulkan
 * builds from it too and refuses a zip that has no digest.
 */
function parseGithubList(json, { tagPattern, assetPattern, strip } = {}) {
  if (!Array.isArray(json)) throw new Error("the release list is not a list");
  const tagRe = tagPattern ? new RegExp(tagPattern) : null;
  const fileRe = assetPattern ? new RegExp(assetPattern, "i") : null;
  for (const rel of json) {
    const tag = String(rel?.tag_name || "");
    if (!tag || rel.draft || rel.prerelease || (tagRe && !tagRe.test(tag))) continue;
    const parsed = parseGithubRelease(rel, strip);
    const gate = parsed.assets.find((a) => a.url && (!fileRe || fileRe.test(a.name)));
    if (gate && isSha(gate.sha256)) return parsed;
  }
  throw new Error("no recent release has the build file with a published digest");
}

const wheelVersion = (filename) => {
  const parts = String(filename)
    .replace(/\.(whl|tar\.gz|zip)$/i, "")
    .split("-");
  return parts.length >= 2 ? parts[1] : "";
};

/** The newest non-pre-release version in `byVersion` ({ version: files[] }) whose files satisfy `fits`. */
function newestWithFiles(byVersion, fits) {
  const versions = Object.keys(byVersion)
    .filter((v) => !isPrerelease(v))
    .filter((v) => (byVersion[v] || []).some(fits))
    .sort((a, b) => compareVersions(b, a));
  return versions[0] || null;
}

function parsePypiJson(json, platform) {
  const releases = json?.releases && typeof json.releases === "object" ? json.releases : {};
  const fits = (f) => !f.yanked && (!platform || String(f.filename).includes(platform));
  const version = platform ? newestWithFiles(releases, fits) : String(json?.info?.version || "");
  if (!version) throw new Error(`no ${platform || "release"} file is published`);
  return {
    version,
    assets: (releases[version] || []).filter(fits).map((f) => ({
      name: f.filename,
      url: f.url,
      bytes: Number(f.size) || 0,
      sha256: stripSha(f.digests?.sha256),
    })),
  };
}

function parsePypiSimple(json, platform) {
  const files = (Array.isArray(json?.files) ? json.files : []).filter((f) => !f.yanked);
  const byVersion = {};
  for (const f of files) {
    const v = wheelVersion(f.filename);
    if (v) (byVersion[v] ||= []).push(f);
  }
  const fits = (f) => !platform || String(f.filename).includes(platform);
  const version = newestWithFiles(byVersion, fits);
  if (!version) throw new Error(`no ${platform || "release"} file is published`);
  return {
    version,
    assets: byVersion[version].filter(fits).map((f) => ({
      name: f.filename,
      url: f.url,
      bytes: Number(f.size) || 0,
      sha256: stripSha(f.hashes?.sha256),
    })),
  };
}

function parseHfModel(json, repo) {
  const sha = String(json?.sha || "");
  if (!sha) throw new Error("the model page has no revision");
  return {
    version: sha,
    revision: sha,
    assets: (Array.isArray(json.siblings) ? json.siblings : []).map((s) => ({
      name: String(s.rfilename || ""),
      url: `https://huggingface.co/${repo}/resolve/${sha}/${s.rfilename}`,
      bytes: Number(s.lfs?.size ?? s.size) || 0,
      sha256: stripSha(s.lfs?.sha256),
    })),
  };
}

const pepName = (pkg) =>
  String(pkg)
    .toLowerCase()
    .replace(/[-_.]+/g, "-");

/* ------------------------------------------- data-driven readers (config/tool-sources) */

/**
 * A version string a reader may hand on: 1 to 64 characters of letters, digits and `. _ + -`, starting with a digit
 * (an optional `v` is removed) or with one to four letters and digits (`b12619`). A page, a word such as "latest",
 * or anything with a space, a slash or markup is not a version. `strip` is a regex removed first.
 */
/** A release tag as it goes into an address: letters, digits and `. _ + -` only. */
const TAG_TEXT = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

function sanitizeVersion(raw, strip) {
  if (raw === null || raw === undefined || typeof raw === "object")
    throw new Error("the source gave no version");
  let text = String(raw).trim();
  if (strip) text = text.replace(new RegExp(strip, "g"), "").trim();
  else text = text.replace(/^v(?=\d)/, "");
  if (!/^(?:\d[0-9A-Za-z._+-]{0,63}|[A-Za-z]{1,4}\d[0-9A-Za-z._+-]{0,59})$/.test(text))
    throw new Error(`"${text.slice(0, 30)}" is not a version number`);
  return text;
}

/** An https URL without credentials; anything else is refused before a request is made. */
function httpsUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error("the source URL is not a URL");
  }
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("the source URL must be a plain https address");
  return url.href;
}

const versionOnly = (version) => ({ version, assets: [] });
const hostOf = (url) => new URL(url).hostname;

/** `$.a.b[0].c`, `[0].version`, `$['a-b']`, or one filter `$[?(@.cycle=='3.14')].latest` (the key may be quoted: `@['cycle']`), as a list of steps. */
function jsonPathSteps(path) {
  const src = String(path ?? "").trim();
  if (!src) throw new Error("the json path is empty");
  let i = src.startsWith("$") ? 1 : 0;
  const steps = [];
  while (i < src.length) {
    const rest = src.slice(i);
    let m;
    if ((m = /^\.([A-Za-z0-9_-]+)/.exec(rest))) steps.push({ key: m[1] });
    else if ((m = /^\[(\d+)\]/.exec(rest))) steps.push({ index: Number(m[1]) });
    else if ((m = /^\[(['"])([^'"\]]+)\1\]/.exec(rest))) steps.push({ key: m[2] });
    else if (
      (m =
        /^\[\?\(@(?:\.([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,3})|\[(['"])([A-Za-z0-9_-]+)\2\])\s*==\s*(['"])([^'"]*)\4\)\]/.exec(
          rest,
        ))
    )
      steps.push({ filterKey: m[1] ?? m[3], filterValue: m[5] });
    else throw new Error(`the json path "${src.slice(0, 60)}" is not understood at position ${i}`);
    i += m[0].length;
    if (steps.length > 16) throw new Error("the json path is too long");
  }
  return steps;
}

const ownKey = (obj, key) =>
  key !== "__proto__" && obj !== null && typeof obj === "object" && Object.hasOwn(obj, key);

/** The one scalar a json path leads to, as text. A path that finds nothing, or finds a list or object, is an error. */
function queryJsonPath(doc, path) {
  let node = doc;
  for (const step of jsonPathSteps(path)) {
    if ("index" in step) {
      node = Array.isArray(node) ? node[step.index] : undefined;
    } else if ("filterKey" in step) {
      // `@.sdk.version` walks own keys only, a step at a time.
      const at = (e) => {
        let v = e;
        for (const k of String(step.filterKey).split(".")) v = ownKey(v, k) ? v[k] : undefined;
        return v;
      };
      node = Array.isArray(node)
        ? node.find((e) => {
            const v = at(e);
            return (
              v !== undefined &&
              v !== null &&
              typeof v !== "object" &&
              String(v) === step.filterValue
            );
          })
        : undefined;
    } else {
      node = ownKey(node, step.key) ? node[step.key] : undefined;
    }
    if (node === undefined || node === null)
      throw new Error(`the json path "${path}" found nothing`);
  }
  if (typeof node === "object")
    throw new Error(`the json path "${path}" leads to a list, not a version`);
  return node;
}

/** The most text a version pattern is run over; a version page is far smaller. */
const REGEX_TEXT_CAP = 512 * 1024;

/** A pattern that opens with `[\s\S]*`, `[^]*` or `.*` rescans the page from every start: quadratic, so refused. */
function assertLinearStart(text) {
  if (/^(?:\^)?(?:\[\\s\\S\]|\[\^\]|\.)[*+]/.test(text))
    throw new Error(
      "the pattern starts with an open-ended wildcard (it would scan the page quadratically)",
    );
}

/** The pattern of a text-line source: valid, not too long, no open-ended start. Never silently shortened. */
function textLineRegex(pattern) {
  const text = String(pattern ?? "");
  if (!text || text.length > 400) throw new Error("the pattern is empty or too long");
  assertLinearStart(text);
  try {
    return new RegExp(text);
  } catch {
    throw new Error(`the pattern "${text.slice(0, 40)}" is not a valid regular expression`);
  }
}

/** A regex with exactly one capture group (the version). Flags are limited to i, m, s, u and g. */
function oneGroupRegex(pattern, flags = "", forceGlobal = false) {
  const text = String(pattern ?? "");
  if (!text || text.length > 400) throw new Error("the pattern is empty or too long");
  assertLinearStart(text);
  if (!/^[gimsu]*$/.test(String(flags))) throw new Error("the pattern flags are not allowed");
  let probe;
  try {
    probe = new RegExp(`${text}|`, "");
  } catch {
    throw new Error(`the pattern "${text.slice(0, 40)}" is not a valid regular expression`);
  }
  if (probe.exec("").length !== 2)
    throw new Error(`the pattern "${text.slice(0, 40)}" must have exactly one capture group`);
  const all = new Set(String(flags));
  if (forceGlobal) all.add("g");
  return new RegExp(text, [...all].join(""));
}

/** The newest version of `matches` (first by default); text with no match is an error. */
function pickMatch(text, re, pick, strip) {
  const found = [];
  if (re.global) for (const m of text.matchAll(re)) found.push(m[1]);
  else {
    const m = re.exec(text);
    if (m) found.push(m[1]);
  }
  const versions = [];
  for (const raw of found) {
    try {
      versions.push(sanitizeVersion(raw, strip));
    } catch {
      /* a match that is not a version is skipped */
    }
  }
  if (!versions.length) throw new Error("the page has no version that fits the pattern");
  return pick === "highest" ? versions.sort((a, b) => compareVersions(b, a))[0] : versions[0];
}

/** Request headers of the readers that take whatever a vendor page answers. */
const PAGE_HEADERS = { accept: "text/html, application/json, text/plain;q=0.9, */*;q=0.5" };

/**
 * `ctx` is { fetchImpl, timeout, cond }. Each of these returns the same shape as the older readers (`{ value }`, or
 * `{ notModified }`) and the value is a version with NO files and NO digest: an answer like this may say "an update is
 * available" and may never authorise an install (see `authorisesInstall`).
 */
const DATA_READERS = {
  "json-path": async (s, ctx) => {
    const url = httpsUrl(s.url);
    const got = await httpGet(url, ctx);
    if (got.notModified) return got;
    const doc = parseJson(got.text, hostOf(url));
    return { ...got, value: versionOnly(sanitizeVersion(queryJsonPath(doc, s.path), s.strip)) };
  },
  "html-regex": async (s, ctx) => {
    const url = httpsUrl(s.url);
    const re = oneGroupRegex(s.pattern, s.flags, s.pick === "highest");
    const got = await httpGet(url, { ...ctx, headers: PAGE_HEADERS });
    if (got.notModified) return got;
    return {
      ...got,
      value: versionOnly(pickMatch(got.text.slice(0, REGEX_TEXT_CAP), re, s.pick, s.strip)),
    };
  },
  "text-line": async (s, ctx) => {
    const url = httpsUrl(s.url);
    const re = s.pattern ? textLineRegex(s.pattern) : null;
    const got = await httpGet(url, { ...ctx, headers: PAGE_HEADERS });
    if (got.notModified) return got;
    const lines = got.text
      .slice(0, REGEX_TEXT_CAP)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    let raw;
    if (re) {
      for (const line of lines) {
        const m = re.exec(line);
        if (m) {
          raw = m[1] ?? m[0];
          break;
        }
      }
    } else raw = lines[Number(s.line) || 0];
    if (raw === undefined) throw new Error("the text has no line that fits");
    return { ...got, value: versionOnly(sanitizeVersion(raw, s.strip)) };
  },
  "redirect-regex": async (s, ctx) => {
    const url = httpsUrl(s.url);
    const re = oneGroupRegex(s.pattern, s.flags);
    const probe = { ...ctx, cond: null, bodyless: true };
    let got;
    try {
      got = await httpGet(url, { ...probe, method: "HEAD" });
    } catch (error) {
      if (!/answered (403|405|501)\b/.test(String(error?.message))) throw error;
      got = await httpGet(url, probe);
    }
    if (!got.url || got.url === url) throw new Error(`${hostOf(url)} did not redirect`);
    const m = re.exec(got.url);
    if (!m) throw new Error("the address it led to has no version that fits the pattern");
    return { ...got, value: versionOnly(sanitizeVersion(m[1], s.strip)) };
  },
  endoflife: async (s, ctx) => {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(String(s.product ?? "")))
      throw new Error("the endoflife product is not a plain name");
    const url = `https://endoflife.date/api/${s.product}.json`;
    const got = await httpGet(url, ctx);
    if (got.notModified) return got;
    const list = parseJson(got.text, "endoflife.date");
    if (!Array.isArray(list)) throw new Error("endoflife.date sent a document that is not a list");
    const entry =
      s.cycle !== undefined && s.cycle !== null
        ? list.find((e) => String(e?.cycle) === String(s.cycle))
        : list.find((e) => e && typeof e === "object" && e.latest);
    if (!entry?.latest)
      throw new Error(`endoflife.date has no release for ${s.cycle ?? s.product}`);
    return { ...got, value: versionOnly(sanitizeVersion(entry.latest, s.strip)) };
  },
  "scoop-manifest": async (s, ctx) => {
    const bucket = String(s.bucket || "Main");
    if (!/^[A-Za-z0-9._-]+$/.test(bucket) || !/^[A-Za-z0-9._@+-]+$/.test(String(s.name ?? "")))
      throw new Error("the scoop bucket or name is not a plain name");
    const url = `https://raw.githubusercontent.com/ScoopInstaller/${bucket}/master/bucket/${s.name}.json`;
    const got = await httpGet(url, { ...ctx, pathPrefix: "/ScoopInstaller/" });
    if (got.notModified) return got;
    const doc = parseJson(got.text, "raw.githubusercontent.com");
    return { ...got, value: versionOnly(sanitizeVersion(doc?.version, s.strip)) };
  },
};

/** Kinds that can appear twice in one row, so their stored validators are keyed by what they read. */
const storeKey = (spec) => {
  if (!DATA_READERS[spec.kind] && spec.kind !== "pypi-index-json") return spec.kind;
  const what = JSON.stringify([
    spec.url,
    spec.path,
    spec.pattern,
    spec.line,
    spec.product,
    spec.cycle,
    spec.name,
    spec.bucket,
  ]);
  return `${spec.kind}:${nodeCrypto.createHash("sha256").update(what).digest("hex").slice(0, 12)}`;
};

/** Only an answer that lists a file with a SHA-256 may start an install; a bare version may only notify. */
const authorisesInstall = (answer) =>
  Array.isArray(answer?.assets) && answer.assets.some((a) => a?.url && isSha(stripSha(a.sha256)));

/* ------------------------------------------------ resolver-grade readers (electron/pin-resolver.cjs) */

/**
 * Words that mark a version as not final: rc, alpha, beta, dev, nightly, preview, snapshot, canary, a PEP 440
 * `a1`/`b2`/`rc3`/`dev4` suffix and an SemVer `-label`. A release tag (`v2.56.1.windows.2`, `b12981`, `jq-1.8.2`,
 * `2026.11.23`) is stable.
 */
const UNSTABLE_WORD =
  /(?:^|[-._+])(?:rc|alpha|beta|dev|nightly|preview|snapshot|canary|pre|test)(?:[-._]?\d+)?(?=$|[-._+])|\d(?:a|b|c|rc|dev)\d+(?=$|[-._+])|\d(?:rc|dev|alpha|beta)(?=$|[-._+])|\d-[A-Za-z]|\d+\.\d+\.\d+-\d/i;
/** Whether a version names a final release (never a pre-release of any kind). */
const isStableVersion = (version) => {
  const text = String(version ?? "").trim();
  return text !== "" && !UNSTABLE_WORD.test(text);
};

const intRuns = (text) => (String(text ?? "").match(/\d+/g) || []).map(Number);
/** The numbers of a version up to its first pre-release marker, so `1.0.0-rc1` does not read as `1.0.0.1`. */
const leadingNumbers = (text) => {
  const m = /(\d+(?:\.\d+)*)/.exec(String(text ?? ""));
  return m ? m[1].split(".").map(Number) : [];
};
const compareNumberLists = (x, y) => {
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
};

/**
 * Compare two versions of one kind: `integer` (b12981), `semver`, `dotted` and `date` (every number of the string, a
 * trailing build such as `.windows.2` counts, a pre-release is older than its release), `commit` (equal = 0, any
 * difference = 1: a commit has no order, a different one is the newer). No kind: tags that are only `b<digits>`
 * compare as integers, everything else as dotted.
 */
function compareByKind(kind, a, b) {
  // SemVer: build metadata (`1.2.3+5`) never changes the order.
  const strip = (v) => String(v ?? "").replace(/\+.*$/, "");
  const x = kind === "commit" ? String(a ?? "") : strip(a);
  const y = kind === "commit" ? String(b ?? "") : strip(b);
  if (kind === "commit") return x === y ? 0 : 1;
  const integer =
    kind === "integer" || (!kind && /^[A-Za-z]?\d+$/.test(x) && /^[A-Za-z]?\d+$/.test(y));
  if (integer) return (intRuns(x)[0] || 0) - (intRuns(y)[0] || 0);
  const sx = isStableVersion(x);
  const sy = isStableVersion(y);
  const d = compareNumberLists(
    sx ? intRuns(x) : leadingNumbers(x),
    sy ? intRuns(y) : leadingNumbers(y),
  );
  return d || Number(sx) - Number(sy);
}

/** An answer that arrived but holds nothing the rules allow (not a network failure): the resolver does not read it as offline. */
const noMatch = (message) => Object.assign(new Error(message), { policy: true });
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;
const regexEscape = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** An asset pattern (a regex; `{tag}` and `{version}` are filled with the escaped release names), or null. */
function assetRegex(pattern, tag, version) {
  if (!pattern) return null;
  const text = String(pattern)
    .replace(/\{tag\}/g, regexEscape(tag))
    .replace(/\{version\}/g, regexEscape(version));
  return new RegExp(text, "i");
}
// Always anonymous: no token or login is read, stored or sent (the 60-an-hour limit is handled by the limit gate).
const githubHeaders = () => ({
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
});
const mapAsset = (a) => ({
  name: String(a?.name || ""),
  url: String(a?.browser_download_url || a?.url || ""),
  bytes: Number(a?.size) || 0,
  sha256: stripSha(a?.digest),
  ...(a?.state ? { state: String(a.state) } : {}),
});
const asHex40 = (value) =>
  /^[a-f0-9]{40}$/i.test(String(value ?? "")) ? String(value).toLowerCase() : "";

/**
 * The release list of a repo (30 newest, drafts dropped): the highest tag that matches `tagPattern`, is not a
 * pre-release (unless `allowPrerelease`: llama.cpp publishes every build as one), is below `cap`, and whose wanted
 * `asset` is already uploaded (a tag is not a release until the file is there). `newerMajor` names the highest
 * version a `cap` left out.
 */
const VERSION_FROM_NAME = /^\d+(?:\.\d+){1,4}$/;
function pickGithubRelease(list, s) {
  if (!Array.isArray(list)) throw new Error("the release list is not a list");
  const tagRe = s.tagPattern ? new RegExp(s.tagPattern) : null;
  const found = [];
  let newer = "";
  for (const rel of list) {
    const tag = String(rel?.tag_name || "");
    if (!tag || rel.draft === true) continue;
    if (rel.prerelease === true && !s.allowPrerelease) continue;
    if (tagRe && !tagRe.test(tag)) continue;
    let version;
    try {
      version = stripTag(tag, s.strip);
    } catch {
      continue;
    }
    if (!s.allowPrerelease && !isStableVersion(version)) continue;
    const own = `https://github.com/${s.repo}/releases/download/`.toLowerCase();
    // A file counts only when it is served from this repository's own release-download path.
    const assets = (Array.isArray(rel.assets) ? rel.assets : [])
      .map(mapAsset)
      .map((a) => (a.url.toLowerCase().startsWith(own) ? a : { ...a, url: "" }));
    const want = assetRegex(s.asset, tag, version);
    const chosen = want
      ? assets.find((a) => want.test(a.name) && a.state === "uploaded" && a.url)
      : null;
    if (want && !chosen) continue;
    // A release whose tag is shorter than the version it ships (Tesseract 5.5.3 ships 5.5.3.20260724): the version is
    // read from the chosen file's name, and must start with the tag's own version.
    if (s.versionFromAsset && chosen) {
      const named = new RegExp(String(s.versionFromAsset)).exec(chosen.name)?.[1] || "";
      if (!VERSION_FROM_NAME.test(named) || !(named === version || named.startsWith(`${version}.`)))
        continue;
      version = named;
    }
    if (s.cap && compareByKind(s.compare, version, s.cap) >= 0) {
      if (!newer || compareByKind(s.compare, version, newer) > 0) newer = version;
      continue;
    }
    found.push({ version, tag, rel, assets, chosen });
  }
  found.sort(
    (a, b) =>
      compareByKind(s.compare, b.version, a.version) ||
      compareNumberLists(intRuns(b.tag), intRuns(a.tag)),
  );
  const best = found[0];
  if (!best) throw noMatch(`no release of ${s.repo} is final and has the wanted file`);
  // The releases right below the newest, each with its own files (`fallbackReleases`, at most 10): llama.cpp's GPU zips can
  // arrive after the release does, so an installer may need the newest release that already has them.
  const keep = Math.max(0, Math.min(10, Math.floor(Number(s.fallbackReleases) || 0)));
  const older = found
    .slice(1, 1 + keep)
    .map((r) => ({ version: r.version, tag: r.tag, assets: r.assets }));
  return {
    version: best.version,
    tag: best.tag,
    ...(best.rel.published_at ? { publishedAt: String(best.rel.published_at) } : {}),
    assets: best.assets,
    asset: best.chosen || null,
    ...(older.length ? { older } : {}),
    ...(newer ? { newerMajor: newer } : {}),
    digestSource: "official",
  };
}

/** Whether a wheel file name fits the interpreter tag (`cp314`), the platform (`win_amd64`) and ABI the spec asks for. */
function wheelFits(filename, { python, platform, abi } = {}) {
  const name = String(filename || "");
  if (!name.endsWith(".whl")) return 0;
  const parts = name.slice(0, -4).split("-");
  if (parts.length < 5) return 0;
  const [py, abiTag, plat] = parts.slice(-3).map((t) => t.split("."));
  if (platform && !plat.some((p) => p === platform || p === "any")) return 0;
  if (abi && !abiTag.includes(abi) && !abiTag.includes("none")) return 0;
  if (!python) return 1;
  const minor = Number(/^cp3(\d+)$/.exec(python)?.[1]);
  if (py.includes(python)) return 3;
  const cpMinors = py
    .map((t) => /^cp3(\d+)$/.exec(t))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  if (abiTag.includes("abi3") && cpMinors.some((n) => n <= minor)) return 2;
  if (py.some((t) => /^py3\d*$/.test(t)) && abiTag.includes("none")) return 1;
  return 0;
}

/** The newest final, non-yanked version of a PyPI project that has a wheel for the wanted interpreter and platform. */
function pickPypiWheel(json, s) {
  const releases = json?.releases && typeof json.releases === "object" ? { ...json.releases } : {};
  const info = String(json?.info?.version || "");
  if (info && !releases[info] && Array.isArray(json.urls)) releases[info] = json.urls;
  const versions = Object.keys(releases)
    .filter((v) => isStableVersion(v))
    .sort((a, b) => compareByKind("semver", b, a));
  let newer = "";
  for (const version of versions) {
    if (s.cap && compareByKind("semver", version, s.cap) >= 0) {
      if (!newer) newer = version;
      continue;
    }
    const fit = (Array.isArray(releases[version]) ? releases[version] : [])
      .filter((f) => f && f.yanked !== true)
      .map((f) => ({ f, rank: wheelFits(f.filename, s) }))
      .filter((x) => x.rank > 0)
      .sort((a, b) => b.rank - a.rank);
    if (!fit.length) continue;
    const assets = fit.map(({ f }) => ({
      name: String(f.filename),
      url: String(f.url || ""),
      bytes: Number(f.size) || 0,
      sha256: stripSha(f.digests?.sha256),
      state: "uploaded",
    }));
    return {
      version,
      assets,
      asset: assets[0],
      ...(newer ? { newerMajor: newer } : {}),
      digestSource: "official",
    };
  }
  throw noMatch(`no final, non-yanked ${s.platform || ""} wheel of ${s.name || s.pkg} was found`);
}

/**
 * The address of one index file, or "" when it must not be trusted: resolved against the index address, https only, no
 * credential, no dot segment, on a host of the index's own family and inside the allowed paths of config/download-hosts.json,
 * and ending in the file's own name. A relative address resolves; a bad one is dropped, never thrown.
 */
function indexFileUrl(raw, filename, indexUrl) {
  try {
    const text = String(raw ?? "").trim();
    if (
      !text ||
      /(?:^|[/\\])(?:\.|\.\.|%2e|%2e%2e|\.%2e|%2e\.)(?:[/\\?#]|$)/i.test(text.split(/[?#]/)[0])
    )
      return "";
    const safety = require("./download-safety.cjs");
    const base = new URL(String(indexUrl));
    const family = safety.familyFor(base.hostname.toLowerCase().replace(/\.$/, ""));
    if (!family) return "";
    const target = new URL(text, base);
    // pypi.org lists its files on files.pythonhosted.org (its own official file host, a family of its own).
    const fileFamily =
      base.hostname.toLowerCase() === "pypi.org" &&
      target.hostname.toLowerCase() === "files.pythonhosted.org"
        ? safety.familyFor("files.pythonhosted.org")
        : family;
    const checked = safety.assertAllowedUrl(target.href, [], fileFamily || family);
    if (checked.hash || decodeURIComponent(checked.pathname.split("/").pop() || "") !== filename)
      return "";
    return checked.href;
  } catch {
    return "";
  }
}

/**
 * The newest FINAL wheel of one project from a PEP 691 JSON index answer (`files[]` with `hashes.sha256` and `size`): never a
 * pre-release or dev build, never a yanked file, never a file with no SHA-256 or with an untrusted address, only a wheel for
 * the platform (and the Python tag when `s.python` names one). The index must name the project and be the project's own, and
 * every file must be a wheel of that project.
 */
function pickIndexWheel(json, s) {
  const project = pepName(s.name || s.project || s.pkg);
  if (typeof json?.name !== "string" || pepName(json.name) !== project)
    throw new Error("the index did not answer for the requested project");
  const files = (Array.isArray(json?.files) ? json.files : []).filter(
    (f) =>
      f &&
      f.yanked !== true &&
      typeof f.filename === "string" &&
      /\.whl$/i.test(f.filename) &&
      pepName(f.filename.split("-")[0]) === project,
  );
  const byVersion = {};
  for (const f of files) {
    const v = wheelVersion(f.filename);
    if (!v || !isStableVersion(v)) continue;
    const digest = stripSha(f.hashes?.sha256);
    if (!isSha(digest) || !wheelFits(f.filename, s)) continue;
    const url = indexFileUrl(f.url, f.filename, s.url);
    if (!url) continue;
    (byVersion[v] ||= []).push({ f, digest, url, rank: wheelFits(f.filename, s) });
  }
  const versions = Object.keys(byVersion).sort((a, b) => compareByKind("semver", b, a));
  let newer = "";
  for (const version of versions) {
    if (s.cap && compareByKind("semver", version, s.cap) >= 0) {
      if (!newer) newer = version;
      continue;
    }
    const assets = byVersion[version]
      .sort((a, b) => b.rank - a.rank)
      .map(({ f, digest, url }) => ({
        name: String(f.filename),
        url,
        bytes: Number(f.size) || 0,
        sha256: digest,
        state: "uploaded",
      }));
    return {
      version,
      assets,
      asset: assets[0],
      ...(newer ? { newerMajor: newer } : {}),
      digestSource: "official",
    };
  }
  throw noMatch(
    `no final ${s.platform || ""} wheel of ${project} with a SHA-256 and a trusted address was found in the index`,
  );
}

/** The highest final, non-deprecated version below `cap`, compared with what the `latest` tag says (it can lag behind). */
function pickNpmVersion(json, s) {
  const versions = json?.versions && typeof json.versions === "object" ? json.versions : {};
  const tags =
    json?.["dist-tags"] && typeof json["dist-tags"] === "object" ? json["dist-tags"] : {};
  const good = (v) =>
    Object.hasOwn(versions, v) && versions[v] && !versions[v].deprecated && isStableVersion(v);
  const pool = Object.keys(versions).filter(good);
  if (tags.latest && good(tags.latest) && !pool.includes(tags.latest)) pool.push(tags.latest);
  let newer = "";
  const below = pool.filter((v) => {
    if (s.cap && compareByKind("semver", v, s.cap) >= 0) {
      if (!newer || compareByKind("semver", v, newer) > 0) newer = v;
      return false;
    }
    return true;
  });
  below.sort((a, b) => compareByKind("semver", b, a));
  const version = below[0];
  if (!version) throw noMatch(`no final version of ${s.pkg} is published`);
  const dist = versions[version]?.dist || {};
  return {
    version,
    assets: [],
    ...(dist.integrity ? { integrity: String(dist.integrity) } : {}),
    ...(newer ? { newerMajor: newer } : {}),
    digestSource: dist.integrity ? "official" : "none",
  };
}

const NODE_FILES = {
  zip: (v, os) => `node-${v}-${os}.zip`,
  "7z": (v, os) => `node-${v}-${os}.7z`,
  msi: (v) => `node-${v}-x64.msi`,
};
/** The newest final (LTS when asked) Node of one line with the wanted file, and that file's line of SHASUMS256.txt. */
async function readNodeDist(s, ctx) {
  const got = await httpGet("https://nodejs.org/dist/index.json", ctx);
  if (got.notModified) return got;
  const index = parseJson(got.text, "nodejs.org");
  if (!Array.isArray(index)) throw new Error("nodejs.org sent no version list");
  const file = String(s.file || "win-x64-zip");
  const m = /^(.+)-(zip|7z|msi)$/.exec(file);
  if (!m) throw new Error(`the Node file kind "${file.slice(0, 30)}" is not supported`);
  const line = s.line ? String(s.line) : "";
  let newer = "";
  const pool = [];
  for (const e of index) {
    const v = String(e?.version || "").replace(/^v/, "");
    if (!v || !isStableVersion(v)) continue;
    if (line && !v.startsWith(`${line}.`)) continue;
    if (s.lts && !e.lts) continue;
    if (!Array.isArray(e.files) || !e.files.includes(file)) continue;
    if (s.cap && compareByKind("semver", v, s.cap) >= 0) {
      if (!newer || compareByKind("semver", v, newer) > 0) newer = v;
      continue;
    }
    pool.push(v);
  }
  pool.sort((a, b) => compareByKind("semver", b, a));
  const version = pool[0];
  if (!version) throw noMatch("no final Node release of that line has the wanted file");
  const name = NODE_FILES[m[2]](`v${version}`, m[1]);
  const base = `https://nodejs.org/dist/v${version}`;
  const sums = await httpGet(`${base}/SHASUMS256.txt`, { ...ctx, cond: null });
  const sha = hashFromSums(sums.text, name);
  const asset = {
    name,
    url: `${base}/${name}`,
    bytes: 0,
    sha256: isSha(sha) ? sha : "",
    state: "uploaded",
  };
  return {
    ...got,
    value: {
      version,
      tag: `v${version}`,
      assets: [asset],
      asset,
      ...(newer ? { newerMajor: newer } : {}),
      digestSource: asset.sha256 ? "vendor-sums" : "none",
    },
  };
}

/** python.org's own Windows index: the first wanted minor that has a final release, its newest patch, its sha256. */
function pickPythonWindows(json, s) {
  const list = Array.isArray(json?.versions) ? json.versions : [];
  const company = String(s.company || "PythonCore").toLowerCase();
  const never = (Array.isArray(s.never) ? s.never : []).map(String);
  const prefer = (Array.isArray(s.prefer) ? s.prefer : []).map(String);
  const stable = list.filter(
    (e) =>
      String(e?.company || "").toLowerCase() === company &&
      /-64$/.test(String(e?.id || "")) &&
      /^\d+\.\d+\.\d+$/.test(String(e?.["sort-version"] || "")) &&
      String(e?.url || "") !== "",
  );
  const minorOf = (e) => String(e["sort-version"]).split(".").slice(0, 2).join(".");
  const allowed = stable.filter((e) => !never.includes(minorOf(e)));
  const order = prefer.length
    ? prefer
    : [...new Set(allowed.map(minorOf))].sort((a, b) => compareByKind("semver", b, a));
  for (const minor of order) {
    const hit = allowed
      .filter((e) => minorOf(e) === minor)
      .sort((a, b) => compareByKind("semver", b["sort-version"], a["sort-version"]))[0];
    if (!hit) continue;
    const url = String(hit.url);
    const asset = {
      name: decodeURIComponent(url.split("?")[0].split("/").pop() || ""),
      url,
      bytes: 0,
      sha256: stripSha(hit.hash?.sha256),
      state: "uploaded",
    };
    return {
      version: String(hit["sort-version"]),
      tag: String(hit["sort-version"]),
      assets: [asset],
      asset,
      digestSource: asset.sha256 ? "official" : "none",
    };
  }
  throw noMatch("python.org lists no final Windows release of the wanted minors");
}

/** A file on Hugging Face: the commit `main` points at, and that file at that commit with its LFS sha256. */
function pickHfFile(json, s) {
  const commit = asHex40(json?.sha);
  if (!commit) throw new Error("the model page has no commit");
  const file = String(s.file);
  const sib = (Array.isArray(json.siblings) ? json.siblings : []).find(
    (x) => x?.rfilename === file,
  );
  if (!sib) throw noMatch(`the repository has no file ${file.slice(0, 80)}`);
  const sha = stripSha(sib.lfs?.sha256 ?? sib.lfs?.oid);
  const asset = {
    name: file.split("/").pop(),
    url: `https://huggingface.co/${s.repo}/resolve/${commit}/${file.split("/").map(encodeURIComponent).join("/")}`,
    bytes: Number(sib.lfs?.size ?? sib.size) || 0,
    sha256: isSha(sha) ? sha : "",
    state: "uploaded",
  };
  return {
    version: commit,
    tag: commit,
    revision: commit,
    ...(!asset.sha256 && asHex40(sib.blobId) ? { gitBlob: asHex40(sib.blobId) } : {}),
    assets: [asset],
    asset,
    digestSource: asset.sha256 ? "official" : "none",
  };
}

const SAFE_PATH = /^[\w.@+-]+(?:\/[\w.@+-]+)*$/;

/* ------------------------------------------------------------------ GitHub web pages (no API quota) */

const ATOM_ACCEPT = "application/atom+xml, application/xml;q=0.9, */*;q=0.5";
/** How many release pages one web answer may read before it gives up on finding the wanted file. */
const WEB_RELEASE_PAGES = 10;
/** One asset fragment may be large: a release with hundreds of files (python-build-standalone) prints several MiB. */
const WEB_ASSET_PAGE_BYTES = 8 * 1024 * 1024;
/** Extra `?page=N` fragments read when the first one links to a next page (a release with more files than one page holds). */
const WEB_ASSET_EXTRA_PAGES = 4;
/**
 * The most release pages read below the newest one when a source asks for `fallbackReleases` (each costs one or two
 * github.com page fetches on every resolve, and the newest tags are often source-only).
 */
const WEB_FALLBACK_RELEASES = 5;

/** The `?page=N` number of the next-page link of an asset fragment for `tag`, or 0 when it has none. */
function nextAssetPage(html, repo, tag, current) {
  const want = `/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`.toLowerCase();
  let best = 0;
  for (const m of String(html || "").matchAll(
    /href="([^"]*expanded_assets\/[^"]*[?&]page=(\d+)[^"]*)"/gi,
  )) {
    let pathname;
    try {
      pathname = new URL(m[1].replace(/&amp;/g, "&"), "https://github.com").pathname;
    } catch {
      continue;
    }
    const page = Number(m[2]);
    if (pathname.toLowerCase() === want && page === current + 1) best = page;
  }
  return best;
}

/** Every release tag of a releases.atom feed, newest first. */
function atomTags(xml) {
  return [
    ...String(xml || "").matchAll(/<entry>[\s\S]*?href="[^"]*\/releases\/tag\/([^"]+)"/g),
  ].map((m) => decodeURIComponent(m[1]));
}

/**
 * The files of one release from its `releases/expanded_assets/<tag>` fragment: name, address (always this repository's
 * own release-download path) and the `sha256:` digest GitHub prints beside a file. The page prints rounded sizes, so
 * `bytes` stays 0 (a wrong size would fail a good download). Files of another repository are dropped.
 */
function parseExpandedAssets(html, repo, tag) {
  const own = `/${repo}/releases/download/`.toLowerCase();
  const out = [];
  for (const block of String(html || "")
    .split(/<li\b/i)
    .slice(1)) {
    const link = /href="([^"]*\/releases\/download\/[^"]+)"/i.exec(block);
    if (!link) continue;
    let pathname;
    try {
      pathname = new URL(link[1].replace(/&amp;/g, "&"), "https://github.com").pathname;
    } catch {
      continue;
    }
    if (!pathname.toLowerCase().startsWith(own)) continue;
    const parts = pathname.slice(own.length).split("/");
    if (parts.length !== 2 || !parts[1]) continue;
    let name;
    try {
      if (decodeURIComponent(parts[0]) !== tag) continue;
      name = decodeURIComponent(parts[1]);
    } catch {
      continue;
    }
    const digest = /sha256:([a-f0-9]{64})/i.exec(block);
    out.push({
      name,
      url: `https://github.com/${repo}/releases/download/${parts[0]}/${parts[1]}`,
      bytes: 0,
      sha256: digest ? digest[1].toLowerCase() : "",
      state: "uploaded",
    });
  }
  return out;
}

/** Sidecar digest files a release may carry next to a file, in the order they are trusted. */
function sidecarsOf(assets, name) {
  const own = [".sha256", ".sha256sum", ".sha256.txt"].map((suffix) =>
    `${name}${suffix}`.toLowerCase(),
  );
  const single = assets.filter((a) => own.includes(a.name.toLowerCase()));
  const listName = /^(?:sha-?256sums?|checksums?)(?:\..+)?$|-sha-?256\.txt$|\.sha256sums?$/i;
  const lists = assets.filter((a) => !own.includes(a.name.toLowerCase()) && listName.test(a.name));
  return { single, lists };
}

/**
 * The SHA-256 a release publishes for `asset` in a sidecar file of the same release (`<file>.sha256`, SHA256SUMS,
 * checksums.txt, `<name>-SHA-256.txt`), read through the same page fetcher. A file that holds one bare hash counts only
 * when it is named after the asset; a list must name the asset. "" when the release has none.
 */
async function releaseSidecarDigest(assets, asset, ctx) {
  const { single, lists } = sidecarsOf(assets, asset.name);
  const ask = (item) =>
    httpGet(item.url, {
      fetchImpl: ctx.fetchImpl,
      timeout: ctx.timeout,
      maxBytes: 1024 * 1024,
      headers: { accept: "text/plain, */*;q=0.5" },
    }).then((got) => got.text);
  for (const item of single) {
    try {
      const text = await ask(item);
      const hash = hashFromSums(text, asset.name) || hashFromSums(text, "");
      if (hash) return hash;
    } catch {
      /* the next sidecar */
    }
  }
  for (const item of lists.slice(0, 3)) {
    try {
      const hash = hashFromSums(await ask(item), asset.name);
      if (hash) return hash;
    } catch {
      /* the next list */
    }
  }
  return "";
}

/**
 * The newest final release of a GitHub repo read from its public pages, as `pickGithubRelease` would answer from the
 * API: the tags come from releases.atom (or, failing that, the /releases/latest redirect), a tag is taken when it fits
 * `tagPattern`, `cap` and the pre-release rule, and the files and their digests from the release's asset fragment.
 * A file with no printed digest is looked up in a sidecar of the same release; with none, it has no digest and the
 * caller's own rules decide (nothing is installed unchecked).
 */
async function githubWebRelease(s, ctx = {}) {
  if (!REPO_NAME.test(String(s.repo))) throw new Error("the repository name is not owner/name");
  const base = { fetchImpl: ctx.fetchImpl, timeout: ctx.timeout };
  let tags = [];
  let failure = null;
  try {
    const feed = await httpGet(`https://github.com/${s.repo}/releases.atom`, {
      ...base,
      headers: { accept: ATOM_ACCEPT },
    });
    tags = atomTags(feed.text);
  } catch (error) {
    failure = error;
  }
  if (!tags.length) {
    try {
      const probe = await httpGet(`https://github.com/${s.repo}/releases/latest`, {
        ...base,
        bodyless: true,
      });
      const tag = decodeURIComponent(String(probe.url || "").split("/tag/")[1] || "").split("?")[0];
      if (tag) tags = [tag];
    } catch (error) {
      failure = failure || error;
    }
  }
  if (!tags.length) throw failure || new Error("the release feed lists no release");
  const tagRe = s.tagPattern ? new RegExp(s.tagPattern) : null;
  let newer = "";
  /** The tags that fit `tagPattern`, `cap` and the pre-release rule, newest first, without those already read. */
  const fitting = (list, skip) => {
    const out = [];
    for (const tag of list) {
      if (skip.has(tag) || out.some((c) => c.tag === tag)) continue;
      if (tagRe && !tagRe.test(tag)) continue;
      let version;
      try {
        version = stripTag(tag, s.strip);
      } catch {
        continue;
      }
      if (!s.allowPrerelease && !isStableVersion(version)) continue;
      if (s.cap && compareByKind(s.compare, version, s.cap) >= 0) {
        if (!newer || compareByKind(s.compare, version, newer) > 0) newer = version;
        continue;
      }
      out.push({ tag, version });
    }
    out.sort(
      (a, b) =>
        compareByKind(s.compare, b.version, a.version) ||
        compareNumberLists(intRuns(b.tag), intRuns(a.tag)),
    );
    return out;
  };
  const tried = new Set();
  const candidates = fitting(tags, tried);
  if (!candidates.length) throw noMatch(`no release of ${s.repo} is final and fits the rules`);
  const wantsFile = Boolean(s.asset);
  let lastPage = null;
  const sourceLink = new RegExp(
    `/${String(s.repo).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/archive/refs/tags/`,
    "i",
  );
  /** The files of one tag from its asset fragment (every page of it); `error` is set when a page did not answer. */
  const readAssets = async (tag) => {
    let assets = [];
    let sourceOnly = false;
    try {
      const fragment = `https://github.com/${s.repo}/releases/expanded_assets/${encodeURIComponent(tag)}`;
      let at = 1;
      for (;;) {
        const page = await httpGet(at > 1 ? `${fragment}?page=${at}` : fragment, {
          ...base,
          headers: { accept: "text/html, */*;q=0.5" },
          maxBytes: WEB_ASSET_PAGE_BYTES,
        });
        const found = parseExpandedAssets(page.text, s.repo, tag);
        // A tag whose list holds only the source archives is a release with no files (llama.cpp's newest tags often
        // are): a plain miss, not a page cut off.
        if (at === 1 && !found.length && sourceLink.test(page.text)) sourceOnly = true;
        assets = assets.concat(found);
        const next = at <= WEB_ASSET_EXTRA_PAGES ? nextAssetPage(page.text, s.repo, tag, at) : 0;
        if (!next) break;
        at = next;
      }
    } catch (error) {
      return { assets, sourceOnly, error };
    }
    return { assets, sourceOnly, error: null };
  };
  /** `pickGithubRelease` over one tag's files: the answer, or null when the tag does not fit the rules (a policy miss). */
  const pickTag = (tag, assets) => {
    try {
      return pickGithubRelease(
        [
          {
            tag_name: tag,
            assets: assets.map((a) => ({
              name: a.name,
              browser_download_url: a.url,
              size: a.bytes,
              digest: a.sha256 ? `sha256:${a.sha256}` : null,
              state: "uploaded",
            })),
          },
        ],
        { ...s, cap: undefined, fallbackReleases: 0 },
      );
    } catch (error) {
      if (error?.policy) return null;
      throw error;
    }
  };
  /**
   * The releases right below `picked` (`fallbackReleases`, at most WEB_FALLBACK_RELEASES pages read), each with only the
   * files that carry the SHA-256 GitHub prints on the release page, as the API answer's `older` carries them: a GPU zip
   * can arrive after its release does, so an installer may need the newest release that already has it.
   */
  const olderThan = async (picked, pool) => {
    const keep = Math.max(
      0,
      Math.min(WEB_FALLBACK_RELEASES, Math.floor(Number(s.fallbackReleases) || 0)),
    );
    if (!keep) return [];
    const out = [];
    const below = fitting(pool, tried)
      .filter((c) => compareByKind(s.compare, c.version, picked.version) < 0)
      .slice(0, keep);
    for (const cand of below) {
      tried.add(cand.tag);
      const read = await readAssets(cand.tag);
      // A page that did not answer at all (a timeout, a dropped connection) ends the look-back: each further page would
      // cost the same wait, and the newest release already stands. A page that answered with an error is only a miss.
      if (read.error && !read.error.status) break;
      if (read.error || !read.assets.length) continue;
      const rel = pickTag(cand.tag, read.assets);
      if (!rel) continue;
      const assets = rel.assets.filter((a) => isSha(a.sha256));
      if (assets.length) out.push({ version: rel.version, tag: rel.tag, assets });
    }
    return out;
  };
  const tryCandidates = async (list) => {
    for (const cand of list) {
      tried.add(cand.tag);
      const { assets, sourceOnly, error } = await readAssets(cand.tag);
      if (error) {
        lastPage = error;
        if (wantsFile) continue;
      }
      if (wantsFile && !assets.length && sourceOnly) continue;
      // A fragment that lists no file at all while one is wanted is a cut-off answer, not a release without the file.
      if (wantsFile && !assets.length) {
        lastPage = Object.assign(new Error(`the file list of ${cand.tag} was empty or cut off`), {
          transient: true,
        });
        continue;
      }
      const picked = pickTag(cand.tag, assets);
      if (!picked) continue;
      if (picked.asset && !isSha(picked.asset.sha256)) {
        const hash = await releaseSidecarDigest(picked.assets, picked.asset, base).catch(() => "");
        if (hash) {
          picked.asset = { ...picked.asset, sha256: hash };
          picked.assets = picked.assets.map((a) =>
            a.name === picked.asset.name ? picked.asset : a,
          );
          picked.digestSource = "vendor-sums";
        }
      }
      return { ...picked, ...(newer ? { newerMajor: newer } : {}) };
    }
    return null;
  };
  const listed = [];
  /** The answer with the releases below it (`older`, only when one was found), read from every tag seen so far. */
  const withOlder = async (picked) => {
    const older = await olderThan(picked, [...tags, ...listed]);
    return older.length ? { ...picked, older } : picked;
  };
  const first = await tryCandidates(candidates.slice(0, WEB_RELEASE_PAGES));
  if (first) return withOlder(first);
  // The feed names only the newest tags; when none of them has the file, the real release list (two pages) names the
  // older releases that do (llama.cpp: b-tags with binaries behind a run of source-only tags).
  if (wantsFile) {
    for (const at of [1, 2]) {
      try {
        const list = await httpGet(
          `https://github.com/${s.repo}/releases${at > 1 ? `?page=${at}` : ""}`,
          { ...base, headers: { accept: "text/html, */*;q=0.5" }, maxBytes: WEB_ASSET_PAGE_BYTES },
        );
        listed.push(...releaseListTags(list.text, s.repo));
      } catch {
        break;
      }
    }
    const more = await tryCandidates(fitting(listed, tried).slice(0, WEB_RELEASE_PAGES));
    if (more) return withOlder(more);
  }
  if (lastPage) throw lastPage;
  throw noMatch(`no release of ${s.repo} is final and has the wanted file`);
}

/** The release tags a `/<repo>/releases` page links to (`href="/<repo>/releases/tag/<tag>"`), in page order. */
function releaseListTags(html, repo) {
  const want = `/${repo}/releases/tag/`.toLowerCase();
  const out = [];
  for (const m of String(html || "").matchAll(/href="([^"]+)"/gi)) {
    let pathname;
    try {
      pathname = new URL(m[1].replace(/&amp;/g, "&"), "https://github.com").pathname;
    } catch {
      continue;
    }
    if (!pathname.toLowerCase().startsWith(want)) continue;
    let tag = pathname.slice(want.length);
    try {
      tag = decodeURIComponent(tag);
    } catch {
      continue;
    }
    if (tag && TAG_TEXT.test(tag) && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** Readable text of an Atom `<content type="html">` body (release notes): entities decoded, tags dropped. */
function atomText(html) {
  const decode = (t) =>
    String(t || "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&amp;/g, "&");
  return decode(decode(html))
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<(?:br|\/p|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The entries of a releases.atom feed: tag, title, updated time and notes text, newest first. */
function atomReleaseEntries(xml) {
  const out = [];
  for (const m of String(xml || "").matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const tag = /href="[^"]*\/releases\/tag\/([^"]+)"/.exec(m[1]);
    if (!tag) continue;
    const pick = (name) => new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(m[1])?.[1] ?? "";
    out.push({
      tag: decodeURIComponent(tag[1]),
      title: atomText(pick("title")),
      updated: atomText(pick("updated")),
      notes: atomText(pick("content")),
    });
  }
  return out;
}

/**
 * The releases of a public GitHub repository read from github.com instead of the API, in the shape of the API's
 * answer (`tag_name`, `name`, `published_at`, `body`, `assets[{ name, browser_download_url, size:0, state }]`): the
 * tags from releases.atom (the newest ten), the files from each release's expanded_assets fragment. `tag` reads that
 * one release (as `/releases/tags/<tag>` does); `assetsFor` limits how many releases get their files read (the rest
 * list none). No token, no API quota. A release page that does not answer lists no files for that release; no feed at
 * all throws, so the caller can say both roads failed. Sizes stay 0 here (the page prints rounded ones).
 */
async function githubWebReleases(repo, { tag = "", assetsFor = 10, fetchImpl, timeout } = {}) {
  if (!REPO_NAME.test(String(repo))) throw new Error("the repository name is not owner/name");
  const base = { fetchImpl, timeout };
  let entries = [];
  let failure = null;
  if (!tag) {
    try {
      const feed = await httpGet(`https://github.com/${repo}/releases.atom`, {
        ...base,
        headers: { accept: ATOM_ACCEPT },
      });
      entries = atomReleaseEntries(feed.text);
    } catch (error) {
      failure = error;
    }
    if (!entries.length) throw failure || new Error("the release feed lists no release");
  } else {
    entries = [{ tag, title: tag, updated: "", notes: "" }];
  }
  const filesOf = async (entry) => {
    const fragment = `https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(entry.tag)}`;
    let assets = [];
    let at = 1;
    for (;;) {
      const page = await httpGet(at > 1 ? `${fragment}?page=${at}` : fragment, {
        ...base,
        headers: { accept: "text/html, */*;q=0.5" },
        maxBytes: WEB_ASSET_PAGE_BYTES,
      });
      assets = assets.concat(parseExpandedAssets(page.text, repo, entry.tag));
      const next = at <= WEB_ASSET_EXTRA_PAGES ? nextAssetPage(page.text, repo, entry.tag, at) : 0;
      if (!next) break;
      at = next;
    }
    return assets;
  };
  const releases = [];
  for (const [i, entry] of entries.entries()) {
    let assets = [];
    if (i < assetsFor) {
      try {
        assets = await filesOf(entry);
      } catch (error) {
        // A named release whose page cannot be read is a failure; in a list it just shows no files.
        if (tag) throw error;
      }
    }
    releases.push({
      tag_name: entry.tag,
      name: entry.title || entry.tag,
      draft: false,
      prerelease: false,
      published_at: entry.updated || null,
      body: entry.notes,
      assets: assets.map((a) => ({
        name: a.name,
        browser_download_url: a.url,
        size: a.bytes,
        // The sha256 GitHub prints beside a file on the release page, in the API's own field.
        ...(a.sha256 ? { digest: `sha256:${a.sha256}` } : {}),
        state: "uploaded",
      })),
    });
  }
  return releases;
}

/**
 * The tag GitHub's own "latest release" points at (never a pre-release or a draft), read from the
 * /releases/latest redirect: no API, no quota. "" when the repository has no release; throws when github.com
 * does not answer.
 */
async function githubWebLatestTag(repo, { fetchImpl, timeout } = {}) {
  if (!REPO_NAME.test(String(repo))) throw new Error("the repository name is not owner/name");
  let probe;
  try {
    probe = await httpGet(`https://github.com/${repo}/releases/latest`, {
      fetchImpl,
      timeout,
      bodyless: true,
    });
  } catch (error) {
    if (error?.status === 404) return "";
    throw error;
  }
  const raw = String(probe.url || "").split("/releases/tag/")[1] || "";
  try {
    return decodeURIComponent(raw.split(/[?#]/)[0]);
  } catch {
    return "";
  }
}

/** The tag names of a repository's tags.atom feed, newest first (the feed holds about ten). */
async function githubWebTags(repo, { fetchImpl, timeout } = {}) {
  if (!REPO_NAME.test(String(repo))) throw new Error("the repository name is not owner/name");
  const feed = await httpGet(`https://github.com/${repo}/tags.atom`, {
    fetchImpl,
    timeout,
    headers: { accept: ATOM_ACCEPT },
  });
  return [
    ...String(feed.text || "").matchAll(/<entry>[\s\S]*?href="[^"]*\/releases\/tag\/([^"]+)"/g),
  ].map((m) => ({ name: decodeURIComponent(m[1]) }));
}

/**
 * The newest commit of a branch (or of the default branch when `branch` is empty) as the API's
 * /commits/<branch> would answer, read from commits/<branch>.atom: sha, first message line, author, date and the
 * branch the feed belongs to. Throws with `status` 404 when the feed does not exist (a private or wrong repository).
 */
async function githubWebCommitInfo(repo, branch = "", { fetchImpl, timeout } = {}) {
  if (!REPO_NAME.test(String(repo))) throw new Error("the repository name is not owner/name");
  const url = branch
    ? `https://github.com/${repo}/commits/${encodeURIComponent(branch)}.atom`
    : `https://github.com/${repo}/commits.atom`;
  const feed = await httpGet(url, { fetchImpl, timeout, headers: { accept: ATOM_ACCEPT } });
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(feed.text)?.[1] || "";
  const sha = asHex40(/\/commit\/([a-f0-9]{40})/i.exec(entry)?.[1]);
  if (!sha) throw new Error("the branch feed names no commit");
  const pick = (name) => new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(entry)?.[1] ?? "";
  const author = atomText(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>/.exec(entry)?.[1] || "");
  const alternate = /<link[^>]*rel="alternate"[^>]*href="[^"]*\/commits\/([^"?#]+)"/.exec(
    feed.text,
  );
  let feedBranch = branch;
  if (!feedBranch && alternate) {
    try {
      feedBranch = decodeURIComponent(alternate[1]);
    } catch {
      feedBranch = "";
    }
  }
  return {
    sha,
    message: atomText(pick("title")),
    author,
    date: atomText(pick("updated")),
    branch: feedBranch,
  };
}

/**
 * Does this repository exist for an anonymous reader, and where is it? Read from the repository page and its
 * commits feed: a 404 means private or misspelled. Answers the API's /repos/<repo> fields that updates use.
 */
async function githubWebRepo(repo, { fetchImpl, timeout } = {}) {
  if (!REPO_NAME.test(String(repo))) throw new Error("the repository name is not owner/name");
  const page = await httpGet(`https://github.com/${repo}`, {
    fetchImpl,
    timeout,
    bodyless: true,
  });
  let head = null;
  try {
    head = await githubWebCommitInfo(repo, "", { fetchImpl, timeout });
  } catch {
    /* a repository with no commit yet still exists */
  }
  const canonical = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)/i.exec(String(page.url || ""))?.[1];
  return {
    full_name: canonical || repo,
    private: false,
    default_branch: head?.branch || "",
    pushed_at: head?.date || null,
    permissions: {},
  };
}

/** Commit of the newest entry of a commits atom feed (the 40-hex sha), or "". */
const atomCommit = (xml) => asHex40(/\/commit\/([a-f0-9]{40})/i.exec(String(xml || ""))?.[1]);

/**
 * One file of a GitHub repository at its newest commit, read from the public pages: the commit from the branch's
 * commits.atom, the bytes from raw.githubusercontent.com at that commit. With no API there is no git blob id, so the
 * file counts as checked only when `crossCheck` (the project's own site, another host) serves the very same bytes: the
 * answer then carries their SHA-256 and the cross-check address as a second road. With no `crossCheck` the answer
 * carries no digest and the caller's own first-seen rule decides.
 */
async function githubWebCommit(s, ctx = {}) {
  const branch = String(s.branch || "main");
  const path = String(s.path || "");
  if (!REPO_NAME.test(String(s.repo)) || !SAFE_PATH.test(path) || path.split("/").includes(".."))
    throw new Error("the repository or the file path is not plain");
  const base = { fetchImpl: ctx.fetchImpl, timeout: ctx.timeout };
  const feed = await httpGet(
    `https://github.com/${s.repo}/commits/${encodeURIComponent(branch)}.atom`,
    { ...base, headers: { accept: ATOM_ACCEPT } },
  );
  const commit = atomCommit(feed.text);
  if (!commit) throw new Error("the branch feed names no commit");
  const url = `https://raw.githubusercontent.com/${s.repo}/${commit}/${path}`;
  const cross = (Array.isArray(s.crossCheck) ? s.crossCheck : []).map(httpsUrl).slice(0, 2);
  let sha256 = "";
  if (cross.length) {
    const hashOf = async (address) => {
      const got = await httpGet(address, { ...base, maxBytes: MAX_BODY_BYTES });
      return nodeCrypto.createHash("sha256").update(Buffer.from(got.text, "utf8")).digest("hex");
    };
    const mine = await hashOf(url);
    let same = false;
    for (const address of cross) {
      try {
        if ((await hashOf(address)) === mine) {
          same = true;
          break;
        }
      } catch {
        /* the next copy */
      }
    }
    if (!same) throw new Error("the official copies of the file could not be matched");
    sha256 = mine;
  }
  const asset = { name: path.split("/").pop(), url, bytes: 0, sha256, state: "uploaded" };
  return {
    version: commit,
    tag: commit,
    assets: [asset],
    asset,
    ...(cross.length ? { mirrors: cross } : {}),
    digestSource: sha256 ? "vendor-sums" : "none",
  };
}

/* ------------------------------------------------------------------ the GitHub API limit gate */

/**
 * api.github.com answers an anonymous caller 60 requests an hour. FRIDAY reads no token and no login, so the limit is
 * handled instead of fought: the first real limit answer (`githubRateLimited`: a 429, or a 403 with
 * `x-ratelimit-remaining: 0`, a retry-after header or a rate-limit message; any other 403 is a refusal, not a limit),
 * or a 200 with `x-ratelimit-remaining: 0`, is recorded as "limited until <reset>"
 * in `<root>/cache/github-limit.json` (every process of the run reads it), and until then no GitHub source asks the API:
 * the github.com pages (Atom feed, redirect, expanded assets) and the item's other official sources answer at once,
 * with no pause and no retry. One line says so, once per run. A 200 answer is remembered per URL for a few minutes so
 * the same repository is never asked twice in a run. A 304 (the stored ETag still matches) saves the body only: an
 * anonymous conditional request still counts against the 60 an hour, so the memo is what spares the quota.
 */
const GITHUB_LIMIT_SCHEMA = 1;
const GITHUB_LIMIT_FALLBACK_MS = 15 * 60 * 1000;
const GITHUB_LIMIT_MAX_MS = 2 * 60 * 60 * 1000;
const GITHUB_MEMO_MS = 10 * 60 * 1000;
const githubStates = new Map(); // limit file -> state
const githubLooseStates = new WeakMap(); // scope object -> state (no data root)
let githubMemoryState = null;
let githubAnnouncer = null;

const GITHUB_NO_ANSWER_FAILURES = 2;
const GITHUB_NO_ANSWER_MS = 10 * 60 * 1000;
// A name that does not resolve, a timeout or a dropped connection is a flapping line far more often than a GitHub outage
// (a phone hotspot, a Wi-Fi switch, a cached "not found"), so those kinds close the gate for half a minute, not ten.
// A failure the classifier cannot name (kind "other") keeps the long window; an untrusted certificate never reaches the gate.
const GITHUB_NO_ANSWER_DNS_MS = 30 * 1000;
const GITHUB_NO_ANSWER_TRANSIENT = new Set([
  "dns",
  "timeout",
  "reset",
  "ipv6",
  "refused",
  "network",
  "tls",
]);
const GITHUB_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
]);
const newGithubState = () => ({
  until: 0,
  cause: 0,
  shortTerm: false,
  announced: false,
  fileRun: "",
  noAnswerUntil: 0,
  noAnswerRun: "",
  noAnswerCause: "network",
  noAnswerAnnounced: false,
  failures: 0,
  memo: new Map(),
});
function githubStateOf(file, scope) {
  if (file) {
    if (!githubStates.has(file)) githubStates.set(file, newGithubState());
    return githubStates.get(file);
  }
  if (scope && (typeof scope === "object" || typeof scope === "function")) {
    if (!githubLooseStates.has(scope)) githubLooseStates.set(scope, newGithubState());
    return githubLooseStates.get(scope);
  }
  githubMemoryState = githubMemoryState || newGithubState();
  return githubMemoryState;
}
const clockText = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** "GMT+5:30", "UTC", "GMT-5": the zone this PC's clock shows, named so a reset time is never read in the wrong zone. */
function zoneName(ms) {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" })
      .formatToParts(new Date(ms))
      .find((p) => p.type === "timeZoneName");
    return part?.value || "local time";
  } catch {
    return "local time";
  }
}
/** "09:29 GMT+5:30", with the date when it is not today: the reset time on this PC's clock, its zone named. */
function resetClockText(ms, now = Date.now()) {
  const d = new Date(ms);
  const day = (x) =>
    `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  const date = day(d) === day(new Date(now)) ? "" : `${day(d)} `;
  return `${date}${clockText(ms)} ${zoneName(ms)}`;
}
/**
 * The one line that says the API is limited (printed once per run), in the words of scripts/update-root-archive.cjs
 * `limitText`: which limit is used up and until when, with the zone named. FRIDAY's source lookups read no token, so the
 * hourly limit is always the anonymous one; a Retry-After with no reset time is GitHub's short-term limit.
 */
const githubLimitLine = (until, { shortTerm = false, now = Date.now() } = {}) =>
  `GitHub API limit reached until ${resetClockText(until, now)} (${
    shortTerm
      ? "GitHub's short-term limit: it asked to wait"
      : "the hourly limit for anonymous API reads, 60 an hour per network address"
  }); using github.com pages`;
/** The one line that says GitHub does not answer at all (printed once per run). */
const githubNoAnswerLine = (until) =>
  `GitHub is not answering right now: GitHub sources are skipped until ${clockText(until)}; other sources still answer`;
/** Where the console flows print that line (`setGithubLimitAnnouncer`), else stdout outside the desktop app. */
function defaultGithubAnnounce(line) {
  if (process.versions?.electron) return;
  // A console shows it on stdout; a captured stdout (a parent reading JSON from it) is never touched: stderr instead.
  if (process.stdout?.isTTY) process.stdout.write(`${line}\n`);
  else if (process.env.FRIDAY_RUN_ID) process.stderr.write(`${line}\n`);
}
function setGithubLimitAnnouncer(fn) {
  githubAnnouncer = typeof fn === "function" ? fn : null;
}

/**
 * The limit gate of one data root (`file` is `<root>/cache/github-limit.json`; no file keeps it in this process, or per
 * `scope` object). `now` and `announce` are injectable. Never throws.
 */
function githubGateFor(file, { now = Date.now, announce, scope } = {}) {
  const st = githubStateOf(file, scope);
  const runId = () => String(process.env.FRIDAY_RUN_ID || "");
  const readFile = () => {
    if (!file) return;
    try {
      const doc = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
      if (doc?.schema === GITHUB_LIMIT_SCHEMA && Number(doc.until) > now()) {
        st.until = Number(doc.until);
        st.fileRun = String(doc.announcedBy || "");
      }
      if (doc?.schema === GITHUB_LIMIT_SCHEMA && Number(doc.noAnswer?.until) > now()) {
        st.noAnswerUntil = Number(doc.noAnswer.until);
        st.noAnswerRun = String(doc.noAnswer.runId || "");
        st.noAnswerCause = String(doc.noAnswer.cause || "network");
      }
    } catch {
      /* no record, or damaged: not limited */
    }
  };
  const writeFile = () => {
    if (!file) return;
    try {
      const path = require("node:path");
      const fsApi = require("node:fs");
      fsApi.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fsApi.writeFileSync(
        tmp,
        JSON.stringify({
          schema: GITHUB_LIMIT_SCHEMA,
          until: st.until,
          announcedBy: st.fileRun,
          ...(st.noAnswerUntil > now()
            ? {
                noAnswer: {
                  reason: "no-answer",
                  until: st.noAnswerUntil,
                  runId: st.noAnswerRun,
                  cause: st.noAnswerCause,
                },
              }
            : {}),
        }),
      );
      fsApi.renameSync(tmp, file);
    } catch {
      /* the limit is still kept in this process */
    }
  };
  const announceOnce = () => {
    if (st.announced) return;
    const run = runId();
    if (run && st.fileRun === run) {
      st.announced = true;
      return;
    }
    let shown;
    try {
      shown = (announce || githubAnnouncer || defaultGithubAnnounce)(
        githubLimitLine(st.until, { shortTerm: st.shortTerm === true, now: now() }),
      );
    } catch {
      /* a console that cannot print must not stop a lookup */
    }
    // An announcer that returns false printed nothing (a command whose stdout is read by a parent): the run's line stays open.
    if (shown === false) return;
    st.announced = true;
    st.fileRun = run;
    writeFile();
  };
  const announceNoAnswerOnce = () => {
    if (st.noAnswerAnnounced) return;
    const run = runId();
    // A run (or, with no run id, this process) that already said it says it again only after ten quiet minutes.
    if (
      (run && st.noAnswerRun === run) ||
      now() - (st.noAnswerShownAt || -Infinity) < GITHUB_NO_ANSWER_MS
    ) {
      st.noAnswerAnnounced = true;
      return;
    }
    let shown;
    try {
      shown = (announce || githubAnnouncer || defaultGithubAnnounce)(
        githubNoAnswerLine(st.noAnswerUntil),
      );
    } catch {
      /* a console that cannot print must not stop a lookup */
    }
    if (shown === false) return;
    st.noAnswerAnnounced = true;
    st.noAnswerRun = run;
    st.noAnswerShownAt = now();
    writeFile();
  };
  const gate = {
    /**
     * The time (ms) GitHub is skipped until because it did not answer twice in a row, or 0. Every GitHub request asks
     * first (see `gatedFetch`); the record is shared through the same file as the API limit.
     */
    noAnswerUntil() {
      if (!st.noAnswerUntil || st.noAnswerUntil <= now()) {
        st.noAnswerUntil = 0;
        st.noAnswerAnnounced = false;
        readFile();
      }
      if (!st.noAnswerUntil || st.noAnswerUntil <= now()) {
        st.noAnswerUntil = 0;
        return 0;
      }
      announceNoAnswerOnce();
      return st.noAnswerUntil;
    },
    /**
     * A GitHub host gave no answer (timeout, reset, no data): the second one in a row closes the gate for 10 minutes.
     * `cause` is the kind (`classifyNetworkError`) of the failure, so a skipped source says why GitHub is out.
     */
    noteNoAnswer(cause = "other") {
      if (st.noAnswerUntil > now()) return st.noAnswerUntil;
      st.noAnswerCause = String(cause || "other");
      st.failures += 1;
      if (st.failures < GITHUB_NO_ANSWER_FAILURES) return 0;
      st.noAnswerUntil =
        now() +
        (GITHUB_NO_ANSWER_TRANSIENT.has(st.noAnswerCause)
          ? GITHUB_NO_ANSWER_DNS_MS
          : GITHUB_NO_ANSWER_MS);
      // The record carries the run that printed the line (set when it is shown): a gate that closes again inside the same
      // run stays silent, so one build says "GitHub is not answering" once, not once per half minute.
      st.noAnswerAnnounced = false;
      writeFile();
      announceNoAnswerOnce();
      return st.noAnswerUntil;
    },
    /**
     * The network is known to answer again (a DNS check passed): a closed "not answering" gate opens now, whatever its
     * clock says, and the failure count starts again. A closed gate sends no request, so it could never open itself.
     */
    clearNoAnswer() {
      st.failures = 0;
      readFile();
      if (!st.noAnswerUntil) return false;
      st.noAnswerUntil = 0;
      st.noAnswerAnnounced = false;
      writeFile();
      return true;
    },
    /** A GitHub host answered (any status): the failure count starts again and a closed gate opens. */
    noteAnswered() {
      st.failures = 0;
      if (!st.noAnswerUntil) return;
      st.noAnswerUntil = 0;
      st.noAnswerAnnounced = false;
      writeFile();
    },
    noAnswerError(until) {
      const why =
        { timeout: "timed out", reset: "connection reset (ECONNRESET)", dns: "ENOTFOUND" }[
          st.noAnswerCause
        ] || "network unreachable";
      return Object.assign(
        new Error(
          `GitHub is not answering right now (${why}); GitHub sources are skipped until ${clockText(until)}`,
        ),
        { githubNoAnswer: true, retryAfterMs: 0, noAnswerCause: st.noAnswerCause || "other" },
      );
    },
    /** The time (ms) the API is limited until, or 0 when it may be asked. */
    limitedUntil() {
      if (!st.until || st.until <= now()) {
        st.until = 0;
        st.announced = false;
        readFile();
      }
      if (!st.until || st.until <= now()) {
        st.until = 0;
        return 0;
      }
      announceOnce();
      return st.until;
    },
    /** Record a limit answered by the API: until the reset header, else Retry-After, else a quarter of an hour. */
    note({ resetMs = 0, retryAfterMs: after = 0, status = 403 } = {}) {
      st.cause = Number(status) || 403;
      // GitHub's short-term (secondary) limit names a wait and no reset time; the hourly one names its reset.
      st.shortTerm = !(Number(resetMs) > 0) && Number(after) > 0;
      const t = now();
      let until = Math.max(Number(resetMs) || 0, after > 0 ? t + after : 0);
      if (!(until > t)) until = t + GITHUB_LIMIT_FALLBACK_MS;
      st.until = Math.min(Math.max(st.until, until), t + GITHUB_LIMIT_MAX_MS);
      st.announced = false;
      writeFile();
      announceOnce();
      return st.until;
    },
    limitedError(until) {
      return Object.assign(
        new Error(
          `api.github.com is limited until ${clockText(until)} (${st.cause || 403}); github.com pages are used`,
        ),
        { githubLimited: true, retryAfterMs: 0 },
      );
    },
    /** A stored answer of this URL: a full (200) one serves any caller, a 304 only the caller with the same validators. */
    recall(url, cond, run, row = "") {
      const hit = st.memo.get(url);
      if (!run || !hit || hit.run !== run || now() - hit.at > GITHUB_MEMO_MS) return null;
      // The row that read it wants the network when it asks again (its stored answer was not usable).
      if (row && hit.row === row) return null;
      if (!hit.got.notModified) return hit.got;
      return hit.key === `${cond?.etag || ""}|${cond?.lastModified || ""}` ? hit.got : null;
    },
    remember(url, cond, got, run, row = "") {
      if (!run) return;
      st.memo.set(url, {
        at: now(),
        run,
        row,
        key: `${cond?.etag || ""}|${cond?.lastModified || ""}`,
        got,
      });
    },
  };
  return gate;
}
/** Forget every limit and memo kept in this process (tests). */
/** Open the stored "GitHub is not answering" gate of the data root `root` (see `clearNoAnswer`); true when one was closed. */
function clearGithubNoAnswer(root) {
  if (!root) return false;
  const file = require("node:path").join(String(root), "cache", "github-limit.json");
  return githubGateFor(file).clearNoAnswer();
}

function resetGithubGates() {
  githubStates.clear();
  githubMemoryState = null;
  githubAnnouncer = null;
}
/** The gate of the default data root: the one `useEtagRoot` set, else `FRIDAY_ROOT`, else this process only. */
function defaultGithubGate(opts = {}) {
  const root = defaultEtags?.file
    ? require("node:path").dirname(defaultEtags.file)
    : process.env.FRIDAY_ROOT
      ? require("node:path").join(process.env.FRIDAY_ROOT, "cache")
      : "";
  return githubGateFor(root ? require("node:path").join(root, "github-limit.json") : "", opts);
}

/**
 * A fetch that keeps the "GitHub is not answering" count of `gate`: a request to a GitHub host is refused at once
 * while the gate is closed (an error `isNetworkFailure` reads as unreachable, so the caller takes its next source),
 * a request that times out, resets or returns no data counts a failure, and any answer (whatever its status)
 * resets the count. Other hosts pass through untouched. Used by the resolver's lookups (`pin-resolver`, and
 * `resolveLatest` with `githubBreaker: true`), never by a download.
 */
function gatedFetch(fetchImpl = fetchCompat, gate) {
  if (typeof fetchImpl !== "function" || !gate || typeof gate.noAnswerUntil !== "function")
    return fetchImpl;
  return async (url, init = {}) => {
    let host = "";
    try {
      host = new URL(String(url)).hostname.toLowerCase();
    } catch {
      return fetchImpl(url, init);
    }
    if (!GITHUB_HOSTS.has(host)) return fetchImpl(url, init);
    const until = gate.noAnswerUntil();
    if (until) throw gate.noAnswerError(until);
    let settled = false;
    const failed = (cause = "timeout") => {
      if (settled) return;
      settled = true;
      gate.noteNoAnswer(cause);
    };
    // A fetch that ignores the abort signal never settles: the deadline's abort is the failure.
    const signal = init?.signal;
    const onAbort = () => failed("timeout");
    signal?.addEventListener?.("abort", onAbort, { once: true });
    try {
      const res = await fetchImpl(url, init);
      if (!settled) {
        settled = true;
        gate.noteAnswered();
      }
      return res;
    } catch (error) {
      if (isNetworkFailure(error))
        failed(require("./net-cause.cjs").classifyNetworkError(error).kind);
      else settled = true;
      throw error;
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
    }
  };
}

/**
 * One request to api.github.com through the gate: skipped at once while the API is limited, answered from this run's
 * memo when the same URL was read already, and a 403/429 or an empty quota is recorded for every later source.
 */
async function githubApiGet(url, ctx = {}, extra = {}) {
  const gate = ctx.githubGate || defaultGithubGate();
  const until = gate.limitedUntil();
  if (until) throw gate.limitedError(until);
  const cond = extra.cond !== undefined ? extra.cond : ctx.cond;
  // One answer per URL per run (the run id of the caller, else FRIDAY_RUN_ID); a refresh asks again.
  const run = ctx.refresh ? "" : String(ctx.runId || process.env.FRIDAY_RUN_ID || "");
  const row = String(ctx.rowId || "");
  const hit = gate.recall(url, cond, run, row);
  if (hit) return hit;
  let got;
  try {
    got = await httpGet(url, { ...ctx, ...extra });
  } catch (error) {
    if (githubRateLimited(error)) {
      gate.note({
        resetMs: error.rateResetMs,
        retryAfterMs: error.retryAfterRawMs,
        status: error.status,
      });
      // Waiting here would only delay the github.com pages and the other sources that answer now.
      error.retryAfterMs = 0;
    }
    throw error;
  }
  if (got.rateRemaining === 0) gate.note({ resetMs: got.rateResetMs });
  gate.remember(url, cond, got, run, row);
  return got;
}

const RESOLVER_READERS = {
  "github-releases": async (s, ctx) => {
    if (!REPO_NAME.test(String(s.repo))) throw new Error("the repository name is not owner/name");
    const got = await githubApiGet(
      `https://api.github.com/repos/${s.repo}/releases?per_page=${Number(s.perPage) || 30}`,
      { ...ctx, pathPrefix: `/repos/${s.repo}/`, headers: githubHeaders() },
    );
    if (got.notModified) return got;
    return { ...got, value: pickGithubRelease(parseJson(got.text, "api.github.com"), s) };
  },
  "github-web": async (s, ctx) => ({ value: await githubWebRelease(s, ctx) }),
  "github-commit-web": async (s, ctx) => ({ value: await githubWebCommit(s, ctx) }),
  "github-commit": async (s, ctx) => {
    const branch = String(s.branch || "main");
    const path = String(s.path || "");
    if (!REPO_NAME.test(String(s.repo)) || !SAFE_PATH.test(path) || path.split("/").includes(".."))
      throw new Error("the repository or the file path is not plain");
    const got = await githubApiGet(
      `https://api.github.com/repos/${s.repo}/commits/${encodeURIComponent(branch)}`,
      { ...ctx, pathPrefix: `/repos/${s.repo}/`, headers: githubHeaders() },
    );
    if (got.notModified) return got;
    const commit = asHex40(parseJson(got.text, "api.github.com")?.sha);
    if (!commit) throw new Error("the branch answered no commit");
    let gitBlob = "";
    let bytes = 0;
    const contentsUrl = `https://api.github.com/repos/${s.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${commit}`;
    // The blob id is the second check of a file with no published digest: a failed call is asked once more after a
    // pause (a limit or a closed gate is not: the next road answers instead).
    for (let attempt = 0; attempt < 2 && !gitBlob; attempt += 1) {
      try {
        const meta = await githubApiGet(contentsUrl, {
          ...ctx,
          cond: null,
          headers: githubHeaders(),
        });
        const doc = parseJson(meta.text, "api.github.com");
        gitBlob = asHex40(doc?.sha);
        bytes = Number(doc?.size) || 0;
        break;
      } catch (error) {
        if (error?.githubLimited || error?.githubNoAnswer || attempt === 1) break;
        if (error?.status === 403 || error?.status === 429 || error?.status === 404) break;
        const pause = Number.isFinite(ctx.retryPauseMs) ? Number(ctx.retryPauseMs) : 1000;
        if (pause > 0) await new Promise((resume) => setTimeout(resume, pause));
      }
    }
    const asset = {
      name: path.split("/").pop(),
      url: `https://raw.githubusercontent.com/${s.repo}/${commit}/${path}`,
      bytes,
      sha256: "",
      state: "uploaded",
    };
    return {
      ...got,
      value: {
        version: commit,
        tag: commit,
        ...(gitBlob ? { gitBlob } : {}),
        assets: [asset],
        asset,
        digestSource: "none",
      },
    };
  },
  "hf-file": async (s, ctx) => {
    if (!REPO_NAME.test(String(s.repo)) || !SAFE_PATH.test(String(s.file || "")))
      throw new Error("the repository or the file name is not plain");
    const branch = String(s.branch || "main");
    const url =
      branch === "main"
        ? `https://huggingface.co/api/models/${s.repo}?blobs=true`
        : `https://huggingface.co/api/models/${s.repo}/revision/${encodeURIComponent(branch)}?blobs=true`;
    // A repository that was renamed answers its old name with a redirect to the new one: `alias` and `aliases` name the
    // other names it is known by (reviewed code lists them; no name is accepted because it merely looks alike).
    const others = [s.alias, ...(Array.isArray(s.aliases) ? s.aliases : [])]
      .map(String)
      .filter((name, i, all) => REPO_NAME.test(name) && all.indexOf(name) === i);
    const got = await httpGet(url, {
      ...ctx,
      pathPrefix: [`/api/models/${s.repo}`, ...others.map((name) => `/api/models/${name}`)],
    });
    if (got.notModified) return got;
    return { ...got, value: pickHfFile(parseJson(got.text, "huggingface.co"), s) };
  },
  "pypi-wheel": async (s, ctx) => {
    const name = String(s.name || s.pkg || "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name))
      throw new Error("the package name is not plain");
    const got = await httpGet(`https://pypi.org/pypi/${name}/json`, ctx);
    if (got.notModified) return got;
    return { ...got, value: pickPypiWheel(parseJson(got.text, "pypi.org"), { ...s, name }) };
  },
  "pypi-index-json": async (s, ctx) => {
    const name = String(s.name || s.project || s.pkg || "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name))
      throw new Error("the package name is not plain");
    const url = httpsUrl(s.url);
    // The index is read only where downloads may come from (config/download-hosts.json), path prefixes included.
    require("./download-safety.cjs").assertAllowedUrl(url, []);
    const host = hostOf(url);
    const got = await httpGet(url, {
      ...ctx,
      maxBytes: 2 * MAX_BODY_BYTES,
      headers: { accept: "application/vnd.pypi.simple.v1+json" },
    });
    if (got.notModified) return got;
    return { ...got, value: pickIndexWheel(parseJson(got.text, host), { ...s, name }) };
  },
  "npm-stable": async (s, ctx) => {
    if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(String(s.pkg)))
      throw new Error("the package name is not plain");
    const got = await httpGet(`https://registry.npmjs.org/${String(s.pkg).replace("/", "%2F")}`, {
      ...ctx,
      headers: { accept: "application/vnd.npm.install-v1+json" },
    });
    if (got.notModified) return got;
    return { ...got, value: pickNpmVersion(parseJson(got.text, "registry.npmjs.org"), s) };
  },
  "python-windows": async (s, ctx) => {
    const got = await httpGet("https://www.python.org/ftp/python/index-windows.json", {
      ...ctx,
      maxBytes: 2 * MAX_BODY_BYTES,
    });
    if (got.notModified) return got;
    return { ...got, value: pickPythonWindows(parseJson(got.text, "www.python.org"), s) };
  },
  "node-dist": readNodeDist,
  "ollama-update": async (s, ctx) => {
    const installed = String(ctx.installedVersion || "0.0.0").replace(/[^0-9A-Za-z.+-]/g, "");
    const got = await httpGet(
      `https://ollama.com/api/update?os=windows&arch=amd64&version=${installed}`,
      { ...ctx, cond: null },
    );
    // 204 No Content: this copy is the newest the vendor ships.
    if (got.status === 204 || !got.text.trim())
      return {
        ...got,
        value: { version: installed, assets: [], current: true, digestSource: "none" },
      };
    const link = httpsUrl(parseJson(got.text, "ollama.com")?.url);
    const tag = /\/download\/([^/]+)\//.exec(link)?.[1];
    if (!tag) throw new Error("the update address names no release");
    const asset = {
      name: decodeURIComponent(link.split("/").pop() || ""),
      url: link,
      bytes: 0,
      sha256: "",
      state: "uploaded",
    };
    return {
      ...got,
      value: { version: stripTag(tag), tag, assets: [asset], asset, digestSource: "none" },
    };
  },
  "ollama-model": async (s, ctx) => {
    if (!/^[a-z0-9][a-z0-9._/-]*$/.test(String(s.name)) || !/^[\w.-]+$/.test(String(s.tag)))
      throw new Error("the model name or tag is not plain");
    const got = await httpGet(
      `https://registry.ollama.ai/v2/library/${String(s.name)}/manifests/${s.tag}`,
      {
        ...ctx,
        cond: null,
        headers: { accept: "application/vnd.docker.distribution.manifest.v2+json" },
      },
    );
    const manifest = parseJson(got.text, "registry.ollama.ai");
    const layers = [manifest?.config, ...(Array.isArray(manifest?.layers) ? manifest.layers : [])];
    const bytes = layers.reduce((sum, l) => sum + (Number(l?.size) || 0), 0);
    const digest = nodeCrypto.createHash("sha256").update(got.text).digest("hex");
    return {
      ...got,
      value: { version: digest, tag: String(s.tag), assets: [], bytes, digestSource: "official" },
    };
  },
  "vendor-sha": async (s, ctx) => {
    const version = String(ctx.version || s.version || "");
    if (!version) throw new Error("vendor-sha needs the version another source found");
    const extra = ctx.tag ? { tag: String(ctx.tag) } : {};
    const shaUrl = httpsUrl(expandTemplate(s.shaUrl, version, extra));
    const url = s.url ? httpsUrl(expandTemplate(s.url, version, extra)) : "";
    const name = url ? decodeURIComponent(url.split("?")[0].split("/").pop() || "") : "";
    const got = await httpGet(shaUrl, { ...ctx, cond: null, headers: PAGE_HEADERS });
    // A wrong file name often answers an HTML page with 200: only a 64-hex hash counts.
    const hash = digestFromText(got.text, name, 64);
    const asset = { name, url, bytes: 0, sha256: isSha(hash) ? hash : "", state: "uploaded" };
    if (!asset.sha256) throw new Error("the checksum file holds no SHA-256");
    return {
      ...got,
      value: { version, assets: [asset], asset, digestSource: "vendor-sums" },
    };
  },
};

/** Readers return `{ value }` (a fresh answer) or `{ notModified: true }`, plus the validators to send next time. */
const SOURCE_READERS = {
  ...DATA_READERS,
  ...RESOLVER_READERS,
  // The pin is a kind of the table so every chain names only known kinds; `resolveLatest` reads it last, never live.
  pinned: async () => {
    throw new Error("the pinned version is not a live source");
  },
  "github-api": async (s, ctx) => {
    const got = await githubApiGet(`https://api.github.com/repos/${s.repo}/releases/latest`, {
      ...ctx,
      headers: { accept: "application/vnd.github+json" },
    });
    if (got.notModified) return got;
    return { ...got, value: parseGithubRelease(parseJson(got.text, "api.github.com"), s.strip) };
  },
  "github-atom": async (s, ctx) => {
    const got = await httpGet(`https://github.com/${s.repo}/releases.atom`, {
      ...ctx,
      headers: { accept: "application/atom+xml, application/xml;q=0.9, */*;q=0.5" },
    });
    if (got.notModified) return got;
    return {
      ...got,
      value: parseAtomTag(got.text, s.strip, s.tagPattern, s.allowPrerelease === true),
    };
  },
  "github-list": async (s, ctx) => {
    const got = await githubApiGet(`https://api.github.com/repos/${s.repo}/releases?per_page=15`, {
      ...ctx,
      headers: { accept: "application/vnd.github+json" },
    });
    if (got.notModified) return got;
    return { ...got, value: parseGithubList(parseJson(got.text, "api.github.com"), s) };
  },
  "pypi-json": async (s, ctx) => {
    const got = await httpGet(`https://pypi.org/pypi/${s.pkg}/json`, ctx);
    if (got.notModified) return got;
    return { ...got, value: parsePypiJson(parseJson(got.text, "pypi.org"), s.platform) };
  },
  "pypi-simple": async (s, ctx) => {
    const got = await httpGet(`https://pypi.org/simple/${pepName(s.pkg)}/`, {
      ...ctx,
      headers: { accept: "application/vnd.pypi.simple.v1+json" },
    });
    if (got.notModified) return got;
    return { ...got, value: parsePypiSimple(parseJson(got.text, "pypi.org"), s.platform) };
  },
  npm: async (s, ctx) => {
    const got = await httpGet(`https://registry.npmjs.org/${s.pkg}/latest`, ctx);
    if (got.notModified) return got;
    return {
      ...got,
      value: {
        version: String(parseJson(got.text, "registry.npmjs.org").version || ""),
        assets: [],
      },
    };
  },
  "npm-mirror": async (s, ctx) => {
    const got = await httpGet(`https://registry.npmmirror.com/${s.pkg}/latest`, ctx);
    if (got.notModified) return got;
    return {
      ...got,
      value: {
        version: String(parseJson(got.text, "registry.npmmirror.com").version || ""),
        assets: [],
      },
    };
  },
  "hf-api": async (s, ctx) => {
    const got = await httpGet(`https://huggingface.co/api/models/${s.repo}?blobs=true`, ctx);
    if (got.notModified) return got;
    return { ...got, value: parseHfModel(parseJson(got.text, "huggingface.co"), s.repo) };
  },
  feed: async (s, ctx) => {
    const feed = await resolveFeed(s.id, {
      fetchImpl: ctx.fetchImpl,
      timeout: ctx.timeout,
      force: true,
    });
    if (!feed?.version) throw new Error(feedFailure(s.id) || "the vendor feed gave no answer");
    const install = feed.install;
    return {
      status: 200,
      value: {
        version: String(feed.version),
        assets: install
          ? [
              {
                name: decodeURIComponent(String(install.url).split("?")[0].split("/").pop() || ""),
                url: install.url,
                bytes: Number(feed.bytes) || 0,
                sha256: stripSha(install.sha256),
              },
            ]
          : [],
      },
    };
  },
};

/**
 * The answers kept between runs: `{ schema, rows: { id: { row, sources } } }` in one JSON file (the data root's
 * `cache/vendor-feeds.json`). Reads once, never throws, writes atomically and only when something changed.
 */
function createFeedStore({ file, fs: fsApi = nodeFs } = {}) {
  let data = null;
  let dirty = false;
  const load = () => {
    if (data) return data;
    data = { schema: STORE_SCHEMA, rows: {} };
    try {
      const parsed = JSON.parse(fsApi.readFileSync(file, "utf8"));
      if (parsed?.schema === STORE_SCHEMA && parsed.rows && typeof parsed.rows === "object")
        data = parsed;
    } catch {
      /* no file yet, or one that is damaged: start empty */
    }
    return data;
  };
  const slot = (id) => (load().rows[id] ||= { row: null, sources: {} });
  const store = {
    file,
    getRow: (id) => load().rows[id]?.row ?? null,
    putRow(id, row) {
      slot(id).row = row;
      dirty = true;
    },
    /**
     * A version counts as "known good" once a digest for it was read from a source other than the version feed
     * (the data file's digest source, agreeing with the pin). Only such a version may become a floor.
     */
    markVerified(id, version) {
      const v = String(version ?? "");
      if (!v) return;
      const list = (slot(id).verified ||= []);
      if (!list.includes(v)) {
        list.push(v);
        if (list.length > 8) list.shift();
        dirty = true;
      }
    },
    isVerified: (id, version) =>
      Array.isArray(load().rows[id]?.verified) &&
      load().rows[id].verified.includes(String(version)),
    getSource: (id, key) => load().rows[id]?.sources?.[key] ?? null,
    putSource(id, key, entry) {
      slot(id).sources[key] = entry;
      dirty = true;
    },
    /** Oldest `checkedAt` over every row (the minimum), or null with no row: the age of the stalest row sets how old the whole catalogue is. */
    oldestCheckedAt() {
      const times = Object.values(load().rows)
        .map((r) => Number(r?.row?.checkedAt))
        .filter(Number.isFinite);
      return times.length ? Math.min(...times) : null;
    },
    ids: () => Object.keys(load().rows),
    flush() {
      if (!dirty || !file) return false;
      try {
        fsApi.mkdirSync(nodePath.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fsApi.writeFileSync(tmp, JSON.stringify(load()));
        fsApi.renameSync(tmp, file);
        dirty = false;
        return true;
      } catch {
        return false;
      }
    },
  };
  return addDeferredFlush(store, {
    fsApi,
    snapshot: load,
    isDirty: () => dirty,
    setDirty: (value) => (dirty = value),
  });
}

const pinOf = (list) => list.find((s) => s?.kind === "pinned" && s.version) || null;

const stores = new Map();
/** The one feed store of a data root (`<root>/cache/vendor-feeds.json`), shared by the catalogue and the installers. */
function storeFor(root, options = {}) {
  const file = nodePath.join(String(root), "cache", "vendor-feeds.json");
  if (options.fresh) stores.delete(file);
  if (!stores.has(file)) stores.set(file, createFeedStore({ file, fs: options.fs }));
  return stores.get(file);
}

/**
 * A value read back from the store (a 304, a held version, the last answer when every source failed) is only trusted
 * again after a check: a plain version, https files, digests of the right shape, and, when the pin names the same
 * file for the same release, the same digest. A disagreement drops the files (the version may still be shown) and
 * a value that is not a version at all is dropped. Never throws.
 */
function trustStored(value, list = []) {
  if (!value || typeof value !== "object") return null;
  if (!/^[\w.+~:-]{1,128}$/.test(String(value.version ?? ""))) return null;
  const pin = list.find((s) => s?.kind === "pinned");
  const pinned = Array.isArray(pin?.assets) ? pin.assets : [];
  const sameRelease =
    Boolean(pin) &&
    (String(pin.version) === String(value.version) || Boolean(pin.tag && pin.tag === value.tag));
  const assets = [];
  let clash = false;
  for (const a of Array.isArray(value.assets) ? value.assets : []) {
    try {
      httpsUrl(a?.url);
    } catch {
      continue;
    }
    const digest = stripSha(a.sha256);
    if (digest && !isSha(digest)) continue;
    const mate = sameRelease ? pinned.find((p) => p?.name && p.name === a.name) : null;
    if (mate && isSha(stripSha(mate.sha256)) && stripSha(mate.sha256) !== digest) clash = true;
    assets.push({ ...a, sha256: digest });
  }
  const older = (Array.isArray(value.older) ? value.older : [])
    .slice(0, 10)
    .map((o) => ({
      version: String(o?.version ?? ""),
      tag: String(o?.tag ?? ""),
      assets: (Array.isArray(o?.assets) ? o.assets : []).flatMap((a) => {
        try {
          httpsUrl(a?.url);
        } catch {
          return [];
        }
        const digest = stripSha(a.sha256);
        return !digest || isSha(digest) ? [{ ...a, sha256: digest }] : [];
      }),
    }))
    .filter((o) => /^[\w.+~:-]{1,128}$/.test(o.version) && o.tag && o.assets.length);
  const { older: _dropped, ...rest } = value;
  return clash
    ? { ...rest, assets: [], distrusted: "the stored digest differs from the pinned one" }
    : { ...rest, assets, ...(older.length ? { older } : {}) };
}

/**
 * The newest version of one row, from the first source in `sources` that answers.
 * Order of fallbacks: each listed source; the last stored answer (marked `stale`); the `pinned` entry; an error.
 * `offline: true` skips the listed sources (cache, then pin only).
 */
async function resolveLatest(rowId, sources, options = {}) {
  const {
    fetchImpl = fetchCompat,
    store = null,
    now = Date.now,
    timeoutMs = SOURCE_TIMEOUT_MS,
    offline = false,
  } = options;
  const list = (Array.isArray(sources) ? sources : []).filter((s) => s && typeof s === "object");
  const gate = options.githubGate || defaultGithubGate({ now, scope: fetchImpl });
  const attempts = [];
  const record = (entry) => attempts.push(entry);
  // Offline asks nobody: the stored answer, then the pin.
  for (const spec of offline ? [] : list) {
    if (spec.kind === "pinned") continue;
    const reader = SOURCE_READERS[spec.kind];
    if (!reader) {
      record({ source: spec.kind, ok: false, error: "unknown source kind" });
      continue;
    }
    const slot = storeKey(spec);
    const prior = store?.getSource(rowId, slot) || null;
    try {
      const got = await reader(spec, {
        // The "GitHub is not answering" breaker is the resolver flows' (setup, Doctor, build): a caller opts in.
        fetchImpl: options.githubBreaker === true ? gatedFetch(fetchImpl, gate) : fetchImpl,
        githubGate: gate,
        timeout: spec.timeoutMs ?? timeoutMs,
        cond:
          prior && !options.force ? { etag: prior.etag, lastModified: prior.lastModified } : null,
      });
      let value = got.value;
      const notModified = Boolean(got.notModified);
      if (notModified) {
        value = trustStored(prior?.value, list);
        if (!value) throw new Error("answered 304 but nothing trustworthy is stored");
      }
      if (!value?.version) throw new Error("answered without a version");
      // A source never takes the version back below what is stored or pinned (a stale mirror, a swapped page).
      // A stored version is a floor only when a digest for it was once verified: an inflated number from a page
      // (999) must not freeze the real updates.
      const priorValue = trustStored(prior?.value, list);
      const priorFloor =
        priorValue && store?.isVerified?.(rowId, priorValue.version) ? priorValue.version : null;
      const floor = [priorFloor, pinOf(list)?.version]
        .filter(Boolean)
        .sort((a, b) => compareVersions(b, a))[0];
      if (!notModified && floor && compareVersions(value.version, floor) < 0)
        throw new Error(`answered ${value.version}, older than the known ${floor}`);
      const at = now();
      if (spec.requireDigest && !(value.assets || []).some((a) => isSha(a.sha256))) {
        // A version with no digest is usable only where the pin holds a digest for that exact tag.
        const pin = list.find((s2) => s2.kind === "pinned");
        if (pin?.tag && pin.tag === value.tag && pin.assets?.some((a) => isSha(a.sha256)))
          value = { ...value, assets: pin.assets };
        else throw new Error(`no SHA-256 is published for ${value.tag || value.version}`);
      }
      store?.putSource(rowId, slot, {
        etag: got.etag || (notModified ? prior?.etag : null) || null,
        lastModified: got.lastModified || (notModified ? prior?.lastModified : null) || null,
        value,
        at,
      });
      store?.putRow(rowId, {
        value,
        source: spec.kind,
        checkedAt: at,
        via: attempts.length ? "fallback" : "primary",
      });
      if (store) (store.flushSoon || store.flush).call(store);
      return {
        ok: true,
        ...value,
        source: spec.kind,
        via: attempts.length ? "fallback" : "primary",
        stale: false,
        pinned: false,
        notModified,
        checkedAt: at,
        attempts: [...attempts, { source: spec.kind, ok: true, status: got.status ?? 200 }],
      };
    } catch (error) {
      record({ source: spec.kind, ok: false, error: shortError(error) });
    }
  }
  const cached = store?.getRow(rowId);
  const cachedValue = trustStored(cached?.value, list);
  if (cachedValue) {
    return {
      ok: true,
      ...cachedValue,
      source: cached.source,
      via: "cache",
      stale: true,
      pinned: false,
      notModified: false,
      checkedAt: cached.checkedAt ?? null,
      attempts,
      error: "every source failed; this is the last answer",
    };
  }
  const pin = list.find((s) => s.kind === "pinned");
  if (pin?.version) {
    return {
      ok: true,
      version: String(pin.version),
      ...(pin.tag ? { tag: pin.tag } : {}),
      ...(pin.revision ? { revision: pin.revision } : {}),
      assets: Array.isArray(pin.assets) ? pin.assets : [],
      source: "pinned",
      via: "pinned",
      stale: false,
      pinned: true,
      notModified: false,
      checkedAt: null,
      attempts,
    };
  }
  const why = attempts.map((a) => `${a.source}: ${a.error}`).join("; ");
  return { ok: false, error: `no official source answered (${why || "none listed"})`, attempts };
}

/* ------------------------------------------------ the data files: config/tool-sources/*.json */

/** Hex length of each digest a data file may name. Only sha256 can start a download (`downloadVerified`). */
const DIGEST_LENGTH = { sha256: 64, sha512: 128, "sha3-256": 64 };
const TOOL_HOMES = ["friday-root", "machine", "npm-global"];
/** How a row's versions are ordered (`pin-resolver.cjs`): see `compareByKind`. */
const COMPARE_KINDS = ["semver", "dotted", "integer", "date", "commit"];
const TOOL_ARCHIVES = ["msi", "exe", "zip", "7z", "msix", "tar.gz", "tgz", "tar.xz"];
/** The fields a source of each reader kind must carry. */
const SOURCE_FIELDS = {
  "json-path": ["url", "path"],
  "html-regex": ["url", "pattern"],
  "text-line": ["url"],
  "redirect-regex": ["url", "pattern"],
  endoflife: ["product"],
  "scoop-manifest": ["name"],
  "github-api": ["repo"],
  "github-atom": ["repo"],
  "github-list": ["repo"],
  "pypi-json": ["pkg"],
  "pypi-simple": ["pkg"],
  npm: ["pkg"],
  "npm-mirror": ["pkg"],
  "hf-api": ["repo"],
  feed: ["id"],
  "github-releases": ["repo"],
  "github-commit": ["repo", "path"],
  "github-web": ["repo"],
  "github-commit-web": ["repo", "path"],
  "hf-file": ["repo", "file"],
  "pypi-wheel": ["name"],
  "pypi-index-json": ["url", "name"],
  "npm-stable": ["pkg"],
  "python-windows": [],
  "node-dist": [],
  "ollama-update": [],
  "ollama-model": ["name", "tag"],
  "vendor-sha": ["shaUrl"],
};
const KNOWN_ROW_FIELDS = new Set([
  "home",
  "homeReason",
  "sources",
  "download",
  "silentInstall",
  "notifyOnly",
  "checked",
  "singleSourceReason",
  "signer",
  "allowUnsigned",
  "allowUnsignedReason",
  "compare",
  "floor",
  "cap",
  "capReason",
  "allowPrerelease",
  "verify",
  "hosts",
  "maxBytes",
  "licence",
  "onDemand",
  "knownGood",
]);

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.trim() !== "" && v.length <= 2000;

/** Why a source of a data file is not usable, or "" when it is. */
function sourceProblem(spec) {
  if (!isPlainObject(spec)) return "is not an object";
  const needs = SOURCE_FIELDS[spec.kind];
  if (!needs) {
    return `has an unknown reader kind "${String(spec.kind).slice(0, 40)}" (known: ${Object.keys(SOURCE_FIELDS).join(", ")})`;
  }
  for (const field of needs) if (!isText(spec[field])) return `(${spec.kind}) needs "${field}"`;
  if (spec.url !== undefined) {
    try {
      httpsUrl(spec.url);
    } catch (error) {
      return `(${spec.kind}) ${shortError(error)}`;
    }
  }
  if (spec.kind === "html-regex" || spec.kind === "redirect-regex") {
    try {
      oneGroupRegex(spec.pattern, spec.flags);
    } catch (error) {
      return `(${spec.kind}) ${shortError(error)}`;
    }
  }
  if (spec.kind === "text-line" && spec.pattern !== undefined) {
    try {
      textLineRegex(spec.pattern);
    } catch (error) {
      return `(text-line) ${shortError(error)}`;
    }
  }
  for (const field of ["strip", "tagPattern", "assetPattern", "asset", "versionFromAsset"]) {
    if (spec[field] === undefined) continue;
    try {
      new RegExp(String(spec[field]));
    } catch {
      return `(${spec.kind}) "${field}" is not a valid regular expression`;
    }
  }
  if (spec.kind === "json-path") {
    try {
      jsonPathSteps(spec.path);
    } catch (error) {
      return `(json-path) ${shortError(error)}`;
    }
  }
  if (spec.kind === "feed" && !hasFeed(spec.id)) return `(feed) names no vendor feed "${spec.id}"`;
  return "";
}

const KNOWN_GOOD_FIELDS = new Set([
  "version",
  "tag",
  "url",
  "sha256",
  "size",
  "gitBlob",
  "assetName",
]);
const ALIAS_PATH =
  /\/releases\/latest(?:\/|$)|\/resolve\/(?:main|master|head)\/|\/(?:main|master|head)\//i;

/**
 * Why a row's `knownGood` is not usable, or "" when it is. `knownGood` is the one file of one version whose SHA-256 and
 * size were read from the immutable address and kept in the repository: `{ version, tag?, url, sha256, size, gitBlob?,
 * assetName? }`. The address is https, on the download allow-list, never a moving alias, and names its version (the
 * 40-hex commit, the exact tag or version) so it can never point at other bytes.
 */
function knownGoodProblem(kg, { hosts } = {}) {
  if (!isPlainObject(kg)) return `"knownGood" must be an object`;
  for (const field of Object.keys(kg))
    if (!KNOWN_GOOD_FIELDS.has(field))
      return `"knownGood.${field.slice(0, 40)}" is not a known field`;
  if (!isText(kg.version) || !/^[A-Za-z0-9][A-Za-z0-9._+~:-]{0,127}$/.test(kg.version))
    return `"knownGood.version" must be a plain version`;
  if (kg.tag !== undefined && !(isText(kg.tag) && TAG_TEXT.test(kg.tag)))
    return `"knownGood.tag" must be a plain tag`;
  if (!/^[a-f0-9]{64}$/.test(String(kg.sha256 ?? "")))
    return `"knownGood.sha256" must be 64 lower-case hex`;
  if (!(Number.isInteger(kg.size) && kg.size > 0))
    return `"knownGood.size" must be a positive whole number of bytes`;
  if (kg.gitBlob !== undefined && !/^[a-f0-9]{40}$/.test(String(kg.gitBlob)))
    return `"knownGood.gitBlob" must be 40 lower-case hex`;
  if (kg.assetName !== undefined && !isText(kg.assetName))
    return `"knownGood.assetName" must be text`;
  let url;
  try {
    url = new URL(httpsUrl(String(kg.url ?? "")));
    if (url.username || url.password || url.search || url.hash) throw new Error("not plain");
    require("./download-safety.cjs").assertAllowedUrl(url.href, Array.isArray(hosts) ? hosts : []);
  } catch {
    return `"knownGood.url" must be a plain https address on the download allow-list`;
  }
  if (url.hostname === "aka.ms" || ALIAS_PATH.test(url.pathname))
    return `"knownGood.url" names a moving alias, not one version`;
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* the raw path is checked */
  }
  const names = [kg.tag, kg.version, expandTemplate("{sqliteNumeric}", String(kg.version))]
    .filter((t) => isText(t) && !/\{/.test(t))
    .map((t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pinned =
    /(?:^|\/)[a-f0-9]{40}(?:\/|$)/.test(path) ||
    names.some((t) => new RegExp(`(?:^|[^A-Za-z0-9.])${t}(?![0-9])`).test(path));
  if (!pinned) return `"knownGood.url" must name its commit, tag or version`;
  return "";
}

/** Why a row of a data file is not usable, or "" when it is. */
function rowProblem(row) {
  if (!isPlainObject(row)) return "is not an object";
  if (!TOOL_HOMES.includes(row.home)) return `"home" must be one of ${TOOL_HOMES.join(", ")}`;
  if (!Array.isArray(row.sources) || !row.sources.length)
    return `"sources" must list at least one source`;
  for (const [i, spec] of row.sources.entries()) {
    const why = sourceProblem(spec);
    if (why) return `source ${i + 1} ${why}`;
  }
  if (row.download !== undefined) {
    const d = row.download;
    if (!isPlainObject(d)) return `"download" is not an object`;
    // A row may carry only how it is unpacked (the installer address comes from a vendor feed).
    if (d.urlTemplate !== undefined) {
      try {
        httpsUrl(String(d.urlTemplate).replace(/\{\w+\}/g, "x"));
      } catch {
        return `"download.urlTemplate" must be a plain https address`;
      }
    }
    // A second road to the same file: https templates with the same fields; the one digest covers every road.
    if (d.mirrors !== undefined) {
      if (!Array.isArray(d.mirrors) || d.mirrors.some((m) => typeof m !== "string"))
        return `"download.mirrors" must be a list of https addresses`;
      if (d.mirrors.length && d.urlTemplate === undefined)
        return `"download.mirrors" needs a "download.urlTemplate" to be a second road to`;
      for (const m of d.mirrors) {
        try {
          httpsUrl(m.replace(/\{\w+\}/g, "x"));
        } catch {
          return `"download.mirrors" must be a list of plain https addresses`;
        }
        if (m === d.urlTemplate) return `"download.mirrors" lists the primary address again`;
      }
    }
    if (d.tagDefault !== undefined) {
      const sample = isText(d.tagDefault) ? expandTemplate(d.tagDefault, "1.0.0") : "";
      if (!TAG_TEXT.test(sample))
        return `"download.tagDefault" must be a plain tag template like v{version}.windows.1`;
    }
    if (d.digestAlgo !== undefined && !Object.hasOwn(DIGEST_LENGTH, d.digestAlgo))
      return `"download.digestAlgo" must be one of ${Object.keys(DIGEST_LENGTH).join(", ")}`;
    // `archive` is absent for a plain file (a model weight); when present it names how the file is unpacked.
    if (d.archive !== undefined && !TOOL_ARCHIVES.includes(d.archive))
      return `"download.archive" must be one of ${TOOL_ARCHIVES.join(", ")}`;
    if (d.digestUrl !== undefined) {
      try {
        httpsUrl(String(d.digestUrl).replace(/\{\w+\}/g, "x"));
      } catch {
        return `"download.digestUrl" must be a plain https address`;
      }
    }
    if (d.digestPath !== undefined && !isText(d.digestPath))
      return `"download.digestPath" must be text`;
    if (d.digestRule !== undefined && d.digestRule !== "product-line")
      return `"download.digestRule" can only be "product-line"`;
    if (d.digestRule !== undefined && d.digestUrl === undefined)
      return `"download.digestRule" needs "download.digestUrl"`;
  }
  for (const field of ["homeReason", "silentInstall", "checked", "singleSourceReason"]) {
    if (row[field] !== undefined && typeof row[field] !== "string")
      return `"${field}" must be text`;
  }
  if (row.notifyOnly !== undefined && typeof row.notifyOnly !== "boolean")
    return `"notifyOnly" must be true or false`;
  if (row.signer !== undefined && !(isText(row.signer) && row.signer.length <= 200))
    return `"signer" must be the publisher's certificate name or a 40-hex thumbprint`;
  if (row.allowUnsigned !== undefined) {
    if (row.allowUnsigned !== true) return `"allowUnsigned" can only be true`;
    if (!isText(row.allowUnsignedReason))
      return `"allowUnsigned" needs "allowUnsignedReason": why this vendor ships it unsigned`;
  }
  if (row.checked !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(row.checked))
    return `"checked" must be a date like 2026-11-27`;
  if (row.compare !== undefined && !COMPARE_KINDS.includes(row.compare))
    return `"compare" must be one of ${COMPARE_KINDS.join(", ")}`;
  for (const field of ["floor", "cap", "capReason"]) {
    if (row[field] !== undefined && !isText(row[field])) return `"${field}" must be text`;
  }
  if (row.cap !== undefined && !isText(row.capReason))
    return `"cap" needs "capReason": why a newer version is held back`;
  if (row.maxBytes !== undefined && !(Number.isInteger(row.maxBytes) && row.maxBytes > 0))
    return `"maxBytes" must be a positive whole number of bytes`;
  if (row.licence !== undefined && !isText(row.licence)) return `"licence" must be text`;
  if (row.onDemand !== undefined && typeof row.onDemand !== "boolean")
    return `"onDemand" must be true or false`;
  if (row.allowPrerelease !== undefined && typeof row.allowPrerelease !== "boolean")
    return `"allowPrerelease" must be true or false`;
  if (row.verify !== undefined) {
    const publisher = row.verify?.authenticode?.publisher;
    if (!isPlainObject(row.verify) || !isText(publisher))
      return `"verify" must be { "authenticode": { "publisher": "<certificate name>" } }`;
    if (row.verify.expiredCertOk !== undefined && row.verify.expiredCertOk !== true)
      return `"verify.expiredCertOk" can only be true`;
  }
  if (row.knownGood !== undefined) {
    const why = knownGoodProblem(row.knownGood, { hosts: row.hosts });
    if (why) return why;
  }
  if (
    row.hosts !== undefined &&
    !(
      Array.isArray(row.hosts) &&
      row.hosts.every((h) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(String(h)))
    )
  )
    return `"hosts" must be a list of host names`;
  return "";
}

/**
 * One data file as plain rows. Never throws: a bad file or row becomes a plain message in `errors` and that row is
 * left out; the rest of the file still loads. `warnings` lists fields nobody reads (a likely typo).
 */
function validateToolSourceFile(doc, file = "file") {
  const rows = {};
  const errors = [];
  const warnings = [];
  if (!isPlainObject(doc) || doc.version !== 1 || !isPlainObject(doc.rows)) {
    errors.push(`${file}: must be {"version": 1, "rows": {...}}`);
    return { rows, errors, warnings };
  }
  for (const [id, row] of Object.entries(doc.rows)) {
    const why = rowProblem(row);
    if (why) {
      errors.push(`${file}: row "${id}" ${why}`);
      continue;
    }
    for (const field of Object.keys(row))
      if (!KNOWN_ROW_FIELDS.has(field))
        warnings.push(`${file}: row "${id}" has an unused field "${field}"`);
    // Without a digest source the file may be announced ("update available"), never installed from this row.
    if (row.download?.urlTemplate && !row.download.digestUrl && row.notifyOnly !== true)
      warnings.push(
        `${file}: row "${id}" has no digest source: it is not installable, only a notice`,
      );
    rows[id] = row;
  }
  return { rows, errors, warnings };
}

/**
 * The placeholders a data row may carry, resolved from config/toolchain-versions.json at load time so no row types a
 * Node line or a Python series. `{nodeLine}` is the Node line ("26"); `{pythonMinor}` the series every kernel package fits
 * (scripts/python-fit.cjs: the kept answer under the FRIDAY root, else `pythonFallback`), `{pythonMinorRe}` the same as a
 * regular-expression text (`3\.14`), `{pythonMinorDigits}` as "314", `{pythonMinors}` every allowed series as one
 * expression (`3\.(?:14|13|12)`); an array element that is exactly `"{pythonPrefer}"` becomes the allowed series, newest
 * first. Pure: `options.tokens` is returned as given; else `options.versions` (a config object), `options.root` and
 * `options.fit` feed the toolchain-pack policy (the config file, the process data root and the kept answer when absent).
 */
function toolSourceTokens(options = {}) {
  if (options.tokens && typeof options.tokens === "object") return options.tokens;
  const pack = require("./toolchain-pack.cjs");
  let root = options.root;
  if (root === undefined) {
    try {
      root = pack.defaultRoot();
    } catch {
      root = "";
    }
  }
  const policy = pack.versionPolicy(options.versions, { root, fit: options.fit });
  const minor = policy.pythonChosen;
  const second = (value) => String(value).split(".")[1] || "";
  return {
    nodeLine: policy.nodeLine,
    pythonMinor: minor,
    pythonMinorRe: String(minor).replace(/\./g, "\\."),
    pythonMinorDigits: String(minor).replace(/\D/g, ""),
    pythonMinors: `3\\.(?:${policy.pythonPrefer.map(second).join("|")})`,
    pythonPrefer: policy.pythonPrefer,
  };
}

const TOKEN_TEXT = /\{(nodeLine|pythonMinorRe|pythonMinorDigits|pythonMinors|pythonMinor)\}/g;

/** One value of a data row with the placeholders of `toolSourceTokens` filled in; any other `{text}` stays as it is. */
function fillTokens(value, tokens) {
  if (typeof value === "string")
    return value.replace(TOKEN_TEXT, (_m, name) => String(tokens[name] ?? `{${name}}`));
  if (Array.isArray(value))
    return value.flatMap((item) =>
      item === "{pythonPrefer}" && Array.isArray(tokens.pythonPrefer)
        ? tokens.pythonPrefer
        : [fillTokens(item, tokens)],
    );
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillTokens(v, tokens)]));
  return value;
}

/** The folder of data files: next to the app when packaged, in the checkout in development. */
function defaultToolSourcesDir() {
  try {
    return require("./resource-paths.cjs").resolveResourceDir("config/tool-sources");
  } catch {
    return null;
  }
}

const toolSourcesCache = new Map();
const clearToolSources = () => toolSourcesCache.clear();

/**
 * Every row of `config/tool-sources/*.json`: `{ rows: { id: row }, errors, warnings, files }`. A missing folder is an
 * empty set; a file that cannot be read or parsed is one error. Rows with the same id in two files: the file that
 * sorts first wins and the second is reported. Read once per folder (`clearToolSources` forgets).
 */
function loadToolSources({
  dir = defaultToolSourcesDir(),
  fs: fsApi = nodeFs,
  ...tokenOptions
} = {}) {
  const tokens = toolSourceTokens(tokenOptions);
  const key = `${String(dir || "")}|${JSON.stringify(tokens)}`;
  if (toolSourcesCache.has(key)) return toolSourcesCache.get(key);
  const out = { rows: {}, errors: [], warnings: [], files: [] };
  let names = [];
  try {
    names = dir
      ? fsApi
          .readdirSync(dir)
          .filter((n) => n.endsWith(".json"))
          .sort()
      : [];
  } catch {
    names = [];
  }
  for (const name of names) {
    out.files.push(name);
    let doc;
    try {
      doc = JSON.parse(fsApi.readFileSync(nodePath.join(dir, name), "utf8"));
    } catch (error) {
      out.errors.push(`${name}: cannot be read as JSON (${shortError(error)})`);
      continue;
    }
    const got = validateToolSourceFile(doc, name);
    out.errors.push(...got.errors);
    out.warnings.push(...got.warnings);
    for (const [id, row] of Object.entries(got.rows)) {
      if (Object.hasOwn(out.rows, id))
        out.errors.push(`${name}: row "${id}" is already defined in an earlier file`);
      else out.rows[id] = fillTokens(row, tokens);
    }
  }
  toolSourcesCache.set(key, out);
  return out;
}

const sourcesOf = (options) => options?.toolSources || loadToolSources();

/** What a data file says about one row (home, download, silentInstall, notifyOnly, ...), or null when it has none. */
function rowSpec(id, options = {}) {
  const row = sourcesOf(options).rows[id];
  if (!row) return null;
  return {
    home: row.home,
    homeReason: row.homeReason || "",
    download: row.download || null,
    silentInstall: row.silentInstall || "",
    notifyOnly: row.notifyOnly === true,
    checked: row.checked || "",
    singleSourceReason: row.singleSourceReason || "",
    signer: row.signer || "",
    allowUnsigned: row.allowUnsigned === true,
    allowUnsignedReason: row.allowUnsignedReason || "",
    sources: row.sources,
    hosts: Array.isArray(row.hosts) ? row.hosts.map(String) : [],
  };
}

/** The home a tool row declares itself, else its data file does (`friday-root`, `machine`, `npm-global`), else null. */
function declaredHome(tool, options = {}) {
  if (!tool) return null;
  if (TOOL_HOMES.includes(tool.home)) return tool.home;
  return tool.id ? (rowSpec(tool.id, options)?.home ?? null) : null;
}

/** `{v}`, `{version}`, `{tag}`, `{fileVersion}`, `{versionNoDots}`, `{major}`, `{minor}`, `{majorMinor}`, `{patch}`, `{sqliteNumeric}` and any `extra` filled into a template. */
function expandTemplate(template, version, extra = {}) {
  const parts = String(version).split(".");
  // `{tag}` is the release tag as the source published it; `{fileVersion}` is how Git for Windows spells that build in
  // a file name (`v2.56.1.windows.2` -> 2.56.1.2, and the first build `windows.1` -> 2.56.1). With no tag both stay
  // open (`{tag}`) or fall back to the version, so an address that needs the tag is refused, never guessed.
  const tag = extra.tag ? String(extra.tag) : "";
  const build = /^v?(\d+(?:\.\d+)*)\.windows\.(\d+)$/.exec(tag);
  const fileVersion = build ? (build[2] === "1" ? build[1] : `${build[1]}.${build[2]}`) : version;
  const vars = {
    ...(tag ? { tag } : {}),
    fileVersion,
    v: version,
    version,
    major: parts[0] ?? "",
    minor: parts[1] ?? "",
    majorMinor: parts.slice(0, 2).join("."),
    patch: parts[2] ?? "",
    versionNoDots: String(version).replace(/\./g, ""),
    // SQLite names its files by number: 3.54.1 is 3540100 (major*1000000 + minor*10000 + patch*100).
    sqliteNumeric: String(
      (Number(parts[0]) || 0) * 1000000 +
        (Number(parts[1]) || 0) * 10000 +
        (Number(parts[2]) || 0) * 100,
    ),
    ...extra,
  };
  return String(template).replace(/\{(\w+)\}/g, (m, k) =>
    Object.hasOwn(vars, k) ? String(vars[k]) : m,
  );
}

/** The digest in a document: `sha256:` / `sha512:` prefixes and case ignored. */
const bareDigest = (value) =>
  String(value ?? "")
    .replace(/^sha\d+:/i, "")
    .trim()
    .toLowerCase();

/** The hash of `file` in a `hash  filename` list, else the first hex token of the right length in a plain text. */
function digestFromText(text, file, length) {
  const token = new RegExp(`^([a-f0-9]{${length}})(?:\\s+\\*?(.+?))?\\s*$`, "i");
  // BSD style (`SHA2-256(file)= hex`, exiftool.org): a line that names its file counts only for that file.
  const bsd = new RegExp(`^SHA-?(?:2-)?\\d*\\s*\\((.+)\\)\\s*=\\s*([a-f0-9]{${length}})\\s*$`, "i");
  let first = "";
  for (const line of String(text || "").split(/\r?\n/)) {
    const named = bsd.exec(line.trim());
    if (named) {
      if (file && named[1] === file) return named[2].toLowerCase();
      continue;
    }
    const m = token.exec(line.trim());
    // A list may name the file under the folder it was built in (`Packages/<build>/<file>`, Graphviz): the last part counts.
    if (
      m &&
      file &&
      (m[2] === file ||
        String(m[2] || "")
          .split("/")
          .pop() === file)
    )
      return m[1].toLowerCase();
    const loose = new RegExp(`(?:^|[^a-f0-9])([a-f0-9]{${length}})(?![a-f0-9])`, "i").exec(line);
    if (!first && loose && !m?.[2]) first = loose[1].toLowerCase();
  }
  return first;
}

/** Registries run by volunteers: their digests are a cross-check, never the only gate of an install. */
const isScoopUrl = (raw) => {
  try {
    const u = new URL(String(raw).replace(/\{\w+\}/g, "x"));
    return u.hostname === "raw.githubusercontent.com" && u.pathname.startsWith("/ScoopInstaller/");
  } catch {
    return false;
  }
};
const COMMUNITY_HOSTS = new Set(["community.chocolatey.org", "formulae.brew.sh", "endoflife.date"]);
const isCommunityUrl = (raw) => {
  if (isScoopUrl(raw)) return true;
  try {
    return COMMUNITY_HOSTS.has(new URL(String(raw).replace(/\{\w+\}/g, "x")).hostname);
  } catch {
    return false;
  }
};

/** A Scoop manifest only counts when its `version` and its 64-bit (or only) file are the ones being downloaded. */
function assertScoopManifest(doc, version, url) {
  const bare = (u) => String(u).split("#")[0].trim().toLowerCase();
  if (String(doc?.version ?? "").replace(/^v(?=\d)/, "") !== String(version))
    throw new Error(
      `the Scoop manifest is for ${String(doc?.version).slice(0, 30)}, not ${version}`,
    );
  const listed = [doc?.architecture?.["64bit"]?.url ?? doc?.url].flat().filter(Boolean);
  if (!listed.some((u) => bare(u) === bare(url)))
    throw new Error("the Scoop manifest names another file than the one being downloaded");
}

/**
 * The file an address names: its last path segment, or the one before it when that is `download` (SourceForge's
 * `.../files/<file>/download`), so a digest list is searched for the real file name.
 */
function fileNameOfUrl(raw) {
  const parts = String(raw || "")
    .split(/[?#]/)[0]
    .split("/")
    .filter(Boolean);
  const last = parts.pop() || "";
  const name = /^download$/i.test(last) && parts.length > 1 ? parts.pop() || last : last;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/**
 * The file URL and its digest for one version of a row's `download`. The digest comes from `digestUrl`: a JSON
 * document read with `digestPath` (an API, a scoop manifest), a `hash  filename` list, or a plain text whose first hex
 * token of the right length is the digest. `digestAlgo` is sha256 (default) or sha512. With no digest source, or no
 * digest found, the answer is `{ ok: false }` and nothing may be installed from it. `sha256` is set only for sha256.
 * A digest that only a community registry (Scoop, Chocolatey, Homebrew) holds carries `community: true`: a Scoop
 * manifest must name this version and this file, and the caller needs a signature check, not the digest, to install.
 */
async function resolveDownloadDigest(download, version, options = {}) {
  const { fetchImpl = fetchCompat, timeout = SOURCE_TIMEOUT_MS } = options;
  const redirectHosts = [options.hosts, download?.hosts]
    .flat()
    .filter((h) => typeof h === "string");
  try {
    const v = sanitizeVersion(version);
    if (!download?.urlTemplate) throw new Error("the row has no download address");
    // The tag the source answered, else the row's own default for it; it ends up in an address, so it is plain text.
    const rawTag =
      options.tag || (download.tagDefault ? expandTemplate(download.tagDefault, v) : "");
    if (rawTag && !TAG_TEXT.test(rawTag)) throw new Error("the release tag is not a plain tag");
    const tagVars = rawTag ? { tag: rawTag } : {};
    if (download.digestRule === "product-line")
      return await productLineDigest(download, v, tagVars, { fetchImpl, timeout, redirectHosts });
    const url = httpsUrl(expandTemplate(download.urlTemplate, v, tagVars));
    if (/\{\w+\}/.test(url)) throw new Error("the download address still has an unfilled field");
    // Each mirror fills the same fields; one with a field left open is dropped, never sent.
    const mirrors = [];
    for (const m of Array.isArray(download.mirrors) ? download.mirrors : []) {
      const filled = expandTemplate(m, v, tagVars);
      if (/\{\w+\}/.test(filled) || filled === url || mirrors.includes(filled)) continue;
      mirrors.push(httpsUrl(filled));
    }
    const base = { url, mirrors };
    if (!download.digestUrl)
      return {
        ok: false,
        ...base,
        error: "no digest source is listed for this file; it may only notify",
      };
    const algo = download.digestAlgo || "sha256";
    const length = DIGEST_LENGTH[algo];
    if (!length) throw new Error(`the digest kind "${algo}" is not supported`);
    const file = fileNameOfUrl(url);
    const digestUrl = httpsUrl(expandTemplate(download.digestUrl, v, { file, ...tagVars }));
    const got = await httpGet(digestUrl, {
      fetchImpl,
      timeout,
      headers: PAGE_HEADERS,
      redirectHosts,
    });
    const community = isCommunityUrl(digestUrl);
    let doc = null;
    if (download.digestPath || isScoopUrl(digestUrl)) doc = parseJson(got.text, hostOf(digestUrl));
    // A registry kept by volunteers is a second opinion: its manifest must describe this very version and file.
    if (isScoopUrl(digestUrl)) assertScoopManifest(doc, v, url);
    const digest = download.digestPath
      ? bareDigest(queryJsonPath(doc, expandTemplate(download.digestPath, v, { file, ...tagVars })))
      : digestFromText(got.text, file, length);
    if (!new RegExp(`^[a-f0-9]{${length}}$`).test(digest)) {
      // A list that holds only the current release (php.net) while a lagging source named the release before it: said
      // with the version the list does hold, so the caller can ask for that one instead of failing blind.
      const held = newerListedVersion(got.text, file, v);
      if (held) {
        const failure = new Error(
          `the vendor list holds only ${held} (newer than ${v}, the version the source answered), so it has no digest for ${file}`,
        );
        failure.listVersion = held;
        throw failure;
      }
      throw new Error("the digest source has no digest of the right kind for this file");
    }
    return {
      ok: true,
      ...base,
      algo,
      digest,
      ...(algo === "sha256" ? { sha256: digest } : {}),
      ...(community ? { community: true } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: shortError(error),
      ...(error && error.listVersion ? { listVersion: String(error.listVersion) } : {}),
    };
  }
}

/**
 * The highest version, newer than `version`, that a digest list names for the same file shape (the file name with the
 * version replaced), or "" when it names none. Used only to say why a list has no line for the version asked for.
 */
function newerListedVersion(text, file, version) {
  if (!file || !version || !file.includes(version)) return "";
  const escape = (part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const shape = new RegExp(file.split(version).map(escape).join("([0-9][0-9A-Za-z.]*)"), "g");
  let best = "";
  for (const m of String(text || "")
    .slice(0, REGEX_TEXT_CAP)
    .matchAll(shape)) {
    const found = m[1].replace(/\.$/, "");
    if (compareVersions(found, version) > 0 && (!best || compareVersions(found, best) > 0))
      best = found;
  }
  return best;
}

/**
 * The digest of a file on a page that prints one `PRODUCT,<version>,<folder>/<file>,<size>,<hex>` line per file
 * (sqlite.org/download.html, SHA3-256). Only the line naming this exact file and this exact version counts, never the
 * first hex on the page (it belongs to another file); its folder (the year on sqlite.org) fills the open part of the
 * address, which must still fit the row's template. `{ ok, url, algo, digest, bytes }`; throws when no line fits.
 */
async function productLineDigest(
  download,
  version,
  tagVars,
  { fetchImpl, timeout, redirectHosts },
) {
  const template = expandTemplate(download.urlTemplate, version, tagVars);
  const file = template.split("/").pop() || "";
  if (!file || /\{\w+\}/.test(file)) throw new Error("the file name still has an unfilled field");
  const algo = download.digestAlgo || "sha3-256";
  const length = DIGEST_LENGTH[algo];
  if (!length) throw new Error(`the digest kind "${algo}" is not supported`);
  const digestUrl = httpsUrl(expandTemplate(download.digestUrl, version, tagVars));
  const got = await httpGet(digestUrl, {
    fetchImpl,
    timeout,
    headers: PAGE_HEADERS,
    redirectHosts,
  });
  const lineRe = new RegExp(
    `^PRODUCT,([^,]+),([0-9A-Za-z._/-]+),(\\d+),([a-f0-9]{${length}})$`,
    "i",
  );
  let hit = null;
  for (const raw of String(got.text || "").split(/\r?\n/)) {
    const m = lineRe.exec(raw.trim());
    if (!m || m[1] !== version || m[2].split("/").pop() !== file) continue;
    if (hit && hit[4].toLowerCase() !== m[4].toLowerCase())
      throw new Error("the page names this file twice with different digests");
    hit = m;
  }
  if (!hit) throw new Error(`the digest page has no PRODUCT line for ${file} ${version}`);
  if (hit[2].split("/").includes(".."))
    throw new Error("the PRODUCT line names a path that is not plain");
  const url = httpsUrl(new URL(hit[2], digestUrl).href);
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const shape = new RegExp(
    `^${template
      .split(/\{\w+\}/)
      .map(esc)
      .join("[0-9A-Za-z._-]+")}$`,
  );
  if (!shape.test(url)) throw new Error("the PRODUCT line names another address than the row's");
  const digest = hit[4].toLowerCase();
  return {
    ok: true,
    url,
    mirrors: [],
    algo,
    digest,
    bytes: Number(hit[3]) || 0,
    ...(algo === "sha256" ? { sha256: digest } : {}),
  };
}

/**
 * The source list for a catalogue row: its own `sources` when it names them; else the sources of its data file
 * (`config/tool-sources`); else built from the registry it already records (`latest: { kind, ref }`). Then a vendor
 * feed when there is one (unless the file already lists it), then its pin.
 */
function chainFor(row, { platform, toolSources } = {}) {
  if (Array.isArray(row?.sources) && row.sources.length) return row.sources;
  const out = [];
  const latest = row?.latest;
  const plat = platform || row?.platform || null;
  const plain = (extra = {}) => ({ ...(plat ? { platform: plat } : {}), ...extra });
  const filed = row?.id ? sourcesOf({ toolSources }).rows[row.id] : null;
  if (filed) {
    out.push(...filed.sources.map((s) => ({ ...s })));
  } else if (latest?.kind === "pypi") {
    out.push(
      { kind: "pypi-json", pkg: latest.ref, ...plain() },
      { kind: "pypi-simple", pkg: latest.ref, ...plain() },
    );
  } else if (latest?.kind === "github") {
    const strip = latest.strip ? { strip: latest.strip } : {};
    out.push(
      { kind: "github-api", repo: latest.ref, ...strip },
      { kind: "github-atom", repo: latest.ref, ...strip },
    );
  } else if (latest?.kind === "npm") {
    out.push({ kind: "npm", pkg: latest.ref }, { kind: "npm-mirror", pkg: latest.ref });
  } else if (latest?.kind === "hf") {
    out.push({ kind: "hf-api", repo: latest.ref });
  }
  if (row?.id && hasFeed(row.id) && !out.some((x) => x.kind === "feed" && x.id === row.id))
    out.push({ kind: "feed", id: row.id });
  if (row?.pinnedLatest?.version) out.push({ kind: "pinned", ...row.pinnedLatest });
  return out;
}

/** Archives whose Windows signature can be checked after the download (Authenticode). */
const SIGNED_ARCHIVES = new Set(["exe", "msi", "msix"]);
/** One silent-install argument: letters, digits and `_ . : = + , / \\ -` only; no quote, redirect, pipe or variable. */
const SILENT_ARG = /^[A-Za-z0-9_.:=+,!/\\-]+$/;

/**
 * The silent-install switches of a row as an argument list (never one command line): the words after the program
 * name, each limited to `SILENT_ARG` after `{version}` and friends are filled. `null` when the text is empty or any
 * word is not plain (a `<dir>` placeholder, a `&`, a quote): then nothing is composed and nothing runs.
 */
function silentArgv(text, version) {
  // The program name may be quoted (it holds spaces); it is dropped, only the words after it are kept.
  const rest = String(text ?? "")
    .trim()
    .replace(/^"[^"]*"\s*/, "x ");
  const words = rest
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => expandTemplate(w, version));
  if (!words.length) return null;
  const args = /^[/-]/.test(words[0]) ? words : words.slice(1);
  if (!args.length || args.length > 16) return null;
  return args.every((a) => SILENT_ARG.test(a)) ? args : null;
}

/**
 * Whether a row's own download can start an install, without any network: `{ installable, reason }`. It needs an
 * address, a digest source (not only a community registry, unless the archive is signed), and for an `.exe` or
 * `.msix` plain silent switches. A row that is not installable may still say "update available".
 */
function downloadReadiness(spec) {
  const d = spec?.download;
  if (!d?.urlTemplate) return { installable: false, reason: "no download address" };
  if (spec.notifyOnly) return { installable: false, reason: "bundled: shows a newer version only" };
  if (!d.digestUrl) return { installable: false, reason: "no digest source is listed" };
  if (isCommunityUrl(d.digestUrl) && !SIGNED_ARCHIVES.has(d.archive))
    return { installable: false, reason: "only a community registry lists a digest" };
  // A digest only a community registry holds is backed by the publisher's signature, and the row must name that
  // publisher: any valid signature from anybody would pass otherwise.
  if (isCommunityUrl(d.digestUrl) && !spec.signer)
    return {
      installable: false,
      reason: "only a community registry lists a digest and the row names no signer",
    };
  if (d.archive === "exe" && !silentArgv(spec.silentInstall, "1.0"))
    return { installable: false, reason: "no plain silent-install switches" };
  return { installable: true, reason: "" };
}

/**
 * The verified download of one row's newest version from its data file: the version from the row's source chain
 * (stored answer when offline), the address from `download.urlTemplate`, the digest from `digestUrl` (read again, never
 * the cache), and the catalogue's pin must agree for the same version. Never installs anything; the caller downloads
 * the candidate with `downloadVerified`. `{ ok: false }` always says why, and `notifyOnly` rows never plan.
 *
 * options: { toolSources, sources (the chain; default chainFor), store, fetchImpl, now, pin: { version, sha256 } }
 */
async function planRowDownload(rowId, options = {}) {
  const spec = rowSpec(rowId, options);
  if (!spec?.download?.urlTemplate)
    return { ok: false, error: "the row has no download address in its data file" };
  if (spec.notifyOnly)
    return { ok: false, notifyOnly: true, error: "bundled: shows a newer version only" };
  const ready = downloadReadiness(spec);
  if (!ready.installable) return { ok: false, notifyOnly: true, error: ready.reason };
  const sources = options.sources || chainFor({ id: rowId }, { toolSources: options.toolSources });
  const answer = await resolveLatest(rowId, sources, {
    store: options.store,
    fetchImpl: options.fetchImpl,
    now: options.now,
    offline: options.offline,
  });
  if (!answer.ok) return { ok: false, error: answer.error };
  let version;
  try {
    version = sanitizeVersion(answer.version);
  } catch (error) {
    return { ok: false, error: shortError(error) };
  }
  const got = await resolveDownloadDigest(spec.download, version, {
    fetchImpl: options.fetchImpl,
    hosts: spec.hosts,
    ...(answer.tag ? { tag: String(answer.tag) } : {}),
  });
  if (!got.ok) return { ok: false, version, notifyOnly: true, error: got.error };
  if (got.community && !SIGNED_ARCHIVES.has(spec.download.archive))
    return {
      ok: false,
      version,
      notifyOnly: true,
      error: "only a community registry lists this file's digest; it may only notify",
    };
  const agreed = agreeOnDigest(options.pin, { version, sha256: got.sha256 });
  if (!agreed.ok) return { ok: false, version, error: agreed.error };
  // A digest read from the data file's own digest source, agreeing with the pin: this version is known good.
  if (!got.community) options.store?.markVerified?.(rowId, version);
  const archive = spec.download.archive || "";
  let args = null;
  if (archive === "exe") {
    args = silentArgv(spec.silentInstall, version);
    if (!args) return { ok: false, version, error: "the row has no plain silent-install switches" };
  }
  return {
    ok: true,
    version,
    url: got.url,
    mirrors: got.mirrors || [],
    algo: got.algo,
    digest: got.digest,
    ...(got.sha256 ? { sha256: got.sha256 } : {}),
    archive,
    home: spec.home,
    source: hostOf(got.url),
    ...(args ? { args } : {}),
    ...(got.community ? { community: true, needsSignature: true } : {}),
    ...(spec.signer ? { signer: String(spec.signer) } : {}),
    ...(spec.allowUnsigned === true ? { allowUnsigned: true } : {}),
  };
}

/**
 * Whether and when to ask the feeds again. Pure: the caller owns the clock, the jitter and the network state.
 * Daily (24 h) with a start delay under a minute so a fleet never asks at once; privacy and offline keep to the cache;
 * a manual refresh is immediate but not more often than once a minute.
 */
function planFeedRefresh({
  trigger = "startup",
  ageMs = null,
  jitterMs = 0,
  privacy = false,
  online = true,
  sinceManualMs = null,
} = {}) {
  const manual = trigger === "manual" || trigger === "foreground";
  if (privacy)
    return { refresh: false, delayMs: 0, reason: "privacy mode keeps the cached versions" };
  if (online === false)
    return {
      refresh: false,
      delayMs: 0,
      reason: "offline: the cached versions are shown, marked stale",
    };
  if (manual) {
    const since = Number(sinceManualMs);
    if (sinceManualMs !== null && Number.isFinite(since) && since >= 0 && since < MANUAL_MIN_MS) {
      return {
        refresh: false,
        delayMs: 0,
        retryInMs: MANUAL_MIN_MS - since,
        reason: "refreshed a moment ago; wait before asking again",
      };
    }
    return { refresh: true, delayMs: 0, reason: "the owner asked for a refresh" };
  }
  const age = Number(ageMs);
  if (ageMs !== null && Number.isFinite(age) && age < FEED_FRESH_MS) {
    return { refresh: false, delayMs: 0, reason: "the versions were checked within 24 hours" };
  }
  return {
    refresh: true,
    delayMs: Math.abs(Number(jitterMs) || 0) % 60_000,
    reason: "the versions are missing or older than 24 hours",
  };
}

/* ------------------------------------------------------- digest checks */

/** A digest the vendor published, as `{ algo, hex }`: 64 hex is SHA-256, 128 hex is SHA-512, anything else is none. */
function digestParts(value) {
  const hex = String(value ?? "")
    .replace(/^sha(?:256|512):/i, "")
    .trim()
    .toLowerCase();
  if (/^[a-f0-9]{64}$/.test(hex)) return { algo: "sha256", hex };
  if (/^[a-f0-9]{128}$/.test(hex)) return { algo: "sha512", hex };
  return null;
}

/** SHA-256 or SHA-512 of a file against the digest the vendor published (prefix and case ignored; the length says which). */
function verifyFile(file, expected, { fs: fsApi = nodeFs } = {}) {
  const want = digestParts(expected);
  if (!want)
    return Promise.resolve({ ok: false, error: "no SHA-256 or SHA-512 digest to check against" });
  const label = want.algo === "sha256" ? "SHA-256" : "SHA-512";
  return new Promise((resolve) => {
    const hash = nodeCrypto.createHash(want.algo);
    const stream = fsApi.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", () =>
      resolve({ ok: false, error: "the downloaded file could not be read" }),
    );
    stream.on("end", () => {
      const actual = hash.digest("hex");
      resolve(
        actual === want.hex
          ? { ok: true, actual, algo: want.algo }
          : { ok: false, actual, algo: want.algo, error: `${label} digest mismatch` },
      );
    });
  });
}

/**
 * Download one file from the first candidate that delivers exactly the published digest. A candidate is
 * `{ url, sha256 | sha512, source }`; one without a digest is never fetched, a failed fetch moves to the next
 * candidate, and a file that hashes differently is deleted. Nothing is left in place unless the digest matched.
 * The downloader is told the SHA-256 when there is one; a SHA-512 is checked here, after the file arrived.
 */
async function downloadVerified(
  candidates,
  { download, dest, verify = verifyFile, fs: fsApi = nodeFs } = {},
) {
  const failures = [];
  const drop = () => {
    try {
      fsApi.rmSync(dest, { force: true });
    } catch {
      /* nothing to drop */
    }
  };
  for (const c of Array.isArray(candidates) ? candidates : []) {
    const source = c?.source || "unknown";
    const want = digestParts(c?.sha256) || digestParts(c?.sha512);
    if (!c?.url || !want) {
      failures.push({
        source,
        error: "no SHA-256 digest was published for this file; nothing was downloaded",
      });
      continue;
    }
    try {
      await download(c.url, dest, {
        ...(want.algo === "sha256" ? { sha256: want.hex } : { sha512: want.hex }),
        source,
      });
    } catch (error) {
      drop();
      failures.push({ source, error: shortError(error) });
      continue;
    }
    const checked = await verify(dest, want.hex);
    if (checked.ok)
      return {
        ok: true,
        file: dest,
        source,
        algo: want.algo,
        digest: want.hex,
        sha256: want.algo === "sha256" ? want.hex : "",
        failures,
      };
    drop();
    failures.push({
      source,
      error: `${want.algo === "sha256" ? "SHA-256" : "SHA-512"} digest mismatch${checked.actual ? ` (got ${checked.actual.slice(0, 12)}...)` : ""}; the file was discarded`,
    });
  }
  const why = failures.map((f) => `${f.source}: ${f.error}`).join("; ");
  return {
    ok: false,
    error: `no source delivered a verified file (${why || "none listed"})`,
    failures,
  };
}

/** The official digest and the catalogue's pin must agree when they describe the same version. */
function agreeOnDigest(pinned, official) {
  if (!pinned?.sha256 || !official?.sha256 || String(pinned.version) !== String(official.version))
    return { ok: true };
  if (stripSha(pinned.sha256) === stripSha(official.sha256)) return { ok: true };
  return {
    ok: false,
    error: `the vendor's digest for ${official.version} differs from the pinned one; refusing the download`,
  };
}

module.exports = {
  FEEDS,
  TESSERACT_INSTALLER_ARGS,
  TESSERACT_LANGUAGES,
  knownGoodProblem,
  expandTemplate,
  hasFeed,
  feedIds,
  resolveFeed,
  clearFeedCache,
  githubRelease,
  createEtagCache,
  etagCacheFor,
  useEtagRoot,
  feedFailure,
  hashFromSums,
  parseWingetUpgrade,
  wingetTableValue,
  newestAppcastVersion,
  compareDotted,
  // ordered source chains
  FEED_FRESH_MS,
  MANUAL_MIN_MS,
  SOURCE_TIMEOUT_MS,
  compareVersions,
  isNewerVersion,
  createFeedStore,
  storeFor,
  MAX_BODY_BYTES,
  SOURCE_READERS,
  resolveLatest,
  chainFor,
  rowSpec,
  declaredHome,
  loadToolSources,
  toolSourceTokens,
  fillTokens,
  clearToolSources,
  validateToolSourceFile,
  authorisesInstall,
  resolveDownloadDigest,
  fileNameOfUrl,
  digestFromText,
  planRowDownload,
  downloadReadiness,
  silentArgv,
  digestParts,
  isCommunityUrl,
  trustStored,
  sanitizeVersion,
  queryJsonPath,
  planFeedRefresh,
  verifyFile,
  downloadVerified,
  agreeOnDigest,
  parsePypiJson,
  parsePypiSimple,
  parseGithubRelease,
  parseAtomTag,
  isPrereleaseTag,
  atomTags,
  parseExpandedAssets,
  githubWebRelease,
  WEB_FALLBACK_RELEASES,
  githubWebReleases,
  githubWebLatestTag,
  githubWebTags,
  githubWebCommitInfo,
  githubWebRepo,
  atomReleaseEntries,
  defaultGithubGate,
  githubWebCommit,
  retryAfterMs,
  githubGateFor,
  clearGithubNoAnswer,
  gatedFetch,
  githubApiGet,
  resetGithubGates,
  setGithubLimitAnnouncer,
  githubLimitLine,
  githubRateLimited,
  parseGithubList,
  parseHfModel,
  // resolver building blocks (electron/pin-resolver.cjs)
  httpGet,
  httpsUrl,
  isSha,
  stripSha,
  shortError,
  clipWords,
  isNetworkFailure,
  isStableVersion,
  wheelFits,
  compareByKind,
  noMatch,
  COMPARE_KINDS,
};
