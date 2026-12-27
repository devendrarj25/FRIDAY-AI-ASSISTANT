/**
 * What Auto mode does with a Live conversation that is up: what may leave this PC and when, who answers a sentence, and
 * how the chip, the caption and the chat follow a Live answer. The session is a stand-in that behaves like the real one;
 * the whole road with the real parts is live-conversation-e2e.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assistantMode,
  type LiveConversationSource,
  type LiveHost,
} from "../../src/lib/friday/assistant-mode";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { brain } from "../../src/lib/friday/brain-engine";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import {
  LIVE_OFF,
  liveStatus,
  type LiveStatus,
} from "../../src/lib/friday/voice-engine/live-status";
import { askVerdict } from "../../src/lib/friday/voice-engine/live-conversation-glue";

type Driver = Record<string, any> & {
  state: Record<string, any>;
  handleHeard: (text: string) => void;
};
const d = assistantMode as unknown as Driver;
const stubbed = ["stopRecognition", "startRecognition", "openAutoMic", "emit"] as const;
const real = Object.fromEntries(stubbed.map((name) => [name, d[name]]));
(globalThis as unknown as { window?: unknown }).window ??= globalThis;
const flush = () => new Promise((r) => setTimeout(r, 0));

let voicePatch: Record<string, unknown> = {};
let host: LiveHost;

function fake(answer: boolean | (() => Promise<boolean>) = true) {
  let running = false;
  const log: string[] = [];
  const offered: Array<{ text: string; streamed: boolean }> = [];
  const session = { speaking: false, mayStart: true };
  const source: LiveConversationSource = {
    conversation: {
      start: async () => {
        log.push("start");
        running = true;
        return { ok: true };
      },
      close: async (signal) => {
        running = false;
        log.push(`close ${signal}`);
      },
      stats: () => ({ running, calls: 0, approved: 0, refused: 0, goAway: 0, lastStop: "" }),
      answering: () => running,
      speaking: () => session.speaking,
      mayStart: () => session.mayStart,
      retry: () => void log.push("retry"),
      interrupt: () => void log.push("interrupt"),
      forget: () => void log.push("forget"),
      duck: (level) => void log.push(`duck ${level < 1 ? "down" : "up"}`),
      offer: async (text, { streamed }) => {
        offered.push({ text, streamed });
        return typeof answer === "function" ? answer() : answer;
      },
    },
    listen: (next) => {
      if (next) host = next;
    },
    release: () => void log.push("release"),
    request: () =>
      ({ facts: { sessionConsent: true }, gate: {}, cloud: {}, router: {}, persona: "" }) as never,
  };
  return { source, log, offered, session, drop: () => (running = false) };
}

beforeEach(async () => {
  await preferences.hydrate();
  voicePatch = { liveConversation: true };
  const snapshot = preferences.getSnapshot.bind(preferences);
  vi.spyOn(preferences, "getSnapshot").mockImplementation(() => {
    const now = snapshot();
    return { ...now, voice: { ...now.voice, ...voicePatch } } as never;
  });
  autonomy.reset();
  Object.assign(d.state, {
    mode: "auto",
    paused: false,
    muted: false,
    micReady: true,
    handsFree: true,
    speaking: false,
    voiceState: "LISTENING",
    captions: [],
    live: LIVE_OFF,
    pending: null,
  });
  for (const name of stubbed) d[name] = () => undefined;
  Object.assign(d, { awakeUntil: 0, followUpUntil: 0, liveWakeAt: 0, turnSensitive: false });
  vi.spyOn(voiceGate, "release").mockImplementation(() => undefined);
  vi.spyOn(brain, "stop").mockImplementation(() => undefined);
});

afterEach(() => {
  d["letLiveGo"]();
  autonomy.reset();
  Object.assign(d, real);
  d.state["mode"] = "manual";
  vi.restoreAllMocks();
});

describe("what may leave this PC", () => {
  const up = async () => {
    const lane = fake();
    d["attachLiveConversation"](lane.source);
    await flush();
    return lane;
  };

  it("nothing without the wake word when hands-free is off; his words once she is awake", async () => {
    await up();
    d.state["handsFree"] = false;
    expect(host.streamAllowed()).toBe(false);
    d["setAwake"]();
    expect(host.streamAllowed()).toBe(true);
  });

  it("nothing in a call, after a private turn, while she waits for a yes, or for a stranger's voice", async () => {
    await up();
    expect(host.streamAllowed()).toBe(true);
    d["callHold"] = true;
    expect(host.streamAllowed()).toBe(false);
    d["callHold"] = false;
    d["turnSensitive"] = true;
    expect(host.streamAllowed()).toBe(false);
    d["turnSensitive"] = false;
    d.state["pending"] = { command: "delete it", reason: "x", at: Date.now() };
    expect(host.streamAllowed()).toBe(false);
    d.state["pending"] = null;
    voicePatch = { liveConversation: true, privacyMode: true };
    expect(host.streamAllowed()).toBe(false);
  });

  it("not her own voice from this PC's speaker, but his over her Live voice", async () => {
    const lane = await up();
    d.state["speaking"] = true;
    expect(host.streamAllowed()).toBe(false);
    lane.session.speaking = true;
    expect(host.streamAllowed()).toBe(true);
  });
});

describe("who answers a sentence", () => {
  const start = async (answer?: Parameters<typeof fake>[0]) => {
    const send = vi.spyOn(brain, "send").mockImplementation((() => ({ accepted: true })) as never);
    const lane = fake(answer);
    d["attachLiveConversation"](lane.source);
    await flush();
    return { lane, send };
  };

  it("the Live engine when it takes it: this PC starts no second turn", async () => {
    const { lane, send } = await start(true);
    d.handleHeard("friday what is the weather");
    await flush();
    expect(lane.offered).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("this PC when it does not: the same words become the normal turn, once", async () => {
    const { lane, send } = await start(false);
    d.handleHeard("friday what is the weather in pune today");
    await flush();
    await flush();
    expect(lane.offered).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(String(send.mock.calls[0]![0])).toMatch(/weather in pune/);
  });

  it("nobody after Stop everything came while the engine was asked", async () => {
    let settle: (taken: boolean) => void = () => undefined;
    const { send } = await start(() => new Promise((r) => (settle = r)));
    d.handleHeard("friday what is the weather in pune today");
    autonomy.stopEverything();
    settle(false);
    await flush();
    expect(send).not.toHaveBeenCalled();
  });

  it("a wake word known only from the words goes over as text without her name; a private line never goes", async () => {
    const { lane } = await start(true);
    d.state["handsFree"] = false;
    d["liveStreamAt"] = 0;
    d["turnClock"] = { ...d["turnClock"], heardAt: Date.now() };
    d.handleHeard("friday what is the weather");
    expect(lane.offered).toEqual([{ text: "what is the weather", streamed: false }]);
    d.handleHeard("friday my password is hunter two");
    expect(lane.offered).toHaveLength(1);
  });

  it("what follows a private turn, and what was said while the line was being made, is this PC's alone", async () => {
    const { lane, send } = await start(true);
    d["turnSensitive"] = true;
    d.handleHeard("friday wahi wala jo maine bola tha");
    await flush();
    expect(lane.offered).toEqual([]);
    d["turnSensitive"] = false;
    lane.drop();
    send.mockClear();
    d.handleHeard("friday what is the weather in pune today");
    await flush();
    expect(lane.offered).toEqual([]);
    expect(lane.log).toContain("forget"); // it does not go out a second time when the line comes up
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("words that are not for her go nowhere when hands-free is off", async () => {
    const { lane, send } = await start(true);
    d.state["handsFree"] = false;
    d["liveStreamAt"] = 0;
    d["turnClock"] = { ...d["turnClock"], heardAt: Date.now() };
    d.handleHeard("we should buy some milk tomorrow");
    await flush();
    expect(lane.offered).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("hands-free on is no open door: a talk in the room goes nowhere and closes the way out for its sound", async () => {
    const { lane } = await start(true);
    Object.assign(d, { roomLineTimes: [], liveStreamAt: 0 });
    d["turnClock"] = { ...d["turnClock"], heardAt: Date.now() };
    for (const line of [
      "mummy khana laga do",
      "haan main ghar aa raha hoon",
      "usne kal bola tha",
    ]) {
      expect(host.streamAllowed(), line).toBe(true);
      d["liveStreamAt"] = 0;
      d.handleHeard(line);
    }
    await flush();
    expect(lane.offered).toEqual([]);
    expect(host.streamAllowed()).toBe(false);
    d.handleHeard("friday what is the weather");
    expect(lane.offered).toEqual([{ text: "what is the weather", streamed: false }]);
    expect(host.streamAllowed()).toBe(true);
    Object.assign(d, { roomLineTimes: [] });
  });

  it("a nod over her Live answer lets her go on; real words cut her and are answered", async () => {
    const { lane } = await start(true);
    lane.session.speaking = true;
    d.handleHeard("hmm");
    expect(lane.log).not.toContain("interrupt");
    expect(lane.offered).toEqual([]);
    d.handleHeard("nahi mujhe kal ka weather batao");
    expect(lane.log).toContain("interrupt");
    expect(lane.offered).toHaveLength(1);
  });

  it("anyone's stop everything halts her at once", async () => {
    const { lane } = await start(true);
    d.handleHeard("friday stop everything");
    await flush();
    expect(autonomy.getSnapshot().halted).toBe(true);
    expect(lane.log).toContain("close halt");
    expect(lane.offered).toEqual([]);
  });
});

describe("the chip, the caption and the chat follow a Live answer", () => {
  it("speaking while it sounds, listening after it, and the talk stays open for his next words", async () => {
    const lane = fake();
    d["attachLiveConversation"](lane.source);
    await flush();
    host.onPhase("thinking");
    expect(d.state["voiceState"]).toBe("THINKING");
    host.onPhase("speaking");
    expect(d.state["speaking"]).toBe(true);
    d.state["handsFree"] = false;
    host.onPhase("listening");
    expect(d.state["speaking"]).toBe(false);
    expect(d.state["voiceState"]).toBe("LISTENING");
    expect(d.state["awake"]).toBe(true);
  });

  it("the caption grows in one line and is final once; Stop speaking ends the Live voice", async () => {
    const lane = fake();
    d["attachLiveConversation"](lane.source);
    await flush();
    host.onCaption("friday", "Main", true);
    host.onCaption("friday", "Main theek", true);
    host.onCaption("friday", "Main theek hoon", false);
    const hers = d.state["captions"].filter((c: { who: string }) => c.who === "friday");
    expect(hers).toHaveLength(1);
    expect(hers[0]).toMatchObject({ text: "Main theek hoon", partial: false });
    lane.session.speaking = true;
    assistantMode.stopSpeaking();
    expect(lane.log).toContain("interrupt");
  });

  it("shows the engine's Hindi letters the way he types, or as they are when he picked that", async () => {
    const lane = fake();
    d["attachLiveConversation"](lane.source);
    await flush();
    host.onCaption("friday", "चलो जल्दी बताओ", false);
    expect(d.state["captions"].at(-1).text).toBe("Chalo jaldi batao");
    voicePatch = { liveConversation: true, captionScript: "devanagari" };
    host.onCaption("friday", "चलो जल्दी बताओ", false);
    expect(d.state["captions"].at(-1).text).toBe("चलो जल्दी बताओ");
  });

  it("a finished turn joins the one thread as it was heard and is not said a second time", async () => {
    const lane = fake();
    d["attachLiveConversation"](lane.source);
    await flush();
    const speak = vi.spyOn(d as never, "speak" as never);
    const before = brain.getSnapshot().messages.length;
    host.onTurn({
      heard: "ek kahani sunao",
      said: "Ek baar ki baat",
      interrupted: true,
      sensitive: false,
      model: "gemini-live-1",
    });
    const added = brain.getSnapshot().messages.slice(before);
    expect(added).toMatchObject([
      { role: "user", text: "ek kahani sunao", source: "voice" },
      { role: "friday", text: "Ek baar ki baat", interrupted: true, source: "voice" },
    ]);
    expect(speak).not.toHaveBeenCalled();
    // A private turn is marked for good and closes the way out.
    host.onTurn({
      heard: "mera pin",
      said: "theek hai",
      interrupted: false,
      sensitive: true,
      model: "m",
    });
    expect(brain.getSnapshot().messages.at(-1)).toMatchObject({ private: true });
    expect(host.streamAllowed()).toBe(false);
  });
});

describe("the reason stands on the screen", () => {
  it("shows what the session says, and why it may not even be tried", async () => {
    const lane = fake();
    d["attachLiveConversation"](lane.source);
    await flush();
    const status: LiveStatus = liveStatus("blocked", "key-refused");
    host.onStatus(status);
    expect(d.state["live"]).toBe(status);
    lane.drop();
    voicePatch = { liveConversation: true, earMode: "local" };
    d["syncLiveConversation"]();
    expect(d.state["live"]).toMatchObject({
      phase: "blocked",
      code: "mode",
      repair: { action: "turn-on" },
    });
  });

  it("a lane that rests after a failure is not hammered; Try again and the next talk reach it", async () => {
    const lane = fake();
    lane.session.mayStart = false;
    d["attachLiveConversation"](lane.source);
    await flush();
    expect(lane.log).not.toContain("start");
    lane.session.mayStart = true;
    d["setAwake"]();
    await flush();
    expect(lane.log).toContain("start");
  });

  it("letting the session go closes it and releases its speaker", async () => {
    const lane = fake();
    const detach = d["attachLiveConversation"](lane.source);
    await flush();
    detach();
    await flush();
    expect(lane.log).toEqual(expect.arrayContaining(["close leave-auto", "release"]));
    expect(d.state["live"]).toBe(LIVE_OFF);
  });
});

describe("what her Brain answers to ask_friday", () => {
  it("goes back as words, a private one never, and a yes it needs is only named", () => {
    const plain = (text: string) => text.includes("PIN");
    expect(askVerdict({ kind: "answer", text: "three files", sensitive: false }, plain)).toEqual({
      ok: true,
      result: "three files",
    });
    for (const out of [
      askVerdict({ kind: "answer", text: "three files", sensitive: true }, plain),
      askVerdict({ kind: "answer", text: "your PIN is 1234", sensitive: false }, plain),
      askVerdict({ kind: "answer", text: "x", sensitive: false }, () => {
        throw new Error("down");
      }),
    ])
      expect(out).toEqual({
        ok: true,
        result: "done; the answer is private and stands on his screen",
      });
    expect(askVerdict({ kind: "needs-owner" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/on the screen/),
    });
  });
});
