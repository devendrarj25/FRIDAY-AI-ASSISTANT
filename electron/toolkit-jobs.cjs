// FRIDAY · toolkit jobs: the one owner of work a toolkit leaves running after its action returns.
//
// A timer, an alarm, a stopwatch, a screen recording, a download or a keep-awake hold is started here with the function
// that stops it. The Tools page lists them under "Running now" (each with Stop), Stop everything ends every one of them
// (`stopAll("halted")`), and so does quitting FRIDAY (`stopAll("quit")`). While Stop everything is on, a new job is
// refused. A job that finishes on its own calls `end(id)`.
//
// main.cjs wires it: `configure({ isHalted, onChange })`; onChange broadcasts `toolpacks:jobs-changed`.
"use strict";

const KINDS = Object.freeze([
  "timer",
  "alarm",
  "stopwatch",
  "recording",
  "download",
  "keep-awake",
  "media",
  "setup",
  "work",
  "share",
]);
const MAX_JOBS = 64;

class HaltedError extends Error {
  constructor(label) {
    super(`Stop everything is on, so “${label}” was not started. Resume FRIDAY to start it.`);
    this.code = "HALTED";
    this.halted = true;
  }
}

/** A job list. `{ isHalted, onChange, now }` can be given now or later through `configure`. */
function createJobs(options = {}) {
  const jobs = new Map();
  let seq = 0;
  const alsoStop = new Set();
  let isHalted = typeof options.isHalted === "function" ? options.isHalted : () => false;
  let onChange = typeof options.onChange === "function" ? options.onChange : null;
  const now = typeof options.now === "function" ? options.now : () => Date.now();

  const view = (job) => ({
    id: job.id,
    toolkitId: job.toolkitId,
    kind: job.kind,
    label: job.label,
    startedAt: job.startedAt,
    meta: { ...job.meta },
  });

  function changed() {
    if (!onChange) return;
    try {
      onChange(list());
    } catch {
      /* a listener never breaks the job list */
    }
  }

  function configure(next = {}) {
    if (typeof next.isHalted === "function") isHalted = next.isHalted;
    if (typeof next.onChange === "function") onChange = next.onChange;
    return api;
  }

  /**
   * Starts a job and returns its id. `stop` ends the work (called once, by Stop, Stop everything or quit). Throws a
   * `HALTED` error while Stop everything is on, and on an unknown kind.
   */
  function start({ toolkitId, kind, label, stop, meta } = {}) {
    const name = String(label || kind || "job").slice(0, 160);
    if (!KINDS.includes(kind)) throw new Error(`Unknown job kind "${kind}".`);
    if (typeof stop !== "function") throw new Error("A job needs a stop function.");
    let halted = false;
    try {
      halted = isHalted() === true;
    } catch {
      halted = true; // an unreadable halt state reads as halted: nothing new starts
    }
    if (halted) throw new HaltedError(name);
    if (jobs.size >= MAX_JOBS) throw new Error(`At most ${MAX_JOBS} toolkit jobs can run at once.`);
    seq += 1;
    const id = `job-${now().toString(36)}-${seq}`;
    jobs.set(id, {
      id,
      toolkitId: String(toolkitId || ""),
      kind,
      label: name,
      stop,
      startedAt: now(),
      meta: meta && typeof meta === "object" && !Array.isArray(meta) ? { ...meta } : {},
    });
    changed();
    return id;
  }

  /** Every running job, oldest first (no stop functions). */
  function list() {
    return [...jobs.values()].map(view);
  }

  function get(id) {
    const job = jobs.get(String(id || ""));
    return job ? view(job) : null;
  }

  /** Merges progress into a job's meta (a download's bytes, a recording's seconds). */
  function update(id, meta) {
    const job = jobs.get(String(id || ""));
    if (!job || !meta || typeof meta !== "object") return false;
    job.meta = { ...job.meta, ...meta };
    changed();
    return true;
  }

  /** A job that finished by itself: removed without calling its stop. */
  function end(id) {
    const removed = jobs.delete(String(id || ""));
    if (removed) changed();
    return removed;
  }

  function runStop(job, reason) {
    try {
      const out = job.stop(reason);
      if (out && typeof out.catch === "function") out.catch(() => {});
    } catch {
      /* a failing stop still removes the job */
    }
  }

  /** Stops one job; true when it was running. */
  function stop(id, reason = "stopped") {
    const job = jobs.get(String(id || ""));
    if (!job) return false;
    jobs.delete(job.id);
    runStop(job, reason);
    changed();
    return true;
  }

  /** Stops every job ("halted" for Stop everything, "quit" when FRIDAY closes). Returns how many were stopped. */
  function stopAll(reason = "stopped") {
    const all = [...jobs.values()];
    jobs.clear();
    for (const job of all) runStop(job, reason);
    for (const stop of alsoStop) runStop({ stop }, reason);
    if (all.length) changed();
    return all.length;
  }

  /** Work that is no job of its own (an action that has not answered yet) ends with `stopAll` too: `stop(reason)`. */
  function onStopAll(stop) {
    alsoStop.add(stop);
  }

  const api = { configure, start, list, get, update, end, stop, stopAll, onStopAll, KINDS };
  return api;
}

const jobs = createJobs();

module.exports = { ...jobs, createJobs, KINDS, HaltedError, MAX_JOBS };
