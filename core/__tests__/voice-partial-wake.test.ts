/**
 * Her name at the start of a partial line wakes her while the owner is still speaking (owner run of 2026-12-20: the
 * wake waited for the whole clip to be captured and decoded). The partial only wakes: it goes through the same wake
 * guard once per turn, never dispatches, never approves, and is never taken from her own voice. The final of that
 * turn is still judged by every gate; the early wake counts as heard for that one final only.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const win = globalThis as unknown as { window?: unknown; friday?: unknown };
win.window ??= globalThis;
for (const name of ["addEventListener", "removeEventListener"] as const) {
  (globalThis as unknown as Record<string, unknown>)[name] ??= () => undefined;
}
(globalThis as unknown as { document?: unknown }).document ??= {
  hidden: false,
  documentElement: { classList: { toggle: () => undefined } },
  addEventListener: () => undefined,
  hasFocus: () => true,
  head: { appendChild: () => undefined },
  getElementsByTagName: () => [{ appendChild: () => undefined }],
  createElement: () => ({ appendChild: () => undefined, setAttribute: () => undefined }),
  createTextNode: () => ({}),
};
let partial: (payload: { text: string }) => void = () => undefined;
win.friday = {
  onVoicePartial: (listener: typeof partial) => {
    partial = listener;
    return () => undefined;
  },
};

const { assistantMode } = await import("../../src/lib/friday/assistant-mode");
const { preferences } = await import("../../src/lib/friday/preferences");
const { voiceGate } = await import("../../src/lib/friday/voice-audio");
assistantMode.subscribe(() => undefined);

type Driver = {
  state: Record<string, unknown>;
  partialWake: (text: string, turnId: string, speechMs?: number | null) => void;
  handleHeard: (text: string) => void;
  dispatch: (command: string) => void;
  speak: (text: string) => void;
  emit: () => void;
  stopRecognition: () => void;
  startRecognition: () => void;
  spokenText: string;
  echoUntil: number;
  liveWakeAt: number;
  followUpUntil: number;
  awakeUntil: number;
  lastWakeAt: number;
  wakeAwaitingCommand: boolean;
  partialWakeSeen: unknown;
  lastReplyText: string;
  pendingHeard: unknown;
  lastHeardQuality: unknown;
};
const d = assistantMode as unknown as Driver;

let sent: string[] = [];
let spoken: string[] = [];

/** Speech frames that end now, so the gate has heard enough voice before a wake. */
function hearSpeech(ms = 360) {
  const end = performance.now();
  for (let t = end - ms; t <= end; t += 30) {
    voiceGate.wake.observe({ nowMs: t, level: 0.3, speech: true, speaking: false });
  }
}
const accepted = () => voiceGate.wake.snapshot().counters.accepted;

beforeEach(async () => {
  await preferences.hydrate();
  preferences.setVoice({ listenStyle: "always" });
  Object.assign(d.state, {
    mode: "auto",
    paused: false,
    muted: false,
    speaking: false,
    handsFree: false,
    micReady: true,
    awake: false,
    pending: null,
  });
  Object.assign(d, {
    spokenText: "",
    echoUntil: 0,
    liveWakeAt: 0,
    followUpUntil: 0,
    awakeUntil: 0,
    lastWakeAt: 0,
    wakeAwaitingCommand: false,
    partialWakeSeen: null,
    lastReplyText: "",
    pendingHeard: null,
    lastHeardQuality: null,
  });
  sent = [];
  spoken = [];
  d.dispatch = (command) => void sent.push(command);
  d.speak = (text) => void spoken.push(text);
  d.emit = () => undefined;
  d.stopRecognition = () => undefined;
  d.startRecognition = () => undefined;
  voiceGate.wake.release(performance.now());
  hearSpeech();
});

afterEach(() => {
  voiceGate.wake.release(performance.now());
});

describe("a partial that is no words", () => {
  it("a row of dots is not shown as his line", () => {
    d.state["interim"] = "";
    partial({ text: ". . . . . . ." });
    expect(d.state["interim"]).toBe("");
    partial({ text: "kal ka mausam" });
    expect(d.state["interim"]).toBe("kal ka mausam");
  });
});

