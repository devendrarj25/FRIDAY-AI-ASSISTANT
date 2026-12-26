#!/usr/bin/env node
/**
 * Build-time toolkit prefetch: the tools, languages and runtimes FRIDAY needs to
 * run, build, test, search, convert, containerise and use the GPU land on this
 * PC before the EXE is built, so a fresh install can use them on first launch
 * instead of finding them missing.
 *
 * It does not carry a second installer. Every tool goes through the Install
 * Manager's own job (electron/toolchain.cjs runJob): winget first, then the
 * vendor's release feed with its SHA-256, managed install marker, PATH entry.
 * The same detection that the app runs decides what is already here.
 *
 * - Present and current: nothing is downloaded (one line, "already installed").
 * - Present and older than the newest release: it is updated, so the build
 *   starts from the latest versions (FRIDAY_PREFETCH_TOOLKIT_UPDATE=0 only reports).
 * - Every tool whose install record names a `source` is resolved once per run id by the pin resolver
 *   (electron/pin-resolver.cjs; the version, address and checksum are never stored in the config). Current: kept,
 *   nothing is downloaded. Older: updated through the resolver's withRollback (health = the tool's own version
 *   probe) and the previous copy is put back, with a notice, when the new one does not answer. Setup, Doctor and the
 *   build may all update. `--no-update` only means "do not resolve again inside this run": a tool this run id
 *   already resolved is read from <root>/cache/resolved.json with no network call.
 *   A newer release is tried once: what happened (installed, still shadowed by an older copy
 *   earlier on PATH, or failed) is kept in <FRIDAY>/temporary/toolkit-updates.json, so the same
 *   release is not downloaded on every run (a failed one is tried again after a day).
 * - Missing: installed, with the size and the live progress printed. There is no
 *   size cap: a needed tool is installed however large it is (Docker Desktop,
 *   WSL 2, Windows Sandbox, the CUDA Toolkit).
 * - Capability-driven (R10): the PC checkup comes first, and every entry carries its own FIT (`minRamGb`,
 *   `minDiskGb` on the drive its `home` names, `requires`, `vramGb`) read against the measured facts of this PC
 *   (the per-run record <root>/runtime/pc-measure.json, else the hardware detection). An entry that fits is
 *   installed, with no switch; an entry that does not fit is simply not part of this PC's plan: it prints no
 *   row, only `decisions` (the quiet record the Doctor reads, returned as `rows.decisions`). A fact that was not
 *   measured lets a tool in; a measured failure leaves it out; an installed copy is never held back.
 * - What is not part of setup is a kind, not a size (config/agent-toolkit.json `onDemand`): big AI models come
 *   from the Models section, and the CUDA Toolkit, the Vulkan SDK, aria2 and the runners only a model needs
 *   (Hugging Face runner with PyTorch, vLLM) are Install Manager rows. They print nothing here.
 *
 * An `elevated` tool shows a Windows administrator prompt and may ask for a
 * restart; a pending restart is reported (RESTART WINDOWS) and is not a failure.
 * A winget installer that raises its own Windows administrator prompt carries `uac` in the manifest; the step says
 * once, before the rows, how many may prompt (not when setup is elevated). One check of the rows' sizes against the
 * free space of the FRIDAY drive names `not enough disk space: needs X GB, Y GB free` for the rows that no longer fit.
 * A tool that cannot be installed is a NOTICE, never a stop: the step prints one
 * line per tool, records it in <root>/runtime/setup-notices.json (scripts/setup-notices.cjs,
 * finished later from the Install Manager) and exits 0, so setup and the build go on.
 * FRIDAY_SETUP_STRICT=1 (or FRIDAY_PREFETCH_TOOLKIT_STRICT=1) restores exit 1 and the
 * ACTION REQUIRED report. What cannot apply to this PC is not part of its plan, never failed: Windows Sandbox on
 * an edition that lacks it, Docker where virtualization is off. FRIDAY_PREFETCH_TOOLKIT_OPTIONAL=1 is a silent
 * owner override that installs every entry whatever this PC measures.
 * Opt out: FRIDAY_PREFETCH=0 or FRIDAY_PREFETCH_TOOLKIT=0 skips the step,
 * FRIDAY_PREFETCH_TOOLKIT_ELEVATED=0 skips only the administrator ones (a quick
 * build, chosen on purpose); FRIDAY_PREFETCH_TOOLKIT_TIMEOUT_MIN (default 30, 45 for an
 * administrator tool) ends an install that never answers; FRIDAY_OFFLINE=1 skips.
 * Hosted CI skips it unless FRIDAY_PREFETCH=1.
 */
const fs = require("node:fs");
const path = require("node:path");

const config = require("../config/agent-toolkit.json");
const { tidyLine } = require("./electron-module.cjs").load("installer-output.cjs");
const setupNotices = require("./setup-notices.cjs");
const { PREFIX, formatBytes, countText } = require("./console-table.cjs");

// The PC fit gates are the plan's (electron/plan-platform.cjs): the plan decides which entries this PC carries, and this
// step executes those rows; the same functions answer when no plan is recorded.
const {
  gpuVendorsOf,
  fitTokens,
  hardwareGated,
  hasFitGate,
  homeOf,
  fitReason,
  gateFactsOf,
  RAM_SLACK,
} = require("./electron-module.cjs").load("plan-platform.cjs");

function enabled(env, key) {
  return String(env[key] ?? "1").trim() !== "0";
}

/** The version number alone: "9.0.2-full_build-www.gyan.dev" is 9.0.2. */
const shortVersion = (value) => {
  const text = String(value || "");
  return /\d+(?:\.\d+)+/.exec(text)?.[0] ?? text;
};

/** A size the way every console table prints it (decimal, one decimal). */
const mb = (bytes) => formatBytes(bytes);

/** Is `latest` a newer release than `have`? The one shared comparator (electron/vendor-sources.cjs). */
const newer = (latest, have) =>
  require("./electron-module.cjs").load("vendor-sources.cjs").isNewerVersion(latest, have);

const RETRY_FAILED_MS = 24 * 60 * 60 * 1000;

/** Where the update attempts are remembered, and a stand-in that keeps them in memory (tests). */
function fileLedger(root) {
  const file = path.join(root, "temporary", "toolkit-updates.json");
  return {
    read() {
      try {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        return data && typeof data === "object" ? data : {};
      } catch {
        return {};
      }
    },
    write(data) {
      try {
        require("./atomic-json.cjs").atomicWriteJson(file, data);
      } catch {
        /* a ledger that cannot be written only means the next run may try again */
      }
    },
  };
}
function memoryLedger(initial = {}) {
  let data = { ...initial };
  return { read: () => ({ ...data }), write: (next) => (data = { ...next }) };
}

/**
 * Was this release already tried? An installed or shadowed one never again (the same release
 * would be downloaded for nothing); a failed or "winget has nothing newer" one after a day.
 * Pure. Returns the earlier attempt, or null when the release should be tried.
 */
function alreadyTried(ledger, id, to, now = Date.now()) {
  const hit = ledger?.[id];
  if (!hit || String(hit.to) !== String(to)) return null;
  // A source that was limited or out of reach said nothing about the release: it is asked again every run.
  if (hit.outcome === "unreached") return null;
  if (hit.outcome === "installed" || hit.outcome === "shadowed") return hit;
  return now - Number(hit.at || 0) < RETRY_FAILED_MS ? hit : null;
}

const TRANSIENT_TEXT =
  /\banswered (?:403|429|5\d\d)\b|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNABORTED|EPIPE|EHOSTUNREACH|ENETUNREACH|fetch failed|timed out|rate.?limit|unreachable|no data for \d+ ?s|stalled|Unable to connect|remote name could not be resolved|underlying connection was closed|unexpected error occurred on a send|SSL\/TLS secure channel|socket hang up|handshake/i;

/** The shared network-failure classifier (electron/net-cause.cjs): a text it calls a network cause is transient too. */
function networkCause(text) {
  try {
    return Boolean(
      require("./electron-module.cjs").load("net-cause.cjs").classifyNetworkError(text)?.network,
    );
  } catch {
    return false;
  }
}

/**
 * Whether a job ended because a source was limited (403/429), failing (5xx) or out of reach, not because of the
 * release or its installer. `feedFailure` names the last reason a vendor feed gave no installer. Pure.
 */
function transientCause(id, result, feedFailure) {
  const texts = [result?.error, result?.vendorUpdateFailed, result?.notice];
  if (!result?.ok || result?.upToDate) {
    try {
      texts.push(feedFailure?.(id));
    } catch {
      /* no reason is known */
    }
  }
  return texts.some((text) => {
    const said = String(text || "");
    return said !== "" && (TRANSIENT_TEXT.test(said) || networkCause(said));
  });
}

/** The pause before a limited or unreachable source is asked once more (`FRIDAY_RETRY_PAUSE_MS`, else 5 s). */
function retryPause(deps = {}, env = process.env) {
  if (Number.isFinite(deps.retryPauseMs)) return Math.max(0, deps.retryPauseMs);
  const raw = env.FRIDAY_RETRY_PAUSE_MS ?? process.env.FRIDAY_RETRY_PAUSE_MS;
  return raw !== undefined && Number.isFinite(Number(raw)) ? Math.max(0, Number(raw)) : 5000;
}

/** The entry's own version line pattern (`probe.versionPattern`), or null. */
function patternOf(entry) {
  const text = entry?.probe?.versionPattern;
  if (typeof text !== "string" || !text) return null;
  try {
    return new RegExp(text, "i");
  } catch {
    return null;
  }
}

/** The version number a copy of a tool answers with, or "" when it cannot be run. */
function versionIn(dir, entry, deps = {}) {
  const exists = deps.exists || fs.existsSync;
  const run =
    deps.run ||
    ((exe, args) =>
      require("node:child_process").execFileSync(exe, args, {
        encoding: "utf8",
        timeout: 15_000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }));
  for (const name of deps.only ? [deps.only] : entry?.probe?.cmd || []) {
    const exe = path.join(dir, name);
    if (!exists(exe)) continue;
    try {
      const text = String(run(exe, entry.probe.args || ["--version"]));
      // The line that carries the package version (adb prints its protocol version, 1.0.41, first).
      const named = patternOf(entry)?.exec(text)?.[1];
      if (named) return named;
      const found = /\d+(?:\.\d+)+/.exec(text);
      if (found) return found[0];
    } catch {
      /* a copy that does not run is not a candidate */
    }
  }
  return "";
}

/**
 * The folders winget unpacks a portable package into (`%LOCALAPPDATA%\\Microsoft\\WinGet\\Packages\\<Id>_<source>\\`, and one
 * level below it: Google.PlatformTools keeps adb in `platform-tools`). A tool with no `probe.dirs` entry for it was never
 * seen there, so an update that landed in that folder looked "shadowed" by an older copy found first on PATH.
 */
function wingetPackageDirs(entry, env, deps = {}) {
  // Most entries carry no `install.winget` (the Install Manager row of the tool names the id): the row's id answers then.
  const id = String(entry?.install?.winget || deps.tool?.winget || "");
  const base = env.LOCALAPPDATA;
  if (!id || !base) return [];
  const readdir =
    deps.readdir ||
    ((dir) =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name));
  const out = [];
  try {
    const packages = path.join(base, "Microsoft", "WinGet", "Packages");
    for (const name of readdir(packages)) {
      if (!name.toLowerCase().startsWith(`${id.toLowerCase()}_`)) continue;
      const top = path.join(packages, name);
      out.push(top);
      try {
        for (const sub of readdir(top)) out.push(path.join(top, sub));
      } catch {
        /* a package folder with nothing below it */
      }
    }
  } catch {
    /* no winget packages folder on this PC */
  }
  return out;
}

/**
 * The folder winget exposes portable packages in (`%LOCALAPPDATA%\\Microsoft\\WinGet\\Links`: one alias file per command, a
 * link to the file inside the package folder). It is on the user's PATH, so the copy it names is the one that answers
 * first when PATH lists it before the older one.
 */
function wingetLinksDir(env) {
  const base = env?.LOCALAPPDATA;
  return base ? path.join(base, "Microsoft", "WinGet", "Links") : "";
}

/**
 * The full path of the copy of a tool that PATH finds first (the one that answers when FRIDAY or the user types its
 * command), or "". Never throws.
 */
function firstCopyOnPath(entry, deps = {}) {
  try {
    const env = deps.env || process.env;
    const exists = deps.exists || fs.existsSync;
    for (const dir of String(env.PATH || "")
      .split(deps.delimiter || path.delimiter)
      .filter(Boolean))
      for (const name of entry?.probe?.cmd || []) {
        const exe = path.join(dir, name);
        if (exists(exe)) return exe;
      }
  } catch {
    /* nothing to name */
  }
  return "";
}

/**
 * An update that landed beside an older copy of the same tool (winget's CMake 4.4.4 under Program Files and the
 * vendor's 4.4.5 unpacked under runtime\\; Pandoc 3.12.1 per user and 3.13 for the machine): every folder that
 * holds the tool is asked for its version, and when the copy that PATH finds first is not the newest, the newest
 * copy's folder goes in front of PATH for this process and, through `first` in runtime\\managed-path.json, for
 * FRIDAY from now on. The older copy stays installed and nothing outside FRIDAY changes. Returns
 * { dir, version } for the copy now used first, or null when the first copy already is the newest. Never throws.
 */
function preferNewestCopy(root, entry, tool, deps = {}) {
  try {
    const { copies, onPath } = copiesOf(root, entry, tool, deps);
    if (copies.length < 2) return null;
    const winner =
      copies.find((copy) =>
        onPath.some((p) => path.normalize(p).toLowerCase() === copy.dir.toLowerCase()),
      ) || copies[0];
    const best = newestOf(copies);
    if (best.dir.toLowerCase() === winner.dir.toLowerCase() || !newer(best.version, winner.version))
      return null;
    return preferFolder(root, best.dir, deps) ? best : null;
  } catch {
    return null;
  }
}

/**
 * One folder goes in front of PATH: for this process, and through `first` in runtime\\managed-path.json for FRIDAY from
 * now on. Nothing outside FRIDAY changes. True when it was recorded. Never throws.
 */
function preferFolder(root, dir, deps = {}) {
  try {
    if (!dir) return false;
    const env = deps.env || process.env;
    const delimiter = deps.delimiter || path.delimiter;
    const managed = deps.managedPath || require("./electron-module.cjs").load("managed-path.cjs");
    if (!managed.preferManaged(root, dir)) return false;
    env.PATH = managed.withFirstPath(env.PATH, [dir], delimiter);
    return true;
  } catch {
    return false;
  }
}

/** The copy with the highest version of a list of `{ dir, version }`, or null. Pure. */
function newestOf(copies) {
  let best = null;
  for (const copy of copies || []) if (!best || newer(copy.version, best.version)) best = copy;
  return best;
}

/**
 * Every folder that holds a copy of the tool, asked for its version: PATH, the copy FRIDAY installed itself, the
 * entry's `probe.dirs` (uv's own installer uses %USERPROFILE%\\.local\\bin) and winget's Packages and Links folders.
 * `{ copies: [{ dir, version }], onPath }`. Never throws.
 */
