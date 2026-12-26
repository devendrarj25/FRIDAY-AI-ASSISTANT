// FRIDAY · tools/applications/work-setups · lib/setups
//
// The saved setups (<workspace>/config/work-setups.json) and every decision about an item that needs no Windows: what
// a word names (a link, a folder, a file, a program), what may never be in a setup, which open window belongs to which
// item, and where a window goes when the monitor it was on is gone. Pure apart from the store, so the tests run it on
// any machine.
const fs = require("node:fs");
const path = require("node:path");
const z = require("../../window-layout/lib/zones.cjs");

const STORE = path.join("config", "work-setups.json");
const EXPORT_KIND = "friday-work-setups";
const MAX_SETUPS = 100;
const MAX_ITEMS = 40;
const win = path.win32;

/* -------------------------------------------------------------------- names */

/** A setup's name in any script: letters (with their marks), digits, spaces and . _ - ' &. */
const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'&-]{0,47}$/u;
function cleanName(value) {
  const name = String(value || "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim();
  return NAME.test(name) && name !== "__proto__" ? name : null;
}
const fold = (text) =>
  String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .trim();

/** The setup a request names: the same name in any case, else the only one that holds it. */
function findSetup(setups, value) {
  const wanted = fold(value).replace(/\s+(setup|set up|workspace)$/, "");
  const names = Object.keys(setups);
  if (!wanted) return { ok: false, error: "Say which setup." };
  const same = names.find((name) => fold(name) === wanted || fold(name) === fold(value));
  if (same) return { ok: true, name: same, setup: setups[same] };
  const part = names.filter((name) => fold(name).includes(wanted));
  if (part.length === 1) return { ok: true, name: part[0], setup: setups[part[0]] };
  if (part.length > 1)
    return {
      ok: false,
      ambiguous: true,
      error: `More than one setup matches "${value}": ${part.join(", ")}. Say which.`,
    };
  return {
    ok: false,
    error: names.length
      ? `No setup is named "${value}". Saved: ${names.join(", ")}.`
      : "No work setup is saved yet. Open what you need and say: save this as a work setup.",
  };
}

/* -------------------------------------------------------------------- store */

/** The saved setups. A file that is there but cannot be read is an error, never an empty list that a save writes over. */
function readStore(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, STORE), "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return { ok: true, setups: {} };
    return { ok: false, error: `The saved setups could not be read (${error.code || error}).` };
  }
  try {
    const data = JSON.parse(text);
    if (data && data.setups && typeof data.setups === "object" && !Array.isArray(data.setups))
      return { ok: true, setups: { ...data.setups } };
  } catch {
    /* said below */
  }
  return {
    ok: false,
    error: `The saved setups are damaged, so nothing was changed. The file is ${STORE.replace(/\\/g, "/")} in FRIDAY's folder; a good older copy is next to it (.bak).`,
  };
}

/* -------------------------------------------------------------------- items */

/** Programs that run whatever text they are given. They may open bare, as a terminal, never with arguments. */
const SHELLS =
  /^(cmd|powershell|powershell_ise|pwsh|wt|windowsterminal|bash|wsl|python\d*(\.\d+)?|pythonw|py|node|deno|bun|perl|ruby|java|javaw|explorer|ftp|ssh|putty)$/i;
/** Windows' own script and install hosts: no place in a setup at all. */
const HOSTS =
  /^(wscript|cscript|mshta|rundll32|regsvr32|msiexec|reg|regedit|regedt32|schtasks|sc|net|certutil|bitsadmin|wmic|forfiles|conhost|msbuild|installutil|regasm|regsvcs|diskpart|bcdedit|vssadmin|shutdown|format|runas|consent|control|odbcconf|cmstp|hh)$/i;
/** Files that run when they are opened. */
const RUNS =
  /\.(bat|cmd|com|cpl|scr|pif|ps1|ps1xml|psm1|psd1|psc1|vbs|vbe|vb|js|jse|mjs|ws|wsf|wsc|wsh|hta|msi|msp|mst|msix|appx|appinstaller|msc|reg|inf|scf|url|jar|py|pyw|pyz|pyc|gadget|application|appref-ms|chm|settingcontent-ms|library-ms|search-ms|diagcab|iso|img|vhd|vhdx|exe|lnk)$/i;
/** Browser switches that hand the browser, and every signed-in site in it, to other programs. */
const OPEN_BROWSER =
  /^--?(remote-debugging|remote-allow|load-extension|disable-web-security|no-sandbox)/i;

