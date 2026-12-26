/**
 * Prewarm and progressive answering for local models (pure, injected clock, timers and loader).
 *
 * A model that is not loaded costs its cold-load seconds on the first turn that needs it. Two things hide that cost
 * without keeping every installed model loaded:
 *
 *   1. Prewarm: when a trigger says the owner is about to need a model (switching to Auto or a wake word, putting the
 *      cursor in the chat box after an idle spell, picking another model or chat mode, a workflow due within a minute),
 *      that one model is loaded ahead of the turn through the governor's prefetch rate (never ahead of a real load,
 *      never under memory pressure or on battery). Triggers are debounced, cancelled by Stop everything and by a real
 *      turn, counted as hit or miss, and a trigger whose hit rate stays low turns itself off. Which triggers a PC runs
 *      is its tier's row of `residency.prewarm` in config/chat-tiers.json (a PC of tier T0 warms only for Auto mode).
 *   2. Progressive answering: when the model the turn needs is cold and a faster model is already resident, the turn
 *      starts on the resident model and hands off to the better one for a long or hard answer, while the better model
 *      loads. A model the owner picked by hand is kept (the turn only says it is loading).
 *
 * Nothing here loads a model itself: `warm` is injected (main.cjs calls `modelsApi.ollamaWarm` inside
 * `loadLeases.runLoad("prefetch", ...)`). `bootWarmDecision` is the only reader of the start-up scheduler's
 * `warmModels` and `modelWarmIdleMs` (electron/startup-scheduler.cjs TIER_POLICY).
 */
"use strict";

const TRIGGERS = ["voice-mode", "chat-focus", "model-switch", "workflow-due", "after-swap"];

/** Per trigger: how long a burst of requests is collapsed (trailing, last wins), the least gap between two warms of one model, and the owner idle time the trigger needs first. */
const TRIGGER_DEFAULTS = {
  "voice-mode": { debounceMs: 0, minGapMs: 10 * 60_000, needsIdleMs: 0 },
  "chat-focus": { debounceMs: 400, minGapMs: 60_000, needsIdleMs: 60_000 },
  "model-switch": { debounceMs: 1500, minGapMs: 0, needsIdleMs: 0 },
  "workflow-due": { debounceMs: 0, minGapMs: 60_000, needsIdleMs: 0 },
  // A quick answer came from the loaded model because the right one was cold: that one loads behind it.
  "after-swap": { debounceMs: 1000, minGapMs: 60_000, needsIdleMs: 0 },
};

/** How many turns in a row the loaded model may stand in for one that is cold; the next turn waits for the load. */
const MAX_SWAPS = 2;

/** A warm that nobody used within this long counts as a miss. */
const HIT_WINDOW_MS = 5 * 60_000;
const MIN_SAMPLES = 5;
const MIN_HIT_RATE = 0.2;

function readTiersTable() {
  try {
    const row = require("./resource-paths.cjs").readConfigJson("chat-tiers.json", null);
    return (row && Object.prototype.hasOwnProperty.call(row, "value") ? row.value : row) || {};
  } catch {
    return {};
  }
}

/**
 * What a tier prewarms: `{ enabled, triggers }`: the tier's row of `residency.prewarm`, as long as the start-up
 * scheduler's `warmModels` allows it. A T0 PC (`warmModels` false) runs only `voice-mode`: Auto mode was switched on, the
 * brain is needed with the first sentence, and nothing else loads ahead there.
 */
function policyFor(tier, { tiers = readTiersTable() } = {}) {
  let warmModels = false;
  try {
    warmModels = require("./startup-scheduler.cjs").TIER_POLICY[tier]?.warmModels === true;
  } catch {
    warmModels = false;
  }
  const row = tiers?.ollamaSettings?.residency?.prewarm?.[tier];
  const triggers = (Array.isArray(row) ? row : []).filter(
    (t) => TRIGGERS.includes(t) && (warmModels || t === "voice-mode"),
  );
  return { enabled: triggers.length > 0, triggers };
}

/**
 * The start-up warm of the fast model: `warm` only on a tier whose scheduler policy says `warmModels`, after the owner
 * has been quiet for the tier's `modelWarmIdleMs` and only when there is an intent (Auto mode was on, or a chat model
 * was used lately). Resolves `{ warm, waitMs, reason }`; `waitMs` is how much longer to wait for the quiet.
 */
