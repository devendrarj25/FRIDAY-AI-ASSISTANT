/**
 * Isolated runtime helpers for the toolchain manifest.
 * Nothing here changes the system PATH or the registry.
 *
 * config/toolchain-manifest.json says WHICH packs ship and from which tool-sources row; it holds no version, hash,
 * size, address or mirror. The build resolves those from the official source (scripts/stage-toolchain.cjs) and records
 * them in `<root>/cache/toolchain-packs.json` (a copy ships as resources/toolchain/toolchain-packs.json). `readManifest`
 * gives every pack its resolved `version`, `sha256`, `bytes`, `url` and `digestSource` from that record, or `null`
 * when nothing was resolved yet, so a consumer that meets `null` resolves at download time.
 */
const fs = require("fs");
const path = require("path");
const resourcePaths = require("./resource-paths.cjs");

const RECORD_FILE = "toolchain-packs.json";
const RECORD_SCHEMA = 1;
const FIT_FILE = "python-fit.json";
/** The last-resort policy when config/toolchain-versions.json cannot be read (a damaged install): never typed per release. */
const LAST_RESORT = {
  nodeLine: "26",
  pythonMinimum: "3.12.10",
  pythonPrefer: ["3.14", "3.13", "3.12"],
  pythonFallback: "3.14",
};
const PYTHON_PACKS = new Set(["python-embed", "python-standalone"]);
const PYTHON_INDEX = "https://www.python.org/ftp/python/";
const PYTHON_EMBED_URL =
  "https://www.python.org/ftp/python/{version}/python-{version}-embed-amd64.zip";

function readRawManifest() {
  const file = resourcePaths.resolveConfigFile("toolchain-manifest.json");
  if (!file) {
    const error = new Error("toolchain manifest not found");
    error.code = "MANIFEST_MISSING";
    throw error;
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** The data root of this process: the app's FRIDAY folder, else FRIDAY_ROOT, else "" (then no record is read). */
function defaultRoot(env = process.env) {
  try {
    const set = require("./friday-paths.cjs").root();
    if (set) return String(set);
  } catch {
    /* no app paths in this process */
  }
  return env && typeof env.FRIDAY_ROOT === "string" ? env.FRIDAY_ROOT : "";
}

/** `<root>/cache/toolchain-packs.json`, the generated record of what the build resolved and staged. */
function recordFile(root) {
  return root ? path.join(String(root), "cache", RECORD_FILE) : "";
}

function parseRecord(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!data || data.schema !== RECORD_SCHEMA || !data.packs || typeof data.packs !== "object")
      return null;
    return data;
  } catch {
    return null;
  }
}

/** The record under the data root, else the copy the EXE ships next to its packs; null when there is none. */
function readRecord({ root } = {}) {
  const base = root !== undefined ? root : defaultRoot();
  const own = base ? parseRecord(recordFile(base)) : null;
  if (own) return own;
  if (root !== undefined) return null;
  let shipped = null;
  try {
    shipped = resourcePaths.resolveResourceFile(`toolchain/${RECORD_FILE}`);
  } catch {
    shipped = null;
  }
  return shipped ? parseRecord(shipped) : null;
}

/** Every pack with the fields the resolver filled in (`null` when it has not run), the manifest's own fields kept. */
function overlayRecord(manifest, record) {
  const have = (record && record.packs) || {};
  return {
    ...manifest,
    packs: (manifest.packs || []).map((pack) => {
      const got = have[pack.id] || {};
      return {
        ...pack,
        version: got.version ?? null,
        sha256: got.sha256 ?? null,
        bytes: got.bytes ?? null,
        url: got.url ?? null,
        digestSource: got.digestSource ?? null,
      };
    }),
  };
}

function readManifest(opts = {}) {
  const raw = readRawManifest();
  if (opts.record === false) return raw;
  const record = opts.record || readRecord(opts.root !== undefined ? { root: opts.root } : {});
  return overlayRecord(raw, record);
}

