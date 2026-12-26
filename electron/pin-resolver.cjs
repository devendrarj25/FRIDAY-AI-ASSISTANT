/**
 * The pin resolver: no version number or hash is written down anywhere in FRIDAY. Every tool, runner, model and
 * package is asked from its official source when it is needed, installed when missing, updated when older, reused
 * (no download at all) when current, and checked against the digest that same source published.
 *
 * It sits on `vendor-sources.cjs` (the readers and the feed answers) and `download-safety.cjs` (the host allow-list):
 * `resolve` says what the newest final version is, `download` fetches that exact versioned address and refuses it
 * unless it is what the source promised, `recordInstall` remembers what was installed. Nothing here throws at a
 * caller: a failure is a plain `{ ok: false, reason }`.
 *
 * Rules that hold for every source (the research's M1-M7):
 *  - the digest comes from the official API of the same source and is compared after the download; a mismatch
 *    deletes the file. With no digest published, the first hash seen for a version is recorded and a different hash
 *    for the same version fails;
 *  - every hop of a download, the final redirect included, is https and on `config/download-hosts.json`;
 *  - the answer is resolved once and the versioned address is downloaded, never a `latest` alias;
 *  - draft, pre-release, yanked, deprecated, rc, alpha, beta, dev and nightly versions are never chosen
 *    (a spec with `allowPrerelease` keeps llama.cpp's build tags, which that project publishes as pre-releases);
 *  - an installer that must be signed is kept only with a valid Authenticode signature of the expected publisher;
 *    off Windows nothing is run and the answer says "unverified on this OS";
 *  - no token or login is read, stored or sent: GitHub is used the way it works without one. The newest release is
 *    asked from api.github.com first (one request per repository per run, conditional with the stored ETag so an
 *    unchanged answer costs no quota); a 403/429 or an empty quota is recorded once as "limited until <reset>"
 *    (`<root>/cache/github-limit.json`, read by every process of the run) and every later GitHub source goes straight
 *    to the github.com pages and the item's other official sources, with no pause and no second ask;
 *  - every resolve and every download leaves one line in `<root>/logs/pin-resolver.jsonl`.
 *
 * Files under the data root: `cache/resolved.json` (the answers, with their ETag, one resolve per tool per run),
 * `cache/pin-stamps.json` (what is installed: version, sha256, the version before), `logs/pin-resolver.jsonl`.
 */
const nodeFs = require("node:fs");
const nodePath = require("node:path");
const nodeCrypto = require("node:crypto");
const vendor = require("./vendor-sources.cjs");
const downloadSafety = require("./download-safety.cjs");
const { fetchCompat } = require("./net-fetch.cjs");
const netCause = require("./net-cause.cjs");

const SCHEMA = 1;
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;
const LOG_LIMIT_BYTES = 2 * 1024 * 1024;
/** The most one download may be when the source gave no size (a row may set `maxBytes` itself). */
const DEFAULT_MAX_BYTES = 8 * 1000 * 1000 * 1000;
// A file this large, from a server that does ranges, is pulled as 8 MB ranges over several connections at once.
const POOL_MIN_BYTES = 24 * 1024 * 1024;
const POOL_CHUNK_BYTES = 8 * 1024 * 1024;
const POOL_CONNECTIONS = 8;
// The write buffer: pieces are gathered up to this size and written while the next ones are read.
const WRITE_BUFFER_BYTES = 1024 * 1024;
/** Sources whose answer is a commit or a digest: compared by equality, never as a version number. */
const COMMIT_KINDS = new Set([
  "hf-api",
  "hf-file",
  "github-commit",
  "github-commit-web",
  "ollama-model",
]);
const OFFLINE_NOTICE = "version not re-checked (offline)";
/** The notice for a source that could not be asked, by its true cause; "offline" only when nothing answered at all. */
const NOTICE_BY_CAUSE = {
  rate: "version not re-checked (the host's request limit was reached; asked again after its reset time)",
  cert: "version not re-checked (certificate not trusted by Node; NODE_USE_SYSTEM_CA=1 uses the Windows store)",
  timeout: "version not re-checked (the host did not answer in time)",
};
const VERSION_TEXT = /^[A-Za-z0-9][A-Za-z0-9._+~:-]{0,127}$/;
const isSha = (value) => /^[a-f0-9]{64}$/.test(String(value ?? ""));

/** The strongest digest in an SRI string (`sha512-<base64> sha1-...`) as `{ algo, hex }`; weak or malformed is null. */
function sriDigest(integrity) {
  const want = { sha512: 64, "sha3-256": 32, sha256: 32 };
  const rank = { sha256: 0, "sha3-256": 1, sha512: 2 };
  let best = null;
  for (const token of String(integrity ?? "").split(/\s+/)) {
    const m = /^(sha512|sha3-256|sha256)-([A-Za-z0-9+/]+={0,2})$/.exec(token);
    const bytes = m ? Buffer.from(m[2], "base64") : null;
    if (!m || !bytes || bytes.length !== want[m[1]]) continue;
    if (!best || rank[m[1]] > rank[best.algo]) best = { algo: m[1], hex: bytes.toString("hex") };
  }
  return best;
}

/** The hashers a download may be checked with: SHA-256 always, SHA-512 or SHA3-256 (sqlite.org) when the vendor publishes only that. */
const HASH_ALGOS = new Set(["sha256", "sha512", "sha3-256"]);
function createHasher(algo) {
  if (!HASH_ALGOS.has(String(algo)))
    throw new Error(`the digest kind "${String(algo).slice(0, 20)}" is not supported`);
  return nodeCrypto.createHash(String(algo));
}
/** The second digest of a streamed file under the name the caller reads: `extraDigest`, and `sha512` for SHA-512. */
const extraSums = (algo, hasher) => {
  if (!hasher) return {};
  const hex = hasher.digest("hex");
  return { extraDigest: hex, ...(algo === "sha512" ? { sha512: hex } : {}) };
};
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const shortError = (error) => vendor.shortError(error);
const policyError = (message, extra = {}) =>
  Object.assign(new Error(message), { policy: true, ...extra });

const compareVersions = (kind, a, b) => vendor.compareByKind(kind, a, b);
const isStableVersion = (version) => vendor.isStableVersion(version);

/* ------------------------------------------------------------------ settings and files */

/**
 * The FRIDAY data root: the one the app has set (friday-paths), else `FRIDAY_ROOT`, else "" (then nothing is stored on
 * disk and every call asks its sources; the command line passes `--root`).
 */
function defaultRoot(env = process.env) {
  try {
    const set = require("./friday-paths.cjs").root();
    if (set) return String(set);
  } catch {
    /* no app paths in this process */
  }
  return env && typeof env.FRIDAY_ROOT === "string" ? env.FRIDAY_ROOT : "";
}

/** The pauses before each extra full pass: `passPausesMs` (a list), else `FRIDAY_RETRY_PAUSE_MS` for both, else 5 s then 20 s. */
function passPausesOf(opts, env) {
  if (Array.isArray(opts.passPausesMs))
    return opts.passPausesMs.map((n) => Math.max(0, Number(n) || 0)).slice(0, 3);
  const raw = env.FRIDAY_RETRY_PAUSE_MS ?? process.env.FRIDAY_RETRY_PAUSE_MS;
  const fixed = Number(raw);
  if (raw !== undefined && Number.isFinite(fixed)) return [Math.max(0, fixed), Math.max(0, fixed)];
  return [5000, 20000];
}

function settings(opts = {}) {
  const env = isObject(opts.env) ? opts.env : process.env;
  const now =
    typeof opts.now === "function"
      ? opts.now
      : Number.isFinite(opts.now)
        ? () => opts.now
        : () => Date.now();
  const root = opts.root !== undefined ? opts.root : defaultRoot(env);
  const fetchImpl = typeof opts.fetchImpl === "function" ? opts.fetchImpl : fetchCompat;
  return {
    env,
    root,
    fetchImpl,
    // A caller that already keeps the run's GitHub gate (toolchain-newest) passes it, so one limit and one "GitHub is
    // not answering" count hold for every read of the run.
    githubGate:
      opts.githubGate && typeof opts.githubGate.noAnswerUntil === "function"
        ? opts.githubGate
        : vendor.githubGateFor(
            root ? nodePath.join(String(root), "cache", "github-limit.json") : "",
            {
              now,
              scope: fetchImpl,
            },
          ),
    now,
    ttlMs: Number.isFinite(opts.ttlMs) ? opts.ttlMs : DEFAULT_TTL_MS,
    offline: opts.offline !== undefined ? Boolean(opts.offline) : env.FRIDAY_OFFLINE === "1",
    refresh:
      opts.refresh !== undefined ? Boolean(opts.refresh) : env.FRIDAY_RESOLVE_REFRESH === "1",
    runId: opts.runId !== undefined ? opts.runId : env.FRIDAY_RUN_ID || null,
    timeout: Number.isFinite(opts.timeout) ? opts.timeout : vendor.SOURCE_TIMEOUT_MS,
    retryPauseMs: Number.isFinite(opts.retryPauseMs) ? opts.retryPauseMs : undefined,
    passPauses: passPausesOf(opts, env),
    installed: opts.installed,
    toolSources: opts.toolSources,
    platform: opts.platform || process.platform,
    run: opts.run,
    verifySignature: opts.verifySignature,
    fsApi: opts.fsApi,
    dest: opts.dest,
    bundle: opts.bundle === true,
  };
}

const fileIn = (root, ...parts) => (root ? nodePath.join(String(root), ...parts) : "");

