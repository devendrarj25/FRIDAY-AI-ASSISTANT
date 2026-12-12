import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The microphone gate heals its own audio context. A context the OS suspends or interrupts resumes, a closed one is
 * rebuilt from the holders with exactly one live stream, and the close a teardown does on purpose starts nothing.
 * Leaving Auto closes the microphone. Fake devices and a fake context only: a real device, driver or sleep is
 * unverified here.
 */
const g = globalThis as unknown as Record<string, unknown>;
g["window"] ??= globalThis;
g["requestAnimationFrame"] = () => 1;
g["cancelAnimationFrame"] = () => undefined;

type Tr = {
  stopped: boolean;
  readyState: string;
  stop(): void;
  addEventListener(n: string, f: () => void): void;
  getSettings(): object;
  label: string;
};
const tracks: Tr[] = [];
const gum = vi.fn(async () => {
  const t: Tr = {
    stopped: false,
    readyState: "live",
    label: "mic",
    stop() {
      this.stopped = true;
      this.readyState = "ended";
    },
    addEventListener() {},
    getSettings: () => ({ sampleRate: 48000 }),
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

const contexts: Ctx[] = [];
class Ctx {
  state = "running";
  sampleRate = 48000;
  baseLatency = 0;
  resumed = 0;
  private listeners: Array<() => void> = [];
  constructor() {
    contexts.push(this);
  }
  addEventListener(name: string, fn: () => void) {
    if (name === "statechange") this.listeners.push(fn);
  }
  /** What the browser does: set the state, then tell the listeners. */
  change(state: string) {
    this.state = state;
    this.listeners.forEach((fn) => fn());
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createAnalyser() {
    return {
      fftSize: 1024,
      smoothingTimeConstant: 0,
      connect() {},
      disconnect() {},
      getFloatTimeDomainData() {},
    };
  }
  resume() {
    this.resumed += 1;
    this.state = "running";
    return Promise.resolve();
  }
  close() {
    // The real context reports "closed" after a close, whoever asked for it.
    queueMicrotask(() => this.change("closed"));
    return Promise.resolve();
  }
}
g["AudioContext"] = Ctx;
(g["window"] as Record<string, unknown>)["AudioContext"] = Ctx;

import { VoiceGate, contextHealAction } from "../../src/lib/friday/voice-audio";

const live = () => tracks.filter((t) => !t.stopped).length;
const flush = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 1));
};
const reset = () => {
  tracks.length = 0;
  contexts.length = 0;
  gum.mockClear();
};

afterEach(() => {
  vi.useRealTimers();
  reset();
});

describe("contextHealAction", () => {
  it("resumes a suspended or interrupted context, rebuilds a closed one, leaves a running one", () => {
    expect(contextHealAction("suspended")).toBe("resume");
    expect(contextHealAction("interrupted")).toBe("resume");
    expect(contextHealAction("closed")).toBe("reopen");
    expect(contextHealAction("running")).toBe("none");
    expect(contextHealAction("")).toBe("none");
  });
});

describe("the gate's audio context heals itself", () => {
  it("a context that is suspended after the open resumes on its own statechange", async () => {
    reset();
    const gate = new VoiceGate();
    expect(await gate.acquire("auto-mode", null)).toBe(true);
    const ctx = contexts[0]!;
    const before = ctx.resumed;
    ctx.change("suspended");
    await flush();
    expect(ctx.resumed).toBeGreaterThan(before);
    expect(ctx.state).toBe("running");
    expect(gum).toHaveBeenCalledTimes(1);
    expect(live()).toBe(1);
    gate.release("auto-mode");
  });

  it("an interrupted context resumes the same way", async () => {
    reset();
    const gate = new VoiceGate();
    await gate.acquire("auto-mode", null);
    const ctx = contexts[0]!;
    const before = ctx.resumed;
    ctx.change("interrupted");
    await flush();
    expect(ctx.resumed).toBeGreaterThan(before);
    gate.release("auto-mode");
  });

  it("a context closed under a holder is recreated: one new context, one live stream, no second session", async () => {
    reset();
    const gate = new VoiceGate();
    await gate.acquire("auto-mode", null);
    const first = contexts[0]!;
    first.change("closed");
    await flush();
    expect(contexts.length).toBe(2);
    expect(contexts[1]!.state).toBe("running");
    expect(gum).toHaveBeenCalledTimes(2);
    expect(live()).toBe(1);
    expect(gate.liveTracks()).toBe(1);
    // The first context's own close report, which its teardown caused, must not open a third.
    await flush();
    expect(contexts.length).toBe(2);
    gate.release("auto-mode");
    expect(live()).toBe(0);
  });

  it("the old context's late closed report never tears down the new one", async () => {
    reset();
    const gate = new VoiceGate();
    await gate.acquire("auto-mode", null);
    const first = contexts[0]!;
    first.change("closed");
    await flush();
    contexts[0]!.change("closed");
    await flush();
    expect(contexts.length).toBe(2);
    expect(live()).toBe(1);
    gate.release("auto-mode");
  });

  it("with no holder left a closed context is not rebuilt", async () => {
    reset();
    const gate = new VoiceGate();
    await gate.acquire("auto-mode", null);
    const ctx = contexts[0]!;
    gate.release("auto-mode");
    await flush();
    ctx.change("closed");
    await flush();
    expect(contexts.length).toBe(1);
    expect(gum).toHaveBeenCalledTimes(1);
    expect(live()).toBe(0);
  });
});

describe("leaving Auto closes the microphone", () => {
  it("release of the last holder stops every track; another holder keeps it open", async () => {
    reset();
    const gate = new VoiceGate();
    await gate.acquire("auto-mode", null);
    await gate.acquire("dictation", null);
    expect(live()).toBe(1);
    gate.release("dictation");
    expect(live()).toBe(1);
    gate.release("auto-mode");
    expect(live()).toBe(0);
    expect(gate.liveTracks()).toBe(0);
  });

  it("a forced stop closes the microphone even with holders", async () => {
    reset();
    const gate = new VoiceGate();
    await gate.acquire("auto-mode", null);
    gate.stop(true);
    expect(live()).toBe(0);
  });
});

describe("no always-on timer for the healing", () => {
  it("the gate heals on the context's own event: no interval, and the frame loop is the only repeating call", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/lib/friday/voice-audio.ts", "utf8");
    expect(source).not.toMatch(/setInterval\(/);
    expect(source).toContain('addEventListener?.("statechange"');
  });
});