function bootWarmDecision({ tier = "T1", idleMs = 0, hasIntent = false } = {}) {
  let policy = null;
  try {
    policy = require("./startup-scheduler.cjs").TIER_POLICY[tier] || null;
  } catch {
    policy = null;
  }
  if (!policy || policy.warmModels !== true) return { warm: false, waitMs: 0, reason: "tier" };
  if (!hasIntent) return { warm: false, waitMs: 0, reason: "no-intent" };
  const need = Number(policy.modelWarmIdleMs);
  const quiet = Math.max(0, Number(idleMs) || 0);
  if (Number.isFinite(need) && quiet < need)
    return { warm: false, waitMs: need - quiet, reason: "not-quiet" };
  return { warm: true, waitMs: 0, reason: "ready" };
}

function createPrewarm({
  tier = () => "T1",
  policy = () => policyFor(tier()),
  warm = async () => ({ ok: false }),
  allowed = () => true,
  isResident = () => false,
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  log = () => {},
  defaults = TRIGGER_DEFAULTS,
  hitWindowMs = HIT_WINDOW_MS,
  minSamples = MIN_SAMPLES,
  minHitRate = MIN_HIT_RATE,
} = {}) {
  /** Pending (debounced) requests: trigger -> { timer, tag, role }. Last request of a trigger wins. */
  const pending = new Map();
  /** Warms that ran and were not used yet: tag -> { at, trigger }. */
  const warmed = new Map();
  /** Last time a model was warmed: `${trigger}:${tag}` -> at. */
  const lastWarmAt = new Map();
  const stats = Object.fromEntries(
    TRIGGERS.map((t) => [t, { hits: 0, misses: 0, warms: 0, skipped: 0 }]),
  );
  const disabled = new Set();
  let inFlight = null;
  let halted = false;

  const cfg = (trigger) => ({ ...(TRIGGER_DEFAULTS[trigger] || {}), ...(defaults[trigger] || {}) });

  function expire() {
    const t = now();
    for (const [tag, row] of [...warmed]) {
      if (t - row.at < hitWindowMs) continue;
      warmed.delete(tag);
      const s = stats[row.trigger];
      if (s) s.misses += 1;
      judge(row.trigger);
    }
  }

  /** A trigger with enough samples and a hit rate below the floor turns itself off (the owner can enable it again). */
  function judge(trigger) {
    const s = stats[trigger];
    if (!s) return;
    const total = s.hits + s.misses;
    if (total >= minSamples && s.hits / total < minHitRate && !disabled.has(trigger)) {
      disabled.add(trigger);
      log(`prewarm: ${trigger} turned off (${s.hits} of ${total} warms were used)`);
    }
  }

  const skip = (trigger, reason) => {
    if (stats[trigger]) stats[trigger].skipped += 1;
    return { status: "skipped", reason };
  };

  /** Runs one warm. `settled({ status: "warmed" | "failed" | "skipped", reason? })` tells a caller that waits (the boot stage). */
  async function fire(trigger, tag, role, settled = () => undefined) {
    pending.delete(trigger);
    const end = (outcome) => {
      try {
        settled(outcome);
      } catch {
        /* a caller's hook never breaks a warm */
      }
    };
    if (halted) return end({ status: "skipped", reason: "halted" });
    if (!policy().triggers.includes(trigger)) return end({ status: "skipped", reason: "tier" });
    if (disabled.has(trigger)) return end({ status: "skipped", reason: "disabled" });
    if (!allowed()) return end({ status: "skipped", reason: "busy" });
    if (isResident(tag)) return end({ status: "skipped", reason: "resident" });
    const key = `${trigger}:${tag}`;
    if (now() - (lastWarmAt.get(key) ?? -Infinity) < cfg(trigger).minGapMs) {
      return end({ status: "skipped", reason: "recent" });
    }
    const controller = new AbortController();
    inFlight = controller;
    lastWarmAt.set(key, now());
    let outcome = { status: "failed" };
    try {
      const r = await warm({ tag, role, trigger, signal: controller.signal });
      if (controller.signal.aborted) {
        outcome = { status: "skipped", reason: "halted" };
      } else if (r && r.ok !== false) {
        stats[trigger].warms += 1;
        warmed.set(tag, { at: now(), trigger });
        outcome = { status: "warmed" };
      }
    } catch (error) {
      log(`prewarm: ${trigger} ${tag} failed (${String(error?.message || error)})`);
    } finally {
      if (inFlight === controller) inFlight = null;
    }
    return end(outcome);
  }

  /**
   * A trigger fired. `idleForMs` is how long the chat has been unused (the chat-focus trigger needs a quiet spell first).
   * Returns `{ status: "scheduled" | "skipped", reason? }`; nothing throws. A request that was scheduled calls
   * `onSettled({ status, reason? })` once its warm has ended (warmed, failed or skipped late); a request that was skipped
   * at once never does (its answer is the return value).
   */
  function request({ trigger, tag, role = "best", idleForMs = Infinity, onSettled } = {}) {
    expire();
    if (!TRIGGERS.includes(trigger) || !tag) return skip(trigger, "unknown");
    if (halted) return skip(trigger, "halted");
    if (!policy().triggers.includes(trigger)) return skip(trigger, "tier");
    if (disabled.has(trigger)) return skip(trigger, "disabled");
    const c = cfg(trigger);
    if (Number(idleForMs) < c.needsIdleMs) return skip(trigger, "not-idle");
    if (isResident(tag)) return skip(trigger, "resident");
    if (!allowed()) return skip(trigger, "busy");
    if (now() - (lastWarmAt.get(`${trigger}:${tag}`) ?? -Infinity) < c.minGapMs)
      return skip(trigger, "recent");
    const before = pending.get(trigger);
    if (before) clearTimer(before.timer);
    const run = () => void fire(trigger, String(tag), role, onSettled);
    if (c.debounceMs > 0) {
      const timer = setTimer(run, c.debounceMs);
      timer?.unref?.();
      pending.set(trigger, { timer, tag: String(tag), role });
    } else {
      pending.set(trigger, { timer: null, tag: String(tag), role });
      run();
    }
    return { status: "scheduled" };
  }

  /** A real turn used this model: a prewarm of it was a hit. Also cancels waiting prewarms of other models. */
  function noteUse(tag, { cancelOthers = true } = {}) {
    expire();
    const row = warmed.get(String(tag));
    if (row) {
      warmed.delete(String(tag));
      stats[row.trigger].hits += 1;
      judge(row.trigger);
    }
    if (cancelOthers) {
      for (const [trigger, p] of [...pending]) {
        if (p.tag === String(tag)) continue;
        if (p.timer) clearTimer(p.timer);
        pending.delete(trigger);
      }
    }
    return Boolean(row);
  }

  /** Stop everything: no waiting request fires, a load that started is told to stop, nothing new is accepted until `resume`. */
  function cancelAll(reason = "cancelled") {
    halted = reason === "stop-everything" || reason === "halt" ? true : halted;
    for (const p of pending.values()) if (p.timer) clearTimer(p.timer);
    pending.clear();
    if (inFlight) inFlight.abort(new Error(String(reason)));
    inFlight = null;
  }

  function resume() {
    halted = false;
  }

  function enable(trigger) {
    disabled.delete(trigger);
    if (stats[trigger]) Object.assign(stats[trigger], { hits: 0, misses: 0 });
  }

  function status() {
    expire();
    return {
      tier: tier(),
      triggers: policy().triggers,
      disabled: [...disabled],
      pending: [...pending].map(([trigger, p]) => ({ trigger, tag: p.tag })),
      stats: JSON.parse(JSON.stringify(stats)),
    };
  }

  return { request, noteUse, cancelAll, resume, enable, status };
}

