import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const identity = require("../../electron/pc-identity.cjs");
const setupPlan = require("../../electron/setup-plan.cjs");
const stamp = require("../../scripts/verified-stamp.cjs");
const models = require("../../scripts/prefetch-models.cjs");
const probes = require("../../scripts/doctor-probes.cjs");

type Facts = Record<string, unknown>;
const card = (over: Facts = {}) => ({
  vendor: "nvidia",
  name: "NVIDIA GeForce RTX 4060",
  vramGb: 8,
  driver: "581.15",
  computeCap: "8.9",
  integrated: false,
  unifiedMemory: false,
  ...over,
});
const facts = (over: Facts = {}): Facts => ({
  ramGb: 16,
  ramFreeGb: 9,
  diskFreeGb: 120,
  arch: "x64",
  cpuClass: "mid",
  gpus: [card()],
  driverVersion: "581.15",
  cudaDriverVersion: "13.2",
  amx: false,
  dataRootDrive: "C:",
  vm: { isVirtual: false },
  os: { build: "26100", buildFull: "26100.4061", edition: "Professional" },
  cpu: {
    model: "AMD Ryzen 7 7840HS",
    physicalCores: 8,
    logicalCores: 16,
    avx2: true,
    avx512: false,
  },
  ...over,
});
const planOf = (f: Facts) =>
  setupPlan.buildSetupPlan(f, { root: "/r", env: {}, exists: () => false });
const idOfFacts = (f: Facts) => identity.identityOf(identity.fromFacts(f));

describe("one stable identity of the PC", () => {
  it("is a hash plus named parts", () => {
    const id = idOfFacts(facts());
    expect(id.hash).toMatch(/^[a-f0-9]{32}$/);
    expect(id.parts).toMatchObject({
      cpuModel: "amd ryzen 7 7840hs",
      arch: "x64",
      physicalCores: 8,
      threads: 16,
      ramGb: 16,
      cudaDriver: "13.2",
      osBuild: "26100.4061",
      osEdition: "professional",
      vm: false,
      rootDrive: "C",
    });
    expect(id.parts.gpus).toEqual(["nvidia geforce rtx 4060|8|581.15|8.9"]);
  });

  it("flips on a driver, OS build, CPU, core count, GPU or CUDA driver change", () => {
    const base = idOfFacts(facts()).hash;
    const flips = [
      facts({ gpus: [card({ driver: "590.01" })] }),
      facts({ os: { build: "26200", buildFull: "26200.1", edition: "Professional" } }),
      facts({ os: { build: "26100", buildFull: "26100.4061", edition: "Home" } }),
      facts({ cpu: { model: "Intel Core i7-13700H", physicalCores: 8, logicalCores: 16 } }),
      facts({ cpu: { model: "AMD Ryzen 7 7840HS", physicalCores: 6, logicalCores: 12 } }),
      facts({ gpus: [card({ name: "NVIDIA GeForce RTX 4070", vramGb: 12 })] }),
      facts({ cudaDriverVersion: "12.4" }),
      facts({ ramGb: 32 }),
      facts({ vm: { isVirtual: true } }),
      facts({ dataRootDrive: "D:" }),
    ];
    for (const f of flips) expect(idOfFacts(f).hash).not.toBe(base);
  });

  it("does not move with free disk, free memory, the line or memory rounding", () => {
    const base = idOfFacts(facts()).hash;
    expect(idOfFacts(facts({ diskFreeGb: 3, ramFreeGb: 1, ramGb: 15.8 })).hash).toBe(base);
    expect(idOfFacts(facts({ gpus: [card({ vramGb: 8.2 })] })).hash).toBe(base);
  });

  it("names the part that changed, and reports a part one side lacks as not measured", () => {
    const a = idOfFacts(facts());
    const b = idOfFacts(facts({ gpus: [card({ driver: "590.01" })], ramGb: 32 }));
    expect(identity.diffIdentity(a, b)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ part: "gpus", state: "changed" }),
        expect.objectContaining({ part: "ramGb", state: "changed", before: 16, now: 32 }),
      ]),
    );
    expect(identity.changedParts(a, b)).toEqual(
      expect.arrayContaining(["graphics card", "memory"]),
    );
    const blind = idOfFacts(facts({ os: undefined, cudaDriverVersion: undefined }));
    const gap = identity
      .diffIdentity(a, blind)
      .filter((d: { state: string }) => d.state === "not measured");
    expect(gap.map((d: { part: string }) => d.part)).toEqual(
      expect.arrayContaining(["osBuild", "osEdition", "cudaDriver"]),
    );
    // not measured is never "changed" and never silently "unchanged": it is its own state
    expect(identity.changedParts(a, blind)).toEqual([]);
    expect(identity.unmeasuredParts(a, blind)).toEqual(expect.arrayContaining(["Windows build"]));
    expect(
      identity.diffIdentity(a, a).filter((d: { state: string }) => d.state === "changed"),
    ).toEqual([]);
  });

  it("never throws on garbage and a failed probe has no parts", () => {
    for (const bad of [null, undefined, 7, "x", [], { gpus: 3 }])
      expect(() => identity.identityOf(identity.fromFacts(bad))).not.toThrow();
    expect(idOfFacts({ probeFailed: true }).parts.ramGb).toBeNull();
  });

  it("the record, the plan and the stage stamps agree on the same PC", () => {
    const f = facts();
    const fromRecord = idOfFacts(f);
    const fromPlan = identity.identityOf(identity.fromPlanPc(planOf(f).pc));
    expect(identity.diffIdentity(fromPlan, fromRecord)).toEqual([]);
    expect(fromPlan.hash).toBe(fromRecord.hash);
    expect(setupPlan.planFingerprint(planOf(f))).toMatch(/^[a-f0-9]{32}$/);
    // a driver change flips the plan fingerprint too, free disk does not
    expect(
      setupPlan.planFingerprint(planOf(facts({ gpus: [card({ driver: "590.01" })] }))),
    ).not.toBe(setupPlan.planFingerprint(planOf(f)));
    expect(setupPlan.planFingerprint(planOf(facts({ diskFreeGb: 4, ramFreeGb: 1 })))).toBe(
      setupPlan.planFingerprint(planOf(f)),
    );
    // the Doctor row names the changed part from the plan's pc blocks
    const row = probes.setupChangedRow(
      { fingerprint: "a", at: "2026-12-05T00:00:00Z", pc: planOf(f).pc },
      "b",
      planOf(facts({ os: { build: "26200", buildFull: "26200.1", edition: "Professional" } })).pc,
    );
    expect(row.ok).toBe(false);
    expect(row.found).toContain("Windows build");
    const driver = probes.setupChangedRow(
      { fingerprint: "a", at: "2026-12-05T00:00:00Z", pc: planOf(f).pc },
      "b",
      planOf(facts({ gpus: [card({ driver: "590.01" })] })).pc,
    );
    expect(driver.found).toContain("graphics driver");
  });
});

