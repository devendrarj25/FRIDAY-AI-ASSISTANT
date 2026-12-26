import { describe, expect, it } from "vitest";
import { startRealtime } from "../../src/lib/friday/realtime-client";
import type { GateInput } from "../../src/lib/friday/realtime-protocol";

const local: GateInput = {
  engine: "local-speech-to-speech",
  url: "ws://127.0.0.1:8123/v1/realtime",
  surface: "auto",
  paused: false,
  paidAccess: false,
  cloudKey: false,
  privacyMode: true,
  sessionConsent: false,
  halted: false,
};

/** An engine that begins the session when it gets the settings, as every real one does (`answers: false`: never). */
function fakeBridge(answers = true) {
  const sent: { type: string; [k: string]: unknown }[] = [];
  let openId = "";
  let push: (payload: { id: string; event: { type: string } }) => void = () => undefined;
  let close: (payload: {
    id: string;
    reason: string;
    code?: number;
    detail?: string;
  }) => void = () => undefined;
  let closedId = "";
  return {
    sent,
    emit: (event: { type: string; [k: string]: unknown }) => push({ id: "t1", event }),
    drop: (reason: string, more: { code?: number; detail?: string } = {}) =>
      close({ id: "t1", reason, ...more }),
    closedId: () => closedId,
    bridge: {
      realtimeOpen: async () => ({ ok: true }),
      realtimeSend: async (id: string, event: unknown) => {
        openId = id;
        sent.push(event as { type: string });
        if (answers && (event as { type: string }).type === "session.update")
          queueMicrotask(() => push({ id: openId, event: { type: "session.created" } }));
        return { ok: true };
      },
      realtimeClose: async (id: string) => {
        closedId = id;
        return { ok: true };
      },
      onRealtimeEvent: (cb: typeof push) => {
        push = cb;
        return () => undefined;
      },
      onRealtimeClosed: (cb: typeof close) => {
        close = cb;
        return () => undefined;
      },
    },
  };
}

