/**
 * The tessdata_best pin (config/toolchain-versions.json, tessdataBest.files) and the setup script that reads it must agree:
 * the file names in the JSON are the ones the script asks for, a download is checked by size and SHA-256, and the best data
 * is only for a PC with 15 GB of RAM or more. Source pins plus one run of the pure function in PowerShell 7 where it exists
 * (a visible skip elsewhere). Linux evidence only: Windows PowerShell 5.1 itself is unverified.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const root = path.resolve(__dirname, "..", "..");
const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1")).toString("latin1");
const versionsPath = path.join(root, "config", "toolchain-versions.json");
const best = (
  JSON.parse(readFileSync(versionsPath, "utf8")) as {
    tessdataBest: {
      files: Record<string, { url: string; sha256: string; bytes: number }>;
    };
  }
).tessdataBest;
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

describe("tessdata_best: the script and the JSON agree", () => {
  it("reads tessdataBest.files by the <lang>.traineddata names that the JSON holds", () => {
    const pin = fn("Get-TessdataBestPin");
    expect(pin).toContain("$best.files");
    expect(pin).toContain('"$Lang.traineddata"');
    for (const lang of ["hin", "eng"]) {
      expect(best.files[`${lang}.traineddata`]).toBeDefined();
    }
  });

  it("draws the best-data line at 15 GB of RAM (a 16 GB PC reports about 15.8)", () => {
    expect(fn("Get-TessdataBestPin")).toMatch(/\$RamGb -lt 15\b/);
  });

  it("checks size and SHA-256 of a download with -LiteralPath and replaces only a smaller file", () => {
    const install = fn("Install-TesseractBestData");
    expect(install).toContain("(Get-Item -LiteralPath $file).Length");
    expect(install).toMatch(/\.bytes/);
    expect(install).toContain("Get-FileHash -LiteralPath $file -Algorithm SHA256");
    expect(install).toContain("Copy-Item -LiteralPath $file");
    expect(install).not.toMatch(/Test-Path (?!-LiteralPath)/);
  });

  it("stays 7-bit ASCII with CRLF line ends", () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(
      ps1.split("\n").every((line, i, all) => i === all.length - 1 || line.endsWith("\r")),
    ).toBe(true);
  });

  const live = pwsh !== null && process.platform !== "win32";
  it.runIf(live)(
    "Get-TessdataBestPin resolves both languages from the real JSON on a 16 GB PC only",
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-tessbest-"));
      try {
        const file = path.join(dir, "run.ps1");
        const json = versionsPath.replace(/'/g, "''");
        writeFileSync(
          file,
          [
            "$ErrorActionPreference = 'Stop'",
            fn("Get-TessdataBestPin").replace(/\r/g, ""),
            `$Versions = Get-Content -LiteralPath '${json}' -Raw | ConvertFrom-Json`,
            "'HIN=' + (Get-TessdataBestPin 'hin' 15.8).bytes",
            "'ENG=' + (Get-TessdataBestPin 'eng' 15.8).bytes",
            "'SMALL=[' + (Get-TessdataBestPin 'hin' 8) + ']'",
            "'DE=[' + (Get-TessdataBestPin 'de' 32) + ']'",
          ].join("\n"),
        );
        const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
          encoding: "utf8",
          timeout: 60_000,
        });
        const text = `${out.stdout}${out.stderr}`;
        expect(text).toContain(`HIN=${best.files["hin.traineddata"]!.bytes}\n`);
        expect(text).toContain(`ENG=${best.files["eng.traineddata"]!.bytes}\n`);
        expect(text).toContain("SMALL=[]\n");
        expect(text).toContain("DE=[]\n");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
