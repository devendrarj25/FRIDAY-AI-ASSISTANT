import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CATEGORIES, coverage, runBank } from "../../src/lib/friday/self/benchmark-bank";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import {
  resetTaskGraphStore,
  TaskGraphEngine,
  taskGraph,
} from "../../src/lib/friday/self/task-graph";
import { DOMAIN_WEIGHTS } from "../../src/lib/friday/self/eval-stats";

describe("Brain Benchmark 1.0 category bank", () => {
  it("has twelve domains with at least five categories each and unique ids", () => {
    const ids = CATEGORIES.map((category) => category.id);
    expect(new Set(ids).size).toBe(ids.length);
    const rows = coverage();
    expect(rows).toHaveLength(Object.keys(DOMAIN_WEIGHTS).length);
    for (const row of rows) {
      expect(row.total, row.domain).toBeGreaterThanOrEqual(5);
      expect(row.app + row.tests + row.model + row.desktop + row.external).toBe(row.total);
    }
  });

  it("says where every category that is not scored in the app is checked", () => {
    for (const category of CATEGORIES) {
      if (category.backing === "app") expect(category.run, category.id).toBeTypeOf("function");
      else expect(category.where?.length ?? 0, category.id).toBeGreaterThan(10);
    }
  });

  it("scores every in-app category and finds them all passing on the shipped code", async () => {
    const results = await runBank();
    const apps = CATEGORIES.filter((category) => category.backing === "app");
    expect(results).toHaveLength(apps.length);
    const floorOf = (id: string) => apps.find((category) => category.id === id)?.floor ?? 1;
    const failing = results
      .filter((row) => row.total === 0 || row.passed / row.total < floorOf(row.id))
      .map((row) => `${row.id} ${row.passed}/${row.total}`);
    expect(failing).toEqual([]);
  });

  it("points only at test files that exist", async () => {
    const { existsSync, readdirSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const root = resolve(__dirname, "../..");
    const core = readdirSync(resolve(root, "core/__tests__"));
    for (const category of CATEGORIES.filter((c) => c.backing === "tests")) {
      const named = [
        ...(category.where ?? "").matchAll(/((?:core\/__tests__|kernel\/tests)\/[\w*.-]+)/g),
      ].map((m) => m[1] as string);
      for (const file of named) {
        if (file.includes("*")) {
          const [dir, pattern] = [
            file.slice(0, file.lastIndexOf("/")),
            file.slice(file.lastIndexOf("/") + 1),
          ];
          const re = new RegExp("^" + pattern.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$");
          const names = dir === "core/__tests__" ? core : readdirSync(resolve(root, dir));
          expect(
            names.some((n) => re.test(n)),
            `${category.id}: ${file}`,
          ).toBe(true);
        } else {
          expect(existsSync(resolve(root, file)), `${category.id}: ${file}`).toBe(true);
        }
      }
    }
  });
});

describe("a benchmark run leaves the retry delay of real graphs alone", () => {
  const retryCategory = () => CATEGORIES.find((category) => category.id === "long-horizon-resume")!;
  const flakyRunner = (counter: { tries: number }) => async () => {
    counter.tries += 1;
    return counter.tries === 1
      ? { ok: false, result: "not yet" }
      : { result: "done", checked: true };
  };
  /** Runs the category on the fake clock in 10 ms steps; `during` runs once after the first step. */
  const runOnFakeClock = async (during?: () => void): Promise<number> => {
    const started = Date.now();
    let finished = false;
    const run = Promise.resolve(retryCategory().run!()).then(() => {
      finished = true;
    });
    for (let step = 0; step < 150 && !finished; step += 1) {
      await vi.advanceTimersByTimeAsync(10);
      if (step === 0) {
        expect(finished).toBe(false);
        during?.();
      }
    }
    await run;
    return Date.now() - started;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-05T10:00:00Z"));
    resetTaskGraphStore();
    autonomy.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    autonomy.reset();
  });

  it("keeps the retry delay of the shared engine while a benchmark runs", async () => {
    const shared = { tries: 0 };
    taskGraph.registerRunner("goal", flakyRunner(shared));
    let id = "";
    // The real graph fails while the bank is running: its delay must still be the full backoff.
    const elapsed = await runOnFakeClock(() => {
      id = taskGraph.submit("check", {
        maxAttempts: 3,
        nodes: [{ title: "check", instruction: "check" }],
      }).id;
    });
    expect(elapsed).toBeLessThan(1500);
    expect(shared.tries).toBe(1);
    expect(taskGraph.get(id)!.nodes[0]!.state).toBe("retrying");
    expect(taskGraph.get(id)!.nodes[0]!.retryDelayMs).toBe(2000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(shared.tries).toBe(2);
    expect(taskGraph.get(id)!.state).toBe("completed");
  });

  it("bank engines retry without waiting and the module value stays at 1", async () => {
    const elapsed = await runOnFakeClock();
    // Its own engines never sit out a 2 s retry delay (the suite has a step that fails once).
    expect(elapsed).toBeLessThan(1500);
    const after = new TaskGraphEngine();
    const counter = { tries: 0 };
    after.registerRunner("goal", flakyRunner(counter));
    const { id } = after.submit("check", {
      maxAttempts: 3,
      nodes: [{ title: "check", instruction: "check" }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(counter.tries).toBe(1);
    expect(after.get(id)!.nodes[0]!.state).toBe("retrying");
  });
});
