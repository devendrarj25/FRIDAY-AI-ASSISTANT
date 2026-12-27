/**
 * The Gemini ear: the streaming one (electron/gemini-ear.cjs) that gives live words and one finished sentence, closes
 * itself in a silence and before the provider's limit, and the one that reads a finished clip (electron/voice-cloud.cjs).
 * Both use the Models key in the main process and only a model proven free or covered by paid access. Stand-ins only.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createRealtimeStt } from "../../src/lib/friday/voice-engine/sarvam-realtime-stt";
import { createUtteranceArbiter } from "../../src/lib/friday/voice-engine/stt-authority";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";

pinKnowledgeClock();

const req = createRequire(import.meta.url);
const { createGeminiEar, IDLE_CLOSE_MS, SETTLE_MS } = req("../../electron/gemini-ear.cjs");
const { createRealtimeSessions, GEMINI_EAR, pickLiveEar } = req(
  "../../electron/realtime-session.cjs",
);
const voiceCloud = req("../../electron/voice-cloud.cjs");
const access = req("../../electron/model-access.cjs");

class Socket extends EventTarget {
  static made: Socket[] = [];
  readyState = 0;
  sent: Array<Record<string, any>> = [];
  constructor(
    public url: string,
    public options: { headers?: Record<string, string> } = {},
  ) {
    super();
    Socket.made.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  async says(value: unknown) {
    this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(value) }));
    await Promise.resolve().then(() => undefined);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  }
}

function ear(
  over: { gate?: () => { ok: boolean; key?: string; error?: string }; model?: string | null } = {},
) {
  Socket.made = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let n = 0;
  let at = 0;
  const events: Array<Record<string, unknown>> = [];
  const closes: Array<Record<string, unknown>> = [];
  const api = createGeminiEar({
    gate: over.gate ?? (() => ({ ok: true, key: "KEY" })),
    model: async () => (over.model === undefined ? "gemini-transcribe-live-1" : over.model),
    sessions: createRealtimeSessions({
      WebSocketImpl: Socket,
      providers: { gemini: GEMINI_EAR },
    }),
    setTimer: (fn: () => void, ms: number) => {
      timers.set((n += 1), { fn, ms });
      return n;
    },
    clearTimer: (id: number) => void timers.delete(id),
    now: () => at,
  });
  const run = (ms: number) => {
    for (const [id, timer] of [...timers])
      if (timer.ms === ms) {
        timers.delete(id);
        timer.fn();
      }
  };
  return {
    api,
    events,
    closes,
    run,
    tick: (ms: number) => (at += ms),
    open: async () => {
      const opening = api.open(
        "e1",
        { keyterms: ["FRIDAY"] },
        {
          onEvent: (e: Record<string, unknown>) => events.push(e),
          onClose: (c: Record<string, unknown>) => closes.push(c),
        },
      );
      for (let i = 0; i < 10 && !Socket.made.length; i += 1) await Promise.resolve();
      const socket = Socket.made[0]!;
      socket.open();
      await socket.says({ setupComplete: {} });
      return { out: await opening, socket };
    },
  };
}

describe("the streaming Gemini ear", () => {
  it("opens with a transcription setup, the names to listen for, and the key in a header only", async () => {
    const e = ear();
    const { out, socket } = await e.open();
    expect(out).toEqual({ ok: true, id: "e1", kind: "stt", model: "gemini-transcribe-live-1" });
    expect(socket.sent[0]).toEqual({
      setup: {
        model: "models/gemini-transcribe-live-1",
        generationConfig: { responseModalities: ["TEXT"] },
        inputAudioTranscription: { languageCodes: [], customVocabulary: ["FRIDAY"] },
      },
    });
    expect(socket.url).not.toContain("KEY");
    expect(e.api.send("e1", { type: "audio", audioBase64: "AAAA" })).toEqual({ ok: true });
    expect(socket.sent[1]).toEqual({
      realtimeInput: { audio: { data: "AAAA", mimeType: "audio/pcm;rate=16000" } },
    });
    e.api.send("e1", { type: "flush" });
    expect(socket.sent[2]).toEqual({ realtimeInput: { audioStreamEnd: true } });
    // Sound and its end, nothing else: no words of his or hers can go up through the ear.
    expect(e.api.send("e1", { type: "text", text: "my password" }).ok).toBe(false);
    expect(socket.sent).toHaveLength(3);
  });

  it("gives live words, then one finished sentence from pieces that settle one after the other", async () => {
    const e = ear();
    const { socket } = await e.open();
    await socket.says({ serverContent: { interimInputTranscription: { text: "kal ka" } } });
    await socket.says({ serverContent: { inputTranscription: { text: "Kal ka mausam " } } });
    await socket.says({ serverContent: { inputTranscription: { text: "batao" } } });
    expect(e.events).toEqual([{ type: "partial", text: "kal ka" }]);
    e.run(SETTLE_MS);
    expect(e.events.at(-1)).toEqual({ type: "final", text: "Kal ka mausam batao" });
    expect(e.events.filter((x) => x["type"] === "final")).toHaveLength(1);
  });

  it("closes in a silence as idle, and in a pause before the provider's own limit", async () => {
    const quiet = ear();
    await quiet.open();
    quiet.run(IDLE_CLOSE_MS);
    expect(quiet.closes).toEqual([{ code: 0, reason: "idle", retry: false }]);
    expect(quiet.api.count()).toBe(0);
    const long = ear();
    const { socket } = await long.open();
    long.tick(9.5 * 60_000);
    await socket.says({ serverContent: { inputTranscription: { text: "bas" } } });
    long.run(SETTLE_MS);
    expect(long.events.at(-1)).toEqual({ type: "final", text: "bas" });
    expect(long.closes[0]).toMatchObject({ reason: "idle" });
  });

  it("a refused gate or no free model opens no socket, and a stop while the list is read wins", async () => {
    const shut = ear({ gate: () => ({ ok: false, error: "Keep speech on this PC is on" }) });
    expect(await shut.api.open("e1", {}, {})).toEqual({
      ok: false,
      error: "Keep speech on this PC is on",
    });
    const none = ear({ model: null });
    expect((await none.api.open("e1", {}, {})).error).toMatch(/no free streaming ear/);
    const stopped = ear();
    const opening = stopped.api.open("e1", {}, {});
    stopped.api.closeAll();
    expect((await opening).ok).toBe(false);
    expect(Socket.made).toHaveLength(0);
  });

  it("a stop from outside the page closes it and says so, so the next words can open a new one", async () => {
    const e = ear();
    await e.open();
    e.api.closeAll();
    expect(e.api.count()).toBe(0);
    expect(e.closes).toEqual([{ code: 0, reason: "idle", retry: false }]);
    // the page's own close needs no echo
    const own = ear();
    await own.open();
    own.api.close("e1");
    expect(own.closes).toEqual([]);
  });

  it("picks the newest free live transcription model, never a talking one", () => {
    const free = (id: string) => access.modelFreeOnEvidence("gemini", id);
    const rows = [
      "gemini-live-1",
      "gemini-3.5-transcribe-live",
      "gemini-transcribe-live-1",
      "gemini-transcribe-1",
    ].map((id) => ({ name: `models/${id}` }));
    expect(pickLiveEar(rows, free)).toBe("gemini-transcribe-live-1");
    expect(pickLiveEar(rows, () => false)).toBeNull();
  });
});

describe("the renderer reads it like the other stream", () => {
  it("asks for the provider, hands the finished sentence on once, and an idle close is no failure", async () => {
    const on: Record<string, (payload: any) => void> = {};
    const sent: unknown[] = [];
    const opened = vi.fn(async (id: string, _kind: string, _options: Record<string, unknown>) => {
      queueMicrotask(() => on["opened"]!({ id }));
      return { ok: true };
    });
    const finals: string[] = [];
    const states: string[] = [];
    const stt = createRealtimeStt({
      api: {
        voiceStreamOpen: opened,
        voiceStreamSend: async (_id: string, message: unknown) => (
          sent.push(message),
          { ok: true }
        ),
        voiceStreamClose: async () => ({ ok: true }),
        onVoiceStreamOpened: (cb: any) => ((on["opened"] = cb), () => undefined),
        onVoiceStreamEvent: (cb: any) => ((on["event"] = cb), () => undefined),
        onVoiceStreamClosed: (cb: any) => ((on["closed"] = cb), () => undefined),
      } as never,
      sessionId: "auto",
      onTranscript: () => undefined,
      onFinalTurn: (final) => finals.push(final.text),
      onStatus: (status) => states.push(status),
    });
    await stt.start({ provider: "gemini" });
    await Promise.resolve();
    const id = opened.mock.calls[0]![0];
    expect(opened.mock.calls[0]![2]).toMatchObject({ provider: "gemini" });
    on["event"]!({ id, event: { type: "final", text: "haan bolo" } });
    expect(finals).toEqual(["haan bolo"]);
    stt.flush();
    expect(sent).toEqual([{ type: "flush" }]);
    on["closed"]!({ id, code: 0, retry: false, reason: "idle" });
    expect(states.at(-1)).toBe("closed");
  });

  it("its sentence is the turn and the copy of this PC's ear is dropped; without it the local text stands", () => {
    const turns: Array<{ text: string; source: string }> = [];
    let clock = 0;
    let fire: () => void = () => undefined;
    const arbiter = createUtteranceArbiter({
      authority: () => "gemini",
      cloudHealthy: () => true,
      gate: () => ({ ok: true }),
      submit: (u) => turns.push({ text: u.text, source: u.source }),
      now: () => clock,
      setTimer: (fn) => ((fire = fn), 1),
      clearTimer: () => undefined,
    });
    arbiter.local("kal ka mosam batao");
    arbiter.cloudFinal("kal ka mausam batao");
    expect(turns).toEqual([{ text: "kal ka mausam batao", source: "gemini" }]);
    clock = 10_000;
    arbiter.local("aur kya");
    fire();
    expect(turns.at(-1)).toEqual({ text: "aur kya", source: "local" });
  });
});

describe("a PC with no ear of its own, and only a free Gemini key", () => {
  it("still hears: the speech engine finds the lane, hands the clip over and takes its words", async () => {
    const stt = req("../../electron/stt.cjs");
    const models = req("../../electron/models.cjs");
    const paths = req("../../electron/friday-paths.cjs");
    const restore = [
      vi.spyOn(models, "readKeys").mockImplementation(() => ({ gemini: "GKEY" })),
      vi.spyOn(paths, "root").mockImplementation(() => "/no/such/friday"),
      vi.spyOn(fs, "writeFileSync").mockImplementation(() => undefined),
      vi.spyOn(fs, "rmSync").mockImplementation(() => undefined),
      vi.spyOn(fs.promises, "readFile").mockImplementation((async () => Buffer.alloc(64)) as never),
    ];
    const asked: unknown[][] = [];
    try {
      stt.useForTests({
        python: async () => null,
        run: async () => ({ ok: false, stdout: "", stderr: "no python" }),
      });
      stt.setSarvamLane({
        gate: () => ({ ok: true }),
        transcribe: async (...args: unknown[]) => {
          asked.push(args);
          return { ok: true, text: "namaste friday", model: "gemini-transcribe-1" };
        },
      });
      stt.setCloudGate((provider: string) => ({ ok: provider === "gemini" }));
      stt.setRoute(() => "cloud");
      const out = await stt.transcribe({ audioBytes: new Uint8Array(64), localOnly: false });
      expect(out).toMatchObject({ ok: true, text: "namaste friday", engine: "cloud:gemini" });
      expect(asked[0]![0]).toBe("gemini");
      expect(asked[0]![1]).toMatchObject({ mime: expect.stringMatching(/^audio\//) });
      // The key itself is never handed around for this lane.
      expect(JSON.stringify(asked)).not.toContain("GKEY");
    } finally {
      stt.setCloudGate(null);
      stt.setSarvamLane(null);
      stt.setRoute(null);
      stt.useForTests();
      for (const spy of restore) spy.mockRestore();
    }
  });
});

describe("the Gemini ear for one finished clip", () => {
  const make = (over: { paid?: boolean; refuse?: string; answer?: unknown } = {}) => {
    const calls: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
    const api = voiceCloud.createVoiceCloud({
      getSecret: () => "",
      getModelKey: () => "GKEY",
      modelIsFree: (p: string, m: string) => access.modelFreeOnEvidence(p, m),
      paidUnlocked: () => false,
      earUsage: { refusal: () => over.refuse ?? null },
      prefs: () => ({
        earMode: "cloud",
        cloudVoice: { cloudEnabled: true, allowedProviders: ["gemini"] },
      }),
      fetchImpl: async (url: string, init: any) => {
        if (init.method === "GET")
          return {
            ok: true,
            json: async () => ({
              models: [
                { name: "models/gemini-3.5-transcribe" },
                { name: "models/gemini-transcribe-1" },
                { name: "models/gemini-transcribe-live-1" },
              ],
            }),
          };
        calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return {
          ok: true,
          json: async () =>
            over.answer ?? {
              steps: [{ content: [{ type: "text", text: "मुझे report भेज दो" }] }],
            },
        };
      },
    });
    return { api, calls };
  };
  const clip = Buffer.alloc(3200, 1).toString("base64");

  it("sends the clip to the newest free transcription model and returns the words", async () => {
    const { api, calls } = make();
    const out = await api.transcribe("gemini", { audioBase64: clip, vocabulary: ["FRIDAY"] });
    expect(out).toMatchObject({
      ok: true,
      model: "gemini-transcribe-1",
      text: "मुझे report भेज दो",
    });
    expect(calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(calls[0]!.headers["x-goog-api-key"]).toBe("GKEY");
    expect(calls[0]!.body).toEqual({
      model: "gemini-transcribe-1",
      input: [{ type: "audio", data: clip, mime_type: "audio/wav" }],
      generation_config: {
        transcription_config: { language_codes: [], custom_vocabulary: ["FRIDAY"] },
      },
    });
  });

  it("keeps to his limits, and an answer without words is an empty line, not an error", async () => {
    const over = make({ refuse: "daily quota used up or not set" });
    expect(await over.api.transcribe("gemini", { audioBase64: clip })).toEqual({
      ok: false,
      error: "daily quota used up or not set",
    });
    expect(over.calls).toHaveLength(0);
    const silent = make({ answer: { steps: [] } });
    expect(await silent.api.transcribe("gemini", { audioBase64: clip })).toMatchObject({
      ok: true,
      text: "",
    });
  });
});
