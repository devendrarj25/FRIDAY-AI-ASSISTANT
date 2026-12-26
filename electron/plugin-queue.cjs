/**
 * FRIDAY · events on their way to the plugins.
 *
 * A hundred plugins may hear one event, and one event may come fifty times in a second. So every plugin has its own line:
 * what happens while it works, while the window of an event is open or while the PC is busy waits there, and it gets all
 * of it as one batch when its turn comes. Nothing is dropped to save work. A line that grows past its limit keeps the
 * newest events and says how many it could not keep (`lost`), and `count` is always the true number.
 *
 * One plugin runs one event at a time; the plugins that have a process of their own run at most `width()` side by side,
 * the shipped ones share a process and are only messages. There is no standing timer: one is set only while something
 * waits. Pure: the clock, the timers and the delivery are given.
 */
"use strict";

const MAX_KEPT = 500;
const RETRY_MS = [500, 1000, 2000, 5000];
/** At most this many plugins are started in one go; the window and the voice get the thread in between. */
const AT_ONCE = 16;

function createEventQueue({
  deliver,
  policyOf,
  gate = () => null,
  width = () => 2,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  nextTurn = setImmediate,
}) {
  /** plugin id -> { plugin, running, lines: Map(hook -> { payloads, count, waiters }) } */
  const lines = new Map();
  const hooks = new Map();
  let running = 0;
  let more = false;
  let busyTimer = null;
  let tries = 0;

  const statsOf = () => ({ fired: 0, coalesced: 0, deferred: 0, dropped: 0, filtered: 0, lost: 0 });
  function hookState(hook) {
    let state = hooks.get(hook);
    if (!state) {
      state = { lastAt: null, timer: null, stats: statsOf() };
      hooks.set(hook, state);
    }
    return state;
  }

  const waitingFor = (hook) => {
    let most = 0;
    for (const entry of lines.values())
      most = Math.max(most, entry.lines.get(hook)?.payloads.length || 0);
    return most;
  };

  function put(plugin, hook, payload, waiter) {
    let entry = lines.get(plugin.id);
    if (!entry) {
      entry = { plugin, running: false, lines: new Map() };
      lines.set(plugin.id, entry);
    }
    entry.plugin = plugin;
    let line = entry.lines.get(hook);
    if (!line) {
      line = { payloads: [], count: 0, waiters: [] };
      entry.lines.set(hook, line);
    }
    line.count += 1;
    line.payloads.push(payload);
    if (line.payloads.length > MAX_KEPT) {
      line.payloads.shift();
      hookState(hook).stats.lost += 1;
    }
    if (waiter) line.waiters.push(waiter);
  }

  const reasonNow = () => {
    try {
      const why = gate();
      return why ? String(why === true ? "busy" : why) : null;
    } catch {
      return null;
    }
  };

  /** Is the window of this event open, so that what waits for it goes with the next batch? */
  const held = (hook) => hookState(hook).timer !== null;

  function start(entry, hook) {
    const line = entry.lines.get(hook);
    entry.lines.delete(hook);
    entry.running = true;
    const { plugin } = entry;
    if (!plugin.shared) running += 1;
    const lost = line.count - line.payloads.length;
    hookState(hook).stats.fired += 1;
    let work;
    try {
      work = Promise.resolve(
        deliver(plugin, hook, { payloads: line.payloads, count: line.count, lost }),
      );
    } catch (error) {
      work = Promise.reject(error);
    }
    void work
      .catch((error) => ({ ok: false, id: plugin.id, error: String(error?.message || error) }))
      .then((row) => {
        entry.running = false;
        if (!plugin.shared) running -= 1;
        // It could not start now (every worker busy, a pause after a crash): what it was to get waits, nothing is lost.
        if (row?.retry && lines.get(plugin.id) === entry && !entry.forgotten) {
          const late = entry.lines.get(hook) || { payloads: [], count: 0, waiters: [] };
          entry.lines.set(hook, {
            payloads: [...line.payloads, ...late.payloads].slice(-MAX_KEPT),
            count: line.count + late.count,
            waiters: late.waiters,
          });
          hookState(hook).stats.deferred += 1;
          for (const waiter of line.waiters) waiter(row);
          entry.tries = (entry.tries || 0) + 1;
          entry.waitUntil = now() + RETRY_MS[Math.min(entry.tries - 1, RETRY_MS.length - 1)];
          later();
          return;
        }
        entry.tries = 0;
        if (!entry.lines.size && lines.get(plugin.id) === entry) lines.delete(plugin.id);
        for (const waiter of line.waiters) waiter(row);
        pump();
      });
  }

  /** Looks again a little later, each time a little less often. */
  function later() {
    if (busyTimer) return;
    busyTimer = setTimer(
      () => {
        busyTimer = null;
        pump();
      },
      RETRY_MS[Math.min(tries, RETRY_MS.length - 1)],
    );
    busyTimer?.unref?.();
    tries += 1;
  }

  const goOn = () => {
    more = false;
    pump();
  };

  /** Starts everything that may start now. */
  function pump() {
    if (![...lines.values()].some((entry) => !entry.running && entry.lines.size)) {
      tries = 0;
      return;
    }
    const why = reasonNow();
    if (why === "halted") {
      clear();
      return;
    }
    if (why) return later();
    tries = 0;
    const room = Math.max(1, Number(width()) || 1);
    let started = 0;
    for (const entry of [...lines.values()]) {
      if (entry.running) continue;
      if (entry.waitUntil > now()) {
        later();
        continue;
      }
      if (!entry.plugin.shared && running >= room) continue;
      const hook = [...entry.lines.keys()].find((name) => !held(name));
      if (!hook) continue;
      if (started >= AT_ONCE) {
        if (!more) nextTurn(goOn);
        more = true;
        return;
      }
      start(entry, hook);
      started += 1;
    }
  }

  /** Opens the window of an event: what comes inside it goes out together when it closes. */
  function openWindow(hook, ms) {
    const state = hookState(hook);
    if (state.timer) return;
    state.timer = setTimer(
      () => {
        state.timer = null;
        state.lastAt = now();
        pump();
      },
      Math.max(1, ms),
    );
    state.timer?.unref?.();
  }

  /**
   * One event for these plugins. Answers when the plugins that could start at once are done:
   * `{ fired: [row], deferred?, coalesced?, dropped? }`; an event that waits answers at once and is delivered later.
   */
  async function push(hook, payload, plugins) {
    const state = hookState(hook);
    const policy = policyOf(hook);
    if (!plugins.length) return { fired: [] };
    const why = reasonNow();
    if (why === "halted") return { fired: [], deferred: why };
    const at = now();
    const since = state.lastAt === null ? Infinity : at - state.lastAt;
    if (policy.minGapMs > 0 && since < policy.minGapMs) {
      state.stats.dropped += 1;
      return { fired: [], dropped: true };
    }
    if (why) {
      for (const plugin of plugins) put(plugin, hook, payload);
      state.stats.deferred += 1;
      pump();
      return { fired: [], deferred: why };
    }
    if (state.timer || (policy.coalesceMs > 0 && since < policy.coalesceMs)) {
      for (const plugin of plugins) put(plugin, hook, payload);
      state.stats.coalesced += 1;
      openWindow(hook, policy.coalesceMs - since);
      return { fired: [], coalesced: true };
    }
    state.lastAt = at;
    const answers = plugins.map(
      (plugin) => new Promise((resolve) => put(plugin, hook, payload, resolve)),
    );
    pump();
    return { fired: await Promise.all(answers) };
  }

  /** One event for one plugin (a time it set), beside the windows of the others. */
  function pushOne(hook, payload, plugin) {
    if (reasonNow() === "halted")
      return Promise.resolve({ ok: false, id: plugin.id, halted: true });
    return new Promise((resolve) => {
      put(plugin, hook, payload, resolve);
      pump();
    });
  }

  /** Stop everything and quit: nothing that waits is delivered any more. */
  function clear() {
    for (const state of hooks.values()) {
      if (state.timer) clearTimer(state.timer);
      state.timer = null;
    }
    if (busyTimer) clearTimer(busyTimer);
    busyTimer = null;
    tries = 0;
    for (const [id, entry] of [...lines]) {
      const dropped = [...entry.lines.values()].flatMap((line) => line.waiters);
      entry.lines.clear();
      if (!entry.running) lines.delete(id);
      for (const waiter of dropped)
        waiter({ ok: false, id, halted: true, error: "Stopped before it ran." });
    }
  }

  function forget(id) {
    const entry = lines.get(id);
    if (!entry) return;
    const waiters = [...entry.lines.values()].flatMap((line) => line.waiters);
    entry.lines.clear();
    entry.forgotten = true;
    lines.delete(id);
    for (const waiter of waiters) waiter({ ok: false, id, error: "The plugin was switched off." });
  }

  const stats = () =>
    Object.fromEntries(
      [...hooks].map(([hook, state]) => [hook, { ...state.stats, pending: waitingFor(hook) }]),
    );
  const noteFiltered = (hook, n) => {
    if (n > 0) hookState(hook).stats.filtered += n;
  };

  return { push, pushOne, clear, forget, stats, noteFiltered, waiting: () => lines.size };
}

module.exports = { createEventQueue, MAX_KEPT };
