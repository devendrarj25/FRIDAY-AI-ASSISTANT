import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The managed microphone: a saved microphone is never overwritten by a fallback open, an open stream that sends no
 * sound (muted track, digital silence) is named instead of read as "Listening", the quiet-microphone gain reaches the
 * audio the ear hears and ends with the quiet, the fallback capture steps keep the owner's echo and gain choices, a
 * refused permission is not retried in a loop, and a gave-up gate is visible. Fake devices, fake timers and a hand
 * pumped animation frame only; what a real Windows driver or privacy switch does is unverified until the owner's PC
 * shows it.
 */
const g = globalThis as unknown as Record<string, unknown>;
g["window"] ??= globalThis;
let pending: (() => void) | null = null;
g["requestAnimationFrame"] = (fn: () => void) => {
  pending = fn;
  return 1;
};
g["cancelAnimationFrame"] = () => {
  pending = null;
};

type Handlers = Record<string, Array<() => void>>;
type Tr = {
  stopped: boolean;
  readyState: string;
  muted: boolean;
  enabled: boolean;
  label: string;
  handlers: Handlers;
  stop(): void;
  addEventListener(name: string, fn: () => void): void;
  removeEventListener(name: string, fn: () => void): void;
  getSettings(): object;
};
const tracks: Tr[] = [];
let down: string | null = null;
/** Names of errors the next calls throw, in order (a busy saved device, then success). */
let failures: string[] = [];
const constraintsSeen: Array<Record<string, unknown>> = [];
/** What the fake analyser reads: every sample takes this value. */
let signal = 0.05;
const gum = vi.fn(async (constraints: { audio: unknown }) => {
  constraintsSeen.push(constraints as Record<string, unknown>);
  const failure = failures.shift() ?? down;
  if (failure) throw Object.assign(new Error(failure), { name: failure });
  const t: Tr = {
    stopped: false,
    readyState: "live",
    muted: false,
    enabled: true,
    label: "Microphone Array",
    handlers: {},
    stop() {
      this.stopped = true;
      this.readyState = "ended";
    },
    addEventListener(name, fn) {
      (this.handlers[name] ??= []).push(fn);
    },
    removeEventListener(name, fn) {
      this.handlers[name] = (this.handlers[name] ?? []).filter((h) => h !== fn);
    },
    getSettings: () => ({ sampleRate: 48000, deviceId: "mic-default" }),
  };
  tracks.push(t);
  return { getAudioTracks: () => [t], getTracks: () => [t] };
});
Object.defineProperty(globalThis.navigator, "mediaDevices", {
  configurable: true,
  value: {
    getUserMedia: gum,
    addEventListener() {},
    removeEventListener() {},
    enumerateDevices: async () => [],
  },
});
class Ctx {
  state = "running";
  sampleRate = 48000;
  baseLatency = 0;
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createAnalyser() {
    return {
      fftSize: 1024,
      smoothingTimeConstant: 0,
      connect() {},
      disconnect() {},
      getFloatTimeDomainData(buffer: Float32Array) {
        buffer.fill(signal);
      },
    };
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}
g["AudioContext"] = Ctx;
(g["window"] as Record<string, unknown>)["AudioContext"] = Ctx;

import {
  MIC_FALLBACK_LINE,
  MIC_GAVE_UP_LINE,
  MIC_PRIVACY_LINK,
  silentStreamFault,
} from "../../src/lib/friday/mic-faults";
import { runMicPreflight } from "../../src/lib/friday/mic-preflight";
import { plainFaultLine, trackWatch } from "../../src/lib/friday/mic-session";
import { relaxedCapture, rememberDevice } from "../../src/lib/friday/mic-truth";
import { MUTE_GRACE_MS, micWatch } from "../../src/lib/friday/pcm-capture";
import { preferences } from "../../src/lib/friday/preferences";
import {
  QUIET_RECOVER_FLOOR,
  QUIET_RECOVER_MS,
  SILENT_STREAM_MS,
  VoiceGate,
  applyInputGain,
  capturePlan,
  isDigitalSilence,
  quietRecovered,
  silentStreamPlan,
} from "../../src/lib/friday/voice-audio";

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

/** One animation frame, 16 ms of fake time apart. */
async function frames(count: number, ms = 16) {
  for (let i = 0; i < count; i += 1) {
    await vi.advanceTimersByTimeAsync(ms);
    const run = pending;
    pending = null;
    run?.();
  }
}
const fire = (track: Tr, name: string) => (track.handlers[name] ?? []).forEach((fn) => fn());
const reset = () => {
  tracks.length = 0;
  failures = [];
  constraintsSeen.length = 0;
  down = null;
  signal = 0.05;
  pending = null;
  gum.mockClear();
};

beforeEach(() => {
  reset();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a saved microphone is never replaced by a fallback", () => {
  it("rememberDevice keeps a non-empty choice and only an empty one takes what opened", () => {
    expect(rememberDevice("array-mic", "headset")).toBe("headset");
    expect(rememberDevice("headset", "headset")).toBe("headset");
    expect(rememberDevice("array-mic", "")).toBe("array-mic");
    expect(rememberDevice("array-mic", null)).toBe("array-mic");
    expect(rememberDevice(null, "headset")).toBe("headset");
    expect(rememberDevice(null, null)).toBeNull();
  });

  it("the gate reports a fallback when the saved device was busy and the default opened", async () => {
    failures = ["NotReadableError"];
    const gate = new VoiceGate();
    expect(await gate.acquire("auto", "usb-headset")).toBe(true);
    expect(gate.openedWithFallback()).toBe(true);
    // The saved device was asked for first, then the open went on without it.
    const first = constraintsSeen[0]?.["audio"] as { deviceId?: { exact?: string } };
    expect(first.deviceId?.exact).toBe("usb-headset");
    const second = constraintsSeen[1]?.["audio"] as Record<string, unknown>;
    expect(second).not.toHaveProperty("deviceId");
    gate.release("auto");
    expect(gate.openedWithFallback()).toBe(false);
  });

  it("a clean open of the saved device, or of the default, is no fallback", async () => {
    const gate = new VoiceGate();
    expect(await gate.acquire("auto", "usb-headset")).toBe(true);
    expect(gate.openedWithFallback()).toBe(false);
    gate.release("auto");
    expect(await gate.acquire("auto", null)).toBe(true);
    expect(gate.openedWithFallback()).toBe(false);
    gate.release("auto");
  });

  it("the plain line names the default and says the choice stays", () => {
    expect(MIC_FALLBACK_LINE).toMatch(/default microphone until the one you chose returns/);
  });

  it("source: Auto keeps the saved id on a fallback and says so", () => {
    const src = read("src/lib/friday/assistant-mode.ts");
    expect(src).toContain("rememberDevice(worked, previous)");
    expect(src).toContain("voiceGate.openedWithFallback()");
    expect(src).toContain("MIC_FALLBACK_LINE");
  });
});

describe("the fallback capture steps keep the owner's processing choices", () => {
  it("relaxedCapture keeps echo, noise and gain, and drops only the exact device and the rate", () => {
    const flags = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    const strict = relaxedCapture(0, "mic-a", flags);
    expect(strict?.audio).toMatchObject({
      deviceId: { exact: "mic-a" },
      ...flags,
      channelCount: 1,
    });
    const second = relaxedCapture(1, "mic-a", flags);
    expect(second?.audio).toEqual(flags);
    expect(second).not.toHaveProperty("deviceId");
    expect(relaxedCapture(1)?.audio).toEqual({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
    expect(relaxedCapture(2, "mic-a", flags)?.audio).toBe(true);
    expect(relaxedCapture(3)).toBeNull();
  });

  it("capturePlan(1) follows the stored gain mode and the noise switch instead of forcing them on", () => {
    const before = preferences.getSnapshot().voice.ears;
    try {
      for (const agc of ["own", "off"] as const) {
        preferences.setVoice({ ears: { ...before, agc } });
        expect(capturePlan(0, "mic-a", false)?.audio).toMatchObject({ autoGainControl: false });
        expect(capturePlan(1, "mic-a", false)?.audio).toMatchObject({
          autoGainControl: false,
          noiseSuppression: false,
          echoCancellation: true,
        });
      }
      preferences.setVoice({ ears: { ...before, agc: "browser" } });
      expect(capturePlan(1, "mic-a", true)?.audio).toMatchObject({ autoGainControl: true });
      expect(capturePlan(2, "mic-a", true)?.audio).toBe(true);
    } finally {
      preferences.setVoice({ ears: before });
    }
  });
});

describe("silentStreamPlan names a live microphone that sends no sound", () => {
  const base = {
    zeroMs: 0,
    mutedMs: 0,
    heardSound: false,
    live: true,
    enabled: true,
    running: true,
    speakingGuard: false,
  };

  it("digital silence is zero RMS and zero peak; a quiet real signal is not", () => {
    expect(isDigitalSilence(0, 0)).toBe(true);
    expect(isDigitalSilence(0.0000001, 0)).toBe(true);
    expect(isDigitalSilence(0.002, 0.01)).toBe(false);
    expect(isDigitalSilence(0, 0.05)).toBe(false);
  });

  it("zeros past the dwell are silent; before it, or with a signal, nothing", () => {
    expect(silentStreamPlan({ ...base, zeroMs: SILENT_STREAM_MS })).toBe("silent");
    expect(silentStreamPlan({ ...base, zeroMs: SILENT_STREAM_MS - 1 })).toBe("");
    expect(silentStreamPlan({ ...base, zeroMs: 0 })).toBe("");
  });

  it("a stream that already spoke and then goes to exact zeros (a noise gate) is not a fault", () => {
    expect(silentStreamPlan({ ...base, zeroMs: 99999, heardSound: true })).toBe("");
    expect(
      silentStreamPlan({ ...base, zeroMs: 99999, heardSound: true, mutedMs: MUTE_GRACE_MS }),
    ).toBe("muted");
  });

  it("a mute is waited out and named only when it lasts; it wins over silence", () => {
    expect(silentStreamPlan({ ...base, mutedMs: MUTE_GRACE_MS - 1 })).toBe("");
    expect(silentStreamPlan({ ...base, mutedMs: MUTE_GRACE_MS })).toBe("muted");
    expect(silentStreamPlan({ ...base, mutedMs: MUTE_GRACE_MS, zeroMs: 9999 })).toBe("muted");
  });

  it("no false positives: her own voice playing, a suspended context, a dead or disabled track", () => {
    const long = { ...base, zeroMs: 9999 };
    expect(silentStreamPlan({ ...long, speakingGuard: true })).toBe("");
    expect(silentStreamPlan({ ...long, running: false })).toBe("");
    expect(silentStreamPlan({ ...long, live: false })).toBe("");
    expect(silentStreamPlan({ ...long, enabled: false })).toBe("");
  });

  it("the fault view is plain, has Retry, and Windows' privacy answer wins; unknown stays unknown", () => {
    const silent = silentStreamFault("silent");
    expect(silent).toMatchObject({ state: "device-error", retry: true });
    expect(silent.line).toMatch(/open but sends no sound/);
    expect(silent.settingsLink).toBe(MIC_PRIVACY_LINK);
    expect(silentStreamFault("muted").line).toMatch(/muting the microphone/);
    expect(silentStreamFault("muted").settingsLink).toBeUndefined();
    expect(silentStreamFault("silent", "denied")).toMatchObject({
      state: "permission-denied",
      settingsLink: MIC_PRIVACY_LINK,
    });
    expect(silentStreamFault("silent", "granted").line).toBe(silent.line);
    expect(silentStreamFault("silent", "unknown").line).toBe(silent.line);
    expect(silentStreamFault("silent", null).line).toBe(silent.line);
  });

  it("the plain fault table knows both new lines in every language", () => {
    expect(plainFaultLine(silentStreamFault("silent").line)).toMatch(/no sound is arriving/);
    expect(plainFaultLine(silentStreamFault("muted").line, "hinglish")).toMatch(/awaaz/);
    expect(plainFaultLine(MIC_GAVE_UP_LINE)).toBe(MIC_GAVE_UP_LINE);
    expect(plainFaultLine(MIC_GAVE_UP_LINE, "hinglish")).toMatch(/dobara nahi khul/);
  });
});

describe("the gate watches the live stream", () => {
  async function openGate(probe?: () => Promise<string>) {
    const gate = new VoiceGate();
    if (probe) gate.setAccessProbe(probe);
    expect(await gate.acquire("auto", null)).toBe(true);
    return gate;
  }

  it("exact zeros for the dwell raise one silent fault; sound returning clears it", async () => {
    signal = 0;
    const gate = await openGate();
    await frames(Math.ceil(SILENT_STREAM_MS / 16) - 20);
    expect(gate.silentKind()).toBe("");
    await frames(40);
    expect(gate.silentKind()).toBe("silent");
    expect(gate.lastCaptureFailure()).toMatchObject({ state: "device-error" });
    expect(gate.lastCaptureFailure()?.reason).toMatch(/sends no sound/);
    expect(gate.signalState()).toBe("silent");
    signal = 0.05;
    await frames(2);
    expect(gate.silentKind()).toBe("");
    expect(gate.lastCaptureFailure()).toBeNull();
    expect(gate.signalState()).toBe("heard");
    gate.release("auto");
  });

  it("asks Windows once per episode and shows the privacy line when it says denied", async () => {
    signal = 0;
    const probe = vi.fn(async () => "denied");
    const gate = await openGate(probe);
    await frames(Math.ceil(SILENT_STREAM_MS / 16) + 10);
    await vi.advanceTimersByTimeAsync(0);
    await frames(60);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(gate.lastCaptureFailure()).toMatchObject({ state: "permission-denied" });
    expect(gate.lastCaptureFailure()?.reason).toMatch(/Windows privacy settings/);
    gate.release("auto");
  });

  it("an unknown Windows answer raises no privacy line", async () => {
    signal = 0;
    const gate = await openGate(async () => "unknown");
    await frames(Math.ceil(SILENT_STREAM_MS / 16) + 10);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.lastCaptureFailure()?.state).toBe("device-error");
    gate.release("auto");
  });

  it("a gated input that spoke earlier and then sends exact zeros raises no fault", async () => {
    signal = 0.05;
    const gate = await openGate();
    await frames(5);
    signal = 0;
    await frames(Math.ceil((SILENT_STREAM_MS * 3) / 16));
    expect(gate.silentKind()).toBe("");
    expect(gate.lastCaptureFailure()).toBeNull();
    gate.release("auto");
  });

  it("a quiet but non-zero input never raises the silent fault", async () => {
    signal = 0.001;
    const gate = await openGate();
    await frames(Math.ceil((SILENT_STREAM_MS * 2) / 16));
    expect(gate.silentKind()).toBe("");
    expect(gate.lastCaptureFailure()).toBeNull();
    gate.release("auto");
  });

  it("her own voice playing keeps zeros from counting", async () => {
    signal = 0;
    const gate = await openGate();
    gate.setSpeakingGuard(true);
    await frames(Math.ceil((SILENT_STREAM_MS * 2) / 16));
    expect(gate.silentKind()).toBe("");
    gate.release("auto");
  });

  it("zeros heard while she speaks do not carry into the moment she stops", async () => {
    signal = 0;
    const gate = await openGate();
    gate.setSpeakingGuard(true);
    await frames(Math.ceil((SILENT_STREAM_MS * 2) / 16));
    gate.setSpeakingGuard(false);
    await frames(Math.ceil(SILENT_STREAM_MS / 16) - 20);
    expect(gate.silentKind()).toBe("");
    expect(gate.lastCaptureFailure()).toBeNull();
    await frames(40);
    expect(gate.silentKind()).toBe("silent");
    gate.release("auto");
  });

  it("a short mute is waited out; a long one is named; its unmute clears it", async () => {
    const gate = await openGate();
    const track = tracks[0]!;
    track.muted = true;
    fire(track, "mute");
    await frames(Math.floor((MUTE_GRACE_MS - 200) / 16));
    track.muted = false;
    fire(track, "unmute");
    await frames(10);
    expect(gate.silentKind()).toBe("");

    track.muted = true;
    fire(track, "mute");
    await frames(Math.ceil(MUTE_GRACE_MS / 16) + 5);
    expect(gate.silentKind()).toBe("muted");
    expect(gate.lastCaptureFailure()?.reason).toMatch(/muting the microphone/);
    track.muted = false;
    fire(track, "unmute");
    expect(gate.silentKind()).toBe("");
    expect(gate.lastCaptureFailure()).toBeNull();
    gate.release("auto");
  });

  it("the stuck-track counters are real: zeros fill them, and a changing signal keeps them low", async () => {
    signal = 0;
    const gate = await openGate();
    await frames(70);
    const stuck = gate.watchCounters();
    expect(stuck.frames).toBeGreaterThan(50);
    expect(stuck.sameEnergy).toBeGreaterThan(40);
    expect(trackWatch({ ...stuck, handles: 1, crashes: 0 }).stuck).toBe(true);
    gate.release("auto");

    const live = new VoiceGate();
    await live.acquire("auto", null);
    for (let i = 0; i < 70; i += 1) {
      signal = 0.02 + (i % 7) * 0.01;
      await frames(1);
    }
    expect(trackWatch({ ...live.watchCounters(), handles: 1, crashes: 0 }).stuck).toBe(false);
    live.release("auto");
  });

  it("source: the Doctor reads the gate's counters, not constants", () => {
    const doc = read("src/lib/friday/voice-doctor.ts");
    expect(doc).toContain("voiceGate.watchCounters()");
    expect(doc).toContain("frames: counters.frames");
  });
});

describe("the quiet-microphone gain reaches the ear and ends with the quiet", () => {
  it("applyInputGain scales in place, clamps to the legal range, and leaves gain 1 alone", () => {
    const frame = new Float32Array([0.1, -0.2, 0.6, -0.9, 0]);
    applyInputGain(frame, 1);
    expect(Array.from(frame)).toEqual(Array.from(new Float32Array([0.1, -0.2, 0.6, -0.9, 0])));
    expect(applyInputGain(frame, 2)).toBe(frame);
    expect(frame[0]).toBeCloseTo(0.2, 6);
    expect(frame[1]).toBeCloseTo(-0.4, 6);
    expect(frame[2]).toBe(1);
    expect(frame[3]).toBe(-1);
    expect(frame[4]).toBe(0);
  });

  it("source: the worklet frames that feed the ring carry the gain, and the level is not boosted twice", () => {
    const audio = read("src/lib/friday/voice-audio.ts");
    expect(audio).toMatch(
      /applyInputGain\(event\.data as Float32Array, this\.softwareGain\)[\s\S]{0,200}noteCaptureFrame\(frame/,
    );
    expect(audio).toContain("const level = cleaned === null ? analyserLevel : cleaned;");
    expect(audio).not.toContain("cleaned * (this.softwareGain");
  });

  it("recovery needs the floor above the level for a while, and an active notice or gain", () => {
    const ok = { floor: QUIET_RECOVER_FLOOR, aboveMs: QUIET_RECOVER_MS, active: true };
    expect(quietRecovered(ok)).toBe(true);
    expect(quietRecovered({ ...ok, floor: QUIET_RECOVER_FLOOR - 0.001 })).toBe(false);
    expect(quietRecovered({ ...ok, aboveMs: QUIET_RECOVER_MS - 1 })).toBe(false);
    expect(quietRecovered({ ...ok, active: false })).toBe(false);
  });

  it("the gain drops back to 1 once the room is loud enough for a few seconds", async () => {
    signal = 0.02;
    const gate = new VoiceGate();
    await gate.acquire("auto", null);
    gate.setSoftwareGain(2);
    await frames(10);
    expect(gate.getSnapshot().softwareGain).toBe(2);
    await frames(Math.ceil(QUIET_RECOVER_MS / 16) + 20);
    expect(gate.getSnapshot().softwareGain).toBe(1);
    expect(gate.quietNotice()).toBe("");
    gate.release("auto");
  });

  it("recovery reads the floor before the gain, so a borderline room keeps its margin", async () => {
    signal = 0.0035;
    const gate = new VoiceGate();
    await gate.acquire("auto", null);
    gate.setSoftwareGain(2);
    await frames(Math.ceil((QUIET_RECOVER_MS * 6) / 16));
    expect(gate.getSnapshot().softwareGain).toBe(2);
    gate.release("auto");
  });

  it("the gain and the notice start over with a new open and with a recalibration", async () => {
    signal = 0.0005;
    const gate = new VoiceGate();
    await gate.acquire("auto", null);
    gate.setSoftwareGain(2);
    await frames(3);
    expect(gate.getSnapshot().softwareGain).toBe(2);
    gate.recalibrate();
    await frames(1);
    expect(gate.getSnapshot().softwareGain).toBe(1);
    gate.setSoftwareGain(2);
    gate.release("auto");
    await gate.acquire("auto", null);
    await frames(1);
    expect(gate.getSnapshot().softwareGain).toBe(1);
    expect(gate.quietNotice()).toBe("");
    gate.release("auto");
  });

  it("source: the heal's once-per-run flag follows the notice instead of lasting the whole run", () => {
    const src = read("src/lib/friday/assistant-mode.ts");
    expect(src).toMatch(
      /if \(!voiceGate\.quietNotice\(\)\) \{[\s\S]{0,200}this\.quietHealSent = false;\s*return;/,
    );
  });
});

describe("a refused permission is not retried, and a gave-up gate is visible", () => {
  it("a track that ends under a refused permission opens once more, then stops and says so", async () => {
    const gate = new VoiceGate();
    expect(await gate.acquire("auto", null)).toBe(true);
    expect(gate.gaveUpReopening()).toBe(false);
    down = "NotAllowedError";
    tracks[0]!.stop();
    fire(tracks[0]!, "ended");
    await vi.advanceTimersByTimeAsync(40_000);
    expect(gum).toHaveBeenCalledTimes(2);
    expect(gate.gaveUpReopening()).toBe(true);
    expect(gate.lastCaptureFailure()?.state).toBe("permission-denied");
    gate.release("auto");
    expect(gate.gaveUpReopening()).toBe(false);
  });

  it("a device that never returns is retried on the backoff, then reported as given up; the next success clears it", async () => {
    const gate = new VoiceGate();
    expect(await gate.acquire("auto", null)).toBe(true);
    const seen: boolean[] = [];
    gate.subscribe(() => seen.push(gate.gaveUpReopening()));
    down = "NotFoundError";
    tracks[0]!.stop();
    fire(tracks[0]!, "ended");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gate.gaveUpReopening()).toBe(true);
    expect(seen).toContain(true);
    expect(gate.lastCaptureFailure()?.state).toBe("no-microphone");
    down = null;
    expect(await gate.start(null)).toBe(true);
    expect(gate.gaveUpReopening()).toBe(false);
    expect(gate.lastCaptureFailure()).toBeNull();
    gate.release("auto");
  });

  it("a permission refusal tries no second device or step", async () => {
    down = "NotAllowedError";
    const gate = new VoiceGate();
    expect(await gate.start("usb-headset")).toBe(false);
    expect(gum).toHaveBeenCalledTimes(1);
    expect(gate.lastCaptureFailure()?.state).toBe("permission-denied");
  });

  it("a graph the gate opened a moment ago answers a second request for the same input", async () => {
    const gate = new VoiceGate();
    await gate.acquire("auto", null);
    expect(gate.openedRecently(null, 1500)).toBe(true);
    expect(gate.openedRecently("another-mic", 1500)).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(gate.openedRecently(null, 1500)).toBe(false);
    gate.release("auto");
    expect(gate.openedRecently(null, 1500)).toBe(false);
  });

  it("a request for the default matches a graph already on the default because the saved mic was busy", async () => {
    failures = ["NotReadableError"];
    const gate = new VoiceGate();
    await gate.acquire("auto", "usb-headset");
    expect(gate.openedRecently(null, 1500)).toBe(true);
    gate.release("auto");
  });

  it("a saved microphone that returns is not mistaken for the default the graph opened on", async () => {
    failures = ["NotReadableError"];
    const gate = new VoiceGate();
    await gate.acquire("auto", "usb-headset");
    expect(gate.openedWithFallback()).toBe(true);
    expect(gate.openedRecently("usb-headset", 1500)).toBe(false);
    expect(gate.openedRecently(null, 1500)).toBe(true);
    gate.release("auto");
  });

  it("source: the assistant shows the lost microphone, and an owner's pick always opens", () => {
    const src = read("src/lib/friday/assistant-mode.ts");
    expect(src).toContain("voiceGate.gaveUpReopening()");
    expect(src).toContain("this.noteGateFault();");
    expect(src).toContain("voiceGate.openedRecently(plan.deviceId, FRESH_OPEN_MS)");
    expect(src).toMatch(
      /applyInputChoice\(\): Promise<void> \{\s*return this\.reopenInput\("hotplug", 0, true\);/,
    );
    expect(src).toContain("voiceGate.setAccessProbe(");
  });
});

describe("a dictation mute is waited out and reports again after it clears", () => {
  const watch = (extra: Partial<Parameters<typeof micWatch>[0]>) =>
    micWatch({
      live: true,
      lastFrameMono: 0,
      nowMono: 5_000,
      lastWall: 0,
      nowWall: 0,
      speechForMs: 0,
      capturedSamples: 0,
      segmentWallMs: 0,
      maxUtteranceMs: 60_000,
      ...extra,
    });

  it("a mute under the grace restarts nothing, a longer one does, and no duration means at once", () => {
    expect(watch({ muted: true, mutedForMs: MUTE_GRACE_MS - 1 }).restart).toBe(false);
    expect(watch({ muted: true, mutedForMs: MUTE_GRACE_MS }).kind).toBe("track-muted");
    expect(watch({ muted: true }).kind).toBe("track-muted");
    expect(watch({ muted: false, mutedForMs: 9999 }).restart).toBe(false);
  });

  it("source: dictation binds unmute, clears its fault memory, and notes a mute instead of raising it", () => {
    const src = read("src/lib/friday/voice-stt.ts");
    expect(src).toContain('track.addEventListener("unmute"');
    expect(src).toMatch(
      /track\.addEventListener\("unmute", \(\) => \{[\s\S]{0,160}this\.lastFault = "";/,
    );
    expect(src).not.toContain('track.addEventListener("mute", mark)');
    expect(src).toContain("mutedForMs:");
  });
});

describe("Check microphone does not call a silent live track delivering", () => {
  const live = (over: Record<string, unknown> = {}) => ({
    readyState: "live",
    muted: false,
    label: "USB mic",
    getSettings: () => ({ deviceId: "usb", sampleRate: 48000, echoCancellation: true }),
    ...over,
  });
  const run = (deps: Parameters<typeof runMicPreflight>[0]) =>
    runMicPreflight({ sleep: async () => undefined, ...deps });

  it("a muted live track is the muted state with Retry", async () => {
    const result = await run({ liveTrack: () => live({ muted: true }) });
    expect(result).toMatchObject({ state: "track-muted", retry: true });
  });

  it("a live track that sends only zeros is no-signal, with the privacy page and Retry", async () => {
    const result = await run({ liveTrack: () => live(), liveSignal: () => "silent" });
    expect(result).toMatchObject({ state: "no-signal", retry: true, opensPrivacyPage: true });
    expect(result.line).toMatch(/open but sends no sound/);
  });

  it("only heard sound is called delivering; before any sound it says only that the microphone is open", async () => {
    const heard = await run({ liveTrack: () => live(), liveSignal: () => "heard" });
    expect(heard.state).toBe("ready");
    expect(heard.line).toBe("The microphone is open and delivering audio.");
    const unknown = await run({ liveTrack: () => live(), liveSignal: () => "unknown" });
    expect(unknown.state).toBe("ready");
    expect(unknown.line).not.toMatch(/delivering/);
    const none = await run({ liveTrack: () => live() });
    expect(none.line).not.toMatch(/delivering/);
  });

  it("source: the real check reads the gate's signal", () => {
    expect(read("src/lib/friday/mic-check.ts")).toContain(
      "liveSignal: () => voiceGate.signalState()",
    );
  });
});
