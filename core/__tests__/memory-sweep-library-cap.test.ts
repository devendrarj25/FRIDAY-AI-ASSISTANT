/**
 * The per-tier caps never silently lose what the owner used or what an import should not displace: a 500 chunk
 * document import leaves every owner semantic fact in place, and an overflowing used row is archived, not dropped.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { memory } from "../../src/lib/friday/self/memory-engine";

const WORDS = [
  "amber",
  "basil",
  "cedar",
  "delta",
  "ember",
  "fjord",
  "gamma",
  "harbor",
  "indigo",
  "jasper",
  "kestrel",
  "lotus",
  "maple",
  "nectar",
  "onyx",
  "pebble",
  "quartz",
  "raven",
  "saffron",
  "tundra",
];

/** Four distinct words per index so no two rows merge by meaning. */
const unique = (index: number) =>
  [0, 1, 2, 3]
    .map((slot) => `${WORDS[(index * 7 + slot * 3) % WORDS.length]}${index}x${slot}`)
    .join(" ");

describe("tier caps and imports", () => {
  beforeEach(() => memory.resetForTests());

  it("500 imported chunks do not evict 50 owner semantic facts", () => {
    for (let i = 0; i < 50; i += 1) {
      memory.remember({
        tier: "semantic",
        kind: "decision",
        title: `Owner fact ${i}`,
        text: `Owner decided ${unique(i)}`,
        source: "user",
      });
    }
    for (let i = 0; i < 500; i += 1) {
      memory.remember({
        tier: "semantic",
        kind: "decision",
        title: `Chunk ${i}`,
        text: `Imported passage ${unique(1000 + i)}`,
        source: "library",
        provenance: "imported-document",
      });
    }
    const items = memory.getSnapshot().items;
    const owner = items.filter((item) => item.title.startsWith("Owner fact"));
    expect(owner).toHaveLength(50);
    expect(owner.every((item) => item.tier === "semantic")).toBe(true);
    expect(items.filter((item) => item.provenance === "imported-document")).toHaveLength(500);
  });

  it("an overflowing row that was used is archived instead of vanishing", () => {
    const now = Date.now();
    const rows = Array.from({ length: 45 }, (_, i) => ({
      id: `mem-used-${i}`,
      tier: "working",
      title: `Scratch ${i}`,
      text: `scratch ${unique(i)}`,
      tags: [],
      source: "task/1",
      confidence: 0.6,
      createdAt: now,
      updatedAt: now - i,
      lastUsedAt: now,
      uses: 1,
      pinned: false,
    }));
    memory.import(JSON.stringify({ version: 1, items: rows }));
    const items = memory.getSnapshot().items.filter((item) => item.title.startsWith("Scratch"));
    expect(items).toHaveLength(45);
    expect(items.filter((item) => item.tier === "working")).toHaveLength(40);
    expect(items.filter((item) => item.tier === "archived")).toHaveLength(5);
  });

  it("an overflowing row nobody used still leaves, as before", () => {
    for (let i = 0; i < 45; i += 1) {
      memory.remember({
        tier: "working",
        kind: "working",
        title: `Idle ${i}`,
        text: `idle ${unique(i)}`,
        source: "task/1",
      });
    }
    const items = memory.getSnapshot().items.filter((item) => item.title.startsWith("Idle"));
    expect(items).toHaveLength(40);
  });

  it("an overflow keeps the more important rows, not only the newest", () => {
    memory.remember({
      tier: "working",
      kind: "working",
      title: "Important",
      text: `important ${unique(900)}`,
      source: "user",
      confidence: 1,
      verified: true,
    });
    for (let i = 0; i < 45; i += 1) {
      memory.remember({
        tier: "working",
        kind: "working",
        title: `Minor ${i}`,
        text: `minor ${unique(i)}`,
        source: "task/1",
        confidence: 0.3,
      });
    }
    expect(memory.getSnapshot().items.some((item) => item.title === "Important")).toBe(true);
  });
});
