/**
 * One voice self-heal policy. Auto mode and the Voice buttons call this.
 * A class gets three attempts inside ten minutes, then one Needs-you line.
 */
import { EAR_LINES } from "./ear-lines";

export const HEAL_WINDOW_MS = 10 * 60 * 1000;
export const HEAL_MAX_ATTEMPTS = 3;

export const HEAL_CLASSES = [
  "stt-model-missing",
  "stt-blocked",
  "stt-checksum",
  "stt-pin-mismatch",
  "stt-dependency-incompatible",
  "stt-engine-crash",
  "mic-permission-denied",
  "mic-no-device",
  "mic-no-frames",
  "sleep-resume",
  "audio-context-suspended",
  "vad-too-quiet",
  "vad-too-noisy",
  "wake-model-missing",
  "tts-engine-fail",
  "kernel-down",
  "heard-queue-overflow",
] as const;

export type HealClass = (typeof HEAL_CLASSES)[number];

const ACTIONS: Record<HealClass, readonly string[]> = {
  "stt-model-missing": ["download-stt", "verify-stt", "next-stt-engine"],
  "stt-blocked": ["download-stt", "verify-stt", "next-stt-engine"],
  "stt-checksum": ["download-stt", "verify-stt", "next-stt-engine"],
  // One fresh fetch of the failed files, then a smaller installed size: the same download is never repeated blindly.
  "stt-pin-mismatch": ["download-stt", "next-stt-engine", "next-stt-engine"],
  "stt-dependency-incompatible": ["reinstall-pinned-av", "restart-stt-worker", "next-stt-engine"],
  "stt-engine-crash": ["restart-stt-worker", "retry-segment", "next-stt-engine"],
  "mic-permission-denied": ["show-mic-privacy", "recheck-mic", "recheck-mic"],
  "mic-no-device": ["reopen-mic", "reopen-default-mic", "reopen-default-mic"],
  "mic-no-frames": ["reopen-mic", "reopen-default-mic", "reopen-default-mic"],
  "sleep-resume": ["reopen-mic", "reopen-default-mic", "reopen-default-mic"],
  "audio-context-suspended": [
    "resume-audio-context",
    "resume-audio-context",
    "resume-audio-context",
  ],
  "vad-too-quiet": ["recalibrate-vad", "raise-gain", "tell-owner-level"],
  "vad-too-noisy": ["recalibrate-vad", "recalibrate-vad", "tell-owner-level"],
  "wake-model-missing": ["restore-wake", "redownload-wake", "redownload-wake"],
  "tts-engine-fail": ["next-tts-engine", "reprobe-tts", "reprobe-tts"],
  "kernel-down": ["restart-kernel", "restart-kernel", "restart-kernel"],
  "heard-queue-overflow": ["drop-heard", "drop-heard", "drop-heard"],
};

const NEEDS: Record<HealClass, string> = {
  "stt-model-missing":
    "Needs you: the speech model download did not finish after three tries. Install the speech model on the Models page, or check the connection.",
  "stt-blocked":
    "Needs you: this network blocks the speech model host. Allow it, then retry the speech model install on the Models page.",
  "stt-checksum":
    "Needs you: the speech model failed its checksum three times. Remove it on the Models page and install it again.",
  "stt-pin-mismatch":
    "Needs you: the speech model files do not match the expected version. Press Fix voice, or remove the model on the Models page and install it again.",
  "stt-dependency-incompatible":
    "Needs you: the speech engine needs repair (PyAV, a module or CUDA). Press Fix voice to install av>=18.1.1.",
  "stt-engine-crash":
    "Needs you: the speech worker stopped three times in a row. The last error is on the voice log in Voice diagnostics.",
  "mic-permission-denied":
    "Needs you: Settings > Privacy > Microphone, allow desktop apps. [Reset microphone]",
  "mic-no-device": "Needs you: plug in a microphone or pick another input. [Reset microphone]",
  "mic-no-frames": "Needs you: the microphone opened but sent no audio. [Reset microphone]",
  "sleep-resume": "Needs you: listening did not return after sleep. [Reset microphone]",
  "audio-context-suspended": "Needs you: click FRIDAY once so audio can resume.",
  "vad-too-quiet": "Needs you: raise the Windows input level. [Reset microphone]",
  "vad-too-noisy": "Needs you: the room is too loud for a steady floor. [Reset microphone]",
  "wake-model-missing": "Needs you: the wake model is missing. [Recheck wake engine]",
  "tts-engine-fail":
    "Needs you: no voice engine could speak after three tries. Pick another voice engine in Voice settings.",
  "kernel-down": "Needs you: the local service did not restart after three tries. Restart FRIDAY.",
  "heard-queue-overflow": "Needs you: heard lines were dropped. The counter is on the voice log.",
};

