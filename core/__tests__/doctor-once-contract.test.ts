/**
 * The Doctor command contract (SU5 B2): `node scripts/doctor.cjs [--once]`.
 *   --once   the build's single pass: one fix attempt per item, never loops, exit 0 whatever is left (130 on Ctrl+C);
 *            a second --once in the same run id runs nothing.
 *   plain    exit 1 only when a blocker is still broken (or FRIDAY_SETUP_STRICT=1 and anything is).
 * The real fix engine runs against a temp folder with an injected probe and spawn, so no process starts and nothing
 * touches this PC. Linux unit tests only: the real repairs are unverified on Windows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(repo, "scripts/doctor.cjs"));
const runState = require_(path.join(repo, "scripts/run-state.cjs"));
const consoleTable = require_(path.join(repo, "scripts/console-table.cjs"));

type Row = Record<string, unknown>;
const row = (extra: Row = {}): Row => ({
  id: "node-modules",
  name: "Node dependencies",
  group: null,
  phase: "deps",
  required: true,
  blocker: true,
  ok: false,
  intentional: false,
  skipped: null,
  found: "out of date",
  want: "matches package-lock.json",
  fix: "npm ci",
  owner: false,
  setupStep: 2,
  ...extra,
});
const packsRow = (extra: Row = {}): Row =>
  row({
    // A voice pack is installed later from FRIDAY > Install Manager / Models: a NOTICE, never a blocker (the packs for the
    // EXE are required, see the readiness tests).
    id: "voice:tesseract",
    name: "Tesseract pack",
    phase: "voice-packs",
    setupStep: 8,
    blocker: false,
    required: false,
    found: "missing",
    want: "staged",
    fix: "node scripts/stage-toolchain.cjs",
    ...extra,
  });

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-doctor-once-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The ten real steps with their names, phases and tiers, but bodies that start nothing. */
const fakeSteps = (failing: string[] = []) =>
  doctor.STEPS.map((step: { name: string; run?: unknown }) => ({
    ...step,
    ...(step.run ? { run: () => ({ status: failing.includes(step.name) ? 1 : 0 }) } : {}),
  }));

type Options = {
  rows?: Row[];
  /** When true a spawn repairs every row (the re-probe then answers ok). */
  repairs?: boolean;
  spawnResult?: Record<string, unknown>;
  probeThrows?: boolean;
  failing?: string[];
  columns?: string;
};

function harness(options: Options = {}) {
  const lines: string[] = [];
  const recorded: Row[] = [];
  const rows = (options.rows ?? []).map((r) => ({ ...r }));
  const spawn = vi.fn(async () => {
    if (options.repairs) for (const r of rows) r["ok"] = true;
    return options.spawnResult ?? { status: options.repairs ? 0 : 1, stderrTail: "npm ERR! boom" };
  });
  const probe = vi.fn(async (ids?: string[]) => {
    if (options.probeThrows) throw new Error("check-environment did not answer");
    return ids ? rows.filter((r) => ids.includes(String(r["id"]))) : rows;
  });
  const deps = {
    root,
    log: (line: string) => lines.push(line),
    steps: fakeSteps(options.failing),
    platform: "linux",
    probe,
    readNotices: () => [],
    recordNotice: (entry: Row) => recorded.push(entry),
    clearNotice: () => {},
    stamps: { fresh: () => null, record: () => true, clear: () => true },
    engineDeps: { spawn, recordNotice: () => {}, clearStamp: () => {} },
  };
  const env = (extra: Record<string, string> = {}) => ({
    FRIDAY_RUN_ID: "build-test1234",
    FRIDAY_COLUMNS: options.columns ?? "100",
    ...extra,
  });
  const go = (argv: string[], extra: Record<string, string> = {}) =>
    doctor.runCommand(argv, env(extra), deps);
  return { lines, recorded, spawn, probe, go, rows };
}

