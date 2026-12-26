/**
 * FRIDAY · packs: sets of capabilities of every kind behind one switch.
 *
 * A pack owns no switch of its own. Turning it on turns on, in the one switch store (capabilities.cjs), what in it is off,
 * and writes down first how each of those switches stood; turning it off puts exactly those back. What was on before, what
 * the owner switched by hand meanwhile, and what another pack that is on still needs, stays as it is. Nothing skips a
 * question: a plugin that asks for a permission stays silent until the owner allows it, a write still asks before it runs,
 * and an action that ships off stays off.
 *
 * The owner's own packs and what each pack changed are in <workspace>/config/capability-packs.json. A pack leaves as one
 * zip: its list, the owner's prompts in it, and each item the owner added, written by the engine's own export and read back
 * by its own import. Everything else is handed in, so a test needs no Electron.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { PACKS } = require("./capability-pack-list.cjs");
const { readJsonSafe, writeJsonSafe } = require("./safe-write.cjs");

const ITEM =
  /^(?:agents|skills|tools|plugins|modules|workflows)\/[a-z0-9._-]+(?:\/[a-z0-9._-]+)?$/i;
const MAX_PACKS = 100;
const MAX_ITEMS = 200;
const LIST_FILE = "friday-pack.json";

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const own = (record, key) => Object.prototype.hasOwnProperty.call(record, key);
const oneLine = (value, max) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const same = (text) => oneLine(text, 200).normalize("NFKC").toLocaleLowerCase("en");
const treeOf = (id) => String(id).split("/")[0];

const itemIds = (value) => [
  ...new Set(
    (Array.isArray(value) ? value : [])
      .map((id) => String(id ?? "").trim())
      .filter((id) => ITEM.test(id) && !id.includes("..")),
  ),
];

/** What an item asks of the owner once it is on, in one line, or "". */
function asksOf(item, plugin) {
  if (plugin?.needsGrant) return "asks for your permission first";
  if (plugin?.granted === true && plugin.permissions?.length) return "";
  if (item.tree === "workflows")
    return item.risk === "safe"
      ? "runs by itself at its time or event"
      : "runs by itself at its time or event; a step that changes something asks";
  if (item.risk === "exec") return "may run programs; asks before each run";
  if (item.risk === "write") return "changes files or settings; asks before each run";
  return "";
}

/**
 * `deps`: root(), items() (the listed capabilities), record() (the raw switches), switchMany(changes) ->
 * { ok, applied, refused, error }, plugins() (id -> { needsGrant, granted, permissions }), halted(), now(), newId(),
 * prompts ({ library, exportText, importText }), exportItem(id, zip), importItem(zip, tree), archive(folder, zip),
 * extract(zip, folder).
 */
