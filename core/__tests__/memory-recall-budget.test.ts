/**
 * Recall never holds a turn and never overfills the prompt: the token cap truncates at a row boundary, a spoken turn gives
 * the kernel 400 ms and a typed turn 1500 ms on an injected clock, and a kernel that never answers costs the turn nothing
 * past that budget.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_RECALL_TOKENS,
  RECALL_BUDGET_MS,
  recallMemory,
  recallMemoryNow,
  recallTokens,
} from "../../src/lib/friday/brain/memory-recall";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { stubStoreMode, teach } from "./helpers/recall-fixture";

const prior = autonomy.getSnapshot().memoryRecallTokens;

/** A clock that reads 0 at the start of a recall and `later` on every read after. */
function clockAt(later: number) {
  let reads = 0;
  return () => (reads++ === 0 ? 0 : later);
}

describe("recall budget: tokens", () => {
  beforeEach(() => {
    memory.resetForTests();
    for (let n = 0; n < 10; n += 1) {
      // Distinct words per row, so the diversity step keeps all ten and only the token cap decides.
      const detail = Array.from({ length: 45 }, (_, i) => `det${n}x${i}`).join(" ");
      teach(`Report ${n}`, `quarterly report number ${n} ${detail}`);
    }
  });
  afterEach(() => autonomy.update({ memoryRecallTokens: prior }));

  it("ships a 2048-token default and the kernel's own time budgets", () => {
    expect(DEFAULT_RECALL_TOKENS).toBe(2048);
    expect(autonomy.getSnapshot().memoryRecallTokens).toBe(2048);
    expect(RECALL_BUDGET_MS).toEqual({ voice: 400, chat: 1500 });
  });

  it("never exceeds the cap and cuts at a row boundary", () => {
    const result = recallMemoryNow({
      prompt: "quarterly report",
      k: 8,
      maxTokens: 700,
      record: false,
    });
    expect(result.tokens).toBeLessThanOrEqual(700);
    expect(result.tokens).toBe(result.lines.reduce((sum, line) => sum + recallTokens(line), 0));
    expect(result.cut).toBeGreaterThan(0);
    expect(result.hits.length + result.cut).toBe(8);
    // Each line is a whole row, never a clipped one.
    result.hits.forEach((hit, index) => {
      expect(result.lines[index]).toBe(`[${hit.item.tier}] ${hit.item.title}: ${hit.item.text}`);
    });
    // And the rows kept are the best ranked ones, in rank order.
    const uncapped = recallMemoryNow({
      prompt: "quarterly report",
      k: 8,
      maxTokens: 8192,
      record: false,
    });
    expect(result.hits.map((hit) => hit.item.id)).toEqual(
      uncapped.hits.slice(0, result.hits.length).map((hit) => hit.item.id),
    );
  });

  it("shows nothing rather than overfill when one row alone is over the cap", () => {
    memory.resetForTests();
    teach("Huge", `enormous manual ${"x".repeat(3000)}`);
    const result = recallMemoryNow({ prompt: "enormous manual", maxTokens: 256, record: false });
    expect(result.hits).toEqual([]);
    expect(result.tokens).toBe(0);
    expect(result.cut).toBe(1);
  });

  it("measures the cap on the caller's own lines", () => {
    const result = recallMemoryNow({
      prompt: "quarterly report",
      k: 8,
      maxTokens: 256,
      format: (hit) => hit.item.title,
      record: false,
    });
    expect(result.hits.length).toBe(8);
    expect(result.lines[0]).toMatch(/^Report/);
  });

  it("honours the owner's Memory recall budget setting, inside its limits", () => {
    autonomy.update({ memoryRecallTokens: 512 });
    const small = recallMemoryNow({ prompt: "quarterly report", k: 8, record: false });
    expect(small.tokens).toBeLessThanOrEqual(512);
    autonomy.update({ memoryRecallTokens: 1 });
    const floor = recallMemoryNow({ prompt: "quarterly report", k: 8, record: false });
    expect(floor.tokens).toBeLessThanOrEqual(256);
    expect(floor.hits.length).toBeGreaterThan(0);
    autonomy.update({ memoryRecallTokens: 9_999_999 });
    const ceiling = recallMemoryNow({ prompt: "quarterly report", k: 8, record: false });
    expect(ceiling.tokens).toBeLessThanOrEqual(8192);
  });
});