const FIXED: Record<HealClass, string> = {
  "stt-model-missing": "Fixed: speech model",
  "stt-blocked": "Fixed: speech download",
  "stt-checksum": "Fixed: speech model checksum",
  "stt-pin-mismatch": "Fixed: speech model files",
  "stt-dependency-incompatible": "Fixed: speech decoder",
  "stt-engine-crash": "Fixed: speech recognition",
  "mic-permission-denied": "Fixed: microphone permission",
  "mic-no-device": "Fixed: microphone",
  "mic-no-frames": "Fixed: microphone frames",
  "sleep-resume": "Fixed: listening after sleep",
  "audio-context-suspended": "Fixed: audio",
  "vad-too-quiet": "Fixed: microphone level",
  "vad-too-noisy": "Fixed: noise floor",
  "wake-model-missing": "Fixed: wake engine",
  "tts-engine-fail": "Fixed: voice",
  "kernel-down": "Fixed: kernel",
  "heard-queue-overflow": "Fixed: heard queue",
};

export type HealMemory = {
  attempts: Partial<Record<HealClass, number[]>>;
  reported: Partial<Record<HealClass, boolean>>;
};

export function emptyHealMemory(): HealMemory {
  return { attempts: {}, reported: {} };
}

/**
 * The speech worker's normal idle and warm-up states, in its own words (electron/stt.cjs notReadyReason): not started
 * yet, unloaded while idle, or loading. These are not faults: they never become a crash class, a red row or a repair.
 * A worker that stopped by itself says "stopped" and a model that failed says "could not load"; neither matches here.
 */
const EAR_IDLE =
  /not running yet|unloads when idle|(?:loads|starts) (?:again )?when listening starts|\b(?:is|still) loading \(\d+ s\)|warming up|speech worker restarting|speech check timed out; trying again|waiting for .{1,80} to finish loading/i;

/** True for a speech-worker reason that describes a normal idle or warm-up state (see EAR_IDLE). */
export function isEarIdleReason(text: string | null | undefined): boolean {
  return EAR_IDLE.test(String(text || ""));
}

/**
 * The part of EAR_IDLE that is a load really in flight (electron/stt.cjs notReadyReason with a `loading` object):
 * "is loading (N s)", "still loading (N s)", or the session's own "warming up". A worker that is not started yet or
 * unloaded while idle is resting, not loading: nothing is getting ready until listening needs it.
 */
const EAR_LOADING =
  /\b(?:is|still) loading \(\d+ s\)|warming up|speech worker restarting|waiting for .{1,80} to finish loading/i;

/** True for a speech-worker reason that says a load is in flight now (see EAR_LOADING). */
export function isEarLoadingReason(text: string | null | undefined): boolean {
  return EAR_LOADING.test(String(text || ""));
}

/** The speech status codes (electron/stt.cjs): read before any sentence. */
export type EarStatusCodes = {
  ready?: boolean;
  engine?: string;
  dependency?: string;
  worker?: string;
  inference?: string;
  loading?: unknown;
  exitCause?: string;
  cudaBlocked?: string;
  /** The main process's own stage of the speech engine (electron/stt.cjs status `stage`), when it reports one. */
  stage?: string | undefined;
  reason?: string | null | undefined;
  /** The main process restarts the worker now (electron/stt.cjs `restarting`: a plan change during live Auto). */
  restarting?: string | undefined;
};

/**
 * The stages in which the speech engine is on its way (electron/stt.cjs status `stage`): starting, waiting for the
 * model-load slot, loading, warming, or resting until listening needs it. None of them is a fault.
 */
export const EAR_READYING_STAGES: readonly string[] = [
  "starting",
  "waiting-slot",
  "loading",
  "warming",
  "resting",
];

/** The faster-whisper package is present (old status word "ready", the newer "ok"). */
function dependencyPresent(dependency: string | undefined): boolean {
  return dependency === "ready" || dependency === "ok";
}