function copiesOf(root, entry, tool, deps = {}) {
  try {
    const env = deps.env || process.env;
    const delimiter = deps.delimiter || path.delimiter;
    const seen = new Set();
    const dirs = [];
    const add = (raw) => {
      // One spelling per folder ("/prog/Pandoc" and "\\prog\\Pandoc" are the same place on Windows).
      const dir = raw ? path.normalize(String(raw)) : "";
      const key = dir.toLowerCase();
      if (dir && !seen.has(key)) {
        seen.add(key);
        dirs.push(dir);
      }
    };
    const onPath = String(env.PATH || "")
      .split(delimiter)
      .filter(Boolean);
    for (const dir of onPath) add(dir);
    let installed = null;
    try {
      installed = tool
        ? (
            deps.installedBin ||
            require("./electron-module.cjs").load("managed-install.cjs").installedBin
          )(root, tool)
        : null;
    } catch {
      installed = null;
    }
    if (installed?.bin) add(path.dirname(installed.bin));
    for (const text of entry?.probe?.dirs || []) {
      const dir = String(text)
        .replace(/%([^%]+)%/g, (_m, name) => env[name] ?? "\0")
        .replace(/^.*\0.*$/, "");
      // A versioned folder (`%ProgramFiles%\\qpdf*\\bin`: winget's QPDF.QPDF installs into "qpdf 12.3.2\\bin", which is not
      // on PATH) is matched against the folders that exist, the way every scan matches it (managed-path expandProbeDir).
      if (dir.includes("*")) {
        try {
          const managed = deps.managedPath?.expandProbeDir
            ? deps.managedPath
            : require("./electron-module.cjs").load("managed-path.cjs");
          for (const found of managed.expandProbeDir(dir, deps.readdir || null)) add(found);
        } catch {
          /* a pattern that cannot be matched names no copy */
        }
      } else add(dir);
    }
    for (const dir of wingetPackageDirs(entry, env, { ...deps, tool })) add(dir);
    add(wingetLinksDir(env));
    const copies = dirs
      .map((dir) => ({ dir, version: versionIn(dir, entry, deps) }))
      .filter((copy) => copy.version);
    return { copies, onPath };
  } catch {
    return { copies: [], onPath: [] };
  }
}

/**
 * A release the ledger calls installed or shadowed, while detection still reads an older copy, is looked at again
 * on every run instead of being trusted for good (a newer copy that was not found when it was installed, a PATH
 * that was not refreshed yet, a copy the owner removed since). Never throws. Returns one of:
 *  - `{ verdict: "front", dir, version, promoted }`: a copy at the release (or newer) is used first; `promoted` when
 *    this run put it first (managed-path `first`), false when PATH already found it first;
 *  - `{ verdict: "shadowed" }`: such a copy exists but cannot be put first, or no copy answered the probe; the ledger
 *    stands;
 *  - `{ verdict: "gone" }`: no copy at the release is anywhere FRIDAY looks; the release is installed again (once).
 */
function revisitTried(root, entry, tool, to, deps = {}) {
  try {
    const { copies } = copiesOf(root, entry, tool, deps);
    const best = newestOf(copies);
    // No copy answered at all: the probe could not reach the one detection read, which says nothing about the release.
    if (!best) return { verdict: "shadowed" };
    if (newer(to, best.version)) return { verdict: "gone" };
    const front = preferNewestCopy(root, entry, tool, deps);
    if (front && !newer(to, front.version))
      return { verdict: "front", dir: front.dir, version: front.version, promoted: true };
    // Detection read an older copy, yet the one PATH finds first already answers with the release: it is in use, and
    // nothing was moved, so no line says it is used first "from now on".
    const first = frontCopy(entry, deps);
    if (first?.version && !newer(to, first.version))
      return {
        verdict: "front",
        dir: path.dirname(first.file),
        version: first.version,
        promoted: false,
      };
    return { verdict: "shadowed" };
  } catch {
    return { verdict: "shadowed" };
  }
}

/**
 * The copy that really answers first on PATH, asked for its own version (a PATH read again from the registry first, so
 * a folder an install created a moment ago counts). `{ file, version }`, or null when no copy answers. Never throws.
 * A tool is "shadowed" only when this copy is older than the release that was installed; the older number the
 * Install Manager read before (a copy FRIDAY unpacked itself, a probe from before the update) says nothing about PATH.
 */
function frontCopy(entry, deps = {}) {
  try {
    const file = firstCopyOnPath(entry, deps);
    if (!file) return null;
    const version = versionIn(path.dirname(file), entry, { ...deps, only: path.basename(file) });
    return version ? { file, version } : { file, version: "" };
  } catch {
    return null;
  }
}

/**
 * Where the older copy that wins on PATH lives and the one step that fixes it (FRIDAY never deletes or reorders the
 * user's own PATH): " (C:\\...\\adb.exe; remove that copy or move its folder after the newer one in Environment Variables)".
 */
function shadowWhere(entry, deps = {}, front = null) {
  const winner = front?.file || firstCopyOnPath(entry, deps);
  if (!winner) return "";
  // A link (a winget alias, a pip or pipx launcher) says where it really points: the older copy is that file, not the link.
  let real = "";
  try {
    real = (deps.realpath || fs.realpathSync)(winner);
  } catch {
    real = "";
  }
  const where =
    real && path.normalize(real).toLowerCase() !== path.normalize(winner).toLowerCase()
      ? `${winner} -> ${real}`
      : winner;
  return ` (${where}; remove that copy, or move its folder below the newer one in the PATH list of Environment Variables)`;
}

/**
 * The plan rows this PC does not carry, counted against the whole list: "; 2 of 47 do not apply to this PC", or ""
 * when every row applies. Only the count: a tool this PC does not carry is never named in the console (its reason is
 * in runtime\\toolkit-decisions.json for the Doctor). Pure.
 */
function notHereNote(plan) {
  const rows = Array.isArray(plan) ? plan : [];
  const skipped = rows.filter((row) => row.action === "skip").length;
  if (!skipped) return "";
  return `; ${skipped} of ${rows.length} ${skipped === 1 ? "does" : "do"} not apply to this PC`;
}

/** What a finished update turned out to be, from the job result and the version seen afterwards. Pure. */
function updateOutcome(result, to, seen, transient = false) {
  // The source, not the release, failed: the next run asks again.
  if (transient) return "unreached";
  if (!result?.ok) return "failed";
  if (result.vendorUpdateFailed) return "failed";
  // The administrator prompt was declined: nothing was installed, whatever copy answers now (one found beside it, put first
  // on PATH, is not this run's install). The ledger says what happened, so a later run never reasons from an install.
  if (result.declined) return "declined";
  // A copy winget did not install is not "nothing newer": the next run's note says which of the two it was.
  // The copy winget manages already is the release (SQLite): installed when it now answers first, else shadowed.
  if (result.managedCopy) return seen && newer(to, seen) ? "shadowed" : "installed";
  if (result.outsideWinget) return "outside-winget";
  if (result.upToDate) return "current";
  if (seen && !newer(to, seen)) return "installed";
  return seen ? "shadowed" : "installed";
}

/** How long one install may run before the build moves on (minutes in FRIDAY_PREFETCH_TOOLKIT_TIMEOUT_MIN). */
function jobLimitMs(env = process.env, elevated = false) {
  const minutes = Number(env.FRIDAY_PREFETCH_TOOLKIT_TIMEOUT_MIN);
  const base = Number.isFinite(minutes) && minutes > 0 ? minutes : 30;
  return Math.round(base * (elevated ? 1.5 : 1) * 60 * 1000);
}

/** Seconds the newest-release check may take in all (FRIDAY_PREFETCH_TOOLKIT_CHECK_SECONDS, else 90), in ms. */
function checkBudgetMs(env = process.env) {
  const raw = String(env.FRIDAY_PREFETCH_TOOLKIT_CHECK_SECONDS ?? "").trim();
  const seconds = Number(raw);
  return raw !== "" && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 90_000;
}

/** The epoch ms the calling step must be finished by (`FRIDAY_STEP_DEADLINE_MS`, set by Doctor), or null. */
function stepDeadline(env = process.env) {
  const at = Number(env.FRIDAY_STEP_DEADLINE_MS);
  return Number.isFinite(at) && at > 0 ? at : null;
}

/** With less than this left before the deadline no new install starts. */
const DEADLINE_MARGIN_MS = 60_000;

/**
 * The ids this run is limited to (`FRIDAY_PREFETCH_TOOLKIT_ONLY`, a comma list: Doctor names the rows it repairs), or
 * null for every tool. A list that names no tool of the toolkit is no list: the whole toolkit runs.
 */
function onlyIds(env = process.env, entries = []) {
  const wanted = String(env.FRIDAY_PREFETCH_TOOLKIT_ONLY || "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  if (!wanted.length) return null;
  const hit = new Set(
    entries.filter((entry) => wanted.includes(String(entry.id).toLowerCase())).map((e) => e.id),
  );
  return hit.size ? hit : null;
}

/** A wall-clock allowance for the questions to the release feeds; `expired` stays true once one went unanswered. */
function checkBudget(ms, now = Date.now) {
  return { until: now() + ms, now, expired: false, skipped: [] };
}

const TIMED_OUT = Symbol("check budget spent");

/** `promise`, or TIMED_OUT when the budget is spent first (the late answer is dropped, never an unhandled rejection). */
function askWithin(promise, budget) {
  if (!budget) return promise;
  const left = budget.until - budget.now();
  if (budget.expired || left <= 0) {
    budget.expired = true;
    Promise.resolve(promise).catch(() => undefined);
    return Promise.resolve(TIMED_OUT);
  }
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), left);
    }),
  ]).then(
    (value) => {
      clearTimeout(timer);
      if (value === TIMED_OUT) budget.expired = true;
      return value;
    },
    (err) => {
      clearTimeout(timer);
      throw err;
    },
  );
}

/**
 * The one status line of a phase that can be quiet for a long time (the PC probe, the newest-release check): on a real
 * console the LiveLine shows it; anywhere else a plain line follows every `ms` (15 s) so a log never goes silent.
 */
function heartbeatOf({ log, live, ms }) {
  let text = "";
  let timer = null;
  const every = Number.isFinite(ms) && ms > 0 ? ms : 15_000;
  return {
    say(next) {
      text = String(next);
      if (live) live.start(text);
      else if (!timer) {
        timer = setInterval(() => log(`${PREFIX} ${text}`), every);
        timer.unref?.();
      }
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      live?.stop();
    },
  };
}

/** Does a tool that cannot be installed fail the step? Off by default: it is a notice (opt in with FRIDAY_SETUP_STRICT=1). */
function strict(env = process.env) {
  return setupNotices.isStrict(env);
}

/**
 * Whether this PC's setup plan lets the optional CUDA Toolkit be installed: an NVIDIA card, a driver that reports
 * CUDA 12, a compute capability the plan accepts (its CUDA libraries row is not skipped), a line that may carry it and
 * room on the disk. The driver alone is not enough. `plan` is the JSON of `prefetch-models.cjs --plan --json` (or null
 * when it could not be read, which keeps the toolkit waiting). Pure.
 */
function cudaToolkitGate(plan, entry = {}) {
  const pc = plan && plan.pc;
  if (!pc) return { ok: false, reason: "this PC's plan could not be read, so it waits" };
  if (!pc.gpu) return { ok: false, reason: "this PC's plan found no NVIDIA graphics card" };
  if (!pc.cudaDriver)
    return { ok: false, reason: "the NVIDIA driver does not report CUDA 12 or newer" };
  const libs = (plan.skipped || []).find((row) => row.id === "cuda-libs");
  if (libs)
    return { ok: false, reason: String(libs.reason || "the plan skips the CUDA libraries") };
  const wait = (plan.required || []).find((row) => row.id === "cuda-libs");
  if (wait && wait.action === "defer")
    return { ok: false, reason: "waits for a better moment (offline, metered line or battery)" };
  const free = Number(pc.diskFreeGb);
  const need = ((Number(entry.approxBytes) || 0) * 1.3) / 1e9;
  if (Number.isFinite(free) && free > 0 && need > free - 1)
    return {
      ok: false,
      reason: `not enough free disk space (${need.toFixed(1)} GB needed, ${free} GB free)`,
    };
  return { ok: true, reason: "" };
}

/**
 * The rows that fit on the target drive. Every row that installs or updates needs its size plus 30% (an installer is
 * unpacked beside the download), and 1 GB stays free. With a number that was not measured nothing is blocked. When the
 * sum is more than the free space the rows are taken in order and each one that no longer fits is named with the
 * reason `not enough disk space: needs X GB, Y GB free`. Pure.
 */
function diskPlan(plan, freeBytes, { systemFreeBytes, homeOf: homeFor } = {}) {
  const GIB = 1e9; // one GB of disk is 1e9 bytes, as every printed size says it
  const todo = plan.filter((row) => row.action === "install" || row.action === "update");
  const need = (row) => (Number(row.bytes) || 0) * 1.3;
  const sum = (rows) => rows.reduce((total, row) => total + need(row), 0);
  const gb = (bytes) => (bytes / 1e9).toFixed(1);
  // A PC tool (winget, an installer) lands on the system drive, a FRIDAY tool under the FRIDAY folder: each group is
  // checked against its own drive. A drive that was not measured blocks nothing.
  const onSystem = (row) => typeof homeFor === "function" && homeFor(row) === "machine";
  const groups = [
    { rows: todo.filter((row) => !onSystem(row)), free: Number(freeBytes), drive: "" },
    {
      rows: todo.filter(onSystem),
      free: Number(systemFreeBytes),
      drive: " on the system drive",
    },
  ];
  const needBytes = sum(todo);
  const blocked = {};
  const reasons = [];
  for (const { rows, free, drive } of groups) {
    if (!rows.length || !Number.isFinite(free) || free <= 0) continue;
    const groupNeed = sum(rows);
    if (groupNeed <= free - GIB) continue;
    const reason = `not enough disk space${drive}: needs ${gb(groupNeed)} GB, ${gb(free)} GB free`;
    reasons.push(reason);
    let left = free - GIB;
    for (const row of rows) {
      if (need(row) <= left) left -= need(row);
      else blocked[row.id] = reason;
    }
  }
  const known = Number.isFinite(Number(freeBytes)) && Number(freeBytes) > 0;
  return {
    ok: reasons.length === 0,
    needBytes,
    freeBytes: known ? Number(freeBytes) : null,
    blocked,
    reason: reasons.join("; "),
  };
}

/** The free bytes on the drive of `dir`, or null when it cannot be read (a folder that is not there). */
function freeBytesOf(dir) {
  try {
    if (!fs.existsSync(dir)) return null;
    const stat = fs.statfsSync(dir);
    const free = Number(stat.bavail) * Number(stat.bsize);
    return Number.isFinite(free) ? free : null;
  } catch {
    return null;
  }
}

/**
 * The entries one run looks at: what is installed by default, plus the OPTIONAL list when the owner switched it on.
 * An ON-DEMAND entry (the `onDemand` list) is never part of a run: the Install Manager installs it when a feature asks.
 */
/** Fallback kinds that fetch the same file from somewhere that is not the vendor: never trusted without a pinned hash. */
const UNOFFICIAL_FALLBACKS = new Set(["release-copy", "mirror", "proxy"]);

/**
 * True when the entry has an install record that names no `source` for the pin resolver (or says
 * `fetchPolicy: "official-only"`, the CUDA Toolkit): such a file, which FRIDAY runs, may only come from the vendor's own
 * page or the package manager that checks it, never from a release copy or a mirror that no checksum can judge.
 */
function officialOnly(entry = {}) {
  const install = entry.install;
  if (!install) return false;
  return install.fetchPolicy === "official-only" || !install.source;
}

