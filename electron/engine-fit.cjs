/**
 * Engine fit: can THIS PC run or install one Install Manager row, and what is the honest answer when it cannot?
 *
 * `classify(row, facts)` is pure: it reads the measured facts (electron/hardware.cjs `hardwareFacts`) and the
 * row's requirements, and never probes, never throws and never branches on a graphics card's marketing name.
 *
 *   supported    every requirement that could be checked is met
 *   limited      it works with a caveat (tight memory, busy GPU, metered line, battery, or a fact not measured yet)
 *   unsupported  a MEASURED fact makes it impossible (no NVIDIA GPU for a CUDA row, a driver below the floor, less
 *                video memory than the minimum with no CPU path, a disk too full to hold it)
 *
 * An unknown requirement never blocks. An unknown fact never produces `unsupported`: it says so in a reason and
 * the state is `limited`. The requirement vocabulary is generic, so tools, runtime packs, models and voice models
 * all use it. The voice manifest (electron/voice-pins.cjs FACTS: minRamGb, recommendedRamGb, minVramGb, cpuOk,
 * gpuOk, diskBytes) is read as it is; a row may also carry a `requirements` object:
 *
 *   ramGb, ramRecommendedGb   system memory in GB
 *   ramFreeGb                 what it takes of that while it runs (ramGb when it is not said)
 *   vramGb                    video memory in GB (with `gpu`, the card must have it; without, it is the GPU path)
 *   diskBytes / diskGb        what the install writes (the model drive needs 1.3 times that, like the downloader)
 *   downloadBytes             what crosses the network (defaults to diskBytes)
 *   gpu                       "nvidia" (a CUDA card) | "amd" | "intel" (that maker's GPU) | "any" (any GPU, DirectML) | null
 *   npu                       "intel" | "amd" | "any": a neural processor (of that maker) must be present
 *   osBuildMin                Windows build below which it cannot work (blocks)
 *   osBuildRecommended        Windows build from which it works fully (below it: limited, with the reason)
 *   cudaMin                   lowest CUDA the NVIDIA driver must support, as "12", "12.4" or "13"
 *   cudaLibs                  cuBLAS and cuDNN 9 must be installed: the CUDA 13 set for a row whose cudaMin is 13, the
 *                             CUDA 12 set otherwise (their own rows install them)
 *   cudaFamily                12 or 13: the one CUDA family these wheels belong to. A row of another family than the ear's
 *                             (engine-install.cjs SPEECH_CUDA_FAMILY) is blocked: both write the same files.
 *   computeCapMin             lowest CUDA compute capability, e.g. 7.5
 *   vulkan, avx2              the CPU or GPU feature the build needs
 *   cpuOk, gpuOk              voice manifest: keeps up on a CPU / has a GPU path
 *   heavyGpu                  a long GPU load that a battery should not carry
 *   alternative               the row to use instead when this one does not fit
 *   fallbackPriority          voice manifest: primary, lightweight, accuracy, experimental
 *   recommended               false keeps an optional row from ever being highlighted
 */
"use strict";

const STATES = Object.freeze(["supported", "limited", "unsupported"]);

const GIB = 1024 ** 3;
/**
 * One GB of a download (and of a size written in a row's facts) is decimal, 1e9 bytes, the way a file size is printed and
 * the way setup-plan.cjs counts it (DISK_GB). Memory and free space stay in GiB.
 */
const DOWNLOAD_GB = 1e9;
/** The downloader refuses a file unless the drive has this many times its size free (model-download.cjs). */
const DISK_FACTOR = 1.3;
/** A download this big on a metered connection is flagged. */
const BIG_DOWNLOAD_BYTES = 500 * 1024 * 1024;

/** NVIDIA's Windows display driver floor per CUDA 12.x minor release (CUDA release notes, read 2026-11-23). */
const CUDA_DRIVER_MIN = Object.freeze({
  12.0: "527.41",
  12.4: "551.61",
  12.6: "560.76",
  12.8: "570.65",
  12.9: "576.57",
  // CUDA 13 runs from driver 580 (the floor engine-install.cjs gpuStackFor uses; the exact build is unverified).
  13: "580",
});

const num = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const positive = (value) => {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
};
const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);
const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** "12.4" -> 12.4, "12" -> 12, anything else -> null. */
function cudaNumber(text) {
  const m = /^(\d+)(?:\.(\d+))?/.exec(String(text ?? "").trim());
  if (!m) return null;
  return Number(`${m[1]}.${m[2] ?? "0"}`);
}

