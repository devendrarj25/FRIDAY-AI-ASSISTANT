/**
 * FRIDAY · where the file of a local model lies (GGUF: the model, its vision part, its draft head).
 *
 * A model keeps one name on this PC, its tag ("gemma4:e4b-it-qat"). Which program serves it is another matter, so this
 * file answers for all of them: which file is that tag. First match wins:
 *   1. a FRIDAY folder with a record (`.friday-model.json`): models/chat/<slug>, models/imported/<slug>, models/<id>
 *   2. an Ollama store that holds the tag whole: its blobs are plain GGUF files and are read in place, never copied
 * `linkIntoOllama` goes the other way: a file of the FRIDAY folder joins Ollama's store as a hard link, so the second
 * runner serves the same bytes. On another drive there is no link, and nothing is copied.
 *
 * Synchronous and read-only but for `writeRecord` and `linkIntoOllama`. The walks run in the disk worker
 * (electron/scan-worker.cjs, job "chat-files"); a single `find` reads one small file and is cheap enough anywhere.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const RECORD = ".friday-model.json";
/** The folders of the FRIDAY root whose children may carry a record, in the order they are asked. */
const HOMES = [["models", "chat"], ["models", "imported"], ["models", "local"], ["models"]];
const HEX64 = /^[a-f0-9]{64}$/;
const SAMPLING = [
  "temperature",
  "top_k",
  "top_p",
  "min_p",
  "presence_penalty",
  "frequency_penalty",
  "repeat_penalty",
];

/** "Qwen3.5:2B" and "qwen3.5:2b:latest" are one tag. */
function tagKey(tag) {
  return String(tag ?? "")
    .trim()
    .toLowerCase()
    .replace(/:latest$/, "");
}

/**
 * The tag as a folder name and as a llama.cpp model name. It must not hold a ":" (llama.cpp reads what follows as a
 * quantisation and renames the model), so every character outside [A-Za-z0-9._-] becomes "--". Only the plain form
 * `name:variant` is turned back into one tag; any other one gets six characters of its hash, so two tags never meet.
 */
function slugOf(tag) {
  const key = tagKey(tag);
  const slug = key.replace(/[^a-z0-9._-]/g, "--");
  const plain =
    /^[a-z0-9._-]+(:[a-z0-9._-]+)?$/.test(key) && !key.includes("--") && key !== "default";
  if (plain) return slug;
  const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 6);
  return `${slug.slice(0, 80)}-${hash}`;
}

/** The name llama.cpp serves this tag under. `all` are the other tags served beside it: a name is never given twice. */
function nameOf(tag, all = []) {
  const slug = slugOf(tag);
  const key = tagKey(tag);
  const taken = (Array.isArray(all) ? all : []).some(
    (other) => tagKey(other) !== key && slugOf(other) === slug,
  );
  return taken
    ? `${slug}-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 6)}`
    : slug;
}

/** Where FRIDAY keeps the files of a tag she fetched herself. */
const folderOf = (root, tag) => path.join(root, "models", "chat", slugOf(tag));

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function sizeOf(file) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? stat.size : -1;
  } catch {
    return -1;
  }
}

/* ------------------------------------------------------------------ the pins of the chat table */

let pinMemo = null;
let tiersMemo;
/** config/chat-tiers.json, read once: it ships with the app and does not change while it runs. */
function chatTiers() {
  if (tiersMemo === undefined) {
    try {
      tiersMemo = require("./resource-paths.cjs").readConfigJson("chat-tiers.json", null)?.value;
    } catch {
      tiersMemo = null;
    }
  }
  return tiersMemo ?? null;
}
/**
 * The official GGUF of a tag, `{ gguf: { repo, file, sizeHint, base }, mmproj: { repo, file, sizeHint } | null }`, merged
 * over every row of config/chat-tiers.json that names the tag (a row may leave out the vision part another one lists).
 * Null when the table has no GGUF for it.
 */
