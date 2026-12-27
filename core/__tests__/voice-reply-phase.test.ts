/**
 * One reply is one speaking phase, and a call holds listening only as long as it lasts. The real Auto controller with a
 * recorded speaker library and a fake clock: no microphone, no speaker, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

type Hooks = { onStart?: () => void; onEnd?: () => void };
const speaker = vi.hoisted(() => ({
  spoken: [] as string[],
  made: [] as string[],
  /** Everything the voice was asked to make, in that order. */
  asked: [] as string[],
  play: null as null | ((text: string, hooks: Hooks) => Promise<"neural" | "none">),
}));

vi.mock("../../src/lib/friday/voice-library", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  duckSpeech: () => undefined,
  stopSpeaking: () => undefined,
  prefetchSpeech: (text: string) => {
    speaker.made.push(text);
    speaker.asked.push(text);
  },
  speakText: (text: string, _tuning: unknown, hooks: Hooks) => {
    speaker.spoken.push(text);
    speaker.asked.push(text);
    return speaker.play!(text, hooks);
  },
}));

import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { brain } from "../../src/lib/friday/brain-engine";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import { noteStreamRunning } from "../../src/lib/friday/voice-engine/stream-session";
import { SpeechArbiter } from "../../src/lib/friday/voice-engine/speech-arbiter";

type Driver = {
  state: {
    mode: string;
    paused: boolean;
    muted: boolean;
    speaking: boolean;
    handsFree: boolean;
    voiceState: string;
    status: string;
    pending: unknown;
  };
  arbiter: SpeechArbiter;
  draining: boolean;
  voicedChars: number;
  callHold: boolean;
  callHoldLifted: boolean;
  callTimer: unknown;
  liveWords: { isActive: () => boolean; stop: () => void } | null;
  lastSttFacts: { device?: string } | null;
  dictation: { typicalDecodeMs: number | null; active: boolean } | null;
  to: (event: string) => boolean;
  drainSpeech: () => Promise<void>;
  startRecognition: () => void;
  stopRecognition: () => void;
  startLiveWords: () => void;
  stopLiveWords: () => void;
  liveWordsUseful: () => boolean;
  echoCleanSourceNow: () => boolean;
  refreshMeeting: () => Promise<void>;
  cancelSpeech: () => void;
  emit: () => void;
};
const d = assistantMode as unknown as Driver;
const real = {
  start: d.startRecognition,
  stop: d.stopRecognition,
  emit: d.emit,
  dictation: d.dictation,
};
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

const events: string[] = [];
const guard: { on: boolean; at: number }[] = [];
let meeting = false;
let asked = 0;
let starts = 0;
let stops = 0;

beforeEach(async () => {
  await preferences.hydrate();
  autonomy.reset();
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  events.length = 0;
  guard.length = 0;
  speaker.spoken.length = 0;
  speaker.made.length = 0;
  speaker.asked.length = 0;
  meeting = false;
  asked = 0;
  starts = 0;
  stops = 0;
  noteStreamRunning(false);
  Object.assign(d.state, {
    mode: "auto",
    paused: false,
    muted: false,
    speaking: false,
    handsFree: false,
    pending: null,
    voiceState: "THINKING",
  });
  d.arbiter = new SpeechArbiter({ now: () => Date.now() });
  d.draining = false;
  d.voicedChars = 0;
  d.callHold = false;
  d.callHoldLifted = false;
  d.startRecognition = () => void (starts += 1);
  d.stopRecognition = () => void (stops += 1);
  d.emit = () => undefined;
  const to = Object.getPrototypeOf(d).to as (event: string) => boolean;
  d.to = function (this: Driver, event: string) {
    const done = to.call(this, event);
    if (done && event.startsWith("tts-")) events.push(`${event}@${Date.now() - 1_700_000_000_000}`);
    return done;
  };
  vi.spyOn(voiceGate, "setSpeakingGuard").mockImplementation((on) => {
    guard.push({ on, at: Date.now() - 1_700_000_000_000 });
  });
  vi.stubGlobal("friday", {
    meetingStatus: async () => {
      asked += 1;
      return { ok: true, meeting, app: "Browser", names: [] };
    },
  });
  // Every clause sounds for a second after 100 ms of making.
  speaker.play = async (_text, hooks) => {
    await new Promise((done) => setTimeout(done, 100));
    hooks.onStart?.();
    await new Promise((done) => setTimeout(done, 1000));
    hooks.onEnd?.();
    return "neural";
  };
});

afterEach(() => {
  d.state.mode = "manual";
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  d.startRecognition = real.start;
  d.stopRecognition = real.stop;
  d.emit = real.emit;
  d.dictation = real.dictation;
  delete (d as { to?: unknown }).to;
  noteStreamRunning(false);
});

const queue = (...lines: string[]) => {
  for (const text of lines) d.arbiter.enqueue({ text, priority: "direct" });
  void d.drainSpeech();
};

