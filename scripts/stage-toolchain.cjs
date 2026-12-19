/**
 * Pack-time staging for the bundled toolchain tier.
 * config/toolchain-manifest.json names which packs ship and the tool-sources row each comes from; nothing is pinned
 * there. `resolveAndStage` asks the pin resolver for the newest version, its address and its official digest, downloads
 * what is not already staged (a staged pack whose sha256 equals the record is reused, nothing is fetched again),
 * checks SHA-256 and size, writes it under resources/toolchain or resources/speech, and records what it did in
 * `<root>/cache/toolchain-packs.json` (generated, never committed; a copy ships beside the packs). Offline, a staged
 * copy is reused with a NOTICE; no staged copy is a FAILED row with the reason. Binaries are not committed.
 */
const crypto = require("crypto");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const fs = require("fs");
const path = require("path");
const { formatBytes } = require("./console-table.cjs");

const electronModule = require("./electron-module.cjs");
const layout = electronModule.load("runtime-layout.cjs");
const packApi = electronModule.load("toolchain-pack.cjs");
const wheelhouse = require("./wheelhouse.cjs");

const RECORD_SCHEMA = 1;
const RECORD_NAME = "toolchain-packs.json";

function packBytes(pack) {
  return Number(pack?.bytes || 0);
}

/**
 * What the stage will do for the bundled packs of a manifest whose packs are resolved (`url`, and `sha256` when the
 * source published one). A pack that was never resolved is an error; a size that is not known yet is not (the sizes
 * are measured while staging and reported against the budget, they are not pins).
 */
function stagePlan(manifest, deps = {}) {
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
    if (!pack.sha256 && !pack.url) {
      errors.push(
        `${pack.id} is not resolved yet (the build resolves it from its tool-sources row)`,
      );
    }
  }
  return {
    packs: packs.map((pack) => ({
      id: pack.id,
      sourceRow: pack.sourceRow || pack.id,
      version: pack.version || null,
      url: pack.url,
      urls: sourceUrls({
        ...pack,
        mirrors: [...(Array.isArray(pack.mirrors) ? pack.mirrors : []), ...rowMirrors(pack, deps)],
      }),
      sha256: String(pack.sha256 || ""),
      bytes: packBytes(pack),
      digestSource: pack.digestSource || "none",
      dest: layout.destFor(pack.id),
      ...(pack.resolved ? { resolved: pack.resolved } : {}),
    })),
    sum,
    budget,
    errors,
  };
}

/**
 * The second roads of a pack, read at run time: the `download.mirrors` templates of the pack's source row in
 * config/tool-sources, filled with the version the resolver found for this pack. Only https addresses on a host of
 * config/download-hosts.json count (the rule of Get-MirrorUrls in scripts/setup-windows.ps1); a template that cannot
 * be filled is dropped. A pack that is not resolved, or whose row has no mirrors, has none.
 * deps: { toolSources, hosts } (tests); defaults load the shipped files.
 */
function rowMirrors(pack, deps = {}) {
  const version = String(pack?.version ?? "");
  if (!version || !pack?.sourceRow) return [];
  let templates = [];
  let hosts = [];
  try {
    const rows =
      (deps.toolSources || electronModule.load("vendor-sources.cjs").loadToolSources()).rows || {};
    templates = rows[pack.sourceRow]?.download?.mirrors;
    hosts =
      deps.hosts ||
      JSON.parse(
        fs.readFileSync(path.join(__dirname, "..", "config", "download-hosts.json"), "utf8"),
      ).hosts;
  } catch {
    return [];
  }
  if (!Array.isArray(templates) || !Array.isArray(hosts)) return [];
  const allowed = new Set(hosts.map((host) => String(host).toLowerCase()));
  const values = { version, major: version.split(".")[0] };
  const out = [];
  for (const template of templates) {
    const url = String(template).replace(/\{(\w+)\}/g, (_m, key) => values[key] ?? `{${key}}`);
    if (/\{\w+\}/.test(url) || url === pack.url || out.includes(url)) continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" && allowed.has(parsed.hostname.toLowerCase())) out.push(url);
    } catch {
      /* not an address */
    }
  }
  return out;
}

/**
 * Primary URL first, then the second roads (`pack.mirrors` when a caller attaches some, and the source row's, see
 * rowMirrors). A mirror is only a different road to the same bytes: every candidate is checked against the digest the
 * resolver recorded (and the size), so a wrong or tampered mirror fails and the next source is tried.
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
 * console redraws it (`\r`, coloured on a colour console); a log gets the plain row, a running one only at each 25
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
  // A fast download can jump past an exact multiple of 25; the caller that keeps its own step count asks for every line.
  return everyStep || row.state !== "running" || percent % 25 === 0 ? line : "";
}

/** One progress line for a pack download; a TTY redraws it, a log prints every 25 percent. */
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

// Short enough to keep its place on an 80-column row; the header line of the pack says it in full.
const FIRST_SEEN_NOTE = "no vendor digest";

/** True for a pack whose source published no digest: what is checked is only the sha256 of the first copy seen. */
function isFirstSeen(pack) {
  return (
    Boolean(pack) &&
    pack.kind !== "wheel" &&
    !pack.sha256 &&
    String(pack.digestSource || "none") === "none"
  );
}

