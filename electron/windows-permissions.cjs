/**
 * The Windows permission report: what Windows says about each switch FRIDAY's features depend on, read only.
 *
 * Every probe is a read (`reg query`, one Defender and one Zone.Identifier read through PowerShell), asynchronous, with an
 * 8 second limit, through an injected runner, so nothing here can hold the Electron message pump (a window that does not
 * pump for about 5 seconds is shown as Not Responding). Nothing writes to the registry, changes a Windows setting,
 * elevates, adds a firewall rule or a Defender exclusion. A value Windows does not let an app read, or a probe that
 * fails, is an honest `unknown` and never a failure.
 *
 * Each row names the Windows Settings page that fixes it (`settingsId`, resolved through the frozen SETTINGS_PAGES map,
 * checked on Microsoft Learn 2026-12-11). Only an id in that map ever becomes a shell link, never a renderer string.
 * Not Windows: no rows. Unverified on Windows until the owner runs it there.
 */
"use strict";

const path = require("node:path");

const TIMEOUT_MS = 8000;
/** How many probes run together. */
const MAX_AT_ONCE = 3;

/** id -> the exact `ms-settings:` page (Microsoft Learn, Launch Windows Settings). The only links the shell may open. */
const SETTINGS_PAGES = Object.freeze({
  microphone: "ms-settings:privacy-microphone",
  camera: "ms-settings:privacy-webcam",
  notifications: "ms-settings:notifications",
  focusAssist: "ms-settings:quiethours",
  startupApps: "ms-settings:startupapps",
  security: "ms-settings:windowsdefender",
  graphics: "ms-settings:display-advancedgraphics",
  speech: "ms-settings:speech",
  speechPrivacy: "ms-settings:privacy-speech",
  sound: "ms-settings:sound",
  soundInput: "ms-settings:sound-defaultinputproperties",
  language: "ms-settings:regionlanguage",
  fileSystem: "ms-settings:privacy-broadfilesystemaccess",
  screenCapture: "ms-settings:privacy-graphicscapturewithoutborder",
  proxy: "ms-settings:network-proxy",
  appsFeatures: "ms-settings:appsfeatures",
  clipboard: "ms-settings:clipboard",
});

/** Pure: the page for a settings id, or "" when the id is not in the map. */
const settingsPage = (id) => (Object.hasOwn(SETTINGS_PAGES, id) ? SETTINGS_PAGES[id] : "");

/** Pure: whether a link is one of the pages above. */
const isSettingsPage = (url) => Object.values(SETTINGS_PAGES).includes(String(url || ""));

/** Pure: the value of `name` in `reg query key /v name` output: { type, data } or null. */
function parseRegValue(out, name) {
  const re = new RegExp(
    `^\\s*${String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+(REG_\\w+)\\s*(.*)$`,
    "im",
  );
  const m = re.exec(String(out || ""));
  return m ? { type: m[1], data: m[2].trim() } : null;
}

/** Pure: how many subkeys a plain `reg query key` listing shows (lines that start with a hive name, minus the key itself). */
function countSubkeys(out) {
  const lines = String(out || "")
    .split(/\r?\n/)
    .filter((line) => /^HKEY_/i.test(line.trim()));
  return Math.max(0, lines.length - 1);
}

/** Pure: a REG_DWORD text (`0x1`) as a number, or null. */
function dword(value) {
  if (!value || !/^REG_DWORD$/i.test(value.type)) return null;
  const n = Number.parseInt(value.data, 16);
  return Number.isFinite(n) ? n : null;
}

/** Pure: the first byte of a REG_BINARY text (`030000000000000000000000`), or null. */
function firstByte(value) {
  if (!value || !/^REG_BINARY$/i.test(value.type)) return null;
  const n = Number.parseInt(String(value.data).slice(0, 2), 16);
  return Number.isFinite(n) ? n : null;
}

/** The runner over `execFile`: async, hidden window, 8 s limit, never rejects: { code, out }. */
function makeRunner(execFile) {
  return (file, args) =>
    new Promise((resolve) => {
      try {
        execFile(file, args, { windowsHide: true, timeout: TIMEOUT_MS }, (error, stdout) =>
          resolve({
            code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
            out: String(stdout || ""),
          }),
        );
      } catch {
        resolve({ code: 1, out: "" });
      }
    });
}

