/**
 * FRIDAY · the measured-latency tuning loop (pure, fake-clock friendly).
 *
 * FRIDAY plans an ear size and an end-of-speech wait for this PC from its hardware, then checks the plan against
 * what really happens: how long the final decode takes after the owner stops (and how that compares with the length
 * of the speech), when the first partial words appear, how long she waits at the end of a turn, and how often she
 * closed a turn on a pause the owner was not finished with.
 *
 *   · A decode that is slow turns the ear size down one step (a smaller installed size answers faster). A decode that
 *     is fast, after a step down, turns it up one step again. A dead band sits between the two limits, a change needs
 *     several evaluations in a row, and every change starts a cool-down in decodes, so the size never flaps.
 *   · A turn closed too often on a pause moves the wait one step toward patient; a long run of clean turns moves it
 *     back. The same hysteresis and cool-down apply.
 *   · Nothing here reads a clock, a store or a device. The caller passes what it measured and what it may change
 *     (`TuneContext`); the loop answers with at most one step per call. The owner can freeze it (`tuning: "frozen"`),
 *     and an ear size or wait the owner picked by hand is never part of the context.
 *
 * What is stored is only the decision (`AudioTuning`: the two steps, the room, the last figures and a short list of
 * notes), never a sample. The samples live in memory and are dropped at a change, because they describe the old size.
 */
import tuning from "../../../../config/voice-audio-tuning.json";
import {
  DEFAULT_AUDIO_TUNING,
  finite,
  orNull,
  sanitizeAudioTuning,
  TUNING_NOTES_MAX,
  wholeIn,
  type AudioTuning,
  type TuningMeasured,
  type TuningNote,
} from "./audio-tuning-record";
export {
  DEFAULT_AUDIO_TUNING,
  sanitizeAudioTuning,
  TUNING_NOTES_MAX,
  type AudioTuning,
  type TuningMeasured,
  type TuningNote,
};

/**
 * The figures that decide a step, from `config/voice-audio-tuning.json` (the on-PC script judges against the same
 * file). Named so a later change is one line and a test reads the same number.
 */
export const TUNER_LIMITS = Object.freeze({
  /** Samples kept per list. */
  keep: tuning.tuner.keep,
  /** A step needs at least this many decodes in the window. */
  minDecodes: tuning.tuner.minDecodes,
  /** The typical (median) wait for the final decode after the end of speech above which the ear is too slow. */
  slowDecodeMs: tuning.tuner.slowDecodeMs,
  /** Below this typical wait, and under `fastRtf`, a smaller size that was chosen for speed may grow again. */
  fastDecodeMs: tuning.tuner.fastDecodeMs,
  /** Median decode time over the length of the speech: above `slowRtf` the ear is slower than the owner talks. */
  slowRtf: tuning.tuner.slowRtf,
  fastRtf: tuning.tuner.fastRtf,
  /** Evaluations in a row before a step (each decode after `minDecodes` is one evaluation). */
  slowRunsToStep: tuning.tuner.slowRunsToStep,
  fastRunsToStep: tuning.tuner.fastRunsToStep,
  /** Decodes (or turns) that must pass after a change before the next one. */
  cooldown: tuning.tuner.cooldown,
  /** Turns before the false-cut rate is read. */
  minTurns: tuning.tuner.minTurns,
  /** More than this share of turns closed on a pause the owner went on from: wait longer. */
  cutRaiseAbove: tuning.tuner.cutRaiseAbove,
  /** At or below this share, over `calmTurns` turns, a wait raised earlier comes back. */
  cutLowerBelow: tuning.tuner.cutLowerBelow,
  calmTurns: tuning.tuner.calmTurns,
  /** A wait shorter than the default needs a long clean run and a long typical wait. */
  eagerTurns: tuning.tuner.eagerTurns,
  eagerWaitMs: tuning.tuner.eagerWaitMs,
  /** Range of the two steps relative to what Auto plans or what the owner stored. */
  sizeSteps: tuning.tuner.sizeSteps,
  waitSteps: tuning.tuner.waitSteps,
});

