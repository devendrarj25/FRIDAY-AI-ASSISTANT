/**
 * The ear is its own fact beside the microphone: one typed `EarView`, one `listeningStatus` for every surface, one
 * vocabulary in three languages, a ladder that never invents a transcript, and a heal budget that counts only
 * finished, failed attempts. All pure: fake clocks, no devices.
 */
import { describe, expect, it } from "vitest";
import { earCauseOf, deriveEarView } from "../../src/lib/friday/ear-status";
import { EAR_LINES, earLine, type EarLang } from "../../src/lib/friday/ear-lines";
import {
  EAR_SIZE_ORDER,
  earLadder,
  installedEarSizes,
  nearestInstalled,
  pickEarRung,
  wakeOnlyCapability,
  type LadderInput,
} from "../../src/lib/friday/ear-ladder";
import {
  countsAsFailedAttempt,
  createProgressMarker,
  slowProbeAllowed,
  slowProbeDelayMs,
} from "../../src/lib/friday/ear-recovery";
import { announceStep, listeningStatus } from "../../src/lib/friday/voice-health";
import { listeningFromKey, listeningKey, trayTooltip } from "../../src/lib/friday/listening-view";
import {
  EAR_PREPARING,
  earCanHear,
  earIsComing,
  type EarView,
} from "../../src/lib/friday/voice-state";
import { awaitSttWarm, type SttStatus } from "../../src/lib/friday/voice-stt";
import { unavailableActionLine, intentStatusLine } from "../../src/lib/friday/use-friday-live";

const ready: EarView = { ...EAR_PREPARING, state: "ready" };
const base = {
  active: true,
  paused: false,
  muted: false,
  stopped: false,
  micAvailable: true,
  ear: ready,
};

describe("deriveEarView", () => {
  it("names a missing model as an ear that is coming or missing, never as a broken microphone", () => {
    expect(earCauseOf("The speech model is not verified yet")).toBe("ear-missing");
    expect(earCauseOf("speech model fetch failed ENOTFOUND")).toBe("ear-offline");
    expect(earCauseOf("checksum mismatch for model.bin")).toBe("ear-checksum");
  });

  it("reads a download as downloading with its percent, a check as verifying, loading as preparing", () => {
    const dl = deriveEarView({ ready: false, download: { stage: "download", percent: 41.6 } });
    expect(dl).toMatchObject({ state: "downloading", percent: 42, cause: "ear-downloading" });
    expect(deriveEarView({ ready: false, download: { stage: "check", percent: null } }).state).toBe(
      "verifying",
    );
    expect(
      deriveEarView({ ready: false, loading: { stage: "model", elapsedMs: 5000 } }).state,
    ).toBe("preparing");
  });

  it("an open crash hold is unavailable with a countdown, and ends with the clock", () => {
    const held = deriveEarView({ ready: false, holdUntil: 40_000, now: 10_000 });
    expect(held).toMatchObject({ state: "unavailable", cause: "ear-worker-crash", nextTryS: 30 });
    const after = deriveEarView({ ready: false, holdUntil: 40_000, now: 41_000 });
    expect(after.cause).not.toBe("ear-worker-crash");
  });

  it("a ready local ear is ready; a fallback rung or an unverified pin is degraded, never ready", () => {
    expect(deriveEarView({ ready: true }).state).toBe("ready");
    expect(deriveEarView({ ready: true, rung: "windows-speech" }).state).toBe("degraded");
    const pinned = deriveEarView({ ready: true, pinUnverified: true });
    expect(pinned).toMatchObject({ state: "degraded", cause: "ear-pin-mismatch" });
  });

  it("an unnamed fault stays preparing until the heal budget hands it to the owner", () => {
    expect(deriveEarView({ ready: false, reason: "engine busy" }).state).toBe("preparing");
    const needs = deriveEarView({
      ready: false,
      reason: "The speech model is not verified yet",
      needsYou: true,
    });
    expect(needs.state).toBe("unavailable");
    expect(earCanHear(needs.state)).toBe(false);
    expect(earIsComing("downloading")).toBe(true);
  });
});

