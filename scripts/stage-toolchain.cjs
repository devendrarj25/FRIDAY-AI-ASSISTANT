/**
 * Pack-time staging for the bundled toolchain tier.
 * Downloads each pinned archive (primary URL, then pinned mirrors, with a
 * progress bar, resume and retries), checks SHA-256 and size, and writes it
 * under resources/toolchain or resources/speech. Binaries are not committed.
 */
const crypto = require("crypto");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const fs = require("fs");
const path = require("path");

const layout = require("./electron-module.cjs").load("runtime-layout.cjs");
const wheelhouse = require("./wheelhouse.cjs");

function packBytes(pack) {
  return Number(pack?.bytes || 0);
}

function stagePlan(manifest) {
  const packs = (manifest?.packs || []).filter((pack) => pack.tier === "bundled");
  const budget = Number(manifest?.budgetBytes || 0);
  const sum = packs.reduce((total, pack) => total + packBytes(pack), 0);
  const errors = [];
  if (budget && sum > budget) errors.push(`bundled tier ${sum} exceeds budget ${budget}`);
  for (const pack of packs) {
    const license = String(pack.license || "");
    if (/GPL|LGPL/i.test(license)) {
      errors.push(`${pack.id} is copyleft and stays on demand`);
    }
    if (!pack.sha256) errors.push(`${pack.id} has no sha256`);
    if (!packBytes(pack)) errors.push(`${pack.id} has no size`);
  }
  return {
    packs: packs.map((pack) => ({
      id: pack.id,
      url: pack.url,
      urls: sourceUrls(pack),
      sha256: String(pack.sha256 || ""),
      bytes: packBytes(pack),
      dest: layout.destFor(pack.id),
    })),
    sum,
    budget,
    errors,
  };
}

/**
 * Primary URL first, then the pinned mirrors. A mirror is only a different road
 * to the same bytes: every candidate is checked against the pinned SHA-256 and
 * size, so a wrong or tampered mirror fails and the next source is tried.
 * hf-mirror.com stays opt-in (FRIDAY_HF_MIRROR=1), as in the app downloader.
 */
function sourceUrls(pack, env = process.env) {
  const urls = [pack.url, ...(Array.isArray(pack.mirrors) ? pack.mirrors : [])].filter(Boolean);
  return urls.filter((url, index) => {
    let host = "";
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return false;
      host = parsed.hostname.toLowerCase();
    } catch {
      return false;
    }
    if (host === "hf-mirror.com") return String(env.FRIDAY_HF_MIRROR || "") === "1";
    return urls.indexOf(url) === index;
  });
}

/**
 * One row through the download board's renderRow (scripts/download-board.cjs), the one format every download uses. A
 * console redraws it (`\r`, coloured on a colour console); a log gets the plain row, a running one only at each ten
 * percent unless the caller keeps its own step count (`everyStep`). "" when there is nothing to print.
 */
function stageRow(row, tty, everyStep = false) {
  const percent = Math.max(0, Math.min(100, Math.round(row.percent || 0)));
  const line = require("./download-board.cjs").renderRow({ ...row, percent }, 14);
  // \x1b[K clears what a longer earlier line left behind on the same row. A real console gets the solid coloured
  // bar and coloured sizes; a log file keeps the plain `[####----]` text.
  if (tty) {
    const { paint } = require("./download-board.cjs");
    const { colorWanted } = require("./live-console.cjs");
    return `\r${colorWanted(process.stdout) ? paint(line, percent >= 100 ? "done" : "running") : line}\x1b[K`;
  }
  // A fast download can jump past an exact multiple of ten; the caller that keeps its own step count asks for every line.
  return everyStep || row.state !== "running" || percent % 10 === 0 ? line : "";
}

/** One progress line for a pack download; a TTY redraws it, a log prints every 10 percent. */
function progressLine(id, event, tty, everyStep = false) {
  if (!event || event.progress == null) return "";
  // The downloader's last event (the SHA-256 passed): the finished row, with the size, the time and the speed.
  if (event.verified === true) {
    return stageRow(
      {
        id,
        state: "done",
        bytesTotal: event.bytes,
        seconds: event.seconds,
        speed: event.speed,
        sha: true,
      },
      tty,
      true,
    );
  }
  return stageRow(
    {
      id,
      state: "running",
      percent: event.progress,
      bytesDone: event.bytesDone,
      bytesTotal: event.bytesTotal,
      speed: Number(event.speedMbps) || 0,
      eta: Number(event.etaSeconds) || 0,
      connections: event.connections,
    },
    tty,
    everyStep,
  );
}

