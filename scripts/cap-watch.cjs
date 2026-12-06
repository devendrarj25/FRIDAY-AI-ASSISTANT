#!/usr/bin/env node
/**
 * Caps that lift themselves.
 *
 *   node scripts/cap-watch.cjs [--json]        npm run caps:check
 *
 * Everything FRIDAY uses follows the newest stable release; the few things it holds back on purpose are listed in
 * config/version-caps.json, each with the proven reason, the official source, the config line that holds it, and a
 * lift condition. This script reads that file and asks the npm registry and PyPI whether each blocker is gone:
 *
 *   KEPT    the blocker is still there (the reason and the registry's answer are printed)
 *   NOTICE  the blocker is gone: the row names the exact config line to change (or the registry was not reachable,
 *           which is only a notice: the cap stays as it is and nothing fails)
 *
 * It always exits 0 and never writes a file: it reports, the owner or a build step changes the line. `--json` prints one
 * object (caps, summary) for Doctor and CI. Output goes through scripts/console-table.cjs (the [FRIDAY] prefix, the
 * state words, tables that fit 80 columns). Registries are read with the built-in fetch, no package of its own.
 *
 * Lift kinds: npm-peer-allows, npm-dist-tag-stable, pypi-newer-than, pypi-requires-python-allows, pypi-wheel-exists,
 * index-lists-wheel (a package index page such as download.pytorch.org/whl/cu126/torchvision/ lists a named wheel),
 * index-wheel-newer-than (a package index page lists a final wheel of that package newer than `version` for `tag` and
 * `platform`), npm-latest-newer-than (the npm `latest` tag is newer than `version` and not deprecated),
 * npm-latest-major-above (the npm `latest` tag is a stable release of a major above `major`),
 * python-fit-allows (scripts/python-fit.cjs, which reads PyPI for every kernel package, would choose that Python series;
 * the held answer names each package that blocks it), and `{ "all": [...] }` (every part must lift). An unknown kind or an unreachable registry is "unknown", never a throw.
 *
 * Pins of this repository itself (a hash, a tag, a date in a config file) end the same way. Their lift kinds read the
 * pinned value from a JSON file of this repository (`file` + dotted `path`, an array is searched by the `name` of its
 * items) and ask the official source whether the pin is stale:
 *   github-tag-newer-than-config   the newest release tag of `repo` (b-tags such as llama.cpp's b12230) is newer than the pinned tag,
 *   config-date-older-than         the pinned `YYYY-MM-DD` is more than `days` days old (a lock compiled, a wheelhouse checked),
 *   python-fit-differs-from-config python-fit would now choose a newer Python series than the one pinned,
 *   node-lts-newer-than-config     nodejs.org lists a newer LTS release (`compare` "version") or LTS major (`compare` "major"),
 * and `{ "any": [...] }` (one part lifting is enough). Series held by a package id or a source URL (winget ids such as
 * PostgreSQL.PostgreSQL.18, Microsoft.WindowsSDK.10.0.28000, aka.ms and Adoptium URLs with one major) end the same way:
 *   winget-series-exists  microsoft/winget-pkgs lists a stable series folder above `series` under `path` (`p/PostgreSQL/PostgreSQL`;
 *                         a dotted series such as 4.0 is read level by level), so a newer package id can be installed,
 *   vendor-series-above   the official feed `feed` names a stable series above `series`: adoptium-lts (api.adoptium.net
 *                         most_recent_lts), dotnet-lts (releases-index.json, an active LTS channel), visual-studio-channel (aka.ms/vs/<N+1>/stable/channel
 *                         is a real channel manifest) or mariadb-stable
 *                         (downloads.mariadb.org, a Stable major release), Lifted means: run the cap's `change` step (a generator script or a
 * recompile), the owner's call, never a build step.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const consoleTable = require("./console-table.cjs");
const { readCapped, DEFAULT_CAP_BYTES } = require("./capped-json.cjs");

const ROOT = path.resolve(__dirname, "..");
const CAPS_FILE = path.join(ROOT, "config", "version-caps.json");
const NODE_INDEX = "https://nodejs.org/dist/index.json";
const NPM = "https://registry.npmjs.org";
const PYPI = "https://pypi.org/pypi";
const TIMEOUT_MS = 20000;

const CAP_KINDS = Object.freeze([
  "npm-peer-allows",
  "npm-dist-tag-stable",
  "pypi-newer-than",
  "pypi-requires-python-allows",
  "pypi-wheel-exists",
  "index-lists-wheel",
  "index-wheel-newer-than",
  "npm-latest-newer-than",
  "npm-latest-major-above",
  "python-fit-allows",
  "github-tag-newer-than-config",
  "config-date-older-than",
  "python-fit-differs-from-config",
  "node-lts-newer-than-config",
  "winget-series-exists",
  "vendor-series-above",
]);

/* ------------------------------------------------------------------ versions and ranges */

