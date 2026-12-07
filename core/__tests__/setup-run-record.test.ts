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

describe("one measurement per machine (W3)", () => {
  const stored = () =>
    JSON.parse(fs.readFileSync(path.join(root, "runtime", "pc-measure.json"), "utf8"));
  const file = () => path.join(root, "runtime", "pc-measure.json");

  it("measures once and every later reader, run or no run, reads the record", async () => {
    let calls = 0;
    const measure = async () => ((calls += 1), facts());
    const a = await models.measureThisPc(root, { env: {}, measure, ...live });
    const b = await models.measureThisPc(root, { env: {}, measure, ...live });
    const c = await models.measureThisPc(root, {
      env: { FRIDAY_RUN_ID: "setup-run1" },
      measure,
      ...live,
    });
    const d = await models.measureThisPc(root, {
      env: { FRIDAY_RUN_ID: "setup-run2" },
      measure,
      ...live,
      now: Date.now() + 30 * 24 * 60 * 60 * 1000,
    });
    expect(calls).toBe(1);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(d).toEqual(a);
    expect(a.nvidia).toEqual({
      present: true,
      driver: "581.15",
      cudaDriver: "13.2",
      computeCap: "8.9",
    });
    // the run id is only a hint, and the record needs none to be written or read
    expect(stored().runId).toBeNull();
    expect(models.readPcRecord(root, {}, live)).not.toBeNull();
  });

  it("measures again when the identity changed, and not when only free disk moved", async () => {
    const env = { FRIDAY_RUN_ID: "setup-run3" };
    let calls = 0;
    const measure = async () => ((calls += 1), facts());
    await models.measureThisPc(root, { env, measure, ...live });
    await models.measureThisPc(root, {
      env,
      measure,
      ...live,
      statfs: () => ({ bavail: 20, bsize: 1024 ** 3 }),
    });
    expect(calls).toBe(1);
    // a record whose GPU driver was edited no longer matches its fingerprint
    const record = stored();
    record.facts.gpus[0].driver = "999.0";
    fs.writeFileSync(file(), JSON.stringify(record));
    expect(models.readPcRecord(root, env, live)).toBeNull();
    await models.measureThisPc(root, { env, measure, ...live });
    expect(calls).toBe(2);
    // a new driver measured on this machine writes a record with another identity hash
    const before = stored().fingerprint;
    await models.measureThisPc(root, {
      env,
      remeasure: true,
      measure: async () => ((calls += 1), facts("590.01")),
      ...live,
    });
    expect(calls).toBe(3);
    expect(stored().fingerprint).not.toBe(before);
  });

  it("measures again when this machine's memory or thread count is no longer the recorded one", async () => {
    let calls = 0;
    const measure = async () => ((calls += 1), { ...facts(), cpu: { logicalCores: 8 } });
    const cpus = (n: number) => () => Array.from({ length: n }, () => ({ model: "x" }));
    await models.measureThisPc(root, { env: {}, measure, ...live, cpus: cpus(8) });
    await models.measureThisPc(root, { env: {}, measure, ...live, cpus: cpus(8) });
    expect(calls).toBe(1);
    await models.measureThisPc(root, { env: {}, measure, ...live, cpus: cpus(16) });
    expect(calls).toBe(2);
    await models.measureThisPc(root, {
      env: {},
      measure,
      ...live,
      cpus: cpus(8),
      totalmem: () => 32 * 1024 ** 3,
    });
    expect(calls).toBe(3);
  });

  it("remeasures once for FRIDAY_REMEASURE=1 and spends the switch", async () => {
    let calls = 0;
    const measure = async () => ((calls += 1), facts());
    const env: Record<string, string> = {};
    await models.measureThisPc(root, { env, measure, ...live });
    env["FRIDAY_REMEASURE"] = "1";
    const saved = process.env["FRIDAY_REMEASURE"];
    try {
      await models.measureThisPc(root, { env, measure, ...live });
      await models.measureThisPc(root, { env, measure, ...live });
      expect(calls).toBe(2);
      expect(env["FRIDAY_REMEASURE"]).toBe("0");
    } finally {
      if (saved === undefined) delete process.env["FRIDAY_REMEASURE"];
      else process.env["FRIDAY_REMEASURE"] = saved;
    }
  });

  it("keeps the volatile figures in their own timestamped block and reads them live", async () => {
    const env = { FRIDAY_RUN_ID: "setup-run3b" };
    let calls = 0;
    const measure = async () => (
      (calls += 1),
      {
        ...facts(),
        diskFreeGb: 100,
        ramFreeGb: 9,
        network: { online: true, metered: false },
        power: { batteryPresent: false },
      }
    );
    await models.measureThisPc(root, { env, measure, ...live });
    const later = await models.measureThisPc(root, {
      env,
      measure,
      ...live,
      statfs: () => ({ bavail: 20, bsize: 1024 ** 3 }),
      freemem: () => 3 * 1024 ** 3,
    });
    expect(calls).toBe(1);
    expect(later.diskFreeGb).toBe(20);
    expect(later.ramFreeGb).toBe(3);
    expect(later.network).toEqual({ online: true, metered: false });
    const record = stored();
    for (const key of ["diskFreeGb", "ramFreeGb", "network", "power", "admin"]) {
      expect(record.facts[key]).toBeUndefined();
      expect(record.volatile[key]).toBeDefined();
    }
    expect(typeof record.volatile.at).toBe("string");
    expect(record.identity.hash).toBe(record.fingerprint);
    expect(record.identity.parts.gpus).toHaveLength(1);
  });

  it("forgets the record when Ollama or the driver changed", async () => {
    await models.measureThisPc(root, { env: {}, measure: async () => facts(), ...live });
    expect(models.readPcRecord(root, {}, live)).not.toBeNull();
    models.forgetPcRecord(root);
    expect(models.readPcRecord(root, {}, live)).toBeNull();
  });

  it("never records a failed measurement as facts, and does not repeat it for every reader", async () => {
    let calls = 0;
    const measure = async () => ((calls += 1), { probeFailed: true });
    await models.measureThisPc(root, { env: {}, measure, ...live });
    expect(models.readPcRecord(root, {}, live)).toBeNull();
    const again = await models.measureThisPc(root, { env: {}, measure, ...live });
    expect(again).toEqual({ probeFailed: true });
    expect(calls).toBe(1);
    // after the cool-down the next measurement tries again, and a good record is never replaced by a failure
    await models.measureThisPc(root, {
      env: {},
      measure: async () => facts(),
      ...live,
      now: Date.now() + 11 * 60 * 1000,
    });
    expect(models.readPcRecord(root, {}, live)).not.toBeNull();
    await models.measureThisPc(root, { env: {}, remeasure: true, measure, ...live });
    expect(models.readPcRecord(root, {}, live)).not.toBeNull();
  });

  it("a patch merges into the stored record, even one measured long ago", async () => {
    const env = { FRIDAY_RUN_ID: "setup-run3c" };
    await models.measureThisPc(root, { env, measure: async () => facts(), ...live });
    const long = Date.now() + 90 * 24 * 60 * 60 * 1000;
    const written = models.writePcRecord(root, env, { toolkitBytes: 1234 }, { ...live, now: long });
    expect(written.toolkitBytes).toBe(1234);
    expect(stored().toolkitBytes).toBe(1234);
    expect(stored().facts.gpus[0].name).toBe("RTX 4060");
    // a new measurement of the SAME identity keeps what the patch added; another identity drops it
    await models.measureThisPc(root, {
      env,
      remeasure: true,
      measure: async () => facts(),
      ...live,
    });
    expect(stored().toolkitBytes).toBe(1234);
    await models.measureThisPc(root, {
      env,
      remeasure: true,
      measure: async () => facts("599.00"),
      ...live,
    });
    expect(stored().toolkitBytes).toBeUndefined();
  });
});

