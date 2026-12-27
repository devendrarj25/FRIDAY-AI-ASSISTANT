/**
 * Why the Live conversation is not running, in one table: the words of Google, of the main process and of the voice
 * router each lead to one reason, and every reason has a line for the screen and, where he can do something, one press.
 */
import { describe, expect, it } from "vitest";
import {
  classifyLiveFailure,
  liveCanRetryAlone,
  liveCooldownMs,
  liveLineFor,
  liveRepairFor,
  liveStatus,
  type LiveCode,
} from "../../src/lib/friday/voice-engine/live-status";

const TABLE: Array<[string, number, LiveCode]> = [
  // Google's own close words (the first two measured on its address with a wrong and with no key, 2026-12-26).
  ["API key not valid. Please pass a valid API key.", 1007, "key-refused"],
  ["Permission denied on the service.", 1008, "key-refused"],
  ["You exceeded your current quota, please check your plan", 1011, "quota-provider"],
  ["RESOURCE_EXHAUSTED", 1011, "quota-provider"],
  ["models/gemini-live-0 is not found for API version v1beta", 1008, "model-gone"],
  ["Request contains an invalid argument.", 1007, "model-gone"],
  ["", 1006, "dropped"],
  ["", 1008, "key-refused"],
  // The main process.
  ["no provider key is saved", 0, "no-key"],
  ["Keep speech on this PC is on", 0, "privacy"],
  ["the provider could not be reached", 0, "offline"],
  ["the engine did not answer in time", 0, "timeout"],
  ["no free live model is listed", 0, "no-free-model"],
  ["paid models are off", 0, "paid-off"],
  ["realtime speech runs in the installed desktop app", 0, "no-desktop"],
  // The voice router.
  ["cloud AI is switched off", 0, "cloud-off"],
  ["not on the allowed list", 0, "not-allowed"],
  ["daily quota used up or not set", 0, "quota-local"],
  ["audio minutes used up or not set", 0, "quota-local"],
  ["no network", 0, "offline"],
  // Auto mode.
  ["Stop everything is on", 0, "halted"],
  ["the microphone is muted", 0, "muted"],
  ["listening is paused", 0, "paused"],
  ["Live conversation is off", 0, "off"],
  ["the voice mode is not Cloud for every part", 0, "mode"],
];

describe("the reason of a Live conversation that does not run", () => {
  it.each(TABLE)("%s (%i) reads %s", (text, code, reason) => {
    expect(classifyLiveFailure({ code, text })).toBe(reason);
  });

  it("takes the reason the main process already named, and no made-up one", () => {
    expect(classifyLiveFailure({ code: 0, text: "x", why: "key-refused" })).toBe("key-refused");
    expect(classifyLiveFailure({ code: 0, text: "quota", why: "nonsense" })).toBe("quota-provider");
  });

  it("every reason has a short line, and a press unless nothing can be done", () => {
    const codes = [...new Set(TABLE.map((row) => row[2]))];
    for (const code of codes) {
      expect(liveLineFor(code).length, code).toBeGreaterThan(8);
      expect(liveLineFor(code).length, code).toBeLessThan(80);
      const repair = liveRepairFor(code);
      if (code !== "no-desktop") expect(repair.label, code).not.toBe("");
    }
    expect(liveRepairFor("no-key")).toEqual({ action: "add-key", label: "Add key" });
    expect(liveRepairFor("cloud-off").action).toBe("turn-on");
    expect(liveRepairFor("quota-provider").action).toBe("use-chain");
    expect(liveRepairFor("timeout").action).toBe("try-again");
  });

  it("says which engine and voice is live, and that it is connecting", () => {
    expect(liveStatus("live", "ok", { model: "gemini-live-1", voice: "Leda" })).toMatchObject({
      line: "Cloud live: Gemini Live, Leda",
      repair: { action: "test" },
    });
    expect(liveStatus("starting", "ok").line).toBe("Connecting to Gemini Live");
  });

  it("only a fault of the line is waited out, longer each time, at most ten minutes", () => {
    expect(
      ["offline", "timeout", "dropped", "quota-provider", "model-gone"].map((c) =>
        liveCanRetryAlone(c as LiveCode),
      ),
    ).toEqual([true, true, true, true, true]);
    expect(
      ["no-key", "privacy", "cloud-off", "muted"].map((c) => liveCanRetryAlone(c as LiveCode)),
    ).toEqual([false, false, false, false]);
    expect([1, 2, 3, 4, 5, 9].map(liveCooldownMs)).toEqual([
      60_000, 120_000, 240_000, 480_000, 600_000, 600_000,
    ]);
  });
});
