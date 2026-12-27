/**
 * What FRIDAY answers without a model, in the language of the question: a Hinglish line gets Hinglish, an English line
 * keeps its English. Every sentence here is made by the writer the app really uses, so a changed wording that the
 * table no longer knows fails here instead of being spoken in English.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baselineRespond, clockLine } from "../../src/lib/friday/brain/baseline-responder";
import { describeToolResult } from "../../src/lib/friday/brain-engine";
import { handoffMessage } from "../../src/lib/friday/brain/baseline-responder";
import { plainFailure } from "../../src/lib/friday/brain/failure-text";
import { ownAnswer, ownHinglish } from "../../src/lib/friday/brain/own-hinglish";
import {
  describeBattery,
  describeDisks,
  describeLoad,
} from "../../src/lib/friday/brain/pc-awareness";
import { spokenRouteError } from "../../src/lib/friday/voice-session";

const router = createRequire(import.meta.url)("../../electron/model-router.cjs") as {
  blockedSummary(input: Record<string, unknown>): string;
  explainUnavailable(input: Record<string, unknown>): string;
  HEALTH_REASON: Record<string, string>;
};
const HE_ASKS = "ye kya hai yaar batao";
const at = (hour: number, minute = 5) => new Date(2026, 11, 27, hour, minute).getTime();

describe("the clock", () => {
  it("says the time in Hinglish, Hindi or English, without seconds or a time zone", () => {
    expect(clockLine("kitne baje hain", at(22, 41))).toBe("Abhi raat ke 10:41 baje hain.");
    expect(clockLine("abhi time kya hua hai", at(9))).toBe("Abhi subah ke 9:05 baje hain.");
    expect(clockLine("अभी टाइम क्या हुआ है", at(13))).toBe("अभी दोपहर के 1:05 बजे हैं।");
    expect(clockLine("what time is it", at(18))).toBe("It's 6:05 PM on Sunday 27 December 2026.");
  });

  it("answers a question about the day with the day", () => {
    expect(clockLine("aaj kaunsi date hai", at(9))).toBe("Aaj Sunday hai, 27 December.");
    expect(clockLine("आज कौन सा दिन है", at(9))).toMatch(/^आज .*27.* है।$/);
  });

  it("is what the baseline answers with", () => {
    expect(baselineRespond("kitne baje hain", { now: at(0) }).text).toBe(
      "Abhi raat ke 12:05 baje hain.",
    );
  });
});

describe("her fixed answers follow the language of the question", () => {
  const hinglish = (line: string) => ownAnswer(HE_ASKS, line);

  it("leaves an English question's answer alone", () => {
    const line = describeToolResult("open Notepad", { ok: true });
    expect(ownAnswer("open notepad please now", line)).toBe(line);
  });

  it("tells a tool's result, a refusal and a failure", () => {
    expect(hinglish(describeToolResult("open Notepad", { ok: true }))).toBe(
      "Ho gaya: open Notepad.",
    );
    expect(
      hinglish(describeToolResult("open Notepad", { ok: false, error: "EACCES" }, { voice: true })),
    ).toBe("open Notepad nahi ho paya: iski permission nahi mili.");
    expect(hinglish(describeToolResult("open Notepad", null))).toMatch(
      /^open Notepad nahi ho paya: mera local tool service jawab nahi de raha\.$/,
    );
    expect(
      hinglish(
        describeToolResult(
          "list windows",
          { ok: true, windows: ["Mail", "Notes"] },
          { voice: true },
        ),
      ),
    ).toBe("Ho gaya, list windows: 2 mile, sabse pehle Mail, Notes.");
    expect(hinglish(describeToolResult("list windows", { ok: true, windows: ["Mail"] }))).toBe(
      "Ho gaya, list windows:\n• Mail",
    );
    expect(hinglish(describeToolResult("list windows", { ok: true, windows: [] }))).toMatch(
      /khaali aayi/,
    );
    expect(hinglish("Cancelled — I did not run the check.")).toBe(
      "Theek hai, the check nahi kiya.",
    );
  });

  it("says who she is, what she can do and that a name is not known", () => {
    expect(hinglish(baselineRespond("tum kaun ho").text)).toMatch(/^Main FRIDAY hoon, aapki/);
    const can = baselineRespond("what can you do").text;
    expect(can.split("\n")[0]).toMatch(/^I can talk with you/);
    expect(hinglish(can).split("\n")[0]).toMatch(/^Main aapse baat kar sakti hoon/);
    expect(hinglish(baselineRespond("mera naam kya hai").text)).toMatch(/naam/);
  });

  it("explains why no model answered: the reason leads, and voice says only that", () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [
        { checked: ["Local models", "Connected free cloud models"] },
        /^Abhi koi aisa model nahi mila/,
      ],
      [{ offline: true }, /^Internet nahi hai/],
      [{}, /^Abhi koi model connected/],
      [
        { failures: [{ label: "Gemini", category: "daily_limit" }] },
        /^Maine model try kiy[ae].*Gemini/,
      ],
    ];
    for (const [facts, expected] of cases) {
      const text = `${router.blockedSummary(facts)}\n\nWant me to help you connect a model in Models, or start a local one with Ollama?`;
      const shown = hinglish(plainFailure(text));
      expect(shown).toMatch(expected);
      expect(spokenRouteError(shown, true)).toMatch(expected);
      expect(shown).not.toMatch(/Want me to|none answered|I looked at/);
    }
    expect(spokenRouteError(hinglish(handoffMessage()), true)).toBe(
      "Abhi koi model mil nahi raha. Models mein ek connect ya start kar dijiye.",
    );
  });

  it("a model that failed is named with the reason and the way out, short enough to be said", () => {
    const all = Object.keys(router.HEALTH_REASON).filter(
      (id) => !["unknown", "context_overflow"].includes(id),
    );
    let known = 0;
    for (const category of all) {
      const english = router.blockedSummary({ failures: [{ label: "Groq Llama", category }] });
      const shown = ownHinglish(english);
      expect(shown, category).toMatch(/^Maine model try kiy[ae], par /);
      expect(shown, category).toContain("Groq Llama");
      if (!/kisi ne jawab nahi diya:/.test(shown)) {
        known += 1;
        expect(shown, category).toMatch(/(?:kijiye|chuniye|daaliye|boliye|dekhiye)\.$/);
        expect(shown.length, category).toBeLessThanOrEqual(180);
        expect(shown, category).not.toMatch(/reached|rejected|exceeded|required|respond|error/);
      }
    }
    expect(known).toBeGreaterThanOrEqual(13);
    const two = ownHinglish(
      router.blockedSummary({
        failures: [
          { label: "Groq Llama", category: "daily_limit" },
          { label: "Gemini", category: "network" },
        ],
      }),
    );
    expect(two).toBe(
      "Maine model try kiya, par Groq Llama ki limit khatam ho gayi hai, aur baaki models ne bhi jawab nahi diya. Thodi der baad poochhiye, ya Models mein ek local model start kijiye.",
    );
  });

  it("the router's cost modes and a turn that was too long are said in Hinglish too", () => {
    const modes: Array<Record<string, unknown>> = [
      { policy: "free-only" },
      { policy: "free-only", mode: "cloud-only" },
      { policy: "free-only", mode: "cloud-only", preferred: ["x"] },
      { policy: "free-only", failures: [{ label: "Groq", category: "rate_limited" }] },
      { policy: "paid-only" },
      { policy: "paid-only", unlocked: false },
      { policy: "paid-only", mode: "cloud-only", preferred: ["x"] },
      { policy: "allow-paid", mode: "local-only", preferred: ["x"] },
    ];
    for (const facts of modes) {
      const english = router.blockedSummary({ detail: router.explainUnavailable(facts) });
      const shown = ownHinglish(english);
      expect(shown, english).toMatch(
        /\b(?:hain|hai|sakte|sakta)\b.*Models mein .*(?:kijiye|dijiye|jodiye)\.$/,
      );
      expect(shown.length).toBeLessThanOrEqual(180);
    }
    const long = router.blockedSummary({
      failures: [{ label: "qwen3.5:2b", category: "context_overflow", error: "x" }],
    });
    expect(ownHinglish(long)).toBe(
      "Ye baat qwen3.5:2b ke liye bahut lambi ho gayi. Nayi chat shuru kijiye, ya Models mein bada model chuniye.",
    );
  });

  it("has words for each failure the chat meets most often", () => {
    for (const raw of [
      "network is unreachable",
      "blocked by the privacy firewall",
      "model not found: x",
      "the request timed out",
      "the kernel is not running",
      "stopped mid-answer",
    ]) {
      const english = plainFailure(raw);
      expect(ownHinglish(english), raw).not.toBe(english);
      expect(ownHinglish(english), raw).toMatch(/\b(?:hai|hain|gaya|chuniye|bhejiye|dabaiye)\b/);
    }
  });
});

describe("work she takes as a job", () => {
  const source = readFileSync(
    resolve(__dirname, "../../src/lib/friday/self/task-runners.ts"),
    "utf8",
  );
  /** The lines `considerDesktopTask` and `considerLongTask` really return, with a number for each count. */
  const lines = [
    ...source.matchAll(
      /`((?:Queued|Started)[^`]*—[^`]*)`|"((?:It keeps|Nothing is dropped)[^"]*)"/g,
    ),
  ].map((hit) => (hit[1] ?? hit[2]!).replace(/\$\{[^}]*\}/g, "2"));

  it("is announced in Hinglish, whichever way it was taken", () => {
    expect(lines).toHaveLength(6);
    for (const line of lines) {
      expect(ownHinglish(line), line).not.toBe(line);
      expect(ownHinglish(line)).not.toMatch(/subtask|checkpointed|in line/);
    }
  });
});

