/**
 * The PC matrix of Doctor: for every PC type of the setup matrix (CPU only, NVIDIA on the three driver tiers, AMD, Intel Arc,
 * Intel integrated graphics, a hybrid laptop) every Doctor row that PC can produce maps to a repair entry with a ladder, a
 * re-check and a verdict (FIXED when the re-check passes, otherwise STILL BROKEN or NEEDS YOU with a next action that is
 * never the circular "run Doctor again"). The rows come from the plan's own row ids and the Doctor row builders; nothing
 * starts a process.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";
import { base, igpu, noGpu, nvidia, other, type Facts } from "./helpers/synthetic-pcs";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const setupPlan = require_(path.join(root, "electron/setup-plan.cjs"));
const engine = require_(path.join(root, "scripts/doctor-fix.cjs"));
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));

const GIB = 1024 ** 3;
const PIN = {
  kind: "pinned",
  version: "1",
  tag: "b1",
  assets: [
    {
      name: "llama-b1-bin-win-cpu-x64.zip",
      url: "https://example.invalid/x.zip",
      bytes: 1,
      sha256: "a".repeat(64),
    },
  ],
};
const planOf = (facts: Facts) =>
  setupPlan.toJSON(
    setupPlan.buildSetupPlan(facts, {
      llamaPin: PIN,
      root: "/tmp/friday-doctor-matrix",
      exists: () => false,
      statfs: () => ({ bsize: 4096, bavail: Math.floor((300 * GIB) / 4096) }),
      installedModels: [],
    }),
  );

const driver = (version: string) =>
  nvidia(
    8,
    7.5,
    {
      driverVersion: version,
      cuda: { driverCuda: "12.9", cublas12: false, cudnn9: false, runtimeFilesFound: false },
    },
    { driver: version },
  );

const MATRIX: [string, Facts, "nvidia" | ""][] = [
  ["cpu 16 GB", noGpu(16), ""],
  ["cpu 64 GB", noGpu(64), ""],
  ["nvidia driver 581 (CUDA 13)", driver("581.80"), "nvidia"],
  ["nvidia driver 577 (CUDA 12.9)", driver("577.00"), "nvidia"],
  ["nvidia driver 530 (old, DirectML)", driver("530.41"), "nvidia"],
  ["amd 8 GB (vulkan)", other("amd", 8), ""],
  ["intel arc 16 GB", other("intel", 16), ""],
  ["intel igpu 16 GB", igpu(16), ""],
  [
    "hybrid intel + nvidia laptop",
    base({
      ramGb: 16,
      ramFreeGb: 12,
      vramGb: 6,
      vramFreeGb: 5.5,
      gpuVendor: "nvidia",
      gpuName: "Test NVIDIA card",
      cudaReady: true,
      driverVersion: "576.80",
      cuda: { driverCuda: "12.9", cublas12: false, cudnn9: false, runtimeFilesFound: false },
      gpus: [
        {
          vendor: "intel",
          name: "Intel UHD",
          vramGb: 1,
          integrated: true,
          unifiedMemory: true,
          driver: "31.0",
          computeCap: null,
        },
        {
          vendor: "nvidia",
          name: "Test NVIDIA card",
          vramGb: 6,
          integrated: false,
          unifiedMemory: false,
          driver: "576.80",
          computeCap: 7.5,
        },
      ],
    }),
    "nvidia",
  ],
];

/** The Doctor rows a PC of this kind can have, built the way check-environment builds them (names and phases are the real ones). */
function rowsFor(plan: any, gpu: "nvidia" | "") {
  const required: any[] = plan.required || [];
  const rows: any[] = [];
  const env = (check: Record<string, unknown>) =>
    probes.envRow({ ok: false, required: true, ...check }, { win: true });
  rows.push(env({ name: "Node.js", group: "toolchain" }));
  rows.push(env({ name: "Electron binary", group: "electron-binary", blocker: true }));
  rows.push(env({ name: "Python .venv (FRIDAY runtime)", group: "python-runtime", blocker: true }));
  rows.push(env({ name: "Python package: fastapi", group: "python-packages" }));
  rows.push(
    env({
      name: "ONNX Runtime build (cpu, gpu, directml)",
      group: "local-models",
      warn: true,
      required: false,
      phase: probes.planRowPhase("onnxruntime", { pcGpu: gpu }),
    }),
  );
  rows.push(
    env({
      name: "llama.cpp backend (cuda, vulkan, cpu)",
      group: "local-models",
      warn: true,
      required: false,
    }),
  );
  rows.push(env({ name: "Install destinations", group: "toolchain", warn: true, required: false }));
  rows.push(
    env({ name: "Install places (inventory)", group: "toolchain", warn: true, required: false }),
  );
  rows.push(
    env({ name: "Python runtime repair (Setup)", group: "toolchain", warn: true, required: false }),
  );
  rows.push(
    env({
      name: "Free disk space: the FRIDAY drive",
      id: "disk:friday",
      phase: "owner",
      group: "toolchain",
      warn: true,
      required: false,
    }),
  );
  rows.push(
    env({
      name: "Graphics driver (display)",
      id: "gpu-driver",
      group: "toolchain",
      warn: true,
      required: false,
      phase: probes.planRowPhase("gpu-driver", { pcGpu: gpu }),
    }),
  );
  for (const id of ["cuda-libs", "cuda13-libs", "cuda12-ort-libs"]) {
    const planned = required.find((row) => row.id === id);
    if (!planned || planned.action === "skip") continue;
    rows.push(
      id === "cuda-libs"
        ? env({
            name: "CUDA 12 libraries (cuBLAS, cuDNN)",
            phase: "gpu-libs",
            group: "local-models",
          })
        : probes.gpuBundleRow(id, planned, false),
    );
  }
  rows.push(env({ name: "Chat model in Ollama: tier", group: "local-models" }));
  rows.push(
    env({
      name: "Ollama (local models)",
      id: "ollama-running",
      phase: "service",
      group: "local-models",
    }),
  );
  return rows;
}

