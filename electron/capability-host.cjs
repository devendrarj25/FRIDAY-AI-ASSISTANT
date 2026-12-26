/**
 * Capability host: the one lifecycle engine for everything FRIDAY starts and stops as work needs it (plugin and tool
 * workers, MCP servers, local models, voice engines). Installed count never equals loaded count: an item is started on
 * its first `ensure`, kept while a lease holds it, stopped when it has been idle for its class time (config/capability-ttl.json),
 * and stopped at once when memory is short, the PC is on battery for long, the kill switch is pulled or the app quits.
 *
 * State machine of one item: cold -> warming -> ready <-> idle -> stopping -> cold, with `failed` after repeated
 * failures. `ensure` hands out a lease and counts it (refcount); the last `release` starts the idle time; `touch` resets it.
 * A start in flight is shared (one start per item, however many callers). A start or a crash that fails waits 1 s, 2 s, 4 s
 * before the next try, and after five failures in a row the item stays `failed` until `retry`. A restart only happens on the
 * next `ensure`, never in the background.
 *
 * Pure apart from what is injected: `registry` (get(id) -> manifest record), `drivers` (per kind: start and stop), `governor`
 * (the resource governor: every start of an extension runs as a job in its `app` lane, with its deadline and kill switch),
 * `leases` (handed to drivers that load models), `clock`, `log`. It owns no timer for idle stops: `sweep()` is called from the
 * governor tick, and returns at once when nothing is live. The only timers are the short bound on one stop in flight.
 * Output of a capability is untrusted data and the approval path is not touched here; this module decides when, never what.
 */
"use strict";

const PRIORITIES = ["voice", "chat", "app", "background", "prefetch"];
/** The governor's own rank names: the app and chat of the owner both ride the chat rank. */
const GOVERNOR_PRIORITY = {
  voice: "voice",
  chat: "chat",
  app: "chat",
  background: "background",
  prefetch: "prefetch",
};
const STATES = ["cold", "warming", "ready", "idle", "stopping", "failed"];
const LIVE = new Set(["warming", "ready", "idle", "stopping"]);

const DEFAULT_BACKOFF = { stepsMs: [1000, 2000, 4000], maxTries: 5, stableMs: 30_000 };

function coded(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  return Object.assign(error, extra);
}

