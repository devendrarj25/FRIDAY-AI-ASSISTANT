/**
 * Doctor and setup are two commands (SU5 D9): setup never calls Doctor, and Doctor has no "inside setup" branch any more.
 * Step 2 of Doctor probes `check-environment.cjs --json` and repairs through the fix engine; a broken row is always
 * probed (no "verified a moment ago" shortcut from a run flag). The voice stack prints through ONE formatter. The
 * check-environment flag that setup's last step still uses (`--summary --in-setup`, report only) is pinned by its source,
 * because that script has a top-level return and cannot be required.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const doctorMod = require_(path.join(root, "scripts/doctor.cjs"));
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
const consoleTable = require_(path.join(root, "scripts/console-table.cjs"));
const env = read("scripts/check-environment.cjs");
const doctor = read("scripts/doctor.cjs");

describe("check-environment --in-setup (setup's report-only last step)", () => {
  it("reads the flag once and documents it", () => {
    expect(env).toContain('const inSetup = process.argv.includes("--in-setup");');
    expect(env).toContain("--in-setup");
  });

  it("prints the count line instead of the list of names when it runs inside another command", () => {
    expect(env).toContain("if (noticed.length && inSetup) {");
    expect(env).toContain("setupNotices.childSummaryLine(noticed.length)");
    expect(notices.childSummaryLine(3)).toMatch(/^\[FRIDAY\] 3 items open, listed at the end$/);
  });

  it("answers Doctor with one JSON document and nothing else (the probe of step 2)", () => {
    expect(env).toContain('process.argv.includes("--json")');
  });
});

describe("Doctor has no in-setup branch", () => {
  it("the source never reads --in-setup, the setup run flag or the in-setup environment", () => {
    expect(doctor).not.toMatch(/in-setup|inSetup|FRIDAY_DOCTOR_IN_SETUP|FRIDAY_SETUP_RUN/);
    expect(doctorMod.environmentRanInSetup).toBeUndefined();
  });

  it("prepareRun ignores a leftover --in-setup argument", () => {
    const env2: Record<string, string> = {};
    doctorMod.prepareRun(env2, ["node", "doctor.cjs", "--in-setup"]);
    expect(env2["FRIDAY_DOCTOR_IN_SETUP"]).toBeUndefined();
    expect(env2["FRIDAY_SUMMARY_OWNER"]).toBe("doctor");
  });

  it("step 2 probes check-environment with --json and passes no --fix and no table flag", () => {
    expect(doctor).toMatch(/check-environment\.cjs"\)?,?\s*"--json"/);
    expect(doctor).not.toContain('"--fix"');
    expect(doctor).not.toContain("insideAnotherCommand");
  });

  it("setup never calls Doctor: the closing step is check-environment (report only) and the result table", () => {
    const ps1 = read("scripts/setup-windows.ps1");
    expect(ps1).not.toMatch(/doctor\.cjs/);
    expect(ps1).toMatch(/check-environment\.cjs --summary --in-setup/);
  });

  it("the open list is printed by the command that owns it, once", () => {
    expect(doctor).toContain("setupNotices.summaryLinesOnce(openItems, {");
    expect(doctor).toContain('owner: "doctor"');
    const lines = doctor.split("\n").filter((line) => /summaryLinesOnce|summaryLines\(/.test(line));
    expect(lines.length).toBe(1);
  });
});

describe("a broken or planned-skip row is judged by the notices, not by a run flag", () => {
  const open = (id: string, label: string, extra: object = {}) => ({
    id,
    kind: "model",
    label,
    reason: "missing",
    ...extra,
  });
  const quiet = { stamps: { fresh: () => null, record: () => true, clear: () => true } };
  const go = async (envVars: Record<string, string>, list: object[]) => {
    const lines: string[] = [];
    const result = await doctorMod.runDoctor(
      [{ name: "dependencies", run: () => ({ status: 0 }), tier: "blocker" }],
      (l: string) => lines.push(l),
      envVars,
      { readNotices: () => list, platform: "linux", ...quiet },
    );
    return { lines, result };
  };

  it("Doctor on its own prints the table and the closing line with the real open count", async () => {
    const { lines } = await go({}, [open("model:a", "A"), open("model:b", "B")]);
    expect(lines).toContain("FRIDAY Doctor");
    const text = lines.join(" ").replace(/\s+/g, " ");
    expect(text).toContain(
      "DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine. 2 items install later from FRIDAY > Install Manager / Models.",
    );
    // The later items are one short list, never a notice or a count of notices.
    expect(text).toContain(
      "Later, in FRIDAY > Install Manager / Models: [FRIDAY] - A (a) [FRIDAY] - B (b)",
    );
    expect(text).not.toMatch(/notices? open|STILL BROKEN|NOTICE/);
  });

  it("a candidate item is optional unless its switch is on; a training-kit item counts unless it is turned off (=0)", async () => {
    const cand = open("voice:hinglish-ear-trelis", "Voice model: Hinglish large ear (candidate)");
    const train = open("other:training-envs-brain", "Training kit: brain");
    const real = open("model:a", "A");
    const list = [cand, train, real];
    expect(probes.withoutOptionalGroups(list, {})).toEqual([train, real]);
    expect(probes.withoutOptionalGroups(list, { FRIDAY_SETUP_TRAINING: "0" })).toEqual([real]);
    expect(probes.withoutOptionalGroups(list, { FRIDAY_SETUP_CANDIDATES: "1" })).toEqual([
      cand,
      train,
      real,
    ]);
    expect(probes.withoutOptionalGroups(list, { FRIDAY_SETUP_TRAINING: "1" })).toEqual([
      train,
      real,
    ]);
    const off = await go({ FRIDAY_SETUP_TRAINING: "0" }, list);
    expect(off.lines.join(" ").replace(/\s+/g, " ")).toContain(
      "1 item installs later from FRIDAY > Install Manager / Models",
    );
    const byDefault = await go({}, list);
    expect(byDefault.lines.join(" ").replace(/\s+/g, " ")).toContain(
      "2 items install later from FRIDAY > Install Manager / Models",
    );
  });

  it("a skipped-by-plan model item never turns a reused row into a NOTICE", async () => {
    const lines: string[] = [];
    const result = await doctorMod.runDoctor(
      [
        {
          name: "speech, voice and chat models",
          run: () => ({ status: 0 }),
          tier: "notice",
          stamp: "models",
        },
      ],
      (l: string) => lines.push(l),
      {},
      {
        readNotices: () => [
          open("model:x", "X", { intentional: true, reason: "the plan chose another size" }),
        ],
        stamps: { fresh: () => ({ minutes: 1 }), record: () => {}, clear: () => {} },
        platform: "linux",
      },
    );
    expect(result.rows[0].notice).toBeUndefined();
    expect(result.rows[0].state).toBe("KEPT");
    expect(lines.join("\n")).not.toContain("NOTICE");
  });
});

describe("the voice stack is ONE formatter: STATE | ROW | DETAIL at the console width", () => {
  const rows = [
    { layer: "disk", name: "stt-base", state: "PASS", detail: "on disk" },
    { layer: "disk", name: "smart-turn", state: "INFO", detail: "not on disk" },
    { layer: "disk", name: "hindi-ear", state: "WARN", detail: "missing" },
    { layer: "engine", name: "vad", state: "INFO", detail: "active energy-vad" },
    { layer: "language", name: "hindi ears (STT)", state: "INFO", detail: "no engine" },
    { layer: "language", name: "english ears (STT)", state: "PASS", detail: "ok" },
  ];

  it("lists only a WARN (printed NOTICE) or a FAIL (printed FAILED) row, then the count with the INFO rows folded in", () => {
    const lines: string[] = doctorMod.voiceStackLines(rows, { env: { FRIDAY_COLUMNS: "100" } });
    const text = lines.join("\n");
    expect(lines[0]).toMatch(/^STATE\s+ROW\s+DETAIL$/);
    expect(text).toMatch(/NOTICE\s+hindi-ear\s+missing/);
    expect(text).not.toMatch(/\bINFO\b|\bWARN\b|\bPASS\b/);
    expect(text).not.toMatch(/smart-turn|energy-vad/);
    expect(lines).toContain("6 rows: 2 kept, 0 failed, 1 notice, 3 noted");
    // The noted rows are not shown, so the summary says where each one is listed.
    expect(text).toMatch(/the 3 noted rows are facts about this PC, not faults: FRIDAY_VERBOSE=1/);
    expect(text).not.toMatch(/skipped/i);
    const failing = doctorMod.voiceStackLines([
      { layer: "disk", name: "a", state: "FAIL", detail: "x" },
    ]);
    expect(failing.join("\n")).toMatch(/FAILED\s+a\s+x/);
    expect(failing.at(-1)).toBe("1 rows: 0 kept, 1 failed, 0 notice");
  });

  it("a clean stack is exactly the count line", () => {
    expect(
      doctorMod.voiceStackLines([{ layer: "disk", name: "a", state: "PASS", detail: "ok" }]),
    ).toEqual(["1 rows: 1 kept, 0 failed, 0 notice"]);
  });

  it("FRIDAY_VERBOSE=1 lists every row; the step reads the rows as data and falls back to the plain listing", () => {
    const all = doctorMod.voiceStackLines(rows, { verbose: true }).join("\n");
    expect(all).toMatch(/KEPT\s+stt-base/);
    expect(all).toMatch(/KEPT\s+smart-turn/);
    expect(all).not.toMatch(/SKIPPED/);
    expect(doctor).toContain('"--json"');
    expect(doctor).toMatch(/detailRows\(env\) \? \[\] : \["--summary"\]/);
  });

  it("no line is wider than the line width, at 60 and at 100 columns", () => {
    const long = [
      {
        layer: "disk",
        name: "a-very-long-voice-model-name-that-wraps",
        state: "WARN",
        detail: `missing ${"sources: huggingface.co ".repeat(6)}`,
      },
    ];
    for (const columns of ["60", "100"]) {
      const lines: string[] = doctorMod.voiceStackLines(long, { env: { FRIDAY_COLUMNS: columns } });
      const limit = consoleTable.lineWidth({ FRIDAY_COLUMNS: columns });
      for (const line of lines)
        expect(consoleTable.displayWidth(line), line).toBeLessThanOrEqual(limit);
    }
  });
});
