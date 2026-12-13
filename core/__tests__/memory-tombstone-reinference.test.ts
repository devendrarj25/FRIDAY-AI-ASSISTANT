/**
 * A forgotten fact stays forgotten even when the same sentence is inferred again under a new id. The tombstone keeps a
 * fingerprint (never the text); every writer passes the one choke point in the engine. An older bundle that holds ids
 * only still imports.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  admitMemory,
  forgetEverywhere,
  migrateFabricBundle,
  resetMemoryFabric,
  restoreFabricBundle,
  exportFabricBundle,
} from "../../src/lib/friday/brain/memory-fabric";
import { learning } from "../../src/lib/friday/self/learning-engine";
import { consolidateEvent } from "../../src/lib/friday/self/memory-consolidate";
import { contentFingerprint, memory } from "../../src/lib/friday/self/memory-engine";

const SENTENCE = "I prefer the quiet reading room on the second floor";

const has = (text: string) =>
  memory
    .getSnapshot()
    .items.some((item) => contentFingerprint(item.text) === contentFingerprint(text));

function forgetIt(): string {
  const item = memory.remember({
    tier: "permanent",
    kind: "preference",
    title: "Reading room",
    text: SENTENCE,
    source: "user",
    verified: true,
  });
  expect(has(SENTENCE)).toBe(true);
  forgetEverywhere(item.id);
  expect(has(SENTENCE)).toBe(false);
  return item.id;
}

describe("forgotten content is refused wherever it is inferred again", () => {
  beforeEach(() => {
    memory.resetForTests();
    resetMemoryFabric();
  });

  it("consolidateEvent refuses the same sentence with the reason 'forgotten'", () => {
    forgetIt();
    const result = consolidateEvent({ text: SENTENCE.toUpperCase() + "!", source: "chat" });
    expect(result.kept).toBe(false);
    expect(result.reason).toBe("forgotten");
    expect(has(SENTENCE)).toBe(false);
  });

  it("learning.preference and the engine's choke point refuse it", () => {
    forgetIt();
    learning.preference("reading room", SENTENCE);
    memory.remember({
      tier: "semantic",
      kind: "preference",
      title: "About the user",
      text: SENTENCE,
      tags: ["user-profile"],
      source: "settings-intent",
    });
    expect(has(SENTENCE)).toBe(false);
    expect(memory.refusedForgottenCount()).toBeGreaterThanOrEqual(2);
  });

  it("admitMemory refuses it with the reason 'forgotten'", () => {
    forgetIt();
    const result = admitMemory({
      title: "Reading room",
      text: SENTENCE,
      source: "chat",
      inferred: true,
    });
    expect(result.stored).toBe(false);
    expect(result.reason).toBe("forgotten");
    expect(has(SENTENCE)).toBe(false);
  });

  it("the owner saying it again on purpose lifts the refusal", () => {
    forgetIt();
    const again = admitMemory({
      title: "Reading room",
      text: SENTENCE,
      source: "teach",
      verified: true,
      reteach: true,
    });
    expect(again.stored).toBe(true);
    expect(has(SENTENCE)).toBe(true);
  });

  it("a plain forget from any panel keeps the fingerprint too", () => {
    const item = memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Door code",
      text: "the side door opens with the green tag",
      source: "task/9",
    });
    memory.forget(item.id);
    expect(memory.isContentForgotten("The side door opens with the green tag.")).toBe(true);
    expect(exportFabricBundle()).not.toContain("green tag");
  });

  it("the bundle carries fingerprints, never text, and an old id-only bundle still imports", () => {
    forgetIt();
    const bundle = JSON.parse(exportFabricBundle()) as { forgottenFingerprints: string[] };
    expect(bundle.forgottenFingerprints.length).toBeGreaterThan(0);
    // A fingerprint is a one-way hash: the sentence cannot be read back from it.
    expect(JSON.stringify(bundle.forgottenFingerprints).toLowerCase()).not.toContain("reading");
    expect(bundle.forgottenFingerprints.every((fp) => fp.startsWith("fp1:"))).toBe(true);
    const old = migrateFabricBundle({
      schema: 1,
      tombstones: ["mem-old"],
      memory: { items: [{ id: "mem-keep", title: "Keep", text: "an older row that stays" }] },
    });
    expect(old.forgottenFingerprints).toEqual([]);
    expect(old.tombstones).toEqual(["mem-old"]);
    const restored = restoreFabricBundle(JSON.stringify(old));
    expect(restored.restored).toBeGreaterThanOrEqual(1);
  });
});