export type TunerKind = "ear-size" | "end-wait";

/** One decision of the loop. */
export type TuneStep = { kind: TunerKind; delta: 1 | -1; reason: string };

/** What the loop is allowed to change right now; read at every call so an install or a pick is noticed at once. */
export type TuneContext = {
  /** Frozen by the owner, or the ear size / wait is pinned by hand: nothing moves. */
  frozen: boolean;
  /** The size step now (the stored one). */
  sizeStep: number;
  waitStep: number;
  /** Is there an installed size one step smaller (-1) or larger (+1) that fits this PC? */
  canSize: (delta: 1 | -1) => boolean;
  /** The end-of-speech wait has a step in that direction (the owner did not pin it). */
  canWait: (delta: 1 | -1) => boolean;
};

export type DecodeSample = { decodeMs: number; audioMs: number | null };
export type TurnSample = { endWaitMs: number | null; falseCut: boolean };

/** The median of a list (nearest-rank on the sorted copy); null for an empty list. */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? null;
}

/** The figures the page shows and the record keeps. A null is "not measured", never a guess. */

export const EMPTY_MEASURED: Readonly<TuningMeasured> = Object.freeze({
  decodes: 0,
  decodeMsP50: null,
  rtfP50: null,
  firstPartialMsP50: null,
  endWaitMsP50: null,
  turns: 0,
  falseCutRate: null,
});

export class LatencyTuner {
  private decodes: DecodeSample[] = [];
  private partials: number[] = [];
  private turns: TurnSample[] = [];
  private slowRuns = 0;
  private fastRuns = 0;
  private decodeCooldown = 0;
  private turnCooldown = 0;

  constructor(private readonly context: () => TuneContext) {}

  /** Forget every sample and counter (a changed size, a new device, the owner pressed Reset). */
  reset(): void {
    this.decodes = [];
    this.partials = [];
    this.turns = [];
    this.slowRuns = 0;
    this.fastRuns = 0;
    this.decodeCooldown = 0;
    this.turnCooldown = 0;
    this.atStep = null;
  }

  /** The time from the first sound of a segment to its first partial words. Recorded and shown; it decides nothing alone. */
  noteFirstPartial(ms: number): void {
    if (!finite(ms) || ms < 0) return;
    this.partials = [...this.partials, Math.round(ms)].slice(-TUNER_LIMITS.keep);
  }

  /** One finished decode. May answer an ear-size step. */
  noteDecode(sample: DecodeSample): TuneStep | null {
    if (!finite(sample.decodeMs) || sample.decodeMs <= 0) return null;
    this.decodes = [...this.decodes, sample].slice(-TUNER_LIMITS.keep);
    if (this.decodeCooldown > 0) {
      this.decodeCooldown -= 1;
      return null;
    }
    if (this.decodes.length < TUNER_LIMITS.minDecodes) return null;
    const ctx = this.context();
    const recent = this.decodes.slice(-TUNER_LIMITS.minDecodes);
    const decodeP50 = median(recent.map((d) => d.decodeMs)) ?? 0;
    const rtfs = recent.flatMap((d) =>
      finite(d.audioMs) && d.audioMs > 200 ? [d.decodeMs / d.audioMs] : [],
    );
    const rtfP50 = median(rtfs);
    const slow =
      decodeP50 > TUNER_LIMITS.slowDecodeMs || (rtfP50 !== null && rtfP50 > TUNER_LIMITS.slowRtf);
    const fast =
      decodeP50 < TUNER_LIMITS.fastDecodeMs && (rtfP50 === null || rtfP50 < TUNER_LIMITS.fastRtf);
    this.slowRuns = slow ? this.slowRuns + 1 : 0;
    this.fastRuns = fast ? this.fastRuns + 1 : 0;
    if (ctx.frozen) return null;
    if (this.slowRuns >= TUNER_LIMITS.slowRunsToStep && ctx.canSize(-1)) {
      return this.settleDecode({
        kind: "ear-size",
        delta: -1,
        reason: `The final decode took ${Math.round(decodeP50)} ms typically after you stopped (limit ${TUNER_LIMITS.slowDecodeMs} ms), so the next smaller installed ear is used.`,
      });
    }
    if (this.fastRuns >= TUNER_LIMITS.fastRunsToStep && ctx.sizeStep < 0 && ctx.canSize(1)) {
      return this.settleDecode({
        kind: "ear-size",
        delta: 1,
        reason: `The final decode took ${Math.round(decodeP50)} ms typically (under ${TUNER_LIMITS.fastDecodeMs} ms) for ${TUNER_LIMITS.fastRunsToStep} reads in a row, so the next larger ear is tried again.`,
      });
    }
    return null;
  }

