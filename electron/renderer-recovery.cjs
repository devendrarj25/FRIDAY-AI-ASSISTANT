/**
 * Recovery of a page that stopped answering.
 *
 * `webContents.reload()` cannot stop a renderer whose main thread is stuck in a loop: the load never finishes and
 * `isLoading()` stays true, so every later watchdog tick used to log "still loading" and the window stayed frozen
 * until the loop ended on its own. This keeps one small record of the reload it asked for. When the next request
 * arrives and that reload has still not finished loading after `forceAfterMs`, the renderer process is ended with
 * `forcefullyCrashRenderer()`, and the ordinary render-process-gone path (the interface recovery, a retry in about
 * 1.5 s) brings the page back. A reload that is merely slow is left alone inside that window.
 */
"use strict";

const FORCE_AFTER_MS = 10_000;

function createRendererRecovery({
  now = Date.now,
  forceAfterMs = FORCE_AFTER_MS,
  log = () => {},
} = {}) {
  let reloadAt = 0;
  let loadedAt = 0;

  const alive = (contents) => Boolean(contents) && !contents.isDestroyed();

  /** The page finished loading: the last reload (if any) worked. */
  function noteLoaded() {
    loadedAt = now();
  }

  /** The renderer process went away on its own; the interface recovery owns the next load. */
  function noteGone() {
    reloadAt = 0;
  }

  /**
   * One recovery request. `reloadFresh` is the caller's reload (a fresh load when no interface is shown, a plain
   * reload otherwise). Returns "reload", "wait", "force-crash" or "none".
   */
  function request(contents, reloadFresh) {
    if (!alive(contents)) return "none";
    const t = now();
    const reloadPending = reloadAt > 0 && loadedAt < reloadAt;
    if (reloadPending) {
      if (t - reloadAt >= forceAfterMs) {
        reloadAt = 0;
        try {
          log("renderer did not finish the reload: ending the renderer process");
          if (typeof contents.forcefullyCrashRenderer === "function") {
            contents.forcefullyCrashRenderer();
            return "force-crash";
          }
        } catch (error) {
          log(`forcefullyCrashRenderer failed: ${error && error.message ? error.message : error}`);
        }
        return "none";
      }
      log("reload skipped: the interface is still loading");
      return "wait";
    }
    if (contents.isLoading()) {
      // A first load that is still going on, not a reload we started: leave it, but a load that never ends is
      // handled by the next request through the same record.
      reloadAt = t;
      log("reload skipped: the interface is still loading");
      return "wait";
    }
    reloadAt = t;
    reloadFresh();
    return "reload";
  }

  return { request, noteLoaded, noteGone };
}

module.exports = { createRendererRecovery, FORCE_AFTER_MS };
