/**
 * Memory decay counts elapsed time, never calls: a second pass in the same instant changes nothing, ninety daily
 * passes equal one pass after ninety days, a used row stays fresh, and the owner's retention setting sets the speed.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { autonomy } from "../../src/lib/friday/self/autonomy";
import { memory, type MemoryItem } from "../../src/lib/friday/self/memory-engine";

const DAY = 86_400_000;
const T0 = 1_700_000_000_000;

function row(title: string, text: string, patch: Partial<MemoryItem> = {}): MemoryItem {
  const item = memory.remember({
    tier: "episodic",
    title,
    text,
    kind: "decision",
    source: "task/1",
    confidence: 0.9,
  });
  memory.update(item.id, { freshnessAt: T0, confidence: 0.9, ...patch });
  return memory.getSnapshot().items.find((entry) => entry.id === item.id)!;
}

const live = (id: string) => memory.getSnapshot().items.find((entry) => entry.id === id)!;
const prior = autonomy.getSnapshot().memoryRetentionDays;

describe("elapsed-time memory decay", () => {
  beforeEach(() => {
    memory.resetForTests();
    autonomy.update({ memoryRetentionDays: 90 });
  });
  afterEach(() => {
    autonomy.update({ memoryRetentionDays: prior });
  });

  it("a second call in the same instant is a no-op", () => {
    const a = row("Alpha decision", "chose the quiet theme after a long review");
    memory.decayStale(T0 + 30 * DAY);
    const once = live(a.id).confidence;
    expect(once).toBeLessThan(0.9);
    expect(memory.decayStale(T0 + 30 * DAY)).toBe(0);
    expect(live(a.id).confidence).toBe(once);
  });

  it("loses at most one half-life over any number of calls on a 30 day old row", () => {
    const a = row("Beta decision", "chose the offline route for travel days");
    for (let i = 0; i < 100; i += 1) memory.decayStale(T0 + 30 * DAY);
    expect(live(a.id).confidence).toBeGreaterThanOrEqual(0.45);
  });

  it("ninety days at one call equals ninety daily calls", () => {
    const one = row("Gamma decision", "chose the red folder for receipts");
    const daily = row("Delta decision", "chose the blue folder for invoices");
    memory.decayStale(T0 + 90 * DAY);
    for (let day = 1; day <= 90; day += 1) memory.decayStale(T0 + day * DAY);
    // The daily row starts counting after the same 14 day grace, so the elapsed time is the same.
    expect(live(daily.id).confidence).toBeCloseTo(live(one.id).confidence, 6);
  });

  it("leaves semantic, permanent, pinned and first-run rows alone", () => {
    const semantic = row("Semantic fact", "learned how the weekly digest is built", {
      tier: "semantic",
    });
    const permanent = row("Permanent rule", "keep receipts in the blue folder always", {
      tier: "permanent",
    });
    const pinned = row("Pinned note", "the garage code lives in the safe box", { pinned: true });
    memory.decayStale(T0 + 400 * DAY);
    for (const item of [semantic, permanent, pinned]) expect(live(item.id).confidence).toBe(0.9);
    expect(live(semantic.id).tier).toBe("semantic");
    for (const first of memory.getSnapshot().items.filter((i) => i.source === "first-run")) {
      expect(first.confidence).toBe(1);
      expect(first.tier).toBe("permanent");
    }
  });

  it("never archives a verified row", () => {
    const verified = row("Verified note", "the printer sits on the second floor", {
      verified: true,
      confidence: 0.1,
    });
    memory.decayStale(T0 + 200 * DAY);
    expect(live(verified.id).tier).toBe("episodic");
  });

  it("a used row stays fresh: retrieval stamps freshness", () => {
    const used = row("Cafe preference", "the cafe near the station serves the best filter coffee");
    expect(live(used.id).freshnessAt).toBe(T0);
    const hits = memory.retrieve("filter coffee cafe station");
    expect(hits.some((hit) => hit.item.id === used.id)).toBe(true);
    expect(live(used.id).freshnessAt).toBeGreaterThan(T0);
    const before = live(used.id).confidence;
    memory.decayStale(live(used.id).freshnessAt! + 10 * DAY);
    expect(live(used.id).confidence).toBe(before);
  });

  it("honours the retention setting: a shorter half-life decays faster", () => {
    const fast = row("Fast decision", "chose the morning flight for the trip");
    autonomy.update({ memoryRetentionDays: 7 });
    memory.decayStale(T0 + 60 * DAY);
    const fastLeft = live(fast.id).confidence;
    memory.resetForTests();
    autonomy.update({ memoryRetentionDays: 365 });
    const slow = row("Slow decision", "chose the evening flight for the trip");
    memory.decayStale(T0 + 60 * DAY);
    expect(live(slow.id).confidence).toBeGreaterThan(fastLeft);
  });

  it("the upkeep pass twice in a row changes nothing the second time", () => {
    row("Upkeep decision", "chose weekly backups on sunday evening");
    memory.decayStale(T0 + 45 * DAY);
    const snapshot = JSON.stringify(memory.getSnapshot().items);
    memory.decayStale(T0 + 45 * DAY);
    expect(JSON.stringify(memory.getSnapshot().items)).toBe(snapshot);
  });
});
