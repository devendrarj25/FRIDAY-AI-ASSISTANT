import { describe, expect, it } from "vitest";
import { baselineRespond } from "../../src/lib/friday/brain/baseline-responder";
import {
  OBSERVERS,
  claimants,
  firstClaim,
  type ObserverId,
} from "../../src/lib/friday/brain/observer-registry";

/**
 * Phrase to the observer that must answer it, and no other. A new regex that steals an older phrase makes a row fail:
 * the self-model once claimed "what have you learned recently" before the learning summary did.
 */
const TABLE: [string, ObserverId[]][] = [
  ["what graphics card do I have", ["pc-awareness"]],
  ["mera gpu kaunsa hai", ["pc-awareness"]],
  ["मेरे पास कौन सा जीपीयू है", ["pc-awareness"]],
  ["which apps are running", ["pc-awareness"]],
  ["kaun si apps chal rahi hain", ["pc-awareness"]],
  ["कौन से ऐप चल रहे हैं", ["pc-awareness"]],
  ["what software is installed", ["pc-awareness"]],
  ["which ports are listening", ["pc-awareness"]],
  ["what is my windows version", ["pc-awareness"]],
  ["kya tum GPU use kar rahi ho", ["pc-awareness"]],
  ["are you using the gpu", ["pc-awareness"]],
  ["GPU kyu use nahi ho raha", ["pc-awareness"]],
  ["which model is on the GPU", ["pc-awareness"]],
  ["VRAM kisne li hai", ["pc-awareness"]],
  ["क्या तुम जीपीयू इस्तेमाल कर रही हो", ["pc-awareness"]],
  ["what have you learned recently", ["learning"]],
  ["what did you learn", ["learning"]],
  ["what are your components", ["self-model"]],
  ["tumhare components kaun se hain", ["self-model"]],
  ["how do you work", ["self-model"]],
  ["tum kaise kaam karti ho", ["self-model"]],
  ["your root folder map", ["self-model"]],
  ["what is unverified", ["self-model"]],
  ["why did you pick that model", ["decision-trace"]],
  ["hello", []],
  ["how is the weather", []],
  ["delete the temp folder", []],
];

describe("observer order: one phrase, one observer", () => {
  it.each(TABLE)("%s", (phrase, expected) => {
    expect(claimants(phrase)).toEqual(expected);
    expect(firstClaim(phrase)).toBe(expected[0] ?? null);
  });

  it("a phrase an observer claims is answered by the ladder without a model", () => {
    for (const [phrase, expected] of TABLE) {
      if (!expected.length) continue;
      expect(baselineRespond(phrase).handled, phrase).toBe(true);
    }
  });

  it("the registry lists each observer once, with a probe and what it answers", () => {
    const ids = OBSERVERS.map((observer) => observer.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const observer of OBSERVERS) {
      expect(observer.answers.length).toBeGreaterThan(10);
      expect(typeof observer.claims("x")).toBe("boolean");
    }
  });

  it("nothing is claimed by an empty line", () => {
    expect(claimants("")).toEqual([]);
  });
});
