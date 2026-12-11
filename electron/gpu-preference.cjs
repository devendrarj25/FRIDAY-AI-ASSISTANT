/**
 * FRIDAY · use the fast graphics card on a PC that has two.
 *
 * A laptop with an integrated and a discrete graphics chip (Intel or AMD plus NVIDIA, "Optimus"/"switchable graphics")
 * runs an app on the integrated one unless Windows is told otherwise, so FRIDAY's window drew with the weak chip while
 * the strong one idled: low frame rates and stutter with the same work. Windows keeps that choice per program in
 * Settings → System → Display → Graphics, as a value named after the program's path under
 * `HKCU\Software\Microsoft\DirectX\UserGpuPreferences` (`GpuPreference=2;` is "High performance"). Chromium picks the
 * adapter Windows lists first, so this one value is the whole fix. It takes effect from the next start of FRIDAY.
 *
 * FRIDAY never writes it on its own: the Doctor row "Graphics card preference" reports what Windows has (`inspect`, a
 * read-only query) and offers "Use the fast graphics card for FRIDAY" as its fix, which runs `ensureHighPerformance` only
 * when the owner presses it. The owner's own choice is never changed: a value that already exists for this program stays
 * as it is (including "Power saving" set on purpose). A PC with one graphics chip has nothing to choose. The uninstaller
 * removes the value. The portable EXE runs from a different temporary folder each time, so it writes nothing.
 * `FRIDAY_GPU_PREFERENCE=default` turns it off.
 */
"use strict";

const KEY = "HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences";
const HIGH_PERFORMANCE = "GpuPreference=2;";

function wanted({ platform = process.platform, env = process.env, portable = false } = {}) {
  if (platform !== "win32" || portable) return false;
  if (env.FRIDAY_READINESS === "1" || env.FRIDAY_BOOT_SELFTEST) return false;
  return String(env.FRIDAY_GPU_PREFERENCE || "").toLowerCase() !== "default";
}

/** `reg` as a promise that never rejects: { code, out }. */
function runReg(execFile, args) {
  return new Promise((resolve) => {
    try {
      execFile("reg", args, { windowsHide: true, timeout: 8000 }, (error, stdout) => {
        resolve({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          out: String(stdout || ""),
        });
      });
    } catch {
      resolve({ code: 1, out: "" });
    }
  });
}

/**
 * What Windows has for this program, by a read-only query: `{ state: "set", value }`, `{ state: "not-set" }` or
 * `{ state: "na", reason }` (not Windows, portable, switched off, no path). Never writes, never throws.
 */
async function inspect({ exe, execFile, ...rest } = {}) {
  if (!wanted(rest)) return { state: "na", reason: "not wanted here" };
  if (!exe || !execFile) return { state: "na", reason: "no program path" };
  const existing = await runReg(execFile, ["query", KEY, "/v", exe]);
  if (existing.code === 0 && existing.out.includes(exe)) {
    const value = /GpuPreference=(\d)/.exec(existing.out);
    return { state: "set", value: value ? value[1] : "" };
  }
  return { state: "not-set" };
}

/**
 * The Doctor row. `adapters` is how many graphics chips Chromium reports: with one there is nothing to choose, with two
 * or more (a laptop with a discrete card) the fix is offered while Windows has no preference for FRIDAY.
 */
function doctorRow(found, adapters = 0) {
  const base = {
    id: "gpu-preference",
    label: "Graphics card preference",
    group: "Hardware",
    fixable: false,
  };
  if (!found || found.state === "na") return null;
  if (found.state === "set") {
    const text = { 1: "Power saving", 2: "High performance" }[found.value] || "set by you";
    return {
      ...base,
      status: "Ready",
      detail: `Windows has a graphics preference for FRIDAY: ${text}.`,
    };
  }
  if (adapters < 2) {
    return {
      ...base,
      status: "Ready",
      detail: "This PC has one graphics chip: there is nothing to choose.",
    };
  }
  return {
    ...base,
    status: "Warning",
    detail: `This PC has ${adapters} graphics chips and Windows has no preference for FRIDAY, so it may draw on the weaker one.`,
    cause: "FRIDAY never changes a Windows setting by itself.",
    fix: "Use the fast graphics card for FRIDAY: sets this one per-user value (Settings, System, Display, Graphics). It applies from the next start and you can undo it there.",
    fixable: true,
  };
}

/**
 * Sets "High performance" for the program when Windows has no preference for it yet. Called only from the Doctor fix
 * the owner presses. Resolves { changed, reason }; never throws.
 */
async function ensureHighPerformance({ exe, execFile, log = () => {}, ...rest } = {}) {
  if (!wanted(rest)) return { changed: false, reason: "not wanted here" };
  if (!exe || !execFile) return { changed: false, reason: "no program path" };
  const existing = await runReg(execFile, ["query", KEY, "/v", exe]);
  if (existing.code === 0 && existing.out.includes(exe)) {
    return { changed: false, reason: "Windows already has a graphics preference for FRIDAY" };
  }
  const written = await runReg(execFile, [
    "add",
    KEY,
    "/v",
    exe,
    "/t",
    "REG_SZ",
    "/d",
    HIGH_PERFORMANCE,
    "/f",
  ]);
  if (written.code !== 0) {
    log(`graphics preference not set (reg add exit ${written.code})`);
    return { changed: false, reason: "the registry refused the value" };
  }
  log("graphics preference set to High performance for FRIDAY (applies from the next start)");
  return { changed: true, reason: "set to High performance" };
}

module.exports = { KEY, HIGH_PERFORMANCE, wanted, inspect, doctorRow, ensureHighPerformance };
