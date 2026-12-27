import { describe, expect, it } from "vitest";

import { advanceVad, type VadMemory } from "../../src/lib/friday/voice-audio";

const FRAME_MS = 1000 / 60;

type Run = { worstDropMs: number; started: boolean; floorAfter: number; speechAtEnd: boolean };

/** Drive advanceVad the way the capture loop does: 60 frames a second, state carried from frame to frame. */
function drive(levels: number[], settleFrames = 90): Run {
  let floor = 0;
  let voiceFrames = 0;
  let memory: VadMemory | undefined;
  let dropMs = 0;
  let worst = 0;
  let started = false;
  let speech = false;
  const step = (level: number) => {
    const out = advanceVad({
      level,
      noiseFloor: floor,
      voiceFrames,
      speakingGuard: false,
      ducked: false,
      dtMs: FRAME_MS,
      ...(memory ? { memory } : {}),
    });
    floor = out.noiseFloor;
    voiceFrames = out.voiceFrames;
    memory = out.memory;
    speech = out.speech;
  };
  for (let i = 0; i < settleFrames; i += 1) step(0.002);
  for (const level of levels) {
    step(level);
    if (speech) {
      started = true;
      worst = Math.max(worst, dropMs);
      dropMs = 0;
    } else if (started) dropMs += FRAME_MS;
  }
  worst = Math.max(worst, dropMs);
  return { worstDropMs: worst, started, floorAfter: floor, speechAtEnd: speech };
}

const modulated = (rms: number, depth: number, seconds: number): number[] =>
  Array.from(
    { length: Math.round(seconds * 60) },
    (_, i) => rms * (1 + depth * Math.sin((2 * Math.PI * 4 * i) / 60)),
  );

describe("the noise floor does not climb into speech", () => {
  for (const rms of [0.02, 0.05, 0.1]) {
    for (const depth of [0, 0.3, 0.6]) {
      it(`8 s of speech at ${rms} RMS, depth ${depth}, never drops for over 200 ms`, () => {
        const run = drive(modulated(rms, depth, 8));
        expect(run.started).toBe(true);
        expect(run.worstDropMs).toBeLessThanOrEqual(200);
        expect(run.speechAtEnd).toBe(true);
      });
    }
  }

  it("the floor does not rise while speech is on, nor for about half a second after", () => {
    const loud = modulated(0.05, 0, 3);
    const run = drive(loud);
    expect(run.floorAfter).toBeLessThan(0.01);
    // Speech stops: for 400 ms the floor stays where it was even if the room is a little louder than it.
    const tail = [...loud, ...Array.from({ length: 24 }, () => 0.012)];
    expect(drive(tail).floorAfter).toBeLessThan(0.01);
  });

  it("a steady fan is still learned as the floor, slowly, once speech has gone on far too long", () => {
    const fan = Array.from({ length: 60 * 40 }, () => 0.03);
    const run = drive(fan);
    expect(run.speechAtEnd).toBe(false);
    expect(run.floorAfter).toBeGreaterThan(0.02);
  });

  it("a quiet room that gets a little louder when nobody speaks still drifts up slowly", () => {
    const room = Array.from({ length: 60 * 20 }, () => 0.0035);
    const run = drive(room);
    expect(run.floorAfter).toBeGreaterThan(0.003);
    expect(run.speechAtEnd).toBe(false);
  });

  it("after a fan has been learned and stops, speech is heard again at once", () => {
    const levels = [
      ...Array.from({ length: 60 * 40 }, () => 0.03),
      ...Array.from({ length: 60 }, () => 0.002),
      ...modulated(0.05, 0.3, 1),
    ];
    const run = drive(levels);
    expect(run.speechAtEnd).toBe(true);
  });
});

