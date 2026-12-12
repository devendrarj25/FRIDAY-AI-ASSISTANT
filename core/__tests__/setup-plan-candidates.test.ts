/**
 * The candidate models and the training kit in the setup plan (electron/setup-plan.cjs), capability-driven (R10).
 * Candidates are not part of setup: with no switch there is no group, no row and no line, only a quiet decision; the
 * silent owner override FRIDAY_SETUP_CANDIDATES=1 adds the bytes as an extra stage. The Training kit follows
 * scripts/setup-training.cjs env by env: the Lite kit on every PC with 2.2 GB, voice and memory (CPU torch) with 16 GB of
 * memory and 25 GB of free disk, brain on an NVIDIA card with 6 GB, compute capability 7.5, driver 527.41 and 60 GB,
 * LLaMA-Factory on 12 GB of video memory and 80 GB. An env a PC does not qualify for is a plan decision with its reason,
 * never a row. Pure: injected facts and manifests.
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
        requires: { gpu: "nvidia", minComputeCap: 7.5, minDriver: "527.41" },
      },
      {
        name: "friday-train-voice",
        sizeBytes: 3 * GIB,
        torch: "2.9.1+cpu",
        requires: { minRamGb: 16, minFreeDiskGb: 25 },
      },
      {
        name: "friday-train-memory",
        sizeBytes: 2 * GIB,
        torch: "2.9.1+cpu",
        requires: { minRamGb: 16, minFreeDiskGb: 25 },
      },
    ],
    liteKit: { name: "friday-train-lite", sizeBytes: LITE },
    kitPolicy: { minVramMb: 6000, minFreeDiskGb: 60, switch: "FRIDAY_SETUP_TRAINING" },
  },
  env: {},
  ...extra,
});
const group = (p: any, id: string) => p.optional.find((g: any) => g.id === id);
const stage = (p: any, name: string) => p.download.byStage.find((s: any) => s.stage === name);
const decision = (p: any, id: string) => p.decisions.find((d: any) => d.id === id);

describe("Candidates", () => {
  it("sums every candidate row of the manifest and voice-pins, ignores rows not flagged (the owner override)", () => {
    const p = plan.buildSetupPlan(facts(), deps({ env: { FRIDAY_SETUP_CANDIDATES: "1" } }));
    expect(group(p, "candidates").bytes).toBe(1000 + 200 + 300 + 4000);
  });

  it("without the switch they are not part of the plan: no group, no stage, no line, one quiet decision", () => {
    const off = plan.buildSetupPlan(facts(), deps());
    expect(group(off, "candidates")).toBeUndefined();
    expect(stage(off, "candidates")).toBeUndefined();
    expect(off.skipped.some((s: any) => /candidates/i.test(s.id))).toBe(false);
    expect(decision(off, "candidates")).toMatchObject({ role: "models" });
    const lines = plan.describePlan(off).join("\n");
    expect(lines).not.toMatch(/candidates|SKIPPED|FRIDAY_SETUP_CANDIDATES/i);
  });

  it("FRIDAY_SETUP_CANDIDATES=1 adds the bytes as a stage and to the total, silently", () => {
    const off = plan.buildSetupPlan(facts(), deps());
    const on = plan.buildSetupPlan(facts(), deps({ env: { FRIDAY_SETUP_CANDIDATES: "1" } }));
    expect(stage(on, "candidates").bytes).toBe(5500);
    expect(on.download.totalBytes - off.download.totalBytes).toBe(5500);
    expect(on.downloadBytes).toBe(on.download.totalBytes);
    expect(group(on, "candidates")).toMatchObject({ state: "planned", reason: "owner override" });
    expect(decision(on, "candidates")).toBeUndefined();
  });

  it("offline counts nothing even when the override is set", () => {
    const p = plan.buildSetupPlan(
      facts({ network: { online: false, metered: false } }),
      deps({ env: { FRIDAY_SETUP_CANDIDATES: "1" } }),
    );
    expect(stage(p, "candidates").bytes).toBe(0);
  });
});

const kitRows = (p: any) => (group(p, "training-kit")?.envs ?? []) as any[];
const chosen = (p: any) =>
  p.chosen
    .filter((c: any) => c.role === "training-kit")
    .flatMap((c: any) =>
      String(c.pick)
        .split(", ")
        .map((n: string) => `friday-train-${n}`),
    );
const absent = (p: any, name: string) => decision(p, `friday-train-${name}`);
const withEnv = (value?: string) =>
  deps({ env: value === undefined ? {} : { FRIDAY_SETUP_TRAINING: value } });
const TRAIN_CPU_ROWS = ["voice", "memory"];
/**
 * The hardware floors of the kit alone (scripts/setup-training.cjs rules), before the plan's disk gate: the plan shape
 * the helpers above read, built from planTraining. buildSetupPlan adds the gate that keeps the whole plan inside the disk.
 */
