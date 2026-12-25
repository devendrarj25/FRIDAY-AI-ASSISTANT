/**
 * FRIDAY · the voice supervisor.
 *
 * The microphone watch (`micWatch`) catches a dead track or missing frames, and the heal policy mends a named
 * fault. Neither notices a pipeline that is simply stuck in a state: transcribing for a minute after the engine
 * died, "thinking" with no turn running, "speaking" with nothing playing. The owner then sees "Listening" frozen
 * and has to press a button. This reads how long the session has been in its state and says what to do about it.
 *
 * Pure: the caller passes the clock and the facts, and carries out the verdict through the one heal policy.
 */
import type { HealClass } from "./voice-heal";
import type { VoiceState } from "./voice-state";

export type SupervisorInput = {
  mode: string;
  paused: boolean;
  state: VoiceState;
  /** How long the session has been in `state`. */
  ageMs: number;
  /** The Brain has a turn running. */
  brainActive: boolean;
  /** Replies are waiting to be said. */
  speechQueued: boolean;
  /** The speaking guard is up (a clip began and its end was not seen); a hung speaker keeps it up. */
  speaking: boolean;
  /** A speech model is being fetched (a first load is slow on purpose, not stuck). */
  downloading: boolean;
  /** How long since sound last came out of the speaker (unset when no sound was ever stamped). */
  silentMs?: number;
  /**
   * The speech engine is getting ready (starting, waiting for the load slot, loading, warming, resting, or an idle or
   * loading reason): a first start is slow on purpose, so neither "transcribing" nor "error" is stuck while it lasts.
   */
  earGettingReady?: boolean;
};

export type SupervisorVerdict =
  | { act: false }
  | {
      act: true;
      state: VoiceState;
      /**
       * What to do: let go of the state, restart the listening engine, restart the speaking engine (a hung speaker
       * that holds the queue), reopen the microphone, or run a full check.
       */
      remedy: "release" | "restart-speech" | "restart-tts" | "reopen-mic" | "self-check";
      fault: HealClass | "none";
      reason: string;
    };

/** How long each state may last before it is called stuck. A long reply and a long task are not stuck. */
export const STUCK_AFTER_MS: Partial<Record<VoiceState, number>> = {
  STARTING: 45_000,
  SPEECH_DETECTED: 90_000,
  TRANSCRIBING: 75_000,
  WAKE_DETECTED: 120_000,
  COMMAND_LISTENING: 120_000,
  THINKING: 30_000,
  SPEAKING: 45_000,
  INTERRUPTED: 60_000,
  ERROR: 120_000,
};

/** Replies wait and no sound has come out for this long: the speaker is hung, not slow. */
export const SPEAKER_HUNG_AFTER_MS = 45_000;

export function superviseVoice(input: SupervisorInput): SupervisorVerdict {
  if (input.mode !== "auto" || input.paused) return { act: false };
  const limit = STUCK_AFTER_MS[input.state];
  if (limit === undefined || input.ageMs < limit) return { act: false };
  const seconds = Math.round(input.ageMs / 1000);
  switch (input.state) {
    case "STARTING":
      return {
        act: true,
        state: input.state,
        remedy: "reopen-mic",
        fault: "mic-no-device",
        reason: `the microphone had not opened after ${seconds} s`,
      };
    case "SPEECH_DETECTED":
      return {
        act: true,
        state: input.state,
        remedy: "reopen-mic",
        fault: "mic-no-frames",
        reason: `speech detection stayed on for ${seconds} s`,
      };
    case "TRANSCRIBING":
      // A model that is still being fetched or loaded for the first time is slow, not stuck.
      if (input.downloading || input.earGettingReady) return { act: false };
      return {
        act: true,
        state: input.state,
        remedy: "restart-speech",
        fault: "stt-engine-crash",
        reason: `transcribing for ${seconds} s with no answer`,
      };
    case "THINKING":
      // A turn that is really running (a long task) is not stuck; "thinking" with nothing running is.
      if (input.brainActive || input.speechQueued) return { act: false };
      return {
        act: true,
        state: input.state,
        remedy: "release",
        fault: "none",
        reason: `thinking for ${seconds} s with no turn running`,
      };
    case "SPEAKING": {
      // Hung: the speaking guard is up and replies wait, yet no sound has come out for the whole spell. A reply that
      // is really sounding (or between two clauses) keeps stamping the sound clock, so it is never cut.
      const hung = input.silentMs !== undefined && input.silentMs >= SPEAKER_HUNG_AFTER_MS;
      if (input.speaking && !hung) return { act: false };
      if (input.speechQueued) {
        if (!hung) return { act: false };
        return {
          act: true,
          state: input.state,
          remedy: "restart-tts",
          fault: "tts-engine-fail",
          reason: `replies waited ${Math.round((input.silentMs ?? 0) / 1000)} s with no sound`,
        };
      }
      return {
        act: true,
        state: input.state,
        remedy: "release",
        fault: "tts-engine-fail",
        reason: `speaking for ${seconds} s with nothing playing`,
      };
    }
    case "ERROR":
      // "Error" with the ear only getting ready is the waiting state of a slow start: a self-check now would start a
      // second load beside the live one (the owner's run of 2026-12-21).
      if (input.earGettingReady) return { act: false };
      return {
        act: true,
        state: input.state,
        remedy: "self-check",
        fault: "none",
        reason: `in error for ${seconds} s`,
      };
    default:
      return {
        act: true,
        state: input.state,
        remedy: "release",
        fault: "none",
        reason: `waiting in ${input.state.toLowerCase().replace(/_/g, " ")} for ${seconds} s`,
      };
  }
}

/** A verdict is not repeated until this long after the last one for the same state. */
export const SUPERVISOR_COOLDOWN_MS = 60_000;
