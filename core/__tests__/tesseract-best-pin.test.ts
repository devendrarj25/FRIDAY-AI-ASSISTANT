/**
 * The tessdata_best rows (config/tool-sources, "Tesseract data best hin" and "... eng") and the setup script that asks the pin
 * resolver for them must agree: the ids the script names are rows that exist, a download is checked by size and SHA-256
 * (by the resolver, then again against the file already on disk), and the best data is only for a PC with 15 GB of RAM or
 * more. Source pins plus one run of the pure function in PowerShell 7 where it exists (a visible skip elsewhere). Linux
 * evidence only: Windows PowerShell 5.1 itself is unverified.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const root = path.resolve(__dirname, "..", "..");
const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1")).toString("latin1");
const sources: Record<string, { sources: { kind: string; repo?: string; path?: string }[] }> = {};
for (const file of readdirSync(path.join(root, "config", "tool-sources"))) {
  if (!file.endsWith(".json")) continue;
  const parsed = JSON.parse(readFileSync(path.join(root, "config", "tool-sources", file), "utf8"));
  Object.assign(sources, parsed.rows ?? {});
}
const fn = (name: string) =>
  ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";

function findPwsh(): string | null {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  if (hasCommand("pwsh")) return "pwsh";
  const prefix = process.env["FRIDAY_PWSH_PREFIX"];
  if (prefix && existsSync(prefix)) {
    for (const version of readdirSync(prefix)) {
      const exe = path.join(prefix, version, "pwsh");
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}
const pwsh = findPwsh();

describe("tessdata_best: the script and the pin resolver's rows agree", () => {
  it("asks for the rows tool-sources defines, one github-commit of tessdata_best per language", () => {
    const pick = fn("Get-TessdataBestRow");
    for (const [lang, id] of [
      ["hin", "Tesseract data best hin"],
      ["eng", "Tesseract data best eng"],
    ] as const) {
      expect(pick, id).toContain(`${lang} = '${id}'`);
      expect(sources[id]?.sources[0], id).toMatchObject({
        kind: "github-commit",
        repo: "tesseract-ocr/tessdata_best",
        path: `${lang}.traineddata`,
      });
    }
  });

  it("draws the best-data line at 15 GB of RAM (a 16 GB PC reports about 15.8)", () => {
    expect(fn("Get-TessdataBestRow")).toMatch(/\$RamGb -lt 15\b/);
  });

  it("checks size and SHA-256 with -LiteralPath, downloads through the resolver, and replaces only a smaller file", () => {
    const install = fn("Install-TesseractBestData");
    expect(install).toContain("(Get-Item -LiteralPath $target).Length");
    expect(install).toMatch(/\.size/);
    expect(install).toContain("Get-FileHash -LiteralPath $target -Algorithm SHA256");
    expect(install).toContain("-ge [long]$found.size");
    expect(install).toContain("Receive-DataRow $row");
    expect(install).toContain("Copy-Item -LiteralPath $file");
    expect(install).not.toMatch(/Test-Path (?!-LiteralPath)/);
    // the resolver checks the size and the SHA-256 of the download, and the install is written down
    expect(fn("Receive-DataRow")).toContain("'download', $Row, '--dest', $file");
    expect(install.indexOf("Copy-Item")).toBeLessThan(install.indexOf("Save-DataRow"));
  });

  it("stays 7-bit ASCII with CRLF line ends", () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(
      ps1.split("\n").every((line, i, all) => i === all.length - 1 || line.endsWith("\r")),
    ).toBe(true);
  });

  const live = pwsh !== null && process.platform !== "win32";
  it.runIf(live)("Get-TessdataBestRow names both languages on a 16 GB PC only", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-tessbest-"));
    try {
      const file = path.join(dir, "run.ps1");
      writeFileSync(
        file,
        [
          "$ErrorActionPreference = 'Stop'",
          fn("Get-TessdataBestRow").replace(/\r/g, ""),
          "'HIN=' + (Get-TessdataBestRow 'hin' 15.8)",
          "'ENG=' + (Get-TessdataBestRow 'eng' 15.8)",
          "'SMALL=[' + (Get-TessdataBestRow 'hin' 8) + ']'",
          "'DE=[' + (Get-TessdataBestRow 'de' 32) + ']'",
        ].join("\n"),
      );
      const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
        encoding: "utf8",
        timeout: 60_000,
      });
      const text = `${out.stdout}${out.stderr}`;
      expect(text).toContain("HIN=Tesseract data best hin\n");
      expect(text).toContain("ENG=Tesseract data best eng\n");
      expect(text).toContain("SMALL=[]\n");
      expect(text).toContain("DE=[]\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