/**
 * Which model answers a turn, and what the owner is told. Inputs:
 *   `selected`    { id, resident: bool, coldLoadMs: number|null, role }  the model the route chose
 *   `resident`    [{ id, role }]  local models loaded now that could answer (the fast voice model first)
 *   `mode`        "manual" (the owner picked this model) or "auto"
 *   `hard`        the task is long or hard (code, reasoning, a long answer expected)
 *   `voice`       a spoken turn
 *   `residentColdRatio`  how much slower than the resident model the cold one must be to start on the resident (default 3)
 * Result: `{ model, handoff, loading }`: `model` is the id to start on, `handoff` is the selected id to move to once it is
 * loaded (null = no hand-off), `loading` is `{ model, etaMs, class }` to publish as data on the governor notice channel
 * (null when nothing is loading). A manual pick is never replaced. Cloud models are never offered here (locals only).
 */
function chooseProgressive({
  selected,
  resident = [],
  mode = "auto",
  hard = false,
  voice = false,
  coldLoadMsOfResident = null,
  residentColdRatio = 3,
} = {}) {
  if (!selected || !selected.id) return { model: null, handoff: null, loading: null };
  if (selected.resident) return { model: selected.id, handoff: null, loading: null };
  const loading = {
    model: selected.id,
    etaMs: Number.isFinite(selected.coldLoadMs) ? Math.round(selected.coldLoadMs) : null,
    class: selected.role || "best",
  };
  if (mode === "manual") return { model: selected.id, handoff: null, loading };
  const fallback = (Array.isArray(resident) ? resident : []).find(
    (r) => r && r.id && r.id !== selected.id,
  );
  if (!fallback) return { model: selected.id, handoff: null, loading };
  const slow = Number.isFinite(selected.coldLoadMs) ? selected.coldLoadMs : Infinity;
  const base =
    Number.isFinite(coldLoadMsOfResident) && coldLoadMsOfResident > 0 ? coldLoadMsOfResident : 1;
  const muchSlower = slow >= base * residentColdRatio;
  // A spoken turn never waits for a cold model when a resident one can answer. A typed turn does when the cold model
  // is not much slower than the resident one; a cold load of unknown length counts as much slower.
  if (voice || muchSlower) {
    return { model: fallback.id, handoff: hard ? selected.id : null, loading };
  }
  return { model: selected.id, handoff: null, loading };
}

