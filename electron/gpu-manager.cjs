/**
 * FRIDAY · the one GPU state: which adapters exist, which one FRIDAY computes on, whether the window draws in hardware,
 * how much video memory is free, and why anything fell back.
 *
 * Before this module the answers lived in five places that did not agree (Chromium's adapter list, the Windows graphics
 * preference, the hardware probe, the fault marker, a cosmetic toggle), so the permission popup could say OFF for a PC
 * Windows had given the card to. `buildState` merges them into one plain object with reason codes and one human sentence;
 * the permission row, the Doctor rows, the voice page and the status bar all read that sentence.
 *
 * Two owner choices live here, saved in `gpu-mode.json` under userData so the code that runs BEFORE the app is ready can
 * read them synchronously (electron/pre-ready.cjs):
 *   graphics: auto | on | off   how the window draws. Off draws in software (disableHardwareAcceleration); On ignores the
 *                               crash fallback marker for this start; Auto lets the fault marker decide. From next start.
 *   compute:  auto | gpu | cpu  where models and speech run. Feeds FRIDAY_STT_CUDA and the placement below.
 *
 * Placement (`placementFor`): how many model layers a runner may put on the card from the video memory that is free
 * right now, after a reserve of max(1 GB, 15% of the card) for the desktop and capped by FRIDAY_MAX_VRAM_GB. The governor
 * adds hysteresis so a game starting and stopping does not flip a runner between card and CPU on every sample.
 * Everything is pure or takes what it touches; nothing here writes a Windows setting.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { compositingState } = require("./gpu-status.cjs");

const FILE_NAME = "gpu-mode.json";
const GRAPHICS_MODES = Object.freeze(["auto", "on", "off"]);
const COMPUTE_MODES = Object.freeze(["auto", "gpu", "cpu"]);
const DEFAULT_MODE = Object.freeze({ graphics: "auto", compute: "auto" });

/** The state file for a userData folder. */
const modeFile = (userData) => path.join(String(userData || ""), FILE_NAME);

const pick = (list, value, fallback) => (list.includes(String(value)) ? String(value) : fallback);

/** A saved mode, repaired: an unknown word or a missing file is Auto. Pure. */
function normalizeMode(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    graphics: pick(GRAPHICS_MODES, r.graphics, "auto"),
    compute: pick(COMPUTE_MODES, r.compute, "auto"),
  };
}

/**
 * Reads the saved mode, synchronously (pre-ready runs before `ready`). The old cosmetic toggle migrates once: a stored
 * `gpuRender: false` becomes graphics Off when no file exists yet. Never throws.
 */
function readMode({ file, fsApi = fs, legacyGpuRender } = {}) {
  try {
    return normalizeMode(JSON.parse(fsApi.readFileSync(file, "utf8")));
  } catch {
    return legacyGpuRender === false ? { ...DEFAULT_MODE, graphics: "off" } : { ...DEFAULT_MODE };
  }
}

/** Saves a partial change over the saved mode (atomic). Returns { ok, mode }. Never throws. */
function writeMode({ file, fsApi = fs, change } = {}) {
  const next = normalizeMode({ ...readMode({ file, fsApi }), ...(change || {}) });
  try {
    fsApi.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fsApi.writeFileSync(tmp, JSON.stringify(next), "utf8");
    fsApi.renameSync(tmp, file);
    return { ok: true, mode: next };
  } catch {
    return { ok: false, mode: next };
  }
}

/**
 * What pre-ready does with the saved graphics mode and the crash marker's answer.
 * `software` is whether this start disables hardware acceleration, `forceHardware` ignores the fault marker.
 */
function renderingDecision({ mode, markerSoftware = false }) {
  const graphics = normalizeMode(mode).graphics;
  if (graphics === "off") return { software: true, forceHardware: false, reason: "owner-off" };
  if (graphics === "on") return { software: false, forceHardware: true, reason: "owner-on" };
  return markerSoftware
    ? { software: true, forceHardware: false, reason: "driver-fault" }
    : { software: false, forceHardware: false, reason: "auto" };
}

