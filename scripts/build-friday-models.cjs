/**
 * FRIDAY Models pack: the heavy voice weights, made ready for FRIDAY's own GitHub release.
 *
 * This is NOT part of the Windows CMD chain. `npm run setup`, `npm run doctor` and `npm run build:win` never call it,
 * no workflow runs it and nothing in the app needs it. The owner runs it by hand, then uploads the result with the
 * command it prints. It never creates a release, a tag or an upload itself.
 *
 * `config/friday-models.json` is the plan: one asset per file, with its FRIDAY file name, size and SHA-256, and the pin
 * it comes from in `electron/voice-pins.cjs`. For every selected model the script
 *   1. refuses a pin the bundle gate (`bundleAllowed`) does not allow,
 *   2. fetches each file at its pinned revision with the shared downloader (SHA-256 and size checked before the file
 *      is put in place), straight into `--out` under the FRIDAY file name,
 *   3. splits a file over `partBytes` (1.9 GB, under the 2 GiB release asset limit) into `.partNNN` files,
 *   4. writes SHA256SUMS, NOTICE.md (the only place that carries the upstream licence lines) and the filled manifest.
 *
 * A recipe other than `copy` is used only with a derived file whose SHA-256 is pinned in the manifest and which the
 * owner passes in with `--derived <folder>` (made by kernel/voice_derive.py after its gate passed). Otherwise the
 * unchanged copy is used. The `ct2-int8` recipe makes its own derived files: it fetches every file of the source pin
 * (SHA-256 checked), runs `python kernel/voice_merge.py convert <source> <folder> --quantization int8` (numpy and
 * CTranslate2, no torch), and accepts a converted file only when its SHA-256 equals the one the manifest pins. The
 * work folder lives inside `--out` and is removed at the end.
 *
 * The `derived-brain` recipe is for FRIDAY Brain, the GGUF FRIDAY makes itself from an official base model
 * (`scripts/build-friday-brain.cjs`). It has no upstream pin, so its pack row lives in `ownPacks` of the manifest (the
 * release workflow never builds it: the weights are made on the owner's PC) and every file is pinned by its own SHA-256
 * (`null` until the owner has run `npm run brain:build -- package` and pasted the printed pin into the row). Build it
 * with `--pack brain-weights --own --derived <package folder>`; a file that is missing or differs is refused.
 *
 * The weights are published as three packs, one per capability, each with its own FRIDAY name, revision, tag, SHA256SUMS,
 * NOTICE.md and upload command (`packs` in the manifest): FRIDAY Voice Weights (every ear, the speech voices and the
 * sense models), FRIDAY Brain Weights (FRIDAY Core, Core Lite and Core Q, read from `config/friday-core.json`) and
 * FRIDAY Recall Weights (the embedder, from the same file). One pack is built per run with `--pack`; the tag is
 * `friday-<pack>-<revision>`. The top-level `assets` list of the manifest stays the voice list of the first release, so
 * the reader that shipped before the packs keeps working.
 *
 * Usage:
 *   node scripts/build-friday-models.cjs --pack voice-weights|brain-weights|recall-weights
 *     --out <folder outside the repository> [--max-gb 3] [--only id,id] [--part-bytes N] [--derived <folder>]
 *     [--python <executable>] [--own] [--dry-run]
 */
const crypto = require("node:crypto");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { formatBytes } = require("./console-table.cjs");

const root = path.resolve(__dirname, "..");
const MANIFEST_FILE = path.join(root, "config", "friday-models.json");
const CORE_FILE = path.join(root, "config", "friday-core.json");

const SHA256 = /^[0-9a-f]{64}$/;
const REVISION = /^\d{4}\.\d{1,2}\.\d{1,3}$/;
const RECIPES = ["copy", "int8-dynamic", "ct2-int8", "derived-brain"];
/** The recipe of a file FRIDAY makes itself (`scripts/build-friday-brain.cjs package`); it has no upstream pin. */
const DERIVED_BRAIN = "derived-brain";
/** The converter the `ct2-int8` recipe runs, and the quantization it asks for. */
const CT2_SCRIPT = path.join(root, "kernel", "voice_merge.py");
const CT2_QUANTIZATION = "int8";
/** Files `voice_merge.py convert` leaves in its output folder; a `ct2-int8` asset must name one of them. */
const CT2_OUTPUTS = [
  "config.json",
  "model.bin",
  "vocabulary.json",
  "tokenizer.json",
  "preprocessor_config.json",
];
/** GitHub refuses a release asset of 2 GiB or more; the default part stays well under it. */
const ASSET_LIMIT = 2 * 1024 * 1024 * 1024;
const DEFAULT_PART_BYTES = 1_900_000_000;
const ASSET_COUNT_LIMIT = 1000;
const TAG_PREFIX = "friday-models-";
/** The pack name of the first, single-pack manifest layout; its tag is `friday-models-<revision>`. */
const LEGACY_PACK = "friday-models";
/** What each single-file helper pin is called in FRIDAY; the pin id is the key of `electron/voice-weights.cjs`. */
const HELPER_NAMES = {
  "silero-vad": { fridayId: "friday-listen-gate", fridayName: "FRIDAY Listen Gate" },
  "smart-turn": { fridayId: "friday-turn", fridayName: "FRIDAY Turn" },
  "wake-embed": { fridayId: "friday-wake", fridayName: "FRIDAY Wake" },
};

const CLASS_TEXT = {
  permissive: "keep the copyright and permission notice",
  attribution: "credit the upstream author, link the licence and keep the agreement text",
  "use-restricted": "pass the use limits of the licence to every recipient",
};

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

function readManifest(file = MANIFEST_FILE) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function readCore(file = CORE_FILE) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// --------------------------------------------------------------------------------------------------------- split

/** How many files a file of `bytes` becomes when no part may pass `partBytes`. Zero bytes is one (empty) file. */
function partCount(bytes, partBytes = DEFAULT_PART_BYTES) {
  if (!Number.isInteger(bytes) || bytes < 0) throw new Error("bytes must be a whole number");
  if (!Number.isInteger(partBytes) || partBytes <= 0)
    throw new Error("partBytes must be a positive whole number");
  return Math.max(1, Math.ceil(bytes / partBytes));
}

/** The name of part `index` (0-based) of `file`: `<file>.part001`. A file that is not split keeps its name. */
function partName(file, index, count) {
  return count <= 1 ? file : `${file}.part${String(index + 1).padStart(3, "0")}`;
}

/** The byte ranges of every part: contiguous, in order, every part full except the last. */
function splitPlan(file, bytes, partBytes = DEFAULT_PART_BYTES) {
  const count = partCount(bytes, partBytes);
  const parts = [];
  for (let i = 0; i < count; i += 1) {
    const offset = i * partBytes;
    parts.push({
      file: partName(file, i, count),
      offset,
      length: Math.min(partBytes, bytes - offset),
    });
  }
  return parts;
}

