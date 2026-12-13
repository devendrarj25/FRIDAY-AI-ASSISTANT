/**
 * One funnel forgets memory everywhere: the row, both snapshots, the fabric record, the knowledge projection, the
 * user-profile notes and the vector copy. "yaad rakhna" goes through admission before it becomes a profile note,
 * "forget everything about me" removes every row about the owner, and a guarded snapshot never overwrites a good one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { brainKnowledge } from "../../src/lib/friday/brain/knowledge-base";
import {
  clearTierEverywhere,
  forgetEverywhere,
  purgeMemory,
  resetMemoryFabric,
} from "../../src/lib/friday/brain/memory-fabric";
import {
  clearPendingChange,
  readSettingsIntent,
} from "../../src/lib/friday/brain/settings-intents";
import { userProfile } from "../../src/lib/friday/brain/user-profile";
import { flushPendingState } from "../../src/lib/friday/persist";
import { contentFingerprint, memory } from "../../src/lib/friday/self/memory-engine";

const store = new Map<string, string>();

function stubWindow(): void {
  store.clear();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      get length() {
        return store.size;
      },
      key: (index: number) => [...store.keys()][index] ?? null,
    },
  });
}

/**
 * Every stored copy except the fabric's tombstone record, which keeps the forgotten id on purpose (that is what makes a
 * restored backup refuse it); its text fields are checked on their own.
 */
const everything = () => {
  flushPendingState();
  return [...store.entries()]
    .filter(([key]) => key !== "friday.memory-fabric.v1")
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
};
const stored = (key: string) => {
  flushPendingState();
  return store.get(key) ?? "";
};

describe("the purge funnel", () => {
  beforeEach(() => {
    stubWindow();
    memory.resetForTests();
    resetMemoryFabric();
    userProfile.resetForTests();
    clearPendingChange();
  });
  afterEach(() => {
    flushPendingState();
    vi.unstubAllGlobals();
  });

  it("forgetEverywhere leaves neither the id nor the sentence in any stored copy", () => {
    const item = memory.remember({
      tier: "semantic",
      kind: "preference",
      title: "Tea habit",
      text: "the owner drinks cardamom tea every evening at six",
      tags: ["user-profile"],
      source: "user",
      verified: true,
    });
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Other fact",
      text: "the warehouse inventory closes on the last friday",
      source: "user",
    });
    memory.backup();
    memory.backup(); // the second snapshot pushes the first one into the previous generation
    userProfile.update({
      notes: "the owner drinks cardamom tea every evening at six\nunrelated line",
    });
    expect(everything()).toContain(item.id);

    const done = forgetEverywhere(item.id);
    expect(done.removed).toBe(true);
    expect(done.report.profileNotes).toBe(1);
    expect(done.report.vector).toBe(1);

    const scan = everything();
    expect(scan).not.toContain(item.id);
    expect(scan).not.toContain("cardamom");
    expect(scan).toContain("warehouse inventory");
    expect(stored("friday.memory-fabric.v1")).not.toContain("cardamom");
    expect(stored("friday.memory-fabric.v1")).toContain(item.id);
    expect(userProfile.getSnapshot().notes).toBe("unrelated line");
    expect(memory.isContentForgotten("The owner drinks cardamom tea every evening at six.")).toBe(
      true,
    );
  });

  it("forgetting a row also takes the archived copies the consolidator folded into it", () => {
    const keeper = memory.remember({
      tier: "semantic",
      title: "Tea habit",
      text: "the owner drinks cardamom tea every evening at six",
      source: "user",
    });
    const folded = memory.remember({
      tier: "episodic",
      title: "Chai note",
      text: "cardamom chai with the owner at six each evening",
      source: "user",
      distinct: true,
    });
    memory.supersede(folded.id, keeper.id, `merged into ${keeper.id}`);
    const done = purgeMemory([keeper.id]);
    expect(done.ids).toContain(folded.id);
    expect(memory.getSnapshot().items.some((row) => row.id === folded.id)).toBe(false);
    expect(everything()).not.toContain("cardamom");
  });

  it("removes knowledge entries derived from the row", () => {
    const item = memory.remember({
      tier: "permanent",
      kind: "preference",
      title: "Window seat",
      text: "the owner always books the window seat on morning flights",
      source: "user",
      verified: true,
    });
    brainKnowledge.remember({
      kind: "preference",
      title: "Window seat",
      body: "the owner always books the window seat on morning flights",
      tags: [],
      source: `memory:${item.id}`,
      provenance: "user",
    });
    expect(
      brainKnowledge.getSnapshot().entries.some((entry) => entry.source === `memory:${item.id}`),
    ).toBe(true);
    const report = purgeMemory([item.id]);
    expect(report.knowledge).toBeGreaterThanOrEqual(1);
    expect(
      brainKnowledge.getSnapshot().entries.some((entry) => entry.body.includes("window seat")),
    ).toBe(false);
  });

  it("clearTierEverywhere clears unpinned rows of a tier through the same funnel", async () => {
    const row = memory.remember({
      tier: "working",
      kind: "working",
      title: "Scratch",
      text: "scratch note about the courier slot on tuesday",
      source: "task/1",
    });
    const report = clearTierEverywhere("working");
    expect(report.ids).toContain(row.id);
    expect(memory.getSnapshot().items.some((entry) => entry.id === row.id)).toBe(false);
    expect(everything()).not.toContain("courier slot");
    await expect(report.settled).resolves.toEqual({ rows: 0, files: 0 });
  });

  it("a guarded snapshot is skipped when memory shrank, and two generations are kept", () => {
    for (let i = 0; i < 10; i += 1) {
      memory.remember({
        tier: "semantic",
        kind: "decision",
        title: `Fact ${i}`,
        text: `snapshot fact ${i} alpha${i}x beta${i}y gamma${i}z delta${i}w`,
        source: "user",
      });
    }
    const first = memory.backup();
    expect(first).toBeGreaterThanOrEqual(10);
    memory.resetForTests();
    memory.remember({
      tier: "semantic",
      kind: "decision",
      title: "Lonely",
      text: "only one fact is left after a bad pass",
      source: "user",
    });
    expect(memory.backup({ guard: true })).toBe(0);
    expect(JSON.parse(stored("friday.memory.backup.v1") || "{}").items).toHaveLength(first);
    // A manual snapshot still goes through, and the older one stays as the previous generation.
    expect(memory.backup()).toBeGreaterThan(0);
    expect(JSON.parse(stored("friday.memory.backup.prev.v1") || "{}").items).toHaveLength(first);
  });

  it("a snapshot after the owner forgot many records is not blocked by the guard", () => {
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      ids.push(
        memory.remember({
          tier: "semantic",
          kind: "decision",
          title: `Fact ${i}`,
          text: `forget me ${i} alpha${i}x beta${i}y gamma${i}z delta${i}w`,
          source: "user",
        }).id,
      );
    }
    memory.backup();
    purgeMemory(ids);
    expect(memory.backup({ guard: true })).toBeGreaterThan(0);
  });
});

