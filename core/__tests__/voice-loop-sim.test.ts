/**
 * The hearing loop end to end (see `helpers/voice-loop-sim.ts`): many turns, a cold and a dead streaming ear, a busy page,
 * short words, overlapping sentences and a worker that dies in the middle. The rule under test is one sentence: every
 * utterance is read exactly once, whole, and soon.
 */
import { afterEach, describe, expect, it } from "vitest";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import { startLoop, type LoopSim, type VoiceName } from "./helpers/voice-loop-sim";

let sim: LoopSim | null = null;
const start = async (...args: Parameters<typeof startLoop>) => (sim = await startLoop(...args));
afterEach(() => {
  sim?.stop();
  sim = null;
});

const texts = (s: LoopSim) => s.finals.map((f) => f.text);

describe("the hearing loop, end to end", () => {
  it("twelve turns in a row with the streaming ear: each is heard once, whole, in under a second", async () => {
    const s = await start({ streaming: true });
    const names: VoiceName[] = ["a", "b", "c", "d"];
    const said: string[] = [];
    for (let turn = 0; turn < 12; turn += 1) {
      const name = names[turn % 4]!;
      said.push(name);
      await s.say(name, 700 + (turn % 3) * 300);
      const ended = s.now();
      await s.quiet(1600);
      expect(s.finals).toHaveLength(turn + 1);
      expect(s.finals[turn]!.at - ended).toBeLessThan(1000);
    }
    expect(texts(s)).toEqual(said);
    expect(s.starts).toHaveLength(12);
    // The first turn met a cold ear and was read the ordinary way; from then on the live ear answers.
    expect(s.reads[0]!.by).toBe("decode");
    expect(s.reads.slice(1).every((r) => r.by === "stream")).toBe(true);
    expect(s.errors).toEqual([]);
  });

  it("over her voice the first word is in the clip, although he is noticed late there", async () => {
    const s = await start();
    voiceGate.setSpeakingGuard(true);
    // His first word is no louder than what comes back from the loudspeaker: only the rest passes the bar.
    await s.say("a", 700, 0.032);
    await s.say("a", 700, 0.2);
    voiceGate.setSpeakingGuard(false);
    await s.quiet(1600);
    expect(texts(s)).toEqual(["a"]);
    expect(s.reads.at(-1)!.voicedMs).toBeGreaterThanOrEqual(1300);
  });

  it("English words from the stream that nobody chose are looked at once more before they count", async () => {
    const s = await start({ streaming: true, dictation: { language: "auto" } });
    for (const name of ["a", "b"] as const) {
      await s.say(name, 900);
      await s.quiet(1600);
    }
    expect(texts(s)).toEqual(["a", "b"]);
    expect(s.reads.at(-1)!.by).toBe("decode");
    expect(s.errors).toEqual([]);
  });

  it("a streaming model that loads for a minute delays no turn and loses none", async () => {
    const s = await start({ streaming: true, worker: { warmMs: 60_000 } });
    for (const [i, name] of (["a", "b", "c"] as const).entries()) {
      await s.say(name, 900);
      const ended = s.now();
      await s.quiet(1500);
      expect(texts(s)[i]).toBe(name);
      expect(s.finals[i]!.at - ended).toBeLessThan(1100);
    }
    expect(s.reads.every((r) => r.by === "decode")).toBe(true);
    await s.quiet(60_000);
    await s.say("d", 900);
    await s.quiet(1500);
    expect(s.reads.at(-1)).toMatchObject({ by: "stream", text: "d" });
  });

  it("a streaming ear that stops answering costs at most a moment: the same audio goes to the ordinary reader", async () => {
    const s = await start({ streaming: true });
    await s.say("a", 800);
    await s.quiet(1500);
    s.worker.feed = "hang";
    await s.say("b", 1600);
    const ended = s.now();
    await s.quiet(2500);
    expect(texts(s)).toEqual(["a", "b"]);
    expect(s.finals[1]!.at - ended).toBeLessThan(1500);
    expect(s.reads.at(-1)).toMatchObject({ by: "decode", text: "b" });
    expect(s.reads.at(-1)!.voicedMs).toBeGreaterThanOrEqual(1500);
    expect(s.notes.join("\n")).toMatch(/streaming ear is not answering/);
    // ... and the next turn is free again.
    s.worker.feed = "ok";
    await s.say("c", 800);
    await s.quiet(1800);
    expect(texts(s)).toEqual(["a", "b", "c"]);
  });

  it("a final that never comes is waited for a limited time, then the audio is read the ordinary way", async () => {
    const s = await start({ streaming: true });
    await s.say("a", 800);
    await s.quiet(1500);
    s.worker.close = "hang";
    await s.say("b", 900);
    const ended = s.now();
    await s.quiet(4000);
    expect(texts(s)).toEqual(["a", "b"]);
    expect(s.finals[1]!.at - ended).toBeLessThan(3000);
  });

  it.each([
    ["with the page drawing", false],
    ["with a window that draws nothing", true],
  ])("a 180 ms word is heard through a 300 ms stall, %s", async (_name, noFrames) => {
    const s = await start({ noFrames });
    for (const name of ["a", "b", "c", "d"] as const) {
      await s.stall(async () => {
        await s.quiet(60);
        await s.say(name, 180);
        await s.quiet(60);
      });
      await s.quiet(1500);
    }
    expect(texts(s)).toEqual(["a", "b", "c", "d"]);
  });

  it("a second of stall in the middle of a sentence cuts nothing out of it", async () => {
    const s = await start({});
    await s.say("a", 400);
    await s.stall(async () => {
      await s.say("a", 600);
      await s.say("b", 400);
    });
    await s.say("b", 300);
    await s.quiet(1500);
    expect(texts(s)).toEqual(["a b"]);
    expect(s.reads[0]!.voicedMs).toBeGreaterThanOrEqual(1600);
  });

  it("speech that began and ended while the page was busy for two seconds is still heard whole", async () => {
    const s = await start({});
    await s.stall(async () => {
      await s.quiet(200);
      await s.say("c", 500);
      await s.quiet(1300);
    });
    await s.quiet(800);
    expect(texts(s)).toEqual(["c"]);
    expect(s.reads[0]!.voicedMs).toBeGreaterThanOrEqual(460);
  });

  it("a sentence spoken while the last one is still being read starts once and is not cut by its answer", async () => {
    const s = await start({ worker: { decodeMs: 900 } });
    await s.say("a", 700);
    await s.quiet(700); // the first sentence is being read now
    await s.say("b", 1500); // its transcript arrives in the middle of this one
    await s.quiet(2500);
    expect(texts(s)).toEqual(["a", "b"]);
    expect(s.starts).toHaveLength(2);
  });

  it("four quick sentences and a slow reader: all four, in order", async () => {
    const s = await start({ worker: { decodeMs: 1500 } });
    for (const name of ["a", "b", "c", "d"] as const) {
      await s.say(name, 500);
      await s.quiet(700);
    }
    await s.quiet(8000);
    expect(texts(s)).toEqual(["a", "b", "c", "d"]);
  });

  it("a reader that dies, throws or is taken is asked again with the same audio", async () => {
    const s = await start({
      worker: {
        failures: [
          new Error("the page lost the reply"),
          { ok: false, reason: "busy", error: "A transcription is already running." },
          { ok: false, reason: "crash-loop", error: "Listening paused", retryAfterMs: 3000 },
        ],
      },
    });
    await s.say("a", 800);
    await s.quiet(2500);
    expect(texts(s)).toEqual([]);
    await s.quiet(4000);
    expect(texts(s)).toEqual(["a"]);
    expect(s.notes.join("\n")).toMatch(/restarts/);
    await s.say("b", 800);
    await s.quiet(1500);
    expect(texts(s)).toEqual(["a", "b"]);
  });

  it("a worker that stays down says so and leaves listening ready for the next sentence", async () => {
    const down = {
      ok: false,
      reason: "crash-loop",
      error: "Listening paused",
      retryAfterMs: 30_000,
    };
    const s = await start({ worker: { failures: [down] } });
    await s.say("a", 800);
    await s.quiet(1500);
    expect(texts(s)).toEqual([]);
    expect(s.errors).toEqual(
      ["crash-loop: Listening paused"].map((l) => expect.stringContaining(l.slice(12))),
    );
    await s.say("b", 800);
    await s.quiet(1500);
    expect(texts(s)).toEqual(["b"]);
  });

  it("a microphone that stops delivering is reported at once and tried again every minute, never given up", async () => {
    const s = await start({});
    await s.dead(5000);
    expect(s.faults).toHaveLength(1);
    await s.dead(125_000);
    expect(s.faults.length).toBeGreaterThanOrEqual(2);
    expect(s.faults.length).toBeLessThanOrEqual(4);
    await s.quiet(3000);
    await s.say("a", 800);
    await s.quiet(1500);
    expect(texts(s)).toEqual(["a"]);
  });

  it("the room alone, for a minute, starts nothing", async () => {
    const s = await start({ streaming: true });
    await s.quiet(60_000);
    expect(s.starts).toEqual([]);
    expect(s.finals).toEqual([]);
  });
});