const unknown = (found) => ({ state: "unknown", found });

async function regValue(run, key, name) {
  const result = await run("reg", ["query", key, "/v", name]);
  return result.code === 0 ? parseRegValue(result.out, name) : null;
}

const CONSENT =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore";

/** Camera and microphone: the per-user switch and the "desktop apps" switch (NonPackaged). Deny wins; no value is Windows' default (on). */
async function consent(run, capability, label) {
  const user = await regValue(run, `${CONSENT}\\${capability}`, "Value");
  const desktop = await regValue(run, `${CONSENT}\\${capability}\\NonPackaged`, "Value");
  if (!user && !desktop) return unknown(`Windows did not say whether ${label} access is on`);
  if (user?.data === "Deny")
    return { state: "off", found: `${label} access is off for this account in Windows` };
  if (desktop?.data === "Deny")
    return { state: "off", found: `Let desktop apps access your ${label} is off in Windows` };
  return { state: "on", found: `${label} access is on in Windows` };
}

function zoneMark(out) {
  return /ZoneId\s*=\s*3/i.test(String(out || ""));
}

/**
 * The probe table: one entry per row. `read(ctx)` -> { state, found }. `fix` is the plain text shown when the state is off or
 * unknown; `settingsId` points into SETTINGS_PAGES (or "" when Windows has no page for it).
 */
