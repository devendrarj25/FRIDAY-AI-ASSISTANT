#!/usr/bin/env node
"use strict";
/**
 * The toolchain's one version check: for every PC item of setup (Node.js, npm, Python, Git, PowerShell, FFmpeg, Tesseract,
 * the Visual C++ runtime, winget, Electron) the newest stable release is read from the item's official source, the
 * installed version is compared with it by value (numbers, never text), and the answer is reuse (installed and newest:
 * nothing is downloaded or printed), update (installed and older) or install (missing). The floors of
 * config/toolchain-versions.json only mean "cannot run at all": an installed copy below its floor is updated even when the
 * newest cannot be read. Nothing is pinned.
 *
 * The decision is recorded once in the setup ledger (scripts/setup-ledger.cjs: action, newest, checkedAt, runId) and the
 * inventory (version, path). A later step of the same run, and a later run within the cache window while the PC is the same
 * and the installed version is the same, reads that record instead of asking the vendor again.
 *
 *   node scripts/toolchain-newest.cjs decide --item git --installed "git version 2.56.1.windows.1" [--path P] [--floor F]
 *        [--line 26] [--range ^45.6.1] [--series 3.14] [--root R] [--run-id ID] [--fresh]
 *   node scripts/toolchain-newest.cjs confirm --item git --installed "<text after the update>" [--path P] [--root R]
 *
 * `decide` prints one JSON line: { item, label, installed, newest, action, floorBelow, required, optional, upgrade, note,
 * source, cached, checkedAt }. `required` = something must be installed (missing or below the floor); `optional` = a supported
 * copy with a newer release out; `upgrade` = the item's replacement policy (see upgradePolicyOf).
 * A newest that could not be read is said in `note` (never silently kept); the exit code is always 0. Stdlib only.
 */

const path = require("node:path");

const HOUR = 60 * 60 * 1000;
/** How long an answer of the vendor stays the run's answer for later runs (a force or a changed installed version asks again). */
const CACHE_MS = 6 * HOUR;
const TIMEOUT_MS = 20000;

/* ---------------------------------------------------------------------------------------------- versions */

/**
 * The version a tool printed, as `{ text, numbers, pre }`, or null when it holds none. `text` keeps the vendor's form
 * (`2.56.1.windows.2`); `numbers` is what is compared: Git for Windows' `.windows.N` revision is the fourth number, a
 * `v` is dropped and a `-rc.1` style tail marks a pre-release (older than the same numbers without it).
 */
function parseVersion(input) {
  const raw = String(input == null ? "" : input);
  const match = raw.match(
    /v?(\d+(?:\.\d+)+)(?:\.windows\.(\d+))?([-.](?:alpha|beta|rc|pre|preview|nightly|canary|dev|snapshot)(?![a-z])[\w.]*)?/i,
  );
  if (!match) return null;
  const numbers = match[1].split(".").map(Number);
  if (match[2] !== undefined) numbers.push(Number(match[2]));
  const text = match[1] + (match[2] !== undefined ? `.windows.${match[2]}` : "") + (match[3] || "");
  return { text, numbers, pre: Boolean(match[3]) };
}

/** 1 when a is newer, -1 when b is newer, 0 when equal, null when either holds no version (never a silent equal). */
function compareVersions(a, b) {
  const x = typeof a === "object" && a ? a : parseVersion(a);
  const y = typeof b === "object" && b ? b : parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i += 1) {
    const p = x.numbers[i] || 0;
    const q = y.numbers[i] || 0;
    if (p !== q) return p > q ? 1 : -1;
  }
  if (x.pre !== y.pre) return x.pre ? -1 : 1;
  return 0;
}

