import { describe, expect, it } from "vitest";
import { suppressSelfVoice } from "../../src/lib/friday/voice-audio";
import { speakerDecision, type SpeakerVerdict } from "../../src/lib/friday/voice-session";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const voiceprint = require("../../electron/voiceprint.cjs") as Record<string, unknown> & {
  save: (vector: number[]) => Promise<{ ok: boolean }>;
  clear: () => { enrolled: boolean };
};

describe("speaker score and self-voice", () => {
  it("no verdict ever approves an action, and FRIDAY's own voice is dropped", async () => {
    for (const verdict of [
      "owner",
      "other",
      "herself",
      "unsure",
      null,
    ] as (SpeakerVerdict | null)[])
      for (const sensitive of [true, false])
        expect(speakerDecision({ verdict, enrolled: true, sensitive }).execute).toBe(false);
    // the store holds the print and judges nobody: there is one scorer (kernel/voice_enroll.py)
    expect(voiceprint["score"]).toBeUndefined();
    expect((await voiceprint.save([1])).ok).toBe(false);
    expect(voiceprint.clear().enrolled).toBe(false);
    expect(suppressSelfVoice({ mic: [1, 0], playback: [1, 0], speaking: true })).toEqual({
      keep: false,
      reason: "self-voice",
    });
    expect(suppressSelfVoice({ mic: [1, 0], playback: [0, 1], speaking: true }).reason).toBe(
      "owner",
    );
    expect(suppressSelfVoice({ mic: [1, 0], playback: [1, 0], speaking: false }).reason).toBe(
      "quiet",
    );
  });
});
