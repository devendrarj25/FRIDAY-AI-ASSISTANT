/**
 * Display-driver decision: is the graphics driver of this PC present and new enough for what FRIDAY wants from it, and what
 * single notice line should setup show when it is not. Pure and side-effect free: no WMI call, no file, no network, no
 * clock. The caller (the setup planner and scripts/ensure-gpu-driver.cjs) passes the facts it probed and records the result as a plan row.
 *
 * Floors are data, not code: config/gpu-driver-floors.json (NVIDIA CUDA release notes, with source and date). The CUDA
 * mapping reuses electron/cuda-tags.cjs (`driverAtLeast`, `cudaFromDriver`, `cudaNumber`); nothing is duplicated here.
 *
 * Rules (research 2026-12-06; unverified on Windows):
 *  - winget carries no display-driver package for NVIDIA, AMD or Intel: REJECT winget for drivers.
 *  - AMD has no confirmed silent switch and Intel's flags must be read from `--help` at run time, so those two are a
 *    notice with the vendor page, nothing more. NVIDIA is installed by scripts/ensure-gpu-driver.cjs from this decision.
 *  - Never downgrade. Never overwrite an OEM-customised (laptop) driver: the notice points at the PC maker instead.
 *  - Hybrid iGPU + dGPU: each adapter is judged alone and the one FRIDAY will use (the discrete one) is the result.
 *  - AMD and Intel have no CUDA; Vulkan needs only the graphics driver, so they have no numeric floor, only "present".
 *
 * Stable API (module.exports):
 *  - parseDriverVersion(raw, vendor?)        -> { raw, vendor, version, short, major, ok }   (NVIDIA 32.0.15.8097 -> 580.97)
 *  - vendorOf(adapter)                       -> "nvidia" | "amd" | "intel" | "other"
 *  - loadFloors(overrides?)                  -> the floors record (config file, or an injected one)
 *  - nvidiaFloor(floors?)                    -> { floor, cuda, target, targetCuda, unusableBelow }
 *  - cudaForDriver(version, floors?)         -> newest CUDA a driver covers, "" below the table
 *  - detectOem({ oem, adapter, hybrid }, floors?) -> { oemProtected, brand }
 *  - decideDriver({ adapters, oem, hybrid, admin, online, floors? })
 *        -> { state: ok|missing|too-old|unknown, action: none|notice-vendor-page, vendor, adapter, current, floor, target,
 *             cuda, url, reason, oemProtected, line, adapters: [per adapter results] }
 *  - mapInstallerExit(code)                  -> { outcome: ok|reboot-required|newer-present|failed, ok, rebootRequired }
 *  - makeResumeMarker({ vendor, from, target, step, exitCode, at }) / isResumeMarker(x)   (record shape only, no I/O)
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { driverAtLeast, cudaFromDriver, cudaNumber } = require("./cuda-tags.cjs");

let cachedFloors = null;

function loadFloors(overrides) {
  if (overrides && typeof overrides === "object") return overrides;
  if (!cachedFloors) {
    const file = require("./resource-paths.cjs").resolveResourceFile(
      "config/gpu-driver-floors.json",
    );
    cachedFloors = JSON.parse(fs.readFileSync(String(file), "utf8"));
  }
  return cachedFloors;
}

function vendorOf(adapter) {
  const a = adapter || {};
  const pci = /VEN_([0-9A-F]{4})/i.exec(String(a.pnpDeviceId || a.PNPDeviceID || ""));
  if (pci) {
    const v = (loadFloors().pciVendors || {})[pci[1].toLowerCase()];
    if (v) return v;
  }
  const text =
    `${a.vendor || ""} ${a.adapterCompatibility || a.AdapterCompatibility || ""} ${a.name || a.Name || ""}`.toLowerCase();
  if (/nvidia|geforce|quadro|rtx\b/.test(text)) return "nvidia";
  if (/\bamd\b|advanced micro|radeon|ati\b/.test(text)) return "amd";
  if (/intel|arc\b|iris|uhd/.test(text)) return "intel";
  return "other";
}

/**
 * A Win32_VideoController DriverVersion. NVIDIA packs its marketing number into the last five digits of the last two parts
 * (32.0.15.8097 -> 580.97, 31.0.15.2802 -> 528.02); Intel and AMD keep the dotted form (`short` = the last two parts).
 */