describe("probe groups, each with its own status (W3)", () => {
  // The record holds Windows build 22631; on a real Windows PC os.release() is another build, which (correctly) means
  // "measure again", so the live build is injected like the processor threads are.
  const release = () => "10.0.22631";
  const eight = () => Array.from({ length: 8 }, () => ({ model: "X" }));
  const real = (over: Record<string, unknown> = {}) => ({
    ...facts(),
    sources: ["Win32_VideoController"],
    cpu: { model: "X", logicalCores: 8 },
    os: { build: 22631 },
    probeErrors: { nvidiaSmi: null, videoController: null },
    ...over,
  });
  const groupsOf = () =>
    JSON.parse(fs.readFileSync(path.join(root, "runtime", "pc-measure.json"), "utf8")).groups;

  it("records a failed group, and only the measurement after the cool-down retries only that group", async () => {
    let calls = 0;
    const first = real({ probeErrors: { videoController: "CIM did not answer", nvidiaSmi: null } });
    const measure = async () => (
      (calls += 1),
      calls === 1 ? first : real({ gpus: [gpu("560.00")] })
    );
    const now = Date.now();
    await models.measureThisPc(root, {
      env: {},
      measure,
      ...live,
      platform: "win32",
      release,
      cpus: eight,
      now,
    });
    expect(groupsOf().gpu.status).toBe("failed");
    expect(groupsOf().gpu.error).toContain("CIM");
    expect(groupsOf().cpu.status).toBe("ok");
    // readers and a measurement inside the cool-down never retry
    for (let i = 0; i < 3; i += 1) {
      models.readPcRecord(root, {}, { ...live, release, cpus: eight });
      await models.measureThisPc(root, {
        env: {},
        measure,
        ...live,
        platform: "win32",
        release,
        cpus: eight,
        now: now + 1000,
      });
    }
    expect(calls).toBe(1);
    // after the cool-down the failed group is measured again and merged; the others keep their time
    const cpuAt = groupsOf().cpu.at;
    const facts2 = await models.measureThisPc(root, {
      env: {},
      measure,
      ...live,
      platform: "win32",
      release,
      cpus: eight,
      now: now + 11 * 60 * 1000,
    });
    expect(calls).toBe(2);
    expect(facts2.gpus[0].driver).toBe("560.00");
    expect(groupsOf().gpu.status).toBe("ok");
    expect(groupsOf().cpu.at).toBe(cpuAt);
  });

  it("a group that fails again waits another cool-down", async () => {
    let calls = 0;
    const bad = () => real({ sources: [], probeErrors: {} });
    const measure = async () => ((calls += 1), bad());
    const now = Date.now();
    await models.measureThisPc(root, {
      env: {},
      measure,
      ...live,
      platform: "win32",
      release,
      cpus: eight,
      now,
    });
    expect(groupsOf().capabilities.status).toBe("failed");
    await models.measureThisPc(root, {
      env: {},
      measure,
      ...live,
      platform: "win32",
      release,
      cpus: eight,
      now: now + 11 * 60 * 1000,
    });
    await models.measureThisPc(root, {
      env: {},
      measure,
      ...live,
      platform: "win32",
      release,
      cpus: eight,
      now: now + 12 * 60 * 1000,
    });
    expect(calls).toBe(2);
  });

  it("measures the administrator state once and keeps it in the record", async () => {
    let asked = 0;
    const admin = () => ((asked += 1), true);
    const measure = async () => facts();
    const a = await models.measureThisPc(root, { env: {}, measure, ...live, admin });
    const b = await models.measureThisPc(root, { env: {}, measure, ...live, admin });
    expect(a.admin).toBe(true);
    expect(b.admin).toBe(true);
    expect(asked).toBe(1);
  });
});

