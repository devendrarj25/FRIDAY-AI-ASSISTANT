/**
 * How she sounds and behaves in a talk: the conversation reaches the model, she greets from the
 * moment, narrates work in different words, ignores what is not for her, and keeps talking while
 * she works. Chat and Voice read the same code. Pure functions and wiring only: no microphone.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { decideAddressing, followUpFits } from "../../src/lib/friday/addressing";
import {
  contextualGreeting,
  resetSocialLines,
  scoreSocial,
  socialLine,
} from "../../src/lib/friday/conversation-style";
import { toolNarration } from "../../src/lib/friday/assistant-conduct";
import {
  NARRATION_MAX_LINES,
  createNarrator,
  holdLines,
  stepSubject,
  whileBusy,
} from "../../src/lib/friday/voice-session";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
const history = require_(path.join(root, "electron/chat-history.cjs"));

describe("the conversation reaches the model", () => {
  it("keeps the recent turns in order, bounded, and without the question being asked", () => {
    const rows = history.sanitiseHistory(
      [
        { role: "user", text: "open the report" },
        { role: "friday", text: "Opened it." },
        { role: "tool", text: "ignored" },
        { role: "user", text: "make it shorter" },
      ],
      "make it shorter",
    );
    expect(rows).toEqual([
      { role: "user", text: "open the report" },
      { role: "assistant", text: "Opened it." },
    ]);
  });

  it("bounds a long talk, keeps the newest, and flags sensitive lines for the kernel", () => {
    const long = Array.from({ length: 80 }, (_, i) => ({
      role: i % 2 ? "friday" : "user",
      text: `line ${i} ${"x".repeat(500)}`,
    }));
    const rows = history.sanitiseHistory(long, "next");
    expect(rows.length).toBeLessThanOrEqual(history.MAX_TURNS);
    expect(
      rows.reduce((n: number, r: { text: string }) => n + r.text.length, 0),
    ).toBeLessThanOrEqual(history.MAX_TOTAL);
    expect(rows.at(-1).text).toContain("line 79");
    expect(
      history.sanitiseHistory([{ role: "user", text: "my pin", sensitive: true }], "x")[0]
        .sensitive,
    ).toBe(true);
    expect(history.sanitiseHistory("nonsense")).toEqual([]);
  });

  it("is sent by the app, checked in the main process and used by the kernel for every model", () => {
    expect(read("src/lib/friday/brain-engine.ts")).toContain(
      "history: this.historyForModel(run.id)",
    );
    expect(read("electron/main.cjs")).toContain('require("./chat-history.cjs").sanitiseHistory');
    expect(read("kernel/main.py")).toContain("history=history");
    expect(read("kernel/router.py")).toContain("messages.extend(history_messages(history");
  });
});

describe("greetings come from the moment", () => {
  const ok = (text: string, lang: "en" | "hi" | "hinglish") =>
    expect(scoreSocial({ prompt: "hi", text, lang })).toEqual([]);

  it("names the part of the day, the gap and the address, in a short line", () => {
    const morning = contextualGreeting({ hour: 8, gapMin: 600, address: "sir" }, "en", 0) || "";
    expect(morning).toMatch(/morning/i);
    expect(morning).toContain("sir");
    ok(morning, "en");
    const late = contextualGreeting({ hour: 1, gapMin: 600 }, "en", 0) || "";
    expect(late).toMatch(/up|late/i);
  });

  it("does not say good morning in the middle of a talk", () => {
    const line = contextualGreeting({ hour: 9, gapMin: 2 }, "en", 0) || "";
    expect(line).not.toMatch(/morning/i);
    ok(line, "en");
  });

  it("answers how they sound, and picks up what they were last on", () => {
    expect(contextualGreeting({ hour: 22, gapMin: 30, feeling: "tired" }, "en", 0)).toMatch(
      /easy|push/i,
    );
    const topic = contextualGreeting({ hour: 15, gapMin: 90, topic: "the report" }, "en", 0) || "";
    expect(topic).toContain("the report");
    ok(topic, "en");
  });

  it("follows the language: Hinglish and Hindi", () => {
    const mix = contextualGreeting({ hour: 8, gapMin: 600 }, "hinglish", 0) || "";
    expect(mix).toMatch(/suprabhat|subah/i);
    ok(mix, "hinglish");
    const hi = contextualGreeting({ hour: 8, gapMin: 600 }, "hi", 0) || "";
    expect(hi).toMatch(/[ऀ-ॿ]/);
    ok(hi, "hi");
  });

  it("is not the same line every time", () => {
    resetSocialLines();
    const lines = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      lines.add(
        socialLine({
          kind: "greeting",
          prompt: "hello",
          salt: i,
          context: { hour: 9, gapMin: 700, address: "sir" },
        }).text,
      );
    }
    expect(lines.size).toBeGreaterThanOrEqual(4);
    resetSocialLines();
  });

  it("reaches Chat and Voice through one responder", () => {
    expect(read("src/lib/friday/brain-engine.ts")).toContain("social: this.momentForGreeting(");
    expect(read("src/lib/friday/brain/baseline-responder.ts")).toContain("session?.social");
  });
});

describe("what she says while work runs", () => {
  it("never says 'Opening it.' and names the real step in the step's own words", () => {
    expect(
      toolNarration({ nodeId: "execution.runners", state: "running", detail: "opening Chrome" }),
    ).toBe("opening Chrome");
    expect(stepSubject("opening Chrome")).toBe("Opening Chrome");
    expect(stepSubject("classify intent with a very odd internal id #4a")).toBe("");
    expect(read("src/lib/friday/assistant-conduct.ts")).not.toContain('"Opening it."');
  });

  it("starts with the usual first line, then different ones, never the same twice in a row", () => {
    let clock = 0;
    const narrator = createNarrator(() => clock);
    const seen: string[] = [];
    narrator.begin();
    for (let i = 0; i < 4; i += 1) {
      clock += 10_000;
      const line = narrator.say(i === 0 ? "first" : "later", {
        text: "open the report",
        elapsedMs: clock,
      });
      if (line) seen.push(line);
    }
    expect(seen[0]).toBe(holdLines("open the report").first);
    expect(new Set(seen).size).toBe(seen.length);
    clock += 10_000;
    expect(narrator.say("later", { text: "open the report", elapsedMs: clock })).toBe("");
  });

  it("is sparse: not twice inside a few seconds, and tool lines only once the work has taken a while", () => {
    let clock = 100_000;
    const narrator = createNarrator(() => clock);
    narrator.begin();
    expect(narrator.say("tool", { text: "x", detail: "opening Chrome", elapsedMs: 500 })).toBe("");
    const first = narrator.say("tool", {
      text: "open chrome",
      detail: "opening Chrome",
      elapsedMs: 5000,
    });
    expect(first).toMatch(/Opening Chrome/);
    clock += 2000;
    expect(narrator.say("later", { text: "x", elapsedMs: 9000 })).toBe("");
  });

  it("an acknowledgement spends from the same budget: remaining() and spend() (and the 8 s gap)", () => {
    let clock = 50_000;
    const narrator = createNarrator(() => clock);
    narrator.begin();
    expect(NARRATION_MAX_LINES).toBe(4);
    expect(narrator.remaining()).toBe(NARRATION_MAX_LINES);
    narrator.spend();
    expect(narrator.remaining()).toBe(NARRATION_MAX_LINES - 1);
    // The spent line counts as said: a hold line right after it waits for the minimum gap.
    clock += 2500;
    expect(narrator.say("first", { text: "open the report", elapsedMs: 2500 })).toBe("");
    expect(narrator.remaining()).toBe(NARRATION_MAX_LINES - 1);
    clock += 9000;
    expect(narrator.say("later", { text: "open the report", elapsedMs: 11_500 })).not.toBe("");
    expect(narrator.remaining()).toBe(NARRATION_MAX_LINES - 2);
    // It never goes below zero, and begin() gives the budget back.
    for (let i = 0; i < 10; i += 1) narrator.spend();
    expect(narrator.remaining()).toBe(0);
    clock += 60_000;
    expect(narrator.say("later", { text: "x", elapsedMs: 99_000 })).toBe("");
    narrator.begin();
    expect(narrator.remaining()).toBe(NARRATION_MAX_LINES);
  });

  it("speaks Hinglish to Hinglish", () => {
    const narrator = createNarrator(() => 1);
    narrator.begin();
    expect(narrator.say("first", { text: "kya kar rahi ho", elapsedMs: 3000 })).toBe(
      holdLines("kya kar rahi ho").first,
    );
  });

  it("is what Auto mode uses, with no fixed line left", () => {
    const mode = read("src/lib/friday/assistant-mode.ts");
    expect(mode).toContain("this.narrator.say(");
    expect(mode).not.toContain("this.speak(narration)");
    expect(mode).toContain('setTimeout(() => say("later"), 40000)');
  });
});

describe("she keeps talking while she works", () => {
  const work = (elapsedMs: number) => ({ task: "build the report", elapsedMs });

  it("answers a status question or small talk at once, and says the work goes on", () => {
    const status = whileBusy("kya kar rahi ho", work(9000));
    expect(status.kind).toBe("reply");
    const social = whileBusy("how are you", work(9000));
    expect(social).toMatchObject({ kind: "reply" });
    expect("line" in social && social.line).toMatch(/still running/i);
    expect(whileBusy("thank you", work(9000)).kind).toBe("reply");
    // "hello" while she works is a check that she is there: she says she is on it.
    const there = whileBusy("hello", work(9000));
    expect("line" in there && there.line).toMatch(/on it/i);
  });

  it("queues a new request that came while real work was running, and says so", () => {
    const decision = whileBusy("also check the calendar", work(9000), { queued: 0 });
    expect(decision.kind).toBe("queue");
    const other = whileBusy("also check the mail", work(9000), { queued: 1 });
    expect(other.kind === "queue" && other.line).not.toBe(
      decision.kind === "queue" && decision.line,
    );
  });

  it("stops and listens when the owner changes their mind, or the work only just began", () => {
    expect(whileBusy("stop, cancel that", work(9000)).kind).toBe("interrupt");
    expect(whileBusy("nahi nahi, chhodo", work(9000)).kind).toBe("interrupt");
    expect(whileBusy("also check the calendar", work(1000)).kind).toBe("interrupt");
  });

  it("does not queue without limit", () => {
    expect(whileBusy("one more thing", work(9000), { queued: 3 }).kind).toBe("reply");
  });

  it("is wired: queued requests run after the work and its answer, and a stop word clears them", () => {
    const mode = read("src/lib/friday/assistant-mode.ts");
    expect(mode).toContain("this.queuedCommands.push(command)");
    expect(mode).toContain("this.drainQueuedCommands()");
    const stop = mode.slice(mode.indexOf("stop word — cancelling speech"));
    expect(stop.slice(0, 400)).toContain("this.queuedCommands = []");
  });
});

describe("what is not for her stays unheard", () => {
  const open = {
    followUpOpen: true,
    lastSpoken: "Opened the report.",
    recentWork: "open the report",
  };

  it("ignores talk about what somebody else said or will do", () => {
    expect(followUpFits({ text: "he said that tomorrow we will go to the market" }).fits).toBe(
      false,
    );
    expect(followUpFits({ text: "usne bola ki kal mausam kharab rahega" }).fits).toBe(false);
    expect(followUpFits({ text: "main kal chrome kholunga aur dekhunga" }).fits).toBe(false);
    expect(
      followUpFits({ text: "the match was great yesterday and everybody was cheering loudly" })
        .fits,
    ).toBe(false);
  });

  it("still hears an answer, a correction, a request and the same topic", () => {
    expect(followUpFits({ text: "haan", ...open }).fits).toBe(true);
    expect(followUpFits({ text: "no no, I meant the other one", ...open }).fits).toBe(true);
    expect(followUpFits({ text: "now open the calendar please", ...open }).fits).toBe(true);
    expect(followUpFits({ text: "make the report shorter", ...open }).fits).toBe(true);
    expect(
      followUpFits({
        text: "mujhe table chahiye",
        lastSpoken: "Kya aap table chahte hain?",
      }).fits,
    ).toBe(true);
  });

  it("does not let a follow-up window turn room talk into a task", () => {
    const heard = decideAddressing({
      text: "he said that tomorrow we will go to the market",
      mode: "conversation",
      ...open,
    });
    expect(heard).toMatchObject({ answer: false, tools: false, tag: "ambient" });
    const asked = decideAddressing({
      text: "ok now open the calendar",
      mode: "conversation",
      ...open,
    });
    expect(asked).toMatchObject({ answer: true, tools: true, reason: "follow-up" });
    // Her name always counts.
    expect(
      decideAddressing({ text: "friday, he said hello to you", mode: "conversation" }).answer,
    ).toBe(true);
  });

  describe("short owner speech inside the window is for her (owner run of 2026-12-20)", () => {
    // Her last line had no question in it: the window must still take a short reply to her.
    const window = { followUpOpen: true, lastSpoken: "Steady.", mode: "conversation" as const };

    it("answers social, second-person and short lines in English, Hinglish and Hindi", () => {
      for (const text of [
        "i love you",
        "thank you so much",
        "tum kaisi ho",
        "acha suno",
        "love you yaar",
        "तुम बहुत अच्छी हो",
        "aur batao",
        "how are you",
        "mujhe tumse baat karni hai",
        "you are funny",
      ]) {
        const heard = decideAddressing({ text, ...window });
        expect(heard, text).toMatchObject({ tag: "addressed", answer: true, reason: "follow-up" });
      }
      expect(followUpFits({ text: "i love you", lastSpoken: "Steady." }).reason).toBe("social");
      expect(followUpFits({ text: "you are funny", lastSpoken: "Steady." }).reason).toBe(
        "second-person",
      );
      expect(followUpFits({ text: "lights dim", lastSpoken: "Steady." }).reason).toBe(
        "short-in-window",
      );
    });

    it("still keeps other conversations, stories and long talk ambient", () => {
      for (const text of [
        "he said that tomorrow we will go to the market",
        "usne bola ki kal mausam kharab rahega",
        "main kal chrome kholunga aur dekhunga",
        "hey alex pass the salt",
        "mummy khana de do",
        "the match was great yesterday and everybody was cheering loudly at the stadium tonight",
        "she was late again",
        "ok bye mom talk to you later",
        "bhai tum kab aaoge",
      ]) {
        const heard = decideAddressing({ text, ...window });
        expect(heard, text).toMatchObject({ answer: false, tools: false, tag: "ambient" });
      }
    });

    it("her own voice coming back is still hers, a dismissal still closes, name-only mode still needs the name", () => {
      const echo = decideAddressing({
        text: "Steady",
        ...window,
        recentlySpeaking: true,
      });
      expect(echo.tag).toBe("self");
      expect(decideAddressing({ text: "rehne do", ...window }).closeFollowUp).toBe(true);
      expect(decideAddressing({ text: "i love you", ...window, mode: "name-only" }).answer).toBe(
        false,
      );
      // A weekday is never her name, in the window or not.
      expect(decideAddressing({ text: "see you on friday", ...window }).answer).toBe(false);
    });

    it("a question she asked does not turn someone else's goodbye into a reply; an order naming them is hers", () => {
      const asked = { followUpOpen: true, lastSpoken: "Haan?", lastReply: "Haan?" };
      expect(decideAddressing({ text: "ok bye mom talk to you later", ...asked }).answer).toBe(
        false,
      );
      expect(decideAddressing({ text: "call mom on whatsapp", ...asked }).answer).toBe(true);
    });

    it("a person who is the object of an order to her is not spoken to; a person spoken to is", () => {
      for (const lastSpoken of ["Haan?", "Done, the file is saved."]) {
        const open = { followUpOpen: true, lastSpoken, mode: "conversation" as const };
        for (const text of ["send it to mom", "remind me to call dad at 5", "maa ko yaad dilana"]) {
          expect(decideAddressing({ text, ...open }).answer, `${lastSpoken} / ${text}`).toBe(true);
        }
        for (const text of ["haan maa aa raha hoon", "beta khana kha lo", "bhai tum kab aaoge"]) {
          expect(decideAddressing({ text, ...open }), `${lastSpoken} / ${text}`).toMatchObject({
            answer: false,
            tools: false,
          });
        }
      }
    });

    it("after a name-only wake the next line is the command, unless it is said to somebody else", () => {
      const waiting = { awaitingCommand: true, lastSpoken: "Haan?", mode: "name-only" as const };
      for (const text of ["aaj mausam kaisa hai", "mom ko call karo", "call mom on whatsapp"]) {
        expect(decideAddressing({ text, ...waiting }), text).toMatchObject({
          answer: true,
          reason: "after-wake",
        });
      }
      for (const text of ["mummy khana de do", "haan maa aa raha hoon", "beta khana kha lo"]) {
        expect(decideAddressing({ text, ...waiting }), text).toMatchObject({
          answer: false,
          tools: false,
        });
      }
    });

    it("a partial-transcript wake counts for its final only after the weekday and other-person checks", () => {
      expect(
        decideAddressing({ text: "aaj ka mausam kaisa hai", partialWake: true, mode: "name-only" }),
      ).toMatchObject({ answer: true, reason: "wake-word-partial" });
      for (const text of ["friday ko meeting hai", "hey alex pass the salt"]) {
        expect(decideAddressing({ text, partialWake: true }), text).toMatchObject({
          answer: false,
          tools: false,
        });
      }
      // The live wake scorer (not a partial) keeps its old precedence.
      expect(decideAddressing({ text: "aaj ka mausam", wakeHeard: true }).reason).toBe(
        "wake-word-heard",
      );
    });

    it("reads her whole last reply for a question, not only the last sentence she sounded", () => {
      const asked = decideAddressing({
        text: "the blue one in the middle row",
        followUpOpen: true,
        lastSpoken: "One moment.",
        lastReply: "I found three files. Which one should I open?",
      });
      expect(asked).toMatchObject({ answer: true, reason: "follow-up" });
    });
  });
});

describe("the persona is the same for every model", () => {
  it("is seeded into the identity every model reads, in Chat and in Voice", () => {
    const identity = read("src/lib/friday/brain/identity.ts");
    expect(identity).toContain("one continuous conversation");
    expect(identity).toContain("Greet differently each time");
    expect(identity).toContain("never the same sentence twice");
    expect(identity).toContain("Stay quiet.");
    // The kernel always leads with the persona whichever model answers.
    expect(read("kernel/router.py")).toContain("friday_persona()");
  });
});

describe("the day of the week is not her name", () => {
  const not = (text: string) => decideAddressing({ text, wakeWord: "friday" });

  it("lets a sentence about the day pass", () => {
    for (const line of [
      "thank god it's friday",
      "today is friday",
      "it is friday already",
      "happy friday everyone",
      "friday's report is ready",
      "TGIF friday plans anyone",
      "see you on friday",
      "friday evening we are going out",
    ])
      expect(not(line), line).toMatchObject({ answer: false, reason: "weekday" });
  });

  it("still answers when she is called by name", () => {
    for (const line of [
      "Friday what is the weather",
      "hey friday it's late, set an alarm",
      "friday ji chrome kholo",
      "ok friday open the calculator",
      "friday, remind me about the invoice",
    ])
      expect(not(line), line).toMatchObject({ tag: "addressed", answer: true });
  });
});

describe("a wake word heard live addresses the next line", () => {
  it("counts a line with no name as addressed to her, even when the owner wants the name every time", () => {
    const line = "weather kaisa hai aaj";
    const without = decideAddressing({ text: line, mode: "name-only", wakeWord: "friday" });
    expect(without.answer).toBe(false);
    const heard = decideAddressing({
      text: line,
      mode: "name-only",
      wakeWord: "friday",
      wakeHeard: true,
    });
    expect(heard).toMatchObject({
      tag: "addressed",
      answer: true,
      tools: true,
      reason: "wake-word-heard",
    });
  });

  it("never lets a live wake pass her own echo, a dismissal or an empty line", () => {
    const echo = decideAddressing({
      text: "the report is ready",
      wakeWord: "friday",
      wakeHeard: true,
      recentlySpeaking: true,
      lastSpoken: "the report is ready",
    });
    expect(echo.tag).toBe("self");
    expect(decideAddressing({ text: "", wakeWord: "friday", wakeHeard: true }).answer).toBe(false);
    expect(
      decideAddressing({ text: "never mind", wakeWord: "friday", wakeHeard: true }).answer,
    ).toBe(false);
  });

  it("is spent by the first accepted line and expires", () => {
    const mode = readFileSync("src/lib/friday/assistant-mode.ts", "utf8");
    expect(mode).toContain("wakeHeard: Date.now() - this.liveWakeAt < LIVE_WAKE_MS");
    expect(mode).toContain("if (accepted) this.liveWakeAt = 0;");
    expect(mode).toMatch(/this\.liveWakeAt = Date\.now\(\);\s*this\.setAwake\(\)/);
  });
});
