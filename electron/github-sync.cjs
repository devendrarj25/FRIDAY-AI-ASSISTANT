// FRIDAY · GitHub update source.
//
// Connects the FRIDAY workspace to its own repository (public or private) so
// updates can arrive the same way any desktop app receives them: check the
// remote ref, download the source archive, hand it to the existing importer
// (electron/importer.cjs) which backs up, diffs and applies it, then record
// which ref is installed so the next check knows what changed.
//
// Nothing here writes into the workspace directly — the importer owns every
// write, backup and rollback. The GitHub token is NOT part of this config: it
// lives encrypted in the canonical credential store
// (<FRIDAY_ROOT>/security/credentials), handled by electron/credentials.cjs.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
// One semver implementation for the whole release system (workflow + desktop).
const { compareBuilds } = require("./release-engine-loader.cjs").releaseEngine();

const credentials = require("./credentials.cjs");
const safeWrite = require("./safe-write.cjs");
// Loaded up front so net-fetch notes the global fetch before anything replaces it.
const { fetchCompat } = require("./net-fetch.cjs");
const netCause = require("./net-cause.cjs");

const API = "https://api.github.com";

/**
 * What a release's source zip may change inside an INSTALLED app: capability
 * packs and docs. The program itself (electron, kernel, src, scripts) comes from
 * the installer, and memory, brain data and settings are the owner's and are
 * never part of an update.
 */
const CONTENT_AREAS = Object.freeze([
  "modules",
  "plugins",
  "agents",
  "skills",
  "workflows",
  "resources",
  "docs",
]);

/** The one credential id used by the whole GitHub release/update system. */
const TOKEN_ID = "github.token";

/**
 * The credential Settings → Updates uses. It only ever READS (releases, assets,
 * the source zip), so it can be a fine-grained token with Contents: Read-only.
 * Push, pull request and release work (Friday Hub) keep using TOKEN_ID. An older
 * install that has only TOKEN_ID keeps updating with it until an update token is
 * added; nothing else about the update path changes.
 */
const UPDATE_TOKEN_ID = "github.update.token";

const configFile = (root) => path.join(root, "config", "github.json");

/** owner/name, including when the owner pastes a github.com URL. */
function normalizeRepo(repo) {
  let value = String(repo || "").trim();
  value = value.replace(/^git@github\.com:/i, "");
  value = value.replace(/^ssh:\/\/git@github\.com\//i, "");
  value = value.replace(/^https?:\/\/(www\.)?github\.com\//i, "");
  value = value.replace(/\.git$/i, "");
  value = value.replace(/\/+$/, "");
  const parts = value.split("/").filter(Boolean);
  if (parts.length >= 2) return `${parts[0]}/${parts[1]}`;
  return value;
}

function sameRepo(a, b) {
  return (
    normalizeRepo(a).toLowerCase() === normalizeRepo(b).toLowerCase() && Boolean(normalizeRepo(a))
  );
}

function loadConfig(root, override = {}) {
  const cfg = { ...readConfig(root), ...override };
  cfg.repo = normalizeRepo(cfg.repo);
  return cfg;
}

const DEFAULTS = {
  repo: "", // "owner/name"
  branch: "main",
  channel: "branch", // "branch" | "release" — a packaged FRIDAY is forced to "release"
  // Update channel — the ONE switch that decides which published builds this
  // FRIDAY is even allowed to see:
  //   stable → official GitHub Releases only (default, production)
  //   test   → test/pre-release builds only, always labelled TEST
  // The two channels keep separate installed-ref state so switching back to
  // stable hides every test build again and never mixes the two histories.
  updateChannel: "stable",
  // Reading is harmless (a packaged FRIDAY only ever notifies; installing always
  // waits for the owner), so a connected repository is watched unless switched off.
  autoCheck: true,
  // Fetch and verify the new installer in the background (download only; the
  // install always waits for the owner). Never for a TEST build.
  autoDownload: true,
  intervalHours: 6,
  autoApply: false, // when false FRIDAY asks before applying
  // FRIDAY never pushes source on her own. A push happens only when the owner
  // asks for it on Friday Hub; this stays false unless it is turned on
  // deliberately, and even then every push is an explicit action.
  autoPush: false,
  appliedRef: null, // sha or tag currently installed (stable channel)
  appliedAt: 0,
  testAppliedRef: null, // last test build installed — never touches stable state
  testAppliedAt: 0,
  lastCheck: 0,
  lastCheckError: "", // why the last background check failed (non-secret)
  lastFailedAt: 0,
  nextRetryAt: 0, // when the background check tries again after a failure
  sourceZipBytes: 0, // size of the last source archive, the estimate for the next progress bar
  history: [],
};

/** Only these two values may ever reach disk as the update channel. */
const normalizeUpdateChannel = (value) =>
  String(value || "")
    .trim()
    .toLowerCase() === "test"
    ? "test"
    : "stable";

/**
 * Is this published release a TEST build rather than an official release?
 * A release counts as test when GitHub marks it pre-release, or when its tag,
 * name or artifacts identify it as a test/branch build.
 */
function isTestRelease(release = {}) {
  if (release.prerelease === true) return true;
  const text = `${release.tag_name || release.tag || ""} ${release.name || ""}`.toLowerCase();
  if (/(^|[-_/])(test|rc|beta|alpha|nightly|preview)([-_.0-9]|$)/.test(text)) return true;
  return (release.assets || []).some((a) => /friday-test/i.test(a.name || ""));
}

/** Read the stored config on disk (token excluded — it is never kept here). */
function readStored(root) {
  if (!root) return { ...DEFAULTS };
  // A half-written github.json falls back to its last good copy (.bak) before the defaults, so the connected repo
  // and the channel are not lost to a power cut.
  const { value } = safeWrite.readJsonSafe(configFile(root), null);
  return value && typeof value === "object" ? { ...DEFAULTS, ...value } : { ...DEFAULTS };
}

/**
 * Config + the decrypted token, for main-process use only.
 * A token found in a historical github.json is moved into the encrypted store
 * once and erased from the config file.
 */
// Roots whose historical config token is being moved into the encrypted store right now.
const adopting = new Map();

/** Resolves when a running move of a historical config token has finished. */
const whenAdopted = (root) => adopting.get(root) || Promise.resolve();

/**
 * Move a token found in a historical github.json into the encrypted store. The config file is
 * blanked only after the store accepted the token, so a failed save never loses it.
 */
function adoptConfigToken(root, token) {
  if (adopting.has(root)) return;
  const running = credentials
    .adoptLegacySecret(root, TOKEN_ID, token)
    .then((adopted) => {
      if (!adopted) return;
      const stored = readStored(root);
      if (!stored.token) return;
      delete stored.token;
      try {
        safeWrite.writeJsonSafe(configFile(root), stored);
        // The rolling copy still holds the historical token: drop it, the encrypted store has the token now.
        fs.rmSync(`${configFile(root)}.bak`, { force: true });
      } catch {
        /* the credential store is authoritative from now on regardless */
      }
    })
    .catch(() => {})
    .finally(() => adopting.delete(root));
  adopting.set(root, running);
}

function readConfig(root) {
  const stored = readStored(root);
  if (!root) return { ...stored, token: "" };
  const legacy = stored.token || "";
  if (legacy) {
    adoptConfigToken(root, legacy);
    delete stored.token;
  }
  return {
    ...stored,
    token: credentials.getSecret(root, TOKEN_ID) || legacy,
    updateToken: credentials.getSecret(root, UPDATE_TOKEN_ID),
  };
}

/** The same config seen by the update path: its own token, GET-only. */
function updateCfg(cfg = {}) {
  const own = String(cfg.updateToken || "");
  return {
    ...cfg,
    token: own || cfg.token || "",
    tokenKind: own ? "update" : cfg.token ? "shared" : "none",
    readOnly: true,
  };
}

/** Non-secret config fields only. A token in the patch is ignored here; `writeConfig` stores it encrypted. */
function writeStoredConfig(root, patch) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const { token: _token, updateToken: _updateToken, ...rest } = patch || {};
  const next = { ...readStored(root), ...rest };
  delete next.token;
  delete next.updateToken;
  if (Array.isArray(next.connections)) next.connections = sanitizeConnections(next.connections);
  // Anything unknown collapses to stable: the safe, official-releases-only side.
  next.updateChannel = normalizeUpdateChannel(next.updateChannel);

  if (typeof next.repo === "string") next.repo = normalizeRepo(next.repo);
  fs.mkdirSync(path.dirname(configFile(root)), { recursive: true });
  safeWrite.writeJsonSafe(configFile(root), next);
  return {
    ok: true,
    config: {
      ...publicConfig(next),
      hasToken: credentials.hasSecret(root, TOKEN_ID),
      hasUpdateToken: credentials.hasSecret(root, UPDATE_TOKEN_ID),
      updateTokenShared:
        !credentials.hasSecret(root, UPDATE_TOKEN_ID) && credentials.hasSecret(root, TOKEN_ID),
    },
  };
}

/** Config plus tokens. A token never reaches disk as plain config: it is encrypted, asynchronously. */
async function writeConfig(root, patch) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const { token, updateToken } = patch || {};
  if (token !== undefined) {
    const saved = await credentials.setSecret(root, TOKEN_ID, token || "");
    if (!saved.ok) return saved;
  }
  if (updateToken !== undefined) {
    const saved = await credentials.setSecret(root, UPDATE_TOKEN_ID, updateToken || "");
    if (!saved.ok) return saved;
  }
  return writeStoredConfig(root, patch);
}