/** The numeric parts of a version (`3.15`, `v1.2.3-rc.1` -> [1, 2, 3]); a prerelease label is dropped. */
function parts(version) {
  const core = String(version ?? "")
    .trim()
    .replace(/^[v=]+/, "")
    .split(/[-+]/)[0];
  return core.split(".").map((n) => (/^\d+$/.test(n) ? Number(n) : 0));
}

function compare(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** True for a version with a prerelease label (`3.0.261103-rc`, `1.0.0-beta.2`). */
function isPrerelease(version) {
  return /^v?\d+(\.\d+)*-/.test(String(version ?? "").trim());
}

/** One comparator (`>=4.8.4`, `^7.0.0`, `~=3.4`, `!=3.15`, `==3.*`) against a version. */
function comparator(version, op, wanted) {
  if (/\.\*$/.test(wanted)) {
    const prefix = parts(wanted.replace(/\.\*$/, ""));
    const own = parts(version).slice(0, prefix.length);
    const same = prefix.every((n, i) => own[i] === n);
    return op === "!=" ? !same : same;
  }
  const c = compare(version, wanted);
  const w = parts(wanted);
  switch (op) {
    case ">=":
      return c >= 0;
    case "<=":
      return c <= 0;
    case ">":
      return c > 0;
    case "<":
      return c < 0;
    case "!=":
      return c !== 0;
    case "^": {
      // npm caret: the leftmost non-zero part may not change.
      const at = w.findIndex((n) => n !== 0);
      const keep = at < 0 ? w.length - 1 : at;
      const upper = w.slice(0, keep).concat([(w[keep] ?? 0) + 1]);
      return c >= 0 && compare(version, upper.join(".")) < 0;
    }
    case "~": {
      // npm tilde: patch changes only (minor when only a major is written).
      const upper = w.length >= 2 ? [w[0], w[1] + 1] : [w[0] + 1];
      return c >= 0 && compare(version, upper.join(".")) < 0;
    }
    case "~=": {
      // Python compatible release: drop the last part, bump the one before it.
      const head = w.length > 1 ? w.slice(0, -1) : w;
      const upper = head.slice(0, -1).concat([(head[head.length - 1] ?? 0) + 1]);
      return c >= 0 && compare(version, upper.join(".")) < 0;
    }
    default:
      return c === 0;
  }
}

const TOKEN = /(>=|<=|!=|==|~=|\^|~|>|<|=)?\s*v?(\d[0-9A-Za-z.*+-]*)/g;

/**
 * Whether `version` meets `range`. The range is an npm range (`>=4.8.4 <6.1.0`, `^7 || ^8`) or a Python specifier
 * (`<3.15,>=3.10`, `>=3.9,!=3.15`); an empty range admits everything.
 */
function satisfies(version, range) {
  const text = String(range ?? "").trim();
  if (!text) return true;
  return text.split("||").some((set) => {
    const tokens = [...set.matchAll(TOKEN)];
    if (!tokens.length) return true;
    return tokens.every(([, op, wanted]) =>
      comparator(version, op === "=" ? "==" : op || "==", wanted),
    );
  });
}

/* ------------------------------------------------------------------ wheels */

const asVersion = (cp) => {
  const m = /^cp(\d)(\d+)$/.exec(cp);
  return m ? [Number(m[1]), Number(m[2])] : null;
};
const notAfter = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]);

