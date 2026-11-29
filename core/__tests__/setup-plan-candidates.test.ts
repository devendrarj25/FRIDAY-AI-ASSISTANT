/**
 * The two optional groups of the setup plan (electron/setup-plan.cjs): `Candidates` and `Training kit`. Each carries its
 * real size and its switch. Opted in, the bytes join the download total as an extra stage; otherwise the group is a
 * SKIPPED row that is never counted. The training brain env needs an NVIDIA card (compute capability 7.5 or newer,
 * driver 525.60 or newer); every env needs free disk of the whole kit plus 20 GB. Pure: injected facts and manifests.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const GIB = 1024 ** 3;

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
const MANIFEST = {
  variants: [
    { id: "e4b", files: [{ bytes: 999 }] },
    { id: "q4b", candidate: true, files: [{ bytes: 1000 }, { bytes: 200 }] },
  ],
  candidates: { rows: [{ id: "emb", candidate: true, files: [{ bytes: 300 }] }] },
};
const PINS = {
  asr: { candidate: true, files: { "model.safetensors": { bytes: 4000 } } },
  notCandidate: { files: { x: { bytes: 77777 } } },
};
const GPU_OK = {
  vendor: "nvidia",
  name: "card",
  vramGb: 12,
  computeCap: 8.6,
  driver: "551.23",
  integrated: false,
};
const facts = (extra: Record<string, unknown> = {}) => ({
  vramGb: 12,
  vramFreeGb: 11,
  ramGb: 32,
  ramFreeGb: 24,
  diskFreeGb: 500,
  gpuVendor: "nvidia",
  gpus: [GPU_OK],
  cudaReady: true,
  driverVersion: "551.23",
  cpuClass: "mid",
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  vulkan: true,
  cuda: { driverCuda: 12, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
  ...extra,
});
const deps = (extra: Record<string, unknown> = {}) => ({
  llamaPin: PIN,
  root: "/fake/FRIDAY",
  exists: () => false,
  statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
  candidates: { manifest: MANIFEST, pins: PINS },
  trainingEnvs: {
    envs: [
      { name: "friday-train-brain", sizeBytes: 9 * GIB },
      { name: "friday-train-voice", sizeBytes: 3 * GIB },
      { name: "friday-train-memory", sizeBytes: 2 * GIB },
    ],
  },
  env: {},
  ...extra,
});
const group = (p: any, id: string) => p.optional.find((g: any) => g.id === id);
const stage = (p: any, name: string) => p.download.byStage.find((s: any) => s.stage === name);

describe("Candidates group", () => {
  it("sums every candidate row of the manifest and voice-pins, ignores rows not flagged", () => {
    const p = plan.buildSetupPlan(facts(), deps());
    expect(group(p, "candidates").bytes).toBe(1000 + 200 + 300 + 4000);
  });

  it("without the switch it is a SKIPPED row with its size and switch, never counted", () => {
    const off = plan.buildSetupPlan(facts(), deps());
    const g = group(off, "candidates");
    expect(g).toMatchObject({
      state: "skipped",
      optedIn: false,
      switch: "FRIDAY_SETUP_CANDIDATES",
    });
    expect(stage(off, "candidates")).toBeUndefined();
    expect(off.skipped.some((s: any) => /candidates/i.test(s.id))).toBe(false);
    const lines = plan.describePlan(off).join("\n");
    expect(lines).toMatch(
      /Candidates: SKIPPED, about .* GB, not in the total; set FRIDAY_SETUP_CANDIDATES=1/,
    );
  });

  it("FRIDAY_SETUP_CANDIDATES=1 adds the bytes as a stage and to the total", () => {
    const off = plan.buildSetupPlan(facts(), deps());
    const on = plan.buildSetupPlan(facts(), deps({ env: { FRIDAY_SETUP_CANDIDATES: "1" } }));
    expect(stage(on, "candidates").bytes).toBe(5500);
    expect(on.download.totalBytes - off.download.totalBytes).toBe(5500);
    expect(on.downloadBytes).toBe(on.download.totalBytes);
    expect(group(on, "candidates").state).toBe("planned");
  });

  it("offline counts nothing even when opted in", () => {
    const p = plan.buildSetupPlan(
      facts({ network: { online: false, metered: false } }),
      deps({ env: { FRIDAY_SETUP_CANDIDATES: "1" } }),
    );
    expect(stage(p, "candidates").bytes).toBe(0);
  });
});

describe("Training kit group", () => {
  it("reads sizeBytes of every env and is SKIPPED, uncounted and no notice without the switch", () => {
    const p = plan.buildSetupPlan(facts(), deps());
    const g = group(p, "training-kit");
    expect(g.bytes).toBe(14 * GIB);
    expect(g).toMatchObject({ state: "skipped", switch: "FRIDAY_SETUP_TRAINING" });
    expect(stage(p, "training")).toBeUndefined();
    expect(plan.describePlan(p).join("\n")).toMatch(
      /Training kit: SKIPPED, about 14 GB.*FRIDAY_SETUP_TRAINING=1/,
    );
  });

  it("falls back to the planner estimate brain 8, voice 3, memory 2 GB when no manifest exists", () => {
    const p = plan.buildSetupPlan(facts(), deps({ trainingEnvs: null }));
    expect(group(p, "training-kit").bytes).toBe(13 * GIB);
    expect(group(p, "training-kit").envs.map((e: any) => e.name)).toEqual([
      "brain",
      "voice",
      "memory",
    ]);
  });

  it("opted in on an NVIDIA 7.5+ card with driver 525.60+ and room: all envs join the total", () => {
    const p = plan.buildSetupPlan(facts(), deps({ env: { FRIDAY_SETUP_TRAINING: "1" } }));
    expect(stage(p, "training").bytes).toBe(14 * GIB);
    expect(group(p, "training-kit").envs.every((e: any) => e.state === "planned")).toBe(true);
  });

  it.each([
    ["no NVIDIA card", { gpus: [], vramGb: null, gpuVendor: null }, /NVIDIA/],
    [
      "compute capability below 7.5",
      { gpus: [{ ...GPU_OK, computeCap: 6.1 }] },
      /compute capability 6\.1 is below 7\.5/,
    ],
    [
      "driver below 525.60",
      { gpus: [{ ...GPU_OK, driver: "522.30" }] },
      /driver 522\.30 is older than 525\.60/,
    ],
  ])("skips only the brain env by plan with %s", (_why, over, reason) => {
    const p = plan.buildSetupPlan(facts(over), deps({ env: { FRIDAY_SETUP_TRAINING: "1" } }));
    const envs = group(p, "training-kit").envs;
    const brain = envs.find((e: any) => e.name === "brain");
    expect(brain.state).toBe("skipped-by-plan");
    expect(brain.reason).toMatch(reason);
    expect(
      envs.filter((e: any) => e.name !== "brain").every((e: any) => e.state === "planned"),
    ).toBe(true);
    expect(stage(p, "training").bytes).toBe(5 * GIB);
  });

  it("free disk below the kit plus 20 GB skips every env by plan with that reason", () => {
    const p = plan.buildSetupPlan(
      facts({ diskFreeGb: 30 }),
      deps({ env: { FRIDAY_SETUP_TRAINING: "1" } }),
    );
    const envs = group(p, "training-kit").envs;
    expect(
      envs.every((e: any) => e.state === "skipped-by-plan" && /plus 20 GB/.test(e.reason)),
    ).toBe(true);
    expect(stage(p, "training").bytes).toBe(0);
  });

  it("an unmeasured disk is skipped by plan too", () => {
    const p = plan.buildSetupPlan(
      facts({ diskFreeGb: null }),
      deps({ env: { FRIDAY_SETUP_TRAINING: "1" } }),
    );
    expect(group(p, "training-kit").envs[1].reason).toMatch(/could not be measured/);
  });

  it("keeps the optional groups in the Doctor's required set", () => {
    const p = plan.buildSetupPlan(facts(), deps());
    expect(plan.toJSON(p).optional.map((g: any) => g.id)).toEqual(["candidates", "training-kit"]);
  });
});

describe("the candidates switch has one definition", () => {
  it("setup-plan exports it and the prefetch step reads that one, not its own copy", () => {
    const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
    expect(plan.CANDIDATES_SWITCH).toBe("FRIDAY_SETUP_CANDIDATES");
    expect(prefetch.CANDIDATES_SWITCH).toBe(plan.CANDIDATES_SWITCH);
    const text = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    expect(text).not.toMatch(/CANDIDATES_SWITCH\s*=\s*"FRIDAY_SETUP_CANDIDATES"/);
    expect(text).toMatch(/\{\s*CANDIDATES_SWITCH\s*\}\s*=\s*setupPlan/);
  });
});