/** The shortest and the longest fixed head of a spoken prompt that is worth reading ahead (characters). */
const HEAD_MIN = 400;
const HEAD_MAX = 6000;

/**
 * The part of a spoken prompt that does not change: what two spoken turns in a row began with, cut at a line end, or ""
 * when they share too little. A processor needs seconds to read it, so it is read right after the model is loaded and
 * the engine keeps it (llama.cpp's prompt cache); the first sentence then waits only for its own words.
 */
function sharedHead(before, now) {
  const a = String(before || "");
  const b = String(now || "");
  const end = Math.min(a.length, b.length, HEAD_MAX);
  let i = 0;
  while (i < end && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  const line = i === a.length && i === b.length ? i : a.lastIndexOf("\n", i - 1);
  return line >= HEAD_MIN ? a.slice(0, line) : "";
}

/**
 * What to do about the model a turn should have used but did not, because it was cold: `swapped(tag)` counts one more
 * turn answered by a stand-in, `allowed(tag)` says whether another one may follow, `take()` returns (once) the tag to
 * warm now that the answer has ended, `loaded(tag)` forgets the count.
 */
function createSwapMemory({ max = MAX_SWAPS } = {}) {
  const runs = new Map();
  let due = null;
  return {
    allowed: (tag) => (runs.get(tag) || 0) < max,
    swapped(tag, role = "best") {
      runs.set(tag, (runs.get(tag) || 0) + 1);
      if (runs.size > 16) runs.delete(runs.keys().next().value);
      due = { tag, role };
    },
    take() {
      const next = due;
      due = null;
      return next;
    },
    loaded(tag) {
      runs.delete(tag);
      if (due?.tag === tag) due = null;
    },
  };
}

/**
 * Rolling median of the seconds a model took to load cold, kept per model (the last `keep` loads) in a store the caller
 * hands in (`read()` returns the plain object, `write(obj)` saves it; hardware-plan.json in main.cjs). No invented
 * numbers: a model with no recorded load has no median.
 */
function createColdLoadStats({ read = () => ({}), write = () => {}, keep = 9 } = {}) {
  const table = () => {
    try {
      const v = read();
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  };
  const medianOf = (xs) => {
    const a = xs.filter((x) => Number.isFinite(x) && x >= 0).sort((x, y) => x - y);
    if (!a.length) return null;
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
  };
  return {
    record(tag, ms) {
      const n = Number(ms);
      if (!tag || !Number.isFinite(n) || n < 0) return null;
      const all = table();
      const list = [...(Array.isArray(all[tag]) ? all[tag] : []), Math.round(n)].slice(-keep);
      try {
        write({ ...all, [tag]: list });
      } catch {
        /* a store that cannot be written only means the next start has no history */
      }
      return medianOf(list);
    },
    median(tag) {
      const list = table()[tag];
      return Array.isArray(list) ? medianOf(list) : null;
    },
  };
}

module.exports = {
  createPrewarm,
  createSwapMemory,
  MAX_SWAPS,
  sharedHead,
  chooseProgressive,
  createColdLoadStats,
  bootWarmDecision,
  policyFor,
  TRIGGERS,
  TRIGGER_DEFAULTS,
};
