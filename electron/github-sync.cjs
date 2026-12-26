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

/**
 * A module of scripts/: beside this file in a checkout, in resources/scripts of an installed app (the same lookup as
 * electron/release-engine-loader.cjs). Throws when it is not in this build.
 */
function scriptModule(name) {
  return require("./release-engine-loader.cjs").load({
    inArchive: path.resolve(__dirname, "..", "scripts", name),
    beside: () => require("./resource-paths.cjs").resolveResourceFile(`scripts/${name}`),
  });
}

/** owner/name of the official FRIDAY repository, from the one identity file (scripts/identity.cjs); "" when absent. */
function officialRepo() {
  try {
    return normalizeRepo(scriptModule("identity.cjs").REPOSITORY);
  } catch {
    return "";
  }
}

/**
 * The repository the update READS follow: the one connected in Settings > Updates, else the official FRIDAY
 * repository (the one `npm run update:app` and `npm run update:root` already fall back to), so a fresh install hears
 * about a release without first pressing "Use the official FRIDAY repository". A repository the owner removed on
 * purpose (`repoCleared`, set when a saved repository is changed to empty) stays removed: nothing is read then.
 * Friday Hub (push, pull requests, releases) keeps reading `cfg.repo` itself and never gets this fallback.
 */
function updateRepo(cfg = {}) {
  const own = normalizeRepo(cfg.repo);
  if (own) return own;
  return cfg.repoCleared === true ? "" : officialRepo();
}

