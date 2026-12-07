"use strict";
/**
 * The ONE stable identity of this PC: the facts that only change when the owner changes the machine (the processor,
 * its cores, the memory, the graphics cards and their driver, the Windows build and edition, the virtual-machine flag
 * and the FRIDAY drive). Free disk, free memory, the line and the power state are never part of it.
 *
 * `identityOf(input)` gives `{ hash, parts }`; `diffIdentity(a, b)` names the parts that differ. A part one side did
 * not measure (null) is reported as "not measured", never as "unchanged" and never as "changed". Every consumer builds
 * its input with an adapter here (`fromFacts` for the recorded PC facts, `fromPlanPc` for a setup plan's `pc` block,
 * `fromOs` for a process with no record), so the record, the plan and the stage stamps agree on the same PC.
 * Stdlib only, pure, never throws.
 */
const crypto = require("node:crypto");

// 2: the CPU part is cpu-topology.cjs stableIdentity (sockets, SMT and every instruction set join the parts); a PC record
// written with schema 1 no longer matches its own identity and is measured again.
const SCHEMA = 2;
const cpuTopology = require("./cpu-topology.cjs");

/** The parts, in hash order, with the words a table or a log prints for each. */
const PART_LABELS = Object.freeze({
  cpuModel: "processor",
  arch: "architecture",
  physicalCores: "physical cores",
  threads: "processor threads",
  sockets: "processor sockets",
  smt: "simultaneous multithreading",
  hybridCores: "performance and efficiency cores",
  isa: "instruction sets",
  ramGb: "memory",
  gpus: "graphics card",
  cudaDriver: "CUDA driver version",
  osBuild: "Windows build",
  osEdition: "Windows edition",
  vm: "virtual machine",
  rootDrive: "FRIDAY drive",
});
const PART_NAMES = Object.freeze(Object.keys(PART_LABELS));

/**
 * An NVIDIA driver as the number the vendor prints ("551.61"): Windows reports it as 31.0.15.5161 (WMI, when nvidia-smi
 * is silent) and carries it in the last five digits. Anything else is returned unchanged, so an unknown text stays unknown.
 */
