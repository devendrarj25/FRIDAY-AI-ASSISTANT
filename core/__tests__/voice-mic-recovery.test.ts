/**
 * The microphone side of recovery: the preflight names a state for every failure (and never reads an unknown Windows
 * answer as granted), device changes recover only while Auto owns the microphone, and the capture watchdog rebuilds
 * once, falls back once, then tells the truth. Pure: fake devices, no clock.
 */
import { describe, expect, it } from "vitest";
import {
  accessOf,
  echoGrantLine,
  mapMicError,
  runMicPreflight,
  type PreflightDeps,
} from "../../src/lib/friday/mic-preflight";
import {
  DEVICE_DEBOUNCE_MS,
  DEVICE_MAX_ATTEMPTS,
  planDeviceRecovery,
  type DeviceRecoveryInput,
} from "../../src/lib/friday/device-recovery";
import {
  WATCHDOG_LIMIT_MS,
  captureRateReport,
  watchdogDecision,
} from "../../src/lib/friday/capture-watchdog";

const track = (over: Record<string, unknown> = {}) => {
  const t = {
    readyState: "live",
    muted: false,
    label: "USB mic",
    stopped: false,
    stop() {
      t.stopped = true;
    },
    getSettings: () => ({
      deviceId: "usb",
      sampleRate: 48000,
      channelCount: 1,
      echoCancellation: true,
    }),
    ...over,
  };
  return t;
};
const stream = (t: ReturnType<typeof track>) => ({
  getAudioTracks: () => [t],
  getTracks: () => [t],
});
const refuse = (name: string) => async () => {
  throw Object.assign(new Error(name), { name });
};
const run = (deps: PreflightDeps) => runMicPreflight({ sleep: async () => undefined, ...deps });

describe("mic preflight", () => {
  it("an unknown Windows answer stays unknown and is never read as granted", () => {
    expect(accessOf(undefined)).toBe("unknown");
    expect(accessOf({ ok: false, status: "granted" })).toBe("unknown");
    expect(accessOf({ ok: true, status: "weird" })).toBe("unknown");
    expect(accessOf({ ok: true, status: "granted" })).toBe("granted");
  });

  it("maps every error name to a named state", () => {
    const names: Array<[string, string]> = [
      ["NotAllowedError", "permission-denied"],
      ["SecurityError", "blocked-by-policy"],
      ["NotFoundError", "no-device"],
      ["NotReadableError", "in-use"],
      ["OverconstrainedError", "constraints"],
      ["TypeError", "unsupported"],
      ["SomethingNew", "unknown"],
    ];
    for (const [name, state] of names) expect(mapMicError(name, "unknown", 1).state).toBe(state);
    expect(mapMicError("NotAllowedError", "denied", 1).opensPrivacyPage).toBe(true);
    expect(mapMicError("NotAllowedError", "not-determined", 1).state).toBe(
      "permission-not-determined",
    );
    expect(mapMicError("NotAllowedError", "granted", 1).state).toBe("refused");
    expect(mapMicError("NotFoundError", "granted", 0).line).toMatch(/Plug one in/);
  });

  it("opens no second capture while the shared microphone holds a live track", async () => {
    let opened = 0;
    const result = await run({
      liveTrack: () => track(),
      getUserMedia: async () => {
        opened += 1;
        return stream(track());
      },
    });
    expect(result.state).toBe("ready");
    expect(opened).toBe(0);
    expect(result.capture?.echoCancellation).toBe(true);
  });

  it("skips the capture when Windows says denied and offers the privacy page", async () => {
    let opened = 0;
    const result = await run({
      accessStatus: async () => ({ ok: true, status: "denied" }),
      getUserMedia: async () => {
        opened += 1;
        return stream(track());
      },
    });
    expect(result).toMatchObject({
      state: "permission-denied",
      opensPrivacyPage: true,
      retry: true,
    });
    expect(opened).toBe(0);
  });

  it("retries the system default when the saved device is gone, and stops the test track", async () => {
    const t = track();
    const asked: unknown[] = [];
    const result = await run({
      deviceId: "gone",
      getUserMedia: async (c) => {
        asked.push(c.audio["deviceId"]);
        if (c.audio["deviceId"])
          throw Object.assign(new Error("x"), { name: "OverconstrainedError" });
        return stream(t);
      },
    });
    expect(result.state).toBe("ready");
    expect(result.capture?.usedDefault).toBe(true);
    expect(asked).toHaveLength(2);
    expect(t.stopped).toBe(true);
  });

  it("names a busy, absent, muted or dead device", async () => {
    expect((await run({ getUserMedia: refuse("NotReadableError") })).state).toBe("in-use");
    const none = await run({ enumerate: async () => [], getUserMedia: refuse("NotFoundError") });
    expect(none.state).toBe("no-device");
    expect(none.enumerated).toBe(true);
    const muted = track({ muted: true });
    expect((await run({ getUserMedia: async () => stream(muted) })).state).toBe("track-muted");
    expect(muted.stopped).toBe(true);
    const dead = track({ readyState: "ended" });
    expect((await run({ getUserMedia: async () => stream(dead) })).state).toBe("in-use");
    expect((await run({})).state).toBe("unsupported");
  });

  it("never claims echo cancellation the track did not grant", () => {
    expect(echoGrantLine(true, null).honest).toBe(false);
    expect(echoGrantLine(true, false).line).toMatch(/did not grant/);
    expect(echoGrantLine(true, true).line).toMatch(/is on/);
  });
});