/**
 * What setup, Doctor and the build print while the packs for the EXE are staged: ONE row for each pack
 * (python-embed, get-pip, node-win, ...), then ONE live row for all the Python wheels (`python wheels  37/74
 * 212 MB/388 MB  5.2 MB/s`) and ONE closing row for them (count, size, elapsed time, speed, `sha256 ok`), never a bar
 * per wheel. `download(pack)` is the `onEvent` of one fetch; `progress(event)` hears stageBundledPacks (`cached`) and
 * stageWheelhouse (`plan`, `wheel`, `done`); `say(line)` prints a message without breaking a live row.
 */
function createStageReporter({ stream = process.stdout, env = process.env, now = Date.now } = {}) {
  const board = require("./download-board.cjs");
  const { rollingSpeed } = require("./live-console.cjs");
  const tty = Boolean(stream && stream.isTTY);
  let open = false;
  const live = (line) => {
    if (!line) return;
    stream.write(tty ? line : `${line}\n`);
    open = tty;
  };
  const settle = (row) => {
    if (open) stream.write("\r\x1b[K");
    open = false;
    board.reportDownloadDone(row, { stream, env, idWidth: 14 });
  };
  const wheels = {
    total: 0,
    count: 0,
    n: 0,
    done: 0,
    current: 0,
    fetched: 0,
    samples: [],
    drawn: 0,
  };
  let lastBucket = -1;
  const drawWheels = (force = false) => {
    const at = now();
    const bytes = Math.min(wheels.total, wheels.done + wheels.current);
    const percent = wheels.total > 0 ? (100 * bytes) / wheels.total : 0;
    if (tty && !force && at - wheels.drawn < 200) return;
    if (!tty && Math.floor(percent / 10) === lastBucket) return;
    wheels.drawn = at;
    lastBucket = Math.floor(percent / 10);
    wheels.samples.push({ at, bytes: wheels.fetched + wheels.current });
    while (wheels.samples.length > 40) wheels.samples.shift();
    const speed = rollingSpeed(wheels.samples, at) / 1024 ** 2;
    live(
      stageRow(
        {
          id: "python wheels",
          state: "running",
          percent,
          items: `${wheels.n}/${wheels.count}`,
          bytesDone: bytes,
          bytesTotal: wheels.total,
          speed,
          eta: speed > 0 ? (wheels.total - bytes) / 1024 ** 2 / speed : 0,
        },
        tty,
        true,
      ),
    );
  };
  return {
    download(pack) {
      const id = pack?.id || "pack";
      if (pack?.kind === "wheel") {
        return (event) => {
          wheels.current = Math.max(0, Number(event?.bytesDone) || 0);
          if (event?.verified !== true) drawWheels();
        };
      }
      let lastLine = "";
      return (event) => {
        if (event?.verified === true)
          return settle({
            id,
            state: "done",
            bytesTotal: event.bytes,
            seconds: event.seconds,
            speed: event.speed,
            sha: true,
          });
        const line = progressLine(id, event, tty);
        if (line && line !== lastLine) {
          lastLine = line;
          live(line);
        }
      };
    },
    progress(event) {
      if (event.kind === "cached") {
        settle({ id: event.id, state: "done", present: true, bytesTotal: event.bytes, sha: true });
      } else if (event.kind === "plan") {
        Object.assign(wheels, { total: event.bytes, count: event.count });
      } else if (event.kind === "wheel") {
        wheels.n = event.index;
        wheels.done += event.bytes;
        if (!event.cached) wheels.fetched += event.bytes;
        wheels.current = 0;
        drawWheels(event.index === event.count);
      } else if (event.kind === "done") {
        const fresh = event.downloaded > 0;
        settle({
          id: "python wheels",
          state: "done",
          present: !fresh,
          items: `${event.count} wheels`,
          bytesTotal: event.bytes,
          seconds: event.seconds,
          speed: fresh ? board.averageSpeed(event.downloadedBytes, event.seconds) : 0,
          note:
            fresh && event.downloaded < event.count
              ? `${event.count - event.downloaded} from cache`
              : "",
          sha: true,
        });
      }
    },
    say(line) {
      if (open) stream.write("\r\x1b[K");
      open = false;
      stream.write(`${line}\n`);
    },
    /** Leave the console on a fresh line when a live row is still showing (a step that ended half way). */
    end() {
      if (open) stream.write("\n");
      open = false;
    },
  };
}

function sha256(body) {
  return crypto.createHash("sha256").update(body).digest("hex");
}

