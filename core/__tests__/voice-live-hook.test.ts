/**
 * The Live conversation hook in Auto mode (2.3, section 6). Auto mode is the only microphone session, so assistant-mode
 * alone opens the Live conversation, and only with `voice.liveConversation` on (default off), Auto on, the owner's
 * per-session consent, and mute, pause, Stop everything and privacy mode all off. It closes on mute, tray pause,
 * Stop everything, leaving Auto and a privacy-mode change, and while it runs a local transcript starts no second turn.
 * The session class is a stand-in: no microphone, socket or provider is used.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assistantMode,
  liveConversationFactsFor,
  type LiveConversationSource,
} from "../../src/lib/friday/assistant-mode";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { brain } from "../../src/lib/friday/brain-engine";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import { liveConversationRefusals } from "../../src/lib/friday/voice-engine/live-conversation";

type Driver = {
  state: Record<string, unknown> & { mode: string; paused: boolean; muted: boolean };
  wantRunning: boolean;
  handleHeard: (text: string) => void;
  setMuted: (muted: boolean) => void;
  setPaused: (paused: boolean) => void;
  stopRecognition: () => void;
  startRecognition: () => void;
  openAutoMic: () => void;
  cancelSpeech: () => void;
  emit: () => void;
  leaveAuto: () => void;
  attachLiveConversation: (source: LiveConversationSource | null) => () => void;
  liveRunning: () => boolean;
  liveSource: LiveConversationSource | null;
  liveStarting: boolean;
};
const d = assistantMode as unknown as Driver;
const real = {
  stopRecognition: d.stopRecognition,
  startRecognition: d.startRecognition,
  openAutoMic: d.openAutoMic,
  cancelSpeech: d.cancelSpeech,
  emit: d.emit,
};
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

const flush = () => new Promise((resolveIt) => setTimeout(resolveIt, 0));

function fakeSource(consent = true) {
  const starts: Array<Parameters<LiveConversationSource["conversation"]["start"]>[0]> = [];
  const closes: string[] = [];
  let running = false;
  const source: LiveConversationSource = {
    conversation: {
      start: async (request) => {
        starts.push(request);
        const refused = liveConversationRefusals(request.facts);
        if (refused.length) return { ok: false, reasons: refused };
        running = true;
        return { ok: true };
      },
      close: async (signal) => {
        closes.push(signal);
        running = false;
      },
      stats: () => ({ running, calls: 0, approved: 0, refused: 0, goAway: 0, lastStop: "" }),
    },
    request: () => ({
      facts: {
        enabled: true,
        surface: "auto",
        muted: false,
        paused: false,
        halted: false,
        privacyMode: false,
        sessionConsent: consent,
      },
      gate: {
        engine: "cloud-realtime",
        url: "wss://generativelanguage.googleapis.com",
        surface: "auto",
        paused: false,
        paidAccess: false,
        freeProven: true,
        cloudKey: true,
        privacyMode: false,
        sessionConsent: consent,
        halted: false,
      },
      cloud: { provider: "gemini", model: "gemini-live" },
      router: {} as never,
      persona: "You are FRIDAY.",
    }),
  };
  return { source, starts, closes, isRunning: () => running };
}

let liveOn = true;
let privacy = false;

beforeEach(async () => {
  await preferences.hydrate();
  const snapshot = preferences.getSnapshot.bind(preferences);
  vi.spyOn(preferences, "getSnapshot").mockImplementation(() => {
    const now = snapshot();
    return {
      ...now,
      voice: { ...now.voice, liveConversation: liveOn, privacyMode: privacy },
    } as never;
  });
  liveOn = true;
  privacy = false;
  autonomy.reset();
  Object.assign(d.state, { mode: "auto", paused: false, muted: false, micReady: true });
  d.wantRunning = true;
  d.stopRecognition = () => undefined;
  d.startRecognition = () => undefined;
  d.openAutoMic = () => undefined;
  d.cancelSpeech = () => undefined;
  d.emit = () => undefined;
  vi.spyOn(brain, "stop").mockImplementation(() => undefined);
  vi.spyOn(voiceGate, "release").mockImplementation(() => undefined);
});

afterEach(() => {
  d.liveSource = null;
  d.liveStarting = false;
  autonomy.resume();
  autonomy.reset();
  Object.assign(d, real);
  vi.restoreAllMocks();
});

describe("liveConversationFactsFor", () => {
  it("is on only with the switch on, in Auto, and carries every stop fact", () => {
    const facts = liveConversationFactsFor({
      voice: { liveConversation: true, privacyMode: false },
      mode: "auto",
      muted: false,
      paused: false,
      halted: false,
      sessionConsent: true,
    });
    expect(liveConversationRefusals(facts)).toEqual([]);
    const off = (patch: Partial<Parameters<typeof liveConversationFactsFor>[0]>) =>
      liveConversationRefusals(
        liveConversationFactsFor({
          voice: { liveConversation: true, privacyMode: false },
          mode: "auto",
          muted: false,
          paused: false,
          halted: false,
          sessionConsent: true,
          ...patch,
        }),
      ).length;
    expect(off({ voice: {} })).toBeGreaterThan(0);
    expect(off({ voice: { liveConversation: "yes" } })).toBeGreaterThan(0);
    expect(off({ mode: "manual" })).toBeGreaterThan(0);
    expect(off({ muted: true })).toBeGreaterThan(0);
    expect(off({ paused: true })).toBeGreaterThan(0);
    expect(off({ halted: true })).toBeGreaterThan(0);
    expect(off({ voice: { liveConversation: true, privacyMode: true } })).toBeGreaterThan(0);
    expect(off({ sessionConsent: false })).toBeGreaterThan(0);
  });
});

describe("Auto mode opens and closes the Live conversation", () => {
  it("opens it in Auto with the switch on and consent, with this store's facts", async () => {
    const fake = fakeSource();
    d.attachLiveConversation(fake.source);
    await flush();
    expect(fake.starts).toHaveLength(1);
    expect(fake.starts[0]?.facts.surface).toBe("auto");
    expect(fake.starts[0]?.gate.surface).toBe("auto");
    expect(d.liveRunning()).toBe(true);
  });

  it("does not open it with the switch off, in Manual, or without the owner's consent", async () => {
    liveOn = false;
    const a = fakeSource();
    d.attachLiveConversation(a.source);
    await flush();
    expect(a.starts).toHaveLength(0);
    liveOn = true;
    d.state.mode = "manual";
    const b = fakeSource();
    d.attachLiveConversation(b.source);
    await flush();
    expect(b.starts).toHaveLength(0);
    d.state.mode = "auto";
    const c = fakeSource(false);
    d.attachLiveConversation(c.source);
    await flush();
    expect(c.isRunning()).toBe(false);
  });

  it("mute closes it", async () => {
    const fake = fakeSource();
    d.attachLiveConversation(fake.source);
    await flush();
    d.setMuted(true);
    await flush();
    expect(fake.closes).toContain("mute");
    expect(fake.isRunning()).toBe(false);
  });

  it("the tray pause closes it", async () => {
    const fake = fakeSource();
    d.attachLiveConversation(fake.source);
    await flush();
    d.setPaused(true);
    await flush();
    expect(fake.closes).toContain("pause");
  });

  it("Stop everything closes it", async () => {
    const fake = fakeSource();
    d.attachLiveConversation(fake.source);
    await flush();
    autonomy.stopEverything();
    await flush();
    expect(fake.closes).toContain("halt");
    expect(fake.isRunning()).toBe(false);
  });

  it("leaving Auto closes it", async () => {
    const fake = fakeSource();
    d.attachLiveConversation(fake.source);
    await flush();
    d.leaveAuto();
    await flush();
    expect(fake.closes).toContain("leave-auto");
  });

  it("a mute while it connects closes it as soon as it opened", async () => {
    const fake = fakeSource();
    d.attachLiveConversation(fake.source);
    d.state.muted = true;
    await flush();
    await flush();
    expect(fake.isRunning()).toBe(false);
  });

  it("while it runs, a local transcript starts no second turn", async () => {
    const send = vi.spyOn(brain, "send").mockImplementation((() => ({ accepted: true })) as never);
    const fake = fakeSource();
    d.attachLiveConversation(fake.source);
    await flush();
    d.handleHeard("friday what is the weather");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("the kill switch still hears while it runs", () => {
  it("a spoken stop everything halts and closes the Live conversation, though other turns are left to it", async () => {
    const send = vi.spyOn(brain, "send").mockImplementation((() => ({ accepted: true })) as never);
    const fake = fakeSource();
    d.attachLiveConversation(fake.source);
    await flush();
    expect(d.liveRunning()).toBe(true);
    d.handleHeard("friday stop everything");
    await flush();
    expect(autonomy.getSnapshot().halted).toBe(true);
    expect(fake.closes).toContain("halt");
    expect(fake.isRunning()).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a privacy-mode change closes it", () => {
  it("the voice settings watcher closes an open session when privacy mode differs from its start", () => {
    const am = readFileSync(resolve(process.cwd(), "src/lib/friday/assistant-mode.ts"), "utf8");
    expect(am).toMatch(
      /this\.liveRunning\(\) &&\s*\(preferences\.getSnapshot\(\)\.voice\.privacyMode === true\) !== this\.livePrivacy\s*\)\s*void this\.closeLiveConversation\("privacy"\);[\s\S]{0,240}this\.syncLiveConversation\(\);/,
    );
    // Opening with privacy on is refused by the facts themselves.
    expect(
      liveConversationRefusals(
        liveConversationFactsFor({
          voice: { liveConversation: true, privacyMode: true },
          mode: "auto",
          muted: false,
          paused: false,
          halted: false,
          sessionConsent: true,
        }),
      ),
    ).toContain("Keep speech on this PC is on");
  });
});
