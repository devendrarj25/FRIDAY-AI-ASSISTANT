/**
 * GPU gates of the toolkit plan: an AMD or Intel integrated GPU counts for the Vulkan SDK, and a PC with no matching
 * GPU says "no GPU available" (the CUDA row keeps its driver text only when the PC's GPUs were not measured). Both are
 * Install Manager rows now (R10), so the generic gate is read from an entry handed to the plan.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

const row = (id: string) =>
  [...manifest.prefetch, ...manifest.onDemand].find((entry: { id: string }) => entry.id === id);
const plan = (id: string, facts: unknown, detected: Record<string, unknown> = {}) =>
  toolkit.toolkitPlan({
    // An Install Manager row carries the ON-DEMAND verdict; the gate itself is read as a plan entry would be.
    entries: [{ ...row(id), verdict: "DEFAULT" }],
    facts,
    detected,
    known: () => true,
    env: {},
  })[0];

describe("readFacts", () => {
  it("keeps an integrated GPU's vendor (an AMD APU or an Intel iGPU is what the Vulkan SDK is for)", async () => {
    const facts = await toolkit.readFacts({
      hardware: {
        gpus: [
          { vendor: "Intel", integrated: true },
          { vendor: "NVIDIA", integrated: false },
        ],
        memory: { totalGb: 15.8 },
      },
    });
    expect(facts.gpus.sort()).toEqual(["intel", "nvidia"]);
    expect(facts.ramGb).toBeCloseTo(15.8);
  });
});

describe("GPU-gated rows", () => {
  it("installs the Vulkan SDK on an Intel iGPU PC and skips it with `no GPU available` without one", () => {
    expect(plan("Vulkan SDK", { gpus: ["intel"], ramGb: 16 }).action).toBe("install");
    const skipped = plan("Vulkan SDK", { gpus: ["nvidia"], ramGb: 16 });
    expect(skipped).toMatchObject({ action: "skip", note: "no GPU available" });
  });

  it("says `no GPU available` for the CUDA Toolkit when the PC has no NVIDIA GPU, and keeps the driver text when the GPUs were not measured", () => {
    expect(plan("CUDA Toolkit", { gpus: ["intel"], ramGb: 16 })).toMatchObject({
      action: "skip",
      note: "no GPU available",
    });
    expect(plan("CUDA Toolkit", null).note).toMatch(/no NVIDIA GPU driver/);
    expect(plan("CUDA Toolkit", { gpus: ["nvidia"], ramGb: 16 }).note).toMatch(
      /no NVIDIA GPU driver/,
    );
  });
});
