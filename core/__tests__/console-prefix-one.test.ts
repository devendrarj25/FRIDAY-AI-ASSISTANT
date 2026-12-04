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

// scripts/setup-python.cjs prints through a guarded file that waits for the owner's patch (its tag is still the old one).
const WAITING_FOR_OWNER = new Set(["scripts/setup-python.cjs"]);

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
    ].filter((file) => !WAITING_FOR_OWNER.has(file));
    expect(files.length).toBeGreaterThan(100);
    const hits: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(path.join(root, file), "utf8");
      if (text.includes(OLD_TAG)) hits.push(file);
      if (/\\\[friday\\\]/.test(text)) hits.push(`${file} (regex)`);
    }
    expect(hits).toEqual([]);
  });

  it("the guarded exception is real and listed, not a silent skip", () => {
    for (const file of WAITING_FOR_OWNER) expect(fs.existsSync(path.join(root, file))).toBe(true);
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
      expect(source, file).toContain('const { PREFIX } = require("./console-table.cjs");');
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
