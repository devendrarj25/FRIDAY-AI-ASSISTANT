/**
 * The download total of the setup plan (electron/setup-plan.cjs): `download: { totalBytes, byStage }` is the one number
 * setup prints as "plan Y GB". It sums every stage that fetches bytes (llama.cpp with its cudart zip, the CUDA and ONNX
 * libraries, both chat models, FRIDAY Core with its second model and projectors, recall, voice, the EXE packs, extra
 * stages) minus what is already on disk, and `downloadBytes` stays equal to it. Pure: injected facts, pin, disk and
 * manifests; no hardware, no network, no real disk.
 */
import { describe, expect, it, afterAll } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const coreManifest = JSON.parse(readFileSync(path.join(root, "config/friday-core.json"), "utf8"));

const PIN = {
  kind: "pinned",
  version: "12230",
  tag: "b12230",
  assets: [
    {
      name: "llama-b12230-bin-win-cpu-x64.zip",
      url: "https://example.invalid/llama-b12230-bin-win-cpu-x64.zip",
      bytes: 24898046,
      sha256: "a".repeat(64),
    },
  ],
};
const FRIDAY_ROOT = "/fake/FRIDAY";
const deps = (extra: Record<string, unknown> = {}) => ({
  llamaPin: PIN,
  root: FRIDAY_ROOT,
  exists: () => false,
  statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
  ...extra,
});

type Facts = Record<string, any>;
const base = (extra: Facts = {}): Facts => ({
  vramGb: null,
  vramFreeGb: null,
  ramGb: 16,
  ramFreeGb: 12,
  diskFreeGb: 200,
  gpuVendor: null,
  gpuName: null,
  gpus: [],
  cudaReady: false,
  driverVersion: null,
  cpuClass: "mid",
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  vulkan: false,
  cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
  ...extra,
});
/** The owner's PC: 15.8 GB RAM, RTX 2060 6 GB (cc 7.5), driver 610.88, no Vulkan, AVX2. */
const owner = (): Facts =>
  base({
    vramGb: 6,
    vramFreeGb: 5.2,
    ramGb: 15.8,
    ramFreeGb: 5.8,
    gpuVendor: "nvidia",
    gpuName: "Test NVIDIA card",
    gpus: [
      {
        vendor: "nvidia",
        name: "Test NVIDIA card",
        vramGb: 6,
        vramCapped: false,
        driver: "610.88",
        integrated: false,
        computeCap: 7.5,
      },
    ],
    cudaReady: true,
    driverVersion: "610.88",
    cuda: { driverCuda: "13.5", cublas12: false, cudnn9: false, runtimeFilesFound: false },
  });

type Stage = { stage: string; bytes: number };
const stageOf = (p: any, name: string): number =>
  (p.download.byStage as Stage[]).find((s) => s.stage === name)?.bytes ?? -1;
const variantBytes = (id: string): number =>
  coreManifest.variants
    .find((v: { id: string }) => v.id === id)
    .files.reduce((sum: number, f: { sizeHint: number }) => sum + f.sizeHint, 0);