describe("the detector counts time, not reads", () => {
  /** Speech of `voiceMs` read every `gapMs`; each read has heard `heardMs` of sound. */
  const voiceNeeded = (gapMs: number, heardMs: number, speakingGuard = false) => {
    let state = { noiseFloor: 0.002, voiceFrames: 0 };
    for (let ms = gapMs; ms <= 2000; ms += gapMs) {
      const out = advanceVad({
        ...state,
        level: 0.2,
        speakingGuard,
        ducked: false,
        dtMs: gapMs,
        heardMs,
      });
      if (out.speech) return ms;
      state = { noiseFloor: out.noiseFloor, voiceFrames: out.voiceFrames };
    }
    return Infinity;
  };

  it("a 60 Hz and a 240 Hz display and the 20 ms audio frames all need about 50 ms of voice", () => {
    expect(voiceNeeded(1000 / 60, 21.3)).toBeCloseTo(50, 0);
    expect(voiceNeeded(12.5, 21.3)).toBe(50);
    expect(voiceNeeded(20, 20)).toBe(60);
    // While she speaks about 100 ms.
    expect(voiceNeeded(1000 / 60, 21.3, true)).toBeCloseTo(100, 0);
    expect(voiceNeeded(20, 20, true)).toBe(100);
  });

  it("the end of a long sentence is noticed as fast as the end of a short one", () => {
    const quietAfter = (voiceMs: number) => {
      let state = { noiseFloor: 0.002, voiceFrames: 0 };
      for (let ms = 0; ms < voiceMs + 5000; ms += 20) {
        const level = ms < voiceMs ? 0.1 : 0.002;
        const out = advanceVad({ ...state, level, speakingGuard: false, ducked: false, dtMs: 20 });
        if (ms >= voiceMs && !out.speech) return ms - voiceMs;
        state = { noiseFloor: out.noiseFloor, voiceFrames: out.voiceFrames };
      }
      return Infinity;
    };
    expect(quietAfter(10_000)).toBe(quietAfter(500));
    expect(quietAfter(10_000)).toBeLessThanOrEqual(120);
  });

  it("a page that skips frames is credited with the sound it read, not with the time between", () => {
    expect(voiceNeeded(250, 21.3)).toBe(750); // three reads, as ever: one loud moment is no speech
  });
});

describe("a quiet microphone hears a soft voice (owner's Realtek array: floor 0.002, soft speech 0.005)", () => {
  it("a soft voice a little over a quiet room starts speech, and the quiet room alone never does", () => {
    // 1.5 s of a 0.002 room, then soft speech at 0.005: under the old 0.006 bar it was cut.
    const room = new Array(90).fill(0.002);
    const soft = drive([...room, ...new Array(60).fill(0.005)], 0);
    expect(soft.started).toBe(true);
    // The quiet room with its own small swings stays silent (the relative bar of 2.4 times the floor holds).
    const swings = drive(
      Array.from({ length: 300 }, (_, at) => (at % 2 ? 0.0024 : 0.0018)),
      0,
    );
    expect(swings.started).toBe(false);
  });

  it("the echo guard while she speaks keeps its bar on quiet hardware", () => {
    const out = advanceVad({
      level: 0.005,
      noiseFloor: 0.002,
      voiceFrames: 5, // one more loud read would make it speech
      speakingGuard: true,
      ducked: false,
    });
    expect(out.threshold).toBeGreaterThanOrEqual(0.02);
    expect(out.speech).toBe(false);
    // On a normal room the bar is the relative one, as before (2.4 times the learnt floor).
    const normal = advanceVad({
      level: 0.005,
      noiseFloor: 0.004,
      voiceFrames: 0,
      speakingGuard: false,
      ducked: false,
    });
    expect(normal.threshold).toBeCloseTo(normal.noiseFloor * 2.4, 6);
  });
});

describe("a stop word over her voice", () => {
  /** The levels of 20 ms frames of these words at a desk, her own voice cancelled. */
  const said = {
    "bas chup ho jao":
      "8 8 10 8 71 125 137 129 76 49 11 6 6 5 4 2 1 0 0 0 0 5 19 84 85 77 37 2 0 2 2 2 3 45 76 73 71 71 54 18 4 7 34 111 137 131 126 118 99 65 36 20 9 6",
    ruko: "2 9 13 21 31 47 60 27 2 0 0 0 21 97 156 150 112 89 66 40 18",
    stop: "2 12 20 25 10 2 44 142 123 113 95 66 40 20",
  };
  const run = (levels: number[]) => {
    let floor = 0.0003;
    let voiceFrames = 0;
    let memory: VadMemory | undefined;
    let at: number | null = null;
    levels.forEach((level, i) => {
      const out = advanceVad({
        level,
        noiseFloor: floor,
        voiceFrames,
        speakingGuard: true,
        guardBoost: 1.35,
        ducked: false,
        dtMs: 20,
        heardMs: 20,
        ...(memory ? { memory } : {}),
      });
      floor = out.noiseFloor;
      voiceFrames = out.voiceFrames;
      memory = out.memory;
      if (out.speech && at === null) at = i * 20;
    });
    return at;
  };

  for (const [words, levels] of Object.entries(said))
    it(`"${words}" is heard inside its own length`, () => {
      expect(run(levels.split(" ").map((v) => Number(v) / 1000))).not.toBeNull();
    });

  it("keys, clicks and a soft echo of her own voice are not him", () => {
    const keys = Array.from({ length: 200 }, (_, i) => (i % 9 < 2 ? 0.09 : 0.001));
    expect(run(keys)).toBeNull();
    const echo = Array.from({ length: 200 }, (_, i) => 0.012 * (1 + 0.8 * Math.sin(i / 2)));
    expect(run(echo)).toBeNull();
  });
});

