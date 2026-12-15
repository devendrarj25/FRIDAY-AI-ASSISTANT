/**
 * One stall record for the Doctor. Recovery of a dead kernel stays on the
 * lifecycle owner. A frozen window is reloaded by that same owner.
 * This module does not spawn or kill a process.
 */
const MAX = 20;
const FREEZE_GRACE_MS = 8000;
const LOOP_INTERVAL_MS = 500;
const LOOP_STALL_MS = 2000;
const HEARTBEAT_MISS_MS = 15_000;
const notes = [];
const KINDS = new Set(["window", "kernel", "event-loop", "heartbeat"]);

function note(entry = {}) {
  const kind = KINDS.has(entry.kind) ? entry.kind : entry.kind === "window" ? "window" : "kernel";
  const row = {
    at: Date.now(),
    kind,
    detail: String(entry.detail || "").slice(0, 180),
  };
  notes.unshift(row);
  if (notes.length > MAX) notes.length = MAX;
  return row;
}

function snapshot() {
  return notes.slice();
}

function planRecovery(row) {
  if (!row) return { recover: false, owner: "lifecycle", action: "none" };
  if (row.kind === "kernel") {
    return { recover: true, owner: "lifecycle", action: "restart-kernel" };
  }
  return { recover: false, owner: "lifecycle", action: "report" };
}

/** The reloads the freeze guard may make while FRIDAY is still starting (after the interface mounted, before it is ready). */
const BOOT_RELOADS = 1;

/**
 * Renderer freeze. Long IPC work waits. Otherwise the lifecycle owner
 * reloads the page after a grace period. No process is killed.
 *
 * While FRIDAY starts (`ready === false`) the guard is gentler, because a page that is still loading its code and
 * building its first screen is busy, not frozen: nothing is reloaded before the interface reports it is mounted
 * (`mounted === false`; a load that stalls or fails is the interface recovery's job), and after that one reload at
 * most (`bootReloads` counts the ones made), which is told to the owner without a dialog (`modal: false`). A caller
 * that passes neither field, and every call after "FRIDAY ready", gets the behaviour of a running FRIDAY.
 */
function planFreezeRecovery(input = {}) {
  if (input.responsive === true) {
    return {
      recover: false,
      owner: "lifecycle",
      action: "none",
      killsProcesses: false,
      reason: "responsive",
    };
  }
  const booting = input.ready === false;
  if (booting && input.mounted === false) {
    return {
      recover: false,
      owner: "lifecycle",
      action: "unarmed",
      killsProcesses: false,
      reason: "the interface has not reported it is mounted yet",
    };
  }
  if (input.longWork) {
    return {
      recover: false,
      owner: "lifecycle",
      action: "wait",
      killsProcesses: false,
      reason: "long work in flight",
    };
  }
  const elapsed = Number(input.elapsedMs) || 0;
  if (elapsed < FREEZE_GRACE_MS) {
    return {
      recover: false,
      owner: "lifecycle",
      action: "grace",
      killsProcesses: false,
      reason: "grace period",
    };
  }
  if (booting && (Number(input.bootReloads) || 0) >= BOOT_RELOADS) {
    return {
      recover: false,
      owner: "lifecycle",
      action: "limit",
      killsProcesses: false,
      reason: "the one reload allowed while starting was already made",
    };
  }
  return {
    recover: true,
    owner: "lifecycle",
    action: "reload-renderer",
    killsProcesses: false,
    reason: "reload the renderer",
    modal: !booting,
  };
}

/** Reloads made while FRIDAY was starting; the guard allows BOOT_RELOADS of them (reset by `stop`). */
let bootReloads = 0;

/** The plan for one look at a frozen window, with the start-up facts the host reports (`mounted`, `ready`). */
function freezePlan(hooks, input) {
  const booting = typeof hooks.ready === "function" && !hooks.ready();
  const plan = planFreezeRecovery({
    ...input,
    longWork: typeof hooks.longWork === "function" ? Boolean(hooks.longWork()) : false,
    ...(booting
      ? {
          ready: false,
          mounted: typeof hooks.mounted === "function" ? Boolean(hooks.mounted()) : true,
          bootReloads,
        }
      : {}),
  });
  if (plan.recover && plan.modal === false) bootReloads += 1;
  return plan;
}