function readJson(file, fallback) {
  if (!file) return fallback;
  try {
    const parsed = JSON.parse(nodeFs.readFileSync(file, "utf8"));
    return isObject(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* no wait available: the retry loop just spins once more */
  }
}

/** Run `fn` while holding `<file>.lock` (created exclusively; a lock older than 30 s is a dead run's and is taken over). */
function withLock(file, fn) {
  const lock = `${file}.lock`;
  const until = Date.now() + 5000;
  let fd = null;
  try {
    nodeFs.mkdirSync(nodePath.dirname(file), { recursive: true });
  } catch {
    return false;
  }
  for (;;) {
    try {
      fd = nodeFs.openSync(lock, "wx");
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") return false;
      try {
        if (Date.now() - nodeFs.statSync(lock).mtimeMs > 30_000) {
          nodeFs.rmSync(lock, { force: true });
          continue;
        }
      } catch {
        /* the lock vanished: try again */
      }
      if (Date.now() > until) return false;
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    try {
      nodeFs.closeSync(fd);
    } catch {
      /* already closed */
    }
    nodeFs.rmSync(lock, { force: true });
  }
}

function writeJson(file, data) {
  if (!file) return false;
  const tmp = `${file}.${process.pid}.${nodeCrypto.randomBytes(3).toString("hex")}.tmp`;
  try {
    nodeFs.mkdirSync(nodePath.dirname(file), { recursive: true });
    nodeFs.writeFileSync(tmp, JSON.stringify(data));
    // A reader or a scanner may hold the target for a moment on Windows: EPERM is retried, then reported.
    for (let attempt = 0; ; attempt += 1) {
      try {
        nodeFs.renameSync(tmp, file);
        return true;
      } catch (error) {
        if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(error?.code)) throw error;
        sleepSync(20 * (attempt + 1));
      }
    }
  } catch {
    nodeFs.rmSync(tmp, { force: true });
    return false;
  }
}

/** Read-modify-write of one JSON file under its lock: `build(current | null)` returns the document to save (or null for none). False when it could not be saved. */
function updateJson(file, build) {
  if (!file) return false;
  const done = withLock(file, () => {
    const next = build(readJson(file, null));
    return next ? writeJson(file, next) : false;
  });
  return done === true;
}

const cacheFile = (root) => fileIn(root, "cache", "resolved.json");
const stampFile = (root) => fileIn(root, "cache", "pin-stamps.json");
const logFile = (root, name = "pin-resolver.jsonl") => fileIn(root, "logs", name);

function readCache(root) {
  const doc = readJson(cacheFile(root), null);
  return doc?.schema === SCHEMA && isObject(doc.entries) ? doc : { schema: SCHEMA, entries: {} };
}

/* ------------------------------------------------------------------ audit log (M7) */

const SECRET_KEY = /token|authorization|secret|password|credential/i;

function scrub(value, secrets) {
  if (typeof value === "string") {
    let text = value;
    for (const secret of secrets) text = text.split(secret).join("[redacted]");
    return text;
  }
  if (Array.isArray(value)) return value.map((v) => scrub(v, secrets));
  if (isObject(value)) {
    const out = {};
    for (const [key, v] of Object.entries(value))
      if (!SECRET_KEY.test(key)) out[key] = scrub(v, secrets);
    return out;
  }
  return value;
}

/** One JSON line to `<root>/logs/pin-resolver.jsonl` (rotated once at 2 MB). Never throws, never writes a secret. */
function audit(event, opts = {}) {
  const root = opts.root !== undefined ? opts.root : defaultRoot();
  const file = logFile(root);
  if (!file) return false;
  const env = isObject(opts.env) ? opts.env : process.env;
  // A token is never read by FRIDAY; one that sits in the environment is still scrubbed from anything written.
  const secrets = [env.GITHUB_TOKEN].filter((s) => typeof s === "string" && s.length >= 8);
  try {
    nodeFs.mkdirSync(nodePath.dirname(file), { recursive: true });
    try {
      if (nodeFs.statSync(file).size > LOG_LIMIT_BYTES) {
        const older = logFile(root, "pin-resolver.1.jsonl");
        nodeFs.rmSync(older, { force: true });
        nodeFs.renameSync(file, older);
      }
    } catch {
      /* no log yet */
    }
    const line = { at: new Date(Date.now()).toISOString(), ...scrub(event, secrets) };
    nodeFs.appendFileSync(file, `${JSON.stringify(line)}\n`);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ hosts and addresses (M2) */

/** Whether a download address is https, carries no credentials and sits on the allow-list (plus the spec's own hosts). */
function hostAllowed(url, { extraHosts = [], originFamily = "" } = {}) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    downloadSafety.assertAllowedUrl(parsed.href, extraHosts, originFamily);
    return true;
  } catch {
    return false;
  }
}

/** An address that names "whatever is newest" instead of one version: it can change between the resolve and the fetch. */
function isAliasUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    return false;
  }
  const path = url.pathname;
  // aka.ms and go.microsoft.com/fwlink are redirectors that change what they point at (the VC++ redistributable).
  if (url.hostname === "aka.ms") return true;
  if (url.hostname === "go.microsoft.com" && /^\/fwlink/i.test(path)) return true;
  if (/\/releases\/latest(?:\/|$)/i.test(path)) return true;
  if (/\/resolve\/(?:main|master|head)\//i.test(path)) return true;
  if (path.split("/").some((seg) => /^latest(?:-.*)?$/i.test(seg))) return true;
  if (url.hostname === "raw.githubusercontent.com") {
    const ref = path.split("/")[3] || "";
    return !/^[a-f0-9]{40}$/i.test(ref);
  }
  return false;
}

/* ------------------------------------------------------------------ stamps */

/** What is installed for a tool, as recorded by `recordInstall`, or null. */
function stampOf(id, { root } = {}) {
  const base = root !== undefined ? root : defaultRoot();
  const doc = readJson(stampFile(base), null);
  const stamp = doc?.schema === SCHEMA && isObject(doc.stamps) ? doc.stamps[String(id)] : null;
  return isObject(stamp) ? stamp : null;
}

/** A file touched later than its stamp plus this is not trusted by the stamp (a clock written a moment apart). */
const STAMP_SLACK_MS = 2000;
/** A stamp dated later than this past "now" cannot be true: it vouches for nothing. */
const STAMP_FUTURE_MS = 5 * 60 * 1000;

/**
 * Does the install record of `id` vouch for the file at `file` with no new hash? True when the stamp holds the wanted
 * `version` (and `sha256`, `bytes` when given), names this very path, and the file is the size it was and was not
 * written after the stamp. Anything else (no stamp, another version, a newer file) is false: the caller hashes or
 * fetches. `want`: `{ version, sha256?, bytes? }`; `deps.now` is the clock (the tests).
 */
function stampCovers(id, file, want = {}, { root, now } = {}) {
  const stamp = stampOf(id, { root });
  if (!stamp || !file) return false;
  if (want.version !== undefined && String(want.version) !== String(stamp.version)) return false;
  const sha = String(want.sha256 ?? "").toLowerCase();
  if (sha && stamp.sha256 !== sha) return false;
  const at = Date.parse(stamp.installedAt);
  const clock = typeof now === "function" ? now() : Date.now();
  if (!Number.isFinite(at) || at > clock + STAMP_FUTURE_MS) return false;
  // The FRIDAY folder may have moved since: the recorded place is read inside the folder as it is now.
  const base = root !== undefined ? root : defaultRoot();
  const place = stamp.path && require("./managed-install.cjs").placeNow(base, stamp.path);
  if (place && nodePath.resolve(place) !== nodePath.resolve(file)) return false;
  try {
    const stat = nodeFs.statSync(file);
    if (want.bytes !== undefined && Number(want.bytes) > 0 && stat.size !== Number(want.bytes))
      return false;
    return stat.mtimeMs <= at + STAMP_SLACK_MS;
  } catch {
    return false;
  }
}

/** Remember an install: `{ version, sha256, path, url?, digestSource?, signer?, previous? }`. The version before is kept for the rollback. */
function recordInstall(id, record = {}, { root, now } = {}) {
  const base = root !== undefined ? root : defaultRoot();
  const file = stampFile(base);
  const version = String(record.version ?? "");
  const sha = String(record.sha256 ?? "").toLowerCase();
  if (!file || !String(id) || !VERSION_TEXT.test(version) || (sha && !isSha(sha))) return false;
  return updateJson(file, (doc) => {
    const stamps = doc?.schema === SCHEMA && isObject(doc.stamps) ? doc.stamps : {};
    const old = isObject(stamps[String(id)]) ? stamps[String(id)] : null;
    let previous = null;
    if (record.previous !== undefined) previous = record.previous;
    else if (old && old.version !== version)
      previous = { version: old.version, sha256: old.sha256 ?? "", path: old.path ?? "" };
    else previous = old?.previous ?? null;
    stamps[String(id)] = {
      version,
      sha256: sha,
      url: String(record.url ?? ""),
      digestSource: String(record.digestSource ?? ""),
      signer: String(record.signer ?? ""),
      path: String(record.path ?? ""),
      // The program inside an unpacked archive: `sha256`/`path` describe the download, these describe what runs.
      ...(isSha(String(record.binSha256 ?? "").toLowerCase()) && record.binPath
        ? { binSha256: String(record.binSha256).toLowerCase(), binPath: String(record.binPath) }
        : {}),
      installedAt: new Date(typeof now === "function" ? now() : Date.now()).toISOString(),
      previous,
    };
    return { schema: SCHEMA, stamps };
  });
}

/* ------------------------------------------------------------------ the spec of a tool */

/** A row that reads a commit or a digest compares by equality unless it says otherwise. */
function withCompare(spec) {
  if (spec.compare) return spec;
  const first = spec.sources.find((s) => isObject(s) && s.kind !== "pinned");
  return first && COMMIT_KINDS.has(first.kind) ? { ...spec, compare: "commit" } : spec;
}

const publisherOf = (spec) => {
  const named = spec.verify?.authenticode?.publisher || spec.signer;
  return named ? String(named) : null;
};
const COPYLEFT = /\b[AL]?GPL/i;
const isCopyleft = (spec) =>
  COPYLEFT.test(String(spec.licence || (spec.licence ? "" : spec.homeReason) || ""));

function specOf(idOrSpec, o) {
  if (typeof idOrSpec === "string") {
    const rows = (o.toolSources || vendor.loadToolSources()).rows || {};
    const row = rows[idOrSpec];
    if (!isObject(row) || !Array.isArray(row.sources))
      return {
        ok: false,
        id: idOrSpec,
        reason: `unknown tool "${idOrSpec}": no row in config/tool-sources`,
      };
    return { ok: true, spec: withCompare({ ...row, id: idOrSpec }) };
  }
  if (isObject(idOrSpec) && typeof idOrSpec.id === "string" && Array.isArray(idOrSpec.sources))
    return { ok: true, spec: withCompare(idOrSpec) };
  return { ok: false, id: "", reason: "the spec needs an id and a list of sources" };
}

/** A source as the reader that serves it wants it: the older kinds are answered by the resolver-grade readers. */
function effectiveSource(src, spec) {
  const asset = src.asset ?? src.assetPattern ?? spec.download?.assetPattern;
  const common = {
    ...(spec.cap ? { cap: spec.cap } : {}),
    ...(spec.floor ? { floor: spec.floor } : {}),
    ...(spec.compare ? { compare: spec.compare } : {}),
  };
  const prerelease = src.allowPrerelease ?? spec.allowPrerelease;
  const base = {
    ...src,
    ...common,
    ...(prerelease !== undefined ? { allowPrerelease: prerelease } : {}),
  };
  switch (src.kind) {
    case "npm":
      return { ...base, kind: "npm-stable" };
    case "pypi-json":
    case "pypi-simple":
      return { ...base, kind: "pypi-wheel", name: src.pkg };
    case "github-api":
    case "github-list":
      return { ...base, kind: "github-releases", ...(asset ? { asset } : {}) };
    case "github-releases":
    case "github-web":
      return { ...base, ...(asset ? { asset } : {}) };
    default:
      return base;
  }
}

/**
 * Every GitHub API source also gets its public-page twin right after it (`github-web`, or `github-commit-web` for one
 * file of a branch), unless the row already lists one for that repository: the API is limited to 60 requests an hour
 * without a token, and a 403 or 429 there must not end the item while github.com itself answers.
 */
