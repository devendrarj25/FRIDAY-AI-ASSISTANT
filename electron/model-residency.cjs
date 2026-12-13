/**
 * Model residency: which local models stay loaded, for how long, and what pins them (pure, injected clock and readers).
 *
 * Installed models are never the same thing as loaded models. A model loads when a turn needs it, stays while it is
 * used, and goes after an idle time that depends on its class (the fast voice model, the chat model, the embedder, a
 * vision model) and on the PC's tier (an 8 GB CPU-only PC holds less for less time, a 64 GB PC with a big card holds
 * more for longer). Nothing here loads a model; it only answers questions for the callers that do:
 *
 *   - the resource governor (electron/resource-governor.cjs): `governorOptions()` hands it the idle time of a spec, the
 *     pin rule and the tier's soft goals (memory margin, resident chat cap);
 *   - electron/models.cjs: `keepAliveClassOf` names the row of `ollamaSettings.keepAliveByClass` (config/chat-tiers.json)
 *     that a model's keep_alive comes from, one table the kernel reads too (kernel/router.py);
 *   - electron/main.cjs: `specForChat` / `specForSpeech` build the one ModelSpec every load site carries, and
 *     `createEvictor` turns "unload this spec" into the right engine call.
 *
 * Tables: `config/capability-ttl.json` (idle seconds by class, the tier multipliers, battery factor) through
 * electron/capability-host.cjs, and `config/chat-tiers.json` `ollamaSettings` (keep_alive ceilings, resident chat cap,
 * memory margin by tier). Numbers are proposals to tune on the owner's PC and are unverified there.
 *
 * Pins: a spec is pinned only while a voice session is live (the fast model and the speech worker) or while the owner
 * pinned it (keep loaded); a stored pin list is handed in with `setOwnerPins`, nothing is pinned by default.
 */
"use strict";

const GIB = 1024 ** 3;

/** The row of `keepAliveByClass` a role belongs to. */
const KEEP_ALIVE_CLASS_OF_ROLE = {
  fast: "fast",
  voice: "fast",
  best: "best",
  chat: "best",
  embed: "embed",
  vision: "vision",
  ocr: "vision",
  background: "background",
};

/** Roles the voice session keeps loaded while it is live. */
const VOICE_PINNED_ROLES = new Set(["fast", "voice", "speech"]);

const TIERS = ["T0", "T1", "T2", "T3"];

/** A model tag compared the way Ollama compares it: case-insensitive, `:latest` is the same as no tag. */
function normalizeTag(id) {
  return String(id ?? "")
    .trim()
    .toLowerCase()
    .replace(/:latest$/, "");
}

/** The planned ModelSpec row (setup-plan.cjs specsFromPlan) for a tag, matched by normalised tag; null when none. */
function findPlannedRow(rows, id) {
  const want = normalizeTag(id);
  if (!want || !Array.isArray(rows)) return null;
  return rows.find((r) => r && normalizeTag(r.id) === want) || null;
}

/** `fast`, `best`, `embed`, `vision`, `background` or `other`: the keep_alive row of a spec, role or class name. */
function keepAliveClassOf(input) {
  const role = typeof input === "string" ? input : input?.role;
  return KEEP_ALIVE_CLASS_OF_ROLE[String(role || "").toLowerCase()] || "other";
}

function readTable(name, fallback) {
  try {
    const row = require("./resource-paths.cjs").readConfigJson(name, fallback);
    const value = row && Object.prototype.hasOwnProperty.call(row, "value") ? row.value : row;
    return value && typeof value === "object" ? value : fallback;
  } catch {
    return fallback;
  }
}

const finitePositive = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

