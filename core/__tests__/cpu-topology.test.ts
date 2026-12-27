/** CPU topology facts and thread recommendations: pure module, fake probe output only. */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const cpu = require_(path.join(repo, "electron/cpu-topology.cjs"));

const win = (rows: object[], cores: object[] = []) =>
  cpu.parseWindowsProbe(JSON.stringify({ processors: rows, cores }));
const cores = (n: number, cls: number, smt = true) =>
  Array.from({ length: n }, () => ({ cls, smt, threads: smt ? 2 : 1 }));

describe("normalizeCpuTopology", () => {
  it("reads one socket, 4 cores, no SMT from Win32_Processor", () => {
    const t = cpu.normalizeCpuTopology({
      arch: "x64",
      windows: win([
        {
          Name: "Intel(R) Core(TM) i5-7400 CPU @ 3.00GHz",
          Manufacturer: "GenuineIntel",
          NumberOfCores: 4,
          NumberOfLogicalProcessors: 4,
          MaxClockSpeed: 3000,
        },
      ]),
    });
    expect(t).toMatchObject({
      model: "Intel Core i5-7400",
      vendor: "intel",
      sockets: 1,
      physicalCores: 4,
      logicalThreads: 4,
      smt: false,
      baseMHz: 3000,
    });
    expect(t.performanceCores).toBeNull();
    expect(t.efficiencyCores).toBeNull();
    expect(t.isa.avx2).toBeNull();
  });

  it("8c16t has SMT and no invented P/E split", () => {
    const t = cpu.normalizeCpuTopology({
      windows: win([
        {
          Name: "AMD Ryzen 7 5800X 8-Core Processor",
          NumberOfCores: 8,
          NumberOfLogicalProcessors: 16,
        },
      ]),
    });
    expect(t).toMatchObject({
      vendor: "amd",
      physicalCores: 8,
      logicalThreads: 16,
      smt: true,
      performanceCores: null,
      efficiencyCores: null,
    });
  });

  it("splits a 12-core hybrid 8P+4E by efficiency class", () => {
    const t = cpu.normalizeCpuTopology({
      windows: win(
        [
          {
            Name: "12th Gen Intel(R) Core(TM) i7-12700",
            NumberOfCores: 12,
            NumberOfLogicalProcessors: 20,
          },
        ],
        [...cores(8, 1), ...cores(4, 0, false)],
      ),
    });
    expect(t).toMatchObject({
      physicalCores: 12,
      logicalThreads: 20,
      performanceCores: 8,
      efficiencyCores: 4,
      smt: true,
    });
  });

  it("a uniform OS report means every core is performance (evidence, not a guess)", () => {
    const t = cpu.normalizeCpuTopology({
      windows: win([{ NumberOfCores: 6, NumberOfLogicalProcessors: 12 }], cores(6, 0)),
    });
    expect(t.performanceCores).toBe(6);
    expect(t.efficiencyCores).toBe(0);
  });

  it("sums two sockets of a 64-core machine", () => {
    const t = cpu.normalizeCpuTopology({
      windows: win([
        {
          Name: "AMD EPYC 7452",
          NumberOfCores: 32,
          NumberOfLogicalProcessors: 64,
          MaxClockSpeed: 2350,
        },
        {
          Name: "AMD EPYC 7452",
          NumberOfCores: 32,
          NumberOfLogicalProcessors: 64,
          MaxClockSpeed: 2350,
        },
      ]),
    });
    expect(t).toMatchObject({ sockets: 2, physicalCores: 64, logicalThreads: 128 });
  });

  it("falls back to os.cpus() with physical cores unknown", () => {
    const t = cpu.normalizeCpuTopology({
      arch: "x64",
      osCpus: Array.from({ length: 8 }, () => ({ model: "Some CPU", speed: 2400 })),
    });
    expect(t).toMatchObject({
      model: "Some",
      logicalThreads: 8,
      physicalCores: null,
      smt: null,
      baseMHz: 2400,
    });
  });

  it("returns nulls for nothing", () => {
    const t = cpu.normalizeCpuTopology({});
    expect(t).toMatchObject({
      model: null,
      sockets: null,
      physicalCores: null,
      logicalThreads: null,
      performanceCores: null,
      smt: null,
    });
    expect(Object.values(t.isa).every((v) => v === null)).toBe(true);
  });

  it("reads /proc/cpuinfo with flags", () => {
    const block = (i: number, core: number) =>
      `processor\t: ${i}\nvendor_id\t: GenuineIntel\nmodel name\t: Intel(R) Xeon(R) CPU @ 2.20GHz\ncpu MHz\t\t: 2200.000\nphysical id\t: 0\ncore id\t\t: ${core}\ncpu cores\t: 2\nflags\t\t: fpu avx avx2 fma avx512f amx_tile\n`;
    const info = cpu.parseProcCpuinfo(
      [block(0, 0), block(1, 0), block(2, 1), block(3, 1)].join("\n"),
    );
    const t = cpu.normalizeCpuTopology({ arch: "x64", cpuinfo: info });
    expect(t).toMatchObject({
      vendor: "intel",
      sockets: 1,
      physicalCores: 2,
      logicalThreads: 4,
      smt: true,
    });
    expect(t.isa).toEqual({
      avx2: true,
      avx512: true,
      amx: true,
      neon: false,
      sve: false,
      fma: true,
    });
  });

  it("reads ARM Features as neon/sve", () => {
    expect(cpu.isaFromFlags(["fp", "asimd", "sve"], "arm64")).toMatchObject({
      neon: true,
      sve: true,
      avx2: false,
    });
  });

  it("rejects junk probe output", () => {
    expect(cpu.parseWindowsProbe("not json")).toBeNull();
    expect(cpu.parseWindowsProbe("")).toBeNull();
  });

  it("exports a PowerShell snippet that asks both APIs", () => {
    expect(cpu.WINDOWS_PROBE_POWERSHELL).toContain("Win32_Processor");
    expect(cpu.WINDOWS_PROBE_POWERSHELL).toContain("GetLogicalProcessorInformationEx");
  });
});

