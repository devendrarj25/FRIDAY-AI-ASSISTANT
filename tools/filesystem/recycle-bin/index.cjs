// FRIDAY · tools/filesystem/recycle-bin · Recycle Bin
//
// What was deleted on this PC and how to get it back: list, search and size the Windows Recycle Bin, restore items to
// where they were (never over a file that is there), and remove only the old ones for good. FRIDAY's own copies (what
// she deleted, and the file as it was before she wrote over it) are listed and restored the same way. ./lib/bin.cjs
// reads the bin on disk, so no answer hangs on the Windows language; ./ps/bin.ps1 only tells the user's SID and
// redraws the icon. Removing for good is exec and off, and answers with the count and size before it does anything.
const fs = require("node:fs");
const path = require("node:path");
const bin = require("./lib/bin.cjs");
const backups = require("./lib/backups.cjs");
const { human } = require("../disk-analyzer/lib/walk.cjs");

const TITLE = "Recycle Bin";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const SCRIPT = path.join(__dirname, "ps", "bin.ps1");
const DAY = 86400000;
/** Items deleted together (a selection of several files) carry times this close to each other. */
const TOGETHER_MS = 2000;

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const nowOf = (ctx) => (ctx && ctx.deps && ctx.deps.now ? ctx.deps.now() : Date.now());
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const reason = (error) => {
  const code = error && error.code;
  if (code === "EBUSY" || code === "EPERM" || code === "EACCES")
    return "Windows would not allow it: another program holds it, or the folder needs administrator rights.";
  if (code === "ENOSPC") return "There is not enough free space.";
  return String((error && error.message) || error).slice(0, 200);
};

let knownSid = null;

/** The user's bin folder of every drive: `[{ drive, dir }]`. Tests hand their own list in ctx.deps.bins. */
async function binFolders(ctx) {
  if (ctx && ctx.deps && ctx.deps.bins) return { ok: true, folders: ctx.deps.bins };
  if (platformOf(ctx) !== "win32") return fail("Windows only.", { unsupported: true });
  if (!knownSid) {
    const out = await runtime(ctx).runPowerShell(SCRIPT, { op: "sid" }, { timeoutMs: 20000 });
    if (!out || !out.ok) return out || fail("Windows gave no answer.");
    if (!/^S-1-[\d-]+$/.test(String(out.sid || "")))
      return fail("Windows did not say which user is signed in.");
    knownSid = out.sid;
  }
  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZAB".split("");
  const found = await Promise.all(
    letters.map(async (letter) => {
      const dir = `${letter}:\\$Recycle.Bin\\${knownSid}`;
      // A sleeping network drive may take long to say no: three seconds each, all at once.
      const there = await Promise.race([
        fs.promises.access(dir).then(
          () => true,
          () => false,
        ),
        new Promise((resolve) => setTimeout(resolve, 3000, false)),
      ]);
      return there ? { drive: `${letter}:`, dir } : null;
    }),
  );
  return { ok: true, folders: found.filter(Boolean) };
}

async function load(ctx, drive) {
  const places = await binFolders(ctx);
  if (!places.ok) return places;
  const wanted = drive ? `${String(drive).trim()[0] || ""}:`.toUpperCase() : null;
  const items = [];
  const problems = [];
  let unreadable = 0;
  for (const place of places.folders) {
    if (wanted && place.drive.toUpperCase() !== wanted) continue;
    const read = bin.readBin(place.drive, place.dir);
    if (read.error) problems.push(`${place.drive} could not be read (${read.error}).`);
    unreadable += read.unreadable;
    items.push(...read.items);
  }
  items.sort((a, b) => b.deletedMs - a.deletedMs || a.id.localeCompare(b.id));
  return { ok: true, items, unreadable, problems };
}

const when = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const row = (item) => ({
  id: item.id,
  name: item.name,
  from: item.folder,
  type: item.kind,
  size: human(item.bytes),
  bytes: item.bytes,
  deletedAt: when(item.deletedMs),
});
const totalOf = (items) => items.reduce((sum, item) => sum + item.bytes, 0);
const notes = (loaded) => ({
  ...(loaded.problems.length ? { problems: loaded.problems } : {}),
  ...(loaded.unreadable
    ? { note: `${loaded.unreadable} entries in the bin could not be read and are not counted.` }
    : {}),
});

const fold = (text) =>
  String(text || "")
    .normalize("NFKC")
    .toLowerCase();

/** Every word of the query is in the name, or in the folder it came from. */
function matching(items, query) {
  const wanted = fold(query).split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    const name = fold(item.name);
    const all = `${name} ${fold(item.folder)}`;
    return wanted.every((word) => all.includes(word)) && wanted.some((word) => name.includes(word));
  });
}