/** The renderer never receives the token itself, only whether one is stored. */
function publicConfig(cfg) {
  const { token, updateToken, connections, selectedConnectionId, selfPrivate, ...rest } = cfg;
  return {
    ...rest,
    hasToken: Boolean(token) || (rest.tokenStored ?? false),
    hasUpdateToken: Boolean(updateToken),
    updateTokenShared: !updateToken && Boolean(token),
    encryptedStore: credentials.encryptionAvailable(),
  };
}

// Conditional requests: GitHub answers 304 when nothing changed, and an
// authenticated 304 does not count against the rate limit. ETags belong to the
// token that received them, so the key carries a short fingerprint of it.
const etagCache = new Map();
const ETAG_LIMIT = 64;
const etagKey = (cfg, endpoint) =>
  `${cfg.token ? crypto.createHash("sha256").update(cfg.token).digest("hex").slice(0, 8) : "-"}:${endpoint}`;

const clockTime = (ms) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * What a response says about the token and the request budget: classic tokens list their scopes in
 * X-OAuth-Scopes (fine-grained tokens send none), and X-RateLimit-* tell how many requests are left.
 */
function responseMeta(res) {
  const get = (name) => res.headers?.get?.(name);
  const raw = get("x-oauth-scopes");
  const limit = Number(get("x-ratelimit-limit"));
  const remaining = Number(get("x-ratelimit-remaining"));
  const reset = Number(get("x-ratelimit-reset"));
  const expires = get("github-authentication-token-expiration");
  const expiresAt = expires ? Date.parse(String(expires)) : NaN;
  return {
    ...(Number.isFinite(expiresAt) ? { tokenExpiresAt: expiresAt } : {}),
    ...(raw !== null && raw !== undefined
      ? {
          scopes: String(raw)
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean),
        }
      : {}),
    ...(Number.isFinite(limit) && get("x-ratelimit-limit") !== null
      ? { rate: { limit, remaining, resetAt: reset * 1000 || 0 } }
      : {}),
  };
}

/**
 * Can this token read a repository? Classic tokens need "repo" for a private one ("public_repo" is
 * enough only for a public one); a fine-grained token sends no scope header and is judged by the
 * repository answer alone. Returns { kind, scopes, sufficient, message }.
 */
function tokenScopeReport({ token, scopes, repoPrivate }) {
  if (!token) return { kind: "none", scopes: [], sufficient: !repoPrivate, message: "" };
  if (!Array.isArray(scopes)) {
    return { kind: "fine-grained", scopes: [], sufficient: true, message: "" };
  }
  const has = (name) => scopes.includes(name);
  const full = has("repo");
  const sufficient = repoPrivate ? full : full || has("public_repo");
  return {
    kind: "classic",
    scopes,
    sufficient,
    message: sufficient
      ? ""
      : repoPrivate
        ? "This classic token has no repo scope, so it cannot read a private repository. Give it the repo scope, or use a fine-grained token with Contents: Read-only."
        : "This classic token has neither repo nor public_repo, so GitHub may refuse downloads. Give it public_repo, or use a fine-grained token with Contents: Read-only.",
  };
}

/**
 * The release reads that github.com answers too, for a public repository read without a token: the list and one
 * tag. Returns { repo, tag } or null (anything else has no web twin).
 */
