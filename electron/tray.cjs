/**
 * FRIDAY · system tray
 *
 * FRIDAY keeps running after the window is closed, so there must be one honest,
 * always-visible sign that she is still alive — and one obvious way to fully
 * quit. This module owns that surface and nothing else:
 *
 *   Open FRIDAY    → show + focus the existing window (never a second one)
 *   Pause listening→ really stops the microphone (renderer side), not a badge
 *   Quit FRIDAY    → the only in-app way (besides Settings) to end the process
 *
 * The tooltip always reports the REAL state it was given (listening / paused /
 * manual mode); it is never optimistic.
 */
const lazy = require("./lazy-electron.cjs");
const fridayVersion = require("./friday-version.cjs");

let Menu = null;

let tray = null;
let hooks = {};
let state = { mode: "manual", listening: false, paused: false };
let toldUserAboutBackground = false;
// What the tray last showed: the tooltip and the menu are rebuilt (each one a call into the shell) only when they differ.
let shownTooltip = "";
let shownMenuKey = "";

function tooltip() {
  if (state.paused) return "FRIDAY — running in background · microphone paused";
  if (state.listening) return "FRIDAY — listening for the wake word";
  if (state.mode === "auto") return "FRIDAY — auto mode · microphone starting";
  return "FRIDAY — running in background · manual mode";
}

function buildMenu() {
  return Menu.buildFromTemplate([
    { label: "Open FRIDAY", click: () => hooks.onOpen?.() },
    { type: "separator" },
    {
      label: "Pause listening",
      type: "checkbox",
      checked: state.paused,
      click: (item) => hooks.onPauseToggle?.(item.checked),
    },
    { type: "separator" },
    { label: `Version ${fridayVersion.displayVersion()}`, enabled: false },
    { label: "Quit FRIDAY", click: () => hooks.onQuit?.() },
  ]);
}

/** The menu depends on the pause switch only (the version is fixed for the run): its key says when it must be rebuilt. */
const menuKey = () => (state.paused ? "paused" : "listening");

function refresh() {
  if (!tray || tray.isDestroyed?.()) return false;
  let changed = false;
  const text = tooltip();
  if (text !== shownTooltip) {
    tray.setToolTip(text);
    shownTooltip = text;
    changed = true;
  }
  const key = menuKey();
  if (key !== shownMenuKey) {
    tray.setContextMenu(buildMenu());
    shownMenuKey = key;
    changed = true;
  }
  return changed;
}

/** Create the tray once. Returns null when the platform has no tray. */
function init({ iconPath, onOpen, onQuit, onPauseToggle, log } = {}) {
  hooks = { onOpen, onQuit, onPauseToggle, log };
  if (tray && !tray.isDestroyed?.()) return tray;
  if (!lazy.appReady()) {
    log?.("tray unavailable: the desktop is not ready");
    return null;
  }
  let Tray;
  let nativeImage;
  try {
    const electron = lazy.electron();
    Tray = electron?.Tray;
    nativeImage = electron?.nativeImage;
    Menu = electron?.Menu || null;
  } catch {
    Tray = null;
  }
  if (!Tray || !nativeImage || !Menu) {
    log?.("tray unavailable: this desktop has no tray");
    return null;
  }
  try {
    const image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    // An empty icon is an invisible tray entry: a window hidden "to the tray" could never be found again. With no
    // real icon there is no tray at all, so isAvailable() is false and closing minimises to the taskbar instead.
    if (image.isEmpty()) {
      log?.("tray unavailable: the icon file is missing or empty");
      return null;
    }
    tray = new Tray(image);
    shownTooltip = "";
    shownMenuKey = "";
    tray.on("click", () => hooks.onOpen?.());
    tray.on("double-click", () => hooks.onOpen?.());
    refresh();
  } catch (error) {
    tray = null;
    log?.(`tray unavailable: ${error?.message || error}`);
  }
  return tray;
}

/** Push the real microphone/mode state the renderer reported. */
function setState(next) {
  state = { ...state, ...next };
  refresh();
  return state;
}

const getState = () => ({ ...state });

/**
 * One honest notice, the first time the window is closed to the tray, so no
 * one is left wondering where FRIDAY went.
 */
function noticeBackground() {
  if (toldUserAboutBackground || !tray || tray.isDestroyed?.()) return false;
  try {
    tray.displayBalloon?.({
      title: "FRIDAY is still running",
      content:
        "FRIDAY stays in the system tray so the wake word keeps working. Right-click the tray icon → Quit FRIDAY to close her completely.",
    });
    // The notice comes back every time the window is hidden until the owner clicks it once.
    tray.once?.("balloon-click", () => {
      toldUserAboutBackground = true;
    });
  } catch {
    /* balloons are Windows-only — the tooltip still explains the state */
  }
  return true;
}

/** True while a tray icon exists. A window hidden "to the tray" with no icon could never be found again. */
function isAvailable() {
  return Boolean(tray && !(tray.isDestroyed && tray.isDestroyed()));
}

function destroy() {
  try {
    tray?.destroy();
  } catch {
    /* already gone */
  }
  tray = null;
  shownTooltip = "";
  shownMenuKey = "";
}

module.exports = { init, setState, getState, noticeBackground, destroy, refresh, isAvailable };
