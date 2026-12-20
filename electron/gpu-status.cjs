/**
 * What Chromium is really doing with the graphics card, in one line for the boot screen and the log.
 *
 * `app.getGPUFeatureStatus()` answers per feature ("enabled_on", "disabled_software", "unavailable_off" ...). A window
 * that is drawn in software looks like a slow app on a fast PC, so the boot screen says plainly whether the card is
 * used and, when it is not, why (a driver fault FRIDAY remembered, a blocklisted driver, or the software switch).
 * Pure: the status object is passed in.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const USED = /^enabled/;
const NOT_USED = /^(disabled|unavailable)/;

/**
 * How the window is composited, read early from `app.getGPUFeatureStatus()` so software drawing is flagged before the
 * first sample: `drawing` is "hardware", "software" or "unknown" (the status has not reported compositing yet, which is
 * never taken as software). `softwareMode` is FRIDAY's own driver-fault fallback. Pure.
 */
function compositingState(status, { softwareMode = false } = {}) {
  const compositing =
    status && typeof status === "object" ? String(status.gpu_compositing || "") : "";
  if (softwareMode) return { drawing: "software", compositing, software: true };
  if (USED.test(compositing)) return { drawing: "hardware", compositing, software: false };
  if (NOT_USED.test(compositing)) return { drawing: "software", compositing, software: true };
  return { drawing: "unknown", compositing, software: false };
}

/**
 * @param status the object `app.getGPUFeatureStatus()` returns (or null when unavailable)
 * @param opts   `softwareMode`: FRIDAY itself switched to software drawing after repeated graphics-driver crashes
 */
function summarizeGpu(status, { softwareMode = false } = {}) {
  if (softwareMode) {
    return {
      accelerated: false,
      text: "Graphics: software drawing for this start (the graphics driver crashed before; the next start tries the card again)",
    };
  }
  if (!status || typeof status !== "object") {
    return { accelerated: null, text: "Graphics: status not reported yet" };
  }
  const compositing = String(status.gpu_compositing || "");
  const raster = String(status.rasterization || "");
  if (USED.test(compositing)) {
    const parts = ["compositing"];
    if (USED.test(raster)) parts.push("rasterization");
    if (USED.test(String(status.video_decode || ""))) parts.push("video");
    return { accelerated: true, text: `Graphics: card in use (${parts.join(", ")})` };
  }
  const why = compositing || raster || "unknown";
  return {
    accelerated: false,
    text: `Graphics: window drawn in software (${why}); the card is not used for the window`,
  };
}

const VENDORS = {
  4318: "NVIDIA",
  4098: "AMD",
  32902: "Intel",
  5140: "Microsoft",
  5045: "Qualcomm",
};

/** One adapter of `getGPUInfo("basic").gpuDevice`, in the plain shape the report and the CLI Doctor read. */
function adapterOf(device) {
  const vendorId = Number(device?.vendorId) || 0;
  return {
    vendor: VENDORS[vendorId] || (vendorId ? `0x${vendorId.toString(16)}` : "unknown"),
    device:
      device?.deviceString || (device?.deviceId ? `0x${Number(device.deviceId).toString(16)}` : ""),
    driver: [device?.driverVendor, device?.driverVersion].filter(Boolean).join(" "),
    active: Boolean(device?.active),
  };
}

/**
 * Hybrid laptops: which adapter draws the window, and whether a faster card sits unused. Pure; reads only the adapter
 * list. Intel (or an AMD iGPU beside an NVIDIA card) drawing while a discrete card is present is "integrated active".
 * It only describes; the one reversible fix (the per-app Windows graphics preference) stays the owner's Doctor press.
 */