/**
 * Whether a wheel file installs on CPython `tag` (`cp315`) for `platform` (`win_amd64`): an exact cp tag, a stable-ABI
 * (abi3) wheel built for that Python or an older one, or a pure py3 wheel. Free-threaded builds (`cp315t`) do not count.
 */
function wheelServes(filename, tag, platform) {
  const name = String(filename ?? "");
  if (!name.endsWith(".whl")) return false;
  const bits = name.slice(0, -4).split("-");
  if (bits.length < 5) return false;
  const [pythonTags, abi, plat] = bits.slice(-3);
  if (!plat.split(".").some((p) => p === "any" || p === platform)) return false;
  const target = asVersion(tag);
  if (!target) return false;
  return pythonTags.split(".").some((py) => {
    if (/^cp\d+$/.test(py)) {
      const own = asVersion(py);
      if (!own) return false;
      if (abi === "abi3") return notAfter(own, target);
      return abi === py && own[0] === target[0] && own[1] === target[1];
    }
    if (/^py\d+$/.test(py) && abi === "none") {
      return Number(py.slice(2, 3)) <= target[0];
    }
    return false;
  });
}

/* ------------------------------------------------------------------ lift conditions */

const npmName = (name) => String(name).replace("/", "%2F");
const npmManifest = (getJson, name, tag = "latest") =>
  getJson(`${NPM}/${npmName(name)}/${encodeURIComponent(tag)}`);
const pypiPage = (getJson, name) => getJson(`${PYPI}/${encodeURIComponent(name)}/json`);

/** One value of a JSON file of this repository: `file` relative to the root, `dotted` a path whose array steps match an item's `name`. */
function configValue(file, dotted, root = ROOT) {
  let node = JSON.parse(fs.readFileSync(path.join(root, ...String(file).split("/")), "utf8"));
  for (const step of String(dotted).split(".")) {
    node = Array.isArray(node) ? node.find((item) => item && item.name === step) : node?.[step];
    if (node === undefined || node === null) throw new Error(`${file} has no ${dotted}`);
  }
  return node;
}

/** The newest release tag of a GitHub repository through the source chain (scripts/runners-status.cjs); null when unreadable. */
function defaultReadTag(repo, fetchImpl = globalThis.fetch) {
  return require("./runners-status.cjs").newestTag(repo, { fetchImpl });
}

/** python-fit asked once per registry reader, so several caps that compare against it read PyPI once. */
const fitMemo = new WeakMap();
function pythonFit(getJson) {
  if (!fitMemo.has(getJson))
    fitMemo.set(getJson, require("./python-fit.cjs").fit({ getJson, force: true }));
  return fitMemo.get(getJson);
}

const held = (detail) => ({ state: "held", detail });
const lifted = (detail) => ({ state: "lifted", detail });
const unknown = (detail) => ({ state: "unknown", detail });

/* ------------------------------------------------------------------ series pinned by a package id or a URL */

const WINGET_PKGS_CONTENTS =
  "https://api.github.com/repos/microsoft/winget-pkgs/contents/manifests";

/** The folder names of a `contents` listing of microsoft/winget-pkgs that are plain numbers (a series), as strings. */
function seriesFolders(listing) {
  return (Array.isArray(listing) ? listing : [])
    .filter((entry) => entry && entry.type === "dir" && /^\d+$/.test(String(entry.name)))
    .map((entry) => String(entry.name));
}

/**
 * Whether a series above `series` (`16`, `4.0`, `8.6`, `28000`) exists under `path` of winget-pkgs. Each dotted part is
 * one folder level: a folder with a larger number than the pinned part at that level lifts the cap; an equal one is
 * opened and the next part compared; the answer names the first newer series found.
 */
