/**
 * The two optional groups of the setup plan (electron/setup-plan.cjs): `Candidates` and `Training kit`. Each carries its
 * real size and its switch. Candidates are opt-in: opted in, the bytes join the download total as an extra stage;
 * otherwise the group is a SKIPPED row that is never counted. The Training kit is a default that follows
 * scripts/setup-training.cjs: the Lite kit on every PC, the Full kit on an NVIDIA card with 6 GB, compute capability 7.5,
 * driver 525.60 and 60 GB free disk, else skipped with the reason. Pure: injected facts and manifests.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const GIB = 1024 ** 3;
const LITE = 150_000_000;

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
      {
        name: "friday-train-brain",
        sizeBytes: 9 * GIB,
        torch: "2.9.1+cu128",
        requires: { gpu: "nvidia", minComputeCap: 7.5, minDriver: "525.60" },
      },
      { name: "friday-train-voice", sizeBytes: 3 * GIB, torch: "2.9.1+cpu" },
      { name: "friday-train-memory", sizeBytes: 2 * GIB, torch: "2.9.1+cpu" },
    ],
    liteKit: { name: "friday-train-lite", sizeBytes: LITE },
    kitPolicy: { minVramMb: 6000, minFreeDiskGb: 60, switch: "FRIDAY_SETUP_TRAINING" },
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

const kitRows = (p: any) => group(p, "training-kit").envs as any[];
const rowOf = (p: any, name: string) => kitRows(p).find((e) => e.name === name);
const withEnv = (value?: string) =>
  deps({ env: value === undefined ? {} : { FRIDAY_SETUP_TRAINING: value } });
const TRAIN_CPU_ROWS = ["voice", "memory"];

describe("Training kit group", () => {
  it("is a default: the Lite kit and the three torch envs are planned and join the download total", () => {
    const p = plan.buildSetupPlan(facts(), withEnv());
    const g = group(p, "training-kit");
    expect(g).toMatchObject({
      state: "planned",
      mode: "auto",
      optedIn: false,
      switch: "FRIDAY_SETUP_TRAINING",
    });
    expect(g.bytes).toBe(LITE + 14 * GIB);
    expect(kitRows(p).map((e) => [e.name, e.kit, e.state])).toEqual([
      ["lite", "lite", "planned"],
      ["brain", "full", "planned"],
      ["voice", "full", "planned"],
      ["memory", "full", "planned"],
    ]);
    expect(stage(p, "training").bytes).toBe(LITE + 14 * GIB);
    expect(plan.describePlan(p).join("\n")).toMatch(
      /Training kit: 14\.1 GB in the download total \(lite, brain, voice, memory\)/,
    );
  });

  it("falls back to the planner estimate (Lite 150 MiB, brain 8, voice 3, memory 2 GB) when no manifest exists", () => {
    const p = plan.buildSetupPlan(facts(), deps({ trainingEnvs: null }));
    expect(group(p, "training-kit").bytes).toBe(13 * GIB + 150 * 1024 ** 2);
    expect(kitRows(p).map((e) => e.name)).toEqual(["lite", "brain", "voice", "memory"]);
  });

  it("FRIDAY_SETUP_TRAINING=0 turns the Full kit off and keeps the Lite kit", () => {
    const p = plan.buildSetupPlan(facts(), withEnv("0"));
    expect(rowOf(p, "lite").state).toBe("planned");
    for (const name of ["brain", ...TRAIN_CPU_ROWS]) {
      expect(rowOf(p, name)).toMatchObject({
        state: "skipped-by-plan",
        reason: "turned off (FRIDAY_SETUP_TRAINING=0)",
      });
    }
    expect(stage(p, "training").bytes).toBe(LITE);
  });

  it("a PC with no GPU skips every Full env with exactly `no GPU available`, Lite stays", () => {
    const p = plan.buildSetupPlan(facts({ gpus: [], vramGb: null, gpuVendor: null }), withEnv());
    expect(rowOf(p, "lite").state).toBe("planned");
    for (const name of ["brain", ...TRAIN_CPU_ROWS]) {
      expect(rowOf(p, name)).toMatchObject({
        state: "skipped-by-plan",
        reason: "no GPU available",
      });
    }
    expect(stage(p, "training").bytes).toBe(LITE);
    expect(plan.describePlan(p).join("\n")).toMatch(
      /Training kit brain: skipped, no GPU available/,
    );
  });

  it.each([
    [
      "video memory under 6 GB",
      { gpus: [{ ...GPU_OK, vramGb: 4 }] },
      /5\.9 GB video memory.*found card, 4 GB/,
    ],
    [
      "compute capability below 7.5",
      { gpus: [{ ...GPU_OK, computeCap: 6.1 }] },
      /compute capability 7\.5 or newer.*capability 6\.1/,
    ],
    [
      "driver below 525.60",
      { gpus: [{ ...GPU_OK, driver: "522.30" }] },
      /driver 525\.60 or newer.*driver 522\.30/,
    ],
  ])("by default a card with %s skips the whole Full kit", (_why, over, reason) => {
    const p = plan.buildSetupPlan(facts(over), withEnv());
    for (const name of ["brain", ...TRAIN_CPU_ROWS]) {
      expect(rowOf(p, name).state).toBe("skipped-by-plan");
      expect(rowOf(p, name).reason).toMatch(reason);
    }
    expect(stage(p, "training").bytes).toBe(LITE);
  });

  it("forced (=1) waives the video memory floor and only the brain env needs the card", () => {
    const small = plan.buildSetupPlan(facts({ gpus: [{ ...GPU_OK, vramGb: 4 }] }), withEnv("1"));
    expect(group(small, "training-kit")).toMatchObject({ mode: "force", optedIn: true });
    expect(kitRows(small).every((e) => e.state === "planned")).toBe(true);
    const old = plan.buildSetupPlan(
      facts({ gpus: [{ ...GPU_OK, computeCap: 6.1 }] }),
      withEnv("1"),
    );
    expect(rowOf(old, "brain").reason).toMatch(/compute capability 7\.5 or newer.*capability 6\.1/);
    expect(TRAIN_CPU_ROWS.every((n) => rowOf(old, n).state === "planned")).toBe(true);
    expect(stage(old, "training").bytes).toBe(LITE + 5 * GIB);
    const none = plan.buildSetupPlan(
      facts({ gpus: [], vramGb: null, gpuVendor: null }),
      withEnv("1"),
    );
    expect(rowOf(none, "brain").reason).toBe("no GPU available");
  });

  it("under 60 GB free disk skips the Full kit with `not enough disk space: needs X GB, Y GB free`", () => {
    const p = plan.buildSetupPlan(facts({ diskFreeGb: 40 }), withEnv());
    for (const name of ["brain", ...TRAIN_CPU_ROWS]) {
      expect(rowOf(p, name)).toMatchObject({
        state: "skipped-by-plan",
        reason: "not enough disk space: needs 60 GB, 40 GB free",
      });
    }
    expect(rowOf(p, "lite").state).toBe("planned");
    const tiny = plan.buildSetupPlan(facts({ diskFreeGb: 1 }), withEnv());
    expect(rowOf(tiny, "lite")).toMatchObject({
      state: "skipped-by-plan",
      reason: "not enough disk space: needs 2.1 GB, 1 GB free",
    });
    expect(stage(tiny, "training")).toBeUndefined();
  });

  it("forced, each Full env needs its own size plus 20 GB free", () => {
    const p = plan.buildSetupPlan(facts({ diskFreeGb: 25 }), withEnv("1"));
    expect(rowOf(p, "brain").reason).toBe("not enough disk space: needs 29 GB, 25 GB free");
    expect(TRAIN_CPU_ROWS.every((n) => rowOf(p, n).state === "planned")).toBe(true);
  });

  it("an unmeasured disk skips the Full kit by plan and keeps the Lite kit", () => {
    const p = plan.buildSetupPlan(facts({ diskFreeGb: null }), withEnv());
    expect(rowOf(p, "voice").reason).toMatch(/could not be measured/);
    expect(rowOf(p, "lite").state).toBe("planned");
  });

  it("decides like scripts/setup-training.cjs for the same PC (state and reason)", () => {
    const training = require_(path.join(root, "scripts/setup-training.cjs"));
    const manifest = JSON.parse(readFileSync(path.join(root, "config/training-envs.json"), "utf8"));
    // The setup plan sizes the Full and Lite kits; LLaMA-Factory (kit "trainer") follows the brain env and has its own row.
    const envs = training.selectEnvs(manifest, []).envs.filter((e: any) => e.kit !== "trainer");
    const cards: Record<string, any[]> = {
      none: [],
      ok: [GPU_OK],
      small: [{ ...GPU_OK, vramGb: 4 }],
      old: [{ ...GPU_OK, computeCap: 6.1 }],
      driver: [{ ...GPU_OK, driver: "522.30" }],
    };
    for (const [cardName, gpus] of Object.entries(cards)) {
      for (const disk of [500, 70, 40, 1]) {
        for (const value of [undefined, "0", "1"]) {
          const mode = training.trainingMode(
            value === undefined ? {} : { FRIDAY_SETUP_TRAINING: value },
          );
          const p = plan.buildSetupPlan(
            facts({
              gpus,
              diskFreeGb: disk,
              ...(gpus.length ? {} : { vramGb: null, gpuVendor: null }),
            }),
            deps({
              env: value === undefined ? {} : { FRIDAY_SETUP_TRAINING: value },
              trainingEnvs: manifest,
            }),
          );
          for (const env of envs) {
            const guard = training.guardEnv(
              env,
              {
                freeBytes: disk * GIB,
                gpus: gpus.map((g: any) => ({ ...g, vramTotalMb: g.vramGb * 1024 })),
              },
              { mode, policy: manifest.kitPolicy },
            );
            const row = rowOf(p, String(env.name).replace(/^friday-train-/, ""));
            const label = `${cardName} disk ${disk} switch ${value} ${env.name}`;
            expect([label, row.state]).toEqual([label, guard.ok ? "planned" : "skipped-by-plan"]);
            if (!guard.ok) expect([label, row.reason]).toEqual([label, guard.reason]);
          }
        }
      }
    }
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