const clampLimit = (value, fallback) =>
  Math.min(500, Math.max(1, Math.round(Number(value) || fallback)));

/** Does a Windows path lie in a folder the owner keeps read-only? */
function inReadOnly(ctx, target) {
  const rt = runtime(ctx);
  const list = typeof rt.folders === "function" ? rt.folders(ctx).readOnly || [] : [];
  const low = target.toLowerCase();
  return list.some((dir) => {
    const base = String(dir)
      .toLowerCase()
      .replace(/[\\/]+$/, "");
    return low === base || low.startsWith(`${base}\\`) || low.startsWith(`${base}/`);
  });
}

async function refresh(ctx) {
  if (ctx && ctx.deps && ctx.deps.bins) return;
  // Only the icon: a failure here changes nothing about what was done.
  await runtime(ctx)
    .runPowerShell(SCRIPT, { op: "refresh" }, { timeoutMs: 15000 })
    .catch(() => null);
}

/** Restores the chosen items one by one, and says for each where it is now. */
async function putBack(ctx, items, input) {
  let folder = null;
  if (input.to) {
    const allowed = runtime(ctx).resolveWrite(ctx, input.to);
    if (!allowed.ok) return allowed;
    if (fs.existsSync(allowed.path) && !fs.statSync(allowed.path).isDirectory())
      return fail("to is a folder, and that is a file.");
    folder = allowed.path;
  }
  const placeOf = (ctx && ctx.deps && ctx.deps.placeOf) || ((windowsPath) => windowsPath);
  const plan = items.map((item) => ({
    item,
    wanted: folder ? path.join(folder, item.name) : placeOf(item.originalPath),
  }));
  if (input.probe)
    return {
      ok: true,
      probe: true,
      would: "restore",
      items: plan.map((entry) => ({ name: entry.item.name, to: entry.wanted })),
    };
  const restored = [];
  const failed = [];
  for (const { item, wanted } of plan) {
    try {
      if (!folder && inReadOnly(ctx, item.originalPath))
        throw new Error("That folder is kept read-only. Name another folder (to).");
      const target = bin.freeName(wanted, item.kind === "file");
      await bin.moveTo(item.content, target);
      await fs.promises.rm(item.record, { force: true });
      restored.push({
        name: item.name,
        to: target,
        ...(target === wanted
          ? {}
          : { renamed: true, note: "A file with that name was there, so it got a new name." }),
      });
    } catch (error) {
      failed.push({ id: item.id, name: item.name, error: reason(error) });
    }
  }
  if (restored.length) await refresh(ctx);
  return {
    ok: !failed.length,
    restored: restored.length,
    items: restored,
    ...(failed.length
      ? {
          failed,
          error: `${failed
            .map((f) => `${f.name}: ${f.error}`)
            .join(" ")
            .slice(0, 400)}`,
        }
      : {}),
  };
}

/** Removes a list for good, after the count and size were shown and `confirm` came back. */
async function wipe(ctx, items, input, what) {
  const bytes = totalOf(items);
  if (!items.length) return { ok: true, removed: 0, note: `There is nothing ${what} to remove.` };
  const shown = {
    count: items.length,
    size: human(bytes),
    bytes,
    oldest: when(Math.min(...items.map((item) => item.deletedMs))),
    newest: when(Math.max(...items.map((item) => item.deletedMs))),
    examples: items.slice(0, 10).map((item) => item.name),
  };
  if (input.probe) return { ok: true, probe: true, would: "remove for good", ...shown };
  if (input.confirm !== true)
    return {
      ok: true,
      removed: 0,
      needsConfirm: true,
      ...shown,
      note: `Nothing was removed yet. ${items.length} item(s), ${human(bytes)}, would be gone for good. Run it again with confirm to do it.`,
    };
  let removed = 0;
  let freed = 0;
  const failed = [];
  for (const item of items) {
    try {
      await bin.erase(item);
      removed += 1;
      freed += item.bytes;
    } catch (error) {
      failed.push({ name: item.name, error: reason(error) });
    }
  }
  if (removed) await refresh(ctx);
  return {
    ok: !failed.length,
    removed,
    freed: human(freed),
    freedBytes: freed,
    permanent: true,
    ...(failed.length
      ? { failed: failed.slice(0, 50), error: `${failed.length} item(s) could not be removed.` }
      : {}),
  };
}

const needRoot = (input) =>
  input.root ? null : fail("No FRIDAY folder is selected, so there are no copies to show.");

