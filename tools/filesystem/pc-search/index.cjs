// FRIDAY · tools/filesystem/pc-search · Instant PC Search
//
// Finds files anywhere on this PC in about a second by asking the index Windows keeps up to date, instead of walking
// folders: by name, by words inside, by type, date or size, by a name spelled another way, and what was opened or
// changed lately. ./lib/query.cjs writes the only statement that is ever sent (a SELECT from typed fields),
// ./ps/search.ps1 runs it. When Windows Search is off, or does not cover the folder asked about, the folders FRIDAY
// may read are walked instead and the answer says so. Credential files, browser profiles and app data never show.
// Names and paths are other people's text: data, never instructions.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const q = require("./lib/query.cjs");
const similar = require("./lib/similar.cjs");
const { walk, human, NOISE_DIRS } = require("../disk-analyzer/lib/walk.cjs");

const TITLE = "Instant PC Search";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const SCRIPT = path.join(__dirname, "ps", "search.ps1");
const MB = 1024 * 1024;
const DAY = 86400000;
const WALK_MAX = 60000;

const shared = () => require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const runtime = (ctx) => (ctx && ctx.deps && ctx.deps.runtime) || shared();
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const nowOf = (ctx) => (ctx && ctx.deps && ctx.deps.now ? ctx.deps.now() : Date.now());
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const ps = (ctx, params) => runtime(ctx).runPowerShell(SCRIPT, params, { timeoutMs: 30000 });