async function stageBundledPacks({
  manifest,
  cacheDir,
  stageDir,
  fetchImpl,
  offline = false,
  log = () => {},
  progress = null,
}) {
  const plan = stagePlan(manifest);
  if (plan.errors.length) {
    const error = new Error(plan.errors.join("; "));
    error.errors = plan.errors;
    throw error;
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const staged = [];
  for (const pack of plan.packs) {
    const cacheFile = path.join(cacheDir, `${pack.sha256}.bin`);
    let body = null;
    let cached = false;
    if (fs.existsSync(cacheFile)) {
      body = fs.readFileSync(cacheFile);
      // A pack cut short by a crash or a full disk, or damaged since, is a cache miss: it is deleted and fetched
      // again instead of failing every build until someone clears .cache by hand.
      if (body.length !== pack.bytes || sha256(body) !== pack.sha256) {
        log(`[friday] ${pack.id}: the cached copy is incomplete or damaged; fetching it again`);
        fs.rmSync(cacheFile, { force: true });
        body = null;
      } else cached = true;
    }
    if (!body) {
      if (offline) {
        const error = new Error(`offline build: ${pack.id} is not in the staging cache`);
        error.errors = ["offline"];
        throw error;
      }
      const failures = [];
      for (const url of pack.urls) {
        try {
          const res = await fetchImpl(url, { pack, log });
          const got = Buffer.isBuffer(res) ? res : Buffer.from(res?.body || []);
          if (got.length !== pack.bytes || sha256(got) !== pack.sha256) {
            failures.push(`${new URL(url).hostname}: failed SHA-256 or size check`);
            continue;
          }
          body = got;
          break;
        } catch (err) {
          failures.push(`${new URL(url).hostname}: ${String((err && err.message) || err)}`);
          log(`[friday] ${pack.id}: ${failures[failures.length - 1]}; trying the next source`);
        }
      }
      if (!body) {
        const checked = failures.some((line) => line.includes("SHA-256"));
        const error = new Error(
          checked
            ? `${pack.id} failed SHA-256 or size check (${failures.join("; ")})`
            : `${pack.id} could not be downloaded (${failures.join("; ")})`,
        );
        error.errors = [checked ? "sha256" : "download"];
        throw error;
      }
    }
    if (body.length !== pack.bytes || sha256(body) !== pack.sha256) {
      const error = new Error(`${pack.id} failed SHA-256 or size check`);
      error.errors = ["sha256"];
      throw error;
    }
    if (!fs.existsSync(cacheFile)) {
      // Written beside the final name and renamed, so a stop half way never leaves a pack that looks complete.
      const partFile = `${cacheFile}.part`;
      fs.writeFileSync(partFile, body);
      fs.renameSync(partFile, cacheFile);
    }
    const destDir = path.join(stageDir, pack.dest, pack.id);
    fs.mkdirSync(destDir, { recursive: true });
    const destFile = path.join(destDir, "pack.bin");
    fs.writeFileSync(destFile, body);
    staged.push({ id: pack.id, file: destFile, bytes: body.length, dest: pack.dest });
    if (cached) progress?.({ kind: "cached", id: pack.id, bytes: body.length });
  }
  return { staged, sum: plan.sum, budget: plan.budget };
}

/**
 * Deletes every pack folder under resources/toolchain and resources/speech that the bundled plan does not name (and
 * the wheelhouse folder when it is off), so a leftover from an older staging, an id that left the bundled tier or a
 * model the owner dropped in by hand never reaches the EXE. Only folders go: tracked files such as
 * LICENSE-NOTICES.txt stay. Returns the removed paths, relative to the staging folder.
 */
function pruneStaged({ stageDir, packs, keepWheelhouse = false }) {
  const keep = new Set(packs.map((pack) => `${pack.dest}/${pack.id}`));
  if (keepWheelhouse) keep.add(wheelhouse.DEST);
  const removed = [];
  for (const dest of ["toolchain", "speech"]) {
    const base = path.join(stageDir, dest);
    let entries = [];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || keep.has(`${dest}/${entry.name}`)) continue;
      fs.rmSync(path.join(base, entry.name), { recursive: true, force: true });
      removed.push(`${dest}/${entry.name}`);
    }
  }
  return removed;
}

/**
 * The packs, then the offline Python wheelhouse (scripts/wheelhouse.cjs): every wheel of config/wheelhouse.lock.json
 * checked against its SHA-256 and packed into resources/toolchain/wheelhouse/pack.bin, inside the budget the
 * manifest gives it. FRIDAY_WHEELHOUSE=0 leaves it out (Setup then installs Python packages from the network, as
 * before) and removes a wheelhouse an earlier build staged, so it never ships stale.
 */