const PROBES = Object.freeze([
  {
    id: "win-mic-privacy",
    feature: "Voice and hands-free listening",
    settingsId: "microphone",
    fix: "Windows Settings > Privacy > Microphone: turn on Microphone access and Let desktop apps access your microphone",
    read: ({ run }) => consent(run, "microphone", "microphone"),
  },
  {
    id: "win-camera-privacy",
    feature: "Camera features",
    settingsId: "camera",
    fix: "Windows Settings > Privacy > Camera: turn on Camera access and Let desktop apps access your camera",
    read: ({ run }) => consent(run, "webcam", "camera"),
  },
  {
    id: "win-notifications",
    feature: "Reminders and approvals as notifications",
    settingsId: "notifications",
    fix: "Windows Settings > System > Notifications: turn on Notifications and check Do not disturb",
    read: async ({ run }) => {
      const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications";
      const toast = dword(await regValue(run, key, "ToastEnabled"));
      if (toast === 0)
        return { state: "off", found: "Windows has notifications switched off for this account" };
      if (toast === 1)
        return {
          state: "on",
          found: "Windows notifications are on (the per-app switch cannot be read)",
        };
      return unknown("Windows did not say whether notifications are on");
    },
  },
  {
    id: "win-startup-approved",
    feature: "Start with Windows",
    settingsId: "startupApps",
    fix: "Windows Settings > Apps > Startup: turn FRIDAY on",
    read: async ({ run }) => {
      const key =
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
      const byte = firstByte(await regValue(run, key, "FRIDAY"));
      if (byte === null) return unknown("Windows has no startup choice recorded for FRIDAY");
      return byte % 2 === 1
        ? { state: "off", found: "Windows has FRIDAY switched off in Startup apps" }
        : { state: "on", found: "Windows allows FRIDAY to start at sign-in" };
    },
  },
  {
    id: "win-smartscreen-mark",
    feature: "First start of an unsigned download",
    settingsId: "security",
    fix: "If Windows shows 'Windows protected your PC', choose More info > Run anyway. FRIDAY never unblocks itself",
    read: async ({ run, exe }) => {
      if (!exe) return unknown("FRIDAY.exe path is not known here");
      const result = await run("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Get-Content -LiteralPath '${exe.replace(/'/g, "''")}' -Stream Zone.Identifier -ErrorAction SilentlyContinue`,
      ]);
      if (result.code !== 0) return unknown("Windows did not answer");
      return zoneMark(result.out)
        ? {
            state: "off",
            found:
              "FRIDAY.exe carries the downloaded-from-internet mark, so SmartScreen may check it",
          }
        : { state: "on", found: "FRIDAY.exe carries no downloaded-from-internet mark" };
    },
  },
  {
    id: "win-defender-realtime",
    feature: "Speed of the first start",
    settingsId: "security",
    fix: "Windows scans a new unsigned EXE on first start, so it can be slow once. FRIDAY adds no Defender exclusion; leave it, or manage it yourself in Windows Security",
    read: async ({ run }) => {
      const result = await run("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-MpComputerStatus).RealTimeProtectionEnabled",
      ]);
      const text = result.out.trim().toLowerCase();
      if (result.code === 0 && text === "true")
        return {
          state: "on",
          found: "Windows real-time scanning is on (the first start can be slower once)",
        };
      if (result.code === 0 && text === "false")
        return { state: "on", found: "Windows real-time scanning is off" };
      return unknown("Windows Security did not answer");
    },
  },
  {
    id: "win-long-paths",
    feature: "Deep folders and long file names",
    settingsId: "",
    fix: "Optional: Windows long paths are off. Keep the FRIDAY folder near the drive root (for example C:\\FRIDAY-AI-ASSISTANT or D:\\FRIDAY)",
    read: async ({ run }) => {
      const value = dword(
        await regValue(
          run,
          "HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem",
          "LongPathsEnabled",
        ),
      );
      if (value === null) return unknown("Windows did not say whether long paths are on");
      return value === 1
        ? { state: "on", found: "Windows long paths are on" }
        : { state: "off", found: "Windows long paths are off (paths over 260 characters fail)" };
    },
  },
  {
    id: "win-onedrive-redirect",
    feature: "Files that stay on this PC",
    settingsId: "fileSystem",
    fix: "Keep the FRIDAY folder outside OneDrive: sync can lock files while FRIDAY writes them",
    read: async ({ root }) => {
      if (!root) return unknown("The FRIDAY folder is not known here");
      return /[\\/]onedrive(?:[ -][^\\/]*)?[\\/]/i.test(`${root}${path.sep}`)
        ? { state: "off", found: "The FRIDAY folder is inside OneDrive" }
        : { state: "on", found: "The FRIDAY folder is not inside OneDrive" };
    },
  },
  {
    id: "win-speech-voices",
    feature: "Offline speech and Windows voices",
    settingsId: "speech",
    fix: "Install a local speech model from FRIDAY (Fix voice), or add a speech language pack in Windows Settings > Time & language > Speech",
    read: async ({ run }) => {
      const a = await run("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens"]);
      const b = await run("reg", [
        "query",
        "HKLM\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices\\Tokens",
      ]);
      if (a.code !== 0 && b.code !== 0) return unknown("Windows did not list its voices");
      const count =
        (a.code === 0 ? countSubkeys(a.out) : 0) + (b.code === 0 ? countSubkeys(b.out) : 0);
      return count > 0
        ? { state: "on", found: `${count} Windows voice${count === 1 ? "" : "s"} installed` }
        : { state: "off", found: "No Windows speech voice is installed" };
    },
  },
  {
    id: "win-proxy",
    feature: "Updates and model downloads",
    settingsId: "proxy",
    fix: "Windows Settings > Network > Proxy: check the proxy if downloads fail",
    read: async ({ run }) => {
      const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
      const enabled = dword(await regValue(run, key, "ProxyEnable"));
      if (enabled === null) return unknown("Windows did not say whether a proxy is set");
      return {
        state: "on",
        found:
          enabled === 1 ? "A Windows proxy is set; FRIDAY follows it" : "No Windows proxy is set",
      };
    },
  },
  {
    id: "win-clipboard-history",
    feature: "Clipboard",
    settingsId: "clipboard",
    fix: "Optional: turn on Clipboard history in Windows Settings > System > Clipboard (FRIDAY reads the clipboard without it)",
    read: async ({ run }) => {
      const value = dword(
        await regValue(run, "HKCU\\Software\\Microsoft\\Clipboard", "EnableClipboardHistory"),
      );
      if (value === null) return unknown("Windows did not say whether clipboard history is on");
      return {
        state: "on",
        found: value === 1 ? "Clipboard history is on" : "Clipboard history is off (not needed)",
      };
    },
  },
  {
    id: "win-elevated-ui-limit",
    feature: "Controlling other windows",
    settingsId: "",
    fix: "FRIDAY runs as a standard app and never elevates itself, so it cannot drive a window that runs as administrator or the UAC prompt",
    read: async () =>
      unknown("A window that runs as administrator cannot be controlled by a standard app"),
  },
  {
    id: "win-screen-capture",
    feature: "Reading the screen",
    settingsId: "screenCapture",
    fix: "Protected windows, UAC and the secure desktop stay unread on purpose. Windows can also hide the capture border here",
    read: async () =>
      unknown("Windows has no switch for classic screen capture; protected windows stay black"),
  },
  {
    id: "win-loopback",
    feature: "The local kernel and MCP",
    settingsId: "",
    fix: "FRIDAY talks to its kernel only over 127.0.0.1, which Windows Firewall does not filter, and adds no firewall rule",
    read: async () =>
      unknown("Loopback traffic is not filtered by Windows Firewall (not measured on this PC)"),
  },
]);

