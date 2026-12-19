/**
 * The offline Python wheelhouse the Setup EXE carries.
 *
 * config/wheelhouse.lock.json pins the Windows x64 wheels of the kernel and voice packages
 * (kernel/requirements.txt and their dependencies; the optional capabilities file stays online), one set per Python
 * series the runtime repair can meet. At build, scripts/stage-toolchain.cjs calls stageWheelhouse(): every wheel is
 * fetched once into the cache, checked against its pinned SHA-256 and size, and packed with one exact-pin
 * constraints file and one hashed requirements file (name==version --hash=sha256:...) per series into a stored zip at
 * resources/toolchain/wheelhouse/pack.bin. The zip has no timestamps, so the same lock gives the same bytes on every
 * builder. installer/build/repair-runtime.ps1 unpacks it only when something must be installed and runs pip with
 * --no-index --require-hashes first, so from the pack only a wheel with a pinned hash installs. A second pass fills
 * what the pack lacks with --require-hashes too, so it adds only the wheels requirements-<tag>.txt lists.
 * A hash mismatch in either pass ends that repair (recorded as PythonSetupPending) and never falls through to the
 * unhashed network methods; those remain only for a Setup EXE with no usable pack for the series, or after a plain
 * failure such as no network.
 *
 *   node scripts/wheelhouse.cjs check   plan the committed lock against kernel/requirements.txt (no network)
 *   node scripts/wheelhouse.cjs lock    resolve the closure for each series on PyPI and rewrite the lock
 *                                       (needs Python with pip 26 or newer; FRIDAY_PYTHON picks the interpreter)
 *
 * The lock is a GENERATED CACHE of today's PyPI answer: it takes the newest release the requirements floors allow, with no age
 * rule, and records each file's PyPI upload time as information only. Its hashes stay, because pip runs with
 * --require-hashes against the files the lock names. The build tries the PyPI mirrors of config/download-hosts.json
 * (pypiMirrors) after files.pythonhosted.org; each candidate is checked against the pinned SHA-256 and size, so a
 * mirror is only a different road to the same bytes.
 *
 * One download, shared: the venv step (scripts/setup-python.cjs) runs pip with a persistent cache under .cache/pip
 * (pipCacheDir), and a wheel the lock names that pip already fetched there is copied into the staging cache after its
 * size and SHA-256 are checked (findInPipCache), so it is not downloaded a second time. The wheelhouse holds the files of
 * three Python series (cp312, cp313, cp314) pinned by hash in the lock, while the venv holds the newest release for the one
 * series it runs, so some files differ by design and are fetched. What is never fetched twice is a wheel already in
 * .cache/wheelhouse (the cache below): a rerun, Doctor and the build reuse it by SHA-256. A hosted CI build (CI or
 * GITHUB_ACTIONS) uses no pip cache and keeps its own steps.
 *
 * The lock is refreshed by the local build (refreshLockIfStale) when it is older than one day and PyPI can be read; the
 * committed lock is the answer offline and on hosted CI, so a hosted build stays reproducible.
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { formatBytes } = require("./console-table.cjs");
const sharedMirrors = require("./electron-module.cjs").load("pypi-mirrors.cjs");

const ROOT = path.resolve(__dirname, "..");
const LOCK_FILE = path.join(ROOT, "config", "wheelhouse.lock.json");
const DEST = "toolchain/wheelhouse";
const WHEEL_HOST = "files.pythonhosted.org";
const INDEX_URL = "https://pypi.org/simple";
const DEFAULT_TAGS = ["cp312", "cp313", "cp314"];
const HOSTS_FILE = path.join(ROOT, "config", "download-hosts.json");
const DAY_MS = 24 * 60 * 60 * 1000;
// When this checkout last read PyPI for the lock (a full ISO time), kept beside the other machine-local caches (.cache is
// gitignored): the committed lock records only the day, and the day alone cannot say whether an hour or a day has passed.
const CHECKED_FILE = path.join(ROOT, ".cache", "wheelhouse-checked.json");
// pip and the PyPI reads of one refresh are bounded, so a stalled proxy or index never holds setup, Doctor or the build.
const PIP_TIMEOUT_MS = 180_000;
const REFRESH_DEADLINE_MS = 5 * 60_000;
const PYPI_CONCURRENCY = 5;

/** True on a hosted CI run, which keeps its own caches and never refreshes the lock. */
function hostedCi(env = process.env) {
  return Boolean(env.CI || env.GITHUB_ACTIONS);
}

/** The persistent pip cache of this checkout (.cache/pip), or "" on a hosted CI run, where pip keeps its own behaviour. */
function pipCacheDir(env = process.env, root = ROOT) {
  return hostedCi(env) ? "" : path.join(root, ".cache", "pip");
}

/**
 * A file of the pip cache folders whose size is `bytes` and whose SHA-256 is `digest`: a plain wheel (`.whl`) or a
 * cached response body (pip's http cache stores the downloaded file as a `.body` file, or as the file itself in older
 * layouts). Only the size picks the candidates, so a big cache is walked once and read only where a size matches.
 * Returns the bytes, or null.
 */
