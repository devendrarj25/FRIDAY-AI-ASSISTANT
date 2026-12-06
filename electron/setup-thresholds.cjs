/**
 * The numbers setup judges a PC by, in ONE place (config/setup-thresholds.json): the two disk lines of the preflight and
 * Doctor, the 30 percent plan headroom, the share of the nominal memory a PC must report, the training-kit floors and
 * the display-driver floors. electron/setup-plan.cjs, electron/plan-platform.cjs, scripts/setup-training.cjs and
 * scripts/doctor-probes.cjs all read it here, so a floor is never a second copy that can drift.
 */
"use strict";

const DEFAULTS = Object.freeze({
  diskStopGb: 8,
  diskLowGb: 25,
  planHeadroom: 1.3,
  ramSlack: 0.93,
  training: Object.freeze({ minFreeGb: 60, minVramMb: 6000, diskMarginGb: 20, liteReserveGb: 2 }),
  driverFloors: Object.freeze({
    nvidia: Object.freeze({
      min: "525.60",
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
  const nv = isRecord(d.nvidia) ? d.nvidia : {};
  const tiers = (Array.isArray(nv.tiers) ? nv.tiers : DEFAULTS.driverFloors.nvidia.tiers)
    .filter((x) => isRecord(x) && x.driver && x.cuda)
    .map((x) => ({ driver: String(x.driver), cuda: String(x.cuda) }));
  const date = (row, key) =>
    /^\d{4}-\d{2}-\d{2}$/.test(String(row?.[key] ?? ""))
      ? String(row[key])
      : DEFAULTS.driverFloors.amd[key];
  const out = {
    diskStopGb: positive(f.diskStopGb, DEFAULTS.diskStopGb),
    diskLowGb: positive(f.diskLowGb, DEFAULTS.diskLowGb),
    planHeadroom: positive(f.planHeadroom, DEFAULTS.planHeadroom),
    ramSlack: positive(f.ramSlack, DEFAULTS.ramSlack),
    training: {
      minFreeGb: positive(t.minFreeGb, DEFAULTS.training.minFreeGb),
      minVramMb: positive(t.minVramMb, DEFAULTS.training.minVramMb),
      diskMarginGb: positive(t.diskMarginGb, DEFAULTS.training.diskMarginGb),
      liteReserveGb: positive(t.liteReserveGb, DEFAULTS.training.liteReserveGb),
    },
    driverFloors: {
      nvidia: { min: String(nv.min || DEFAULTS.driverFloors.nvidia.min), tiers },
      amd: { minDriverDate: date(d.amd, "minDriverDate") },
      intel: { minDriverDate: date(d.intel, "minDriverDate") },
    },
  };
  if (raw === undefined) memo = out;
  return out;
}

module.exports = { load, DEFAULTS };
