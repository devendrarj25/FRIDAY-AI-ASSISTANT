import { describe, expect, it, vi } from "vitest";
import { voiceModeBlock } from "../../src/lib/friday/conversation-style";
import { coreBrain } from "../../src/lib/friday/brain/core-brain";
import { identity } from "../../src/lib/friday/brain/identity";
import { replyLanguageLine } from "../../src/lib/friday/brain/turn-hints";
import { pcModelPlan } from "../../src/lib/friday/pc-model-plan";
import { systemContextPrompt, type SystemContext } from "../../src/lib/friday/system-context";

const CTX: SystemContext = {
  iso: "2026-11-27T09:41:23.456Z",
  date: "27 November 2026",
  time: "09:41:23",
  timeMinute: "09:41",
  weekday: "Friday",
  timeZone: "Asia/Kolkata",
  utcOffset: "UTC+05:30",
  locale: "en-IN",
  online: true,
  platform: "Win32",
};

describe("voice system prompt stays lean", () => {
  it("keeps the clock to the minute and drops the ISO line for voice", () => {
    const lean = systemContextPrompt(CTX, { surface: "voice" });
    expect(lean).not.toMatch(/ISO timestamp|2026-11-27T|:23|\.456/);
    expect(lean).toContain("09:41");
    expect(lean.length).toBeLessThan(systemContextPrompt(CTX).length);
    // The typed-chat block is unchanged.
    expect(systemContextPrompt(CTX)).toContain("ISO timestamp: 2026-11-27T09:41:23.456Z");
  });

  it("builds a short, stable-first voice system prompt for a Hinglish smalltalk turn", async () => {
    const cognition = await coreBrain.cognize("tum kaisi ho", { mode: "auto", surface: "voice" });
    const system = cognition.system;
    // Measured 15,746 chars before the lean branch, 5,065 after it and 3,360 since the repeats went; about 10% of room.
    expect(system.length).toBeLessThan(3700);
    // "How are you" is no question about her registries.
    expect(system).not.toContain("live registries");
    expect(system).not.toMatch(/ISO timestamp/);
    expect(system).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect((system.match(/^Note:/gm) ?? []).length).toBeLessThanOrEqual(3);
    // One voice rule, not two overlapping brevity blocks.
    expect((system.match(/AUTO MODE — you are speaking out loud/g) ?? []).length).toBe(1);
    expect(system).toMatch(/speaking out loud/);
    // Stable text first, volatile (clock) later than the persona header.
    expect(system.indexOf("Live system context")).toBeGreaterThan(system.indexOf("You are "));
  });

  it("says the length rule once when the caller already added the voice-mode block", async () => {
    const block = voiceModeBlock({ deliveryTags: true });
    const cognition = await coreBrain.cognize("kal ka mausam batao", {
      mode: "auto",
      surface: "voice",
      extra: block,
    });
    const brevity = cognition.system.match(
      /at most 2 short spoken sentences|then at most one more/g,
    );
    expect(brevity?.length).toBe(1);
    expect(cognition.system).toContain("Voice mode (this reply is spoken).");
    expect(cognition.system).not.toMatch(/This turn was (SPOKEN|TYPED)/);
  });

  it("a PC that reads its prompt on the processor gets half of it, with every rule of his own still in it", async () => {
    const slow = vi.spyOn(pcModelPlan, "slowVoice").mockReturnValue(true);
    const rule = identity.addRule("Never read my bank messages aloud.");
    try {
      const turn = (clock: string) =>
        coreBrain.cognize(clock, {
          mode: "auto",
          surface: "voice",
          extra: `${voiceModeBlock({ brief: true })}\n\n${replyLanguageLine({ lang: "hi-en" }, false)}`,
        });
      const { system } = await turn("kal ka mausam batao");
      expect(system.length).toBeLessThan(2000);
      expect(system).toContain("Never read my bank messages aloud.");
      expect(system).toMatch(/Never claim to be human/);
      expect(system).toMatch(/Before a destructive or irreversible action/);
      expect(system).toContain("Hindi words in Devanagari, English words in Latin letters");
      expect(system).toMatch(/then at most one more/);
    } finally {
      identity.removeRule(rule.id);
      slow.mockRestore();
    }
  });

  it("two spoken turns begin with the same text, up to the line of the turn", async () => {
    const block = voiceModeBlock({ deliveryTags: true });
    const ask = async (line: string, lang: "hi-en" | "en") =>
      (
        await coreBrain.cognize(line, {
          mode: "auto",
          surface: "voice",
          extra: `${block}\n\n${replyLanguageLine({ lang }, false)}`,
        })
      ).system;
    const a = await ask("kal ka mausam batao", "hi-en");
    const b = await ask("what is the capital of France", "en");
    const cut = a.indexOf("Reply language for this turn");
    expect(cut).toBeGreaterThan(2000);
    expect(b.slice(0, cut)).toBe(a.slice(0, cut));
    // What changes every turn stands after it.
    expect(a.indexOf("Live system context")).toBeGreaterThan(cut);
  });

  it("leaves the typed-chat prompt on the full path", async () => {
    const chat = await coreBrain.cognize("tum kaisi ho", { mode: "manual", surface: "chat" });
    expect(chat.system).toMatch(/ISO timestamp/);
  });
});
