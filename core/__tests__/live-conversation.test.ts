/**
 * Live conversation (src/lib/friday/voice-engine/live-conversation.ts): an end-to-end speech session inside Auto mode,
 * owned by assistant-mode (the only microphone session). It refuses to start outside Auto, while muted, paused,
 * halted, in privacy mode, without the owner's yes for this session, or while the preference is off (the default).
 * It closes on mute, tray pause, Stop everything, leaving Auto and a privacy change. Every function call goes to the
 * approval callback and is never auto-approved; a cancelled call gets no answer; a SENSITIVE digest line never
 * leaves this PC. Stand-ins only; no microphone, no socket.
 */
import { describe, expect, it } from "vitest";
import {
  LIVE_CLOSE_SIGNALS,
  LiveConversation,
  liveConversationRefusals,
  liveInstructions,
  type LiveConversationFacts,
  type LiveConversationRequest,
} from "../../src/lib/friday/voice-engine/live-conversation";
import type { RealtimeVoice } from "../../src/lib/friday/voice-engine/realtime-voice";
import type { RealtimeServerEvent } from "../../src/lib/friday/realtime-protocol";
import { DEFAULT_CLOUD_SETTINGS } from "../../src/lib/friday/voice-engine/voice-provider-router";

const FACTS: LiveConversationFacts = {
  enabled: true,
  surface: "auto",
  muted: false,
  paused: false,
  halted: false,
  privacyMode: false,
  sessionConsent: true,
};

type StartInput = Parameters<ConstructorParameters<typeof LiveConversation>[0]["start"]>[0];