async function stageAll({
  manifest,
  lock,
  requirementsText,
  cacheDir,
  wheelCacheDir,
  stageDir,
  fetchImpl,
  offline = false,
  log = () => {},
  env = process.env,
  progress = null,
}) {
  const packs = await stageBundledPacks({
    manifest,
    cacheDir,
    stageDir,
    fetchImpl,
    offline,
    log,
    progress,
  });
  const plan = stagePlan(manifest).packs;
  const report = (removed) => {
    for (const folder of removed)
      log(`[friday] ${folder}: not in the bundled plan; removed from the staging folder`);
  };
  if (String(env.FRIDAY_WHEELHOUSE || "") === "0" || !manifest?.wheelhouse) {
    wheelhouse.removeStaged(stageDir);
    report(pruneStaged({ stageDir, packs: plan }));
    return { ...packs, wheelhouse: null };
  }
  const staged = await wheelhouse.stageWheelhouse({
    lock,
    requirementsText,
    budgetBytes: Number(manifest.wheelhouse.budgetBytes || 0),
    cacheDir: wheelCacheDir,
    stageDir,
    fetchImpl,
    offline,
    log,
    progress,
  });
  report(pruneStaged({ stageDir, packs: plan, keepWheelhouse: true }));
  return { ...packs, wheelhouse: staged };
}

/**
 * What the packs stage did, for the verified stamp and the closing table of `npm run setup`: a pack or a wheel that was
 * fetched is installed, one already in the cache is kept. `packs` is how many packs were staged, `cachedPacks` how many of
 * them came from the cache, `wheels` the `{ count, downloaded }` of the wheelhouse (absent when it is switched off). Pure.
 */
function stampCounts({ packs = 0, cachedPacks = 0, wheels = null } = {}) {
  const wheelCount = wheels ? Number(wheels.count) || 0 : 0;
  const wheelsFetched = wheels ? Math.min(wheelCount, Number(wheels.downloaded) || 0) : 0;
  const packsKept = Math.min(Number(packs) || 0, Number(cachedPacks) || 0);
  return {
    installed: (Number(packs) || 0) - packsKept + wheelsFetched,
    kept: packsKept + (wheelCount - wheelsFetched),
    skipped: 0,
  };
}

/**
 * Leaves the `exe-packs` stamp (scripts/verified-stamp.cjs) once every pack and wheel is staged, with the counts above,
 * so setup's result table and a later setup, Doctor or build print one line instead of this work. `tally` is what
 * `createTally` counted. A switched-off staging records nothing. Returns true when the stamp was written; never throws.
 */
function recordStamp(result, tally = {}, { root, env = process.env } = {}) {
  try {
    if (!result || result.skipped) return false;
    const wheels = result.wheelhouse
      ? tally.wheels || { count: result.wheelhouse.wheels, downloaded: 0 }
      : null;
    const counts = stampCounts({
      packs: Array.isArray(result.staged) ? result.staged.length : 0,
      cachedPacks: tally.cachedPacks || 0,
      wheels,
    });
    const stamps = require("./verified-stamp.cjs");
    // The run tally holds the same real counts (setup-windows.ps1 reads them for its result row, instead of a fixed 1 0 0).
    stamps.tally("exe-packs", counts, { ...(root ? { root } : {}) });
    return stamps.record("exe-packs", {
      ...(root ? { root } : {}),
      by: String((env && env.FRIDAY_SUMMARY_OWNER) || "setup"),
      counts,
    });
  } catch {
    return false;
  }
}

/**
 * Drops the `exe-packs` stamp: a staging that failed (or stopped half way) must not leave an older clean stamp standing,
 * because setup would then skip the stage as "fresh". Returns true when a stamp was removed; never throws.
 */
function clearStamp({ root } = {}) {
  try {
    return require("./verified-stamp.cjs").clear("exe-packs", { ...(root ? { root } : {}) });
  } catch {
    return false;
  }
}

/**
 * Whether every bundled pack of the manifest sits in the cache whole (`<sha256>.bin` of the pinned size). The stamp alone
 * is not enough for setup to skip the stage: a pack deleted or cut short since means the stage runs again. `missing` lists
 * the pack ids that are absent or short.
 */
