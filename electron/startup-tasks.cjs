/**
 * One registry for work that starts when the app is ready.
 * Critical work shows the window and reaches the kernel.
 * Everything else is after first paint or idle, and each task has a timeout. `setGate(phase, fn)` (or `runPhase(phase, { gate })`) holds each
 * task until the gate resolves (electron/startup-scheduler.cjs: the first paint, then a calm PC).
 */

function createStartupRegistry() {
  const tasks = [];
  const gates = new Map();

  function register(task) {
    if (!task || !task.id || typeof task.run !== "function") {
      throw new Error("a startup task needs an id and a run function");
    }
    tasks.push({
      id: String(task.id),
      phase: task.phase === "critical" || task.phase === "after-first-paint" ? task.phase : "idle",
      timeoutMs: Number(task.timeoutMs) > 0 ? Number(task.timeoutMs) : 8000,
      readiness: task.readiness !== false,
      run: task.run,
      done: false,
    });
    return task.id;
  }

  function runOne(task) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => finish({ id: task.id, timeout: true }), task.timeoutMs);
      if (timer.unref) timer.unref();
      Promise.resolve()
        .then(() => task.run())
        .then((value) => finish({ id: task.id, timeout: false, value }))
        .catch((error) =>
          finish({
            id: task.id,
            timeout: false,
            error: error && error.message ? error.message : String(error),
          }),
        );
    });
  }

  /** The gate every task of `phase` waits for (see runPhase). One gate per phase; a later call replaces it. */
  function setGate(phase, gate) {
    if (typeof gate === "function") gates.set(phase, gate);
    else gates.delete(phase);
  }

  async function runPhase(phase, opts = {}) {
    const readiness = Boolean(opts.readiness);
    const gate = typeof opts.gate === "function" ? opts.gate : gates.get(phase);
    const ran = [];
    for (const task of tasks) {
      if (task.phase !== phase || task.done) continue;
      if (readiness && task.readiness === false) continue;
      task.done = true;
      // The gate holds the task until the window has painted (after-first-paint) or the PC is calm (idle); between two
      // tasks the thread goes back to the event loop so the window's own messages are served first.
      if (gate) {
        try {
          await gate(task);
        } catch {
          /* a failing gate never stops the work: the task runs */
        }
      }
      ran.push(await runOne(task));
      if (!opts.noYield) await new Promise((resolve) => setImmediate(resolve));
    }
    return ran;
  }

  function list() {
    return tasks.map((task) => ({
      id: task.id,
      phase: task.phase,
      timeoutMs: task.timeoutMs,
      readiness: task.readiness,
    }));
  }

  return { register, runPhase, setGate, list };
}

module.exports = { createStartupRegistry };
