/**
 * Doctor really repairs (scripts/doctor-fix.cjs, scripts/doctor.cjs, scripts/step-reason.cjs): the cause of a crashed child
 * is its first error line (never Node's closing `Node.js v26` line), a repair is a ladder of different ways that stops at
 * the first that works and never repeats a way used in the same run, a required item that is still broken stays STILL
 * BROKEN (never a quiet NOTICE), the re-check cannot hide its own crash, the PATH is read again after every attempt, and
 * what is left for the owner is never "run Doctor or setup again". Windows paths are unverified on Windows: every process
 * is injected, so no test starts an installer.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);

type Row = Record<string, unknown>;
type Attempt = { label: string; result: string; why: string };
type Ledger = {
  actions: Record<string, { attempts: Attempt[]; result: string }>;
  rows: Array<{ id: string; state: string; blocker: boolean; why: string; next: string }>;
};
const engine = require_("../../scripts/doctor-fix.cjs") as {
  CATALOGUE: Array<{
    id: string;
    rungs: (ctx: Row, rows: Row[]) => Array<{ label: string; env?: Record<string, string> }>;
  }>;
  runFixes: (rows: Row[], ctx: Row, deps: Row) => Promise<Ledger>;
  closingTable: (ledger: Ledger, o: Row) => string;
  blockersLeft: (ledger: Ledger) => number;
  firstCause: (text: string) => string;
  isCircular: (line: string) => boolean;
  afterAttemptNext: (def: unknown, ctx: Row, rows: Row[], row: Row, tried?: string[]) => string;
  defaultSpawn: (
    cmd: string,
    args: string[],
    opts?: Row,
  ) => Promise<{ status: number; stderrTail: string }>;
};
const reason = require_("../../scripts/step-reason.cjs") as {
  firstCause: (text: string) => string;
  stepReasonEnv: (file: string, env?: Row) => Record<string, string>;
};
const doctor = require_("../../scripts/doctor.cjs") as {
  runDoctor: (steps: Row[], log: (l: string) => void, env: Row, deps: Row) => Promise<Row>;
  parseProbe: (result: Row) => { ok: boolean; reason?: string };
  recordedEnvironment: (env: Row, o: Row) => unknown;
};

const STACK = [
  "/repo/scripts/setup-python.cjs:2417",
  "    const x = cardMemo;",
  "              ^",
  "",
  "ReferenceError: Cannot access 'cardMemo' before initialization",
  "    at pinnedGpuOrtLines (/repo/scripts/setup-python.cjs:2417:3)",
  "    at Object.<anonymous> (/repo/scripts/setup-python.cjs:3000:1)",
  "",
  "Node.js v26.14.0",
].join("\n");

const mkRow = (id: string, phase: string, extra: Row = {}): Row => ({
  id,
  name: id,
  group: null,
  phase,
  required: true,
  blocker: false,
  ok: false,
  intentional: false,
  skipped: null,
  found: "missing",
  want: "installed",
  fix: null,
  owner: false,
  setupStep: null,
  ...extra,
});

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-ladder-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function harness(options: { okAfterCall?: number; probeThrows?: string; refresh?: boolean } = {}) {
  let calls = 0;
  const envs: Array<Record<string, string>> = [];
  const logs: string[] = [];
  const spawn = vi.fn(
    async (_cmd: string, _args: string[], opts: { env: Record<string, string> }) => {
      calls += 1;
      envs.push(opts.env);
      const win = options.okAfterCall !== undefined && calls >= options.okAfterCall;
      return { status: win ? 0 : 1, stderrTail: win ? "" : STACK };
    },
  );
  const probe = vi.fn(async (ids: string[]) => {
    if (options.probeThrows) throw new Error(options.probeThrows);
    const fixed = options.okAfterCall !== undefined && calls >= options.okAfterCall;
    return ids.map((id) => mkRow(id, "gpu-libs", { ok: fixed, found: fixed ? "13.0" : "missing" }));
  });
  const deps = {
    spawn,
    probe,
    log: (line: string) => logs.push(line),
    recordNotice: () => {},
    clearStamp: () => {},
    readNotices: () => [],
    runStartedAt: () => 0,
    refreshPath: () => options.refresh === true,
  };
  return { deps, spawn, envs, logs };
}
const ctx = (extra: Row = {}) => ({
  runId: "build-ladder-1",
  platform: "win32",
  env: { PATH: "stale" },
  root,
  repo: root,
  ...extra,
});

describe("the cause of a crashed child (DR-1)", () => {
  it("is the first error line, never Node's closing line, and says it crashed", () => {
    expect(reason.firstCause(STACK)).toBe(
      "crashed: ReferenceError: Cannot access 'cardMemo' before initialization",
    );
    expect(engine.firstCause).toBe(reason.firstCause);
  });

  it("is the last real line of an ordinary failure and strips colour codes", () => {
    expect(reason.firstCause("npm warn old\nnpm ERR! network timeout at registry\n\n")).toBe(
      "npm ERR! network timeout at registry",
    );
    expect(
      reason.firstCause(
        `${String.fromCharCode(27)}[31m[FRIDAY] FAIL packs: no answer${String.fromCharCode(27)}[0m`,
      ),
    ).toBe("[FRIDAY] FAIL packs: no answer");
    expect(reason.firstCause("")).toBe("");
  });

  it("survives a long stderr: the engine keeps the first 1 KB and the last 3 KB of it", async () => {
    const script = `process.stderr.write("ReferenceError: early cause\\n" + "x".repeat(40000) + "\\nlate noise\\nNode.js v26.0.0\\n"); process.exit(1)`;
    const result = await engine.defaultSpawn(process.execPath, ["-e", script], {
      timeoutMs: 20000,
    });
    expect(result.status).toBe(1);
    expect(result.stderrTail.length).toBeLessThan(5000);
    expect(engine.firstCause(result.stderrTail)).toMatch(/ReferenceError: early cause/);
  });

  it("is what a failed repair shows as WHY, and what a crashed check-environment shows", async () => {
    const h = harness();
    const ledger = await engine.runFixes([mkRow("cuda-libs", "gpu-libs")], ctx(), h.deps);
    expect(ledger.rows[0]?.why).toBe(
      "crashed: ReferenceError: Cannot access 'cardMemo' before initialization",
    );
    expect(doctor.parseProbe({ stdout: "", stderr: STACK, status: 1 }).reason).toBe(
      "crashed: ReferenceError: Cannot access 'cardMemo' before initialization",
    );
  });
});

describe("the step reason preload (DR-10)", () => {
  const run = (code: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-reason-"));
    try {
      const script = path.join(dir, "step.cjs");
      const file = path.join(dir, "reason.txt");
      writeFileSync(script, code);
      const result = spawnSync(process.execPath, [script], {
        env: { ...process.env, ...reason.stepReasonEnv(file, process.env) },
        encoding: "utf8",
      });
      let said = "";
      try {
        said = readFileSync(file, "utf8");
      } catch {
        said = "";
      }
      return { status: result.status, said };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("writes the first error of an uncaught exception, whatever Node prints last", () => {
    const out = run("function f(){ return later; } f(); const later = 1;");
    expect(out.status).not.toBe(0);
    expect(out.said).toBe("crashed: ReferenceError: Cannot access 'later' before initialization");
  });

  it("writes the first error line of a script that prints its failure and exits 1", () => {
    const out = run("console.error('[FRIDAY] FAIL     packs: nothing answered'); process.exit(1);");
    expect(out.said).toBe("[FRIDAY] FAIL packs: nothing answered");
  });

  it("keeps the script's own line and writes nothing for a script that succeeds", () => {
    expect(run("process.exit(0)").said).toBe("");
    const own = run(
      "require('node:fs').writeFileSync(process.env.FRIDAY_STEP_REASON_FILE, 'no official source answered'); console.error('Error: other'); process.exit(1);",
    );
    expect(own.said).toBe("no official source answered");
  });

  it("watches the step only: a tool it started that failed is not the step's reason", () => {
    const out = run(
      "require('node:child_process').spawnSync(process.execPath,['-e','console.error(\"Error: inner tool failed\");process.exit(3)'],{stdio:'inherit'}); process.exit(0);",
    );
    expect(out.said).toBe("");
  });

  it("is wired into every Doctor step and into the packs step", () => {
    const src = readFileSync(path.resolve(__dirname, "../../scripts/doctor.cjs"), "utf8");
    expect(src).toContain("function reasonRun(");
    expect(src).toMatch(
      /function node\(script, args = \[\], label = "", \{ reason = true, hardMs = 0 \}/,
    );
  });
});

describe("the repair ladder (DR-4, DR-5)", () => {
  it("has different ways for the pip phases, the EXE packs, the toolkit, the toolchain and Electron", () => {
    for (const id of [
      "runtimes",
      "gpu-libs",
      "engines",
      "exe-packs",
      "toolkit",
      "toolchain",
      "electron",
    ]) {
      const def = engine.CATALOGUE.find((entry) => entry.id === id);
      const rungs = def ? def.rungs(ctx(), []) : [];
      expect(rungs.length, id).toBeGreaterThanOrEqual(2);
      expect(new Set(rungs.map((r) => r.label)).size, id).toBe(rungs.length);
      expect(
        rungs.slice(1).every((r) => r.env && Object.keys(r.env).length > 0),
        id,
      ).toBe(true);
    }
  });

  it("goes to the next way only while the item is still broken, and says it is trying another way", async () => {
    const h = harness({ okAfterCall: 2 });
    const ledger = await engine.runFixes([mkRow("cuda-libs", "gpu-libs")], ctx(), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(2);
    expect(h.logs.filter((l) => /trying another way/.test(l))).toHaveLength(1);
    expect(h.envs[1]?.["FRIDAY_PIP_ONLY"]).toBe("1");
    expect(h.envs[0]?.["FRIDAY_PIP_ONLY"]).toBeUndefined();
    expect(ledger.rows[0]?.state).toBe("FIXED");
    expect(ledger.actions["gpu-libs"]?.attempts.map((a) => a.result)).toEqual(["failed", "fixed"]);
  });

  it("a crash of every way is STILL BROKEN 1 (never a NOTICE) with every attempt on record", async () => {
    const h = harness();
    const ledger = await engine.runFixes([mkRow("cuda-libs", "gpu-libs")], ctx(), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(3);
    expect(ledger.actions["gpu-libs"]?.attempts).toHaveLength(3);
    expect(ledger.actions["gpu-libs"]?.attempts.every((a) => a.result === "failed")).toBe(true);
    expect(ledger.rows[0]).toMatchObject({ state: "STILL BROKEN", blocker: true });
    expect(engine.blockersLeft(ledger)).toBe(1);
    const table = engine.closingTable(ledger, { width: 100, optionalAsNotice: true });
    expect(table).toMatch(/^STILL BROKEN\s+cuda-libs/m);
    expect(table.split("\n").at(-1)).toBe("FIXED 0  STILL BROKEN 1  NOTICE 0  NEEDS YOU 0");
  });

  it("an item that is a later install is not a blocker and is no row of the closing table", async () => {
    const h = harness();
    const ledger = await engine.runFixes(
      [mkRow("voice:vad", "gpu-libs", { setupStep: 5 })],
      ctx(),
      h.deps,
    );
    expect(ledger.rows[0]?.blocker).toBe(false);
    // Doctor lists a later item apart (Later, in FRIDAY > Install Manager / Models): no row, no count in this table.
    const table = engine.closingTable(ledger, { width: 100, optionalAsNotice: true });
    expect(table).not.toContain("voice:vad");
    expect(table.split("\n").at(-1)).toBe("FIXED 0  STILL BROKEN 0  NOTICE 0  NEEDS YOU 0");
    expect(engine.blockersLeft(ledger)).toBe(0);
  });

  it("a second caller in the same run starts at the next way and never repeats the first", async () => {
    const first = harness();
    await engine.runFixes([mkRow("cuda-libs", "gpu-libs")], ctx({ maxRungs: 1 }), first.deps);
    const second = harness({ okAfterCall: 1 });
    const ledger = await engine.runFixes([mkRow("cuda-libs", "gpu-libs")], ctx(), second.deps);
    expect(second.envs[0]?.["FRIDAY_PIP_ONLY"]).toBe("1");
    expect(ledger.actions["gpu-libs"]?.attempts.map((a) => a.result)).toEqual(["failed", "fixed"]);
  });
});

describe("the re-check and the PATH (DR-8)", () => {
  it("a re-check that crashes is STILL BROKEN with its own cause, never 'could not re-check'", async () => {
    const h = harness({ probeThrows: STACK });
    const ledger = await engine.runFixes([mkRow("cuda-libs", "gpu-libs")], ctx(), h.deps);
    expect(ledger.rows[0]?.state).toBe("STILL BROKEN");
    expect(ledger.rows[0]?.why).toBe(
      "the re-check crashed: crashed: ReferenceError: Cannot access 'cardMemo' before initialization",
    );
  });

  it("reads the PATH again after an attempt, and the next way and the re-check see it", async () => {
    const saved = process.env["PATH"];
    process.env["PATH"] = "C:\\fresh\\tools";
    try {
      const h = harness({ refresh: true });
      await engine.runFixes([mkRow("cuda-libs", "gpu-libs")], ctx(), h.deps);
      expect(h.envs[0]?.["PATH"]).toBe("stale");
      expect(h.envs[1]?.["PATH"]).toBe("C:\\fresh\\tools");
      expect(h.envs[2]?.["PATH"]).toBe("C:\\fresh\\tools");
    } finally {
      process.env["PATH"] = saved;
    }
  });

  it("setup's recorded rows are not reused after a repair began later than they were written", () => {
    const record = {
      schema: 1,
      runId: "build-20261207100000-1",
      at: new Date(Date.UTC(2026, 11, 7, 10, 0, 0)).toISOString(),
      rows: [mkRow("a", "deps")],
    };
    const read = () => JSON.stringify(record);
    const env = { FRIDAY_RUN_ID: "build-20261207100000-1" };
    const now = Date.UTC(2026, 11, 7, 10, 5, 0);
    expect(doctor.recordedEnvironment(env, { root, now, read })).toEqual(record.rows);
    const dir = path.join(root, "runtime");
    require_("node:fs").mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, "doctor-run.json"),
      JSON.stringify({
        schema: 1,
        runId: "build-20261207100000-1",
        actions: { runtimes: { attempted: true, at: new Date(now - 1000).toISOString() } },
        rows: [],
      }),
    );
    expect(doctor.recordedEnvironment(env, { root, now, read })).toBeNull();
  });
});

describe("what is left for the owner (DR-6)", () => {
  it("treats every way back to setup or Doctor as circular", () => {
    for (const line of [
      "npm run doctor",
      "npm run setup",
      "npm run setup:python",
      "node scripts/doctor.cjs --force",
      "node scripts/setup-python.cjs --phase runtimes",
      "powershell -NoProfile -File scripts\\setup-windows.ps1 -ToolchainOnly",
    ])
      expect(engine.isCircular(line), line).toBe(true);
    for (const line of [
      "ollama serve",
      "install it from https://aka.ms/getwinget",
      "restart Windows",
    ])
      expect(engine.isCircular(line), line).toBe(false);
  });

  it("after an attempt the next action is the row's own manual step or the plain manual or later words", () => {
    const required = mkRow("ollama-running", "services", { fix: "npm run setup" });
    expect(engine.afterAttemptNext(null, {}, [], required)).toMatch(
      /by hand from its official page/,
    );
    const own = mkRow("ollama-running", "services", {
      fix: "install CUDA 12 from https://developer.nvidia.com/cuda-12",
    });
    expect(engine.afterAttemptNext(null, {}, [], own)).toBe(
      "install CUDA 12 from https://developer.nvidia.com/cuda-12",
    );
    const later = mkRow("voice:vad", "voice-packs", { setupStep: 5, fix: "npm run doctor" });
    expect(engine.afterAttemptNext(null, {}, [], later)).toBe(
      "finish it later in FRIDAY > Install Manager / Models",
    );
  });
});

describe("the verdict is judged on a final check (DR-3, DR-7)", () => {
  const steps = [
    {
      name: "environment check and repair",
      tier: "blocker",
      needsProbe: true,
      phases: ["exe-packs", "deps"],
      next: "x",
    },
  ];
  const packs = mkRow("exe-packs", "exe-packs", {
    name: "Packs that ship inside the EXE",
    setupStep: 9,
    found: "one or more packs are not staged",
    want: "every pack whole",
    fix: "node scripts/stage-toolchain.cjs",
  });
  const run = async (rows: Row[], spawnStatus: number) => {
    const lines: string[] = [];
    const result = await doctor.runDoctor(
      steps,
      (l) => lines.push(l),
      { FRIDAY_RUN_ID: "build-v1", FRIDAY_COLUMNS: "120" },
      {
        root,
        platform: "win32",
        once: true,
        probe: async () => rows.map((r) => ({ ...r })),
        readNotices: () => [],
        recordNotice: () => {},
        clearNotice: () => {},
        stamps: { fresh: () => null, record: () => true, clear: () => true },
        engineDeps: {
          spawn: async () => ({
            status: spawnStatus,
            stderrTail: "[FRIDAY] FAIL packs for the EXE: no source answered",
          }),
          recordNotice: () => {},
          clearStamp: () => {},
          refreshPath: () => false,
        },
      },
    );
    return { result, text: lines.join("\n").replace(/\s+/g, " ") };
  };

  it("a packs row that stays broken after every way is NOT READY FOR BUILD with what Doctor tried", async () => {
    const { text } = await run([packs], 1);
    expect(text).not.toContain("DOCTOR PASS");
    expect(text).toContain("DOCTOR FAIL");
    expect(text).toContain(
      "DOCTOR: NOT READY FOR BUILD: Doctor tried: stage-toolchain.cjs; stage-toolchain.cjs again",
    );
    expect(text).toContain("What is left needs you: Packs that ship inside the EXE");
    expect(text).not.toMatch(/then run npm run doctor again/i);
  });

  it("a blocker only the final check saw is handed to the readiness record, so the next command reads NOT READY", async () => {
    const lines: string[] = [];
    const result = await doctor.runDoctor(
      steps,
      (l) => lines.push(l),
      { FRIDAY_RUN_ID: "build-v2", FRIDAY_COLUMNS: "120" },
      {
        root,
        platform: "win32",
        once: true,
        probe: async () => {
          throw new Error("the check could not start");
        },
        readNotices: () => [],
        recordNotice: () => {},
        clearNotice: () => {},
        stamps: { fresh: () => null, record: () => true, clear: () => true },
        engineDeps: {
          spawn: async () => ({ status: 1 }),
          recordNotice: () => {},
          clearStamp: () => {},
          refreshPath: () => false,
        },
      },
    );
    const text = lines.join("\n").replace(/\s+/g, " ");
    expect(result["ok"]).toBe(false);
    expect(text).toContain("DOCTOR: NOT READY FOR BUILD");
    expect(
      (result["blockerItems"] as Array<{ id: string }>).map((item: { id: string }) => item.id),
    ).toContain("environment-check");
  });

  it("a packs row only the final check saw makes the run not ok and is a blocker item", async () => {
    const { result } = await run([packs], 1);
    expect(result["ok"]).toBe(false);
    expect((result["blockerItems"] as unknown[]).length).toBeGreaterThan(0);
  });

  it("the check-environment row for the packs exists and is judged by the staged files", () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../scripts/check-environment.cjs"),
      "utf8",
    );
    expect(src).toContain('id: "exe-packs"');
    expect(src).toContain('phase: "exe-packs"');
    expect(src).toContain("--cache-complete");
  });
});

describe("a permanent failure of this run is not repaired again (owner log 2026-12-13)", () => {
  const begun = Date.UTC(2026, 11, 13, 10, 0, 0);
  const voiceNotice = (extra: Row = {}) => ({
    id: "voice:hindi-ear",
    label: "Voice model: Hindi ear",
    reason: "the model host sent the request on to another repository",
    at: new Date(begun + 2 * 60_000).toISOString(),
    ...extra,
  });
  async function runVoice(notices: Row[]) {
    const spawn = vi.fn(async () => ({ status: 1, stderrTail: "" }));
    const logs: string[] = [];
    const row = mkRow("hindi-ear", "voice-models", { name: "Voice model: Hindi ear" });
    const ledger = await engine.runFixes(
      [row],
      { runId: "owner-log-permanent-1", platform: "win32", env: {}, root, repo: root },
      {
        spawn,
        probe: async (ids: string[]) =>
          ids.map((id) => mkRow(id, "voice-models", { name: "Voice model: Hindi ear" })),
        log: (line: string) => logs.push(line),
        recordNotice: () => {},
        clearStamp: () => {},
        readNotices: () => notices,
        runStartedAt: () => begun,
        now: () => begun + 5 * 60_000,
        refreshPath: () => false,
      },
    );
    return { spawn, logs, ledger };
  }

  it("a permanent notice recorded in this run: the voice phase runs 0 times, the row stays STILL BROKEN with its reason", async () => {
    const h = await runVoice([voiceNotice({ permanent: true })]);
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.logs.filter((l) => /not repeating: Voice model: Hindi ear/.test(l))).toHaveLength(1);
    expect(h.logs.join("\n")).toContain("no other way is left");
    expect(h.ledger.rows[0]).toMatchObject({
      id: "hindi-ear",
      state: "STILL BROKEN",
      why: "the model host sent the request on to another repository",
    });
  });

  it("a notice without permanent behaves as before: the voice ways still run", async () => {
    const h = await runVoice([voiceNotice()]);
    expect(h.spawn).toHaveBeenCalled();
    expect(h.logs.join("\n")).not.toMatch(/not repeating/);
  });

  it("a permanent notice from an earlier run does not stop the repair", async () => {
    const old = voiceNotice({
      permanent: true,
      at: new Date(begun - 60 * 60_000).toISOString(),
    });
    const h = await runVoice([old]);
    expect(h.spawn).toHaveBeenCalled();
    expect(h.logs.join("\n")).not.toMatch(/not repeating/);
  });
});

describe("a model or voice row reads as one phrase, other rows keep found and want (owner log 2026-12-13)", () => {
  async function stillOpen(row: Row) {
    const deps = {
      spawn: vi.fn(async () => ({ status: 0, stderrTail: "" })),
      probe: async (ids: string[]) => ids.map((id) => ({ ...row, id })),
      log: () => {},
      recordNotice: () => {},
      clearStamp: () => {},
      readNotices: () => [],
      runStartedAt: () => 0,
      refreshPath: () => false,
    };
    return engine.runFixes(
      [row],
      { runId: "owner-log-words-1", platform: "win32", env: {}, root, repo: root },
      deps,
    );
  }
  it("a wanted voice model that is still missing: '<found>; <want>', never 'found missing, want downloaded ...'", async () => {
    const ledger = await stillOpen(
      mkRow("hindi-ear", "voice-models", {
        found: "missing",
        want: "npm run setup downloads it, so FRIDAY listens, talks and answers offline",
      }),
    );
    const why = ledger.rows[0]?.why ?? "";
    expect(why).toBe(
      "missing; npm run setup downloads it, so FRIDAY listens, talks and answers offline",
    );
    expect(why).not.toMatch(/found missing|, want /);
  });
  it("a row that is not a model or voice row keeps 'found X, want Y'", async () => {
    const ledger = await stillOpen(
      mkRow("python", "runtimes", { blocker: true, found: "3.9", want: ">= 3.12" }),
    );
    expect(ledger.rows[0]?.why).toBe("found 3.9, want >= 3.12");
  });
});

describe("the production row id shape stops the repair too (owner log 2026-12-13)", () => {
  it("a voice row 'voice:hindi-ear' with a permanent notice of this run spawns 0 commands", async () => {
    const begun = Date.UTC(2026, 11, 13, 10, 0, 0);
    const spawn = vi.fn(async () => ({ status: 1, stderrTail: "" }));
    const logs: string[] = [];
    const row = mkRow("voice:hindi-ear", "voice-models", { name: "Voice model: Hindi ear" });
    const ledger = await engine.runFixes(
      [row],
      { runId: "owner-log-permanent-2", platform: "win32", env: {}, root, repo: root },
      {
        spawn,
        probe: async (ids: string[]) => ids.map((id) => ({ ...row, id })),
        log: (line: string) => logs.push(line),
        recordNotice: () => {},
        clearStamp: () => {},
        readNotices: () => [
          {
            id: "voice:hindi-ear",
            label: "Voice model: Hindi ear",
            reason: "the model host sent the request on to another repository",
            permanent: true,
            at: new Date(begun + 60_000).toISOString(),
          },
        ],
        runStartedAt: () => begun,
        now: () => begun + 5 * 60_000,
        refreshPath: () => false,
      },
    );
    expect(spawn).not.toHaveBeenCalled();
    expect(logs.filter((l) => /not repeating: Voice model: Hindi ear/.test(l))).toHaveLength(1);
    expect(ledger.rows[0]).toMatchObject({ id: "voice:hindi-ear", state: "STILL BROKEN" });
  });
});

describe("the toolkit ways name the open rows and the second way asks no version question", () => {
  const toolkit = () => engine.CATALOGUE.find((entry) => entry.id === "toolkit");
  it("passes the open row names on every way, and the second way is winget and the official installer only", () => {
    const rungs =
      toolkit()?.rungs(ctx(), [
        mkRow("tool:fzf", "toolkit", { name: "fzf" }),
        mkRow("tool:jq", "toolkit", { name: "jq (JSON)" }),
      ]) ?? [];
    expect(rungs.length).toBeGreaterThanOrEqual(2);
    for (const rung of rungs)
      expect(rung.env?.["FRIDAY_PREFETCH_TOOLKIT_ONLY"]).toBe("fzf,jq (JSON)");
    expect(rungs[1]?.env?.["FRIDAY_PREFETCH_TOOLKIT_UPDATE"]).toBe("0");
    expect(rungs[1]?.env?.["FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE"]).toBe("1");
    expect(rungs[1]?.env?.["FRIDAY_RETRY_PAUSE_MS"]).toBeUndefined();
    expect(new Set(rungs.map((rung) => rung.label)).size).toBe(rungs.length);
    expect(Object.keys(rungs[1]?.env ?? {}).length).toBeGreaterThan(0);
  });

  it("asks no filter when a row is not a toolkit entry (the whole toolkit is looked at, as before)", () => {
    const rungs =
      toolkit()?.rungs(ctx(), [
        mkRow("tool:fzf", "toolkit", { name: "fzf" }),
        mkRow("zz-not-a-tool", "toolkit"),
      ]) ?? [];
    for (const rung of rungs) expect(rung.env?.["FRIDAY_PREFETCH_TOOLKIT_ONLY"]).toBeUndefined();
    expect(rungs[1]?.env?.["FRIDAY_PREFETCH_TOOLKIT_UPDATE"]).toBe("0");
  });
});