const floorsOf = (f: any, d: any) => {
  const rows = plan.planTraining(f, d, plan.gpuView(f), plan.trainingMode(d.env));
  const planned = rows.filter((r: any) => r.state === "planned");
  return {
    optional: planned.length ? [{ id: "training-kit", envs: planned }] : [],
    chosen: planned.length
      ? [{ role: "training-kit", pick: planned.map((r: any) => r.name).join(", ") }]
      : [],
    decisions: rows
      .filter((r: any) => r.state !== "planned")
      .map((r: any) => ({ id: `friday-train-${r.name}`, role: "training-kit", reason: r.reason })),
    download: { byStage: [] },
  };
};
const NONE = { gpus: [], vramGb: null, gpuVendor: null };

describe("Training kit", () => {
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
    expect(chosen(p)).toEqual([
      "friday-train-lite",
      "friday-train-brain",
      "friday-train-voice",
      "friday-train-memory",
    ]);
    // One row of the table: the kit, on the GPU (the brain env trains there), with its whole size.
    expect(p.chosen.filter((c: any) => c.role === "training-kit")).toEqual([
      {
        role: "training-kit",
        pick: "lite, brain, voice, memory",
        where: "GPU",
        sizeBytes: LITE + 14 * GIB,
        fetchBytes: LITE + 14 * GIB,
        note: "Lite kit and the environments this PC can train in",
      },
    ]);
    expect(p.decisions.filter((d: any) => d.role === "training-kit")).toEqual([]);
    expect(stage(p, "training").bytes).toBe(LITE + 14 * GIB);
    expect(plan.describePlan(p).join("\n")).toMatch(
      /Training kit: 15\.2 GB in the download total \(lite, brain, voice, memory\)/,
    );
  });

  it("falls back to the planner estimate (Lite 150 MiB, brain 8, voice 3, memory 2 GB) when no manifest exists", () => {
    const p = plan.buildSetupPlan(facts(), deps({ trainingEnvs: null }));
    expect(group(p, "training-kit").bytes).toBe(13 * GIB + 150 * 1024 ** 2);
    expect(kitRows(p).map((e) => e.name)).toEqual(["lite", "brain", "voice", "memory"]);
  });

  it("FRIDAY_SETUP_TRAINING=0 turns the Full kit off and keeps the Lite kit; the envs are decisions, not rows", () => {
    const p = plan.buildSetupPlan(facts(), withEnv("0"));
    expect(kitRows(p).map((e) => e.name)).toEqual(["lite"]);
    for (const name of ["brain", ...TRAIN_CPU_ROWS])
      expect(absent(p, name)).toMatchObject({
        role: "training-kit",
        reason: "turned off (FRIDAY_SETUP_TRAINING=0)",
      });
    expect(stage(p, "training").bytes).toBe(LITE);
  });

  it("a PC with no GPU keeps the CPU envs (32 GB, 500 GB free) and the Lite kit; only brain is absent, with `no GPU available`", () => {
    const p = plan.buildSetupPlan(facts(NONE), withEnv());
    expect(kitRows(p).map((e) => e.name)).toEqual(["lite", "voice", "memory"]);
    expect(absent(p, "brain")).toMatchObject({ reason: "no GPU available" });
    expect(stage(p, "training").bytes).toBe(LITE + 5 * GIB);
    // Nothing is printed for the env this PC does not carry.
    expect(plan.describePlan(p).join("\n")).not.toMatch(/brain|skipped|no GPU available/i);
  });

  it("the CPU envs need 16 GB of memory and 25 GB of free disk, and no card", () => {
    const small = plan.buildSetupPlan(facts({ ...NONE, ramGb: 8 }), withEnv());
    expect(kitRows(small).map((e) => e.name)).toEqual(["lite"]);
    for (const name of TRAIN_CPU_ROWS)
      expect(absent(small, name).reason).toBe("needs 16 GB memory (this PC has 8 GB)");
    const tight = floorsOf(facts({ ...NONE, diskFreeGb: 24 }), withEnv());
    for (const name of TRAIN_CPU_ROWS)
      expect(absent(tight, name).reason).toBe("not enough disk space: needs 25 GB, 24 GB free");
    const exact = floorsOf(facts({ ...NONE, diskFreeGb: 25, ramGb: 16 }), withEnv());
    expect(kitRows(exact).map((e) => e.name)).toEqual(["lite", "voice", "memory"]);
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
      "driver below 527.41",
      { gpus: [{ ...GPU_OK, driver: "522.30" }] },
      /driver 527\.41 or newer.*driver 522\.30/,
    ],
  ])(
    "by default a card with %s leaves only the brain env out; the CPU envs stay",
    (_why, over, reason) => {
      const p = plan.buildSetupPlan(facts(over), withEnv());
      expect(absent(p, "brain").reason).toMatch(reason);
      expect(kitRows(p).map((e) => e.name)).toEqual(["lite", "voice", "memory"]);
      expect(stage(p, "training").bytes).toBe(LITE + 5 * GIB);
    },
  );

  it("forced (=1) waives the video memory and memory floors and only the brain env needs the card", () => {
    const small = plan.buildSetupPlan(
      facts({ gpus: [{ ...GPU_OK, vramGb: 4 }], ramGb: 16 }),
      withEnv("1"),
    );
    expect(group(small, "training-kit")).toMatchObject({ mode: "force", optedIn: true });
    expect(kitRows(small).map((e) => e.name)).toEqual(["lite", "brain", "voice", "memory"]);
    const old = plan.buildSetupPlan(
      facts({ gpus: [{ ...GPU_OK, computeCap: 6.1 }] }),
      withEnv("1"),
    );
    expect(absent(old, "brain").reason).toMatch(
      /compute capability 7\.5 or newer.*capability 6\.1/,
    );
    expect(kitRows(old).map((e) => e.name)).toEqual(["lite", "voice", "memory"]);
    expect(stage(old, "training").bytes).toBe(LITE + 5 * GIB);
    expect(absent(plan.buildSetupPlan(facts(NONE), withEnv("1")), "brain").reason).toBe(
      "no GPU available",
    );
  });

  it("under 60 GB free disk the brain env is out, under 25 GB the CPU envs too: `not enough disk space: needs X GB, Y GB free`", () => {
    const p = floorsOf(facts({ diskFreeGb: 40 }), withEnv());
    expect(absent(p, "brain").reason).toBe("not enough disk space: needs 60 GB, 40 GB free");
    expect(kitRows(p).map((e) => e.name)).toEqual(["lite", "voice", "memory"]);
    const low = floorsOf(facts({ diskFreeGb: 20 }), withEnv());
    expect(kitRows(low).map((e) => e.name)).toEqual(["lite"]);
    const tiny = floorsOf(facts({ diskFreeGb: 1 }), withEnv());
    expect(absent(tiny, "lite")).toMatchObject({
      reason: "not enough disk space: needs 2.2 GB, 1 GB free",
    });
    expect(stage(tiny, "training")).toBeUndefined();
    expect(group(tiny, "training-kit")).toBeUndefined();
  });

  it("forced, each Full env needs its own size plus 20 GB free", () => {
    const p = floorsOf(facts({ diskFreeGb: 25 }), withEnv("1"));
    expect(absent(p, "brain").reason).toBe("not enough disk space: needs 29.7 GB, 25 GB free");
    expect(kitRows(p).map((e) => e.name)).toEqual(["lite", "voice", "memory"]);
  });

  it("the disk gates the kit after the essentials: the plan total plus 30 percent headroom stays inside free minus reserve", () => {
    for (const disk of [30, 45, 70, 500]) {
      const p = plan.buildSetupPlan(facts({ diskFreeGb: disk }), withEnv());
      // Free disk is decimal GB (1e9 bytes). The chat model sizes are nominal GB counted in GiB (a known 7 percent gap), so the
      // whole plan keeps the old bound and every stage that is not a model keeps the exact decimal one.
      expect(p.downloadBytes * 1.3, `disk ${disk}`).toBeLessThanOrEqual(disk * GIB);
      const models = p.download.byStage
        .filter((x: any) => x.stage === "chat" || x.stage === "voice")
        .reduce((n: number, x: any) => n + x.bytes, 0);
      expect((p.downloadBytes - models) * 1.3, `disk ${disk} without models`).toBeLessThanOrEqual(
        disk * 1e9,
      );
      // what the disk dropped is a decision with the disk reason (never a printed row), and what stays is counted
      for (const row of kitRows(p)) expect(row.state).toBe("planned");
      for (const d of p.decisions.filter((x: any) => x.role === "training-kit"))
        expect(d.reason).toMatch(/not enough disk space|no GPU|turned off|needs/);
      expect(plan.describePlan(p).join("\n")).not.toMatch(/skipp?ed|not enough disk/i);
    }
    const tight = plan.buildSetupPlan(facts({ diskFreeGb: 30 }), withEnv());
    expect(
      tight.decisions.some(
        (d: any) => d.role === "training-kit" && /not enough disk space/.test(d.reason),
      ),
    ).toBe(true);
    const roomy = plan.buildSetupPlan(facts({ diskFreeGb: 500 }), withEnv());
    expect(stage(roomy, "training").bytes).toBe(LITE + 14 * GIB);
  });

  it("an unmeasured disk leaves the Full kit out by plan and keeps the Lite kit", () => {
    const p = plan.buildSetupPlan(facts({ diskFreeGb: null }), withEnv());
    expect(absent(p, "voice").reason).toMatch(/could not be measured/);
    expect(kitRows(p).map((e) => e.name)).toEqual(["lite"]);
  });

  it("plans LLaMA-Factory only with 12 GB of video memory, 80 GB of free disk and the brain env", () => {
    const manifest = JSON.parse(readFileSync(path.join(root, "config/training-envs.json"), "utf8"));
    const run = (over: Record<string, unknown>) =>
      plan.buildSetupPlan(facts(over), deps({ trainingEnvs: manifest }));
    expect(chosen(run({}))).toContain("friday-train-llamafactory");
    expect(absent(run({ gpus: [{ ...GPU_OK, vramGb: 8 }] }), "llamafactory").reason).toMatch(
      /11\.7 GB video memory/,
    );
    expect(absent(run({ diskFreeGb: 70 }), "llamafactory").reason).toBe(
      "not enough disk space: needs 80 GB, 70 GB free",
    );
    expect(absent(run({ diskFreeGb: 50 }), "llamafactory").reason).toBe(
      "only with friday-train-brain",
    );
    expect(absent(run(NONE), "llamafactory").reason).toBe("no GPU available");
  });

  it("decides like scripts/setup-training.cjs for the same PC (planned or absent, and the reason)", () => {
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
      for (const disk of [500, 70, 40, 24, 1]) {
        for (const ram of [32, 8]) {
          for (const value of [undefined, "0", "1"]) {
            const mode = training.trainingMode(
              value === undefined ? {} : { FRIDAY_SETUP_TRAINING: value },
            );
            const p = floorsOf(
              facts({
                gpus,
                diskFreeGb: disk,
                ramGb: ram,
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
                  freeBytes: disk * 1e9,
                  ramGb: ram,
                  gpus: gpus.map((g: any) => ({ ...g, vramTotalMb: g.vramGb * 1024 })),
                },
                { mode, policy: manifest.kitPolicy },
              );
              const short = String(env.name).replace(/^friday-train-/, "");
              const label = `${cardName} disk ${disk} ram ${ram} switch ${value} ${env.name}`;
              expect([label, chosen(p).includes(env.name)]).toEqual([label, guard.ok]);
              if (!guard.ok)
                expect([label, absent(p, short)?.reason]).toEqual([label, guard.reason]);
            }
          }
        }
      }
    }
  });

  it("keeps the planned training group in the Doctor's required set, and the candidates group only when overridden", () => {
    const p = plan.buildSetupPlan(facts(), deps());
    expect(plan.toJSON(p).optional.map((g: any) => g.id)).toEqual(["training-kit"]);
    const on = plan.buildSetupPlan(facts(), deps({ env: { FRIDAY_SETUP_CANDIDATES: "1" } }));
    expect(plan.toJSON(on).optional.map((g: any) => g.id)).toEqual(["candidates", "training-kit"]);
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
