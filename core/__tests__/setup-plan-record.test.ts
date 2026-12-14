import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const models = require("../../scripts/prefetch-models.cjs");
const setupPlan = require("../../electron/setup-plan.cjs");
const doctor = require("../../scripts/doctor.cjs");
const build = require("../../scripts/build-pipeline.cjs");

// W5: ONE persisted plan (<root>/runtime/setup-plan.json) is the single consumable. Setup writes it, Doctor and the build read
// it, and only a missing or stale record (or an explicit replan) runs the planner again.
const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");
const live = { statfs: () => ({ bavail: 100, bsize: 1024 ** 3 }), totalmem: () => 16 * 1024 ** 3 };
const facts = {
  ramGb: 16,
  gpus: [
    {
      vendor: "nvidia",
      name: "RTX 4060",
      vramGb: 8,
      driver: "581.15",
      computeCap: "8.9",
      vramSource: "nvidia-smi",
    },
  ],
  driverVersion: "581.15",
  cudaDriverVersion: "13.2",
};
const plan = () => {
  const made = setupPlan.buildSetupPlan(
    { ...facts, cpuClass: "mid", avx2: true, arch: "x64", diskMedia: "ssd", diskFreeGb: 200 },
    { root, env: {}, installedModels: [], installed: {}, exists: () => false },
  );
  return made;
};
const planFile = () => path.join(root, "runtime", "setup-plan.json");
const stored = () => JSON.parse(fs.readFileSync(planFile(), "utf8"));
const answer = (data: object) => ({
  status: 0,
  stdout: `${models.PLAN_JSON}${JSON.stringify(data)}\n`,
});

let root = "";
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-plan-record-"));
  await models.measureThisPc(root, { env: {}, measure: async () => ({ ...facts }), ...live });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the plan record carries everything a reader needs", () => {
  it("stores the required rows, the PC identity, the installed-state stamp, the run ids and plannedFor / lastSeen", () => {
    const written = models.writePlanRecord(root, plan(), {
      env: { FRIDAY_RUN_STARTED: "2026-12-01T10:00:00Z", FRIDAY_RUN_ID: "setup-1" },
    });
    expect(written.schema).toBe(2);
    const record = stored();
    expect(record.runStarted).toBe("2026-12-01T10:00:00Z");
    expect(record.runId).toBe("setup-1");
    const measured = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "pc-measure.json"), "utf8"),
    );
    expect(record.pcIdentity).toBe(measured.fingerprint);
    expect(record.pcIdentity).toMatch(/^[0-9a-f]+$/);
    expect(record.stamp).toBe(models.planInstalledStamp(root, {}));
    expect(Array.isArray(record.planData.required)).toBe(true);
    for (const row of record.planData.required) {
      expect(row).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          kind: expect.any(String),
          action: expect.any(String),
        }),
      );
      expect(["planned", "present"]).toContain(row.status);
    }
    expect(record.plannedFor).toEqual(expect.objectContaining({ fingerprint: record.fingerprint }));
    expect(record.lastSeen.fingerprint).toBe(record.fingerprint);
  });

  it("a read-only caller (Doctor, the build) cannot write the record; a forced replan can and keeps plannedFor", () => {
    models.writePlanRecord(root, plan(), { env: {}, now: "2026-12-01T10:00:00Z" });
    const first = stored();
    const before = fs.readFileSync(planFile(), "utf8");
    expect(
      models.writePlanRecord(root, plan(), {
        env: { FRIDAY_PLAN_READONLY: "1" },
        now: "2026-12-02T10:00:00Z",
      }),
    ).toBeNull();
    expect(fs.readFileSync(planFile(), "utf8")).toBe(before);
    models.writePlanRecord(root, plan(), {
      env: { FRIDAY_PLAN_READONLY: "1" },
      force: true,
      now: "2026-12-02T10:00:00Z",
    });
    const after = stored();
    expect(after.lastSeen.at).toBe("2026-12-02T10:00:00Z");
    expect(after.plannedFor).toEqual(first.plannedFor);
  });
});