const WEB_TWIN = {
  "github-releases": "github-web",
  "github-api": "github-web",
  "github-list": "github-web",
  "github-commit": "github-commit-web",
};
function withWebTwins(list) {
  const has = new Set(
    list
      .filter((s) => s.kind === "github-web" || s.kind === "github-commit-web")
      .map((s) => `${s.kind}:${String(s.repo).toLowerCase()}:${s.path || ""}`),
  );
  const out = [];
  for (const src of list) {
    out.push(src);
    const kind = WEB_TWIN[src.kind];
    if (!kind || !src.repo) continue;
    const key = `${kind}:${String(src.repo).toLowerCase()}:${src.path || ""}`;
    if (has.has(key)) continue;
    has.add(key);
    out.push({ ...src, kind, auto: true });
  }
  return out;
}

/* ------------------------------------------------------------------ one source to one answer */

function assetByPattern(assets, pattern, tag, version) {
  if (!pattern || !Array.isArray(assets)) return null;
  const text = String(pattern)
    .replace(/\{tag\}/g, String(tag ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .replace(/\{version\}/g, String(version ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(text, "i");
  return assets.find((a) => re.test(String(a?.name ?? ""))) || null;
}

/** The answer of one source as the body the cache keeps. Throws (policy errors are flagged) when the rules refuse it. */
/** What download() enforces comes from the live spec, never from a stored answer. */
function liveRules(spec) {
  const ready = vendor.downloadReadiness({
    download: spec.download,
    notifyOnly: spec.notifyOnly === true,
    silentInstall: spec.silentInstall || "",
    signer: spec.signer || "",
  });
  return {
    hosts: Array.isArray(spec.hosts) ? spec.hosts.map(String) : [],
    publisher: publisherOf(spec),
    compare: spec.compare || null,
    installable: ready.installable === true,
    // The row's own word that an expired signer certificate alone is tolerated (toolchain.cjs signatureGate still needs a
    // matching published digest and the whole publisher name).
    expiredCertOk: spec.verify?.expiredCertOk === true,
    maxBytes: Number(spec.maxBytes) > 0 ? Number(spec.maxBytes) : null,
  };
}

async function toBody(spec, src, value, o) {
  const version = String(value?.version ?? "");
  if (!VERSION_TEXT.test(version)) throw new Error("the source gave no usable version");
  const commit = spec.compare === "commit" || COMMIT_KINDS.has(src.kind);
  if (!commit && src.allowPrerelease !== true && !isStableVersion(version))
    throw policyError(`${version} is a pre-release`);
  if (spec.cap && !commit && compareVersions(spec.compare, version, spec.cap) >= 0)
    throw policyError(`${version} is at or above the cap ${spec.cap}`, { newerMajor: version });
  if (spec.floor && !commit && compareVersions(spec.compare, version, spec.floor) < 0)
    throw policyError(`${version} is below the floor ${spec.floor}`);
  const tag = value.tag ? String(value.tag) : "";
  const asset =
    value.asset || assetByPattern(value.assets, spec.download?.assetPattern, tag, version) || null;
  let url = asset?.url ? String(asset.url) : "";
  // A row whose digest page names the folder of the file (`digestRule: "product-line"`, sqlite.org's year) leaves that
  // part of the address open until the page is read.
  let deferred = false;
  if (!url && spec.download?.urlTemplate && !value.current) {
    url = vendor.expandTemplate(spec.download.urlTemplate, version, tag ? { tag } : {});
    if (/\{\w+\}/.test(url)) {
      if (spec.download.digestRule !== "product-line" || !spec.download.digestUrl || o.noNetwork)
        throw new Error("the download address still has an unfilled field");
      url = "";
      deferred = true;
    }
  }
  const checkUrl = (raw) => {
    const out = vendor.httpsUrl(raw);
    if (isAliasUrl(out)) throw policyError("the address names a moving alias, not one version");
    if (!hostAllowed(out, { extraHosts: spec.hosts || [] }))
      throw policyError(`${new URL(out).hostname} is not on the download allow-list`);
    return out;
  };
  if (url) url = checkUrl(url);
  const mirrors = mirrorsOf(spec, url, version, tag, [value.mirrors, asset?.mirrors]);
  let sha256 = vendor.stripSha(asset?.sha256);
  let vendorIntegrity = "";
  let digestBytes = 0;
  let digestSource = isSha(sha256)
    ? value.digestSource === "vendor-sums" || value.digestSource === "pinned"
      ? value.digestSource
      : "official"
    : "none";
  if (!isSha(sha256)) sha256 = "";
  if (
    !o.noNetwork &&
    !sha256 &&
    (url || deferred) &&
    spec.download?.urlTemplate &&
    spec.download?.digestUrl
  ) {
    const got = await vendor.resolveDownloadDigest(spec.download, version, {
      fetchImpl: vendor.gatedFetch(o.fetchImpl, o.githubGate),
      timeout: o.timeout,
      hosts: spec.hosts || [],
      ...(tag ? { tag } : {}),
    });
    if (deferred) {
      if (!got.ok || !got.url)
        throw new Error(`the digest page named no address (${got.error || "none"})`);
      url = checkUrl(got.url);
      digestBytes = Number(got.bytes) || 0;
    }
    if (got.ok && isSha(got.sha256) && !got.community) {
      sha256 = got.sha256;
      digestSource = "vendor-sums";
    } else if (
      got.ok &&
      ((got.algo === "sha512" && /^[a-f0-9]{128}$/.test(got.digest)) ||
        (got.algo === "sha3-256" && /^[a-f0-9]{64}$/.test(got.digest))) &&
      !got.community
    ) {
      // A SHA-512 or SHA3-256 the vendor published for this very address is carried as an integrity bound to it.
      vendorIntegrity = `${got.algo}-${Buffer.from(got.digest, "hex").toString("base64")}`;
      digestSource = "vendor-sums";
    }
  }
  if (!sha256 && value.integrity && digestSource !== "vendor-sums") digestSource = "official";
  // An integrity describes one file. It belongs to this answer's address only when this source named that address
  // itself; a stored answer keeps the address its integrity was recorded for.
  const integrity = value.integrity ? String(value.integrity) : vendorIntegrity;
  const integrityUrl =
    vendorIntegrity && !value.integrity
      ? url
      : value.integrity
        ? value.integrityUrl !== undefined
          ? value.integrityUrl
          : asset?.url
            ? url
            : null
        : null;
  return {
    id: spec.id,
    ok: true,
    version,
    tag: tag || null,
    url: url || null,
    sha256: sha256 || null,
    digestSource,
    size: Number(asset?.bytes ?? value.bytes) || digestBytes || 0,
    source: src.kind,
    assetName: asset?.name ? String(asset.name) : null,
    newerMajor: value.newerMajor ? String(value.newerMajor) : null,
    gitBlob: value.gitBlob ? String(value.gitBlob) : null,
    integrity: integrity || null,
    integrityUrl: integrityUrl || null,
    mirrors,
    ...liveRules(spec),
    current: value.current === true,
  };
}

/**
 * The other official addresses of the same file: those a source named and those the row's `download.mirrors` fill with
 * this version. Only an address on the allow-list, not an alias and not the primary one is kept. Every one is checked
 * against the same SHA-256 as the primary, so a mirror never brings a digest of its own.
 */
function mirrorsOf(spec, url, version, tag, named) {
  if (!url) return [];
  const out = [];
  const add = (raw) => {
    try {
      const filled = /\{\w+\}/.test(String(raw)) ? "" : vendor.httpsUrl(String(raw));
      if (
        filled &&
        filled !== url &&
        !out.includes(filled) &&
        !isAliasUrl(filled) &&
        hostAllowed(filled, { extraHosts: spec.hosts || [] })
      )
        out.push(filled);
    } catch {
      /* an address that does not fit is not a road */
    }
  };
  for (const list of named) for (const m of Array.isArray(list) ? list : []) add(m);
  for (const m of Array.isArray(spec.download?.mirrors) ? spec.download.mirrors : [])
    add(vendor.expandTemplate(String(m), version, tag ? { tag } : {}));
  return out.slice(0, 4);
}

function condFor(entry, index, o) {
  if (!entry || o.refresh || entry.srcIndex !== index) return null;
  if (!entry.etag && !entry.lastModified) return null;
  if (o.now() - Number(entry.resolvedAt) > o.ttlMs) return null;
  return { etag: entry.etag || null, lastModified: entry.lastModified || null };
}

async function readOne(spec, o, src, index, cond, extra, entry, retried = false) {
  const mapped = effectiveSource(src, spec);
  const reader = vendor.SOURCE_READERS[mapped.kind];
  if (typeof reader !== "function")
    throw new Error(`unknown source kind "${String(src.kind).slice(0, 40)}"`);
  const got = await reader(mapped, {
    fetchImpl: vendor.gatedFetch(o.fetchImpl, o.githubGate),
    timeout: src.timeoutMs ?? o.timeout,
    cond,
    githubGate: o.githubGate,
    retryPauseMs: o.retryPauseMs,
    runId: o.runId,
    refresh: o.refresh,
    rowId: spec.id,
    ...extra,
  });
  if (got.notModified) {
    if (!entry?.result?.ok) throw new Error("answered 304 but nothing is stored");
    try {
      return { body: await revalidate(spec, entry.result, o), got, notModified: true };
    } catch (error) {
      if (retried) throw error;
      // The stored answer no longer fits the rules (a new cap or floor): ask again without validators.
      return readOne(spec, o, src, index, null, extra, entry, true);
    }
  }
  return { body: await toBody(spec, mapped, got.value, o), got, notModified: false };
}

/** A stored answer must still pass today's rules (cap, floor, stability, address) before it is trusted again. */
async function revalidate(spec, body, o) {
  const value = {
    version: body.version,
    tag: body.tag,
    asset: body.url
      ? { url: body.url, sha256: body.sha256, bytes: body.size, name: body.assetName }
      : null,
    assets: [],
    digestSource: body.digestSource,
    newerMajor: body.newerMajor,
    gitBlob: body.gitBlob,
    integrity: body.integrity,
    integrityUrl: body.integrityUrl ?? null,
    mirrors: body.mirrors,
    current: body.current,
  };
  return toBody(spec, { kind: body.source }, value, { ...o, noNetwork: true });
}

/** Ask the sources in order; the first that answers sets the version, later ones may only add the missing digest. */
async function readChain(spec, o, entry, installed) {
  const list = withWebTwins(spec.sources.filter((s) => isObject(s) && s.kind !== "pinned"));
  const errors = [];
  let unreachable = 0;
  let limited = 0;
  let transient = 0;
  let weakRejected = 0;
  let closedGate = 0;
  let retryAfter = 0;
  let weak = null;
  const causes = [];
  let policy = false;
  let newerMajor = null;
  let primary = null;
  for (let i = 0; i < list.length; i += 1) {
    // Stop at a digest of the file itself; an integrity recorded for another file (the npm tarball) is not one.
    if (
      primary &&
      (primary.body.sha256 ||
        (primary.body.integrity && primary.body.integrityUrl === primary.body.url) ||
        primary.body.gitBlob)
    )
      break;
    const extra = {
      installedVersion: installed?.version || "",
      ...(primary ? { version: primary.body.version, tag: primary.body.tag || "" } : {}),
    };
    let one;
    try {
      const ask = () =>
        readOne(spec, o, list[i], i, primary ? null : condFor(entry, i, o), extra, entry);
      try {
        one = await ask();
      } catch (first) {
        // A slow cold start, a reset or a transient DNS answer is asked once more after a short pause; a certificate,
        // a policy refusal or an HTTP status is final.
        const kind = netCause.classifyNetworkError(first).kind;
        if (
          first?.policy ||
          first?.githubNoAnswer ||
          list[i].auto ||
          !["timeout", "reset", "dns", "network"].includes(kind) ||
          /ENOTFOUND/.test(String(first?.code || first?.cause?.code || ""))
        )
          throw first;
        await new Promise((resume) => setTimeout(resume, o.retryPauseMs ?? 800));
        one = await ask();
      }
    } catch (error) {
      errors.push(`${list[i].kind}: ${shortError(error)}`);
      // A source skipped by the closed "GitHub is not answering" gate carries the kind of the failure that closed it, so
      // hosts that timed out and a gate closed by a timeout say "did not answer in time", not "offline".
      causes.push(
        error?.githubNoAnswer
          ? String(error.noAnswerCause || "other")
          : netCause.classifyNetworkError(error).kind,
      );
      if (error?.githubNoAnswer) closedGate += 1;
      if (vendor.isNetworkFailure(error)) unreachable += 1;
      else if (
        error?.githubLimited ||
        /\banswered (?:403|429)\b/.test(String(error?.message || ""))
      )
        limited += 1;
      else if (error?.transient === true || /\banswered 5\d\d\b/.test(String(error?.message || "")))
        transient += 1;
      // The public-page twin of an API source only adds a road: when it answers nothing useful (a 404, no match) it
      // neither changes how the failure of the API is read nor flags a policy refusal.
      else if (list[i].auto) weakRejected += 1;
      retryAfter = Math.max(retryAfter, Number(error?.retryAfterMs) || 0);
      if (error?.policy && !list[i].auto) policy = true;
      if (error?.newerMajor && !newerMajor) newerMajor = error.newerMajor;
      continue;
    }
    // An answer that cannot be used on its own is not a primary: an Atom feed names a version but no file or digest.
    const gap = answerGap(spec, list[i], one.body);
    if (gap === "digest") {
      errors.push(
        `${list[i].kind}: no SHA-256 is published for ${one.body.tag || one.body.version}`,
      );
      causes.push("policy");
      weakRejected += 1;
      continue;
    }
    if (gap === "address" && !primary) {
      weak = weak || { ...one, index: i };
      continue;
    }
    if (!primary) {
      primary = { ...one, index: i };
      if (newerMajor && !primary.body.newerMajor) primary.body.newerMajor = newerMajor;
      continue;
    }
    // A later source of the same version may supply the digest (and the address) the first one lacked.
    const mate = one.body;
    if (mate.version !== primary.body.version) continue;
    if (!primary.body.sha256 && mate.sha256) {
      primary.body.sha256 = mate.sha256;
      primary.body.digestSource = mate.digestSource;
    }
    if (!primary.body.integrity && mate.integrity) {
      primary.body.integrity = mate.integrity;
      primary.body.integrityUrl = mate.integrityUrl || null;
    }
    if (!primary.body.url && mate.url) primary.body.url = mate.url;
    if (!primary.body.size && mate.size) primary.body.size = mate.size;
    if (!primary.body.gitBlob && mate.gitBlob) primary.body.gitBlob = mate.gitBlob;
  }
  // The version alone is better than nothing for an update notice: it is kept, with why no file came with it.
  if (!primary && weak) {
    weak.body.note = `no download address could be read (${errors.join("; ") || "the source lists no file"})`;
    primary = weak;
  }
  if (primary) return { ...primary, policy: false, errors };
  const asked = unreachable + limited + transient;
  return {
    body: null,
    policy,
    newerMajor,
    errors,
    retryAfterMs: retryAfter,
    // Worth one more pass after a pause: every failure was a missing answer, a limit (403/429) or a server error.
    // Not when the only failures are sources skipped by the closed "GitHub is not answering" gate: asking again in a few
    // seconds only waits.
    retryable:
      !policy &&
      asked > 0 &&
      asked + weakRejected === errors.length &&
      closedGate + weakRejected < errors.length,
    // Offline only when every source failed for want of any answer (DNS, connect, timeout); an HTTP status, a redirect
    // the rules refuse or a page that does not fit is a reachable PC and a different cause.
    unreachable:
      errors.length > 0 && unreachable + weakRejected === errors.length && unreachable > 0,
    limited:
      errors.length > 0 && unreachable + limited + weakRejected === errors.length && limited > 0,
    // The one cause every failing source shares (a certificate, a rate limit, a timeout), or "" when they differ.
    // A dropped connection (reset) and a timeout are one story for the owner: the host did not answer.
    cause: (() => {
      const kinds = causes.map((kind) => (kind === "reset" ? "timeout" : kind));
      return kinds.length > 0 && kinds.every((kind) => kind === kinds[0]) ? kinds[0] : "";
    })(),
    reason: `no official source gave an answer that fits (${errors.join("; ") || "none listed"})`,
  };
}

/**
 * Whether one answer is too thin to stand alone: "digest" when its source demands a SHA-256 (`requireDigest`) and
 * none came, "address" when the row downloads a named file and the answer names none. "" otherwise.
 */
function answerGap(spec, src, body) {
  if (!body || body.current) return "";
  if (src.requireDigest && !body.sha256 && !body.integrity) return "digest";
  const wantsFile = Boolean(src.asset || spec.download?.assetPattern);
  if (wantsFile && spec.notifyOnly !== true && !body.url) return "address";
  return "";
}

/* ------------------------------------------------------------------ the known-good pin */

/**
 * The row's `knownGood`, the one file of one version whose SHA-256 and size were read from its immutable address and kept
 * in the repository, or null when the row has none or it does not pass the rules (checked again here: an inline spec
 * never went through the data-file check).
 */
function knownGoodOf(spec) {
  const kg = spec?.knownGood;
  if (kg === undefined || kg === null) return null;
  if (vendor.knownGoodProblem(kg, { hosts: spec.hosts }) || isAliasUrl(kg.url)) return null;
  if (!hostAllowed(kg.url, { extraHosts: spec.hosts || [] })) return null;
  // The pin answers to the row's own floor and cap like any live answer (toBody): a pin below a later floor, or at or
  // above the cap, never stands in.
  if (spec.compare !== "commit") {
    if (spec.cap && compareVersions(spec.compare, String(kg.version), spec.cap) >= 0) return null;
    if (spec.floor && compareVersions(spec.compare, String(kg.version), spec.floor) < 0)
      return null;
  }
  return kg;
}

/** The known-good file as a whole answer: used when no live answer carries a digest. */
function knownGoodBody(spec, kg, note) {
  return {
    id: spec.id,
    ok: true,
    version: String(kg.version),
    tag: kg.tag ? String(kg.tag) : null,
    url: vendor.httpsUrl(String(kg.url)),
    sha256: String(kg.sha256),
    digestSource: "pinned",
    size: Number(kg.size),
    source: "pinned",
    assetName: kg.assetName ? String(kg.assetName) : null,
    newerMajor: null,
    gitBlob: kg.gitBlob ? String(kg.gitBlob) : null,
    integrity: null,
    integrityUrl: null,
    mirrors: [],
    ...liveRules(spec),
    current: false,
    note,
  };
}

/**
 * A live answer held to the row's known-good pin. (1) A live digest that disagrees with the pin for the same version (or
 * the same git blob) is a failure, never a choice. (2) A live answer that carries its own digest is used as is: the newest
 * with a published digest wins. (3) A live answer of the pinned version with no digest gets the pinned SHA-256, size and
 * blob. (4) A newer answer with no digest is replaced by the pin, with a notice. Returns `{ body }` or `{ error }`.
 */
function holdToKnownGood(spec, body, kg) {
  if (!kg || !body || body.current) return { body };
  const sameVersion = body.version === String(kg.version);
  const sameBlob = Boolean(kg.gitBlob && body.gitBlob && body.gitBlob === kg.gitBlob);
  if (sameVersion || sameBlob) {
    const clash =
      (body.sha256 && body.sha256 !== kg.sha256) ||
      (sameVersion && kg.gitBlob && body.gitBlob && body.gitBlob !== kg.gitBlob) ||
      (body.size && body.size !== kg.size);
    if (clash)
      return {
        error: `the published digest of ${body.version} differs from the known-good pin in the repository; nothing is installed`,
      };
  }
  const hasDigest =
    isSha(body.sha256) ||
    Boolean(body.integrity && body.integrityUrl && body.integrityUrl === body.url) ||
    Boolean(body.gitBlob);
  if (sameVersion || sameBlob) {
    if (isSha(body.sha256)) return { body };
    return {
      body: {
        ...body,
        url: body.url || vendor.httpsUrl(String(kg.url)),
        sha256: String(kg.sha256),
        size: Number(kg.size),
        gitBlob: kg.gitBlob ? String(kg.gitBlob) : body.gitBlob || null,
        digestSource: "pinned",
      },
    };
  }
  if (hasDigest && body.url) return { body };
  return {
    body: knownGoodBody(
      spec,
      kg,
      `newest ${body.tag || body.version} has no published SHA-256; known-good ${kg.version} used`,
    ),
  };
}

/* ------------------------------------------------------------------ resolve */

const blank = (id) => ({
  id: String(id ?? ""),
  ok: false,
  version: null,
  tag: null,
  url: null,
  sha256: null,
  digestSource: "none",
  size: 0,
  source: null,
  installed: null,
  action: "none",
  offline: false,
  cached: false,
  newerMajor: null,
  notice: null,
  reason: null,
});

async function readInstalled(source, spec) {
  let raw = source;
  try {
    if (typeof source === "function") raw = await source(spec);
  } catch {
    raw = null;
  }
  const version = isObject(raw) ? String(raw.version ?? "").trim() : "";
  if (!version) return null;
  return {
    version,
    sha256: isSha(String(raw.sha256 ?? "").toLowerCase()) ? String(raw.sha256).toLowerCase() : null,
    path: raw.path ? String(raw.path) : null,
  };
}

function hashFile(file) {
  return new Promise((resolve) => {
    try {
      if (!nodeFs.statSync(file).isFile()) return resolve(null);
      const hash = nodeCrypto.createHash("sha256");
      const stream = nodeFs.createReadStream(file);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("error", () => resolve(null));
      stream.on("end", () => resolve(hash.digest("hex")));
    } catch {
      resolve(null);
    }
  });
}

function capNotice(spec, body) {
  if (!body.newerMajor || !spec.cap) return "";
  const why = spec.capReason ? ` (${spec.capReason})` : "";
  return `a newer major (${body.newerMajor}) exists; kept below ${spec.cap}${why}`;
}

/** The digest a stamp vouches for about the installed copy: the program's (`binSha256`), else the download's when it names that very file, else "". */
function stampDigestFor(stamp, installed) {
  if (
    isSha(stamp.binSha256) &&
    (!installed.path || !stamp.binPath || samePath(stamp.binPath, installed.path))
  )
    return stamp.binSha256;
  if (!isSha(stamp.sha256)) return "";
  if (installed.path && stamp.path && !samePath(stamp.path, installed.path)) return "";
  return stamp.sha256;
}
const samePath = (a, b) => nodePath.resolve(String(a)) === nodePath.resolve(String(b));

/** The decision for one answer: what to do with the installed copy, and the notices to show. */
async function decide(spec, o, body, installed, { offline, cached, why = OFFLINE_NOTICE }) {
  const notices = [];
  const cap = capNotice(spec, body);
  if (cap) notices.push(cap);
  if (body.note) notices.push(body.note);
  const out = {
    ...blank(spec.id),
    ok: true,
    version: body.version,
    tag: body.tag,
    url: body.url,
    sha256: body.sha256,
    digestSource: body.digestSource || "none",
    size: body.size || 0,
    source: body.source,
    installed,
    offline,
    cached,
    newerMajor: body.newerMajor || null,
    assetName: body.assetName ?? null,
    gitBlob: body.gitBlob ?? null,
    integrity: body.integrity ?? null,
    integrityUrl: body.integrityUrl ?? null,
    mirrors: Array.isArray(body.mirrors) ? body.mirrors : [],
    ...liveRules(spec),
  };
  // An integrity that describes another file (the npm tarball of a release zip) is not a digest of this address.
  if (out.integrity && out.url && out.integrityUrl !== out.url) {
    out.integrity = null;
    out.integrityUrl = null;
  }
  if (!out.sha256 && !out.integrity && out.digestSource === "official") out.digestSource = "none";
  if (!out.sha256 && !out.integrity) {
    const stamp = stampOf(spec.id, { root: o.root });
    if (stamp && stamp.version === out.version && isSha(stamp.sha256)) {
      out.sha256 = stamp.sha256;
      out.digestSource = "first-seen";
    }
  }
  if (!installed) out.action = "install";
  else if (offline) {
    out.action = "reuse";
    notices.unshift(why);
  } else if (compareVersions(spec.compare, out.version, installed.version) > 0)
    out.action = "update";
  else {
    out.action = "reuse";
    const stamp = stampOf(spec.id, { root: o.root });
    // Like with like: a record of an unpacked archive holds the program's own digest (binSha256); one with only the
    // download's digest is compared only with the very file it names, never with a program unpacked from it.
    const expected = stamp ? stampDigestFor(stamp, installed) : "";
    if (stamp && stamp.version === installed.version && expected) {
      const onDisk = installed.sha256 || (installed.path ? await hashFile(installed.path) : null);
      if (onDisk && onDisk !== expected) {
        out.action = "install";
        notices.push("the installed copy differs from what was recorded; it is reinstalled");
      }
    }
  }
  if (body.current && installed) out.version = installed.version;
  out.notice = notices.length ? notices.join("; ") : null;
  return out;
}

async function resolveInner(found, o) {
  if (!found.ok) return { ...blank(found.id), reason: found.reason, offline: o.offline };
  const spec = found.spec;
  const installed = await readInstalled(o.installed, spec);
  const cache = readCache(o.root);
  const entry =
    isObject(cache.entries[spec.id]) && cache.entries[spec.id].result?.ok
      ? cache.entries[spec.id]
      : null;
  // A stored answer is trusted again only after it passes today's rules (cap, floor, stability, address).
  const knownGood = knownGoodOf(spec);
  const stored = async () => {
    if (!entry) return null;
    try {
      const held = holdToKnownGood(spec, await revalidate(spec, entry.result, o), knownGood);
      return held.body || null;
    } catch {
      return null;
    }
  };
  const unavailable = async (reason, offline, body, cause = "") => {
    const why = NOTICE_BY_CAUSE[cause] || OFFLINE_NOTICE;
    if (body) return decide(spec, o, body, installed, { offline: true, cached: true, why });
    if (installed)
      return {
        ...blank(spec.id),
        ok: true,
        version: installed.version,
        installed,
        action: "reuse",
        offline,
        notice: offline ? why : NOTICE_BY_CAUSE[cause] || reason,
        reason: offline ? null : reason,
      };
    return { ...blank(spec.id), offline, reason };
  };
  if (o.bundle && isCopyleft(spec) && spec.onDemand !== true)
    return {
      ...blank(spec.id),
      reason: `${spec.id} is copyleft (GPL/LGPL/AGPL): it is never bundled; mark the row onDemand to install it from the official source on the owner's PC`,
    };
  if (o.offline)
    return unavailable("offline and nothing is stored for this tool", true, await stored());
  if (entry && o.runId && entry.runId === o.runId && !o.refresh) {
    const body = await stored();
    if (body) return decide(spec, o, body, installed, { offline: false, cached: true });
  }
  let read = await readChain(spec, o, entry, installed);
  // A second full pass after a pause when every source was out of reach or limited (403/429/5xx): the whole chain is
  // asked again, with no cached validators, before the stored answer or the installed copy is used.
  for (
    let pass = 0;
    !read.body && read.retryable === true && pass < o.passPauses.length;
    pass += 1
  ) {
    const wait = o.passPauses[pass] === 0 ? 0 : read.retryAfterMs || o.passPauses[pass];
    if (wait) await new Promise((resume) => setTimeout(resume, wait));
    read = await readChain(spec, { ...o, refresh: true, retryPauseMs: 0 }, entry, installed);
  }
  if (knownGood && read.body) {
    const held = holdToKnownGood(spec, read.body, knownGood);
    if (held.error) return { ...blank(spec.id), reason: held.error };
    read = { ...read, body: held.body };
  } else if (knownGood && !read.body) {
    // No source answered, or every one was refused: the repository's pin of one immutable file stands in.
    const why = read.policy
      ? "no official source gave an answer that fits"
      : "no official source answered";
    read = {
      ...read,
      body: knownGoodBody(spec, knownGood, `${why}; known-good ${knownGood.version} used`),
      got: {},
      index: -1,
      notModified: false,
    };
  }
  if (!read.body) {
    if (read.policy) {
      const out = await unavailable(read.reason, false, null);
      return { ...out, newerMajor: read.newerMajor || out.newerMajor };
    }
    // A source that cannot be re-asked right now (no answer, or a 403/429 limit) keeps the installed copy as "offline";
    // `down` tells the caller whether the PC really got no answer (a limit or a refusal is a reachable host).
    const down = read.unreachable === true;
    const out = await unavailable(
      read.reason,
      down || read.limited === true,
      await stored(),
      read.limited === true ? "rate" : read.cause,
    );
    return { ...out, down };
  }
  const file = cacheFile(o.root);
  const saved = updateJson(file, (doc) => {
    const next =
      doc?.schema === SCHEMA && isObject(doc.entries) ? doc : { schema: SCHEMA, entries: {} };
    next.entries[spec.id] = {
      resolvedAt: o.now(),
      runId: o.runId || null,
      etag: read.got.etag || (read.notModified ? entry?.etag : null) || null,
      lastModified:
        read.got.lastModified || (read.notModified ? entry?.lastModified : null) || null,
      srcIndex: read.index,
      result: read.body,
    };
    return next;
  });
  const out = await decide(spec, o, read.body, installed, {
    offline: false,
    cached: read.notModified,
  });
  if (!saved && file)
    out.notice = [out.notice, "the resolver cache could not be saved"].filter(Boolean).join("; ");
  return out;
}

/**
 * The newest final version of one tool from its official source, and what to do about the installed copy:
 * `action` is "install" (nothing installed), "update" (older), "reuse" (current, or the source cannot be asked) or
 * "none" (no answer and nothing installed). `idOrSpec` is a row id of `config/tool-sources` or an inline spec of the
 * same shape. Never throws.
 */
async function resolve(idOrSpec, opts = {}) {
  const o = settings(opts);
  const found = specOf(idOrSpec, o);
  const id = found.ok ? found.spec.id : String(found.id ?? "");
  let out;
  try {
    out = await resolveInner(found, o);
  } catch (error) {
    out = { ...blank(id), reason: shortError(error) };
  }
  audit(
    {
      event: "resolve",
      id,
      version: out.version,
      url: out.url,
      sha256: out.sha256,
      digestSource: out.digestSource,
      source: out.source,
      action: out.action,
      cached: out.cached,
      offline: out.offline,
      result: out.ok ? "ok" : "failed",
      reason: out.reason,
    },
    { root: o.root, env: o.env },
  );
  return out;
}

/** The stored answer of a tool without any network (what the config loaders overlay), or null. */
function readResolved(id, { root } = {}) {
  const base = root !== undefined ? root : defaultRoot();
  const entry = readCache(base).entries[String(id)];
  const body = entry?.result;
  if (!isObject(body) || !body.ok) return null;
  return {
    ...blank(id),
    ...body,
    id: String(id),
    installed: null,
    action: "none",
    offline: false,
    cached: true,
    notice: null,
    reason: null,
  };
}

/* ------------------------------------------------------------------ download (M1, M2, M3, M4) */

const sha256File = (file) => hashFile(file).then((h) => h || "");

async function gitBlobSha1(file) {
  try {
    const size = nodeFs.statSync(file).size;
    const hash = nodeCrypto.createHash("sha1");
    hash.update(`blob ${size}\0`);
    await new Promise((resolve, reject) => {
      const stream = nodeFs.createReadStream(file);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("error", reject);
      stream.on("end", resolve);
    });
    return hash.digest("hex");
  } catch {
    return "";
  }
}

function assertFetchable(raw, extraHosts, originFamily = "") {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error("the download address is not a URL");
  }
  if (url.protocol !== "https:") throw new Error("only https downloads are allowed");
  if (url.username || url.password) throw new Error("the download address carries credentials");
  if (!hostAllowed(url.href, { extraHosts, originFamily }))
    throw new Error(`${url.hostname} is not on the download allow-list for this source`);
  return url;
}

/**
 * `size` bytes of `href` as ranges over up to POOL_CONNECTIONS connections, each written at its own offset into `part`.
 * Resolves true when the part holds every byte; false (the part removed) when the server does not serve ranges or any
 * range fails, so the caller reads the file as one stream instead. `href` is an address that already passed the allow-list;
 * a redirect from it is not followed here (it counts as a refusal).
 */
async function fetchRanges(
  href,
  part,
  size,
  { fetchImpl, idleMs, connections = POOL_CONNECTIONS },
) {
  const handle = await nodeFs.promises.open(part, "w+");
  const chunks = Math.ceil(size / POOL_CHUNK_BYTES);
  let next = 0;
  let broken = false;
  const one = async (index) => {
    const start = index * POOL_CHUNK_BYTES;
    const end = Math.min(size - 1, start + POOL_CHUNK_BYTES - 1);
    const controller = new AbortController();
    let timer = setTimeout(() => controller.abort(), idleMs);
    try {
      const res = await fetchImpl(href, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "FRIDAY-PinResolver",
          accept: "*/*",
          range: `bytes=${start}-${end}`,
        },
      });
      const range = /^bytes (\d+)-(\d+)\//.exec(String(res.headers?.get?.("content-range") || ""));
      if (Number(res.status) !== 206 || !range || Number(range[1]) !== start)
        throw new Error("the server did not serve the range");
      const reader = res.body?.getReader?.();
      if (!reader) throw new Error("no body");
      let at = start;
      // Pieces are gathered into ~1 MB writes; the write of one piece runs while the next is read.
      let gathered = [];
      let gatheredBytes = 0;
      let writing = Promise.resolve();
      const flush = () => {
        if (!gatheredBytes) return;
        const buffer = Buffer.concat(gathered, gatheredBytes);
        const where = at;
        at += buffer.length;
        gathered = [];
        gatheredBytes = 0;
        const before = writing;
        writing = (async () => {
          await before;
          await handle.write(buffer, 0, buffer.length, where);
        })();
        writing.catch(() => {});
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), idleMs);
        if (at + gatheredBytes + value.byteLength > end + 1)
          throw new Error("a range is longer than asked");
        gathered.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        gatheredBytes += value.byteLength;
        if (gatheredBytes >= WRITE_BUFFER_BYTES) {
          flush();
          await writing; // one write in flight: never more than one buffer behind
        }
      }
      flush();
      await writing;
      if (at !== end + 1) throw new Error("a range ended early");
    } finally {
      clearTimeout(timer);
    }
  };
  const worker = async () => {
    while (!broken) {
      const index = next;
      next += 1;
      if (index >= chunks) return;
      try {
        await one(index);
      } catch (error) {
        broken = true;
        throw error;
      }
    }
  };
  let ok = false;
  try {
    await handle.truncate(size);
    await Promise.all(Array.from({ length: Math.min(connections, chunks) }, worker));
    ok = true;
  } catch {
    ok = false;
  } finally {
    await handle.close();
    if (!ok) nodeFs.rmSync(part, { force: true });
  }
  return ok;
}

