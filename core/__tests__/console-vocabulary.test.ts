/**
 * One vocabulary in the CMD window. The state words of every table of setup, Doctor and the build come from the one helper
 * (scripts/console-table.cjs STATES and READY_MARKS) with the same spelling and case; a sentence carries the one tag
 * `[FRIDAY]`; a size is printed by formatBytes (decimal, one decimal: `820.0 MB`, never `MiB` or a hand-made 1024 division);
 * a minute or an hour is printed by formatDuration (`6m52s`, `1h03m`). The surfaces are the ones the width sweep renders
 * (core/__tests__/helpers/console-surfaces.ts); the source scans cover every script that can print.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  board,
  checkEnvironmentLines,
  doctor,
  doctorFix,
  doctorLines,
  lines_,
  liveConsole,
  notices,
  pipeline,
  repo,
  setupLines,
  table,
  voiceStack,
  dropTemps,
  limitOf,
} from "./helpers/console-surfaces";

afterAll(dropTemps);

const STATES: string[] = [...table.STATES];
const READY_MARKS: string[] = [...table.READY_MARKS];
/** The failing mark of the FRIDAY BUILD READY table (READY_MARKS names the passing ones). */
const BUILD_MARKS = [...READY_MARKS, "FAIL"];

/** The first cell of every row of the tables whose header starts with `title` (a wrapped continuation line has none). */
function firstColumn(lines: string[], title: string): string[] {
  const out: string[] = [];
  lines.forEach((line, at) => {
    if (!new RegExp(`^${title}(\\s|$)`).test(line)) return;
    for (const row of lines.slice(at + 2)) {
      if (row === "" || /^-+$/.test(row)) break;
      if (/^\s/.test(row) || /^\[/.test(row)) continue;
      const cell = row.split(/\s{2,}/)[0] as string;
      if (!/^[A-Z][A-Z ]*[A-Z]$/.test(cell)) break;
      out.push(cell);
    }
  });
  return out;
}

/** A failing build summary: every mark of the FRIDAY BUILD READY table (PASS, FAIL, SKIP, NOTICE) is on show. */
function failedBuildLines(columns: number): string[] {
  return pipeline.readySummary(
    pipeline.parseArgs(["node", "x", "--caller", "cmd"]),
    {
      ok: false,
      phases: [
        { name: "prepare-environment", status: "ok", detail: "environment ready" },
        { name: "tests", status: "failed", detail: "2 failed" },
        { name: "pack", status: "skipped", detail: "offline" },
      ],
      notices: [{ id: "h", label: "Voice model: large ear", reason: "missing", required: true }],
    },
    repo,
    { readdirSync: () => [], statSync: () => ({ size: 0 }), existsSync: () => false },
    {
      env: { FRIDAY_COLUMNS: String(columns) },
      hash: () => "0123456789abcdef".repeat(4),
      dirSize: () => 1_000_000_000,
    },
  );
}

const countsLine = (lines: string[]) => lines.find((line) => /^FIXED \d+/.test(line)) ?? "";

describe("the vocabulary itself", () => {
  it("is the nine states and the three ready marks of the helper, spelled in capitals", () => {
    expect(STATES).toEqual([
      "DONE",
      "KEPT",
      "UPDATED",
      "FAILED",
      "NEEDS YOU",
      "FIXED",
      "STILL BROKEN",
      "NOTICE",
    ]);
    expect(READY_MARKS).toEqual(["PASS", "NOTICE", "SKIP"]);
    for (const word of [...STATES, ...READY_MARKS]) expect(word).toBe(word.toUpperCase());
  });

  it("maps every older word to a state of the vocabulary and never invents one", () => {
    for (const legacy of ["ok", "PASS", "FAIL", "MISSING", "WARN", "INFO", "left out"])
      expect(STATES).toContain(table.statusWord(legacy));
    expect(table.statusWord("something unheard of")).toBe("NOTICE");
  });
});

describe("the state words of the tables are the vocabulary (the same spelling and case everywhere)", () => {
  it("setup: the stage table heads its counts with the states, the reasons table uses only states", () => {
    const lines = setupLines(80);
    const head = (lines.find((line) => /^STAGE\s/.test(line)) as string).split(/\s{2,}/).slice(1);
    expect(head).toEqual(["DONE", "KEPT", "FAILED", "NEEDS YOU"]);
    expect(STATES).not.toContain("SKIPPED");
    const states = firstColumn(lines, "STATE");
    expect(states.length).toBeGreaterThanOrEqual(3);
    for (const state of states) expect(STATES, `setup reason state ${state}`).toContain(state);
  });

  it("doctor: the step table, the ledger table and the count line use only states", () => {
    return Promise.all([doctorLines(80, false), doctorLines(80, true)]).then(([broken, fixed]) => {
      for (const lines of [broken, fixed]) {
        const states = firstColumn(lines, "STATE");
        expect(states.length).toBeGreaterThanOrEqual(8);
        for (const state of states) expect(STATES, `doctor state ${state}`).toContain(state);
        const words = countsLine(lines)
          .replace(/\d+/g, "|")
          .split("|")
          .map((w) => w.trim());
        for (const word of words.filter(Boolean)) expect(STATES).toContain(word);
      }
      expect(firstColumn(broken, "STATE")).toEqual(
        expect.arrayContaining(["STILL BROKEN", "KEPT"]),
      );
      expect(firstColumn(broken, "STATE")).not.toContain("SKIPPED");
      expect(firstColumn(fixed, "STATE")).toContain("FIXED");
    });
  });

  it("doctor-fix engine: its table and its count line are states", () => {
    const text = doctorFix.closingTable(
      {
        rows: ["FIXED", "STILL BROKEN", "NEEDS YOU", "SKIPPED"].map((state, at) => ({
          id: String(at),
          name: `item ${at}`,
          state,
          why: "why",
          next: "-",
        })),
      },
      { width: 81 },
    );
    for (const state of firstColumn(lines_(text), "STATE")) expect(STATES).toContain(state);
    // a SKIPPED ledger row is data: it is neither a printed row nor a counted word
    expect(firstColumn(lines_(text), "STATE")).toHaveLength(3);
    expect(text).not.toMatch(/SKIPPED/);
    expect(text.trim().split("\n").at(-1)).toMatch(
      /^FIXED \d+ {2}STILL BROKEN \d+ {2}NOTICE \d+ {2}NEEDS YOU \d+$/,
    );
  });

  it("voice stack: the STATE column is states, however the rows are stored (PASS, FAIL, WARN, INFO)", () => {
    const rows = ["PASS", "FAIL", "WARN", "INFO"].map((state) => ({
      layer: "package",
      name: `row ${state}`,
      state,
      detail: "detail",
    }));
    const states = firstColumn(voiceStack.stackLines(rows, { width: 81 }), "STATE");
    // PASS and INFO both read as KEPT; INFO is no longer a "left out" word
    expect(states.sort()).toEqual(["FAILED", "KEPT", "KEPT", "NOTICE"]);
  });

  it("build: the READY table uses the ready marks (PASS, NOTICE, SKIP for a phase that never runs here) and FAIL for a failed phase", () => {
    const marks = firstColumn(failedBuildLines(80), "MARK");
    expect(marks.length).toBeGreaterThanOrEqual(3);
    for (const mark of marks) expect(BUILD_MARKS, `build mark ${mark}`).toContain(mark);
    expect(marks).toEqual(expect.arrayContaining(["PASS", "FAIL", "NOTICE"]));
  });

  it("check-environment --summary (spawned): the STATE column is states, a missing component is FAILED", () => {
    const lines = checkEnvironmentLines(80);
    const states = firstColumn(lines, "STATE");
    expect(states.length).toBeGreaterThan(0);
    for (const state of states) expect(STATES, `environment state ${state}`).toContain(state);
  }, 180000);

  it("download rows and step lines say DONE, KEPT, UPDATED or FAILED, a skipped row renders nothing, and no older word", () => {
    const MB = 1000 ** 2;
    const rows = [
      { state: "done", seconds: 4, sha: true, speed: 4.1 },
      { state: "done", present: true },
      { state: "skipped", note: "not needed on this PC" },
      { state: "failed", note: "HTTP 503" },
    ].map((row) => board.renderRow({ id: "stt-medium", bytesTotal: 95 * MB, ...row }, 16, 81));
    const text = rows.join("\n");
    for (const word of ["DONE", "KEPT", "FAILED"]) expect(text).toContain(word);
    expect(text).not.toContain("SKIPPED");
    expect(rows[2]).toBe("");
    const steps = [
      { ok: true, state: "done" },
      { ok: true, state: "kept" },
      { ok: true, state: "updated" },
      { ok: false, code: 1 },
    ].map((step) =>
      liveConsole.summaryLine({ label: "pip", ms: 4000, plain: true, width: limitOf(80), ...step }),
    );
    expect(steps.map((line: string) => /\b(DONE|KEPT|UPDATED|FAILED)\b/.exec(line)?.[1])).toEqual([
      "DONE",
      "KEPT",
      "UPDATED",
      "FAILED",
    ]);
    for (const line of [...rows, ...steps].flatMap(lines_))
      expect(line).not.toMatch(/\b(OK|PASS|FAIL|MISSING|WARN|INFO)\b/);
  });

  it("the setup closing lines name the verdict READY TO BUILD or NOT READY, never a state of their own", () => {
    const lines = setupLines(80);
    expect(lines.join("\n")).toMatch(/NOT READY|READY TO BUILD/);
  });
});

describe("one tag, one size format, one duration format on the screen", () => {
  it("every tag at the start of a printed sentence is exactly [FRIDAY] (table rows carry none)", async () => {
    const all = [
      ...setupLines(80),
      ...(await doctorLines(80, false)),
      ...failedBuildLines(80),
      ...pipeline.signingStatusLines({ FRIDAY_COLUMNS: "80" }),
    ];
    const tags = all.map((line) => /^\[[^\]]+\]/.exec(line)?.[0]).filter(Boolean);
    expect(tags.length).toBeGreaterThan(5);
    for (const tag of tags) expect(tag).toBe(table.PREFIX);
    expect(table.PREFIX).toBe("[FRIDAY]");
  });

  it("a size on screen is decimal with one decimal and never MiB, GiB or KiB", () => {
    const lines = [
      ...setupLines(80),
      ...failedBuildLines(80),
      board.renderRow({ id: "x", state: "done", bytesTotal: 820 * 1000 ** 2, seconds: 3 }, 16, 81),
      liveConsole.summaryLine({
        label: "pip",
        ok: true,
        ms: 4000,
        bytes: 311_000_000,
        plain: true,
      }),
      liveConsole.downloadDetail({ bytesDone: 37e6, bytesTotal: 820e6 }, 4.1e6),
    ].flatMap(lines_);
    const text = lines.join("\n");
    expect(text).not.toMatch(/\b\d[\d.]* ?(MiB|GiB|KiB)\b/);
    const sizes = text.match(/\b\d[\d,.]* (?:KB|MB|GB|TB)\b/g) ?? [];
    expect(sizes.length).toBeGreaterThan(3);
    for (const size of sizes) expect(size, `size ${size}`).toMatch(/^\d+\.\d (KB|MB|GB|TB)$/);
    expect(table.formatBytes(820_000_000)).toBe("820.0 MB");
    expect(table.formatBytes(1024 ** 3)).toBe("1.1 GB");
  });

  it("a duration of a minute or more is formatDuration: 6m52s, 1h03m", () => {
    expect(table.formatDuration(412_000)).toBe("6m52s");
    expect(table.formatDuration(3_780_000)).toBe("1h03m");
    const line = liveConsole.summaryLine({ label: "pip", ok: true, ms: 3_780_000, plain: true });
    expect(line).toContain("DONE in 1h03m");
    expect(notices.closingLines).toBeTypeOf("function");
    expect(doctor.STEPS.length).toBe(10);
  });
});

