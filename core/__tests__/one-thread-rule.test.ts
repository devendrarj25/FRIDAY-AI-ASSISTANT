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

  it("property: voice + llm + interface never exceed the physical cores, on every PC from 2 to 64 cores", () => {
    for (let physical = 2; physical <= 64; physical += 1) {
      const r = topo.recommendThreads({ physicalCores: physical }, { role: "llm" });
      const { split } = r;
      const interfaceCore = split.ui; // 0 only when the interface shares the workers' cores (2 cores)
      expect(split.voice + split.llm + interfaceCore, `${physical} cores`).toBeLessThanOrEqual(
        physical,
      );
      expect(split.voice).toBeGreaterThanOrEqual(1);
      expect(split.llm).toBeGreaterThanOrEqual(1);
      // one number for the model: the role, the share and the launch budget agree
      expect(r.threads).toBe(split.llm);
      expect(r.generation).toBe(split.llm);
      expect(llama.threadBudget(physical, { physicalCores: physical })).toBeLessThanOrEqual(
        split.llm,
      );
      // the final reader runs before the model: its burst is never more than the two shares together
      expect(split.voiceBurst).toBe(split.voice + split.llm);
      expect(split.voiceBurst + interfaceCore).toBeLessThanOrEqual(physical);
    }
  });

  it("property: hybrid layouts keep voice + llm + the interface on an efficiency core inside P + E", () => {
    for (let p = 1; p <= 24; p += 1)
      for (const e of [1, 2, 4, 8, 16]) {
        const { split } = topo.recommendThreads(
          { physicalCores: p + e, performanceCores: p, efficiencyCores: e },
          { role: "llm" },
        );
        expect(split.ui).toBe(0); // the interface takes an efficiency core
        // 1P+1E (two cores in all) has no core to spare: the interface shares, as on any two-core PC
        expect(split.voice + split.llm + (p + e > 2 ? 1 : 0), `${p}P+${e}E`).toBeLessThanOrEqual(
          p + e,
        );
        expect(split.voice).toBeGreaterThanOrEqual(1);
        expect(split.llm).toBeGreaterThanOrEqual(1);
        // beyond four performance cores the model stays on performance cores only
        if (p > 4) expect(split.voice + split.llm).toBeLessThanOrEqual(p);
      }
  });

  it("the 16 GB floor PCs: a few cores keep the model at two threads or more and the final reader at three", () => {
    const four = topo.recommendThreads({ physicalCores: 4, logicalThreads: 8 }, { role: "llm" });
    expect([four.split.ui, four.split.voice, four.split.llm]).toEqual([1, 1, 2]);
    expect(four.split.voiceBurst).toBe(3);
    const six = topo.recommendThreads({ physicalCores: 6, logicalThreads: 12 }, { role: "llm" });
    expect(six.split.llm).toBe(4);
    // 2P + 8E (a thin-and-light laptop): the model borrows efficiency cores instead of running on one thread
    const hybrid = topo.recommendThreads(
      { physicalCores: 10, logicalThreads: 12, performanceCores: 2, efficiencyCores: 8 },
      { role: "llm" },
    );
    expect(hybrid.split.llm).toBe(4);
    expect(hybrid.threads).toBe(hybrid.split.llm);
    expect(
      llama.launchTuning(
        { cpu: { physicalCores: 10, performanceCores: 2, efficiencyCores: 8 } },
        { backend: "cpu" },
      ).threads,
    ).toBe(4);
  });

  it("coreEnv exports the steady share and the final reader's burst", () => {
    const env = topo.coreEnv({ physicalCores: 4, logicalThreads: 8 }, {}, {});
    expect(env.FRIDAY_VOICE_CORES).toBe("1");
    expect(env.FRIDAY_VOICE_BURST_CORES).toBe("3");
    const own = topo.coreEnv({ physicalCores: 4 }, {}, { FRIDAY_VOICE_BURST_CORES: "2" });
    expect(own).not.toHaveProperty("FRIDAY_VOICE_BURST_CORES");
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