function pinOf(tag, tiers) {
  let table;
  if (tiers) table = collectPins(tiers);
  else {
    pinMemo ??= collectPins(chatTiers());
    table = pinMemo;
  }
  return table.get(tagKey(tag)) || null;
}

function collectPins(tiers) {
  const pins = new Map();
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node.ollamaTag === "string" && node.gguf?.repo && node.gguf?.file) {
      const key = tagKey(node.ollamaTag);
      const known = pins.get(key) || { gguf: { ...node.gguf }, mmproj: null };
      if (!known.mmproj && node.mmproj?.file)
        known.mmproj = { repo: node.mmproj.repo || node.gguf.repo, ...node.mmproj };
      pins.set(key, known);
    }
    Object.values(node).forEach(visit);
  };
  visit(tiers);
  return pins;
}

/* ------------------------------------------------------------------ files with a record */

/** `.friday-model.json` of one folder as a row, or null: the files must be there with the size the record says. */
function readRecord(dir) {
  const record = readJson(path.join(dir, RECORD));
  if (!record || record.schema !== 1 || !tagKey(record.tag) || !record.file) return null;
  const inside = (name) => {
    // A record names files of its own folder only.
    const file = path.resolve(dir, String(name || ""));
    const rel = path.relative(dir, file);
    return name && rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? file : "";
  };
  const model = inside(record.file);
  const bytes = model ? sizeOf(model) : -1;
  if (bytes <= 0 || (Number(record.size) > 0 && Number(record.size) !== bytes)) return null;
  const part = (entry) => {
    const file = entry ? inside(typeof entry === "string" ? entry : entry.file) : "";
    const have = file ? sizeOf(file) : -1;
    const want = Number(entry?.size) || 0;
    return have > 0 && (!want || want === have) ? { file, bytes: have } : null;
  };
  const mmproj = part(record.mmproj);
  const draft = part(record.draft);
  // The other parts of a split model lie beside the first one, where llama.cpp finds them by their names.
  const shards = (Array.isArray(record.shards) ? record.shards : []).map(part);
  if (shards.some((shard) => !shard)) return null;
  return {
    tag: String(record.tag),
    model,
    mmproj: mmproj?.file || null,
    draft: draft?.file || null,
    source: "friday",
    mtimeMs: mtimeOf(model),
    bytes: [mmproj, draft, ...shards].reduce((sum, row) => sum + (row?.bytes || 0), bytes),
    ...(shards.length ? { shards: shards.map((shard) => shard.file) } : {}),
    dir,
    kind: record.kind ? String(record.kind) : null,
    params: record.params && typeof record.params === "object" ? record.params : null,
    quant: record.quant ? String(record.quant) : null,
  };
}

function childFolders(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

/**
 * Write the record of a model that lies under the FRIDAY folder. `record`: `{ file, size, repo?, commit?, sha256?,
 * mmproj?: { file, size, sha256 }, shards?: [{ file, size }], draft?, kind?, params?, quant? }`, files named relative to their folder; `dir` when it
 * is not the tag's own folder. Atomic. Returns the row `find` answers from then on, or null.
 */
function writeRecord(root, tag, record = {}, { dir = folderOf(root, tag) } = {}) {
  const file = path.join(dir, RECORD);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      tmp,
      `${JSON.stringify({ schema: 1, tag: tagKey(tag), ...record }, null, 2)}\n`,
    );
    fs.renameSync(tmp, file);
    const row = readRecord(dir);
    return row && { ...row, name: nameOf(row.tag) };
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* it was never written */
    }
    return null;
  }
}

/* ------------------------------------------------------------------ files in an Ollama store */

/** The Ollama stores of this PC, the one in use first. */
function ollamaStores({ root, env = process.env, homeDir } = {}) {
  const out = [];
  const add = (dir) => {
    if (dir && !out.some((seen) => path.resolve(seen) === path.resolve(dir))) out.push(dir);
  };
  add(String(env?.OLLAMA_MODELS || "").trim());
  add(path.join(homeDir || require("node:os").homedir(), ".ollama", "models"));
  if (root) add(path.join(root, "models", "ollama"));
  return out;
}