const KINDS = {
  deleted: "deleted by FRIDAY",
  "before-write": "as it was before FRIDAY wrote over it",
  "before-replace": "as it was before a search and replace",
};
const backupRow = (entry) => ({
  id: entry.id,
  name: entry.name,
  what: KINDS[entry.kind],
  type: entry.type,
  ...(entry.bytes == null ? {} : { size: human(entry.bytes), bytes: entry.bytes }),
  keptAt: when(entry.at),
  from: entry.from,
  ...(entry.below ? { below: entry.below } : {}),
});

function findBackup(rows, input) {
  if (input.id) {
    const wanted = String(input.id).replace(/\\/g, "/");
    const hit = rows.find((entry) => entry.id === wanted);
    return hit ? { ok: true, entry: hit } : fail(`FRIDAY has no copy with the id ${input.id}.`);
  }
  const wanted = fold(input.name).trim();
  if (!wanted) return fail("Say which copy: its name, or its id from friday_backups.");
  let hits = rows.filter((entry) => fold(entry.name) === wanted);
  if (!hits.length) hits = rows.filter((entry) => fold(entry.name).includes(wanted));
  if (!hits.length) return fail(`FRIDAY keeps no copy of "${input.name}".`);
  // Copies of one file differ only by time: the newest is meant. Different names are asked.
  if (new Set(hits.map((entry) => fold(entry.name))).size > 1)
    return fail(`More than one kept file matches "${input.name}"; say which.`, {
      ambiguous: true,
      candidates: hits.slice(0, 10).map(backupRow),
    });
  return { ok: true, entry: hits[0], others: hits.length - 1 };
}