/** The SHA-256 (and a second digest, SHA-512 or SHA3-256, on request) of a finished part, read in big pieces. */
async function hashPart(file, extra) {
  const hash = createHasher("sha256");
  const second = extra ? createHasher(extra) : null;
  for await (const chunk of nodeFs.createReadStream(file, { highWaterMark: WRITE_BUFFER_BYTES })) {
    hash.update(chunk);
    if (second) second.update(chunk);
  }
  return { sha256: hash.digest("hex"), ...extraSums(extra, second) };
}

/**
 * One file over https into `dest`, a fresh unique file opened exclusively (`wx`): never the final path. Every hop (the
 * first address and each redirect) is checked against the allow-list, and stays inside the first host's family,
 * before any request goes there; credentials are never sent. The bytes are hashed while they stream; the size is
 * capped (the size seen at resolve time, else `maxBytes`) and a longer body or announcement aborts at once.
 * Returns `{ bytes, sha256 }`; the caller verifies and moves the file into place.
 */
async function fetchToFile(raw, dest, options) {
  const {
    sameUrlRetries = 2,
    retryPauseMs = (attempt) => 1000 * 2 ** attempt,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = options || {};
  // The same address is asked again (resuming from the kept partial) when the line dropped or went silent, before the
  // caller moves on to another road: a mirror starts at byte 0, the partial of this address does not.
  let busy = 0;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetchToFileOnce(raw, dest, options);
    } catch (error) {
      if (attempt >= sameUrlRetries || !transientFetchError(error)) throw error;
      // A server that ANSWERED "busy" (408, 425, 429, 5xx) is asked once more after a short pause, then the caller moves on
      // to the next road; a connection that dropped or went silent is asked again with the growing pause, resuming.
      if (/answered (?:408|425|429|5\d\d)\b/.test(String(error?.message || error))) {
        busy += 1;
        if (busy > 1) throw error;
        await sleep(Math.min(400, retryPauseMs(attempt)));
        continue;
      }
      await sleep(retryPauseMs(attempt));
    }
  }
}

