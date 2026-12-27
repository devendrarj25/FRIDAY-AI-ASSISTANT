/**
 * What the boot screen waits for, and in which words.
 *
 * The main process reports one `boot()` step for every real piece of start-up work (the kernel, the workspace scan,
 * plugins, runtimes, providers, acceleration, the startup flow). This module names those pieces once: the stages
 * the boot screen lists, how much each one weighs in the progress bar, which reported label belongs to which stage,
 * and why this launch is a launch (the first one, a restart the owner asked for, a start at sign-in, or a normal
 * start, which also covers the first open after the PC was shut down). It is pure so a test can read it.
 *
 * "FRIDAY ready" is reported by the startup flow (electron/startup.cjs) as soon as the essential services are up: the
 * storage, the workspace, the local AI service and its health check. The boot screen leaves when it arrives, not after a
 * fixed number of seconds. The stages marked `background` (the folder scan, capabilities, runtimes, providers,
 * acceleration, plugins, local engines, models, the speech and chat-model warm-ups) carry on after that without holding the screen: they are not part of the
 * bar's weight, their events carry `background: true` and the running `backgroundDone / backgroundTotal`, and the screen
 * shows them as one small line.
 */
"use strict";

/**
 * Every stage ends in one of four honest states: done (`ok`), `warn`, `missing`, or `skipped` (it was not needed or runs
 * on demand, with the reason as its detail). Nothing is "done" before the work it names has answered.
 * Stage ids, in the order they usually finish. `weight` shares the progress bar; `needsWorkspace` stages are
 *  skipped when the owner has not chosen a FRIDAY folder yet; `background` stages carry on after "FRIDAY ready". */
const STAGES = [
  // The program itself: from the first window to the moment its code has loaded (before any other work can start).
  { id: "program", label: "Loading the program", weight: 2, match: /^Loading program/ },
  { id: "install", label: "Detecting installation", weight: 1, match: /^Detecting installation/ },
  {
    id: "storage",
    label: "Checking storage and settings",
    weight: 1,
    match: /^(Checking storage|Checking folder|Loading configuration)/,
  },
  {
    id: "services",
    label: "Starting the local AI service",
    weight: 4,
    match: /^Starting services/,
  },
  {
    id: "workspace",
    label: "Opening your FRIDAY folder",
    weight: 2,
    match: /^(Detecting workspace|Reading workspace\.json)/,
  },
  {
    id: "scan",
    background: true,
    label: "Scanning folders",
    weight: 2,
    needsWorkspace: true,
    // Only the folder scan finishes this stage ("Rebuilding registry" is a detail line of it): it is done when the scan is.
    match: /^Scanning folders/,
  },
  {
    id: "capabilities",
    background: true,
    label: "Loading capabilities",
    weight: 3,
    needsWorkspace: true,
    match: /^(Loading workflows|Scanning capabilities)/,
  },
  {
    id: "runtimes",
    background: true,
    label: "Detecting runtimes",
    weight: 2,
    match: /^Detecting runtimes/,
  },
  {
    id: "providers",
    background: true,
    label: "Detecting AI providers",
    weight: 2,
    match: /^Detecting AI providers/,
  },
  {
    id: "acceleration",
    background: true,
    label: "Checking acceleration",
    weight: 2,
    match: /^Checking acceleration/,
  },
  {
    id: "plugins",
    background: true,
    label: "Activating plugins",
    weight: 4,
    needsWorkspace: true,
    match: /^Activating plugins/,
  },
  {
    id: "engines",
    background: true,
    label: "Starting local engines",
    weight: 3,
    match: /^Starting local services/,
  },
  { id: "state", label: "Restoring your state", weight: 2, match: /^Loading persistent state/ },
  { id: "verify", label: "Verifying the AI service", weight: 2, match: /^Verifying kernel/ },
  {
    id: "models",
    background: true,
    label: "Restoring models",
    weight: 2,
    match: /^Restoring models/,
  },
  // Warm-ups that start beside the kernel (electron/boot-warm.cjs): the speech ear, her voice and the fast chat model load
  // while the owner waits anyway, so the first spoken turn is not a cold start. They never hold the screen.
  {
    id: "voice",
    background: true,
    label: "Preparing speech recognition",
    weight: 2,
    match: /^Preparing speech/,
  },
  {
    id: "speaker",
    background: true,
    label: "Preparing FRIDAY Voice",
    weight: 2,
    match: /^Preparing FRIDAY Voice/,
  },
  {
    id: "warm-model",
    background: true,
    label: "Warming the chat model",
    weight: 2,
    match: /^Warming the chat model/,
  },
  { id: "ready", label: "Getting FRIDAY ready", weight: 3, match: /^FRIDAY ready/ },
];

/** The words every stage has while it works (shown as the line under the bar before it reports a detail). */
const RUNNING_TEXT = {
  program: "Loading the FRIDAY program",
  install: "Looking for the installation",
  storage: "Checking your storage and settings",
  services: "Starting the local AI service",
  workspace: "Opening your FRIDAY folder",
  scan: "Scanning your folders",
  capabilities: "Loading your capabilities",
  runtimes: "Detecting runtimes",
  providers: "Detecting AI providers",
  acceleration: "Checking acceleration",
  plugins: "Activating plugins",
  engines: "Starting local engines",
  state: "Restoring your state",
  verify: "Verifying the AI service",
  models: "Restoring models",
  voice: "Preparing speech recognition",
  speaker: "Preparing FRIDAY Voice",
  "warm-model": "Warming the chat model",
  ready: "Getting FRIDAY ready",
};