const programName = (target) => win.basename(String(target || "")).replace(/\.(exe|lnk)$/i, "");
const hasControl = (text) => /[\u0000-\u001f\u007f]/.test(text);

function localPath(value) {
  const text = String(value || "").trim();
  if (!/^[A-Za-z]:[\\/]/.test(text) || hasControl(text) || /[*?"<>|]/.test(text)) return null;
  if (text.slice(2).includes(":")) return null; // a second colon names a hidden stream
  return win.normalize(text);
}

function webAddress(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password)
    return null;
  return url.toString();
}

/** Why this item may not be in a setup, or "". `sensitive` is the runtime's credential-file check. */
function refusal(item, sensitive = () => false) {
  if (!item || typeof item !== "object") return "It is not an item.";
  if (item.kind === "link")
    return webAddress(item.target) ? "" : "Only a web address (http or https) without a password.";
  if (item.kind === "folder" || item.kind === "file") {
    if (!localPath(item.target)) return "Only a full path on this PC, like D:\\Work.";
    if (sensitive(item.target)) return "That holds credentials, so a setup never opens it.";
    if (item.kind === "file" && RUNS.test(item.target))
      return "That file runs when it is opened, so it cannot be opened as a document.";
    return "";
  }
  if (item.kind !== "app") return "It is not an app, a folder, a file or a link.";
  const args = item.args || [];
  if (!Array.isArray(args) || args.length > 20) return "At most 20 arguments.";
  if (args.some((arg) => typeof arg !== "string" || arg.length > 1000 || hasControl(arg)))
    return "An argument is one line of plain text, up to 1000 characters.";
  if (args.some((arg) => OPEN_BROWSER.test(arg)))
    return "That argument would open the browser up to other programs.";
  if (item.target) {
    if (!localPath(item.target) || !/\.(exe|lnk)$/i.test(item.target))
      return "A program is a full path to its .exe, or to a shortcut.";
    if (args.length && /\.lnk$/i.test(item.target))
      return "Arguments need the program's own .exe path.";
    const name = programName(item.runs || item.target);
    if (HOSTS.test(name)) return `${name} runs scripts or changes Windows, so it is not started.`;
    const extra = args.length || String(item.runsArgs || "").trim();
    if (SHELLS.test(name) && extra)
      return `${name} would run whatever its arguments say, so it is only opened without any.`;
    return "";
  }
  if (!item.appId || typeof item.appId !== "string" || item.appId.length > 300)
    return "It names no program.";
  if (hasControl(item.appId) || /["/]/.test(item.appId) || item.appId.includes(".."))
    return "It names no program.";
  if (HOSTS.test(programName(item.appId))) return "That runs scripts or changes Windows.";
  return args.length ? "Arguments need the program's own .exe path." : "";
}

const FOLDER_NAMES = ["downloads", "documents", "desktop", "pictures", "videos", "music"];
const SITE =
  /^(www\.[\w-]+(\.[\w-]+)+|[\w-]+(\.[\w-]+)*\.(com|in|org|net|io|dev|ai|co|app|edu|gov))(\/\S*)?$/i;

/** What a word in a list names: `{ kind, target }`, or `{ kind: "app", name }` when it has to be looked up. */
function classify(text, { stat = fs.statSync, knownFolder = () => null } = {}) {
  const said = String(text || "").trim();
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(said)) {
    const url = webAddress(said);
    return url
      ? { kind: "link", target: url, label: new URL(url).hostname }
      : { error: "Only a web address (http or https) without a password." };
  }
  if (/^[\\/]{2}/.test(said))
    return { error: "That is on another computer; use a folder of this PC." };
  if (/^[A-Za-z]:/.test(said)) {
    const target = localPath(said);
    if (!target) return { error: "That is not a full path on this PC." };
    let found;
    try {
      found = stat(target);
    } catch {
      return { error: `${target} was not found.` };
    }
    const label = win.basename(target) || target;
    if (found.isDirectory()) return { kind: "folder", target, label };
    if (/\.(exe|lnk)$/i.test(target))
      return { kind: "app", target, label: programName(target), process: programName(target) };
    return { kind: "file", target, label };
  }
  const folder = FOLDER_NAMES.find((name) => name === said.toLowerCase());
  if (folder && knownFolder(folder))
    return { kind: "folder", target: knownFolder(folder), label: said };
  if (SITE.test(said)) {
    const url = webAddress(`https://${said}`);
    if (url) return { kind: "link", target: url, label: new URL(url).hostname };
  }
  if (!said || said.length > 120 || hasControl(said))
    return { error: "Say an app, a folder, a file or a link." };
  return { kind: "app", name: said };
}

/** The Start menu app a word names: the same name, then the only one that begins with it or holds it. */
function matchApp(apps, name) {
  const wanted = fold(name);
  const rows = (apps || []).filter((app) => app && app.name && app.appId);
  const tries = [
    (app) => fold(app.name) === wanted,
    (app) => fold(app.name).startsWith(wanted),
    (app) =>
      fold(app.name)
        .split(/[^\p{L}\p{M}\p{N}]+/u)
        .includes(wanted) || fold(app.name).includes(wanted),
  ];
  for (const test of tries) {
    const hits = rows.filter(test);
    const names = [...new Set(hits.map((app) => app.name))];
    if (names.length === 1) return { ok: true, app: hits[0] };
    if (names.length > 1)
      return { ok: false, error: `"${name}" matches ${names.slice(0, 6).join(", ")}. Say which.` };
  }
  return { ok: false, error: `No app named "${name}" is on the Start menu. Give its .exe path.` };
}

/** The same thing twice in one list (or the item an edit names). */
const keyOf = (item) =>
  `${item.kind}|${fold(item.target || item.appId)}|${(item.args || []).join("\u0001")}`;

function mergeItems(old, next) {
  const out = [...old];
  for (const item of next) {
    const at = out.findIndex((entry) => keyOf(entry) === keyOf(item));
    if (at < 0) out.push(item);
  }
  return out;
}

/** Drops the items a list of words names (by label, target or program). `{ items, missing }`. */
function removeItems(items, words) {
  let left = [...items];
  const missing = [];
  for (const word of words) {
    const wanted = fold(word);
    const next = left.filter(
      (item) =>
        ![item.label, item.target, item.process, item.appId].some(
          (value) => fold(value) === wanted,
        ),
    );
    if (next.length === left.length) missing.push(word);
    left = next;
  }
  return { items: left, missing };
}

/* ------------------------------------------------------------------ windows */

const FRAME = "applicationframehost";
/** Does this open window belong to the item? `window.appId` and `window.folder` are there when they were asked for. */
function owns(item, window) {
  const proc = fold(window.process);
  if (item.kind === "folder")
    return (
      Boolean(window.folder) && fold(window.folder) === fold(item.target).replace(/(?<!:)\\$/, "")
    );
  if (item.kind !== "app") return false;
  if (item.appId && window.appId) return fold(item.appId) === fold(window.appId);
  return Boolean(item.process) && fold(item.process) !== FRAME && fold(item.process) === proc;
}

/** Each item with the open windows that are its own: as many as it saved (at least one), the same title first. */
function pairItems(items, windows) {
  const free = [...(windows || [])];
  const take = (test) => {
    const at = free.findIndex(test);
    return at < 0 ? null : free.splice(at, 1)[0];
  };
  const wanted = items.map((item) => ({
    item,
    slots: (item.windows && item.windows.length ? item.windows : [null]).map((saved) => ({
      saved,
      window: null,
    })),
  }));
  for (const { item, slots } of wanted)
    for (const slot of slots)
      if (slot.saved) slot.window = take((w) => owns(item, w) && w.title === slot.saved.title);
  for (const { item, slots } of wanted)
    for (const slot of slots) if (!slot.window) slot.window = take((w) => owns(item, w));
  return wanted.map(({ item, slots }) => ({
    item,
    slots,
    others: free.filter((w) => owns(item, w)),
  }));
}

/** The items a set of open windows makes, one per program or folder, each with its windows' places. */
function itemsFromWindows(windows, { self = [] } = {}) {
  const items = [];
  const skipped = [];
  const own = new Set(self.map(fold));
  for (const [index, window] of windows.entries()) {
    const proc = fold(window.process);
    if (own.has(proc)) continue;
    const place = z.snapshot([window])[0];
    const saved = { title: place.title, rect: place.rect, state: place.state };
    // A minimized window has no real place: it is remembered as minimized only.
    if (place.state === "minimized") delete saved.rect;
    let item;
    if (window.folder)
      item = {
        kind: "folder",
        target: window.folder,
        label: win.basename(window.folder) || window.folder,
      };
    else if (proc === "explorer") {
      if (window.title !== "Program Manager")
        skipped.push({ title: window.title, why: "not a folder on this PC" });
      continue;
    } else if (window.appId && (proc === FRAME || /\\windowsapps\\/i.test(window.path || "")))
      item = {
        kind: "app",
        appId: window.appId,
        label: window.title.split(" - ").pop() || window.process,
        process: window.process,
      };
    else if (window.path && /\.exe$/i.test(window.path))
      item = {
        kind: "app",
        target: win.normalize(window.path),
        label: window.process,
        process: window.process,
      };
    else {
      skipped.push({ title: window.title, why: "Windows does not say which program it is" });
      continue;
    }
    const why = refusal(item);
    if (why) {
      skipped.push({ title: window.title, why });
      continue;
    }
    const same = items.find((entry) => keyOf(entry.item) === keyOf(item));
    if (same) same.item.windows.push(saved);
    else items.push({ index, item: { ...item, windows: [saved] } });
  }
  return { items: items.map((entry) => entry.item).slice(0, MAX_ITEMS), skipped };
}

/** Where a saved window goes now: its own place, or the middle of the main monitor when that place is off screen. */
function placeFor(rect, monitors) {
  if (!rect || !monitors.length) return rect ? { rect, moved: false } : null;
  const x = rect.x + rect.width / 2;
  const y = rect.y + Math.min(40, rect.height / 2);
  const seen = monitors.some((m) => x >= m.left && x < m.right && y >= m.top && y < m.bottom);
  if (seen) return { rect, moved: false };
  const work = z.workArea(monitors.find((m) => m.primary) || monitors[0]);
  const width = Math.min(rect.width, work.width);
  const height = Math.min(rect.height, work.height);
  return {
    rect: {
      x: work.x + Math.round((work.width - width) / 2),
      y: work.y + Math.round((work.height - height) / 2),
      width,
      height,
    },
    moved: true,
  };
}

const near = (a, b, by = 30) =>
  ["x", "y", "width", "height"].every((key) => Math.abs(a[key] - b[key]) <= by);

/* ------------------------------------------------------------ export, import */

const number = (value) => (Number.isFinite(value) ? Math.round(value) : null);
/** One item with known fields only (a file from outside may hold anything). */
function tidyItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const text = (value, max) =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
  const windows = (Array.isArray(raw.windows) ? raw.windows : []).slice(0, 12).map((entry) => {
    const r = entry && entry.rect;
    const rect = r && {
      x: number(r.x),
      y: number(r.y),
      width: number(r.width),
      height: number(r.height),
    };
    const whole = rect && Object.values(rect).every((n) => n !== null && Math.abs(n) < 100000);
    return {
      title: text(entry && entry.title, 300) || "",
      ...(whole && rect.width >= 50 && rect.height >= 50 ? { rect } : {}),
      state: ["minimized", "maximized"].includes(entry && entry.state) ? entry.state : "normal",
    };
  });
  const item = {
    kind: raw.kind,
    target: text(raw.target, 2000),
    appId: text(raw.appId, 300),
    label: text(raw.label, 200),
    process: text(raw.process, 100),
    ...(Array.isArray(raw.args) && raw.args.length ? { args: raw.args.map(String) } : {}),
    windows,
  };
  item.label = item.label || win.basename(item.target || item.appId || "") || "item";
  return JSON.parse(JSON.stringify(item));
}

/** What a setup sets besides what it opens, known fields only: FRIDAY quiet or not, the sound, which model answers. */
function tidyParts(raw) {
  const from = raw && typeof raw === "object" ? raw : {};
  const volume = Number(from.volume);
  const model = typeof from.model === "string" ? from.model.trim().slice(0, 200) : "";
  return {
    ...(typeof from.quiet === "boolean" ? { quiet: from.quiet } : {}),
    ...(from.volume != null && Number.isFinite(volume)
      ? { volume: Math.min(100, Math.max(0, Math.round(volume))) }
      : {}),
    ...(model && !hasControl(model) ? { model } : {}),
  };
}

const ITEM_WORD = { app: "app", folder: "folder", file: "file", link: "link" };
/** An item as the owner reads it. */
const show = (item) => ({
  what: ITEM_WORD[item.kind],
  name: item.label,
  opens: item.target || `${item.appId} (Start menu app)`,
  ...(item.args && item.args.length ? { arguments: item.args } : {}),
  ...(item.windows && item.windows.length
    ? {
        windows: item.windows.map((w) =>
          w.rect ? { state: w.state, ...w.rect } : { state: w.state || "normal" },
        ),
      }
    : {}),
});

module.exports = {
  STORE,
  EXPORT_KIND,
  MAX_SETUPS,
  MAX_ITEMS,
  FRAME,
  cleanName,
  findSetup,
  readStore,
  refusal,
  classify,
  matchApp,
  mergeItems,
  removeItems,
  owns,
  pairItems,
  itemsFromWindows,
  placeFor,
  near,
  tidyItem,
  tidyParts,
  show,
  programName,
  z,
};