/** Whether a failed fetch is the line's doing (a drop, a silence, a busy server), so the same address is worth asking again. */
function transientFetchError(error) {
  if (error?.code === "SHORT_BODY") return true;
  const text = `${error?.name || ""} ${error?.code || ""} ${error?.message || error}`;
  if (
    /over the limit|longer than|differs from|too many redirects|not on the allow-list|not allowed|refus/i.test(
      text,
    )
  )
    return false;
  return /abort|timed? ?out|ECONNRESET|ETIMEDOUT|EPIPE|ECONNABORTED|ENOTFOUND|EAI_AGAIN|socket|terminated|fetch failed|answered (?:408|425|429|5\d\d)\b|premature|body|stream/i.test(
    text,
  );
}

/** The validator a partial was fetched under (its strong ETag, else its Last-Modified), kept beside the part. */
function partMetaOf(part) {
  return `${part}.json`;
}
function readValidator(part) {
  try {
    const meta = JSON.parse(nodeFs.readFileSync(partMetaOf(part), "utf8"));
    const etag = String(meta?.etag || "");
    if (etag && !/^W\//i.test(etag)) return etag;
    return String(meta?.lastModified || "");
  } catch {
    return "";
  }
}
function dropPart(part) {
  nodeFs.rmSync(part, { force: true });
  nodeFs.rmSync(partMetaOf(part), { force: true });
}

/** The run's own byte counter (electron/run-bytes.cjs) for this fetch: idle without a setup run id, never throws. */
function runCounter(engine, resumedFrom = 0) {
  try {
    return require("./run-bytes.cjs").forRun(engine, resumedFrom);
  } catch {
    return { update() {}, finish() {} };
  }
}

async function fetchToFileOnce(
  raw,
  dest,
  {
    fetchImpl,
    extraHosts = [],
    expectedSize = 0,
    maxBytes = DEFAULT_MAX_BYTES,
    idleMs = 60_000,
    sha512 = false,
    extraAlgo = "",
    partMaxAgeMs = 24 * 60 * 60 * 1000,
    connections,
  },
) {
  const cap = expectedSize > 0 ? expectedSize : maxBytes;
  // A second digest the vendor published instead of a SHA-256 (SHA-512, or SHA3-256 on sqlite.org).
  const extra = extraAlgo || (sha512 ? "sha512" : "");
  let current = String(raw);
  let family = "";
  // An interrupted download is kept as `.pin-<address hash>.part` beside `dest` and continued with a Range request; the partial
  // belongs to this one address, so a mirror never appends to another host's bytes. The bytes only reach `dest` when
  // complete, and the caller still verifies them there.
  const part = nodePath.join(
    nodePath.dirname(dest),
    `.pin-${nodeCrypto.createHash("sha1").update(String(raw)).digest("hex").slice(0, 16)}.part`,
  );
  let freshOnly = false;
  let rangesRefused = false;
  try {
    nodeFs.mkdirSync(nodePath.dirname(dest), { recursive: true });
    for (let hop = 0; hop < 8; hop += 1) {
      const url = assertFetchable(current, extraHosts, family);
      if (!family) family = downloadSafety.familyFor(url.hostname, extraHosts) || "";
      let offset = 0;
      try {
        const stat = nodeFs.statSync(part);
        if (
          !freshOnly &&
          stat.size > 0 &&
          stat.size < cap &&
          Date.now() - stat.mtimeMs < partMaxAgeMs
        )
          offset = stat.size;
        else dropPart(part);
      } catch {
        offset = 0;
      }
      // The partial continues only if the file is still the one it came from: If-Range makes the server answer 200 (the
      // whole file again) when the validator no longer matches, instead of 206 with bytes of another file.
      const ifRange = offset > 0 ? readValidator(part) : "";
      const hopStarted = Date.now();
      const controller = new AbortController();
      let timer = setTimeout(() => controller.abort(), idleMs);
      const rearm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), idleMs);
      };
      try {
        const res = await fetchImpl(url.href, {
          redirect: "manual",
          signal: controller.signal,
          headers: {
            "user-agent": "FRIDAY-PinResolver",
            accept: "*/*",
            ...(offset > 0 ? { range: `bytes=${offset}-` } : {}),
            ...(offset > 0 && ifRange ? { "if-range": ifRange } : {}),
          },
        });
        const status = Number(res.status) || 0;
        if (status >= 300 && status < 400) {
          const location = res.headers?.get?.("location");
          if (!location) throw new Error(`${url.hostname} sent a redirect without a Location`);
          current = new URL(location, url.href).href;
          continue;
        }
        if (status === 416 && offset > 0) {
          // The server cannot serve that range (the file changed or the partial is whole): start again from zero.
          dropPart(part);
          freshOnly = true;
          continue;
        }
        if (!res.ok) throw new Error(`${url.hostname} answered ${status}`);
        // A 206 whose range starts where the partial ends is a continuation; anything else is the whole file again.
        const range = /^bytes (\d+)-/.exec(String(res.headers?.get?.("content-range") || ""));
        const resumed = status === 206 && offset > 0 && range && Number(range[1]) === offset;
        if (!resumed) offset = 0;
        const announced = Number(res.headers?.get?.("content-length"));
        if (Number.isFinite(announced) && announced + offset > cap)
          throw new Error(
            `${url.hostname} announces ${announced + offset} bytes, over the limit of ${cap}`,
          );
        // The size of the pool: the one seen at resolve time, else (a road that lists no size, cmake.org) the length
        // this very answer announces, when it is big enough to split and within the cap checked above.
        const poolBytes =
          expectedSize > 0
            ? expectedSize
            : Number.isInteger(announced) && announced >= POOL_MIN_BYTES && announced <= maxBytes
              ? announced
              : 0;
        if (
          offset === 0 &&
          status === 200 &&
          !rangesRefused &&
          poolBytes >= POOL_MIN_BYTES &&
          /bytes/i.test(String(res.headers?.get?.("accept-ranges") || ""))
        ) {
          // The server does ranges and the size is known: drop this single stream and pull the file in parallel ranges.
          await res.body?.cancel?.().catch?.(() => {});
          clearTimeout(timer);
          if (
            await fetchRanges(url.href, part, poolBytes, {
              fetchImpl,
              idleMs,
              ...(connections > 0 ? { connections } : {}),
            })
          ) {
            const sums = await hashPart(part, extra);
            nodeFs.rmSync(dest, { force: true });
            nodeFs.renameSync(part, dest);
            nodeFs.rmSync(partMetaOf(part), { force: true });
            const pooledCount = runCounter("pin-resolver");
            pooledCount.update(poolBytes);
            pooledCount.finish({
              id: nodePath.basename(dest),
              seconds: (Date.now() - hopStarted) / 1000,
            });
            return { bytes: poolBytes, ...sums, resumedFrom: 0 };
          }
          rangesRefused = true;
          current = url.href;
          continue;
        }
        const hash = createHasher("sha256");
        const hash512 = extra ? createHasher(extra) : null;
        if (offset > 0) {
          for await (const chunk of nodeFs.createReadStream(part, {
            highWaterMark: WRITE_BUFFER_BYTES,
          })) {
            hash.update(chunk);
            if (hash512) hash512.update(chunk);
          }
        }
        // What the file is (its strong ETag or Last-Modified) is kept with the partial for the next try's If-Range.
        if (offset === 0) {
          const etag = String(res.headers?.get?.("etag") || "");
          const lastModified = String(res.headers?.get?.("last-modified") || "");
          try {
            if (etag || lastModified)
              nodeFs.writeFileSync(partMetaOf(part), JSON.stringify({ etag, lastModified }));
            else nodeFs.rmSync(partMetaOf(part), { force: true });
          } catch {
            /* without a validator the next try asks with a plain Range, as before */
          }
        }
        const fd = nodeFs.openSync(part, offset > 0 ? "a" : "w");
        let written = offset;
        const count = runCounter("pin-resolver", offset);
        // Pieces are gathered into ~1 MB writes, and one write runs while the next pieces are read and hashed.
        let batch = [];
        let batched = 0;
        let inflight = Promise.resolve();
        const flush = () => {
          if (!batched) return;
          const data = Buffer.concat(batch, batched);
          batch = [];
          batched = 0;
          const before = inflight;
          inflight = before.then(
            () =>
              new Promise((resolve, reject) =>
                nodeFs.write(fd, data, 0, data.length, null, (error) =>
                  error ? reject(error) : resolve(),
                ),
              ),
          );
          inflight.catch(() => {});
        };
        const take = (chunk) => {
          written += chunk.byteLength;
          count.update(written);
          if (written > cap) {
            dropPart(part);
            throw new Error(`the body is longer than the limit of ${cap} bytes`);
          }
          batch.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          batched += chunk.byteLength;
          hash.update(chunk);
          if (hash512) hash512.update(chunk);
          if (batched >= WRITE_BUFFER_BYTES) flush();
        };
        try {
          const reader = typeof res.body?.getReader === "function" ? res.body.getReader() : null;
          if (reader) {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              rearm();
              take(value);
            }
          } else {
            take(Buffer.from(await res.arrayBuffer()));
          }
          flush();
        } finally {
          // The bytes read so far reach the disk (a kept partial continues from them) before the file is closed.
          flush();
          await inflight.catch(() => {});
          nodeFs.closeSync(fd);
        }
        await inflight;
        if (expectedSize > 0 && written !== expectedSize) {
          // A short body is an interrupted one: it is kept and continued; a longer one is wrong and dropped.
          if (written > expectedSize) dropPart(part);
          const sized = new Error(
            `the size ${written} differs from the ${expectedSize} bytes seen at resolve time`,
          );
          // A short body is the line's doing (the connection closed cleanly early): the same address is asked again with Range.
          if (written < expectedSize) sized.code = "SHORT_BODY";
          throw sized;
        }
        nodeFs.rmSync(dest, { force: true });
        nodeFs.renameSync(part, dest);
        nodeFs.rmSync(partMetaOf(part), { force: true });
        count.finish({ id: nodePath.basename(dest), seconds: (Date.now() - hopStarted) / 1000 });
        return {
          bytes: written,
          sha256: hash.digest("hex"),
          ...extraSums(extra, hash512),
          resumedFrom: offset,
        };
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error("too many redirects");
  } catch (error) {
    // The partial stays for the next try (a dropped connection, a stalled host); `dest` never holds unverified bytes.
    nodeFs.rmSync(dest, { force: true });
    throw error;
  }
}

