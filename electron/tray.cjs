/**
 * FRIDAY · system tray
 *
 * FRIDAY keeps running after the window is closed, so there must be one honest,
 * always-visible sign that she is still alive — and one obvious way to fully
 * quit. This module owns that surface and nothing else:
 *
 *   Open FRIDAY         → show + focus the existing window (never a second one)
 *   Pause listening     → really stops the microphone (renderer side), not a badge. The kill switch: one click.
 *   Mute voice          → the same Mute as the Auto bar (her voice and the microphone)
 *   Stop speaking       → silences the reply being said and keeps listening (enabled only while she speaks)
 *   Open voice settings → Settings, Voice
 *   Quit FRIDAY         → the only in-app way (besides Settings) to end the process
 *
 * The tooltip is the one status line the renderer computed from the same facts as the Auto bar (listeningStatus), so the
 * tray never says "listening" while muted or "microphone starting" while the ear downloads. It is never optimistic: with
 * no line from the renderer it falls back to the plain state it was given.
 *
 * `trayModel` is pure (state in, tooltip and menu rows out); `tray.cjs` only draws it.
 */
const lazy = require("./lazy-electron.cjs");
const fridayVersion = require("./friday-version.cjs");

let Menu = null;

let tray = null;
let hooks = {};
let state = {
  mode: "manual",
  listening: false,
  paused: false,
  muted: false,
  speaking: false,
  tooltip: "",
};
let toldUserAboutBackground = false;
// What the tray last showed: the tooltip and the menu are rebuilt (each one a call into the shell) only when they differ.
let shownTooltip = "";
let shownMenuKey = "";

/** Windows cuts a tray tooltip at 127 characters. */
const TOOLTIP_MAX = 127;

/** The line the renderer sent, made safe to show: one line of text, no control characters, inside the limit. */
function cleanTooltip(value) {
  if (typeof value !== "string") return "";
  const line = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > TOOLTIP_MAX ? `${line.slice(0, TOOLTIP_MAX - 1)}…` : line;
}

/** The plain-state line, used until the renderer has told the tray its own (and after a change only the tray knows). */
function fallbackTooltip(s) {
  if (s.paused) return "FRIDAY — running in background · microphone paused";
  if (s.mode === "auto" && s.muted) return "FRIDAY — voice muted";
  if (s.listening) return "FRIDAY — listening for the wake word";
  if (s.mode === "auto") return "FRIDAY — auto mode · getting ready";
  return "FRIDAY — running in background · manual mode";
}

/**
 * What the tray shows for a state: the tooltip and the menu rows, in order. Pure, so a test reads it with no desktop.
 * `version` is the fixed display version of the run. Stop speaking exists only in Auto (Chat and Manual never speak).
 */
function trayModel(s, version = "") {
  const tooltipText = cleanTooltip(s.tooltip) || fallbackTooltip(s);
  const auto = s.mode === "auto";
  const items = [
    { id: "open", label: "Open FRIDAY", type: "normal", enabled: true },
    { type: "separator" },
    {
      id: "pause",
      label: "Pause listening",
      type: "checkbox",
      checked: Boolean(s.paused),
      enabled: true,
    },
    { id: "mute", label: "Mute voice", type: "checkbox", checked: Boolean(s.muted), enabled: true },
    {
      id: "stop-speaking",
      label: "Stop speaking",
      type: "normal",
      enabled: auto && Boolean(s.speaking),
    },
    { type: "separator" },
    { id: "voice-settings", label: "Open voice settings", type: "normal", enabled: true },
    { type: "separator" },
    { id: "version", label: `Version ${version}`, type: "normal", enabled: false },
    { id: "quit", label: "Quit FRIDAY", type: "normal", enabled: true },
  ];
  // The menu is rebuilt only when this changes (each rebuild is a call into the shell).
  const key = [s.paused ? 1 : 0, s.muted ? 1 : 0, auto && s.speaking ? 1 : 0].join("");
  return { tooltip: tooltipText, items, key };
}

function buildMenu() {
  const model = trayModel(state, fridayVersion.displayVersion());
  const rebuild = () => {
    // A checkbox flips on click; the true state comes back from the renderer, so draw it again either way.
    shownMenuKey = "";
    refresh();
  };
  const click = {
    open: () => hooks.onOpen?.(),
    pause: (item) => hooks.onPauseToggle?.(item.checked),
    mute: (item) => {
      hooks.onMuteToggle?.(item.checked);
      rebuild();
    },
    "stop-speaking": () => hooks.onStopSpeaking?.(),
    "voice-settings": () => hooks.onOpenVoiceSettings?.(),
    quit: () => hooks.onQuit?.(),
  };
  return Menu.buildFromTemplate(
    model.items.map((row) => {
      if (row.type === "separator") return { type: "separator" };
      const { id, ...rest } = row;
      return click[id] ? { ...rest, click: click[id] } : rest;
    }),
  );
}

function refresh() {
  if (!tray || tray.isDestroyed?.()) return false;
  let changed = false;
  const model = trayModel(state, "");
  const text = model.tooltip;
  if (text !== shownTooltip) {
    tray.setToolTip(text);
    shownTooltip = text;
    changed = true;
  }
  const key = model.key;
  if (key !== shownMenuKey) {
    tray.setContextMenu(buildMenu());
    shownMenuKey = key;
    changed = true;
  }
  return changed;
}

/** Create the tray once. Returns null when the platform has no tray. */
function init({
  iconPath,
  onOpen,
  onQuit,
  onPauseToggle,
  onMuteToggle,
  onStopSpeaking,
  onOpenVoiceSettings,
  log,
} = {}) {
  hooks = { onOpen, onQuit, onPauseToggle, onMuteToggle, onStopSpeaking, onOpenVoiceSettings, log };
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

/** Push the real microphone/mode state the renderer reported. Only the known fields are kept, each of the right kind. */
function setState(next) {
  const patch = next || {};
  const clean = {};
  if (patch.mode !== undefined) clean.mode = patch.mode === "auto" ? "auto" : "manual";
  for (const key of ["listening", "paused", "muted", "speaking"]) {
    if (patch[key] !== undefined) clean[key] = patch[key] === true;
  }
  if (patch.tooltip !== undefined) clean.tooltip = cleanTooltip(patch.tooltip);
  state = { ...state, ...clean };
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

module.exports = {
  init,
  setState,
  getState,
  noticeBackground,
  destroy,
  refresh,
  isAvailable,
  trayModel,
  cleanTooltip,
};