const scriptFiles = readdirSync(path.join(repo, "scripts"))
  .filter((name) => name.endsWith(".cjs"))
  .map((name) => `scripts/${name}`);

/** The lines of code (not comments) of a script. */
const codeOf = (file: string): string[] =>
  readFileSync(path.join(repo, file), "utf8")
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line));

const offenders = (pattern: RegExp) =>
  scriptFiles.filter((file) => codeOf(file).some((line) => pattern.test(line)));

describe("the sources print sizes and durations through the one helper", () => {
  // A size printed from a binary division: `/ 1024 ** 2` or `/ 1048576` on a line that names a unit or a decimal.
  const SIZE =
    /\/ ?(1024 \*\* ?[23]|1048576|1073741824)\b.*(\bMB\b|\bGB\b|MiB|GiB|toFixed)|(\bMiB\b|\bGiB\b)(?!.*limit)/;
  // A duration built by hand: `${minutes}m${seconds padded}s`.
  const DURATION = /\}m\$\{\s*(String\()?[A-Za-z0-9.() %]+(\.padStart\(2, "0"\))?\)?\s*\}s/;

  it("no script prints a size from a 1024 division or a MiB/GiB name", () => {
    const found = offenders(SIZE);
    expect(found, `fix these through formatBytes: ${found.join(", ")}`).toEqual([]);
  });

  it("no script builds a minutes-and-seconds duration by hand (formatDuration), except the helper", () => {
    const found = offenders(DURATION).filter((file) => file !== "scripts/console-table.cjs");
    expect(found, `fix these through formatDuration: ${found.join(", ")}`).toEqual([]);
  });

  it("the checks above see what they are meant to see", () => {
    expect(SIZE.test("`${(size / 1048576).toFixed(1)} MiB`")).toBe(true);
    expect(SIZE.test("const buffer = Buffer.allocUnsafe(1024 * 1024);")).toBe(false);
    expect(DURATION.test('`${m}m${String(s).padStart(2, "0")}s`')).toBe(true);
    expect(DURATION.test("`${Math.floor(seconds / 60)}m${seconds % 60}s`")).toBe(true);
    expect(DURATION.test("`\\x1b[${code}m${text}\\x1b[0m`")).toBe(false);
  });
});

describe("words the console never prints", () => {
  const source = (file: string) => readFileSync(path.join(repo, file), "utf8");
  it("check:env prints KEPT for a planned row, never SKIPPED, and no row note says offered or skipped", () => {
    const check = source("scripts/check-environment.cjs");
    const stateOf = check.slice(
      check.indexOf("const stateOf = (c) =>"),
      check.indexOf("// The open rows"),
    );
    expect(stateOf).toContain('"KEPT"');
    expect(stateOf).not.toContain("SKIPPED");
    expect(source("scripts/doctor-probes.cjs")).not.toContain(
      "it is offered in the Install Manager",
    );
    expect(source("scripts/env-registry.cjs")).not.toContain("compile check skipped");
  });
});
