import { beforeEach, describe, expect, it } from "vitest";
import { understand } from "../../src/lib/friday/brain/intent-engine";
import { isConsequentialAnyScript } from "../../src/lib/friday/brain/consequential-script";
import { resetSlotMemory } from "../../src/lib/friday/brain/slot-understanding";

beforeEach(() => resetSlotMemory());

// Owner-style lines that earlier read as the wrong intent: a word inside the line ("installed", "kaun", "model") pulled
// them to a broader rule or to the example tier.
const READ_AS: [string, string][] = [
  ["mere pc me kaun kaun se apps installed hain", "pc-software"],
  ["kaun se apps installed hain", "pc-software"],
  ["kya chrome chal raha hai", "apps-running"],
  ["meri gpu kitni hai", "pc-hardware"],
  ["mera cpu kaun sa hai", "pc-hardware"],
  ["tum kaun ho", "self-app"],

  ["तुम कौन हो", "self-app"],
  ["which model is free", "cloud-provider"],
  ["ollama chalu hai?", "local-runner"],
  ["settings kholo", "settings"],
];

describe("owner phrases read as the intent the owner meant", () => {
  it.each(READ_AS)("%s -> %s", (line, id) => {
    expect(understand(line).catalogId).toBe(id);
  });

  it("a plain awareness question is answered, never governed or clarified", () => {
    for (const [line] of READ_AS) {
      const u = understand(line);
      expect(u.autonomy, line).toBe("answer");
      expect(u.needsClarification, line).toBe(false);
    }
  });
});

describe("a Roman Hindi order is consequential, a question or a play request is not", () => {
  it.each([
    "pc band kar do",
    "file hatao",
    "ye sab mita do",
    "ravi ko mail bhejo",
    "payment kar do 500 rupaye",
  ])("%s asks first", (line) => expect(isConsequentialAnyScript(line)).toBe(true));

  it.each([
    "gaana chalao",
    "file kaise hatate hain?",
    "meri gpu kitni hai",
    "kal subah 7 baje alarm lagao",
  ])("%s does not", (line) => expect(isConsequentialAnyScript(line)).toBe(false));
});
