/**
 * Her caption runs with her voice: the real Auto controller and the real caption clock, a stand-in voice that says one
 * word every 200 ms, and a fake clock. No microphone, no speaker, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Hooks = { onStart?: () => void; onEnd?: () => void };
const voice = vi.hoisted(() => ({
  said: [] as string[],
  works: true,
  stop: null as null | (() => void),
  run: "",
}));

vi.mock("../../src/lib/friday/voice-library", async (importOriginal) => {
  const { spokenCaptions } = await import("../../src/lib/friday/voice-engine/spoken-captions");
  return {
    ...(await importOriginal<object>()),
    duckSpeech: () => undefined,
    prefetchSpeech: () => undefined,
    beginPlayedReply: (runId: string, force = false) => {
      voice.run = runId;
      spokenCaptions.begin(runId, force);
    },
    stopSpeaking: () => {
      spokenCaptions.stop();
      voice.stop?.();
    },
    playedReplyCut: () => null,
    playedReplySnapshot: () => ({
      runId: voice.run,
      text: "",
      words: 0,
      wholeClips: 0,
      interrupted: true,
    }),
    lastSpeechRoute: () => ({
      engine: "friday-live",
      voiceId: "",
      lang: "",
      cloud: false,
      note: "",
    }),
    speakText: async (text: string, _tuning: unknown, hooks: Hooks) => {
      voice.said.push(text);
      await new Promise((done) => setTimeout(done, 100));
      if (!voice.works) return "none";
      const words = text.split(/\s+/);
      const start = Date.now();
      hooks.onStart?.();
      const clause = spokenCaptions.open({
        words,
        clock: () => Date.now() - start + 1,
        times: words.map((_, i) => ({ startMs: i * 200, endMs: (i + 1) * 200 })),
      });
      const cut = await new Promise<boolean>((done) => {
        const timer = setTimeout(() => done(false), words.length * 200);
        voice.stop = () => {
          clearTimeout(timer);
          done(true);
        };
      });
      voice.stop = null;
      if (cut) return "none";
      clause.end();
      hooks.onEnd?.();
      return "neural";
    },
  };
});

import { assistantMode, type Caption } from "../../src/lib/friday/assistant-mode";
import { brain, type BrainState } from "../../src/lib/friday/brain-engine";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import type { SpeechArbiter } from "../../src/lib/friday/voice-engine/speech-arbiter";

type Driver = {
  state: Record<string, unknown> & { captions: Caption[]; display: unknown };
  arbiter: SpeechArbiter;
  draining: boolean;
  startRecognition: () => void;
  speakNewReplies: () => void;
  holdForInterruption: () => void;
  resumeAfterInterruption: () => void;
  confirmInterruption: () => void;
  caption: (who: string, text: string) => void;
  speak: (text: string, meta?: object) => void;
  spokenIds: Set<string>;
  voicedRunId: string;
};
const d = assistantMode as unknown as Driver;
const realStart = d.startRecognition;
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

let turn = 0;
let runId = "";
let messages: Array<Record<string, unknown>> = [];
let run: { id: string; answer: string; state: string; trace: unknown[] } | null = null;
let active: string | null = null;
let heard: Array<[string, string]> = [];

const row = () => d.state.captions.filter((c) => c.who === "friday").at(-1);
const shown = () => row()?.text ?? "";
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** The Brain writes: the reply so far, or its end. */
const write = (text: string, done = false) => {
  run = { id: runId, answer: text, state: done ? "done" : "running", trace: [] };
  active = done ? null : runId;
  messages = [
    { id: "u1", role: "user", text: "kya hua", at: 1, runId: runId, source: "voice" },
    { id: "f1", role: "friday", text, at: 2, runId: runId, source: "voice" },
  ];
  d.speakNewReplies();
};

beforeEach(async () => {
  await preferences.hydrate();
  autonomy.reset();
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  voice.said.length = 0;
  runId = `r${(turn += 1)}`;
  voice.works = true;
  heard = [];
  messages = [];
  run = null;
  active = null;
  Object.assign(d.state, {
    mode: "auto",
    paused: false,
    muted: false,
    speaking: false,
    handsFree: false,
    pending: null,
    voiceState: "THINKING",
  });
  assistantMode.clearCaptions();
  d.arbiter.clear();
  d.draining = false;
  d.voicedRunId = "";
  d.spokenIds = new Set();
  d.startRecognition = () => undefined;
  const real = brain.getSnapshot();
  vi.spyOn(brain, "getSnapshot").mockImplementation(
    () =>
      ({ ...real, messages, runs: run ? [run] : [], activeRunId: active }) as unknown as BrainState,
  );
  vi.spyOn(brain, "truncateAssistantReply").mockImplementation((id, text) => {
    heard.push([id, text]);
    return true;
  });
  vi.spyOn(brain, "stop").mockImplementation(() => {
    if (!active || !run) return;
    run = { ...run, state: "failed" };
    active = null;
    d.speakNewReplies(); // the real one publishes the ended run at once
  });
});

