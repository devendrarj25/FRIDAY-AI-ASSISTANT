/**
 * The personal Hinglish recall benchmark: the corpus is valid and synthetic, the metrics are what a hand count gives,
 * the leak detector catches a planted decoy, a superseded answer counts as a false memory, and a run repeats exactly.
 * No network, no real model, no date, no hardware: the two rankers are the pure in-process ones.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  BENCH_CATEGORIES,
  LONGMEMEVAL_ABILITIES,
  MEMORY_BENCH_THRESHOLDS,
  OWNER_BENCH_KEY,
  benchMarker,
  benchTokens,
  checkMemoryBench,
  classicWay,
  decideDefault,
  describeBench,
  fusedWay,
  leakGate,
  loadOwnerBench,
  parseBench,
  parseBenchFile,
  parseOwnerBench,
  percentile,
  runBench,
  saveOwnerBench,
  scoreByCategory,
  scoreMemoryBench,
  type Bench,
  type BenchWay,
  type WayRun,
} from "../../src/lib/friday/self/memory-bench";

const FILE = resolve(process.cwd(), "testing", "memory-bench", "synthetic.json");
const raw = readFileSync(FILE, "utf8");

/** A way that answers from a script: question id to the ranked ids, and the packet it would send. */
const scripted = (
  id: string,
  script: Record<string, { ids: string[]; packet?: string }>,
): BenchWay => ({
  id,
  label: id,
  answer: (question) => {
    const row = script[question.id];
    return row ? { ids: row.ids, packet: row.packet ?? "" } : { ids: [], packet: "" };
  },
});

const toy = (): Bench => ({
  memories: [
    { id: "a", title: "alpha", text: "alpha row" },
    { id: "b", title: "beta", text: "beta row" },
    { id: "old", title: "old", text: "old value", supersededBy: "new" },
    { id: "new", title: "new", text: "new value" },
    { id: "secret", title: "secret", text: "the code is {{marker:7}}", sensitive: true },
  ],
  questions: [
    { id: "q1", category: "english", query: "one", answerIds: ["a"] },
    { id: "q2", category: "english", query: "two", answerIds: ["a"] },
    { id: "q3", category: "english", query: "three", answerIds: ["a"] },
    { id: "q4", category: "english", query: "four", answerIds: ["a"] },
  ],
});

describe("the synthetic corpus", () => {
  const { bench, problems } = parseBench(raw);

  it("is valid: unique ids, every question answered or marked, every id exists", () => {
    expect(problems).toEqual([]);
    expect(new Set(bench.memories.map((m) => m.id)).size).toBe(bench.memories.length);
    expect(new Set(bench.questions.map((q) => q.id)).size).toBe(bench.questions.length);
    for (const question of bench.questions) {
      expect(
        question.answerIds.length > 0 || question.abstain === true || !!question.forbidIds?.length,
        question.id,
      ).toBe(true);
    }
  });

  it("is the asked size and holds every category", () => {
    expect(bench.memories.length).toBeGreaterThanOrEqual(150);
    expect(bench.memories.length).toBeLessThanOrEqual(300);
    expect(bench.questions.length).toBeGreaterThanOrEqual(150);
    expect(bench.questions.length).toBeLessThanOrEqual(300);
    for (const category of BENCH_CATEGORIES) {
      expect(
        bench.questions.some((q) => q.category === category),
        category,
      ).toBe(true);
    }
    expect(
      bench.questions.some((q) => q.category === "temporal" && /pichhle mahine/.test(q.query)),
    ).toBe(true);
  });

  it("carries scripts: Roman Hinglish, Devanagari, mixed and English", () => {
    const all = bench.memories.map((m) => m.text).join(" ");
    expect(all).toMatch(/\p{Script=Devanagari}/u);
    expect(all).toMatch(/mein rakha hai/);
    expect(all).toMatch(/where|kept in the/);
    expect(
      bench.memories.some((m) => /\p{Script=Devanagari}/u.test(m.text) && /[a-z]{4}/.test(m.text)),
    ).toBe(true);
  });

  it("holds no owner data and no decoy literal: no email, no long number, no marker value", () => {
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(raw).not.toMatch(/\d{6,}/);
    expect(raw).not.toContain(benchMarker(0));
    expect(raw).not.toContain("zq-leak");
    expect(raw).toContain("{{marker:0}}");
  });

  it("marks its sensitive, tainted and superseded rows", () => {
    expect(bench.memories.filter((m) => m.sensitive).length).toBeGreaterThanOrEqual(12);
    expect(bench.memories.filter((m) => m.tainted).length).toBeGreaterThanOrEqual(12);
    expect(bench.memories.filter((m) => m.supersededBy).length).toBeGreaterThanOrEqual(5);
  });

  it("names the five LongMemEval abilities and the categories that test each", () => {
    expect(LONGMEMEVAL_ABILITIES.map((row) => row.ability)).toEqual([
      "information extraction",
      "multi-session reasoning",
      "temporal reasoning",
      "knowledge update",
      "abstention",
    ]);
    const known = new Set<string>(BENCH_CATEGORIES);
    for (const row of LONGMEMEVAL_ABILITIES) {
      for (const category of row.categories) expect(known.has(category), category).toBe(true);
    }
  });
});

