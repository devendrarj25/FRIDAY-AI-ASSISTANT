/**
 * The first sound of a reply, measured where it really happens, and the turn it belongs to.
 *
 * - The raw-sample player says when its first sample reaches the speaker (queue wait plus output latency).
 * - A reply marks its own traced turn "spoken" by id at its first sound, so a room line or her own leaked voice heard
 *   while she talks cannot take the mark (the owner's PC: 19 ambient lines, every latency row empty).
 * - The local voice is kept warm while Auto mode listens: a worker that idled out is asked to load again at the next
 *   voice onset, and its warm-up is never given up on after successes.
 * Fakes only: no clock, network, model or speaker is read.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  PcmClipPlayer,
  type PcmContext,
  type PcmTimers,
} from "../../src/lib/friday/voice-engine/pcm-clip-player";
import {
  beginVoiceTurn,
  currentVoiceTurnId,
  markTurnStage,
  onTurnRouted,
  resetVoiceTurns,
  turnTraceLine,
  voiceTurn,
} from "../../src/lib/friday/voice-turn-trace";
import { voiceLatency } from "../../src/lib/friday/voice-engine/latency-monitor";

const root = resolve(import.meta.dirname, "../..");
const source = (rel: string) => readFileSync(resolve(root, rel), "utf8").replace(/\r\n/g, "\n");

class FakeSource {
  onended: (() => void) | null = null;
  connect() {}
  start() {}
  stop() {}
}
class FakeContext {
  currentTime = 0;
  sampleRate = 48_000;
  state = "running";
  destination = {};
  outputLatency = 0.12;
  createBuffer() {
    return { copyToChannel: () => {} };
  }
  createBufferSource() {
    return new FakeSource();
  }
  resume() {
    return Promise.resolve();
  }
}
const timers: PcmTimers = {
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  setInterval: () => 0,
  clearInterval: () => undefined,
};

describe("the raw-sample player knows when the first sample is heard", () => {
  it("a clip with nothing queued sounds after the output latency; a queued one after the clip before it", () => {
    const player = new PcmClipPlayer(new FakeContext() as unknown as PcmContext, { timers });
    const first = player.start(new Int16Array(48_000).fill(4000), 48_000, 1);
    // decoded at start, first sample 120 ms later: the context's reported output latency
    expect(first.firstSampleInMs).toBe(120);
    const second = player.start(new Int16Array(24_000).fill(4000), 48_000, 1);
    expect(second.firstSampleInMs).toBeGreaterThanOrEqual(1000 + 120 - 60);
    expect(second.firstSampleInMs).toBeLessThanOrEqual(1000 + 120);
  });

  it("speakText stamps decode and first sample from the playback itself, not when the clip is in hand", () => {
    const lib = source("src/lib/friday/voice-library.ts");
    // raw samples: decoded when the player takes them, first sample after the scheduler's wait plus output latency
    expect(lib).toMatch(
      /options\.onDecoded\?\.\(\);[\s\S]{0,200}setTimeout\(\(\) => onFirstSample\(\), playing\.firstSampleInMs\)/,
    );
    // a file clip: "loadeddata" is decoded, "playing" (or play() resolving) is the first sample
    expect(lib).toContain('audio.addEventListener("playing", onPlaying);');
    expect(lib).toContain('audio.addEventListener("loadeddata", onDecoded);');
    expect(lib).toMatch(/\.then\(onPlaying\)\.catch\(failed\)/);
    // the system voice: its own onstart
    expect(lib).toMatch(
      /onStart: \(\) => \{\s*playback\.onStart\(\);\s*clipEvents\.onFirstSample\(\);/,
    );
    // the first clip's arrival still opens the echo window and the barge detector early (the safe side)
    expect(lib).toMatch(/hooks\.onFirstAudio\?\.\(\);\s*playback\.onStart\(\);/);
  });
});

describe("a reply marks its own turn spoken, by id, at its first sound", () => {
  beforeEach(() => {
    resetVoiceTurns();
    voiceLatency.reset();
  });
  afterEach(() => {
    resetVoiceTurns();
    voiceLatency.reset();
  });

  it("an ambient line heard while she answers no longer steals the spoken mark", () => {
    const routed: number[] = [];
    const stop = onTurnRouted((id) => routed.push(id));
    const asked = beginVoiceTurn(1000);
    markTurnStage("heard", true, "", "4 words", 1000);
    markTurnStage("routed", true, "", "auto", 1010);
    expect(routed).toEqual([asked]);
    // A room line (or her own voice leaking back) is transcribed while the reply is being made.
    const ambient = beginVoiceTurn(3000);
    markTurnStage("heard", true, "", "3 words", 3000);
    markTurnStage("routed", false, "not meant for FRIDAY (ambient)", "", 3003);
    expect(currentVoiceTurnId()).toBe(ambient);
    // The reply's first sound marks the asked turn.
    markTurnStage("spoken", true, "", "supertonic · first sound", 4600, asked);
    // Later clauses and the end of the reply keep the first sound's time.
    markTurnStage("spoken", true, "", "supertonic", 7000, asked);
    expect(voiceLatency.summary("heardToSpoken")).toMatchObject({ count: 1, last: 3600 });
    // The ambient turn stays unspoken; a new turn does not count the asked one twice.
    beginVoiceTurn(9000);
    expect(voiceLatency.summary("heardToSpoken")?.count).toBe(1);
    // Only a routed ✓ has a heard-to-routed gap: the ambient turn adds none.
    expect(voiceLatency.summary("heardToRouted")?.count).toBe(1);
    stop();
  });

  it("a spoken mark with no id still refuses an unrouted turn, and an id that left the ring is dropped", () => {
    beginVoiceTurn(0);
    markTurnStage("heard", true, "", "", 0);
    markTurnStage("spoken", true, "", "sapi", 10);
    expect(turnTraceLine(voiceTurn())).not.toContain("spoken ✓");
    const old = currentVoiceTurnId() as number;
    markTurnStage("routed", true, "", "", 5);
    for (let i = 1; i <= 4; i += 1) beginVoiceTurn(i * 100);
    markTurnStage("spoken", true, "", "sapi", 900, old);
    expect(voiceLatency.summary("heardToSpoken")).toBeNull();
  });

  it("assistant mode binds each queued line of the answer to the routed turn, and hold lines to none", () => {
    const mode = source("src/lib/friday/assistant-mode.ts");
    expect(mode).toMatch(
      /\} else if \(\(meta\.priority \?\? "direct"\) !== "chatter"\) \{\s*this\.turnStages\.mark\("firstSpeakableSentence"\);\s*if \(this\.replyTurnId !== null\) this\.bindItem\(queued\.id, this\.replyTurnId, false\);/,
    );
    expect(mode).toMatch(
      /const bound = this\.itemTurns\.get\(item\.id\);[\s\S]{0,200}turnId: bound\?\.turnId \?\? null,\s*chatter: item\.priority === "chatter",\s*aside: bound\?\.aside === true,/,
    );
    // A hold line stamps none of the answer's stages and never marks the answer spoken.
    expect(mode).toMatch(/const stamp = marksSpoken && bind\.aside !== true;/);
    expect(mode).toMatch(/if \(stamp\) clock\.mark\("ttsRequestStarted"\);/);
    expect(mode).toMatch(/if \(marksSpoken \|\| how === "none"\)\s*markTurnStage\(\s*"spoken"/);
  });

  it("a side question answered beside the running reply never moves the reply's turn binding or clock", () => {
    const mode = source("src/lib/friday/assistant-mode.ts");
    const watch = mode.slice(
      mode.indexOf("private readonly stopRoutedWatch = onTurnRouted("),
      mode.indexOf("private routingSideQuestion = false;"),
    );
    // The side turn is remembered on its own and its clip dropped; the reply keeps replyTurnId and turnStages.
    expect(watch).toMatch(
      /if \(this\.routingSideQuestion\) \{[\s\S]*?this\.sideTurnId = turnId;\s*this\.hearingStages\.take\(\);\s*return;\s*\}\s*this\.replyTurnId = turnId;\s*this\.promoteTurnStages\(false\);/,
    );
    // The quick answer and a clarifying question asked beside the reply are bound to the side turn as an aside.
    expect(mode).toMatch(/this\.speak\(answer\.text, this\.asideMeta\(\)\);/);
    expect(mode).toMatch(/this\.speak\(result\.message, side \? this\.asideMeta\(\) : \{\}\);/);
    expect(mode).toMatch(
      /if \(meta\.aside\) \{\s*this\.bindItem\(queued\.id, meta\.aside\.turnId, true\);/,
    );
    // An aside with no traced turn marks none: never the running reply's.
    expect(mode).toMatch(
      /const marksSpoken = bind\.chatter !== true && !\(bind\.aside === true && bind\.turnId == null\);/,
    );
  });

  it("an aside's first sound marks only the side turn; the reply's turn keeps its own first sound", () => {
    resetVoiceTurns();
    voiceLatency.reset();
    const reply = beginVoiceTurn(1_000);
    markTurnStage("heard", true, "", "", 1_000);
    markTurnStage("routed", true, "", "", 1_100);
    markTurnStage("spoken", true, "", "", 3_000, reply);
    const side = beginVoiceTurn(5_000);
    markTurnStage("heard", true, "", "", 5_000);
    markTurnStage("routed", true, "", "", 5_050);
    // The reply's next clause plays first: bound to the reply, it changes nothing (its first sound stands).
    markTurnStage("spoken", true, "", "", 5_400, reply);
    expect(voiceLatency.summary("heardToSpoken")).toMatchObject({ count: 1, last: 2000 });
    // Then the side answer's first sample, bound to the side turn.
    markTurnStage("spoken", true, "", "", 6_200, side);
    expect(voiceLatency.summary("heardToSpoken")).toMatchObject({ count: 2, last: 1200 });
  });
});

describe("the local voice stays warm while Auto mode listens", () => {
  type Win = Record<string, unknown>;
  const g = globalThis as unknown as { window?: Win | undefined };
  const saved = g.window;
  let asked: Array<Record<string, unknown>>;
  let lib: typeof import("../../src/lib/friday/voice-prewarm");

  beforeEach(async () => {
    asked = [];
    lib = await import("../../src/lib/friday/voice-prewarm");
    lib.resetKeepWarm();
    g.window = {
      friday: {
        speakNeuralPcm: async (req: Record<string, unknown>) => {
          asked.push(req);
          return { ok: true, warmed: false };
        },
      },
    };
  });
  afterEach(() => {
    lib.resetKeepWarm();
    g.window = saved;
  });

  it("asks the warm-up op at most twice a minute, and speaks nothing", async () => {
    expect(lib.keepWarmDue(0, Number.NEGATIVE_INFINITY)).toBe(true);
    expect(lib.keepWarmDue(29_999, 0)).toBe(false);
    expect(lib.keepWarmDue(30_000, 0)).toBe(true);
    expect(await lib.keepVoiceWarm(1_000)).toBe(true);
    expect(await lib.keepVoiceWarm(20_000)).toBe(false);
    expect(await lib.keepVoiceWarm(31_000)).toBe(true);
    expect(asked).toHaveLength(2);
    expect(asked.every((req) => req["warm"] === true && req["text"] === "")).toBe(true);
  });

  it("assistant mode asks at each voice onset and wake, only while it may speak with the local voice", () => {
    const mode = source("src/lib/friday/assistant-mode.ts");
    expect(mode).toMatch(/this\.hearingStages\.speechStart\(\);\s*this\.warmVoiceIfCold\(\);/);
    expect(mode).toMatch(/onEarlyWake: \(probe\) => \{[\s\S]{0,300}this\.warmVoiceIfCold\(\);/);
    const warm = /private warmVoiceIfCold\(\) \{[\s\S]*?\n {2}\}\n/.exec(mode)?.[0] ?? "";
    expect(warm).toContain('this.state.mode !== "auto"');
    expect(warm).toContain("this.state.paused");
    expect(warm).toContain("this.state.muted");
    expect(warm).toContain("this.stopped()");
    expect(warm).toContain("this.offlineVoiceReady");
    expect(warm).toContain("keepVoiceWarm()");
  });

  it("the speaker's warm-up counts only failures in a row: an idle unload is not a strike", async () => {
    const neural = createRequire(import.meta.url)("../../electron/neural-voice.cjs") as {
      speakPcm: (req: Record<string, unknown>, deps: Record<string, unknown>) => Promise<unknown>;
      resetWarmUp: () => void;
      markSpeakerCold: () => void;
    };
    neural.resetWarmUp();
    const sent: unknown[] = [];
    const deps = {
      resolvePy: async () => ["python", []],
      request: async (_py: unknown, payload: unknown) => {
        sent.push(payload);
        return { ok: true };
      },
    };
    // Five idle unloads in one run: each is warmed again (the old code gave up after the third).
    for (let i = 0; i < 5; i += 1) {
      expect(await neural.speakPcm({ warm: true }, deps)).toMatchObject({ ok: true, warmed: true });
      neural.markSpeakerCold();
    }
    expect(sent).toHaveLength(5);
    neural.resetWarmUp();
  });
});
