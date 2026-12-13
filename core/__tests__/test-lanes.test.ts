/**
 * The Windows-simulation lane and the stale-literal scan. They exist because Linux preflight went
 * green while tests-windows failed on literals that only differ when SystemRoot is set.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const lane = require("../../scripts/test-win-sim.cjs") as {
  WINDOWS_ENV: Record<string, string>;
  simFiles: (dir?: string) => string[];
  simEnv: (base?: Record<string, string>) => Record<string, string>;
  vitestArgs: (files: string[], extra?: string[]) => string[];
};
const literals = require("../../scripts/check-test-literals.cjs") as {
  scanText: (text: string, resolver: unknown) => Array<{ line: number }>;
  RESOLVERS: unknown[];
  scan: (opts: Record<string, unknown>) => {
    findings: Array<{ file: string }>;
    stale: string[];
    noReason: string[];
  };
};
const life = require("../../electron/app-lifecycle.cjs") as {
  taskkillExe: (env: Record<string, string>) => string;
  powershellExe: (env: Record<string, string>) => string;
};

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
function fixture(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-lanes-"));
  temps.push(dir);
  const tests = path.join(dir, "core", "__tests__");
  fs.mkdirSync(tests, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(tests, name), text);
  return dir;
}

describe("Windows-simulation lane", () => {
  it("sets the variables the production resolvers read, and the resolvers change with them", () => {
    const env = lane.simEnv({});
    for (const key of ["SystemRoot", "windir", "ComSpec", "PATHEXT", "USERPROFILE"]) {
      expect(env[key], key).toBeTruthy();
    }
    expect(life.taskkillExe({})).toBe("taskkill");
    expect(life.taskkillExe(env)).not.toBe("taskkill");
    expect(life.powershellExe(env)).toMatch(/System32/i);
  });

  it("selects the test files that mention a Windows-environment name, and only those", () => {
    const dir = fixture({
      "a.test.ts": 'expect(x).toBe("powershell.exe")',
      "b.test.ts": "expect(1).toBe(1)",
      "c.test.ts": "process.env.PATHEXT",
      "notes.txt": "taskkill",
    });
    expect(lane.simFiles(path.join(dir, "core", "__tests__"))).toEqual([
      "core/__tests__/a.test.ts",
      "core/__tests__/c.test.ts",
    ]);
    const real = lane.simFiles();
    expect(real).toContain("core/__tests__/stop-child.test.ts");
    expect(real).toContain("core/__tests__/app-lifecycle-pid.test.ts");
  });

  it("runs vitest with the files and any extra flags", () => {
    expect(lane.vitestArgs(["x.test.ts"], ["--pool=threads"])).toEqual([
      "vitest",
      "run",
      "--testTimeout=60000",
      "--pool=threads",
      "x.test.ts",
    ]);
  });
});

describe("stale Windows literal scan", () => {
  const resolver = literals.RESOLVERS[0];

  it("flags a bare program name pinned in a test that exercises the resolver", () => {
    const text = [
      'const life = require("../../electron/app-lifecycle.cjs");',
      'expect(spawned[0].command).toBe("taskkill");',
      'expect(host).toEqual("powershell.exe");',
    ].join("\n");
    expect(literals.scanText(text, resolver).map((hit) => hit.line)).toEqual([2, 3]);
  });

  it("accepts a test that takes the expectation from the shared helper, or does not use the resolver", () => {
    const withHelper =
      'import "./helpers/windows-host";\n// app-lifecycle\nexpect(c).toBe("taskkill");';
    expect(literals.scanText(withHelper, resolver)).toEqual([]);
    expect(literals.scanText('expect(c).toBe("taskkill");', resolver)).toEqual([]);
  });

  it("an exception needs a reason and may not outlive its need", () => {
    const dir = fixture({
      "x.test.ts": '// app-lifecycle\nexpect(c).toBe("taskkill");',
      "y.test.ts": "expect(1).toBe(1)",
    });
    expect(literals.scan({ rootDir: dir, allow: [] }).findings).toHaveLength(1);
    const ok = literals.scan({
      rootDir: dir,
      allow: [{ file: "core/__tests__/x.test.ts", reason: "a label" }],
    });
    expect(ok).toEqual({ findings: [], stale: [], noReason: [] });
    const bad = literals.scan({
      rootDir: dir,
      allow: [
        { file: "core/__tests__/x.test.ts", reason: "" },
        { file: "core/__tests__/y.test.ts", reason: "stale" },
      ],
    });
    expect(bad.noReason).toEqual(["core/__tests__/x.test.ts"]);
    expect(bad.stale).toEqual(["core/__tests__/y.test.ts"]);
  });

  it("the real tests are clean", () => {
    expect(literals.scan({ rootDir: ROOT })).toEqual({ findings: [], stale: [], noReason: [] });
  });
});