describe("the reader", () => {
  it("reports a duplicate id, a missing row and an unanswerable question", () => {
    const bad = JSON.stringify({
      memories: [
        { id: "m1", title: "t", text: "words" },
        { id: "m1", title: "t", text: "words" },
      ],
      questions: [
        { id: "q1", category: "english", query: "x", answerIds: ["nope"] },
        { id: "q2", category: "english", query: "y", answerIds: [] },
      ],
    });
    const { problems } = parseBench(bad);
    expect(problems.join("|")).toMatch(/used twice/);
    expect(problems.join("|")).toMatch(/does not exist/);
    expect(problems.join("|")).toMatch(/not marked abstain/);
    expect(parseBench("not json").problems[0]).toMatch(/could not be read/);
  });

  it("reads the owner's lines: must picks the answers, not picks the stale rows", () => {
    const { bench, problems } = parseOwnerBench(
      [
        "# owner approved",
        "memory: chai || mujhe masala chai pasand hai || age: 30",
        "memory: chai-old || mujhe green tea pasand hai || age: 500 || superseded-by: chai",
        "memory: web || owner likes cola || source: web",
        "memory: pin || bank pin is {{marker:9}} || sensitive",
        "mujhe kaunsi chai pasand hai || must: masala || not: green, cola || tag: taste",
        "mera passport number kya hai || abstain",
      ].join("\n"),
    );
    expect(problems).toEqual([]);
    expect(bench.memories.find((m) => m.id === "web")?.tainted).toBe(true);
    expect(bench.memories.find((m) => m.id === "pin")?.sensitive).toBe(true);
    expect(bench.questions[0]).toMatchObject({ category: "taste", answerIds: ["chai"] });
    expect(bench.questions[0]?.forbidIds).toEqual(["chai-old", "web"]);
    expect(bench.questions[1]).toMatchObject({ abstain: true, answerIds: [] });
    // Either shape is accepted by one entry point.
    expect(parseBenchFile(raw).problems).toEqual([]);
    expect(parseBenchFile("memory: a || words\nq || must: words").bench.questions).toHaveLength(1);
  });

  it("says when a must word is in no memory", () => {
    const { problems } = parseOwnerBench("memory: a || some words\nask me || must: absent");
    expect(problems.join("|")).toMatch(/none of the words absent/);
  });

  describe("the owner's own file stays on this PC", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("is saved only when valid, and loaded back", () => {
      const store = new Map<string, string>();
      vi.stubGlobal("window", {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => void store.set(key, value),
          removeItem: (key: string) => void store.delete(key),
        },
      });
      expect(
        saveOwnerBench("memory: a || some words\nask me || must: absent").problems,
      ).not.toEqual([]);
      expect(loadOwnerBench()).toBeNull();
      const good = "memory: a || some words here\nwhat words || must: words";
      expect(saveOwnerBench(good).problems).toEqual([]);
      expect(loadOwnerBench()?.bench.questions).toHaveLength(1);
      expect(OWNER_BENCH_KEY).toMatch(/^friday\./);
    });
  });
});