function findInPipCache(dirs, { bytes, sha256: digest }) {
  const want = Number(bytes);
  const walk = (dir, depth) => {
    let names = [];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of names) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 8) {
          const found = walk(file, depth + 1);
          if (found) return found;
        }
        continue;
      }
      try {
        if (!entry.isFile() || fs.statSync(file).size !== want) continue;
        const body = fs.readFileSync(file);
        if (sha256(body) === digest) return body;
      } catch {
        /* an unreadable cache file is simply not used */
      }
    }
    return null;
  };
  for (const dir of dirs || []) {
    if (!dir) continue;
    const found = walk(dir, 0);
    if (found) return found;
  }
  return null;
}

/** PEP 503 name: lower case, runs of -_. become one dash. */
function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[-_.]+/g, "-");
}

/** name-version(-build)?-python-abi-platform.whl, a plain file name only. */
function parseWheelFilename(filename) {
  const text = String(filename || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._+!-]*\.whl$/.test(text) || text.includes("..")) return null;
  const parts = text.slice(0, -4).split("-");
  if (parts.length !== 5 && parts.length !== 6) return null;
  const [name, version] = parts;
  const [python, abi, platform] = parts.slice(-3);
  return { name: normalizeName(name), version, python, abi, platform };
}

/** True when the wheel installs on CPython <tag> (cp312) for Windows x64. */
function wheelFits(filename, tag) {
  const parsed = parseWheelFilename(filename);
  const want = /^cp(\d)(\d+)$/.exec(String(tag || ""));
  if (!parsed || !want) return false;
  const minor = Number(want[2]);
  const platforms = parsed.platform.split(".");
  if (!platforms.includes("win_amd64") && !platforms.includes("any")) return false;
  const abis = parsed.abi.split(".");
  return parsed.python.split(".").some((py) => {
    if (py === "py3" || py === `py${want[1]}${want[2]}`) return abis.includes("none");
    const cp = /^cp(\d)(\d+)$/.exec(py);
    if (!cp || cp[1] !== want[1]) return false;
    if (abis.includes("abi3")) return Number(cp[2]) <= minor;
    return Number(cp[2]) === minor && (abis.includes(tag) || abis.includes("none"));
  });
}

/** PEP 440 subset: numeric release, then dev < a < b < rc < final < post. */
function versionKey(version) {
  const match = /^(\d+(?:\.\d+)*)(?:[.-]?(dev|a|b|rc|c|post)[.-]?(\d*))?/i.exec(
    String(version || "").trim(),
  );
  if (!match) return { release: [0], rank: 3, n: 0 };
  const ranks = { dev: 0, a: 1, b: 2, rc: 2.5, c: 2.5, post: 4 };
  const label = (match[2] || "").toLowerCase();
  return {
    release: match[1].split(".").map(Number),
    rank: label ? ranks[label] : 3,
    n: Number(match[3] || 0),
  };
}

function compareVersions(a, b) {
  const left = versionKey(a);
  const right = versionKey(b);
  const length = Math.max(left.release.length, right.release.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left.release[i] || 0) - (right.release[i] || 0);
    if (diff) return diff;
  }
  return left.rank - right.rank || left.n - right.n;
}

/** Plain requirement lines (name[extras]specs); comments, options and markers are skipped. */
function parseRequirements(text) {
  const out = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").split(";")[0].trim();
    if (!line || line.startsWith("-")) continue;
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(.*)$/.exec(line);
    if (!match) continue;
    const specs = match[3]
      .split(",")
      .map((part) => /^\s*(===|==|!=|~=|>=|<=|>|<)\s*([^\s]+)\s*$/.exec(part))
      .filter(Boolean)
      .map((m) => ({ op: m[1], version: m[2] }));
    out.push({ name: normalizeName(match[1]), specs, line });
  }
  return out;
}

function satisfies(version, specs) {
  return (specs || []).every(({ op, version: want }) => {
    const cmp = compareVersions(version, want);
    if (op === ">=") return cmp >= 0;
    if (op === ">") return cmp > 0;
    if (op === "<=") return cmp <= 0;
    if (op === "<") return cmp < 0;
    if (op === "!=") return cmp !== 0;
    if (op === "~=") {
      const head = want.split(".").slice(0, -1).join(".");
      return (
        cmp >= 0 &&
        compareVersions(version.split(".").slice(0, head.split(".").length).join("."), head) === 0
      );
    }
    return cmp === 0;
  });
}

