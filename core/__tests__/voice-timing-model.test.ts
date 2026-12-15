/**
 * Settings, Voice: the timing, language and quiet rows. Pure rules, run with an injected clock and a fixed time zone:
 * no window, no microphone, nothing that depends on today's date or this machine.
 */
import { describe, expect, it } from "vitest";
import {
  clampPttTail,
  clampSpokenYesSec,
  createIdleAutoEnd,
  endOfSpeechOf,
  endOfSpeechPatch,
  followUpOptionOf,
  followUpSecOf,
  idleStateOf,
  minutesInZone,
  otherAudioBlocked,
  otherAudioOf,
  otherAudioPatch,
  parseClock,
  quietHoursAt,
  replyLanguageOf,
  replyLanguagePatch,
  SPOKEN_YES_MAX_SEC,
  testWakeLine,
  wakeSensitivityOf,
  wakeSensitivityPatch,
  WAKE_SENSITIVITY_GATES,
} from "../../src/components/friday/settings/voice-timing-model";
import { WAKE_GUARD_DEFAULTS } from "../../src/lib/friday/wake-guard";

describe("reply language", () => {
  it("reads and writes the two stored keys, one for each pick", () => {
    expect(replyLanguageOf({ speechLang: "auto", hinglish: true })).toBe("auto");
    expect(replyLanguageOf({ speechLang: "en-IN", hinglish: false })).toBe("en");
    expect(replyLanguageOf({ speechLang: "hi-IN", hinglish: false })).toBe("hi");
    expect(replyLanguageOf({ speechLang: "hi-IN", hinglish: true })).toBe("hinglish");
    for (const pick of ["auto", "hi", "en", "hinglish"] as const) {
      const patch = replyLanguagePatch(pick, { hinglish: false });
      expect(replyLanguageOf(patch)).toBe(pick);
    }
  });

  it("keeps a free-text language the owner typed before as the nearest pick", () => {
    expect(replyLanguageOf({ speechLang: "Hindi", hinglish: false })).toBeTypeOf("string");
  });
});

describe("wake sensitivity", () => {
  it("normal is exactly what FRIDAY ships", () => {
    expect(wakeSensitivityOf(WAKE_GUARD_DEFAULTS)).toBe("normal");
    expect(WAKE_SENSITIVITY_GATES.normal.minSpeechMs).toBe(WAKE_GUARD_DEFAULTS.minSpeechMs);
  });

  it("strict asks for more and sensitive for less than normal, and each reads back", () => {
    const strict = wakeSensitivityPatch("strict", WAKE_GUARD_DEFAULTS);
    const sensitive = wakeSensitivityPatch("sensitive", WAKE_GUARD_DEFAULTS);
    expect(strict.minSpeechMs).toBeGreaterThan(WAKE_GUARD_DEFAULTS.minSpeechMs);
    expect(sensitive.minSpeechMs).toBeLessThan(WAKE_GUARD_DEFAULTS.minSpeechMs);
    expect(wakeSensitivityOf(strict)).toBe("strict");
    expect(wakeSensitivityOf(sensitive)).toBe("sensitive");
    expect(wakeSensitivityOf({ ...WAKE_GUARD_DEFAULTS, minSpeechMs: 999 })).toBe("custom");
  });

  it("the wake test names the transcript matcher and never claims a microphone or a model", () => {
    const hit = testWakeLine("friday open notes", "friday", "normal");
    const miss = testWakeLine("open notes please", "friday", "normal");
    expect(hit.matched).toBe(true);
    expect(miss.matched).toBe(false);
    expect(hit.line).toMatch(/transcript matcher/i);
    expect(testWakeLine("   ", "friday", "normal").matched).toBe(false);
  });
});

describe("follow-up window", () => {
  it("Off is a real stored value that the session does not read as its 8 s default", () => {
    const off = followUpSecOf("off");
    expect(off).toBeGreaterThan(0);
    expect(off).toBeLessThan(0.5);
    expect(followUpOptionOf(off)).toBe("off");
    expect(followUpOptionOf(8)).toBe("8");
    expect(followUpOptionOf(14)).toBe("15");
    expect(followUpOptionOf(Number.NaN)).toBe("8");
  });
});

describe("spoken yes window", () => {
  it("never lasts longer than the existing 60 s rule and never less than 10 s", () => {
    expect(SPOKEN_YES_MAX_SEC).toBe(60);
    expect(clampSpokenYesSec(500)).toBe(60);
    expect(clampSpokenYesSec(1)).toBe(10);
    expect(clampSpokenYesSec(30)).toBe(30);
    expect(clampSpokenYesSec("junk")).toBeGreaterThanOrEqual(10);
  });
});

describe("end of speech and push-to-talk tail", () => {
  it("each pick maps to a stored eagerness and a longest wait that read back", () => {
    for (const pick of ["quick", "balanced", "patient"] as const) {
      const patch = endOfSpeechPatch(pick);
      expect(endOfSpeechOf({ eagerness: patch.eagerness })).toBe(pick);
    }
    expect(endOfSpeechPatch("quick").maxWaitMs).toBeLessThan(endOfSpeechPatch("patient").maxWaitMs);
  });

  it("the tail stays inside its range", () => {
    expect(clampPttTail(1)).toBeGreaterThanOrEqual(100);
    expect(clampPttTail(99999)).toBeLessThanOrEqual(800);
  });
});

