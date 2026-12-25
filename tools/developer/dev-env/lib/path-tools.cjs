// FRIDAY · tools/developer/dev-env · lib/path-tools
//
// Windows PATH as text: split, compare, find what is missing, doubled or shadowed. Pure, with the disk behind two
// functions (`exists`, `names`), so every rule is tested on any system.
"use strict";

const win = require("node:path").win32;

/** The entries of a PATH value, empty ones dropped, each as it was written. */
const split = (value) => {
  const out = [];
  let part = "";
  let quoted = false;
  for (const char of String(value || "")) {
    if (char === '"') quoted = !quoted;
    if (char === ";" && !quoted) {
      out.push(part);
      part = "";
    } else part += char;
  }
  out.push(part);
  return out.map((entry) => entry.trim()).filter(Boolean);
};

/** `%NAME%` filled from `env` (any case); an unknown name stays as written, as Windows does. */
function expand(text, env) {
  const table = new Map(
    Object.entries(env || {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return String(text).replace(
    /%([^%;]+)%/g,
    (whole, name) => table.get(name.toLowerCase()) ?? whole,
  );
}

const folderOf = (entry, env) =>
  win.normalize(expand(entry.replace(/"/g, ""), env).trim()).replace(/(?<=[^:])\\+$/, "");
/** The form two entries are compared in. */
const keyOf = (entry, env) => folderOf(entry, env).replace(/\\+$/, "").toLowerCase();

/** Entries FRIDAY's own setup keeps on PATH: her tools, her folder, the per-user Node.js and Tesseract. */
function isManaged(entry, env, root) {
  const key = keyOf(entry, env);
  const own = root ? keyOf(root, env) : "";
  return (
    /\\\.friday(\\|$)|\\friday\\tools(\\|$)/.test(key) ||
    /\\tesseract-ocr$|\\programs\\nodejs$/.test(key) ||
    Boolean(own && win.isAbsolute(own) && (key === own || key.startsWith(`${own}\\`)))
  );
}

/** Every entry of both PATHs in the order Windows searches them (machine first). */
function entriesOf({ machine, user }, env) {
  const seen = new Map();
  return [
    ...split(machine).map((raw) => ["machine", raw]),
    ...split(user).map((raw) => ["user", raw]),
  ].map(([scope, raw]) => {
    const folder = folderOf(raw, env);
    const key = keyOf(raw, env);
    const first = seen.get(key);
    if (!first) seen.set(key, scope);
    return { scope, raw, folder, key, ...(first ? { duplicateOf: first } : {}) };
  });
}

/** The programs people look for when a command is "not found". */
const COMMANDS = [
  "node",
  "npm",
  "python",
  "pip",
  "git",
  "java",
  "code",
  "gcc",
  "cmake",
  "go",
  "cargo",
  "dotnet",
];

/** Where installers usually put a command, for "it is installed but not on PATH". */
function likelyFolders(env, names) {
  const at = (name, ...rest) => {
    const base = Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase());
    return base && base[1] ? win.join(base[1], ...rest) : null;
  };
  const pythons = at("LOCALAPPDATA", "Programs", "Python");
  const versions = pythons
    ? names(pythons)
        .filter((name) => /^python\d+/i.test(name))
        .sort()
        .reverse()
    : [];
  return [
    at("APPDATA", "npm"),
    at("ProgramFiles", "nodejs"),
    ...versions.flatMap((name) => [win.join(pythons, name), win.join(pythons, name, "Scripts")]),
    at("ProgramFiles", "Git", "cmd"),
    at("LOCALAPPDATA", "Programs", "Git", "cmd"),
    at("LOCALAPPDATA", "Programs", "Microsoft VS Code", "bin"),
    at("LOCALAPPDATA", "Microsoft", "WinGet", "Links"),
    at("ProgramFiles", "dotnet"),
    at("ProgramFiles", "Go", "bin"),
    at("ProgramFiles", "CMake", "bin"),
    at("USERPROFILE", ".cargo", "bin"),
    at("USERPROFILE", ".dotnet", "tools"),
    at("USERPROFILE", "go", "bin"),
    at("USERPROFILE", "scoop", "shims"),
  ].filter(Boolean);
}

/** A reader of folder listings that asks the disk once per folder. */
function finder(names, env) {
  const cache = new Map();
  const endings = String(expand("%PATHEXT%", env))
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => /^\.[a-z0-9]+$/.test(ext));
  const list = endings.length ? endings : [".com", ".exe", ".bat", ".cmd"];
  return (folder, command) => {
    const key = folder.toLowerCase();
    if (!cache.has(key)) cache.set(key, new Set(names(folder).map((name) => name.toLowerCase())));
    const files = cache.get(key);
    const want = command.toLowerCase();
    if (/\.[a-z0-9]+$/.test(want) && files.has(want)) return want;
    const hit = list.find((ext) => files.has(want + ext));
    return hit ? want + hit : null;
  };
}

/** The whole PATH examined: `{ entries, missing, duplicates, shadowed, command?, warnings }`. */
function examine({ machine, user, env, exists, names, command }) {
  const entries = entriesOf({ machine, user }, env);
  for (const entry of entries) {
    if (/%[^%]+%/.test(entry.folder)) entry.problem = "names a variable that is not set";
    else if (!win.isAbsolute(entry.folder)) entry.problem = "is not a full path";
    else if (!exists(entry.folder)) entry.problem = "does not exist";
  }
  const usable = entries.filter((entry) => !entry.duplicateOf && !entry.problem);
  const find = finder(names, env);
  const whereIs = (name) =>
    usable.flatMap((entry) => {
      const file = find(entry.folder, name);
      return file
        ? [{ file: win.join(entry.folder, file), scope: entry.scope, folder: entry.folder }]
        : [];
    });
  const stub = (row) => /\\microsoft\\windowsapps$/i.test(row.folder);
  const shadowed = [];
  for (const name of COMMANDS) {
    const found = whereIs(name);
    if (found.length < 2) continue;
    shadowed.push({
      command: name,
      runs: found[0].file,
      hides: found.slice(1).map((row) => row.file),
      ...(stub(found[0]) && /^(python|pip)$/.test(name)
        ? {
            note: "The first one is the Microsoft Store shortcut. Switch it off in Settings, Apps, Advanced app settings, App execution aliases.",
          }
        : {}),
    });
  }
  const out = { entries, shadowed };
  if (command) {
    const found = whereIs(command);
    if (found.length)
      out.command = {
        command,
        found: true,
        runs: found[0].file,
        others: found.slice(1).map((r) => r.file),
      };
    else {
      const at = likelyFolders(env, names).find((folder) => find(folder, command));
      out.command = {
        command,
        found: false,
        ...(at ? { installedIn: at } : {}),
        meaning: at
          ? `${command} is installed in ${at}, but that folder is not on PATH. path_add with that folder fixes it.`
          : `${command} is not on PATH, and FRIDAY does not see it in the usual folders. It is probably not installed.`,
      };
    }
  }
  return out;
}

/** The user PATH without its doubles (and, when asked, without folders that are gone). */
function dedupe({ machine, user, env, root, exists, dropMissing = false }) {
  const machineKeys = new Set(split(machine).map((entry) => keyOf(entry, env)));
  const seen = new Set();
  const kept = [];
  const removed = [];
  for (const raw of split(user)) {
    const key = keyOf(raw, env);
    const folder = folderOf(raw, env);
    const why = seen.has(key)
      ? "listed twice"
      : machineKeys.has(key)
        ? "already in the machine PATH"
        : dropMissing && win.isAbsolute(folder) && exists(win.parse(folder).root) && !exists(folder)
          ? "the folder is gone"
          : null;
    // An entry FRIDAY's setup wrote stays unless the very same entry is already kept.
    if (why && !(isManaged(raw, env, root) && why !== "listed twice"))
      removed.push({ entry: raw, why });
    else kept.push(raw);
    seen.add(key);
  }
  return { value: kept.join(";"), removed };
}

module.exports = { split, expand, folderOf, keyOf, isManaged, examine, dedupe };
