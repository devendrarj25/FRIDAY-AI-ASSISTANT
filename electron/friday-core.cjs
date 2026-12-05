/**
 * FRIDAY Core: the local brain model and its weights, read from `config/friday-core.json`.
 *
 * This file is pure data handling: it reads the manifest, chooses the variant that fits this PC, plans which files to
 * fetch and from where, and checks a file against its pinned size and SHA-256. It starts no process and downloads
 * nothing; the Install Manager catalog calls it, and the downloader (`download-safety.cjs`) does the transfer.
 *
 * The manifest holds the CHOICE (repository, file, disk name, a planning `sizeHint`); the commit, the exact size and the
 * SHA-256 of a file are read at run time (`electron/pin-resolver.cjs`, the Hugging Face model API) and shown on the same
 * fields (`upstream.revision`, `bytes`, `sha256`), null while a file is not resolved (`resolveVariant` resolves a
 * variant; `refreshResolved` drops the memo). A file is only downloaded when it is resolved to a full 64-hex SHA-256
 * and a commit: an unresolved or unpinned entry is never guessed. Sources come in the manifest's `mirrors` order, after a local build on this PC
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
const COMMIT_RE = /^[0-9A-Za-z._-]{1,80}$/;

/* ------------------------------------------------------------------ the resolver overlay
 * One stored answer per file (`<root>/cache/resolved.json`, id `hf:<repo>:<file>`; an Ollama model `ollama:<tag>`),
 * read with no network and memoised for OVERLAY_MS. `refreshResolved()` forgets the memo at once.
 */
const OVERLAY_MS = 2000;
let overlayMemo = new Map();
let overlayAt = 0;
let resolverModule;

function resolver() {
  if (resolverModule === undefined) {
    try {
      resolverModule = require("./pin-resolver.cjs");
    } catch {
      resolverModule = null;
    }
  }
  return resolverModule;
}

/** Forget the stored answers read so far: the next read looks at the file again. */
function refreshResolved() {
  overlayMemo = new Map();
  overlayAt = 0;
}

const hfId = (repo, file) => `hf:${repo}:${file}`;
const ollamaId = (tag) => `ollama:${tag}`;

function overlayRecord(id) {
  const now = Date.now();
  if (now - overlayAt > OVERLAY_MS) {
    overlayMemo = new Map();
    overlayAt = now;
  }
  if (!overlayMemo.has(id)) {
    let rec = null;
    try {
      rec = resolver()?.readResolved(id) || null;
    } catch {
      rec = null;
    }
    overlayMemo.set(id, rec);
  }
  return overlayMemo.get(id);
}

/** The resolver spec of one Hugging Face file: the commit `main` points at, the file's LFS digest and exact size. */
function hfSpec(repo, file) {
  return {
    id: hfId(repo, file),
    sources: [{ kind: "hf-file", repo, file, branch: "main" }],
    compare: "commit",
  };
}

/** The resolver spec of an Ollama tag (`qwen3.5:2b-q4_K_M`): the digest of the registry manifest. */
function ollamaSpec(tag) {
  const at = String(tag).lastIndexOf(":");
  const name = at > 0 ? String(tag).slice(0, at) : String(tag);
  const version = at > 0 ? String(tag).slice(at + 1) : "latest";
  return {
    id: ollamaId(tag),
    sources: [{ kind: "ollama-model", name, tag: version }],
    compare: "commit",
  };
}

const live = (target, key, read) => {
  let assigned;
  let isAssigned = false;
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get: () => (isAssigned ? assigned : read()),
    set: (value) => {
      assigned = value;
      isAssigned = true;
    },
  });
};

const hexOrNull = (v) => (isSha256(String(v || "")) ? String(v) : null);
const sizeOrNull = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
const commitOrNull = (rec) => {
  const c = String(rec?.version || rec?.tag || "");
  return COMMIT_RE.test(c) ? c : null;
};

