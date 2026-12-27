/**
 * FRIDAY · a small llama.cpp server beside the main one, for a memory model: the reranker (electron/rerank-server.cjs) and
 * the embedder (electron/embed-server.cjs).
 *
 * They stand apart from the server of the chat models, so a memory search can never push the voice brain out of memory. One
 * runs on a free loopback port with a key made for this launch; it starts with the first search that wants it, ends after
 * two quiet minutes, and fails soft: the caller gets a reason, and a minute passes before it is tried again.
 */
"use strict";

const IDLE_MS = 2 * 60 * 1000;
const RETRY_AFTER_MS = 60 * 1000;

/**
 * @param {object} deps `root()`, `label`, `missing` (the words when the program is not there), `args(file, port, threads)`, `admit(run)` (a slot of the load lane, null when
 *   there is none), `idleMs`, `startMs`, and for tests `runtime`, `spawn`, `fetch`, `track`, `priority`, `now`, `stepMs`.
 */
function createSideServer(deps) {
  const runtime = deps.runtime || require("./llama-runtime.cjs");
  const clock = deps.now || Date.now;
  // A call names its own limit; one that names none ends after a minute.
  const request =
    deps.fetch || ((url, init) => fetch(url, { signal: AbortSignal.timeout(60_000), ...init }));
  const admit = deps.admit || ((run) => run());
  let server = null; // { child, port, key, file }
  let starting = null; // { file, job }
  /** Counts the stops: a server that was still loading when a stop came is ended, not kept. */
  let stops = 0;
  let idle = null;
  let failedUntil = 0;
  let active = 0;

  function spawnServer(bin, args, env) {
    const child = (deps.spawn || require("node:child_process").spawn)(bin, args, {
      stdio: "ignore",
      windowsHide: true,
      cwd: require("node:os").tmpdir(),
      env,
    });
    (deps.track || require("./app-lifecycle.cjs").trackOwned)("runner", child, bin);
    try {
      (deps.priority || require("./process-priority.cjs").createPriorityManager({})).lowerChild?.(
        child.pid,
        deps.label,
      );
    } catch {
      /* a refused priority change never stops the server */
    }
    return child;
  }

  function stop() {
    stops += 1;
    clearTimeout(idle);
    idle = null;
    const child = server?.child;
    server = null;
    try {
      child?.kill();
    } catch {
      /* already gone */
    }
  }

  /** Stop and wait until the process is gone, so its address is free for the next one. */
  async function stopAndWait() {
    const child = server?.child;
    const ended = child && new Promise((resolve) => child.once("exit", resolve));
    stop();
    await starting?.job.catch(() => null);
    if (ended) await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 3000))]);
  }

  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => (active ? touch() : stop()), deps.idleMs ?? IDLE_MS);
    idle.unref?.();
  };

  async function start(file) {
    const bin = runtime.findServer(deps.root());
    if (!bin) return { ok: false, reason: deps.missing || "llama.cpp is not installed" };
    const ticket = stops;
    const port = await runtime.freeLoopbackPort();
    if (ticket !== stops) return { ok: false, reason: "it was stopped", busy: true };
    const key = runtime.newLaunchKey();
    const cores = require("node:os").cpus().length || 4;
    const child = spawnServer(
      bin,
      deps.args(file, port, Math.max(1, Math.min(4, Math.floor(cores / 4)))),
      runtime.coreEnv(key),
    );
    let gone = false;
    let foreign = false;
    const ended = () => {
      gone = true;
      if (server?.child === child) {
        server = null;
        deps.onEnd?.();
      }
    };
    child.once("exit", ended);
    child.once("error", ended);
    const until = clock() + (deps.startMs ?? 20_000);
    while (!gone && ticket === stops && clock() < until) {
      const health = await request(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(1500),
      }).catch(() => null);
      // Another program on that port answers too, but it does not ask for this launch's key.
      const bare =
        health?.ok &&
        (await request(`http://127.0.0.1:${port}/tokenize`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
          signal: AbortSignal.timeout(1500),
        }).catch(() => null));
      if (bare && bare.status !== 401) {
        foreign = true;
        break;
      }
      if (bare && !gone && ticket === stops) {
        server = { child, port, key, file };
        return { ok: true };
      }
      await new Promise((resolve) => setTimeout(resolve, deps.stepMs ?? 250));
    }
    try {
      child.kill();
    } catch {
      /* already gone */
    }
    if (ticket !== stops) return { ok: false, reason: "it was stopped", busy: true };
    if (foreign) return { ok: false, reason: `another program uses port ${port}` };
    return { ok: false, reason: gone ? "the server stopped while loading" : "it did not load" };
  }

  async function ensure(file) {
    // One start at a time: whoever wants another file waits for it, and never gets the server of the wrong one.
    while (starting && starting.file !== file) await starting.job.catch(() => null);
    if (starting) return starting.job;
    if (server && server.file !== file) stop();
    if (server) return { ok: true };
    const job = Promise.resolve(admit(() => start(file)))
      .then((got) => got || { ok: false, reason: "the app is busy loading models", busy: true })
      .finally(() => {
        starting = null;
      });
    starting = { file, job };
    return job;
  }

  /** The running server for this file, `{ ok, base, key }`, or `{ ok: false, reason }`. It stays up while it is asked for. */
  async function open(file) {
    if (clock() < failedUntil) return { ok: false, reason: "it was unavailable a moment ago" };
    let ready = await ensure(file);
    // It may end, or be taken by another file, between the start and this line.
    if (ready.ok && server?.file !== file)
      ready = { ok: false, reason: "the server ended", busy: true };
    if (!ready.ok) {
      if (!ready.busy) failedUntil = clock() + RETRY_AFTER_MS;
      return { ok: false, reason: ready.reason };
    }
    touch();
    return { ok: true, base: `http://127.0.0.1:${server.port}`, key: server.key };
  }

  /** Run `use({ base, key })` on the server for this file; an error in it ends the server and is a reason, never a throw. */
  async function withServer(file, use) {
    active += 1;
    try {
      const at = await open(file);
      return at.ok ? { ok: true, value: await use(at) } : at;
    } catch (error) {
      stop();
      failedUntil = clock() + RETRY_AFTER_MS;
      return { ok: false, failed: true, reason: String(error?.message || error) };
    } finally {
      active -= 1;
      if (server) touch();
    }
  }

  return { open, withServer, stop, stopAndWait, request, running: () => Boolean(server) };
}

module.exports = { createSideServer, IDLE_MS, RETRY_AFTER_MS };
