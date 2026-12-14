import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ledger = require_("../../scripts/setup-ledger.cjs");
const prefetch = require_("../../scripts/prefetch-models.cjs");
const doctor = require_("../../scripts/doctor.cjs");
const pipeline = require_("../../scripts/build-pipeline.cjs");
const runState = require_("../../scripts/run-state.cjs");
const stamp = require_("../../scripts/verified-stamp.cjs");

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-ledger-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Writes the durable PC record's identity (the only part the ledger reads). */
const pcIs = (hash: string) => {
  fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "runtime", "pc-measure.json"),
    JSON.stringify({ schema: 1, identity: { hash }, facts: {} }),
  );
};
const opts = () => ({ root });

describe("one accessor of the PC identity", () => {
  it("the ledger, the verified stamps and the readiness record read the same string", () => {
    const readiness = require_("../../scripts/setup-readiness.cjs");
    pcIs("pc-identity-1");
    expect(ledger.pcIdentity(root)).toBe("pc-identity-1");
    expect(ledger.currentPc(root)).toBe(ledger.pcIdentity(root));
    expect(stamp.hardwareFingerprint({ root })).toBe(ledger.pcIdentity(root).slice(0, 16));
    readiness.persist(
      { state: "ready", ready: true, stoppedAt: 0, blockers: [], later: 0 },
      { root, by: "setup" },
    );
    expect(readiness.readRecord({ root }).pc).toBe(ledger.pcIdentity(root));
    // A probe that failed is no identity for any reader.
    fs.writeFileSync(
      path.join(root, "runtime", "pc-measure.json"),
      JSON.stringify({ schema: 1, identity: { hash: "x" }, facts: { probeFailed: true } }),
    );
    expect(ledger.pcIdentity(root)).toBe("");
    expect(readiness.readRecord({ root })?.pc ?? "").toBe("pc-identity-1");
  });
});