describe("setup plan download total: the shape", () => {
  it("download.totalBytes is the sum of byStage and downloadBytes equals it", () => {
    const p = plan.buildSetupPlan(owner(), deps());
    expect(Array.isArray(p.download.byStage)).toBe(true);
    const sum = (p.download.byStage as Stage[]).reduce((n, s) => n + s.bytes, 0);
    expect(p.download.totalBytes).toBe(sum);
    expect(p.downloadBytes).toBe(p.download.totalBytes);
    for (const s of p.download.byStage as Stage[]) {
      expect(typeof s.stage).toBe("string");
      expect(Number.isInteger(s.bytes) && s.bytes >= 0).toBe(true);
    }
  });

  it("the owner PC: the CUDA 13.5 build counts with its cudart zip, and both chat models count", () => {
    const p = plan.buildSetupPlan(owner(), deps());
    expect(p.llama.install.assetId).toBe("cuda-13.5-x64");
    expect(p.llama.install.runtimeAssetId).toBe("cudart-13.5-x64");
    const assets = coreManifest.runtime.assets as { id: string; sizeHint: number }[];
    const bytes = (id: string) => assets.find((a) => a.id === id)!.sizeHint;
    expect(stageOf(p, "llama")).toBe(bytes("cuda-13.5-x64") + bytes("cudart-13.5-x64"));
    expect(p.chat.fastModel.tag).toBe("qwen3.5:2b");
    expect(p.chat.bestModel.tag).toBe("qwen3.5:4b");
    expect(p.chat.voice).toBeNull();
    const GIB = 1024 ** 3;
    // only the two chat models count: there is no voice twin any more
    expect(stageOf(p, "chat")).toBe(
      Math.round(p.chat.fastModel.sizeGb * GIB) + Math.round(p.chat.bestModel.sizeGb * GIB),
    );
    expect(stageOf(p, "voice")).toBe(p.voice.downloadBytes);
  });

  it("a chat model Ollama already holds is not counted again", () => {
    const all = plan.buildSetupPlan(owner(), deps());
    const held = plan.buildSetupPlan(owner(), deps({ installedModels: ["qwen3.5:2b"] }));
    expect(stageOf(held, "chat")).toBeLessThan(stageOf(all, "chat"));
    const GIB = 1024 ** 3;
    expect(stageOf(all, "chat") - stageOf(held, "chat")).toBe(Math.round(2.7 * GIB));
  });

  it("offline: nothing is fetched, so the total is zero", () => {
    const f = owner();
    f["network"] = { online: false };
    const p = plan.buildSetupPlan(f, deps({ core: {}, extraStages: [{ stage: "x", bytes: 5 }] }));
    expect(p.download.totalBytes).toBe(0);
    expect(p.downloadBytes).toBe(0);
  });
});

describe("setup plan download total: FRIDAY Core and recall", () => {
  it("is off until the caller opts in (no Core stage, today's sum)", () => {
    const p = plan.buildSetupPlan(owner(), deps());
    expect(stageOf(p, "core")).toBe(-1);
    expect(p.core).toBeUndefined();
  });

  it("counts Core E4B and E2B with their projectors and the recall embedder", () => {
    const p = plan.buildSetupPlan(owner(), deps({ core: {} }));
    expect(stageOf(p, "core")).toBe(variantBytes("e4b") + variantBytes("e2b"));
    expect(stageOf(p, "recall")).toBe(variantBytes("recall"));
    const byRole = Object.fromEntries(
      p.core.items.map((i: { role: string; id: string }) => [i.role, i.id]),
    );
    expect(byRole["fast"]).toBe("friday-core");
    expect(byRole["fallback"]).toBe("friday-core-lite");
    expect(p.core.items.find((i: { id: string }) => i.id === "friday-core-lite").files).toEqual(
      expect.arrayContaining(["friday-core-e2b.gguf", "friday-core-e2b-mmproj.gguf"]),
    );
  });

  it("a Core file already on disk at its pinned size is not counted", () => {
    const e4b = coreManifest.variants.find((v: { id: string }) => v.id === "e4b");
    const model = e4b.files[0];
    const stat = (p: string) =>
      p.replace(/\\/g, "/").endsWith(`/${model.disk}`) ? { size: model.sizeHint } : null;
    const p = plan.buildSetupPlan(owner(), deps({ core: { stat } }));
    expect(stageOf(p, "core")).toBe(variantBytes("e4b") + variantBytes("e2b") - model.sizeHint);
    // a file of the wrong size is a partial file: counted whole
    const short = (path_: string) => (stat(path_) ? { size: model.sizeHint - 1 } : null);
    const q = plan.buildSetupPlan(owner(), deps({ core: { stat: short } }));
    expect(stageOf(q, "core")).toBe(variantBytes("e4b") + variantBytes("e2b"));
  });

  it("the same 9B in Ollama: Core Pro is skipped by the plan with the reason, and no bytes", () => {
    // a 10 GB card holds the 9B whole with its projector (an 8 GB card gets the 8-bit 4b)
    const tenGb = owner();
    tenGb["vramGb"] = 10;
    tenGb["gpus"][0].vramGb = 10;
    const p = plan.buildSetupPlan(tenGb, deps({ core: {} }));
    expect(p.chat.bestModel.tag).toBe("qwen3.5:9b");
    const pro = p.core.items.find((i: { id: string }) => i.id === "friday-core-pro");
    expect(pro.state).toBe("skipped-by-plan");
    expect(pro.reason).toBe(
      "the same 9B is in Ollama as qwen3.5:9b; the Models page fetches the GGUF on demand",
    );
    expect(p.skipped).toEqual(
      expect.arrayContaining([{ id: "friday-core-pro", reason: pro.reason }]),
    );
    expect(stageOf(p, "core")).not.toBeGreaterThanOrEqual(
      variantBytes("e4b") + variantBytes("e2b") + variantBytes("q9b"),
    );
  });

  it("a different Ollama best model: Core Pro is offered on demand, never skipped as the same 9B", () => {
    const p = plan.buildSetupPlan(base({ ramGb: 32, ramFreeGb: 24 }), deps({ core: {} }));
    expect(p.chat.bestModel.tag).not.toBe("qwen3.5:9b");
    const pro = p.core.items.find((i: { id: string }) => i.id === "friday-core-pro");
    expect(pro.state).toBe("offered");
    expect(p.skipped.some((s: { id: string }) => s.id === "friday-core-pro")).toBe(false);
    expect(p.offered.some((o: { id: string }) => o.id === "friday-core-pro")).toBe(true);
  });

  it("a PC too small for any Core model plans no Core files", () => {
    const p = plan.buildSetupPlan(base({ ramGb: 8, ramFreeGb: 5 }), deps({ core: {} }));
    expect(stageOf(p, "core")).toBe(0);
    expect(p.core.items.filter((i: { role: string }) => i.role === "fast")).toHaveLength(0);
  });

  it("an unreadable Core manifest never throws and counts nothing", () => {
    const p = plan.buildSetupPlan(owner(), deps({ core: { manifest: null } }));
    expect(stageOf(p, "core")).toBe(0);
    expect(stageOf(p, "recall")).toBe(0);
    expect(p.downloadBytes).toBe(p.download.totalBytes);
  });
});

