/**
 * The owner's "speech recognition is not verified yet": Auto treated the Windows-speech rung as a ready ear and then
 * opened a dictation that only faster-whisper can serve. The ear is ready only for the engine dictation will use; a
 * rung it cannot listen with keeps the worker healing, with the measured reason (never the Windows-pack text), and a
 * repair step waits for the real answer. Fake desktop bridge and fake timers: no microphone, no Windows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { sttNotReadyReason } from "../../src/lib/friday/voice-stt";

type Internals = {
  state: {
    mode: string;
    paused: boolean;
    muted: boolean;
    stt: { ready: boolean; lastError: string | null; loading: unknown };
  };
  wantRunning: boolean;
  earRestingTries: number;
  waitForEar: (delayMs?: number) => void;
  recognitionRun: Promise<void> | null;
  dictationStart: Promise<boolean> | null;
  startRecognition: () => void;
  startDesktopDictation: () => void;
  reportFailure: (message: string, status?: string) => void;
  scheduleSttRecovery: (reason: string) => void;
  stopRecognition: () => void;
  emit: () => void;
  earReason: () => string;
  restartEar: () => Promise<{ ok: boolean; error?: string }>;
};

const mode = assistantMode as unknown as Internals;

function arrange(status: Record<string, unknown>) {
  vi.stubGlobal("window", {
    friday: { sttStatus: async () => status },
    setTimeout: (fn: TimerHandler, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  mode.state.mode = "auto";
  mode.state.paused = false;
  mode.state.muted = false;
  mode.emit = () => undefined;
}

let started: ReturnType<typeof vi.fn>;
let failures: string[];
beforeEach(() => {
  failures = [];
  started = vi.fn();
  mode.startDesktopDictation = started as unknown as () => void;
  mode.reportFailure = (message: string) => void failures.push(message);
  mode.scheduleSttRecovery = () => undefined;
  mode.stopRecognition = () => undefined;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("only the engine dictation will use makes the ear ready", () => {
  const resting = {
    available: true,
    ready: false,
    engine: "faster-whisper",
    dependency: "ready",
    worker: "ready",
    inference: "unverified",
    windowsSpeech: true,
    reason: null,
  };

  it("a resting faster-whisper worker beside a Windows-speech rung is warmed again, not failed", async () => {
    arrange(resting);
    const waits: number[] = [];
    const realWait = mode.waitForEar;
    mode.waitForEar = () => void waits.push(1);
    mode.earRestingTries = 0;
    try {
      mode.startRecognition();
      await mode.recognitionRun;
    } finally {
      mode.waitForEar = realWait;
    }
    // The faster-whisper facts decide, whatever rung the ladder named: a resting worker is warmed again.
    expect(started).not.toHaveBeenCalled();
    expect(mode.state.stt.ready).toBe(false);
    expect(failures).toEqual([]);
    expect(waits).toHaveLength(1);
    expect(mode.earRestingTries).toBe(1);
  });

  it("a Windows-speech rung with the faster-whisper worker not ready never starts dictation", async () => {
    arrange(resting);
    // The resting retries ran out: now it is a fault with the measured reason.
    mode.earRestingTries = 3;
    mode.startRecognition();
    await mode.recognitionRun;
    expect(started).not.toHaveBeenCalled();
    expect(mode.state.stt.ready).toBe(false);
    // The failure carries what was measured, not the Windows language-pack sentence of the demoted rung.
    expect(failures).toHaveLength(1);
    expect(failures[0]).not.toMatch(/Windows speech language pack/);
    expect(failures[0]).toMatch(/speech model is not loaded/i);
    expect(mode.state.stt.lastError).toBe(failures[0]);
  });

  it("a ready faster-whisper worker starts dictation and leaves no stale error", async () => {
    arrange({
      available: true,
      ready: true,
      engine: "faster-whisper",
      dependency: "ready",
      worker: "ready",
      inference: "verified",
      model: "small",
      reason: null,
    });
    mode.state.stt.lastError = "voice: the old fault";
    mode.startRecognition();
    await mode.recognitionRun;
    expect(started).toHaveBeenCalledTimes(1);
    expect(mode.state.stt.ready).toBe(true);
    expect(mode.state.stt.lastError).toBeNull();
    expect(failures).toHaveLength(0);
  });
});

describe("the repair step waits for the ear", () => {
  it("is ok only when the ear is ready and the dictation opened", async () => {
    arrange({
      available: true,
      ready: true,
      engine: "faster-whisper",
      dependency: "ready",
      worker: "ready",
      inference: "verified",
      reason: null,
    });
    mode.startDesktopDictation = (() => {
      mode.dictationStart = Promise.resolve(true);
    }) as unknown as () => void;
    expect(await mode.restartEar()).toEqual({ ok: true });
  });

  it("an ear that stays not ready reports the measured reason, not ok", async () => {
    arrange({
      available: true,
      ready: false,
      engine: "faster-whisper",
      dependency: "ready",
      worker: "crashed",
      inference: "failed",
      reason: null,
    });
    const result = await mode.restartEar();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/worker stopped|could not load/i);
    expect(started).not.toHaveBeenCalled();
  });
});

describe("the reason is never empty", () => {
  it("is derived from what the status measured", () => {
    expect(sttNotReadyReason({ reason: "The speech weights are not on disk." })).toBe(
      "The speech weights are not on disk.",
    );
    expect(sttNotReadyReason({ loading: { stage: "model", elapsedMs: 34_000 } })).toMatch(
      /speech model is loading \(34 s\)/,
    );
    expect(
      sttNotReadyReason({ loading: { stage: "model", elapsedMs: 70_000, slow: true } }),
    ).toMatch(/still loading \(70 s\)/);
    expect(sttNotReadyReason({ dependency: "missing" })).toMatch(/not installed/);
    expect(sttNotReadyReason({ worker: "crashed" })).toMatch(/worker stopped/);
    expect(sttNotReadyReason({ inference: "failed" })).toMatch(/could not load/);
    expect(sttNotReadyReason({})).toMatch(/not loaded yet/);
    expect(sttNotReadyReason({ reason: "" })).not.toMatch(/not verified yet/);
  });
});
