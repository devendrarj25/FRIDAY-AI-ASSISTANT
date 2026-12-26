// FRIDAY · tools/filesystem/bulk-rename · Bulk Rename
//
// Rename many files at once by a rule: find and replace (text or regex), counters, dates, photo details, letter case,
// a clean-up of download names, Hindi names to Latin letters and back, or a list. `preview` shows every old and new
// name with the problems and touches nothing. A rename that has a problem changes nothing at all; one that runs writes
// a journal first, and undo_last puts the old names back. Files are only renamed in their own folder: never moved,
// never overwritten, never opened for writing.

const fs = require("node:fs");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const P = require("./lib/rename-plan.cjs");
const J = require("./lib/apply.cjs");
const { readMeta, localParts } = require("./lib/meta.cjs");
const { toLatin, hasDevanagari } = require("./lib/hinglish.cjs");

const TITLE = "Bulk Rename";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const WORKER = path.join(__dirname, "lib", "rename-worker.cjs");
const TRANSLIT = path.join(__dirname, "..", "..", "knowledge", "knowledge", "py", "translit.py");
const MAX_FILES = 5000;
const SHOWN = 200;
const REGEX_MS = 1500;
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);
const RULES = [
  "replace",
  "number",
  "date_prefix",
  "from_exif",
  "change_case",
  "clean_names",
  "transliterate_names",
  "from_list",
];
/** FRIDAY's own stores in the FRIDAY folder: renaming a file there would lose settings or memory. */
const OWN_FOLDERS = new Set(
  "app backup backups brain-data cache config conversations database kernel logs memory models runtime security state voices".split(
    " ",
  ),
);
const NEEDS_META = new Set(["from_exif"]);

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