/** The fallbacks of an entry that may be tried: all of them with a pinned hash, only the official ones without. */
function allowedFallbacks(entry = {}) {
  const list = Array.isArray(entry.install?.fallbacks) ? entry.install.fallbacks : [];
  return officialOnly(entry)
    ? list.filter((item) => !UNOFFICIAL_FALLBACKS.has(String(item?.kind)))
    : list;
}

function entriesOf() {
  return config.prefetch;
}

async function readFacts(deps = {}) {
  if (deps.facts !== undefined) return deps.facts;
  try {
    if (deps.hardware) return gateFactsOf(deps.hardware);
    const env = deps.env || process.env;
    const record = deps.root ? require("./prefetch-models.cjs").readPcRecord(deps.root, env) : null;
    if (record?.facts) {
      const fromRecord = gateFactsOf(record.facts);
      if (fromRecord && fromRecord.ramGb > 0) return fromRecord;
    }
    // An injected toolchain is a stand-in for a run that has no PC to read (the tests): the real hardware is not probed.
    if (deps.fitOnly && deps.toolchain) return null;
    const hardware = require("./electron-module.cjs").load("hardware.cjs");
    const detected = await hardware.detectHardware({});
    // The derived facts carry the capability half (firmware virtualization, system drive, Edge, AVX2); the raw object
    // is the fallback when the derivation is not there.
    return gateFactsOf(
      typeof hardware.hardwareFacts === "function" ? hardware.hardwareFacts(detected) : detected,
    );
  } catch {
    return null;
  }
}

/** Why the whole step is skipped, or "" when it runs. Pure. */
function skipReason(env = process.env, platform = process.platform) {
  if (!enabled(env, "FRIDAY_PREFETCH") || !enabled(env, "FRIDAY_PREFETCH_TOOLKIT")) {
    return "turned off (FRIDAY_PREFETCH / FRIDAY_PREFETCH_TOOLKIT)";
  }
  if (platform !== "win32") return "these tools are installed on Windows only";
  if (String(env.FRIDAY_OFFLINE || "") === "1") return "offline build";
  if ((env.CI || env.GITHUB_ACTIONS) && String(env.FRIDAY_PREFETCH || "") !== "1") {
    return "hosted CI does not pull tools on every run";
  }
  return "";
}

/** An installer above this many bytes is not fetched to move a supported tool by a patch or a minor release. */
const BIG_UPDATE_BYTES = 150_000_000;

const majorOf = (version) => {
  const found = /\d+/.exec(String(version || ""));
  return found ? Number(found[0]) : NaN;
};

/**
 * Whether an installed tool is moved to a newer release now, later, or not at all. Pure.
 *
 *   entry   the toolkit entry (`approxBytes`, `minVersion`, and `updatePolicy`: "supported-ok" keeps a supported copy when the
 *           installer is big, "always" moves it whenever a release is newer; without the field a big installer is
 *           "supported-ok", a small one "always"), `securityFlag` or `options.security` for a release the feed marks as a fix
 *   have / next   the installed and the newest version
 *   line    `{ tier }` of electron/net-line.cjs (fast, ok, slow, crawl); not measured is "ok"
 *   options `{ force }` the owner's switch (FRIDAY_PREFETCH_TOOLKIT_UPDATE_NEWEST=1): move to the newest whatever it costs
 *
 * Returns `{ action: "update" | "keep", reason, notice? }`. A tool is moved when its copy is older than `minVersion` (no longer
 * supported), when the release is a security fix, or when it is a new major version (on a slow or crawling line only with
 * `force`; a `versionScheme: "calendar"` entry has none); a patch or minor release of a supported copy is moved only when the installer is small and the line is fast
 * or ok. A kept tool says so with the size, so nothing a person did not need is fetched on a slow line (a 2.1 GB
 * installer for 0.40.22 -> 0.40.24).
 */
function updateDecision(entry = {}, have, next, line = {}, options = {}) {
  const tier = String(line?.tier || "ok");
  const slow = tier === "slow" || tier === "crawl";
  const bytes = Number(entry.approxBytes) || 0;
  const policy =
    entry.updatePolicy === "always" || entry.updatePolicy === "supported-ok"
      ? entry.updatePolicy
      : bytes > BIG_UPDATE_BYTES
        ? "supported-ok"
        : "always";
  const size = bytes > 0 ? ` (${mb(bytes)})` : "";
  const keep = (reason, why) => ({
    action: "keep",
    reason,
    notice: `${next} is available${size}; the installed ${shortVersion(have)} is supported, so ${why}`,
  });
  if (options.force === true) return { action: "update", reason: "forced" };
  const unsupported = Boolean(entry.minVersion) && newer(entry.minVersion, shortVersion(have));
  const security = Boolean(entry.securityFlag || options.security);
  // A calendar-versioned tool (LibreOffice 25.8 -> 26.2) has a new "major" twice a year: that is a feature release, not a break.
  const major = entry.versionScheme !== "calendar" && majorOf(next) > majorOf(have);
  if (unsupported || security || major) {
    const reason = unsupported ? "unsupported" : security ? "security" : "major";
    // A line that is slow or crawls does not carry a large installer for a release nobody asked for yet.
    if (slow && !unsupported && !security)
      return keep(reason, "it is not fetched on this slow line (update from the Install Manager)");
    return { action: "update", reason };
  }
  if (slow)
    return keep(
      "slow-line",
      "it is not fetched on this slow line (update from the Install Manager)",
    );
  if (policy === "supported-ok" && bytes > BIG_UPDATE_BYTES)
    return keep("big-installer", "it is not fetched now (update from the Install Manager)");
  return { action: "update", reason: "newer" };
}

/**
 * One row per toolkit entry. `detected` maps id -> {installed, version};
 * `latest` maps id -> newest version string. Pure, so a test can read it.
 */
function toolkitPlan({
  detected = {},
  latest = {},
  update = true,
  elevated = true,
  force = false,
  gates = {},
  facts = null,
  fitFacts = null,
  planRows = null,
  exists = (file) => fs.existsSync(file),
  known = () => true,
  env = process.env,
  entries = config.prefetch,
  line = null,
} = {}) {
  return entries.map((entry) => {
    const base = {
      id: entry.id,
      why: entry.why,
      bytes: entry.approxBytes,
      elevated: Boolean(entry.elevated),
      ...(entry.uac ? { uac: true } : {}),
      ...(officialOnly(entry) ? { officialOnly: true } : {}),
    };
    const have = detected[entry.id];
    // An entry of the ON-DEMAND kind is never installed by a run; the Install Manager does it when a feature asks.
    if (entry.verdict === "ON-DEMAND" && !have?.installed) {
      return { ...base, action: "skip", note: "on demand: installed when a feature needs it" };
    }
    // A font (or other file) that Windows already has makes the entry pointless.
    if (entry.skipIfFile && !have?.installed) {
      const file = String(entry.skipIfFile).replace(/%([^%]+)%/g, (_m, name) => env[name] || "");
      if (exists(file)) {
        return {
          ...base,
          action: "skip",
          note: String(entry.skipIfFileReason || "already present on this PC"),
        };
      }
    }
    // The newer `requires` values (nvidia, amd, intel; "amd|intel" is either): no matching GPU means a skip.
    const vendors = gpuVendorsOf(entry.requires);
    if (vendors.length && entry.requires !== "nvidia-gpu" && !have?.installed) {
      if (!facts) {
        return { ...base, action: "skip", note: "GPU not measured, so it waits" };
      }
      if (!vendors.some((vendor) => (facts.gpus || []).includes(vendor))) {
        return { ...base, action: "skip", note: "no GPU available" };
      }
    }
    // The PC fit (memory, free disk, virtualization, edition, Edge, the voice plan): an entry this PC does not fit is
    // not part of its plan. It stays in the catalogue and the Install Manager; only the plan decisions say why.
    // FRIDAY_PREFETCH_TOOLKIT_OPTIONAL=1 (`force`) is the owner's silent override that installs it anyway.
    // The plan's row for this entry (electron/plan-platform.cjs toolkitRows) is the decision; the same gate answers only
    // when no plan is recorded.
    const fromPlan = planRows?.get(entry.id);
    const unfit =
      !have?.installed && !force
        ? fromPlan
          ? fromPlan.state === "skipped-by-plan"
            ? String(fromPlan.reason || "this PC's plan does not carry it")
            : ""
          : fitReason(entry, fitFacts || facts)
        : "";
    if (unfit) return { ...base, action: "skip", gated: true, note: unfit };
    if (entry.install && !have?.installed && !known(entry)) {
      return {
        ...base,
        action: "skip",
        note: "its Install Manager row is not shipped yet; install it from the Install Manager when it appears",
      };
    }
    if (
      entry.requires === "nvidia-gpu" &&
      !detected["NVIDIA Driver"]?.installed &&
      !have?.installed
    ) {
      // A PC whose GPUs were measured and has none from NVIDIA has no GPU for this row at all.
      if (facts && !(facts.gpus || []).includes("nvidia")) {
        return { ...base, action: "skip", note: "no GPU available" };
      }
      return { ...base, action: "skip", note: "no NVIDIA GPU driver on this PC" };
    }
    // A tool the plan of this PC gates (the CUDA Toolkit) waits, with the plan's reason, until the plan lets it in.
    if (gates[entry.id]?.ok === false && !have?.installed) {
      return { ...base, action: "skip", note: `this PC's plan: ${gates[entry.id].reason}` };
    }
    if (have?.unsupported && !have.installed) {
      return {
        ...base,
        action: "skip",
        note:
          entry.unsupportedNote && /home/i.test(String(have.manual || ""))
            ? String(entry.unsupportedNote)
            : String(have.manual || "not available on this PC"),
      };
    }
    if (entry.elevated && !elevated && !have?.installed) {
      return {
        ...base,
        action: "skip",
        note: "administrator tools are switched off for this build",
      };
    }
    if (!have?.installed) return { ...base, action: "install" };
    // A copy older than the line the toolkit supports (.NET 8, out of support since 10 November 2026) stays
    // installed; the supported line is installed beside it and `dotnet` then answers with the newest SDK.
    if (entry.minVersion && have.version && newer(entry.minVersion, shortVersion(have.version))) {
      return { ...base, action: "install", older: have.version, minVersion: entry.minVersion };
    }
    const next = latest[entry.id];
    if (next && have.version && newer(next, have.version)) {
      if (!update) return { ...base, action: "outdated", from: have.version, to: next };
      const decision = updateDecision(entry, have.version, next, line || {}, {
        // The owner's switches: this step's own, and the one setup shares (FRIDAY_SETUP_UPDATE=1: take the newest now).
        force:
          String(env.FRIDAY_PREFETCH_TOOLKIT_UPDATE_NEWEST || "") === "1" ||
          String(env.FRIDAY_SETUP_UPDATE || "").trim() === "1",
      });
      // A supported copy that is not worth the download stays; the notice says what is available and the cost.
      if (decision.action === "keep")
        return {
          ...base,
          action: "outdated",
          from: have.version,
          to: next,
          note: decision.notice,
          supported: true,
        };
      return {
        ...base,
        action: "update",
        from: have.version,
        to: next,
        updateReason: decision.reason,
      };
    }
    return { ...base, action: "keep", version: have.version || "" };
  });
}

/** Status words in colour on a terminal (NO_COLOR turns it off), plain text in a log file. */
function colourLog(stream = process.stdout, env = process.env) {
  const { colourWanted } = require("./download-board.cjs");
  if (!colourWanted(stream, env)) return (line) => console.log(line);
  const colours = [
    [/^\[(?:FRIDAY|friday)\] (ok) /, "32"],
    [/^\[(?:FRIDAY|friday)\] (FAIL|ACTION REQUIRED|RESTART WINDOWS) ?/, "31;1"],
    [/^\[(?:FRIDAY|friday)\] (INFO) /, "33"],
    [/^\[(?:FRIDAY|friday)\] (fetching|updating) /, "36"],
  ];
  return (line) => {
    for (const [pattern, code] of colours) {
      if (pattern.test(line)) {
        console.log(
          line.replace(pattern, (all, word) => all.replace(word, `\x1b[${code}m${word}\x1b[0m`)),
        );
        return;
      }
    }
    console.log(line);
  };
}

/**
 * The decisions of one run, the quiet record the Doctor reads: `{id, role, reason}` for every entry this PC's plan does
 * not carry (it does not fit, or it is an Install Manager row). Nothing here is printed. Pure.
 */
function toolkitDecisions(plan = [], { onDemand = config.onDemand || [] } = {}) {
  return [
    ...plan
      .filter((row) => row.action === "skip")
      .map((row) => ({
        id: row.id,
        role: "tool",
        reason: String(row.note || "not part of this PC's plan"),
      })),
    ...onDemand.map((entry) => ({
      id: entry.id,
      role: "tool",
      reason: `Install Manager: ${entry.reason}`,
    })),
  ];
}

/** Attaches the decisions to the result rows without making them part of the array's own entries. */
function withDecisions(rows, decisions) {
  Object.defineProperty(rows, "decisions", { value: decisions, enumerable: false });
  return rows;
}

/**
 * The decisions of this run, written quietly to <root>/runtime/toolkit-decisions.json for the Doctor with the PC they
 * were made for (scripts/setup-ledger.cjs); best effort.
 */
function recordDecisions(root, decisions) {
  try {
    if (!root || !fs.existsSync(root)) return;
    require("./setup-ledger.cjs").writeDecisions(root, decisions);
  } catch {
    /* the record is quiet and best effort */
  }
}

/**
 * What became of each tool, in the setup ledger and the install inventory: the scan's finding (installed, version, where)
 * and the install result. A tool this PC does not carry is `skipped` with the plan's reason. Best effort.
 */
function recordToolItems(
  root,
  plan,
  detected,
  rows,
  { resolved = {}, latest = {}, after = {}, env = process.env } = {},
) {
  try {
    if (!root || !fs.existsSync(root)) return;
    const ledger = require("./setup-ledger.cjs");
    const outcome = new Map(rows.map((row) => [row.id, row]));
    const runId = String(env.FRIDAY_RUN_ID || "");
    const checkedAt = new Date().toISOString();
    for (const row of plan) {
      const id = `tool:${row.id}`;
      const found = detected[row.id];
      const result = outcome.get(row.id);
      if (row.action === "skip") {
        ledger.setItem(
          id,
          {
            state: "skipped",
            stage: "toolkit",
            kind: "tool",
            reason: row.note || row.reason || "this PC does not carry it",
          },
          { root },
        );
      } else if (result && result.ok === false) {
        ledger.setItem(
          id,
          {
            state: "failed",
            stage: "toolkit",
            kind: "tool",
            reason: String(result.error || "install failed"),
          },
          { root },
        );
      } else if (result?.restartRequired) {
        ledger.setItem(
          id,
          {
            state: "reboot-required",
            stage: "toolkit",
            kind: "tool",
            reason: "Windows asks for a restart to finish it",
          },
          { root },
        );
      } else if (result || found?.installed) {
        // What is on the PC now: the re-probe after an install or update, else the scan of this run (a kept tool).
        const changed =
          (row.action === "install" || row.action === "update") && result?.ok && !result.unchanged;
        const now = after[row.id] || null;
        const version = String(now?.version || (changed ? row.to : found?.version) || "");
        // The run's one version check: the newest stable a resolver or the feeds answered. A check that never ran
        // (Doctor, the build, a resolver offline) records no newest and no checkedAt.
        const newest = String(latest[row.id] || resolved[row.id]?.resolved?.version || "");
        const action = newest
          ? changed
            ? row.action
            : ledger.actionFor({ installed: true, version, newest })
          : changed
            ? row.action
            : "";
        ledger.setItem(
          id,
          {
            state: "verified",
            stage: "toolkit",
            kind: "tool",
            version,
            action,
            newest,
            checkedAt: newest ? checkedAt : "",
            runId,
          },
          { root },
        );
        const place = (changed ? now : found)?.home || (changed ? now : found)?.path || "";
        ledger.recordInventory(
          id,
          {
            kind: "tool",
            version,
            path: place,
            home: require("./electron-module.cjs")
              .load("install-inventory.cjs")
              .homeOf({ ...found, manager: found?.manager, path: place }, root),
          },
          { root },
        );
      }
    }
  } catch {
    /* the ledger is a record, not a gate */
  }
}