/**
 * Show a file row's resolved facts: `sha256` and `bytes` (null while unresolved), and, when `commitOn` is given, the
 * commit on that object. The stored answer of `idOf()` is read lazily, so a resolve made later shows at once.
 */
function liveFile(row, id, commitOn = null) {
  const rec = () => overlayRecord(id);
  live(row, "sha256", () => hexOrNull(rec()?.sha256));
  live(row, "bytes", () => sizeOrNull(rec()?.size));
  if (commitOn) live(commitOn, commitOn === row ? "commit" : "revision", () => commitOrNull(rec()));
  return row;
}

/** The size to PLAN with: the resolved size when there is one, else the `sizeHint` of the choice (never for integrity). */
function sizeOf(file) {
  return sizeOrNull(file?.bytes) ?? sizeOrNull(file?.sizeHint) ?? 0;
}

const WIRED = Symbol("friday-core-wired");

/** Give every file of a manifest read from the config its resolved `sha256`, `bytes` and `upstream.revision`. */
function wireManifest(manifest) {
  if (!manifest || manifest[WIRED]) return manifest;
  Object.defineProperty(manifest, WIRED, { value: true });
  for (const variant of manifest.variants || []) {
    // A FRIDAY Brain variant has no typed file list: its files are built from config/brain and the own pack row.
    if (variant?.brain) {
      live(variant, "files", () => brainFiles(manifest, variant, {}));
      continue;
    }
    for (const file of variant.files || []) {
      if (!file?.upstream?.repo || !file.upstream.file) continue;
      liveFile(file, hfId(file.upstream.repo, file.upstream.file), file.upstream);
    }
  }
  for (const row of manifest.candidates?.rows || [])
    for (const file of row.files || []) {
      if (!row.repo || !file?.name) continue;
      liveFile(file, hfId(row.repo, file.name));
    }
  for (const row of manifest.candidates?.rows || []) {
    if (!row.repo || !Array.isArray(row.files)) continue;
    live(row, "revision", () => {
      const commits = new Set(
        row.files.map((f) => commitOrNull(overlayRecord(hfId(row.repo, f.name)))),
      );
      return commits.size === 1 && [...commits][0] ? [...commits][0] : null;
    });
  }
  for (const asset of manifest.runtime?.assets || []) {
    live(asset, "bytes", () => sizeOrNull(overlayRecord(`llamacpp:${asset.id}`)?.size));
  }
  return manifest;
}

function isSha256(value) {
  return typeof value === "string" && SHA256_RE.test(value);
}

/** The manifest, or null when it cannot be read. `deps.manifest` is injected by tests. */
function read(deps = {}) {
  if (deps.manifest !== undefined) return deps.manifest;
  const loaded = require("./resource-paths.cjs").readConfigJson(MANIFEST_FILE, null);
  const value = loaded && loaded.value;
  return value && value.schemaVersion === 1 && Array.isArray(value.variants)
    ? wireManifest(value)
    : null;
}

function variantOf(manifest, id) {
  return (manifest?.variants || []).find((v) => v.id === id) || null;
}

/**
 * A file is installable only with a resolved commit, a plain disk name and a full SHA-256. With `unresolvedOk` a file
 * that names its repository, file and a `sizeHint` and is simply not resolved yet passes (a plan can list it; the
 * download resolves it first).
 */
function pinProblem(file, { unresolvedOk = false } = {}) {
  if (!file || typeof file !== "object") return "no entry";
  if (file.road === "release") {
    // A FRIDAY release file is pinned by the own pack row (sha256 and bytes), and has no upstream commit.
    if (!isSha256(file.sha256)) return "no full sha256";
    if (!Number.isSafeInteger(file.bytes) || file.bytes <= 0) return "no byte size";
    return DISK_NAME_RE.test(String(file.disk || "")) ? "" : "unsafe disk name";
  }
  const unresolved =
    unresolvedOk && !file.sha256 && !file.bytes && !file.upstream?.revision && sizeOf(file) > 0;
  if (!unresolved) {
    if (!isSha256(file.sha256)) return "no full sha256";
    if (!Number.isSafeInteger(file.bytes) || file.bytes <= 0) return "no byte size";
  }
  if (!file.upstream?.repo || (!unresolved && !file.upstream?.revision) || !file.upstream?.file)
    return "no upstream revision";
  if (!DISK_NAME_RE.test(String(file.disk || ""))) return "unsafe disk name";
  return "";
}

