/**
 * The live listening plan: the probe, the readers' answers, the stored record and the measured-latency loop, with fake
 * dependencies (no device, no clock, no store on disk). Until the PC is read, every answer is what the stored keys
 * said before the plan existed.
 */
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import {
  AudioPlanStore,
  ownerAudioOf,
  type AudioPlanDeps,
  type VoiceView,
} from "../../src/lib/friday/voice-engine/audio-plan-live";
import type { AudioFacts } from "../../src/lib/friday/voice-engine/audio-plan";
import { sanitizeAudioPins } from "../../src/lib/friday/voice-engine/audio-pins";
import { sanitizeVoiceEars } from "../../src/lib/friday/preferences";
import { TUNER_LIMITS } from "../../src/lib/friday/voice-engine/latency-tuner";

type Harness = {
  store: AudioPlanStore;
  voice: () => VoiceView;
  set: (patch: Partial<VoiceView>) => void;
  setVoice: ReturnType<typeof vi.fn>;
  clock: { now: number };
  live: { referenceTrusted: boolean; fellBack: boolean };
  read: ReturnType<typeof vi.fn>;
};

function harness(
  facts: Partial<AudioFacts> = {},
  problems: string[] = [],
  start: Partial<VoiceView> = {},
): Harness {
  let voice = {
    ...DEFAULT_PREFERENCES.voice,
    ...start,
  } as unknown as VoiceView;
  const clock = { now: 1_000 };
  const live = { referenceTrusted: false, fellBack: false };
  const setVoice = vi.fn((patch: Partial<VoiceView>) => {
    // the real store replaces the object on every write and re-sanitizes the shapes
    voice = {
      ...voice,
      ...patch,
      ears: sanitizeVoiceEars({ ...voice.ears, ...(patch.ears ?? {}) }),
      audioPins: sanitizeAudioPins({ ...voice.audioPins, ...(patch.audioPins ?? {}) }),
    } as VoiceView;
  });
  const read = vi.fn(async () => ({
    facts: {
      desktop: true,
      pcmPlayback: true,
      hardware: { cpuClass: "mid" as const, threads: 8, ramGb: 16, gpu: false },
      inputLabel: "Microphone Array",
      outputLabel: "Speakers (Realtek)",
      plannedSize: "small",
      usableSizes: ["tiny", "base", "small"],
      installed: { "denoise-gtcrn": "1" },
      ...facts,
    },
    problems,
  }));
  const deps: AudioPlanDeps = {
    voice: () => voice,
    setVoice: setVoice as unknown as AudioPlanDeps["setVoice"],
    read: read as unknown as AudioPlanDeps["read"],
    now: () => clock.now,
    live: () => live,
  };
  const store = new AudioPlanStore(deps);
  return {
    store,
    voice: () => voice,
    set: (patch) => {
      voice = { ...voice, ...patch } as VoiceView;
    },
    setVoice,
    clock,
    live,
    read,
  };
}

describe("before the PC is read", () => {
  it("answers exactly what the stored keys said", () => {
    const h = harness();
    expect(h.store.frontEnd()).toMatchObject({
      browserEcho: true,
      browserNoise: true,
      echoReference: false,
      pcAudioRef: false,
      denoise: "off",
      earSize: null,
    });
    expect(h.store.guardBoost()).toBe(1);
    expect(h.store.effectiveEars(h.voice().ears)).toEqual(h.voice().ears);
    expect(h.store.state().probe).toBe("idle");
  });
  it("honours a stored pick, as before", () => {
    const h = harness({}, [], { echoReference: true, noiseSuppression: false });
    expect(h.store.frontEnd()).toMatchObject({ echoReference: true, browserNoise: false });
  });
});