async function wingetSeriesAbove(getJson, path, series) {
  const want = String(series).split(".");
  let base = String(path).replace(/^\/+|\/+$/g, "");
  const found = [];
  for (let level = 0; level < want.length; level += 1) {
    const names = seriesFolders(await getJson(`${WINGET_PKGS_CONTENTS}/${base}`));
    const above = names.filter((name) => Number(name) > Number(want[level]));
    if (above.length) {
      above.sort((a, b) => Number(b) - Number(a));
      return [...found, above[0]].join(".");
    }
    if (!names.includes(want[level])) return null;
    found.push(want[level]);
    base = `${base}/${want[level]}`;
  }
  return null;
}

const FEEDS_ABOVE = {
  async "adoptium-lts"(series, getJson) {
    const data = await getJson("https://api.adoptium.net/v3/info/available_releases");
    const lts = Number(data?.most_recent_lts);
    if (!Number.isFinite(lts))
      return { read: false, detail: "api.adoptium.net named no most_recent_lts" };
    return lts > Number(series)
      ? { above: String(lts), detail: `Adoptium most_recent_lts is ${lts}` }
      : { detail: `Adoptium most_recent_lts is ${lts}` };
  },
  async "dotnet-lts"(series, getJson) {
    const data = await getJson(
      "https://builds.dotnet.microsoft.com/dotnet/release-metadata/releases-index.json",
    );
    const rows = Array.isArray(data?.["releases-index"]) ? data["releases-index"] : [];
    const live = rows
      .filter((r) => String(r["release-type"]).toLowerCase() === "lts")
      .filter((r) => ["active", "maintenance"].includes(String(r["support-phase"]).toLowerCase()))
      .map((r) => String(r["channel-version"]));
    const above = live
      .filter((v) => compare(v, series) > 0)
      .sort(compare)
      .pop();
    return above
      ? { above, detail: `the active .NET LTS channel ${above} is above ${series}` }
      : {
          detail: `no active .NET LTS channel above ${series} (live: ${live.join(", ") || "none"})`,
        };
  },
  /** aka.ms/vs/<N>/stable/channel is the channel manifest of Visual Studio N; an unknown N lands on a search page with no channel id. */
  async "visual-studio-channel"(series, getJson, getText) {
    const next = Number(series) + 1;
    const body = await getText(`https://aka.ms/vs/${next}/stable/channel`);
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return text.includes(`VisualStudio.${next}.Release`)
      ? {
          above: String(next),
          detail: `aka.ms/vs/${next}/stable/channel is the Visual Studio ${next} channel`,
        }
      : { detail: `aka.ms/vs/${next}/stable/channel is no Visual Studio channel yet` };
  },
  async "mariadb-stable"(series, getJson) {
    const data = await getJson("https://downloads.mariadb.org/rest-api/mariadb/");
    const rows = Array.isArray(data?.major_releases) ? data.major_releases : [];
    const stable = rows
      .filter((r) => String(r.release_status).toLowerCase() === "stable")
      .map((r) => String(r.release_id));
    const above = stable
      .filter((v) => compare(v, series) > 0)
      .sort(compare)
      .pop();
    return above
      ? { above, detail: `MariaDB ${above} is a Stable major release, above ${series}` }
      : { detail: `no Stable MariaDB major release above ${series}` };
  },
};

