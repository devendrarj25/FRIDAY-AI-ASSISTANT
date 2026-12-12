/**
 * What a self-change may write. The set that judges a change (tests, the evaluator, the locks, the rulebook,
 * the protected policy files) is never part of what she writes, at any dial.
 */
import { describe, expect, it } from "vitest";
import { PROTECTED_POLICY_FILES } from "../../src/lib/friday/self/governance";
import { devCheckRequest, proposeDiff, writableSet } from "../../src/lib/friday/self/own-work";

describe("the writable set", () => {
  it("never contains a protected policy file, in any spelling", () => {
    for (const file of PROTECTED_POLICY_FILES) {
      for (const spelling of [file, file.replace(/\//g, "\\"), `./${file}`, file.toUpperCase()]) {
        const set = writableSet([spelling]);
        expect(set.allowed, spelling).toEqual([]);
        expect(set.refused, spelling).toHaveLength(1);
      }
      expect(proposeDiff({ paths: [file], diff: "x", level: "full" }).allow, file).toBe("refuse");
    }
  });

  it("refuses tests, the evaluator, the locks, the rulebook and secrets", () => {
    const refused = [
      "core/__tests__/self-model.test.ts",
      "kernel/tests/test_planner_replan.py",
      "src/foo.spec.ts",
      "src/lib/friday/self/eval-harness.ts",
      "src/lib/friday/self/benchmark-bank.ts",
      "kernel/dev_check.py",
      "kernel/pyright-baseline.txt",
      "config/agents-lock.json",
      "config/update-flow-lock.json",
      "config/cmd-chain-lock.json",
      ".github/workflows/pr-validation.yml",
      "AGENTS.md",
      "CLAUDE.md",
      "config/friday-version.json",
      ".env",
      "config/secrets.json",
      "keys/server.pem",
      "../outside.ts",
      "C:\\Windows\\x.dll",
      "/etc/passwd",
    ];
    for (const path of refused) {
      expect(writableSet([path]).refused.length, path).toBe(1);
      expect(devCheckRequest({ paths: [path], diff: "d", level: "full" }), path).toMatchObject({
        ok: false,
      });
    }
  });

  it("allows ordinary product code and says why for the rest of a mixed change", () => {
    const set = writableSet([
      "src/lib/friday/brain/pc-awareness.ts",
      "electron/hardware.cjs",
      "kernel/control.py",
      "core/__tests__/x.test.ts",
    ]);
    expect(set.allowed).toEqual([
      "src/lib/friday/brain/pc-awareness.ts",
      "electron/hardware.cjs",
      "kernel/control.py",
    ]);
    expect(set.refused).toEqual([{ path: "core/__tests__/x.test.ts", why: "test" }]);
  });

  it("refuses a whole change when one of its files is outside the set", () => {
    const verdict = proposeDiff({
      paths: ["src/lib/friday/brain/pc-awareness.ts", "core/__tests__/x.test.ts"],
      diff: "d",
      level: "full",
    });
    expect(verdict.allow).toBe("refuse");
    expect(verdict.applied).toBe(false);
  });
});
