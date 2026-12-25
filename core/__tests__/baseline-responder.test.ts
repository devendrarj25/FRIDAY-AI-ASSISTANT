import { describe, expect, it } from "vitest";
import {
  baselineRespond,
  capabilitySummary,
  clockElsewhere,
  convert,
  evaluateMath,
  handoffMessage,
  saidInWords,
} from "../../src/lib/friday/brain/baseline-responder";

describe("FRIDAY baseline brain", () => {
  it("answers a greeting instantly, with no model involved and no publisher nickname", () => {
    const reply = baselineRespond("hello");
    expect(reply.handled).toBe(true);
    expect(reply.kind).toBe("greeting");
    expect(reply.text.length).toBeGreaterThan(0);
    expect(reply.text).not.toMatch(/\bDevendra\b|\bMeena\b|\bDev\b/);
  });

  it("knows who she is and answers capability questions from live registries first", () => {
    expect(baselineRespond("who are you").kind).toBe("identity");
    const abilities = baselineRespond("what can you do");
    expect(abilities.handled).toBe(true);
    expect(abilities.text).toMatch(/capability matrix/i);
    expect(abilities.text).toMatch(/model registry/i);
    expect(abilities.text).not.toMatch(/without any AI model/i);
    const smart = baselineRespond("how smart are you right now");
    expect(smart.handled).toBe(true);
    expect(smart.text).toMatch(/capability matrix/i);
  });

  it("keeps capabilitySummary as the honest fallback when live registries cannot answer", () => {
    expect(capabilitySummary()).toMatch(/without any AI model/i);
  });

  it("computes deterministic maths without eval", () => {
    expect(evaluateMath("2+2*3")).toBe(8);
    expect(evaluateMath("(4+6)/5")).toBe(2);
    expect(evaluateMath("2^10")).toBe(1024);
    expect(evaluateMath("hello")).toBeNull();
    expect(baselineRespond("what is 12*12").kind).toBe("math");
  });

  it("converts real units and temperatures", () => {
    expect(convert("10 km to miles")).toMatch(/6\.2137/);
    expect(convert("100 c to f")).toMatch(/212/);
    expect(convert("write me a poem")).toBeNull();
  });

  it("answers date and time from the real clock", () => {
    expect(baselineRespond("what is the time").kind).toBe("datetime");
  });

  it("answers the clock only when the whole line asks for it", () => {
    for (const line of [
      "what is the time",
      "what time is it",
      "what's the date today",
      "which day is it today",
      "abhi kitne baje hain",
      "aaj kya din hai",
      "aaj ki date kya hai",
      "आज कौन सा दिन है",
      "अभी कितने बजे हैं",
      "Friday, what time is it?",
    ])
      expect(baselineRespond(line).kind, line).toBe("datetime");
    for (const line of [
      "weather today in Pune",
      "aaj ka mausam",
      "aaj ki khabar sunao",
      "today's news headlines",
      "sunset time in Mumbai",
      "what time does the sun set today",
      "which apps crashed today",
      "files modified today",
      "what happened on this day in history",
      "run time of video clip.mp4",
      "I had a bad day at work",
    ])
      expect(baselineRespond(line).kind, line).not.toBe("datetime");
  });

  it("gives another city's own clock, or leaves it to the tools when it does not know the city", () => {
    const at = Date.UTC(2026, 0, 15, 12, 0);
    expect(clockElsewhere("time in Tokyo", at)).toMatch(
      /^In Tokyo it's .*(?:9|21):00.*\(Asia\/Tokyo\)/,
    );
    expect(clockElsewhere("London me kitne baje hain", at)).toMatch(/Europe\/London/);
    expect(clockElsewhere("time in Rampur Khas", at)).toBeNull();
    expect(baselineRespond("time in Rampur Khas").kind).not.toBe("datetime");
  });

  it("leaves timers, stopwatches, reminders and settings to the toolkits that really do them", () => {
    for (const line of [
      "start the stopwatch",
      "start a pomodoro",
      "remind me tomorrow at 9 to call mom",
      "kal subah 9 baje yaad dilana ki doctor ko call karna hai",
      "wake me up at 6 am",
      "open bluetooth settings",
    ])
      expect(baselineRespond(line).handled, line).toBe(false);
    // Asking what was said before is still a memory question.
    expect(baselineRespond("remind me what I told you about the car").kind).toBe("knowledge");
  });

  it("never hands a sentence to a shell because it starts like a command", () => {
    for (const line of [
      "C:\\work ka backup D:\\backup me lo",
      'copy "hello team" to the clipboard',
      "move a.pdf to D:\\docs",
      "net nahi chal raha",
      "make subtitles for lecture.mp4",
      "git status dikhao",
    ]) {
      expect(saidInWords(line), line).toBe(true);
      expect(baselineRespond(line).action?.tool ?? "", line).not.toMatch(/^shell\./);
    }
    for (const line of ["git status", "npm test", "copy a.txt b.txt", "run dir in cmd"])
      expect(saidInWords(line), line).toBe(false);
    expect(baselineRespond("git status").action?.tool).toBe("shell.cmd");
  });

  it("recognises a direct command as a real tool action", () => {
    const reply = baselineRespond("open Notepad");
    expect(reply.handled).toBe(true);
    expect(reply.action?.tool).toBe("app.launch");
    expect(reply.action?.args).toMatchObject({ target: "Notepad" });
  });

  it("hands open-ended work off instead of faking an answer", () => {
    expect(baselineRespond("write me an essay about the monsoon").handled).toBe(false);
    expect(baselineRespond("explain how closures work").handled).toBe(false);
  });

  it("gives an honest, actionable handoff when no model is reachable", () => {
    const message = handoffMessage("Unavailable: • free model — model not available");
    expect(message).toMatch(/needs a connected AI model/i);
    expect(message).toMatch(/Models|Ollama/);
  });
});
