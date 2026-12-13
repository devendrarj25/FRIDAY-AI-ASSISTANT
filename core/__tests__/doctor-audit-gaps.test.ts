/**
 * Doctor audit gaps (scripts/doctor.cjs, doctor-fix.cjs, doctor-probes.cjs): a skipped blocker is never a pass, a training
 * row reaches its repair, Ctrl+C is noticed, a failed check after a repair is recorded, a notice of an item that is fine
 * now is cleared, a failed probe says why, and --use-openssl-ca is respected. Real engine and real row builder with an
 * injected probe, spawn, clock and notice record: no process, no network, no Windows.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(repo, "scripts/doctor.cjs"));
const engine = require_(path.join(repo, "scripts/doctor-fix.cjs"));
const probes = require_(path.join(repo, "scripts/doctor-probes.cjs"));

type Row = Record<string, unknown>;
const row = (extra: Row = {}): Row => ({
  id: "electron-binary",
  name: "Electron binary",
  group: "electron-binary",
  phase: "electron",
  required: true,
  blocker: true,
  ok: false,
  intentional: false,
  skipped: null,
  found: "missing",
  want: "installed",
  fix: "node scripts/ensure-electron.cjs",
  owner: false,
  setupStep: 1,
  ...extra,
});

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-doctor-gaps-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const none = { fresh: () => null, record: () => true, clear: () => true };
const fakeSteps = (patch: (s: Row) => Row = (s) => s) =>
  doctor.STEPS.map((step: Row) =>
    patch({ ...step, ...(step["run"] ? { run: () => ({ status: 0 }) } : {}) }),
  );

function harness(
  rows: Row[],
  opts: {
    steps?: Row[];
    env?: Record<string, string>;
    spawnResult?: Row;
    notices?: Row[];
    repairs?: boolean;
    isInterrupted?: () => boolean;
    probeRun?: unknown;
    noProbe?: boolean;
    platform?: string;
  } = {},
) {
  const lines: string[] = [];
  const recorded: Row[] = [];
  const cleared: string[] = [];
  const state = rows.map((r) => ({ ...r }));
  const spawn = vi.fn(async () => {
    if (opts.repairs) for (const r of state) r["ok"] = true;
    return opts.spawnResult ?? { status: 0, signal: null, stderrTail: "" };
  });
  const deps = {
    root,
    log: (l: string) => lines.push(l),
    steps: opts.steps ?? fakeSteps(),
    platform: opts.platform ?? "win32",
    ...(opts.noProbe
      ? {}
      : {
          probe: async (ids?: string[]) =>
            ids ? state.filter((r) => ids.includes(String(r["id"]))) : state,
        }),
    ...(opts.probeRun ? { probeRun: opts.probeRun } : {}),
    readNotices: () => opts.notices ?? [],
    recordNotice: (e: Row) => recorded.push(e),
    clearNotice: (id: string) => cleared.push(id),
    stamps: none,
    ...(opts.isInterrupted ? { isInterrupted: opts.isInterrupted } : {}),
    engineDeps: { spawn, recordNotice: () => {}, clearStamp: () => {} },
  };
  const env = { FRIDAY_RUN_ID: "gaps-1", FRIDAY_COLUMNS: "100", ...(opts.env ?? {}) };
  return { lines, recorded, cleared, spawn, deps, env, state };
}

describe("finding 0: a skipped blocker is not a pass", () => {
  it.each([["FRIDAY_OFFLINE=1", { FRIDAY_OFFLINE: "1" }]])(
    "%s with a missing Electron: STILL BROKEN, DOCTOR FAIL, exit 1",
    async (_n, extra) => {
      const h = harness([row()], { env: extra });
      const result = await doctor.runCommand([], h.env, h.deps);
      const text = h.lines.join("\n");
      expect(result.exitCode).toBe(1);
      expect(result.ok).toBe(false);
      expect(text).toMatch(/^DOCTOR FAIL - /m);
      expect(text).not.toMatch(/DOCTOR PASS/);
      expect(h.spawn).not.toHaveBeenCalled();
    },
  );

  it("the engine marks a skipped blocker STILL BROKEN and says it is still missing", async () => {
    const ledger = await engine.runFixes(
      [
        row(),
        row({
          id: "m",
          name: "Chat model",
          blocker: false,
          phase: "local-models",
          found: "outdated",
        }),
      ],
      { runId: "r", root, platform: "win32", offline: true, env: {} },
      { probe: async () => [], spawn: vi.fn(), recordNotice: () => {}, clearStamp: () => {} },
    );
    const by = (id: string) => ledger.rows.find((r: Row) => r["id"] === id);
    expect(by("electron-binary")).toMatchObject({ state: "STILL BROKEN", blocker: true });
    expect(by("electron-binary").why).toMatch(/still missing/);
    expect(by("m")).toMatchObject({ state: "SKIPPED" });
    expect(by("m").why).toMatch(/installed copy stays/);
    expect(engine.blockersLeft(ledger)).toBe(1);
  });

  it("a skipped optional row stays SKIPPED and the run passes", async () => {
    const h = harness(
      [
        row({
          id: "m",
          name: "Chat model",
          blocker: false,
          // a chat model is a later install (step 7), so no required item is open and the run passes
          setupStep: 7,
          phase: "local-models",
          group: "local-models",
          found: "outdated",
        }),
      ],
      {
        env: { FRIDAY_OFFLINE: "1" },
      },
    );
    const result = await doctor.runCommand([], h.env, h.deps);
    expect(result.exitCode).toBe(0);
  });
});

describe("finding 1: a training row reaches the training repair", () => {
  const check = {
    name: "Training kit lite",
    phase: "training",
    group: "training",
    required: true,
    ok: false,
    found: "not built",
    want: "built",
    fix: "npm run setup:training",
  };

  it("keeps its phase, plans the training entry and has an exact command", () => {
    const [built] = probes.envDocument([check], { win: true }).rows;
    expect(built.phase).toBe("training");
    const plan = engine.planFixes([built], {});
    expect(plan.map((g: { entry: { id: string } | null }) => g.entry && g.entry.id)).toEqual([
      "training",
    ]);
    expect(probes.phaseCommand("training")).toBe("node scripts/setup-training.cjs");
  });

  it("Doctor's last step takes the row and runs setup-training.cjs", async () => {
    const [built] = probes.envDocument([check], { win: true }).rows;
    const h = harness([built], { repairs: true });
    await doctor.runCommand(["--once"], h.env, h.deps);
    const call = (h.spawn.mock.calls as unknown as Array<[string, string[]]>).find(([, args]) =>
      args.some((a) => /setup-training\.cjs$/.test(a)),
    );
    expect(call).toBeTruthy();
  });

  it("every phase check-environment emits has a catalogue entry", () => {
    const source = readFileSync(path.join(repo, "scripts/check-environment.cjs"), "utf8");
    const phases = new Set([...source.matchAll(/\bphase:\s*"([a-z-]+)"/g)].map((m) => m[1]));
    const handled = new Set(engine.CATALOGUE.map((e: { phase: string }) => e.phase));
    for (const phase of phases) {
      expect(probes.PHASES, phase).toContain(phase);
      expect(handled.has(phase), phase).toBe(true);
    }
  });
});

describe("finding 10: Ctrl+C during a step", () => {
  it.each([130, 3221225786, -1073741510])("status %i is an interrupt", (status) => {
    expect(doctor.interruptedBy({ status })).toBe(true);
    expect(engine.isCtrlC({ status })).toBe(true);
  });
  it("a normal failure is not", () => {
    expect(doctor.interruptedBy({ status: 1 })).toBe(false);
    expect(doctor.interruptedBy({ status: 0 })).toBe(false);
  });

  it("a step child that Windows ended with 0xC000013A stops Doctor with 130", async () => {
    const steps = fakeSteps((s) =>
      s["name"] === "main-process dependencies" ? { ...s, run: () => ({ status: 3221225786 }) } : s,
    );
    const h = harness([], { steps });
    const result = await doctor.runCommand([], h.env, h.deps);
    expect(result.exitCode).toBe(130);
    expect(h.lines.join("\n")).toMatch(/stopped by Ctrl\+C/);
    expect(h.lines.join("\n")).not.toMatch(/exit 3221225786/);
  });

  it("a SIGINT delivered after the blocking child (next event-loop turn) is seen before the next step", async () => {
    let flag = false;
    let later = 0;
    const steps = fakeSteps((s) => {
      if (s["name"] === "dependencies") {
        return {
          ...s,
          run: () => {
            setImmediate(() => {
              flag = true;
            });
            return { status: 0 };
          },
        };
      }
      return { ...s, ...(s["run"] ? { run: () => (later++, { status: 0 }) } : {}) };
    });
    const h = harness([], { steps, isInterrupted: () => flag });
    const result = await doctor.runCommand([], h.env, h.deps);
    expect(result.exitCode).toBe(130);
    expect(later).toBe(0);
  });

  it("the engine stops between two repairs once interrupted, and a 0xC000013A repair is an interrupt", async () => {
    const deps = {
      probe: async () => [],
      spawn: vi.fn(async () => ({ status: 3221225786 })),
      recordNotice: () => {},
      clearStamp: () => {},
    };
    await expect(
      engine.runFixes(
        [row({ blocker: false })],
        { runId: "c", root, platform: "win32", env: {} },
        deps,
      ),
    ).rejects.toMatchObject({ exitCode: 130 });

    let n = 0;
    const second = {
      probe: async (ids?: string[]) => (ids ?? []).map((id) => row({ id, ok: true })),
      spawn: vi.fn(async () => ({ status: 0 })),
      recordNotice: () => {},
      clearStamp: () => {},
      isInterrupted: () => ++n > 1,
    };
    await expect(
      engine.runFixes(
        [
          row({ blocker: false }),
          row({
            id: "p",
            name: "Python",
            phase: "runtimes",
            group: "python-runtime",
            blocker: false,
          }),
        ],
        { runId: "d", root, platform: "win32", env: {} },
        second,
      ),
    ).rejects.toMatchObject({ code: "SIGINT" });
    expect(second.spawn).toHaveBeenCalledTimes(1);
  });
});

describe("finding 11: a check after a repair that fails is a notice and not a clean pass", () => {
  const voiceRow = row({
    id: "voice:x",
    name: "Voice file",
    phase: "voice-models",
    group: "local-models",
    blocker: false,
    found: "missing",
  });
  const steps = () =>
    fakeSteps((s) =>
      s["name"] === "voice files load and speak" ? { ...s, run: () => ({ status: 1 }) } : s,
    );

  it("records the notice, counts it and does not print the clean PASS line", async () => {
    const h = harness([voiceRow], {
      steps: steps(),
      repairs: true,
      env: { FRIDAY_VOICE_SMOKE: "1" },
    });
    const result = await doctor.runCommand(["--once"], h.env, h.deps);
    const text = h.lines.join("\n");
    expect(h.recorded.some((e) => /voice files load and speak/.test(String(e["label"])))).toBe(
      true,
    );
    expect(h.recorded.find((e) => e["label"] === "voice files load and speak")?.["reason"]).toMatch(
      /exit 1/,
    );
    expect(result.left).toBeGreaterThanOrEqual(1);
    expect(text).not.toMatch(/DOCTOR PASS - FRIDAY is ready to test, build and run\./);
    expect(text.replace(/\s+/g, " ")).toMatch(
      /DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine\. \d+ items? installs? later from FRIDAY > Install Manager \/ Models\./,
    );
    // A later item is listed apart and is no notice.
    expect(text).toContain("Later, in FRIDAY > Install Manager / Models:");
    expect(text).not.toMatch(/\d+ notices? open/);
  });
});

describe("finding 12: an item that is fine now loses its notice", () => {
  it("clears engines:ollama when the Ollama row is ok, and keeps what is still open or skipped", async () => {
    const notices = [
      { id: "engines:ollama", kind: "engines", label: "Ollama", reason: "installer failed" },
      { id: "tool:git", kind: "tool", label: "Git", reason: "x" },
      { id: "tool:ffmpeg", kind: "tool", label: "FFmpeg", reason: "x" },
    ];
    const rows = [
      row({
        id: "ollama",
        name: "Ollama (local models)",
        ok: true,
        blocker: false,
        phase: "engines",
      }),
      row({
        id: "git",
        name: "Git",
        ok: false,
        blocker: false,
        phase: "owner",
        owner: true,
        fix: "x",
      }),
      row({
        id: "ffmpeg",
        name: "FFmpeg",
        ok: true,
        skipped: "left out",
        blocker: false,
        phase: "toolchain",
      }),
    ];
    const h = harness(rows, { notices });
    await doctor.runCommand(["--once"], h.env, h.deps);
    expect(h.cleared).toContain("engines:ollama");
    expect(h.cleared).not.toContain("tool:git");
    expect(h.cleared).not.toContain("tool:ffmpeg");
  });

  it("clearSettledNotices is pure over its inputs", () => {
    const cleared: string[] = [];
    const ids = doctor.clearSettledNotices(
      [row({ id: "node", name: "Node", ok: true }), row({ id: "x", name: "X", ok: false })],
      [{ id: "tool:node" }, { id: "node" }, { id: "tool:x" }],
      (id: string) => cleared.push(id),
      undefined,
    );
    expect(ids).toEqual(["tool:node", "node"]);
  });
});

describe("finding 26: a failed environment probe says why", () => {
  it("probeEnvironment keeps the last stderr line", () => {
    const run = () => ({ status: 1, stdout: "", stderr: "first\nTraceback: no python\n" });
    expect(doctor.probeEnvironment({}, run)).toEqual({
      ok: false,
      rows: [],
      reason: "Traceback: no python",
    });
  });

  it("the recorded notice and the row carry that reason, never 'exit 0'", async () => {
    const probeRun = () => ({ status: 1, stdout: "", stderr: "boom: python missing" });
    const h = harness([], { noProbe: true, probeRun });
    await doctor.runCommand(["--once"], h.env, h.deps);
    const entry = h.recorded.find((e) => e["label"] === "environment check and repair");
    expect(entry).toBeTruthy();
    expect(String(entry?.["reason"])).toMatch(/boom: python missing/);
    expect(String(entry?.["reason"])).not.toMatch(/exit 0/);
  });
});

describe("finding 27: useSystemCa respects an owner's CA option", () => {
  it.each(["--use-openssl-ca", "--max-old-space-size=4096 --use-system-ca", "--use-bundled-ca"])(
    "NODE_OPTIONS=%s leaves NODE_USE_SYSTEM_CA unset",
    (options) => {
      const env: Record<string, string> = { NODE_OPTIONS: options };
      doctor.useSystemCa(env);
      expect(env["NODE_USE_SYSTEM_CA"]).toBeUndefined();
    },
  );
  it("otherwise it is set, and an owner's own value is kept", () => {
    const env: Record<string, string> = { NODE_OPTIONS: "--max-old-space-size=4096" };
    doctor.useSystemCa(env);
    expect(env["NODE_USE_SYSTEM_CA"]).toBe("1");
    const own: Record<string, string> = { NODE_USE_SYSTEM_CA: "0" };
    doctor.useSystemCa(own);
    expect(own["NODE_USE_SYSTEM_CA"]).toBe("0");
  });
});

describe("the closing table's LATER count is the number of items the later list prints (owner log 2026-12-13)", () => {
  const hindi = row({
    id: "voice:hindi-ear",
    name: "Voice model: Hindi ear",
    group: "local-models",
    phase: "voice-models",
    blocker: false,
    required: false,
    setupStep: 5,
    found: "missing",
    want: "npm run setup downloads it, so FRIDAY listens, talks and answers offline",
  });
  const notices = [
    {
      id: "voice:hindi-ear",
      kind: "voice",
      label: "Voice model: Hindi ear",
      reason: "missing",
      installManagerId: "voice:hindi-ear",
    },
    { id: "voice:wake-embed", kind: "voice", label: "Wake word model", reason: "missing" },
  ];
  it("LATER n equals the lines under 'Later, in', and comes before the counts line", async () => {
    const h = harness([hindi], { notices });
    await doctor.runCommand(["--once"], h.env, h.deps);
    const flat = h.lines.flatMap((l) => l.split("\n"));
    const start = flat.findIndex((l) => l.includes("Later, in FRIDAY > Install Manager / Models:"));
    expect(start).toBeGreaterThan(-1);
    const printed = flat.slice(start + 1).filter((l) => /^\[FRIDAY\]\s+- /.test(l));
    expect(printed).toHaveLength(2);
    const later = flat.findIndex((l) => /^LATER \d+/.test(l));
    expect(later).toBeGreaterThan(-1);
    expect(flat[later]).toMatch(new RegExp(`^LATER ${printed.length} {2}\\(installs from`));
    expect(flat[later + 1]).toMatch(
      /^FIXED \d+ {2}STILL BROKEN \d+ {2}NOTICE \d+ {2}NEEDS YOU \d+$/,
    );
    expect(later).toBeLessThan(start);
  });
  it("closingTable prints the count the caller gives, 0 prints no LATER line", () => {
    const ledger = {
      rows: [
        {
          id: "voice:hindi-ear",
          name: "Hindi ear",
          state: "NEEDS YOU",
          blocker: false,
          why: "w",
          next: "n",
        },
      ],
    };
    const lines = (later: number) =>
      engine.closingTable(ledger, { width: 100, optionalAsNotice: true, later }).split("\n");
    expect(lines(3)[0]).toBe(
      "LATER 3  (installs from FRIDAY > Install Manager / Models, listed below)",
    );
    expect(lines(0)).toEqual(["FIXED 0  STILL BROKEN 0  NOTICE 0  NEEDS YOU 0"]);
  });
});
