/**
 * The live Auto-mode listening loop asks for the cloud ear by the owner's ear mode, per utterance. Auto and Local stay
 * on this PC, Cloud and Hybrid request the cloud ear only when privacy mode is off and only once FRIDAY is being
 * addressed (wake word in the audio, hands-free, or a live conversation), and early reads, the mic test and the wake
 * probe never ask. The main process still applies the cloud gate, so this flag only requests.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { earLocalOnly } from "../../src/lib/friday/voice-engine/voice-mode";

const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const addressed = { wakeHeard: true };
const idle = {};

describe("earLocalOnly (pure)", () => {
  it("Auto, Local and a missing mode never ask for the cloud ear", () => {
    for (const earMode of ["auto", "local", undefined, "nonsense"]) {
      for (const facts of [idle, addressed, { handsFree: true }, { start: true }])
        expect(earLocalOnly({ earMode }, facts), `${earMode}`).toBe(true);
    }
  });

  it("Cloud and Hybrid ask once she is addressed, and not before", () => {
    for (const earMode of ["cloud", "hybrid"]) {
      expect(earLocalOnly({ earMode }, idle)).toBe(true);
      expect(earLocalOnly({ earMode }, addressed)).toBe(false);
      expect(earLocalOnly({ earMode }, { handsFree: true })).toBe(false);
      expect(earLocalOnly({ earMode }, { conversationOpen: true })).toBe(false);
    }
  });

  it("the start check may offer the cloud ear when this PC has none, whatever else is true", () => {
    expect(earLocalOnly({ earMode: "cloud" }, { start: true })).toBe(false);
    expect(earLocalOnly({ earMode: "hybrid" }, { start: true })).toBe(false);
  });

  it("privacy mode and a speculative read are local in every mode", () => {
    for (const earMode of ["cloud", "hybrid"]) {
      expect(earLocalOnly({ earMode, privacyMode: true }, { ...addressed, start: true })).toBe(
        true,
      );
      expect(earLocalOnly({ earMode }, { ...addressed, speculative: true })).toBe(true);
    }
  });

  it("a follow-up to a sensitive turn or reply stays on this PC in every mode", () => {
    for (const earMode of ["cloud", "hybrid"]) {
      for (const open of [
        { conversationOpen: true },
        addressed,
        { handsFree: true },
        { start: true },
      ])
        expect(earLocalOnly({ earMode }, { ...open, sensitive: true }), earMode).toBe(true);
      expect(earLocalOnly({ earMode }, { conversationOpen: true, sensitive: false })).toBe(false);
    }
  });

  it("an install saved before the ear and speaker modes were split reads the older single word", () => {
    expect(earLocalOnly({ engineMode: "cloud" }, addressed)).toBe(false);
    expect(earLocalOnly({ engineMode: "local" }, addressed)).toBe(true);
    expect(earLocalOnly({ engineMode: "cloud", earMode: "local" }, addressed)).toBe(true);
    expect(earLocalOnly(null, addressed)).toBe(true);
  });
});

describe("the live caller", () => {
  const assistant = read("src/lib/friday/assistant-mode.ts");
  const dictation = read("src/lib/friday/voice-stt.ts");
  const start = assistant.slice(
    assistant.indexOf("private startDesktopDictation()"),
    assistant.indexOf("this.dictation = dictation;"),
  );

  it("startDesktopDictation no longer hard-codes localOnly and asks the mode per utterance", () => {
    expect(start).not.toMatch(/\blocalOnly: true,\n\s+silenceMs/);
    // While the streaming cloud ear has this very sentence, the clip is read here only when this PC's ear can.
    expect(start).toMatch(
      /localOnly: \(ctx\) =>\s+\(this\.earStreamsThis\(\) && this\.state\.stt\.engine === "faster-whisper"\) \|\|\s+earLocalOnly\(preferences\.getSnapshot\(\)\.voice/,
    );
    expect(start).toMatch(/handsFree: this\.state\.handsFree/);
    expect(start).toMatch(/conversationOpen: this\.conversationOpenForEar\(\)/);
    expect(start).toMatch(/sensitive: this\.turnSensitive \|\| this\.replySensitive/);
  });

  it("the mic test, the wake probe and the prewarm stay local", () => {
    const rest = assistant.replace(start, "");
    expect(rest).toMatch(/localOnly: true,/);
    expect(assistant).toContain("sttStatus(false, true, true)");
    expect(read("src/lib/friday/voice-prewarm.ts")).toMatch(/localOnly: true,/);
  });

  it("an early read is always local and a turn the cloud may hear adopts no local guess", () => {
    expect(dictation).toMatch(/localOnly: true,\n\s+provisional: true,/);
    expect(dictation).toMatch(
      /if \(this\.cloudMayHear\(\{ wakeDetected: this\.earlyWake\?\.detected === true \}\)\) return;/,
    );
    expect(dictation).toMatch(/if \(cloudHears\) provisional\?\.cancel\(\);/);
    expect(dictation).toMatch(/provisional && !cloudHears \? await provisional\.take\(\) : null/);
    expect(dictation).toMatch(
      /typeof this\.options\.localOnly === "function" && !this\.localOnlyFor\(ctx\)/,
    );
  });

  it("the early-read signature ignores the flag, so a local read is still adopted when the turn stays local", () => {
    const fields = dictation.slice(
      dictation.indexOf("private decodeFields()"),
      dictation.indexOf("/** Whether this request is local-only"),
    );
    expect(fields).not.toMatch(/localOnly/);
  });
});
