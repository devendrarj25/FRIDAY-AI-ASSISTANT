/**
 * FRIDAY · owner sense feed (main process).
 *
 * Subscribes only to switches that are on. Off means no listener and no poll.
 * Folder changes stay on the existing workspace watcher. Clipboard text is
 * redacted and is not read while a password manager is in front.
 * The Windows title poll is unverified until it runs on the owner's PC.
 */
const clipboard = require("./clipboard-history.cjs");

const fs = require("node:fs");
const path = require("node:path");

/** Files a browser is still writing, and what Windows itself keeps in a folder. */
const HALF_FILE =
  /\.(?:crdownload|part|partial|tmp|download|opdownload)$|^(?:desktop\.ini|thumbs\.db|~\$.*|\..*)$/i;
/** A download counts as finished when its size stood still this long. */
const SETTLE_MS = 1500;
const SETTLE_TRIES = 40;

/** Caption only. No keys, no pixels. */
const FOREGROUND_TITLE_SCRIPT =
  'Add-Type -TypeDefinition \'using System; using System.Text; using System.Runtime.InteropServices; public class FridayForeground { [DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, StringBuilder s, int n); public static string Title() { var b = new StringBuilder(256); GetWindowText(GetForegroundWindow(), b, 256); return b.ToString(); } }\'; [FridayForeground]::Title()';

function defaultRun(script) {
  const { execFileSync } = require("node:child_process");
  return execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    timeout: 1500,
    windowsHide: true,
    encoding: "utf8",
  });
}

/**
 * The caption of the window in front. `run` and `platform` are injectable so a
 * test never reads the real desktop; off Windows, or on any error, it is "".
 */
function readForegroundTitle(run = defaultRun, platform = process.platform) {
  if (platform !== "win32") return "";
  try {
    return String(run(FOREGROUND_TITLE_SCRIPT) || "")
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, 120);
  } catch {
    return "";
  }
}

