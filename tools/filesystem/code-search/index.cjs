// FRIDAY · tools/filesystem/code-search · Code & File Search
//
// Fast regex search across the FRIDAY folder and the folders the owner granted: ripgrep and fd when the
// Install Manager has them, the Node walker otherwise (same answers, engine:"node"). Replace asks first and
// keeps a backup copy of every file it changes. Folder rules, binary detection and process runs come from
// electron/toolkit-runtime.cjs; tests pass a stand-in runtime as the third argument.

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const engine = require("./lib/engine.cjs");
const { replaceLines, unifiedDiff } = require("./lib/replace.cjs");
const { walk, NOISE_DIRS } = require("../disk-analyzer/lib/walk.cjs");

const TITLE = "Code & File Search";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const { encodeText } = require(path.join(ELECTRON, "workspace-file.cjs"));
const agentFiles = require(path.join(ELECTRON, "agent-files.cjs"));
const runtime = () => require(path.join(ELECTRON, "toolkit-runtime.cjs"));

/** What the runtime's folder rules read: the workspace and the granted folders main passes. */
const scope = (params, ctx) => ({
  ...ctx,
  root: params.root || null,
  workspace: params.root || null,
  folders: ctx.folders || (ctx.services && ctx.services.folders) || null,
});

async function readDir(rt, c, p) {
  const res = await rt.resolveRead(c, p == null || p === "" ? "." : String(p));
  if (!res || res.ok === false)
    return { error: (res && res.error) || "That folder is outside FRIDAY's folders." };
  let st;
  try {
    st = fs.statSync(res.path);
  } catch {
    return { error: "That folder was not found." };
  }
  return {
    dir: st.isDirectory() ? res.path : path.dirname(res.path),
    base: res.path,
    file: !st.isDirectory(),
  };
}

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

/* ------------------------------------------------------------------ symbols */

function languages() {
  let file = null;
  try {
    file = require(path.join(ELECTRON, "resource-paths.cjs")).resolveResourceFile(
      "kernel/code_languages.json",
    );
  } catch {
    file = null;
  }
  const candidates = [
    file,
    path.join(__dirname, "..", "..", "..", "kernel", "code_languages.json"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return JSON.parse(fs.readFileSync(candidate, "utf8")).languages || [];
    } catch {
      /* next */
    }
  }
  return [];
}

async function symbols(rt, c, { name, path: where, lang }) {
  const target = await readDir(rt, c, where);
  if (target.error) return fail(target.error);
  const wanted = String(name || "").trim();
  if (!wanted) return fail("Say which symbol name to look for.");
  const langs = languages().filter(
    (l) =>
      Array.isArray(l.symbols) &&
      l.symbols.length &&
      (!lang ||
        [l.id, l.name].some((v) => String(v || "").toLowerCase() === String(lang).toLowerCase())),
  );
  if (!langs.length)
    return fail(
      lang ? `I have no symbol patterns for "${lang}".` : "No language patterns were found.",
    );
  const byExt = new Map();
  for (const l of langs) {
    const pats = [];
    for (const s of l.symbols) {
      try {
        pats.push({ kind: s.kind, re: new RegExp(s.pattern) });
      } catch {
        /* a pattern JavaScript cannot read is skipped */
      }
    }
    for (const ext of l.extensions || []) byExt.set(String(ext).toLowerCase(), { id: l.id, pats });
  }
  // Ripgrep narrows the files to those that mention the name; the patterns then run here.
  let candidates = null;
  let used = "node";
  if (await engine.present(rt, "rg")) {
    const listed = await engine.matchingFiles(rt, target.dir, {
      root: c.root,
      pattern: wanted,
      fixed: true,
      ignoreCase: true,
    });
    if (listed.engine === "ripgrep") {
      candidates = new Set(listed.paths.map((p) => path.resolve(p)));
      used = "ripgrep";
    }
  }
  const lower = wanted.toLowerCase();
  const found = [];
  const hidden = engine.hiddenFrom(c.root);
  const scan = async (abs) => {
    const spec = byExt.get(path.extname(abs).toLowerCase());
    if (!spec || hidden(abs)) return;
    const text = await engine.readText(abs).catch(() => null);
    if (text == null || !text.toLowerCase().includes(lower)) return;
    text.split("\n").forEach((raw, index) => {
      const line = raw.replace(/\r$/, "");
      for (const p of spec.pats) {
        const m = line.match(p.re);
        const got = m && (m[1] || m[0]);
        if (got && String(got).toLowerCase().includes(lower) && found.length < 500)
          found.push({
            name: got,
            kind: p.kind,
            lang: spec.id,
            file: path.relative(target.dir, abs).replace(/\\/g, "/"),
            line: index + 1,
            text: line.trim().slice(0, 300),
            exact: got === wanted,
          });
      }
    });
  };
  if (target.file) await scan(target.base);
  else if (candidates) for (const abs of candidates) await scan(abs);
  else
    await walk(
      target.dir,
      async (entry) => {
        if (entry.name.startsWith(".") || (entry.dir && hidden(entry.abs))) return "skip";
        if (!entry.dir && !entry.link && entry.bytes <= 10 * 1024 * 1024) await scan(entry.abs);
        return undefined;
      },
      { maxEntries: 100000, skipDirs: NOISE_DIRS },
    );
  found.sort(
    (a, b) => Number(b.exact) - Number(a.exact) || a.file.localeCompare(b.file) || a.line - b.line,
  );
  return { ok: true, name: wanted, engine: used, count: found.length, symbols: found };
}

