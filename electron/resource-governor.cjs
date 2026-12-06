/**
 * The one resource governor: how FRIDAY keeps the app and the PC responsive whatever the hardware.
 *
 *  1. Leases      Heavy consumers (local language model, speech worker, image, video and music jobs, embeddings)
 *                 ask for video memory and RAM before they load. A request is granted only when the free memory,
 *                 minus headroom the desktop needs, allows it; otherwise it shrinks to a smaller option, pauses
 *                 lower-priority work, waits in a bounded queue, or is refused with a reason. Priority:
 *                 voice > chat > background > prefetch. A holder that stops beating loses its lease.
 *  2. Job caps    Downloads, installs, generations and model loads run through small bounded queues with
 *                 cancellation tokens, so a burst of requests waits instead of piling onto the PC.
 *  3. Pressure    Free RAM and video memory read on the shared tick (no timer of its own) are classed ok, high or
 *                 critical with the same rule as kernel/stt.py. High unloads idle optional models and holds
 *                 background work; critical also refuses new heavy leases. Battery, battery saver and a thermal
 *                 speed limit prefer smaller models and defer background work.
 *  4. Lag         When the main process event loop is blocked, background leases and jobs pause. Voice never does.
 *
 *  5. Static plan A lease that carries a `spec` (a model load manager spec) is placed by the manager from this PC's TOTAL
 *                 memory (electron/model-load-manager.cjs): admit it, or evict the least recently used lower-priority
 *                 resident. Free memory is only the live guard (levels 3 and 4); it never shrinks a planned model or
 *                 moves it to the CPU.
 *  6. Deadlines   Each job class has a deadline: a job over it is aborted, its slot is released, its process is stopped
 *                 (`onTimeout`), and it is requeued once or reported in one line. `haltAll` (stop everything) stops
 *                 every lane at once.
 *
 *  7. Network    Downloads, installs and model pulls are bulk traffic. While interactive traffic runs (a voice stream, a
 *                 chat call to a cloud model, the page) or the loop lags, bulk is paced to a share of the speed it
 *                 reached on its own (`netPace`, the interactive count comes from `netBegin`); background and prefetch
 *                 downloads do not start on a metered line, and prefetch waits for interactive traffic to end.
 *  8. Graphics    The display and the Electron GPU process keep a slice of video memory out of the plan (the planned
 *                 capacity, never a smaller model). While the page drops frames or the GPU is saturated (`onFrames`),
 *                 heavy GPU jobs and leases below chat wait; a hold lasts at most `frameMaxHoldMs`.
 *  9. Apps        Child apps (ComfyUI, MCP servers, sandbox engines) start and stop in the `app` lane and picture,
 *                 video and music jobs in the `generation` lane: same caps, queues, holds, deadlines and stop-everything.
 *
 * Pure apart from the injected readers, actions and clock, so every rule is tested without Electron. It owns no
 * timer: main.cjs calls `tick()` and `onLag()` from the timers that already run (loop-lag windows).
 */
"use strict";

const loadManager = require("./model-load-manager.cjs");

const RANK = { voice: 0, chat: 1, background: 2, prefetch: 3 };
const PRIORITIES = Object.keys(RANK);

const HEAVY_MB = 1024;
const RAM_HEADROOM_MB = 1536;
const VRAM_HEADROOM_MIN_MB = 512;
const VRAM_HEADROOM_SHARE = 0.1;
// Same rule as kernel/stt.py: [share of total, floor MB, ceiling MB].
const PRESSURE_HIGH = [0.15, 2048, 3072];
const PRESSURE_CRITICAL = [0.07, 1024, 1536];

const DEFAULT_CAPS = { download: 2, install: 1, generation: 1, modelLoad: 1, app: 2 };
const DEFAULT_MAX_QUEUE = { download: 32, install: 8, generation: 8, modelLoad: 4, app: 8 };
/**
 * The queue caps of the job lanes from this PC's cores (capacity.cores, the one thread rule): the defaults are for a PC
 * with four or fewer free cores, and each further four free cores add one more default's worth of waiting jobs, up to
 * four times. Unknown cores (no core count reported) keep the defaults. An owner's `maxQueue` entry still wins.
 */
function queueCapsFor(cores) {
  const free = Number(cores?.free);
  const scale =
    Number.isFinite(free) && free >= 1 ? Math.min(4, Math.max(1, Math.ceil(free / 4))) : 1;
  return Object.fromEntries(
    Object.entries(DEFAULT_MAX_QUEUE).map(([cls, base]) => [cls, base * scale]),
  );
}
const ACTION_RING = 24;
const ACTIONS_SHOWN = 12;
const UNLOAD_RETRY_MS = 15_000;
/** A voice request waits at most this long for the governor's decision (the voice budget is 800 ms end to end). */
const VOICE_BOUND_MS = 300;
/** One pressure action (unload models, close the speech worker) may take this long before the tick stops waiting. */
const ACTION_TIMEOUT_MS = 20_000;
/** The video-memory read (nvidia-smi) may take this long before the tick uses the last reading. */
const PROBE_TIMEOUT_MS = 4_000;
/** The longest a started job of each class may run (ms; 0 = no deadline). Downloads are bounded by their own timeouts. */
const DEFAULT_DEADLINES = {
  download: 0,
  install: 30 * 60_000,
  generation: 30 * 60_000,
  modelLoad: 10 * 60_000,
  app: 3 * 60_000,
};
/** Video memory the display and the Electron GPU process keep: 5 percent of the card, between 384 MB and 1 GB. */
const DISPLAY_VRAM_MIN_MB = 384;
const DISPLAY_VRAM_MAX_MB = 1024;
const DISPLAY_VRAM_SHARE = 0.05;
/** Bulk traffic while interactive traffic runs: this share of the speed it reached alone, never below the floor. */
const BULK_SHARE_BUSY = 0.25;
const BULK_FLOOR_BPS = 256 * 1024;
/** One pause of the pacer never exceeds this, so a download is never stuck on it. */
const PACE_MAX_MS = 1000;
/** An interactive stream that forgot to end stops counting after this long. */
const INTERACTIVE_TTL_MS = 60_000;
/** Frames: this share of dropped frames, or this GPU load, holds heavy GPU work; a hold ends at the latest after the cap. */
const FRAMES_DROPPED_PCT = 15;
const FRAMES_GPU_PCT = 95;
const FRAMES_MAX_HOLD_MS = 120_000;
/** Manager priority of a lease rank: a higher number is admitted first and is evicted last. */
const SPEC_PRIORITY = [8, 6, 4, 2];
const RESIDENT_MAX = 16;
/** A model unused this long counts as idle when the idle unload frees models (same as the idle tracker's window). */
const RESIDENT_IDLE_MS = 45_000;
const LEVEL_ORDER = { ok: 0, high: 1, critical: 2 };

const mb = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Number(n)) : 0);
const pressureLine = (total, [share, floor, ceiling]) =>
  Math.min(ceiling, Math.max(floor, total * share));