function hybridVerdict(adapters, active) {
  const list = Array.isArray(adapters) ? adapters.filter(Boolean) : [];
  const now = active && typeof active === "object" ? active : list.find((a) => a.active) || null;
  if (!now || list.length < 2)
    return { hybrid: list.length > 1, integratedActive: false, discrete: "", note: "" };
  const others = list.filter(
    (a) => a !== now && a.device !== now.device && a.vendor !== "Microsoft",
  );
  const discrete =
    others.find((a) => a.vendor === "NVIDIA") ||
    (now.vendor === "Intel" ? others.find((a) => a.vendor === "AMD") : null) ||
    null;
  const integratedActive =
    Boolean(discrete) &&
    (now.vendor === "Intel" || (now.vendor === "AMD" && discrete.vendor === "NVIDIA"));
  const label = (a) => `${a.vendor} ${a.device}`.trim();
  return {
    hybrid: true,
    integratedActive,
    discrete: discrete ? label(discrete) : "",
    note: integratedActive
      ? `drawing on ${label(now)} (integrated); ${label(discrete)} is present but not used for the window`
      : `drawing on ${label(now)}`,
  };
}

const stateOf = (status, key) => String((status && status[key]) || "unknown");

/**
 * The full graphics report: which card Chromium chose, how it draws (ANGLE backend), what is on the card and what is in
 * software, and the one-line text. `info` is `await app.getGPUInfo("basic")`. Pure; never throws.
 */
function describeGpu(
  status,
  info,
  { softwareMode = false, preference = "", fallback = null } = {},
) {
  const short = summarizeGpu(status, { softwareMode });
  const devices = info && Array.isArray(info.gpuDevice) ? info.gpuDevice : [];
  const active = devices.find((device) => device && device.active) || devices[0] || null;
  const aux = (info && info.auxAttributes) || {};
  const vendorId = active ? Number(active.vendorId) : 0;
  const features = {
    compositing: stateOf(status, "gpu_compositing"),
    rasterization: stateOf(status, "rasterization"),
    canvas2d: stateOf(status, "2d_canvas"),
    webgl: stateOf(status, "webgl"),
    webgl2: stateOf(status, "webgl2"),
    webgpu: stateOf(status, "webgpu"),
    videoDecode: stateOf(status, "video_decode"),
    graphite: stateOf(status, "skia_graphite"),
  };
  const software = Object.entries(features)
    .filter(([, value]) => /software/.test(value))
    .map(([key]) => key);
  const adapters = devices
    .filter(Boolean)
    .map((device) => adapterOf(device))
    .filter((a) => a.vendor !== "unknown" || a.device);
  const adapter = active
    ? {
        vendor: VENDORS[vendorId] || (vendorId ? `0x${vendorId.toString(16)}` : "unknown"),
        device:
          active.deviceString ||
          (active.deviceId ? `0x${Number(active.deviceId).toString(16)}` : ""),
        driver: [active.driverVendor, active.driverVersion].filter(Boolean).join(" "),
      }
    : null;
  const angle = typeof aux.glImplementationParts === "string" ? aux.glImplementationParts : "";
  let softwareReason = "";
  if (softwareMode) softwareReason = "graphics driver crashed before (software mode)";
  else if (short.accelerated === false) {
    softwareReason = /disabled_software/.test(features.compositing)
      ? "the driver is blocked or unavailable, so Chromium draws in software"
      : `compositing is ${features.compositing}`;
  }
  const verdict = hybridVerdict(adapters, adapter ? { ...adapter } : null);
  const drawing = compositingState(status, { softwareMode });
  const hybrid = aux.optimus === true || aux.amdSwitchable === true;
  const detail = [
    adapter ? `${adapter.vendor} ${adapter.device}`.trim() : "",
    verdict.integratedActive ? verdict.note : "",
    angle ? `ANGLE ${angle}` : "",
    hybrid ? "switchable graphics" : "",
    preference ? `Windows preference: ${preference}` : "",
    software.length ? `in software: ${software.join(", ")}` : "",
    fallback && fallback.mode === "probing" ? "card tried again after an earlier driver fault" : "",
    fallback && fallback.held ? "held in software today (Try the graphics card again)" : "",
  ].filter(Boolean);
  return {
    accelerated: short.accelerated,
    adapter,
    adapters,
    angle,
    features,
    softwareFeatures: software,
    softwareReason,
    hybrid,
    integratedActive: verdict.integratedActive,
    discreteAvailable: verdict.discrete,
    guardSoftwareMode: Boolean(softwareMode),
    /** How the window is composited now: "hardware", "software" or "unknown" (not reported yet). */
    drawing: drawing.drawing,
    /** The graphics-fallback state: mode (hardware, probing, software), why, strikes and whether it is held. */
    fallback: fallback && typeof fallback === "object" ? fallback : null,
    preference,
    text: detail.length ? `${short.text} · ${detail.join(" · ")}` : short.text,
  };
}

