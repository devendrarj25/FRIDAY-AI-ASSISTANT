/**
 * The ear's failures are told in measured words and healed by the right step: a speech model that is on this PC but
 * did not answer plans a worker restart (not a weights audit that changes nothing), missing files stay missing, the
 * repair outcome line carries the measured reason, a microphone fault is kept apart from a speech fault, and a missing
 * or busy microphone retries with a growing, capped delay. Pure functions: no Python, no microphone, no Windows.
 */
import { describe, expect, it } from "vitest";
import { liveDefects } from "../../src/lib/friday/voice-readiness";
import { repairOutcomeLine } from "../../src/lib/friday/voice-selfcheck";
import { failureCause, recoveryDelayMs } from "../../src/lib/friday/voice-recovery";
import { healFault } from "../../src/lib/friday/voice-heal";

const facts = (sttError: string | null, micError: string | null = null) => ({
  micReady: true,
  micError,
  sttReady: false,
  sttError,
  ttsEngine: "windows",
  ttsError: null,
});

describe("a speech model that did not answer restarts the worker", () => {
  const answerless = [
    "speech model not verified",
    "The speech model is not loaded yet; it loads when listening starts.",
    "The speech model is still loading (95 s). The first start on this PC can take a few minutes.",
    "The speech engine is loading (4 s).",
  ];
  for (const text of answerless) {
    it(`"${text.slice(0, 48)}" plans the stt-worker step`, () => {
      const [defect] = liveDefects(facts(text));
      expect(defect).toMatchObject({ step: "stt-worker", fault: "stt-engine-crash" });
    });
  }

  it("missing files stay missing and keep the weights and install steps", () => {
    for (const text of [
      "The speech model is not installed on this PC.",
      "The speech model download failed (offline).",
      "speech model checksum does not match",
    ]) {
      const [defect] = liveDefects(facts(text));
      expect(defect?.step).not.toBe("stt-worker");
    }
  });

  it("the plain class of 'speech model not verified' is still the weights class", () => {
    expect(healFault("speech model not verified")).toBe("stt-model-missing");
  });
});

describe("the repair outcome line carries the measured reason", () => {
  const steps = [
    { label: "voice engine", ok: true, skipped: false, error: "" },
    { label: "speech worker", ok: false, skipped: false, error: "" },
  ];
  const after = [{ label: "speech recognition", detail: "", fixable: true }];
  it("says it in every register when the repair did not fix it", () => {
    const measured = "The speech model is still loading (140 s).";
    for (const register of ["en", "hinglish", "hi"] as const) {
      const line = repairOutcomeLine({ steps, after, fixed: false }, register, measured);
      expect(line).toContain("still loading (140 s)");
    }
  });
  it("does not repeat a reason the blocked step already gave", () => {
    const line = repairOutcomeLine(
      {
        steps: [{ label: "speech worker", ok: false, skipped: false, error: "could not load" }],
        after,
        fixed: false,
      },
      "en",
      "could not load",
    );
    expect(line.match(/could not load/g)).toHaveLength(1);
  });
  it("adds nothing when no reason was measured", () => {
    expect(repairOutcomeLine({ steps, after, fixed: false }, "en")).toBe(
      "Still blocked: speech worker. Done and checked: voice engine.",
    );
  });
});

describe("a missing or busy microphone is told plainly and retried with a growing, capped delay", () => {
  const table: Array<[string, string]> = [
    ["No working microphone was found.", "device"],
    ["no audio input device", "device"],
    ["The microphone is busy: another app is holding it.", "busy"],
    ["The microphone is in exclusive use by another program.", "exclusive"],
    ["Microphone permission was refused.", "permission"],
    ["The speech engine is not installed (Python 3.14 has no wheel).", "install"],
    ["The speech model could not load.", "model-failed"],
  ];
  for (const [text, cause] of table) {
    it(`"${text.slice(0, 40)}" is the ${cause} cause`, () => {
      expect(failureCause(text)).toBe(cause);
    });
  }
  it("the delay grows with each attempt and never exceeds its cap", () => {
    const delays = Array.from({ length: 30 }, (_, attempt) => recoveryDelayMs(attempt));
    for (let i = 1; i < delays.length; i += 1)
      expect(delays[i]).toBeGreaterThanOrEqual(delays[i - 1]!);
    expect(delays[0]).toBeGreaterThanOrEqual(0);
    expect(delays[5]).toBeGreaterThan(0);
    expect(Math.max(...delays)).toBeLessThanOrEqual(60_000);
    expect(delays.at(-1)).toBe(delays.at(-2));
  });
});
