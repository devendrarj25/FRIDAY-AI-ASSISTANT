#!/usr/bin/env node
// FRIDAY - are the pinned local runners (Ollama, llama.cpp, ...) behind the newest official release?
//
// config/local-runners.json pins each downloadable runner to one release with a SHA-256, because setup downloads
// that exact file and checks it. A pin cannot follow "latest" by itself: the file must be downloaded once and its
// hash recorded. This reports how far each pin is behind, so a bump is a decision made on facts, not a surprise.
// It only reads; it changes nothing and an unreachable GitHub is "unknown", never a failure.
//
//   node scripts/runners-status.cjs            -> print the table (exit 0)
//   node scripts/runners-status.cjs --strict   -> exit 1 when any pin is behind
//   node scripts/runners-status.cjs --json     -> machine readable
"use strict";
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();

const path = require("node:path");

/** "b12230" -> [12230], "v0.40.15" -> [0, 40, 15]. Anything else (an rc, a date) has no comparable number. */
function tagNumbers(tag) {
  const match = /^[vb]?(\d+(?:\.\d+)*)$/i.exec(String(tag || "").trim());
  return match ? match[1].split(".").map(Number) : null;
}

/** -1 older, 0 same, 1 newer, null when either tag cannot be compared. */
function compareTags(a, b) {
  const left = tagNumbers(a);
  const right = tagNumbers(b);
  if (!left || !right) return null;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** current, behind, unknown (offline or an uncomparable tag). */
function classify(pinned, newest) {
  if (!newest) return "unknown";
  const order = compareTags(pinned, newest);
  if (order === null) return "unknown";
  return order < 0 ? "behind" : "current";
}

/** A Response-like for the chain from a fetch answer that only offers `json()`. */
function chainResponse(response) {
  if (typeof response?.text === "function") return response;
  return {
    status: Number(response?.status) || (response?.ok ? 200 : 0),
    ok: response?.ok !== false && Boolean(response),
    headers: response?.headers || { get: () => null },
    text: async () => JSON.stringify(await response.json()),
  };
}

/**
 * The newest release tag of a repository, or null. It asks the one source chain (the API, then the public feed, then
 * the last stored answer under FRIDAY_ROOT), so a rate limit or a blocked host does not hide it.
 */
async function newestTag(repo, options = {}) {
  return (await newestRelease(repo, options)).tag;
}

/**
 * The runner versions found on this PC, `{ ollama: "v0.40.19" }`: Ollama through the one detection the app uses
 * (electron/local-library.cjs findInstalledOllama: PATH, then its standard folders, `ollama --version`), at most 3 s per
 * call. Best effort: a missing runner, a slow answer or any error leaves the id out, and never raises a fault. `find`
 * is injectable for tests.
 */
function detectInstalled({ env = process.env, find, timeoutMs = 3000 } = {}) {
  try {
    const library = require("./electron-module.cjs").load("local-library.cjs");
    const finder = find || library.findInstalledOllama;
    const found = finder({
      env,
      version: (file) => {
        const { execFileSync } = require("node:child_process");
        try {
          return library.ollamaClientVersion(
            execFileSync(file, ["--version"], {
              encoding: "utf8",
              timeout: timeoutMs,
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
            }),
          );
        } catch (err) {
          return library.ollamaClientVersion(`${err?.stdout || ""}${err?.stderr || ""}`);
        }
      },
    });
    return found && found.version ? { ollama: `v${found.version}` } : {};
  } catch {
    return {};
  }
}

/** A release is offered as "newer" only once it is this old: a fresh build may still be pulled or fixed. */
const MIN_RELEASE_AGE_DAYS = 7;

/** The newest release as `{ tag, publishedAt }` (both null when unreadable); same source chain as `newestTag`. */
async function newestRelease(
  repo,
  { fetchImpl = fetch, timeoutMs = 8000, store = null, root } = {},
) {
  try {
    const vendor = require("../electron/vendor-sources.cjs");
    const dir = root || process.env.FRIDAY_ROOT;
    const got = await vendor.resolveLatest(
      `release:${repo}`,
      vendor.chainFor({ latest: { kind: "github", ref: repo } }),
      {
        fetchImpl: async (url, init) =>
          chainResponse(
            await fetchImpl(url, {
              ...init,
              headers: { ...init?.headers, "user-agent": "friday-runners-status" },
            }),
          ),
        store: store || (dir ? vendor.storeFor(dir) : null),
        timeoutMs,
      },
    );
    const tag = got.ok && typeof got.tag === "string" && got.tag ? got.tag : null;
    return { tag, publishedAt: tag && got.publishedAt ? String(got.publishedAt) : null };
  } catch {
    return { tag: null, publishedAt: null };
  }
}

/** True when `publishedAt` is at least MIN_RELEASE_AGE_DAYS before `now` (ms). An unreadable date is never old. */
function oldEnough(publishedAt, now) {
  const at = Date.parse(String(publishedAt || ""));
  return Number.isFinite(at) && now - at >= MIN_RELEASE_AGE_DAYS * 86400000;
}

/** The pinned runners that have a release to compare. */
function pinnedRunners(config) {
  return (config?.runners || [])
    .filter((row) => row?.release?.repo && row.release.tag)
    .map((row) => ({
      id: row.id,
      name: row.name,
      repo: row.release.repo,
      pinned: row.release.tag,
      ...(row.release.publishedAt ? { publishedAt: row.release.publishedAt } : {}),
    }));
}

/**
 * One row per pinned runner. `options.now` (ms, injectable) decides whether the newest release is old enough to be
 * offered; `options.installed` maps a runner id to the version found on this PC, when known.
 */
async function report(config, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const rows = [];
  for (const runner of pinnedRunners(config)) {
    const release = await newestRelease(runner.repo, options);
    const state = classify(runner.pinned, release.tag);
    const installed = options.installed?.[runner.id];
    rows.push({
      ...runner,
      newest: release.tag,
      newestAt: release.publishedAt,
      state,
      offer: state === "behind" && oldEnough(release.publishedAt, now),
      ...(installed ? { installed: String(installed) } : {}),
    });
  }
  return rows;
}

function format(rows, checked) {
  const lines = [
    `Pinned local runners (config/local-runners.json, pins checked ${checked || "unknown"})`,
  ];
  for (const row of rows) {
    const note =
      row.state === "behind"
        ? `informational, not a fault: ${row.newest} is newer than the pin setup installs; to move the pin, download it once and record its SHA-256 in config/local-runners.json`
        : row.state === "current"
          ? "the newest release"
          : "newest release could not be read (offline, rate limit or an uncomparable tag)";
    lines.push(
      `  ${row.state.toUpperCase().padEnd(8)} ${row.name.padEnd(12)} pinned ${row.pinned.padEnd(10)} ${note}`,
    );
  }
  return lines.join("\n");
}

/**
 * One informational line for `npm run doctor` (step 10): every runner with its pin, and the newer release when there is
 * one. A pin that is behind is never a fault; the detail rows are `format` (FRIDAY_VERBOSE=1 or this script on its own).
 */
function oneLine(rows) {
  if (!rows.length) return "Pinned local runners: none to compare (informational)";
  const parts = rows.map((row) => {
    const label = `${row.name} ${row.installed ? `${row.installed} installed, pin ${row.pinned}` : row.pinned}`;
    // A release under a week old (or with no readable date, when `offer` is set) is not called newer yet.
    if (row.state === "behind" && row.offer !== false) return `${label} (newer ${row.newest})`;
    if (row.state === "behind") return `${label} (current)`;
    return row.state === "current" ? `${label} (current)` : `${label} (newest not read)`;
  });
  return `Pinned local runners (informational, never a fault): ${parts.join(", ")}`;
}

module.exports = {
  tagNumbers,
  compareTags,
  classify,
  newestTag,
  newestRelease,
  oldEnough,
  MIN_RELEASE_AGE_DAYS,
  pinnedRunners,
  detectInstalled,
  report,
  format,
  oneLine,
};

if (require.main === module) {
  const config = require(path.resolve(__dirname, "..", "config", "local-runners.json"));
  const args = process.argv.slice(2);
  report(config, { installed: detectInstalled() }).then((rows) => {
    if (args.includes("--json")) console.log(JSON.stringify(rows, null, 2));
    else if (args.includes("--line")) console.log(oneLine(rows));
    else console.log(format(rows, config.checked));
    process.exitCode =
      args.includes("--strict") && rows.some((row) => row.state === "behind") ? 1 : 0;
  });
}
