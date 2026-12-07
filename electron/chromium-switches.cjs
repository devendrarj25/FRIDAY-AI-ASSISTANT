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
 * (electron/system-health.cjs): two driver crashes still fall back to software drawing.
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

/** Switches that keep the renderer awake while the window is hidden. */
function backgroundSwitches() {
  return [
    ["disable-renderer-backgrounding"],
    ["disable-background-timer-throttling"],
    ["disable-backgrounding-occluded-windows"],
  ];
}

module.exports = { DISABLED_FEATURES, disableFeaturesValue, gpuSwitches, backgroundSwitches };