describe("the setup ledger", () => {
  it("keeps one state per item with its attempts, reason and version", () => {
    pcIs("pc-a");
    ledger.setItem("m1", { state: "installing", stage: "local-models", kind: "model" }, opts());
    ledger.setItem("m1", { state: "installing" }, opts());
    ledger.setItem("m1", { state: "failed", reason: "network dropped" }, opts());
    let item = ledger.readLedger(opts()).items.m1;
    expect(item).toMatchObject({ state: "failed", reason: "network dropped", attempts: 2 });
    ledger.setItem("m1", { state: "verified", version: "1.2" }, opts());
    item = ledger.readLedger(opts()).items.m1;
    expect(item).toMatchObject({
      state: "verified",
      version: "1.2",
      reason: "",
      stage: "local-models",
    });
    expect(ledger.setItem("m1", { state: "bogus" }, opts())).toBe(false);
  });

  it("keeps who asked (by) and the names that moved (moved), and an earlier value when a later write omits them", () => {
    pcIs("pc-a");
    ledger.setItem(
      "npm-newest",
      { state: "verified", stage: "node-deps", kind: "tool", by: "update", moved: "foo, bar" },
      opts(),
    );
    expect(ledger.readLedger(opts()).items["npm-newest"]).toMatchObject({
      by: "update",
      moved: "foo, bar",
    });
    ledger.setItem("npm-newest", { state: "failed", reason: "registry offline" }, opts());
    expect(ledger.readLedger(opts()).items["npm-newest"]).toMatchObject({
      by: "update",
      moved: "foo, bar",
    });
    ledger.setItem("npm-newest", { state: "verified", by: "setup", moved: "" }, opts());
    expect(ledger.readLedger(opts()).items["npm-newest"]).toMatchObject({ by: "setup", moved: "" });
    const long = "x".repeat(400);
    ledger.setItem("npm-newest", { state: "verified", by: long, moved: long }, opts());
    const item = ledger.readLedger(opts()).items["npm-newest"];
    expect(item.by.length).toBe(10);
    expect(item.moved.length).toBe(240);
  });

  it("resumes: only the items that are not verified are open, and a restart is its own state", () => {
    pcIs("pc-a");
    ledger.setItem("a", { state: "verified", stage: "toolkit" }, opts());
    ledger.setItem("b", { state: "failed", stage: "toolkit", reason: "offline" }, opts());
    ledger.setItem("c", { state: "reboot-required", stage: "toolkit" }, opts());
    ledger.setItem("d", { state: "skipped", stage: "toolkit", reason: "no GPU" }, opts());
    expect(ledger.unverified(opts()).map((row: { id: string }) => row.id)).toEqual(["b", "c"]);
    expect(ledger.resumeSummary(opts())).toMatchObject({
      total: 4,
      verified: 1,
      open: 2,
      failed: 1,
      reboot: 1,
    });
    // "a reboot or a new window": a new process reads the same file and continues with the same two.
    expect(ledger.unverified({ ...opts(), stage: "toolkit" })).toHaveLength(2);
  });

  it("reads every item as planned again when the PC identity changed", () => {
    pcIs("pc-a");
    ledger.setItem("a", { state: "verified" }, opts());
    pcIs("pc-b");
    const view = ledger.readLedger(opts());
    expect(view.stale).toBe(true);
    expect(view.items.a.state).toBe("planned");
    expect(ledger.isVerified("a", opts())).toBe(false);
    // The next write starts the ledger over for the new PC.
    ledger.setItem("z", { state: "verified" }, opts());
    expect(Object.keys(ledger.readLedger(opts()).items)).toEqual(["z"]);
  });

  it("does not report a deleted or changed model as verified", () => {
    pcIs("pc-a");
    const dir = path.join(root, "models", "ear");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "w.bin"), "x");
    ledger.setItem("voice-models:ear", { state: "verified", stage: "voice-models" }, opts());
    ledger.recordInventory("voice-models:ear", { kind: "model", path: dir }, opts());
    expect(ledger.isVerified("voice-models:ear", opts())).toBe(true);
    expect(ledger.stageIntact(["voice-models"], opts())).toBe(true);
    fs.rmSync(path.join(dir, "w.bin"));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(dir, later, later);
    expect(ledger.inventoryStatus("voice-models:ear", opts())).toBe("changed");
    expect(ledger.isVerified("voice-models:ear", opts())).toBe(false);
    expect(ledger.movedInStage("voice-models", opts())).toEqual(["voice-models:ear"]);
    fs.rmSync(dir, { recursive: true });
    expect(ledger.inventoryStatus("voice-models:ear", opts())).toBe("missing");
    expect(ledger.stageIntact(["voice-models"], opts())).toBe(false);
  });

  it("judges a folder by what it holds, not by its own write time (Windows keeps that one lazily)", () => {
    pcIs("pc-a");
    const dir = path.join(root, "models", "ear");
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "w.bin"), "xx");
    ledger.setItem("voice-models:ear", { state: "verified", stage: "voice-models" }, opts());
    ledger.recordInventory("voice-models:ear", { kind: "model", path: dir }, opts());
    const entry = ledger.readInventory(opts()).entries["voice-models:ear"];
    expect(entry.contents).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.contents).toBe(ledger.folderContentsOf(dir));
    // What NTFS does to an untouched folder: its own write time is brought up to date later, nothing in it moved.
    const later = new Date(Date.now() + 90_000);
    fs.utimesSync(dir, later, later);
    expect(ledger.inventoryStatus("voice-models:ear", opts())).toBe("ok");
    expect(ledger.isVerified("voice-models:ear", opts())).toBe(true);
    expect(ledger.movedInStage("voice-models", opts())).toEqual([]);
    const status = () => ledger.inventoryStatus("voice-models:ear", opts());
    const recordAgain = () =>
      ledger.recordInventory("voice-models:ear", { kind: "model", path: dir }, opts());
    // a file cut off (same name, another size) is a change
    fs.writeFileSync(path.join(dir, "w.bin"), "x");
    expect(status()).toBe("changed");
    expect(ledger.movedInStage("voice-models", opts())).toEqual(["voice-models:ear"]);
    recordAgain();
    expect(status()).toBe("ok");
    // a file added is a change
    fs.writeFileSync(path.join(dir, "extra.bin"), "y");
    expect(status()).toBe("changed");
    fs.rmSync(path.join(dir, "extra.bin"));
    expect(status()).toBe("ok");
    // a file replaced by another of the same name and size is a change (another file id)
    fs.writeFileSync(path.join(dir, "w.new"), "z");
    fs.renameSync(path.join(dir, "w.new"), path.join(dir, "w.bin"));
    expect(status()).toBe("changed");
    recordAgain();
    // the whole folder replaced by an identical copy is a change (another folder); the old one is kept aside so its
    // file ids cannot be handed out again
    const aside = path.join(root, "models", "ear-old");
    fs.renameSync(dir, aside);
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    fs.copyFileSync(path.join(aside, "w.bin"), path.join(dir, "w.bin"));
    expect(status()).toBe("changed");
    // a file where a folder was recorded is a change, and a gone folder is missing
    fs.rmSync(dir, { recursive: true });
    fs.writeFileSync(dir, "now a file");
    expect(status()).toBe("changed");
    fs.rmSync(dir);
    expect(status()).toBe("missing");
  });

  it("keeps judging a file, and a folder entry recorded before contents were, by its write time", () => {
    pcIs("pc-a");
    const file = path.join(root, "models", "m.gguf");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x");
    ledger.recordInventory("model:m", { kind: "model", path: file }, opts());
    expect(ledger.readInventory(opts()).entries["model:m"].contents).toBeUndefined();
    expect(ledger.inventoryStatus("model:m", opts())).toBe("ok");
    const later = new Date(Date.now() + 90_000);
    fs.utimesSync(file, later, later);
    expect(ledger.inventoryStatus("model:m", opts())).toBe("changed");
    // an older record of a folder (no contents) is judged as before: a moved time is a change, so the step runs again
    const dir = path.join(root, "models", "old");
    fs.mkdirSync(dir, { recursive: true });
    const inventoryFile = path.join(root, "runtime", "install-inventory.json");
    const raw = JSON.parse(fs.readFileSync(inventoryFile, "utf8"));
    raw.entries["model:old"] = { kind: "model", path: dir, mtimeMs: fs.statSync(dir).mtimeMs };
    fs.writeFileSync(inventoryFile, JSON.stringify(raw));
    expect(ledger.inventoryStatus("model:old", opts())).toBe("ok");
    fs.utimesSync(dir, later, later);
    expect(ledger.inventoryStatus("model:old", opts())).toBe("changed");
  });

  it("an unknown stage never replaces the clock: only positive evidence does", () => {
    pcIs("pc-a");
    expect(ledger.stageIntact(["nothing-recorded"], opts())).toBe(false);
  });

  it("after a repair only the touched items are checked again", async () => {
    pcIs("pc-a");
    for (const id of ["a", "b", "c"]) {
      ledger.setItem(id, { state: "verified", stage: "toolkit" }, opts());
      ledger.recordInventory(id, { kind: "tool", version: "1", path: root }, opts());
    }
    expect(ledger.touch(["b"], opts())).toEqual(["b"]);
    const asked: string[] = [];
    const out = await ledger.reprobe(
      async (id: string) => (asked.push(id), { ok: true, version: "2", path: root }),
      opts(),
    );
    expect(asked).toEqual(["b"]);
    expect(out).toEqual({ probed: ["b"], failed: [] });
    expect(ledger.readLedger(opts()).items.b).toMatchObject({ state: "verified", version: "2" });
    // Nothing is left to check: a second pass probes nothing.
    expect((await ledger.reprobe(async () => ({ ok: true }), opts())).probed).toEqual([]);
  });

  it("a repair on a changed PC never rebinds the old PC's ledger and inventory to this one (R1)", () => {
    pcIs("pc-a");
    for (const id of ["a", "b"]) {
      ledger.setItem(id, { state: "verified", stage: "toolkit" }, opts());
      ledger.recordInventory(id, { kind: "tool", version: "1", path: root }, opts());
    }
    expect(ledger.isVerified("a", opts())).toBe(true);
    pcIs("pc-b"); // the owner changed the RAM or the card: another identity
    expect(ledger.touch(["x"], opts())).toEqual(["x"]);
    const after = ledger.readLedger(opts());
    expect(after.pc).toBe("pc-b");
    expect(after.stale).toBe(false);
    expect(Object.keys(after.items)).toEqual(["x"]);
    expect(ledger.isVerified("a", opts())).toBe(false);
    expect(Object.keys(ledger.readInventory(opts()).entries)).toEqual([]);
  });

  it("a probe that finds nothing records a failure with its reason", async () => {
    pcIs("pc-a");
    ledger.setItem("t", { state: "planned", stage: "toolkit" }, opts());
    const out = await ledger.reprobe(async () => ({ ok: false, reason: "not on PATH" }), opts());
    expect(out.failed).toEqual(["t"]);
    expect(ledger.readLedger(opts()).items.t).toMatchObject({
      state: "failed",
      reason: "not on PATH",
    });
  });
});