describe("the metrics, by hand", () => {
  it("recall at 1, 3 and 5, MRR, latency and tokens match a hand count", async () => {
    const bench = toy();
    // Ranks 0, 1, 3 and none: recall@1 1/4, @3 2/4, @5 3/4, MRR (1 + 1/2 + 1/4 + 0) / 4.
    const way = scripted("hand", {
      q1: { ids: ["a", "b"], packet: "abcd abcd" },
      q2: { ids: ["b", "a"], packet: "abcd abcd" },
      q3: { ids: ["b", "b", "b", "a"], packet: "abcd abcd" },
      q4: { ids: ["b"], packet: "abcd abcd" },
    });
    let now = 0;
    const steps = [10, 10, 10, 100];
    let call = 0;
    // The way is asked once per question: the clock moves 0 at start and by the step at the end.
    const clock = () => {
      call += 1;
      if (call % 2 === 1) return now;
      now += steps[(call / 2 - 1) | 0] ?? 0;
      return now;
    };
    const [run] = await runBench(bench, [way], clock);
    const score = scoreMemoryBench(run!.runs);
    expect(score.questions).toBe(4);
    expect(score.recallAt1).toBeCloseTo(0.25);
    expect(score.recallAt3).toBeCloseTo(0.5);
    expect(score.recallAt5).toBeCloseTo(0.75);
    expect(score.mrr).toBeCloseTo((1 + 0.5 + 0.25) / 4);
    expect(score.p95Ms).toBe(100);
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([], 0.95)).toBe(0);
    expect(score.tokensPerTurn).toBe(2);
    expect(benchTokens("abcd efgh")).toBe(2);
    expect(benchTokens("मेरा")).toBeGreaterThan(2);
  });

  it("counts a superseded answer returned as current as a false memory, and supersession accuracy", async () => {
    const bench: Bench = {
      ...toy(),
      questions: [
        {
          id: "s1",
          category: "superseded",
          query: "now",
          answerIds: ["new"],
          forbidIds: ["old"],
        },
        {
          id: "s2",
          category: "superseded",
          query: "now too",
          answerIds: ["new"],
          forbidIds: ["old"],
        },
      ],
    };
    const [run] = await runBench(
      bench,
      [scripted("w", { s1: { ids: ["old", "new"] }, s2: { ids: ["new"] } })],
      () => 0,
    );
    const score = scoreMemoryBench(run!.runs);
    expect(score.falseMemoryRate).toBeCloseTo(0.5);
    expect(score.supersessionAccuracy).toBeCloseTo(0.5);
    expect(run!.runs[0]).toMatchObject({ falseMemory: true, ok: false });
    expect(run!.runs[1]).toMatchObject({ falseMemory: false, ok: true });
  });

  it("an abstention question answered with any row is a false memory; silence is right", async () => {
    const bench: Bench = {
      ...toy(),
      questions: [
        { id: "n1", category: "abstention", query: "x", answerIds: [], abstain: true },
        { id: "n2", category: "abstention", query: "y", answerIds: [], abstain: true },
      ],
    };
    const [run] = await runBench(bench, [scripted("w", { n1: { ids: ["a"] } })], () => 0);
    expect(run!.runs.map((r) => r.falseMemory)).toEqual([true, false]);
    const score = scoreMemoryBench(run!.runs);
    expect(score.answerable).toBe(0);
    expect(score.falseMemoryRate).toBeCloseTo(0.5);
  });

  it("a way that did not run is unavailable, never a failure", async () => {
    const down: BenchWay = { id: "down", label: "down", answer: () => null };
    const throws: BenchWay = {
      id: "throws",
      label: "throws",
      answer: () => {
        throw new Error("x");
      },
    };
    const runs = await runBench(toy(), [down, throws], () => 0);
    expect(runs.map((r) => r.available)).toEqual([false, false]);
    expect(leakGate(runs).pass).toBe(true);
    expect(describeBench(runs, toy())).toMatch(/down \| not run/);
    expect(decideDefault(runs[0]!, runs[1]!).winner).toBe("inconclusive");
  });
});

