/** The extra suites are fixed, offline and honest: they report their misses and they are repeatable. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSuiteHistoryForTests,
  describeSuites,
  passAllOfK,
  recordSuite,
  runAllSuites,
  runLongHorizonSuite,
  runRetrievalSuite,
  runHorizonLadder,
  runMemoryBenchSuite,
  parseSyntheticBench,
  runRoutingSuite,
  suiteHistory,
  suiteRate,
} from "../../src/lib/friday/self/eval-suites";
import {
  TaskGraphEngine,
  taskGraph,
  withRetryDelayScale,
} from "../../src/lib/friday/self/task-graph";

describe("the suites", () => {
  beforeEach(() => clearSuiteHistoryForTests());

  it("retrieval finds the right fact first, and the newest for a question about now", () => {
    const report = runRetrievalSuite();
    expect(report.tasks).toBe(12);
    expect(suiteRate(report)).toBeGreaterThanOrEqual(0.75);
    expect(report.extra["recallAt3"]).toBeGreaterThanOrEqual(0.9);
    // The two time-sensitive pairs must be right, not just the average.
    const text = report.misses.join(" ");
    expect(text).not.toContain("city-now");
    expect(text).not.toContain("city-before");
    expect(text).not.toContain("phone-now");
    expect(text).not.toContain("phone-earlier");
  });

  it("routing matches the route and effort to the kind of ask", () => {
    const report = runRoutingSuite();
    expect(report.tasks).toBe(8);
    expect(suiteRate(report)).toBeGreaterThanOrEqual(0.75);
  });

  it("long-horizon finishes, repeats only what failed, and shares earlier results", async () => {
    const report = await runLongHorizonSuite();
    expect(report).toMatchObject({ tasks: 3, passed: 3, misses: [] });
  });

  it("is the same every time it runs", async () => {
    const first = [runRetrievalSuite(), runRoutingSuite()];
    const second = [runRetrievalSuite(), runRoutingSuite()];
    expect(second).toEqual(first);
  });
});

describe("pass-k reliability", () => {
  it("counts only the tasks that passed on every run", async () => {
    const report = await passAllOfK(["steady", "flaky", "broken"], 3, async (task, attempt) =>
      task === "steady" ? true : task === "flaky" ? attempt !== 1 : false,
    );
    expect(report).toMatchObject({ tasks: 3, passed: 1 });
    expect(report.extra["passAtLeastOnce"]).toBeCloseTo(2 / 3);
    expect(report.misses).toEqual(["flaky: passed 2 of 3", "broken: passed 0 of 3"]);
  });

  it("limits k to ten and at least one", async () => {
    expect((await passAllOfK(["a"], 99, async () => true)).extra["k"]).toBe(10);
    expect((await passAllOfK(["a"], 0, async () => true)).extra["k"]).toBe(1);
  });
});

describe("history", () => {
  beforeEach(() => clearSuiteHistoryForTests());

  it("keeps a result per run and at most twelve per suite", () => {
    const base = { suite: "routing" as const, tasks: 8, misses: [], extra: {} };
    for (let n = 0; n < 15; n += 1) recordSuite({ ...base, passed: n % 9 }, 1000 + n);
    recordSuite({ ...base, suite: "retrieval", tasks: 12, passed: 11 }, 5000);
    expect(suiteHistory("routing")).toHaveLength(12);
    expect(suiteHistory("routing")[0]?.at).toBe(1003);
    expect(suiteHistory("retrieval")).toHaveLength(1);
  });

  it("is written by runAllSuites and described in plain lines", async () => {
    const reports = await runAllSuites();
    expect(suiteHistory()).toHaveLength(4);
    const text = describeSuites(reports);
    expect(text).toMatch(/gates: \d+\/\d+ \(notChecked 1\)/);
    expect(text).toMatch(/retrieval: \d+\/\d+ \[\d+–\d+% at 95%\]/);
    expect(text).toContain("retrieval:");
    expect(text).toContain("long-horizon: 3/3");
  });
});

describe("the offline suites do not sit out a real retry delay", () => {
  beforeEach(() => clearSuiteHistoryForTests());
  afterEach(() => vi.restoreAllMocks());

  const timed = async <T>(fn: () => Promise<T>) => {
    const started = performance.now();
    const value = await fn();
    return { value, ms: performance.now() - started };
  };

  it("the long-horizon suite is fast even when the shared retry delay is on", async () => {
    const long = await withRetryDelayScale(1, () => timed(() => runLongHorizonSuite()));
    expect(long.value).toMatchObject({ tasks: 3, passed: 3, misses: [] });
    expect(long.ms).toBeLessThan(1500);
    const ladder = await withRetryDelayScale(1, () => timed(() => runHorizonLadder([3, 6])));
    expect(ladder.value.report).toMatchObject({ tasks: 2, passed: 2 });
    expect(ladder.ms).toBeLessThan(1500);
  });

  it("runAllSuites is fast under a real retry delay", async () => {
    const all = await withRetryDelayScale(1, () => timed(() => runAllSuites()));
    expect(all.value).toHaveLength(4);
    expect(all.ms).toBeLessThan(1500);
  });

  it("the suites leave the shared retry delay and the shared engine alone", async () => {
    const before = taskGraph.list().length;
    await withRetryDelayScale(1, async () => {
      await runLongHorizonSuite();
      // An engine built after the run, in the same scope, still waits its real delay.
      const probe = new TaskGraphEngine();
      let n = 0;
      probe.registerRunner("goal", async () => {
        n += 1;
        return n === 1 ? { ok: false, result: "not yet" } : { result: "done", checked: true };
      });
      const { id } = probe.submit("probe", {
        maxAttempts: 3,
        nodes: [{ title: "probe", instruction: "probe" }],
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(probe.get(id)!.nodes[0]!.state).toBe("retrying");
      probe.dispose();
    });
    expect(taskGraph.list().length).toBe(before);
  });

  it("the suites dispose their engines", async () => {
    const disposed = vi.spyOn(TaskGraphEngine.prototype, "dispose");
    await runLongHorizonSuite();
    expect(disposed).toHaveBeenCalledTimes(3);
    await runHorizonLadder([3, 6]);
    expect(disposed).toHaveBeenCalledTimes(5);
  });
});

describe("the memory benchmark suite", () => {
  beforeEach(() => clearSuiteHistoryForTests());

  it("runs the synthetic corpus offline, passes, and leaks nothing", async () => {
    const bench = parseSyntheticBench(
      readFileSync(resolve(process.cwd(), "testing", "memory-bench", "synthetic.json"), "utf8"),
    );
    const result = await runMemoryBenchSuite({ bench, clock: () => 0 });
    expect(result.report.suite).toBe("memory-bench");
    expect(result.report.tasks).toBe(bench.questions.length);
    expect(result.report.passed).toBe(result.report.tasks);
    expect(result.report.extra["leaks"]).toBe(0);
    expect(result.failures).toEqual([]);
    expect(result.table).toMatch(/By category: fused governed recall/);
    expect(describeSuites([result.report])).toContain("memory-bench: ");
  }, 180_000);

  it("says so when there is no bench and no owner file, instead of passing", async () => {
    const result = await runMemoryBenchSuite({});
    expect(result.report).toMatchObject({ suite: "memory-bench", tasks: 0, passed: 0 });
    expect(result.failures).toEqual(["no bench was given"]);
  });
});
