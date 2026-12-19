/**
 * The Windows script formats are stored with LF and checked out with CRLF (.gitattributes: *.nsh, *.ps1, *.cmd, *.bat
 * text eol=crlf). A line written with a doubled carriage return (CR CR LF) survives that normalisation as a stray CR,
 * so a Windows checkout of the build then shows the file as changed and the package job's clean-checkout gate fails.
 * Every such file in the working tree has only plain CRLF or plain LF line ends, never a stray CR.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repo = process.cwd();
const EXT = /\.(nsh|ps1|cmd|bat)$/i;
const SKIP = new Set([
  "node_modules",
  ".git",
  "release",
  "dist",
  "dist-desktop",
  ".cache",
  ".venv",
  "runtime",
  "cache",
]);

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = path.join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, out);
    else if (EXT.test(name)) out.push(full);
  }
}

describe("Windows script files carry no stray carriage return", () => {
  const files: string[] = [];
  for (const top of ["installer", "scripts", "builder", "updater"]) {
    try {
      walk(path.join(repo, top), files);
    } catch {
      /* a folder that is not in this checkout */
    }
  }

  it("finds the installer and the setup scripts", () => {
    const names = files.map((f) => path.relative(repo, f).replace(/\\/g, "/"));
    expect(names).toContain("installer/build/installer.nsh");
    expect(names).toContain("scripts/setup-windows.ps1");
  });

  it("no line ends in a doubled carriage return or holds a lone one", () => {
    const bad: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "latin1");
      const stray = text.replace(/\r\n/g, "").includes("\r");
      if (stray) bad.push(path.relative(repo, file));
    }
    expect(bad).toEqual([]);
  });
});