/** Write the parts of `source` into `outDir`; returns `[{ file, bytes, sha256 }]`. The source is not removed. */
async function splitFile(source, outDir, file, partBytes = DEFAULT_PART_BYTES) {
  const bytes = fs.statSync(source).size;
  const plan = splitPlan(file, bytes, partBytes);
  const rows = [];
  for (const part of plan) {
    const target = path.join(outDir, part.file);
    const hash = crypto.createHash("sha256");
    await new Promise((resolve, reject) => {
      if (part.length === 0) {
        fs.writeFileSync(target, "");
        resolve();
        return;
      }
      const out = fs.createWriteStream(target);
      const input = fs.createReadStream(source, {
        start: part.offset,
        end: part.offset + part.length - 1,
        highWaterMark: 4 * 1024 * 1024,
      });
      input.on("data", (chunk) => hash.update(chunk));
      input.on("error", reject);
      out.on("error", reject);
      out.on("finish", resolve);
      input.pipe(out);
    });
    rows.push({ file: part.file, bytes: part.length, sha256: hash.digest("hex") });
  }
  return rows;
}

/** True when every part exists with its planned size and the parts, joined, hash to `sha256`. */
async function partsIntact(outDir, file, bytes, sha256, partBytes = DEFAULT_PART_BYTES) {
  const plan = splitPlan(file, bytes, partBytes);
  for (const part of plan) {
    const target = path.join(outDir, part.file);
    if (!fs.existsSync(target) || fs.statSync(target).size !== part.length) return false;
  }
  const hash = crypto.createHash("sha256");
  for (const part of plan) {
    await new Promise((resolve, reject) => {
      fs.createReadStream(path.join(outDir, part.file), { highWaterMark: 4 * 1024 * 1024 })
        .on("data", (chunk) => hash.update(chunk))
        .on("error", reject)
        .on("end", resolve);
    });
  }
  return hash.digest("hex") === sha256;
}

// ---------------------------------------------------------------------------------------------------- manifest

/** Group the assets of a manifest by model: `[{ fridayId, fridayName, pin, assets: [...] }]` in manifest order. */
function modelsOf(manifest) {
  const byId = new Map();
  for (const asset of manifest.assets || []) {
    if (!byId.has(asset.fridayId)) {
      byId.set(asset.fridayId, {
        fridayId: asset.fridayId,
        fridayName: asset.fridayName,
        pin: asset.from?.pin,
        assets: [],
      });
    }
    byId.get(asset.fridayId).assets.push(asset);
  }
  return [...byId.values()];
}

// -------------------------------------------------------------------------------------------------------- packs

/**
 * The pin table of the three sources a pack can draw from, keyed by the `from.pin` of an asset: the voice repositories
 * (`voicePins`), the single-file helpers (`helperJobs`, the rows of `pinnedJobs()` in `electron/voice-weights.cjs`) and
 * the upstream repositories of `config/friday-core.json`. Pure. A helper or Core pin carries the same shape as a voice
 * pin (`revision`, `files`, `licenseRecord`) so the one gate and the one notice code read all three.
 */
function pinTable({ voicePins, helperJobs = [], core = null, licences = {}, derived = [] }) {
  const table = { ...(voicePins || {}) };
  // A record exists only for an id the allowlist knows, so the bundle gate refuses every other one.
  const recordFor = (id, url) =>
    licences[id] ? { licenseRecord: { id, url, redistribution: licences[id].redistribution } } : {};
  for (const job of helperJobs) {
    const first = job.sources?.[0];
    table[job.id] = {
      revision: "",
      license: job.license,
      ...recordFor(job.license, licences[job.license]?.url),
      files: { [job.file]: { sha256: job.sha256, bytes: job.bytes } },
      urlFor: () => first?.url,
    };
  }
  // A FRIDAY-made model (recipe derived-brain) is its own pin: the files are pinned by the digests the pack row holds.
  for (const model of derived) {
    table[model.fridayId] = {
      revision: "",
      license: model.base?.licence?.id,
      ...recordFor(model.base?.licence?.id, model.base?.licence?.source),
      base: model.base,
      weights: model.weights,
      files: Object.fromEntries(
        (model.files || []).map((file) => [
          file.path,
          {
            sha256: file.sha256 ?? null,
            bytes: file.bytes ?? null,
            ...(file.sizeHint ? { sizeHint: file.sizeHint } : {}),
          },
        ]),
      ),
    };
  }
  for (const variant of core?.variants || []) {
    for (const file of variant.files || []) {
      const up = file.upstream;
      if (!up?.repo) continue;
      const known = table[up.repo] || {
        revision: up.revision ?? null,
        license: variant.licence?.id,
        ...recordFor(variant.licence?.id, variant.licence?.source),
        files: {},
      };
      if (up.revision && known.revision && known.revision !== up.revision)
        throw new Error(`${up.repo} is pinned at two revisions in the Core manifest`);
      known.files[up.file] = {
        sha256: file.sha256 ?? null,
        bytes: file.bytes ?? null,
        ...(file.sizeHint ? { sizeHint: file.sizeHint } : {}),
      };
      table[up.repo] = known;
    }
  }
  return table;
}

/** One asset of the manifest shape for a pinned file. The file name is `<fridayId>--<path with each / as two dashes>`. */
function derivedAsset(names, filePath, row, pin, partBytes, extra = {}) {
  return {
    fridayId: names.fridayId,
    fridayName: names.fridayName,
    path: filePath,
    file: `${names.fridayId}--${filePath.split("/").join("--")}`,
    ...(extra.disk ? { disk: extra.disk } : {}),
    // A file with no record yet carries its size hint (planning only) and a null digest until it is resolved.
    sha256: row.sha256 ?? null,
    bytes: row.bytes ?? row.sizeHint ?? null,
    parts: Number.isInteger(row.bytes ?? row.sizeHint)
      ? partCount(row.bytes ?? row.sizeHint, partBytes)
      : 0,
    from: { pin, file: filePath, recipe: "copy", recipeVersion: 1 },
  };
}

/** The packs of a manifest, in order; a manifest of the first layout has none. */
function packsOf(manifest) {
  return Array.isArray(manifest?.packs) ? manifest.packs : [];
}

/** The owner-built packs (`ownPacks`): FRIDAY-made weights the release workflow never builds. */
function ownPacksOf(manifest) {
  return Array.isArray(manifest?.ownPacks) ? manifest.ownPacks : [];
}

/** One FRIDAY-made model of an own pack: its files become assets of the `derived-brain` recipe. */
function derivedBrainAssets(model, partBytes) {
  return (model.files || []).map((file) => {
    const bytes = file.bytes ?? file.sizeHint ?? null;
    return {
      fridayId: model.fridayId,
      fridayName: model.fridayName,
      path: file.path,
      file: `${model.fridayId}--${file.path.split("/").join("--")}`,
      sha256: file.sha256 ?? null,
      bytes,
      parts: Number.isInteger(bytes) ? partCount(bytes, partBytes) : 0,
      from: {
        pin: model.fridayId,
        file: file.path,
        recipe: DERIVED_BRAIN,
        recipeVersion: 1,
        derivedSha256: file.sha256 ?? null,
      },
    };
  });
}

/**
 * The derived models of an own pack with their base's terms from `config/brain/brain.json` (the one place they are kept):
 * a model whose base repo the Brain source does not name is left without terms, and the bundle gate then refuses it.
 */
function derivedWithTerms(derived, brainSource) {
  const bases = [brainSource?.base, brainSource?.biggerTier].filter(Boolean);
  return (derived || []).map((model) => {
    const base = bases.find((row) => row.repo === model.base?.repo);
    return base?.licence ? { ...model, base: { ...model.base, licence: base.licence } } : model;
  });
}

