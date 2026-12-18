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
  const listeners = new Set();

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
    for (const listener of listeners) {
      try {
        listener(payload);
      } catch (error) {
        log(`visibility listener failed: ${error && error.message ? error.message : error}`);
      }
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

  /** The main process follows the same event the page does (`fn(payload)` on every change); returns the way to stop. */
  function onChange(fn) {
    if (typeof fn !== "function") return () => undefined;
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }

  return {
    setWindow,
    setPower,
    attachWindow,
    attachPower,
    onChange,
    get: snapshot,
    isActive: active,
  };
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

/** The window's preferred minimum size, and the floor under which the layout is not proven (960 by 600 until scanned). */
const PREFERRED_MIN_SIZE = Object.freeze({ width: 1080, height: 680 });
const MIN_SIZE_FLOOR = Object.freeze({ width: 960, height: 600 });

const finite = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);

/**
 * The smallest size the window may be dragged to on this display: the preferred 1080 by 680 where it fits, the work area
 * where it is smaller, and never under the floor (a smaller window than the layout was checked at would break it). A work
 * area smaller than the floor still gets the floor: the window then overhangs by the few pixels the taskbar and the
 * scale leave, which beats a layout that cannot draw. A missing work area is the preferred size.
 */
function minimumSizeFor(workArea) {
  const w = finite(workArea && workArea.width);
  const h = finite(workArea && workArea.height);
  return {
    width:
      w > 0
        ? Math.max(MIN_SIZE_FLOOR.width, Math.min(PREFERRED_MIN_SIZE.width, w))
        : PREFERRED_MIN_SIZE.width,
    height:
      h > 0
        ? Math.max(MIN_SIZE_FLOOR.height, Math.min(PREFERRED_MIN_SIZE.height, h))
        : PREFERRED_MIN_SIZE.height,
  };
}

/**
 * Saved window bounds fitted to the display that holds them: at least the minimum for that display, at most the work
 * area, and moved so the whole window lies inside it. Pure; `bounds` is `{ x, y, width, height }`, `workArea` the
 * display's work area.
 */
function fitBoundsToWorkArea(bounds, workArea) {
  const min = minimumSizeFor(workArea);
  const area = {
    x: finite(workArea && workArea.x),
    y: finite(workArea && workArea.y),
    width: finite(workArea && workArea.width),
    height: finite(workArea && workArea.height),
  };
  const width = Math.min(
    Math.max(finite(bounds && bounds.width), min.width),
    area.width || Infinity,
  );
  const height = Math.min(
    Math.max(finite(bounds && bounds.height), min.height),
    area.height || Infinity,
  );
  const clamp = (value, low, size, span) =>
    span ? Math.min(Math.max(value, low), low + span - size) : value;
  return {
    x: clamp(finite(bounds && bounds.x), area.x, width, area.width),
    y: clamp(finite(bounds && bounds.y), area.y, height, area.height),
    width,
    height,
  };
}

const ZOOM_MIN = 0.8;
const ZOOM_MAX = 1.5;
/** The zoom steps a key press moves between (a ladder, so in and out always meet again at 1). */
const ZOOM_STEPS = Object.freeze([0.8, 0.9, 1, 1.1, 1.25, 1.5]);

/** A zoom factor held to 0.8 to 1.5. Anything that is not a number is 1 (no zoom). */
function clampZoomFactor(factor) {
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0) return 1;
  return Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, f)) * 100) / 100;
}

/** The next zoom factor for "in", "out" or "reset" from the current one, always inside the clamp. */
function nextZoomFactor(current, action) {
  if (action === "reset") return 1;
  const now = clampZoomFactor(current);
  if (action === "in") return ZOOM_STEPS.find((step) => step > now + 1e-6) ?? ZOOM_MAX;
  if (action === "out")
    return [...ZOOM_STEPS].reverse().find((step) => step < now - 1e-6) ?? ZOOM_MIN;
  return now;
}

/**
 * What the window does with a key press once the default menu is gone. Reload, the developer tools and view-source are
 * swallowed (a reload would drop the live session, and the tools open only from the owner's own control); the zoom keys
 * move between the clamped steps. Copy, paste, cut, undo, redo, select all, Ctrl+Space (push to talk) and Alt+F4 are never
 * touched. `input` is Electron's `before-input-event` input. Returns `{ action: "none" | "swallow" | "zoom-in" |
 * "zoom-out" | "zoom-reset", key }`. Pure.
 */
function shortcutAction(input) {
  const none = { action: "none", key: "" };
  if (!input || input.type !== "keyDown") return none;
  const key = String(input.key || "").toLowerCase();
  const mod = input.control === true || input.meta === true;
  const shift = input.shift === true;
  if (!mod && !input.alt) return key === "f5" || key === "f12" ? { action: "swallow", key } : none;
  if (input.alt) return none;
  if (key === "r" || key === "f5") return { action: "swallow", key };
  if (key === "u") return { action: "swallow", key };
  if (shift && ["i", "j", "c"].includes(key)) return { action: "swallow", key };
  if (key === "=" || key === "+" || key === "add") return { action: "zoom-in", key };
  if (key === "-" || key === "_" || key === "subtract") return { action: "zoom-out", key };
  if (key === "0" || key === "numpad0") return { action: "zoom-reset", key };
  return none;
}

module.exports = {
  createAppVisibility,
  createTrailingCall,
  boundsVisibleOn,
  PREFERRED_MIN_SIZE,
  MIN_SIZE_FLOOR,
  ZOOM_MIN,
  ZOOM_MAX,
  ZOOM_STEPS,
  minimumSizeFor,
  fitBoundsToWorkArea,
  clampZoomFactor,
  nextZoomFactor,
  shortcutAction,
  WINDOW_STATES,
  WINDOW_SETTLE_MS,
};
