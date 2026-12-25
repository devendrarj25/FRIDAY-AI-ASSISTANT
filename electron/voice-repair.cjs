/**
 * FRIDAY · the voice repair the main process runs (`voice:repair`).
 *
 * The voice check (`voice:verify`) is read-only: it never downloads and never deletes. This is the one place a repair
 * installs or fetches. It runs the steps the renderer names in a fixed order (the speech engine, the voice engine, then
 * the speech weights), awaits each result, streams real progress through the one speech-progress sink, and finishes with
 * a read-only check, so the state after a repair is what the check found and not the fact that a step returned.
 * Steps that need the model catalog or the microphone (the voice model, the worker, the mic) run in the window.
 *
 * Dependencies are injected so the order, the failure rules and the final check run in a test with no Python, no
 * network and no Electron.
 */

/** The steps this module runs, in run order. `src/lib/friday/voice-readiness.ts` MAIN_STEPS names the same three. */
const MAIN_STEPS = ["engine", "tts-engine", "stt-weights"];

const LABELS = {
  engine: "the speech engine",
  "tts-engine": "the voice engine",
  "stt-weights": "the speech model",
};

/** A step whose result a later step relies on: the weights are not fetched when the engine could not be installed. */
const NEEDS = { "stt-weights": "engine" };

let running = null;
/** The abort handle of the repair that runs now; `cancelVoiceRepair` fires it. */
let controller = null;

/** Stop the running repair: the file in flight is dropped, every step after it is skipped, and the final check still runs. */
function cancelVoiceRepair() {
  if (!running || !controller) return { ok: false, running: false };
  controller.abort();
  return { ok: true, running: true };
}

function plain(error) {
  return String(error?.message || error || "failed")
    .replace(/\s+/g, " ")
    .slice(0, 200);
}

/** Which of the requested steps this module runs, once each, in run order. */
function plannedSteps(requested) {
  const wanted = new Set(Array.isArray(requested) ? requested.map(String) : []);
  return MAIN_STEPS.filter((id) => wanted.has(id));
}

/** A per-file note of the weights repair as one progress line (the byte progress already flows through the speech sink). */
function relay(deps, event) {
  const status = String(event?.status || "");
  if (!status || !event?.file) return;
  try {
    deps.progress?.({
      stage: "download",
      model: "",
      status: status.slice(0, 160),
      progress: typeof event?.progress === "number" ? Math.round(event.progress) : null,
    });
  } catch {
    /* progress is a view */
  }
}

/**
 * Why speech is off the card, from the speech module's own codes (never its sentences): the CUDA block it set after a
 * CUDA load ended the worker (`stt.cudaBlocked`), or a worker that crashed with the cuda-libs cause (`stt.lastExitCause`,
 * electron/voice-worker.cjs exitCause). Empty when the card is not the problem.
 */
function cudaCauseOf(deps) {
  let blocked = "";
  let cause = "";
  try {
    blocked = String(deps.stt.cudaBlocked?.() || "");
    cause = String(deps.stt.lastExitCause?.() || "");
  } catch {
    /* no codes: the engine step runs as before */
  }
  return blocked || (cause === "cuda-libs" ? "cuda-libs" : "");
}

/**
 * The speech engine step. When a CUDA load ended the worker, the CUDA runtime libraries (cuBLAS 12, cuDNN 9) are
 * repaired first through the Install Manager row (`deps.cudaLibs`), and only a repair that worked clears the CUDA block,
 * so the card is asked again; a failed one keeps speech on the CPU (it hears there) and says why. The engine install
 * itself still runs (it also mends a missing module).
 */