/**
 * The ear is getting ready, not broken: the main process reports a readying stage or a load in flight, the package
 * check has not answered yet ("unknown"), or the words are an idle or warm-up reason. A crash, a failed load, a
 * missing package or a ready ear is not. This is the one test the renderer uses so a slow or resting start never
 * turns red, never spends a repair and never speaks a failure line.
 */
export function earGettingReady(
  codes: EarStatusCodes | null | undefined,
  reason?: string | null,
): boolean {
  const s = codes ?? null;
  if (s?.ready === true) return false;
  if (s?.dependency === "missing") return false;
  if (s?.worker === "crashed" || s?.inference === "failed" || s?.stage === "failed") return false;
  if (s?.engine && s.engine !== "faster-whisper" && !s.engine.startsWith("cloud")) {
    // A fallback rung is named as the engine by an older main process: only the words can still say "loading".
    return isEarIdleReason(reason ?? s.reason);
  }
  const words = reason ?? s?.reason;
  // "resting" is main's stage for every ear that is neither loading nor failed, so it is getting ready only with no
  // other words or idle words: a resting worker that names a fault (a deadline kill, a missing model) is not.
  if (s?.stage === "resting") return !String(words ?? "").trim() || isEarIdleReason(words);
  if (s?.stage && EAR_READYING_STAGES.includes(s.stage)) return true;
  if (s?.loading) return true;
  if (s?.restarting) return true;
  if (s?.dependency === "unknown") return true;
  return isEarIdleReason(words);
}

/** A load is really running in the main process now (not a worker resting until listening starts). */
export function earLoadingNow(
  codes: EarStatusCodes | null | undefined,
  reason?: string | null,
): boolean {
  const s = codes ?? null;
  if (!earGettingReady(s, reason)) return false;
  if (s?.stage && s.stage !== "resting" && EAR_READYING_STAGES.includes(s.stage)) return true;
  if (s?.loading || s?.restarting) return true;
  return isEarLoadingReason(reason ?? s?.reason);
}

/**
 * What Auto does with an ear that is not ready after a warm:
 * - `wait`: the main process reports it on its way (a readying stage, a load in flight, a live re-warm, the package
 *   check not answered yet). Look again soon, with no cap, no repair and no failure line.
 * - `rest`: only the words say the worker is resting and main reports nothing more. Warm it again, at most
 *   `maxRestingTries` times in a row.
 * - `fail`: a real fault (a crash, a failed or stalled load, a missing package) or the resting tries ran out.
 */
export function earWaitVerdict(
  codes: EarStatusCodes | null | undefined,
  reason: string | null | undefined,
  restingTries: number,
  maxRestingTries: number,
): "wait" | "rest" | "fail" {
  if (!earGettingReady(codes, reason)) return "fail";
  const s = codes ?? null;
  // A resting stage is not a report of work in flight: only a start, a queued or running load, a warm-up, a live
  // re-warm or the package check not answered yet is. A worker that only rests is warmed again a bounded number of
  // times, so a missing model can never leave Auto waiting for ever.
  const reported =
    (Boolean(s?.stage) &&
      s?.stage !== "resting" &&
      EAR_READYING_STAGES.includes(String(s?.stage))) ||
    Boolean(s?.loading) ||
    Boolean(s?.restarting) ||
    s?.dependency === "unknown";
  if (reported || earLoadingNow(s, reason)) return "wait";
  return restingTries < maxRestingTries ? "rest" : "fail";
}

/** The ear repair: start the worker, repair the speech engine, or use a smaller installed size. */
export type EarRepair = "worker" | "engine" | "smaller-size" | "none";

/** The codes say the worker is idle or warming up (never red). Unknown codes are not. */
export function isEarIdleStatus(s: EarStatusCodes | null | undefined): boolean {
  if (!s || s.ready === true) return false;
  if (s.loading) return true;
  if (s.worker === "crashed" || s.inference === "failed" || s.stage === "failed") return false;
  if (s.stage && EAR_READYING_STAGES.includes(s.stage) && s.dependency !== "missing") return true;
  if ((s.engine && s.engine !== "faster-whisper") || !dependencyPresent(s.dependency)) return false;
  return s.worker === "stopped" || (s.worker === "ready" && s.inference === "unverified");
}

