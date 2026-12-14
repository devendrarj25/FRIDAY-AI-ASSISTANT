/**
 * A script FRIDAY's setup runs directly (setup-python, prefetch-models, ensure-electron) re-reads the Windows PATH
 * when it is the entry point, so a tool an earlier step just installed is found in the same console. It never does so
 * at import (a test or another script that requires the file must not touch the process PATH).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const ENTRY_POINTS = [
  "scripts/setup-python.cjs",
  "scripts/prefetch-models.cjs",
  "scripts/ensure-electron.cjs",
];
const GUARDED =
  /^if \(require\.main === module\) require\("\.\/win-path\.cjs"\)\.refreshWindowsPath\(\);$/m;

describe("the PATH is refreshed by the entry point only", () => {
  for (const file of ENTRY_POINTS) {
    it(`${file} refreshes it once, inside the entry-point guard`, () => {
      const source = read(file);
      expect(source).toMatch(GUARDED);
      expect(source.match(/refreshWindowsPath\(/g)).toHaveLength(1);
    });

    it(`${file} runs the refresh before its first tool check`, () => {
      const source = read(file);
      const at = source.search(GUARDED);
      const firstSpawn = source.search(/spawnSync\(|execFileSync\(|\bdetectTools\(/);
      expect(firstSpawn === -1 || at < firstSpawn).toBe(true);
    });
  }

  it("requiring the scripts leaves the process PATH alone", () => {
    const before = process.env["PATH"];
    require_(path.join(root, "scripts/prefetch-models.cjs"));
    expect(process.env["PATH"]).toBe(before);
  });
});