/** The name Ollama writes for a manifest path: `library` and its own host are left out. */
function tagOfParts(host, namespace, name, variant) {
  const ns = host === "registry.ollama.ai" && namespace === "library" ? "" : `${namespace}/`;
  const at = host === "registry.ollama.ai" ? "" : `${host}/`;
  return `${at}${ns}${name}:${variant}`;
}

function partsOfTag(tag) {
  const raw = String(tag ?? "").trim();
  const slash = raw.lastIndexOf("/");
  const colon = raw.indexOf(":", slash + 1);
  const variant = colon > 0 ? raw.slice(colon + 1) : "latest";
  const names = (colon > 0 ? raw.slice(0, colon) : raw).split("/");
  if (names.some((part) => !part || part === "." || part === "..") || /[\\/]/.test(variant))
    return null;
  if (!variant || variant === "." || variant === "..") return null;
  if (names.length === 1) return ["registry.ollama.ai", "library", names[0], variant];
  if (names.length === 2) return ["registry.ollama.ai", ...names, variant];
  return names.length === 3 ? [...names, variant] : null;
}

/** One manifest as a row, or null: every layer must be whole, and it must be one GGUF llama.cpp can open by itself. */
function readManifest(store, parts) {
  const manifest = readJson(path.join(store, "manifests", ...parts));
  const layers = [manifest?.config, ...(Array.isArray(manifest?.layers) ? manifest.layers : [])]
    .filter((layer) => layer?.digest)
    .map((layer) => ({
      type: String(layer.mediaType || "")
        .split(".")
        .pop(),
      digest: String(layer.digest).toLowerCase(),
      size: Number(layer.size) || 0,
    }));
  if (layers.length < 2) return null;
  const blobOf = (layer) => path.join(store, "blobs", layer.digest.replace(":", "-"));
  for (const layer of layers)
    if (!/^sha256:[0-9a-f]{64}$/.test(layer.digest) || sizeOf(blobOf(layer)) !== layer.size)
      return null;
  const of = (type) => layers.filter((layer) => layer.type === type);
  const models = of("model");
  // Several parts have no names llama.cpp could join them by, and an add-on (LoRA) is applied by Ollama itself.
  if (models.length !== 1 || of("adapter").length) return null;
  const config = readJson(blobOf(layers[0])) || {};
  if (config.model_format && config.model_format !== "gguf") return null;
  const params = of("params")[0] ? readJson(blobOf(of("params")[0])) : null;
  const seen = new Set();
  const bytes = layers.slice(1).reduce((sum, layer) => {
    if (seen.has(layer.digest)) return sum;
    seen.add(layer.digest);
    return sum + layer.size;
  }, 0);
  return {
    tag: tagKey(tagOfParts(...parts)),
    model: blobOf(models[0]),
    mmproj: of("projector")[0] ? blobOf(of("projector")[0]) : null,
    draft: of("draft")[0] ? blobOf(of("draft")[0]) : null,
    source: "ollama",
    mtimeMs: mtimeOf(blobOf(models[0])),
    bytes,
    dir: store,
    kind: null,
    params: params && typeof params === "object" ? params : null,
    quant: config.file_type ? String(config.file_type) : null,
    family: config.model_family ? String(config.model_family) : null,
    size: config.model_type ? String(config.model_type) : null,
  };
}

function manifestFiles(store) {
  const out = [];
  const walk = (dir, parts) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (parts.length < 3 && entry.isDirectory())
        walk(path.join(dir, entry.name), [...parts, entry.name]);
      else if (parts.length === 3 && entry.isFile()) out.push([...parts, entry.name]);
    }
  };
  walk(path.join(store, "manifests"), []);
  return out;
}

/* ------------------------------------------------------------------ the two questions */

const publicRow = (row, all) => (row ? { ...row, name: nameOf(row.tag, all) } : null);

