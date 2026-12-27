/**
 * Her local voice, heard while it is made: the sample player's open clip, the captions that run on the playback clock,
 * the whole path of the page (frames in, sound, captions and the record of what was heard), and the main process that
 * hands the frames over. No model, no speaker and no network: the devices are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";

import { DEFAULT_PREFERENCES, preferences } from "../../src/lib/friday/preferences";
import { floatToPcm16, StreamSincResampler } from "../../src/lib/friday/voice-engine/audio-format";
import {
  PcmClipPlayer,
  type PcmContext,
  type PcmTimers,
} from "../../src/lib/friday/voice-engine/pcm-clip-player";
import { PlayedTextTracker } from "../../src/lib/friday/voice-engine/played-text";
import { SpokenCaptions, spokenCaptions } from "../../src/lib/friday/voice-engine/spoken-captions";

const RATE = 24_000;
const FRAME = 1920;

class FakeSource {
  buffer: { data: Float32Array } | null = null;
  when = 0;
  stopped: number | null = null;
  onended: (() => void) | null = null;
  constructor(private readonly ctx: FakeContext) {}
  connect() {}
  start(when = 0) {
    this.when = when;
  }
  stop(at?: number) {
    this.stopped = at ?? this.ctx.currentTime;
  }
}

class FakeContext {
  static clock: () => number = () => 0;
  static last: FakeContext | null = null;
  sampleRate = 48_000;
  state = "running";
  destination = {};
  outputLatency = 0;
  sources: FakeSource[] = [];
  constructor() {
    FakeContext.last = this;
  }
  get currentTime() {
    return FakeContext.clock();
  }
  createBuffer(_channels: number, length: number) {
    const data = new Float32Array(length);
    return { data, copyToChannel: (from: Float32Array) => data.set(from) };
  }
  createBufferSource() {
    const source = new FakeSource(this);
    this.sources.push(source);
    return source;
  }
  resume() {
    return Promise.resolve();
  }
  /** What the speaker would play from 0 to `seconds`, sample by sample. */
  heard(seconds: number): Float32Array {
    const out = new Float32Array(Math.round(seconds * this.sampleRate));
    for (const source of this.sources) {
      const data = source.buffer?.data;
      if (!data) continue;
      const from = Math.round(source.when * this.sampleRate);
      const until = source.stopped === null ? Infinity : source.stopped * this.sampleRate;
      for (let i = 0; i < data.length && from + i < Math.min(out.length, until); i += 1)
        out[from + i] = (out[from + i] ?? 0) + (data[i] ?? 0);
    }
    return out;
  }
}

const tone = (samples: number, from = 0): Float32Array =>
  Float32Array.from(
    { length: samples },
    (_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * (i + from)) / RATE),
  );

const still: PcmTimers = {
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  setInterval: () => 0,
  clearInterval: () => undefined,
};

