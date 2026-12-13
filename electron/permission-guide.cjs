/**
 * The permission guide: what FRIDAY needs from Windows, the state of each, and the way to turn it on.
 *
 * FRIDAY never grants itself a permission. This module only READS a state (Electron's media access answer, the sign-in
 * item, the speech engine, the graphics preference), OPENS the exact Windows Settings page for it, and remembers an
 * owner's "Not now" per item. It never changes a Windows setting, never elevates, never touches UAC, a firewall rule or
 * a Defender exclusion. A state that Windows does not let an app read stays `unknown`, and says so.
 *
 * The pages are `ms-settings:` links from Microsoft Learn (Launch Windows Settings, checked 2026-12-11). Only a link in
 * this catalog is ever handed to the shell, by item id, so the renderer cannot make the shell open anything else.
 *
 * Every function takes what it touches (Electron objects, a file, a clock), never throws, and returns an answer the
 * page can show.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FILE_NAME = "permission-guide.json";
/** States: on (nothing to do), off (the owner can turn it on), unknown (Windows does not tell an app). */
const STATES = Object.freeze(["on", "off", "unknown"]);

const ITEMS = Object.freeze([
  {
    id: "microphone",
    label: "Microphone",
    why: "Voice and Auto mode listen through the microphone. Windows must let desktop apps use it.",
    page: "ms-settings:privacy-microphone",
    pageLabel: "Open microphone privacy",
    offHint:
      "Turn on Microphone access and Let desktop apps access your microphone, then press Check again.",
  },
  {
    id: "camera",
    label: "Camera",
    why: "Only for the features that look through your camera when you ask. Nothing uses it otherwise.",
    page: "ms-settings:privacy-webcam",
    pageLabel: "Open camera privacy",
    offHint:
      "Turn on Camera access and Let desktop apps access your camera, then press Check again.",
  },
  {
    id: "notifications",
    label: "Notifications",
    why: "Reminders, finished downloads and approvals reach you as Windows notifications.",
    page: "ms-settings:notifications",
    pageLabel: "Open notification settings",
    offHint: "Turn on Notifications and make sure Do not disturb is off for FRIDAY.",
  },
  {
    id: "startup",
    label: "Start with Windows",
    why: "FRIDAY can wait in the tray after you sign in so the wake word works at once.",
    page: "ms-settings:startupapps",
    pageLabel: "Open startup apps",
    offHint: "Turn FRIDAY on in Startup apps, or use the Start with Windows setting in FRIDAY.",
  },
  {
    id: "speech",
    label: "Speech model or language pack",
    why: "Listening needs a local speech model, or a Windows speech language pack, on this PC.",
    page: "ms-settings:speech",
    pageLabel: "Open speech settings",
    offHint:
      "Install a local speech model from FRIDAY (Fix voice), or add a speech language pack in Windows.",
  },
  {
    id: "graphics",
    label: "Graphics card for FRIDAY",
    why: "On a laptop with two graphics chips Windows may run FRIDAY on the slow one. Pick High performance for it.",
    page: "ms-settings:display-advancedgraphics",
    pageLabel: "Open graphics settings",
    offHint:
      "Use the button below, or in Windows add FRIDAY.exe under Graphics and choose High performance. Not set and Let Windows decide are fine.",
  },
]);

const byId = (id) => ITEMS.find((item) => item.id === String(id));

/** Pages other screens link to besides the items above (the Sound input page); the shell opens nothing outside this list. */
const EXTRA_PAGES = Object.freeze(["ms-settings:sound"]);

/** Pure: whether a link is one of the Settings pages FRIDAY may open. */
function isAllowedPage(url) {
  const target = String(url || "");
  return ITEMS.some((item) => item.page === target) || EXTRA_PAGES.includes(target);
}

/** Pure: the Settings page for an item id, or "" when the id is not in the catalog. */
function pageFor(id) {
  return byId(id)?.page || "";
}

const mediaState = (status) =>
  status === "granted"
    ? { state: "on", detail: "Windows lets FRIDAY use it." }
    : status === "denied" || status === "restricted"
      ? { state: "off", detail: "Windows is blocking it for FRIDAY." }
      : { state: "unknown", detail: "Windows has not said yet." };

/**
 * One item's current state: { state, detail }. `ctx` carries the readers; a missing reader is an honest unknown.
 */