const DEFAULTS = {
  repo: "", // "owner/name"; empty = the update reads follow the official repository (updateRepo)
  // True only after the owner changed a saved repository to empty: the update reads then stay off (updateRepo).
  repoCleared: false,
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
  // A metered connection holds the background download (the check itself is a few kilobytes and still runs).
  respectMetered: true,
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
  lastCheckRateLimited: false, // that failure was a used-up API limit (the github.com pages still answer)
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

/** The same config seen by the update path: its own token, GET-only, and the repository it follows (updateRepo). */
function updateCfg(cfg = {}) {
  const own = String(cfg.updateToken || "");
  const repo = updateRepo(cfg);
  return {
    ...cfg,
    repo,
    ...(repo && !normalizeRepo(cfg.repo) ? { officialRepoDefault: true } : {}),
    token: own || cfg.token || "",
    tokenKind: own ? "update" : cfg.token ? "shared" : "none",
    readOnly: true,
  };
}

/** Non-secret config fields only. A token in the patch is ignored here; `writeConfig` stores it encrypted. */
function writeStoredConfig(root, patch) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const { token: _token, updateToken: _updateToken, ...rest } = patch || {};
  const stored = readStored(root);
  const next = { ...stored, ...rest };
  // Emptying a saved repository is the owner switching the update reads off; saving one switches them back on. An
  // empty field saved over an empty one (a blur with no change) says nothing, so the official default stays.
  if (Object.prototype.hasOwnProperty.call(rest, "repo") && !("repoCleared" in rest)) {
    if (normalizeRepo(rest.repo)) next.repoCleared = false;
    else if (normalizeRepo(stored.repo)) next.repoCleared = true;
  }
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
    // The repository the update checks really read (the official one while none is connected); display only.
    updateRepo: updateRepo(cfg),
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
 * The reads that github.com answers too, for a public repository: the release list, one tag, the latest release,
 * the repository itself, the newest commit of a branch, the tags and a compare (which has no web twin and reads as
 * "no file list"). Returns { kind, repo, ... } or null (anything else has no web twin). A write never has one.
 */
function webRoute(endpoint, method) {
  if (String(method).toUpperCase() !== "GET") return null;
  const hit = /^\/repos\/([\w.-]+\/[\w.-]+)(\/[^?#]*)?(\?[^#]*)?$/.exec(endpoint);
  if (!hit) return null;
  const [, repo, rest = "", query = ""] = hit;
  const decode = (value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  if (!rest) return { kind: "repo", repo };
  if (rest === "/releases") {
    return { kind: "releases", repo, tag: "", page: /[?&]page=(\d+)/.exec(query)?.[1] };
  }
  let m = /^\/releases\/tags\/([^/]+)$/.exec(rest);
  if (m) return { kind: "releases", repo, tag: decode(m[1]), page: undefined };
  if (rest === "/releases/" + "latest") return { kind: "latest", repo };
  m = /^\/commits\/([^/]+)$/.exec(rest);
  if (m) return { kind: "commit", repo, branch: decode(m[1]) };
  if (rest === "/tags") return { kind: "tags", repo };
  if (/^\/compare\/.+/.test(rest)) return { kind: "compare", repo };
  return null;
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
 * What github.com pages answer for one read, in the shape of the API's answer. Never throws: a failure is the
 * returned { ok:false } with the real cause (a 404 is private or misspelled, never "limited").
 */
async function webRead(route, sources) {
  try {
    if (route.kind === "repo") {
      const body = await sources.githubWebRepo(route.repo);
      return { ok: true, status: 200, body, viaWeb: true };
    }
    if (route.kind === "commit") {
      const c = await sources.githubWebCommitInfo(route.repo, route.branch);
      return {
        ok: true,
        status: 200,
        viaWeb: true,
        body: {
          sha: c.sha,
          commit: {
            message: c.message,
            author: { name: c.author },
            committer: { date: c.date },
          },
          author: { login: "" },
        },
      };
    }
    if (route.kind === "tags") {
      return { ok: true, status: 200, viaWeb: true, body: await sources.githubWebTags(route.repo) };
    }
    if (route.kind === "compare") {
      return { ok: true, status: 200, viaWeb: true, partial: true, body: { files: [] } };
    }
    if (route.kind === "latest") {
      const tag = await sources.githubWebLatestTag(route.repo);
      if (!tag) {
        return {
          ok: false,
          status: 404,
          viaWeb: true,
          error: "No official release has been published.",
        };
      }
      const [release] = await sources.githubWebReleases(route.repo, { tag, assetsFor: 1 });
      await sizeWebAssets([release], 1);
      return { ok: true, status: 200, viaWeb: true, body: release };
    }
    const releases =
      route.page && Number(route.page) > 1
        ? []
        : await sources.githubWebReleases(route.repo, {
            tag: route.tag,
            assetsFor: route.tag ? 1 : 3,
          });
    await sizeWebAssets(releases, route.tag ? 1 : 2);
    if (route.tag) return { ok: true, status: 200, body: releases[0], viaWeb: true };
    // The feed lists pre-releases too. GitHub's own "latest" is the newest final one: anything newer than it is a
    // pre-release, and when it cannot be read the rows say so (they are never offered as official on a guess).
    let latestTag = "";
    try {
      latestTag = await sources.githubWebLatestTag(route.repo);
    } catch {
      latestTag = "";
    }
    for (const release of releases) {
      if (!latestTag) release.prereleaseUnknown = true;
      else if (compareBuilds(release.tag_name, latestTag) > 0) release.prerelease = true;
    }
    return { ok: true, status: 200, body: releases, viaWeb: true, latestTag };
  } catch (error) {
    if (error?.status === 404) {
      return {
        ok: false,
        status: 404,
        webTried: true,
        error:
          "Repository not found on github.com. Check the name; if it is private, save a token in Settings > Updates.",
      };
    }
    return {
      ok: false,
      status: 0,
      webTried: true,
      retryable: true,
      error: `The github.com pages did not answer (${String(error?.message || error).slice(0, 120)}).`,
    };
  }
}

/** The anonymous road for one read: the API through the shared limit gate, then github.com at once. */
async function apiAnonymous(cfg, endpoint, opts, route) {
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
    if (first.offline) {
      // A network hiccup is worth one more try of the API before the pages are asked.
      await new Promise((resolve) => setTimeout(resolve, 500));
      first = await apiDirect(cfg, endpoint, { ...opts, fast: true });
    }
    if (first.ok || first.status === 404 || first.status === 401) return first;
    if (first.rateLimited) {
      gate.note({
        // A secondary limit says "wait this long"; its primary reset header can be an hour away.
        resetMs: first.secondary ? 0 : first.resetAt,
        retryAfterMs: first.secondary ? first.retryAfterMs || 60_000 : first.retryAfterMs || 0,
        status: first.status,
      });
    }
  }
  const web = await webRead(route, sources);
  const limitedUntil = gate.limitedUntil();
  if (web.ok) return { ...web, ...(limitedUntil ? { rateLimitedUntil: limitedUntil } : {}) };
  if (web.status === 404)
    return { ...web, ...(limitedUntil ? { rateLimitedUntil: limitedUntil } : {}) };
  return {
    ...first,
    webTried: true,
    retryable: true,
    ...(limitedUntil ? { rateLimitedUntil: limitedUntil } : {}),
    error: `${first.error} ${web.error} Press Retry.`,
  };
}

/**
 * A GitHub read: the API first, with the stored token when there is one. A read the API cannot answer (limit used
 * up, 403, a server error, no route) is answered at once from the github.com pages with no wait, and while the shared
 * limit gate holds the API is not asked at all. A stored token that GitHub rejects or has limited is never the end of
 * a PUBLIC repository: the read is repeated without it and the answer says tokenIgnored (the token is kept, not
 * cleared). A 404 stays 404 (private, or a token that cannot see it). Both roads failing gives one clear error.
 */
async function api(cfg, endpoint, opts = {}) {
  const route = webRoute(endpoint, opts.method || "GET");
  if (!route) return apiDirect(cfg, endpoint, opts);
  if (!cfg.token) return apiAnonymous(cfg, endpoint, opts, route);
  const first = await apiDirect(cfg, endpoint, opts);
  if (first.ok || first.offline || ![401, 403, 429].includes(first.status)) return first;
  const anon = await apiAnonymous({ ...cfg, token: "" }, endpoint, opts, route);
  if (!anon.ok) return first;
  return {
    ...anon,
    tokenIgnored: true,
    tokenWarning: first.rateLimited
      ? "The stored token's request limit is used up, so this was read without it."
      : "The stored token was rejected (expired?). The public repository works without it.",
  };
}

/**
 * The answer for a refused read, with the real cause: a used-up limit (primary or secondary, with when it ends),
 * an organization that has not authorized the token (SSO), a fine-grained token that lacks the repository or the
 * permission, a rejected token, or a repository that does not exist. Never contains the token.
 */
function failureAnswer(res, parsed, cfg) {
  const get = (name) => res.headers?.get?.(name);
  const message = String(parsed?.message || "");
  const remaining = get("x-ratelimit-remaining");
  const retryAfterRaw = Number(get("retry-after"));
  const retryAfterMs =
    Number.isFinite(retryAfterRaw) && retryAfterRaw > 0 ? Math.min(retryAfterRaw, 3600) * 1000 : 0;
  const secondary = /secondary rate limit|abuse detection/i.test(message);
  if (
    res.status === 429 ||
    (res.status === 403 && (remaining === "0" || /rate limit/i.test(message) || secondary))
  ) {
    const resetAt = Number(get("x-ratelimit-reset")) * 1000 || 0;
    const until = secondary && retryAfterMs ? Date.now() + retryAfterMs : resetAt;
    return {
      ok: false,
      status: res.status,
      rateLimited: true,
      secondary,
      resetAt,
      retryAfterMs,
      ...(responseMeta(res).rate ? { rate: responseMeta(res).rate } : {}),
      error: `GitHub's ${secondary ? "secondary rate" : "rate"} limit is used up${until ? ` until ${clockTime(until)}` : " for now"}. ${
        cfg.token
          ? "Try again after that."
          : "A read-only token raises the limit from 60 to 5,000 requests an hour."
      }`,
    };
  }
  const sso = get("x-github-sso") || /saml enforcement|sso/i.test(message);
  let reason;
  if (sso) {
    reason =
      "The organization that owns this repository has not authorized the token. On GitHub open the token, choose Configure SSO and authorize it for the organization, then test again.";
  } else if (/resource not accessible by (personal access token|integration)/i.test(message)) {
    reason =
      "GitHub says the token cannot reach this repository or permission. Edit the fine-grained token: select this repository and set Contents to Read-only (a classic token needs the repo scope).";
  } else if (res.status === 404) {
    reason = cfg.token
      ? "GitHub shows no repository with this name to this token. Check owner/name; a fine-grained token must list this repository with Contents: Read-only, and a classic token needs the repo scope."
      : "Repository not found — check the name, and add a token if it is private.";
  } else if (res.status === 401 || res.status === 403) {
    reason = message
      ? cfg.readOnly
        ? `${message} The update token needs Contents: Read-only on this repository.`
        : message
      : cfg.readOnly
        ? "GitHub rejected the token. The update token needs Contents: Read-only on this repository."
        : "GitHub rejected the token. A FRIDAY token needs fine-grained permissions Contents: Read and write, Actions: Read and write on this repository.";
  } else {
    reason = message || `GitHub error ${res.status}`;
  }
  return { ok: false, status: res.status, error: reason, ...(sso ? { sso: true } : {}) };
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
  if (!res.ok) return failureAnswer(res, parsed, cfg);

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
 * Is the saved token alive, what can it read and how much budget is left? GET /rate_limit does not count against the
 * budget. Returns { ok, valid, kind, scopes, tokenExpiresAt, rate, message }; `valid:false` only when GitHub rejects the
 * token (401); a network failure is { ok:false, offline:true } and never judges the token.
 */
async function probeToken(cfg) {
  if (!cfg.token) return { ok: true, valid: null, kind: "none", message: "" };
  const got = await apiDirect(cfg, "/rate_limit", { fast: true });
  if (got.offline) return { ok: false, offline: true, valid: null, message: got.error };
  if (got.status === 401) {
    return {
      ok: true,
      valid: false,
      kind: "rejected",
      message:
        "GitHub rejected the saved token (revoked, expired or mistyped). Public repositories still work without it; save a new token for a private one.",
    };
  }
  if (!got.ok && !got.rateLimited) return { ok: false, valid: null, message: got.error };
  const core = got.body?.resources?.core;
  const rate =
    got.rate ||
    (core
      ? {
          limit: Number(core.limit),
          remaining: Number(core.remaining),
          resetAt: Number(core.reset) * 1000 || 0,
        }
      : undefined);
  const report = tokenScopeReport({ token: cfg.token, scopes: got.scopes, repoPrivate: false });
  return {
    ok: true,
    valid: true,
    kind: report.kind,
    scopes: report.scopes,
    ...(got.tokenExpiresAt ? { tokenExpiresAt: got.tokenExpiresAt } : {}),
    ...(rate ? { rate } : {}),
    message: report.message,
  };
}

/** Settings > Updates "Test token": the saved update token judged by GitHub, never returned to the renderer. */
async function checkToken(root, override = {}) {
  const cfg = updateCfg(loadConfig(root, override));
  return probeToken(cfg);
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
  // GET /rate_limit never counts against the budget: it is the cheap check of a saved token (scopes, expiry, budget).
  const probe = cfg.token ? await probeToken(cfg) : null;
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
    scopes: repo.scopes || probe?.scopes,
    repoPrivate: repo.body.private === true,
  });
  const notes = [];
  if (repo.tokenWarning) notes.push(repo.tokenWarning);
  if (probe && probe.valid === false) notes.push(probe.message);
  if (scopeReport.message) notes.push(scopeReport.message);
  if (repo.viaWeb || list.viaWeb) {
    notes.push(
      repo.rateLimitedUntil || list.rateLimitedUntil
        ? `GitHub's API limit is used up until ${clockTime(repo.rateLimitedUntil || list.rateLimitedUntil)}; this was read from the github.com pages.`
        : "The API did not answer; this was read from the github.com pages.",
    );
  }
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
    ...(repo.rate || probe?.rate ? { rateLimit: repo.rate || probe.rate } : {}),
    ...(repo.tokenExpiresAt || probe?.tokenExpiresAt
      ? { tokenExpiresAt: repo.tokenExpiresAt || probe.tokenExpiresAt }
      : {}),
    ...(probe ? { tokenValid: probe.valid } : {}),
    ...(repo.viaWeb || list.viaWeb ? { viaWeb: true } : {}),
    ...(repo.tokenIgnored ? { tokenIgnored: true } : {}),
    ...(repo.rateLimitedUntil || list.rateLimitedUntil
      ? { rateLimitedUntil: repo.rateLimitedUntil || list.rateLimitedUntil }
      : {}),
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
 *   rate-limited     — the API limit is used up and the github.com pages did not answer; ends at rateLimitedUntil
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
 * The non-secret facts of an update-source test (testUpdateSource) the session keeps, so the page shows the same
 * truth beside the CONNECTED chip ("Public repository - no token needed, tested at ...") after a reopen or a restart,
 * with no second test. No token, no warning text beyond the notes the test already wrote for the owner.
 */
function sessionTestFacts(test = {}) {
  const pick = {};
  for (const key of [
    "ok",
    "repo",
    "private",
    "authenticated",
    "defaultBranch",
    "tokenKind",
    "tokenScope",
    "tokenExpiresAt",
    "viaWeb",
    "rateLimitedUntil",
    "latestOfficial",
    "latestTest",
    "releasesChecked",
    "status",
    "error",
  ]) {
    if (test[key] !== undefined && test[key] !== null && test[key] !== "") pick[key] = test[key];
  }
  if (Array.isArray(test.notes)) pick.notes = test.notes.slice(0, 8);
  return { ...pick, ok: test.ok === true, testedAt: Date.now() };
}

/**
 * The one place a test answer becomes the session: startup connect, a saved change and the page's own
 * Test connection all end here, so the chip and the access pill never disagree.
 *   rate-limited  the API limit is used up AND the github.com pages did not answer either: not offline, it ends at
 *                 rateLimitedUntil (a test the pages answered is simply connected, with viaWeb set)
 */
async function sessionFromTest(root, test, override = {}) {
  const cfg = loadConfig(root, override);
  const hasToken = Boolean(cfg.token) || Boolean(cfg.updateToken);
  const facts = sessionTestFacts(test || {});
  if (test && test.ok) {
    const release = cfg.token ? await testConnection(root, override) : null;
    return setSession({
      state: "connected",
      repo: test.repo,
      private: test.private,
      message: test.warning || "",
      canRelease: Boolean(release?.canRelease),
      hasToken,
      test: facts,
    });
  }
  const failed = test || { ok: false, error: "No answer." };
  if (failed.rateLimited) {
    const until = Number(failed.rateLimitedUntil || failed.resetAt) || 0;
    return setSession({
      state: "rate-limited",
      repo: cfg.repo,
      message: failed.error || "GitHub's API limit is used up.",
      canRelease: false,
      hasToken,
      ...(until ? { rateLimitedUntil: until } : {}),
      test: facts,
    });
  }
  if (failed.offline || failed.status === 0)
    return setSession({
      state: "offline",
      repo: cfg.repo,
      message: failed.error || "GitHub is unreachable.",
      canRelease: false,
      hasToken,
      test: facts,
    });
  if (!hasToken)
    return setSession({
      state: "reauth-required",
      repo: cfg.repo,
      message: failed.error || "A GitHub token is required for this private repository.",
      canRelease: false,
      hasToken: false,
      test: facts,
    });
  return setSession({
    state: failed.status === 401 || failed.status === 403 ? "auth-failed" : "reauth-required",
    repo: cfg.repo,
    message: failed.error || "GitHub refused the stored credential.",
    canRelease: false,
    hasToken: true,
    test: facts,
  });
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
  return sessionFromTest(root, await testUpdateSource(root, override), override);
}

/**
 * Whether a saved settings change touches what the session tested: the repository the update reads follow, the branch,
 * or a token. A blur that saved the same values, or a switch of a toggle, needs no new test (each one costs several
 * of the 60 anonymous GitHub requests an hour).
 */
function sourceChanged(before = {}, after = {}, patch = {}) {
  if (patch && (patch.token !== undefined || patch.updateToken !== undefined)) return true;
  if (updateRepo(before).toLowerCase() !== updateRepo(after).toLowerCase()) return true;
  if (normalizeRepo(before.repo).toLowerCase() !== normalizeRepo(after.repo).toLowerCase())
    return true;
  return String(before.branch || "main") !== String(after.branch || "main");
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

/** The 64-hex SHA-256 in a release asset's `digest` ("sha256:..."), or "" when it carries none. */
function releaseDigestOf(a = {}) {
  const hit = /^(?:sha256:)?([a-f0-9]{64})$/i.exec(
    String(a.digest || a.releaseDigest || "").trim(),
  );
  return hit ? hit[1].toLowerCase() : "";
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
    // The "sha256:..." GitHub itself publishes for an uploaded file (API `digest`, or the page's printed hash).
    releaseDigest: releaseDigestOf(a),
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

function isGithubApiUrl(url, testApiBase = "") {
  try {
    const u = new URL(url);
    if (testApiBase) {
      // Test-only: a loopback server stands in for the API host. Only code that passes the base itself can use it;
      // no setting, environment variable or IPC field reaches it.
      const base = new URL(testApiBase);
      return u.origin === base.origin;
    }
    return u.hostname.toLowerCase() === "api.github.com" && u.protocol === "https:";
  } catch {
    return false;
  }
}

/** The token a download of `url` may carry: only https://api.github.com ever gets it, any other address gets none. */
const tokenForUrl = (url, token, testApiBase = "") =>
  token && isGithubApiUrl(url, testApiBase) ? token : "";

/**
 * The ordered official sources of one release file: a private repository (a token is saved) reads the API asset URL
 * with the token first; a public one reads github.com first (no API quota) and the API asset URL without a token
 * second. The first that fails (limit, refusal, server error, checksum mismatch) hands over to the next at once.
 */
function assetSources(asset, repo, token, testApiBase = "") {
  const browser = /^https:\/\/github\.com\//i.test(String(asset?.url || "")) ? asset.url : "";
  const apiUrl =
    asset?.apiUrl || (asset?.id && repo ? `${API}/repos/${repo}/releases/assets/${asset.id}` : "");
  const list = [];
  if (token) {
    // The token rides only with an address on the API host, whatever the release data says.
    if (apiUrl) list.push({ url: apiUrl, token: tokenForUrl(apiUrl, token, testApiBase) });
    // A saved token that has gone stale must not stop a public repository: the browser address needs none.
    if (browser) list.push({ url: browser, token: "" });
  } else {
    if (browser) list.push({ url: browser, token: "" });
    if (apiUrl) list.push({ url: apiUrl, token: "" });
  }
  if (!list.length && asset?.url)
    list.push({ url: asset.url, token: tokenForUrl(asset.url, token) });
  return list;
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
        auth: tokenForUrl(url, cfg.token) ? { authorization: `Bearer ${cfg.token}` } : null,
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
      auth: tokenForUrl(url, cfg.token) ? { authorization: `Bearer ${cfg.token}` } : null,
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

/**
 * The published SHA-256 for one asset name and where it came from: the manifest (friday-update.json), the checksum
 * list (SHA256SUMS), or the digest GitHub prints for the uploaded file ("release"). Sources are tried in that order
 * and every pair that is present must agree: any disagreement is a conflict and nothing is trusted (the file then
 * counts as unverified and is never installed unchecked).
 */
function checksumInfo(manifest, name, asset = null) {
  const row = (manifest?.assets || []).find((a) => a.name === name);
  const found = [];
  const rowSha = row?.sha256 ? String(row.sha256).toLowerCase() : "";
  if (rowSha)
    found.push({ source: row.kind === "checksum-file" ? "sums" : "manifest", sha256: rowSha });
  const release = asset ? releaseDigestOf(asset) : "";
  if (release) found.push({ source: "release", sha256: release });
  const conflict =
    Boolean(row?.checksumConflict) || found.some((f) => f.sha256 !== (found[0] || {}).sha256);
  if (conflict) return { sha256: null, source: "", conflict: true };
  return found[0]
    ? { ...found[0], conflict: false }
    : { sha256: null, source: "", conflict: false };
}

/** The published SHA-256 for one asset name, when the release carries one (see checksumInfo). */
const expectedChecksum = (manifest, name, asset = null) =>
  checksumInfo(manifest, name, asset).sha256;

/** A tag as URL path segments: a "/" inside the tag stays a separator, every other character is encoded. */
const tagPath = (tag) => String(tag).split("/").map(encodeURIComponent).join("/");

/** Does this look like a FRIDAY build identifier (four-part, SemVer or a test iteration)? */
function fridayVersionParses(value) {
  return /^v?\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(String(value).trim());
}

/** Which remote ref is current, and is it different from what is installed? */
/** A check that reached GitHub clears every trace of an earlier failure: the page then never says "last check failed". */
function markCheckOk(root) {
  writeStoredConfig(root, {
    lastCheck: Date.now(),
    lastCheckError: "",
    lastFailedAt: 0,
    nextRetryAt: 0,
    lastCheckRateLimited: false,
  });
}

/**
 * Whether the background look at the owner's folder may ask GitHub now: always after a check that worked, and after a
 * failure only when it was a used-up API limit (the folder check needs one read and takes it from the github.com feed).
 * An offline PC, a refused token or a missing repository is not asked again until the next release check.
 */
function folderCheckAllowed(cfg = {}) {
  return !cfg.lastCheckError || cfg.lastCheckRateLimited === true;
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
    // What this check was read from, for the panel: the API or the github.com pages, and the limit it met.
    const reads = [list];
    // A page that could not be read leaves the answer incomplete: never "nothing is published" on a guess.
    let incomplete = false;
    // Many TEST prereleases can push every release of this channel off page 1 (100 rows): read the next pages
    // (ETag-cached, a 304 costs no request budget) until this channel shows one, at most three pages in all.
    for (let page = 2; page <= 3 && rows.length >= (page - 1) * 100; page += 1) {
      if (rows.some((r) => !r.draft && isTestRelease(r) === wantTest)) break;
      const more = await api(cfg, `/repos/${cfg.repo}/releases?per_page=100&page=${page}`);
      if (!more.ok) {
        incomplete = true;
        break;
      }
      if (!Array.isArray(more.body) || !more.body.length) break;
      reads.push(more);
      rows = rows.concat(more.body);
    }
    // A feed row whose pre-release state could not be confirmed is never offered as an official release.
    const confirmed = (r) => !r.prereleaseUnknown;
    // Stable channel, no confirmed stable release in the rows read: GitHub's own "latest release" answer is the
    // newest non-prerelease, non-draft one, a single cheap read that no pile of test builds can push out of view
    // (it has a github.com twin, so it answers under the API limit too).
    if (!wantTest && !rows.some((r) => !r.draft && confirmed(r) && isTestRelease(r) === false)) {
      const latest = await api(cfg, `/repos/${cfg.repo}/releases/latest`);
      if (latest.ok && latest.body && latest.body.tag_name && !latest.body.draft) {
        reads.push(latest);
        rows = rows
          .filter((r) => r.tag_name !== latest.body.tag_name)
          .concat([{ ...latest.body, prerelease: false }]);
      } else if (latest.status !== 404) {
        // Neither road could say which release is the newest official one: a failure with Retry, not "none".
        return {
          ok: false,
          retryable: true,
          status: latest.status || 0,
          error: `Could not confirm the newest official release (${String(latest.error || "no answer").slice(0, 160)}). Press Retry.`,
        };
      } else if (incomplete || rows.some((r) => !r.draft && r.prereleaseUnknown)) {
        return {
          ok: false,
          retryable: true,
          status: 0,
          error:
            "Could not confirm the newest official release (GitHub pages answered only in part). Press Retry.",
        };
      }
    }
    const readInfo = {
      source: reads.some((r) => r.viaWeb) ? "github-web" : "github-api",
      ...(reads.some((r) => r.viaWeb) ? { viaWeb: true } : {}),
      ...(reads.find((r) => r.rateLimitedUntil)
        ? { rateLimitedUntil: reads.find((r) => r.rateLimitedUntil).rateLimitedUntil }
        : {}),
      ...(reads.find((r) => r.tokenIgnored)
        ? { tokenIgnored: true, tokenWarning: reads.find((r) => r.tokenIgnored).tokenWarning }
        : {}),
      ...(list.rate ? { rate: list.rate } : {}),
    };
    const published = rows.filter((r) => !r.draft && (confirmed(r) || isTestRelease(r)));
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
        files: describeFiles(assets, `${API}/repos/${cfg.repo}/zipball/${tagPath(ref)}`),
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
        ...readInfo,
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
    const currentRaw = String(cfg.currentVersion || "").trim();
    // A running version that is not a FRIDAY version (unreadable) cannot be ordered against a release: the
    // installed-ref rule decides and the answer says so, instead of announcing every release as newer forever.
    const currentReadable = Boolean(currentRaw) && fridayVersionParses(currentRaw);
    const current = currentReadable ? currentRaw : "";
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
      ...(currentRaw && !currentReadable ? { currentVersionUnreadable: true } : {}),
      ...readInfo,
      title: body.name || ref,
      notes: body.body || "",
      at: Date.parse(body.published_at || "") || Date.now(),
      author: body.author?.login || "",
      zipUrl: `${API}/repos/${cfg.repo}/zipball/${tagPath(ref)}`,
      assets: assets.map((a) => {
        const info = checksumInfo(manifest, a.name, a);
        return {
          ...a,
          digestSource: info.source,
          ...(info.conflict ? { checksumConflict: true } : {}),
        };
      }),
      manifest,
      manifestStatus: mainManifest.status,
      verified: Boolean(manifest) || assets.some((a) => a.releaseDigest),
      files: describeFiles(assets, `${API}/repos/${cfg.repo}/zipball/${tagPath(ref)}`),
      // A readable running version is the whole answer: the installed-ref record (shared with a source run of the same
      // folder, which may have applied the release's source) decides only when the running version cannot be read.
      updateAvailable: current ? newer : newer && ref !== appliedRef,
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
  // A folder without .git updated by `npm run update:root` (the archive route) or by the in-app folder update records
  // the commit it took in the shared update record (system/update-record.json), not in appliedRef: either one equal to
  // the remote head means this folder already has it.
  const recordCommit = gitHead ? "" : recordedSourceCommit(root);
  // The record is the folder's own truth; appliedRef is shared with the release channel (it holds a tag after an
  // installer update, or an older source-zip commit) and is read only when no folder update was ever recorded.
  const installedRef = gitHead || recordCommit || cfg.appliedRef;
  let changedFiles = [];
  let compareStatus = "";
  if (installedRef && installedRef !== ref) {
    const diff = await api(
      cfg,
      `/repos/${cfg.repo}/compare/${encodeURIComponent(installedRef)}...${encodeURIComponent(ref)}`,
    );
    if (diff.ok) {
      compareStatus = String(diff.body.status || "");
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
    // GitHub's compare answer (ahead | behind | diverged | identical) of the remote head against this folder.
    ...(compareStatus ? { compareStatus } : {}),
    ...(gitHead ? { gitCheckout: true } : {}),
    source: head.viaWeb ? "github-web" : "github-api",
    ...(head.viaWeb ? { viaWeb: true } : {}),
    ...(head.rateLimitedUntil ? { rateLimitedUntil: head.rateLimitedUntil } : {}),
    ...(head.tokenIgnored ? { tokenIgnored: true, tokenWarning: head.tokenWarning } : {}),
    ...(head.rate ? { rate: head.rate } : {}),
  };
}

/**
 * The ordered official addresses of a source archive of a tag or commit: a saved token reads the API zipball first,
 * then github.com and codeload without it; no token reads github.com, codeload (no API quota), then the API.
 */
function sourceArchiveSources(cfg, ref, opts = {}) {
  const repo = cfg.repo;
  const isCommit = /^[a-f0-9]{40}$/i.test(ref);
  // A branch name (scripts/update-root.cjs, a folder without .git) lives under refs/heads/; a tag under refs/tags/.
  const kind = isCommit ? "" : opts.branch ? "refs/heads/" : "refs/tags/";
  const hosts = {
    web: "https://github.com",
    codeload: "https://codeload.github.com",
    api: API,
    ...(opts.hosts || {}),
  };
  const ghUrl = `${hosts.web}/${repo}/archive/${kind}${tagPath(ref)}.zip`;
  const codeload = `${hosts.codeload}/${repo}/zip/${kind}${tagPath(ref)}`;
  const apiZip = `${hosts.api}/repos/${repo}/zipball/${tagPath(ref)}`;
  return cfg.token
    ? [
        { url: apiZip, token: cfg.token },
        { url: ghUrl, token: "" },
        { url: codeload, token: "" },
      ]
    : [
        { url: ghUrl, token: "" },
        { url: codeload, token: "" },
        { url: apiZip, token: "" },
      ];
}

/**
 * The installed app's background look at the owner's FRIDAY folder (the source folder its App was built from):
 *   stale   the installed build is older than the folder (a folder update without the build, a newer local commit)
 *   behind  GitHub's branch has commits the folder does not have yet
 * Reads only: nothing is downloaded, applied or built, and every next step stays a button in Settings > Updates >
 * Update the folder. null when `root` is not a FRIDAY source folder (the data folder of a Setup-only install), when the
 * running build carries no build-info, or when there is nothing to say. Never throws.
 *   resourcesDir  where the running build keeps build-info.json (process.resourcesPath)
 *   check         the branch reader (checkUpdate), injectable for tests
 */
async function checkFolder(root, { resourcesDir = "", check = checkUpdate } = {}) {
  try {
    if (!root || !scriptModule("update-root-archive.cjs").isSourceFolder(root)) return null;
    const updateRecord = require("./update-record.cjs");
    const installed = resourcesDir
      ? updateRecord.readBuildInfo(path.join(resourcesDir, updateRecord.BUILD_INFO_NAME))
      : null;
    const record = updateRecord.readRecord(root);
    const verdict = installed
      ? updateRecord.staleBuild({
          root,
          head: updateRecord.readHead(root).commit,
          installed,
          record,
        })
      : null;
    const stale = Boolean(verdict && verdict.state === "stale");
    let remote = null;
    try {
      remote = await check(root, { channel: "branch" });
    } catch {
      remote = null;
    }
    // Only a folder whose own commit is known can be behind; a Git checkout must be behind or diverged (never only
    // ahead with the owner's own commits), and a downloaded folder cannot be ahead of GitHub.
    const behind = Boolean(
      remote &&
      remote.ok &&
      remote.updateAvailable &&
      remote.appliedRef &&
      remote.ref &&
      (remote.compareStatus
        ? remote.compareStatus === "ahead" || remote.compareStatus === "diverged"
        : !remote.gitCheckout),
    );
    if (!stale && !behind) return null;
    return {
      ok: true,
      root,
      stale,
      behind,
      folderCommit: String((verdict && verdict.head) || (behind ? remote.appliedRef : "") || ""),
      builtCommit: String((verdict && verdict.built) || ""),
      buildId: String((verdict && verdict.buildId) || ""),
      reason: String((verdict && stale && verdict.reason) || ""),
      remoteCommit: behind ? String(remote.ref) : "",
      remoteTitle: behind ? String(remote.title || "") : "",
    };
  } catch {
    return null;
  }
}

/** The commit the shared update record says this folder's sources came from, or "" (read only, never written here). */
function recordedSourceCommit(root) {
  try {
    if (!root) return "";
    return String(require("./update-record.cjs").readRecord(root).sourceCommit || "");
  } catch {
    return "";
  }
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
  // A saved token reads the API zipball first (the only one a private repository serves); a stale token or a
  // limit hands over at once to the token-free archive addresses.
  const sources = sourceArchiveSources(cfg, target);
  const download = await importer.downloadArchive({
    root,
    url: sources[0].url,
    alternates: sources.slice(1),
    expectedCommit: /^[a-f0-9]{40}$/i.test(String(target)) ? String(target) : "",
    name: `github-${cfg.repo.replace("/", "-")}-${String(target).slice(0, 12)}`,
    token: sources[0].token || undefined,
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
    // An installed FRIDAY never takes the Portable file: it is not an installer and nothing would be installed.
    if (n.includes("portable")) return portable ? 3 : 0;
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
  // The owner's own read-only token typed into a console (never saved): used in memory, for api.github.com only.
  token = "",
  // Test-only: a loopback origin that stands in for api.github.com. No caller in the app passes it.
  testApiBase = "",
} = {}) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const cfg = updateCfg({ ...readConfig(root), ...(token ? { updateToken: String(token) } : {}) });
  const sourceAsset = { url, apiUrl, id: assetId, name, bytes: expectedBytes };
  const sources = assetSources(
    sourceAsset,
    normalizeRepo(repo || cfg.repo),
    cfg.token || "",
    testApiBase,
  );
  const downloadUrl =
    sources[0]?.url ||
    assetDownloadUrl(sourceAsset, normalizeRepo(repo || cfg.repo), cfg.token || "");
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
        // Reuse only what is proven: the published digest, or the digest recorded when this very file was verified.
        let remembered = "";
        try {
          remembered = fs.readFileSync(`${file}.sha256`, "utf8").trim().toLowerCase();
        } catch {
          remembered = "";
        }
        const proven = expected
          ? digest.toLowerCase() === String(expected).toLowerCase()
          : Boolean(remembered) && digest.toLowerCase() === remembered;
        if (proven) {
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
      token: sources[0] ? sources[0].token : tokenForUrl(downloadUrl, cfg.token || "", testApiBase),
      alternates: sources.slice(1),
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
        ...(got.sourcesTried ? { sourcesTried: got.sourcesTried } : {}),
      };
    }
    const digest = validatedDigest || (await sha256FileAsync(got.file));
    try {
      fs.writeFileSync(`${got.file}.sha256`, digest);
    } catch {
      /* the file is simply downloaded again next time */
    }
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
      ...(got.source ? { source: got.source, sourcesTried: got.sourcesTried } : {}),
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
  assetSources,
  tokenForUrl,
  tagPath,
  sourceArchiveSources,
  isGithubApiUrl,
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
  checkToken,
  probeToken,
  classifyAsset,
  describeFiles,
  updateCfg,
  updateRepo,
  officialRepo,
  checkFolder,
  folderCheckAllowed,
  UPDATE_TOKEN_ID,
  connect,
  connection,
  sessionFromTest,
  sessionTestFacts,
  sourceChanged,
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
  checksumInfo,
  releaseDigestOf,
  isTestRelease,
  normalizeUpdateChannel,
  configFile,
  failureAnswer,
  api,
};
