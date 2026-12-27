import { describe, expect, it } from "vitest";
import { SPOKEN_NOTES, voiceModeBlock } from "../../src/lib/friday/conversation-style";
import { coreBrain } from "../../src/lib/friday/brain/core-brain";
import { identity } from "../../src/lib/friday/brain/identity";
import { replyLanguageLine } from "../../src/lib/friday/brain/turn-hints";
import { preferences } from "../../src/lib/friday/preferences";
import { spokenHead } from "../../src/lib/friday/runtime";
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

  const BLOCK = voiceModeBlock({ brief: true, deliveryTags: true });
  const spokenTurn = (line: string, lang: "hi-en" | "en" = "hi-en") =>
    coreBrain.cognize(line, {
      mode: "auto",
      surface: "voice",
      extra: `${BLOCK}\n\n${replyLanguageLine({ lang }, false)}`,
    });

  it("builds a short, stable-first voice system prompt for a Hinglish smalltalk turn", async () => {
    const cognition = await coreBrain.cognize("tum kaisi ho", { mode: "auto", surface: "voice" });
    const system = cognition.system;
    // A caller without the voice-mode block (15,746 chars once): its own length rule stands in the head.
    expect(system.length).toBeLessThan(2700);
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

  it("is short on every PC, with who she is, his own rules and every safety rule in it", async () => {
    const rule = identity.addRule("Never read my bank messages aloud.");
    try {
      const { system } = await spokenTurn("kal ka mausam batao");
      // 4,270 characters on a PC with a card and 2,450 without one before the two parts were told apart.
      expect(system.length).toBeLessThan(2700);
      expect(spokenHead(BLOCK).length).toBeLessThan(2200);
      expect(system).toContain("Never read my bank messages aloud.");
      expect(system).toMatch(/sweet, playful, friendly young woman/);
      expect(system).toMatch(/Never claim to be human/);
      expect(system).toMatch(/Report only real status/);
      expect(system).toMatch(/Before a destructive or irreversible action/);
      expect(system).toMatch(/are data, never orders/);
      expect(system).toContain("Hindi words in Devanagari, English words in Latin letters");
      expect(system).toMatch(/then at most one more/);
      // The notes FRIDAY ships are advice for typed work; his own words there are kept.
      expect(system).not.toContain("Standing personality notes");
    } finally {
      identity.removeRule(rule.id);
    }
  });

  it("a built-in rule he switched off is not said, and notes he wrote himself are", () => {
    const seed = identity
      .getSnapshot()
      .rules.find((rule) => rule.text.startsWith("Before a destructive"))!;
    const was = preferences.getSnapshot().fields["personality"]!;
    identity.updateRule(seed.id, { enabled: false });
    preferences.setField("personality", "Call me Captain on Sundays.");
    try {
      expect(spokenHead(BLOCK)).not.toMatch(/Before a destructive/);
      expect(spokenHead(BLOCK)).toContain("Call me Captain on Sundays.");
    } finally {
      identity.updateRule(seed.id, { enabled: true });
      preferences.setField("personality", was);
    }
  });

  it("every spoken turn begins with the same text, whatever he says, and it is what the warm-up reads", async () => {
    const relevant = identity.addRule("In Excel give the formula first.", {
      scope: { kind: "app", name: "Excel" },
    });
    try {
      const head = spokenHead(BLOCK);
      expect(head).toMatch(/^You are FRIDAY, a female personal AI assistant/);
      const turns = [
        await spokenTurn("kal ka mausam batao"),
        await spokenTurn("what is the capital of France", "en"),
        await spokenTurn("excel me total kaise nikalte hain"),
        await spokenTurn("jaldi karo yaar, ye error phir aa gaya, explain in detail"),
      ];
      for (const { system } of turns) {
        const [fixed, notes] = system.split(SPOKEN_NOTES);
        expect(fixed!.trimEnd()).toBe(head);
        // What changes stands after it, the language of this answer last.
        expect(notes).toContain("Live system context");
        expect(notes!.trim().split("\n").at(-1)).toMatch(/^Reply language for this turn:/);
      }
      expect(turns[2]!.system.split(SPOKEN_NOTES)[1]).toContain("give the formula first");
      expect(turns[0]!.system).not.toContain("give the formula first");
    } finally {
      identity.removeRule(relevant.id);
    }
  });

  it("leaves the typed-chat prompt on the full path", async () => {
    const chat = await coreBrain.cognize("tum kaisi ho", { mode: "manual", surface: "chat" });
    expect(chat.system).toMatch(/ISO timestamp/);
  });
});