function parseDriverVersion(raw, vendor) {
  const text = String(raw ?? "").trim();
  const bad = { raw: text, vendor: vendor || "other", version: "", short: "", major: 0, ok: false };
  const parts = text.split(".");
  if (parts.length < 2 || parts.some((p) => !/^\d+$/.test(p))) return bad;
  if (vendor === "nvidia") {
    // Only the two forms NVIDIA prints on Windows: the WMI form (32.0.15.8097) and nvidia-smi's (580.97). Anything
    // else (a three-part Linux number, a five-digit last part) is refused, never guessed.
    const wmi = parts.length === 4 && /^\d{1,2}$/.test(parts[2]) && /^\d{4}$/.test(parts[3]);
    const smi = parts.length === 2 && /^\d{3}$/.test(parts[0]) && /^\d{2}$/.test(parts[1]);
    if (!wmi && !smi) return bad;
    const digits = parts.slice(-2).join("");
    if (digits.length < 5) return bad;
    const last5 = digits.slice(-5);
    const version = `${Number(last5.slice(0, 3))}.${last5.slice(3)}`;
    return {
      raw: text,
      vendor,
      version,
      short: version,
      major: Number(last5.slice(0, 3)),
      ok: true,
    };
  }
  return {
    raw: text,
    vendor: vendor || "other",
    version: text,
    short: parts.slice(-2).join("."),
    major: Number(parts[0]),
    ok: true,
  };
}

function nvidiaFloor(floorsIn) {
  const f = loadFloors(floorsIn).nvidia;
  const rows = f.cuda.map((r) => [r.minDriver, r.cuda]);
  const required = f.cuda.find((r) => r.cuda === f.requiredCuda) || f.cuda[f.cuda.length - 1];
  const newest = [...f.cuda].sort((a, b) => cudaNumber(b.cuda) - cudaNumber(a.cuda))[0];
  return {
    floor: required.minDriver,
    cuda: required.cuda,
    target: newest.minDriver,
    targetCuda: newest.cuda,
    unusableBelow: f.unusableBelow,
    rows,
  };
}

function cudaForDriver(version, floorsIn) {
  return cudaFromDriver(version, nvidiaFloor(floorsIn).rows);
}

/** Whether `brand` is a word of `text` (or, from four letters, the start of one: "asustek"); never inside a word. */
function hasBrand(text, brand) {
  const b = String(brand || "").toLowerCase();
  if (!b) return false;
  const t = String(text || "").toLowerCase();
  if (/[^a-z0-9]/.test(b))
    return new RegExp(`(^|[^a-z0-9])${b.replace(/[^a-z0-9]/g, "\\$&")}`).test(t);
  return t.split(/[^a-z0-9]+/).some((word) => word === b || (b.length >= 4 && word.startsWith(b)));
}

/**
 * OEM-customised driver: a PC-maker brand on a laptop, or a driver whose provider is the maker. A laptop is the PC's own
 * word (`isLaptop`, `chassis`); a listed iGPU (`hybrid`) stands in only when the PC did not say, and never overrides
 * an explicit desktop.
 */
