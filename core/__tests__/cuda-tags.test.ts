/**
 * One rule picks the CUDA wheel-index tag (electron/cuda-tags.cjs): the training kit (scripts/setup-training.cjs), the
 * on-demand PyTorch (CUDA) row and the llama-cpp-python wheel of electron/toolchain.cjs all use it, so no tag is fixed in
 * a row any more. The indexes and the driver are injected; nothing touches the network or a GPU.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const tags = require_("../../electron/cuda-tags.cjs") as Record<string, (...a: never[]) => unknown>;
const live = require_("../../electron/cuda-tags.cjs");
const kit = require_("../../scripts/setup-training.cjs") as Record<string, unknown>;
const toolchain = require_("../../electron/toolchain.cjs") as {
  llamaWheelTag: (level: number, deps?: Record<string, unknown>) => Promise<string>;
  pytorchCudaStrategy: (deps: Record<string, unknown>) => Promise<Record<string, unknown>>;
  listTools?: unknown;
};
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

describe("the training kit and the toolchain share one tag rule", () => {
  it("setup-training re-exports the functions of electron/cuda-tags.cjs, it does not hold a copy", () => {
    for (const name of [
      "driverAtLeast",
      "cudaNumber",
      "cudaFromDriver",
      "parseDriverCuda",
      "gpuTagCandidates",
      "fetchCudaTags",
    ]) {
      expect(kit[name], name).toBe(tags[name]);
    }
    expect(read("scripts/setup-training.cjs")).not.toContain("function gpuTagCandidates");
  });

  it("the toolchain has no fixed cu121 or cu124 index left for the PyTorch row", () => {
    const source = read("electron/toolchain.cjs");
    expect(source).not.toContain("whl/cu121");
    expect(source).toContain('require("./cuda-tags.cjs")');
  });
});

describe("llamaWheelTag: the newest tag the project's index lists and the driver covers", () => {
  it("reads the listing, and falls back to the pages that hold a Windows wheel", async () => {
    expect(await toolchain.llamaWheelTag(12.9, { wheelTags: ["cu121", "cu124", "cu125"] })).toBe(
      "cu125",
    );
    expect(await toolchain.llamaWheelTag(12.4, { wheelTags: ["cu121", "cu124", "cu125"] })).toBe(
      "cu124",
    );
    expect(await toolchain.llamaWheelTag(13, { wheelTags: null })).toBe("cu132");
    expect(await toolchain.llamaWheelTag(12.9, { wheelTags: null })).toBe("cu125");
    expect(await toolchain.llamaWheelTag(12.4, { wheelTags: null })).toBe("cu124");
    expect(await toolchain.llamaWheelTag(12.2, { wheelTags: null })).toBe("cu121");
    expect(await toolchain.llamaWheelTag(11.8, { wheelTags: null })).toBe("cu121");
  });
});

describe("pytorchCudaStrategy: the PyTorch (CUDA) row follows the driver", () => {
  const smi = (header: string, driver: string, cap = "8.6") => ({
    run: async (cmd: string, args: string[]) => {
      if (cmd !== "nvidia-smi") return "";
      if (args.join(" ").includes("compute_cap")) return cap;
      if (args.join(" ").includes("driver_version")) return driver;
      return header;
    },
  });
  const listing = ["cu118", "cu126", "cu128", "cu130", "cu132"];

  it("takes the newest index the driver's CUDA covers", async () => {
    const out = await toolchain.pytorchCudaStrategy({
      ...smi("NVIDIA-SMI 581.15  CUDA Version: 13.0", "581.15"),
      cudaTags: listing,
    });
    // A driver of 580 or newer starts every CUDA 13 build (minor-version compatibility), and cu130 no longer gets releases.
    expect(out).toMatchObject({ ok: true, pipIndex: "https://download.pytorch.org/whl/cu132" });
    const older = await toolchain.pytorchCudaStrategy({
      ...smi("NVIDIA-SMI 561.0  CUDA Version: 12.6", "561.0"),
      cudaTags: listing,
    });
    expect(older["pipIndex"]).toBe("https://download.pytorch.org/whl/cu126");
  });

  it("a Blackwell card never gets cu126, and a card with no CUDA kernels in new builds stops at cu128", async () => {
    const blackwell = await toolchain.pytorchCudaStrategy({
      ...smi("CUDA Version: 13.2", "590.1", "12.0"),
      cudaTags: listing,
    });
    expect(blackwell["pipIndex"]).toBe("https://download.pytorch.org/whl/cu132");
    const pascal = await toolchain.pytorchCudaStrategy({
      ...smi("CUDA Version: 13.2", "590.1", "6.1"),
      cudaTags: listing,
    });
    expect(pascal["pipIndex"]).toBe("https://download.pytorch.org/whl/cu126");
  });

  it("reads the CUDA version under both labels nvidia-smi prints (the newer drivers renamed it)", () => {
    const old = "NVIDIA-SMI 595.97    Driver Version: 595.97    CUDA Version: 13.2     |";
    const renamed = "NVIDIA-SMI 621.47    KMD Version: 621.47    CUDA UMD Version: 13.5     |";
    const hardware = require_(path.join(ROOT, "electron/hardware.cjs"));
    for (const read of [live.parseDriverCuda, hardware.parseCudaDriverVersion]) {
      expect(read(old)).toBe("13.2");
      expect(read(renamed)).toBe("13.5");
    }
    // The driver's own version is never read as a CUDA version, and "no header" stays "not known".
    expect(live.parseDriverCuda("KMD Version: 621.47")).toBe("");
    expect(hardware.parseCudaDriverVersion("KMD Version: 621.47")).toBeNull();
  });

  it("one table of driver floors (config/gpu-driver-floors.json), and a newer minor only when the driver names it", () => {
    const floors = JSON.parse(read("config/gpu-driver-floors.json")).nvidia.cuda;
    expect(live.GPU_TORCH_DEFAULTS.driverCuda).toEqual(
      floors.map((r: { minDriver: string; cuda: string }) => [r.minDriver, r.cuda]),
    );
    expect(JSON.parse(read("config/training-envs.json")).gpuTorch.driverCuda).toBeUndefined();
    const available = ["cu126", "cu128", "cu130", "cu132", "cu134", "cu135"];
    const pick = (cuda: string) => live.gpuTagCandidates({ cuda, cap: 8.9, available })[0];
    expect(pick(live.cudaFromDriver("580.88"))).toBe("cu132");
    expect(pick("13.5")).toBe("cu135");
    expect(pick("12.9")).toBe("cu128");
  });

  it("keeps the row's own index when there is no driver or no tag fits, and never fails", async () => {
    const none = await toolchain.pytorchCudaStrategy({ ...smi("", ""), cudaTags: listing });
    expect(none["ok"]).toBe(true);
    expect(none["pipIndex"]).toBeUndefined();
    const tiny = await toolchain.pytorchCudaStrategy({
      ...smi("CUDA Version: 11.8", "520.1"),
      cudaTags: listing,
    });
    expect(tiny["ok"]).toBe(true);
    expect(tiny["pipIndex"]).toBeUndefined();
  });
});