describe("the preflight seed merges into the first measurement (W3)", () => {
  it("takes the administrator state, the build and the free space the preflight already read, then removes the seed", async () => {
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    const seedFile = path.join(root, "runtime", "pc-seed.json");
    fs.writeFileSync(
      seedFile,
      JSON.stringify({
        schema: 1,
        at: new Date().toISOString(),
        osBuild: 26100,
        rootFreeGb: 77.5,
        admin: true,
      }),
    );
    let asked = 0;
    const got = await models.measureThisPc(root, {
      env: {},
      measure: async () => facts(),
      ...live,
      admin: () => ((asked += 1), false),
    });
    expect(got.admin).toBe(true);
    expect(got.os.build).toBe(26100);
    expect(got.diskFreeGb).toBeDefined();
    expect(asked).toBe(0);
    expect(fs.existsSync(seedFile)).toBe(false);
  });

  it("ignores a seed that is hours old", async () => {
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "runtime", "pc-seed.json"),
      JSON.stringify({
        schema: 1,
        at: new Date(Date.now() - 5 * 3600_000).toISOString(),
        osBuild: 1,
        admin: true,
      }),
    );
    const got = await models.measureThisPc(root, {
      env: {},
      measure: async () => facts(),
      ...live,
      admin: false,
    });
    expect(got.admin).toBe(false);
  });
});

