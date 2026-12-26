/**
 * Which CUDA wheel-index tag (`cu126`, `cu130`, ...) a PC can use: the one place that decides it. The PyTorch indexes
 * (https://download.pytorch.org/whl/cuNNN) and the llama-cpp-python wheel indexes name their builds the same way, and the
 * rule is the same too: the newest tag the driver's CUDA covers (the `CUDA Version` nvidia-smi prints, else a driver
 * table), at least the policy's floor, and one the card has kernels for (a Blackwell card needs cu128 or newer, a card
 * below compute capability 7.5 stops at cu126). Nothing is pinned: the tags come from the index listing of the run, and
 * the policy's `fallbackTags` are only the answer when that listing cannot be read.
 *
 * Used by scripts/setup-training.cjs (the training kit's CUDA torch overlay) and electron/toolchain.cjs (the on-demand
 * PyTorch (CUDA) row and the llama-cpp-python wheel). Pure, except `fetchCudaTags`, which reads one index page.
 */
"use strict";

const MIN_COMPUTE_CAP = 7.5;
/** The NVIDIA part of config/gpu-driver-floors.json, the one floor source ({} when it cannot be read). */
const FLOORS = (() => {
  try {
    const file = require("./resource-paths.cjs").resolveResourceFile(
      "config/gpu-driver-floors.json",
    );
    return JSON.parse(require("node:fs").readFileSync(String(file), "utf8")).nvidia ?? {};
  } catch {
    return {};
  }
})();
const isNumber = (v) => /^\d+(\.\d+)*$/.test(String(v ?? ""));
/** The lowest driver any CUDA 12 build runs on: `unusableBelow` of that file. */
const MIN_DRIVER = isNumber(FLOORS.unusableBelow) ? String(FLOORS.unusableBelow) : "527.41";
/** `[driver, CUDA]` rows of that file: the newest CUDA each driver number offers, when nvidia-smi's own header does not say. */
const DRIVER_CUDA = (() => {
  const rows = (Array.isArray(FLOORS.cuda) ? FLOORS.cuda : [])
    .filter((r) => isNumber(r?.minDriver) && isNumber(r?.cuda))
    .map((r) => [String(r.minDriver), String(r.cuda)]);
  return rows.length
    ? rows
    : [
        ["580", "13.0"],
        ["570.65", "12.8"],
        ["560.76", "12.6"],
      ];
})();
// The CUDA 12.6 torch build has no kernels for Blackwell (compute capability 10 or newer).
const CU126_MAX_CAP = 10;

const GPU_TORCH_DEFAULTS = {
  indexBase: "https://download.pytorch.org/whl",
  defaultIndex: "https://pypi.org/simple",
  fallbackTags: ["cu134", "cu132", "cu130", "cu129", "cu128", "cu126"],
  minTag: 126,
  blackwellMinTag: 128,
  // PyTorch's builds from CUDA 12.8 on leave out the kernels of cards before Turing; cu126 still has them and is current.
  preVoltaMaxTag: 126,
  maxProbes: 4,
  packages: ["torch", "torchvision", "torchaudio"],
  driverCuda: DRIVER_CUDA,
  // Any CUDA 13 build starts on a driver of 580 or newer (NVIDIA: minor-version compatibility), so a driver that says 13.0
  // is not held to the cu130 index, which ended at torch 2.14.1. cu132 is the tag uv too gives a 580 driver
  // (crates/uv-torch/src/backend.rs, read 2026-12-26); a newer minor is taken only when the driver itself names it.
  minorCompatible: { 13: 132 },
};

