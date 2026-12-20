/** Per-turn latency budget: fixed clock, no devices. First sound is judged against 800 ms and the biggest stage is named. */
import { describe, expect, it } from "vitest";
import {
  figureLine,
  figureNotUsed,
  LATENCY_BUDGET_MS,
  LatencyMonitor,
  StageClock,
  UNSTAMPED_STAGES,
  VOICE_STAGES,
  type VoiceStage,
} from "../../src/lib/friday/voice-engine/latency-monitor";

/** One turn with fixed stamps (ms); `llm` and `tts` shape the stages. */
function turn(
  monitor: LatencyMonitor,
  o: { eou: number; asr: number; llm: number; tts: number; lead?: number },
) {
  const clock = new StageClock(() => 0);
  let t = 1000;
  const mark = (stage: VoiceStage, add: number) => clock.mark(stage, (t += add));
  mark("micSpeechEnd", 0);
  mark("endpointConfirmed", o.eou);
  mark("sttFinalReceived", o.asr);
  mark("brainRequestStarted", 5);
  mark("brainFirstToken", o.llm);
  mark("ttsRequestStarted", o.lead ?? 5);
  mark("ttsFirstAudioReceived", o.tts);
  mark("playbackFirstSample", 20);
  return clock.finish(monitor);
}