/** ok, high or critical from free memory, with the kernel/stt.py thresholds. */
function memoryLevel(freeMb, totalMb) {
  if (!Number.isFinite(freeMb) || !Number.isFinite(totalMb) || totalMb <= 0) return "ok";
  if (freeMb < pressureLine(totalMb, PRESSURE_CRITICAL)) return "critical";
  if (freeMb < pressureLine(totalMb, PRESSURE_HIGH)) return "high";
  return "ok";
}

/** Video memory the display keeps out of the plan (MB): the compositor and the Electron GPU process. */
function displayReserveMb(vramTotalMb) {
  const total = Number(vramTotalMb);
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.min(
    DISPLAY_VRAM_MAX_MB,
    Math.max(DISPLAY_VRAM_MIN_MB, Math.round(total * DISPLAY_VRAM_SHARE)),
    Math.round(total / 4),
  );
}

/** Video memory the desktop compositor keeps: at least 0.5 GB or 10 percent of the card. */
function vramHeadroomMb(totalMb) {
  const total = Number(totalMb);
  const share = Number.isFinite(total) && total > 0 ? Math.round(total * VRAM_HEADROOM_SHARE) : 0;
  return Math.max(VRAM_HEADROOM_MIN_MB, share);
}

function vramLevel(freeMb, totalMb) {
  if (!Number.isFinite(freeMb) || !Number.isFinite(totalMb) || totalMb <= 0) return "ok";
  const head = vramHeadroomMb(totalMb);
  if (freeMb < head) return "critical";
  if (freeMb < head * 2) return "high";
  return "ok";
}

const worse = (a, b) => (LEVEL_ORDER[a] >= LEVEL_ORDER[b] ? a : b);

/**
 * Which resident models nobody has used for `minIdleMs`. A resident model is idle when the engine's own
 * "expires at" stamp has not moved since it was first seen: any use moves it. Needs two looks, so a model that
 * is answering right now is never taken for idle.
 */
function createIdleTracker({ now = () => Date.now(), minIdleMs = 45_000 } = {}) {
  const seen = new Map();
  return {
    observe(models = []) {
      const t = now();
      const idle = [];
      const present = new Set();
      for (const model of models) {
        const id = String(model?.id || "");
        if (!id) continue;
        present.add(id);
        const stamp = String(model.expiresAt ?? "");
        const before = seen.get(id);
        if (!before || before.stamp !== stamp) {
          seen.set(id, { stamp, since: t });
        } else if (t - before.since >= minIdleMs) {
          idle.push(id);
        }
      }
      for (const id of [...seen.keys()]) if (!present.has(id)) seen.delete(id);
      return idle;
    },
  };
}

/**
 * The Ollama tags a chat turn is using right now. A chat lease's owner is `chat:<tag>` (electron/main.cjs
 * leaseLocalModel), while Ollama lists resident models by tag, so the owner is read down to the tag before the two
 * are compared; comparing the raw owner never matched.
 */
function busyModelTags(owners = []) {
  const tags = new Set();
  for (const owner of owners) {
    const text = String(owner || "");
    if (text.startsWith("chat:") && text.length > 5) tags.add(text.slice(5));
  }
  return tags;
}

/**
 * Unload the Ollama models nothing has used since the last look, except the ones a chat turn holds. Resolves true
 * (something was unloaded), "pending" (ask again soon) or false (Ollama is not answering, or nothing is resident).
 */
async function unloadIdleOllama({ ollamaRunning, ollamaUnload, tracker, busyOwners = [] }) {
  const running = await ollamaRunning();
  if (!running?.ok || !running.models?.length) return false;
  const busy = busyModelTags(busyOwners);
  const idle = tracker.observe(running.models.filter((m) => !busy.has(m.id)));
  for (const id of idle) await ollamaUnload(id);
  return idle.length > 0 ? true : "pending";
}

/** One cancellation token: a signal for fetch and workers plus a flag. */
function createCancelToken() {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    get cancelled() {
      return controller.signal.aborted;
    },
    cancel(reason = "cancelled") {
      if (!controller.signal.aborted) controller.abort(new Error(String(reason)));
    },
  };
}

