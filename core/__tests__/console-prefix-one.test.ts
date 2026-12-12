/**
 * One console prefix: every sentence setup, Doctor and the build print starts with the tag from
 * scripts/console-table.cjs (`[FRIDAY]`), never with a lower-case `[friday]`. The chain files take the tag from the
 * helper (`PREFIX`), not from a typed literal.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const { PREFIX } = require_("../../scripts/console-table.cjs") as { PREFIX: string };

// The old tag, built at run time so this file itself carries no such literal.
const OLD_TAG = ["[", "friday", "]"].join("");

const printers = (dir: string, extension: RegExp): string[] =>
  fs
    .readdirSync(path.join(root, dir))
    .filter((name) => extension.test(name))
    .map((name) => `${dir}/${name}`);

const codeLines = (file: string): string[] =>
  fs
    .readFileSync(path.join(root, file), "utf8")
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line));

describe("one console prefix", () => {
  it("is the one tag of console-table.cjs", () => {
    expect(PREFIX).toBe("[FRIDAY]");
  });

  it("no script, electron module or Windows smoke prints the lower-case tag", () => {
    const files = [
      ...printers("scripts", /\.(cjs|sh|ps1|cmd)$/),
      ...printers("electron", /\.cjs$/),
    ];
    expect(files.length).toBeGreaterThan(100);
    const hits: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(path.join(root, file), "utf8");
      if (text.includes(OLD_TAG)) hits.push(file);
      if (/\\\[friday\\\]/.test(text)) hits.push(`${file} (regex)`);
    }
    expect(hits).toEqual([]);
  });

  it("the Python setup, which printed the old tag longest, prints the new one and takes it from the helper", () => {
    const source = fs.readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
    expect(source.includes(OLD_TAG)).toBe(false);
    expect(/\\\[friday\\\]/.test(source)).toBe(false);
    expect(source).toMatch(
      /const \{ PREFIX(?:, \w+)*, formatBytes(?:, \w+)* \} = require\("\.\/console-table\.cjs"\);/,
    );
    expect(source).toContain("console.log(`${PREFIX} ${m}`)");
  });

  it("setup, Doctor and build files take the tag from the helper, with no typed literal in code", () => {
    for (const name of [
      "build-pipeline",
      "setup-notices",
      "verified-stamp",
      "check-environment",
      "doctor-probes",
      "electron-pack",
      "doctor",
      "doctor-fix",
    ]) {
      const file = `scripts/${name}.cjs`;
      const source = fs.readFileSync(path.join(root, file), "utf8");
      expect(source, file).toMatch(
        /const \{ PREFIX(?:, \w+)* \} = require\("\.\/console-table\.cjs"\);/,
      );
      expect(source, file).toContain("${PREFIX}");
      expect(
        codeLines(file).filter((line) => line.includes("[FRIDAY]")),
        file,
      ).toEqual([]);
    }
  });

  it("the Windows entry scripts print no lower-case tag and keep their shape", () => {
    const ps1 = fs.readFileSync(path.join(root, "scripts/setup-windows.ps1"), "utf8");
    const cmd = fs.readFileSync(path.join(root, "scripts/build-windows.cmd"), "utf8");
    expect(ps1.includes(OLD_TAG)).toBe(false);
    expect(cmd.includes(OLD_TAG)).toBe(false);
    expect(ps1).toContain("[FRIDAY] Step");
    expect(cmd).toContain("[FRIDAY] Part 1 of 3 - setup");
  });
});
