/**
 * Warm worker pool for plugins that were already checked (shipped packs and packs whose smoke test passed).
 *
 * A plugin run used to start a fresh process every time: one for the first load, one for every command, one for every
 * hook of every subscriber (about 31 ms each, so a hook with a hundred subscribers took more than a second). A verified
 * plugin now gets one worker that stays up while the plugin is in use: it loads the plugin once, answers every command
 * and hook as a message, and goes away when the capability host stops the plugin (idle time, memory pressure, the kill
 * switch, quit). All shipped plugins share one worker (`spec.standing`), which the cap on live workers does not count.
 * A pack that was not verified never comes here: it keeps running in its own throwaway isolated process
 * (electron/sandbox.cjs). The pool only moves messages; it decides nothing about what a plugin may do. What a plugin asks
 * of FRIDAY (`{ type: "call" }`) is handed to `spec.onCall` and its answer goes back to the same worker.
 *
 * Bounded: at most `maxWorkers` live at once. A request for a new worker when all of them are busy answers POOL_FULL, and
 * the caller falls back to one isolated run, so nothing waits behind a full pool. A request that runs over its time kills
 * its worker (the watchdog), rejects every request waiting on it, and the next request starts a fresh worker.
 *
 * Pure apart from the injected `spawnWorker` (a handle with send, onMessage, onExit, kill), so tests use fakes and the
 * real child process is only the default.
 */
"use strict";

const DEFAULT_MAX_WORKERS = 2;
const DEFAULT_REQUEST_MS = 30_000;
const DEFAULT_START_MS = 15_000;

function coded(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  return Object.assign(error, extra);
}

