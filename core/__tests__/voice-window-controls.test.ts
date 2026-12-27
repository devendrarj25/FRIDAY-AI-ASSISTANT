/**
 * The voice window's own controls: Stop answer while she thinks, a line typed there, and the caption box that grows for
 * what she shows and goes back with it. Driven with injected state: no microphone, no speech engine, no model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { brain } from "../../src/lib/friday/brain-engine";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { SpeechArbiter } from "../../src/lib/friday/voice-engine/speech-arbiter";
import { voiceGate } from "../../src/lib/friday/voice-audio";

type Driver = {
  state: Record<string, unknown>;
  arbiter: SpeechArbiter;
  cancelSpeech: () => void;
  resumeAfterSpeech: () => void;
  stopRecognition: () => void;
  emit: () => void;
};
const d = assistantMode as unknown as Driver;
const store = brain as unknown as { state: { activeRunId: string | null } };
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

const calls = { cancel: 0, resume: 0, closed: 0 };

beforeEach(async () => {
  await preferences.hydrate();
  autonomy.reset();
  Object.assign(d.state, {
    mode: "auto",
    paused: false,
    muted: false,
    speaking: false,
    voiceState: "LISTENING",
    expanded: false,
    display: null,
  });
  d.arbiter = new SpeechArbiter({ now: () => Date.now() });
  Object.assign(calls, { cancel: 0, resume: 0, closed: 0 });
  d.cancelSpeech = () => void (calls.cancel += 1);
  d.resumeAfterSpeech = () => void (calls.resume += 1);
  d.stopRecognition = () => void (calls.closed += 1);
  d.emit = () => undefined;
});
afterEach(() => {
  store.state.activeRunId = null;
  for (const name of ["cancelSpeech", "resumeAfterSpeech", "stopRecognition", "emit"] as const)
    delete (d as Partial<Driver>)[name];
  d.state["mode"] = "manual";
  d.state["voiceState"] = "OFF";
  autonomy.reset();
  vi.restoreAllMocks();
});

describe("Stop answer", () => {
  it("ends the answer she is thinking about, keeps the microphone open and leaves Thinking", () => {
    const release = vi.spyOn(voiceGate, "release");
    d.state["voiceState"] = "THINKING";
    expect(assistantMode.stopAnswer()).toBe(true);
    expect(calls).toEqual({ cancel: 1, resume: 1, closed: 0 });
    expect(release).not.toHaveBeenCalled();
    expect(d.state["voiceState"]).toBe("LISTENING");
    expect(d.state["paused"]).toBe(false);
  });

  it("does nothing when nothing is being answered, or outside Auto", () => {
    expect(assistantMode.stopAnswer()).toBe(false);
    d.state["mode"] = "manual";
    d.state["voiceState"] = "THINKING";
    expect(assistantMode.stopAnswer()).toBe(false);
    expect(calls.cancel).toBe(0);
  });
});

describe("a line typed in the voice window", () => {
  it("counts as a turn of the voice window while the Brain works on it", () => {
    store.state.activeRunId = "run-1";
    assistantMode.noteTypedTurn("kal ka plan batao");
    expect(d.state["voiceState"]).toBe("THINKING");
    expect(calls.closed).toBe(0);
  });

  it("leaves her listening when the line was answered on the spot, and does nothing in Chat or under Stop everything", () => {
    assistantMode.noteTypedTurn("turn off rule 3");
    expect(d.state["voiceState"]).toBe("LISTENING");
    store.state.activeRunId = "run-1";
    d.state["mode"] = "manual";
    assistantMode.noteTypedTurn("hello");
    expect(d.state["voiceState"]).toBe("LISTENING");
    d.state["mode"] = "auto";
    autonomy.stopEverything();
    assistantMode.noteTypedTurn("hello");
    expect(d.state["voiceState"]).not.toBe("THINKING");
  });
});

describe("the caption box that grows for what she shows", () => {
  const code = { kind: "code", code: "npm ci" } as const;
  it("goes back when that is dismissed, or a plain line comes", () => {
    assistantMode.show(code);
    expect(d.state["expanded"]).toBe(true);
    assistantMode.clearDisplay();
    expect(d.state["expanded"]).toBe(false);
    assistantMode.show(code);
    assistantMode.show({ kind: "text", text: "Done." });
    expect(d.state["expanded"]).toBe(false);
  });

  it("stays as the owner set it: his own Expanded is not closed, his Compact wins until she shows something new", () => {
    assistantMode.setExpanded(true);
    assistantMode.show(code);
    assistantMode.clearDisplay();
    expect(d.state["expanded"]).toBe(true);
    assistantMode.setExpanded(false);
    assistantMode.show(code);
    assistantMode.setExpanded(false);
    expect(d.state["expanded"]).toBe(false);
    assistantMode.show(code);
    expect(d.state["expanded"]).toBe(true);
  });
});