/**
 * The fault and repair the codes call for; null when they do not decide (the words then do). A crash is repaired by
 * its cause: cuda-libs and missing-module the speech engine (voice-repair.cjs repairs the CUDA libraries first),
 * memory a smaller installed size, else a worker restart. The whisper.cpp fallback means the engine needs repair.
 */
export function earStatusFault(
  s: EarStatusCodes | null | undefined,
): { fault: HealClass | "none"; repair: EarRepair; idle: boolean } | null {
  const of = (fault: HealClass | "none", repair: EarRepair, idle = false) => ({
    fault,
    repair,
    idle,
  });
  if (!s) return null;
  if (s.ready === true) return of("none", "none");
  if (s.worker === "crashed") {
    const cause = String(s.exitCause || "");
    if (cause === "cuda-libs" || cause === "missing-module")
      return of("stt-dependency-incompatible", "engine");
    return of("stt-engine-crash", cause === "memory" ? "smaller-size" : "worker");
  }
  if (s.engine === "whisper.cpp") return of("stt-dependency-incompatible", "engine");
  if (isEarIdleStatus(s)) return of("none", "worker", true);
  return s.dependency === "missing" ? of("stt-model-missing", "engine") : null;
}

export function classifyVoiceFault(text: string): HealClass | "none" {
  const raw = String(text || "").toLowerCase();
  if (!raw) return "none";
  if (raw.includes("ipc budget expired")) return "none";
  if (EAR_IDLE.test(raw)) return "none";
  if (raw.includes("checksum")) return "stt-checksum";
  if (
    raw.includes("do not match") ||
    raw.includes("match their pin") ||
    raw.includes("pin mismatch")
  )
    return "stt-pin-mismatch";
  // The whisper.cpp fallback hears because Python's speech engine cannot run (stt.cjs whisperCppStatus).
  if (
    raw.includes("dependency-incompatible") ||
    raw.includes("metadata_errors") ||
    raw.includes("speech engine in python cannot run")
  )
    return "stt-dependency-incompatible";
  if (raw.includes("not allowlisted") || raw.includes("blocked:")) return "stt-blocked";
  if (raw.includes("permission") && raw.includes("microphone")) return "mic-permission-denied";
  if (raw.includes("no audio frames") || raw.includes("zero frames")) return "mic-no-frames";
  if (raw.includes("sleep") || raw.includes("system resume")) return "sleep-resume";
  if (
    raw.includes("no microphone") ||
    raw.includes("no working microphone") ||
    raw.includes("no device") ||
    raw.includes("unplugged") ||
    raw.includes("reopening the microphone") ||
    raw.includes("microphone track")
  ) {
    return "mic-no-device";
  }
  if (raw.includes("audio context") || raw.includes("suspended")) return "audio-context-suspended";
  if (raw.includes("too quiet") || raw.includes("input level")) return "vad-too-quiet";
  if (raw.includes("too noisy") || raw.includes("noise floor")) return "vad-too-noisy";
  if (raw.includes("wake") && (raw.includes("missing") || raw.includes("corrupt")))
    return "wake-model-missing";
  if (raw.includes("tts") || raw.includes("could speak")) return "tts-engine-fail";
  if (raw.includes("kernel")) return "kernel-down";
  if (raw.includes("heard") && raw.includes("overflow")) return "heard-queue-overflow";
  if (raw.includes("worker") || raw.includes("timeout") || raw.includes("transcribe-failed"))
    return "stt-engine-crash";
  if (
    raw.includes("not verified") ||
    raw.includes("speech model") ||
    raw.includes("weights") ||
    raw.includes("fetch failed") ||
    raw.includes("offline")
  ) {
    return "stt-model-missing";
  }
  return "none";
}

function recent(stamps: number[] | undefined, now: number): number[] {
  return (stamps || []).filter((at) => now - at < HEAL_WINDOW_MS);
}

