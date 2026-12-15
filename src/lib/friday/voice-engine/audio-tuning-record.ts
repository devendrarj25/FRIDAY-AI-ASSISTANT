/**
 * FRIDAY · the stored tuning record (`voice.audioTuning`): its shape, defaults and cleaning. It is apart from the
 * tuner so the preferences store (read on the first screen) does not load the tuning loop.
 */
import tuning from "../../../../config/voice-audio-tuning.json";

const SIZE_STEPS = tuning.tuner.sizeSteps;
const WAIT_STEPS = tuning.tuner.waitSteps;

export const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export type TuningMeasured = {
  decodes: number;
  decodeMsP50: number | null;
  rtfP50: number | null;
  firstPartialMsP50: number | null;
  endWaitMsP50: number | null;
  turns: number;
  falseCutRate: number | null;
};

export const TUNING_NOTES_MAX = 8;

/** One line of what FRIDAY changed by itself and why; `at` is a time in ms from the caller's clock. */
export type TuningNote = { what: string; text: string; at: number };

/** `voice.audioTuning` (shape version 1): decisions only, never samples. */
export type AudioTuning = {
  v: 1;
  /** Ear size relative to what Auto plans: -2 to +1. Only read while the ear size is Auto and tuning is not frozen. */
  sizeStep: number;
  /** End-of-speech wait relative to the stored one: -1 (sooner) to +1 (later). */
  waitStep: number;
  /** The room was loud enough at the last probe for a clean-up copy (with hysteresis). */
  noisyRoom: boolean;
  /** The room's noise floor at the last session end, 0 to 1 (RMS), or null when none was heard. */
  roomFloor: number | null;
  /** The last measured figures, or null when none. */
  measured: TuningMeasured | null;
  /** The last plan FRIDAY recorded (every choice with its reason as one line) and when. */
  plan: { line: string; at: number } | null;
  notes: TuningNote[];
};

export const DEFAULT_AUDIO_TUNING: Readonly<AudioTuning> = Object.freeze({
  v: 1,
  sizeStep: 0,
  waitStep: 0,
  noisyRoom: false,
  roomFloor: null,
  measured: null,
  plan: null,
  notes: [],
});

export const wholeIn = (value: unknown, min: number, max: number, fallback: number): number =>
  finite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export const orNull = (value: unknown, max: number): number | null =>
  finite(value) && value >= 0 ? Math.min(max, Math.round(value * 100) / 100) : null;

function sanitizeMeasured(input: unknown): TuningMeasured | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const src = input as { [K in keyof TuningMeasured]?: unknown };
  return {
    decodes: wholeIn(src.decodes, 0, 1000, 0),
    decodeMsP50: orNull(src.decodeMsP50, 600_000),
    rtfP50: orNull(src.rtfP50, 1000),
    firstPartialMsP50: orNull(src.firstPartialMsP50, 600_000),
    endWaitMsP50: orNull(src.endWaitMsP50, 600_000),
    turns: wholeIn(src.turns, 0, 1000, 0),
    falseCutRate: orNull(src.falseCutRate, 1),
  };
}

function sanitizePlanRecord(input: unknown): AudioTuning["plan"] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const src = input as { line?: unknown; at?: unknown };
  if (typeof src.line !== "string" || !src.line || !finite(src.at)) return null;
  return { line: src.line.slice(0, 400), at: Math.round(src.at) };
}

/** A missing, partial or hand-edited `voice.audioTuning` reads the defaults; steps clamp to their range. */
export function sanitizeAudioTuning(input: unknown): AudioTuning {
  const src = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as {
    [K in keyof AudioTuning]?: unknown;
  };
  const notes = Array.isArray(src.notes)
    ? src.notes.flatMap((row): TuningNote[] => {
        if (!row || typeof row !== "object") return [];
        const r = row as { what?: unknown; text?: unknown; at?: unknown };
        if (typeof r.what !== "string" || typeof r.text !== "string" || !finite(r.at)) return [];
        return [{ what: r.what.slice(0, 24), text: r.text.slice(0, 240), at: Math.round(r.at) }];
      })
    : [];
  return {
    v: 1,
    sizeStep: wholeIn(src.sizeStep, SIZE_STEPS.min, SIZE_STEPS.max, 0),
    waitStep: wholeIn(src.waitStep, WAIT_STEPS.min, WAIT_STEPS.max, 0),
    noisyRoom: src.noisyRoom === true,
    roomFloor: orNull(src.roomFloor, 1),
    measured: sanitizeMeasured(src.measured),
    plan: sanitizePlanRecord(src.plan),
    notes: notes.slice(-TUNING_NOTES_MAX),
  };
}
