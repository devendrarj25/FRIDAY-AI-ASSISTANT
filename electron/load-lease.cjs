/**
 * Load leases: the one step every heavy model load takes before it starts (electron/resource-governor.cjs).
 *
 * A caller describes what the load needs (video memory and RAM, best option first, smaller ones after) and how
 * important the turn is (voice, chat, background, prefetch). The governor answers granted (possibly with a smaller
 * option and its hint), queued or refused. This module turns that answer into something a turn can act on without
 * ever hanging: a queued request waits a short, bounded time and then counts as refused, and a refusal carries one
 * plain line for the owner. With no governor, no sizes, or any failure here, the answer is "none" and the caller
 * loads exactly as it did before (nothing in this file can stop a load by throwing).
 *
 * Pure apart from the governor handed in, so every path is tested without Electron.
 */
"use strict";

/** How long a request may wait in the governor's queue before it counts as refused (ms), by priority. */
const QUEUE_WAIT_MS = { voice: 300, chat: 3000, background: 0, prefetch: 0 };
/** How long a load may wait for the model-load slot before it is given up (ms), by priority. */
const SLOT_WAIT_MS = { voice: 300, chat: 5000, background: 0, prefetch: 0 };
/** Holders a voice load may pre-empt: a warm-up ahead of use, never an owner's own chat turn. */
const PREEMPTIBLE = new Set(["prefetch", "background"]);
/** How long a voice load waits for a pre-empted holder to give the slot back before it runs anyway (ms). */
const EVICT_WAIT_MS = 5000;
/** The words a waiting load shows for a holder that gave no label of its own. */
const HOLDER_LABELS = {
  voice: "the speech model",
  chat: "a chat model",
  background: "a background model load",
  prefetch: "a chat model warm-up",
};

/** The most a voice request waits for the governor to decide, queue included (the voice budget is 800 ms end to end). */
const VOICE_BOUND_MS = 300;
/** A lease for a model that stays resident is released when its holder is gone (`alive`), not by a heartbeat. */
const RESIDENT_TTL_MS = 24 * 60 * 60 * 1000;

const REASONS = {
  "memory-critical": "memory is critically low",
  "queue-full": "other loads are already waiting",
  "no-room": "there is no room for it right now",
  waited: "memory did not free up in time",
  "deferred-lag": "FRIDAY is busy",
  "deferred-pressure": "the PC is short of memory",
  "deferred-power": "the PC is saving power",
  "deferred-halt": "everything is stopped",
  "exceeds-capacity": "it needs more memory than this PC has",
  cancelled: "everything is stopped",
  expired: "memory did not free up in time",
};

const mb = (gb) => {
  const n = Number(gb);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1024) : 0;
};

/** Options in GB (`vramGb`, `ramGb`, `hint`) as the governor wants them in MB; entries with no size are dropped. */
function toOptions(list) {
  return (Array.isArray(list) ? list : [])
    .map((o) => ({
      vramMb: mb(o?.vramGb),
      ramMb: mb(o?.ramGb),
      hint: o?.hint ?? null,
    }))
    .filter((o) => o.vramMb > 0 || o.ramMb > 0);
}

const NOT_IN_TIME = Symbol("not in time");

/**
 * Wait for the governor's answer at most `ms`. A grant that lands after that is handed back (nobody holds it), a
 * queued request is cancelled; the caller gets NOT_IN_TIME and loads as before.
 */
function boundedForVoice(asked, ms) {
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(NOT_IN_TIME), ms);
    timer.unref?.();
  });
  return Promise.race([Promise.resolve(asked), late]).then((answer) => {
    clearTimeout(timer);
    if (answer === NOT_IN_TIME) {
      Promise.resolve(asked).then(
        (after) => {
          try {
            if (after?.state === "granted") after.lease?.release?.();
            else if (after?.state === "queued") after.cancel?.();
          } catch {
            /* already gone */
          }
        },
        () => {},
      );
    }
    return answer;
  });
}