/**
 * How an item may be replaced, read from `upgradePolicy` of config/toolchain-versions.json (no list is hard-coded here):
 *   safe-helper  the item runs setup or is a machine-wide MSI that setup runs on (Node.js, npm): a supported copy is used
 *                and never uninstalled; a newer release goes in only through the verified-MSI helper (scripts/running-tools-
 *                upgrade.cjs, the "safe upgrade" of setup-windows.ps1), never through `winget upgrade`
 *   guarded      any other tool: winget may upgrade it, but the installed release is recorded first, re-read afterwards and
 *                put back when the tool vanished (Update-IfNewer and Restore-VanishedTool of setup-windows.ps1)
 *   guarded-not-self  as guarded, and never upgraded in place while it hosts the running setup (PowerShell 7)
 * An item with no entry takes `default`, and a missing file or key reads as `guarded`.
 */
const POLICY_VALUES = ["safe-helper", "guarded", "guarded-not-self"];
function upgradePolicyOf(item, file) {
  let table = {};
  try {
    const path_ = file || path.join(__dirname, "..", "config", "toolchain-versions.json");
    table = JSON.parse(require("node:fs").readFileSync(path_, "utf8")).upgradePolicy || {};
  } catch {
    table = {};
  }
  const value = table[item] !== undefined ? table[item] : table.default;
  return POLICY_VALUES.includes(value) ? value : "guarded";
}

/** The decision: install (missing), update (older than the newest, or below the floor) or reuse. */
function decide({ installed, newest, floor } = {}) {
  const have = parseVersion(installed);
  if (!have) {
    return {
      action: installed ? "update" : "install",
      floorBelow: false,
      note: installed
        ? `the installed version "${String(installed).trim().slice(0, 60)}" could not be read`
        : "",
    };
  }
  if (floor) {
    const below = compareVersions(have, floor);
    if (below === -1) return { action: "update", floorBelow: true, note: "" };
  }
  const want = parseVersion(newest);
  if (!want) {
    return {
      action: "reuse",
      floorBelow: false,
      note: newest
        ? `the newest version "${String(newest).slice(0, 60)}" could not be compared`
        : "",
    };
  }
  // A release candidate is never what a copy is updated to: it is read as "the newest could not be read".
  if (want.pre) {
    return {
      action: "reuse",
      floorBelow: false,
      note: `the newest version "${String(newest).slice(0, 60)}" is a pre-release and is not used`,
    };
  }
  const order = compareVersions(want, have);
  return { action: order === 1 ? "update" : "reuse", floorBelow: false, note: "" };
}

/* ---------------------------------------------------------------------------------------------- sources */

const stable = (version) => !/-/.test(String(version));
const newestOf = (versions) =>
  versions
    .map((v) => ({ v, p: parseVersion(v) }))
    .filter((row) => row.p && !row.p.pre)
    .sort((a, b) => compareVersions(b.p, a.p))[0]?.v || "";

/**
 * The error of a refused answer: the status and the limit signals a GitHub gate needs (no token is ever sent), read by
 * the one rule of electron/vendor-sources.cjs `githubRateLimited` (remaining 0, retry-after, a rate-limit message).
 */
async function refusal(res) {
  const header = (name) => (res.headers && res.headers.get ? res.headers.get(name) : null);
  const status = Number(res.status) || 0;
  const reset = Number(header("x-ratelimit-reset"));
  const after = Number(header("retry-after"));
  const remaining = header("x-ratelimit-remaining");
  let rateLimitMessage = false;
  if (status === 403 && remaining !== "0" && !(after > 0)) {
    try {
      rateLimitMessage = /rate limit/i.test(String(await res.text()).slice(0, 2000));
    } catch {
      /* no body: an ordinary refusal */
    }
  }
  return Object.assign(new Error(`HTTP ${res.status}`), {
    status,
    ...(remaining !== null && Number.isFinite(Number(remaining))
      ? { rateRemaining: Number(remaining) }
      : {}),
    ...(Number.isFinite(reset) && reset > 0 ? { rateResetMs: reset * 1000 } : {}),
    ...(Number.isFinite(after) && after > 0 ? { retryAfterRawMs: after * 1000 } : {}),
    ...(rateLimitMessage ? { rateLimitMessage: true } : {}),
  });
}

