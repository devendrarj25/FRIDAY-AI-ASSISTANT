/**
 * When the page may be throttled: only while its window is out of sight AND the renderer has said that nothing needs it
 * awake (no Auto-mode microphone session). The page stays at full speed in every other case, so wake word, hands-free
 * and speech never slow down; an idle window in the tray stops costing CPU on a PC that cannot spare it.
 *
 * Until the page has reported its voice state, it is treated as needing to stay awake (the safe default). The decision
 * is applied at runtime through `webContents.setBackgroundThrottling`, so no restart is needed and a restore, a show or
 * a new voice session lifts it at the same instant. Pure: `apply` is injected.
 */
"use strict";

function createBackgroundThrottle({ apply = () => {}, log = () => {} } = {}) {
  let shown = true;
  /** null = the page has not reported yet. */
  let keepAwake = null;
  let throttled = false;

  function decide() {
    return !shown && keepAwake === false;
  }

  function evaluate() {
    const next = decide();
    if (next === throttled) return throttled;
    throttled = next;
    try {
      apply(next);
    } catch (error) {
      log(`background throttling not applied: ${error && error.message ? error.message : error}`);
    }
    return throttled;
  }

  return {
    /** The window became visible (true) or hidden, minimised (false). */
    setShown(value) {
      shown = value === true;
      return evaluate();
    },
    /** The page says whether a voice session needs it awake (Auto mode and not paused). */
    setKeepAwake(value) {
      keepAwake = value === true;
      return evaluate();
    },
    isThrottled: () => throttled,
  };
}

/** The renderer's voice state decides: Auto mode with listening not paused keeps the page awake. */
const voiceNeedsAwake = (state) => state?.mode === "auto" && state?.paused !== true;

module.exports = { createBackgroundThrottle, voiceNeedsAwake };