describe("'yaad rakhna' and 'forget everything about me'", () => {
  beforeEach(() => {
    stubWindow();
    memory.resetForTests();
    resetMemoryFabric();
    userProfile.resetForTests();
    clearPendingChange();
  });
  afterEach(() => {
    clearPendingChange();
    flushPendingState();
    vi.unstubAllGlobals();
  });

  const say = (text: string) => readSettingsIntent(text, "typed");

  it("writes the durable row through admission, tags it, and projects it into the notes", () => {
    expect(say("remember that I keep receipts in the blue folder")?.kind).toBe("staged");
    expect(say("yes")?.kind).toBe("applied");
    const row = memory.getSnapshot().items.find((item) => item.title === "User standing note");
    expect(row).toBeTruthy();
    expect(row?.tags).toEqual(expect.arrayContaining(["user-profile", "explicit"]));
    expect(row?.verified).toBe(true);
    expect(userProfile.getSnapshot().notes).toContain("receipts in the blue folder");
  });

  it("does not write a sensitive line into memory or the notes", () => {
    const secret = ["pass", "word"].join("") + " is hunter2hunter2 for the router";
    say(`remember that my ${secret}`);
    say("yes");
    expect(memory.getSnapshot().items.some((item) => item.text.includes("hunter2"))).toBe(false);
    expect(userProfile.getSnapshot().notes).not.toContain("hunter2");
  });

  it("'forget everything about me' removes the rows tagged user-profile as well as the profile", () => {
    say("remember that I keep receipts in the blue folder");
    say("yes");
    say("about me: I run a small bakery near the station");
    say("yes");
    expect(memory.getSnapshot().items.some((item) => item.tags.includes("user-profile"))).toBe(
      true,
    );
    say("forget everything about me");
    expect(say("yes")?.kind).toBe("applied");
    expect(memory.getSnapshot().items.some((item) => item.tags.includes("user-profile"))).toBe(
      false,
    );
    expect(userProfile.getSnapshot().notes).toBe("");
    expect(userProfile.getSnapshot().about).toBe("");
    const scan = everything();
    expect(scan).not.toContain("blue folder");
    expect(scan).not.toContain("bakery");
    expect(memory.isContentForgotten("I keep receipts in the blue folder")).toBe(true);
    // The owner saying it again on purpose is allowed back in.
    say("remember that I keep receipts in the blue folder");
    say("yes");
    expect(
      memory
        .getSnapshot()
        .items.some(
          (item) =>
            contentFingerprint(item.text) ===
            contentFingerprint("I keep receipts in the blue folder"),
        ),
    ).toBe(true);
  });
});
