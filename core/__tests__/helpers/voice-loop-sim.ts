/**
 * The hearing loop, end to end, without a microphone: made sound goes through the real capture gate, the real speech
 * detector, the real ring, the real dictation, the real stream session and the real main-process stream ear with its
 * turn gate. Only the audio graph, the page's timers and the speech worker are fake, all on one fake clock.
 *
 * What was said is a tone: every utterance has its own pitch, and the fake readers answer with the pitches they find in
 * the audio they were really given. So "nothing was lost, nothing was cut, nothing was read twice" is measured on the
 * sound itself. `stall()` is a busy page: the audio thread goes on, its frames wait, and no page timer runs.
 *
 * `voice-turn-sim.ts` is the other half: it plays turn events into the Auto mode controller.
 */
import { createRequire } from "node:module";
import { vi } from "vitest";
import { voiceGate } from "../../../src/lib/friday/voice-audio";
import { resetCaptureRing } from "../../../src/lib/friday/pcm-capture";
import {
  DesktopDictation,
  resetDictationLease,
  type DictationOptions,
} from "../../../src/lib/friday/voice-stt";
import {
  noteStreamRunning,
  resetStreamAuto,
} from "../../../src/lib/friday/voice-engine/stream-session";

const stt = createRequire(import.meta.url)("../../../electron/stt.cjs");

const RATE = 48_000;
const FRAME_MS = 20;
const FRAME = (RATE * FRAME_MS) / 1000;
/** The pitches the utterances use, far enough apart to be told from each other in a short clip. */
export const VOICES = { a: 300, b: 520, c: 840, d: 1300 } as const;
export type VoiceName = keyof typeof VOICES;

/** Which utterances a clip holds, in order, and how much voice there is. */
export function heardIn(
  samples: ArrayLike<number>,
  rate: number,
): { text: string; voicedMs: number } {
  const step = Math.round(rate / 50);
  const order: VoiceName[] = [];
  let voiced = 0;
  let previous: VoiceName | null = null;
  for (let at = 0; at + step <= samples.length; at += step) {
    let energy = 0;
    for (let i = 0; i < step; i += 1) energy += (samples[at + i] ?? 0) ** 2;
    if (Math.sqrt(energy / step) < 0.02) continue;
    voiced += 20;
    let best: VoiceName = "a";
    let power = -1;
    for (const [name, hz] of Object.entries(VOICES) as [VoiceName, number][]) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < step; i += 1) {
        const phase = (2 * Math.PI * hz * i) / rate;
        re += (samples[at + i] ?? 0) * Math.cos(phase);
        im += (samples[at + i] ?? 0) * Math.sin(phase);
      }
      if (re * re + im * im > power) {
        power = re * re + im * im;
        best = name;
      }
    }
    // Two frames in a row name a voice: an edge between two is no third one.
    if (best === previous && order.at(-1) !== best) order.push(best);
    previous = best;
  }
  return { text: order.join(" "), voicedMs: voiced };
}