describe("the probe", () => {
  it("reads the PC once, joins a read in flight and plans from it", async () => {
    const h = harness();
    const a = h.store.probe();
    const b = h.store.probe();
    await Promise.all([a, b]);
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.store.state().probe).toBe("ready");
    expect(h.store.plan().pc.class).toBe("standard");
    expect(h.store.plan().route.kind).toBe("speakers");
    expect(h.store.frontEnd().echoReference).toBe(true);
  });
  it("tells every subscriber, and a failing subscriber does not stop the others", async () => {
    const h = harness();
    const seen: number[] = [];
    h.store.subscribe(() => {
      throw new Error("a listener broke");
    });
    h.store.subscribe(() => seen.push(h.store.getVersion()));
    await h.store.probe();
    expect(seen.length).toBeGreaterThanOrEqual(2);
  });
  it("is partial, with the problems named, when part of the read failed, and still plans", async () => {
    const h = harness({}, ["devices: the browser could not list the audio devices"]);
    await h.store.probe();
    expect(h.store.state()).toMatchObject({ probe: "partial" });
    expect(h.store.state().problems[0]).toContain("devices");
    expect(h.store.plan().echo.value).toBeDefined();
  });
  it("survives a read that throws", async () => {
    const h = harness();
    h.read.mockRejectedValueOnce(new Error("bridge gone"));
    await h.store.probe();
    expect(h.store.state().probe).toBe("partial");
    expect(h.store.state().problems).toEqual(["bridge gone"]);
    expect(h.store.currentFacts().probed).toBe(true);
  });
  it("records the plan line once, with the clock it was given, and not again while nothing changed", async () => {
    const h = harness();
    await h.store.probe();
    expect(h.setVoice).toHaveBeenCalledTimes(1);
    const stored = h.voice().audioTuning.plan;
    expect(stored?.at).toBe(1_000);
    expect(stored?.line).toContain("echo own (auto)");
    await h.store.probe();
    expect(h.setVoice).toHaveBeenCalledTimes(1);
  });
  it("plans a headset from the device names the live track gives", async () => {
    const h = harness();
    await h.store.probe();
    h.store.noteLiveTrack({
      label: "Headset Hands-Free (Bluetooth)",
      sampleRate: 16000,
      echoCancellation: null,
    });
    expect(h.store.plan().route.kind).toBe("bluetooth-call");
  });
});

describe("the readers", () => {
  it("raises the gate when the browser reports no echo cancellation and nothing is subtracting", async () => {
    const h = harness();
    await h.store.probe();
    h.store.noteLiveTrack({
      label: "Microphone Array",
      sampleRate: 48000,
      echoCancellation: false,
    });
    expect(h.store.guardBoost()).toBeGreaterThan(1);
    h.live.referenceTrusted = true;
    expect(h.store.guardBoost()).toBe(1);
    h.live.referenceTrusted = false;
    h.live.fellBack = true;
    expect(h.store.guardBoost()).toBeGreaterThan(1);
  });
  it("sends the stream the plan's clean-up, reference and wait", async () => {
    const h = harness({ installed: { "denoise-gtcrn": "1" } });
    await h.store.probe();
    h.store.noteSessionEnd(0.08); // a loud room
    expect(h.voice().audioTuning.noisyRoom).toBe(true);
    const ears = h.store.effectiveEars(h.voice().ears);
    expect(ears.denoise).toBe("gtcrn");
    expect(ears.pcAudioRef).toBe(false);
    expect(ears.hpf).toBe(h.voice().ears.hpf);
  });
  it("lets the owner pin the echo and the noise over the plan", async () => {
    const h = harness({}, [], {
      audioPins: { v: 1, echo: "off", noise: "browser", tuning: "auto" },
    });
    await h.store.probe();
    expect(h.store.frontEnd()).toMatchObject({
      browserEcho: false,
      echoReference: false,
      denoise: "off",
    });
    expect(h.store.plan().echo.source).toBe("owner");
  });
  it("never throws to its callers when the preferences are not readable", () => {
    const store = new AudioPlanStore({
      voice: () => {
        throw new Error("no store");
      },
      setVoice: () => undefined,
      read: async () => ({ facts: {}, problems: [] }),
      now: () => 0,
      live: () => ({ referenceTrusted: false, fellBack: false }),
    });
    expect(store.guardBoost()).toBe(1);
    expect(store.effectiveEars(DEFAULT_PREFERENCES.voice.ears)).toEqual(
      DEFAULT_PREFERENCES.voice.ears,
    );
  });
  it("reads the owner's picks from the stored keys", () => {
    const owner = ownerAudioOf(harness({}, [], { echoReference: true, sttSize: "base" }).voice());
    expect(owner).toMatchObject({ echo: "own", sttSize: "base", tuningPin: "auto" });
  });
});