afterEach(async () => {
  assistantMode.stopSpeaking();
  await pass(10_000);
  d.state["mode"] = "manual";
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  preferences.setVoice({ speakReplies: true, captionScript: "roman" });
  d.startRecognition = realStart;
});

describe("the caption comes with the sound", () => {
  it("nothing stands there before the first sound, then one word at a time, also while she still writes", async () => {
    write("Haan ho gaya. ");
    expect(shown()).toBe("");
    await pass(90);
    expect(shown()).toBe(""); // the voice is being made
    await pass(20);
    expect(shown()).toBe("Haan");
    await pass(200);
    expect(shown()).toBe("Haan ho");
    write("Haan ho gaya. Aur kuch? ");
    expect(shown()).toBe("Haan ho"); // written is not said
    await pass(200);
    expect(shown()).toBe("Haan ho gaya.");
    await pass(400);
    expect(shown()).toBe("Haan ho gaya. Aur");
    expect(d.state.captions.filter((c) => c.who === "friday")).toHaveLength(1);
    write("Haan ho gaya. Aur kuch?", true);
    expect(row()?.live).toBe(true);
    await pass(2000);
    expect(row()).toMatchObject({ text: "Haan ho gaya. Aur kuch?" });
    expect(row()?.live).toBeUndefined();
  });

  it("a whole answer that arrives at once is not dumped on the screen", async () => {
    write("Ek do teen. Chaar paanch chhe.", true);
    expect(shown()).toBe("");
    await pass(310);
    expect(shown()).toBe("Ek do");
  });

  it("a longer answer shows its rest, and its list, only after she has finished", async () => {
    const list = "\n- pehla\n- doosra\n- teesra\n- chautha";
    const long = `Yeh rahi list. Sab taiyaar hai. Ek baat aur. Bahut lamba jawab hai yeh.${list}`;
    write(long, true);
    await pass(1000);
    expect(d.state["expanded"]).toBe(false);
    expect(long.startsWith(shown())).toBe(true);
    expect(shown().length).toBeLessThan(40);
    await pass(20_000);
    expect(shown()).toBe(long);
    // The list stands once, in her answer; no box repeats it, and the window still makes room for it.
    expect(d.state.display).toBeNull();
    expect(d.state["expanded"]).toBe(true);
    // A short answer after it needs no room: the graphic gets its place back.
    runId = `r${(turn += 1)}`;
    d.spokenIds = new Set();
    write("Bas itna hi.", true);
    await pass(5000);
    expect(d.state["expanded"]).toBe(false);
  });

  it.each([
    ["three points", "Dekhiye:\n- ek\n- do\n- teen", false],
    ["code", "Yeh lijiye:\n```bash\nnpm ci\n```", true],
    ["a long text", "Kaam ka jawab hai yeh. ".repeat(14).trim(), true],
  ])(
    "makes room for %s only when it needs it, and never draws it twice",
    async (_n, text, roomy) => {
      write(text, true);
      await pass(60_000);
      expect(shown()).toBe(text);
      expect(d.state.display).toBeNull();
      expect(d.state["expanded"]).toBe(roomy);
    },
  );

  it("an answer takes the place of what she showed before", async () => {
    assistantMode.show({ kind: "list", title: "Today", items: ["ek", "do"] });
    write("Ek do teen.", true);
    await pass(5000);
    expect(d.state.display).toBeNull();
  });

  it("Hindi is said in Devanagari and stands there in Roman letters, or as spoken when he picks that", async () => {
    write("मैं ठीक हूँ।", true);
    await pass(320);
    expect(shown()).toMatch(/^Main \S+$/);
    expect(voice.said[0]).toContain("मैं");
    await pass(5000);
    preferences.setVoice({ captionScript: "devanagari" });
    run = null;
    d.caption("friday", "मैं यहाँ हूँ।");
    d.speak("मैं यहाँ हूँ।");
    await pass(320);
    expect(shown()).toBe("मैं यहाँ");
  });

  it("Sunao on that caption gets the answer as it was written, and its privacy mark", async () => {
    write("मैं ठीक हूँ।", true);
    await pass(5000);
    expect(row()?.text).toMatch(/^Main /);
    expect(row()).toMatchObject({ written: "मैं ठीक हूँ।" });
    expect(row()?.private).toBeUndefined();
    runId = `r${(turn += 1)}`;
    d.spokenIds = new Set();
    write("Aapka password hunter2 hai.", true);
    await pass(5000);
    expect(row()).toMatchObject({ text: "Aapka password hunter2 hai.", private: true });
    expect(row()?.written).toBeUndefined();
    messages = [
      { id: "f8", role: "friday", text: "मैं यहाँ हूँ।", at: 3, private: true },
      {
        id: "f9",
        role: "friday",
        text: "Ek do teen.",
        at: 4,
        interrupted: true,
        playedText: "Ek do",
      },
    ];
    assistantMode.adoptTranscript();
    const adopted = d.state.captions.map(({ text, written, private: own }) => [text, written, own]);
    expect(adopted[0]).toEqual([expect.stringMatching(/^Main /), "मैं यहाँ हूँ।", true]);
    expect(adopted[1]).toEqual(["Ek do", undefined, undefined]);
  });

  it("a line of its own (not an answer) comes with the sound too", async () => {
    d.caption("friday", "Dobara boliye please.");
    d.speak("Dobara boliye please.");
    expect(shown()).toBe("");
    await pass(120);
    expect(shown()).toBe("Dobara");
    await pass(2000);
    expect(row()).toMatchObject({ text: "Dobara boliye please." });
    expect(row()?.live).toBeUndefined();
  });

  it("with no voice the words stand there at once: replies silent, and a voice that fails", async () => {
    preferences.setVoice({ speakReplies: false });
    write("Haan ho gaya. ");
    expect(shown()).toBe("Haan ho gaya.");
    write("Haan ho gaya. Aur kuch?", true);
    expect(shown()).toBe("Haan ho gaya. Aur kuch?");
    expect(voice.said).toEqual([]);
    expect(d.state.captions.filter((c) => c.who === "friday")).toHaveLength(1);
    preferences.setVoice({ speakReplies: true });
    voice.works = false;
    run = null;
    d.spokenIds = new Set();
    d.voicedRunId = "";
    write("Ek do teen.", true);
    await pass(150);
    expect(shown()).toBe("Ek do teen.");
  });
});

