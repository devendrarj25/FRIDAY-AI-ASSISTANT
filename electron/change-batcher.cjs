/**
 * Many file-change events become one plugin dispatch per window.
 *
 * Every watcher event used to start the `on-file-change` hook of every subscribing plugin, and each hook is a separate
 * sandboxed process. A burst of changes (a build, a model download, a plugin writing its own output) therefore started
 * hundreds of processes and kept the main thread busy for as long as the burst lasted. Events are now collected and one
 * dispatch carries them all: the last event's fields (what plugins already read) plus `count` and `changes` (up to 50
 * relative paths). At most one dispatch runs per `minGapMs`. Pure: the clock and timers are injected.
 */
"use strict";

function createChangeBatcher({
  dispatch,
  windowMs = 1500,
  minGapMs = 5000,
  maxPaths = 50,
  now = Date.now,
  setTimer = setTimeout,
} = {}) {
  let pending = [];
  let timer = null;
  let lastAt = -Infinity;

  function flush() {
    timer = null;
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    lastAt = now();
    const last = batch[batch.length - 1];
    const changes = [];
    for (const event of batch) {
      if (!changes.includes(event.relative)) changes.push(event.relative);
      if (changes.length >= maxPaths) break;
    }
    try {
      dispatch({ ...last, count: batch.length, changes });
    } catch {
      /* a failing hook never stops the next batch */
    }
  }

  return {
    push(event) {
      pending.push(event);
      if (timer) return;
      const wait = Math.max(windowMs, minGapMs - (now() - lastAt));
      timer = setTimer(flush, wait);
      if (timer && timer.unref) timer.unref();
    },
    flush,
    size: () => pending.length,
  };
}

module.exports = { createChangeBatcher };
