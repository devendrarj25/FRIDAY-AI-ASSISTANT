/**
 * `check-environment.cjs --fix --in-setup` (a run started inside setup or Doctor): the rows are still written to the notice
 * record and the table prints once, but the list of open items is not repeated by this step. The command that owns the
 * closing block (setup's result table, Doctor's last block) prints the list once. `check-environment.cjs` has a top-level
 * return and cannot be required, so the flag is pinned by its source and the wording by the shared helper.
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
const env = read("scripts/check-environment.cjs");
const doctor = read("scripts/doctor.cjs");

describe("check-environment --in-setup", () => {
  it("reads the flag once and documents it next to --fix", () => {
    expect(env).toContain('const inSetup = process.argv.includes("--in-setup");');
    expect(env).toContain("--fix --in-setup");
  });

  it("prints the count line instead of the list of names, in the closing block and in the failure block", () => {
    expect(env).toContain("if (noticed.length && inSetup) {");
    expect(env).toContain("say(setupNotices.childSummaryLine(noticed.length));");
    expect(env).toMatch(/inSetup\s*\?\s*setupNotices\.childSummaryLine\(noticed\.length\)/);
    expect(notices.childSummaryLine(3)).toBe("[friday] 3 item(s) open, listed at the end");
  });

  it("still records every row as a notice and re-runs the check with the flag after the repair", () => {
    expect(env.indexOf("recordRowNotices();")).toBeGreaterThan(
      env.indexOf("function recordRowNotices"),
    );
    // only --fix is dropped for the second pass, so --in-setup reaches it and the table prints once
    expect(env).toContain('process.argv.slice(2).filter((a) => a !== "--fix")');
  });

  it("keeps the names list for a run that is not inside another command", () => {
    expect(env).toContain("NOTICE: ${noticed.length} item(s) could not be finished here.");
  });
});

describe("Doctor prints the list of open items once", () => {
  it("its environment step passes --in-setup, so only Doctor's own closing block lists the items", () => {
    expect(doctor).toMatch(/"--fix",\s*\/\/[^\n]*\n\s*"--in-setup",/);
    expect(doctor).toContain('setupNotices.summaryLinesOnce(open, { env, owner: "doctor" })');
    const lines = doctor.split("\n").filter((line) => /summaryLinesOnce|summaryLines\(/.test(line));
    expect(lines.length).toBe(1);
  });
});

describe("doctor --in-setup (stage 9 already checked the environment)", () => {
  const open = (id: string, label: string, extra: object = {}) => ({
    id,
    kind: "model",
    label,
    reason: "missing",
    ...extra,
  });
  const run = (env: Record<string, string>, notices: object[], environmentRan = true) => {
    const lines: string[] = [];
    const ran: string[] = [];
    const steps = [
      {
        name: "dependencies",
        run: () => (ran.push("dependencies"), { status: 0 }),
        tier: "blocker",
      },
      {
        name: "environment check and repair",
        run: () => (ran.push("environment"), { status: 0 }),
        tier: "blocker",
        skipInSetup: true,
      },
    ];
    const result = doctorMod.runDoctor(steps, (l: string) => lines.push(l), env, {
      readNotices: () => notices,
      environmentRan: () => environmentRan,
      platform: "linux",
    });
    return { lines, ran, result };
  };

  it("skips step 2 and prints one compact summary instead of the table and the list", () => {
    const { lines, ran } = run({ FRIDAY_DOCTOR_IN_SETUP: "1" }, [
      open("model:a", "A"),
      open("model:b", "B"),
    ]);
    expect(ran).toEqual(["dependencies"]);
    expect(lines).toContain(
      "DOCTOR PASS - ready to build; 2 item(s) open, listed in the table below",
    );
    expect(lines.join("\n")).not.toContain("FRIDAY Doctor");
    expect(lines.join("\n")).not.toContain("could not be finished");
  });

  it("says nothing is open when nothing is, and runs the step when setup did not tally it", () => {
    expect(run({ FRIDAY_DOCTOR_IN_SETUP: "1" }, []).lines).toContain(
      "DOCTOR PASS - ready to build; nothing open",
    );
    expect(run({ FRIDAY_DOCTOR_IN_SETUP: "1" }, [], false).ran).toContain("environment");
  });

  it("Doctor on its own keeps the full table and runs every step", () => {
    const { lines, ran } = run({}, [open("model:a", "A")]);
    expect(ran).toEqual(["dependencies", "environment"]);
    expect(lines).toContain("FRIDAY Doctor");
  });

  it("the flag is read from argv by prepareRun and the tally decides", () => {
    const env: Record<string, string> = {};
    doctorMod.prepareRun(env, ["node", "doctor.cjs", "--in-setup"]);
    expect(env["FRIDAY_DOCTOR_IN_SETUP"]).toBe("1");
    const read = (q: { since: string }) => (q.since === "2026" ? { environment: {} } : {});
    expect(doctorMod.environmentRanInSetup({ ...env, FRIDAY_RUN_STARTED: "2026" }, read)).toBe(
      true,
    );
    expect(doctorMod.environmentRanInSetup({ ...env, FRIDAY_RUN_STARTED: "2025" }, read)).toBe(
      false,
    );
    expect(doctorMod.environmentRanInSetup({}, read)).toBe(false);
  });

  it("a candidate item is optional unless its switch is on; a training-kit item counts unless it is turned off (=0)", () => {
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
    const { lines } = run({ FRIDAY_DOCTOR_IN_SETUP: "1", FRIDAY_SETUP_TRAINING: "0" }, list);
    expect(lines).toContain(
      "DOCTOR PASS - ready to build; 1 item(s) open, listed in the table below",
    );
    const byDefault = run({ FRIDAY_DOCTOR_IN_SETUP: "1" }, list).lines;
    expect(byDefault).toContain(
      "DOCTOR PASS - ready to build; 2 item(s) open, listed in the table below",
    );
  });

  it("a skipped-by-plan model item never turns a reused row into a NOTICE", () => {
    const lines: string[] = [];
    const steps = [
      {
        name: "speech, voice and chat models",
        run: () => ({ status: 0 }),
        tier: "notice",
        stamp: "models",
      },
    ];
    const result = doctorMod.runDoctor(
      steps,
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
    expect(lines.join("\n")).not.toContain("NOTICE");
  });
});

describe("doctor --in-setup: the voice stack is one count line", () => {
  const rows = [
    { layer: "disk", name: "stt-base", state: "PASS", detail: "on disk" },
    { layer: "disk", name: "smart-turn", state: "INFO", detail: "optional, not on disk" },
    { layer: "disk", name: "hindi-ear", state: "WARN", detail: "missing" },
    { layer: "engine", name: "vad", state: "INFO", detail: "active energy-vad" },
    { layer: "language", name: "hindi ears (STT)", state: "INFO", detail: "no engine" },
    { layer: "language", name: "english ears (STT)", state: "PASS", detail: "ok" },
  ];

  it("prints the count and a row only for a WARN or a FAIL, never an INFO row", () => {
    const lines = doctorMod.voiceStackLines(rows);
    expect(lines[0]).toBe("voice stack: 2 pass, 3 info, 1 warn");
    expect(lines).toEqual([
      "voice stack: 2 pass, 3 info, 1 warn",
      "[disk]",
      "  WARN  hindi-ear   missing",
    ]);
    expect(lines.join("\n")).not.toMatch(/INFO/);
    expect(
      doctorMod.voiceStackLines([{ layer: "disk", name: "a", state: "FAIL", detail: "x" }])[0],
    ).toBe("voice stack: 0 pass, 0 info, 0 warn, 1 fail");
  });

  it("a clean stack is exactly one line", () => {
    expect(
      doctorMod.voiceStackLines([{ layer: "disk", name: "a", state: "PASS", detail: "ok" }]),
    ).toEqual(["voice stack: 1 pass, 0 info, 0 warn"]);
  });

  it("the step takes the compact path only inside setup, and FRIDAY_VERBOSE=1 or a plain run keeps the full inventory", () => {
    expect(doctor).toContain(
      'String(env.FRIDAY_DOCTOR_IN_SETUP || "") === "1" && !detailRows(env)',
    );
    expect(doctor).toContain('...(detailRows(env) ? [] : ["--summary"])');
    expect(doctor).toContain('"--json"');
  });
});