describe("recorded rows and decisions are bound to the PC", () => {
  it("a changed PC identity invalidates the declined tools", () => {
    pcIs("pc-a");
    ledger.writeDecisions(root, [{ id: "CUDA Toolkit", reason: "no NVIDIA card" }]);
    expect(ledger.readDecisions(root).map((row: { id: string }) => row.id)).toEqual([
      "CUDA Toolkit",
    ]);
    pcIs("pc-b");
    expect(ledger.readDecisions(root)).toEqual([]);
    // An older file with no PC at all is not trusted either once this PC has an identity.
    fs.writeFileSync(
      path.join(root, "runtime", "toolkit-decisions.json"),
      JSON.stringify({ schema: 1, decisions: [{ id: "X" }] }),
    );
    expect(ledger.readDecisions(root)).toEqual([]);
  });

  it("the environment record is usable on this PC until something is installed or moved", () => {
    pcIs("pc-a");
    const at = new Date(Date.now() - 60_000).toISOString();
    const record = { schema: 1, pc: "pc-a", at, rows: [{ id: "node", ok: true }] };
    expect(ledger.envRecordUsable(record, opts())).toBe(true);
    expect(ledger.envRecordUsable({ ...record, pc: "pc-other" }, opts())).toBe(false);
    ledger.setItem("x", { state: "installed" }, opts());
    expect(ledger.envRecordUsable(record, opts())).toBe(false);
    expect(
      ledger.envRecordUsable({ ...record, at: new Date(Date.now() + 1000).toISOString() }, opts()),
    ).toBe(true);
  });

  it("Doctor reads the recorded rows in a new run (no run id, no 30 minute rule) while the PC is unchanged", () => {
    pcIs("pc-a");
    const write = (pc: string, at: string) =>
      fs.writeFileSync(
        path.join(root, "runtime", "env-check.json"),
        JSON.stringify({ schema: 1, runId: "setup-old", pc, at, rows: [{ id: "node", ok: true }] }),
      );
    write("pc-a", new Date(Date.now() - 3 * 3_600_000).toISOString());
    expect(doctor.recordedEnvironment({}, { root })).toEqual([{ id: "node", ok: true }]);
    expect(doctor.recordedEnvironment({ FRIDAY_RUN_ID: "doctor-new1" }, { root })).toEqual([
      { id: "node", ok: true },
    ]);
    write("pc-b", new Date().toISOString());
    expect(doctor.recordedEnvironment({}, { root })).toBeNull();
  });
});