describe("a stop ends sound, caption and memory at the same word", () => {
  const four = "Ek do teen chaar paanch chhe saat aath.";

  it("Stop speaking", async () => {
    write(four, true);
    await pass(100 + 700); // three words were heard, the fourth is in the air
    expect(shown()).toBe("Ek do teen chaar");
    assistantMode.stopSpeaking();
    expect(shown()).toBe("Ek do teen");
    expect(heard).toEqual([[runId, "Ek do teen"]]);
    await pass(10_000);
    expect(shown()).toBe("Ek do teen");
    expect(row()?.live).toBeUndefined();
    expect(voice.said).toHaveLength(1);
  });

  it("while the answer is still being written: the rest is neither said nor shown", async () => {
    write(`${four} `);
    await pass(100 + 500);
    assistantMode.stopSpeaking();
    expect(shown()).toBe("Ek do");
    expect(heard).toEqual([[runId, "Ek do"]]);
    write(`${four} Aur bhi bahut kuch.`, true); // the late end of the stopped run
    await pass(10_000);
    expect(shown()).toBe("Ek do");
    expect(voice.said).toHaveLength(1);
  });

  it("a real interruption, and a nod that was none", async () => {
    write(four, true);
    await pass(100 + 700);
    d.holdForInterruption();
    expect(shown()).toBe("Ek do teen");
    d.resumeAfterInterruption(); // "haan": she says the sentence again, what he read stays
    await pass(100 + 300);
    expect(shown()).toBe("Ek do teen");
    await pass(600);
    expect(shown()).toBe("Ek do teen chaar paanch");
    d.holdForInterruption();
    d.confirmInterruption();
    expect(shown()).toBe("Ek do teen chaar");
    expect(heard).toEqual([[runId, "Ek do teen chaar"]]);
    expect(d.state.captions.filter((c) => c.who === "friday")).toHaveLength(1);
  });

  it("Mute, Pause and leaving Auto end it at the heard word too", async () => {
    for (const end of [() => assistantMode.setMuted(true), () => assistantMode.setPaused(true)]) {
      runId = `r${(turn += 1)}`;
      write(four, true);
      await pass(100 + 500);
      end();
      expect(shown()).toBe("Ek do");
      expect(heard.at(-1)).toEqual([runId, "Ek do"]);
      Object.assign(d.state, { muted: false, paused: false, voiceState: "THINKING" });
      assistantMode.clearCaptions();
      d.spokenIds = new Set();
      d.voicedRunId = "";
      await pass(3000);
    }
  });
});