function loadTtlTable(read) {
  try {
    const reader =
      read || (() => require("./resource-paths.cjs").readConfigJson("capability-ttl.json", null));
    const row = reader();
    const value = row && Object.prototype.hasOwnProperty.call(row, "value") ? row.value : row;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** Problems in a table, as plain lines (empty = fine). The contract test and a bad owner edit both read this. */
function validateTable(table) {
  const problems = [];
  const t = table && typeof table === "object" ? table : {};
  const secs = t.ttlSeconds || {};
  for (const [cls, value] of Object.entries(secs)) {
    if (value !== null && !(Number.isFinite(value) && value >= 0))
      problems.push(`ttlSeconds.${cls} is not a number of seconds`);
  }
  if (!Number.isFinite(secs.default)) problems.push("ttlSeconds.default is missing");
  for (const tier of ["T0", "T1", "T2", "T3"]) {
    if (!(Number(t.tierMultiplier?.[tier]) > 0)) problems.push(`tierMultiplier.${tier} is missing`);
    if (!t.residentCaps?.[tier]) problems.push(`residentCaps.${tier} is missing`);
  }
  for (const [kind, row] of Object.entries(t.kinds || {})) {
    if (!Object.prototype.hasOwnProperty.call(secs, row.ttlClass))
      problems.push(`kinds.${kind}.ttlClass ${row.ttlClass} has no ttlSeconds`);
  }
  for (const [kind, roles] of Object.entries(t.roleClasses || {})) {
    for (const [role, cls] of Object.entries(roles)) {
      if (!Object.prototype.hasOwnProperty.call(secs, cls))
        problems.push(`roleClasses.${kind}.${role} -> ${cls} has no ttlSeconds`);
    }
  }
  for (const cls of Object.keys(t.ttlOverrides || {})) {
    if (!Object.prototype.hasOwnProperty.call(secs, cls))
      problems.push(`ttlOverrides.${cls} has no ttlSeconds`);
  }
  for (const cls of Object.keys(t.keepAlive || {})) {
    const rules = t.keepAlive[cls];
    if (!Array.isArray(rules) || !rules.length || !rules.some((r) => !r.when))
      problems.push(`keepAlive.${cls} needs a final rule without a condition`);
  }
  return problems;
}

/** The TTL class of a registry record: its own `ttlClass`, then its role, then what the kind says. */
function ttlClassOf(record, table = {}) {
  const secs = table.ttlSeconds || {};
  const has = (cls) => typeof cls === "string" && Object.prototype.hasOwnProperty.call(secs, cls);
  if (has(record?.ttlClass)) return record.ttlClass;
  const kind = record?.kind;
  const byRole = table.roleClasses?.[kind]?.[String(record?.role || "")];
  if (has(byRole)) return byRole;
  if (kind === "mcp") {
    if (record.transport === "http") return "mcp-http";
    return record.stateful ? "mcp-stateful" : "mcp-stdio";
  }
  if (kind === "plugin" && record.trusted) return "plugin-trusted";
  const byKind = table.kinds?.[kind]?.ttlClass;
  return has(byKind) ? byKind : "default";
}

/** The Ollama keep_alive of a model class on this PC: the first rule whose conditions hold. */
function keepAliveFor(ttlClass, facts = {}, table = {}) {
  const rules = table.keepAlive?.[ttlClass];
  if (!Array.isArray(rules)) return null;
  for (const rule of rules) {
    const w = rule.when;
    if (!w) return rule.value;
    if (w.voiceAuto !== undefined && Boolean(facts.voiceAuto) !== Boolean(w.voiceAuto)) continue;
    if (w.minRamGb !== undefined && !(Number(facts.ramGb) >= w.minRamGb)) continue;
    if (w.minVramGb !== undefined && !(Number(facts.vramGb) >= w.minVramGb)) continue;
    return rule.value;
  }
  return null;
}

/** Idle time (ms) of a TTL class on a tier: Infinity = never stopped by idle time. */
function idleMsFor(
  ttlClass,
  { tier = "T1", battery = false, level = "ok", pinned = false } = {},
  table = {},
) {
  if (pinned) return Infinity;
  if (level === "high" || level === "critical") return 0;
  const secs = table.ttlSeconds || {};
  const base = Object.prototype.hasOwnProperty.call(secs, ttlClass) ? secs[ttlClass] : secs.default;
  if (base === null || base === undefined) return Infinity;
  const override = table.ttlOverrides?.[ttlClass]?.[tier];
  const mult = Number(table.tierMultiplier?.[tier]) > 0 ? Number(table.tierMultiplier[tier]) : 1;
  let ms = (Number.isFinite(override) ? override : base * mult) * 1000;
  if (battery) ms *= Number(table.batteryMultiplier) > 0 ? Number(table.batteryMultiplier) : 1;
  return Math.max(0, Math.round(ms));
}

/** The live-count cap of a group on a tier (null = unlimited). */
function capFor(group, tier, table = {}) {
  const v = table.residentCaps?.[tier]?.[group];
  return Number.isFinite(v) ? v : null;
}

function createCapabilityHost({
  registry,
  drivers = {},
  governor = null,
  leases = null,
  clock = Date.now,
  log = () => undefined,
  table = null,
  tier = "T1",
  battery = () => false,
  defer = null,
  onState = null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (!registry || typeof registry.get !== "function")
    throw new TypeError("a registry with get(id) is required");
  const cfg = table && typeof table === "object" ? table : loadTtlTable();
  const backoff = { ...DEFAULT_BACKOFF, ...(cfg.backoff || {}) };
  const entries = new Map();
  let sessionSeq = 0;

  const now = () => Number(clock());
  const tierNow = () => {
    const t = typeof tier === "function" ? tier() : tier;
    return cfg.tierMultiplier?.[t] ? t : "T1";
  };
  const levelNow = () => {
    try {
      return (governor && typeof governor.level === "function" && governor.level()) || "ok";
    } catch {
      return "ok";
    }
  };
  const onBattery = () => {
    try {
      return Boolean(battery());
    } catch {
      return false;
    }
  };
  const note = (event, detail) => {
    try {
      log(event, detail);
    } catch {
      /* a log never stops a start */
    }
  };

  const kindRow = (kind) => cfg.kinds?.[kind] || {};
  const groupOf = (kind) => kindRow(kind).group ?? null;
  const laneOf = (kind) => kindRow(kind).lane ?? null;

  function setState(entry, state) {
    if (entry.state === state) return;
    const from = entry.state;
    entry.state = state;
    note("state", `${entry.id}: ${from} -> ${state}`);
    if (typeof onState === "function") {
      try {
        onState({ id: entry.id, kind: entry.kind, from, to: state, at: now() });
      } catch {
        /* a listener never stops the host */
      }
    }
  }

  function entryFor(rec) {
    let entry = entries.get(rec.id);
    if (!entry) {
      entry = {
        id: rec.id,
        kind: rec.kind,
        rec,
        state: "cold",
        refs: 0,
        gen: 0,
        handle: null,
        token: null,
        starting: null,
        stopping: null,
        runtimePin: false,
        startedAt: 0,
        lastUsedAt: 0,
        idleSince: 0,
        failures: 0,
        nextRetryAt: 0,
        lastError: null,
      };
      entries.set(rec.id, entry);
    }
    entry.rec = rec;
    entry.kind = rec.kind;
    return entry;
  }

  const isPinned = (entry) => Boolean(entry.runtimePin || entry.rec?.pinned);
  const classOf = (entry) => ttlClassOf(entry.rec, cfg);

  function ttlOf(entry, level) {
    return idleMsFor(
      classOf(entry),
      { tier: tierNow(), battery: onBattery(), level, pinned: isPinned(entry) },
      cfg,
    );
  }

  function makeToken() {
    const controller = new AbortController();
    let reject;
    const whenCancelled = new Promise((_, rej) => {
      reject = rej;
    });
    whenCancelled.catch(() => undefined);
    const token = {
      controller,
      cancelled: false,
      whenCancelled,
      cancel(why) {
        if (token.cancelled) return;
        token.cancelled = true;
        const error = coded("CANCELLED", `stopped: ${why}`);
        try {
          controller.abort(error);
        } catch {
          /* already aborted */
        }
        reject(error);
      },
    };
    return token;
  }

  async function stopHandle(entry, handle, why) {
    const driver = drivers[entry.kind];
    if (!driver || typeof driver.stop !== "function" || handle === null || handle === undefined)
      return;
    const limit = Number.isFinite(cfg.stopTimeoutMs) ? cfg.stopTimeoutMs : 5000;
    let timer = null;
    try {
      await Promise.race([
        Promise.resolve().then(() => driver.stop(entry.rec, handle, why)),
        new Promise((resolve) => {
          timer = setTimer(resolve, limit);
          if (timer && timer.unref) timer.unref();
        }),
      ]);
    } catch (error) {
      note("stop-error", `${entry.id}: ${error?.message || error}`);
    } finally {
      if (timer) clearTimer(timer);
    }
  }

  /** Stop one live item: the handle goes, the lease count is dropped, the state returns to cold. */
  function stopEntry(entry, why) {
    if (entry.stopping) return entry.stopping;
    if (!entry.handle && entry.state !== "ready" && entry.state !== "idle")
      return Promise.resolve();
    const handle = entry.handle;
    entry.handle = null;
    entry.gen += 1;
    entry.refs = 0;
    entry.idleSince = 0;
    setState(entry, "stopping");
    entry.stopping = stopHandle(entry, handle, why).then(() => {
      entry.stopping = null;
      if (entry.state === "stopping") setState(entry, "cold");
      note("stopped", `${entry.id}: ${why}`);
    });
    return entry.stopping;
  }

  function recordFailure(entry, error, { crashed = false } = {}) {
    const stable = crashed && entry.startedAt && now() - entry.startedAt >= backoff.stableMs;
    entry.failures = stable ? 1 : entry.failures + 1;
    entry.lastError = String(error?.message || error || "failed").slice(0, 300);
    const steps = backoff.stepsMs;
    const wait = steps[Math.min(entry.failures - 1, steps.length - 1)];
    entry.nextRetryAt = now() + wait;
    setState(entry, entry.failures >= backoff.maxTries ? "failed" : "cold");
    note(
      "failure",
      `${entry.id}: try ${entry.failures} of ${backoff.maxTries}: ${entry.lastError}`,
    );
  }

  /** What a running item takes a place in: nothing when it lives in a process others share (`rec.shared`). */
  const groupOfRec = (rec) => (rec?.shared === true ? null : groupOf(rec?.kind));

  function liveInGroup(group, exceptId) {
    return [...entries.values()].filter(
      (e) => e.id !== exceptId && LIVE.has(e.state) && groupOfRec(e.rec) === group,
    );
  }

  /** Free room under the group's cap (LRU of the idle, never a pinned or an in-use one); throws when none can go. */
  function reserveRoom(rec) {
    const group = groupOfRec(rec);
    const cap = group ? capFor(group, tierNow(), cfg) : null;
    if (cap === null) return [];
    const live = liveInGroup(group, rec.id);
    const over = live.length - (cap - 1);
    if (over <= 0) return [];
    const evictable = live
      .filter((e) => e.state === "idle" && e.refs === 0 && !isPinned(e))
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    // An item already stopping frees its room by itself.
    const stopping = live.filter((e) => e.state === "stopping").length;
    const need = over - stopping;
    if (need <= 0) return live.filter((e) => e.state === "stopping").map((e) => e.stopping);
    if (evictable.length < need) {
      throw coded(
        "CAP_REACHED",
        `${group} is at its limit of ${cap} on this PC and every one is in use`,
        { group, cap },
      );
    }
    return [
      ...live.filter((e) => e.state === "stopping").map((e) => e.stopping),
      ...evictable.slice(0, need).map((e) => stopEntry(e, "evicted")),
    ];
  }

  function launch(entry, rec, opts, token) {
    const driver = drivers[rec.kind];
    const work = ({ signal }) =>
      driver.start(rec, {
        signal,
        reason: opts.reason,
        priority: opts.priority,
        leases,
        exited: (why) => reportExit(rec.id, why),
      });
    const lane = laneOf(rec.kind);
    if (!governor || !lane || typeof governor.run !== "function")
      return Promise.resolve().then(() => work({ signal: token.controller.signal }));
    const limit = Number.isFinite(rec.startupTimeoutMs)
      ? rec.startupTimeoutMs
      : (cfg.startupTimeoutMs?.[rec.kind] ?? cfg.startupTimeoutMs?.default);
    return governor.run(lane, work, {
      priority: GOVERNOR_PRIORITY[opts.priority] || "background",
      signal: token.controller.signal,
      deadlineMs: Number.isFinite(limit) ? limit : undefined,
      onTimeout: () => {
        // The start ran over its time: whatever it spawned goes (the driver gets no handle, so it is told by id).
        const d = drivers[rec.kind];
        if (d && typeof d.abort === "function")
          void Promise.resolve()
            .then(() => d.abort(rec, "startup-timeout"))
            .catch(() => undefined);
      },
    });
  }

  function beginStart(entry, rec, opts, waits) {
    const token = makeToken();
    entry.token = token;
    setState(entry, "warming");
    entry.starting = (async () => {
      try {
        await Promise.all(waits);
        if (token.cancelled) throw coded("CANCELLED", "stopped before it started");
        const launched = launch(entry, rec, opts, token);
        // The handle is booked the moment the start returns, so the kill switch always finds it.
        const booked = launched.then((handle) => {
          if (token.cancelled) {
            void stopHandle(entry, handle, "stale");
            return null;
          }
          entry.handle = handle === undefined ? true : handle;
          return entry.handle;
        });
        booked.catch(() => undefined);
        await Promise.race([booked, token.whenCancelled]);
        if (token.cancelled) throw coded("CANCELLED", "stopped while it started");
        entry.startedAt = now();
        entry.token = null;
        setState(entry, entry.refs > 0 ? "ready" : "idle");
        if (entry.state === "idle") entry.idleSince = now();
        entry.lastUsedAt = now();
        return entry;
      } catch (error) {
        const cancelled =
          token.cancelled || error?.code === "CANCELLED" || error?.code === "QUEUE_FULL";
        if (entry.token === token) entry.token = null;
        if (entry.handle && !token.cancelled) {
          const h = entry.handle;
          entry.handle = null;
          void stopHandle(entry, h, "failed-start");
        }
        if (entry.state === "warming") {
          if (cancelled) setState(entry, entry.failures >= backoff.maxTries ? "failed" : "cold");
          else recordFailure(entry, error);
        }
        throw error;
      } finally {
        entry.starting = null;
      }
    })();
    entry.starting.catch(() => undefined);
    return entry.starting;
  }

  function makeLease(entry) {
    const lease = {
      id: entry.id,
      kind: entry.kind,
      session: (sessionSeq += 1),
      gen: entry.gen,
      released: false,
      release: () => release(lease),
    };
    return lease;
  }

  /**
   * Start `id` if it is not live and hand out a lease. Several callers share one start. Rejects with a coded error:
   * NOT_FOUND, DISABLED, NOT_RUNNABLE, NO_DRIVER, BACKOFF (retryInMs), FAILED, CAP_REACHED, DEFERRED, QUEUE_FULL, CANCELLED.
   */
  async function ensure(id, { reason = "use", priority = "app", signal = null } = {}) {
    const prio = PRIORITIES.includes(priority) ? priority : "app";
    const rec = registry.get(id);
    if (!rec) throw coded("NOT_FOUND", `no capability named ${String(id)}`);
    if (rec.enabled === false) throw coded("DISABLED", `${rec.id} is turned off`);
    if (rec.runnable === false) throw coded("NOT_RUNNABLE", `${rec.id} cannot run on this PC`);
    if (signal?.aborted) throw coded("CANCELLED", "cancelled before it started");
    const driver = drivers[rec.kind];
    if (!driver || typeof driver.start !== "function")
      throw coded("NO_DRIVER", `nothing starts ${rec.kind} items`);
    const entry = entryFor(rec);
    if (entry.stopping) await entry.stopping.catch(() => undefined);

    if (entry.state === "failed" && entry.failures >= backoff.maxTries) {
      throw coded(
        "FAILED",
        `${rec.id} failed ${entry.failures} times: ${entry.lastError || "no reason"}`,
        { retryable: false },
      );
    }
    let starting = entry.starting;
    if (entry.state === "cold") {
      const wait = entry.nextRetryAt - now();
      if (wait > 0)
        throw coded(
          "BACKOFF",
          `${rec.id} failed just now, try again in ${Math.ceil(wait / 1000)} s`,
          { retryInMs: wait },
        );
      if (
        (prio === "background" || prio === "prefetch") &&
        (levelNow() !== "ok" || (typeof defer === "function" && defer(prio, rec)))
      ) {
        throw coded("DEFERRED", `${rec.id} waits: the PC is busy`);
      }
      const waits = reserveRoom(rec);
      starting = beginStart(entry, rec, { reason, priority: prio }, waits);
    }

    entry.refs += 1;
    entry.lastUsedAt = now();
    if (entry.state === "idle") {
      setState(entry, "ready");
      entry.idleSince = 0;
    }
    const gen = entry.gen;
    const lease = makeLease(entry);
    if (!starting) return lease;
    try {
      const waits = [starting];
      if (signal) {
        waits.push(
          new Promise((_, reject) => {
            const fire = () => reject(coded("CANCELLED", "cancelled while it started"));
            if (signal.aborted) fire();
            else signal.addEventListener("abort", fire, { once: true });
          }),
        );
      }
      await Promise.race(waits);
      if (entry.gen !== gen) throw coded("CANCELLED", "stopped while it started");
      lease.gen = entry.gen;
      return lease;
    } catch (error) {
      if (entry.gen === gen && entry.refs > 0) {
        entry.refs -= 1;
        if (entry.refs === 0 && entry.state === "ready") {
          setState(entry, "idle");
          entry.idleSince = now();
        }
      }
      lease.released = true;
      throw error;
    }
  }

  function release(lease) {
    if (!lease || lease.released) return;
    lease.released = true;
    const entry = entries.get(lease.id);
    if (!entry || entry.gen !== lease.gen || entry.refs <= 0) return;
    entry.refs -= 1;
    entry.lastUsedAt = now();
    if (entry.refs === 0 && entry.state === "ready") {
      setState(entry, "idle");
      entry.idleSince = now();
      // An idle time of 0 (a background model, memory short) stops it now, not at the next tick.
      if (ttlOf(entry, levelNow()) === 0) void stopEntry(entry, "idle-zero");
    }
  }

  /** Any use of a live item resets its idle time. */
  function touch(id) {
    const entry = entries.get(id);
    if (!entry) return false;
    entry.lastUsedAt = now();
    if (entry.state === "idle") entry.idleSince = now();
    return true;
  }

  /** The item went away by itself (its process exited): its leases are void, the failure counts, the next try waits. */
  function reportExit(id, why) {
    const entry = entries.get(id);
    if (!entry || !entry.handle || entry.state === "stopping") return false;
    entry.handle = null;
    entry.gen += 1;
    entry.refs = 0;
    entry.idleSince = 0;
    recordFailure(entry, why || "exited", { crashed: true });
    return true;
  }

  /** The owner's Retry: clears a failed item so the next `ensure` starts it. */
  function retry(id) {
    const entry = entries.get(id);
    if (!entry) return false;
    entry.failures = 0;
    entry.nextRetryAt = 0;
    entry.lastError = null;
    if (entry.state === "failed") setState(entry, "cold");
    return true;
  }

  /** A runtime pin (a voice session is live): the item is never idle-stopped or evicted while pinned. */
  function pin(id, on = true) {
    const entry = entries.get(id);
    if (!entry) return false;
    entry.runtimePin = Boolean(on);
    if (!on && entry.state === "idle") entry.idleSince = now();
    return true;
  }

  /** An item left the registry or was turned off: stop it now. */
  function forget(id, why = "removed") {
    const entry = entries.get(id);
    if (!entry) return Promise.resolve();
    if (entry.token) entry.token.cancel(why);
    const done = stopEntry(entry, why);
    entries.delete(id);
    return done;
  }

  /**
   * Idle sweep, from the governor tick. Stops every idle item past its time (all of them at once under memory pressure,
   * except pinned ones), and an item whose record is gone or turned off. Returns the ids it stopped. With nothing live it
   * returns at once.
   */
  async function sweep(at = now(), level = levelNow()) {
    const stopped = [];
    const jobs = [];
    for (const entry of entries.values()) {
      if (entry.state === "cold" && !entry.failures && !entry.stopping) entries.delete(entry.id);
    }
    if (![...entries.values()].some((e) => e.state === "idle" || e.state === "ready"))
      return stopped;
    for (const entry of [...entries.values()]) {
      if (entry.state !== "idle" && entry.state !== "ready") continue;
      const rec = registry.get(entry.id);
      if (!rec || rec.enabled === false) {
        stopped.push(entry.id);
        jobs.push(stopEntry(entry, rec ? "disabled" : "removed"));
        continue;
      }
      entry.rec = rec;
      if (entry.state !== "idle" || entry.refs > 0) continue;
      const ttl = ttlOf(entry, level);
      if (ttl === Infinity) continue;
      if (at - entry.idleSince >= ttl) {
        stopped.push(entry.id);
        jobs.push(stopEntry(entry, level === "ok" ? "idle" : `pressure-${level}`));
      }
    }
    await Promise.all(jobs);
    return stopped;
  }

  /** The kill switch and app quit: every start is cancelled, every handle stopped, every lease voided, pending callers rejected. */
  async function stopAll(why = "stop-everything") {
    const jobs = [];
    for (const entry of [...entries.values()]) {
      if (entry.token) entry.token.cancel(why);
      entry.gen += 1;
      entry.refs = 0;
      if (entry.handle) {
        jobs.push(stopEntry(entry, why));
      } else if (entry.stopping) {
        jobs.push(entry.stopping);
      } else if (entry.state === "warming") {
        setState(entry, "cold");
      }
      entry.nextRetryAt = 0;
    }
    note("stop-all", why);
    await Promise.all(jobs);
    return jobs.length;
  }

  function status() {
    const byKind = {};
    const groups = {};
    const live = [];
    const level = levelNow();
    for (const entry of entries.values()) {
      const row = (byKind[entry.kind] ||= {
        warming: 0,
        ready: 0,
        idle: 0,
        stopping: 0,
        failed: 0,
        total: 0,
      });
      if (row[entry.state] !== undefined) row[entry.state] += 1;
      if (LIVE.has(entry.state) || entry.state === "failed") row.total += 1;
      const group = groupOfRec(entry.rec);
      if (group && LIVE.has(entry.state)) groups[group] = (groups[group] || 0) + 1;
      if (entry.state === "cold" && !entry.failures) continue;
      const ttl = ttlOf(entry, level);
      live.push({
        id: entry.id,
        kind: entry.kind,
        state: entry.state,
        class: classOf(entry),
        refs: entry.refs,
        pinned: isPinned(entry),
        lastUsedAt: entry.lastUsedAt || null,
        idleForMs: entry.state === "idle" ? Math.max(0, now() - entry.idleSince) : null,
        expiresInMs:
          entry.state === "idle" && ttl !== Infinity
            ? Math.max(0, ttl - (now() - entry.idleSince))
            : null,
        failures: entry.failures,
        nextRetryAt: entry.nextRetryAt || null,
        lastError: entry.lastError,
      });
    }
    const t = tierNow();
    const caps = {};
    for (const group of new Set(
      Object.values(cfg.kinds || {})
        .map((k) => k.group)
        .filter(Boolean),
    )) {
      caps[group] = { live: groups[group] || 0, cap: capFor(group, t, cfg) };
    }
    return { ok: true, at: now(), tier: t, level, byKind, caps, live };
  }

  return {
    ensure,
    release,
    touch,
    reportExit,
    retry,
    pin,
    forget,
    sweep,
    stopAll,
    status,
    ttlClassOf: (rec) => ttlClassOf(rec, cfg),
    keepAliveFor: (cls, facts) => keepAliveFor(cls, facts, cfg),
  };
}

module.exports = {
  createCapabilityHost,
  loadTtlTable,
  validateTable,
  ttlClassOf,
  keepAliveFor,
  idleMsFor,
  capFor,
  PRIORITIES,
  STATES,
  GOVERNOR_PRIORITY,
  DEFAULT_BACKOFF,
};