/** The CN and O values of a certificate subject (`CN=Name, O="Org, Inc."`). */
function subjectNames(subject) {
  const out = [];
  const re = /(?:^|,\s*)(?:CN|O)=(?:"((?:[^"]|"")*)"|([^,]*))/gi;
  for (const m of String(subject || "").matchAll(re))
    out.push(
      (m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]).normalize("NFC").trim().toLowerCase(),
    );
  return out.filter(Boolean);
}

/**
 * Whether one name of the certificate subject IS the expected publisher: equal after NFC and lower-casing, whole name
 * only (never a part). PowerShell is told to print UTF-8, so a damaged letter (U+FFFD) is no match for anything, and
 * another spelling of the name (no accent folding) is another name.
 */
function publisherIsSigner(names, publisher) {
  const want = String(publisher || "")
    .normalize("NFC")
    .trim()
    .toLowerCase();
  return want !== "" && names.includes(want);
}

/**
 * Authenticode of a downloaded installer: Status Valid and the certificate's CN or O equal to `publisher` (any case,
 * never a part of the name). Only on Windows; elsewhere nothing is run and the answer is
 * `{ ok: false, unverified: true, reason: "unverified on this OS" }`. The file name goes to PowerShell in an
 * environment variable, never inside the script text. `run(script, env)` is the one place PowerShell starts.
 */