/** `getText` reads a page as text (a package index); `getJson` reads a registry answer. */
const CHECKS = {
  async "npm-peer-allows"(lift, getJson) {
    const wanted = lift.peer;
    const own = await npmManifest(getJson, lift.package, lift.tag || "latest");
    const against = await npmManifest(
      getJson,
      lift.against?.package || wanted,
      lift.against?.tag || "latest",
    );
    const range = own.peerDependencies?.[wanted];
    const label = `${lift.package} ${own.version}`;
    if (!range) return lifted(`${label} puts no limit on ${wanted}`);
    return satisfies(against.version, range)
      ? lifted(`${label} peers ${wanted} ${range}, which admits ${against.version}`)
      : held(`${label} peers ${wanted} ${range}; the newest ${wanted} is ${against.version}`);
  },

  async "npm-dist-tag-stable"(lift, getJson) {
    const tag = lift.tag || "latest";
    const own = await npmManifest(getJson, lift.package, tag);
    return isPrerelease(own.version)
      ? held(`npm ${tag} of ${lift.package} is ${own.version}, a prerelease`)
      : lifted(`npm ${tag} of ${lift.package} is the stable ${own.version}`);
  },

  async "pypi-newer-than"(lift, getJson) {
    const page = await pypiPage(getJson, lift.package);
    const newest = page.info?.version;
    return compare(newest, lift.version) > 0
      ? lifted(`PyPI has ${lift.package} ${newest}, newer than ${lift.version}`)
      : held(`${lift.package} ${newest} is still the newest on PyPI`);
  },

  async "pypi-requires-python-allows"(lift, getJson) {
    const page = await pypiPage(getJson, lift.package);
    const range = page.info?.requires_python || "";
    const label = `${lift.package} ${page.info?.version}`;
    return satisfies(lift.python, range)
      ? lifted(`${label} accepts Python ${lift.python} (${range || "no limit"})`)
      : held(`${label} requires Python ${range}, not ${lift.python}`);
  },

  async "pypi-wheel-exists"(lift, getJson) {
    const page = await pypiPage(getJson, lift.package);
    const files = (page.urls || []).map((f) => f.filename);
    const label = `${lift.package} ${page.info?.version}`;
    return files.some((file) => wheelServes(file, lift.tag, lift.platform))
      ? lifted(`${label} has a ${lift.tag} ${lift.platform} wheel`)
      : held(`${label} has no ${lift.tag} ${lift.platform} wheel`);
  },

  async "index-lists-wheel"(lift, getJson, getText) {
    const page = await getText(lift.index);
    const text = typeof page === "string" ? page : JSON.stringify(page);
    return text.includes(lift.wheel)
      ? lifted(`${lift.index} lists ${lift.wheel}`)
      : held(`${lift.index} does not list ${lift.wheel}`);
  },

  async "index-wheel-newer-than"(lift, getJson, getText) {
    const page = await getText(lift.index);
    const text = (typeof page === "string" ? page : JSON.stringify(page)).replace(/%2B/gi, "+");
    const stem = String(lift.package).replace(/[-.]+/g, "_");
    const names = [...text.matchAll(new RegExp(`${stem}-[0-9][^"'#<>\\s]*?\\.whl`, "gi"))].map(
      (m) => m[0],
    );
    const newest = names
      .filter((name) => wheelServes(name, lift.tag, lift.platform))
      .map(
        (name) =>
          name
            .slice(stem.length + 1)
            .split("-")[0]
            .split("+")[0],
      )
      .filter((version) => /^\d+(\.\d+)*$/.test(version))
      .sort(compare)
      .pop();
    if (newest && compare(newest, lift.version) > 0)
      return lifted(
        `${lift.index} lists ${lift.package} ${newest} (${lift.tag} ${lift.platform}), newer than ${lift.version}`,
      );
    return held(
      `${lift.index} lists no ${lift.package} newer than ${lift.version} for ${lift.tag}`,
    );
  },

  async "npm-latest-newer-than"(lift, getJson) {
    const own = await npmManifest(getJson, lift.package, "latest");
    if (own.deprecated) return held(`npm latest of ${lift.package} is ${own.version}, deprecated`);
    return !isPrerelease(own.version) && compare(own.version, lift.version) > 0
      ? lifted(`npm latest of ${lift.package} is ${own.version}, newer than ${lift.version}`)
      : held(`npm latest of ${lift.package} is ${own.version}, not newer than ${lift.version}`);
  },

  async "npm-latest-major-above"(lift, getJson) {
    const own = await npmManifest(getJson, lift.package, "latest");
    const major = parts(own.version)[0];
    return !isPrerelease(own.version) && major > Number(lift.major)
      ? lifted(`npm latest of ${lift.package} is the stable ${own.version}, major ${major}`)
      : held(
          `npm latest of ${lift.package} is ${own.version}; no stable major above ${lift.major} yet`,
        );
  },

  /** The newest release tag comes from the one source chain (`readTag`, scripts/runners-status.cjs newestTag), never a raw call. */
  async "github-tag-newer-than-config"(lift, getJson, getText, readTag) {
    const pinned = String(configValue(lift.file, lift.path, lift.root));
    const newest = String((await readTag(lift.repo)) || "");
    if (!newest) return unknown(`${lift.repo} published no readable release tag`);
    const tagValue = (tag) => tag.replace(/^[a-z]+/i, "");
    return compare(tagValue(newest), tagValue(pinned)) > 0
      ? lifted(`${lift.repo} ${newest} is newer than the pinned ${pinned}`)
      : held(`${lift.repo} ${newest} is the newest and ${pinned} is pinned`);
  },

  async "config-date-older-than"(lift) {
    const value = String(configValue(lift.file, lift.path, lift.root));
    const at = Date.parse(`${value}T00:00:00Z`);
    if (!Number.isFinite(at)) return unknown(`${lift.file} ${lift.path} is not a YYYY-MM-DD date`);
    const age = Math.floor(((lift.now ?? Date.now()) - at) / 86_400_000);
    return age > Number(lift.days)
      ? lifted(`${lift.path} is ${value}, ${age} days old (limit ${lift.days})`)
      : held(`${lift.path} is ${value}, ${age} days old (limit ${lift.days})`);
  },

  async "python-fit-differs-from-config"(lift, getJson) {
    const fit = await pythonFit(getJson);
    if (fit.source !== "network") return unknown(fit.notice || "python-fit could not read PyPI");
    const pinned = String(configValue(lift.file, lift.path, lift.root));
    return compare(fit.minor, pinned) > 0
      ? lifted(`python-fit chooses ${fit.minor}, newer than the pinned ${pinned}`)
      : held(`python-fit chooses ${fit.minor} and ${pinned} is pinned`);
  },

  async "node-lts-newer-than-config"(lift, getJson) {
    const list = await getJson(NODE_INDEX);
    const newest = (Array.isArray(list) ? list : []).find((entry) => entry && entry.lts);
    if (!newest) return unknown("nodejs.org lists no LTS release");
    const pinned = String(configValue(lift.file, lift.path, lift.root));
    const newer =
      lift.compare === "major"
        ? parts(newest.version)[0] > parts(pinned)[0]
        : compare(newest.version, pinned) > 0;
    return newer
      ? lifted(
          `Node ${newest.version} (${newest.lts}) is the newest LTS, newer than the pinned ${pinned}`,
        )
      : held(`Node ${newest.version} (${newest.lts}) is the newest LTS and ${pinned} is pinned`);
  },

  async "winget-series-exists"(lift, getJson) {
    const above = await wingetSeriesAbove(getJson, lift.path, lift.series);
    return above
      ? lifted(
          `winget-pkgs lists series ${above} under ${lift.path}, above the held ${lift.series}`,
        )
      : held(`winget-pkgs lists no series above ${lift.series} under ${lift.path}`);
  },

  async "vendor-series-above"(lift, getJson, getText) {
    const feed = FEEDS_ABOVE[lift.feed];
    if (!feed) return unknown(`unknown series feed ${JSON.stringify(lift.feed)}`);
    const got = await feed(lift.series, getJson, getText);
    if (got.read === false) return unknown(got.detail);
    return got.above
      ? lifted(`${got.detail}; the held series is ${lift.series}`)
      : held(`${got.detail}; the held series is ${lift.series}`);
  },

  /** python-fit decides, from the same PyPI answers: no hand list of blockers lives in the cap. */
  async "python-fit-allows"(lift, getJson) {
    const fit = await pythonFit(getJson);
    if (fit.source !== "network") return unknown(fit.notice || "python-fit could not read PyPI");
    const wanted = String(lift.python);
    if (compare(fit.minor, wanted) >= 0)
      return lifted(`python-fit chooses ${wanted}: every kernel package fits it`);
    if (!fit.candidates.includes(wanted))
      return held(
        `${wanted} is not a candidate series of config/toolchain-versions.json (pythonPrefer)`,
      );
    const above = fit.blockers[wanted] || [];
    const why = above.length
      ? above.map((b) => b.why).join("; ")
      : `${fit.minor} fits and is newer`;
    return held(`python-fit chose ${fit.minor} because ${why}`);
  },
};

