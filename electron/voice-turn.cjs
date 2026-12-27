/**
 * Whether a voice turn is open now: he speaks, she thinks about it, or she answers.
 *
 * Scans, index rebuilds and refreshes have no hurry, and a turn does: the same thread moves the sound in both
 * directions and the same disk holds the models. They ask `whenQuiet()` first. A turn shows in the calls it makes (an
 * ear stream opens, a clip is read, a sentence is spoken) and in the state the window reports; it counts as open for a
 * few seconds after the last of these. The wait has an end, so a long talk delays such work and never cancels it.
 */

/** The calls only a live turn makes. Pages that try a voice or an ear make them too: that is a turn as well. */
const TURN_CHANNELS = new Set([
  "voice:stt-stream-open",
  "voice:stt-stream-close",
  "voice:transcribe",
  "voice:score-turn",
  "voice:neural-speak",
  "voice:neural-speak-pcm",
  "voice:neural-speak-stream",
]);
/** From the last sign of a turn: long enough for the brain's first word, short enough that a talk has pauses. */
const HOLD_MS = 5_000;
const MAX_WAIT_MS = 60_000;

function createVoiceTurn({
  now = Date.now,
  setTimer = (work, ms) => {
    const timer = setTimeout(work, ms);
    timer.unref?.();
  },
} = {}) {
  let until = 0;
  let speaking = false;

  const open = () => speaking || now() < until;
  const touch = () => {
    until = now() + HOLD_MS;
  };

  return {
    open,
    /** Told of every call of the window. */
    noteCall(channel) {
      if (TURN_CHANNELS.has(channel)) touch();
    },
    /** Told what the voice session reports. */
    noteState(state) {
      const speaks = state?.mode === "auto" && state?.speaking === true;
      if (speaks || speaking) touch();
      speaking = speaks;
    },
    /** Resolves true when no turn is open (at once when none is), false when `maxMs` ran out first. */
    whenQuiet({ maxMs = MAX_WAIT_MS } = {}) {
      const deadline = now() + maxMs;
      return new Promise((resolve) => {
        const look = () => {
          if (!open()) return resolve(true);
          const left = deadline - now();
          if (left <= 0) return resolve(false);
          setTimer(look, Math.min(left, speaking ? 1_000 : Math.max(50, until - now())));
        };
        look();
      });
    },
  };
}

module.exports = { TURN_CHANNELS, HOLD_MS, createVoiceTurn };
