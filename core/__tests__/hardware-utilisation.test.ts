/**
 * Hardware utilisation per PC class: the launch settings (threads, batch, device, battery, NUMA), the one compute-adapter
 * rule, the pressure yield of background inference, the Ollama video-memory headroom and the graphics record the CLI
 * Doctor reads. Fakes only (core/__tests__/helpers/synthetic-pcs.ts): no hardware, no process, no network.
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hybrid, igpu, intel, noGpu, nvidia, onBattery, other } from "./helpers/synthetic-pcs";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const llama = require_(path.join(repo, "electron/llama-runtime.cjs"));
const fit = require_(path.join(repo, "electron/engine-fit.cjs"));
const topo = require_(path.join(repo, "electron/cpu-topology.cjs"));
const gpuStatus = require_(path.join(repo, "electron/gpu-status.cjs"));
const ollamaEnv = require_(path.join(repo, "electron/ollama-env.cjs"));
const probes = require_(path.join(repo, "scripts/doctor-probes.cjs"));

const cpu = (physical: number, extra: Record<string, unknown> = {}) => ({
  cpu: { physicalCores: physical, logicalCores: physical * 2, sockets: 1, ...extra },
});
const args = (tuning: unknown, gpu = true) =>
  llama.coreArgs({ model: "m.gguf", port: 9001, gpu, tuning });
const after = (a: string[], flag: string) => a.slice(a.indexOf(flag), a.indexOf(flag) + 2);

describe("launch settings by PC class", () => {
  it("8 GB CPU-only: a small physical batch, no device, no GPU flags", () => {
    const f = { ...noGpu(8), ...cpu(4) };
    const t = llama.launchTuning(f, { backend: "cpu", cpus: 8 });
    expect(t.ubatch).toBe(256);
    expect(t.device).toBeUndefined();
    const a = args(t, false);
    expect(after(a, "-ub")).toEqual(["-ub", "256"]);
    expect(a).not.toContain("-ngl");
    expect(a).not.toContain("--device");
  });

  it("16 GB with integrated graphics only: the shared-memory margin is at least 3 GiB", () => {
    const f = { ...igpu(16), ...cpu(6) };
    const t = llama.launchTuning(f, { backend: "vulkan", cpus: 12, fitTargetMb: 1024 });
    expect(t.fitTargetMb).toBe(3072);
    expect(after(args(t), "--fit-target")).toEqual(["--fit-target", "3072"]);
  });

  it("a discrete card keeps the plan's own margin (no floor)", () => {
    const f = { ...nvidia(8, 7.7, { ramGb: 32 }), ...cpu(8) };
    const t = llama.launchTuning(f, { backend: "cuda", cpus: 16, fitTargetMb: 1024 });
    expect(t.fitTargetMb).toBe(1024);
    expect(t.ubatch).toBeUndefined();
    expect(t.threadsBatch).toBeUndefined(); // the model is on the card: the prompt is not read on the CPU
  });

  it("64 GB with a 24 GB card: bigger batches for faster prompt reading", () => {
    const f = { ...nvidia(24, 23.5, { ramGb: 64 }), ...cpu(16) };
    const t = llama.launchTuning(f, { backend: "cuda", cpus: 32, ctx: 32768 });
    expect(t).toMatchObject({ ubatch: 2048, batch: 2048 });
    const a = args(t);
    expect(after(a, "-ub")).toEqual(["-ub", "2048"]);
    expect(after(a, "-b")).toEqual(["-b", "2048"]);
  });

  it("the physical batch never exceeds the window and a tight card shrinks it", () => {
    expect(
      llama.batchSizes({ gpu: true, vramGb: 24, ramGb: 64, tight: false, ctx: 1024 }).ubatch,
    ).toBe(1024);
    expect(llama.batchSizes({ gpu: true, vramGb: 6, ramGb: 16, tight: true, ctx: 8192 })).toEqual({
      batch: null,
      ubatch: 256,
    });
  });

  it("a model that does not fit the card reads its prompt on the CPU with its own batch threads", () => {
    const f = { ...nvidia(8, 7.7, { ramGb: 64 }), ...cpu(8) };
    const t = llama.launchTuning(f, { backend: "cuda", cpus: 16, moe: true, modelGb: 20 });
    expect(t.nCpuMoe).toBe("all");
    expect(t.threadsBatch).toBeGreaterThanOrEqual(t.threads);
    expect(after(args(t), "-tb")[1]).toBe(String(t.threadsBatch));
  });

  it("ARM64 and AMD, Intel Arc, big and small, all produce a valid command line", () => {
    const pcs: Array<Record<string, any>> = [
      { ...noGpu(16), arch: "arm64", ...cpu(8) },
      { ...other("amd", 12, {}, { ramGb: 32 }), ...cpu(8) },
      { ...intel(16, { ramGb: 32 }), ...cpu(6) },
    ];
    for (const f of pcs) {
      const backend = f["gpus"].length ? "vulkan" : "cpu";
      const t = llama.launchTuning(f, { backend, cpus: 16 });
      const a = args(t, f["gpus"].length > 0);
      expect(a.every((x: unknown) => typeof x === "string")).toBe(true);
      expect(Number(after(a, "-t")[1])).toBeGreaterThanOrEqual(1);
    }
  });

  it("a PC with two sockets gets --numa distribute; one socket never", () => {
    const two = llama.launchTuning(
      { ...noGpu(64), ...cpu(32, { sockets: 2 }) },
      { backend: "cpu", cpus: 64 },
    );
    expect(after(args(two, false), "--numa")).toEqual(["--numa", "distribute"]);
    const one = llama.launchTuning({ ...noGpu(64), ...cpu(32) }, { backend: "cpu", cpus: 64 });
    expect(args(one, false)).not.toContain("--numa");
  });

  it("mlock and no-mmap are never used: the model is mapped and the desktop keeps its memory", () => {
    const t = llama.launchTuning({ ...nvidia(8, 7.7), ...cpu(8) }, { backend: "cuda", cpus: 16 });
    const a = args(t);
    for (const bad of ["--mlock", "--no-mmap", "-lm"]) expect(a).not.toContain(bad);
  });
});

describe("battery", () => {
  const f = { ...onBattery(nvidia(8, 7.7)), ...cpu(8) };
  it("halves the threads and stops busy polling while unplugged", () => {
    const plugged = llama.launchTuning(
      { ...f, power: { batteryPresent: true, onAc: true } },
      { backend: "cuda", cpus: 16 },
    );
    const t = llama.launchTuning(f, { backend: "cuda", cpus: 16 });
    expect(t.threads).toBeLessThan(plugged.threads);
    expect(t.threads).toBeGreaterThanOrEqual(2);
    expect(t.poll).toBe(0);
    expect(after(args(t), "--poll")).toEqual(["--poll", "0"]);
    expect(plugged.poll).toBeUndefined();
  });
  it("the owner's full power choice lifts the cap", () => {
    const t = llama.launchTuning(f, { backend: "cuda", cpus: 16, fullPower: true });
    const plugged = llama.launchTuning(
      { ...f, power: { batteryPresent: true, onAc: true } },
      { backend: "cuda", cpus: 16 },
    );
    expect(t.threads).toBe(plugged.threads);
    expect(t.poll).toBeUndefined();
  });
  it("powerAwareThreads: a desktop without a battery and unknown power are never capped", () => {
    expect(topo.powerAwareThreads(8, { power: { batteryPresent: false, onAc: true } }).capped).toBe(
      false,
    );
    expect(topo.powerAwareThreads(8, { power: null }).capped).toBe(false);
    expect(
      topo.powerAwareThreads(3, { power: { batteryPresent: true, onAc: false } }).threads,
    ).toBe(2);
  });
});

describe("which adapter computes", () => {
  it("a hybrid laptop uses the discrete card, never the integrated part", () => {
    const r = fit.selectComputeGpu(hybrid("nvidia", 6));
    expect(r.gpu.vendor).toBe("nvidia");
    expect(r.hybrid).toBe(true);
    expect(r.integratedOnly).toBe(false);
  });
  it("integrated graphics alone is used, flagged as unified memory", () => {
    const r = fit.selectComputeGpu(igpu(16));
    expect(r).toMatchObject({ integratedOnly: true, unified: true });
    expect(fit.selectComputeGpu(noGpu(16)).gpu).toBeNull();
  });
  it("parses --list-devices and picks the discrete card whatever the order", () => {
    const text = [
      "Available devices:",
      "  Vulkan0: Intel(R) UHD Graphics (1024 MiB, 900 MiB free)",
      "  Vulkan1: NVIDIA Test NVIDIA card (6144 MiB, 5800 MiB free)",
    ].join("\n");
    const devices = llama.parseListDevices(text);
    expect(devices.map((d: { id: string }) => d.id)).toEqual(["Vulkan0", "Vulkan1"]);
    const f = hybrid("nvidia", 6);
    expect(llama.chooseDevice(devices, f)?.id).toBe("Vulkan1");
    expect(llama.chooseDevice([...devices].reverse(), f)?.id).toBe("Vulkan1");
    const t = llama.launchTuning(
      { ...f, ...cpu(8) },
      { backend: "vulkan", cpus: 16, device: "Vulkan1" },
    );
    expect(after(args(t), "--device")).toEqual(["--device", "Vulkan1"]);
  });
  it("falls back to the card with the most memory when no name matches, and to no flag when unsure", () => {
    const devices = [
      { id: "Vulkan0", backend: "Vulkan", index: 0, name: "Device A", totalMb: 512, freeMb: null },
      { id: "Vulkan1", backend: "Vulkan", index: 1, name: "Device B", totalMb: 8192, freeMb: null },
    ];
    expect(llama.chooseDevice(devices, hybrid("amd", 8))?.id).toBe("Vulkan1");
    expect(llama.chooseDevice(devices.slice(0, 1), hybrid("amd", 8))).toBeNull();
    expect(llama.chooseDevice(devices, igpu(16))).toBeNull();
    expect(llama.chooseDevice(devices, noGpu(16))).toBeNull();
  });
  it("a device name from the outside never reaches the command line unchecked", () => {
    const t = llama.launchTuning(null, { backend: "vulkan", cpus: 8, device: "Vulkan1; rm -rf" });
    expect(t.device).toBeUndefined();
  });
});

describe("background inference yields, the foreground never", () => {
  const fake = () => {
    const calls: Array<[number, number]> = [];
    return {
      calls,
      os: {
        constants: { priority: { PRIORITY_LOW: 19, PRIORITY_BELOW_NORMAL: 10 } },
        setPriority: (pid: number, level: number) => void calls.push([pid, level]),
      },
    };
  };
  it("yieldDecision: only background work yields, under pressure or dropped frames", () => {
    expect(
      topo.yieldDecision({ foreground: true, pressure: "critical", frameDrop: true }).yield,
    ).toBe(false);
    expect(topo.yieldDecision({ pressure: "high" }).yield).toBe(true);
    expect(topo.yieldDecision({ frameDrop: true }).yield).toBe(true);
    expect(topo.yieldDecision({ pressure: "ok" }).yield).toBe(false);
  });
  it("lowers background pids on pressure and restores them after calm readings; the chat server is never touched", () => {
    const { calls, os } = fake();
    const y = topo.createInferenceYield({ osModule: os, env: {}, calmSamples: 2 });
    y.track(100, "foreground");
    y.track(200, "background");
    expect(y.update({ pressure: "high" }).yielding).toBe(true);
    expect(calls).toEqual([[200, 19]]);
    y.update({ pressure: "ok" });
    expect(y.isYielding()).toBe(true); // one calm reading is not enough
    y.update({ pressure: "ok" });
    expect(y.isYielding()).toBe(false);
    expect(calls).toEqual([
      [200, 19],
      [200, 10],
    ]);
    expect(calls.some(([pid]) => pid === 100)).toBe(false);
  });
  it("a process tracked during pressure is lowered at once; FRIDAY_PRIORITY=0 switches it off; a refusal is silent", () => {
    const { calls, os } = fake();
    const y = topo.createInferenceYield({ osModule: os, env: {} });
    y.update({ frameDrop: true });
    y.track(300, "background");
    expect(calls).toEqual([[300, 19]]);
    const off = topo.createInferenceYield({ osModule: os, env: { FRIDAY_PRIORITY: "0" } });
    off.track(1, "background");
    expect(off.update({ pressure: "critical" }).yielding).toBe(false);
    const refusing = topo.createInferenceYield({
      osModule: {
        constants: {},
        setPriority: () => {
          throw new Error("denied");
        },
      },
      env: {},
    });
    refusing.track(5, "background");
    expect(() => refusing.update({ pressure: "high" })).not.toThrow();
  });
  it("background threads use the efficiency cores of a hybrid chip, a quarter of the free cores otherwise", () => {
    expect(topo.backgroundThreads({ efficiencyCores: 8, free: 8 })).toBe(4);
    expect(topo.backgroundThreads({ efficiencyCores: 2, free: 4 })).toBe(2);
    expect(topo.backgroundThreads({ efficiencyCores: 0, free: 12 })).toBe(3);
    expect(topo.backgroundThreads({ free: 2 })).toBe(1);
    const r = topo.recommendThreads(
      { physicalCores: 8, logicalThreads: 16, performanceCores: 8, efficiencyCores: 0 },
      { role: "background" },
    );
    expect(r.threads).toBe(r.background);
  });
});

describe("Ollama video-memory headroom", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "hw-util-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it("the plan's headroom becomes OLLAMA_GPU_OVERHEAD in bytes; nothing is set without one", () => {
    mkdirSync(path.join(dir, "runtime"), { recursive: true });
    writeFileSync(
      path.join(dir, "runtime", "chat-ctx.json"),
      JSON.stringify({ runtime: { fitTargetMb: 1024 } }),
    );
    const out = ollamaEnv.ollamaServeEnv({ root: dir, env: {} });
    expect(out.OLLAMA_GPU_OVERHEAD).toBe(String(1024 * 1024 * 1024));
    expect(ollamaEnv.overheadFromPlan(path.join(dir, "none"))).toEqual({});
  });
  it("an owner value wins, an absurd value is dropped, and the model spread switch is never set", () => {
    expect(
      ollamaEnv.ollamaServeEnv({
        env: { OLLAMA_GPU_OVERHEAD: "42" },
        recorded: { OLLAMA_GPU_OVERHEAD: "1073741824" },
      }).OLLAMA_GPU_OVERHEAD,
    ).toBe("42");
    expect(ollamaEnv.safeEnv({ OLLAMA_GPU_OVERHEAD: "100" })).toEqual({});
    expect(ollamaEnv.safeEnv({ OLLAMA_SCHED_SPREAD: "1" })).toEqual({});
    expect(
      ollamaEnv.ollamaServeEnv({ env: {}, recorded: { OLLAMA_SCHED_SPREAD: "1" } })
        .OLLAMA_SCHED_SPREAD,
    ).toBeUndefined();
  });
});

describe("the graphics record the CLI Doctor reads", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "hw-gpu-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const info = {
    gpuDevice: [
      { vendorId: 32902, deviceString: "UHD Graphics", active: false },
      { vendorId: 4318, deviceString: "RTX 4060", active: true, driverVersion: "576.80" },
    ],
    auxAttributes: { glImplementationParts: "(ANGLE (NVIDIA, D3D11))", optimus: true },
  };
  const report = (accelerated = true, fallback: unknown = null) =>
    gpuStatus.describeGpu(
      accelerated ? { gpu_compositing: "enabled_on" } : { gpu_compositing: "disabled_software" },
      info,
      { fallback },
    );

  it("lists every adapter and writes an atomic record that is rewritten only when the answer changes", () => {
    const r = report();
    expect(r.adapters.map((a: { vendor: string }) => a.vendor)).toEqual(["Intel", "NVIDIA"]);
    const now = () => new Date("2026-12-07T10:00:00Z");
    expect(gpuStatus.writeStatus(dir, r, { now })).toBe("written");
    expect(gpuStatus.writeStatus(dir, r, { now: () => new Date("2026-12-08T10:00:00Z") })).toBe(
      "unchanged",
    );
    const rec = gpuStatus.readStatus(dir);
    expect(rec).toMatchObject({
      schema: 1,
      accelerated: true,
      hybrid: true,
      at: "2026-12-07T10:00:00.000Z",
    });
    expect(readFileSync(gpuStatus.recordFile(dir), "utf8").endsWith("\n")).toBe(true);
    expect(gpuStatus.writeStatus(dir, report(false), { now })).toBe("written");
  });
  it("never throws: no root, an unwritable root, a damaged file", () => {
    expect(gpuStatus.writeStatus("", report())).toBe("failed");
    expect(
      gpuStatus.writeStatus(dir, report(), {
        fs: {
          readFileSync: () => {
            throw new Error("x");
          },
          mkdirSync: () => {
            throw new Error("ro");
          },
        },
      }),
    ).toBe("failed");
    mkdirSync(path.join(dir, "runtime"), { recursive: true });
    writeFileSync(gpuStatus.recordFile(dir), "{not json");
    expect(gpuStatus.readStatus(dir)).toBeNull();
  });
  it("Window graphics row: fine on the card; a warning with the in-app action after a fault or in software", () => {
    const ok = probes.graphicsRow({
      record: gpuStatus.statusRecord(report(), { at: "2026-12-07T10:00:00Z" }),
      nowMs: Date.parse("2026-12-08T00:00:00Z"),
    });
    expect(ok).toMatchObject({ id: "window-graphics", name: "Window graphics", ok: true });
    const soft = probes.graphicsRow({
      record: gpuStatus.statusRecord(report(false), { at: "2026-12-07T10:00:00Z" }),
      nowMs: Date.parse("2026-12-08T00:00:00Z"),
    });
    expect(soft.ok).toBe(false);
    expect(soft.warn).toBe(true);
    expect(soft.fix).toContain("Try the graphics card again");
    const faulted = probes.graphicsRow({
      record: gpuStatus.statusRecord(
        report(true, { mode: "probing", strikes: 1, held: false }),
        {},
      ),
    });
    expect(faulted.ok).toBe(false);
    expect(faulted.found).toContain("1 driver fault");
  });
  it("without a record the row lists the Windows adapters, and says so when there is nothing to list", () => {
    const fromWindows = probes.graphicsRow({
      adapters: [{ name: "NVIDIA RTX 4060", driver: "32.0.15.7680", status: "OK" }],
    });
    expect(fromWindows.ok).toBe(true);
    expect(fromWindows.found).toContain("NVIDIA RTX 4060");
    expect(probes.graphicsRow({}).skipped).toBe(true);
    expect(probes.probeVideoController({ platform: "linux" })).toBeNull();
    const rows = probes.probeVideoController({
      platform: "win32",
      run: () => ({
        status: 0,
        stdout: JSON.stringify([
          { Name: "Intel UHD", DriverVersion: "31.0", AdapterRAM: 1073741824, Status: "OK" },
        ]),
      }),
    });
    expect(rows).toEqual([{ name: "Intel UHD", driver: "31.0", ramGb: 1, status: "OK" }]);
    expect(
      probes.probeVideoController({ platform: "win32", run: () => ({ status: 1, stdout: "" }) }),
    ).toBeNull();
  });
});