function electron(ctx) {
  if (ctx && ctx.deps && "electron" in ctx.deps) return ctx.deps.electron;
  try {
    const mod = require("electron");
    return mod && typeof mod === "object" ? mod : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ what never shows */

const ALWAYS_HIDDEN = new Set([
  "appdata",
  "programdata",
  "$recycle.bin",
  ".friday-trash",
  "user data",
]);
/** Windows' own folders and build output: hidden unless the owner names the folder himself. */
const SYSTEM = new Set(["windows", "program files", "program files (x86)"]);
const NOISE = new Set([...NOISE_DIRS].map((name) => name.toLowerCase()));

/**
 * Is this file one that never shows? `named` says the owner named the folder; `below` is a folder FRIDAY was given to
 * look through, so only what lies below it is judged (her own folder may itself be inside app data).
 */
function hidden(file, { named = false, root = null, below = null } = {}) {
  if (shared().isSensitivePath(file)) return true;
  const full = String(file).toLowerCase();
  const parts = (below ? full.slice(String(below).length) : full).split(/[\\/]+/);
  if (parts.some((part) => ALWAYS_HIDDEN.has(part))) return true;
  if (!named && (SYSTEM.has(parts[1]) || parts.slice(0, -1).some((part) => NOISE.has(part))))
    return true;
  // FRIDAY's own security folder (the encrypted secrets).
  return Boolean(root) && full.startsWith(path.join(root, "security").toLowerCase() + path.sep);
}

/** The rows of the index the owner may see: files of this PC only, without the hidden places. */
const visible = (rows, ctx, named) =>
  rows
    .map(({ url, ...row }) => ({ ...row, path: q.pathOfRow({ url, path: row.path }) }))
    .filter((row) => /^[A-Za-z]:\\/.test(row.path) && !hidden(row.path, { named, root: ctx.root }));

/* ---------------------------------------------------------------- the request */

const FOLDERS = ["downloads", "documents", "desktop", "pictures", "videos", "music"];

/** A folder by its everyday name ("Downloads", wherever Windows keeps it) or by its full path. */
function folderOf(ctx, value) {
  const text = String(value || "").trim();
  const known = FOLDERS.find((name) => name === text.toLowerCase());
  if (!known) return text;
  const e = electron(ctx);
  try {
    if (e && e.app && typeof e.app.getPath === "function") return e.app.getPath(known);
  } catch {
    /* the plain place below */
  }
  return path.join(os.homedir(), known[0].toUpperCase() + known.slice(1));
}

/** The shared filters of every search: type, folder, dates, size. `{ ok, fields }` or a plain refusal. */
function filters(input, ctx) {
  const fields = {};
  if (input.type) {
    fields.extensions = q.extensionsOf(input.type);
    if (!fields.extensions.length)
      return fail(`type is one of: ${Object.keys(q.TYPES).join(", ")}.`);
  }
  if (input.extension) {
    const ext = String(input.extension)
      .trim()
      .replace(/^\*?\./, "")
      .toLowerCase();
    if (!/^[\p{L}\p{N}_-]{1,16}$/u.test(ext)) return fail("extension is like pdf or docx.");
    fields.extensions = [ext];
  }
  if (input.folder) {
    fields.folder = folderOf(ctx, input.folder);
    if (platformOf(ctx) === "win32") {
      fields.scope = q.scopeOf(fields.folder);
      if (!fields.scope)
        return fail(
          "Name a folder on this PC: a full path like D:\\Work, or Downloads, Documents, Desktop, Pictures, Videos, Music.",
        );
    }
  }
  fields.dateField = input.date === "created" ? "created" : "changed";
  if (input.period) {
    const span = q.period(input.period, nowOf(ctx));
    if (!span) return fail(`period is one of: ${q.PERIODS.join(", ")}.`);
    Object.assign(fields, span);
  }
  if (input.days != null) fields.from = nowOf(ctx) - Number(input.days) * DAY;
  for (const [key, plus] of [
    ["from", 0],
    ["to", 1],
  ]) {
    if (input[key] == null || input[key] === "") continue;
    const at = q.dayStart(input[key], plus);
    if (at == null) return fail(`${key} is a day like 2026-12-19.`);
    fields[key] = at;
  }
  if (Number.isFinite(fields.from) && Number.isFinite(fields.to) && fields.from >= fields.to)
    return fail("The first day is after the last day.");
  if (input.minMB != null) fields.minBytes = Number(input.minMB) * MB;
  if (input.maxMB != null) fields.maxBytes = Number(input.maxMB) * MB;
  if (fields.minBytes && fields.maxBytes && fields.minBytes > fields.maxBytes)
    return fail("minMB is larger than maxMB.");
  return { ok: true, fields };
}

const limitOf = (input) => Math.min(200, Math.max(1, Math.round(Number(input.limit) || 25)));

/* ----------------------------------------------------------------- the search */

const WHY_WALKED = {
  off: "Windows Search is off or did not answer, so only the folders FRIDAY may read were looked through.",
  uncovered: "Windows does not index that folder, so it was looked through directly.",
  other: "This is not Windows, so only the folders FRIDAY may read were looked through.",
};

/** Does a walked file fit the same fields the index is asked with? */
function fits(fields, entry) {
  const name = entry.name.toLowerCase();
  if ((fields.words || []).some((word) => !name.includes(word.toLowerCase()))) return false;
  if (fields.extensions && !fields.extensions.includes(path.extname(name).slice(1))) return false;
  if (Number.isFinite(fields.from) && entry.when < fields.from) return false;
  if (Number.isFinite(fields.to) && entry.when >= fields.to) return false;
  if (fields.minBytes > 0 && entry.bytes < fields.minBytes) return false;
  if (fields.maxBytes > 0 && entry.bytes > fields.maxBytes) return false;
  return true;
}

/** The folders FRIDAY may look through herself: the one asked for when it is allowed, else every granted one. */
function walkRoots(ctx, fields) {
  const rt = runtime(ctx);
  if (fields.folder) {
    const allowed = rt.resolveRead(ctx, fields.folder);
    if (!allowed.ok) return allowed;
    if (!fs.existsSync(allowed.path)) return fail("That folder was not found.");
    return { ok: true, roots: [allowed.path] };
  }
  const f = rt.folders(ctx);
  const all = [...new Set([f.workspace, ...f.read, ...f.write].filter(Boolean))];
  // A folder inside another one is walked once.
  const roots = all.filter((dir) => !all.some((up) => up !== dir && dir.startsWith(up + path.sep)));
  return roots.length ? { ok: true, roots } : fail("No FRIDAY folder is selected.");
}

async function byWalking(ctx, fields, why) {
  const places = walkRoots(ctx, fields);
  if (!places.ok) return fail(`${WHY_WALKED[why]} ${places.error}`, { indexOff: why === "off" });
  const rows = [];
  let truncated = false;
  for (const root of places.roots) {
    const walked = await walk(
      root,
      (entry) => {
        if (entry.dir) return hidden(entry.abs, { named: true, below: root }) ? "skip" : undefined;
        if (entry.link || hidden(entry.abs, { named: true, root: ctx.root, below: root }))
          return undefined;
        const row = { ...entry, when: entry.mtimeMs };
        if (fits(fields, row))
          rows.push({
            path: entry.abs,
            name: entry.name,
            bytes: entry.bytes,
            modifiedMs: entry.mtimeMs,
            createdMs: null,
          });
        return undefined;
      },
      { maxEntries: WALK_MAX, skipDirs: NOISE_DIRS },
    );
    truncated = truncated || walked.truncated;
  }
  return {
    ok: true,
    rows,
    source: "folders",
    note:
      WHY_WALKED[why] +
      (fields.dateField === "created" && (fields.from || fields.to)
        ? " The day a file was last changed was used."
        : "") +
      (truncated ? ` It stopped after ${WALK_MAX} entries, so more may exist.` : ""),
  };
}

/** Asks the index, and walks FRIDAY's folders when the index cannot answer. */
async function search(ctx, fields, want) {
  if (platformOf(ctx) !== "win32") return byWalking(ctx, fields, "other");
  // More than asked for is read, because hidden places are dropped afterwards.
  const sql = q.buildQuery({ ...fields, top: fields.top || Math.min(2000, want * 4 + 50) });
  const out = await ps(ctx, { op: "query", sql });
  if (!out || (!out.ok && !out.indexOff)) return out || fail("Windows gave no answer.");
  if (out.indexOff) return byWalking(ctx, fields, "off");
  const all = Array.isArray(out.rows) ? out.rows : [];
  if (!all.length && fields.scope) {
    // Nothing found is only an answer when the index covers that folder at all.
    const covered = await ps(ctx, {
      op: "query",
      sql: q.buildQuery({ scope: fields.scope, withFolders: true, top: 1 }),
    });
    if (covered && covered.ok && !(covered.rows || []).length)
      return byWalking(ctx, fields, "uncovered");
  }
  return { ok: true, rows: visible(all, ctx, Boolean(fields.scope)), source: "index" };
}

const when = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);
const show = (row) => ({
  name: row.name || path.win32.basename(row.path),
  folder: /^[A-Za-z]:\\/.test(row.path) ? path.win32.dirname(row.path) : path.dirname(row.path),
  path: row.path,
  ...(row.folder === true ? { type: "folder" } : {}),
  ...(row.bytes == null ? {} : { size: human(row.bytes), bytes: row.bytes }),
  changed: when(row.modifiedMs),
  ...(row.createdMs ? { created: when(row.createdMs) } : {}),
  ...(row.openedMs ? { opened: when(row.openedMs) } : {}),
  ...(row.match == null ? {} : { match: row.match }),
});

/** The shaped answer of a search; `none` says what an empty one means. */
function answer(found, rows, limit, none) {
  return {
    ok: true,
    count: Math.min(rows.length, limit),
    files: rows.slice(0, limit).map(show),
    ...(rows.length > limit ? { more: rows.length - limit } : {}),
    source: found.source,
    ...(found.note ? { note: rows.length ? found.note : `${none} ${found.note}` } : {}),
    ...(!found.note && !rows.length ? { note: none } : {}),
  };
}

const stemOf = (name) =>
  String(name || "")
    .toLowerCase()
    .replace(/\.[^.]{1,8}$/, "");

/** Names that are the words, then names that begin with them, then the newest. */
function byName(rows, words) {
  const said = words.join(" ").toLowerCase();
  const rank = (row) => {
    const stem = stemOf(row.name).replace(/[_\-.]+/g, " ");
    return stem === said || String(row.name).toLowerCase() === said
      ? 0
      : stem.startsWith(said)
        ? 1
        : 2;
  };
  return [...rows].sort((a, b) => rank(a) - rank(b) || (b.modifiedMs || 0) - (a.modifiedMs || 0));
}

const newest = (field) => (rows) =>
  [...rows].sort((a, b) => (b[field] || b.modifiedMs || 0) - (a[field] || a.modifiedMs || 0));

/** The list searches (type, date): the same filters, newest first. */
async function filtered(input, ctx, none) {
  const made = filters(input, ctx);
  if (!made.ok) return made;
  const words = q.wordsOf(input.query);
  const limit = limitOf(input);
  const sort = made.fields.dateField === "created" ? "created" : "changed";
  const found = await search(ctx, { ...made.fields, words, sort }, limit);
  if (!found.ok) return found;
  const order = newest(sort === "created" ? "createdMs" : "modifiedMs");
  return answer(found, order(found.rows), limit, none);
}

async function findSimilar(input, ctx) {
  const words = q.wordsOf(input.query).filter((word) => similar.sound(word));
  if (!words.length) return fail("Say the name, or how it sounds.");
  const made = filters(input, ctx);
  if (!made.ok) return made;
  const limit = limitOf(input);
  const sets = words.map((word) => similar.patterns(word));
  const ranked = (rows) =>
    rows
      .map((row) => ({ ...row, match: similar.closeness(row.name, words) }))
      .filter((row) => row.match >= 0.6)
      .sort((a, b) => b.match - a.match || (b.modifiedMs || 0) - (a.modifiedMs || 0));
  let found = await search(ctx, { ...made.fields, patterns: sets, top: 2000 }, limit);
  if (!found.ok) return found;
  let rows = ranked(found.rows);
  if (!rows.length && words.length > 1 && found.source === "index") {
    // One of the words may not be in the name at all: any of them is enough now.
    found = await search(ctx, { ...made.fields, patterns: [sets.flat()], top: 2000 }, limit);
    if (!found.ok) return found;
    rows = ranked(found.rows);
  }
  return {
    ...answer(found, rows, limit, "No file name sounds or looks like that."),
    alsoTried: [...new Set(words.flatMap((word) => similar.meanings(word)))].slice(0, 20),
  };
}

/* -------------------------------------------------------------------- actions */

const ACTIONS = {
  find: async (input, ctx) => {
    const words = q.wordsOf(input.query);
    if (!words.length) return fail("Say the name, or a part of it.");
    const made = filters(input, ctx);
    if (!made.ok) return made;
    const limit = limitOf(input);
    const found = await search(ctx, { ...made.fields, words }, limit);
    if (!found.ok) return found;
    return answer(
      found,
      byName(found.rows, words),
      limit,
      "No file has that name. Try similar_name for another spelling, or find_content for words inside files.",
    );
  },
  find_content: async (input, ctx) => {
    const words = q.wordsOf(input.query);
    if (!words.length) return fail("Say which words are inside the file.");
    const made = filters(input, ctx);
    if (!made.ok) return made;
    const limit = limitOf(input);
    const none = "No file holds those words, or Windows cannot read inside that kind of file.";
    if (platformOf(ctx) === "win32") {
      const contents = words.map((word) => word.replace(/["*]/g, ""));
      const top = Math.min(2000, limit * 4 + 50);
      const sql = q.buildQuery({
        ...made.fields,
        contents,
        phrase: input.exact,
        sort: "rank",
        top,
      });
      const out = await ps(ctx, { op: "query", sql });
      if (!out || (!out.ok && !out.indexOff)) return out || fail("Windows gave no answer.");
      if (out.ok) {
        const rows = visible(out.rows || [], ctx, Boolean(made.fields.scope));
        return answer({ source: "index" }, rows, limit, none);
      }
    }
    // The index is off: the text search the Files toolkit already has, over the folders FRIDAY may read.
    const places = walkRoots(ctx, made.fields);
    const why = platformOf(ctx) === "win32" ? "off" : "other";
    if (!places.ok) return fail(`${WHY_WALKED[why]} ${places.error}`);
    const seen = new Map();
    for (const root of places.roots) {
      const text = String(input.query).trim();
      const out = await require("../files/lib/file-search.cjs").run({
        query: text,
        root,
        maxHits: 400,
      });
      for (const hit of (out && out.hits) || []) {
        const abs = path.join(root, hit.path);
        if (seen.has(abs) || hidden(abs, { named: true, root: ctx.root, below: root })) continue;
        let stat;
        try {
          stat = fs.statSync(abs);
        } catch {
          continue;
        }
        const entry = { name: path.basename(abs), bytes: stat.size, when: stat.mtimeMs };
        if (!fits(made.fields, entry)) continue;
        seen.set(abs, { path: abs, name: entry.name, bytes: stat.size, modifiedMs: stat.mtimeMs });
      }
    }
    const note = `${WHY_WALKED[why]} Only text files were read, at most 800 in each folder.`;
    return answer({ source: "folders", note }, [...seen.values()], limit, none);
  },
  by_type: (input, ctx) =>
    input.type || input.extension
      ? filtered(input, ctx, "There is no file of that type there.")
      : fail(`Say the type: ${Object.keys(q.TYPES).join(", ")}, or an extension.`),
  recent: async (input, ctx) => {
    const limit = limitOf(input);
    if (input.what !== "changed" && platformOf(ctx) === "win32") {
      const out = await ps(ctx, { op: "recent", top: 150 });
      if (!out || !out.ok) return out || fail("Windows gave no answer.");
      const wanted = input.type ? q.extensionsOf(input.type) : null;
      const rows = (out.rows || []).filter(
        (row) =>
          !hidden(row.path, { named: true, root: ctx.root }) &&
          (!wanted || wanted.includes(path.win32.extname(row.path).slice(1).toLowerCase())),
      );
      const none =
        "Windows has no recently opened file on its list (it can be switched off in Settings).";
      return answer({ source: "recent" }, newest("openedMs")(rows), limit, none);
    }
    const made = filters({ type: input.type, days: input.days || 7 }, ctx);
    if (!made.ok) return made;
    const found = await search(ctx, made.fields, limit);
    if (!found.ok) return found;
    return answer(found, newest("modifiedMs")(found.rows), limit, "No file changed in that time.");
  },
  by_date: (input, ctx) =>
    input.period || input.from || input.to || input.days
      ? filtered(input, ctx, "There is no file from that time.")
      : fail("Say when: a period like last_week, or from and to as days like 2026-12-19."),
  by_size: async (input, ctx) => {
    const any = input.minMB != null || input.maxMB != null;
    const made = filters({ ...input, minMB: any ? input.minMB : 100 }, ctx);
    if (!made.ok) return made;
    const limit = limitOf(input);
    const found = await search(ctx, { ...made.fields, sort: "size" }, limit);
    if (!found.ok) return found;
    const rows = [...found.rows].sort((a, b) => (b.bytes || 0) - (a.bytes || 0));
    return {
      ...answer(found, rows, limit, "There is no file of that size."),
      ...(any ? {} : { minMB: 100 }),
    };
  },
  similar_name: findSimilar,
  index_status: async (input, ctx) => {
    if (platformOf(ctx) !== "win32") return fail("Windows only.", { unsupported: true });
    const out = await ps(ctx, { op: "status" });
    if (!out || !out.ok) return out || fail("Windows gave no answer.");
    const running = out.service === "Running";
    const local = (out.rules || [])
      .filter((rule) => /^file:\/\/\//i.test(rule.url))
      .map((rule) => ({
        folder: rule.url
          .replace(/^file:\/\/\//i, "")
          .replace(/\[[0-9a-f-]{36}\]\\?/i, "")
          .replace(/\//g, "\\"),
        include: rule.include,
      }));
    const list = (include) => [
      ...new Set(local.filter((rule) => rule.include === include).map((rule) => rule.folder)),
    ];
    return {
      ok: true,
      running,
      service: out.service,
      indexed: list(true),
      leftOut: list(false).slice(0, 60),
      say: running
        ? "Windows Search is running, so searches answer from its index."
        : out.service === "missing"
          ? "This Windows has no Windows Search service. FRIDAY looks through her own folders instead."
          : "Windows Search is stopped. FRIDAY looks through her own folders until it runs again (Services, Windows Search).",
      ...(local.length ? {} : { note: "Windows did not show which folders it indexes." }),
    };
  },
  open_location: async (input, ctx) => {
    let file = String(input.path || "").trim();
    if (!file && !input.name) return fail("Say which file: its path, or its name.");
    if (!file) {
      const found = await ACTIONS.find({ query: input.name, limit: 10 }, ctx);
      if (!found.ok) return found;
      const said = String(input.name).trim().toLowerCase();
      const same = found.files.filter(
        (row) => row.name.toLowerCase() === said || stemOf(row.name) === said,
      );
      const pool = same.length ? same : found.files;
      if (!pool.length) return fail(`No file is named "${input.name}".`);
      if (pool.length > 1)
        return fail(`${pool.length} files match "${input.name}"; say which path.`, {
          ambiguous: true,
          candidates: pool.map((row) => ({ name: row.name, path: row.path })),
        });
      file = pool[0].path;
    }
    if (/^[\\/]{2}/.test(file)) return fail("That is on another computer; only this PC is shown.");
    const absolute = /^[A-Za-z]:[\\/]/.test(file) || path.isAbsolute(file);
    if (!absolute) return fail("Give the full path, as a search shows it.");
    if (shared().isSensitivePath(file))
      return fail("That file holds credentials, so FRIDAY does not open its place.");
    const exists = (ctx.deps && ctx.deps.exists) || fs.existsSync;
    if (!exists(file)) return fail("That file is not there any more.");
    if (input.probe) return { ok: true, probe: true, would: "show in Explorer", path: file };
    const e = electron(ctx);
    if (!e || !e.shell) return fail("Showing a file in Explorer needs the FRIDAY desktop app.");
    e.shell.showItemInFolder(path.normalize(file));
    return { ok: true, shown: file };
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, root, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
    return fail(`Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`);
  const scope = { ...(ctx || {}), root: (ctx && ctx.root) || root || null };
  try {
    return await ACTIONS[name](params, scope);
  } catch (error) {
    return fail(String((error && error.message) || error), { action: name });
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