describe("doctor --once is the build's single pass", () => {
  it("a blocker still broken: exit 0, DOCTOR FAIL, a notice with the exact next, the build continues", async () => {
    const h = harness({ rows: [row()] });
    const out = await h.go(["--once"]);
    expect(out.exitCode).toBe(0);
    const text = h.lines.join("\n");
    expect(text).toMatch(/^DOCTOR FAIL - /m);
    // One list feeds every count: the blocker is called a blocker, never a notice.
    expect(text).toContain("DOCTOR FAIL - 1 blocker still broken: Node dependencies");
    const verdict = text.replace(/\s+/g, " ");
    expect(verdict).toContain("DOCTOR: NOT READY FOR BUILD: Doctor tried: ");
    expect(verdict).toContain("What is left needs you: Node dependencies");
    expect(verdict).toContain("The build stops before it packages anything.");
    // Never sent back to Doctor or setup for what Doctor just tried.
    expect(verdict).not.toMatch(/run (npm run|node scripts\/)(doctor|setup)/i);
    expect(text).not.toMatch(/stays? (open|as a notice)/);
    expect(h.recorded).toHaveLength(1);
    expect(h.recorded[0]).toMatchObject({ id: "node-modules", repair: "npm ci" });
    // npm ci has three different ways (the pipeline's own sources, a cleaned cache, a fresh folder): each was tried once.
    expect(h.spawn).toHaveBeenCalledTimes(3);
  });

  it("a second --once in the same run id runs nothing and says so, with the ledger table", async () => {
    const h = harness({ rows: [row()] });
    await h.go(["--once"]);
    h.spawn.mockClear();
    h.probe.mockClear();
    h.lines.length = 0;
    const again = await h.go(["--once"]);
    expect(again.exitCode).toBe(0);
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.probe).not.toHaveBeenCalled();
    // The sentence wraps at the console width (the run id makes it longer than a line), so it is read joined.
    expect(h.lines.join(" ").replace(/\s+/g, " ")).toContain(
      "[FRIDAY] Doctor already ran once in this build (run build-test1234); nothing runs again.",
    );
    expect(h.lines.join("\n")).toContain("STILL BROKEN");
  });

  it("FRIDAY_DOCTOR_ONCE=1 is the same as --once, and FRIDAY_SETUP_STRICT=1 never makes it exit 1", async () => {
    const h = harness({ rows: [packsRow()] });
    const out = await h.go([], { FRIDAY_DOCTOR_ONCE: "1", FRIDAY_SETUP_STRICT: "1" });
    expect(out.exitCode).toBe(0);
    expect(h.lines.join("\n")).toMatch(/^DOCTOR FAIL - /m);
  });

  it("writes the run state: doctor done in once mode, and the fix attempt with what is left", async () => {
    const h = harness({ rows: [row()] });
    await h.go(["--once"]);
    const state = runState.read({ root });
    expect(state.steps.doctor).toMatchObject({ state: "done", mode: "once", exit: 0 });
    expect(state.steps.fix).toMatchObject({ attempted: true, remaining: ["node-modules"] });
  });

  it("Ctrl+C in a repair stops with 130", async () => {
    const h = harness({ rows: [row()], spawnResult: { status: 130, signal: "SIGINT" } });
    const out = await h.go(["--once"]);
    expect(out.exitCode).toBe(130);
  });
});

describe("plain doctor", () => {
  it("exits 1 when a blocker is still broken", async () => {
    const h = harness({ rows: [row()] });
    const out = await h.go([]);
    expect(out.exitCode).toBe(1);
    expect(h.lines.join("\n")).toMatch(/^DOCTOR FAIL - /m);
  });

  it("exits 0 with DOCTOR PASS when only a notice row is still broken (and 1 under FRIDAY_SETUP_STRICT=1)", async () => {
    const calm = harness({ rows: [packsRow()] });
    expect((await calm.go([])).exitCode).toBe(0);
    expect(calm.lines.join("\n")).toMatch(/^DOCTOR PASS - /m);
    const strict = harness({ rows: [packsRow()] });
    expect((await strict.go([], { FRIDAY_SETUP_STRICT: "1" })).exitCode).toBe(1);
  });

  it("every row ok: no repair starts, DOCTOR PASS, exit 0", async () => {
    const h = harness({ rows: [row({ ok: true }), packsRow({ ok: true })] });
    const out = await h.go([]);
    expect(out.exitCode).toBe(0);
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.lines.join("\n")).toMatch(/^DOCTOR PASS - FRIDAY is ready to test, build and run\./m);
  });

  it("a repair that works prints FIXED and passes", async () => {
    const h = harness({ rows: [row()], repairs: true });
    const out = await h.go([]);
    expect(out.exitCode).toBe(0);
    expect(h.lines.some((l) => /^FIXED\s/.test(l) || /\bFIXED\b/.test(l))).toBe(true);
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });

  it("an environment check that does not answer is a broken blocker step, not a pass", async () => {
    const h = harness({ rows: [row()], probeThrows: true });
    expect((await h.go([])).exitCode).toBe(1);
    expect((await harness({ probeThrows: true }).go(["--once"])).exitCode).toBe(0);
  });

  it("a check that does not answer leaves a NOT READY record, so the next build runs nothing on a false ready", async () => {
    const h = harness({ rows: [row()], probeThrows: true });
    await h.go(["--once"]);
    const record = JSON.parse(readFileSync(path.join(root, "runtime", "readiness.json"), "utf8"));
    expect(record.ready).toBe(false);
    expect(record.blockers.length).toBeGreaterThan(0);
    expect(record.by).toBe("doctor");
  });
});