async function runEngine(request, deps, signal) {
  const cuda = cudaCauseOf(deps);
  let cudaNote = "";
  let keepCudaBlock = false;
  // A block whose kind is not a CUDA library that failed to load (a native fault, a crash twice with no message) is
  // not cured by the 1 GB library reinstall: it is cleared and the card is tried again. An old block with no kind, or
  // a worker that crashed with the cuda-libs cause, still repairs the libraries first.
  let blockKind = "";
  let lastCause = "";
  try {
    blockKind = String(deps.stt.cudaBlockInfo?.()?.kind || "");
    lastCause = String(deps.stt.lastExitCause?.() || "");
  } catch {
    /* no kind: the libraries are repaired as before */
  }
  const cardOnly =
    Boolean(cuda) && blockKind && blockKind !== "cuda-libs" && lastCause !== "cuda-libs";
  if (cardOnly && !signal.aborted) {
    deps.stt.clearCudaBlock?.();
    cudaNote = `the GPU block (${blockKind}) was cleared; speech tries the card again`;
  } else if (cuda && typeof deps.cudaLibs === "function" && !signal.aborted) {
    try {
      deps.progress?.({
        stage: "install",
        model: "",
        status: "Fixing voice: the CUDA runtime libraries",
        progress: null,
      });
    } catch {
      /* progress is a view */
    }
    let libs;
    try {
      libs = await deps.cudaLibs();
    } catch (error) {
      libs = { ok: false, error: plain(error) };
    }
    if (libs?.ok) {
      deps.stt.clearCudaBlock?.();
    } else {
      keepCudaBlock = true;
      cudaNote = `the CUDA runtime libraries did not repair (${plain(libs?.error)}); speech stays on the CPU`;
    }
  }
  const result = await deps.stt.install({
    upgrade: Boolean(request.upgrade),
    ...(keepCudaBlock ? { keepCudaBlock: true } : {}),
  });
  if (!result?.ok) return { ok: false, error: plain(result?.error) };
  // Speech that stays on the processor gets the processor's own ear (small, and base for the language cue) when it is
  // missing, so a blocked card no longer means a card-size model on the CPU.
  let cpuNote = "";
  try {
    const queued = deps.stt.ensureCpuEar?.()?.queued || [];
    if (queued.length) cpuNote = `downloading the CPU speech model (${queued.join(", ")})`;
  } catch {
    /* the CPU ear is a speed-up: the repair stands without it */
  }
  const note = [cudaNote, cpuNote].filter(Boolean).join("; ");
  return { ok: true, error: "", ...(note ? { note } : {}) };
}

async function runStep(id, request, deps, signal) {
  if (id === "engine") return runEngine(request, deps, signal);
  if (id === "tts-engine") {
    const first = await deps.neuralVoice.status(true);
    if (first?.available) return { ok: true, error: "" };
    const result = await deps.neuralVoice.install();
    return { ok: Boolean(result?.ok), error: result?.ok ? "" : plain(result?.error) };
  }
  // Per file: the weights step audits the folder against its pin, removes only the bad files and fetches only those,
  // and tells which file it is on (`electron/voice-weights.cjs` ensureSttWeights). The signal ends it at the file in flight.
  const result = await deps.stt.repairWeights(
    String(request.size || ""),
    (event) => relay(deps, event),
    signal,
  );
  return { ok: Boolean(result?.ok), error: result?.ok ? "" : plain(result?.error) };
}

/**
 * @param {{ steps?: string[], size?: string, upgrade?: boolean }} request
 * @param {{
 *   stt: { install: Function, repairWeights: Function, cudaBlocked?: Function, cudaBlockInfo?: Function, lastExitCause?: Function, clearCudaBlock?: Function, ensureCpuEar?: Function },
 *   neuralVoice: { status: Function, install: Function },
 *   cudaLibs?: () => Promise<{ ok: boolean, error?: string }>,
 *   progress?: (payload: object) => void,
 *   verify: () => Promise<{ ok: boolean }>,
 * }} deps
 * @returns {Promise<{ ok: boolean, steps: Array<{ id: string, ok: boolean, skipped: boolean, error: string, note?: string }>, check: object | null }>}
 */
function repairVoice(request, deps) {
  // One repair at a time: a second press while one runs joins it instead of starting the installers twice.
  if (running) return running;
  controller = new AbortController();
  const { signal } = controller;
  running = (async () => {
    const plan = plannedSteps(request?.steps);
    const failed = new Set();
    const steps = [];
    for (const [index, id] of plan.entries()) {
      if (signal.aborted) {
        failed.add(id);
        steps.push({ id, ok: false, skipped: true, error: "cancelled" });
        continue;
      }
      const needs = NEEDS[id];
      if (needs && failed.has(needs)) {
        failed.add(id);
        steps.push({ id, ok: false, skipped: true, error: `needs ${LABELS[needs]} first` });
        continue;
      }
      try {
        deps.progress?.({
          stage: id === "stt-weights" ? "download" : "install",
          model: "",
          status: `Fixing voice, step ${index + 1} of ${plan.length}: ${LABELS[id]}`,
          progress: null,
        });
      } catch {
        /* progress is a view, never a reason to stop a repair */
      }
      let result;
      try {
        result = await runStep(id, request || {}, deps, signal);
      } catch (error) {
        result = { ok: false, error: plain(error) };
      }
      if (!result.ok) failed.add(id);
      steps.push({
        id,
        ok: result.ok,
        skipped: false,
        error: result.error,
        ...(result.note ? { note: result.note } : {}),
      });
    }
    // The state after a repair is the read-only check that follows it.
    let check = null;
    try {
      check = await deps.verify();
    } catch (error) {
      check = { ok: false, checks: [], error: plain(error) };
    }
    return {
      ok: steps.every((step) => step.ok) && Boolean(check?.ok),
      cancelled: signal.aborted,
      steps,
      check,
    };
  })().finally(() => {
    running = null;
    controller = null;
  });
  return running;
}

module.exports = { repairVoice, cancelVoiceRepair, plannedSteps, MAIN_STEPS };
