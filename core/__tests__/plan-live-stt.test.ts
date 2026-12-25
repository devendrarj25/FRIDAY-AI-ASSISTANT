/**
 * The live ladder keeps faster-whisper as the engine while it is getting ready (F12). The owner's run of 2026-12-21
 * showed `engine: windows-speech` while the faster-whisper model loaded, so Auto read the ear as broken; a lower rung
 * that could listen is now reported as `fallback`, and Windows speech becomes the engine only when faster-whisper is
 * really missing or failed.
 */
import { describe, expect, it } from "vitest";
import { liveSttFromStatus, planLiveStt } from "../../src/lib/friday/speech-stt";

const base = {
  whisperReady: false,
  weightsReady: false,
  english: false,
  moonshineReady: false,
  windowsSpeech: true,
};

describe("planLiveStt while faster-whisper gets ready", () => {
  it("stays faster-whisper with status loading and names Windows speech as the fallback", () => {
    const plan = planLiveStt({ ...base, loading: true, loadingReason: "is loading (12 s)" });
    expect(plan.engine).toBe("faster-whisper");
    expect(plan.status).toBe("loading");
    expect(plan.reason).toBe("is loading (12 s)");
    expect(plan.local).toBe(true);
    expect(plan.fallback).toBe("windows-speech");
  });

  it("names Moonshine as the fallback for an English owner with its weights on disk", () => {
    const plan = planLiveStt({ ...base, english: true, moonshineReady: true, loading: true });
    expect(plan.engine).toBe("faster-whisper");
    expect(plan.fallback).toBe("moonshine");
  });

  it("a ready ear and a download still win; a blocked ear is not hidden as loading", () => {
    expect(
      planLiveStt({ ...base, whisperReady: true, weightsReady: true, loading: true }).status,
    ).toBe("ready");
    expect(planLiveStt({ ...base, downloading: true, loading: true }).status).toBe("downloading");
    expect(planLiveStt({ ...base, loading: true, blocked: true }).engine).toBe("windows-speech");
  });

  it("without a load in flight the ladder is as before: Windows speech is the engine", () => {
    const plan = planLiveStt(base);
    expect(plan.engine).toBe("windows-speech");
    expect(plan.status).toBe("ready");
    expect(plan.fallback).toBeUndefined();
  });
});

describe("liveSttFromStatus reads main's facts", () => {
  it("a loading stage keeps faster-whisper, with the fallback beside it", () => {
    const live = liveSttFromStatus(
      {
        engine: "faster-whisper",
        available: true,
        ready: false,
        dependency: "ok",
        stage: "loading",
        windowsSpeech: true,
        reason: "The speech model is loading (40 s)",
      },
      "auto",
    );
    expect(live.engine).toBe("faster-whisper");
    expect(live.status).toBe("loading");
    expect(live.fallback).toBe("windows-speech");
  });

  it("an unknown package check is getting ready, not missing", () => {
    const live = liveSttFromStatus(
      { engine: "faster-whisper", ready: false, dependency: "unknown", windowsSpeech: true },
      "hi-IN",
    );
    expect(live.engine).toBe("faster-whisper");
    expect(live.status).toBe("loading");
  });

  it("a missing package or a crash falls to Windows speech as the engine", () => {
    const missing = liveSttFromStatus(
      { engine: "faster-whisper", ready: false, dependency: "missing", windowsSpeech: true },
      "hi-IN",
    );
    expect(missing.engine).toBe("windows-speech");
    const crashed = liveSttFromStatus(
      {
        engine: "faster-whisper",
        ready: false,
        worker: "crashed",
        stage: "loading",
        windowsSpeech: true,
      },
      "hi-IN",
    );
    expect(crashed.engine).toBe("windows-speech");
  });

  it("a blocked download is reported as blocked words, never as a load", () => {
    const live = liveSttFromStatus(
      {
        engine: "faster-whisper",
        ready: false,
        stage: "loading",
        reason: "blocked: not allowlisted",
      },
      "hi-IN",
    );
    expect(live.status).toBe("blocked");
  });
});
