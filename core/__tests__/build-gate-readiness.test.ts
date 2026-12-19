/**
 * The build reads the readiness that setup and Doctor recorded for this PC before it runs either: ready -> neither,
 * setup done but a required item open -> Doctor once and never setup again, nothing recorded -> both. The closing says the
 * first error, the exact installer and portable EXE paths and READY TO INSTALL FRIDAY. No network, no Windows.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const gate = require("../../scripts/build-gate.cjs");
const readiness = require("../../scripts/setup-readiness.cjs");
const pipeline = require("../../scripts/build-pipeline.cjs");
const runState = require("../../scripts/run-state.cjs");
const npmNewest = require("../../scripts/npm-newest.cjs");

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (name: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), `friday-${name}-`));
  made.push(dir);
  return dir;
};
function world() {
  const home = temp("gate-home");
  // The record names the repository's own package files, so a ready verdict is read against this repository.
  const project = path.resolve(__dirname, "..", "..");
  return { home, project };
}
const assessment = (blockers: { id: string; label: string }[], later = 0) => ({
  state: blockers.length ? "not-ready" : later ? "ready-with-later-items" : "ready",
  ready: !blockers.length,
  stoppedAt: 0,
  failure: "",
  blockers: blockers.map((b) => ({
    ...b,
    why: "",
    next: "install it by hand",
    stage: 3,
    unreached: false,
  })),
  later,
  laterLabels: [],
});

describe("build-gate: which parts run", () => {
  it("nothing recorded for this PC runs setup, then doctor", () => {
    const { home, project } = world();
    expect(gate.decide({ root: home, project, env: {} })).toMatchObject({ state: "setup" });
    expect(gate.CODES.setup).toBe(20);
  });

  it("a ready record skips setup AND doctor, later items included", () => {
    const { home, project } = world();
    readiness.persist(assessment([], 3), { root: home, by: "setup" });
    const verdict = gate.decide({ root: home, project, env: {}, exists: () => true });
    expect(verdict.state).toBe("ready");
    expect(verdict.reason).toMatch(/neither runs again/);
    expect(gate.CODES.ready).toBe(0);
  });

  it("a record with a required item open runs doctor once, never setup", () => {
    const { home, project } = world();
    readiness.persist(assessment([{ id: "exe-packs", label: "Packs for the EXE" }]), {
      root: home,
      by: "setup",
    });
    const verdict = gate.decide({ root: home, project, env: {} });
    expect(verdict.state).toBe("doctor");
    expect(verdict.reason).toContain("Packs for the EXE");
    expect(gate.CODES.doctor).toBe(10);
  });

  it("a doctor verdict that is ready means neither repeats", () => {
    const { home, project } = world();
    readiness.persist(assessment([{ id: "a", label: "A" }]), { root: home, by: "setup" });
    readiness.persist(assessment([]), { root: home, by: "doctor" });
    expect(gate.decide({ root: home, project, env: {}, exists: () => true }).state).toBe("ready");
  });

  it("a ready record does not cover a required item recorded open after it: Doctor runs once", () => {
    const { home, project } = world();
    const notices = require("../../scripts/setup-notices.cjs");
    readiness.persist(assessment([]), {
      root: home,
      by: "doctor",
      now: "2026-12-15T09:00:00.000Z",
    });
    const llama = {
      id: "llamacpp-runtime",
      kind: "runtime",
      label: "Local engine: llama.cpp (llama-server)",
      reason: "no llama.cpp build starts after the update",
      state: "failed",
      required: true,
      stage: 6,
    };
    // Recorded before the verdict: the verdict weighed it, the record stands.
    notices.recordNotice(llama, { root: home, print: false, now: "2026-12-15T08:00:00.000Z" });
    expect(gate.decide({ root: home, project, env: {}, exists: () => true }).state).toBe("ready");
    // A later item (FRIDAY installs it later) recorded after the verdict never sends the build to Doctor.
    notices.recordNotice(
      { id: "model:extra", kind: "model", label: "Extra model", reason: "x", required: false },
      { root: home, print: false, now: "2026-12-15T10:00:00.000Z" },
    );
    expect(gate.decide({ root: home, project, env: {}, exists: () => true }).state).toBe("ready");
    // The runner update run on its own records the required notice after the verdict.
    notices.recordNotice(llama, { root: home, print: false, now: "2026-12-15T10:30:00.000Z" });
    const verdict = gate.decide({ root: home, project, env: {}, exists: () => true });
    expect(verdict.state).toBe("doctor");
    expect(verdict.reason).toBe(
      "Local engine: llama.cpp (llama-server) was recorded open after the last verdict; Doctor runs once",
    );
    // The notice reader is injectable and a reader that fails opens nothing.
    expect(
      gate.decide({
        root: home,
        project,
        env: {},
        exists: () => true,
        readNotices: () => {
          throw new Error("unreadable");
        },
      }).state,
    ).toBe("ready");
  });

  it("says when the PC was verified in this PC's own clock, not in UTC", () => {
    const { home, project } = world();
    readiness.persist(assessment([]), {
      root: home,
      by: "doctor",
      now: "2026-12-15T09:12:00.000Z",
    });
    const reason = gate.decide({ root: home, project, env: {}, exists: () => true })
      .reason as string;
    const at = new Date("2026-12-15T09:12:00.000Z");
    const two = (n: number) => String(n).padStart(2, "0");
    const local = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
    expect(reason).toContain(`(${local})`);
  });

  it("changed dependency files or a missing node_modules send it to doctor once", () => {
    const { home, project } = world();
    readiness.persist(assessment([]), { root: home, by: "setup" });
    expect(readiness.readRecord({ root: home }).pkg).toBe(npmNewest.fingerprint(project));
    const other = temp("gate-project");
    writeFileSync(path.join(other, "package.json"), '{"name":"changed"}');
    // Nothing required is open, only the packages differ: the build refreshes them itself and Doctor does not run.
    expect(gate.decide({ root: home, project: other, env: {}, exists: () => true })).toMatchObject({
      state: "refresh",
      reason: expect.stringContaining("changed"),
    });
    expect(gate.CODES.refresh).toBe(15);
    expect(gate.decide({ root: home, project: other, env: {}, exists: () => false })).toMatchObject(
      { state: "doctor", reason: expect.stringContaining("changed") },
    );
    const missing = gate.decide({ root: home, project, env: {}, exists: () => false });
    expect(missing.state).toBe("doctor");
    expect(missing.reason).toContain("node_modules");
  });

  it("after an update re-records the packages, a moved Python series or Electron pin still reaches the gate", () => {
    const { home, project } = world();
    readiness.persist(assessment([]), { root: home, by: "setup" });
    const file = path.join(home, "runtime", "readiness.json");
    const old = JSON.parse(readFileSync(file, "utf8"));
    // An older verdict: other package files, an older Python series and Electron pin (what update:root left behind).
    writeFileSync(
      file,
      JSON.stringify({
        ...old,
        pkg: "stale",
        inputs: { ...old.inputs, python: "older-series", electron: "0.0.1" },
      }),
    );
    expect(readiness.rerecordPackages({ root: home, project, installState: () => "match" })).toBe(
      true,
    );
    expect(readiness.readRecord({ root: home }).pkg).toBe(npmNewest.fingerprint(project));
    const verdict = gate.decide({ root: home, project, env: {}, exists: () => true });
    expect(verdict.state).toBe("refresh");
    expect(verdict.reason).toContain("Python series");
    expect(verdict.reason).toContain("Electron pin");
    expect(verdict.reason).toContain("Doctor does not run");
    // The refresh is one-shot: recording the verdict again makes the next build ready.
    readiness.persist(assessment([]), { root: home, by: "build" });
    expect(gate.decide({ root: home, project, env: {}, exists: () => true }).state).toBe("ready");
  });

  it("FRIDAY_REDO_SETUP=1 asks for the full setup", () => {
    const { home, project } = world();
    readiness.persist(assessment([]), { root: home, by: "setup" });
    expect(gate.decide({ root: home, project, env: { FRIDAY_REDO_SETUP: "1" } }).state).toBe(
      "setup",
    );
  });

  it("setup ran but left no verdict: doctor once, not a second setup", () => {
    const { home, project } = world();
    mkdirSync(path.join(home, "runtime"), { recursive: true });
    writeFileSync(path.join(home, "runtime", "setup-ledger.json"), "{}");
    expect(gate.decide({ root: home, project, env: {} }).state).toBe("doctor");
  });

  it("--final stops with NOT READY FOR BUILD and the fix of each item, and passes a ready record", () => {
    const { home } = world();
    expect(gate.finalCheck({ root: home }).ok).toBe(true);
    readiness.persist(assessment([{ id: "gpu-libs", label: "GPU libraries" }], 2), {
      root: home,
      by: "doctor",
    });
    const result = gate.finalCheck({ root: home });
    expect(result.ok).toBe(false);
    const text = result.lines.join("\n");
    expect(text).toContain("NOT READY FOR BUILD");
    expect(text).toContain("Fix: GPU libraries: install it by hand");
    expect(text).not.toContain("READY TO BUILD");
    readiness.persist(assessment([], 2), { root: home, by: "doctor" });
    expect(gate.finalCheck({ root: home }).ok).toBe(true);
  });
});

describe("prepareEnvironment follows the gate", () => {
  function run(verdict: { state: string; reason: string }, extra = {}) {
    const root = temp("gate-state");
    const order: string[] = [];
    const logs: string[] = [];
    const env: Record<string, string> = { FRIDAY_RUN_ID: "build-20261207000000-1" };
    const detail = pipeline.prepareEnvironment({ caller: "npm", offline: false }, "/repo", {
      env,
      platform: "win32",
      stateRoot: root,
      stamps: null,
      gate: () => verdict,
      nodeModulesCurrent: () => true,
      log: (line: string) => logs.push(line),
      ensureToolchain: () => order.push("toolchain"),
      npmCi: () => order.push("npm ci"),
      printPlan: () => order.push("plan"),
      runSetup: () => (order.push("setup"), 0),
      runNode: (script: string, args: string[]) => (
        order.push(`${script} ${args.join(" ")}`.trim()),
        { notice: false }
      ),
      ...extra,
    });
    return { order, logs, detail, root, env };
  }

  it("ready: no setup, no doctor, only the engines gate and the read-only lockfile check", () => {
    const { order, detail, root, env } = run({ state: "ready", reason: "setup already verified" });
    expect(order).toEqual(["scripts/check-engines.cjs", "scripts/npm-newest.cjs"]);
    expect(detail).toMatch(/not repeated/);
    expect(runState.ran("setup", { root, runId: env["FRIDAY_RUN_ID"] })).toMatchObject({
      skipped: true,
    });
  });

  it("ready: the lockfile lag is reported read-only, never written, and after the engines gate", () => {
    const seen: { script: string; env: Record<string, string> | undefined }[] = [];
    const call = (platform: string, env: Record<string, string>, caller = "npm") => {
      seen.length = 0;
      pipeline.prepareEnvironment({ caller, offline: false }, "/repo", {
        env: { FRIDAY_RUN_ID: "build-20261207000000-9", ...env },
        platform,
        stateRoot: temp("gate-state"),
        stamps: null,
        gate: () => ({ state: "ready", reason: "setup already verified" }),
        log: () => undefined,
        runNode: (
          script: string,
          _args: string[],
          _root: string,
          deps?: { childEnv?: Record<string, string> },
        ) => (seen.push({ script, env: deps && deps.childEnv }), { notice: false }),
      });
      return seen.filter((row) => row.script === "scripts/npm-newest.cjs");
    };
    const rows = call("win32", {});
    expect(rows).toHaveLength(1);
    expect(rows[0]!.env).toMatchObject({ FRIDAY_LOCK_READONLY: "1" });
    expect(rows[0]!.env!["FRIDAY_RUN_BY"]).not.toBe("setup");
    // After the engines gate, never before it.
    expect(seen.map((row) => row.script)).toEqual([
      "scripts/check-engines.cjs",
      "scripts/npm-newest.cjs",
    ]);
  });

  it("not ready: doctor once and no setup", () => {
    const { order } = run({ state: "doctor", reason: "1 required item is open" });
    expect(order).not.toContain("setup");
    expect(order.filter((step) => step.startsWith("scripts/doctor.cjs"))).toEqual([
      "scripts/doctor.cjs --once",
    ]);
  });

  it("nothing recorded: setup and doctor as before", () => {
    const { order } = run({ state: "setup", reason: "no setup is recorded" });
    expect(order).toContain("setup");
    expect(order.filter((step) => step.startsWith("scripts/doctor.cjs"))).toHaveLength(1);
  });

  it("the cmd's answer (FRIDAY_SKIP_SETUP and FRIDAY_SKIP_DOCTOR) is honoured without asking again", () => {
    const root = temp("gate-state");
    const order: string[] = [];
    pipeline.prepareEnvironment({ caller: "cmd", offline: false }, "/repo", {
      env: {
        FRIDAY_RUN_ID: "build-1",
        FRIDAY_SKIP_SETUP: "1",
        FRIDAY_SKIP_DOCTOR: "1",
      },
      platform: "win32",
      stateRoot: root,
      stamps: null,
      gate: () => {
        throw new Error("the cmd already asked");
      },
      log: () => undefined,
      runSetup: () => (order.push("setup"), 0),
      runNode: (script: string) => (order.push(script), { notice: false }),
    });
    expect(order).toEqual(["scripts/check-engines.cjs", "scripts/npm-newest.cjs"]);
  });
});

describe("the closing of the build", () => {
  const root = path.join(path.sep, "repo");
  const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
  const deps = { env: { FRIDAY_COLUMNS: "80" }, hash: () => "ab".repeat(32), dirSize: () => 1 };
  const files = {
    readdirSync: () => ["FRIDAY-Setup-1.2.5.8.exe", "FRIDAY-Portable-1.2.5.8.exe"],
    statSync: () => ({ size: 1048576 }),
    existsSync: () => false,
  };
  const phases = [{ name: "prepare-environment", status: "ok", detail: "ready" }];
  const flat = (lines: string[]) => lines.join(" ").replace(/\s+/g, " ");

  it("success names the exact installer and portable paths, how to install, and READY TO INSTALL FRIDAY last", () => {
    const lines = pipeline.readySummary(
      whole,
      { ok: true, phases, notices: [] },
      root,
      files,
      deps,
    );
    const text = flat(lines);
    expect(text).toContain(path.resolve(root, "release", "FRIDAY-Setup-1.2.5.8.exe"));
    expect(text).toContain(path.resolve(root, "release", "FRIDAY-Portable-1.2.5.8.exe"));
    expect(text).toMatch(/Next, choose the SAME FRIDAY folder, Install/);
    expect(text).not.toMatch(/Next, choose a folder, Install/);
    expect(text).toContain("Your data stays in your FRIDAY folder.");
    expect(lines.filter((line: string) => line === "READY TO INSTALL FRIDAY")).toHaveLength(1);
    expect(lines[lines.length - 2]).toBe("READY TO INSTALL FRIDAY");
    expect(text).toContain("PASS");
  });

  it("no installer file means no READY TO INSTALL FRIDAY", () => {
    const none = { ...files, readdirSync: () => [] };
    const lines = pipeline.readySummary(whole, { ok: true, phases, notices: [] }, root, none, deps);
    expect(lines).not.toContain("READY TO INSTALL FRIDAY");
  });

  it("a failure repeats the first error with its phase and a next step that is not 'run doctor again'", () => {
    const lines = pipeline.readySummary(
      whole,
      {
        ok: false,
        phases: [
          { name: "prepare-environment", status: "ok", detail: "ready" },
          {
            name: "stage-toolchain",
            status: "failed",
            detail: "ggml-base: no source answered\nmore",
          },
        ],
        notices: [],
      },
      root,
      files,
      deps,
    );
    const text = flat(lines);
    expect(text).toContain("FRIDAY BUILD FAILED");
    expect(text).toContain("First error: Toolchain packs: ggml-base: no source answered");
    expect(text).toMatch(/Next: a pack named above/);
    expect(text).not.toContain("READY TO INSTALL");
    expect(text).not.toMatch(/npm run doctor/);
  });

  it("a required item still open ends with NOT READY FOR BUILD and the NEXT column", () => {
    const lines = pipeline.readySummary(
      whole,
      {
        ok: false,
        phases: [
          {
            name: "prepare-environment",
            status: "failed",
            detail: "NOT READY FOR BUILD: Packs for the EXE",
          },
        ],
        notices: [],
      },
      root,
      files,
      deps,
    );
    const text = flat(lines);
    expect(text).toContain("NOT READY FOR BUILD - a required item is open");
    expect(text).toContain(
      "First error: PC, setup and doctor: NOT READY FOR BUILD: Packs for the EXE",
    );
    expect(text).toContain("the NEXT column");
    expect(text).not.toContain("FRIDAY BUILD READY");
  });
});

describe("a record Doctor itself wrote with a required item open", () => {
  it("stops the build with NOT READY (exit 30) and does not run Doctor a second time", () => {
    const gate = require("../../scripts/build-gate.cjs") as {
      decide: (o: Record<string, unknown>) => { state: string };
      CODES: Record<string, number>;
    };
    const record = { ready: false, by: "doctor", blockers: [{ id: "x", label: "GPU libraries" }] };
    const base = {
      root: "/r",
      project: "/p",
      readiness: { readRecord: () => record },
      ledger: { readLedger: () => ({ items: {} }) },
    };
    expect(gate.decide({ ...base, exists: () => true }).state).toBe("notReady");
    expect(gate.CODES["notReady"]).toBe(30);
    expect(
      gate.decide({
        ...base,
        readiness: { readRecord: () => ({ ...record, by: "setup" }) },
        exists: () => true,
      }).state,
    ).toBe("doctor");
  });
});

describe("the closing the build prints when it refuses without a listing above", () => {
  it("says each fix is below, never 'listed above', and keeps one Fix line per blocker with its command", () => {
    const gate = require("../../scripts/build-gate.cjs") as {
      finalCheck: (o: Record<string, unknown>) => { ok: boolean; lines: string[] };
    };
    const record = {
      ready: false,
      by: "doctor",
      blockers: [
        {
          id: "pip-check",
          label: "Python packages consistent (pip check)",
          next: "python -m pip install nvidia-cuda-nvrtc-cu12",
        },
      ],
    };
    const out = gate.finalCheck({
      root: "/r",
      readiness: { ...require("../../scripts/setup-readiness.cjs"), readRecord: () => record },
    });
    expect(out.ok).toBe(false);
    const verdict = out.lines.find((line) => line.startsWith("NOT READY FOR BUILD")) || "";
    expect(verdict).toContain("1 required item open (each with its fix below)");
    expect(verdict).not.toContain("listed above");
    expect(
      out.lines.some((line) =>
        line.startsWith("Fix: Python packages consistent (pip check): python -m pip install"),
      ),
    ).toBe(true);
  });
});

describe("build 3/13 names the packs and the Python wheels it staged, with their size added up", () => {
  it("the stage-toolchain phase text counts the wheelhouse beside the packs and asks the build-phase pass", async () => {
    const stage = require("../../scripts/stage-toolchain.cjs");
    const original = stage.beforePack;
    const asked: unknown[] = [];
    const saved = process.env["FRIDAY_SKIP_TOOLCHAIN_STAGE"];
    delete process.env["FRIDAY_SKIP_TOOLCHAIN_STAGE"];
    stage.beforePack = async (options: unknown) => {
      asked.push(options);
      return {
        staged: new Array(5).fill({ bytes: 1 }),
        sum: 212_600_000,
        wheelhouse: { wheels: 74, bytes: 212_600_000 },
      };
    };
    try {
      const detail = await pipeline.runPhase("stage-toolchain", {}, temp("stage-phase"));
      expect(detail).toBe("staged 5 packs and 74 Python wheels (425.2 MB)");
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({ buildPhase: true });
      stage.beforePack = async () => ({
        staged: new Array(5).fill({}),
        sum: 212_600_000,
        wheelhouse: null,
      });
      expect(await pipeline.runPhase("stage-toolchain", {}, temp("stage-phase"))).toBe(
        "staged 5 packs (212.6 MB)",
      );
    } finally {
      stage.beforePack = original;
      if (saved === undefined) delete process.env["FRIDAY_SKIP_TOOLCHAIN_STAGE"];
      else process.env["FRIDAY_SKIP_TOOLCHAIN_STAGE"] = saved;
    }
  });
});
