/**
 * Governed recall on a fixed corpus: the hot cache is the floor, FTS5 and the vector index add to it, the lists are
 * fused with reciprocal rank fusion, a row only FTS or vectors found needs the vector gate or real word overlap, and the
 * vector index is asked only when the cheap tier is weak. With no kernel the order is the hot cache's, exactly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recallMemory, recallMemoryNow } from "../../src/lib/friday/brain/memory-recall";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { ownRows, stubStoreMode, teach } from "./helpers/recall-fixture";

const id = (title: string) => memory.getSnapshot().items.find((item) => item.title === title)!.id;

function corpus() {
  memory.resetForTests();
  teach("Budget plan", "the budget plan covers rent groceries and travel");
  teach("Budget review", "monthly budget review happens on the first sunday");
  teach("Travel", "travel budget for the goa trip is fixed");
  teach("Garden", "tomatoes need water every morning");
  teach("Café", "the espresso machine descaling reminder");
}

describe("governed recall: fusion", () => {
  beforeEach(corpus);
  afterEach(() => vi.unstubAllGlobals());

  it("with no kernel the order is the hot cache's, and FTS is never asked", async () => {
    stubStoreMode("json");
    const fts = vi.fn(async () => null);
    const floor = memory.retrieve("monthly budget review", 6, { touch: false });
    const result = await recallMemory({
      prompt: "monthly budget review",
      k: 6,
      ftsSearch: fts,
      record: false,
    });
    expect(fts).not.toHaveBeenCalled();
    expect(result.hits.map((hit) => hit.item.id)).toEqual(floor.map((hit) => hit.item.id));
    expect(result.channels).toEqual(["lexical"]);
    expect(result.degraded).toBe(false);
    // The synchronous entry point is the same floor.
    expect(recallMemoryNow({ prompt: "monthly budget review", k: 6, record: false }).hits).toEqual(
      result.hits,
    );
  });

  it("agrees with FTS on a clear match and says which lists placed the row", async () => {
    stubStoreMode("dual");
    const target = memory.getSnapshot().items.find((item) => item.title === "Budget review")!;
    const result = await recallMemory({
      prompt: "monthly budget review",
      ftsSearch: async () => [target],
      record: false,
    });
    expect(result.hits[0]?.item.id).toBe(target.id);
    expect(result.channels).toContain("fts");
    expect(result.used[0]?.channels).toEqual(expect.arrayContaining(["lexical", "fts"]));
    expect(result.degraded).toBe(false);
  });

  it("puts a row both lists agree on ahead of a lexical leader FTS did not return", async () => {
    stubStoreMode("dual");
    const floor = memory.retrieve("budget travel rent", 6, { touch: false }).map((hit) => hit.item);
    expect(floor.length).toBeGreaterThan(2);
    const second = floor[1]!;
    const result = await recallMemory({
      prompt: "budget travel rent",
      ftsSearch: async () => [second],
      record: false,
    });
    expect(result.hits[0]?.item.id).toBe(second.id);
    // Nothing the floor found is lost by fusing.
    expect(new Set(result.hits.map((hit) => hit.item.id))).toEqual(
      new Set(floor.map((item) => item.id)),
    );
  });

  it("lets an FTS-only row in only behind a vector hit (the gate)", async () => {
    stubStoreMode("dual");
    const stray = memory.getSnapshot().items.find((item) => item.title === "Café")!;
    const prompt = "monthly budget review";
    const without = await recallMemory({
      prompt,
      ftsSearch: async () => [stray],
      vectorHits: [{ title: "unrelated", snippet: "nothing", score: 0.3 }],
      record: false,
    });
    expect(without.hits.map((hit) => hit.item.id)).not.toContain(stray.id);
    const backed = await recallMemory({
      prompt,
      ftsSearch: async () => [stray],
      vectorHits: [{ title: stray.title, snippet: stray.text, score: 0.8, id: stray.id }],
      record: false,
    });
    expect(backed.hits.map((hit) => hit.item.id)).toContain(stray.id);
    const entry = backed.used.find((row) => row.id === stray.id)!;
    expect(entry.channels).toEqual(expect.arrayContaining(["fts", "vector"]));
  });

  it("asks the vector index only when the cheap tier is weak", async () => {
    stubStoreMode("json");
    const strong = vi.fn(async () => []);
    // Every word of the row's title and text is in the question: a strong lexical hit.
    teach("Espresso", "descale the espresso machine every month");
    const sure = await recallMemory({
      prompt: "descale the espresso machine every month",
      vectorQuery: strong,
      record: false,
    });
    expect(sure.grade).toBe("correct");
    expect(strong).not.toHaveBeenCalled();

    const weak = vi.fn(async () => []);
    const unsure = await recallMemory({
      prompt: "something about zebra crossing",
      vectorQuery: weak,
      record: false,
    });
    expect(unsure.grade).not.toBe("correct");
    expect(weak).toHaveBeenCalledTimes(1);

    // The caller already brought vector hits: no second query.
    const again = vi.fn(async () => []);
    await recallMemory({
      prompt: "something about zebra crossing",
      vectorHits: [{ title: "t", snippet: "s", score: 0.2 }],
      vectorQuery: again,
      record: false,
    });
    expect(again).not.toHaveBeenCalled();
  });

  it("uses what the vector index returned on escalation", async () => {
    stubStoreMode("json");
    const garden = memory.getSnapshot().items.find((item) => item.title === "Garden")!;
    const result = await recallMemory({
      prompt: "plants that thirst daily",
      vectorQuery: async () => [
        { title: garden.title, snippet: garden.text, score: 0.9, id: garden.id },
      ],
      record: false,
    });
    expect(result.hits.map((hit) => hit.item.id)).toContain(garden.id);
    expect(result.channels).toContain("vector");
  });

  it("keeps diversity: near-duplicates do not fill the list", async () => {
    stubStoreMode("dual");
    memory.resetForTests();
    teach("Rent A", "pay the monthly flat rent on the third");
    teach("Rent B", "pay the monthly flat rent on the third day");
    teach("Rent C", "pay the monthly flat rent on third");
    teach("Rent other", "flat rent receipts are filed in the green folder");
    const floor = memory.retrieve("flat rent", 3, { touch: false }).map((hit) => hit.item.id);
    const result = await recallMemory({
      prompt: "flat rent",
      k: 3,
      ftsSearch: async () => [],
      record: false,
    });
    expect(result.hits.map((hit) => hit.item.id)).toEqual(floor);
  });

  it("counts only the rows it showed, and keeps the packet as the latest retrieval", async () => {
    stubStoreMode("json");
    const before = new Map(memory.getSnapshot().items.map((item) => [item.id, item.uses]));
    const result = await recallMemory({ prompt: "monthly budget review", k: 2, now: 5_000 });
    expect(result.used.length).toBeGreaterThan(0);
    expect(result.used.length).toBe(result.hits.length);
    // Every shown row carries its id, tier, source and the lists that placed it.
    for (const row of result.used) {
      expect(row.id).toBeTruthy();
      expect(row.tier).toBeTruthy();
      expect(row.source).toBe("user");
      expect(row.channels.length).toBeGreaterThan(0);
    }
    const shown = new Set(result.used.map((row) => row.id));
    for (const item of memory.getSnapshot().items) {
      expect(item.uses - (before.get(item.id) ?? 0)).toBe(shown.has(item.id) ? 1 : 0);
    }
    const last = memory.lastRetrieval();
    expect(last.ids).toEqual(result.used.map((row) => row.id));
    expect(last.packet?.used).toEqual(result.used);
    expect(last.packet?.tokens).toBe(result.tokens);
    expect(ownRows(result.hits).length).toBe(result.hits.length);
    expect(id("Budget review")).toBeTruthy();
  });

  it("recall that shows nothing records nothing", async () => {
    stubStoreMode("json");
    memory.noteRecall([id("Garden")], undefined, 1);
    const result = await recallMemory({ prompt: "zxqv plork", k: 3 });
    expect(result.hits).toEqual([]);
    expect(memory.lastRetrieval().ids).toEqual([id("Garden")]);
  });
});
