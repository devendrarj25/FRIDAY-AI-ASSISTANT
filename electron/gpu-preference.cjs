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
 * Not set, and "Let Windows decide" (`GpuPreference=0`), are not problems: Windows picks the card. Paths compare without
 * regard to case, slash form or 8.3 short names. FRIDAY never writes it on its own: the Doctor row "Graphics card preference" reports what Windows has (`inspect`, a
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

/** Lowercase, forward-slash-free, `\\?\\` prefix and trailing separators removed: the form two spellings of one path share. */
function normalizePath(value) {
  return String(value || "")
    .replace(/^\\\\\?\\/, "")
    .replace(/\//g, "\\")
    .replace(/\\{2,}/g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}

/** An 8.3 short segment (`PROGRA~1`): it stands for any long name that starts with its letters. */
const shortSegment = (segment) => /^[^~]{1,6}~\d+(\.[^.]{0,3})?$/.test(segment);

/** Whether a short segment (`PROGRA~1`, `FRIDAY~1.EXE`) can be the short name of a long one (spaces and dots dropped). */
function shortMatchesLong(short, long) {
  const head = short.split("~")[0].replace(/[\s.]/g, "");
  const flat = long.replace(/[\s.]/g, "");
  return head.length > 0 && flat.startsWith(head);
}

/** Whether two program paths are the same file: case, slash forms and 8.3 short names do not matter. Pure. */
function samePath(a, b) {
  const left = normalizePath(a);
  const right = normalizePath(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const l = left.split("\\");
  const r = right.split("\\");
  if (l.length !== r.length) return false;
  return l.every(
    (part, i) =>
      part === r[i] ||
      (shortSegment(part) && shortMatchesLong(part, r[i])) ||
      (shortSegment(r[i]) && shortMatchesLong(r[i], part)),
  );
}

/**
 * The preference Windows lists for a program, from `reg query <key>` output (lines: name, REG_SZ, `GpuPreference=2;`).
 * `{ found: false }` when there is no value for this program, else `{ found: true, value }` where value is "0" (let
 * Windows decide), "1" (power saving), "2" (high performance) or "" when the data names none. Pure.
 */
function parsePreference(out, exe) {
  for (const line of String(out || "").split(/\r?\n/)) {
    const m = /^\s*(.+?)\s+REG_SZ\s+(.*)$/.exec(line);
    if (!m || !samePath(m[1], exe)) continue;
    const value = /GpuPreference=(\d)/.exec(m[2]);
    return { found: true, value: value ? value[1] : "" };
  }
  return { found: false, value: "" };
}

const PREFERENCE_TEXT = Object.freeze({
  0: "Let Windows decide",
  1: "Power saving",
  2: "High performance",
});

/**
 * Whether the permission row reads OFF. Not set, and "Let Windows decide" (0), mean Windows picks the card: that is
 * not a problem. Only Power saving on a PC whose compute card is a discrete one is off (Windows then keeps FRIDAY on the
 * integrated chip), and so is a graphics driver that faulted (software drawing). Pure.
 */
function rowIsOff({ preference, discreteCompute = false, faulted = false } = {}) {
  if (faulted) return true;
  return preference?.state === "set" && preference.value === "1" && discreteCompute === true;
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
  const existing = await runReg(execFile, ["query", KEY]);
  const found = existing.code === 0 ? parsePreference(existing.out, exe) : { found: false };
  return found.found ? { state: "set", value: found.value } : { state: "not-set" };
}

/**
 * The Doctor row. `gpu` is what electron/gpu-manager.cjs knows: `{ adapters, discrete, integratedActive, names }` (how
 * many graphics chips, whether the compute card is a discrete one, whether Chromium reports the window on the integrated
 * chip, and the adapters' names). Not set and "Let Windows decide" are fine while Windows really gives FRIDAY the card. The
 * row warns for Power saving on a PC whose compute card is discrete, and for Not set while the window is measured on the
 * integrated chip beside a discrete card (an unlisted program runs on the integrated chip on a hybrid laptop). Both offer
 * the owner's own button; nothing is written without it.
 */
function doctorRow(found, gpu = {}) {
  const adapters = typeof gpu === "number" ? gpu : Number(gpu?.adapters) || 0;
  const discrete = typeof gpu === "number" ? adapters >= 2 : gpu?.discrete === true;
  const base = {
    id: "gpu-preference",
    label: "Graphics card preference",
    group: "Hardware",
    fixable: false,
  };
  if (!found || found.state === "na") return null;
  if (found.state === "set") {
    const text = PREFERENCE_TEXT[found.value] || "set by you";
    if (rowIsOff({ preference: found, discreteCompute: discrete })) {
      return {
        ...base,
        status: "Warning",
        detail: `Windows has Power saving for FRIDAY, so it may keep the window on the weaker graphics chip.`,
        cause: "FRIDAY never changes a Windows setting by itself.",
        fix: "Use the fast graphics card for FRIDAY: sets High performance for this program (Settings, System, Display, Graphics). It applies from the next start and you can undo it there.",
        fixable: true,
      };
    }
    return {
      ...base,
      status: "Ready",
      detail: `Windows has a graphics preference for FRIDAY: ${text}.`,
    };
  }
  if (adapters >= 2 && discrete && gpu?.integratedActive === true) {
    const names = Array.isArray(gpu?.names) ? gpu.names.filter(Boolean) : [];
    return {
      ...base,
      status: "Warning",
      detail: `Windows draws the FRIDAY window on the integrated graphics chip while the fast card idles${
        names.length >= 2 ? ` (${names.join(" and ")})` : ""
      }. That costs frames and smoothness.`,
      cause:
        "Windows has no graphics preference for FRIDAY, and FRIDAY never changes a Windows setting by itself.",
      fix: "Use the fast graphics card for FRIDAY: sets High performance for this program (Settings, System, Display, Graphics). It applies from the next start and you can undo it there.",
      fixable: true,
    };
  }
  return {
    ...base,
    status: "Ready",
    detail:
      adapters < 2
        ? "This PC has one graphics chip: there is nothing to choose."
        : "Windows decides which graphics chip FRIDAY uses. That is fine; you can pin the fast card in Settings.",
  };
}

/**
 * Sets "High performance" for the program when Windows has no preference for it yet (or, with `replace`, over a Power
 * saving value the owner is replacing by pressing the button). Called only from a button the owner presses. Resolves { changed, reason }; never throws.
 */
async function ensureHighPerformance({
  exe,
  execFile,
  log = () => {},
  replace = false,
  ...rest
} = {}) {
  if (!wanted(rest)) return { changed: false, reason: "not wanted here" };
  if (!exe || !execFile) return { changed: false, reason: "no program path" };
  const existing = await runReg(execFile, ["query", KEY]);
  const have =
    existing.code === 0 ? parsePreference(existing.out, exe) : { found: false, value: "" };
  // `replace` is the owner pressing "Use the fast graphics card" over a Power saving value; the Doctor fix never replaces.
  if (have.found && !(replace && have.value === "1")) {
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

/**
 * The note the graphics report carries about Windows' preference: what Windows really has for FRIDAY, never what this
 * start would like. `found` is `inspect()`'s answer. Pure.
 */
function preferenceNote(found) {
  if (!found || found.state !== "set") return "";
  if (found.value === "2") return "High performance set for FRIDAY";
  if (found.value === "1") return "Power saving set for FRIDAY";
  if (found.value === "0") return "Let Windows decide";
  return "";
}

module.exports = {
  preferenceNote,
  KEY,
  HIGH_PERFORMANCE,
  PREFERENCE_TEXT,
  wanted,
  normalizePath,
  samePath,
  parsePreference,
  rowIsOff,
  inspect,
  doctorRow,
  ensureHighPerformance,
};