describe("readPlanSync reads the record and plans only when it must", () => {
  const spawnCounter = (data: object = { schema: 1, required: [{ id: "x", kind: "engine" }] }) => {
    const calls: string[][] = [];
    return {
      calls,
      spawnSync: (_cmd: string, args: string[]) => (calls.push(args), answer(data)),
    };
  };

  it("a valid record is returned as it is: the planner is not started", () => {
    models.writePlanRecord(root, plan(), { env: {} });
    const run = spawnCounter();
    const got = models.readPlanSync({}, { root, spawnSync: run.spawnSync, ...live });
    expect(run.calls).toHaveLength(0);
    expect(got.recorded).toBe(true);
    expect(got.required.length).toBe(stored().planData.required.length);
    expect(got.pc).toEqual(stored().pc);
  });

  it("no record: the planner runs once and, without `write`, records nothing", () => {
    const run = spawnCounter();
    const got = models.readPlanSync({}, { root, spawnSync: run.spawnSync, ...live });
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).not.toContain("--record");
    expect(got.replanReason).toBe("missing");
    expect(fs.existsSync(planFile())).toBe(false);
  });

  it("a changed installed state (a stamp that no longer matches) plans once more", () => {
    models.writePlanRecord(root, plan(), { env: {}, stamp: "an-older-install-state" });
    const run = spawnCounter();
    const got = models.readPlanSync({}, { root, spawnSync: run.spawnSync, write: true, ...live });
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toEqual(
      expect.arrayContaining(["--plan", "--json", "--record", "--replan"]),
    );
    expect(got.replanReason).toBe("installed-state-changed");
  });

  it("a changed PC identity replans exactly once, even for Doctor (read-only), and is not a silent re-baseline", () => {
    models.writePlanRecord(root, plan(), { env: {} });
    const record = stored();
    fs.writeFileSync(planFile(), JSON.stringify({ ...record, pcIdentity: "another-pc" }));
    const run = spawnCounter();
    const got = models.readPlanSync(
      { FRIDAY_PLAN_READONLY: "1" },
      { root, spawnSync: run.spawnSync, write: true, ...live },
    );
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toEqual(expect.arrayContaining(["--record", "--replan"]));
    expect(got.replanReason).toBe("pc-changed");
    expect(got.replanRecorded).toBe(true);
  });

  it("a read-only caller that finds a stale installed state plans without recording", () => {
    models.writePlanRecord(root, plan(), { env: {}, stamp: "old" });
    const run = spawnCounter();
    models.readPlanSync(
      { FRIDAY_PLAN_READONLY: "1" },
      { root, spawnSync: run.spawnSync, write: true, ...live },
    );
    expect(run.calls[0]).not.toContain("--record");
  });

  it("recordedPlanState names what moved", () => {
    expect(models.recordedPlanState(root, {}, live).reason).toBe("missing");
    models.writePlanRecord(root, plan(), { env: {} });
    expect(models.recordedPlanState(root, {}, live)).toEqual(
      expect.objectContaining({ valid: true }),
    );
    fs.writeFileSync(planFile(), JSON.stringify({ ...stored(), stamp: "x" }));
    expect(models.recordedPlanState(root, {}, live).reason).toBe("installed-state-changed");
  });
});

describe("a plan made while the line was down is planned again once the line may be back", () => {
  const offlineRecord = (at: string) => {
    models.writePlanRecord(root, plan(), { env: {}, now: at });
    fs.writeFileSync(
      planFile(),
      JSON.stringify({ ...stored(), pc: { ...stored().pc, online: false } }),
    );
  };

  it("stays valid for two minutes, then is stale (the CUDA libraries, llama.cpp and the chat models were deferred in it)", () => {
    const at = "2026-12-01T10:00:00Z";
    offlineRecord(at);
    const soon = { ...live, now: Date.parse(at) + 60_000 };
    expect(models.recordedPlanState(root, {}, soon).valid).toBe(true);
    const later = { ...live, now: Date.parse(at) + 3 * 60_000 };
    expect(models.recordedPlanState(root, {}, later).reason).toBe("offline-plan-old");
  });

  it("a plan made online never goes stale for that reason, and a read-only Doctor may record the new plan", () => {
    const at = "2026-12-01T10:00:00Z";
    models.writePlanRecord(root, plan(), { env: {}, now: at });
    const far = { ...live, now: Date.parse(at) + 24 * 3_600_000 };
    expect(models.recordedPlanState(root, {}, far).valid).toBe(true);
    offlineRecord(at);
    const calls: string[][] = [];
    models.readPlanSync(
      { FRIDAY_PLAN_READONLY: "1" },
      {
        root,
        write: true,
        ...far,
        spawnSync: (_cmd: string, args: string[]) => (
          calls.push(args),
          answer({ schema: 1, required: [{ id: "x", kind: "engine" }] })
        ),
      },
    );
    expect(calls[0]).toEqual(expect.arrayContaining(["--record", "--replan"]));
  });
});