function packById(id, opts) {
  return readManifest(opts).packs.find((pack) => pack.id === id) || null;
}

/** `<root>/cache/python-fit.json`, the answer of scripts/python-fit.cjs (the newest series every kernel package fits). */
function fitFile(root) {
  return root ? path.join(String(root), "cache", FIT_FILE) : "";
}

/**
 * The kept answer when it can be trusted, else null: schema 1, a series that is one of `candidates` (so a stale or
 * tampered file can neither empty `pythonPrefer` nor lift it above what the config lists), a date and an inputs key of the
 * shape python-fit writes. scripts/python-fit.cjs and every consumer read the file through this one rule.
 */
function validFit(data, candidates) {
  if (!data || typeof data !== "object" || data.schema !== 1) return null;
  if (typeof data.minor !== "string" || !/^3\.\d+$/.test(data.minor)) return null;
  if (!Array.isArray(candidates) || !candidates.includes(data.minor)) return null;
  if (typeof data.checkedAt !== "string" || !Number.isFinite(Date.parse(data.checkedAt)))
    return null;
  if (typeof data.inputs !== "string" || !/^[0-9a-f]{16}$/.test(data.inputs)) return null;
  return data;
}

/**
 * The kept python-fit answer under the data root ({ minor, checkedAt, ... }), or null when there is none. With
 * `candidates` (see `candidateSeries`) the answer is also validated by `validFit`; without them only its shape is read.
 */
function readFit(root, candidates) {
  try {
    const data = JSON.parse(fs.readFileSync(fitFile(root), "utf8"));
    if (Array.isArray(candidates)) return validFit(data, candidates);
    return data && data.schema === 1 && /^3\.\d+$/.test(String(data.minor)) ? data : null;
  } catch {
    return null;
  }
}

const minorOf = (version) =>
  String(version || "")
    .split(".")
    .slice(0, 2)
    .join(".");

