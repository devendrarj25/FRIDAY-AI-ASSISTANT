import { describe, expect, it } from "vitest";
import {
  DREAM_MIN_RUNS,
  RECURRING_PREFERENCE_MIN_USES,
  dreamsFrom,
  recurringPreferences,
} from "../../src/lib/friday/self/dreaming";
import type { MemoryItem } from "../../src/lib/friday/self/memory-engine";
import type { Experience } from "../../src/lib/friday/self/task-ledger";

const NOW = Date.UTC(2026, 9, 31);
const row = (n: number, over: Partial<Experience> = {}): Experience =>
  ({
    id: `e${n}`,
    taskId: `t${n}`,
    at: NOW - n * 3600_000,
    kind: "chat",
    title: "Summarise a PDF",
    approach: "extract→summarise",
    domains: [],
    models: [{ id: "local-a", kind: "local" }],
    tools: ["fs.extract"],
    attempted: "",
    success: true,
    verified: true,
    ms: 10,
    ...over,
  }) as Experience;

describe("dreaming pass", () => {
  it("proposes an approach that recurred and was verified", () => {
    const dreams = dreamsFrom([row(1), row(2), row(3)], NOW);
    expect(dreams).toHaveLength(1);
    expect(dreams[0]?.count).toBe(3);
    expect(dreams[0]?.tools).toEqual(["fs.extract"]);
  });

  it("needs enough runs, and only checked successes", () => {
    expect(DREAM_MIN_RUNS).toBe(3);
    expect(dreamsFrom([row(1), row(2)], NOW)).toHaveLength(0);
    expect(dreamsFrom([row(1), row(2), row(3, { verified: false })], NOW)).toHaveLength(0);
    expect(dreamsFrom([row(1), row(2), row(3, { success: false })], NOW)).toHaveLength(0);
  });

  it("ignores runs outside the window", () => {
    const old = (n: number) => row(n, { at: NOW - 30 * 24 * 3600_000 });
    expect(dreamsFrom([old(1), old(2), old(3)], NOW)).toHaveLength(0);
  });
});

describe("recurring preferences handed to the memory consolidator", () => {
  const pref = (id: string, over: Partial<MemoryItem> = {}): MemoryItem => ({
    id,
    tier: "permanent",
    title: id,
    text: `i prefer ${id}`,
    tags: [],
    source: "chat",
    confidence: 0.9,
    createdAt: NOW - 5 * 24 * 3600_000,
    updatedAt: NOW - 24 * 3600_000,
    lastUsedAt: NOW - 24 * 3600_000,
    uses: RECURRING_PREFERENCE_MIN_USES,
    pinned: false,
    kind: "preference",
    verified: true,
    ...over,
  });

  it("lists only live, verified, owner-trusted preferences the owner keeps coming back to", () => {
    const rows = [
      pref("keeps"),
      pref("once", { uses: 1 }),
      pref("unverified", { verified: false }),
      pref("outside", { taint: true }),
      pref("private", { sensitivity: "sensitive" }),
      pref("archived", { tier: "archived" }),
      pref("replaced", { supersededAt: NOW }),
      pref("old", { updatedAt: NOW - 90 * 24 * 3600_000, lastUsedAt: 0 }),
      pref("a-fact", { kind: "semantic" }),
    ];
    expect(recurringPreferences(rows, NOW)).toEqual(["keeps"]);
  });

  it("is deterministic and writes nothing", () => {
    const rows = [pref("b"), pref("a")];
    expect(recurringPreferences(rows, NOW)).toEqual(["a", "b"]);
    expect(recurringPreferences([...rows].reverse(), NOW)).toEqual(["a", "b"]);
    expect(JSON.stringify(rows)).toBe(JSON.stringify([pref("b"), pref("a")]));
  });
});