describe("a television behind him does not hold his turn open", () => {
  /** What the gate says over a list of levels in 20 ms frames: when speech ends and when it was said to have ended. */
  function listen(levels: number[], hers: (i: number) => boolean = () => false) {
    let floor = 0;
    let voiceFrames = 0;
    let memory: VadMemory | undefined;
    const speech: boolean[] = [];
    let ended: number | null = null;
    levels.forEach((level, i) => {
      const out = advanceVad({
        level,
        noiseFloor: floor,
        voiceFrames,
        speakingGuard: hers(i),
        ducked: false,
        dtMs: 20,
        heardMs: 20,
        ...(memory ? { memory } : {}),
      });
      floor = out.noiseFloor;
      voiceFrames = out.voiceFrames;
      memory = out.memory;
      speech.push(out.speech);
      if (out.endedMsAgo) ended = i * 20 - out.endedMsAgo;
    });
    return { speech, ended };
  }
  const quiet = Array.from({ length: 50 }, () => 0.0006);
  const talk = (rms: number, ms: number) =>
    Array.from({ length: ms / 20 }, (_, i) => rms * (1 + 0.7 * Math.sin((2 * Math.PI * i) / 12)));

  it("ends his turn at his last word while the other voice goes on", () => {
    const heard = listen([
      ...quiet,
      ...talk(0.012, 1000),
      ...talk(0.08, 2000),
      ...talk(0.012, 3000),
    ]);
    const saidUntil = 1000 + 1000 + 2000;
    expect(heard.ended).not.toBeNull();
    expect(Math.abs(heard.ended! - saidUntil)).toBeLessThanOrEqual(200);
    // Within a second the gate is quiet, and the television does not open a turn of its own right after.
    expect(heard.speech.slice((saidUntil + 1000) / 20).some(Boolean)).toBe(false);
  });

  it("the loud syllables of the television open no turn, half a minute later either, and he is heard at half his voice", () => {
    // Every half second a syllable of 100 ms that is well over a quarter of his voice.
    const film = Array.from({ length: 1500 }, (_, i) =>
      i % 25 < 5 ? 0.036 : 0.012 * (1 + 0.7 * Math.sin((2 * Math.PI * i) / 12)),
    );
    const before = [...quiet, ...talk(0.08, 2000), ...film];
    const heard = listen([...before, ...talk(0.05, 800)]);
    const over = quiet.length + 2000 / 20 + 1000 / 20;
    expect(heard.speech.slice(over, before.length).some(Boolean)).toBe(false);
    expect(heard.speech.slice(before.length).some(Boolean)).toBe(true);
  });

  it("the television is still no voice of his after she has answered over it", () => {
    const before = [...quiet, ...talk(0.08, 2000), ...talk(0.012, 1500)];
    const answer = talk(0.012, 4000);
    const film = talk(0.012, 6000);
    const heard = listen(
      [...before, ...answer, ...film, ...talk(0.05, 600)],
      (i) => i >= before.length && i < before.length + answer.length,
    );
    const after = before.length + answer.length;
    expect(heard.speech.slice(before.length, after + film.length).some(Boolean)).toBe(false);
    expect(heard.speech.slice(after + film.length).some(Boolean)).toBe(true);
  });

  it("hears him again at once over the same television", () => {
    const before = [...quiet, ...talk(0.08, 1500), ...talk(0.012, 2000)];
    const heard = listen([...before, ...talk(0.07, 600)]);
    expect(heard.speech.slice(before.length + 10).some(Boolean)).toBe(true);
  });

  it("a soft voice counts again as soon as the television is off", () => {
    const before = [...quiet, ...talk(0.08, 1500), ...talk(0.012, 1500)];
    const soft = talk(0.012, 1000);
    const off = Array.from({ length: 60 }, () => 0.0006);
    const heard = listen([...before, ...off, ...soft]);
    expect(heard.speech.slice(before.length + off.length).some(Boolean)).toBe(true);
  });

  it("a knock on the desk before soft speech does not cut the speech", () => {
    const heard = listen([...quiet, 0.5, 0.5, ...talk(0.05, 3000)]);
    expect(heard.ended).toBeNull();
    expect(heard.speech.at(-1)).toBe(true);
  });

  it("a voice that grows soft stays his", () => {
    const softer = Array.from({ length: 200 }, (_, i) => 0.08 * (1 - i / 260));
    expect(listen([...quiet, ...softer]).ended).toBeNull();
  });
});