describe("this PC, measured by the desktop app", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      friday: {
        systemMetrics: async () => ({
          cpu: { percent: 12, cores: 8, model: "i7" },
          ram: { usedGb: 10, totalGb: 16, freeGb: 6 },
          gpu: { available: false },
          uptime: "2 h",
          disks: [{ id: "C:", freeGb: 100, totalGb: 500, percent: 80 }],
        }),
      },
    });
    vi.stubGlobal("navigator", {
      getBattery: async () => ({ level: 0.18, charging: false, dischargingTime: 3900 }),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is told in Hinglish with the same numbers", async () => {
    expect(ownHinglish(await describeBattery())).toBe(
      "Battery 18% hai, lagbhag 1 ghante 5 minute chalegi. Koi bhaari kaam karne se pehle charger laga lijiye.",
    );
    expect(ownHinglish(await describeDisks())).toBe(
      "Aapki drives:\n• C: — 500 GB mein se 100 GB khaali (80% bhari)\nJagah kaafi hai.",
    );
    expect(ownHinglish(await describeLoad())).toBe(
      "CPU 12% par hai, 8 cores (i7). RAM: 16 GB mein se 10 GB use ho rahi hai, 6.0 GB khaali hai. Ye PC 2 h se chal raha hai.",
    );
  });
});
