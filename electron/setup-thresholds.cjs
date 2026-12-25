/**
 * The numbers setup judges a PC by, in ONE place (config/setup-thresholds.json): the two disk lines of the preflight and
 * Doctor, the free space the build needs, the 30 percent plan headroom, the share of the nominal memory a PC must report, the training-kit floors and
 * the display-driver floors. electron/setup-plan.cjs, electron/plan-platform.cjs, scripts/setup-training.cjs and
 * scripts/doctor-probes.cjs all read it here, so a floor is never a second copy that can drift.
 */
"use strict";

const DEFAULTS = Object.freeze({
  diskStopGb: 8,
  diskLowGb: 25,
  // free space the CMD build needs on the checkout's drive (scripts/build-pipeline.cjs); setup run by the build keeps it
  buildNeedGb: 15,
  planHeadroom: 1.3,
  ramSlack: 0.93,
  osMinBuild: 22000,
  ramFloorGb: 8,
  ramCeilingGb: 64,
  training: Object.freeze({ minFreeGb: 60, minVramMb: 6000, diskMarginGb: 20, liteReserveGb: 2 }),
  driverFloors: Object.freeze({
    nvidia: Object.freeze({
      min: "527.41",
      tiers: Object.freeze([
        Object.freeze({ driver: "570.65", cuda: "12.8" }),
        Object.freeze({ driver: "576.02", cuda: "12.9" }),
        Object.freeze({ driver: "580", cuda: "13" }),
      ]),
    }),
    amd: Object.freeze({ minDriverDate: "2022-01-01" }),
    intel: Object.freeze({ minDriverDate: "2022-01-01" }),
  }),
});

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const positive = (v, fallback) =>
  Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback;

let memo = null;

/**
 * The NVIDIA floors, derived from config/gpu-driver-floors.json (the one source, read from the NVIDIA CUDA release notes):
 * `min` is `unusableBelow` (no CUDA 12 build runs under it) and `tiers` are the CUDA releases from the required one up, oldest
 * first, with a whole CUDA ("13.0") written as "13". The built-in DEFAULTS answer only when that file cannot be read.
 */
function nvidiaFloors() {
  try {
    const f = require("./gpu-driver.cjs").loadFloors().nvidia;
    const cudaNo = (c) => require("./cuda-tags.cjs").cudaNumber(c);
    const tiers = f.cuda
      .filter((r) => cudaNo(r.cuda) >= cudaNo(f.requiredCuda))
      .sort((a, b) => cudaNo(a.cuda) - cudaNo(b.cuda))
      .map((r) => ({ driver: String(r.minDriver), cuda: String(r.cuda).replace(/\.0$/, "") }));
    if (f.unusableBelow && tiers.length) return { min: String(f.unusableBelow), tiers };
  } catch {
    /* the defaults below */
  }
  return {
    min: DEFAULTS.driverFloors.nvidia.min,
    tiers: DEFAULTS.driverFloors.nvidia.tiers.map((t) => ({ ...t })),
  };
}

/** The merged thresholds. `raw` (tests) replaces the file; otherwise the file is read once. Never throws. */
function load(raw) {
  if (raw === undefined && memo) return memo;
  let file = raw;
  if (file === undefined) {
    try {
      file = require("./resource-paths.cjs").readConfigJson("setup-thresholds.json", null)?.value;
    } catch {
      file = null;
    }
  }
  const f = isRecord(file) ? file : {};
  const t = isRecord(f.training) ? f.training : {};
  const d = isRecord(f.driverFloors) ? f.driverFloors : {};
  const nv = nvidiaFloors();
  const date = (row, key) =>
    /^\d{4}-\d{2}-\d{2}$/.test(String(row?.[key] ?? ""))
      ? String(row[key])
      : DEFAULTS.driverFloors.amd[key];
  const out = {
    diskStopGb: positive(f.diskStopGb, DEFAULTS.diskStopGb),
    diskLowGb: positive(f.diskLowGb, DEFAULTS.diskLowGb),
    buildNeedGb: positive(f.buildNeedGb, DEFAULTS.buildNeedGb),
    planHeadroom: positive(f.planHeadroom, DEFAULTS.planHeadroom),
    ramSlack: positive(f.ramSlack, DEFAULTS.ramSlack),
    osMinBuild: positive(f.osMinBuild, DEFAULTS.osMinBuild),
    ramFloorGb: positive(f.ramFloorGb, DEFAULTS.ramFloorGb),
    ramCeilingGb: positive(f.ramCeilingGb, DEFAULTS.ramCeilingGb),
    training: {
      minFreeGb: positive(t.minFreeGb, DEFAULTS.training.minFreeGb),
      minVramMb: positive(t.minVramMb, DEFAULTS.training.minVramMb),
      diskMarginGb: positive(t.diskMarginGb, DEFAULTS.training.diskMarginGb),
      liteReserveGb: positive(t.liteReserveGb, DEFAULTS.training.liteReserveGb),
    },
    driverFloors: {
      nvidia: nv,
      amd: { minDriverDate: date(d.amd, "minDriverDate") },
      intel: { minDriverDate: date(d.intel, "minDriverDate") },
    },
  };
  if (raw === undefined) memo = out;
  return out;
}

/**
 * The ONE planning RAM: the measured total capped at the ceiling (64 GB). A PC that reports nothing measurable plans as
 * the floor (never as a smaller PC). The real total is still what the PC view reports.
 */
function planRamGb(measuredGb, raw) {
  const t = load(raw);
  const n = Number(measuredGb);
  if (!Number.isFinite(n) || n <= 0) return t.ramFloorGb;
  return Math.min(n, t.ramCeilingGb);
}

/**
 * The floor of FRIDAY: Windows 11 (build 22000 or newer, every edition) and 8 GB of RAM, CPU-only is enough. A PC reports
 * a little under its nominal memory (7.7 GB for 8 GB), so the RAM test uses the same slack as the plan. Returns
 * { supported, reasons: [{ kind: "os"|"ram", measured, floor }], text }; `text` is the one true notice. A missing
 * measurement is not a failure (unknown stays unknown).
 */
function floorCheck(facts, raw) {
  const t = load(raw);
  const build = Number(facts?.osBuild ?? facts?.build);
  // The RAM installed wins over the usable total when it was measured: an APU's graphics reserve (an 8 GB laptop that
  // shows 5.9 to 7.4 GB usable) does not put a PC below the floor. The plan keeps budgeting with the usable figure.
  const usable = Number(facts?.ramGb ?? facts?.ramTotal);
  const installed = Number(facts?.ramInstalledGb);
  const ram =
    Number.isFinite(installed) && installed > 0 && !(installed < usable) ? installed : usable;
  const reasons = [];
  if (Number.isFinite(build) && build > 0 && build < t.osMinBuild) {
    reasons.push({ kind: "os", measured: build, floor: t.osMinBuild });
  }
  if (Number.isFinite(ram) && ram > 0 && ram < t.ramFloorGb * t.ramSlack) {
    reasons.push({ kind: "ram", measured: Math.round(ram * 10) / 10, floor: t.ramFloorGb });
  }
  const text = reasons.length
    ? `This PC is below what FRIDAY needs (${reasons
        .map((r) =>
          r.kind === "os"
            ? `Windows build ${r.measured}, the floor is Windows 11 (build ${r.floor}, any edition)`
            : `${r.measured} GB of RAM, the floor is ${r.floor} GB (CPU-only is enough)`,
        )
        .join("; ")}). Setup stops here.`
    : "";
  return { supported: reasons.length === 0, reasons, text };
}

module.exports = { load, DEFAULTS, planRamGb, floorCheck };
