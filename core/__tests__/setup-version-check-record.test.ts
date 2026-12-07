import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ledger = require_("../../scripts/setup-ledger.cjs");
const coreEnv = require_("../../scripts/core-env.cjs");
const gov = require_("../../electron/resource-governor.cjs");

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-vcheck-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const opts = () => ({ root, pc: "" });

describe("the run's one version check is recorded in the ledger", () => {
  it("decides reuse, update or install from the installed and the newest version", () => {
    expect(ledger.actionFor({ installed: true, version: "2.5.0", newest: "2.5.0" })).toBe("reuse");
    expect(ledger.actionFor({ installed: true, version: "2.6.1", newest: "2.5.0" })).toBe("reuse");
    expect(ledger.actionFor({ installed: true, version: "2.4.9", newest: "2.5.0" })).toBe("update");
    expect(ledger.actionFor({ installed: false, newest: "2.5.0" })).toBe("install");
    expect(ledger.actionFor({ installed: true, version: "1.0", newest: "" })).toBe("reuse");
  });

  it("keeps action, newest, checkedAt and runId, and a later step of the same run reads them without asking again", () => {
    ledger.setItem(
      "tool:Git",
      {
        state: "verified",
        stage: "toolkit",
        kind: "tool",
        version: "2.5.0",
        action: "reuse",
        newest: "2.5.0",
        checkedAt: "2026-12-06T10:00:00.000Z",
        runId: "run-1",
      },
      opts(),
    );
    expect(ledger.checkedThisRun("tool:Git", "run-1", opts())).toEqual({
      action: "reuse",
      newest: "2.5.0",
      checkedAt: "2026-12-06T10:00:00.000Z",
    });
    expect(ledger.checkedThisRun("tool:Git", "run-2", opts())).toBeNull();
    // a later write of the same item without a new check keeps the recorded decision
    ledger.setItem("tool:Git", { state: "verified" }, opts());
    expect(ledger.readLedger(opts()).items["tool:Git"]).toMatchObject({
      action: "reuse",
      newest: "2.5.0",
      runId: "run-1",
    });
    // an unknown action value is never stored
    ledger.setItem("tool:X", { state: "verified", action: "bogus" }, opts());
    expect(ledger.readLedger(opts()).items["tool:X"].action).toBe("");
  });
});

