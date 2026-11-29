/**
 * FRIDAY Core: the local brain model and its weights, read from `config/friday-core.json`.
 *
 * This file is pure data handling: it reads the manifest, chooses the variant that fits this PC, plans which files to
 * fetch and from where, and checks a file against its pinned size and SHA-256. It starts no process and downloads
 * nothing; the Install Manager catalog calls it, and the downloader (`download-safety.cjs`) does the transfer.
 *
 * A file is only planned when it is pinned by a full 64-hex SHA-256 and a revision. An entry without a pin is
 * skipped and reported, never guessed. Sources come in the manifest's `mirrors` order, after a local build on this PC
 * when one holds the file: the FRIDAY Models release first (only when `config/friday-models.json` really holds a file
 * with the same SHA-256), the official upstream last.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MANIFEST_FILE = "friday-core.json";
const SHA256_RE = /^[a-f0-9]{64}$/;
const DISK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GB = 1e9;

function isSha256(value) {
  return typeof value === "string" && SHA256_RE.test(value);
}

/** The manifest, or null when it cannot be read. `deps.manifest` is injected by tests. */
function read(deps = {}) {
  if (deps.manifest !== undefined) return deps.manifest;
  const loaded = require("./resource-paths.cjs").readConfigJson(MANIFEST_FILE, null);
  const value = loaded && loaded.value;
  return value && value.schemaVersion === 1 && Array.isArray(value.variants) ? value : null;
}

function variantOf(manifest, id) {
  return (manifest?.variants || []).find((v) => v.id === id) || null;
}

/** A file is installable only with a revision, a plain disk name and a full SHA-256. */
function pinProblem(file) {
  if (!file || typeof file !== "object") return "no entry";
  if (!isSha256(file.sha256)) return "no full sha256";
  if (!Number.isSafeInteger(file.bytes) || file.bytes <= 0) return "no byte size";
  if (!file.upstream?.repo || !file.upstream?.revision || !file.upstream?.file)
    return "no upstream revision";
  if (!DISK_NAME_RE.test(String(file.disk || ""))) return "unsafe disk name";
  return "";
}

/** Resident memory in GB: the weights and projector, the KV cache at the served context, and the runtime buffers. */
function needGb(variant) {
  const weights = (variant.files || []).reduce((sum, f) => sum + (f.bytes || 0), 0) / GB;
  return weights + (variant.kvGbAt8k || 0) + (variant.overheadGb || 0);
}

/** The recall embedders (the Q8_0 one and the lite one) are never a chat brain: they carry the `embed` cap. */
function isEmbedder(variant) {
  return (
    (Array.isArray(variant?.caps) && variant.caps.includes("embed")) ||
    String(variant?.role || "").startsWith("embedder")
  );
}

/** The memory Core may use: installed RAM minus Windows and the voice stack plus the app (`memory` of the manifest). */
function budgetOf(manifest, ramGb) {
  const mem = manifest.memory || {};
  const windowsGb = Number.isFinite(mem.windowsGb) ? mem.windowsGb : 3.5;
  const reserveGb = Number.isFinite(mem.appReserveGb) ? mem.appReserveGb : 3.5;
  return Math.max(0, ramGb - windowsGb - reserveGb);
}

/**
 * Which model fits this PC, by INSTALLED (total) memory: Windows itself (`memory.windowsGb`) and the voice stack plus
 * the app (`memory.appReserveGb`) are counted before Core gets anything, and the KV cache for the served context is
 * part of each variant's need. `freeGb` (the RAM free now, null when unknown) never decides the pick: when it is known
 * and below the pick's need the answer carries `warn` (a run-time note: close other apps), nothing else. The default
 * order is the default variant, then the lite one; `opts.prefer` puts one variant first (the challenger A/B). When
 * nothing fits, the answer is the existing small chat tier from the manifest (by installed RAM), never an install that
 * would starve the PC.
 */
