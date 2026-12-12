/**
 * The semantic end-of-turn decision, case by case. Two pure rules decide when the owner's turn is over: what a score
 * (or the lack of one) means, and what the quiet so far means. A full sentence closes early, an unfinished one waits,
 * a score that did not come never holds a finished sentence, speech never closes a turn, and only the hard cap ends a
 * monologue. No clock, microphone or model is used.
 */
import { describe, expect, it } from "vitest";

import {
  CONFIRMED_END_MS,
  TURN_CONFIRM_PROBABILITY,
  TURN_SCORE_ASK_MS,
} from "../../src/lib/friday/voice-session";
import { turnHoldAfterScore, turnHoldPlan } from "../../src/lib/friday/voice-stt";

const base = {
  hold: "idle" as const,
  speech: false,
  silenceMs: 700,
  capMs: 1480,
  canScore: true,
};

describe("what a score means", () => {
  it("below one half the turn is unfinished, from there to the confirm line it is done, above it is confirmed", () => {
    expect(turnHoldAfterScore(0.1)).toBe("extend");
    expect(turnHoldAfterScore(0.499)).toBe("extend");
    expect(turnHoldAfterScore(0.5)).toBe("done");
    expect(turnHoldAfterScore(TURN_CONFIRM_PROBABILITY - 0.01)).toBe("done");
    expect(turnHoldAfterScore(TURN_CONFIRM_PROBABILITY)).toBe("confirmed");
    expect(turnHoldAfterScore(1)).toBe("confirmed");
  });

  it("a score that did not come is judged by the words: finished closes, dangling waits", () => {
    for (const missing of [null, undefined, Number.NaN, "0.9", Infinity]) {
      expect(turnHoldAfterScore(missing, { text: "open chrome.", lang: "en" })).toBe("done");
      expect(turnHoldAfterScore(missing, { text: "open chrome and", lang: "en" })).toBe("extend");
      expect(turnHoldAfterScore(missing)).toBe("done");
    }
  });

  it("a yes or no answer to a question FRIDAY asked closes without waiting", () => {
    expect(turnHoldAfterScore(null, { text: "haan", expect: "yesno", lang: "hinglish" })).toBe(
      "done",
    );
  });
});

describe("what the quiet so far means", () => {
  it("asks the model once, after the ask time, and never inside the first quiet frames", () => {
    expect(turnHoldPlan({ ...base, quietMs: TURN_SCORE_ASK_MS - 1 }).ask).toBe(false);
    expect(turnHoldPlan({ ...base, quietMs: TURN_SCORE_ASK_MS }).ask).toBe(true);
    expect(turnHoldPlan({ ...base, hold: "scoring", quietMs: 400 }).ask).toBe(false);
    expect(turnHoldPlan({ ...base, hold: "done", quietMs: 400 }).ask).toBe(false);
  });

  it("never asks when no model can score, or after the cap, or on a turn that is already too long", () => {
    expect(turnHoldPlan({ ...base, canScore: false, quietMs: 500 }).ask).toBe(false);
    expect(turnHoldPlan({ ...base, quietMs: base.capMs }).ask).toBe(false);
    expect(turnHoldPlan({ ...base, quietMs: 500, tooLong: true }).ask).toBe(false);
  });

  it("a finished sentence closes at the plain silence, not before", () => {
    expect(turnHoldPlan({ ...base, hold: "done", quietMs: 699 }).close).toBe(false);
    expect(turnHoldPlan({ ...base, hold: "done", quietMs: 700 }).close).toBe(true);
  });

  it("a confirmed end closes early, but never inside a wait the words asked for", () => {
    expect(turnHoldPlan({ ...base, hold: "confirmed", quietMs: CONFIRMED_END_MS - 1 }).close).toBe(
      false,
    );
    expect(turnHoldPlan({ ...base, hold: "confirmed", quietMs: CONFIRMED_END_MS }).close).toBe(
      true,
    );
    const longWait = { ...base, hold: "confirmed" as const, silenceMs: 1600, capMs: 2400 };
    expect(turnHoldPlan({ ...longWait, quietMs: CONFIRMED_END_MS }).close).toBe(false);
    expect(turnHoldPlan({ ...longWait, quietMs: 1600 }).close).toBe(true);
  });

  it("an unfinished sentence waits to the cap, and a scoring model is not waited for past the silence", () => {
    expect(turnHoldPlan({ ...base, hold: "extend", quietMs: 1000 }).close).toBe(false);
    expect(turnHoldPlan({ ...base, hold: "extend", quietMs: base.capMs }).close).toBe(true);
    expect(turnHoldPlan({ ...base, hold: "scoring", quietMs: 700 }).close).toBe(true);
  });

  it("speech never closes a turn, and only the hard cap ends a long one", () => {
    expect(turnHoldPlan({ ...base, speech: true, quietMs: 5000 })).toEqual({
      ask: false,
      close: false,
    });
    expect(turnHoldPlan({ ...base, speech: true, quietMs: 0, tooLong: true }).close).toBe(true);
    expect(turnHoldPlan({ ...base, hold: "extend", quietMs: 10, tooLong: true }).close).toBe(true);
  });

  it("with the streaming ear the kernel verdict is the authority: no score, no early close", () => {
    const stream = { ...base, streamOwns: true, maxWaitMs: 2400 };
    expect(turnHoldPlan({ ...stream, hold: "confirmed", quietMs: 800 })).toEqual({
      ask: false,
      close: false,
    });
    expect(turnHoldPlan({ ...stream, quietMs: 2400 }).close).toBe(true);
  });
});