function createLoopMonitor(options = {}) {
  const intervalMs = Number(options.intervalMs) > 0 ? Number(options.intervalMs) : LOOP_INTERVAL_MS;
  const stallMs = Number(options.stallMs) > 0 ? Number(options.stallMs) : LOOP_STALL_MS;
  const now = options.now || Date.now;
  const setTimer = options.setInterval || setInterval;
  const clearTimer = options.clearInterval || clearInterval;
  let last = now();
  let lag = 0;
  const timer = setTimer(() => {
    const t = now();
    lag = Math.max(0, t - last - intervalMs);
    last = t;
    if (lag >= stallMs && typeof options.onLag === "function") options.onLag(lag);
  }, intervalMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  return {
    lag: () => lag,
    stop: () => clearTimer(timer),
  };
}

function createHeartbeat(options = {}) {
  const now = options.now || Date.now;
  const missMs = Number(options.missMs) > 0 ? Number(options.missMs) : HEARTBEAT_MISS_MS;
  let last = now();
  return {
    beat(at) {
      last = Number.isFinite(at) ? at : now();
    },
    age(at) {
      return (Number.isFinite(at) ? at : now()) - last;
    },
    stalled(at) {
      return this.age(at) > missMs;
    },
  };
}

function watchWindow(win, hooks = {}) {
  const now = hooks.now || Date.now;
  const setTimer = hooks.setTimeout || setTimeout;
  const clearTimer = hooks.clearTimeout || clearTimeout;
  let since = 0;
  let timer = null;
  let responsive = true;
  const tick = () => {
    timer = null;
    const plan = freezePlan(hooks, { responsive, elapsedMs: now() - since });
    // Not recovering yet (grace, long work, not mounted, the start-up reload used): look again, so a window that is
    // still stuck is recovered the moment the plan allows it.
    if (!responsive && !plan.recover) {
      timer = setTimer(tick, FREEZE_GRACE_MS);
      return;
    }
    if (plan.recover && typeof hooks.recover === "function") hooks.recover(plan);
  };
  const onUnresponsive = () => {
    responsive = false;
    since = now();
    note({ kind: "window", detail: "renderer unresponsive" });
    if (timer) clearTimer(timer);
    timer = setTimer(tick, FREEZE_GRACE_MS);
  };
  const onResponsive = () => {
    responsive = true;
    if (timer) clearTimer(timer);
    timer = null;
    note({ kind: "window", detail: "renderer responsive" });
  };
  if (win && typeof win.on === "function") {
    win.on("unresponsive", onUnresponsive);
    win.on("responsive", onResponsive);
  }
  return {
    onUnresponsive,
    onResponsive,
    stop() {
      if (timer) clearTimer(timer);
      if (win && typeof win.removeListener === "function") {
        win.removeListener("unresponsive", onUnresponsive);
        win.removeListener("responsive", onResponsive);
      }
    },
  };
}

let loop = null;
let heart = null;
let heartTimer = null;
let freezeSince = 0;

function start(hooks = {}) {
  if (loop) return;
  const now = hooks.now || Date.now;
  heart = createHeartbeat({ now, missMs: HEARTBEAT_MISS_MS });
  heart.beat(now());
  loop = createLoopMonitor({
    now,
    onLag(lag) {
      note({ kind: "event-loop", detail: `event loop lag ${lag}ms` });
    },
  });
  const setTimer = hooks.setInterval || setInterval;
  heartTimer = setTimer(() => {
    if (!heart || !heart.stalled(now())) {
      freezeSince = 0;
      return;
    }
    if (!freezeSince) freezeSince = now();
    const plan = freezePlan(hooks, { responsive: false, elapsedMs: now() - freezeSince });
    note({
      kind: "heartbeat",
      detail:
        plan.action === "unarmed"
          ? "renderer heartbeat missed while the interface is still starting"
          : "renderer heartbeat missed",
    });
    if (plan.recover && typeof hooks.recover === "function") {
      hooks.recover(plan);
      if (heart) heart.beat(now());
      freezeSince = 0;
    } else if (plan.action === "wait") freezeSince = now();
    else if (plan.action === "unarmed") {
      // A page that is still starting is not counted as frozen: the count of missed beats begins when it is mounted.
      if (heart) heart.beat(now());
      freezeSince = 0;
    }
  }, 5000);
  if (heartTimer && typeof heartTimer.unref === "function") heartTimer.unref();
}

function beat(at) {
  if (heart) heart.beat(at);
  else note({ kind: "heartbeat", detail: "renderer heartbeat" });
}

function stop() {
  if (loop) loop.stop();
  loop = null;
  if (heartTimer) clearInterval(heartTimer);
  heartTimer = null;
  heart = null;
  freezeSince = 0;
  bootReloads = 0;
}

/** A stall older than this has recovered; it is history, not a standing warning. */
const RECENT_STALL_MS = 10 * 60_000;

function ago(ms) {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? "just now" : `${minutes} min ago`;
}

function doctorCheck(nowMs = Date.now()) {
  const latest = notes[0];
  if (latest && nowMs - latest.at > RECENT_STALL_MS) {
    return {
      id: "watchdog:stall",
      label: "Window and kernel watchdog",
      group: "FRIDAY",
      status: "Ready",
      detail: `No stall in the last 10 minutes. Last: ${latest.kind}: ${latest.detail}, ${ago(nowMs - latest.at)}, recovered.`,
      fixable: false,
    };
  }
  if (!latest) {
    return {
      id: "watchdog:stall",
      label: "Window and kernel watchdog",
      group: "FRIDAY",
      status: "Ready",
      detail: "No stall recorded.",
      fixable: false,
    };
  }
  const plan = planRecovery(latest);
  return {
    id: "watchdog:stall",
    label: "Window and kernel watchdog",
    group: "FRIDAY",
    status: "Warning",
    detail: `${latest.kind}: ${latest.detail}, ${ago(nowMs - latest.at)}. Recovery owner: ${plan.owner} (${plan.action}).`,
    fixable: false,
  };
}

module.exports = {
  BOOT_RELOADS,
  FREEZE_GRACE_MS,
  LOOP_STALL_MS,
  HEARTBEAT_MISS_MS,
  note,
  snapshot,
  planRecovery,
  planFreezeRecovery,
  createLoopMonitor,
  createHeartbeat,
  watchWindow,
  start,
  beat,
  stop,
  doctorCheck,
};
