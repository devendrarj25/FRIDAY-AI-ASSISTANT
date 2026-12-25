// FRIDAY · tools/system/windows-settings · Windows Settings
//
// This PC's volume, brightness, power plan, battery, theme, display, Wi-Fi status and a keep-awake hold, plus a
// fixed set of Settings pages. Reads are safe; every change asks and returns the previous value for undo. The
// work happens in fixed scripts under ./ps (Windows PowerShell 5.1, parameters only as -Json base64) run by the
// shared toolkit runtime; the text they print is parsed by the pure functions in ./lib. Wi-Fi keys are never read.

const TITLE = "Windows Settings";
const path = require("node:path");
const parse = require("./lib/parse-settings.cjs");

const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");

/** The shared toolkit runtime (electron/toolkit-runtime.cjs); the tests inject their own through ctx.deps. */
const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const WINDOWS_ONLY = Object.freeze({ ok: false, unsupported: true, error: "Windows only." });
const LOCATION_OFF = Object.freeze({
  ok: false,
  needsLocation: true,
  settingsPage: "ms-settings:privacy-location",
  error:
    "Windows shares Wi-Fi details only while location access is on (Settings > Privacy & security > Location, and let desktop apps use it).",
});

/** Electron's main-process API when FRIDAY runs it (a plain Node test gets null). */
function electron(ctx) {
  if (ctx && ctx.deps && "electron" in ctx.deps) return ctx.deps.electron;
  try {
    const mod = require("electron");
    return mod && typeof mod === "object" ? mod : null;
  } catch {
    return null;
  }
}

