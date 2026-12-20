// FRIDAY · tools/filesystem/disk-analyzer · Disk Space Analyzer
//
// Where the space went: drives, the biggest folders and files, old files, space by type, empty folders and the
// temp and browser-cache folders (sizes only). Recycling goes to the Recycle Bin (Electron shell.trashItem), so
// it can be restored, and asks first. Folder rules come from electron/toolkit-runtime.cjs; tests pass a stand-in
// runtime (and trashItem) as the third argument.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { walk, human, DEFAULT_MAX } = require("./lib/walk.cjs");

const TITLE = "Disk Space Analyzer";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const runtime = () => require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const DAY = 24 * 60 * 60 * 1000;

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const scope = (params, ctx) => ({
  ...ctx,
  root: params.root || null,
  workspace: params.root || null,
  folders: ctx.folders || (ctx.services && ctx.services.folders) || null,
});
const capNote = (walked) =>
  walked.truncated
    ? `Stopped after ${DEFAULT_MAX.toLocaleString("en-US")} entries, so the numbers are a lower bound.`
    : undefined;
const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

async function folderOf(rt, c, p) {
  const res = await rt.resolveRead(c, p == null || p === "" ? "." : String(p));
  if (!res || res.ok === false)
    return { error: (res && res.error) || "That folder is outside FRIDAY's folders." };
  try {
    if (!fs.statSync(res.path).isDirectory()) return { error: "That is a file, not a folder." };
  } catch {
    return { error: "That folder was not found." };
  }
  return { dir: res.path };
}

/** The Recycle Bin: the runtime stand-in's trashItem in tests, Electron's shell in the app. */
function trasher(rt) {
  if (rt && typeof rt.trashItem === "function") return rt.trashItem;
  try {
    const electron = require("electron");
    if (
      electron &&
      typeof electron === "object" &&
      electron.shell &&
      typeof electron.shell.trashItem === "function"
    )
      return (p) => electron.shell.trashItem(p);
  } catch {
    /* not inside the app */
  }
  return null;
}

