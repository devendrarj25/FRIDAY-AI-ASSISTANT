/**
 * Whether the window is on screen, and whether the PC is awake and unlocked, as one event the page can follow.
 *
 * The main process owns the truth: window events (show, hide, minimize, restore) and power events (suspend, resume,
 * lock, unlock). It sends `app:visibility` `{ state, window, suspended, locked, active, seq, at }` on every change and
 * answers `app:visibility` with the same shape. `state` is what just happened: `visible`, `hidden`, `minimized`,
 * `occluded`, `suspended`, `resumed`, `locked` or `unlocked`. `active` is the one flag the page needs: true while the
 * window is shown and the PC is awake and unlocked. The page pauses only what is for the eye (animations, canvases, UI
 * pollers) while `active` is false and resumes at the same instant it turns true; voice, agents, the kernel and PC
 * control never listen to this and keep running at full speed.
 *
 * `occluded` is part of the contract for platforms that report it. On Windows Chromium's own occlusion check is off
 * (electron/chromium-switches.cjs) so a covered window counts as visible there, by design: the page keeps its pace.
 *
 * Pure: the sender and the clock are injected, so a test drives it without a window.
 */
"use strict";

const WINDOW_STATES = new Set(["visible", "hidden", "minimized", "occluded"]);

function createAppVisibility({ send = () => {}, now = Date.now, log = () => {} } = {}) {
  let windowState = "hidden";
  let suspended = false;
  let locked = false;
  let seq = 0;
  let lastState = "hidden";
  let lastAt = now();

  const active = () => windowState === "visible" && !suspended && !locked;
  const snapshot = () => ({
    state: lastState,
    window: windowState,
    suspended,
    locked,
    active: active(),
    seq,
    at: lastAt,
  });

  function emit(state) {
    seq += 1;
    lastState = state;
    lastAt = now();
    const payload = snapshot();
    try {
      send("app:visibility", payload);
    } catch (error) {
      log(`visibility event not sent: ${error && error.message ? error.message : error}`);
    }
    return payload;
  }

  /** The window changed: a repeat of the state it is already in sends nothing. */
  function setWindow(next) {
    if (!WINDOW_STATES.has(next) || next === windowState) return null;
    windowState = next;
    return emit(next);
  }

  function setPower(kind) {
    switch (kind) {
      case "suspend":
        suspended = true;
        return emit("suspended");
      case "resume":
        suspended = false;
        return emit("resumed");
      case "lock-screen":
        locked = true;
        return emit("locked");
      case "unlock-screen":
        locked = false;
        return emit("unlocked");
      default:
        return null;
    }
  }

  /** Follow one BrowserWindow: show, hide, minimize and restore (and the page's own first show). */
  function attachWindow(win, { onVisible = () => {} } = {}) {
    const state = () => {
      try {
        if (!win || win.isDestroyed()) return "hidden";
        if (win.isMinimized()) return "minimized";
        return win.isVisible() ? "visible" : "hidden";
      } catch {
        return "hidden";
      }
    };
    const follow = () => {
      const changed = setWindow(state());
      if (changed && changed.window === "visible") onVisible();
    };
    for (const event of ["show", "hide", "minimize", "restore"]) win.on(event, follow);
    follow();
  }

  /** Follow powerMonitor: suspend, resume, lock-screen, unlock-screen. */
  function attachPower(power) {
    if (!power || typeof power.on !== "function") return;
    for (const event of ["suspend", "resume", "lock-screen", "unlock-screen"]) {
      power.on(event, () => setPower(event));
    }
  }

  return { setWindow, setPower, attachWindow, attachPower, get: snapshot, isActive: active };
}

/** How long a burst of window events (focus, blur, show, restore, minimize) is gathered into one call. */
const WINDOW_SETTLE_MS = 150;

/**
 * One trailing call for a burst. A click on the taskbar button fires focus, show and restore (and blur on the way out)
 * within a few milliseconds, and each used to read the process list, set priorities and push the window state to the
 * page. `call()` arms one timer for `ms` the first time and ignores the rest of the burst; `run` then reads the state
 * as it is at that moment. `flush()` runs it now (a quit), `cancel()` drops it. Pure: the timers are injected.
 */
function createTrailingCall(
  run,
  { ms = WINDOW_SETTLE_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {},
) {
  let timer = null;
  const fire = () => {
    timer = null;
    run();
  };
  return {
    call() {
      if (timer) return false;
      timer = setTimer(fire, ms);
      if (timer && typeof timer.unref === "function") timer.unref();
      return true;
    },
    flush() {
      if (!timer) return false;
      clearTimer(timer);
      fire();
      return true;
    },
    cancel() {
      if (timer) clearTimer(timer);
      timer = null;
    },
    pending: () => timer !== null,
  };
}

/**
 * True when at least a quarter of the window (and 100 by 60 pixels) lies inside some display's work area. A display that
 * was unplugged or a changed resolution can leave the window where nothing is drawn: the caller then centres it.
 */
function boundsVisibleOn(displays, bounds) {
  if (!bounds || !Array.isArray(displays) || !displays.length) return true;
  const area = Math.max(1, bounds.width * bounds.height);
  return displays.some((display) => {
    const work = display && display.workArea;
    if (!work) return false;
    const w = Math.min(bounds.x + bounds.width, work.x + work.width) - Math.max(bounds.x, work.x);
    const h = Math.min(bounds.y + bounds.height, work.y + work.height) - Math.max(bounds.y, work.y);
    return w >= 100 && h >= 60 && (w * h) / area >= 0.25;
  });
}

module.exports = {
  createAppVisibility,
  createTrailingCall,
  boundsVisibleOn,
  WINDOW_STATES,
  WINDOW_SETTLE_MS,
};