describe("an aged-out offline plan is recorded by whoever plans it again", () => {
  it("a reader that never writes still records it, so an offline PC does not start the planner at every call", () => {
    const at = "2026-12-01T10:00:00Z";
    models.writePlanRecord(root, plan(), { env: {}, now: at });
    fs.writeFileSync(
      planFile(),
      JSON.stringify({ ...stored(), pc: { ...stored().pc, online: false } }),
    );
    const calls: string[][] = [];
    models.readPlanSync(
      { FRIDAY_PLAN_READONLY: "1" },
      {
        root,
        ...live,
        now: Date.parse(at) + 3 * 60_000,
        spawnSync: (_cmd: string, args: string[]) => (
          calls.push(args),
          answer({ schema: 1, required: [{ id: "x", kind: "engine" }] })
        ),
      },
    );
    expect(calls[0]).toEqual(expect.arrayContaining(["--record", "--replan"]));
  });
});

describe("the print decision and the measure line", () => {
  it("pcMeasureLine says recorded with the date, or measured now", () => {
    expect(models.pcMeasureLine("2026-12-01T10:00:00Z")).toBe("PC measure: 2026-12-01 (recorded)");
    expect(models.pcMeasureLine(null)).toBe("PC measure: measured now");
  });

  it("the build reads the plan read-only and Doctor runs with FRIDAY_PLAN_READONLY=1", () => {
    const seen: string[][] = [];
    build.printPcPlan(root, {}, (_cmd: string, args: string[]) => (seen.push(args), { status: 0 }));
    expect(seen[0]).toEqual(expect.arrayContaining(["--plan", "--delta", "--read-only"]));
    expect(doctor.prepareRun({}, []).FRIDAY_PLAN_READONLY).toBe("1");
    expect(read("scripts/build-pipeline.cjs")).toMatch(/FRIDAY_PLAN_READONLY: "1"/);
    expect(read("scripts/build-pipeline.cjs")).not.toContain("measuring this PC: the plan below");
  });
});

describe("the consumers never fall back to a fixed list when a plan is recorded", () => {
  it("check-environment reads the recorded plan and names the missing-plan case honestly", () => {
    const src = read("scripts/check-environment.cjs");
    expect(src).toMatch(
      /readPlanSync\(\s*\{ \.\.\.process\.env, FRIDAY_PLAN_READONLY: "1" \},\s*\{ root: pickedRoot, write: true \},?\s*\)/,
    );
    expect(src).toContain("} else if (recordedPlan) {");
    // F1: both "no readable plan" rows print as a NOTICE; an optional failing row without warn is filtered out of the table
    // and the summary would say all components pass.
    const planRows = src.match(/name: "This PC's setup plan",[\s\S]*?found:/g) ?? [];
    expect(planRows).toHaveLength(2);
    for (const row of planRows) expect(row).toMatch(/ok: false,\s*warn: true,/);
    expect(src).toContain("no plan is recorded; run npm run setup first");
    expect(src).toContain("record?.plannedFor?.fingerprint");
  });

  it("the setup script reads RAM and bytes only from a record of this run and this PC", () => {
    const ps1 = read("scripts/setup-windows.ps1");
    expect(ps1).toContain("function Test-PlanRecordCurrent");
    expect(ps1).toMatch(/if \(-not \(Test-PlanRecordCurrent \$record \$root\)\) \{ return 0 \}/);
    expect(ps1).toMatch(/if \(-not \(Test-PlanRecordCurrent \$json \$planRoot\)\) \{ return \}/);
    expect(ps1).toContain("$record.pcIdentity");
    // 7-bit ASCII with CRLF line ends.
    const raw = fs.readFileSync(path.join(__dirname, "..", "..", "scripts/setup-windows.ps1"));
    expect([...raw].every((byte) => byte < 128)).toBe(true);
    expect(raw.toString("latin1").replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
});
