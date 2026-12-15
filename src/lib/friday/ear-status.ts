/**
 * FRIDAY · what her ear (the speech model) is doing, as one typed fact (pure).
 *
 * The microphone and the ear are two things. A microphone that is open while the speech model is still being fetched
 * is not a fault, and a fault of the microphone is never hidden behind a download. `deriveEarView` reads the facts the
 * Auto session already has (the status of the speech engine, the download in progress, the heal budget, the crash-loop
 * hold) and answers one `EarView`; `listeningStatus` (voice-health.ts) turns it into the words every surface shows.
 * Nothing here reads a store, a device or the clock: the caller passes `now`.
 */
import { classifyVoiceFault, type HealClass } from "./voice-heal";
import { EAR_PREPARING, type EarCause, type EarRung, type EarView } from "./voice-state";

/** A download or install row as `describeDownload` shapes it (only what the ear needs). */
export type EarDownloadFacts = {
  stage: "download" | "check" | "install" | "ready" | "failed" | string;
  percent: number | null;
};

export type EarInput = {
  /** The speech engine says it can transcribe now. */
  ready: boolean;
  /** Which listening rung answers when `ready` (default the local ear). */
  rung?: EarRung;
  /** The rung that would answer when the local ear cannot (from the ladder). */
  fallbackRung?: EarRung;
  download?: EarDownloadFacts | null;
  /** The engine is starting after its soft deadline (stage and seconds), not a fault. */
  loading?: { stage: string; elapsedMs: number } | null;
  /** The raw reason the engine gave (kept out of the screen text; used only to name the cause). */
  reason?: string | null;
  online?: boolean;
  /** The heal budget handed this fault to the owner ("Needs you"). */
  needsYou?: boolean;
  /** The crash-loop breaker or hold is open until this time (ms since the epoch). */
  holdUntil?: number;
  now?: number;
  /** A loadable model was kept although its files did not match the expected version. */
  pinUnverified?: boolean;
  /** Seconds until her own next try, when one is scheduled. */
  nextTryS?: number | null;
};

/** Which shared cause code a heal class or a raw fault text names. */
export function earCauseOf(text: string, healClass?: HealClass | "none"): EarCause {
  const named = healClass && healClass !== "none" ? healClass : classifyVoiceFault(text);
  switch (named) {
    case "stt-pin-mismatch":
      return "ear-pin-mismatch";
    case "stt-checksum":
      return "ear-checksum";
    case "stt-dependency-incompatible":
      return "ear-engine-incompatible";
    case "stt-engine-crash":
      return "ear-worker-crash";
    case "stt-blocked":
      return "ear-blocked";
    case "stt-model-missing":
      return /offline|fetch failed|enotfound|econn|network|timed? ?out|connection/i.test(text)
        ? "ear-offline"
        : "ear-missing";
    default:
      return "none";
  }
}

const REASONS: Record<EarCause, string> = {
  none: "",
  "ear-missing": "The speech model is not on this PC yet.",
  "ear-downloading": "The speech model is being fetched.",
  "ear-verifying": "The speech model is being checked.",
  "ear-pin-mismatch": "The speech model's files do not match the expected version.",
  "ear-checksum": "A speech model file is damaged.",
  "ear-engine-incompatible": "The speech engine needs a repair.",
  "ear-worker-crash": "The speech engine stopped unexpectedly.",
  "ear-blocked": "This network blocks the speech model host.",
  "ear-offline": "There is no connection to fetch the speech model.",
};

/** The one plain reason a cause stands for (the Doctor keeps the raw text). */
export function earReasonOf(cause: EarCause): string {
  return REASONS[cause];
}

const clampPercent = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : null;

/** The ear as one fact. Order: the crash-loop hold, hearing now, a fetch in progress, loading, then the fault. */
export function deriveEarView(input: EarInput): EarView {
  const now = input.now ?? 0;
  const rung = input.rung ?? "local";
  const fallback = input.fallbackRung ?? "none";
  if (input.holdUntil && input.holdUntil > now) {
    return {
      state: "unavailable",
      rung: fallback,
      cause: "ear-worker-crash",
      reason: REASONS["ear-worker-crash"],
      percent: null,
      nextTryS: Math.max(1, Math.ceil((input.holdUntil - now) / 1000)),
    };
  }
  if (input.ready) {
    if (input.pinUnverified)
      return {
        state: "degraded",
        rung,
        cause: "ear-pin-mismatch",
        reason:
          "Listening with a speech model whose files could not be matched to the expected version.",
        percent: null,
        nextTryS: null,
      };
    if (rung !== "local")
      return { state: "degraded", rung, cause: "none", reason: "", percent: null, nextTryS: null };
    return {
      state: "ready",
      rung: "local",
      cause: "none",
      reason: "",
      percent: null,
      nextTryS: null,
    };
  }
  const stage = input.download?.stage;
  if (stage === "download" || stage === "install") {
    return {
      state: "downloading",
      rung: fallback,
      cause: "ear-downloading",
      reason: REASONS["ear-downloading"],
      percent: clampPercent(input.download?.percent),
      nextTryS: null,
    };
  }
  if (stage === "check") {
    return {
      state: "verifying",
      rung: fallback,
      cause: "ear-verifying",
      reason: REASONS["ear-verifying"],
      percent: null,
      nextTryS: null,
    };
  }
  if (input.loading) {
    return { ...EAR_PREPARING, rung: fallback === "none" ? "local" : fallback };
  }
  const cause = earCauseOf(String(input.reason ?? ""));
  if (cause === "none") {
    // Nothing known is wrong: the ear is simply not read yet. Once the owner has been handed a fault it is unavailable.
    return input.needsYou
      ? {
          state: "unavailable",
          rung: fallback,
          cause: "ear-missing",
          reason: REASONS["ear-missing"],
          percent: null,
          nextTryS: input.nextTryS ?? null,
        }
      : { ...EAR_PREPARING, rung: fallback === "none" ? "local" : fallback };
  }
  // Held until the owner presses Fix voice, a blocked host or no connection: not hearing, with the reason named.
  const held =
    input.needsYou === true ||
    cause === "ear-engine-incompatible" ||
    cause === "ear-blocked" ||
    (cause === "ear-offline" && input.online === false);
  return {
    state: held ? "unavailable" : "preparing",
    rung: fallback,
    cause,
    reason: REASONS[cause],
    percent: null,
    nextTryS: input.nextTryS ?? null,
  };
}
