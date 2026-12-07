/**
 * The --list-devices probe, the device choice per PC class (CUDA, Vulkan, ROCm, hybrid, AMD dual card), the MoE expert
 * flags from the plan and the --fit interplay. Fake binaries and fake outputs only: no GPU, no real llama-server.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";
import { base, hybrid, igpu, noGpu, nvidia, other } from "./helpers/synthetic-pcs";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const llama = require_(path.join(repo, "electron/llama-runtime.cjs"));
const devs = require_(path.join(repo, "electron/llama-devices.cjs"));
const fit = require_(path.join(repo, "electron/engine-fit.cjs"));
const core = require_(path.join(repo, "electron/friday-core.cjs"));
const manifest = core.read();
const setupPlan = require_(path.join(repo, "electron/setup-plan.cjs"));

const BIN = path.resolve("/fake/llama-server");
const stat = () => ({ mtimeMs: 1000, size: 10 });
const fakeSpawn = (text: string, log: string[][] = [], hang = false) =>
  ((_bin: string, args: string[]) => {
    log.push(args);
    const child: any = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => child.emit("close");
    if (!hang)
      setImmediate(() => {
        child.stderr.emit("data", text);
        child.emit("close");
      });
    return child;
  }) as any;
const two = (backend: string, a: string, b: string) =>
  [
    "Available devices:",
    `  ${backend}0: ${a} (8188 MiB, 7000 MiB free)`,
    `  ${backend}1: ${b} (16368 MiB, 16000 MiB free)`,
  ].join("\n");
const amd = (name: string, vramGb: number) => other("amd", vramGb, { name })["gpus"][0];
const withGpus = (...gpus: any[]) => base({ gpus, vramGb: Math.max(...gpus.map((g) => g.vramGb)) });

describe("probeDevices", () => {
  beforeEach(() => devs.clearProbeCache());
  it("runs the binary with --list-devices once per binary and parses the list", async () => {
    const log: string[][] = [];
    const text = two("Vulkan", "Intel(R) UHD Graphics", "AMD Radeon RX 7800 XT");
    const spawn = fakeSpawn(text, log);
    const a = await devs.probeDevices(BIN, { spawn, stat });
    const b = await devs.probeDevices(BIN, { spawn, stat });
    expect(a.map((d: any) => d.id)).toEqual(["Vulkan0", "Vulkan1"]);
    expect(b).toBe(a);
    expect(log).toEqual([["--list-devices"]]);
    await devs.probeDevices(BIN, { spawn, stat: () => ({ mtimeMs: 2000, size: 10 }) });
    expect(log.length).toBe(2); // a replaced build is asked again
  });
  it("answers [] for a relative path, a missing file, a spawn error and a hang (timeout)", async () => {
    expect(await devs.probeDevices("llama-server", { spawn: fakeSpawn("") })).toEqual([]);
    expect(
      await devs.probeDevices(BIN, {
        spawn: fakeSpawn(""),
        stat: () => {
          throw new Error("ENOENT");
        },
      }),
    ).toEqual([]);
    expect(
      await devs.probeDevices(BIN, {
        spawn: () => {
          throw new Error("spawn failed");
        },
        stat,
      }),
    ).toEqual([]);
    devs.clearProbeCache();
    expect(
      await devs.probeDevices(BIN, { spawn: fakeSpawn("", [], true), stat, timeoutMs: 20 }),
    ).toEqual([]);
  });
  it("never hands the launch key to the probe", async () => {
    let seen: any = null;
    const spawn = (bin: string, args: string[], opts: any) => {
      seen = opts;
      return fakeSpawn("")(bin, args);
    };
    await devs.probeDevices(BIN, { spawn, stat, env: { LLAMA_API_KEY: "k", PATH: "x" } });
    expect(seen.env.LLAMA_API_KEY).toBeUndefined();
    expect(seen.windowsHide).toBe(true);
  });
});

describe("device choice per PC class", () => {
  it("CUDA hybrid laptop: the NVIDIA card, not the integrated part", () => {
    const list = llama.parseListDevices(
      two("CUDA", "NVIDIA GeForce RTX 4060 Laptop GPU", "NVIDIA GeForce RTX 4090"),
    );
    const f = hybrid("nvidia", 8);
    // the names do not match the measured card, so the device with the most memory stands in
    expect(llama.chooseDevice(list, f, { backend: "cuda" })?.id).toBe("CUDA1");
  });
  it("Vulkan iGPU + dGPU: the discrete card by name", () => {
    const f = withGpus(
      { vendor: "intel", name: "Intel(R) UHD Graphics", vramGb: 1, integrated: true },
      amd("AMD Radeon RX 7600M XT", 8),
    );
    const list = llama.parseListDevices(
      "  Vulkan0: Intel(R) UHD Graphics (1024 MiB)\n  Vulkan1: AMD Radeon RX 7600M XT (8176 MiB, 8000 MiB free)",
    );
    expect(llama.chooseDevice(list, f, { backend: "vulkan" })?.id).toBe("Vulkan1");
  });
  it("ROCm: a build that lists one card under two backends is read through its own", () => {
    const f = withGpus(amd("AMD Radeon RX 7900 XTX", 24), amd("AMD Radeon RX 6600", 8));
    const list = llama.parseListDevices(
      [
        "  ROCm0: AMD Radeon RX 6600 (8176 MiB, 8000 MiB free)",
        "  ROCm1: AMD Radeon RX 7900 XTX (24560 MiB, 24000 MiB free)",
        "  Vulkan0: AMD Radeon RX 7900 XTX (24560 MiB)",
        "  Vulkan1: AMD Radeon RX 6600 (8176 MiB)",
      ].join("\n"),
    );
    expect(llama.chooseDevice(list, f, { backend: "rocm" })?.id).toBe("ROCm1");
    expect(llama.chooseDevice(list, f, { backend: "vulkan" })?.id).toBe("Vulkan0");
  });
  it("AMD dual card: most video memory first, then the newest architecture", () => {
    expect(fit.amdArchRank(amd("AMD Radeon RX 9070 XT", 16))).toBeGreaterThan(
      fit.amdArchRank(amd("AMD Radeon RX 7900 GRE", 16)),
    );
    expect(fit.amdArchRank(amd("AMD Radeon RX 7900 GRE", 16))).toBeGreaterThan(
      fit.amdArchRank(amd("AMD Radeon RX 6800", 16)),
    );
    expect(fit.amdArchRank(amd("AMD Radeon RX 580", 8))).toBe(1);
    expect(fit.amdArchRank({ vendor: "nvidia", name: "RTX 4090" })).toBe(0);
    const bigOld = withGpus(amd("AMD Radeon RX 6800 XT", 16), amd("AMD Radeon RX 7600", 8));
    expect(fit.selectComputeGpu(bigOld).gpu.name).toBe("AMD Radeon RX 6800 XT");
    const same = withGpus(amd("AMD Radeon RX 6800", 16), amd("AMD Radeon RX 9070", 16));
    expect(fit.selectComputeGpu(same).gpu.name).toBe("AMD Radeon RX 9070");
    expect(fit.selectComputeGpu({ gpus: [...same["gpus"]].reverse() }).gpu.name).toBe(
      "AMD Radeon RX 9070",
    );
    const list = llama.parseListDevices(
      "  Vulkan0: AMD Radeon RX 6800 (16368 MiB)\n  Vulkan1: AMD Radeon RX 9070 (16304 MiB)",
    );
    expect(llama.chooseDevice(list, same, { backend: "vulkan" })?.id).toBe("Vulkan1");
  });
  it("two identical cards, one card, integrated only and no GPU: no flag", () => {
    const twins = withGpus(amd("AMD Radeon RX 7800 XT", 16), amd("AMD Radeon RX 7800 XT", 16));
    const list = llama.parseListDevices(
      "  Vulkan0: AMD Radeon RX 7800 XT (16368 MiB)\n  Vulkan1: AMD Radeon RX 7800 XT (16368 MiB)",
    );
    expect(llama.chooseDevice(list, twins, { backend: "vulkan" })).toBeNull();
    expect(llama.chooseDevice(list.slice(0, 1), nvidia(8, 7), {})).toBeNull();
    expect(llama.chooseDevice(list, igpu(16), {})).toBeNull();
    expect(llama.chooseDevice(list, noGpu(16), {})).toBeNull();
  });
});

describe("coreLaunch: the probe feeds --device, the plan feeds the experts", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "friday-device-probe-"));
    devs.clearProbeCache();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const disk = () => {
    const have = new Map<string, number>();
    for (const f of core.variantOf(manifest, "e4b").files)
      have.set(core.diskPath(dir, f.disk), f.bytes);
    return (p: string) => (have.has(p) ? { size: have.get(p) } : undefined);
  };
  const hybridFacts = () =>
    withGpus(
      { vendor: "intel", name: "Intel(R) UHD Graphics", vramGb: 1, integrated: true },
      amd("AMD Radeon RX 7600M XT", 8),
    );
  const text =
    "  Vulkan0: Intel(R) UHD Graphics (1024 MiB)\n  Vulkan1: AMD Radeon RX 7600M XT (8176 MiB)";
  const launch = (over: Record<string, unknown>) =>
    llama.coreLaunch(dir, {
      stat: disk(),
      bin: BIN,
      port: 40555,
      key: "fk-test",
      cpus: 16,
      backend: "vulkan",
      adapters: false,
      chatPlan: { numCtx: 8192, runtime: { tuning: true, fitTargetMb: 1024 } },
      ...over,
    });
  const flag = (a: string[], f: string) => a.slice(a.indexOf(f), a.indexOf(f) + 2);
  it("a probed list on a two-GPU PC gives --device; a one-GPU PC never starts the probe", async () => {
    const injected = await launch({ facts: hybridFacts(), devices: text });
    expect(flag(injected.args, "--device")).toEqual(["--device", "Vulkan1"]);
    const log: string[][] = [];
    const one = await launch({
      facts: nvidia(8, 7),
      backend: "cuda",
      probeSpawn: fakeSpawn(text, log),
      probeStat: stat,
    });
    expect(log).toEqual([]);
    expect(one.args).not.toContain("--device");
  });
  it("without a caller's list the probe runs the chosen binary once and its answer picks the card", async () => {
    const log: string[][] = [];
    const out = await launch({
      facts: hybridFacts(),
      probeSpawn: fakeSpawn(text, log),
      probeStat: stat,
    });
    expect(log).toEqual([["--list-devices"]]);
    expect(flag(out.args, "--device")).toEqual(["--device", "Vulkan1"]);
  });
  it("a failed probe leaves the build's own default (no --device) and never fails the launch", async () => {
    const out = await launch({
      facts: hybridFacts(),
      probeSpawn: fakeSpawn("", [], true),
      probeStat: stat,
      probeTimeoutMs: 20,
    });
    expect(out.ok).toBe(true);
    expect(out.args).not.toContain("--device");
  });
  it("the plan's MoE placement becomes --cpu-moe and drops --fit-target", async () => {
    const out = await launch({
      backend: "cuda",
      facts: nvidia(8, 7),
      chatPlan: { numCtx: 8192, runtime: { tuning: true, fitTargetMb: 1024, nCpuMoe: "all" } },
    });
    expect(out.args).toContain("--cpu-moe");
    expect(out.args).not.toContain("--fit-target");
    const dense = await launch({ backend: "cuda", facts: nvidia(8, 7) });
    expect(dense.args).toContain("--fit-target");
  });
});

describe("expert placement and --fit", () => {
  const args = (tuning: unknown) =>
    llama.coreArgs({ model: "m.gguf", port: 9001, gpu: true, tuning });
  it("--cpu-moe / --n-cpu-moe never come with --fit-target (one placement rule)", () => {
    const all = args({ flashAttn: "on", threads: 4, nCpuMoe: "all", fitTargetMb: 1024 });
    expect(all).toContain("--cpu-moe");
    expect(all).not.toContain("--fit-target");
    expect(all).toContain("-ngl");
    const some = args({ flashAttn: "on", threads: 4, nCpuMoe: 12, fitTargetMb: 1024 });
    expect(some).toContain("--n-cpu-moe");
    expect(some).not.toContain("--fit-target");
    const dense = args({ flashAttn: "on", threads: 4, nCpuMoe: null, fitTargetMb: 1024 });
    expect(dense).toContain("--fit-target");
    expect(dense).not.toContain("--cpu-moe");
    expect(dense).not.toContain("--n-cpu-moe");
  });
  it("the recorded plan's expert placement reaches the tuning", () => {
    const rec = JSON.stringify({ numCtx: 8192, runtime: { tuning: true, nCpuMoe: "all" } });
    expect(llama.readChatPlan("/r", { readFile: () => rec }).runtime.nCpuMoe).toBe("all");
    const bad = JSON.stringify({ numCtx: 8192, runtime: { tuning: true, nCpuMoe: "lots" } });
    expect(llama.readChatPlan("/r", { readFile: () => bad }).runtime.nCpuMoe).toBeUndefined();
    const f = nvidia(8, 7.5);
    const t = llama.launchTuning(f, {
      backend: "cuda",
      moe: true,
      nCpuMoe: "all",
      fitTargetMb: 1024,
    });
    expect(t.nCpuMoe).toBe("all");
  });
  it("the plan records the card it computes on", () => {
    const plan = setupPlan.buildSetupPlan(nvidia(12, 11, { ramGb: 32 }), {});
    const runtime = plan?.chat?.runtime;
    if (runtime)
      expect(runtime.computeGpu === null || typeof runtime.computeGpu.name === "string").toBe(true);
  });
});
