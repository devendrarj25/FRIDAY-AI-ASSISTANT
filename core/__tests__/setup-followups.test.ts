/**
 * Follow-ups of the setup, Doctor and build output: step 11 repairs only what is broken (and says so in one line when
 * nothing is), the packs stage leaves its own verified stamp, a tidied installer shows only its live line, the setup
 * result table says `kept (verified N min ago)` for a stage that was skipped because it was verified, and Doctor names who
 * verified a reused row (the build, setup, or the last run).
 */
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const probes = require_("../../scripts/doctor-probes.cjs");
const stamp = require_("../../scripts/verified-stamp.cjs");
const notices = require_("../../scripts/setup-notices.cjs");
const stage = require_("../../scripts/stage-toolchain.cjs");
const doctor = require_("../../scripts/doctor.cjs");
const ui = require_("../../scripts/live-console.cjs");

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-followups-"));
  dirs.push(dir);
  return dir;
};
const NOW = Date.parse("2026-11-29T10:00:00Z");
const MIN = 60000;

type Row = Record<string, unknown>;
const row = (over: Row): Row => ({
  name: "x",
  ok: false,
  required: true,
  group: "local-models",
  ...over,
});

describe("1. step 11 repairs only what is broken", () => {
  const step = (over: Row) =>
    probes.pythonRepairStep({ supportsPhase: true, win: true, ...over }) as {
      count: number;
      phases: string[];
      args: string[];
    } | null;

  it("runs setup-python zero times when nothing is broken", () => {
    expect(step({})).toBeNull();
    expect(step({ brokenPython: [], brokenModels: [] })).toBeNull();
    // A planned skip is never broken.
    expect(
      step({ brokenModels: [row({ noticeId: "friday-core-e4b", intentional: true })] }),
    ).toBeNull();
    // Off Windows the model rows are not repaired here at all.
    expect(step({ win: false, brokenModels: [row({ noticeId: "stt-small" })] })).toBeNull();
  });

  it("runs exactly the broken phase when one is broken, and never the whole block", () => {
    const one = step({ brokenModels: [row({ noticeId: "stt-small" })] });
    expect(one?.args).toEqual(["--phase", "voice-models"]);
    expect(one?.count).toBe(1);
    // The phase the check names itself wins over the guess from the id.
    expect(step({ brokenModels: [row({ phase: "voice-packs", noticeId: "x" })] })?.args).toEqual([
      "--phase",
      "voice-packs",
    ]);
    // A broken Python package brings the runtimes phase first and nothing else.
    expect(step({ brokenPython: [row({ group: "python-packages" })] })?.args).toEqual([
      "--phase",
      "runtimes",
    ]);
    const two = step({
      brokenPython: [row({ group: "python-packages" })],
      brokenModels: [row({ noticeId: "bge-m3" }), row({ noticeId: "stt-small" })],
    });
    expect(two?.args).toEqual(["--phase", "runtimes,local-models,voice-models"]);
    expect(two?.count).toBe(3);
  });

  it("says in one line that nothing needed repair, with how long ago the phases were verified", () => {
    const dir = folder();
    stamp.record("runtimes", { root: dir, now: NOW - 21 * MIN, fingerprint: "pc" });
    stamp.record("voice-models", { root: dir, now: NOW - 3 * MIN, fingerprint: "pc" });
    stamp.record("environment", { root: dir, now: NOW - 60 * MIN, fingerprint: "pc" });
    const stamps = stamp.readStamps({ root: dir, now: NOW, fingerprint: "pc" });
    expect(probes.repairIdleLine(stamps, { now: NOW })).toBe(
      "[FRIDAY] ok  repair  nothing to repair (verified 21 min ago)",
    );
    expect(probes.repairIdleLine({}, { now: NOW })).toBe(
      "[FRIDAY] ok  repair  nothing to repair (checked just now)",
    );
    // A stamp older than the window is not counted as verified.
    const old = { runtimes: { at: new Date(NOW - 500 * MIN).toISOString(), by: "setup" } };
    expect(probes.repairIdleLine(old, { now: NOW, minutes: 360 })).toBe(
      "[FRIDAY] ok  repair  nothing to repair (checked just now)",
    );
  });

  it("is wired in check-environment: the repair step and the idle line come from the probes, rows carry their phase", () => {
    const src = read("scripts/check-environment.cjs");
    expect(src).toContain("probes.pythonRepairStep(");
    expect(src).toContain("probes.repairIdleLine(");
    expect(src).toMatch(/phase: job\.phase/);
    // The old unconditional condition is gone.
    expect(src).not.toMatch(/if \(brokenPython\.length \|\| \(win && brokenModels\.length\)\)/);
  });
});

