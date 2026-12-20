// FRIDAY · tools/applications/window-layout · lib/zones
//
// Pure helpers for Window Layout: the snap-zone math inside a monitor's work area, moving a rectangle to another
// monitor, picking the window a request names, and the saved-layouts store (<workspace>/config/window-layouts.json,
// written atomically). No OS access, so the tests run them on any machine.
const fs = require("node:fs");
const path = require("node:path");

const ZONES = Object.freeze([
  "left",
  "right",
  "top",
  "bottom",
  "top_left",
  "top_right",
  "bottom_left",
  "bottom_right",
  "center",
  "maximize",
]);

/** Work area {x, y, width, height} from the script's monitor row (physical pixels). */
const workArea = (m) => ({
  x: m.workLeft,
  y: m.workTop,
  width: m.workRight - m.workLeft,
  height: m.workBottom - m.workTop,
});

/** The rectangle of a zone inside a work area (halves and quarters split the remainder evenly). */
function zoneRect(work, zone) {
  const halfW = Math.floor(work.width / 2);
  const halfH = Math.floor(work.height / 2);
  const right = { x: work.x + halfW, width: work.width - halfW };
  const bottom = { y: work.y + halfH, height: work.height - halfH };
  switch (zone) {
    case "left":
      return { x: work.x, y: work.y, width: halfW, height: work.height };
    case "right":
      return { x: right.x, y: work.y, width: right.width, height: work.height };
    case "top":
      return { x: work.x, y: work.y, width: work.width, height: halfH };
    case "bottom":
      return { x: work.x, y: bottom.y, width: work.width, height: bottom.height };
    case "top_left":
      return { x: work.x, y: work.y, width: halfW, height: halfH };
    case "top_right":
      return { x: right.x, y: work.y, width: right.width, height: halfH };
    case "bottom_left":
      return { x: work.x, y: bottom.y, width: halfW, height: bottom.height };
    case "bottom_right":
      return { x: right.x, y: bottom.y, width: right.width, height: bottom.height };
    case "center": {
      const width = Math.round((work.width * 2) / 3);
      const height = Math.round((work.height * 3) / 4);
      return {
        x: work.x + Math.round((work.width - width) / 2),
        y: work.y + Math.round((work.height - height) / 2),
        width,
        height,
      };
    }
    case "maximize":
      return { ...work };
    default:
      return null;
  }
}

/** Keep a window's place and size relative to its work area when it moves to another monitor. */
function relocate(rect, from, to) {
  const sx = to.width / Math.max(1, from.width);
  const sy = to.height / Math.max(1, from.height);
  const width = Math.min(to.width, Math.round(rect.width * sx));
  const height = Math.min(to.height, Math.round(rect.height * sy));
  const x = Math.min(
    to.x + to.width - width,
    Math.max(to.x, to.x + Math.round((rect.x - from.x) * sx)),
  );
  const y = Math.min(
    to.y + to.height - height,
    Math.max(to.y, to.y + Math.round((rect.y - from.y) * sy)),
  );
  return { x, y, width, height };
}

/** The window's rectangle as {x, y, width, height}. */
const rectOf = (w) => ({ x: w.left, y: w.top, width: w.right - w.left, height: w.bottom - w.top });

/** The monitor holding most of a rectangle (by its centre), else the primary. */
function monitorFor(monitors, rect) {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return (
    monitors.find((m) => cx >= m.left && cx < m.right && cy >= m.top && cy < m.bottom) ||
    monitors.find((m) => m.primary) ||
    monitors[0] ||
    null
  );
}

/** Monitors in reading order (left to right, then top to bottom), numbered from 1. */
const orderMonitors = (monitors) =>
  [...(monitors || [])].sort((a, b) => a.left - b.left || a.top - b.top);

/**
 * The one window a request names: by hwnd, or by title (exact, then a unique part, case-insensitive).
 * Several matches are an error that lists them, never a guess.
 */
function matchWindow(windows, { hwnd, title } = {}) {
  const list = windows || [];
  if (hwnd != null) {
    const hit = list.find((w) => Number(w.hwnd) === Number(hwnd));
    return hit
      ? { ok: true, window: hit }
      : { ok: false, error: "No open window has that handle." };
  }
  const wanted = String(title || "")
    .trim()
    .toLowerCase();
  if (!wanted) return { ok: false, error: "Name the window by title (or hwnd from windows)." };
  const exact = list.filter((w) => String(w.title || "").toLowerCase() === wanted);
  if (exact.length === 1) return { ok: true, window: exact[0] };
  const part = list.filter(
    (w) =>
      String(w.title || "")
        .toLowerCase()
        .includes(wanted) || String(w.process || "").toLowerCase() === wanted,
  );
  if (part.length === 1) return { ok: true, window: part[0] };
  if (!part.length) return { ok: false, error: `No open window matches "${title}".` };
  return {
    ok: false,
    ambiguous: true,
    error: `${part.length} windows match "${title}"; say which.`,
    candidates: part
      .slice(0, 10)
      .map((w) => ({ hwnd: w.hwnd, title: w.title, process: w.process })),
  };
}

/* ------------------------------------------------------------ saved layouts */

const LAYOUT_FILE = path.join("config", "window-layouts.json");
const LAYOUT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,47}$/u;

function readLayouts(root) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, LAYOUT_FILE), "utf8"));
    return data && typeof data.layouts === "object" && data.layouts
      ? data
      : { schema: 1, layouts: {} };
  } catch {
    return { schema: 1, layouts: {} };
  }
}

function writeLayouts(root, data) {
  const file = path.join(root, LAYOUT_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return file;
}

/** What a saved layout keeps of each window: its program, title, rectangle and state. */
const snapshot = (windows) =>
  (windows || []).map((w) => ({
    process: w.process || null,
    title: w.title || "",
    rect: rectOf(w),
    state: w.minimized ? "minimized" : w.maximized ? "maximized" : "normal",
  }));

/** Pair each saved window with an open one: same program and title first, then the same program. */
function pairLayout(saved, windows) {
  const free = [...(windows || [])];
  const take = (pred) => {
    const at = free.findIndex(pred);
    return at < 0 ? null : free.splice(at, 1)[0];
  };
  return (saved || []).map((entry) => {
    const proc = String(entry.process || "").toLowerCase();
    const same = (w) => String(w.process || "").toLowerCase() === proc;
    const hit = take((w) => same(w) && w.title === entry.title) || (proc ? take(same) : null);
    return { entry, window: hit };
  });
}

module.exports = {
  ZONES,
  LAYOUT_FILE,
  LAYOUT_NAME,
  workArea,
  zoneRect,
  relocate,
  rectOf,
  monitorFor,
  orderMonitors,
  matchWindow,
  readLayouts,
  writeLayouts,
  snapshot,
  pairLayout,
};