async function verifyAuthenticode(file, { publisher = "", platform = process.platform, run } = {}) {
  if (platform !== "win32")
    return {
      ok: false,
      status: "Unverified",
      signer: "",
      reason: "unverified on this OS",
      unverified: true,
    };
  const exec =
    run ||
    ((script, env) =>
      new Promise((resolve, reject) => {
        require("node:child_process").execFile(
          "powershell",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          { encoding: "utf8", timeout: 60_000, windowsHide: true, env },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
      }));
  try {
    const out = await exec(
      // The subject (a name with an umlaut) is printed as UTF-8 whatever the console's code page is.
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
        "$s = Get-AuthenticodeSignature -LiteralPath $env:FRIDAY_SIG; " +
        '"$($s.Status)|$($s.SignerCertificate.Subject)|$($s.SignerCertificate.Thumbprint)"',
      { ...process.env, FRIDAY_SIG: String(file) },
    );
    const [status = "", subject = ""] = String(out).trim().split("|");
    if (status.trim() !== "Valid")
      return {
        ok: false,
        status: status.trim() || "Unknown",
        signer: subject.trim(),
        reason: `the signature is ${status.trim() || "unreadable"}`,
      };
    const signer = subject.trim();
    if (publisher && !publisherIsSigner(subjectNames(signer), publisher))
      return {
        ok: false,
        status: "Valid",
        signer,
        reason: `signed by ${signer || "another publisher"}, not the expected publisher ${publisher}`,
      };
    return { ok: true, status: "Valid", signer, reason: "Valid" };
  } catch (error) {
    return { ok: false, status: "Error", signer: "", reason: shortError(error) };
  }
}

/**
 * Download the versioned file a `resolve` named and keep it only when it is what the source promised: the digest of
 * the official source (or the first-seen hash recorded for that version), the size seen at resolve time, the git blob
 * when one was recorded, and, for an installer that must be signed, the expected publisher's valid signature. The
 * bytes land in a unique staging file next to `dest`, every check runs on that file, and it is moved to `dest` last:
 * `dest` never holds unverified bytes, and an old file there survives a refusal. A file with no published digest at
 * all is accepted only when its row is installable (a digest source it could use, silent switches), names a
 * publisher and the signature really verifies. Never throws.
 */
/** This PC's line tier (electron/net-line.cjs), read lazily; any trouble reading it means the safe "ok" line. */
function lineOf(o) {
  try {
    return require("./net-line.cjs").lineProfile(o.root, { env: o.env, now: o.now });
  } catch {
    return {};
  }
}

async function download(resolved, opts = {}) {
  const o = settings(opts);
  const id = String(resolved?.id ?? "");
  const url = String(resolved?.url ?? "");
  let sha256 = "";
  let signer = "";
  let digestSource = String(resolved?.digestSource ?? "none");
  const done = (ok, reason, firstSeen = false) => {
    audit(
      {
        event: "download",
        id,
        version: resolved?.version ?? null,
        url,
        sha256: sha256 || null,
        digestSource,
        signer: signer || null,
        result: ok ? "ok" : "failed",
        reason: ok ? null : reason,
      },
      { root: o.root, env: o.env },
    );
    return ok
      ? { ok: true, path: o.dest, sha256, digestSource, firstSeen, signer, reason: null }
      : {
          ok: false,
          path: null,
          sha256: sha256 || null,
          digestSource,
          firstSeen: false,
          signer,
          reason,
        };
  };
  const dest = o.dest ? String(o.dest) : "";
  const stage = dest
    ? nodePath.join(
        nodePath.dirname(dest),
        `.pin-${process.pid}-${nodeCrypto.randomBytes(4).toString("hex")}-${nodePath.basename(dest)}`,
      )
    : "";
  const dropStage = () => nodeFs.rmSync(stage, { force: true });
  try {
    if (!resolved?.ok || !url) return done(false, "there is no address to download");
    if (!dest) return done(false, "no destination file was given");
    const extraHosts = Array.isArray(resolved.hosts) ? resolved.hosts : [];
    assertFetchable(url, extraHosts);
    if (isAliasUrl(url)) return done(false, "the address names a moving alias, not one version");
    let expected = isSha(String(resolved.sha256 ?? "")) ? String(resolved.sha256) : "";
    // An integrity counts only for the address it was recorded for; one recorded elsewhere is no digest of this file.
    const integrity =
      !expected && resolved.integrity && resolved.integrityUrl === url
        ? sriDigest(resolved.integrity)
        : null;
    const official = Boolean(expected || integrity || resolved.gitBlob);
    if (!official) {
      const stamp = stampOf(id, { root: o.root });
      if (stamp && stamp.version === resolved.version && isSha(stamp.sha256)) {
        expected = stamp.sha256;
        digestSource = "first-seen";
      }
    }
    // Nothing published and nothing seen before: only a signed installer of an installable row may be taken (a file
    // with no digest anywhere is pinned in its row's `knownGood` instead, never trusted on first sight).
    const trustOnFirstUse = !expected && !official;
    if (integrity && !expected) digestSource = "official";
    if (trustOnFirstUse && !(resolved.installable === true && resolved.publisher))
      return done(false, "no SHA-256 is published for this file, so it is not installed unchecked");
    const expectedSize = Number(resolved.size) > 0 ? Number(resolved.size) : 0;
    const maxBytes = Number(resolved.maxBytes) > 0 ? Number(resolved.maxBytes) : DEFAULT_MAX_BYTES;
    // The other official addresses of the same file, tried after the primary one against the very same digest.
    const roads = [url];
    for (const mirror of Array.isArray(resolved.mirrors) ? resolved.mirrors : []) {
      try {
        assertFetchable(mirror, extraHosts);
        if (!isAliasUrl(mirror) && !roads.includes(mirror)) roads.push(mirror);
      } catch {
        /* an address the rules refuse is not a road */
      }
    }
    const candidates = (want) =>
      roads.map((road) => ({ url: road, ...want, source: new URL(road).hostname }));
    let streamed = "";
    let streamed512 = "";
    // This PC's line (electron/net-line.cjs): a slow one is given longer silences and more asks of the same address.
    const line = o.line || lineOf(o);
    const fetchOne = async (u, d) => {
      const got = await fetchToFile(u, d, {
        fetchImpl: o.fetchImpl,
        extraHosts,
        expectedSize,
        maxBytes,
        extraAlgo: integrity && integrity.algo !== "sha256" ? integrity.algo : "",
        // Never shorter than the 60 s this always had: only a slow line waits longer.
        idleMs: Math.max(60_000, Number(line.stallMs) || 0),
        // A slow line asks over fewer connections (each one shares the same thin pipe); a fast one keeps the pool's own 8.
        ...(line.connections > 0
          ? { connections: Math.min(POOL_CONNECTIONS, line.connections) }
          : {}),
        sameUrlRetries: Math.min(4, Math.max(2, Math.floor((Number(line.retries) || 4) / 2))),
        ...(o.retryPauseMs !== undefined ? { retryPauseMs: o.retryPauseMs } : {}),
        ...(o.sleep ? { sleep: o.sleep } : {}),
      });
      streamed = got.sha256;
      streamed512 = got.extraDigest || "";
      return got;
    };
    // A file already at `dest` that is exactly the file this answer names (the published SHA-256, and the size seen at
    // resolve time when there is one) is not downloaded again: it was verified when it was put there, and the same
    // checks below (git blob, signature) still run on it. Nothing reaches the network.
    let reused = false;
    const wantSha = expected || (integrity && integrity.algo === "sha256" ? integrity.hex : "");
    if (wantSha && nodeFs.existsSync(dest)) {
      try {
        const size = nodeFs.statSync(dest).size;
        if (!(expectedSize > 0 && size !== expectedSize)) {
          const have = await hashPart(dest, "");
          if (have.sha256 === wantSha) {
            reused = true;
            streamed = have.sha256;
          }
        }
      } catch {
        reused = false;
      }
    }
    if (reused) {
      sha256 = streamed;
    } else if (integrity) {
      // A SHA3-256 is 64 hex like a SHA-256: the list carries it under that length, the check below reads the SHA3 sum.
      const want =
        integrity.algo === "sha512" ? { sha512: integrity.hex } : { sha256: integrity.hex };
      const got = await vendor.downloadVerified(candidates(want), {
        dest: stage,
        download: fetchOne,
        verify: async (_file, hex) => {
          const actual = integrity.algo === "sha256" ? streamed : streamed512;
          return actual === hex ? { ok: true, actual } : { ok: false, actual };
        },
      });
      if (!got.ok) return done(false, got.error);
      sha256 = streamed;
    } else if (expected) {
      const got = await vendor.downloadVerified(candidates({ sha256: expected }), {
        dest: stage,
        download: fetchOne,
        verify: async (_file, hex) =>
          streamed === hex ? { ok: true, actual: streamed } : { ok: false, actual: streamed },
      });
      if (!got.ok) {
        return done(
          false,
          digestSource === "first-seen"
            ? `first-seen hash of this version differs: ${got.error}`
            : got.error,
        );
      }
      sha256 = got.sha256;
    } else {
      let lastError = null;
      for (const road of roads) {
        try {
          await fetchOne(road, stage);
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (lastError) throw lastError;
      sha256 = streamed;
      // The hash seen now is only a record: it is "first-seen" when the signature or the git blob below vouches for
      // the file, and "none" when no check of the bytes exists at all.
      digestSource = trustOnFirstUse || resolved.gitBlob ? "first-seen" : "none";
    }
    // The file the checks read: the staged download, or the verified file that was already at `dest`.
    const checked = reused ? dest : stage;
    if (resolved.gitBlob) {
      const blob = await gitBlobSha1(checked);
      if (blob !== String(resolved.gitBlob).toLowerCase()) {
        dropStage();
        return done(false, "the git blob id of the file differs from the one the source named");
      }
    }
    const firstSeen = digestSource === "first-seen" && !expected;
    if (resolved.publisher) {
      const check =
        typeof o.verifySignature === "function"
          ? await o.verifySignature(checked, { publisher: resolved.publisher })
          : await verifyAuthenticode(checked, {
              publisher: resolved.publisher,
              platform: o.platform,
              run: o.run,
            });
      if (check.unverified && !trustOnFirstUse) signer = "unverified on this OS";
      else if (check.ok) signer = check.signer;
      else {
        dropStage();
        signer = check.signer || "";
        return done(false, `the signature was refused: ${check.reason}`);
      }
    }
    // Defender or the indexer often holds a just-written installer for a moment: EPERM, EBUSY and EACCES are retried.
    if (!reused)
      require("./safe-write.cjs").renameWithRetry(stage, dest, { fsApi: o.fsApi || nodeFs });
    const result = done(true, null, firstSeen);
    return reused ? { ...result, reused: true } : result;
  } catch (error) {
    try {
      dropStage();
    } catch {
      /* nothing left to drop */
    }
    return done(false, shortError(error));
  }
}

/* ------------------------------------------------------------------ update with rollback (D5) */

const asHealth = (r) =>
  r === false
    ? { ok: false, reason: "the health check failed" }
    : isObject(r)
      ? { ok: r.ok !== false, reason: r.reason ? String(r.reason) : "" }
      : { ok: true, reason: "" };

/**
 * Apply an update, check it, and put the old version back when the check fails: UPDATED when the new one is healthy,
 * KEPT (with a notice naming both versions) when it failed and the old one is back, FAILED when it failed and the
 * old one could not be restored.
 */
async function withRollback(id, { apply, health, restore, root, log, version, previous } = {}) {
  const base = root !== undefined ? root : defaultRoot();
  const old = previous ?? stampOf(id, { root: base })?.version ?? "";
  const label = `${id}${version ? ` ${version}` : ""}`;
  const back = old ? `${old} restored` : "the previous version restored";
  const say = typeof log === "function" ? log : () => {};
  // An update that cannot be checked cannot be rolled back either: it is not applied.
  if (typeof health !== "function") {
    const notice = `${label} was not updated: no health check was given`;
    say(notice);
    return { state: "NOTICE", reason: "no health check was given", notice };
  }
  let why = "";
  try {
    await apply();
    const checked = asHealth(await health());
    if (checked.ok) {
      audit({ event: "update", id, version: version ?? null, result: "ok" }, { root: base });
      return { state: "UPDATED", reason: null, notice: null };
    }
    why = `failed its health check (${checked.reason || "no reason given"})`;
  } catch (error) {
    why = `failed to install (${shortError(error)})`;
  }
  try {
    await restore();
  } catch (error) {
    const reason = `restore failed: ${shortError(error)}`;
    say(`${label} ${why}; ${reason}`);
    audit(
      { event: "update", id, version: version ?? null, result: "failed", reason },
      { root: base },
    );
    return {
      state: "FAILED",
      reason,
      notice: `${label} ${why}; the old version could not be restored`,
    };
  }
  const notice = `${label} ${why}; ${back}`;
  say(notice);
  audit(
    { event: "update", id, version: version ?? null, result: "rolled-back", reason: why },
    { root: base },
  );
  return { state: "KEPT", reason: why, notice };
}

/* ------------------------------------------------------------------ command line */

function parseFlags(argv) {
  const flags = {};
  const rest = [];
  const withValue = new Set([
    "--root",
    "--dest",
    "--version",
    "--sha256",
    "--path",
    "--url",
    "--digest-source",
    "--signer",
    "--installed-version",
    "--installed-sha256",
    "--installed-path",
    "--run-id",
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (withValue.has(arg)) flags[arg.slice(2)] = argv[(i += 1)];
    else if (arg.startsWith("--")) flags[arg.slice(2)] = true;
    else rest.push(arg);
  }
  return { flags, rest };
}

/**
 * `resolve "<id>"`, `download "<id>" --dest FILE` and `record "<id>" --version V --sha256 H --path P`: one JSON line on
 * stdout, exit code 0 when the answer is usable (installed, reused or downloaded) and 2 when nothing can be done.
 */
async function runCli(argv, deps = {}) {
  const { flags, rest } = parseFlags(Array.isArray(argv) ? argv : []);
  const [command, id] = rest;
  const write =
    typeof deps.write === "function" ? deps.write : (text) => process.stdout.write(text);
  const base = {
    ...(flags.root ? { root: String(flags.root) } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.toolSources ? { toolSources: deps.toolSources } : {}),
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(flags.offline ? { offline: true } : {}),
    ...(flags.refresh ? { refresh: true } : {}),
    ...(flags["run-id"] ? { runId: String(flags["run-id"]) } : {}),
  };
  const say = (doc) => write(`${JSON.stringify(doc)}\n`);
  const installed = flags["installed-version"]
    ? {
        version: String(flags["installed-version"]),
        ...(flags["installed-sha256"] ? { sha256: String(flags["installed-sha256"]) } : {}),
        ...(flags["installed-path"] ? { path: String(flags["installed-path"]) } : {}),
      }
    : undefined;
  try {
    if (command === "resolve" && id) {
      const got = await resolve(id, { ...base, ...(installed ? { installed } : {}) });
      say(got);
      return got.ok && got.action !== "none" ? 0 : 2;
    }
    if (command === "download" && id) {
      const got = await resolve(id, { ...base, ...(installed ? { installed } : {}) });
      if (!got.ok || !got.url) {
        say({ ok: false, id, path: null, reason: got.reason || "there is nothing to download" });
        return 2;
      }
      const dl = await download(got, { ...base, dest: flags.dest ? String(flags.dest) : "" });
      say({ id, version: got.version, ...dl });
      return dl.ok ? 0 : 2;
    }
    if (command === "record" && id) {
      // A stamp seeds the first-seen hash of a version: the hash must be that of the file the caller says it installed.
      if (flags.sha256) {
        const onDisk = flags.path ? await hashFile(String(flags.path)) : null;
        if (!onDisk || onDisk !== String(flags.sha256).toLowerCase()) {
          say({
            ok: false,
            id,
            reason:
              "the --sha256 given is not the hash of the file at --path; nothing was recorded",
          });
          return 2;
        }
      }
      const ok = recordInstall(
        id,
        {
          version: flags.version,
          sha256: flags.sha256 || "",
          path: flags.path || "",
          url: flags.url || "",
          digestSource: flags["digest-source"] || "",
          signer: flags.signer || "",
        },
        { root: base.root },
      );
      say({ ok, id });
      return ok ? 0 : 2;
    }
  } catch (error) {
    say({ ok: false, id: id || "", action: "none", reason: shortError(error) });
    return 2;
  }
  say({
    ok: false,
    action: "none",
    reason: 'usage: pin-resolver <resolve|download|record> "<id>" [flags]',
  });
  return 2;
}

if (require.main === module) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

module.exports = {
  resolve,
  readResolved,
  download,
  fetchToFile,
  recordInstall,
  stampOf,
  stampCovers,
  withRollback,
  verifyAuthenticode,
  hostAllowed,
  isStableVersion,
  compareVersions,
  isAliasUrl,
  createHasher,
  audit,
  runCli,
};
