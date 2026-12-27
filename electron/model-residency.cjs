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

/** Roles the voice session keeps loaded while it is live (`stt` is the speech worker's own role name). */
const VOICE_PINNED_ROLES = new Set(["fast", "voice", "speech", "stt"]);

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
  // The chat model that speaks on this PC now (its Ollama tag). It may be the light model of the plan, the best one, or
  // what an older install holds; while it is known, it alone is held for a live session and not every light model.
  let voiceBrain = "";
  const setVoiceBrain = (tag) => {
    voiceBrain = normalizeTag(tag);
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
    // The renderer has said what it is doing: the boot grace ends, whatever it said.
    bootVoiceIntent = false;
  }
  /**
   * The owner's stored voice choice at start (main reads it from the settings before the renderer reports): Auto as the
   * stored mode, or hands-free on. Until the first `voice:state` a boot-warmed ear then keeps the voice-engine class
   * idle time instead of 0, so the start's "Preparing speech recognition" warm is not swept 15 s later. Loading is not
   * listening: this opens no microphone, and the grace ends at the renderer's first report.
   */
  let bootVoiceIntent = false;
  function setBootVoiceIntent({ mode, handsFree } = {}) {
    bootVoiceIntent = String(mode || "").toLowerCase() === "auto" || handsFree === true;
    return bootVoiceIntent;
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

  // The owner's model switches (Settings, System): "Unload idle models to free VRAM" (off: a chat model is never idle
  // unloaded; memory pressure still frees it), "Keep local models loaded between requests" (on: the chat class idle time
  // of this PC's tier; off: the owner's own idle minutes, `idleMs`, exactly) and the conversation model, which counts as
  // in use while the window is on screen.
  // `activeChat`: the conversation model's ids (catalog id and engine tag), as the governor may have booked either.
  const policy = { unloadIdle: true, keepWarm: true, idleMs: 0, activeChat: [] };
  let foreground = () => false;
  function setIdlePolicy({ unloadIdle, keepWarm, idleMs, activeChat } = {}) {
    if (typeof unloadIdle === "boolean") policy.unloadIdle = unloadIdle;
    if (typeof keepWarm === "boolean") policy.keepWarm = keepWarm;
    if (idleMs !== undefined) {
      const n = Number(idleMs);
      policy.idleMs = Number.isFinite(n) && n > 0 ? Math.min(60 * 60_000, Math.round(n)) : 0;
    }
    if (activeChat !== undefined)
      policy.activeChat = [
        ...new Set(
          (Array.isArray(activeChat) ? activeChat : [activeChat])
            .map((id) => normalizeTag(id))
            .filter(Boolean),
        ),
      ].slice(0, 4);
    return { ...policy, activeChat: [...policy.activeChat] };
  }
  /** `fn()` true while the FRIDAY window is on screen (the conversation model is then in use). */
  function setForeground(fn) {
    foreground = typeof fn === "function" ? fn : () => false;
  }
  const isForeground = () => {
    try {
      return foreground() === true;
    } catch {
      return false;
    }
  };
  const CHAT_ROLES = new Set(["chat", "best", "fast"]);
  const isChatSpec = (spec) =>
    CHAT_ROLES.has(String(spec?.role || "")) && spec?.kind !== "voice-engine";
  // The conversation model on screen is in use for its idle time only: it is never pinned, so a voice load (a higher
  // priority) can still evict it and memory pressure still frees it.
  const isConversationOnScreen = (spec) =>
    policy.activeChat.length > 0 &&
    isChatSpec(spec) &&
    policy.activeChat.includes(normalizeTag(spec?.id)) &&
    isForeground();
  function setOwnerPins(ids) {
    ownerPins.clear();
    for (const id of Array.isArray(ids) ? ids : []) {
      const n = normalizeTag(id);
      if (n) ownerPins.add(n);
    }
  }
  const ownerPinned = (id) => ownerPins.has(normalizeTag(id));

  /** True while the spec must not be unloaded: the owner's keep-loaded, or the voice stack of a live voice session (the
   *  ear, the voice and the one chat model that speaks). */
  function isPinned(spec) {
    if (!spec) return false;
    if (spec.pinned === true) return true;
    if (ownerPins.has(normalizeTag(spec.id))) return true;
    if (!voiceLive) return false;
    const role = String(spec.role || "");
    if (
      voiceBrain &&
      spec.kind !== "voice-engine" &&
      CHAT_ROLES.has(role === "voice" ? "fast" : role)
    )
      return normalizeTag(spec.id) === voiceBrain;
    return VOICE_PINNED_ROLES.has(role);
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
    // The owner's switches decide a chat model's idle time; pressure (level high or critical) still frees it.
    if (isChatSpec(spec) && level === "ok" && !isPinned(spec)) {
      if (!policy.unloadIdle || isConversationOnScreen(spec)) return Infinity;
      if (!policy.keepWarm) return policy.idleMs > 0 ? policy.idleMs : idleMinutes * 60_000;
    }
    const ms = host.idleMsFor(
      ttlClassOf(spec),
      { tier: tier(), battery: onBattery(), level, pinned: isPinned(spec) },
      ttl(),
    );
    // The owner's "release after idle" choice scales every finite idle time; pressure (0) and pinned (Infinity) stay.
    return Number.isFinite(ms) && ms > 0 ? Math.round(ms * idleScale) : ms;
  }

  /**
   * How long a voice engine (`stt` or `wake`) may sit idle, in ms. Zero outside Auto mode, so Chat and Manual never keep
   * an ear loaded. In Auto the speech ear is held: never idle while the microphone is on (it is pinned like the rest of
   * the live voice stack, so a wake after a quiet spell never pays the model load again), and its class time while
   * muted (unmuting does not pay it either). The wake engine keeps its class time in Auto and is 0 while muted. High
   * pressure frees every other voice engine but not the held ear: closing it there only moved its load onto the next
   * spoken turn (the owner's "kaan taiyaar" after every quiet spell, on a 6 GB card whose free video memory sits near
   * the high line). Critical pressure frees every voice engine, held or not.
   */
  function voiceEngineIdleMs(engine, { level = "ok" } = {}) {
    const spec = { role: engine, id: `voice-${engine}`, kind: "voice-engine" };
    if (engine === "stt" && voiceMode === "auto") {
      if (level === "critical") return 0;
      if (!muted) return Infinity;
      if (level === "high") return 0;
      // Muted: the class time, unpinned (the same rule as ttlMsFor, which would read the live session as a pin).
      const ms = host.idleMsFor(
        ttlClassOf(spec),
        { tier: tier(), battery: onBattery(), level, pinned: false },
        ttl(),
      );
      return Number.isFinite(ms) && ms > 0 ? Math.round(ms * idleScale) : ms;
    }
    if (engine === "stt" && bootVoiceIntent && level !== "critical") {
      if (level === "high") return 0;
      const ms = host.idleMsFor(
        ttlClassOf(spec),
        { tier: tier(), battery: onBattery(), level, pinned: false },
        ttl(),
      );
      return Number.isFinite(ms) && ms > 0 ? Math.round(ms * idleScale) : ms;
    }
    if (!voiceEnginesWanted()) return 0;
    return ttlMsFor(spec, { level });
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
            // a model with a part that always sits in RAM is booked by its row: the fit counts all of it alike
            row.weightBytes > 0 && (row.estimated !== true || row.ramBytes > 0)
              ? row.weightBytes
              : fitBytes || row.weightBytes || 0,
          kvFixedBytes: row.kvFixedBytes ?? 0,
          kvBytesPerToken: row.kvBytesPerToken ?? 0,
          ctx: row.ctx ?? 0,
          placement: row.placement || placement || { kind: "cpu" },
          ...(row.activeWeightBytes ? { activeWeightBytes: row.activeWeightBytes } : {}),
          ...(row.ramBytes ? { ramBytes: row.ramBytes } : {}),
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
      idlePolicy: { ...policy, activeChat: [...policy.activeChat] },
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
    setVoiceBrain,
    setVoiceMode,
    setBootVoiceIntent,
    setMuted,
    voiceEnginesWanted,
    voiceEngineIdleMs,
    voiceSessionLive,
    setOwnerPins,
    setIdleMinutes,
    getIdleMinutes,
    setIdlePolicy,
    setForeground,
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
 *   chat on another engine               `unloadEngineModel(engine, id)` (main: the runner manager's unload, else a stop of
 *                                        an engine FRIDAY started; an engine the owner started is left alone)
 *   chat on llama.cpp, FRIDAY Core       `stopCore()` for Core's own id (`friday-core`), and for any llama.cpp spec when
 *                                        `unloadEngineModel` is missing or refused it (llama.cpp holds one model a process)
 *   speech                               `releaseSpeech()` (the worker closes only with nothing in flight)
 *   embed                                `unloadEmbed()` (the kernel drops the model; its own idle timer does the same)
 *   core                                 `stopCore()`
 * main.cjs passes all five. Every injected function is optional and a failure is reported as `{ ok: false }`, never thrown.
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
      const id = String(spec?.id || "");
      const isCore = /(^|[/:])friday-core$/i.test(id);
      if (engine === "llamacpp" && isCore && typeof stopCore === "function")
        return { ok: Boolean(await stopCore(spec)) };
      const r = await unloadEngineModel?.(engine, id);
      const ok = Boolean(r?.ok ?? r);
      if (!ok && engine === "llamacpp" && typeof stopCore === "function" && !unloadEngineModel)
        return { ok: Boolean(await stopCore(spec)) };
      return ok ? { ok } : { ok, ...(r?.error ? { error: String(r.error) } : {}) };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  };
}