describe("setup plan download total: EXE packs and extra stages", () => {
  const MANIFEST = {
    packs: [
      { id: "a", tier: "bundled", sha256: "a".repeat(64), bytes: 1000 },
      { id: "b", tier: "bundled", sha256: "b".repeat(64), bytes: 2000 },
      { id: "c", tier: "on-demand", sha256: "c".repeat(64), bytes: 999999 },
    ],
  };
  const WHEELS = [
    { sha256: "d".repeat(64), bytes: 300 },
    { sha256: "e".repeat(64), bytes: 400 },
  ];

  it("counts the bundled packs and wheels that are not in the cache yet", () => {
    const p = plan.buildSetupPlan(
      owner(),
      deps({ exePacks: { manifest: MANIFEST, wheels: WHEELS, stat: () => null } }),
    );
    expect(stageOf(p, "exe-packs")).toBe(1000 + 2000 + 300 + 400);
  });

  it("a pack or wheel already cached at its pinned size is not counted", () => {
    const stat = (file: string) => {
      const f = file.replace(/\\/g, "/");
      if (f.endsWith(`/${"a".repeat(64)}.bin`)) return { size: 1000 };
      if (f.endsWith(`/${"d".repeat(64)}.whl`)) return { size: 300 };
      if (f.endsWith(`/${"b".repeat(64)}.bin`)) return { size: 5 };
      return null;
    };
    const p = plan.buildSetupPlan(
      owner(),
      deps({ exePacks: { manifest: MANIFEST, wheels: WHEELS, stat } }),
    );
    expect(stageOf(p, "exe-packs")).toBe(2000 + 400);
  });

  it("no exePacks option: no EXE pack stage", () => {
    expect(stageOf(plan.buildSetupPlan(owner(), deps()), "exe-packs")).toBe(-1);
  });

  it("extra stages (toolchain, candidates, training kit) join the sum; bad rows are dropped", () => {
    const p = plan.buildSetupPlan(
      owner(),
      deps({
        extraStages: [
          { stage: "toolchain", bytes: 1234 },
          { stage: "", bytes: 5 },
          { stage: "bad", bytes: -3 },
          { stage: "nan", bytes: Number.NaN },
        ],
      }),
    );
    expect(stageOf(p, "toolchain")).toBe(1234);
    expect(stageOf(p, "bad")).toBe(-1);
    expect(stageOf(p, "nan")).toBe(-1);
    const without = plan.buildSetupPlan(owner(), deps());
    expect(p.download.totalBytes).toBe(without.download.totalBytes + 1234);
  });

  it("the plan stays JSON-clean and describePlan names the Core stages", () => {
    const p = plan.buildSetupPlan(owner(), deps({ core: {} }));
    expect(JSON.parse(JSON.stringify(plan.toJSON(p))).downloadBytes).toBe(p.downloadBytes);
    expect(plan.describePlan(p).join("\n")).toMatch(/FRIDAY Core/);
  });
});
