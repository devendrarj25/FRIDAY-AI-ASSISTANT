/**
 * Bring a model the owner already has on this PC into FRIDAY.
 *
 * First it is looked at (`inspectImport`): what the file is, what kind of model it holds, and which program on this PC
 * runs it, from the one table config/model-runners.json. Nothing is copied for that. Then it is placed under
 * `<FRIDAY folder>\models\imported\<name>` (a hard link when the drive allows it, a copy with progress otherwise),
 * registered with its runner and given one real test. Only an answer earns "ready". Every step is injectable, so
 * nothing here needs a running engine to be tested.
 */
const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");

/** File extension -> the format name the Models page uses. */
const FORMATS = Object.freeze({
  ".gguf": "GGUF",
  ".safetensors": "Safetensors",
  ".onnx": "ONNX",
  ".pt": "PyTorch",
  ".pth": "PyTorch",
  ".bin": "PyTorch",
  ".ckpt": "PyTorch",
});

/** The file dialog's type filter. "All files" stays so an odd name can still be picked and checked. */
const PICK_FILTERS = Object.freeze([
  { name: "Model files", extensions: ["gguf", "safetensors", "onnx", "pt", "pth", "bin", "ckpt"] },
  { name: "All files", extensions: ["*"] },
]);

const GGUF_MAGIC = "GGUF";
const COPY_CHUNK = 8 * 1024 * 1024;
const MB = 1024 * 1024;

/** What a model folder needs beside its weights: configuration, tokenizer, chat template, licence. Never code. */
const COMPANION_EXT = new Set([
  ".json",
  ".txt",
  ".model",
  ".jinja",
  ".md",
  ".tiktoken",
  ".vocab",
  ".merges",
  ".yaml",
  ".yml",
]);
const COMPANION_MAX = 64 * MB;
/** Left by a training run beside the model: not weights a runner loads. */
const TRAINING_LEFTOVER =
  /^(training_args|optimizer|scheduler|scaler|rng_state(_\d+)?|random_states_\d+)\.(bin|pt|pth)$/i;
const SOUND_EXT = new Set([".wav", ".mp3", ".flac", ".ogg", ".opus", ".m4a", ".aac", ".webm"]);
const PROJECTOR = /mmproj/i;
const SHARD = /^(.+)-(\d{5})-of-(\d{5})\.gguf$/i;
/** Beside the placed files: where they came from, so two sources with one name never share a folder. */
const MARKER = ".friday-import.json";

const GGUF_EMBEDDING = /^(.*-)?bert(-moe)?$|embedding|^t5encoder$/;
const GGUF_IMAGE =
  /^(flux|flux2|sd1|sd2|sd3|sdxl|wan|ltxv|hidream|qwen_image|hunyuan-?video|cosmos|lumina2|z_image|auraflow|pig)$/;
const EAR_ARCH =
  /whisper|speechseq2seq|forctc|wav2vec|hubert|seamless|moonshine|parakeet|speech_?to_?text|nemo.*asr/i;
const VOICE_ARCH =
  /vits|speecht5|bark|parler|texttowaveform|texttospeech|xtts|kokoro|csmfor|fastspeech|chatterbox/i;

function slugOf(name) {
  const text = String(name || "model")
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,12}$/i, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .slice(0, 60)
    // "." and ".." are no name for a folder, and Windows drops a dot at the end.
    .replace(/^[-.]+|[-.]+$/g, "");
  // Names Windows keeps for devices ("aux", "con", "nul") cannot be a folder either.
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/.test(text) ? `model-${text}` : text || "model";
}

function formatOf(file) {
  return FORMATS[path.extname(String(file)).toLowerCase()] || null;
}