function cacheComplete({ manifest, cacheDir }) {
  const missing = [];
  for (const pack of stagePlan(manifest).packs) {
    let size = -1;
    try {
      size = fs.statSync(path.join(cacheDir, `${pack.sha256}.bin`)).size;
    } catch {
      size = -1;
    }
    if (size !== pack.bytes) missing.push(pack.id);
  }
  return { ok: missing.length === 0, missing };
}

/** Counts the progress events of a staging run (cached packs, the wheel summary) for `recordStamp`. */
function createTally(next = null) {
  const tally = {
    cachedPacks: 0,
    wheels: null,
    progress(event) {
      if (event && event.kind === "cached") tally.cachedPacks += 1;
      else if (event && event.kind === "done")
        tally.wheels = {
          count: Number(event.count) || 0,
          downloaded: Number(event.downloaded) || 0,
        };
      if (next) next(event);
    },
  };
  return tally;
}

async function beforePack(options = {}) {
  if (process.env.FRIDAY_SKIP_TOOLCHAIN_STAGE === "1") return { skipped: true };
  const offline = options.offline === true || process.env.FRIDAY_OFFLINE === "1";
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../config/toolchain-manifest.json"), "utf8"),
  );
  const { downloadUrl } = require("./electron-module.cjs").load("model-download.cjs");
  const reporter = createStageReporter();
  const tally = createTally(reporter.progress);
  const fetchImpl = async (url, { pack } = {}) => {
    const temp = path.join(__dirname, "../.cache/toolchain", `${pack?.sha256 || "pack"}.download`);
    try {
      await downloadUrl(url, temp, {
        label: pack?.id || "pack",
        sha256: pack?.sha256,
        needBytes: pack?.bytes,
        extraHosts: [url, "https://cdn.npmmirror.com"],
        onEvent: reporter.download(pack),
      });
      return { body: fs.readFileSync(temp) };
    } finally {
      fs.rmSync(temp, { force: true });
    }
  };
  const lock = manifest.wheelhouse ? wheelhouse.readLock() : null;
  try {
    const staged = await stageAll({
      manifest,
      lock,
      requirementsText: lock ? wheelhouse.readRequirements(lock) : null,
      cacheDir: path.join(__dirname, "../.cache/toolchain"),
      wheelCacheDir: path.join(__dirname, "../.cache/wheelhouse"),
      stageDir: path.join(__dirname, "../resources"),
      fetchImpl,
      offline,
      log: (line) => reporter.say(line),
      progress: tally.progress,
    });
    return { ...staged, tally };
  } finally {
    reporter.end();
  }
}

module.exports = beforePack;
module.exports.stagePlan = stagePlan;
module.exports.stageBundledPacks = stageBundledPacks;
module.exports.stageAll = stageAll;
module.exports.pruneStaged = pruneStaged;
module.exports.sha256 = sha256;
module.exports.sourceUrls = sourceUrls;
module.exports.progressLine = progressLine;
module.exports.createStageReporter = createStageReporter;
module.exports.beforePack = beforePack;
module.exports.stampCounts = stampCounts;
module.exports.recordStamp = recordStamp;
module.exports.createTally = createTally;
module.exports.clearStamp = clearStamp;
module.exports.cacheComplete = cacheComplete;

// `node scripts/stage-toolchain.cjs`: fetch the packs that ship inside the EXE now (npm run setup and
// npm run doctor), so the build finds them in .cache/toolchain and downloads nothing.
if (require.main === module && process.argv.includes("--cache-complete")) {
  // Exit code 0 only when every bundled pack is whole in .cache/toolchain (setup's "fresh" check; it downloads nothing).
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../config/toolchain-manifest.json"), "utf8"),
  );
  process.exitCode = cacheComplete({
    manifest,
    cacheDir: path.join(__dirname, "../.cache/toolchain"),
  }).ok
    ? 0
    : 1;
} else if (require.main === module) {
  beforePack().then(
    (result) => {
      if (!result || result.skipped) {
        console.log("[friday] ok       packs for the EXE: staging is switched off");
        return;
      }
      recordStamp(result, result.tally);
      const wheels = result.wheelhouse;
      const mib = Math.round((result.sum + (wheels ? wheels.bytes : 0)) / 1024 ** 2);
      const what = wheels
        ? `${result.staged.length} packs and ${wheels.wheels} Python wheels`
        : `${result.staged.length} packs`;
      console.log(
        `[friday] ok       ${what} for the EXE are ready (${mib} MB); the build reuses them`,
      );
    },
    (err) => {
      console.error(`[friday] FAIL     packs for the EXE: ${String((err && err.message) || err)}`);
      clearStamp();
      process.exitCode = 1;
    },
  );
}
