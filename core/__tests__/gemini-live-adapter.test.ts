/**
 * The Gemini Live adapter and pipe (electron/realtime-adapters.cjs, electron/realtime-session.cjs): the turn language,
 * session resumption and the server's go-away notice, voice activity detection, the custom vocabulary, function calls
 * mapped to FRIDAY's own events (and FRIDAY's answers back), no proactive or affective fields, the key in a header with
 * a single query-string fallback, and a provider-correct renewal. Stand-in sockets only; no live provider.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";
import { clientEvents, renewalAfterMs as tsRenewal } from "../../src/lib/friday/realtime-protocol";

pinKnowledgeClock();

const req = createRequire(import.meta.url);
const adapters = req("../../electron/realtime-adapters.cjs");
const sessions = req("../../electron/realtime-session.cjs");
const access = req("../../electron/model-access.cjs");

const setupOf = (model: string, session: Record<string, unknown>) =>
  adapters.createGeminiAdapter({ model }).encode({ type: "session.update", session })[0].setup;

describe("the Live setup", () => {
  it("sends the Hindi or the Indian English code only to a model that takes it, and no code the service does not know", () => {
    expect(setupOf("gemini-live-1", { language: "hi-IN" }).generationConfig.speechConfig).toEqual({
      languageCode: "hi",
    });
    expect(
      setupOf("gemini-4-live", { language: "hi-IN", voice: "Kore" }).generationConfig.speechConfig,
    ).toEqual({
      voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } },
      languageCode: "hi",
    });
    expect(setupOf("gemini-live-1", { language: "en-IN" }).generationConfig.speechConfig).toEqual({
      languageCode: "en-IN",
    });
    expect(
      setupOf("gemini-live-1", { language: "en-US" }).generationConfig.speechConfig,
    ).toBeUndefined();
    expect(
      setupOf("gemini-2.5-flash-native-audio-preview", { language: "hi-IN" }).generationConfig
        .speechConfig,
    ).toBeUndefined();
    expect(adapters.geminiLanguageCode("hi")).toBe("hi");
    expect(adapters.geminiLanguageCode("en-IN")).toBe("en-IN");
    expect(adapters.geminiLanguageCode("fr-FR")).toBeNull();
  });

  it("turns on voice activity detection, the sliding context window and resumption", () => {
    const setup = setupOf("gemini-live-1", {});
    expect(setup.realtimeInputConfig).toEqual({
      automaticActivityDetection: { silenceDurationMs: 600, prefixPaddingMs: 300 },
    });
    expect(setup.contextWindowCompression).toEqual({ slidingWindow: {} });
    expect(setup.sessionResumption).toEqual({});
    const resumed = adapters
      .createGeminiAdapter({ model: "gemini-live-1", resumeHandle: "H1" })
      .encode({ type: "session.update", session: {} })[0].setup;
    expect(resumed.sessionResumption).toEqual({ handle: "H1" });
  });

  it("passes the vocabulary (at most 100 words) and the function declarations", () => {
    const words = Array.from({ length: 140 }, (_, i) => `word${i}`);
    const setup = setupOf("gemini-live-1", {
      vocabulary: ["FRIDAY", " ", ...words],
      tools: [
        { name: "open_app", description: "Open an app", parameters: { type: "object" } },
        { name: "bad name!" },
      ],
    });
    expect(setup.inputAudioTranscription.customVocabulary[0]).toBe("FRIDAY");
    expect(setup.inputAudioTranscription.customVocabulary).toHaveLength(adapters.MAX_VOCABULARY);
    expect(setup.tools).toEqual([
      {
        functionDeclarations: [
          { name: "open_app", description: "Open an app", parameters: { type: "object" } },
        ],
      },
    ]);
  });

  it("never sends the proactive or affective fields", () => {
    const text = JSON.stringify(
      setupOf("gemini-live-1", {
        language: "hi-IN",
        voice: "Kore",
        instructions: "x",
        proactive_audio: true,
      }),
    );
    expect(text).not.toMatch(/proactiv|affective/i);
  });

  it("the renderer's Gemini start carries the language, vocabulary and tools only in the Gemini shape", () => {
    const start = clientEvents.startGemini({
      instructions: "Be FRIDAY.",
      language: "hi-IN",
      vocabulary: ["FRIDAY"],
      tools: [{ name: "open_app" }],
    });
    expect(start.session).toMatchObject({
      language: "hi-IN",
      vocabulary: ["FRIDAY"],
      tools: [{ name: "open_app" }],
    });
    expect(JSON.stringify(clientEvents.start({ instructions: "x" }))).not.toMatch(
      /vocabulary|tools/,
    );
  });
});

describe("server messages", () => {
  const ready = () => {
    const adapter = adapters.createGeminiAdapter({ model: "gemini-live-1" });
    adapter.encode({ type: "session.update", session: {} });
    adapter.decode({ setupComplete: {} });
    return adapter;
  };

  it("keeps the newest resumption handle and reports go-away with the time left", () => {
    const adapter = ready();
    adapter.decode({ sessionResumptionUpdate: { newHandle: "H2", resumable: true } });
    adapter.decode({ sessionResumptionUpdate: { newHandle: "H3", resumable: false } });
    expect(adapter.resumeHandle()).toBe("H2");
    expect(adapter.decode({ goAway: { timeLeft: "12.5s" } }).events).toEqual([
      { type: "session.go_away", timeLeftMs: 12_500 },
    ]);
  });

  it("maps a function call to FRIDAY's event, and FRIDAY's answer to a toolResponse", () => {
    const adapter = ready();
    const { events } = adapter.decode({
      toolCall: {
        functionCalls: [{ id: "c1", name: "open_app", args: { app: "notepad" } }, { id: "c2" }],
      },
    });
    expect(events).toEqual([
      {
        type: "response.function_call",
        calls: [{ id: "c1", name: "open_app", args: { app: "notepad" } }],
      },
    ]);
    expect(adapter.decode({ toolCallCancellation: { ids: ["c1"] } }).events).toEqual([
      { type: "response.function_call_cancelled", ids: ["c1"] },
    ]);
    expect(
      adapter.encode(
        clientEvents.toolResponse([{ id: "c1", name: "open_app", response: { error: "refused" } }]),
      ),
    ).toEqual([
      {
        toolResponse: {
          functionResponses: [{ id: "c1", name: "open_app", response: { error: "refused" } }],
        },
      },
    ]);
    expect(adapter.encode({ type: "tool.response", responses: [{ id: 1 }] })).toEqual([]);
  });
});

describe("words, pauses and answers beside the sound", () => {
  const ready = (model = "gemini-live-1") => {
    const adapter = adapters.createGeminiAdapter({ model });
    adapter.encode({ type: "session.update", session: {} });
    adapter.decode({ setupComplete: {} });
    return adapter;
  };

  it("words of an answer that come before its first sound open the answer and are kept", () => {
    const adapter = ready();
    expect(
      adapter.decode({ serverContent: { outputTranscription: { text: "Haan " } } }).events,
    ).toEqual([
      { type: "response.created" },
      { type: "response.audio_transcript.delta", delta: "Haan " },
    ]);
    // The sound that follows belongs to the same answer: nothing is opened (and so cleared) a second time.
    expect(
      adapter.decode({
        serverContent: { modelTurn: { parts: [{ inlineData: { data: "QQ==" } }] } },
      }).events,
    ).toEqual([{ type: "response.audio.delta", delta: "QQ==" }]);
  });

  it("an interruption keeps the words he said over the answer and forgets the question before", () => {
    const adapter = ready();
    adapter.decode({ serverContent: { inputTranscription: { text: "ek kahani sunao" } } });
    adapter.decode({ serverContent: { outputTranscription: { text: "Ek raja" } } });
    adapter.decode({ serverContent: { inputTranscription: { text: "ruko " } } });
    adapter.decode({ serverContent: { interrupted: true } });
    expect(
      adapter.decode({ serverContent: { inputTranscription: { text: "kal bolna" } } }).events[0],
    ).toMatchObject({ transcript: "ruko kal bolna" });
  });

  it("tells the service when the microphone pauses, and takes a turn in words", () => {
    const early = adapters.createGeminiAdapter({ model: "gemini-live-1" });
    early.encode({ type: "session.update", session: {} });
    expect(early.encode(clientEvents.text("hello"))).toEqual([]); // held until the service is ready
    expect(early.decode({ setupComplete: {} }).replies).toEqual([
      { realtimeInput: { text: "hello" } },
    ]);
    expect(early.encode(clientEvents.pause())).toEqual([
      { realtimeInput: { audioStreamEnd: true } },
    ]);
    expect(early.encode(clientEvents.text("  "))).toEqual([]);
  });

  it("asks for a late tool answer to wait for her sentence only where the model knows that", () => {
    const answer = clientEvents.toolResponse([
      { id: "c", name: "ask_friday", response: { result: "x" }, scheduling: "WHEN_IDLE" },
    ]);
    const sent = (model: string) =>
      ready(model).encode(answer)[0].toolResponse.functionResponses[0].scheduling;
    expect(sent("gemini-live-1")).toBe("WHEN_IDLE");
    expect(sent("gemini-3.1-flash-live-preview")).toBeUndefined();
  });

  it("the memory digest fits behind the persona, and only there is anything cut", () => {
    const long = clientEvents.startGemini({ instructions: "x".repeat(9_000) });
    expect(long.session.instructions).toHaveLength(8_000);
  });
});

class FakeSocket extends EventTarget {
  static made: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  constructor(
    public url: string,
    public options: { headers?: Record<string, string> } = {},
  ) {
    super();
    FakeSocket.made.push(this);
  }
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.dispatchEvent(new Event("close"));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
}

describe("the pipe", () => {
  it("sends the key in the x-goog-api-key header and keeps it out of the address", () => {
    FakeSocket.made = [];
    const pipe = sessions.createRealtimeSessions({ WebSocketImpl: FakeSocket });
    const out = pipe.startCloud("g", "gemini", "gemini-live-1", "SECRETKEY", {});
    expect(out).toMatchObject({ ok: true, renewAfterMs: 55 * 60_000 });
    expect(FakeSocket.made[0]!.url).not.toContain("SECRETKEY");
    expect(FakeSocket.made[0]!.options.headers).toEqual({ "x-goog-api-key": "SECRETKEY" });
    pipe.close("g");
  });

  it("falls back once to the query-string key when the header socket closes before it opened", () => {
    FakeSocket.made = [];
    const closes: string[] = [];
    let opens = 0;
    const pipe = sessions.createRealtimeSessions({ WebSocketImpl: FakeSocket });
    pipe.startCloud("g", "gemini", "gemini-live-1", "K", {
      onClose: (why: string) => closes.push(why),
      onOpen: () => (opens += 1),
    });
    FakeSocket.made[0]!.dispatchEvent(new Event("close"));
    expect(FakeSocket.made).toHaveLength(2);
    expect(FakeSocket.made[1]!.url).toContain("?key=K");
    expect(closes).toEqual([]);
    FakeSocket.made[1]!.open();
    expect(opens).toBe(1);
    expect(pipe.count()).toBe(1);
    // A second failure is a real close: no third socket.
    FakeSocket.made[1]!.dispatchEvent(new Event("close"));
    expect(FakeSocket.made).toHaveLength(2);
    expect(closes).toEqual(["closed"]);
    expect(pipe.count()).toBe(0);
  });

  it("what is sent while the socket still connects arrives when it opens, the setup first", () => {
    FakeSocket.made = [];
    const pipe = sessions.createRealtimeSessions({ WebSocketImpl: FakeSocket });
    pipe.startCloud("g", "gemini", "gemini-live-1", "K", {});
    const queued = { ok: true, queued: true };
    expect(pipe.send("g", { type: "input_audio_buffer.append", audio: "AAA" })).toEqual(queued);
    expect(pipe.send("g", { type: "session.update", session: { voice: "Leda" } })).toEqual(queued);
    // The header try is replaced by the query try: what was held goes with it.
    FakeSocket.made[0]!.dispatchEvent(new Event("close"));
    const socket = FakeSocket.made[1]!;
    socket.open();
    expect(socket.sent).toHaveLength(1);
    expect(
      JSON.parse(socket.sent[0]!).setup.generationConfig.speechConfig.voiceConfig
        .prebuiltVoiceConfig,
    ).toEqual({ voiceName: "Leda" });
    expect(FakeSocket.made[0]!.sent).toEqual([]);
    pipe.close("g");
  });

  it("the provider's close code and words reach the caller, without the key and not without end", () => {
    FakeSocket.made = [];
    const closes: unknown[] = [];
    const pipe = sessions.createRealtimeSessions({ WebSocketImpl: FakeSocket });
    pipe.startCloud("g", "gemini", "gemini-live-1", "SECRETKEY", {
      onClose: (why: string, info: unknown) => closes.push([why, info]),
    });
    const socket = FakeSocket.made[0]!;
    socket.open();
    socket.dispatchEvent(new Event("error"));
    socket.dispatchEvent(
      Object.assign(new Event("close"), {
        code: 1007,
        reason: `API key not valid: SECRETKEY ${"x".repeat(400)}`,
      }),
    );
    expect(closes).toHaveLength(1);
    const [why, info] = closes[0] as [string, { code: number; reason: string }];
    expect(why).toBe("error");
    expect(info.code).toBe(1007);
    expect(info.reason).toMatch(/^API key not valid: \[key\]/);
    expect(info.reason.length).toBeLessThanOrEqual(200);
  });

  it("a session FRIDAY closes itself is never retried", () => {
    FakeSocket.made = [];
    const pipe = sessions.createRealtimeSessions({ WebSocketImpl: FakeSocket });
    pipe.startCloud("g", "gemini", "gemini-live-1", "K", {});
    pipe.close("g");
    expect(FakeSocket.made).toHaveLength(1);
    expect(pipe.count()).toBe(0);
  });

  it("keeps the resumption handle for the next session, and forgets it on privacy or Stop everything", () => {
    FakeSocket.made = [];
    const pipe = sessions.createRealtimeSessions({ WebSocketImpl: FakeSocket });
    pipe.startCloud("g", "gemini", "gemini-live-1", "K", {});
    const first = FakeSocket.made[0]!;
    first.open();
    pipe.send("g", { type: "session.update", session: {} });
    first.dispatchEvent(
      Object.assign(new Event("message"), { data: JSON.stringify({ setupComplete: {} }) }),
    );
    first.dispatchEvent(
      Object.assign(new Event("message"), {
        data: JSON.stringify({
          sessionResumptionUpdate: { newHandle: "HANDLE9", resumable: true },
        }),
      }),
    );
    return new Promise<void>((resolve) => setTimeout(resolve, 20)).then(() => {
      pipe.close("g");
      pipe.startCloud("g2", "gemini", "gemini-live-1", "K", {});
      FakeSocket.made[1]!.open();
      pipe.send("g2", { type: "session.update", session: {} });
      expect(JSON.parse(FakeSocket.made[1]!.sent[0]!).setup.sessionResumption).toEqual({
        handle: "HANDLE9",
      });
      pipe.close("g2", { forget: true });
      pipe.startCloud("g3", "gemini", "gemini-live-1", "K", {});
      FakeSocket.made[2]!.open();
      pipe.send("g3", { type: "session.update", session: {} });
      expect(JSON.parse(FakeSocket.made[2]!.sent[0]!).setup.sessionResumption).toEqual({});
      pipe.close("g3");
    });
  });

  it("renews before the provider's own limit, the same in main and the renderer", () => {
    for (const [provider, model, ms] of [
      ["gemini", "gemini-live-1", 55 * 60_000],
      ["gemini", "gemini-4-live", 55 * 60_000],
      ["gemini", "gemini-2.5-flash-native-audio-preview", 9 * 60_000],
      ["openai", "gpt-realtime", 55 * 60_000],
      ["xai", "grok", 55 * 60_000],
    ] as const) {
      expect(adapters.renewalAfterMs(provider, model), `${provider} ${model}`).toBe(ms);
      expect(tsRenewal(provider, model), `${provider} ${model}`).toBe(ms);
    }
  });

  it("a used-up or retired model rests and the next free one is taken; a refused key rests nothing", () => {
    const isFree = (id: string) => access.modelFreeOnEvidence("gemini", id);
    const rows = ["gemini-3.8-live", "gemini-4-live", "gemini-live-1"].map((id) => ({
      name: `models/${id}`,
    }));
    const order = sessions.pickLiveModels(rows, isFree);
    expect(order).toEqual(["gemini-live-1", "gemini-4-live", "gemini-3.8-live"]);
    let at = 0;
    const rest = sessions.createModelRest({ now: () => at });
    const next = () => order.find((id: string) => !rest.resting(id));
    rest.note(next(), sessions.closedForModel({ code: 1007, reason: "API key not valid" }));
    expect(next()).toBe("gemini-live-1");
    rest.note(next(), sessions.closedForModel({ code: 1011, reason: "quota exceeded" }));
    expect(next()).toBe("gemini-4-live");
    rest.note(next(), sessions.closedForModel({ code: 1008, reason: "model is not found" }));
    expect(next()).toBe("gemini-3.8-live");
    at = 61_000;
    expect(next()).toBe("gemini-live-1");
    rest.note("gemini-live-1", "quota");
    at += 61_000; // the second refusal in a row rests twice as long
    expect(next()).toBe("gemini-3.8-live");
    rest.worked("gemini-live-1");
    expect(next()).toBe("gemini-live-1");
  });

  it("the default Live model is the newest free-proven one the provider lists, never a pinned id", () => {
    const isFree = (id: string) => access.modelFreeOnEvidence("gemini", id);
    const rows = [
      {
        name: "models/gemini-3.1-flash-live-preview",
        supportedGenerationMethods: ["bidiGenerateContent"],
      },
      { name: "models/gemini-live-1", supportedGenerationMethods: ["bidiGenerateContent"] },
      {
        name: "models/gemini-transcribe-live-1",
        supportedGenerationMethods: ["bidiGenerateContent"],
      },
      { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
    ];
    expect(sessions.pickLiveModel(rows, isFree)).toBe("gemini-live-1");
    expect(sessions.pickLiveModel(rows, () => false)).toBeNull();
    expect(sessions.pickLiveModel([], isFree)).toBeNull();
  });
});