describe("a stage records its rows in the ledger", () => {
  it("settle writes verified, failed and skipped items and the folder a model left", () => {
    pcIs("pc-a");
    const dir = path.join(root, "models", "m");
    fs.mkdirSync(dir, { recursive: true });
    const st = prefetch.phaseStamps(root, {
      env: {},
      stamps: { now: Date.now() },
      presence: async () => ({ ok: true, count: 1 }),
    });
    st.settle("voice-models", [
      { id: "ear", ok: true, downloaded: true, job: { dir } },
      { id: "mouth", ok: false, error: "403 from the host" },
      { id: "big", ok: true, skipped: true, reason: "needs more memory" },
    ]);
    const items = ledger.readLedger(opts()).items;
    expect(items["voice-models:ear"]).toMatchObject({ state: "verified", stage: "voice-models" });
    expect(items["voice-models:mouth"]).toMatchObject({
      state: "failed",
      reason: "403 from the host",
    });
    expect(items["voice-models:big"]).toMatchObject({
      state: "skipped",
      reason: "needs more memory",
    });
    expect(ledger.inventoryStatus("voice-models:ear", opts())).toBe("ok");
  });

  it("a deleted model makes the phase run again even with a fresh stamp", async () => {
    pcIs("pc-a");
    const dir = path.join(root, "models", "m");
    fs.mkdirSync(dir, { recursive: true });
    const st = prefetch.phaseStamps(root, {
      env: {},
      stamps: { now: Date.now() },
      presence: async () => ({ ok: true, count: 1 }),
    });
    st.settle("voice-models", [{ id: "ear", ok: true, downloaded: true, job: { dir } }]);
    expect(await st.fresh("voice-models")).not.toBe("");
    fs.rmSync(dir, { recursive: true });
    expect(await st.fresh("voice-models")).toBe("");
  });
});

