/**
 * Owner log of 2026-12-20, setup step 2 (scripts/setup-windows.ps1):
 *  - winget is asked what its catalogue offers (`winget show`) before it is asked to install or upgrade; an id that offers
 *    nothing newer than the installed copy is skipped with one line, so a lagging catalogue never costs three failing winget
 *    runs (exit -1978335189, 0x8A15002B) on every setup, for Tesseract and every winget method of the toolchain;
 *  - an unsigned installer accepted by its published SHA-256 is said in plain words, never with Windows' script-signing
 *    text ("You cannot run this script ... about_Execution_Policies");
 *  - the Hindi OCR data goes into Tesseract's own tessdata folder (/LANGUAGES=hin on every installer road, or one checked copy),
 *    so every program finds hin without TESSDATA_PREFIX; FRIDAY's own folder stays a complete fallback (hin AND eng);
 *  - the latest-release line says how the check really runs (per tool), not "once a day".
 * Source pins plus real PowerShell 7 runs of the functions with stubs where `pwsh` exists (FRIDAY_PWSH or PATH; a visible skip
 * elsewhere). Linux evidence only: winget, the installer switch and the permission prompt are unverified on Windows.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  return hasCommand("pwsh") ? "pwsh" : null;
}
const pwsh = findPwsh();

describe("winget is asked what it offers before it installs (source)", () => {
  it("Update-IfNewer skips an id whose offer is not newer, and remembers an id winget answered nothing newer for", () => {
    const body = fn("Update-IfNewer");
    const skip = body.indexOf('(Test-WingetNothingNewer $Label $id "$before")');
    expect(skip).toBeGreaterThan(-1);
    expect(skip).toBeLessThan(
      body.indexOf("asking the official winget source for a newer release"),
    );
    expect(body).toContain('$script:WingetNothingNewer[$id] = "exit code $code"');
    // every id skipped is the answer, not "winget does not manage this copy"
    expect(body.indexOf("if ($skippedIds -gt 0)")).toBeLessThan(
      body.indexOf("winget does not manage this copy"),
    );
  });

  it("both method loops skip a winget method with nothing newer, without a failure row, and count it as not newer", () => {
    for (const loop of [
      fn("Ensure-Tool"),
      ps1.slice(ps1.indexOf("  function Ensure-RequiredCommand(")),
    ]) {
      expect(loop).toContain(
        '$method.WingetId -and (Test-WingetNothingNewer $Label "$($method.WingetId)" "$found")) { $notNewerFailures++; continue }',
      );
      expect(loop).toContain(
        "$reason -match 'is not newer than the installed|winget has nothing newer'",
      );
    }
  });

  it("every winget method of the toolchain names its id, and Install-WingetPackage remembers a nothing-newer answer", () => {
    for (const id of [
      "Git.Git",
      "Microsoft.PowerShell",
      "Gyan.FFmpeg",
      "Gyan.FFmpeg.Essentials",
      "tesseract-ocr.tesseract",
      "UB-Mannheim.TesseractOCR",
    ])
      expect(ps1).toContain(`WingetId = '${id}'; Action = { Install-WingetPackage '${id}' }`);
    expect(ps1).toContain('Series = "$series"; WingetId = "$wingetId";');
    const winget = fn("Install-WingetPackage");
    expect(winget.indexOf("$script:WingetNothingNewer[$PackageId]")).toBeLessThan(
      winget.indexOf('throw "winget has nothing newer for $PackageId'),
    );
  });

  it("the offer is read with a time limit and only for a plain package id", () => {
    const offer = fn("Get-WingetOfferedVersion");
    expect(offer).toContain(
      "show --id $Id --exact --source winget --disable-interactivity --accept-source-agreements",
    );
    expect(offer).toContain("WaitForExit(60000)");
    expect(offer).toContain("$Id -match '^[A-Za-z0-9][A-Za-z0-9.+_-]*$'");
    expect(offer).not.toMatch(/winget\.exe\s+install|'install'/);
  });

  it("the step-2 line says the check is per tool, not once a day for all", () => {
    expect(ps1).not.toContain("latest-release check: on, once a day");
    expect(ps1).toContain(
      "latest-release check: on, per tool (its official source)'\r\n    Write-Step 'a recent answer of the same source is reused'",
    );
  });
});

describe("the signature line of an unsigned installer accepted by checksum (source)", () => {
  it("prints Windows' StatusMessage only in the UnknownError retry, and names the unsigned file in plain words", () => {
    const sign = fn("Assert-InstallerSignature");
    const loop = sign.slice(
      sign.indexOf("while ($status -eq 'UnknownError'"),
      sign.indexOf("if ($signature.SignerCertificate)"),
    );
    expect(sign.split("$signature.StatusMessage").length - 1).toBe(1);
    expect(loop).toContain("$signature.StatusMessage");
    expect(sign).not.toContain('"signature status $status`: ');
    expect(sign).toContain("'not Authenticode-signed; its published SHA-256 matched'");
    expect(sign).toContain("Write-DownloadRow 'sha256' $how");
  });
});

describe("Hindi data in Tesseract's own folder (source)", () => {
  it("every installer road passes /LANGUAGES=hin (the official installer adds it to its own tessdata)", () => {
    expect(ps1).toContain("$script:TesseractLanguagesArg = '/LANGUAGES=hin'");
    expect(ps1).toContain(
      "Install-FromGitHubRelease 'tesseract-ocr/tesseract' '*w64-setup*.exe' @('/S', $script:TesseractLanguagesArg)",
    );
    expect(fn("Install-ResolvedTesseract")).toContain("@('/S', $script:TesseractLanguagesArg)");
    expect(ps1).toContain(
      "$script:WingetCustomArgs = @{ 'tesseract-ocr.tesseract' = $script:TesseractLanguagesArg; 'UB-Mannheim.TesseractOCR' = $script:TesseractLanguagesArg }",
    );
    expect(fn("Install-WingetPackage")).toContain("$installArgs += @('--custom', $custom)");
    // The upgrade keeps the literal Invoke-WingetQuiet @('upgrade', ...) call (windows-build-flow contract) and adds the
    // custom arguments of that id inside it.
    expect(fn("Update-IfNewer")).toContain("$customArgs = @('--custom'");
    expect(fn("Update-IfNewer")).toMatch(
      /Invoke-WingetQuiet @\('upgrade', [^\r\n]*; \$customArgs\) "winget \$Label"/,
    );
  });

  it("a found folder is made complete and must give hin AND eng; no 'for this run' line; the checked file goes to the engine", () => {
    const body = fn("Install-TesseractHindi");
    expect(body).not.toContain("points there for this run");
    const found = body.slice(
      body.indexOf("$dataFolder = Find-TessdataFolder $exe"),
      body.indexOf("# Nothing usable"),
    );
    expect(found).toContain(
      "Merge-TessdataFolder @((Join-Path (Split-Path -Parent $exe) 'tessdata')) $own",
    );
    expect(found).toContain("if (Test-TessdataComplete $exe $dataFolder)");
    expect(found).toContain("Install-TesseractBestData $exe");
    expect(found).toContain("Add-TesseractEngineHindi $exe $dataFolder");
    // the three "does not list Hindi" lines are only for the case nothing usable was found
    expect(body.indexOf("Tesseract does not list Hindi (hin)")).toBeGreaterThan(
      body.indexOf("# Nothing usable"),
    );
    expect(fn("Test-TessdataComplete")).toContain(
      "($langs -contains 'hin') -and ($langs -contains 'eng')",
    );
  });

  it("the engine copy is verified by SHA-256, read from the engine folder itself, and a declined prompt is remembered", () => {
    const add = fn("Add-TesseractEngineHindi");
    expect(add).toContain("Get-FileHash -LiteralPath $target -Algorithm SHA256");
    expect(add).toContain("@(Get-TesseractLangs $Exe $engine) -contains 'hin'");
    // The elevated copy runs a small script file of PowerShell literals (never -EncodedCommand, which setup never uses).
    expect(add).toContain("'-File', ('\"' + $copyScript + '\"')");
    expect(add).toContain(`$literal = { param($Text) "'" + ("$Text" -replace "'", "''") + "'" }`);
    expect(add).not.toContain("-EncodedCommand");
    expect(add).toContain("tesseract-engine-hindi-declined.stamp");
    expect(add).toContain("$script:UacDeclinedTools.ContainsKey($tool)");
    expect(add).not.toMatch(/Record-Notice|Write-Notice|NoticeCount/);
    // never the user variable
    expect(ps1).not.toMatch(
      /SetEnvironmentVariable\('TESSDATA_PREFIX', \$(?!null)[^,)]+, 'User'\)/,
    );
  });
});

describe.runIf(pwsh !== null)("run for real in PowerShell 7", () => {
  const run = (script: string, names: string[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-winget-offer-"));
    try {
      const file = path.join(dir, "run.ps1");
      const body = names.map((name) => fn(name).replace(/\r/g, "")).join("\n");
      writeFileSync(file, `$ErrorActionPreference = 'Stop'\n${body}\n${script}\n`);
      const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
        encoding: "utf8",
        timeout: 90_000,
      });
      // PowerShell on Windows ends lines with CRLF; the assertions read lines, so compare with LF.
      return `${out.stdout}${out.stderr}`.replace(/\r\n/g, "\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const versionFns = ["ConvertTo-ComparableVersion", "Compare-ToolVersion"];

  it("reads the Version line of `winget show`, and '' for a localized or empty answer", () => {
    const out = run(
      [
        '$en = "Found Tesseract OCR [tesseract-ocr.tesseract]`r`nVersion: 5.5.0.20241111`r`nPublisher: tesseract-ocr"',
        "'A=' + (Get-WingetShowVersion $en)",
        "'B=[' + (Get-WingetShowVersion \"Gefunden Tesseract`nVersion des Pakets: 5.5.0\") + ']'",
        "'C=[' + (Get-WingetShowVersion '') + ']'",
      ].join("\n"),
      ["Get-WingetShowVersion"],
    );
    expect(out).toContain("A=5.5.0.20241111\n");
    expect(out).toContain("B=[]\n");
    expect(out).toContain("C=[]\n");
  });

  it("skips an older or equal offer with one line, keeps a newer or unreadable one, and remembers the answer", () => {
    const out = run(
      [
        "$script:WingetNothingNewer = @{}",
        'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
        "$script:Offers = @{ 'old.id' = '5.5.0.20241111'; 'new.id' = '5.6.0'; 'git.id' = '2.56.1.2' }",
        "function Get-WingetOfferedVersion([string]$Id) { if ($script:Offers.ContainsKey($Id)) { $script:Offers[$Id] } else { '' } }",
        "'OLD=' + (Test-WingetNothingNewer 'Tesseract OCR' 'old.id' '5.5.3.20260724')",
        "'AGAIN=' + (Test-WingetNothingNewer 'Tesseract OCR' 'old.id' '')",
        "'NEW=' + (Test-WingetNothingNewer 'Tesseract OCR' 'new.id' '5.5.3')",
        "'UNREAD=' + (Test-WingetNothingNewer 'Tesseract OCR' 'none.id' '5.5.3')",
        "'GIT=' + (Test-WingetNothingNewer 'Git' 'git.id' '2.56.1.windows.2')",
        "'KEYS=' + (($script:WingetNothingNewer.Keys | Sort-Object) -join ',')",
      ].join("\n"),
      [...versionFns, "Test-WingetNothingNewer"],
    );
    expect(out).toContain("OLD=True\n");
    expect(out).toContain("AGAIN=True\n");
    expect(out).toContain("NEW=False\n");
    expect(out).toContain("UNREAD=False\n");
    expect(out).toContain("GIT=True\n");
    expect(out).toContain("KEYS=git.id,old.id\n");
    // one line per skipped id, never a second line for the remembered one
    expect(
      out.match(/winget offers 5\.5\.0\.20241111 \(old\.id\), not newer than 5\.5\.3\.20260724/g),
    ).toHaveLength(1);
  });

  it("Update-IfNewer asks winget nothing when every id offers nothing newer, and does not call the copy unmanaged", () => {
    const out = run(
      [
        "$script:UpdateWanted = $true",
        "$script:ToolVanished = ''",
        "$script:WingetNothingNewer = @{}",
        "function winget.exe { }",
        'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
        'function Write-MethodFailure([string]$a, [string]$b) { Write-Host "FAIL: $a | $b" }',
        "function Refresh-Path { }",
        'function Set-ToolChecked($a, $b) { Write-Host "CHECKED: $a" }',
        "function Get-Version($c, $a) { '5.5.3.20260724' }",
        'function Test-WingetNothingNewer($l, $i, $v) { Write-Host "SKIP: $i"; $true }',
        "function Invoke-WingetQuiet($wingetArgs, $label) { Write-Host 'WINGET CALLED' }",
        "Update-IfNewer 'Tesseract OCR' @('tesseract-ocr.tesseract', 'UB-Mannheim.TesseractOCR') 'tesseract.exe' @('--version')",
        "'END'",
      ].join("\n"),
      ["Get-InstallerExitKind", "ConvertTo-SignedExitCode", "Update-IfNewer"],
    );
    expect(out).toContain("SKIP: tesseract-ocr.tesseract");
    expect(out).toContain("SKIP: UB-Mannheim.TesseractOCR");
    expect(out).toContain("CHECKED: Tesseract OCR");
    expect(out).not.toContain("WINGET CALLED");
    expect(out).not.toContain("does not manage this copy");
    expect(out).not.toContain("FAIL:");
    expect(out).toContain("END");
  });

  it("an unsigned installer accepted by its SHA-256 prints no execution-policy text", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-sign-"));
    try {
      const exe = path.join(dir, "tesseract-ocr-w64-setup-5.5.6.exe");
      writeFileSync(exe, "MZ fake");
      const out = run(
        [
          'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
          'function Write-DownloadRow([string]$c, [string]$d) { Write-Host "ROW: $c | $d" }',
          "function Clear-PendingDownload { }",
          "function Get-SignerNames($c) { @() }",
          "function Get-AuthenticodeSignature { param($LiteralPath) [pscustomobject]@{ Status = 'NotSigned'; StatusMessage = 'The file is not digitally signed. You cannot run this script on the current system. about_Execution_Policies'; SignerCertificate = $null } }",
          `Assert-InstallerSignature '${exe}' @('Universit') $true`,
          "'END'",
        ].join("\n"),
        ["Test-PublisherIsSigner", "Assert-InstallerSignature"],
      );
      expect(out).toContain("ROW: sha256 | not Authenticode-signed; its published SHA-256 matched");
      expect(out).not.toContain("You cannot run this script");
      expect(out).not.toContain("about_Execution_Policies");
      expect(out).toContain("END");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("Tesseract's own folder gets the checked Hindi file", () => {
    // A stand-in for tesseract.exe: --list-langs lists the *.traineddata of TESSDATA_PREFIX (else of its own tessdata).
    const fake = [
      "$folder = if ($env:TESSDATA_PREFIX) { $env:TESSDATA_PREFIX } else { Join-Path $PSScriptRoot 'tessdata' }",
      'Write-Output "List of available languages in `"$folder/`" (n):"',
      "Get-ChildItem -LiteralPath $folder -Filter '*.traineddata' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.BaseName }",
    ].join("\n");
    const layout = () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-tessdata-"));
      const engine = path.join(dir, "Tesseract-OCR");
      const own = path.join(dir, "own");
      mkdirSync(path.join(engine, "tessdata"), { recursive: true });
      mkdirSync(own, { recursive: true });
      writeFileSync(path.join(engine, "tesseract.ps1"), fake);
      writeFileSync(path.join(engine, "tessdata", "eng.traineddata"), "eng");
      writeFileSync(path.join(engine, "tessdata", "osd.traineddata"), "osd");
      writeFileSync(path.join(own, "hin.traineddata"), "hin-checked");
      writeFileSync(path.join(own, "eng.traineddata"), "eng");
      return { dir, engine, own, exe: path.join(engine, "tesseract.ps1") };
    };
    const fns = [
      "Test-SameFolder",
      "Test-FolderWritable",
      "Get-TesseractLangs",
      "Test-TesseractHindi",
      "Test-TessdataComplete",
      "Add-TesseractEngineHindi",
    ];
    const stubs = (dir: string) =>
      [
        `$Root = '${dir}'`,
        "$script:UacDeclinedTools = @{}",
        'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
        "function Start-InstallerProcess { throw 'no prompt in this test' }",
        "function Wait-InstallerProcess { }",
        "Remove-Item Env:\\CI -ErrorAction SilentlyContinue",
        "Remove-Item Env:\\GITHUB_ACTIONS -ErrorAction SilentlyContinue",
        "Remove-Item Env:\\TESSDATA_PREFIX -ErrorAction SilentlyContinue",
      ].join("\n");

    it("a folder with hin but no eng is not complete; with both it is", () => {
      const at = layout();
      try {
        const half = path.join(at.dir, "half");
        mkdirSync(half);
        writeFileSync(path.join(half, "hin.traineddata"), "hin");
        const out = run(
          [
            stubs(at.dir),
            `'HALF=' + (Test-TessdataComplete '${at.exe}' '${half}')`,
            `'FULL=' + (Test-TessdataComplete '${at.exe}' '${at.own}')`,
          ].join("\n"),
          fns,
        );
        expect(out).toContain("HALF=False\n");
        expect(out).toContain("FULL=True\n");
      } finally {
        rmSync(at.dir, { recursive: true, force: true });
      }
    });

    it("copies hin into a writable engine folder, verifies it, and the engine lists hin with no TESSDATA_PREFIX", () => {
      const at = layout();
      try {
        const out = run(
          [
            stubs(at.dir),
            `'ADDED=' + (Add-TesseractEngineHindi '${at.exe}' '${at.own}')`,
            "'HIN=' + (Test-TesseractHindi '" + at.exe + "')",
          ].join("\n"),
          fns,
        );
        expect(out).toContain("ADDED=True\n");
        expect(out).toContain("HIN=True\n");
        expect(out).toContain("every program reads Hindi and English");
        expect(readFileSync(path.join(at.engine, "tessdata", "hin.traineddata"), "utf8")).toBe(
          "hin-checked",
        );
      } finally {
        rmSync(at.dir, { recursive: true, force: true });
      }
    });

    it("after a declined prompt it does not ask again, says FRIDAY's OCR folder, and leaves the engine as it is", () => {
      const at = layout();
      try {
        mkdirSync(path.join(at.dir, ".cache"));
        writeFileSync(path.join(at.dir, ".cache", "tesseract-engine-hindi-declined.stamp"), "x");
        const out = run(
          [
            stubs(at.dir),
            "Remove-Item Env:\\FRIDAY_SETUP_UPDATE -ErrorAction SilentlyContinue",
            `'ADDED=' + (Add-TesseractEngineHindi '${at.exe}' '${at.own}')`,
          ].join("\n"),
          fns,
        );
        expect(out).toContain("ADDED=False\n");
        expect(out).toContain(`FRIDAY's OCR uses ${at.own} (hin, eng, osd)`);
        expect(out).toContain("FRIDAY_SETUP_UPDATE=1 asks again");
        expect(existsSync(path.join(at.engine, "tessdata", "hin.traineddata"))).toBe(false);
      } finally {
        rmSync(at.dir, { recursive: true, force: true });
      }
    });
  });
});

describe("the environment check names where the Hindi data is used (source)", () => {
  it("says FRIDAY's OCR uses the per-user folder, never the stale 'open a new terminal for TESSDATA_PREFIX'", () => {
    const check = readFileSync(path.join(root, "scripts", "check-environment.cjs"), "utf8");
    expect(check).not.toContain("open a new terminal for TESSDATA_PREFIX");
    expect(check).toContain(
      "hin (in ${hindi.folder}, used by FRIDAY's OCR; Tesseract's own folder does not list it yet, npm run setup adds it)",
    );
  });
});