function pickVariant(ramGb, freeGb, opts = {}) {
  const manifest = read(opts);
  if (!manifest) return { ok: false, reason: "the FRIDAY Core manifest could not be read" };
  if (!Number.isFinite(ramGb) || ramGb <= 0)
    return { ok: false, reason: "the installed memory is unknown" };
  const budgetGb = budgetOf(manifest, ramGb);
  const freeKnown = Number.isFinite(freeGb) && freeGb >= 0;

  const brains = manifest.variants.filter((v) => !isEmbedder(v));
  const defaultFirst = ["default", "lite"].flatMap((role) => brains.filter((v) => v.role === role));
  const ranked = opts.prefer
    ? [
        ...brains.filter((v) => v.id === opts.prefer),
        ...defaultFirst.filter((v) => v.id !== opts.prefer),
      ]
    : defaultFirst;
  for (const v of ranked) {
    const need = needGb(v);
    if (need <= budgetGb + 1e-9) {
      return {
        ok: true,
        variant: v.id,
        fridayName: v.fridayName,
        needGb: Math.round(need * 100) / 100,
        budgetGb: Math.round(budgetGb * 100) / 100,
        reason: `${v.fridayName} needs about ${need.toFixed(1)} GB and this PC's ${ramGb} GB leave ${budgetGb.toFixed(1)} GB after Windows and the voice stack`,
        ...(freeKnown && freeGb < need
          ? {
              warn: `only ${freeGb.toFixed(1)} GB of RAM is free right now: close other apps before FRIDAY Core loads (the pick does not change)`,
            }
          : {}),
      };
    }
  }
  const tiers = [...(manifest.fallbackTiers || [])].sort((a, b) => b.minRamGb - a.minRamGb);
  const tier = tiers.find((t) => ramGb >= t.minRamGb) || tiers[tiers.length - 1] || null;
  return {
    ok: true,
    variant: null,
    fallback: tier ? { tier: tier.tier, tag: tier.tag } : null,
    budgetGb: Math.round(budgetGb * 100) / 100,
    reason: `this PC's ${ramGb} GB of RAM leave ${budgetGb.toFixed(1)} GB after Windows and the voice stack, too little for a FRIDAY Core model, so the small chat tier stays`,
  };
}

/**
 * The fast and the best brain of this PC, by INSTALLED (total) memory only: `{ ok, fast, best, fastName, bestName,
 * fallback, reason }`. `fast` is what `pickVariant` picks (the small chat tier in `fallback` when no Core model fits,
 * then `fast` is null); `best` is the largest `best`-role variant whose resident need fits the same budget and is above
 * the fast one's, or null. One model is loaded at a time, so each need is held to the budget on its own. A variant is
 * never on both sides. `opts.prefer` (the challenger A/B) and `opts.manifest` are passed to `pickVariant`. Free memory is
 * not an input. Never throws.
 */
function pickPair(ramGb, opts = {}) {
  const fastPick = pickVariant(ramGb, null, opts);
  if (!fastPick.ok) return { ok: false, fast: null, best: null, reason: fastPick.reason };
  const manifest = read(opts);
  const budgetGb = budgetOf(manifest, ramGb);
  const fastVariant = fastPick.variant ? variantOf(manifest, fastPick.variant) : null;
  const best =
    fastVariant &&
    manifest.variants
      .filter(
        (v) =>
          !isEmbedder(v) &&
          v.role === "best" &&
          v.id !== fastVariant.id &&
          needGb(v) <= budgetGb + 1e-9 &&
          needGb(v) > needGb(fastVariant),
      )
      .sort((a, b) => needGb(b) - needGb(a))[0];
  const reason = best
    ? `${fastVariant.fridayName} is the fast brain and ${best.fridayName} the best one: this PC's ${ramGb} GB leave ${budgetGb.toFixed(1)} GB after Windows and the voice stack, one model loads at a time`
    : fastVariant
      ? `${fastVariant.fridayName} is the fast brain; no larger FRIDAY Core model fits this PC's ${ramGb} GB (${budgetGb.toFixed(1)} GB after Windows and the voice stack)`
      : fastPick.reason;
  return {
    ok: true,
    fast: fastVariant ? fastVariant.id : null,
    best: best ? best.id : null,
    fastName: fastVariant ? fastVariant.fridayName : "",
    bestName: best ? best.fridayName : "",
    ...(fastVariant ? {} : { fallback: fastPick.fallback || null }),
    budgetGb: Math.round(budgetGb * 100) / 100,
    reason,
  };
}

/**
 * The recall (memory embedder) variant for this PC, by INSTALLED RAM from the manifest's `recallTiers`
 * (`[{ minRamGb, variant, quant }]`, largest first): bge-m3 Q8_0 from 16 GB (15 GB reported), Q4_K_M below. A tier
 * whose variant is not in the manifest is passed over, so an older manifest keeps today's single `recall` variant.
 * `{ ok, variant, quant, fridayName, reason }`; never throws.
 */
