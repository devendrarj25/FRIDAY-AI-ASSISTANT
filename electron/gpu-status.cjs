/**
 * What Chromium is really doing with the graphics card, in one line for the boot screen and the log.
 *
 * `app.getGPUFeatureStatus()` answers per feature ("enabled_on", "disabled_software", "unavailable_off" ...). A window
 * that is drawn in software looks like a slow app on a fast PC, so the boot screen says plainly whether the card is
 * used and, when it is not, why (a driver fault FRIDAY remembered, a blocklisted driver, or the software switch).
 * Pure: the status object is passed in.
 */
"use strict";

const USED = /^enabled/;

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
  const hybrid = aux.optimus === true || aux.amdSwitchable === true;
  const detail = [
    adapter ? `${adapter.vendor} ${adapter.device}`.trim() : "",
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
    angle,
    features,
    softwareFeatures: software,
    softwareReason,
    hybrid,
    guardSoftwareMode: Boolean(softwareMode),
    /** The graphics-fallback state: mode (hardware, probing, software), why, strikes and whether it is held. */
    fallback: fallback && typeof fallback === "object" ? fallback : null,
    preference,
    text: detail.length ? `${short.text} · ${detail.join(" · ")}` : short.text,
  };
}

module.exports = { summarizeGpu, describeGpu };