/** Every rule the build and the tests apply to a lock. Returns the wheels, the tags, the byte sum and the errors. */
function planWheelhouse(lock, { budgetBytes = 0, requirementsText = null } = {}) {
  const errors = [];
  const wheels = Array.isArray(lock?.wheels) ? lock.wheels : [];
  const tags = Array.isArray(lock?.pythonTags) ? lock.pythonTags.map(String) : [];
  if (lock?.schema !== 1) errors.push("wheelhouse lock schema must be 1");
  if (!wheels.length) errors.push("wheelhouse lock has no wheels");
  if (wheels.length && !tags.length) errors.push("wheelhouse lock names no Python series");
  const seen = new Set();
  const perTag = new Map(tags.map((tag) => [tag, new Map()]));
  let sum = 0;
  for (const wheel of wheels) {
    const label = String(wheel?.filename || wheel?.name || "?");
    const parsed = parseWheelFilename(wheel?.filename);
    if (!parsed) {
      errors.push(`${label}: not a plain wheel file name`);
      continue;
    }
    if (seen.has(wheel.filename)) errors.push(`${label}: listed twice`);
    seen.add(wheel.filename);
    if (normalizeName(wheel.name) !== parsed.name || String(wheel.version) !== parsed.version) {
      errors.push(`${label}: name or version does not match the file name`);
    }
    let url = null;
    try {
      url = new URL(String(wheel.url || ""));
    } catch {
      url = null;
    }
    if (
      !url ||
      url.protocol !== "https:" ||
      url.hostname !== WHEEL_HOST ||
      url.username ||
      url.password ||
      !url.pathname.endsWith(`/${wheel.filename}`)
    ) {
      errors.push(`${label}: url must be https://${WHEEL_HOST}/.../${wheel.filename}`);
    }
    if (!/^[0-9a-f]{64}$/.test(String(wheel.sha256 || "")))
      errors.push(`${label}: no valid sha256`);
    const bytes = Number(wheel.bytes || 0);
    if (!Number.isInteger(bytes) || bytes <= 0) errors.push(`${label}: no size`);
    else sum += bytes;
    if (wheel.uploaded !== undefined) {
      const uploaded = Date.parse(String(wheel.uploaded));
      if (!Number.isFinite(uploaded)) errors.push(`${label}: uploaded is not a time`);
    }
    const wheelTags = Array.isArray(wheel.tags) ? wheel.tags.map(String) : [];
    if (!wheelTags.length) errors.push(`${label}: serves no Python series`);
    for (const tag of wheelTags) {
      if (!perTag.has(tag)) {
        errors.push(`${label}: ${tag} is not one of the lock's Python series`);
        continue;
      }
      if (!wheelFits(wheel.filename, tag))
        errors.push(`${label}: does not fit ${tag} on Windows x64`);
      const byName = perTag.get(tag);
      const before = byName.get(parsed.name);
      if (before && before.version !== parsed.version) {
        errors.push(
          `${parsed.name}: two versions for ${tag} (${before.version}, ${parsed.version})`,
        );
      }
      byName.set(parsed.name, { version: parsed.version, filename: wheel.filename });
    }
  }
  if (requirementsText != null) {
    for (const req of parseRequirements(requirementsText)) {
      for (const tag of tags) {
        const hit = perTag.get(tag).get(req.name);
        if (!hit) errors.push(`${req.line}: no wheel for ${tag}`);
        else if (!satisfies(hit.version, req.specs)) {
          errors.push(`${req.line}: the lock has ${hit.version} for ${tag}`);
        }
      }
    }
  }
  const budget = Number(budgetBytes || 0);
  if (budget && sum > budget) errors.push(`wheelhouse ${sum} bytes exceeds budget ${budget}`);
  return { wheels, tags, sum, budget, errors };
}

/** One exact pin per package for one Python series, sorted; empty when the lock does not carry that series. */
function constraintsFor(lock, tag) {
  const pins = new Map();
  for (const wheel of lock?.wheels || []) {
    if (!(wheel.tags || []).includes(tag)) continue;
    const parsed = parseWheelFilename(wheel.filename);
    if (parsed) pins.set(parsed.name, parsed.version);
  }
  return [...pins.keys()]
    .sort()
    .map((name) => `${name}==${pins.get(name)}\n`)
    .join("");
}

/**
 * One line per package for one Python series, sorted: name==version plus the SHA-256 of every wheel of that
 * version the lock lists for the series. pip --require-hashes installs from this file and from nothing else, so an
 * unpinned or swapped wheel cannot be installed. Empty when the lock does not carry that series.
 */
function requirementsFor(lock, tag) {
  const pins = new Map();
  for (const wheel of lock?.wheels || []) {
    if (!(wheel.tags || []).includes(tag)) continue;
    const parsed = parseWheelFilename(wheel.filename);
    if (!parsed) continue;
    const pin = pins.get(parsed.name) || { version: parsed.version, hashes: new Set() };
    pin.version = parsed.version;
    pin.hashes.add(String(wheel.sha256));
    pins.set(parsed.name, pin);
  }
  return [...pins.keys()]
    .sort()
    .map((name) => {
      const { version, hashes } = pins.get(name);
      return `${name}==${version}${[...hashes]
        .sort()
        .map((digest) => ` --hash=sha256:${digest}`)
        .join("")}\n`;
    })
    .join("");
}

function sha256(body) {
  return crypto.createHash("sha256").update(body).digest("hex");
}

/**
 * A stored (uncompressed) zip: wheels are compressed already. Fixed 1980-01-01 times and sorted entries make the
 * bytes depend on the content only. Writes to <file>.part and renames, so a failed build leaves no pack.
 */