const statfsTimed = (p, ms = 3000) =>
  Promise.race([
    fs.promises.statfs(p),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);

/* ------------------------------------------------------------------ actions */

async function drives() {
  const roots =
    process.platform === "win32"
      ? "CDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((l) => `${l}:\\`)
      : [...new Set(["/", os.homedir(), os.tmpdir()])];
  // Every letter is asked at once, so a slow network drive costs its 3 s timeout once, not once per letter.
  const answers = await Promise.all(
    roots.map((root) =>
      statfsTimed(root).then(
        (st) => ({ root, st }),
        () => null,
      ),
    ),
  );
  const list = [];
  for (const answer of answers) {
    if (!answer) continue; // no drive at that letter, or it did not answer in time
    const { root, st } = answer;
    const total = st.blocks * st.bsize;
    const free = st.bavail * st.bsize;
    if (!total) continue;
    list.push({
      drive: root,
      totalBytes: total,
      freeBytes: free,
      usedBytes: total - free,
      usedPercent: Math.round(((total - free) / total) * 1000) / 10,
      total: human(total),
      free: human(free),
    });
  }
  const seen = new Set();
  const unique = list.filter((d) => {
    const key = `${d.totalBytes}:${d.freeBytes}`;
    if (process.platform !== "win32" && seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ok: true, count: unique.length, drives: unique };
}

async function folderSizes(rt, c, p) {
  const target = await folderOf(rt, c, p.path);
  if (target.error) return fail(target.error);
  const depth = clampInt(p.depth, 1, 4, 1);
  const top = clampInt(p.top, 1, 100, 20);
  const sizes = new Map();
  let total = 0;
  let files = 0;
  const walked = await walk(target.dir, (entry) => {
    if (entry.link) return undefined;
    if (entry.dir) {
      if (entry.depth <= depth && !sizes.has(entry.rel))
        sizes.set(entry.rel, { bytes: 0, files: 0 });
      return undefined;
    }
    total += entry.bytes;
    files += 1;
    const parts = entry.rel.split("/");
    for (let d = 1; d <= Math.min(depth, parts.length - 1); d += 1) {
      const key = parts.slice(0, d).join("/");
      const row = sizes.get(key) || { bytes: 0, files: 0 };
      row.bytes += entry.bytes;
      row.files += 1;
      sizes.set(key, row);
    }
    return undefined;
  });
  const folders = [...sizes.entries()]
    .map(([rel, row]) => ({
      path: rel,
      bytes: row.bytes,
      size: human(row.bytes),
      files: row.files,
    }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, top);
  return {
    ok: true,
    totalBytes: total,
    total: human(total),
    files,
    depth,
    folders,
    truncated: walked.truncated,
    note: capNote(walked),
  };
}

async function collectFiles(rt, c, p, keep) {
  const target = await folderOf(rt, c, p.path);
  if (target.error) return { error: target.error };
  const rows = [];
  const walked = await walk(target.dir, (entry) => {
    if (!entry.dir && !entry.link && keep(entry)) rows.push(entry);
    return undefined;
  });
  return { rows, walked };
}

const fileRow = (e) => ({
  path: e.rel,
  bytes: e.bytes,
  size: human(e.bytes),
  modified: e.mtimeMs ? new Date(e.mtimeMs).toISOString() : null,
});

async function largestFiles(rt, c, p) {
  const minBytes = Math.max(0, Number(p.minMB) || 0) * 1024 * 1024;
  const got = await collectFiles(rt, c, p, (e) => e.bytes >= minBytes);
  if (got.error) return fail(got.error);
  const top = clampInt(p.top, 1, 500, 20);
  const files = got.rows
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, top)
    .map(fileRow);
  return {
    ok: true,
    count: files.length,
    files,
    truncated: got.walked.truncated,
    note: capNote(got.walked),
  };
}

async function oldFiles(rt, c, p) {
  const days = clampInt(p.days, 1, 36500, 365);
  const before = Date.now() - days * DAY;
  const got = await collectFiles(rt, c, p, (e) => e.mtimeMs && e.mtimeMs < before);
  if (got.error) return fail(got.error);
  const top = clampInt(p.top, 1, 500, 50);
  const bytes = got.rows.reduce((s, e) => s + e.bytes, 0);
  const files = got.rows
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, top)
    .map(fileRow);
  return {
    ok: true,
    days,
    matched: got.rows.length,
    totalBytes: bytes,
    total: human(bytes),
    files,
    truncated: got.walked.truncated,
    note: capNote(got.walked),
  };
}

async function byType(rt, c, p) {
  const got = await collectFiles(rt, c, p, () => true);
  if (got.error) return fail(got.error);
  const types = new Map();
  for (const e of got.rows) {
    const ext = path.extname(e.name).toLowerCase() || "(none)";
    const row = types.get(ext) || { bytes: 0, files: 0 };
    row.bytes += e.bytes;
    row.files += 1;
    types.set(ext, row);
  }
  const list = [...types.entries()]
    .map(([ext, row]) => ({
      type: ext,
      files: row.files,
      bytes: row.bytes,
      size: human(row.bytes),
    }))
    .sort((a, b) => b.bytes - a.bytes);
  return {
    ok: true,
    types: list.slice(0, 40),
    kinds: list.length,
    truncated: got.walked.truncated,
    note: capNote(got.walked),
  };
}

async function emptyFolders(rt, c, p) {
  const target = await folderOf(rt, c, p.path);
  if (target.error) return fail(target.error);
  const dirs = new Set();
  const nonEmpty = new Set();
  const walked = await walk(
    target.dir,
    (entry) => {
      if (entry.dir && !entry.link) dirs.add(entry.rel);
      const parent = entry.rel.includes("/") ? entry.rel.slice(0, entry.rel.lastIndexOf("/")) : "";
      if (!entry.dir || entry.link) {
        // A file keeps every folder above it non-empty.
        let up = parent;
        while (up) {
          if (nonEmpty.has(up)) break;
          nonEmpty.add(up);
          up = up.includes("/") ? up.slice(0, up.lastIndexOf("/")) : "";
        }
      }
      return undefined;
    },
    { stats: false },
  );
  // A folder that holds only empty folders is empty too; list the outermost ones.
  const empty = [...dirs].filter((d) => !nonEmpty.has(d)).sort();
  const emptySet = new Set(empty);
  const outer = empty.filter((d) => {
    const parent = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "";
    return !parent || !emptySet.has(parent);
  });
  return {
    ok: true,
    count: outer.length,
    folders: outer.slice(0, 500),
    truncated: walked.truncated,
    note: capNote(walked),
  };
}

function tempPlaces() {
  const places = [{ label: "Your temp folder", path: os.tmpdir() }];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const sys = process.env.SystemRoot || "C:\\Windows";
    places.push(
      { label: "Windows temp folder", path: path.join(sys, "Temp") },
      {
        label: "Chrome cache",
        path: path.join(local, "Google", "Chrome", "User Data", "Default", "Cache"),
      },
      {
        label: "Edge cache",
        path: path.join(local, "Microsoft", "Edge", "User Data", "Default", "Cache"),
      },
      { label: "Firefox cache", path: path.join(local, "Mozilla", "Firefox", "Profiles") },
    );
  } else places.push({ label: "Your cache folder", path: path.join(os.homedir(), ".cache") });
  return places;
}

async function tempReport() {
  const out = [];
  let total = 0;
  for (const place of tempPlaces()) {
    if (!fs.existsSync(place.path)) continue;
    let bytes = 0;
    let files = 0;
    const walked = await walk(
      place.path,
      (e) => {
        if (!e.dir && !e.link) {
          bytes += e.bytes;
          files += 1;
        }
        return undefined;
      },
      { maxEntries: 50000 },
    );
    total += bytes;
    out.push({
      place: place.label,
      path: place.path,
      bytes,
      size: human(bytes),
      files,
      truncated: walked.truncated,
    });
  }
  return {
    ok: true,
    totalBytes: total,
    total: human(total),
    places: out,
    note: "Sizes only. Clean the temp folder with clean_temp; clear browser caches in the browser itself.",
  };
}

async function recycle(rt, c, p) {
  const list = Array.isArray(p.paths) ? p.paths.map(String).filter(Boolean) : [];
  if (!list.length) return fail("Say which files or folders to recycle.");
  const checked = [];
  for (const item of list) {
    const res = await rt.resolveWrite(c, item);
    if (!res || res.ok === false)
      return fail(`${item}: ${(res && res.error) || "FRIDAY may not change that."}`);
    if (c.root && path.resolve(res.path) === path.resolve(c.root))
      return fail("FRIDAY will not recycle its own folder.");
    if (!fs.existsSync(res.path)) return fail(`${item} was not found.`);
    checked.push({ item, abs: res.path });
  }
  if (p.probe) return { ok: true, probe: true, would: "recycle", count: checked.length };
  const trash = trasher(rt);
  if (!trash)
    return fail("Recycling needs the FRIDAY app (the Recycle Bin is reached through it).");
  const done = [];
  const failed = [];
  for (const { item, abs } of checked) {
    try {
      await trash(abs);
      done.push(item);
    } catch (error) {
      failed.push({ path: item, error: String((error && error.message) || error).slice(0, 200) });
    }
  }
  return {
    ok: failed.length === 0,
    recycled: done,
    failed,
    restore: "Restore them from the Recycle Bin.",
    ...(failed.length ? { error: `${failed.length} could not be recycled.` } : {}),
  };
}

async function cleanTemp(rt, p) {
  const days = clampInt(p.olderThanDays, 1, 3650, 7);
  const tmp = path.resolve(os.tmpdir());
  if (tmp === path.parse(tmp).root || tmp === path.resolve(os.homedir()))
    return fail(
      "The temp folder points at a drive root or the home folder, so FRIDAY will not clean it.",
    );
  const before = Date.now() - days * DAY;
  let entries;
  try {
    entries = await fs.promises.readdir(tmp, { withFileTypes: true });
  } catch (error) {
    return fail(`The temp folder could not be read: ${error.message}`);
  }
  const old = [];
  for (const dirent of entries.slice(0, 5000)) {
    const abs = path.join(tmp, dirent.name);
    let newest = 0;
    let bytes = 0;
    try {
      const st = await fs.promises.lstat(abs);
      newest = st.mtimeMs;
      bytes = st.isDirectory() ? 0 : st.size;
      if (st.isDirectory() && !st.isSymbolicLink()) {
        const walked = await walk(
          abs,
          (e) => {
            newest = Math.max(newest, e.mtimeMs || 0);
            bytes += e.dir ? 0 : e.bytes;
            return undefined;
          },
          { maxEntries: 20000 },
        );
        // A folder too big to see whole may hold a recent file: it is left alone.
        if (walked.truncated) continue;
      }
    } catch {
      continue;
    }
    if (newest && newest < before) old.push({ abs, name: dirent.name, bytes });
  }
  const bytes = old.reduce((s, o) => s + o.bytes, 0);
  if (p.probe)
    return {
      ok: true,
      probe: true,
      would: "recycle",
      items: old.length,
      bytes,
      size: human(bytes),
    };
  if (!old.length)
    return {
      ok: true,
      recycled: 0,
      skipped: 0,
      note: `Nothing in the temp folder is older than ${days} days.`,
    };
  const trash = trasher(rt);
  if (!trash)
    return fail("Recycling needs the FRIDAY app (the Recycle Bin is reached through it).");
  let recycled = 0;
  let freed = 0;
  let skipped = 0;
  for (const item of old.slice(0, 2000)) {
    try {
      await trash(item.abs);
      recycled += 1;
      freed += item.bytes;
    } catch {
      skipped += 1; // in use by a running program
    }
  }
  return {
    ok: true,
    days,
    recycled,
    skipped,
    freedBytes: freed,
    freed: human(freed),
    note: skipped ? `${skipped} were in use and were left alone.` : undefined,
    restore: "They are in the Recycle Bin until you empty it.",
  };
}

const ACTIONS = {
  drives: () => drives(),
  folder_sizes: folderSizes,
  largest_files: largestFiles,
  old_files: oldFiles,
  by_type: byType,
  empty_folders: emptyFolders,
  temp_report: () => tempReport(),
  recycle,
  clean_temp: (rt, _c, p) => cleanTemp(rt, p),
};

/** run({ action, ...params }, ctx, deps) — one toolkit, many actions. */
async function run(input = {}, ctx = {}, deps = null) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
    return fail(`Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`);
  let rt;
  try {
    rt = deps || runtime();
  } catch {
    return fail("FRIDAY's toolkit runtime is not available.");
  }
  try {
    return await ACTIONS[name](rt, scope(params, ctx || {}), params);
  } catch (error) {
    return fail(String((error && error.message) || error), { action: name });
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), tempPlaces };