/** The Install Manager rows that are not part of setup (the old name of the list, kept for readers). */
function deferredList() {
  return (config.onDemand || []).map((entry) => ({ id: entry.id, reason: entry.reason }));
}

/**
 * The tool's row of the download board (scripts/download-board.cjs), coloured on a real console, plain in a log. A
 * running row is asked with the console `width` (the 12-cell row of the voice and pack steps, cut to the console);
 * the closing rows keep their full detail (version, size, speed, where it came from, the hash).
 */
function boardRow(row, idWidth, state, width) {
  // A name longer than the column is cut by the board's one rule (console-table shortId), so every row of the step lines up.
  const plain = require("./download-board.cjs").renderRow(row, idWidth, width);
  if (!require("./live-console.cjs").colorWanted(process.stdout)) return plain;
  const { paint } = require("./download-board.cjs");
  return plain
    .split("\n")
    .map((line) => paint(line, state))
    .join("\n");
}

/** winget's own narration of one install: the closing row says it once, so the raw lines stay for FRIDAY_VERBOSE=1. */
const WINGET_STEPS = [
  /^Downloading https?:\/\//i,
  /^Starting package install/i,
  /^Successfully installed/i,
  /^\[[^\]]+\] winget\b/i,
];

/**
 * winget's own one-sentence answers ("No installed package found matching input criteria." when the copy here was not
 * installed by winget under that id, "No applicable update found." when it has nothing newer). The closing row already
 * says which it was (fetched from the official installer, not installed by winget, or the newest winget offers), so
 * the raw sentence stays for FRIDAY_VERBOSE=1. They prove nothing about a winget install, so they never set proof.winget.
 */
const WINGET_ANSWERS = [
  /^No installed package found matching input criteria/i,
  /^No (?:applicable|available) (?:update|upgrade)s? found/i,
  /^No newer package versions are available/i,
];

/**
 * winget's narration of a portable install: the dependency list it reads from the manifest, the archive it unpacks, the
 * command alias it adds and its PATH notes. The closing row already says the tool landed (and FRIDAY refreshes PATH
 * itself), so these stay for FRIDAY_VERBOSE=1. Anchored, so a real error ("Installer failed with exit code: 1603", an
 * 0x8... HRESULT) matches none of them. They prove nothing about the install, so they never set proof.winget.
 */
const WINGET_CHATTER = [
  /^This package requires the following dependencies:?$/i,
  /^Installing dependencies:?$/i,
  /^Extracting archive\.*$/i,
  /^Successfully extracted archive\.?$/i,
  /^Command line alias added:/i,
  /^Review PATH for /i,
  /^Path environment variable modified; restart your shell/i,
];
/** The group headers of winget's dependency list ("- Packages"), only while that list is being printed. */
const WINGET_DEPENDENCY_GROUP =
  /^-\s*(?:Packages|Windows Features|Windows Libraries|External Dependencies)$/i;
/** One package id of winget's dependency list ("Microsoft.VCRedist.2015+.x64", with an optional "[>= 14.0]"). */
const WINGET_DEPENDENCY_ID = /^[A-Za-z0-9][\w+-]*(?:\.[\w+-]+)+(?:\s*\[[^\]]*\])?$/;
const WINGET_DEPENDENCY_HEADER =
  /^(?:This package requires the following dependencies|Installing dependencies):?$/i;

/**
 * The bar of a finished download waits here for its closing row: the closing row is drawn over it (one row per tool,
 * like the voice and pack steps), and any other message ends it with a newline first.
 */
let heldRow = null;
function settleHeldRow() {
  const end = heldRow;
  heldRow = null;
  if (end) end();
}

/** What the toolchain says when winget did not do the job and the vendor's own installer takes over. */
const FALLBACK_TEXT =
  /falling back to the vendor installer|downloading the vendor installer|the earlier sources did not install it|trying the next source/i;

/**
 * Print an Install Manager job event as the tool's row of the download board. Three modes, by where the output goes:
 *  - `tty` (this process' own console): one progress row redrawn in place (and ended with a newline before any other
 *    message);
 *  - `protocol` (a pipe under the live host, scripts/live-console.cjs): no cursor frame at all, one FRIDAYPROG record per
 *    second (scripts/download-board.cjs), which the host draws as ONE in-place row; the closing row is a FRIDAYDONE record;
 *  - neither (a log file, CI): a line at each 25% (never at 0%), a heartbeat after 60 s only while bytes grow.
 * Every mode reads speed and time left from one RowMeter (smoothed, no time left before a megabyte or three seconds).
 * winget's own lines (Found, Downloading, hash verified, Starting package install, Successfully installed) are collected,
 * not printed, and `.summary()` hands them to the closing row. Noise is dropped and a repeat is printed once. The
 * returned function has `.end()` to close an open bar. The third argument is kept for older callers.
 */
function eventPrinter(
  log,
  id,
  _legacyLine,
  {
    tty = false,
    protocol = false,
    out = process.stdout,
    idWidth = 14,
    now = Date.now,
    env = process.env,
    emitter = null,
  } = {},
) {
  const verbose = String(env.FRIDAY_VERBOSE || "") === "1";
  const boardModule = require("./download-board.cjs");
  // The row is sized to the console (61 to 81 columns, FRIDAY_COLUMNS from the live host): a row that wraps would leave a
  // stale copy of its first half on every redraw, so a live frame is one line.
  const width = () => require("./console-table.cjs").consoleWidth(env, out);
  const firstLine = (row) => String(row).split("\n")[0];
  const started = now();
  // The proof of ONE download: where it came from is read from the job's result at the end, never carried over from an
  // earlier attempt (a winget run that failed and a vendor installer that took over are two proofs, not one).
  const proof = {
    bytes: 0,
    wingetHash: false,
    vendorHash: false,
    winget: false,
    version: "",
    firstAt: 0,
    lastAt: 0,
  };
  const meter = new boardModule.RowMeter();
  const throttle = new boardModule.LogThrottle();
  const send = protocol ? emitter || boardModule.createProgressEmitter({ stream: out, now }) : null;
  let last = "";
  let shown = -1;
  let open = false;
  // A progress record is on the host's board and its closing record has not been sent.
  let announced = false;
  // winget is printing its dependency list: its group headers and bare package ids are part of it, any other line ends it.
  let inDeps = false;
  const seen = new Set();
  const close = () => {
    if (heldRow === close) heldRow = null;
    if (open) out.write("\n");
    open = false;
  };
  const rowFor = (percent, event, reading) => ({
    id,
    state: "running",
    percent,
    bytesDone: Number(event.bytesDone) || 0,
    bytesTotal: Number(event.bytesTotal) || 0,
    speed: reading.speed,
    eta: reading.eta,
  });
  const print = (event) => {
    if (!event) return;
    if (Number(event.bytesTotal) > 0) proof.bytes = Math.max(proof.bytes, Number(event.bytesTotal));
    if (event.source === "winget") proof.winget = true;
    if (event.verified === true) proof.vendorHash = true;
    const raw =
      event.progress != null
        ? event.progress
        : event.phase === "Downloading"
          ? event.percent
          : null;
    if (raw != null) {
      const percent = Math.max(0, Math.min(100, Math.round(Number(raw))));
      const at = now();
      if (!proof.firstAt && (Number(event.bytesDone) > 0 || percent > 0)) proof.firstAt = at;
      proof.lastAt = at;
      const reading = meter.push(
        {
          bytesDone: event.bytesDone,
          bytesTotal: event.bytesTotal,
          speedMbps: event.speedMbps,
          etaSeconds: event.etaSeconds,
          percent,
        },
        at,
      );
      if (protocol) {
        // The host draws; this process only reports (a record a second, none for a percent that did not change).
        send.progress(id, {
          bytesDone: Number(event.bytesDone) || 0,
          bytesTotal: Number(event.bytesTotal) || 0,
          speedMbps: Number(event.speedMbps) || 0,
          phase: "downloading",
          progress: Math.min(99, percent),
        });
        announced = true;
        return;
      }
      if (tty) {
        if (percent === shown) return;
        shown = percent;
        if (heldRow && heldRow !== close) settleHeldRow();
        require("./electron-module.cjs").load("activity.cjs").markBoardActive();
        out.write(
          `\r${firstLine(boardRow(rowFor(percent, event, reading), idWidth, percent >= 100 ? "done" : "running", width()))}\x1b[K`,
        );
        open = true;
        return;
      }
      // A log: a line at each 25%, never at 0% and never at the end (the closing row is the one at 100%); a heartbeat
      // only while bytes still arrive. The speed and time left change every second and are not a reason for a line.
      if (percent >= 100 || !throttle.should(percent, Number(event.bytesDone) || 0, at)) return;
      const line = boardRow(rowFor(percent, event, reading), idWidth, "running", width());
      if (line !== last) {
        last = line;
        close();
        log(line);
      }
      return;
    }
    if (!event.line) return;
    const text = tidyLine(event.line);
    if (!text) return;
    // The dependency list is read before the repeat check, so a repeated line still ends (or keeps) it.
    const dependency =
      inDeps && (WINGET_DEPENDENCY_GROUP.test(text) || WINGET_DEPENDENCY_ID.test(text));
    inDeps = WINGET_DEPENDENCY_HEADER.test(text) || dependency;
    if (seen.has(text)) return;
    // The closing line says an update that could not finish once, with its cause; the live line would say it twice.
    if (/^the newer official installer did not finish/i.test(text)) return;
    seen.add(text);
    const found = text.match(/^Found .+ Version (\S+)/i);
    const hashLine = /^Successfully verified installer hash/i.test(text);
    // The toolchain's own check of the official installer: the closing row says "sha256 ok" (proof.vendorHash), once.
    const verifying =
      event.phase === "Verifying" &&
      /^(?:checking the SHA-256\b|sha256 verified\b|hash matches\b)/i.test(text);
    if (verifying) {
      if (event.verified === true) proof.vendorHash = true;
      if (!verbose) return;
    }
    // winget did not do it and the vendor's own installer takes over: what winget proved belongs to a road not taken.
    if (FALLBACK_TEXT.test(text)) {
      proof.winget = false;
      proof.wingetHash = false;
    }
    const step = WINGET_STEPS.some((pattern) => pattern.test(text));
    if (found) proof.version = found[1];
    if (hashLine) proof.wingetHash = true;
    if (found || hashLine || step) proof.winget = true;
    const answer = WINGET_ANSWERS.some((pattern) => pattern.test(text));
    const chatter = dependency || WINGET_CHATTER.some((pattern) => pattern.test(text));
    if (
      !verbose &&
      (found || hashLine || step || answer || chatter || /\bPATH refreshed$/i.test(text))
    )
      return;
    const line = `${PREFIX} ${id.padEnd(idWidth)} ${text.slice(0, 260)}`;
    if (line !== last) {
      last = line;
      close();
      log(line);
    }
  };
  /** The row left the board without a closing row (a failed or abandoned download): its reason follows as a line. */
  const dropAnnounced = () => {
    if (protocol && announced) {
      send.done(id, { ok: true, skipped: true });
      announced = false;
    }
  };
  print.end = () => {
    close();
    dropAnnounced();
  };
  /** The download is over: the bar stays on its row until the closing row replaces it (or any other line ends it). */
  print.hold = () => {
    if (open) heldRow = close;
  };
  /**
   * The closing row: drawn over the bar of this download in one write, or logged when no bar is open. A protocol child sends
   * the closing record (`fields`, the finish() fields of the row) and the host draws it.
   */
  print.finish = (text, fields) => {
    if (protocol && fields) {
      announced = false;
      send.done(id, fields);
      return;
    }
    if (open && heldRow === close) {
      heldRow = null;
      open = false;
      out.write(`\r${text}\x1b[K\n`);
      return;
    }
    close();
    dropAnnounced();
    log(text);
  };
  /** What the job proved while it ran: size, time, hash and whether winget did it. */
  print.summary = () => {
    const at = now();
    const download =
      proof.firstAt && proof.lastAt > proof.firstAt ? (proof.lastAt - proof.firstAt) / 1000 : 0;
    return {
      bytes: proof.bytes,
      seconds: Math.max(0, (at - started) / 1000),
      // The seconds the bytes took to arrive (first to last progress event): the closing speed is read over these, not
      // over the install that follows the download.
      downloadSeconds: download,
      hash: proof.wingetHash || proof.vendorHash,
      wingetHash: proof.wingetHash,
      vendorHash: proof.vendorHash,
      winget: proof.winget,
      version: proof.version,
    };
  };
  return print;
}

/**
 * A tool whose vendor publishes no SHA-256 for its download (adb: Google lists none and the zip holds nothing to
 * sign). The resolver accepts a file without a digest only when it is a signed installer, so FRIDAY never installs
 * such a zip outside winget; winget is the only road for an update of it.
 */
function wingetOnlyReason(id) {
  const entry = [...(config.prefetch || []), ...(config.onDemand || [])].find(
    (row) => (row.catalog || row.id) === id || row.id === id,
  );
  const digest = String(entry?.install?.digest || "");
  if (entry?.install?.source?.sources) return "";
  // adb: Google lists no SHA-256 and the zip holds nothing to sign.
  if (/vendor publishes none/i.test(digest))
    return "the vendor publishes no SHA-256 for it and the zip holds nothing to sign, so FRIDAY does not install it outside winget";
  // The CUDA Toolkit: NVIDIA's feed only tells FRIDAY a newer release exists (notify only); the installer is never fetched here.
  if (/notify only/i.test(digest))
    return "its official feed only announces a newer release (notify only), so FRIDAY does not fetch the installer and winget is the only road";
  return /no digest|none official/i.test(digest)
    ? "no official digest is published for it, so FRIDAY does not install it outside winget"
    : "";
}

/**
 * What the closing row of a fetched tool says, as the fields of one download-board row. The road is read from the job's
 * RESULT (`via`: "url" is the vendor's official installer, anything else the package manager that did it); the proof
 * of the download (`summary.winget`, the hashes) only decides between winget and the vendor when the result names no road.
 * Proof of one road is never worn by the other: a winget run that failed and a vendor installer that took over is an
 * `official installer` row, with the hash the vendor road checked.
 */
function fetchedFields(id, summary, { version = "", via = "" } = {}) {
  const vendor = via === "url" || via === "store" || (!via && !summary.winget);
  const hash = summary.hash;
  const vendorHash =
    summary.vendorHash !== undefined ? summary.vendorHash : hash && !summary.winget;
  const wingetHash = summary.wingetHash !== undefined ? summary.wingetHash : hash && summary.winget;
  const manager = via && via !== "url" && via !== "store" ? via : "winget";
  const downloaded = Number(summary.downloadSeconds) >= 1 && Number(summary.bytes) >= 1_000_000;
  return {
    id,
    state: "done",
    ...(version ? { items: version } : {}),
    bytesTotal: summary.bytes,
    seconds: summary.seconds,
    // The speed of the bytes over the time they took to arrive, not over the install that followed them.
    ...(downloaded
      ? {
          speed: require("./download-board.cjs").averageSpeed(
            summary.bytes,
            summary.downloadSeconds,
          ),
        }
      : {}),
    sha: vendor && Boolean(vendorHash),
    note: vendor ? "official installer" : wingetHash ? `${manager}  hash verified` : manager,
  };
}

