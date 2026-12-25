// FRIDAY · tools/filesystem/backup-sync · Backup & Sync
//
// Plan, compare, back up (never deleting at the destination), snapshot, mirror (deletes extras, so it is exec and
// off), verify and a ledger of past runs. Windows uses Robocopy (built into Windows); other systems, and a PC where
// Robocopy does not answer, use the Node engine in lib/tree.cjs. Folder rules come from
// electron/toolkit-runtime.cjs; tests pass a stand-in runtime as the third argument.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const robocopy = require("./lib/robocopy.cjs");
const tree = require("./lib/tree.cjs");
const { human } = require("../disk-analyzer/lib/walk.cjs");

const TITLE = "Backup & Sync";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const runtime = () => require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const LEDGER = path.join("logs", "backup-runs.jsonl");

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const scope = (params, ctx) => ({
  ...ctx,
  root: params.root || null,
  workspace: params.root || null,
  folders: ctx.folders || (ctx.services && ctx.services.folders) || null,
});
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const inside = (base, p) => {
  const rel = path.relative(path.resolve(base), path.resolve(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

async function folder(rt, c, p, { write = false, create = false } = {}) {
  if (!p) return { error: write ? "Say where to copy to." : "Say which folder to copy from." };
  const res = await (write ? rt.resolveWrite(c, String(p)) : rt.resolveRead(c, String(p)));
  if (!res || res.ok === false)
    return { error: `${p}: ${(res && res.error) || "That folder is outside FRIDAY's folders."}` };
  if (fs.existsSync(res.path)) {
    if (!fs.statSync(res.path).isDirectory()) return { error: `${p} is a file, not a folder.` };
  } else if (!create) return { error: `${p} was not found.` };
  return { dir: res.path };
}

/** Source and destination, with the checks every copy needs: not the same, not inside each other, not a root. */
async function pair(rt, c, p, { create = true } = {}) {
  try {
    robocopy.splitExcludes(p.exclude);
  } catch (error) {
    return { error: error.message };
  }
  const src = await folder(rt, c, p.source);
  if (src.error) return src;
  const dst = await folder(rt, c, p.dest, { write: true, create });
  if (dst.error) return dst;
  if (inside(src.dir, dst.dir) || inside(dst.dir, src.dir))
    return {
      error: "The source and the destination must not be the same folder or inside each other.",
    };
  if (
    path.resolve(dst.dir) === path.parse(path.resolve(dst.dir)).root ||
    path.resolve(dst.dir) === os.homedir()
  )
    return {
      error:
        "FRIDAY will not copy into a drive root or the home folder itself; pick a folder there.",
    };
  return { source: src.dir, dest: dst.dir };
}

async function robocopyReady(rt) {
  if (process.platform !== "win32") return false;
  try {
    const found = await rt.which("robocopy");
    return Boolean(found && found.present);
  } catch {
    return false;
  }
}

/** Run Robocopy with a Unicode log (file names stay exact): { code, log, meaning } or null when it did not start. */
async function runRobocopy(rt, mode, source, dest, exclude, timeoutMs) {
  const log = path.join(os.tmpdir(), `friday-robocopy-${process.pid}-${Date.now()}.log`);
  try {
    const res = await rt.runBin("robocopy", robocopy.args(mode, source, dest, { exclude, log }), {
      timeoutMs,
    });
    if (!res || !Number.isInteger(res.code) || res.code < 0) return null;
    let text = "";
    try {
      text = fs.readFileSync(log).toString("utf16le");
    } catch {
      text = String(res.stdout || "");
    }
    return {
      code: res.code,
      timedOut: Boolean(res.timedOut),
      meaning: robocopy.exitMeaning(res.code),
      log: robocopy.parseLog(text),
    };
  } finally {
    fs.rm(log, { force: true }, () => {});
  }
}

async function ledger(root, entry) {
  if (!root) return;
  const file = path.join(root, LEDGER);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.appendFile(
    file,
    `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
  );
}

const stopped = (rt) => typeof rt.stopped === "function" && rt.stopped();
/** The answer after Stop everything: what was done, and that the rest was not. */
const halted = (done) => ({
  ok: false,
  halted: true,
  ...done,
  error:
    "Stop everything ended this before it was finished. What was already done stays done; run it again for the rest.",
});

const short = (list, n = 200) => ({ count: list.length, items: list.slice(0, n) });

/* ------------------------------------------------------------------ actions */

async function plan(rt, c, p) {
  const both = await pair(rt, c, p);
  if (both.error) return fail(both.error);
  if (await robocopyReady(rt)) {
    const done = await runRobocopy(rt, "plan", both.source, both.dest, p.exclude, 5 * 60000);
    if (done && done.meaning.ok)
      return {
        ok: true,
        engine: "robocopy",
        dryRun: true,
        toCopy: done.log.counts.new + done.log.counts.newer + done.log.counts.changed,
        bytes: done.log.bytes,
        size: human(done.log.bytes),
        counts: done.log.counts,
        items: done.log.items.filter((i) => i.kind !== "same").slice(0, 200),
      };
  }
  const [src, dst] = await Promise.all([
    tree.list(both.source, { exclude: p.exclude }),
    fs.existsSync(both.dest)
      ? tree.list(both.dest, { exclude: p.exclude })
      : { files: new Map(), dirs: new Set(), truncated: false },
  ]);
  const d = tree.diff(src, dst);
  const copy = [...d.added, ...d.newer, ...d.changed];
  const bytes = copy.reduce((s, rel) => s + (src.files.get(rel) || {}).bytes, 0);
  return {
    ok: true,
    engine: "node",
    dryRun: true,
    toCopy: copy.length,
    bytes,
    size: human(bytes),
    new: short(d.added),
    newer: short(d.newer),
    changed: short(d.changed),
    keptNewerAtDestination: d.older.length,
    extraAtDestination: d.extra.length,
    truncated: src.truncated || dst.truncated,
  };
}

async function compare(rt, c, p) {
  const a = await folder(rt, c, p.a);
  if (a.error) return fail(a.error);
  const b = await folder(rt, c, p.b);
  if (b.error) return fail(b.error);
  const [la, lb] = await Promise.all([tree.list(a.dir), tree.list(b.dir)]);
  const d = tree.diff(la, lb);
  let changed = [...d.newer, ...d.older, ...d.changed];
  let hashed = 0;
  if (p.hash) {
    // Same size and time can still hide different content; with hash:true equal-looking files are read too.
    const differs = new Set(changed);
    const same = [...la.files.keys()]
      .filter((rel) => lb.files.has(rel) && !differs.has(rel))
      .slice(0, 2000);
    for (const rel of same) {
      hashed += 1;
      if ((await tree.sha256(path.join(a.dir, rel))) !== (await tree.sha256(path.join(b.dir, rel))))
        changed.push(rel);
    }
  }
  changed = [...new Set(changed)];
  return {
    ok: true,
    onlyInA: short(d.added),
    onlyInB: short(d.extra),
    changed: short(changed),
    same: la.files.size - d.added.length - changed.length,
    hashed,
    truncated: la.truncated || lb.truncated,
  };
}

async function backup(rt, c, p) {
  const both = await pair(rt, c, p);
  if (both.error) return fail(both.error);
  if (p.probe) return { ok: true, probe: true, would: "backup", source: p.source, dest: p.dest };
  await fs.promises.mkdir(both.dest, { recursive: true });
  const started = Date.now();
  if (await robocopyReady(rt)) {
    const done = await runRobocopy(rt, "backup", both.source, both.dest, p.exclude, 4 * 60 * 60000);
    if (done) {
      const copied = done.log.counts.new + done.log.counts.newer + done.log.counts.changed;
      await ledger(c.root, {
        kind: "backup",
        engine: "robocopy",
        source: p.source,
        dest: p.dest,
        copied,
        bytes: done.log.bytes,
        ok: done.meaning.ok,
        code: done.code,
      });
      return {
        ok: done.meaning.ok,
        engine: "robocopy",
        copied,
        bytes: done.log.bytes,
        size: human(done.log.bytes),
        code: done.code,
        message: done.meaning.text,
        ms: Date.now() - started,
        ...(done.meaning.ok
          ? {}
          : { error: done.timedOut ? "The backup ran out of time." : done.meaning.text }),
      };
    }
    if (stopped(rt)) return halted({ engine: "robocopy" });
  }
  const [src, dst] = await Promise.all([
    tree.list(both.source, { exclude: p.exclude }),
    tree.list(both.dest, { exclude: p.exclude }),
  ]);
  const d = tree.diff(src, dst);
  const res = await tree.copyFiles(
    both.source,
    both.dest,
    [...d.added, ...d.newer, ...d.changed],
    src.files,
    () => stopped(rt),
  );
  if (stopped(rt)) return halted({ engine: "node", copied: res.copied, bytes: res.bytes });
  const ok = res.failed.length === 0;
  await ledger(c.root, {
    kind: "backup",
    engine: "node",
    source: p.source,
    dest: p.dest,
    copied: res.copied,
    bytes: res.bytes,
    ok,
  });
  return {
    ok,
    engine: "node",
    copied: res.copied,
    bytes: res.bytes,
    size: human(res.bytes),
    keptNewerAtDestination: d.older.length,
    failed: res.failed.slice(0, 50),
    ms: Date.now() - started,
    truncated: src.truncated || dst.truncated,
    note:
      src.truncated || dst.truncated
        ? "The folder was too big to list completely, so only the part that was listed was copied; run backup again for the rest. Nothing at the destination was deleted."
        : "Nothing at the destination was deleted.",
    ...(ok ? {} : { error: `${res.failed.length} files could not be copied.` }),
  };
}

async function snapshot(rt, c, p) {
  if (!p.source) return fail("Say which file or folder to snapshot.");
  const src = await rt.resolveRead(c, String(p.source));
  if (!src || src.ok === false)
    return fail((src && src.error) || "That is outside FRIDAY's folders.");
  if (!fs.existsSync(src.path)) return fail(`${p.source} was not found.`);
  // tar is given the name as an argument: a name that starts with "-" would read as one of tar's own options.
  if (path.basename(src.path).startsWith("-"))
    return fail(
      "A file or folder whose name starts with - cannot be snapshotted; rename it first.",
    );
  let out;
  if (p.out) {
    if (!/\.(tar\.gz|tgz)$/i.test(String(p.out)))
      return fail("A snapshot is a .tar.gz archive; name the output so.");
    const res = await rt.resolveWrite(c, String(p.out));
    if (!res || res.ok === false) return fail((res && res.error) || "FRIDAY may not write there.");
    out = res.path;
  } else {
    if (!c.root) return fail("No FRIDAY folder is selected; say where to put the snapshot.");
    out = path.join(c.root, "backup", "snapshots", `${path.basename(src.path)}-${stamp()}.tar.gz`);
  }
  if (inside(src.path, out))
    return fail("The snapshot cannot be written inside the folder it packs.");
  if (fs.existsSync(out) && !p.overwrite) return fail(`${path.basename(out)} already exists.`);
  if (p.probe) return { ok: true, probe: true, would: "snapshot", out };
  const importer = require(path.join(ELECTRON, "importer.cjs"));
  const res = await importer.createArchive(src.path, out);
  if (!res || !res.ok) return fail((res && res.error) || "The snapshot could not be written.");
  const bytes = fs.statSync(out).size;
  await ledger(c.root, {
    kind: "snapshot",
    source: p.source,
    out: c.root ? path.relative(c.root, out) : out,
    bytes,
    ok: true,
  });
  return {
    ok: true,
    file: c.root && inside(c.root, out) ? path.relative(c.root, out).replace(/\\/g, "/") : out,
    bytes,
    size: human(bytes),
    via: res.via,
  };
}

/** Is there any file below this folder? Stops at the first one. */
async function hasFiles(dir) {
  let entries = [];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  if (entries.some((entry) => !entry.isDirectory())) return true;
  for (const entry of entries) if (await hasFiles(path.join(dir, entry.name))) return true;
  return false;
}

async function mirror(rt, c, p) {
  const both = await pair(rt, c, p);
  if (both.error) return fail(both.error);
  if (c.root && path.resolve(both.dest) === path.resolve(c.root))
    return fail("FRIDAY will not mirror over its own folder.");
  if (p.probe) return { ok: true, probe: true, would: "mirror", source: p.source, dest: p.dest };
  // An empty source is a drive that is not plugged in or a mistyped folder far more often than a wish to delete all.
  const [from, to] = await Promise.all([hasFiles(both.source), hasFiles(both.dest)]);
  if (!from && to)
    return fail(
      `${p.source} has no files, so a mirror would delete everything in ${p.dest}. Nothing was changed.`,
    );
  await fs.promises.mkdir(both.dest, { recursive: true });
  if (await robocopyReady(rt)) {
    const done = await runRobocopy(rt, "mirror", both.source, both.dest, p.exclude, 4 * 60 * 60000);
    if (done) {
      const copied =
        done.log.counts.new +
        done.log.counts.newer +
        done.log.counts.older +
        done.log.counts.changed;
      const removed = done.log.counts.extra + done.log.counts.extraDir;
      await ledger(c.root, {
        kind: "mirror",
        engine: "robocopy",
        source: p.source,
        dest: p.dest,
        copied,
        removed,
        ok: done.meaning.ok,
        code: done.code,
      });
      return {
        ok: done.meaning.ok,
        engine: "robocopy",
        copied,
        removed,
        code: done.code,
        message: done.meaning.text,
        ...(done.meaning.ok ? {} : { error: done.meaning.text }),
      };
    }
    if (stopped(rt)) return halted({ engine: "robocopy" });
  }
  const [src, dst] = await Promise.all([
    tree.list(both.source, { exclude: p.exclude }),
    tree.list(both.dest, { exclude: p.exclude }),
  ]);
  // A listing cut at its cap would make unseen source files look "extra" at the destination: never delete then.
  if (src.truncated || dst.truncated)
    return fail(
      "One of the folders is too big to list completely, so FRIDAY will not mirror it (mirror deletes). Use backup, which never deletes.",
    );
  const d = tree.diff(src, dst);
  const res = await tree.copyFiles(
    both.source,
    both.dest,
    [...d.added, ...d.newer, ...d.older, ...d.changed],
    src.files,
    () => stopped(rt),
  );
  let removed = 0;
  for (const rel of d.extra) {
    if (stopped(rt)) break;
    await fs.promises.rm(path.join(both.dest, rel), { force: true });
    removed += 1;
  }
  for (const rel of d.extraDirs.sort((x, y) => y.length - x.length)) {
    if (stopped(rt)) break;
    await fs.promises.rm(path.join(both.dest, rel), { recursive: true, force: true });
  }
  if (stopped(rt)) return halted({ engine: "node", copied: res.copied, removed });
  const ok = res.failed.length === 0;
  await ledger(c.root, {
    kind: "mirror",
    engine: "node",
    source: p.source,
    dest: p.dest,
    copied: res.copied,
    removed,
    ok,
  });
  return {
    ok,
    engine: "node",
    copied: res.copied,
    removed,
    failed: res.failed.slice(0, 50),
    ...(ok ? {} : { error: `${res.failed.length} files could not be copied.` }),
  };
}

async function history(_rt, c, p) {
  if (!c.root) return fail("No FRIDAY folder is selected.");
  const file = path.join(c.root, LEDGER);
  if (!fs.existsSync(file))
    return { ok: true, count: 0, runs: [], note: "No backups have run yet." };
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  const limit = Math.min(200, Math.max(1, Number(p.limit) || 20));
  const runs = lines
    .slice(-limit)
    .reverse()
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return { ok: true, count: runs.length, total: lines.length, runs };
}

async function verify(rt, c, p) {
  const src = await folder(rt, c, p.source);
  if (src.error) return fail(src.error);
  const dst = await folder(rt, c, p.dest);
  if (dst.error) return fail(dst.error);
  const n = Math.min(500, Math.max(1, Number(p.sample) || 50));
  const listed = await tree.list(src.dir);
  const picked = tree.sample([...listed.files.keys()], n);
  const mismatched = [];
  const missing = [];
  let matched = 0;
  for (const rel of picked) {
    const there = path.join(dst.dir, rel);
    if (!fs.existsSync(there)) {
      missing.push(rel);
      continue;
    }
    if ((await tree.sha256(path.join(src.dir, rel))) === (await tree.sha256(there))) matched += 1;
    else mismatched.push(rel);
  }
  const ok = mismatched.length === 0 && missing.length === 0;
  return {
    ok: true,
    verified: ok,
    checked: picked.length,
    matched,
    mismatched: short(mismatched, 100),
    missing: short(missing, 100),
    of: listed.files.size,
    note: ok
      ? "Every sampled file matches byte for byte (SHA-256)."
      : "Some sampled files differ or are missing at the destination.",
  };
}

const ACTIONS = {
  plan,
  compare,
  backup,
  snapshot_zip: snapshot,
  mirror,
  history,
  verify,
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

module.exports = { run, actions: Object.keys(ACTIONS) };