describe("a record with no NVIDIA row is a final no card (M15)", () => {
  it("answers present false without any nvidia-smi call, and probes when the NVIDIA group failed", async () => {
    const env = { FRIDAY_ROOT: root };
    const thisRam = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
    await models.measureThisPc(root, {
      env,
      measure: async () => ({ ramGb: thisRam, gpus: [], driverVersion: null }),
    });
    expect(models.recordedNvidiaVerdict(root, env)).toMatchObject({ present: false });
    expect(training.readGpus({ env, root })).toEqual([]);
    expect(training.readDriverCuda({ env, root })).toBe("");
    // a failed NVIDIA probe is no verdict
    const rec = JSON.parse(fs.readFileSync(path.join(root, "runtime", "pc-measure.json"), "utf8"));
    rec.groups.nvidia = { status: "failed", at: new Date().toISOString(), error: "timed out" };
    fs.writeFileSync(path.join(root, "runtime", "pc-measure.json"), JSON.stringify(rec));
    expect(models.recordedNvidiaVerdict(root, env)).toBeNull();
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
    const thisRam = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
    const prev = { ...process.env };
    Object.assign(process.env, env);
    try {
      // the training reader reads this machine's own record: the memory it holds is this machine's
      await models.measureThisPc(root, {
        env,
        remeasure: true,
        measure: async () => ({ ...facts(), ramGb: thisRam }),
      });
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

describe("the record notices what a PC can show for free, and says what it cannot (R2)", () => {
  const winFacts = (cpuModel = "Intel Core X", build = "22631.3593", driver = "581.15") => ({
    ...facts(driver),
    cpu: { model: cpuModel, logicalCores: 8 },
    os: { build: Number(build.split(".")[0]), buildFull: build },
  });
  const eight =
    (model = "Intel Core X") =>
    () =>
      Array.from({ length: 8 }, () => ({ model }));
  const win = (release: string, model?: string) => ({
    ...live,
    platform: "win32",
    release: () => release,
    cpus: eight(model),
  });
  const run = async (measure: () => Promise<unknown>, deps: Record<string, unknown>) =>
    models.measureThisPc(root, { env: {}, measure, ...deps });

  it("measures again after a Windows feature update, and never on the same build", async () => {
    let calls = 0;
    const measure = async () => ((calls += 1), winFacts());
    await run(measure, { ...win("10.0.22631") });
    await run(measure, { ...win("10.0.22631") });
    expect(calls).toBe(1);
    await run(measure, { ...win("10.0.26100") });
    expect(calls).toBe(2);
  });

  it("measures again for another processor model, and not for a spelling of the same one", async () => {
    let calls = 0;
    const measure = async () => ((calls += 1), winFacts());
    await run(measure, { ...win("10.0.22631") });
    await run(measure, { ...win("10.0.22631", "Intel(R) Core(TM)  X") });
    await run(measure, { ...win("10.0.22631", "12th Gen Intel Core X") });
    expect(calls).toBe(1);
    await run(measure, { ...win("10.0.22631", "AMD Ryzen 9") });
    expect(calls).toBe(2);
  });

  it("one short NVIDIA read, only when asked, finds a card or driver changed outside FRIDAY", async () => {
    let calls = 0;
    const measure = async () => ((calls += 1), winFacts());
    await run(measure, { ...win("10.0.22631") });
    let asked = 0;
    const smi = (driver: string, name = "RTX 4060") => ({
      detectNvidia: async () => ((asked += 1), { gpus: [{ vendor: "nvidia", name, driver }] }),
    });
    // not asked: the probe is never called and a changed driver is not seen
    await run(measure, { ...win("10.0.22631"), ...smi("999.99") });
    expect([asked, calls]).toEqual([0, 1]);
    // asked, same card and driver: no new measurement
    await run(measure, { ...win("10.0.22631"), ...smi("581.15"), checkGpu: true });
    expect([asked, calls]).toEqual([1, 1]);
    // asked, silence (a sleeping card or no tool) is "cannot tell", never a re-measure
    await run(measure, {
      ...win("10.0.22631"),
      detectNvidia: async () => ({ gpus: [] }),
      checkGpu: true,
    });
    expect(calls).toBe(1);
    // asked, a new driver or another card: measured again
    await run(measure, { ...win("10.0.22631"), ...smi("590.00"), checkGpu: true });
    expect(calls).toBe(2);
    await run(measure, { ...win("10.0.22631"), ...smi("581.15", "RTX 5090"), checkGpu: true });
    expect(calls).toBe(3);
  });

  it("the Doctor asks for that read once for the measurement it starts", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "scripts", "doctor.cjs"), "utf8");
    expect(src).toContain('fetchModels({ FRIDAY_CHECK_GPU: "1" })');
    const own = fs.readFileSync(
      path.join(__dirname, "..", "..", "scripts", "prefetch-models.cjs"),
      "utf8",
    );
    expect(own).toContain('process.env.FRIDAY_CHECK_GPU = "0"');
  });
});

describe("the record is written under a lock and a retry never renames an unchanged PC (R3)", () => {
  const stored = () =>
    JSON.parse(fs.readFileSync(path.join(root, "runtime", "pc-measure.json"), "utf8"));
  const partial = () => ({ ...facts(), cpu: { model: "X", logicalCores: 8 } });

  it("a retry that only fills parts the first measurement missed keeps what the ledger, the plan and the stamps are bound to", () => {
    models.writePcRecord(root, {}, { facts: partial() }, live);
    const first = stored();
    expect(first.identity.parts.osBuild).toBeNull();
    const refined = {
      ...partial(),
      os: { build: 22631, buildFull: "22631.3593", edition: "Pro" },
      vm: { isVirtual: false },
    };
    const written = models.writePcRecord(root, {}, { facts: refined, retried: true }, live);
    const after = stored();
    expect(written).not.toBeNull();
    expect(after.identity.parts.osBuild).toBe("22631.3593");
    expect(after.measuredHash).not.toBe(first.measuredHash);
    expect(after.fingerprint).toBe(first.fingerprint);
    expect(after.identity.hash).toBe(first.identity.hash);
    expect(models.readStoredPcRecord(root)).not.toBeNull();
    // a part that really changed is another PC and moves the binding
    models.writePcRecord(root, {}, { facts: { ...refined, ramGb: 32 } }, live);
    expect(stored().fingerprint).not.toBe(first.fingerprint);
    expect(stored().identity.hash).toBe(stored().fingerprint);
  });

  it("a record another process is writing is waited for, never overwritten from a stale read", async () => {
    models.writePcRecord(root, {}, { facts: partial(), toolkitBytes: 1 }, live);
    const lock = path.join(root, "runtime", "pc-measure.json.lock");
    fs.mkdirSync(lock);
    const script = path.join(root, "w.cjs");
    fs.writeFileSync(
      script,
      `const m=require(${JSON.stringify(path.resolve("scripts/prefetch-models.cjs"))});
m.writePcRecord(process.argv[2],{},{cudaVerdict:{ok:true}},{});`,
    );
    const { spawn } = await import("node:child_process");
    const child = new Promise<number>((res) =>
      spawn(process.execPath, [script, root]).on("exit", (c) => res(c ?? 1)),
    );
    await new Promise((r) => setTimeout(r, 700));
    expect(stored().cudaVerdict).toBeUndefined();
    fs.rmSync(lock, { recursive: true });
    expect(await child).toBe(0);
    expect(stored().cudaVerdict).toEqual({ ok: true });
    expect(stored().toolkitBytes).toBe(1);
  }, 30000);
});