describe("device recovery", () => {
  const input = (over: Partial<DeviceRecoveryInput> = {}): DeviceRecoveryInput => ({
    event: "devicechange",
    mode: "auto",
    paused: false,
    muted: false,
    stopped: false,
    savedId: "usb",
    inputs: [{ id: "usb" }],
    ...over,
  });

  it("never acts unless Auto owns the microphone", () => {
    expect(planDeviceRecovery(input({ mode: "chat" }))).toMatchObject({
      act: false,
      why: "not-auto",
    });
    expect(planDeviceRecovery(input({ mode: "manual" })).act).toBe(false);
    expect(planDeviceRecovery(input({ muted: true }))).toMatchObject({ act: false, why: "muted" });
    expect(planDeviceRecovery(input({ paused: true }))).toMatchObject({
      act: false,
      why: "paused",
    });
    expect(planDeviceRecovery(input({ stopped: true }))).toMatchObject({
      act: false,
      why: "stopped",
    });
  });

  it("stop beats pause beats mute", () => {
    expect(planDeviceRecovery(input({ stopped: true, paused: true, muted: true }))).toMatchObject({
      why: "stopped",
    });
    expect(planDeviceRecovery(input({ paused: true, muted: true }))).toMatchObject({
      why: "paused",
    });
  });

  it("reopens the saved device when it is there and keeps the choice when it is unplugged", () => {
    expect(planDeviceRecovery(input())).toMatchObject({
      act: true,
      deviceId: "usb",
      restore: null,
    });
    const gone = planDeviceRecovery(input({ inputs: [{ id: "other" }] }));
    expect(gone).toMatchObject({ act: true, deviceId: null, restore: "usb", clearSaved: false });
  });

  it("backs off after a failed reopen and gives up after the limit", () => {
    const first = planDeviceRecovery(input());
    const second = planDeviceRecovery(input({ attempt: 2 }));
    expect(first.act && first.delayMs).toBeGreaterThanOrEqual(DEVICE_DEBOUNCE_MS - 1);
    expect(second.act && first.act && second.delayMs > first.delayMs).toBe(true);
    expect(planDeviceRecovery(input({ attempt: DEVICE_MAX_ATTEMPTS }))).toMatchObject({
      act: false,
      why: "gave-up",
    });
  });
});

describe("capture watchdog", () => {
  const stalled = {
    live: true,
    path: "worklet" as const,
    silentMs: WATCHDOG_LIMIT_MS,
    processorErrors: 0,
    rebuilds: 0,
    fellBack: false,
  };

  it("leaves a healthy or closed graph alone", () => {
    expect(watchdogDecision({ ...stalled, silentMs: 100 }).action).toBe("ok");
    expect(watchdogDecision({ ...stalled, live: false }).action).toBe("ok");
  });

  it("rebuilds once, then falls back to the analyser, then reports the ear is not ready", () => {
    expect(watchdogDecision(stalled).action).toBe("rebuild");
    expect(watchdogDecision({ ...stalled, rebuilds: 1 }).action).toBe("fallback");
    const last = watchdogDecision({ ...stalled, rebuilds: 1, fellBack: true });
    expect(last.action).toBe("report");
    expect(last.line).toMatch(/ear is not ready/i);
    expect(watchdogDecision({ ...stalled, path: "analyser", rebuilds: 1 }).action).toBe("report");
  });

  it("a processor error is a stall at once", () => {
    expect(watchdogDecision({ ...stalled, silentMs: 0, processorErrors: 1 }).action).toBe(
      "rebuild",
    );
  });

  it("reports the real rate and says when the device rate was converted", () => {
    expect(captureRateReport({ ctx: 48000, track: 16000 })).toMatchObject({
      converted: true,
      frameRate: 48000,
    });
    expect(captureRateReport({ ctx: 16000, track: 16000 }).converted).toBe(false);
    expect(captureRateReport({ ctx: null, track: null }).frameRate).toBeNull();
    expect(captureRateReport({ ctx: null, track: null }).line).toMatch(/not known/);
  });
});
