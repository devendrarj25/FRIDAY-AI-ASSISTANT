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

  it("the 8 GB floor PCs: a few cores keep the model at two threads or more and the final reader at three", () => {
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

  it("with the model on the graphics card its idle cores go to the ear and the voice, one stays for the window", () => {
    const on = (cores: number) =>
      topo.recommendThreads({ physicalCores: cores }, { role: "all", llmOn: "gpu" }).split;
    // The owner's PC: 8 cores, the brain on the card.
    expect(on(8)).toMatchObject({ ui: 1, voice: 6, llm: 1, voiceBurst: 7 });
    expect(on(4)).toMatchObject({ ui: 1, voice: 2, llm: 1 });
    for (let cores = 1; cores <= 64; cores += 1) {
      const split = on(cores);
      expect(split.voice).toBeGreaterThanOrEqual(1);
      expect(split.voice).toBeLessThanOrEqual(6);
      if (cores >= 2) expect(split.ui + split.voice + split.llm).toBeLessThanOrEqual(cores);
      // The share is never smaller than with a brain on the processor.
      const cpu = topo.recommendThreads({ physicalCores: cores }, { role: "all" }).split;
      expect(split.voice, `${cores} cores`).toBeGreaterThanOrEqual(cpu.voice);
    }
    const env = topo.coreEnv({ physicalCores: 8 }, { llmOn: "gpu" }, {});
    expect(env).toMatchObject({ FRIDAY_VOICE_CORES: "6", FRIDAY_VOICE_BURST_CORES: "7" });
  });

  it("from 8 cores the speech stack has three cores even beside a brain on the processor", () => {
    expect(topo.recommendThreads({ physicalCores: 8 }, { role: "all" }).split).toMatchObject({
      ui: 1,
      voice: 3,
      llm: 4,
    });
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

  it("the ear is normal while a voice session listens and below normal outside it; other helpers never move", () => {
    const calls: Array<[number, number]> = [];
    const osModule = {
      constants: { priority: { PRIORITY_BELOW_NORMAL: 10, PRIORITY_NORMAL: 0 } },
      setPriority: (pid: number, level: number) => calls.push([pid, level]),
    };
    const p = prio.createPriorityManager({ osModule, env: {}, platform: "win32" });
    expect(p.trackEar(11, "stt")).toBe(true);
    expect(p.trackEar(12, "sandbox")).toBe(false);
    expect(calls).toEqual([[11, 10]]);
    expect(p.setVoiceLive(true)).toEqual([11]);
    expect(p.setVoiceLive(true)).toEqual([]); // the same state again does nothing
    p.trackEar(13, "wake"); // a worker that starts during the session is live from the first moment
    expect(p.setVoiceLive(false)).toEqual([11, 13]);
    expect(calls).toEqual([
      [11, 10],
      [11, 0],
      [13, 0],
      [11, 10],
      [13, 10],
    ]);
    p.untrackEar(11);
    expect(p.setVoiceLive(true)).toEqual([13]);
  });

  it("dropped frames and tight memory never lower a live ear, and lift one that was lowered before", () => {
    const calls: Array<[number, number]> = [];
    const y = topo.createInferenceYield({
      env: {},
      osModule: {
        constants: { priority: { PRIORITY_LOW: 19, PRIORITY_BELOW_NORMAL: 10 } },
        setPriority: (pid: number, level: number) => calls.push([pid, level]),
      },
    });
    y.track(1, "background"); // the ear
    y.track(2, "background"); // the brain
    y.update({ frameDrop: true });
    expect(calls).toEqual([
      [1, 19],
      [2, 19],
    ]);
    y.setRole(1, "foreground"); // Auto starts to listen
    expect(calls.at(-1)).toEqual([1, 10]);
    y.update({ pressure: "critical" });
    expect(calls).toHaveLength(3);
    y.setRole(1, "background"); // Auto ends while the PC is still under load
    expect(calls.at(-1)).toEqual([1, 19]);
    expect(y.setRole(99, "foreground")).toBe(false);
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
