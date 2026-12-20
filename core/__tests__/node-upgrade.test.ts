/**
 * The safe replacement of Node.js (and the guard on every other winget upgrade) in scripts/setup-windows.ps1, and the way back
 * when node.exe is gone. Source pins plus real PowerShell 7 runs of the functions with stubbed installers where `pwsh` exists
 * (FRIDAY_PWSH, or `pwsh` on PATH; a visible skip elsewhere). Linux evidence only: the elevated msiexec prompt, the visible
 * helper window and the per-user copy are unverified on Windows until the owner runs them.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("Node.js is never replaced by winget (source)", () => {
  it("has no winget upgrade of Node.js or npm, and Update-IfNewer returns for both before it asks winget", () => {
    expect(ps1).not.toMatch(/winget upgrade[^\r\n]*OpenJS/);
    const body = fn("Update-IfNewer");
    const guard = body.indexOf("$Label -eq 'Node.js' -or $Label -eq 'npm'");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(body.indexOf("Invoke-WingetQuiet"));
  });

  it("stages and checks the MSI first, then installs it as one Windows Installer upgrade in a visible helper", () => {
    const start = fn("Start-RunningToolUpgrades");
    expect(start.indexOf("Get-VerifiedNodeInstaller")).toBeLessThan(
      start.indexOf("Start-Process -FilePath 'powershell.exe'"),
    );
    expect(start).not.toMatch(/WindowStyle|Hidden/);
    expect(fn("Get-VerifiedNodeInstaller")).toMatch(/Assert-NodeChecksum/);
    expect(fn("Get-VerifiedNodeInstaller")).toMatch(
      /Assert-InstallerSignature|Get-AuthenticodeSignature|ChecksumVerified/,
    );
    expect(fn("Invoke-NodeUpgrade")).toContain("Install-Package");
    expect(fn("Invoke-NodeUpgrade")).not.toMatch(/uninstall|msiexec[^\r\n]*\/x/i);
    // a node.exe that still runs from the folder is waited for, never killed
    expect(fn("Invoke-NodeUpgrade")).not.toMatch(/Stop-Process|Stop-ProcessTree|taskkill/i);
  });

  it("handles 1602 as declined and 1618 as wait-and-retry in the MSI path", () => {
    expect(fn("Test-UacDeclined")).toContain("1602");
    const body = fn("Install-Package");
    expect(body).toContain("ExitCode -eq 1618");
    expect(body).toContain("$startLimit = if ($extension -eq '.msi') { 20 } else { 1 }");
    expect(body).toContain("Start-Sleep -Seconds 15");
    expect(body).toContain("$script:LastInstallerExit = [long]$process.ExitCode");
  });

  it("keeps a way for the next window: the CMD wrappers, update-node.cmd and the switch that turns the helper off", () => {
    expect(ps1).toContain("FRIDAY_SETUP_UPDATE_RUNNING_TOOLS");
    expect(ps1).toContain("[switch]$UpdateNode");
    expect(ps1).toContain("[string]$NodeUpgradeState");
    expect(ps1).toContain("scripts\\update-node.cmd");
    expect(ps1).toContain("scripts\\setup-windows.cmd");
    const cmd = readFileSync(path.join(root, "scripts", "update-node.cmd")).toString("latin1");
    expect(cmd).toContain("-UpdateNode");
    expect(cmd).not.toMatch(/^\s*(npm|node|npx)\b/m);
    expect(cmd).not.toMatch(/\bwhere (node|npm)\b[^\r\n]*\|\|\s*\(/);
    expect([...Buffer.from(cmd, "latin1")].every((b) => b < 0x80)).toBe(true);
    expect(cmd.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });
});

describe("the helper window, the waiting commands and the folders it touches (source)", () => {
  it("the helper ends cleanly, takes its lock down whatever stopped it and does not leave QuickEdit on", () => {
    expect(fn("Invoke-NodeUpgradeHelper")).toContain("$null = Write-NodeFinalLine");
    expect(fn("Invoke-NodeUpgradeHelper")).toContain(
      "Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8",
    );
    const block = ps1.slice(ps1.indexOf("if ($NodeUpgradeState -or $UpdateNode) {"));
    const helper = block.slice(0, block.indexOf("exit ([int]$helperCode)"));
    expect(helper).toContain("$helperQuickEdit = Disable-ConsoleQuickEdit");
    expect(helper).toMatch(
      /finally \{[\s\S]*Remove-Item -LiteralPath \$script:UpgradeLock[\s\S]*Restore-ConsoleQuickEdit \$helperQuickEdit/,
    );
  });

  it("waits for the lock to go, not for a window that stays open, in setup and in the build", () => {
    const body = fn("Wait-RunningToolsHelper");
    expect(body).not.toContain("Wait-Process");
    expect(body).toContain("Test-Path -LiteralPath $script:UpgradeLock");
    expect(body).toContain("$lockAge -lt 900");
    const build = readFileSync(path.join(root, "scripts", "build-windows.cmd")).toString("latin1");
    const wait = build.slice(build.indexOf(":friday_wait_upgrade"));
    expect(wait).not.toContain("Wait-Process");
    expect(wait).toContain(
      "Test-Path -LiteralPath (Join-Path $env:TEMP 'friday-running-tools-upgrade.lock')",
    );
  });

  it("leaves the update to scripts\\update-node.cmd when the build and npm wait for each other", () => {
    const body = fn("Start-RunningToolUpgrades");
    expect(body).toContain(
      "$underBuild = ((\"$env:FRIDAY_RUN_BY\" -eq 'build') -and (@(Get-WaitIds).Count -gt 1))",
    );
    expect(body).toContain("-not $switchedOff -and -not $underBuild -and $interactive");
    expect(body).toContain("$script:RunningUpgrades.ToArray()");
    expect(body).not.toContain("@($script:RunningUpgrades)");
  });

  it("the build phase fails with the reason instead of ending the process (the closing table is written)", () => {
    const pipeline = readFileSync(path.join(root, "scripts", "build-pipeline.cjs"), "utf8");
    expect(pipeline).toMatch(/waitForPending\(\{\s*onBusy: \(\) => \{\s*throw new Error\(/);
  });

  it("the per-user folder goes on PATH before the machine one so the machine copy stays first", () => {
    for (const name of ["setup-windows.cmd", "build-windows.cmd", "update-node.cmd"]) {
      const text = readFileSync(path.join(root, "scripts", name)).toString("latin1");
      expect(text.indexOf("%LOCALAPPDATA%\\Programs\\nodejs;%PATH%"), name).toBeGreaterThan(-1);
      expect(text.indexOf("%LOCALAPPDATA%\\Programs\\nodejs;%PATH%"), name).toBeLessThan(
        text.indexOf("%ProgramFiles%\\nodejs;%PATH%"),
      );
    }
  });

  it("refuses a linked Program Files\\nodejs, checks what answers at the per-user destination and waits for the Installer mutex", () => {
    expect(fn("Get-NodeMsiFolder")).toContain("[IO.FileAttributes]::ReparsePoint");
    expect(fn("Install-NodePerUserZip")).toContain("$placed = Get-NodeAnswers $destination");
    expect(fn("Install-Package")).toContain("Wait-WindowsInstallerIdle");
    expect(fn("Test-WindowsInstallerBusy")).toContain("Global\\_MSIExecute");
    expect(fn("Invoke-NpmUpgrade")).toContain("$ErrorActionPreference = 'Continue'");
    expect(fn("Invoke-NodeUpgrade")).toContain("the installer ended with code $code");
  });
});

describe("the other winget upgrades are guarded (source)", () => {
  it("records the version before, reads it after, and installs the same release again when the tool vanished", () => {
    const body = fn("Update-IfNewer");
    expect(body).toContain("$before = if ($Command)");
    expect(body).toContain("Restore-VanishedTool $Label $id $Command $VersionArguments $before");
    expect(fn("Restore-VanishedTool")).toContain("'--version', $pin");
    // setup's own PowerShell is never upgraded in place
    expect(body).toContain("$PSVersionTable.PSEdition");
    // "the installed version stays" is said only after the version was read again
    expect(body.indexOf("$stays = ")).toBeLessThan(body.lastIndexOf("the installed version stays"));
  });

  it("says the tool is gone, and how to get it back, when the update removed it", () => {
    expect(fn("Ensure-Tool")).toContain(
      "was removed by its update and could not be installed again",
    );
    expect(fn("Ensure-Tool")).toContain("$script:NodeRecoveryHint");
  });
});

describe("the recovery ladder and the per-user copy (source)", () => {
  it("adds the official per-user zip as the last way to install Node.js, with no administrator", () => {
    const body = fn("Initialize-NodeRuntime");
    const zip = body.indexOf("Install-NodePerUserZip");
    expect(zip).toBeGreaterThan(body.indexOf("Install-NodeFloor"));
    expect(fn("Install-NodePerUserZip")).toContain("Assert-NodeChecksum");
    expect(fn("Install-NodePerUserZip")).toContain("Add-UserPathEntry");
  });
});

describe("Receive-DataRow reuses a complete file and has a second official road (source)", () => {
  it("compares the file with the pinned SHA-256 before it deletes anything", () => {
    const body = fn("Receive-DataRow");
    expect(body.indexOf("already on this PC")).toBeLessThan(
      body.indexOf("Remove-Item -LiteralPath $file -Force"),
    );
    expect(body).toContain(
      "https://github.com/$($Matches[1])/$($Matches[2])/raw/$($Matches[3])/$($Matches[4])",
    );
    expect(body).not.toMatch(/jsdelivr/i);
    expect(fn("Install-TesseractHindi")).toContain("Receive-DataRow $row 'hin.traineddata' $found");
  });
});

describe.runIf(pwsh !== null && process.platform !== "win32")(
  "run for real in PowerShell 7",
  () => {
    const run = (script: string, names: string[]) => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-nodeup-"));
      try {
        const file = path.join(dir, "run.ps1");
        const body = names.map((name) => fn(name).replace(/\r/g, "")).join("\n");
        writeFileSync(file, `$ErrorActionPreference = 'Stop'\n${body}\n${script}\n`);
        const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
          encoding: "utf8",
          timeout: 90_000,
        });
        return `${out.stdout}${out.stderr}`;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    const guardStubs = (mode: "restores" | "stays-gone") =>
      [
        "$script:UpdateWanted = $true",
        "$script:ToolVanished = ''",
        "$script:Installed = '2.0.0'",
        "$script:WingetNothingNewer = @{}",
        // winget's catalogue offer is not read in these runs: the upgrade itself answers.
        "function Test-WingetNothingNewer($l, $i, $v) { $false }",
        "function winget.exe { }",
        'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
        'function Write-MethodFailure([string]$a, [string]$b) { Write-Host "FAIL: $a | $b" }',
        'function Add-FollowUp([string]$m) { Write-Host "FOLLOW: $m" }',
        "function Refresh-Path { }",
        "function Set-ToolChecked($a, $b) { }",
        "function Set-RestartWanted($a, $b) { }",
        "function Write-VendorLatest($a, $b, $c) { }",
        "function Get-Version($c, $a) { return $script:Installed }",
        "function Invoke-WingetQuiet($wingetArgs, $label) {",
        "  if ($wingetArgs[0] -eq 'upgrade') { $script:Installed = $null; $global:LASTEXITCODE = 1603; return }",
        mode === "restores"
          ? "  if ($wingetArgs[0] -eq 'install') { Write-Host ('INSTALL: ' + ($wingetArgs -join ' ')); $script:Installed = '2.0.0'; $global:LASTEXITCODE = 0; return }"
          : "  if ($wingetArgs[0] -eq 'install') { Write-Host 'INSTALL: tried'; $global:LASTEXITCODE = 1; return }",
        "}",
      ].join("\n");

    it("Update-IfNewer installs the same release again when the update removed the tool", () => {
      const out = run(
        [
          guardStubs("restores"),
          "Update-IfNewer 'Git' @('Git.Git') 'git.exe' @('--version')",
          "'VANISHED=[' + $script:ToolVanished + ']'",
        ].join("\n"),
        [
          "Get-InstallerExitKind",
          "ConvertTo-SignedExitCode",
          "Restore-VanishedTool",
          "Update-IfNewer",
        ],
      );
      expect(out).toContain("INSTALL: install --id Git.Git");
      expect(out).toContain("--version 2.0.0");
      expect(out).toContain("answers again (restored; nothing was lost)");
      expect(out).toContain("VANISHED=[]");
    });

    it("Update-IfNewer reports the tool as vanished when the second run cannot bring it back", () => {
      const out = run(
        [
          guardStubs("stays-gone"),
          "Update-IfNewer 'Git' @('Git.Git') 'git.exe' @('--version')",
          "'VANISHED=[' + $script:ToolVanished + ']'",
        ].join("\n"),
        [
          "Get-InstallerExitKind",
          "ConvertTo-SignedExitCode",
          "Restore-VanishedTool",
          "Update-IfNewer",
        ],
      );
      expect(out).toContain("VANISHED=[2.0.0]");
      expect(out).not.toContain("the installed version stays");
    });

    it("Update-IfNewer never calls winget for Node.js, npm or the PowerShell that runs setup", () => {
      const out = run(
        [
          guardStubs("restores"),
          "function Invoke-WingetQuiet($wingetArgs, $label) { Write-Host 'WINGET CALLED' }",
          "Update-IfNewer 'Node.js' @('OpenJS.NodeJS.LTS') 'node.exe' @('--version')",
          "Update-IfNewer 'npm' @('OpenJS.NodeJS.LTS') 'npm.cmd' @('--version')",
          "Update-IfNewer 'PowerShell' @('Microsoft.PowerShell') 'pwsh.exe' @('--version')",
          "'END'",
        ].join("\n"),
        [
          "Get-InstallerExitKind",
          "ConvertTo-SignedExitCode",
          "Restore-VanishedTool",
          "Update-IfNewer",
        ],
      );
      expect(out).not.toContain("WINGET CALLED");
      expect(out).toContain("not upgraded in place");
      expect(out).toContain("END");
    });

    it("Test-UacDeclined treats 1602 (user cancelled) and 1223 as declined, and 1618 as not declined", () => {
      const out = run(
        [
          "'A=' + (Test-UacDeclined '' 1602)",
          "'B=' + (Test-UacDeclined '' 1223)",
          "'C=' + (Test-UacDeclined '' 1618)",
          "'D=' + (Test-UacDeclined '' 0)",
        ].join("\n"),
        ["Test-UacDeclined"],
      );
      expect(out).toContain("A=True");
      expect(out).toContain("B=True");
      expect(out).toContain("C=False");
      expect(out).toContain("D=False");
    });

    /** Invoke-NodeUpgrade with the folder, the installer and the answers stubbed; `plan` says what each step does. */
    const upgrade = (plan: {
      afterFirst: string;
      afterRestore: string;
      afterSecond: string;
      zip: boolean;
      msi?: boolean;
    }) => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-nodemsi-"));
      const msi = path.join(dir, "node-v26.9.9-x64.msi");
      writeFileSync(msi, "checked installer bytes");
      const sha = createHash("sha256").update("checked installer bytes").digest("hex");
      try {
        return run(
          [
            "$script:Answer = '26.1.0'; $script:Stage = 'start'; $script:Runs = 0; $env:LOCALAPPDATA = '/tmp/friday-local'; if (-not $env:TEMP) { $env:TEMP = [IO.Path]::GetTempPath() }",
            'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
            'function Write-DoneRow([string]$m) { Write-Host "DONE: $m" }',
            'function Write-MethodFailure([string]$a, [string]$b) { Write-Host "FAIL: $a | $b" }',
            "function Write-NodeUpgradeLog([string]$m) { }",
            "function Refresh-Path { }",
            "function Get-NodeMsiFolder { return 'C:\\Program Files\\nodejs' }",
            "function Get-NodeHolders($f) { return @() }",
            "function Copy-NodeSnapshot($f, $v) { return 'snapshot-' + $v }",
            "function Remove-NodeSnapshot($s) { Write-Host ('SNAPSHOT-REMOVED: ' + $s) }",
            "function Add-UserPathEntry($f) { }",
            "function Get-Command { param($n, $ErrorAction) return $true }",
            "function Get-NodeAnswers([string]$Folder) {",
            "  if ($Folder -like '*Programs*') { if ($script:Stage -eq 'zip') { return @{ Node = '26.9.9'; Npm = '11.0.0' } } return @{ Node = ''; Npm = '' } }",
            "  if ($script:Answer) { return @{ Node = $script:Answer; Npm = '11.0.0' } }",
            "  return @{ Node = ''; Npm = '' }",
            "}",
            "function Install-Package($file, $a, $b, $c) {",
            "  $script:Runs++",
            "  $script:LastInstallerExit = [long]0",
            `  if ($script:Runs -eq 1) { $script:Answer = '${plan.afterFirst}' } else { $script:Answer = '${plan.afterSecond}' }`,
            "}",
            "function Restore-NodeSnapshot($s, $f) { $script:Restored = $s; $script:Answer = '" +
              plan.afterRestore +
              "' }",
            "function Install-NodePerUserZip($v) { " +
              (plan.zip ? "$script:Stage = 'zip'" : "throw 'zip failed'") +
              " }",
            `$item = @{ label = 'Node.js'; from = '26.1.0'; to = '26.9.9'; folder = 'C:\\Program Files\\nodejs'; msi = '${msi.replace(/\\/g, "\\\\")}'; sha256 = '${sha}' }`,
            "$r = Invoke-NodeUpgrade $item",
            "'PHASE=' + $r.Phase",
            "'NOW=' + $r.Now",
            "'RUNS=' + $script:Runs",
            "'RESTORED=' + $script:Restored",
          ].join("\n"),
          [
            "Get-InstallerExitKind",
            "ConvertTo-SignedExitCode",
            "Test-UacDeclined",
            "ConvertTo-ComparableVersion",
            "Compare-ToolVersion",
            "Test-NodeAnswers",
            "Invoke-NodeUpgrade",
          ],
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("the new release answers: updated", () => {
      const out = upgrade({ afterFirst: "26.9.9", afterRestore: "", afterSecond: "", zip: false });
      expect(out).toContain("PHASE=updated");
      expect(out).toContain("NOW=26.9.9");
      expect(out).toContain("RUNS=1");
      // The full copy of the old folder is not left behind once the new release answers.
      expect(out).toContain("SNAPSHOT-REMOVED: snapshot-26.1.0");
    });

    it("the old release still answers after a failed installer run: kept, nothing restored", () => {
      const out = upgrade({ afterFirst: "26.1.0", afterRestore: "", afterSecond: "", zip: false });
      expect(out).toMatch(/PHASE=(kept|declined)/);
      expect(out).toContain("NOW=26.1.0");
      expect(out).toContain("RESTORED=\n");
      expect(out).toContain("SNAPSHOT-REMOVED: snapshot-26.1.0");
    });

    it("Node.js is gone after the installer: the copied-aside folder is put back first", () => {
      const out = upgrade({ afterFirst: "", afterRestore: "26.1.0", afterSecond: "", zip: false });
      expect(out).toContain("PHASE=restored");
      expect(out).toContain("NOW=26.1.0");
      expect(out).toContain("RESTORED=snapshot-26.1.0");
      expect(out).toContain("RUNS=1");
      // A restore may still need the copy: it is kept for a restored or a failed run.
      expect(out).not.toContain("SNAPSHOT-REMOVED");
    });

    it("the restore fails: the same checked installer runs a second time", () => {
      const out = upgrade({ afterFirst: "", afterRestore: "", afterSecond: "26.9.9", zip: false });
      expect(out).toContain("PHASE=restored");
      expect(out).toContain("NOW=26.9.9");
      expect(out).toContain("RUNS=2");
    });

    it("nothing else works: the per-user copy bootstraps Node.js", () => {
      const out = upgrade({ afterFirst: "", afterRestore: "", afterSecond: "", zip: true });
      expect(out).toContain("PHASE=bootstrapped");
      expect(out).toContain("NOW=26.9.9");
    });

    it("everything fails: the phase is failed and the result names no version", () => {
      const out = upgrade({ afterFirst: "", afterRestore: "", afterSecond: "", zip: false });
      expect(out).toContain("PHASE=failed");
      expect(out).toContain("NOW=\n");
    });

    it("a changed installer file is never run", () => {
      const out = run(
        [
          'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
          "function Write-NodeUpgradeLog([string]$m) { }",
          "function Get-NodeAnswers($f) { return @{ Node = '26.1.0'; Npm = '11.0.0' } }",
          "function Install-Package { Write-Host 'INSTALL CALLED' }",
          "$f = Join-Path ([IO.Path]::GetTempPath()) 'friday-changed.msi'",
          "Set-Content -LiteralPath $f -Value 'other bytes'",
          "$item = @{ label = 'Node.js'; from = '26.1.0'; to = '26.9.9'; folder = 'C:\\x'; msi = $f; sha256 = ('0' * 64) }",
          "$r = Invoke-NodeUpgrade $item",
          "Remove-Item -LiteralPath $f -Force",
          "'PHASE=' + $r.Phase",
        ].join("\n"),
        [
          "Get-InstallerExitKind",
          "ConvertTo-SignedExitCode",
          "Test-UacDeclined",
          "ConvertTo-ComparableVersion",
          "Compare-ToolVersion",
          "Test-NodeAnswers",
          "Invoke-NodeUpgrade",
        ],
      );
      expect(out).not.toContain("INSTALL CALLED");
      expect(out).toContain("PHASE=kept");
      expect(out).toContain("changed after it was checked");
    });

    it("the helper returns a plain number: its exit code casts, and no stray True is printed", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-helper-"));
      try {
        const state = path.join(dir, "state.json");
        writeFileSync(
          state,
          JSON.stringify({ waitPids: [], items: [{ label: "Other", from: "1.0.0", to: "2.0.0" }] }),
        );
        const out = run(
          [
            `$script:UpgradeLock = '${path.join(dir, "lock").replace(/\\/g, "\\\\")}'`,
            "$script:NodeRecoveryHint = 'recover'",
            'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
            'function Write-NodeNote([string]$t, [string]$c) { Write-Host "NOTE: $t" }',
            "function Write-NodeUpgradeLog([string]$m) { }",
            "function Refresh-Path { }",
            "function Get-Version($c, $a) { return '26.9.9' }",
            `$code = Invoke-NodeUpgradeHelper '${state.replace(/\\/g, "\\\\")}'`,
            "'COUNT=' + @($code).Count",
            "'CODE=' + ([int]$code)",
            "'LOCK=' + (Test-Path -LiteralPath $script:UpgradeLock)",
            "'STATE=' + (Test-Path -LiteralPath '" + state.replace(/\\/g, "\\\\") + "')",
          ].join("\n"),
          ["Invoke-NodeUpgradeHelper", "Write-NodeFinalLine"],
        );
        expect(out).toContain("COUNT=1");
        expect(out).toContain("CODE=0");
        expect(out).toContain("LOCK=False");
        expect(out).toContain("STATE=False");
        expect(out).not.toMatch(/^True$/m);
        expect(out).toContain("Node.js 26.9.9 answers");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("Start-RunningToolUpgrades walks the queued list in PowerShell 7 and names the way to update each item", () => {
      const out = run(
        [
          "$script:RunningUpgrades = New-Object System.Collections.Generic.List[object]",
          "$null = $script:RunningUpgrades.Add(@{ Label = 'npm'; Installed = '11.0.0'; Latest = '11.9.0'; Command = 'npm install --global npm@latest' })",
          "function Test-LiveConsole { return $false }",
          "function Get-WaitIds { return @(1) }",
          'function Add-FollowUp([string]$m) { Write-Host "FOLLOW: $m" }',
          "Start-RunningToolUpgrades",
          "'END'",
        ].join("\n"),
        ["Start-RunningToolUpgrades"],
      );
      expect(out).toContain("FOLLOW: npm 11.9.0 is out (you have 11.0.0)");
      expect(out).toContain("npm install --global npm@latest");
      expect(out).toContain("END");
      expect(out).not.toMatch(/Argument types do not match/);
    });

    it("Wait-RunningToolsHelper ends when the helper takes its lock down, though the helper window stays open", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-wait-"));
      try {
        const lock = path.join(dir, "lock").replace(/\\/g, "\\\\");
        const exe = pwsh!.replace(/\\/g, "\\\\");
        const out = run(
          [
            `$script:UpgradeLock = '${lock}'`,
            `$script:UpgradeLog = '${lock}.log'`,
            'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
            "function Test-RunningUnderNode { return $false }",
            // the "helper window": a PowerShell that stays alive for 25 s; its lock goes away after 2 s
            `$helper = Start-Process -FilePath '${exe}' -ArgumentList @('-NoProfile', '-Command', 'Start-Sleep -Seconds 25') -PassThru`,
            "Set-Content -LiteralPath $script:UpgradeLock -Value $helper.Id",
            `$remover = Start-Process -FilePath '${exe}' -ArgumentList @('-NoProfile', '-Command', "Start-Sleep -Seconds 2; Remove-Item -LiteralPath '${lock}' -Force") -PassThru`,
            "$began = Get-Date",
            "Wait-RunningToolsHelper",
            "$seconds = ((Get-Date) - $began).TotalSeconds",
            "'WAITED=' + [math]::Round($seconds)",
            "'LOCK=' + (Test-Path -LiteralPath $script:UpgradeLock)",
            "Stop-Process -Id $helper.Id -Force -ErrorAction SilentlyContinue",
          ].join("\n"),
          ["Wait-RunningToolsHelper"],
        );
        const waited = Number(/WAITED=(\d+)/.exec(out)?.[1] ?? "99");
        expect(waited).toBeLessThan(15);
        expect(out).toContain("LOCK=False");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);

    it("Receive-DataRow keeps a complete file (no download) and takes the github.com road when the first fails", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-datarow-"));
      const bytes = "traineddata bytes";
      const sha = createHash("sha256").update(bytes).digest("hex");
      const raw =
        "https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/" +
        "a".repeat(40) +
        "/hin.traineddata";
      try {
        const out = run(
          [
            `$script:Dir = '${dir.replace(/\\/g, "\\\\")}'`,
            "$script:DownloadedBytes = [long]0",
            "$script:Calls = @()",
            "function Get-DownloadFolder { return $script:Dir }",
            'function Format-Size($n) { return "$n B" }',
            "function Format-Elapsed($s) { return 's' }",
            'function Write-DoneRow([string]$m) { Write-Host "DONE: $m" }',
            'function Write-Step([string]$m) { Write-Host "STEP: $m" }',
            "function Write-DownloadRow($a) { }",
            "function Clear-PendingDownload { }",
            'function Write-MethodFailure([string]$a, [string]$b) { Write-Host "FAIL: $a | $b" }',
            "function Invoke-PinResolver($a) { $script:Calls += 'resolver'; return [pscustomobject]@{ ok = $false; reason = 'timed out' } }",
            `function Invoke-OfficialDownload($url, $name, $mirrors, $sha) { $script:Calls += $url; Set-Content -LiteralPath (Join-Path $script:Dir $name) -Value '${bytes}' -NoNewline; return (Join-Path $script:Dir $name) }`,
            `$found = [pscustomobject]@{ url = '${raw}'; sha256 = '${sha}'; digestSource = 'official' }`,
            "$p = Receive-DataRow 'Tesseract Hindi' 'hin.traineddata' $found",
            "'FIRST=' + ($script:Calls -join ',')",
            "$script:Calls = @()",
            "$q = Receive-DataRow 'Tesseract Hindi' 'hin.traineddata' $found",
            "'SECOND=[' + ($script:Calls -join ',') + ']'",
            "'SAME=' + ($p -eq $q)",
          ].join("\n"),
          ["Receive-DataRow"],
        );
        expect(out).toContain("second road for hin.traineddata");
        expect(out).toContain(
          "FIRST=resolver,https://github.com/tesseract-ocr/tessdata_best/raw/" +
            "a".repeat(40) +
            "/hin.traineddata",
        );
        expect(out).toContain("already on this PC, SHA-256 matches");
        expect(out).toContain("SECOND=[]");
        expect(out).toContain("SAME=True");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  },
);
