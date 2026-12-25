/**
 * Voice / Auto Mode upgrade contracts — existing engines, not a second stack.
 * Hardware (physical mic, live whisper, live edge-tts) is not claimed here.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { nextVoiceState } from "../../src/lib/friday/voice-state";
import { sttInitialPrompt, whisperLanguageArg } from "../../src/lib/friday/voice-stt";
import { shouldAttachTasksExtra } from "../../src/lib/friday/brain/tasks-observe";
import { commandNeedsApproval } from "../../src/lib/friday/brain/action-risk";
import { isContinuingCurrentGoal } from "../../src/lib/friday/brain/conversation-state";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("Hinglish STT language handling", () => {
  it("locks a declared English or Hindi, and keeps Auto and the Hinglish modes open", () => {
    // A declared language is the owner saying which one he speaks: Whisper is locked to it (the kernel still opens
    // the lock below its floor). Auto, mixed and Hinglish stay open for the per-utterance cue.
    expect(whisperLanguageArg("en-IN")).toBe("en");
    expect(whisperLanguageArg("en-US")).toBe("en");
    expect(whisperLanguageArg("en")).toBe("en");
    expect(whisperLanguageArg("hi-IN")).toBe("hi");
    expect(whisperLanguageArg("hi")).toBe("hi");
    expect(whisperLanguageArg("auto")).toBe("");
    expect(whisperLanguageArg("mixed")).toBe("");
    expect(whisperLanguageArg("")).toBe("");
    expect(whisperLanguageArg("hi-Latn")).toBe("");
    expect(whisperLanguageArg("hinglish-roman")).toBe("");
    expect(whisperLanguageArg("fr-FR")).toBe("fr");
  });

  it("gives Whisper a short vocabulary list, never instruction sentences, and no prompt on a locked turn", () => {
    const prompt = sttInitialPrompt({
      preference: "auto",
      topic: "working on login bug",
      vocab: ["Devendra", "FRIDAY", "Flow Studio"],
    });
    expect(prompt).toMatch(/^FRIDAY, Devendra, Flow Studio\./);
    expect(prompt).toMatch(/login bug/);
    expect(prompt).not.toMatch(/Hinglish|translate|Preserve|speaker often/i);
    expect(prompt.length).toBeLessThanOrEqual(360);
    // A declared English (Whisper locked en) or Hindi (the Hindi ear) turn gets no prompt at all.
    expect(sttInitialPrompt({ preference: "en-IN", topic: "login bug" })).toBe("");
    expect(sttInitialPrompt({ preference: "hi-IN", topic: "login bug" })).toBe("");
    // Hinglish keeps the vocabulary.
    expect(sttInitialPrompt({ preference: "hi-Latn" })).toBe("FRIDAY.");
  });

  it("passes initial_prompt and does not slice hi-IN down to a forced hi", () => {
    const stt = source("electron/stt.cjs");
    expect(stt).toContain("whisperLanguage");
    expect(stt).toContain("initial_prompt");
    expect(stt).not.toContain('String(req.language).slice(0, 5).split("-")[0]');
    expect(source("kernel/stt.py")).toContain("condition_on_previous_text");
    expect(source("kernel/stt.py")).toContain("--initial-prompt");
  });
});

describe("wake, barge-in, echo, and Auto Mode loop", () => {
  it("scores wake once during capture, then reuses a match at send", () => {
    const dictation = source("src/lib/friday/voice-stt.ts");
    expect(dictation).toContain("maybeEarlyWake");
    expect(dictation).toContain("onEarlyWake");
    expect(dictation).toContain("reused early");
    expect(dictation).toMatch(/private enqueue\(blob: Blob/);
    expect(dictation).toContain("queued — still transcribing the previous utterance");
    expect(source("src/lib/friday/assistant-mode.ts")).toContain("onEarlyWake:");
  });

  it("raises VAD while speaking instead of muting the gate", () => {
    const audio = source("src/lib/friday/voice-audio.ts");
    const assistant = source("src/lib/friday/assistant-mode.ts");
    expect(audio).toContain("setSpeakingGuard");
    expect(audio).toContain("input.speakingGuard ? 8 : 3");
    expect(audio).toContain("advanceVad");
    expect(assistant).toContain("voiceGate.setSpeakingGuard(true)");
    expect(assistant).toContain("voiceGate.setSpeakingGuard(false)");
    expect(assistant).not.toMatch(/pauseForSpeech\(\) \{\s*voiceGate\.duck\(true\)/);
    expect(assistant).toContain("recentlySpeaking()");
    expect(assistant).toContain("brain.stop()");
    expect(assistant).toContain("commandNeedsApproval(command, this.state.mode)");
  });

  it("returns SPEAKING → barge-in → listening without a second machine", () => {
    expect(nextVoiceState("SPEAKING", "barge-in")).toBe("INTERRUPTED");
    expect(nextVoiceState("INTERRUPTED", "vad-speech")).toBe("SPEECH_DETECTED");
    expect(nextVoiceState("THINKING", "error")).toBe("ERROR");
    expect(nextVoiceState("ERROR", "mic-opened")).toBe("LISTENING");
    expect(nextVoiceState("SPEAKING", "tts-failed")).toBe("LISTENING");
  });

  it("clears the speaking guard when Auto Mode stops", () => {
    expect(source("src/lib/friday/assistant-mode.ts")).toContain(
      "voiceGate.setSpeakingGuard(false)",
    );
    expect(source("src/lib/friday/voice-audio.ts")).toContain("this.speakingGuard = false");
  });

  it("captions typed user lines and resets Auto captions when chat is cleared", () => {
    const assistant = source("src/lib/friday/assistant-mode.ts");
    expect(assistant).toContain('if (message.role === "user") this.captionUserTurn(message.text)');
    expect(assistant).toContain('this.caption("user", text)');
    expect(assistant).toContain("pendingUserEcho");
    expect(assistant).toContain("adoptTranscript()");
    // What was spoken is tracked by message id, so a trimmed or replaced transcript never replays an old reply.
    expect(assistant).toContain("this.markSpoken(brain.getSnapshot().messages)");
    expect(assistant).toContain("private spokenIds = new Set<string>()");
    expect(assistant).not.toContain("spokenUpTo");
  });
});

describe("voice shares conversation, tasks, and approval with chat", () => {
  it("attaches the existing session digest on the voice dispatch path", () => {
    const assistant = source("src/lib/friday/assistant-mode.ts");
    const awareness = source("src/lib/friday/turn-awareness.ts");
    expect(assistant).toContain('turnAwarenessExtra(command, { kind: "voice" })');
    expect(assistant).toContain("brain.send(command, payload)");
    expect(awareness).toContain("VOICE SESSION");
    expect(awareness).toContain("shouldAttachTasksExtra(prompt)");
  });

  it("treats Hinglish follow-ups as the same goal and live tasks look", () => {
    expect(isContinuingCurrentGoal("Ab next kya?")).toBe(true);
    expect(isContinuingCurrentGoal("isko test karo")).toBe(true);
    expect(shouldAttachTasksExtra("Ab next kya?")).toBe(true);
    expect(shouldAttachTasksExtra("run npm test in the sandbox")).toBe(false);
  });

  it("keeps the shared approval policy on voice commands", () => {
    expect(commandNeedsApproval("delete the folder", "auto")).toBe(true);
    expect(commandNeedsApproval("what time is it", "auto")).toBe(false);
  });
});