function pickRecall(ramGb, opts = {}) {
  const manifest = read(opts);
  if (!manifest) return { ok: false, reason: "the FRIDAY Core manifest could not be read" };
  const embedders = manifest.variants.filter(isEmbedder);
  const tiers = [...(Array.isArray(manifest.recallTiers) ? manifest.recallTiers : [])]
    .filter((t) => t && Number.isFinite(t.minRamGb) && embedders.some((v) => v.id === t.variant))
    .sort((a, b) => b.minRamGb - a.minRamGb);
  const ram = Number.isFinite(ramGb) && ramGb > 0 ? ramGb : 0;
  const tier = tiers.find((t) => ram >= t.minRamGb) || tiers[tiers.length - 1] || null;
  const variant = tier ? variantOf(manifest, tier.variant) : embedders[0] || null;
  if (!variant) return { ok: false, reason: "the manifest names no recall embedder" };
  return {
    ok: true,
    variant: variant.id,
    quant: tier?.quant || null,
    fridayName: variant.fridayName,
    reason: ram
      ? `${variant.fridayName}${tier?.quant ? ` (${tier.quant})` : ""} for a PC with ${ram} GB of RAM`
      : `${variant.fridayName}: the installed memory is unknown, so the smallest recall tier is used`,
  };
}

/** `<root>/models/friday-core/<disk>`, refusing a name that could leave the folder. */
function diskPath(root, disk, deps = {}) {
  if (!root) throw new Error("FRIDAY root is not set");
  if (!DISK_NAME_RE.test(String(disk || ""))) throw new Error(`unsafe disk name: ${disk}`);
  const dir = path.join(root, ...String(read(deps)?.diskDir || "models/friday-core").split("/"));
  return path.join(dir, disk);
}

function partName(file, index, count) {
  return count <= 1 ? file : `${file}.part${String(index + 1).padStart(3, "0")}`;
}

/** The FRIDAY Models release asset that holds this exact file (matched by SHA-256), or null. */
function releaseAssetFor(file, pack) {
  if (!pack || !Array.isArray(pack.assets) || !pack.revision) return null;
  return pack.assets.find((a) => a && a.sha256 === file.sha256 && a.file) || null;
}

/**
 * The release tag that carries one Core variant: the tag of the `packs[]` entry (brain-weights, recall-weights) that
 * lists the variant in its `core`, or the old `<tagPrefix><revision>` tag when the pack names no such entry.
 */
function packTagFor(mirror, pack, variantId) {
  const entry = (Array.isArray(pack.packs) ? pack.packs : []).find(
    (item) => item && Array.isArray(item.core) && item.core.includes(variantId) && item.tag,
  );
  return entry ? entry.tag : `${mirror.tagPrefix}${pack.revision}`;
}

/**
 * The local-bundle road to one file, or null: a build on this PC (`deps.localBundles`, from `local-sources.cjs`) that
 * holds the file under `models/friday-core` with the pinned size and SHA-256, or the parts of its release asset in a
 * local pack of the right tag. `local.parts` are the files to read, in order; there is no URL.
 */
function localCoreRoad(manifest, file, pack, variantId, deps) {
  if (!Array.isArray(deps.localBundles) || !deps.localBundles.length) return null;
  const asset = releaseAssetFor(file, pack);
  const mirror = (manifest.mirrors || []).find((m) => m.kind === "release");
  const found = require("./local-sources.cjs").planLocalCoreFile({
    bundles: deps.localBundles,
    installRoot: deps.installRoot,
    file,
    ...(asset && mirror ? { asset, tag: packTagFor(mirror, pack, variantId) } : {}),
    ...(deps.localFs ? { fs: deps.localFs } : {}),
  });
  return found
    ? {
        id: "local-bundle",
        kind: "local-bundle",
        parts: found.parts.length,
        urls: [],
        local: { origin: found.origin, dir: found.dir, via: found.via, parts: found.parts },
      }
    : null;
}

/**
 * Every road to one file, in manifest order, with a local build first when one holds the file (`deps.localBundles`).
 * A release road exists only when the pack really holds the file.
 */
