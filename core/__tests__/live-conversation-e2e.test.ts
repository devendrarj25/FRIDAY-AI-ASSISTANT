/**
 * The Live conversation from the microphone frame to the caption, with every real part in between: the main process's
 * session pipe and Gemini adapter (electron/realtime-session.cjs) on a real WebSocket to a fake Google that is slow to
 * open, the renderer's realtime client, the voice session, the player and the conversation. Only Google, the sound card,
 * the microphone and the clock of the speaker are stand-ins. Each part had green tests of its own while the lane could
 * not start at all, because its first message was sent before the socket was open: this is the test for the whole road.
 */
import { createRequire } from "node:module";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import type { Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  LiveConversation,
  type LiveConversationDeps,
  type LiveConversationRequest,
  type LiveTurn,
} from "../../src/lib/friday/voice-engine/live-conversation";
import { createRealtimeVoice } from "../../src/lib/friday/voice-engine/realtime-voice";
import { classifyLiveFailure } from "../../src/lib/friday/voice-engine/live-status";
import {
  PcmPlayback,
  type ContextLike,
} from "../../src/lib/friday/voice-engine/playback-scheduler";
import { startRealtime } from "../../src/lib/friday/realtime-client";
import {
  DEFAULT_CLOUD_SETTINGS,
  UsageLedger,
} from "../../src/lib/friday/voice-engine/voice-provider-router";
import { pcm16ToBase64 } from "../../src/lib/friday/voice-engine/audio-format";

const require_ = createRequire(import.meta.url);
const { createRealtimeSessions, createModelRest, closedForModel, pickLiveModels } = require_(
  path.resolve(import.meta.dirname, "../../electron/realtime-session.cjs"),
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(5);
  return check();
};

type Wire = {
  setup?: Record<string, any>;
  realtimeInput?: { audio?: { data: string }; audioStreamEnd?: boolean; text?: string };
  toolResponse?: { functionResponses: Array<Record<string, any>> };
};

