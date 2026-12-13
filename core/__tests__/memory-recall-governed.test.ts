/**
 * The main chat path and the learning engine recall through one governed path: a forgotten, out-of-scope,
 * blocked-inference or weak row is withheld, the engine's hits pass unchanged with the fabric off, and the
 * owner's Learning settings are honoured.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  recallMemory,
  resetMemoryFabric,
  setMemoryFabricEnabled,
} from "../../src/lib/friday/brain/memory-fabric";
import { considerMemory } from "../../src/lib/friday/brain/memory-policy";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { learning } from "../../src/lib/friday/self/learning-engine";
import { consolidateEvent } from "../../src/lib/friday/self/memory-consolidate";
import { memory } from "../../src/lib/friday/self/memory-engine";

const prior = autonomy.getSnapshot();

describe("governed recall", () => {
  beforeEach(() => {
    memory.resetForTests();
    resetMemoryFabric();
  });
  afterEach(() => {
    setMemoryFabricEnabled(true);
    autonomy.update({
      learningEnabled: prior.learningEnabled,
      learnVerifiedOnly: prior.learnVerifiedOnly,
    });
  });

  it("withholds a blocked inference, an out-of-scope row and a weak row; keeps the good one", () => {
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Pomegranate plan",
      text: "pomegranate harvest plan: pick on friday morning",
      source: "user",
      verified: true,
      confidence: 0.9,
    });
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Pomegranate religion guess",
      text: "pomegranate harvest follows the owner's religion, inferred from chat",
      source: "chat",
      confidence: 0.8,
    });
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Pomegranate weak guess",
      text: "pomegranate harvest maybe starts at noon",
      source: "chat",
      confidence: 0.2,
    });
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Pomegranate other project",
      text: "pomegranate harvest belongs to the orchard project",
      source: "user",
      verified: true,
      confidence: 0.9,
      projectId: "orchard",
    });
    const raw = memory.retrieve("pomegranate harvest", 8, { projectId: "orchard" });
    expect(raw.length).toBeGreaterThanOrEqual(4);
    const governed = recallMemory("pomegranate harvest", 8, { projectId: "elsewhere" });
    const titles = governed.map((hit) => hit.item.title);
    expect(titles).toContain("Pomegranate plan");
    expect(titles).not.toContain("Pomegranate religion guess");
    expect(titles).not.toContain("Pomegranate weak guess");
    expect(titles).not.toContain("Pomegranate other project");
  });

  it("learning.contextFor does not hand a withheld row to the planner", () => {
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Quince guess",
      text: "quince jam recipe follows the owner's religion, inferred from chat",
      source: "chat",
      confidence: 0.8,
    });
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Quince recipe",
      text: "quince jam recipe uses half the sugar",
      source: "user",
      verified: true,
      confidence: 0.9,
    });
    const context = learning.contextFor("quince jam recipe");
    expect(context.text).toContain("half the sugar");
    expect(context.text).not.toContain("religion");
  });

  it("with the fabric switched off the engine's hits come back as they are", () => {
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Mango weak",
      text: "mango season maybe starts in may",
      source: "chat",
      confidence: 0.2,
    });
    setMemoryFabricEnabled(false);
    expect(recallMemory("mango season", 4).map((hit) => hit.item.title)).toContain("Mango weak");
  });
});

describe("Settings, Learning is honoured", () => {
  beforeEach(() => {
    memory.resetForTests();
    resetMemoryFabric();
  });
  afterEach(() => {
    autonomy.update({
      learningEnabled: prior.learningEnabled,
      learnVerifiedOnly: prior.learnVerifiedOnly,
    });
  });

  it("verified-only keeps an unverified automatic write at episodic, never durable", () => {
    autonomy.update({ learningEnabled: true, learnVerifiedOnly: true });
    const verdict = considerMemory({
      text: "I always keep the laptop on the left side of the desk",
      owner: false,
    });
    expect(verdict.keep).toBe(true);
    expect(verdict.tier).toBe("episodic");
    const result = consolidateEvent({
      text: "I always keep the laptop on the left side of the desk",
      source: "chat",
    });
    expect(result.item?.tier).toBe("episodic");
  });

  it("the owner's own words and verified results stay durable", () => {
    autonomy.update({ learningEnabled: true, learnVerifiedOnly: true });
    expect(
      considerMemory({ text: "I always keep the laptop on the left side of the desk" }).tier,
    ).toBe("permanent");
    expect(
      considerMemory({
        text: "I always keep the laptop on the left side of the desk",
        owner: false,
        ok: true,
      }).tier,
    ).toBe("permanent");
    autonomy.update({ learnVerifiedOnly: false });
    expect(
      considerMemory({
        text: "I always keep the laptop on the left side of the desk",
        owner: false,
      }).tier,
    ).toBe("permanent");
  });

  it("learning off keeps automatic learning out of memory, not the owner's words", () => {
    autonomy.update({ learningEnabled: false });
    expect(
      considerMemory({
        text: "I always keep the laptop on the left side of the desk",
        owner: false,
      }).keep,
    ).toBe(false);
    expect(
      considerMemory({ text: "I always keep the laptop on the left side of the desk" }).keep,
    ).toBe(true);
    const before = memory.getSnapshot().items.length;
    const out = learning.evaluate({
      taskId: "t-off",
      kind: "demo",
      title: "demo run",
      success: true,
      verified: true,
      ms: 1000,
    });
    expect(out.learned).toBe(false);
    expect(memory.getSnapshot().items.length).toBe(before);
  });
});
