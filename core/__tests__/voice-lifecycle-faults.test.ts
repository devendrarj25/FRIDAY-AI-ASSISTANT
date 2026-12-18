/**
 * Voice lifecycle faults, one behaviour each: permission denied, device unplugged, speech model not ready, kernel
 * down, and leaving Auto. In every case the owner gets one plain reason, the microphone is let go, no dictation lease
 * stays held, and nothing is left running. Fake gate, fake desktop bridge, fake timers; a real microphone, driver,
 * kernel and model are unverified here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { markWorklet, resetCaptureRing } from "../../src/lib/friday/pcm-capture";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import { DesktopDictation, resetDictationLease, sttStatus } from "../../src/lib/friday/voice-stt";

let bridge: Record<string, unknown>;
let release: ReturnType<typeof vi.spyOn>;

function arrange(opts: { acquire: boolean; failure?: { state: string; reason: string } | null }) {
  const track = { readyState: "live", muted: false, addEventListener() {} };
  const stream = { getAudioTracks: () => [track] };
  vi.stubGlobal("MediaRecorder", undefined);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
  vi.stubGlobal("window", {
    friday: bridge,
    setInterval: (fn: TimerHandler, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: number) => clearInterval(id),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.spyOn(voiceGate, "acquire").mockResolvedValue(opts.acquire);
  vi.spyOn(voiceGate, "micStream").mockReturnValue(
    opts.acquire ? (stream as unknown as MediaStream) : null,
  );
  release = vi.spyOn(voiceGate, "release").mockImplementation(() => {});
  vi.spyOn(voiceGate, "lastCaptureFailure").mockReturnValue(
    (opts.failure ?? null) as ReturnType<typeof voiceGate.lastCaptureFailure>,
  );
  vi.spyOn(voiceGate, "subscribe").mockImplementation(() => () => {});
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  resetDictationLease();
  resetCaptureRing();
  markWorklet(true);
  bridge = {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetDictationLease();
});

async function begin() {
  const errors: string[] = [];
  const first = new DesktopDictation({
    onError: (m) => void errors.push(m),
    onFinal: () => undefined,
    silenceMs: () => 700,
  });
  const ok = await first.start();
  return { first, ok, errors };
}

describe("a microphone that cannot open", () => {
  it("permission denied: one reason, the holder let go, the lease free for a retry", async () => {
    arrange({
      acquire: false,
      failure: { state: "denied", reason: "Windows is blocking the microphone for FRIDAY." },
    });
    const { ok, errors } = await begin();
    expect(ok).toBe(false);
    expect(errors).toEqual(["Windows is blocking the microphone for FRIDAY."]);
    expect(release).toHaveBeenCalledWith("dictation");
    // The lease is free: a second dictation is not refused for a stale claim.
    arrange({ acquire: false, failure: { state: "denied", reason: "again" } });
    const again = await begin();
    expect(again.errors).toEqual(["again"]);
  });

  it("device unplugged: the reason is the device's, not a model fault", async () => {
    arrange({
      acquire: false,
      failure: {
        state: "device-error",
        reason: "The microphone was unplugged. FRIDAY is retrying.",
      },
    });
    const { ok, errors } = await begin();
    expect(ok).toBe(false);
    expect(errors[0]).toContain("unplugged");
    expect(release).toHaveBeenCalledWith("dictation");
  });
});

describe("a microphone that opens but nothing can hear", () => {
  it("model not ready: the microphone is let go and the model's reason is shown", async () => {
    bridge = {
      sttStatus: async () => ({
        available: true,
        ready: false,
        engine: "faster-whisper",
        reason: "The speech model is still loading.",
      }),
    };
    arrange({ acquire: true });
    const { ok, errors } = await begin();
    expect(ok).toBe(false);
    expect(errors).toEqual(["The speech model is still loading."]);
    expect(release).toHaveBeenCalledWith("dictation");
  });

  it("model still loading: the start waits for it (12 s at most) instead of failing at once", async () => {
    let calls = 0;
    bridge = {
      sttStatus: async () => {
        calls += 1;
        return calls < 4
          ? {
              available: true,
              ready: false,
              engine: "faster-whisper",
              loading: { stage: "model", elapsedMs: calls * 1000 },
            }
          : { available: true, ready: true, engine: "faster-whisper", model: "small" };
      },
    };
    arrange({ acquire: true });
    const errors: string[] = [];
    const dictation = new DesktopDictation({
      onError: (m) => void errors.push(m),
      onFinal: () => undefined,
      silenceMs: () => 700,
    });
    const started = dictation.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await started).toBe(true);
    expect(errors).toEqual([]);
    expect(calls).toBeGreaterThanOrEqual(4);
    dictation.stop();
  });

  it("model that keeps loading past the wait: one measured reason, never the generic line", async () => {
    bridge = {
      sttStatus: async () => ({
        available: true,
        ready: false,
        engine: "faster-whisper",
        loading: { stage: "model", elapsedMs: 90_000, slow: true },
      }),
    };
    arrange({ acquire: true });
    const errors: string[] = [];
    const dictation = new DesktopDictation({
      onError: (m) => void errors.push(m),
      onFinal: () => undefined,
      silenceMs: () => 700,
    });
    const started = dictation.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await started).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/speech|model/i);
    expect(errors[0]).not.toMatch(/not verified/i);
    expect(release).toHaveBeenCalledWith("dictation");
  });

  it("kernel down: the status call fails, the microphone is let go, a plain reason is shown", async () => {
    bridge = {
      sttStatus: async () => {
        throw new Error("kernel_down");
      },
    };
    arrange({ acquire: true });
    const { ok, errors } = await begin();
    expect(ok).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).not.toContain("audio capture is unavailable");
    expect(errors[0]!.length).toBeGreaterThan(10);
    expect(release).toHaveBeenCalledWith("dictation");
  });

  it("sttStatus never throws when the bridge fails, and says unavailable", async () => {
    bridge = {
      sttStatus: async () => {
        throw new Error("kernel_down");
      },
    };
    arrange({ acquire: true });
    const status = await sttStatus(true, true, false);
    expect(status.available).toBe(false);
  });
});

describe("leaving Auto", () => {
  it("closes the microphone and stops recognition, and Chat or Manual never opens it", () => {
    const d = assistantMode as unknown as {
      state: { mode: string };
      stopRecognition: () => void;
      emit: () => void;
    };
    (globalThis as unknown as { window?: unknown }).window ??= globalThis;
    const releaseGate = vi.spyOn(voiceGate, "release").mockImplementation(() => {});
    const stopGate = vi.spyOn(voiceGate, "stop").mockImplementation(() => {});
    const acquire = vi.spyOn(voiceGate, "acquire").mockResolvedValue(false);
    d.stopRecognition = () => undefined;
    d.emit = () => undefined;
    d.state.mode = "auto";
    assistantMode.setMode("manual");
    expect(releaseGate).toHaveBeenCalledWith("auto-mode");
    expect(stopGate).toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(d.state.mode).toBe("manual");
  });
});