describe("every Doctor row of every PC type has a repair entry, a ladder, a re-check and a verdict", () => {
  for (const [name, facts, gpu] of MATRIX) {
    it(
      name,
      async () => {
        const plan = planOf(facts);
        const rows = rowsFor(plan, gpu).filter(Boolean);
        expect(rows.length).toBeGreaterThan(10);
        const ctx = {
          runId: "matrix",
          platform: "win32",
          env: {},
          root: "",
          repo: root,
          offline: false,
          admin: true,
          pipStopOpen: false,
          lockRetryMs: 0,
        };
        for (const row of rows) {
          expect(row.phase, `${row.id} has a phase`).toBeTruthy();
          const plans = engine.planFixes([row]);
          expect(plans, row.id).toHaveLength(1);
          const entry = plans[0].entry;
          expect(entry, `${row.id} maps to an entry`).toBeTruthy();
          // never the toolchain installer for a row that is no tool
          if (
            /^(install-|python-repair|llama|onnx|disk|gpu-driver|cuda)/.test(row.id) ||
            /^disk:/.test(row.id)
          )
            expect(entry.id, row.id).not.toBe("toolchain");
          // a ladder: at least one way, and when a repair can run, the ways differ
          const rungs = entry.rungs({ ...ctx, root: os.tmpdir() }, [row]);
          const owner = entry.id === "precheck";
          expect(rungs.length, `${row.id} ladder`).toBeGreaterThanOrEqual(1);
          const signatures = rungs.map((r: any) => engine.rungSignature(r));
          expect(new Set(signatures).size, `${row.id} distinct ways`).toBe(signatures.length);
          // the re-check and the verdict: a passing re-check is FIXED, a failing one never loses the row
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-matrix-"));
          try {
            const run = (okAfter: boolean, spawnStatus: number) =>
              engine.runFixes(
                [row],
                { ...ctx, root: dir, runId: `m-${row.id}-${okAfter}` },
                {
                  probe: async (ids: string[]) =>
                    (ids || []).map((id) => ({ ...row, id, ok: okAfter })),
                  spawn: vi.fn(async () => ({ status: spawnStatus, stderrTail: "boom" })),
                  poll: async () => okAfter,
                  sleep: async () => {},
                  log: () => {},
                  recordNotice: () => {},
                  clearStamp: () => {},
                  readNotices: () => [],
                  runStartedAt: () => 0,
                  refreshPath: () => false,
                  scanLeftovers: () => ({ venvs: [], parts: [], bytes: 0 }),
                  cleanLeftovers: () => ({ removed: 0, bytes: 0 }),
                  portHolder: () => "",
                },
              );
            if (!owner) {
              const fixed = await run(true, 0);
              expect(fixed.rows[0]?.state, `${row.id} FIXED after a passing re-check`).toBe(
                "FIXED",
              );
            }
            const stuck = await run(false, 1);
            const verdict = stuck.rows[0];
            expect(["STILL BROKEN", "NEEDS YOU", "SKIPPED"], row.id).toContain(verdict?.state);
            if (verdict?.state !== "SKIPPED") {
              expect(String(verdict?.next || "").length, `${row.id} next`).toBeGreaterThan(0);
              expect(
                engine.isCircular(verdict?.next),
                `${row.id} next is not circular: ${verdict?.next}`,
              ).toBe(false);
            }
          } finally {
            fs.rmSync(dir, { recursive: true, force: true });
          }
        }
      },
      60000,
    );
  }

  it("each driver tier plans the bundle the Doctor row checks", () => {
    const ids = (facts: Facts) =>
      (planOf(facts).required as any[]).filter((r) => r.action !== "skip").map((r) => r.id);
    // One CUDA family per environment, the ear's: a CUDA 13 driver gets the CUDA 12 set too.
    expect(ids(driver("581.80"))).toContain("cuda12-ort-libs");
    expect(ids(driver("581.80"))).not.toContain("cuda13-libs");
    expect(ids(driver("577.00"))).toContain("cuda12-ort-libs");
    expect(ids(driver("530.41"))).not.toContain("cuda13-libs");
    expect(ids(noGpu(16))).not.toContain("cuda13-libs");
    expect(Object.keys(probes.GPU_BUNDLE_FILES).sort()).toEqual(["cuda12-ort-libs", "cuda13-libs"]);
  });

  it("every phase that Doctor can place a row in has an entry (nothing is left without a repair)", () => {
    for (const phase of probes.PHASES) {
      if (phase === "stamps") continue;
      const hit = engine.CATALOGUE.find((e: any) =>
        e.matches({ id: `x-${phase}`, phase, ok: false, owner: phase === "owner" }),
      );
      expect(hit, phase).toBeTruthy();
    }
  });
});
