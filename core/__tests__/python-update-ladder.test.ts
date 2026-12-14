/**
 * The Python update ladder of scripts/setup-windows.ps1 (step 2): updating an installed series (3.14.10 -> 3.14.11) only
 * runs methods that can produce a newer release of that series; a winget "no applicable update" answer (-1978335189,
 * 0x8A15002B) means "nothing newer" and the next official method runs at once; the supported floor never stands in for an
 * update. Source pins plus a real PowerShell 7 run of the winget function where `pwsh` exists (a visible skip elsewhere).
 * Linux evidence only: not run on Windows.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const root = path.resolve(__dirname, "..", "..");
const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1"), "latin1");
const fn = (name: string) =>
  ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";

describe("Python update ladder (source)", () => {
  const ensure = fn("Ensure-Tool");
  const winget = fn("Install-WingetPackage");
  const direct = fn("Install-PythonDirect");

  it("skips every method of another series while an installed series is updated", () => {
    expect(ensure).toContain("$updateSeries = if ($mustImprove -and $found -match");
    expect(ensure).toMatch(
      /if \(\$updateSeries -and \$method\.Series -and "\$\(\$method\.Series\)" -ne \$updateSeries\) \{ continue \}/,
    );
    expect(ps1).toContain('Label = "official winget package ($wingetId)"; Series = "$series";');
  });

  it("treats winget's no-applicable-update codes as nothing newer, before any install row", () => {
    const guard = winget.indexOf("$script:ToolMustImprove -and ($code -eq -1978335189");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(winget.indexOf("winget finished for"));
    expect(winget).toContain("winget has nothing newer for $PackageId");
  });

  it("asks python.org for the installed series only and never installs the floor as an update", () => {
    expect(direct).toContain(
      "$series = if ($script:ToolUpdateSeries) { @($script:ToolUpdateSeries) }",
    );
    const floorGuard = direct.indexOf("if ($script:ToolUpdateSeries) {");
    expect(floorGuard).toBeGreaterThan(direct.indexOf("$series = if"));
    expect(floorGuard).toBeLessThan(direct.indexOf("$floor = $Versions.pythonMinimum"));
  });

  it("clears the update state after the ladder", () => {
    expect(ensure.match(/\$script:ToolUpdateSeries = ''/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("holds no other-series fallback for Node, Java or PHP: each row names one winget id", () => {
    const toolchain = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");
    expect(toolchain).toContain('winget: "EclipseAdoptium.Temurin.25.JDK"');
    expect(toolchain).toContain('winget: "PHP.PHP.8.6"');
    expect(ps1).toContain("Install-WingetPackage 'OpenJS.NodeJS.LTS' $target");
  });
});

describe.skipIf(!hasCommand("pwsh"))("Install-WingetPackage during an update (pwsh)", () => {
  const run = (mustImprove: boolean, code: number) => {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'function Write-Step($m) { Write-Output "STEP $m" }',
      'function Write-DoneRow($m) { Write-Output "DONE $m" }',
      "function Write-ElevationNote($m) { }",
      "function Format-Elapsed($s) { '1s' }",
      "function Get-InstallerExitKind($c) { if ($c -eq 0 -or $c -eq -1978335189 -or $c -eq -1978335135) { 'ok' } else { 'fail' } }",
      "function Repair-Winget { $true }",
      "function Get-Command { param($n, $ErrorAction) 'winget.exe' }",
      `function Invoke-WingetQuiet($a, $l) { $global:LASTEXITCODE = ${code} }`,
      "$script:CurrentTool = ''",
      "$script:UacDeclinedTools = @{}",
      fn("Test-UacDeclined"),
      fn("Get-UacToolName"),
      fn("Set-UacDeclined"),
      fn("Assert-UacNotDeclined"),
      fn("Install-WingetPackage"),
      `$script:ToolMustImprove = $${mustImprove}`,
      "try { Install-WingetPackage 'Python.Python.3.14'; Write-Output 'RETURNED' } catch { Write-Output \"THREW $($_.Exception.Message)\" }",
    ].join("\n");
    return spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
    }).stdout;
  };

  it("throws nothing-newer for -1978335189 and -1978335135 in an update", () => {
    expect(run(true, -1978335189)).toContain("THREW winget has nothing newer");
    expect(run(true, -1978335135)).toContain("THREW winget has nothing newer");
  });

  it("keeps 'already installed' a success for a fresh install", () => {
    expect(run(false, -1978335189)).toContain("RETURNED");
  });
});