describe("a clip that is played while it is made", () => {
  let now = 0;
  const player = (timers: PcmTimers = still) => {
    now = 0;
    FakeContext.clock = () => now;
    const ctx = new FakeContext();
    return { ctx, player: new PcmClipPlayer(ctx as unknown as PcmContext, { timers, join: true }) };
  };

  it("resamples 80 ms pieces into exactly the sound of the whole clip, with no seam", () => {
    const whole = new StreamSincResampler(RATE, 48_000);
    const all = tone(FRAME * 10);
    const once = [...whole.push(all), ...whole.flush()];
    const pieces = new StreamSincResampler(RATE, 48_000);
    const cut: number[] = [];
    for (let k = 0; k < 10; k += 1)
      cut.push(...pieces.push(all.subarray(k * FRAME, (k + 1) * FRAME)));
    cut.push(...pieces.flush());
    expect(cut.length).toBe(all.length * 2);
    expect(cut).toEqual(once);
    // and it is the tone at the new rate, not a line drawn between the samples
    const worst = Math.max(
      ...cut
        .slice(500, -500)
        .map((v, i) => Math.abs(v - 0.4 * Math.sin((2 * Math.PI * 440 * (i + 500)) / 48_000))),
    );
    expect(worst).toBeLessThan(0.002);
  });

  it("waits for 160 ms of sound, then lays every piece edge to edge", () => {
    const { ctx, player: p } = player();
    const first: number[] = [];
    const clip = p.openStream(RATE, 1, { onFirst: (ms) => first.push(ms) });
    clip.push(floatToPcm16(tone(FRAME)));
    expect(ctx.sources).toHaveLength(0);
    for (let k = 1; k < 6; k += 1) clip.push(floatToPcm16(tone(FRAME, k * FRAME)));
    clip.end();
    expect(first).toEqual([0]);
    const heard = ctx.heard(0.48);
    // the first 4 ms fade in; from there on the sound is the unbroken tone, joints included
    for (let i = 480; i < heard.length - 200; i += 1)
      expect(Math.abs(heard[i]! - 0.4 * Math.sin((2 * Math.PI * 440 * i) / 48_000))).toBeLessThan(
        0.004,
      );
    expect(Math.round(clip.durationMs)).toBe(480);
  });

  it("starts at once when little sound is asked for first, and a gap before it is silence", () => {
    const { ctx, player: p } = player();
    p.start(floatToPcm16(tone(RATE / 10)), RATE);
    const clip = p.openStream(RATE, 1, { holdMs: 60, gapMs: 200 });
    clip.push(floatToPcm16(tone(FRAME)));
    expect(ctx.sources.some((source) => Math.abs(source.when - 0.3) < 0.002)).toBe(true);
  });

  it("a speaker that ran dry pauses the clip's own clock and gathers sound again before it goes on", () => {
    const { ctx, player: p } = player();
    const clip = p.openStream(RATE);
    const next = (k: number) => clip.push(floatToPcm16(tone(FRAME, k * FRAME)));
    [0, 1, 2].forEach(next); // three pieces: 240 ms, less what the resampler holds back
    now = 0.1;
    expect(clip.playedMs()).toBeCloseTo(100, 0);
    now = 1; // nothing came for a long time
    const before = clip.playedMs();
    expect(before).toBeGreaterThan(230);
    expect(before).toBeLessThanOrEqual(240);
    const laid = ctx.sources.length;
    next(3);
    expect(ctx.sources).toHaveLength(laid); // held back until there is enough again
    next(4);
    expect(clip.dry).toBe(1);
    expect(clip.playedMs()).toBeCloseTo(before, 0);
    now = 1.05;
    expect(clip.playedMs()).toBeCloseTo(before + 50, 0);
  });

  it("takes the speaker's delay off, and a stop silences it at once and refuses what comes later", async () => {
    const { ctx, player: p } = player();
    ctx.outputLatency = 0.05;
    const clip = p.openStream(RATE);
    for (let k = 0; k < 5; k += 1) clip.push(floatToPcm16(tone(FRAME, k * FRAME)));
    now = 0.2;
    expect(clip.playedMs()).toBeCloseTo(150, 0);
    clip.stop();
    await clip.ended;
    const laid = ctx.sources.length;
    clip.push(floatToPcm16(tone(FRAME)));
    expect(ctx.sources).toHaveLength(laid);
    expect(ctx.sources.every((source) => source.stopped !== null)).toBe(true);
  });

  it("ends when its last sample was played, also when it is shorter than the wait", async () => {
    vi.useFakeTimers();
    try {
      const { player: p } = player({
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (id) => clearTimeout(id as number),
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (id) => clearInterval(id as number),
      });
      const clip = p.openStream(RATE);
      let over = false;
      void clip.ended.then(() => (over = true));
      clip.push(floatToPcm16(tone(FRAME)));
      clip.end();
      await vi.advanceTimersByTimeAsync(70);
      expect(over).toBe(false);
      await vi.advanceTimersByTimeAsync(20);
      expect(over).toBe(true);
      expect(clip.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("captions on the playback clock", () => {
  const WORDS = ["Haan", "bilkul,", "15", "minute", "me."];

  it("lights a word when the speaker reaches it, whatever was made ahead", () => {
    const captions = new SpokenCaptions();
    let at = 0;
    captions.begin("r1");
    const clause = captions.open({ words: WORDS, clock: () => at });
    clause.begins(0, 0);
    clause.begins(1, 300);
    clause.begins(2, 700, "पंद्रह");
    expect(captions.read().text).toBe(""); // nothing is out of the speaker yet
    at = 10;
    expect(captions.read().text).toBe("Haan");
    at = 720;
    const now = captions.read();
    expect(now.text).toBe("Haan bilkul, 15");
    expect(now.said).toBe("Haan bilkul, पंद्रह");
    expect(now.clauses[0]).toMatchObject({ lit: 3, heard: 2, done: false });
    clause.begins(4, 1200); // a word the voice ran over begins with its neighbour
    at = 1200;
    expect(captions.read().text).toBe(WORDS.join(" "));
    clause.end();
    expect(captions.read()).toMatchObject({ speaking: false, cut: false });
  });

  it("tells a listener at each word and is silent in between", async () => {
    vi.useFakeTimers();
    try {
      const captions = new SpokenCaptions();
      const start = Date.now();
      const said: string[] = [];
      const off = captions.subscribe((caption) => said.push(caption.text));
      const clause = captions.open({
        words: ["ek", "do", "teen"],
        clock: () => Date.now() - start,
        times: [
          { startMs: 0, endMs: 300 },
          { startMs: 300, endMs: 600 },
          { startMs: 600, endMs: 900 },
        ],
      });
      await vi.advanceTimersByTimeAsync(700);
      expect(said.filter(Boolean)).toEqual(["ek", "ek do", "ek do teen"]);
      expect(vi.getTimerCount()).toBe(0); // all words lit: nothing runs until the end
      clause.end();
      off();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a clip without word times gets them once its length is known", () => {
    const captions = new SpokenCaptions();
    let length = 0;
    captions.open({ words: ["Hello", "there"], clock: () => 900, length: () => length });
    expect(captions.read().text).toBe("");
    length = 1000;
    expect(captions.read().text).toBe("Hello there");
  });

  it("a stop cuts the caption and the record of the reply at the same word", () => {
    const captions = new SpokenCaptions();
    const record = new PlayedTextTracker(() => 0);
    record.begin("r1");
    const text = "Main abhi file dhoondh rahi hoon.";
    const times = text
      .split(" ")
      .map((word, k) => ({ word, startMs: k * 200, endMs: (k + 1) * 200 }));
    let at = 0;
    record.openGroup();
    record.startClip(text, 0, () => ({ elapsedMs: at, open: true }), 0, null, times, true);
    captions.open({ words: text.split(" "), clock: () => at, times });
    at = 730; // in the middle of "dhoondh"
    expect(captions.read().text).toBe("Main abhi file dhoondh");
    expect(record.heardAtMs(at).text).toBe("Main abhi file");
    expect(captions.stop()).toMatchObject({ text: "Main abhi file", cut: true, speaking: false });
    expect(record.stop().text).toBe("Main abhi file");
    at = 5000;
    expect(captions.read().text).toBe("Main abhi file");
  });

  it("a voice that is still speaking is never counted as heard to the end", () => {
    const record = new PlayedTextTracker(() => 0);
    record.begin("r1");
    const times = [{ word: "Haan", startMs: 0, endMs: Infinity }];
    record.startClip(
      "Haan ji",
      0,
      () => ({ elapsedMs: 5000, durMs: 100, open: true }),
      0,
      null,
      times,
      true,
    );
    expect(record.snapshot()).toMatchObject({ text: "", wholeClips: 0 });
    times[0]!.endMs = 300; // the list is the caller's own: it goes on filling it
    expect(record.snapshot().text).toBe("Haan");
  });
});

/* ------------------------------------------------------------------ the page, end to end */

type Win = Record<string, unknown>;
const g = globalThis as unknown as { window?: Win | undefined; Audio?: unknown };
type Asked = { stream: string; text: string; style?: string; utt?: string; trusted?: boolean };
type Listener = (frame: Record<string, unknown>) => void;

describe("speakText through her streamed voice", () => {
  const saved = { window: g.window, Audio: g.Audio };
  let lib: typeof import("../../src/lib/friday/voice-library");
  let asked: Asked[];
  let cancels: string[];
  let wav: string[];
  const listeners = new Set<Listener>();
  const tuning = {
    rate: 1,
    pitch: 1,
    volume: 1,
    voiceName: "",
    lang: "hi-IN",
    kind: "neural" as const,
  };
  const bytes = (count: number) =>
    new Uint8Array(floatToPcm16(tone(count)).buffer.slice(0) as ArrayBuffer);

  /** Say one clause the way the kernel does: 80 ms a frame, a word every 80 ms, then the end. */
  const say = (
    ask: Asked,
    over: { frames?: number; end?: Record<string, unknown>; engine?: string } = {},
  ) => {
    const words = ask.text.split(/\s+/);
    const count = over.frames ?? words.length;
    for (let n = 0; n < count; n += 1)
      for (const listener of [...listeners])
        listener({
          stream: ask.stream,
          n,
          pcm: bytes(FRAME),
          ...(n === 0 ? { sampleRate: RATE, engine: over.engine ?? "friday-live" } : {}),
          words: [{ i: n, startMs: n * 80 }],
        });
    return {
      ok: true,
      engine: over.engine ?? "friday-live",
      voiceId: ask.style,
      rtf: 0.3,
      wordTimes: words.map((word, k) => ({ word, startMs: k * 80, endMs: (k + 1) * 80 })),
      ...over.end,
    };
  };

  const bridge = (stream: (ask: Asked) => unknown): Win => ({
    AudioContext: FakeContext,
    friday: {
      onNeuralPcmFrame: (listener: Listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      speakNeuralStream: async (ask: Asked) => {
        asked.push(ask);
        return stream(ask);
      },
      cancelNeuralPcm: async ({ utt }: { utt: string }) => {
        cancels.push(utt);
        return { ok: true };
      },
      speakNeural: async (req: { text: string }) => {
        wav.push(req.text);
        return { ok: true, audioBase64: "AAAA", mime: "audio/wav", engine: "friday-voice" };
      },
    },
  });

  beforeEach(async () => {
    asked = [];
    cancels = [];
    wav = [];
    listeners.clear();
    const from = performance.now();
    FakeContext.clock = () => (performance.now() - from) / 1000;
    g.Audio = class {
      volume = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(readonly src: string) {
        wav.push(src.slice(0, 20));
      }
      play() {
        setTimeout(() => this.onended?.(), 2);
        return Promise.resolve();
      }
      pause() {}
    };
    lib = await import("../../src/lib/friday/voice-library");
    lib.resetPrefetchedSpeech();
    lib.resetPcmPlayback();
    preferences.update({ voice: { ...DEFAULT_PREFERENCES.voice } });
  });
  afterEach(() => {
    lib.stopSpeaking();
    lib.resetPcmPlayback();
    g.window = saved.window;
    g.Audio = saved.Audio;
    preferences.update({ voice: { ...DEFAULT_PREFERENCES.voice } });
  });

  it("asks with the words as they are shown and is heard before the line is finished", async () => {
    let release: (end: unknown) => void = () => undefined;
    g.window = bridge((ask) => {
      const end = say(ask, { frames: 3 });
      return new Promise((resolve) => (release = () => resolve(end)));
    });
    lib.beginPlayedReply("run-1", true);
    const events: string[] = [];
    const speaking = lib.speakText("Haan, main kar deti hoon.", tuning, {
      onStart: () => events.push("start"),
      onFirstSample: () => events.push("sound"),
      onEnd: () => events.push("end"),
    });
    await vi.waitFor(() => expect(events).toEqual(["start", "sound"]));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.text).toBe("Haan, main kar deti hoon.");
    expect(asked[0]!.style).toBe("friday");
    await vi.waitFor(() => expect(spokenCaptions.read().text).toBe("Haan, main kar"));
    release(null);
    expect(await speaking).toBe("neural");
    expect(events).toEqual(["start", "sound", "end"]);
    expect(spokenCaptions.read()).toMatchObject({
      replyId: "run-1",
      text: "Haan, main kar deti hoon.",
      speaking: false,
    });
    expect(lib.playedReplySnapshot().text).toBe("Haan, main kar deti hoon.");
    expect(lib.lastSpeechRoute()).toMatchObject({ engine: "friday-live", cloud: false });
    expect(wav).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  it("a stop in the middle ends sound, caption and memory at the same word and tells the voice", async () => {
    g.window = bridge((ask) => say(ask));
    lib.beginPlayedReply("run-2", true);
    const text = "Ek do teen chaar paanch chhe saat aath nau das.";
    const speaking = lib.speakText(text, tuning);
    await vi.waitFor(() => expect(spokenCaptions.read().clauses[0]?.lit).toBeGreaterThanOrEqual(3));
    const cut = lib.playedReplyCut();
    lib.stopSpeaking();
    expect(await speaking).toBe("none");
    const caption = spokenCaptions.read();
    expect(caption.cut).toBe(true);
    expect(text.startsWith(caption.text)).toBe(true);
    expect(caption.text.split(" ").length).toBeLessThan(10);
    expect(
      Math.abs(cut!.text.split(" ").length - caption.text.split(" ").length),
    ).toBeLessThanOrEqual(1);
    expect(cancels).toEqual([asked[0]!.utt]);
  });

  it("says the rest of a line whose voice process died in the middle, once, and the caption stays whole", async () => {
    g.window = bridge((ask) =>
      asked.length === 1
        ? { ...say(ask, { frames: 3 }), ok: false, reason: "the local voice stopped unexpectedly" }
        : say(ask),
    );
    lib.beginPlayedReply("run-3", true);
    expect(await lib.speakText("Ek do teen chaar paanch.", tuning)).toBe("neural");
    expect(asked.map((ask) => ask.text)).toEqual([
      "Ek do teen chaar paanch.",
      "teen chaar paanch.",
    ]);
    expect(spokenCaptions.read().text).toBe("Ek do teen chaar paanch.");
    expect(lib.playedReplySnapshot().text).toBe("Ek do teen chaar paanch.");
  });

  it("an answer that overtakes its last frames waits for them", async () => {
    g.window = bridge((ask) => {
      setTimeout(() => say(ask), 30); // the frames arrive after the end of the stream was told
      return { ok: true, engine: "friday-live", frames: 5 };
    });
    lib.beginPlayedReply("run-late", true);
    expect(await lib.speakText("Ek do teen chaar paanch.", tuning)).toBe("neural");
    expect(spokenCaptions.read().text).toBe("Ek do teen chaar paanch.");
    expect(wav).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  it("goes on by the older ways when no frame comes, and names the voice that really spoke", async () => {
    g.window = bridge(() => ({ ok: false, reason: "local neural voice is not installed" }));
    expect(await lib.speakText("Hello there.", { ...tuning, lang: "en-IN" })).toBe("neural");
    expect(wav[0]).toBe("Hello there.");
    g.window = bridge((ask) => say(ask, { engine: "friday-voice" }));
    await lib.speakText("Hello again.", { ...tuning, lang: "en-IN" });
    expect(lib.lastSpeechRoute().engine).toBe("friday-voice");
  });

  it("without a sample player the same sound is played as a file", async () => {
    g.window = bridge((ask) => say(ask));
    (g.window as Win)["AudioContext"] = class extends FakeContext {
      override createBufferSource(): FakeSource {
        throw new Error("no audio output device");
      }
      override state = "closed";
    };
    expect(await lib.speakText("Hello there.", { ...tuning, lang: "en-IN" })).toBe("neural");
    expect(wav).toEqual(["data:audio/wav;base6"]);
    expect(lib.pcmPlaybackNote()).toMatch(/playback/);
  });

  it("an own voice speaks through her local voice and never goes to the system voice", async () => {
    const spoken: string[] = [];
    g.window = bridge((ask) => say(ask));
    (g.window as Win)["speechSynthesis"] = {
      speak: () => spoken.push("system"),
      cancel: () => undefined,
      getVoices: () => [],
    };
    const model = lib.adoptOwnVoice({ id: "meri-1a", style: "own:meri-1a", label: "Meri awaaz" });
    expect(preferences.getSnapshot().voice.activeId).toBe(model.id);
    const settings = lib.activeVoiceSettings();
    expect(settings.kind).toBe("file");
    expect(await lib.speakText("Hello there.", { ...settings, lang: "en-IN" })).toBe("neural");
    expect(asked[0]!.style).toBe("own:meri-1a");
    expect(lib.activeLocalStyle()).toBe("own:meri-1a");
    expect(lib.oldVoiceFileNote()).toBe("");
    // a file saved before she could speak with one: her own voice, and a line that says what to do
    preferences.setVoice({ models: [{ ...model, style: undefined } as never], activeId: model.id });
    await lib.speakText("Hello again.", { ...settings, lang: "en-IN" });
    expect(asked[1]!.style).toBe("friday");
    expect(lib.oldVoiceFileNote()).toMatch(/Import it again/);
    expect(spoken).toEqual([]);
    preferences.setVoice({ models: [], activeId: "" });
  });

  it("a long answer without a mark is cut between words and all of it is said", () => {
    const long = Array.from({ length: 200 }, (_, k) => `word${k}`).join(" ");
    const clauses = lib.spokenClauses(long);
    expect(clauses.length).toBeGreaterThan(3);
    expect(clauses.every((clause) => clause.shown.length <= 320)).toBe(true);
    expect(clauses.map((clause) => clause.shown).join(" ")).toBe(long);
    const mixed = lib.spokenClauses("Kal subah meeting hai. The report is ready.");
    expect(mixed.map((clause) => clause.shown).join(" ")).toBe(
      "Kal subah meeting hai. The report is ready.",
    );
    expect(mixed[0]!.text).not.toBe(mixed[0]!.shown); // what an online voice reads is still in Devanagari
  });
});

/* ------------------------------------------------------------------ the main process */

const require = createRequire(import.meta.url);

describe("the main process hands the frames over", () => {
  const voice = require("../../electron/neural-voice.cjs") as {
    speakPcmStream: (
      payload: Record<string, unknown>,
      onFrame: (frame: Record<string, unknown>) => void,
      deps: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
    cancelPcm: (payload: { utt: string }, deps: Record<string, unknown>) => Promise<unknown>;
    normaliseLocalStyle: (style: unknown) => string;
    normaliseFridayVoiceStatus: (raw: unknown) => Record<string, unknown>;
  };
  const pcm16 = Buffer.from(new Int16Array([1, 2, 3]).buffer).toString("base64");
  const line = (n: number, extra: Record<string, unknown> = {}) => ({
    stream: true,
    n,
    pcm16,
    ...extra,
  });

  it("cleans every frame, keeps their order and answers the end of the stream", async () => {
    const frames: Array<Record<string, unknown>> = [];
    const sent: Array<Record<string, unknown>> = [];
    const done = await voice.speakPcmStream(
      {
        text: " Haan ji ",
        stream: "p-s1",
        utt: "u-1",
        rate: 1.1,
        style: "own:Meri-1",
        pitchSt: 9,
        gainDb: 20,
      },
      (frame) => frames.push(frame),
      {
        resolvePy: async () => ["python", []],
        request: async (
          _py: unknown,
          payload: Record<string, unknown>,
          _ms: number,
          onStream: (msg: unknown) => void,
        ) => {
          sent.push(payload);
          onStream(
            line(0, {
              sampleRate: 24000,
              engine: "friday-live",
              words: [{ i: 0, startMs: 0, said: "हाँ" }, { i: -1, startMs: 5 }, { i: "x" }],
            }),
          );
          onStream(line(5)); // a hole in the row is never played
          onStream(line(1, { pcm16: 7 }));
          onStream(line(1));
          return {
            ok: true,
            engine: "friday-live",
            own: true,
            voiceId: "own:meri-1",
            sampleRate: 24000,
            durMs: 160,
            rtf: 0.4,
            measuredTimes: true,
            wordTimes: [{ word: "Haan", startMs: 0, endMs: 80, said: "हाँ" }],
          };
        },
      },
    );
    expect(sent[0]).toMatchObject({
      op: "speak-stream",
      text: "Haan ji",
      style: "own:meri-1",
      pitchSt: 2,
      gainDb: 6,
      utt: "u-1",
    });
    expect(frames.map((frame) => frame["n"])).toEqual([0, 1]);
    expect(frames[0]).toMatchObject({
      stream: "p-s1",
      sampleRate: 24000,
      engine: "friday-live",
      words: [{ i: 0, startMs: 0, said: "हाँ" }],
    });
    expect([...(frames[0]!["pcm"] as Buffer)]).toEqual([1, 0, 2, 0, 3, 0]);
    expect(done).toMatchObject({
      ok: true,
      engine: "friday-live",
      own: true,
      cloud: false,
      frames: 2,
      measuredTimes: true,
    });
    expect(done["wordTimes"]).toEqual([{ word: "Haan", startMs: 0, endMs: 80, said: "हाँ" }]);
  });

  it("drops the frames of a cancelled line and refuses a request with no name", async () => {
    const frames: unknown[] = [];
    const answer = await voice.speakPcmStream(
      { text: "Haan ji", stream: "p-s2", utt: "u-dead" },
      (frame) => frames.push(frame),
      {
        resolvePy: async () => ["python", []],
        request: async (
          _p: unknown,
          _q: unknown,
          _ms: number,
          onStream: (msg: unknown) => void,
        ) => {
          onStream(line(0, { sampleRate: 24000 }));
          await voice.cancelPcm({ utt: "u-dead" }, { notify: () => true });
          onStream(line(1));
          return { ok: true };
        },
      },
    );
    expect(frames).toHaveLength(1);
    expect(answer).toMatchObject({ ok: false, cancelled: true, reason: "cancelled" });
    expect(
      await voice.speakPcmStream({ text: "x", stream: "../x" }, () => undefined, {}),
    ).toMatchObject({ ok: false });
  });

  it("knows the sister voices and own voices, and says why the live voice does not speak", () => {
    expect(voice.normaliseLocalStyle("Sister-C")).toBe("sister-c");
    expect(voice.normaliseLocalStyle("own:abc-1")).toBe("own:abc-1");
    expect(voice.normaliseLocalStyle("own:../../x")).toBe("");
    const status = voice.normaliseFridayVoiceStatus({
      engine: "friday-voice",
      own: true,
      liveVoice: {
        state: "missing-data",
        reason: "FRIDAY Voice Live is not downloaded.",
        fallback: "friday-voice",
      },
    });
    expect(status["liveVoice"]).toEqual({
      state: "missing-data",
      reason: "FRIDAY Voice Live is not downloaded.",
      fallback: "friday-voice",
    });
    expect(voice.normaliseFridayVoiceStatus({ engine: "friday-live", own: true })).toMatchObject({
      engine: "friday-live",
      own: true,
      ready: true,
    });
  });
});