/** The version a header line names: a pack whose "version" is only a hash (ggml-base) is named by its file or tag. */
function versionLabel(pack, answer) {
  const version = String(answer.version);
  if (!/^[0-9a-f]{32,}$/i.test(version)) return version;
  const tag = String(answer.tag || pack.tag || "");
  if (tag) return tag;
  const file = String(
    pack.file || path.basename(String(answer.url || "").split("?")[0]) || pack.id,
  );
  return file;
}

/**
 * Whether an earlier stage of this run (setup step 5, Doctor, the build) already printed the rows of the packs and wheels:
 * a marker file in the temp folder named by the run id (FRIDAY_RUN_ID). { before, mark() }; without a run id nothing is
 * remembered and every stage prints its rows. `mark()` also removes the markers of earlier runs that are more than a day old,
 * and `clear()` removes this run's marker (the last stage of the run, the build's packing step, calls it). Never throws.
 */
function stageRowsSeen(env = process.env) {
  const id = String((env && env.FRIDAY_RUN_ID) || "");
  if (!/^[a-z]+-[A-Za-z0-9-]{4,80}$/.test(id))
    return { before: false, mark() {}, clear() {}, record() {}, recorded: () => null };
  const dir = require("node:os").tmpdir();
  const file = path.join(dir, `friday-stage-rows-${id}.marker`);
  let before = false;
  try {
    before = fs.existsSync(file);
  } catch {
    before = false;
  }
  return {
    before,
    mark() {
      try {
        for (const name of fs.readdirSync(dir)) {
          if (!/^friday-stage-rows-.+\.marker$/.test(name) || name === path.basename(file))
            continue;
          try {
            const old = path.join(dir, name);
            if (Date.now() - fs.statSync(old).mtimeMs > 24 * 60 * 60 * 1000)
              fs.rmSync(old, { force: true });
          } catch {
            /* a marker another run is using or has just removed is left alone */
          }
        }
      } catch {
        /* no temp listing, no cleanup */
      }
      try {
        if (!before) fs.writeFileSync(file, "1");
      } catch {
        /* a marker that cannot be written only means one more set of rows */
      }
    },
    clear() {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        /* a marker that stays is removed as stale a day later */
      }
    },
    /** Keeps what the build's toolchain step staged in this run's marker (stageRecordOf), for electron-builder's pass. */
    record(data) {
      try {
        fs.writeFileSync(file, JSON.stringify(data));
      } catch {
        /* without the record the packing pass stages once more, as before */
      }
    },
    /** The record above, or null (no record, a plain marker, or one that cannot be read). */
    recorded() {
      try {
        const value = JSON.parse(fs.readFileSync(file, "utf8"));
        return value && typeof value === "object" && !Array.isArray(value) ? value : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * What setup, Doctor and the build print while the packs for the EXE are staged: ONE row for each pack
 * (python-embed, get-pip, node-win, ...), then ONE live row for all the Python wheels (`python wheels  37/74
 * 212 MB/388 MB  5.2 MB/s`) and ONE closing row for them (count, size, elapsed time, speed, `sha256 ok`), never a bar
 * per wheel. `download(pack)` is the `onEvent` of one fetch; `progress(event)` hears stageBundledPacks (`cached`) and
 * stageWheelhouse (`plan`, `wheel`, `done`); `say(line)` prints a message without breaking a live row.
 */
function createStageReporter({
  stream = process.stdout,
  env = process.env,
  now = Date.now,
  seen = stageRowsSeen(env),
} = {}) {
  const board = require("./download-board.cjs");
  const { rollingSpeed } = require("./live-console.cjs");
  // `tty`: this console redraws the rows itself; `protocol`: a pipe under the live host, which draws them from the records
  // written here (FRIDAYPROG, FRIDAYDONE); `log`: a pipe or a file, a line at each 25% and a heartbeat while bytes arrive.
  const mode = board.progressMode({ stream, env });
  const tty = mode === "tty";
  const protocol = mode === "protocol";
  const emitter = protocol ? board.createProgressEmitter({ stream, now }) : null;
  let open = false;
  const live = (line) => {
    if (!line) return;
    stream.write(tty ? line : `${line}\n`);
    open = tty;
  };
  // The packs and wheels already in place print their rows ONCE per run (the first stage that reaches them); every later
  // stage of the same run prints one line, `N packs and M wheels ready (X MB)` (flushed when its last row is known).
  const later = seen.before === true;
  const pending = { packs: 0, wheels: 0, bytes: 0 };
  const flush = () => {
    if (!pending.packs && !pending.wheels) return;
    const parts = [
      pending.packs ? `${pending.packs} pack${pending.packs === 1 ? "" : "s"}` : "",
      pending.wheels ? `${pending.wheels} wheel${pending.wheels === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    const line = `${parts.join(" and ")} ready (${board.mb(pending.bytes)})`;
    pending.packs = 0;
    pending.wheels = 0;
    pending.bytes = 0;
    if (open) stream.write("\r\x1b[K");
    open = false;
    stream.write(`${line}\n`);
  };
  const settle = (row) => {
    if (later && row.present === true) {
      if (row.id === "python wheels") pending.wheels += Number.parseInt(row.items, 10) || 0;
      else pending.packs += 1;
      pending.bytes += Number(row.bytesTotal) || 0;
      if (row.id === "python wheels") flush();
      return;
    }
    seen.mark();
    if (open) stream.write("\r\x1b[K");
    open = false;
    if (protocol) {
      // The host draws the closing row (and the time of THIS file) from the record.
      emitter.done(row.id, {
        ok: row.state !== "failed",
        note: row.note || "",
        bytes: row.bytesTotal,
        seconds: row.seconds,
        speed: row.speed,
        sha: row.sha,
        present: row.present === true,
        items: row.items,
        ...(Number(row.kept) > 0 ? { kept: Number(row.kept) } : {}),
      });
      return;
    }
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
  const wheelLog = new board.LogThrottle();
  const drawWheels = (force = false) => {
    const at = now();
    const bytes = Math.min(wheels.total, wheels.done + wheels.current);
    const percent = wheels.total > 0 ? (100 * bytes) / wheels.total : 0;
    if (tty && !force && at - wheels.drawn < 200) return;
    // A log shows the row only while wheels are really being fetched; wheels that are all in the cache close as ONE row.
    if (!tty && wheels.fetched + wheels.current <= 0) return;
    if (!tty && !protocol && !wheelLog.should(percent, wheels.fetched + wheels.current, at)) return;
    wheels.drawn = at;
    wheels.samples.push({ at, bytes: wheels.fetched + wheels.current });
    while (wheels.samples.length > 40) wheels.samples.shift();
    const speed = rollingSpeed(wheels.samples, at) / 1024 ** 2;
    if (protocol) {
      emitter.progress("python wheels", {
        bytesDone: bytes,
        bytesTotal: wheels.total,
        speedMbps: speed,
        progress: percent,
      });
      return;
    }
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
      const throttle = new board.LogThrottle();
      // A pack whose source publishes no digest (get-pip) is not "sha256 ok": its first-seen sha256 is recorded and said so.
      const vendorDigest = !isFirstSeen(pack);
      return (event) => {
        if (event?.verified === true)
          return settle({
            id,
            state: "done",
            bytesTotal: event.bytes,
            seconds: event.seconds,
            speed: event.speed,
            sha: vendorDigest,
            note: vendorDigest ? "" : FIRST_SEEN_NOTE,
          });
        if (protocol) {
          if (event?.progress != null)
            emitter.progress(id, {
              bytesDone: event.bytesDone,
              bytesTotal: event.bytesTotal,
              speedMbps: Number(event.speedMbps) || 0,
              progress: event.progress,
            });
          return;
        }
        // A log gets a line at each 25% (and one a minute while bytes arrive), a console redraws on every event.
        const line = progressLine(
          id,
          event,
          tty,
          !tty && throttle.should(event?.progress, event?.bytesDone, now()),
        );
        if (line && line !== lastLine) {
          lastLine = line;
          live(line);
        }
      };
    },
    progress(event) {
      if (event.kind === "cached") {
        settle({
          id: event.id,
          state: "done",
          present: true,
          bytesTotal: event.bytes,
          sha: !event.firstSeen,
          note: event.firstSeen ? FIRST_SEEN_NOTE : "",
        });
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
        // Only `downloadedBytes` arrived over the network: the row says how much of the whole that was (`212.7 MB (0.9 MB
        // new)`, through the board's `kept`), and its speed is of those bytes over the time of the fetches alone.
        const total = Number(event.bytes) || 0;
        const got = Math.min(total, Math.max(0, Number(event.downloadedBytes) || 0));
        const fetchSeconds = Number(event.fetchSeconds) > 0 ? Number(event.fetchSeconds) : 0;
        settle({
          id: "python wheels",
          state: "done",
          present: !fresh,
          items: `${event.count} wheels`,
          bytesTotal: event.bytes,
          ...(fresh && got < total ? { kept: total - got } : {}),
          seconds: event.seconds,
          speed: fresh ? board.averageSpeed(got, fetchSeconds || event.seconds) : 0,
          // Wheels that were not fetched were copied from the cache into the package, not "already on disk".
          note: !fresh
            ? "copied from cache"
            : event.downloaded < event.count
              ? `${event.count - event.downloaded} from cache`
              : "",
          sha: true,
        });
      }
    },
    /** The one `N packs and M wheels ready (X MB)` line of a pass that reused what an earlier pass of this run staged. */
    ready({ packs = 0, wheels = 0, bytes = 0 } = {}) {
      pending.packs += Number(packs) || 0;
      pending.wheels += Number(wheels) || 0;
      pending.bytes += Number(bytes) || 0;
      flush();
    },
    say(line) {
      if (open) stream.write("\r\x1b[K");
      open = false;
      stream.write(`${line}\n`);
    },
    /** Leave the console on a fresh line when a live row is still showing (a step that ended half way). */
    end() {
      flush();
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
    // A pack whose source published a digest is cached under it; one without (first seen) is named once it is read.
    let sha = pack.sha256;
    const wantBytes = pack.bytes;
    const wrong = (data) =>
      (wantBytes && data.length !== wantBytes) || (sha && sha256(data) !== sha);
    let cacheFile = sha ? path.join(cacheDir, `${sha}.bin`) : "";
    let body = null;
    let cached = false;
    if (cacheFile && fs.existsSync(cacheFile)) {
      body = fs.readFileSync(cacheFile);
      // A pack cut short by a crash or a full disk, or damaged since, is a cache miss: it is deleted and fetched
      // again instead of failing every build until someone clears .cache by hand.
      if (wrong(body)) {
        log(`[FRIDAY] ${pack.id}: the cached copy is incomplete or damaged; fetching it again`);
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
          if (wrong(got)) {
            failures.push(`${new URL(url).hostname}: failed SHA-256 or size check`);
            continue;
          }
          body = got;
          break;
        } catch (err) {
          failures.push(`${new URL(url).hostname}: ${String((err && err.message) || err)}`);
          log(`[FRIDAY] ${pack.id}: ${failures[failures.length - 1]}; trying the next source`);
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
    if (wrong(body)) {
      const error = new Error(`${pack.id} failed SHA-256 or size check`);
      error.errors = ["sha256"];
      throw error;
    }
    if (!sha) sha = sha256(body);
    if (!cacheFile) cacheFile = path.join(cacheDir, `${sha}.bin`);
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
    staged.push({
      id: pack.id,
      file: destFile,
      bytes: body.length,
      dest: pack.dest,
      sha256: sha,
      version: pack.version,
      url: pack.url || null,
      digestSource: pack.digestSource,
      cached,
    });
    if (cached)
      progress?.({
        kind: "cached",
        id: pack.id,
        bytes: body.length,
        firstSeen: isFirstSeen(pack),
      });
  }
  // The tier's size is what was staged, measured now, never a number written down beforehand.
  const sum = staged.reduce((total, row) => total + row.bytes, 0);
  if (plan.budget && sum > plan.budget) {
    const error = new Error(`bundled tier ${sum} exceeds budget ${plan.budget}`);
    error.errors = [`bundled tier ${sum} exceeds budget ${plan.budget}`];
    throw error;
  }
  return { staged, sum, budget: plan.budget };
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
  pipCacheDirs = [],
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
      log(`[FRIDAY] ${folder}: not in the bundled plan; removed from the staging folder`);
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
    pipCacheDirs,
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
 * The bytes this staging really fetched: the wheels downloaded (the `downloadedBytes` of the wheelhouse's closing event)
 * and every staged pack that did not come from the cache. Pure.
 */
function fetchedBytes(result, tally = {}) {
  const packs = (Array.isArray(result?.staged) ? result.staged : [])
    .filter((row) => row && row.cached === false)
    .reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
  const wheels = result?.wheelhouse ? Number(tally?.wheels?.downloadedBytes) || 0 : 0;
  return packs + wheels;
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
    const counts = {
      ...stampCounts({
        packs: Array.isArray(result.staged) ? result.staged.length : 0,
        cachedPacks: tally.cachedPacks || 0,
        wheels,
      }),
      bytes: fetchedBytes(result, tally),
    };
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
 * Whether every bundled pack of the manifest sits in the cache whole (`<sha256>.bin` of the recorded size). The stamp
 * alone is not enough for setup to skip the stage: a pack deleted or cut short since means the stage runs again. The
 * digest and size of a pack come from the manifest when it is resolved, else from the generated record. `missing` lists
 * the pack ids that are absent, short or never recorded.
 */
function cacheComplete({ manifest, cacheDir, record = null }) {
  const missing = [];
  for (const pack of stagePlan(manifest).packs) {
    const recorded = record?.packs?.[pack.id] || {};
    const sha = pack.sha256 || String(recorded.sha256 || "");
    const bytes = pack.bytes || Number(recorded.bytes || 0);
    let size = -1;
    try {
      if (sha) size = fs.statSync(path.join(cacheDir, `${sha}.bin`)).size;
    } catch {
      size = -1;
    }
    if (!sha || !bytes || size !== bytes) missing.push(pack.id);
  }
  return { ok: missing.length === 0, missing };
}

/* ------------------------------------------------------------------ the resolved record */

/** `<root>/cache/toolchain-packs.json`: what the build resolved and staged (generated, never committed). */
function recordFile(root) {
  return packApi.recordFile(root);
}

/** The record of `root` (`{ schema, builtAt, packs }`) or null when there is none or it is damaged. */
function readRecord({ root } = {}) {
  return packApi.readRecord({ root });
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(part, file);
}

/** Writes the record under the data root and its copy beside the staged packs (the EXE ships that copy). */
function writeRecord(record, { root, stageDir } = {}) {
  if (root) writeJsonAtomic(recordFile(root), record);
  if (stageDir) writeJsonAtomic(path.join(stageDir, "toolchain", RECORD_NAME), record);
}

/** A reason that names a limited (403/429), failing (5xx) or unreachable source, not a refusal of the file. */
const TRANSIENT_REASON =
  /\banswered (?:403|429|5\d\d)\b|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|timed out|unreachable/i;

const isRequired = (pack) =>
  pack.tier === "bundled" ? pack.required !== false : pack.required === true;

/**
 * Asks the pin resolver for every pack of the tiers (bundled by default) once, with the run id: its tool-sources row,
 * the Node line and the Python preference (config/toolchain-versions.json). Returns the manifest with each resolved
 * pack carrying `version`, `url`, `sha256` (null when the source publishes no digest: first seen), `bytes` and
 * `digestSource`; a pack the resolver reuses keeps what the record holds, so nothing is fetched again. Offline the
 * staged copy is reused and a NOTICE is returned; with no staged copy the pack is a failure with the reason. Never throws.
 */
async function resolvePacks({
  manifest,
  root = "",
  runId = null,
  resolver,
  policy,
  offline = false,
  toolSources,
  record = null,
  cacheDir = "",
  tiers = ["bundled"],
  log = () => {},
}) {
  const rules = policy || (await resolvePolicy({ root, offline }));
  const known = record || (root ? readRecord({ root }) : null);
  const notices = [];
  const failures = [];
  const packs = [];
  for (const pack of manifest?.packs || []) {
    if (!tiers.includes(pack.tier)) {
      packs.push(pack);
      continue;
    }
    const fail = (reason) => {
      failures.push({ id: pack.id, reason, required: isRequired(pack) });
      packs.push(pack);
    };
    const recorded = known?.packs?.[pack.id] || null;
    const stagedWhole =
      recorded &&
      recorded.version &&
      recorded.sha256 &&
      (!cacheDir || fs.existsSync(path.join(cacheDir, `${recorded.sha256}.bin`)));
    const installed = stagedWhole
      ? { version: String(recorded.version), sha256: String(recorded.sha256) }
      : null;
    const spec = packApi.specFor(pack, { policy: rules, ...(toolSources ? { toolSources } : {}) });
    let answer;
    try {
      answer = await resolver.resolve(spec, {
        root,
        runId,
        offline,
        ...(installed ? { installed } : {}),
      });
    } catch (error) {
      answer = { ok: false, reason: String((error && error.message) || error) };
    }
    if (!answer || !answer.ok) {
      fail(String(answer?.reason || "the source could not be asked"));
      continue;
    }
    if (answer.notice) notices.push(`NOTICE ${pack.id}: ${answer.notice}`);
    if (answer.newerMajor)
      notices.push(`NOTICE ${pack.id}: a newer major (${answer.newerMajor}) exists`);
    if (installed && answer.action === "reuse") {
      packs.push({
        ...pack,
        version: installed.version,
        url: recorded.url || null,
        sha256: installed.sha256,
        bytes: Number(recorded.bytes) || null,
        digestSource: recorded.digestSource || "none",
      });
      continue;
    }
    const check = packApi.checkResolved(pack, answer, rules);
    if (!check.ok) {
      fail(check.reason);
      continue;
    }
    if (!answer.url) {
      fail("the source named no download address");
      continue;
    }
    packs.push({
      ...pack,
      version: String(answer.version),
      url: answer.url,
      sha256: answer.sha256 || null,
      bytes: Number(answer.size) || null,
      digestSource: answer.digestSource || "none",
      resolved: answer,
    });
    log(
      `[FRIDAY] ${pack.id}: ${versionLabel(pack, answer)} (${
        answer.digestSource && answer.digestSource !== "none"
          ? `${answer.digestSource} digest`
          : "no vendor digest, first-seen sha256 recorded"
      })`,
    );
  }
  return { manifest: { ...manifest, packs }, notices, failures };
}

/**
 * Resolve, then stage: resolves the packs (above), downloads each one the staging cache does not already hold whole,
 * through the resolver's checked download, stages them and the wheelhouse, and writes the record. A required pack that
 * could not be resolved (offline with nothing staged, no answer) stops the build with a FAILED line naming the reason.
 * `onDownload(pack)` may return the progress listener of one download.
 */
async function resolveAndStage({
  manifest,
  root = "",
  runId = null,
  resolver,
  policy,
  offline = false,
  toolSources,
  cacheDir,
  stageDir,
  onDownload = null,
  wheelFetch = null,
  now = Date.now,
  log = () => {},
  ...rest
}) {
  const resolveArgs = { root, runId, resolver, policy, offline, toolSources, cacheDir, log };
  const found = await resolvePacks({ manifest, ...resolveArgs });
  // A second pass for the packs whose sources were limited (403/429), failing (5xx) or out of reach: after a pause only
  // those are asked again, so one busy host does not end the whole build step.
  const again = found.failures.filter(
    (failure) => failure.required && TRANSIENT_REASON.test(failure.reason),
  );
  if (again.length && !offline) {
    const pause = Number(process.env.FRIDAY_RETRY_PAUSE_MS);
    const wait = Number.isFinite(pause) && process.env.FRIDAY_RETRY_PAUSE_MS !== "" ? pause : 5000;
    log(
      `[FRIDAY] ${again.map((f) => f.id).join(", ")}: a source was limited or out of reach; asking again once after a short pause`,
    );
    if (wait > 0) await new Promise((resume) => setTimeout(resume, wait));
    const ids = new Set(again.map((failure) => failure.id));
    const second = await resolvePacks({
      manifest: { ...manifest, packs: (manifest?.packs || []).filter((pack) => ids.has(pack.id)) },
      ...resolveArgs,
    });
    const solved = new Set(
      [...ids].filter((id) => !second.failures.some((failure) => failure.id === id)),
    );
    found.failures = found.failures.filter((failure) => !solved.has(failure.id));
    for (const failure of second.failures) {
      const old = found.failures.find((f) => f.id === failure.id);
      if (old) old.reason = failure.reason;
    }
    found.manifest = {
      ...found.manifest,
      packs: found.manifest.packs.map(
        (pack) =>
          (solved.has(pack.id) && second.manifest.packs.find((p) => p.id === pack.id)) || pack,
      ),
    };
    found.notices.push(...second.notices);
  }
  const lines = found.failures
    .filter((failure) => failure.required)
    .map((failure) => `FAILED ${failure.id}: ${failure.reason}`);
  for (const failure of found.failures.filter((f) => !f.required))
    found.notices.push(`NOTICE ${failure.id}: ${failure.reason}`);
  for (const line of found.notices) log(`[FRIDAY] ${line}`);
  if (lines.length) {
    const error = new Error(lines.join("; "));
    error.errors = ["unresolved"];
    throw error;
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const fetchImpl = async (url, ctx) => {
    const pack = ctx?.pack;
    // The Python wheels of the wheelhouse keep their own pinned fetch; only a toolchain pack goes through the resolver.
    if (!pack || pack.kind === "wheel") {
      if (typeof wheelFetch !== "function") throw new Error("no fetch is configured for this file");
      return wheelFetch(url, ctx);
    }
    const temp = path.join(cacheDir, `${pack.id}.${process.pid}.download`);
    const listen = onDownload ? onDownload(pack) : null;
    const started = now();
    // A pack the record reused but whose copy was damaged has no fresh answer: its recorded address and digest stand in.
    const resolved = pack.resolved || {
      ok: true,
      id: pack.sourceRow || pack.id,
      version: pack.version,
      url: pack.url,
      sha256: pack.sha256 || null,
      size: pack.bytes || 0,
      digestSource: pack.digestSource || "none",
      hosts: [],
      publisher: null,
    };
    try {
      const got = await resolver.download(resolved, { dest: temp, root });
      if (!got || !got.ok) throw new Error(String(got?.reason || "the download was refused"));
      const body = fs.readFileSync(temp);
      const seconds = Math.max(0.001, (now() - started) / 1000);
      listen?.({
        progress: 100,
        verified: true,
        bytes: body.length,
        seconds,
        speed: body.length / 1024 ** 2 / seconds,
      });
      return { body };
    } finally {
      fs.rmSync(temp, { force: true });
    }
  };
  const result = await stageAll({
    ...rest,
    manifest: found.manifest,
    cacheDir,
    stageDir,
    fetchImpl,
    offline: false,
    log,
  });
  const old = (root ? readRecord({ root }) : null) || { packs: {} };
  const packs = { ...old.packs };
  for (const row of result.staged) {
    packs[row.id] = {
      version: row.version,
      url: row.url,
      sha256: row.sha256,
      digestSource: row.digestSource,
      bytes: row.bytes,
    };
  }
  const record = {
    schema: RECORD_SCHEMA,
    builtAt: new Date(now()).toISOString(),
    packs,
    ...(found.notices.length ? { notices: found.notices } : {}),
  };
  writeRecord(record, { root, stageDir });
  if (typeof resolver.recordInstall === "function") {
    for (const pack of found.manifest.packs) {
      const row = result.staged.find((item) => item.id === pack.id);
      if (!row) continue;
      try {
        resolver.recordInstall(
          pack.sourceRow,
          {
            version: row.version,
            sha256: row.sha256,
            path: path.join(cacheDir, `${row.sha256}.bin`),
            url: row.url,
            digestSource: row.digestSource,
          },
          { root },
        );
      } catch {
        /* the record of the resolver is a convenience; the pack record above is the truth */
      }
    }
  }
  return { ...result, record, notices: found.notices };
}

/**
 * What a staging put in place, in words and size: `5 packs and 74 Python wheels` and the packs and the wheelhouse added up
 * (`425.2 MB`). The command line (Doctor, setup) and the build's own toolchain step say it the same way. Pure.
 */
function stageSummaryParts(result) {
  const staged = Array.isArray(result?.staged) ? result.staged.length : 0;
  const wheels = result?.wheelhouse || null;
  const what = wheels ? `${staged} packs and ${wheels.wheels} Python wheels` : `${staged} packs`;
  const size = formatBytes((Number(result?.sum) || 0) + (wheels ? Number(wheels.bytes) || 0 : 0));
  return { what, size };
}

/** `5 packs and 74 Python wheels (425.2 MB)`: the summary of stageSummaryParts on one line. */
function stageSummary(result) {
  const { what, size } = stageSummaryParts(result);
  return `${what} (${size})`;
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
          downloadedBytes: Number(event.downloadedBytes) || 0,
        };
      if (next) next(event);
    },
  };
  return tally;
}

/** The data root of this machine (the FRIDAY folder), or "" when none can be found. */
function dataRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
}

function readVersions() {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(__dirname, "../config/toolchain-versions.json"), "utf8"),
    );
  } catch {
    return {};
  }
}

/**
 * The version policy of this build, with the Python series resolved from the registry first: python-fit reads PyPI
 * (6-hour cache, size and time capped, never throws), keeps its answer under `<root>/cache`, and the policy is cut at
 * that answer. A python-fit that cannot answer leaves the kept answer or `pythonFallback`. `fitModule` is injected by tests.
 */
async function resolvePolicy({ root = "", versions, offline = false, fitModule } = {}) {
  const given = versions || readVersions();
  let mod = fitModule;
  if (mod === undefined) {
    try {
      mod = require("./python-fit.cjs");
    } catch {
      mod = null;
    }
  }
  let fit = "";
  if (mod && root) {
    try {
      const answer = await mod.resolve({ root, ...(offline ? { offline: true } : {}) });
      // Only a series the config lists as a candidate can cut the policy (the file under <root>/cache is read the same way).
      if (answer && packApi.candidateSeries(given).includes(String(answer.minor)))
        fit = String(answer.minor);
    } catch {
      /* the kept answer or pythonFallback decides */
    }
  }
  return packApi.versionPolicy(given, { ...(root ? { root } : {}), ...(fit ? { fit } : {}) });
}

function runIdOf(env = process.env) {
  try {
    return require("./run-state.cjs").currentRunId(env);
  } catch {
    return env.FRIDAY_RUN_ID || null;
  }
}

/** The SHA-256 of a file, read in 1 MB pieces (a staged pack can be hundreds of MB). Throws when it cannot be read. */
function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    let read = 0;
    while ((read = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0)
      hash.update(read === chunk.length ? chunk : chunk.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** What the build's toolchain step staged, kept in this run's marker so electron-builder's own pass can reuse it. Pure. */
function stageRecordOf(result, { stageDir, lock = null } = {}) {
  return {
    schema: 1,
    stageDir: path.resolve(stageDir),
    staged: (result?.staged || []).map((row) => ({ ...row })),
    sum: Number(result?.sum) || 0,
    budget: result?.budget ?? null,
    wheelhouse: result?.wheelhouse || null,
    lock: lock && result?.wheelhouse ? wheelhouse.lockIdentity(lock) : null,
  };
}

/**
 * The result of an earlier pass of this run (stageRecordOf), when everything it staged is still in place: each pack.bin of
 * the same size and SHA-256, under the same staging folder, and the wheelhouse zip checked wheel by wheel against the lock
 * as it is now, which must still be the lock that pass staged. Anything else (a file gone, changed or cut short, another
 * lock, the wheelhouse switched on or off) is null, and the caller stages in full. Never throws.
 */
function reuseStaged({
  recorded,
  stageDir,
  lock = null,
  budgetBytes = 0,
  requirementsText = null,
  wheelhouseOn = false,
}) {
  try {
    if (!recorded || recorded.schema !== 1) return null;
    const base = path.resolve(stageDir);
    if (path.resolve(String(recorded.stageDir || "")) !== base) return null;
    const inside = (file) => {
      const rel = path.relative(base, path.resolve(String(file || "")));
      return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
    };
    const staged = Array.isArray(recorded.staged) ? recorded.staged : [];
    for (const row of staged) {
      if (!inside(row.file) || !/^[0-9a-f]{64}$/.test(String(row.sha256 || ""))) return null;
      if (fs.statSync(row.file).size !== Number(row.bytes)) return null;
      if (sha256File(row.file) !== row.sha256) return null;
    }
    const wheels = recorded.wheelhouse;
    if (Boolean(wheels) !== Boolean(wheelhouseOn)) return null;
    if (wheels) {
      if (!lock || !inside(wheels.file) || recorded.lock !== wheelhouse.lockIdentity(lock))
        return null;
      const plan = wheelhouse.planWheelhouse(lock, { budgetBytes, requirementsText });
      if (plan.errors.length || plan.wheels.length !== Number(wheels.wheels)) return null;
      if (wheelhouse.verifyWheelhouseZip(wheels.file, plan.wheels).length) return null;
    }
    return {
      staged,
      sum: Number(recorded.sum) || 0,
      budget: recorded.budget ?? null,
      wheelhouse: wheels || null,
      reused: true,
    };
  } catch {
    return null;
  }
}

/**
 * Stages the packs and the wheelhouse for the EXE. `options` is what electron-builder hands its beforePack hook (packager,
 * appOutDir), or `{ offline, buildPhase }` from the build's toolchain step, or nothing from the command line. `deps` is for
 * tests only (env, manifest, readLock, refresh, stage, stageDir, stream, root, policy). electron-builder's pass, the second of a build,
 * reuses what the build's toolchain step staged in the same run when every staged file still checks out (reuseStaged):
 * no resolver, no PyPI read, no rewrite of the packs.
 */
async function beforePack(options = {}, deps = {}) {
  const env = deps.env || process.env;
  if (env.FRIDAY_SKIP_TOOLCHAIN_STAGE === "1") return { skipped: true };
  const offline = options.offline === true || env.FRIDAY_OFFLINE === "1";
  const manifest = deps.manifest || packApi.readManifest({ record: false });
  const stageDir = deps.stageDir || path.join(__dirname, "../resources");
  const readLock = deps.readLock || (() => wheelhouse.readLock());
  const refresh = deps.refresh || wheelhouse.refreshLockIfStale;
  const stage = deps.stage || resolveAndStage;
  const packaging = Boolean(options.packager || options.appOutDir);
  const seen = stageRowsSeen(env);
  const reporter = createStageReporter({
    seen,
    env,
    ...(deps.stream ? { stream: deps.stream } : {}),
  });
  const tally = createTally(reporter.progress);
  try {
    if (packaging && seen.before) {
      const recorded = seen.recorded();
      let current = null;
      try {
        current = manifest.wheelhouse && recorded ? readLock() : null;
      } catch {
        current = null;
      }
      const reused = reuseStaged({
        recorded,
        stageDir,
        lock: current,
        budgetBytes: Number(manifest?.wheelhouse?.budgetBytes || 0),
        requirementsText: current ? wheelhouse.readRequirements(current) : null,
        wheelhouseOn: Boolean(manifest.wheelhouse) && String(env.FRIDAY_WHEELHOUSE || "") !== "0",
      });
      if (reused) {
        reporter.ready({
          packs: reused.staged.length,
          wheels: reused.wheelhouse ? reused.wheelhouse.wheels : 0,
          bytes: reused.sum + (reused.wheelhouse ? Number(reused.wheelhouse.bytes) || 0 : 0),
        });
        return { ...reused, tally };
      }
    }
    return await stageNow();
  } finally {
    reporter.end();
    // electron-builder's own beforePack (it hands over a context with appOutDir and packager) is the last stage of the
    // run: its marker is not needed any more. The build's toolchain phase runs before it and keeps the marker, so the
    // pack rows are not shown twice.
    if (options.final === true || packaging) seen.clear();
  }

  async function stageNow() {
    const { downloadUrl } = electronModule.load("model-download.cjs");
    const resolver = electronModule.load("pin-resolver.cjs");
    // The Python wheels keep their own pinned, hash-checked fetch (scripts/wheelhouse.cjs); the packs go through the resolver.
    const wheelFetch = async (url, { pack } = {}) => {
      const temp = path.join(
        __dirname,
        "../.cache/toolchain",
        `${pack?.sha256 || "pack"}.download`,
      );
      try {
        await downloadUrl(url, temp, {
          label: pack?.id || "pack",
          sha256: pack?.sha256,
          needBytes: pack?.bytes,
          extraHosts: [url],
          onEvent: reporter.download(pack),
        });
        return { body: fs.readFileSync(temp) };
      } finally {
        fs.rmSync(temp, { force: true });
      }
    };
    // The lock is today's PyPI answer: a local build with a network refreshes it when it is older than a day (never on hosted CI
    // or offline, where the committed lock stands, so a hosted build stays reproducible).
    if (manifest.wheelhouse && !offline) {
      const refreshed = await refresh({ env });
      if (refreshed.refreshed)
        reporter.say(`[FRIDAY] wheelhouse lock refreshed from PyPI (${refreshed.checked})`);
      else if (
        !/^(checked within a day|PyPI unchanged|offline|hosted CI|wheelhouse off|refresh off)/.test(
          refreshed.reason,
        )
      )
        reporter.say(
          `[FRIDAY] wheelhouse lock: ${refreshed.reason}; the committed lock (${refreshed.checked}) is used`,
        );
    }
    const lock = manifest.wheelhouse ? readLock() : null;
    const staged = await stage({
      manifest,
      root: deps.root ?? dataRoot(),
      runId: runIdOf(env),
      resolver,
      policy:
        deps.policy ||
        (await resolvePolicy({ root: dataRoot(), versions: readVersions(), offline })),
      lock,
      requirementsText: lock ? wheelhouse.readRequirements(lock) : null,
      cacheDir: path.join(__dirname, "../.cache/toolchain"),
      wheelCacheDir: path.join(__dirname, "../.cache/wheelhouse"),
      pipCacheDirs: [wheelhouse.pipCacheDir()].filter(Boolean),
      stageDir,
      wheelFetch,
      onDownload: (pack) => reporter.download(pack),
      offline,
      log: (line) => reporter.say(line),
      progress: tally.progress,
    });
    // The build's toolchain step leaves what it staged for electron-builder's pass of the same run (reuseStaged).
    if (options.buildPhase === true) seen.record(stageRecordOf(staged, { stageDir, lock }));
    return { ...staged, tally };
  }
}

module.exports = beforePack;
module.exports.stagePlan = stagePlan;
module.exports.versionLabel = versionLabel;
module.exports.stageBundledPacks = stageBundledPacks;
module.exports.stageAll = stageAll;
module.exports.pruneStaged = pruneStaged;
module.exports.sha256 = sha256;
module.exports.sourceUrls = sourceUrls;
module.exports.rowMirrors = rowMirrors;
module.exports.progressLine = progressLine;
module.exports.createStageReporter = createStageReporter;
module.exports.stageRowsSeen = stageRowsSeen;
module.exports.beforePack = beforePack;
module.exports.stampCounts = stampCounts;
module.exports.recordStamp = recordStamp;
module.exports.createTally = createTally;
module.exports.fetchedBytes = fetchedBytes;
module.exports.reuseStaged = reuseStaged;
module.exports.stageRecordOf = stageRecordOf;
module.exports.sha256File = sha256File;
module.exports.stageSummary = stageSummary;
module.exports.stageSummaryParts = stageSummaryParts;
module.exports.clearStamp = clearStamp;
module.exports.cacheComplete = cacheComplete;
module.exports.resolvePacks = resolvePacks;
module.exports.resolvePolicy = resolvePolicy;
module.exports.resolveAndStage = resolveAndStage;
module.exports.recordFile = recordFile;
module.exports.readRecord = readRecord;
module.exports.writeRecord = writeRecord;

// `node scripts/stage-toolchain.cjs`: fetch the packs that ship inside the EXE now (npm run setup and
// npm run doctor), so the build finds them in .cache/toolchain and downloads nothing.
if (require.main === module && process.argv.includes("--cache-complete")) {
  // Exit code 0 only when every bundled pack is whole in .cache/toolchain (setup's "fresh" check; it downloads nothing).
  const root = dataRoot();
  process.exitCode = cacheComplete({
    manifest: packApi.readManifest(root ? { root } : {}),
    cacheDir: path.join(__dirname, "../.cache/toolchain"),
    record: root ? readRecord({ root }) : null,
  }).ok
    ? 0
    : 1;
} else if (require.main === module) {
  beforePack().then(
    (result) => {
      if (!result || result.skipped) {
        console.log("[FRIDAY] ok       packs for the EXE: staging is switched off");
        return;
      }
      recordStamp(result, result.tally);
      const { what, size } = stageSummaryParts(result);
      console.log(
        `[FRIDAY] ok       ${what} for the EXE are ready (${size}); the build reuses them`,
      );
    },
    (err) => {
      console.error(`[FRIDAY] FAIL     packs for the EXE: ${String((err && err.message) || err)}`);
      // The step that started this one (Doctor) shows the reason in its table, not only the exit code.
      if (process.env.FRIDAY_STEP_REASON_FILE)
        try {
          fs.writeFileSync(
            process.env.FRIDAY_STEP_REASON_FILE,
            String((err && err.message) || err),
          );
        } catch {
          /* the exit code still says it failed */
        }
      clearStamp();
      process.exitCode = 1;
    },
  );
}
