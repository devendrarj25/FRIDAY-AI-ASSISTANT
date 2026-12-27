"use strict";

/**
 * Model load manager contract (pure): what may be resident at once on this PC, from TOTAL facts only.
 *
 * The planner (electron/setup-plan.cjs) sizes each role from the PC's total RAM and total VRAM and never shrinks one
 * model because another is large. This module takes those planned specs as they are and decides, at run time, which are
 * resident, which can be evicted and which wait. It never changes a spec (no quant, context or placement change),
 * never reads free memory, never invents a bandwidth. The resource governor (electron/resource-governor.cjs) uses it as
 * the static plan: free memory is only its live guard (hold, defer, refuse at critical), never an input here.
 *
 * ModelSpec: { role, id, weightBytes, kvFixedBytes, kvBytesPerToken, ctx,
 *              placement: { kind: "gpu" | "cpu" | "hybrid", gpuLayers?, totalLayers? },
 *              pinned: false, priority, lastUsed?, activeWeightBytes?, ramBytes?, companionOf? }
 * `ramBytes`: the part of `weightBytes` that sits in RAM wherever the model runs (the per-layer table of Gemma 4 E2B, E4B).
 * A spec with `companionOf: <id>` (the vision projector of a model) is already counted in its companion's
 * `weightBytes`: with its companion in the same list it is resident or queued with it and costs nothing more.
 * Capacity:  { ramTotalBytes, vramTotalBytes, gpuBandwidthGBs|null, ramBandwidthGBs|null, commitLimitBytes|null,
 *              reserveBytes }
 * A hybrid placement may carry `gpuLayers` and `totalLayers`, or a `gpuShare` (0..1); with neither it counts as all CPU.
 * Optional soft goals on a capacity (planLoad): `marginBytes: { cpu, gpu }` and `maxChatModels` (a whole number).
 * Higher `priority` is admitted first. `pinned` specs are never evictable. `lastUsed` (a number) orders eviction.
 */

const GB = 1e9;
const GB_BIN = 1024 ** 3;

