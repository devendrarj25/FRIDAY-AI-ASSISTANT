/**
 * The measured-latency tuning loop: a step needs several evaluations in a row, a dead band keeps it from flapping,
 * every change starts a cool-down, a frozen loop never moves, and only decisions are stored. Fake samples, no clock.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  applyTuneStep,
  DEFAULT_AUDIO_TUNING,
  LatencyTuner,
  median,
  NOISY_ENTER,
  NOISY_LEAVE,
  noisyRoomNext,
  sanitizeAudioTuning,
  steppedEagerness,
  steppedSize,
  TUNER_LIMITS,
  TUNING_NOTES_MAX,
  type TuneContext,
} from "../../src/lib/friday/voice-engine/latency-tuner";

const open = (patch: Partial<TuneContext> = {}): TuneContext => ({
  frozen: false,
  sizeStep: 0,
  waitStep: 0,
  canSize: () => true,
  canWait: () => true,
  ...patch,
});

const slow = { decodeMs: 2400, audioMs: 3000 };
const fast = { decodeMs: 200, audioMs: 3000 };
const mid = { decodeMs: 900, audioMs: 3000 };

function feed(tuner: LatencyTuner, sample: { decodeMs: number; audioMs: number }, n: number) {
  const steps = [];
  for (let i = 0; i < n; i += 1) {
    const step = tuner.noteDecode(sample);
    if (step) steps.push(step);
  }
  return steps;
}

describe("the limits come from the one config file the script also reads", () => {
  it("matches config/voice-audio-tuning.json", () => {
    const json = JSON.parse(
      readFileSync(
        path.resolve(import.meta.dirname, "../../config/voice-audio-tuning.json"),
        "utf8",
      ),
    );
    expect(TUNER_LIMITS).toEqual(json.tuner);
    expect(NOISY_ENTER).toBe(json.room.noisyEnter);
    expect(NOISY_LEAVE).toBe(json.room.noisyLeave);
    expect(NOISY_LEAVE).toBeLessThan(NOISY_ENTER);
  });
});

describe("ear size from the decode speed", () => {
  it("does nothing before enough decodes, then steps down after several slow evaluations in a row", () => {
    const tuner = new LatencyTuner(() => open());
    expect(feed(tuner, slow, TUNER_LIMITS.minDecodes + TUNER_LIMITS.slowRunsToStep - 2)).toEqual(
      [],
    );
    const steps = feed(tuner, slow, 1);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ kind: "ear-size", delta: -1 });
    expect(steps[0]?.reason).toContain("smaller");
  });

  it("reads the real-time factor as well as the wait", () => {
    const tuner = new LatencyTuner(() => open());
    // 1000 ms decode of 1000 ms speech: a short wait, but not faster than the owner talks
    const steps = feed(tuner, { decodeMs: 1000, audioMs: 1000 }, 20);
    expect(steps[0]).toMatchObject({ kind: "ear-size", delta: -1 });
  });

  it("holds inside the dead band, however long it lasts", () => {
    const tuner = new LatencyTuner(() => open({ sizeStep: -1 }));
    expect(feed(tuner, mid, 60)).toEqual([]);
  });

  it("starts a cool-down after a step and drops the samples of the old size", () => {
    const tuner = new LatencyTuner(() => open());
    const first = feed(tuner, slow, TUNER_LIMITS.minDecodes + TUNER_LIMITS.slowRunsToStep - 1);
    expect(first).toHaveLength(1);
    expect(tuner.measured().decodes).toBe(0);
    // the cool-down, then the evaluations needed again: no second step until the very last one
    expect(feed(tuner, slow, TUNER_LIMITS.cooldown + TUNER_LIMITS.slowRunsToStep - 1)).toEqual([]);
    expect(feed(tuner, slow, 1)).toHaveLength(1);
  });

  it("steps back up only after a step down, only on a long fast run", () => {
    const neverDown = new LatencyTuner(() => open({ sizeStep: 0 }));
    expect(feed(neverDown, fast, 60)).toEqual([]);
    const down = new LatencyTuner(() => open({ sizeStep: -1 }));
    const steps = feed(down, fast, TUNER_LIMITS.minDecodes + TUNER_LIMITS.fastRunsToStep);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ kind: "ear-size", delta: 1 });
  });

  it("a slow sample inside a fast run resets the run, so it never steps up on a flicker", () => {
    const tuner = new LatencyTuner(() => open({ sizeStep: -1 }));
    const steps = [];
    for (let round = 0; round < 6; round += 1) {
      steps.push(...feed(tuner, fast, 6), ...feed(tuner, mid, 6));
    }
    expect(steps).toEqual([]);
  });

  it("never moves when frozen, or when there is no size to move to", () => {
    expect(feed(new LatencyTuner(() => open({ frozen: true })), slow, 40)).toEqual([]);
    expect(feed(new LatencyTuner(() => open({ canSize: () => false })), slow, 40)).toEqual([]);
  });

  it("ignores a sample that is not a positive number", () => {
    const tuner = new LatencyTuner(() => open());
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(tuner.noteDecode({ decodeMs: bad, audioMs: 1000 })).toBeNull();
    }
    expect(tuner.measured().decodes).toBe(0);
  });
});

describe("the end-of-speech wait from early closes", () => {
  const turn = (falseCut: boolean, endWaitMs = 600) => ({ falseCut, endWaitMs });

  it("waits longer after a run of turns closed too early", () => {
    const tuner = new LatencyTuner(() => open());
    const steps = [];
    for (let i = 0; i < TUNER_LIMITS.minTurns; i += 1) {
      const step = tuner.noteTurn(turn(i % 3 === 0));
      if (step) steps.push(step);
    }
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ kind: "end-wait", delta: 1 });
  });

  it("does not move on clean turns, and not before enough turns", () => {
    const tuner = new LatencyTuner(() => open());
    for (let i = 0; i < TUNER_LIMITS.minTurns - 1; i += 1)
      expect(tuner.noteTurn(turn(true))).toBeNull();
    expect(new LatencyTuner(() => open()).noteTurn(turn(false))).toBeNull();
  });

  it("brings a raised wait back after a calm run and shortens it only after a long clean run with a long wait", () => {
    const back = new LatencyTuner(() => open({ waitStep: 1 }));
    const steps = [];
    for (let i = 0; i < TUNER_LIMITS.calmTurns; i += 1) {
      const step = back.noteTurn(turn(false, 300));
      if (step) steps.push(step);
    }
    expect(steps[0]).toMatchObject({ kind: "end-wait", delta: -1 });

    const sooner = new LatencyTuner(() => open({ waitStep: 0 }));
    const s2 = [];
    for (let i = 0; i < TUNER_LIMITS.eagerTurns; i += 1) {
      const step = sooner.noteTurn(turn(false, 1200));
      if (step) s2.push(step);
    }
    expect(s2[0]).toMatchObject({ kind: "end-wait", delta: -1 });

    const short = new LatencyTuner(() => open({ waitStep: 0 }));
    for (let i = 0; i < TUNER_LIMITS.eagerTurns + 5; i += 1) {
      expect(short.noteTurn(turn(false, 300))).toBeNull();
    }
  });

  it("is frozen by the owner", () => {
    const tuner = new LatencyTuner(() => open({ frozen: true }));
    for (let i = 0; i < 40; i += 1) expect(tuner.noteTurn(turn(true))).toBeNull();
  });
});

describe("the figures", () => {
  it("reports medians and null for what was not measured", () => {
    const tuner = new LatencyTuner(() => open());
    expect(tuner.measured()).toMatchObject({
      decodes: 0,
      decodeMsP50: null,
      rtfP50: null,
      firstPartialMsP50: null,
      falseCutRate: null,
    });
    tuner.noteDecode({ decodeMs: 300, audioMs: 1000 });
    tuner.noteDecode({ decodeMs: 500, audioMs: null });
    tuner.noteFirstPartial(250);
    tuner.noteFirstPartial(-3);
    tuner.noteTurn({ endWaitMs: 700, falseCut: true });
    const m = tuner.measured();
    expect(m.decodes).toBe(2);
    expect(m.rtfP50).toBe(0.3);
    expect(m.firstPartialMsP50).toBe(250);
    expect(m.falseCutRate).toBe(1);
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
  });
});

describe("the stored record", () => {
  it("is the default for anything unreadable and clamps hand edits", () => {
    for (const bad of [undefined, null, "x", 4, []]) {
      expect(sanitizeAudioTuning(bad)).toEqual(DEFAULT_AUDIO_TUNING);
    }
    const t = sanitizeAudioTuning({
      sizeStep: 9,
      waitStep: -9,
      noisyRoom: "yes",
      roomFloor: 5,
      measured: { decodes: -2, decodeMsP50: "x" },
      plan: { line: "", at: 1 },
      notes: [{ what: "a", text: "b", at: 1 }, { what: 3 }, null],
    });
    expect(t.sizeStep).toBe(1);
    expect(t.waitStep).toBe(-1);
    expect(t.noisyRoom).toBe(false);
    expect(t.roomFloor).toBe(1);
    expect(t.measured?.decodes).toBe(0);
    expect(t.measured?.decodeMsP50).toBeNull();
    expect(t.plan).toBeNull();
    expect(t.notes).toEqual([{ what: "a", text: "b", at: 1 }]);
  });

  it("applies a step within its range and keeps only the last notes", () => {
    let record = DEFAULT_AUDIO_TUNING as ReturnType<typeof sanitizeAudioTuning>;
    for (let i = 0; i < 12; i += 1) {
      record = applyTuneStep(record, { kind: "ear-size", delta: -1, reason: `r${i}` }, 1000 + i);
    }
    expect(record.sizeStep).toBe(TUNER_LIMITS.sizeSteps.min);
    expect(record.notes).toHaveLength(TUNING_NOTES_MAX);
    expect(record.notes.at(-1)?.at).toBe(1011);
    const wait = applyTuneStep(
      DEFAULT_AUDIO_TUNING,
      { kind: "end-wait", delta: 1, reason: "x" },
      5,
    );
    expect(wait.waitStep).toBe(1);
    expect(wait.sizeStep).toBe(0);
  });
});

describe("hysteresis for the room", () => {
  it("enters at the high mark, leaves below the low mark and holds in between", () => {
    expect(noisyRoomNext(false, NOISY_ENTER - 0.001)).toBe(false);
    expect(noisyRoomNext(false, NOISY_ENTER)).toBe(true);
    expect(noisyRoomNext(true, (NOISY_ENTER + NOISY_LEAVE) / 2)).toBe(true);
    expect(noisyRoomNext(true, NOISY_LEAVE - 0.001)).toBe(false);
    expect(noisyRoomNext(true, null)).toBe(true);
    expect(noisyRoomNext(false, Number.NaN)).toBe(false);
  });
});

describe("walking the sizes", () => {
  const usable = (list: string[]) => (size: string) => list.includes(size);
  it("steps over the sizes that are installed, never to one that is not", () => {
    const u = usable(["tiny", "base", "small"]);
    expect(steppedSize("small", 0, u)).toBe("small");
    expect(steppedSize("small", -1, u)).toBe("base");
    expect(steppedSize("small", -2, u)).toBe("tiny");
    expect(steppedSize("small", -5, u)).toBe("tiny");
    expect(steppedSize("small", 1, u)).toBe("small");
    expect(steppedSize("small", -1, usable(["tiny"]))).toBe("tiny");
    expect(steppedSize("small", -1, usable([]))).toBe("small");
    expect(steppedSize("odd", -1, u)).toBe("odd");
  });
  it("steps back up toward the plan", () => {
    const u = usable(["tiny", "base", "small", "medium"]);
    expect(steppedSize("base", 1, u)).toBe("small");
  });
  it("moves the wait one word at a time and stays inside the three", () => {
    expect(steppedEagerness("normal", 1)).toBe("patient");
    expect(steppedEagerness("normal", -1)).toBe("eager");
    expect(steppedEagerness("patient", 1)).toBe("patient");
    expect(steppedEagerness("eager", -1)).toBe("eager");
  });
});
