import { describe, expect, it } from "vitest";
import { EAR_LINES, namedEarLine, namedSpeakerLine } from "../../src/lib/friday/ear-lines";

describe("the named ear line (no 'my ears', always the engine, model, device and stage)", () => {
  it("names the engine, model, GPU precision and the load seconds", () => {
    expect(
      namedEarLine({
        engine: "faster-whisper",
        model: "large-v3-turbo",
        device: "cuda",
        computeType: "int8_float16",
        stage: "loading",
        stageSeconds: 12.4,
      }),
    ).toBe(
      "Speech-to-text: faster-whisper large-v3-turbo · GPU (int8_float16) — loading model 12 s",
    );
  });

  it("names what a load waits behind, and each stage in plain words", () => {
    expect(
      namedEarLine({
        engine: "faster-whisper",
        model: "small",
        device: "cpu",
        stage: "waiting-slot",
        waitingFor: "qwen3:8b warm",
      }),
    ).toContain("— waiting for qwen3:8b warm to finish loading");
    expect(namedEarLine({ engine: "faster-whisper", model: "small", stage: "starting" })).toContain(
      "— starting engine",
    );
    expect(namedEarLine({ engine: "faster-whisper", model: "small", stage: "ready" })).toMatch(
      /— ready$/,
    );
  });

  it("on the CPU after a card failure says why and since when, and a stand-in size says it is slow", () => {
    const line = namedEarLine({
      engine: "faster-whisper",
      model: "large-v3-turbo",
      device: "cpu",
      stage: "ready",
      cudaBlock: {
        at: "2026-12-21T01:07:00Z",
        cause: "the CUDA libraries did not load",
        kind: "cuda-libs",
      },
      substitute: { wanted: "small", used: "large-v3-turbo", why: "small not installed" },
    });
    expect(line).toContain("CPU because the CUDA libraries did not load (since 21 Dec)");
    expect(line).toContain("small not installed — large-v3-turbo on CPU (slow)");
  });

  it("has a Hinglish and a Hindi variant with the same facts", () => {
    const facts = {
      engine: "faster-whisper",
      model: "large-v3-turbo",
      device: "cuda",
      stage: "loading",
      stageSeconds: 12,
    };
    expect(namedEarLine(facts, "hinglish")).toBe(
      "Speech-to-text: faster-whisper large-v3-turbo, GPU — model load ho raha hai, 12 s",
    );
    expect(namedEarLine(facts, "hi")).toContain("बोली पहचान: faster-whisper large-v3-turbo, GPU");
  });

  it("says nothing while nothing is known", () => {
    expect(namedEarLine(null)).toBeNull();
    expect(namedEarLine({})).toBeNull();
  });

  it("names the speaking engine and where it runs", () => {
    expect(namedSpeakerLine({ engine: "supertonic" })).toBe(
      "Voice: FRIDAY Voice (Supertonic-3) · local",
    );
    expect(namedSpeakerLine({ engine: "gemini", voice: "Kore" })).toBe(
      "Voice: Gemini TTS Kore · cloud",
    );
    expect(namedSpeakerLine({ engine: "neural", voice: "hi-IN-SwaraNeural" })).toBe(
      "Voice: Edge neural voice hi-IN-SwaraNeural · online",
    );
    expect(namedSpeakerLine({ engine: "none" })).toBeNull();
  });

  it("no ear line in any language says 'kaan' or 'my ears' any more", () => {
    for (const row of Object.values(EAR_LINES)) {
      expect(row.en).not.toMatch(/my ears/i);
      expect(row.hinglish).not.toMatch(/\bkaan\b/i);
      expect(row.hi).not.toContain("कान");
    }
  });
});