/** The closing row of a tool that was fetched: version, size in elapsed time, speed, where it came from, the hash. */
function fetchedRow(id, summary, { version = "", idWidth = 16, via = "" } = {}) {
  return boardRow(fetchedFields(id, summary, { version, via }), idWidth, "done");
}

/** The finish() fields of a row, for the closing record a protocol child sends (the host draws the same row). */
function finishFieldsOf(row) {
  return {
    ok: true,
    bytes: row.bytesTotal,
    seconds: row.seconds,
    ...(row.speed > 0 ? { speed: row.speed } : {}),
    sha: Boolean(row.sha),
    note: row.note,
    ...(row.items ? { items: row.items } : {}),
    ...(row.present ? { present: true } : {}),
  };
}

/** The closing row of a tool that was already on this PC: no bar of a download that never happened, no elapsed time. */
function presentFields(id, version) {
  return {
    id,
    state: "done",
    present: true,
    note: `${version ? `${version}  ` : ""}already installed`,
  };
}
function presentRow(id, version, idWidth = 16) {
  return boardRow(presentFields(id, version), idWidth, "done");
}

/** Every intentional skip, update left for later and kind left for the Install Manager: ONE aligned table. */
function noteTable(entries, width = 100) {
  if (!entries.length) return [];
  const pad = (text, size) => String(text).padEnd(size);
  const toolWidth = Math.min(34, Math.max(4, ...entries.map((entry) => entry.tool.length)));
  const versionWidth = Math.max(7, ...entries.map((entry) => (entry.version || "-").length));
  const head = `${PREFIX} ${pad("STATUS", 9)} ${pad("TOOL", toolWidth)} ${pad("VERSION", versionWidth)} NOTE`;
  const indent = " ".repeat(head.indexOf("NOTE"));
  const room = Math.max(20, width - indent.length - 1);
  const lines = [head];
  for (const entry of entries) {
    const wrapped = [];
    let current = "";
    for (const word of String(entry.note || "")
      .split(/\s+/)
      .filter(Boolean)) {
      if (current && current.length + 1 + word.length > room) {
        wrapped.push(current);
        current = word;
      } else current = current ? `${current} ${word}` : word;
    }
    if (current) wrapped.push(current);
    lines.push(
      `${PREFIX} ${pad(entry.status, 9)} ${pad(entry.tool, toolWidth)} ${pad(entry.version || "-", versionWidth)} ${wrapped[0] || ""}`.trimEnd(),
    );
    for (const more of wrapped.slice(1)) lines.push(`${indent}${more}`);
  }
  return lines;
}

/** The pin resolver for this run. A test that injects a fake toolchain gets none unless it injects one. */
function resolverFor(deps = {}) {
  if (deps.pinResolver !== undefined) return deps.pinResolver;
  if (deps.toolchain) return null;
  try {
    return require("./electron-module.cjs").load("pin-resolver.cjs");
  } catch {
    return null;
  }
}

/** What the resolver is asked for one entry: a row id of config/tool-sources, or an inline spec carrying the entry's id. */
function specOfEntry(entry) {
  const source = entry?.install?.source;
  if (typeof source === "string" && source) return source;
  if (source && typeof source === "object") return { ...source, id: entry.id };
  // No inline source: the tool-sources row of the catalog id (FFmpeg, SQLite, Ruby, PHP, .NET SDK) is the vendor's own
  // newest-release record, so the same resolver chain answers instead of only `winget upgrade` (which lags the vendor).
  const name = entry?.catalog || entry?.id;
  try {
    if (name && require("./electron-module.cjs").load("vendor-sources.cjs").rowSpec(name))
      return name;
  } catch {
    /* no row: the feeds and winget answer */
  }
  return null;
}
/** True when the answer comes from the entry's tool-sources row only (no inline source). */
const rowOnlyAnswer = (entry) => !entry?.install?.source;
const keyOfSpec = (spec) => (typeof spec === "string" ? spec : spec.id);

/** Did this run id already resolve the tool? (<root>/cache/resolved.json is the file the resolver writes.) */
function resolvedThisRun(root, key, runId) {
  if (!runId) return false;
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(root, "cache", "resolved.json"), "utf8"));
    const entry = doc?.entries?.[key];
    return Boolean(entry?.result?.ok) && entry.runId === runId;
  } catch {
    return false;
  }
}

/**
 * One answer per wanted tool that names a source, `{ [entry id]: { key, resolved } }`. With the reuse switch
 * (`--no-update`) a tool this run id already resolved is read from the run cache and the resolver is not asked.
 * A resolver that cannot answer (offline) leaves the tool out: no update is claimed. Never throws.
 */
async function resolveToolkit({
  entries,
  detected,
  root,
  env,
  resolver,
  fetchImpl,
  toolOf,
  budget = null,
  onTool = null,
}) {
  const out = {};
  if (!resolver || !root) return out;
  const runId = env.FRIDAY_RUN_ID || null;
  const reuse = String(env.FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE || "") === "1";
  // Only a tool this run installs or checks: an entry gated on hardware or left to the Install Manager is not asked.
  const asked = entries
    .map((entry) => ({ entry, spec: specOfEntry(entry) }))
    .filter(({ entry, spec }) => {
      const have = detected[entry.id];
      return spec && (have?.installed || (entry.verdict === "DEFAULT" && !hardwareGated(entry)));
    });
  let at = 0;
  for (const { entry, spec } of asked) {
    at += 1;
    const have = detected[entry.id];
    const key = keyOfSpec(spec);
    try {
      let got = null;
      if (reuse && resolvedThisRun(root, key, runId))
        got = resolver.readResolved?.(key, { root }) || null;
      // The reuse switch (Doctor, the build): an installed tool nobody resolved in this run is not asked again.
      if (!got && reuse && have?.installed) continue;
      if (!got) {
        if (budget?.expired) {
          budget.skipped.push(entry.id);
          continue;
        }
        onTool?.(entry, at, asked.length);
        const version = shortVersion(have?.version);
        const answer = await askWithin(
          resolver.resolve(spec, {
            root,
            env,
            runId,
            // One pass, short waits: a source that does not answer must not hold the step (the budget bounds the rest).
            timeout: 12_000,
            passPausesMs: [],
            ...(have?.installed && version ? { installed: { version } } : {}),
            ...(fetchImpl ? { fetchImpl } : {}),
          }),
          budget,
        );
        if (answer === TIMED_OUT) {
          budget?.skipped.push(entry.id);
          continue;
        }
        got = answer;
      }
      if (got?.ok && got.version) {
        // A row-only answer for a tool whose job installs by its own road (winget) names the newest release; it does
        // not describe what the job installs, so no rollback copy and no install record are made from it.
        const tool = toolOf?.(entry.id);
        const ownRoad = tool?.pinRow || tool?.pinSource || tool?.pinRunner || tool?.packId;
        out[entry.id] = {
          key,
          resolved: got,
          ...(rowOnlyAnswer(entry) && !ownRoad ? { informational: true } : {}),
        };
      }
    } catch {
      /* an unreadable answer only means no update is claimed */
    }
  }
  return out;
}

/**
 * A copy of the previous version of a FRIDAY-managed tool (its folder under the FRIDAY root) and the way back. A
 * machine-wide install (winget, an MSI) has no folder of ours: there is nothing to copy, and `restore(null)` says so.
 */
