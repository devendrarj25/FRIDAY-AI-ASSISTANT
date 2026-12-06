import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const models = require("../../scripts/prefetch-models.cjs");
const doctor = require("../../scripts/doctor.cjs");
const training = require("../../scripts/setup-training.cjs");

// R8: nothing is measured, scanned or probed twice in one run. The record is <root>/runtime/pc-measure.json, keyed by
// FRIDAY_RUN_ID and a hardware fingerprint; everything below is injected (no GPU, no network, no winget).
const gpu = (driver = "581.15") => ({
  vendor: "nvidia",
  name: "RTX 4060",
  vramGb: 8,
  driver,
  computeCap: "8.9",
  vramSource: "nvidia-smi",
});
const facts = (driver?: string) => ({
  ramGb: 16,
  gpus: [gpu(driver)],
  driverVersion: driver ?? "581.15",
  cudaDriverVersion: "13.2",
});
const live = { statfs: () => ({ bavail: 100, bsize: 1024 ** 3 }), totalmem: () => 16 * 1024 ** 3 };

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-run-record-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("one measurement per run", () => {
  it("measures once for a run id and reads the record afterwards", async () => {
    const env = { FRIDAY_RUN_ID: "setup-20260101000000-1" };
    let calls = 0;
    const measure = async () => ((calls += 1), facts());
    const a = await models.measureThisPc(root, { env, measure, ...live });
    const b = await models.measureThisPc(root, { env, measure, ...live });
    expect(calls).toBe(1);
    expect(b).toEqual(a);
  });

  it("measures again without a run id, for another run id and after a few hours", async () => {
    let calls = 0;
    const measure = async () => ((calls += 1), facts());
    await models.measureThisPc(root, { env: {}, measure, ...live });
    await models.measureThisPc(root, { env: {}, measure, ...live });
    expect(calls).toBe(2);
    await models.measureThisPc(root, { env: { FRIDAY_RUN_ID: "setup-run1" }, measure, ...live });
    await models.measureThisPc(root, { env: { FRIDAY_RUN_ID: "setup-run2" }, measure, ...live });
    expect(calls).toBe(4);
    await models.measureThisPc(root, {
      env: { FRIDAY_RUN_ID: "setup-run2" },
      measure,
      ...live,
      now: Date.now() + 4 * 60 * 60 * 1000,
    });
    expect(calls).toBe(5);
  });

  it("measures again when the hardware fingerprint changed", async () => {
    const env = { FRIDAY_RUN_ID: "setup-run3" };
    let calls = 0;
    const measure = async () => ((calls += 1), facts());
    await models.measureThisPc(root, { env, measure, ...live });
    // free disk moved to another bucket
    await models.measureThisPc(root, {
      env,
      measure,
      ...live,
      statfs: () => ({ bavail: 20, bsize: 1024 ** 3 }),
    });
    expect(calls).toBe(2);
    // a record whose GPU driver was edited no longer matches its fingerprint
    const file = path.join(root, "runtime", "pc-measure.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    record.facts.gpus[0].driver = "999.0";
    fs.writeFileSync(file, JSON.stringify(record));
    expect(
      models.readPcRecord(root, env, {
        statfs: () => ({ bavail: 20, bsize: 1024 ** 3 }),
        totalmem: live.totalmem,
      }),
    ).toBeNull();
  });

  it("forgets the record when Ollama or the driver changed", async () => {
    const env = { FRIDAY_RUN_ID: "setup-run4" };
    await models.measureThisPc(root, { env, measure: async () => facts(), ...live });
    expect(models.readPcRecord(root, env, live)).not.toBeNull();
    models.forgetPcRecord(root);
    expect(models.readPcRecord(root, env, live)).toBeNull();
  });

  it("never records a failed probe", async () => {
    const env = { FRIDAY_RUN_ID: "setup-run5" };
    await models.measureThisPc(root, {
      env,
      measure: async () => ({ probeFailed: true }),
      ...live,
    });
    expect(models.readPcRecord(root, env, live)).toBeNull();
  });
});

describe("plans from one measurement", () => {
  it("two plans of a run measure once and the delta still prints a changed row", async () => {
    const env = { FRIDAY_RUN_ID: "setup-run6" };
    let calls = 0;
    const pcRecord = { measure: async () => ((calls += 1), facts()), ...live };
    const common = { env, toolkitBytes: 0, ollamaUpdateBytes: 0, pcRecord };
    const first = await models.thisPcPlan(root, { ...common, installedModels: [] });
    const second = await models.thisPcPlan(root, {
      ...common,
      installedModels: ["qwen3:0.6b", "qwen3:1.7b", "qwen3:4b", "qwen3:8b", "gemma3:12b"],
    });
    expect(calls).toBe(1);
    const record = { table: models.planItems(first.plan, { root }) };
    const delta = models.planDelta(second.plan, record, { root });
    const again = models.planDelta(first.plan, record, { root });
    expect(delta.join("\n")).toContain("Chat fast");
    expect(delta.join("\n")).toContain("keep gemma3:12b");
    expect(again.join("\n")).not.toContain("keep gemma3:12b");
  });
});

describe("one toolkit scan per run", () => {
  it("scans the toolkit once and reads the size back", async () => {
    const env = {
      FRIDAY_RUN_ID: "setup-run7",
      FRIDAY_PREFETCH: "1",
      FRIDAY_PREFETCH_TOOLKIT: "1",
    };
    await models.measureThisPc(root, { env, measure: async () => facts(), ...live });
    let scans = 0;
    const detect = async () => ((scans += 1), { tools: [] });
    const options = { platform: "win32", detect, pcRecord: live };
    const a = await models.toolkitFetchBytes(root, env, options);
    const b = await models.toolkitFetchBytes(root, env, options);
    expect(scans).toBe(1);
    expect(b).toBe(a);
  });
});

describe("recorded GPU facts", () => {
  it("answers recordedGpus and the training card read without nvidia-smi", async () => {
    const env = { FRIDAY_RUN_ID: "setup-run8", FRIDAY_ROOT: root };
    await models.measureThisPc(root, { env, measure: async () => facts(), ...live });
    expect(models.recordedGpus(root, env, live)?.[0].name).toBe("RTX 4060");
    const prev = { ...process.env };
    Object.assign(process.env, env);
    try {
      // a record written by this process' real buckets is needed for the training reader
      const real = {};
      await models.measureThisPc(root, { env, measure: async () => facts(), ...real });
      const cards = training.readGpus({ env, root });
      expect(cards[0]).toMatchObject({ vendor: "nvidia", driver: "581.15", vramTotalMb: 8192 });
      expect(training.readDriverCuda({ env, root })).toBe("13.2");
    } finally {
      process.env = prev;
    }
  });
});

describe("Doctor reuses setup's rows", () => {
  const write = (runId: string, at: string) => {
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "runtime", "env-check.json"),
      JSON.stringify({ schema: 1, runId, at, rows: [{ id: "node", ok: true }] }),
    );
  };
  it("reads the rows of the same run and no others", () => {
    write("setup-run9", new Date().toISOString());
    expect(doctor.recordedEnvironment({ FRIDAY_RUN_ID: "setup-run9" }, { root })).toEqual([
      { id: "node", ok: true },
    ]);
    expect(doctor.recordedEnvironment({ FRIDAY_RUN_ID: "setup-run10" }, { root })).toBeNull();
    expect(doctor.recordedEnvironment({}, { root })).toBeNull();
    expect(
      doctor.recordedEnvironment(
        { FRIDAY_RUN_ID: "setup-run9" },
        { root, now: Date.now() + 3_600_000 },
      ),
    ).toBeNull();
  });
});