/* ------------------------------------------------------------------ replace */

async function planReplace(rt, c, params, maxFiles) {
  const target = await readDir(rt, c, params.path);
  if (target.error) return { error: target.error };
  let re;
  try {
    re = engine.compile(params.pattern, { global: true, ignoreCase: params.ignoreCase });
  } catch (error) {
    return { error: `That pattern is not a valid regular expression: ${error.message}` };
  }
  const listed = target.file
    ? { engine: "node", paths: [target.base], truncated: false }
    : await engine.matchingFiles(
        rt,
        target.dir,
        {
          root: c.root,
          pattern: params.pattern,
          glob: params.glob,
          ignoreCase: params.ignoreCase,
        },
        maxFiles + 1,
      );
  const files = [];
  for (const abs of listed.paths) {
    const read = await engine.readFile(abs).catch(() => null);
    if (!read) continue;
    const done = replaceLines(read.text, re, String(params.replacement ?? ""));
    if (done.changes.length)
      files.push({
        abs,
        file: path.relative(target.dir, abs).replace(/\\/g, "/") || path.basename(abs),
        encoding: read.encoding,
        ...done,
      });
  }
  return { engine: listed.engine, files, more: listed.truncated, dir: target.dir };
}

async function replacePreview(rt, c, params) {
  const plan = await planReplace(rt, c, params, 200);
  if (plan.error) return fail(plan.error);
  return {
    ok: true,
    dryRun: true,
    engine: plan.engine,
    files: plan.files.length,
    changes: plan.files.reduce((s, f) => s + f.changes.length, 0),
    truncated: plan.more,
    diff: plan.files.map((f) => unifiedDiff(f.file, f.changes)).join("\n"),
  };
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

async function replace(rt, c, params) {
  const maxFiles = Math.min(200, Math.max(1, Number(params.maxFiles) || 50));
  const plan = await planReplace(rt, c, params, maxFiles);
  if (plan.error) return fail(plan.error);
  if (!plan.files.length)
    return { ok: true, files: 0, changes: 0, note: "Nothing matched, so nothing changed." };
  if (plan.more || plan.files.length > maxFiles)
    return fail(
      `This would change more than ${maxFiles} files. Narrow the path or glob, or raise maxFiles (up to 200).`,
    );
  for (const f of plan.files) {
    const ok = await rt.resolveWrite(c, f.abs);
    if (!ok || ok.ok === false)
      return fail(`${f.file}: ${(ok && ok.error) || "FRIDAY may not write there."}`);
  }
  // Each file goes back in the encoding it had; one that has no such letters stops the whole change before it starts.
  for (const f of plan.files) {
    f.bytes = encodeText(f.text, f.encoding);
    if (!f.bytes)
      return fail(
        `${f.file} is saved in an old Windows encoding that has no such letters. Save it as UTF-8 first; nothing was changed.`,
      );
  }
  const changes = plan.files.reduce((s, f) => s + f.changes.length, 0);
  if (params.probe)
    return { ok: true, probe: true, would: "replace", files: plan.files.length, changes };
  if (!params.root)
    return fail("No FRIDAY folder is selected, so there is nowhere to keep the backup.");
  const backup = path.join(params.root, "backup", "toolkits", "code-search", stamp());
  const safeWrite = require(path.join(ELECTRON, "safe-write.cjs"));
  const written = [];
  const contents = [];
  for (const f of plan.files) {
    const copy = path.join(backup, path.relative(plan.dir, f.abs) || path.basename(f.abs));
    await fs.promises.mkdir(path.dirname(copy), { recursive: true });
    await fs.promises.copyFile(f.abs, copy);
    await safeWrite.writeFileSafeAsync(f.abs, f.bytes, { keepBackup: false });
    written.push({ file: f.file, changes: f.changes.length });
    contents.push({ file: f.abs, copy, hash: createHash("sha256").update(f.bytes).digest("hex") });
  }
  const undo = agentFiles.writeUndo([], { workspaceRoot: params.root }, contents);
  return {
    ok: true,
    files: written.length,
    changes,
    written,
    backup: path.relative(params.root, backup).replace(/\\/g, "/"),
    ...(undo ? { undo } : {}),
    restore: `Copies of the original files are in ${path.relative(params.root, backup).replace(/\\/g, "/")}.`,
  };
}

/* ------------------------------------------------------------------ actions */

const ACTIONS = {
  async grep(rt, c, p) {
    if (!p.pattern) return fail("Say what to search for.");
    const target = await readDir(rt, c, p.path);
    if (target.error) return fail(target.error);
    const res = await engine.grep(rt, target.file ? target.base : target.dir, target.dir, {
      root: c.root,
      pattern: p.pattern,
      glob: p.glob,
      ignoreCase: p.ignoreCase,
      fixed: p.fixed,
      maxHits: p.maxHits || 200,
      context: p.context || 0,
    });
    if (res.error) return fail(res.error);
    return { ok: true, pattern: p.pattern, count: res.hits.length, ...res };
  },
  async files(rt, c, p) {
    const target = await readDir(rt, c, p.path);
    if (target.error) return fail(target.error);
    const res = await engine.findFiles(rt, target.dir, target.dir, {
      glob: p.glob,
      type: p.type,
      maxHits: p.maxHits || 500,
    });
    return { ok: true, glob: p.glob, count: res.paths.length, ...res };
  },
  async count(rt, c, p) {
    if (!p.pattern) return fail("Say what to count.");
    const target = await readDir(rt, c, p.path);
    if (target.error) return fail(target.error);
    const res = await engine.count(rt, target.file ? target.base : target.dir, target.dir, {
      root: c.root,
      pattern: p.pattern,
      glob: p.glob,
    });
    if (res.error) return fail(res.error);
    return { ok: true, pattern: p.pattern, ...res, perFile: res.perFile.slice(0, 200) };
  },
  symbols,
  async todo_scan(rt, c, p) {
    const target = await readDir(rt, c, p.path);
    if (target.error) return fail(target.error);
    const res = await engine.grep(rt, target.file ? target.base : target.dir, target.dir, {
      root: c.root,
      pattern: "\\b(TODO|FIXME|HACK|XXX)\\b",
      maxHits: 1000,
    });
    if (res.error) return fail(res.error);
    const byTag = {};
    const byFile = {};
    const items = res.hits.map((h) => {
      const tag = (h.text.match(/\b(TODO|FIXME|HACK|XXX)\b/) || [])[1] || "TODO";
      byTag[tag] = (byTag[tag] || 0) + 1;
      byFile[h.file] = (byFile[h.file] || 0) + 1;
      const note = h.text
        .slice(h.text.indexOf(tag) + tag.length)
        .replace(/^\s*(\([^)]*\))?\s*[:-]?\s*/, "")
        .trim();
      return { tag, file: h.file, line: h.line, note: note.slice(0, 240) };
    });
    const topFiles = Object.entries(byFile)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([file, n]) => ({ file, count: n }));
    return {
      ok: true,
      engine: res.engine,
      total: items.length,
      byTag,
      topFiles,
      items,
      truncated: res.truncated,
    };
  },
  async replace_preview(rt, c, p) {
    if (!p.pattern) return fail("Say what to replace.");
    return replacePreview(rt, c, p);
  },
  async replace(rt, c, p) {
    if (!p.pattern) return fail("Say what to replace.");
    return replace(rt, c, p);
  },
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
