/**
 * FRIDAY · the live GPU view the pages and the title strip read: every adapter as a bar with its source, FRIDAY's own
 * processes on the card, and the small stable { name, util, vramUsed, vramTotal, temp, active } shape. A value no reader
 * took says why; nothing is invented.
 */
import { describe, expect, it } from "vitest";
import { fridayGpuUse, gpuAdapterRows } from "@/lib/friday/pc-status";
import { gpuLiveOf, type SystemSample } from "@/lib/friday/use-live-metrics";

const gpu = (extra: Partial<SystemSample["gpu"]> = {}): SystemSample["gpu"] => ({
  available: true,
  name: "NVIDIA GeForce RTX 2060",
  percent: 37,
  vramUsedMb: 1820,
  vramTotalMb: 6144,
  vramPercent: 30,
  temperatureC: 61,
  reason: null,
  source: "nvidia-smi+counters",
  adapters: [
    {
      name: "NVIDIA GeForce RTX 2060",
      vendor: "nvidia",
      luid: "a",
      percent: 37,
      engines: { "3D": 21, Cuda: 55, Copy: 0 },
      dedicatedUsedMb: 1820,
      dedicatedTotalMb: 6144,
      sharedUsedMb: 64,
      temperatureC: 61,
      powerW: 24.5,
      source: "nvidia-smi+counters",
    },
    {
      name: "Intel(R) UHD Graphics 630",
      vendor: "intel",
      luid: "b",
      percent: null,
      engines: {},
      dedicatedUsedMb: null,
      dedicatedTotalMb: null,
      sharedUsedMb: 900,
      temperatureC: null,
      temperatureReason: "Windows does not report this card's temperature",
      powerW: null,
      source: "windows-wmi",
    },
  ],
  processes: [
    { role: "ollama", pid: 7, percent: 40, dedicatedMb: 4198, luid: "a" },
    { role: "kernel", pid: 5, percent: 0, dedicatedMb: 900, luid: "a" },
    { role: "renderer", pid: 3, percent: 0, dedicatedMb: 0, luid: "a" },
  ],
  ...extra,
});

describe("the live graphics rows", () => {
  it("shows every adapter with its engines, memory, temperature or reason, power and source", () => {
    const rows = gpuAdapterRows(gpu());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ label: "NVIDIA GeForce RTX 2060", value: 37 });
    expect(rows[0]?.detail).toBe(
      "Cuda 55% · 3D 21% · 1.8 GB / 6 GB VRAM · 61°C · 25 W · nvidia-smi + Windows counters",
    );
    expect(rows[1]?.detail).toMatch(/^load not reported/);
    expect(rows[1]?.detail).toContain("VRAM not reported");
    expect(rows[1]?.detail).toContain("Windows does not report this card's temperature");
    expect(gpuAdapterRows({ ...gpu(), available: false })).toEqual([]);
    expect(gpuAdapterRows(null)).toEqual([]);
  });

  it("names FRIDAY's processes on the card, largest first, and skips an idle one", () => {
    expect(fridayGpuUse(gpu().processes)).toEqual([
      "Ollama · 4.1 GB · 40%",
      "Kernel (speech and tools) · 0.9 GB",
    ]);
    expect(fridayGpuUse(undefined)).toEqual([]);
  });
});

describe("the GPU chip shape", () => {
  it("is active only while FRIDAY computes on the card", () => {
    expect(gpuLiveOf({ gpu: gpu() } as SystemSample)).toEqual({
      name: "NVIDIA GeForce RTX 2060",
      util: 37,
      vramUsed: 1820,
      vramTotal: 6144,
      temp: 61,
      active: true,
    });
    const drawingOnly = gpu({
      processes: [{ role: "gpu", pid: 3, percent: 20, dedicatedMb: 300, luid: "a" }],
    });
    expect(gpuLiveOf({ gpu: drawingOnly } as SystemSample).active).toBe(false);
  });
  it("is all null, never a number, with no reading", () => {
    expect(gpuLiveOf(null)).toEqual({
      name: null,
      util: null,
      vramUsed: null,
      vramTotal: null,
      temp: null,
      active: false,
    });
    expect(gpuLiveOf({ gpu: { ...gpu(), available: false } } as SystemSample).util).toBeNull();
  });
});
