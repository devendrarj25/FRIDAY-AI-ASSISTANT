/**
 * Setup plan: ONE plan for THIS PC, built from the measured hardware facts before setup downloads anything.
 *
 * `buildSetupPlan(facts, deps)` is pure and injectable. `facts` is the object `hardwareFacts` (electron/hardware.cjs)
 * returns; `deps` stands in for everything else (installed models, the pinned llama.cpp zip, the voice probe, the tier
 * table), so a test needs no hardware, no network and no disk. It never probes, never throws and never branches on a
 * graphics card's name: only vendor, driver number, compute capability and measured sizes count. An unknown fact never
 * rules a step out by itself; it is said in the plan.
 *
 * The plan answers four questions and one summary:
 *   llama      which llama.cpp build. The CUDA 12 / Vulkan / CPU chain is `llama-runtime.backendChain`. The SETUP default
 *              is the CPU zip of the newest stable llama.cpp release (resolved at run time by pin-resolver.cjs, digest from
 *              the release API; nothing is pinned in config). A GPU build is planned only when the
 *              PC has a qualifying card AND the line is usable; its zip digest is then read from the official release
 *              API at install time, verified, health-checked, and a failed build falls back one step down
 *              (electron/engine-install.cjs). Never a GPU build on a PC without a qualifying GPU.
 *   chat       which Ollama chat models (`chatModelFor`, table config/chat-tiers.json): the PC is checked first and gets
 *              the best chat setup it can run well, judged on its TOTAL memory (a verified NVIDIA card or a dedicated AMD
 *              or Intel card through Vulkan: video memory less a headroom; RAM less Windows, Electron and the speech
 *              budget the voice plan reserves). Free memory never changes the pick: it only warns. Every pinned model is
 *              tried whole on the card, split between the card and RAM (a hybrid: layers with -ngl auto, experts of a
 *              mixture of experts in RAM) and in RAM; its memory is derived (weights, key-value cache, buffer, projector)
 *              and its estimated speed must reach the floor of the placement; the best-ranked placement wins. Nothing is
 *              offered: a model the PC can run well is the pick, what it cannot run is a quiet `decisions` row. A model
 *              already installed is kept when it is at least as good, else the better one is pulled beside it (the old
 *              one is never deleted). The plan carries two chat models per PC (`fastModel`, `bestModel`, each with its
 *              pin), `chosen` (role, pick, where: GPU, CPU or GPU+CPU, size), `placement`, `numCtx` (the window that
 *              fits), `runtime` (key-value cache, flash attention, --fit-target, expert placement, which Ollama's
 *              variables, FRIDAY Core's launch and the kernel follow), `speedGate` (the measured floor that moves the
 *              pick one step down) and `backend` (cuda, vulkan or cpu).
 *   packages   CUDA 12 libraries only with an NVIDIA GPU whose driver reports CUDA 12; the GPU stack by driver tier
 *              (`gpuStack`: the CUDA 12.9 extras from driver 576, DirectML below); the ONNX Runtime variant; heavy
 *              extras are listed as offered, not installed.
 *   voice      electron/voice-weights.cjs `voiceInstallPlan`, read only, its decision carried in the same object.
 *
 * A step is `install`, `present`, `keep`, `pull`, `defer` (offline, metered line, battery, health) or
 * `skip`; each with a reason. `describePlan` prints the "this PC" block and `toJSON` is the single hardware-derived
 * required set the Doctor reuses.
 */
"use strict";

const pcIdentity = require("./pc-identity.cjs");
const thresholds = require("./setup-thresholds.cjs");
const platform = require("./plan-platform.cjs");

const GIB = 1024 ** 3;
/** One GB of disk the way a floor is written in config and printed: decimal, 1e9 bytes. Free space is read in GiB through GIB. */
const DISK_GB = 1e9;
const MIB = 1024 ** 2;
/** A download this big waits on a metered line, on battery, or while the PC is unhealthy (as engine-fit.cjs). */
const BIG_DOWNLOAD_BYTES = 500 * MIB;
/** Bytes the CUDA libraries need (config: electron/engine-install.cjs, read from PyPI). */
const CUDA_LIBS_BYTES = 553162896 + 696300805;
const ORT_BYTES = Object.freeze({ cpu: 16698767, directml: 25111930 });

/**
 * What a pinned wheel bundle of engine-install.cjs writes (the cp312 wheel of each part): the sizes of the CUDA 13 and
 * CUDA 12 stacks come from the pins, never from a second copy.
 */
function bundleBytes(bundleId) {
  const engines = require("./engine-install.cjs");
  const bundle = engines.PIP_BUNDLES[bundleId];
  if (!bundle) return 0;
  return bundle.parts.reduce((sum, part) => {
    const pin = engines.PINNED_WHEELS[part.pin || part.dist];
    const asset = pin?.assets.find((a) => /cp312|py3-none/.test(a.name)) || pin?.assets[0];
    return sum + (Number(asset?.bytes) || 0);
  }, 0);
}
/**
 * What is known of a wheel bundle's real wheels: `{ state: "resolved", bytes }` (sizes from the stored PyPI answer),
 * `{ state: "unavailable", reason }` (the last read found no wheel for this PC) or `{ state: "unresolved", bytes: 0 }`
 * (not read yet). `deps.wheelStatus` is the injected reader of tests.
 */
function wheelInfo(bundleId, deps = {}) {
  try {
    return deps.wheelStatus
      ? deps.wheelStatus(bundleId)
      : require("./engine-install.cjs").bundleWheelStatus(bundleId);
  } catch {
    return { state: "unresolved", bytes: 0 };
  }
}
/** What a GPU llama.cpp zip weighs, from the release pages (an estimate: the real size is read at install time). */
const LLAMA_GPU_APPROX_BYTES = Object.freeze({
  cuda: 650 * MIB,
  vulkan: 60 * MIB,
  "cuda-13.5-x64": 622 * MIB,
  "rocm-10.0-x64": 271 * MIB,
});
/**
 * What a GPU llama.cpp build weighs with its cudart zip, from the sizes config/friday-core.json hints for the release
 * (`runtime.assets`; the resolved size wins when it is known); 0 when the manifest does not name the asset, then the rough estimate above is used.
 */
function releaseBytes(assetId, runtimeAssetId) {
  try {
    const core = require("./friday-core.cjs");
    const assets = core.read()?.runtime?.assets;
    if (!Array.isArray(assets) || !assetId) return 0;
    const size = (id) => core.sizeOf(assets.find((a) => a?.id === id));
    const build = size(assetId);
    return build > 0 ? build + (runtimeAssetId ? size(runtimeAssetId) : 0) : 0;
  } catch {
    return 0;
  }
}
/** The llama.cpp release asset ids (decision D-9) a build step installs; CUDA steps carry theirs by driver. */
const LLAMA_ASSET_IDS = Object.freeze({
  cpu: "cpu-x64",
  vulkan: "vulkan-x64",
  rocm: "rocm-10.0-x64",
});
const PLAN_SCHEMA = 1;
const INFO = "[FRIDAY] INFO     ";

const num = (value) => {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim()))
    return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const positive = (value) => {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
};
const round1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);
const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The adapter a plan computes on: `{ name, vendor, vramGb }` of `selectComputeGpu` (engine-fit.cjs), or null when no card is named. */
function computeGpuOf(facts) {
  const gpu = require("./engine-fit.cjs").selectComputeGpu(facts).gpu;
  return gpu && text(gpu.name)
    ? {
        name: text(gpu.name),
        vendor: text(gpu.vendor),
        vramGb: positive(gpu.vramGb),
      }
    : null;
}
/**
 * One download size text: decimal, one decimal (`29.6 GB`, `24.3 MB`), the same text scripts/console-table.cjs
 * `formatBytes` prints in the tables (electron never imports scripts/), so a plan line and the table under it agree.
 * Memory fit figures (chat model "in memory", RAM, VRAM) stay in GiB through GIB; only download amounts come here.
 */
function sizeText(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 GB";
  if (value < 1e6) return `${Math.max(1, Math.round(value / 1e3))} KB`;
  if (value < 1e9) return `${(value / 1e6).toFixed(1)} MB`;
  return `${(value / 1e9).toFixed(1)} GB`;
}
/** A download size, or the honest words when it was not read yet (0 or no figure). */
const sizeOrUnread = (bytes) => (Number(bytes) > 0 ? sizeText(bytes) : "size read at install time");
const gb = sizeText;
const mb = sizeText;

/* ------------------------------------------------------------------ config */

let tierMemo;
/** The chat tier table: `deps.tiers`, else config/chat-tiers.json through the shared config reader, else null. */
function loadTiers(deps = {}) {
  if (isRecord(deps.tiers)) return deps.tiers;
  if (tierMemo !== undefined) return tierMemo;
  tierMemo = null;
  try {
    const row = require("./resource-paths.cjs").readConfigJson("chat-tiers.json", null);
    if (isRecord(row?.value) && Array.isArray(row.value.tiers)) tierMemo = wireTiers(row.value);
  } catch {
    tierMemo = null;
  }
  return tierMemo;
}

/**
 * The table keeps the CHOICE of every model (tag, quant, repository, file) and a planning `sizeHint`. The commit, the
 * exact size and the SHA-256 of a GGUF file are read at run time (electron/pin-resolver.cjs) and shown on the same fields
 * the readers always used (`gguf.commit`, `gguf.sha256`, `gguf.bytes`, `mmproj.sha256`, `mmproj.bytes`): null while a
 * file is not resolved. Done once per loaded table; a table handed in by a caller is left alone.
 */
function wireTiers(table) {
  let core = null;
  try {
    core = require("./friday-core.cjs");
  } catch {
    return table;
  }
  if (table.__wired) return table;
  Object.defineProperty(table, "__wired", { value: true });
  const pins = (tier) => [tier.fastPin, tier.bestPin, tier.upgrade].filter(isRecord);
  for (const tier of table.tiers)
    for (const pin of pins(tier)) {
      const repo = pin.gguf?.repo;
      if (!repo) continue;
      if (pin.gguf.file) core.liveFile(pin.gguf, core.hfId(repo, pin.gguf.file), pin.gguf);
      if (pin.mmproj?.file) core.liveFile(pin.mmproj, core.hfId(repo, pin.mmproj.file));
    }
  return table;
}

/** A pinned file's size for planning: the resolved size, else its `sizeHint`. */
const fileSize = (row) => positive(row?.bytes) ?? positive(row?.sizeHint);

/** The pinned llama.cpp release (`engine-install.llamaPin()` shape) or null; `deps.llamaPin` overrides it. */
function pinOf(deps) {
  if (deps.llamaPin !== undefined) return deps.llamaPin;
  try {
    return require("./engine-install.cjs").llamaPin();
  } catch {
    return null;
  }
}

/** True when the pinned llama.cpp release carries a native ARM64 CPU zip. */
const ARM64_CPU_ZIP = /-bin-win-cpu-arm64\.zip$/i;
const X64_CPU_ZIP = /-bin-win-cpu-x64\.zip$/i;
const hasNativeArm = (pin) =>
  Array.isArray(pin?.assets) && pin.assets.some((a) => ARM64_CPU_ZIP.test(String(a?.name ?? "")));

/**
 * True when the installer itself runs the native ARM64 CPU build on this PC. `llama-runtime.backendChain` owns that
 * answer (its first step on Windows on ARM is the `cpu-arm64` asset, read from the release API at install time), so the
 * plan does not look for the zip in the stored pin, which holds only the one x64 CPU asset. A caller that hands in its
 * own `deps.llamaPin` is planning on that pin: there the zip must be in it.
 */
