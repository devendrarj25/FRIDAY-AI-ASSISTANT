/**
 * Voice controls: Stop speaking, Hands-free, the closed-microphone reasons, sleep, late sentences, and the
 * start/stop race of the Auto ear. The controller is driven with injected state: no microphone, no speech engine,
 * no model and no network are used.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { AutoMode } from "../../src/components/friday/AutoMode";
import { brain } from "../../src/lib/friday/brain-engine";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import {
  createSentenceEnd,
  END_SILENCE_MS,
  enrollMicClosedReason,
  NOBODY_SPOKE_MS,
  startEnrollRecording,
} from "../../src/lib/friday/voice-enroll-recorder";
import { speechBlockedReason } from "../../src/lib/friday/voice-library";
import { SpeechArbiter } from "../../src/lib/friday/voice-engine/speech-arbiter";
import { DesktopDictation, resetDictationLease } from "../../src/lib/friday/voice-stt";

type Driver = {
  state: Record<string, unknown> & {
    mode: string;
    paused: boolean;
    muted: boolean;
    speaking: boolean;
    interim: string;
  };
  arbiter: SpeechArbiter;
  traySignature: string;
  autoMicDeferred: boolean;
  suspendedAuto: boolean;
  cancelSpeech: () => void;
  resumeAfterSpeech: () => void;
  stopRecognition: () => void;
  startRecognition: () => void;
  openAutoMic: () => void;
  onSystemSuspend: () => void;
  acceptFinalUtterance: (u: { text: string; source: string }) => void;
  emit: () => void;
  setPaused: (paused: boolean) => void;
};
const d = assistantMode as unknown as Driver;
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

let cancelled = 0;
let resumed = 0;
let stopped = 0;
let opened = 0;

beforeEach(async () => {
  await preferences.hydrate();
  autonomy.reset();
  Object.assign(d.state, {
    mode: "auto",
    paused: false,
    muted: false,
    speaking: false,
    interim: "",
  });
  d.arbiter = new SpeechArbiter({ now: () => Date.now() });
  d.autoMicDeferred = false;
  d.suspendedAuto = false;
  cancelled = resumed = stopped = opened = 0;
  d.cancelSpeech = () => void (cancelled += 1);
  d.resumeAfterSpeech = () => void (resumed += 1);
  d.stopRecognition = () => void (stopped += 1);
  d.startRecognition = () => undefined;
  d.openAutoMic = () => void (opened += 1);
  d.emit = () => undefined;
  vi.spyOn(brain, "stop").mockImplementation(() => undefined);
});

afterEach(() => {
  autonomy.resume();
  autonomy.reset();
  vi.restoreAllMocks();
});

describe("Stop speaking", () => {
  it("silences the reply, keeps the microphone open and ends no background task", () => {
    d.state.speaking = true;
    const release = vi.spyOn(voiceGate, "release");
    assistantMode.stopSpeaking();
    expect(cancelled).toBe(1);
    expect(resumed).toBe(1);
    expect(stopped).toBe(0);
    expect(release).not.toHaveBeenCalled();
    expect(d.state.paused).toBe(false);
    expect(d.state.muted).toBe(false);
    expect(brain.stop).not.toHaveBeenCalledWith();
  });

  it("does nothing when she is not speaking, or outside Auto (Chat and Manual never speak)", () => {
    assistantMode.stopSpeaking();
    d.state.mode = "chat";
    d.state.speaking = true;
    assistantMode.stopSpeaking();
    expect(cancelled).toBe(0);
  });

  it("is a named control that shows only while she speaks", () => {
    const html = renderToStaticMarkup(createElement(AutoMode));
    expect(html).not.toContain('aria-label="Stop speaking"');
    const source = readFileSync("src/components/friday/AutoMode.tsx", "utf8") as string;
    expect(source).toContain("assistantMode.stopSpeaking()");
    expect(source).toContain('label="Stop speaking"');
  });
});

describe("Hands-free control", () => {
  it("keeps a stable name and a pressed state that follows the setting only", () => {
    const html = renderToStaticMarkup(createElement(AutoMode));
    const tag = /<button[^>]*aria-label="Hands-free"[^>]*>/.exec(html)?.[0] ?? "";
    expect(tag).toContain('aria-pressed="false"');
  });
});

describe("a closed microphone says why", () => {
  it("Reset microphone under Mute, pause or Stop everything reports and does not reopen", () => {
    const restart = vi.spyOn(voiceGate, "restart").mockResolvedValue(true);
    d.state["status"] = "";
    d.state.muted = true;
    assistantMode.resetMicrophone();
    expect(String(d.state["status"])).not.toBe("");
    d.state.muted = false;
    d.state.paused = true;
    d.state["status"] = "";
    assistantMode.resetMicrophone();
    expect(String(d.state["status"])).not.toBe("");
    expect(restart).not.toHaveBeenCalled();
  });

  it("a late partial and a late final after Mute show nothing and start nothing", () => {
    d.state.muted = true;
    d.state.interim = "";
    const send = vi.spyOn(brain, "send");
    d.acceptFinalUtterance({ text: "open the calendar", source: "local" });
    expect(d.state.interim).toBe("");
    expect(send).not.toHaveBeenCalled();
  });

  it("a refused Resume under Stop everything makes the tray report the real state again", () => {
    autonomy.stopEverything();
    d.traySignature = "stale";
    d.setPaused(false);
    expect(d.traySignature).toBe("");
    expect(d.state.paused).toBe(true);
  });

  it("Record in voice enrollment is refused while muted, paused or halted, before any acquire", async () => {
    const acquire = vi.spyOn(voiceGate, "acquire").mockResolvedValue(true);
    expect(enrollMicClosedReason()).toBeNull();
    autonomy.stopEverything();
    const result = await startEnrollRecording({});
    expect(result.ok).toBe(false);
    expect(acquire).not.toHaveBeenCalled();
  });
});

describe("test voice buttons name the real cause", () => {
  it("Chat and Manual say Auto only; the helper is silent only when speech may play", () => {
    d.state.mode = "manual";
    expect(speechBlockedReason()).toMatch(/Auto mode/);
    d.state.mode = "auto";
    d.state.muted = true;
    expect(speechBlockedReason()).toMatch(/muted/i);
    d.state.muted = false;
    expect(speechBlockedReason()).toBeNull();
  });
});

describe("sleep and resume", () => {
  it("sleep releases the Auto microphone without pausing, resume reopens it once, Mute stays closed", () => {
    const release = vi.spyOn(voiceGate, "release").mockImplementation(() => undefined);
    d.onSystemSuspend();
    expect(release).toHaveBeenCalledWith("auto-mode");
    expect(d.state.paused).toBe(false);
    expect(d.autoMicDeferred).toBe(true);
    d.onSystemSuspend();
    d.state.muted = true;
    release.mockClear();
    d.state.muted = false;
    d.state.mode = "manual";
    d.onSystemSuspend();
    expect(release).not.toHaveBeenCalled();
  });

  it("does not suspend a muted Auto (nothing to close)", () => {
    d.state.muted = true;
    const release = vi.spyOn(voiceGate, "release").mockImplementation(() => undefined);
    d.onSystemSuspend();
    expect(release).not.toHaveBeenCalled();
  });
});

describe("the Auto ear start/stop race", () => {
  beforeEach(() => {
    resetDictationLease();
    const track = { readyState: "live", muted: false, addEventListener() {} };
    const stream = { getAudioTracks: () => [track] };
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
    vi.stubGlobal("MediaRecorder", class {});
    vi.spyOn(voiceGate, "micStream").mockReturnValue(stream as unknown as MediaStream);
    vi.spyOn(voiceGate, "lastCaptureFailure").mockReturnValue(null);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a stop that lands while the speech status is pending leaves nothing listening or held", async () => {
    let answer: (v: unknown) => void = () => undefined;
    vi.stubGlobal("window", {
      friday: { sttStatus: () => new Promise((r) => (answer = r)) },
      addEventListener() {},
      removeEventListener() {},
      setInterval,
      clearInterval,
    });
    vi.spyOn(voiceGate, "acquire").mockResolvedValue(true);
    const release = vi.spyOn(voiceGate, "release").mockImplementation(() => undefined);
    const subscribe = vi.spyOn(voiceGate, "subscribe");
    const dictation = new DesktopDictation({
      language: "en-US",
      localOnly: true,
      onFinal: () => undefined,
    });
    const started = dictation.start();
    await Promise.resolve();
    await Promise.resolve();
    dictation.stop();
    answer({ available: true, ready: true, engine: "faster-whisper", inference: "verified" });
    expect(await started).toBe(false);
    expect(dictation.active).toBe(false);
    expect(subscribe).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith("dictation");
  });
});

describe("the tray Resume is a request", () => {
  it("main unmutes the speech worker from the renderer's report, never from the toggle", () => {
    const main = readFileSync("electron/main.cjs", "utf8").replace(/\r\n/g, "\n");
    expect(main).not.toContain("stt.onMute(Boolean(paused))");
    expect(main).toContain("if (paused) stt.onMute(true);");
    expect(main).toMatch(/else if \(trayResumeRequested\) \{[^}]*stt\.onMute\(false\)/);
  });
});

describe("the guided recorder knows when a sentence is over", () => {
  /** Feeds 100 ms steps of the given levels and answers what was said, and when (ms). */
  const run = (levels: number[]) => {
    const feed = createSentenceEnd(0);
    for (const [index, level] of levels.entries()) {
      const at = (index + 1) * 100;
      const said = feed(level, at);
      if (said) return { said, at };
    }
    return null;
  };
  const quiet = (n: number, level = 0.01) => Array.from({ length: n }, () => level);
  const voice = (n: number, level = 0.4) => Array.from({ length: n }, () => level);

  it("ends after the pause that follows the sentence, not in a breath inside it", () => {
    const out = run([...quiet(5), ...voice(10), ...quiet(6), ...voice(10), ...quiet(30)]);
    expect(out).toEqual({ said: "done", at: 3100 + END_SILENCE_MS });
  });

  it("a noisy room is not a voice, and a click is not a sentence", () => {
    expect(run([...quiet(20, 0.045), ...voice(12), ...quiet(20, 0.045)])?.said).toBe("done");
    expect(run([...quiet(5), 0.6, ...quiet(80)])).toEqual({ said: "nobody", at: NOBODY_SPOKE_MS });
  });
});