/** A fake BidiGenerateContent: takes `openAfterMs` for the handshake and answers a setup with setupComplete. */
async function fakeGoogle(openAfterMs: number) {
  const talks: Array<{
    got: Wire[];
    send: (value: unknown) => void;
    close: (code: number, why: string) => void;
  }> = [];
  const frame = (opcode: number, body: Buffer) => {
    if (body.length < 126) return Buffer.concat([Buffer.from([0x80 | opcode, body.length]), body]);
    const head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(body.length), 2);
    return Buffer.concat([head, body]);
  };
  const server = http.createServer();
  const sockets = new Set<Socket>();
  let refuse: { code: number; why: string } | null = null;
  server.on("upgrade", (req, raw) => {
    const socket = raw as unknown as Socket;
    sockets.add(socket);
    socket.on("error", () => undefined);
    setTimeout(() => {
      const accept = crypto
        .createHash("sha1")
        .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      const talk = {
        got: [] as Wire[],
        // Google sends its JSON in binary frames.
        send: (value: unknown) => void socket.write(frame(2, Buffer.from(JSON.stringify(value)))),
        close: (code: number, why: string) => {
          const body = Buffer.alloc(2 + Buffer.byteLength(why));
          body.writeUInt16BE(code, 0);
          body.write(why, 2);
          socket.end(frame(8, body));
        },
      };
      talks.push(talk);
      if (refuse) {
        const { code, why } = refuse;
        refuse = null;
        talk.close(code, why);
        return;
      }
      let rest = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        rest = Buffer.concat([rest, chunk]);
        for (;;) {
          if (rest.length < 2) return;
          let length = rest[1]! & 127;
          let at = 2;
          if (length === 126) {
            if (rest.length < 4) return;
            length = rest.readUInt16BE(2);
            at = 4;
          } else if (length === 127) {
            if (rest.length < 10) return;
            length = Number(rest.readBigUInt64BE(2));
            at = 10;
          }
          if (rest.length < at + 4 + length) return;
          const mask = rest.subarray(at, at + 4);
          const body = Buffer.from(rest.subarray(at + 4, at + 4 + length));
          for (let i = 0; i < body.length; i += 1) body[i] = body[i]! ^ mask[i % 4]!;
          const opcode = rest[0]! & 15;
          rest = rest.subarray(at + 4 + length);
          if (opcode !== 1) continue;
          const message = JSON.parse(body.toString("utf8")) as Wire;
          talk.got.push(message);
          if (message.setup) talk.send({ setupComplete: {} });
        }
      });
    }, openAfterMs);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/`,
    talks,
    refuseNext: (code: number, why: string) => (refuse = { code, why }),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const MODELS = [
  { name: "models/gemini-4-live", supportedGenerationMethods: ["bidiGenerateContent"] },
  { name: "models/gemini-live-1", supportedGenerationMethods: ["bidiGenerateContent"] },
  { name: "models/gemini-transcribe-live-1", supportedGenerationMethods: ["bidiGenerateContent"] },
];

const REQUEST: LiveConversationRequest = {
  facts: {
    enabled: true,
    surface: "auto",
    muted: false,
    paused: false,
    halted: false,
    privacyMode: false,
    sessionConsent: true,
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
    sessionConsent: true,
    halted: false,
  },
  cloud: { provider: "gemini", model: "" },
  router: {
    cloud: {
      ...DEFAULT_CLOUD_SETTINGS,
      cloudEnabled: true,
      allowedProviders: ["gemini"],
      keyPresent: { gemini: true },
      dailyRequests: 50,
      monthlyRequests: 500,
      monthlyAudioMinutes: 100,
      mode: "cloud",
    },
    privacyMode: false,
    billingAllowsPaid: false,
    online: true,
  },
  persona: "You are FRIDAY.",
  voice: "Laomedeia",
  language: "hi-IN",
  vocabulary: ["FRIDAY"],
};

let clean: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const end of clean.splice(0).reverse()) await end();
  clean = [];
});

/** The app around the parts: the IPC of main.cjs, a speaker on a hand-moved clock, a microphone fed by hand. */
async function app(over: Partial<LiveConversationDeps> = {}, openAfterMs = 120) {
  const google = await fakeGoogle(openAfterMs);
  clean.push(google.close);
  class Redirect extends WebSocket {
    constructor(_url: string, options?: unknown) {
      super(google.url, options as never);
    }
  }
  const sessions = createRealtimeSessions({ WebSocketImpl: Redirect });
  clean.push(() => void sessions.closeAll({ forget: true }));
  const rest = createModelRest();
  const opened: string[] = [];
  const onEvent = new Set<(p: { id: string; event: { type: string } }) => void>();
  const onClosed = new Set<
    (p: { id: string; reason: string; code?: number; detail?: string }) => void
  >();
  const bridge = {
    realtimeOpen: async () => ({ ok: false }),
    realtimeOpenCloud: async (id: string) => {
      const model = (pickLiveModels(MODELS, () => true) as string[]).find((m) => !rest.resting(m));
      if (!model)
        return { ok: false, code: "quota-provider", error: "every live model is used up" };
      opened.push(model);
      return sessions.startCloud(id, "gemini", model, "SECRET-KEY", {
        onEvent: (event: { type: string }) => onEvent.forEach((cb) => cb({ id, event })),
        onClose: (reason: string, info: { code: number; reason: string }) => {
          rest.note(model, closedForModel(info));
          onClosed.forEach((cb) => cb({ id, reason, code: info?.code, detail: info?.reason }));
        },
      });
    },
    realtimeSend: async (id: string, event: unknown) => sessions.send(id, event),
    realtimeClose: async (id: string) => sessions.close(id),
    onRealtimeEvent: (cb: Parameters<typeof onEvent.add>[0]) => {
      onEvent.add(cb);
      return () => void onEvent.delete(cb);
    },
    onRealtimeClosed: (cb: Parameters<typeof onClosed.add>[0]) => {
      onClosed.add(cb);
      return () => void onClosed.delete(cb);
    },
  };

  let speakerS = 0;
  let stopped = 0;
  const context = {
    get currentTime() {
      return speakerS;
    },
    destination: {},
    createBuffer: () => ({ copyToChannel: () => undefined }),
    createBufferSource: () => ({
      buffer: null,
      connect: () => undefined,
      start: () => undefined,
      stop: () => void (stopped += 1),
      onended: null,
    }),
  } as unknown as ContextLike;
  let tap: (s: ArrayLike<number>, rate: number, at: number) => void = () => undefined;
  let mayHear = false;
  let id = 0;
  const captions: Array<{ who: string; text: string; partial: boolean }> = [];
  const phases: string[] = [];
  const turns: LiveTurn[] = [];
  const lines: string[] = [];
  const live = new LiveConversation({
    createVoice: (start) =>
      createRealtimeVoice({
        start,
        subscribe: (fn) => {
          tap = fn;
          return () => void (tap = () => undefined);
        },
        streamAllowed: () => mayHear,
        playback: new PcmPlayback(context, { rate: 24_000, maxQueuedMs: 120_000, edgeFadeMs: 4 }),
        ledger: new UsageLedger(),
        recovery: {
          max: 1,
          baseMs: 10,
          worthIt: (failure) =>
            ["dropped", "quota-provider"].includes(classifyLiveFailure(failure)),
        },
      }),
    start: (input) => startRealtime({ ...input, bridge: bridge as never, id: `t${(id += 1)}` }),
    onStatus: (status) => lines.push(`${status.phase}:${status.code}`),
    onPhase: (phase) => phases.push(phase),
    onCaption: (who, text, partial) => captions.push({ who, text, partial }),
    onTurn: (turn) => turns.push(turn),
    isSensitive: () => false,
    ...over,
  });
  clean.push(() => live.close("leave-auto"));
  const voiceFrame = new Float32Array(320).fill(0.2);
  return {
    google,
    sessions,
    opened,
    live,
    captions,
    phases,
    turns,
    lines,
    stopped: () => stopped,
    allow: (on: boolean) => (mayHear = on),
    speak: (frames: number) => {
      for (let i = 0; i < frames; i += 1) tap(voiceFrame, 16_000, performance.now());
    },
    play: async (seconds: number) => {
      speakerS += seconds;
      await sleep(70); // one beat of the caption
    },
    her: () => captions.filter((c) => c.who === "friday"),
  };
}

const audioMs = (ms: number) => pcm16ToBase64(new Int16Array((24_000 * ms) / 1000).fill(900));
const says = (talk: { send: (v: unknown) => void }, text: string, ms: number) =>
  talk.send({
    serverContent: {
      outputTranscription: { text },
      modelTurn: { parts: [{ inlineData: { data: audioMs(ms), mimeType: "audio/pcm" } }] },
    },
  });

describe("the whole road of a Live conversation", () => {
  it("wake, setup, his voice, her answer word by word, a cut at the word, a tool, a used-up limit, the next model", async () => {
    const asked: string[] = [];
    const a = await app({
      own: {
        ask_friday: async (call) => {
          asked.push(String(call.args["request"]));
          return { ok: true, result: "three files" };
        },
      },
    });
    // The setup is sent while the socket is still opening, and it is what Google gets first.
    expect(await a.live.start(REQUEST)).toEqual({ ok: true });
    expect(a.opened).toEqual(["gemini-live-1"]);
    expect(a.live.status()).toMatchObject({
      phase: "live",
      model: "gemini-live-1",
      line: "Cloud live: Gemini Live, Laomedeia",
    });
    const talk = a.google.talks[0]!;
    expect(talk.got[0]?.setup).toMatchObject({
      model: "models/gemini-live-1",
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          languageCode: "hi",
          voiceConfig: { prebuiltVoiceConfig: { voiceName: "Laomedeia" } },
        },
      },
    });
    expect(talk.got[0]?.setup?.["systemInstruction"].parts[0].text).toContain("You are FRIDAY.");

    // Before the wake word the room stays in the room.
    a.speak(40);
    await sleep(60);
    expect(talk.got.filter((m) => m.realtimeInput)).toEqual([]);
    // With it goes what he said just before, at most a second and a half, as one piece.
    a.allow(true);
    a.speak(5);
    expect(await until(() => talk.got.filter((m) => m.realtimeInput?.audio).length >= 6)).toBe(
      true,
    );
    const first = Buffer.from(talk.got[1]!.realtimeInput!.audio!.data, "base64").length / 32;
    expect(first).toBeGreaterThan(700);
    expect(first).toBeLessThanOrEqual(1_520);
    a.allow(false);
    a.speak(1);
    expect(await until(() => talk.got.some((m) => m.realtimeInput?.audioStreamEnd === true))).toBe(
      true,
    );

    // Her answer comes faster than she speaks it; the caption follows the speaker, not the wire.
    talk.send({ serverContent: { inputTranscription: { text: "kya haal hai" } } });
    says(talk, "Main theek hoon, ", 1_000);
    says(talk, "aap sunao kya chal raha hai aaj", 2_000);
    talk.send({ serverContent: { turnComplete: true } });
    expect(await until(() => a.live.speaking())).toBe(true);
    expect(a.captions[0]).toEqual({ who: "user", text: "kya haal hai", partial: true });
    expect(a.her().every((c) => c.text.split(" ").length <= 1)).toBe(true);
    await a.play(1);
    const early = a.her().at(-1)!;
    expect(early.partial).toBe(true);
    expect(early.text).toMatch(/^Main theek/);
    expect(early.text).not.toMatch(/aaj$/);
    await a.play(2.2);
    expect(a.her().at(-1)).toEqual({
      who: "friday",
      text: "Main theek hoon, aap sunao kya chal raha hai aaj",
      partial: false,
    });
    expect(a.turns).toEqual([
      {
        heard: "kya haal hai",
        said: "Main theek hoon, aap sunao kya chal raha hai aaj",
        interrupted: false,
        sensitive: false,
        model: "gemini-live-1",
      },
    ]);
    expect(a.phases.slice(-2)).toEqual(["speaking", "listening"]);

    // He talks over the next answer: sound, caption and the record end at the same word.
    talk.send({ serverContent: { inputTranscription: { text: "ek kahani sunao" } } });
    says(talk, "Ek baar ki baat hai ek chhota sa gaon tha jahan sab log khush the", 5_000);
    expect(await until(() => a.live.speaking())).toBe(true);
    await a.play(1.5);
    const shown = a.her().at(-1)!.text;
    talk.send({ serverContent: { interrupted: true } });
    expect(await until(() => a.turns.length === 2)).toBe(true);
    expect(a.stopped()).toBeGreaterThan(0);
    expect(a.turns[1]).toMatchObject({ heard: "ek kahani sunao", interrupted: true });
    expect(a.turns[1]!.said.startsWith(shown)).toBe(true);
    expect(a.turns[1]!.said.length).toBeLessThan(40);
    expect(a.her().at(-1)).toEqual({ who: "friday", text: a.turns[1]!.said, partial: false });

    // A question for her own Brain goes there, and the answer comes back when she is done with her sentence.
    talk.send({
      toolCall: {
        functionCalls: [{ id: "c1", name: "ask_friday", args: { request: "count my files" } }],
      },
    });
    expect(await until(() => talk.got.some((m) => m.toolResponse))).toBe(true);
    expect(asked).toEqual(["count my files"]);
    expect(talk.got.find((m) => m.toolResponse)!.toolResponse).toEqual({
      functionResponses: [
        {
          id: "c1",
          name: "ask_friday",
          response: { result: "three files" },
          scheduling: "WHEN_IDLE",
        },
      ],
    });

    // The free limit of this model ends: at that moment she is not "live", and the next free model takes over.
    talk.close(1011, "You exceeded your current quota, please check your plan");
    expect(await until(() => a.opened.length === 2)).toBe(true);
    expect(a.lines).toContain("fallback:quota-provider");
    expect(await until(() => a.live.status().phase === "live")).toBe(true);
    expect(a.opened[1]).toBe("gemini-4-live");
    // The second one ends too: nothing is left, and the turn in hand is given back to this PC at once.
    const waiting = a.live.offer("kal ka mausam batao", { streamed: false, since: Date.now() });
    expect(await until(() => a.google.talks[1]!.got.some((m) => m.realtimeInput?.text))).toBe(true);
    a.google.talks[1]!.close(1011, "RESOURCE_EXHAUSTED: quota");
    expect(await waiting).toBe(false);
    expect(await until(() => a.live.stats().running === false)).toBe(true);
    expect(a.live.status()).toMatchObject({
      phase: "fallback",
      code: "quota-provider",
      repair: { action: "use-chain" },
    });
    expect(a.live.status().retryAt).toBeGreaterThan(Date.now());
    expect(a.live.mayStart()).toBe(false);
    expect(JSON.stringify(a.lines) + JSON.stringify(a.live.status())).not.toContain("SECRET-KEY");
  }, 20_000);

  it("a key Google refuses is a failed start with its reason, not a session that hears nothing", async () => {
    const a = await app();
    a.google.refuseNext(1007, "API key not valid. Please pass a valid API key.");
    const out = await a.live.start(REQUEST);
    expect(out.ok).toBe(false);
    expect(a.google.talks).toHaveLength(1);
    expect(a.live.stats().running).toBe(false);
    expect(a.live.status()).toMatchObject({
      code: "key-refused",
      line: "Google refused this key",
      repair: { action: "replace-key", label: "Replace key" },
    });
  });

  it("Stop everything while it connects, or in the wait before a reconnect, opens nothing afterwards", async () => {
    const a = await app({}, 150);
    const starting = a.live.start(REQUEST);
    await sleep(20);
    await a.live.close("halt");
    expect((await starting).ok).toBe(false);
    await sleep(250);
    expect(a.sessions.count()).toBe(0);
    expect(a.live.status().code).toBe("halted");

    a.live.retry();
    expect(await a.live.start(REQUEST)).toEqual({ ok: true });
    const talk = a.google.talks.at(-1)!;
    talk.close(1012, "service restart");
    await until(() => a.lines.at(-1)!.startsWith("fallback"));
    const before = a.opened.length;
    await a.live.close("halt");
    await sleep(250);
    expect(a.sessions.count()).toBe(0);
    expect(a.opened.length).toBeLessThanOrEqual(before + 1);
    expect(a.live.stats().running).toBe(false);
  });

  it("the Test needs no microphone: a turn in words, the three times, and the line is hung up again", async () => {
    const a = await app({}, 30);
    const testing = a.live.test(REQUEST, "Say hello");
    expect(
      await until(() => a.google.talks[0]?.got.some((m) => m.realtimeInput?.text) === true),
    ).toBe(true);
    const talk = a.google.talks[0]!;
    says(talk, "Namaste!", 500);
    talk.send({ serverContent: { turnComplete: true } });
    await until(() => a.live.speaking());
    await a.play(1);
    const out = await testing;
    expect(out).toMatchObject({ ok: true, model: "gemini-live-1" });
    if (out.ok) {
      expect(out.connectMs).toBeGreaterThanOrEqual(20);
      expect(out.totalMs).toBeGreaterThanOrEqual(out.connectMs + out.firstSoundMs);
    }
    expect(talk.got.some((m) => m.realtimeInput?.audio)).toBe(false);
    await sleep(20);
    expect(a.sessions.count()).toBe(0);
    // A test that cannot connect names the same reason as the line on the screen.
    a.google.refuseNext(1007, "API key not valid");
    expect(await a.live.test(REQUEST, "Say hello")).toEqual({
      ok: false,
      code: "key-refused",
      line: "Google refused this key",
    });
  });

  it("an answer of a minute that arrives in one go is played whole", async () => {
    const a = await app({}, 5);
    await a.live.start(REQUEST);
    const talk = a.google.talks[0]!;
    for (let i = 0; i < 60; i += 1) says(talk, `shabd${i} `, 1_000);
    talk.send({ serverContent: { turnComplete: true } });
    expect(await until(() => a.live.speaking())).toBe(true);
    await sleep(150);
    await a.play(30);
    expect(a.her().at(-1)!.text.split(" ").length).toBeGreaterThan(20);
    expect(a.her().at(-1)!.text.split(" ").length).toBeLessThan(40);
    await a.play(31);
    expect(a.turns.at(-1)!.said.split(" ")).toHaveLength(60);
  });
});
