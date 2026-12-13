/**
 * The output shape of the three CMD parts that ran correctly on the owner's PC (setup, Doctor, build) is pinned here:
 * `Step N of 11` and SETUP PASS in setup, `doctor N/10` and DOCTOR PASS in Doctor, `build N/13` and the FRIDAY BUILD READY
 * table (PASS, NOTICE, SKIP rows) in the build with no `Step N of` counter inside it, the green tick, the red cross and
 * the row of small rectangles for bars. Windows-safe: no PowerShell, no network, no clock; the pieces that print are pure
 * or source-pinned. Real consoles and Windows PowerShell are unverified.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const text = (file: string) => readFileSync(path.join(repo, file), "utf8");
const bytes = (file: string) => readFileSync(path.join(repo, file));
const plain = (value: string) => value.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const pipeline = require_(path.join(repo, "scripts/build-pipeline.cjs"));
const doctor = require_(path.join(repo, "scripts/doctor.cjs"));
const live = require_(path.join(repo, "scripts/live-console.cjs"));
const bars = require_(path.join(repo, "scripts/console-bar.cjs"));

describe("setup: eleven numbered steps and the SETUP PASS line", () => {
  const ps1 = text("scripts/setup-windows.ps1");
  it("numbers steps as `Step N of 11` from one total", () => {
    expect(ps1).toMatch(/\$script:StageTotal = 11\b/);
    expect(ps1).toContain("'[FRIDAY] Step {0} of {1} ' -f $Number, $script:StageTotal");
    const stages = [...ps1.matchAll(/^ {2}Write-Stage (\d+) '/gm)].map((m) => Number(m[1]));
    expect(stages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
  it("closes with SETUP PASS (and SETUP FAIL on a required item)", () => {
    expect(ps1).toContain("SETUP PASS - FRIDAY is ready to test, build and run.");
    expect(ps1).toContain("SETUP PASS - FRIDAY is ready to build and run.");
    expect(ps1).toContain("SETUP FAIL");
  });
  it("stays 7-bit ASCII with CRLF line ends, and the CMD file too", () => {
    for (const file of ["scripts/setup-windows.ps1", "scripts/build-windows.cmd"]) {
      const raw = bytes(file);
      expect(raw.every((b) => b < 128)).toBe(true);
      const lf = (raw.toString("latin1").match(/\n/g) || []).length;
      const crlf = (raw.toString("latin1").match(/\r\n/g) || []).length;
      expect(lf).toBe(crlf);
    }
  });
});

describe("doctor: ten numbered steps and the DOCTOR PASS line", () => {
  it("has ten steps and prints `doctor N/M: name` from the list length", () => {
    expect(doctor.STEPS).toHaveLength(10);
    expect(text("scripts/doctor.cjs")).toContain(
      "say(`doctor ${index + 1}/${steps.length}: ${step.name}`)",
    );
  });
  it("closes with DOCTOR PASS", () => {
    const source = text("scripts/doctor.cjs");
    expect(source).toContain("DOCTOR PASS - FRIDAY is ready to test, build and run.");
    expect(source).toContain(
      "DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine.",
    );
  });
});

describe("build: thirteen numbered phases, no step counter, the FRIDAY BUILD READY table", () => {
  it("has thirteen phases printed as `build N/13` and no `Step N of` inside the build", () => {
    expect(pipeline.PHASES).toHaveLength(13);
    const source = text("scripts/build-pipeline.cjs");
    expect(source).toContain(
      "console.log(`${PREFIX} build ${index + 1}/${phases.length}: ${phase}`)",
    );
    expect(source).not.toMatch(/Step \$\{|Step \d+ of|Step \{0\} of/);
    expect(text("scripts/build-windows.cmd")).not.toMatch(/Step \d+ of 11/);
  });
  it("the closing table has the READY line, PASS and NOTICE rows, and a stable heading order", () => {
    const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
    const phases = pipeline.PHASES.map((name: string) => ({ name, status: "ok", detail: "ok" }));
    const lines: string[] = pipeline.readySummary(
      whole,
      {
        ok: true,
        phases,
        notices: [{ id: "x", label: "Agent toolkit", reason: "missing", required: true }],
      },
      repo,
      { readdirSync: () => [], statSync: () => ({ size: 0 }), existsSync: () => false },
      { env: { FRIDAY_COLUMNS: "100" }, hash: () => "a".repeat(64), dirSize: () => 1e9 },
    );
    const out = lines.join("\n");
    expect(lines).toContain("FRIDAY BUILD READY");
    expect(out).toMatch(/^PASS\s+PC, setup and doctor\s+ok$/m);
    expect(out).toMatch(/^NOTICE\s+Open items\s+1 item left/m);
    const at = (heading: string) => out.indexOf(heading);
    expect(at("WHAT WAS BUILT")).toBeGreaterThan(-1);
    expect(at("CHECKS AND TESTS")).toBeGreaterThan(at("WHAT WAS BUILT"));
    expect(at("NOTICES LEFT")).toBeGreaterThan(at("CHECKS AND TESTS"));
    expect(out).not.toMatch(/Step \d+ of \d+/);
  });
  it("the table's mark vocabulary is PASS, NOTICE and SKIP", () => {
    const table = require_(path.join(repo, "scripts/console-table.cjs"));
    expect(table.READY_MARKS).toEqual(["PASS", "NOTICE", "SKIP"]);
  });
});

describe("console marks: green tick, red cross, a row of small rectangles", () => {
  it("a finished line starts with the tick, a failed one with the cross", () => {
    const ok = live.summaryLine({ label: "pip", ok: true, ms: 1000, plain: true, width: 120 });
    const bad = live.summaryLine({
      label: "pip",
      ok: false,
      ms: 1000,
      code: 1,
      plain: true,
      width: 120,
    });
    expect(String(ok)).toMatch(/^√ pip {2}DONE in /);
    expect(String(bad)).toMatch(/^× pip {2}FAILED \(exit 1\)/);
    const painted = String(live.summaryLine({ label: "pip", ok: true, ms: 1000, width: 120 }));
    expect(painted).toContain("\x1b[32m√");
    expect(
      String(live.summaryLine({ label: "pip", ok: false, ms: 1, code: 1, width: 120 })),
    ).toContain("\x1b[31m×");
  });
  it("a bar is the small rectangle: green done, red failed, dark grey rest; plain text in a log", () => {
    expect(bars.BAR_GLYPH).toBe("▬");
    const done = bars.solidBar(3, 6, "done");
    expect(done).toContain("\x1b[32m▬▬▬");
    expect(done).toContain("\x1b[90m▬▬▬");
    expect(bars.solidBar(2, 4, "failed")).toContain("\x1b[31m▬▬");
    expect(plain(done)).toBe("▬".repeat(6));
    expect(bars.plainBarOf(0.5, 10)).toBe("#####-----");
  });
});
