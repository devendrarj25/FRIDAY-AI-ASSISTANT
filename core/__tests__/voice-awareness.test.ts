/**
 * Friday can answer about her own ears and voices: the Brain's turn carries one small read-only block built from the
 * engine registry and the caches that already exist, only for a question about them. No probe, no key, no network.
 */
import { voiceModeBlock } from "../../src/lib/friday/conversation-style";
import { spokenHead } from "../../src/lib/friday/runtime";
import { describe, expect, it } from "vitest";
import {
  formatVoiceExtra,
  formatVoiceInventory,
  type VoiceAwarenessFacts,
} from "../../src/lib/friday/voice-awareness";
import {
  observeVoiceEngines,
  shouldAttachVoiceExtra,
} from "../../src/lib/friday/brain/voice-observe";
import { turnAwarenessExtra } from "../../src/lib/friday/turn-awareness";
import { readSystemContext, systemContextPrompt } from "../../src/lib/friday/system-context";

const facts = (over: Partial<VoiceAwarenessFacts> = {}): VoiceAwarenessFacts => ({
  installed: new Set(["hindi-ear", "shruti-ear", "supertonic-3"]),
  packageReady: new Set(["moonshine-en"]),
  hearingNow: "faster-whisper base",
  cloudEnabled: false,
  allowedProviders: [],
  privacyMode: false,
  earPicks: {},
  speakingPick: "auto",
  ...over,
});

describe("which prompts carry the voice block", () => {
  it("attaches for a question about her own ears, voices and engines, in Hindi, Hinglish and English", () => {
    for (const prompt of [
      "Friday, kaun sa ear mujhe sun raha hai?",
      "Sarvam connected hai?",
      "Kokoro kyun nahi bol raha?",
      "which speech engine are you using",
      "is the cloud voice on",
      "what is my voice stack",
      "is windows speech used",
      "stt aur tts kya hai",
    ]) {
      expect(shouldAttachVoiceExtra(prompt), prompt).toBe(true);
    }
  });

  it("stays out of every other prompt", () => {
    for (const prompt of [
      "",
      "open notepad",
      "what is the weather today",
      "kal ka mausam batao",
      "summarise this page",
      "write a poem about the sea",
    ]) {
      expect(shouldAttachVoiceExtra(prompt), prompt).toBe(false);
    }
  });

  it("rides along on a typed, voice and phone turn only when the prompt asks", () => {
    for (const kind of ["typed", "voice", "phone"] as const) {
      const asked = turnAwarenessExtra("kaun sa ear sun raha hai", { kind });
      expect(asked, kind).toContain("VOICE ENGINES");
      expect(turnAwarenessExtra("open notepad", { kind }), kind).not.toContain("VOICE ENGINES");
    }
  });
});

describe("what the block says", () => {
  it("names the ears that are ready, the own ears the worker reads by itself, and the ones to download first", () => {
    const text = formatVoiceInventory(facts());
    expect(text).toContain("read-only data");
    expect(text).toContain("Listening now: faster-whisper base.");
    expect(text).toMatch(/Ears ready, in the benchmarked default order: .*Ear Hindi/);
    expect(text).toMatch(/read automatically for their own language when installed.*: .*Ear Swift/);
    expect(text).not.toMatch(/manual pick only|never the automatic/);
    expect(text).toMatch(/Ears to download first: .*Ear English/);
    expect(text).toMatch(/Voices on this PC: .*FRIDAY Voice/);
  });

  it("names the online lanes and says Cloud voice is off, without any key", () => {
    const text = formatVoiceInventory(facts());
    expect(text).toContain("Cloud voice is off; allowed: none");
    const ears = /both firewalls\): ([^;]*); listed but not connected: ([^.]*)\./.exec(text)!;
    expect(ears[1]!.split(", ").sort()).toEqual([
      "gemini",
      "groq",
      "openai",
      "openrouter",
      "sarvam",
    ]);
    expect(ears[2]).toContain("deepgram");
    expect(text).toMatch(/Online voices: .*edge.*sarvam/);
    expect(text).toContain("needs the owner's own key and both firewalls");
    expect(text).not.toMatch(/api[-_ ]?key\s*[:=]/i);
    const on = formatVoiceInventory(
      facts({ cloudEnabled: true, allowedProviders: ["sarvam"], privacyMode: true }),
    );
    expect(on).toContain("Cloud voice is on; allowed: sarvam");
    expect(on).toContain("privacy mode keeps it off");
  });

  it("says Windows speech may use the online service and that Kokoro does not work yet", () => {
    const text = formatVoiceInventory(facts());
    expect(text).toMatch(
      /Windows speech is the last-resort ear and may use Microsoft's online service/,
    );
    expect(text).toMatch(
      /Kokoro does not work yet: no working runner and no in-app install path; FRIDAY Voice speaks instead/,
    );
  });

  it("says the cloud realtime voice is a separate chat without tools or memory", () => {
    expect(formatVoiceInventory(facts())).toMatch(
      /cloud realtime voice .* separate chat: it has no tools, no memory and no approvals/,
    );
  });

  it("says the Live conversation is off by default, free-proven or paid only, filtered, safe tools only and closes on mute", () => {
    expect(formatVoiceInventory(facts())).toMatch(
      /Live conversation \(Settings, Voice, off by default\) .*proves free .*sensitive lines removed, may run only the safe tools that are on, through the one tool gate \(a write or exec action waits for a normal turn and the owner's yes\), and closes on mute, pause, Stop everything, leaving Auto or a privacy change/,
    );
  });

  it("claims nothing about the disk when the model store was not read", () => {
    const text = formatVoiceInventory(facts({ installed: null }));
    expect(text).toMatch(/Ears whose files were not checked yet/);
    expect(text).not.toMatch(/Ears ready, in the benchmarked default order: .*Ear Hindi/);
  });

  it("lists the manual picks the owner made", () => {
    const text = formatVoiceInventory(
      facts({ earPicks: { hi: "shruti-ear", en: "auto" }, speakingPick: "sapi" }),
    );
    expect(text).toContain("Manual ear picks: hi: shruti-ear.");
    expect(text).toContain("Manual voice pick: sapi.");
  });

  it("is a read-only observation that reads the live caches without throwing", () => {
    const observation = observeVoiceEngines();
    expect(observation).toMatchObject({ readOnly: true, spawned: false });
    expect(formatVoiceExtra()).toContain("VOICE ENGINES");
  });
});

describe("the spoken turn is not told it has no tools", () => {
  it("knows web results only from what FRIDAY attached, and asks before a destructive action as in chat", () => {
    const prompt = `${spokenHead(voiceModeBlock({ brief: true }))}\n${systemContextPrompt(
      { ...readSystemContext(), online: true },
      { surface: "voice" },
    )}`;
    expect(prompt).not.toMatch(/no web or browser tool|do not have a web/i);
    // What the web said stands in the notes; without them she says that she has not looked, and asks before harm.
    expect(prompt).toMatch(/News, weather, prices and scores only from the notes/);
    expect(prompt).toMatch(/What you have not looked up, say so/);
    expect(prompt).toMatch(/Before a destructive or irreversible action/);
  });
});