/** -1, 0 or 1 for two series such as `3.9` and `3.14` (numeric, never alphabetic). */
function compareMinor(a, b) {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The candidate series of a config, newest first: `pythonPrefer` entries such as `3.14`, none below `pythonMinimum`. */
function candidateSeries(versions) {
  const given = versions && typeof versions === "object" ? versions : {};
  const floor = minorOf(given.pythonMinimum || LAST_RESORT.pythonMinimum);
  const list = (Array.isArray(given.pythonPrefer) ? given.pythonPrefer : [])
    .map(String)
    .filter((minor) => /^3\.\d+$/.test(minor) && compareMinor(minor, floor) >= 0);
  return [...new Set(list)].sort((a, b) => compareMinor(b, a));
}

/** config/toolchain-versions.json as the policy file; {} when it cannot be read. */
function readVersionsConfig() {
  try {
    const value = resourcePaths.readConfigJson("toolchain-versions.json", {}).value;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/**
 * The Node line and the Python series FRIDAY may take, from config/toolchain-versions.json: `nodeLine`, `pythonPrefer`
 * (the candidate series, newest first) and `pythonFallback`. No series is refused by a list. The series the candidates
 * are cut at is the answer of scripts/python-fit.cjs (every kernel package fits it): `opts.fit` (a series), else the
 * answer kept under `opts.root`, else `pythonFallback`. Returns `pythonPrefer` (the allowed series, newest first, none
 * newer than the answer), `pythonCandidates` (all of them) and `pythonChosen`. With no argument the config file is read.
 */
function versionPolicy(versions, opts = {}) {
  const given = versions && typeof versions === "object" ? versions : readVersionsConfig();
  const found = candidateSeries(given);
  const candidates = found.length ? found : [...LAST_RESORT.pythonPrefer];
  const fallback = String(given.pythonFallback || LAST_RESORT.pythonFallback);
  const kept = opts.root ? readFit(opts.root, candidates) : null;
  const chosen = String(opts.fit || (kept && kept.minor) || fallback);
  return {
    nodeLine: String(given.nodeLine || LAST_RESORT.nodeLine),
    pythonPrefer: candidates.filter((minor) => compareMinor(minor, chosen) <= 0),
    pythonCandidates: candidates,
    pythonChosen: chosen,
    pythonFallback: fallback,
  };
}

/** `3\.(?:14|13|12)`: the allowed series as a regular expression. */
function pythonMinors(policy) {
  const second = policy.pythonPrefer.map((minor) =>
    String(minor.split(".")[1] || "").replace(/\D/g, ""),
  );
  return `3\\.(?:${second.filter(Boolean).join("|")})`;
}

/** get-pip.py at pypa/get-pip 3897b07 (pip 26.3.1): SHA-256, size and git blob id read from the commit address. */
const GET_PIP_KNOWN_GOOD = Object.freeze({
  version: "3897b07008457fda1295d51757966f9190d612b1",
  url: "https://raw.githubusercontent.com/pypa/get-pip/3897b07008457fda1295d51757966f9190d612b1/public/get-pip.py",
  sha256: "5e94c07a6edd97b0253953e677990add4f01a9ae5a56ee3ff00fbfa17156985f",
  size: 2397416,
  gitBlob: "e13c543ae3b1d0730edaa9e35a2ff3c7aba92fe0",
});

/**
 * The spec the pin resolver gets for one pack: its tool-sources row, the asset pattern the manifest names (`file`), and
 * the two policies of config/toolchain-versions.json. Node follows the LTS line; a Python pack only sees the series python-fit
 * allows. Pure.
 */
function specFor(pack, opts = {}) {
  const policy = opts.policy || versionPolicy();
  const rows = opts.toolSources
    ? opts.toolSources.rows || {}
    : require("./vendor-sources.cjs").loadToolSources().rows || {};
  const row = opts.row || rows[pack.sourceRow] || {};
  const download = { ...(row.download || {}) };
  if (pack.file && !download.assetPattern) download.assetPattern = pack.file;
  let sources = Array.isArray(row.sources) ? row.sources.map((source) => ({ ...source })) : [];
  let compare = row.compare;
  let knownGood = null;
  if (pack.id === "node-win") {
    sources = [{ kind: "node-dist", line: policy.nodeLine, lts: true, file: "win-x64-zip" }];
    compare = "semver";
  } else if (pack.id === "get-pip") {
    // The bootstrap script is a file of the pypa/get-pip repository, not a pip wheel (the row's PyPI sources tell the
    // newest pip version only). The commit is the version; the git blob id of the file is checked after the download.
    // The GitHub API answers first (and gives the git blob id); the public pages of the same repository answer when the
    // API is limited, and then count as checked only because the project's own site serves the same bytes.
    sources = [
      { kind: "github-commit", repo: "pypa/get-pip", branch: "main", path: "public/get-pip.py" },
      {
        kind: "github-commit-web",
        repo: "pypa/get-pip",
        branch: "main",
        path: "public/get-pip.py",
        crossCheck: ["https://bootstrap.pypa.io/get-pip.py"],
      },
    ];
    // pypa publishes no checksum for get-pip.py: a commit whose git blob id or two-host agreement cannot be read is
    // replaced by this one, read from its immutable commit address (raw.githubusercontent.com, bootstrap.pypa.io and
    // `git ls-tree` agreed on 2026-12-13), never taken on a first-seen hash.
    knownGood = GET_PIP_KNOWN_GOOD;
  } else if (pack.id === "python-embed") {
    sources = [
      {
        kind: "html-regex",
        url: PYTHON_INDEX,
        pattern: `href="(${pythonMinors(policy)}\\.\\d+)/"`,
        pick: "highest",
      },
    ];
    download.urlTemplate = download.urlTemplate || PYTHON_EMBED_URL;
    compare = "semver";
  } else if (pack.id === "python-standalone") {
    sources = sources.map((source) =>
      source.kind === "html-regex" && typeof source.pattern === "string"
        ? { ...source, pattern: source.pattern.replace("3\\.12", pythonMinors(policy)) }
        : source,
    );
  }
  return {
    ...row,
    id: pack.sourceRow,
    sources,
    download,
    ...(compare ? { compare } : {}),
    ...(knownGood ? { knownGood } : {}),
  };
}

/** Whether a resolved version is one this pack may take: the Node line, and for Python the preferred minors only. */
function checkResolved(pack, resolved, policy = versionPolicy()) {
  const version = String(resolved?.version ?? "");
  if (!version) return { ok: false, reason: "the source named no version" };
  if (pack.id === "node-win") {
    return version.split(".")[0] === String(policy.nodeLine)
      ? { ok: true, reason: "" }
      : { ok: false, reason: `Node ${version} is outside the ${policy.nodeLine} line` };
  }
  if (PYTHON_PACKS.has(pack.id)) {
    const minor = minorOf(version);
    if (!policy.pythonPrefer.includes(minor))
      return {
        ok: false,
        reason:
          (policy.pythonCandidates || []).includes(minor) &&
          compareMinor(minor, policy.pythonChosen) > 0
            ? `Python ${minor} is newer than ${policy.pythonChosen}, the newest series every kernel package fits (python-fit)`
            : `Python ${minor} is not one of ${policy.pythonPrefer.join(", ")}`,
      };
  }
  return { ok: true, reason: "" };
}

function windowsLongPath(file) {
  const resolved = path.resolve(file);
  if (process.platform !== "win32") return resolved;
  if (resolved.startsWith("\\\\?\\")) return resolved;
  if (resolved.length < 240) return resolved;
  return `\\\\?\\${resolved}`;
}

/**
 * The one Python series FRIDAY takes now, as `3.14`: the python-fit answer the policy was cut at (`pythonChosen`, itself
 * the kept answer validated by `validFit`, else `pythonFallback`), and when that is not a candidate the newest candidate
 * below it (the first of `pythonPrefer`). `policy` is a `versionPolicy` result; with none the config and the answer
 * kept under the data root are read. Every typed interpreter series (winget id, choco and scoop names, the embed stem,
 * the managed runtime, the fallback minor) comes from here through `pythonNames`.
 */
function pythonSeries(policy) {
  const given = policy || versionPolicy(undefined, { root: defaultRoot() });
  const prefer = Array.isArray(given.pythonPrefer) ? given.pythonPrefer.map(String) : [];
  const chosen = String(given.pythonChosen || "");
  if (chosen && prefer.includes(chosen)) return chosen;
  return prefer[0] || chosen || LAST_RESORT.pythonFallback;
}

/** The package names of one series such as `3.14` (or a version such as 3.14.2): winget, choco, scoop, embed stem, venv folder. */
function pythonNames(series) {
  const minor = minorOf(series);
  const digits = minor.replace(".", "");
  return {
    series: minor,
    winget: `Python.Python.${minor}`,
    choco: `python${digits}`,
    scoop: `versions/python${digits}`,
    stem: `python${digits}`,
    venv: `py${digits}`,
  };
}

/** The policy file's last-resort values (a damaged install), the same object every consumer falls back to. */
function lastResort() {
  return { ...LAST_RESORT, pythonPrefer: [...LAST_RESORT.pythonPrefer] };
}

/** `python<MN>` of a version such as 3.14.2 (the embeddable zip names its library archive and `_pth` after the minor); the series FRIDAY takes when the version is unreadable. */
function embedStem(version) {
  const match = /^(\d+)\.(\d+)/.exec(String(version || ""));
  return match ? `python${match[1]}${match[2]}` : pythonNames(pythonSeries()).stem;
}

function embedPthText(version, stem = embedStem(version)) {
  return [`${stem}.zip`, ".", "Lib\\site-packages", "import site", ""].join("\n");
}

/** The stem the unpacked embeddable zip itself carries (`python314` of python314.zip or python314._pth), or "" when it carries none. */
function embedStemIn(dir) {
  try {
    const hit = fs.readdirSync(dir).find((name) => /^python\d{2,3}\.(zip|_pth)$/i.test(name));
    return hit ? hit.replace(/\..*$/, "").toLowerCase() : "";
  } catch {
    return "";
  }
}

/**
 * Writes the `_pth` that enables site-packages. With no version the stem is the one the unpacked zip carries (the minor
 * the build packed, whatever it is), else the series FRIDAY takes now (`embedStem`).
 */
function writeEmbedPth(dir, version) {
  const stem = version ? embedStem(version) : embedStemIn(dir) || embedStem();
  const target = windowsLongPath(path.join(dir, `${stem}._pth`));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, embedPthText(version, stem), "utf8");
  return target;
}

function classifyBootstrapError(text) {
  const raw = String(text || "");
  if (/antivirus|quarantine|smartscreen|blocked by/i.test(raw)) return "antivirus";
  if (/EPERM|EACCES|permission denied|access is denied/i.test(raw)) return "permission";
  if (/ENOSPC|disk full|no space/i.test(raw)) return "disk";
  if (/proxy|407/i.test(raw)) return "proxy";
  if (/ENOTFOUND|ETIMEDOUT|network|getaddrinfo/i.test(raw)) return "network";
  if (/corrupt|hash|checksum|sha256/i.test(raw)) return "corrupt";
  if (/unicode|path too long|ENOENT/i.test(raw)) return "path";
  return "runtime";
}

function findPythonExe(root) {
  const candidates = [
    path.join(root, "FRIDAY_Python", "python.exe"),
    path.join(root, "python-embed", "python.exe"),
    // The folder earlier installs made (their managed venv was always py312); a new venv is `py<series>` (pythonNames).
    path.join(root, "py312", "Scripts", "python.exe"),
  ];
  return candidates.find((file) => fs.existsSync(file)) || null;
}

/**
 * First-run layout under the user runtime folder. Download and extract are
 * injected so a test never touches the network.
 */
function materialisePython(input) {
  const root = input.root;
  const existing = findPythonExe(root);
  if (existing) return { ok: true, exe: existing, step: "ready" };
  if (input.network === false)
    return { ok: false, exe: null, step: "need-network", cause: "network" };
  const pack = packById("python-embed");
  if (!pack) return { ok: false, exe: null, step: "manifest", cause: "corrupt" };
  if (typeof input.download !== "function" || typeof input.extract !== "function") {
    return { ok: false, exe: null, step: "no-fetcher", cause: "runtime" };
  }
  const file = input.download(pack);
  // The pack's own digest is the resolved one (null before the build recorded it); without one, the download must
  // still carry a well-formed SHA-256 and say it was verified by the resolver.
  const expected = pack.sha256 || null;
  const sound = file && /^[a-f0-9]{64}$/.test(String(file.sha256 || ""));
  if (!sound || (expected && file.sha256 !== expected) || (!expected && file.verified !== true)) {
    return { ok: false, exe: null, step: "hash", cause: "corrupt" };
  }
  if (pack.bytes && file.bytes !== pack.bytes) {
    return { ok: false, exe: null, step: "hash", cause: "corrupt" };
  }
  const dest = path.join(root, "python-embed");
  input.extract(file.path, dest);
  writeEmbedPth(dest, pack.version);
  const exe = path.join(dest, "python.exe");
  if (input.exists && !input.exists(exe))
    return { ok: false, exe: null, step: "extract", cause: "corrupt" };
  return { ok: true, exe, step: "extracted" };
}

function installChain(facts) {
  const steps = ["python", "venv", "pip", "packages", "import", "weights", "worker"];
  for (const step of steps) {
    if (facts[step] === false) {
      const cause =
        step === "python"
          ? "no-python"
          : step === "pip"
            ? "no-pip"
            : step === "import"
              ? "import-failed"
              : step === "weights"
                ? "downloading"
                : "model-failed";
      return { ok: false, step, cause, retry: true };
    }
  }
  return { ok: true, step: "ready", cause: "ok", retry: false };
}

function previewBundledStage(manifest) {
  // scripts/stage-toolchain.cjs ships as an extraResource, not inside app.asar.
  // The call stays inside this function and never throws into the main load.
  try {
    const file = resourcePaths.resolveResourceFile("scripts/stage-toolchain.cjs");
    if (!file) {
      return {
        ok: false,
        errors: ["stage-toolchain.cjs is not in this build"],
        step: "stage",
        cause: "missing",
      };
    }
    const stage = require(file);
    if (manifest && manifest.fetchImpl) return stage.stageBundledPacks(manifest);
    return stage.stagePlan(manifest);
  } catch (error) {
    return {
      ok: false,
      errors: [error && error.message ? error.message : String(error)],
      step: "stage",
      cause: "runtime",
    };
  }
}

function planExtraction(pack, dest) {
  const target = dest || "";
  if (!pack || !pack.sha256) return { ok: false, step: "hash", retry: true, dest: target };
  return {
    ok: true,
    step: "extract",
    dest: target,
    longPath: windowsLongPath(target || "."),
    skip: false,
  };
}

function applyPackRefresh(current, incoming, policy) {
  if (!incoming) return { action: "keep", rollback: current?.version || null };
  // A refresh never takes a version the policy forbids (Node off its line, Python 3.15): the staged pack stays.
  if (incoming.id && incoming.version) {
    const check = checkResolved(incoming, incoming, policy);
    if (!check.ok)
      return { action: "keep", rollback: current?.version || null, refused: check.reason };
  }
  if (current && current.version === incoming.version && current.sha256 === incoming.sha256) {
    return { action: "keep", rollback: current.version };
  }
  return {
    action: "stage-new",
    rollback: current?.version || null,
    version: incoming.version || null,
  };
}

function driftRows(installed, opts) {
  const manifest = readManifest(opts);
  const have = installed && typeof installed === "object" ? installed : {};
  // A pack the build has not resolved has no expected version: it cannot have drifted from one.
  return (manifest.packs || []).map((pack) => ({
    id: pack.id,
    drifted: Boolean(have[pack.id]) && Boolean(pack.version) && have[pack.id] !== pack.version,
    expected: pack.version,
    have: have[pack.id] || null,
  }));
}

function resolvePackagedTool(spec) {
  const id = spec?.id;
  const entry = spec?.entry;
  const roots = Array.isArray(spec?.roots) ? spec.roots : [];
  if (!id || !entry) return null;
  const layout = require("./runtime-layout.cjs");
  const runtimeRel = layout.entryRelative(id);
  const relatives = [
    ...(runtimeRel ? [runtimeRel, path.join("runtime", runtimeRel)] : []),
    path.join("resources", "toolchain", id, entry),
    path.join("resources", "speech", id, entry),
    path.join("runtime", id, entry),
    path.join("resources", "app.asar.unpacked", "resources", "toolchain", id, entry),
  ];
  for (const root of roots) {
    for (const rel of relatives) {
      const full = path.join(root, rel);
      if (fs.existsSync(full)) return { id, file: full };
    }
  }
  return null;
}

module.exports = {
  defaultRoot,
  fitFile,
  readFit,
  validFit,
  candidateSeries,
  pythonSeries,
  pythonNames,
  embedStem,
  lastResort,
  readManifest,
  readRawManifest,
  readRecord,
  recordFile,
  overlayRecord,
  versionPolicy,
  specFor,
  checkResolved,
  packById,
  windowsLongPath,
  embedPthText,
  writeEmbedPth,
  classifyBootstrapError,
  findPythonExe,
  materialisePython,
  installChain,
  previewBundledStage,
  planExtraction,
  applyPackRefresh,
  driftRows,
  resolvePackagedTool,
};