function createPacks(deps) {
  const now = deps.now || (() => Date.now());
  const newId = deps.newId || (() => crypto.randomBytes(5).toString("hex"));
  const fileOf = () => {
    const root = deps.root();
    return root ? path.join(root, "config", "capability-packs.json") : null;
  };

  function read() {
    const file = fileOf();
    const empty = { version: 1, packs: [], on: {} };
    if (!file) return empty;
    if (!fs.existsSync(file) && !fs.existsSync(`${file}.bak`)) return empty;
    const { value } = readJsonSafe(file, null);
    if (!isRecord(value))
      throw new Error("The saved packs cannot be read. They were left as they are.");
    return {
      ...value,
      version: 1,
      packs: (Array.isArray(value.packs) ? value.packs : []).filter(
        (row) => isRecord(row) && typeof row.id === "string" && typeof row.name === "string",
      ),
      on: isRecord(value.on) ? value.on : {},
    };
  }
  function write(state) {
    const file = fileOf();
    if (!file) throw new Error("No FRIDAY workspace is selected.");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonSafe(file, state, 2);
  }

  const packsOf = (state) => [
    ...PACKS.map((row) => ({ ...row, origin: "friday" })),
    ...state.packs.map((row) => ({
      id: row.id,
      name: oneLine(row.name, 60),
      names: [],
      about: oneLine(row.about, 200),
      prompts: Array.isArray(row.prompts) ? row.prompts.map(String).slice(0, 100) : [],
      items: itemIds(row.items).slice(0, MAX_ITEMS),
      origin: "mine",
      updatedAt: Number(row.updatedAt) || 0,
    })),
  ];

  /** The listed item an id means now: the id itself, or the one that took it over. */
  const finder = (items) => {
    const byId = new Map(items.map((item) => [item.id, item]));
    const byOld = new Map();
    for (const item of items)
      for (const old of Array.isArray(item.aliases) ? item.aliases : [])
        if (String(old).startsWith(`${item.tree}/`)) byOld.set(old, item);
    return (id) => byId.get(id) || byOld.get(id) || null;
  };

  function view(row, state, find, plugins) {
    const items = row.items.map((id) => {
      const item = find(id);
      if (!item)
        return {
          id,
          tree: treeOf(id),
          name: id.split("/").pop(),
          missing: true,
          on: false,
          asks: "",
        };
      const plugin = item.tree === "plugins" ? plugins.get(item.id) : null;
      return {
        id: item.id,
        tree: item.tree,
        name: item.name,
        summary: oneLine(item.summary || item.description, 160),
        on: item.enabled === true,
        risk: item.risk || "safe",
        origin: item.origin === "workspace" ? "workspace" : "app",
        asks: asksOf(item, plugin),
        ...(plugin?.needsGrant ? { needsGrant: true } : {}),
        ...(item.needs?.length ? { needs: item.needs } : {}),
      };
    });
    const known = items.filter((item) => !item.missing);
    const record = state.on[row.id];
    return {
      ...row,
      items,
      total: known.length,
      onCount: known.filter((item) => item.on).length,
      on: isRecord(record),
      ...(isRecord(record) ? { since: Number(record.at) || 0 } : {}),
    };
  }

  function look() {
    const state = read();
    const items = deps.items();
    const find = finder(items);
    const plugins = deps.plugins();
    return { state, find, rows: packsOf(state).map((row) => view(row, state, find, plugins)) };
  }

  function list() {
    return { ok: true, packs: look().rows };
  }

  /** A pack by id or by its name in any language, or the answer that says why not. */
  function pick(rows, wanted) {
    const text = String(wanted ?? "").trim();
    const byId = rows.find((row) => row.id === text);
    if (byId) return { row: byId };
    const want = same(text);
    if (!want) return { answer: fail("Say which pack.") };
    const names = (row) => [row.name, ...row.names, row.id.split("/").pop()].map(same);
    const exact = rows.filter((row) => names(row).includes(want));
    if (exact.length) return { row: exact.at(-1) };
    const words = want.split(/[\s-]+/);
    const found = rows.filter((row) =>
      names(row).some((name) => words.every((word) => name.split(/[\s-]+/).includes(word))),
    );
    if (found.length === 1) return { row: found[0] };
    return {
      answer: fail(
        found.length
          ? `More than one pack fits “${text}”: ${found.map((row) => row.name).join(", ")}.`
          : `No pack is called “${text}”.`,
        found.length ? { needsChoice: true } : { notFound: true },
      ),
    };
  }

  /**
   * How a switch stood: on, off, or null for "as it ships". A toolkit is never given back to "as it ships": that would
   * also wipe what the owner chose for its single actions.
   */
  const stood = (record, id) => {
    if (own(record, id) && typeof record[id] === "boolean") return record[id];
    return treeOf(id) === "tools" ? false : null;
  };

  /** Turns on what is off in the pack; how each of those switches stood is written first. */
  async function turnOn(wanted) {
    if (deps.halted())
      return fail("Stop everything is on, so nothing was started. Turn it off first.");
    const { state, rows } = look();
    const hit = pick(rows, wanted);
    if (hit.answer) return hit.answer;
    const { row } = hit;
    const off = row.items.filter((item) => !item.missing && !item.on);
    const record = deps.record();
    const before = isRecord(state.on[row.id]?.was) ? { ...state.on[row.id].was } : {};
    // Not over what is remembered already: a pack turned on twice still knows the first state.
    for (const item of off) if (!own(before, item.id)) before[item.id] = stood(record, item.id);
    state.on[row.id] = { at: state.on[row.id]?.at || now(), was: before };
    write(state);
    const done = off.length
      ? await deps.switchMany(off.map((item) => ({ id: item.id, enabled: true })))
      : { ok: true, applied: [], refused: [] };
    const after = look();
    const now_ = after.rows.find((one) => one.id === row.id);
    const changed = off.filter((item) => now_.items.find((one) => one.id === item.id)?.on);
    // A switch that was refused is not the pack's to put back.
    const kept = after.state.on[row.id];
    for (const item of off) if (!changed.includes(item)) delete kept.was[item.id];
    if (off.length && !changed.length) {
      delete after.state.on[row.id];
      write(after.state);
      return fail(done.error || done.refused?.[0]?.reason || "None of it could be turned on.", {
        refused: done.refused || [],
      });
    }
    write(after.state);
    return {
      ok: true,
      id: row.id,
      name: row.name,
      changed: changed.map((item) => item.name),
      already: now_.total - off.length,
      refused: (done.refused || []).map((one) => ({
        name: row.items.find((item) => item.id === one.id)?.name || one.id,
        reason: one.reason,
      })),
      missing: now_.items.filter((item) => item.missing).map((item) => item.name),
      waiting: now_.items
        .filter((item) => item.needsGrant)
        .map((item) => ({ id: item.id, name: item.name })),
      pack: now_,
    };
  }

  /** Puts back what the pack turned on, but nothing the owner changed since and nothing another pack still needs. */
  async function turnOff(wanted) {
    const { state, rows, find } = look();
    const hit = pick(rows, wanted);
    if (hit.answer) return hit.answer;
    const { row } = hit;
    const held = state.on[row.id];
    if (!isRecord(held))
      return {
        ok: true,
        id: row.id,
        name: row.name,
        already: true,
        changed: [],
        kept: [],
        pack: row,
      };
    const was = isRecord(held.was) ? held.was : {};
    const others = rows.filter((one) => one.id !== row.id && one.on);
    const changes = [];
    const kept = [];
    for (const [id, before] of Object.entries(was)) {
      const item = find(id);
      if (!item || item.enabled !== true) continue;
      const needer = others.find((one) => one.items.some((part) => part.id === item.id));
      if (needer) {
        // The other pack takes over the memory of it, so the last one that is turned off puts it back.
        const memory = state.on[needer.id];
        memory.was = isRecord(memory.was) ? memory.was : {};
        if (!own(memory.was, id)) memory.was[id] = before;
        kept.push({ name: item.name, why: `${needer.name} is on` });
        continue;
      }
      changes.push({ id: item.id, enabled: before === null ? null : before === true });
    }
    const done = changes.length
      ? await deps.switchMany(changes)
      : { ok: true, applied: [], refused: [] };
    if (!done.ok && !done.applied?.length)
      return fail(done.error || "The switches could not be saved. Nothing was changed.");
    delete state.on[row.id];
    write(state);
    const after = look();
    const names = changes
      .map((change) => after.find(change.id))
      .filter((item) => item && item.enabled !== true)
      .map((item) => item.name);
    return {
      ok: true,
      id: row.id,
      name: row.name,
      changed: names,
      kept,
      pack: after.rows.find((one) => one.id === row.id),
    };
  }

  /* ------------------------------------------------------------ own packs */

  /** Makes a pack or changes one of the owner's. Every item must be installed here. */
  function save(input) {
    const { state, rows, find } = look();
    const old = input.id ? state.packs.find((row) => row.id === input.id) : null;
    if (input.id && !old)
      return fail("That pack comes with FRIDAY. Make your own copy of it, then change that.");
    const name = oneLine(input.name ?? old?.name, 60);
    if (!name) return fail("Give the pack a name.");
    if (
      rows.some(
        (row) => row.id !== old?.id && [row.name, ...row.names].some((n) => same(n) === same(name)),
      )
    )
      return fail(`A pack called “${name}” is there already. Use another name.`, { exists: true });
    if (!old && state.packs.length >= MAX_PACKS)
      return fail(`You have ${MAX_PACKS} packs. Delete one first.`);
    const wanted = itemIds(input.items ?? old?.items);
    const items = [
      ...new Set(wanted.map((id) => find(id)?.id || (old?.items.includes(id) ? id : ""))),
    ].filter(Boolean);
    if (!items.length) return fail("Put at least one thing in the pack.");
    if (items.length > MAX_ITEMS) return fail(`A pack holds at most ${MAX_ITEMS} things.`);
    const row = {
      ...(old || { id: `mine/${newId()}`, createdAt: now() }),
      name,
      about: oneLine(input.about ?? old?.about, 200),
      prompts: [...new Set((input.prompts ?? old?.prompts ?? []).map(String))].slice(0, 100),
      items,
      updatedAt: now(),
    };
    state.packs = old
      ? state.packs.map((one) => (one.id === row.id ? row : one))
      : [...state.packs, row];
    write(state);
    return { ok: true, id: row.id, name: row.name, replaced: Boolean(old), items: items.length };
  }

  function remove(id) {
    const state = read();
    const row = state.packs.find((one) => one.id === id);
    if (!row) return fail("Only a pack of your own can be deleted.");
    if (isRecord(state.on[id]))
      return fail(`Turn “${row.name}” off first, so your switches go back.`);
    state.packs = state.packs.filter((one) => one.id !== id);
    write(state);
    return { ok: true, id, name: row.name, undo: { row } };
  }

  function bringBack(undo) {
    const row = isRecord(undo) ? undo.row : null;
    if (!isRecord(row) || !/^mine\/[\w-]+$/.test(String(row.id)) || !oneLine(row.name, 60))
      return fail("There is nothing to bring back.");
    const state = read();
    if (state.packs.some((one) => one.id === row.id)) return fail("It is already there.");
    state.packs.push({ ...row, items: itemIds(row.items) });
    write(state);
    return { ok: true, id: row.id, name: row.name };
  }

  /* ------------------------------------------------------------ one file */

  const workDir = () => {
    const parent = path.join(deps.root(), "temporary", "processing");
    fs.mkdirSync(parent, { recursive: true });
    return fs.mkdtempSync(path.join(parent, "pack-"));
  };
  const promptIds = (row, library) =>
    library
      .filter(
        (one) =>
          one.origin === "mine" &&
          (row.prompts.includes(one.id) || row.prompts.includes(one.category)),
      )
      .map((one) => one.id);

  /** The pack as one zip: its list, the owner's prompts in it and every item he added. */
  async function exportPack(wanted, dest) {
    const { rows } = look();
    const hit = pick(rows, wanted);
    if (hit.answer) return hit.answer;
    const { row } = hit;
    const work = workDir();
    try {
      const folder = path.join(work, "pack");
      fs.mkdirSync(path.join(folder, "items"), { recursive: true });
      const added = [];
      const left = [];
      for (const item of row.items.filter((one) => one.origin === "workspace")) {
        const file = `items/${added.length + 1}-${item.id.split("/").pop()}.zip`;
        const done = await deps.exportItem(item.id, path.join(folder, ...file.split("/")));
        if (done.ok) added.push({ id: item.id, file });
        else left.push({ name: item.name, reason: done.error });
      }
      const ids = promptIds(row, deps.prompts.library().prompts);
      const said = ids.length ? deps.prompts.exportText({ ids }) : { ok: false };
      const list = {
        friday: "pack",
        version: 1,
        name: row.name,
        about: row.about,
        items: row.items.map((item) => item.id),
        prompts: row.prompts.filter((key) => !ids.includes(key)),
        added,
        ...(said.ok ? { library: JSON.parse(said.text) } : {}),
      };
      fs.writeFileSync(path.join(folder, LIST_FILE), `${JSON.stringify(list, null, 2)}\n`);
      const packed = await deps.archive(folder, dest);
      return packed.ok
        ? {
            ok: true,
            path: dest,
            name: row.name,
            items: list.items.length,
            added: added.length,
            left,
          }
        : packed;
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** The list file of an unpacked zip, also when the zip has one folder around it. */
  function listIn(folder) {
    const places = [
      folder,
      ...fs
        .readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(folder, entry.name)),
    ];
    const at = places.find((place) => fs.existsSync(path.join(place, LIST_FILE)));
    if (!at || fs.statSync(path.join(at, LIST_FILE)).size > 5 * 1024 * 1024) return null;
    try {
      const value = JSON.parse(fs.readFileSync(path.join(at, LIST_FILE), "utf8"));
      return isRecord(value) && value.friday === "pack" ? { at, value } : null;
    } catch {
      return null;
    }
  }

  /** Reads a pack file. What it brings goes through the engine's import with its test; the pack itself starts off. */
  async function importPack(file) {
    const work = workDir();
    try {
      const folder = path.join(work, "in");
      const got = await deps.extract(file, folder);
      if (!got.ok) return got;
      const found = listIn(folder);
      if (!found) return fail("That file is not a FRIDAY pack.");
      const { at, value } = found;
      const installed = [];
      const left = [];
      const moved = new Map();
      const there = finder(deps.items());
      for (const row of (Array.isArray(value.added) ? value.added : []).slice(0, MAX_ITEMS)) {
        const id = itemIds([row?.id])[0];
        const name = path.basename(String(row?.file || ""));
        const zip = path.join(at, "items", name);
        if (!id || !/\.zip$/i.test(name) || !fs.existsSync(zip)) continue;
        if (there(id)) {
          left.push({ name: there(id).name, reason: "you have one already, so yours was kept" });
          continue;
        }
        const done = await deps.importItem(zip, treeOf(id));
        const new_ = done.installed?.[0];
        if (done.ok && new_) {
          installed.push(new_);
          moved.set(id, new_);
        } else
          left.push({ name: id.split("/").pop(), reason: done.error || "it could not be added" });
      }
      let prompts = 0;
      if (isRecord(value.library)) {
        const said = deps.prompts.importText({
          text: JSON.stringify(value.library),
          file: path.basename(file),
        });
        prompts = said.ok ? said.added : 0;
      }
      const wanted = itemIds(value.items).map((id) => moved.get(id) || id);
      const { rows, find } = look();
      const here = wanted.filter((id) => find(id));
      const taken = (name) =>
        rows.some((one) => [one.name, ...one.names].some((n) => same(n) === same(name)));
      const base = oneLine(value.name, 50) || "Imported pack";
      let name = base;
      for (let n = 2; taken(name); n += 1) name = `${base} (${n})`;
      const kept = save({
        name,
        about: value.about,
        items: here,
        prompts: (Array.isArray(value.prompts) ? value.prompts : []).map(String),
      });
      if (!kept.ok) return kept;
      return {
        ...kept,
        installed: installed.length,
        prompts,
        missing: wanted.length - here.length,
        left,
      };
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** The owner's packs and what each changed, for the combined backup. */
  const backup = () => ({ ok: true, data: { packs: read().packs } });
  function restore(data) {
    if (!isRecord(data) || !Array.isArray(data.packs)) return fail("This is no backup of packs.");
    const state = read();
    let count = 0;
    for (const row of data.packs.slice(0, MAX_PACKS)) {
      if (!isRecord(row) || !/^mine\/[\w-]+$/.test(String(row.id)) || !oneLine(row.name, 60))
        continue;
      if (state.packs.some((one) => one.id === row.id || same(one.name) === same(row.name)))
        continue;
      state.packs.push({
        id: row.id,
        name: oneLine(row.name, 60),
        about: oneLine(row.about, 200),
        prompts: Array.isArray(row.prompts) ? row.prompts.map(String).slice(0, 100) : [],
        items: itemIds(row.items).slice(0, MAX_ITEMS),
        createdAt: Number(row.createdAt) || now(),
        updatedAt: Number(row.updatedAt) || now(),
      });
      count += 1;
    }
    if (count) write(state);
    return { ok: true, count };
  }

  return {
    list,
    find: (wanted) => {
      const hit = pick(look().rows, wanted);
      return hit.answer || { ok: true, pack: hit.row };
    },
    turnOn,
    turnOff,
    save,
    remove,
    bringBack,
    exportPack,
    importPack,
    backup,
    restore,
  };
}

module.exports = { createPacks };