function nvidiaDriverNumber(driver) {
  const raw = String(driver ?? "").trim();
  const win = /^\d+\.\d+\.(\d+)\.(\d+)$/.exec(raw);
  if (!win) return driver;
  const digits = `${win[1]}${win[2]}`.replace(/^0+/, "");
  return digits.length >= 5 ? `${digits.slice(-5, -2)}.${digits.slice(-2)}` : driver;
}

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => {
  if (v === null || v === undefined || typeof v === "object") return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s && s.toLowerCase() !== "unknown" ? s : null;
};
const positive = (v) => {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const whole = (v) => {
  const n = positive(v);
  return n !== null && Number.isInteger(n) ? n : null;
};
const step = (v, size) => {
  const n = positive(v);
  return n === null ? null : Math.round(n / size) * size;
};
const bool = (v) => (typeof v === "boolean" ? v : null);

function gpuRow(g) {
  if (!isRecord(g)) return null;
  const name = text(g.name);
  if (!name) return null;
  const vram = step(g.vramGb, 1);
  const cap = positive(g.computeCap);
  return [name.toLowerCase(), vram, text(g.driver), cap === null ? null : String(cap)].join("|");
}

/** The cleaned parts of a normalized input. A part that was not measured is null. */
function partsOf(input) {
  const src = isRecord(input) ? input : {};
  const rows = Array.isArray(src.gpus) ? src.gpus.map(gpuRow).filter(Boolean).sort() : null;
  // The CPU part is cpu-topology.cjs stableIdentity: the one description of cores, SMT, sockets and instruction sets.
  const topo = cpuTopology.stableIdentity({
    sockets: whole(src.sockets),
    physicalCores: whole(src.physicalCores),
    logicalThreads: whole(src.threads),
    performanceCores: whole(src.pCores),
    efficiencyCores: whole(src.eCores),
    smt: bool(src.smt),
    isa: {
      avx2: bool(src.avx2),
      avx512: bool(src.avx512),
      amx: bool(src.amx),
      neon: bool(src.neon),
      sve: bool(src.sve),
      fma: bool(src.fma),
    },
  });
  const hybrid =
    topo.performanceCores !== null || topo.efficiencyCores !== null
      ? `${topo.performanceCores ?? 0}P+${topo.efficiencyCores ?? 0}E`
      : null;
  const isa = Object.entries(topo.isa)
    .filter(([, on]) => on === true)
    .map(([name]) => name);
  const drive = text(src.rootDrive);
  return {
    cpuModel: text(src.cpuModel)?.toLowerCase() ?? null,
    arch: text(src.arch)?.toLowerCase() ?? null,
    physicalCores: whole(src.physicalCores),
    threads: whole(src.threads),
    sockets: topo.sockets,
    smt: topo.smt,
    hybridCores: hybrid,
    isa: isa.length ? isa.join(",") : null,
    ramGb: step(src.ramGb, 0.5),
    gpus: rows,
    cudaDriver: text(src.cudaDriver),
    osBuild: text(src.osBuild),
    osEdition: text(src.osEdition)?.toLowerCase() ?? null,
    vm: bool(src.vm),
    rootDrive: drive ? drive.replace(/[:\\/]+$/, "").toUpperCase() : null,
  };
}

function hashOf(parts) {
  const basis = { v: SCHEMA, ...parts };
  return crypto.createHash("sha256").update(JSON.stringify(basis)).digest("hex").slice(0, 32);
}

/** `{ hash, parts }` for a normalized input. Equal PCs give equal hashes; any stable part that moves flips it. */
function identityOf(input) {
  try {
    const parts = partsOf(input);
    return { schema: SCHEMA, hash: hashOf(parts), parts };
  } catch {
    const parts = partsOf(null);
    return { schema: SCHEMA, hash: hashOf(parts), parts };
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The parts that differ between two identities (`{ parts }` objects or inputs): `[{ part, label, state, before, now }]`,
 * `state` being "changed" (both sides measured it and it differs) or "not measured" (only one side has a value).
 * Equal parts are not listed.
 */
function diffIdentity(before, now) {
  const pick = (x) => (isRecord(x) && isRecord(x.parts) ? x.parts : partsOf(x));
  const a = pick(before);
  const b = pick(now);
  const out = [];
  for (const part of PART_NAMES) {
    const x = a[part] ?? null;
    const y = b[part] ?? null;
    if (x === null && y === null) continue;
    if (x === null || y === null) {
      out.push({ part, label: PART_LABELS[part], state: "not measured", before: x, now: y });
    } else if (!same(x, y)) {
      out.push({ part, label: PART_LABELS[part], state: "changed", before: x, now: y });
    }
  }
  return out;
}

/** The labels of the parts both sides measured and that differ ([] means the same PC as far as it was measured). */
function changedParts(before, now) {
  return diffIdentity(before, now)
    .filter((d) => d.state === "changed")
    .map((d) => d.label);
}

/** The labels of the parts at least one side did not measure. */
function unmeasuredParts(before, now) {
  return diffIdentity(before, now)
    .filter((d) => d.state === "not measured")
    .map((d) => d.label);
}

/** Input from the recorded PC facts (electron/hardware.cjs hardwareFacts, as pc-measure.json holds them). */
function fromFacts(facts) {
  const f = isRecord(facts) ? facts : {};
  if (f.probeFailed === true) return {};
  const cpu = isRecord(f.cpu) ? f.cpu : {};
  const os = isRecord(f.os) ? f.os : {};
  const cuda = isRecord(f.cuda) ? f.cuda : {};
  const gpus = Array.isArray(f.gpus) ? f.gpus : null;
  const lead = gpus && gpus.length ? gpus[0] : null;
  return {
    cpuModel: cpu.model,
    arch: f.arch ?? cpu.arch,
    physicalCores: cpu.physicalCores,
    threads: cpu.logicalCores ?? cpu.threads,
    sockets: cpu.sockets,
    smt: cpu.smt,
    // cpu-topology names (performanceCores / efficiencyCores); pCores / eCores stay for a record that used them
    pCores: cpu.performanceCores ?? cpu.pCores,
    eCores: cpu.efficiencyCores ?? cpu.eCores,
    avx2: cpu.avx2,
    avx512: cpu.avx512,
    amx: f.amx,
    neon: cpu.isa?.neon,
    sve: cpu.isa?.sve,
    fma: cpu.fma ?? cpu.isa?.fma,
    ramGb: f.ramGb,
    // The same cards the plan counts (an integrated part shares system memory and is no graphics card), the same driver text.
    gpus:
      gpus &&
      gpus
        .filter((g) => isRecord(g) && g.integrated !== true)
        .map((g) => {
          const driver = g.driver ?? (g === lead ? f.driverVersion : null);
          return {
            ...g,
            driver: g.vendor === "nvidia" && driver ? nvidiaDriverNumber(driver) : driver,
          };
        }),
    cudaDriver: f.cudaDriverVersion ?? cuda.driverCuda,
    osBuild: os.buildFull ?? os.build,
    osEdition: os.edition,
    vm: isRecord(f.vm) ? f.vm.isVirtual : null,
    rootDrive: f.dataRootDrive,
  };
}

/** Input from a setup plan's `pc` block (electron/setup-plan.cjs pcOf). */
function fromPlanPc(pc) {
  const p = isRecord(pc) ? pc : {};
  const os = isRecord(p.os) ? p.os : {};
  return {
    cpuModel: p.cpuModel,
    arch: p.arch,
    physicalCores: p.cpuCores,
    threads: p.cpuThreads,
    sockets: p.sockets,
    smt: p.smt,
    pCores: p.performanceCores ?? p.pCores,
    eCores: p.efficiencyCores ?? p.eCores,
    avx2: p.avx2,
    avx512: p.avx512,
    amx: p.amx,
    neon: p.neon,
    sve: p.sve,
    fma: p.fma,
    ramGb: p.ramGb,
    gpus: Array.isArray(p.gpus) ? p.gpus : null,
    cudaDriver: p.cudaVersion,
    osBuild: os.build,
    osEdition: os.edition,
    vm: typeof p.vm === "boolean" ? p.vm : null,
    rootDrive: p.rootDrive,
  };
}

/** What a bare process knows with no record and no probe: processor, threads, memory, architecture (never the GPU). */
function fromOs({ cpus, totalmem, arch } = {}) {
  const list = Array.isArray(cpus) ? cpus : [];
  return {
    cpuModel: list[0]?.model,
    threads: list.length || null,
    ramGb: Number(totalmem) / 1024 ** 3,
    arch,
  };
}

module.exports = {
  SCHEMA,
  PART_NAMES,
  PART_LABELS,
  nvidiaDriverNumber,
  identityOf,
  diffIdentity,
  changedParts,
  unmeasuredParts,
  fromFacts,
  fromPlanPc,
  fromOs,
};