/**
 * Where a local chat model is planned to run, from the router's fit (`hardwareFit`): all on the GPU, all on the CPU,
 * or a hybrid with the share that fits video memory. A model bigger than free video memory is never booked as all GPU.
 * Returns the governor spec placement and the one option in GB (video memory and RAM) for the legacy placement.
 */
function placementOf(fit) {
  const need = Number(fit?.needGb);
  const onGpu = fit?.offload === "gpu" || fit?.offload === "gpu-if-supported";
  const vram = Math.max(0, Number(fit?.useVramGb) || 0);
  // A table that always sits in RAM (Gemma 4 E2B, E4B) is never asked of the card.
  const table = Math.min(need, Math.max(0, Number(fit?.ramTableGb) || 0));
  const onCard = need - table;
  if (!onGpu) return { placement: { kind: "cpu" }, option: { ramGb: need, hint: null } };
  if (fit.fit === "split" && vram > 0 && vram < onCard) {
    return {
      placement: { kind: "hybrid", gpuShare: vram / onCard },
      option: { vramGb: vram, ramGb: need - vram, hint: null },
    };
  }
  return {
    placement: { kind: "gpu" },
    option: { vramGb: onCard, ...(table > 0 ? { ramGb: table } : {}), hint: null },
  };
}

/** One plain line for a refusal: what could not load and why, with no jargon. */
function refusalLine(label, reason) {
  const why =
    REASONS[reason] || REASONS[String(reason).replace(/^deferred-.*/, "deferred-pressure")];
  return `${label || "The model"} was not loaded: ${why || "the PC has no room for it right now"}.`;
}

const none = () => ({
  state: "none",
  lease: null,
  hint: null,
  shrunk: false,
  reason: null,
  line: null,
});

