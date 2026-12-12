/**
 * Sleep, wake, lock and unlock as they reach Auto's microphone. The main process tells every page `system:suspend`
 * at sleep and at the lock, and `system:resume` at wake and at unlock. The page closes the microphone on the first and
 * opens it once on the second; a wake that follows an unlock finds it live and does nothing. Fake gate and fake
 * controller only: a real lid, lock screen and device are unverified here.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { voiceGate } from "../../src/lib/friday/voice-audio";

type Driver = {
  state: Record<string, unknown> & { mode: string; paused: boolean; muted: boolean };
  suspendedAuto: boolean;
  autoMicDeferred: boolean;
  callHold: boolean;
  onSystemSuspend: () => void;
  onSystemResume: () => void;
  openAutoMic: () => void;
  startRecognition: () => void;
  stopRecognition: () => void;
  cancelSpeech: () => void;
  applyVoiceHeal: (fault: string, manual?: boolean, execute?: boolean) => unknown;
  emit: () => void;
};
const d = assistantMode as unknown as Driver;
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

let opened = 0;
let healed: string[] = [];

beforeEach(() => {
  Object.assign(d.state, { mode: "auto", paused: false, muted: false });
  d.suspendedAuto = false;
  d.autoMicDeferred = false;
  d.callHold = false;
  opened = 0;
  healed = [];
  d.openAutoMic = () => void (opened += 1);
  d.startRecognition = () => undefined;
  d.stopRecognition = () => undefined;
  d.cancelSpeech = () => undefined;
  d.emit = () => undefined;
  d.applyVoiceHeal = (fault: string) => void healed.push(fault);
});
afterEach(() => vi.restoreAllMocks());

function liveMic(live: boolean) {
  const track = { readyState: live ? "live" : "ended" };
  vi.spyOn(voiceGate, "micStream").mockReturnValue({
    getAudioTracks: () => [track],
  } as unknown as MediaStream);
  vi.spyOn(voiceGate, "contextState").mockReturnValue(live ? "running" : "suspended");
}

describe("Auto's microphone across sleep and lock", () => {
  it("a suspend closes the microphone, and the next resume opens it exactly once", () => {
    const release = vi.spyOn(voiceGate, "release").mockImplementation(() => undefined);
    d.onSystemSuspend();
    expect(release).toHaveBeenCalledWith("auto-mode");
    d.onSystemResume();
    expect(opened).toBe(1);
    expect(healed).toEqual([]);
    // The unlock that follows a sleep's wake reports a resume again: the microphone is live, so nothing reopens.
    liveMic(true);
    d.onSystemResume();
    expect(opened).toBe(1);
    expect(healed).toEqual([]);
  });

  it("a resume with a dead or suspended microphone heals it through the one heal path", () => {
    liveMic(false);
    d.onSystemResume();
    expect(healed).toEqual(["mic-no-device"]);
    expect(opened).toBe(0);
  });

  it("a resume never opens the microphone in Manual, paused, muted or on a call hold", () => {
    for (const patch of [{ mode: "manual" }, { paused: true }, { muted: true }]) {
      Object.assign(d.state, { mode: "auto", paused: false, muted: false }, patch);
      d.suspendedAuto = true;
      d.autoMicDeferred = true;
      d.onSystemResume();
      expect(opened).toBe(0);
      expect(healed).toEqual([]);
      expect(d.suspendedAuto).toBe(false);
    }
    Object.assign(d.state, { mode: "auto", paused: false, muted: false });
    d.callHold = true;
    d.onSystemResume();
    expect(opened).toBe(0);
  });
});

describe("the main process reports the lock the same way as sleep", () => {
  const main = readFileSync("electron/main.cjs", "utf8").replace(/\r\n/g, "\n");

  it("sleep and the lock both send system:suspend; wake and unlock both send system:resume", () => {
    expect(main).toContain('powerMonitor.on("suspend", () => {');
    expect(main).toContain('powerMonitor.on("lock-screen", tellPagesSuspend)');
    expect(main).toMatch(/const tellPagesSuspend = \(\) => \{[\s\S]{0,200}"system:suspend"/);
    expect(main).toContain('powerMonitor.on("resume", wakeSession)');
    expect(main).toContain('powerMonitor.on("unlock-screen", wakeSession)');
    expect(main).toContain('open.webContents.send("system:resume")');
  });

  it("the lock does not stop the pressure monitor (only sleep does)", () => {
    const lock = main.indexOf('powerMonitor.on("lock-screen", tellPagesSuspend)');
    const sleep = main.indexOf('powerMonitor.on("suspend", () => {');
    expect(sleep).toBeGreaterThan(-1);
    expect(main.slice(sleep, lock)).toContain("pressureMonitor.stop()");
    expect(main.slice(lock, lock + 80)).not.toContain("pressureMonitor");
  });
});
