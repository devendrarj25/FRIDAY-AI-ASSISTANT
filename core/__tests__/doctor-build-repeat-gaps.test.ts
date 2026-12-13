/**
 * Gaps of the owner's real `npm run build:win` log (setup, Doctor and the build in one run): a repair is not repeated when
 * the same item already failed in this run (R3), an optional item that blocks nothing is a NOTICE in Doctor's table, counts
 * and sentence (never STILL BROKEN beside DOCTOR PASS), one item is one row of the build's NOTICES LEFT, the pack rows print
 * once per run, the llama.cpp engine folder and an installed Tesseract are found, and the Character check names a real file.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const engine = require_("../../scripts/doctor-fix.cjs");
const doctor = require_("../../scripts/doctor.cjs");
const pipeline = require_("../../scripts/build-pipeline.cjs");
const runners = require_("../../scripts/runners-status.cjs");
const stage = require_("../../scripts/stage-toolchain.cjs");

const read = (file: string) => readFileSync(path.resolve(__dirname, "..", "..", file), "utf8");

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-repeat-gaps-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const ortRow = {
  id: "onnx-runtime",
  name: "ONNX Runtime build (cpu, gpu, directml)",
  phase: "runtimes",
  group: "local-models",
  blocker: false,
  ok: false,
  intentional: false,
  skipped: null,
  found: "cpu",
  want: "gpu",
  fix: "npm run doctor",
  owner: false,
};

function runWith(
  env: Record<string, string>,
  notices: unknown[],
  runId = "build-20261206100000-1",
) {
  const begun = Date.UTC(2026, 11, 6, 10, 0, 0);
  const spawn = vi.fn(async () => ({ status: 0, signal: null, stderrTail: "" }));
  const logs: string[] = [];
  const recorded: Array<Record<string, unknown>> = [];
  const promise = engine.runFixes(
    [ortRow],
    { runId, mode: "once", platform: "win32", env, root },
    {
      probe: async (ids: string[]) => ids.map((id) => ({ ...ortRow, id, ok: false })),
      spawn,
      now: () => begun + 5 * 60_000,
      runStartedAt: () => begun,
      readNotices: () => notices,
      log: (line: string) => logs.push(line),
      recordNotice: (item: Record<string, unknown>) => recorded.push(item),
      clearStamp: () => {},
    },
  );
  return { promise, spawn, logs, recorded };
}

const setupNotice = {
  id: "package:onnxruntime-gpu",
  label: "ONNX Runtime GPU build",
  reason: "no fitting wheel for this Python",
  at: new Date(Date.UTC(2026, 11, 6, 10, 2, 0)).toISOString(),
};

describe("G50: the same failure of this run is not repaired a second time", () => {
  it("never repeats the way setup used: the repair starts at the next way, other ways only, and keeps the first reason", async () => {
    const { promise, spawn, logs } = runWith({}, [setupNotice]);
    const ledger = await promise;
    const calls = (
      spawn.mock.calls as unknown as Array<[string, string[], { env: Record<string, string> }]>
    ).map((call) => call[2].env);
    // The next way ran (pip only without a cache); the plain first way did not. It ended clean and the row said the same,
    // so the third way (every pin re-verified, the same phase again) is not run for nothing.
    expect(calls).toHaveLength(1);
    for (const env of calls) expect(env["FRIDAY_PIP_ONLY"]).toBe("1");
    expect(logs.filter((line) => /starting at the next way/.test(line))).toHaveLength(1);
    expect(logs.filter((line) => /trying another way/.test(line))).toHaveLength(1);
    expect(logs.filter((line) => /not trying: every pin re-verified/.test(line))).toHaveLength(1);
    expect(logs.join("\n")).not.toMatch(/not repeating/);
    expect(ledger.rows[0]).toMatchObject({
      id: "onnx-runtime",
      state: "STILL BROKEN",
      why: "no fitting wheel for this Python",
    });
    expect(ledger.actions["runtimes"].attempts.map((a: { result: string }) => a.result)).toEqual([
      "failed",
      "skipped",
    ]);
  });

  it("with every way used in this run nothing starts again", async () => {
    const first = runWith({}, []);
    await first.promise;
    // The first way ended clean and the row stayed as it was: the two repeats of the same phase are on record as skipped.
    expect(first.spawn).toHaveBeenCalledTimes(1);
    const used = engine.readLedger({ root });
    expect(used.actions.runtimes.attempts.map((a: { result: string }) => a.result)).toEqual([
      "failed",
      "skipped",
      "skipped",
    ]);
    const again = runWith({}, []);
    await again.promise;
    expect(again.spawn).not.toHaveBeenCalled();
  });

  it("repairs as before when the failure is older than this run, or --force asks for it", async () => {
    const older = { ...setupNotice, at: new Date(Date.UTC(2026, 11, 6, 9, 0, 0)).toISOString() };
    const first = runWith({}, [older]);
    await first.promise;
    expect(first.spawn).toHaveBeenCalled();
    const forced = runWith({ FRIDAY_FORCE: "1" }, [setupNotice], "build-20261206100000-2");
    await forced.promise;
    expect(forced.spawn).toHaveBeenCalled();
  });

  it("records the open item under the notice id setup used, so the build lists it once", async () => {
    const { promise, recorded } = runWith({}, [setupNotice]);
    await promise;
    expect(recorded[0]).toMatchObject({ id: "package:onnxruntime-gpu" });
  });
});

describe("G52: an optional item that blocks nothing is a NOTICE", () => {
  const ledger = {
    rows: [
      {
        id: "ollama-running",
        name: "Optional thing",
        state: "STILL BROKEN",
        blocker: false,
        why: "w",
        next: "n",
      },
      {
        id: "b",
        name: "Electron binary",
        state: "STILL BROKEN",
        blocker: true,
        why: "w",
        next: "n",
      },
      {
        id: "wake-embed",
        name: "Wake word model",
        state: "STILL BROKEN",
        blocker: false,
        why: "w",
        next: "n",
      },
    ],
  };
  it("the closing table and the count line say NOTICE for it and STILL BROKEN only for a blocker", () => {
    const text = engine.closingTable(ledger, { width: 81, optionalAsNotice: true });
    expect(text).toMatch(/^NOTICE\s+Optional thing/m);
    expect(text).toMatch(/^STILL BROKEN\s+Electron binary/m);
    expect(text.split("\n").at(-1)).toBe("FIXED 0  STILL BROKEN 1  NOTICE 1  NEEDS YOU 0");
    // A later item (FRIDAY installs it from Install Manager / Models) is neither a row nor a count of this table.
    expect(text).not.toContain("Wake word model");
    // The engine's own table keeps its words for a caller that does not ask.
    expect(engine.closingTable(ledger, { width: 81 }).split("\n").at(-1)).toBe(
      "FIXED 0  STILL BROKEN 3  NOTICE 0  NEEDS YOU 0",
    );
  });

  it("the step row is a NOTICE that does not fail the run, a blocker is STILL BROKEN and fails it", () => {
    const optional = doctor.sliceOutcome([ledger.rows[0]], { strict: false });
    expect(optional).toMatchObject({ state: "NOTICE", ok: false, notice: true });
    const strict = doctor.sliceOutcome([ledger.rows[0]], { strict: true });
    expect(strict.state).toBe("STILL BROKEN");
    const blocker = doctor.sliceOutcome([ledger.rows[1]], { strict: false });
    expect(blocker).toMatchObject({ state: "STILL BROKEN", notice: false, ok: false });
  });

  it("DOCTOR PASS never prints beside a blocker that is still broken", () => {
    const source = read("scripts/doctor.cjs");
    expect(source).toMatch(/if \(failed\.length \|\| blockers \|\| blockerList\.length\) \{/);
  });
});

describe("G53 and G61: one item, one row of NOTICES LEFT", () => {
  const phases = [{ name: "manifest", status: "ok", detail: "ok" }];
  const options = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
  const lines = (notices: unknown[], ledger: unknown) =>
    pipeline.readySummary(options, { ok: true, phases, notices }, "/c", undefined, {
      env: { FRIDAY_COLUMNS: "80" },
      ledger,
      runId: "build-20261206100000-1",
    }) as string[];

  it("the Doctor row of the ONNX Runtime and the setup notice of its GPU build are one item", () => {
    const ledger = {
      runId: "build-20261206100000-1",
      rows: [{ ...ortRow, state: "STILL BROKEN", why: "no wheel", next: "x" }],
    };
    const out = lines(
      [{ id: "package:onnxruntime-gpu", label: "ONNX Runtime GPU build", reason: "no wheel" }],
      ledger,
    );
    const text = out.join("\n");
    // It is a later item: one row of the LATER block, no row of NOTICES LEFT, and counted once.
    expect(text).toMatch(/NOTICES LEFT\s+none/);
    expect(text.replace(/\s+/g, " ")).toContain(
      "1 item installs later from FRIDAY > Install Manager / Models",
    );
    expect(text).not.toContain("ONNX Runtime GPU build");
    expect(text.match(/ONNX Runtime build/g)).toHaveLength(1);
  });

  it("an item setup printed as a NOTICE (explicit state) is listed under LATER, not hidden as 'left out'", () => {
    const text = lines(
      [
        { id: "wake-embed", label: "wake-embed", reason: "not finished", state: "notice" },
        {
          id: "hinglish-ear-pro",
          label: "hinglish-ear-pro",
          reason: "not planned",
          state: "notice",
        },
      ],
      null,
    ).join("\n");
    expect(text.replace(/\s+/g, " ")).toContain(
      "2 items install later from FRIDAY > Install Manager / Models",
    );
    expect(text).toMatch(/NOTICES LEFT\s+none/);
    const later = text.slice(text.indexOf("LATER, IN FRIDAY > Install Manager / Models"));
    expect(later).toContain("- wake-embed");
    expect(later).toContain("- hinglish-ear-pro");
    expect(later).not.toMatch(/not planned|FAILED|NOTICE|STILL BROKEN/);
    expect(text).not.toContain("left out on purpose");
  });
});

describe("G55 and G54: the pack rows print once per run, the wheels close as one row", () => {
  const sink = () => {
    const chunks: string[] = [];
    return { isTTY: false, columns: 80, write: (c: string) => chunks.push(c) && true, chunks };
  };
  const packs = (reporter: { progress: (e: unknown) => void; end: () => void }) => {
    for (const id of ["python-embed", "get-pip", "node-win"])
      reporter.progress({ kind: "cached", id, bytes: 10_000_000 });
    reporter.progress({ kind: "plan", count: 2, bytes: 4_000_000 });
    for (let i = 1; i <= 2; i += 1)
      reporter.progress({ kind: "wheel", index: i, count: 2, bytes: 2_000_000, cached: true });
    reporter.progress({
      kind: "done",
      count: 2,
      bytes: 4_000_000,
      downloaded: 0,
      downloadedBytes: 0,
      seconds: 1,
    });
    reporter.end();
  };

  it("the first stage prints every row; a later stage of the same run prints one summary line", () => {
    const env = { FRIDAY_RUN_ID: `build-20261206-${process.pid}` };
    const first = sink();
    packs(stage.createStageReporter({ stream: first, env, seen: stage.stageRowsSeen(env) }));
    const firstText = first.chunks.join("");
    expect(firstText).toContain("python-embed");
    expect(firstText).toContain("python wheels");
    expect(firstText).toContain("copied from cache");
    expect(firstText.split("\n").filter((l) => l.includes("python wheels"))).toHaveLength(1);
    const second = sink();
    packs(stage.createStageReporter({ stream: second, env, seen: stage.stageRowsSeen(env) }));
    const secondText = second.chunks.join("").trim();
    expect(secondText.split("\n")).toEqual(["3 packs and 2 wheels ready (34.0 MB)"]);
    rmSync(path.join(tmpdir(), `friday-stage-rows-${env.FRIDAY_RUN_ID}.marker`), { force: true });
  });

  it("writing a marker removes markers older than a day, and clear() removes this run's marker", () => {
    const env = { FRIDAY_RUN_ID: `build-20261206-clear-${process.pid}` };
    const stale = path.join(tmpdir(), `friday-stage-rows-build-stale-${process.pid}.marker`);
    const fresh = path.join(tmpdir(), `friday-stage-rows-build-fresh-${process.pid}.marker`);
    const mine = path.join(tmpdir(), `friday-stage-rows-${env.FRIDAY_RUN_ID}.marker`);
    try {
      writeFileSync(stale, "1");
      writeFileSync(fresh, "1");
      const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      utimesSync(stale, old, old);
      const seen = stage.stageRowsSeen(env);
      seen.mark();
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(mine)).toBe(true);
      seen.clear();
      expect(existsSync(mine)).toBe(false);
      expect(() => stage.stageRowsSeen({}).clear()).not.toThrow();
    } finally {
      for (const f of [stale, fresh, mine]) rmSync(f, { force: true });
    }
  });

  it("with no run id every stage prints its rows", () => {
    const out = sink();
    packs(stage.createStageReporter({ stream: out, env: {}, seen: stage.stageRowsSeen({}) }));
    expect(out.chunks.join("")).toContain("python-embed");
  });
});

describe("G57 and G58: the brand line prints once, the Character check names a real file", () => {
  it("the afterPack and afterSign hooks announce an executable once", () => {
    expect(read("scripts/brand-windows.cjs")).toMatch(/if \(!announced\.has\(executable\)\)/);
  });
  it("checks resources\\character\\friday\\base.png, which public/character ships", () => {
    const source = read("scripts/verify-build.cjs");
    expect(source).toContain('"character", "friday", "base.png"');
    expect(read("electron-builder.yml")).toContain("from: public/character");
  });
});

describe("G60: the llama.cpp engine of FRIDAY's own folder is found", () => {
  it("reads <root>/runtime/engines/llama.cpp/b13023-cuda-13.5 as b13023 without FRIDAY_ROOT", () => {
    const dir = path.join(root, "runtime", "engines", "llama.cpp", "b13023-cuda-13.5");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, process.platform === "win32" ? "llama-server.exe" : "llama-server"),
      "x",
    );
    const found = runners.detectInstalled({ find: () => null, root, env: {} });
    expect(found.llamacpp).toBe("b13023");
  });
});

describe("G59 and G51: Tesseract in its install folder, and a command that can fix the ear", () => {
  it("the registry probe looks in the Tesseract-OCR folder setup checks", () => {
    expect(read("scripts/env-registry.cjs")).toContain('"Tesseract-OCR", "tesseract.exe"');
  });
  it("the unplanned ear names a command that is not Doctor itself", () => {
    const source = read("scripts/voice-stack.cjs");
    // a derived ear nobody pinned is a later install from inside FRIDAY: no command, never Doctor itself
    expect(source).toContain("install later from FRIDAY > Install Manager / Models");
    expect(source).not.toContain("the setup resolves it: run npm run doctor");
    expect(source).not.toContain("not planned yet, the setup resolves it");
  });
});
