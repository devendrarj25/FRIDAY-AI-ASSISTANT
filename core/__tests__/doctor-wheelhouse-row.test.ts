/**
 * The Doctor wheelhouse row: listed (ok) whenever the pack is staged and nothing is lacking, so a repair re-check finds
 * it, and staging and the re-check read the same project root and the same config/wheelhouse.lock.json.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(path.resolve(__dirname, "..", "..", "scripts", name), "utf8");

describe("wheelhouse row and root", () => {
  it("emits an ok row when every locked wheel is in pack.bin", () => {
    const text = read("check-environment.cjs");
    expect(text).toMatch(/"Offline wheelhouse in the Setup EXE"[\s\S]{0,300}ok: true/);
    expect(text).toContain("every locked wheel is in pack.bin");
  });

  it("stages and re-probes against the same project root and lock", () => {
    const check = read("check-environment.cjs");
    const stage = read("stage-toolchain.cjs");
    const wheel = read("wheelhouse.cjs");
    expect(check).toContain('const root = path.resolve(__dirname, "..");');
    expect(check).toContain('path.join(root, "config", "wheelhouse.lock.json")');
    // The staging folder is the project's resources/ (a test may hand another in), and the stage writes there.
    expect(stage).toContain(
      'const stageDir = deps.stageDir || path.join(__dirname, "../resources");',
    );
    expect(stage).toMatch(/await stage\(\{[\s\S]{0,800}\n\s+stageDir,\n/);
    expect(wheel).toContain('const ROOT = path.resolve(__dirname, "..");');
    expect(wheel).toContain('path.join(ROOT, "config", "wheelhouse.lock.json")');
  });
});