describe("realtime client", () => {
  it("opens nothing when the gate says no, and gives the reasons", async () => {
    const fake = fakeBridge();
    const out = await startRealtime({
      gate: { ...local, surface: "manual" },
      settings: { instructions: "x" },
      bridge: fake.bridge,
      id: "t1",
    });
    expect(out).toMatchObject({ ok: false, reasons: [expect.stringMatching(/Auto mode/)] });
    expect(fake.sent).toEqual([]);
  });

  it("asks for a provider and a model before a cloud session, and chooses neither", async () => {
    const fake = fakeBridge();
    const gate = {
      ...local,
      engine: "cloud-realtime" as const,
      url: "wss://api.example.com/v1/realtime",
      paidAccess: true,
      cloudKey: true,
      privacyMode: false,
      sessionConsent: true,
    };
    const base = { gate, settings: { instructions: "x" }, bridge: fake.bridge, id: "t1" };
    expect(await startRealtime(base)).toMatchObject({
      ok: false,
      reasons: [expect.stringMatching(/name the cloud provider/)],
    });
    expect(
      await startRealtime({ ...base, cloud: { provider: "openai", model: " " } }),
    ).toMatchObject({
      ok: false,
      reasons: [expect.stringMatching(/name the realtime model/)],
    });
    expect(fake.sent).toEqual([]);
  });

  it("a free-proven Gemini Live session may leave the model to main; a paid engine never may", async () => {
    const fake = fakeBridge();
    const calls: unknown[][] = [];
    const bridge = {
      ...fake.bridge,
      realtimeOpenCloud: async (...args: unknown[]) => (calls.push(args), { ok: true }),
    };
    const gate = {
      ...local,
      engine: "cloud-realtime" as const,
      url: "wss://generativelanguage.googleapis.com/ws",
      paidAccess: false,
      freeProven: true,
      cloudKey: true,
      privacyMode: false,
      sessionConsent: true,
    };
    const paid = await startRealtime({
      gate,
      cloud: { provider: "openai", model: "" },
      settings: { instructions: "x" },
      bridge,
      id: "p1",
    });
    expect(paid).toMatchObject({
      ok: false,
      reasons: [expect.stringMatching(/name the realtime model/)],
    });
    const out = await startRealtime({
      gate,
      cloud: { provider: "gemini", model: "" },
      settings: { instructions: "x", language: "hi-IN", vocabulary: ["FRIDAY"] },
      bridge,
      id: "g1",
    });
    expect(out.ok).toBe(true);
    expect(calls).toEqual([["g1", "gemini", "", true]]);
    // The Gemini shape carries the turn language and the vocabulary for the adapter.
    expect(fake.sent[0]).toMatchObject({
      type: "session.update",
      session: { language: "hi-IN", vocabulary: ["FRIDAY"] },
    });
  });

  it("opens a cloud session through the main process with the consent flag, and never a key", async () => {
    const fake = fakeBridge();
    const calls: unknown[][] = [];
    const bridge = {
      ...fake.bridge,
      realtimeOpenCloud: async (...args: unknown[]) => (calls.push(args), { ok: true }),
    };
    const out = await startRealtime({
      gate: {
        ...local,
        engine: "cloud-realtime",
        url: "wss://api.example.com/v1/realtime",
        paidAccess: true,
        cloudKey: true,
        privacyMode: false,
        sessionConsent: true,
      },
      cloud: { provider: "openai", model: "some-realtime-model" },
      settings: { instructions: "x" },
      bridge,
      id: "t2",
    });
    expect(out.ok).toBe(true);
    expect(calls).toEqual([["t2", "openai", "some-realtime-model", true]]);
    expect(fake.sent[0]?.type).toBe("session.update");
  });

  it("does not open a cloud connection when the gate refuses, even with a provider named", async () => {
    const fake = fakeBridge();
    let opened = false;
    const out = await startRealtime({
      gate: {
        ...local,
        engine: "cloud-realtime",
        url: "wss://api.example.com/x",
        sessionConsent: false,
      },
      cloud: { provider: "openai", model: "m" },
      settings: { instructions: "x" },
      bridge: { ...fake.bridge, realtimeOpenCloud: async () => ((opened = true), { ok: true }) },
    });
    expect(out.ok).toBe(false);
    expect(opened).toBe(false);
  });

  it("runs a turn: settings first, audio out to the caller, then a barge-in cuts the item where it was heard", async () => {
    const fake = fakeBridge();
    const played: string[] = [];
    const out = await startRealtime({
      gate: local,
      settings: { instructions: "Be brief." },
      onAudio: (c) => played.push(c),
      bridge: fake.bridge,
      id: "t1",
    });
    if (!out.ok) throw new Error("should have opened");
    expect(fake.sent[0]?.type).toBe("session.update");
    fake.emit({ type: "session.created" });
    fake.emit({ type: "response.created" });
    fake.emit({ type: "response.output_item.added", item: { id: "item_7" } });
    fake.emit({ type: "response.audio.delta", delta: "AAA=" });
    fake.emit({ type: "response.audio.delta", delta: "BBB=" });
    expect(played).toEqual(["AAA=", "BBB="]);
    await out.handle.sendAudio("CCC=");
    expect(fake.sent.at(-1)).toEqual({ type: "input_audio_buffer.append", audio: "CCC=" });
    await out.handle.bargeIn(430);
    expect(fake.sent.slice(-2)).toEqual([
      { type: "response.cancel" },
      {
        type: "conversation.item.truncate",
        item_id: "item_7",
        content_index: 0,
        audio_end_ms: 430,
      },
    ]);
  });

  it("stops and tells the caller when the engine fails or the pipe drops", async () => {
    const fake = fakeBridge();
    const reasons: string[] = [];
    const out = await startRealtime({
      gate: local,
      settings: { instructions: "x" },
      onStop: (r) => reasons.push(r),
      bridge: fake.bridge,
      id: "t1",
    });
    if (!out.ok) throw new Error("should have opened");
    fake.emit({ type: "error", error: { message: "model not loaded" } } as never);
    await new Promise((r) => setTimeout(r, 0));
    expect(reasons[0]).toBe("model not loaded");
    expect(fake.closedId()).toBe("t1");
    await out.handle.sendAudio("DDD=");
    expect(fake.sent.some((e) => e["audio"] === "DDD=")).toBe(false);
  });

  it("is not started until the engine says so: no answer in time is a failed start, and it is hung up", async () => {
    const fake = fakeBridge(false);
    const out = await startRealtime({
      gate: local,
      settings: { instructions: "x" },
      bridge: fake.bridge,
      id: "t1",
      startLimitMs: 20,
    });
    expect(out).toMatchObject({ ok: false, failure: { why: "timeout" } });
    expect(fake.closedId()).toBe("t1");
  });

  it("an engine that closes before it began gives its own code and words, once", async () => {
    const fake = fakeBridge(false);
    const stops: string[] = [];
    const starting = startRealtime({
      gate: local,
      settings: { instructions: "x" },
      onStop: (r) => stops.push(r),
      bridge: fake.bridge,
      id: "t1",
    });
    await new Promise((r) => setTimeout(r, 0));
    fake.drop("closed", { code: 1007, detail: "API key not valid" });
    expect(await starting).toEqual({
      ok: false,
      reasons: ["API key not valid"],
      failure: { code: 1007, text: "API key not valid" },
    });
    expect(stops).toEqual([]);
  });

  it("settings that could not be sent are a failed start, not a session that hears nothing", async () => {
    const fake = fakeBridge();
    const out = await startRealtime({
      gate: local,
      settings: { instructions: "x" },
      bridge: { ...fake.bridge, realtimeSend: async () => ({ ok: false, error: "not open" }) },
      id: "t1",
    });
    expect(out).toMatchObject({ ok: false, reasons: [expect.stringMatching(/settings/)] });
  });

  it("a stop while it waits for the engine ends the start at once", async () => {
    const fake = fakeBridge(false);
    const stop = new AbortController();
    const starting = startRealtime({
      gate: local,
      settings: { instructions: "x" },
      bridge: fake.bridge,
      id: "t1",
      signal: stop.signal,
    });
    await new Promise((r) => setTimeout(r, 0));
    stop.abort();
    expect(await starting).toMatchObject({ ok: false });
    expect(fake.closedId()).toBe("t1");
  });

  it("speech over sound that is still in the speaker is a barge-in although the engine is done", async () => {
    const fake = fakeBridge();
    let flushed = 0;
    const played: string[] = [];
    const out = await startRealtime({
      gate: local,
      settings: { instructions: "x" },
      onAudio: (c) => played.push(c),
      onBargeIn: () => ((flushed += 1), 700),
      isAudible: () => true,
      bridge: fake.bridge,
      id: "t1",
    });
    expect(out.ok).toBe(true);
    fake.emit({ type: "response.created" });
    fake.emit({ type: "response.audio.delta", delta: "A" });
    fake.emit({ type: "response.done" });
    fake.emit({ type: "input_audio_buffer.speech_started" });
    expect(flushed).toBe(1);
    // A late piece of the answer he cut is not played; the next answer is.
    fake.emit({ type: "response.audio.delta", delta: "B" });
    fake.emit({ type: "response.created" });
    fake.emit({ type: "response.audio.delta", delta: "C" });
    expect(played).toEqual(["A", "C"]);
  });

  it("an engine that refuses the listener's model gets the settings once more without it", async () => {
    const fake = fakeBridge();
    const out = await startRealtime({
      gate: local,
      settings: { instructions: "x" },
      bridge: fake.bridge,
      id: "t1",
    });
    expect(out.ok).toBe(true);
    const refusal = {
      type: "error",
      error: { message: "Invalid value", param: "session.input_audio_transcription.model" },
    };
    fake.emit(refusal);
    expect(fake.sent.map((e) => e.type)).toEqual(["session.update", "session.update"]);
    expect(fake.sent[1]!["session"]).not.toHaveProperty("input_audio_transcription");
    if (out.ok) expect(out.handle.session().state).toBe("listening");
  });

  it("says the desktop app is needed when there is no bridge", async () => {
    const out = await startRealtime({ gate: local, settings: { instructions: "x" }, bridge: {} });
    expect(out).toMatchObject({ ok: false, reasons: [expect.stringMatching(/desktop app/)] });
  });
});