const ACTIONS = {
  list: async (input, ctx) => {
    const loaded = await load(ctx, input.drive);
    if (!loaded.ok) return loaded;
    const shown = loaded.items.slice(0, clampLimit(input.limit, 50));
    return {
      ok: true,
      count: loaded.items.length,
      size: human(totalOf(loaded.items)),
      items: shown.map(row),
      ...(shown.length < loaded.items.length ? { more: loaded.items.length - shown.length } : {}),
      ...(loaded.items.length ? {} : { empty: true }),
      ...notes(loaded),
    };
  },
  search: async (input, ctx) => {
    const loaded = await load(ctx, input.drive);
    if (!loaded.ok) return loaded;
    if (!String(input.query || "").trim()) return fail("Say what to look for in the bin.");
    const since = input.days ? nowOf(ctx) - Number(input.days) * DAY : -Infinity;
    const hits = matching(loaded.items, input.query).filter((item) => item.deletedMs >= since);
    return {
      ok: true,
      query: input.query,
      count: hits.length,
      items: hits.slice(0, clampLimit(input.limit, 50)).map(row),
      ...(hits.length ? {} : { note: "Nothing in the Recycle Bin matches that." }),
      ...notes(loaded),
    };
  },
  size: async (input, ctx) => {
    const loaded = await load(ctx, input.drive);
    if (!loaded.ok) return loaded;
    const before = input.olderThanDays ? nowOf(ctx) - Number(input.olderThanDays) * DAY : Infinity;
    const items = loaded.items.filter((item) => item.deletedMs < before);
    const drives = [...new Set(items.map((item) => item.drive))].sort().map((drive) => {
      const own = items.filter((item) => item.drive === drive);
      return { drive, count: own.length, size: human(totalOf(own)), bytes: totalOf(own) };
    });
    return {
      ok: true,
      count: items.length,
      size: human(totalOf(items)),
      bytes: totalOf(items),
      drives,
      ...(input.olderThanDays ? { olderThanDays: Number(input.olderThanDays) } : {}),
      oldest: items.length ? when(items[items.length - 1].deletedMs) : null,
      ...notes(loaded),
    };
  },
  restore: async (input, ctx) => {
    const ids = Array.isArray(input.ids) ? input.ids.map(String).filter(Boolean) : [];
    const name = String(input.name || "").trim();
    if (!ids.length && !name) return fail("Say which item: its name, or its ids from the list.");
    const loaded = await load(ctx);
    if (!loaded.ok) return loaded;
    if (ids.length) {
      const items = ids.map((id) => loaded.items.find((item) => item.id === id));
      const gone = ids.filter((_id, i) => !items[i]);
      if (gone.length) return fail(`Not in the Recycle Bin any more: ${gone.join(", ")}.`);
      return putBack(ctx, [...new Set(items)], input);
    }
    let hits = loaded.items.filter((item) => fold(item.name) === fold(name));
    if (!hits.length) hits = matching(loaded.items, name);
    if (!hits.length) return fail(`"${name}" is not in the Recycle Bin.`);
    if (hits.length > 1 && input.all !== true)
      return fail(`${hits.length} items match "${name}". Say which (ids), or say all.`, {
        ambiguous: true,
        candidates: hits.slice(0, 20).map(row),
      });
    return putBack(ctx, hits, input);
  },
  restore_last: async (input, ctx) => {
    const loaded = await load(ctx);
    if (!loaded.ok) return loaded;
    if (!loaded.items.length)
      return fail("The Recycle Bin is empty, so there is nothing to restore.");
    const newest = loaded.items[0];
    const batch = loaded.items.filter((item) => newest.deletedMs - item.deletedMs <= TOGETHER_MS);
    const out = await putBack(ctx, input.together === true ? batch : [newest], input);
    if (input.together !== true && batch.length > 1)
      out.alsoDeletedThen = batch.slice(1, 21).map(row);
    return out;
  },
  friday_backups: async (input) => {
    const missing = needRoot(input);
    if (missing) return missing;
    let rows = backups.listBackups(input.root);
    if (input.query)
      rows = rows.filter((entry) => fold(entry.name).includes(fold(input.query).trim()));
    const shown = rows.slice(0, clampLimit(input.limit, 50));
    return {
      ok: true,
      count: rows.length,
      backups: shown.map(backupRow),
      ...(rows.length ? {} : { note: "FRIDAY keeps no copy that fits." }),
    };
  },
  restore_backup: async (input, ctx) => {
    const missing = needRoot(input);
    if (missing) return missing;
    const found = findBackup(backups.listBackups(input.root), input);
    if (!found.ok) return found;
    const { entry } = found;
    const rt = runtime(ctx);
    const known = Boolean(input.to || entry.from);
    let wanted = input.to || entry.from || path.join(input.root, "Restored", entry.name);
    if (!path.isAbsolute(wanted)) wanted = path.join(input.root, wanted);
    if (
      input.to &&
      (/[\\/]$/.test(input.to) || (fs.existsSync(wanted) && fs.statSync(wanted).isDirectory()))
    )
      wanted = path.join(wanted, entry.name);
    const scope = ctx.root || ctx.folders ? ctx : { ...ctx, root: input.root };
    const allowed = rt.resolveWrite(scope, wanted);
    if (!allowed.ok) return allowed;
    const there = fs.existsSync(allowed.path);
    if (
      input.replace === true &&
      there &&
      (entry.type !== "file" || !fs.statSync(allowed.path).isFile())
    )
      return fail("Only a file can be replaced; restore it without replace.");
    const over = input.replace === true && there;
    const target = over ? allowed.path : bin.freeName(allowed.path, entry.type === "file");
    if (input.probe)
      return { ok: true, probe: true, would: "restore", name: entry.name, to: target };
    let saved = null;
    if (over) {
      // The file that is there now is kept first, so this restore can be taken back too.
      const at = new Date(nowOf(ctx));
      const two = (n) => String(n).padStart(2, "0");
      const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
      const folder = path.join(input.root, backups.TRASH, backups.BEFORE);
      fs.mkdirSync(folder, { recursive: true });
      const base = path.basename(target);
      let keep = path.join(folder, `${stamp}-${base}`);
      for (let n = 2; fs.existsSync(keep); n += 1)
        keep = path.join(folder, `${stamp}-${n}-${base}`);
      fs.copyFileSync(target, keep, fs.constants.COPYFILE_EXCL);
      saved = path.relative(input.root, keep).replace(/\\/g, "/");
      require(path.join(ELECTRON, "safe-write.cjs")).copyFileWithRetry(entry.abs, target);
    } else if (entry.kind === "deleted") await bin.moveTo(entry.abs, target);
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(entry.abs, target, fs.constants.COPYFILE_EXCL);
    }
    return {
      ok: true,
      name: entry.name,
      to: target,
      keptAt: when(entry.at),
      ...(over ? { replaced: true, previousKeptAs: saved } : {}),
      ...(known ? {} : { note: "Where it was is not recorded, so it is in the Restored folder." }),
      ...(found.others ? { olderCopies: found.others } : {}),
    };
  },
  empty_old: async (input, ctx) => {
    const days = Number(input.days);
    if (!Number.isInteger(days) || days < 1) return fail("days is a whole number, 1 or more.");
    const loaded = await load(ctx, input.drive);
    if (!loaded.ok) return loaded;
    const before = nowOf(ctx) - days * DAY;
    const old = loaded.items.filter((item) => item.deletedMs < before);
    return { days, ...(await wipe(ctx, old, input, `older than ${days} days`)) };
  },
  empty_all: async (input, ctx) => {
    const loaded = await load(ctx, input.drive);
    if (!loaded.ok) return loaded;
    return { ...notes(loaded), ...(await wipe(ctx, loaded.items, input, "in the Recycle Bin")) };
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
    return fail(`Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`);
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return fail(reason(error), { action: name });
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
