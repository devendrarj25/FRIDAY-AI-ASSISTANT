// FRIDAY · tools/applications/window-layout · Window Layout
//
// FancyZones and Always-on-Top for FRIDAY: the monitors, the open windows, snapping a window to a half, a
// quarter or the centre, moving it to another monitor, sizing, minimizing, restoring, pinning on top, and saved
// layouts. Listing windows asks (titles can hold private text). Every move acts on another app, so it is exec
// and off. The work runs in ./ps/windows.ps1 (per-monitor DPI aware, physical pixels) through the shared runtime.

const TITLE = "Window Layout";
const path = require("node:path");
const z = require("./lib/zones.cjs");

const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;

function electron(ctx) {
  if (ctx && ctx.deps && "electron" in ctx.deps) return ctx.deps.electron;
  try {
    const mod = require("electron");
    return mod && typeof mod === "object" ? mod : null;
  } catch {
    return null;
  }
}

async function ps(ctx, params, timeoutMs = 30000) {
  const res = await runtime(ctx).runPowerShell(path.join(__dirname, "ps", "windows.ps1"), params, {
    timeoutMs,
  });
  if (res && res.json && typeof res.json === "object") return res.json;
  // The runtime answers with the helper's own JSON object ({ ok, ... }).
  if (res && typeof res === "object" && typeof res.ok === "boolean" && !("stdout" in res))
    return res;
  const text = String((res && (res.stdout ?? res.output)) || "").trim();
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object") return value;
  } catch {
    /* not JSON: report what PowerShell said */
  }
  return {
    ok: false,
    error: String((res && res.error) || text || "PowerShell gave no answer.").slice(0, 400),
  };
}

const WINDOWS_ONLY = { ok: false, unsupported: true, error: "Windows only." };

async function listWindows(ctx) {
  const out = await ps(ctx, { op: "list" });
  return out.ok ? { ok: true, windows: out.windows || [] } : out;
}

async function listMonitors(ctx) {
  const out = await ps(ctx, { op: "monitors" });
  return out.ok ? { ok: true, monitors: z.orderMonitors(out.monitors || []) } : out;
}

/** The window a request names, after the platform check. */
async function target(input, ctx) {
  if (input.title == null && input.hwnd == null)
    return { ok: false, error: "Name the window by title (or hwnd)." };
  if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
  const listed = await listWindows(ctx);
  if (!listed.ok) return listed;
  return z.matchWindow(listed.windows, { hwnd: input.hwnd, title: input.title });
}

const brief = (w) => ({ hwnd: w.hwnd, title: w.title, process: w.process });

async function place(ctx, w, rect) {
  const out = await ps(ctx, { op: "place", hwnd: w.hwnd, ...rect });
  return out.ok
    ? { ok: true, window: brief(w), rect, previous: z.rectOf(w) }
    : { ok: false, window: brief(w), error: out.error || "Windows did not move that window." };
}

async function showState(input, ctx, state) {
  const found = await target(input, ctx);
  if (!found.ok) return found;
  if (input.probe) return { ok: true, probe: true, would: state, window: brief(found.window) };
  const out = await ps(ctx, { op: "show", hwnd: found.window.hwnd, state });
  return out.ok
    ? { ok: true, state, window: brief(found.window) }
    : { ok: false, error: out.error || "Windows did not change that window." };
}

const layoutName = (name) => {
  const value = String(name || "").trim();
  return z.LAYOUT_NAME.test(value) ? value : null;
};
const needRoot = (input) =>
  input.root
    ? null
    : {
        ok: false,
        error: "Saved layouts live in FRIDAY's workspace (run this from the desktop app).",
      };