describe("voice latency budget", () => {
  it("records the five budget stages from stamps, and none that did not happen", () => {
    const clock = new StageClock(() => 0);
    clock.mark("micSpeechEnd", 100);
    clock.mark("endpointConfirmed", 250);
    expect(clock.budgetTurn()).toEqual({ eou: 150 });
    clock.mark("sttFinalReceived", 330);
    clock.mark("brainRequestStarted", 340);
    clock.mark("brainFirstToken", 500);
    clock.mark("ttsRequestStarted", 505);
    clock.mark("ttsFirstAudioReceived", 585);
    clock.mark("playbackFirstSample", 600);
    expect(clock.budgetTurn()).toEqual({
      eou: 150,
      finalAsr: 80,
      llmFirstToken: 160,
      ttsFirstByte: 80,
      firstSound: 500,
    });
  });

  it("has no verdict before a turn is measured", () => {
    const v = new LatencyMonitor().budgetVerdict();
    expect(v).toMatchObject({
      verdict: "unmeasured",
      turns: 0,
      biggestStage: null,
      firstSound: null,
    });
    expect(v.budgetMs).toBe(LATENCY_BUDGET_MS);
    expect(LATENCY_BUDGET_MS).toBe(800);
  });

  it("says within budget and names the biggest stage", () => {
    const m = new LatencyMonitor();
    for (let i = 0; i < 5; i++) turn(m, { eou: 100, asr: 60, llm: 200, tts: 90 });
    const v = m.budgetVerdict();
    expect(v.verdict).toBe("within");
    expect(v.biggestStage).toBe("llmFirstToken");
    expect(v.firstSound?.p50).toBe(100 + 60 + 5 + 200 + 5 + 90 + 20);
  });

  it("says slow-tail when only the slow end breaks the budget, and over when typical turns do", () => {
    const m = new LatencyMonitor();
    for (let i = 0; i < 18; i++) turn(m, { eou: 100, asr: 60, llm: 200, tts: 90 });
    for (let i = 0; i < 2; i++) turn(m, { eou: 100, asr: 60, llm: 900, tts: 90 });
    expect(m.budgetVerdict().verdict).toBe("slow-tail");
    const slow = new LatencyMonitor();
    for (let i = 0; i < 5; i++) turn(slow, { eou: 500, asr: 100, llm: 400, tts: 200 });
    const v = slow.budgetVerdict();
    expect(v.verdict).toBe("over");
    expect(v.biggestStage).toBe("eou");
  });

  it("keeps a bounded window of the latest turns", () => {
    const m = new LatencyMonitor();
    for (let i = 0; i < 150; i++) turn(m, { eou: 100, asr: 60, llm: 200, tts: 90 });
    for (let i = 0; i < 100; i++) turn(m, { eou: 600, asr: 60, llm: 200, tts: 90 });
    const v = m.budgetVerdict();
    expect(v.turns).toBe(100);
    expect(v.stages.eou?.p50).toBe(600);
  });

  it("keeps the old durations output unchanged", () => {
    const clock = new StageClock(() => 0);
    clock.mark("micSpeechEnd", 1);
    clock.mark("endpointConfirmed", 2);
    expect(clock.durations()).toEqual({});
  });

  it("derives final-to-first-sound and a brain-inclusive end-to-first-sound from the stamps", () => {
    const clock = new StageClock(() => 0);
    clock.mark("micSpeechEnd", 1000);
    clock.mark("endpointConfirmed", 1400);
    clock.mark("sttFinalReceived", 1600);
    clock.mark("brainRequestStarted", 1610);
    clock.mark("brainFirstToken", 1900);
    clock.mark("firstClauseReady", 2300);
    clock.mark("playbackFirstSample", 2500);
    expect(clock.durations()).toEqual({
      brainFirstToken: 290,
      finalToFirstAudible: 900,
      endToFirstAudible: 1500,
      brainTokenToFirstAudible: 600,
      firstClauseToFirstAudible: 200,
    });
    // The old figure (first speakable clause to sound) leaves the brain out; the new ones include it.
    const d = clock.durations();
    expect(d["firstClauseToFirstAudible"] ?? Infinity).toBeLessThan(
      d["brainTokenToFirstAudible"] ?? 0,
    );
    expect(clock.budgetTurn().firstSound).toBe(1500);
  });

  it("declares the five blueprint stages, and the unstamped ones are never shown as a number", () => {
    for (const s of ["eagerStarted", "eagerResolved", "ackArmed", "ackAudible", "firstClauseReady"])
      expect(VOICE_STAGES).toContain(s);
    // ackAudible left the list when the instant acknowledgement started stamping it (assistant-mode.ts); wake, decode
    // and the early start left it when they were stamped where they happen. The list is empty now.
    expect([...UNSTAMPED_STAGES]).toEqual([]);
    const monitor = new LatencyMonitor();
    monitor.record("eagerOverlap", 250); // a stamped figure shows its real samples
    expect(figureNotUsed("eagerOverlap")).toBe(false);
    expect(figureNotUsed("ackArmedToAudible")).toBe(false);
    expect(figureNotUsed("wakeToFirstSound")).toBe(false);
    expect(figureLine("eagerOverlap", monitor)).toMatch(/^250 ms typical/);
    // A figure behind a switch that is off and has nothing measured says so, never "not used" and never a number.
    expect(figureLine("eagerOverlap", new LatencyMonitor(), { eagerTurn: false })).toBe(
      "off (Settings → Voice)",
    );
    expect(figureLine("ackArmedToAudible", new LatencyMonitor(), { instantAck: false })).toBe(
      "off (Settings → Voice)",
    );
    expect(figureLine("ackArmedToAudible", new LatencyMonitor())).toBe(
      "no finished turn measured yet",
    );
    expect(figureNotUsed("endToFirstAudible")).toBe(false);
    expect(figureLine("endToFirstAudible", new LatencyMonitor())).toBe(
      "no finished turn measured yet",
    );
  });

  it("a turn that stamps nothing new keeps the old figures only", () => {
    const m = new LatencyMonitor();
    turn(m, { eou: 100, asr: 60, llm: 200, tts: 90 });
    expect(m.summary("endToFirstAudible")?.p50).toBe(100 + 60 + 5 + 200 + 5 + 90 + 20);
    expect(m.summary("eagerOverlap")).toBeNull();
    expect(m.summary("ackArmedToAudible")).toBeNull();
    expect(m.budgetVerdict().firstSound?.p50).toBe(m.summary("endToFirstAudible")?.p50);
  });
});
