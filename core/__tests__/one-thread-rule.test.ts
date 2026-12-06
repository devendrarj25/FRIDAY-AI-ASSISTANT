import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const topo = require_("../../electron/cpu-topology.cjs");
const llama = require_("../../electron/llama-runtime.cjs");
const prio = require_("../../electron/process-priority.cjs");

describe("one thread rule", () => {
  it("never gives the interface, speech and model more than the physical cores", () => {
    for (const physical of [3, 4, 6, 8, 12, 16, 32, 64]) {
      const { split } = topo.recommendThreads({ physicalCores: physical }, { role: "llm" });
      expect(split.ui + split.voice + split.llm).toBeLessThanOrEqual(physical);
      expect(split.voice).toBeGreaterThanOrEqual(1);
      expect(split.llm).toBeGreaterThanOrEqual(1);
    }
  });

  it("a single core is shared by turns, never zero", () => {
    const { split } = topo.recommendThreads({ physicalCores: 1 }, { role: "llm" });
    expect(split.voice).toBe(1);
    expect(split.llm).toBe(1);
  });

  it("launchTuning and threadBudget follow the rule", () => {
    const facts = { cpu: { physicalCores: 8, logicalCores: 16 } };
    const split = topo.recommendThreads({ physicalCores: 8 }, { role: "llm" }).split;
    expect(llama.launchTuning(facts, { backend: "cpu" }).threads).toBe(split.llm);
    expect(llama.threadBudget(16, { physicalCores: 8 })).toBeLessThanOrEqual(split.llm);
    expect(llama.threadBudget(16)).toBe(8); // no topology: the old budget
  });

  it("an efficiency core hosts the interface on a hybrid chip", () => {
    const { split } = topo.recommendThreads(
      { physicalCores: 14, performanceCores: 6, efficiencyCores: 8 },
      { role: "llm" },
    );
    expect(split.ui).toBe(0);
    expect(split.voice + split.llm).toBeLessThanOrEqual(6);
  });

  it("workers drop to below-normal on Windows and the window is never touched", () => {
    const calls: Array<[number, number]> = [];
    const osModule = {
      constants: { priority: { PRIORITY_BELOW_NORMAL: 10, PRIORITY_NORMAL: 0 } },
      setPriority: (pid: number, level: number) => calls.push([pid, level]),
    };
    const on = prio.createPriorityManager({ osModule, env: {}, platform: "win32" });
    expect(on.lowerChild(4242, "language model server")).toBe(true);
    expect(on.lowerChild(process.pid)).toBe(false);
    expect(calls).toEqual([[4242, 10]]);
    const off = prio.createPriorityManager({ osModule, env: {}, platform: "linux" });
    expect(off.lowerChild(4242)).toBe(false);
    const disabled = prio.createPriorityManager({
      osModule,
      env: { FRIDAY_PRIORITY: "0" },
      platform: "win32",
    });
    expect(disabled.lowerChild(4242)).toBe(false);
  });
});