describe("listeningStatus: one answer for every surface", () => {
  it("says nothing outside an Auto session", () => {
    const out = listeningStatus({ ...base, active: false });
    expect(out.key).toBe("off");
    expect(out.chip).toBeNull();
  });

  it("orders Stop everything, pause, mute, microphone, ear", () => {
    const missing = deriveEarView({ ready: false, download: { stage: "download", percent: 10 } });
    const order: Array<[Partial<typeof base>, string]> = [
      [{ stopped: true, paused: true, muted: true, micAvailable: false, ear: missing }, "stopped"],
      [{ paused: true, muted: true, micAvailable: false, ear: missing }, "paused"],
      [{ muted: true, micAvailable: false, ear: missing }, "muted"],
      [{ micAvailable: false, ear: missing }, "mic-unavailable"],
      [{ ear: missing }, "ear-downloading"],
      [{}, "listening"],
    ];
    for (const [over, key] of order) expect(listeningStatus({ ...base, ...over }).key).toBe(key);
  });

  it("a downloading ear is not a missing microphone: the action line says the ears are getting ready", () => {
    const ear = deriveEarView({ ready: false, download: { stage: "download", percent: 30 } });
    const out = listeningStatus({ ...base, ear });
    expect(out.coming).toBe(true);
    expect(out.action).toBe("Getting the speech model ready");
    expect(out.action).not.toMatch(/microphone/i);
    expect(out.chip?.key).toBe("preparing");
    expect(out.hearing).toBe(false);
  });

  it("the bar, the empty line and the tray agree on one text per state", () => {
    const ear = deriveEarView({ ready: false, download: { stage: "download", percent: 55 } });
    const out = listeningStatus({ ...base, ear });
    expect(out.empty).toBe(out.bar);
    expect(out.bar).toContain("55");
    expect(out.tray).toMatch(/getting|ready/i);
  });

  it("an unavailable ear reads Speech recognition not ready with the Needs-you words", () => {
    const ear = deriveEarView({
      ready: false,
      reason: "The speech model is not verified yet",
      needsYou: true,
    });
    const out = listeningStatus({ ...base, ear, sttReason: "model files missing" });
    expect(out.action).toBe("Speech recognition not ready");
    expect(out.intent).toContain("speech recognition not ready");
    expect(out.needsYou).toBe(true);
    expect(out.fix).toBe(true);
  });

  it("agrees with the live card's own wording for the cases it already pinned", () => {
    const paused = listeningStatus({ ...base, paused: true });
    expect(paused.action).toBe("Microphone paused");
    const noMic = listeningStatus({ ...base, micAvailable: false });
    expect(noMic.action).toBe("Microphone unavailable");
    expect(typeof unavailableActionLine).toBe("function");
    expect(typeof intentStatusLine).toBe("function");
  });

  it("the key round-trips: the same words come back for the same key", () => {
    const ear = deriveEarView({ ready: false, download: { stage: "download", percent: 60 } });
    const facts = {
      mode: "auto" as const,
      voiceState: "ERROR" as const,
      paused: false,
      muted: false,
      stopped: false,
      micReady: true,
      mic: { available: true, state: "available", reason: null },
      error: null,
      ear,
    };
    const key = listeningKey(facts as never);
    expect(listeningFromKey(key).key).toBe("ear-downloading");
    expect(trayTooltip(facts as never)).toBe(listeningFromKey(key).tray);
  });

  it("announces only at 25, 50, 75 and 100 per cent", () => {
    expect([0, 12, 24, 25, 49, 50, 74, 75, 99, 100].map(announceStep)).toEqual([
      0, 0, 0, 25, 25, 50, 50, 75, 75, 100,
    ]);
    expect(announceStep(null)).toBe(0);
  });
});

describe("the vocabulary", () => {
  const MASCULINE =
    /raha hoon|rahā|karunga|करूँगा|रहा हूँ|सकता हूँ|\btum\b|तुम|\bI am (a )?(human|person)\b|I feel/i;
  it("has English, Hindi and Hinglish for every line, in the feminine and with aap", () => {
    for (const [key, row] of Object.entries(EAR_LINES)) {
      for (const lang of ["en", "hi", "hinglish"] as EarLang[]) {
        const text = (row as Record<EarLang, string>)[lang];
        expect(text, `${key}/${lang}`).toBeTruthy();
        expect(text, `${key}/${lang}`).not.toMatch(MASCULINE);
      }
    }
  });

  it("fills {n} and {pct}", () => {
    expect(earLine("getting-ready-pct", "en", { pct: 40 })).toContain("40");
    expect(earLine("next-try", "en", { n: 30 })).toContain("30");
  });
});