function coded(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function safely(fn, ...args) {
  if (typeof fn !== "function") return undefined;
  try {
    return await fn(...args);
  } catch {
    return undefined;
  }
}

function createResourceGovernor({
  now = () => Date.now(),
  log = () => {},
  readMemory = () => null,
  readVram = () => null,
  refreshVram = null,
  getFacts = () => null,
  // The ModelSpec rows the setup plan wrote (setup-plan.cjs specsFromPlan, runtime/setup-plan.json): a request that names
  // a planned model without its sizes is filled in from here; a figure the request carries always wins.
  getPlannedSpecs = () => [],
  getPower = () => ({ onBattery: false, saver: false, speedLimit: 100 }),
  actions = {},
  notify = () => {},
  caps = {},
  maxQueue = {},
  maxLeaseQueue = 16,
  leaseTtlMs = 45_000,
  settleMs = 30_000,
  queueTimeoutMs = 120_000,
  calmTicks = 2,
  lagPauseMs = 250,
  lagCalmWindows = 2,
  unloadEveryMs = 60_000,
  vramProbeEveryTicks = 6,
  voiceBoundMs = VOICE_BOUND_MS,
  actionTimeoutMs = ACTION_TIMEOUT_MS,
  probeTimeoutMs = PROBE_TIMEOUT_MS,
  deadlines = {},
  reserveBytes = undefined,
  displayReserve = displayReserveMb,
  getNetwork = () => null,
  netBusyTtlMs = INTERACTIVE_TTL_MS,
  bulkShare = BULK_SHARE_BUSY,
  bulkFloorBps = BULK_FLOOR_BPS,
  frameMaxHoldMs = FRAMES_MAX_HOLD_MS,
} = {}) {
  const deadlineOf = { ...DEFAULT_DEADLINES, ...deadlines };
  const capOf = { ...DEFAULT_CAPS, ...caps };
  const queueOf = { ...DEFAULT_MAX_QUEUE, ...maxQueue };
  // The lane's waiting-job cap: the owner's entry, else the default scaled by this PC's cores (queueCapsFor).
  const queueLimit = (cls) =>
    Object.hasOwn(maxQueue, cls)
      ? queueOf[cls]
      : (queueCapsFor(planCapacity()?.cores)[cls] ?? queueOf[cls]);

  const leases = new Map();
  const queue = [];
  let adjustments = [];
  let seq = 0;
  let chain = Promise.resolve();

  let memLevelNow = "ok";
  let vramLevelNow = "ok";
  let level = "ok";
  let calm = 0;
  let lastUnloadAt = -Infinity;
  let notice = null;
  let tickCount = 0;
  // Slow pressure work (the video-memory probe, unloading models) runs outside `serial`, each action once at a time.
  let probing = false;
  let unloading = false;
  const actionRunning = new Set();

  let lag = { p99Ms: 0, maxMs: 0, paused: false, calm: 0 };
  // Frames: dropped-frame share and GPU load windows (`onFrames`); `paused` holds heavy GPU work, `since` bounds it.
  const frames = { droppedPct: 0, gpuPct: 0, paused: false, calm: 0, since: 0 };
  // Network: interactive streams (id -> expiry) and the bulk pacer's own books. No timer: all read lazily.
  const interactive = new Map();
  const bulk = { peakBps: 0, windowAt: 0, windowBytes: 0, nextFreeAt: 0, pacedMs: 0 };
  let stress = "none";
  const history = [];

  const jobs = Object.fromEntries(
    Object.keys(capOf).map((cls) => [cls, { running: 0, queue: [], active: new Set() }]),
  );
  // Stop everything: nothing starts and every lane is halted until `resumeAll`.
  let halted = false;
  // Models that stay loaded after their lease ended (the engine keeps them): id -> { spec, rank, lastUsed }.
  const residents = new Map();
  let planReason = null;

  const record = (kind, detail) => {
    history.push({ at: now(), kind, detail: String(detail || "").slice(0, 200) });
    if (history.length > ACTION_RING) history.shift();
    log(`resource governor: ${kind}${detail ? ` - ${detail}` : ""}`);
  };

  /** Run work one at a time so two requests can never be decided against the same free memory. */
  const serial = (fn) => {
    const next = chain.then(fn, fn);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  // ---------------------------------------------------------------- reads
  function safeFacts() {
    try {
      return getFacts() || null;
    } catch {
      return null;
    }
  }

  function readings() {
    const facts = safeFacts();
    let ram = null;
    try {
      ram = readMemory();
    } catch {
      ram = null;
    }
    if (!ram && facts && Number(facts.ramGb) > 0 && Number.isFinite(Number(facts.ramFreeGb))) {
      ram = {
        freeMb: facts.ramFreeGb * 1024,
        totalMb: require("./setup-thresholds.cjs").planRamGb(facts.ramGb) * 1024,
      };
    }
    let vram = null;
    try {
      vram = readVram();
    } catch {
      vram = null;
    }
    if (!vram && facts && Number(facts.vramGb) > 0 && Number.isFinite(Number(facts.vramFreeGb))) {
      vram = { freeMb: facts.vramFreeGb * 1024, totalMb: facts.vramGb * 1024 };
    }
    return { ram, vram };
  }

  function liveAdjustments() {
    const t = now();
    adjustments = adjustments.filter((a) => a.until > t);
    return adjustments;
  }

  /** Free memory as the next grant should see it: the OS reading, less grants it has not shown yet. */
  function freeNow(extra = { vramMb: 0, ramMb: 0 }) {
    const { ram, vram } = readings();
    const adj = liveAdjustments();
    const sum = (key) => adj.reduce((total, a) => total + a[key], 0);
    return {
      ramMb: ram ? Number(ram.freeMb) - sum("ramMb") + extra.ramMb : null,
      vramMb: vram ? Number(vram.freeMb) - sum("vramMb") + extra.vramMb : null,
      vramTotalMb: vram ? Number(vram.totalMb) : null,
    };
  }

  const fits = (option, free) => {
    const ramOk =
      option.ramMb <= 0 || free.ramMb === null || free.ramMb - RAM_HEADROOM_MB >= option.ramMb;
    const vramOk =
      option.vramMb <= 0 ||
      free.vramMb === null ||
      free.vramMb - vramHeadroomMb(free.vramTotalMb) >= option.vramMb;
    return ramOk && vramOk;
  };

  const isHeavy = (option) => Math.max(option.vramMb, option.ramMb) >= HEAVY_MB;
  const sizeOf = (option) => option.vramMb + option.ramMb;

  // ---------------------------------------------------------------- network and frames
  const interactiveCount = () => {
    const t = now();
    for (const [id, until] of interactive) if (until <= t) interactive.delete(id);
    return interactive.size;
  };

  function netMetered() {
    try {
      return getNetwork()?.metered === true;
    } catch {
      return false;
    }
  }

  /** Heavy GPU work waits while frames drop, at most `frameMaxHoldMs` in one go (the app is never stuck). */
  const framesHeld = () => frames.paused && now() - frames.since < frameMaxHoldMs;

  /** The planned capacity: this PC's totals less the video memory the display keeps. Never changes a model's size. */
  function planCapacity() {
    const capacity = loadManager.capacityFromFacts(safeFacts(), { reserveBytes });
    if (!capacity || !(capacity.vramTotalBytes > 0)) return capacity;
    const reserve = Math.max(
      0,
      Number(displayReserve(capacity.vramTotalBytes / (1024 * 1024))) || 0,
    );
    return {
      ...capacity,
      vramTotalBytes: Math.max(0, capacity.vramTotalBytes - reserve * 1024 * 1024),
      displayReserveBytes: reserve * 1024 * 1024,
    };
  }

  /**
   * Interactive traffic (a voice stream, a chat call to a cloud model) is starting: bulk traffic is paced until
   * `end()`. A stream that never ends stops counting after `netBusyTtlMs`; `touch()` extends it.
   */
  function netBegin(kind = "interactive") {
    const id = `net-${(seq += 1)}`;
    interactive.set(id, now() + netBusyTtlMs);
    record("net-interactive", `${String(kind).slice(0, 24)} started: bulk downloads are paced`);
    return {
      touch: () => interactive.has(id) && interactive.set(id, now() + netBusyTtlMs) && true,
      end: () => interactive.delete(id),
    };
  }

  /**
   * Ask how long a bulk transfer (a download, an install fetch, a model pull) waits after `bytes` arrived. 0 while
   * nothing else needs the line. While interactive traffic or dropped frames need it (a lag of the event loop alone is not a reason), bulk gets
   * `bulkShare` of the best speed it reached alone (never below the floor); the wait is at most PACE_MAX_MS.
   */
  function netPace(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const t = now();
    // Event loop lag is not a reason by itself: a lone download raises the lag itself (its own copies and hashing), and
    // pacing it for that would slow the very transfer that caused the lag. Interactive streams and held frames are.
    const busy = interactiveCount() > 0 || framesHeld();
    if (!busy) {
      // Alone on the line: learn the speed bulk reaches, one window a second.
      if (!bulk.windowAt) bulk.windowAt = t;
      bulk.windowBytes += n;
      if (t - bulk.windowAt >= 1000) {
        bulk.peakBps = Math.max(
          bulk.peakBps * 0.98,
          (bulk.windowBytes / (t - bulk.windowAt)) * 1000,
        );
        bulk.windowAt = t;
        bulk.windowBytes = 0;
      }
      bulk.nextFreeAt = 0;
      return 0;
    }
    bulk.windowAt = 0;
    bulk.windowBytes = 0;
    const cap = Math.max(bulkFloorBps, bulk.peakBps * bulkShare);
    const start = Math.max(t, bulk.nextFreeAt);
    bulk.nextFreeAt = start + (n / cap) * 1000;
    const wait = Math.min(PACE_MAX_MS, Math.max(0, Math.ceil(bulk.nextFreeAt - t)));
    if (wait >= PACE_MAX_MS) bulk.nextFreeAt = t + PACE_MAX_MS;
    bulk.pacedMs += wait;
    return wait;
  }

  /** One window of page frame health: the dropped-frame share and the GPU load (either may be missing). */
  function onFrames(window = {}) {
    return serial(async () => {
      const dropped = Number(window.droppedPct);
      const gpu = Number(window.gpuPct);
      if (Number.isFinite(dropped) && dropped >= 0) frames.droppedPct = Math.round(dropped);
      if (Number.isFinite(gpu) && gpu >= 0) frames.gpuPct = Math.round(gpu);
      const bad = frames.droppedPct >= FRAMES_DROPPED_PCT || frames.gpuPct >= FRAMES_GPU_PCT;
      if (bad) {
        frames.calm = 0;
        if (!frames.paused) {
          frames.paused = true;
          frames.since = now();
          record(
            "frames-hold",
            `dropped frames ${frames.droppedPct} percent, GPU ${frames.gpuPct} percent: heavy GPU work waits`,
          );
        }
      } else if (frames.paused) {
        frames.calm += 1;
        if (frames.calm >= lagCalmWindows) {
          frames.paused = false;
          frames.calm = 0;
          record("frames-resume", "frames are smooth again: heavy GPU work resumed");
        }
      }
      await applyHolds();
      await drain();
      pumpAll();
    });
  }

  // ---------------------------------------------------------------- holds
  /** Why work of a rank may not start or keep running right now (null: free to run). */
  function holdFor(rank, cls = null, gpu = false) {
    if (halted) return "halt";
    if (rank <= RANK.voice) return null;
    if (lag.paused && rank >= RANK.background) return "lag";
    if (gpu && framesHeld() && rank >= RANK.background) return "frames";
    if (gpu && cls === "generation" && framesHeld() && rank >= RANK.chat) return "frames";
    if (cls === "download" || cls === "install") {
      if (rank >= RANK.background && netMetered()) return "metered";
      if (rank >= RANK.prefetch && interactiveCount() > 0) return "interactive";
    }
    // A download or an install does not hold memory, so pressure holds only the jobs that load or generate.
    const loads = cls === null || cls === "generation" || cls === "modelLoad";
    if (loads && level !== "ok" && rank >= RANK.background) return "pressure";
    if (loads && cls !== null && level === "critical") return "pressure";
    if (stress !== "none" && rank >= RANK.prefetch) return "power";
    if ((stress === "saver" || stress === "thermal") && rank >= RANK.background) return "power";
    return null;
  }

  const holdNames = () => [
    ...new Set(
      [
        ...[RANK.chat, RANK.background, RANK.prefetch].map((r) => holdFor(r)),
        holdFor(RANK.background, "download"),
        holdFor(RANK.prefetch, "download"),
        holdFor(RANK.background, "generation", true),
      ].filter(Boolean),
    ),
  ];

  async function applyHolds() {
    for (const lease of [...leases.values()]) {
      const held = holdFor(lease.rank, null, lease.vramMb > 0);
      if (held && lease.state === "active" && typeof lease.onPause === "function") {
        lease.state = "paused";
        lease.pausedFor = held;
        await safely(lease.onPause, held);
        record("lease-paused", `${lease.owner} (${held})`);
      } else if (!held && lease.state === "paused") {
        lease.state = "active";
        lease.pausedFor = null;
        lease.beatAt = now();
        await safely(lease.onResume);
        record("lease-resumed", lease.owner);
      }
    }
  }

  // ---------------------------------------------------------------- leases
  function normalise(req) {
    const given = Array.isArray(req.options) && req.options.length ? req.options : null;
    const list = (given || [{ vramMb: req.vramMb, ramMb: req.ramMb, hint: req.hint ?? null }]).map(
      (o, index) => ({
        vramMb: mb(o.vramMb),
        ramMb: mb(o.ramMb),
        hint: o.hint ?? null,
        index,
      }),
    );
    // A fixed request carries one planned placement: no smaller or CPU alternative is ever offered.
    return req.fixed === true ? list.slice(0, 1) : list;
  }

  function orderedOptions(req, rank) {
    const list = normalise(req);
    const small = rank > RANK.voice && stress !== "none";
    list.sort((a, b) => (small ? sizeOf(a) - sizeOf(b) : sizeOf(b) - sizeOf(a)));
    return level === "critical" && rank > RANK.voice ? list.filter((o) => !isHeavy(o)) : list;
  }

  // ---------------------------------------------------------------- static plan
  const preemptable = (l) =>
    (l.state === "active" || l.state === "paused") &&
    (typeof l.onPause === "function" || l.preempt === "cancel") &&
    (l.preempt !== "cancel" || typeof l.onCancel === "function");

  /** The spec a lease or resident was planned with, with the manager's priority for its rank. */
  const plannedSpecOf = (id) => {
    try {
      const rows = getPlannedSpecs();
      return (Array.isArray(rows) ? rows : []).find((r) => r && r.id === id) || {};
    } catch {
      return {};
    }
  };
  const specFor = (spec, rank, extra = {}) => ({
    ...spec,
    priority: SPEC_PRIORITY[rank] ?? 0,
    ...extra,
  });

  /**
   * Place a spec-carrying request from TOTAL memory with the model load manager. undefined: this request has no spec
   * (or no total facts), so the legacy free-memory placement applies. null: it cannot be placed (`planReason` says
   * why). Otherwise the one planned option, the leases to pause and the idle residents to evict. Never shrinks.
   */
  function placeStatic(req, rank, allowPreempt) {
    planReason = null;
    if (!req.spec || typeof req.spec !== "object") return undefined;
    const capacity = planCapacity();
    if (!capacity) return undefined;
    const [option] = orderedOptions(req, rank);
    if (!option) return null;
    const id = String(req.spec.id ?? req.owner);
    const spec = specFor({ ...plannedSpecOf(id), ...req.spec, id }, rank);
    const held = [...leases.values()].filter((l) => l.spec && l.spec.id !== id);
    const heldIds = new Set(held.map((l) => l.spec.id));
    const standing = [...residents.values()].filter(
      (r) => r.spec.id !== id && !heldIds.has(r.spec.id),
    );
    const byLease = new Map();
    const byResident = new Map();
    const list = [];
    for (const l of held) {
      // A lease of the same or better rank, or one that cannot be paused, is in use and is never evicted.
      const pinned = l.spec.pinned === true || !allowPreempt || l.rank <= rank || !preemptable(l);
      list.push(specFor(l.spec, l.rank, { pinned, lastUsed: l.beatAt }));
      byLease.set(l.spec.id, l);
    }
    for (const r of standing) {
      list.push(specFor(r.spec, r.rank, { pinned: r.spec.pinned === true, lastUsed: r.lastUsed }));
      byResident.set(r.spec.id, r);
    }
    const plan = loadManager.planLoad(spec, list, capacity);
    if (!plan.ok) {
      planReason = plan.reason;
      return null;
    }
    planReason = plan.reason;
    return {
      option,
      victims: plan.evict.map((e) => byLease.get(e.id)).filter(Boolean),
      evict: plan.evict.map((e) => byResident.get(e.id)).filter(Boolean),
      shrunk: false,
    };
  }

  /** Remember a model that stays loaded after its lease ended, newest use last, bounded. */
  function remember(lease) {
    if (!lease.spec || lease.resident !== true) return;
    residents.delete(lease.spec.id);
    residents.set(lease.spec.id, { spec: lease.spec, rank: lease.rank, lastUsed: now() });
    while (residents.size > RESIDENT_MAX) residents.delete(residents.keys().next().value);
  }

  /** The model is being used now: it becomes the most recently used resident. */
  function touchResident(id) {
    const entry = residents.get(id);
    if (entry) entry.lastUsed = now();
  }

  /** The first option that fits, with the leases that must pause to make room. null: nowhere. */
  function place(req, rank, allowPreempt) {
    const planned = placeStatic(req, rank, allowPreempt);
    if (planned !== undefined) return planned;
    const options = orderedOptions(req, rank);
    const free = freeNow();
    for (const option of options) {
      if (fits(option, free)) return { option, victims: [], shrunk: option.index !== 0 };
    }
    if (!allowPreempt) return null;
    const pool = [...leases.values()]
      .filter(
        (l) =>
          (l.state === "active" || l.state === "paused") &&
          l.rank > rank &&
          (typeof l.onPause === "function" || l.preempt === "cancel") &&
          (l.preempt !== "cancel" || typeof l.onCancel === "function"),
      )
      .sort((a, b) => b.rank - a.rank || b.grantedAt - a.grantedAt);
    for (const option of options) {
      const victims = [];
      const credit = { vramMb: 0, ramMb: 0 };
      for (const lease of pool) {
        const shortV = option.vramMb > 0 && !fits({ ...option, ramMb: 0 }, freeNow(credit));
        const shortR = option.ramMb > 0 && !fits({ ...option, vramMb: 0 }, freeNow(credit));
        if (!shortV && !shortR) break;
        if ((shortV && lease.vramMb > 0) || (shortR && lease.ramMb > 0)) {
          victims.push(lease);
          credit.vramMb += lease.vramMb;
          credit.ramMb += lease.ramMb;
        }
      }
      if (victims.length && fits(option, freeNow(credit))) {
        return { option, victims, shrunk: option.index !== 0 };
      }
    }
    return null;
  }

  function handleOf(lease) {
    return {
      get id() {
        return lease.id;
      },
      get owner() {
        return lease.owner;
      },
      get state() {
        return lease.state;
      },
      hint: lease.hint,
      shrunk: lease.shrunk,
      vramMb: lease.vramMb,
      ramMb: lease.ramMb,
      heartbeat: () => beat(lease.id),
      loaded: () => settle(lease.id),
      release: () => release(lease.id),
    };
  }

  function grant(req, rank, chosen) {
    const id = `lease-${(seq += 1)}`;
    const t = now();
    const lease = {
      id,
      owner: String(req.owner || "unknown").slice(0, 80),
      kind: String(req.kind || "other").slice(0, 24),
      priority: PRIORITIES[rank],
      rank,
      vramMb: chosen.option.vramMb,
      ramMb: chosen.option.ramMb,
      hint: chosen.option.hint,
      shrunk: chosen.shrunk,
      state: "active",
      grantedAt: t,
      beatAt: t,
      ttlMs: Number(req.ttlMs) > 0 ? Number(req.ttlMs) : leaseTtlMs,
      onPause: req.onPause,
      onResume: req.onResume,
      onCancel: req.onCancel,
      alive: req.alive,
      spec:
        req.spec && typeof req.spec === "object"
          ? { ...req.spec, id: String(req.spec.id ?? req.owner) }
          : null,
      resident: req.resident === true,
      preempt: req.preempt === "cancel" ? "cancel" : "pause",
      handle: null,
    };
    lease.handle = handleOf(lease);
    leases.set(id, lease);
    if (lease.spec) touchResident(lease.spec.id);
    if (lease.vramMb > 0 || lease.ramMb > 0) {
      adjustments.push({ id, vramMb: lease.vramMb, ramMb: lease.ramMb, until: t + settleMs });
    }
    return lease;
  }

  async function preempt(victims, evict = []) {
    for (const entry of evict) {
      residents.delete(entry.spec.id);
      await safely(actions.evictModel, entry.spec);
      record("model-evicted", `${entry.spec.id} (least recently used, made room)`);
    }
    for (const victim of victims) {
      const credit = {
        id: `credit-${victim.id}`,
        vramMb: -victim.vramMb,
        ramMb: -victim.ramMb,
        until: now() + settleMs,
      };
      if (victim.preempt === "cancel") {
        await safely(victim.onCancel);
        victim.state = "cancelled";
        leases.delete(victim.id);
        record("lease-cancelled", `${victim.owner} (made room for a higher priority)`);
      } else {
        if (victim.state === "active") await safely(victim.onPause, "preempt");
        victim.state = "suspended";
        queue.push({ resume: victim, rank: victim.rank, seq: (seq += 1), at: now() });
        record("lease-paused", `${victim.owner} (made room for a higher priority)`);
      }
      adjustments.push(credit);
    }
  }

  function enqueue(req, rank, reason, code = "waiting-for-memory") {
    let settle = () => {};
    const wait = new Promise((resolve) => {
      settle = resolve;
    });
    const entry = { req, rank, seq: (seq += 1), at: now(), settle, reason, code };
    queue.push(entry);
    const cancel = () => {
      const index = queue.indexOf(entry);
      if (index >= 0) {
        queue.splice(index, 1);
        settle({ state: "cancelled" });
      }
    };
    if (req.signal) {
      if (req.signal.aborted) cancel();
      else req.signal.addEventListener("abort", cancel, { once: true });
    }
    return { state: "queued", reason, wait, cancel };
  }

  /** Ask for memory. Resolves granted (with a lease), queued (with a promise) or refused (with a reason). */
  function acquire(req = {}) {
    const work = serial(() => acquireNow(req));
    if ((RANK[req.priority] ?? RANK.background) > RANK.voice) return work;
    // Voice always loads: a decision that is not made inside the bound answers "none" (load as if ungoverned), and a
    // lease that lands afterwards is handed back, since nobody holds it.
    let timer = null;
    const bound = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), voiceBoundMs);
      timer.unref?.();
    });
    return Promise.race([work, bound]).then((answer) => {
      clearTimeout(timer);
      if (answer) return answer;
      record("lease-bypassed", `${req.owner}: the governor was busy, voice loads without a lease`);
      work.then(
        (late) => {
          if (late?.state === "granted") late.lease?.release?.();
          else if (late?.state === "queued") late.cancel?.();
        },
        () => {},
      );
      return { state: "none", reason: "voice-bound" };
    });
  }

  async function acquireNow(req) {
    expireLeases();
    const rank = RANK[req.priority] ?? RANK.background;
    const options = orderedOptions(req, rank);
    if (!options.length) {
      record("lease-refused", `${req.owner}: memory critical`);
      return { state: "refused", reason: "memory-critical" };
    }
    const held = holdFor(
      rank,
      null,
      options.some((o) => o.vramMb > 0),
    );
    if (!held) {
      const chosen = place(req, rank, true);
      if (chosen) {
        await preempt(chosen.victims, chosen.evict);
        return { state: "granted", lease: grant(req, rank, chosen).handle };
      }
      // Bigger than this PC's total memory: waiting never helps, and the planned size is kept (not shrunk).
      if (planReason === "exceeds-capacity") {
        record("lease-refused", `${req.owner}: more than this PC's total memory`);
        return { state: "refused", reason: "exceeds-capacity" };
      }
    }
    if (halted) {
      record("lease-refused", `${req.owner}: everything is stopped`);
      return { state: "refused", reason: "deferred-halt" };
    }
    const code = held
      ? `deferred-${held}`
      : planReason === "blocked-by-pinned"
        ? planReason
        : "waiting-for-memory";
    if (req.queue === false) {
      record("lease-refused", `${req.owner}: ${held ? `deferred by ${held}` : "no room"}`);
      return { state: "refused", reason: held ? `deferred-${held}` : "no-room" };
    }
    // A paused lease waiting to resume is not a new request: it never counts against a voice request.
    const waiting = rank <= RANK.voice ? queue.filter((e) => !e.resume).length : queue.length;
    if (waiting >= maxLeaseQueue) {
      record("lease-refused", `${req.owner}: queue full`);
      return { state: "refused", reason: "queue-full" };
    }
    return enqueue(req, rank, held ? `deferred: ${held}` : "waiting for memory", code);
  }

  function beat(id) {
    const lease = leases.get(id);
    if (!lease) return false;
    lease.beatAt = now();
    return true;
  }

  function settle(id) {
    adjustments = adjustments.filter((a) => a.id !== id);
  }

  function release(id) {
    const lease = leases.get(id);
    if (!lease) return;
    leases.delete(id);
    lease.state = lease.state === "expired" ? "expired" : "released";
    remember(lease);
    settle(id);
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i].resume === lease) queue.splice(i, 1);
    }
    serial(drain).catch((error) => record("drain-failed", String(error?.message || error)));
  }

  function expireLeases() {
    const t = now();
    for (const lease of [...leases.values()]) {
      // A lease the governor paused cannot beat (its holder was told to stop), so only a live one goes silent.
      const silent = lease.state === "active" && t - lease.beatAt > lease.ttlMs;
      let gone = false;
      try {
        gone = typeof lease.alive === "function" && lease.alive() === false;
      } catch {
        gone = false;
      }
      if (silent || gone) {
        leases.delete(lease.id);
        lease.state = "expired";
        settle(lease.id);
        for (let i = queue.length - 1; i >= 0; i -= 1) {
          if (queue[i].resume === lease) queue.splice(i, 1);
        }
        record("lease-expired", `${lease.owner} (${gone ? "holder gone" : "no heartbeat"})`);
      }
    }
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const entry = queue[i];
      if (!entry.resume && t - entry.at > queueTimeoutMs) {
        queue.splice(i, 1);
        entry.settle({ state: "expired" });
        record("lease-expired", `${entry.req.owner} (waited too long)`);
      }
    }
  }

  /** Hand freed memory to the queue, best priority first, oldest first. Stops at the first one that cannot go. */
  async function drain() {
    queue.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
    for (const entry of [...queue]) {
      if (!queue.includes(entry)) continue;
      if (entry.resume) {
        const lease = entry.resume;
        if (holdFor(lease.rank)) continue;
        const free = freeNow();
        if (!fits({ vramMb: lease.vramMb, ramMb: lease.ramMb }, free)) break;
        queue.splice(queue.indexOf(entry), 1);
        lease.state = "active";
        lease.beatAt = now();
        await safely(lease.onResume);
        adjustments.push({
          id: lease.id,
          vramMb: lease.vramMb,
          ramMb: lease.ramMb,
          until: now() + settleMs,
        });
        record("lease-resumed", lease.owner);
        continue;
      }
      if (
        holdFor(
          entry.rank,
          null,
          normalise(entry.req).some((o) => o.vramMb > 0),
        )
      )
        continue;
      const chosen = place(entry.req, entry.rank, true);
      if (!chosen) {
        if (planReason === "exceeds-capacity") {
          queue.splice(queue.indexOf(entry), 1);
          entry.settle({ state: "refused", reason: "exceeds-capacity" });
          continue;
        }
        if (orderedOptions(entry.req, entry.rank).length === 0) {
          queue.splice(queue.indexOf(entry), 1);
          entry.settle({ state: "refused", reason: "memory-critical" });
          continue;
        }
        break;
      }
      queue.splice(queue.indexOf(entry), 1);
      await preempt(chosen.victims, chosen.evict);
      entry.settle({ state: "granted", lease: grant(entry.req, entry.rank, chosen).handle });
    }
  }

  // ---------------------------------------------------------------- jobs
  const startable = (cls, entry) => !holdFor(entry.rank, cls, entry.gpu === true);

  /** One line for a job that was stopped or given up; the courtesy never throws. */
  const tell = (line) => {
    try {
      notify(line);
    } catch {
      /* the line is a courtesy */
    }
  };

  function startJob(cls, lane, entry) {
    lane.running += 1;
    const controller = new AbortController();
    if (entry.signal) {
      if (entry.signal.aborted) controller.abort(entry.signal.reason);
      else {
        entry.signal.addEventListener("abort", () => controller.abort(entry.signal.reason), {
          once: true,
        });
      }
    }
    let ended = false;
    let timer = null;
    const handle = { entry, controller, stop: null };
    // The one place a job's slot is given back: normal end, deadline and stop-everything all come here, once.
    const endJob = () => {
      if (ended) return false;
      ended = true;
      clearTimeout(timer);
      lane.active.delete(handle);
      lane.running -= 1;
      return true;
    };
    /** Abort the job, stop its process, free its slot. The job's own late result is ignored. */
    handle.stop = (error) => {
      if (!endJob()) return false;
      controller.abort(error);
      if (typeof entry.onTimeout === "function") void safely(entry.onTimeout, error.code);
      return true;
    };
    lane.active.add(handle);
    const limit = Number.isFinite(entry.deadlineMs) ? entry.deadlineMs : deadlineOf[cls];
    if (limit > 0) {
      // One timer per running job, cleared when it ends: no always-on timer.
      timer = setTimeout(() => {
        const error = coded("DEADLINE", `${cls} job ran over ${Math.round(limit / 1000)} s`);
        if (!handle.stop(error)) return;
        record("job-deadline", `${cls}: stopped after ${Math.round(limit / 1000)} s, slot freed`);
        if (entry.retry > 0 && !halted) {
          entry.retry -= 1;
          entry.seq = seq += 1;
          lane.queue.push(entry);
        } else {
          tell(`A ${cls} job took too long and was stopped.`);
          entry.reject(error);
        }
        pump(cls);
      }, limit);
      timer.unref?.();
    }
    Promise.resolve()
      .then(() => entry.fn({ signal: controller.signal }))
      .then(
        (value) => {
          if (endJob()) entry.resolve(value);
        },
        (error) => {
          if (endJob()) entry.reject(error);
        },
      )
      .finally(() => pump(cls));
  }

  function pump(cls) {
    const lane = jobs[cls];
    lane.queue.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
    while (lane.running < capOf[cls]) {
      const index = lane.queue.findIndex((entry) => startable(cls, entry));
      if (index < 0) return;
      const [entry] = lane.queue.splice(index, 1);
      startJob(cls, lane, entry);
    }
  }

  const pumpAll = () => Object.keys(jobs).forEach(pump);

  /**
   * Run `fn` inside the class cap. Waits in a bounded queue; rejects QUEUE_FULL or CANCELLED. A started job is bound
   * by the class deadline (`deadlineMs` overrides it, 0 for none; `gpu: true` marks a heavy GPU job, which waits while frames drop): over it, the job's signal aborts, `onTimeout` runs
   * (the caller kills its child process there), the slot is freed, and the job is requeued `retry` times (default 0)
   * before it rejects DEADLINE.
   */
  function run(
    cls,
    fn,
    { priority = "background", signal = null, deadlineMs, onTimeout, retry = 0, gpu = false } = {},
  ) {
    const lane = jobs[cls];
    if (!lane) return Promise.reject(new TypeError(`unknown job class ${String(cls)}`));
    if (signal?.aborted) return Promise.reject(coded("CANCELLED", "cancelled before it started"));
    if (halted) return Promise.reject(coded("CANCELLED", "everything is stopped"));
    if (lane.queue.length >= queueLimit(cls)) {
      record("job-refused", `${cls} queue is full`);
      return Promise.reject(coded("QUEUE_FULL", `too many ${cls} jobs are waiting`));
    }
    return new Promise((resolve, reject) => {
      const entry = {
        fn,
        resolve,
        reject,
        signal: signal || undefined,
        rank: RANK[priority] ?? RANK.background,
        seq: (seq += 1),
        deadlineMs,
        onTimeout,
        gpu: gpu === true,
        retry: Number(retry) > 0 ? Math.floor(Number(retry)) : 0,
      };
      lane.queue.push(entry);
      if (signal) {
        signal.addEventListener(
          "abort",
          () => {
            const index = lane.queue.indexOf(entry);
            if (index >= 0) {
              lane.queue.splice(index, 1);
              reject(coded("CANCELLED", "cancelled while waiting"));
            }
          },
          { once: true },
        );
      }
      pump(cls);
    });
  }

  /**
   * Stop everything (the kill switch): every running job is aborted and its process stopped, every waiting job and
   * lease request is cancelled, and every lease is cancelled or paused. Nothing starts again until `resumeAll`.
   */
  async function haltAll(reason = "stop-everything") {
    halted = true;
    record("halt-all", reason);
    for (const lane of Object.values(jobs)) {
      for (const handle of [...lane.active]) {
        const error = coded("CANCELLED", "stopped by stop everything");
        if (handle.stop(error)) handle.entry.reject(error);
      }
      for (const entry of lane.queue.splice(0)) {
        entry.reject(coded("CANCELLED", "stopped by stop everything"));
      }
    }
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i].resume) continue;
      queue.splice(i, 1)[0].settle({ state: "cancelled" });
    }
    for (const lease of [...leases.values()]) {
      if (lease.preempt === "cancel" && typeof lease.onCancel === "function") {
        leases.delete(lease.id);
        lease.state = "cancelled";
        settle(lease.id);
        await safely(lease.onCancel);
      } else if (lease.state === "active" && typeof lease.onPause === "function") {
        lease.state = "paused";
        lease.pausedFor = "halt";
        await safely(lease.onPause, "halt");
      }
    }
  }

  /** Stop everything is over: holds lift, paused leases resume and waiting work moves again. */
  function resumeAll() {
    if (!halted) return serial(async () => undefined);
    halted = false;
    record("resume-all", "stop everything lifted");
    return serial(async () => {
      await applyHolds();
      await drain();
      pumpAll();
    });
  }

  // ---------------------------------------------------------------- pressure and power
  function powerStress() {
    let power = null;
    try {
      power = getPower();
    } catch {
      power = null;
    }
    if (!power) return "none";
    if (Number(power.speedLimit) < 100) return "thermal";
    if (power.saver === true) return "saver";
    if (power.onBattery === true) return "battery";
    return "none";
  }

  /** Wait for `run` at most `ms`; the work itself is never abandoned, only waited for. Resolves true when it ended. */
  async function within(run, ms) {
    let timer = null;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
      timer.unref?.();
    });
    const ended = await Promise.race([run.then(() => true), late]);
    clearTimeout(timer);
    return ended;
  }

  /** Unload idle models and speech. Runs outside `serial`; each action has its own deadline and runs one at a time. */
  async function unloadIdle(why) {
    lastUnloadAt = now();
    const held = [...leases.values()].filter((l) => l.state === "active" || l.state === "paused");
    const busy = {
      busyOwners: held.map((l) => l.owner),
      busyKinds: [...new Set(held.map((l) => l.kind))],
    };
    const parts = [];
    for (const [name, fn] of [
      ["models", actions.unloadIdleModels],
      ["speech", actions.unloadSpeech],
    ]) {
      if (typeof fn !== "function") continue;
      if (actionRunning.has(name)) {
        parts.push(`${name}:busy`);
        continue;
      }
      actionRunning.add(name);
      let outcome = { ok: false, value: undefined };
      const run = Promise.resolve()
        .then(() => fn(busy))
        .then(
          (value) => {
            outcome = { ok: true, value };
          },
          (error) => {
            record("unload-failed", `${name}: ${String(error?.message || error)}`);
          },
        )
        .finally(() => actionRunning.delete(name));
      if (!(await within(run, actionTimeoutMs))) {
        record("unload-slow", `${name} did not finish in ${Math.round(actionTimeoutMs / 1000)} s`);
        parts.push(`${name}:slow`);
        continue;
      }
      if (!outcome.ok) continue;
      const result = outcome.value;
      // "pending": the action wants one more look before it frees anything, so ask again soon, not in a minute.
      if (name === "models" && result === true) {
        // The engine dropped what nothing had used lately: forget those residents so the plan matches the PC.
        for (const [id, entry] of residents) {
          if (now() - entry.lastUsed >= RESIDENT_IDLE_MS) residents.delete(id);
        }
      }
      if (result === "pending") lastUnloadAt = now() - unloadEveryMs + UNLOAD_RETRY_MS;
      parts.push(
        `${name}:${result === "pending" ? "waiting" : result === false ? "kept" : "freed"}`,
      );
    }
    record("unload-idle", `${why}; ${parts.join(" ") || "nothing to free"}`);
  }

  /** Read the card again, bounded and one at a time; a probe that hangs only means the old reading is used. */
  async function probeVram() {
    if (probing || typeof refreshVram !== "function") return;
    probing = true;
    const run = safely(refreshVram).finally(() => {
      probing = false;
    });
    if (!(await within(run, probeTimeoutMs))) record("probe-slow", "the video memory read is slow");
  }

  /**
   * One pressure reading. The bookkeeping (levels, notices, holds, the queue) runs in `serial`; the slow parts, the
   * card probe and unloading models, run outside it so a voice request never waits behind nvidia-smi or Ollama.
   */
  async function tick() {
    tickCount += 1;
    const knownCard = Boolean(readings().vram) || Number(safeFacts()?.vramGb) > 0;
    const wantsVram =
      [...leases.values(), ...queue.map((e) => e.req || {})].some((l) => mb(l.vramMb) > 0) ||
      (knownCard && tickCount % vramProbeEveryTicks === 1);
    if (wantsVram) await probeVram();
    let unloadWhy = null;
    await serial(async () => {
      expireLeases();
      const { ram, vram } = readings();
      memLevelNow = ram ? memoryLevel(Number(ram.freeMb), Number(ram.totalMb)) : "ok";
      vramLevelNow = vram ? vramLevel(Number(vram.freeMb), Number(vram.totalMb)) : "ok";
      const wanted = worse(memLevelNow, vramLevelNow);
      const before = level;
      if (LEVEL_ORDER[wanted] > LEVEL_ORDER[level]) {
        level = wanted;
        calm = 0;
      } else if (LEVEL_ORDER[wanted] < LEVEL_ORDER[level]) {
        calm += 1;
        if (calm >= calmTicks) {
          level = wanted;
          calm = 0;
        }
      } else {
        calm = 0;
      }
      stress = powerStress();
      if (level !== before) record("pressure", `${before} -> ${level}`);
      if (level === "critical" && before !== "critical") {
        notice = "Memory is very low: FRIDAY is holding new heavy work until it frees up.";
        try {
          notify(notice);
        } catch {
          /* the line is a courtesy */
        }
      } else if (level === "ok") {
        notice = null;
      }
      if (level !== "ok" && !unloading && now() - lastUnloadAt >= unloadEveryMs) {
        unloading = true;
        lastUnloadAt = now();
        unloadWhy = level;
      }
    });
    if (unloadWhy) {
      try {
        await unloadIdle(unloadWhy);
      } finally {
        unloading = false;
      }
    }
    await serial(async () => {
      await applyHolds();
      await drain();
      pumpAll();
    });
  }

  /** One window of main-process event loop delay (electron/loop-lag.cjs). */
  function onLag(window = {}) {
    return serial(async () => {
      const p99 = Number(window.p99Ms);
      const max = Number(window.maxMs);
      if (!Number.isFinite(p99) || p99 < 0) return;
      lag.p99Ms = Math.round(p99);
      lag.maxMs = Number.isFinite(max) ? Math.round(max) : 0;
      if (p99 >= lagPauseMs) {
        lag.calm = 0;
        if (!lag.paused) {
          lag.paused = true;
          record(
            "lag-pause",
            `event loop p99 ${lag.p99Ms} ms, longest ${lag.maxMs} ms: background work paused`,
          );
        }
      } else if (lag.paused) {
        lag.calm += 1;
        if (lag.calm >= lagCalmWindows) {
          lag.paused = false;
          lag.calm = 0;
          record("lag-resume", `event loop p99 ${lag.p99Ms} ms: background work resumed`);
        }
      }
      await applyHolds();
      pumpAll();
    });
  }

  // ---------------------------------------------------------------- status
  function status() {
    const t = now();
    const { ram, vram } = readings();
    const capacity = planCapacity();
    const standing = [
      ...[...leases.values()]
        .filter((l) => l.spec)
        .map((l) => ({ spec: l.spec, rank: l.rank, lastUsed: l.beatAt, inUse: true })),
      ...[...residents.values()]
        .filter((r) => ![...leases.values()].some((l) => l.spec?.id === r.spec.id))
        .map((r) => ({ ...r, inUse: false })),
    ];
    return {
      ok: true,
      at: t,
      halted,
      level,
      notice,
      memory: ram
        ? {
            freeMb: Math.round(Number(ram.freeMb)),
            totalMb: Math.round(Number(ram.totalMb)),
            level: memLevelNow,
          }
        : null,
      vram: vram
        ? {
            freeMb: Math.round(Number(vram.freeMb)),
            totalMb: Math.round(Number(vram.totalMb)),
            level: vramLevelNow,
          }
        : null,
      lag: { p99Ms: lag.p99Ms, maxMs: lag.maxMs, paused: lag.paused },
      frames: {
        droppedPct: frames.droppedPct,
        gpuPct: frames.gpuPct,
        held: framesHeld(),
        displayReserveMb: capacity?.displayReserveBytes
          ? Math.round(capacity.displayReserveBytes / (1024 * 1024))
          : 0,
      },
      network: {
        interactive: interactiveCount(),
        metered: netMetered(),
        busy: interactiveCount() > 0 || framesHeld(),
        peakBps: Math.round(bulk.peakBps),
        pacedMs: Math.round(bulk.pacedMs),
      },
      power: { stress, preferSmall: stress !== "none" },
      holds: holdNames(),
      leases: [...leases.values()].map((l) => ({
        id: l.id,
        owner: l.owner,
        kind: l.kind,
        priority: l.priority,
        state: l.state,
        vramMb: l.vramMb,
        ramMb: l.ramMb,
        ageMs: t - l.grantedAt,
      })),
      resident: standing.map((r) => {
        const speed = capacity ? loadManager.estimateTokensPerSecond(r.spec, capacity) : null;
        return {
          id: r.spec.id,
          role: r.spec.role ?? null,
          priority: PRIORITIES[r.rank],
          inUse: r.inUse,
          lastUsed: r.lastUsed,
          bytes: loadManager.totalBytesOf(r.spec),
          tokensPerSecond: speed === null ? null : Math.round(speed * 10) / 10,
        };
      }),
      queued: queue.map((e) =>
        e.resume
          ? { owner: e.resume.owner, priority: PRIORITIES[e.rank], resume: true }
          : {
              owner: String(e.req.owner || "unknown"),
              priority: PRIORITIES[e.rank],
              reason: e.reason,
              code: e.code,
            },
      ),
      jobs: Object.fromEntries(
        Object.entries(jobs).map(([cls, lane]) => [
          cls,
          {
            running: lane.running,
            queued: lane.queue.length,
            cap: capOf[cls],
            maxQueue: queueLimit(cls),
            saturated: lane.queue.length >= queueLimit(cls),
            deadlineMs: deadlineOf[cls] ?? 0,
          },
        ]),
      ),
      actions: history.slice(-ACTIONS_SHOWN),
    };
  }

  /** A row for the diagnostics list from outside (a window that hung, a process that went away). */
  const note = (kind, detail) => record(String(kind || "note").slice(0, 40), detail);

  return {
    acquire,
    run,
    note,
    tick,
    onLag,
    onFrames,
    netBegin,
    netPace,
    haltAll,
    resumeAll,
    touch: touchResident,
    status,
    level: () => level,
    allowsPrefetch: () =>
      level === "ok" && !holdFor(RANK.prefetch) && !holdFor(RANK.prefetch, "download"),
    whenIdle: () => chain,
  };
}

module.exports = {
  createResourceGovernor,
  createCancelToken,
  createIdleTracker,
  busyModelTags,
  unloadIdleOllama,
  memoryLevel,
  vramLevel,
  vramHeadroomMb,
  displayReserveMb,
  RAM_HEADROOM_MB,
  RANK,
  DEFAULT_CAPS,
  DEFAULT_MAX_QUEUE,
  queueCapsFor,
  DEFAULT_DEADLINES,
  VOICE_BOUND_MS,
};