async function readHead(file, bytes) {
  const handle = await fsp.open(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function readJson(file) {
  try {
    const stat = await fsp.stat(file);
    if (stat.size > COMPANION_MAX) return null;
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ runner table */

let tableCache = null;
function runnerTable() {
  if (tableCache) return tableCache;
  const read = require("./resource-paths.cjs").readConfigJson("model-runners.json", null).value;
  if (Array.isArray(read?.rules)) tableCache = read;
  return tableCache || { runners: {}, kinds: {}, rules: [] };
}

/** The rule of the table for a model: the first one that names its format, kind and container. */
function ruleFor({ format, kind, container }, table = runnerTable()) {
  const allows = (list, value) => !list || list.includes(value);
  return (
    (table.rules || []).find(
      (rule) =>
        allows(rule.format, format) && allows(rule.kind, kind) && allows(rule.container, container),
    ) || { runner: null, store: true, reason: "" }
  );
}

/* -------------------------------------------------------------- the folder */

/** Every plain file of a folder, two levels deep (enough for a downloaded repo). Links and dot folders are left out. */
async function folderFiles(dir, depth = 0) {
  const found = [];
  let entries = [];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith(".")) continue;
    if (entry.isFile()) {
      const stat = await fsp.stat(full).catch(() => null);
      if (stat && stat.size > 0) found.push({ file: full, bytes: stat.size });
    } else if (entry.isDirectory() && depth < 2) {
      found.push(...(await folderFiles(full, depth + 1)));
    }
  }
  return found;
}

/**
 * The GGUF files of one place as models: a projector (mmproj) belongs to a model, the parts of a split file are one
 * model, and a part that is not there is named instead of failing later inside an engine.
 */
function groupGguf(rows) {
  const projectors = [];
  const models = new Map();
  for (const row of rows) {
    const base = path.basename(row.file);
    if (PROJECTOR.test(base)) {
      projectors.push(row);
      continue;
    }
    const shard = SHARD.exec(base);
    const key = shard
      ? path.join(path.dirname(row.file), `${shard[1].toLowerCase()}:${shard[3]}`)
      : row.file;
    const model = models.get(key) || { file: row.file, files: [], bytes: 0, parts: 0, have: [] };
    model.files.push(row);
    model.bytes += row.bytes;
    if (shard) {
      model.parts = Number(shard[3]);
      model.have.push(Number(shard[2]));
    }
    models.set(key, model);
  }
  const list = [...models.values()].map((model) => {
    const files = model.files.sort((a, b) => a.file.localeCompare(b.file));
    const missing = [];
    for (let part = 1; part <= model.parts; part += 1)
      if (!model.have.includes(part)) missing.push(part);
    return { file: files[0].file, files, bytes: model.bytes, parts: model.parts, missing };
  });
  return { models: list, projectors };
}

/** "Q4_K_M", "BF16" ... from a file name, or "" when it says none. */
function quantOf(name) {
  const hit = /(?:^|[-._])((?:IQ|Q)\d(?:_[A-Z0-9]+)*|BF16|F16|F32|FP16)(?=[-._]|$)/i.exec(
    path.basename(String(name)),
  );
  return hit ? hit[1].toUpperCase() : "";
}

/* ------------------------------------------------------------ what it holds */

async function ggufKind(file) {
  try {
    const { parseGgufHeader } = require("./gguf-header.cjs");
    let kv = {};
    let want = 256 * 1024;
    for (let turn = 0; turn < 6; turn += 1) {
      const buf = await readHead(file, want);
      const parsed = parseGgufHeader(buf);
      if (parsed.ok) {
        kv = parsed.kv;
        break;
      }
      if (buf.length < want) break;
      want = Math.min(32 * MB, Math.max(want * 2, parsed.need || 0));
    }
    const arch = String(kv["general.architecture"] || "").toLowerCase();
    const type = String(kv["general.type"] || "").toLowerCase();
    // llama.cpp's pooling types: 4 is a ranking head.
    const pooling = Number(kv[`${arch}.pooling_type`] || 0);
    if (type === "adapter") return { kind: "lora", arch };
    if (GGUF_IMAGE.test(arch)) return { kind: "image", arch };
    if (pooling === 4) return { kind: "rerank", arch };
    if (GGUF_EMBEDDING.test(arch) || pooling > 0) return { kind: "embedding", arch };
    return { kind: "chat", arch };
  } catch {
    return { kind: "chat", arch: "" };
  }
}

/** The tensor names of a Safetensors file: an 8-byte length, then a JSON object. [] when it is not one. */
async function safetensorNames(file) {
  try {
    const head = await readHead(file, 8);
    const length = Number(head.readBigUInt64LE(0));
    if (!(length > 2) || length > 32 * MB) return [];
    const body = await readHead(file, 8 + length);
    return Object.keys(JSON.parse(body.subarray(8).toString("utf8")));
  } catch {
    return [];
  }
}

function weightsKind(names) {
  if (!names.length) return "unknown";
  if (names.some((name) => /lora_(a|b|up|down)\b|\.lora_/i.test(name))) return "lora";
  if (
    names.some((name) =>
      /^(model\.diffusion_model\.|first_stage_model\.|cond_stage_model\.|conditioner\.|double_blocks\.|vae\.)/.test(
        name,
      ),
    )
  )
    return "image";
  return "unknown";
}

/** CTranslate2 also holds translators and chat models: its file begins with a version and the name of what it holds. */
async function isWhisperCt2(file) {
  try {
    const head = await readHead(file, 64);
    return head
      .subarray(6, 6 + head.readUInt16LE(4))
      .toString("latin1")
      .startsWith("Whisper");
  } catch {
    return false;
  }
}

/** The kind of a model folder from its own configuration files. */
async function folderKind(source, files, format) {
  const at = (name) => files.find((row) => row.file === path.join(source, name));
  if (at("model_index.json")) return { kind: "image", arch: "diffusers" };
  // ONNX Runtime GenAI's own description of a chat model.
  if (at("genai_config.json")) return { kind: "chat", arch: "onnx-genai" };
  if (at("adapter_config.json")) return { kind: "lora", arch: "adapter" };
  const config = at("config.json") ? await readJson(path.join(source, "config.json")) : null;
  if (format === "CTranslate2")
    return (await isWhisperCt2(path.join(source, "model.bin")))
      ? { kind: "ear", arch: "whisper" }
      : { kind: "unknown", arch: "ctranslate2" };
  if (!config) {
    if (format === "ONNX" && files.some((row) => /\.onnx\.json$/i.test(row.file)))
      return { kind: "voice", arch: "piper" };
    const weight = files.find((row) => /\.safetensors$/i.test(row.file));
    return { kind: weight ? weightsKind(await safetensorNames(weight.file)) : "unknown", arch: "" };
  }
  const arch = String(config.architectures?.[0] || config.model_type || "");
  const words = `${arch} ${config.model_type || ""}`;
  if (EAR_ARCH.test(words)) return { kind: "ear", arch };
  if (VOICE_ARCH.test(words)) return { kind: "voice", arch };
  if (/ForSequenceClassification|CrossEncoder|rerank/i.test(words)) return { kind: "rerank", arch };
  if (
    at("modules.json") ||
    at("config_sentence_transformers.json") ||
    /^(Bert|XLMRoberta|Roberta|MPNet|NomicBert|New|ModernBert)Model$/.test(arch)
  )
    return { kind: "embedding", arch };
  if (config.vision_config || /ImageTextToText|Vision2Seq|VLFor|LlavaFor/i.test(words))
    return { kind: "vision", arch };
  if (/ForCausalLM|LMHeadModel|ForConditionalGeneration/.test(arch)) return { kind: "chat", arch };
  return { kind: "unknown", arch };
}

/* ----------------------------------------------------------------- inspect */

/**
 * What a picked path is, before anything is copied. Never throws.
 * `options.choice`: the GGUF of a folder with several that the owner picked; `options.projector`: a projector file
 * picked together with the model.
 * @returns {Promise<{ok: boolean, error?: string, sound?: boolean, kind?: "file"|"folder", format?: string, name?: string,
 *   bytes?: number, files?: {file: string, bytes: number}[], main?: string, projector?: string|null, shards?: string[],
 *   choices?: {path: string, bytes: number, quant: string}[], skipped?: string[], useFolder?: string}>}
 */
async function inspect(target, options = {}) {
  const source = String(target || "").trim();
  if (!source) return { ok: false, error: "no file or folder was chosen" };
  let stat;
  try {
    stat = await fsp.stat(source);
  } catch {
    return { ok: false, error: `${source} was not found` };
  }
  return stat.isDirectory()
    ? inspectFolder(source, options)
    : inspectFile(source, stat.size, options);
}

async function validGguf(file) {
  const head = await readHead(file, 4).catch(() => Buffer.alloc(0));
  return head.toString("latin1") === GGUF_MAGIC;
}

/** One GGUF model as an import: all its parts, its projector, and a plain refusal when a part is missing. */
async function ggufImport({ kind, source, name, model, projectors, choices }) {
  if (model.missing.length) {
    return {
      ok: false,
      error: `part ${model.missing[0]} of ${model.parts} is missing beside ${path.basename(model.file)}. All parts of a split model must be in one folder`,
    };
  }
  if (!(await validGguf(model.file)))
    return { ok: false, error: `${path.basename(model.file)} is not a valid GGUF file` };
  const projector = projectors.length ? projectors[0] : null;
  const files = [...model.files, ...(projector ? [projector] : [])];
  return {
    ok: true,
    kind,
    source,
    format: "GGUF",
    name,
    bytes: files.reduce((sum, row) => sum + row.bytes, 0),
    files,
    main: model.file,
    shards: model.files.length > 1 ? model.files.map((row) => row.file) : [],
    projector: projector ? projector.file : null,
    ...(choices ? { choices } : {}),
  };
}

async function inspectFolder(source, options) {
  const all = await folderFiles(source);
  const weights = all.filter(
    (row) => formatOf(row.file) && !TRAINING_LEFTOVER.test(path.basename(row.file)),
  );
  if (!weights.length) {
    return {
      ok: false,
      error: "this folder holds no model files (.gguf, .safetensors, .onnx, .pt, .bin)",
    };
  }
  const names = new Set(all.map((row) => path.basename(row.file).toLowerCase()));
  // A faster-whisper folder: CTranslate2 weights are called model.bin and come with a vocabulary. It is no PyTorch file.
  const ct2 =
    names.has("model.bin") &&
    [...names].some((name) => /^vocabulary\.(txt|json)$/.test(name)) &&
    !names.has("pytorch_model.bin");
  const counts = new Map();
  for (const { file } of weights) counts.set(formatOf(file), (counts.get(formatOf(file)) || 0) + 1);
  let format = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  // A repository that ships both keeps the Safetensors: the same weights, and they cannot run code.
  if (counts.has("Safetensors") && format === "PyTorch") format = "Safetensors";
  if (ct2) format = "CTranslate2";
  if (format === "GGUF") {
    const { models, projectors } = groupGguf(
      weights.filter((row) => formatOf(row.file) === format),
    );
    if (!models.length)
      return { ok: false, error: "this folder holds only a vision projector, not the model" };
    const choices =
      models.length > 1
        ? models.map((model) => ({
            path: model.file,
            bytes: model.bytes,
            quant: quantOf(model.file),
          }))
        : null;
    const wanted = options.choice ? path.resolve(String(options.choice)) : "";
    const model =
      models.find((entry) => entry.files.some((row) => path.resolve(row.file) === wanted)) ||
      models[0];
    return ggufImport({
      kind: "folder",
      source,
      name: path.basename(source),
      model,
      projectors,
      choices,
    });
  }
  const used = ct2
    ? weights.filter((row) => path.basename(row.file).toLowerCase() === "model.bin")
    : weights.filter((row) => formatOf(row.file) === format);
  // The weights of a larger ONNX model lie beside the graph (model.onnx.data, model.onnx_data).
  if (format === "ONNX")
    used.push(...all.filter((row) => /\.onnx[._]data(_\d+)?$/i.test(row.file)));
  const skipped = [];
  const companions = all.filter((row) => {
    if (formatOf(row.file) || !COMPANION_EXT.has(path.extname(row.file).toLowerCase()))
      return false;
    if (row.bytes <= COMPANION_MAX) return true;
    skipped.push(path.basename(row.file));
    return false;
  });
  return {
    ok: true,
    kind: "folder",
    source,
    format,
    name: path.basename(source),
    bytes: used.reduce((sum, row) => sum + row.bytes, 0),
    files: [...used, ...companions],
    main: source,
    projector: null,
    shards: [],
    ...(skipped.length ? { skipped } : {}),
  };
}

async function inspectFile(source, size, options) {
  const ext = path.extname(source).toLowerCase();
  const name = path.basename(source);
  if (SOUND_EXT.has(ext)) {
    return {
      ok: false,
      sound: true,
      error: `${name} is a sound, not a model. A voice sample is added in Settings, Voice`,
    };
  }
  const format = formatOf(source);
  if (!format) {
    return {
      ok: false,
      error: `${name} is not a model file type FRIDAY can use (.gguf, .safetensors, .onnx, .pt, .bin)`,
    };
  }
  if (size <= 0) return { ok: false, error: `${name} is empty` };
  const dir = path.dirname(source);
  if (format === "GGUF") {
    if (!(await validGguf(source))) return { ok: false, error: `${name} is not a valid GGUF file` };
    if (PROJECTOR.test(name))
      return {
        ok: false,
        error: `${name} is only the vision part of a model. Choose it together with the model file`,
      };
    // The other parts of a split file and the projector lie beside it.
    const beside = (await folderFiles(dir, 2)).filter((row) => formatOf(row.file) === "GGUF");
    const { models, projectors } = groupGguf(beside);
    const model = models.find((entry) =>
      entry.files.some((row) => path.resolve(row.file) === path.resolve(source)),
    ) || {
      file: source,
      files: [{ file: source, bytes: size }],
      bytes: size,
      parts: 0,
      missing: [],
    };
    let mine = [];
    if (options.projector) {
      const stat = await fsp.stat(options.projector).catch(() => null);
      if (stat) mine = [{ file: String(options.projector), bytes: stat.size }];
    } else if (models.length === 1 && projectors.length === 1) {
      mine = projectors;
    }
    return ggufImport({ kind: "file", source, name, model, projectors: mine });
  }
  const hasConfig = await fsp.stat(path.join(dir, "config.json")).then(
    () => true,
    () => false,
  );
  return {
    ok: true,
    kind: "file",
    source,
    format,
    name,
    bytes: size,
    files: [{ file: source, bytes: size }],
    main: source,
    projector: null,
    shards: [],
    ...(hasConfig ? { useFolder: dir } : {}),
  };
}

/** The kind of model an inspected path holds. */
async function kindOf(inspected) {
  if (inspected.format === "GGUF") {
    const found = await ggufKind(inspected.main);
    return inspected.projector && found.kind === "chat" ? { ...found, kind: "vision" } : found;
  }
  if (inspected.kind === "folder")
    return folderKind(inspected.source, inspected.files, inspected.format);
  if (inspected.format === "ONNX") {
    const piper = await readJson(`${inspected.source}.json`);
    return piper ? { kind: "voice", arch: "piper" } : { kind: "unknown", arch: "" };
  }
  if (inspected.format === "Safetensors")
    return { kind: weightsKind(await safetensorNames(inspected.source)), arch: "" };
  return { kind: "unknown", arch: "" };
}

/**
 * Everything the page shows before an import: what it is, how big, and what runs it.
 * `installed(runnerId)` says whether that program is on this PC.
 */
async function describe(target, options = {}, deps = {}) {
  const inspected = await inspect(target, options);
  if (!inspected.ok) return { ...inspected, path: String(target || "") };
  const table = deps.table || runnerTable();
  const { kind, arch } = await kindOf(inspected);
  const rule = ruleFor({ format: inspected.format, kind, container: inspected.kind }, table);
  const nameOf = (id) => table.runners?.[id]?.name || id;
  const installed = (id) => (deps.installed ? Boolean(deps.installed(id)) : true);
  const runners = [rule.runner, ...(rule.alternatives || [])].filter(Boolean).map((id) => ({
    id,
    name: nameOf(id),
    installed: installed(id),
    package: table.runners?.[id]?.package || null,
  }));
  return {
    ok: true,
    path: inspected.source,
    name: inspected.name,
    container: inspected.kind,
    format: inspected.format,
    kind,
    kindLabel: table.kinds?.[kind] || table.kinds?.unknown || kind,
    arch,
    bytes: inspected.bytes,
    quant: quantOf(inspected.main),
    projector: inspected.projector,
    parts: inspected.shards.length,
    choices: inspected.choices || [],
    choice: inspected.choices ? inspected.main : "",
    runners,
    stores: rule.runner ? true : rule.store !== false,
    reason: rule.reason || rule.note || "",
    /** Opening these weights can run code written into them. */
    runsCode: inspected.format === "PyTorch",
    skipped: inspected.skipped || [],
    useFolder: inspected.useFolder || "",
  };
}

/**
 * One look at everything the owner picked or dropped together. A model and its projector are one model, and so are the
 * parts of a split file; everything else is one entry each.
 */
async function inspectImport(paths, deps = {}) {
  const picked = [...new Set((paths || []).map((p) => String(p || "").trim()).filter(Boolean))];
  if (!picked.length) return { ok: false, error: "no file or folder was chosen", items: [] };
  const isGguf = (p) => formatOf(p) === "GGUF";
  const projectors = picked.filter((p) => isGguf(p) && PROJECTOR.test(path.basename(p)));
  const seen = new Set();
  const targets = picked.filter((p) => {
    if (!isGguf(p)) return true;
    if (projectors.includes(p)) return false;
    const shard = SHARD.exec(path.basename(p));
    const key = shard ? path.join(path.dirname(p), `${shard[1].toLowerCase()}:${shard[3]}`) : p;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const models = targets.filter(isGguf);
  const pair = projectors.length === 1 && models.length === 1 ? projectors[0] : "";
  const items = [];
  for (const target of targets) {
    items.push(
      await describe(target, pair && target === models[0] ? { projector: pair } : {}, deps),
    );
  }
  if (!pair) for (const lone of projectors) items.push(await describe(lone, {}, deps));
  return { ok: items.some((item) => item.ok), items };
}

/* ------------------------------------------------------------------- place */

/** A short proof of a file's bytes: its size and the first and last MB. Reading 40 GB twice to compare is not worth it. */
async function quickPrint(file) {
  const stat = await fsp.stat(file);
  const hash = crypto.createHash("sha256").update(String(stat.size));
  const handle = await fsp.open(file, "r");
  try {
    const buffer = Buffer.alloc(Math.min(MB, stat.size));
    await handle.read(buffer, 0, buffer.length, 0);
    hash.update(buffer);
    if (stat.size > MB) {
      await handle.read(buffer, 0, buffer.length, stat.size - buffer.length);
      hash.update(buffer);
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

/** The same bytes under both names (a hard link, or an earlier copy): nothing to do again. */
async function sameFile(a, b) {
  try {
    const [x, y] = await Promise.all([fsp.stat(a), fsp.stat(b)]);
    if (x.size !== y.size) return false;
    if (x.ino && x.ino === y.ino && x.dev === y.dev) return true;
    return (await quickPrint(a)) === (await quickPrint(b));
  } catch {
    return false;
  }
}

class Cancelled extends Error {
  constructor() {
    super("the import was cancelled");
    this.cancelled = true;
  }
}

/** Waits while the owner holds the import, and stops it when he cancels. */
async function checkpoint(control = {}) {
  if (control.signal?.aborted) throw new Cancelled();
  while (control.pump?.paused) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (control.signal?.aborted) throw new Cancelled();
  }
}

async function copyWithProgress(source, dest, onBytes, control) {
  const input = await fsp.open(source, "r");
  const output = await fsp.open(dest, "w");
  try {
    const buffer = Buffer.alloc(COPY_CHUNK);
    for (;;) {
      await checkpoint(control);
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      await output.write(buffer, 0, bytesRead);
      onBytes(bytesRead);
    }
  } finally {
    await input.close();
    await output.close();
  }
}

/** Refuses a copy that would fill the drive. A drive that does not say how much is free is not a reason to refuse. */
async function checkRoom(dir, bytes) {
  let free;
  try {
    const stats = await fsp.statfs(dir);
    free = Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return;
  }
  if (free > 0 && free < bytes + 512 * MB) {
    throw new Error(
      `it needs ${(bytes / 1024 ** 3).toFixed(1)} GB and the FRIDAY drive has ${(free / 1024 ** 3).toFixed(1)} GB free`,
    );
  }
}

/**
 * Put the files under `destDir`, keeping their relative layout. A hard link costs no disk and no time; when the drive
 * differs the bytes are copied. The folder is filled under a temporary name and takes its own only when it is complete,
 * so a stopped or cancelled import never leaves half a model that looks whole.
 * @returns {Promise<{dir: string, files: string[], linked: boolean}>}
 */
async function place(inspected, source, destDir, onProgress = () => {}, control = {}, kind = "") {
  const base = inspected.kind === "folder" ? source : path.dirname(source);
  // A projector picked from another folder has no path under the model's own: it lands beside it.
  const relOf = (file) => {
    const rel = path.relative(base, file);
    return !rel || rel.startsWith("..") || path.isAbsolute(rel) ? path.basename(file) : rel;
  };
  const total = inspected.files.reduce((sum, row) => sum + row.bytes, 0) || 1;
  const wanted = inspected.files.map((row) => ({
    ...row,
    rel: relOf(row.file),
    dest: path.join(destDir, relOf(row.file)),
  }));
  const placed = wanted.map((row) => row.dest);
  const done = await Promise.all(wanted.map((row) => sameFile(row.file, row.dest)));
  if (done.every(Boolean)) {
    onProgress(98, total, total);
    return { dir: destDir, files: placed, linked: true };
  }
  const staging = `${destDir}.part-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  let copied = 0;
  let linked = true;
  let roomChecked = false;
  const tell = () =>
    onProgress(Math.min(98, Math.round((copied / total) * 98)), Math.min(copied, total), total);
  try {
    await fsp.mkdir(staging, { recursive: true });
    for (const [index, row] of wanted.entries()) {
      await checkpoint(control);
      const target = path.join(staging, row.rel);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const from = done[index] ? row.dest : row.file;
      try {
        await fsp.link(from, target);
        copied += row.bytes;
      } catch {
        linked = false;
        if (!roomChecked) {
          roomChecked = true;
          await checkRoom(staging, total - copied);
        }
        await copyWithProgress(
          from,
          target,
          (n) => {
            copied += n;
            tell();
          },
          control,
        );
      }
      tell();
    }
    await fsp.writeFile(
      path.join(staging, MARKER),
      `${JSON.stringify({ schema: 1, source: path.resolve(source), ...(kind ? { kind } : {}) }, null, 2)}\n`,
    );
    await fsp.rm(destDir, { recursive: true, force: true });
    await fsp.rename(staging, destDir);
  } catch (error) {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return { dir: destDir, files: placed, linked };
}

/** A path directly under `parent` that is a real folder (never a link), or null. */
async function plainFolderUnder(parent, folder) {
  const target = path.resolve(parent, String(folder || ""));
  if (!folder || path.dirname(target) !== path.resolve(parent)) return null;
  const stat = await fsp.lstat(target).catch(() => null);
  return stat && stat.isDirectory() && !stat.isSymbolicLink() ? target : null;
}

/**
 * The folder name for this source under models/imported. The same source keeps its folder; another model with the same
 * name gets -2, -3 ..., so two models never mix in one folder. A path already in there keeps the folder it stands in.
 */
async function slugFor(importedDir, wanted, inspected) {
  const source = path.resolve(inspected.source);
  const inside = path.relative(path.resolve(importedDir), source);
  if (inside && !inside.startsWith("..") && !path.isAbsolute(inside))
    return { slug: inside.split(path.sep)[0], inPlace: true };
  for (let n = 1; n <= 200; n += 1) {
    const slug = n === 1 ? wanted : `${wanted}-${n}`;
    const dir = path.join(importedDir, slug);
    const there = await fsp.stat(dir).catch(() => null);
    if (!there) return { slug, inPlace: false };
    const marker = await readJson(path.join(dir, MARKER));
    if (marker?.source) {
      if (path.resolve(marker.source) === source) return { slug, inPlace: false };
      continue;
    }
    // Placed by an older FRIDAY, which kept no note: the bytes say whether it is the same model.
    const first = inspected.files[0];
    const base = inspected.kind === "folder" ? inspected.source : path.dirname(inspected.source);
    if (await sameFile(first.file, path.join(dir, path.relative(base, first.file))))
      return { slug, inPlace: false };
  }
  return { slug: `${wanted}-${crypto.randomBytes(3).toString("hex")}`, inPlace: false };
}

/* ------------------------------------------------------------------ import */

/**
 * Import one picked path.
 * request: { path, name?, choice?, projector?, runner?, acceptCode? }
 * deps: { root, register(name, file, {mmproj, shards}) -> {ok,error}, ensureEngine() -> bool,
 *         verify(name, kind) -> {ok,error}, emit({status,progress}), serve?, llama?, onnx?, signal?, pump? }
 * A model goes to the first runner of the table; when that one is here and cannot run it, the next one gets it.
 */
async function importModel(request, deps = {}) {
  const emit = deps.emit || (() => {});
  const control = { signal: deps.signal, pump: deps.pump };
  const source = String(request?.path || "").trim();
  const inspected = await inspect(source, {
    choice: request?.choice,
    projector: request?.projector,
  });
  if (!inspected.ok) return { ok: false, state: "failed", error: inspected.error };
  if (!deps.root) {
    return {
      ok: false,
      state: "failed",
      error: "no FRIDAY folder is selected, so there is nowhere to keep the model",
    };
  }
  const table = deps.table || runnerTable();
  const { kind } = await kindOf(inspected);
  const rule = ruleFor({ format: inspected.format, kind, container: inspected.kind }, table);
  if (!rule.runner && rule.store === false)
    return { ok: false, state: "failed", kind, format: inspected.format, error: rule.reason };
  if (inspected.format === "PyTorch" && request?.acceptCode !== true) {
    return {
      ok: false,
      state: "failed",
      needsYes: "code",
      kind,
      format: inspected.format,
      error:
        "PyTorch files can run code when a program opens them. Add it only from a source you trust, or get the Safetensors version",
    };
  }
  const name = String(request?.name || "").trim() || inspected.name;
  const importedDir = path.join(deps.root, "models", "imported");
  emit({ status: "checking the file", progress: 1 });
  const { slug, inPlace } = await slugFor(importedDir, slugOf(name), inspected);
  if (
    inPlace &&
    inspected.kind === "folder" &&
    inspected.format !== "GGUF" &&
    !inspected.files.some((row) => path.basename(row.file) === "config.json")
  ) {
    return {
      ok: false,
      state: "failed",
      format: inspected.format,
      error:
        "this copy was kept without its configuration files. Choose the original folder again and it is added whole",
    };
  }
  const destDir = path.join(importedDir, slug);
  let placed;
  try {
    placed = inPlace
      ? { dir: destDir, files: inspected.files.map((row) => row.file), linked: true }
      : await place(
          inspected,
          source,
          destDir,
          (progress, done, total) =>
            emit({
              status: `copying ${Math.round(done / MB)} of ${Math.round(total / MB)} MB`,
              progress,
            }),
          control,
          kind,
        );
  } catch (err) {
    if (err?.cancelled) return { ok: false, state: "cancelled", error: err.message };
    return {
      ok: false,
      state: "failed",
      error: `could not store the model: ${String((err && err.message) || err)}`,
    };
  }
  const at = (file) => placed.files[inspected.files.findIndex((row) => row.file === file)];
  const mainFile = inspected.format === "GGUF" ? at(inspected.main) : "";
  const runner =
    request?.runner && [rule.runner, ...(rule.alternatives || [])].includes(request.runner)
      ? request.runner
      : rule.runner;
  const base = {
    ok: true,
    name,
    slug,
    format: inspected.format,
    kind,
    bytes: inspected.bytes,
    path: mainFile || (inspected.kind === "folder" ? placed.dir : placed.files[0]),
    sourcePath: source,
    linked: placed.linked,
    ...(runner ? { runner } : {}),
  };
  if (control.signal?.aborted)
    return { ok: false, state: "cancelled", error: "the import was cancelled" };
  if (runner === "transformers" && deps.serve)
    return importForRunner({ base, slug, name, kind, deps, emit });
  if (runner === "onnx" && deps.onnx) return importForOnnx({ base, slug, kind, deps, emit });
  if (runner === "speech" && deps.speech)
    return importForSpeech({ base, slug, dir: placed.dir, deps, emit });
  const mmproj = inspected.projector ? at(inspected.projector) : "";
  const shards = inspected.shards.map(at);
  let refused = "";
  const byOllama =
    [runner, ...(rule.alternatives || [])].includes("ollama") && Boolean(deps.register);
  if (runner === "llamacpp" && deps.llama) {
    const first = await importForLlama({
      base,
      slug,
      kind,
      dir: placed.dir,
      parts: { file: mainFile, mmproj, shards },
      deps,
      emit,
    });
    if (first.state === "ready" || first.needsRunner || !byOllama) return first;
    refused = first.note;
  } else if (!byOllama) {
    return {
      ...base,
      state: "stored",
      note: runner
        ? "stored; no local engine to register it with"
        : rule.reason || `${inspected.format} is stored; nothing here runs it yet`,
    };
  }
  const because = refused ? `; llama.cpp first: ${refused}` : "";
  emit({ status: "starting the local engine", progress: 99 });
  const engine = deps.ensureEngine ? await deps.ensureEngine().catch(() => false) : true;
  if (!engine) {
    return {
      ...base,
      state: "stored",
      needsStart: "ollama",
      note: `stored; the local engine is not running, so it will be registered when you retry${because}`,
    };
  }
  const tag = `imported-${slug}`;
  emit({ status: "registering with the local engine", progress: 99 });
  const registered = await deps.register(tag, mainFile, {
    ...(mmproj ? { mmproj } : {}),
    ...(shards.length ? { shards } : {}),
  });
  if (!registered?.ok) {
    return {
      ...base,
      state: "stored",
      registered: false,
      note: `stored; the engine did not accept it (${registered?.error || "unknown reason"})${because}`,
    };
  }
  emit({ status: "sending a test prompt", progress: 99 });
  const verified = deps.verify
    ? await deps.verify(tag, kind).catch((e) => ({ ok: false, error: String(e) }))
    : null;
  if (verified && !verified.ok) {
    return {
      ...base,
      state: "not-responding",
      registered: true,
      registeredAs: tag,
      engine: "ollama",
      note: `registered but it did not answer the test prompt (${verified.error || "empty answer"})${because}`,
    };
  }
  return {
    ...base,
    runner: "ollama",
    state: "ready",
    registered: true,
    registeredAs: tag,
    engine: "ollama",
    ...(refused ? { note: `Runs on Ollama${because}` } : {}),
  };
}

/**
 * Give a placed GGUF to llama.cpp, the main runner: a record beside the file makes it a model with a tag
 * (electron/chat-files.cjs), and the test loads it for real. Its rows and picks stand under `engine: "ollama"`, the name
 * space every local tag has, whichever runner serves it.
 * deps.llama: { installed() -> bool, record(tag, dir, record) -> bool, test(tag, kind) -> {ok, error} }
 */
async function importForLlama({ base, slug, kind, dir, parts, deps, emit }) {
  const { llama } = deps;
  const entry = async (file) => ({
    file: path.relative(dir, file),
    size: (await fsp.stat(file)).size,
  });
  // The page offers a model for the reranking job by its name, so the name says it.
  const tag = `imported-${kind === "rerank" && !/rerank/i.test(slug) ? "reranker-" : ""}${slug}`;
  const main = await entry(parts.file);
  const recorded = await llama.record(tag, dir, {
    ...main,
    kind,
    ...(parts.mmproj ? { mmproj: await entry(parts.mmproj) } : {}),
    ...(parts.shards.length
      ? { shards: await Promise.all(parts.shards.filter((f) => f !== parts.file).map(entry)) }
      : {}),
  });
  const stored = { ...base, state: "stored", engine: "ollama", runner: "llamacpp" };
  if (!recorded) return { ...stored, note: "stored; its record could not be written" };
  const mine = { registered: true, registeredAs: tag };
  if (!llama.installed()) {
    return {
      ...stored,
      ...mine,
      needsRunner: "llama.cpp",
      note: "stored; llama.cpp is being installed so it can run",
    };
  }
  emit({ status: "loading it in llama.cpp and sending a test prompt", progress: 99 });
  const seen = await llama.test(tag, kind).catch((e) => ({ ok: false, error: String(e) }));
  return seen?.ok
    ? { ...stored, ...mine, state: "ready" }
    : {
        ...stored,
        ...mine,
        state: "not-responding",
        note: `it did not answer the test prompt (${seen?.error || "empty answer"})`,
      };
}

/**
 * Give a placed Whisper folder (CTranslate2) to FRIDAY's speech engine: it must open and hear a test line.
 * deps.speech: { test(slug) -> {ok, text, error} }
 */
async function importForSpeech({ base, slug, dir, deps, emit }) {
  const lacks = [];
  for (const name of ["config.json", "tokenizer.json"])
    if (!(await fsp.stat(path.join(dir, name)).catch(() => null))) lacks.push(name);
  if (lacks.length)
    return {
      ...base,
      state: "stored",
      note: `kept, but it cannot hear yet: the folder has no ${lacks.join(" and no ")}. Get the whole folder from its maker and add it again`,
    };
  const mine = { ...base, registered: true, registeredAs: `imported-${slug}`, engine: "speech" };
  emit({
    status: "loading it in FRIDAY's speech engine and letting it hear a test line",
    progress: 99,
  });
  const seen = await deps.speech.test(slug).catch((e) => ({ ok: false, error: String(e) }));
  return seen?.ok
    ? { ...mine, state: "ready", note: `In the test it heard: "${seen.text}"` }
    : {
        ...mine,
        state: "not-responding",
        note: `it did not pass the hearing test (${seen?.error || "no answer"})`,
      };
}

/**
 * Give a placed ONNX folder to the ONNX runner (electron/onnx-runner.cjs).
 * deps.onnx: { ready(kind) -> bool (chat needs a package of its own), test(slug, kind) -> {ok, error} }
 */
async function importForOnnx({ base, slug, kind, deps, emit }) {
  const mine = { ...base, registered: true, registeredAs: `imported-${slug}`, engine: "onnx" };
  if (!deps.onnx.ready(kind)) {
    return {
      ...mine,
      state: "stored",
      needsRunner: "ONNX runner",
      note: "stored; the ONNX runner package is being installed so it can chat",
    };
  }
  emit({ status: "loading it in the ONNX runner and testing it", progress: 99 });
  const seen = await deps.onnx.test(slug, kind).catch((e) => ({ ok: false, error: String(e) }));
  return seen?.ok
    ? { ...mine, state: "ready" }
    : {
        ...mine,
        state: "not-responding",
        note: `the ONNX runner could not use it (${seen?.error || "no answer"})`,
      };
}

/**
 * Register a placed Transformers folder with the Hugging Face runner.
 * deps.serve: { repoId(slug), register(repoId, dir), installed(), ensure(), verify(repoId, kind) }
 */
async function importForRunner({ base, slug, name, kind = "chat", deps, emit }) {
  const serve = deps.serve;
  const repoId = serve.repoId(slug);
  emit({ status: "linking the model into the Hugging Face runner", progress: 97 });
  const linked = serve.register(repoId, base.path);
  if (!linked?.ok) {
    return {
      ...base,
      state: "stored",
      registered: false,
      note: `stored; the Hugging Face runner could not take it (${linked?.error || "unknown reason"})`,
    };
  }
  const mine = { registered: true, registeredAs: repoId, engine: "transformers" };
  if (!serve.installed()) {
    return {
      ...base,
      ...mine,
      state: "stored",
      needsRunner: "Hugging Face runner",
      note: "stored and linked; the Hugging Face runner is being installed so it can run",
    };
  }
  emit({ status: "starting the Hugging Face runner", progress: 98 });
  const up = await serve.ensure().catch(() => false);
  if (!up) {
    return {
      ...base,
      ...mine,
      state: "stored",
      note: "stored and linked; the Hugging Face runner did not start, so it will answer when you retry",
    };
  }
  emit({
    status: "sending a test prompt (the first load of a large model takes a while)",
    progress: 99,
  });
  const verified = serve.verify
    ? await serve.verify(repoId, kind).catch((e) => ({ ok: false, error: String(e) }))
    : null;
  if (verified && !verified.ok) {
    return {
      ...base,
      ...mine,
      state: "not-responding",
      note: `linked, but it did not answer the test prompt (${verified.error || "empty answer"})`,
    };
  }
  return {
    ...base,
    ...mine,
    name,
    state: "ready",
    ...(kind === "ear"
      ? { note: "It answered the test. FRIDAY's own hearing uses the ears of the Voice tab." }
      : {}),
  };
}

/**
 * Take an imported model off FRIDAY: its engine registration goes, and its copy under models/imported only when the
 * owner asked for that. The file or folder he imported from is never touched.
 * request: { registeredAs?, engine?, path?, deleteCopy? }
 * deps: { root, unregister(engine, id) -> {ok, error} }
 */
async function removeImport(request, deps = {}) {
  const removed = [];
  const id = String(request?.registeredAs || "").trim();
  if (id) {
    const engine = String(
      request?.engine || (id.startsWith("friday/") ? "transformers" : "ollama"),
    );
    // Only what an import registers: never another model of the same engine.
    if (!/^imported-[\w.-]+$/.test(id) && !/^friday\/[\w.-]+$/.test(id))
      return { ok: false, error: `"${id}" is not an imported model`, removed };
    const gone = await deps.unregister(engine, id);
    if (!gone?.ok)
      return { ok: false, error: gone?.error || "the engine did not let it go", removed };
    removed.push(id);
  }
  if (request?.deleteCopy === true) {
    const parent = deps.root ? path.join(deps.root, "models", "imported") : "";
    const inside = parent ? path.relative(parent, path.resolve(String(request?.path || ""))) : "";
    const folder =
      inside && !inside.startsWith("..") && !path.isAbsolute(inside)
        ? await plainFolderUnder(parent, inside.split(path.sep)[0])
        : null;
    if (!folder)
      return {
        ok: false,
        removed,
        error: "its folder is not one FRIDAY made under models/imported, so nothing was deleted",
      };
    try {
      await fsp.rm(folder, { recursive: true, force: true });
    } catch (error) {
      return { ok: false, removed, error: String(error?.message || error) };
    }
    removed.push(folder);
  }
  return { ok: true, removed };
}

module.exports = {
  importForRunner,
  importForSpeech,
  FORMATS,
  PICK_FILTERS,
  slugOf,
  formatOf,
  quantOf,
  runnerTable,
  ruleFor,
  inspect,
  describe,
  inspectImport,
  place,
  importModel,
  removeImport,
};