function createResidency({
  readTiers = () => readTable("chat-tiers.json", {}),
  readTtl = () => require("./capability-host.cjs").loadTtlTable(),
  getFacts = () => null,
  getPower = () => null,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  const host = require("./capability-host.cjs");
  let tiersCache = null;
  let ttlCache = null;
  const tiers = () => (tiersCache ||= readTiers() || {});
  const ttl = () => (ttlCache ||= readTtl() || {});
  const settings = () => tiers().ollamaSettings || {};

  let voiceLive = false;
  const ownerPins = new Set();
  const state = { tier: null };

  function safeFacts() {
    try {
      return getFacts() || null;
    } catch {
      return null;
    }
  }

  /** The PC's tier (T0 small or CPU only .. T3 workstation) from its total RAM and video memory. */
  function tier() {
    if (state.tier) return state.tier;
    const f = safeFacts();
    if (!f) return "T1";
    const ramGb = Number(f.ramGb) || 0;
    const vramGb = Number(f.vramGb) || 0;
    if (!(ramGb > 0)) return "T1";
    return require("./startup-scheduler.cjs").tierFor({ ramGb, vramGb, gpu: vramGb > 0 });
  }

  /** Pin the tier (a test, or main once the hardware probe finished). null releases it. */
  function setTier(value) {
    state.tier = TIERS.includes(value) ? value : null;
  }

  function onBattery() {
    try {
      const p = getPower();
      return Boolean(p && (p.onBattery === true || p.saver === true));
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------ pins
  const setVoiceSession = (live) => {
    voiceLive = Boolean(live);
  };
  const voiceSessionLive = () => voiceLive;

  // The conversation mode (AGENTS.md: Auto is the only microphone and speech session; Chat and Manual never open the
  // microphone or speak) and the mute decide which voice engines may stay loaded.
  let voiceMode = "chat";
  let muted = false;
  /** The conversation mode ("auto", "chat" or "manual"). Auto is the one mode that is a live voice session. */
  function setVoiceMode(mode) {
    voiceMode = String(mode || "chat").toLowerCase();
    voiceLive = voiceMode === "auto";
  }
  const setMuted = (value) => {
    muted = Boolean(value);
  };
  /** Whether the speech and wake workers may be loaded now: Auto mode with the microphone on. */
  const voiceEnginesWanted = () => voiceMode === "auto" && !muted;
  /** The owner's idle choice in minutes (Normal = 10 = the table as shipped). Out of range values are clamped. */
  let idleMinutes = 10;
  let idleScale = 1;
  function setIdleMinutes(minutes) {
    const n = Number(minutes);
    idleMinutes = Number.isFinite(n) ? Math.min(60, Math.max(1, Math.round(n))) : 10;
    idleScale = idleMinutes / 10;
    return idleMinutes;
  }
  const getIdleMinutes = () => idleMinutes;
  function setOwnerPins(ids) {
    ownerPins.clear();
    for (const id of Array.isArray(ids) ? ids : []) {
      const n = normalizeTag(id);
      if (n) ownerPins.add(n);
    }
  }
  const ownerPinned = (id) => ownerPins.has(normalizeTag(id));

  /** True while the spec must not be unloaded: the owner's keep-loaded, or the voice stack of a live voice session. */
  function isPinned(spec) {
    if (!spec) return false;
    if (spec.pinned === true) return true;
    if (ownerPins.has(normalizeTag(spec.id))) return true;
    return voiceLive && VOICE_PINNED_ROLES.has(String(spec.role || ""));
  }

  // ------------------------------------------------------------------ idle times
  /** The capability TTL class of a spec: speech is a voice engine, every other role a local model. */
  function ttlClassOf(spec) {
    const role = String(spec?.role || "");
    const voice = spec?.kind === "voice-engine" || ["speech", "stt", "wake"].includes(role);
    return host.ttlClassOf({ kind: voice ? "voice-engine" : "model-local", role }, ttl());
  }

  /**
   * How long a spec may sit idle before it is unloaded, in ms; Infinity = never (pinned, or its class has no idle time).
   * Under high or critical memory pressure every unpinned class is 0.
   */
  function ttlMsFor(spec, { level = "ok" } = {}) {
    const ms = host.idleMsFor(
      ttlClassOf(spec),
      { tier: tier(), battery: onBattery(), level, pinned: isPinned(spec) },
      ttl(),
    );
    // The owner's "release after idle" choice scales every finite idle time; pressure (0) and pinned (Infinity) stay.
    return Number.isFinite(ms) && ms > 0 ? Math.round(ms * idleScale) : ms;
  }

  /**
   * How long a voice engine (`stt` or `wake`) may sit idle, in ms. Zero outside Auto mode or while muted, so Chat and
   * Manual never keep an ear loaded; in Auto mode the engine class's own idle time (a worker answering requests is
   * never idle). Under high or critical memory pressure it is 0 too.
   */
  function voiceEngineIdleMs(engine, { level = "ok" } = {}) {
    if (!voiceEnginesWanted()) return 0;
    return ttlMsFor({ role: engine, id: `voice-${engine}`, kind: "voice-engine" }, { level });
  }

  // ------------------------------------------------------------------ keep_alive
  /** The configured keep_alive ceiling of a class (config/chat-tiers.json), or undefined when the table has none. */
  function keepAliveOfClass(cls) {
    const row = settings().keepAliveByClass;
    const v = row && typeof row === "object" ? row[cls] : undefined;
    if (typeof v === "number" && Number.isInteger(v)) return v;
    return typeof v === "string" && /^(-?[0-9]+|[0-9]+(ms|s|m|h))$/.test(v.trim())
      ? v.trim().replace(/^-?[0-9]+$/, (n) => String(Number(n)))
      : undefined;
  }

  /**
   * keep_alive for a spec: -1 while it is pinned, else its class's ceiling. undefined = no table row (the caller keeps
   * its older rule). FRIDAY_OLLAMA_KEEP_ALIVE is handled by the caller and always wins.
   */
  function keepAliveFor(spec) {
    if (isPinned(spec)) return -1;
    const v = keepAliveOfClass(keepAliveClassOf(spec));
    return typeof v === "string" && /^-?[0-9]+$/.test(v) ? Number(v) : v;
  }

  // ------------------------------------------------------------------ GPU placement
  const placements = require("./gpu-manager.cjs").createPlacementGovernor();
  /**
   * How much of a model may sit on the card right now (electron/gpu-manager.cjs placementFor), with hysteresis per model.
   * `gpu` is the merged GPU state ({ vram: { totalMb, freeMb }, maxVramGb, compute: { mode } }); re-read before each load
   * and on every pressure event. The Ollama options are `{ num_gpu }` for a partial or CPU placement and `{}` when the
   * whole model fits (the engine places it), so a card is never forced.
   */
  function placementFor(spec, gpu) {
    const computeMode = gpu?.compute?.mode || "auto";
    // Video memory not measured (an AMD or Intel card, or nvidia-smi not answering): the engine places the model itself.
    if (computeMode !== "cpu" && !Number.isFinite(gpu?.vram?.freeMb)) {
      return { gpuLayers: 0, decision: "unknown", budgetMb: 0, reserveMb: 0, options: {} };
    }
    const modelMb = finitePositive(Number(spec?.sizeBytes))
      ? Number(spec.sizeBytes) / (1024 * 1024)
      : 0;
    const out = placements.decide(String(spec?.id || ""), {
      freeMb: gpu?.vram?.freeMb ?? NaN,
      totalMb: gpu?.vram?.totalMb ?? NaN,
      modelMb,
      layers: Number(spec?.layers) || 0,
      capGb: Number(gpu?.maxVramGb) || 0,
      computeMode,
    });
    const options = out.decision === "gpu" ? {} : { num_gpu: out.gpuLayers };
    return { ...out, options };
  }

  // ------------------------------------------------------------------ caps and margin
  /** How many chat models may be resident together on this PC's tier. */
  function maxChatModels() {
    const n = Number(settings().residency?.maxChatModels?.[tier()]);
    return Number.isInteger(n) && n >= 1 ? n : null;
  }

  /** The OLLAMA_MAX_LOADED_MODELS of this tier: the chat cap plus one for the embedder. */
  function ollamaMaxLoaded(forTier = tier()) {
    const n = Number(settings().residency?.maxChatModels?.[forTier]);
    return Number.isInteger(n) && n >= 1 ? Math.min(8, n + 1) : null;
  }

  /** The memory kept free beside other resident models, in bytes: { cpu, gpu }. */
  function marginBytes() {
    const row = settings().residency?.marginGb?.[tier()] || {};
    return {
      cpu: Math.round((finitePositive(Number(row.ram)) || 0) * GIB),
      gpu: Math.round((finitePositive(Number(row.vram)) || 0) * GIB),
    };
  }

  /** The soft goals the load manager's `planLoad` reads from a capacity (model-load-manager.cjs `goalsOf`). */
  function capacityExtras() {
    const cap = maxChatModels();
    const margin = marginBytes();
    return {
      ...(margin.cpu || margin.gpu ? { marginBytes: margin } : {}),
      ...(cap ? { maxChatModels: cap } : {}),
    };
  }

  /** The options `createResourceGovernor` takes from this module; spread them into its options. */
  function governorOptions() {
    return {
      ttlMsFor: (spec, o) => ttlMsFor(spec, o),
      isPinned: (spec) => isPinned(spec),
      getResidency: () => capacityExtras(),
    };
  }

  // ------------------------------------------------------------------ spec builders
  /**
   * The ModelSpec a local chat load carries. The planned row of this model (setup-plan.cjs specsFromPlan, matched by
   * tag) wins for its weights, cache, window and placement, because it was sized from the model's own header; `fit` (the
   * router's hardware fit) fills what the plan does not know. Pinned follows the voice session and the owner's pins.
   */
  function specForChat({
    tag,
    role = "chat",
    fit = null,
    placement = null,
    rows = [],
    engine,
  } = {}) {
    const id = String(tag || "");
    const row = findPlannedRow(rows, id);
    const fitBytes = Number(fit?.needGb) > 0 ? Number(fit.needGb) * GIB : 0;
    const spec = row
      ? {
          role: row.role || role,
          id,
          weightBytes:
            row.weightBytes > 0 && row.estimated !== true
              ? row.weightBytes
              : fitBytes || row.weightBytes || 0,
          kvFixedBytes: row.kvFixedBytes ?? 0,
          kvBytesPerToken: row.kvBytesPerToken ?? 0,
          ctx: row.ctx ?? 0,
          placement: row.placement || placement || { kind: "cpu" },
          ...(row.activeWeightBytes ? { activeWeightBytes: row.activeWeightBytes } : {}),
        }
      : {
          role,
          id,
          weightBytes: fitBytes,
          kvFixedBytes: 0,
          kvBytesPerToken: 0,
          ctx: 0,
          placement: placement || { kind: "cpu" },
        };
    if (engine) spec.engine = engine;
    spec.pinned = isPinned(spec);
    return spec;
  }

  /** The ModelSpec of the speech worker for one size (`needGb` from stt.cjs speechLoadOptions). */
  function specForSpeech({ id = "speech-worker", needGb = 0, onGpu = false } = {}) {
    const spec = {
      role: "speech",
      id: String(id),
      weightBytes: Math.round(Math.max(0, Number(needGb) || 0) * GIB),
      kvFixedBytes: 0,
      kvBytesPerToken: 0,
      ctx: 0,
      placement: { kind: onGpu ? "gpu" : "cpu" },
    };
    spec.pinned = isPinned(spec);
    return spec;
  }

  /** The recall embedder as an evictable resident: its planned row, never pinned. */
  function specForEmbed({ rows = [] } = {}) {
    const row = (Array.isArray(rows) ? rows : []).find((r) => r && r.role === "embed");
    return row ? { ...row, pinned: false } : null;
  }

  function status() {
    return {
      tier: tier(),
      voiceSessionLive: voiceLive,
      voiceMode,
      muted,
      ownerPins: [...ownerPins],
      idleMinutes,
      maxChatModels: maxChatModels(),
      ollamaMaxLoaded: ollamaMaxLoaded(),
      marginBytes: marginBytes(),
      onBattery: onBattery(),
      at: now(),
    };
  }

  void log;
  return {
    tier,
    setTier,
    setVoiceSession,
    setVoiceMode,
    setMuted,
    voiceEnginesWanted,
    voiceEngineIdleMs,
    voiceSessionLive,
    setOwnerPins,
    setIdleMinutes,
    getIdleMinutes,
    ownerPinned,
    isPinned,
    ttlClassOf,
    ttlMsFor,
    keepAliveFor,
    keepAliveOfClass,
    placementFor,
    maxChatModels,
    ollamaMaxLoaded,
    marginBytes,
    capacityExtras,
    governorOptions,
    specForChat,
    specForSpeech,
    specForEmbed,
    status,
  };
}

/**
 * Turn "unload this spec" into the right engine call. The governor's `evictModel` action and its idle sweep both go
 * through it, so a model of any engine and the speech worker leave memory the same way:
 *   chat, fast, best, vision on Ollama   `ollamaUnload(tag)` (keep_alive 0)
 *   chat on another engine               `unloadEngineModel(engine, id)` when the caller has one, else left to its idle stop
 *   speech                               `releaseSpeech()` (the worker closes only with nothing in flight)
 *   embed                                `unloadEmbed()` (the kernel drops the model; its own idle timer does the same)
 *   core                                 `stopCore()`
 * Every injected function is optional and a failure is reported as `{ ok: false }`, never thrown.
 */
function createEvictor({
  ollamaUnload,
  unloadEngineModel,
  releaseSpeech,
  unloadEmbed,
  stopCore,
} = {}) {
  return async function evict(spec) {
    try {
      const role = String(spec?.role || "");
      if (role === "speech") return { ok: Boolean(await releaseSpeech?.(spec)) };
      if (role === "embed") return { ok: Boolean(await unloadEmbed?.(spec)) };
      if (role === "core") return { ok: Boolean(await stopCore?.(spec)) };
      const engine = String(spec?.engine || "ollama");
      if (engine === "ollama") {
        const r = await ollamaUnload?.(String(spec?.id || ""));
        return { ok: Boolean(r?.ok ?? r) };
      }
      const r = await unloadEngineModel?.(engine, String(spec?.id || ""));
      return { ok: Boolean(r?.ok ?? r) };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  };
}

/**
 * The idle stop of an engine FRIDAY started for a model (LM Studio, llama.cpp, any engine but Ollama, which stays up
 * as the one cheap server): `noteStarted(id)` when FRIDAY brought it up, `touch(id)` on every use, `sweep()` from the
 * governor's tick stops an engine nothing used for `ttlMsOf(id)` unless `isBusy(id)`. An engine the owner started is
 * never recorded and never stopped. Pure: the clock and `stop` are injected.
 */
function createEngineLifecycle({
  now = () => Date.now(),
  ttlMsOf = () => Infinity,
  stop = async () => ({ ok: false }),
  isBusy = () => false,
  log = () => {},
} = {}) {
  const started = new Map();
  return {
    noteStarted(id) {
      started.set(String(id), now());
    },
    touch(id) {
      if (started.has(String(id))) started.set(String(id), now());
    },
    forget(id) {
      started.delete(String(id));
    },
    has: (id) => started.has(String(id)),
    ids: () => [...started.keys()],
    async sweep(extra = {}) {
      const stopped = [];
      for (const [id, last] of [...started]) {
        if (isBusy(id)) continue;
        const ttl = ttlMsOf(id, extra);
        if (!Number.isFinite(ttl) || now() - last < ttl) continue;
        started.delete(id);
        try {
          await stop(id);
          stopped.push(id);
          log(`engine ${id} stopped after ${Math.round((now() - last) / 1000)} s idle`);
        } catch {
          /* it stays recorded as stopped; the next start records it again */
        }
      }
      return stopped;
    },
  };
}

/**
 * `actions.unloadIdleByClass` for the governor: unload the Ollama models whose class idle time is over, whatever the
 * pressure (resource-governor.cjs `unloadIdleOllamaByClass`), with the tier's idle times, the pin rule and the plan's
 * rows from `residency`. `getRows()` returns the ModelSpec rows of the plan; `tracker` is a createIdleTracker.
 */
function createClassUnload({
  residency,
  ollamaRunning,
  ollamaUnload,
  tracker,
  getRows = () => [],
}) {
  const governor = require("./resource-governor.cjs");
  return ({ busyOwners = [], level = "ok" } = {}) =>
    governor.unloadIdleOllamaByClass({
      ollamaRunning,
      ollamaUnload,
      tracker,
      busyOwners,
      ttlMsFor: (spec) => residency.ttlMsFor(spec, { level }),
      isPinned: (spec) => residency.isPinned(spec),
      specOf: (tag) => findPlannedRow(getRows(), tag),
    });
}

/**
 * `actions.idleSweep` for the governor: close what nothing used for its idle time and is not needed in this mode. The
 * wake and speech workers close at once outside Auto mode or while muted (Chat and Manual never open the microphone),
 * after their class time in Auto; the engines FRIDAY started (not Ollama) after the chat class time. Every injected
 * function is optional. Resolves the names of what was closed.
 */
function createIdleSweep({ residency, releaseWake, releaseSpeech, engineSweep }) {
  return async ({ level = "ok" } = {}) => {
    const closed = [];
    const wakeMs = residency.voiceEngineIdleMs("wake", { level });
    if (
      typeof releaseWake === "function" &&
      Number.isFinite(wakeMs) &&
      (await releaseWake(wakeMs))
    ) {
      closed.push("wake");
    }
    const sttMs = residency.voiceEngineIdleMs("stt", { level });
    if (
      typeof releaseSpeech === "function" &&
      Number.isFinite(sttMs) &&
      (await releaseSpeech(sttMs))
    ) {
      closed.push("speech");
    }
    if (typeof engineSweep === "function") {
      const ms = residency.ttlMsFor({ role: "chat", id: "engine" }, { level });
      closed.push(...((await engineSweep({ engineTtlMs: ms })) || []));
    }
    return closed;
  };
}

/** The one engine that starts at boot on a T1 or bigger PC. */
const BOOT_ENGINE = "ollama";

/**
 * The engines that start at boot. On a PC of tier T1 or above only Ollama (one cheap server that holds nothing until a
 * model is asked for) starts; every other engine starts on the first turn that routes to it and stops again after its
 * idle time. A T0 PC starts none. `engines` is `[{ id, canStart }]` from engineStatus; an engine that cannot start is
 * never listed. Returns `{ boot: [ids], lazy: [ids] }`.
 */
function bootEngines(engines, { autoStartEngines = true } = {}) {
  const startable = (Array.isArray(engines) ? engines : []).filter((e) => e && e.canStart);
  if (autoStartEngines === false) return { boot: [], lazy: startable.map((e) => e.id) };
  const boot = startable.filter((e) => e.id === BOOT_ENGINE).map((e) => e.id);
  return { boot, lazy: startable.filter((e) => !boot.includes(e.id)).map((e) => e.id) };
}

module.exports = {
  createResidency,
  createEvictor,
  createEngineLifecycle,
  createClassUnload,
  createIdleSweep,
  bootEngines,
  BOOT_ENGINE,
  normalizeTag,
  findPlannedRow,
  keepAliveClassOf,
  KEEP_ALIVE_CLASS_OF_ROLE,
  VOICE_PINNED_ROLES,
  TIERS,
};