/** `525.60` against `581.15`: dotted numbers compared part by part. */
function driverAtLeast(driver, floor = MIN_DRIVER) {
  const a = String(driver || "")
    .split(".")
    .map(Number);
  const b = String(floor).split(".").map(Number);
  if (!a.length || a.some((n) => !Number.isFinite(n))) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** `cu132` -> 132, `13.2` -> 132; 0 when the text is neither. */
function cudaNumber(text) {
  const t = String(text ?? "").trim();
  const tag = /^cu(\d{3})$/.exec(t);
  if (tag) return Number(tag[1]);
  const dotted = /^(\d+)\.(\d+)/.exec(t);
  return dotted ? Number(dotted[1]) * 10 + Number(dotted[2]) : 0;
}

/** The newest CUDA a driver number supports from the table of the policy; "" below the first row. */
function cudaFromDriver(driver, table = GPU_TORCH_DEFAULTS.driverCuda) {
  for (const [floor, cuda] of [...table].sort((a, b) => (driverAtLeast(a[0], b[0]) ? -1 : 1))) {
    if (driverAtLeast(driver, floor)) return cuda;
  }
  return "";
}

/**
 * `13.2` out of the header nvidia-smi prints: the newest CUDA the installed driver supports. Drivers up to 595 print
 * `CUDA Version: 13.2`; from 610 on the label is `CUDA UMD Version: 13.3` (seen in published outputs of 610.47 and 621.47).
 */
function parseDriverCuda(text) {
  const m = /CUDA(?:\s+[A-Z]+)?\s+Version:\s*(\d+(?:\.\d+)?)/i.exec(String(text ?? ""));
  return m ? m[1] : "";
}

/**
 * The wheel-index tags to try, newest first: tags of `available` (the index listing of this run, else the policy's
 * fallback list) that the driver's CUDA covers, are at least `minTag`, and fit the card. At most `maxProbes`.
 */
function gpuTagCandidates({ cuda, cap, available, policy = GPU_TORCH_DEFAULTS }) {
  const says = cudaNumber(cuda);
  if (!says) return [];
  const top = Math.max(says, Number(policy.minorCompatible?.[Math.floor(says / 10)]) || 0);
  const floor = Math.max(
    Number(policy.minTag) || 0,
    Number(cap) >= CU126_MAX_CAP ? Number(policy.blackwellMinTag) || 0 : 0,
  );
  const ceiling =
    Number(cap) > 0 && Number(cap) < MIN_COMPUTE_CAP ? Number(policy.preVoltaMaxTag) : top;
  const tags = (Array.isArray(available) && available.length ? available : policy.fallbackTags)
    .filter((t) => /^cu\d{3}$/.test(String(t)))
    .map((t) => ({ tag: String(t), n: cudaNumber(t) }))
    .filter((t) => t.n >= floor && t.n <= Math.min(top, ceiling));
  const seen = new Set();
  return tags
    .sort((a, b) => b.n - a.n)
    .filter((t) => (seen.has(t.tag) ? false : (seen.add(t.tag), true)))
    .slice(0, Number(policy.maxProbes) || 4)
    .map((t) => t.tag);
}

/** The listings read in this process, by run id and address: one read of an index page per run. */
const LISTING_MEMO = new Map();

/** `<root>/cache/cuda-tag-listings.json`: the last good listing of each index page, the fallback when a page cannot be read. */
function listingRecordFile(root) {
  const base = root || process.env.FRIDAY_ROOT;
  return base ? require("node:path").join(String(base), "cache", "cuda-tag-listings.json") : null;
}

function readListingRecord(root) {
  try {
    const file = listingRecordFile(root);
    return file ? JSON.parse(require("node:fs").readFileSync(file, "utf8")) || {} : {};
  } catch {
    return {};
  }
}

function writeListingRecord(root, url, tags) {
  try {
    const file = listingRecordFile(root);
    if (!file) return;
    const fs = require("node:fs");
    const record = readListingRecord(root);
    record[url] = { tags, at: new Date().toISOString() };
    fs.mkdirSync(require("node:path").dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  } catch {
    /* the record is only a fallback */
  }
}

/**
 * The `cuNNN` tags an index listing page carries (links such as `>cu126/<` or `>cu126<`), or null when it cannot be read.
 * One read per run (FRIDAY_RUN_ID, `options.runId`): a later call of the same run reuses the answer. A page that cannot be
 * read gives the last good listing recorded in the data root (`options.root` or FRIDAY_ROOT) before the caller falls back
 * to the policy's static list.
 */
async function fetchIndexTags(url, fetchImpl = globalThis.fetch, options = {}) {
  const runId = String(options.runId ?? process.env.FRIDAY_RUN_ID ?? "").trim();
  const memoKey = runId ? `${runId}|${url}` : null;
  if (memoKey && LISTING_MEMO.has(memoKey)) return LISTING_MEMO.get(memoKey);
  let tags = null;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
    if (res.ok) {
      const found = [...String(await res.text()).matchAll(/>(cu\d{3})\/?</g)].map((m) => m[1]);
      tags = found.length ? [...new Set(found)] : null;
    }
  } catch {
    tags = null;
  }
  if (tags) {
    writeListingRecord(options.root, url, tags);
    if (memoKey) LISTING_MEMO.set(memoKey, tags);
    return tags;
  }
  const last = readListingRecord(options.root)[url];
  return Array.isArray(last?.tags) && last.tags.length ? last.tags : null;
}

/** The torch index listing of PyTorch (`.../whl/`): the `cuNNN` tags it carries, or null when it cannot be read. */
function fetchCudaTags(policy = GPU_TORCH_DEFAULTS, fetchImpl = globalThis.fetch, options = {}) {
  return fetchIndexTags(`${policy.indexBase}/`, fetchImpl, options);
}

module.exports = {
  MIN_COMPUTE_CAP,
  MIN_DRIVER,
  CU126_MAX_CAP,
  GPU_TORCH_DEFAULTS,
  driverAtLeast,
  cudaNumber,
  cudaFromDriver,
  parseDriverCuda,
  gpuTagCandidates,
  fetchIndexTags,
  fetchCudaTags,
};
