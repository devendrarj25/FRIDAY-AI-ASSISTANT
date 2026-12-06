/**
 * Step 11 of setup is report-only: `node scripts/check-environment.cjs` without --fix downloads and installs nothing, says so
 * once when something is open, and names the one command that finishes it. `--fix` stays for `npm run doctor`, and it never
 * restarts pip while the 30 minute stop of step 4 is open.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const check = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs")) as {
  reportOnlyLine: (input: { open: number; fix: boolean; pipStopOpen?: boolean }) => string;
  continueLaterLine: () => string;
};

describe("the report-only line", () => {
  it("names the command that finishes the open items, once, and says nothing was installed", () => {
    const line = probes.reportOnlyLine({ open: 3, fix: false });
    expect(line).toContain("3 open item(s)");
    expect(line).toContain("npm run doctor");
    expect(line).toMatch(/nothing was (downloaded|installed)/i);
    expect(line.split("\n")).toHaveLength(1);
  });

  it("is empty when nothing is open or when --fix ran the repair", () => {
    expect(probes.reportOnlyLine({ open: 0, fix: false })).toBe("");
    expect(probes.reportOnlyLine({ open: 4, fix: true })).toBe("");
  });

  it("an open pip stop names npm run setup instead (a repair would spend 30 more minutes)", () => {
    const line = probes.reportOnlyLine({ open: 1, fix: false, pipStopOpen: true });
    expect(line).toContain("npm run setup");
    expect(line).not.toContain("npm run doctor");
    expect(probes.continueLaterLine()).toMatch(/continue later/i);
    expect(probes.continueLaterLine()).toContain("npm run setup");
  });
});

describe("check-environment reads its mode from --fix alone", () => {
  it("every repair step is behind wantsFix, which is the --fix flag", () => {
    expect(check).toMatch(/const wantsFix = process\.argv\.includes\("--fix"\)/);
    const start = check.indexOf("if (wantsFix && checks.some(");
    expect(start).toBeGreaterThan(0);
    const repair = check.slice(start, check.indexOf("// ---- report"));
    expect(repair.length).toBeGreaterThan(500);
    // the repair is the one fix engine; the only child process this script starts is the re-check, once, without --fix
    expect(repair).toContain('require("./doctor-fix.cjs")');
    expect(repair).toContain("fixThroughEngine(");
    expect(check.match(/spawnSync\(process\.execPath, \[__filename/g) || []).toHaveLength(1);
    expect(check).not.toMatch(/\bstep\(/);
    // nothing outside that block repairs: the engine is reached from no other place
    expect(check.match(/require\("\.\/doctor-fix\.cjs"\)/g) || []).toHaveLength(1);
    expect(check.match(/fixThroughEngine\(/g) || []).toHaveLength(1);
  });

  it("--in-setup does not turn the repair on (Doctor passes --fix itself)", () => {
    expect(check).not.toMatch(/const wantsFix\s*=[^;]*inSetup/);
  });

  it("prints the report-only line and holds back the Python repair while the pip stop is open", () => {
    expect(check).toContain("reportOnlyLine(");
    expect(check).toContain("pipStopOpen");
    expect(check).toContain("package:pip-timeout");
  });

  it("the CUDA row is repaired in the gpu-libs phase (step 5), which is where the GPU libraries are installed", () => {
    expect(check).toMatch(
      /CUDA 12 libraries[\s\S]{0,200}phase: "gpu-libs"|phase: "gpu-libs"[\s\S]{0,200}CUDA 12 libraries/,
    );
  });
});

describe("--json is a report too: one document, nothing recorded", () => {
  it("returns before any code that records a notice, a stamp or a tally", () => {
    const start = check.indexOf("if (jsonMode) {");
    expect(start).toBeGreaterThan(0);
    const branch = check.slice(start, check.indexOf("return;", start));
    expect(branch).toContain("process.stdout.write(");
    expect(branch).not.toMatch(/recordNotice|recordRowNotices|verified-stamp|\.tally\(|\.record\(/);
    expect(check.indexOf("recordRowNotices();")).toBeGreaterThan(start);
    // a read-only look never records the checkout as the FRIDAY home
    expect(check).toContain("const rootOptions = jsonMode ? { record: false } : {};");
  });
});