/** The pack row `id` from `packs`, or from `ownPacks` when `own` is set. */
function packRow(manifest, id, own = false) {
  return (own ? ownPacksOf(manifest) : packsOf(manifest)).find((row) => row.id === id);
}

/** Problems in the `ownPacks` rows, pure: an empty list means they are sound. */
function ownPacksProblems(manifest) {
  const problems = [];
  const tags = new Set(packsOf(manifest).map((row) => row.tag));
  const files = new Set();
  for (const pack of ownPacksOf(manifest)) {
    const where = `own pack ${pack.id}`;
    if (!/^[a-z]+(-[a-z]+)*-weights$/.test(String(pack.id || ""))) problems.push(`bad ${where}`);
    if (!String(pack.fridayName || "").startsWith("FRIDAY "))
      problems.push(`${where}: fridayName must start with FRIDAY`);
    if (!REVISION.test(String(pack.revision || ""))) problems.push(`${where}: bad revision`);
    if (pack.tag !== `friday-${pack.id}-${pack.revision}`)
      problems.push(`${where}: tag must be friday-${pack.id}-<revision>`);
    if (pack.title !== `${pack.fridayName} ${pack.revision}`)
      problems.push(`${where}: title must be <fridayName> <revision>`);
    if (tags.has(pack.tag)) problems.push(`${where}: the tag ${pack.tag} is already a pack tag`);
    tags.add(pack.tag);
    if (!Array.isArray(pack.derived) || !pack.derived.length)
      problems.push(`${where}: no derived models`);
    for (const model of pack.derived || []) {
      if (!/^friday-[a-z0-9-]+$/.test(String(model.fridayId || "")))
        problems.push(`${where}: bad fridayId ${model.fridayId}`);
      if (!["base-quantized", "fine-tuned"].includes(model.weights))
        problems.push(`${where}: ${model.fridayId} weights must be base-quantized or fine-tuned`);
      if (!model.base?.repo) problems.push(`${where}: ${model.fridayId} names no base repo`);
      if (!(model.files || []).length) problems.push(`${where}: ${model.fridayId} has no files`);
      for (const file of model.files || []) {
        const key = `${model.fridayId}/${file.path}`;
        if (files.has(key)) problems.push(`${where}: duplicate file ${key}`);
        files.add(key);
        if (file.sha256 !== null && !SHA256.test(String(file.sha256 || "")))
          problems.push(`${where}: ${key} sha256 must be null or 64 hex characters`);
        if (!Number.isInteger(file.bytes ?? file.sizeHint))
          problems.push(`${where}: ${key} needs bytes or sizeHint`);
        if (file.sha256 && !Number.isInteger(file.bytes))
          problems.push(`${where}: ${key} is pinned but has no exact bytes`);
      }
    }
  }
  return problems;
}

/**
 * Every asset of one pack: the voice models it names from the manifest list (keeping every field), then its single-file
 * helpers from `helperJobs`, then its Core variants from `core`. Nothing is copied into the manifest twice.
 */
function packAssets(manifest, packId, { helperJobs = [], core = null, own = false } = {}) {
  const pack = packRow(manifest, packId, own);
  if (!pack) throw new Error(`unknown pack: ${packId}`);
  const partBytes = manifest.partBytes;
  if (own) return (pack.derived || []).flatMap((model) => derivedBrainAssets(model, partBytes));
  const assets = (manifest.assets || []).filter((asset) =>
    (pack.models || []).includes(asset.fridayId),
  );
  for (const id of pack.helpers || []) {
    const job = helperJobs.find((row) => row.id === id);
    const names = HELPER_NAMES[id];
    if (!job || !names) throw new Error(`${pack.id}: no helper pin ${id}`);
    assets.push(derivedAsset(names, job.file, job, id, partBytes));
  }
  for (const id of pack.core || []) {
    const variant = (core?.variants || []).find((row) => row.id === id);
    if (!variant) throw new Error(`${pack.id}: no Core variant ${id}`);
    for (const file of variant.files || []) {
      const up = file.upstream || {};
      assets.push(
        derivedAsset(variant, up.file || "", file, up.repo, partBytes, { disk: file.disk }),
      );
    }
  }
  return assets;
}

/** The manifest of one pack, in the shape `buildPack` builds: its own name, revision, tag and title, and its assets. */
function packManifest(manifest, packId, sources = {}) {
  const pack = packRow(manifest, packId, sources.own === true);
  if (!pack)
    throw new Error(
      `unknown pack: ${packId} (the ${sources.own === true ? "own " : ""}packs are ${(sources.own ===
      true
        ? ownPacksOf(manifest)
        : packsOf(manifest)
      )
        .map((row) => row.id)
        .join(", ")})`,
    );
  return {
    pack: pack.id,
    fridayName: pack.fridayName,
    revision: pack.revision,
    repository: manifest.repository,
    tag: pack.tag,
    title: pack.title,
    partBytes: manifest.partBytes,
    assets: packAssets(manifest, packId, sources),
  };
}

/**
 * Problems in the pack layer of a manifest, pure: names, tags, and that every asset belongs to exactly one pack (the
 * voice list through `models`, every helper and Core variant by its id). An empty list means the layout is sound.
 */
function packsProblems(manifest, { helperJobs = [], core = null } = {}) {
  const problems = [];
  const packs = packsOf(manifest);
  if (!packs.length) return ["the manifest lists no packs"];
  const ids = new Set();
  const owner = new Map();
  const claim = (key, id) => {
    if (owner.has(key)) problems.push(`${key} is in both ${owner.get(key)} and ${id}`);
    owner.set(key, id);
  };
  for (const pack of packs) {
    if (!/^[a-z]+(-[a-z]+)*-weights$/.test(String(pack.id || "")))
      problems.push(`bad pack id ${pack.id}`);
    if (ids.has(pack.id)) problems.push(`duplicate pack ${pack.id}`);
    ids.add(pack.id);
    if (!String(pack.fridayName || "").startsWith("FRIDAY "))
      problems.push(`${pack.id}: fridayName must start with FRIDAY`);
    if (!REVISION.test(String(pack.revision || ""))) problems.push(`${pack.id}: bad revision`);
    if (pack.tag !== `friday-${pack.id}-${pack.revision}`)
      problems.push(`${pack.id}: tag must be friday-${pack.id}-<revision>`);
    if (pack.title !== `${pack.fridayName} ${pack.revision}`)
      problems.push(`${pack.id}: title must be <fridayName> <revision>`);
    for (const id of pack.models || []) claim(`model ${id}`, pack.id);
    for (const id of pack.helpers || []) {
      claim(`helper ${id}`, pack.id);
      if (!helperJobs.some((row) => row.id === id) || !HELPER_NAMES[id])
        problems.push(`${pack.id}: no helper pin ${id}`);
    }
    for (const id of pack.core || []) {
      claim(`core ${id}`, pack.id);
      if (!(core?.variants || []).some((row) => row.id === id))
        problems.push(`${pack.id}: no Core variant ${id}`);
    }
  }
  const listed = new Set((manifest.assets || []).map((asset) => asset.fridayId));
  for (const id of listed)
    if (!owner.has(`model ${id}`)) problems.push(`model ${id} is in no pack`);
  for (const [key] of owner)
    if (key.startsWith("model ") && !listed.has(key.slice(6))) problems.push(`${key} has no asset`);
  for (const job of helperJobs) {
    const held = owner.has(`helper ${job.id}`);
    const waiting = packs.some((pack) => (pack.pending || []).some((row) => row.id === job.id));
    if (held === waiting) problems.push(`helper ${job.id} must be in exactly one pack or pending`);
  }
  // A FRIDAY Brain variant (`brain` key) is served by the own pack (`ownPacks`) or assembled on the PC: it is in no `packs` row.
  for (const variant of core?.variants || [])
    if (!variant.brain && !owner.has(`core ${variant.id}`))
      problems.push(`Core variant ${variant.id} is in no pack`);
  return problems;
}

