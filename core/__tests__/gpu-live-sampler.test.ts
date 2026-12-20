/**
 * FRIDAY · the one live GPU reader (electron/system-monitor.cjs) for every vendor.
 *
 * NVIDIA cards are read through nvidia-smi (every card, "[N/A]" as null), AMD, Intel and the integrated chip of a hybrid
 * laptop through the Windows GPU counters (WMI classes, a single object accepted), and the counters say which FRIDAY
 * process holds the card. One streaming nvidia-smi child at most, alive only while the window shows and a page listens;
 * none on battery on a hybrid laptop; one slow read while hidden only when a model is resident.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const monitor = require_(path.join(process.cwd(), "electron/system-monitor.cjs"));

const LUID_N = "luid_0x00000000_0x0000d1b5";
const LUID_I = "luid_0x00000000_0x0000a0c2";

const TWO_CARDS =
  "0, NVIDIA GeForce RTX 2060, 37, 1820, 6144, 61, 24.50, P2, 1410, [N/A], 621.47\n" +
  "1, NVIDIA RTX A2000, [N/A], 100, 6138, [Not Supported], [N/A], P8, 210, 30, 621.47\n";

const WMI = {
  source: "wmi",
  engines: [
    { Name: `pid_4100_${LUID_N}_phys_0_eng_0_engtype_3D`, UtilizationPercentage: 12 },
    { Name: `pid_5200_${LUID_N}_phys_0_eng_0_engtype_3D`, UtilizationPercentage: 9 },
    { Name: `pid_5200_${LUID_N}_phys_0_eng_7_engtype_Cuda`, UtilizationPercentage: 55 },
    { Name: `pid_6300_${LUID_I}_phys_0_eng_0_engtype_3D`, UtilizationPercentage: 30 },
  ],
  adapters: [
    { Name: `${LUID_N}_phys_0`, DedicatedUsage: 1800 * 1024 * 1024, SharedUsage: 64 * 1024 * 1024 },
    { Name: `${LUID_I}_phys_0`, DedicatedUsage: 128 * 1024 * 1024, SharedUsage: 900 * 1024 * 1024 },
    { Name: "luid_0x00000000_0x00001111_phys_0", DedicatedUsage: 0, SharedUsage: 0 },
  ],
  processes: [
    { Name: `pid_5200_${LUID_N}_phys_0`, DedicatedUsage: 900 * 1024 * 1024 },
    { Name: `pid_4100_${LUID_N}_phys_0`, DedicatedUsage: 200 * 1024 * 1024 },
    { Name: `pid_7400_${LUID_N}_phys_0`, DedicatedUsage: 600 * 1024 * 1024 },
    { Name: `pid_9999_${LUID_N}_phys_0`, DedicatedUsage: 50 * 1024 * 1024 },
  ],
  names: [{ Id: 7400, ProcessName: "ollama_llama_server" }],
};

const ROLES = [
  { pid: 100, role: "main" },
  { pid: 4100, role: "gpu" },
  { pid: 5200, role: "kernel" },
];

afterEach(() => {
  monitor.stop();
  monitor.setGpuContext({ roles: null, facts: null, nvidiaAllowed: null, resident: null });
  monitor._setDeps({});
  vi.useRealTimers();
});

describe("the parsers", () => {
  it("reads every nvidia-smi line and treats [N/A] as null", () => {
    const cards = monitor.parseNvidiaCsv(TWO_CARDS);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({
      name: "NVIDIA GeForce RTX 2060",
      percent: 37,
      dedicatedUsedMb: 1820,
      dedicatedTotalMb: 6144,
      temperatureC: 61,
      powerW: 24.5,
      fanPercent: null,
      driver: "621.47",
    });
    expect(cards[1].percent).toBeNull();
    expect(cards[1].temperatureC).toBeNull();
    expect(monitor.parseNvidiaCsv("")).toEqual([]);
  });

  it("takes the busiest engine per adapter and sums per process, from the WMI classes", () => {
    const out = monitor.parseWindowsGpu(JSON.stringify(WMI));
    expect(out.source).toBe("wmi");
    const nvidia = out.adapters.find((a: { luid: string }) => a.luid === "0x00000000_0x0000d1b5");
    // 3D engine 0: 12 + 9 = 21; Cuda engine 7: 55 → the adapter shows 55.
    expect(nvidia.percent).toBe(55);
    expect(nvidia.engines).toEqual({ "3D": 21, Cuda: 55 });
    expect(nvidia.dedicatedUsedMb).toBe(1800);
    const kernel = out.processes.find((p: { pid: number }) => p.pid === 5200);
    expect(kernel).toMatchObject({ percent: 55, dedicatedMb: 900 });
    expect(out.processes.find((p: { pid: number }) => p.pid === 7400).name).toBe(
      "ollama_llama_server",
    );
  });

  it("accepts a single object where ConvertTo-Json made no array, and rejects garbage", () => {
    const single = {
      source: "counters",
      engines: { Name: `pid_1_${LUID_I}_phys_0_eng_0_engtype_3D`, UtilizationPercentage: 7 },
      adapters: { Name: `${LUID_I}_phys_0`, DedicatedUsage: 0, SharedUsage: 512 * 1024 * 1024 },
      processes: null,
      names: null,
    };
    const out = monitor.parseWindowsGpu(JSON.stringify(single));
    expect(out.source).toBe("counters");
    expect(out.adapters).toHaveLength(1);
    expect(out.adapters[0]).toMatchObject({ percent: 7, sharedUsedMb: 512 });
    expect(monitor.parseWindowsGpu("not json")).toBeNull();
  });

  it("maps the counters' pids to FRIDAY's roles and finds Ollama by name", () => {
    const parsed = monitor.parseWindowsGpu(JSON.stringify(WMI));
    const rows = monitor.attributeProcesses(parsed.processes, ROLES);
    const roles = rows.map((r: { role: string }) => r.role);
    expect(roles).toEqual(["kernel", "ollama", "gpu"]);
    expect(rows[0]).toMatchObject({ pid: 5200, dedicatedMb: 900, percent: 55 });
    // A process that is not FRIDAY's (pid 9999) is never listed.
    expect(rows.some((r: { pid: number }) => r.pid === 9999)).toBe(false);
  });

  it("matches an NVIDIA card to its counters adapter and names the integrated chip from the facts", () => {
    const parsed = monitor.parseWindowsGpu(JSON.stringify(WMI));
    const cards = monitor.parseNvidiaCsv(TWO_CARDS.split("\n")[0]);
    const merged = monitor.mergeAdapters(cards, parsed, [
      { name: "NVIDIA GeForce RTX 2060", vramMb: 6144, integrated: false },
      { name: "Intel(R) UHD Graphics 630", vramMb: 128, integrated: true },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      name: "NVIDIA GeForce RTX 2060",
      luid: "0x00000000_0x0000d1b5",
      source: "nvidia-smi+counters",
      engines: { "3D": 21, Cuda: 55 },
    });
    expect(merged[1]).toMatchObject({
      name: "Intel(R) UHD Graphics 630",
      vendor: "intel",
      percent: 30,
      temperatureC: null,
      source: "windows-wmi",
    });
    expect(merged[1].temperatureReason).toBeTruthy();
  });

  it("never lists an NVIDIA card twice when nvidia-smi and the counters disagree on its memory", () => {
    const parsed = monitor.parseWindowsGpu(JSON.stringify(WMI));
    // nvidia-smi counts the driver's reserve: 2900 MB against the counters' 1800 MB, past the close-match room.
    const cards = monitor.parseNvidiaCsv(
      "0, NVIDIA GeForce RTX 2060, 37, 2900, 6144, 61, 24.50, P2, 1410, [N/A], 621.47",
    );
    const merged = monitor.mergeAdapters(cards, parsed, [
      { name: "NVIDIA GeForce RTX 2060", vramMb: 6144, integrated: false },
      { name: "Intel(R) UHD Graphics 630", vramMb: 128, integrated: true },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      name: "NVIDIA GeForce RTX 2060",
      luid: "0x00000000_0x0000d1b5",
      source: "nvidia-smi+counters",
    });
    expect(merged[1]).toMatchObject({ name: "Intel(R) UHD Graphics 630", vendor: "intel" });
    // Without the facts nothing says which adapter is the card: no guess is made.
    expect(monitor.mergeAdapters(cards, parsed, [])[0].source).toBe("nvidia-smi");
  });
});

const fakeChild = () => {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    kill: () => void;
    killed: boolean;
  };
  child.stdout = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.emit("exit", null);
  };
  return child;
};

describe("the sampler", () => {
  it("reports an Intel-only PC live from the Windows counters, temperature null with a reason", async () => {
    const intelOnly = {
      source: "wmi",
      engines: [{ Name: `pid_6300_${LUID_I}_phys_0_eng_0_engtype_3D`, UtilizationPercentage: 18 }],
      adapters: [{ Name: `${LUID_I}_phys_0`, DedicatedUsage: 128 * 1024 * 1024, SharedUsage: 0 }],
      processes: [{ Name: `pid_4100_${LUID_I}_phys_0`, DedicatedUsage: 64 * 1024 * 1024 }],
      names: [],
    };
    monitor._setDeps({
      platform: "win32",
      nvidiaSmiPath: () => null,
      runPowerShell: async () => ({ ok: true, stdout: JSON.stringify(intelOnly), error: null }),
    });
    monitor.setGpuContext({
      roles: () => ROLES,
      facts: () => [{ name: "Intel(R) UHD Graphics 620", vramMb: 128, integrated: true }],
    });
    const sample = await monitor.sample();
    expect(sample.gpu.available).toBe(true);
    expect(sample.gpu).toMatchObject({
      name: "Intel(R) UHD Graphics 620",
      percent: 18,
      vramUsedMb: 128,
      vramTotalMb: 128,
      temperatureC: null,
      source: "windows-wmi",
    });
    expect(sample.gpu.temperatureReason).toBeTruthy();
    expect(sample.gpu.processes).toEqual([
      { role: "gpu", pid: 4100, percent: 0, dedicatedMb: 64, luid: "0x00000000_0x0000a0c2" },
    ]);
    expect(monitor.cachedVram()).toMatchObject({ totalMb: 128, freeMb: 0 });
  });

  it("gives a reason, never a number, when no source answers", async () => {
    monitor._setDeps({
      platform: "win32",
      nvidiaSmiPath: () => null,
      runPowerShell: async () => ({ ok: false, stdout: null, error: "blocked" }),
    });
    const sample = await monitor.sample();
    expect(sample.gpu.available).toBe(false);
    expect(sample.gpu.percent).toBeNull();
    expect(sample.gpu.reason).toMatch(
      /nvidia-smi not found.*Windows GPU counters not read: blocked/,
    );
    expect(monitor.cachedVram()).toBeNull();
  });

  it("keeps one streaming nvidia-smi child while the window shows and a page listens, and kills it when hidden", () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const spawn = vi.fn((_cmd: string, _args: string[]) => {
      const c = fakeChild();
      children.push(c);
      return c;
    });
    monitor._setDeps({
      platform: "linux",
      nvidiaSmiPath: () => "/usr/bin/nvidia-smi",
      runProbe: async () => ({ ok: true, stdout: TWO_CARDS, error: null }),
      spawn,
    });
    monitor.setActive(true);
    monitor.subscribe();
    monitor.subscribe();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[1]).toContain("-lms");
    expect(monitor.gpuStreamAlive()).toBe(true);
    monitor.setActive(false);
    expect(children[0]?.killed).toBe(true);
    expect(monitor.gpuStreamAlive()).toBe(false);
    monitor.setActive(true);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(children.filter((c) => !c.killed)).toHaveLength(1);
  });

  it("reads the streamed lines instead of starting a new nvidia-smi", async () => {
    const child = fakeChild();
    const runProbe = vi.fn(async (_cmd: string, _args?: string[]) => ({
      ok: true,
      stdout: TWO_CARDS,
      error: null,
    }));
    monitor._setDeps({
      platform: "linux",
      nvidiaSmiPath: () => "/usr/bin/nvidia-smi",
      runProbe,
      spawn: () => child,
    });
    monitor.setActive(true);
    monitor.subscribe();
    child.stdout.emit("data", TWO_CARDS);
    const sample = await monitor.sample();
    expect(sample.gpu.adapters).toHaveLength(2);
    expect(sample.gpu.name).toBe("NVIDIA GeForce RTX 2060");
    expect(runProbe.mock.calls.some((c) => String(c[0]).includes("nvidia-smi"))).toBe(false);
  });

  it("never spawns nvidia-smi on battery on a hybrid laptop with no FRIDAY work on the card", async () => {
    const spawn = vi.fn((_cmd: string, _args: string[]) => fakeChild());
    const runProbe = vi.fn(async (_cmd: string, _args?: string[]) => ({
      ok: true,
      stdout: TWO_CARDS,
      error: null,
    }));
    monitor._setDeps({
      platform: "linux",
      nvidiaSmiPath: () => "/usr/bin/nvidia-smi",
      runProbe,
      spawn,
    });
    monitor.setGpuContext({ nvidiaAllowed: () => false });
    monitor.setActive(true);
    monitor.subscribe();
    const sample = await monitor.sample();
    expect(spawn).not.toHaveBeenCalled();
    expect(runProbe.mock.calls.some((c) => String(c[0]).includes("nvidia-smi"))).toBe(false);
    expect(sample.gpu.reason).toMatch(/battery/);
  });

  it("stops a running nvidia-smi stream when the PC goes on battery", async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    let allowed = true;
    monitor._setDeps({
      platform: "linux",
      nvidiaSmiPath: () => "/usr/bin/nvidia-smi",
      runProbe: async () => ({ ok: true, stdout: TWO_CARDS, error: null }),
      spawn: () => child,
    });
    monitor.setGpuContext({ nvidiaAllowed: () => allowed });
    monitor.setActive(true);
    monitor.subscribe();
    expect(monitor.gpuStreamAlive()).toBe(true);
    child.stdout.emit("data", TWO_CARDS);
    await monitor.refreshVram();
    expect(child.killed).toBe(false);
    allowed = false;
    // The next reading on the sampler's own cadence closes the stream, not only the one-shot read.
    await vi.advanceTimersByTimeAsync(6000);
    expect(child.killed).toBe(true);
    expect(monitor.gpuStreamAlive()).toBe(false);
  });

  it("starts the Windows counter read at most once per WINDOWS_GPU_MS", async () => {
    vi.useFakeTimers();
    const runPowerShell = vi.fn(async (_script: string) => ({
      ok: true,
      stdout: JSON.stringify(WMI),
      error: null,
    }));
    monitor._setDeps({ platform: "win32", nvidiaSmiPath: () => null, runPowerShell });
    await monitor.refreshVram();
    await vi.advanceTimersByTimeAsync(6000);
    await monitor.refreshVram();
    expect(runPowerShell).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(monitor.WINDOWS_GPU_MS);
    await monitor.refreshVram();
    expect(runPowerShell).toHaveBeenCalledTimes(2);
  });

  it("reads once per 15 s while hidden with a resident model, and not at all without one", async () => {
    vi.useFakeTimers();
    const runProbe = vi.fn(async (_cmd: string, _args?: string[]) => ({
      ok: true,
      stdout: TWO_CARDS,
      error: null,
    }));
    monitor._setDeps({
      platform: "linux",
      nvidiaSmiPath: () => "/usr/bin/nvidia-smi",
      runProbe,
      spawn: () => fakeChild(),
    });
    let resident = false;
    monitor.setActive(false);
    monitor.setGpuContext({ resident: () => resident });
    await vi.advanceTimersByTimeAsync(monitor.HIDDEN_GPU_MS * 2);
    expect(runProbe).not.toHaveBeenCalled();
    resident = true;
    await vi.advanceTimersByTimeAsync(monitor.HIDDEN_GPU_MS);
    expect(runProbe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(monitor.HIDDEN_GPU_MS);
    expect(runProbe).toHaveBeenCalledTimes(2);
    monitor.setActive(true);
  });

  it("tells the GPU-state listener about each fresh reading", async () => {
    const seen: unknown[] = [];
    monitor._setDeps({
      platform: "linux",
      nvidiaSmiPath: () => "/usr/bin/nvidia-smi",
      runProbe: async () => ({ ok: true, stdout: TWO_CARDS, error: null }),
    });
    monitor.onGpuSample((reading: { value: unknown }) => seen.push(reading.value));
    await monitor.refreshVram();
    await monitor.refreshVram();
    monitor.onGpuSample(null);
    expect(seen).toHaveLength(1);
    expect(monitor.cachedVram()).toMatchObject({ totalMb: 6144, freeMb: 6144 - 1820 });
  });
});
