/**
 * Where a resident model sits (GPU, CPU or split), only as its runner reported it: Ollama's `/api/ps` size_vram against
 * size, and llama-server's "offloaded N/M layers to GPU" line read from FRIDAY Core's stderr. Fake owners and fake
 * streams; no process, no hardware.
 */
import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const adaptersMod = require_(
  path.resolve(import.meta.dirname, "../../electron/runner-adapters.cjs"),
);
const rm = require_(path.resolve(import.meta.dirname, "../../electron/runner-manager.cjs"));
const llama = require_(path.resolve(import.meta.dirname, "../../electron/llama-runtime.cjs"));
const matrix = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../../config/runner-matrix.json"), "utf8"),
);
const ttl = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../../config/capability-ttl.json"), "utf8"),
);

type Obj = any;

describe("placementOf", () => {
  const { placementOf } = adaptersMod;
  it("reads video memory against the model size", () => {
    expect(placementOf({ sizeMb: 4096, gpuMb: 4096 })).toEqual({ gpuMb: 4096, placement: "gpu" });
    expect(placementOf({ sizeMb: 4096, gpuMb: 0 })).toEqual({ gpuMb: 0, placement: "cpu" });
    expect(placementOf({ sizeMb: 4096, gpuMb: 2048 })).toEqual({
      gpuMb: 2048,
      placement: "hybrid",
    });
  });
  it("prefers the layer count when llama-server reported one", () => {
    expect(placementOf({ gpuLayers: 28, totalLayers: 33 })).toEqual({
      gpuLayers: 28,
      totalLayers: 33,
      placement: "hybrid",
    });
    expect(placementOf({ gpuLayers: 33, totalLayers: 33 }).placement).toBe("gpu");
    expect(placementOf({ gpuLayers: 0, totalLayers: 33 }).placement).toBe("cpu");
  });
  it("guesses nothing when the runner said nothing", () => {
    expect(placementOf({})).toEqual({});
    expect(placementOf({ sizeMb: 4096, gpuMb: null })).toEqual({});
  });
});

describe("the adapters fill placement", () => {
  it("Ollama's loaded() carries size_vram as gpuMb and its placement", async () => {
    const adapters = adaptersMod.createRunnerAdapters({
      models: {
        ENGINE_CONTROL: { ollama: { probe: () => true } },
        engineStatus: async () => [],
        ollamaRunning: async () => ({
          ok: true,
          models: [
            { id: "big", sizeGb: 8, vramGb: 4 },
            { id: "small", sizeGb: 2, vramGb: 2 },
            { id: "cpu", sizeGb: 2, vramGb: 0 },
          ],
        }),
      },
    });
    const loaded = await adapters.ollama.loaded();
    expect(loaded).toEqual([
      { id: "big", sizeMb: 8192, gpuMb: 4096, placement: "hybrid" },
      { id: "small", sizeMb: 2048, gpuMb: 2048, placement: "gpu" },
      { id: "cpu", sizeMb: 2048, gpuMb: 0, placement: "cpu" },
    ]);
  });
  it("FRIDAY Core's loaded() carries the layers its engine reported", async () => {
    const adapters = adaptersMod.createRunnerAdapters({
      models: {
        ENGINE_CONTROL: {},
        coreEndpoint: () => ({ baseUrl: "http://127.0.0.1:1/v1", apiKey: "k" }),
        coreOffload: () => ({ gpuLayers: 20, totalLayers: 40 }),
      },
      readProps: async () => ({}),
    });
    expect(await adapters["friday-core"].loaded()).toEqual([
      { id: "friday-core", sizeMb: null, gpuLayers: 20, totalLayers: 40, placement: "hybrid" },
    ]);
  });
});

describe("the runner manager keeps placement on resident rows", () => {
  it("passes the reported fields through and drops malformed ones", async () => {
    const adapters: Obj = {};
    for (const id of Object.keys(matrix.runners))
      adapters[id] = { probe: vi.fn(async () => false), canStart: vi.fn(async () => false) };
    adapters.ollama = {
      probe: vi.fn(async () => true),
      loaded: vi.fn(async () => [
        { id: "a", sizeMb: 8192, gpuMb: 4096, placement: "hybrid" },
        { id: "b", sizeMb: 100, gpuMb: -5, placement: "moon", gpuLayers: 9, totalLayers: 3 },
      ]),
    };
    const manager = rm.createRunnerManager({
      matrix,
      adapters,
      table: ttl,
      facts: () => ({ ramGb: 16, platform: "linux" }),
      clock: () => 1_000_000,
    });
    await manager.refresh();
    const rows = manager.status().resident;
    expect(rows.find((m: Obj) => m.id === "a")).toMatchObject({
      runner: "ollama",
      gpuMb: 4096,
      placement: "hybrid",
      gpuLayers: null,
      totalLayers: null,
    });
    expect(rows.find((m: Obj) => m.id === "b")).toMatchObject({
      gpuMb: null,
      placement: null,
      gpuLayers: null,
      totalLayers: null,
    });
  });
});

describe("llama-server's offload line", () => {
  it("is parsed from the current and the older log prefix", () => {
    expect(llama.parseOffload("load_tensors: offloaded 28/33 layers to GPU")).toEqual({
      gpuLayers: 28,
      totalLayers: 33,
    });
    expect(llama.parseOffload("llm_load_tensors: offloaded 33/33 layers to GPU\n")).toEqual({
      gpuLayers: 33,
      totalLayers: 33,
    });
    expect(llama.parseOffload("nothing here")).toBeNull();
    expect(llama.parseOffload("offloaded 40/33 layers to GPU")).toBeNull();
  });
  it("is found across split chunks, and the stream keeps draining after it", () => {
    const stderr = new EventEmitter();
    const child: Obj = { stderr };
    llama.watchOffload(child);
    stderr.emit("data", Buffer.from("model loaded\nload_tensors: offloaded 1"));
    expect(llama.offloadOf(child)).toBeNull();
    stderr.emit("data", Buffer.from("2/24 layers to GPU\n"));
    expect(llama.offloadOf(child)).toEqual({ gpuLayers: 12, totalLayers: 24 });
    stderr.emit("data", Buffer.from("x".repeat(1000)));
    expect(stderr.listenerCount("data")).toBe(1);
    expect(llama.offloadOf(child)).toEqual({ gpuLayers: 12, totalLayers: 24 });
  });
  it("spawns the engine with stderr piped and read, never a visible window", () => {
    const text = readFileSync(
      path.resolve(import.meta.dirname, "../../electron/llama-runtime.cjs"),
      "utf8",
    );
    const fn = text.slice(
      text.indexOf("function spawnEngine("),
      text.indexOf("async function waitHealthy("),
    );
    expect(fn).toContain('stdio: ["ignore", "ignore", "pipe"]');
    expect(fn).toContain("windowsHide: true");
    expect(fn).toContain("watchOffload(child)");
  });
});