/**
 * The `unloadEngineModel(engine, id)` main hands the evictor: the runner manager's per-model unload first (it updates
 * its resident map); a runner that has none (LM Studio, llama.cpp: one model a process) is stopped instead, but only when
 * FRIDAY started it (`isManaged(engine)`). An engine the owner started is never stopped. Never throws.
 */
function createEngineUnload({ unloadModel, isManaged, stopEngine } = {}) {
  return async function unloadEngineModel(engine, id) {
    const name = String(engine || "");
    try {
      const r =
        typeof unloadModel === "function" ? await unloadModel(name, String(id || "")) : null;
      if (r?.ok) return { ok: true };
      if (!(typeof isManaged === "function" && isManaged(name)))
        return { ok: false, error: r?.error || "an engine the owner started is left alone" };
      const stopped = await stopEngine?.(name);
      return stopped?.ok
        ? { ok: true, stopped: true }
        : { ok: false, error: String(stopped?.error || `${name} did not stop`) };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  };
}

/**
 * The rows `governor.reconcile` books from what the engines measured: Ollama's /api/ps (`size` and `size_vram`, in
 * GB here) and the runner manager's loaded models of the other runners (FRIDAY Core as `friday-core` on llama.cpp).
 * The planned row of a model (matched by tag) gives its role and planned size; a measured size fills what the plan does
 * not know, and the measured VRAM share is the placement. Returns `{ rows, engines }`: `engines` are the engines that
 * answered, so a booked model of an engine that did not answer is not dropped. A runner counts as an answer only when
 * the manager probed it within `maxProbeAgeMs` of `now` and it reports its loaded models (`reportsLoaded`). Pure.
 */
function measuredResidents({
  ollama = null,
  runners = null,
  plannedRows = [],
  residency,
  now = Date.now(),
  maxProbeAgeMs = 60_000,
} = {}) {
  const rows = [];
  const engines = [];
  const build = ({ id, engine, sizeGb, vramGb }) => {
    const planned = findPlannedRow(plannedRows, id);
    const size = Number(sizeGb) > 0 ? Number(sizeGb) : 0;
    const vram = Math.min(size, Number(vramGb) > 0 ? Number(vramGb) : 0);
    const placement =
      size > 0 && vram > 0
        ? vram >= size * 0.98
          ? { kind: "gpu" }
          : { kind: "hybrid", gpuShare: Math.round((vram / size) * 100) / 100 }
        : null;
    const base = residency?.specForChat
      ? residency.specForChat({
          tag: id,
          role: planned?.role || "chat",
          fit: size > 0 ? { needGb: size } : null,
          placement: placement || planned?.placement || { kind: "cpu" },
          rows: plannedRows,
          engine,
        })
      : { id, role: planned?.role || "chat", engine, weightBytes: size * GIB };
    const spec = { ...base, ...(placement && !planned ? { placement } : {}) };
    const role = String(spec.role || "chat");
    rows.push({ spec, priority: role === "embed" ? "background" : "chat" });
  };
  if (ollama && ollama.ok) {
    engines.push("ollama");
    for (const m of Array.isArray(ollama.models) ? ollama.models : [])
      if (m?.id) build({ id: String(m.id), engine: "ollama", sizeGb: m.sizeGb, vramGb: m.vramGb });
  }
  if (runners && Array.isArray(runners.runners)) {
    // A runner answered only when the manager probed it lately and it reports its loaded models: a stale or missing
    // probe (the manager reads its runners on demand, not on a clock) says nothing, so its bookings stay.
    const answered = (r) =>
      Number(r?.lastProbeAt) > 0 &&
      now - Number(r.lastProbeAt) <= maxProbeAgeMs &&
      r.reportsLoaded !== false;
    const fresh = runners.runners.filter((r) => r?.id && r.id !== "ollama" && answered(r));
    const engineOf = (r) => (r.id === "friday-core" ? "llamacpp" : String(r.id));
    // Core and a stock llama-server share the engine name: it has answered only when every runner of it answered.
    const stale = new Set(
      runners.runners.filter((r) => r?.id && !fresh.includes(r)).map((r) => engineOf(r)),
    );
    for (const r of fresh) {
      const engine = engineOf(r);
      // One that is not running holds nothing.
      if (!stale.has(engine)) engines.push(engine);
      if (r.id === "friday-core" || r.running === false) continue;
      for (const m of Array.isArray(r.resident) ? r.resident : []) {
        if (!m?.id || (m.state && m.state !== "ready")) continue;
        // The main runner's models are in the first list already, under the same tag: booked once.
        if (rows.some((row) => normalizeTag(row.spec.id) === normalizeTag(m.id))) continue;
        build({ id: String(m.id), engine, sizeGb: Number(m.sizeMb) > 0 ? m.sizeMb / 1024 : 0 });
      }
    }
    const core = fresh.find((r) => r.id === "friday-core" && r.running !== false);
    const coreModel = core?.resident?.find((m) => m?.id && (!m.state || m.state === "ready"));
    if (coreModel)
      build({
        id: "friday-core",
        engine: "llamacpp",
        sizeGb: Number(coreModel.sizeMb) > 0 ? coreModel.sizeMb / 1024 : 0,
      });
  }
  return { rows, engines: [...new Set(engines)] };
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

/** The engines of which one starts at boot on a T1 or bigger PC: the main runner, else the one that stands in for it. */
const BOOT_ENGINES = ["llamacpp", "ollama"];
const BOOT_ENGINE = BOOT_ENGINES[0];

/**
 * The engines that start at boot. On a PC of tier T1 or above only the main runner starts (llama.cpp: a server that holds
 * nothing until a model is asked for), and Ollama only where llama.cpp cannot; every other engine starts on the first turn that routes to it and stops again after its
 * idle time. A T0 PC starts none. `engines` is `[{ id, canStart }]` from engineStatus; an engine that cannot start is
 * never listed. Returns `{ boot: [ids], lazy: [ids] }`.
 */
function bootEngines(engines, { autoStartEngines = true } = {}) {
  const startable = (Array.isArray(engines) ? engines : []).filter((e) => e && e.canStart);
  if (autoStartEngines === false) return { boot: [], lazy: startable.map((e) => e.id) };
  const first = BOOT_ENGINES.find((id) => startable.some((e) => e.id === id));
  const boot = first ? [first] : [];
  return { boot, lazy: startable.filter((e) => !boot.includes(e.id)).map((e) => e.id) };
}

module.exports = {
  createResidency,
  createEvictor,
  createEngineUnload,
  measuredResidents,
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