/** The files of one tag, `{ tag, name, model, mmproj, draft, source: "friday" | "ollama", bytes }`, or null. */
function find(tag, { root = "", env = process.env, homeDir } = {}) {
  const key = tagKey(tag);
  if (!key) return null;
  if (root) {
    const own = readRecord(folderOf(root, key));
    if (own && tagKey(own.tag) === key) return publicRow(own);
    for (const home of HOMES)
      for (const dir of childFolders(path.join(root, ...home))) {
        const row = readRecord(dir);
        if (row && tagKey(row.tag) === key) return publicRow(row);
      }
  }
  const written = partsOfTag(String(tag).trim());
  const lower = partsOfTag(key);
  for (const store of ollamaStores({ root, env, homeDir }))
    for (const parts of [written, lower]) {
      const row = parts && readManifest(store, parts);
      if (row) return publicRow(row);
    }
  return null;
}

/**
 * What a model says about itself in the first bytes of its file: `{ arch, contextLength, kind, draftLayers, experts }`,
 * empty when they cannot be read. `kind` is "embedding" or "rerank" for a model that answers with numbers.
 */
function headerFacts(file) {
  const { parseGgufHeader } = require("./gguf-header.cjs");
  let handle;
  try {
    handle = fs.openSync(file, "r");
    for (const want of [256 * 1024, 4 * 1024 * 1024]) {
      const buffer = Buffer.alloc(want);
      const read = fs.readSync(handle, buffer, 0, want, 0);
      const parsed = parseGgufHeader(buffer.subarray(0, read));
      if (!parsed.ok) continue;
      const { kv } = parsed;
      const arch = String(kv["general.architecture"] || "");
      const count = (name) => Number(kv[`${arch}.${name}`]) || 0;
      // llama.cpp's pooling types: 4 is a ranking head.
      const pooling = kv[`${arch}.pooling_type`];
      return {
        arch,
        contextLength: count("context_length"),
        kind:
          Number(pooling) === 4
            ? "rerank"
            : pooling !== undefined || /bert|embedding/.test(arch)
              ? "embedding"
              : "chat",
        draftLayers: count("nextn_predict_layers"),
        experts: count("expert_count"),
      };
    }
  } catch {
    /* a file whose header cannot be read is judged by the runner itself */
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
  return {};
}

/** Every local GGUF model with a tag, one row per tag with what its header says, sorted by tag. */
function list({ root = "", env = process.env, homeDir } = {}) {
  const rows = new Map();
  const add = (row) => {
    const key = row && tagKey(row.tag);
    if (key && !rows.has(key)) rows.set(key, row);
  };
  if (root)
    for (const home of HOMES)
      for (const dir of childFolders(path.join(root, ...home))) add(readRecord(dir));
  for (const store of ollamaStores({ root, env, homeDir }))
    for (const parts of manifestFiles(store)) add(readManifest(store, parts));
  const tags = [...rows.values()].map((row) => row.tag);
  return [...rows.values()]
    .map((row) => {
      const facts = headerFacts(row.model);
      return { ...publicRow(row, tags), ...facts, kind: row.kind || facts.kind || null };
    })
    .sort((a, b) => a.tag.localeCompare(b.tag));
}

/**
 * The sampling values a model was published with: the ones that came with its files, else the pinned row of its family
 * (config/chat-tiers.json `ollamaFamilies`). An empty object when neither says anything.
 */
function samplingOf(row, tiers) {
  const family = tagKey(row?.tag).split(":")[0];
  const from =
    row?.params || (tiers ?? chatTiers())?.ollamaFamilies?.families?.[family]?.parameters;
  return Object.fromEntries(
    SAMPLING.filter((key) => Number.isFinite(from?.[key])).map((key) => [key, from[key]]),
  );
}

/* ------------------------------------------------------------------ one file for both runners */

/** Put `file` at `target` as a second name of the same bytes. "" when it is there, else why not. */
function hardLink(file, target) {
  try {
    if (sizeOf(target) === sizeOf(file)) return "";
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.linkSync(file, target);
    return "";
  } catch (error) {
    if (error?.code === "EEXIST") return "Ollama's store holds a broken copy of this file";
    return error?.code === "EXDEV"
      ? "Ollama keeps its models on another drive"
      : "this drive cannot give one file two names";
  }
}

/**
 * Give Ollama the files of a tag FRIDAY keeps, without a second copy: a hard link in its store, then its own create call.
 * `deps`: `{ env, homeDir, digestOf(file), register(tag, file, { mmproj }) }`; the digests of the record are used when it
 * has them. Resolves `{ ok, linked, reason }`; never throws and never copies a model.
 */
async function linkIntoOllama(root, tag, deps = {}) {
  try {
    const row = find(tag, { root, env: deps.env || process.env, homeDir: deps.homeDir });
    if (!row) return { ok: false, linked: false, reason: "the model file is not on this PC" };
    if (row.source === "ollama")
      return { ok: true, linked: true, reason: "Ollama already holds it" };
    const record = readJson(path.join(row.dir, RECORD)) || {};
    const store = ollamaStores({ root, env: deps.env || process.env, homeDir: deps.homeDir }).find(
      (dir) => fs.existsSync(dir),
    );
    if (!store) return { ok: false, linked: false, reason: "Ollama has no model store here" };
    const digest = deps.digestOf || ((file) => require("./model-download.cjs").hashFileAsync(file));
    for (const [file, known] of [
      [row.model, record.sha256],
      [row.mmproj, record.mmproj?.sha256],
      ...(row.shards || []).map((file) => [file, ""]),
    ]) {
      if (!file) continue;
      const hash = HEX64.test(String(known || "")) ? known : await digest(file);
      const failed = hardLink(file, path.join(store, "blobs", `sha256-${hash}`));
      if (failed) return { ok: false, linked: false, reason: failed };
    }
    const register =
      deps.register ||
      ((name, file, extra) =>
        require("./model-download.cjs").registerGgufWithFamily(name, file, null, undefined, extra));
    const done = await register(tagKey(tag), row.model, {
      ...(row.mmproj ? { mmproj: row.mmproj } : {}),
      ...(row.shards ? { shards: [row.model, ...row.shards] } : {}),
    });
    return done?.ok
      ? { ok: true, linked: true, reason: "" }
      : { ok: false, linked: true, reason: String(done?.error || "Ollama did not take the file") };
  } catch (error) {
    return { ok: false, linked: false, reason: String(error?.message || error) };
  }
}

/**
 * Delete the files FRIDAY fetched for a tag, on the owner's Delete only. An Ollama store is Ollama's: its own delete call
 * removes what is there. Only a real folder with this tag's record, directly under one of FRIDAY's model folders, goes. A
 * model the owner added himself loses its record, so nothing serves it, and keeps its files: deleting those is a yes of
 * its own (electron/model-import.cjs removeImport).
 */
function remove(tag, { root = "" } = {}) {
  const key = tagKey(tag);
  if (!root || !key) return { ok: true, removed: [] };
  const removed = [];
  try {
    for (const home of HOMES)
      for (const dir of childFolders(path.join(root, ...home))) {
        const record = readJson(path.join(dir, RECORD));
        if (!record || tagKey(record.tag) !== key || fs.lstatSync(dir).isSymbolicLink()) continue;
        const his = home.at(-1) === "imported";
        fs.rmSync(his ? path.join(dir, RECORD) : dir, { recursive: true, force: true });
        if (!his) removed.push(dir);
      }
    return { ok: true, removed };
  } catch (error) {
    return { ok: false, removed, error: String(error?.message || error) };
  }
}

module.exports = {
  RECORD,
  tagKey,
  slugOf,
  nameOf,
  folderOf,
  pinOf,
  find,
  list,
  samplingOf,
  writeRecord,
  linkIntoOllama,
  ollamaStores,
  remove,
};