/** The compute choice as the speech flag: "1" GPU, "0" CPU, "" leaves the hardware plan to decide. */
function sttCudaFor(compute) {
  const c = normalizeMode({ compute }).compute;
  return c === "gpu" ? "1" : c === "cpu" ? "0" : "";
}

const MB = 1024;

/** One adapter of the hardware facts, in the shape the page shows. Virtual and basic render adapters are dropped. */
function visibleAdapters(facts) {
  const virtual = require("./hardware.cjs").VIRTUAL_ADAPTER;
  const list = (Array.isArray(facts?.gpus) ? facts.gpus : []).filter(
    (g) => g && typeof g === "object" && !virtual.test(String(g.name || "")),
  );
  return list.map((g) => ({
    name: String(g.name || "Graphics adapter"),
    vendor: String(g.vendor || "other"),
    integrated: g.integrated === true,
    vramGb: Number.isFinite(Number(g.vramGb)) && Number(g.vramGb) > 0 ? Number(g.vramGb) : null,
  }));
}

const REASON_TEXT = Object.freeze({
  "owner-cpu":
    "Compute is set to CPU in Settings, so models and speech stay off the graphics card.",
  "owner-off": "Graphics acceleration is Off in Settings, so the window draws in software.",
  "driver-fault":
    "The graphics driver faulted, so this start draws in software. FRIDAY tries the card again next start.",
  "power-saving":
    "Windows is set to Power saving for FRIDAY, so it keeps the window on the integrated chip.",
  "no-adapter": "No usable graphics card was found, so FRIDAY works on the CPU.",
  "integrated-only":
    "This PC has only integrated graphics, so models use the CPU and shared memory.",
  "vram-low": "Video memory is nearly full, so FRIDAY runs fewer layers on the card for now.",
  "vram-unread": "Video memory could not be read right now, so FRIDAY stays on the CPU for models.",
  "software-render": "Chromium reports software drawing for this window.",
  none: "",
});

/**
 * The whole state. Inputs (all optional, each missing one is an honest unknown):
 *   facts       hardwareFacts() result ({ gpus: [{ name, vendor, integrated, vramGb }] })
 *   compute     selectComputeGpu(facts) (from engine-fit.cjs)
 *   vram        { totalMb, usedMb } live from nvidia-smi, or null when it could not be read
 *   chromium    app.getGPUFeatureStatus() ({ gpu_compositing: "enabled" ... })
 *   preference  gpu-preference.inspect() ({ state: "set"|"not-set"|"na", value })
 *   mode        saved { graphics, compute }
 *   marker      { software: bool } from the crash guard
 *   rendering   the decision this start made (renderingDecision), when known
 *   portable    true for the portable EXE (no Windows preference is read or written)
 *   maxVramGb   FRIDAY_MAX_VRAM_GB cap, 0 or missing for none
 */
