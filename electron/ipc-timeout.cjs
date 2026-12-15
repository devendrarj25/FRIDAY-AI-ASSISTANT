/**
 * Wait limits for renderer invokes.
 * A budget expiry rejects the invoke. It does not abort the work.
 *
 * While the app is still starting (setBootGate), a quick call gets a longer wait and an expiry is not an error to the
 * page: the start-up is busy, so the page keeps waiting and the expiry is only logged. After the start, the 30 s limit
 * is unchanged.
 */
const { budgetFor, QUICK_MS, STREAM_IDLE_MS } = require("./ipc-budget-table.cjs");
const stallJournal = require("./stall-journal.cjs");

const inflight = new Set();

/** The wait a quick call gets while the app is starting. */
const BOOT_QUICK_MS = 90_000;
let isBooting = () => false;
let onBootExpiry = () => {};

/**
 * `booting()` says whether the app is still starting; `expired(budget)` is told of each wait that ran out then.
 * Called once by the main process. Anything that is not a function restores the default (never booting).
 */
function setBootGate(booting, expired) {
  isBooting = typeof booting === "function" ? booting : () => false;
  onBootExpiry = typeof expired === "function" ? expired : () => {};
}

function budgetError(budget) {
  const where = budget.method ? `${budget.channel} ${budget.method}` : budget.channel;
  const kind = budget.class === "stream" ? "stream inactivity" : budget.class;
  const error = new Error(`ipc budget expired: ${kind} (${where})`);
  error.code = "IPC_BUDGET";
  error.budgetClass = budget.class;
  error.channel = budget.channel;
  error.method = budget.method || "";
  return error;
}

function timeoutMs(channel, method) {
  return budgetFor(channel, method ? [method] : []).ms;
}

/** Any in-flight stream sees output from the worker that produced it. */
function noteActivity() {
  for (const controls of inflight) {
    if (controls.budget.class === "stream") controls.beat();
  }
}

function longWorkActive() {
  for (const controls of inflight) {
    if (controls.budget.class === "long-job" || controls.budget.class === "stream") return true;
  }
  return false;
}

function runWithBudget(channel, args, work, options = {}) {
  const budget = budgetFor(channel, args);
  const override = Number.isFinite(options.ms) ? options.ms : null;
  const controls = { budget, beat() {} };
  inflight.add(controls);
  let timer = null;
  let settled = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const promise = new Promise((resolve, reject) => {
    const arm = () => {
      let ms = override != null ? override : budget.ms;
      if (!ms) return;
      const quickBoot = override == null && budget.class === "quick" && isBooting();
      if (quickBoot) ms = Math.max(ms, BOOT_QUICK_MS);
      clear();
      timer = setTimeout(() => {
        if (settled) return;
        if (quickBoot && isBooting()) {
          // Still starting: log it and keep waiting; the page is not told.
          onBootExpiry(budget);
          arm();
          return;
        }
        settled = true;
        reject(budgetError(budget));
      }, ms);
      if (timer.unref) timer.unref();
    };
    controls.beat = () => {
      if (budget.class === "stream" && override == null) arm();
    };
    // The synchronous part of a handler holds the message loop: the stall journal records it when it is slow.
    const job = Promise.resolve().then(() =>
      typeof work === "function" ? stallJournal.timeIpc(budget.channel, work) : work,
    );
    job.then(
      (value) => {
        if (settled) return;
        settled = true;
        clear();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clear();
        reject(error);
      },
    );
    if (override != null || budget.class !== "long-job") arm();
  }).finally(() => {
    clear();
    inflight.delete(controls);
  });
  return { promise, beat: () => controls.beat(), budget };
}

function withIpcTimeout(channel, work, msOrOptions) {
  const options =
    typeof msOrOptions === "number"
      ? { ms: msOrOptions }
      : msOrOptions && typeof msOrOptions === "object"
        ? msOrOptions
        : {};
  return runWithBudget(channel, options.args || [], work, options).promise;
}

module.exports = {
  QUICK_MS,
  STREAM_IDLE_MS,
  BOOT_QUICK_MS,
  setBootGate,
  budgetFor,
  budgetError,
  timeoutMs,
  noteActivity,
  longWorkActive,
  runWithBudget,
  withIpcTimeout,
};