describe("Doctor trusts a stamp by the ledger, not by a clock", () => {
  const steps = (counter: { n: number }) => [
    {
      name: "voice models",
      stamp: "voice-models",
      phases: ["voice-models"],
      run: () => (counter.n++, { status: 0 }),
    },
  ];
  const stamps = (windows: number[]) => ({
    fresh: (_name: string, window: number) => (
      windows.push(window),
      { at: Date.now(), minutes: 120, by: "setup" }
    ),
    record: () => true,
    clear: () => true,
    line: () => "verified",
  });

  it("an intact stage keeps its stamp past the 15 minute window; an unknown stage keeps the window", async () => {
    pcIs("pc-a");
    const dir = path.join(root, "models", "m");
    fs.mkdirSync(dir, { recursive: true });
    ledger.setItem("voice-models:ear", { state: "verified", stage: "voice-models" }, opts());
    ledger.recordInventory("voice-models:ear", { kind: "model", path: dir }, opts());
    const counter = { n: 0 };
    const windows: number[] = [];
    const deps = { platform: "linux", probe: async () => [], root, stamps: stamps(windows) };
    await doctor.runDoctor(steps(counter), () => undefined, {}, deps);
    expect(windows[0]).toBe(Number.MAX_SAFE_INTEGER);

    fs.rmSync(dir, { recursive: true });
    await doctor.runDoctor(steps(counter), () => undefined, {}, deps);
    expect(windows[1]).toBe(stamp.DEFAULT_MINUTES);
  });
});

describe("the build continues from a failed or interrupted setup", () => {
  const RUN = "build-20261206000000-77";
  const home = () => root;
  function build(setupState: "failed" | "running" | "done", caller: "cmd" | "npm") {
    const logs: string[] = [];
    const order: string[] = [];
    const env: Record<string, string> = { FRIDAY_RUN_ID: RUN };
    runState.begin({ by: "build", runId: RUN, root: home(), env });
    runState.mark(
      "setup",
      { state: setupState, exit: setupState === "done" ? 0 : 1 },
      { root: home(), runId: RUN },
    );
    runState.mark("doctor", { state: "done", mode: "once" }, { root: home(), runId: RUN });
    pipeline.prepareEnvironment({ caller, offline: false }, "/repo", {
      env,
      platform: "win32",
      stateRoot: home(),
      stamps: null,
      nodeModulesCurrent: () => true,
      log: (line: string) => logs.push(line),
      ensureToolchain: () => order.push("toolchain"),
      npmCi: () => order.push("npm ci"),
      printPlan: () => order.push("plan"),
      runSetup: () => (order.push("setup"), 0),
      runNode: (script: string) => (order.push(script), { notice: false }),
    });
    return { logs, order };
  }

  it("a failed setup is not finished: the npm build runs it again and says what is still open", () => {
    pcIs("pc-a");
    ledger.setItem("tool:CMake", { state: "failed", stage: "toolkit", reason: "offline" }, opts());
    ledger.setItem("tool:Git", { state: "verified", stage: "toolkit" }, opts());
    const { logs, order } = build("failed", "npm");
    expect(order).toContain("setup");
    expect(logs.join("\n")).not.toContain("nothing repeats");
    expect(logs.join("\n")).toMatch(
      /setup ended with errors; 1 of 2 planned items are not verified yet \(1 failed, 0 waiting for a restart\) and are continued from the ledger/,
    );
  });

  it("an interrupted setup (still running) continues, and one that finished repeats nothing", () => {
    pcIs("pc-a");
    ledger.setItem("tool:CMake", { state: "reboot-required", stage: "toolkit" }, opts());
    const open = build("running", "npm");
    expect(open.order).toContain("setup");
    expect(open.logs.join("\n")).toMatch(/setup did not finish; 1 of 1 planned items/);
    fs.rmSync(path.join(root, "runtime"), { recursive: true, force: true });
    const done = build("done", "npm");
    expect(done.order).not.toContain("setup");
    expect(done.logs.join("\n")).toContain("nothing repeats");
  });

  it("the cmd build never runs a second setup after a failed one and names how it ended", () => {
    pcIs("pc-a");
    const { logs, order } = build("failed", "cmd");
    expect(order).not.toContain("setup");
    expect(logs.join(" ").replace(/\s+/g, " ")).toContain(
      "setup ended as failed in this run, so it is not run a second time",
    );
  });
});

describe("the plan record names the disk it was sized against", () => {
  it("records the drive and the free space of the plan's PC facts", () => {
    const record = prefetch.writePlanRecord(
      root,
      { pc: { ramGb: 32, diskFreeGb: 123.46 }, chat: {}, packages: {}, voice: {} },
      { env: {}, stamp: "s" },
    );
    {
      expect(record.disk.freeGb).toBe(123.5);
      expect(typeof record.disk.drive).toBe("string");
    }
  });
});