function detectOem({ oem, adapter, hybrid } = {}, floorsIn) {
  const brands = loadFloors(floorsIn).oemBrands || [];
  const o = oem || {};
  const maker = `${o.manufacturer || ""} ${o.model || ""}`;
  const brand = brands.find((b) => hasBrand(maker, b)) || "";
  const provider = String(
    (adapter && (adapter.driverProvider || adapter.DriverProviderName)) || "",
  ).toLowerCase();
  const vendorNames = ["nvidia", "advanced micro", "amd", "intel", "microsoft"];
  const providerIsMaker =
    !!provider &&
    !vendorNames.some((n) => hasBrand(provider, n)) &&
    brands.some((b) => hasBrand(provider, b));
  const stated = o.isLaptop === true || o.chassis === "laptop";
  const statedDesktop = o.isLaptop === false || (!!o.chassis && o.chassis !== "laptop");
  const laptop = stated || (!statedDesktop && hybrid === true);
  return {
    oemProtected: providerIsMaker || (!!brand && laptop),
    brand: brand || (providerIsMaker ? provider : ""),
  };
}

const isBasicAdapter = (a) =>
  /basic (display|render)|remote display|virtual|mirror|indirect/i.test(
    String(a.name || a.Name || ""),
  );

function judgeAdapter(adapter, ctx) {
  const vendor = vendorOf(adapter);
  const rawVersion = adapter.smiDriver || adapter.driverVersion || adapter.DriverVersion || "";
  const provider = String(adapter.driverProvider || adapter.DriverProviderName || "");
  const name = String(adapter.name || adapter.Name || vendor);
  const discrete =
    adapter.integrated === true
      ? false
      : vendor === "nvidia" ||
        /\barc\b|radeon (rx|pro)\b/i.test(name) ||
        adapter.integrated === false;
  const url = (ctx.floors.vendorPages || {})[vendor] || "";
  const parsed = parseDriverVersion(rawVersion, vendor);
  const noDriver = !String(rawVersion).trim() || /microsoft/i.test(provider) || /basic/i.test(name);
  const base = {
    vendor,
    name,
    discrete,
    current: parsed.ok ? parsed.version : "",
    url,
    floor: "",
    target: "",
    cuda: "",
  };
  const oemInfo = detectOem({ oem: ctx.oem, adapter, hybrid: ctx.hybrid }, ctx.floors);
  const res = { ...base, oemProtected: oemInfo.oemProtected };
  if (vendor === "other")
    return { ...res, state: "unknown", reason: `Unrecognised graphics vendor for ${name}.` };
  if (noDriver)
    return { ...res, state: "missing", reason: `${name} has no vendor display driver installed.` };
  if (!parsed.ok)
    return {
      ...res,
      state: "unknown",
      reason: `Driver version "${rawVersion}" of ${name} could not be read.`,
    };
  if (vendor !== "nvidia") {
    return {
      ...res,
      state: "ok",
      reason: `${name} has a graphics driver (${parsed.version}); Vulkan needs nothing else and there is no CUDA on this vendor.`,
    };
  }
  const nv = nvidiaFloor(ctx.floors);
  const cuda = cudaFromDriver(parsed.version, nv.rows);
  const withFloor = { ...res, floor: nv.floor, floorCuda: nv.cuda, target: nv.target, cuda };
  if (driverAtLeast(parsed.version, nv.floor)) {
    return {
      ...withFloor,
      state: "ok",
      reason: `NVIDIA driver ${parsed.version} covers CUDA ${cuda}.`,
    };
  }
  const why = driverAtLeast(parsed.version, nv.unusableBelow)
    ? `covers ${cuda ? `CUDA ${cuda}` : "an old CUDA"} only, below the CUDA ${nv.cuda} floor ${nv.floor}`
    : `is below ${nv.unusableBelow}, too old for any CUDA FRIDAY uses`;
  return { ...withFloor, state: "too-old", reason: `NVIDIA driver ${parsed.version} ${why}.` };
}

/** The adapter FRIDAY will use: discrete before integrated, NVIDIA first among discrete cards, then the first listed. */
function pickAdapter(results) {
  const rank = (r) => (r.discrete ? 2 : 0) + (r.vendor === "nvidia" ? 1 : 0);
  return [...results].sort((a, b) => rank(b) - rank(a))[0];
}

