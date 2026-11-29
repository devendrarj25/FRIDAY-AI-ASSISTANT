/**
 * Q5: the Doctor in its final order and layout (owner words: all text, lines and tables of the three commands properly
 * managed and arranged). Ten steps with the same names, the marks in one column (padEnd 6), a long row wrapped at 78 under
 * column 8, a reused row that says how long ago, the closing list printed by the command that owns it, and `--force`.
 * Fake steps, a fake record and fake stamps: no network, no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(root, "scripts/doctor.cjs"));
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
const run = (
  steps: unknown[],
  open: Entry[] = [],
  env: Record<string, string> = {},
  deps: Entry = {},
) => {
  const lines: string[] = [];
  const result = doctor.runDoctor(steps, (line: string) => lines.push(line), env, {
    readNotices: () => open,
    recordNotice: () => {},
    clearNotice: () => {},
    ...deps,
  });
  return { lines, result };
};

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
      "pinned local runners against the newest release",
    ]);
  });

  it("the runner step is one informational line and never fails the run", () => {
    const step = doctor.STEPS.find((s: { name: string }) =>
      s.name.startsWith("pinned local runners"),
    );
    expect(step.tier).toBe("notice");
  });
});

describe("the table", () => {
  it("every mark starts its text in the same column (padEnd 6) in one run", () => {
    const { lines } = run(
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
    expect(lines).toContain("PASS    alpha");
    expect(lines).toContain("NOTICE  beta (exit 1)");
    expect(lines.some((l) => l.startsWith("SKIP    gamma"))).toBe(true);
    expect(lines).toContain("FAIL    delta (exit 1)");
  });

  it("wraps a long row at 78 under column 8 and never cuts a word", () => {
    const reason = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    const { lines } = run(
      [{ name: "gamma", run: ok, windowsOnly: true, tier: "notice" }],
      [],
      {},
      { platform: "linux" },
    );
    const text = doctor.wrapRow(`SKIP    gamma (${reason})`, 8);
    expect(text.length).toBeGreaterThan(1);
    for (const line of text) expect(line.length).toBeLessThanOrEqual(78);
    for (const line of text.slice(1)) expect(line.startsWith(" ".repeat(8))).toBe(true);
    expect(text.join(" ")).not.toContain("…");
    expect(text.join(" ").replace(/\s+/g, " ")).toBe(`SKIP gamma (${reason})`);
    expect(lines.length).toBeGreaterThan(0);
  });

  it("a reused row says how long ago, from the stamp", () => {
    const stamps = {
      fresh: () => ({ minutes: 7, by: "setup" }),
      record: () => true,
      clear: () => true,
      line: () => "[friday] ok       verified by setup 7 min ago",
    };
    const { lines } = run(
      [{ name: "environment check and repair", stamp: "environment", run: ok, tier: "blocker" }],
      [],
      {},
      { stamps },
    );
    expect(lines).toContain(
      "PASS    environment check and repair (verified by the last run 7 min ago)",
    );
  });

  it("a step setup verified without its own stamp says 'a moment ago'", () => {
    const { lines } = run(
      [{ name: "voice files load and speak", run: ok, setupVerified: true, tier: "notice" }],
      [],
      { FRIDAY_SETUP_RUN: "1" },
      { stamps: { fresh: () => null, record: () => true, clear: () => true } },
    );
    expect(lines).toContain("PASS    voice files load and speak (verified by setup a moment ago)");
  });
});

describe("B4: a NOTICE only for an item that is open and not intentional", () => {
  const models = [{ name: "speech, voice and chat models", run: ok, tier: "notice" }];
  const leftOut = [
    entry("friday-core-e4b-model", "missing"),
    entry("model:x", "did not finish", "model", { intentional: true }),
    entry("voice:y", "optional, not on disk", "voice"),
  ];

  it("only planned skips left: the row is PASS and says how many were left out on purpose", () => {
    const { lines, result } = run(models, leftOut);
    expect(result.rows[0].notice).toBeUndefined();
    expect(lines).toContain(
      "PASS    speech, voice and chat models (3 optional item(s) skipped on purpose)",
    );
    expect(lines.join("\n")).not.toContain("NOTICE  speech");
  });

  it("a real open item beats the count: the row is a NOTICE", () => {
    const { lines } = run(models, [...leftOut, entry("model:real", "HTTP 404")], {
      FRIDAY_SETUP_RUN: "1",
    });
    expect(lines.join("\n")).not.toContain("optional item(s) skipped on purpose");
  });

  it("an intentional entry is never a real failure", () => {
    const n = require_(path.join(root, "scripts/setup-notices.cjs"));
    expect(n.isRealFailure(entry("model:x", "HTTP 404", "model", { intentional: true }))).toBe(
      false,
    );
    expect(n.isRealFailure(entry("model:x", "the plan chose another size"))).toBe(false);
  });
});

describe("one owner prints the closing list", () => {
  it("run by the build or setup, Doctor prints one line; on its own it prints the list", () => {
    const open = [entry("model:real", "HTTP 404")];
    const alone = run([{ name: "alpha", run: ok, tier: "blocker" }], open, {});
    expect(alone.lines.join("\n")).toContain("1 item(s) could not be finished here");
    const inSetup = run([{ name: "alpha", run: ok, tier: "blocker" }], open, {
      FRIDAY_SUMMARY_OWNER: "setup",
    });
    expect(inSetup.lines.join("\n")).not.toContain("could not be finished here");
    expect(inSetup.lines).toContain("[friday] 1 item(s) open, listed at the end");
    expect(inSetup.lines.join("\n")).toContain(
      "DOCTOR PASS - FRIDAY is ready to build and run. 1 item(s)",
    );
  });

  it("prepareRun makes Doctor the owner unless setup or the build is, and --force reaches every step", () => {
    expect(doctor.prepareRun({}, []).FRIDAY_SUMMARY_OWNER).toBe("doctor");
    expect(doctor.prepareRun({ FRIDAY_SUMMARY_OWNER: "build" }, []).FRIDAY_SUMMARY_OWNER).toBe(
      "build",
    );
    const forced = doctor.prepareRun({}, ["node", "doctor.cjs", "--force"]);
    expect(forced).toMatchObject({ FRIDAY_FORCE: "1", FRIDAY_DOCTOR_FULL: "1" });
    expect(doctor.forced({ FRIDAY_FORCE: "1" }, [])).toBe(true);
    expect(doctor.forced({}, [])).toBe(false);
    expect(doctor.startedBy({ FRIDAY_SUMMARY_OWNER: "build" })).toBe("build");
    expect(doctor.startedBy({ FRIDAY_SETUP_RUN: "1" })).toBe("setup");
    expect(doctor.startedBy({})).toBe("doctor");
  });

  it("FRIDAY_FORCE=1 ignores a fresh stamp and runs the step", () => {
    let ran = 0;
    const stamps = {
      fresh: () => ({ minutes: 1, by: "setup" }),
      record: () => true,
      clear: () => true,
    };
    run(
      [{ name: "x", stamp: "environment", run: () => (ran++, { status: 0 }), tier: "blocker" }],
      [],
      { FRIDAY_FORCE: "1" },
      { stamps },
    );
    expect(ran).toBe(1);
  });
});

describe("the steps' own output", () => {
  it("the voice stack prints only what needs a look unless FRIDAY_VERBOSE=1", () => {
    expect(source).toMatch(/FRIDAY_VERBOSE[^\n]*\n?[^\n]*\["--summary"\]/);
  });

  it("the environment step passes --summary inside setup and the build, and --force on a forced run", () => {
    expect(source).toContain("insideAnotherCommand");
    expect(source).toMatch(/forced\(\) \? \["--force"\] : \[\]/);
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
      "[friday] later    Tesseract OCR — not installed",
      "[friday] 2 components ready, 1 optional for later (listed above)",
    ]);
    const full = registry.registryLines({ components });
    expect(full).toHaveLength(3);
    expect(full[0]).toBe("[friday] ok       Node.js 22.23.5");
  });

  it("all ready is one count line", () => {
    expect(
      registry.registryLines({ components: components.slice(0, 2) }, { compact: true }),
    ).toEqual(["[friday] 2 components ready"]);
  });
});