describe("the inventory records where an item lives and flags the wrong place", () => {
  it("answers wrong-place for a FRIDAY item outside the root and a machine item under runtime", () => {
    const inside = path.join(root, "models", "m.gguf");
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, "x");
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-outside-"));
    const outside = path.join(outsideDir, "tool.exe");
    fs.writeFileSync(outside, "x");
    try {
      ledger.recordInventory(
        "model:m",
        { kind: "model", path: inside, home: "friday-models" },
        opts(),
      );
      ledger.recordInventory(
        "model:o",
        { kind: "model", path: outside, home: "friday-models" },
        opts(),
      );
      ledger.recordInventory("tool:Git", { kind: "tool", path: outside, home: "machine" }, opts());
      ledger.recordInventory("tool:Bad", { kind: "tool", path: inside, home: "machine" }, opts());
      const runtimeFile = path.join(root, "runtime", "x.exe");
      fs.mkdirSync(path.dirname(runtimeFile), { recursive: true });
      fs.writeFileSync(runtimeFile, "x");
      ledger.recordInventory(
        "tool:Run",
        { kind: "tool", path: runtimeFile, home: "machine" },
        opts(),
      );
      expect(ledger.inventoryStatus("model:m", opts())).toBe("ok");
      expect(ledger.inventoryStatus("model:o", opts())).toBe("wrong-place");
      expect(ledger.inventoryStatus("tool:Git", opts())).toBe("ok");
      expect(ledger.inventoryStatus("tool:Run", opts())).toBe("wrong-place");
      expect(ledger.readInventory(opts()).entries["model:m"].home).toBe("friday-models");
      expect(ledger.staleInventory(opts()).sort()).toEqual(["model:o", "tool:Run"]);
      // an entry with no recorded home is judged as before (exists and unchanged)
      ledger.recordInventory("old", { kind: "tool", path: outside }, opts());
      expect(ledger.inventoryStatus("old", opts())).toBe("ok");
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("every home the inventory records exists in the install inventory HOMES", () => {
    const { HOMES } = require_("../../electron/install-inventory.cjs");
    for (const home of Object.keys(HOMES)) expect(ledger.expectedPlace(home, root)).not.toBe("");
  });
});

describe("child processes read the core budget", () => {
  it("build and pack work reads FRIDAY_BUILD_JOBS and keeps an own value", () => {
    expect(coreEnv.buildJobsEnv({})).toEqual({});
    expect(coreEnv.buildJobsEnv({ FRIDAY_BUILD_JOBS: "6" })).toEqual({
      MAX_JOBS: "6",
      CMAKE_BUILD_PARALLEL_LEVEL: "6",
      UV_CONCURRENT_BUILDS: "6",
    });
    expect(coreEnv.buildJobsEnv({ FRIDAY_BUILD_JOBS: "6", MAX_JOBS: "2" })).not.toHaveProperty(
      "MAX_JOBS",
    );
    expect(coreEnv.buildJobsEnv({ FRIDAY_BUILD_JOBS: "0" })).toEqual({});
  });

  it("training setup reads FRIDAY_TRAIN_CORES", () => {
    expect(coreEnv.trainCoresEnv({ FRIDAY_TRAIN_CORES: "7" })).toMatchObject({
      OMP_NUM_THREADS: "7",
      MKL_NUM_THREADS: "7",
      UV_CONCURRENT_BUILDS: "7",
    });
    const training = require_("../../scripts/setup-training.cjs");
    const env = training.uvRunEnv(root, { FRIDAY_TRAIN_CORES: "5", OMP_NUM_THREADS: "2" });
    expect(env.OMP_NUM_THREADS).toBe("2");
    expect(env.MKL_NUM_THREADS).toBe("5");
  });
});

describe("the governor sizes its queue caps from cores", () => {
  it("scales the defaults with the free cores, up to four times, and keeps them when cores are unknown", () => {
    const base = gov.DEFAULT_MAX_QUEUE;
    expect(gov.queueCapsFor(null)).toEqual(base);
    expect(gov.queueCapsFor({ free: 1 })).toEqual(base);
    expect(gov.queueCapsFor({ free: 4 })).toEqual(base);
    expect(gov.queueCapsFor({ free: 7 }).download).toBe(base.download * 2);
    expect(gov.queueCapsFor({ free: 15 }).modelLoad).toBe(base.modelLoad * 4);
    expect(gov.queueCapsFor({ free: 200 }).install).toBe(base.install * 4);
  });

  it("refuses a job past the scaled cap, and an owner maxQueue still wins", async () => {
    const make = (cores: number, maxQueue?: Record<string, number>) =>
      gov.createResourceGovernor({
        getFacts: () => ({ ramGb: 32, cpu: { physicalCores: cores / 2, logicalCores: cores } }),
        caps: { modelLoad: 1 },
        ...(maxQueue ? { maxQueue } : {}),
        log: () => {},
      });
    const fill = async (g: ReturnType<typeof make>, n: number) => {
      const results: string[] = [];
      const hold = new Promise<void>(() => {});
      for (let i = 0; i < n; i += 1)
        g.run("modelLoad", () => hold).catch((e: { code?: string }) => results.push(e.code || "?"));
      await Promise.resolve();
      await Promise.resolve();
      return results;
    };
    const small = make(4);
    const big = make(32);
    // 1 running + queue of 4 (small) vs 16 (big) before QUEUE_FULL
    expect(await fill(small, 7)).toEqual(["QUEUE_FULL", "QUEUE_FULL"]);
    expect(await fill(big, 7)).toEqual([]);
    expect(await fill(make(32, { modelLoad: 2 }), 7)).toHaveLength(4);
  });
});

describe("the Doctor's Visual C++ check reads the registry against the floor", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../scripts/doctor-probes.cjs"), "utf8");
  const check = fs.readFileSync(
    path.join(__dirname, "../../scripts/check-environment.cjs"),
    "utf8",
  );
  it("reads the registry Version of the x64 key (arm64 first on ARM Windows) with hardware.cjs parseVcVersion", () => {
    expect(source).toContain("VisualStudio\\\\14.0\\\\VC\\\\Runtimes");
    expect(source).toMatch(/arch === "arm64" \? \["arm64", "x64"\]/);
    expect(source).toContain("parseVcVersion");
    expect(check).toContain("versions.vcRedistMinimum");
    expect(check).toContain("probes.vcRuntimeVersion(");
  });
  it("the build sets FRIDAY_BUILD_JOBS and FRIDAY_TRAIN_CORES for every child from the cores", () => {
    const build = fs.readFileSync(path.join(__dirname, "../../scripts/build-pipeline.cjs"), "utf8");
    expect(build).toContain('["FRIDAY_BUILD_JOBS", "FRIDAY_TRAIN_CORES"]');
    expect(build).toContain("buildJobsEnv");
  });
});