function noticeLine(r, oemWhere) {
  const vendorName = { nvidia: "NVIDIA", amd: "AMD", intel: "Intel" }[r.vendor] || r.vendor;
  const have = r.current ? `driver ${r.current}` : "no display driver";
  // A driver that already runs a CUDA 12 build is not "below" anything it runs: the floor names the capability it adds.
  const runs =
    r.vendor === "nvidia" && r.current && r.cuda
      ? ` runs CUDA ${r.cuda} (chat and speech work)`
      : "";
  const gives = runs && r.floorCuda ? ` for CUDA ${r.floorCuda} features` : "";
  const need = r.floor ? `, needs ${r.floor} or newer${gives}` : "";
  return `${vendorName} ${have}${runs}${need}: ${oemWhere ? "get it from the PC maker's support page (OEM driver, not replaced)" : `newest driver at ${r.url}`}.`;
}

function decideDriver({ adapters, oem, hybrid, admin, online, floors: floorsIn } = {}) {
  const floors = loadFloors(floorsIn);
  const real = (Array.isArray(adapters) ? adapters : []).filter(
    (a) => a && typeof a === "object" && !isBasicAdapter(a),
  );
  const isHybrid =
    hybrid === true ||
    (hybrid === undefined && real.length > 1 && real.some((a) => a.integrated === true));
  if (!real.length) {
    return {
      state: "ok",
      action: "none",
      vendor: "",
      adapter: "",
      current: "",
      floor: "",
      target: "",
      cuda: "",
      url: "",
      reason: "No graphics adapter with a vendor driver was found; FRIDAY runs on the CPU.",
      oemProtected: false,
      line: "",
      adapters: [],
    };
  }
  const ctx = { floors, oem, hybrid: isHybrid };
  const results = real.map((a) => judgeAdapter(a, ctx));
  const chosen = pickAdapter(results);
  const needs = chosen.state === "missing" || chosen.state === "too-old";
  let reason = chosen.reason;
  if (needs) {
    if (admin === false) reason += " Installing a driver needs administrator rights.";
    if (online === false) reason += " This PC is offline; open the vendor page later.";
    if (chosen.oemProtected)
      reason += " This is an OEM-customised driver, so FRIDAY does not replace it.";
  }
  return {
    state: chosen.state,
    action: needs ? "notice-vendor-page" : "none",
    vendor: chosen.vendor,
    adapter: chosen.name,
    current: chosen.current,
    floor: chosen.floor,
    target: chosen.target,
    cuda: chosen.cuda,
    url: chosen.url,
    reason,
    oemProtected: chosen.oemProtected,
    line: needs ? noticeLine(chosen, chosen.oemProtected) : "",
    adapters: results,
  };
}

/** Windows installer exit codes: 0 ok, 1 or 3010 a restart is needed, 1638 a newer one is already present. */
function mapInstallerExit(code) {
  const n = Number(code);
  if (n === 0) return { outcome: "ok", ok: true, rebootRequired: false };
  if (n === 1 || n === 3010) return { outcome: "reboot-required", ok: true, rebootRequired: true };
  if (n === 1638) return { outcome: "newer-present", ok: true, rebootRequired: false };
  return { outcome: "failed", ok: false, rebootRequired: false };
}

/** The record setup would keep across a restart. `at` is passed in by the caller; this function reads no clock. */
function makeResumeMarker({ vendor, from, target, step, exitCode, at } = {}) {
  return {
    kind: "gpu-driver-resume",
    vendor: String(vendor || ""),
    from: String(from || ""),
    target: String(target || ""),
    step: String(step || "driver"),
    exitCode: Number.isFinite(Number(exitCode)) ? Number(exitCode) : null,
    at: at == null ? null : String(at),
  };
}

function isResumeMarker(x) {
  return (
    !!x &&
    typeof x === "object" &&
    x.kind === "gpu-driver-resume" &&
    typeof x.vendor === "string" &&
    typeof x.step === "string"
  );
}