describe("2. the packs stage records its own verified stamp", () => {
  it("counts packs and wheels as installed, kept and skipped", () => {
    expect(
      stage.stampCounts({
        packs: 6,
        cachedPacks: 4,
        wheels: { count: 50, downloaded: 10 },
      }),
    ).toEqual({ installed: 12, kept: 44, skipped: 0 });
    expect(stage.stampCounts({ packs: 3, cachedPacks: 3 })).toEqual({
      installed: 0,
      kept: 3,
      skipped: 0,
    });
  });

  it("recordStamp writes exe-packs with the counts, by the owner of this command", () => {
    const dir = folder();
    const ok = stage.recordStamp(
      { staged: new Array(6).fill({}), wheelhouse: { wheels: 50 } },
      { cachedPacks: 4, wheels: { count: 50, downloaded: 10 } },
      { root: dir, env: { FRIDAY_SUMMARY_OWNER: "setup" } },
    );
    expect(ok).toBe(true);
    const hit = stamp.fresh("exe-packs", 360, { root: dir });
    expect(hit).toMatchObject({ by: "setup", counts: { installed: 12, kept: 44, skipped: 0 } });
    // A switched-off staging records nothing.
    expect(stage.recordStamp({ skipped: true }, {}, { root: dir })).toBe(false);
  });

  it("is called by the command line run, and the PowerShell script no longer stamps it a second time", () => {
    expect(read("scripts/stage-toolchain.cjs")).toMatch(/recordStamp\(result/);
    expect(read("scripts/setup-windows.ps1")).not.toContain("Save-StageStamp 'exe-packs'");
  });
});

describe("3. a tidied installer shows only its live line", () => {
  const fakeStream = () => {
    const out: string[] = [];
    return {
      out,
      isTTY: true,
      columns: 100,
      write: (text: string) => {
        out.push(String(text));
        return true;
      },
    };
  };
  const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  const run = async (script: string, env: Record<string, string>, tidy = true) => {
    const stream = fakeStream();
    const base: Record<string, string | undefined> = { ...process.env, ...env };
    if (!("FRIDAY_VERBOSE" in env)) delete base["FRIDAY_VERBOSE"];
    const result = await ui.runLive({
      label: "fake winget",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: base,
      tidy,
    });
    return { text: plain(stream.out.join("")), result };
  };
  const SAY =
    "console.log('Found Git [Git.Git] Version 2.50'); console.log('Starting package install...');";

  it("hides the readable lines of a successful step by default", async () => {
    const { text } = await run(`${SAY} process.exit(0);`, {});
    expect(text).not.toContain("Found Git");
    expect(text).not.toContain("Starting package install");
  });

  it("FRIDAY_VERBOSE=1 shows them", async () => {
    const { text } = await run(`${SAY} process.exit(0);`, { FRIDAY_VERBOSE: "1" });
    expect(text).toContain("Found Git [Git.Git] Version 2.50");
  });

  it("a failed step still prints what the installer said, so the reason is never lost", async () => {
    const { text, result } = await run(`${SAY} process.exit(5);`, {});
    expect(result.status).toBe(5);
    expect(text).toContain("Found Git [Git.Git] Version 2.50");
    expect(text).toContain("× fake winget  FAILED (exit 5)");
  });

  it("an untidied command is not touched", async () => {
    const { text } = await run(`${SAY} process.exit(0);`, {}, false);
    expect(text).toContain("Found Git");
  });
});

describe("4. a stage skipped because it was verified says so in the result table", () => {
  it("shows kept (verified N min ago) for a stamp older than this run, and counts for a stamp of this run", () => {
    const dir = folder();
    stamp.record("runtimes", {
      root: dir,
      now: NOW - 40 * MIN,
      fingerprint: stamp.hardwareFingerprint(),
      counts: { installed: 0, kept: 30 },
    });
    stamp.record("voice-models", {
      root: dir,
      now: NOW - 2 * MIN,
      fingerprint: stamp.hardwareFingerprint(),
      counts: { installed: 3, kept: 5, skipped: 1 },
    });
    const lines = notices.resultLines({
      root: dir,
      since: new Date(NOW - 10 * MIN).toISOString(),
      env: {},
      now: NOW,
    }) as string[];
    // The reused stage keeps its stamp's counts in the table and says how long ago it was verified in the reasons table.
    const python = lines.find((l) => l.startsWith("Python packages and runtimes")) ?? "";
    expect(python.trim().split(/\s+/).slice(-5)).toEqual(["0", "30", "0", "0", "0"]);
    expect(lines.some((l) => /^KEPT\s+Python packages/.test(l))).toBe(true);
    expect(lines.join("\n")).toMatch(/verified 40 min\s+ago|verified 40 min ago/);
    // A stage of this run shows its own counts and is not listed as reused.
    const voice = lines.find((l) => l.startsWith("Voice packs and models")) ?? "";
    expect(voice.trim().split(/\s+/).slice(-5)).toEqual(["3", "5", "1", "0", "0"]);
    expect(lines.some((l) => /^KEPT\s+Voice packs and models/.test(l))).toBe(false);
    // A stage with no tally and no stamp is SKIPPED with its reason, never `not run` and never a dash.
    expect(
      lines
        .find((l) => l.startsWith("Agent tools"))
        ?.trim()
        .split(/\s+/)
        .slice(-5),
    ).toEqual(["0", "0", "1", "0", "0"]);
    expect(lines.some((l) => /^SKIPPED\s+Agent tools/.test(l))).toBe(true);
    expect(lines.join("\n")).not.toContain("not run");
    // Every row of the table ends on the same column: the numbers are right-aligned.
    const rows = lines.filter((l) => /\d+\s+\d+\s+\d+\s+\d+\s+\d+$/.test(l));
    expect(rows).toHaveLength(11);
    expect(new Set(rows.map((l) => l.length)).size).toBe(1);
  });

  it("resultTable names the age in the reasons table and keeps the NEEDS YOU column", () => {
    const lines = notices.resultTable({
      stamps: {},
      earlier: { toolchain: { at: new Date(NOW - 125 * MIN).toISOString(), by: "setup" } },
      now: NOW,
      notices: [],
      width: 200,
    }) as string[];
    expect(lines[0]).toMatch(/NEEDS YOU$/);
    const first = lines.find((l) => /^KEPT\s+Toolchain/.test(l)) ?? "";
    expect(first).toContain("verified 2 h ago");
  });
});

describe("5. Doctor names who verified a reused row", () => {
  const run = async (env: Record<string, string>) => {
    const lines: string[] = [];
    const stamps = {
      fresh: () => ({ minutes: 7, by: "setup" }),
      record: () => true,
      clear: () => true,
      line: (hit: { by: string; minutes: number }) =>
        `[FRIDAY] ok       verified by ${hit.by} ${hit.minutes} min ago`,
    };
    await doctor.runDoctor(
      [
        {
          name: "environment check and repair",
          stamp: "environment",
          run: () => ({ status: 0 }),
          tier: "blocker",
        },
      ],
      (line: string) => lines.push(line),
      env,
      {
        readNotices: () => [],
        recordNotice: () => {},
        clearNotice: () => {},
        probe: async () => [],
        stamps,
      },
    );
    return lines.join("\n");
  };
  const kept = (who: string) =>
    new RegExp(`KEPT {3}environment check and repair {2}verified by ${who} 7 min ago`);

  it("follows the command that started the run", async () => {
    expect(await run({ FRIDAY_SUMMARY_OWNER: "build" })).toMatch(kept("the build"));
    expect(await run({ FRIDAY_SUMMARY_OWNER: "setup" })).toMatch(kept("setup"));
    expect(await run({ FRIDAY_RUN_BY: "setup" })).toMatch(kept("setup"));
    expect(await run({})).toMatch(kept("the last run"));
    // Setup no longer runs Doctor: the old in-setup flag credits nobody.
    expect(await run({ FRIDAY_SETUP_RUN: "1" })).toMatch(kept("the last run"));
  });

  it("the one printed line names the same owner", async () => {
    expect(await run({ FRIDAY_SUMMARY_OWNER: "build" })).toContain(
      "verified by the build 7 min ago",
    );
    expect(await run({})).toContain("verified by the last run 7 min ago");
  });

  it("a stamp written minutes ago is credited to the command that started this run, and says `a moment ago` under a minute", async () => {
    const text = async (env: Record<string, string>) => {
      const lines: string[] = [];
      await doctor.runDoctor(
        [
          {
            name: "voice files load and speak",
            stamp: "voice-files",
            run: () => ({ status: 0 }),
            tier: "notice",
          },
        ],
        (line: string) => lines.push(line),
        env,
        {
          readNotices: () => [],
          recordNotice: () => {},
          clearNotice: () => {},
          probe: async () => [],
          stamps: {
            fresh: () => ({ minutes: 0, by: "doctor" }),
            record: () => true,
            clear: () => true,
          },
        },
      );
      return lines.join("\n");
    };
    const build = await text({ FRIDAY_SUMMARY_OWNER: "build" });
    expect(build).toContain("verified by the build a moment ago");
    expect(build).not.toContain("setup a moment ago");
    expect(await text({ FRIDAY_SUMMARY_OWNER: "setup" })).toContain(
      "verified by setup a moment ago",
    );
  });

  it("verifiedByLabel is exported and pure", () => {
    expect(doctor.verifiedByLabel({ FRIDAY_SUMMARY_OWNER: "build" })).toBe("the build");
    expect(doctor.verifiedByLabel({})).toBe("the last run");
  });
});