/** The driver version a CUDA level needs, as the table has it (rounded up to the next listed level). */
function driverMinFor(cudaMin) {
  const want = cudaNumber(cudaMin);
  if (want === null) return null;
  const levels = Object.keys(CUDA_DRIVER_MIN)
    .map(Number)
    .sort((a, b) => a - b);
  const level = levels.find((l) => l >= want) ?? levels[levels.length - 1];
  return CUDA_DRIVER_MIN[level] ?? null;
}

/** Version text "551.61" -> [551, 61] for comparison; null when it is not a version. */
function versionParts(text) {
  const m = /^(\d+)(?:\.(\d+))?/.exec(String(text ?? "").trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : null;
}
const atLeast = (have, need) => have[0] > need[0] || (have[0] === need[0] && have[1] >= need[1]);

/** The row's requirements in one fixed shape, from `requirements`, `facts` or the row itself. */
function requirementsOf(row) {
  const r = isRecord(row) ? row : {};
  const own = isRecord(r.requirements) ? r.requirements : {};
  const facts = isRecord(r.facts) ? r.facts : {};
  const pick = (...keys) => {
    for (const source of [own, facts, r]) {
      for (const key of keys) {
        const v = positive(source[key]);
        if (v !== null) return v;
      }
    }
    return null;
  };
  const flag = (key) => {
    for (const source of [own, facts]) {
      if (typeof source[key] === "boolean") return source[key];
    }
    return null;
  };
  const text = (key) => {
    const v = own[key] ?? facts[key];
    return typeof v === "string" && v ? v : null;
  };
  const diskBytes =
    positive(own.diskBytes) ??
    positive(facts.diskBytes) ??
    positive(r.diskBytes) ??
    positive(r.needBytes) ??
    (positive(own.diskGb) ?? positive(facts.diskGb) ?? 0) * DOWNLOAD_GB;
  const downloadBytes = positive(own.downloadBytes) ?? positive(r.bytes) ?? diskBytes;
  return {
    ramGb: pick("ramGb", "minRamGb"),
    ramRecommendedGb: pick("ramRecommendedGb", "recommendedRamGb"),
    ramFreeGb: pick("ramFreeGb", "minRamFreeGb"),
    vramGb: pick("vramGb", "minVramGb"),
    diskBytes: diskBytes || null,
    downloadBytes: downloadBytes || null,
    gpu: text("gpu"),
    npu: text("npu"),
    osBuildMin: positive(own.osBuildMin ?? facts.osBuildMin),
    osBuildRecommended: positive(own.osBuildRecommended ?? facts.osBuildRecommended),
    cudaMin: text("cudaMin"),
    cudaLibs: flag("cudaLibs") === true,
    cudaFamily: positive(own.cudaFamily ?? facts.cudaFamily),
    computeCapMin: positive(own.computeCapMin ?? facts.computeCapMin),
    vulkan: flag("vulkan") === true,
    avx2: flag("avx2") === true,
    cpuOk: flag("cpuOk"),
    gpuOk: flag("gpuOk"),
    heavyGpu: flag("heavyGpu") === true,
    alternative: text("alternative") ?? (typeof r.alternative === "string" ? r.alternative : null),
    fallbackPriority: text("fallbackPriority"),
    recommendable: flag("recommended") !== false,
  };
}

/** The `needs` block of the verdict: what the row asks of the PC, in the units the UI shows. */
function needsOf(req) {
  return {
    ramGb: round1(req.ramGb),
    vramGb: round1(req.vramGb),
    diskGb: req.diskBytes ? round1((req.diskBytes * DISK_FACTOR) / GIB) : null,
    cuda: Boolean(req.cudaMin || req.cudaLibs || req.gpu === "nvidia"),
    driverMin: req.cudaMin ? driverMinFor(req.cudaMin) : null,
    vulkan: req.vulkan,
    avx2: req.avx2,
    network: Boolean(req.downloadBytes),
    downloadGb: req.downloadBytes ? round1(req.downloadBytes / DOWNLOAD_GB) : null,
  };
}

/**
 * The ONE answer to "which adapter does FRIDAY compute on?". A discrete card always beats integrated graphics on a hybrid
 * PC (the integrated part is used only when it is the only GPU); among discrete cards NVIDIA, then AMD, then the most
 * video memory. A part that shares system memory is flagged `unified` (its "video memory" is RAM). Pure; never throws.
 * @returns `{ gpu, integratedOnly, hybrid, unified, vramGb, reason }` (`gpu` null when no GPU is known)
 */
function selectComputeGpu(facts) {
  const list = (Array.isArray(facts?.gpus) ? facts.gpus : []).filter(isRecord);
  if (!list.length)
    return {
      gpu: null,
      integratedOnly: false,
      hybrid: false,
      unified: false,
      vramGb: null,
      reason: "no GPU measured",
    };
  const discrete = list.filter((g) => g.integrated !== true);
  const pool = discrete.length ? discrete : list;
  const rank = (g) => (g.vendor === "nvidia" ? 2 : g.vendor === "amd" ? 1 : 0);
  // Several cards of one maker (an AMD dual-card PC): the most video memory, then the newest architecture.
  const gpu = [...pool].sort(
    (a, b) =>
      rank(b) - rank(a) ||
      (num(b.vramGb) ?? 0) - (num(a.vramGb) ?? 0) ||
      amdArchRank(b) - amdArchRank(a),
  )[0];
  const integratedOnly = discrete.length === 0;
  const hybrid = discrete.length > 0 && discrete.length < list.length;
  const unified = gpu.unifiedMemory === true || gpu.integrated === true;
  return {
    gpu,
    integratedOnly,
    hybrid,
    unified,
    vramGb: num(gpu.vramGb),
    reason: integratedOnly
      ? "the integrated graphics is the only GPU"
      : hybrid
        ? "the discrete card is used; the integrated graphics is left to the desktop"
        : "the discrete card",
  };
}

/** What the facts say about the GPUs, without guessing: `known` is false until some probe answered. */
function gpuView(f) {
  const list = (Array.isArray(f.gpus) ? f.gpus : []).filter(isRecord);
  const probed = Array.isArray(f.sources) ? f.sources.length > 0 : false;
  const known = list.length > 0 || probed;
  const nvidia = list.find((g) => g.vendor === "nvidia") || null;
  return { list, known, nvidia, any: list.length > 0 };
}

/**
 * How new an AMD card's architecture is, from the model number in its name: RX 9000 (RDNA 4) 5, RX 7000 4, RX 6000 3,
 * RX 5000 2, Vega, Polaris (RX 400/500) and older 1; 0 for a card that is not AMD or has no readable number. It only
 * breaks a tie between two cards with the same video memory. Pure.
 */
function amdArchRank(gpu) {
  if (!isRecord(gpu) || gpu.vendor !== "amd") return 0;
  const name = String(gpu.name ?? "");
  const four = /\b(?:rx|pro\s+w)\s*(\d)\d{3}/i.exec(name);
  if (four) return { 9: 5, 7: 4, 6: 3, 5: 2 }[four[1]] ?? 1;
  return /\b(?:rx\s*\d{3}|vega|polaris|radeon\s+vii)\b/i.test(name) ? 1 : 0;
}

/**
 * Verdict for one row on one PC.
 *
 * @param row     a catalogue row: `{ id, requirements?, facts?, diskBytes?, installed? }`
 * @param facts   `hardwareFacts(...)`; null or partial is fine (everything unmeasured reads as unknown)
 * @param options `{ installed }` overrides `row.installed` (an installed row needs no disk or network)
 */
function classify(row, facts, options = {}) {
  const reasons = [];
  const add = (level, code, text) => reasons.push({ code, text, level });
  let req;
  try {
    req = requirementsOf(row);
  } catch {
    req = requirementsOf({});
  }
  const f = isRecord(facts) ? facts : {};
  const installed = options.installed ?? row?.installed === true;
  const needs = needsOf(req);
  try {
    check(req, f, installed, add);
  } catch {
    add(
      "limit",
      "facts-unreadable",
      "The measured facts could not be read, so the fit is unknown.",
    );
  }

  const blocks = reasons.filter((r) => r.level === "block");
  const limits = reasons.filter((r) => r.level === "limit");
  const state = blocks.length ? "unsupported" : limits.length ? "limited" : "supported";
  const out = {
    state,
    reasons: reasons.map(({ code, text, level }) => ({ code, text, level })),
    needs,
    recommended: false,
  };
  out.recommended = state === "supported" && isRecommended(req, f);
  if (state !== "supported" && req.alternative) out.alternative = req.alternative;
  return out;
}

function isRecommended(req, f) {
  if (!req.recommendable) return false;
  const ram = positive(f.ramGb);
  switch (req.fallbackPriority) {
    case "experimental":
      return false;
    case "lightweight":
      // The small model is the pick only where the bigger ones are tight.
      return ram !== null && ram < 6;
    case "accuracy": {
      const gpu = gpuView(f);
      const vram = positive(gpu.nvidia?.vramGb ?? f.vramGb);
      const roomy = req.ramRecommendedGb === null || (ram !== null && ram >= req.ramRecommendedGb);
      return roomy && (req.vramGb === null || (vram !== null && vram >= req.vramGb));
    }
    default:
      return true;
  }
}

function check(req, f, installed, add) {
  const gpu = gpuView(f);
  const os = isRecord(f.os) ? f.os : {};
  const cpu = isRecord(f.cpu) ? f.cpu : {};
  const cuda = isRecord(f.cuda) ? f.cuda : {};
  const net = isRecord(f.network) ? f.network : {};
  const power = isRecord(f.power) ? f.power : {};

  // 64-bit Windows: every engine here is x64.
  if (os.is64Bit === false) add("block", "os-32bit", "This engine needs 64-bit Windows.");

  // ---- memory
  const ram = positive(f.ramGb);
  if (req.ramGb !== null) {
    if (ram === null) add("limit", "ram-unknown", "System memory has not been measured yet.");
    else if (ram < req.ramGb)
      add("block", "ram-too-small", `Needs ${req.ramGb} GB of memory; this PC has ${ram} GB.`);
    else if (req.ramRecommendedGb !== null && ram < req.ramRecommendedGb)
      add(
        "limit",
        "ram-tight",
        `Runs, but ${req.ramRecommendedGb} GB of memory is better; this PC has ${ram} GB.`,
      );
    else {
      const free = positive(f.ramFreeGb);
      const takes = req.ramFreeGb ?? req.ramGb;
      if (free !== null && free < takes)
        add(
          "limit",
          "ram-busy",
          `Only ${free} GB of memory is free right now; it needs ${takes} GB.`,
        );
    }
  }
  if (f.memory?.pressure === "critical" && req.ramGb !== null && !installed)
    add("limit", "ram-pressure", "Memory is almost full right now; free some before loading it.");

  // ---- GPU path
  const needsNvidia = req.gpu === "nvidia" || req.cudaMin !== null || req.cudaLibs;
  if (needsNvidia) {
    if (!gpu.known) add("limit", "gpu-unknown", "The graphics card has not been detected yet.");
    else if (!gpu.nvidia)
      add("block", "no-nvidia-gpu", "Needs an NVIDIA graphics card; none was found.");
    else nvidiaChecks(req, f, gpu, cuda, add);
  } else if (req.gpu === "amd" || req.gpu === "intel") {
    const maker = req.gpu === "amd" ? "AMD" : "Intel";
    if (!gpu.known) add("limit", "gpu-unknown", "The graphics card has not been detected yet.");
    else if (!gpu.list.some((g) => g.vendor === req.gpu))
      add("block", `no-${req.gpu}-gpu`, `Needs ${maker} graphics; none was found on this PC.`);
  } else if (req.gpu === "any") {
    if (!gpu.known) add("limit", "gpu-unknown", "The graphics card has not been detected yet.");
    else if (!gpu.any)
      add("block", "no-gpu", "Needs a graphics card with DirectX 12; none was found.");
    // DirectML needs Windows 10 1903; the floor (Windows 11, build 22000, setup-thresholds.json) is far above it.
  } else if (req.vramGb !== null) {
    // An optional GPU path (voice models, GGUF files): the CPU runs it unless the row says it cannot.
    const vram = positive(gpu.nvidia?.vramGb ?? f.vramGb);
    const enough = vram !== null && vram >= req.vramGb;
    if (!enough && req.cpuOk === false) {
      if (!gpu.known) add("limit", "gpu-unknown", "The graphics card has not been detected yet.");
      else if (vram === null && gpu.any)
        add(
          "limit",
          "vram-unknown",
          `Needs ${req.vramGb} GB of video memory; this card's size is unknown.`,
        );
      else
        add(
          "block",
          "gpu-required",
          `Too heavy for a CPU; needs a graphics card with ${req.vramGb} GB of video memory.`,
        );
    }
  }

  // ---- neural processor
  if (req.npu) {
    const npu = isRecord(f.npuDevice) ? f.npuDevice : null;
    const maker = { intel: "Intel", amd: "AMD" }[req.npu] || null;
    const names = { intel: /intel|ai boost/i, amd: /\bamd\b|\bipu\b|ryzen ai/i }[req.npu] || null;
    const present = npu?.present === true || f.npu === true;
    // `npu` is false before any probe answered; only the probe's own record (`npuDevice`) says "none".
    if (typeof npu?.present !== "boolean" && f.npu !== true)
      add(
        "limit",
        "npu-unknown",
        "Whether this PC has a neural processor (NPU) has not been measured yet.",
      );
    else if (!present) add("block", "no-npu", "Needs a neural processor (NPU); none was found.");
    else if (names && npu?.name && !names.test(String(npu.name)))
      add("block", `no-${req.npu}-npu`, `Needs an ${maker} NPU; this PC has ${npu.name}.`);
  }

  // ---- Windows build
  if (req.osBuildMin !== null || req.osBuildRecommended !== null) {
    const build = positive(os.build);
    if (build === null)
      add("limit", "os-build-unknown", "The Windows build has not been measured yet.");
    else if (req.osBuildMin !== null && build < req.osBuildMin)
      add(
        "block",
        "os-too-old",
        `Needs Windows build ${req.osBuildMin} or newer; this PC has ${build}.`,
      );
    else if (req.osBuildRecommended !== null && build < req.osBuildRecommended)
      add(
        "limit",
        "os-build-limited",
        `Works fully from Windows build ${req.osBuildRecommended} (Windows 11 24H2); this PC has ${build}, so only the basic paths run.`,
      );
  }

  // ---- CPU features and Vulkan
  if (req.avx2) {
    if (cpu.avx2 === false)
      add("block", "no-avx2", "This processor has no AVX2; use the plain CPU build.");
    else if (cpu.avx2 !== true)
      add("limit", "cpu-flags-unknown", "The processor's AVX2 support is unknown.");
  }
  if (req.vulkan) {
    if (f.vulkan === false) add("block", "no-vulkan", "No Vulkan driver was found on this PC.");
    else if (f.vulkan !== true)
      add("limit", "vulkan-unknown", "Vulkan support has not been measured yet.");
  }

  // ---- disk and network only matter before the install exists
  if (!installed) {
    const drive = isRecord(f.modelDrive) ? f.modelDrive : null;
    const free = num(drive?.freeGb) ?? num(f.diskFreeGb);
    if (req.diskBytes !== null) {
      const raw = req.diskBytes / GIB;
      if (free === null) add("limit", "disk-unknown", "Free disk space has not been measured yet.");
      else if (free < raw)
        add(
          "block",
          "disk-full",
          `Needs ${round1(raw)} GB of disk; ${round1(free)} GB is free on the model drive.`,
        );
      else if (free < raw * DISK_FACTOR)
        add(
          "limit",
          "disk-tight",
          `Fits, but the downloader wants ${round1(raw * DISK_FACTOR)} GB free; ${round1(free)} GB is.`,
        );
    }
    if (req.downloadBytes !== null) {
      if (net.online === false)
        add("limit", "offline", "This PC is offline; the download will wait.");
      else if (
        (net.metered === true || net.roaming === true) &&
        req.downloadBytes >= BIG_DOWNLOAD_BYTES
      )
        add(
          "limit",
          "metered-network",
          `A ${round1(req.downloadBytes / DOWNLOAD_GB)} GB download on a metered connection.`,
        );
    }
  }

  // ---- power
  if (req.heavyGpu) {
    if (power.onAc === false)
      add("limit", "on-battery", "On battery; a heavy GPU load will drain it.");
    else if (power.batterySaver === true)
      add("limit", "battery-saver", "Battery saver is on; a heavy GPU load will fight it.");
  }
}

function nvidiaChecks(req, f, gpu, cuda, add) {
  const card = gpu.nvidia;
  // driver
  if (req.cudaMin !== null) {
    const wantLevel = cudaNumber(req.cudaMin);
    const have = cudaNumber(cuda.driverCuda);
    const driver = versionParts(card.driver ?? f.driverVersion);
    const floor = versionParts(driverMinFor(req.cudaMin));
    if (have !== null && wantLevel !== null) {
      if (have < wantLevel)
        add(
          "block",
          "driver-too-old",
          `The NVIDIA driver supports CUDA ${have}; this needs CUDA ${req.cudaMin} (driver ${driverMinFor(req.cudaMin) ?? "newer"} or newer).`,
        );
    } else if (driver && floor) {
      if (!atLeast(driver, floor))
        add(
          "block",
          "driver-too-old",
          `NVIDIA driver ${card.driver ?? f.driverVersion} is older than ${driverMinFor(req.cudaMin)}, which CUDA ${req.cudaMin} needs.`,
        );
    } else add("limit", "driver-unknown", "The NVIDIA driver version could not be read.");
  }
  if (req.cudaFamily !== null) {
    const ear = require("./engine-install.cjs").SPEECH_CUDA_FAMILY;
    if (req.cudaFamily !== ear)
      add(
        "block",
        "cuda-family",
        `Not needed on this PC: speech runs on CUDA ${ear}, and the CUDA ${req.cudaFamily} libraries would write over its files. The CUDA ${ear} rows do the same work.`,
      );
  }
  // compute capability, only when a probe supplied it (hardwareFacts carries it as gpus[].computeCap)
  if (req.computeCapMin !== null) {
    const cap = positive(card.computeCap ?? f.computeCap);
    if (cap !== null && cap < req.computeCapMin)
      add(
        "block",
        "compute-too-old",
        `This card is compute capability ${cap}; ${req.computeCapMin} or newer is needed.`,
      );
  }
  // video memory on the card itself
  if (req.vramGb !== null) {
    const total = positive(card.vramGb);
    const free = positive(f.gpuFreeGb ?? (f.gpuVendor === "nvidia" ? f.vramFreeGb : null));
    if (total === null)
      add("limit", "vram-unknown", "This card's video memory could not be measured.");
    else if (total < req.vramGb)
      add(
        "block",
        "vram-too-small",
        `Needs ${req.vramGb} GB of video memory; this card has ${total} GB.`,
      );
    else if (free !== null && free < req.vramGb)
      add(
        "limit",
        "vram-busy",
        `Only ${free} GB of video memory is free right now; it needs ${req.vramGb} GB.`,
      );
  }
  // the CUDA libraries themselves are installable, so a missing pair is a caveat that names its own fix
  if (req.cudaLibs) {
    // The wording follows the row: one built for CUDA 13 needs the CUDA 13 libraries, and the CUDA 12 files the PC may
    // hold do not count for it (the probe has not looked for the CUDA 13 files unless it says so).
    if ((cudaNumber(req.cudaMin) ?? 0) >= 13) {
      if (cuda.cuda13LibsFound === true) return;
      add(
        "limit",
        cuda.cuda13LibsFound === false ? "cuda-libs-missing" : "cuda-libs-unknown",
        cuda.cuda13LibsFound === false
          ? "cuBLAS 13 and cuDNN 9 not installed; install the CUDA 13 runtime libraries first."
          : "cuBLAS 13 and cuDNN 9 have not been looked for yet; the CUDA 13 runtime libraries row installs them.",
      );
      return;
    }
    if (cuda.runtimeFilesFound === true || (cuda.cublas12 === true && cuda.cudnn9 === true)) return;
    if (cuda.cublas12 === null && cuda.cudnn9 === null && cuda.runtimeFilesFound === null)
      add("limit", "cuda-libs-unknown", "cuBLAS 12 and cuDNN 9 have not been looked for yet.");
    else {
      const missing = [
        cuda.cublas12 === false ? "cuBLAS 12" : null,
        cuda.cudnn9 === false ? "cuDNN 9" : null,
      ]
        .filter(Boolean)
        .join(" and ");
      add(
        "limit",
        "cuda-libs-missing",
        `${missing || "cuBLAS 12 and cuDNN 9"} not installed; install the CUDA runtime libraries first.`,
      );
    }
  }
}

/** The catalogue split for the UI: row ids by state, in the order given. */
function splitByState(rows) {
  const out = { supported: [], limited: [], unsupported: [] };
  for (const row of Array.isArray(rows) ? rows : []) {
    const state = row?.fit?.state;
    if (STATES.includes(state)) out[state].push(row.id);
  }
  return out;
}

module.exports = {
  STATES,
  DISK_FACTOR,
  BIG_DOWNLOAD_BYTES,
  CUDA_DRIVER_MIN,
  classify,
  selectComputeGpu,
  amdArchRank,
  requirementsOf,
  needsOf,
  driverMinFor,
  splitByState,
};