describe("recall budget: time", () => {
  beforeEach(() => {
    memory.resetForTests();
    teach("Budget plan", "the budget plan covers rent and travel");
    stubStoreMode("dual");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a spoken turn that has used its 400 ms skips FTS and the vector index", async () => {
    const fts = vi.fn(async () => []);
    const vector = vi.fn(async () => []);
    const result = await recallMemory({
      prompt: "zebra crossing",
      mode: "voice",
      clock: clockAt(400),
      ftsSearch: fts,
      vectorQuery: vector,
      record: false,
    });
    expect(fts).not.toHaveBeenCalled();
    expect(vector).not.toHaveBeenCalled();
    // FTS was switched on and did not answer: the turn knows its recall is degraded.
    expect(result.degraded).toBe(true);
    expect(result.ms).toBe(400);
  });

  it("a typed turn has 1500 ms, so the same elapsed time still asks both", async () => {
    const fts = vi.fn(async () => []);
    const vector = vi.fn(async () => []);
    await recallMemory({
      prompt: "zebra crossing",
      mode: "chat",
      clock: clockAt(400),
      ftsSearch: fts,
      vectorQuery: vector,
      record: false,
    });
    expect(fts).toHaveBeenCalledTimes(1);
    expect(vector).toHaveBeenCalledTimes(1);
    const late = vi.fn(async () => []);
    await recallMemory({
      prompt: "zebra crossing",
      mode: "chat",
      clock: clockAt(1500),
      ftsSearch: late,
      record: false,
    });
    expect(late).not.toHaveBeenCalled();
  });

  it("hands the kernel only the time that is left as its hard limit", async () => {
    let seen: number | undefined;
    await recallMemory({
      prompt: "budget plan",
      mode: "voice",
      clock: clockAt(150),
      ftsSearch: async (_q, _k, _p, timeoutMs) => {
        seen = timeoutMs;
        return [];
      },
      record: false,
    });
    expect(seen).toBe(250);
  });

  it("a kernel that never answers does not block the turn (injected race)", async () => {
    const never = new Promise<never>(() => undefined);
    const raced: number[] = [];
    const result = await recallMemory({
      prompt: "budget plan",
      mode: "voice",
      ftsSearch: () => never,
      vectorQuery: () => never,
      race: async (_work, ms, fallback) => {
        raced.push(ms);
        return fallback;
      },
      record: false,
    });
    expect(raced.length).toBeGreaterThan(0);
    expect(raced.every((ms) => ms <= 400)).toBe(true);
    expect(result.degraded).toBe(true);
    // The hot-cache floor answers on its own.
    expect(result.hits[0]?.item.title).toBe("Budget plan");
  });

  it("a kernel that never answers does not block the turn (real timer, small budget)", async () => {
    const never = new Promise<never>(() => undefined);
    const result = await recallMemory({
      prompt: "budget plan",
      mode: "voice",
      budgetMs: 25,
      ftsSearch: () => never,
      record: false,
    });
    expect(result.degraded).toBe(true);
    expect(result.hits[0]?.item.title).toBe("Budget plan");
  });

  it("a kernel that throws is the same as one that is slow", async () => {
    const result = await recallMemory({
      prompt: "budget plan",
      ftsSearch: async () => {
        throw new Error("kernel down");
      },
      record: false,
    });
    expect(result.degraded).toBe(true);
    expect(result.hits[0]?.item.title).toBe("Budget plan");
  });
});