/* ---------------------------------------------------------------------------------------------------------------
 * The record the CLI Doctor reads. The app writes <root>/runtime/gpu-status.json on every `gpu-info-update`, so
 * `npm run doctor` (a separate process that cannot ask Chromium) shows the same "Window graphics" answer as the in-app
 * Doctor. Small, atomic (temp file, then rename), never throws, and rewritten only when the answer changed.
 * ------------------------------------------------------------------------------------------------------------- */

const RECORD_SCHEMA = 1;
const recordFile = (root) => path.join(root, "runtime", "gpu-status.json");

/** The record of one `describeGpu` report. Pure. `at` is an ISO time the caller supplies. */
function statusRecord(report, { at = null } = {}) {
  const r = report && typeof report === "object" ? report : {};
  const fb = r.fallback && typeof r.fallback === "object" ? r.fallback : null;
  return {
    schema: RECORD_SCHEMA,
    at,
    accelerated: typeof r.accelerated === "boolean" ? r.accelerated : null,
    adapter: r.adapter && typeof r.adapter === "object" ? r.adapter : null,
    adapters: Array.isArray(r.adapters) ? r.adapters : [],
    hybrid: Boolean(r.hybrid),
    // A hybrid PC whose window draws on the integrated chip beside a discrete card (hybridVerdict), so the CLI Doctor and
    // the next start know it without asking Chromium.
    integratedActive: r.integratedActive === true,
    discreteAvailable: typeof r.discreteAvailable === "string" ? r.discreteAvailable : "",
    angle: typeof r.angle === "string" ? r.angle : "",
    softwareFeatures: Array.isArray(r.softwareFeatures) ? r.softwareFeatures : [],
    softwareReason: typeof r.softwareReason === "string" ? r.softwareReason : "",
    softwareMode: Boolean(r.guardSoftwareMode),
    fallback: fb
      ? {
          mode: String(fb.mode || ""),
          strikes: Number(fb.strikes) || 0,
          held: Boolean(fb.held),
          reason: typeof fb.reason === "string" ? fb.reason : "",
        }
      : null,
    text: typeof r.text === "string" ? r.text : "",
  };
}

/** The same answer without the clock, so an unchanged report does not rewrite the file. */
const sameAnswer = (a, b) =>
  JSON.stringify({ ...a, at: null }) === JSON.stringify({ ...b, at: null });

function readStatus(root, { readFile = fs.readFileSync } = {}) {
  if (!root) return null;
  try {
    const rec = JSON.parse(readFile(recordFile(root), "utf8"));
    return rec && typeof rec === "object" && rec.schema === RECORD_SCHEMA ? rec : null;
  } catch {
    return null;
  }
}

/**
 * Write the record. Returns "written", "unchanged" or "failed" (a read-only data root is a quiet no-op: the CLI then
 * falls back to its own Windows probe). `deps` are injected by tests.
 */
function writeStatus(root, report, deps = {}) {
  if (!root) return "failed";
  const fsm = deps.fs || fs;
  const now = deps.now || (() => new Date());
  try {
    const next = statusRecord(report, { at: now().toISOString() });
    const prev = readStatus(root, { readFile: fsm.readFileSync.bind(fsm) });
    if (prev && sameAnswer(prev, next)) return "unchanged";
    const file = recordFile(root);
    fsm.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fsm.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    fsm.renameSync(tmp, file);
    return "written";
  } catch {
    return "failed";
  }
}

module.exports = {
  compositingState,
  hybridVerdict,
  summarizeGpu,
  describeGpu,
  statusRecord,
  readStatus,
  writeStatus,
  recordFile,
  RECORD_SCHEMA,
};