function buildState({
  facts,
  compute,
  vram = null,
  chromium = null,
  preference = null,
  mode,
  marker = { software: false },
  rendering = null,
  portable = false,
  maxVramGb = 0,
} = {}) {
  const adapters = visibleAdapters(facts);
  const saved = normalizeMode(mode);
  const gpu = compute?.gpu || null;
  const computeName = gpu ? String(gpu.name || "") : "";
  const discrete = Boolean(gpu) && gpu.integrated !== true;
  const reasons = [];

  // Chromium's own compositing answer counts even when this start asked for the card: a blocklisted driver, a remote
  // session or a missing adapter leaves the window in software, and the page and the profile must know early.
  const drawing = compositingState(chromium);
  const softwareChromium = drawing.software;
  const software = rendering
    ? rendering.software === true || softwareChromium
    : marker.software === true || softwareChromium;
  if (rendering?.reason === "owner-off") reasons.push("owner-off");
  else if (rendering?.reason === "driver-fault" || marker.software) reasons.push("driver-fault");
  else if (softwareChromium) reasons.push("software-render");

  if (saved.compute === "cpu") reasons.push("owner-cpu");
  if (!gpu) reasons.push(adapters.length ? "integrated-only" : "no-adapter");
  else if (!discrete) reasons.push("integrated-only");
  if (preference?.state === "set" && preference.value === "1" && discrete && !portable) {
    reasons.push("power-saving");
  }

  const freeMb =
    vram && Number.isFinite(vram.totalMb) && Number.isFinite(vram.usedMb)
      ? Math.max(0, vram.totalMb - vram.usedMb)
      : null;
  if (discrete && gpu?.vendor === "nvidia" && !vram) reasons.push("vram-unread");
  if (freeMb !== null && vram.totalMb > 0 && freeMb < reserveMb(vram.totalMb) * 1.2) {
    reasons.push("vram-low");
  }

  const computeOnGpu =
    Boolean(gpu) && saved.compute !== "cpu" && discrete && !reasons.includes("vram-unread");
  const fallbackCode =
    reasons.find((r) =>
      ["owner-cpu", "no-adapter", "integrated-only", "vram-unread"].includes(r),
    ) || "none";

  // This start asked for the card but Chromium reports software drawing: that is its own reason, not the saved mode's.
  const renderReason =
    rendering && rendering.software !== true && software
      ? "software-render"
      : rendering?.reason ||
        (software ? reasons.find((r) => /fault|render/.test(r)) || "software" : "auto");

  const headline = (() => {
    if (!gpu) return REASON_TEXT["no-adapter"];
    const where = computeOnGpu
      ? `FRIDAY computes on ${computeName}${gpu.vramGb ? ` (${gpu.vramGb} GB)` : ""}.`
      : `${computeName} is not used for models right now.`;
    const draws = software
      ? "The window draws in software."
      : "The window draws with hardware acceleration.";
    return `${where} ${draws}`;
  })();

  return {
    adapters: adapters.map((a) => ({ ...a, inUse: computeOnGpu && a.name === computeName })),
    compute: {
      adapter: computeName,
      vendor: gpu ? String(gpu.vendor || "other") : "",
      discrete,
      onGpu: computeOnGpu,
      mode: saved.compute,
    },
    rendering: {
      mode: saved.graphics,
      software,
      reason: renderReason,
      // "hardware", "software" or "unknown": Chromium's compositing answer, read as early as the status exists.
      drawing: software ? "software" : drawing.drawing,
    },
    preference:
      preference?.state === "set"
        ? { state: "set", value: preference.value }
        : { state: preference?.state || "na", value: "" },
    portable,
    vram: vram ? { totalMb: vram.totalMb, usedMb: vram.usedMb, freeMb } : null,
    maxVramGb: Number(maxVramGb) > 0 ? Number(maxVramGb) : 0,
    reasons: [...new Set(reasons)],
    fallback: {
      active: !computeOnGpu,
      code: computeOnGpu ? "none" : fallbackCode,
      text: computeOnGpu ? "" : REASON_TEXT[fallbackCode === "none" ? "vram-unread" : fallbackCode],
    },
    headline,
    needsOwner: reasons.includes("power-saving") || reasons.includes("driver-fault"),
  };
}

/** The reserve left to the desktop: max(1 GB, 15% of the card), in MB. */
function reserveMb(totalMb) {
  return Math.max(1 * MB, Math.round(Number(totalMb) * 0.15));
}

/**
 * Layers of a model a runner may put on the card.
 *   freeMb, totalMb  video memory now; modelMb the weights; layers the model's layer count (>0);
 *   capGb            FRIDAY_MAX_VRAM_GB (0 = none); computeMode the owner's Compute choice.
 * Returns { gpuLayers, decision: "gpu"|"partial"|"cpu", budgetMb, reserveMb }. gpuLayers is -1 for "all" when the whole
 * model fits, 0 for the CPU. Pure. Unknown video memory is the CPU (never a guess).
 */
function placementFor({ freeMb, totalMb, modelMb, layers, capGb = 0, computeMode = "auto" } = {}) {
  const none = { gpuLayers: 0, decision: "cpu", budgetMb: 0, reserveMb: 0 };
  if (computeMode === "cpu") return none;
  if (!Number.isFinite(freeMb) || !Number.isFinite(totalMb) || totalMb <= 0) return none;
  const reserve = reserveMb(totalMb);
  let budget = Math.max(0, freeMb - reserve);
  if (Number(capGb) > 0) budget = Math.min(budget, Number(capGb) * MB);
  if (!Number.isFinite(modelMb) || modelMb <= 0)
    return { ...none, budgetMb: budget, reserveMb: reserve };
  if (budget >= modelMb)
    return { gpuLayers: -1, decision: "gpu", budgetMb: budget, reserveMb: reserve };
  const n = Number.isFinite(layers) && layers > 0 ? Math.floor((budget / modelMb) * layers) : 0;
  if (n < 1) return { gpuLayers: 0, decision: "cpu", budgetMb: budget, reserveMb: reserve };
  return { gpuLayers: n, decision: "partial", budgetMb: budget, reserveMb: reserve };
}

