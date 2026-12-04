/**
 * The CUDA step of the llama.cpp chain follows the display driver: the level nvidia-smi printed, else the level of the
 * driver number itself (580 or newer: CUDA 13, 525.60 or newer: CUDA 12), never a blind CUDA 12. The release is the
 * real b12774 asset list: one CPU zip, CUDA 12.4 and 13.5 builds each with its own cudart zip, and Vulkan.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const llama = require_(path.join(root, "electron/llama-runtime.cjs"));
const plan = require_(path.join(root, "electron/setup-plan.cjs"));

const TAG = "b12774";
const NAMES = [
  `llama-${TAG}-bin-win-cpu-x64.zip`,
  `llama-${TAG}-bin-win-cuda-12.4-x64.zip`,
  "cudart-llama-bin-win-cuda-12.4-x64.zip",
  `llama-${TAG}-bin-win-cuda-13.5-x64.zip`,
  "cudart-llama-bin-win-cuda-13.5-x64.zip",
  `llama-${TAG}-bin-win-vulkan-x64.zip`,
];
const ASSETS = NAMES.map((name) => ({
  name,
  url: `https://github.com/ggml-org/llama.cpp/releases/download/${TAG}/${name}`,
  bytes: 1_000_000,
  sha256: "a".repeat(64),
}));

type Facts = Record<string, unknown>;
const card = (driver: string | null, over: Facts = {}) => ({
  vendor: "nvidia",
  name: "card",
  vramGb: 6,
  computeCap: 7.5,
  integrated: false,
  driver,
  ...over,
});
/** Facts of an RTX-class card: `cudaLine` is nvidia-smi's "CUDA Version:" (null when it printed none). */
const facts = (driver: string | null, cudaLine: string | null, over: Facts = {}): Facts => ({
  gpus: [card(driver)],
  gpuVendor: "nvidia",
  driverVersion: driver,
  cudaReady: true,
  vulkan: false,
  cpu: { avx2: true },
  cuda: { driverCuda: cudaLine },
  ...over,
});
const firstStep = (f: Facts) => llama.backendChain(f).chain[0];
const planned = (f: Facts) => {
  const step = firstStep(f);
  return step.backend === "cuda" ? llama.planAssets(step, ASSETS) : { ok: true, zips: [step] };
};
const zipNames = (p: { zips: { name: string }[] }) => p.zips.map((z) => z.name);

describe("cudaLevelFromDriver and the thresholds", () => {
  it("580 or newer is CUDA 13, 525.60 or newer is CUDA 12, below that is none", () => {
    expect(llama.CUDA13_MIN_DRIVER).toBe(580);
    expect(llama.cudaLevelFromDriver("610.88")).toBe(13);
    expect(llama.cudaLevelFromDriver("580.0")).toBe(13);
    expect(llama.cudaLevelFromDriver("579.99")).toBe(12);
    expect(llama.cudaLevelFromDriver("560.94")).toBe(12);
    expect(llama.cudaLevelFromDriver("525.60")).toBe(12);
    expect(llama.cudaLevelFromDriver("525.59")).toBeNull();
    expect(llama.cudaLevelFromDriver("520")).toBeNull();
    expect(llama.cudaLevelFromDriver("")).toBeNull();
    expect(llama.cudaLevelFromDriver(null)).toBeNull();
    expect(llama.cudaLevelFromDriver("not a driver")).toBeNull();
  });

  it("a build fits by major for a whole-number level and by minor for a printed minor", () => {
    expect(llama.cudaBuildFits(13.5, 13)).toBe(true);
    expect(llama.cudaBuildFits(12.4, 13)).toBe(true);
    expect(llama.cudaBuildFits(12.4, 12)).toBe(true);
    expect(llama.cudaBuildFits(13.5, 12)).toBe(false);
    expect(llama.cudaBuildFits(12.4, 12.9)).toBe(true);
    expect(llama.cudaBuildFits(12.8, 12.4)).toBe(false);
    expect(llama.cudaBuildFits(13.5, 12.9)).toBe(false);
  });
});