function webRoute(cfg, endpoint, method) {
  if (cfg.token || String(method).toUpperCase() !== "GET") return null;
  const hit = /^\/repos\/([\w.-]+\/[\w.-]+)\/releases(?:\/tags\/([^/?#]+)|\?[^#]*)?$/.exec(
    endpoint,
  );
  if (!hit) return null;
  return {
    repo: hit[1],
    tag: hit[2] ? decodeURIComponent(hit[2]) : "",
    page: /[?&]page=(\d+)/.exec(endpoint)?.[1],
  };
}

/** The size of a release file, read from the answer to a one-byte range request (0 when unknown). */
async function probeAssetBytes(url) {
  try {
    const res = await fetchCompat(url, {
      headers: { "user-agent": "FRIDAY", range: "bytes=0-0" },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    });
    const total = /\/(\d+)\s*$/.exec(String(res.headers?.get?.("content-range") || ""))?.[1];
    const length = res.status === 200 ? Number(res.headers?.get?.("content-length")) : 0;
    await res.body?.cancel?.().catch?.(() => {});
    return Number(total) || length || 0;
  } catch {
    return 0;
  }
}

/** Sizes for the files the page does not print exactly (setup, portable, archives): they drive segments, progress and ETA. */
async function sizeWebAssets(releases, count) {
  const wanted = /\.(?:exe|zip|7z|msi|blockmap)$/i;
  const jobs = [];
  for (const release of releases.slice(0, count)) {
    for (const asset of release.assets || []) {
      if (!asset.size && wanted.test(asset.name || "") && asset.browser_download_url)
        jobs.push(async () => {
          asset.size = await probeAssetBytes(asset.browser_download_url);
        });
    }
  }
  await Promise.all(jobs.slice(0, 12).map((run) => run()));
}

/**
 * A GitHub read: the API first. A public repository without a token that the API cannot answer (limit used up,
 * 403, a server error, no route) is answered at once from the github.com pages instead, with no wait and no second
 * ask, and while the shared limit gate holds the API is not asked at all. Both roads failing gives one clear error.
 */
async function api(cfg, endpoint, opts = {}) {
  const route = webRoute(cfg, endpoint, opts.method || "GET");
  if (!route) return apiDirect(cfg, endpoint, opts);
  const sources = require("./vendor-sources.cjs");
  const gate = sources.defaultGithubGate();
  const until = gate.limitedUntil();
  let first;
  if (until) {
    first = {
      ok: false,
      status: 403,
      rateLimited: true,
      resetAt: until,
      error: `GitHub's API limit is used up until ${clockTime(until)}.`,
    };
  } else {
    first = await apiDirect(cfg, endpoint, { ...opts, fast: true });
    if (first.ok || first.status === 404 || first.status === 401) return first;
    if (first.rateLimited) gate.note({ resetMs: first.resetAt, status: first.status });
  }
  try {
    const releases =
      route.page && Number(route.page) > 1
        ? []
        : await sources.githubWebReleases(route.repo, {
            tag: route.tag,
            assetsFor: route.tag ? 1 : 3,
          });
    await sizeWebAssets(releases, route.tag ? 1 : 2);
    return { ok: true, status: 200, body: route.tag ? releases[0] : releases, viaWeb: true };
  } catch (error) {
    return {
      ...first,
      webTried: true,
      retryable: true,
      error: `${first.error} The github.com pages did not answer either (${String(error?.message || error).slice(0, 120)}). Press Retry.`,
    };
  }
}

async function apiDirect(cfg, endpoint, { method = "GET", body, fast = false } = {}) {
  // The update path only reads. A write that reaches it is a bug, so it stops here.
  if (cfg.readOnly && String(method).toUpperCase() !== "GET") {
    return { ok: false, status: 0, error: "The update connection is read-only." };
  }
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "FRIDAY",
    "x-github-api-version": "2022-11-28",
  };
  if (cfg.token) headers.authorization = `Bearer ${cfg.token}`;
  if (body) headers["content-type"] = "application/json";
  const isRead = String(method).toUpperCase() === "GET";
  const key = isRead ? etagKey(cfg, endpoint) : "";
  const cached = isRead ? etagCache.get(key) : null;
  if (cached) headers["if-none-match"] = cached.etag;
  let res;
  for (let attempt = 1; attempt <= (isRead ? 2 : 1); attempt += 1) {
    try {
      res = await fetchCompat(`${API}${endpoint}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      // A rate limit or a server hiccup on a read is worth one more try.
      if (!fast && isRead && attempt === 1 && (res.status === 429 || res.status >= 502)) {
        const wait = Math.min(Number(res.headers?.get?.("retry-after")) || 1, 5) * 1000;
        await res.body?.cancel?.().catch?.(() => {});
        await new Promise((resolve) => setTimeout(resolve, wait));
        continue;
      }
      break;
    } catch (error) {
      if (!fast && isRead && attempt === 1) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        continue;
      }
      // No network, DNS or proxy failure — this is not an auth problem, so the
      // stored credential must never be discarded because of it.
      // Say the true cause (certificate, DNS, timeout, proxy), never a blanket "offline".
      const cause = netCause.classifyNetworkError(error);
      return {
        ok: false,
        status: 0,
        offline: true,
        cause: cause.kind,
        error: `GitHub is unreachable: ${netCause.describeNetworkError(error)}.`,
        detail: String(error?.message || error),
      };
    }
  }
  if (res.status === 304 && cached) {
    return {
      ok: true,
      status: 200,
      body: structuredClone(cached.body),
      cached: true,
      ...(cached.meta || {}),
      etag: cached.etag,
    };
  }
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    // GitHub reports an exhausted request limit as 403 (or 429), which is not a
    // bad token: say so, and say when it resets, instead of asking for a new one.
    const remaining = res.headers?.get?.("x-ratelimit-remaining");
    if (
      res.status === 429 ||
      (res.status === 403 && (remaining === "0" || /rate limit/i.test(parsed?.message || "")))
    ) {
      const resetAt = Number(res.headers?.get?.("x-ratelimit-reset")) * 1000 || 0;
      return {
        ok: false,
        status: res.status,
        rateLimited: true,
        resetAt,
        error: `GitHub's rate limit is used up${resetAt ? ` until ${clockTime(resetAt)}` : " for now"}. ${
          cfg.token
            ? "Try again after that."
            : "A read-only token raises the limit from 60 to 5,000 requests an hour."
        }`,
      };
    }
    const reason =
      res.status === 404
        ? "Repository not found — check the name, and add a token if it is private."
        : res.status === 401 || res.status === 403
          ? parsed?.message
            ? cfg.readOnly
              ? `${parsed.message} The update token needs Contents: Read-only on this repository.`
              : parsed.message
            : cfg.readOnly
              ? "GitHub rejected the token. The update token needs Contents: Read-only on this repository."
              : "GitHub rejected the token. A FRIDAY token needs fine-grained permissions Contents: Read and write, Actions: Read and write on this repository."
          : parsed?.message || `GitHub error ${res.status}`;
    return { ok: false, status: res.status, error: reason };
  }

  const etag = isRead ? res.headers?.get?.("etag") : "";
  const meta = responseMeta(res);
  if (etag) {
    etagCache.delete(key);
    etagCache.set(key, { etag, body: structuredClone(parsed), meta });
    if (etagCache.size > ETAG_LIMIT) etagCache.delete(etagCache.keys().next().value);
  }
  return { ok: true, status: res.status, body: parsed, ...meta, ...(etag ? { etag } : {}) };
}

/** Verify the connection and report what FRIDAY can see. */
async function testConnection(root, override = {}) {
  const cfg = loadConfig(root, override);
  if (!cfg.repo) return { ok: false, error: "Enter a repository as owner/name." };
  const repo = await api(cfg, `/repos/${cfg.repo}`);
  if (!repo.ok) return repo;

  // A release needs more than read access: Contents (push) to tag and commit
  // the version, and Actions to start the FRIDAY Release workflow.
  const perms = repo.body.permissions || {};
  const contents = Boolean(perms.push || perms.admin || perms.maintain);
  const workflow = cfg.token
    ? await api(cfg, `/repos/${cfg.repo}/actions/workflows/release.yml`)
    : { ok: false, status: 401 };
  const actions = Boolean(workflow.ok);

  return {
    ok: true,
    repo: repo.body.full_name,
    private: Boolean(repo.body.private),
    defaultBranch: repo.body.default_branch,
    pushedAt: repo.body.pushed_at,
    authenticated: Boolean(cfg.token),
    permissions: {
      contents,
      actions,
      releaseWorkflow: actions,
    },
    canRelease: Boolean(cfg.token) && contents && actions,
    warning: !cfg.token
      ? "Read-only: add a fine-grained token with Contents: Read and write and Actions: Read and write to release."
      : !contents
        ? "The token can read this repository but cannot write — set Contents: Read and write on the token."
        : !actions
          ? "The FRIDAY Release workflow is not reachable — push .github/workflows/release.yml and set Actions: Read and write on the token."
          : "",
  };
}

/**
 * Settings → Updates "Test connection": can FRIDAY read this repository, and
 * what would she find there? Read-only from end to end. It reports the scope of
 * the token it used, so the owner can tell a safe read-only token from one that
 * could also write, and it lists the newest official and test releases so the
 * panel can say exactly what will arrive.
 */
async function testUpdateSource(root, override = {}) {
  const cfg = updateCfg(loadConfig(root, override));
  if (!cfg.repo) return { ok: false, error: "Enter a repository as owner/name." };
  const repo = await api(cfg, `/repos/${cfg.repo}`);
  if (!repo.ok) {
    return repo.status === 404 && !cfg.token
      ? {
          ...repo,
          error:
            "Repository not found — check the name, and add a token if it is private (a fine-grained token with Contents: Read-only is enough), then test again.",
        }
      : repo;
  }
  const perms = repo.body.permissions || {};
  const canWrite = Boolean(perms.push || perms.admin || perms.maintain);
  const list = await api(cfg, `/repos/${cfg.repo}/releases?per_page=30`);
  const published = list.ok && Array.isArray(list.body) ? list.body.filter((r) => !r.draft) : [];
  const newest = (rows) =>
    [...rows].sort((a, b) => compareBuilds(b.tag_name, a.tag_name))[0] || null;
  const official = newest(published.filter((r) => !isTestRelease(r)));
  const test = newest(published.filter((r) => isTestRelease(r)));
  const summary = (release) =>
    release
      ? {
          tag: release.tag_name,
          title: release.name || release.tag_name,
          at: Date.parse(release.published_at || "") || 0,
          files: describeFiles((release.assets || []).map(mapReleaseAsset), "").length,
        }
      : null;
  const tokenScope = !cfg.token ? "none" : canWrite ? "write-capable" : "read-only";
  const scopeReport = tokenScopeReport({
    token: cfg.token,
    scopes: repo.scopes,
    repoPrivate: repo.body.private === true,
  });
  const notes = [];
  if (scopeReport.message) notes.push(scopeReport.message);
  if (!cfg.token && repo.body.private !== true) {
    notes.push("Public repository: no token is needed. Add one only if GitHub rate-limits you.");
  }
  if (cfg.tokenKind === "shared") {
    notes.push(
      "Updates are using the same token as Friday Hub, which can write. Add a read-only update token here so updates can only read.",
    );
  } else if (tokenScope === "write-capable") {
    notes.push(
      "This token can also write to the repository. Updates only read, but a read-only token (Contents: Read-only) is safer.",
    );
  }
  if (!list.ok) {
    notes.push(
      cfg.token
        ? "The token can see the repository but cannot read its releases. Set Contents: Read-only (classic token: the repo scope), then test again."
        : `The releases could not be read (${list.error || "no answer"}).`,
    );
  } else if (!official && !test) {
    notes.push(
      "No release is published yet, so there is nothing to install. Source updates still work from the branch.",
    );
  }
  return {
    ok: true,
    repo: repo.body.full_name,
    private: Boolean(repo.body.private),
    defaultBranch: repo.body.default_branch,
    pushedAt: repo.body.pushed_at,
    authenticated: Boolean(cfg.token),
    tokenKind: cfg.tokenKind,
    tokenScope,
    tokenType: scopeReport.kind,
    tokenScopes: scopeReport.scopes,
    tokenScopeSufficient: scopeReport.sufficient,
    ...(repo.rate ? { rateLimit: repo.rate } : {}),
    ...(repo.tokenExpiresAt ? { tokenExpiresAt: repo.tokenExpiresAt } : {}),
    readOnly: tokenScope !== "write-capable",
    latestOfficial: summary(official),
    latestTest: summary(test),
    releasesChecked: published.length,
    releasesError: list.ok ? "" : list.error || "",
    warning: notes.join(" "),
    notes,
  };
}

// ------------------------------------------------------- persistent session
/**
 * FRIDAY is single-user and private: the owner enters the token once and it
 * stays. This is the one place that decides what "connected" means, so the
 * renderer never has to hold or re-ask for the credential.
 *
 *   connected        — repository reachable (public without a token, or with
 *                      the stored credential for private / rate-limited access)
 *   auth-failed      — GitHub rejected the stored token (401/403)
 *   reauth-required  — the repo is private or blocked and no usable token is stored
 *   offline          — GitHub could not be reached; the credential is kept
 *   not-configured   — no repository yet
 */
let session = {
  state: "unknown",
  repo: "",
  at: 0,
  message: "",
  canRelease: false,
  hasToken: false,
  private: false,
};

const sessionSnapshot = () => ({ ...session });

function setSession(next) {
  // Replace, do not merge: a later public connect must not keep private: true
  // from the previous session.
  session = {
    state: "unknown",
    repo: "",
    message: "",
    canRelease: false,
    hasToken: false,
    private: false,
    ...next,
    at: Date.now(),
  };
  return sessionSnapshot();
}

/**
 * Load the stored credential and verify the configured repository. Called at
 * startup and after any change; it never clears the token, not even on a
 * failure — only the owner may replace or remove it.
 */
async function connect(root, override = {}) {
  const cfg = loadConfig(root, override);
  if (!cfg.repo)
    return setSession({
      state: "not-configured",
      repo: "",
      message: "No repository is configured yet.",
      canRelease: false,
      hasToken: Boolean(cfg.token),
    });

  // Public repos are reachable without a token. Skipping the live check used to
  // mark every token-less repo as reauth-required, so a successful public
  // Test connection never persisted as CONNECTED across refresh or restart.
  // Reachability is the update path's: its own read-only token, or none for a
  // public repository. Whether the Hub token can release is a separate question.
  const test = await testUpdateSource(root, override);
  const hasToken = Boolean(cfg.token) || Boolean(cfg.updateToken);
  if (test.ok) {
    const release = cfg.token ? await testConnection(root, override) : null;
    return setSession({
      state: "connected",
      repo: test.repo,
      private: test.private,
      message: test.warning || "",
      canRelease: Boolean(release?.canRelease),
      hasToken,
    });
  }
  if (test.rateLimited)
    return setSession({
      state: "offline",
      repo: cfg.repo,
      message: test.error,
      canRelease: false,
      hasToken,
    });
  if (test.offline || test.status === 0)
    return setSession({
      state: "offline",
      repo: cfg.repo,
      message: test.error || "GitHub is unreachable.",
      canRelease: false,
      hasToken,
    });
  if (!hasToken)
    return setSession({
      state: "reauth-required",
      repo: cfg.repo,
      message: test.error || "A GitHub token is required for this private repository.",
      canRelease: false,
      hasToken: false,
    });
  return setSession({
    state: test.status === 401 || test.status === 403 ? "auth-failed" : "reauth-required",
    repo: cfg.repo,
    message: test.error || "GitHub refused the stored credential.",
    canRelease: false,
    hasToken: true,
  });
}

/** Current session without touching the network (used by the settings UI). */
const connection = () => sessionSnapshot();

const API_ASSET_URL = /^https?:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases\/assets\/(\d+)/i;

/**
 * Normalize a GitHub release asset so later steps can use the API asset URL
 * (required for private repos) without inferring the channel from a filename.
 */
/**
 * What a published file is and what FRIDAY does with it, from its name alone.
 * `kind` drives the Updates panel's guide and decides which actions it offers;
 * `installable` is true only for the programs FRIDAY may run after the owner
 * says yes. Anything unknown is kept as "other" and is never run.
 */
function classifyAsset(name = "") {
  const n = String(name).toLowerCase();
  const rows = [
    [
      /friday-update\.json$/,
      "update-manifest",
      "Release manifest",
      "Lists every file of this release with its SHA-256. FRIDAY reads it to check each download; it is never installed.",
      false,
    ],
    [
      /sha256sums(\.txt)?$|\.sha256$/,
      "checksums",
      "Checksums",
      "The published SHA-256 of each file, a second way to verify a download. Never installed.",
      false,
    ],
    [
      /latest\.yml$|\.blockmap$/,
      "updater-metadata",
      "Updater metadata",
      "Technical files for installer updaters. FRIDAY keeps them with the release and does not run them.",
      false,
    ],
    [
      /changelog|release-notes|\.md$/,
      "notes",
      "Release notes",
      "What changed in this release. Shown in the panel; never installed.",
      false,
    ],
    [
      /(^|[-_.])setup([-_.]|$).*\.exe$|installer.*\.exe$/,
      "installer",
      "Windows installer",
      "The full FRIDAY app. Updates the installed copy in place and restarts it; your data, settings, models and downloads stay.",
      true,
    ],
    [
      /portable.*\.exe$/,
      "portable",
      "Portable app",
      "A copy of FRIDAY that runs without installing. Download it to a folder you choose; it does not replace the installed app.",
      true,
    ],
    [
      /\.(zip|tar\.gz|tgz)$/,
      "source-archive",
      "Source archive",
      "Files and code of this release. FRIDAY scans it, shows what would change, backs up, and merges it into a source checkout only when you apply it.",
      false,
    ],
    [
      /\.exe$/,
      "program",
      "Program",
      "A Windows program published with this release. Download only; FRIDAY does not run it by itself.",
      false,
    ],
  ];
  for (const [pattern, kind, label, purpose, installable] of rows) {
    if (pattern.test(n)) return { kind, label, purpose, installable };
  }
  return {
    kind: "other",
    label: "Other file",
    purpose: "Published with this release. FRIDAY keeps it for you to open; it never runs it.",
    installable: false,
  };
}

function mapReleaseAsset(a = {}) {
  const apiMatch = String(a.apiUrl || a.url || "").match(API_ASSET_URL);
  const apiUrl = a.apiUrl || (apiMatch ? apiMatch[0] : null);
  const browser =
    a.browser_download_url || (apiMatch && String(a.url || "") === apiMatch[0] ? "" : a.url) || "";
  const idNum = a.id != null ? Number(a.id) : apiMatch ? Number(apiMatch[1]) : Number.NaN;
  return {
    name: a.name || "",
    url: browser || String(a.url || a.browser_download_url || ""),
    apiUrl: apiUrl || null,
    id: Number.isFinite(idNum) ? idNum : null,
    bytes: Number(a.size ?? a.bytes ?? 0) || 0,
    ...classifyAsset(a.name),
  };
}

/** Prefer the GitHub API asset endpoint; fall back to the browser download URL. */
function assetDownloadUrl(asset, repo, token) {
  if (!asset) return "";
  // A public repository read without a token goes through github.com, which is not counted against the
  // 60-requests-an-hour anonymous API limit. A stored token keeps the API URL (the only one a private repo serves).
  if (token === "" && /^https:\/\/github\.com\//i.test(String(asset.url || ""))) return asset.url;
  if (asset.apiUrl) return asset.apiUrl;
  if (asset.id && repo) return `${API}/repos/${repo}/releases/assets/${asset.id}`;
  return asset.url || "";
}

function isGithubApiUrl(url) {
  try {
    return new URL(url).hostname.toLowerCase() === "api.github.com";
  } catch {
    return false;
  }
}

/**
 * Authorization is sent only to api.github.com. GitHub's CDN rejects a
 * forwarded Bearer token after the 302 to objects.githubusercontent.com.
 */
function downloadHeaders(url, token, extra = {}) {
  const headers = { "user-agent": "FRIDAY", accept: "application/octet-stream", ...extra };
  delete headers.authorization;
  if (token && isGithubApiUrl(url)) headers.authorization = `Bearer ${token}`;
  return headers;
}

async function cancelBody(res) {
  if (res?.body && typeof res.body.cancel === "function") {
    try {
      await res.body.cancel();
    } catch {
      /* already consumed */
    }
  }
}

function sha256File(file) {
  const crypto = require("crypto");
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** Same digest, streamed: a 250 MB installer is hashed without holding the main thread's turn. */
function sha256FileAsync(file) {
  return new Promise((resolve, reject) => {
    const hash = require("crypto").createHash("sha256");
    fs.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

function looksLikeHtmlFile(file) {
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(96);
  let n = 0;
  try {
    n = fs.readSync(fd, buf, 0, buf.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const head = buf.subarray(0, n).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<!doctype") || head.startsWith("<html") || head.startsWith("<?xml");
}

/**
 * The release manifest published beside the EXE (friday-update.json). It holds
 * the SHA-256 of every artifact, so an installed FRIDAY can prove the file it
 * downloaded is the file GitHub Actions built. A release without a manifest is
 * treated as unverified, never as trusted.
 */
const manifestCache = new Map();
const MANIFEST_CACHE_LIMIT = 32;

/** The manifest and checksum assets of a tag are immutable files: the same asset ids read the same bytes. */
function manifestCacheKey(cfg, assets) {
  const pick = (re) => assets.find((a) => re.test(a.name || ""));
  const manifest = pick(/friday-update\.json$/i);
  const sums = pick(/^SHA256SUMS(\.txt)?$/i);
  if (!manifest && !sums) return "";
  const id = (a) => (a ? `${a.id ?? a.url ?? a.name}:${a.bytes ?? 0}` : "-");
  return `${cfg.repo}|${id(manifest)}|${id(sums)}`;
}

async function readReleaseManifest(cfgIn, assets = []) {
  const cfg = updateCfg(cfgIn);
  const cacheKey = manifestCacheKey(cfg, assets);
  const hit = cacheKey ? manifestCache.get(cacheKey) : null;
  if (hit) return structuredClone(hit);
  const fresh = await readReleaseManifestUncached(cfg, assets);
  // Only a complete answer is kept: a blip ("unreadable") or a missing file is asked again next time.
  if (cacheKey && fresh.status === "ok") {
    manifestCache.delete(cacheKey);
    manifestCache.set(cacheKey, structuredClone(fresh));
    if (manifestCache.size > MANIFEST_CACHE_LIMIT)
      manifestCache.delete(manifestCache.keys().next().value);
  }
  return fresh;
}

async function readReleaseManifestUncached(cfg, assets = []) {
  const asset = assets.find((a) => /friday-update\.json$/i.test(a.name || ""));
  const read = await readChecksumFile(cfg, assets);
  // A checksum list that exists but could not be read is a failure to report (denied, rate-limited, unreadable),
  // never silently "no checksum".
  const sums = read instanceof Map ? read : null;
  const sumsFailure = read && !(read instanceof Map) ? read.failure : "";
  // No manifest asset: the release really publishes none, which is the only case that is "unverified"
  // (unless SHA256SUMS.txt names the files, which then verifies them on its own).
  if (!asset) return sumsOnly(sums, sumsFailure || "missing");
  const url = assetDownloadUrl(asset, cfg.repo, cfg.token || "");
  if (!url) return sumsOnly(sums, sumsFailure || "missing");
  // A network blip is not a missing manifest: one retry, then the answer is "unreadable" (try again), never "missing".
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await require("./resilient-download.cjs").followRedirects(url, {
        headers: { "user-agent": "FRIDAY", accept: "application/octet-stream" },
        auth: cfg.token ? { authorization: `Bearer ${cfg.token}` } : null,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        await cancelBody(res);
        if (res.status === 404 || res.status === 410)
          return sumsOnly(sums, sumsFailure || "missing");
        const denied = httpFailure(res);
        // A refused token or a used-up limit does not change on a second try.
        if (denied) return sumsOnly(sums, denied);
        continue;
      }
      const body = await res.json();
      return body && Array.isArray(body.assets)
        ? mergeChecksums(body, sums)
        : sumsOnly(sums, "unreadable");
    } catch {
      /* retry once */
    }
  }
  return sumsOnly(sums, "unreadable");
}

/** "denied" (401/403: the token cannot read assets), "rate-limited" (429, or 403 with no requests left), else "". */
function httpFailure(res) {
  if (res.status === 429) return "rate-limited";
  if (res.status === 403 && res.headers?.get?.("x-ratelimit-remaining") === "0")
    return "rate-limited";
  if (res.status === 401 || res.status === 403) return "denied";
  return "";
}

/** SHA256SUMS.txt lines ("<sha256>  <name>") as a name -> digest map. */
function parseChecksumFile(text) {
  const map = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const hit = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
    if (hit) map.set(hit[2], hit[1].toLowerCase());
  }
  return map;
}

/**
 * The release's SHA256SUMS.txt as a map; null when the release publishes none (or it holds no digest);
 * { failure } ("denied" | "rate-limited" | "unreadable") when it exists but could not be read (small, one try).
 */
async function readChecksumFile(cfg, assets = []) {
  const asset = assets.find((a) => /^SHA256SUMS(\.txt)?$/i.test(a.name || ""));
  if (!asset) return null;
  const url = assetDownloadUrl(asset, cfg.repo, cfg.token || "");
  if (!url) return null;
  try {
    const res = await require("./resilient-download.cjs").followRedirects(url, {
      headers: { "user-agent": "FRIDAY", accept: "application/octet-stream" },
      auth: cfg.token ? { authorization: `Bearer ${cfg.token}` } : null,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      await cancelBody(res);
      if (res.status === 404 || res.status === 410) return null;
      return { failure: httpFailure(res) || "unreadable" };
    }
    const map = parseChecksumFile(await res.text());
    return map.size ? map : null;
  } catch {
    return { failure: "unreadable" };
  }
}

/** No usable manifest: the checksum file alone can still verify the files. */
function sumsOnly(sums, fallbackStatus = "missing") {
  if (!sums) return { manifest: null, status: fallbackStatus };
  const assets = [...sums].map(([name, sha256]) => ({ name, sha256, kind: "checksum-file" }));
  return { manifest: { assets, checksumFile: true }, status: "ok" };
}

/** Fill digests the manifest lacks from the checksum file; a disagreement marks that file as conflicting. */
function mergeChecksums(manifest, sums) {
  if (!sums) return { manifest, status: "ok" };
  const known = new Map((manifest.assets || []).map((a) => [a.name, a]));
  const extra = [];
  for (const [name, sha] of sums) {
    const row = known.get(name);
    if (!row) extra.push({ name, sha256: sha, kind: "checksum-file" });
    else if (!row.sha256) row.sha256 = sha;
    else if (String(row.sha256).toLowerCase() !== sha) row.checksumConflict = true;
  }
  manifest.assets = [...(manifest.assets || []), ...extra];
  return { manifest, status: "ok" };
}

async function releaseManifest(cfgIn, assets = []) {
  return (await readReleaseManifest(cfgIn, assets)).manifest;
}

/**
 * Everything a release offers, named for the panel: its published files plus the
 * full source archive GitHub builds for every tag. The source archive is the
 * whole repository at that tag, the thing "Download & apply" merges.
 */
function describeFiles(assets = [], zipUrl = "") {
  const files = (assets || []).map((a) => ({
    name: a.name,
    bytes: a.bytes,
    kind: a.kind,
    label: a.label,
    purpose: a.purpose,
    installable: Boolean(a.installable),
  }));
  if (zipUrl) {
    files.push({
      name: "Source code (zip)",
      bytes: 0,
      kind: "source-zip",
      label: "Full repository",
      purpose:
        "Every file and the code of this version, straight from the repository. FRIDAY scans it, shows what would change, backs up, and merges it into a source checkout when you apply it; an installed app updates through the installer instead. Your data, settings, models and downloads are never touched.",
      installable: false,
    });
  }
  return files;
}

/** The published SHA-256 for one asset name, when the release carries one. */
const expectedChecksum = (manifest, name) => {
  const row = (manifest?.assets || []).find((a) => a.name === name);
  // The manifest and SHA256SUMS.txt disagree: no digest is trusted, so the file counts as unverified.
  return row && !row.checksumConflict ? row.sha256 || null : null;
};

/** Which remote ref is current, and is it different from what is installed? */
/** A check that reached GitHub clears every trace of an earlier failure: the page then never says "last check failed". */
function markCheckOk(root) {
  writeStoredConfig(root, {
    lastCheck: Date.now(),
    lastCheckError: "",
    lastFailedAt: 0,
    nextRetryAt: 0,
  });
}

async function checkUpdate(root, override = {}) {
  const cfg = updateCfg(loadConfig(root, override));
  if (!cfg.repo) return { ok: false, error: "No repository is connected." };

  if (cfg.channel === "release") {
    const wantTest = normalizeUpdateChannel(cfg.updateChannel) === "test";
    // ONE listing, then the channel decides what is even visible. A stable
    // FRIDAY can never see a test build, and a test channel never offers an
    // official release as if it were a test build.
    const list = await api(cfg, `/repos/${cfg.repo}/releases?per_page=100`);
    if (!list.ok) return list;
    let rows = Array.isArray(list.body) ? list.body : [];
    // Many TEST prereleases can push every release of this channel off page 1 (100 rows): read the next pages
    // (ETag-cached, a 304 costs no request budget) until this channel shows one, at most three pages in all.
    for (let page = 2; page <= 3 && rows.length >= (page - 1) * 100; page += 1) {
      if (rows.some((r) => !r.draft && isTestRelease(r) === wantTest)) break;
      const more = await api(cfg, `/repos/${cfg.repo}/releases?per_page=100&page=${page}`);
      if (!more.ok || !Array.isArray(more.body) || !more.body.length) break;
      rows = rows.concat(more.body);
    }
    // Stable channel, no stable release in the pages read: GitHub's own "latest release" answer is the newest
    // non-prerelease, non-draft one, a single cheap read that no pile of test builds can push out of view.
    if (!wantTest && !rows.some((r) => !r.draft && isTestRelease(r) === false)) {
      const latest = await api(cfg, `/repos/${cfg.repo}/releases/latest`);
      if (latest.ok && latest.body && latest.body.tag_name && !latest.body.draft) {
        rows = rows.concat([latest.body]);
      }
    }
    const published = rows.filter((r) => !r.draft);
    // "Newest" is a BUILD ordering, not a publish date: 1.3.1 < 1.3.2-test.1 <
    // 1.3.2-test.2 < 1.3.2. Re-publishing an older iteration later can never
    // make it the offered update. The date only breaks exact ties.
    const newest = (rows) =>
      rows.sort((a, b) => {
        const byVersion = compareBuilds(b.tag_name, a.tag_name);
        if (byVersion !== 0) return byVersion;
        return (
          (Date.parse(b.published_at || b.created_at || "") || 0) -
          (Date.parse(a.published_at || a.created_at || "") || 0)
        );
      })[0];

    const visible = published.filter((r) => isTestRelease(r) === wantTest);
    const body = newest(visible);
    const appliedRef = wantTest ? cfg.testAppliedRef : cfg.appliedRef;

    // The other channel is never installed silently and never shown as "the"
    // update — but the owner may explicitly cross over (Stable ⇄ Test), so the
    // newest build over there is reported alongside, fully described.
    const otherRaw = newest(published.filter((r) => isTestRelease(r) !== wantTest));
    const describe = async (release, isTest) => {
      if (!release) return null;
      const ref = release.tag_name;
      const assets = (release.assets || []).map(mapReleaseAsset);
      const { manifest, status: manifestStatus } = await readReleaseManifest(cfg, assets);
      return {
        ref,
        shortRef: ref,
        version: String(ref || "").replace(/^v/i, ""),
        testBuild: Boolean(isTest),
        updateChannel: isTest ? "test" : "stable",
        label: isTest ? "TEST BUILD" : "Official release",
        title: release.name || ref,
        notes: release.body || "",
        at: Date.parse(release.published_at || "") || Date.now(),
        author: release.author?.login || "",
        assets,
        manifest,
        manifestStatus,
        verified: Boolean(manifest),
        files: describeFiles(assets, `${API}/repos/${cfg.repo}/zipball/${encodeURIComponent(ref)}`),
        requiresChannelSwitch: true,
      };
    };
    // Both channels' manifests are read at once, not one after the other.
    const [otherChannel, mainManifest] = await Promise.all([
      describe(otherRaw, !wantTest),
      body
        ? readReleaseManifest(cfg, (body.assets || []).map(mapReleaseAsset))
        : Promise.resolve({ manifest: null, status: "missing" }),
    ]);

    if (!body) {
      markCheckOk(root);
      return {
        ok: true,
        channel: "release",
        updateChannel: wantTest ? "test" : "stable",
        testBuild: wantTest,
        updateAvailable: false,
        appliedRef,
        assets: [],
        currentVersion: String(cfg.currentVersion || "").trim() || null,
        title: wantTest
          ? "No test build has been published for this repository."
          : "No official release has been published yet.",
        notes: "",
        otherChannel,
      };
    }
    const ref = body.tag_name;
    // Releases are versions, not refs: an update exists only when the published
    // release is NEWER than the version running here. FRIDAY never downgrades
    // on her own — on either channel; a re-run of the same version is not an
    // update either.
    //
    // A TEST build is a real SemVer prerelease of the version it tests
    // (1.3.2-test.2), so the full build ordering decides on BOTH channels:
    //   1.3.1 < 1.3.2-test.1 < 1.3.2-test.2 < 1.3.2
    // TEST → newer TEST, TEST → the official build of the same line and
    // OFFICIAL → newer OFFICIAL are all upgrades; the same build, an older
    // iteration or an older line never is.
    const current = String(cfg.currentVersion || "").trim();
    const compared = current ? compareBuilds(ref, current) : 1;
    const newer = current ? compared > 0 : ref !== appliedRef;

    const assets = (body.assets || []).map(mapReleaseAsset);
    // The release manifest (scripts/release-manifest.cjs) carries the SHA-256
    // of every published artifact. Without it an update is "unverified" and the
    // installer is never run without the owner accepting that explicitly.
    const manifest = mainManifest.manifest;
    const result = {
      ok: true,
      channel: "release",
      updateChannel: wantTest ? "test" : "stable",
      testBuild: wantTest,
      // A test build is only ever installed when the owner asks for it in the
      // TEST channel — nothing about it is automatic.
      requiresExplicitInstall: wantTest,
      label: wantTest ? "TEST BUILD" : "Official release",
      ref,
      shortRef: ref,
      version: String(ref || "").replace(/^v/i, ""),
      currentVersion: current || null,
      title: body.name || ref,
      notes: body.body || "",
      at: Date.parse(body.published_at || "") || Date.now(),
      author: body.author?.login || "",
      zipUrl: `${API}/repos/${cfg.repo}/zipball/${encodeURIComponent(ref)}`,
      assets,
      manifest,
      manifestStatus: mainManifest.status,
      verified: Boolean(manifest),
      files: describeFiles(assets, `${API}/repos/${cfg.repo}/zipball/${encodeURIComponent(ref)}`),
      updateAvailable: newer && ref !== appliedRef,
      appliedRef,
      otherChannel,
    };
    markCheckOk(root);
    return result;
  }

  const branch = cfg.branch || "main";
  const head = await api(cfg, `/repos/${cfg.repo}/commits/${encodeURIComponent(branch)}`);
  if (!head.ok) return head;
  const ref = head.body.sha;
  // A Git checkout is updated by `npm run update:root`, and Git HEAD is the truth about what is installed:
  // a CMD update therefore clears "update available" here, with no second record to keep in step.
  const gitHead = gitCheckoutHead(root);
  const installedRef = gitHead || cfg.appliedRef;
  let changedFiles = [];
  if (installedRef && installedRef !== ref) {
    const diff = await api(
      cfg,
      `/repos/${cfg.repo}/compare/${encodeURIComponent(installedRef)}...${encodeURIComponent(ref)}`,
    );
    if (diff.ok) {
      changedFiles = (diff.body.files || []).map((f) => ({
        path: f.filename,
        state: f.status,
        changes: f.changes,
      }));
    }
  }
  markCheckOk(root);
  return {
    ok: true,
    channel: "branch",
    ref,
    shortRef: ref.slice(0, 7),
    title: (head.body.commit?.message || "").split("\n")[0],
    notes: head.body.commit?.message || "",
    at: Date.parse(head.body.commit?.committer?.date || "") || Date.now(),
    author: head.body.commit?.author?.name || head.body.author?.login || "",
    zipUrl: `${API}/repos/${cfg.repo}/zipball/${encodeURIComponent(ref)}`,
    assets: [],
    changedFiles,
    updateAvailable: ref !== installedRef,
    appliedRef: installedRef,
    ...(gitHead ? { gitCheckout: true } : {}),
  };
}

/** The commit a Git checkout is on, or "" when this folder is not one. */
function gitCheckoutHead(root) {
  try {
    if (!root || !fs.existsSync(path.join(root, ".git"))) return "";
    return String(require("./update-record.cjs").readHead(root).commit || "");
  } catch {
    return "";
  }
}

/**
 * Download the archive for a ref and stage it through the normal importer, so
 * a GitHub update is reviewed, diffed and applied exactly like a manual ZIP.
 */
async function pullUpdate({ root, importer, ref, onProgress = () => {} }) {
  const cfg = updateCfg(loadConfig(root));
  if (!cfg.repo) return { ok: false, error: "No repository is connected." };
  const target = ref || (await checkUpdate(root))?.ref;
  if (!target) return { ok: false, error: "Could not resolve a ref to download." };

  onProgress({ phase: "Downloading from GitHub" });
  // A public repository read without a token goes through github.com, which does not use the 60-an-hour API budget.
  const url = cfg.token
    ? `${API}/repos/${cfg.repo}/zipball/${encodeURIComponent(target)}`
    : `https://github.com/${cfg.repo}/archive/${encodeURIComponent(target)}.zip`;
  const download = await importer.downloadArchive({
    root,
    url,
    name: `github-${cfg.repo.replace("/", "-")}-${String(target).slice(0, 12)}`,
    token: cfg.token || undefined,
    // The archive has no Content-Length: the last one's size makes the bar honest (marked estimated).
    estimatedBytes: Number(cfg.sourceZipBytes) || 0,
    onProgress,
  });
  if (!download.ok) return download;
  try {
    writeStoredConfig(root, { sourceZipBytes: download.bytes });
  } catch {
    /* the estimate just stays rougher */
  }

  onProgress({ phase: "Scanning update" });
  // The repository's own layout: every file keeps its place (root files included).
  const scan = await importer.scanImport({
    root,
    source: download.file,
    onProgress,
    layout: "repo",
  });
  if (!scan.ok) return scan;
  return { ...scan, githubRef: target, repo: cfg.repo, bytes: download.bytes };
}

/**
 * Remember which ref is installed once the importer reports success.
 * Stable and test keep separate installed refs, so a test build never claims to
 * be the installed stable version (and switching channels restores the right
 * baseline instead of mixing the two).
 */
function recordApplied(
  root,
  { ref, applied = 0, areas = [], backup = null, notes = "", channel, contentOnly = false },
) {
  const cfg = readConfig(root);
  const target = normalizeUpdateChannel(channel ?? cfg.updateChannel);
  const entry = {
    ref,
    at: Date.now(),
    applied,
    areas,
    backup,
    notes,
    channel: target,
    contentOnly,
  };
  const history = [entry, ...(cfg.history || [])].slice(0, 40);
  // Merging a release's content packs is not installing that release: the
  // installed ref stays, so the new EXE is still offered.
  if (contentOnly) {
    writeStoredConfig(root, { history });
    return { ok: true, entry };
  }
  writeStoredConfig(
    root,
    target === "test"
      ? { testAppliedRef: ref, testAppliedAt: entry.at, history }
      : { appliedRef: ref, appliedAt: entry.at, history },
  );
  return { ok: true, entry };
}

/**
 * Pick the Windows installer published with a release, so an installed EXE can
 * upgrade itself to the next EXE instead of only pulling source.
 */
function installerAsset(assets = [], { portable = false } = {}) {
  const list = Array.isArray(assets) ? assets : [];
  // The installed FRIDAY updates with the Setup installer; the portable EXE updates with the Portable file and never
  // runs an installer.
  const score = (name = "") => {
    const n = String(name).toLowerCase();
    if (!n.endsWith(".exe")) return 0;
    if (n.includes("setup")) return portable ? 0 : 3;
    if (n.includes("portable")) return portable ? 3 : 2;
    return portable ? 0 : 1;
  };
  return (
    list
      .map((a) => ({ ...a, score: score(a.name) }))
      .filter((a) => a.score > 0)
      .sort((a, b) => b.score - a.score)[0] || null
  );
}

/** The installer's block map, saved next to it so the next update can be a difference. */
function saveBlockMapSidecar(installerFile, raw) {
  try {
    if (raw?.length) fs.writeFileSync(`${installerFile}.blockmap`, raw);
  } catch {
    /* the next update simply downloads in full */
  }
}

/** Read and parse the release's block map; null when there is none or it cannot be used. */
async function fetchBlockMap(cfg, asset, repo) {
  if (!asset) return null;
  const url = assetDownloadUrl(asset, normalizeRepo(repo || cfg.repo), cfg.token || "");
  if (!url) return null;
  try {
    const { followRedirects } = require("./resilient-download.cjs");
    const res = await followRedirects(url, {
      headers: { "user-agent": "FRIDAY", accept: "application/octet-stream" },
      auth: cfg.token ? { authorization: `Bearer ${cfg.token}` } : null,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      await cancelBody(res);
      return null;
    }
    const raw = Buffer.from(await res.arrayBuffer());
    if (raw.length > 8 * 1048576) return null;
    const { parseBlockMap } = require("./differential-download.cjs");
    return { raw, map: parseBlockMap(raw) };
  } catch {
    return null;
  }
}

/** The newest other installer here whose own block map was saved with it and still matches. */
function findOldInstaller(dir, target) {
  const { parseBlockMap, mapSize } = require("./differential-download.cjs");
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /\.exe$/i.test(n) && path.join(dir, n) !== target);
  } catch {
    return null;
  }
  const rows = names
    .map((name) => ({ file: path.join(dir, name), at: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  for (const row of rows) {
    try {
      const map = parseBlockMap(fs.readFileSync(`${row.file}.blockmap`));
      if (fs.statSync(row.file).size === mapSize(map)) return { file: row.file, map };
    } catch {
      /* no usable sidecar for this one */
    }
  }
  return null;
}

/**
 * An earlier installer that was downloaded before block maps were saved has none
 * beside it. Its own release published one (named after it, under the tag of its
 * version), so read it from there; the result must still match the file's size.
 */
async function findOldInstallerFromRelease({ cfg, dir, target, repo }) {
  const { parseBlockMap, mapSize } = require("./differential-download.cjs");
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /\.exe$/i.test(n) && path.join(dir, n) !== target);
  } catch {
    return null;
  }
  const rows = names
    .map((name) => ({
      name,
      file: path.join(dir, name),
      at: fs.statSync(path.join(dir, name)).mtimeMs,
    }))
    .sort((a, b) => b.at - a.at)
    .slice(0, 2);
  const slug = normalizeRepo(repo || cfg.repo);
  for (const row of rows) {
    const version = /^FRIDAY-(?:Test-)?Setup-(\d+(?:\.\d+){2,3}(?:-[\w.]+)?)\.exe$/i.exec(
      row.name,
    )?.[1];
    if (!version) continue;
    const release = await api(cfg, `/repos/${slug}/releases/tags/v${version}`);
    if (!release.ok) continue;
    const found = (release.body?.assets || []).find((a) => a.name === `${row.name}.blockmap`);
    if (!found) continue;
    const fetched = await fetchBlockMap(cfg, mapReleaseAsset(found), slug);
    if (!fetched) continue;
    try {
      if (fs.statSync(row.file).size !== mapSize(fetched.map)) continue;
    } catch {
      continue;
    }
    saveBlockMapSidecar(row.file, fetched.raw);
    return { file: row.file, map: fetched.map };
  }
  return null;
}

async function tryDifferential({
  repo,
  cfg,
  dir,
  file,
  nextMap,
  url,
  expected,
  expectedBytes,
  signal,
  onProgress,
  run,
}) {
  try {
    const old =
      findOldInstaller(dir, file) ||
      (await findOldInstallerFromRelease({ cfg, dir, target: file, repo }));
    if (!old) return null;
    const part = `${file}.diff.part`;
    const go = run || require("./differential-download.cjs").downloadDifferential;
    const got = await go({
      url,
      token: cfg.token || "",
      oldFile: old.file,
      oldBlockMap: old.map,
      newBlockMap: nextMap.map,
      part,
      expectedBytes: Number(expectedBytes) || 0,
      sha256: expected,
      onProgress,
      signal,
    });
    if (!got?.ok) return got;
    await require("./resilient-download.cjs").commitFile(part, file);
    return got;
  } catch {
    return null;
  }
}

/**
 * Download a release asset (normally FRIDAY-Setup-<version>.exe) into
 * <root>/updates/installers, then check it against the published SHA-256.
 *
 * The transfer itself is electron/resilient-download.cjs: it resumes after a
 * dropped or stalled connection, retries rate limits, sends the token only to
 * GitHub's API host and refuses a web page where the file should be. Bytes go to
 * a .part file and only become the destination after size + checksum checks, so
 * a failure never replaces an already-valid installer. An installer already on
 * disk that matches its published checksum is reused, not downloaded again.
 */
async function downloadInstaller({
  root,
  url,
  apiUrl,
  assetId,
  name,
  sha256: expected,
  bytes: expectedBytes,
  repo,
  onProgress = () => {},
  signal,
  downloader,
  force = false,
  blockmap = null,
  differential,
  updatesRoot = "",
} = {}) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const cfg = updateCfg(readConfig(root));
  const downloadUrl = assetDownloadUrl(
    { url, apiUrl, id: assetId, name, bytes: expectedBytes },
    normalizeRepo(repo || cfg.repo),
    cfg.token || "",
  );
  if (!downloadUrl) return { ok: false, error: "This release does not publish an installer." };

  // FRIDAY Test keeps its installers in its own profile folder: `updatesRoot` is that product folder.
  const dir = path.join(updatesRoot || root, "updates", "installers");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, String(name || "FRIDAY-Setup.exe").replace(/[^\w.\-]+/g, "-"));
  const verified = `${file}.verified`;
  if (!fs.existsSync(file) && fs.existsSync(verified)) {
    try {
      fs.renameSync(verified, file);
    } catch {
      /* next attempt will download again */
    }
  }

  try {
    // Already here and proven: nothing to fetch (unless a fresh copy is asked for).
    if (!force && fs.existsSync(file)) {
      const size = fs.statSync(file).size;
      const sizeOk = !expectedBytes || size === Number(expectedBytes);
      if (sizeOk && size >= 1024 && !looksLikeHtmlFile(file)) {
        const digest = await sha256FileAsync(file);
        if (!expected || digest.toLowerCase() === String(expected).toLowerCase()) {
          onProgress({ phase: "Installer ready", percent: 100, state: "STAGED" });
          return {
            ok: true,
            file,
            bytes: size,
            sha256: digest,
            verified: Boolean(expected),
            reused: true,
          };
        }
      }
      fs.rmSync(file, { force: true });
    }

    // Only the blocks that changed since the installer already on this PC, when
    // the release publishes block maps; anything unexpected falls through to the
    // normal full download below, which is what verifies and keeps the result.
    const nextMap = await fetchBlockMap(cfg, blockmap, repo);
    if (nextMap && expected) {
      const diff = await tryDifferential({
        repo,
        cfg,
        dir,
        file,
        nextMap,
        url: downloadUrl,
        expected,
        expectedBytes,
        signal,
        onProgress,
        run: differential,
      });
      if (diff?.cancelled)
        return { ok: false, cancelled: true, error: "Cancelled.", resumable: false };
      if (diff?.ok) {
        const digest = diff.sha256;
        onProgress({ phase: "Installer ready", percent: 100, state: "STAGED" });
        saveBlockMapSidecar(file, nextMap.raw);
        return {
          ok: true,
          file,
          bytes: diff.bytes,
          sha256: digest,
          verified: true,
          differential: true,
          downloaded: diff.downloaded,
          reused: diff.reused,
        };
      }
    }

    onProgress({ phase: "Downloading installer", percent: 0, state: "DOWNLOADING" });
    // The part file is hashed once (streamed) and that digest is reused for the final record.
    let validatedDigest = "";
    const run = downloader || require("./resilient-download.cjs").downloadToFile;
    const got = await run({
      url: downloadUrl,
      dest: file,
      token: cfg.token || "",
      expectedBytes: Number(expectedBytes) || 0,
      // Four to eight ranged connections when the storage host allows ranges; one stream otherwise.
      segments: true,
      signal,
      phase: "Downloading installer",
      onProgress,
      validate: async (part) => {
        onProgress({ phase: "Verifying download", percent: 100, state: "VERIFYING" });
        validatedDigest = await sha256FileAsync(part);
        if (expected && validatedDigest.toLowerCase() !== String(expected).toLowerCase()) {
          return "Checksum mismatch — the download does not match the published release.";
        }
        return "";
      },
    });
    if (!got.ok) {
      return {
        ok: false,
        error: got.error || "The installer could not be downloaded.",
        ...(got.status ? { status: got.status } : {}),
        ...(got.cancelled ? { cancelled: true } : {}),
        ...(got.resumable ? { resumable: true } : {}),
      };
    }
    const digest = validatedDigest || (await sha256FileAsync(got.file));
    // Remember this installer's block map: the next release can then be fetched
    // as a difference against it.
    if (nextMap) saveBlockMapSidecar(got.file, nextMap.raw);
    onProgress({ phase: "Installer ready", percent: 100, state: "STAGED" });
    return {
      ok: true,
      file: got.file,
      bytes: got.bytes,
      sha256: digest,
      verified: Boolean(expected) && digest.toLowerCase() === String(expected).toLowerCase(),
      attempts: got.attempts,
      resumed: Boolean(got.resumed),
    };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

// ------------------------------------------------------- Hub multi-repo list
// Updates still owns the primary `repo` + `github.token` (FRIDAY herself).
// Hub can attach additional repos; each extra token is `github.token.<id>`.
const SELF_CONNECTION_ID = "self";

const connectionTokenId = (id) =>
  !id || id === SELF_CONNECTION_ID ? TOKEN_ID : `${TOKEN_ID}.${id}`;

function relativeCheckout(repo, id) {
  const slug =
    normalizeRepo(repo)
      .replace(/[^\w.-]+/g, "-")
      .toLowerCase() || "repo";
  const prefix = id && id !== SELF_CONNECTION_ID ? `${id}-` : "";
  return `temporary/sessions/hub-repos/${prefix}${slug}`;
}

function sanitizeConnections(list) {
  return (Array.isArray(list) ? list : [])
    .filter((c) => c && c.id && c.id !== SELF_CONNECTION_ID && c.repo)
    .map((c) => ({
      id: String(c.id),
      repo: normalizeRepo(c.repo),
      label: String(c.label || c.repo).slice(0, 80),
      role: "linked",
      defaultBranch: String(c.defaultBranch || "main"),
      private: Boolean(c.private),
      localPath: c.localPath
        ? String(c.localPath).replace(/\\/g, "/")
        : relativeCheckout(c.repo, c.id),
    }));
}

function publicConnection(root, conn) {
  const known = conn.private === true || conn.private === false;
  return {
    id: conn.id,
    repo: conn.repo || "",
    label: conn.label || conn.repo || "",
    role: conn.role || (conn.id === SELF_CONNECTION_ID ? "self" : "linked"),
    hasToken: credentials.hasSecret(root, connectionTokenId(conn.id)),
    private: known ? Boolean(conn.private) : false,
    visibility: known ? (conn.private ? "private" : "public") : "unknown",
    defaultBranch: conn.defaultBranch || "main",
    localPath: conn.localPath || null,
  };
}

function newConnectionId() {
  return `repo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Hub's saved repos. FRIDAY's own Updates repo is always the first, labelled self. */
function listConnections(root) {
  const cfg = readConfig(root);
  const stored = readStored(root);
  const self = {
    id: SELF_CONNECTION_ID,
    repo: cfg.repo || "",
    label: "FRIDAY (this app)",
    role: "self",
    defaultBranch: cfg.branch || "main",
    private: stored.selfPrivate,
    localPath: null,
  };
  const extras = sanitizeConnections(stored.connections);
  const selectedRaw = stored.selectedConnectionId || SELF_CONNECTION_ID;
  const selectedId =
    selectedRaw === SELF_CONNECTION_ID || extras.some((c) => c.id === selectedRaw)
      ? selectedRaw
      : SELF_CONNECTION_ID;
  return {
    ok: true,
    selectedId,
    connections: [self, ...extras].map((c) => publicConnection(root, c)),
  };
}

/**
 * Config + checkout directory for Hub actions. Never used by Settings → Updates
 * (`readConfig` stays the FRIDAY-self identity).
 */
function hubTarget(root) {
  const listed = listConnections(root);
  const selected =
    listed.connections.find((c) => c.id === listed.selectedId) || listed.connections[0];
  const cfg = readConfig(root);
  if (!selected || selected.role === "self") {
    return {
      ok: true,
      id: SELF_CONNECTION_ID,
      role: "self",
      label: selected?.label || "FRIDAY (this app)",
      repo: cfg.repo || "",
      token: cfg.token || "",
      hasToken: Boolean(cfg.token),
      defaultBranch: cfg.branch || "main",
      dir: null,
      cfg,
    };
  }
  const token = credentials.getSecret(root, connectionTokenId(selected.id)) || "";
  const rel = selected.localPath || relativeCheckout(selected.repo, selected.id);
  return {
    ok: true,
    id: selected.id,
    role: "linked",
    label: selected.label,
    repo: selected.repo,
    token,
    hasToken: Boolean(token),
    defaultBranch: selected.defaultBranch || "main",
    dir: path.join(root, rel),
    relativeDir: rel,
    cfg: {
      ...cfg,
      repo: selected.repo,
      token,
      branch: selected.defaultBranch || cfg.branch || "main",
    },
  };
}

async function addConnection(root, { repo, token, label } = {}) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const name = normalizeRepo(repo);
  if (!name) return { ok: false, error: "Enter a repository as owner/name." };
  const cfg = readConfig(root);
  if (cfg.repo && sameRepo(name, cfg.repo)) {
    writeStoredConfig(root, { selectedConnectionId: SELF_CONNECTION_ID });
    return { ok: true, id: SELF_CONNECTION_ID, reused: true, ...listConnections(root) };
  }
  // Do not reuse FRIDAY's Updates token for an extra Hub repo — extras are
  // public without a token, or carry their own encrypted credential.
  const test = await testConnection(root, { repo: name, token: token || "" });
  if (!test.ok) return test;
  const stored = readStored(root);
  const extras = sanitizeConnections(stored.connections);
  const existing = extras.find((c) => sameRepo(c.repo, test.repo || name));
  const id = existing?.id || newConnectionId();
  if (token) {
    const saved = await credentials.setSecret(root, connectionTokenId(id), token);
    if (!saved.ok) return saved;
  }
  const conn = {
    id,
    repo: test.repo || name,
    label: String(label || test.repo || name).slice(0, 80),
    role: "linked",
    defaultBranch: test.defaultBranch || "main",
    private: Boolean(test.private),
    localPath: existing?.localPath || relativeCheckout(test.repo || name, id),
  };
  const connections = [...extras.filter((c) => c.id !== id), conn];
  writeStoredConfig(root, { connections, selectedConnectionId: id });
  return { ok: true, id, reused: Boolean(existing), ...listConnections(root) };
}

async function removeConnection(root, id) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  if (!id || id === SELF_CONNECTION_ID) {
    return { ok: false, error: "FRIDAY's own repository cannot be removed from Hub." };
  }
  const stored = readStored(root);
  const connections = sanitizeConnections(stored.connections).filter((c) => c.id !== id);
  await credentials.setSecret(root, connectionTokenId(id), "");
  const selectedConnectionId =
    stored.selectedConnectionId === id ? SELF_CONNECTION_ID : stored.selectedConnectionId;
  writeStoredConfig(root, { connections, selectedConnectionId });
  return { ok: true, ...listConnections(root) };
}

function selectConnection(root, id) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const listed = listConnections(root);
  if (!listed.connections.some((c) => c.id === id)) {
    return { ok: false, error: "That repository is not in the Hub list." };
  }
  writeStoredConfig(root, { selectedConnectionId: id });
  return { ok: true, ...listConnections(root) };
}

/** Test one saved Hub connection with that connection's own token (never the Updates token for extras). */
async function testHubConnection(root, id) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const listed = listConnections(root);
  const conn = listed.connections.find((c) => c.id === id);
  if (!conn) return { ok: false, error: "That repository is not in the Hub list." };
  const result =
    conn.id === SELF_CONNECTION_ID || conn.role === "self"
      ? await testConnection(root)
      : await testConnection(root, {
          repo: conn.repo,
          token: credentials.getSecret(root, connectionTokenId(conn.id)) || "",
        });
  if (result.ok) {
    if (conn.id === SELF_CONNECTION_ID || conn.role === "self") {
      writeStoredConfig(root, { selfPrivate: Boolean(result.private) });
    } else {
      const stored = readStored(root);
      const extras = sanitizeConnections(stored.connections).map((item) =>
        item.id === id
          ? {
              ...item,
              repo: result.repo || item.repo,
              private: Boolean(result.private),
              defaultBranch: result.defaultBranch || item.defaultBranch,
            }
          : item,
      );
      writeStoredConfig(root, { connections: extras });
    }
  }
  return result;
}

module.exports = {
  mapReleaseAsset,
  tokenScopeReport,
  sha256File,
  sha256FileAsync,
  manifestCache,
  looksLikeHtmlFile,
  assetDownloadUrl,
  downloadHeaders,
  installerAsset,
  downloadInstaller,
  normalizeRepo,
  sameRepo,
  readConfig,

  writeConfig,
  writeStoredConfig,
  whenAdopted,
  publicConfig,
  testConnection,
  testUpdateSource,
  classifyAsset,
  describeFiles,
  updateCfg,
  UPDATE_TOKEN_ID,
  connect,
  connection,
  TOKEN_ID,
  SELF_CONNECTION_ID,
  connectionTokenId,
  listConnections,
  addConnection,
  removeConnection,
  selectConnection,
  testHubConnection,
  hubTarget,
  checkUpdate,
  pullUpdate,
  recordApplied,
  CONTENT_AREAS,
  releaseManifest,
  readReleaseManifest,
  parseChecksumFile,
  expectedChecksum,
  isTestRelease,
  normalizeUpdateChannel,
  configFile,
  api,
};
