/**
 * Fixes of scripts/setup-windows.ps1 found by the setup audit: a user name with an apostrophe in the background
 * update helper, a proxy list without scheme names, the owner's other OCR languages and PATH value kind, and the
 * Hindi OCR data skipped offline. Source pins plus a real PowerShell 7 run of the functions where `pwsh` exists
 * (a visible skip elsewhere). Linux evidence only: not run on Windows.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const root = path.resolve(__dirname, "..", "..");
const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1")).toString("latin1");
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

describe("the background update helper survives an apostrophe in the user name (source)", () => {
  it("passes every path as data (a JSON state file and a quoted -File argument), never inside generated script text", () => {
    const body = fn("Start-RunningToolUpgrades");
    expect(body).toContain("ConvertTo-Json");
    expect(body).toContain("WriteAllText($script:NodeStateFile");
    expect(body).toContain("'-File', ('\"' + $PSCommandPath + '\"')");
    expect(body).toContain("'-NodeUpgradeState', ('\"' + $script:NodeStateFile + '\"')");
    expect(body).not.toMatch(/EncodedCommand|'-Command'|ConvertTo-PsLiteral/);
    expect(ps1).not.toContain("ConvertTo-PsLiteral");
    expect(fn("Invoke-NodeUpgradeHelper")).toContain("ConvertFrom-Json");
  });
});

describe("the owner's OCR languages and PATH survive setup (source)", () => {
  it("writes TESSDATA_PREFIX only through the decision function and merges the owner's languages", () => {
    const body = fn("Install-TesseractHindi");
    expect(body).toContain("Get-TessdataPrefixToWrite");
    expect(body).toContain("Merge-TessdataFolder");
    expect(body).not.toContain("SetEnvironmentVariable('TESSDATA_PREFIX', $folder, 'User')\n");
  });

  it("adds a PATH entry through one helper that keeps the registry value kind", () => {
    expect(fn("Add-UserPathEntry")).toContain("DoNotExpandEnvironmentNames");
    expect(fn("Add-UserPathEntry")).toContain("GetValueKind");
    expect(ps1).not.toContain("SetEnvironmentVariable('Path'");
    expect(ps1.match(/Add-UserPathEntry /g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("records a notice and a follow-up when the Hindi OCR data is skipped offline", () => {
    const body = fn("Install-TesseractHindi");
    const offline = body.slice(
      body.indexOf("\"$env:FRIDAY_OFFLINE\".Trim() -eq '1'"),
      body.indexOf("$pin = $Versions.tessdataHin"),
    );
    expect(offline).toContain("Record-Notice (Get-NoticeId 'Tesseract Hindi data')");
    expect(offline).toContain("Add-FollowUp");
  });
});

describe.runIf(pwsh !== null && process.platform !== "win32")(
  "the functions, run for real in PowerShell 7",
  () => {
    const run = (script: string, names: string[]) => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-swf-"));
      try {
        const file = path.join(dir, "run.ps1");
        const body = names.map((name) => fn(name).replace(/\r/g, "")).join("\n");
        writeFileSync(file, `$ErrorActionPreference = 'Stop'\n${body}\n${script}\n`);
        const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
          encoding: "utf8",
          timeout: 60_000,
        });
        return `${out.stdout}${out.stderr}`;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("the update state file brings a path with an apostrophe back unchanged", () => {
      const out = run(
        [
          `$p = 'C:\\Users\\O''Brien\\AppData\\Local\\Temp\\x.msi'`,
          "$json = (@{ waitPids = @(1); items = @(@{ label = 'Node.js'; msi = $p }) } | ConvertTo-Json -Depth 5)",
          "$back = $json | ConvertFrom-Json",
          "'BACK=' + $back.items[0].msi",
        ].join("\n"),
        [],
      );
      expect(out).toContain("BACK=C:\\Users\\O'Brien\\AppData\\Local\\Temp\\x.msi");
    });

    it("ConvertTo-ProxyUrl takes the first entry of a list without scheme names", () => {
      const out = run(
        [
          "'A=' + (ConvertTo-ProxyUrl 'h:80;h2:80')",
          "'B=' + (ConvertTo-ProxyUrl 'h:80 h2:80')",
          "'C=' + (ConvertTo-ProxyUrl 'http=a:1;https=b:2')",
          "'D=' + (ConvertTo-ProxyUrl 'proxy.corp:8080')",
        ].join("\n"),
        ["ConvertTo-ProxyUrl"],
      );
      expect(out).toContain("A=http://h:80\n");
      expect(out).toContain("B=http://h:80\n");
      expect(out).toContain("C=http://b:2\n");
      expect(out).toContain("D=http://proxy.corp:8080\n");
    });

    it("Get-TessdataPrefixToWrite writes only when the variable is unset or already ours", () => {
      const out = run(
        [
          "'A=[' + (Get-TessdataPrefixToWrite '' 'C:\\u\\tessdata') + ']'",
          "'B=[' + (Get-TessdataPrefixToWrite 'c:\\U\\Tessdata' 'C:\\u\\tessdata') + ']'",
          "'C=[' + (Get-TessdataPrefixToWrite 'D:\\mine\\tessdata' 'C:\\u\\tessdata') + ']'",
        ].join("\n"),
        ["Get-TessdataPrefixToWrite"],
      );
      expect(out).toContain("A=[C:\\u\\tessdata]");
      expect(out).toContain("B=[C:\\u\\tessdata]");
      expect(out).toContain("C=[]");
    });

    it("Merge-TessdataFolder copies the owner's languages and configs and keeps what is there", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-tess-"));
      try {
        const owner = path.join(dir, "owner");
        const shipped = path.join(dir, "shipped");
        const target = path.join(dir, "target");
        for (const folder of [owner, shipped, target]) mkdirSync(folder, { recursive: true });
        mkdirSync(path.join(shipped, "configs"));
        writeFileSync(path.join(shipped, "configs", "tsv"), "x");
        writeFileSync(path.join(owner, "deu.traineddata"), "deu");
        writeFileSync(path.join(owner, "eng.traineddata"), "owner-eng");
        writeFileSync(path.join(shipped, "eng.traineddata"), "shipped-eng");
        writeFileSync(path.join(shipped, "osd.traineddata"), "osd");
        writeFileSync(path.join(target, "hin.traineddata"), "hin");
        const out = run(
          `Merge-TessdataFolder @('${owner}', '${shipped}') '${target}'\n(Get-ChildItem -Recurse -File '${target}' | ForEach-Object { $_.FullName.Substring('${target}'.Length + 1) } | Sort-Object) -join ','\nGet-Content -Raw '${path.join(target, "eng.traineddata")}'`,
          ["Merge-TessdataFolder"],
        );
        expect(out).toContain(
          "configs/tsv,deu.traineddata,eng.traineddata,hin.traineddata,osd.traineddata",
        );
        expect(out).toContain("owner-eng");
        expect(out).not.toContain("shipped-eng");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("Get-PathWithEntry appends once, keeps %VARS% unexpanded, and finds an entry in any case", () => {
      const out = run(
        [
          "'A=' + (Get-PathWithEntry '%USERPROFILE%\\bin;C:\\x' 'C:\\new')",
          "'B=[' + (Get-PathWithEntry 'C:\\x;C:\\NEW' 'c:\\new') + ']'",
          "'C=' + (Get-PathWithEntry '' 'C:\\new')",
        ].join("\n"),
        ["Get-PathWithEntry"],
      );
      expect(out).toContain("A=%USERPROFILE%\\bin;C:\\x;C:\\new");
      expect(out).toContain("B=[]");
      expect(out).toContain("C=C:\\new");
    });
  },
);