  /** One finished turn: the wait at its end and whether it was closed on a pause the owner went on from. */
  noteTurn(sample: TurnSample): TuneStep | null {
    this.turns = [...this.turns, sample].slice(-TUNER_LIMITS.keep * 2);
    if (this.turnCooldown > 0) {
      this.turnCooldown -= 1;
      return null;
    }
    const ctx = this.context();
    if (ctx.frozen || this.turns.length < TUNER_LIMITS.minTurns) return null;
    const cuts = this.turns.filter((t) => t.falseCut).length;
    const rate = cuts / this.turns.length;
    if (rate > TUNER_LIMITS.cutRaiseAbove && ctx.canWait(1)) {
      return this.settleTurn({
        kind: "end-wait",
        delta: 1,
        reason: `${cuts} of the last ${this.turns.length} turns closed while you were still going, so she waits longer at a pause.`,
      });
    }
    if (
      ctx.waitStep > 0 &&
      this.turns.length >= TUNER_LIMITS.calmTurns &&
      rate <= TUNER_LIMITS.cutLowerBelow &&
      ctx.canWait(-1)
    ) {
      return this.settleTurn({
        kind: "end-wait",
        delta: -1,
        reason: `No turn closed too early in the last ${this.turns.length}, so the wait goes back one step.`,
      });
    }
    const waits = this.turns.flatMap((t) => (finite(t.endWaitMs) ? [t.endWaitMs] : []));
    const waitP50 = median(waits);
    if (
      ctx.waitStep <= 0 &&
      this.turns.length >= TUNER_LIMITS.eagerTurns &&
      cuts === 0 &&
      waitP50 !== null &&
      waitP50 > TUNER_LIMITS.eagerWaitMs &&
      ctx.canWait(-1)
    ) {
      return this.settleTurn({
        kind: "end-wait",
        delta: -1,
        reason: `${this.turns.length} turns in a row closed cleanly with a typical wait of ${Math.round(waitP50)} ms, so she answers a little sooner.`,
      });
    }
    return null;
  }

  /** The figures so far. */
  measured(): TuningMeasured {
    const rtfs = this.decodes.flatMap((d) =>
      finite(d.audioMs) && d.audioMs > 200 ? [d.decodeMs / d.audioMs] : [],
    );
    const waits = this.turns.flatMap((t) => (finite(t.endWaitMs) ? [t.endWaitMs] : []));
    const rtf = median(rtfs);
    return {
      decodes: this.decodes.length,
      decodeMsP50: median(this.decodes.map((d) => d.decodeMs)),
      rtfP50: rtf === null ? null : Math.round(rtf * 100) / 100,
      firstPartialMsP50: median(this.partials),
      endWaitMsP50: median(waits),
      turns: this.turns.length,
      falseCutRate: this.turns.length
        ? Math.round((this.turns.filter((t) => t.falseCut).length / this.turns.length) * 100) / 100
        : null,
    };
  }

  /** The figures at the moment of the last step (the samples are dropped then), for the record that explains it. */
  private atStep: TuningMeasured | null = null;

