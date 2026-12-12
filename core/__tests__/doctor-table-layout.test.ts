/**
 * Q5: the Doctor in its final order and layout (owner words: all text, lines and tables of the three commands properly
 * managed and arranged). Ten steps with the same names, the STATE | STEP | WHAT HAPPENED table cut to the console width
 * (no line over the line width, no word cut), a reused row that says how long ago, the closing list printed by the
 * command that owns it, and `--force`. Fake steps, a fake record and fake stamps: no network, no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(root, "scripts/doctor.cjs"));
const consoleTable = require_(path.join(root, "scripts/console-table.cjs"));
const source = readFileSync(path.join(root, "scripts/doctor.cjs"), "utf8");

type Entry = Record<string, unknown>;
const entry = (
  id: string,
  reason = "did not finish",
  kind = "model",
  extra: Entry = {},
): Entry => ({
  id,
  kind,
  label: id,
  reason,
  ...extra,
});
const ok = () => ({ status: 0 });
const bad = () => ({ status: 1 });
const run = async (
  steps: unknown[],
  open: Entry[] = [],
  env: Record<string, string> = {},
  deps: Entry = {},
) => {
  const lines: string[] = [];
  const result = await doctor.runDoctor(steps, (line: string) => lines.push(line), env, {
    readNotices: () => open,
    recordNotice: () => {},
    clearNotice: () => {},
    stamps: { fresh: () => null, record: () => true, clear: () => true },
    // The table logic needs no machine probe: a real one is slow on a loaded Windows runner.
    probe: async () => [],
    ...deps,
  });
  return { lines, result };
};
/** The table line of a step: its state word, then the step name (a long name wraps, so the first words are matched). */
const rowLine = (lines: string[], state: string, name: string) =>
  lines.find((l) => l.startsWith(`${state} `) && l.includes(name.slice(0, 20)));

describe("the ten steps, in the order of the owner's flow", () => {
  it("keeps the names and the count; runtime folders come right after the environment", () => {
    expect(doctor.STEPS.map((s: { name: string }) => s.name)).toEqual([
      "dependencies",
      "environment check and repair",
      "runtime folders and database",
      "speech, voice and chat models",
      "voice files load and speak",
      "voice stack: runners, models, packages and connections",
      "packs that ship inside the EXE",
      "main-process dependencies",
      "environment registry",
      "local runners against the newest release",
    ]);
  });

  it("the runner step is one informational line and never fails the run", () => {
    const step = doctor.STEPS.find((s: { name: string }) => s.name.startsWith("local runners"));
    expect(step.tier).toBe("notice");
  });
});

describe("the table", () => {
  it("one row per step with the shared state words, in one run", async () => {
    const { lines, result } = await run(
      [
        { name: "alpha", run: ok, tier: "blocker" },
        { name: "beta", run: bad, tier: "notice" },
        { name: "gamma", run: ok, windowsOnly: true, tier: "notice" },
        { name: "delta", run: bad, tier: "blocker" },
      ],
      [],
      {},
      { platform: "linux" },
    );
    expect(result.rows.map((r: { state: string }) => r.state)).toEqual([
      "KEPT",
      "NOTICE",
      "KEPT",
      "STILL BROKEN",
    ]);
    // a step with nothing to do on this system is skipped data, never a printed SKIPPED
    expect(result.rows[2].skipped).toBe(true);
    expect(rowLine(lines, "KEPT", "alpha")).toBeDefined();
    expect(lines.some((l) => /^NOTICE\s+beta\s+exit 1/.test(l))).toBe(true);
    expect(lines.some((l) => /^KEPT\s+gamma\s+Windows only/.test(l))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/SKIPPED|skipped/);
    expect(lines.some((l) => /^STILL BROKEN\s+delta\s+exit 1/.test(l))).toBe(true);
    expect(lines.some((l) => /^STATE\s+STEP\s+WHAT HAPPENED$/.test(l))).toBe(true);
  });

  it("every line fits the console width, a long row wraps at spaces and no word is cut", async () => {
    const reason = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    for (const columns of ["60", "80", "100"]) {
      const { lines } = await run(
        [{ name: "gamma", run: () => ({ status: 7, error: reason }), tier: "notice" }],
        [],
        { FRIDAY_COLUMNS: columns },
      );
      const limit = consoleTable.lineWidth({ FRIDAY_COLUMNS: columns });
      for (const line of lines)
        expect(consoleTable.displayWidth(line), line).toBeLessThanOrEqual(limit);
      const text = lines.join(" ");
      expect(text).not.toContain("…");
      for (let i = 0; i < 40; i += 1)
        expect(text, `word${i}`).toMatch(new RegExp(`\\bword${i}\\b`));
    }
  });

  it("a reused row says how long ago, from the stamp", async () => {
    const stamps = {
      fresh: () => ({ minutes: 7, by: "setup" }),
      record: () => true,
      clear: () => true,
      line: () => "[FRIDAY] verified by setup 7 min ago",
    };
    const { lines, result } = await run(
      [{ name: "voice stack", stamp: "voice-stack", run: ok, tier: "notice" }],
      [],
      {},
      { stamps },
    );
    expect(result.rows[0]).toMatchObject({ state: "KEPT", reused: true, minutes: 7 });
    expect(result.rows[0].what).toBe("verified by the last run 7 min ago");
    expect(lines.join(" ")).toMatch(/verified by the last run 7 min ago/);
  });

  it("without a stamp the step runs its own check and says so (the setup-run flag is not read any more)", async () => {
    const { result } = await run(
      [{ name: "voice files load and speak", run: ok, tier: "notice" }],
      [],
      { FRIDAY_SETUP_RUN: "1" },
    );
    expect(result.rows[0]).toMatchObject({ state: "KEPT" });
    expect(result.rows[0].what).toBe("checked, nothing to repair");
  });
});