describe("the stage stamp reads the recorded identity", () => {
  let root = "";
  const saved = process.env["FRIDAY_GPU_FINGERPRINT"];
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-identity-"));
    delete process.env["FRIDAY_GPU_FINGERPRINT"];
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    if (saved === undefined) delete process.env["FRIDAY_GPU_FINGERPRINT"];
    else process.env["FRIDAY_GPU_FINGERPRINT"] = saved;
  });

  const write = (f: Facts) => {
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    const id = idOfFacts(f);
    fs.writeFileSync(
      path.join(root, "runtime", "pc-measure.json"),
      JSON.stringify({ schema: 1, facts: f, identity: id, fingerprint: id.hash }),
    );
    return id;
  };

  it("uses the record's identity and never starts a probe", () => {
    const id = write(facts());
    expect(stamp.hardwareFingerprint({ root })).toBe(id.hash.slice(0, 16));
    write(facts({ gpus: [card({ driver: "590.01" })] }));
    expect(stamp.hardwareFingerprint({ root })).not.toBe(id.hash.slice(0, 16));
    // the source has no process spawn left
    const source = fs.readFileSync(
      path.join(__dirname, "../../scripts/verified-stamp.cjs"),
      "utf8",
    );
    expect(source).not.toMatch(/spawnSync|nvidia-smi|Get-CimInstance/);
  });

  it("gives the recorded cards as the GPU text and keeps the test override", () => {
    write(facts());
    expect(stamp.gpuIdentity(root)).toBe("NVIDIA GeForce RTX 4060|8");
    process.env["FRIDAY_GPU_FINGERPRINT"] = "test-gpu";
    expect(stamp.gpuIdentity(root)).toBe("test-gpu");
    const pinned = stamp.hardwareFingerprint({ root });
    process.env["FRIDAY_GPU_FINGERPRINT"] = "other-gpu";
    expect(stamp.hardwareFingerprint({ root })).not.toBe(pinned);
  });

  it("a PC with no record still answers from what the process sees", () => {
    expect(stamp.hardwareFingerprint({ root })).toMatch(/^[a-f0-9]{16}$/);
  });

  it("the record the measurement writes carries the same identity hash", async () => {
    const env = { FRIDAY_RUN_ID: "setup-identity-1" };
    await models.measureThisPc(root, {
      env,
      measure: async () => facts(),
      statfs: () => ({ bavail: 100, bsize: 1024 ** 3 }),
    });
    const stored = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "pc-measure.json"), "utf8"),
    );
    expect(stored.identity.hash).toBe(idOfFacts(facts()).hash);
    expect(stamp.hardwareFingerprint({ root })).toBe(stored.identity.hash.slice(0, 16));
  });
});
