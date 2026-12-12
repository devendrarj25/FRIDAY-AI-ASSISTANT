"use strict";

/**
 * Joins the words of one reply that arrive within a few milliseconds into a single message to the window, so a fast
 * model does not send one IPC message per kernel frame. Order is kept: anything else on a chat channel (a tool step,
 * the end of the turn, a replaced text) flushes the held words first. Holds text only, at most one frame's worth.
 */

const DEFAULT_MS = 16;

function createDeltaMerger(
  emit,
  ms = DEFAULT_MS,
  timers = { set: setTimeout, clear: clearTimeout },
) {
  let held = null;
  let timer = null;

  function flush() {
    if (timer !== null) {
      timers.clear(timer);
      timer = null;
    }
    if (!held) return;
    const out = held;
    held = null;
    emit(out);
  }

  return {
    push(delta) {
      if (held && held.requestId === delta.requestId && held.modelId === delta.modelId) {
        held = { ...held, text: held.text + delta.text };
      } else {
        flush();
        held = { ...delta };
      }
      if (timer === null) timer = timers.set(flush, ms);
    },
    flush,
    pending: () => (held ? held.text.length : 0),
  };
}

module.exports = { createDeltaMerger, DEFAULT_MS };