function harness(
  approve?: (call: {
    id: string;
    name: string;
  }) => Promise<{ ok: true; result?: unknown } | { ok: false; error: string }>,
) {
  const sentTool: unknown[] = [];
  const stops: string[] = [];
  const voiceStops: string[] = [];
  const startedWith: StartInput[] = [];
  let emit: ((event: RealtimeServerEvent) => void) | null = null;
  let muted = false;
  let running = false;
  const conv = new LiveConversation({
    start: async (input) => {
      startedWith.push(input);
      emit = input.onEvent ?? null;
      return {
        ok: true,
        handle: {
          session: () => ({}) as never,
          sendAudio: async () => undefined,
          sendToolResponse: async (responses) => void sentTool.push(...responses),
          bargeIn: async () => undefined,
          stop: async () => undefined,
        },
      };
    },
    createVoice: (start): RealtimeVoice => ({
      start: async (request) => {
        const out = await start({
          gate: request.gate,
          cloud: request.cloud,
          settings: request.settings,
        });
        running = out.ok;
        return out.ok ? { ok: true } : { ok: false, reasons: out.reasons };
      },
      stop: async (reason) => {
        running = false;
        voiceStops.push(String(reason));
      },
      setMuted: (value) => void (muted = value),
      stats: () => ({ running }) as never,
    }),
    ...(approve ? { approve } : {}),
    onStop: (reason) => stops.push(reason),
  });
  const request = (
    facts: Partial<LiveConversationFacts> = {},
    extra: Partial<LiveConversationRequest> = {},
  ): LiveConversationRequest => ({
    facts: { ...FACTS, ...facts },
    gate: {
      engine: "cloud-realtime",
      url: "wss://generativelanguage.googleapis.com/ws",
      surface: "auto",
      paused: false,
      paidAccess: false,
      freeProven: true,
      cloudKey: true,
      privacyMode: false,
      sessionConsent: true,
    } as never,
    cloud: { provider: "gemini", model: "" },
    router: {
      cloud: DEFAULT_CLOUD_SETTINGS,
      privacyMode: false,
      billingAllowsPaid: false,
      online: true,
    },
    persona: "You are FRIDAY, a calm assistant.",
    ...extra,
  });
  return {
    conv,
    request,
    sentTool,
    stops,
    voiceStops,
    startedWith,
    emit: (event: RealtimeServerEvent) => emit?.(event),
    muted: () => muted,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("who may start it", () => {
  it("is off by default and opens only in Auto, unmuted, unpaused, not halted, privacy off and with consent", () => {
    expect(liveConversationRefusals(FACTS)).toEqual([]);
    expect(liveConversationRefusals({ ...FACTS, enabled: false })).toContain(
      "Live conversation is off",
    );
    expect(liveConversationRefusals({ ...FACTS, surface: "chat" })).toContain(
      "only Auto mode opens the microphone",
    );
    expect(liveConversationRefusals({ ...FACTS, surface: "manual" })).toContain(
      "only Auto mode opens the microphone",
    );
    expect(liveConversationRefusals({ ...FACTS, muted: true })).toContain(
      "the microphone is muted",
    );
    expect(liveConversationRefusals({ ...FACTS, paused: true })).toContain("listening is paused");
    expect(liveConversationRefusals({ ...FACTS, halted: true })).toContain("Stop everything is on");
    expect(liveConversationRefusals({ ...FACTS, privacyMode: true })).toContain(
      "Keep speech on this PC is on",
    );
    expect(liveConversationRefusals({ ...FACTS, sessionConsent: false })[0]).toMatch(
      /not said yes/,
    );
  });

  it("a refused start opens nothing", async () => {
    const h = harness();
    for (const facts of [
      { enabled: false },
      { surface: "chat" as const },
      { muted: true },
      { privacyMode: true },
    ]) {
      expect((await h.conv.start(h.request(facts))).ok).toBe(false);
    }
    expect(h.startedWith).toHaveLength(0);
  });
});

describe("closing", () => {
  it("closes at once on each signal and says why", async () => {
    expect([...LIVE_CLOSE_SIGNALS]).toEqual(["mute", "pause", "halt", "leave-auto", "privacy"]);
    for (const signal of LIVE_CLOSE_SIGNALS) {
      const h = harness();
      expect(await h.conv.start(h.request())).toEqual({ ok: true });
      expect(h.conv.stats().running).toBe(true);
      await h.conv.close(signal);
      expect(h.conv.stats().running, signal).toBe(false);
      expect(h.voiceStops, signal).toHaveLength(1);
      expect(h.stops[0], signal).toMatch(/^owner stopped/);
      if (signal === "mute") expect(h.muted()).toBe(true);
    }
  });
});

describe("function calls", () => {
  it("every call goes to the approval callback; a refusal is sent back and nothing is run", async () => {
    const asked: string[] = [];
    const h = harness(async (call) => {
      asked.push(call.name);
      return call.name === "open_app"
        ? { ok: true, result: "opened" }
        : { ok: false, error: "needs your spoken yes" };
    });
    await h.conv.start(h.request({}, { tools: [{ name: "open_app" }, { name: "delete_file" }] }));
    h.emit({
      type: "response.function_call",
      calls: [
        { id: "a", name: "open_app", args: {} },
        { id: "b", name: "delete_file", args: { path: "x" } },
      ],
    });
    await tick();
    await tick();
    expect(asked).toEqual(["open_app", "delete_file"]);
    expect(h.sentTool).toEqual([
      { id: "a", name: "open_app", response: { result: "opened" } },
      { id: "b", name: "delete_file", response: { error: "needs your spoken yes" } },
    ]);
    expect(h.conv.stats()).toMatchObject({ calls: 2, approved: 1, refused: 1 });
  });

  it("with no tool gate connected nothing is ever approved", async () => {
    const h = harness();
    await h.conv.start(h.request());
    h.emit({ type: "response.function_call", calls: [{ id: "a", name: "run_shell", args: {} }] });
    await tick();
    expect(h.sentTool).toEqual([
      {
        id: "a",
        name: "run_shell",
        response: { error: "FRIDAY's tool gate is not connected, so nothing was run" },
      },
    ]);
    expect(h.conv.stats()).toMatchObject({ approved: 0, refused: 1 });
  });

  it("a gate that throws is a refusal, a cancelled call gets no answer, and a closed session sends nothing", async () => {
    let release: () => void = () => undefined;
    const h = harness((call) =>
      call.name === "boom"
        ? Promise.reject(new Error("gate down"))
        : new Promise((resolve) => (release = () => resolve({ ok: true, result: "done" }))),
    );
    await h.conv.start(h.request());
    h.emit({ type: "response.function_call", calls: [{ id: "x", name: "boom", args: {} }] });
    await tick();
    expect(h.sentTool[0]).toMatchObject({
      id: "x",
      response: { error: expect.stringMatching(/nothing was run/) },
    });
    h.emit({ type: "response.function_call", calls: [{ id: "slow", name: "slow", args: {} }] });
    h.emit({ type: "response.function_call_cancelled", ids: ["slow"] });
    release();
    await tick();
    expect(h.sentTool).toHaveLength(1);
    h.emit({ type: "response.function_call", calls: [{ id: "late", name: "slow", args: {} }] });
    await h.conv.close("halt");
    release();
    await tick();
    expect(h.sentTool).toHaveLength(1);
  });

  it("a call that arrives after the session closed is never handed to the tool gate", async () => {
    const asked: string[] = [];
    const h = harness(async (call) => (asked.push(call.id), { ok: true, result: "done" }));
    await h.conv.start(h.request());
    await h.conv.close("pause");
    h.emit({
      type: "response.function_call",
      calls: [{ id: "after", name: "open_app", args: {} }],
    });
    await tick();
    expect(asked).toEqual([]);
    expect(h.sentTool).toEqual([]);
  });

  it("a close while the connection is still opening wins: the session is stopped and never counts as running", async () => {
    const h = harness();
    const opening = h.conv.start(h.request());
    await h.conv.close("mute");
    const out = await opening;
    expect(out.ok).toBe(false);
    expect(h.conv.stats().running).toBe(false);
    // The voice was stopped for the close and again for the connection that finished opening after it.
    expect(h.voiceStops.length).toBeGreaterThanOrEqual(2);
    expect(h.muted()).toBe(true);
  });

  it("counts the provider's go-away notice", async () => {
    const h = harness();
    await h.conv.start(h.request());
    h.emit({ type: "session.go_away", timeLeftMs: 5000 });
    expect(h.conv.stats().goAway).toBe(1);
  });
});

describe("the system instruction", () => {
  it("is the persona and the digest with every SENSITIVE line left out", async () => {
    const text = liveInstructions(
      "You are FRIDAY.",
      "The owner likes tea.\nHis password is hunter2\n\nHe works late.",
      (line) => /password/i.test(line),
    );
    expect(text).toContain("You are FRIDAY.");
    expect(text).toContain("The owner likes tea.");
    expect(text).toContain("He works late.");
    expect(text).not.toContain("hunter2");
    // A filter that throws drops the line (fail closed).
    expect(
      liveInstructions("P", "secret line", () => {
        throw new Error("x");
      }),
    ).toBe("P");
    const h = harness();
    await h.conv.start(
      h.request(
        {},
        {
          memoryDigest: "my password is hunter2\nlikes tea",
          language: "hi-IN",
          vocabulary: ["FRIDAY"],
        },
      ),
    );
    const settings = h.startedWith[0]!.settings;
    expect(settings.instructions).not.toContain("hunter2");
    expect(settings).toMatchObject({ language: "hi-IN", vocabulary: ["FRIDAY"] });
    expect(h.startedWith[0]!.gate).toMatchObject({ surface: "auto", sessionConsent: true });
  });
});
