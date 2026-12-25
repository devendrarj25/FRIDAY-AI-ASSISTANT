// FRIDAY · tools/system/windows-repair · lib/long-job
//
// Long system work (a Defender scan, sfc, DISM, a volume scan) that Stop and Stop everything can end, and that does
// not hold the chat for half an hour. File Safety uses it too, so two of these never run into each other.
//
// Each piece of work is one toolkit job and gets its own temp folder with three files:
//   cancel     written by Stop; the PowerShell side looks for it twice a second and ends its own child. FRIDAY cannot
//              end an administrator process from outside, so this is how a running repair is stopped.
//   progress   the percentage the tool printed last, shown on the job
//   result     the answer of an administrator helper (its console cannot be read by FRIDAY)
// Work that ends within the short wait answers at once. Longer work answers `running: true` with the job id, never
// "done"; its real result is kept as the last result and told in a notice.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const ADMIN_SCRIPT = path.join(__dirname, "..", "ps", "admin.ps1");
const WAIT_MS = 20_000;
const POLL_MS = 1_000;
const LAST_MAX = 20;

/** Work under way now, by the lane it needs ("repair" and "scan" may overlap each other, never themselves). */
const lanes = new Map();

const storeFile = (root) =>
  root ? path.join(String(root), "cache", "toolkits", "windows-repair", "last-results.json") : null;

/** The last result of each kind of work: `{ [key]: { label, startedAt, finishedAt, result } }`. */
function lastResults(root) {
  const file = storeFile(root);
  if (!file) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function remember(root, key, row) {
  const file = storeFile(root);
  if (!file) return;
  try {
    const rows = Object.entries({ ...lastResults(root), [key]: row })
      .sort((a, b) => String(b[1].finishedAt).localeCompare(String(a[1].finishedAt)))
      .slice(0, LAST_MAX);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    require(path.join(ELECTRON, "safe-write.cjs")).writeFileSafe(
      file,
      JSON.stringify(Object.fromEntries(rows), null, 2),
    );
  } catch {
    /* a result that cannot be kept was still answered or told */
  }
}

function jobsOf(ctx) {
  if (ctx && ctx.deps && "jobs" in ctx.deps) return ctx.deps.jobs;
  if (ctx && ctx.services && ctx.services.jobs) return ctx.services.jobs;
  return require(path.join(ELECTRON, "toolkit-jobs.cjs"));
}

/**
 * A toolkit job of the first kind the job list knows. A halted FRIDAY (or a full list) throws, so work that Stop
 * everything could not reach never starts.
 */
function startJob(jobs, kinds, job) {
  let failure = null;
  for (const kind of kinds) {
    try {
      return jobs.start({ ...job, kind });
    } catch (error) {
      failure = error;
      if (!/Unknown job kind/.test(String(error && error.message))) break;
    }
  }
  throw failure;
}

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/**
 * Runs `work({ cancel, progress, result, isStopped })` as a job. `lane` keeps two of a kind apart; `tell(result)` is the
 * one sentence for the notice. Answers the work's result, or `{ ok, running, jobId, note }` when it takes longer.
 */
async function runLong(ctx, { toolkitId, key, lane, label, tell, work }) {
  const root = (ctx && ctx.root) || "";
  const waitMs = ctx && ctx.deps && ctx.deps.waitMs != null ? ctx.deps.waitMs : WAIT_MS;
  const pollMs = (ctx && ctx.deps && ctx.deps.pollMs) || POLL_MS;
  const busy = lanes.get(lane);
  if (busy)
    return {
      ok: false,
      busy: true,
      jobId: busy.jobId,
      error: `“${busy.label}” is still running. Stop it, or wait until it ends.`,
    };
  const entry = { label, startedAt: new Date().toISOString(), stopped: null, jobId: null };
  lanes.set(lane, entry);
  let dir = null;
  const release = () => {
    if (lanes.get(lane) === entry) lanes.delete(lane);
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  };
  const jobs = jobsOf(ctx);
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-job-"));
    entry.jobId = startJob(jobs, ["work", "media"], {
      toolkitId,
      label,
      meta: { step: "starting" },
      stop: (reason) => {
        entry.stopped = reason || "stopped";
        fs.writeFileSync(path.join(dir, "cancel"), "1");
      },
    });
  } catch (error) {
    release();
    return {
      ok: false,
      ...(error && error.halted ? { halted: true } : {}),
      error: String((error && error.message) || error),
    };
  }
  const files = {
    cancel: path.join(dir, "cancel"),
    progress: path.join(dir, "progress"),
    result: path.join(dir, "result"),
    isStopped: () => Boolean(entry.stopped),
  };
  let percent = null;
  const poll = setInterval(() => {
    const now = Number.parseFloat(readText(files.progress));
    if (!Number.isFinite(now) || now === percent || now < 0 || now > 100) return;
    percent = now;
    jobs.update(entry.jobId, { percent, step: "running" });
  }, pollMs);
  if (poll.unref) poll.unref();

  let answered = false;
  const finished = (async () => {
    let result;
    try {
      result = await work(files);
    } catch (error) {
      result = { ok: false, error: String((error && error.message) || error) };
    }
    if (entry.stopped && result.ok !== true)
      result = {
        ...result,
        ok: false,
        stopped: true,
        error: result.stoppedNote || `“${label}” was stopped before it finished.`,
      };
    delete result.stoppedNote;
    clearInterval(poll);
    jobs.end(entry.jobId);
    release();
    remember(root, key, {
      label,
      startedAt: entry.startedAt,
      finishedAt: new Date().toISOString(),
      result,
    });
    if (answered && !entry.stopped && ctx && ctx.services && ctx.services.notify)
      ctx.services.notify(label, result.ok ? tell(result) : result.error);
    return result;
  })();

  let timer = null;
  const early = await Promise.race([
    finished.then((result) => ({ result })),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    }),
  ]);
  clearTimeout(timer);
  if (early) return early.result;
  answered = true;
  return {
    ok: true,
    running: true,
    jobId: entry.jobId,
    label,
    startedAt: entry.startedAt,
    note: `“${label}” is running, not finished. FRIDAY shows a notice when it ends; Stop on the Tools page ends it.`,
  };
}