function sourcesFor(manifest, file, pack, variantId = "", deps = {}) {
  const out = [];
  const local = localCoreRoad(manifest, file, pack, variantId, deps);
  if (local) out.push(local);
  for (const mirror of manifest.mirrors || []) {
    if (mirror.kind === "release") {
      const asset = releaseAssetFor(file, pack);
      if (!asset) continue;
      const parts = Number.isInteger(asset.parts) && asset.parts > 0 ? asset.parts : 1;
      const base = `https://github.com/${mirror.repository}/releases/download/${packTagFor(mirror, pack, variantId)}/`;
      out.push({
        id: mirror.id,
        parts,
        urls: Array.from({ length: parts }, (_, i) => base + partName(asset.file, i, parts)),
      });
    } else if (mirror.kind === "upstream") {
      const u = file.upstream;
      const segments = String(u.file).split("/").map(encodeURIComponent).join("/");
      out.push({
        id: mirror.id,
        parts: 1,
        urls: [`https://huggingface.co/${u.repo}/resolve/${u.revision}/${segments}`],
      });
    } else if (mirror.kind === "modelscope") {
      // The same file on ModelScope, only for a repository the manifest lists as compared there (`repos`): the road is
      // a plain url, and the pinned size and SHA-256 decide whether the bytes are kept.
      const u = file.upstream;
      if (!Array.isArray(mirror.repos) || !mirror.repos.includes(u.repo)) continue;
      const segments = String(u.file).split("/").map(encodeURIComponent).join("/");
      out.push({
        id: mirror.id,
        parts: 1,
        urls: [
          `https://modelscope.cn/api/v1/models/${u.repo}/repo?Revision=master&FilePath=${segments}`,
        ],
      });
    }
  }
  return out;
}

/**
 * What to fetch for one variant. Returns `{ ok, variant, assets, skipped }`. Each asset carries its destination, size,
 * SHA-256, licence id and ordered sources, and `present` says whether a file of the right size is already on disk (the
 * hash is checked by `verifySha` before it is trusted). An unpinned entry lands in `skipped` with the reason.
 * `deps.pack` is the parsed `config/friday-models.json`; `deps.stat` is injected by tests.
 */
function planAssets(root, variantId, deps = {}) {
  const manifest = read(deps);
  const variant = variantOf(manifest, variantId);
  if (!variant) return { ok: false, reason: `unknown FRIDAY Core variant: ${variantId}` };
  const stat = deps.stat || ((p) => fs.statSync(p, { throwIfNoEntry: false }));
  const pack = deps.pack === undefined ? readPack() : deps.pack;
  const assets = [];
  const skipped = [];
  for (const file of variant.files || []) {
    const problem = pinProblem(file);
    if (problem) {
      skipped.push({ disk: file?.disk || "", reason: problem });
      continue;
    }
    const dest = diskPath(root, file.disk, deps);
    const found = stat(dest);
    assets.push({
      variant: variant.id,
      kind: file.kind,
      disk: file.disk,
      dest,
      bytes: file.bytes,
      sha256: file.sha256,
      licence: variant.licence?.id || "",
      sources: sourcesFor(manifest, file, pack, variant.id, deps),
      present: !!found && found.size === file.bytes,
    });
  }
  return { ok: true, variant: variant.id, fridayName: variant.fridayName, assets, skipped };
}

function readPack() {
  try {
    const loaded = require("./resource-paths.cjs").readConfigJson("friday-models.json", null);
    return loaded && loaded.value && Array.isArray(loaded.value.assets) ? loaded.value : null;
  } catch {
    return null;
  }
}

/** Check a file against its pinned size and SHA-256. A wrong or missing pin refuses the file. */
function verifySha(file, sha256, opts = {}) {
  if (!isSha256(sha256))
    return Promise.resolve({ ok: false, reason: "no full sha256 to check against" });
  return new Promise((resolve) => {
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      resolve({ ok: false, reason: "the file is not on disk" });
      return;
    }
    if (Number.isInteger(opts.bytes) && size !== opts.bytes) {
      resolve({ ok: false, reason: `wrong size: ${size} bytes, expected ${opts.bytes}` });
      return;
    }
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", () => resolve({ ok: false, reason: "the file could not be read" }));
    stream.on("end", () => {
      const actual = hash.digest("hex");
      resolve(
        actual === sha256
          ? { ok: true, sha256: actual }
          : { ok: false, reason: "the sha256 does not match the pin", actual },
      );
    });
  });
}

module.exports = {
  MANIFEST_FILE,
  isSha256,
  read,
  variantOf,
  pinProblem,
  needGb,
  isEmbedder,
  pickVariant,
  pickPair,
  pickRecall,
  diskPath,
  partName,
  sourcesFor,
  planAssets,
  verifySha,
};
