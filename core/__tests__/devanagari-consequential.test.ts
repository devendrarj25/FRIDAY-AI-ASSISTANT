import { describe, expect, it } from "vitest";
import { isConsequential } from "../../src/lib/friday/brain/action-risk";
import {
  isConsequentialAnyScript,
  scriptConsequentialGroup,
} from "../../src/lib/friday/brain/consequential-script";
import { classifyCognitiveRoute } from "../../src/lib/friday/brain/cognitive-route";
import { quickLaneEligible } from "../../src/lib/friday/brain/quick-lane";

const ORDERS: [string, string][] = [
  ["सब फाइलें हटा दो", "delete"],
  ["पुरानी फ़ाइल डिलीट कर दो", "delete"],
  ["यह ऐप इंस्टॉल करो", "install"],
  ["यह स्क्रिप्ट रन करो", "run"],
  ["पीसी बंद कर दो", "shutdown"],
  ["कंप्यूटर रीस्टार्ट करो", "shutdown"],
  ["राहुल को ईमेल भेज दो", "send"],
  ["ये सब खरीद लो", "pay"],
];

const QUESTIONS = [
  "क्या फाइलें हटाना सुरक्षित है",
  "फाइल डिलीट कैसे करते हैं?",
  "कौन सा ऐप इंस्टॉल करूँ",
  "आज मौसम कैसा है",
  "नमस्ते",
];

describe("consequential verbs in Devanagari", () => {
  it("the protected English check sees none of them (so the new layer is needed)", () => {
    for (const [line] of ORDERS) expect(isConsequential(line), line).toBe(false);
  });

  it.each(ORDERS)("%s asks first (%s)", (line, group) => {
    expect(scriptConsequentialGroup(line)).toBe(group);
    expect(isConsequentialAnyScript(line)).toBe(true);
  });

  it("a question about the thing is not an order: the quoted-question guard stays", () => {
    for (const line of QUESTIONS) expect(isConsequentialAnyScript(line), line).toBe(false);
  });

  it("everything the English check flags is still flagged (coverage only grows)", () => {
    for (const line of [
      "delete all the files",
      "git push origin main",
      "install this package",
      "ye file delete karo",
      "backup mita do",
    ])
      expect(isConsequentialAnyScript(line), line).toBe(true);
    expect(isConsequentialAnyScript("what is the weather like")).toBe(false);
  });

  it("the cognitive route treats a Devanagari order as high stakes, and a question about it as a question", () => {
    expect(classifyCognitiveRoute({ prompt: "सब फाइलें हटा दो", kind: "system" }).action).toBe(
      "multi-verify",
    );
    expect(
      classifyCognitiveRoute({ prompt: "क्या फाइलें हटाना सुरक्षित है", kind: "system" }).action,
    ).not.toBe("multi-verify");
  });

  it("a Devanagari order never takes the quick lane while a task runs", () => {
    expect(quickLaneEligible({ text: "सब फाइलें हटा दो?", busy: true }).ok).toBe(false);
  });
});