describe("the ladder", () => {
  const input = (over: Partial<LadderInput> = {}): LadderInput => ({
    chosenSize: "auto",
    plannedSize: "small",
    installedSizes: [],
    windowsSpeech: { available: false, onDevice: null },
    wakeReady: false,
    ...over,
  });

  it("goes local, other installed size, Windows speech, wake-only", () => {
    expect(earLadder(input()).map((row) => row.rung)).toEqual([
      "local",
      "other-local",
      "windows-speech",
      "wake-only",
    ]);
  });

  it("uses a smaller installed size first, then a larger one, never the failed one", () => {
    expect(nearestInstalled(input({ installedSizes: ["tiny", "medium"] }))).toBe("tiny");
    expect(nearestInstalled(input({ installedSizes: ["medium", "large-v3"] }))).toBe("medium");
    expect(
      nearestInstalled(input({ installedSizes: ["tiny", "base"], failedSizes: ["base"] })),
    ).toBe("tiny");
    expect(nearestInstalled(input())).toBeNull();
    expect(EAR_SIZE_ORDER[0]).toBe("tiny");
  });

  it("keeps Windows speech off for a sensitive turn and for privacy mode unless proven on-device", () => {
    const win = { available: true, onDevice: false };
    const find = (over: Partial<LadderInput>) =>
      earLadder(input({ windowsSpeech: win, ...over })).find((r) => r.rung === "windows-speech");
    expect(find({ sensitive: true })?.state).toBe("blocked");
    expect(find({ privacyMode: true })?.state).toBe("blocked");
    expect(find({})?.state).toBe("degraded");
    expect(find({})?.onlineBacked).toBe(true);
    const proven = earLadder(
      input({ windowsSpeech: { available: true, onDevice: true }, privacyMode: true }),
    ).find((r) => r.rung === "windows-speech");
    expect(proven?.state).toBe("degraded");
    expect(proven?.onlineBacked).toBe(false);
  });

  it("always has a rung and wake-only never promises a transcript", () => {
    expect(pickEarRung(input()).rung).toBe("wake-only");
    expect(pickEarRung(input({ installedSizes: ["small"] })).rung).toBe("local");
    expect(wakeOnlyCapability(true).canTranscribe).toBe(false);
    expect(wakeOnlyCapability(false).canSpotWake).toBe(false);
    expect(wakeOnlyCapability(false).line).not.toMatch(/you said|transcript:/i);
  });

  it("reads installed sizes from the model store, smallest first", () => {
    expect(installedEarSizes(null)).toEqual([]);
    expect(installedEarSizes({ "faster-whisper-small": "x", "faster-whisper-tiny": "y" })).toEqual([
      "tiny",
      "small",
    ]);
    expect(installedEarSizes({ "faster-whisper-small": null })).toEqual([]);
  });
});

describe("the heal budget counts only finished, failed attempts", () => {
  it("never counts work in flight, a hold, a press or an unnamed cause", () => {
    const now = 1000;
    expect(countsAsFailedAttempt({ cause: "stt-model-missing", inFlight: false, now })).toBe(true);
    expect(countsAsFailedAttempt({ cause: "stt-model-missing", inFlight: true, now })).toBe(false);
    expect(
      countsAsFailedAttempt({ cause: "stt-engine-crash", inFlight: false, holdUntil: 5000, now }),
    ).toBe(false);
    expect(
      countsAsFailedAttempt({ cause: "stt-model-missing", inFlight: false, now, press: true }),
    ).toBe(false);
    expect(countsAsFailedAttempt({ cause: "none", inFlight: false, now })).toBe(false);
  });

  it("probes slowly after Needs-you: 60 s, then every 5 min, and not for an incompatible engine", () => {
    expect([0, 1, 2, 9].map(slowProbeDelayMs)).toEqual([60_000, 300_000, 300_000, 300_000]);
    expect(slowProbeAllowed("stt-model-missing")).toBe(true);
    expect(slowProbeAllowed("stt-dependency-incompatible")).toBe(false);
    expect(slowProbeAllowed("none")).toBe(false);
  });

  it("the progress marker moves with each new download line and is null when nothing is fetched", () => {
    const marker = createProgressMarker();
    expect(marker.read()).toBeNull();
    marker.note({ stage: "download", percent: 10, detail: "0.1 of 1.6 GB" });
    const first = marker.read();
    marker.note({ stage: "download", percent: 10, detail: "0.1 of 1.6 GB" });
    expect(marker.read()).toBe(first);
    marker.note({ stage: "download", percent: 10, detail: "0.2 of 1.6 GB" });
    expect(marker.read()).not.toBe(first);
    marker.note({ stage: "check", percent: null, detail: "" });
    expect(marker.read()).toBeNull();
  });
});

describe("awaitSttWarm is progress-aware", () => {
  const loading: SttStatus = {
    available: true,
    ready: false,
    engine: "faster-whisper",
    loading: { stage: "model", elapsedMs: 0 },
  };

  it("keeps waiting past the old 300 s cap while bytes keep arriving", async () => {
    let t = 0;
    let polls = 0;
    const out = await awaitSttWarm(loading, {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      poll: async () => {
        polls += 1;
        return t > 600_000 ? { available: true, ready: true, engine: "faster-whisper" } : loading;
      },
      progress: () => Math.floor(t / 2000),
    });
    expect(out.ready).toBe(true);
    expect(t).toBeGreaterThan(300_000);
    expect(polls).toBeGreaterThan(100);
  });

  it("fails after 90 s with no byte progress, naming the stall", async () => {
    let t = 0;
    const out = await awaitSttWarm(loading, {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      poll: async () => loading,
      progress: () => 7,
    });
    expect(out.ready).toBe(false);
    expect(out.reason).toMatch(/no progress for 9\d s/);
    expect(t).toBeLessThan(100_000);
  });

  it("with nothing being fetched the plain cap still applies", async () => {
    let t = 0;
    const out = await awaitSttWarm(loading, {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      poll: async () => loading,
      progress: () => null,
      maxMs: 60_000,
    });
    expect(out.reason).toMatch(/still starting after 60 s/);
  });
});
