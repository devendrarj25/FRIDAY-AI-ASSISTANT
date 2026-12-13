/**
 * PyAutoGUI and its helpers publish no wheel. setup-python.cjs runs on load, so its source is checked and the pure
 * helpers are cut out and run: a known source-only package gets one calm line and skips the two pip calls that can only
 * print "no matching distribution".
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  path.resolve(import.meta.dirname, "../../scripts/setup-python.cjs"),
  "utf8",
);
const cut = source.slice(
  source.indexOf("const SOURCE_ONLY_PACKAGES"),
  source.indexOf("function installWithMethods("),
);
const { isSourceOnlyPackage, pipNameOf } = new Function(
  `${cut}\nreturn { isSourceOnlyPackage, pipNameOf };`,
)() as { isSourceOnlyPackage: (s: string) => boolean; pipNameOf: (s: string) => string };

describe("source-only packages", () => {
  it("knows PyAutoGUI and its helpers, and nothing else", () => {
    expect(pipNameOf("PyAutoGUI>=0.9.54")).toBe("PyAutoGUI");
    for (const spec of [
      "PyAutoGUI>=0.9.54",
      "pymsgbox",
      "PyScreeze==1.0",
      "pytweening",
      "MouseInfo",
    ])
      expect(isSourceOnlyPackage(spec)).toBe(true);
    expect(isSourceOnlyPackage("numpy>=2")).toBe(false);
  });
  it("prints one calm line and drops the two doomed pip methods, keeping the explicit index and real fallbacks", () => {
    expect(source).toMatch(/no wheel; installing[\s\S]*?from source with the third method/);
    expect(source).toMatch(/if \(options\.sourceOnly\)/);
    expect(source).toMatch(/\.\.\.\(known \? \{ sourceOnly: true \} : \{\}\)/);
  });
  it("the newest-release way of a source-only package is not wheels-only (that pip call can only fail)", () => {
    const start = source.indexOf('label: "newest releases from PyPI (checked once per run)"');
    const way = source.slice(start, source.indexOf("takeUpgradeSnapshot();", start));
    expect(way).toMatch(
      /options\.sourceOnly\s*\?\s*\["--prefer-binary", "--index-url", "https:\/\/pypi\.org\/simple"\]/,
    );
    expect(way).toContain('options.preferBinaryFirst ? "--prefer-binary" : "--only-binary=:all:"');
  });
});