/** One lift condition (or `{ all: [...] }`, `{ any: [...] }`) -> { state: "lifted" | "held" | "unknown", detail }. Never throws. */
async function evaluateLift(lift, getJson, getText = getJson, readTag = defaultReadTag) {
  try {
    if (lift && Array.isArray(lift.any)) {
      const results = await Promise.all(
        lift.any.map((part) => evaluateLift(part, getJson, getText, readTag)),
      );
      const open = results.filter((r) => r.state === "lifted");
      if (open.length) return lifted(open.map((r) => r.detail).join("; "));
      const unread = results.filter((r) => r.state === "unknown");
      if (unread.length) return unknown(unread.map((r) => r.detail).join("; "));
      return held(results.map((r) => r.detail).join("; "));
    }
    if (lift && Array.isArray(lift.all)) {
      const results = await Promise.all(
        lift.all.map((part) => evaluateLift(part, getJson, getText, readTag)),
      );
      const blocking = results.filter((r) => r.state === "held");
      if (blocking.length) {
        return held(
          `${blocking.length} of ${results.length} blockers remain: ${blocking.map((r) => r.detail).join("; ")}`,
        );
      }
      const open = results.filter((r) => r.state === "unknown");
      if (open.length) return unknown(open.map((r) => r.detail).join("; "));
      return lifted(`all ${results.length} blockers are gone`);
    }
    const check = lift && CHECKS[lift.kind];
    if (!check) return unknown(`unknown lift kind ${JSON.stringify(lift && lift.kind)}`);
    return await check(lift, getJson, getText, readTag);
  } catch (error) {
    return unknown(`registry not reachable (${String((error && error.message) || error)})`);
  }
}