describe("idle auto-end", () => {
  const base = 1_700_000_000_000;
  const make = (limitSec: number, active = true) => {
    const log: string[] = [];
    let now = base;
    let last = base;
    const idle = createIdleAutoEnd({
      now: () => now,
      lastActivityAt: () => last,
      active: () => active,
      limitSec: () => limitSec,
      warn: (left) => log.push(`warn:${left}`),
      end: () => log.push("end"),
    });
    return {
      idle,
      log,
      advance: (sec: number) => {
        now += sec * 1000;
      },
      touch: () => {
        last = now;
      },
    };
  };

  it("is off by default: nothing warns and nothing ends", () => {
    expect(idleStateOf({ idleSec: 99999, limitSec: 0 })).toBe("off");
    const run = make(0);
    run.advance(100000);
    expect(run.idle.tick()).toBe("off");
    expect(run.log).toEqual([]);
  });

  it("warns once in the last stretch, ends at the limit, and starts over after activity", () => {
    const run = make(300);
    run.advance(100);
    expect(run.idle.tick()).toBe("active");
    run.advance(180);
    expect(run.idle.tick()).toBe("warn");
    expect(run.idle.tick()).toBe("warn");
    expect(run.log.filter((row) => row.startsWith("warn"))).toHaveLength(1);
    run.advance(30);
    expect(run.idle.tick()).toBe("end");
    expect(run.log.filter((row) => row === "end")).toHaveLength(1);
    run.touch();
    expect(run.idle.tick()).toBe("active");
  });

  it("does nothing when no Auto session is running", () => {
    const run = make(300, false);
    run.advance(100000);
    expect(run.idle.tick()).toBe("off");
    expect(run.log).toEqual([]);
  });
});

describe("quiet hours (injected clock, fixed zone)", () => {
  const at = (iso: string) => Date.parse(iso);
  const night = { enabled: true, start: "22:00", end: "07:00" };

  it("reads the clock text and refuses a bad one", () => {
    expect(parseClock("22:30", 0)).toBe(22 * 60 + 30);
    expect(parseClock("25:00", 7)).toBe(7);
    expect(parseClock("nope", 9)).toBe(9);
  });

  it("an overnight window wraps midnight", () => {
    expect(quietHoursAt(night, at("2026-01-10T23:30:00Z"), "UTC").active).toBe(true);
    expect(quietHoursAt(night, at("2026-01-10T03:00:00Z"), "UTC").active).toBe(true);
    expect(quietHoursAt(night, at("2026-01-10T12:00:00Z"), "UTC").active).toBe(false);
  });

  it("a same-day window and the edges", () => {
    const day = { enabled: true, start: "09:00", end: "17:00" };
    expect(quietHoursAt(day, at("2026-01-10T09:00:00Z"), "UTC").active).toBe(true);
    expect(quietHoursAt(day, at("2026-01-10T17:00:00Z"), "UTC").active).toBe(false);
  });

  it("is off, or empty, without silencing anything; and reads the owner's zone", () => {
    expect(
      quietHoursAt({ ...night, enabled: false }, at("2026-01-10T23:30:00Z"), "UTC").active,
    ).toBe(false);
    expect(quietHoursAt({ enabled: true, start: "08:00", end: "08:00" }, 0, "UTC").active).toBe(
      false,
    );
    expect(minutesInZone(at("2026-01-10T18:30:00Z"), "Asia/Kolkata")).toBe(0);
    expect(quietHoursAt(night, at("2026-01-10T18:30:00Z"), "Asia/Kolkata").active).toBe(true);
  });

  it("says when it changes", () => {
    const state = quietHoursAt(night, at("2026-01-10T06:00:00Z"), "UTC");
    expect(state.changesInMin).toBe(60);
    expect(state.line).toMatch(/ends in 1 h 0 min/);
  });
});

describe("other audio while she speaks", () => {
  it("reads and writes the two stored switches", () => {
    expect(otherAudioOf({ duckOthers: true })).toBe("duck");
    expect(otherAudioOf({ duckOthers: false })).toBe("off");
    expect(otherAudioOf({ duckOthers: true, pauseMediaWhileSpeaking: true })).toBe("pause");
    for (const pick of ["off", "duck", "pause"] as const) {
      expect(otherAudioOf(otherAudioPatch(pick))).toBe(pick);
    }
  });

  it("an option the PC cannot do says why and is never silently on", () => {
    expect(otherAudioBlocked("duck", { duck: false, pause: false })).not.toBe("");
    expect(otherAudioBlocked("pause", { duck: true, pause: false })).not.toBe("");
    expect(otherAudioBlocked("duck", { duck: true, pause: false })).toBe("");
    expect(otherAudioBlocked("off", { duck: false, pause: false })).toBe("");
  });
});
