/**
 * "Sunao": an answer is read aloud on the owner's press, in Chat too, and on nothing else. The real controller with a
 * stand-in voice and a fake clock: no microphone, no speaker, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Hooks = { onStart?: () => void; onEnd?: () => void };
type Tuning = { allowCloud?: boolean; cloudClip?: unknown };
const voice = vi.hoisted(() => ({
  said: [] as Array<{ text: string; tuning: { allowCloud?: boolean; cloudClip?: unknown } }>,
  works: true,
  stops: 0,
  cut: null as null | (() => void),
}));

vi.mock("../../src/lib/friday/voice-library", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  duckSpeech: () => undefined,
  prefetchSpeech: () => undefined,
  neuralVoiceStatus: async () => ({ available: true }),
  lastSpeechRoute: () => ({ engine: "friday-live", voiceId: "", lang: "", cloud: false, note: "" }),
  stopSpeaking: () => {
    voice.stops += 1;
    voice.cut?.();
  },
  speakText: async (text: string, tuning: Tuning, hooks: Hooks) => {
    voice.said.push({ text, tuning });
    await new Promise((done) => setTimeout(done, 200));
    if (!voice.works) return "none";
    hooks.onStart?.();
    const cut = await new Promise<boolean>((done) => {
      const timer = setTimeout(() => done(false), 1000);
      voice.cut = () => {
        clearTimeout(timer);
        done(true);
      };
    });
    voice.cut = null;
    if (cut) return "none";
    hooks.onEnd?.();
    return "neural";
  },
}));

import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { brain, type BrainState } from "../../src/lib/friday/brain-engine";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import {
  readAloudBlocked,
  readingLines,
  spokenReplyAllowed,
} from "../../src/lib/friday/voice-session";

type Driver = {
  state: Record<string, unknown> & { mode: string; muted: boolean; voiceState: string };
  startRecognition: () => void;
  speakNewReplies: () => void;
  to: (event: string) => boolean;
  arbiter: { clear: () => void };
  draining: boolean;
};
const d = assistantMode as unknown as Driver;
const realStart = d.startRecognition;
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

let messages: Array<Record<string, unknown>> = [];
let listeners: Array<() => void> = [];
let opened = 0;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const reading = () => assistantMode.getSnapshot().readAloud;
const ANSWER = "Haan, ho gaya. Report taiyaar hai.";

beforeEach(async () => {
  await preferences.hydrate();
  autonomy.reset();
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  voice.said.length = 0;
  voice.works = true;
  voice.stops = 0;
  opened = 0;
  listeners = [];
  messages = [
    { id: "f1", role: "friday", text: ANSWER, at: 1, source: "chat" },
    { id: "f2", role: "friday", text: "Doosra jawab.", at: 2, source: "chat" },
  ];
  Object.assign(d.state, {
    mode: "manual",
    paused: false,
    muted: false,
    speaking: false,
    voiceState: "OFF",
  });
  d.arbiter.clear();
  d.draining = false;
  d.startRecognition = () => void (opened += 1);
  const real = brain.getSnapshot();
  vi.spyOn(brain, "getSnapshot").mockImplementation(
    () => ({ ...real, messages, runs: [], activeRunId: null }) as unknown as BrainState,
  );
  vi.spyOn(brain, "subscribe").mockImplementation((fn) => {
    listeners.push(fn);
    return () => void (listeners = listeners.filter((row) => row !== fn));
  });
  // Anything that opens or arms the microphone counts, whoever asks for it.
  const gate = voiceGate as unknown as Record<string, () => unknown>;
  for (const name of ["acquire", "start", "setSpeakingGuard"])
    if (typeof gate[name] === "function")
      vi.spyOn(gate, name).mockImplementation(() => void (opened += 1));
});

afterEach(async () => {
  assistantMode.stopReadAloud();
  await pass(5000);
  d.state.mode = "manual";
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  preferences.setVoice({ speakReplies: true });
  d.startRecognition = realStart;
});

describe("the rule", () => {
  const ok = {
    pressed: true,
    mode: "manual" as const,
    muted: false,
    stopped: false,
    text: "Haan.",
  };
  it("needs the press, always; Stop everything wins; Mute holds in Auto; code alone has nothing to say", () => {
    expect(readAloudBlocked(ok)).toBe("");
    expect(readAloudBlocked({ ...ok, pressed: false })).not.toBe("");
    expect(readAloudBlocked({ ...ok, stopped: true })).toContain("Stop everything");
    expect(readAloudBlocked({ ...ok, muted: true })).toBe("");
    expect(readAloudBlocked({ ...ok, mode: "auto", muted: true })).toContain("muted");
    expect(readAloudBlocked({ ...ok, text: "  " })).toContain("Nothing");
    // The rule for everything else is what it was: Chat and Manual do not speak.
    expect(spokenReplyAllowed("manual", false)).toBe(false);
  });
});

describe("a written answer as it is read", () => {
  it("ends every item, heading and table row like a sentence, and leaves prose, code and rules alone", () => {
    expect(readingLines("## Aaj\nBas do kaam:\n- **Report**\n- Mummy ko call!\n1. gym")).toBe(
      "## Aaj.\nBas do kaam:\n- **Report**.\n- Mummy ko call!\n1. gym.",
    );
    expect(readingLines("ek lambi line jo\nyahan chalti hai\n\nPhir naya.")).toBe(
      "ek lambi line jo\nyahan chalti hai.\n\nPhir naya.",
    );
    expect(readingLines("| Din | Kaam |\n|---|:--:|\n| Som | Gym |\n---\nBas")).toBe(
      "Din, Kaam.\nSom, Gym.\nBas.",
    );
    expect(readingLines("Lo\n```js\nconst a = 1;\n```")).not.toContain("const");
    expect(readingLines("5 - 3 -- haan")).toBe("5 - 3 -- haan.");
  });

  it("Sunao says a list item by item", async () => {
    assistantMode.readAloud("f1", "Do kaam\n- Report bhejna\n- Mummy ko call karna");
    await pass(300);
    expect(voice.said[0]!.text.match(/[.।]/g)).toHaveLength(3);
  });
});

describe("Sunao in Chat", () => {
  it("an answer that arrives says nothing by itself", async () => {
    d.speakNewReplies();
    await pass(3000);
    expect(voice.said).toEqual([]);
  });

  it("the press reads it, says it is being made, and opens no microphone and no voice session", async () => {
    const before = d.state.voiceState;
    const status = d.state["status"];
    const moved = vi.spyOn(d as { to: Driver["to"] }, "to");
    assistantMode.readAloud("f1", ANSWER);
    expect(reading()).toEqual({ id: "f1", phase: "preparing", error: "" });
    await pass(250);
    expect(voice.said).toHaveLength(1);
    expect(voice.said[0]!.text).toMatch(/Report taiyaar/i);
    expect(reading().phase).toBe("speaking");
    await pass(1500);
    expect(reading().phase).toBe("off");
    expect(opened).toBe(0);
    expect(moved).not.toHaveBeenCalled();
    expect(d.state.voiceState).toBe(before);
    expect(d.state["status"]).toBe(status);
    expect(d.state["speaking"]).toBe(false);
    expect(d.state["captions"]).toEqual(assistantMode.getSnapshot().captions);
  });

  it("the second press stops her at once, a press on another answer moves there", async () => {
    assistantMode.readAloud("f1", ANSWER);
    await pass(400);
    assistantMode.readAloud("f1", ANSWER);
    expect(reading().phase).toBe("off");
    expect(voice.stops).toBeGreaterThan(0);
    await pass(3000);
    expect(voice.said).toHaveLength(1);
    assistantMode.readAloud("f1", ANSWER);
    await pass(400);
    assistantMode.readAloud("f2", "Doosra jawab.");
    await pass(400);
    expect(reading()).toMatchObject({ id: "f2", phase: "speaking" });
    // The tray's Stop speaking works on it too.
    assistantMode.stopSpeaking();
    expect(reading().phase).toBe("off");
  });

  it("a sensitive answer is read by this PC alone", async () => {
    vi.spyOn(
      assistantMode as unknown as { cloudClipFor: () => unknown },
      "cloudClipFor",
    ).mockReturnValue(() => null);
    preferences.setVoice({ speakerMode: "cloud" } as never);
    assistantMode.readAloud("f1", "Your password is hunter2 and the OTP is 443211.");
    await pass(300);
    assistantMode.readAloud("f2", "Doosra jawab.", { private: true });
    await pass(300);
    expect(voice.said).toHaveLength(2);
    for (const line of voice.said) {
      expect(line.tuning.allowCloud).not.toBe(true);
      expect(line.tuning.cloudClip).toBeUndefined();
    }
    assistantMode.readAloud("f3", "Doosra jawab.");
    messages.push({ id: "f3", role: "friday", text: "x", at: 3 });
    await pass(300);
    expect(voice.said[2]!.tuning.cloudClip).toBeDefined();
    preferences.setVoice({ speakerMode: "auto" } as never);
  });

  it("skips code, and says so when there is nothing else", async () => {
    assistantMode.readAloud("f1", "Yeh lo:\n```js\nconst secretPlan = 1;\n```\nHo gaya.");
    await pass(300);
    expect(voice.said[0]!.text).not.toContain("secretPlan");
    assistantMode.readAloud("f2", "```js\nconst a = 1;\n```");
    expect(reading()).toMatchObject({ id: "f2", phase: "failed" });
    expect(reading().error).toContain("Nothing");
  });

  it("Stop everything, a mode change and a chat that is gone end it; Stop everything refuses the next", async () => {
    assistantMode.readAloud("f1", ANSWER);
    await pass(300);
    messages = []; // New chat, or another one was opened
    for (const fn of [...listeners]) fn();
    expect(reading().phase).toBe("off");
    messages = [{ id: "f1", role: "friday", text: ANSWER, at: 1 }];
    assistantMode.readAloud("f1", ANSWER);
    await pass(300);
    autonomy.stopEverything();
    expect(reading().phase).toBe("off");
    assistantMode.readAloud("f1", ANSWER);
    expect(reading()).toMatchObject({ phase: "failed" });
    autonomy.resume();
    await pass(3000);
    expect(voice.said).toHaveLength(2);
  });

  it("a voice that cannot speak says why, on that answer", async () => {
    voice.works = false;
    assistantMode.readAloud("f1", ANSWER);
    await pass(500);
    expect(reading()).toMatchObject({ id: "f1", phase: "failed" });
    expect(reading().error).not.toBe("");
  });
});

describe("Sunao in the voice window", () => {
  beforeEach(() => {
    Object.assign(d.state, { mode: "auto", voiceState: "LISTENING" });
  });

  it("goes through the speech queue, also with Speak replies off, and leaves the captions as they are", async () => {
    preferences.setVoice({ speakReplies: false });
    d.state["captions"] = [{ id: "f1", who: "friday", text: ANSWER, at: 1 }];
    assistantMode.readAloud("f1", ANSWER);
    await pass(250);
    expect(voice.said.map((row) => row.text)).toEqual([expect.stringMatching(/हो गया|ho gaya/i)]);
    expect(d.state.voiceState).toBe("SPEAKING");
    await pass(1300);
    expect(voice.said).toHaveLength(2);
    expect(d.state["captions"]).toEqual([{ id: "f1", who: "friday", text: ANSWER, at: 1 }]);
    await pass(2000);
    expect(reading().phase).toBe("off");
  });

  it("reads a long answer to its end, a few sentences at a time, and Stop speaking ends all of it", async () => {
    const long = Array.from({ length: 12 }, (_, i) => `Vaakya number ${i + 1} yahan hai.`).join(
      " ",
    );
    assistantMode.readAloud("f1", long);
    await pass(12 * 1300 + 500);
    expect(voice.said).toHaveLength(12);
    expect(reading().phase).toBe("off");
    assistantMode.readAloud("f1", long);
    await pass(1500);
    assistantMode.stopSpeaking();
    const count = voice.said.length;
    await pass(10_000);
    expect(voice.said).toHaveLength(count);
    expect(reading().phase).toBe("off");
  });

  it("Mute holds it, and says so", () => {
    d.state.muted = true;
    assistantMode.readAloud("f1", ANSWER);
    expect(reading()).toMatchObject({ phase: "failed" });
    expect(reading().error).toContain("Unmute");
    d.state.muted = false;
  });
});
