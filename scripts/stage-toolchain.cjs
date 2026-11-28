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

/** One progress line for a pack download; a TTY redraws it, a log prints every 10 percent. */
function progressLine(id, event, tty, everyStep = false) {
  if (!event || event.progress == null) return "";
  const percent = Math.max(0, Math.min(100, Math.round(event.progress)));
  const width = 24;
  const filled = Math.round((percent / 100) * width);
  const bar = `${"#".repeat(filled)}${"-".repeat(width - filled)}`;
  const speed = event.speedMbps ? ` ${event.speedMbps} MB/s` : "";
  const eta = event.etaSeconds ? ` eta ${event.etaSeconds}s` : "";
  // Real sizes and the number of connections, when the downloader reports them.
  const mb = (bytes) => (Number(bytes) / 1024 ** 2).toFixed(Number(bytes) < 10 * 1024 ** 2 ? 1 : 0);
  const size = event.bytesTotal > 0 ? ` ${mb(event.bytesDone)}/${mb(event.bytesTotal)} MB` : "";
  const conns = event.connections > 0 ? ` ${event.connections} conn` : "";
  const line = `[friday] ${id.padEnd(14)} [${bar}] ${String(percent).padStart(3)}%${size}${speed}${eta}${conns}`;
  // \x1b[K clears what a longer earlier line left behind on the same row. A real console gets the solid coloured
  // bar and coloured sizes; a log file keeps the plain `[####----]` text.
  if (tty) {
    const { paint } = require("./download-board.cjs");
    const { colorWanted } = require("./live-console.cjs");
    return `\r${colorWanted(process.stdout) ? paint(line, percent >= 100 ? "done" : "running") : line}\x1b[K`;
  }
  // A fast download can jump past an exact multiple of ten; the caller that keeps its own step count asks for every line.
  return everyStep || percent % 10 === 0 ? line : "";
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
    if (fs.existsSync(cacheFile)) {
      body = fs.readFileSync(cacheFile);
      // A pack cut short by a crash or a full disk, or damaged since, is a cache miss: it is deleted and fetched
      // again instead of failing every build until someone clears .cache by hand.
      if (body.length !== pack.bytes || sha256(body) !== pack.sha256) {
        log(`[friday] ${pack.id}: the cached copy is incomplete or damaged; fetching it again`);
        fs.rmSync(cacheFile, { force: true });
        body = null;
      }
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
}) {
  const packs = await stageBundledPacks({ manifest, cacheDir, stageDir, fetchImpl, offline, log });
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
  });
  report(pruneStaged({ stageDir, packs: plan, keepWheelhouse: true }));
  return { ...packs, wheelhouse: staged };
}

async function beforePack(options = {}) {
  if (process.env.FRIDAY_SKIP_TOOLCHAIN_STAGE === "1") return { skipped: true };
  const offline = options.offline === true || process.env.FRIDAY_OFFLINE === "1";
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../config/toolchain-manifest.json"), "utf8"),
  );
  const { downloadUrl } = require("./electron-module.cjs").load("model-download.cjs");
  const tty = Boolean(process.stdout.isTTY);
  const fetchImpl = async (url, { pack } = {}) => {
    const temp = path.join(__dirname, "../.cache/toolchain", `${pack?.sha256 || "pack"}.download`);
    let lastLine = "";
    try {
      await downloadUrl(url, temp, {
        label: pack?.id || "pack",
        sha256: pack?.sha256,
        needBytes: pack?.bytes,
        extraHosts: [url, "https://cdn.npmmirror.com"],
        onEvent: (event) => {
          const line = progressLine(pack?.id || "pack", event, tty);
          if (line && line !== lastLine) {
            lastLine = line;
            process.stdout.write(tty ? line : `${line}\n`);
          }
        },
      });
      if (tty) process.stdout.write("\n");
      return { body: fs.readFileSync(temp) };
    } finally {
      fs.rmSync(temp, { force: true });
    }
  };
  const lock = manifest.wheelhouse ? wheelhouse.readLock() : null;
  return stageAll({
    manifest,
    lock,
    requirementsText: lock ? wheelhouse.readRequirements(lock) : null,
    cacheDir: path.join(__dirname, "../.cache/toolchain"),
    wheelCacheDir: path.join(__dirname, "../.cache/wheelhouse"),
    stageDir: path.join(__dirname, "../resources"),
    fetchImpl,
    offline,
    log: (line) => console.log(line),
  });
}

module.exports = beforePack;
module.exports.stagePlan = stagePlan;
module.exports.stageBundledPacks = stageBundledPacks;
module.exports.stageAll = stageAll;
module.exports.pruneStaged = pruneStaged;
module.exports.sha256 = sha256;
module.exports.sourceUrls = sourceUrls;
module.exports.progressLine = progressLine;
module.exports.beforePack = beforePack;

// `node scripts/stage-toolchain.cjs`: fetch the packs that ship inside the EXE now (npm run setup and
// npm run doctor), so the build finds them in .cache/toolchain and downloads nothing.
if (require.main === module) {
  beforePack().then(
    (result) => {
      if (!result || result.skipped) {
        console.log("[friday] ok       packs for the EXE: staging is switched off");
        return;
      }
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
      process.exitCode = 1;
    },
  );
}
