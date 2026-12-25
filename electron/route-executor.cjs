"use strict";

/**
 * The route executor: runs a turn's `executionPlan` (model-router.cjs) for chat and for voice.
 *
 * The router decides WHICH models may answer (mode, privacy firewall, billing firewall, ranking); the plan decides
 * HOW they are run; this file only runs it. It is a function with injected dependencies, so it owns no socket, no
 * timer of its own beyond the ones a shape needs, and no lease: each leg is run by the caller's `runLeg` (the
 * desktop's streamOnce: billing and privacy gate, load lease, stall watchdog), and every leg has its own request id
 * so a loser can be closed alone and its lease released.
 *
 * Shapes (see ROUTE_SHAPES): single, fallback, cascade-up, cascade-down, hedge, race, ensemble.
 *
 * Hard rules, enforced here again at launch time (the plan already enforces them):
 *  - a leg that is cloud is never started for a private or SENSITIVE turn, an offline PC, or local-only mode;
 *  - a speculative leg (hedge, race, ensemble, an escalation) that is paid or of unknown cost is refused when paid
 *    access is off or the budget is spent; a hedge leg never starts a cold local load;
 *  - a leg the load manager refused (`resourceRefused`) is skipped without marking the model unhealthy, and is tried
 *    once more after the lane frees;
 *  - the kill switch (`signal` aborts, or `halted()` is true) cancels every live leg and starts nothing.
 *
 * Leg contract. `runLeg({ leg, model, legId, role, sink, signal, collect, coldLoad })` resolves with
 * `{ ok, received, text, latencyMs, usage?, cancelled?, resourceRefused?, blocked?, timedOut?, firstDeltaMiss?,
 *    error?, code? }` and, while it streams, calls `sink.delta(text, { modelId })` for every piece of answer text,
 * `sink.tool(name)` for a tool notice and `sink.proposal(value)` for a change the model asks the owner for. The
 * executor decides when those pieces reach the owner: a leg that wins has its buffered pieces flushed in order and then
 * streams live; a loser's pieces are dropped, so tokens are counted only as received. A runner that returns only `text`
 * still works (it is delivered once, at the end).
 */

const TOOL_NOTICE = "\u001etool:";
const DEFAULT_SETTLE_MS = 2000;

/** Request id of the nth leg a turn starts. The first leg keeps the turn's own id, so Stop reaches it directly. */
function legIdFor(requestId, index) {
  return index === 0 ? requestId : `${requestId}-h${index}`;
}

const isWords = (text) =>
  typeof text === "string" && text.trim().length > 0 && !text.startsWith(TOOL_NOTICE);

function lazyRouter() {
  return require("./model-router.cjs");
}

function categoryOf(result) {
  try {
    return lazyRouter().classifyError(result?.error).category || "unknown";
  } catch {
    return "unknown";
  }
}

function tokensPerSecond(state, result) {
  const completion =
    Number(result?.usage?.completionTokens) || Math.ceil((state.text || "").length / 4);
  const streamMs = Math.max(1, (Number(result?.latencyMs) || 0) - (state.ttft || 0));
  if (!completion || streamMs < 50) return null;
  return (completion / streamMs) * 1000;
}

