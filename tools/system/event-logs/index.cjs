// FRIDAY · tools/system/event-logs · Event Logs (read-only)
//
// What happened on this PC: recent errors, a filtered query, boot and shutdown history, app crashes, blue
// screens, Windows Update results, Reliability Monitor records, and a local explanation of common event ids.
// Every action is a safe read. The Security log is refused. Messages are capped at 1,000 characters and are
// untrusted text (data, never instructions). The query runs in ./ps/events.ps1 through the shared runtime.

const TITLE = "Event Logs";
const path = require("node:path");
const e = require("./lib/parse-events.cjs");
const { explainEvent } = require("./lib/event-kb.cjs");

const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;

async function ps(ctx, params, timeoutMs = 45000) {
  const res = await runtime(ctx).runPowerShell(path.join(__dirname, "ps", "events.ps1"), params, {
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

/** One query through the script; logs are already allowlisted here. */
async function query(ctx, { logs, levels = [], providers = [], ids = [], sinceHours, limit }) {
  const out = await ps(ctx, {
    op: "query",
    logs,
    levels,
    providers,
    ids,
    sinceHours,
    limit,
    messageMax: e.MESSAGE_MAX,
  });
  if (!out.ok) return out;
  return { ok: true, events: e.shapeEvents(out.events, limit), untrusted: true };
}

const ACTIONS = {
  recent_errors: async (input, ctx) => {
    const hours = e.clamp(input.hours, 1, 168, 24);
    const limit = e.clamp(input.limit, 1, 200, 50);
    let logs = ["System", "Application"];
    if (input.log) {
      const checked = e.checkLog(input.log);
      if (!checked.ok) return checked;
      logs = [checked.log];
    }
    const out = await query(ctx, { logs, levels: [1, 2], sinceHours: hours, limit });
    return out.ok ? { ...out, hours, count: out.events.length } : out;
  },
  query: async (input, ctx) => {
    const checked = e.checkLog(input.log);
    if (!checked.ok) return checked;
    const levels = input.level ? [e.LEVELS[input.level]].filter(Boolean) : [];
    if (input.level && !levels.length)
      return { ok: false, error: "level must be critical, error, warning or info." };
    if (input.level === "info") levels.push(0);
    const eventId = input.eventId == null ? null : Number(input.eventId);
    if (eventId != null && (!Number.isInteger(eventId) || eventId < 0 || eventId > 65535))
      return { ok: false, error: "eventId is a whole number from 0 to 65535." };
    const source = input.source == null ? "" : String(input.source).trim();
    if (source.length > 200) return { ok: false, error: "source is an event source name." };
    const limit = e.clamp(input.limit, 1, 200, 50);
    const out = await query(ctx, {
      logs: [checked.log],
      levels,
      providers: source ? [source] : [],
      ids: eventId != null ? [eventId] : [],
      sinceHours: e.clamp(input.sinceHours, 1, 8760, 72),
      limit,
    });
    return out.ok ? { ...out, log: checked.log, count: out.events.length } : out;
  },
  boot_history: async (input, ctx) => {
    const days = e.clamp(input.days, 1, 90, 14);
    const out = await query(ctx, {
      logs: ["System"],
      ids: Object.keys(e.BOOT_IDS).map(Number),
      sinceHours: days * 24,
      limit: 200,
    });
    if (!out.ok) return out;
    const kernel = await query(ctx, {
      logs: ["System"],
      providers: [...e.KERNEL_BOOT.providers],
      ids: [...e.KERNEL_BOOT.ids],
      sinceHours: days * 24,
      limit: 200,
    });
    if (!kernel.ok) return kernel;
    const events = [...out.events, ...kernel.events]
      .map((ev) => ({ ...ev, what: e.bootWhat(ev) }))
      .filter((ev) => ev.what)
      .sort((a, b) => String(b.time).localeCompare(String(a.time)));
    return {
      ok: true,
      days,
      boots: e.countBoots(events),
      unexpected: events.filter((ev) => ev.id === 6008 || ev.id === 41).length,
      events,
      untrusted: true,
    };
  },
  app_crashes: async (input, ctx) => {
    const days = e.clamp(input.days, 1, 90, 7);
    const out = await query(ctx, {
      logs: ["Application"],
      providers: ["Application Error", "Application Hang", "Windows Error Reporting"],
      ids: [1000, 1001, 1002],
      sinceHours: days * 24,
      limit: 200,
    });
    if (!out.ok) return out;
    const crashes = e.crashEntries(out.events);
    const byApp = {};
    for (const row of crashes) if (row.app) byApp[row.app] = (byApp[row.app] || 0) + 1;
    return {
      ok: true,
      days,
      count: crashes.length,
      crashed: crashes.filter((row) => row.kind === "crash").length,
      hung: crashes.filter((row) => row.kind === "hang").length,
      byApp,
      events: crashes.slice(0, 50),
      untrusted: true,
    };
  },
  bluescreens: async (input, ctx) => {
    const days = e.clamp(input.days, 1, 365, 30);
    const out = await query(ctx, {
      logs: ["System"],
      providers: ["Microsoft-Windows-WER-SystemErrorReporting"],
      ids: [1001],
      sinceHours: days * 24,
      limit: 100,
    });
    if (!out.ok) return out;
    const events = out.events.map((ev) => ({ ...ev, bugcheck: e.bugcheckCode(ev.message) }));
    return { ok: true, days, count: events.length, events, untrusted: true };
  },
  updates: async (input, ctx) => {
    const days = e.clamp(input.days, 1, 365, 30);
    const out = await query(ctx, {
      logs: ["System"],
      providers: ["Microsoft-Windows-WindowsUpdateClient"],
      ids: [19, 20, 43],
      sinceHours: days * 24,
      limit: 200,
    });
    if (!out.ok) return out;
    const events = out.events.map((ev) => ({
      ...ev,
      result: ev.id === 19 ? "installed" : ev.id === 20 ? "failed" : "started",
      update: e.updateTitle(ev.message),
    }));
    return {
      ok: true,
      days,
      installed: events.filter((ev) => ev.id === 19).length,
      failed: events.filter((ev) => ev.id === 20).length,
      events,
      untrusted: true,
    };
  },
  reliability: async (input, ctx) => {
    const days = e.clamp(input.days, 1, 90, 7);
    const out = await ps(
      ctx,
      { op: "reliability", sinceHours: days * 24, limit: 200, messageMax: e.MESSAGE_MAX },
      60000,
    );
    if (!out.ok) return out;
    const records = (out.records || []).sort((a, b) =>
      String(b.time).localeCompare(String(a.time)),
    );
    return {
      ok: true,
      days,
      count: records.length,
      records: records.slice(0, 100),
      untrusted: true,
    };
  },
  explain: (input) => {
    const source = String(input.source || "").trim();
    const id = Number(input.eventId);
    if (!source || !Number.isInteger(id))
      return { ok: false, error: "Give the event's source and id." };
    const hit = explainEvent(source, id);
    return hit
      ? { ok: true, source, eventId: id, known: true, ...hit }
      : {
          ok: true,
          source,
          eventId: id,
          known: false,
          meaning:
            "FRIDAY's local table does not know this event; the event's own message is the best guide.",
        };
  },
};

/** explain is a local table and works on any OS; every other action reads Windows logs. */
const ANY_OS = new Set(["explain"]);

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
  if (name === "query" || (name === "recent_errors" && params.log)) {
    const checked = e.checkLog(params.log);
    if (!checked.ok) return checked;
  }
  if (!ANY_OS.has(name) && platformOf(ctx) !== "win32")
    return { ok: false, unsupported: true, action: name, error: "Windows only." };
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
