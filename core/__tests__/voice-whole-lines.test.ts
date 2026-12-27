/**
 * What is a whole thing to say, what is the beginning of one, and what is said to her inside the talk. The lines are the
 * ones FRIDAY misjudged in the voice loop proof (scripts/voice-loop-proof.cjs), in the letters the Hindi ear writes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  decideAddressing,
  followUpFits,
  soundsUnfinished,
  soundsWhole,
} from "../../src/lib/friday/addressing";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { quietInputPlan, voiceGate } from "../../src/lib/friday/voice-audio";
import { streamHeardEnglish } from "../../src/lib/friday/voice-stt";

describe("words that end a pause the turn model doubts", () => {
  it.each([
    "वोल्यूम थोड़ा कम कर दो",
    "नोटपैड खोल दो",
    "मुझे शाम को दूध लाने की याद दिलाना",
    "और बताओ",
    "एक जोक सुनाओ ना",
    "एक जोक सुनाओ न",
    "कल का वेदर कैसा रहेगा",
    "aaj chhutti hai kya",
    "Tell me one fun fact about mangoes.",
    "haan",
    "Thank you friday",
  ])("%s", (line) => expect(soundsWhole(line)).toBe(true));

  it.each([
    "मुझे ना",
    "I was thinking",
    "mujhe ye karna hai aur",
    "क्या तुम",
    "set a timer",
    "send the mail to",
    "यार आज बहुत",
    "",
  ])("not yet: %s", (line) => expect(soundsWhole(line)).toBe(false));
});

describe("the beginning of a thought waits for its rest", () => {
  it("knows a beginning from a whole line", () => {
    for (const line of ["मुझे ना", "I was thinking.", "aur haan woh"])
      expect(soundsUnfinished(line), line).toBe(true);
    for (const line of ["हाँ", "नहीं", "open chrome", "आज कौन सा दिन है", "नोटपैड खोल दो", "What?"])
      expect(soundsUnfinished(line), line).toBe(false);
  });
});

describe("a longer line inside the talk is hers by its form", () => {
  it.each([
    ["कल सुबह सात बजे का अलार्म लगा दो", "order"],
    ["बारह और पंद्रह को जोड़ो तो कितना होता है", "question"],
    ["mera number hai nau aath saat chhah paanch", "about-himself"],
  ])("%s", (text, reason) => expect(followUpFits({ text })).toEqual({ fits: true, reason }));

  it("the news and a story about somebody else stay the room's", () => {
    for (const text of [
      "मौसम विभाग के अनुसार आज दिल्ली और आसपास के इलाकों में हल्की बारिश हो सकती है और तापमान बीस डिग्री तक गिर सकता है",
      "उसने कल शाम को अपने भाई के घर पर खाना खाया",
    ])
      expect(followUpFits({ text }).fits, text).toBe(false);
  });
});

describe("talk that runs on inside the window", () => {
  const news =
    "मौसम विभाग के अनुसार आज दिल्ली और आसपास के इलाकों में हल्की बारिश हो सकती है और तापमान बीस डिग्री तक गिर सकता है ".repeat(
      3,
    );
  it("is the room's even when one word of it fell before", () => {
    expect(followUpFits({ text: news, recentWork: "बारिश कब होगी" }).fits).toBe(false);
    expect(followUpFits({ text: "और बारिश हल्की होगी", recentWork: "बारिश कब होगी" }).fits).toBe(
      true,
    );
  });
  it("is hers when he tells her of himself on the same subject", () => {
    const text = `${"so about the budget for the trip and all the hotels on the way ".repeat(3)} I need a plan`;
    expect(followUpFits({ text, recentWork: "budget for the trip" }).fits).toBe(true);
  });
});

describe("a pause in the middle of a sentence", () => {
  type Driver = {
    state: Record<string, unknown>;
    acceptFinalUtterance: (u: { text: string; source: "local" }) => void;
    takeUtterance: (u: unknown, text: string, meta: unknown) => void;
    dropHeldStart: () => string;
    emit: () => void;
  };
  const d = assistantMode as unknown as Driver;
  const real = { take: d.takeUtterance, emit: d.emit, state: { ...d.state } };
  let at = 1_700_000_000_000;
  let speaks = false;
  let taken: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    // Each case is a minute after the last: the same words twice in a moment are one utterance.
    at += 60_000;
    vi.setSystemTime(at);
    speaks = false;
    taken = [];
    d.takeUtterance = (_u, text) => void taken.push(text);
    d.emit = () => undefined;
    Object.assign(d.state, {
      mode: "auto",
      paused: false,
      muted: false,
      speaking: false,
      pending: null,
      voiceState: "LISTENING",
    });
    Object.assign(d as object, { interruptHold: null, spokenText: "" });
    vi.spyOn(voiceGate, "spokeWithin").mockImplementation(() => speaks);
  });

  afterEach(() => {
    d.dropHeldStart();
    d.takeUtterance = real.take;
    d.emit = real.emit;
    Object.assign(d.state, real.state);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const hears = (text: string) => d.acceptFinalUtterance({ text, source: "local" });

  it("he goes on: the two halves are one line", () => {
    speaks = true;
    hears("मुझे ना");
    expect(taken).toEqual([]);
    vi.advanceTimersByTime(1500);
    speaks = false;
    hears("एक बात पूछनी थी आज छुट्टी है क्या");
    expect(taken).toEqual(["मुझे ना एक बात पूछनी थी आज छुट्टी है क्या"]);
    vi.advanceTimersByTime(10_000);
    expect(taken).toHaveLength(1);
  });

  it("nothing more comes: the words are taken as they are", () => {
    speaks = true;
    hears("मुझे ना");
    speaks = false;
    vi.advanceTimersByTime(3000);
    expect(taken).toEqual(["मुझे ना"]);
  });

  it("the held words keep what the ear knew of them, his voice score above all", () => {
    const meta = { voice: { speaker: { enrolled: true, score: 0.9 } }, durationMs: 700 };
    const metas: unknown[] = [];
    d.takeUtterance = (_u, _text, seen) => void metas.push(seen);
    (d as unknown as { localFinalMeta: Map<string, unknown> }).localFinalMeta.set("मुझे ना", meta);
    hears("मुझे ना");
    vi.advanceTimersByTime(3000);
    expect(metas).toEqual([meta]);
  });

  it("the pause begins a moment before he goes on: the words still wait for him", () => {
    hears("मुझे ना");
    vi.advanceTimersByTime(200);
    Object.assign(d.state, { voiceState: "SPEECH_DETECTED" });
    vi.advanceTimersByTime(1800);
    expect(taken).toEqual([]);
    Object.assign(d.state, { voiceState: "LISTENING" });
    hears("एक बात पूछनी थी");
    // Still no question in it: a moment more, then it is taken.
    expect(taken).toEqual([]);
    vi.advanceTimersByTime(600);
    expect(taken).toEqual(["मुझे ना एक बात पूछनी थी"]);
  });

  it("her name alone is a call and waits for nothing", () => {
    hears("Friday");
    expect(taken).toEqual(["Friday"]);
  });

  it("her name waits when the rest of the sentence is still in line to be read", () => {
    const own = d as unknown as { dictation: unknown };
    const before = own.dictation;
    own.dictation = { moreToRead: true };
    hears("Friday");
    expect(taken).toEqual([]);
    own.dictation = { moreToRead: false };
    hears("सुनो ना");
    expect(taken).toEqual(["Friday सुनो ना"]);
    own.dictation = before;
  });

  it("a short answer to a question of hers is taken at once", () => {
    Object.assign(d.state, { pending: { action: "x" } });
    hears("मोहन");
    expect(taken).toEqual(["मोहन"]);
  });

  it("a stop after a half sentence is a stop, not the end of that sentence", () => {
    speaks = true;
    hears("मुझे ना");
    hears("रुको");
    expect(taken).toEqual(["रुको"]);
  });

  it("a whole line is never held", () => {
    speaks = true;
    hears("नोटपैड खोल दो");
    expect(taken).toEqual(["नोटपैड खोल दो"]);
  });
});

describe("an English final of the streaming ear", () => {
  it("is looked at again only when he did not choose English", () => {
    expect(streamHeardEnglish("What is the king of Bharat?", "")).toBe(true);
    expect(streamHeardEnglish("What is the king of Bharat?", "auto")).toBe(true);
    expect(streamHeardEnglish("What is the time?", "en-IN")).toBe(false);
    expect(streamHeardEnglish("भारत की राजधानी क्या है", "auto")).toBe(false);
    expect(streamHeardEnglish("मेरा hometown", "auto")).toBe(false);
  });
});

describe("the notice of a microphone that is too low", () => {
  const silentRoom = { floor: 0.001, segments: 0, quietMs: 20_000, told: false };
  it("a room where nobody speaks is only quiet", () => {
    expect(quietInputPlan({ ...silentRoom, softMs: 60 })).toEqual({
      gain: 1,
      tellOwner: false,
      line: "",
    });
  });
  it("somebody too soft to be heard raises the level and is told", () => {
    const plan = quietInputPlan({ ...silentRoom, softMs: 900 });
    expect(plan.gain).toBe(2);
    expect(plan.tellOwner).toBe(true);
  });
});

describe("hands-free after the talk went quiet: no name is needed, a request is", () => {
  const judge = (text: string, more: Partial<Parameters<typeof decideAddressing>[0]> = {}) =>
    decideAddressing({ text, handsFree: true, ...more });

  it.each([
    "भारत की राजधानी क्या है",
    "Volume थोड़ा कम कर दो",
    "Open Chrome please.",
    "what is the capital of France",
    "Which one of these two phones has the better camera?",
    "कैसी हो तुम",
    "एक joke सुनाओ ना",
    "mummy ko phone laga do",
  ])("answers: %s", (text) =>
    expect(judge(text)).toMatchObject({ answer: true, tools: true, reason: "hands-free" }),
  );

  it.each([
    "मम्मी खाना लगा दो",
    "mummy khana de do",
    "haan main paanch minute mein ghar aa raha hoon",
    "usne kaha tha ki kal aana",
    "I will open the shop tomorrow",
    "hmm",
    "हाँ",
    "और फिर",
    "aaj bahut garmi hai",
    "मौसम विभाग के अनुसार आज दिल्ली और आसपास के इलाकों में हल्की बारिश हो सकती है और तापमान बीस डिग्री तक गिर सकता है",
    "see you on Friday morning",
  ])("leaves to the room: %s", (text) => expect(judge(text).answer).toBe(false));

  it("without hands-free, or where only her name counts, the same request needs her name", () => {
    const text = "open chrome please";
    expect(decideAddressing({ text }).answer).toBe(false);
    expect(judge(text, { mode: "name-only" })).toMatchObject({
      answer: false,
      reason: "name-required",
    });
    expect(judge("Friday open chrome please", { mode: "name-only" }).answer).toBe(true);
  });

  it("a room that talks takes the lines with a you in them, and one that talks on takes them all", () => {
    expect(judge("तुम कब आ रहे हो", { roomLines: 1 }).answer).toBe(false);
    expect(judge("भारत की राजधानी क्या है", { roomLines: 1 }).answer).toBe(true);
    expect(judge("भारत की राजधानी क्या है", { roomLines: 3 }).answer).toBe(false);
    expect(judge("Friday, भारत की राजधानी क्या है", { roomLines: 3 }).answer).toBe(true);
  });

  it("her own voice is never a request", () => {
    const said = "Volume thoda kam kar do ya phir gaana band kar do";
    expect(judge(said, { recentlySpeaking: true, lastSpoken: said }).tag).toBe("self");
  });
});