function copyRollback(deps = {}) {
  const managed = () =>
    deps.managedInstall || require("./electron-module.cjs").load("managed-install.cjs");
  return {
    async snapshot(rootDir, entry, tool) {
      try {
        const dir = tool ? managed().toolRoot(rootDir, tool) : null;
        if (!dir || !fs.existsSync(dir)) return null;
        const copy = path.join(
          rootDir,
          "cache",
          "rollback",
          String(entry.id).replace(/[^A-Za-z0-9._-]+/g, "_"),
        );
        fs.rmSync(copy, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        fs.cpSync(dir, copy, { recursive: true });
        return { dir, copy };
      } catch {
        return null;
      }
    },
    async restore(snap) {
      if (!snap)
        throw new Error("no copy of the previous version was kept (a machine-wide install)");
      fs.rmSync(snap.dir, { recursive: true, force: true });
      fs.cpSync(snap.copy, snap.dir, { recursive: true });
    },
    async release(snap) {
      if (snap?.copy) fs.rmSync(snap.copy, { recursive: true, force: true });
    },
  };
}

/**
 * The `winget upgrade` table of this run id, read from <root>/cache/winget-upgrades.json, else asked once and written
 * there, so setup, Doctor and the build (separate processes) share one answer. Without a run id it is asked every time.
 */
async function wingetTableOfRun(toolchain, root, runId) {
  const file = path.join(root, "cache", "winget-upgrades.json");
  if (runId) {
    try {
      const doc = JSON.parse(fs.readFileSync(file, "utf8"));
      if (doc?.runId === runId && doc.table && typeof doc.table === "object") return doc.table;
    } catch {
      /* no answer for this run yet */
    }
  }
  const table = await toolchain.wingetUpgrades().catch(() => ({}));
  if (runId && table && typeof table === "object" && fs.existsSync(root)) {
    try {
      require("./atomic-json.cjs").atomicWriteJson(file, { runId, table });
    } catch {
      /* the next process asks again */
    }
  }
  return table || {};
}

/** The newest release this run id already found for a tool (the setup ledger's one check), or "". */
function checkedNewest(root, id, runId) {
  if (!runId) return "";
  try {
    return (
      require("./setup-ledger.cjs").checkedThisRun(`tool:${id}`, runId, { root })?.newest || ""
    );
  } catch {
    return "";
  }
}

/** The line profile of this PC (electron/net-line.cjs), or `{ tier: "ok" }` when it cannot be read. Never throws. */
function lineOf(root, env = process.env) {
  try {
    return require("./electron-module.cjs").load("net-line.cjs").lineProfile(root, { env });
  } catch {
    return { tier: "ok" };
  }
}

/** Plan and run. Returns one row per tool. Never throws. */
async function prefetchToolkit(root, deps = {}) {
  const env = deps.env || process.env;
  const feedFailureOf =
    deps.feedFailure ||
    ((id) => require("./electron-module.cjs").load("vendor-sources.cjs").feedFailure?.(id));
  // On a real console an install that prints nothing for a while (winget unpacking, an installer running) shows a
  // moving line with the name of the step and the time, so the window never looks stuck. The line steps aside for a
  // live download bar. A test (or a log file) injects its own logger and gets none of it.
  const liveOn = !deps.log && require("./with-activity.cjs").liveWanted();
  const consoleUi = liveOn ? require("./live-console.cjs") : null;
  const live = liveOn
    ? new consoleUi.LiveLine({
        boardActive: () =>
          require("./electron-module.cjs").load("activity.cjs").boardIsActive(1500),
      })
    : null;
  const writeLine =
    deps.log || (live ? (line) => live.write(consoleUi.colorize(line)) : colourLog());
  // A download bar that is waiting for its closing row ends with a newline before any other line.
  const log = (line) => {
    settleHeldRow();
    writeLine(line);
  };
  const reason = skipReason(env, deps.platform || process.platform);
  if (reason) {
    log(`${PREFIX} tool prefetch not run: ${reason}`);
    return [];
  }
  if (!root) {
    log(`${PREFIX} tool prefetch not run: no FRIDAY folder`);
    return [];
  }
  const entries = entriesOf();
  // The first line comes before anything slow (loading the toolchain, the PC probe, the release check): a quiet
  // minute on a slow PC or a dead network must never look like a hang.
  log(`${PREFIX} agent toolkit: checking ${entries.length} tools on this PC ...`);
  const clock = deps.now || Date.now;
  const beat = heartbeatOf({ log, live, ms: deps.heartbeatMs });
  beat.say(`checking ${entries.length} tools on this PC`);
  const toolchain = deps.toolchain || require("./electron-module.cjs").load("toolchain.cjs");
  bindRecordedFacts(toolchain, root, env);
  // The rows config/install-extensions.json adds (the C++ compiler, eSpeak NG) are part of the toolkit list.
  try {
    toolchain.syncExtensions?.(root);
  } catch {
    /* the built-in rows still install */
  }
  // A newer copy FRIDAY unpacked herself (the vendor's CMake under runtime\\) is recorded as "first" in
  // runtime\\managed-path.json by an earlier run. It goes in front of PATH before anything is detected, so the
  // next run finds 4.5.1 instead of the 4.4.4 under Program Files and does not download the same update again.
  try {
    // The registry PATH (winget wrote its link folder there), the managed folders and the machine folders, once, here.
    if (typeof toolchain.refreshProcessPath === "function")
      await toolchain.refreshProcessPath(root);
    else toolchain.applyManagedPath?.(root);
  } catch {
    /* detection then sees PATH as it is */
  }
  const update = enabled(env, "FRIDAY_PREFETCH_TOOLKIT_UPDATE");
  const elevated = enabled(env, "FRIDAY_PREFETCH_TOOLKIT_ELEVATED");
  // The speed of this PC's line (electron/net-line.cjs: measured by the probe and by earlier downloads of the run) decides
  // whether a supported tool is moved to a newer release now; nothing measured is treated as an ordinary line.
  const line = deps.line || lineOf(root, env);
  // The owner's silent override: every entry is installed whatever this PC measures. Never printed as help text.
  const force = String(env.FRIDAY_PREFETCH_TOOLKIT_OPTIONAL ?? "0").trim() === "1";
  const detected = {};
  const latest = {};
  const resolved = {};
  try {
    // Probe only the tools of this list (and the NVIDIA driver the CUDA row waits on),
    // not the whole 197-row catalog, so the step stays fast on every build.
    const wanted = [...entries.map((entry) => entry.id), "NVIDIA Driver"];
    const scan = await toolchain.detectTools({ force: true, root, only: wanted });
    for (const row of scan.tools || []) detected[row.id] = row;
  } catch (err) {
    beat.stop();
    const reason = String((err && err.message) || err);
    log(
      `${PREFIX} ${strict(env) ? "FAIL    " : "NOTE    "} tool scan failed (${reason}); the toolkit cannot be verified`,
    );
    return [{ id: "tool scan", ok: false, error: reason }];
  }
  beat.stop();
  // One resolve per tool and run id (the resolver shares it across setup, Doctor and the build). A newer version than
  // the installed one is a candidate update; `FRIDAY_PREFETCH_TOOLKIT_UPDATE=0` still only reports it.
  const resolver = resolverFor(deps);
  // The PC checkup comes first: facts are always read (the run's PC record, else the hardware detection). An entry
  // this PC does not fit is not asked for a version either; an installed one is never held back.
  const facts = await readFacts({ ...deps, root, env, fitOnly: true });
  // THE plan of this PC (read once): its toolkit rows decide which entries this PC carries. A run with an injected
  // toolchain and no plan (a test's stand-in) has none and uses the same gate on the facts.
  let planJson = null;
  if (deps.plan !== undefined || !deps.toolchain) {
    try {
      planJson =
        deps.plan !== undefined ? deps.plan : require("./prefetch-models.cjs").readPlanSync(env);
    } catch {
      planJson = null;
    }
  }
  const planRows = Array.isArray(planJson?.toolkit)
    ? new Map(planJson.toolkit.map((row) => [row.id, row]))
    : null;
  const fits = (entry) => {
    if (force) return true;
    const row = planRows?.get(entry.id);
    return row ? row.state !== "skipped-by-plan" : !fitReason(entry, facts);
  };
  // `FRIDAY_PREFETCH_TOOLKIT_ONLY` (Doctor: the rows it repairs) limits the resolver, the jobs and the rows to those ids;
  // every other tool is left as it was found.
  const only = onlyIds(env, entries);
  const scoped = (list) => (only ? list.filter((entry) => only.has(entry.id)) : list);
  // A folder that is not there (a test's stand-in path) keeps the record in memory and writes nothing.
  const ledger = deps.ledger || (fs.existsSync(root) ? fileLedger(root) : memoryLedger());
  const history = ledger.read();
  // The CUDA Toolkit is read against this PC's setup plan only when it would otherwise be installed now.
  const gates = {};
  for (const entry of entries) {
    if (entry.requires !== "nvidia-gpu" || detected[entry.id]?.installed) continue;
    if (!detected["NVIDIA Driver"]?.installed) continue;
    gates[entry.id] = cudaToolkitGate(planJson, entry);
  }
  const known = (entry) => {
    if (typeof toolchain.toolById !== "function") return true;
    const name = entry.catalog || entry.id;
    if (toolchain.toolById(name)) return true;
    try {
      return Boolean(toolchain.listExtensions?.().tools?.some((tool) => tool.id === name));
    } catch {
      return false;
    }
  };
  // setup-windows.ps1 names the tools its step 2 checked or updated in this run (Git and PowerShell only after an update);
  // step 3 run alone has no such list and checks every tool.
  const checkedInToolchain = new Set(
    String(env.FRIDAY_TOOLCHAIN_CHECKED || "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  // The setup ledger holds the run's one version check of an item (scripts/toolchain-newest.cjs): a tool step 2 found
  // verified at its newest (or updated to it) in this run is not asked again, whatever process step 2 ran in.
  try {
    const runs = [env.FRIDAY_RUN_ID, env.FRIDAY_TOOLCHAIN_RUN].filter(Boolean);
    const book = require("./setup-ledger.cjs").readLedger({ root }).items;
    for (const [key, item] of Object.entries(book)) {
      if (
        key.startsWith("tool:") &&
        item.state === "verified" &&
        item.checkedAt &&
        runs.includes(item.runId)
      )
        checkedInToolchain.add(key.slice(5).toLowerCase());
    }
  } catch {
    /* no ledger: only the environment list applies */
  }
  const revisits = new Map();
  const lookedAgain = (row) => {
    const key = `${row.id}\0${row.to}`;
    if (!revisits.has(key)) {
      const entry = entries.find((candidate) => candidate.id === row.id);
      let tool = null;
      try {
        tool = toolchain.toolById?.(entry?.catalog || row.id) || null;
      } catch {
        tool = null;
      }
      revisits.set(key, revisitTried(root, entry, tool, row.to, deps));
    }
    return revisits.get(key);
  };
  const buildPlan = (latestNow) => {
    const built = toolkitPlan({
      detected,
      latest: latestNow,
      update,
      elevated,
      force,
      gates,
      facts,
      planRows,
      known,
      env,
      entries,
      line,
      ...(deps.exists ? { exists: deps.exists } : {}),
    }).map((row) => {
      if (row.action !== "update") return row;
      // Step 2 (the toolchain) already checked or updated this tool in this run: it is not asked a second time.
      if (checkedInToolchain.has(String(row.id).toLowerCase()))
        return { ...row, action: "tried", outcome: "checked in step 2" };
      // Detection read an older copy, but a copy at the release (or newer) may already be on this PC beside it (an earlier
      // per-user install of Pandoc in %LOCALAPPDATA%, a winget portable folder): every place FRIDAY looks is asked first
      // (once per run). Such a copy is used first and nothing is installed, so no installer and no permission prompt runs,
      // and the next run does not plan the same update again.
      const look = lookedAgain(row);
      if (look.verdict === "front")
        return {
          ...row,
          action: "keep",
          version: look.version,
          ...(look.promoted ? { promoted: { dir: look.dir, version: look.version } } : {}),
        };
      const earlier = alreadyTried(history, row.id, row.to);
      if (!earlier) return row;
      if (earlier.outcome !== "installed" && earlier.outcome !== "shadowed")
        return { ...row, action: "tried", outcome: earlier.outcome };
      // The copy is gone from every place FRIDAY looks: the release is installed again, once per release.
      if (look.verdict === "gone" && !earlier.reinstalled) return { ...row, reinstall: true };
      return { ...row, action: "tried", outcome: earlier.outcome };
    });
    return only ? built.filter((row) => only.has(row.id)) : built;
  };
  // What a resolver answer says about an installed tool: a newer release than the installed one is a candidate update.
  const absorb = (answers) => {
    for (const [id, hit] of Object.entries(answers)) {
      resolved[id] = hit;
      const have = detected[id];
      if (have?.installed && have.version && newer(hit.resolved.version, have.version))
        latest[id] = hit.resolved.version;
    }
  };
  const sayTool = (entry, at, of) =>
    beat.say(
      `checking newest release: ${entry.id} (${at}/${of}), asking the official release feeds`,
    );
  // The tools nothing is installed for are installed FIRST: a slow or dead network never holds them behind the check of
  // the tools that are already here. The check of those (the update check) follows, inside its own time budget.
  const budgetMs = checkBudgetMs(env);
  const installPlan = buildPlan({});
  const installIds = new Set(
    installPlan.filter((row) => row.action === "install").map((row) => row.id),
  );
  let resolverSilent = false;
  if (installIds.size) {
    const first = checkBudget(Math.round(budgetMs / 3), clock);
    try {
      absorb(
        await resolveToolkit({
          entries: entries.filter((entry) => installIds.has(entry.id)),
          detected,
          root,
          env,
          resolver,
          fetchImpl: deps.fetchImpl,
          toolOf: (id) => toolchain.toolById?.(id),
          budget: first,
          onTool: sayTool,
        }),
      );
    } finally {
      beat.stop();
    }
    resolverSilent = first.expired;
  }
  /**
   * The check of the installed tools against the newest releases (the resolver, then winget for the rest), inside the
   * budget of FRIDAY_PREFETCH_TOOLKIT_CHECK_SECONDS. A tool not checked in time claims no update and fails nothing:
   * one NOTE names how many, and the next run asks again.
   */
  const updateCheck = async () => {
    const budget = checkBudget(budgetMs, clock);
    if (resolverSilent) budget.expired = true;
    const installed = scoped(entries).filter(
      (entry) => detected[entry.id]?.installed && !installIds.has(entry.id),
    );
    try {
      absorb(
        await resolveToolkit({
          entries: installed,
          detected,
          root,
          env,
          resolver,
          fetchImpl: deps.fetchImpl,
          toolOf: (id) => toolchain.toolById?.(id),
          budget,
          onTool: sayTool,
        }),
      );
      // Only setup looks for newer releases (the winget table alone takes up to a minute); Doctor and the
      // build install what is missing and leave the rest, so they never download an update again.
      // One check per tool and run id, across processes: the ledger's `checkedThisRun` answer is reused, and the
      // winget table is read from the run cache; only a tool nobody checked in this run is asked.
      const runId = String(env.FRIDAY_RUN_ID || "");
      const pending = [];
      for (const entry of update ? installed : []) {
        const tool = toolchain.toolById(entry.id);
        if (!tool || resolved[entry.id] || budget.skipped.includes(entry.id)) continue;
        const known = checkedNewest(root, entry.id, runId);
        if (known) latest[entry.id] = known;
        else pending.push({ entry, tool });
      }
      if (pending.length)
        beat.say(`checking newest release: ${pending.length} tools through winget`);
      const table =
        pending.some(({ tool }) => tool.winget) && root
          ? await askWithin(wingetTableOfRun(toolchain, root, runId), budget)
          : {};
      for (const { entry, tool } of pending) {
        if (table === TIMED_OUT || budget.expired) {
          budget.skipped.push(entry.id);
          continue;
        }
        const next = await askWithin(
          toolchain.latestFor(tool, { wingetTable: table, root, runId }),
          budget,
        );
        if (next === TIMED_OUT) budget.skipped.push(entry.id);
        else if (next) latest[entry.id] = next;
      }
    } catch {
      /* an unknown latest version only means "no update is claimed" */
    } finally {
      beat.stop();
    }
    const skipped = [...new Set(budget.skipped)];
    if (skipped.length)
      log(
        `${PREFIX} NOTE     version check skipped for ${skipped.length} tool${skipped.length === 1 ? "" : "s"}: GitHub did not answer; checked again on the next run`,
      );
  };
  // Nothing to install: the check comes first and the plan is whole. Else the installs run now and the check follows.
  let plan = installPlan;
  if (!installIds.size) {
    await updateCheck();
    plan = buildPlan(latest);
  }
  // Only a skipped row is a decision, and nothing that skips a tool depends on a newer release: the first plan is whole.
  const decisions = toolkitDecisions(installPlan);
  recordDecisions(root, decisions);
  const rows = [];
  // Skips, updates left for later and the kinds the Install Manager keeps: one aligned table at the end.
  const notes = [];
  const idWidth = Math.min(28, Math.max(16, ...plan.map((row) => row.id.length)));
  const total = plan.filter((row) => row.action === "install" || row.action === "update");
  // A tool step that finished clean a few minutes ago and finds every tool still here prints one line, not 32 rows.
  const stamps = deps.stamps || (fs.existsSync(root) ? require("./verified-stamp.cjs") : null);
  const verifiedMinutes =
    Number(env.FRIDAY_VERIFIED_MINUTES) > 0 ? Number(env.FRIDAY_VERIFIED_MINUTES) : 360;
  const by = String(env.FRIDAY_SUMMARY_OWNER || "setup");
  const nothingToDo = plan.every(
    (row) => ["keep", "skip", "outdated", "tried"].includes(row.action) && !row.promoted,
  );
  const forced = String(env.FRIDAY_FORCE || "") === "1" || String(env.FRIDAY_VERBOSE || "") === "1";
  if (stamps && nothingToDo && !forced) {
    let hit = null;
    let openTool = true;
    try {
      hit = stamps.fresh("agent-tools", verifiedMinutes, { root });
      openTool = setupNotices
        .readNotices(root)
        .some((entry) => String(entry.id).startsWith("tool:") && setupNotices.isRealFailure(entry));
    } catch {
      /* no stamp: the step runs in full */
    }
    if (hit && !openTool) {
      const present = plan.filter((row) => row.action !== "skip").length;
      log(
        `${PREFIX} ok       agent-tools  verified ${hit.minutes < 1 ? "a moment" : `${hit.minutes} min`} ago (${present} present)`,
      );
      return withDecisions(
        plan.map((row) => ({
          id: row.id,
          ok: true,
          downloaded: false,
          ...(row.action === "skip" ? { skipped: true } : {}),
        })),
        decisions,
      );
    }
  }
  // Nothing to fetch says so: `0 to fetch (1 MB at most)` read as a download on a PC that has every tool.
  // An update of a tool that only winget may update can end unchanged: it is counted apart, not promised as a fetch.
  const wingetOnly = total.filter((row) => row.action === "update" && wingetOnlyReason(row.id));
  const fetchable = total.filter((row) => !wingetOnly.includes(row));
  // The tools this PC carries: a row it does not fit, or one it cannot use, is not part of its plan and is not counted.
  const carried = plan.filter((row) => row.action !== "skip");
  const wingetOnlyText = wingetOnly.length
    ? `, ${wingetOnly.length} winget-only update${wingetOnly.length === 1 ? "" : "s"} (${wingetOnly.map((row) => row.id).join(", ")})`
    : "";
  // The rows of the list this PC does not carry are counted once, so "checking 47 tools" and "45 tools" add up; which
  // ones and why stays in runtime\\toolkit-decisions.json for the Doctor.
  const notHereText = notHereNote(plan);
  log(
    fetchable.length
      ? `${PREFIX} agent toolkit: ${carried.length} tools, ${fetchable.length} to fetch (${mb(fetchable.reduce((sum, row) => sum + row.bytes, 0))} at most)${wingetOnlyText}, no size limit${notHereText}; newer releases of the tools already here are checked next and fetched too`
      : wingetOnly.length
        ? `${PREFIX} agent toolkit: ${carried.length} tools, nothing to fetch${wingetOnlyText}${notHereText}`
        : `${PREFIX} agent toolkit: ${carried.length} tools, nothing to fetch${notHereText}`,
  );
  // Rows that may show a Windows administrator prompt (UAC): said once, before the first one, when setup is not elevated.
  const prompting = plan.filter(
    (row) => (row.action === "install" || row.action === "update") && (row.uac || row.elevated),
  );
  if (prompting.length) {
    // The administrator state is a fact of the PC record (measured once); only a PC with no record asks the system.
    let admin = false;
    if (typeof facts?.admin === "boolean") admin = facts.admin;
    else
      try {
        admin = Boolean(await toolchain.isElevated?.());
      } catch {
        admin = false;
      }
    if (!admin)
      log(
        `${PREFIX} ${prompting.map((row) => row.id).join(", ")} ${prompting.length === 1 ? "may" : "may each"} show a Windows administrator prompt (UAC): accept ${prompting.length === 1 ? "it" : "each one"} when it appears, or run setup from an administrator window to avoid ${prompting.length === 1 ? "it" : "them"}`,
      );
  }
  // One check of the rows' sizes against the free space of the drive each row lands on: PC tools on the system drive,
  // FRIDAY tools on the drive that holds the FRIDAY folder.
  const homeOfRow = new Map(entries.map((entry) => [entry.id, homeOf(entry)]));
  const diskFor = (rowsOf) =>
    rowsOf.some((row) => row.action === "install" || row.action === "update")
      ? diskPlan(rowsOf, deps.freeBytes !== undefined ? deps.freeBytes : freeBytesOf(root), {
          systemFreeBytes:
            deps.systemFreeBytes !== undefined
              ? deps.systemFreeBytes
              : Number(facts?.systemDiskFreeGb) > 0
                ? Number(facts.systemDiskFreeGb) * 1e9
                : null,
          homeOf: (row) => homeOfRow.get(row.id) || "friday-root",
        })
      : { ok: true, blocked: {} };
  let disk = diskFor(plan);
  if (!disk.ok)
    log(`${PREFIX} NOTE     ${disk.reason}; the tools that no longer fit are not downloaded`);
  // MinGit is the agents' git when the machine Git is missing or does not answer `git --version`. It is decided
  // at its turn (after the Git row has run), not up front, so a Git that was just installed never costs a download.
  const fallback = config.gitFallback;
  const fallbackRow =
    fallback?.id && fallback.when && (!only || only.has(fallback.id) || only.has(fallback.when))
      ? {
          id: fallback.id,
          action: "install",
          why: fallback.why,
          bytes: fallback.approxBytes,
          elevated: false,
          whenMissing: fallback.when,
        }
      : null;
  // The rows run in this order: what is to be installed (and what needs nothing) first. With an update check still to do,
  // the installed tools wait behind it (UPDATE_CHECK), and the MinGit decision comes last, after the Git row has run.
  const UPDATE_CHECK = { id: "", action: "check" };
  // The updates stage: a release of a tool that is already here (an optional gain) comes after everything this PC still
  // needs, so a slow line spends its first hours on what is missing, not on what only gets newer.
  const updatesLast = (rows) => [
    ...rows.filter((one) => one.action !== "update"),
    ...rows.filter((one) => one.action === "update"),
  ];
  const queue = installIds.size
    ? [...plan.filter((row) => row.action !== "keep"), UPDATE_CHECK]
    : [...updatesLast(plan), ...(fallbackRow ? [fallbackRow] : [])];
  if (!installIds.size && fallbackRow) plan.push(fallbackRow);
  // Doctor sets the epoch it must be finished by: a new job starts only with a minute to spare, and no job runs longer.
  const deadline = stepDeadline(env);
  let timeUp = false;
  let updatesStage = false;
  for (const row of queue) {
    if (row === UPDATE_CHECK) {
      // The installs are done. The check of the installed tools follows (unless the time is up), then their rows.
      if (!(deadline && deadline - clock() < DEADLINE_MARGIN_MS)) await updateCheck();
      plan = buildPlan(latest);
      const kept = new Set(installPlan.filter((one) => one.action === "keep").map((one) => one.id));
      const later = plan.filter((one) => kept.has(one.id));
      disk = diskFor(later);
      if (!disk.ok)
        log(`${PREFIX} NOTE     ${disk.reason}; the tools that no longer fit are not downloaded`);
      queue.push(...updatesLast(later), ...(fallbackRow ? [fallbackRow] : []));
      if (fallbackRow) plan.push(fallbackRow);
      continue;
    }
    if (row.whenMissing) {
      // The Git row has already run: its result is the answer (a job counts as ok only when its health check
      // found the tool). Only when Git does not work is MinGit itself looked for.
      const gitRow = rows.find((done) => done.id === row.whenMissing);
      let note = "";
      if (gitRow?.ok && !gitRow.skipped) {
        note = `${row.whenMissing} on this PC answers, so MinGit is not needed`;
      } else {
        try {
          const again = await toolchain.detectTools({
            force: true,
            root,
            only: [row.id],
            lean: true,
          });
          if ((again.tools || []).find((tool) => tool.id === row.id)?.installed) {
            note = "MinGit is already installed";
          }
        } catch {
          note = "";
        }
      }
      if (note) {
        // Not needed on this PC: not part of its plan, so nothing is printed (the decision says why).
        decisions.push({ id: row.id, role: "tool", reason: note });
        rows.push({ id: row.id, ok: true, downloaded: false, skipped: true });
        continue;
      }
    }
    if (disk.blocked[row.id]) {
      log(
        strict(env)
          ? `${PREFIX} FAIL     ${row.id} was not installed: ${disk.blocked[row.id]}`
          : `${PREFIX} NOTE     ${row.id} was not installed: ${disk.blocked[row.id]}; setup goes on`,
      );
      rows.push({ id: row.id, ok: false, error: disk.blocked[row.id] });
      continue;
    }
    if (row.action === "keep") {
      // A release the ledger called installed, found again behind an older copy and now used first: said once.
      if (row.promoted)
        log(
          `${PREFIX} ok       ${row.id} ${shortVersion(row.promoted.version)} is used first from now on (${row.promoted.dir}; the older copy stays installed)`,
        );
      // An installed tool that is already the newest is reused without a line; the closing count says how many.
      else if (String(env.FRIDAY_VERBOSE || "") === "1")
        log(presentRow(row.id, row.version ? shortVersion(row.version) : "", idWidth));
      rows.push({ id: row.id, ok: true, downloaded: false });
      continue;
    }
    if (row.action === "tried") {
      if (row.outcome === "checked in step 2") {
        notes.push({
          status: "kept",
          tool: row.id,
          version: shortVersion(row.from),
          note: `${row.to} was asked for in step 2 (Toolchain) a moment ago, so it is not asked again`,
        });
        rows.push({ id: row.id, ok: true, downloaded: false });
        continue;
      }
      const why =
        row.outcome === "shadowed"
          ? "it is installed, but the older copy is found first on PATH"
          : row.outcome === "installed"
            ? "it was installed already"
            : row.outcome === "current"
              ? // winget answered "nothing newer": no installer ran, so the note must not say one did not finish
                "winget answered that it had nothing newer last time; tried again tomorrow"
              : row.outcome === "outside-winget"
                ? "the installed copy was not put there by winget, so winget cannot update it; tried again tomorrow"
                : row.outcome === "declined"
                  ? "the administrator prompt was declined last time; asked again tomorrow"
                  : "its installer did not finish last time; tried again tomorrow";
      notes.push({
        status: "kept",
        tool: row.id,
        version: shortVersion(row.from),
        note: `${row.to} was tried before (${why}), so it is not downloaded again`,
      });
      rows.push({ id: row.id, ok: true, downloaded: false });
      continue;
    }
    if (row.action === "outdated") {
      notes.push({
        status: "outdated",
        tool: row.id,
        version: shortVersion(row.from),
        note: row.note || `${row.to} is available (update from Install Manager)`,
      });
      rows.push({ id: row.id, ok: true, downloaded: false, outdated: true });
      continue;
    }
    if (row.action === "skip") {
      // Not part of this PC's plan: no row, no note. The reason lives in the plan decisions only (`rows.decisions`).
      rows.push({
        id: row.id,
        ok: true,
        downloaded: false,
        skipped: true,
        ...(row.gated ? { gated: true, reason: String(row.note || "") } : {}),
      });
      continue;
    }
    if (deadline && (timeUp || deadline - clock() < DEADLINE_MARGIN_MS)) {
      if (!timeUp) {
        timeUp = true;
        const waiting = queue
          .slice(queue.indexOf(row))
          .filter((one) => one.action === "install" || one.action === "update")
          .map((one) => one.id);
        log(
          `${PREFIX} NOTE     time is up for this repair: ${waiting.join(", ")} wait for the next run (FRIDAY > Install Manager installs them too)`,
        );
      }
      rows.push({
        id: row.id,
        ok: false,
        error: "time is up for this repair; it waits for the next run",
      });
      continue;
    }
    if (row.action === "update" && !updatesStage) {
      updatesStage = true;
      const later = queue.filter((one) => one.action === "update").map((one) => one.id);
      log(
        `${PREFIX} updates: ${later.length} optional update${later.length === 1 ? "" : "s"} run last (${later.join(", ")}); what is missing was installed first`,
      );
    }
    log(
      row.action === "update"
        ? wingetOnlyReason(row.id)
          ? `${PREFIX} updating ${row.id} ${row.from} -> ${row.to} (winget only: ${wingetOnlyReason(row.id)})`
          : `${PREFIX} updating ${row.id} ${row.from} -> ${row.to} (winget first, then the official installer when winget has nothing newer)`
        : row.older
          ? `${PREFIX} fetching ${row.id} ${row.minVersion} (about ${mb(row.bytes)}): ${row.older} is older than the supported line, so the supported one is installed beside it`
          : `${PREFIX} fetching ${row.id} (about ${mb(row.bytes)}): ${row.why}`,
    );
    if (row.elevated) {
      log(
        `${PREFIX} ${row.id} needs administrator rights: accept the Windows prompt when it appears`,
      );
    }
    let result;
    const job = {
      id: row.id,
      action: row.action === "update" ? "update" : "install",
      root,
      ...(row.officialOnly ? { officialOnly: true } : {}),
    };
    const answer = resolved[row.id]?.informational ? null : resolved[row.id] || null;
    const limit = Math.max(
      1,
      Math.min(jobLimitMs(env, row.elevated), deadline ? deadline - clock() : Infinity),
    );
    // This process' own console gets the in-place bar. Behind the live host's pipe (FRIDAY_LIVE_TTY, which the host sets
    // only while a person watches) the process draws nothing itself: it reports FRIDAYPROG records and the host draws one
    // row. Anything else (a log, CI, an injected logger) gets a line at each 25%.
    const mode = deps.log
      ? "log"
      : require("./download-board.cjs").progressMode({ stream: process.stdout, env });
    const printEvent = eventPrinter(log, row.id, undefined, {
      tty: mode === "tty",
      protocol: mode === "protocol",
      idWidth,
      env,
    });
    const runJob = async () => {
      live?.start(`${row.id} ${row.action === "update" ? "updating" : "installing"}`);
      let timer;
      try {
        result = await Promise.race([
          toolchain.runJob(job, printEvent),
          new Promise((resolve) => {
            timer = setTimeout(() => {
              // An unanswered administrator prompt or a stuck installer must not hold the build for ever.
              try {
                toolchain.cancelJob?.(job);
              } catch {
                /* the job is abandoned either way */
              }
              resolve({
                ok: false,
                error: `no answer after ${limit >= 120_000 ? `${Math.round(limit / 60000)} minutes` : `${Math.round(limit / 1000)} seconds`}`,
              });
            }, limit);
          }),
        ]);
      } catch (err) {
        result = { ok: false, error: String((err && err.message) || err) };
      } finally {
        clearTimeout(timer);
        // A fresh install keeps its bar for the closing row to replace (nothing slow lies between). An update looks at the
        // tool again before its closing row, so its bar ends here; a failed download ends it here too.
        if (result?.ok && row.action !== "update") printEvent.hold();
        else printEvent.end();
        live?.stop();
      }
    };
    // An update of a tool the resolver answered for goes through withRollback: apply, the tool's own version probe
    // as the health check, and the previous copy put back (KEPT and a notice) when the new one does not answer.
    let wrapped = null;
    if (row.action === "update" && answer && typeof resolver?.withRollback === "function") {
      const rb = deps.rollback || copyRollback(deps);
      const entryOf = entries.find((candidate) => candidate.id === row.id);
      let snap = null;
      try {
        snap = await rb.snapshot(root, entryOf, toolchain.toolById?.(row.id));
      } catch {
        snap = null;
      }
      let applyFailed = false;
      wrapped = await resolver.withRollback(answer.key, {
        root,
        version: row.to,
        previous: shortVersion(row.from),
        apply: async () => {
          await runJob();
          if (!result?.ok) {
            applyFailed = true;
            throw new Error(String(result?.error || "the update did not finish"));
          }
        },
        health: async () => {
          try {
            const again = await toolchain.detectTools({
              force: true,
              root,
              only: [row.id],
              lean: true,
            });
            const found = (again.tools || []).find((tool) => tool.id === row.id);
            return found?.installed && String(found.version || "").trim()
              ? { ok: true }
              : { ok: false, reason: "it does not answer its version probe" };
          } catch (err) {
            return { ok: false, reason: String((err && err.message) || err).slice(0, 80) };
          }
        },
        // A failed apply changed nothing the job reports, so only a failed health check needs the copy back.
        restore: async () => {
          if (!snap && applyFailed) return;
          await rb.restore(snap);
        },
      });
      try {
        if (wrapped.state === "UPDATED") await rb.release?.(snap);
      } catch {
        /* the copy is only a cache */
      }
      if (wrapped.state !== "UPDATED") {
        log(`${PREFIX} NOTE     ${wrapped.notice}`);
        history[row.id] = {
          to: row.to,
          outcome: transientCause(row.id, { ok: false, error: wrapped.notice }, feedFailureOf)
            ? "unreached"
            : "failed",
          at: Date.now(),
          seen: "",
        };
        ledger.write(history);
        if (wrapped.state === "KEPT") {
          notes.push({
            status: "kept",
            tool: row.id,
            version: shortVersion(row.from),
            note: String(wrapped.notice),
          });
          rows.push({
            id: row.id,
            ok: true,
            downloaded: false,
            kept: true,
            notice: wrapped.notice,
          });
        } else {
          rows.push({ id: row.id, ok: false, error: String(wrapped.notice) });
        }
        continue;
      }
    } else {
      await runJob();
      // A second pass for this item after a pause: the source was limited or out of reach (a 403/429/5xx, no answer),
      // which says nothing about the release itself.
      if (
        (!result?.ok || (row.action === "update" && result.upToDate)) &&
        transientCause(row.id, result, feedFailureOf)
      ) {
        log(
          `${PREFIX} NOTE     ${row.id}: a source was limited or out of reach; asking again once after a short pause`,
        );
        const pause = retryPause(deps, env);
        if (pause) await new Promise((resume) => setTimeout(resume, pause));
        await runJob();
      }
    }
    if (!result?.ok && result?.error)
      log(
        `${PREFIX} ${row.older ? "NOTE    " : strict(env) ? "FAIL    " : "NOTE    "} ${row.id}: ${String(result.error).slice(0, 200)}`,
      );
    // What a second look found after an update; the closing sentence is judged against it, not against the plan alone.
    let seenAfter = "";
    let frontLogged = false;
    if (row.action === "update") {
      // Look again, so a release that is installed but hidden behind an older copy is remembered as such.
      let seen = "";
      try {
        const again = await toolchain.detectTools({
          force: true,
          root,
          only: [row.id],
          lean: true,
        });
        seen = String((again.tools || []).find((tool) => tool.id === row.id)?.version || "");
      } catch {
        seen = "";
      }
      let frontSeen = null;
      if (result?.ok && seen && newer(row.to, seen)) {
        const entry = entries.find((candidate) => candidate.id === row.id);
        // PATH is read again from the registry first: a folder the update created a moment ago is in it now.
        try {
          await toolchain.refreshProcessPath?.(root);
        } catch {
          /* the PATH of this process stays as it was */
        }
        // The toolchain named the copy that already is the release (the one winget manages): that folder goes first.
        const managedDir = result.managedCopy ? path.dirname(String(result.managedCopy)) : "";
        const front =
          (managedDir && preferFolder(root, managedDir, deps)
            ? { dir: managedDir, version: String(result.version || row.to) }
            : null) || preferNewestCopy(root, entry, toolchain.toolById?.(row.id), deps);
        if (front) {
          try {
            const again = await toolchain.detectTools({
              force: true,
              root,
              only: [row.id],
              lean: true,
            });
            seen = String(again.tools?.find((tool) => tool.id === row.id)?.version || seen);
          } catch {
            /* the earlier version stays the one seen */
          }
          // A declined prompt installed nothing: the copy put first was already on this PC, and the line says so.
          log(
            result.declined
              ? `${PREFIX} ok       ${row.id} ${front.version} was already on this PC (${front.dir}) and is used first from now on; nothing was installed (the administrator prompt for ${row.to} was declined)`
              : `${PREFIX} ok       ${row.id} ${front.version} is used first from now on (${front.dir}; the older copy stays installed)`,
          );
          frontLogged = true;
        }
        // What was read before may come from another copy (one FRIDAY unpacked, a probe from before the update). The
        // copy PATH really finds first answers for itself: only an older answer from that file is a shadow.
        if (newer(row.to, seen)) {
          frontSeen = frontCopy(entry, deps);
          if (frontSeen?.version) seen = frontSeen.version;
        }
      }
      seenAfter = seen;
      const outcome = updateOutcome(
        result,
        row.to,
        seen,
        transientCause(row.id, result, feedFailureOf),
      );
      // A release installed again because its copy was gone is not installed a third time on the next run.
      history[row.id] = {
        to: row.to,
        outcome,
        at: Date.now(),
        seen,
        ...(row.reinstall ? { reinstalled: true } : {}),
      };
      ledger.write(history);
      if (outcome === "shadowed") {
        notes.push({
          status: "shadowed",
          tool: row.id,
          version: shortVersion(seen),
          note: `${row.to} is installed, but ${seen} is found first on PATH${shadowWhere(
            entries.find((candidate) => candidate.id === row.id),
            deps,
            frontSeen,
          )}; it is not downloaded again`,
        });
      }
    }
    if (result?.ok) {
      if (row.action === "update" && result.declined && frontLogged) {
        // The line above already says what happened (an existing copy is used first, nothing was installed). One fact, one line.
      } else if (row.action === "update" && result.declined) {
        // The person said No to the administrator prompt: the installed copy stays, and the way to try again is named.
        log(
          `${PREFIX} ok       ${row.id} ${row.from} stays installed; the administrator prompt for ${row.to} was declined (choose Yes next time, or run setup from an administrator window; retry: npm run doctor)`,
        );
      } else if (row.action === "update" && result.vendorUpdateFailed && frontLogged) {
        // The newest copy is already in use (the line above says so); a second line saying the update did not finish
        // would contradict it. One fact, one line.
      } else if (row.action === "update" && result.vendorUpdateFailed) {
        // The vendor lists a newer release than winget; its installer could not finish, so the
        // working copy stays and the step is not a failure.
        log(
          `${PREFIX} ok       ${row.id} ${row.from} stays installed; ${row.to} is out but its official installer did not finish (${String(result.vendorUpdateFailed).slice(0, 120)}); run npm run doctor to try again`,
        );
      } else if (
        row.action === "update" &&
        result.upToDate &&
        seenAfter &&
        !newer(row.to, seenAfter)
      ) {
        // winget said "nothing newer" because the newest official copy is already here (put first on PATH above):
        // the closing line says that, not what the row held before the update.
        if (!frontLogged)
          log(
            `${PREFIX} ok       ${row.id} ${shortVersion(seenAfter)} is the newest official version and is installed`,
          );
      } else if (row.action === "update" && result.managedCopy) {
        // The release is already here (the copy winget manages): the line above says it is used first, or the
        // shadowed note names the older copy PATH finds first. Nothing was missing, so no line says it was.
        if (!frontLogged && !(seenAfter && newer(row.to, seenAfter)))
          log(
            `${PREFIX} ok       ${row.id} ${shortVersion(seenAfter || String(result.version || row.to))} is the newest official version and is installed`,
          );
      } else if (row.action === "update" && result.upToDate) {
        // winget carries the newest release it knows; a vendor release can be ahead of it.
        const feedWhy = String(feedFailureOf(row.id) || result.resolverReason || "");
        log(
          wingetOnlyReason(row.id)
            ? `${PREFIX} ok       ${row.id} ${row.from} is the newest version winget offers; ${row.to} is out, but ${wingetOnlyReason(row.id)}, so nothing was changed`
            : feedWhy
              ? `${PREFIX} ok       ${row.id} ${row.from} stays installed; ${row.to} is the newest official release, but its installer could not be resolved (${feedWhy.slice(0, 120)}); setup tries again on the next run, npm run doctor retries now`
              : `${PREFIX} ok       ${row.id} ${row.from} is the newest version winget offers; ${row.to} is not in winget yet and no official release feed gave an installer, so nothing was changed`,
        );
      } else if (row.action !== "update" && result.upToDate) {
        // winget answered "nothing to do": the tool was already here and current.
        const here = presentFields(row.id, shortVersion(result.probe?.version || ""));
        printEvent.finish(boardRow(here, idWidth, "done"), finishFieldsOf(here));
      } else if (row.action === "update" && result.outsideWinget) {
        log(
          `${PREFIX} ok       ${row.id} ${row.from} was not installed by winget; left as it is (${row.to} is out; update it from its own installer)`,
        );
      } else {
        // The road is the job's own answer (`via`), so a winget attempt that failed never labels a vendor installer.
        const fetched = fetchedFields(row.id, printEvent.summary(), {
          version: shortVersion(result.probe?.version || row.to || ""),
          via: String(result.via || ""),
        });
        printEvent.finish(boardRow(fetched, idWidth, "done"), finishFieldsOf(fetched));
      }
      if (result.restartRequired) {
        log(
          `${PREFIX} RESTART WINDOWS  ${row.id} asks for a restart; restart once the build is done`,
        );
      }
      if (
        answer &&
        !(
          row.action === "update" &&
          (result.upToDate || result.outsideWinget || result.vendorUpdateFailed)
        )
      ) {
        try {
          resolver?.recordInstall?.(
            answer.key,
            {
              version: String(answer.resolved.version),
              sha256: /^[0-9a-f]{64}$/.test(String(answer.resolved.sha256 || ""))
                ? answer.resolved.sha256
                : "",
              path: "",
              url: String(answer.resolved.url || ""),
              digestSource: String(answer.resolved.digestSource || ""),
              ...(row.action === "update"
                ? { previous: { version: shortVersion(row.from), sha256: "", path: "" } }
                : {}),
            },
            { root },
          );
        } catch {
          /* the stamp is best effort */
        }
      }
      rows.push({
        id: row.id,
        ok: true,
        // An update that changed nothing (winget has nothing newer, outside winget, declined, vendor installer failed)
        // and an install that winget found already current fetched nothing: they are "unchanged", never "fetched".
        downloaded: !(
          result.declined ||
          result.vendorUpdateFailed ||
          result.upToDate ||
          result.outsideWinget
        ),
        ...(result.declined || result.vendorUpdateFailed || result.upToDate || result.outsideWinget
          ? { unchanged: true }
          : {}),
        bytes: Number(printEvent.summary().bytes) || 0,
        ...(result.restartRequired ? { restartRequired: true } : {}),
      });
    } else if (row.older) {
      // The older copy still works: the failed install of the supported line is a note, not a failed setup.
      log(
        `${PREFIX} NOTE     ${row.id} ${row.minVersion} was not installed; ${row.older} stays in use (run npm run doctor to try again)`,
      );
      rows.push({ id: row.id, ok: true, downloaded: false, outdated: true });
    } else {
      log(
        strict(env)
          ? `${PREFIX} FAIL     ${row.id} was not installed`
          : `${PREFIX} NOTE     ${row.id} was not installed; setup goes on`,
      );
      rows.push({ id: row.id, ok: false, error: result?.error || "install failed" });
    }
  }
  for (const line of noteTable(notes)) log(line);
  const failed = rows.filter((row) => !row.ok);
  // What the install or update left on the PC is measured again, so the ledger and the inventory record the real
  // version and place, not the scan taken before the job.
  const after = {};
  const touched = plan
    .filter(
      (row) =>
        (row.action === "install" || row.action === "update") &&
        rows.some((done) => done.id === row.id && done.ok),
    )
    .map((row) => row.id);
  if (touched.length) {
    try {
      const again = await toolchain.detectTools({ force: true, root, only: touched, lean: true });
      for (const tool of again.tools || []) if (tool.installed) after[tool.id] = tool;
    } catch {
      /* the record then keeps the version the job reported */
    }
  }
  recordToolItems(root, plan, detected, rows, { resolved, latest, after, env });
  log(
    `${PREFIX} agent toolkit done: ${rows.filter((row) => row.downloaded).length} fetched, ${rows.filter((row) => row.unchanged).length} unchanged, ${rows.filter((row) => row.ok && !row.downloaded && !row.unchanged && !row.skipped).length} reused, ${failed.length} not installed`,
  );
  try {
    if (typeof stamps?.tally === "function")
      stamps.tally(
        "agent-tools",
        {
          installed: rows.filter((row) => row.downloaded).length,
          kept: rows.filter((row) => row.ok && !row.downloaded && !row.skipped).length,
          skipped: 0,
          bytes: rows
            .filter((row) => row.downloaded)
            .reduce((n, row) => n + (Number(row.bytes) || 0), 0),
        },
        // A tool this PC does not fit is not part of its plan: no skipped row, only the plan decisions.
        { root },
      );
    if (only) {
      // A run limited to a few rows verified only those: it never stamps the whole toolkit as verified.
      if (failed.length) stamps?.clear("agent-tools", { root });
    } else if (stamps && !failed.length)
      // The stamp carries what is present, so a later run that verifies it again reports them KEPT with the real number.
      stamps.record("agent-tools", {
        root,
        by,
        counts: {
          installed: 0,
          kept: rows.filter((row) => row.ok && !row.skipped).length,
          skipped: 0,
          failed: 0,
        },
      });
    else stamps?.clear("agent-tools", { root });
  } catch {
    /* the stamp is best effort */
  }
  const restart = rows.filter((row) => row.restartRequired).map((row) => row.id);
  if (restart.length) {
    log(`${PREFIX} RESTART WINDOWS once to finish: ${restart.join(", ")}`);
  }
  return withDecisions(rows, decisions);
}

/** One line per tool that could not be installed, and the way forward. Empty when all is well. */
function failureReport(rows) {
  const failed = (rows || []).filter((row) => !row.ok);
  if (!failed.length) return [];
  return [
    `${PREFIX} ACTION REQUIRED  ${failed.length} tool(s) could not be installed:`,
    ...failed.map(
      (row) => `${PREFIX}   - ${row.id}: ${String(row.error || "install failed").slice(0, 160)}`,
    ),
    `${PREFIX} Accept the Windows administrator prompt when it appears, check the network, then run: npm run setup:toolkit`,
    `${PREFIX} (or npm run doctor, which repairs and checks again)`,
  ];
}

/**
 * Every tool that could not be installed is one NOTICE line and one entry of the notice record (a tool that verified
 * clears its older entry). Never throws, never changes the rows. Returns the notices recorded.
 */
function recordToolNotices(rows, { root, log = console.log, print = true } = {}) {
  const recorded = [];
  try {
    const open = new Set(setupNotices.readNotices(root).map((entry) => entry.id));
    // The step came back with its rows: an older "the toolkit step crashed" notice no longer holds.
    if (open.has("tool:step")) setupNotices.clearNotice("tool:step", { root });
    // The scan row exists only when the scan itself failed: rows that came back without it mean the scan worked.
    if (open.has("tool:tool scan") && !(rows || []).some((row) => row && row.id === "tool scan"))
      setupNotices.clearNotice("tool:tool scan", { root });
    for (const row of rows || []) {
      if (!row || !row.id) continue;
      const id = `tool:${row.id}`;
      if (row.ok) {
        if (!row.skipped && open.has(id)) setupNotices.clearNotice(id, { root });
        continue;
      }
      const entry = {
        id,
        kind: "tool",
        label: String(row.id),
        reason: String(row.error || "install failed").slice(0, 160),
        installManagerId: String(row.id),
        repair: "npm run setup:toolkit",
      };
      setupNotices.recordNotice(entry, { root, log, print });
      recorded.push(entry);
    }
  } catch {
    /* the record is best effort: a full disk never stops the step */
  }
  return recorded;
}

/**
 * The open-items list. A top-level command (FRIDAY_SUMMARY_OWNER=setup|doctor|build) prints it once at its own end,
 * so this step only counts; run alone (owner unset) it prints the list itself.
 */
function openItemLines(notices, env = process.env) {
  const owner = String(env.FRIDAY_SUMMARY_OWNER || "").trim();
  if (!owner) return setupNotices.summaryLinesOnce(notices, { env });
  // The same two counts the closing lists use (open: the build needs it; later: FRIDAY installs it later), through the shared
  // memo: a step never says "1 item open" and then "3 items open" for one list.
  const { open, later } = setupNotices.openAndLater(notices, env);
  return setupNotices.childSummaryLines(open, { env, later });
}

/**
 * Hands the toolchain the facts of the one PC measurement (<root>/runtime/pc-measure.json) so its CUDA strategies read the
 * driver, the compute capability and the driver's CUDA level from the record instead of asking nvidia-smi again. The
 * provider is lazy and returns null when no valid record exists (the strategies then probe as before).
 */
function bindRecordedFacts(toolchain, root, env = process.env) {
  if (!toolchain || typeof toolchain.setFactsProvider !== "function" || !root) return;
  toolchain.setFactsProvider(
    () => require("./prefetch-models.cjs").readPcRecord(root, env)?.facts ?? null,
  );
}

module.exports = {
  bindRecordedFacts,
  prefetchToolkit,
  openItemLines,
  noteTable,
  fetchedRow,
  fetchedFields,
  presentRow,
  presentFields,
  finishFieldsOf,
  updateDecision,
  wingetLinksDir,
  lineOf,
  recordToolNotices,
  cudaToolkitGate,
  wingetOnlyReason,
  diskPlan,
  eventPrinter,
  WINGET_ANSWERS,
  WINGET_CHATTER,
  fileLedger,
  memoryLedger,
  alreadyTried,
  updateOutcome,
  transientCause,
  retryPause,
  preferNewestCopy,
  preferFolder,
  notHereNote,
  copiesOf,
  newestOf,
  revisitTried,
  wingetPackageDirs,
  firstCopyOnPath,
  shadowWhere,
  frontCopy,
  versionIn,
  resolveToolkit,
  specOfEntry,
  copyRollback,
  tidyLine,
  failureReport,
  strict,
  jobLimitMs,
  toolkitPlan,
  officialOnly,
  allowedFallbacks,
  shortVersion,
  skipReason,
  deferredList,
  toolkitDecisions,
  homeOf,
  fitTokens,
  gpuVendorsOf,
  entriesOf,
  readFacts,
  gateFactsOf,
  fitReason,
  hasFitGate,
  newer,
  mb,
  config,
};

if (require.main === module) {
  // A tool setup installed a moment ago (winget, an installer) is on the registry PATH but not in this process's.
  require("./win-path.cjs").refreshWindowsPath();
  const fridayRoot = require("./friday-root.cjs");
  const picked = fridayRoot.workspaceRootOrDev();
  process.env.FRIDAY_ROOT = process.env.FRIDAY_ROOT || picked.root;
  require("./electron-module.cjs")
    .load("tool-places.cjs")
    .applyToolPlaces({ root: process.env.FRIDAY_ROOT });
  if (picked.development)
    require("./electron-module.cjs").load("staged-assets.cjs").recordStaging(picked.root);
  // A tool whose newer copy setup installed beside an older one is looked for at the copy setup chose to use
  // first, so the build and Doctor name CMake 4.4.5 / Pandoc 3.13 and do not call a newer release "outdated".
  if (process.platform === "win32") {
    try {
      const managed = require("./electron-module.cjs").load("managed-path.cjs");
      const first = managed.readFirst(picked.root);
      if (first.length) process.env.PATH = managed.withFirstPath(process.env.PATH, first);
    } catch {
      /* without a recorded choice the PATH order stands */
    }
  }
  // Doctor and the build pass --no-update: they reuse what this run id already resolved (no second network call per
  // tool) and still update a tool the answer says is older.
  if (process.argv.includes("--no-update")) process.env.FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE = "1";
  const { leave } = require("./leave.cjs");
  prefetchToolkit(path.resolve(picked.root)).then(
    (rows) => {
      const lines = failureReport(rows);
      // One NOTICE line and one record entry per tool; strict mode adds the old ACTION REQUIRED report and exit 1.
      recordToolNotices(rows, { root: picked.root });
      if (strict()) for (const line of lines) console.error(line);
      for (const line of openItemLines(setupNotices.readNotices(picked.root))) console.log(line);
      leave(lines.length && strict() ? 1 : 0);
    },
    (err) => {
      const why = String((err && err.message) || err);
      if (strict()) console.error(`${PREFIX} FAIL     toolkit step crashed: ${why}`);
      else
        setupNotices.recordNotice(
          {
            id: "tool:step",
            kind: "tool",
            label: "agent toolkit",
            reason: `the toolkit step crashed (${why.slice(0, 120)})`,
            repair: "npm run setup:toolkit",
          },
          { root: picked.root },
        );
      leave(strict() ? 1 : 0);
    },
  );
}