  /** The figures that led to the last step, or the figures so far when no step was taken. */
  figuresForRecord(): TuningMeasured {
    return this.atStep ?? this.measured();
  }

  private settleDecode(step: TuneStep): TuneStep {
    this.atStep = this.measured();
    // The samples describe the old size; they would vote for the new one.
    this.decodes = [];
    this.slowRuns = 0;
    this.fastRuns = 0;
    this.decodeCooldown = TUNER_LIMITS.cooldown;
    return step;
  }

  private settleTurn(step: TuneStep): TuneStep {
    this.atStep = this.measured();
    this.turns = [];
    this.turnCooldown = TUNER_LIMITS.cooldown;
    return step;
  }
}

/* ------------------------------------------------------------------ the stored record */

/** The record after the tuner moved one step. The step clamps to its range and a note says what and why. */
export function applyTuneStep(record: AudioTuning, step: TuneStep, at: number): AudioTuning {
  const sizeStep =
    step.kind === "ear-size"
      ? wholeIn(
          record.sizeStep + step.delta,
          TUNER_LIMITS.sizeSteps.min,
          TUNER_LIMITS.sizeSteps.max,
          record.sizeStep,
        )
      : record.sizeStep;
  const waitStep =
    step.kind === "end-wait"
      ? wholeIn(
          record.waitStep + step.delta,
          TUNER_LIMITS.waitSteps.min,
          TUNER_LIMITS.waitSteps.max,
          record.waitStep,
        )
      : record.waitStep;
  return sanitizeAudioTuning({
    ...record,
    sizeStep,
    waitStep,
    notes: [...record.notes, { what: step.kind, text: step.reason, at }],
  });
}

/* ------------------------------------------------------------------ hysteresis for the room */

/** The room counts as loud at or above this noise floor (RMS, 0 to 1; about -30 dBFS). */
export const NOISY_ENTER = tuning.room.noisyEnter;
/** And as quiet again only below this one, so a floor that hovers at the edge does not flip the choice. */
export const NOISY_LEAVE = tuning.room.noisyLeave;

/** The next "noisy room" flag from the last one and the measured floor; an unknown floor keeps the last answer. */
export function noisyRoomNext(was: boolean, floor: number | null): boolean {
  if (floor === null || !Number.isFinite(floor)) return was;
  if (was) return floor >= NOISY_LEAVE;
  return floor >= NOISY_ENTER;
}

/* ------------------------------------------------------------------ the sizes and the wait the steps move */

/** Smallest to largest, the order FRIDAY downloads speech sizes in (the same list as the ear ladder). */
export const SIZE_ORDER = [
  "tiny",
  "base",
  "small",
  "medium",
  "large-v3-turbo",
  "large-v3",
] as const;

/**
 * The size `step` positions from the planned one among the sizes that can be used (installed and fit) plus the planned
 * size itself, in the order of `SIZE_ORDER`: -1 is the next smaller usable size, +1 the next larger one. A step past
 * either end stays at the end; an unknown planned size is returned as it is.
 */
export function steppedSize(
  planned: string,
  step: number,
  usable: (size: string) => boolean,
): string {
  if (!(SIZE_ORDER as readonly string[]).includes(planned) || step === 0) return planned;
  const list = SIZE_ORDER.filter((size) => size === planned || usable(size));
  const at = list.indexOf(planned as (typeof SIZE_ORDER)[number]);
  const next = Math.min(list.length - 1, Math.max(0, at + step));
  return list[next] ?? planned;
}

export const EAGERNESS_ORDER = ["eager", "normal", "patient"] as const;

/** The end-of-speech wait `step` positions from the stored one, clamped to the three words. */
export function steppedEagerness(
  stored: (typeof EAGERNESS_ORDER)[number],
  step: number,
): (typeof EAGERNESS_ORDER)[number] {
  const at = EAGERNESS_ORDER.indexOf(stored);
  const next = Math.min(EAGERNESS_ORDER.length - 1, Math.max(0, at + step));
  return EAGERNESS_ORDER[next] ?? stored;
}