function arm64NativeOf(f, deps = {}) {
  if (!/^arm/i.test(archOf(f))) return false;
  if (hasNativeArm(pinOf(deps))) return true;
  if (deps.llamaPin !== undefined) return false;
  try {
    const first = require("./llama-runtime.cjs").backendChain({ ...f, gpus: [] }).chain[0];
    return first?.assetId === "cpu-arm64";
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------- facts */

/** "551.61" -> [551, 61]; null when it is not a version. */
function versionParts(value) {
  const m = /^(\d+)(?:\.(\d+))?/.exec(String(value ?? "").trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : null;
}
const versionAtLeast = (have, want) => {
  const a = versionParts(have);
  const b = versionParts(want);
  if (!a || !b) return null;
  return a[0] !== b[0] ? a[0] > b[0] : a[1] >= b[1];
};

/** Why the NVIDIA driver of a card cannot run CUDA 12: not installed, older than the floor (named), or not measured. */
function cudaDriverWhy(card, f) {
  const state = require("./llama-runtime.cjs").nvidiaDriverState(card, f);
  return state.reason || "the NVIDIA driver did not report CUDA 12";
}

/** The NVIDIA driver number of a card (551.61): one rule for the plan and the PC identity (electron/pc-identity.cjs). */
const { nvidiaDriverNumber } = pcIdentity;

/** Card rows whose memory figure came from the registry or Vulkan: nvidia-smi did not answer for an NVIDIA card. */
const NO_SMI_SOURCES = new Set(["registry-qwMemorySize", "dxgi", "vulkan"]);

/**
 * The graphics cards of this PC, sorted out by what they can do. An integrated part (shared memory) counts as no GPU.
 *   nvidia   the NVIDIA card a CUDA build or a GPU chat model could use (largest memory), or null
 *   vulkan   cards a Vulkan build may use: a real device with at least 2 GB (or a card known to have 4 GB or more)
 */
function gpuView(f) {
  const rows = (Array.isArray(f.gpus) ? f.gpus : [])
    .filter(isRecord)
    .map((g) =>
      g.vendor === "nvidia" && g.driver ? { ...g, driver: nvidiaDriverNumber(g.driver) } : g,
    );
  const real = rows.filter((g) => g.integrated !== true);
  const byMemory = (a, b) => (num(b.vramGb) ?? 0) - (num(a.vramGb) ?? 0);
  const nvidia = real.filter((g) => g.vendor === "nvidia").sort(byMemory)[0] || null;
  const vulkan = real.filter((g) => (num(g.vramGb) ?? 0) >= 2 || g.vramCapped === true);
  // A dedicated AMD or Intel card (not an APU whose "video memory" is a carve-out of RAM) a chat model may use.
  const vulkanChat =
    real
      .filter(
        (g) =>
          (g.vendor === "amd" || g.vendor === "intel") &&
          g.unifiedMemory !== true &&
          positive(g.vramGb) !== null,
      )
      .sort(byMemory)[0] || null;
  const dedicated = real.filter((g) => g.unifiedMemory !== true);
  return {
    rows,
    real,
    nvidia,
    vulkan,
    vulkanChat,
    multiGpu: dedicated.length > 1,
    integratedOnly: rows.length > 0 && real.length === 0,
  };
}

const networkOf = (f) => {
  const n = isRecord(f.network) ? f.network : {};
  return {
    online: n.online === false ? false : n.online === true ? true : null,
    unreachable: Array.isArray(n.unreachable)
      ? n.unreachable.filter((h) => typeof h === "string")
      : [],
    metered: n.metered === true || n.roaming === true,
  };
};

/** Why a download of this size must wait right now, or "". Offline is handled by the caller. */
function waitReason(f, bytes, { essential = false } = {}) {
  const net = networkOf(f);
  if (net.online === false) {
    return net.unreachable.length
      ? `this PC is offline (none of ${net.unreachable.join(", ")} answered)`
      : "this PC is offline";
  }
  if (bytes < BIG_DOWNLOAD_BYTES) return "";
  if (net.metered) return "the connection is metered";
  const power = isRecord(f.power) ? f.power : {};
  // The chat model the owner asked setup for is essential: a laptop on battery at a desk is normal, so only the big
  // optional extras (GPU libraries, llama.cpp GPU build, speech) wait for mains power.
  if (!essential && power.batteryPresent === true && power.onAc === false)
    return "the PC is on battery";
  if (isRecord(f.health) && f.health.level === "critical")
    return "the PC is under heavy load or memory pressure";
  return "";
}

/* ------------------------------------------------------------- chat models */

/** Who serves the chat models of the plan: llama.cpp, the main runner, and Ollama when llama.cpp cannot run one here. */
const CHAT_RUNNER = Object.freeze({ runner: "llama.cpp", runnerFallback: "Ollama" });

function resolveAlias(tag, cfg) {
  const t = String(tag || "")
    .trim()
    .toLowerCase();
  const alias = isRecord(cfg?.aliases) ? cfg.aliases[t] : null;
  return typeof alias === "string" ? alias : t;
}

/**
 * A rough quality number for a tag: parameter count (a mixture of experts: the geometric mean of total and active)
 * times the family factor of the table. A heuristic to compare an installed model with the tier choice, not a
 * benchmark. null when the family or the size is not known (embedding models, unknown tags).
 */
function qualityOf(tag, cfg) {
  const [family, variant = ""] = resolveAlias(tag, cfg).split(":");
  const factor = num(cfg?.qualityFamilies?.[family]);
  if (!factor || factor <= 0) return null;
  const moe = /(?:^|-)(\d+(?:\.\d+)?)b-a(\d+(?:\.\d+)?)b/.exec(variant);
  const effective = /(?:^|-)e(\d+(?:\.\d+)?)b(?:-|$)/.exec(variant);
  const plain = /(?:^|-)(\d+(?:\.\d+)?)b(?:-|$)/.exec(variant);
  let size = null;
  if (moe) {
    // A mixture of experts counts as total^(1-w) x active^w (rules.rank.moeActiveWeight; the plain geometric mean without it).
    const w = num(cfg?.rules?.rank?.moeActiveWeight) ?? 0.5;
    size = Number(moe[1]) ** (1 - w) * Number(moe[2]) ** w;
  } else if (effective)
    // An "E" build is named by its effective size; its per-layer table holds about as much again (rules.rank).
    size = Number(effective[1]) * (num(cfg?.rules?.rank?.effectiveFactor) ?? 1);
  else if (plain) size = Number(plain[1]);
  return size === null ? null : Math.round(size * factor * 1000) / 1000;
}

/** Everything a tier table row or alternative knows about a tag, by its resolved name. */
function knownRows(cfg) {
  const out = new Map();
  const pinRow = (pin, base) => ({
    ...base,
    tag: pin.ollamaTag,
    downloadGb: pin.downloadGb ?? base.downloadGb,
    weightsGb: weightsOf({ gguf: pin.gguf, downloadGb: pin.downloadGb ?? base.downloadGb }),
    projectorGb: projectorGb(pin),
    ramTableGb: ramTableOf(pin),
    ...(pin.contextK ? { contextK: pin.contextK } : {}),
  });
  for (const tier of cfg.tiers)
    out.set(
      String(tier.tag).toLowerCase(),
      isRecord(tier.bestPin) ? pinRow(tier.bestPin, tier) : tier,
    );
  // An alternative never replaces the pinned row of the same tag (its size is the Ollama download, not the weights).
  for (const tier of cfg.tiers)
    for (const alt of Array.isArray(tier.alternatives) ? tier.alternatives : [])
      if (!out.has(String(alt.tag).toLowerCase())) out.set(String(alt.tag).toLowerCase(), alt);
  // The light models and the quality offers are models the table knows too (an installed copy is ranked and kept).
  for (const tier of cfg.tiers)
    for (const pin of [tier.fastPin, tier.upgrade])
      if (isRecord(pin) && text(pin.ollamaTag) && !out.has(pin.ollamaTag.toLowerCase()))
        out.set(pin.ollamaTag.toLowerCase(), pinRow(pin, { downloadGb: pin.downloadGb }));
  return out;
}

/**
 * The free space (GB) the CMD build needs after setup on this drive (`deps.buildReserveGb`, from scripts/prefetch-models.cjs
 * buildReserveGbFor): held back from every download of the plan; 0 when setup does not run for the build.
 */
const buildReserveGbOf = (deps) => Math.max(0, num(deps?.buildReserveGb) ?? 0);

/** The processor architecture the facts carry ("x64", "arm64"), or "". */
const archOf = (f) =>
  text(f.arch) || text(f.os?.arch) || text(f.cpu?.arch)
    ? require("./llama-runtime.cjs").archOf(f)
    : "";
/** True for an x64 FRIDAY running by emulation on an ARM64 PC; the probe's `cpu.arch` carries it, the process arch does not. */
const emulatedOf = (f) =>
  [f.cpu?.arch, f.arch, f.os?.arch].some((r) => /^x64-emulated-on-arm64$/i.test(text(r) || ""));

/**
 * A cap on the size of a model that runs on the CPU: no AVX2 (llama.cpp falls back to its plain build) and ARM64
 * Windows (the x64 build runs by emulation; `arm64Native` is true when a native ARM64 build is pinned, which lifts
 * the cap to the row's `native*` figures). `{ maxGb, notes }`; maxGb is null when nothing caps this PC.
 */
function cpuCapFor(f, rules, arm64Native = false) {
  const caps = isRecord(rules.cpuCaps) ? rules.cpuCaps : {};
  const hits = [];
  if (/^arm/i.test(archOf(f)) && isRecord(caps.arm64)) {
    const a = caps.arm64;
    const native = arm64Native && num(a.nativeMaxDownloadGb) !== null;
    hits.push(
      native
        ? {
            maxDownloadGb: a.nativeMaxDownloadGb,
            lowClassMaxDownloadGb: a.nativeLowClassMaxDownloadGb ?? a.lowClassMaxDownloadGb,
            note: a.nativeNote,
          }
        : a,
    );
  }
  if (isRecord(f.cpu) && f.cpu.avx2 === false && isRecord(caps.noAvx2)) hits.push(caps.noAvx2);
  if (!hits.length) return { maxGb: null, notes: [], causes: [] };
  const causes = [
    ...(/^arm/i.test(archOf(f)) && isRecord(caps.arm64) ? ["ARM64 cap"] : []),
    ...(isRecord(f.cpu) && f.cpu.avx2 === false && isRecord(caps.noAvx2) ? ["no-AVX2 cap"] : []),
  ];
  const weak = f.cpuClass === "low";
  const limits = hits
    .map((h) =>
      weak ? (num(h.lowClassMaxDownloadGb) ?? num(h.maxDownloadGb)) : num(h.maxDownloadGb),
    )
    .filter((v) => v !== null);
  let variant = "";
  try {
    variant = require("./llama-runtime.cjs").cpuVariant(f);
  } catch {
    variant = "";
  }
  return {
    maxGb: limits.length ? Math.min(...limits) : null,
    causes,
    notes: [
      ...hits.map((h) => text(h.note)).filter(Boolean),
      ...(variant ? [`llama.cpp runs its ${variant} CPU build on this PC`] : []),
    ],
  };
}

/**
 * The memory plan of this PC for a chat model, from TOTAL memory: a verified NVIDIA card or a dedicated AMD or Intel
 * card through Vulkan (video memory), else the CPU (RAM). Free memory is carried as `freeUsableGb` to warn with; it
 * never decides the tier.
 */
function memoryFor(f, cfg, view, options = {}) {
  const rules = cfg.rules || {};
  const notes = [];
  const ramTotalKnown = positive(f.ramGb);
  // ONE planning RAM (setup-thresholds.json): the measured total capped at the 64 GB ceiling; unknown plans as the floor.
  const ramTotal = thresholds.planRamGb(ramTotalKnown);
  if (ramTotalKnown === null)
    notes.push(
      `the memory of this PC was not measured, so it is planned as the ${ramTotal} GB floor`,
    );
  else if (ramTotalKnown > ramTotal)
    notes.push(
      `planning counts ${ramTotal} GB of the ${round1(ramTotalKnown)} GB of RAM (the ceiling)`,
    );
  const ramFree = positive(f.ramFreeGb);
  const freeHeadroom = num(rules.cpuFreeHeadroomGb) ?? 1;
  const given = num(options.speechBudgetGb);
  const speechGb = given ?? speechBudgetFor(ramTotal);
  let cpuUsable = usableRamFor(ramTotal, rules, given);
  // A unified-memory APU (Ryzen AI Max) shares the RAM with its graphics: hardware.cjs reports the RAM minus 8 GB as
  // `unifiedUsableGb`, and the model never counts on more than that.
  const unifiedUsable = view.rows
    .filter((g) => g.unifiedMemory === true && positive(g.unifiedUsableGb) !== null)
    .map((g) => g.unifiedUsableGb);
  if (unifiedUsable.length > 0 && Math.max(...unifiedUsable) < cpuUsable) {
    cpuUsable = Math.max(...unifiedUsable);
    notes.push(
      `this PC shares its memory with the graphics part: ${round1(cpuUsable)} GB is left for the model`,
    );
  }

  // A verified NVIDIA card: CUDA 12 driver, the compute capability and the driver Ollama needs, memory measured.
  // Ollama's rule (https://docs.ollama.com/gpu, read 2026-11-28): compute capability 5.0+, driver 550+, and driver
  // 570+ for compute capability 5.0 to 6.2.
  const card = view.nvidia;
  const minCc = num(rules.ollamaMinComputeCap) ?? 5;
  const legacyCc = num(rules.ollamaLegacyCcMax) ?? 6.2;
  const minDriver =
    num(card?.computeCap) !== null && card.computeCap <= legacyCc
      ? (rules.ollamaMinDriverLegacyCc ?? "570")
      : (rules.ollamaMinDriver ?? "550");
  let gpu = null;
  let gpuWhy = "";
  const sameCard = (g) => !f.gpuName || !g.name || f.gpuName === g.name;
  const driverState = card
    ? require("./llama-runtime.cjs").nvidiaDriverState(card, f)
    : { state: "ok", reason: "" };
  // Each runner is judged on its own; the card with the most video memory among the usable ones runs the chat model
  // (a tie keeps the CUDA card). A card that cannot run is named only when no other card can.
  let cuda = null;
  let cudaWhy = "";
  if (!card) {
    cudaWhy = view.integratedOnly
      ? "the only graphics part is integrated (shared memory)"
      : "no NVIDIA graphics card was found";
  } else if (f.cudaReady !== true || driverState.state === "below-floor")
    cudaWhy =
      NO_SMI_SOURCES.has(card.vramSource) &&
      driverState.state !== "absent" &&
      driverState.state !== "below-floor"
        ? "nvidia-smi did not answer, so the NVIDIA card could not be checked"
        : cudaDriverWhy(card, f);
  else if (!(positive(card.vramGb) > 0) || card.vramSource === "wmi-capped")
    cudaWhy = "the card's video memory could not be measured";
  else if (num(card.computeCap) !== null && card.computeCap < minCc)
    cudaWhy = `compute capability ${card.computeCap} is below ${minCc}`;
  else if (versionAtLeast(card.driver, minDriver) === false)
    cudaWhy = `driver ${card.driver} is older than ${minDriver}, which Ollama needs`;
  else if (card.vramGb < (num(rules.gpuMinTotalGb) ?? 3.5))
    cudaWhy = `${card.vramGb} GB of video memory is too little for a chat model`;
  else {
    const total = card.vramGb;
    const free = sameCard(card) ? positive(f.vramFreeGb) : null;
    const headroom = gpuHeadroomFor(total, rules);
    // The speech ear the voice plan places on this card shares it with the chat model at run time
    // (options.speechVramGb): the pick is not made smaller for it, the engines keep it free (--fit-target and
    // OLLAMA_GPU_OVERHEAD), so llama.cpp and Ollama put a few more layers in RAM instead of filling the card.
    const runtimeHeadroom = gpuHeadroomFor(total, rules, null, num(options.speechVramGb) ?? 0);
    cuda = {
      backend: "cuda",
      estimated: false,
      totalGb: total,
      freeGb: free,
      usableGb: total - headroom,
      headroomGb: headroom,
      runtimeHeadroomGb: runtimeHeadroom,
      freeUsableGb: free === null ? null : round1(free - headroom),
    };
  }
  // A dedicated AMD or Intel card: Ollama's Vulkan backend. Speed is estimated, not measured.
  let vulkan = null;
  let vulkanWhy = "";
  const alt = view.vulkanChat;
  const vulkanMin = num(rules.vulkanGpuMinTotalGb) ?? 6;
  // One Vulkan rule for the chat planner and the llama chain: only a probe that answered yes counts; null is unknown.
  if (alt && f.vulkan !== true) vulkanWhy = require("./llama-runtime.cjs").vulkanSkipText(f);
  else if (alt) {
    if (alt.vramGb < vulkanMin)
      vulkanWhy = `${alt.vramGb} GB of video memory is below the ${vulkanMin} GB a Vulkan chat model needs`;
    else {
      const free = sameCard(alt) ? positive(f.vramFreeGb) : null;
      const headroom = gpuHeadroomFor(alt.vramGb, rules, num(rules.vulkanHeadroomGb) ?? 1.5);
      vulkan = {
        backend: "vulkan",
        estimated: true,
        totalGb: alt.vramGb,
        freeGb: free,
        usableGb: alt.vramGb - headroom,
        headroomGb: headroom,
        freeUsableGb: free === null ? null : round1(free - headroom),
      };
    }
  }
  if (vulkan && (!cuda || vulkan.totalGb > cuda.totalGb)) {
    gpu = vulkan;
    notes.push("the graphics card runs the chat model through Vulkan: speed is estimated");
  } else if (cuda) gpu = cuda;
  else gpuWhy = card ? cudaWhy : vulkanWhy || cudaWhy;
  if (view.multiGpu && gpu)
    notes.push(
      "several graphics cards were found: only the largest one is used for the chat model",
    );
  return {
    notes,
    ramTotal,
    speechGb,
    cpu: {
      totalGb: ramTotal,
      freeGb: ramFree,
      usableGb: cpuUsable,
      freeUsableGb: ramFree === null ? null : round1(ramFree - freeHeadroom),
    },
    gpu,
    gpuWhy,
  };
}

/* ----------------------------------------------------------- memory and speed budget */

/** The budget terms of config/chat-tiers.json `rules.budget`, each with the default a table without them gets. */
function budgetOf(rules) {
  const b = isRecord(rules?.budget) ? rules.budget : {};
  const buf = isRecord(b.computeBufferGb) ? b.computeBufferGb : {};
  const head = isRecord(b.gpuHeadroom) ? b.gpuHeadroom : {};
  const points = (Array.isArray(b.osBaseGb) ? b.osBaseGb : [])
    .filter((p) => Array.isArray(p) && num(p[0]) !== null && num(p[1]) !== null)
    .map((p) => [Number(p[0]), Number(p[1])])
    .sort((x, y) => x[0] - y[0]);
  return {
    // A per-layer table is planned only where RAM has room for it beside Windows, the ears and the voice.
    tableMinRamGb: num(b.ramTableMinRamGb) ?? 0,
    overhead: num(b.weightsOverhead) ?? 1.03,
    bufGpu: num(buf.gpu) ?? 0.4,
    bufCpu: num(buf.cpu) ?? 0.25,
    fitCtx: positive(b.fitCtx) ?? 4096,
    osBase: points.length
      ? points
      : [
          [4, 2],
          [8, 2.5],
          [16, 3.5],
          [64, 4],
        ],
    headroomMin: num(head.minGb) ?? 1,
    headroomShare: num(head.share) ?? 0.1,
    projectorOnCpu: b.projectorOnCpuWhenTight !== false,
  };
}

/** What Windows and Electron keep of this much RAM: linear between the table's points, flat outside them. */
function osBaseFor(ramTotal, rules) {
  const points = budgetOf(rules).osBase;
  if (ramTotal <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i += 1) {
    if (ramTotal <= points[i][0]) {
      const [x0, y0] = points[i - 1];
      const [x1, y1] = points[i];
      return y0 + ((y1 - y0) * (ramTotal - x0)) / (x1 - x0);
    }
  }
  return points[points.length - 1][1];
}

/** The PC sizes (GB) at which the speech RAM cap steps up: the voice plan's own table, none when it cannot answer. */
function speechStepEdges() {
  try {
    const steps = require("./voice-weights.cjs").SPEECH_CAP_STEPS;
    return Array.isArray(steps) ? steps.map((x) => Number(x?.[0])).filter((x) => x > 0) : [];
  } catch {
    return [];
  }
}
/**
 * The RAM the speech models keep, from the ONE voice budget (electron/voice-weights.cjs `budgetFor`, TOTAL RAM only).
 * 0 when the voice module cannot answer (a test with a narrow table): the chat plan then keeps only the OS share.
 */
const speechMemo = new Map();
function speechBudgetFor(ramTotal) {
  const key = ramTotal;
  if (speechMemo.has(key)) return speechMemo.get(key);
  let value = 0;
  try {
    const budget = require("./voice-weights.cjs").budgetFor(ramTotal, null, 0, {}, {});
    value = Math.max(0, num(budget?.speechBudgetGb) ?? 0);
  } catch {
    value = 0;
  }
  speechMemo.set(key, value);
  return value;
}

/**
 * The RAM left for the chat model: the PC's RAM less what Windows, Electron and the speech models keep. The voice
 * budget steps up with the RAM (a bigger PC gets bigger speech models), and a step must never make the chat model of a
 * bigger PC smaller than a smaller PC's, so the figure is the non-decreasing envelope of `RAM - reserve` over every
 * quarter gigabyte up to this PC's RAM (the voice plan loads its models on demand, so the overlap is brief). A
 * measured speech budget (`speechGb`, a test or the voice plan itself) is used as given.
 */
function usableRamFor(ramTotal, rules, speechGb = null) {
  if (speechGb !== null) return ramTotal - reserveFor(ramTotal, rules, speechGb);
  const at = (r) => r - reserveFor(r, rules, speechBudgetFor(r));
  let best = at(ramTotal);
  for (let r = 4; r <= ramTotal + 1e-9; r += 0.25) best = Math.max(best, at(r));
  // The speech cap steps up at fixed sizes (voice-weights.cjs `SPEECH_CAP_STEPS`): the point just under each step is
  // evaluated too, so a PC just above a step never gets less than one just below it, between grid points as well.
  for (const edge of speechStepEdges())
    if (edge - 1e-6 <= ramTotal + 1e-9) best = Math.max(best, at(edge - 1e-6));
  return best;
}

/** What Windows, Electron and the speech models keep of this much RAM: the OS share plus the speech budget the voice plan reserves. */
function reserveFor(ramTotal, rules, speechGb = 0) {
  return osBaseFor(ramTotal, rules) + Math.max(0, speechGb);
}

/**
 * The video memory a card keeps for the desktop and the speech models: the larger of a floor and a share of the card,
 * and, when the voice plan puts the speech ear on this card (`speechVramGb`), the display's own reserve (the resource
 * governor's rule) plus that ear, so the chat model and the ear fit on the card together. The pick uses the first form;
 * the run-time margin (--fit-target, OLLAMA_GPU_OVERHEAD) uses the second. With the speech figure fixed, a bigger card
 * never keeps less for the chat model.
 */
const gpuHeadroomFor = (totalGb, rules, floorGb = null, speechVramGb = 0) => {
  const b = budgetOf(rules);
  const base = Math.max(floorGb ?? b.headroomMin, b.headroomShare * totalGb);
  const speech = num(speechVramGb) ?? 0;
  if (!(speech > 0) || !(num(totalGb) > 0)) return base;
  const displayGb = require("./resource-governor.cjs").displayReserveMb(totalGb * 1024) / 1024;
  return Math.round(Math.max(base, displayGb + speech) * 100) / 100;
};

/**
 * The video memory the voice plan's speech ear takes on the card (config/chat-tiers.json `budget.gpuHeadroom.speechVramGb`
 * by size class, the int8 figure of kernel/stt.py EAR_VRAM_GB): 0 when the ear runs on the CPU or no voice is planned.
 */
function speechVramOf(voicePlan, rules) {
  if (!isRecord(voicePlan) || !voicePlan.planned || voicePlan.sttDevice !== "cuda") return 0;
  const head = isRecord(rules?.budget?.gpuHeadroom) ? rules.budget.gpuHeadroom : {};
  const table = isRecord(head.speechVramGb) ? head.speechVramGb : {};
  const size = String(voicePlan.sttSize || "").toLowerCase();
  const cls = size.includes("large") ? "large" : "small";
  return num(table[cls]) ?? (cls === "large" ? 1.6 : 0.4);
}

/**
 * The per-layer table of a row in GB (`ramTableGb`: Gemma 4 E2B and E4B), or 0. It is an input layer: llama.cpp and Ollama
 * keep it in normal RAM wherever the model runs, and a token looks one row of it up instead of reading it.
 */
const ramTableOf = (row) => positive(row?.ramTableGb) ?? 0;

/** The weights a token reads, in GB: what makes a model light or heavy to run (all but the per-layer table). */
const workOf = (row) => weightsOf(row) - ramTableOf(row);

/** The memory of a model row in GB: weights (with the loader overhead), the key-value cache of `ctx` tokens, the fixed cache. */
const kvGbOf = (row, ctx, rules) => {
  const kv = positive(row.kvKbPerToken) ?? positive(rules?.numCtx?.defaultKvKbPerToken) ?? 64;
  return (kv * ctx) / (1024 * 1024) + (positive(row.kvFixedGb) ?? 0);
};

/** The fraction of a mixture-of-experts model read per token (`35b-a3b` is 3/35), or null for a dense model. */
function activeFractionOf(row) {
  const m = /(?:^|[:-])(\d+(?:\.\d+)?)b-a(\d+(?:\.\d+)?)b/.exec(
    String(row?.tag ?? "").toLowerCase(),
  );
  return m && Number(m[1]) > 0 ? Math.min(1, Number(m[2]) / Number(m[1])) : null;
}

/** The speed terms of config/chat-tiers.json `rules.speed`, each with the default a table without them gets. */
function speedOf(rules) {
  const s = isRecord(rules?.speed) ? rules.speed : {};
  const floors = isRecord(s.floorTokPerS) ? s.floorTokPerS : {};
  const cpu = isRecord(s.cpuBandwidthGBs) ? s.cpuBandwidthGBs : {};
  const gpuSteps = (
    Array.isArray(s.gpuBandwidthGBs)
      ? s.gpuBandwidthGBs
      : [
          [4, 110],
          [6, 160],
          [8, 230],
          [10, 300],
          [12, 330],
          [16, 450],
          [24, 700],
          [32, 1000],
        ]
  )
    .filter((p) => Array.isArray(p) && num(p[0]) !== null && num(p[1]) !== null)
    .sort((a, b) => a[0] - b[0]);
  return {
    floors: {
      gpu: num(floors.gpu) ?? 8,
      hybrid: num(floors.hybrid) ?? 8,
      cpu: num(floors.cpu) ?? num(rules?.speedGate?.minTokPerS) ?? 4,
    },
    gpuSteps,
    cpu: {
      low: num(cpu.low) ?? 16,
      mid: num(cpu.mid) ?? 26,
      high: num(cpu.high) ?? 38,
      unknown: num(cpu.unknown) ?? 22,
    },
    capTokPerS: num(s.capTokPerS) ?? 150,
    gpuEfficiency: num(s.gpuEfficiency) ?? 0.6,
    vulkanFactor: num(s.vulkanFactor) ?? 0.7,
    noAvx2Factor: num(s.noAvx2Factor) ?? 0.6,
    arm64Factor: num(s.arm64Factor) ?? 0.5,
  };
}

/** Conservative memory bandwidth in GB/s of the card (by its video memory class; the largest step at or below it). */
function gpuBandwidthOf(gpu, speed) {
  let bw = speed.gpuSteps.length ? speed.gpuSteps[0][1] : 100;
  for (const [vram, gbps] of speed.gpuSteps) if (gpu.totalGb + 0.5 >= vram) bw = gbps;
  return bw * speed.gpuEfficiency * (gpu.backend === "vulkan" ? speed.vulkanFactor : 1);
}

/** Conservative memory bandwidth in GB/s of this PC's RAM, by processor class, instruction set and architecture. */
function cpuBandwidthOf(f, speed, arm64Native) {
  const cls =
    f.cpuClass === "low" || f.cpuClass === "mid" || f.cpuClass === "high" ? f.cpuClass : "unknown";
  let bw = speed.cpu[cls];
  if (isRecord(f.cpu) && f.cpu.avx2 === false) bw *= speed.noAvx2Factor;
  if (/^arm/i.test(archOf(f)) && !arm64Native) bw *= speed.arm64Factor;
  return bw;
}

/**
 * Where a model row may run on this PC and how fast it would: `{ placements, why }`. A placement is
 * `{ kind: "gpu" | "hybrid" | "cpu", tokPerS, gpuShare, projectorOn, gpuNeedGb, cpuNeedGb, needGb }`:
 *   gpu     whole on the card (the vision projector on the card when it fits there, else in RAM)
 *   hybrid  a dense model's layers split over the card and RAM, or a mixture of experts with attention and cache on the
 *           card and the experts in RAM (llama.cpp -ngl auto with --fit-target, --n-cpu-moe)
 *   cpu     in RAM
 * A placement is kept only when its memory fits (rules.budget), its estimated speed reaches the floor of its kind
 * (rules.speed) and no measured speed of this model on this PC is below it. `why` is the reason the best attempt failed.
 */
function placementsOf(row, env, kinds) {
  const { mem, rules, B, S } = env;
  const weights = weightsOf(row) * B.overhead;
  const projector = num(row.projectorGb) ?? 0;
  const kv = kvGbOf(row, B.fitCtx, rules);
  const frac =
    row.moe === true || activeFractionOf(row) !== null ? (activeFractionOf(row) ?? 1) : null;
  // The part of the weights that has to sit in RAM, and the rest, which is read for every token and wants the card.
  const table = Math.min(weights, ramTableOf(row) * B.overhead);
  if (table > 0 && mem.ramTotal < B.tableMinRamGb)
    return {
      placements: [],
      why: `its ${round1(ramTableOf(row))} GB table stays in RAM and wants ${B.tableMinRamGb} GB of it`,
    };
  const layers = weights - table;
  const active = frac === null ? layers : layers * frac;
  const out = [];
  const whys = [];
  // The download of the row and, when it is not the fast model itself, of the fast model pulled beside it.
  const download = row.downloadGb + (env.extraDlGb && row.tag !== env.extraTag ? env.extraDlGb : 0);
  if (download * env.diskFactor > env.diskAvail + 1e-9)
    return { placements: [], why: "not enough free disk space" };
  const measured = num(env.measured?.[String(row.tag).toLowerCase()]);
  // What reads more for a word than a model this PC found too slow is slower still, whatever its estimate says.
  const slower = (env.tooSlow || []).find((s) => active >= s.active - 1e-9 && s.tag !== row.tag);
  if (slower && measured === null)
    return {
      placements: [],
      why: `${slower.tag} measured ${round1(slower.tokPerS)} tokens a second on this PC, and this model reads more for a word, under the floor`,
    };
  const keep = (p, where) => {
    p.tokPerS = Math.min(S.capTokPerS, p.tokPerS);
    const floor = S.floors[p.kind];
    if (p.tokPerS + 1e-9 < floor) {
      whys.push(`about ${round1(p.tokPerS)} tokens a second ${where} is under the ${floor} floor`);
      return;
    }
    if (measured !== null && measured + 1e-9 < floor) {
      whys.push(
        `measured ${round1(measured)} tokens a second on this PC, under the ${floor} floor`,
      );
      return;
    }
    out.push(p);
  };
  const cpuUsable = Math.max(0, mem.cpu.usableGb);
  // The cap of a slow processor stands for the work per token, so the table does not count against it.
  const capOk = env.cap.maxGb === null || row.downloadGb - ramTableOf(row) <= env.cap.maxGb + 1e-9;
  const bwC = cpuBandwidthOf(env.f, S, env.arm64Native);
  if (mem.gpu && (kinds.has("gpu") || kinds.has("hybrid"))) {
    const G = mem.gpu.usableGb;
    const bwG = gpuBandwidthOf(mem.gpu, S);
    const core = layers + kv + B.bufGpu;
    const tableFits = table <= cpuUsable + 1e-9;
    if (kinds.has("gpu") && tableFits && core + projector <= G + 1e-9) {
      keep(
        {
          kind: "gpu",
          tokPerS: bwG / active,
          gpuShare: 1,
          projectorOn: projector > 0 ? "gpu" : null,
          gpuNeedGb: core + projector,
          cpuNeedGb: table,
        },
        "on the card",
      );
    } else if (
      kinds.has("gpu") &&
      B.projectorOnCpu &&
      projector > 0 &&
      core <= G + 1e-9 &&
      projector + table <= cpuUsable
    ) {
      keep(
        {
          kind: "gpu",
          tokPerS: bwG / active,
          gpuShare: 1,
          projectorOn: "cpu",
          gpuNeedGb: core,
          cpuNeedGb: projector + table,
        },
        "on the card",
      );
    } else if (kinds.has("hybrid") && capOk) {
      const room = G - B.bufGpu - kv;
      // The card keeps a gigabyte of room for the window to grow into (`hybridSpareGb`): a split that fills the card to
      // the last megabyte would leave a 4k window.
      const spare = num(rules?.placement?.hybridSpareGb) ?? 1;
      if (frac !== null) {
        // A mixture of experts runs with `--n-cpu-moe all` (the runtime of this very plan): the card holds the
        // attention and shared tensors (`moeSharedShare` of the weights) plus the cache, every expert tensor sits in
        // RAM, and each token reads the shared part on the card and the active experts from RAM.
        const sharedShare = Math.min(1, num(rules?.placement?.moeSharedShare) ?? 0.08);
        const sharedW = weights * sharedShare;
        const cpuNeed = weights - sharedW + projector + B.bufCpu;
        if (room - spare < sharedW) whys.push("too little video memory for a split");
        else if (cpuNeed > cpuUsable + 1e-9)
          whys.push(
            `needs about ${round1(weights + kv + projector + B.bufGpu + B.bufCpu)} GB, ${round1(G + cpuUsable)} GB is usable over the card and RAM`,
          );
        else {
          const expertActive = Math.max(0, active - sharedW);
          keep(
            {
              kind: "hybrid",
              tokPerS: 1 / (sharedW / bwG + expertActive / bwC),
              gpuShare: sharedShare,
              projectorOn: projector > 0 ? "cpu" : null,
              gpuNeedGb: sharedW + kv + B.bufGpu,
              cpuNeedGb: cpuNeed,
            },
            "split over the card and RAM",
          );
        }
      } else {
        const minShare = num(rules?.placement?.hybridMinGpuShare) ?? 0.15;
        const gpuW = Math.min(layers, Math.max(0, room - spare));
        if (gpuW < minShare * layers) whys.push("too little video memory for a split");
        else {
          const cpuNeed = layers - gpuW + table + projector + B.bufCpu;
          if (cpuNeed > cpuUsable + 1e-9)
            whys.push(
              `needs about ${round1(weights + kv + projector + B.bufGpu + B.bufCpu)} GB, ${round1(G + cpuUsable)} GB is usable over the card and RAM`,
            );
          else {
            const share = gpuW / layers;
            keep(
              {
                kind: "hybrid",
                tokPerS: 1 / (active * (share / bwG + (1 - share) / bwC)),
                gpuShare: share,
                projectorOn: projector > 0 ? "cpu" : null,
                gpuNeedGb: gpuW + kv + B.bufGpu,
                cpuNeedGb: cpuNeed,
              },
              "split over the card and RAM",
            );
          }
        }
      }
    }
  }
  if (kinds.has("cpu") && capOk) {
    const need = weights + projector + kv + B.bufCpu;
    if (need > cpuUsable + 1e-9)
      whys.push(`needs about ${round1(need)} GB, ${round1(cpuUsable)} GB of RAM is usable`);
    else
      keep(
        {
          kind: "cpu",
          tokPerS: bwC / active,
          gpuShare: 0,
          projectorOn: projector > 0 ? "cpu" : null,
          gpuNeedGb: 0,
          cpuNeedGb: need,
        },
        "in RAM",
      );
  }
  for (const p of out) p.needGb = p.gpuNeedGb + p.cpuNeedGb;
  const why = whys.find((w) => /floor/.test(w)) || whys[0] || "does not fit this PC";
  return { placements: out, why };
}

const KIND_ORDER = { gpu: 0, hybrid: 1, cpu: 2 };
/** The preferred placement of a row: whole on the card, then split, then RAM (the estimate rises in that order). */
const bestPlacement = (list) =>
  [...list].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.tokPerS - a.tokPerS)[0] ||
  null;

/** A ranking number of a row: its quality times the factor of its quantisation (a Q8_0 build ranks above the same model in 4 bits). */
function rankOf(row, cfg) {
  const q = qualityOf(row.tag, cfg);
  if (q === null) return null;
  const f = isRecord(cfg?.rules?.rank?.quantFactor) ? cfg.rules.rank.quantFactor : {};
  return q * (num(f[row.quant]) ?? num(f.default) ?? 1);
}

/** Every model the planner may place: the best pin of every tier and its larger build (`upgrade` row), in table order. */
function catalogRows(cfg) {
  const rows = [];
  const tiers = [...cfg.tiers]
    .filter(isRecord)
    .sort(
      (a, b) =>
        num(a.minTotalGb) - num(b.minTotalGb) ||
        (a.device === "gpu" ? 0 : 1) - (b.device === "gpu" ? 0 : 1),
    );
  for (const tier of tiers) {
    const best = tierModels(tier, cfg).best;
    rows.push({ ...best, owner: tier.id, ownerDevice: tier.device });
    if (isRecord(tier.upgrade) && text(tier.upgrade.ollamaTag)) {
      const pin = tier.upgrade;
      rows.push({
        id: tier.id,
        device: tier.device,
        label: tier.label,
        capabilities: tier.capabilities,
        licence: tier.licence,
        contextK: tier.contextK,
        tag: pin.ollamaTag,
        downloadGb: pin.downloadGb,
        weightsGb: weightsOf({ gguf: pin.gguf, downloadGb: pin.downloadGb }),
        projectorGb: projectorGb(pin),
        kvKbPerToken: pin.kvKbPerToken ?? tier.kvKbPerToken,
        kvFixedGb: pin.kvFixedGb ?? 0,
        ramTableGb: ramTableOf(pin),
        moe: activeFractionOf({ tag: pin.ollamaTag }) !== null,
        quant: pin.quant ?? null,
        pin,
        owner: tier.id,
        ownerDevice: tier.device,
      });
    }
  }
  return rows;
}

/** Weights in GB (decimal, like a GGUF's bytes) of a model row: the pinned file's size, else the Ollama download size. */
function weightsOf(row) {
  const fromFile = fileSize(row?.gguf);
  return positive(row?.weightsGb) ?? (fromFile !== null ? fromFile / 1e9 : null) ?? row?.downloadGb;
}

/**
 * The vision projector of a pin in GB: a fixed F16 file that loads with the model (the Ollama tag and the llama.cpp
 * server carry it) and sits in the same memory, so it counts in the fit; the margin does not scale it (the margin
 * covers the key-value cache and compute buffers, which follow the weights).
 */
const projectorGb = (pin) => (fileSize(pin?.mmproj) ?? 0) / 1e9;

/**
 * The two model rows a tier names: `best` carries the tier's own fields (context, key-value figures, capabilities) and
 * `fast` the fields of its pin. A tier without pins (an older table) falls back to its `tag` and to the row the
 * table knows for `pair.fast`. Each row has `tag`, `downloadGb` (what Ollama pulls), `weightsGb` (what memory holds)
 * and `pin`.
 */
function tierModels(tier, cfg) {
  const fromPin = (pin, base) => ({
    ...base,
    tag: pin.ollamaTag,
    downloadGb: pin.downloadGb ?? base.downloadGb,
    weightsGb: weightsOf({ gguf: pin.gguf, downloadGb: pin.downloadGb ?? base.downloadGb }),
    projectorGb: projectorGb(pin),
    ...(pin.kvKbPerToken ? { kvKbPerToken: pin.kvKbPerToken } : {}),
    ...(num(pin.kvFixedGb) !== null ? { kvFixedGb: pin.kvFixedGb } : {}),
    ramTableGb: ramTableOf(pin),
    quant: pin.quant ?? null,
    pin,
  });
  const best = isRecord(tier.bestPin) ? fromPin(tier.bestPin, tier) : tier;
  let fast = null;
  if (isRecord(tier.fastPin))
    fast = fromPin(tier.fastPin, {
      id: tier.id,
      device: tier.device,
      label: tier.label,
      capabilities: tier.capabilities,
      licence: tier.licence,
      contextK: tier.fastPin.contextK ?? 256,
    });
  else if (text(tier.pair?.fast) && tier.pair.fast !== best.tag) {
    const row = knownRows(cfg).get(tier.pair.fast.toLowerCase());
    if (row && row.downloadGb > 0) fast = { ...row, tag: tier.pair.fast };
  }
  return { best, fast };
}

const skipTextOf = (cfg, key) => {
  const own = cfg?.skipReasons?.[key];
  if (typeof own === "string") return own;
  const shipped = isRecord(cfg) && cfg.skipReasons === undefined ? loadTiers({}) : null;
  return typeof shipped?.skipReasons?.[key] === "string" ? shipped.skipReasons[key] : "";
};

/**
 * The exact skip text (`skipReasons` of config/chat-tiers.json) of a PC whose graphics part cannot run a chat model,
 * or "" when a usable card is there. CPU-only is exactly `no GPU available`; the variants name the cause. Reads TOTAL
 * facts only; the hardware fields it tolerates (`vm`, `hybrid`, `gpu.vramSource`) may be absent.
 */
function gpuSkipReason(f, view, cfg) {
  const t = (key) => skipTextOf(cfg, key) || (key === "noGpu" ? "no GPU available" : "");
  const rules = cfg?.rules || {};
  const card = view.nvidia;
  const hybrid = isRecord(f.hybrid) ? f.hybrid : null;
  if (!card && !view.vulkanChat) {
    if (
      hybrid &&
      hybrid.integrated === true &&
      hybrid.discrete === true &&
      hybrid.discreteVisible === false
    )
      return t("discreteHidden");
    if (isRecord(f.vm) && f.vm.isVirtual === true) return t("virtualMachine");
    if (view.rows.length === 0) return t("noGpu");
    if (view.real.length === 0) return t("integratedOnly");
    // A dedicated AMD or Intel card is there but only the capped 32-bit figure was read: not measured, not absent.
    if (
      view.real.some(
        (g) =>
          (g.vendor === "amd" || g.vendor === "intel") &&
          g.vramCapped === true &&
          g.unifiedMemory !== true,
      )
    )
      return t("vramNotMeasured");
    return t("noGpu");
  }
  if (card) {
    const vulkanUsable =
      view.vulkanChat &&
      f.vulkan === true &&
      view.vulkanChat.vramGb >= (num(rules.vulkanGpuMinTotalGb) ?? 6);
    const why = cudaSkipReason(f, card, rules, t);
    // The largest usable card runs the chat model: another vendor's card makes the NVIDIA reason moot.
    return why && vulkanUsable ? "" : why;
  }
  if (view.vulkanChat.vramGb < (num(rules.vulkanGpuMinTotalGb) ?? 6))
    return t(view.vulkanChat.vendor === "intel" ? "intelNeedsSixGb" : "amdNeedsSixGb");
  return f.vulkan !== true ? t("noGpu") : "";
}

/** The skip text of an NVIDIA card that cannot run a chat model, or "" when it can. */
function cudaSkipReason(f, card, rules, t) {
  const minCc = num(rules.ollamaMinComputeCap) ?? 5;
  const legacyCc = num(rules.ollamaLegacyCcMax) ?? 6.2;
  const cc = num(card.computeCap);
  if (!(positive(card.vramGb) > 0) || card.vramSource === "wmi-capped") return t("vramNotMeasured");
  if (cc !== null && cc < minCc) return t("belowFloor");
  if (versionAtLeast(card.driver, rules.ollamaMinDriver ?? "550") === false) return t("belowFloor");
  if (
    cc !== null &&
    cc <= legacyCc &&
    versionAtLeast(card.driver, rules.ollamaMinDriverLegacyCc ?? "570") === false
  )
    return t("pascalDriver");
  if (card.vramGb < (num(rules.gpuMinTotalGb) ?? 3.5)) return t("underVram");
  const driver = require("./llama-runtime.cjs").nvidiaDriverState(card, f);
  if (f.cudaReady !== true || driver.state === "below-floor") {
    // One cause each: a missing driver and a driver below the CUDA 12 floor are named, never "no GPU".
    if (driver.state === "absent" || driver.state === "below-floor")
      return `${driver.reason}, so the card is not used for chat`;
    return t(NO_SMI_SOURCES.has(card.vramSource) ? "smiSilent" : "belowFloor");
  }
  return "";
}

/**
 * The exact skip text of every GPU item (CUDA libraries, a GPU llama.cpp build, GPU ONNX Runtime, the training brain
 * kit) on a PC with no discrete graphics part at all, or "" when this PC has a card (an item then keeps its own, more
 * specific reason). Read from `skipReasons` of config/chat-tiers.json.
 */
function noGpuText(f, view, deps = {}) {
  if (view.nvidia || view.vulkanChat) return "";
  if (view.real.length > 0 && !(isRecord(f.vm) && f.vm.isVirtual === true)) return "";
  return gpuSkipReason(f, view, loadTiers(deps) || {});
}

/** The notes `chatModelFor` returns for one alternative: fits where the chat model runs, fits only as a split, or does not fit. */
function judgeAlternatives(tier, mem, device, rules, diskAvail) {
  const B = budgetOf(rules);
  const usable =
    device === "gpu"
      ? mem.gpu.usableGb
      : device === "hybrid"
        ? mem.gpu.usableGb + Math.max(0, mem.cpu.usableGb)
        : mem.cpu.usableGb;
  const diskFactor = num(rules.diskFactor) ?? 1.3;
  const fit = [];
  const rejected = [];
  for (const alt of Array.isArray(tier.alternatives) ? tier.alternatives : []) {
    // The table of a Gemma 4 E build stays in RAM, so it never counts against the card.
    const inPool = alt.downloadGb - (device === "gpu" ? ramTableOf(alt) : 0);
    const need = inPool * B.overhead + (device === "cpu" ? B.bufCpu : B.bufGpu);
    const row = {
      tag: alt.tag,
      downloadGb: alt.downloadGb,
      ...(alt.note ? { note: alt.note } : {}),
      ...(alt.textOnly ? { textOnly: true } : {}),
    };
    if (alt.downloadGb * diskFactor > diskAvail)
      rejected.push({ tag: alt.tag, reason: "not enough free disk space" });
    else if (need <= usable) fit.push(row);
    else if (alt.moe === true && device === "gpu" && need <= usable + Math.max(0, mem.cpu.usableGb))
      fit.push({
        ...row,
        split: true,
        note: `${alt.note ? alt.note + "; " : ""}fits only split between the card and RAM`,
      });
    else
      rejected.push({
        tag: alt.tag,
        reason:
          alt.needsSplit === true
            ? "it would spill to the CPU, and a dense model that spills is several times slower"
            : `needs about ${round1(need)} GB, ${round1(usable)} GB is usable`,
      });
  }
  return { alternatives: fit, rejectedAlternatives: rejected };
}

/** The window cap of RAM: 16k, 32k from 32 GB of RAM, 64k from 48 GB (`numCtx.cpuCapByRamGb`), because the processor reads the prompt slowly. */
function cpuCtxCap(ramTotal, n) {
  let cap = 16384;
  const rows = (Array.isArray(n.cpuCapByRamGb) ? n.cpuCapByRamGb : [])
    .filter((r) => Array.isArray(r) && num(r[0]) !== null && num(r[1]) !== null)
    .sort((a, b) => a[0] - b[0]);
  for (const [ram, c] of rows) if (ramTotal >= ram) cap = c;
  return cap;
}

/**
 * The context window (num_ctx) that fits: the fit window plus the largest ladder step within half of the memory left
 * after the model's need (one token of key-value cache costs the row's `kvKbPerToken`), within the model's native
 * context and the cap of where it runs (a card: `gpuCap`; RAM or a split: `cpuCapByRamGb` by the PC's total RAM, as the
 * processor reads the prompt slowly). A PC under 9 GB of RAM gets 4k and under 15 GB 8k through that table. The
 * ladder's first step is the floor. `spareGb` is what is left after the row's need at the fit window.
 */
function numCtxFor(row, mem, kind, spareGb, rules) {
  const n = isRecord(rules.numCtx) ? rules.numCtx : {};
  const B = budgetOf(rules);
  const ladder = (Array.isArray(n.ladder) ? n.ladder : [2048, 4096, 8192, 16384, 32768, 65536])
    .filter((v) => Number.isInteger(v) && v > 0)
    .sort((a, b) => a - b);
  const kv = positive(row.kvKbPerToken) ?? positive(n.defaultKvKbPerToken) ?? 64;
  const share = num(n.spareShare) ?? 0.5;
  let limit = B.fitCtx + Math.floor((Math.max(0, spareGb) * share * 1024 * 1024) / kv);
  limit = Math.min(
    limit,
    positive(row.contextK) ? row.contextK * 1024 : Infinity,
    kind === "gpu" ? (num(n.gpuCap) ?? Infinity) : cpuCtxCap(mem.ramTotal, n),
  );
  let pick = ladder[0];
  for (const rung of ladder) if (rung <= limit) pick = rung;
  return pick;
}

/** The terms of config/chat-tiers.json `rules.voiceBrain`, each with the default a table without them gets. */
function voiceRulesOf(rules) {
  const v = isRecord(rules?.voiceBrain) ? rules.voiceBrain : {};
  const by = (table, defaults) =>
    Object.fromEntries(
      Object.entries(defaults).map(([k, d]) => [k, num(isRecord(table) ? table[k] : null) ?? d]),
    );
  return {
    ctx: positive(v.ctx) ?? 8192,
    displayGb: num(v.displayGb) ?? 0.7,
    displayShare: num(v.displayShare) ?? 0.06,
    // the ear of a card by its total memory: nothing where the brain needs the card and the ear runs on the processor
    earFor: (totalGb) => {
      const steps = Array.isArray(v.earVramGb) ? v.earVramGb : [[0, num(v.earVramGb) ?? 2.2]];
      return steps.reduce((gb, [from, need]) => (totalGb >= from ? need : gb), 0);
    },
    floors: by(v.minTokPerS, { gpu: 20, hybrid: 15, cpu: 10 }),
    quickCpu: num(v.quickInRam?.tokPerS) ?? 0,
    quickRatio: num(v.quickInRam?.ratio) ?? 1.5,
    quickMinShare: num(v.quickInRam?.minQualityShare) ?? 0.5,
    oneModelRatio: num(v.oneModelRatio) ?? 0.6,
    promptTokens: positive(v.promptTokens) ?? 250,
    prefill: by(v.prefillFactor, { gpu: 30, hybrid: 15, cpu: 5 }),
    slowFirstWordMs: positive(v.slowFirstWordMs) ?? 3000,
  };
}

/** The terms of config/chat-tiers.json `rules.everyday`; a table without them never moves an answer off the best model. */
function everydayRulesOf(rules) {
  const e = isRecord(rules?.everyday) ? rules.everyday : {};
  return {
    comfort: num(e.comfortTokPerS) ?? 0,
    minShare: num(e.minQualityShare) ?? 1,
    minWorth: num(e.minWorth) ?? 1,
    minWholeShare: num(e.minWholeShare) ?? Infinity,
  };
}

/**
 * Installed models the table does not list but knows by family and size (an older qwen3:4b): judged like a row of the
 * table, so a PC keeps using the better model it already has. They stand in for a planned one and are never planned.
 */
function heldRowsOf(installed, cfg) {
  const { rows } = voiceRowsOf(cfg);
  const listed = new Set(rows.map((r) => String(r.row.tag).toLowerCase()));
  // A name without a size (a list that only knows tags) is weighed as a 4-bit build of its parameter count.
  const guess = (tag) => {
    const billions = /(?:^|[:-])e?(\d+(?:\.\d+)?)b(?:-|$)/.exec(tag);
    return billions ? Number(billions[1]) * 0.65 : 0;
  };
  const out = [];
  for (const m of normalizeInstalled(installed, cfg)) {
    const quality = listed.has(m.tag) ? null : qualityOf(m.tag, cfg);
    const size = m.weightsGb > 0 ? m.weightsGb : guess(m.tag);
    if (quality === null || !(size > 0)) continue;
    out.push({
      row: {
        tag: m.tag,
        downloadGb: size,
        weightsGb: size,
        projectorGb: 0,
        moe: activeFractionOf({ tag: m.tag }) !== null,
      },
      quality,
    });
  }
  return out;
}

/** The rows a spoken turn may use, once per table: every pinned model, then the table's alternatives (never planned). */
const voiceRowsMemo = new WeakMap();
function voiceRowsOf(cfg) {
  const known = voiceRowsMemo.get(cfg);
  if (known) return known;
  const fastRows = cfg.tiers.map((t) => tierModels(t, cfg).fast).filter(Boolean);
  const catalog = [...catalogRows(cfg), ...fastRows];
  const pinned = new Set(catalog.map((r) => r.tag));
  const seen = new Set();
  const rows = [];
  for (const row of [...catalog, ...knownRows(cfg).values()]) {
    const quality = qualityOf(row.tag, cfg);
    if (seen.has(row.tag) || quality === null || !(num(row.downloadGb) > 0)) continue;
    seen.add(row.tag);
    rows.push({ row, quality });
  }
  const out = { rows, fastRows, pinned };
  voiceRowsMemo.set(cfg, out);
  return out;
}

/**
 * The brain of spoken turns on this PC: `{ pick, order }`, or null when no row of the table can speak here. `pick` is
 * the model setup plans, `order` every row that passes the same rule, best first and ending with the light models, so an
 * install that never fetched the pick speaks with the best one it has instead of loading nothing (the router, the
 * warm-up and the kernel walk it). Each is `{ tag, device, tokPerS, firstWordMs, numCtx, gpuShare }`.
 * The rule and its numbers stand in config/chat-tiers.json `rules.voiceBrain`. `env` is chatModelFor's; `best` its winner
 * (`{ row, at }`) or null; `earGb` the video memory the live ear takes (measured or planned), undefined when unknown.
 */
function voiceBrainFor(
  env,
  cfg,
  { best = null, light = null, earGb, pairFits = () => true, held = [] } = {},
) {
  const V = voiceRulesOf(env.rules);
  const { mem } = env;
  const ear = num(earGb) ?? V.earFor(mem.gpu?.totalGb ?? 0);
  const card = mem.gpu
    ? {
        ...mem.gpu,
        usableGb: Math.max(
          0,
          mem.gpu.totalGb - Math.max(V.displayGb, V.displayShare * mem.gpu.totalGb) - ear,
        ),
      }
    : null;
  const voiceEnv = {
    ...env,
    mem: { ...mem, gpu: card },
    // the window is the voice's own, the projector sits where Ollama puts it (with the model), no room is kept to grow
    B: { ...env.B, fitCtx: V.ctx, projectorOnCpu: false },
    S: { ...env.S, floors: { gpu: 0, hybrid: 0, cpu: 0 } },
    rules: { ...env.rules, placement: { ...env.rules?.placement, hybridSpareGb: 0 } },
    diskAvail: Infinity,
    extraDlGb: 0,
  };
  const kinds = card ? new Set(["gpu", "hybrid", "cpu"]) : new Set(["cpu"]);
  const bwG = card ? gpuBandwidthOf(card, env.S) : 0;
  const bwC = cpuBandwidthOf(env.f, env.S, env.arm64Native);
  const moeOf = (row) => row.moe === true || activeFractionOf(row) !== null;
  const firstWordMs = (row, at) => {
    const active = workOf(row) * env.B.overhead * (activeFractionOf(row) ?? 1);
    const s =
      at.kind === "gpu"
        ? active / bwG / V.prefill.gpu
        : at.kind === "cpu"
          ? active / bwC / V.prefill.cpu
          : active *
            (at.gpuShare / bwG / V.prefill.gpu + (1 - at.gpuShare) / bwC / V.prefill.hybrid);
    return Math.round((V.promptTokens * s + 1 / at.tokPerS) * 1000);
  };
  // Where a row speaks from, best first: whole on the card (0), a dense model with the rest in RAM (1), RAM alone (2).
  // The first word counts more than the bigger model.
  const judge = (row, ratio = 1) => {
    const list = placementsOf(row, voiceEnv, kinds).placements;
    let found = null;
    for (const at of list) {
      if (at.tokPerS + 1e-9 < V.floors[at.kind] * ratio) continue;
      // A mixture whose experts sit in RAM reads its prompt there: a small model answers much sooner.
      if (at.kind !== "gpu" && moeOf(row)) continue;
      const group = KIND_ORDER[at.kind];
      if (!found || group < found.group) found = { group, at };
    }
    return found;
  };
  const rowOf = (row, verdict) => ({
    tag: row.tag,
    device: verdict.at.kind,
    tokPerS: round1(verdict.at.tokPerS),
    firstWordMs: firstWordMs(row, verdict.at),
    numCtx: Math.min(
      V.ctx,
      verdict.at.kind === "gpu"
        ? V.ctx
        : cpuCtxCap(mem.ramTotal, isRecord(env.rules?.numCtx) ? env.rules.numCtx : {}),
    ),
    gpuShare: Math.round(verdict.at.gpuShare * 100) / 100,
  });

  const { rows, fastRows, pinned } = voiceRowsOf(cfg);
  const found = [];
  for (const { row, quality } of [...rows, ...held]) {
    const verdict = judge(row);
    if (verdict) found.push({ row, quality, verdict });
  }
  found.sort(
    (a, b) =>
      a.verdict.group - b.verdict.group ||
      b.quality - a.quality ||
      KIND_ORDER[a.verdict.at.kind] - KIND_ORDER[b.verdict.at.kind] ||
      // the light model the tier already names before a second build of the same one
      Number(b.row.tag === light?.tag) - Number(a.row.tag === light?.tag) ||
      a.row.downloadGb - b.row.downloadGb ||
      a.row.tag.localeCompare(b.row.tag),
  );
  const mayPlan = (x) => pinned.has(x.row.tag) && pairFits(x.row);
  let top = found.find(mayPlan) || null;
  // RAM alone: a slow brain gives way to one at a talking pace that is clearly faster and at least half as strong.
  if (top && top.verdict.at.kind === "cpu" && top.verdict.at.tokPerS < V.quickCpu) {
    const slow = top;
    const quick = found.find(
      (x) =>
        mayPlan(x) &&
        x.verdict.at.tokPerS >= V.quickCpu &&
        x.verdict.at.tokPerS >= slow.verdict.at.tokPerS * V.quickRatio &&
        x.quality >= slow.quality * V.quickMinShare - 1e-9,
    );
    if (quick) {
      top = quick;
      found.splice(found.indexOf(quick), 1);
      found.unshift(quick);
    }
  }
  // One model for chat and voice when the best one can speak: no second download, no reload between the two. Whole on the
  // card it may be the better model, else only another build of the same one.
  const bestQuality = best ? (qualityOf(best.row.tag, cfg) ?? -1) : -1;
  if (top && best && best.row.tag !== top.row.tag && bestQuality >= top.quality) {
    const verdict = judge(best.row, V.oneModelRatio);
    if (
      verdict &&
      (bestQuality === top.quality ? verdict.group <= top.verdict.group : !verdict.group)
    )
      top = { row: best.row, quality: bestQuality, verdict };
  }
  const order = found.map((x) => rowOf(x.row, x.verdict));
  // The light models close the list whatever their estimate: a slow voice beats none.
  const lightest = [light, ...fastRows].filter(Boolean);
  for (const row of [...lightest].sort((a, b) => b.downloadGb - a.downloadGb)) {
    if (order.some((o) => o.tag === row.tag)) continue;
    const at = bestPlacement(placementsOf(row, voiceEnv, kinds).placements);
    if (at) order.push(rowOf(row, { at }));
  }
  // Nothing passes: the light model, another one the disk still holds, or the best model where the chat places it.
  const byTag = new Map([...rows.map((x) => x.row), ...lightest].map((row) => [row.tag, row]));
  const spare = (o) => pinned.has(o.tag) && pairFits(byTag.get(o.tag));
  const pick = top
    ? rowOf(top.row, top.verdict)
    : order.find((o) => o.tag === light?.tag && spare(o)) ||
      order.find(spare) ||
      (best?.at ? rowOf(best.row, { at: best.at }) : null);
  if (!pick) return null;
  return {
    pick,
    row: top?.row || byTag.get(pick.tag) || null,
    order: [pick, ...order.filter((o) => o.tag !== pick.tag)],
    slowFirstWordMs: V.slowFirstWordMs,
    roomGb: card ? card.usableGb : null,
  };
}

const WHERE = { gpu: "GPU", hybrid: "GPU+CPU", cpu: "CPU" };

/**
 * The chat models of this PC from the ONE tier table (`config/chat-tiers.json`), by TOTAL memory only: the PC is
 * checked first and gets the best chat setup it can run well. `{ tag, tier, fastModel, bestModel, fastPin, bestPin,
 * speedGate, reason, placement, runtime, chosen, decisions, ... }` (tag is null when no model fits).
 *   tier        the class of this PC (the highest tier whose best model runs WHOLE on the card, or in RAM on a PC
 *               without a usable card); it names the `fast` model and the whole-device baseline
 *   best        every pinned model is then tried whole on the card, split between the card and RAM (a hybrid) and in
 *               RAM (`placementsOf`): memory must fit (rules.budget) and the estimated speed must reach the floor of
 *               its placement (rules.speed); the best-ranked placement wins (`rankOf`), a whole-card placement over a
 *               split of the same rank. More RAM or disk never yields a worse pick; more video memory does not either, with one deliberate exception: the Q8_0 sibling rule below keeps a larger quantisation only at half the speed of the winner on the same kind of placement, so a card that turns a CPU Q8_0 into a slow split can land on the faster 4-bit build.
 *   decisions   `[{ id, role: "chat", reason }]` what was not chosen and why (a quiet record, never printed as an offer)
 *   chosen      `[{ role, pick, where: "GPU" | "CPU" | "GPU+CPU", sizeBytes, note }]`
 * When no model's weights fit but a tier's light model does, the PC gets that one model. A PC with a card that fits
 * no tier is planned on the CPU. `options.tiers` overrides the table, `options.diskReserveGb` is disk other downloads
 * of the same setup already take (before the 1.3 factor), `options.measured` is `{ tag: tokensPerSecond }` measured on
 * this PC (a model measured under the floor of its placement is not placed again), `options.speechBudgetGb` stands in
 * for the voice plan's RAM budget, `options.installedModels` are the models Ollama holds (they only join the lists of
 * stand-ins, `chatOrder` and `voiceBrain.order`; the pick is the table's). Free memory only adds `warn`.
 */
function chatModelFor(facts, options = {}) {
  const f = isRecord(facts) ? facts : {};
  const cfg = loadTiers(options);
  if (!cfg)
    return {
      tag: null,
      reason: "the chat tier table (config/chat-tiers.json) could not be read",
      alternatives: [],
      rejectedAlternatives: [],
      needs: null,
      device: null,
      numCtx: null,
      voice: null,
      decisions: [],
      chosen: [],
    };
  const rules = cfg.rules || {};
  const view = gpuView(f);
  const mem = memoryFor(f, cfg, view, options);
  const arm64Native = options.arm64Native ?? arm64NativeOf(f, options);
  const cap = cpuCapFor(f, rules, arm64Native);
  const diskFactor = num(rules.diskFactor) ?? 1.3;
  // Ollama writes its models to its own store (OLLAMA_MODELS or the user profile), often another drive than the
  // model folder: when that drive's free space was measured it, not the model drive, gates the chat pull.
  const storeFree = [f.disk?.ollamaStoreFreeGb, f.ollamaStoreFreeGb]
    .map(num)
    .find((n) => n !== null && n >= 0);
  const diskFree = storeFree ?? positive(f.diskFreeGb);
  const diskAvail =
    diskFree === null
      ? Infinity
      : diskFree - (num(rules.diskReserveGb) ?? 1) - Math.max(0, num(options.diskReserveGb) ?? 0);
  const B = budgetOf(rules);
  const S = speedOf(rules);
  const env = {
    mem,
    rules,
    B,
    S,
    cap,
    diskAvail,
    diskFactor,
    f,
    arm64Native,
    measured: isRecord(options.measured) ? options.measured : null,
  };
  env.tooSlow = catalogRows(cfg)
    .map((row) => ({
      tag: row.tag,
      tokPerS: num(env.measured?.[String(row.tag).toLowerCase()]),
      active: workOf(row) * B.overhead * (activeFractionOf(row) ?? 1),
    }))
    .filter((r) => r.tokPerS !== null && r.tokPerS < (mem.gpu ? S.floors.gpu : S.floors.cpu));
  const classKinds = (device) => new Set([device]);
  const place = (row, kinds, over) => placementsOf(row, over ? { ...env, ...over } : env, kinds);
  const byDevice = (device) =>
    cfg.tiers
      .filter((t) => isRecord(t) && t.device === device)
      .sort((a, b) => num(b.minTotalGb) - num(a.minTotalGb) || b.downloadGb - a.downloadGb);
  // The class of this PC: the highest tier whose best model runs whole on the device; else the highest whose light
  // model does (a one-model PC).
  const pickTier = (device, total) => {
    const kinds = classKinds(device);
    const rows = byDevice(device)
      .filter((t) => total >= t.minTotalGb)
      .map((tier) => {
        const { best, fast } = tierModels(tier, cfg);
        const bestAt = bestPlacement(place(best, kinds).placements);
        const fastAt = fast ? bestPlacement(place(fast, kinds).placements) : null;
        return {
          tier,
          best,
          fast,
          bestAt,
          fastAt,
          bestFits: Boolean(bestAt),
          fastFits: Boolean(fastAt),
        };
      });
    return rows.find((r) => r.bestFits) || rows.find((r) => r.fastFits) || null;
  };

  let picked = null;
  let classDevice = null;
  let gpuNote = "";
  if (mem.gpu) {
    picked = pickTier("gpu", mem.gpu.totalGb);
    classDevice = picked ? "gpu" : null;
    if (!picked) {
      picked = pickTier("cpu", mem.ramTotal);
      if (picked) {
        classDevice = "cpu";
        gpuNote = `the card's usable video memory (${round1(mem.gpu.usableGb)} GB) is too small for a model worth running on it alone, so the processor and RAM carry it`;
      }
    }
  } else {
    picked = pickTier("cpu", mem.ramTotal);
    classDevice = picked ? "cpu" : null;
  }
  const skipReason = mem.gpu ? "" : gpuSkipReason(f, view, cfg);
  // hardware.cjs facts carry `npu` as a boolean and the device as `npuDevice: { present, name }`; a plain facts row may give either.
  const npuNote =
    f.npuDevice?.present === true || f.npu === true || (isRecord(f.npu) && f.npu.present === true)
      ? [skipTextOf(cfg, "npu")]
      : [];

  // The fast model is pulled beside the best one: its download counts against the disk of every candidate.
  // On a tight disk the best model comes before the fast one: when the pair does not fit the free space, the best model
  // stands alone (it is its own fast model), so a card never costs the PC the better model of a smaller PC.
  if (
    picked?.fast &&
    picked.fastFits &&
    picked.bestFits &&
    (num(picked.best.downloadGb) ?? 0) * diskFactor <= diskAvail + 1e-9 &&
    ((num(picked.best.downloadGb) ?? 0) + (num(picked.fast.downloadGb) ?? 0)) * diskFactor >
      diskAvail + 1e-9
  )
    picked = { ...picked, fastFits: false, fastAt: null };
  if (picked?.fast && picked.fastFits) {
    env.extraDlGb = num(picked.fast.downloadGb) ?? 0;
    env.extraTag = picked.fast.tag;
  }
  // Every pinned model, placed on the best device it runs well on.
  const kinds = mem.gpu ? new Set(["gpu", "hybrid", "cpu"]) : new Set(["cpu"]);
  const evaluate = (over) => {
    const found = [];
    const missed = [];
    for (const row of catalogRows(cfg)) {
      const verdict = place(row, kinds, over);
      const at = bestPlacement(verdict.placements);
      const quality = qualityOf(row.tag, cfg) ?? -1;
      const rank = rankOf(row, cfg) ?? -1;
      if (at) found.push({ row, at, quality, rank });
      else missed.push({ row, why: verdict.why, quality, rank });
    }
    return { found, missed };
  };
  let { found: fits, missed: misses } = evaluate(undefined);
  // On a tight disk the fast model is pulled beside the best one only when the pair fits: a better model that fits alone
  // (the fast model is then its own fast model) beats the pair, so a card whose tier names a bigger fast model never costs
  // the PC the better model of a PC without one.
  if (env.extraDlGb) {
    const alone = evaluate({ extraDlGb: 0, extraTag: null });
    const bestQuality = (list) => list.reduce((m, x) => Math.max(m, x.quality), -1);
    if (bestQuality(alone.found) > bestQuality(fits)) {
      fits = alone.found;
      misses = alone.missed;
      picked = { ...picked, fastFits: false, fastAt: null };
      env.extraDlGb = 0;
      env.extraTag = null;
    }
  }
  const classBestTag = picked ? picked.best.tag : null;
  fits.sort(
    (a, b) =>
      b.quality - a.quality ||
      KIND_ORDER[a.at.kind] - KIND_ORDER[b.at.kind] ||
      Number(b.row.tag === classBestTag) - Number(a.row.tag === classBestTag) ||
      Number(b.row.ownerDevice === (b.at.kind === "cpu" ? "cpu" : "gpu")) -
        Number(a.row.ownerDevice === (a.at.kind === "cpu" ? "cpu" : "gpu")) ||
      b.at.tokPerS - a.at.tokPerS ||
      a.row.downloadGb - b.row.downloadGb,
  );

  const memoryLine = (usable, kind) => `${round1(usable)} GB of ${kind} usable`;
  const poolOf = (kind) =>
    kind === "gpu"
      ? mem.gpu.usableGb
      : kind === "hybrid"
        ? mem.gpu.usableGb + Math.max(0, mem.cpu.usableGb)
        : Math.max(0, mem.cpu.usableGb);
  // A larger quantisation of the winning model (Q8_0 over 4 bits) is taken only when it keeps at least half the speed
  // on the same kind of placement: leaving the card to fit more bits is never worth it.
  const worthInstead = (terms, best, bestAt, other, otherAt) => {
    const share = (qualityOf(other.tag, cfg) ?? 0) / (qualityOf(best.tag, cfg) || Infinity);
    return (
      other.tag !== best.tag &&
      bestAt.tokPerS < terms.comfort &&
      share >= terms.minShare - 1e-9 &&
      share * (otherAt.tokPerS / bestAt.tokPerS) >= terms.minWorth
    );
  };
  // A PC that has already measured a model under its floor proves the estimates too hopeful: no larger build is added then.
  const measuredSlow = misses.some((m) => /measured .* tokens a second/.test(String(m.why)));
  const withSibling = (win) =>
    measuredSlow
      ? win
      : fits
          .filter(
            (x) =>
              x.quality === win.quality &&
              x.at.kind === win.at.kind &&
              x.rank > win.rank &&
              x.at.tokPerS >= win.at.tokPerS * 0.5,
          )
          .sort((a, b) => b.rank - a.rank)[0] || win;
  // A CPU-only PC below the RAM floor (8 GB) plans no chat model: the one below-floor notice. (A whole plan below the floor,
  // with or without a card and with the Windows build, is stopped in `stopAtFloor`.)
  const floorStop = mem.gpu
    ? null
    : thresholds.floorCheck({ ramGb: mem.ramTotal, ramInstalledGb: f.ramInstalledGb });
  const belowFloor = floorStop !== null && !floorStop.supported;
  // A model that would leave the card idle and crawl in RAM gives way to one that uses the card, and one that is split and
  // slow gives way to one nearly as good that sits on the card whole.
  const E = everydayRulesOf(rules);
  const onCard = (win, among) =>
    (mem.gpu &&
      win.at.kind !== "gpu" &&
      among.find(
        (x) =>
          KIND_ORDER[x.at.kind] < KIND_ORDER[win.at.kind] &&
          (win.at.kind === "cpu" || x.quality >= win.quality * E.minWholeShare) &&
          worthInstead(E, win.row, win.at, x.row, x.at),
      )) ||
    win;
  const held = heldRowsOf(options.installedModels, cfg);
  // The ear is counted on every card that carries it, whether its libraries are already there or not, so setup, the app and
  // a PC that gains them later plan one and the same brain. Through Vulkan, and on a card the brain needs for itself, the
  // ear runs on the processor: a figure measured there before changes nothing.
  const plannedEar = mem.gpu?.backend === "cuda" ? voiceRulesOf(rules).earFor(mem.gpu.totalGb) : 0;
  const earGb = plannedEar > 0 ? (num(options.earVramGb) ?? plannedEar) : 0;
  const pairDisk = (row, other) =>
    ((num(row.downloadGb) ?? 0) + (num(other.downloadGb) ?? 0)) * diskFactor <= diskAvail + 1e-9;
  // A mixture split between the card and RAM reads its prompt in RAM, so it never writes the ordinary answers. It takes
  // the hard work beside ONE everyday model that speaks and writes; where speaking and writing are two models already, it
  // would be a third download and the best dense model stays.
  let besideMixture = null; // the dense model that speaks and writes beside such a mixture is judged as the best one
  // Without a card a model that writes slower than any card must gives way the same way, unless the voice brain is good
  // enough beside it to write the ordinary answers.
  const inRam = (win) => {
    if (win.at.tokPerS >= S.floors.gpu) return win;
    const speaks = voiceBrainFor(env, cfg, { best: win, light: win.row, held, earGb });
    if (speaks?.row && worthInstead(E, win.row, win.at, speaks.row, speaks.pick)) return win;
    return fits.find((x) => worthInstead(E, win.row, win.at, x.row, x.at)) || win;
  };
  const pickBest = () => {
    if (!mem.gpu) return inRam(fits[0]);
    const top = onCard(fits[0], fits);
    const splitMoe = (x) =>
      x.at.kind !== "gpu" && (x.row.moe === true || activeFractionOf(x.row) !== null);
    if (!splitMoe(top)) return top;
    const dense = fits.filter((x) => !splitMoe(x));
    if (!dense.length) return top;
    const best = withSibling(onCard(dense[0], dense));
    const speaks = voiceBrainFor(env, cfg, { best, light: best.row, held, earGb });
    const one =
      speaks?.row &&
      (speaks.pick.tag === best.row.tag ||
        worthInstead(E, best.row, best.at, speaks.row, speaks.pick)) &&
      pairDisk(speaks.row, top.row);
    if (one) besideMixture = best;
    return one ? top : best;
  };
  const winner = fits[0] && !belowFloor ? withSibling(pickBest()) : null;
  // No best model reaches the speed floor (a weak processor): the lightest `fast` model of the table stands alone.
  const lightLone = () => {
    const floorTier = cfg.tiers.find((t) => t.device === "cpu") || cfg.tiers[0];
    for (const t of [...cfg.tiers].sort((x, y) => x.downloadGb - y.downloadGb)) {
      const fast = tierModels(t, cfg).fast;
      const fastAt = fast ? bestPlacement(place(fast, kinds).placements) : null;
      if (fastAt)
        return {
          tier: picked?.tier || floorTier,
          best: tierModels(floorTier, cfg).best,
          fast,
          bestAt: null,
          fastAt,
          bestFits: false,
          fastFits: true,
        };
    }
    return null;
  };
  const lone = !winner && !belowFloor ? (picked && picked.fastFits ? picked : lightLone()) : null;
  if (!winner && !lone) {
    const smallest = [...cfg.tiers].sort((a, b) => a.downloadGb - b.downloadGb)[0];
    const lightest = smallest
      ? tierModels(smallest, cfg).fast || tierModels(smallest, cfg).best
      : null;
    const diskBlocked = lightest && lightest.downloadGb * diskFactor > diskAvail;
    return {
      tag: null,
      diskBlocked: Boolean(diskBlocked) && !belowFloor,
      reason: belowFloor
        ? floorStop.text
        : diskBlocked
          ? `not enough free disk space for even the smallest chat model (${lightest.tag}, ${lightest.downloadGb} GB); free some space, then run setup again`
          : `no local chat model fits: ${mem.gpu ? memoryLine(mem.gpu.usableGb, "video memory") : memoryLine(mem.cpu.usableGb, "RAM")}; FRIDAY uses a cloud model or the extractive answer here`,
      alternatives: [],
      rejectedAlternatives: [],
      needs: null,
      device: null,
      backend: null,
      numCtx: null,
      voice: null,
      gpuSkipReason: skipReason || null,
      decisions: [],
      chosen: [],
      memory: {
        mode: mem.gpu ? "gpu" : "cpu",
        usableGb: round1(mem.gpu ? mem.gpu.usableGb : mem.cpu.usableGb),
      },
      notes: [
        ...mem.notes,
        ...(mem.gpu ? [] : [`no GPU is used for chat: ${mem.gpuWhy}`]),
        ...npuNote,
        ...cap.notes,
      ],
    };
  }

  const tier = picked?.tier || cfg.tiers.find((t) => t.id === winner?.row.owner) || cfg.tiers[0];
  const main = winner ? winner.row : lone.fast;
  const at = winner ? winner.at : lone.fastAt;
  const kind = at.kind;
  const bestFits = Boolean(winner);
  const gpuPool = mem.gpu ? mem.gpu.usableGb : 0;
  const cpuPool = Math.max(0, mem.cpu.usableGb);
  const spareOf = (p) =>
    p.kind === "gpu"
      ? gpuPool - p.gpuNeedGb
      : p.kind === "cpu"
        ? cpuPool - p.cpuNeedGb
        : gpuPool - p.gpuNeedGb + (cpuPool - p.cpuNeedGb);
  const usable = poolOf(kind);
  const freeUsable =
    kind === "gpu"
      ? mem.gpu.freeUsableGb
      : kind === "cpu"
        ? mem.cpu.freeUsableGb
        : mem.gpu.freeUsableGb !== null && mem.cpu.freeUsableGb !== null
          ? mem.gpu.freeUsableGb + mem.cpu.freeUsableGb
          : null;
  const needIn = (p) =>
    p.kind === "gpu" ? p.gpuNeedGb : p.kind === "cpu" ? p.cpuNeedGb : p.needGb;
  const need = round1(needIn(at));
  const spare = round1(spareOf(at));
  let numCtx = numCtxFor(main, mem, kind, spareOf(at), rules);
  const rowOut = (row, p, ctx) => ({
    tag: row.tag,
    sizeGb: row.downloadGb,
    needGb: round1(needIn(p)),
    device: p.kind,
    numCtx: ctx,
    quant: row.quant ?? null,
  });
  const mainOut = rowOut(main, at, numCtx);
  const bestModel = bestFits ? mainOut : null;
  let fastModel = mainOut;
  let fastRow = main;
  if (
    bestFits &&
    picked?.fast &&
    picked.fastFits &&
    picked.fast.tag !== main.tag &&
    workOf(picked.fast) <= workOf(main) + 1e-9
  ) {
    fastRow = picked.fast;
    fastModel = rowOut(
      picked.fast,
      picked.fastAt,
      numCtxFor(picked.fast, mem, picked.fastAt.kind, spareOf(picked.fastAt), rules),
    );
  }
  // The brain of spoken turns, by the rule of `voiceBrainFor`: it takes the place of the tier's light model, or is the
  // best model itself (then the light model stays as the spare one). It is pulled beside the best model, so the pair must
  // fit the disk; on a tight one the next row that fits is taken, and the tier's own light model at worst.
  const voice = voiceBrainFor(env, cfg, {
    best: besideMixture || (bestFits ? { row: main, at } : null),
    light: fastRow,
    held,
    earGb,
    pairFits: (row) =>
      row.tag === main.tag ||
      row.tag === fastRow.tag ||
      (bestFits &&
        fastRow.tag !== main.tag &&
        workOf(row) <= workOf(main) + 1e-9 &&
        pairDisk(row, main)),
  });
  if (voice?.row && voice.pick.tag !== main.tag && voice.pick.tag !== fastRow.tag) {
    fastRow = voice.row;
    fastModel = {
      tag: voice.row.tag,
      sizeGb: voice.row.downloadGb,
      needGb: round1(
        (weightsOf(voice.row) - (voice.pick.device === "cpu" ? 0 : ramTableOf(voice.row))) *
          B.overhead +
          kvGbOf(voice.row, voice.pick.numCtx, rules) +
          (num(voice.row.projectorGb) ?? 0) +
          (voice.pick.device === "cpu" ? B.bufCpu : B.bufGpu),
      ),
      device: voice.pick.device,
      numCtx: voice.pick.numCtx,
      quant: voice.row.quant ?? null,
    };
  }
  // Who writes the ordinary typed answer: the best model, unless it writes slowly here or keeps its experts in RAM beside a
  // card, and the voice brain, already loaded, is worth the change. The best model keeps the hard work (`hardOrder`).
  const splitMixture =
    mem.gpu && kind !== "gpu" && (main.moe === true || activeFractionOf(main) !== null);
  const everyday =
    bestFits && voice?.row && (splitMixture || worthInstead(E, main, at, voice.row, voice.pick))
      ? voice.pick.tag
      : main.tag;
  // The voice brain that writes too gets a window for typed answers, out of half of what the ear and the display leave.
  if (
    voice?.row &&
    everyday === voice.pick.tag &&
    everyday !== main.tag &&
    voice.pick.device === "gpu" &&
    voice.roomGb !== null
  ) {
    const left = voice.roomGb - fastModel.needGb;
    voice.pick.numCtx = Math.max(voice.pick.numCtx, numCtxFor(voice.row, mem, "gpu", left, rules));
    if (fastModel.tag === voice.pick.tag) fastModel.numCtx = voice.pick.numCtx;
  }
  // A best model that also speaks keeps ONE window for both surfaces, sized beside the ear: a larger one would push
  // layers into RAM as soon as the ear is loaded, and a second one would make Ollama load the model again.
  if (voice && voice.pick.tag === main.tag && kind === "gpu" && voice.roomGb !== null) {
    // The ear and the display are already held back, so all of what is left may be the window.
    const beside = numCtxFor(main, mem, kind, voice.roomGb - at.gpuNeedGb, {
      ...rules,
      numCtx: { ...(isRecord(rules.numCtx) ? rules.numCtx : {}), spareShare: 1 },
    });
    numCtx = Math.min(numCtx, Math.max(voiceRulesOf(rules).ctx, beside));
    mainOut.numCtx = numCtx;
  }
  if (voice && voice.pick.tag === main.tag) voice.pick.numCtx = numCtx;
  const oneModelClass = picked || lone;
  // The true blocker of the better model: memory (or speed), the free disk, or both, from the flags that decided the pick.
  const pairWhy = (() => {
    if (bestFits) return "";
    const best = oneModelClass.best;
    const sizeGb = round1(weightsOf(best) * B.overhead + (num(best.projectorGb) ?? 0));
    const diskBlocked = (num(best.downloadGb) ?? 0) * diskFactor > diskAvail + 1e-9;
    const memoryBlocked =
      place(best, kinds, { diskAvail: Infinity, extraDlGb: 0 }).placements.length === 0;
    const cause =
      diskBlocked && !memoryBlocked
        ? "needs more free disk space than this PC has"
        : diskBlocked
          ? "does not fit this PC's total memory or its free disk space"
          : "does not fit this PC's total memory";
    return `${best.tag} (about ${sizeGb} GB) ${cause}, so ${main.tag} is the only chat model here`;
  })();
  const pinOf2 = (row) => (isRecord(row?.pin) ? row.pin : null);
  const judged = judgeAlternatives(tier, mem, kind, rules, diskAvail);
  const backend = kind === "cpu" ? "cpu" : mem.gpu.backend;
  const estimated =
    kind === "gpu"
      ? mem.gpu.estimated === true
      : kind === "hybrid" || main.speed === "estimated" || main.moe === true;
  const where =
    kind === "gpu"
      ? memoryLine(usable, "video memory")
      : kind === "cpu"
        ? memoryLine(usable, "RAM")
        : `${round1(gpuPool)} GB of video memory and ${round1(cpuPool)} GB of RAM usable`;
  const poolKind =
    kind === "gpu" ? "video memory" : kind === "cpu" ? "RAM" : "video memory and RAM";
  const warn =
    freeUsable !== null && freeUsable < need
      ? `only ${Math.max(0, round1(freeUsable))} GB of ${poolKind} is free right now and ${main.tag} needs about ${need} GB: close other apps for the best speed (the planned model does not change)`
      : "";
  const placeText =
    kind === "hybrid"
      ? `split over the card (${Math.round(at.gpuShare * 100)} percent of the weights) and RAM, about ${round1(at.tokPerS)} tokens a second estimated`
      : kind === "cpu"
        ? `in RAM, about ${round1(at.tokPerS)} tokens a second estimated`
        : "";

  // The next best placement that would run here: the step down when the measured speed is under the floor.
  const down = fits.find((x) => x.row.tag !== main.tag && workOf(x.row) < workOf(main));
  // The step down is the lighter build of the next model (a larger quantisation is slower: speed is the reason to step down).
  const nextFit = down || null;
  const gate = isRecord(tier.speedGate) ? tier.speedGate : null;
  const speedGate = bestFits
    ? {
        minTokPerS: S.floors[kind],
        estimatedTokPerS: round1(at.tokPerS),
        ...(nextFit
          ? { fallbackBest: nextFit.row.tag }
          : text(gate?.fallbackBest) && kind === "cpu"
            ? { fallbackBest: gate.fallbackBest }
            : {}),
      }
    : null;

  // The runtime settings of this placement: one rule for the key-value cache on Ollama and llama.cpp.
  const flashOn = backend === "cuda" || backend === "rocm" || backend === "cpu";
  const n = isRecord(rules.numCtx) ? rules.numCtx : {};
  const tightCard = kind !== "cpu" && gpuPool - at.gpuNeedGb < 1.5;
  const runtime = {
    numCtx,
    flashAttn: flashOn ? "on" : "auto",
    kvCache: flashOn && (numCtx > (num(n.q8CacheAboveCtx) ?? 16384) || tightCard) ? "q8_0" : "f16",
    fitTargetMb:
      kind === "cpu"
        ? null
        : Math.round((mem.gpu.runtimeHeadroomGb ?? mem.gpu.headroomGb ?? 1) * 1024),
    nGpuLayers: kind === "cpu" ? 0 : "auto",
    nCpuMoe:
      kind === "hybrid" && (main.moe === true || activeFractionOf(main) !== null) ? "all" : null,
    mmprojOffload: at.projectorOn !== "cpu" || kind === "cpu",
    // The one adapter the plan computes on (the discrete card, else the best of one maker); the kernel's DirectML
    // session and the llama.cpp --device choice read the same card by its name.
    computeGpu: kind === "cpu" ? null : computeGpuOf(f),
    cardGb: kind === "cpu" ? null : mem.gpu.totalGb,
    physicalCores: positive(f.cpu?.physicalCores),
    // the hybrid split, so the launch applies the one thread rule with the P and E cores (only when measured)
    ...(positive(f.cpu?.performanceCores)
      ? { performanceCores: positive(f.cpu.performanceCores) }
      : {}),
    ...(Number.isInteger(f.cpu?.efficiencyCores) ? { efficiencyCores: f.cpu.efficiencyCores } : {}),
    tuning: true,
    speculative: null,
  };

  // What was not chosen and why: the higher-ranked models that did not fit or run fast enough, and the eval-gated alternatives.
  const decisions = [];
  const fileOf = (row) => (row.pin?.gguf ? `${row.pin.gguf.repo}/${row.pin.gguf.file}` : row.tag);
  const seen = new Set([fileOf(main)]);
  const mainQuality = qualityOf(main.tag, cfg) ?? -1;
  // the closest models above the pick first: the answer to "why not the next one up"
  for (const miss of misses.sort((a, b) => a.quality - b.quality)) {
    if (miss.quality <= mainQuality || seen.has(fileOf(miss.row)) || decisions.length >= 4)
      continue;
    seen.add(fileOf(miss.row));
    decisions.push({ id: miss.row.tag, role: "chat", reason: miss.why });
  }
  for (const alt of judged.alternatives)
    decisions.push({
      id: alt.tag,
      role: "chat",
      reason: alt.note || "an alternative that fits this PC, not chosen by default",
    });
  for (const alt of judged.rejectedAlternatives)
    decisions.push({ id: alt.tag, role: "chat", reason: alt.reason });
  // `downloadGb` is decimal (the pinned file sizes / 1e9): a download amount, so DISK_GB, never the GiB of memory fit.
  const sizeBytes = (row) => Math.round((num(row.downloadGb) ?? 0) * DISK_GB);
  const chosen = [];
  if (fastRow.tag !== main.tag)
    chosen.push({
      role: "fast",
      pick: fastRow.tag,
      where: WHERE[fastModel.device],
      sizeBytes: sizeBytes(fastRow),
      note: "speaks in Auto mode, and answers short turns",
    });
  chosen.push({
    role: bestFits ? "best" : "fast",
    pick: main.tag,
    where: WHERE[kind],
    sizeBytes: sizeBytes(main),
    note: [
      fastRow.tag === main.tag && bestFits ? "also the fast model" : "",
      bestFits ? "" : "the only chat model that runs well here",
      placeText,
    ]
      .filter(Boolean)
      .join("; "),
  });

  // A model that is already here costs no disk, and one a little under the floor of a new download still beats a small one.
  const standIn = {
    diskAvail: Infinity,
    extraDlGb: 0,
    S: {
      ...S,
      floors: { gpu: S.floors.gpu * 0.7, hybrid: S.floors.hybrid * 0.7, cpu: S.floors.cpu * 0.7 },
    },
  };
  const standIns = [
    ...catalogRows(cfg).map((row) => ({ row, quality: qualityOf(row.tag, cfg) ?? -1 })),
    ...held,
  ]
    .map((x) => ({ ...x, at: bestPlacement(place(x.row, kinds, standIn).placements) }))
    .filter((x) => x.at)
    .sort((a, b) => b.quality - a.quality);
  const hardOrder = [...new Set([main.tag, ...standIns.map((x) => x.row.tag), fastRow.tag])];
  // Until the everyday writer is here, one that writes at a comfortable pace stands in before a bigger, slow one.
  const everydayQuality = qualityOf(everyday, cfg) ?? 0;
  const comfortable = standIns
    .filter(
      (x) =>
        x.at.tokPerS >= E.comfort &&
        x.quality >= everydayQuality * E.minShare &&
        !(mem.gpu && x.at.kind !== "gpu" && activeFractionOf(x.row) !== null),
    )
    .map((x) => x.row.tag);
  // A tier lowered by a processor cap (ARM64, no AVX2) says so: the label alone names the RAM, which is not the cause.
  const capText =
    classDevice !== "gpu" && cap.maxGb !== null && cap.causes?.length
      ? `; lowered by the ${cap.causes.join(" and the ")} (${cap.maxGb} GB download at most), this PC has ${mem.ramTotal} GB of RAM`
      : "";
  // "no GPU" in a CPU tier label is true only for a PC without a discrete card: a card that cannot run the chat model
  // (driver missing, below the floor, no Vulkan answer) is "no usable GPU", never "no GPU".
  const tierLabel =
    classDevice !== "gpu" && view.real.length > 0
      ? String(tier.label).replace(/^no GPU\b/, "no usable GPU")
      : tier.label;
  return {
    tag: main.tag,
    tier: tier.id,
    tierLabel,
    tierReason: `${tier.id} (${tierLabel}): chosen by the TOTAL ${classDevice === "gpu" ? `video memory, ${mem.gpu.totalGb} GB` : `RAM, ${mem.ramTotal} GB`}, never by what is free right now${capText}`,
    device: kind,
    backend,
    estimated,
    reason: `${tierLabel}: ${main.tag} (${main.downloadGb} GB download, about ${need} GB in memory) fits in ${where}${placeText ? `, ${placeText}` : ""}${gpuNote ? `; ${gpuNote}` : ""}${kind === "cpu" && mem.gpuWhy && !gpuNote ? `; the GPU is not used for chat: ${mem.gpuWhy}` : ""}${backend === "vulkan" ? "; through Vulkan, speed is estimated" : ""}${capText}`,
    ...judged,
    needs: {
      downloadGb: main.downloadGb,
      diskGb: round1(main.downloadGb * diskFactor),
      memoryGb: need,
      memoryKind: kind === "gpu" ? "vram" : kind === "cpu" ? "ram" : "vram+ram",
      ...CHAT_RUNNER,
    },
    contextK: main.contextK,
    numCtx,
    // Only two chat models per PC: there is no separate third voice model (the voice lane uses the fast model of the pair, `fastModel`).
    voice: null,
    // Which of the two answers a spoken turn, and what an install that lacks it speaks with (voiceBrainFor).
    voiceBrain: voice
      ? {
          ...voice.pick,
          sizeGb:
            num((voice.row || (voice.pick.tag === main.tag ? main : fastRow))?.downloadGb) ?? null,
          estimated: true,
          slowFirstWordMs: voice.slowFirstWordMs,
          order: voice.order,
        }
      : null,
    // Every model that writes well here: the router and the warm-up take the first one that is installed. `hardOrder` is
    // best first (reasoning, code, research, pictures); `chatOrder` opens with the one that writes ordinary answers.
    chatOrder: [...new Set([everyday, ...comfortable, ...hardOrder])],
    hardOrder,
    fastModel,
    bestModel,
    fastPin: pinOf2(fastRow),
    bestPin: bestModel ? pinOf2(main) : null,
    // Nothing is offered: a larger model this PC can run well is the pick itself (kept for readers of the old field).
    upgrade: null,
    speedGate,
    placement: {
      kind,
      where: WHERE[kind],
      tokPerS: round1(at.tokPerS),
      floorTokPerS: S.floors[kind],
      gpuShare: round1(at.gpuShare * 100) / 100,
      projectorOn: at.projectorOn,
    },
    runtime,
    decisions,
    chosen,
    gpuSkipReason: skipReason || null,
    ...(pairWhy ? { pairWhy } : {}),
    capabilities: [...(main.capabilities || tier.capabilities || [])],
    licence: main.licence || tier.licence || null,
    memory: {
      mode: kind,
      usableGb: round1(usable),
      freeUsableGb: freeUsable === null ? null : round1(freeUsable),
      needGb: need,
      spareGb: spare,
    },
    tight: spare < 1,
    ...(warn ? { warn } : {}),
    unverified: tier.unverified || "memory and speed are estimates",
    notes: [
      ...mem.notes,
      ...(gpuNote ? [gpuNote] : []),
      ...(kind !== "cpu" && ramTableOf(main) > 0
        ? [
            `${main.tag} keeps its per-layer table (${ramTableOf(main)} GB) in RAM, only the rest of its weights needs the card`,
          ]
        : []),
      ...npuNote,
      ...(kind !== "gpu" ? cap.notes : []),
      ...(warn ? [warn] : []),
    ],
  };
}

/**
 * The tags of the small fast models the quick spoken lane may use: `voice.tags` of config/chat-tiers.json plus the
 * `fast` pick of every tier (the same list the kernel and the model router read). They are chat models setup already
 * pulls, not a separate download. Lower case, no repeats, never throws.
 */
function voiceModelTags(options = {}) {
  const cfg = loadTiers(options);
  const out = [];
  const add = (tag) => {
    const t = typeof tag === "string" ? tag.trim().toLowerCase() : "";
    if (t && !out.includes(t)) out.push(t);
  };
  if (!cfg) return out;
  for (const tag of Array.isArray(cfg.voice?.tags) ? cfg.voice.tags : []) add(tag);
  for (const tier of cfg.tiers) add(tier?.pair?.fast);
  return out;
}

/**
 * The Ollama options FRIDAY applies when it starts or calls Ollama (recorded, never forced on the owner's own setup).
 * They follow the plan of this PC: the window it carries (`numCtx`), flash attention explicit on CUDA, ROCm and the CPU,
 * and one key-value cache rule (q8_0 above 16k or on a tight card, else f16; `runtime` of `chatModelFor`).
 */
function ollamaSettingsFor(pick, cfg, facts = null) {
  const s = cfg?.ollamaSettings || {};
  // One resident-model rule for every PC: the chat models its tier may hold together (config/chat-tiers.json
  // `ollamaSettings.residency.maxChatModels`) plus the recall embedder. A PC whose facts are unknown records none.
  const tierCap = (() => {
    const ramGb = num(facts?.ramGb);
    if (ramGb === null || ramGb <= 0) return null;
    const vramGb = num(facts?.vramGb) ?? 0;
    const tier = require("./startup-scheduler.cjs").tierFor({ ramGb, vramGb, gpu: vramGb > 0 });
    const chat = num(s.residency?.maxChatModels?.[tier]);
    return chat !== null && Number.isInteger(chat) && chat >= 1 ? Math.min(8, chat + 1) : null;
  })();
  const run = isRecord(pick?.runtime) ? pick.runtime : null;
  // A card of 8 GB or less cannot hold the fast and the best model together: one model stays loaded at a time.
  const cardGb =
    num(run?.cardGb) ?? (pick?.device === "gpu" ? (num(pick.memory?.usableGb) ?? 98) + 1 : 99);
  const smallGpu =
    (pick?.device === "gpu" || pick?.device === "hybrid") && cardGb <= (num(s.smallGpuGb) ?? 8);
  const kv = run?.kvCache ?? s.env?.OLLAMA_KV_CACHE_TYPE;
  const env = {
    ...(run?.flashAttn === "on"
      ? { OLLAMA_FLASH_ATTENTION: "1" }
      : s.env?.OLLAMA_FLASH_ATTENTION
        ? { OLLAMA_FLASH_ATTENTION: String(s.env.OLLAMA_FLASH_ATTENTION) }
        : {}),
    ...(kv ? { OLLAMA_KV_CACHE_TYPE: String(kv) } : {}),
    ...(smallGpu && s.env?.OLLAMA_MAX_LOADED_MODELS_SMALL_GPU
      ? { OLLAMA_MAX_LOADED_MODELS: String(s.env.OLLAMA_MAX_LOADED_MODELS_SMALL_GPU) }
      : tierCap !== null
        ? { OLLAMA_MAX_LOADED_MODELS: String(tierCap) }
        : {}),
  };
  return {
    forced: false,
    options: { num_ctx: run?.numCtx ?? s.options?.num_ctx ?? 8192 },
    keep_alive: s.keep_alive ?? "30m",
    ...(s.think === false ? { think: false } : {}),
    env,
  };
}

/** Models already in Ollama as `[{ tag, weightsGb|null }]`, from tag strings or `{ name|model, size }` rows. */
function normalizeInstalled(list, cfg) {
  const known = knownRows(cfg);
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const name = typeof raw === "string" ? raw : text(raw?.name) || text(raw?.model);
    if (!name) continue;
    const tag = resolveAlias(name, cfg);
    if (seen.has(tag)) continue;
    seen.add(tag);
    const bytes = isRecord(raw) ? positive(raw.size) : null;
    const listed = known.has(tag) ? weightsOf(known.get(tag)) : undefined;
    out.push({ name, tag, weightsGb: bytes !== null ? bytes / GIB : (listed ?? null) });
  }
  return out;
}

/**
 * A PC that already holds a model that can speak keeps it as its voice brain: a better one is named in `voiceBrain.offer`
 * for the Models page and never pulled beside it by itself. `installed` is normalizeInstalled's list.
 */
function keepInstalledVoice(pick, installed, cfg) {
  const brain = pick.voiceBrain;
  if (!brain || !pick.fastModel) return pick;
  const have = new Set(installed.map((m) => m.tag));
  const held = brain.order.find((o) => have.has(o.tag));
  if (!held || held.tag === brain.tag) return pick;
  const { order, slowFirstWordMs, estimated, ...planned } = brain;
  const row = knownRows(cfg).get(held.tag.toLowerCase());
  const size = (tag) => num(knownRows(cfg).get(String(tag).toLowerCase())?.downloadGb);
  const voiceBrain = {
    ...held,
    estimated,
    slowFirstWordMs,
    order,
    sizeGb: size(held.tag),
    offer: planned,
  };
  // The best model speaks itself, or the held one is the best model: the light one of the pair stays as planned.
  if (planned.tag === pick.tag || held.tag === pick.tag) return { ...pick, voiceBrain };
  return {
    ...pick,
    voiceBrain,
    fastModel: {
      tag: held.tag,
      sizeGb: size(held.tag) ?? pick.fastModel.sizeGb,
      needGb: pick.fastModel.needGb,
      device: held.device,
      numCtx: held.numCtx,
      quant: row?.quant ?? null,
    },
    fastPin: null,
    chosen: pick.chosen.map((c) =>
      c.role === "fast" && c.pick === pick.fastModel.tag
        ? {
            ...c,
            pick: held.tag,
            where: WHERE[held.device],
            sizeBytes: Math.round((size(held.tag) ?? 0) * DISK_GB),
          }
        : c,
    ),
  };
}

/** The chat step of the plan: the tier choice, what is installed, and what setup does about it. */
function planChat(f, deps, ctx) {
  const cfg = loadTiers(deps);
  const planned = chatModelFor(f, {
    ...(cfg ? { tiers: cfg } : {}),
    ...(deps.llamaPin !== undefined ? { llamaPin: deps.llamaPin } : {}),
    ...(isRecord(deps.measured) ? { measured: deps.measured } : {}),
    ...(num(deps.speechBudgetGb) !== null ? { speechBudgetGb: deps.speechBudgetGb } : {}),
    ...(num(ctx.speechVramGb) > 0 ? { speechVramGb: ctx.speechVramGb } : {}),
    ...(Array.isArray(deps.installedModels) ? { installedModels: deps.installedModels } : {}),
    // the ear's real use on this card, once it was measured (hardware-plan.json)
    ...(num(deps.earVramGb) > 0 ? { earVramGb: deps.earVramGb } : {}),
    // what this setup's own downloads take, plus the room the CMD build needs after it (deps.buildReserveGb)
    diskReserveGb: (num(ctx.diskReserveGb) ?? 0) + buildReserveGbOf(deps),
  });
  const pick = cfg
    ? keepInstalledVoice(planned, normalizeInstalled(deps.installedModels, cfg), cfg)
    : planned;
  const base = {
    ...CHAT_RUNNER,
    ...pick,
    settings: ollamaSettingsFor(pick, cfg, f),
    installed: null,
    use: null,
  };
  if (!cfg) return { ...base, action: "none" };
  const rules = cfg.rules || {};
  const overhead = budgetOf(rules).overhead;
  const installed = normalizeInstalled(deps.installedModels, cfg);
  // The tags that are installed, so the plan table can say `present` of a model that is there (whatever else is kept).
  base.installedTags = installed.map((m) => m.tag);
  const pickQuality = pick.tag ? qualityOf(pick.tag, cfg) : null;

  // The best installed chat model that fits this PC's memory right now.
  const usable = pick.memory?.usableGb;
  const rowsByTag = knownRows(cfg);
  const inPool = (m) =>
    m.weightsGb - (pick.memory?.mode === "gpu" ? ramTableOf(rowsByTag.get(m.tag)) : 0);
  const candidates = installed
    .map((m) => ({ ...m, quality: qualityOf(m.tag, cfg) }))
    .filter((m) => m.quality !== null)
    .filter(
      (m) => m.weightsGb === null || usable === undefined || inPool(m) * overhead <= usable + 1e-9,
    )
    // A model measured under the floor on this PC is not the one to keep (the pick already moved one step down).
    .filter((m) => {
      const seen = num(deps.measured?.[m.tag]);
      return seen === null || seen + 1e-9 >= (num(pick.placement?.floorTokPerS) ?? 0);
    })
    .sort((a, b) => b.quality - a.quality);
  const best = candidates[0] || null;
  const offline = networkOf(f).online === false;
  const wait = pick.tag ? waitReason(f, pick.needs.downloadGb * DISK_GB, { essential: true }) : "";

  if (!pick.tag) {
    return best
      ? {
          ...base,
          action: "keep",
          use: best.name,
          installed: best.name,
          reason: `${pick.reason}; the installed ${best.name} stays in use`,
        }
      : { ...base, action: "none" };
  }
  if (best && pickQuality !== null && best.quality >= pickQuality) {
    return {
      ...base,
      action: "keep",
      use: best.name,
      installed: best.name,
      reason: `${best.name} is already installed and is at least as good as ${pick.tag}; it is kept and nothing is pulled`,
    };
  }
  if (offline)
    return {
      ...base,
      action: best ? "keep" : "defer",
      use: best ? best.name : null,
      installed: best ? best.name : null,
      deferReason: "this PC is offline",
      reason: best
        ? `offline: the installed ${best.name} stays in use; ${pick.tag} is pulled when this PC is online`
        : `offline: ${pick.tag} is pulled when this PC is online`,
    };
  if (wait)
    return {
      ...base,
      action: "defer",
      use: best ? best.name : null,
      installed: best ? best.name : null,
      deferReason: wait,
      reason: `${pick.tag} (${pick.needs.downloadGb} GB) waits: ${wait}`,
    };
  return { ...base, action: "pull", installed: best ? best.name : null, use: pick.tag };
}

/* ------------------------------------------------------------------- llama */

/**
 * Names each step of `llama-runtime.backendChain` (which owns the order, decision D-9: CUDA, ROCm, Vulkan, the ARM64
 * CPU build, CPU last) with the release asset id it installs (`assetId`, and `runtimeAssetId` for the CUDA runtime
 * zip). CUDA 13.5 is named when the driver reports CUDA 13 (else when its version is 580 or newer), CUDA 12.4 below.
 */
function nameLlamaChain(chain, f, view) {
  const card = view.nvidia;
  const major = versionParts(card?.driver ?? f.driverVersion)?.[0] ?? 0;
  // The driver floor of the CUDA 13.5 build is owned by llama-runtime (one number for the plan and the install chain).
  const { CUDA13_MIN_DRIVER } = require("./llama-runtime.cjs");
  const level = (step) => step.driverCuda ?? versionParts(f.cuda?.driverCuda)?.[0] ?? null;
  return chain.map((s) => {
    if (s.backend === "cuda") {
      const known = level(s);
      const generation =
        known !== null ? (known >= 13 ? 13 : 12) : major >= CUDA13_MIN_DRIVER ? 13 : 12;
      return {
        ...s,
        assetId: generation === 13 ? "cuda-13.5-x64" : "cuda-12.4-x64",
        runtimeAssetId: generation === 13 ? "cudart-13.5-x64" : "cudart-12.4-x64",
        cudaGeneration: generation,
      };
    }
    return { ...s, assetId: s.assetId || LLAMA_ASSET_IDS[s.backend] || LLAMA_ASSET_IDS.cpu };
  });
}

/** The llama.cpp step: the pinned CPU zip, or a GPU build with a digest verified at install time, with fallbacks. */
/** A GPU llama.cpp build above this size (bytes) gives way to the CPU build when the disk is too tight for the better chat model. */
const LEAN_LLAMA_BYTES = 200 * 1024 * 1024;

function planLlama(f, deps, lean = false) {
  const llama = require("./llama-runtime.cjs");
  const view = gpuView(f);
  // Only real devices reach the chain: an integrated part is never a reason for a GPU build.
  const chainFacts = {
    ...f,
    gpus: view.real.filter((g) => view.vulkan.includes(g) || g.vendor === "nvidia"),
  };
  const built = llama.backendChain(chainFacts);
  const chain = nameLlamaChain(built.chain, f, view);
  const noGpu = noGpuText(f, view, deps);
  const skipped = noGpu
    ? built.skipped.map((s) => (s.backend === "cpu" ? s : { ...s, reason: noGpu }))
    : built.skipped;
  const pin = pinOf(deps);
  const assets = Array.isArray(pin?.assets) ? pin.assets : [];
  const arm = /^arm/i.test(archOf(f));
  const nativeArm = arm ? assets.find((a) => ARM64_CPU_ZIP.test(String(a?.name ?? ""))) : null;
  // Native by the installer's chain while the stored pin holds only the x64 zip: the native zip is read at install time.
  const nativeByChain = arm && !nativeArm && arm64NativeOf(f, deps);
  const native = Boolean(nativeArm) || nativeByChain;
  const pinned = nativeByChain
    ? null
    : nativeArm || assets.find((a) => X64_CPU_ZIP.test(String(a?.name ?? ""))) || assets[0] || null;
  const pinnedStep = {
    backend: "cpu",
    variant: native ? "cpu-arm64" : "cpu",
    assetId: native ? "cpu-arm64" : "cpu-x64",
    source: pinned ? "pinned" : "release-api",
    digest: pinned ? "pinned-sha256" : "release-api-sha256",
    ...(pinned
      ? { asset: pinned.name, tag: pin.tag, bytes: pinned.bytes, sha256: pinned.sha256 }
      : {}),
  };
  const approxOf = (st) =>
    releaseBytes(st.assetId, st.runtimeAssetId) ||
    LLAMA_GPU_APPROX_BYTES[st.assetId] ||
    LLAMA_GPU_APPROX_BYTES[st.backend] ||
    0;
  let first = chain[0];
  const emulated = arm && !native;
  const cpuVariant = native ? "cpu-arm64" : chain[chain.length - 1]?.variant || "cpu";
  const out = { chain: chain.map((s) => s.backend), cpuVariant, skipped: [...skipped] };
  // The lean plan (a tight disk): a big GPU build gives way to the next small GPU build of the chain (Vulkan), else to the
  // pinned CPU build, so a card never costs this PC a better chat model than the same PC without one would get.
  if (lean && first && first.backend !== "cpu" && approxOf(first) > LEAN_LLAMA_BYTES) {
    out.skipped.push({
      backend: first.backend,
      reason: "the free disk space goes to the chat model, so the large GPU build is not planned",
    });
    first = chain.slice(1).find((st) => st.backend !== "cpu" && approxOf(st) <= LEAN_LLAMA_BYTES);
  }
  // An NVIDIA card whose driver did not report CUDA 12 (smi silent, no CUDA level) cannot run the chat model on the GPU
  // (planChat gates on `cudaReady`), so the large CUDA build waits for a working driver; the next small GPU build of the
  // chain (Vulkan), else the CPU build, is the runner meanwhile. The check after the driver fix installs the CUDA build.
  if (first?.backend === "cuda" && view.nvidia && f.cudaReady !== true) {
    const why = `the CUDA build waits for a working NVIDIA driver: ${cudaDriverWhy(view.nvidia, f)}`;
    out.skipped.push({ backend: "cuda", reason: why });
    first = chain.slice(1).find((st) => st.backend !== "cpu" && approxOf(st) <= LEAN_LLAMA_BYTES);
  }
  if (emulated)
    out.skipped.push({
      backend: "cpu",
      reason: "no native ARM64 llama.cpp build is pinned: the x64 build runs by x64 emulation",
    });
  const present = deps.installed?.llama === true;
  const net = networkOf(f);

  let step = pinnedStep;
  let why = pinned
    ? `the pinned CPU build ${pinned.name} (SHA-256 pinned)`
    : nativeByChain
      ? "the native ARM64 CPU build, digest read from the official release API at install time"
      : "the CPU build, digest read from the official release API";
  if (emulated) why += "; this ARM64 PC runs the x64 build by x64 emulation";
  if (first && first.backend !== "cpu") {
    const approx =
      releaseBytes(first.assetId, first.runtimeAssetId) ||
      LLAMA_GPU_APPROX_BYTES[first.assetId] ||
      LLAMA_GPU_APPROX_BYTES[first.backend] ||
      0;
    const wait = waitReason(f, approx);
    if (wait || net.online === false) {
      out.skipped.push({
        backend: first.backend,
        reason: `${first.backend} build comes later: ${wait || "this PC is offline"}`,
      });
      out.offered = { backend: first.backend, reason: wait || "this PC is offline" };
    } else if (positive(f.diskFreeGb) !== null && (approx * 1.3) / DISK_GB > f.diskFreeGb - 1) {
      out.skipped.push({
        backend: first.backend,
        reason: "not enough free disk space for the GPU build",
      });
    } else {
      step = {
        backend: first.backend,
        variant: first.variant,
        assetId: first.assetId,
        ...(first.runtimeAssetId ? { runtimeAssetId: first.runtimeAssetId } : {}),
        source: "release-api",
        digest: "release-api-sha256",
        approxBytes: approx,
        verified:
          "the zip digest is read from the official release API at install time, SHA-256 verified, health-checked",
      };
      const label =
        first.backend === "cuda"
          ? `the CUDA ${first.cudaGeneration || 12} build`
          : first.backend === "rocm"
            ? "the ROCm build"
            : "the Vulkan build";
      why = `${label}, digest read from the official release API at install time; a build that fails its check is removed and the next step down is tried`;
      out.fallbacks = [
        ...chain
          .slice(1)
          .filter((s) => s.backend !== "cpu")
          .map((s) => s.backend),
        "cpu-pinned",
      ];
    }
  }
  const bytes = step.source === "pinned" ? Number(pinned?.bytes) || 0 : step.approxBytes || 0;
  let action = "install";
  let deferReason = "";
  if (present) action = "present";
  else if (net.online === false) {
    action = "defer";
    deferReason = "this PC is offline and no llama.cpp build is on this PC yet";
  }
  return {
    ...out,
    action,
    ...(deferReason ? { deferReason } : {}),
    install: step,
    bytes,
    reason: why,
  };
}

/* ---------------------------------------------------------------- packages */

function planPackages(f, deps, tight = false) {
  const view = gpuView(f);
  const cuda = isRecord(f.cuda) ? f.cuda : {};
  const card = view.nvidia;
  const skipped = [];
  const offered = [];
  const net = networkOf(f);

  // CUDA 12 libraries: only with an NVIDIA card whose driver reports CUDA 12 (and the compute floor the catalogue uses).
  let cudaLibs;
  const cudaWheels = wheelInfo("cuda-libs", deps);
  const noGpu = noGpuText(f, view, deps);
  // Files another CUDA family wrote over (engine-install.cjs cudaPairFault) are found by name, but they are not the pair.
  const libsPresent =
    !deps.installed?.cudaPairFault &&
    (deps.installed?.["cuda-libs"] === true ||
      cuda.runtimeFilesFound === true ||
      f.cudaRuntimeFilesFound === true ||
      (cuda.cublas12 === true && cuda.cudnn9 === true));
  if (!card) {
    cudaLibs = {
      action: "skip",
      reason: noGpu || "no NVIDIA graphics card was found, so the CUDA libraries are not installed",
    };
  } else if (/^arm/i.test(archOf(f))) {
    // The CUDA and ROCm builds are x64 only: nothing of them is planned on Windows on ARM.
    cudaLibs = {
      action: "skip",
      reason: "this PC is Windows on ARM; the x64 CUDA libraries do not run there",
    };
  } else if (
    f.cudaReady !== true ||
    require("./llama-runtime.cjs").nvidiaDriverState(card, f).state === "below-floor"
  ) {
    cudaLibs = { action: "skip", reason: cudaDriverWhy(card, f) };
  } else if (num(card.computeCap) !== null && card.computeCap < 7.5) {
    cudaLibs = {
      action: "skip",
      reason: `compute capability ${card.computeCap} is below 7.5, which the CUDA 12 libraries here need`,
    };
  } else if (libsPresent) {
    // Held: nothing to fetch (`bytes` stays the amount still to download, so no total counts it), but the row keeps its
    // size (`sizeBytes`, the same wheel size an install would name) so the "what this PC got" table does not read "-".
    cudaLibs = {
      action: "present",
      sizeBytes: cudaWheels.state === "resolved" ? cudaWheels.bytes : CUDA_LIBS_BYTES,
      reason: "cuBLAS 12 and cuDNN 9 files were found on this PC",
    };
  } else if (cudaWheels.state === "unavailable") {
    cudaLibs = {
      action: "skip",
      reason: `the CUDA libraries are not available for this PC: ${cudaWheels.reason}`,
    };
  } else {
    // The size is the real wheel size once PyPI was read; before that it is an estimate and the row says so.
    const libsBytes = cudaWheels.state === "resolved" ? cudaWheels.bytes : CUDA_LIBS_BYTES;
    const wait = waitReason(f, libsBytes);
    const room = positive(f.diskFreeGb);
    if (wait)
      cudaLibs = {
        action: "defer",
        deferReason: wait,
        bytes: libsBytes,
        reason: `the CUDA libraries (${sizeOrUnread(libsBytes)}) wait: ${wait}`,
      };
    else if (tight)
      cudaLibs = {
        action: "skip",
        reason:
          "the disk is tight, so the chat model comes first; the CUDA libraries wait for the Install Manager",
      };
    else if (room !== null && (libsBytes * 1.3) / DISK_GB > room - 1)
      cudaLibs = {
        action: "skip",
        reason: `not enough free disk space for the CUDA libraries (${gb(libsBytes * 1.3)} needed)`,
      };
    else
      cudaLibs = {
        action: "install",
        bytes: libsBytes,
        reason:
          cudaWheels.state === "resolved"
            ? `NVIDIA driver supports CUDA 12; cuBLAS 12 and cuDNN 9 (${gb(libsBytes)}) are installed with pinned hashes`
            : `NVIDIA driver supports CUDA 12; cuBLAS 12 and cuDNN 9 (about ${gb(libsBytes)}, estimate) are installed with SHA-256 checks read from PyPI at install time; if PyPI cannot be read they install without a hash check`,
      };
  }
  if (cudaLibs.action === "skip") skipped.push({ id: "cuda-libs", reason: cudaLibs.reason });

  // The GPU stack the driver can run (engine-install.cjs gpuStackFor, decision D-8): one CUDA family for the whole
  // environment, the one the ear needs (CUDA 12): its extras with the newest final CUDA 12 ONNX Runtime of its feed (read at
  // run time, `wheel:onnxruntime-gpu-cu12`) from driver 576, DirectML below that or when the driver version is unknown.
  const stack = card
    ? require("./engine-install.cjs").gpuStackFor(card.driver ?? f.driverVersion, card.computeCap)
    : { tier: "none", bundles: [] };
  const ortLibsId =
    stack.tier === "cuda13" ? "cuda13-libs" : stack.tier === "cuda12" ? "cuda12-ort-libs" : null;
  const ortLibsWheels = ortLibsId ? wheelInfo(ortLibsId, deps) : { state: "unresolved", bytes: 0 };
  const ortGpuBundle = stack.tier === "cuda12" ? "ort-gpu-cu12" : "ort-gpu";
  const ortGpuWheels =
    card && ortLibsId ? wheelInfo(ortGpuBundle, deps) : { state: "unresolved", bytes: 0 };
  const ortLibsBytes = ortLibsId ? ortLibsWheels.bytes || bundleBytes(ortLibsId) : 0;
  const ortLibsLabel = stack.tier === "cuda13" ? "CUDA 13" : "CUDA 12";
  let ortLibs;
  if (!ortLibsId) {
    ortLibs = {
      id: null,
      action: "skip",
      reason: card
        ? "the NVIDIA driver is older than 576 or unknown, so the CUDA ONNX Runtime libraries are not installed; DirectML is used"
        : noGpu || "no NVIDIA graphics card was found",
    };
  } else if (cudaLibs.action === "skip") {
    ortLibs = { id: ortLibsId, action: "skip", reason: cudaLibs.reason };
  } else if (ortLibsWheels.state === "unavailable") {
    ortLibs = {
      id: ortLibsId,
      action: "skip",
      reason: `the ${ortLibsLabel} runtime libraries are not available for this PC: ${ortLibsWheels.reason}`,
    };
  } else if (ortGpuWheels.state === "unavailable") {
    ortLibs = {
      id: ortLibsId,
      action: "skip",
      reason: `the GPU build of ONNX Runtime is not available for this PC (${ortGpuWheels.reason}), so its ${ortLibsLabel} runtime libraries are not installed`,
    };
  } else if (deps.installed?.[ortLibsId] === true) {
    ortLibs = {
      id: ortLibsId,
      action: "present",
      ...(ortLibsBytes > 0 ? { sizeBytes: ortLibsBytes } : {}),
      reason: `the ${ortLibsLabel} runtime libraries are already installed`,
    };
  } else {
    const wait = waitReason(f, ortLibsBytes);
    const room = positive(f.diskFreeGb);
    const base = { id: ortLibsId, bytes: ortLibsBytes };
    if (wait)
      ortLibs = {
        ...base,
        action: "defer",
        deferReason: wait,
        reason: `the ${ortLibsLabel} runtime libraries (${sizeOrUnread(ortLibsBytes)}) wait: ${wait}`,
      };
    else if (tight)
      ortLibs = {
        ...base,
        action: "skip",
        reason: `the disk is tight, so the chat model comes first; the ${ortLibsLabel} runtime libraries wait for the Install Manager`,
      };
    else if (room !== null && (ortLibsBytes * 1.3) / DISK_GB > room - 1)
      ortLibs = {
        ...base,
        action: "skip",
        reason: `not enough free disk space for the ${ortLibsLabel} runtime libraries (${gb(ortLibsBytes * 1.3)} needed)`,
      };
    else
      ortLibs = {
        ...base,
        action: "install",
        reason:
          ortLibsWheels.state === "resolved"
            ? `NVIDIA driver ${stack.tier === "cuda13" ? "runs CUDA 13" : "runs CUDA 12.9"}; the ${ortLibsLabel} runtime libraries (${gb(ortLibsBytes)}) are installed with pinned hashes`
            : `NVIDIA driver ${stack.tier === "cuda13" ? "runs CUDA 13" : "runs CUDA 12.9"}; the ${ortLibsLabel} runtime libraries are installed with SHA-256 checks read from PyPI at install time (size not read yet); if PyPI cannot be read they are not installed without a hash check`,
      };
  }
  if (ortLibs.id && ortLibs.action === "skip")
    skipped.push({ id: ortLibs.id, reason: ortLibs.reason });
  const gpuSize = (bytes) => (bytes > 0 ? mb(bytes) : "size read from PyPI at install time");
  const ortGpuBytes = ortGpuWheels.bytes || bundleBytes(ortGpuBundle);

  // ONNX Runtime: setup installs the CPU wheel; a GPU variant is offered, never installed together with another.
  const libsOk = (step, actions) => actions.includes(step.action);
  const gpuOrt =
    card &&
    ortLibsId !== null &&
    libsOk(cudaLibs, ["present", "install", "defer"]) &&
    libsOk(ortLibs, ["present", "install", "defer"]);
  const directml = !gpuOrt && view.vulkan.length > 0;
  const variant = gpuOrt ? "gpu" : directml ? "directml" : "cpu";
  // The GPU build is the one to install now when the CUDA libraries are on this PC or planned in this same setup.
  const gpuNow =
    variant === "gpu" &&
    libsOk(cudaLibs, ["present", "install"]) &&
    libsOk(ortLibs, ["present", "install"]);
  const installNow = gpuNow ? "gpu" : "cpu";
  const ort = {
    variant,
    installNow,
    action: "install",
    bytes: installNow === "gpu" ? ortGpuBytes : ORT_BYTES[installNow],
    reason: gpuNow
      ? `the CUDA libraries ${cudaLibs.action === "present" ? "are on this PC" : "are installed in this setup"}, so the GPU (CUDA) build of ONNX Runtime (${gpuSize(ortGpuBytes)}) is installed`
      : ortGpuWheels.state === "unavailable" || ortLibsWheels.state === "unavailable"
        ? `the GPU build of ONNX Runtime is not available for this PC (${ortGpuWheels.reason || ortLibsWheels.reason}): the ${variant === "directml" ? "DirectML" : "CPU"} build is used`
        : variant === "cpu"
          ? "no qualifying GPU: the CPU build of ONNX Runtime"
          : `the CPU build is installed first; the ${variant === "gpu" ? "GPU (CUDA)" : "DirectML"} build (${variant === "gpu" ? gpuSize(ortGpuBytes) : mb(ORT_BYTES[variant])}) is swapped in from the Install Manager with a hash check and a rollback`,
  };
  if (variant !== "cpu" && !gpuNow)
    offered.push({
      id: `onnxruntime-${variant}`,
      bytes: variant === "gpu" ? ortGpuBytes : ORT_BYTES[variant],
      reason: ort.reason,
    });
  if (net.online === false) ort.action = deps.installed?.onnxruntime === true ? "present" : "defer";
  else if (deps.installed?.onnxruntime === true) {
    // "Present" means the build this plan wants: a CPU build does not stand in for the GPU build, whose CUDAExecutionProvider
    // the venv reports as `installed.onnxruntimeGpu` (engine-install.cjs onnxRuntimeBuild).
    if (installNow === "gpu" && deps.installed.onnxruntimeGpu === false) {
      const back = gpuOrtReinstallFromDisk(deps);
      if (back) {
        // The CPU wheel landed over the GPU build: setup restores that same version from its verified wheel on disk.
        ort.bytes = 0;
        ort.reason = `the CPU onnxruntime wheel sits beside onnxruntime-gpu ${back.version}; the GPU build is put back from its verified wheel already on this PC (nothing to download)`;
      } else
        ort.reason = `only the CPU build of ONNX Runtime is installed; the GPU (CUDA) build (${gpuSize(ortGpuBytes)}) replaces it`;
    } else ort.action = "present";
  }
  return {
    cudaLibs,
    ortLibs,
    gpuStack: { tier: stack.tier, bundles: [...stack.bundles] },
    ort,
    offered,
    skipped,
  };
}

/**
 * The CPU onnxruntime wheel sits beside an installed `onnxruntime-gpu` (`installed.onnxruntimeVersions`, the `versions`
 * electron/engine-install.cjs onnxRuntimeBuild reads) and the verified wheel of that same GPU version is still in
 * <root>/temporary/downloads/ort-gpu/wheels: setup's restore reinstalls it from there and downloads nothing.
 * `{ version }` then, else null (the plan counts the wheel's download). Never throws.
 */
function gpuOrtReinstallFromDisk(deps = {}) {
  try {
    const versions = deps.installed?.onnxruntimeVersions;
    const version = isRecord(versions) ? text(versions["onnxruntime-gpu"]) : null;
    if (!version || !text(versions.onnxruntime) || !deps.root) return null;
    const exists =
      typeof deps.exists === "function"
        ? deps.exists
        : (file) => require("node:fs").existsSync(file);
    const pin = require("./kernel-deps.cjs").pinnedGpuWheel(
      { name: "onnxruntime-gpu", version },
      {
        root: deps.root,
        fsx: { existsSync: exists },
        ...(deps.engines ? { engines: deps.engines } : {}),
      },
    );
    return pin?.local ? { version } : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------- voice */

function voiceProbe(f, deps, packages) {
  if (isRecord(deps.voiceProbe)) return deps.voiceProbe;
  const view = gpuView(f);
  const card = view.nvidia;
  const cuda = isRecord(f.cuda) ? f.cuda : {};
  // TOTAL memory only: the voice plan never reads a free RAM or free video memory figure (the owner's rule).
  return {
    totalRamGb: positive(f.ramGb),
    cpuThreads: positive(f.cpu?.logicalCores) || positive(f.cpu?.physicalCores) || 4,
    ...(positive(f.cpu?.physicalCores) ? { physicalCores: positive(f.cpu.physicalCores) } : {}),
    platform: "win32",
    ...(text(f.cpuClass) ? { cpuClass: f.cpuClass } : {}),
    gpu: {
      name: card?.name || "",
      vramGb: card ? positive(card.vramGb) || 0 : 0,
      source: "facts",
      // The CUDA libraries this same setup installs count as ready: the first setup on an NVIDIA PC picks the GPU ear.
      cudaRuntimeReady:
        deps.cudaRuntimeReady === true ||
        cuda.runtimeFilesFound === true ||
        f.cudaRuntimeFilesFound === true ||
        packages?.cudaLibs?.action === "install",
      cudaDriverReady: f.cudaReady === true && Boolean(card),
      ...(positive(card?.computeCap) ? { computeCap: positive(card.computeCap) } : {}),
    },
  };
}

/**
 * The voice plan. `reserveBytes` is disk another part of this setup (the chat model, llama.cpp, the CUDA libraries)
 * already claims: the voice plan sees that much less free space, so its optional models yield (the essential ones
 * are never skipped for disk).
 */
/** A voice registry row that is a small helper or language pack (denoise, speaker, the Hindi punctuation model), not an ear or a voice. */
const isVoicePack = (row) =>
  Boolean(row) && (row.kind === "voice" || row.catalogId === "hindi-punct");

/**
 * The bytes of the voice stage per setup step: `voice-packs` (the helper packs, `isVoicePack`) and `voice-models` (the rest:
 * the ears, the streaming ear and the voice). The packs are the planned picks still to fetch; the models are the remainder,
 * so the two always add up to the stage. Never throws.
 */
function voicePhaseBytes(voice, total, deps = {}) {
  let registry = [];
  try {
    const weights = deps.voiceWeights || require("./voice-weights.cjs");
    registry = typeof weights.modelRegistry === "function" ? weights.modelRegistry() : [];
  } catch {
    registry = [];
  }
  const fetching = new Set(Array.isArray(voice?.install) ? voice.install : []);
  const packs = (Array.isArray(voice?.chosen) ? voice.chosen : [])
    .filter(
      (row) =>
        fetching.has(row?.pick) &&
        isVoicePack(registry.find((item) => item?.catalogId === row.pick)),
    )
    .reduce((sum, row) => sum + (Number(row.sizeBytes) || 0), 0);
  const whole = Math.max(0, Math.round(Number(total) || 0));
  const packBytes = Math.min(whole, Math.max(0, Math.round(packs)));
  return { "voice-packs": packBytes, "voice-models": whole - packBytes };
}

function planVoice(f, deps, chat, packages, extraReserveBytes = 0) {
  const reserveBytes = extraReserveBytes + buildReserveGbOf(deps) * GIB;
  if (!text(deps.root))
    return {
      planned: false,
      reason: "no FRIDAY folder was given, so the voice plan is not computed",
    };
  try {
    const voice = deps.voiceWeights || require("./voice-weights.cjs");
    // A big optional speech download (the streaming ear) waits on a metered line, on battery or under heavy load.
    // Offline is not a reason here: the whole voice plan already waits for the network.
    const wait = networkOf(f).online === false ? "" : waitReason(f, BIG_DOWNLOAD_BYTES);
    const probe = { ...voiceProbe(f, deps, packages) };
    // The measured CPU bench of this PC (kernel/gpu_proof.py --cpu-bench), when one exists, lets large-v3-turbo be promoted.
    if (probe.physicalCores && !probe.cpuBench && typeof voice.cpuBenchFor === "function") {
      const bench = voice.cpuBenchFor(
        { fridayRoot: deps.root },
        { cores: probe.physicalCores, totalRamGb: probe.totalRamGb },
      );
      if (bench) probe.cpuBench = bench;
    }
    const plan = voice.voiceInstallPlan(deps.root, probe, {
      exists: deps.exists || (() => false),
      ...(wait ? { waitReason: wait } : {}),
      ...(deps.statfs || reserveBytes > 0
        ? { statfs: reservedStatfs(deps.statfs, reserveBytes) }
        : {}),
    });
    const b = plan.budget;
    // The streaming ear is one more row of the same plan when this PC carries it (voice-weights.cjs streamEarDecision),
    // then the optional language and sound models (`optionalItems`): setup fetches them as optional, so a failed fetch is
    // a notice and never a stop. Their bytes are reported apart (`optionalBytes`) and stay out of `downloadBytes`.
    const rows = [
      ...plan.items,
      ...(plan.streamEar ? [plan.streamEar] : []),
      ...(plan.optionalItems || []),
    ];
    return {
      planned: true,
      profile: b.profile,
      sttSize: b.sttSize,
      sttCompute: b.sttCompute,
      sttDevice: b.sttDevice,
      speechBudgetGb: b.speechBudgetGb,
      install: rows.filter((i) => i.state === "download").map((i) => i.id),
      onDisk: rows.filter((i) => i.state === "on-disk").map((i) => i.id),
      skipped: [
        ...rows.filter((i) => i.state === "skipped").map((i) => ({ id: i.id, reason: i.reason })),
        ...plan.blocked.map((r) => ({ id: r.id, reason: r.reason })),
      ],
      optional: [...plan.optional],
      // Every byte of the voice plan: the models, the streaming ear and the voice extras.
      downloadBytes: plan.totalBytes ?? plan.downloadBytes + (plan.streamEarBytes || 0),
      optionalBytes: plan.optionalBytes || 0,
      ...(b.cpuPromotion
        ? {
            cpuPromotion: { ...b.cpuPromotion },
            physicalCores: plan.probe?.physicalCores || 0,
            totalRamGb: plan.probe?.totalRamGb || 0,
          }
        : {}),
      decisions: [...(plan.decisions || [])],
      chosen: [...(plan.chosen || [])],
      notes: [...b.notes],
      lines: [...plan.lines],
      decisionLines: [...(plan.decisionLines || [])],
    };
  } catch (error) {
    return {
      planned: false,
      reason: `the voice plan could not be computed: ${String(error?.message || error).slice(0, 160)}`,
    };
  }
}

/** A `statfs` that reports `reserveBytes` less free space than the disk has (never below zero). */
function reservedStatfs(statfs, reserveBytes) {
  const real = statfs || ((where) => require("node:fs").statfsSync(where));
  return (where) => {
    const stat = real(where);
    const size = Number(stat.bsize) || 1;
    return {
      ...stat,
      bavail: Math.max(0, Number(stat.bavail) - Math.ceil(Math.max(0, reserveBytes) / size)),
    };
  };
}

/* -------------------------------------------------------------------- plan */

function pcOf(f, view) {
  const card = view.nvidia || view.real[0] || null;
  const cuda = isRecord(f.cuda) ? f.cuda : {};
  const cpu = isRecord(f.cpu) ? f.cpu : {};
  const net = networkOf(f);
  const power = isRecord(f.power) ? f.power : {};
  const media = text(f.modelDrive?.media);
  return {
    ramGb: positive(f.ramGb),
    ramFreeGb: positive(f.ramFreeGb),
    diskFreeGb: positive(f.diskFreeGb),
    cpuClass: text(f.cpuClass),
    arch: archOf(f) || null,
    // false when the architecture fact is missing (an empty or failed probe): the plan then assumes x64 and says so.
    measured: Boolean(archOf(f)),
    emulated: emulatedOf(f),
    diskMedia: media === "ssd" || media === "hdd" || media === "scm" ? media : null,
    // Every real graphics part, for the fingerprint: vendor, label, memory and whether it shares system memory.
    gpus: view.real.map((g) => ({
      vendor: text(g.vendor),
      name: text(g.name),
      vramGb: positive(g.vramGb),
      unified: g.unifiedMemory === true,
      driver: text(g.driver),
      computeCap: num(g.computeCap),
    })),
    multiGpu: view.multiGpu,
    gpu: card
      ? {
          vendor: card.vendor || null,
          name: card.name || null,
          vramGb: positive(card.vramGb),
          vramFreeGb: positive(f.vramFreeGb),
          computeCap: num(card.computeCap),
          driver: card.driver || null,
        }
      : null,
    integratedOnly: view.integratedOnly,
    cudaDriver: f.cudaReady === true,
    cudaVersion: text(cuda.driverCuda) ?? text(f.cudaDriverVersion),
    cudaLibs: cuda.runtimeFilesFound === true || f.cudaRuntimeFilesFound === true,
    vulkan: f.vulkan === true,
    vulkanMeasured: typeof f.vulkan === "boolean",
    avx2: cpu.avx2 === true,
    avx512: cpu.avx512 === true,
    amx: f.amx === true,
    cpuCores: positive(cpu.physicalCores),
    // P/E split, sockets, SMT and the instruction sets (cpu-topology.cjs through hardware.cjs): the "This PC" line and the identity
    performanceCores: positive(cpu.performanceCores),
    efficiencyCores: positive(cpu.efficiencyCores),
    sockets: positive(cpu.sockets),
    smt: typeof cpu.smt === "boolean" ? cpu.smt : null,
    neon: cpu.isa?.neon === true,
    sve: cpu.isa?.sve === true,
    fma: cpu.fma === true || cpu.isa?.fma === true,
    vm: isRecord(f.vm) && typeof f.vm.isVirtual === "boolean" ? f.vm.isVirtual : null,
    rootDrive: text(f.dataRootDrive),
    // What the "This PC" block prints: the processor and the Windows build (not part of the fingerprint).
    cpuModel: text(cpu.model),
    cpuThreads: positive(cpu.threads) ?? positive(cpu.logicalCores) ?? positive(cpu.cores),
    os: isRecord(f.os)
      ? {
          name: text(f.os.name),
          edition: text(f.os.edition),
          channel: text(f.os.channel),
          build: text(f.os.buildFull) ?? (f.os.build == null ? null : String(f.os.build)),
        }
      : null,
    admin: typeof f.admin === "boolean" ? f.admin : null,
    online: net.online,
    metered: net.metered,
    onBattery: power.batteryPresent === true && power.onAc === false,
    health: isRecord(f.health) ? f.health.level || "ok" : "ok",
  };
}

/**
 * A stable hash of the hardware-bound facts of a plan (processor class and instruction sets, total RAM, graphics
 * cards by vendor, label and memory, architecture, drive type) so a changed PC is detectable. Free memory, free disk,
 * the line and the power state are not part of it: they change every minute on the same PC.
 */
function planFingerprint(plan) {
  const pc = isRecord(plan) && isRecord(plan.pc) ? plan.pc : {};
  // The stable identity of the PC (electron/pc-identity.cjs) plus the plan-only classes the tiers read.
  const basis = {
    v: 2,
    identity: pcIdentity.identityOf(pcIdentity.fromPlanPc(pc)).hash,
    cpuClass: text(pc.cpuClass),
    disk: text(pc.diskMedia),
  };
  return require("node:crypto")
    .createHash("sha256")
    .update(JSON.stringify(basis))
    .digest("hex")
    .slice(0, 32);
}

/**
 * The hardware facts that differ between two plans' `pc` blocks, as plain words ([] when it is the same PC). A fact that
 * one side could not measure (null: a probe timed out while setup was busy) is never a difference, and measuring noise
 * is tolerated (total RAM 0.5 GB, video memory 0.6 GB: Windows and the vendor tools round differently). Free memory,
 * free disk, the line and the power state are not compared. Never throws.
 */
function changedFacts(before, now) {
  const a = isRecord(before) ? before : {};
  const b = isRecord(now) ? now : {};
  const out = [];
  const known = (v) => v !== null && v !== undefined && v !== "";
  const word = (name, x, y) => {
    if (known(x) && known(y) && x !== y) out.push(name);
  };
  const size = (name, x, y, tolerance) => {
    const p = positive(x);
    const q = positive(y);
    if (p !== null && q !== null && Math.abs(p - q) > tolerance) out.push(name);
  };
  word("processor class", text(a.cpuClass) || null, text(b.cpuClass) || null);
  word("architecture", text(a.arch) || null, text(b.arch) || null);
  word("drive type", text(a.diskMedia) || null, text(b.diskMedia) || null);
  if (known(a.avx2) && known(b.avx2) && (a.avx2 === true) !== (b.avx2 === true)) out.push("AVX2");
  size("memory", a.ramGb, b.ramGb, 0.5);
  const cards = (pc) =>
    (Array.isArray(pc.gpus) ? pc.gpus : []).filter(isRecord).map((g) => ({
      vendor: text(g.vendor) || "",
      name: text(g.name) || "",
      vram: positive(g.vramGb),
    }));
  const [ca, cb] = [cards(a), cards(b)];
  // A card that appears on a PC whose record lists none is a change (a probe cannot invent a card); a missing list, or
  // a card list that is now empty, may be a graphics probe that did not answer, so that is not called a change.
  if (!ca.length && cb.length && Array.isArray(a.gpus)) out.push("graphics card");
  // No card list on one side means the graphics probe did not answer there: not a change.
  if (ca.length && cb.length) {
    const key = (g) => `${g.vendor}|${g.name}`;
    const left = ca.map(key).sort().join(",");
    const right = cb.map(key).sort().join(",");
    if (left !== right) out.push("graphics card");
    else
      for (const g of ca) {
        const other = cb.find((h) => key(h) === key(g));
        if (
          other &&
          g.vram !== null &&
          other.vram !== null &&
          Math.abs(g.vram - other.vram) > 0.6
        ) {
          out.push("video memory");
          break;
        }
      }
  }
  // The rest of the stable identity (cores, driver, Windows build and edition, virtual machine, FRIDAY drive): a part
  // that only one side measured is "not measured", never a change (electron/pc-identity.cjs).
  const covered = new Set(["memory", "architecture", "graphics card"]);
  const idA = pcIdentity.fromPlanPc(a);
  const idB = pcIdentity.fromPlanPc(b);
  for (const part of pcIdentity.diffIdentity(idA, idB)) {
    if (part.state !== "changed" || covered.has(part.label) || part.part === "isa") continue;
    if (part.part === "gpus") continue; // the card list is compared above; its driver below
    if (!out.includes(part.label)) out.push(part.label);
  }
  if (!out.includes("graphics card")) {
    const drivers = (pc) =>
      new Map(
        (Array.isArray(pc.gpus) ? pc.gpus : [])
          .filter(isRecord)
          .map((g) => [`${text(g.vendor) || ""}|${text(g.name) || ""}`, text(g.driver)]),
      );
    const [da, db] = [drivers(a), drivers(b)];
    for (const [key, x] of da) {
      const y = db.get(key);
      if (x && y && x !== y) {
        out.push("graphics driver");
        break;
      }
    }
  }
  return out;
}

/* ----------------------------------------------------------- download total */

/** The size of a file on disk (`{ size }`), or null; `deps.stat` replaces the real disk in tests. */
function statFile(stat, file) {
  try {
    if (typeof stat === "function") return stat(file) || null;
    const st = require("node:fs").statSync(file, { throwIfNoEntry: false });
    return st && (typeof st.isFile !== "function" || st.isFile()) ? { size: st.size } : null;
  } catch {
    return null;
  }
}

/**
 * The EXE packs setup stages (opt-in with `deps.exePacks`: `{ manifest, wheels, stat, repoRoot }`): the bundled packs of
 * config/toolchain-manifest.json and the wheels of the wheelhouse lock that are not yet in `.cache` whole. Never throws.
 */
function exePackBytes(opt) {
  const o = isRecord(opt) ? opt : {};
  const nodePath = require("node:path");
  const repo = o.repoRoot || nodePath.join(__dirname, "..");
  const cached = (dir, name, bytes) => statFile(o.stat, nodePath.join(dir, name))?.size === bytes;
  let total = 0;
  try {
    const manifest =
      o.manifest !== undefined
        ? o.manifest
        : require("./resource-paths.cjs").readConfigJson("toolchain-manifest.json", null)?.value;
    const dir = o.cacheDir || nodePath.join(repo, ".cache", "toolchain");
    for (const pack of manifest?.packs || []) {
      if (pack?.tier !== "bundled") continue;
      const bytes = Number(pack.bytes) || 0;
      if (bytes > 0 && !cached(dir, `${pack.sha256}.bin`, bytes)) total += bytes;
    }
  } catch {
    /* an unreadable manifest counts nothing */
  }
  try {
    let wheels = o.wheels;
    if (wheels === undefined) {
      const wheelhouse = require(nodePath.join(repo, "scripts", "wheelhouse.cjs"));
      const lock = wheelhouse.readLock();
      wheels = wheelhouse.planWheelhouse(lock, {
        budgetBytes: 0,
        requirementsText: wheelhouse.readRequirements(lock),
      }).wheels;
    }
    const dir = o.wheelCacheDir || nodePath.join(repo, ".cache", "wheelhouse");
    for (const wheel of wheels || []) {
      const bytes = Number(wheel?.bytes) || 0;
      if (bytes > 0 && !cached(dir, `${wheel.sha256}.whl`, bytes)) total += bytes;
    }
  } catch {
    /* no lock or no wheelhouse module here: the wheels count nothing */
  }
  return total;
}

/**
 * The chat models setup fetches (as scripts/prefetch-models.cjs `chatPullPlan`) that this PC does not hold yet.
 * `real` is what the registry and the disk said (scripts/prefetch-models.cjs): `sizes` the real layer bytes of a tag (the
 * manifest's own sum, so a projector or a Q8 file the table's `sizeGb` leaves out is counted), and `partialBytes` what
 * Ollama's `-partial` blobs already hold, which an ask resumes and so is not fetched again. Without it the tier table's size.
 */
function chatPullBytes(chat, held, real = {}) {
  if (chat.action !== "pull" || !chat.tag) return 0;
  const seen = new Set();
  let total = 0;
  const add = (tag, gbValue) => {
    if (!tag || seen.has(tag)) return;
    seen.add(tag);
    if (held.has(tag)) return;
    const measured = Number(real.sizes?.[tag]);
    total += measured > 0 ? Math.round(measured) : Math.round((num(gbValue) ?? 0) * DISK_GB);
  };
  add(chat.fastModel?.tag, chat.fastModel?.sizeGb);
  add(chat.bestModel?.tag, chat.bestModel?.sizeGb);
  add(chat.tag, chat.needs?.downloadGb);
  const resumed = Number(real.partialBytes);
  return resumed > 0 ? Math.max(0, total - Math.round(resumed)) : total;
}

/* --------------------------------------------------- optional groups (candidates, training kit) */

/** The candidates switch: the one definition, shared with scripts/prefetch-models.cjs (exported below). */
const CANDIDATES_SWITCH = "FRIDAY_SETUP_CANDIDATES";
const TRAINING_SWITCH = "FRIDAY_SETUP_TRAINING";
/** Planner estimate per training env while config/training-envs.json lists no size (decision D9). */
const TRAINING_ESTIMATE_BYTES = { brain: 8 * GIB, voice: 3 * GIB, memory: 2 * GIB };
/** The envs the fallback table above carries that need an NVIDIA card (the manifest says it with `requires.gpu`). */
const TRAINING_CARD_ENVS = new Set(["brain"]);
/** Every plan keeps 30 percent headroom over what it downloads (the same factor the chat and voice plans reserve with). */
const PLAN_HEADROOM = thresholds.load().planHeadroom;
const TRAINING_LITE_ESTIMATE_BYTES = 150 * 1024 ** 2;
/** The floors scripts/setup-training.cjs reads too, from ONE file (config/setup-thresholds.json, electron/setup-thresholds.cjs). */
const TRAINING_DISK_MARGIN_BYTES = thresholds.load().training.diskMarginGb * DISK_GB;
const TRAINING_LITE_RESERVE_BYTES = thresholds.load().training.liteReserveGb * DISK_GB;
const TRAINING_MIN_FREE_BYTES = thresholds.load().training.minFreeGb * DISK_GB;
const TRAINING_MIN_VRAM_MB = thresholds.load().training.minVramMb;
const TRAINING_MIN_CC = require("./cuda-tags.cjs").MIN_COMPUTE_CAP;
const TRAINING_MIN_DRIVER = require("./cuda-tags.cjs").MIN_DRIVER;
const TRAINING_CU126_MAX_CAP = 10;

const sumFileBytes = (files) =>
  (Array.isArray(files) ? files : Object.values(isRecord(files) ? files : {})).reduce(
    (n, x) => n + (isRecord(x) ? (fileSize(x) ?? 0) : 0),
    0,
  );

/** Sum of every candidate file (decision D7): friday-core variants and rows flagged candidate, and voice-pins CANDIDATES. */
function candidateTotalBytes(deps) {
  let total = 0;
  try {
    const o = isRecord(deps.candidates) ? deps.candidates : {};
    const manifest = o.manifest !== undefined ? o.manifest : require("./friday-core.cjs").read();
    for (const v of Array.isArray(manifest?.variants) ? manifest.variants : [])
      if (isRecord(v) && v.candidate === true) total += sumFileBytes(v.files);
    for (const r of Array.isArray(manifest?.candidates?.rows) ? manifest.candidates.rows : [])
      if (isRecord(r) && r.candidate !== false) total += sumFileBytes(r.files);
    const pins = o.pins !== undefined ? o.pins : require("./voice-pins.cjs").CANDIDATES;
    for (const row of Object.values(isRecord(pins) ? pins : {}))
      if (isRecord(row) && row.candidate === true) total += sumFileBytes(row.files);
  } catch {
    /* an unreadable catalogue plans no candidate bytes */
  }
  return total;
}

/**
 * The training kit of config/training-envs.json (else the planner estimate): `{ full, lite, policy }`. `full` is the
 * three torch envs `[{ name, bytes, needsCard, minCc, minDriver, torch }]`, `lite` the small kit that needs no card
 * (`{ name, bytes }`), `policy` the `kitPolicy` floors.
 */
function trainingKit(deps) {
  let manifest = null;
  try {
    manifest =
      deps.trainingEnvs !== undefined
        ? deps.trainingEnvs
        : require("./resource-paths.cjs").readConfigJson("training-envs.json", null)?.value;
  } catch {
    manifest = null;
  }
  const listed =
    Array.isArray(manifest?.envs) && manifest.envs.length
      ? manifest.envs.filter((e) => isRecord(e) && text(e.name))
      : null;
  const full = listed
    ? listed.map((e) => {
        const name = text(e.name).replace(/^friday-train-/, "");
        const requires = isRecord(e.requires) ? e.requires : {};
        return {
          name,
          bytes: positive(e.sizeBytes) ?? TRAINING_ESTIMATE_BYTES[name] ?? 0,
          needsCard: requires.gpu === "nvidia",
          minRamGb: num(requires.minRamGb),
          minFreeDiskGb: num(requires.minFreeDiskGb),
          minVramMb: num(requires.minVramMb),
          minCc: num(requires.minComputeCap) ?? TRAINING_MIN_CC,
          minDriver: text(requires.minDriver) ?? TRAINING_MIN_DRIVER,
          torch: text(e.torch) ?? "",
        };
      })
    : Object.entries(TRAINING_ESTIMATE_BYTES).map(([name, bytes]) => ({
        name,
        bytes,
        needsCard: TRAINING_CARD_ENVS.has(name),
        minCc: TRAINING_MIN_CC,
        minDriver: TRAINING_MIN_DRIVER,
        torch: "",
      }));
  const lite = isRecord(manifest?.liteKit)
    ? {
        name: text(manifest.liteKit.name)?.replace(/^friday-train-/, "") ?? "lite",
        bytes: positive(manifest.liteKit.sizeBytes) ?? TRAINING_LITE_ESTIMATE_BYTES,
      }
    : listed
      ? null
      : { name: "lite", bytes: TRAINING_LITE_ESTIMATE_BYTES };
  const policy = isRecord(manifest?.kitPolicy) ? manifest.kitPolicy : {};
  // The optional LLaMA-Factory trainer (its own env, `trainers.backends[llamafactory]`): its own floors, only with the brain env.
  const lfSpec = Array.isArray(manifest?.trainers?.backends)
    ? manifest.trainers.backends.find(
        (b) => isRecord(b) && b.id === "llamafactory" && isRecord(b.install),
      )
    : null;
  const trainer = lfSpec
    ? {
        name: text(lfSpec.env)?.replace(/^friday-train-/, "") ?? "llamafactory",
        bytes: positive(lfSpec.install.sizeBytes) ?? 0,
        needsCard: true,
        minRamGb: num(lfSpec.install.requires?.minRamGb),
        minFreeDiskGb: num(lfSpec.install.requires?.minFreeDiskGb),
        minVramMb: num(lfSpec.install.requires?.minVramMb),
        minCc: TRAINING_MIN_CC,
        minDriver: TRAINING_MIN_DRIVER,
        torch: "",
      }
    : null;
  return { full, lite, policy, trainer };
}

/** FRIDAY_SETUP_TRAINING as scripts/setup-training.cjs reads it: "0" off, "1" force, anything else the hardware decides. */
function trainingMode(env) {
  const v = String(env?.[TRAINING_SWITCH] ?? "").trim();
  return v === "0" ? "off" : v === "1" ? "force" : "auto";
}

/** True when the ledger already verified this training env (`deps.installed.training` maps the short env name to true). */
function trainingHeld(deps, name) {
  const held = deps.installed?.training;
  return isRecord(held) && held[String(name).replace(/^friday-train-/, "")] === true;
}

/**
 * The training kit rows of this PC, by the rules of scripts/setup-training.cjs (R10, capability-driven): the Lite kit is
 * planned on every PC with 2.2 GB of free disk; each Full-kit env is judged on its own `requires`: voice and memory (CPU
 * torch, no card) need 16 GB of memory and 25 GB of free disk, the brain env an NVIDIA card (6 GB or more video memory,
 * compute capability 7.5 or newer, driver 527.41 or newer) and 60 GB of free disk, LLaMA-Factory 12 GB of video memory and
 * 80 GB of free disk. An env this PC does not qualify for is a row with state `skipped-by-plan` and its `reason`
 * (`no GPU available`, `not enough disk space: needs X GB, Y GB free`, ...): data for the plan `decisions`, never a line.
 * `FRIDAY_SETUP_TRAINING=0` turns the Full kit off, `=1` forces it (the floors are waived and only the brain env needs a card).
 */
function planTraining(f, deps, view, mode) {
  const kit = trainingKit(deps);
  const cfg = loadTiers(deps) || {};
  const noGpu = skipTextOf(cfg, "noGpu") || "no GPU available";
  const lowDisk =
    skipTextOf(cfg, "lowDisk") || "not enough disk space: needs {need} GB, {free} GB free";
  const diskFree = positive(f.diskFreeGb);
  const diskReason = (floorBytes) =>
    lowDisk
      .replace("{need}", String(round1(floorBytes / 1e9)))
      .replace("{free}", String(round1(diskFree)));
  const cards = view.real.filter((g) => g.vendor === "nvidia");
  const ramFree = positive(f.ramGb);
  const cardWhy = (env) => {
    const floorVramMb =
      mode === "auto" ? (env.minVramMb ?? num(kit.policy.minVramMb) ?? TRAINING_MIN_VRAM_MB) : 0;
    if (!cards.length) return noGpu;
    const fits = (g) =>
      num(g.computeCap) !== null &&
      g.computeCap >= env.minCc &&
      versionAtLeast(g.driver ?? f.driverVersion, env.minDriver) === true &&
      (floorVramMb === 0 || (num(g.vramGb) ?? 0) * 1024 >= floorVramMb);
    const good = cards.find(fits);
    if (!good) {
      const top = cards[0];
      const found = `${text(top.name) || "a card"}, ${num(top.vramGb) ? `${round1(top.vramGb)} GB, ` : ""}capability ${num(top.computeCap) ?? "unknown"}, driver ${text(top.driver ?? f.driverVersion) || "not installed"}`;
      return `needs an NVIDIA card with ${floorVramMb ? `${round1(floorVramMb / 1024)} GB video memory, ` : ""}compute capability ${env.minCc} or newer and driver ${env.minDriver} or newer (found ${found})`;
    }
    // The same gate as the CUDA llama.cpp build and the CUDA libraries: a card whose driver did not report CUDA 12 gets no
    // large GPU download ahead of the driver fix (the next run plans the kit). `FRIDAY_SETUP_TRAINING=1` still forces it.
    if (mode === "auto" && f.cudaReady !== true)
      return `waits for a working NVIDIA driver: ${cudaDriverWhy(good, f)}`;
    return mode === "auto" &&
      /\+cu126$/.test(env.torch) &&
      good.computeCap >= TRAINING_CU126_MAX_CAP
      ? `this card (capability ${good.computeCap}) needs the CUDA 12.8 torch build, which is not pinned yet; ${TRAINING_SWITCH}=1 tries the CUDA 12.6 one`
      : "";
  };
  const rows = [];
  if (kit.lite) {
    const floor = kit.lite.bytes + TRAINING_LITE_RESERVE_BYTES;
    const short = diskFree !== null && diskFree * DISK_GB < floor;
    // A kit the ledger already verified is present: it fetches nothing and no disk floor can skip it.
    const have = trainingHeld(deps, kit.lite.name);
    rows.push({
      name: kit.lite.name,
      kit: "lite",
      bytes: kit.lite.bytes,
      state: short && !have ? "skipped-by-plan" : "planned",
      ...(have ? { present: true } : {}),
      ...(short && !have ? { reason: diskReason(floor) } : {}),
    });
  }
  const policyFreeBytes =
    num(kit.policy.minFreeDiskGb) > 0
      ? kit.policy.minFreeDiskGb * DISK_GB
      : TRAINING_MIN_FREE_BYTES;
  const brainPlanned = () => rows.some((r) => /brain$/.test(r.name) && r.state === "planned");
  for (const env of [...kit.full, ...(kit.trainer ? [kit.trainer] : [])]) {
    const minFreeBytes = env.minFreeDiskGb > 0 ? env.minFreeDiskGb * DISK_GB : policyFreeBytes;
    const floor =
      mode === "force"
        ? env.bytes + TRAINING_DISK_MARGIN_BYTES
        : Math.max(minFreeBytes, env.bytes + TRAINING_DISK_MARGIN_BYTES);
    const isTrainer = env === kit.trainer;
    const reason =
      mode === "off"
        ? `turned off (${TRAINING_SWITCH}=0)`
        : env.needsCard
          ? cardWhy(env)
          : mode === "auto" &&
              env.minRamGb > 0 &&
              ramFree !== null &&
              ramFree < env.minRamGb * thresholds.load().ramSlack
            ? `needs ${env.minRamGb} GB memory (this PC has ${Math.round(ramFree)} GB)`
            : "";
    const why =
      reason ||
      (isTrainer && !brainPlanned()
        ? "only with friday-train-brain"
        : trainingHeld(deps, env.name)
          ? ""
          : diskFree === null
            ? "free disk space could not be measured"
            : diskFree * DISK_GB < floor
              ? diskReason(floor)
              : "");
    rows.push({
      name: env.name,
      kit: isTrainer ? "trainer" : "full",
      needsCard: Boolean(env.needsCard),
      bytes: env.bytes,
      ...(!why && trainingHeld(deps, env.name) ? { present: true } : {}),
      state: why ? "skipped-by-plan" : "planned",
      ...(why ? { reason: why } : {}),
    });
  }
  return rows;
}

/**
 * The training kit (and the owner's silent candidates override) of the plan, with its real size. Candidates are not part
 * of setup: only `FRIDAY_SETUP_CANDIDATES=1` makes them an extra stage of the download total, otherwise they are a quiet
 * decision. The Training kit is judged per env (see planTraining): the envs this PC carries are `chosen` and join the
 * download total, the ones it does not qualify for are `decisions` with their reason. Returns `{ optional, decisions,
 * chosen, extraStages }` (`optional` is the older name of the groups, kept for readers).
 */
function planOptionalGroups(f, deps, room = null) {
  const env = isRecord(deps.env) ? deps.env : process.env;
  const decisions = [];
  const chosen = [];
  const optional = [];
  // The candidate models (the 14.7 GB evaluation weights) are not part of setup: they stay in the Models page and the
  // Install Manager. FRIDAY_SETUP_CANDIDATES=1 is a silent owner override that fetches them.
  const candBytes = candidateTotalBytes(deps);
  const candOn = String(env[CANDIDATES_SWITCH] ?? "").trim() === "1";
  if (candOn)
    optional.push({
      id: "candidates",
      label: "Candidates",
      switch: CANDIDATES_SWITCH,
      bytes: candBytes,
      optedIn: true,
      state: "planned",
      reason: "owner override",
    });
  else
    decisions.push({
      id: "candidates",
      role: "models",
      reason: "evaluation weights are Models page and Install Manager items, not part of setup",
    });
  const mode = trainingMode(env);
  const rows = planTraining(f, deps, gpuView(f), mode);
  // The kit comes after the essentials: a row that does not fit the room the disk has left (with the same 30 percent
  // headroom the whole plan keeps) is a decision with the disk reason, never a printed row.
  if (room !== null) {
    const cfg = loadTiers(deps) || {};
    const lowDisk =
      skipTextOf(cfg, "lowDisk") || "not enough disk space: needs {need} GB, {free} GB free";
    let left = room;
    for (const r of rows) {
      if (r.state !== "planned" || r.present) continue;
      if (r.bytes > left) {
        r.state = "skipped-by-plan";
        r.reason = lowDisk
          .replace("{need}", String(round1((r.bytes * PLAN_HEADROOM) / 1e9)))
          .replace("{free}", String(round1(Math.max(0, left * PLAN_HEADROOM) / 1e9)));
      } else left -= r.bytes;
    }
  }
  const planned = rows.filter((r) => r.state === "planned");
  const plannedBytes = planned.reduce((n, r) => n + r.bytes, 0);
  // What still downloads: an env the ledger holds is on disk already and adds nothing to the download.
  const fetchBytes = planned.reduce((n, r) => n + (r.present ? 0 : r.bytes), 0);
  // One `chosen` row for the kit (its envs by short name), the way the table prints it; each env the PC does not carry
  // is a decision with its own id.
  for (const r of rows)
    if (r.state !== "planned")
      decisions.push({
        id: `friday-train-${String(r.name).replace(/^friday-train-/, "")}`,
        role: "training-kit",
        reason: r.reason,
      });
  if (planned.length)
    chosen.push({
      role: "training-kit",
      pick: planned.map((r) => r.name).join(", "),
      where: planned.some((r) => r.needsCard) ? "GPU" : "CPU",
      sizeBytes: plannedBytes,
      fetchBytes,
      note: planned.some((r) => r.kit === "full")
        ? "Lite kit and the environments this PC can train in"
        : "Lite kit, no card needed",
    });
  if (planned.length)
    optional.push({
      id: "training-kit",
      label: "Training kit",
      switch: TRAINING_SWITCH,
      bytes: plannedBytes,
      mode,
      optedIn: mode === "force",
      state: "planned",
      reason: mode === "force" ? `forced (${TRAINING_SWITCH}=1)` : "default on this PC",
      // Only what this PC carries: an env it does not qualify for is a decision, not a row.
      envs: planned,
    });
  return {
    optional,
    decisions,
    chosen,
    // Every env of the kit with its plan state (`planned` or `skipped-by-plan` and the reason): setup-training executes these.
    training: rows.map((r) => ({
      id: `friday-train-${String(r.name).replace(/^friday-train-/, "")}`,
      group: "training",
      kind: "training-env",
      name: r.name,
      tier: r.kit,
      state: r.state,
      ...(r.reason ? { reason: r.reason } : {}),
      bytes: r.bytes,
      needsCard: Boolean(r.needsCard),
      ...(r.present ? { present: true } : {}),
    })),
    extraStages: [
      ...(candOn ? [{ stage: "candidates", bytes: candBytes }] : []),
      ...(plannedBytes > 0 ? [{ stage: "training", bytes: fetchBytes }] : []),
    ],
  };
}

/**
 * The ModelSpec rows of a plan for the run-time load manager (electron/model-load-manager.cjs), recorded in
 * runtime/setup-plan.json `specs`. One row per chosen chat `fast` and `best` model, plus the `embed` (recall embedder),
 * `speech` (the live ear and the voice) and `vision` (the best model's projector) rows:
 * `{ role, id, weightBytes, kvFixedBytes, kvBytesPerToken, ctx, placement, activeWeightBytes?, estimated, kvEstimated }`.
 *
 * Each row is a function of its own model and this PC's TOTAL memory only, so adding a second model never changes
 * another row. `weightBytes` is the resolved file size (the pin's `bytes`, read at run time) and only without one the
 * planning `sizeHint`, marked `estimated: true`. The best model's `weightBytes` includes its vision projector (they load
 * together); the `vision` row carries `companionOf` and the manager counts it with its companion, never twice.
 * The key-value figures come from the model's GGUF header once it has been read (`options.headerFacts[tag]`, recorded by
 * electron/gguf-header.cjs `recordFactsFor`, accepted only for the same file and size); until then they are the tier
 * table's offline estimates (`kvEstimated: true`). A hybrid placement carries `gpuShare`, and with a header
 * `gpuLayers` / `totalLayers`; a mixture of experts held in RAM carries `nCpuMoe` (the layer count with a header, else
 * "all") and `activeWeightBytes`. Never throws; no chat model gives the chat rows [].
 * `options`: `tiers`, `headerFacts`, `core` (a FRIDAY Core manifest for tests).
 */
function specsFromPlan(plan, options = {}) {
  try {
    const chat = isRecord(plan?.chat) ? plan.chat : isRecord(plan) ? plan : null;
    if (!chat || !chat.tag) return [];
    const cfg = loadTiers(options);
    const row = cfg?.tiers?.find((t) => t.id === chat.tier) || null;
    const recorded = isRecord(options.headerFacts) ? options.headerFacts : {};
    const out = [];
    for (const [role, model, pin] of [
      ["fast", chat.fastModel, chat.fastPin],
      ["best", chat.bestModel, chat.bestPin],
    ]) {
      if (!isRecord(model) || !text(model.tag)) continue;
      const gguf = isRecord(pin?.gguf) ? pin.gguf : {};
      const resolved = positive(gguf.bytes);
      const weights = resolved ?? positive(gguf.sizeHint) ?? 0;
      const projector = isRecord(pin?.mmproj)
        ? (positive(pin.mmproj.bytes) ?? positive(pin.mmproj.sizeHint) ?? 0)
        : 0;
      // A header read for this very file (same name, and the same size once the size is resolved).
      const h = recorded[model.tag];
      const facts =
        isRecord(h) &&
        h.source === "gguf-header" &&
        positive(h.layers) &&
        (!text(gguf.file) || h.file === gguf.file) &&
        (resolved === null || !positive(h.size) || h.size === resolved)
          ? h
          : null;
      const kvKb = positive(pin?.kvKbPerToken) ?? positive(row?.kvKbPerToken) ?? 64;
      const fixedGb = num(pin?.kvFixedGb) ?? num(row?.kvFixedGb) ?? 0;
      // Recurrent state is not in a header's figures: the tier table's fixed estimate stays for such a model.
      const fixed = facts
        ? facts.kvFixedBytes + (facts.recurrent ? Math.round(fixedGb * GIB) : 0)
        : Math.round(fixedGb * GIB);
      const share = activeFractionOf({ tag: model.tag });
      // The per-layer table stays in RAM and is not read for a token (Gemma 4 E2B and E4B).
      const ramBytes = Math.min(weights, Math.round(ramTableOf(pin) * 1e9));
      const ctxPlanned = positive(model.numCtx) ?? positive(chat.numCtx) ?? 0;
      const p = isRecord(chat.placement) ? chat.placement : {};
      let placement = {
        kind: model.device === "gpu" ? "gpu" : model.device === "hybrid" ? "hybrid" : "cpu",
      };
      if (placement.kind === "hybrid") {
        // The plan's placement is the best model's; the voice brain beside the ear has a split of its own.
        const own = model.tag === chat.tag;
        const gpuShare = positive(
          own ? p.gpuShare : chat.voiceBrain?.tag === model.tag ? chat.voiceBrain.gpuShare : null,
        );
        placement = {
          kind: "hybrid",
          ...(gpuShare !== null ? { gpuShare } : {}),
          ...(facts && gpuShare !== null
            ? {
                totalLayers: facts.layers,
                gpuLayers: Math.min(facts.layers, Math.round(gpuShare * facts.layers)),
              }
            : {}),
          ...(own && chat.runtime?.nCpuMoe
            ? { nCpuMoe: facts ? facts.layers : chat.runtime.nCpuMoe }
            : {}),
        };
      } else if (facts) {
        placement.totalLayers = facts.layers;
      }
      out.push({
        role,
        id: model.tag,
        weightBytes: weights + projector,
        kvFixedBytes: fixed,
        kvBytesPerToken: facts ? facts.kvBytesPerToken : Math.round(kvKb * 1024),
        ctx:
          facts && positive(facts.contextLength)
            ? Math.min(ctxPlanned, facts.contextLength)
            : ctxPlanned,
        placement,
        ...(share !== null && share < 1
          ? { activeWeightBytes: Math.round(weights * share) }
          : ramBytes > 0
            ? { activeWeightBytes: weights - ramBytes }
            : {}),
        ...(ramBytes > 0 ? { ramBytes } : {}),
        pinned: false,
        estimated: resolved === null,
        kvEstimated: !facts,
      });
      if (role === "best" && projector > 0) {
        const onCard = chat.placement?.projectorOn !== "cpu" && placement.kind !== "cpu";
        out.push({
          role: "vision",
          id: `${model.tag}#vision`,
          companionOf: model.tag,
          weightBytes: projector,
          kvFixedBytes: 0,
          kvBytesPerToken: 0,
          ctx: 0,
          placement: { kind: onCard ? "gpu" : "cpu" },
          pinned: false,
          estimated: positive(pin.mmproj.bytes) === null,
          kvEstimated: false,
        });
      }
    }
    if (!out.length) return out;
    out.push(...embedSpec(plan, options), ...speechSpecs(plan));
    return out;
  } catch {
    return [];
  }
}

/** The recall embedder row of this PC (friday-core.cjs pickRecall by total RAM); [] when the manifest names none. */
function embedSpec(plan, options) {
  try {
    const core = require("./friday-core.cjs");
    const ram = positive(plan?.pc?.ramGb);
    if (ram === null) return [];
    const manifest = options.core !== undefined ? options.core : core.read();
    const pick = core.pickRecall(ram, { manifest });
    if (!pick.ok) return [];
    const variant = core.variantOf(manifest, pick.variant);
    const file = (variant?.files || []).find((x) => x.kind === "model");
    if (!file) return [];
    const bytes = positive(file.bytes);
    const hint = positive(file.sizeHint);
    return [
      {
        role: "embed",
        id: variant.id,
        weightBytes: bytes ?? hint ?? 0,
        kvFixedBytes: Math.round((num(variant.overheadGb) ?? 0) * GIB),
        kvBytesPerToken: Math.round(((num(variant.kvGbAt8k) ?? 0) * GIB) / 8192),
        ctx: 8192,
        placement: { kind: "cpu" },
        pinned: false,
        estimated: bytes === null,
        kvEstimated: true,
      },
    ];
  } catch {
    return [];
  }
}

/** The speech rows (the live ear and the voice) of the voice plan: weights from its sizes, on the GPU only where it says so. */
function speechSpecs(plan) {
  const chosen = Array.isArray(plan?.voice?.chosen) ? plan.voice.chosen : [];
  return chosen
    .filter((c) => isRecord(c) && (c.role === "live ear" || c.role === "voice") && text(c.pick))
    .map((c) => ({
      role: "speech",
      id: c.pick,
      weightBytes: positive(c.sizeBytes) ?? 0,
      kvFixedBytes: 0,
      kvBytesPerToken: 0,
      ctx: 0,
      placement: { kind: /^GPU/.test(String(c.where)) ? "gpu" : "cpu" },
      pinned: false,
      // the voice plan sizes are the registry's planning figures, not read back from the files
      estimated: true,
      kvEstimated: false,
    }));
}

/**
 * The plan of this PC. `deps`: `installedModels` (Ollama tags or `{ name, size }`), `installed` (`{ llama, onnxruntime }`
 * booleans), `root` + `exists` + `statfs` (the voice plan), `voiceProbe`, `cudaRuntimeReady`, `tiers`, `llamaPin`,
 * `voiceWeights`. Never throws.
 */
function buildSetupPlan(facts, deps = {}) {
  const f = isRecord(facts) ? facts : {};
  const view = gpuView(f);
  const pc = pcOf(f, view);
  const skipped = [];

  // Disk is shared by this setup's downloads: llama.cpp, the CUDA libraries and the voice plan are planned first, then
  // the chat model takes what is left; on a tight disk the chat model comes before the optional speech models.
  const firstLlama = planLlama(f, deps);
  const pass = (pk, ll = firstLlama) => {
    const fixed =
      (ll.action === "install" ? ll.bytes : 0) +
      (pk.cudaLibs.action === "install" ? pk.cudaLibs.bytes : 0) +
      (pk.ortLibs.action === "install" ? pk.ortLibs.bytes : 0) +
      (pk.ort.action === "install" ? pk.ort.bytes : 0);
    // The voice plan needs the chat memory first (a model resident on the card), so plan chat with a first disk reserve.
    const first = planChat(f, deps, { diskReserveGb: (fixed * 1.3) / GIB });
    const pullGb = (p) =>
      p.tag && p.needs
        ? p.needs.downloadGb +
          (p.fastModel && p.fastModel.tag !== p.tag ? (num(p.fastModel.sizeGb) ?? 0) : 0)
        : 0;
    let voicePlan = planVoice(f, deps, first, pk);
    const bytesOf = (v) => (v.planned ? v.downloadBytes : 0);
    // The ear the voice plan puts on the card is kept free beside the chat model (and so in Core's --fit-target).
    const speechVramGb = speechVramOf(voicePlan, loadTiers(deps)?.rules);
    let chatPlan = planChat(f, deps, {
      diskReserveGb: ((fixed + bytesOf(voicePlan)) * 1.3) / GIB,
      speechVramGb,
    });
    // When the voice plan took the room the first chat pick needed (no model, or a smaller one), plan the voice again
    // with that room held back: its optional models yield, then the chat again.
    // The pick counts with the fast model pulled beside it: a squeeze that keeps room for the best model alone leaves the
    // pair a smaller fast model, so a PC with a card would get a worse chat than the same PC without one.
    const wanted = pullGb(first);
    const got = pullGb(chatPlan);
    if (voicePlan.planned && wanted > got) {
      const reserve = GIB * (num(loadTiers(deps)?.rules?.diskReserveGb) ?? 1);
      const squeezed = planVoice(f, deps, first, pk, (fixed + wanted * GIB) * 1.3 + reserve);
      if (squeezed.planned) {
        voicePlan = squeezed;
        chatPlan = planChat(f, deps, {
          diskReserveGb: ((fixed + bytesOf(voicePlan)) * 1.3) / GIB,
          speechVramGb: speechVramOf(voicePlan, loadTiers(deps)?.rules),
        });
      }
    }
    return { pk, voicePlan, chatPlan, first, llama: ll };
  };
  let run = pass(planPackages(f, deps));
  // No chat model, or a worse one than the first pick, although the first pick fitted: the optional GPU accelerators (the
  // CUDA libraries) wait for the Install Manager too, when that gives the chat a better model. A card never costs the
  // chat model, so a bigger PC is never planned a worse pick than a smaller one.
  const chatLevel = (plan) => (plan.tag ? (qualityOf(plan.tag, loadTiers(deps)) ?? -1) : -2);
  if (
    run.first.tag &&
    chatLevel(run.chatPlan) < chatLevel(run.first) &&
    run.pk.cudaLibs.action === "install"
  ) {
    const lean = pass(planPackages(f, deps, true));
    if (chatLevel(lean.chatPlan) > chatLevel(run.chatPlan)) run = lean;
  }
  // A big GPU build and a tight disk: when the chat model comes out worse than the same PC would get on the CPU build, the
  // CPU build is planned and the GPU build waits for the Install Manager (a bigger PC is never planned a worse pick).
  const chatBlockedByDisk =
    run.chatPlan.diskBlocked === true ||
    (run.chatPlan.decisions || []).some((d) => /free disk space/.test(String(d.reason)));
  if (
    run.llama.action === "install" &&
    run.llama.install?.backend !== "cpu" &&
    (run.llama.install?.approxBytes ?? 0) > LEAN_LLAMA_BYTES &&
    chatBlockedByDisk
  ) {
    const leanLlama = planLlama(f, deps, true);
    const leanRun = pass(planPackages(f, deps, true), leanLlama);
    if (chatLevel(leanRun.chatPlan) > chatLevel(run.chatPlan)) run = leanRun;
  }
  const llama = run.llama;
  const packages = run.pk;
  const voice = run.voicePlan;
  const chat = run.chatPlan;
  const voiceBytes = voice.planned ? voice.downloadBytes : 0;

  skipped.push(...llama.skipped.map((s) => ({ id: `llama.cpp:${s.backend}`, reason: s.reason })));
  skipped.push(...packages.skipped);
  if (chat.action === "none") skipped.push({ id: "chat-model", reason: chat.reason });
  // A PC with no graphics part at all: every GPU item is a skipped-by-plan row with the one exact text.
  const noGpuWhy = noGpuText(f, view, deps);
  if (noGpuWhy)
    for (const id of [
      "llama.cpp:cuda",
      "llama.cpp:rocm",
      "llama.cpp:vulkan",
      "cuda-libs",
      "onnxruntime-gpu",
    ])
      if (!skipped.some((x) => x.id === id)) skipped.push({ id, reason: noGpuWhy });
  if (voice.planned) skipped.push(...voice.skipped.map((s) => ({ id: s.id, reason: s.reason })));

  // Nothing of the chat setup is offered: the model this PC can run well is the pick (`chat.chosen`), and what it was
  // not given is a quiet decision with its reason (`chat.decisions`) the Doctor reads.
  const offered = [...packages.offered];
  if (llama.offered)
    offered.push({ id: `llama.cpp-${llama.offered.backend}`, reason: llama.offered.reason });
  if (voice.planned)
    for (const id of voice.optional)
      offered.push({
        id,
        reason: "a speech model this PC does not need now; the Models page adds it",
      });
  const decisions = [
    ...(chat.decisions || []).map((d) => ({ id: d.id, role: d.role || "chat", reason: d.reason })),
    ...skipped.map((d) => ({ id: d.id, role: "component", reason: d.reason })),
    ...offered.map((d) => ({ id: d.id, role: "component", reason: d.reason })),
  ];

  // Offline, nothing can be fetched: every planned download waits.
  const offline = pc.online === false;
  const cfgTiers = loadTiers(deps);
  const held = new Set(normalizeInstalled(deps.installedModels, cfgTiers || {}).map((m) => m.tag));
  // One number per stage, the same sum setup prints as "plan Y GB". Offline every stage waits and counts nothing.
  const stageBytes = (bytes) => (offline ? 0 : Math.max(0, Math.round(bytes)));
  // What the registry and the disk said about the chat pulls (the caller measures it; nothing here reads the network).
  const realChat = { sizes: deps.layerBytes, partialBytes: deps.partialBytes };
  // Disk gates whole stages, essentials first (llama, runtimes, chat, voice), then the EXE packs and the training kit:
  // what does not fit `free - reserve` with the plan headroom is a decision with its reason, never a printed row.
  const essentialBytes =
    (llama.action === "install" ? llama.bytes : 0) +
    (packages.cudaLibs.action === "install" ? packages.cudaLibs.bytes : 0) +
    (packages.ortLibs.action === "install" ? packages.ortLibs.bytes : 0) +
    (packages.ort.action === "install" ? packages.ort.bytes : 0) +
    chatPullBytes(chat, held, realChat) +
    voiceBytes;
  const diskFreeBytes = positive(f.diskFreeGb) !== null ? positive(f.diskFreeGb) * DISK_GB : null;
  const reserveBytes =
    DISK_GB * ((num(cfgTiers?.rules?.diskReserveGb) ?? 1) + buildReserveGbOf(deps));
  let room =
    diskFreeBytes === null
      ? null
      : Math.max(0, (diskFreeBytes - reserveBytes) / PLAN_HEADROOM - essentialBytes);
  const gated = [];
  let exePacks = deps.exePacks;
  // What the bundled packs still need, gated or not (null: the packs were not asked for in this plan).
  const packNeed = exePacks ? exePackBytes(exePacks) : null;
  if (exePacks && room !== null) {
    const need = packNeed;
    if (need > room) {
      gated.push({
        id: "exe-packs",
        role: "component",
        reason: `not enough disk space: needs ${round1((need * PLAN_HEADROOM) / 1e9)} GB, ${round1(Math.max(0, room * PLAN_HEADROOM) / 1e9)} GB free`,
      });
      exePacks = null;
    } else room -= need;
  }
  const optionalGroups = planOptionalGroups(f, deps, room);
  const stages = [
    { stage: "llama", bytes: llama.action === "install" ? llama.bytes : 0 },
    {
      stage: "cuda-libs",
      bytes: packages.cudaLibs.action === "install" ? packages.cudaLibs.bytes : 0,
    },
    {
      stage: "onnxruntime",
      bytes:
        (packages.ortLibs.action === "install" ? packages.ortLibs.bytes : 0) +
        (packages.ort.action === "install" ? packages.ort.bytes : 0),
    },
    { stage: "chat", bytes: chatPullBytes(chat, held, realChat) },
    { stage: "voice", bytes: voiceBytes },
    ...(exePacks ? [{ stage: "exe-packs", bytes: packNeed }] : []),
    ...optionalGroups.extraStages,
    ...(Array.isArray(deps.extraStages) ? deps.extraStages : [])
      .filter((x) => isRecord(x) && text(x.stage) && positive(x.bytes) !== null)
      .map((x) => ({ stage: text(x.stage), bytes: positive(x.bytes) })),
  ].map((x) => ({ stage: x.stage, bytes: stageBytes(x.bytes) }));
  // The voice stage arrives in two setup steps (the helper packs, then the ears and the voice): its bytes per step
  // (`phases`), so the closing line of each step names its own plan and not the whole stage twice.
  const voiceStage = stages.find((x) => x.stage === "voice");
  if (voiceStage && voiceStage.bytes > 0 && voice.planned)
    voiceStage.phases = voicePhaseBytes(voice, voiceStage.bytes, deps);
  const totalBytes = stages.reduce((sum, x) => sum + x.bytes, 0);
  const downloadBytes = totalBytes;
  const deferredBytes =
    (llama.action === "defer" ? llama.bytes : 0) +
    (packages.cudaLibs.action === "defer" ? packages.cudaLibs.bytes : 0) +
    (packages.ortLibs.action === "defer" ? packages.ortLibs.bytes : 0) +
    (packages.ort.action === "defer" ? packages.ort.bytes : 0) +
    (chat.action === "defer" && chat.needs ? Math.round(chat.needs.downloadGb * DISK_GB) : 0) +
    (offline ? voiceBytes : 0);

  // Platform rows, one row per toolkit entry, the per-drive budgets and what waits for a network: the rest of the ONE plan
  // (electron/plan-platform.cjs). The toolkit and training scripts execute these rows; Doctor reads them.
  const toolkit = platform.toolkitRows(f, deps);
  const th = thresholds.load(deps.thresholds);
  const systemFree = positive(f.systemDrive?.freeGb) ?? positive(f.systemDiskFreeGb);
  const lowDisk =
    skipTextOf(cfgTiers || {}, "lowDisk") ||
    "not enough disk space: needs {need} GB, {free} GB free";
  if (!offline && systemFree !== null) {
    let left = Math.max(0, (systemFree * DISK_GB - reserveBytes) / PLAN_HEADROOM);
    for (const row of toolkit) {
      if (row.state !== "planned" || row.home !== "machine" || !(row.bytes > 0)) continue;
      if (row.bytes > left) {
        row.state = "skipped-by-plan";
        row.reason = `${lowDisk
          .replace("{need}", String(round1((row.bytes * PLAN_HEADROOM) / 1e9)))
          .replace(
            "{free}",
            String(round1(Math.max(0, left * PLAN_HEADROOM) / 1e9)),
          )} (the system drive)`;
      } else left -= row.bytes;
    }
  }
  const packBytes = packNeed;
  const platformRows = platform.platformRows(f, view, deps, { packBytes });
  const carried = (row) => row.state === "planned";
  const bytesOf = (rows, pick) =>
    rows.filter(pick).reduce((n, row) => n + (positive(row.bytes) ?? 0), 0);
  const trainingBytes = bytesOf(optionalGroups.training, (row) => carried(row) && !row.present);
  const floor = thresholds.floorCheck({
    osBuild: f.os?.build,
    ramGb: f.ramGb,
    ramInstalledGb: f.ramInstalledGb,
  });
  const planned = (bytes) => (offline || !floor.supported ? 0 : bytes);
  const budgets = platform.driveBudgets(
    {
      system: systemFree,
      friday: positive(f.diskFreeGb),
      ollama: positive(f.disk?.ollamaStoreFreeGb),
    },
    {
      system: planned(
        bytesOf(toolkit, (row) => carried(row) && row.home === "machine") +
          bytesOf(platformRows, (row) => row.status === "planned"),
      ),
      friday: planned(
        (llama.action === "install" ? llama.bytes : 0) +
          (packages.cudaLibs.action === "install" ? packages.cudaLibs.bytes : 0) +
          (packages.ortLibs.action === "install" ? packages.ortLibs.bytes : 0) +
          (packages.ort.action === "install" ? packages.ort.bytes : 0) +
          voiceBytes +
          (exePacks ? packNeed || 0 : 0) +
          trainingBytes +
          bytesOf(toolkit, (row) => carried(row) && row.home !== "machine") +
          (positive(f.disk?.ollamaStoreFreeGb) === null ? chatPullBytes(chat, held, realChat) : 0),
      ),
      ollama: planned(chatPullBytes(chat, held, realChat)),
    },
    th,
    reserveBytes,
  );
  // What waits for a network or a better moment, with its size: an offline PC reads this to know what it still lacks.
  const waits = (id, kind, bytes, why) => ({ id, kind, bytes: Math.round(bytes), reason: why });
  const later = [];
  const whyLater = offline ? "offline: fetched when a network is available" : "";
  for (const [id, kind, item, bytes] of [
    ["llama.cpp", "engine", llama, llama.bytes],
    ["cuda-libs", "runtime-pack", packages.cudaLibs, packages.cudaLibs.bytes],
    [packages.ortLibs.id || "ort-libs", "runtime-pack", packages.ortLibs, packages.ortLibs.bytes],
    ["onnxruntime", "runtime-pack", packages.ort, packages.ort.bytes],
  ])
    if (item.action === "defer" && bytes > 0)
      later.push(
        waits(
          id,
          kind,
          bytes,
          text(item.deferReason) || whyLater || text(item.reason) || "waits for a better moment",
        ),
      );
  if (chat.action === "defer" && chat.needs)
    later.push(
      waits(
        chat.tag || "chat-model",
        "chat-model",
        chat.needs.downloadGb * DISK_GB,
        text(chat.reason) || whyLater || "waits for a better moment",
      ),
    );
  if (offline) {
    if (voiceBytes > 0) later.push(waits("voice", "voice-model", voiceBytes, whyLater));
    if (trainingBytes > 0)
      later.push(waits("training-kit", "training-env", trainingBytes, whyLater));
    for (const row of toolkit)
      if (carried(row) && row.bytes > 0) later.push(waits(row.id, "tool", row.bytes, whyLater));
    for (const row of platformRows)
      if (row.status === "planned" && row.bytes > 0)
        later.push(waits(row.id, "platform", row.bytes, whyLater));
  }
  // What the owner has to do by hand, said once and early: a driver, a standard user.
  const notMeasured = pc.measured
    ? []
    : [
        {
          id: "pc-not-measured",
          reason:
            "PC not measured: the processor architecture is unknown, so this plan assumes an x64 PC with what the probe did report",
        },
      ];
  // Below the floor (Windows 11 and the RAM of config/setup-thresholds.json): one true notice, the same text setup prints, and the plan is not supported.
  const notices = [
    ...(floor.supported ? [] : [{ id: "below-floor", reason: floor.text }]),
    ...notMeasured,
    ...platformRows
      .filter((row) => row.action === "notice")
      .map((row) => ({ id: row.id, reason: row.reason, advice: row.advice })),
    ...(f.admin === false && toolkit.some((row) => carried(row) && row.needsAdmin)
      ? [
          {
            id: "administrator",
            reason: `this session has no administrator rights: ${toolkit
              .filter((row) => carried(row) && row.needsAdmin)
              .map((row) => row.id)
              .join(", ")} need them`,
            advice: toolkit.find((row) => carried(row) && row.manual)?.manual,
          },
        ]
      : []),
    ...budgets.filter((b) => !b.ok).map((b) => ({ id: `disk:${b.drive}`, reason: b.reason })),
    // The disk, not the memory, left this PC without a chat model: said once, with the plan's own reason.
    ...(chat.tag === null && chat.diskBlocked === true
      ? [{ id: "disk:chat-model", reason: chat.reason }]
      : []),
  ];

  const out = {
    schema: PLAN_SCHEMA,
    pc,
    supported: floor.supported,
    floor: { supported: floor.supported, reasons: floor.reasons, text: floor.text },
    platform: platformRows,
    toolkit,
    training: optionalGroups.training,
    budgets,
    deferred: { totalBytes: later.reduce((n, x) => n + x.bytes, 0), items: later },
    notices,
    llama,
    chat,
    packages: {
      cudaLibs: packages.cudaLibs,
      ortLibs: packages.ortLibs,
      gpuStack: packages.gpuStack,
      ort: packages.ort,
    },
    voice,
    chosen: [
      // `fetchBytes` is what the pick still downloads (0 for a model Ollama holds); `sizeBytes` stays the size on disk.
      ...(chat.chosen || []).map((row) => ({
        ...row,
        fetchBytes: chat.action === "pull" && !held.has(row.pick) ? row.sizeBytes : 0,
      })),
      ...optionalGroups.chosen,
    ],
    decisions: [
      ...notMeasured.map((n) => ({ id: n.id, role: "pc", reason: n.reason })),
      ...decisions,
      ...gated,
      ...optionalGroups.decisions,
    ],
    offered,
    skipped,
    optional: optionalGroups.optional,
    download: { totalBytes, byStage: stages },
    downloadBytes,
    deferredBytes,
    notes: [...(chat.notes || [])],
  };
  if (!floor.supported) stopAtFloor(out, floor);
  out.fingerprint = planFingerprint(out);
  return out;
}

/**
 * A PC below the floor (Windows 11 and the RAM of config/setup-thresholds.json) gets no download: every item the plan would have fetched becomes a
 * skipped row with the one floor text, and every total reads zero. The same text is what setup prints, so a run that
 * skips the setup preflight (the Install Manager, a Doctor re-plan, `npm run setup:python`) stops the same way.
 */
function stopAtFloor(out, floor) {
  const why = floor.text;
  const none = (item, extra = {}) =>
    isRecord(item) ? { ...item, action: "skip", bytes: 0, reason: why, ...extra } : item;
  out.chat = {
    ...none(out.chat, { action: "none" }),
    tag: null,
    use: null,
    fastModel: null,
    bestModel: null,
    needs: null,
    numCtx: null,
    device: null,
    chosen: [],
    alternatives: [],
    pairWhy: undefined,
  };
  out.llama = none(out.llama, { install: null, deferReason: undefined, fallbacks: undefined });
  out.packages = Object.fromEntries(
    Object.entries(out.packages).map(([key, item]) => [key, none(item, { installNow: "nothing" })]),
  );
  out.voice = {
    ...out.voice,
    planned: false,
    downloadBytes: 0,
    install: [],
    reason: why,
  };
  const skipRow = (row) => {
    if (row.state === "planned" || row.status === "planned") {
      if ("state" in row) row.state = "skipped-by-plan";
      if ("status" in row) row.status = "skipped";
      row.action = "skip";
      row.bytes = 0;
      row.reason = why;
    }
  };
  for (const row of [...out.toolkit, ...out.platform, ...out.training]) skipRow(row);
  for (const group of Array.isArray(out.optional) ? out.optional : []) {
    for (const env of Array.isArray(group.envs) ? group.envs : []) skipRow(env);
    if (group.optedIn) group.optedIn = false;
    group.bytes = 0;
  }
  out.chosen = [];
  out.deferred = { totalBytes: 0, items: [] };
  out.download = {
    totalBytes: 0,
    byStage: out.download.byStage.map((x) => ({ stage: x.stage, bytes: 0 })),
  };
  out.downloadBytes = 0;
  out.deferredBytes = 0;
}

/* --------------------------------------------------------------- reporting */

/** Where a chat model of the plan runs, in words. */
const placeOf = (device) =>
  device === "gpu"
    ? "on the GPU"
    : device === "hybrid" || device === "split"
      ? "split over the GPU and RAM"
      : "on the CPU";

/** Package and engine actions that mean this PC gets nothing of it: no line (the plan's `decisions` hold the reason). */
const GOT_NOTHING = new Set(["skip", "none"]);
/** The printed name of an ONNX Runtime library row (the row id is data for the Doctor, never the label). */
const ORT_LIBS_LABEL = Object.freeze({
  "cuda12-ort-libs": "CUDA 12 libraries for ONNX Runtime",
  "cuda13-libs": "CUDA 13 libraries for ONNX Runtime",
});

/** "b13524" for a build number or tag written either way ("13524", "b13524"), "" for none. */
const bTagOf = (value) => {
  const plainTag = String(value ?? "")
    .trim()
    .replace(/^b(?=\d)/i, "");
  return plainTag ? (/^\d/.test(plainTag) ? `b${plainTag}` : plainTag) : "";
};

/** "b13524 is older than the newest official release b13525; 239 MB to download, cudart reused (426 MB already here)". */
function llamaUpdateWords(update) {
  const u = isRecord(update) ? update : {};
  const mb = (bytes) => `${Math.max(1, Math.round((Number(bytes) || 0) / 1e6))} MB`;
  const size =
    Number(u.bytes) > 0 ? `${mb(u.bytes)} to download` : "the size is read at install time";
  const kept = Number(u.keptBytes) > 0 ? `, cudart reused (${mb(u.keptBytes)} already here)` : "";
  return `${bTagOf(u.from)} is older than the newest official release ${bTagOf(u.to)}; ${size}${kept}`;
}

/**
 * The plan with a pending update of the llama.cpp build this PC already has: the setup step that read the newest release
 * found the installed build older (`update` = `{ from, to, backend, bytes, keptBytes }`). The row stays `present` (the
 * build in use stays the fallback until the new one started) and carries `update`, and the bytes the update downloads are
 * counted in the llama stage and the totals, so the plan printed before the download says what the step fetches. Pure.
 */
function withLlamaUpdate(plan, update) {
  if (!isRecord(plan) || !isRecord(plan.llama) || !isRecord(update)) return plan;
  const bytes = Math.max(0, Math.round(Number(update.bytes) || 0));
  const row = {
    from: bTagOf(update.from),
    to: bTagOf(update.to),
    backend: text(update.backend) || plan.llama.install?.backend || "cpu",
    bytes,
    keptBytes: Math.max(0, Math.round(Number(update.keptBytes) || 0)),
  };
  const out = { ...plan, llama: { ...plan.llama, update: row } };
  if (isRecord(plan.download) && Array.isArray(plan.download.byStage)) {
    const had = plan.download.byStage.some((x) => x?.stage === "llama");
    const byStage = had
      ? plan.download.byStage.map((x) =>
          x?.stage === "llama" ? { ...x, bytes: (Number(x.bytes) || 0) + bytes } : x,
        )
      : [{ stage: "llama", bytes }, ...plan.download.byStage];
    out.download = {
      ...plan.download,
      byStage,
      totalBytes: (Number(plan.download.totalBytes) || 0) + bytes,
    };
  }
  if (Number.isFinite(Number(plan.downloadBytes)))
    out.downloadBytes = Number(plan.downloadBytes) + bytes;
  return out;
}

/** The lines setup prints in its "this PC" block. */
function describePlan(plan) {
  const p = isRecord(plan) ? plan : {};
  const pc = isRecord(p.pc) ? p.pc : {};
  const lines = [];
  const add = (line) => lines.push(`${INFO}${line}`);
  const known = (v, unit) => (v === null || v === undefined ? "unknown" : `${v} ${unit}`);

  add(
    `this PC: ${known(pc.ramGb, "GB")} RAM in total, ${known(pc.diskFreeGb, "GB")} free on the model drive`,
  );
  if (pc.gpu) {
    add(
      `graphics: ${pc.gpu.name || "unnamed card"}, ${known(pc.gpu.vramGb, "GB")} video memory in total${pc.gpu.computeCap !== null ? `, compute ${pc.gpu.computeCap}` : ""}${pc.gpu.driver ? `, driver ${pc.gpu.driver}` : ""}`,
    );
  } else {
    add(
      pc.integratedOnly
        ? "graphics: integrated only (shared memory), counted as no GPU"
        : "graphics: no GPU found",
    );
  }
  const vulkanText = pc.vulkan ? "yes" : pc.vulkanMeasured ? "no" : "not measured";
  const arm = /^arm/i.test(String(pc.arch || ""));
  if (!pc.measured)
    add("PC not measured: the processor architecture is unknown, so x64 is assumed");
  // An ARM64 PC has no CUDA and no AVX2: those clauses are not printed there.
  add(
    arm
      ? `processor: ARM64${pc.emulated ? " (this app runs by x64 emulation)" : ""}; Vulkan ${vulkanText}`
      : `${pc.arch ? `processor: ${pc.arch}; ` : ""}CUDA 12: driver ${pc.cudaDriver ? "yes" : "no"}, cuBLAS/cuDNN files ${pc.cudaLibs ? "found" : "not found"}; Vulkan ${vulkanText}; AVX2 ${pc.avx2 ? "yes" : "no"}${pc.avx512 ? ", AVX-512 yes" : ""}`,
  );
  add(
    `line: ${pc.online === false ? "offline" : pc.online === true ? "online" : "unknown"}${pc.metered ? ", metered" : ""}${pc.onBattery ? ", on battery" : ""}; health ${pc.health}`,
  );

  // Below the floor nothing is planned: the one floor line, then the zero download, whatever else the PC has.
  if (p.floor && p.floor.supported === false) {
    add(`floor: ${p.floor.text}`);
    add("download now: 0 GB");
    return lines;
  }
  const l = p.llama;
  if (l && isRecord(l.update))
    add(
      `llama.cpp: update ${l.update.backend || l.install?.backend || "cpu"} (${llamaUpdateWords(l.update)})`,
    );
  else if (l && !GOT_NOTHING.has(l.action))
    add(
      `llama.cpp: ${l.action} ${l.install?.backend || "cpu"} (${l.reason})${l.fallbacks ? `; fallbacks ${l.fallbacks.join(" > ")}` : ""}${l.deferReason ? `; waits: ${l.deferReason}` : ""}`,
    );
  const c = p.chat;
  if (c)
    add(
      c.tag
        ? `chat model: ${c.action} ${c.action === "keep" ? c.use : c.tag} - ${c.reason}`
        : `chat model: none - ${c.reason}`,
    );
  if (c?.tag && c.numCtx)
    add(
      `chat context: ${Math.round(c.numCtx / 1024)}k tokens${c.estimated ? "; speed estimated" : ""}`,
    );
  const tierText = c?.tier ? ` (tier ${c.tier}${c.tierLabel ? `: ${c.tierLabel}` : ""})` : "";
  if (c?.tag && c.fastModel && c.bestModel)
    add(
      `chat models${tierText}: fast ${c.fastModel.tag} (${c.fastModel.sizeGb} GB, ${placeOf(c.fastModel.device)}), best ${c.bestModel.tag} (${c.bestModel.sizeGb} GB, ${placeOf(c.bestModel.device)})${c.pairWhy ? `; ${c.pairWhy}` : ""}`,
    );
  else if (c?.tag && c.fastModel)
    add(
      `chat models${tierText}: one model, ${c.fastModel.tag} (${c.fastModel.sizeGb} GB, ${placeOf(c.fastModel.device)})${c.pairWhy ? `; ${c.pairWhy}` : ""}`,
    );
  if (c?.warn) add(`chat memory: ${c.warn}`);
  const pk = p.packages;
  if (pk) {
    if (!GOT_NOTHING.has(pk.cudaLibs.action))
      add(`CUDA libraries: ${pk.cudaLibs.action} - ${pk.cudaLibs.reason}`);
    if (pk.ortLibs?.id && !GOT_NOTHING.has(pk.ortLibs.action))
      add(
        `${ORT_LIBS_LABEL[pk.ortLibs.id] || pk.ortLibs.id}: ${pk.ortLibs.action} - ${pk.ortLibs.reason}`,
      );
    add(`ONNX Runtime: ${pk.ort.action} ${pk.ort.installNow} - ${pk.ort.reason}`);
  }
  const v = p.voice;
  if (v?.planned)
    add(
      `voice: profile ${v.profile}, ${v.sttSize} ${v.sttCompute} on the ${v.sttDevice === "cuda" ? "GPU" : "CPU"}, up to ${v.speechBudgetGb} GB of RAM; fetch ${v.install.length}, on disk ${v.onDisk.length}`,
    );
  else if (v) add(`voice: not planned - ${v.reason}`);
  // What this PC does not get (`decisions`, with its reason) is data of the plan record, never a line here.
  for (const g of Array.isArray(p.optional) ? p.optional : []) {
    if (g.id === "training-kit") {
      const planned = (Array.isArray(g.envs) ? g.envs : []).filter((e) => e.state === "planned");
      if (planned.length)
        add(
          `${g.label}: ${gb(planned.reduce((n, e) => n + (e.bytes || 0), 0))} in the download total (${planned.map((e) => e.name).join(", ")}); ${g.reason}`,
        );
    } else if (g.optedIn) {
      add(`${g.label}: about ${gb(g.bytes || 0)}, in the download total`);
    }
  }
  add(
    pc.online === false && !p.downloadBytes
      ? `download now: size not read (offline)${p.deferredBytes ? `; waits for a network: ${gb(p.deferredBytes)}` : ""}`
      : `download now: ${gb(p.downloadBytes || 0)}${p.deferredBytes ? `; waiting for a better moment: ${gb(p.deferredBytes)}` : ""}`,
  );
  return lines;
}

/**
 * The single hardware-derived required set, for the Doctor: plain data, no functions, stable order. A row is
 * `required` when this PC needs it (planned install, already present or kept); skipped and offered rows are listed so
 * the Doctor never calls them missing.
 */
function toJSON(plan) {
  const p = isRecord(plan) ? plan : {};
  const required = [];
  // Each row: id, kind, action, why (reason), bytes still to fetch, and its status in the plan: "planned" while something is
  // still to be fetched, "present" once it is on this PC. The stages after setup move it on (the ledger), never this plan.
  const need = (id, kind, extra = {}, source = {}) => {
    const bytes = Number(source.bytes ?? source.install?.bytes ?? source.downloadBytes);
    required.push({
      id,
      kind,
      ...extra,
      status: ["install", "pull", "defer"].includes(extra.action) ? "planned" : "present",
      ...(typeof source.reason === "string" && source.reason ? { reason: source.reason } : {}),
      ...(Number.isFinite(bytes) && bytes >= 0 ? { bytes } : {}),
    });
  };
  const wanted = (action) => ["install", "present", "keep", "pull", "defer"].includes(action);
  if (p.llama && wanted(p.llama.action))
    need(
      "llama.cpp",
      "engine",
      {
        backend: p.llama.install?.backend,
        variant: p.llama.install?.variant,
        source: p.llama.install?.source,
        action: p.llama.action,
      },
      p.llama,
    );
  if (p.chat?.tag || p.chat?.use) {
    if (wanted(p.chat.action))
      need(
        p.chat.use || p.chat.tag,
        "chat-model",
        { ...CHAT_RUNNER, action: p.chat.action },
        p.chat,
      );
  }
  if (p.packages?.cudaLibs && wanted(p.packages.cudaLibs.action))
    need("cuda-libs", "runtime-pack", { action: p.packages.cudaLibs.action }, p.packages.cudaLibs);
  if (p.packages?.ortLibs?.id && wanted(p.packages.ortLibs.action))
    need(
      p.packages.ortLibs.id,
      "runtime-pack",
      { action: p.packages.ortLibs.action },
      p.packages.ortLibs,
    );
  if (p.packages?.ort && wanted(p.packages.ort.action))
    need(
      "onnxruntime",
      "runtime-pack",
      {
        variant: p.packages.ort.installNow,
        recommended: p.packages.ort.variant,
        action: p.packages.ort.action,
      },
      p.packages.ort,
    );
  if (p.voice?.planned) {
    for (const id of p.voice.install) need(id, "voice-model", { action: "install" });
    for (const id of p.voice.onDisk) need(id, "voice-model", { action: "present" });
  }
  // The platform rows setup still has to act on (VC++, Node, Python, Electron, packs) are required rows too; a driver is
  // a notice, never an install, so it stays in `platform` and `notices` only.
  for (const row of Array.isArray(p.platform) ? p.platform : [])
    if (row.action === "install")
      required.push({
        id: row.id,
        kind: "platform",
        action: "install",
        status: "planned",
        ...(row.reason ? { reason: row.reason } : {}),
        ...(Number.isFinite(Number(row.bytes)) ? { bytes: Number(row.bytes) } : {}),
      });
  return JSON.parse(
    JSON.stringify({
      schema: PLAN_SCHEMA,
      fingerprint: p.fingerprint || null,
      // The one floor verdict (Windows 11 and the RAM of config/setup-thresholds.json): false stops setup, Doctor and the Install Manager with `floor.text`.
      ...(p.floor ? { supported: p.supported !== false, floor: p.floor } : {}),
      // The platform, toolkit and training rows, the per-drive budgets, what waits for a network and what the owner does by
      // hand: the parts of the plan scripts/prefetch-toolkit.cjs and scripts/setup-training.cjs execute and Doctor reads.
      ...(Array.isArray(p.platform) ? { platform: p.platform } : {}),
      ...(Array.isArray(p.toolkit) ? { toolkit: p.toolkit } : {}),
      ...(Array.isArray(p.training) ? { training: p.training } : {}),
      ...(Array.isArray(p.budgets) ? { budgets: p.budgets } : {}),
      ...(p.deferred ? { deferred: p.deferred } : {}),
      ...(Array.isArray(p.notices) ? { notices: p.notices } : {}),
      // The two chat models setup pulls (scripts/prefetch-models.cjs reads these): light and fast, and the best that fits.
      fastModel: p.chat?.fastModel || null,
      bestModel: p.chat?.bestModel || null,
      numCtx: p.chat?.numCtx || null,
      // Every row carries its recorded destination (plan-platform.cjs destinationOf); Doctor looks for it there.
      required: required.map(platform.withDestination),
      // What this PC does not get and why (the older `skipped` and `offered` lists are the same data): never printed.
      decisions: Array.isArray(p.decisions)
        ? p.decisions
        : [
            ...(p.skipped || []).map((x) => ({ id: x.id, role: x.role || "", reason: x.reason })),
            ...(p.offered || []).map((x) => ({ id: x.id, role: x.role || "", reason: x.reason })),
          ],
      skipped: p.skipped || [],
      offered: (p.offered || []).map((o) => o.id),
      downloadBytes: p.downloadBytes || 0,
      ...(p.download ? { download: p.download } : {}),
      ...(p.optional ? { optional: p.optional } : {}),
      deferredBytes: p.deferredBytes || 0,
    }),
  );
}

module.exports = {
  PLAN_SCHEMA,
  isVoicePack,
  voicePhaseBytes,
  CANDIDATES_SWITCH,
  CUDA_LIBS_BYTES,
  buildSetupPlan,
  withLlamaUpdate,
  llamaUpdateWords,
  specsFromPlan,
  chatModelFor,
  describePlan,
  toJSON,
  qualityOf,
  rankOf,
  reserveFor,
  usableRamFor,
  speechBudgetFor,
  budgetOf,
  gpuHeadroomFor,
  speechVramOf,
  voiceModelTags,
  planFingerprint,
  changedFacts,
  ollamaSettingsFor,
  loadTiers,
  gpuView,
  gpuSkipReason,
  /** The exact skip texts of config/chat-tiers.json (`no GPU available` and its variants). */
  get skipReasons() {
    return { ...(loadTiers({})?.skipReasons ?? {}) };
  },
  waitReason,
  nameLlamaChain,
  planTraining,
  trainingMode,
};
