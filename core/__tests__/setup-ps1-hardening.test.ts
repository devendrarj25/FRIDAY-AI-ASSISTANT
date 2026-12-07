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
    expect(body.match(/Install-TesseractBestData \$exe/g)).toHaveLength(2);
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

  it.runIf(live && hasCommand("sleep"))(
    "Get-ProcessesUnder names a program that runs from a folder, and nothing for another folder",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-under-"));
      const other = mkdtempSync(path.join(tmpdir(), "friday-other-"));
      const sleepBin = spawnSync("sh", ["-c", "command -v sleep"], {
        encoding: "utf8",
      }).stdout.trim();
      const copy = path.join(dir, "fridayheld");
      copyFileSync(sleepBin, copy);
      const child = spawn(copy, ["30"], { stdio: "ignore" });
      try {
        await new Promise((resolve) => setTimeout(resolve, 300));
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