/** What runs now: `[{ label, startedAt, jobId, percent }]`. */
function running(ctx) {
  const jobs = jobsOf(ctx);
  return [...lanes.values()].map((entry) => {
    const job = entry.jobId && jobs.get ? jobs.get(entry.jobId) : null;
    return {
      label: entry.label,
      startedAt: entry.startedAt,
      jobId: entry.jobId,
      percent: (job && job.meta && job.meta.percent) ?? null,
    };
  });
}

/**
 * One operation of ps/admin.ps1 as administrator. Windows shows its own UAC prompt, which only the owner answers. The
 * script takes an operation name and checked values, never a command, and leaves its answer in `files.result`.
 */
async function runAdmin(ctx, params, files) {
  const deps = (ctx && ctx.deps) || {};
  const elevated =
    deps.elevated ||
    ((exe, args) => require(path.join(ELECTRON, "toolchain.cjs")).runElevated(exe, args));
  // The absolute path of Windows PowerShell: a program found through PATH is never started as administrator.
  const exe = deps.powershell || require(path.join(ELECTRON, "probe-exec.cjs")).powershellPath();
  const payload = Buffer.from(
    JSON.stringify({
      ...params,
      cancel: files.cancel,
      progress: files.progress,
      result: files.result,
    }),
    "utf8",
  ).toString("base64");
  const answer = await elevated(exe, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-WindowStyle",
    "Hidden",
    "-File",
    // Start-Process joins the list with spaces, so a path with a space carries its own quotes.
    `"${ADMIN_SCRIPT}"`,
    "-Json",
    payload,
  ]);
  const text = readText(files.result);
  if (text) {
    try {
      const value = JSON.parse(text);
      if (value && typeof value === "object") return value;
    } catch {
      return {
        ok: false,
        error: "The administrator helper gave an answer that could not be read.",
      };
    }
  }
  const why = String((answer && answer.error) || "");
  if (/declined|cancel/i.test(why))
    return {
      ok: false,
      declined: true,
      error: "The administrator prompt was not approved, so nothing was changed.",
    };
  return {
    ok: false,
    error: `The administrator helper did not run${why ? `: ${why.replace(/\s+/g, " ").slice(0, 300)}` : "."}`,
  };
}

module.exports = { runLong, runAdmin, running, lastResults, startJob, jobsOf, ADMIN_SCRIPT };
