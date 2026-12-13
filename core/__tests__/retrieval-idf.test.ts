/**
 * BM25 with the pool's own statistics: a rare word outranks a word every row holds, and a short row beats a padded one
 * at equal counts. The two-argument call every old caller makes is unchanged.
 */
import { describe, expect, it } from "vitest";

import { bm25Lite, bm25Stats, rankByRetrieval } from "../../src/lib/friday/brain/retrieval";

const words = (text: string) => text.split(" ");

describe("bm25 with real statistics", () => {
  it("keeps the old call exactly: a fixed idf prior and an average length of 40", () => {
    const k1 = 1.2;
    const b = 0.75;
    const dl = 3;
    const expected = Math.log(2.5) * ((1 * (k1 + 1)) / (1 + k1 * (1 - b + b * (dl / 40))));
    expect(bm25Lite(["owner"], words("owner likes chai"))).toBeCloseTo(expected, 12);
    expect(bm25Lite(["owner"], words("owner likes chai"), 40)).toBeCloseTo(expected, 12);
    expect(bm25Lite([], words("a b"))).toBe(0);
    expect(bm25Lite(["a"], [])).toBe(0);
  });

  it("counts documents, their average length and how many hold each term", () => {
    const stats = bm25Stats([words("a b c"), words("a b"), words("a")]);
    expect(stats.docs).toBe(3);
    expect(stats.avgDl).toBe(2);
    expect(stats.df.get("a")).toBe(3);
    expect(stats.df.get("c")).toBe(1);
    expect(bm25Stats([]).docs).toBe(0);
  });

  it("scores a rare term above a common one", () => {
    const docs = [
      ...Array.from({ length: 6 }, () => words("owner likes chai")),
      words("owner plays saxophone"),
    ];
    const stats = bm25Stats(docs);
    const common = bm25Lite(["owner"], docs[0]!, stats.avgDl, stats);
    const rare = bm25Lite(["saxophone"], docs[6]!, stats.avgDl, stats);
    expect(rare).toBeGreaterThan(common * 2);
    // With both words in the question, the row holding the rare one wins over a row holding only the common one.
    const query = ["owner", "saxophone"];
    expect(bm25Lite(query, docs[6]!, stats.avgDl, stats)).toBeGreaterThan(
      bm25Lite(query, docs[0]!, stats.avgDl, stats),
    );
  });

  it("uses the real average length: the same count scores higher in a shorter row", () => {
    const docs = [words("tea"), words("tea " + "pad ".repeat(30).trim()), words("coffee")];
    const stats = bm25Stats(docs);
    expect(bm25Lite(["tea"], docs[0]!, stats.avgDl, stats)).toBeGreaterThan(
      bm25Lite(["tea"], docs[1]!, stats.avgDl, stats),
    );
  });

  it("never returns a negative or non-finite score, even for a term every row holds", () => {
    const docs = Array.from({ length: 5 }, () => words("same words here"));
    const stats = bm25Stats(docs);
    const score = bm25Lite(["same"], docs[0]!, stats.avgDl, stats);
    expect(Number.isFinite(score)).toBe(true);
    expect(score).toBeGreaterThan(0);
  });

  it("lets the ranker place the row with the rare word first", () => {
    const base = { confidence: 0.8, updatedAt: 1_000, source: "user", tags: [] as string[] };
    const rows = [
      ...Array.from({ length: 5 }, (_, n) => ({
        id: `c${n}`,
        title: "Habit",
        text: "the owner takes a walk",
        ...base,
      })),
      { id: "rare", title: "Habit", text: "the owner plays the saxophone", ...base },
    ];
    const hits = rankByRetrieval(rows, "owner saxophone walk", (row) => row, {
      k: 3,
      minScore: 0.05,
      now: 2_000,
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.item.id).toBe("rare");
  });
});