/** Every cap with its state; one registry answer is asked once even when two caps need it. */
async function evaluateCaps(caps, getJson, getText = getJson, readTag = defaultReadTag) {
  const memo = new Map();
  const once = (url) => {
    if (!memo.has(url))
      memo.set(
        url,
        Promise.resolve().then(() => getJson(url)),
      );
    return memo.get(url);
  };
  const onceText = (url) => {
    const key = `text:${url}`;
    if (!memo.has(key))
      memo.set(
        key,
        Promise.resolve().then(() => getText(url)),
      );
    return memo.get(key);
  };
  return Promise.all(
    (caps || []).map(async (cap) =>
      cleanDeep({
        id: cap.id,
        heldBack: cap.heldBack,
        reason: cap.reason,
        change: cap.change,
        source: cap.source,
        ...(await evaluateLift(cap.lift, once, onceText, readTag)),
      }),
    ),
  );
}

/* ------------------------------------------------------------------ report */

/**
 * A string from config/version-caps.json or a registry answer, made safe to print in a CI log. Health Weekly shows this
 * report in a job that can write issues, and the runner reads a line that starts (after its indentation) with `::` as a
 * workflow command and `##[` anywhere as a legacy one. So: control characters and line separators become spaces, a
 * leading `::` or `##[` is dropped, and every other `::` or `##[` is broken up (`: :`, `# #[`), so neither a table row
 * nor a wrapped or cut part of one can start a command. Applied to every string of every result, the table and --json.
 */
function cleanText(value) {
  let text = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .trim();
  for (;;) {
    const next = text.replace(/^(?:::|##\[)+/, "").trimStart();
    if (next === text) break;
    text = next;
  }
  return text.replace(/:(?=:)/g, ": ").replace(/##(?=\[)/g, "# #");
}

/** The same cleaning for every string inside a result (arrays and objects included). */
function cleanDeep(value) {
  if (typeof value === "string") return cleanText(value);
  if (Array.isArray(value)) return value.map(cleanDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanDeep(item)]));
  }
  return value;
}