describe("the measured-latency loop", () => {
  async function started(): Promise<Harness> {
    const h = harness();
    await h.store.probe();
    h.setVoice.mockClear();
    return h;
  }
  const slow = { decodeMs: 2600, audioMs: 3000 };

  it("steps the ear size down to the next installed size, once, and records it with the figures", async () => {
    const h = await started();
    for (let i = 0; i < TUNER_LIMITS.minDecodes + TUNER_LIMITS.slowRunsToStep - 1; i += 1) {
      h.store.noteDecode(slow);
    }
    const record = h.voice().audioTuning;
    expect(record.sizeStep).toBe(-1);
    expect(record.notes.at(-1)?.what).toBe("ear-size");
    expect(record.notes.at(-1)?.at).toBe(1_000);
    expect(record.measured?.decodeMsP50).toBe(2600);
    expect(h.store.earSize()).toBe("base");
    expect(h.store.frontEnd().earSize).toBe("base");
  });
  it("does not move a size the owner picked, or when tuning is frozen, or with nothing smaller installed", async () => {
    const pinned = harness({}, [], { sttSize: "small" });
    await pinned.store.probe();
    for (let i = 0; i < 40; i += 1) pinned.store.noteDecode(slow);
    expect(pinned.voice().audioTuning.sizeStep).toBe(0);

    const frozen = harness({}, [], {
      audioPins: { v: 1, echo: "auto", noise: "auto", tuning: "frozen" },
    });
    await frozen.store.probe();
    for (let i = 0; i < 40; i += 1) frozen.store.noteDecode(slow);
    expect(frozen.voice().audioTuning.sizeStep).toBe(0);

    const lone = harness({ usableSizes: ["small"] });
    await lone.store.probe();
    for (let i = 0; i < 40; i += 1) lone.store.noteDecode(slow);
    expect(lone.voice().audioTuning.sizeStep).toBe(0);
  });
  it("waits longer after turns closed too early, and the stream is opened with the longer wait", async () => {
    const h = await started();
    for (let i = 0; i < TUNER_LIMITS.minTurns; i += 1) {
      h.store.noteTurn({ endWaitMs: 500, falseCut: i % 2 === 0 });
    }
    expect(h.voice().audioTuning.waitStep).toBe(1);
    expect(h.store.effectiveEars(h.voice().ears).eagerness).toBe("patient");
  });
  it("keeps a first-partial figure and the room at the end of a session, one write, only on a change", async () => {
    const h = await started();
    h.store.noteFirstPartial(310);
    h.store.noteDecode({ decodeMs: 500, audioMs: 2000 });
    h.store.noteSessionEnd(0.02);
    expect(h.setVoice).toHaveBeenCalledTimes(1);
    expect(h.voice().audioTuning.roomFloor).toBe(0.02);
    expect(h.voice().audioTuning.measured?.firstPartialMsP50).toBe(310);
    h.setVoice.mockClear();
    h.store.noteSessionEnd(null);
    expect(h.setVoice).not.toHaveBeenCalled();
  });
  it("a quiet-room reading does not flip a loud room back until it falls below the low mark", async () => {
    const h = await started();
    h.store.noteSessionEnd(0.1);
    expect(h.voice().audioTuning.noisyRoom).toBe(true);
    h.store.noteSessionEnd(0.02); // smoothed 0.1*0.7+0.02*0.3 = 0.076
    expect(h.voice().audioTuning.noisyRoom).toBe(true);
    for (let i = 0; i < 12; i += 1) h.store.noteSessionEnd(0.002);
    expect(h.voice().audioTuning.noisyRoom).toBe(false);
  });
  it("leaves a clean-up engine out of Auto when it was measured too slow, until the PC is read again", async () => {
    const h = harness({
      installed: { "denoise-gtcrn": "1", "denoise-dpdfnet": "1" },
      hardware: { cpuClass: "high", threads: 16, ramGb: 32, gpu: true },
    });
    await h.store.probe();
    h.store.noteSessionEnd(0.1);
    expect(h.store.frontEnd().denoise).toBe("dpdfnet2");
    h.store.noteCleanup({ wanted: "dpdfnet2", engine: "dpdfnet2", active: true, rtf: 0.95 });
    expect(h.store.frontEnd().denoise).toBe("gtcrn");
    await h.store.probe();
    expect(h.store.frontEnd().denoise).toBe("dpdfnet2");
  });
  it("clears what was measured and decided, and keeps the recorded plan", async () => {
    const h = await started();
    for (let i = 0; i < TUNER_LIMITS.minDecodes + TUNER_LIMITS.slowRunsToStep; i += 1)
      h.store.noteDecode(slow);
    expect(h.voice().audioTuning.sizeStep).toBe(-1);
    h.store.resetTuning();
    expect(h.voice().audioTuning.sizeStep).toBe(0);
    expect(h.voice().audioTuning.notes).toEqual([]);
    expect(h.voice().audioTuning.plan?.line).toContain("echo");
    expect(h.store.measured().decodes).toBe(0);
  });
});
