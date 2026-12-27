/**
 * The real Auto mode controller, driven with heard lines. Nothing here opens a microphone or a speaker: the voice
 * output is replaced by a recorder and the Brain is not asked. It checks what the controller decides to do with a
 * line, which is where a wake word, a note, a translation or a stop word can be dropped or misread.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { preferences } from "../../src/lib/friday/preferences";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { voiceGate } from "../../src/lib/friday/voice-audio";
import { voiceNotes } from "../../src/lib/friday/voice-notes";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { listVoiceTasks } from "../../src/lib/friday/voice-engine/voice-tasks";
import { SpeechArbiter } from "../../src/lib/friday/voice-engine/speech-arbiter";

type Driver = {
  state: {
    mode: string;
    paused: boolean;
    muted: boolean;
    speaking: boolean;
    handsFree: boolean;
    pending: { command: string; reason: string; at: number } | null;
  };
  handleHeard: (text: string) => void;
  dispatch: (command: string) => void;
  cancelSpeech: () => void;
  leaveAuto: () => void;
  holdForInterruption: () => void;
  lastHeardQuality: unknown;
  pendingHeard: unknown;
  speakStreamed: (runId: string, text: string, final: boolean) => void;
  voicedRunId: string;
  voicedChars: number;
  voicedPrefix: string;
  deferredStream: unknown;
  interruptHold: unknown;
  unfinished: string;
  arbiter: SpeechArbiter;
  queuedCommands: string[];
  speak: (text: string) => void;
  emit: () => void;
  translateTo: "en" | "hi" | null;
  liveWakeAt: number;
  followUpUntil: number;
  awakeUntil: number;
  lastWakeAt: number;
};
const drive = assistantMode as unknown as Driver;
// The controller sets timers through `window`; here that is the test process itself.
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

let spoken: string[] = [];
let sent: string[] = [];
let cancelled = 0;

beforeEach(() => {
  spoken = [];
  voiceNotes.clear();
  drive.state.mode = "auto";
  drive.state.paused = false;
  drive.state.muted = false;
  drive.state.speaking = false;
  drive.state.handsFree = false;
  drive.state.pending = null;
  drive.translateTo = null;
  drive.lastHeardQuality = null;
  drive.pendingHeard = null;
  (drive as unknown as { lastReadBackAt: number }).lastReadBackAt = 0;
  drive.voicedRunId = "";
  drive.voicedChars = 0;
  drive.voicedPrefix = "";
  drive.deferredStream = null;
  drive.liveWakeAt = 0;
  (drive as unknown as { lastWakeAt: number }).lastWakeAt = 0;
  (drive as unknown as { spokenText: string }).spokenText = "";
  (drive as unknown as { echoUntil: number }).echoUntil = 0;
  drive.followUpUntil = 0;
  drive.awakeUntil = 0;
  Object.assign(drive, { wakeAwaitingCommand: false, partialWakeSeen: null, lastReplyText: "" });
  sent = [];
  cancelled = 0;
  drive.dispatch = (command: string) => void sent.push(command);
  drive.cancelSpeech = () => void (cancelled += 1);
  drive.speak = (text: string) => void spoken.push(text);
  drive.emit = () => undefined;
});

describe("notes and meetings by voice", () => {
  it("starts on the wake word and writes the lines that follow", () => {
    drive.handleHeard("Friday start a note");
    expect(voiceNotes.active()?.kind).toBe("note");
    expect(spoken.join(" ")).toMatch(/Note started/);
    drive.handleHeard("buy milk and call the plumber");
    expect(voiceNotes.active()?.lines).toEqual(["buy milk and call the plumber"]);
  });

  it("keeps writing what people say in a meeting without anyone saying her name", () => {
    drive.handleHeard("Friday start the meeting");
    expect(voiceNotes.active()?.kind).toBe("meeting");
    drive.handleHeard("we agreed to ship the update next tuesday");
    drive.handleHeard("Rahul will review the invoice by thursday");
    expect(voiceNotes.active()?.lines).toEqual([
      "we agreed to ship the update next tuesday",
      "Rahul will review the invoice by thursday",
    ]);
  });

  it("ends a note by the stop phrase even without her name", () => {
    drive.handleHeard("Friday take a note");
    drive.handleHeard("first line");
    drive.handleHeard("stop note");
    expect(voiceNotes.active()).toBeNull();
    expect(voiceNotes.getSnapshot().notes[0]?.lines).toEqual(["first line"]);
    expect(spoken.join(" ")).toMatch(/Saved 1 line/);
  });

  it("does not write a spoken stop into the note, so it still stops her speech", () => {
    drive.handleHeard("Friday take a note");
    drive.handleHeard("Friday stop");
    expect(voiceNotes.active()?.lines).toEqual([]);
  });

  it("writes nothing when Auto mode is off", () => {
    drive.state.mode = "manual";
    drive.handleHeard("Friday start a note");
    expect(voiceNotes.active()).toBeNull();
  });
});

describe("being addressed", () => {
  it("answers a line that starts with her name, and only that line", () => {
    drive.handleHeard("Friday open the calculator");
    expect(sent).toEqual(["open the calculator"]);
    sent = [];
    drive.handleHeard("open the calculator");
    expect(sent).toEqual([]); // not addressed, no follow-up window
  });

  it("takes the next line after a wake word heard live, once", () => {
    drive.liveWakeAt = Date.now();
    drive.handleHeard("what is on my calendar today");
    expect(sent).toEqual(["what is on my calendar today"]);
    sent = [];
    drive.handleHeard("and what about tomorrow evening");
    expect(sent).toEqual([]); // the live wake covered one line
  });

  it("lets an old live wake expire", () => {
    drive.liveWakeAt = Date.now() - 60_000;
    drive.handleHeard("what is on my calendar today");
    expect(sent).toEqual([]);
  });

  it("is not woken by the day of the week", () => {
    for (const line of [
      "thank god it's friday",
      "see you on friday",
      "the report is due on friday",
      "friday evening we are going out",
    ]) {
      drive.handleHeard(line);
    }
    expect(sent).toEqual([]);
  });

  it("is woken by her name in Hindi and Hinglish too", () => {
    drive.handleHeard("फ्राइडे क्रोम खोलो");
    drive.handleHeard("hey friday weather kaisa hai aaj");
    drive.handleHeard("friday ji chrome kholo");
    expect(sent).toEqual(["क्रोम खोलो", "weather kaisa hai aaj", "ji chrome kholo"]);
  });

  it("ends her speech on a stop word and sends nothing to the Brain", () => {
    drive.handleHeard("Friday stop");
    expect(cancelled).toBe(1);
    expect(sent).toEqual([]);
  });

  it("does nothing when listening is paused or Auto mode is off", () => {
    drive.state.paused = true;
    drive.handleHeard("Friday open the calculator");
    drive.state.paused = false;
    drive.state.mode = "manual";
    drive.handleHeard("Friday open the calculator");
    expect(sent).toEqual([]);
  });
});

describe("after a name-only wake, the next line is the command she waits for (owner run of 2026-12-20)", () => {
  const mind = drive as unknown as {
    wakeAwaitingCommand: boolean;
    wakeFalseTimer: ReturnType<typeof setTimeout> | null;
    partialWakeSeen: unknown;
    lastReplyText: string;
    spokenText: string;
  };
  beforeEach(() => {
    mind.wakeAwaitingCommand = false;
    mind.partialWakeSeen = null;
    mind.lastReplyText = "";
  });

  it("'hey friday', then 'aaj mausam kaisa hai': dispatched once, and the wake is not counted false", () => {
    const falseWake = vi.spyOn(voiceGate.wake, "reportFalseWake");
    drive.handleHeard("hey friday");
    expect(sent).toEqual([]);
    expect(spoken).toHaveLength(1);
    expect(mind.wakeAwaitingCommand).toBe(true);
    drive.handleHeard("aaj mausam kaisa hai");
    expect(sent).toEqual(["aaj mausam kaisa hai"]);
    expect(mind.wakeAwaitingCommand).toBe(false);
    expect(mind.wakeFalseTimer).toBeNull();
    // The command used the wake: the line after it is judged by the ordinary rules again.
    drive.handleHeard("usne bola ki kal mausam kharab rahega");
    expect(sent).toEqual(["aaj mausam kaisa hai"]);
    expect(falseWake).not.toHaveBeenCalled();
    falseWake.mockRestore();
  });

  it("her own wake line coming back is still her own voice, and a dismissal closes without a false wake", () => {
    const falseWake = vi.spyOn(voiceGate.wake, "reportFalseWake");
    drive.handleHeard("hey friday");
    const line = spoken[0] ?? "";
    mind.spokenText = line;
    drive.state.speaking = true;
    drive.handleHeard(line);
    expect(sent).toEqual([]);
    drive.state.speaking = false;
    drive.handleHeard("rehne do");
    expect(sent).toEqual([]);
    expect(mind.wakeAwaitingCommand).toBe(false);
    expect(mind.wakeFalseTimer).toBeNull();
    expect(falseWake).not.toHaveBeenCalled();
    falseWake.mockRestore();
  });

  it("a short line to her inside the window is answered, though her last sentence asked nothing", () => {
    drive.followUpUntil = Date.now() + 10_000;
    mind.spokenText = "Steady.";
    drive.handleHeard("i love you");
    expect(sent).toEqual(["i love you"]);
  });
});

describe("translation by voice", () => {
  it("turns on, translates the lines that follow without her name, and turns off", () => {
    drive.handleHeard("Friday translate to English");
    expect(drive.translateTo).toBe("en");
    const before = listVoiceTasks().length;
    drive.handleHeard("kal subah das baje meeting hai");
    expect(listVoiceTasks().length).toBe(before + 1);
    expect(listVoiceTasks().at(-1)?.label).toBe("Translation");
    expect(sent).toEqual([]); // a translated line is not also sent as a request
    drive.handleHeard("stop translating");
    expect(drive.translateTo).toBeNull();
  });
});

describe("leaving Auto mode", () => {
  it("clears what must not survive into the next session", () => {
    drive.handleHeard("Friday start the meeting");
    drive.handleHeard("a line of the meeting");
    drive.translateTo = "hi";
    drive.queuedCommands = ["open mail"];
    drive.liveWakeAt = Date.now();
    drive.leaveAuto();
    expect(voiceNotes.active()).toBeNull();
    expect(voiceNotes.getSnapshot().notes[0]?.lines).toEqual(["a line of the meeting"]);
    expect(drive.translateTo).toBeNull();
    expect(drive.queuedCommands).toEqual([]);
    expect(drive.liveWakeAt).toBe(0);
  });
});

describe("a consequential command waits for a yes", () => {
  const ask = (command: string, ageMs = 0) => {
    drive.state.pending = { command, reason: "it deletes files", at: Date.now() - ageMs };
  };

  it("runs it on a clear yes, once, and not on anything else", () => {
    ask("delete the old reports");
    drive.handleHeard("what time is it"); // an unrelated line is ignored, the question stays open
    expect(sent).toEqual([]);
    expect(drive.state.pending).not.toBeNull();
    drive.handleHeard("yes");
    expect(sent).toEqual(["delete the old reports"]);
    expect(drive.state.pending).toBeNull();
    drive.handleHeard("yes");
    expect(sent).toEqual(["delete the old reports"]); // a second yes runs nothing
  });

  it("cancels on a no and runs nothing", () => {
    ask("delete the old reports");
    drive.handleHeard("no don't");
    expect(sent).toEqual([]);
    expect(drive.state.pending).toBeNull();
    expect(spoken.join(" ")).toMatch(
      /nothing (was executed|ran|was done|happened)|kuch .*nahi|कुछ नहीं/i,
    );
  });

  it("lets a yes expire, so a late yes approves nothing", () => {
    ask("delete the old reports", 10 * 60_000);
    drive.handleHeard("yes");
    expect(sent).toEqual([]);
    expect(spoken.join(" ")).toMatch(/expire|timed out|timeout|nikal gaya|समाप्त|समय निकल/i);
  });

  it("is not swallowed into a note while it waits", () => {
    drive.handleHeard("Friday start a note");
    ask("delete the old reports");
    drive.handleHeard("yes");
    expect(sent).toEqual(["delete the old reports"]);
    expect(voiceNotes.active()?.lines).toEqual([]);
  });
});

describe("what she does with a line once it is addressed", () => {
  it("asks for a yes before a consequential command, and does not run it yet", () => {
    drive.handleHeard("Friday delete all the old invoices");
    expect(sent).toEqual([]);
    expect(drive.state.pending?.command).toBe("delete all the old invoices");
    expect(spoken).toEqual(["Should I delete all the old invoices?"]);
  });

  it("answers just her name with a short prompt and runs nothing", () => {
    drive.handleHeard("Friday");
    expect(sent).toEqual([]);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatch(
      /^(Yes\?|I'm here\.|Go ahead\.|Listening\.|Yes, tell me\.|Right here\.|What's up\?)$/,
    );
  });

  it("does not answer her name with the same words every time", () => {
    const answers = new Set<string>();
    let last = "";
    for (let i = 0; i < 12; i += 1) {
      spoken = [];
      drive.lastWakeAt = 0;
      drive.handleHeard("Friday");
      const line = spoken[0] ?? "";
      expect(line).not.toBe(last);
      last = line;
      answers.add(line);
    }
    expect(answers.size).toBeGreaterThanOrEqual(4);
  });

  it("answers in the language the owner used", () => {
    spoken = [];
    drive.handleHeard("Friday kya haal hai tum sun rahi ho");
    spoken = [];
    drive.lastWakeAt = 0;
    drive.handleHeard("Friday");
    expect(spoken[0]).not.toMatch(/^(Yes\?|Go ahead\.|Listening\.|Yes, tell me\.|What's up\?)$/);
  });

  it("does not repeat the prompt when the name is said twice in a row", () => {
    drive.handleHeard("Friday");
    drive.handleHeard("Friday");
    expect(spoken).toHaveLength(1);
  });

  it("does not take her own words coming back through the microphone as a request", () => {
    (drive as unknown as { spokenText: string }).spokenText =
      "the report is ready and I have saved it to your desktop";
    (drive as unknown as { echoUntil: number }).echoUntil = Date.now() + 5000;
    drive.state.speaking = true;
    drive.handleHeard("the report is ready and I have saved it to your desktop");
    expect(sent).toEqual([]);
  });

  it("takes the owner's short answer right after she asks, even when it repeats her words", () => {
    const raw = drive as unknown as { spokenText: string; echoUntil: number };
    raw.spokenText = "The report is ready. Do you want me to open it now?";
    raw.echoUntil = Date.now() + 1200; // she just finished: the short tail window
    drive.state.speaking = false;
    drive.followUpUntil = Date.now() + 8000;
    // a two-word line needs a heard speech signal, which a real microphone gives and this test has none of
    const heard = vi.spyOn(voiceGate, "heardSpeechWithin").mockReturnValue(true);
    drive.handleHeard("open it");
    heard.mockRestore();
    expect(sent).toEqual(["open it"]);
  });

  it("asks which one only when nothing was just said, never right after she asked", () => {
    drive.handleHeard("Friday open it");
    expect(sent).toEqual([]); // no conversation yet: it has no referent
    expect(spoken.join(" ")).toMatch(/Which one/);
    spoken = [];
    (drive as unknown as { spokenText: string }).spokenText =
      "I found the invoice. Should I print it?";
    drive.followUpUntil = Date.now() + 8000;
    drive.handleHeard("Friday print it");
    expect(sent).toEqual(["print it"]);
    expect(spoken.join(" ")).not.toMatch(/Which one/);
  });

  it("still drops the last words of her own sentence coming back after she finished", () => {
    const raw = drive as unknown as { spokenText: string; echoUntil: number };
    raw.spokenText = "The report is ready. Do you want me to open it now?";
    raw.echoUntil = Date.now() + 1200;
    drive.state.speaking = false;
    drive.followUpUntil = Date.now() + 8000;
    drive.handleHeard("open it now");
    expect(sent).toEqual([]);
  });

  it("keeps the conversation open for a follow-up that answers her, without her name", () => {
    (drive as unknown as { spokenText: string }).spokenText = "Do you want me to open the file?";
    drive.followUpUntil = Date.now() + 8000;
    drive.handleHeard("yes open it please");
    drive.handleHeard("haan kholo");
    expect(sent.length).toBe(2);
  });

  it("ignores talk in the follow-up window that is plainly for someone else", () => {
    (drive as unknown as { spokenText: string }).spokenText = "Done. The file is open.";
    drive.followUpUntil = Date.now() + 8000;
    drive.handleHeard(
      "I told him yesterday that we would go to the market after lunch and then see about dinner",
    );
    drive.handleHeard("ok bye mom talk to you later");
    expect(sent).toEqual([]);
  });

  it("in hands-free mode takes a request without her name while awake", () => {
    drive.state.handsFree = true;
    (drive as unknown as { wakeWordRequired: boolean }).wakeWordRequired = false;
    drive.awakeUntil = Date.now() + 8000;
    drive.handleHeard("open the downloads folder");
    expect(sent).toEqual(["open the downloads folder"]);
  });

  it("a short line that waited long for a cold recogniser is still his, one without any voice is not", () => {
    const heard = vi.spyOn(voiceGate, "heardSpeechWithin");
    heard.mockImplementation((ms) => ms >= 11_000); // he spoke eleven seconds ago
    const clip = drive as unknown as { lastClipAgeMs: number };
    drive.lastHeardQuality = { avgLogprob: -0.8, languageProbability: 1 };
    try {
      clip.lastClipAgeMs = 0;
      drive.handleHeard("Friday sonona");
      expect(sent).toEqual([]);
      clip.lastClipAgeMs = 10_500;
      drive.handleHeard("Friday sonona");
      expect(sent).toEqual(["sonona"]);
    } finally {
      clip.lastClipAgeMs = 0;
      heard.mockRestore();
    }
  });

  it("a word or two that the recogniser only guessed is no turn, a sure or a whole one is", () => {
    drive.followUpUntil = Date.now() + 8000;
    drive.lastHeardQuality = { avgLogprob: -1.87, languageProbability: 1 };
    drive.handleHeard("sa");
    expect(sent).toEqual([]);
    drive.handleHeard("haan");
    drive.followUpUntil = Date.now() + 8000;
    drive.lastHeardQuality = { avgLogprob: -0.6, languageProbability: 1 };
    drive.handleHeard("biryani");
    expect(sent).toEqual(["haan", "biryani"]);
  });

  describe("hands-free long after the last word", () => {
    const d = drive as unknown as {
      wakeWordRequired: boolean;
      roomLineTimes: number[];
      lastOwnerAt: number;
      addressFacts: unknown;
      lastSpeechMs: number | null;
    };
    beforeEach(() => {
      drive.state.handsFree = true;
      Object.assign(d, {
        wakeWordRequired: false,
        roomLineTimes: [],
        lastOwnerAt: Date.now() - 600_000,
        addressFacts: null,
        lastSpeechMs: 1500,
      });
    });

    it("takes a request without her name", () => {
      drive.handleHeard("open the downloads folder");
      expect(sent).toEqual(["open the downloads folder"]);
    });

    it("needs her name again when hands-free is off", () => {
      drive.state.handsFree = false;
      d.wakeWordRequired = true;
      drive.handleHeard("open the downloads folder");
      expect(sent).toEqual([]);
    });

    it("leaves a television, another voice and a long run of speech alone", () => {
      const request = "what is the price of gold today";
      d.addressFacts = { scene: { kind: "tv", score: 0.7 } };
      drive.handleHeard(request);
      d.addressFacts = { speaker: "other" };
      drive.handleHeard(request);
      d.lastSpeechMs = 9000;
      drive.handleHeard(request);
      expect(sent).toEqual([]);
      // Three lines for somebody else in a minute: the room talks, so only her name counts now.
      d.lastSpeechMs = 1500;
      drive.handleHeard(request);
      expect(sent).toEqual([]);
      drive.handleHeard(`Friday ${request}`);
      expect(sent).toHaveLength(1);
    });
  });
});

describe("stopping her", () => {
  it("stops on the natural phrases in English, Hindi and Hinglish when she is called by name", () => {
    for (const line of [
      "Friday please stop",
      "Friday bas karo",
      "Friday chup ho jao",
      "Friday that's enough",
    ]) {
      cancelled = 0;
      drive.handleHeard(line);
      expect(cancelled, line).toBe(1);
    }
    expect(sent).toEqual([]);
  });

  it("stops while she is speaking even without her name", () => {
    drive.state.speaking = true;
    (drive as unknown as { spokenText: string }).spokenText =
      "I am reading the long summary to you now.";
    drive.handleHeard("bas karo");
    expect(cancelled).toBe(1);
  });

  it("does not let a sentence between other people cancel her work when she is quiet", () => {
    drive.handleHeard("ek minute");
    drive.handleHeard("bas karo");
    drive.handleHeard("please stop");
    expect(cancelled).toBe(0);
    expect(sent).toEqual([]);
  });

  it("still takes the short stop words from anyone, as before", () => {
    drive.handleHeard("stop");
    expect(cancelled).toBe(1);
  });

  it("writes a longer stop phrase into a running meeting, where it is only talk", () => {
    drive.handleHeard("Friday start the meeting");
    drive.handleHeard("ek minute let me check the number");
    drive.handleHeard("bas karo");
    expect(voiceNotes.active()?.lines).toEqual(["ek minute let me check the number", "bas karo"]);
  });
});

describe("talking over her", () => {
  const speakingNow = () => {
    const raw = drive as unknown as { spokenText: string };
    raw.spokenText = "First I will open the file. Then I will read the summary.";
    drive.arbiter = new SpeechArbiter({ now: () => Date.now() });
    drive.arbiter.enqueue({ text: "After that I will send it.", priority: "direct" });
    drive.state.speaking = true;
    drive.followUpUntil = Date.now() + 8000;
  };

  it("pauses on the first sound and goes on from where she was when the owner only nods", () => {
    speakingNow();
    drive.holdForInterruption();
    expect(drive.interruptHold).not.toBeNull();
    drive.handleHeard("haan");
    expect(drive.interruptHold).toBeNull();
    expect(sent).toEqual([]); // a nod is not a request
    expect(spoken.join(" ")).toMatch(/summary|After that/); // she carries on with what was left
  });

  it("stops the answer for good when the owner really interrupts, and takes the new request", () => {
    speakingNow();
    drive.holdForInterruption();
    drive.handleHeard("wait, open the budget sheet instead");
    expect(drive.interruptHold).toBeNull();
    expect(sent).toEqual(["wait, open the budget sheet instead"]);
    expect(spoken.join(" ")).not.toMatch(/After that/);
  });

  it("does not take her own voice for an interruption", () => {
    speakingNow();
    (drive as unknown as { echoUntil: number }).echoUntil = Date.now() + 5000;
    drive.holdForInterruption();
    drive.handleHeard("Then I will read the summary.");
    expect(sent).toEqual([]);
  });

  it("waits for a yes while a confirmation is open instead of treating yes as a nod", () => {
    speakingNow();
    drive.state.pending = {
      command: "delete all the old invoices",
      reason: "it deletes files",
      at: Date.now(),
    };
    drive.holdForInterruption();
    drive.handleHeard("haan");
    expect(sent).toEqual(["delete all the old invoices"]);
  });
});

describe("speaking an answer while it is still being written", () => {
  const feed = (runId: string, texts: string[]) => {
    texts.forEach((text, i) => drive.speakStreamed(runId, text, i === texts.length - 1));
  };

  it("speaks each finished sentence once, in order, and the tail when the answer ends", () => {
    feed("r1", [
      "Hello th",
      "Hello there. How a",
      "Hello there. How are you? I am",
      "Hello there. How are you? I am fine, thanks",
    ]);
    expect(spoken).toEqual(["Hello there.", "How are you?", "I am fine, thanks"]);
  });

  const PIECES = [
    "Please ask Dr.",
    "Please ask Dr. Singh about the total of 3.",
    "Please ask Dr. Singh about the total of 3.5 million. Then call me",
    "Please ask Dr. Singh about the total of 3.5 million. Then call me back",
  ];

  it("does not cut inside a name or a number that arrives in pieces", () => {
    // Whole sentences: the short first clause is switched off for this case.
    preferences.setVoice({ fastFirstClause: false });
    try {
      feed("r2", PIECES);
    } finally {
      preferences.setVoice({ fastFirstClause: true });
    }
    expect(spoken).toEqual([
      "Please ask Dr. Singh about the total of 3.5 million.",
      "Then call me back",
    ]);
  });

  it("with the short first clause on, the cut never lands inside a name or a number either", () => {
    feed("r2b", PIECES);
    expect(spoken.join(" ")).toBe(
      "Please ask Dr. Singh about the total of 3.5 million. Then call me back",
    );
    expect(spoken.every((piece) => !/(^|\s)3\.?$/.test(piece) && !/^5\b/.test(piece))).toBe(true);
    expect(spoken.some((piece) => piece.startsWith("Please ask Dr. Singh"))).toBe(true);
  });

  it("starts over cleanly when the answer is rewritten from the start", () => {
    feed(
      "r3",
      ["First draft. Second", "Completely new answer. Next"].concat([
        "Completely new answer. Next bit",
      ]),
    );
    expect(spoken[0]).toBe("First draft.");
    // the new answer is spoken from its own first word, never from the middle of a word
    expect(spoken[1]).toBe("Completely new answer.");
    expect(spoken.join(" ")).not.toMatch(/\bw answer/);
  });

  it("holds the newest text while she is paused for a possible interruption, and says it afterwards", () => {
    (drive as unknown as { spokenText: string }).spokenText = "Something she was saying.";
    drive.state.speaking = true;
    drive.holdForInterruption();
    drive.speakStreamed("r4", "A new sentence arrives. And a tail", true);
    expect(spoken).toEqual([]); // held
    drive.handleHeard("hmm");
    expect(spoken.join(" ")).toMatch(/A new sentence arrives\./);
  });
});

describe("when the speech model was unsure of the words", () => {
  const unsure = () => {
    drive.lastHeardQuality = { avgLogprob: -1.7, languageProbability: 0.35, language: "en" };
  };

  it("goes straight on for a harmless request, however unsure she is: a wrong guess costs nothing", () => {
    unsure();
    drive.handleHeard("Friday open the calculator");
    expect(sent).toEqual(["open the calculator"]);
    expect(spoken.join(" ")).not.toMatch(/did you|yes or no/i);
  });

  it("reads back a doubtful, cautious order and goes ahead only on a yes", () => {
    autonomy.update({ approvalLevel: "full" });
    unsure();
    drive.handleHeard("Friday install the calculator");
    expect(sent).toEqual([]);
    expect(spoken).toEqual(["Did you mean “install the calculator”?"]);
    drive.lastHeardQuality = null;
    drive.handleHeard("yes");
    expect(sent).toEqual(["install the calculator"]);
    autonomy.update({ approvalLevel: "balanced" });
  });

  it("drops the words on a no and asks to hear it again", () => {
    autonomy.update({ approvalLevel: "full" });
    unsure();
    drive.handleHeard("Friday install the calculator");
    drive.lastHeardQuality = null;
    drive.handleHeard("no");
    expect(sent).toEqual([]);
    expect(spoken.join(" ")).toMatch(/say it again/i);
    autonomy.update({ approvalLevel: "balanced" });
  });

  it("asks one question, not two, for a doubtful consequential command, and its yes is the approval", () => {
    unsure();
    drive.handleHeard("Friday delete all the old invoices");
    expect(sent).toEqual([]); // nothing runs before a bound yes
    expect(drive.pendingHeard).toBeNull(); // no read-back first
    expect(drive.state.pending?.command).toBe("delete all the old invoices");
    expect(spoken).toEqual(["Should I delete all the old invoices?"]);
    drive.lastHeardQuality = null;
    drive.handleHeard("yes");
    expect(sent).toEqual(["delete all the old invoices"]);
    expect(spoken).toHaveLength(1);
  });

  it("never holds up a stop word", () => {
    unsure();
    drive.handleHeard("Friday stop");
    expect(cancelled).toBe(1);
  });
});
