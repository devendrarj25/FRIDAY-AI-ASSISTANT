/**
 * The Chromium switches FRIDAY sets for every normal start, in one place a test can read.
 *
 * Features switched off, and why:
 *  - CalculateNativeWinOcclusion: Chromium's own "is this window covered" check marks a minimised or covered window as
 *    hidden and freezes its renderer; restoring it from the taskbar then waits for the page to wake. FRIDAY keeps
 *    listening and working with the window out of sight, so the page is never treated as hidden.
 *  - UseEcoQoSForBackgroundProcess: Chromium puts hidden processes into Windows' EcoQoS ("efficiency mode") class, which
 *    Windows runs on the slowest cores at the lowest clocks. Newer Chromium builds dropped the feature, so this is best
 *    effort: an unknown feature name is ignored. The window process is also raised above normal while it is in use
 *    (electron/process-priority.cjs), and `disable-renderer-backgrounding` stays on.
 *  - WinUseBrowserSpellChecker, HardwareMediaKeyHandling: native spell checking and media keys blocked the UI thread.
 *
 * Graphics: no blanket GPU switch is set. Electron already draws through ANGLE on Direct3D 11 with GPU rasterization
 * where the driver allows it, and `ignore-gpu-blocklist` would force a driver Chromium blocked for a reason. The one
 * opt-in is FRIDAY_GPU_IGNORE_BLOCKLIST=1 ("Try the graphics card anyway"), which stays behind the graphics crash guard
 * (electron/system-health.cjs): after two driver crashes in ten minutes the restart draws in software once.
 *
 * Hybrid laptops (an Intel or AMD integrated chip beside a discrete card): Windows runs a program it has no preference
 * for on the integrated chip, so the window drew on the weak chip while the fast card idled. `highPerformanceSwitch`
 * returns Electron's documented `force_high_performance_gpu` switch (process-local; no Windows setting is written) only
 * when the last start measured the window on the integrated chip beside a discrete card, or this switch already moved
 * it (so it does not flip back and forth between starts). Graphics Off, software drawing after a driver fault, the
 * harness runs and FRIDAY_GPU_PREFERENCE=default leave it out. The crash guard draws in software once
 * after a driver fault and holds it at the third within a day. Its effect on Windows (ANGLE picks the high-performance adapter) is unverified on the owner's PC.
 */
"use strict";

const DISABLED_FEATURES = [
  "CalculateNativeWinOcclusion",
  "UseEcoQoSForBackgroundProcess",
  "WinUseBrowserSpellChecker",
  "HardwareMediaKeyHandling",
];

function disableFeaturesValue() {
  return DISABLED_FEATURES.join(",");
}

/** Switches applied to the GPU path: [name, value?] pairs. Empty unless the owner opted in. */
function gpuSwitches({ env = process.env, softwareMode = false } = {}) {
  if (softwareMode) return [];
  const out = [];
  if (String(env.FRIDAY_GPU_IGNORE_BLOCKLIST || "") === "1") out.push(["ignore-gpu-blocklist"]);
  return out;
}

/**
 * The high-performance adapter switch for a hybrid PC, as [name] pairs (empty or one). `lastWindow` is the record the
 * last start wrote (electron/gpu-manager.cjs readWindowRecord: { integratedActive, discrete, forced }). Pure.
 */
function highPerformanceSwitch({
  lastWindow = null,
  graphicsMode = "auto",
  softwareMode = false,
  harness = false,
  env = process.env,
} = {}) {
  if (softwareMode || harness || graphicsMode === "off") return [];
  if (String(env.FRIDAY_GPU_PREFERENCE || "").toLowerCase() === "default") return [];
  const w = lastWindow && typeof lastWindow === "object" ? lastWindow : null;
  if (!w || !String(w.discrete || "")) return [];
  if (w.integratedActive !== true && w.forced !== true) return [];
  return [["force_high_performance_gpu"]];
}

/** Switches that keep the renderer awake while the window is hidden. */
function backgroundSwitches() {
  return [
    ["disable-renderer-backgrounding"],
    ["disable-background-timer-throttling"],
    ["disable-backgrounding-occluded-windows"],
  ];
}

module.exports = {
  DISABLED_FEATURES,
  disableFeaturesValue,
  gpuSwitches,
  highPerformanceSwitch,
  backgroundSwitches,
};