/** The same read without blocking the main process: the PowerShell start-up (a few hundred ms) runs beside it. */
function defaultRunAsync(script) {
  return new Promise((resolve, reject) => {
    require("node:child_process").execFile(
      "powershell.exe",
      ["-NoProfile", "-Command", script],
      { timeout: 1500, windowsHide: true, encoding: "utf8" },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
  });
}

let titleRead = null;
let titleReadAt = 0;
let titlePending = false;
/**
 * The caption of the window in front, read without a synchronous spawn. The foreground poll and the clipboard poll share
 * one read: a read that is under a second old, or still running (however long it has run), answers both, so a slow
 * PowerShell start never stacks a second process beside the first. Off Windows, or on any error, it is "".
 */
async function readForegroundTitleAsync(runAsync = defaultRunAsync, platform = process.platform) {
  if (platform !== "win32") return "";
  const shared = runAsync === defaultRunAsync;
  if (shared && titleRead && (titlePending || Date.now() - titleReadAt < 1000)) return titleRead;
  const read = (async () => {
    try {
      return String((await runAsync(FOREGROUND_TITLE_SCRIPT)) || "")
        .replace(/[\r\n]+/g, " ")
        .trim()
        .slice(0, 120);
    } catch {
      return "";
    }
  })();
  if (shared) {
    titleRead = read;
    titleReadAt = Date.now();
    titlePending = true;
    void read.then(() => {
      if (titleRead === read) {
        titlePending = false;
        titleReadAt = Date.now();
      }
    });
  }
  return read;
}

function splitFolders(field) {
  return String(field || "")
    .split(/[\n,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

const watchedFolders = (toggles, fields) =>
  toggles.senseFolder === true ? String(fields.senseFolders || "") : "";

function createSenseFeed(deps = {}) {
  let live = false;
  const attached = [];
  const intervalIds = [];
  const power = deps.powerMonitor || null;
  let downloads = null;
  let applied = "";
  const settling = new Map();
  const state = {
    awayAt: 0,
    meeting: null,
    lastTitle: "",
    lastClip: "",
    lastOnline: null,
    lastIdle: false,
    lastCalendar: "",
  };

  function now() {
    return typeof deps.now === "function" ? Number(deps.now()) || 0 : 0;
  }

  function emit(raw) {
    if (!live || !raw) return;
    try {
      if (typeof deps.emit === "function") deps.emit(raw);
    } catch {
      /* one bad listener must not kill the feed */
    }
  }

  /** One event for the plugins that is no sense of its own (she came back, a download, a meeting). */
  function tell(hook, payload) {
    if (!live) return;
    try {
      deps.event?.(hook, payload);
    } catch {
      /* one bad listener must not kill the feed */
    }
  }

  /** A new file in Downloads, told once it is whole: its size stood still. Names and sizes only, nothing is opened. */
  function settle(folder, name, known, before = -1, tries = 0) {
    const wait = setTimeout(async () => {
      settling.delete(name);
      if (!live) return;
      let stat = null;
      try {
        stat = await fs.promises.lstat(path.join(folder, name));
      } catch {
        known.delete(name);
        return;
      }
      if (!stat.isFile()) return;
      if (stat.size !== before || stat.size === 0) {
        if (tries < SETTLE_TRIES) settle(folder, name, known, stat.size, tries + 1);
        // Still growing (or an empty place holder): its next change is looked at again.
        else known.delete(name);
        return;
      }
      tell("on-download", {
        name,
        ext: path.extname(name).slice(1).toLowerCase(),
        bytes: stat.size,
        path: path.join(folder, name),
        at: now(),
      });
      emit({ sense: "downloads", at: now(), text: name, path: path.join(folder, name) });
    }, deps.settleMs || SETTLE_MS);
    wait.unref?.();
    settling.set(name, wait);
  }

  async function watchDownloads() {
    const folder = String(deps.downloadsDir?.() || "");
    if (!folder) return;
    const mine = {};
    downloads = mine;
    let known;
    try {
      known = new Set(await fs.promises.readdir(folder));
    } catch {
      return;
    }
    if (downloads !== mine) return;
    try {
      const watcher = fs.watch(folder, { persistent: false }, (kind, file) => {
        const name = String(file || "");
        if (!name || HALF_FILE.test(name) || settling.has(name)) return;
        if (known.has(name)) {
          // One that was deleted is new again when it is downloaded a second time.
          if (kind === "rename")
            fs.promises.lstat(path.join(folder, name)).catch((error) => {
              if (error?.code === "ENOENT") known.delete(name);
            });
          return;
        }
        known.add(name);
        settle(folder, name, known);
      });
      watcher.on("error", () => watcher.close());
      mine.close = () => watcher.close();
    } catch {
      /* a folder that cannot be watched tells nothing */
    }
  }

  /** Is a call or meeting on? Asked every half minute while its switch is on. */
  async function lookForMeeting() {
    let seen;
    try {
      seen = await deps.meeting?.();
    } catch {
      return;
    }
    if (!live || !seen || seen.ok === false) return;
    if (seen.meeting && !state.meeting) {
      state.meeting = { at: now(), app: String(seen.app || "") };
      tell("on-meeting-start", { app: state.meeting.app, at: state.meeting.at });
    } else if (!seen.meeting && state.meeting) {
      const { at, app } = state.meeting;
      state.meeting = null;
      tell("on-meeting-end", { app, ms: now() - at, at: now() });
    }
  }

  function arm(ms, fn) {
    if (typeof deps.schedule === "function") {
      deps.schedule(ms, fn);
      return;
    }
    intervalIds.push(setInterval(fn, ms));
  }

  function listen(event, fn) {
    if (!power || typeof power.on !== "function") return;
    power.on(event, fn);
    attached.push([event, fn]);
  }

  function stop() {
    live = false;
    if (power && typeof power.removeListener === "function") {
      for (const [event, fn] of attached) {
        try {
          power.removeListener(event, fn);
        } catch {
          /* already gone */
        }
      }
    }
    attached.length = 0;
    for (const id of intervalIds) clearInterval(id);
    intervalIds.length = 0;
    state.lastTitle = "";
    state.lastClip = "";
    state.lastOnline = null;
    state.lastIdle = false;
    state.lastCalendar = "";
    state.awayAt = 0;
    state.meeting = null;
    downloads?.close?.();
    downloads = null;
    for (const wait of settling.values()) clearTimeout(wait);
    settling.clear();
    if (typeof deps.watchFolders === "function") {
      try {
        deps.watchFolders([]);
      } catch {
        /* the workspace watcher stays on its last list */
      }
    }
  }

  function apply(toggles = {}, fields = {}) {
    // Every saved setting comes through here: only a change of a sense starts them again.
    const choice = JSON.stringify([
      Object.keys(toggles)
        .filter((key) => (key.startsWith("sense") || key === "repoWatch") && toggles[key] === true)
        .sort(),
      watchedFolders(toggles, fields),
    ]);
    if (live && choice === applied) return;
    stop();
    applied = choice;
    live = true;
    const on = (key) => toggles[key] === true;

    if (on("senseLock")) {
      listen("lock-screen", () => emit({ sense: "lock", at: now(), text: "locked" }));
      listen("unlock-screen", () => emit({ sense: "lock", at: now(), text: "unlocked" }));
    }
    if (on("sensePower")) {
      listen("suspend", () => emit({ sense: "power", at: now(), text: "suspend" }));
      listen("resume", () => emit({ sense: "power", at: now(), text: "resume" }));
      listen("on-battery", () => emit({ sense: "power", at: now(), text: "battery" }));
      listen("on-ac", () => emit({ sense: "power", at: now(), text: "ac" }));
    }
    if (on("senseForeground")) {
      arm(deps.foregroundMs || 5000, async () => {
        let title = "";
        try {
          const reader = deps.foregroundTitle || readForegroundTitleAsync;
          title = String((await reader()) || "");
        } catch {
          title = "";
        }
        title = title
          .replace(/[\r\n]+/g, " ")
          .trim()
          .slice(0, 120);
        if (!title || title === state.lastTitle) return;
        state.lastTitle = title;
        emit({ sense: "foreground", at: now(), text: title });
      });
    }
    if (on("senseNetwork")) {
      arm(deps.networkMs || 10000, () => {
        let online = false;
        try {
          online = Boolean(typeof deps.online === "function" ? deps.online() : false);
        } catch {
          online = false;
        }
        if (state.lastOnline === online) return;
        state.lastOnline = online;
        emit({ sense: "network", at: now(), text: online ? "online" : "offline" });
      });
    }
    if (on("senseIdle")) {
      arm(deps.idleMs || 15000, () => {
        let idle = false;
        try {
          idle = Boolean(typeof deps.idle === "function" ? deps.idle() : false);
        } catch {
          idle = false;
        }
        if (idle === state.lastIdle) return;
        state.lastIdle = idle;
        if (!idle) {
          tell("on-return", { at: now(), awayMs: now() - state.awayAt });
          emit({ sense: "idle", at: now(), text: "back" });
          return;
        }
        state.awayAt = now();
        tell("on-away", { at: state.awayAt });
        emit({ sense: "idle", at: now(), text: "idle" });
      });
    }
    if (on("senseClipboard")) {
      arm(deps.clipboardMs || 15000, async () => {
        let title = "";
        try {
          const reader = deps.foregroundTitle || readForegroundTitleAsync;
          title = String((await reader()) || "");
        } catch {
          title = "";
        }
        if (clipboard.blockedSource(title)) return;
        let text = "";
        try {
          text =
            typeof deps.readClipboard === "function"
              ? String((await deps.readClipboard()) ?? "")
              : "";
        } catch {
          text = "";
        }
        const peeked = clipboard.peek({ text, sourceApp: title });
        if (!peeked || peeked.text === state.lastClip) return;
        state.lastClip = peeked.text;
        emit({ sense: "clipboard", at: now(), text: peeked.text });
        if (typeof deps.noteClip === "function") {
          try {
            deps.noteClip(peeked.text, now());
          } catch {
            /* history is optional */
          }
        }
      });
    }
    if (on("senseDownloads")) void watchDownloads();
    if (on("senseMeeting")) {
      void lookForMeeting();
      arm(deps.meetingMs || 30000, lookForMeeting);
    }
    if (on("senseCalendar")) {
      arm(deps.calendarMs || 60000, () => {
        let titles = [];
        try {
          const value = typeof deps.calendarTitles === "function" ? deps.calendarTitles() : [];
          titles = Array.isArray(value) ? value : [];
        } catch {
          titles = [];
        }
        const text = titles
          .map((line) =>
            String(line || "")
              .replace(/\s+/g, " ")
              .trim(),
          )
          .filter(Boolean)
          .slice(0, 3)
          .join("; ")
          .slice(0, 240);
        if (!text || text === state.lastCalendar) return;
        state.lastCalendar = text;
        emit({ sense: "calendar", at: now(), text });
      });
    }
    if (typeof deps.watchFolders === "function") {
      try {
        deps.watchFolders(on("senseFolder") ? splitFolders(fields.senseFolders) : []);
      } catch {
        /* the workspace watcher stays on its last list */
      }
    }
  }

  return { apply, stop, inMeeting: () => state.meeting !== null };
}

module.exports = {
  createSenseFeed,
  readForegroundTitle,
  readForegroundTitleAsync,
  FOREGROUND_TITLE_SCRIPT,
  splitFolders,
};