async function executeRoute(options = {}) {
  const { plan, requestId, runLeg } = options;
  if (!plan || typeof runLeg !== "function" || !requestId) {
    throw new TypeError("executeRoute needs a plan, a requestId and a runLeg function");
  }
  const surface = plan.surface === "voice" ? "voice" : "chat";
  const clock = {
    now: Date.now,
    setTimer: setTimeout,
    clearTimer: clearTimeout,
    ...(options.clock || {}),
  };
  const emit = typeof options.emit === "function" ? options.emit : () => undefined;
  const health = options.health || null;
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const allowReplace =
    options.allowReplace !== undefined ? options.allowReplace : surface !== "voice";
  const accepts =
    typeof options.accepts === "function"
      ? options.accepts
      : (text) => lazyRouter().cascadeAccepts(text);
  const shape = plan.shape;
  const legs = Array.isArray(plan.legs) ? plan.legs : [];

  const rows = legs.map((leg) => ({
    modelId: leg.id,
    label: leg.label,
    role: leg.role || "answer",
    outcome: "not-started",
    ttftMs: null,
    ms: null,
  }));
  const rowOf = (leg) => rows[legs.indexOf(leg)];
  const states = [];
  const started = new Set();
  const refusedLegs = [];
  const failures = [];
  const timers = new Set();
  let launched = 0;
  let winner = null;
  let stopped = null;
  let lastResult = null;
  let lastError = null;
  let retriedRefused = false;
  let hedgeHandle = null;
  let wake = null;
  const settledQueue = [];

  const poke = () => {
    const fn = wake;
    wake = null;
    if (fn) fn();
  };
  const waitEvent = () =>
    new Promise((resolve) => {
      wake = resolve;
    });
  const timer = (fn, ms) => {
    const handle = clock.setTimer(() => {
      timers.delete(handle);
      fn();
    }, ms);
    if (handle && typeof handle.unref === "function") handle.unref();
    timers.add(handle);
    return handle;
  };
  const untimer = (handle) => {
    if (!handle) return;
    clock.clearTimer(handle);
    timers.delete(handle);
  };

  const isHalted = () =>
    stopped !== null || options.halted?.() === true || options.signal?.aborted === true;

  function cancelState(st, status, outcome) {
    if (st.done || (st.status !== "running" && st.status !== "won")) return;
    st.status = status;
    if (st.row) st.row.outcome = outcome;
    try {
      st.ctl.abort();
    } catch {
      /* already aborted */
    }
    try {
      options.cancelLeg?.(st.legId);
    } catch {
      /* the socket may already be closed */
    }
  }

  function cancelAll(why) {
    for (const st of states) cancelState(st, "cancelled", why);
    for (const handle of [...timers]) untimer(handle);
  }

  if (options.signal && typeof options.signal.addEventListener === "function") {
    options.signal.addEventListener("abort", () => {
      stopped = stopped || { halted: true };
      cancelAll("cancelled");
      poke();
    });
  }

  /** Why this leg may not start now; null means it may. `speculative` legs run beside, or after, an answer. */
  function guard(leg, { speculative }) {
    if (plan.cloudAllowed === false && leg.cloud) {
      return { outcome: "refused-privacy", why: "a private or offline turn has no cloud leg" };
    }
    if (speculative && leg.cloud && (leg.cost === "paid" || leg.cost === "unknown")) {
      const open = options.paidAllowed ? options.paidAllowed(leg) === true : plan.paidOpen === true;
      if (!open) return { outcome: "refused-paid", why: "paid access is off for an extra leg" };
    }
    if (speculative && leg.cloud && leg.cost === "paid" && options.budgetAllows?.(leg) === false) {
      return { outcome: "refused-paid", why: "the budget is spent" };
    }
    if (leg.start === "hedge") {
      const cold = options.isResident ? !options.isResident(leg.model) && leg.local : leg.cold;
      if (cold) return { outcome: "skipped-cold", why: "a hedge never starts a cold model load" };
    }
    return null;
  }

  function launch(leg, { speculative = false, escalation = false, collect = false, role } = {}) {
    started.add(leg);
    const row = rowOf(leg);
    const st = {
      leg,
      row,
      legId: legIdFor(requestId, launched),
      startedAt: clock.now(),
      buffer: [],
      text: "",
      ttft: null,
      status: "running",
      claimed: false,
      escalation,
      collect,
      replaceFirst: escalation,
      timedOut: false,
      done: false,
      result: null,
      ctl: new AbortController(),
      attempts: 0,
    };
    launched += 1;
    states.push(st);
    row.outcome = "running";
    row.role = role || row.role;
    const sink = {
      delta(text, meta = {}) {
        if (st.status !== "running" && st.status !== "won") return;
        const chunk = typeof text === "string" ? text : String(text ?? "");
        const words = isWords(chunk);
        if (words) {
          if (st.ttft === null) {
            st.ttft = clock.now() - st.startedAt;
            row.ttftMs = st.ttft;
          }
          st.text += chunk;
        }
        if (st.claimed) {
          emit({ type: "delta", modelId: meta.modelId || leg.id, text: chunk });
          return;
        }
        st.buffer.push({ kind: "delta", text: chunk, modelId: meta.modelId || leg.id });
        if (words && !st.collect) claim(st);
      },
      tool(name) {
        if (st.status !== "running" && st.status !== "won") return;
        if (st.claimed) emit({ type: "tool", modelId: leg.id, name });
        else st.buffer.push({ kind: "tool", name, modelId: leg.id });
      },
      proposal(value) {
        if (st.status !== "running" && st.status !== "won") return;
        if (st.claimed) emit({ type: "proposal", modelId: leg.id, proposal: value });
        else st.buffer.push({ kind: "proposal", proposal: value, modelId: leg.id });
      },
    };
    st.sink = sink;
    st.promise = (async () => {
      let result;
      try {
        result = await runLeg({
          leg,
          model: leg.model,
          legId: st.legId,
          role: role || leg.role || "answer",
          sink,
          signal: st.ctl.signal,
          collect,
          coldLoad: leg.cold === true,
        });
      } catch (error) {
        result = { ok: false, received: Boolean(st.text), error: String(error?.message || error) };
      }
      st.result = result || { ok: false, received: false, error: "no result" };
      st.done = true;
      st.ms = clock.now() - st.startedAt;
      row.ms = st.ms;
      // A runner that returned its text without streaming it still delivers it, once, here.
      if (
        st.result.ok &&
        !st.text &&
        isWords(st.result.text) &&
        (st.status === "running" || st.status === "won")
      ) {
        sink.delta(String(st.result.text), { modelId: leg.id });
      }
      settledQueue.push(st);
      poke();
      return st;
    })();
    if (shape === "hedge" && states.length === 1) armHedge();
    armCascadeTimeout(st);
    return st;
  }

  /** The first valid words win: flush what the leg held, stop every other live leg, stream the winner live. */
  function claim(st) {
    if (st.claimed || st.status !== "running") return;
    if (winner && !st.escalation) return;
    winner = st;
    st.claimed = true;
    st.status = "won";
    st.row.outcome = "won";
    let first = st.replaceFirst && allowReplace;
    for (const item of st.buffer) {
      if (item.kind === "tool") {
        emit({ type: "tool", modelId: item.modelId, name: item.name });
      } else if (item.kind === "proposal") {
        emit({ type: "proposal", modelId: item.modelId, proposal: item.proposal });
      } else {
        emit({
          type: "delta",
          modelId: item.modelId,
          text: item.text,
          ...(first ? { replace: true } : {}),
        });
        first = false;
      }
    }
    st.buffer = [];
    untimer(hedgeHandle);
    hedgeHandle = null;
    for (const other of states) {
      if (other !== st) cancelState(other, "lost", "lost");
    }
    poke();
  }

  function takeNext() {
    return legs.find((leg) => !started.has(leg)) || null;
  }

  function mayStart(leg, ctx) {
    const blocked = guard(leg, ctx);
    if (!blocked) return true;
    started.add(leg);
    rowOf(leg).outcome = blocked.outcome;
    return false;
  }

  function startNext(ctx) {
    let leg = takeNext();
    while (leg) {
      if (isHalted()) return null;
      const skipCooling = health?.isCoolingDown?.(leg.id) === true && launched > 0;
      if (skipCooling) {
        started.add(leg);
        rowOf(leg).outcome = "skipped";
      } else if (mayStart(leg, ctx)) {
        return launch(leg, { ...ctx, role: leg.role });
      }
      leg = takeNext();
    }
    return null;
  }

  async function onSuccess(st) {
    const result = st.result;
    st.row.ttftMs = st.ttft;
    if (options.onSuccess) await options.onSuccess({ leg: st.leg, state: st, result });
    else health?.noteSuccess?.(st.leg.id, result.latencyMs ?? st.ms);
    if (st.ttft !== null)
      health?.noteTtft?.(st.leg.id, surface, st.ttft, tokensPerSecond(st, result));
  }

  async function onFailure(st) {
    const { leg, result } = st;
    lastResult = result;
    lastError = result.error || lastError;
    if (st.timedOut) {
      result.ok = false;
      result.timedOut = true;
      result.firstDeltaMiss = true;
      result.cancelled = false;
      result.error = `timeout: no first words within ${Math.round((plan.budget?.firstWordsMs || 0) / 1000)}s — the next model is tried`;
    }
    if (result.resourceRefused) {
      st.row.outcome = "skipped-refused";
      refusedLegs.push(leg);
      return { action: "next" };
    }
    if (result.blocked) {
      st.row.outcome = "refused-firewall";
      return { action: "next" };
    }
    st.row.outcome = result.timedOut ? "timeout" : "failed";
    const category = categoryOf(result);
    if (options.onFailure) {
      const decision = await options.onFailure({
        leg,
        state: st,
        result,
        shape,
        midStream: st.claimed && result.received === true,
        category,
      });
      return decision && decision.action ? decision : { action: "next" };
    }
    health?.noteFailure?.(leg.id, {
      message: result.error,
      modelId: leg.id,
      kind: leg.local ? "local" : "cloud",
    });
    failures.push({ modelId: leg.id, label: leg.label, display: leg.label, category });
    return { action: "next" };
  }

  /** Leg A has said nothing for the hedge delay: the backup leg starts (at most one extra live leg). */
  function armHedge() {
    if (!(plan.hedgeDelayMs > 0)) return;
    hedgeHandle = timer(() => {
      hedgeHandle = null;
      if (winner || isHalted() || states.filter((s) => s.status === "running").length !== 1) return;
      const leg = legs.find((l) => l.start === "hedge" && !started.has(l));
      if (!leg || !mayStart(leg, { speculative: true })) return;
      launch(leg, { speculative: true, role: "hedge" });
    }, plan.hedgeDelayMs);
  }

  /** A leg that went quiet in a cascade is let go so the next tier answers; the others wait their normal limit. */
  function armCascadeTimeout(st) {
    const ms = plan.budget?.firstWordsMs;
    if (!ms || (shape !== "cascade-up" && shape !== "cascade-down")) return;
    const handle = timer(() => {
      if (st.status !== "running" || st.ttft !== null || isHalted()) return;
      if (!takeNext()) return;
      st.timedOut = true;
      cancelState(st, "cancelled", "timeout");
    }, ms);
    st.promise.then(() => untimer(handle));
  }

  async function settleLosers() {
    const pending = states
      .filter((st) => st.status === "lost" || st.status === "cancelled")
      .map((st) => st.promise);
    if (!pending.length) return;
    let handle = null;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((resolve) => {
        handle = clock.setTimer(resolve, settleMs);
        if (handle && typeof handle.unref === "function") handle.unref();
      }),
    ]);
    clock.clearTimer(handle);
  }

  function summary(extra = {}) {
    return {
      shape: plan.shape,
      lane: plan.policyClass || null,
      legs: rows.map((row) => ({ ...row })),
      sensitive: plan.sensitive === true,
      offline: plan.offline === true,
      ...extra,
    };
  }

  async function finish(base) {
    cancelAll("cancelled");
    await settleLosers();
    const info = summary();
    const router = lazyRouter();
    return {
      shape: plan.shape,
      failures,
      legs: info.legs,
      route: router.publicRoute(info),
      reason: router.routeLine(info),
      ...base,
    };
  }

  /** Walks the legs: sequential shapes, the hedge, and a race's queue all run through here. */
  async function walk() {
    const together = legs.filter((leg) => leg.start === "together");
    if (shape === "race") {
      for (const leg of together) {
        if (isHalted()) break;
        if (mayStart(leg, { speculative: launched > 0 }))
          launch(leg, { speculative: launched > 0, role: "racer" });
      }
    }
    for (;;) {
      if (isHalted()) return { stopped: true };
      while (settledQueue.length) {
        const st = settledQueue.shift();
        const result = st.result;
        if (st.status === "lost") continue;
        if (result.cancelled && !st.timedOut && st.status !== "cancelled") {
          // The owner pressed Stop (the socket of a live leg closed without the executor closing it).
          stopped = { cancelled: true };
          cancelAll("cancelled");
          return { stopped: true };
        }
        if (st.status === "cancelled" && !st.timedOut) continue;
        if (result.ok) {
          // The first words arrive through the sink; a finished answer that never did is claimed at once.
          if (!st.claimed) claim(st);
          st.row.outcome = "won";
          st.status = "won";
          await onSuccess(st);
          if (shape === "cascade-up" && plan.weakEscalation && allowReplace && !accepts(st.text)) {
            const wasWinner = st;
            const next = startNext({ speculative: true, escalation: true });
            if (next) {
              wasWinner.row.outcome = "answered";
              continue;
            }
          }
          return { winner: st };
        }
        const decision = await onFailure(st);
        if (decision.action === "abort" || decision.action === "stop") {
          return {
            error: decision.error || st.result.error,
            code: decision.code || st.result.code,
            received: st.claimed,
          };
        }
        if (st.claimed) {
          // Words already reached the owner: the answer so far is replaced by the next model's.
          winner = null;
          if (decision.action === "next")
            emit({ type: "delta", modelId: st.leg.id, text: "", replace: true });
        }
        if (decision.action === "retry") {
          started.delete(st.leg);
          const waitMs = Number(decision.waitMs) || 0;
          if (waitMs > 0) await new Promise((resolve) => timer(resolve, waitMs));
          if (isHalted()) return { stopped: true };
          const again = launch(st.leg, { speculative: false, role: st.leg.role });
          again.attempts = st.attempts + 1;
          continue;
        }
      }
      const live = states.some((s) => !s.done && (s.status === "running" || s.status === "won"));
      if (winner && winner.done && !live) return { winner };
      if (!live) {
        // Leg A failed before the hedge delay: the backup starts now, there is nothing to wait for.
        untimer(hedgeHandle);
        hedgeHandle = null;
        if (startNext({ speculative: false })) continue;
        if (isHalted()) return { stopped: true };
        // Every leg has been tried. A leg the load manager refused gets one more try now that the lane may be free.
        if (!retriedRefused && refusedLegs.length) {
          retriedRefused = true;
          await options.waitForLane?.();
          for (const leg of refusedLegs.splice(0)) {
            started.delete(leg);
            rowOf(leg).outcome = "not-started";
          }
          if (takeNext()) continue;
        }
        return { exhausted: true };
      }
      await waitEvent();
    }
  }

  /** Ensemble: the legs run together, buffered; the first accepted answer streams, a judge may replace it. */
  async function ensemble() {
    const together = legs.filter((leg) => leg.start === "together");
    const run = [];
    for (const leg of together) {
      if (isHalted()) break;
      if (mayStart(leg, { speculative: run.length > 0 })) {
        const st = launch(leg, { speculative: run.length > 0, collect: true, role: "peer" });
        run.push(st);
        if (plan.budget?.perLegMs) {
          const handle = timer(() => {
            if (st.status === "running") {
              st.timedOut = true;
              cancelState(st, "cancelled", "timeout");
            }
          }, plan.budget.perLegMs);
          st.promise.then(() => untimer(handle));
        }
      }
    }
    let overall = null;
    if (plan.budget?.overallMs) {
      overall = timer(() => {
        for (const st of run) {
          if (st.status === "running") {
            st.timedOut = true;
            cancelState(st, "cancelled", "timeout");
          }
        }
      }, plan.budget.overallMs);
    }
    const answers = [];
    let pendingCount = run.length;
    while (pendingCount > 0) {
      if (isHalted()) {
        untimer(overall);
        return { stopped: true };
      }
      if (!settledQueue.length) {
        await waitEvent();
        continue;
      }
      const st = settledQueue.shift();
      pendingCount -= 1;
      const result = st.result;
      if (result.cancelled && !st.timedOut && st.status !== "cancelled") {
        stopped = { cancelled: true };
        cancelAll("cancelled");
        untimer(overall);
        return { stopped: true };
      }
      if (result.ok && st.text) {
        st.row.outcome = "answered";
        answers.push(st);
        if (!winner && accepts(st.text)) {
          winner = st;
          st.claimed = true;
          st.row.outcome = "won";
          for (const item of st.buffer) {
            if (item.kind === "delta")
              emit({ type: "delta", modelId: item.modelId, text: item.text });
          }
        }
        await onSuccess(st);
      } else {
        await onFailure(st);
      }
    }
    untimer(overall);
    if (!winner && answers.length) {
      winner = answers[0];
      winner.claimed = true;
      winner.row.outcome = "won";
      for (const item of winner.buffer) {
        if (item.kind === "delta") emit({ type: "delta", modelId: item.modelId, text: item.text });
      }
    }
    if (answers.length > 1 && typeof options.judge === "function") {
      let picked = null;
      try {
        picked = await options.judge({
          results: answers.map((st) => ({
            modelId: st.leg.id,
            label: st.leg.label,
            text: st.text,
          })),
        });
      } catch {
        picked = null;
      }
      const better = answers.find((st) => st.leg.id === picked);
      if (better && better !== winner) {
        winner.row.outcome = "answered";
        winner = better;
        better.row.outcome = "won";
        emit({ type: "delta", modelId: better.leg.id, text: better.text, replace: true });
      }
    }
    if (winner) {
      // Only the answer the owner keeps may ask him for a change.
      for (const item of winner.buffer)
        if (item.kind === "proposal")
          emit({ type: "proposal", modelId: item.modelId, proposal: item.proposal });
      for (const st of answers) st.buffer = [];
      return {
        winner,
        alternatives: answers
          .filter((st) => st !== winner)
          .map((st) => ({
            modelId: st.leg.id,
            label: st.leg.label,
            text: st.text,
            ttftMs: st.ttft,
          })),
      };
    }
    // Nobody answered: the legs that were queued behind the group run one after another.
    return walk();
  }

  if (!legs.length) {
    return finish({
      ok: false,
      error: plan.reason || "no model can answer this turn",
      received: false,
    });
  }
  let outcome;
  try {
    outcome = shape === "ensemble" ? await ensemble() : await walk();
  } finally {
    for (const handle of [...timers]) untimer(handle);
  }
  if (outcome.winner) {
    const st = outcome.winner;
    return finish({
      ok: true,
      received: true,
      modelId: st.leg.id,
      label: st.leg.label,
      model: st.leg.model,
      text: st.text,
      ttftMs: st.ttft,
      latencyMs: st.result?.latencyMs ?? st.ms,
      usage: st.result?.usage,
      ...(outcome.alternatives ? { alternatives: outcome.alternatives } : {}),
    });
  }
  if (stopped?.cancelled) return finish({ ok: false, cancelled: true, received: false });
  if (stopped || outcome.stopped)
    return finish({ ok: false, halted: true, cancelled: true, received: false });
  return finish({
    ok: false,
    received: outcome.received === true,
    error: outcome.error || lastError || "No model could answer.",
    ...(outcome.code ? { code: outcome.code } : {}),
    lastResult,
  });
}

module.exports = { executeRoute, legIdFor, TOOL_NOTICE };