async function readState(id, ctx = {}) {
  const platform = ctx.platform || process.platform;
  try {
    if (platform !== "win32") return { state: "unknown", detail: "These pages are for Windows." };
    if (id === "microphone" || id === "camera") {
      const status = ctx.systemPreferences?.getMediaAccessStatus?.(
        id === "camera" ? "camera" : "microphone",
      );
      return status
        ? mediaState(String(status))
        : { state: "unknown", detail: "Windows did not answer." };
    }
    if (id === "notifications") {
      // Windows keeps the per-app switch and Do not disturb to itself: an app can only learn that toasts exist at all.
      if (ctx.notificationSupported === false) {
        return { state: "off", detail: "Notifications are not available on this PC." };
      }
      return {
        state: "unknown",
        detail: "Windows does not tell an app whether its notifications are on.",
      };
    }
    if (id === "startup") {
      if (ctx.portable)
        return { state: "unknown", detail: "The portable FRIDAY never starts with Windows." };
      // The sign-in entry carries its own path and arguments, so it is read through the one reader that passes them
      // (electron/login-item.cjs); a bare getLoginItemSettings() never sees it and would always say "off".
      const enabled =
        typeof ctx.startupEnabled === "function"
          ? ctx.startupEnabled()
          : ctx.app?.getLoginItemSettings?.()?.openAtLogin;
      if (enabled === undefined || enabled === null)
        return { state: "unknown", detail: "Windows did not answer." };
      // Starting with Windows is the owner's choice, not something Windows blocks: not turned on is not a warning.
      return enabled
        ? { state: "on", detail: "FRIDAY starts when you sign in." }
        : {
            state: "unknown",
            detail:
              "FRIDAY does not start when you sign in. That is your choice: turn it on in FRIDAY Settings or in Startup apps.",
          };
    }
    if (id === "speech") {
      const ready = typeof ctx.speechReady === "function" ? await ctx.speechReady() : null;
      if (ready === true) return { state: "on", detail: "A speech model is ready." };
      if (ready === false)
        return { state: "off", detail: "No speech model or language pack is ready yet." };
      return { state: "unknown", detail: "FRIDAY has not checked the speech model yet." };
    }
    if (id === "graphics") {
      const found = typeof ctx.gpuState === "function" ? await ctx.gpuState() : null;
      return graphicsAnswer(found);
    }
  } catch {
    /* fall through to the honest answer */
  }
  return { state: "unknown", detail: "FRIDAY could not read this." };
}

/**
 * The graphics row from the merged GPU state (electron/gpu-manager.cjs). OFF only for a real problem: the driver faulted
 * (software drawing) or Windows is on Power saving for FRIDAY on a PC whose compute card is a discrete one. Not set and
 * "Let Windows decide" are fine. The detail names the adapter FRIDAY really uses, or says why it does not use one.
 */
function graphicsAnswer(found) {
  if (!found || !found.compute) {
    return { state: "unknown", detail: "FRIDAY has not read the graphics card yet." };
  }
  const adapter = found.compute.adapter;
  const used = found.compute.onGpu
    ? `${adapter} is in use for FRIDAY.`
    : adapter
      ? `${adapter} is not in use for models right now.`
      : "";
  const why = found.fallback?.active && found.fallback.text ? ` ${found.fallback.text}` : "";
  const faulted = found.reasons?.includes("driver-fault");
  const powerSaving = found.reasons?.includes("power-saving");
  if (faulted || powerSaving) {
    return {
      state: "off",
      detail: `${used}${why}`.trim(),
      adapter,
      inUse: Boolean(found.compute.onGpu),
      action: powerSaving ? "use-fast-card" : "retry-gpu",
    };
  }
  return {
    state: adapter ? "on" : "unknown",
    detail: (used || found.headline || "Not applicable here.") + why,
    adapter,
    inUse: Boolean(found.compute.onGpu),
    action: "",
  };
}