describe("the printed shape", () => {
  it("prints doctor 1/10 to 10/10 in order", async () => {
    const h = harness({ rows: [] });
    await h.go([]);
    const heads = h.lines
      .map((l) => /doctor (\d+)\/10\b/.exec(l))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => Number(m[1]));
    expect(heads).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it.each(["60", "100"])(
    "every printed line fits the line width at FRIDAY_COLUMNS=%s",
    async (columns) => {
      const h = harness({
        rows: [row(), packsRow(), packsRow({ id: "voice:x", name: "A long pack name that wraps" })],
        columns,
      });
      await h.go(["--once"]);
      const limit = consoleTable.lineWidth({ FRIDAY_COLUMNS: columns });
      const wide = h.lines
        .flatMap((l) => l.split("\n"))
        .filter((l) => consoleTable.displayWidth(l) > limit);
      expect(wide).toEqual([]);
      expect(h.lines.join("\n")).toContain("STILL BROKEN");
    },
  );

  it("the final table has the STATE | STEP | WHAT HAPPENED header and a state word for every step", async () => {
    const h = harness({ rows: [row(), packsRow()], repairs: false });
    await h.go([]);
    const text = h.lines.join("\n");
    expect(text).toMatch(/STATE\s+STEP\s+WHAT HAPPENED/);
    expect(text).toContain("FRIDAY Doctor");
    for (const step of doctor.STEPS) expect(text).toContain(step.name.split(":")[0]);
  });

  it("no NEXT is a bare 'npm run doctor' (an engine row's circular fix is replaced)", async () => {
    const h = harness({
      rows: [row({ fix: "npm run doctor" }), packsRow({ fix: "npm run doctor" })],
      failing: ["voice stack: runners, models, packages and connections"],
    });
    await h.go(["--once"]);
    const ledger = JSON.parse(readFileSync(path.join(root, "runtime", "doctor-run.json"), "utf8"));
    const nexts = [
      ...ledger.rows.map((r: { next: string }) => r.next),
      ...h.recorded.map((r) => String(r["repair"])),
    ];
    expect(nexts.length).toBeGreaterThan(0);
    for (const next of nexts) expect(next.trim()).not.toBe("npm run doctor");
  });
});

describe("the source has no in-setup branch and uses the shared pieces", () => {
  const source = readFileSync(path.join(repo, "scripts/doctor.cjs"), "utf8");
  it("does not read --in-setup or the setup run flag any more", () => {
    expect(source).not.toMatch(/in-setup|inSetup|FRIDAY_SETUP_RUN/);
  });
  it("calls the fix engine and the run state, and probes with check-environment --json", () => {
    expect(source).toContain("doctor-fix.cjs");
    expect(source).toContain("run-state.cjs");
    expect(source).toMatch(/check-environment\.cjs[\s\S]{0,80}--json/);
  });
});

describe("one list of open items feeds every count and every sentence", () => {
  it("a blocker and an optional item: the verdict, the table and the closing line agree, grouped by category", async () => {
    const h = harness({ rows: [row({ setupStep: 1 }), packsRow({ setupStep: 8 })] });
    await h.go(["--once"]);
    const text = h.lines.join("\n");
    // One blocker (named); the voice pack is a later item, listed apart and counted in neither the blockers nor the notices.
    expect(text).toMatch(/DOCTOR FAIL - 1 blocker still broken: Node dependencies/);
    expect(text).not.toMatch(/\d+ notices?\b/);
    expect(text).not.toContain("The build continues");
    expect(text).not.toMatch(/item\(s\) could not be finished here/);
    // The ledger table and the open list are headed by the setup category in setup order.
    const step1 = text.indexOf("Step 1  Node + Electron");
    expect(step1).toBeGreaterThan(-1);
    // The later item is no row of the ledger table or of the open list: it has no step block of its own.
    expect(text).not.toContain("Step 8  Voice packs and models");
    expect(text).toMatch(/STILL BROKEN\s+1\s+NOTICE\s+0|STILL BROKEN 1 {2}NOTICE 0/);
  });
});

describe("a stray line before the JSON of the environment check", () => {
  const rows = [{ id: "a", ok: true }];
  it("still yields the rows", () => {
    const stdout = `Downloading Electron binary...\n${JSON.stringify({ rows })}\n`;
    expect(doctor.parseProbe({ stdout, stderr: "" })).toEqual({ ok: true, rows });
  });
  it("garbage with no document still says the check gave no answer", () => {
    const out = doctor.parseProbe({ stdout: "nothing here", stderr: "boom" });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe("boom");
  });
});