/** The stage a reported boot label belongs to, or null (a detail line such as "Loading agents"). */
function stageFor(label) {
  const text = String(label || "");
  const hit = STAGES.find((stage) => stage.match.test(text));
  return hit ? hit.id : null;
}

/** Why this launch is a launch. `firstRun` is "no window state saved yet"; `loginArg` is the sign-in marker. */
function bootModeFor({ argv = [], firstRun = false, loginArg = "--friday-login" } = {}) {
  const list = Array.isArray(argv) ? argv : [];
  if (firstRun) return "first-run";
  if (list.includes("--friday-restart=1")) return "restart";
  if (list.includes(loginArg)) return "sign-in";
  return "start";
}

const MODE_TEXT = {
  "first-run": {
    title: "Setting FRIDAY up for the first time",
    detail:
      "This first start prepares your folders, models and voice. Next starts are much faster.",
  },
  restart: { title: "Restarting FRIDAY", detail: "Bringing every part back up." },
  "sign-in": { title: "Starting FRIDAY with Windows", detail: "Getting ready in the background." },
  start: { title: "Starting FRIDAY", detail: "Loading everything she needs." },
};

/** The plan the boot screen shows: stages (without the matcher, which is a main-process detail) and the words. */
function planFor(mode, { startedAt = 0 } = {}) {
  const text = MODE_TEXT[mode] || MODE_TEXT.start;
  return {
    mode: MODE_TEXT[mode] ? mode : "start",
    title: text.title,
    detail: text.detail,
    /** When the process started (ms since the epoch), so the screen counts the owner's whole wait. */
    startedAt,
    stages: STAGES.map(({ id, label, weight, needsWorkspace, background }) => ({
      id,
      label,
      weight,
      running: RUNNING_TEXT[id] || label,
      ...(needsWorkspace ? { needsWorkspace: true } : {}),
      ...(background ? { background: true } : {}),
    })),
  };
}

/**
 * Live boot progress kept by the main process. `begin(label)` marks a stage as running, `finish(step)` marks it done;
 * each returns the `boot:progress` event {stage, step, label, state, doneSteps, totalSteps, weightDone, weightTotal,
 * elapsedMs, detail, ms}. `elapsedMs` counts from the process start, `ms` is how long that step itself took (from its
 * `begin`, or from the previous report when it never announced a start). The weights are the plan's, so
 * `weightDone / weightTotal` is the bar (essential stages only; `background` stages report `background: true` and
 * `backgroundDone / backgroundTotal`). Pure: the clock is injected.
 */
function createTracker({ now = Date.now, startedAt = now(), stages = STAGES } = {}) {
  const finished = new Map();
  const running = new Map();
  let seq = 0;
  let lastAt = startedAt;
  let workspaceMissing = false;
  const considered = () => stages.filter((stage) => !(stage.needsWorkspace && workspaceMissing));
  const event = (stageId, label, state, detail, ms) => {
    // The bar and the counts are the essential stages; the background ones are counted apart.
    const all = considered();
    const list = all.filter((stage) => !stage.background);
    const behind = all.filter((stage) => stage.background);
    const backgroundDone = behind.filter((stage) => finished.has(stage.id)).length;
    const weightTotal = list.reduce((sum, stage) => sum + stage.weight, 0) || 1;
    let weightDone = 0;
    let doneSteps = 0;
    for (const stage of list) {
      if (finished.has(stage.id)) {
        weightDone += stage.weight;
        doneSteps += 1;
      }
    }
    return {
      stage: stageId,
      step: seq,
      label,
      state,
      doneSteps,
      totalSteps: list.length,
      weightDone,
      weightTotal,
      elapsedMs: Math.max(0, now() - startedAt),
      detail: String(detail || ""),
      ms,
      background: Boolean(stages.find((stage) => stage.id === stageId)?.background),
      backgroundDone,
      backgroundTotal: behind.length,
    };
  };
  return {
    startedAt,
    begin(label, detail = "") {
      const id = stageFor(label);
      if (!id || finished.has(id) || running.has(id)) return null;
      const at = now();
      running.set(id, at);
      seq += 1;
      const text = detail || RUNNING_TEXT[id] || label;
      return { event: event(id, label, "running", text, 0), at, seq, id, text };
    },
    finish(label, status = "ok", detail = "") {
      const id = stageFor(label);
      const at = now();
      seq += 1;
      let ms = 0;
      if (id) {
        const began = running.get(id);
        ms = Math.max(0, at - (began ?? lastAt));
        running.delete(id);
        finished.set(id, status);
        if (id === "workspace" && status === "missing") workspaceMissing = true;
      }
      lastAt = at;
      return { event: event(id, label, status, detail, ms), at, seq, id, ms };
    },
  };
}

module.exports = { STAGES, RUNNING_TEXT, createTracker, MODE_TEXT, stageFor, bootModeFor, planFor };
