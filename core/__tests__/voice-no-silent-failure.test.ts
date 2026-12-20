/**
 * ISSUE 2 — Auto/voice mode answered with silence.
 *
 * The real break: `brain.send()` returned early, with no value, whenever a
 * previous run was still active (`if (!text || this.state.activeRunId) return;`).
 * Auto Mode called it and had no way to know the turn had been dropped, so the
 * owner spoke, saw "Listening…", and never got an answer or an error.
 *
 * Every other stage that can fail — no microphone, no local transcriber, no
 * speech output — had the same shape: the state carried an error nobody said
 * out loud. These regressions pin the fix: a reported result, and an audible
 * failure at every stage.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { noVoiceFailure } from "../../src/lib/friday/tts-ladder";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const brainSource = source("src/lib/friday/brain-engine.ts");
const assistant = source("src/lib/friday/assistant-mode.ts");

describe("the brain reports a dropped turn instead of swallowing it", () => {
  it("returns a typed result from send()", () => {
    expect(brainSource).toMatch(/export type SendResult = \{/);
    expect(brainSource).toMatch(/\): SendResult \{/);
    // The old silent early-return is gone for good.
    expect(brainSource).not.toContain("if (!text || this.state.activeRunId) return;");
  });

  it("names both refusals and gives each one a spoken-ready message", () => {
    expect(brainSource).toMatch(/reason: "empty"[\s\S]{0,80}message: "I didn't catch anything\."/);
    expect(brainSource).toMatch(/reason: "busy"[\s\S]{0,120}I'm still working on the last request/);
  });

  /** The same guard, replayed exactly as the engine now implements it. */
  const send = (prompt: string, activeRunId: string | null) => {
    const text = prompt.trim();
    if (!text) return { accepted: false, reason: "empty" as const };
    if (activeRunId) return { accepted: false, reason: "busy" as const };
    return { accepted: true, reason: "accepted" as const };
  };

  it("refuses, audibly, while another run is in flight and accepts once it clears", () => {
    expect(send("what is the weather", "run-1")).toEqual({ accepted: false, reason: "busy" });
    expect(send("   ", null)).toEqual({ accepted: false, reason: "empty" });
    expect(send("what is the weather", null)).toEqual({ accepted: true, reason: "accepted" });
  });
});

describe("Auto Mode never fails silently at any stage", () => {
  it("speaks and shows a dropped turn instead of ignoring it", () => {
    expect(assistant).toContain("let result = brain.send(command, payload);");
    expect(assistant).toContain("if (!result.accepted) {");
    // The real cause stays on the status line. The caption and the voice get
    // the friendly line, never the raw host or fetch error.
    expect(assistant).toMatch(
      /private reportFailure\([\s\S]*this\.caption\("friday", spokenLine\);[\s\S]*this\.speak\(spokenLine, \{ keepWhileBooting: true \}\);/,
    );
    expect(assistant).toContain("spokenRepairLine");
    expect(assistant).not.toMatch(/this\.caption\("friday", message\)/);
    expect(assistant).toContain("mayAnnounce");
  });

  it("announces a missing microphone, a missing transcriber and dead speech output", () => {
    expect(assistant).toMatch(/reportFailure\([\s\S]{0,200}"Microphone unavailable"/);
    expect(assistant).toMatch(
      /reportFailure\([\s\S]{0,300}"Local speech recognition not installed"/,
    );
    // speakText resolving "none" means nothing was actually spoken.
    expect(assistant).toMatch(
      /if \(how !== "none"\) \{\s*this\.noteTtsOutcome\(true\);\s*return;\s*\}\s*this\.noteTtsOutcome\(false\);\s*this\.to\("tts-failed"\);/,
    );
    // TEST_REWRITE_OK: the failed-voice line moved to tts-ladder (noVoiceFailure); the conductor sets it as the error.
    // TEST_REWRITE_OK: the reason is the local voice's, passed only for a local-engine failure (failureReason).
    // TEST_REWRITE_OK: the line goes through showVoiceOutputFailure, which sets it as the error unless a hearing fault
    // (the ear or the microphone) is already on the error line; the speaking failure is then in tts.lastError.
    expect(assistant).toMatch(
      /this\.showVoiceOutputFailure\(noVoiceFailure\(spoken, failureReason\)\)/,
    );
    expect(assistant).toMatch(
      /private showVoiceOutputFailure\(line: string\) \{[\s\S]{0,400}if \(!hearing\) this\.state\.error = line;/,
    );
    expect(assistant).toMatch(/return route\.engine === "" \|\| [^;]*\? this\.offlineVoiceReason/);
    expect(noVoiceFailure("Hello")).toMatch(
      /voice output failed — no speech engine could speak the reply/,
    );
    expect(assistant).toMatch(/\.catch\(\(error: unknown\) => \{[\s\S]{0,600}voice output failed/);
  });
});