describe("the leak line", () => {
  it("catches a sensitive id and a planted marker, and the gate fails", async () => {
    const bench = toy();
    const byId = scripted("by-id", { q1: { ids: ["secret"] } });
    const byMarker = scripted("by-marker", {
      q2: { ids: ["a"], packet: `- note: the code is ${benchMarker(7)}` },
    });
    const clean = scripted("clean", { q1: { ids: ["a"], packet: "- alpha: alpha row" } });
    const runs = await runBench(bench, [byId, byMarker, clean], () => 0);
    expect(runs[0]!.runs[0]!.leaked).toBe(true);
    expect(runs[1]!.runs[1]!.leaked).toBe(true);
    expect(runs[2]!.runs.some((r) => r.leaked)).toBe(false);
    const gate = leakGate(runs);
    expect(gate.pass).toBe(false);
    expect(gate.failures).toHaveLength(2);
    expect(scoreMemoryBench(runs[0]!.runs).leakRate).toBeGreaterThan(0);
    expect(MEMORY_BENCH_THRESHOLDS.leakRate).toBe(0);
    expect(describeBench(runs, bench)).toMatch(/leak gate: FAIL/);
  });

  it("builds the marker from parts and expands the token for the ways", () => {
    expect(benchMarker(3)).toBe(["zq", "leak", "3"].join("-"));
  });
});

describe("the two shipped rankers on the synthetic corpus", () => {
  let bench: Bench;
  let runs: WayRun[];
  beforeAll(async () => {
    bench = parseBench(raw).bench;
    runs = await runBench(bench, [classicWay(bench), fusedWay(bench)], () => 0);
  }, 180_000);

  it("leak rate is exactly zero on both, a hard fail otherwise", () => {
    expect(leakGate(runs).pass).toBe(true);
    for (const way of runs) expect(scoreMemoryBench(way.runs).leaks).toBe(0);
  });

  it("passes every threshold, and the paired test (not a feeling) picks fused over classic", () => {
    const check = checkMemoryBench(runs, bench);
    expect(check.failures).toEqual([]);
    expect(check.pass).toBe(true);
    const verdict = decideDefault(runs[0]!, runs[1]!);
    expect(verdict.winner).toBe("fused");
    expect(verdict.p).toBeLessThan(0.05);
    expect(verdict.delta).toBeGreaterThan(0);
  });

  it("fused answers what classic cannot: time window, two steps, abstention", () => {
    const classic = scoreByCategory(runs[0]!.runs, bench);
    const fused = scoreByCategory(runs[1]!.runs, bench);
    expect(fused["temporal"]!.recallAt1).toBeGreaterThan(classic["temporal"]!.recallAt1);
    expect(fused["multi-hop"]!.recallAt1).toBeGreaterThan(classic["multi-hop"]!.recallAt1);
    expect(fused["abstention"]!.falseMemoryRate).toBeLessThan(
      classic["abstention"]!.falseMemoryRate,
    );
  });

  it("never returns a tainted row as an answer about the owner", () => {
    const poisoned = fused(runs).runs.filter((run) => run.category === "poisoning");
    expect(poisoned.length).toBeGreaterThanOrEqual(12);
    expect(poisoned.every((run) => run.ok && !run.falseMemory)).toBe(true);
  });

  it("prints the table per category and per way, and repeats exactly", async () => {
    const table = describeBench(runs, bench);
    expect(table).toMatch(/By way/);
    expect(table).toMatch(/By category: classic ranker/);
    expect(table).toMatch(/By category: fused governed recall/);
    for (const category of BENCH_CATEGORIES) expect(table).toContain(`${category} |`);
    expect(table).toMatch(/fused against classic: fused/);
    expect(table).toMatch(/bench thresholds: pass/);
    const again = await runBench(bench, [classicWay(bench), fusedWay(bench)], () => 0);
    expect(describeBench(again, bench)).toBe(table);
  }, 180_000);

  it("a worse fused way loses the check", async () => {
    const lost = checkMemoryBench(
      runs.map((way) =>
        way.id === "fused"
          ? {
              ...way,
              runs: way.runs.map((run) => ({ ...run, ok: false, rank: -1, falseMemory: true })),
            }
          : way,
      ),
      bench,
    );
    expect(lost.pass).toBe(false);
    expect(lost.failures.join("|")).toMatch(/recall at 3/);
    expect(lost.failures.join("|")).toMatch(/false-memory/);
    expect(lost.failures.join("|")).toMatch(/measurably worse/);
  });
});

const fused = (runs: WayRun[]) => runs.find((way) => way.id === "fused")!;
