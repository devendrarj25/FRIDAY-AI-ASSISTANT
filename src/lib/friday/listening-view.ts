/**
 * FRIDAY · the one listening status, read from the Auto session's state (pure).
 *
 * `listeningStatus` (voice-health.ts) holds the words; this module only turns the session snapshot into its input,
 * through a short string key so a React reader re-renders only when something the words depend on changed (the
 * snapshot itself is replaced on every partial transcript). The Auto bar, the phase chip, the transcript's empty line
 * and the diagnostics all read it; the tray reads `trayTooltip`, which the session also sends with its state.
 */
import type { AssistantModeState } from "./assistant-mode";
import type { EarLang } from "./ear-lines";
import { listeningStatus, type ListeningInput, type ListeningStatus } from "./voice-health";
import type { EarCause, EarRung, EarState } from "./voice-state";

/** The slice of the session snapshot the words depend on. */
export type ListeningFacts = Pick<
  AssistantModeState,
  "mode" | "voiceState" | "paused" | "muted" | "stopped" | "mic" | "micReady" | "ear" | "error"
>;

/** A microphone fault is recorded when the state names one or a reason was given; a fresh session records none yet. */
function micKnownGood(facts: ListeningFacts): boolean {
  if (facts.micReady || facts.mic.available) return true;
  return facts.mic.state === "no-microphone" && !facts.mic.reason && !facts.error;
}

/** A short string that changes exactly when the words could. */
export function listeningKey(facts: ListeningFacts): string {
  const active =
    facts.mode === "auto" && facts.voiceState !== "OFF" && facts.voiceState !== "STOPPING";
  const { ear } = facts;
  return [
    active ? 1 : 0,
    facts.paused ? 1 : 0,
    facts.muted ? 1 : 0,
    facts.stopped ? 1 : 0,
    micKnownGood(facts) ? 1 : 0,
    ear.state,
    ear.rung,
    ear.cause,
    ear.percent ?? "",
    ear.nextTryS ?? "",
  ].join("|");
}

/** The status for a key and a language. `sttReason` only shortens into the Intent line. */
export function listeningFromKey(
  key: string,
  language: EarLang = "en",
  sttReason = "",
): ListeningStatus {
  const [active, paused, muted, stopped, mic, state, rung, cause, percent, nextTryS] =
    key.split("|");
  const input: ListeningInput = {
    active: active === "1",
    paused: paused === "1",
    muted: muted === "1",
    stopped: stopped === "1",
    micAvailable: mic === "1",
    ear: {
      state: (state || "preparing") as EarState,
      rung: (rung || "local") as EarRung,
      cause: (cause || "none") as EarCause,
      reason: "",
      percent: percent === "" || percent === undefined ? null : Number(percent),
      nextTryS: nextTryS === "" || nextTryS === undefined ? null : Number(nextTryS),
    },
    sttReason,
    language,
  };
  return listeningStatus(input);
}

export function listeningOf(
  facts: ListeningFacts,
  language: EarLang = "en",
  sttReason = "",
): ListeningStatus {
  return listeningFromKey(listeningKey(facts), language, sttReason);
}

/** The tray tooltip for a session snapshot: what the tray owner shows (the main process reads `state.tooltip`). */
export function trayTooltip(facts: ListeningFacts, language: EarLang = "en"): string {
  return listeningOf(facts, language).tray;
}
