/**
 * The speech model downloading is progress, not a fault: the centre card, the Intent line, the heal budget and the
 * pin-mismatch wording must all say so (the owner's two screenshots: "Microphone unavailable" while the model
 * downloaded, then "do not match their pin ()" and "Needs you" after three tries).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  intentStatusLine,
  unavailableActionLine,
  voiceCueKey,
} from "../../src/lib/friday/use-friday-live";
import {
  classifyVoiceFault,
  emptyHealMemory,
  HEAL_CLASSES,
  planVoiceHeal,
} from "../../src/lib/friday/voice-heal";

const assistant = readFileSync(resolve(process.cwd(), "src/lib/friday/assistant-mode.ts"), "utf8");

describe("the card says what is really missing", () => {
  const cases = [
    { paused: true, micAvailable: true, earPreparing: true, action: "Microphone paused" },
    { paused: false, micAvailable: false, earPreparing: false, action: "Microphone unavailable" },
    { paused: false, micAvailable: false, earPreparing: true, action: "Microphone unavailable" },
    {
      paused: false,
      micAvailable: true,
      earPreparing: true,
      action: "Getting the speech model ready",
    },
    {
      paused: false,
      micAvailable: true,
      earPreparing: false,
      action: "Speech recognition not ready",
    },
  ];
  for (const c of cases) {
    it(`${JSON.stringify(c)}`, () => {
      expect(unavailableActionLine(c)).toBe(c.action);
      const intent = intentStatusLine({ voice: "unavailable", ...c, sttReason: "x" });
      if (c.action === "Getting the speech model ready")
        expect(intent).toBe("getting the speech model ready");
      if (c.action === "Microphone unavailable") expect(intent).toBe("microphone unavailable");
      if (c.action === "Speech recognition not ready")
        expect(intent).toContain("speech recognition not ready");
    });
  }

  it("the cue key carries the fact of a download, never its percent", () => {
    const base = { mode: "auto", voiceState: "ERROR", paused: false };
    const a = voiceCueKey({ ...base, download: { stage: "download", percent: 10 } as never });
    const b = voiceCueKey({ ...base, download: { stage: "download", percent: 80 } as never });
    const none = voiceCueKey(base);
    const done = voiceCueKey({ ...base, download: { stage: "ready" } });
    expect(a).toBe(b);
    expect(a).not.toBe(none);
    expect(done).toBe(none);
  });
});

describe("a download in progress spends no repair attempt", () => {
  it("startRecognition waits for the download instead of reporting a failure", () => {
    expect(assistant).toMatch(
      /if \(!ready && this\.earDownloading\(\)\) \{[\s\S]{0,600}this\.waitForEar\(\);[\s\S]{0,120}return;\s*\}\s*if \(!ready\) \{/,
    );
    // The waiting branch comes before the fault branch, so the fault branch is the only one that calls the heal.
    const wait = assistant.indexOf("this.earDownloading()) {");
    const fault = assistant.indexOf(
      'this.reportFailure(missing, "Local speech recognition not installed")',
    );
    expect(wait).toBeGreaterThan(0);
    expect(fault).toBeGreaterThan(wait);
    expect(assistant).toMatch(
      /private earDownloading\(\): boolean \{[\s\S]{0,160}"download"[\s\S]{0,60}"install"[\s\S]{0,60}"check"/,
    );
  });
});

describe("a pin mismatch is its own fault", () => {
  const text =
    "Speech model base did not download: the speech weights do not match their pin (wrongSize 1)";
  it("is classified, not folded into model-missing", () => {
    expect(classifyVoiceFault(text)).toBe("stt-pin-mismatch");
    expect(classifyVoiceFault("the weights failed their checksum")).toBe("stt-checksum");
    expect(HEAL_CLASSES).toContain("stt-pin-mismatch");
  });

  it("fetches once, then moves to the next engine, then asks the owner with its own line", () => {
    let memory = emptyHealMemory();
    const actions: string[] = [];
    let report: string | null = null;
    for (let i = 0; i < 4; i += 1) {
      const plan = planVoiceHeal({ fault: text, now: 1000 + i, memory, auto: true });
      memory = plan.memory;
      actions.push(plan.action);
      if (plan.report) report = plan.report;
    }
    expect(actions).toEqual(["download-stt", "next-stt-engine", "next-stt-engine", "needs-you"]);
    expect(report).toMatch(/do not match the expected version/);
  });
});

describe("the owner's own press is never refused for a spent budget", () => {
  it("a press gives the class a fresh budget; an automatic repair does not", () => {
    let memory = emptyHealMemory();
    for (let i = 0; i < 3; i += 1)
      memory = planVoiceHeal({
        fault: "stt-model-missing",
        now: 1000 + i,
        memory,
        auto: true,
        manual: true,
      }).memory;
    const spent = planVoiceHeal({
      fault: "stt-model-missing",
      now: 1010,
      memory,
      auto: true,
      manual: true,
    });
    expect(spent.action).toBe("needs-you");
    const pressed = planVoiceHeal({
      fault: "stt-model-missing",
      now: 1011,
      memory: spent.memory,
      auto: true,
      manual: true,
      press: true,
    });
    expect(pressed.action).toBe("download-stt");
    expect(pressed.retry).toBe(true);
  });
});

describe("the microphone check never opens a closed microphone", () => {
  it("returns the owner's switch instead of capturing", async () => {
    const { runMicPreflight } = await import("../../src/lib/friday/mic-preflight");
    let opened = 0;
    const result = await runMicPreflight({
      closedReason: () => "The microphone is muted. Unmute it to check.",
      getUserMedia: async () => {
        opened += 1;
        return { getAudioTracks: () => [] };
      },
    });
    expect(result.state).toBe("closed-by-owner");
    expect(opened).toBe(0);
    expect(result.retry).toBe(false);
  });
});