/**
 * One GET of an official source. Anonymous: no token or login is read. An answer that refuses (any 4xx) is final and a
 * GitHub address is asked once, so the item's next source answers at once; only another host's 5xx or lost connection is
 * asked again (1 s, then 2 s), and no wait follows the last try.
 */
function defaultFetch(url, { headers = {}, text = false } = {}) {
  const extra = { "user-agent": "FRIDAY-Setup", ...headers };
  const once = /^https:\/\/(?:api\.)?github\.com\//.test(url);
  return (async () => {
    let last = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const res = await globalThis.fetch(url, {
          headers: extra,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw await refusal(res);
        return text ? await res.text() : await res.json();
      } catch (error) {
        last = error;
        const refused = Number(error && error.status) >= 400 && Number(error.status) < 500;
        if (once || refused || attempt === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
    throw last || new Error("request failed");
  })();
}

const vendorSources = () => require("./electron-module.cjs").load("vendor-sources.cjs");

/**
 * The newest release of a GitHub repository through the one source chain (electron/vendor-sources.cjs): the releases
 * API first, the releases feed when the API is limited. `ctx.json` / `ctx.text` answer the reads, so a test needs no network.
 * The raw tag is the version (Git for Windows keeps its `.windows.N` revision).
 */
/**
 * A fetch over the item's readers (`ctx.json` for api.github.com, `ctx.text` for the pages) for the source chain: a lost
 * connection is thrown as it is (the "GitHub is not answering" count sees it), a refusal is passed on with its status
 * and limit headers. `seen.first` keeps the first error for the caller's message.
 */
function readerFetch(ctx, vendor, seen) {
  return async (url, options) => {
    const api = url.startsWith("https://api.github.com/");
    try {
      // Readers a caller injected are the whole network: the feed fallback is read only when `text` is its own.
      if (!api && ctx.injected && !ctx.ownText) throw new Error("no feed reader");
      const body = api
        ? await ctx.json(url, { headers: options?.headers })
        : await ctx.text(url, { headers: options?.headers });
      const text = typeof body === "string" ? body : JSON.stringify(body);
      return { ok: true, status: 200, url, headers: new Headers(), text: async () => text };
    } catch (error) {
      seen.first = seen.first || error;
      // No answer at all (a timeout, a reset): the resolver's "GitHub is not answering" count sees the failure itself.
      if (!Number(error && error.status) && vendor.isNetworkFailure(error)) throw error;
      // The real status and limit headers reach the resolver, so a 403/429 is recorded once and never asked again.
      const headers = new Headers();
      if (error && error.rateResetMs)
        headers.set("x-ratelimit-reset", String(Math.round(error.rateResetMs / 1000)));
      if (error && error.retryAfterRawMs)
        headers.set("retry-after", String(Math.ceil(error.retryAfterRawMs / 1000)));
      if (error && Number.isFinite(error.rateRemaining))
        headers.set("x-ratelimit-remaining", String(error.rateRemaining));
      // A limit named only in the body (GitHub's secondary limit) reaches the resolver's rule the same way.
      const said = error && error.rateLimitMessage ? "rate limit" : "";
      return {
        ok: false,
        status: Number(error && error.status) || 503,
        url,
        headers,
        text: async () => said,
      };
    }
  };
}

async function githubNewest(ctx, repo) {
  const vendor = vendorSources();
  const seen = { first: null };
  const fetchImpl = readerFetch(ctx, vendor, seen);
  const got = await vendor.resolveLatest(
    `toolchain:${repo}`,
    [
      { kind: "github-api", repo },
      { kind: "github-atom", repo },
    ],
    { fetchImpl, githubGate: vendor.defaultGithubGate(), githubBreaker: true },
  );
  if (!got?.ok)
    throw seen.first || new Error(`${repo} releases: ${got?.error || "no source answered"}`);
  let tag = String(got.tag || got.version);
  let via = got.source;
  if (got.source === "github-atom") {
    // The feed also lists pre-releases: GitHub's own "Latest" (the latest-release redirect, never a pre-release or a
    // draft) is the answer; when that cannot be read the feed's tag stands only if it names no pre-release.
    let latest = "";
    try {
      latest = String((await ctx.latestTag(repo)) || "");
    } catch {
      /* the feed's tag is checked below */
    }
    if (latest) {
      tag = latest;
      via = "github-latest";
    } else if (vendor.isPrereleaseTag(tag)) {
      throw new Error(`${repo} releases: only a pre-release could be read`);
    }
  }
  return { version: tag.replace(/^v/, ""), source: `${repo} releases (${via})` };
}

/**
 * Every item: its ledger id and name, and `newest(ctx)` -> `{ version, source }` from the item's official source.
 * ctx: { json(url), text(url), line, range, series, minimum }.
 */
const ITEMS = {
  node: {
    label: "Node.js",
    async newest(ctx) {
      const index = await ctx.json("https://nodejs.org/dist/index.json");
      const line = String(ctx.line || "").trim();
      const rows = (Array.isArray(index) ? index : []).filter(
        (row) => row && row.lts && (!line || String(row.version).startsWith(`v${line}.`)),
      );
      const version = newestOf(rows.map((row) => String(row.version).replace(/^v/, "")));
      if (!version)
        throw new Error(`nodejs.org lists no LTS release on the Node.js ${line || "any"} line`);
      return { version, source: "https://nodejs.org/dist/index.json" };
    },
  },
  npm: {
    label: "npm",
    async newest(ctx) {
      const row = await ctx.json("https://registry.npmjs.org/npm/latest");
      return {
        version: String(row && row.version),
        source: "https://registry.npmjs.org/npm/latest",
      };
    },
  },
  git: {
    label: "Git",
    async newest(ctx) {
      return ctx.github("git-for-windows/git");
    },
  },
  powershell: {
    label: "PowerShell 7",
    async newest(ctx) {
      return ctx.github("PowerShell/PowerShell");
    },
  },
  tesseract: {
    label: "Tesseract OCR",
    // The resolver row's answer: the newest tesseract-ocr/tesseract release that carries the Windows setup, with the
    // version of the setup's name and its digest (or the row's knownGood installer), never a source-only tag.
    async newest(ctx) {
      const got = await ctx.resolveRow("Tesseract OCR");
      if (!got?.ok || !got.version || !(got.sha256 || got.integrity))
        throw new Error(
          `the Tesseract OCR row gave no checked installer (${got?.reason || "no answer"})`,
        );
      return {
        version: String(got.version),
        source: `tesseract-ocr/tesseract releases (${got.digestSource || "official"} digest)`,
      };
    },
  },
  winget: {
    label: "winget",
    async newest(ctx) {
      return ctx.github("microsoft/winget-cli");
    },
  },
  ffmpeg: {
    label: "FFmpeg",
    async newest(ctx) {
      const text = await ctx.text("https://www.gyan.dev/ffmpeg/builds/release-version");
      const parsed = parseVersion(text);
      if (!parsed) throw new Error("gyan.dev release-version holds no version");
      return { version: parsed.text, source: "https://www.gyan.dev/ffmpeg/builds/release-version" };
    },
  },
  vcredist: {
    label: "Visual C++ Redistributable",
    async newest(ctx) {
      // Microsoft's own winget manifests of the runtime: one folder per published version.
      const url =
        "https://api.github.com/repos/microsoft/winget-pkgs/contents/manifests/m/Microsoft/VCRedist/2015%2B/x64";
      let names;
      try {
        const rows = await ctx.githubApi(url);
        names = (Array.isArray(rows) ? rows : [])
          .filter((r) => r && r.type === "dir")
          .map((r) => r.name);
      } catch (error) {
        // The API is limited or unreachable: the same folder listing from the github.com page, at once.
        if (ctx.injected && !ctx.ownText) throw error;
        const page = await ctx
          .text(
            "https://github.com/microsoft/winget-pkgs/tree/master/manifests/m/Microsoft/VCRedist/2015%2B/x64",
          )
          .catch(() => {
            throw error;
          });
        names = [...String(page).matchAll(/VCRedist\/2015(?:\+|%2B)\/x64\/(\d+(?:\.\d+)+)/g)].map(
          (m) => m[1],
        );
      }
      const version = newestOf(names);
      if (!version)
        throw new Error("the winget manifests list no Visual C++ Redistributable version");
      return { version, source: "microsoft/winget-pkgs Microsoft.VCRedist.2015+.x64" };
    },
  },
  python: {
    label: "Python",
    async newest(ctx) {
      // python.org's own Windows index; the newest patch of the wanted series (python-fit's answer), else the newest overall.
      const index = await ctx.json("https://www.python.org/ftp/python/index-windows.json");
      const series = String(ctx.series || "").trim();
      const versions = (index && Array.isArray(index.versions) ? index.versions : [])
        .filter((row) => row && row.company === "PythonCore" && /-64$/.test(String(row.id)))
        .map((row) => String(row["sort-version"]))
        .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
        .filter((v) => !series || v.split(".").slice(0, 2).join(".") === series);
      const version = newestOf(versions);
      if (!version)
        throw new Error(
          `python.org lists no ${series || ""} release for Windows`.replace("  ", " "),
        );
      return { version, source: "https://www.python.org/ftp/python/index-windows.json" };
    },
  },
  electron: {
    label: "Electron",
    async newest(ctx) {
      // The newest stable release of the declared major (the range of package.json), never below the range's floor.
      const doc = await ctx.json("https://registry.npmjs.org/electron", {
        headers: { accept: "application/vnd.npm.install-v1+json" },
      });
      const range = String(ctx.range || "").trim();
      const floor = parseVersion(range.replace(/^[\^~=v]+/, ""));
      const major = floor ? floor.numbers[0] : null;
      const versions = Object.keys((doc && doc.versions) || {})
        .filter(stable)
        .filter((v) => {
          const p = parseVersion(v);
          if (!p) return false;
          if (major !== null && p.numbers[0] !== major) return false;
          return !floor || compareVersions(p, floor) !== -1;
        });
      const version = newestOf(versions);
      if (!version)
        throw new Error("the npm registry lists no stable Electron release in the declared range");
      return { version, source: "https://registry.npmjs.org/electron" };
    },
  },
};

/** The newest stable of one item from its official source. `deps.json/text` are injectable (tests never touch a network). */
async function resolveNewest(item, input = {}, deps = {}) {
  const spec = ITEMS[item];
  if (!spec) throw new Error(`unknown toolchain item "${item}"`);
  const ctx = {
    ...input,
    json: deps.json || ((url, o) => defaultFetch(url, o)),
    text: deps.text || ((url, o) => defaultFetch(url, { ...o, text: true })),
  };
  ctx.injected = Boolean(deps.json);
  ctx.ownText = Boolean(deps.text);
  ctx.github = (repo) => githubNewest(ctx, repo);
  // One row of config/tool-sources through the pin resolver (its digest rules), behind the same GitHub gate as the
  // other items. Only a live answer counts as the newest: the row's knownGood pin stands in for an install, never for
  // "the newest", so an answer that is only the pin is "could not be read".
  ctx.resolveRow = async (id) => {
    if (deps.resolve) return deps.resolve(id);
    const vendor = vendorSources();
    const seen = { first: null };
    const got = await require("./electron-module.cjs")
      .load("pin-resolver.cjs")
      .resolve(id, {
        ...(input.root ? { root: input.root } : {}),
        ...(ctx.injected ? { fetchImpl: readerFetch(ctx, vendor, seen) } : {}),
        githubGate: vendor.defaultGithubGate(),
        retryPauseMs: 0,
        passPausesMs: [],
      });
    if (!got?.ok || got.source === "pinned")
      throw (
        seen.first ||
        new Error(`${id}: ${got?.reason || got?.notice || "no official source answered"}`)
      );
    return got;
  };
  // GitHub's own stable "Latest" tag of a repository; a caller that injected its readers gets none unless it injects this.
  ctx.latestTag = (repo) =>
    deps.latestTag
      ? deps.latestTag(repo)
      : ctx.injected
        ? Promise.resolve("")
        : vendorSources().githubWebLatestTag(repo, {
            timeout: TIMEOUT_MS,
            fetchImpl: vendorSources().gatedFetch(undefined, vendorSources().defaultGithubGate()),
          });
  // A read of api.github.com that the one limit gate knows: skipped at once while limited, a real limit answer (a 429, or
  // a 403 with GitHub's own limit signal) recorded for every source; any other 403 is a refusal of this read only.
  ctx.githubApi = async (url, o) => {
    const gate = vendorSources().defaultGithubGate();
    const until = gate.limitedUntil();
    if (until) throw gate.limitedError(until);
    try {
      return await ctx.json(url, o);
    } catch (error) {
      if (vendorSources().githubRateLimited(error))
        gate.note({
          resetMs: error.rateResetMs,
          retryAfterMs: error.retryAfterRawMs,
          status: error.status,
        });
      throw error;
    }
  };
  const found = await spec.newest(ctx);
  if (!parseVersion(found.version))
    throw new Error(`${spec.label}: the official source named no usable version`);
  return found;
}

/* ---------------------------------------------------------------------------------------------- the check */

const ledgerIdOf = (item) => `tool:${ITEMS[item].label}`;
const loadLedger = () => require("./setup-ledger.cjs");

/**
 * The run's one check of an item: reads the record first (this run, or a recent run with the same installed version),
 * else asks the official source once, decides, and writes the decision and the inventory entry. Never throws.
 * input: { installed, path, floor, line, range, series, root, runId, fresh, now }; deps: { json, text, ledger }.
 */
async function check(item, input = {}, deps = {}) {
  const spec = ITEMS[item];
  if (!spec)
    return { item, action: "reuse", note: `unknown toolchain item "${item}"`, cached: false };
  const ledger = deps.ledger || loadLedger();
  const now = input.now === undefined ? Date.now() : input.now;
  const opts = { root: input.root, ...(input.pc !== undefined ? { pc: input.pc } : {}) };
  const id = ledgerIdOf(item);
  const have = parseVersion(input.installed);
  const recorded = ledger.readLedger(opts).items[id] || null;
  // A recorded newest that is a pre-release (an older run read one) is never trusted: it is asked again and heals.
  const recordedNewest =
    recorded && recorded.newest && !(parseVersion(recorded.newest) || {}).pre
      ? recorded.newest
      : "";
  let newest = "";
  let source = "";
  let note = "";
  let cached = false;
  let checkedAt = "";

  const sameRun =
    Boolean(input.runId) && recorded && recorded.runId === input.runId && recorded.checkedAt;
  const recent =
    recorded &&
    recorded.checkedAt &&
    recordedNewest &&
    !input.fresh &&
    now - Date.parse(recorded.checkedAt) >= 0 &&
    now - Date.parse(recorded.checkedAt) < CACHE_MS;
  // A later step of this run, or a recent run, reads the record; a changed installed version asks the vendor again.
  if (
    recorded &&
    recordedNewest &&
    (sameRun || (recent && have && compareVersions(recorded.version, have) === 0))
  ) {
    newest = recordedNewest;
    checkedAt = recorded.checkedAt;
    cached = true;
  } else {
    try {
      const found = await resolveNewest(item, input, deps);
      newest = found.version;
      source = found.source;
      checkedAt = new Date(now).toISOString();
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      // The last answer that was read stays usable and is said to be the recorded one; with none, nothing is compared.
      if (recordedNewest) {
        newest = recordedNewest;
        checkedAt = recorded.checkedAt || "";
        cached = true;
        note = `the newest ${spec.label} could not be read (${why}); the last recorded newest ${newest} is used`;
      } else {
        note = `the newest ${spec.label} could not be read (${why})`;
      }
    }
  }

  const verdict = decide({ installed: input.installed, newest, floor: input.floor });
  if (verdict.note) note = note ? `${note}; ${verdict.note}` : verdict.note;
  const policy = upgradePolicyOf(item, input.policyFile);
  const result = {
    item,
    label: spec.label,
    installed: have ? have.text : "",
    newest,
    action: verdict.action,
    floorBelow: verdict.floorBelow,
    // required: the installed copy cannot run (below its floor) or is not installed, so something must be installed. A
    // supported copy with a newer release out is optional: it is used as it is, and replaced only by the policy's road.
    required: verdict.action === "install" || verdict.floorBelow === true,
    optional: verdict.action === "update" && verdict.floorBelow !== true,
    upgrade: policy,
    note,
    source,
    cached,
    checkedAt,
  };

  // Recorded once per check: a fresh answer is written; a record read back is not rewritten (the same action stays).
  if (!cached || (recorded && recorded.action !== verdict.action)) {
    ledger.setItem(
      id,
      {
        state:
          verdict.action === "reuse"
            ? "verified"
            : verdict.action === "update"
              ? "planned"
              : "planned",
        stage: input.stage || "toolchain",
        kind: "tool",
        version: have ? have.text : "",
        reason:
          verdict.action === "reuse" ? "" : `${verdict.action} to the newest ${newest || "stable"}`,
        action: verdict.action,
        newest,
        ...(checkedAt ? { checkedAt } : {}),
        runId: input.runId || "",
      },
      { ...opts, now },
    );
    if (have && input.path) {
      ledger.recordInventory(
        id,
        { kind: "tool", version: have.text, path: input.path, home: "machine" },
        { ...opts, now },
      );
    }
  }
  return result;
}

/** After an install or update: the version that now answers and where, recorded as verified. True when written. */
function confirm(item, input = {}, deps = {}) {
  const spec = ITEMS[item];
  const have = parseVersion(input.installed);
  if (!spec || !have) return false;
  const ledger = deps.ledger || loadLedger();
  const opts = { root: input.root, ...(input.pc !== undefined ? { pc: input.pc } : {}) };
  const ok = ledger.setItem(
    ledgerIdOf(item),
    { state: "verified", stage: input.stage || "toolchain", kind: "tool", version: have.text },
    { ...opts, now: input.now },
  );
  if (input.path) {
    ledger.recordInventory(
      ledgerIdOf(item),
      { kind: "tool", version: have.text, path: input.path, home: "machine" },
      { ...opts, now: input.now },
    );
  }
  return ok;
}

module.exports = {
  ITEMS,
  POLICY_VALUES,
  upgradePolicyOf,
  CACHE_MS,
  parseVersion,
  compareVersions,
  decide,
  resolveNewest,
  check,
  confirm,
  ledgerIdOf,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const command = args[0];
  const get = (name) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : "";
  };
  const item = get("item").toLowerCase();
  // The JSON answer is read from this command's output: the GitHub limit line is left for a flow that shows it.
  vendorSources().setGithubLimitAnnouncer(() => false);
  const input = {
    installed: get("installed"),
    path: get("path"),
    floor: get("floor"),
    line: get("line"),
    range: get("range"),
    series: get("series"),
    root: get("root") ? path.resolve(get("root")) : undefined,
    runId: get("run-id") || process.env.FRIDAY_RUN_ID || process.env.FRIDAY_TOOLCHAIN_RUN || "",
    fresh: args.includes("--fresh"),
  };
  if (command === "decide") {
    check(item, input).then(
      (result) => console.log(JSON.stringify(result)),
      (error) =>
        console.log(
          JSON.stringify({
            item,
            action: "reuse",
            note: String(error && error.message),
            cached: false,
          }),
        ),
    );
  } else if (command === "confirm") {
    console.log(JSON.stringify({ item, recorded: confirm(item, input) }));
  } else {
    console.log(
      "usage: toolchain-newest.cjs decide|confirm --item <node|npm|git|powershell|python|ffmpeg|tesseract|vcredist|winget|electron> --installed <text>",
    );
  }
}