export function planVoiceHeal(input: {
  fault: string;
  now: number;
  memory?: HealMemory;
  auto: boolean;
  manual?: boolean;
  /** The owner pressed a button for this class (not an automatic repair): the budget starts again. */
  press?: boolean;
}): {
  memory: HealMemory;
  action: string;
  report: string | null;
  retry: boolean;
  delayMs: number;
  fault: HealClass | "none";
} {
  const memory = input.memory || emptyHealMemory();
  const named = HEAL_CLASSES.includes(input.fault as HealClass)
    ? (input.fault as HealClass)
    : classifyVoiceFault(input.fault);
  if (!input.auto && !input.manual) {
    return { memory, action: "idle", report: null, retry: false, delayMs: 0, fault: named };
  }
  if (named === "none") {
    return { memory, action: "idle", report: null, retry: false, delayMs: 0, fault: named };
  }
  // A press of Fix voice / Reset microphone / Retry is the owner's own try: it is never refused for the automatic
  // budget being spent, and it gives the class a fresh budget (the press is still logged by the caller).
  if (input.press) {
    memory.attempts[named] = [];
    memory.reported[named] = false;
  }
  const stamps = recent(memory.attempts[named], input.now);
  if (stamps.length >= HEAL_MAX_ATTEMPTS) {
    const report = memory.reported[named] ? null : NEEDS[named];
    memory.attempts[named] = stamps;
    memory.reported[named] = true;
    return { memory, action: "needs-you", report, retry: false, delayMs: 0, fault: named };
  }
  const action = ACTIONS[named][Math.min(stamps.length, ACTIONS[named].length - 1)] || "needs-you";
  stamps.push(input.now);
  memory.attempts[named] = stamps;
  const delayMs = stamps.length <= 1 ? 0 : stamps.length === 2 ? 2000 : 8000;
  return { memory, action, report: null, retry: true, delayMs, fault: named };
}

/**
 * A voice fault text lands on a class when it names one. Text that names nothing known is "none": it is never guessed
 * into a speech crash, because a guess started repairs for faults that did not exist.
 */
export function healFault(text: string): HealClass | "none" {
  if (
    String(text || "")
      .toLowerCase()
      .includes("ipc budget expired")
  )
    return "none";
  if (HEAL_CLASSES.includes(text as HealClass)) return text as HealClass;
  if (EAR_IDLE.test(String(text || ""))) return "none";
  // The short "speech recognition not ready" line, in any of the owner's languages: the ear is down, so the worker is
  // started again (the raw worker text stays in Voice diagnostics).
  const trimmed = String(text || "")
    .trim()
    .replace(/[.!?\u0964]+$/, "");
  if (Object.values(EAR_LINES["not-ready"]).some((line) => line === trimmed))
    return "stt-engine-crash";
  const named = classifyVoiceFault(text);
  if (named !== "none") return named;
  if (/not installed|speech recognition|faster-whisper|weights|model/i.test(text)) {
    return "stt-model-missing";
  }
  return "none";
}

export function noteHealFixed(fault: HealClass | string): string {
  if (HEAL_CLASSES.includes(fault as HealClass)) return FIXED[fault as HealClass];
  return "Fixed: voice";
}

/**
 * The part of a voice error line that is the microphone's own fault, else null. An allowlist: only a microphone,
 * sleep or audio-context class is the microphone's. A speech, download, voice or unknown line (for example "Model
 * download ho raha hai") is never handed to the microphone part, which made a working microphone read as broken.
 */
export function micFaultText(fault: string | null | undefined): string | null {
  const text = String(fault || "").trim();
  if (!text) return null;
  const named = classifyVoiceFault(text);
  if (/^(mic-|vad-)/.test(named) || named === "sleep-resume" || named === "audio-context-suspended")
    return text;
  // A line no class names is the microphone's only when it speaks of the microphone (in English, Hinglish or Hindi,
  // as plainFaultLine writes it) and of nothing being fetched or heard.
  return named === "none" &&
    /\bmic(?:rophone)?\b|\u092e\u093e\u0907\u0915\u094d\u0930\u094b\u092b(?:\u093c)?\u094b\u0928/i.test(
      text,
    ) &&
    !/download|speech|voice|\u0921\u093e\u0909\u0928\u0932\u094b\u0921|\u092c\u094b\u0932\u0940/i.test(
      text,
    )
    ? text
    : null;
}

/** True when a fault line is the speech recognition (ear) part: a speech class, never an idle or warm-up state. */
export function isEarFault(text: string | null | undefined): boolean {
  return healFault(String(text || "")).startsWith("stt-");
}

/** Raw installer and host errors stay on the status line. Captions get this. */
export function spokenRepairLine(message: string, friendly: string): string {
  if (
    /allowlist|fetch failed|checksum|https?:\/\/|ENOSPC|ECONN|traceback|sha256|not allowlisted|blocked:/i.test(
      message,
    )
  ) {
    return "My speech recognition is still starting, one moment";
  }
  return friendly;
}