/**
 * The PowerShell that lists the display adapters and neural processors with their drivers (one CIM query, read-only):
 * `[{ name, manufacturer, deviceId, driverVersion, deviceClass }]` as JSON. The list is passed with `-InputObject`, so
 * it is always a JSON array, `[]` when the PC has no such device: an empty or unreadable answer is then a failed query
 * (`pnpAnswer`), never "no driver". The Install Manager's driver rows read it through `driversFromPnp`; nothing is
 * installed.
 */
const PNP_DRIVER_SCRIPT =
  "$ErrorActionPreference='Stop'; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_PnPSignedDriver -Filter \"DeviceClass='DISPLAY' OR DeviceClass='NEURALPROCESSORS' OR DeviceClass='COMPUTEACCELERATOR'\" | ForEach-Object { @{ name=[string]$_.DeviceName; manufacturer=[string]$_.Manufacturer; deviceId=[string]$_.DeviceID; driverVersion=[string]$_.DriverVersion; deviceClass=[string]$_.DeviceClass } })";

/**
 * Whether the output of `PNP_DRIVER_SCRIPT` is an answer at all: JSON (an array, or one object from an older form of
 * the script). Empty text, a timeout's null or an error message is a failed query, so a driver row reads "could not be
 * read", not "missing". Pure.
 */
function pnpAnswered(text) {
  const body = String(text ?? "").trim();
  if (!body) return false;
  try {
    const value = JSON.parse(body);
    return Array.isArray(value) || (value !== null && typeof value === "object");
  } catch {
    return false;
  }
}

/**
 * Each driver from the output of `PNP_DRIVER_SCRIPT`: `{ vendor, kind: "display" | "npu", name, version, raw }`, the
 * version in the vendor's own form (`parseDriverVersion`: NVIDIA 32.0.15.8097 -> 580.97, AMD and Intel the dotted form).
 * An NPU is a neural processor (Intel AI Boost, AMD IPU) or an Intel compute accelerator. Pure; text that is not that
 * JSON gives an empty list.
 */
function driversFromPnp(text) {
  let rows;
  try {
    rows = JSON.parse(String(text || "").trim() || "[]");
  } catch {
    return [];
  }
  const list = Array.isArray(rows) ? rows : rows && typeof rows === "object" ? [rows] : [];
  const out = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const cls = String(row.deviceClass || "").toUpperCase();
    const name = String(row.name || "").trim();
    const vendor = vendorOf({ pnpDeviceId: row.deviceId, vendor: row.manufacturer, name });
    const kind =
      cls === "DISPLAY"
        ? "display"
        : cls === "NEURALPROCESSORS" ||
            (cls === "COMPUTEACCELERATOR" && /npu|ai boost|neural/i.test(name))
          ? "npu"
          : null;
    if (!kind || vendor === "other") continue;
    const parsed = parseDriverVersion(row.driverVersion, vendor);
    const raw = String(row.driverVersion || "").trim();
    out.push({ vendor, kind, name, version: parsed.ok ? parsed.version : raw || null, raw });
  }
  return out;
}

/** The driver of one vendor and kind from `driversFromPnp` (the newest when there are several), or null. Pure. */
function driverOf(drivers, vendor, kind = "display") {
  const mine = (Array.isArray(drivers) ? drivers : []).filter(
    (d) => d && d.vendor === vendor && d.kind === kind,
  );
  if (!mine.length) return null;
  const parts = (v) =>
    String(v || "")
      .split(".")
      .map((n) => Number(n) || 0);
  return mine.sort((a, b) => {
    const x = parts(b.version);
    const y = parts(a.version);
    for (let i = 0; i < Math.max(x.length, y.length); i++)
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
  })[0];
}

module.exports = {
  PNP_DRIVER_SCRIPT,
  pnpAnswered,
  driversFromPnp,
  driverOf,
  parseDriverVersion,
  vendorOf,
  loadFloors,
  nvidiaFloor,
  cudaForDriver,
  detectOem,
  decideDriver,
  mapInstallerExit,
  makeResumeMarker,
  isResumeMarker,
};
