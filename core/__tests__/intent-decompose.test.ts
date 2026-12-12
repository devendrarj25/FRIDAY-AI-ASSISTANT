import { describe, expect, it } from "vitest";
import {
  decompose,
  splitGoals,
  splitIntents,
  understand,
} from "../../src/lib/friday/brain/intent-engine";
import { planNodes } from "../../src/lib/friday/self/task-graph";
import { splitConnected } from "../../src/lib/friday/brain/lexicon";

describe("one decomposer", () => {
  it("a Hinglish multi-step request becomes ordered steps that wait for each other", () => {
    const steps = decompose("report banao, uske baad Rahul ko bhej do");
    expect(steps.map((s) => s.text)).toEqual(["report banao", "Rahul ko bhej do"]);
    expect(steps[1]?.dependsOn).toEqual([0]);
    expect(steps[1]?.action).toBe("send");
    expect(steps[1]?.slots.recipient).toBe("Rahul");
  });

  it("an 'and' between two actions starts both at once, unless the second points back", () => {
    expect(decompose("chrome kholo aur calendar dikhao").map((s) => s.dependsOn)).toEqual([[], []]);
    expect(decompose("report banao aur usko Rahul ko bhej do").map((s) => s.dependsOn)).toEqual([
      [],
      [0],
    ]);
  });

  it("asked-together steps wait for nothing and are marked parallel", () => {
    const steps = decompose("open notepad and open chrome at the same time");
    expect(steps.map((s) => s.dependsOn)).toEqual([[], []]);
    expect(steps[1]?.connector).toBe("parallel");
  });

  it("a write or exec step is governed, a read step is answered", () => {
    const steps = decompose("check the disk then delete the old backups");
    expect(steps[0]?.effect).toBe("read");
    expect(steps[0]?.autonomy).toBe("answer");
    expect(steps[1]?.effect).toBe("write");
    expect(steps[1]?.autonomy).toBe("governed");
    const devanagari = decompose("डिस्क देखो फिर पुरानी फाइलें हटा दो");
    expect(devanagari[1]?.autonomy).toBe("governed");
  });

  it("splitGoals, splitIntents and the planner agree because they read the same splitter", () => {
    for (const text of [
      "open chrome and then play music",
      "report banao, uske baad Rahul ko bhej do",
      "रिपोर्ट बनाओ फिर राहुल को भेज दो",
      "check the disk; next, clean temp",
    ]) {
      const goals = splitGoals(text);
      expect(splitIntents(text)).toEqual(goals);
      const planned = planNodes(text).map((node) => node.instruction);
      expect(planned, text).toEqual(splitConnected(text).map((step) => step.text));
      expect(goals.length, text).toBeGreaterThanOrEqual(2);
    }
  });

  it("a date phrase with 'next' is not split into steps", () => {
    expect(planNodes("book a room for next week")).toHaveLength(1);
  });

  it("understand carries the steps and the autonomy hint", () => {
    const u = understand("report banao, uske baad Rahul ko bhej do");
    expect(u.steps?.length).toBe(2);
    expect(u.goals).toEqual(["report banao", "Rahul ko bhej do"]);
    expect(u.autonomy).toBe("governed");
    expect(understand("what is the weather today").autonomy).toBe("answer");
    expect(understand("what is the weather today").steps).toBeUndefined();
  });
});