describe("stableIdentity", () => {
  it("drops the clock and anything noisy", () => {
    const a = cpu.normalizeCpuTopology({
      windows: win([
        { Name: "X", NumberOfCores: 4, NumberOfLogicalProcessors: 8, MaxClockSpeed: 3000 },
      ]),
    });
    const b = cpu.normalizeCpuTopology({
      windows: win([
        { Name: "X", NumberOfCores: 4, NumberOfLogicalProcessors: 8, MaxClockSpeed: 3600 },
      ]),
    });
    expect(a.baseMHz).not.toBe(b.baseMHz);
    expect(cpu.stableIdentity(a)).toEqual(cpu.stableIdentity(b));
    expect(cpu.stableIdentity(a)).not.toHaveProperty("baseMHz");
  });
});

describe("recommendThreads", () => {
  const topo = (
    physicalCores: number | null,
    logicalThreads: number | null,
    p: number | null = null,
    e: number | null = null,
  ) => ({
    model: "T",
    physicalCores,
    logicalThreads,
    performanceCores: p,
    efficiencyCores: e,
  });

  it("4 cores: 2 generation threads (the language model share), one core stays for the UI", () => {
    const r = cpu.recommendThreads(topo(4, 4));
    expect(r).toMatchObject({
      generation: 2,
      batch: 3,
      voice: 1,
      build: 3,
      training: 3,
      reservedForUi: 1,
    });
    expect(r.reason).toContain("physical cores=4");
  });

  it("8c16t uses physical cores, not logical", () => {
    const r = cpu.recommendThreads(topo(8, 16));
    expect(r.generation).toBe(4);
    expect(r.voice).toBe(3); // two for the live ear, one for the audio line or her voice
    expect(r.build).toBe(15);
  });

  it("hybrid 8P+4E generates on the 8 P cores and leaves the UI to an E core", () => {
    const r = cpu.recommendThreads(topo(12, 20, 8, 4), { role: "llm" });
    expect(r).toMatchObject({ threads: 5, generation: 5, batch: 8, reservedForUi: 0 });
    expect(r.basis).toContain("performance");
  });

  it("64 cores are capped where more threads stop helping", () => {
    const r = cpu.recommendThreads(topo(64, 128));
    expect(r.generation).toBe(16);
    expect(r.batch).toBe(32);
    expect(r.voice).toBe(4);
    expect(r.build).toBe(32);
    expect(r.training).toBe(16);
  });

  it("a single core still gets one thread of everything", () => {
    const r = cpu.recommendThreads(topo(1, 1));
    expect([r.generation, r.batch, r.voice, r.build, r.training]).toEqual([1, 1, 1, 1, 1]);
  });

  it("unknown CPU assumes 4 and says so; logical-only is not treated as physical silently", () => {
    expect(cpu.recommendThreads(null).basis).toContain("assumed 4");
    const r = cpu.recommendThreads(topo(null, 8));
    expect(r.basis).toContain("physical count unknown");
    expect(r.generation).toBe(4);
  });

  it("build parallelism respects RAM when it is passed", () => {
    expect(cpu.recommendThreads(topo(8, 16), { ramGb: 16 }).build).toBe(10);
    expect(cpu.recommendThreads(topo(8, 16), { ramGb: 2 }).build).toBe(1);
  });

  it("role selects threads and unknown role means all", () => {
    expect(cpu.recommendThreads(topo(8, 16), { role: "voice" }).threads).toBe(3);
    expect(cpu.recommendThreads(topo(8, 16), { role: "nope" }).role).toBe("all");
  });
});