describe("B4: a NOTICE only for an item that is open and not intentional", () => {
  const models = [{ name: "speech, voice and chat models", run: ok, tier: "notice" }];
  const leftOut = [
    entry("friday-core-e4b-model", "missing"),
    entry("model:x", "did not finish", "model", { intentional: true }),
    entry("voice:y", "not on disk", "voice", { optional: true }),
  ];

  it("only planned decisions left: the row is KEPT, says nothing was left out and prints no count of them", async () => {
    const { lines, result } = await run(models, leftOut);
    expect(result.rows[0].notice).toBeUndefined();
    expect(result.rows[0]).toMatchObject({
      state: "KEPT",
      what: "checked, nothing to repair",
    });
    expect(lines.join("\n")).not.toMatch(/optional|skipped|left out|on purpose/i);
    expect(lines.some((l) => /^KEPT\s+speech, voice and chat/.test(l))).toBe(true);
    expect(lines.join("\n")).not.toContain("NOTICE  speech");
  });

  it("a real open item is the only thing the row says: no count of decisions", async () => {
    const { lines } = await run(models, [...leftOut, entry("model:real", "HTTP 404")]);
    expect(lines.join("\n")).not.toMatch(/optional item|skipped on purpose/i);
  });

  it("an intentional entry is never a real failure", () => {
    const n = require_(path.join(root, "scripts/setup-notices.cjs"));
    expect(n.isRealFailure(entry("model:x", "HTTP 404", "model", { intentional: true }))).toBe(
      false,
    );
    expect(n.isRealFailure(entry("model:x", "x", "model", { state: "skipped" }))).toBe(false);
    // The words of a reason decide nothing.
    expect(n.isRealFailure(entry("model:x", "the plan chose another size"))).toBe(true);
  });
});