function finite(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

/** Total bytes one spec needs while loaded: weights, fixed cache and the cache of its full planned context. */
function totalBytesOf(spec) {
  return (
    finite(spec.weightBytes) +
    finite(spec.kvFixedBytes) +
    finite(spec.kvBytesPerToken) * finite(spec.ctx)
  );
}

/** The share (0..1) of the model that sits on the GPU. A hybrid with no layer counts is treated as all CPU. */
function gpuShareOf(spec) {
  const p = spec.placement || {};
  if (p.kind === "gpu") return 1;
  if (p.kind === "hybrid") {
    if (typeof p.gpuShare === "number" && Number.isFinite(p.gpuShare)) {
      return Math.min(1, Math.max(0, p.gpuShare));
    }
    const total = finite(p.totalLayers);
    if (total <= 0) return 0;
    return Math.min(1, finite(p.gpuLayers) / total);
  }
  return 0;
}

/**
 * Capacity from the PC's TOTAL facts (the hardware facts the router already reads: `ramGb`, `vramGb`,
 * `memory.commitLimitGb`). Null when the total RAM is unknown, so a caller keeps its own behaviour. The reserve is what
 * Windows and the desktop keep (a share of RAM between 3 and 6 GB) unless the caller passes the plan's own figure.
 */
function coresOf(facts) {
  const cpu = facts?.cpu;
  const physical = Number(cpu?.physicalCores);
  const logical = Number(cpu?.logicalCores ?? cpu?.threads);
  if (!(physical >= 1) && !(logical >= 1)) return null;
  const r = require("./cpu-topology.cjs").recommendThreads(
    {
      physicalCores: physical >= 1 ? physical : null,
      logicalThreads: logical >= 1 ? logical : null,
      performanceCores: Number(cpu?.performanceCores) || null,
      efficiencyCores: Number.isInteger(cpu?.efficiencyCores) ? cpu.efficiencyCores : null,
    },
    { role: "all" },
  );
  return {
    generation: r.generation,
    voice: r.split.voice,
    llm: r.split.llm,
    training: r.training,
    build: r.build,
    free: r.split.free,
  };
}

function capacityFromFacts(facts, { reserveBytes, gpuBandwidthGBs, ramBandwidthGBs } = {}) {
  const measuredGb = Number(facts?.ramGb);
  if (!Number.isFinite(measuredGb) || measuredGb <= 0) return null;
  // The planning ceiling (setup-thresholds.json, 64 GB): a bigger PC is planned as the ceiling.
  const ramGb = require("./setup-thresholds.cjs").planRamGb(measuredGb);
  const vramGb = Number(facts?.vramGb);
  const commitGb = Number(facts?.memory?.commitLimitGb ?? facts?.commitLimitGb);
  const reserve =
    typeof reserveBytes === "number" && Number.isFinite(reserveBytes) && reserveBytes >= 0
      ? reserveBytes
      : Math.min(6, Math.max(3, ramGb * 0.2)) * GB_BIN;
  const bw = (v, fallback) =>
    typeof v === "number" && v > 0
      ? v
      : typeof fallback === "number" && fallback > 0
        ? fallback
        : null;
  return {
    ramTotalBytes: ramGb * GB_BIN,
    vramTotalBytes: Number.isFinite(vramGb) && vramGb > 0 ? vramGb * GB_BIN : 0,
    gpuBandwidthGBs: bw(gpuBandwidthGBs, facts?.gpuBandwidthGBs),
    ramBandwidthGBs: bw(ramBandwidthGBs, facts?.ramBandwidthGBs),
    commitLimitBytes: Number.isFinite(commitGb) && commitGb > 0 ? commitGb * GB_BIN : null,
    reserveBytes: reserve,
    // The cores (one thread rule, cpu-topology.cjs): how many CPU-bound jobs (a model on the CPU, a build, a training
    // run) can run at once without starving the interface; null when the PC reported no core count.
    cores: coresOf(facts),
  };
}

/** A copy of `specs` with `lastUsed` set on the one named `id` (the least-recently-used order planLoad evicts by). */
function touch(specs, id, at) {
  return specs.map((s) => (s && s.id === id ? { ...s, lastUsed: at } : s));
}

/** Where the spec's bytes live: { gpu, cpu }. */
function footprintOf(spec) {
  const total = totalBytesOf(spec);
  const share = gpuShareOf(spec);
  const gpu = Math.round((total - Math.min(total, finite(spec.ramBytes))) * share);
  return { gpu, cpu: total - gpu };
}

/** The bytes the manager may hand out: RAM (bounded by the Windows commit limit, minus the reserve) and VRAM. */
function budgetOf(capacity) {
  const ram = finite(capacity.ramTotalBytes);
  const commit =
    capacity.commitLimitBytes == null ? ram : Math.min(ram, finite(capacity.commitLimitBytes));
  return {
    cpu: Math.max(0, commit - finite(capacity.reserveBytes)),
    gpu: Math.max(0, finite(capacity.vramTotalBytes)),
  };
}

function order(specs) {
  return specs
    .map((s, i) => [s, i])
    .sort(
      (a, b) =>
        Number(!!b[0].pinned) - Number(!!a[0].pinned) ||
        finite(b[0].priority) - finite(a[0].priority) ||
        a[1] - b[1],
    )
    .map((x) => x[0]);
}

/**
 * Decide what is resident. Pinned specs first, then by priority; a spec that does not fit in what is left is queued
 * (it loads on demand through `planLoad`). Specs are returned untouched.
 * @returns {{resident: object[], evictable: object[], queued: object[], reasons: {id: string, code: string, detail: string}[]}}
 */
function admit(specs, capacity) {
  const budget = budgetOf(capacity);
  let gpu = budget.gpu;
  let cpu = budget.cpu;
  const resident = [];
  const queued = [];
  const reasons = [];
  const ids = new Set(specs.map((s) => s && s.id));
  const isCompanion = (s) => Boolean(s && s.companionOf && ids.has(s.companionOf));
  for (const spec of order(specs.filter((s) => !isCompanion(s)))) {
    const f = footprintOf(spec);
    if (f.gpu <= gpu && f.cpu <= cpu) {
      gpu -= f.gpu;
      cpu -= f.cpu;
      resident.push(spec);
    } else {
      queued.push(spec);
      const alone = f.gpu <= budget.gpu && f.cpu <= budget.cpu;
      reasons.push({
        id: spec.id,
        code: spec.pinned ? "pinned-does-not-fit" : alone ? "waits-for-room" : "exceeds-capacity",
        detail: alone
          ? "fits alone; loads on demand and evicts the least recently used evictable model"
          : "needs more than this PC's total memory minus the reserve; its planned size is kept, it is not shrunk",
      });
    }
  }
  // A companion goes where its model went and costs nothing more.
  for (const spec of specs.filter(isCompanion)) {
    if (resident.some((r) => r.id === spec.companionOf)) resident.push(spec);
    else queued.push(spec);
  }
  const evictable = resident
    .filter((s) => !s.pinned && !isCompanion(s))
    .sort(
      (a, b) => finite(a.lastUsed) - finite(b.lastUsed) || finite(a.priority) - finite(b.priority),
    );
  return { resident, evictable, queued, reasons };
}

/** Roles that are not a chat model: they never count toward the chat-model cap (the embedder and the speech worker are small). */
const NOT_CHAT_ROLES = new Set(["speech", "embed", "vision", "core"]);

/** True for a spec that counts as one resident chat model (not a companion projector, not speech, embedder or Core). */
function isChatSpec(spec) {
  return Boolean(spec) && !spec.companionOf && !NOT_CHAT_ROLES.has(String(spec.role || ""));
}

/**
 * The soft residency goals of a PC tier, read from the capacity: `capacity.marginBytes` ({ cpu, gpu }, the memory kept
 * free beside other resident models) and `capacity.maxChatModels` (how many chat models may be resident together).
 * Both are absent unless the caller sets them, and both are SOFT: they only make `planLoad` evict more idle models
 * than the memory needs. They never refuse a model that fits this PC's total memory, so nothing is ever stuck.
 */
function goalsOf(capacity) {
  const m = capacity.marginBytes || {};
  const cap = Number(capacity.maxChatModels);
  return {
    gpu: finite(m.gpu),
    cpu: finite(m.cpu),
    maxChat: Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : null,
  };
}

/**
 * Load one queued spec on demand: evict the least recently used evictable residents (never pinned, never a spec of
 * higher priority than the one asked for) until it fits. ok is false when it cannot fit even then.
 *
 * On top of the memory fit, two soft goals of the PC tier (see `goalsOf`) evict further idle models when that can
 * reach them: a memory margin left free beside other residents, and a cap on resident chat models. When the goals
 * cannot be reached even by evicting every evictable model, only what the memory needs is evicted, so a model that
 * fits is never refused for them and a pinned or in-use model is never touched.
 * @returns {{ok: boolean, load: object|null, evict: object[], reason: string}}
 */
function planLoad(spec, residentSpecs, capacity) {
  const budget = budgetOf(capacity);
  const need = footprintOf(spec);
  if (need.gpu > budget.gpu || need.cpu > budget.cpu) {
    return { ok: false, load: null, evict: [], reason: "exceeds-capacity" };
  }
  const goals = goalsOf(capacity);
  const candidates = residentSpecs
    .filter((r) => !r.pinned && finite(r.priority) <= finite(spec.priority))
    .sort(
      (a, b) => finite(a.lastUsed) - finite(b.lastUsed) || finite(a.priority) - finite(b.priority),
    );
  const newIsChat = isChatSpec(spec);
  const stateAfter = (evicted) => {
    const gone = new Set(evicted);
    const left = residentSpecs.filter((r) => !gone.has(r));
    let gpu = budget.gpu;
    let cpu = budget.cpu;
    for (const r of left) {
      const f = footprintOf(r);
      gpu -= f.gpu;
      cpu -= f.cpu;
    }
    const hard = need.gpu <= gpu && need.cpu <= cpu;
    const alone = left.every((r) => r.companionOf);
    // A margin counts only in a pool the new model draws on (a CPU model on a PC with a card keeps no card margin).
    const margin =
      alone ||
      ((need.gpu === 0 || need.gpu + goals.gpu <= gpu) &&
        (need.cpu === 0 || need.cpu + goals.cpu <= cpu));
    const chat = left.filter(isChatSpec).length;
    const cap = goals.maxChat === null || !newIsChat || chat < goals.maxChat;
    return { hard, margin, cap };
  };
  const walk = (soft) => {
    const evict = [];
    let remaining = candidates.slice();
    for (;;) {
      const st = stateAfter(evict);
      if (st.hard && (!soft || (st.margin && st.cap))) return { evict, st };
      // Memory (the fit or the margin) is freed by the least recently used; the cap only by a chat model.
      const next = !st.hard || (soft && !st.margin) ? remaining[0] : remaining.find(isChatSpec);
      if (!next) return { evict, st };
      evict.push(next);
      remaining = remaining.filter((r) => r !== next);
    }
  };
  let result = walk(true);
  if (!(result.st.hard && result.st.margin && result.st.cap)) result = walk(false);
  if (result.st.hard) {
    return {
      ok: true,
      load: spec,
      evict: result.evict,
      reason: result.evict.length ? "evicts-lru" : "fits",
    };
  }
  return { ok: false, load: null, evict: [], reason: "blocked-by-pinned" };
}

/**
 * Decode speed estimate: t = gpuBytes / BW_gpu + cpuBytes / BW_cpu seconds per token, from the bytes read per token
 * (active weights, plus the cache read for `usedTokens`). Null when a bandwidth the placement needs is unknown.
 */
function estimateTokensPerSecond(spec, capacity, usedTokens = 0) {
  const read =
    finite(spec.activeWeightBytes ?? spec.weightBytes) +
    finite(spec.kvFixedBytes) +
    finite(spec.kvBytesPerToken) * finite(usedTokens);
  const share = gpuShareOf(spec);
  const gpuBytes = read * share;
  const cpuBytes = read - gpuBytes;
  const bwGpu = capacity.gpuBandwidthGBs;
  const bwCpu = capacity.ramBandwidthGBs;
  if (gpuBytes > 0 && !(typeof bwGpu === "number" && bwGpu > 0)) return null;
  if (cpuBytes > 0 && !(typeof bwCpu === "number" && bwCpu > 0)) return null;
  const seconds =
    (gpuBytes > 0 ? gpuBytes / (bwGpu * GB) : 0) + (cpuBytes > 0 ? cpuBytes / (bwCpu * GB) : 0);
  return seconds > 0 ? 1 / seconds : null;
}

module.exports = {
  admit,
  planLoad,
  isChatSpec,
  goalsOf,
  estimateTokensPerSecond,
  footprintOf,
  totalBytesOf,
  budgetOf,
  capacityFromFacts,
  touch,
};