/** Resident memory in GB: the weights and projector, the KV cache at the served context, and the runtime buffers. */
function needGb(variant) {
  const weights = (variant.files || []).reduce((sum, f) => sum + sizeOf(f), 0) / GB;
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
  const brainOk = brainOn(manifest, opts);
  const chosen = opts.prefer ? variantOf(manifest, opts.prefer) : null;
  const brainPick = (v, pick) => ({
    ok: true,
    variant: v.id,
    fridayName: v.fridayName,
    needGb: Math.round(needGb(v) * 100) / 100,
    budgetGb: Math.round(budgetGb * 100) / 100,
    reason: pick.reason,
    brain: { tier: pick.tier, ctx: pick.ctx, cpuOnly: true, weights: pick.weights },
  });
  // The owner's A/B choice of a brain tier: honoured when this PC's RAM carries that tier.
  if (brainOk && chosen?.brain) {
    const pick = pickBrain(ramGb, opts);
    if (pick.fits?.includes(chosen.id))
      return brainPick(chosen, { ...pick, tier: chosen.brain.tier });
  }
  for (const v of ranked) {
    if (v.brain) continue;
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
  // Nothing of FRIDAY Core fits: the own small brain runs on the CPU in far less memory (only when it is switched on).
  if (brainOk) {
    const pick = pickBrain(ramGb, opts);
    const own = pick.variant ? variantOf(manifest, pick.variant) : null;
    if (own) return brainPick(own, pick);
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
function diskPath(root, disk, deps = {}, sub = "") {
  if (!root) throw new Error("FRIDAY root is not set");
  if (!DISK_NAME_RE.test(String(disk || ""))) throw new Error(`unsafe disk name: ${disk}`);
  if (sub && !DISK_NAME_RE.test(String(sub))) throw new Error(`unsafe folder name: ${sub}`);
  const dir = path.join(root, ...String(read(deps)?.diskDir || "models/friday-core").split("/"));
  return sub ? path.join(dir, sub, disk) : path.join(dir, disk);
}

function partName(file, index, count) {
  return count <= 1 ? file : `${file}.part${String(index + 1).padStart(3, "0")}`;
}

/** The FRIDAY Models release asset that holds this exact file (matched by SHA-256), or null. */
function releaseAssetFor(file, pack) {
  if (!pack || !Array.isArray(pack.assets) || !pack.revision || !isSha256(file.sha256)) return null;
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
  if (file?.road === "release") return brainReleaseSources(manifest, file);
  const out = [];
  const local = localCoreRoad(manifest, file, pack, variantId, deps);
  if (local) out.push(local);
  for (const mirror of manifest.mirrors || []) {
    if (mirror.kind === "release") {
      // An assembled Brain file is the upstream GGUF itself: no FRIDAY release holds it.
      if (file.road === "assemble") continue;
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
      // No commit yet (the file is not resolved): there is no address to give.
      if (!u.revision) continue;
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
  for (const file of filesOf(manifest, variant, deps)) {
    const problem = pinProblem(file, { unresolvedOk: true });
    if (problem) {
      skipped.push({ disk: file?.disk || "", reason: problem });
      continue;
    }
    const dest = diskPath(root, file.disk, deps, file.sub || "");
    const found = stat(dest);
    assets.push({
      variant: variant.id,
      kind: file.kind,
      disk: file.disk,
      dest,
      bytes: file.bytes ?? null,
      sizeHint: sizeOf(file),
      sha256: file.sha256 ?? null,
      resolved:
        isSha256(file.sha256) && (file.road === "release" || Boolean(file.upstream.revision)),
      ...(file.road ? { road: file.road } : {}),
      licence: variant.licence?.id || "",
      sources: sourcesFor(manifest, file, pack, variant.id, deps),
      present: !!found && Number.isSafeInteger(file.bytes) && found.size === file.bytes,
    });
  }
  return {
    ok: true,
    variant: variant.id,
    fridayName: variant.fridayName,
    assets,
    skipped,
    ...(variant.brain ? { brain: brainFacts(manifest, variant, deps) } : {}),
  };
}

/**
 * Resolve every file of one variant (or of a candidate row, `{ files: [{ repo, file }] }` through `opts.files`) from the
 * official source: the commit `main` points at, each file's LFS digest and exact size. The answers land in the
 * resolver's store, so `read()` shows them at once. The engine-compat guard: a file the newest commit does not list, or
 * one with no size, is a reason and nothing is touched (`state: "kept"` when `opts.installed` says a copy is there).
 * `{ ok, state: "resolved"|"kept"|"unresolved", records: { <disk>: Resolved }, notice, reason }`; never throws.
 * `opts`: `resolver` (default pin-resolver), `root`, `fetchImpl`, `offline`, `now`, `installed` (a copy is on disk).
 */
async function resolveVariant(variantId, opts = {}) {
  const manifest = read(opts);
  const variant = variantOf(manifest, variantId);
  if (!variant)
    return { ok: false, state: "unresolved", records: {}, reason: `unknown variant: ${variantId}` };
  const engine = opts.resolver || resolver();
  const records = {};
  let why = "";
  for (const file of filesOf(manifest, variant, opts)) {
    if (!file?.upstream?.repo || !file.upstream.file) continue;
    let rec = null;
    try {
      rec = await engine.resolve(hfSpec(file.upstream.repo, file.upstream.file), {
        ...(opts.root !== undefined ? { root: opts.root } : {}),
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
        ...(opts.offline !== undefined ? { offline: opts.offline } : {}),
        ...(opts.now ? { now: opts.now } : {}),
        ...(opts.runId !== undefined ? { runId: opts.runId } : {}),
      });
    } catch (err) {
      rec = { ok: false, reason: String((err && err.message) || err) };
    }
    if (!rec?.ok || !isSha256(rec.sha256) || !(Number(rec.size) > 0)) {
      why = /has no file|no such file|lists no file/i.test(String(rec?.reason || ""))
        ? `the newest commit lacks ${file.upstream.file}`
        : `${file.upstream.file} could not be resolved (${String(rec?.reason || "no digest").slice(0, 80)})`;
      break;
    }
    records[file.disk] = rec;
  }
  refreshResolved();
  if (why) {
    const kept = opts.installed === true;
    return {
      ok: false,
      state: kept ? "kept" : "unresolved",
      records: {},
      reason: why,
      notice: kept
        ? `${variant.fridayName || variantId}: ${why}; the copy on this PC is kept`
        : null,
    };
  }
  return { ok: true, state: "resolved", records, reason: "", notice: null };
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

/* ------------------------------------------------------------------ FRIDAY Brain (the own small brain, CPU only)
 * The variants with a `brain` key (`friday-brain`, `friday-brain-4b`, `friday-brain-lite`, role `own`) are tiers of one
 * brain. `config/brain/brain.json` says which base and which RAM each tier needs, `ownPacks` of
 * `config/friday-models.json` is the release pack (names, sizes and SHA-256 once the owner has built and pinned it),
 * and `brain` of this manifest holds only the rules that belong to neither (the folder, the RAM slack, the context by RAM,
 * the honest labels). Nothing is typed twice. A tier is picked by INSTALLED (total) RAM, never by free memory.
 */

/** A brain file path inside the app (`config/brain/...`), through the packaged resources, or null. */
function brainResourceFile(name) {
  try {
    return require("./resource-paths.cjs").resolveResourceFile(`config/brain/${name}`);
  } catch {
    return null;
  }
}

/** `config/brain/brain.json` (or `deps.brainSource` in tests), null when it cannot be read. */
function brainSourceOf(deps = {}) {
  if (deps.brainSource !== undefined) return deps.brainSource;
  try {
    const file = brainResourceFile("brain.json");
    const value = file ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    return value && value.schemaVersion === 1 ? value : null;
  } catch {
    return null;
  }
}

/** `config/friday-models.json` (or `deps.models`), null when it cannot be read. */
function modelsOf(deps = {}) {
  if (deps.models !== undefined) return deps.models;
  try {
    return require("./resource-paths.cjs").readConfigJson("friday-models.json", null).value;
  } catch {
    return null;
  }
}

const isPlainName = (v) => DISK_NAME_RE.test(String(v || ""));

/** The own pack row and the derived model row of one brain variant, or null. */
function ownRowOf(manifest, variant, deps = {}) {
  const wanted = manifest?.brain?.pack;
  const pack = (Array.isArray(modelsOf(deps)?.ownPacks) ? modelsOf(deps).ownPacks : []).find(
    (row) => row && row.id === wanted,
  );
  const derived = (Array.isArray(pack?.derived) ? pack.derived : []).find(
    (row) => row && row.fridayId === variant.fridayId,
  );
  return pack && derived ? { pack, derived } : null;
}

/** True when every file of the derived row is pinned: a full SHA-256 and a size. Only then is the release road offered. */
function releasePinned(rows) {
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.every(
      (f) =>
        isSha256(f?.sha256) && Number.isSafeInteger(f?.bytes) && f.bytes > 0 && isPlainName(f.path),
    )
  );
}

/** The road a brain variant is served by: `release` when the pack is built and pinned, else `assemble` on this PC. */
function brainRoadOf(manifest, variant, deps = {}) {
  if ((deps.brainRoad ?? manifest?.brainRoad) === "assemble") return "assemble";
  const own = ownRowOf(manifest, variant, deps);
  return own && releasePinned(own.derived.files) ? "release" : "assemble";
}

/** The files of one variant: the typed list, or for a brain variant the files of its road. Pure. */
function filesOf(manifest, variant, deps = {}) {
  return variant?.brain ? brainFiles(manifest, variant, deps) : variant?.files || [];
}

/**
 * The files of a brain variant. Release road: the pinned files of the own pack row (the GGUF and the package files,
 * the package ones under `friday-brain/`). Assemble road: the one upstream GGUF of the same base, resolved at run time
 * like every Core file; the package files are then written on this PC (`assembleBrainPackage`).
 */
function brainFiles(manifest, variant, deps = {}) {
  const own = ownRowOf(manifest, variant, deps);
  const road = brainRoadOf(manifest, variant, deps);
  const sub = String(manifest?.brain?.sub || "friday-brain");
  if (road === "release" && own) {
    return own.derived.files.map((f, i) => ({
      kind: i === 0 ? "model" : "package",
      disk: f.path,
      ...(i === 0 ? {} : { sub }),
      road: "release",
      tag: own.pack.tag,
      sha256: f.sha256,
      bytes: f.bytes,
      sizeHint: f.sizeHint || f.bytes,
    }));
  }
  const up = variant.upstream || {};
  const file = {
    kind: "model",
    disk: own ? own.derived.files[0].path : variant.brain.disk,
    road: "assemble",
    upstream: { repo: up.repo, file: up.file },
    sizeHint: own ? own.derived.files[0].sizeHint : variant.brain.sizeHint,
  };
  if (up.repo && up.file) liveFile(file, hfId(up.repo, up.file), file.upstream);
  return [file];
}

/** The release road of one pinned brain file: `<tag>/<file>` (with `.partNNN` over `partBytes`) on the FRIDAY release mirror. */
function brainReleaseSources(manifest, file) {
  const mirror = (manifest.mirrors || []).find((m) => m.kind === "release");
  if (!mirror || !file.tag) return [];
  const cut = Number.isInteger(mirror.partBytes) && mirror.partBytes > 0 ? mirror.partBytes : 1.9e9;
  const parts = Math.max(1, Math.ceil(file.bytes / cut));
  const base = `https://github.com/${mirror.repository}/releases/download/${file.tag}/`;
  return [
    {
      id: mirror.id,
      parts,
      urls: Array.from({ length: parts }, (_, i) => base + partName(file.disk, i, parts)),
    },
  ];
}

/** The tiers this manifest offers, largest minimum first: `[{ id, tier, slot, minRamGb, variant }]`. Empty without brain.json. */
function brainTiers(manifest, deps = {}) {
  const src = brainSourceOf(deps);
  if (!manifest?.brain || !src) return [];
  const rows = [];
  for (const variant of manifest.variants || []) {
    if (!variant?.brain) continue;
    const { slot, tier } = variant.brain;
    let minRamGb = null;
    if (slot === "base" && src.base?.tier === tier) minRamGb = src.minRamGb;
    else if (slot === "bigger" && src.biggerTier?.tier === tier) minRamGb = src.biggerTier.minRamGb;
    else if (slot === "emergency") minRamGb = variant.brain.minRamGb;
    if (!Number.isFinite(minRamGb) || minRamGb <= 0) continue;
    rows.push({ id: variant.id, tier, slot, minRamGb, variant });
  }
  return rows.sort((a, b) => b.minRamGb - a.minRamGb);
}

/** The context window of a CPU-only brain by INSTALLED RAM: the table of the manifest (the one of kernel/router.py). */
function brainCtx(manifest, ramGb) {
  const table = Array.isArray(manifest?.brain?.ctxByRamGb) ? manifest.brain.ctxByRamGb : [];
  for (const [ceiling, cap] of table) if (ramGb < ceiling) return cap;
  return Number(manifest?.serve?.ctx) > 0 ? Number(manifest.serve.ctx) : 8192;
}

/** The weights label shown for a brain variant (`assembled` or `release`), from the manifest. */
function brainLabel(manifest, road) {
  const labels = manifest?.brain?.labels || {};
  return String(road === "release" ? labels.release : labels.assembled) || "";
}

/** What a plan says about the brain it holds: the road, the honest label and the tier. */
function brainFacts(manifest, variant, deps = {}) {
  const road = brainRoadOf(manifest, variant, deps);
  return { tier: variant.brain.tier, road, weights: brainLabel(manifest, road), cpuOnly: true };
}

/**
 * Which brain tier this PC gets, by INSTALLED (total) RAM only: the largest tier whose `minRamGb` (brain.json, less the
 * manifest's `ramSlackGb` for the memory Windows hides) the PC meets. `{ ok, variant, tier, fridayName, fits, ctx,
 * cpuOnly, weights, reason }`; `variant` null (and `ok` true) when even the emergency tier does not fit. Never throws.
 */
function pickBrain(ramGb, opts = {}) {
  const manifest = read(opts);
  if (!manifest) return { ok: false, reason: "the FRIDAY Core manifest could not be read" };
  if (!Number.isFinite(ramGb) || ramGb <= 0)
    return { ok: false, reason: "the installed memory is unknown" };
  const slack = Number.isFinite(manifest.brain?.ramSlackGb) ? manifest.brain.ramSlackGb : 0;
  const fits = brainTiers(manifest, opts).filter((t) => ramGb + slack >= t.minRamGb);
  const top = fits[0] || null;
  if (!top)
    return {
      ok: true,
      variant: null,
      fits: [],
      reason: `this PC's ${ramGb} GB of RAM are below the smallest FRIDAY Brain tier`,
    };
  const road = brainRoadOf(manifest, top.variant, opts);
  return {
    ok: true,
    variant: top.id,
    tier: top.tier,
    fridayName: top.variant.fridayName,
    fits: fits.map((t) => t.id),
    ctx: brainCtx(manifest, ramGb),
    cpuOnly: true,
    weights: brainLabel(manifest, road),
    reason: `${top.variant.fridayName} (${top.tier}, ${brainLabel(manifest, road)}) for this PC's ${ramGb} GB of RAM: it runs on the CPU and needs ${top.minRamGb} GB`,
  };
}

/** True when this call may answer with a brain tier: `opts.brain === true`, or a manifest marked by `withBrain`. */
function brainOn(manifest, opts = {}) {
  return opts.brain === false ? false : opts.brain === true || manifest?.brainOn === true;
}

/**
 * The same manifest with the brain tiers switched on (and, with `road`, one road forced): a view that shares every
 * variant with the original and changes nothing in it. The Install Manager job hands it to the Core fetch job; the
 * default manifest keeps today's answer (no brain tier) so the Doctor and `prefetch-models --core` never fetch it.
 */
function withBrain(manifest, { road = null } = {}) {
  if (!manifest) return manifest;
  return Object.create(manifest, {
    brainOn: { value: true },
    ...(road ? { brainRoad: { value: road } } : {}),
  });
}

/**
 * How to start the installed brain on this PC: `{}` unless a brain tier is the answer for this RAM and its model is on
 * disk, else `{ variant, engine: { manifest, tuning } }` for `models.startCore`: the context by RAM (a view of the
 * manifest with `serve.ctx` set), `threads` from the hardware plan and nothing that reads free memory. The pick is made
 * again at every start, so a PC whose RAM changed moves to the tier that fits (a smaller installed tier when the bigger
 * one is gone). `deps`: `root`, `ramGb`, `cpus`, `facts`, `stat`, `manifest`, and the planAssets injections.
 */
function brainStartOptions(deps = {}) {
  try {
    const manifest = read(deps);
    if (!manifest?.brain || !deps.root) return {};
    const ramGb = Number(deps.ramGb);
    const core = pickVariant(ramGb, null, { ...deps, manifest: withBrain(manifest) });
    const wanted = core.ok ? variantOf(manifest, core.variant) : null;
    if (!wanted?.brain) return {};
    const pick = pickBrain(ramGb, deps);
    for (const id of pick.fits || []) {
      const plan = planAssets(deps.root, id, { ...deps, pack: null });
      if (!plan.ok || !plan.assets.some((a) => a.kind === "model" && a.present)) continue;
      const llama = deps.llama || require("./llama-runtime.cjs");
      const tuning = llama.launchTuning(deps.facts ?? null, {
        backend: "cpu",
        cpus: deps.cpus,
      });
      const view = Object.create(manifest, {
        serve: { value: { ...(manifest.serve || {}), ctx: brainCtx(manifest, ramGb) } },
      });
      return {
        variant: id,
        engine: {
          manifest: view,
          tuning: { flashAttn: "auto", kvCache: null, threads: tuning.threads, nCpuMoe: null },
        },
      };
    }
  } catch {
    /* a start option that cannot be worked out leaves the start as it is */
  }
  return {};
}

/**
 * Write the package of an assembled brain next to its GGUF: `friday-brain/brain.json` (what this PC assembled, from
 * which upstream file, with its size and SHA-256), the chat template, the tool schema and NOTICE.md, all from
 * `config/brain`. Only for the assemble road, and only once the model is on disk at its resolved size. The record says
 * `base-quantized, assembled on this PC`: no fine-tune, no adapter. `{ ok, dir, files }` or `{ ok: false, reason }`.
 * `deps`: `fs`, `now`, `readText(name)`, and the planAssets injections (`stat`, `manifest`, `brainSource`, `models`).
 */
function assembleBrainPackage(root, variantId, deps = {}) {
  const api = deps.fs || fs;
  try {
    const manifest = read(deps);
    const variant = variantOf(manifest, variantId);
    if (!variant?.brain) return { ok: false, reason: `not a FRIDAY Brain variant: ${variantId}` };
    if (brainRoadOf(manifest, variant, deps) === "release")
      return { ok: false, reason: "the release pack carries its own package files" };
    const src = brainSourceOf(deps);
    if (!src) return { ok: false, reason: "config/brain/brain.json could not be read" };
    const plan = planAssets(root, variantId, { ...deps, pack: null, brainRoad: "assemble" });
    const model = plan.ok ? plan.assets.find((a) => a.kind === "model") : null;
    if (!model || !model.present)
      return {
        ok: false,
        missing: true,
        reason: "the brain model is not on this PC at its resolved size",
      };
    const readText =
      deps.readText ||
      ((name) => {
        const file = brainResourceFile(name);
        if (!file) throw new Error(`config/brain/${name} is not in this build`);
        return fs.readFileSync(file, "utf8");
      });
    const own = ownRowOf(manifest, variant, deps);
    const up = variant.upstream;
    const label = brainLabel(manifest, "assemble");
    const notice = readText(src.notice || "NOTICE.base.txt");
    const template = readText(src.chatTemplate || "chat-template.jinja");
    const schema = readText(src.toolSchema || "tool-schema.json");
    const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
    const baseRow = variant.brain.slot === "bigger" ? src.biggerTier : src.base;
    const record = {
      v: 1,
      name: src.name,
      packageVersion: own?.pack.revision || null,
      tier: variant.brain.tier,
      weights: "base-quantized",
      weightsLabel: label,
      weightsNote:
        "The upstream GGUF of the base model, not fine-tuned and with no adapter. It is a community conversion of the official base (no official Qwen GGUF was confirmed), fetched and checked against the size and SHA-256 its source lists.",
      base: baseRow
        ? { repo: baseRow.repo, licence: baseRow.licence }
        : { repo: up.repo.replace(/-GGUF$/, "") },
      assembledFrom: {
        repo: up.repo,
        file: up.file,
        revision: variant.files[0]?.upstream?.revision ?? null,
        sha256: model.sha256,
        bytes: model.bytes,
      },
      model: { file: model.disk },
      chatTemplate: { file: "chat-template.jinja", sha256: sha(template) },
      toolSchema: { file: "tool-schema.json", sha256: sha(schema) },
      capabilities: src.capabilities,
      persona: src.persona,
      adapters: [],
      cpuOnly: src.cpuOnly === true,
      minRamGb:
        variant.brain.slot === "bigger"
          ? src.biggerTier?.minRamGb
          : variant.brain.slot === "emergency"
            ? variant.brain.minRamGb
            : src.minRamGb,
      ramEvidence: src.ramEvidence,
      runtime: "llama.cpp",
      assembledOnThisPc: true,
      assembledAt: (deps.now ? deps.now() : new Date()).toISOString(),
    };
    const dir = path.dirname(
      diskPath(root, "brain.json", deps, manifest.brain.sub || "friday-brain"),
    );
    api.mkdirSync(dir, { recursive: true });
    const out = {
      "brain.json": `${JSON.stringify(record, null, 2)}\n`,
      "chat-template.jinja": template,
      "tool-schema.json": schema,
      "NOTICE.md": notice,
    };
    for (const [name, text] of Object.entries(out)) {
      const dest = path.join(dir, name);
      const tmp = `${dest}.part`;
      api.writeFileSync(tmp, text);
      api.renameSync(tmp, dest);
    }
    return { ok: true, dir, files: Object.keys(out), weights: label };
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err).slice(0, 200) };
  }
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
  hfId,
  ollamaId,
  hfSpec,
  ollamaSpec,
  liveFile,
  sizeOf,
  resolveVariant,
  refreshResolved,
  pickBrain,
  brainTiers,
  brainCtx,
  brainStartOptions,
  assembleBrainPackage,
  withBrain,
  brainRoadOf,
  filesOf,
};