/**
 * Every problem in a manifest, against the pin table. Pure: an empty list means the plan is sound. A `copy` asset must
 * carry exactly the size and SHA-256 its pin carries; a derived recipe must pin the derived hash.
 */
function manifestProblems(manifest, pins, { planOnly = false } = {}) {
  const problems = [];
  const add = (text) => problems.push(text);
  if (!manifest || typeof manifest !== "object") return ["the manifest is not an object"];
  const legacy = manifest.pack === LEGACY_PACK;
  if (!legacy && !/^[a-z]+(-[a-z]+)*-weights$/.test(String(manifest.pack || "")))
    add("pack must be friday-models or a <name>-weights pack");
  if (!REVISION.test(String(manifest.revision || "")))
    add("revision must look like 2026.11.1 (year.month.number)");
  const wantTag = legacy
    ? `${TAG_PREFIX}${manifest.revision}`
    : `friday-${manifest.pack}-${manifest.revision}`;
  if (manifest.tag !== wantTag)
    add(`tag must be ${wantTag.replace(manifest.revision, "<revision>")}`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(manifest.repository || "")))
    add("repository must be owner/name");
  if (legacy && !String(manifest.title || "").startsWith("FRIDAY Models"))
    add("title must start with FRIDAY Models");
  if (!legacy && manifest.title !== `${manifest.fridayName} ${manifest.revision}`)
    add("title must be <fridayName> <revision>");
  const partBytes = manifest.partBytes;
  if (!Number.isInteger(partBytes) || partBytes <= 0 || partBytes >= ASSET_LIMIT)
    add(`partBytes must be a whole number under ${formatBytes(ASSET_LIMIT)}`);
  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
  if (!assets.length) add("the manifest lists no assets");
  const names = new Set();
  let total = 0;
  for (const asset of assets) {
    const where = asset?.file || "(no file)";
    for (const key of ["fridayId", "fridayName", "path", "file"]) {
      if (typeof asset?.[key] !== "string" || !asset[key]) add(`${where}: ${key} is missing`);
    }
    if (!/^friday-[a-z0-9-]+$/.test(String(asset?.fridayId || ""))) add(`${where}: bad fridayId`);
    if (!String(asset?.fridayName || "").startsWith("FRIDAY "))
      add(`${where}: fridayName must start with FRIDAY`);
    if (!String(asset?.file || "").startsWith(`${asset?.fridayId}--`))
      add(`${where}: the file name must start with <fridayId>--`);
    if (/[\\/:*?"<>|\s]/.test(String(asset?.file || "")))
      add(`${where}: the file name has a bad character`);
    const key = String(asset?.file || "").toLowerCase();
    if (names.has(key)) add(`${where}: duplicate file name`);
    names.add(key);
    const from = asset?.from || {};
    const pin = pins?.[from.pin];
    const row = pin?.files?.[from.file];
    // A plan (dry run) may name an asset whose record is not resolved yet, and so may an asset whose record the source
    // could not give (the build then keeps a verified staged copy or refuses it by name); a build never packs one.
    if (!planOnly && !row?.unresolved && !SHA256.test(String(asset?.sha256 || "")))
      add(`${where}: sha256 must be 64 hex characters`);
    if (!Number.isInteger(asset?.bytes) || asset.bytes <= 0)
      add(`${where}: bytes must be a whole number`);
    else if (
      Number.isInteger(partBytes) &&
      partBytes > 0 &&
      asset.parts !== partCount(asset.bytes, partBytes)
    )
      add(`${where}: parts must be ${partCount(asset.bytes, partBytes)}`);
    total += asset?.parts > 0 ? asset.parts : 1;
    if (!RECIPES.includes(from.recipe))
      add(`${where}: recipe must be one of ${RECIPES.join(", ")}`);
    if (!Number.isInteger(from.recipeVersion) || from.recipeVersion < 1)
      add(`${where}: recipeVersion is missing`);
    if (!pin) add(`${where}: no pin ${from.pin}`);
    else if (!row) add(`${where}: the pin has no file ${from.file}`);
    else if (from.recipe === "copy") {
      // A record the pin holds must match. A row with none is settled from the resolver before the build (`settlePins`
      // marks one the source could not give as `unresolved`: it is kept staged or refused by name); a plan tolerates it.
      if (row.sha256) {
        if (row.sha256 !== asset.sha256 || row.bytes !== asset.bytes)
          add(`${where}: a copy must carry the size and SHA-256 of its pin`);
      } else if (!planOnly && !row.unresolved) {
        add(
          `${where}: a copy must carry the size and SHA-256 of its pin (the pin has no record yet)`,
        );
      }
    } else if (from.recipe === DERIVED_BRAIN && planOnly && !from.derivedSha256 && !asset.sha256) {
      // A plan may name a FRIDAY-made file that has not been built and pinned yet.
    } else if (
      !SHA256.test(String(from.derivedSha256 || "")) ||
      asset.sha256 !== from.derivedSha256
    ) {
      add(`${where}: a derived recipe must pin the derived SHA-256 as the asset's own`);
    } else if (from.recipe === "ct2-int8" && !CT2_OUTPUTS.includes(asset.path)) {
      add(`${where}: a ct2-int8 asset must be one of ${CT2_OUTPUTS.join(", ")}`);
    }
  }
  if (total + 3 > ASSET_COUNT_LIMIT) add("too many release assets");
  return problems;
}

/** Models whose pin the bundle gate refuses. Pure. */
function refusedModels(manifest, pins, gate) {
  const refused = [];
  for (const model of modelsOf(manifest)) {
    if (!gate(pins?.[model.pin])) refused.push(model);
  }
  return refused;
}

// ---------------------------------------------------------------------------------------------------- resolve

/** A commit or release name that may sit in a download address: plain name characters only. */
const COMMIT_NAME = /^[0-9A-Za-z._-]{1,80}$/;
/** Where every digest this build packs came from; `staged` is a copy kept from an earlier run, `built` a FRIDAY recipe. */
const DIGEST_SOURCES = ["official", "vendor-sums", "first-seen", "none", "staged", "built"];

/** True when a pin row carries a full record: a SHA-256 and the exact size. */
function rowKnown(row) {
  return (
    SHA256.test(String(row?.sha256 || "")) && Number.isSafeInteger(row?.bytes) && row.bytes > 0
  );
}

/** The `(pin, file)` pairs a manifest packs or converts: a copy asset names one file, a derived asset the whole pin. */
function neededFiles(manifest, pins) {
  const seen = new Set();
  const out = [];
  const add = (pin, file) => {
    const key = `${pin}\u0000${file}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ pin, file });
  };
  for (const asset of manifest?.assets || []) {
    const from = asset.from || {};
    const entry = pins?.[from.pin];
    if (!entry || from.recipe === DERIVED_BRAIN) continue;
    if (from.recipe === "copy") add(from.pin, from.file);
    else for (const name of Object.keys(entry.files || {})) add(from.pin, name);
  }
  return out;
}

/**
 * Settle the pin table from the resolver: every file the manifest needs whose record is missing (null) is asked once
 * through `resolveFile({ pin, file, entry })`, which answers `{ ok, revision, sha256, bytes, digestSource, reason }`.
 * Returns `{ pins, unresolved, notices }`: a copy of the table whose settled rows carry `sha256`, `bytes`,
 * `digestSource` and the pin its `revision`; a row the source could not give carries `unresolved` (the reason) and is
 * listed. The table passed in is not changed. With no `resolveFile` nothing is asked (a plan). Never throws.
 */
async function settlePins({ manifest, pins, resolveFile }) {
  const next = { ...(pins || {}) };
  const copied = new Set();
  const revisions = new Map();
  const unresolved = [];
  const notices = [];
  const own = (id) => {
    if (!copied.has(id)) {
      const files = {};
      for (const [name, row] of Object.entries(pins[id].files || {})) files[name] = { ...row };
      next[id] = { ...pins[id], files };
      copied.add(id);
    }
    return next[id];
  };
  for (const { pin, file } of neededFiles(manifest, pins)) {
    if (typeof resolveFile !== "function" || rowKnown(pins[pin].files?.[file])) continue;
    let found;
    try {
      found = await resolveFile({ pin, file, entry: pins[pin] });
    } catch (error) {
      found = { ok: false, reason: String(error?.message || error).slice(0, 160) };
    }
    const entry = own(pin);
    const row = entry.files[file] || (entry.files[file] = { sha256: null, bytes: null });
    let why = "";
    if (!found?.ok) why = String(found?.reason || "no answer").slice(0, 160);
    else if (!rowKnown(found)) why = `the source gave no digest or size for ${file}`;
    else if (found.revision && !COMMIT_NAME.test(String(found.revision))) why = "bad commit name";
    else if (found.revision && revisions.get(pin) && revisions.get(pin) !== found.revision)
      why = "the source moved while it was being read";
    if (why) {
      row.unresolved = why;
      unresolved.push({ pin, file, reason: why });
      continue;
    }
    row.sha256 = String(found.sha256).toLowerCase();
    row.bytes = found.bytes;
    row.digestSource = DIGEST_SOURCES.includes(found.digestSource)
      ? found.digestSource
      : "official";
    delete row.unresolved;
    if (found.revision) {
      revisions.set(pin, found.revision);
      entry.revision = found.revision;
    }
    if (found.notice) notices.push(`${pin}: ${found.notice}`);
  }
  return { pins: next, unresolved, notices };
}

/**
 * The manifest with every copy asset carrying the record it will be packed against: the resolved `sha256`, `bytes`,
 * `parts`, the commit (`revision`) and where the digest came from (`digestSource`). A derived asset keeps its own
 * recipe hash and says `built`. An asset whose record is unresolved is left as it is: the build keeps a verified staged
 * copy of it or refuses it. Pure; the manifest passed in is not changed.
 */
function materializeAssets(manifest, settled) {
  const partBytes = manifest.partBytes;
  return {
    ...manifest,
    assets: (manifest.assets || []).map((asset) => {
      const from = asset.from || {};
      if (from.recipe !== "copy") return { ...asset, digestSource: asset.digestSource || "built" };
      const entry = settled?.pins?.[from.pin];
      const row = entry?.files?.[from.file];
      if (!rowKnown(row)) return asset;
      return {
        ...asset,
        sha256: row.sha256,
        bytes: row.bytes,
        parts: partCount(row.bytes, partBytes),
        ...(entry.revision ? { revision: entry.revision } : {}),
        digestSource: row.digestSource || "official",
      };
    }),
  };
}

const MAX_HASH_FETCH = 16 * 1024 * 1024;

/**
 * The default `resolveFile` of a real build: a file of a single-file helper pin goes to the voice-weights record of
 * that helper, any other file to the resolver's `hf-file` source (the commit `main` points at, the file's LFS digest
 * and exact size). A small file the source lists without a digest is fetched once at that commit, checked against its
 * git blob id when the source names one, and hashed: its digest is `first-seen`. Never throws.
 */
function makeResolveFile({
  root,
  offline = false,
  resolver,
  helperResolve,
  fetchImpl = globalThis.fetch,
}) {
  return async ({ pin, file, entry }) => {
    try {
      const record =
        typeof entry?.urlFor === "function"
          ? await helperResolve(pin, { root, offline })
          : await resolver.resolve(
              {
                id: `hf:${pin}:${file}`,
                sources: [{ kind: "hf-file", repo: pin, file, branch: "main" }],
                compare: "commit",
              },
              { root, offline },
            );
      if (!record?.ok) return { ok: false, reason: String(record?.reason || "no answer") };
      const revision = String(record.version || record.tag || "");
      const found = {
        ok: true,
        revision,
        sha256: String(record.sha256 || "").toLowerCase(),
        bytes: Number(record.size) || 0,
        digestSource: record.digestSource || "official",
        ...(record.notice ? { notice: record.notice } : {}),
      };
      if (SHA256.test(found.sha256)) return found;
      if (typeof entry?.urlFor === "function" || !COMMIT_NAME.test(revision))
        return { ok: false, reason: `the source publishes no digest for ${file}` };
      const res = await fetchImpl(hfUrl(pin, revision, file));
      if (!res.ok) return { ok: false, reason: `HTTP ${res.status} reading ${file}` };
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length > MAX_HASH_FETCH)
        return {
          ok: false,
          reason: `${file} has no official digest and is too large to hash here`,
        };
      if (record.gitBlob) {
        const blob = crypto
          .createHash("sha1")
          .update(`blob ${body.length}\0`)
          .update(body)
          .digest("hex");
        if (blob !== String(record.gitBlob).toLowerCase())
          return { ok: false, reason: `${file} does not match its git blob id` };
      }
      return {
        ...found,
        sha256: crypto.createHash("sha256").update(body).digest("hex"),
        bytes: body.length,
        digestSource: "first-seen",
      };
    } catch (error) {
      return { ok: false, reason: String(error?.message || error).slice(0, 160) };
    }
  };
}

// ---------------------------------------------------------------------------------------------------- notice

/** One NOTICE.md line for a model: its licence, the official licence page, the origin and the duty that travels. */
function noticeLine(model, pin) {
  const rec = pin?.licenseRecord;
  if (!rec) throw new Error(`no licence record for ${model.pin}`);
  const duty = CLASS_TEXT[rec.redistribution];
  if (!duty) throw new Error(`no redistribution text for ${model.pin}`);
  const upstream = rec.upstream
    ? `; the upstream card now names ${rec.upstream.id} (${rec.upstream.url})`
    : "";
  if (model.assets.some((asset) => asset.from?.recipe === DERIVED_BRAIN)) {
    // The permissive-licence duties: a copy of the licence ships with the files, the change is stated, the notices are kept.
    const origin = pin?.base?.repo || model.pin;
    const how =
      pin?.weights === "fine-tuned"
        ? "fine-tuned from the base, converted to GGUF and quantised by devendrarj25"
        : "the base model converted to GGUF and quantised by devendrarj25, not fine-tuned";
    return `- ${model.fridayName}: ${rec.id} (${rec.url}); derived from ${origin}; MODIFIED: ${how}; the licence text ships as LICENSE-${rec.id}.txt and the copyright and attribution notices of ${origin} are kept; the original authors do not endorse this model; ${duty}${upstream}.`;
  }
  const converted = model.assets.find(
    (asset) => asset.from?.recipe && asset.from.recipe !== "copy",
  );
  const form = converted
    ? `converted with the ${converted.from.recipe} recipe (version ${converted.from.recipeVersion}), the content otherwise unchanged`
    : "unmodified copy";
  return `- ${model.fridayName}: ${rec.id} (${rec.url}); origin ${model.pin}; ${form}; ${duty}${upstream}.`;
}

/** The name of the filled manifest in the release: `friday-models.json` for the first layout, else `friday-<pack>.json`. */
function manifestFileName(manifest) {
  return manifest.pack === LEGACY_PACK ? "friday-models.json" : `friday-${manifest.pack}.json`;
}

/** The whole NOTICE.md for the models in `built`. The only file that names an upstream licence. */
function buildNotice(manifest, built, pins) {
  const lines = [
    `# ${manifest.title}`,
    "",
    `Published by devendrarj25 as the ${manifest.fridayName || "FRIDAY Models"} pack, revision ${manifest.revision}.`,
    "FRIDAY downloads these files during setup and install, checks every SHA-256 in SHA256SUMS, and keeps them on the owner's PC.",
    `A file larger than one release asset is split into .part001, .part002 and so on; joined in order they give the file named in ${manifestFileName(manifest)}.`,
    "",
    "## Licences of the included models",
    "",
    ...built.map((model) => noticeLine(model, pins[model.pin])),
    "",
  ];
  return lines.join("\n");
}

function sha256sumsText(rows) {
  return rows.map((row) => `${row.sha256}  ${row.file}`).join("\n") + "\n";
}

function quoteArg(value) {
  return /^[\w./:=@%+-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

/** The command the owner runs from inside `--out`. It is printed, never run. */
function uploadCommand(manifest, files) {
  const head = [
    "gh release create",
    manifest.tag,
    `--repo ${manifest.repository}`,
    `--title ${quoteArg(manifest.title)}`,
    "--notes-file NOTICE.md",
    "--latest=false",
  ];
  return [...head, ...files].join(" ");
}

// ------------------------------------------------------------------------------------------------------ build

function hfUrl(repo, revision, file) {
  const encoded = file.split("/").map(encodeURIComponent).join("/");
  return `https://huggingface.co/${repo}/resolve/${revision}/${encoded}`;
}

/** The files of a model that are over `maxBytes`; a model with any such file is skipped as a whole. */
function oversizeFiles(model, maxBytes) {
  if (!Number.isFinite(maxBytes)) return [];
  return model.assets.filter((asset) => asset.bytes > maxBytes);
}

async function fileIsDone(target, asset) {
  if (!fs.existsSync(target) || fs.statSync(target).size !== asset.bytes) return false;
  return (await sha256File(target)) === asset.sha256;
}

/** The python the converter runs with: the owner's `--python`, else `python` on Windows and `python3` elsewhere. */
function defaultPython() {
  return process.platform === "win32" ? "python" : "python3";
}

/** Run `kernel/voice_merge.py convert` (isolated, no shell); throws when it fails. Injected in tests. */
function runConvert({ python, source, out, quantization }) {
  childProcess.execFileSync(
    python,
    ["-I", CT2_SCRIPT, "convert", source, out, "--quantization", quantization],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
}

/** The conversions a model needs, one per source pin and recipe: `[{ pin, recipe, recipeVersion, files }]`. Pure. */
function conversionsOf(model) {
  const steps = new Map();
  for (const asset of model.assets) {
    const from = asset.from || {};
    if (from.recipe !== "ct2-int8") continue;
    const key = `${from.pin}|${from.recipe}|${from.recipeVersion}`;
    if (!steps.has(key))
      steps.set(key, {
        fridayId: model.fridayId,
        pin: from.pin,
        recipe: from.recipe,
        recipeVersion: from.recipeVersion,
        files: [],
      });
    steps.get(key).files.push(asset.path);
  }
  return [...steps.values()];
}

/**
 * Convert the source pin of a `ct2-int8` asset once: fetch every file of the pin (SHA-256 and size checked by the
 * shared downloader) into a work folder, run the converter, and return the folder it wrote. Cached per source.
 */
async function convertSource(asset, pins, outDir, options) {
  const { download, log, conversions, runner, python } = options;
  const { pin: pinId, recipe, recipeVersion } = asset.from;
  const key = `${asset.fridayId}|${pinId}|${recipe}|${recipeVersion}`;
  if (conversions.has(key)) return conversions.get(key);
  const pin = pins[pinId];
  const work = path.join(outDir, `.work-${asset.fridayId}`);
  const source = path.join(work, "source");
  const converted = path.join(work, recipe);
  fs.rmSync(converted, { recursive: true, force: true });
  fs.mkdirSync(source, { recursive: true });
  for (const [name, row] of Object.entries(pin.files)) {
    const target = path.join(source, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!rowKnown(row))
      throw new Error(
        `${asset.fridayId}: source ${name} has no official record${row.unresolved ? ` (${row.unresolved})` : ""}; refusing an unverified source`,
      );
    if (!(await fileIsDone(target, row))) {
      await download(pin.urlFor ? pin.urlFor(name) : hfUrl(pinId, pin.revision, name), target, {
        sha256: row.sha256,
        needBytes: row.bytes,
        label: `${asset.fridayId} source ${name}`,
      });
      log(`  fetched source ${name} (${row.bytes} bytes)`);
    }
  }
  log(`  converting ${pinId} with ${recipe} (version ${recipeVersion})`);
  runner({ python, source, out: converted, quantization: CT2_QUANTIZATION });
  conversions.set(key, converted);
  return converted;
}

/** Make one asset in `outDir`; returns the rows it left (one, or one per part). */
async function makeAsset(asset, pins, outDir, options) {
  const { download, partBytes, derived, log } = options;
  const target = path.join(outDir, asset.file);
  const count = partCount(asset.bytes, partBytes);
  const copyRow =
    asset.from.recipe === "copy" ? pins[asset.from.pin]?.files?.[asset.from.file] : null;
  if (copyRow && !rowKnown(copyRow)) {
    // No official record for this file: only a copy left by an earlier run that is still the hash recorded for it stays.
    const staged =
      SHA256.test(String(asset.sha256 || "")) &&
      (count > 1
        ? await partsIntact(outDir, asset.file, asset.bytes, asset.sha256, partBytes)
        : await fileIsDone(target, asset));
    if (!staged)
      throw new Error(
        `${asset.file}: no official record for ${asset.from.file}${copyRow.unresolved ? ` (${copyRow.unresolved})` : ""} and no verified staged copy; refusing an unverified file`,
      );
    options.staged.add(asset.file);
    options.notices.push(
      `${asset.file}: no official record (${copyRow.unresolved || "not resolved"}); kept the staged copy that matches its last recorded SHA-256`,
    );
    log(`  kept   ${asset.file} (staged copy, not re-checked against the source)`);
    return count > 1
      ? splitPlan(asset.file, asset.bytes, partBytes).map((part) => ({
          file: part.file,
          bytes: part.length,
        }))
      : [{ file: asset.file, bytes: asset.bytes, sha256: asset.sha256 }];
  }
  if (count > 1) {
    if (await partsIntact(outDir, asset.file, asset.bytes, asset.sha256, partBytes)) {
      log(`  kept   ${asset.file} (${count} parts already checked)`);
      return splitPlan(asset.file, asset.bytes, partBytes).map((part) => ({
        file: part.file,
        bytes: part.length,
      }));
    }
  } else if (await fileIsDone(target, asset)) {
    log(`  kept   ${asset.file} (already checked)`);
    return [{ file: asset.file, bytes: asset.bytes, sha256: asset.sha256 }];
  }
  const from = asset.from;
  let source = target;
  if (from.recipe !== "copy" && derived) {
    const given = path.join(derived, ...asset.path.split("/"));
    if (fs.existsSync(given) && (await sha256File(given)) === asset.sha256) {
      fs.copyFileSync(given, target);
      log(`  derived ${asset.file}`);
    }
  }
  if (from.recipe === "ct2-int8" && !(await fileIsDone(target, asset))) {
    if (!options.conversions) throw new Error(`${asset.file}: no converter is set up`);
    const folder = await convertSource(asset, pins, outDir, options);
    const made = path.join(folder, asset.path);
    if (fs.existsSync(made)) fs.copyFileSync(made, target);
    if (!(await fileIsDone(target, asset))) {
      fs.rmSync(target, { force: true });
      throw new Error(
        `${asset.file}: the converted file does not match its pinned SHA-256 (recipe ${from.recipe} version ${from.recipeVersion}; a different numpy or CTranslate2 can change the bytes)`,
      );
    }
    log(`  converted ${asset.file}`);
  }
  if (!(await fileIsDone(target, asset))) {
    if (from.recipe !== "copy")
      throw new Error(
        `${asset.file}: the derived file is missing or does not match its pinned SHA-256`,
      );
    const pin = pins[from.pin];
    if (!pin.urlFor && !COMMIT_NAME.test(String(pin.revision || "")))
      throw new Error(`${asset.file}: the pin ${from.pin} names no commit to fetch from`);
    await download(
      pin.urlFor ? pin.urlFor(from.file) : hfUrl(from.pin, pin.revision, from.file),
      source,
      {
        sha256: asset.sha256,
        needBytes: asset.bytes,
        label: asset.file,
      },
    );
    if (!(await fileIsDone(target, asset))) {
      fs.rmSync(target, { force: true });
      throw new Error(
        `${asset.file}: the downloaded file is not the record (its SHA-256 or size differs); removed`,
      );
    }
    log(`  fetched ${asset.file} (${asset.bytes} bytes)`);
  }
  if (count > 1) {
    const rows = await splitFile(target, outDir, asset.file, partBytes);
    fs.rmSync(target, { force: true });
    log(`  split  ${asset.file} into ${count} parts`);
    return rows;
  }
  return [{ file: asset.file, bytes: asset.bytes, sha256: asset.sha256 }];
}

/**
 * Build the pack into `outDir`. `download` is injected (the shared downloader by default) so tests need no network.
 * Returns `{ built, skipped, files, rows, manifest, command }`; nothing is uploaded.
 */
async function buildPack(options) {
  const {
    manifest,
    pins,
    gate,
    outDir,
    only = null,
    maxBytes = Infinity,
    partBytes = manifest.partBytes,
    derived = null,
    download,
    dryRun = false,
    python = defaultPython(),
    convert = runConvert,
    log = () => {},
  } = options;
  const problems = manifestProblems(manifest, pins, { planOnly: dryRun });
  if (problems.length)
    throw new Error(`the manifest is not sound:\n  ${problems.slice(0, 8).join("\n  ")}`);
  const notices = [...(options.notices || [])];
  const staged = new Set();
  let models = modelsOf(manifest);
  if (only) {
    const unknown = only.filter((id) => !models.some((model) => model.fridayId === id));
    if (unknown.length) throw new Error(`unknown model id: ${unknown.join(", ")}`);
    models = models.filter((model) => only.includes(model.fridayId));
  }
  const refused = refusedModels({ assets: models.flatMap((m) => m.assets) }, pins, gate);
  if (refused.length)
    throw new Error(`refused by the bundle gate: ${refused.map((m) => m.fridayName).join(", ")}`);

  const skipped = [];
  const selected = [];
  for (const model of models) {
    const big = oversizeFiles(model, maxBytes);
    if (big.length)
      skipped.push({
        fridayId: model.fridayId,
        fridayName: model.fridayName,
        reason: `${big.map((a) => a.file).join(", ")} is over ${maxBytes} bytes`,
      });
    else selected.push(model);
  }
  for (const row of skipped) log(`skipped ${row.fridayName}: ${row.reason}`);
  if (dryRun) {
    const steps = [];
    for (const model of selected) {
      log(
        `would build ${model.fridayName} (${model.assets.length} files, ${model.assets.reduce((n, a) => n + a.bytes, 0)} bytes)`,
      );
      for (const step of conversionsOf(model)) {
        steps.push(step);
        log(
          `  would convert ${step.pin} with ${step.recipe} (version ${step.recipeVersion}) by kernel/voice_merge.py convert into ${step.files.join(", ")}`,
        );
      }
    }
    return { built: selected, skipped, files: [], rows: [], manifest, command: "", steps, notices };
  }

  fs.mkdirSync(outDir, { recursive: true });
  const rows = [];
  const partsOf = new Map();
  const conversions = new Map();
  try {
    for (const model of selected) {
      log(`${model.fridayName}`);
      for (const asset of model.assets) {
        const made = await makeAsset(asset, pins, outDir, {
          download,
          partBytes,
          derived,
          log,
          conversions,
          runner: convert,
          python,
          staged,
          notices,
        });
        for (const row of made) {
          const full = path.join(outDir, row.file);
          rows.push({
            file: row.file,
            bytes: row.bytes,
            sha256: row.sha256 || (await sha256File(full)),
          });
        }
        if (made.length > 1)
          partsOf.set(
            asset.file,
            made.map((p) => p.file),
          );
      }
    }
  } finally {
    for (const model of selected)
      fs.rmSync(path.join(outDir, `.work-${model.fridayId}`), { recursive: true, force: true });
  }
  const sums = new Map(rows.map((row) => [row.file, row]));
  const finalRows = [...sums.values()];
  const filled = {
    ...manifest,
    assets: selected.flatMap((model) =>
      model.assets.map((asset) => ({
        ...asset,
        ...(staged.has(asset.file) ? { digestSource: "staged" } : {}),
        ...(partsOf.has(asset.file) ? { partFiles: partsOf.get(asset.file) } : {}),
      })),
    ),
    ...(skipped.length ? { skipped } : {}),
  };
  fs.writeFileSync(path.join(outDir, "SHA256SUMS"), sha256sumsText(finalRows));
  fs.writeFileSync(path.join(outDir, "NOTICE.md"), buildNotice(manifest, selected, pins));
  fs.writeFileSync(
    path.join(outDir, manifestFileName(manifest)),
    `${JSON.stringify(filled, null, 2)}\n`,
  );
  const files = [
    ...finalRows.map((row) => row.file),
    "SHA256SUMS",
    "NOTICE.md",
    manifestFileName(manifest),
  ];
  const command = uploadCommand(manifest, files);
  fs.writeFileSync(path.join(outDir, "upload-command.txt"), `${command}\n`);
  return { built: selected, skipped, files, rows: finalRows, manifest: filled, command, notices };
}

function parseArgs(argv) {
  const out = {
    pack: "",
    out: "",
    maxGb: Infinity,
    only: null,
    partBytes: 0,
    derived: "",
    python: "",
    dryRun: false,
    own: false,
    manifest: MANIFEST_FILE,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--pack") out.pack = argv[++i] || "";
    else if (arg === "--out") out.out = argv[++i] || "";
    else if (arg === "--max-gb") out.maxGb = Number(argv[++i]);
    else if (arg === "--only")
      out.only = String(argv[++i] || "")
        .split(",")
        .filter(Boolean);
    else if (arg === "--part-bytes") out.partBytes = Number(argv[++i]);
    else if (arg === "--derived") out.derived = argv[++i] || "";
    else if (arg === "--python") out.python = argv[++i] || "";
    else if (arg === "--manifest") out.manifest = path.resolve(argv[++i] || "");
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--own") out.own = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

/** The real `resolveFile` of a build: the resolver of `electron/`, the helper records of voice-weights, this PC's data root. */
function defaultResolveFile(opts) {
  const load = (name) => require("./electron-module.cjs").load(name);
  let root = "";
  try {
    root = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    root = "";
  }
  return makeResolveFile({
    root,
    offline: process.env.FRIDAY_OFFLINE === "1" || opts.offline === true,
    resolver: load("pin-resolver.cjs"),
    helperResolve: (id, o) => load("voice-weights.cjs").resolveHelper(id, o),
  });
}

async function main(argv) {
  const opts = parseArgs(argv);
  const whole = readManifest(opts.manifest);
  if (!opts.pack)
    throw new Error(
      `--pack <${(opts.own ? ownPacksOf(whole) : packsOf(whole))
        .map((row) => row.id)
        .join("|")}> is required: one pack is built per run`,
    );
  if (!opts.out) throw new Error("--out <folder outside the repository> is required");
  const outDir = path.resolve(opts.out);
  if (outDir === root || outDir.startsWith(root + path.sep))
    throw new Error("--out must be outside the repository");
  if (!(opts.maxGb > 0)) throw new Error("--max-gb must be a positive number");
  if (opts.partBytes && !(opts.partBytes > 0 && opts.partBytes < ASSET_LIMIT))
    throw new Error(`--part-bytes must be a whole number under ${formatBytes(ASSET_LIMIT)}`);
  const voicePins = require("./electron-module.cjs").load("voice-pins.cjs");
  const helperJobs = require("./electron-module.cjs").load("voice-weights.cjs").pinnedJobs();
  const core = readCore();
  const sources = { helperJobs, core };
  const problems = [...packsProblems(whole, sources), ...ownPacksProblems(whole)];
  if (problems.length)
    throw new Error(`the packs are not sound:\n  ${problems.slice(0, 8).join("\n  ")}`);
  const planned = packManifest(whole, opts.pack, { ...sources, own: opts.own });
  if (opts.own && !opts.dryRun && !opts.derived)
    throw new Error("--own needs --derived <the folder `brain:build package` wrote>");
  const { downloadUrl } = require("./electron-module.cjs").load("model-download.cjs");
  // The records come from the resolver now (one ask per file the pack packs); a plan asks nothing.
  const settled = await settlePins({
    manifest: planned,
    pins: pinTable({
      voicePins: voicePins.PINS,
      helperJobs,
      core,
      licences: voicePins.LICENCES,
      derived: opts.own
        ? derivedWithTerms(
            packRow(whole, opts.pack, true)?.derived,
            JSON.parse(fs.readFileSync(path.join(root, "config", "brain", "brain.json"), "utf8")),
          )
        : [],
    }),
    resolveFile: opts.dryRun ? null : defaultResolveFile(opts),
  });
  const manifest = materializeAssets(planned, settled);
  for (const row of settled.unresolved)
    console.log(`NOTICE ${row.pin} ${row.file}: no official record (${row.reason})`);
  const result = await buildPack({
    manifest,
    pins: settled.pins,
    notices: settled.notices,
    gate: voicePins.bundleAllowed,
    outDir,
    only: opts.only,
    maxBytes: Number.isFinite(opts.maxGb) ? Math.round(opts.maxGb * 1e9) : Infinity,
    partBytes: opts.partBytes || manifest.partBytes,
    derived: opts.derived ? path.resolve(opts.derived) : null,
    ...(opts.python ? { python: opts.python } : {}),
    download: downloadUrl,
    dryRun: opts.dryRun,
    log: (line) => console.log(line),
  });
  for (const line of result.notices) console.log(`NOTICE ${line}`);
  const total = result.built
    .flatMap((model) => model.assets)
    .reduce((sum, asset) => sum + asset.bytes, 0);
  console.log(
    `${manifest.title} (${manifest.tag}): ${result.built.length} models, ${result.built.reduce((n, m) => n + m.assets.length, 0)} files, ${total} bytes; ${result.skipped.length} skipped`,
  );
  if (opts.dryRun) {
    const parts = result.built.flatMap((model) => model.assets).reduce((n, a) => n + a.parts, 0);
    console.log(
      `Release ${manifest.tag}: ${parts} model files plus SHA256SUMS, NOTICE.md and ${manifestFileName(manifest)}`,
    );
    console.log("Upload (printed with every file name after a real build; not run here):");
    console.log(`  ${uploadCommand(manifest, ["<every file in the output folder>"])}`);
  } else {
    console.log(`Output: ${outDir}`);
    console.log("Upload (not run here; run it inside the output folder, as the owner):");
    console.log(`  ${result.command}`);
  }
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`FRIDAY Models: ${error.message}`);
      process.exitCode = 1;
    },
  );
}

module.exports = {
  MANIFEST_FILE,
  DEFAULT_PART_BYTES,
  ASSET_LIMIT,
  RECIPES,
  CT2_OUTPUTS,
  readManifest,
  readCore,
  CORE_FILE,
  LEGACY_PACK,
  HELPER_NAMES,
  pinTable,
  rowKnown,
  settlePins,
  materializeAssets,
  makeResolveFile,
  DIGEST_SOURCES,
  packsOf,
  ownPacksOf,
  ownPacksProblems,
  derivedBrainAssets,
  derivedWithTerms,
  DERIVED_BRAIN,
  packAssets,
  packManifest,
  packsProblems,
  manifestFileName,
  partCount,
  partName,
  splitPlan,
  splitFile,
  partsIntact,
  modelsOf,
  manifestProblems,
  refusedModels,
  noticeLine,
  buildNotice,
  sha256sumsText,
  uploadCommand,
  hfUrl,
  buildPack,
  conversionsOf,
  parseArgs,
};