function createGuide({ file, fsApi = fs, now = Date.now, shell, ...readers } = {}) {
  let remembered = null;

  async function load() {
    if (remembered) return remembered;
    remembered = { notNow: {}, firstRunSeen: false };
    try {
      const parsed = JSON.parse(await fsApi.promises.readFile(file, "utf8"));
      if (parsed && parsed.firstRunSeen === true) remembered.firstRunSeen = true;
      if (parsed && typeof parsed.notNow === "object" && parsed.notNow) {
        for (const [id, at] of Object.entries(parsed.notNow)) {
          if (byId(id) && Number.isFinite(Number(at))) remembered.notNow[id] = Number(at);
        }
      }
    } catch {
      /* first run or an unreadable file: nothing is dismissed */
    }
    return remembered;
  }

  async function save() {
    if (!file || !remembered) return;
    try {
      await fsApi.promises.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await fsApi.promises.writeFile(tmp, JSON.stringify(remembered), "utf8");
      await fsApi.promises.rename(tmp, file);
    } catch {
      /* a file that cannot be saved only means the answer is asked again next time */
    }
  }

  async function view(item, memory) {
    const found = await readState(item.id, readers);
    return {
      id: item.id,
      label: item.label,
      why: item.why,
      state: found.state,
      detail: found.detail,
      hint: found.state === "off" ? item.offHint : "",
      adapter: found.adapter || "",
      inUse: found.inUse === true,
      action: found.action || "",
      pageLabel: item.pageLabel,
      canOpen: (readers.platform || process.platform) === "win32",
      notNow: Boolean(memory.notNow[item.id]) && found.state !== "on",
    };
  }

  return {
    /** Every item with its state. `notNow` marks the ones the owner postponed (the page and the first run hide those). */
    async list() {
      const memory = await load();
      const items = [];
      for (const item of ITEMS) items.push(await view(item, memory));
      return {
        platform: readers.platform || process.platform,
        checkedAt: now(),
        // Kept in the main process (userData), so a cleared browser cache never brings the first-run popup back.
        firstRunSeen: memory.firstRunSeen === true,
        items,
      };
    },
    /** One item for a feature that needs it right now: a postponed answer does not hide it here. */
    async needs(id) {
      const item = byId(id);
      if (!item) return null;
      return view(item, await load());
    },
    /** Opens the item's Settings page, and nothing else. */
    async open(id) {
      const page = pageFor(id);
      if (!page) return { ok: false, error: "unknown-item" };
      if ((readers.platform || process.platform) !== "win32")
        return { ok: false, error: "not-windows" };
      try {
        if (!shell || typeof shell.openExternal !== "function") throw new Error("no shell");
        await shell.openExternal(page);
        return { ok: true, page };
      } catch {
        return { ok: false, error: "open-failed", page };
      }
    },
    async notNow(id) {
      if (!byId(id)) return { ok: false, error: "unknown-item" };
      const memory = await load();
      memory.notNow[id] = now();
      await save();
      return { ok: true };
    },
    /** The first-run popup was closed: it is not shown again (kept in userData, not in the page's storage). */
    async firstRunDone() {
      const memory = await load();
      memory.firstRunSeen = true;
      await save();
      return { ok: true };
    },
    async clearNotNow(id) {
      const memory = await load();
      delete memory.notNow[String(id)];
      await save();
      return { ok: true };
    },
  };
}

/**
 * The speech answer for the guide, without costing the PC anything on every look. The speech status can start a Python
 * probe (seconds of CPU on a small PC), and the guide is read again each time the window gets focus, so the answer is
 * remembered (10 minutes when speech is there, 1 minute when it is not or unknown, so a fresh install shows soon), and a
 * second caller joins the read that is already running. `read` returns the status object; "available" decides:
 * a speech engine that is installed but not loaded yet is ON (it loads when listening starts), only a missing one is off.
 */
function createSpeechProbe({ read, now = Date.now, okMs = 600_000, otherMs = 60_000 } = {}) {
  let memo = { at: 0, value: null };
  let inflight = null;
  return async function speechReady() {
    if (memo.at && now() - memo.at < (memo.value === true ? okMs : otherMs)) return memo.value;
    if (inflight) return inflight;
    inflight = (async () => {
      let value = null;
      try {
        const status = await read();
        value = status?.available === true ? true : status?.available === false ? false : null;
      } catch {
        value = null;
      }
      memo = { at: now(), value };
      return value;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };
}

/** The Doctor row: how many of the items Windows says are off. Additive; "Ready" when none is. */
function doctorRow(view) {
  const off = (view?.items || []).filter((item) => item.state === "off");
  return {
    id: "permissions",
    label: "Permissions FRIDAY asks for",
    group: "Hardware",
    status: off.length ? "Warning" : "Ready",
    detail: off.length
      ? `${off.map((item) => item.label).join(", ")} ${off.length === 1 ? "is" : "are"} off in Windows. Open Permissions to see why and how to turn them on.`
      : "Nothing FRIDAY needs is blocked in Windows.",
    fixable: false,
  };
}

module.exports = {
  FILE_NAME,
  STATES,
  ITEMS,
  pageFor,
  isAllowedPage,
  readState,
  graphicsAnswer,
  createGuide,
  createSpeechProbe,
  doctorRow,
};