describe("a leading name in a partial wakes her early", () => {
  it("wakes once per turn, in English, Hinglish and Hindi, and never dispatches", () => {
    const before = accepted();
    d.partialWake("Friday open the", "t1");
    d.partialWake("Friday open the calculator", "t1");
    expect(accepted()).toBe(before + 1);
    expect(d.state["awake"]).toBe(true);
    expect(sent).toEqual([]);
    expect(spoken).toEqual([]);
    for (const [line, turn] of [
      ["suno friday lights", "t2"],
      ["ऐ फ्राइडे", "t3"],
    ] as const) {
      voiceGate.wake.release(performance.now());
      hearSpeech();
      const was = accepted();
      d.partialWake(line, turn);
      expect(accepted(), line).toBe(was + 1);
    }
    expect(sent).toEqual([]);
  });

  it("a name in the middle of a partial does not wake", () => {
    const before = accepted();
    d.partialWake("I told him friday is busy", "t1");
    expect(accepted()).toBe(before);
    expect(d.state["awake"]).toBe(false);
  });

  it("her own voice never wakes her: not her last line, not while she is audible", () => {
    const before = accepted();
    d.spokenText = "Friday is ready when you are";
    d.state["speaking"] = true;
    d.partialWake("Friday is ready when you are", "t1");
    expect(accepted()).toBe(before);
    d.state["speaking"] = false;
    voiceGate.wake.speakStart(performance.now());
    d.partialWake("Friday open the calculator", "t2");
    expect(accepted()).toBe(before);
    voiceGate.wake.speakEnd(performance.now() - 10_000);
  });

  it("muted, paused or push-to-talk: no early wake", () => {
    const before = accepted();
    d.state["muted"] = true;
    d.partialWake("Friday open", "t1");
    d.state["muted"] = false;
    d.state["paused"] = true;
    d.partialWake("Friday open", "t2");
    d.state["paused"] = false;
    preferences.setVoice({ listenStyle: "push-to-talk" });
    d.partialWake("Friday open", "t3");
    expect(accepted()).toBe(before);
  });
});

describe("the final of the woken turn", () => {
  it("with the name: dispatched once, and the guard is not asked a second time", () => {
    d.partialWake("Friday open the", "t1");
    expect(d.state["awake"]).toBe(true);
    const after = accepted();
    d.handleHeard("Friday open the calculator");
    expect(sent).toEqual(["open the calculator"]);
    expect(accepted()).toBe(after);
  });

  it("without the name (the decoder dropped it): counts as heard for that turn only", () => {
    d.partialWake("Friday aaj ka", "t1");
    expect(d.state["awake"]).toBe(true);
    d.handleHeard("aaj ka mausam kaisa hai");
    expect(sent).toEqual(["aaj ka mausam kaisa hai"]);
    sent = [];
    d.awakeUntil = 0;
    d.followUpUntil = 0;
    d.handleHeard("usne bola ki kal mausam kharab rahega");
    expect(sent).toEqual([]);
  });

  it("an early wake whose own final never came does not carry over to the next turn", () => {
    d.partialWake("Friday open", "t1");
    expect(d.state["awake"]).toBe(true);
    // Turn t1's clip was dropped (empty or gated): no final took the wake. The next turn has no name in it.
    d.partialWake("usne bola ki kal", "t2");
    d.handleHeard("usne bola ki kal mausam kharab rahega");
    expect(sent).toEqual([]);
  });

  it("a leading 'Friday' that ends as a weekday line stays a weekday, not a command", () => {
    d.partialWake("Friday ko", "t1");
    expect(d.state["awake"]).toBe(true);
    d.handleHeard("friday ko meeting hai");
    expect(sent).toEqual([]);
  });

  it("a partial refused by the guard gives the final nothing", () => {
    voiceGate.wake.reportFalseWake(performance.now()); // cooldown
    d.partialWake("Friday open", "t1");
    expect(d.state["awake"]).toBe(false);
    d.handleHeard("open the calculator");
    expect(sent).toEqual([]);
  });
});
