/**
 * scripts/setup-windows.ps1, the hardening round: installer exit codes (restart is not a failure), elevation of per-machine
 * installers, winget repair, restart-needed Visual C++, a Ctrl+C that ends setup once, locked-file and OneDrive guards for
 * npm ci, bounded downloads, `-LiteralPath`, the `-QuickEdit off|restore` switch, the report-only step 11, the real tally
 * of the packs stage and the tessdata_best choice of a 16 GB PC. Source pins plus a real PowerShell 7 run of the pure
 * functions where `pwsh` exists (a visible skip elsewhere). Linux evidence only: Windows PowerShell 5.1, UAC, winget,
 * msiexec and the console modes run on the owner's PC.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";
import { writeCommandStub } from "./helpers/platform-command";

const root = path.resolve(__dirname, "..", "..");
const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1")).toString("latin1");
const fn = (name: string) =>
  ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";
const stage = (n: number) => {
  const start = ps1.indexOf(`Write-Stage ${n} '`);
  expect(start).toBeGreaterThan(-1);
  const next = ps1.indexOf(`Write-Stage ${n + 1} '`, start);
  return ps1.slice(start, next < 0 ? ps1.indexOf("} catch {", start) : next);
};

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

describe("the report-only step 11 (no --fix)", () => {
  it("runs check-environment without --fix and says it downloads and installs nothing", () => {
    const body = stage(11);
    expect(body).toContain("scripts\\check-environment.cjs --summary --in-setup");
    expect(body).not.toContain("--fix");
    expect(ps1).not.toMatch(/check-environment\.cjs --fix/);
    expect(body).toContain("downloads and installs nothing");
    expect(body).toMatch(
      /is still missing \(see the rows above, each names the command that fixes it\)/,
    );
  });
});

describe("-QuickEdit off|restore", () => {
  it("is a validated switch that toggles only the current console and exits 0 before any setup work", () => {
    const param = ps1.slice(0, ps1.indexOf("\r\n)\r\n"));
    expect(param).toContain("[ValidateSet('off', 'restore')][string]$QuickEdit = ''");
    const at = ps1.indexOf("if ($QuickEdit) {");
    expect(at).toBeGreaterThan(-1);
    const branch = ps1.slice(
      at,
      ps1.indexOf("$script:ConsoleModeBefore = Disable-ConsoleQuickEdit"),
    );
    expect(branch).toContain("Set-ConsoleQuickEditSwitch $QuickEdit");
    expect(branch).toContain("exit 0");
    expect(at).toBeLessThan(ps1.indexOf("Push-Location -LiteralPath $Root"));
    expect(at).toBeLessThan(ps1.indexOf("Initialize-SetupRun\r\n  Wait-RunningToolsUpgrade"));
    // the mode before is kept per console window, so a later powershell.exe can put it back
    const body = fn("Set-ConsoleQuickEditSwitch");
    expect(body).toContain("friday-quickedit-{0}.txt");
    expect(body).toContain("Restore-ConsoleQuickEdit $saved");
    expect(body).toContain("Disable-ConsoleQuickEdit -LoadOnly");
    expect(fn("Set-ProxyEnvFromWindows")).toContain("if ($QuickEdit) { return }");
  });
});

describe("installer and winget exit codes", () => {
  it("treats restart-wanted codes as installed, the already-installed codes as ok, and the rest as failures", () => {
    const body = fn("Get-InstallerExitKind");
    for (const code of ["-1978335189", "-1978335135", "3010", "1641", "-1978334967", "-1978334965"])
      expect(body).toContain(code);
    expect(fn("Install-WingetPackage")).toContain("$exitKind -eq 'fail'");
    expect(fn("Install-WingetPackage")).not.toMatch(/\$code -ne 0 -and \$code -ne -1978335189/);
    expect(fn("Install-Package")).toContain("Get-InstallerExitKind $process.ExitCode");
    expect(fn("Install-Package")).toContain("Set-RestartWanted");
    expect(fn("Update-IfNewer")).toContain("Get-InstallerExitKind $code");
  });

  it("makes a restart-wanted install a closing follow-up and refreshes the PATH", () => {
    const wing = fn("Install-WingetPackage");
    expect(wing).toContain("Set-RestartWanted $PackageId $code");
    expect(wing.indexOf("Set-RestartWanted")).toBeLessThan(wing.indexOf("Refresh-Path"));
    expect(fn("Set-RestartWanted")).toContain("Add-FollowUp");
  });

  it("says a vendor installer past its limit hit a time limit, not that it 'made no progress'", () => {
    expect(fn("Install-Package")).toContain("did not finish within its time limit");
    expect(fn("Install-Package")).not.toContain("made no progress");
    expect(fn("Wait-InstallerProcess")).not.toContain("' ' * 78");
    // The row is cut and wiped as wide as this console (Get-LineWidth reads the window), with ESC[K where VT is on.
    expect(fn("Wait-InstallerProcess")).toContain("Get-LineWidth");
    expect(fn("Wait-InstallerProcess")).toContain("[char]27");
    expect(fn("Wait-InstallerProcess")).not.toContain("$erase = 78");
  });
});

describe("elevation of per-machine installers", () => {
  it("starts a per-machine MSI through UAC when the window is not elevated, and retries error 740 with RunAs", () => {
    const pkg = fn("Install-Package");
    expect(pkg).toContain("Start-InstallerProcess 'msiexec.exe' $arguments $true");
    expect(pkg).not.toMatch(/Start-Process 'msiexec\.exe'/);
    const start = fn("Start-InstallerProcess");
    expect(start).toContain("-Verb RunAs");
    expect(start.match(/-Verb RunAs/g)).toHaveLength(2);
    expect(start).toContain("Test-ElevationRequired $_");
    expect(fn("Write-ElevationNote")).toContain("may ask for permission (UAC)");
    expect(fn("Install-WingetPackage")).toContain("Write-ElevationNote");
  });
});

describe("winget repair (config/agent-toolkit.json wingetRepair)", () => {
  it("registers the App Installer package and updates the source once, before the first winget call gives up", () => {
    const toolkit = JSON.parse(
      readFileSync(path.join(root, "config/agent-toolkit.json"), "utf8"),
    ) as {
      wingetRepair: { steps: string[] };
    };
    const register = toolkit.wingetRepair.steps[0] ?? "";
    expect(register).toContain(
      "-RegisterByFamilyName -MainPackage Microsoft.DesktopAppInstaller_8wekyb3d8bbwe",
    );
    const repair = fn("Repair-Winget");
    expect(repair).toContain(
      "Add-AppxPackage -RegisterByFamilyName -MainPackage 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe'",
    );
    expect(repair).toContain("'source', 'update'");
    expect(repair).toContain("$script:WingetRepairTried");
    const install = fn("Install-WingetPackage");
    expect(install).toContain(
      "if (-not (Repair-Winget)) { throw 'winget (App Installer) is not available on this PC' }",
    );
  });

  it("runs a winget of a log or redirected run under the same limit, and bounds the no-Node.js fallback", () => {
    const quiet = fn("Invoke-WingetQuiet");
    expect(quiet).not.toContain("-and (Test-LiveConsole)) {");
    expect(quiet).toContain("@('--log', '--protect')");
    expect(quiet).toContain("--limit winget @logMode");
    expect(quiet).toContain("Start-Job");
    expect(quiet).toContain("$global:LASTEXITCODE = 124");
    expect(quiet).toContain("& winget @WingetArgs 2>&1");
  });
});

describe("Visual C++ upgrade that asks for a restart", () => {
  it("is a restart notice, never 'could not be installed or upgraded by any official method'", () => {
    const at = ps1.indexOf("$script:RestartWanted = $false");
    expect(at).toBeGreaterThan(-1);
    const tail = ps1.slice(at, ps1.indexOf("if ($ToolchainOnly) { Show-NodeAndNpmLatest }", at));
    expect(tail.indexOf("$vcStillOld -and $script:RestartWanted")).toBeGreaterThan(-1);
    expect(tail.indexOf("$vcStillOld -and $script:RestartWanted")).toBeLessThan(
      tail.indexOf("could not be installed or upgraded by any official method"),
    );
    expect(tail).toContain("reads the new runtime only after a restart");
  });
});

describe("the Tesseract Hindi notices count", () => {
  it("bumps NoticeCount in every branch that records a notice, so the stage is not stamped clean", () => {
    const body = fn("Install-TesseractHindi");
    const records = [...body.matchAll(/Record-Notice \(Get-NoticeId 'Tesseract Hindi data'\)/g)];
    expect(records).toHaveLength(3);
    for (const hit of records) {
      const after = body.slice(hit.index, hit.index + 420);
      expect(after, "a Record-Notice without a NoticeCount").toContain("$script:NoticeCount++");
    }
  });

  it("picks the tessdata_best row of a 16 GB PC, and the best data replaces only a smaller file", () => {
    const body = fn("Install-TesseractHindi");
    expect(body).toContain("$row = 'Tesseract data fast hin'");
    expect(body).toContain("$bestRow = Get-TessdataBestRow 'hin'");
    expect(body).not.toContain("tessdataHin");
    // present, freshly downloaded, and found in FRIDAY's own folder: each of the three roads refreshes the best data
    expect(body.match(/Install-TesseractBestData \$exe/g)).toHaveLength(3);
    const best = fn("Install-TesseractBestData");
    expect(best).toContain("-ge [long]$found.size");
    expect(best).toContain("FRIDAY_OFFLINE");
    expect(best).not.toMatch(/Record-Notice|Write-Notice|Add-FollowUp/);
  });
});

describe("Ctrl+C ends setup once", () => {
  it("does not print the Ctrl+C line again for a child that answered 130, and no step turns 130 into a notice", () => {
    const tail = ps1.slice(ps1.lastIndexOf("} catch {"));
    const catchBlock = tail.slice(0, tail.indexOf("} finally {"));
    expect(catchBlock).toContain("exit 130");
    expect(catchBlock).not.toContain("Ctrl+C: stopped safely");
    expect(tail.slice(tail.indexOf("} finally {"))).toContain("$global:LASTEXITCODE -ne 130");
    expect(fn("Stop-OrNotice")).toContain(
      "if ($global:LASTEXITCODE -eq 130) { throw 'stopped with Ctrl+C' }",
    );
    expect(stage(7)).toContain("Assert-NotInterrupted");
    expect(fn("Invoke-TrainingKit")).toContain("Assert-NotInterrupted");
    expect(stage(1)).toContain("Assert-NotInterrupted");
  });
});

describe("npm ci guards", () => {
  it("names a program that holds node_modules open before and after a failed try, and never tries the next registry for it", () => {
    const one = stage(1);
    const loop = one.slice(one.indexOf("foreach ($registry"));
    expect(one.indexOf("Get-ProcessesUnder")).toBeLessThan(one.indexOf("foreach ($registry"));
    expect(loop).toContain("Get-ProcessesUnder (Join-Path $Root 'node_modules')");
    expect(loop).toContain("Assert-NotInterrupted");
    expect(loop).toContain("--label 'npm cache verify' --limit npm-ci");
    expect(loop).not.toMatch(/& npm\.cmd cache verify/);
    expect(fn("Test-PcPreflight")).toContain("Test-CloudSyncedPath");
  });

  it("bounds the npm calls that had no limit", () => {
    expect(fn("Initialize-NodeRuntime")).toContain(
      "with-activity.cjs') --label 'npm install -g npm' --limit npm-ci",
    );
    // The newest-release question is one bounded call of the version helper (20 s per request, three tries), never a bare npm view.
    const latest = fn("Show-NodeAndNpmLatest");
    expect(latest).toContain("Get-ToolDecision $row.Item");
    expect(latest).not.toContain("npm.cmd view");
    const helper = readFileSync(path.join(root, "scripts", "toolchain-newest.cjs"), "utf8");
    expect(helper).toContain("AbortSignal.timeout(TIMEOUT_MS)");
    expect(helper).toContain("attempt < 3");
  });
});

describe("bounded downloads and literal paths", () => {
  it("gives curl a stall limit and every Invoke-WebRequest and Invoke-RestMethod a timeout", () => {
    expect(fn("Receive-FromSource")).toContain("'--speed-limit', '1024', '--speed-time', '60'");
    const calls = ps1
      .split("\r\n")
      .filter((line) => /\b(Invoke-WebRequest|Invoke-RestMethod) -Uri/.test(line));
    // Two of the calls (the Node.js and npm newest-release reads) moved into scripts/toolchain-newest.cjs, which bounds its own.
    expect(calls.length).toBeGreaterThanOrEqual(7);
    for (const line of calls) expect(line, line.trim()).toContain("-TimeoutSec");
  });

  it("reads the config, enters the root and tests the download target by literal path", () => {
    expect(ps1).toContain(
      "Get-Content -LiteralPath (Join-Path $Root 'config\\toolchain-versions.json') -Raw",
    );
    expect(ps1).toContain(
      "(Format-Wrapped '[FRIDAY] SETUP FAIL - ' \"config\\toolchain-versions.json cannot be read: $($_.Exception.Message)\" (Get-LineWidth) 9)",
    );
    expect(ps1).toContain("Push-Location -LiteralPath $Root");
    for (const name of ["Receive-FromSource", "Invoke-OfficialDownload"]) {
      const body = fn(name);
      expect(body, name).not.toMatch(/Test-Path \$[Tt]arget/);
      expect(body, name).not.toMatch(/Remove-Item \$[Tt]arget/);
    }
  });
});

describe("the packs stage tally", () => {
  it("is the real count the packs stage wrote, with the fixed 1 0 0 only as the answer when the record cannot be read", () => {
    const five = stage(9);
    expect(five).toContain("Get-StageTallyCounts 'exe-packs'");
    expect(five).toContain(
      "Write-StageTally 'exe-packs' $packsCounts.installed $packsCounts.kept $packsCounts.skipped $packsBytes",
    );
    expect(five).toContain("Write-StageTally 'exe-packs' 1 0 0 $packsBytes");
  });

  it("stage-toolchain.cjs writes that tally beside the stamp, with the same counts", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-packs-tally-"));
    try {
      const stageModule = createRequire(import.meta.url)(
        path.join(root, "scripts", "stage-toolchain.cjs"),
      ) as {
        recordStamp: (
          r: unknown,
          t: unknown,
          o: { root: string; env: Record<string, string> },
        ) => boolean;
      };
      const ok = stageModule.recordStamp(
        { staged: new Array(6).fill({}), wheelhouse: { wheels: 50 } },
        { cachedPacks: 4, wheels: { count: 50, downloaded: 10 } },
        { root: dir, env: { FRIDAY_SUMMARY_OWNER: "setup" } },
      );
      expect(ok).toBe(true);
      const run = JSON.parse(readFileSync(path.join(dir, "runtime", "setup-run.json"), "utf8")) as {
        stages: Record<string, { counts: Record<string, number> }>;
      };
      expect(run.stages["exe-packs"]?.counts).toMatchObject({
        installed: 12,
        kept: 44,
        skipped: 0,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("one run of the pure functions in PowerShell 7", () => {
  const live = pwsh !== null && process.platform !== "win32";
  const run = (script: string, names: string[], env: Record<string, string> = {}) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-hard-"));
    try {
      const file = path.join(dir, "run.ps1");
      const body = names.map((name) => fn(name).replace(/\r/g, "")).join("\n");
      writeFileSync(file, `$ErrorActionPreference = 'Stop'\n${body}\n${script}\n`);
      const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, ...env },
      });
      return `${out.stdout}${out.stderr}`;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it.runIf(live)(
    "Get-InstallerExitKind separates ok, restart and failure (signed and unsigned spellings)",
    () => {
      const cases: Array<[string, string]> = [
        ["0", "ok"],
        ["-1978335189", "ok"],
        ["-1978335135", "ok"],
        ["2316632161", "ok"],
        ["3010", "restart"],
        ["1641", "restart"],
        ["2316632329", "restart"],
        ["-1978334967", "restart"],
        ["2316632331", "restart"],
        ["1603", "fail"],
        ["1925", "fail"],
        ["1", "fail"],
        ["-1978335212", "fail"],
        ["124", "fail"],
      ];
      const out = run(
        cases.map(([code]) => `'${code}=' + (Get-InstallerExitKind ${code})`).join("\n"),
        ["ConvertTo-SignedExitCode", "Get-InstallerExitKind"],
      );
      for (const [code, kind] of cases) expect(out, code).toContain(`${code}=${kind}\n`);
    },
  );

  it.runIf(live)(
    "Test-ElevationRequired recognises Win32 error 740 and the elevation text only",
    () => {
      const out = run(
        [
          "$e740 = New-Object System.ComponentModel.Win32Exception 740",
          "'A=' + (Test-ElevationRequired ([pscustomobject]@{ Exception = $e740 }))",
          "$wrapped = New-Object System.InvalidOperationException 'outer', $e740",
          "'B=' + (Test-ElevationRequired ([pscustomobject]@{ Exception = $wrapped }))",
          "$text = New-Object System.Exception 'The requested operation requires elevation'",
          "'C=' + (Test-ElevationRequired ([pscustomobject]@{ Exception = $text }))",
          "$other = New-Object System.ComponentModel.Win32Exception 5",
          "'D=' + (Test-ElevationRequired ([pscustomobject]@{ Exception = $other }))",
        ].join("\n"),
        ["Test-ElevationRequired"],
      );
      expect(out).toContain("A=True\n");
      expect(out).toContain("B=True\n");
      expect(out).toContain("C=True\n");
      expect(out).toContain("D=False\n");
    },
  );

  it.runIf(live)("Set-RestartWanted records one follow-up and the flag", () => {
    const out = run(
      [
        "$script:Follow = @()",
        "function Add-FollowUp([string]$t) { $script:Follow += $t }",
        "Set-RestartWanted 'Go' 3010",
        "'FLAG=' + $script:RestartWanted",
        "'TEXT=' + $script:Follow[0]",
      ].join("\n"),
      ["Set-RestartWanted"],
    );
    expect(out).toContain("FLAG=True\n");
    expect(out).toContain(
      "TEXT=Restart Windows to finish installing Go (the installer answered 3010:",
    );
  });

  it.runIf(live)("Test-CloudSyncedPath flags OneDrive-like folders only", () => {
    const out = run(
      [
        "'A=' + (Test-CloudSyncedPath 'C:\\Users\\a\\OneDrive\\FRIDAY')",
        "'B=' + (Test-CloudSyncedPath 'C:\\Users\\a\\OneDrive - Contoso\\Dev\\FRIDAY')",
        "'C=' + (Test-CloudSyncedPath 'C:\\FRIDAY')",
        "'D=' + (Test-CloudSyncedPath 'C:\\Users\\a\\Documents\\MyOneDriveNotes\\FRIDAY')",
        "'E=' + (Test-CloudSyncedPath 'D:\\Dropbox')",
      ].join("\n"),
      ["Test-CloudSyncedPath"],
    );
    expect(out).toContain("A=True\n");
    expect(out).toContain("B=True\n");
    expect(out).toContain("C=False\n");
    expect(out).toContain("D=False\n");
    expect(out).toContain("E=True\n");
  });

  it.runIf(live)("Assert-NotInterrupted and Stop-OrNotice stop on 130 and only on 130", () => {
    const out = run(
      [
        "$script:SetupStrict = $false",
        "function Write-Notice { param($a, $b, $c, $d, $e) 'NOTICE' }",
        "$global:LASTEXITCODE = 1",
        "Assert-NotInterrupted; 'ONE=ok'",
        "Stop-OrNotice 'x'",
        "$global:LASTEXITCODE = 130",
        "try { Assert-NotInterrupted; 'TWO=no' } catch { 'TWO=' + $_.Exception.Message }",
        "try { Stop-OrNotice 'x'; 'THREE=no' } catch { 'THREE=' + $_.Exception.Message }",
      ].join("\n"),
      ["Assert-NotInterrupted", "Stop-OrNotice"],
    );
    expect(out).toContain("ONE=ok\n");
    expect(out).toContain("NOTICE\n");
    expect(out).toContain("TWO=stopped with Ctrl+C\n");
    expect(out).toContain("THREE=stopped with Ctrl+C\n");
  });

  it.runIf(live)(
    "Install-TesseractHindi counts the notice it records when it skips offline",
    () => {
      const out = run(
        [
          "$script:NoticeCount = 0",
          "$script:ToolsKept = 0",
          "function Get-TesseractExe { 'tess' }",
          "function Clear-FridayTessdataPrefix([string]$e) { }",
          "function Find-TessdataFolder([string]$e) { '' }",
          "function Test-TesseractHindi([string]$e) { $false }",
          "function Write-Step([string]$m) { }",
          "function Add-FollowUp([string]$m) { }",
          "function Clear-Notice([string]$m) { }",
          "function Record-Notice($a, $b, $c) { 'RECORDED' }",
          "function Get-NoticeId([string]$l) { 'tool:x' }",
          "$env:FRIDAY_OFFLINE = '1 '",
          "Install-TesseractHindi",
          "'COUNT=' + $script:NoticeCount",
        ].join("\n"),
        ["Install-TesseractHindi"],
      );
      expect(out).toContain("RECORDED");
      expect(out).toContain("COUNT=1\n");
    },
  );

  it.runIf(live)("Get-TessdataBestRow names the best-data rows of a 16 GB PC only", () => {
    const out = run(
      [
        "'A=' + (Get-TessdataBestRow 'hin' 15.8)",
        "'B=[' + (Get-TessdataBestRow 'hin' 8) + ']'",
        "'C=' + (Get-TessdataBestRow 'eng' 32)",
        "'D=[' + (Get-TessdataBestRow 'de' 32) + ']'",
        "'E=[' + (Get-TessdataBestRow 'eng' 14.9) + ']'",
      ].join("\n"),
      ["Get-TessdataBestRow"],
    );
    expect(out).toContain("A=Tesseract data best hin\n");
    expect(out).toContain("B=[]\n");
    expect(out).toContain("C=Tesseract data best eng\n");
    expect(out).toContain("D=[]\n");
    expect(out).toContain("E=[]\n");
  });

  it.runIf(live)("Get-StageTallyCounts reads the counts the packs stage wrote", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-tally-"));
    try {
      mkdirSync(path.join(dir, "runtime"));
      writeFileSync(
        path.join(dir, "runtime", "setup-run.json"),
        JSON.stringify({
          stages: { "exe-packs": { counts: { installed: 12, kept: 44, skipped: 0 } } },
        }),
      );
      const out = run(
        [
          "function Get-FridayRootPath { $env:FRIDAY_TEST_ROOT }",
          "$c = Get-StageTallyCounts 'exe-packs'",
          "'COUNTS=' + $c.installed + ',' + $c.kept + ',' + $c.skipped",
          "'NONE=[' + (Get-StageTallyCounts 'other') + ']'",
        ].join("\n"),
        ["Get-StageTallyCounts"],
        { FRIDAY_TEST_ROOT: dir },
      );
      expect(out).toContain("COUNTS=12,44,0\n");
      expect(out).toContain("NONE=[]\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(live && hasCommand("bash"))(
    "Get-ProcessesUnder names a program that runs from a folder, and nothing for another folder",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-under-"));
      const other = mkdtempSync(path.join(tmpdir(), "friday-other-"));
      const bashBin = spawnSync("sh", ["-c", "command -v bash"], {
        encoding: "utf8",
      }).stdout.trim();
      const copy = path.join(dir, "fridayheld");
      // A copy of bash, which takes its behaviour from no applet name (a multi-call coreutils
      // binary copied under another name exits at once, and node renames its own process).
      copyFileSync(bashBin, copy);
      const child = spawn(copy, ["-c", "read -t 30 _"], { stdio: ["pipe", "ignore", "ignore"] });
      try {
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(child.exitCode).toBeNull();
        const out = run(
          [
            `'HELD=' + ((Get-ProcessesUnder '${dir}') -join ',')`,
            `'FREE=[' + ((Get-ProcessesUnder '${other}') -join ',') + ']'`,
          ].join("\n"),
          ["Get-ProcessesUnder"],
        );
        expect(out).toContain("HELD=fridayheld");
        expect(out).toContain("FREE=[]");
      } finally {
        child.kill();
        rmSync(dir, { recursive: true, force: true });
        rmSync(other, { recursive: true, force: true });
      }
    },
  );
});

describe("the wording of step 7 (the chat models) and step 4", () => {
  it("names the memory model and the conditional fallback, and says what stops at step 4", () => {
    expect(stage(7)).toContain("Fetching the two chat models (fast and best) and the memory model");
    expect(stage(7)).toContain("A small fallback chat model comes only if one cannot be fetched");
    expect(ps1).not.toContain("the chat fallback and the memory models");
    expect(stage(4)).toContain("Steps 5 to 11 were not started on an incomplete environment");
    expect(stage(4)).toContain("it continues at step 4");
  });
});

describe("setup-windows.ps1: proxy, root and Node.js hardening", () => {
  const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1"), "utf8");
  it("resolves a PAC or WPAD proxy through the Windows web proxy when no fixed proxy is set", () => {
    expect(ps1).toContain("function Get-PacProxyEnv");
    expect(ps1).toContain("GetSystemWebProxy()");
    expect(ps1).toContain("$found = Get-PacProxyEnv");
    expect(ps1).toContain("https://registry.npmjs.org/");
  });
  it("reads the workspace root from node as Base64 of UTF-8, not through the console code page", () => {
    expect(ps1).toContain("toString('base64')");
    expect(ps1).not.toMatch(/workspaceRootOrDev\(\{record:false\}\)\.root" 2>\$null \| Out-String/);
    expect(ps1).toContain("[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))");
  });
  it("warns when a below-minimum Node.js is replaced under a running npm and names the new-window step", () => {
    expect(ps1).toContain("function Test-RunningUnderNode");
    expect(ps1).toContain("Test-RunningUnderNode");
    expect(ps1).toContain("Open a NEW window, run setup-windows.cmd again");
    expect(ps1).toContain("Windows is still holding the old node.exe");
  });
});

describe("owner log 2 (2026-12-13): the NSIS exit, the update guards, the signature retry, the stamp", () => {
  it("stage 1 treats ensure-electron exit 3 as one open item: yellow FAILED, no throw, no stamp, tallied as failed; any other code keeps the old throw", () => {
    const body = stage(1);
    expect(body).toMatch(/if \(\$LASTEXITCODE -eq 3\) \{/);
    expect(body).toContain("Electron is verified and only the NSIS installer tools failed");
    expect(body).toMatch(
      /if \(\$script:SetupStrict\) \{ throw 'The NSIS installer tools could not be fetched/,
    );
    expect(body).toMatch(/\$script:NoticeCount\+\+\s+\$script:InstallerToolsOpen = \$true/);
    expect(body).toMatch(/-Unpacked \$depsBytes -Failed 1/);
    expect(body).toContain("elseif ($LASTEXITCODE -eq 130) { throw 'stopped with Ctrl+C' }");
    expect(body).toContain(
      "elseif ($LASTEXITCODE -ne 0) { throw 'Electron binary installation failed after every official method.' }",
    );
    // the stamp is the one Save-StageStamp refuses when the notice count moved
    expect(fn("Save-StageStamp")).toContain(
      "if ($script:NoticeCount -ne $NoticesBefore) { Clear-StageStamp $Name; return }",
    );
  });

  it("stage 9 asks for the NSIS tools once more, stage 11 downloads nothing", () => {
    const body = stage(9);
    expect(body).toContain("if ($script:InstallerToolsOpen) {");
    expect(body).toContain("node.exe scripts\\ensure-electron.cjs --installer-tools");
    expect(body).toMatch(/if \(\$LASTEXITCODE -eq 0\) \{ \$script:InstallerToolsOpen = \$false \}/);
    expect(stage(11)).not.toContain("--installer-tools");
    expect(body.indexOf("--installer-tools")).toBeLessThan(body.length);
  });

  it("an update downloads nothing when the newest stable release is not newer than the installed copy, before any download", () => {
    const guard = fn("Assert-ReleaseNewer");
    expect(guard).toContain("is not newer than the installed");
    expect(guard).toContain("nothing to download");
    expect(guard).toContain("$script:ToolMustImprove");
    const github = fn("Install-FromGitHubRelease");
    expect(github.indexOf("Assert-ReleaseNewer")).toBeGreaterThan(-1);
    expect(github.indexOf("Assert-ReleaseNewer")).toBeLessThan(
      github.indexOf("Invoke-OfficialDownload"),
    );
    const tess = fn("Install-ResolvedTesseract");
    expect(tess.indexOf("Assert-ReleaseNewer")).toBeLessThan(tess.indexOf("Receive-DataRow"));
    for (const name of ["Ensure-Tool", "Ensure-RequiredCommand"]) {
      const body =
        name === "Ensure-Tool"
          ? fn(name)
          : ps1.slice(ps1.indexOf("function Ensure-RequiredCommand("));
      expect(body, name).toContain("$script:ToolInstalledVersion = ");
      expect(body, name).toContain("is already the newest stable release");
    }
  });

  it("Git installs with the Inno arguments of the owner's log, and Inno exit 2 and 5 are decoded with the log path", () => {
    for (const arg of [
      "'/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', '/SP-', '/CLOSEAPPLICATIONS', '/RESTARTAPPLICATIONS', '/SKIPIFINUSE=1', '/SKIPDOWNGRADE=1'",
      // one quoted argument (a folder with a space survives Start-Process), a unique file per run, in the FRIDAY downloads folder
      "\"/LOG=`\"$(Join-Path (Get-DownloadFolder) ('git-install-{0}.log' -f [guid]::NewGuid().ToString('N')))`\"\"",
    ])
      expect(ps1).toContain(arg);
    const install = fn("Install-Package");
    expect(install).toContain("$process.ExitCode -eq 2 -or $process.ExitCode -eq 5");
    expect(install).toContain(
      "cancelled or refused: a program still uses Git, close terminals, VS Code, Git Bash and run again",
    );
  });

  it("an Authenticode UnknownError is asked again 3 times 5 s apart and then refused, never accepted; other statuses are never retried", () => {
    const sign = fn("Assert-InstallerSignature");
    expect(sign).toMatch(/while \(\$status -eq 'UnknownError' -and \$signatureTries -lt 3\)/);
    expect(sign).toContain("Start-Sleep -Seconds 5");
    expect(sign).toContain("$signature.StatusMessage");
    expect(sign).toContain(
      "the signature could not be verified (certificate revocation or chain could not be checked, usually the network); the installer was not run",
    );
    expect(sign).not.toMatch(/UnknownError'\s*-or\s*\$status -eq 'Valid'/);
    expect(sign).not.toMatch(/-eq 'NotSigned'[^\n]*(Start-Sleep|signatureTries)/);
    expect(sign).toContain("if ($status -eq 'HashMismatch')");
  });

  it("a network failure of GitHub is remembered for 120 s, only a network one, and collapses to one kept line without a notice", () => {
    const latest = fn("Get-GitHubLatestRelease");
    expect(latest).toContain("throw 'GitHub did not answer a moment ago'");
    expect(latest).toMatch(/GitHubDownUntil = \(Get-Date\)\.AddSeconds\(120\)/);
    expect(latest).toMatch(/\$status -ne 403 -and \$status -ne 429 -and \$status -ne 404/);
    const network = fn("Test-NetworkReason");
    expect(network).toContain("return $false");
    for (const text of ["403", "429", "404"]) expect(network).toContain(text);
    for (const name of ["Ensure-Tool", "Ensure-RequiredCommand"]) {
      const body =
        name === "Ensure-Tool"
          ? fn(name)
          : ps1.slice(ps1.indexOf("function Ensure-RequiredCommand("));
      expect(body, name).toContain("could not check for newer versions (network)");
      expect(body, name).toContain(
        "The installed, supported version stays; the next run asks again",
      );
      // a real installer failure is counted apart and still printed
      expect(body, name).toMatch(
        /else \{ \$otherFailures\+\+; Write-MethodFailure \$method\.Label \$reason \}/,
      );
    }
    // a copy that every method found already newest is named as checked; a network answer never is
    expect(fn("Ensure-Tool")).toContain("Set-ToolChecked $Label $false $true");
  });

  it("the daily toolchain stamp is written only by a pass with no new notice, and a reused answer is worded as reused", () => {
    expect(ps1).toContain(
      "if ($script:UpdateWanted -and ($script:NoticeCount - $toolchainNotices) -le 0) { Set-UpdateChecked }",
    );
    expect(stage(2)).toContain("latest-release check: the vendor answer of the last run is reused");
    expect(stage(2)).toContain("(asked less than a day ago)");
    expect(stage(2)).toMatch(/latest-release check: off \(\$\(Get-UpdateOffReason\)\)/);
  });

  it("a Tesseract without Hindi says what --list-langs listed and which data folder it used, and looks in the known folders first", () => {
    const body = fn("Install-TesseractHindi");
    expect(body).toContain("--list-langs");
    expect(body).toContain("TESSDATA_PREFIX is '$env:TESSDATA_PREFIX'");
    expect(body.indexOf("Find-TessdataFolder")).toBeGreaterThan(-1);
    expect(body.indexOf("Find-TessdataFolder")).toBeLessThan(body.indexOf("Resolve-DataRow"));
    // no trust-on-first-use: the hash check of the data rows is untouched
    expect(ps1).not.toContain("firstSeenOk");
  });

  it("is still 7-bit ASCII with CRLF line ends", () => {
    const bytes = readFileSync(path.join(root, "scripts", "setup-windows.ps1"));
    expect(bytes.every((byte) => byte < 128)).toBe(true);
    expect(
      bytes
        .toString("latin1")
        .split("\n")
        .every((line, i, all) => i === all.length - 1 || line.endsWith("\r")),
    ).toBe(true);
  });
});

describe("owner log 2, review round (D-W4c): versions, refusals, the Git log path, the hash re-check, the publisher name", () => {
  // The -match patterns of a PowerShell function, run in order as a JavaScript emulation: each `if ($Message -match '...') { return ... }`.
  const decide = (message: string) => {
    const body = fn("Test-NetworkReason");
    for (const m of body.matchAll(
      /if \(\$Message -match '([^']+)'\) \{ return \$(true|false) \}/g,
    )) {
      if (new RegExp(m[1] as string).test(message)) return m[2] === "true";
    }
    const last = body.match(/return \[bool\]\(\$Message -match '([^']+)'\)/);
    return new RegExp(last?.[1] as string).test(message);
  };
  // ConvertTo-ComparableVersion as the file writes it: the digits of the text, then the .windows.N revision as a fourth part.
  const comparable = (text: string) => {
    const pattern = fn("ConvertTo-ComparableVersion").match(
      /Match\("\$Text", '([^']+)'\)/,
    )?.[1] as string;
    const m = new RegExp(pattern).exec(text);
    if (!m) return null;
    const parts = (m[1] as string).split(".").map(Number);
    if (m[2] !== undefined) parts.push(Number(m[2]));
    return parts.slice(0, 4);
  };
  const compare = (a: string, b: string) => {
    const x = comparable(a) as number[];
    const y = comparable(b) as number[];
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
      const d = (x[i] ?? -1) - (y[i] ?? -1);
      if (d !== 0) return Math.sign(d);
    }
    return 0;
  };

  it("(1) Assert-ReleaseNewer gets the whole tag, so a .windows.N revision is a newer release", () => {
    expect(compare("v2.56.1.windows.3", "2.56.1.windows.2")).toBe(1);
    expect(compare("v2.56.1.windows.2", "2.56.1.windows.2")).toBe(0);
    expect(compare("v2.56.1.windows.1", "2.56.1.windows.2")).toBe(-1);
    expect(ps1).toContain('Assert-ReleaseNewer "$($release.tag_name)"');
    expect(ps1).toContain('Assert-ReleaseNewer "$($found.version)"');
    const guard = fn("Assert-ReleaseNewer");
    expect(guard).toContain("Compare-ToolVersion $ReleaseVersion $script:ToolInstalledVersion");
    // the guard throws only for an equal or older release, so 'already the newest' cannot print over a newer revision
    expect(guard).toContain("-le 0");
  });

  it("(2) a signature, publisher or hash refusal is never a network failure and is never collapsed", () => {
    const refusals = [
      "the signature could not be verified (certificate revocation or chain could not be checked, usually the network); the installer was not run",
      "Git-2.56.1-64-bit.exe has no published SHA-256 and no valid signature from the expected publisher (Johannes Schindelin); signature status NotSigned, signer 'timed out network'. It was deleted and not run",
      "SHA-256 mismatch for x.exe: expected a, got b (file deleted)",
      "installer exited with code 5",
    ];
    for (const text of refusals) expect(decide(text), text).toBe(false);
    // real network failures are still told once
    for (const text of [
      "GitHub did not answer a moment ago",
      "GitHub release lookup for a/b failed: The operation has timed out., and github.com answered: Unable to connect to the remote server",
      "Unable to connect to the remote server",
    ])
      expect(decide(text), text).toBe(true);
    expect(decide("HTTP 403 rate limit exceeded")).toBe(false);
    expect(fn("Test-NetworkReason")).not.toMatch(/\|network'/);
    // both refusals reach the function through the catch of the method loop and count as another failure, printed
    expect(
      ps1.match(/else \{ \$otherFailures\+\+; Write-MethodFailure \$method\.Label \$reason \}/g),
    ).toHaveLength(2);
  });

  it("(3) the Git log path is one quoted argument with a unique name in the FRIDAY downloads folder, never a fixed file in %TEMP%", () => {
    expect(ps1).not.toContain("git-install.log");
    expect(ps1).not.toContain("GetTempPath()) 'git-install");
    expect(fn("Install-Package")).toContain(".Substring(5).Trim([char]34)");
  });

  it("(4) the installer is hashed before its signature is read and again just before it starts; a changed file is deleted and not run", () => {
    const sign = fn("Assert-InstallerSignature");
    expect(sign.indexOf("$script:CheckedInstallerHash = (Get-FileHash")).toBeGreaterThan(-1);
    expect(sign.indexOf("$script:CheckedInstallerHash = (Get-FileHash")).toBeLessThan(
      sign.indexOf("Get-AuthenticodeSignature -LiteralPath"),
    );
    const install = fn("Install-Package");
    const recheck = install.indexOf("-ne $script:CheckedInstallerHash");
    expect(recheck).toBeGreaterThan(-1);
    expect(recheck).toBeLessThan(install.indexOf("Start-InstallerProcess"));
    expect(install).toContain("changed after it was checked; it was deleted and not run");
    // no hash at all fails closed
    expect(install).toContain("if (-not $script:CheckedInstallerHash -or");
  });

  it("(5) the publisher is the whole name of the certificate (NFC, any case), never a part; real spellings kept", () => {
    const same = fn("Test-PublisherIsSigner");
    expect(same).toContain("Normalize([Text.NormalizationForm]::FormC)");
    expect(same).toContain("-eq $want");
    expect(same).not.toMatch(/-like|\.Contains\(|IndexOf|-match/);
    expect(fn("Assert-InstallerSignature")).not.toMatch(/\$subject -like/);
    expect(fn("Get-SignerNames")).toContain("(?:CN|O)=");
    for (const spelling of [
      "'Johannes Schindelin'",
      "$script:PublisherMannheim = ('Universit' + [char]0x00E4 + 't Mannheim')",
      "'Microsoft Corporation'",
    ])
      expect(ps1).toContain(spelling);
    expect(ps1).not.toMatch(/@\('Mannheim'\)/);
    expect(ps1).not.toContain("'Universitaet Mannheim'");
    // the comparer, emulated on the real logged name: whole name only, the transliteration and a longer name are refused
    const expected = ("Universit" + String.fromCharCode(0x00e4) + "t Mannheim")
      .normalize("NFC")
      .toLowerCase();
    const sameName = (name: string, publisher: string) =>
      name.normalize("NFC").trim().toLowerCase() ===
      publisher.normalize("NFC").trim().toLowerCase();
    expect(sameName("Universit\u00e4t Mannheim", expected)).toBe(true);
    expect(sameName("UNIVERSIT\u00c4T MANNHEIM", expected)).toBe(true);
    expect(sameName("Universita\u0308t Mannheim", expected)).toBe(true);
    expect(sameName("Mannheim Tools GmbH", expected)).toBe(false);
    expect(sameName("Universitaet Mannheim", expected)).toBe(false);
    expect(sameName("Universit\u00e4t Mannheim Updates", expected)).toBe(false);
    // still fail closed: a Valid signature with no name equal to the publisher is refused unless the checksum verified
    expect(fn("Assert-InstallerSignature")).toContain(
      "no published SHA-256 and no valid signature",
    );
  });

  it("is still 7-bit ASCII with CRLF after the review round", () => {
    const bytes = readFileSync(path.join(root, "scripts", "setup-windows.ps1"));
    expect(bytes.every((byte) => byte < 128)).toBe(true);
    expect(bytes.toString("latin1").match(/(?<!\r)\n/g)).toBeNull();
  });
});

describe("owner log 3 (2026-12-13): Tesseract source, tessdata location, declined permission prompt", () => {
  const tool = ps1.slice(ps1.indexOf("Ensure-RequiredCommand 'Tesseract OCR'"));
  const methods = tool.slice(0, tool.indexOf("Install-TesseractHindi"));

  it("Tesseract comes from winget tesseract-ocr.tesseract first, UB-Mannheim.TesseractOCR second, then the upstream release", () => {
    const first = methods.indexOf("Install-WingetPackage 'tesseract-ocr.tesseract'");
    const second = methods.indexOf("Install-WingetPackage 'UB-Mannheim.TesseractOCR'");
    const release = methods.indexOf("Install-FromGitHubRelease 'tesseract-ocr/tesseract'");
    const resolved = methods.indexOf("Install-ResolvedTesseract");
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(release).toBeGreaterThan(second);
    expect(resolved).toBeGreaterThan(release);
    expect(methods).toContain("'*w64-setup*.exe'");
    expect(methods).not.toContain("Install-FromGitHubRelease 'UB-Mannheim/tesseract'");
    // both ids are updated by winget, the new one first
    expect(methods).toMatch(/@\('tesseract-ocr\.tesseract', 'UB-Mannheim\.TesseractOCR'\)/);
  });

  it("the published digest stays the gate: the GitHub release road still checks the asset digest or a valid signature", () => {
    const body = fn("Install-FromGitHubRelease");
    expect(body).toContain("Assert-AssetDigest $asset $file");
    expect(body).toContain("no sidecar or GitHub digest matched it, so it was deleted and not run");
    expect(fn("Install-Package")).toContain("ChecksumVerified");
  });

  it("setup never writes the user TESSDATA_PREFIX again, and clears the one an older setup wrote", () => {
    expect(ps1).not.toMatch(
      /SetEnvironmentVariable\('TESSDATA_PREFIX', \$(?!null)[^,)]+, 'User'\)/,
    );
    const migrate = fn("Clear-FridayTessdataPrefix");
    expect(migrate).toContain("GetEnvironmentVariable('TESSDATA_PREFIX', 'User')");
    expect(migrate).toContain("SetEnvironmentVariable('TESSDATA_PREFIX', $null, 'User')");
    expect(migrate).toContain("Merge-TessdataFolder");
    expect(migrate).toContain("FRIDAY\\tools\\tessdata");
    // the owner's own value is never touched: only a folder FRIDAY owns is cleared
    expect(migrate).toContain("Test-FridayOwnedFolder");
    expect(fn("Install-TesseractHindi")).toContain("Clear-FridayTessdataPrefix $exe");
    // the per-user fallback gives the variable to this run only
    expect(fn("Install-TesseractHindi")).not.toContain(
      "[Environment]::SetEnvironmentVariable('TESSDATA_PREFIX', $write",
    );
  });

  it("a folder that only starts with FRIDAY's folder through '..' is not FRIDAY's (the path is resolved before the prefix test)", () => {
    const body = fn("Test-FridayOwnedFolder");
    // both sides go through GetFullPath, and the prefix test reads the resolved values only
    expect(body).toContain('$full = [IO.Path]::GetFullPath("$Folder".Trim())');
    expect(body).toContain('$ownFull = [IO.Path]::GetFullPath("$own")');
    expect(body).toContain("($full.TrimEnd('\\') + '\\').StartsWith($prefix,");
    expect(body).not.toContain('("$Folder".TrimEnd');
    expect(body).toMatch(/catch \{ return \$false \}/);
    // the same resolution, run with the Windows path rules: the '..' folder leaves FRIDAY's folder
    const own = "C:\\Users\\u\\AppData\\Local\\FRIDAY";
    const sneaky = path.win32.resolve(`${own}\\..\\MyTess\\tessdata`);
    expect(`${sneaky}\\`.toLowerCase().startsWith(`${own}\\`.toLowerCase())).toBe(false);
    const inside = path.win32.resolve(`${own}\\tools\\tessdata`);
    expect(`${inside}\\`.toLowerCase().startsWith(`${own}\\`.toLowerCase())).toBe(true);
  });

  it("a declined permission prompt gives one line and is not asked again for the same tool", () => {
    const line = "permission (UAC) was declined for";
    expect(ps1).toContain(`${line} $Tool; run setup again and answer Yes, or install it by hand`);
    expect(fn("Test-UacDeclined")).toContain("canceled by the user");
    expect(fn("Test-UacDeclined")).toContain("-1978334964");
    expect(fn("Start-InstallerProcess")).toContain("Test-UacDeclined");
    expect(fn("Start-InstallerProcess")).toContain("Set-UacDeclined");
    expect(fn("Install-WingetPackage")).toContain("Test-UacDeclined");
    expect(fn("Install-WingetPackage")).toContain("Assert-UacNotDeclined");
    expect(fn("Start-InstallerProcess")).toContain("Assert-UacNotDeclined");
    expect(ps1.match(/\$script:CurrentTool = \$Label/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("a slow download is judged by its growth, an elevated installer by a named prompt", () => {
  it("the curl and Invoke-WebRequest roads stop on 90 s without growth, not on the 15 min installer limit", () => {
    expect(ps1).toContain(
      "Wait-InstallerProcess $curlProcess \"downloading $FileName\" '' $part -StallSeconds 90",
    );
    expect(ps1).toContain(
      "Wait-InstallerProcess $webProcess \"downloading $FileName\" '' $Target -StallSeconds 90",
    );
    const wait = fn("Wait-InstallerProcess");
    expect(wait).toContain("[int]$StallSeconds = 0");
    // The stall rule needs a file to watch; it lifts the installer limit to the download ceiling, never to no limit.
    expect(wait).toContain("$stallRule = ($StallSeconds -gt 0 -and [bool]$WatchFolder)");
    expect(wait).toContain(
      "if ($stallRule) { $hardSeconds = 60 * $script:DownloadCeilingMinutes }",
    );
    expect(wait).toContain("if ($growth -gt $grewTo) { $grewTo = $growth; $grewAt = $seconds }");
    expect(wait).toMatch(
      /if \(\$stallRule -and \(\$seconds - \$grewAt\) -ge \$StallSeconds\) \{\r?\n\s+\$script:InstallerTimedOut = \$true\r?\n\s+Stop-ProcessTree \$Process\.Id/,
    );
    // The installer limit stays for every installer: only the two download calls pass -StallSeconds.
    expect(ps1.match(/-StallSeconds \d+/g)).toHaveLength(2);
    const ceiling = Number(ps1.match(/^\$script:DownloadCeilingMinutes = (\d+)\r?$/m)?.[1]);
    const hard = Number(ps1.match(/^\$script:InstallerHardMinutes = (\d+)\r?$/m)?.[1]);
    expect(ceiling).toBeGreaterThan(hard);
    expect(ceiling).toBeLessThanOrEqual(240);
  });

  it("names every permission prompt before Start-Process -Verb RunAs waits on it, and keeps the once-only note", () => {
    const start = fn("Start-InstallerProcess");
    const said =
      'Write-Step "${tool}: say Yes to the Windows prompt (UAC), maybe behind this window"';
    expect(start.split(said)).toHaveLength(3);
    for (const at of [...start.matchAll(/-Verb RunAs/g)].map((m) => m.index ?? 0)) {
      const before = start.lastIndexOf(said, at);
      expect(before).toBeGreaterThan(-1);
      // Nothing else runs between the line and the prompt it names.
      expect(start.slice(before + said.length, at)).toMatch(
        /^\r?\n\s+try \{\r?\n\s+return \(Start-Process \$FilePath -ArgumentList \$Arguments $/,
      );
    }
    expect(fn("Write-ElevationNote")).toContain("$script:ElevationAnnounced = $true");
  });
});

describe("audit round 2: the download child, the stall reason and the Python build", () => {
  it("the Invoke-WebRequest child powershell.exe adds TLS 1.2 (and 1.3) itself before it downloads", () => {
    const receive = fn("Receive-FromSource");
    const command = receive.match(/^\s+\$command = "(.*)"\r?$/m)?.[1] ?? "";
    expect(command).toContain("Invoke-WebRequest -Uri `$env:FRIDAY_DL_URL");
    const tls = command.indexOf("[Net.ServicePointManager]::SecurityProtocol");
    expect(tls).toBeGreaterThan(-1);
    expect(tls).toBeLessThan(command.indexOf("Invoke-WebRequest"));
    expect(command.slice(0, command.indexOf("Invoke-WebRequest"))).toContain(
      "-bor 3072 -bor 12288",
    );
    // Without TLS 1.3 in this .NET the child still adds TLS 1.2 (the fallback inside the catch).
    expect(command).toMatch(
      /catch \{ try \{ \[Net\.ServicePointManager\]::SecurityProtocol = \[Net\.ServicePointManager\]::SecurityProtocol -bor 3072 \} catch \{ \} \}/,
    );
    // The string carries no unescaped $ (the parent would expand it), and the child is still started with -NoProfile.
    expect(command.replace(/`\$/g, "")).not.toContain("$");
    expect(receive).toContain(
      "-ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ('\"' + $command + '\"'))",
    );
  });

  it("a download stopped by the stall rule says 'no new byte for 90 s', not 'exit 124' or 'empty or incomplete'", () => {
    const wait = fn("Wait-InstallerProcess");
    // Reset with InstallerTimedOut at the start, set only by the stall branch (never by the hard ceiling).
    expect(wait).toMatch(
      /\$script:InstallerTimedOut = \$false\r?\n\s+\$script:InstallerStalled = \$false/,
    );
    expect(wait.match(/\$script:InstallerStalled = \$true/g)).toHaveLength(1);
    expect(wait).toMatch(
      /-ge \$StallSeconds\) \{\r?\n\s+\$script:InstallerTimedOut = \$true\r?\n\s+Stop-ProcessTree \$Process\.Id\r?\n\s+\$script:InstallerStalled = \$true\r?\n\s+break/,
    );
    expect(wait).toMatch(
      /-ge \$hardSeconds\) \{\r?\n\s+\$script:InstallerTimedOut = \$true\r?\n\s+Stop-ProcessTree \$Process\.Id\r?\n\s+break/,
    );
    expect(ps1).toMatch(/^\$script:InstallerStalled = \$false\r?$/m);
    const receive = fn("Receive-FromSource");
    // The exit code stays 124 for both roads, so no caller changes.
    expect(receive).toContain(
      "$global:LASTEXITCODE = if ($script:InstallerTimedOut) { 124 } else { [int]$curlProcess.ExitCode }",
    );
    expect(receive).toContain(
      "$webCode = if ($script:InstallerTimedOut) { 124 } else { [int]$webProcess.ExitCode }",
    );
    // curl: the reason replaces the bare exit code, and names a kept .part only when it holds bytes.
    const curlStall = receive.indexOf('throw "no new byte for 90 s, stopped$kept"');
    expect(curlStall).toBeGreaterThan(-1);
    expect(curlStall).toBeLessThan(receive.indexOf('throw "curl.exe exit $LASTEXITCODE"'));
    expect(receive).toContain(
      "$kept = if ((Test-Path -LiteralPath $part) -and ((Get-Item -LiteralPath $part).Length -gt 0)) { ' (the .part is kept for the next run)' } else { '' }",
    );
    // Invoke-WebRequest: the reason replaces "empty or incomplete"; its catch deletes the file, so no kept part is named.
    const webStall = receive.indexOf(
      "if ($script:InstallerStalled) { throw 'no new byte for 90 s, stopped' }",
    );
    expect(webStall).toBeGreaterThan(-1);
    expect(webStall).toBeLessThan(receive.indexOf('throw "downloaded file is empty or incomplete'));
    expect(webStall).toBeGreaterThan(receive.indexOf("Wait-InstallerProcess $webProcess"));
  });

  it("Step 2 reads the platform of py -3 and counts only an x64 (win-amd64) Python, as setup-python does", () => {
    const step2 = stage(2);
    const build = step2.indexOf(
      "$pythonBuild = if ($pythonNow) { Get-PythonBuild 'py.exe' @('-3') } else { $null }",
    );
    expect(build).toBeGreaterThan(-1);
    expect(build).toBeLessThan(step2.indexOf("Ensure-Tool 'Python'"));
    expect(step2).toContain("if ($pythonBuild -and $pythonBuild.Platform -ne 'win-amd64') {");
    expect(step2).toContain("$pythonCommand = 'Invoke-PythonX64'");
    expect(step2).toContain('Write-Step "$otherBuild is not used; installing the x64 build"');
    expect(step2).toContain("Ensure-Tool 'Python' $pythonCommand @('-3', '--version')");
    // The ids winget upgrades come from the x64 version, read after the platform check.
    expect(
      step2.indexOf("$pythonNow = Get-Version $pythonCommand @('-3', '--version')"),
    ).toBeLessThan(step2.indexOf('$pythonIds = @("Python.Python.'));
    // Beside another build, winget upgrade (which names no architecture) is not asked: it could upgrade that build.
    expect(step2).toMatch(
      /\$pythonIds = @\("Python\.Python\.[^\r\n]*\r?\n(?:\s+#[^\r\n]*\r?\n)*\s+if \(\$pythonCommand -ne 'py\.exe'\) \{ \$pythonIds = @\(\) \}/,
    );
    // Beside another build the side-by-side python.org installer runs first, and the flag is cleared whatever happens.
    // An x64 Python as the default keeps the old order (winget first, python.org last).
    expect(step2).toContain(
      "if ($pythonCommand -ne 'py.exe') { $pythonMethods.Insert(0, $pythonDirect) } else { $pythonMethods.Add($pythonDirect) }",
    );
    expect(step2.indexOf("$pythonMethods.Insert(0, $pythonDirect)")).toBeGreaterThan(
      step2.indexOf("foreach ($series in $pythonSeries) {"),
    );
    expect(step2).toMatch(
      /\$script:PythonX64Wanted = \(\$pythonCommand -ne 'py\.exe'\)\r?\n\s+try \{\r?\n\s+Ensure-Tool 'Python'[^\r\n]*\r?\n\s+\} finally \{ \$script:PythonX64Wanted = \$false \}/,
    );
    // Nothing removes the other build.
    expect(step2).not.toMatch(/winget[^\r\n]*uninstall[^\r\n]*Python/i);

    expect(fn("Get-PythonBuild")).toContain(
      "print('.'.join(map(str,sys.version_info[:3])));print(sysconfig.get_platform())",
    );
    const find = fn("Find-PythonX64");
    expect(find).toContain("& py.exe --list-paths");
    expect(find).toContain("Get-PythonBuild $exe");
    expect(find).toContain("$build.Platform -ne 'win-amd64'");
    expect(find).toContain("Test-SupportedVersion $build.Version $Versions.pythonMinimum");
    const invoke = fn("Invoke-PythonX64");
    expect(invoke).toContain("Find-PythonX64");
    expect(invoke).toContain("$global:LASTEXITCODE = 1");
    // Get-ToolPath hands its arguments over as one array (& $Command @('-3', ...)): they are flattened before -3 is dropped,
    // or python.exe would be started with -3 and the path of the x64 build would read empty.
    expect(fn("Get-ToolPath")).toContain(
      "& $Command @('-3', '-c', 'import sys; print(sys.executable)')",
    );
    expect(invoke).toContain(
      "$rest = @($args | ForEach-Object { $_ } | Where-Object { \"$_\" -ne '-3' })",
    );
    // Both launcher layouts of --list-paths give the path: the newer marks the default before it, an older one after it.
    const listed = find.match(/\[regex\]::Match\(\$line, '([^']+)', 'IgnoreCase'\)/)?.[1] ?? "";
    expect(listed).not.toBe("");
    const pathOf = (line: string) => new RegExp(listed, "i").exec(line)?.[1] ?? "";
    expect(
      pathOf(
        " -V:3.13 *        C:\\Users\\o\\AppData\\Local\\Programs\\Python\\Python313-arm64\\python.exe",
      ),
    ).toBe("C:\\Users\\o\\AppData\\Local\\Programs\\Python\\Python313-arm64\\python.exe");
    expect(pathOf(" -3.12-64        C:\\Program Files\\Python312\\python.exe *")).toBe(
      "C:\\Program Files\\Python312\\python.exe",
    );
    expect(pathOf(" -3.11-32        C:\\Python311-32\\python.exe")).toBe(
      "C:\\Python311-32\\python.exe",
    );
    // winget's "already installed" beside another build is a method failure, never an install result.
    const winget = fn("Install-WingetPackage");
    expect(winget).toMatch(
      /if \(\$script:PythonX64Wanted -and \$PackageId -like 'Python\.Python\.\*' -and \(\$code -eq -1978335189 -or \$code -eq -1978335135\)\) \{\r?\n\s+throw /,
    );
    expect(winget.indexOf("$script:PythonX64Wanted")).toBeLessThan(winget.indexOf("Write-DoneRow"));
  });

  const live = pwsh !== null && process.platform !== "win32";
  it.runIf(live)(
    "Get-PythonBuild reads version and platform, and Get-PythonBuildLabel names the build",
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-pybuild-"));
      try {
        // The shared stub (a .cmd launcher on Windows, a shell script elsewhere) runs a node script that answers as
        // an ARM64 Python would.
        const answer = path.join(dir, "python-answer.cjs");
        writeFileSync(answer, "process.stdout.write('3.14.2\\nwin-arm64\\n');\n");
        const stub = writeCommandStub(dir, "python-stub", answer).file;
        const file = path.join(dir, "run.ps1");
        const body = ["Get-PythonBuild", "Get-PythonBuildLabel"]
          .map((n) => fn(n).replace(/\r/g, ""))
          .join("\n");
        writeFileSync(
          file,
          `$ErrorActionPreference = 'Stop'\n${body}\n$b = Get-PythonBuild '${stub}'\n'V=' + $b.Version\n'P=' + $b.Platform\n'L=' + (Get-PythonBuildLabel $b.Platform)\n'W=' + (Get-PythonBuildLabel 'win32')\n'N=' + ($null -eq (Get-PythonBuild '${path.join(dir, "missing")}'))\n`,
        );
        const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
          encoding: "utf8",
          timeout: 60_000,
        });
        const text = `${out.stdout}${out.stderr}`;
        expect(text).toContain("V=3.14.2\n");
        expect(text).toContain("P=win-arm64\n");
        expect(text).toContain("L=ARM64\n");
        expect(text).toContain("W=32-bit\n");
        expect(text).toContain("N=True\n");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