const ACTIONS = {
  monitors: async (input, ctx) => {
    const e = electron(ctx);
    const displays =
      e && e.screen && typeof e.screen.getAllDisplays === "function"
        ? e.screen.getAllDisplays().map((d) => ({
            id: d.id,
            label: d.label || null,
            bounds: d.bounds,
            workArea: d.workArea,
            scaleFactor: d.scaleFactor,
            primary: e.screen.getPrimaryDisplay().id === d.id,
          }))
        : null;
    if (platformOf(ctx) !== "win32") return displays ? { ok: true, displays } : WINDOWS_ONLY;
    const listed = await listMonitors(ctx);
    if (!listed.ok) return displays ? { ok: true, displays } : listed;
    return {
      ok: true,
      count: listed.monitors.length,
      monitors: listed.monitors.map((m, i) => ({
        number: i + 1,
        primary: m.primary,
        device: m.device,
        workArea: z.workArea(m),
        width: m.right - m.left,
        height: m.bottom - m.top,
      })),
      displays,
    };
  },
  windows: async (input, ctx) => {
    if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
    const listed = await listWindows(ctx);
    if (!listed.ok) return listed;
    const windows = listed.windows.map((w) => ({
      ...brief(w),
      rect: z.rectOf(w),
      minimized: w.minimized,
      maximized: w.maximized,
      topmost: w.topmost,
    }));
    return { ok: true, count: windows.length, windows };
  },
  snap: async (input, ctx) => {
    if (!z.ZONES.includes(input.zone))
      return { ok: false, error: `zone must be one of: ${z.ZONES.join(", ")}.` };
    const found = await target(input, ctx);
    if (!found.ok) return found;
    const listed = await listMonitors(ctx);
    if (!listed.ok) return listed;
    const monitor = z.monitorFor(listed.monitors, z.rectOf(found.window));
    if (!monitor) return { ok: false, error: "No monitor found." };
    if (input.probe)
      return { ok: true, probe: true, would: `snap ${input.zone}`, window: brief(found.window) };
    if (input.zone === "maximize") {
      const out = await ps(ctx, { op: "show", hwnd: found.window.hwnd, state: "maximize" });
      return out.ok
        ? {
            ok: true,
            zone: "maximize",
            window: brief(found.window),
            previous: z.rectOf(found.window),
          }
        : out;
    }
    return {
      ...(await place(ctx, found.window, z.zoneRect(z.workArea(monitor), input.zone))),
      zone: input.zone,
    };
  },
  move: async (input, ctx) => {
    const number = Number(input.monitor);
    if (!Number.isInteger(number) || number < 1)
      return { ok: false, error: "monitor is 1, 2, ... (see monitors)." };
    if (input.zone != null && !z.ZONES.includes(input.zone))
      return { ok: false, error: `zone must be one of: ${z.ZONES.join(", ")}.` };
    const found = await target(input, ctx);
    if (!found.ok) return found;
    const listed = await listMonitors(ctx);
    if (!listed.ok) return listed;
    const to = listed.monitors[number - 1];
    if (!to) return { ok: false, error: `There are ${listed.monitors.length} monitor(s).` };
    const from = z.monitorFor(listed.monitors, z.rectOf(found.window)) || to;
    // A minimized window has no real place (it sits at -32000): it lands centred unless a zone is named.
    const offScreen = found.window.minimized || z.rectOf(found.window).x <= -30000;
    const rect =
      input.zone && input.zone !== "maximize"
        ? z.zoneRect(z.workArea(to), input.zone)
        : offScreen
          ? z.zoneRect(z.workArea(to), "center")
          : z.relocate(z.rectOf(found.window), z.workArea(from), z.workArea(to));
    if (input.probe)
      return {
        ok: true,
        probe: true,
        would: `move to monitor ${number}`,
        window: brief(found.window),
        rect,
      };
    const moved = await place(ctx, found.window, rect);
    if (moved.ok && input.zone === "maximize")
      await ps(ctx, { op: "show", hwnd: found.window.hwnd, state: "maximize" });
    return { ...moved, monitor: number };
  },
  resize: async (input, ctx) => {
    const width = Number(input.width);
    const height = Number(input.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 100 || height < 80)
      return { ok: false, error: "width and height are whole pixels (at least 100 by 80)." };
    const found = await target(input, ctx);
    if (!found.ok) return found;
    let { x, y } = z.rectOf(found.window);
    if (found.window.minimized || x <= -30000 || y <= -30000) {
      // A minimized window sits off-screen (-32000); it comes back centred on the monitor it belongs to.
      const listed = await listMonitors(ctx);
      if (!listed.ok) return listed;
      const monitor = z.monitorFor(listed.monitors, z.rectOf(found.window));
      if (!monitor) return { ok: false, error: "No monitor found." };
      const work = z.workArea(monitor);
      x = work.x + Math.max(0, Math.round((work.width - width) / 2));
      y = work.y + Math.max(0, Math.round((work.height - height) / 2));
    }
    if (input.probe)
      return { ok: true, probe: true, would: "resize", window: brief(found.window), width, height };
    return place(ctx, found.window, { x, y, width, height });
  },
  minimize: (input, ctx) => showState(input, ctx, "minimize"),
  restore: (input, ctx) => showState(input, ctx, "restore"),
  pin_on_top: async (input, ctx) => {
    const found = await target(input, ctx);
    if (!found.ok) return found;
    const on = input.on !== false;
    if (input.probe)
      return {
        ok: true,
        probe: true,
        would: on ? "pin on top" : "unpin",
        window: brief(found.window),
      };
    const out = await ps(ctx, { op: "topmost", hwnd: found.window.hwnd, on });
    return out.ok
      ? {
          ok: true,
          pinned: on,
          window: brief(found.window),
          wasPinned: Boolean(found.window.topmost),
        }
      : { ok: false, error: out.error || "Windows did not change that window." };
  },
  save_layout: async (input, ctx) => {
    const name = layoutName(input.name);
    if (!name)
      return { ok: false, error: "A layout name uses letters, digits, space . _ - (up to 48)." };
    const missing = needRoot(input);
    if (missing) return missing;
    if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
    const listed = await listWindows(ctx);
    if (!listed.ok) return listed;
    const windows = z.snapshot(listed.windows);
    if (input.probe)
      return { ok: true, probe: true, would: "save layout", name, windows: windows.length };
    const data = z.readLayouts(input.root);
    const replaced = Boolean(data.layouts[name]);
    data.layouts[name] = { savedAt: new Date().toISOString(), windows };
    z.writeLayouts(input.root, data);
    return { ok: true, name, windows: windows.length, replaced };
  },
  apply_layout: async (input, ctx) => {
    const name = layoutName(input.name);
    if (!name) return { ok: false, error: "Name a saved layout." };
    const missing = needRoot(input);
    if (missing) return missing;
    const saved = z.readLayouts(input.root).layouts[name];
    if (!saved) return { ok: false, error: `No layout is named "${name}".` };
    if (platformOf(ctx) !== "win32") return WINDOWS_ONLY;
    const listed = await listWindows(ctx);
    if (!listed.ok) return listed;
    const pairs = z.pairLayout(saved.windows, listed.windows);
    const found = pairs.filter((pair) => pair.window);
    if (input.probe)
      return {
        ok: true,
        probe: true,
        would: "apply layout",
        name,
        matched: found.length,
        saved: pairs.length,
      };
    let placed = 0;
    for (const { entry, window } of found) {
      if (entry.state === "minimized") {
        if ((await ps(ctx, { op: "show", hwnd: window.hwnd, state: "minimize" })).ok) placed += 1;
        continue;
      }
      const moved = await ps(ctx, { op: "place", hwnd: window.hwnd, ...entry.rect });
      if (moved.ok && entry.state === "maximized")
        await ps(ctx, { op: "show", hwnd: window.hwnd, state: "maximize" });
      if (moved.ok) placed += 1;
    }
    return {
      ok: true,
      name,
      placed,
      notOpen: pairs.filter((pair) => !pair.window).map((pair) => pair.entry.process),
    };
  },
  layouts: (input) => {
    const missing = needRoot(input);
    if (missing) return missing;
    const data = z.readLayouts(input.root);
    const layouts = Object.entries(data.layouts).map(([name, layout]) => ({
      name,
      savedAt: layout.savedAt || null,
      windows: (layout.windows || []).length,
      programs: [...new Set((layout.windows || []).map((w) => w.process).filter(Boolean))],
    }));
    return { ok: true, count: layouts.length, layouts };
  },
  delete_layout: (input) => {
    const name = layoutName(input.name);
    if (!name) return { ok: false, error: "Name a saved layout." };
    const missing = needRoot(input);
    if (missing) return missing;
    const data = z.readLayouts(input.root);
    if (!data.layouts[name]) return { ok: false, error: `No layout is named "${name}".` };
    if (input.probe) return { ok: true, probe: true, would: "delete layout", name };
    delete data.layouts[name];
    z.writeLayouts(input.root, data);
    return { ok: true, deleted: name };
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions; each action checks the platform it needs. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