function createLoadLeases({
  governor = null,
  log = () => {},
  notify = () => {},
  voiceBoundMs = VOICE_BOUND_MS,
  evictWaitMs = EVICT_WAIT_MS,
} = {}) {
  const enabled = Boolean(governor && typeof governor.acquire === "function");

  const say = (line) => {
    try {
      notify(line);
    } catch {
      /* the line is a courtesy */
    }
  };

  /**
   * Ask for memory. Resolves one of:
   *   none     no governor, nothing sized, or the governor failed: load as before
   *   granted  `lease` (call lease.release() when the model is gone), `hint` and `shrunk` when a smaller option fit
   *   refused  `reason` and `line` (already sent to the owner): do not load this model now
   */
  async function acquire(spec = {}) {
    if (!enabled) return none();
    // `fixed`: the caller's first option is the plan. No smaller or CPU alternative is offered, so a local chat model
    // keeps its planned size and placement; the governor's answer is granted, queued or refused, never shrunk.
    const allOptions = toOptions(spec.options);
    const options = spec.fixed === true ? allOptions.slice(0, 1) : allOptions;
    if (!options.length) return none();
    const priority = Object.hasOwn(QUEUE_WAIT_MS, spec.priority) ? spec.priority : "background";
    const waitMs = Number.isFinite(spec.waitMs)
      ? Math.max(0, spec.waitMs)
      : QUEUE_WAIT_MS[priority];
    const label = String(spec.label || spec.owner || "The model");
    const started = Date.now();
    let answer;
    try {
      const asked = governor.acquire({
        owner: String(spec.owner || label),
        kind: String(spec.kind || "model"),
        priority,
        options,
        queue: waitMs > 0,
        ...(spec.fixed === true ? { fixed: true } : {}),
        ...(spec.spec && typeof spec.spec === "object" ? { spec: spec.spec } : {}),
        // Bookkeeping only: the lease is placed as before (free memory, smaller options) and carries this spec so the
        // governor's plan sees what is held (a speech worker whose size is chosen by the placement).
        ...(spec.bookSpec && typeof spec.bookSpec === "object" ? { bookSpec: spec.bookSpec } : {}),
        ...(spec.resident === true ? { resident: true } : {}),
        ttlMs: Number(spec.ttlMs) > 0 ? Number(spec.ttlMs) : RESIDENT_TTL_MS,
        ...(typeof spec.alive === "function" ? { alive: spec.alive } : {}),
        ...(typeof spec.onPause === "function" ? { onPause: spec.onPause } : {}),
        ...(typeof spec.onResume === "function" ? { onResume: spec.onResume } : {}),
        ...(typeof spec.onCancel === "function" ? { onCancel: spec.onCancel } : {}),
        ...(spec.preempt === "cancel" ? { preempt: "cancel" } : {}),
        ...(spec.signal ? { signal: spec.signal } : {}),
      });
      answer = priority === "voice" ? await boundedForVoice(asked, voiceBoundMs) : await asked;
    } catch (error) {
      log(
        `load lease: the governor failed (${String(error?.message || error)}); loading as before`,
      );
      return none();
    }
    // Voice never waits long, and "none" from the governor (it was busy) means load as before.
    if (answer === NOT_IN_TIME || answer?.state === "none") return none();
    if (answer?.state === "queued" && answer.wait) {
      const left =
        priority === "voice"
          ? Math.max(0, Math.min(waitMs, voiceBoundMs - (Date.now() - started)))
          : waitMs;
      let timer = null;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), left);
        timer.unref?.();
      });
      const first = await Promise.race([answer.wait, timeout]);
      clearTimeout(timer);
      if (first === "timeout") {
        try {
          answer.cancel?.();
        } catch {
          /* already settled */
        }
        // A grant may have landed in the same instant the wait ran out: honour it rather than waste it.
        answer = await answer.wait;
        if (answer?.state !== "granted") answer = { state: "refused", reason: "waited" };
      } else {
        answer = first;
      }
    }
    if (answer?.state === "granted" && answer.lease) {
      const lease = answer.lease;
      if (lease.shrunk) log(`load lease: ${label} fits only as "${lease.hint ?? "smaller"}"`);
      return {
        state: "granted",
        lease,
        hint: lease.hint ?? null,
        shrunk: Boolean(lease.shrunk),
        reason: null,
        line: null,
      };
    }
    const reason = String(answer?.reason || answer?.state || "no-room");
    const line = refusalLine(label, reason);
    log(`load lease: ${label} refused (${reason})`);
    say(line);
    return { state: "refused", lease: null, hint: null, shrunk: false, reason, line };
  }

  /** The loads running inside the slot through runLoad: priority, label, the cancel hook and when it ends. */
  const holders = new Set();

  /** The label of the first running holder (what a waiting load says it waits for), or "". */
  function holderLabel() {
    for (const holder of holders) return holder.label;
    return "";
  }

  /**
   * A voice load pre-empts a warm-up that holds the slot (a prefetch or background load): its cancel hook runs (for
   * Ollama the caller aborts the warm and unloads it), its signal aborts, and the voice load waits at most
   * EVICT_WAIT_MS for it to give the slot back. An owner's chat turn is never pre-empted.
   */
  async function evictForVoice(onQueued) {
    const victims = [...holders].filter((holder) => PREEMPTIBLE.has(holder.priority));
    if (!victims.length) return;
    try {
      onQueued?.({ holder: victims[0].label, preempting: true });
    } catch {
      /* a view */
    }
    for (const victim of victims) {
      log(`load lease: the speech load pre-empts ${victim.label}`);
      try {
        victim.controller.abort();
      } catch {
        /* already ended */
      }
      try {
        await Promise.resolve(victim.cancel?.());
      } catch {
        /* the eviction is best effort: the wait below is bounded */
      }
    }
    let timer = null;
    await Promise.race([
      Promise.allSettled(victims.map((victim) => victim.done)),
      new Promise((resolve) => {
        timer = setTimeout(resolve, evictWaitMs);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
  }

  /**
   * Run the load itself inside the governor's model-load cap (one at a time, voice first). Resolves
   * `{ ran: true, value }`, or `{ ran: false, reason }` when it waited too long or the queue was full, so the caller
   * can degrade (skip the model, or load anyway when it must never block). A load that has started is never
   * abandoned and its own errors pass through. `onQueued({ holder })` says what a load waits behind; `cancel` and
   * `label` describe this load as a holder (a voice load pre-empts a prefetch or background holder through `cancel`).
   */
  async function runLoad(
    priority,
    fn,
    { waitMs, deadlineMs, onTimeout, onQueued, cancel, label } = {},
  ) {
    if (!enabled || typeof governor.run !== "function") return { ran: true, value: await fn() };
    const rank = Object.hasOwn(SLOT_WAIT_MS, priority) ? priority : "background";
    // Voice never queues behind a warm-up: it pre-empts it first, then takes the slot (or runs beside a chat turn).
    if (rank === "voice" && [...holders].some((holder) => PREEMPTIBLE.has(holder.priority))) {
      await evictForVoice(onQueued);
    }
    const limit = Number.isFinite(waitMs) ? Math.max(0, waitMs) : SLOT_WAIT_MS[rank];
    const controller = new AbortController();
    let started = false;
    const timer = setTimeout(() => {
      if (!started) controller.abort();
    }, limit);
    timer.unref?.();
    // Says what the load waits behind once it did not start at once (a load that starts at once says nothing).
    const queuedTimer =
      typeof onQueued === "function"
        ? setTimeout(() => {
            if (started) return;
            try {
              onQueued({ holder: holderLabel() || "another model load" });
            } catch {
              /* a view */
            }
          }, 50)
        : null;
    queuedTimer?.unref?.();
    try {
      const value = await governor.run(
        "modelLoad",
        async (ctx) => {
          started = true;
          clearTimeout(timer);
          if (queuedTimer) clearTimeout(queuedTimer);
          const holder = {
            priority: rank,
            label: String(label || HOLDER_LABELS[rank] || "a model load").slice(0, 80),
            cancel: typeof cancel === "function" ? cancel : null,
            controller: new AbortController(),
            done: null,
          };
          // The governor's own signal (a deadline, Stop everything) ends the holder's too.
          ctx?.signal?.addEventListener?.("abort", () => holder.controller.abort(), {
            once: true,
          });
          const work = Promise.resolve().then(() => fn({ signal: holder.controller.signal }));
          holder.done = work.then(
            () => undefined,
            () => undefined,
          );
          holders.add(holder);
          try {
            return await work;
          } finally {
            holders.delete(holder);
          }
        },
        {
          priority: rank,
          signal: controller.signal,
          ...(Number.isFinite(deadlineMs) ? { deadlineMs } : {}),
          ...(typeof onTimeout === "function" ? { onTimeout } : {}),
        },
      );
      return { ran: true, value };
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : null;
      if (code === "DEADLINE") {
        log("load lease: a model load ran over its deadline and was stopped");
        return { ran: false, reason: "deadline" };
      }
      if (started) throw error;
      if (code === "CANCELLED" || code === "QUEUE_FULL") {
        log(`load lease: a model load was not started (${code})`);
        return { ran: false, reason: code === "QUEUE_FULL" ? "queue-full" : "waited" };
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (queuedTimer) clearTimeout(queuedTimer);
    }
  }

  /** What holds the model-load slot now (labels and priorities), for the status of a load that waits. */
  const slotHolders = () =>
    [...holders].map((holder) => ({ priority: holder.priority, label: holder.label }));

  return { enabled, acquire, runLoad, placementOf, slotHolders };
}

module.exports = {
  createLoadLeases,
  toOptions,
  refusalLine,
  placementOf,
  QUEUE_WAIT_MS,
  SLOT_WAIT_MS,
  VOICE_BOUND_MS,
  RESIDENT_TTL_MS,
  EVICT_WAIT_MS,
  PREEMPTIBLE,
};
