/**
 * FRIDAY · how long a spoken clip may take before it is called hung.
 *
 * A clip played through the page audio element settles only when the element says it ended or failed. A speaker that
 * disappears mid-clip (a headset that powers off, a device swap) can leave it neither: the reply would wait for ever
 * and every later one behind it. The clip's own length plus a grace is the longest it can honestly take; past that
 * the clip counts as unheard and the reply goes on through the next voice on the ladder, with a plain line saying so.
 *
 * Pure: the caller passes the length the element reports (seconds) and arms its own timer.
 */

/** Room on top of the clip's own length: decoding, a slow start, a device waking up. */
export const PLAYBACK_GRACE_MS = 5_000;
/** The wait while the length is not known yet (metadata still arriving, or a stream whose end is not reached). */
export const PLAYBACK_UNKNOWN_LENGTH_MS = 30_000;
/** The longest a single clip may be held, whatever the element claims. */
export const PLAYBACK_MAX_MS = 600_000;

/** The deadline for one clip, in milliseconds, from the length the audio element reports (seconds, may be NaN). */
export function playbackDeadlineMs(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return PLAYBACK_UNKNOWN_LENGTH_MS;
  return Math.min(PLAYBACK_MAX_MS, Math.round(durationSec * 1000) + PLAYBACK_GRACE_MS);
}

/** What the owner is told when a clip never finished and the system voice took over. */
export const PLAYBACK_STALL_NOTE =
  "A spoken clip never finished, so I read the rest with the system voice. If this repeats, check the speaker.";