describe("the driver decides the build when nvidia-smi printed no CUDA line", () => {
  it("driver 610.88 installs cuda-13.5 with cudart-13.5", () => {
    const step = firstStep(facts("610.88", null));
    expect(step).toMatchObject({ backend: "cuda", driverCuda: 13 });
    expect(zipNames(planned(facts("610.88", null)))).toEqual([
      `llama-${TAG}-bin-win-cuda-13.5-x64.zip`,
      "cudart-llama-bin-win-cuda-13.5-x64.zip",
    ]);
  });

  it("driver 560.94 installs cuda-12.4 with cudart-12.4 (12.4 fits a whole CUDA 12 level)", () => {
    expect(firstStep(facts("560.94", null))).toMatchObject({ backend: "cuda", driverCuda: 12 });
    expect(zipNames(planned(facts("560.94", null)))).toEqual([
      `llama-${TAG}-bin-win-cuda-12.4-x64.zip`,
      "cudart-llama-bin-win-cuda-12.4-x64.zip",
    ]);
  });

  it("driver 520 has no CUDA step: the chain ends on the CPU zip", () => {
    const f = facts("520.56", null, { cudaReady: false });
    const { chain, skipped } = llama.backendChain(f);
    expect(chain.map((e: { backend: string }) => e.backend)).toEqual(["cpu"]);
    expect(skipped.find((s: { backend: string }) => s.backend === "cuda")).toBeTruthy();
    expect(llama.planAssets(chain[0], ASSETS)).toMatchObject({ ok: true, variant: "cpu" });
  });

  it("a printed CUDA level wins over the driver number", () => {
    expect(firstStep(facts("610.88", "12.9"))).toMatchObject({ backend: "cuda", driverCuda: 12.9 });
    expect(zipNames(planned(facts("610.88", "12.9")))[0]).toMatch(/cuda-12\.4/);
    expect(zipNames(planned(facts("560.94", "13.0")))[0]).toMatch(/cuda-13\.5/);
  });

  it("an unknown driver level on a CUDA-ready card is CUDA 12, and 12.4 installs (not 'no build up to CUDA 12')", () => {
    const f = facts(null, null);
    expect(firstStep(f)).toMatchObject({ backend: "cuda", driverCuda: 12 });
    expect(planned(f)).toMatchObject({ ok: true });
    expect(zipNames(planned(f))[0]).toMatch(/cuda-12\.4/);
  });

  it("a card below compute capability 7.5 stays on CUDA 12 even with a CUDA 13 driver", () => {
    const f = facts("610.88", null, { gpus: [card("610.88", { computeCap: 6.1 })] });
    expect(firstStep(f)).toMatchObject({ backend: "cuda", maxMajor: 12 });
    expect(zipNames(planned(f))[0]).toMatch(/cuda-12\.4/);
  });

  it("a step with no CUDA level is refused with its own reason, never read as CUDA 12", () => {
    const out = llama.planAssets({ backend: "cuda", variant: "cuda" }, ASSETS);
    expect(out.ok).toBe(false);
    expect(out.reason).toMatch(/CUDA level is unknown/);
  });
});

describe("the install chain and the setup plan name the same build", () => {
  it.each([
    ["610.88", "cuda-13.5-x64", "cudart-13.5-x64"],
    ["560.94", "cuda-12.4-x64", "cudart-12.4-x64"],
  ])(
    "driver %s: setup-plan names %s with %s, the chain installs the same zips",
    (driver, id, rt) => {
      const f = facts(driver, null);
      const chain = llama.backendChain(f).chain;
      const named = plan.nameLlamaChain(chain, f, { nvidia: card(driver) })[0];
      expect(named).toMatchObject({ assetId: id, runtimeAssetId: rt });
      const names = zipNames(planned(f));
      expect(names[0]).toContain(id.replace("-x64", ""));
      expect(names[1]).toBe(`cudart-llama-bin-win-${rt.replace("cudart-", "cuda-")}.zip`);
    },
  );

  it("driver 520: setup-plan names the CPU zip, the chain installs it", () => {
    const f = facts("520.56", null, { cudaReady: false });
    const chain = llama.backendChain(f).chain;
    expect(plan.nameLlamaChain(chain, f, { nvidia: card("520.56") })[0]).toMatchObject({
      backend: "cpu",
      assetId: "cpu-x64",
    });
    expect(llama.planAssets(chain[0], ASSETS)).toMatchObject({ ok: true, variant: "cpu" });
  });
});

describe("one CUDA 13 driver floor for the plan and the install chain", () => {
  it("setup-plan imports CUDA13_MIN_DRIVER from llama-runtime and does not define a second one", () => {
    const text = readFileSync(path.join(root, "electron/setup-plan.cjs"), "utf8");
    expect(text).not.toMatch(/const\s+CUDA13_MIN_DRIVER\s*=/);
    expect(text).toMatch(/\{\s*CUDA13_MIN_DRIVER\s*\}\s*=\s*require\("\.\/llama-runtime\.cjs"\)/);
  });

  it("the name of a CUDA step flips exactly at the floor llama-runtime exports", () => {
    const step = [{ backend: "cuda" }];
    const at = (driver: string) =>
      plan.nameLlamaChain(step, { driverVersion: driver }, { nvidia: null })[0].assetId;
    const floor = llama.CUDA13_MIN_DRIVER as number;
    expect(at(`${floor - 1}.99`)).toBe("cuda-12.4-x64");
    expect(at(`${floor}.0`)).toBe("cuda-13.5-x64");
  });
});