/** Run one op of a fixed script and read its single JSON answer. */
async function ps(ctx, script, params, timeoutMs = 30000) {
  const res = await runtime(ctx).runPowerShell(path.join(__dirname, "ps", script), params, {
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

const wifiSaid = (text) => {
  const said = parse.wlanSaid(text);
  return said ? `Windows said: ${said}` : "Windows gave no Wi-Fi details.";
};

const clampLevel = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null;
};

/** How far "louder" or "dimmer" goes when nobody says how much. */
const STEP = 10;

/**
 * Set a level (0 to 100), or move it up or down from where it is now. The present level is read before anything
 * changes, so "a little quieter" is never a guess, and the answer says before and after.
 */
async function moveLevel(input, ctx, { script, get, set, what, levelOf }) {
  const said = (value) => value != null && value !== "";
  if (said(input.level) === said(input.change))
    return {
      ok: false,
      error: said(input.level)
        ? "Give a level or a change, not both."
        : "Give a level from 0 to 100, or say up or down.",
    };
  const fixed = said(input.level) ? clampLevel(input.level) : null;
  const by = said(input.by) ? clampLevel(input.by) : STEP;
  if (said(input.level)) {
    if (fixed == null) return { ok: false, error: "level must be 0 to 100." };
  } else {
    if (input.change !== "up" && input.change !== "down")
      return { ok: false, error: "change must be up or down." };
    if (!by) return { ok: false, error: "by must be a whole number from 1 to 100." };
  }
  if (input.probe)
    return {
      ok: true,
      probe: true,
      would: `set ${what}`,
      ...(fixed == null ? { change: input.change, by } : { level: fixed }),
    };
  const now = await ps(ctx, script, { op: get });
  if (!now.ok) return now;
  const before = clampLevel(now.level);
  if (before == null) return { ok: false, error: `Windows did not say what the ${what} is now.` };
  const level = fixed ?? Math.min(100, Math.max(0, before + (input.change === "up" ? by : -by)));
  const muted = now.muted ? { note: "The speakers are muted, so nothing is heard yet." } : {};
  if (level === before)
    return {
      ok: true,
      before,
      after: before,
      unchanged: true,
      note: [`The ${what} is already at ${before}.`, muted.note].filter(Boolean).join(" "),
    };
  const out = await ps(ctx, script, { op: set, level });
  if (!out.ok) return out;
  return { ...out, before, after: clampLevel(levelOf(out)) ?? level, ...muted };
}

/* ---------------------------------------------------------------- keep awake */

/** Holds started here, by job id (the shared job list owns them when FRIDAY passes ctx.services.jobs). */
const holds = new Map();

function powerSave(ctx) {
  const services = ctx && ctx.services;
  if (services && services.powerSave) return services.powerSave;
  const e = electron(ctx);
  return e && e.powerSaveBlocker ? e.powerSaveBlocker : null;
}

async function keepAwake(input, ctx) {
  const minutes = input.minutes == null ? 60 : Number(input.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 720)
    return { ok: false, error: "minutes must be a whole number from 1 to 720." };
  const type = input.screen ? "prevent-display-sleep" : "prevent-app-suspension";
  if (input.probe) return { ok: true, probe: true, would: "keep awake", minutes, type };
  const blocker = powerSave(ctx);
  if (!blocker) return { ok: false, error: "Keep awake runs in the FRIDAY desktop app." };
  await allowSleep({}, ctx);
  const blockerId = blocker.start(type);
  const until = Date.now() + minutes * 60000;
  let timer = null;
  let jobId = `keep-awake-${blockerId}`;
  // One release, whoever calls it: the timer, allow_sleep, the job's Stop, Stop everything or quit.
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    holds.delete(jobId);
    try {
      if (blocker.isStarted(blockerId)) blocker.stop(blockerId);
    } catch {
      /* already released */
    }
  };
  const jobs = ctx && ctx.services && ctx.services.jobs;
  if (jobs && typeof jobs.start === "function") {
    try {
      jobId = jobs.start({
        toolkitId: "tools/system/windows-settings",
        kind: "keep-awake",
        label: `Keep awake for ${minutes} min${input.screen ? " (screen on)" : ""}`,
        stop,
        meta: { until, screen: Boolean(input.screen) },
      });
    } catch (error) {
      // Stop everything is on (or the job list is full): the hold is released at once, never left behind.
      stop();
      return {
        ok: false,
        ...(error && error.halted ? { halted: true } : {}),
        error: String((error && error.message) || error),
      };
    }
  }
  holds.set(jobId, { stop, until, jobs });
  timer = setTimeout(() => {
    if (jobs && typeof jobs.stop === "function" && jobs.stop(jobId)) return;
    stop();
  }, minutes * 60000);
  if (timer.unref) timer.unref();
  return {
    ok: true,
    jobId,
    minutes,
    screenOn: Boolean(input.screen),
    until: new Date(until).toISOString(),
  };
}

async function allowSleep(_input, _ctx) {
  const released = [];
  for (const [jobId, hold] of [...holds]) {
    holds.delete(jobId);
    // The job list calls the hold's stop; a hold without a job (or whose job is gone) is released here.
    if (!(hold.jobs && typeof hold.jobs.stop === "function" && hold.jobs.stop(jobId))) hold.stop();
    released.push(jobId);
  }
  return { ok: true, released: released.length, jobs: released };
}

/* -------------------------------------------------------------------- actions */

const ACTIONS = {
  volume: (input, ctx) => ps(ctx, "audio.ps1", { op: "get" }),
  set_volume: (input, ctx) =>
    moveLevel(input, ctx, {
      script: "audio.ps1",
      get: "get",
      set: "set",
      what: "volume",
      levelOf: (out) => out.now && out.now.level,
    }),
  mute: (input, ctx) => {
    const on = input.on !== false;
    if (input.probe) return { ok: true, probe: true, would: on ? "mute" : "unmute" };
    return ps(ctx, "audio.ps1", { op: "mute", on });
  },
  brightness: (input, ctx) => ps(ctx, "settings.ps1", { op: "brightness_get" }),
  set_brightness: (input, ctx) =>
    moveLevel(input, ctx, {
      script: "settings.ps1",
      get: "brightness_get",
      set: "brightness_set",
      what: "brightness",
      levelOf: (out) => out.level,
    }),
  power_plans: async (input, ctx) => {
    const out = await ps(ctx, "settings.ps1", { op: "power_list" });
    if (!out.ok) return out;
    const plans = parse.parsePowerPlans(out.text);
    return { ok: true, plans, active: (plans.find((plan) => plan.active) || {}).name || null };
  },
  set_power_plan: async (input, ctx) => {
    const listed = await ACTIONS.power_plans({}, ctx);
    if (!listed.ok) return listed;
    const plan = parse.findPlan(listed.plans, input.plan);
    if (!plan)
      return {
        ok: false,
        error: `No power plan matches "${input.plan}". Plans: ${listed.plans.map((p) => p.name).join(", ")}.`,
      };
    const previous = listed.plans.find((p) => p.active) || null;
    if (input.probe) return { ok: true, probe: true, would: "set power plan", plan };
    const out = await ps(ctx, "settings.ps1", { op: "power_set", guid: plan.guid });
    return out.ok ? { ok: true, plan, previous } : out;
  },
  battery: async (input, ctx) => {
    const out = await ps(ctx, "settings.ps1", { op: "battery" }, 45000);
    if (!out.ok) return out;
    if (!out.present) return { ok: true, present: false, note: "This PC has no battery." };
    return {
      ok: true,
      present: true,
      chargePercent: out.charge ?? null,
      status: parse.BATTERY_STATUS[out.status] || null,
      runtimeMinutes:
        out.runtimeMinutes != null && out.runtimeMinutes < 71582788 ? out.runtimeMinutes : null,
      report: parse.parseBatteryReport(out.reportXml),
    };
  },
  theme: async (input, ctx) => {
    const out = await ps(ctx, "settings.ps1", { op: "theme_get" });
    return out.ok ? { ok: true, ...parse.themeMode(out) } : out;
  },
  set_theme: async (input, ctx) => {
    const mode = String(input.mode || "");
    if (mode !== "dark" && mode !== "light")
      return { ok: false, error: "mode must be dark or light." };
    const apps = input.apps !== false;
    const system = input.system !== false;
    if (!apps && !system) return { ok: false, error: "Choose apps, system or both." };
    if (input.probe) return { ok: true, probe: true, would: "set theme", mode, apps, system };
    const out = await ps(ctx, "settings.ps1", {
      op: "theme_set",
      light: mode === "light" ? 1 : 0,
      apps,
      system,
    });
    if (!out.ok) return out;
    return {
      ok: true,
      mode,
      now: parse.themeMode(out.now),
      previous: parse.themeMode(out.previous),
      undo: { action: "set_theme", note: "Run set_theme with the previous mode to undo." },
    };
  },
  display: async (input, ctx) => {
    const out = await ps(ctx, "settings.ps1", { op: "display" });
    if (!out.ok) return out;
    const e = electron(ctx);
    const screens =
      e && e.screen && typeof e.screen.getAllDisplays === "function"
        ? e.screen.getAllDisplays().map((d) => ({
            id: d.id,
            label: d.label || null,
            primary: e.screen.getPrimaryDisplay().id === d.id,
            width: d.size.width,
            height: d.size.height,
            scaleFactor: d.scaleFactor,
            refreshHz: d.displayFrequency || null,
            rotation: d.rotation,
            internal: Boolean(d.internal),
          }))
        : null;
    return { ok: true, adapters: out.adapters || [], displays: screens };
  },
  open_page: async (input, ctx) => {
    const page = String(input.page || "");
    if (!Object.prototype.hasOwnProperty.call(parse.SETTINGS_PAGES, page))
      return {
        ok: false,
        error: `page must be one of: ${Object.keys(parse.SETTINGS_PAGES).join(", ")}.`,
      };
    const uri = parse.SETTINGS_PAGES[page];
    if (input.probe) return { ok: true, probe: true, would: "open", uri };
    const e = electron(ctx);
    if (!e || !e.shell)
      return { ok: false, error: "Opening Settings runs in the FRIDAY desktop app." };
    await e.shell.openExternal(uri);
    return { ok: true, opened: uri };
  },
  wifi_status: async (input, ctx) => {
    const out = await ps(ctx, "settings.ps1", { op: "wifi_interfaces" });
    if (!out.ok) return out;
    if (parse.wlanNeedsLocation(out.text)) return LOCATION_OFF;
    const interfaces = parse.parseWlanInterfaces(out.text);
    // Nothing readable is not "no adapter": the service may be off. Windows' own sentence says which.
    return {
      ok: true,
      interfaces,
      note: interfaces.length ? undefined : wifiSaid(out.text),
    };
  },
  wifi_networks: async (input, ctx) => {
    const out = await ps(ctx, "settings.ps1", { op: "wifi_networks" });
    if (!out.ok) return out;
    if (parse.wlanNeedsLocation(out.text)) return LOCATION_OFF;
    const networks = parse.parseWlanNetworks(out.text);
    return {
      ok: true,
      count: networks.length,
      networks,
      note: networks.length ? undefined : wifiSaid(out.text),
    };
  },
  keep_awake: keepAwake,
  allow_sleep: allowSleep,
};

/** Actions that run on any OS (Electron's power-save blocker); every other action is Windows only. */
const ANY_OS = new Set(["keep_awake", "allow_sleep"]);

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  if (!ANY_OS.has(name) && platformOf(ctx) !== "win32") return { ...WINDOWS_ONLY, action: name };
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