const STATE_OF = { lifted: "NOTICE", held: "KEPT", unknown: "NOTICE" };

function whyOf(result) {
  if (result.state === "lifted") return `can lift: ${result.detail}. Change: ${result.change}`;
  if (result.state === "held") return `${result.heldBack}. ${result.reason} Now: ${result.detail}`;
  return `not reachable, so the cap stays as it is: ${result.detail}`;
}

function summaryOf(results) {
  const count = (state) => results.filter((r) => r.state === state).length;
  return {
    total: results.length,
    lifted: count("lifted"),
    held: count("held"),
    unknown: count("unknown"),
  };
}

/** The printed report as lines no wider than `width`: the table, then one sentence of totals. */
function reportLines(results, { width = consoleTable.lineWidth(process.env, null) } = {}) {
  const rows = results.map(cleanDeep).map((r) => ({
    state: consoleTable.statusWord(STATE_OF[r.state] || "NOTICE"),
    what: `${r.id}: ${whyOf(r)}`,
  }));
  const table = consoleTable.renderTable(
    rows,
    [
      { key: "state", title: "STATE", cut: "never" },
      { key: "what", title: "CAP AND WHY", wrap: true, flex: 1 },
    ],
    { width: width + 1 },
  );
  const s = summaryOf(results);
  const parts_ = [
    `${consoleTable.countText(s.total, "cap")} listed`,
    `${s.lifted} can lift`,
    `${s.held} kept`,
    `${s.unknown} not checked`,
  ];
  const sentence = consoleTable.say(`caps: ${parts_.join(", ")}.`, { width });
  return [...table.split("\n"), "", ...sentence.split("\n")];
}

/* ------------------------------------------------------------------ command */

function makeGetJson(fetchFn, read = "json") {
  return async (url) => {
    const res = await fetchFn(url, {
      headers: { accept: "application/json" },
      signal:
        typeof AbortSignal !== "undefined" && AbortSignal.timeout
          ? AbortSignal.timeout(TIMEOUT_MS)
          : undefined,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return readCapped(res, DEFAULT_CAP_BYTES, url, { text: read === "text" });
  };
}

/** The command. Always resolves 0: a report is never a failure. */
async function run({
  argv = [],
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  capsFile = CAPS_FILE,
  write = (text) => process.stdout.write(text),
} = {}) {
  const json = argv.includes("--json");
  const width = consoleTable.lineWidth(env, null);
  let caps;
  try {
    caps = JSON.parse(fs.readFileSync(capsFile, "utf8")).caps;
    if (!Array.isArray(caps)) throw new Error("the file has no caps list");
  } catch (error) {
    const why = cleanText((error && error.message) || error);
    if (json)
      write(
        `${JSON.stringify({ schema: 1, caps: [], summary: summaryOf([]), error: why }, null, 2)}\n`,
      );
    else
      write(
        `${consoleTable.say(`NOTICE: cannot read config/version-caps.json (${why}); no cap was checked.`, { width })}\n`,
      );
    return 0;
  }
  const results = await evaluateCaps(
    caps,
    makeGetJson(fetchFn),
    makeGetJson(fetchFn, "text"),
    (repo) => defaultReadTag(repo, fetchFn),
  );
  if (json) {
    write(
      `${JSON.stringify(
        {
          schema: 1,
          checkedAt: new Date().toISOString(),
          caps: results,
          summary: summaryOf(results),
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }
  write(`${reportLines(results, { width }).join("\n")}\n`);
  return 0;
}

module.exports = {
  wingetSeriesAbove,
  CAP_KINDS,
  satisfies,
  wheelServes,
  isPrerelease,
  evaluateLift,
  evaluateCaps,
  configValue,
  reportLines,
  summaryOf,
  cleanText,
  run,
};

if (require.main === module) {
  run({ argv: process.argv.slice(2) }).then(
    () => process.exit(0),
    (error) => {
      process.stdout.write(
        `${consoleTable.say(`NOTICE: caps check stopped (${cleanText((error && error.message) || error)}).`)}\n`,
      );
      process.exit(0);
    },
  );
}