/**
 * Every row, one probe each, run together. A probe that throws becomes `unknown`. Not Windows: [].
 * ctx: { execFile, platform, exe, root, run } (`run` replaces the execFile runner, for tests).
 */
async function collect(ctx = {}) {
  const platform = ctx.platform || process.platform;
  if (platform !== "win32") return [];
  const run = ctx.run || makeRunner(ctx.execFile || require("node:child_process").execFile);
  const base = { run, exe: ctx.exe || "", root: ctx.root || "" };
  const one = async (probe) => {
    let found;
    try {
      found = await probe.read(base);
    } catch {
      found = unknown("FRIDAY could not read this");
    }
    return {
      id: probe.id,
      feature: probe.feature,
      state: found.state,
      found: found.found,
      fix: found.state === "on" ? "" : probe.fix,
      settingsId: probe.settingsId,
    };
  };
  // A few at a time: each probe starts reg.exe or PowerShell, and fifteen processes at once is a load spike on a small PC.
  const rows = new Array(PROBES.length);
  let next = 0;
  const lane = async () => {
    while (next < PROBES.length) {
      const at = next;
      next += 1;
      rows[at] = await one(PROBES[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_AT_ONCE, PROBES.length) }, lane));
  return rows;
}

/** The Doctor row shape of scripts/doctor-probes.cjs: information only, never required, unknown is never a failure. */
function doctorRows(list) {
  return (Array.isArray(list) ? list : []).map((row) => ({
    id: row.id,
    name: `Windows: ${row.feature}`,
    group: "toolchain",
    phase: "owner",
    required: false,
    warn: true,
    info: true,
    ok: row.state !== "off",
    found: row.found,
    want: "allowed in Windows",
    ...(row.state === "on" ? {} : { fix: row.fix }),
  }));
}

/** The in-app Doctor rows: only what Windows says is off (a Warning with the fix); on and unknown stay out of the page. */
function appRows(list) {
  return (Array.isArray(list) ? list : [])
    .filter((row) => row.state === "off")
    .map((row) => ({
      id: row.id,
      label: `Windows: ${row.feature}`,
      group: "Hardware",
      status: "Warning",
      detail: `${row.found}. ${row.fix}.`,
      fix: row.fix,
      fixable: false,
    }));
}

/** One session's cached report: the first call reads, later calls reuse it, `refresh` reads again. */
function createReport(ctx = {}) {
  let pending = null;
  return {
    get({ refresh = false } = {}) {
      if (!pending || refresh) pending = collect(ctx);
      return pending;
    },
  };
}

module.exports = {
  SETTINGS_PAGES,
  PROBES,
  settingsPage,
  isSettingsPage,
  parseRegValue,
  countSubkeys,
  dword,
  firstByte,
  makeRunner,
  MAX_AT_ONCE,
  collect,
  doctorRows,
  appRows,
  createReport,
};

if (require.main === module) {
  const json = process.argv.includes("--json");
  collect({ exe: process.env.FRIDAY_EXE || "", root: process.env.FRIDAY_ROOT || "" }).then(
    (rows) => {
      if (json) return console.log(JSON.stringify(rows, null, 2));
      if (!rows.length) return console.log("Windows permissions: nothing to read on this system.");
      for (const row of rows) {
        console.log(`${row.state.toUpperCase().padEnd(8)} ${row.feature}: ${row.found}`);
        if (row.state !== "on") console.log(`         ${row.fix}`);
      }
    },
  );
}