function writeStoredZip(file, entries) {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const part = `${file}.part`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(part, "w");
  const central = [];
  let offset = 0;
  const write = (buf) => {
    fs.writeSync(fd, buf);
    offset += buf.length;
  };
  try {
    if (sorted.length > 0xfffe) throw new Error("too many entries for a zip without ZIP64");
    for (const entry of sorted) {
      const name = Buffer.from(entry.name, "ascii");
      const body = entry.body || fs.readFileSync(entry.file);
      const crc = zlib.crc32(body) >>> 0;
      if (offset + body.length + 30 + name.length > 0xfffffffe)
        throw new Error(`wheelhouse zip above ${formatBytes(0xffffffff)}`);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(10, 4);
      local.writeUInt16LE(0, 6);
      local.writeUInt16LE(0, 8);
      local.writeUInt16LE(0, 10);
      local.writeUInt16LE(0x21, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(body.length, 18);
      local.writeUInt32LE(body.length, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      central.push({ name, crc, size: body.length, offset });
      write(local);
      write(name);
      write(body);
    }
    const start = offset;
    for (const row of central) {
      const head = Buffer.alloc(46);
      head.writeUInt32LE(0x02014b50, 0);
      head.writeUInt16LE(20, 4);
      head.writeUInt16LE(10, 6);
      head.writeUInt16LE(0, 8);
      head.writeUInt16LE(0, 10);
      head.writeUInt16LE(0, 12);
      head.writeUInt16LE(0x21, 14);
      head.writeUInt32LE(row.crc, 16);
      head.writeUInt32LE(row.size, 20);
      head.writeUInt32LE(row.size, 24);
      head.writeUInt16LE(row.name.length, 28);
      head.writeUInt32LE(row.offset, 42);
      write(head);
      write(row.name);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(offset - start, 12);
    end.writeUInt32LE(start, 16);
    write(end);
  } catch (error) {
    fs.closeSync(fd);
    fs.rmSync(part, { force: true });
    throw error;
  }
  fs.closeSync(fd);
  fs.renameSync(part, file);
  return { entries: central.length, bytes: offset };
}

/** The central directory of a zip with no comment: name, size, CRC and local header offset of each entry. */
function readZipIndex(file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const end = Buffer.alloc(22);
    fs.readSync(fd, end, 0, 22, size - 22);
    if (end.readUInt32LE(0) !== 0x06054b50) throw new Error(`${file} is not a zip FRIDAY wrote`);
    const count = end.readUInt16LE(10);
    const dir = Buffer.alloc(end.readUInt32LE(12));
    fs.readSync(fd, dir, 0, dir.length, end.readUInt32LE(16));
    const out = [];
    let at = 0;
    for (let i = 0; i < count; i += 1) {
      if (dir.readUInt32LE(at) !== 0x02014b50)
        throw new Error(`${file} has a broken central directory`);
      const nameLength = dir.readUInt16LE(at + 28);
      const extra = dir.readUInt16LE(at + 30);
      const comment = dir.readUInt16LE(at + 32);
      out.push({
        name: dir.toString("ascii", at + 46, at + 46 + nameLength),
        crc: dir.readUInt32LE(at + 16),
        size: dir.readUInt32LE(at + 24),
        offset: dir.readUInt32LE(at + 42),
      });
      at += 46 + nameLength + extra + comment;
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

/** Re-reads every wheel stored in the zip and checks its size and SHA-256 against the lock. Returns the problems. */
function verifyWheelhouseZip(file, wheels) {
  const problems = [];
  let index;
  try {
    index = new Map(readZipIndex(file).map((row) => [row.name, row]));
  } catch (error) {
    return [String((error && error.message) || error)];
  }
  const fd = fs.openSync(file, "r");
  try {
    for (const wheel of wheels) {
      const row = index.get(wheel.filename);
      if (!row) {
        problems.push(`${wheel.filename}: missing from the wheelhouse`);
        continue;
      }
      const local = Buffer.alloc(30);
      fs.readSync(fd, local, 0, 30, row.offset);
      const dataAt = row.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      const body = Buffer.alloc(row.size);
      fs.readSync(fd, body, 0, row.size, dataAt);
      if (row.size !== Number(wheel.bytes) || sha256(body) !== wheel.sha256) {
        problems.push(`${wheel.filename}: failed SHA-256 or size check inside the wheelhouse`);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return problems;
}

function readLock(file = LOCK_FILE) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** The PyPI mirrors of config/download-hosts.json, in order: [{ id, packages, simple }]. */
function pypiMirrors(file = HOSTS_FILE) {
  let list = [];
  try {
    list = JSON.parse(fs.readFileSync(file, "utf8")).pypiMirrors;
  } catch {
    list = [];
  }
  return sharedMirrors.validMirrors(list);
}

/** The same file on each mirror (shared with the engine installer through electron/pypi-mirrors.cjs). */
function mirrorUrls(url, mirrors = pypiMirrors()) {
  return sharedMirrors.mirrorUrls(url, mirrors);
}

function readRequirements(lock, root = ROOT) {
  return fs.readFileSync(path.join(root, lock?.requirements || "kernel/requirements.txt"), "utf8");
}

/**
 * Fetches (or takes from the cache) every wheel of the lock, checks size and SHA-256, and writes the stored zip
 * to <stageDir>/toolchain/wheelhouse/pack.bin. Any failed check throws before a pack is written.
 *
 * `progress`, when given, hears the whole step as three kinds of event, so the caller shows ONE row for all the
 * wheels (scripts/stage-toolchain.cjs) and not one bar per wheel:
 *   { kind: "plan", count, bytes }                                   once, before the first wheel
 *   { kind: "wheel", index, count, name, bytes, cached }             after each wheel is in hand
 *   { kind: "done", count, bytes, downloaded, downloadedBytes, seconds, fetchSeconds }   after every digest was checked again
 * (`seconds` is the whole step; `fetchSeconds` only the time spent in the fetches, the time of `downloadedBytes`)
 * and `fetchImpl` gets `pack.kind === "wheel"` so a downloader can tell a wheel from a pack.
 */
async function stageWheelhouse({
  lock,
  requirementsText = null,
  budgetBytes = 0,
  cacheDir,
  stageDir,
  fetchImpl,
  offline = false,
  log = () => {},
  mirrors = pypiMirrors(),
  progress = null,
  pipCacheDirs = [],
}) {
  const plan = planWheelhouse(lock, { budgetBytes, requirementsText });
  if (plan.errors.length) {
    const error = new Error(`wheelhouse lock: ${plan.errors.join("; ")}`);
    error.errors = plan.errors;
    throw error;
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const target = path.join(stageDir, ...DEST.split("/"), "pack.bin");
  fs.rmSync(target, { force: true });
  const entries = [];
  const began = Date.now();
  let downloaded = 0;
  let downloadedBytes = 0;
  // The time spent in the fetches alone, so the speed of the closing row is of the bytes fetched, not of cache reads.
  let fetchMs = 0;
  progress?.({ kind: "plan", count: plan.wheels.length, bytes: plan.sum });
  for (const [index, wheel] of plan.wheels.entries()) {
    const cacheFile = path.join(cacheDir, `${wheel.sha256}.whl`);
    let fetched = false;
    const good = (body) =>
      body && body.length === Number(wheel.bytes) && sha256(body) === wheel.sha256;
    let body = fs.existsSync(cacheFile) ? fs.readFileSync(cacheFile) : null;
    if (!good(body)) {
      // A wheel pip already downloaded for the venv: copied after the same size and SHA-256 check, never fetched again.
      const shared = findInPipCache(pipCacheDirs, wheel);
      if (good(shared)) {
        body = shared;
        fs.writeFileSync(cacheFile, body);
      }
    }
    if (!good(body)) {
      if (offline) {
        const error = new Error(`offline build: ${wheel.filename} is not in the staging cache`);
        error.errors = ["offline"];
        throw error;
      }
      const urls = [wheel.url, ...mirrorUrls(wheel.url, mirrors)];
      const pack = {
        id: wheel.name,
        kind: "wheel",
        sha256: wheel.sha256,
        bytes: Number(wheel.bytes),
        mirrors: urls.slice(1),
      };
      const failures = [];
      let wrong = false;
      body = null;
      for (const url of urls) {
        const fetchBegan = Date.now();
        try {
          const res = await fetchImpl(url, { pack, log });
          const got = Buffer.isBuffer(res) ? res : Buffer.from(res?.body || []);
          if (good(got)) {
            body = got;
            break;
          }
          wrong = true;
          failures.push(`${new URL(url).hostname}: failed SHA-256 or size check`);
        } catch (err) {
          failures.push(`${new URL(url).hostname}: ${String((err && err.message) || err)}`);
        } finally {
          fetchMs += Date.now() - fetchBegan;
        }
        log(`[FRIDAY] ${wheel.filename}: ${failures[failures.length - 1]}; trying the next source`);
      }
      if (!body) {
        const error = wrong
          ? new Error(`${wheel.filename} failed SHA-256 or size check (${failures.join("; ")})`)
          : new Error(`${wheel.filename} could not be downloaded (${failures.join("; ")})`);
        error.errors = [wrong ? "sha256" : "download"];
        throw error;
      }
      fs.writeFileSync(cacheFile, body);
      fetched = true;
      downloaded += 1;
      downloadedBytes += body.length;
    }
    entries.push({ name: wheel.filename, file: cacheFile });
    progress?.({
      kind: "wheel",
      index: index + 1,
      count: plan.wheels.length,
      name: wheel.filename,
      bytes: Number(wheel.bytes),
      cached: !fetched,
    });
  }
  for (const tag of plan.tags) {
    entries.push({ name: `constraints-${tag}.txt`, body: Buffer.from(constraintsFor(lock, tag)) });
    entries.push({
      name: `requirements-${tag}.txt`,
      body: Buffer.from(requirementsFor(lock, tag)),
    });
  }
  const index = {
    schema: 1,
    platform: lock.platform,
    pythonTags: plan.tags,
    wheels: plan.wheels.map(({ name, version, filename, sha256: digest, bytes, tags }) => ({
      name,
      version,
      filename,
      sha256: digest,
      bytes,
      tags,
    })),
  };
  entries.push({
    name: "wheelhouse.json",
    body: Buffer.from(`${JSON.stringify(index, null, 2)}\n`),
  });
  writeStoredZip(target, entries);
  const problems = verifyWheelhouseZip(target, plan.wheels);
  if (problems.length) {
    fs.rmSync(target, { force: true });
    const error = new Error(problems.join("; "));
    error.errors = ["sha256"];
    throw error;
  }
  progress?.({
    kind: "done",
    count: plan.wheels.length,
    bytes: plan.sum,
    downloaded,
    downloadedBytes,
    seconds: (Date.now() - began) / 1000,
    fetchSeconds: fetchMs / 1000,
  });
  return { file: target, wheels: plan.wheels.length, bytes: plan.sum, tags: plan.tags };
}

/**
 * The interpreter that reads PyPI for the lock, found the way setup and Doctor find it: an existing FRIDAY_PYTHON
 * (scripts/explicit-python.cjs), then the kernel venv while its file exists, then on Windows the first Python
 * scripts/python-runtime.cjs discovers (py launcher, the per-user install folders, FRIDAY's own copies). Only after
 * that the bare `python3` (elsewhere). On Windows nothing found is "" and never the bare `python`, which ends in
 * spawnSync ENOENT when Python is not on PATH. python-runtime.cjs is required here and not at load: it resolves the
 * venv when loaded, and a context without it falls back.
 */
function resolvePython({
  env = process.env,
  exists = fs.existsSync,
  platform = process.platform,
  venv = () => require("./python-runtime.cjs").resolveVenvPython(),
  discover = () => require("./python-runtime.cjs").discoverPython()?.executable,
} = {}) {
  const attempt = (fn) => {
    try {
      return String(fn() || "");
    } catch {
      return "";
    }
  };
  const named = attempt(() =>
    require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON, { exists }),
  );
  if (named) return named;
  const kernel = attempt(venv);
  if (kernel && attempt(() => exists(kernel))) return kernel;
  if (platform !== "win32") return "python3";
  return attempt(discover);
}

/**
 * What makes the lock a different lock: the Python series, the platform, the index, the requirements file and each wheel's
 * file name, digest, size and series. Never `checked` (the day PyPI was read) or the upload time PyPI lists (information
 * only, and it moves with the file anyway). Two locks with the same identity stage the same bytes. Pure.
 */
function lockIdentity(lock) {
  const wheels = (Array.isArray(lock?.wheels) ? lock.wheels : [])
    .map((w) => [
      String(w?.filename || ""),
      String(w?.sha256 || ""),
      Number(w?.bytes) || 0,
      [...(Array.isArray(w?.tags) ? w.tags : [])].map(String).sort(),
    ])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const tags = [...(Array.isArray(lock?.pythonTags) ? lock.pythonTags : [])].map(String).sort();
  const text = JSON.stringify([
    tags,
    String(lock?.platform || ""),
    String(lock?.index || ""),
    String(lock?.requirements || ""),
    wheels,
  ]);
  return sha256(Buffer.from(text));
}

/** The default record of the last PyPI read for a lock file: .cache/wheelhouse-checked.json for the committed lock, a file beside any other. */
function checkedFileFor(file = LOCK_FILE) {
  return path.resolve(file) === LOCK_FILE
    ? CHECKED_FILE
    : path.join(path.dirname(file), `${path.basename(file)}.checked.json`);
}

/** The record of the last PyPI read ({ at, checked, lock }), or null when there is none or it cannot be read. Never throws. */
function readChecked(file = CHECKED_FILE) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Records that PyPI was read for `lock` at `now` (a full ISO time, with the lock's `checked` day and identity), so the next
 * setup, Doctor or build an hour later does not read it again because the day changed at midnight UTC. Never throws.
 */
function recordChecked(lock, { file = CHECKED_FILE, now = new Date() } = {}) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `${JSON.stringify({ at: now.toISOString(), checked: String(lock?.checked || ""), lock: lockIdentity(lock) }, null, 2)}\n`,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * When PyPI was last read for this lock, in ms: the recorded time when the record names this lock (same `checked` day and
 * same identity), else the END of the lock's `checked` day (a day-only stamp could be from any hour of it, so its last
 * moment is the fair reading; its midnight would call a lock read an hour ago a day old). NaN when nothing is known.
 */
function lastChecked(lock, record) {
  const at = Date.parse(String(record?.at || ""));
  if (
    Number.isFinite(at) &&
    String(record?.checked || "") === String(lock?.checked || "") &&
    (!record?.lock || record.lock === lockIdentity(lock))
  )
    return { at, start: at };
  const end = Date.parse(`${lock?.checked}T23:59:59.999Z`);
  return { at: end, start: Date.parse(`${lock?.checked}T00:00:00Z`) };
}

/**
 * Rewrites the committed lock from PyPI when PyPI was last read for it more than one day ago, so a local build ships today's
 * answer (`node scripts/wheelhouse.cjs lock`). "Last read" is the full time this checkout recorded (recordChecked), or the end
 * of the lock's `checked` day when none is recorded. Never on a hosted CI run, with FRIDAY_OFFLINE=1, with
 * FRIDAY_WHEELHOUSE=0, or with FRIDAY_WHEELHOUSE_REFRESH=0: the committed lock stands. A failure (no network, pip older than
 * 26, no Python, pip or PyPI past their time limits) keeps the committed lock and returns the reason; no interpreter found
 * (resolvePython) skips the read. An answer that names the same wheels leaves the file as it is ("PyPI unchanged").
 * Returns { refreshed, reason, checked }. `resolve` defaults to resolvePython with the default writer only.
 */
async function refreshLockIfStale({
  file = LOCK_FILE,
  env = process.env,
  now = new Date(),
  write = writeLockFromPypi,
  resolve = write === writeLockFromPypi ? resolvePython : null,
  checkedFile = checkedFileFor(file),
  deadlineMs = REFRESH_DEADLINE_MS,
} = {}) {
  const lock = readLock(file);
  const skipped = (reason) => ({ refreshed: false, reason, checked: lock.checked });
  if (hostedCi(env)) return skipped("hosted CI keeps the committed lock");
  if (String(env.FRIDAY_OFFLINE || "") === "1") return skipped("offline");
  if (String(env.FRIDAY_WHEELHOUSE || "") === "0") return skipped("wheelhouse off");
  if (String(env.FRIDAY_WHEELHOUSE_REFRESH || "") === "0") return skipped("refresh off");
  const last = lastChecked(lock, readChecked(checkedFile));
  const at = now.getTime();
  if (Number.isFinite(last.at) && at - last.at < DAY_MS && at >= last.start)
    return skipped("checked within a day");
  const python = resolve ? resolve({ env }) : "";
  if (resolve && !python) return skipped("no Python found to read PyPI with");
  // One deadline for the whole read: the writer stops before it writes when the time is up, and the wait ends here too.
  const deadline = Date.now() + deadlineMs;
  let timer = null;
  try {
    // The timer starts BEFORE the writer is called: its pip reads run synchronously inside that call.
    const outOfTime = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer in ${Math.round(deadlineMs / 1000)}s`)),
        deadlineMs,
      );
      timer.unref?.();
    });
    const fresh = await Promise.race([
      write({ file, now, deadline, ...(python ? { python } : {}) }),
      outOfTime,
    ]);
    let written = fresh;
    try {
      written = readLock(file);
    } catch {
      written = fresh;
    }
    recordChecked(written, { file: checkedFile, now });
    if (fresh && fresh.unchanged === true) return skipped("PyPI unchanged");
    return { refreshed: true, reason: "", checked: fresh.checked };
  } catch (err) {
    return skipped(`could not read PyPI (${String((err && err.message) || err).split("\n")[0]})`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Removes a wheelhouse an earlier build staged, so a build with the wheelhouse switched off never ships it. */
function removeStaged(stageDir) {
  fs.rmSync(path.join(stageDir, ...DEST.split("/")), { recursive: true, force: true });
}

/**
 * Turns one pip --report per Python series and the PyPI JSON of every release into the lock. The digest pip
 * resolved and the digest PyPI lists must agree; the size comes from PyPI.
 */
/** The lock as the repository's formatter writes it: two-space JSON with the short tag lists on one line. */
function formatLock(lock) {
  const text = JSON.stringify(lock, null, 2).replace(
    /\[\n\s+("cp\d+"(?:,\n\s+"cp\d+")*)\n\s+\]/g,
    (_, items) => `[${items.split(/,\n\s+/).join(", ")}]`,
  );
  return `${text}\n`;
}

function buildLock({ reports, pypi, checked, requirements = "kernel/requirements.txt" }) {
  const tags = Object.keys(reports).sort();
  const byFile = new Map();
  for (const tag of tags) {
    for (const item of reports[tag]?.install || []) {
      const url = String(item?.download_info?.url || "");
      const filename = decodeURIComponent(url.split("/").pop() || "");
      const digest = item?.download_info?.archive_info?.hashes?.sha256 || "";
      const name = normalizeName(item?.metadata?.name);
      const version = String(item?.metadata?.version || "");
      const release = pypi[`${name}==${version}`];
      const listed = (release?.urls || []).find((row) => row.filename === filename);
      if (!listed) throw new Error(`${name} ${version}: ${filename} is not listed on PyPI`);
      if (listed.digests?.sha256 !== digest) {
        throw new Error(
          `${name} ${version}: the digest pip resolved differs from PyPI's for ${filename}`,
        );
      }
      // The upload time is recorded when PyPI gives one; it is information, never a gate.
      const uploaded = String(listed.upload_time_iso_8601 || "");
      const hasUploadTime = Number.isFinite(Date.parse(uploaded));
      const row = byFile.get(filename) || {
        name,
        version,
        filename,
        url,
        sha256: digest,
        bytes: Number(listed.size),
        ...(hasUploadTime ? { uploaded } : {}),
        tags: [],
      };
      if (!row.tags.includes(tag)) row.tags.push(tag);
      byFile.set(filename, row);
    }
  }
  const wheels = [...byFile.values()].sort((a, b) =>
    a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0,
  );
  return {
    schema: 1,
    checked,
    platform: "win_amd64",
    index: INDEX_URL,
    requirements,
    pythonTags: tags,
    wheels,
  };
}

/**
 * pip evaluates environment markers for the machine it runs on even with --platform, so a Linux run would pull
 * uvloop and drop colorama. This shim gives pip Windows markers for the target series, then runs it.
 */
const RESOLVE_SHIM = [
  "import sys",
  "import pip._vendor.packaging.markers as markers",
  "PV = sys.argv[1]",
  "_base = markers.default_environment",
  "def _windows():",
  "    env = dict(_base())",
  "    env.update({'os_name': 'nt', 'sys_platform': 'win32', 'platform_system': 'Windows',",
  "                'platform_machine': 'AMD64', 'platform_release': '10', 'implementation_name': 'cpython',",
  "                'platform_python_implementation': 'CPython', 'python_version': PV,",
  "                'python_full_version': PV + '.0'})",
  "    return env",
  "markers.default_environment = _windows",
  "from pip._internal.cli.main import main",
  "sys.exit(main(sys.argv[2:]))",
  "",
].join("\n");

function resolveReport({
  python,
  tag,
  requirementsFile,
  spawn = require("child_process").spawnSync,
  timeoutMs = PIP_TIMEOUT_MS,
}) {
  const version = `${tag.slice(2, 3)}.${tag.slice(3)}`;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-wheel-lock-"));
  try {
    const shim = path.join(work, "resolve.py");
    const report = path.join(work, "report.json");
    fs.writeFileSync(shim, RESOLVE_SHIM);
    const args = [
      "-I",
      shim,
      version,
      "install",
      "--isolated",
      "--disable-pip-version-check",
      // pip's own limits per connection, inside the overall time limit of the spawn below.
      "--timeout",
      "30",
      "--retries",
      "2",
      "--dry-run",
      "--ignore-installed",
      "--quiet",
      "--report",
      report,
      "--only-binary=:all:",
      "--platform",
      "win_amd64",
      "--python-version",
      version,
      "--implementation",
      "cp",
      "--abi",
      tag,
      "--index-url",
      INDEX_URL,
      "-r",
      requirementsFile,
    ];
    const run = spawn(python, args, {
      encoding: "utf8",
      stdio: ["ignore", "inherit", "inherit"],
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
    if (run.error || run.status !== 0) {
      const why =
        run.error?.code === "ETIMEDOUT"
          ? `no answer in ${Math.round(timeoutMs / 1000)}s`
          : run.error?.message || `exit ${run.status}`;
      throw new Error(`pip could not resolve the ${tag} wheels (${why})`);
    }
    return JSON.parse(fs.readFileSync(report, "utf8"));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Runs `work` over `items` with at most `limit` at a time, keeping the order of the answers. */
async function mapLimited(items, limit, work) {
  const out = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await work(items[index], index);
    }
  });
  await Promise.all(lanes);
  return out;
}

/**
 * Reads PyPI for the lock (one pip --report per series, then the release JSONs, a few at a time) and writes it. When the
 * answer names the same wheels as the lock on disk (lockIdentity), the file is left byte for byte as it is and the lock on
 * disk is returned with `unchanged: true`: a day that brought no new upload changes no file and no fingerprint. `deadline`
 * (ms since the epoch) stops the read before it writes anything once the time is up.
 */
async function writeLockFromPypi({
  python = resolvePython() || "python",
  tags = DEFAULT_TAGS,
  requirements = "kernel/requirements.txt",
  file = LOCK_FILE,
  now = new Date(),
  deadline = Infinity,
  spawn = require("child_process").spawnSync,
  concurrency = PYPI_CONCURRENCY,
  fetchJson = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  },
} = {}) {
  const inTime = () => {
    if (Date.now() > deadline) throw new Error("the time for reading PyPI ran out");
  };
  const reports = {};
  for (const tag of tags) {
    inTime();
    reports[tag] = resolveReport({
      python,
      tag,
      requirementsFile: path.join(ROOT, requirements),
      spawn,
    });
  }
  const releases = new Map();
  for (const report of Object.values(reports)) {
    for (const item of report.install || []) {
      const key = `${normalizeName(item.metadata.name)}==${item.metadata.version}`;
      if (!releases.has(key)) releases.set(key, item.metadata);
    }
  }
  const keys = [...releases.keys()];
  const answers = await mapLimited(keys, concurrency, async (key) => {
    inTime();
    const meta = releases.get(key);
    return fetchJson(
      `https://pypi.org/pypi/${encodeURIComponent(meta.name)}/${encodeURIComponent(meta.version)}/json`,
    );
  });
  const pypi = {};
  keys.forEach((key, index) => {
    pypi[key] = answers[index];
  });
  const lock = buildLock({
    reports,
    pypi,
    checked: now.toISOString().slice(0, 10),
    requirements,
  });
  inTime();
  let existing = null;
  try {
    existing = readLock(file);
  } catch {
    existing = null;
  }
  if (existing && lockIdentity(existing) === lockIdentity(lock))
    return { ...existing, unchanged: true };
  fs.writeFileSync(file, formatLock(lock));
  return lock;
}

module.exports = {
  LOCK_FILE,
  DEST,
  WHEEL_HOST,
  pypiMirrors,
  mirrorUrls,
  normalizeName,
  parseWheelFilename,
  wheelFits,
  compareVersions,
  parseRequirements,
  satisfies,
  planWheelhouse,
  constraintsFor,
  requirementsFor,
  writeStoredZip,
  readZipIndex,
  verifyWheelhouseZip,
  readLock,
  readRequirements,
  stageWheelhouse,
  refreshLockIfStale,
  lockIdentity,
  checkedFileFor,
  readChecked,
  recordChecked,
  lastChecked,
  mapLimited,
  resolvePython,
  pipCacheDir,
  findInPipCache,
  removeStaged,
  buildLock,
  formatLock,
  resolveReport,
  writeLockFromPypi,
};

if (require.main === module) {
  const command = process.argv[2] || "check";
  if (command === "lock") {
    const at = new Date();
    writeLockFromPypi({ now: at }).then(
      (lock) => {
        recordChecked(readLock(), { now: at });
        const size = formatBytes(lock.wheels.reduce((sum, w) => sum + w.bytes, 0));
        console.log(
          `[FRIDAY] ok       wheelhouse lock: ${lock.wheels.length} wheels for ${lock.pythonTags.join(", ")} (${size})`,
        );
      },
      (err) => {
        console.error(`[FRIDAY] FAIL     wheelhouse lock: ${String((err && err.message) || err)}`);
        process.exitCode = 1;
      },
    );
  } else {
    const lock = readLock();
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, "config", "toolchain-manifest.json"), "utf8"),
    );
    const plan = planWheelhouse(lock, {
      budgetBytes: manifest?.wheelhouse?.budgetBytes,
      requirementsText: readRequirements(lock),
    });
    if (plan.errors.length) {
      for (const line of plan.errors) console.error(`[FRIDAY] FAIL     wheelhouse: ${line}`);
      process.exitCode = 1;
    } else {
      console.log(
        `[FRIDAY] ok       wheelhouse: ${plan.wheels.length} wheels for ${plan.tags.join(", ")} (${formatBytes(plan.sum)})`,
      );
    }
  }
}
