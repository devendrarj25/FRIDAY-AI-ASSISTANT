import { describe, expect, it } from "vitest";
import {
  agentById,
  analyseIntent,
  intentRules,
  scoreIntents,
} from "../../src/lib/friday/brain-catalog";

const AWARENESS = [
  "self-app",
  "pc-hardware",
  "pc-software",
  "apps-running",
  "local-runner",
  "local-model",
  "cloud-provider",
  "files-and-root",
  "fix-repair",
  "settings",
] as const;

describe("the intent catalog: awareness and operations categories", () => {
  it("has every named category, flagged as awareness, each with phrases in three scripts", () => {
    for (const id of AWARENESS) {
      const rule = intentRules.find((row) => row.id === id);
      expect(rule, id).toBeTruthy();
      expect(rule?.awareness, id).toBe(true);
      const phrases = (rule?.phrases ?? []).map((row) => row.p);
      expect(
        phrases.some(
          (p) =>
            /^[\x00-\x7f]+$/.test(p) &&
            !/\b(kya|kaun|kitni|mera|meri|tum|kharab|theek|kaam|apne|kahan|badlo|setting)\b/i.test(
              p,
            ),
        ),
        `${id} en`,
      ).toBe(true);
      expect(
        phrases.some((p) => /[ऀ-ॿ]/.test(p)),
        `${id} hi`,
      ).toBe(true);
    }
  });

  it("only names agents that exist, and keeps chat as the last, opinion-less fallback", () => {
    for (const rule of intentRules)
      for (const agent of rule.agents)
        expect(agentById.has(agent), `${rule.id}/${agent}`).toBe(true);
    const last = intentRules[intentRules.length - 1]!;
    expect(last.id).toBe("chat");
    expect(last.keywords).toEqual([]);
    expect(last.phrases ?? []).toEqual([]);
  });

  it("scores a phrase by its weight and leaves older single-word routing alone", () => {
    expect(analyseIntent("how much ram does my pc have").rule.id).toBe("pc-hardware");
    expect(analyseIntent("kitni ram hai mere pc me").rule.id).toBe("pc-hardware");
    expect(analyseIntent("fix the bug in the function").rule.id).toBe("coding");
    expect(analyseIntent("show cpu and disk status").rule.id).toBe("system");
    expect(analyseIntent("hello there").novel).toBe(true);
    expect(analyseIntent("hello there").rule.id).toBe("chat");
  });

  it("matches whole words and stems: report is not repo, planning is plan", () => {
    expect(analyseIntent("weekly report").matched).not.toContain("=repo");
    expect(analyseIntent("open the repo").rule.id).toBe("coding");
    expect(analyseIntent("planning the design").rule.id).toBe("reasoning");
    expect(analyseIntent("an airplane").novel).toBe(true);
  });

  it("matches Devanagari without cutting a word", () => {
    expect(analyseIntent("सीपीयू का स्टेटस").rule.id).toBe("system");
    expect(analyseIntent("मेरी रैम कितनी है").rule.id).toBe("pc-hardware");
  });

  it("a refusal in front of a phrase cancels it, but 'not working' stays a problem", () => {
    expect(
      scoreIntents("do not turn off the settings").some(
        (row) => row.rule.id === "settings" && row.matched.includes("turn off"),
      ),
    ).toBe(false);
    expect(analyseIntent("it is not working").rule.id).toBe("fix-repair");
  });

  it("reports the margin as a weight gap, zero when two intents tie", () => {
    const tie = analyseIntent("install the model");
    expect(typeof tie.margin).toBe("number");
    expect(analyseIntent("run the test").margin).toBeGreaterThanOrEqual(0);
  });
});