/**
 * Placement with hysteresis. A runner that holds the whole model on the card leaves it only when the budget falls 10%
 * below what the model needs; one that is not fully on the card takes the whole model only when the budget is 15% above it. `key` names the runner.
 */
function createPlacementGovernor() {
  const last = new Map();
  return {
    decide(key, input) {
      const raw = placementFor(input);
      const before = last.get(key);
      const need = Number(input?.modelMb) || 0;
      if (before && need > 0) {
        // On the card with the whole model: leave only when the budget is 10% short of it.
        if (before.decision === "gpu" && raw.decision !== "gpu" && raw.budgetMb >= need * 0.9)
          return before;
        // Not fully on the card: come back to the whole model only when the budget is 15% over it.
        if (before.decision !== "gpu" && raw.decision === "gpu" && raw.budgetMb < need * 1.15)
          return before;
        // On the CPU: start a partial load again only when the budget has grown by a tenth of the model.
        if (
          before.decision === "cpu" &&
          raw.decision === "partial" &&
          raw.budgetMb < before.budgetMb + need * 0.1
        )
          return before;
      }
      last.set(key, raw);
      return raw;
    },
    forget(key) {
      last.delete(key);
    },
  };
}

/** The environment the kernel and its workers read (kernel/gpu_budget.py). */
function kernelEnv({ state, mode, maxVramGb = 0, stateFile = "" }) {
  const out = {
    FRIDAY_GPU_COMPUTE: normalizeMode(mode).compute,
    FRIDAY_GPU_FALLBACK: state?.fallback?.active ? state.fallback.code : "",
  };
  const cap = Number(maxVramGb) > 0 ? String(maxVramGb) : "";
  if (cap) out.FRIDAY_MAX_VRAM_GB = cap;
  if (stateFile) out.FRIDAY_GPU_STATE = stateFile;
  return out;
}

/** Writes the state file the kernel re-reads before each model load (atomic). Never throws. */
function writeStateFile({ file, state, fsApi = fs, now = Date.now } = {}) {
  try {
    fsApi.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    const body = {
      at: now(),
      computeOnGpu: Boolean(state?.compute?.onGpu),
      fallback: state?.fallback?.code || "none",
      vramFreeMb: state?.vram?.freeMb ?? null,
      vramTotalMb: state?.vram?.totalMb ?? null,
      maxVramGb: state?.maxVramGb || 0,
    };
    fsApi.writeFileSync(tmp, JSON.stringify(body), "utf8");
    fsApi.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Live video memory with one retry: nvidia-smi often fails for a few seconds after the PC wakes. `probe` is
 * `readNvidiaGpus`-shaped (async, resolves cards with vramTotalMb and vramUsedMb). Never throws.
 */
async function readVram({
  probe,
  retries = 1,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  gapMs = 1500,
} = {}) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const cards = await probe();
      const card = (Array.isArray(cards) ? cards : []).find(
        (c) => Number.isFinite(c?.vramTotalMb) && Number.isFinite(c?.vramUsedMb),
      );
      if (card) return { totalMb: card.vramTotalMb, usedMb: card.vramUsedMb };
    } catch {
      /* try again, then report unknown */
    }
    if (attempt < retries) await wait(gapMs);
  }
  return null;
}

module.exports = {
  FILE_NAME,
  GRAPHICS_MODES,
  COMPUTE_MODES,
  DEFAULT_MODE,
  REASON_TEXT,
  modeFile,
  normalizeMode,
  readMode,
  writeMode,
  renderingDecision,
  sttCudaFor,
  buildState,
  reserveMb,
  placementFor,
  createPlacementGovernor,
  kernelEnv,
  writeStateFile,
  readVram,
};