/** The real worker: a node child process with an IPC channel, tracked so the kill switch and quit reach it. */
function defaultSpawnWorker(spec) {
  const { spawn } = require("child_process");
  const child = spawn(process.execPath, [...(spec.nodeArgs || []), spec.scriptFile], {
    cwd: spec.cwd,
    windowsHide: true,
    shell: false,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { ...(spec.env || process.env), ELECTRON_RUN_AS_NODE: "1" },
  });
  try {
    require("./app-lifecycle.cjs").trackOwned("plugin-worker", child, spec.scriptFile);
  } catch {
    /* tracking is best effort: the pool still closes its own workers */
  }
  let tail = "";
  const keep = (chunk) => {
    tail = (tail + String(chunk)).slice(-4000);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  const messageHandlers = [];
  const exitHandlers = [];
  child.on("message", (message) => messageHandlers.forEach((fn) => fn(message)));
  let exited = false;
  let markExited;
  const exitedPromise = new Promise((resolve) => {
    markExited = resolve;
  });
  const fireExit = (why) => {
    if (exited) return;
    exited = true;
    markExited();
    exitHandlers.forEach((fn) => fn(why));
  };
  child.on("error", (error) => fireExit(String(error?.message || error)));
  child.on("exit", (code, signal) =>
    fireExit(`exited (${signal || code})${tail ? `: ${tail.trim().slice(-300)}` : ""}`),
  );
  return {
    send: (message) => child.send(message),
    onMessage: (fn) => messageHandlers.push(fn),
    onExit: (fn) => exitHandlers.push(fn),
    output: () => tail,
    /** Resolves when the child is gone: Windows keeps its working folder locked until then. */
    exited: exitedPromise,
    kill: () => {
      try {
        if (process.platform === "win32" && child.pid) {
          require("./app-lifecycle.cjs").killProcessTree(child.pid);
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        /* already gone */
      }
    },
  };
}

function createPluginPool({
  spawnWorker = defaultSpawnWorker,
  maxWorkers = DEFAULT_MAX_WORKERS,
  clock = Date.now,
  log = () => undefined,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const workers = new Map();
  const stopping = new Set();
  let seq = 0;
  const counters = { spawned: 0, requests: 0, killed: 0, timedOut: 0, full: 0 };
  const cap = () => (typeof maxWorkers === "function" ? maxWorkers() : maxWorkers);

  function drop(worker, why) {
    if (workers.get(worker.key) === worker) workers.delete(worker.key);
    for (const [, waiter] of worker.pending) {
      clearTimer(waiter.timer);
      // `begun`: the plugin had this one in hand when its worker ended, so it is not simply sent again.
      waiter.reject(
        coded("WORKER_EXIT", `the plugin worker stopped: ${why}`, {
          begun: Boolean(waiter.begun),
          why,
        }),
      );
    }
    worker.pending.clear();
    if (!worker.ready.settled) {
      worker.ready.settled = true;
      worker.ready.reject(coded("WORKER_EXIT", `the plugin worker stopped: ${why}`, { why }));
    }
  }

  function kill(worker, why) {
    counters.killed += 1;
    worker.closing = true;
    drop(worker, why);
    try {
      worker.handle.kill();
    } catch {
      /* already gone */
    }
    const gone = worker.handle.exited;
    if (gone && typeof gone.then === "function") {
      stopping.add(gone);
      const release = () => stopping.delete(gone);
      gone.then(release, release);
    }
  }

  function create(spec, startMs) {
    const handle = spawnWorker(spec);
    counters.spawned += 1;
    let resolveReady;
    let rejectReady;
    const readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    readyPromise.catch(() => undefined);
    const worker = {
      key: spec.key,
      handle,
      pending: new Map(),
      standing: spec.standing === true,
      info: null,
      lastUsedAt: clock(),
      ready: Object.assign(readyPromise, {
        settled: false,
        resolve: (value) => {
          readyPromise.settled = true;
          resolveReady(value);
        },
        reject: (error) => rejectReady(error),
      }),
    };
    handle.onMessage((message) => {
      if (!message || typeof message !== "object") return;
      if (message.type === "ready") {
        worker.info = {
          tools: Array.isArray(message.tools) ? message.tools : [],
          commands: Array.isArray(message.commands) ? message.commands : [],
        };
        if (!worker.ready.settled) worker.ready.resolve(worker.info);
        return;
      }
      if (message.type === "failed" && !worker.ready.settled) {
        worker.ready.settled = true;
        worker.ready.reject(coded("START_FAILED", String(message.error || "the plugin failed")));
        return;
      }
      if (message.type === "call") {
        if (!worker.closing) void answerCall(worker, spec, message);
        return;
      }
      const waiter = worker.pending.get(message.id);
      if (!waiter) return;
      if (message.type === "begin") {
        waiter.begin();
        return;
      }
      worker.pending.delete(message.id);
      clearTimer(waiter.timer);
      waiter.resolve(message);
    });
    handle.onExit((why) => {
      if (workers.get(spec.key) === worker) log("pool-exit", `${spec.key}: ${why}`);
      const byUs = Boolean(worker.closing);
      drop(worker, why);
      if (typeof spec.onExit === "function") {
        try {
          // `byUs` is true when the pool itself closed the worker (idle, evicted, the kill switch): not a crash.
          spec.onExit(why, { closing: byUs });
        } catch {
          /* a listener never breaks the pool */
        }
      }
    });
    worker.startTimer = setTimer(() => {
      if (!worker.ready.settled) {
        counters.timedOut += 1;
        worker.ready.settled = true;
        worker.ready.reject(coded("START_TIMEOUT", `${spec.key} did not start in ${startMs} ms`));
        kill(worker, "start-timeout");
      }
    }, startMs);
    if (worker.startTimer?.unref) worker.startTimer.unref();
    worker.ready.then(
      () => clearTimer(worker.startTimer),
      () => clearTimer(worker.startTimer),
    );
    workers.set(spec.key, worker);
    return worker;
  }

  /** What a plugin asked of FRIDAY, answered to its worker. Its own time limit stands still while the owner decides. */
  async function answerCall(worker, spec, message) {
    const waiter = worker.pending.get(message.job);
    waiter?.hold();
    let value;
    try {
      value =
        typeof spec.onCall === "function"
          ? await spec.onCall(message, { waiting: Boolean(waiter), kind: waiter?.op || "" })
          : { ok: false, error: "FRIDAY does not answer this plugin here." };
    } catch (error) {
      value = { ok: false, error: String(error?.message || error) };
    }
    waiter?.release();
    if (worker.closing) return;
    try {
      worker.handle.send({ type: "answer", call: message.call, value: value ?? { ok: true } });
    } catch {
      /* the worker is going away: its requests are rejected by its exit */
    }
  }

  /** The worker of `spec.key`, started if needed; null when the pool is full of busy workers. */
  function acquire(spec, startMs) {
    const existing = workers.get(spec.key);
    if (existing) return existing;
    const counted = [...workers.values()].filter((w) => !w.standing);
    if (!spec.standing && counted.length >= cap()) {
      const idle = counted
        .filter((w) => w.pending.size === 0)
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
      if (!idle) {
        counters.full += 1;
        return null;
      }
      kill(idle, "evicted");
    }
    return create(spec, startMs);
  }

  /**
   * Make sure the worker of `spec.key` is up and return what the plugin registered ({ tools, commands }).
   * Rejects with POOL_FULL, START_FAILED, START_TIMEOUT or WORKER_EXIT.
   */
  async function start(spec, { startupTimeoutMs = DEFAULT_START_MS } = {}) {
    const worker = acquire(spec, startupTimeoutMs);
    if (!worker) throw coded("POOL_FULL", "every plugin worker is busy");
    worker.lastUsedAt = clock();
    return worker.ready;
  }

  /** One message to the worker of `spec.key` and its reply. A reply that does not come in `timeoutMs` kills the worker. */
  async function request(spec, message, { timeoutMs = DEFAULT_REQUEST_MS, startupTimeoutMs } = {}) {
    await start(spec, { startupTimeoutMs });
    const worker = workers.get(spec.key);
    if (!worker) throw coded("WORKER_EXIT", "the plugin worker stopped");
    counters.requests += 1;
    worker.lastUsedAt = clock();
    seq += 1;
    const id = `r${seq}`;
    return new Promise((resolve, reject) => {
      const expired = () => {
        // Still in the line behind one the worker has in hand: that one's own clock says when the worker is stuck.
        if (!waiter.begun && [...worker.pending.values()].some((other) => other.begun)) {
          arm();
          return;
        }
        counters.timedOut += 1;
        worker.pending.delete(id);
        reject(
          coded("TIMEOUT", `the plugin did not answer in ${timeoutMs} ms`, { begun: waiter.begun }),
        );
        // A worker that stopped answering cannot be trusted with the next request.
        kill(worker, "request-timeout");
      };
      const arm = () => {
        clearTimer(waiter.timer);
        waiter.timer = setTimer(expired, timeoutMs);
        if (waiter.timer?.unref) waiter.timer.unref();
      };
      let holds = 0;
      const waiter = {
        op: message.op,
        begun: false,
        timer: null,
        // The clock of a request starts when its plugin starts on it, not while it stands in the line of the worker.
        begin: () => {
          waiter.begun = true;
          arm();
        },
        hold: () => {
          holds += 1;
          clearTimer(waiter.timer);
        },
        release: () => {
          holds -= 1;
          if (holds === 0 && worker.pending.get(id) === waiter) arm();
        },
        resolve: (reply) => {
          worker.lastUsedAt = clock();
          resolve(reply);
        },
        reject,
      };
      arm();
      worker.pending.set(id, waiter);
      try {
        worker.handle.send({ ...message, id });
      } catch (error) {
        clearTimer(waiter.timer);
        worker.pending.delete(id);
        kill(worker, "send-failed");
        reject(coded("WORKER_EXIT", String(error?.message || error)));
      }
    });
  }

  const has = (key) => workers.has(key);

  function close(key, why = "closed") {
    const worker = workers.get(key);
    if (!worker) return false;
    kill(worker, why);
    return true;
  }

  function closeAll(why = "stop-everything") {
    let n = 0;
    for (const worker of [...workers.values()]) {
      kill(worker, why);
      n += 1;
    }
    return n;
  }

  /** Resolves once every worker this pool killed has really exited (or after `timeoutMs`). */
  async function whenStopped(timeoutMs = 5000) {
    if (stopping.size === 0) return;
    let timer;
    const limit = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      if (timer?.unref) timer.unref();
    });
    await Promise.race([Promise.allSettled([...stopping]), limit]);
    clearTimeout(timer);
  }

  /** Close workers idle for `idleMs` (a caller without the capability host); returns the keys it closed. */
  function sweep(now = clock(), idleMs = 60_000) {
    const closed = [];
    for (const worker of [...workers.values()]) {
      if (worker.pending.size === 0 && now - worker.lastUsedAt >= idleMs) {
        closed.push(worker.key);
        kill(worker, "idle");
      }
    }
    return closed;
  }

  function stats() {
    return {
      live: workers.size,
      cap: cap(),
      busy: [...workers.values()].filter((w) => w.pending.size > 0).length,
      keys: [...workers.keys()],
      ...counters,
    };
  }

  return { start, request, has, close, closeAll, whenStopped, sweep, stats };
}

module.exports = { createPluginPool, defaultSpawnWorker, DEFAULT_MAX_WORKERS };