describe("one reply is one speaking phase", () => {
  it("three clauses: one start, one end, and the echo guard never drops in between", async () => {
    queue("Ho gaya.", "Aapka project poora ho gaya.", "Aur kuch karna hai?");
    await vi.advanceTimersByTimeAsync(5000);
    expect(speaker.spoken).toHaveLength(3);
    expect(events).toEqual(["tts-start@100", "tts-end@3300"]);
    // Up at the first sound, down once: 300 ms after the last one.
    expect(guard.filter((g) => !g.on)).toEqual([{ on: false, at: 3600 }]);
    expect(guard[0]).toEqual({ on: true, at: 100 });
    expect(d.state.voiceState).toBe("LISTENING");
  });

  it("the next clauses are made while the first one sounds, until about three seconds are ready", async () => {
    queue("Ho gaya.", "Aapka project poora ho gaya.", "Aur kuch karna hai?", "Bolo to karun.");
    await vi.advanceTimersByTimeAsync(50);
    expect(speaker.made).toEqual(["Aapka project poora ho gaya.", "Aur kuch karna hai?"]);
  });

  it("the clause he waits for is asked of the voice before the ones after it", async () => {
    queue("Ho gaya.", "Aapka project poora ho gaya.");
    await vi.advanceTimersByTimeAsync(50);
    expect(speaker.asked).toEqual(["Ho gaya.", "Aapka project poora ho gaya."]);
  });

  it("... or three clauses, however short", async () => {
    queue("Ek.", "Do.", "Teen.", "Chaar.", "Paanch.");
    await vi.advanceTimersByTimeAsync(50);
    expect(speaker.made).toEqual(["Do.", "Teen.", "Chaar."]);
  });

  it("a run that still writes keeps the phase open for its next clause, but only for a moment", async () => {
    let running = true;
    const snap = brain.getSnapshot();
    vi.spyOn(brain, "getSnapshot").mockImplementation(() => ({
      ...snap,
      activeRunId: running ? "r1" : null,
    }));
    d.voicedChars = 10;
    queue("Ek minute.");
    await vi.advanceTimersByTimeAsync(1600); // ended at 1100, the next clause is still being written
    expect(d.state.voiceState).toBe("SPEAKING");
    queue("Mil gaya.");
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toEqual(["tts-start@100"]);
    expect(guard.every((g) => g.on)).toBe(true);
    // The rest never comes (a tool works for long): she listens again after 1.2 s, never stuck in Speaking.
    await vi.advanceTimersByTimeAsync(1500);
    expect(d.state.voiceState).toBe("LISTENING");
    expect(events).toHaveLength(2);
    running = false;
  });

  it("an interruption between two clauses drops the guard at once and plays nothing more", async () => {
    queue("Pehla vaakya.", "Doosra vaakya.");
    await vi.advanceTimersByTimeAsync(1150);
    d.cancelSpeech();
    expect(guard.at(-1)).toEqual({ on: false, at: 1150 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(events.filter((e) => e.startsWith("tts-end"))).toEqual([]);
    expect(speaker.spoken.length).toBeLessThanOrEqual(2);
    expect(d.state.speaking).toBe(false);
  });
});

describe("a call holds listening only while it lasts", () => {
  it("listening comes back seconds after the call ends, without leaving Auto", async () => {
    meeting = true;
    await d.refreshMeeting();
    expect(d.callHold).toBe(true);
    expect(stops).toBe(1);
    expect(d.state.status).toMatch(/call/i);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.callHold).toBe(true);
    meeting = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.callHold).toBe(false);
    expect(starts).toBe(1);
  });

  it("a call that begins later pauses her too, and nothing is asked outside Auto or with the setting off", async () => {
    await d.refreshMeeting();
    expect(d.callHold).toBe(false);
    meeting = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.callHold).toBe(true);
    d.state.mode = "manual";
    await vi.advanceTimersByTimeAsync(10_000);
    const before = asked;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asked).toBe(before);
    d.state.mode = "auto";
    preferences.setVoice({ pauseDuringCalls: false });
    await d.refreshMeeting();
    expect(d.callHold).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asked).toBe(before);
    preferences.setVoice({ pauseDuringCalls: true });
  });

  it("the owner can talk during the call: the hold stays lifted until that call is over", async () => {
    meeting = true;
    await d.refreshMeeting();
    expect(assistantMode.heldByCall()).toBe(true);
    assistantMode.listenDuringCall();
    expect(starts).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(assistantMode.heldByCall()).toBe(false);
    meeting = false;
    await vi.advanceTimersByTimeAsync(10_000);
    meeting = true; // the next call holds again
    await vi.advanceTimersByTimeAsync(30_000);
    expect(assistantMode.heldByCall()).toBe(true);
  });

  it("while held, the line that says so comes back when another step wrote over it", async () => {
    meeting = true;
    await d.refreshMeeting();
    const line = d.state.status;
    d.state.status = "Listening";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.state.status).toBe(line);
  });

  it("coming back to the window, waking the PC and a device change ask at once", () => {
    const source = readFileSync("src/lib/friday/assistant-mode.ts", "utf8");
    expect(source.match(/void this\.refreshMeeting\(\);/g)!.length).toBeGreaterThanOrEqual(5);
  });
});

describe("live words and the clean source follow what runs, not what is wanted", () => {
  it("the follower runs where it is quick, and never beside a working stream ear", () => {
    preferences.setVoice({ liveWords: true });
    d.dictation = { typicalDecodeMs: null, active: false };
    d.lastSttFacts = { device: "cpu" };
    expect(d.liveWordsUseful()).toBe(false); // nothing measured on a processor yet
    d.dictation.typicalDecodeMs = 400;
    expect(d.liveWordsUseful()).toBe(true);
    d.dictation.typicalDecodeMs = 2500;
    expect(d.liveWordsUseful()).toBe(false);
    d.lastSttFacts = { device: "cuda" };
    expect(d.liveWordsUseful()).toBe(true);
    preferences.setVoice({ liveWords: false });
    expect(d.liveWordsUseful()).toBe(false);
    d.lastSttFacts = null;
  });

  it("a stream ear that is only wanted is no clean voice source for the ladder", () => {
    expect(preferences.getSnapshot().voice.streamEngine).toBe("auto");
    expect(d.echoCleanSourceNow()).toBe(false);
    noteStreamRunning(true);
    expect(d.echoCleanSourceNow()).toBe(true);
  });
});