const pcm16 = (bytes: Uint8Array): Float32Array => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(Math.floor(bytes.byteLength / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
};

type Reply = Record<string, unknown>;
export type SimWorker = {
  alive: boolean;
  /** The streaming model: how long its load takes, and whether a feed or a close ever answers. */
  warmMs: number;
  feed: "ok" | "hang";
  close: "ok" | "hang";
  /** The ordinary reader. */
  decodeMs: number;
  /** Answers the ordinary reader gives before it works again (a dead or restarting worker). */
  failures: (Reply | Error)[];
};

export type LoopSim = Awaited<ReturnType<typeof startLoop>>;

export async function startLoop(
  options: {
    streaming?: boolean;
    worker?: Partial<SimWorker>;
    dictation?: Partial<DictationOptions>;
    /** Animation frames never run (a minimised window). */
    noFrames?: boolean;
  } = {},
) {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  resetDictationLease();
  resetCaptureRing();
  resetStreamAuto();
  noteStreamRunning(false);

  let stalled = false;
  let queue: Float32Array[] = [];
  const raf: (() => void)[] = [];
  const nodes: { onmessage: ((event: { data: Float32Array }) => void) | null }[] = [];
  const track = {
    readyState: "live",
    label: "Simulated microphone",
    muted: false,
    enabled: true,
    stop() {
      this.readyState = "ended";
    },
    addEventListener() {},
    removeEventListener() {},
    getSettings: () => ({ sampleRate: RATE, echoCancellation: true }),
  };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  class Node {
    port = { onmessage: null as ((e: { data: Float32Array }) => void) | null, close() {} };
    constructor() {
      nodes.push(this.port);
    }
    disconnect() {}
  }
  class Context {
    state = "running";
    sampleRate = RATE;
    baseLatency = 0;
    audioWorklet = { addModule: async () => undefined };
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 1024,
        smoothingTimeConstant: 0,
        connect() {},
        disconnect() {},
        getFloatTimeDomainData: (out: Float32Array) => out.fill(0.001),
      };
    }
    addEventListener() {}
    async resume() {}
    async close() {}
  }

  const worker: SimWorker = {
    alive: true,
    warmMs: 0,
    feed: "ok",
    close: "ok",
    decodeMs: 120,
    failures: [],
    ...options.worker,
  };
  const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  const gate = stt.createTurnGate();
  /** What each reader was given: the words found in the audio, and by whom. */
  const reads: { by: "stream" | "decode"; text: string; voicedMs: number }[] = [];
  let live: { pcm: Float32Array[]; quietMs: number; spoke: boolean } | null = null;
  const session = { alive: true };
  const request = async (_session: unknown, payload: Reply): Promise<Reply> => {
    if (!worker.alive) throw new Error("the worker is gone");
    switch (payload["op"]) {
      case "stream-warm":
        await wait(worker.warmMs);
        return { ok: true, op: "stream-warm" };
      case "stream-open":
        live = { pcm: [], quietMs: 0, spoke: false };
        return { ok: true, streamId: payload["streamId"], chunkMs: 160, locale: "auto" };
      case "stream-feed": {
        if (worker.feed === "hang") return new Promise(() => undefined);
        const chunk = pcm16(new Uint8Array(Buffer.from(String(payload["pcm"]), "base64")));
        live?.pcm.push(chunk);
        const { voicedMs } = heardIn(chunk, 16_000);
        if (live) {
          if (voicedMs > 20) Object.assign(live, { spoke: true, quietMs: 0 });
          else live.quietMs += (chunk.length / 16_000) * 1000;
        }
        const over = Boolean(live?.spoke && live.quietMs >= 480);
        return { ok: true, events: [], endpoint: { event: over ? "EndOfTurn" : null } };
      }
      case "stream-close": {
        if (payload["finalize"] === false) return { ok: true, final: false };
        if (worker.close === "hang") return new Promise(() => undefined);
        const parts = live?.pcm ?? [];
        live = null;
        const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const part of parts) {
          all.set(part, at);
          at += part.length;
        }
        const heard = heardIn(all, 16_000);
        reads.push({ by: "stream", ...heard });
        return { ok: true, final: true, text: heard.text, locale: "auto", audioMs: at / 16 };
      }
      default:
        return { ok: false, reason: "unknown-op" };
    }
  };
  const ear = stt.createStreamEar({
    gate,
    getWorker: () => (worker.alive ? session : null),
    request,
    warmFirst: true,
  });

  const friday = {
    sttStatus: async () => ({
      available: true,
      ready: true,
      engine: "faster-whisper",
      inference: "verified",
    }),
    openSttStream: (p: Reply) => ear.open(p),
    feedSttStream: (p: Reply) => ear.feed(p),
    closeSttStream: (p: Reply) => ear.close(p),
    transcribe: async (p: { audioBytes: Uint8Array }) => {
      const release = await gate.enter();
      if (!release)
        return { ok: false, reason: "busy", error: "A transcription is already running." };
      try {
        await wait(worker.decodeMs);
        const failure = worker.failures.shift();
        if (failure instanceof Error) throw failure;
        if (failure) return failure;
        const heard = heardIn(pcm16(p.audioBytes.subarray(44)), 16_000);
        reads.push({ by: "decode", ...heard });
        return { ok: true, text: heard.text, elapsedMs: worker.decodeMs, engine: "faster-whisper" };
      } finally {
        release();
      }
    },
  };
  // A page timer never runs while the page is busy: it fires once when the page is free again.
  const late = new Set<() => void>();
  const pageTimer = (fn: () => void) => () => {
    if (stalled) late.add(fn);
    else fn();
  };
  vi.stubGlobal("MediaRecorder", undefined);
  vi.stubGlobal("AudioWorkletNode", Node);
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => raf.push(fn));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.stubGlobal("navigator", {
    onLine: true,
    mediaDevices: {
      getUserMedia: async () => stream,
      addEventListener() {},
      removeEventListener() {},
      enumerateDevices: async () => [],
    },
  });
  vi.stubGlobal("window", {
    friday,
    AudioContext: Context,
    setInterval: (fn: () => void, ms?: number) => setInterval(pageTimer(fn), ms),
    clearInterval: (id: number) => clearInterval(id),
    setTimeout: (fn: () => void, ms?: number) => setTimeout(pageTimer(fn), ms),
    clearTimeout: (id: number) => clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  // The dictation listens to the app's one gate; a run starts from a clean one.
  voiceGate.stop(true);

  const finals: { text: string; at: number }[] = [];
  const starts: number[] = [];
  const notes: string[] = [];
  const errors: string[] = [];
  const faults: string[] = [];
  const began = performance.now();
  const now = () => Math.round(performance.now() - began);
  const dictation = new DesktopDictation({
    // The words of this room are Latin letters: English is chosen, so a stream's final is not looked at a second time.
    language: "en-IN",
    silenceMs: 500,
    onFinal: (text) => finals.push({ text, at: now() }),
    onSpeechStart: () => starts.push(now()),
    onDiagnostic: (event) => notes.push(`${event.stage}: ${event.detail}`),
    onError: (message) => errors.push(message),
    onFault: (fault) => faults.push(fault.kind),
    ...(options.streaming ? { streamPlan: () => ({ streamEngine: "nemotron", locale: "" }) } : {}),
    ...options.dictation,
  });
  let phase = 0;
  const frameOf = (voice: VoiceName | null, level: number): Float32Array => {
    const out = new Float32Array(FRAME);
    const step = voice ? (2 * Math.PI * VOICES[voice]) / RATE : 0;
    for (let i = 0; i < FRAME; i += 1) {
      phase += step;
      // A quiet room (a fixed small hum of its own) under the voice.
      out[i] = 0.002 * Math.sin(i * 1.7) + (voice ? level * Math.sin(phase) : 0);
    }
    return out;
  };
  const deliver = () => {
    const waiting = queue;
    queue = [];
    for (const frame of waiting) nodes.at(-1)?.onmessage?.({ data: frame });
  };
  /** Let `ms` of the room go by: silence, or a voice. */
  const run = async (ms: number, voice: VoiceName | null = null, level = 0.1) => {
    for (let t = 0; t < ms; t += FRAME_MS) {
      queue.push(frameOf(voice, level));
      await vi.advanceTimersByTimeAsync(FRAME_MS);
      if (stalled) continue;
      deliver();
      if (!options.noFrames) for (const fn of raf.splice(0)) fn();
      else raf.length = 0;
    }
  };
  // Auto opens the microphone first, then the dictation joins it; the room is learned before anybody speaks.
  await voiceGate.acquire("auto-mode");
  await vi.advanceTimersByTimeAsync(0);
  await run(100);
  if (!(await dictation.start())) throw new Error(`the dictation did not start: ${errors.join()}`);
  await run(1500);

  return {
    worker,
    finals,
    starts,
    notes,
    errors,
    reads,
    ear,
    gate,
    dictation,
    now,
    say: (voice: VoiceName, ms: number, level?: number) => run(ms, voice, level),
    quiet: (ms: number) => run(ms),
    /** The microphone's driver stops delivering for `ms`; the page goes on. */
    dead: async (ms: number) => {
      for (let t = 0; t < ms; t += 100) {
        await vi.advanceTimersByTimeAsync(100);
        for (const fn of raf.splice(0)) fn();
      }
    },
    faults,
    /** The page is busy while `during` happens in the room; afterwards everything that waited comes at once. */
    stall: async (during: () => Promise<void>) => {
      stalled = true;
      await during();
      stalled = false;
      deliver();
      for (const fn of [...late]) fn();
      late.clear();
      await vi.advanceTimersByTimeAsync(0);
    },
    stop: () => {
      dictation.stop();
      voiceGate.stop(true);
      noteStreamRunning(false);
      vi.unstubAllGlobals();
      vi.useRealTimers();
      resetCaptureRing();
      resetDictationLease();
    },
  };
}