/** "IMG_*.jpg" as a test on a whole name, without case. */
function wildcard(text) {
  const source = String(text)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*+/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${source}$`, "iu");
}

/** One regex replace over the names, ended after 1.5 s. */
function replaceInWorker(job, limitMs = REGEX_MS) {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER, { workerData: job, execArgv: [] });
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      resolve(value);
    };
    const timer = setTimeout(
      () => done(fail("That pattern takes too long on these names. Make it simpler.")),
      limitMs,
    );
    worker.once("message", done);
    worker.once("error", (error) => done(fail(String(error.message || error))));
    worker.once("exit", () => done(fail("The pattern could not be run.")));
  });
}

function create(deps = {}) {
  const runtime = (ctx) =>
    deps.runtime || (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const scope = (ctx, input) => ({ ...(ctx || {}), root: (ctx && ctx.root) || input.root });
  const rootOf = (ctx, input) => String((ctx && ctx.root) || input.root || "");
  const books = (ctx, input) => J.journal(rootOf(ctx, input), { now: deps.now });

  /** The files the rule may touch, plus the names in each folder. */
  function gather(input, ctx, rt, write) {
    const where = write
      ? rt.resolveWrite(scope(ctx, input), input.folder)
      : rt.resolveRead(scope(ctx, input), input.folder);
    if (!where.ok) return where;
    let stat;
    try {
      stat = fs.statSync(where.path);
    } catch {
      return fail(`${input.folder} was not found.`);
    }
    if (!stat.isDirectory()) return fail("Give the folder, not a file.");
    const root = rootOf(ctx, input);
    const inside = root ? path.relative(path.resolve(root), where.path) : "..";
    if (write && !inside.startsWith("..") && !path.isAbsolute(inside)) {
      const top = inside.split(path.sep)[0].toLowerCase();
      if (OWN_FOLDERS.has(top) || (!top && (input.recursive || input.items === "folders")))
        return fail(
          "FRIDAY keeps her own data there, so those names are left alone. Pick another folder.",
        );
    }
    const only = input.only ? wildcard(input.only) : null;
    const types = (Array.isArray(input.types) ? input.types : [])
      .map((type) =>
        String(type)
          .trim()
          .replace(/^\*?\./, "")
          .toLowerCase(),
      )
      .filter(Boolean);
    const folders = input.items === "folders";
    if (folders && input.recursive) return fail("Folders are renamed one level at a time.");
    const items = [];
    const refused = [];
    const walk = (dir) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        // Links and hidden files (.gitignore) are left alone.
        if (entry.isDirectory() && input.recursive && !folders) {
          if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) walk(full);
        }
        if (folders ? !entry.isDirectory() : !entry.isFile()) continue;
        if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
        if (only && !only.test(entry.name)) continue;
        const { stem, ext } = folders ? { stem: entry.name, ext: "" } : P.splitName(entry.name);
        if (types.length && !types.includes(ext.slice(1).toLowerCase())) continue;
        // The folder rules hold for every file: a credential file or a read-only folder inside is not touched.
        const allowed = write ? rt.resolveWrite(scope(ctx, input), full) : { ok: true };
        if (!allowed.ok) {
          refused.push({ file: entry.name, reason: allowed.error });
          continue;
        }
        if (items.length >= MAX_FILES)
          throw new Error(
            `More than ${MAX_FILES} files match. Pick a smaller folder, or name the files with "only" or "types".`,
          );
        const info = fs.lstatSync(full, { bigint: true });
        items.push({
          path: full,
          dir,
          name: entry.name,
          stem,
          ext,
          size: Number(info.size),
          mtimeMs: Number(info.mtimeMs),
          ino: info.ino ? String(info.ino) : "",
          modified: localParts(Number(info.mtimeMs)),
        });
      }
    };
    walk(where.path);
    if (!items.length) {
      const what = folders ? "folders" : "files";
      return fail(`No ${what} in ${input.folder} match.`, refused.length ? { refused } : {});
    }
    items.sort((a, b) => (a.path < b.path ? -1 : 1));
    return { ok: true, folder: where.path, items, refused };
  }

  /** Latin letters to Devanagari with the ITRANS spelling, one word per line, through the shipped helper. */
  async function toDevanagari(rt, items) {
    const words = new Set();
    for (const item of items) for (const m of item.stem.matchAll(/[A-Za-z]+/g)) words.add(m[0]);
    const list = [...words];
    const map = new Map();
    let batch = [];
    let size = 0;
    const send = async () => {
      if (!batch.length) return null;
      const got = await rt.runPython(
        TRANSLIT,
        {
          text: batch.map((word) => word.toLowerCase()).join("\n"),
          from: "itrans",
          to: "devanagari",
        },
        { timeoutMs: 60000 },
      );
      if (!got || !got.ok) return got || fail("The names could not be converted.");
      const lines = String(got.text).split("\n");
      if (lines.length !== batch.length) return fail("The names could not be converted.");
      // Hindi writes no virama at the end of a word: राम, not राम्.
      batch.forEach((word, i) => map.set(word, lines[i].trim().replace(/्$/, "")));
      batch = [];
      size = 0;
      return null;
    };
    for (const word of list) {
      if (size + word.length + 1 > 18000) {
        const wrong = await send();
        if (wrong) return wrong;
      }
      batch.push(word);
      size += word.length + 1;
    }
    const wrong = await send();
    if (wrong) return wrong;
    return { ok: true, map };
  }

  /** The new name of every item under a rule: `{ entries, notFound? }` or an error answer. */
  async function apply(rule, input, ctx, rt, items) {
    const scopeOf = input.scope || "name";
    if (rule === "replace") {
      if (!input.find) return fail("Say what to find.");
      const replacement = String(input.replace ?? "");
      if (!input.regex) {
        const flags = input.matchCase ? "gu" : "giu";
        const re = new RegExp(
          String(input.find).replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&"),
          flags.replace("u", ""),
        );
        return {
          entries: items.map((item) => ({
            item,
            name: P.scoped(item, scopeOf, (text) => text.replace(re, () => replacement)),
          })),
        };
      }
      // The parts the scope covers go to the worker together, then come back into each name.
      const parts = [];
      for (const item of items)
        P.scoped(item, scopeOf, (text) => {
          parts.push(text);
          return text;
        });
      const got = await replaceInWorker(
        { pattern: input.find, flags: input.matchCase ? "gu" : "giu", names: parts, replacement },
        deps.regexMs || REGEX_MS,
      );
      if (!got.ok) return got;
      let next = 0;
      return {
        entries: items.map((item) => ({
          item,
          name: P.scoped(item, scopeOf, () => got.names[next++]),
        })),
      };
    }
    if (rule === "number") return { entries: P.numbered(items, input) };
    if (rule === "date_prefix") return { entries: P.dated(items, input) };
    if (rule === "from_exif") return { entries: P.fromExif(items, input.pattern) };
    if (rule === "change_case")
      return {
        entries: items.map((item) => ({
          item,
          name: P.scoped(item, scopeOf, (text) => P.changeCase(text, input.style || "lower")),
        })),
      };
    if (rule === "clean_names") {
      const separator =
        { space: " ", dash: "-", underscore: "_" }[input.separator || "space"] || " ";
      return {
        entries: items.map((item) => {
          // "backup.tar.gz" has two endings, and both say what it is.
          const [, name, tar] = /^(.+?)(\.tar)?$/is.exec(item.stem) || [null, item.stem];
          const stem = P.cleanStem(name, separator);
          return stem
            ? { item, name: `${stem}${(tar || "").toLowerCase()}${item.ext.toLowerCase()}` }
            : { item, skip: "nothing would be left of the name" };
        }),
      };
    }
    if (rule === "transliterate_names") {
      if ((input.to || "latin") === "latin")
        return {
          entries: items.map((item) =>
            hasDevanagari(item.stem)
              ? { item, name: `${toLatin(item.stem)}${item.ext}` }
              : { item, skip: "no Hindi letters in the name" },
          ),
        };
      const got = await toDevanagari(rt, items);
      if (!got.ok) return got;
      return {
        entries: items.map((item) =>
          /[A-Za-z]/.test(item.stem)
            ? {
                item,
                name: `${item.stem.replace(/[A-Za-z]+/g, (word) => got.map.get(word) || word)}${item.ext}`,
              }
            : { item, skip: "no Latin letters in the name" },
        ),
      };
    }
    // from_list
    if (!input.list) return fail("Give the list: a CSV file with the current and the new names.");
    const file = rt.resolveRead(scope(ctx, input), input.list);
    if (!file.ok) return file;
    if (!fs.existsSync(file.path)) return fail(`${input.list} was not found.`);
    if (fs.statSync(file.path).size > 5 * 1024 * 1024) return fail("That list is over 5 MB.");
    const text = fs.readFileSync(file.path, "utf8");
    const rows = require(path.join(ELECTRON, "csv-table.cjs")).parse(text).rows;
    return P.fromRows(
      items.filter((item) => item.path !== file.path),
      rows,
    );
  }

  const summary = (changes, extra) => ({
    changes: changes.slice(0, SHOWN).map((c) => ({ from: c.from, to: c.to })),
    count: changes.length,
    ...(changes.length > SHOWN ? { more: changes.length - SHOWN } : {}),
    ...extra,
  });

  /** Everything up to the rename itself; `write` is the action that will do it. */
  async function prepare(rule, input, ctx, { write }) {
    const rt = runtime(ctx);
    const got = gather(input, ctx, rt, write);
    if (!got.ok) return got;
    const wantsMeta =
      NEEDS_META.has(rule) ||
      (rule === "date_prefix" && input.source !== "modified") ||
      (rule === "number" && input.order === "taken");
    if (wantsMeta) for (const item of got.items) item.meta = readMeta(item.path);
    const named = await apply(rule, input, ctx, rt, got.items);
    if (named.ok === false) return named;
    const checked = P.check(named.entries, {
      taken: (dir) => fs.readdirSync(dir),
      // Clean-up, photo names and transliteration naturally meet (two shots in one second): the later one is numbered.
      onConflict:
        input.onConflict ||
        (["clean_names", "from_exif", "transliterate_names"].includes(rule) ? "number" : "stop"),
    });
    checked.skipped.push(...got.refused);
    return {
      ok: true,
      folder: got.folder,
      looked: got.items.length,
      notFound: named.notFound || [],
      ...checked,
    };
  }

  const describe = (plan) => ({
    unchanged: plan.unchanged,
    ...(plan.skipped.length
      ? { skipped: plan.skipped.slice(0, SHOWN), skippedCount: plan.skipped.length }
      : {}),
    ...(plan.notFound.length ? { notFound: plan.notFound.slice(0, SHOWN) } : {}),
  });

  async function preview(input, ctx) {
    const rule = String(input.rule || "");
    if (!RULES.includes(rule)) return fail(`The rule is one of: ${RULES.join(", ")}.`);
    const plan = await prepare(rule, input, ctx, { write: false });
    if (!plan.ok) return plan;
    const { changes, problems } = plan;
    const answer = problems.length
      ? `${problems.length} name${problems.length === 1 ? " has" : "s have"} a problem, so nothing would be renamed: ${problems[0].from} → ${problems[0].to}: ${problems[0].problem}.`
      : changes.length
        ? `${changes.length} of ${plan.looked} would be renamed, for example ${changes[0].from} → ${changes[0].to}. Nothing was changed yet.`
        : `No name would change (${plan.looked} looked at).`;
    return {
      ok: true,
      ready: changes.length > 0 && !problems.length,
      ...summary(changes, describe(plan)),
      problems: problems.slice(0, SHOWN),
      answer,
    };
  }

  const renameBy = (rule) => async (input, ctx) => {
    if (!rootOf(ctx, input))
      return fail("No FRIDAY folder is selected, so an undo could not be kept.");
    const plan = await prepare(rule, input, ctx, { write: true });
    if (!plan.ok) return plan;
    const { changes, problems } = plan;
    if (problems.length)
      return fail(
        `Nothing was renamed: ${problems[0].from} → ${problems[0].to}: ${problems[0].problem}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ""}.`,
        { problems: problems.slice(0, SHOWN), ...describe(plan) },
      );
    if (!changes.length)
      return {
        ok: true,
        ...summary(changes, describe(plan)),
        answer: `No name needed to change (${plan.looked} looked at).`,
      };
    if (input.probe) return { ok: true, probe: true, ...summary(changes, describe(plan)) };
    const book = books(ctx, input);
    const entry = book.open(rule, plan.folder, changes);
    const got = J.run(changes, entry.id, deps.rename);
    if (!got.ok) {
      if (!got.stuck.length) {
        book.drop(entry.id);
        return fail(`${got.error}. Every name was put back, so nothing was renamed.`);
      }
      return fail(
        `${got.error}. ${got.stuck.length} could not be put back; close other programs and run undo_last.`,
        { stuck: got.stuck, undo: entry.id },
      );
    }
    book.save({ ...entry, state: "done" });
    const before = new Set(changes.map((row) => P.keyOf(path.join(row.dir, row.from))));
    // A swap or a chain of names goes back in one piece only through undo_last.
    const takeBack = changes.some((row) => before.has(P.keyOf(path.join(row.dir, row.to))))
      ? null
      : require(path.join(ELECTRON, "agent-files.cjs")).writeUndo(
          changes.map((row) => ({
            from: path.join(row.dir, row.from),
            dest: path.join(row.dir, row.to),
          })),
          { workspaceRoot: rootOf(ctx, input) },
        );
    return {
      ok: true,
      ...summary(changes, describe(plan)),
      undo: entry.id,
      ...(takeBack ? { takeBack } : {}),
      answer: `Renamed ${changes.length}, for example ${changes[0].from} → ${changes[0].to}. Say "undo the rename" to put the old names back.`,
    };
  };

  async function undoLast(input, ctx) {
    const book = books(ctx, input);
    const entry = input.id
      ? book.read(String(input.id))
      : book.list().find((row) => row.state !== "undone");
    if (!entry)
      return fail(input.id ? "There is no rename with that id." : "There is no rename to undo.");
    if (entry.state === "undone") return fail("That rename was already undone.");
    const rt = runtime(ctx);
    for (const item of entry.items) {
      // The journal is a file like any other: its names are checked again before anything moves.
      const plain = [item.from, item.to].every(
        (name) =>
          typeof name === "string" && name && path.basename(name) === name && !/[\\/]/.test(name),
      );
      const allowed =
        plain && rt.resolveWrite(scope(ctx, input), path.join(String(item.dir), item.from));
      if (!plain || !allowed.ok)
        return fail(
          plain ? allowed.error : "The record of that rename is damaged, so it was not used.",
        );
    }
    const { back, missing } = J.locate(entry);
    const leaving = new Set(back.map((item) => P.keyOf(path.join(item.dir, item.from))));
    const blocked = back.filter((item) => {
      const to = path.join(item.dir, item.to);
      return J.there(to) && !leaving.has(P.keyOf(to));
    });
    const moves = back.filter((item) => !blocked.includes(item));
    if (input.probe) return { ok: true, probe: true, count: moves.length };
    if (blocked.length) {
      return fail(
        `Nothing was changed: ${blocked[0].to} exists again in the folder${blocked.length > 1 ? ` (and ${blocked.length - 1} more)` : ""}. Move it away, then undo again.`,
        { blocked: blocked.map((item) => item.to).slice(0, SHOWN) },
      );
    }
    if (!moves.length && missing.length)
      return fail("The renamed files are no longer there, so there is nothing to undo.", {
        missing,
      });
    book.save({ ...entry, state: "undoing" });
    const got = J.run(moves, J.undoId(entry.id), deps.rename);
    if (!got.ok) {
      if (!got.stuck.length) book.save(entry);
      return fail(
        `${got.error}. ${got.stuck.length ? "Some names could not be put back; run undo_last again." : "Nothing was changed."}`,
      );
    }
    book.save({ ...entry, state: "undone" });
    return {
      ok: true,
      count: moves.length,
      changes: moves.slice(0, SHOWN).map((item) => ({ from: item.from, to: item.to })),
      ...(missing.length ? { missing: missing.slice(0, SHOWN) } : {}),
      answer: `Put ${moves.length} old name${moves.length === 1 ? "" : "s"} back${missing.length ? `; ${missing.length} no longer exist${missing.length === 1 ? "s" : ""}` : ""}.`,
    };
  }

  async function history(input, ctx) {
    const list = books(ctx, input).list();
    const limit = Number(input.limit) || 10;
    const renames = list.slice(0, limit).map((entry) => ({
      id: entry.id,
      at: new Date(entry.at).toISOString(),
      rule: entry.rule,
      folder: entry.folder,
      count: entry.items.length,
      state:
        { done: "renamed", undone: "undone", started: "interrupted", undoing: "undo interrupted" }[
          entry.state
        ] || entry.state,
      example: entry.items[0] ? { from: entry.items[0].from, to: entry.items[0].to } : null,
    }));
    return {
      ok: true,
      renames,
      total: list.length,
      answer: renames.length
        ? `${list.length} rename${list.length === 1 ? "" : "s"} kept. The last: ${renames[0].count} in ${path.basename(renames[0].folder)} by ${renames[0].rule} (${renames[0].state}).`
        : "No bulk rename has been done yet.",
    };
  }

  const ACTIONS = {
    preview,
    ...Object.fromEntries(RULES.map((rule) => [rule, renameBy(rule)])),
    undo_last: undoLast,
    history,
  };

  /** run({ action, ...params }, ctx) — one toolkit, many actions. */
  async function run(input = {}, ctx = {}) {
    const { action, ...params } = input && typeof input === "object" ? input : {};
    const name = String(action || "");
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
      return fail(
        `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
      );
    try {
      return await ACTIONS[name](params, ctx || {});
    } catch (error) {
      return { ok: false, action: name, error: String((error && error.message) || error) };
    }
  }

  return { run, actions: Object.keys(ACTIONS) };
}

const shipped = create();

module.exports = { run: shipped.run, actions: shipped.actions, create };