describe("one owner prints the closing list", () => {
  it("run by the build or setup, Doctor prints no list; on its own it prints the later list", async () => {
    const open = [entry("model:real", "HTTP 404")];
    const alone = await run([{ name: "alpha", run: ok, tier: "blocker" }], open, {});
    const aloneText = alone.lines.join("\n");
    // A later item is no notice: no count of notices, no failure reason, the Install Manager hint instead.
    expect(aloneText).not.toMatch(/\d+ notices? open/);
    expect(aloneText).toContain("[FRIDAY] Later, in FRIDAY > Install Manager / Models:");
    expect(aloneText).toMatch(/\[FRIDAY\] {3}- .*\(real\)/);
    expect(aloneText).not.toContain("HTTP 404");
    expect(aloneText.replace(/\s+/g, " ")).toContain(
      "DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine. 1 item installs later from FRIDAY > Install Manager / Models.",
    );
    const inSetup = await run([{ name: "alpha", run: ok, tier: "blocker" }], open, {
      FRIDAY_SUMMARY_OWNER: "setup",
    });
    const setupText = inSetup.lines.join("\n");
    expect(setupText).not.toContain("Later, in FRIDAY");
    expect(setupText).not.toMatch(/notices? open/);
    expect(setupText.replace(/\s+/g, " ")).toContain(
      "DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine. 1 item installs later from FRIDAY > Install Manager / Models.",
    );
  });

  it("prepareRun makes Doctor the owner unless setup or the build is, and --force reaches every step", () => {
    expect(doctor.prepareRun({}, []).FRIDAY_SUMMARY_OWNER).toBe("doctor");
    expect(doctor.prepareRun({ FRIDAY_SUMMARY_OWNER: "build" }, []).FRIDAY_SUMMARY_OWNER).toBe(
      "build",
    );
    // A Doctor the build starts (its run id says so) belongs to the build and leaves the list to it.
    expect(doctor.prepareRun({ FRIDAY_RUN_BY: "build" }, []).FRIDAY_SUMMARY_OWNER).toBe("build");
    const forced = doctor.prepareRun({}, ["node", "doctor.cjs", "--force"]);
    expect(forced).toMatchObject({ FRIDAY_FORCE: "1", FRIDAY_DOCTOR_FULL: "1" });
    expect(doctor.prepareRun({}, ["node", "doctor.cjs", "--once"])).toMatchObject({
      FRIDAY_DOCTOR_ONCE: "1",
    });
    expect(doctor.forced({ FRIDAY_FORCE: "1" }, [])).toBe(true);
    expect(doctor.forced({}, [])).toBe(false);
    expect(doctor.startedBy({ FRIDAY_SUMMARY_OWNER: "build" })).toBe("build");
    expect(doctor.startedBy({ FRIDAY_RUN_BY: "setup" })).toBe("setup");
    // The old setup-run flag is not read any more.
    expect(doctor.startedBy({ FRIDAY_SETUP_RUN: "1" })).toBe("doctor");
    expect(doctor.startedBy({})).toBe("doctor");
  });

  it("FRIDAY_FORCE=1 ignores a fresh stamp and runs the step", async () => {
    let ran = 0;
    const stamps = {
      fresh: () => ({ minutes: 1, by: "setup" }),
      record: () => true,
      clear: () => true,
    };
    await run(
      [{ name: "x", stamp: "voice-stack", run: () => (ran++, { status: 0 }), tier: "blocker" }],
      [],
      { FRIDAY_FORCE: "1" },
      { stamps },
    );
    expect(ran).toBe(1);
  });
});

describe("the steps' own output", () => {
  it("the voice stack prints only what needs a look unless FRIDAY_VERBOSE=1, through the one formatter", () => {
    expect(source).toMatch(/FRIDAY_VERBOSE/);
    expect(source).toContain("stackLines(");
    expect(source).toContain("summary: !verbose");
    // The plain listing stays the safe answer when the rows cannot be read.
    expect(source).toMatch(/detailRows\(env\) \? \[\] : \["--summary"\]/);
  });

  it("the environment step no longer prints the check-environment table: it probes with --json", () => {
    expect(source).toMatch(/check-environment\.cjs"\)?,?\s*"--json"/);
    expect(source).not.toContain("insideAnotherCommand");
    expect(source).not.toContain('"--fix"');
  });

  it("main() calls prepareRun before the first step", () => {
    expect(source.indexOf("prepareRun();")).toBeGreaterThan(source.indexOf("useSystemCa();"));
  });
});

describe("the registry step prints what needs a look", () => {
  const registry = require_(path.join(root, "scripts/env-registry.cjs"));
  const components = [
    { label: "Node.js", version: "22.23.5", health: "ready" },
    { label: "npm", version: "10.9.9", health: "ready" },
    { label: "Tesseract OCR", health: "missing", optional: true, detail: "not installed" },
  ];

  it("compact: the rows that are not ready, then one count; full: every row", () => {
    const compact = registry.registryLines({ components }, { compact: true });
    expect(compact).toEqual([
      "[FRIDAY] later    Tesseract OCR — not installed; install it in FRIDAY > Install Manager",
      "[FRIDAY] 2 components ready, 1 for later (the command for each is on its row above)",
    ]);
    const full = registry.registryLines({ components });
    expect(full).toHaveLength(3);
    expect(full[0]).toBe("[FRIDAY] ok       Node.js 22.23.5");
  });

  it("all ready is one count line", () => {
    expect(
      registry.registryLines({ components: components.slice(0, 2) }, { compact: true }),
    ).toEqual(["[FRIDAY] 2 components ready"]);
  });
});
